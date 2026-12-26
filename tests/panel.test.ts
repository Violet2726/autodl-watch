import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {JSDOM} from 'jsdom'
import {clone,list,source} from './fixture'
import type {State} from '../src/domain'
test('打包侧栏默认模拟，显示来源和网页主机，隔离 HTML，禁止自动创建',async()=>{
  const w=new JSDOM(readFileSync('dist/panel.html','utf8'),{runScripts:'outside-only',url:'https://extension.invalid/'}).window
  let onChange!:(changes:object,area:string)=>void
  const sent:unknown[]=[]
  const state:State={logs:[],revision:1,presets:[],bind:{at:10000,tab:2,page:list}}
  let saved:unknown
  Object.assign(w,{chrome:{storage:{local:{get:async()=>({state}),set:async(data:unknown)=>{saved=data},remove:async()=>{saved=undefined}},onChanged:{addListener:(f:typeof onChange)=>{onChange=f}}},runtime:{sendMessage:async(m:unknown)=>{sent.push(m);return{ok:true}}}}})
  try{
    w.eval(readFileSync('dist/panel.js','utf8'))
    await new Promise<void>(r=>setTimeout(r,15))
    const node=(id:string)=>w.document.getElementById(id) as HTMLInputElement
    assert.equal(w.document.querySelector('#modes .active')?.textContent,'模拟检查')
    assert.ok(!w.document.querySelector('[data-mode=auto]'))
    assert.equal(node('confirmOnce'),null)
    assert.equal(node('interval').value,'1')
    assert.equal(node('cuda').value,'13.0')
    w.document.querySelector<HTMLButtonElement>('[data-mode=once]')!.click()
    assert.ok(!node('consent').hidden)
    assert.ok(!node('authorization').hidden)
    assert.equal(node('payConsent').checked,false)
    assert.equal(node('start').disabled,true)
    node('payConsent').click();node('start').click()
    assert.equal(sent.length,0)
    node('permission').checked=true;node('interval').value='45'
    node('interval').dispatchEvent(new w.Event('input',{bubbles:true}))
    assert.equal(node('permission').checked,false)
    node('interval').value='0.5';node('minutes').value='19';node('failures').value='3'
    node('saveRun').click();await new Promise<void>(r=>setTimeout(r,5))
    assert.deepEqual(JSON.parse(JSON.stringify(saved)),{runDefaults:{interval:0.5,minutes:19,failures:3}})
    node('fast').click();await new Promise<void>(r=>setTimeout(r,5));assert.equal(node('interval').value,'1')
    w.document.querySelector<HTMLButtonElement>('[data-mode=simulate]')!.click()
    assert.equal(node('source').value,source.id)
    assert.equal(node('region').value,source.region)
    for(const id of ['card','whole','sort','order','minCpu','minRam','minDisk','allow','deny','target'])
      assert.equal(w.document.getElementById(id),null)
    assert.ok(node('minExpand'))
    node('start').click()
    await new Promise<void>(r=>setTimeout(r,15))
    assert.equal(sent.length,1)
    assert.equal((sent[0] as {input:{mode:string}}).input.mode,'simulate')
    onChange({state:{newValue:{...state,revision:2,bind:{tab:3,at:11000,page:{...clone,hosts:[{...clone.hosts[0],cpuModel:'<script>no</script>'}]}}}}},'local')
    assert.equal(node('total').textContent,'1')
    assert.match(node('rows').textContent!,/候选/)
    assert.equal(node('rows').querySelector('script'),null)
    assert.ok(node('copy').disabled)
  }finally{w.close()}
})
test('新开面板加载自定义运行设置，不继承过往付费或刷新许可',async()=>{
  const w=new JSDOM(readFileSync('dist/panel.html','utf8'),{runScripts:'outside-only',url:'https://extension.invalid/'}).window
  const runDefaults={interval:0.3,minutes:17,failures:4}
  Object.assign(w,{chrome:{storage:{local:{get:async()=>({runDefaults})},onChanged:{addListener:()=>{}}}}})
  try{
    w.eval(readFileSync('dist/panel.js','utf8'))
    await new Promise<void>(r=>setTimeout(r,10))
    const node=(id:string)=>w.document.getElementById(id) as HTMLInputElement
    for(const [key,value] of Object.entries(runDefaults))assert.equal(node(key).value,String(value))
    assert.ok(!node('permission').checked&&!node('payConsent').checked)
    assert.equal(w.document.querySelector('#modes .active')?.textContent,'模拟检查')
  }finally{w.close()}
})
test('面板打开、页面加载、切换标签后自动读取，已有自选型号不被覆盖',async()=>{
  const w=new JSDOM(readFileSync('dist/panel.html','utf8'),{runScripts:'outside-only',url:'https://extension.invalid/'}).window
  const wait=()=>new Promise<void>(r=>setTimeout(r,160))
  let notify!:(changes:object,area:string)=>void
  let activated!:()=>void,updated!:(id:number,c:object,t:object)=>void
  let count=0
  const state:State={revision:0,logs:[],presets:[]}
  const ops:string[]=[]
  Object.assign(w,{chrome:{
    storage:{local:{get:async()=>({state})},onChanged:{addListener:(fn:typeof notify)=>{notify=fn}}},
    tabs:{onActivated:{addListener:(fn:typeof activated)=>{activated=fn},removeListener:()=>{}},
      onUpdated:{addListener:(fn:typeof updated)=>{updated=fn},removeListener:()=>{}}},
    runtime:{sendMessage:async(m:{op:string})=>{
      ops.push(m.op);count++
      notify({state:{newValue:{...state,revision:count,bind:{at:count,tab:2,page:clone}}}},'local')
      return {ok:true}
    }}
  }})
  try{
    w.eval(readFileSync('dist/panel.js','utf8'))
    await wait()
    const field=w.document.querySelector<HTMLTextAreaElement>('#models')!
    assert.equal(w.document.querySelectorAll('#available button').length,clone.choices.length)
    assert.equal(field.value,clone.models.join(', '))
    w.document.querySelector<HTMLButtonElement>('#available button')!.click()
    assert.equal(field.value,clone.models[1])
    activated();activated();await wait()
    updated(2,{status:'complete'},{active:true});await wait()
    assert.equal(field.value,clone.models[1])
    assert.deepEqual(ops,['autoScan','autoScan','autoScan'])
  }finally{w.close()}
})
