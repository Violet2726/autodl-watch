import {check,Fault,busy,resumable,sameList,continuous,listening, type Mode,type Phase,type Guard,type Page,type Plan,type Job,type Command,type InstancePage,type Source,type Issue} from './domain'
import {validate,reasons} from './filters'
import {assertAuthorized,checkGrant,scope} from './authorization'
import type {Authorization} from './domain'

export interface Ports {
  now():number
  save(job:Job,level?:'信息'|'警告'|'错误',kind?:Issue):Promise<void>
  ask(tab:number,c:Command):Promise<Page>
  openList(active?:boolean):Promise<number>
  reload(tab:number):Promise<void>
  waitTab(tab:number,kind:'list'|'clone'):Promise<void>
  notify(title:string,message:string):Promise<void>
  dispatchOnce(job:Job):Promise<void>
  cancelled():boolean
}
export interface Start {mode:Mode;plan:Plan;sourceId:string;permission:boolean;authorization?:Authorization}
function getSource(page:InstancePage,id:string,p:Plan):Source {
  const items=page.sources.filter(x=>x.id===id)
  check(items.length===1,'实例列表未唯一匹配源 ID，请清空搜索并核对分页','身份')
  const s=items[0]
  check(s.status==='已关机','源实例未关机，助手不会关机','身份')
  check(s.region===p.region,'仅支持源实例所在地区','配置')
  return s
}
export function failure(job:Job,err:unknown,now:number){
  const fault=err instanceof Fault?err:new Fault('网页','出现未识别异常，已暂停')
  job.lastError=fault.message
  const temporary=['网络','加载','库存'].includes(fault.kind)
  job.errors=temporary?job.errors+1:0
  const retry=temporary&&continuous(job)&&!job.attempted&&job.errors<job.plan.failures
  job.next=retry?now+Math.min(Math.max(job.plan.interval,2400),Math.max(1,job.plan.interval)*2**Math.min(job.errors,6))*1000:0
  job.phase=fault.kind==='登录'?'LOGIN_REQUIRED':retry?'BACKOFF':'PAUSED'
  job.reason=fault.message+(temporary&&continuous(job)?' · 连续异常 '+job.errors+'/'+job.plan.failures:'')
  return fault
}
export function matchNew(job:Job,page:InstancePage):Source[]{
  if(!job.baselineComplete||!job.picked||page.account!==job.account||!page.complete||
    !job.baseline.every(id=>page.sources.some(s=>s.id===id)))return []
  const h=job.picked
  return page.sources.filter(s=>s.id!==job.sourceId&&!job.baseline.includes(s.id)&&s.region===h.region&&s.machine===h.id&&s.gpu===h.gpu&&s.count===job.plan.count)
}

