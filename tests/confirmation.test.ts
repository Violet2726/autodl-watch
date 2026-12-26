import {test} from 'node:test'
import assert from 'node:assert/strict'
import {account} from '../src/content/dom'
import {execute} from '../src/content/actions'
import {waitForPrompt} from '../src/content/confirmation'
import {adaMarkup,adaText,host,install,plan,source} from './fixture'

async function simulate(html:string,mutate?:()=>void){
  const w=install(),events:string[]=[]
  const original=document.querySelector('button')!
  const ctrl=new AbortController()
  const cmd={op:'confirmOnce' as const,prompt:'ada-11.3' as const,taskId:'test',account:await account(),sourceId:source.id,plan,
    until:Date.now()+30000,expected:{...host,at:Date.now()}}
  original.onclick=()=>{
    events.push('first')
    original.disabled=true
    original.classList.add('is-loading')
    setTimeout(()=>{
      document.body.insertAdjacentHTML('beforeend',html)
      for(const b of document.querySelectorAll<HTMLButtonElement>('.el-message-box button')){
        b.onclick=()=>events.push(b.textContent!)
      }
      mutate?.()
    },1)
  }
  const run=()=>execute(cmd,ctrl.signal)
  return {w,events,run}
}
test('创建后异步弹出已核实的兼容提示，仅在本次提交中点击继续一次',async()=>{
  const {w,events,run}=await simulate(adaMarkup)
  await run();assert.deepEqual(events,['first','继续'])
  await assert.rejects(run())
  assert.deepEqual(events,['first','继续']);w.close()
})
test('费用、额外条款、版本变化、多个弹窗和重复按钮均不放行',async()=>{
  for(const html of [
    adaMarkup.replace(adaText,'测试费用信息 ￥4.00/时'),
    adaMarkup.replace(adaText,adaText+'其他条件'),
    adaMarkup.replace('11.3','12.0'),adaMarkup+adaMarkup,
    adaMarkup.replace('重新选择','继续'),
    adaMarkup.replace('重新选择','重新选择<input>'),
    adaMarkup.replace('el-button--primary','el-button--primary is-disabled')
  ]){
    const {w,events,run}=await simulate(html)
    await assert.rejects(run())
    assert.deepEqual(events,['first']);w.close()
  }
})
test('二次确认前复核价格、已选主机、账号、创建中状态与库存',async()=>{
  for(const mutate of [
    ()=>document.querySelector('.sum .num')!.textContent='1.00',
    ()=>document.querySelector('.machineId')!.textContent='T5机',
    ()=>document.querySelector('.user-info span')!.textContent='other',
    ()=>document.querySelector('.operation button')!.classList.remove('is-loading'),
    ()=>document.querySelector('tbody tr')!.children[3].textContent='0 / 4',
    ()=>document.body.insertAdjacentHTML('beforeend','<div role="alert">访问频繁</div>')
  ]){
    const {w,events,run}=await simulate(adaMarkup,mutate)
    await assert.rejects(run())
    assert.deepEqual(events,['first']);w.close()
  }
})
test('预先存在的同款弹窗不能触发任一步付费点击',async()=>{
  const {w,events,run}=await simulate(adaMarkup)
  document.body.insertAdjacentHTML('beforeend',adaMarkup)
  await assert.rejects(run());assert.deepEqual(events,[]);w.close()
})
test('模板匹配有界等待，人工接管和超时不补点',async()=>{
  const w=install(),ctrl=new AbortController()
  await assert.rejects(waitForPrompt(ctrl.signal,Date.now()+20),/未等到|时限/)
  const waiting=waitForPrompt(ctrl.signal,Date.now()+1000)
  w.dispatchEvent(new w.Event('pointerdown'))
  await assert.rejects(waiting,/用户接管/)
  w.close()
})
