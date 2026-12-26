import {scope} from '../src/authorization'
import {test} from 'node:test'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import assert from 'node:assert/strict'
import {SITE,LIST,CLONE,type State} from '../src/domain'
import {clone,list,plan,source} from './fixture'

test('打包工作器使用同一闹钟，拒绝其他标签和旧任务，变更只唤醒本地复核',async()=>{
  type Msg={op:string;channel:string;job?:string;input?:unknown;due?:number}
  type Sender={tab?:{id:number};url:string;id:string;frameId:number}
  type Result={ok?:boolean;message?:string}
  type Listener=(msg:Msg,sender:Sender,reply:(r:Result)=>void)=>boolean|undefined
  let receive!:Listener
  const alarms=new Map<string,{scheduledTime:number}>()
  const actions:string[]=[]
  let free=0,armed=0
  let activeTab=2
  const testURL='chrome-extension://test/panel.html'
  let state:State={presets:[],logs:[],revision:1,bind:{tab:2,at:100,page:clone}}
  const ignore=async()=>{}
  const stub={addListener:()=>{}}
  const chrome={
    sidePanel:{setPanelBehavior:ignore},
    action:{setBadgeText:ignore,setBadgeBackgroundColor:ignore},
    alarms:{onAlarm:stub,clear:async (id:string)=>alarms.delete(id),get:async(id:string)=>alarms.get(id),
      create:async(id:string,o:{when?:number})=>{alarms.set(id,{scheduledTime:o.when??Date.now()+120000})}},
    storage:{local:{setAccessLevel:ignore,get:async()=>({state:structuredClone(state)}),
      set:async(o:{state:State})=>{state=structuredClone(o.state)}}},
    runtime:{id:'test',getURL:()=>testURL,onInstalled:stub,onStartup:stub,
      onMessage:{addListener:(cb:Listener)=>{receive=cb}},sendMessage:async()=>true},
    offscreen:{hasDocument:async()=>true},notifications:{create:ignore},
    tabs:{
      query:async(q:{active?:boolean})=>q.active?[{id:activeTab,url:SITE+(activeTab===2?CLONE:LIST)}]:[{id:1,url:SITE+LIST}],
      get:async(id:number)=>({id,url:SITE+(id===1?LIST:CLONE),active:id===2,status:'complete'}),
      reload:async()=>actions.push('reload'),
      sendMessage:async(id:number,m:Msg)=>{
        actions.push(m.op)
        if(m.op==='confirmOnce'){
          assert.equal(state.job?.phase,'CONFIRMING')
          assert.ok(state.job?.attempted)
        }
        if(m.op==='listen')armed=m.due!
        if(m.op==='listen'||m.op==='unlisten')return true
        const p=structuredClone(clone)
        p.hosts[0].free=free;p.hosts[0].at=Date.now()
        return {ok:true,page:id===1?list:p}
      }
    }
  }
  runInNewContext(readFileSync('dist/worker.js','utf8'),{chrome,structuredClone,crypto,URL,Date,setTimeout,clearTimeout,console})
  const send=async(op:string,input?:unknown,tab?:number,job=state.job?.id)=>new Promise<Result>(resolve=>{
    const m:Msg={op,input,job,due:typeof input==='number'?input:undefined,channel:tab?'watch-stock':'watch-panel'}
    if(!receive(m,{frameId:0,tab:tab?{id:tab}:undefined,url:tab?SITE+CLONE:testURL,id:'test'},resolve))resolve({})
  })
  assert.ok((await send('autoScan')).ok)
  assert.equal(state.bind?.page.kind,'clone')
  assert.deepEqual(state.catalogs?.[0].choices,plan.models)
  assert.deepEqual(actions,['scanReady'])
  const request={tab:2,at:state.bind!.at,mode:'once',plan,permission:true,sourceId:source.id}
  const grant={issued:Date.now(),platformAllowed:true,acceptPlatformRate:true,scope:scope(list.account,source.id,plan,true)}
  assert.equal((await send('start',request)).ok,false)
  assert.equal((await send('start',{...request,authorization:{...grant,platformAllowed:false}})).ok,false)
  assert.equal((await send('start',{...request,authorization:grant,plan:{...plan,count:1}})).ok,false)
  const res=await send('start',{...request,authorization:grant})
  assert.ok(res.ok,res.message)
  assert.equal(state.job!.phase,'MONITORING')
  assert.equal(actions.at(-1),'listen')
  const deadline=alarms.get('watch-next')
  assert.equal(armed,state.job!.next)
  assert.equal(armed-state.job!.last,1000)
  assert.ok(deadline&&deadline.scheduledTime>armed)
  const n=actions.length
  activeTab=1
  await send('autoScan')
  assert.equal(state.bind?.tab,2)
  activeTab=2
  await send('due',armed,2)
  await send('due',armed-10000,2)
  await send('changed',null,3)
  await send('changed',null,2,'earlier')
  assert.equal(actions.length,n)
  free=1;await send('changed',null,2)
  assert.equal(alarms.get('watch-next'),deadline)
  free=2;await send('changed',null,2)
  assert.equal(state.job!.phase,'VERIFYING')
  assert.equal(alarms.size,0);assert.equal(actions.at(-1),'unlisten')
  assert.ok(!actions.includes('reload'))
  assert.equal(actions.filter(a=>a==='confirmOnce').length,1)
  await send('confirmOnce',state.job!.id)
  assert.equal(state.job!.phase,'VERIFYING')
  const legacy={...plan,sort:'price',whole:1000,allow:['T1']}
  state.presets=[{name:'old',plan:legacy}]
  state.job!.plan=legacy
  const savedId=state.job!.id
  runInNewContext(readFileSync('dist/worker.js','utf8'),{chrome,structuredClone,crypto,URL,Date,setTimeout,clearTimeout,console})
  await send('confirmOnce',savedId)
  assert.equal(state.job!.phase,'VERIFYING')
  assert.deepEqual(state.presets[0].plan,plan)
  assert.deepEqual(state.job!.plan,plan)
  await send('changed',null,2)
  await send('confirmOnce',state.job!.id)
  assert.equal(actions.filter(x=>x==='confirmOnce').length,1)
  assert.equal(state.job!.phase,'VERIFYING')
})
