import {busy,locked,resumable,defaults,formatMoney,formatTime,type RunSettings,type State,type Mode,type Phase,type Plan,type Job} from '../domain'
import {reasons,presets,validate,FRESH,runSettings} from '../filters'
import {scope} from '../authorization'
import {matchNew} from '../workflow'
import {modelSuggestions} from '../catalog'
import {followActivePage} from './sync'

const $=<T extends HTMLElement=HTMLElement>(id:string)=>document.getElementById(id) as T
const input=(id:string)=>$<HTMLInputElement>(id)
const select=(id:string)=>$<HTMLSelectElement>(id)
const val=(id:string)=>input(id).value.trim()
const visible=(id:string,show:boolean)=>$(id).hidden=!show
const write=(id:string,s:string|number)=>$(id).textContent=String(s)
const disable=(id:string,b:boolean)=>input(id).disabled=b
const element=(type:string,text:string,cls='')=>{
  const node=document.createElement(type);node.textContent=text;node.className=cls;return node
}
const phases:Record<Phase,string>={PRECHECK:'检查源实例',NAVIGATING:'进入克隆页',MONITORING:'监控中',MATCH_FOUND:'发现候选',VALIDATING:'复核配置',READY:'表单已准备',PAUSED:'已暂停',STOPPED:'已停止',BACKOFF:'等待重试',LOGIN_REQUIRED:'请重新登录',CONFIRMING:'等待官网二次确认',VERIFYING:'待人工核对',RECORDED:'已记录新实例',ERROR:'异常暂停'}
const split=(v:string)=>v.split(/[,，、\n]+/).map(x=>x.trim()).filter(Boolean)
const runKeys=['interval','minutes','failures'] as const
let custom:RunSettings|undefined
let consentKey=''
function fillSettings(settings:RunSettings){
  for(const k of runKeys)input(k).value=String(settings[k])
}
const strings=['region','cuda','driver'] as const
const nums=['count','interval','failures','minutes','minExpand'] as const
let s:State={presets:[],logs:[],revision:0}
let mode:Mode='simulate',pending=false,lastBind=0,lastJob='',showJob=false
let modelEdits=false,lastContext='',chipKey=''
function notice(message=''){write('notice',message);visible('notice',!!message)}
async function send(op:string,data?:unknown){
  notice()
  try{
    const r=await chrome.runtime.sendMessage({channel:'watch-panel',op,input:data})
    if(!r?.ok)throw new Error(r?.message||'后台未响应')
    return true
  }catch(e){notice(e instanceof Error?e.message:'请重新打开侧边栏');return false}
}
function on(id:string,run:()=>unknown){
  $(id).onclick=()=>{notice();void Promise.resolve().then(run).catch(e=>notice(e.message))}
}
function download(name:string,content:string){
  const a=document.createElement('a')
  a.download=name;a.href=URL.createObjectURL(new Blob([content],{type:'text/plain;charset=utf-8'}))
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000)
}
function fromForm(){
  const p:Plan={...defaults,models:split(val('models')),
    copy:input('copy').checked,extraPage:input('extraPage').checked,
    region:val('region'),cuda:val('cuda'),driver:val('driver')}
  for(const key of nums)p[key]=Number(val(key))
  return validate(p)
}
function fill(p:Plan){
  for(const k of [...strings,...nums])input(k).value=String(p[k])
  input('models').value=p.models.join(', ')
  input('copy').checked=p.copy;input('extraPage').checked=p.extraPage
}
function updateSource(reset=false){
  const page=s.bind?.page
  const pick=page?.kind==='list'?page.sources.find(x=>x.id===val('source')):undefined
  const clone=page?.kind==='clone'?page:undefined
  const off=pick?.status==='已关机'
  input('region').value=pick?.region||clone?.region||''
  write('sourceState',pick?.status||(clone?'克隆页':page?'待选择':'未连接'))
  $('sourceState').classList.toggle('ok',off||!!clone)
  write('identity',pick?[pick.id,pick.region+' · '+pick.machine+' · '+pick.gpu+' × '+pick.count,off?'':'请先手动关机，助手不会关机'].filter(Boolean).join('\n'):
    clone?[clone.sourceId,clone.region+' · '+clone.billing+' · '+(clone.copy?'复制数据盘':'仅系统盘'),'开始时将再次核对实例列表'].join('\n'):'只接受已关机的源实例，不会自动关机。')
  if(clone){
    input('copy').checked=clone.copy
    if(reset&&!val('presets')){input('models').value=clone.models.join(', ');input('count').value=String(clone.count)}
  }
  if(pick&&reset&&!val('presets')){input('models').value=pick.gpu;input('count').value=String(pick.count)}
  disable('copy',!!clone)
}
function drawModels(){
  const page=s.bind?.page,region=val('region')
  const picked=split(val('models'))
  const suggestion=page?modelSuggestions(page,region,s.catalogs??[],Date.now()):{choices:[],caption:''}
  const key=JSON.stringify([suggestion,picked])
  if(key===chipKey)return
  chipKey=key
  write('modelOrigin',suggestion.caption)
  visible('modelOrigin',!!suggestion.caption)
  const box=$('available'),top=box.scrollTop
  box.replaceChildren()
  for(const name of suggestion.choices){
    const selected=picked.includes(name)
    const b=element('button',(selected?'✓ ':'+ ')+name)
    b.setAttribute('aria-pressed',String(selected))
    b.onclick=()=>{
      input('models').value=(selected?picked.filter(x=>x!==name):[...picked,name]).join(', ')
      modelEdits=true;drawModels();resetConsent()
    }
    box.append(b)
  }
  box.scrollTop=top
}
function binding(){
  const page=s.bind?.page,box=select('source'),before=box.value
  box.replaceChildren()
  if(page?.kind==='list'){
    box.add(new Option('请选择源实例（'+page.sources.length+'）',''))
    for(const item of page.sources)box.add(new Option((item.name||item.gpu)+' · '+item.machine+' · '+item.id+' · '+item.status,item.id))
    if(page.sources.some(x=>x.id===before))box.value=before
    else if(page.sources.length===1)box.value=page.sources[0].id
  }else if(page?.kind==='clone'){
    box.add(new Option(page.name||page.sourceId,page.sourceId))
  }else box.add(new Option('请先读取 AutoDL 页面',''))
  const current=JSON.stringify([page?.account,box.value])
  if(current!==lastContext)modelEdits=false
  lastContext=current
  updateSource(!modelEdits)
}
function grantScope(){
  if(!s.bind||mode!=='once')return ''
  const plan=fromForm()
  const key=scope(s.bind.page.account,val('source'),plan,input('permission').checked)
  return key
}
function drawAuthorization(){
  const active=mode==='once'&&!locked(s.job)
  visible('authorization',active)
  if(active){
    let valid=false
    try{
      const key=grantScope()
      const p=fromForm()
      if(!key)throw new Error('请先读取网页')
      valid=true
      write('scope',val('source')+' · '+p.region+' · '+p.models.join(' / ')+' × '+p.count+' · '+(p.copy?'含数据盘':'仅系统盘')+
        '。'+p.minutes+' 分钟内匹配即创建并开机 1 台，按量计费，不扩容。')
      if(key!==consentKey)input('payConsent').checked=false
    }catch(error){write('scope',error instanceof Error?error.message:'请先核对源实例、GPU 和运行设置');input('payConsent').checked=false}
    disable('payConsent',!valid)
    disable('start',pending||!valid||!input('payConsent').checked)
  }else{
    consentKey='';input('payConsent').checked=false
    disable('start',pending||locked(s.job)&&!resumable(s.job)||!s.bind&&!resumable(s.job))
  }
}
function setMode(m:Mode){
  mode=m
  for(const b of document.querySelectorAll<HTMLButtonElement>('[data-mode]'))b.classList.toggle('active',b.dataset.mode===m)
  write('modeBadge',m==='once'?'单次抢卡':m==='watch'?'监控提醒':'模拟模式')
  visible('consent',(mode==='watch'||mode==='once')&&!locked(s.job))
  write('permissionText',(mode==='once'?'无卡时持续等待 · ':'')+'已确认平台允许每 '+val('interval')+' 秒刷新')
  write('start',resumable(s.job)?(m==='once'?'继续付费抢卡':'继续任务'):m==='once'?'授权抢卡并开机 1 台':m==='watch'?'开始监控':'开始模拟')
  drawAuthorization()
}
function elapsed(ms:number){
  const n=Math.max(0,Math.floor(ms/1000))
  return [Math.floor(n/3600),Math.floor(n/60)%60,n%60].map(x=>String(x).padStart(2,'0')).join(':')
}
function timing(){
  const j=s.job,now=Date.now()
  if(j){
    const end=busy(j)||resumable(j)?Math.min(now,j.until):j.attempted||j.ended||j.last||j.started
    write('duration',elapsed(end-j.started))
    const unit=j.plan.interval<1?100:1000
    const due=Math.max(0,Math.ceil((Math.min(j.next,j.until)-now)/unit)*unit/1000)
    const next=j.next>=j.until?'结束':j.phase==='BACKOFF'?'重试':'刷新'
    write('timing','最近读取 '+formatTime(j.last)+(busy(j)&&j.next?' · '+due+' 秒后'+next:'')+(j.last&&now-j.last>FRESH?' · 历史快照':''))
  }else{write('duration','00:00:00');write('timing',s.bind?.page.kind==='clone'?'最近读取 '+formatTime(s.bind.at):'尚未读取库存')}
}
function renderRows(){
  const p=s.bind?.page
  const j=s.job
  const use=!!j&&(locked(j)||showJob||j.started>=(s.bind?.at??0))
  const rows=use?j.hosts:p?.kind==='clone'?p.hosts:[]
  let plan:Plan|undefined
  try{plan=use?j.plan:fromForm()}catch{}
  const box=$('rows');box.replaceChildren()
  write('total',rows.length)
  write('snapshot',rows.length?'已加载 '+rows.length+' 行 · '+formatTime(rows[0].at)+' 快照。'+(plan?'按读取时的库存和条件判断，提交前请重查。':'请核对型号和卡数。'):'')
  const list=rows.map(h=>({h,r:plan?reasons(h,plan,h.at):['未设置条件']}))
  for(const {h,r} of list){
    if(r.length&&input('only').checked)continue
    const div=element('div','','card'),head=element('div','','row')
    head.append(element('b',h.id+' · '+h.gpu),element('span',r.length?'未匹配':'候选','tag '+(r.length?'':'ok')))
    div.append(head,element('p',h.region+'　空闲 '+h.free+' / '+h.total+'　'+formatMoney(h.cents)+'/卡/时'),
      element('div','每卡 '+(h.cpu??'—')+' 核 · '+(h.memory??'—')+' GB　显存 '+(h.vram??'—')+' GB'),
      element('div','数据盘 '+(h.disk??'—')+' GB · 可扩容 '+(h.expand??'—')+' GB'),
      element('p',h.cpuModel+' · 驱动 '+(h.driver||'—')+' · CUDA '+(h.cuda||'—')))
    if(r.length)div.append(element('div',r.join(' · '),'bad'))
    box.append(div)
  }
  if(!box.children.length)box.append(element('div',rows.length?'本次没有候选主机':'读取克隆选机页后，这里会显示已加载的主机。','empty'))
}
function renderLogs(){
  const box=$('entries');box.replaceChildren()
  const list=s.logs.filter(e=>!val('level')||e.level===val('level'))
  for(const e of list){
    const row=element('div','',e.level==='错误'?'error':'')
    row.append(element('b',new Date(e.time).toLocaleString('zh-CN')+' · '+e.level+' / '+e.kind),document.createTextNode(e.message))
    box.append(row)
  }
  if(!list.length)box.append(element('div','暂无相关日志','empty'))
  return list.map(e=>new Date(e.time).toLocaleString('zh-CN')+' ['+e.level+'/'+e.kind+'] '+e.message).join('\n')
}
function picked(j?:Job){
  const h=j?.picked
  visible('chosen',!!h&&(j?.phase==='READY'||j?.phase==='CONFIRMING'||j?.phase==='VERIFYING'||!!j?.result))
  visible('confirmedFailure',j?.phase==='VERIFYING')
  if(!j||!h)return
  write('pick',h.id+' · '+h.gpu+' × '+j.plan.count+' · '+formatMoney(h.cents!*j.plan.count)+'/时\n'+(j.result?'已记录 '+j.result.id+' · '+j.result.status:'尚未验证新实例'))
  if(j.mode==='once')$('pick').prepend(j.sourceId+' · '+j.plan.region+' · '+(j.plan.copy?'系统盘和数据盘':'仅系统盘')+'\n')
  visible('tracking',(j.mode==='watch'||j.phase==='VERIFYING')&&!j.result)
  const page=s.bind?.page
  const list=page?.kind==='list'&&s.bind!.tab===j.listTab&&s.bind!.at>j.last?matchNew(j,page):[]
  visible('record',list.length===1)
  if(list.length===1){
    write('record','人工确认 '+list[0].id)
    on('record',()=>confirm('请核对官网，确认新 ID '+list[0].id+' 属于这次克隆。仅记录 ID，不代表已复制完成。')&&send('result',list[0].id))
  }
}
function render(state:State){
  if(state.revision<s.revision)return
  s=state
  const j=s.job,lock=locked(j),key=s.bind?.at||0
  const prev=val('presets')
  select('presets').replaceChildren(new Option('自定义方案',''),...s.presets.map(x=>new Option(x.name,x.name)))
  if(s.presets.some(p=>p.name===prev))select('presets').value=prev
  if(key!==lastBind){binding();lastBind=key;showJob=false;consentKey='';input('permission').checked=false}
  const newJob=j&&lastJob!==j.id
  if(newJob){
    lastJob=j.id;fill(j.plan);mode=j.mode;showJob=true
    if(s.bind?.page.kind==='list'){input('source').value=j.sourceId;updateSource()}
  }
  if(j&&!lock&&!val('presets')&&(newJob||input('settings').disabled)){
    if([30,300].includes(j.plan.interval))input('interval').value=String(defaults.interval)
    if(!j.plan.cuda)input('cuda').value=defaults.cuda
    if(custom)fillSettings(custom)
  }
  const tab=lock&&j?j.tab:s.bind?.tab,connected=!!s.bind&&j?.phase!=='LOGIN_REQUIRED'
  const label=lock&&j&&j.tab!==j.listTab?(j.checks?'克隆选机':'任务页'):s.bind?.page.kind==='list'?'实例列表':'克隆选机'
  write('connected',connected?'上次已登录 · '+(tab&&tab>0?'#'+tab:'准备连接')+' · '+label:j?.phase==='LOGIN_REQUIRED'?'需重新登录':'等待连接 AutoDL')
  $('connection').classList.toggle('good',connected)
  visible('focus',!!j&&j.tab>=0)
  write('phase',j?phases[j.phase]:s.bind?'配置任务':'等待开始')
  write('reason',j?.reason||(s.bind?'核对源实例、GPU 型号和卡数':'打开容器实例列表或克隆页，助手会自动读取'))
  write('checks',j?.checks??0);write('hits',j?.hosts.filter(h=>!reasons(h,j.plan,h.at).length).length??0)
  disable('settings',lock)
  if(lock)write('savedRun',j?.phase==='VERIFYING'?'核对订单后可修改':'停止任务后可修改')
  else if($('savedRun').textContent?.endsWith('后可修改'))write('savedRun','')
  disable('pause',!busy(j));disable('stop',!lock||j?.phase==='VERIFYING'||j?.phase==='CONFIRMING');disable('scan',busy(j)||pending||j?.phase==='CONFIRMING')
  for(const b of document.querySelectorAll<HTMLButtonElement>('[data-mode]'))b.disabled=lock||b.dataset.mode==='auto'
  setMode(mode);visible('diagnosis',!!j)
  if(j)write('jobInfo',j.source.id+' · '+j.plan.region+'\n'+j.plan.models.join('、')+' × '+j.plan.count+' · '+(j.plan.copy?'含数据盘':'仅系统盘')+ '\n连续异常 '+j.errors+'/'+j.plan.failures+' · 间隔 '+j.plan.interval+' 秒 · 最长 '+j.plan.minutes+' 分钟\n'+(j.lastError?'最近异常 · '+j.lastError:'无已记录异常'))
  drawModels();picked(j);timing();renderRows();renderLogs()
}
for(const b of document.querySelectorAll<HTMLButtonElement>('[data-view]'))b.onclick=()=>{
  for(const peer of document.querySelectorAll('[data-view]'))peer.classList.toggle('active',b===peer)
  for(const v of ['task','hosts','logs'])visible(v,v===b.dataset.view)
  if(b.dataset.view==='hosts')renderRows()
  document.querySelector('main')!.scrollTop=0
}
function resetConsent(){consentKey='';input('payConsent').checked=false;input('permission').checked=false;setMode(mode)}
for(const b of document.querySelectorAll<HTMLButtonElement>('[data-mode]'))b.onclick=()=>{mode=b.dataset.mode as Mode;resetConsent()}
$('settings').addEventListener('input',()=>{write('savedRun','');resetConsent()})
input('source').onchange=()=>{
  modelEdits=false;lastContext=JSON.stringify([s.bind?.page.account,val('source')])
  updateSource(true);drawModels();resetConsent()
}
input('models').oninput=()=>{modelEdits=true;drawModels()}
input('count').oninput=()=>{modelEdits=true}
input('permission').onchange=()=>{consentKey='';input('payConsent').checked=false;drawAuthorization()}
input('payConsent').onchange=event=>{
  consentKey=''
  if(event.isTrusted&&input('payConsent').checked){
    try{consentKey=grantScope()}catch{input('payConsent').checked=false}
  }
  drawAuthorization()
}
on('fast',async()=>{
  await chrome.storage.local.remove('runDefaults')
  custom=undefined;fillSettings(defaults);resetConsent();write('savedRun','已恢复默认')
})
on('saveRun',async()=>{
  const next=runSettings({interval:Number(val('interval')),minutes:Number(val('minutes')),failures:Number(val('failures'))})
  await chrome.storage.local.set({runDefaults:next})
  custom=next;write('savedRun','已保存到本机')
})
input('level').onchange=renderLogs
input('only').onchange=renderRows
input('presets').onchange=()=>{
  const preset=s.presets.find(x=>x.name===val('presets'))
  if(preset){
    if(val('region')&&preset.plan.region!==val('region')){notice('方案与源实例地区不同，未切换');input('presets').value='';return}
    if(s.bind?.page.kind==='clone'&&preset.plan.copy!==s.bind.page.copy){notice('数据盘选项不同，未切换');input('presets').value='';return}
    fill(preset.plan)
  }else {fill(defaults);updateSource(true)}
  modelEdits=false;drawModels();resetConsent()
}
const dialog=$<HTMLDialogElement>('plans')
for(const k of ['manage','savePlan'])on(k,()=>{input('name').value=val('presets');dialog.showModal()})
on('close',()=>dialog.close())
on('commit',async()=>{
  const name=val('name')
  if(s.presets.some(p=>p.name===name)&&!confirm('更新同名方案？'))return
  dialog.close()
  if(await send('presets',presets([...s.presets.filter(p=>p.name!==name),{name,plan:fromForm()}])))input('presets').value=name
})
on('delete',async()=>{
  dialog.close()
  if(val('presets')&&confirm('删除当前选中方案？'))await send('presets',s.presets.filter(x=>x.name!==val('presets')))
})
on('exportPlan',()=>download('autodl-plans.json',JSON.stringify(presets(s.presets),null,2)))
on('importPlan',()=>input('file').click())
input('file').onchange=async()=>{
  dialog.close()
  const file=input('file').files?.[0];input('file').value=''
  if(!file)return
  try{
    if(file.size>200000)throw new Error('文件过大')
    const incoming=presets(JSON.parse(await file.text()))
    await send('presets',presets([...s.presets,...incoming]))
  }catch{notice('导入失败，请检查格式、大小或重名。原方案已保留。')}
}
$('start').onclick=async event=>{
  if(pending||!event.isTrusted&&mode==='once')return
  pending=true;disable('start',true);notice()
  try{
    if(resumable(s.job))return void await send('resume')
    if(!val('source'))throw new Error('请先选择已关机的源实例')
    const b=s.bind!,plan=fromForm(),permission=input('permission').checked
    let authorization
    if(mode==='once'){
      if(!input('payConsent').checked||!consentKey||grantScope()!==consentKey)throw new Error('请先核对本次授权范围')
      authorization={scope:consentKey,platformAllowed:true,acceptPlatformRate:true,issued:Date.now()}
    }
    resetConsent()
    await send('start',{tab:b.tab,at:b.at,plan,mode,sourceId:val('source'),permission,authorization})
  }catch(e){notice(e instanceof Error?e.message:'请检查任务设置')}
  finally{pending=false;render(s)}
}
for(const op of ['pause','stop','test','focus','scan'])on(op,()=>send(op))
on('listFocus',()=>send('focus','list'))
on('confirmedFailure',()=>s.job?.phase==='VERIFYING'&&prompt('仅当官网明确拒绝且已刷新原列表核对无新实例时，输入“确认失败”。结果不明请勿解锁。')==='确认失败'&&send('confirmedFailure',s.job.id))
on('clear',()=>confirm('清空本地日志？')&&send('clear'))
on('forget',()=>confirm('清除本地页面、任务、结果与日志？预设将保留。')&&send('forget'))
on('clipboard',async()=>{await navigator.clipboard.writeText(renderLogs());notice('已复制当前筛选日志')})
on('exportLog',()=>download('autodl-log.txt',renderLogs()))
for(let n=0;n<18;n++){
  const line=document.createElementNS('http://www.w3.org/2000/svg','path')
  line.setAttribute('d','M 0 '+(75+n*2)+' C 64 '+(60+n*3)+' 91 '+(-40+n*5)+' 181 '+(27+n*4))
  $('terrain').append(line)
}
fill(defaults)
chrome.storage.onChanged.addListener((changes,area)=>{if(area==='local'&&changes.state?.newValue)render(changes.state.newValue as State)})
void chrome.storage.local.get(['state','runDefaults']).then(data=>{
  if(data.runDefaults){
    try{custom=runSettings(data.runDefaults as RunSettings)}catch{notice('保存的运行设置无效，已使用默认值')}
    if(custom&&!locked(s.job))fillSettings(custom)
  }
  render((data.state as State)??s)
  if(chrome.tabs?.onActivated){
    const stopSync=followActivePage(
      ()=>!pending&&!input('payConsent').checked&&(!locked(s.job)||s.job?.phase==='VERIFYING'),
      async()=>!!(await chrome.runtime.sendMessage({channel:'watch-panel',op:'autoScan'}))?.ok)
    window.addEventListener('pagehide',stopSync,{once:true})
  }
})
setInterval(timing,250) // 仅更新已打开面板的时钟