export class Workflow {
  constructor(private io:Ports){}
  private alive(j?:Job){
    check(!this.io.cancelled(),'操作已取消','任务')
    if(j)check(this.io.now()<j.until,'已达到监控时长','任务')
  }
  private async phase(j:Job,p:Phase,s:string){
    this.alive()
    j.phase=p;j.reason=s
    await this.io.save(j)
    this.alive()
  }
  async start(input:Start,bound:{tab:number;page:Page},listTab?:number){
    check(input.mode==='simulate'||input.mode==='watch'||input.mode==='once','运行模式无效','权限')
    check(input.mode!=='watch'||input.permission===true,'请先确认平台允许持续监测及所选频率','权限')
    const plan=structuredClone(validate(input.plan))
    const at=this.io.now()
    const wait=input.permission===true
    if(input.mode==='once')checkGrant(input.authorization,scope(bound.page.account,input.sourceId,plan,wait),at)
    const live=await this.io.ask(bound.tab,{op:'scan'})
    check(live.account===bound.page.account&&live.kind===bound.page.kind,'页面已切换，请重新读取','身份')
    if(live.kind==='clone'){
      check(live.sourceId===input.sourceId&&live.copy===plan.copy&&live.region===plan.region&&live.billing===plan.billing,'克隆页源、地区、数据盘或计费与方案不符','配置')
    }
    this.alive()
    const srcTab=live.kind==='list'?bound.tab:listTab??await this.io.openList()
    const list=live.kind==='list'?live:await this.io.ask(srcTab,{op:'scan'})
    check(list.kind==='list'&&list.account===live.account,'未找到同账号的实例列表','身份')
    const source=getSource(list,input.sourceId,plan)
    if(input.mode==='once')check(list.complete,'单次抢卡要求无筛选且全部实例在同一页，请调整列表后重读','身份')
    this.alive()
    const job:Job={id:crypto.randomUUID(),account:live.account,sourceId:source.id,source,plan,mode:input.mode,phase:'PRECHECK',
      listTab:srcTab,tab:live.kind==='clone'?bound.tab:-1,started:at,until:at+plan.minutes*60000,next:0,last:0,checks:0,
      waitForStock:input.mode==='once'&&input.permission===true,
      errors:0,reason:'核对源实例',hosts:[],baseline:list.sources.map(s=>s.id),baselineComplete:list.complete,lastError:''}
    if(input.mode==='once'){
      job.authorization={...input.authorization!,task:job.id}
      job.until=job.authorization.issued+plan.minutes*60000
      assertAuthorized(job,this.io.now())
    }
    await this.phase(job,'PRECHECK','源实例已关机，已记录现有实例')
    await this.cycle(job,'start')
  }
  async cycle(j:Job,why:'start'|'alarm'|'resume'|'change'){
    const io=this.io
    if(j.attempted||why==='change'&&!listening(j))return
    if(why==='resume')check(resumable(j),'当前任务不能继续','任务')
    else if(!busy(j))return
    if(io.now()>=j.until)return this.phase(j,'STOPPED','已达到最大监控时长')
    if(why==='alarm'&&j.next>io.now())return
    const local=why==='change'
    const refreshAt=j.nextRefresh??j.next
    try{
      this.alive(j)
      if(j.mode==='once')assertAuthorized(j,io.now())
      j.next=0
      if(why!=='start'&&!local){
        check(j.tab>=0&&j.tab!==j.listTab,'导航未完成，请停止后重新开始','网页')
        await this.phase(j,'PRECHECK','重新核对账号与源实例')
      }
      const g:Guard={account:j.account,sourceId:j.sourceId,plan:j.plan,until:j.until}
      const verifyList=async()=>{
        const list=await io.ask(j.listTab,{op:'scan'})
        this.alive(j)
        check(list.kind==='list'&&list.account===j.account,'原实例列表已关闭或账号发生变化','身份')
        const source=getSource(list,j.sourceId,j.plan)
        check(source.machine===j.source.machine&&source.gpu===j.source.gpu&&source.count===j.source.count,'源实例规格发生变化','身份')
        if(j.baselineComplete)check(list.complete&&sameList(j.baseline,list.sources.map(s=>s.id)),'实例清单已变化，请人工核对','身份')
      }
      if(!local&&why!=='start')await verifyList()
      if(j.tab<0){
        await this.phase(j,'NAVIGATING','在独立标签页进入克隆设置')
        j.tab=await io.openList(true)
        this.alive(j)
        await io.save(j)
        this.alive(j)
        await io.ask(j.tab,{...g,op:'enter'})
        await io.waitTab(j.tab,'clone')
      }else if(why!=='start'&&!local){
        const existing=await io.ask(j.tab,{...g,op:'reloadCheck'})
        check(existing.kind==='clone','请在受控标签页手动进入相同来源的克隆选机页，然后继续')
        check(existing.sourceId===j.sourceId&&existing.account===j.account&&existing.copy===j.plan.copy&&existing.region===j.plan.region&&existing.billing===j.plan.billing,'原克隆页身份或配置发生变化','身份')
        if(continuous(j)&&io.now()>=refreshAt){
          this.alive(j)
          j.lastReload=io.now()
          j.nextRefresh=j.lastReload+j.plan.interval*1000
          await io.save(j)
          this.alive(j)
          await io.reload(j.tab)
        }
      }
      this.alive(j)
      if(!local)await this.phase(j,'MONITORING','同步网页型号和卡数，读取主机')
      const page=await io.ask(j.tab,{...g,op:local?'inspect':'configure'})
      this.alive(j)
      check(page.kind==='clone'&&page.sourceId===j.sourceId&&page.account===j.account&&page.copy===j.plan.copy&&page.count===j.plan.count&&sameList(page.models,j.plan.models),'选机页校验失败','身份')
      if(local)j.changes=(j.changes??0)+1
      j.checks++;j.last=io.now();j.hosts=page.hosts;j.picked=undefined
      const first=page.hosts.find(h=>!reasons(h,j.plan,j.last).length)
      if(!page.hosts.length)throw new Fault('加载','主机列表暂无数据')
      if(!first){
        j.errors=0
        if(!continuous(j))return this.phase(j,'STOPPED','已加载行暂无匹配，未提交')
        // 计时从读表完成算起，慢加载不会造成连续补刷。仅 DOM 变更沿用原截止时间。
        if(local||why==='resume'&&refreshAt>j.last)j.nextRefresh=refreshAt
        else j.nextRefresh=j.last+j.plan.interval*1000
        j.next=j.nextRefresh
        return this.phase(j,'MONITORING','暂无匹配，正在监听网页库存变化')
      }
      await this.phase(j,'MATCH_FOUND','已找到首台匹配主机，正在核对 '+first.id)
      await verifyList()
      await this.phase(j,'VALIDATING','核对已选主机、配置费用和日费')
      this.alive(j)
      const final=await io.ask(j.tab,{...g,op:'select',expected:first})
      this.alive(j)
      check(final.kind==='clone'&&final.account===j.account&&final.sourceId===j.sourceId&&final.copy===j.plan.copy&&final.count===j.plan.count,'复核失败','身份')
      const h=final.hosts.find(h=>h.selected&&h.id===first.id&&h.cents===first.cents&&h.gpu===first.gpu&&!reasons(h,j.plan,io.now()).length)
      check(h,'复核时库存或价格变化','库存')
      j.hosts=final.hosts;j.picked=h;j.errors=0;j.next=0
      if(j.mode==='once'){
        this.alive(j)
        assertAuthorized(j,io.now())
        await io.dispatchOnce(j)
        await io.notify('已发出一次创建操作',h.id+' · '+h.gpu+' × '+j.plan.count+'，请核实新实例与复制进度')
        return
      }
      await this.phase(j,'READY',j.mode==='watch'?'已备好表单并停止刷新，请人工核价':'模拟通过，表单已核对，未提交')
      if(continuous(j))await io.notify('发现符合条件的主机',h.id+' · '+h.gpu+' × '+j.plan.count+' · ¥'+(h.cents!*j.plan.count/100).toFixed(2)+'/时，最终由你核价创建')
    }catch(error){
      if(j.attempted!==undefined){
        j.phase='VERIFYING';j.next=0
        j.lastError=error instanceof Fault?error.message:'未取得明确回执'
        j.reason=j.lastError+'。已锁定，请核对官网，勿重复下单'
        await io.save(j,'警告','任务')
        await io.notify('请核实创建结果',j.reason)
        return
      }
      if(io.cancelled())return
      if(io.now()>=j.until)return this.phase(j,'STOPPED','已达到最大监控时长')
      const e=failure(j,error,io.now())
      if(!j.checks&&j.phase!=='LOGIN_REQUIRED'&&e.message.includes('更多菜单')){
        j.phase='PAUSED';j.next=0
        j.reason='更多菜单未打开。请在新标签页手动进入同一源实例的克隆选机页，再点继续任务'
      }
      await io.save(j,'错误',e.kind)
      if(j.phase!=='BACKOFF')await io.notify('选机任务暂停',j.reason)
    }
  }
}
