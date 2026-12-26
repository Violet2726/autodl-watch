import {busy,check,Fault,locked,listening,inventoryKey,LIST,CLONE,SITE,sameList,type State,type Entry,type Issue,type Job} from '../domain'
import {presets,upgradePlan} from '../filters'
import {Workflow,matchNew,type Ports} from '../workflow'
import {ask,cancel,limit,openList,reload,waitTab,tabInfo} from './browser'
import {notify} from './notify'
import {assertAuthorized,authorizationVersion} from '../authorization'
import {FRESH} from '../filters'
import {addCatalog,pagePath} from '../catalog'

const WAKE='watch-next',WATCHDOG='watch-guard'
let epoch=0,current=-1
let chain=Promise.resolve()
function queue<T>(run:()=>Promise<T>){
  const task=chain.then(run)
  chain=task.then(()=>{},()=>{})
  return task
}
async function load():Promise<State>{
  return (await chrome.storage.local.get('state')).state as State??{presets:[],logs:[],revision:0}
}
function log(s:State,message:string,kind:Issue='任务',level:Entry['level']='信息'){
  s.logs.unshift({time:Date.now(),message:message.slice(0,220),kind,level})
  s.logs.length=Math.min(300,s.logs.length)
}
async function observe(j:Job){
  if(j.tab<0)return
  const cmd=listening(j)?{op:'listen',job:j.id,baseline:inventoryKey(j.hosts),due:Math.min(j.until,j.next)}:{op:'unlisten'}
  await chrome.tabs.sendMessage(j.tab,{channel:'watch-page',...cmd},{frameId:0}).catch(()=>{})
}
async function schedule(j?:Job){
  if(!j||!busy(j)){
    await chrome.alarms.clear(WAKE);await chrome.alarms.clear(WATCHDOG);return
  }
  const next=Math.min(j.until,j.next||Date.now()+90000)
  const scheduled=await chrome.alarms.get(WAKE)
  // 不因 DOM 信号或工作进程唤醒而把已在倒计时的刷新再推迟 30 秒。
  const when=Math.max(next,Date.now()+30000)
  if(!scheduled||scheduled.scheduledTime>when+500)
    await chrome.alarms.create(WAKE,{when})
  if(!await chrome.alarms.get(WATCHDOG))await chrome.alarms.create(WATCHDOG,{periodInMinutes:2})
}
async function store(s:State){
  if(s.job&&['READY','STOPPED','RECORDED'].includes(s.job.phase))s.job.ended??=Date.now()
  s.revision++
  await chrome.storage.local.set({state:s})
  const j=s.job
  await Promise.all([schedule(j),j?observe(j):undefined])
  const text=j?.phase==='READY'?'✓':busy(j)?'ON':locked(j)?'!':''
  await chrome.action.setBadgeText({text})
  if(text)await chrome.action.setBadgeBackgroundColor({color:text==='!'?'#bf5418':'#5145ca'})
}
function ports(s:State,token:number):Ports{
  return {
    now:Date.now,openList,waitTab,reload,cancelled:()=>token!==epoch,
    async dispatchOnce(job){
      check(s.job===job,'任务已更换','身份')
      await submitOnce(s,job.id,this)
    },
    async ask(tab,c){
      check(token===epoch,'已取消','任务')
      current=tab
      try{return await ask(tab,c)}finally{current=-1}
    },
    async save(job,level='信息',kind='任务'){
      s.job=job
      if(s.logs[0]?.message!==job.reason)log(s,job.reason,kind,level)
      await store(s)
    },
    async notify(title,message){
      const failed=await limit(notify(title,message),4500,'通知超时').catch(()=>['通知'])
      if(failed.length){log(s,failed.join('、')+'未能送达，请检查 Edge 和系统通知','任务','警告');await store(s)}
    }
  }
}
async function tick(restart=false){
  const s=await load(),j=s.job
  if(!j||!busy(j))return
  if(j.next&&j.next>Date.now()&&j.until>Date.now()){await schedule(j);return}
  if(!j.next&&restart){
    j.phase='PAUSED';j.reason='上次网页操作被中断，请确认页面后继续'
    log(s,j.reason,'任务','警告');await store(s);return
  }
  const flow=new Workflow(ports(s,epoch))
  await flow.cycle(j,'alarm')
}
async function readActive(){
  const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true})
  check(tab?.id!==undefined,'未找到当前标签页')
  const page=await ask(tab.id,{op:'scan'})
  return {page,tab:tab.id,at:Date.now()}
}
async function syncActive(s:State){
  const j=s.job
  if(locked(j)&&j?.phase!=='VERIFYING')return
  const active=async()=>(await chrome.tabs.query({active:true,lastFocusedWindow:true}))[0]
  const tab=await active()
  if(tab?.id===undefined||!pagePath(tab.url)||tab.frozen||tab.discarded)return
  if(j?.phase==='VERIFYING'&&(j.listTab!==tab.id||pagePath(tab.url)!==LIST))return
  const page=await ask(tab.id,{op:'scanReady'})
  const latest=await active()
  if(tab.id!==latest?.id||latest.url!==tab.url)return
  if(j?.phase==='VERIFYING'&&(page.account!==j.account||page.kind!=='list'))return
  const at=Date.now()
  if(page.kind==='clone')s.catalogs=addCatalog(s.catalogs??[],page,at)
  s.bind={tab:tab.id,page,at}
  await store(s)
}
async function record(s:State,id:string){
  const j=s.job
  check(j&&(j.phase==='READY'&&j.mode==='watch'||j.phase==='VERIFYING'&&j.mode==='once'),'尚无待人工核实的克隆')
  const page=await ask(j.listTab,{op:'scan'})
  check(page.kind==='list','请返回原实例列表')
  const matches=matchNew(j,page)
  check(matches.length===1&&matches[0].id===id,'新 ID、主机与规格未唯一对应，请人工核对','身份')
  j.result=matches[0];j.phase='RECORDED'
  j.reason='已人工核对并记录新 ID，未验证磁盘进度'
  log(s,j.reason);await store(s)
  await notify('新实例 ID 已记录',j.result.id+' · '+j.result.status+'，请核对磁盘复制进度')
}
async function submitOnce(s:State,id:string,io:Ports){
  const j=s.job
  check(j&&j.id===id&&j.mode==='once'&&j.phase==='VALIDATING'&&j.picked&&j.attempted===undefined&&j.baselineComplete,'没有可确认的单次抢卡任务','任务')
  assertAuthorized(j,Date.now())
  const h=j.picked
  const list=await io.ask(j.listTab,{op:'scan'})
  check(list.kind==='list'&&list.complete&&list.account===j.account&&sameList(j.baseline,list.sources.map(x=>x.id))&&
    list.sources.some(x=>x.id===j.sourceId&&x.status==='已关机'&&x.region===j.plan.region&&x.machine===j.source.machine),'实例清单或来源已变化','身份')
  const {path,tab}=await tabInfo(j.tab)
  check(tab.active&&path===CLONE&&!io.cancelled(),'请先定位至当前选机页','网页')
  check(Date.now()<j.until&&Date.now()>=h.at&&Date.now()-h.at<FRESH,'报价已过期，请重新核对','费用')
  j.attempted=Date.now();j.phase='CONFIRMING';j.next=0
  j.reason='已锁定本次提交，等待官网二次确认，仅自动处理已授权的 Ada 提示'
  await io.save(j)
  const stored=(await load()).job
  check(stored?.id===id&&stored.attempted===j.attempted&&stored.phase==='CONFIRMING'&&stored.tab===j.tab&&
    stored.picked?.id===h.id&&stored.picked.cents===h.cents&&stored.authorization?.scope===j.authorization?.scope,'没有确认提交记录','任务')
  assertAuthorized(stored,Date.now())
  await io.ask(j.tab,{op:'confirmOnce',prompt:'ada-11.3',taskId:id,account:j.account,sourceId:j.sourceId,expected:h,plan:j.plan,until:j.until})
  j.phase='VERIFYING'
  j.reason='已通过 Ada 兼容提示，请核对官网是否受理和新实例 ID'
  log(s,j.reason,'任务')
  await store(s)
}
type Request={op:string;input?:any}
async function run(msg:Request,token:number){
  const s=await load(),j=s.job,io=ports(s,token)
  const flow=new Workflow(io)
  try{
    switch(msg.op){
      case 'autoScan':return await syncActive(s)
      case 'scan':{
        check(!busy(j)&&j?.phase!=='CONFIRMING','监控期间请先暂停再读取')
        s.bind=await readActive()
        if(s.bind.page.kind==='clone')s.catalogs=addCatalog(s.catalogs??[],s.bind.page,Date.now())
        log(s,s.bind.page.kind==='list'?'已读取当前页 '+s.bind.page.sources.length+' 个实例':'已读取克隆页 '+s.bind.page.hosts.length+' 行主机','网页')
        break
      }
      case 'start':{
        check(!locked(j),'存在未结束任务，请先停止或核对结果','任务')
        check(s.bind,'请先读取当前页')
        check(s.bind.tab===msg.input.tab&&s.bind.at===msg.input.at,'绑定页面已变更，请重读')
        const tabs=s.bind.page.kind==='clone'?await chrome.tabs.query({url:SITE+LIST+'*'}):[]
        const list=tabs.find(t=>t.id!==undefined&&!t.discarded&&!t.frozen&&t.url&&new URL(t.url).pathname===LIST)
        await flow.start(msg.input,s.bind,list?.id)
        return
      }
      case 'pause':
      case 'stop':{
        if(!j||!locked(j))return
        check(j.phase!=='VERIFYING'&&j.phase!=='CONFIRMING','提交记录已锁定，请先核对新实例','任务')
        if(msg.op==='pause'&&!busy(j))return
        j.phase=msg.op==='pause'?'PAUSED':'STOPPED';j.next=0
        j.reason=msg.op==='pause'?'手动暂停':'手动停止，未操作网页订单'
        log(s,j.reason);break
      }
      case 'resume':{
        check(j,'没有可继续的任务')
        if(j.errors>=j.plan.failures)j.errors=0
        await flow.cycle(j,'resume');return
      }
      case 'presets':s.presets=presets(msg.input);break
      case 'test':await io.notify('AutoDL 选机助手','这是本机提醒测试');return
      case 'focus':{
        check(j&&j.tab>=0,'尚未绑定选机页')
        const {tab}=await tabInfo(msg.input==='list'?j.listTab:j.tab)
        await chrome.tabs.update(tab.id!,{active:true});await chrome.windows.update(tab.windowId,{focused:true});return
      }
      case 'result':await record(s,msg.input);return
      case 'confirmedFailure':{
        check(j&&j.mode==='once'&&j.id===msg.input&&j.phase==='VERIFYING','当前没有待核实订单','任务')
        const page=await ask(j.listTab,{op:'scan'})
        check(page.kind==='list'&&page.complete&&page.account===j.account&&sameList(j.baseline,page.sources.map(x=>x.id)),'实例清单不同，不能解除锁定','身份')
        j.phase='STOPPED';j.reason='已人工确认失败，停止本次任务'
        log(s,j.reason,'任务','警告');break
      }
      case 'clear':s.logs=[];break
      case 'forget':check(!locked(j),'请先停止当前任务');delete s.bind;delete s.job;delete s.catalogs;s.logs=[];break
      default:throw new Fault('任务','不支持的操作')
    }
    await store(s)
  }catch(error){
    if(token!==epoch)return
    const fault=error instanceof Fault?error:new Fault('任务','操作未完成，请核对页面并重试')
    if(msg.op==='autoScan')throw fault
    if(msg.op==='scan')delete s.bind
    log(s,fault.message,fault.kind,'错误');await store(s)
    throw fault
  }
}
chrome.runtime.onMessage.addListener((m,sender,reply)=>{
  if(m?.channel==='watch-stock'){
    const tab=sender.tab?.id
    if(sender.id!==chrome.runtime.id||sender.frameId!==0||tab===undefined||!sender.url||
      new URL(sender.url).origin!==SITE||new URL(sender.url).pathname!==CLONE)return
    const token=epoch
    void queue(async()=>{
      const s=await load(),j=s.job
      if(m.op==='catalog'&&m.item){
        const old=s.catalogs??[]
        const next=addCatalog(old,m.item,Date.now())
        if(next!==old){
          s.catalogs=next;s.revision++
          await chrome.storage.local.set({state:s})
        }
        return
      }
      if(token!==epoch||!j||j.tab!==tab||!listening(j))return
      if(m.op==='loaded')return observe(j)
      if(m.job!==j.id)return
      const due=Math.min(j.until,j.next)
      if(m.op==='due'&&m.due===due&&Date.now()>=due)
        await new Workflow(ports(s,token)).cycle(j,'alarm')
      if(m.op==='changed')await new Workflow(ports(s,token)).cycle(j,'change')
    }).then(()=>reply(true),()=>reply(false))
    return true
  }
  if(sender.id!==chrome.runtime.id||sender.url!==chrome.runtime.getURL('panel.html')||m?.channel!=='watch-panel')return
  if(['pause','stop'].includes(m.op)){epoch++;cancel(current)}
  const token=epoch
  void queue(()=>run(m,token)).then(()=>reply({ok:true}),err=>reply({ok:false,message:err instanceof Fault?err.message:'任务异常，请检查扩展存储'}))
  return true
})
chrome.alarms.onAlarm.addListener(a=>{
  if(a.name===WAKE||a.name===WATCHDOG)void queue(()=>tick(true))
})
async function initialize(){
  await chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'})
  await chrome.sidePanel.setPanelBehavior({openPanelOnActionClick:true})
  const s=await load(),j=s.job
  let changed=false
  for(const item of s.presets){
    const next=upgradePlan(item.plan)
    if(next!==item.plan){item.plan=next;changed=true}
  }
  if(j){
    if(j.phase==='CONFIRMING'){
      j.phase='VERIFYING';j.next=0;j.reason='二次确认期间连接中断，请核对官网，禁止重复提交'
      log(s,j.reason,'任务','警告');changed=true
    }
    if(j.mode==='once'&&!j.authorization?.scope?.startsWith('["'+authorizationVersion+'",')&&!j.attempted&&locked(j)&&j.phase!=='VERIFYING'){
      j.phase='STOPPED';j.next=0;j.reason='旧版任务没有预授权，已停止'
      log(s,j.reason,'权限','警告');changed=true
    }
    const next=upgradePlan(j.plan)
    if(next!==j.plan){
      j.plan=next;changed=true
      // 旧任务不能在更宽的条件下自行继续。已提交、待核对的记录保留原锁。
      if(!j.attempted&&locked(j)&&j.phase!=='VERIFYING'&&!(j.phase==='READY'&&j.mode==='watch')){
        j.phase='STOPPED';j.next=0
        j.reason='选机条件已更新，请核对后重新开始'
        log(s,j.reason,'配置','警告')
      }
    }
  }
  if(changed)await store(s)
  if(busy(j))await tick(true)
}
chrome.runtime.onInstalled.addListener(()=>{void queue(initialize)})
chrome.runtime.onStartup.addListener(()=>{void queue(initialize)})
void queue(initialize)
