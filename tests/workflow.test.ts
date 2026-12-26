import {scope} from '../src/authorization'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {IDBFactory} from 'fake-indexeddb'
import {Fault,type Job,type Command,type Page,type Mode,locked} from '../src/domain'
import {Workflow,type Ports,matchNew} from '../src/workflow'
import {Journal,type Approval} from '../src/transactions/journal'
import {list,clone,source,plan,host} from './fixture'

function mock(){
  const env={now:10000,job:null as Job|null,calls:[] as string[],notes:[] as string[],list:structuredClone(list),clone:structuredClone(clone),fault:'',cancelled:false}
  const io:Ports={
    now:()=>env.now,cancelled:()=>env.cancelled,
    save:async job=>{env.job=structuredClone(job)},
    dispatchOnce:async job=>{
      env.calls.push('submit')
      job.attempted=env.now;job.phase='VERIFYING'
      env.job=structuredClone(job)
      if(env.fault==='unknown')throw new Fault('网络','结果不明')
    },
    ask:async (tab:number,c:Command):Promise<Page>=>{
      env.calls.push(c.op)
      if(env.fault==='login')throw new Fault('登录','需要登录')
      if(env.fault==='offline')throw new Fault('网络','断线')
      if(tab===1||c.op==='enter')return structuredClone(env.list)
      const p=structuredClone(env.clone)
      for(const h of p.hosts){
        h.at=env.now
        if(c.op==='select')h.selected=h.id===c.expected.id
        if(c.op==='select'&&env.fault==='price')h.cents=501
      }
      return p
    },
    notify:async t=>{env.notes.push(t)},waitTab:async()=>{},openList:async()=>2,reload:async()=>{env.calls.push('reload')}
  }
  const start=(mode:Mode='watch',permission=true,manual=false,authorized=true)=>new Workflow(io).start({
    sourceId:source.id,mode,plan,permission,
    authorization:mode==='once'&&authorized?{scope:scope(list.account,source.id,plan,permission),issued:env.now,platformAllowed:true,acceptPlatformRate:true}:undefined
  },manual?{tab:2,page:clone}:{tab:1,page:list},1)
  const resume=(why:'alarm'|'resume'|'change'='alarm')=>new Workflow(io).cycle(structuredClone(env.job!),why)
  return {env,start,resume}
}
const target={...source,id:'testtarget-87654321',machine:host.id}
const page={...list,sources:[source,target]}
test('自动交易和未获授权的监控在访问网页前拒绝',async()=>{
  const {env,start}=mock()
  await assert.rejects(start('once',true,true,false));await assert.rejects(start('auto'));await assert.rejects(start('watch',false));assert.equal(env.calls.length,0)
})
test('模拟从实例列表进入并复核，无提交，无第二轮',async()=>{
  const {env,start,resume}=mock()
  await start('simulate');const n=env.calls.length
  assert.deepEqual(env.calls,['scan','enter','configure','scan','select'])
  assert.equal(env.job?.phase,'READY');await resume();assert.equal(env.calls.length,n);assert.equal(env.notes.length,0)
})
test('手动接管选机页，不重复导航，成功核对后只提醒一次',async()=>{
  const {env,start,resume}=mock()
  await start('watch',true,true);await resume()
  assert.ok(!env.calls.includes('enter'));assert.equal(env.notes.length,1)
  assert.deepEqual(matchNew(env.job!,page),[target])
  assert.deepEqual(matchNew(env.job!,{...page,complete:false}),[])
})
test('忽略型号顺序、页面默认选中和报价高低，抢第一台满足硬条件的主机',async()=>{
  const {env,start}=mock()
  env.clone.hosts=[
    {...host,id:'A1机',selected:false,free:0},
    {...host,id:'Z3机',selected:false,gpu:'TEST Plus',cents:890},
    {...host,id:'A2机',selected:true,cents:100,free:4}
  ]
  await start('once',false,true)
  assert.equal(env.job!.phase,'VERIFYING')
  assert.equal(env.job!.picked?.id,'Z3机')
  assert.equal(env.calls.filter(x=>x==='select').length,1)
})
test('源运行或地区改变均不允许进入',async()=>{
  const {env,start}=mock()
  env.list.sources[0].status='运行中 无卡模式';await assert.rejects(start())
  env.list.sources[0]={...source,region:'不同区'};await assert.rejects(start())
  assert.ok(!env.calls.includes('enter'))
})
test('空闲不足持续监控，状态序列化后新工作器恢复，仅到期刷新一次',async()=>{
  const {env,start,resume}=mock()
  env.clone.hosts[0].free=0;await start()
  assert.equal(env.job!.phase,'MONITORING');await resume();assert.equal(env.job!.checks,1)
  env.now=env.job!.next;env.clone.hosts[0].free=2;await resume()
  assert.equal(env.job!.checks,2);assert.equal(env.calls.filter(x=>x==='reload').length,1)
  assert.equal(env.notes.length,1);assert.equal(env.job!.phase,'READY')
})
test('暂停、继续、停止与超时唤醒不补刷',async()=>{
  const {env,start,resume}=mock()
  env.clone.hosts[0].free=0;await start()
  const n=env.calls.length
  env.job!.phase='PAUSED';await resume();assert.equal(env.calls.length,n);assert.ok(locked(env.job!))
  await resume('resume');assert.equal(env.job!.phase,'MONITORING')
  assert.ok(!env.calls.includes('reload'))
  env.now=env.job!.until+1;await resume();assert.equal(env.job!.phase,'STOPPED')
  await resume();assert.ok(!locked(env.job!));assert.ok(!env.calls.includes('reload'))
})
test('登录失效或清单变化暂停，网络失败指数退避至上限',async()=>{
  for(const cause of ['login','offline','changed']){
    const {env,start,resume}=mock()
    env.clone.hosts[0].free=0;await start();env.fault=cause;env.now=env.job!.next
    if(cause==='changed')env.list.sources.push(target)
    if(cause==='offline')env.job!.plan.failures=2
    await resume()
    if(cause==='offline'){
      assert.equal(env.job!.phase,'BACKOFF');assert.equal(env.job!.next-env.now,plan.interval*2000);env.now=env.job!.next;await resume()
    }
    assert.equal(env.job!.phase,cause==='login'?'LOGIN_REQUIRED':'PAUSED');assert.equal(env.notes.length,1)
  }
})
test('二次核价上涨禁止备单，恢复后再检查',async()=>{
  const {env,start}=mock();env.fault='price';await start()
  assert.equal(env.job!.phase,'BACKOFF');assert.equal(env.job!.picked,undefined)
})
test('重试连续计数，无库存正常读表会清零，身份异常无需等到阈值',async()=>{
  const {env,start,resume}=mock()
  env.clone.hosts[0].free=0;await start('once',true,true)
  env.fault='offline';env.now=env.job!.next;await resume()
  assert.equal(env.job!.errors,1)
  env.fault='';env.now=env.job!.next;await resume()
  assert.equal(env.job!.phase,'MONITORING');assert.equal(env.job!.errors,0)
  env.fault='login';env.now=env.job!.next;await resume()
  assert.equal(env.job!.phase,'LOGIN_REQUIRED');assert.equal(env.job!.errors,0)
})
test('提交后断线必须锁定，不能退避、继续或发出第二次提交',async()=>{
  const {env,start,resume}=mock()
  env.fault='unknown'
  await start('once',true,true)
  assert.equal(env.job!.phase,'VERIFYING');assert.equal(env.job!.next,0)
  await resume();await resume('change');await resume('resume')
  assert.equal(env.calls.filter(x=>x==='submit').length,1)
})
test('变更授权范围或延长监控时间会在提交前暂停',async()=>{
  for(const mutate of [(j:Job)=>{j.plan.copy=!j.plan.copy},(j:Job)=>{j.plan.count++},(j:Job)=>{j.until+=10000},(j:Job)=>{j.account='other'},(j:Job)=>{j.id='other'}]){
    const {env,start,resume}=mock()
    env.clone.hosts[0].free=0;await start('once',true,true)
    mutate(env.job!);env.clone.hosts[0].free=2;await resume('change')
    assert.equal(env.job!.phase,'PAUSED');assert.ok(!env.calls.includes('submit'))
  }
})
test('单次抢卡预授权后命中直接提交一次，无二次确认和重放',async()=>{
  const {env,start,resume}=mock()
  env.clone.hosts[0].free=0
  await start('once',true,true)
  assert.equal(env.job!.phase,'MONITORING')
  assert.equal(env.job!.next-env.now,1000)
  const n=env.calls.length
  env.clone.hosts[0].free=2
  env.now+=100
  await resume('change')
  assert.equal(env.job!.phase,'VERIFYING')
  assert.deepEqual(env.calls.slice(n),['inspect','scan','select','submit'])
  await resume('change');await resume()
  assert.equal(env.calls.length,n+4)
  assert.equal(env.notes.length,1)
})
test('非命中 DOM 事件不提前、不推迟正常刷新，重启后保持原计划',async()=>{
  const {env,start,resume}=mock()
  env.clone.hosts[0].free=0;await start()
  const deadline=env.job!.next
  for(let i=0;i<3;i++){
    env.now+=250;await resume('change')
    assert.equal(env.job!.next,deadline)
  }
  assert.ok(!env.calls.includes('reload'))
  env.now=deadline;await resume()
  assert.equal(env.calls.filter(x=>x==='reload').length,1)
  assert.equal(env.job!.next,deadline+1000)
})
test('未启用等待、模拟、已暂停、退避、提交不明时不响应库存信号',async()=>{
  for(const mode of ['once','simulate'] as const){
    const {env,start,resume}=mock()
    env.clone.hosts[0].free=0;await start(mode,false)
    const n=env.calls.length
    assert.equal(env.job!.phase,'STOPPED');await resume('change');assert.equal(n,env.calls.length)
  }
  const {env,start,resume}=mock()
  env.clone.hosts[0].free=0;await start()
  const n=env.calls.length
  for(const phase of ['PAUSED','BACKOFF','VERIFYING','READY','RECORDED'] as const){
    env.job!.phase=phase;await resume('change');assert.equal(n,env.calls.length)
  }
  env.job!.attempted=env.now;env.job!.phase='MONITORING'
  await resume('change');env.now=env.job!.next;await resume()
  assert.equal(n,env.calls.length)
})
async function approval():Promise<Approval>{
  const {env,start}=mock();await start()
  const job=env.job!
  job.mode='auto';job.phase='VALIDATING';job.plan.copy=true
  return {task:job,sourceId:source.id,copy:true,until:job.until,account:list.account,quantity:1,lockedHourly:640,day:0,platformApproved:true,userApproved:true,selected:host}
}
test('离线事务并发争用，崩溃后结果未知不可重放',async()=>{
  const db=new IDBFactory(),a=await approval()
  const results=await Promise.allSettled([new Journal(db).begin(a,10000),new Journal(db).begin(a,10000)])
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
  const j=new Journal(db)
  const state=await j.reconcile({taskId:a.task.id,sourceId:a.sourceId,page:list},10001)
  assert.equal(state.phase,'VERIFYING')
  await assert.rejects(j.begin(a,10002))
  await assert.rejects(j.begin(await approval(),10002))
})
test('离线授权拒绝未锁价、附加费用、过期及更换来源',async()=>{
  const a=await approval()
  for(const patch of [{lockedHourly:639},{day:1},{until:1},{copy:false},{sourceId:target.id},{userApproved:false},{platformApproved:false}]){
    await assert.rejects(new Journal(new IDBFactory()).begin({...a,...patch},10000))
  }
})
test('离线受理、可用、两盘复制分阶段，成功禁止重放',async()=>{
  const j=new Journal(new IDBFactory()),a=await approval()
  await j.begin(a,10000)
  const base={taskId:a.task.id,sourceId:a.sourceId,page,target:target.id}
  assert.equal((await j.reconcile({...base,accepted:true,target:source.id},10001)).phase,'ACCEPTED')
  assert.equal((await j.reconcile({...base,usable:true},10002)).phase,'USABLE')
  assert.equal((await j.reconcile({...base,systemCopied:true},10003)).phase,'CLONING')
  const result=await j.reconcile({...base,dataCopied:true},10004)
  assert.equal(result.phase,'SUCCESS');assert.equal(result.target,target.id)
  await assert.rejects(j.begin(a,10005))
})
test('离线明确拒绝且核对原清单后才接受新授权，复制失败不重建',async()=>{
  const j=new Journal(new IDBFactory()),a=await approval(),b=await approval()
  await j.begin(a,10000)
  const base={taskId:a.task.id,sourceId:a.sourceId,rejected:true}
  assert.equal((await j.reconcile({...base,page},10001)).phase,'VERIFYING')
  assert.equal((await j.reconcile({...base,page:list},10002)).phase,'REJECTED')
  await j.begin(b,10003)
  assert.equal((await j.reconcile({sourceId:b.sourceId,taskId:b.task.id,page,accepted:true,target:target.id,copyFailed:true},10004)).phase,'COPY_FAILED')
  await assert.rejects(j.begin(a,10005))
})
