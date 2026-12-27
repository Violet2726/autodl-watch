import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { CREATE_PROMPT, type Command, type Reply } from '../src/domain'
import assert from 'node:assert/strict'
import { account } from '../src/content/dom'
import { execute } from '../src/content/actions'
import { waitForPrompt } from '../src/content/confirmation'
import { adaMarkup, adaText, host, install, plan, source } from './fixture'

async function simulate(html: string, mutate?: () => void) {
  const w = install(),
    events: string[] = []
  const original = document.querySelector('button')!
  const ctrl = new AbortController()
  const cmd: Command = {
    op: 'confirmOnce' as const,
    prompt: CREATE_PROMPT,
    taskId: 'test',
    account: await account(),
    sourceId: source.id,
    plan,
    until: Date.now() + 30000,
    expected: { ...host, at: Date.now() }
  }
  original.onclick = () => {
    events.push('first')
    original.disabled = true
    original.classList.add('is-loading')
    setTimeout(() => {
      document.body.insertAdjacentHTML('beforeend', html)
      for (const b of document.querySelectorAll<HTMLButtonElement>('.el-message-box button')) {
        b.onclick = () => events.push(b.textContent!)
      }
      mutate?.()
    }, 1)
  }
  const run = () => execute(cmd, ctrl.signal)
  return { w, events, run }
}
test('创建后异步弹出已核实的兼容提示，仅在本次提交中点击继续一次', async () => {
  const { w, events, run } = await simulate(adaMarkup)
  await run()
  assert.deepEqual(events, ['first', '继续'])
  await assert.rejects(run())
  assert.deepEqual(events, ['first', '继续'])
  w.close()
})
const blackwell = '您当前选择的为Blackwell架构的GPU（如50系列等），该架构的GPU需使用CUDA12.8及以上版本的CUDA'
test('Blackwell、费用提示及其他正文均按同一个创建弹框处理，只点击一次继续', async () => {
  for (const html of [
    adaMarkup.replace(adaText, blackwell),
    adaMarkup.replace(adaText, '测试费用信息 ￥4.00/时'),
    adaMarkup.replace(adaText, adaText + '其他条件'),
    adaMarkup.replace('11.3', '12.0'),
    adaMarkup
      .replace(adaText, '不同的提示内容')
      .replace('重新选择', '取消')
      .replace('el-icon-warning', 'el-icon-info')
  ]) {
    const { w, events, run } = await simulate(html)
    try {
      await run()
      await assert.rejects(run())
      assert.deepEqual(events, ['first', '继续'])
    } finally {
      w.close()
    }
  }
})
test('不读取确认正文，按钮异步渲染完成后立即通过', async () => {
  const html = adaMarkup.replace(/<div class="el-message-box__btns">.*$/, '</div></div>')
  const { w, events, run } = await simulate(html, () => {
    const message = document.querySelector('.el-message-box__message')!
    Object.defineProperty(message, 'innerText', {
      get() {
        throw Error('不应读取提示正文')
      }
    })
    setTimeout(() => {
      const box = document.querySelector('.el-message-box')!
      box.insertAdjacentHTML(
        'beforeend',
        '<div class="el-message-box__btns"><button type="button" class="el-button--primary">继续</button></div>'
      )
      box.querySelector('.el-button--primary')!.addEventListener('click', () => events.push('继续'))
    }, 1)
  })
  try {
    await run()
    assert.deepEqual(events, ['first', '继续'])
  } finally {
    w.close()
  }
})
test('多个弹窗、表单或不唯一的继续按钮均不放行', async () => {
  for (const html of [
    adaMarkup + adaMarkup,
    adaMarkup.replace('继续', '确认'),
    adaMarkup.replace('is-message-box', 'other'),
    adaMarkup.replace('el-button--primary', 'other'),
    adaMarkup.replace('el-button--primary', 'el-button--primary" disabled="disabled'),
    adaMarkup.replace('重新选择', '继续'),
    adaMarkup.replace('重新选择', '重新选择<input>'),
    adaMarkup.replace('el-button--primary', 'el-button--primary is-disabled')
  ]) {
    const { w, events, run } = await simulate(html)
    await assert.rejects(run())
    assert.deepEqual(events, ['first'])
    w.close()
  }
})
test('二次确认前复核价格、已选主机、账号、创建中状态与库存', async () => {
  for (const mutate of [
    () => (document.querySelector('.sum .num')!.textContent = '1.00'),
    () => (document.querySelector('.machineId')!.textContent = 'T5机'),
    () => (document.querySelector('.user-info span')!.textContent = 'other'),
    () => document.querySelector('.operation button')!.classList.remove('is-loading'),
    () => (document.querySelector('tbody tr')!.children[3].textContent = '0 / 4'),
    () => document.body.insertAdjacentHTML('beforeend', '<div role="alert">访问频繁</div>')
  ]) {
    const { w, events, run } = await simulate(adaMarkup, mutate)
    await assert.rejects(run())
    assert.deepEqual(events, ['first'])
    w.close()
  }
})
test('预先存在的同款弹窗不能触发任一步付费点击', async () => {
  const { w, events, run } = await simulate(adaMarkup)
  document.body.insertAdjacentHTML('beforeend', adaMarkup)
  await assert.rejects(run())
  assert.deepEqual(events, [])
  w.close()
})
test('模板匹配有界等待，人工接管和超时不补点', async () => {
  const w = install(),
    ctrl = new AbortController()
  await assert.rejects(waitForPrompt(ctrl.signal, Date.now() + 20), /未等到|时限/)
  const waiting = waitForPrompt(ctrl.signal, Date.now() + 1000)
  w.dispatchEvent(new w.Event('pointerdown'))
  await assert.rejects(waiting, /用户接管/)
  w.close()
})
test('打包网页脚本要求同一文档内完成本次付费选机，取消、跨任务和重放均无效', async () => {
  const w = install()
  type Receive = (message: object, sender: object, answer: (r: Reply | boolean) => void) => void
  let receive!: Receive
  const clicks: string[] = []
  const button = document.querySelector('button')!
  button.onclick = () => {
    clicks.push('创建')
    button.classList.add('is-loading')
    button.disabled = true
    document.body.insertAdjacentHTML('beforeend', adaMarkup.replace(adaText, blackwell))
    document.querySelector('.el-button--primary')!.addEventListener('click', () => clicks.push('继续'))
  }
  Object.defineProperty(w.crypto, 'subtle', { value: crypto.subtle })
  Object.assign(w, {
    TextEncoder,
    chrome: {
      runtime: {
        id: 'test',
        sendMessage: async () => true,
        onMessage: {
          addListener: (callback: Receive) => {
            receive = callback
          }
        }
      }
    }
  })
  try {
    w.eval(readFileSync('dist/content.js', 'utf8'))
    const common = {
      channel: 'watch-page',
      account: await account(),
      plan,
      until: Date.now() + 30000,
      sourceId: source.id,
      expected: { ...host, at: Date.now() }
    }
    const send = (op: string, taskId?: string) =>
      new Promise<boolean>((ok) => {
        receive({ ...common, op, taskId, prompt: CREATE_PROMPT }, { id: 'test' }, (r) =>
          ok(typeof r === 'boolean' ? r : r.ok)
        )
      })
    assert.equal(await send('confirmOnce', 'task'), false)
    assert.equal(await send('select'), true)
    assert.equal(await send('confirmOnce', 'task'), false)
    assert.equal(await send('select', 'task'), true)
    assert.equal(await send('confirmOnce', 'other'), false)
    await send('select', 'task')
    await send('cancel')
    assert.equal(await send('confirmOnce', 'task'), false)
    assert.deepEqual(clicks, [])
    assert.equal(await send('select', 'task'), true)
    const results = await Promise.all([send('confirmOnce', 'task'), send('confirmOnce', 'task')])
    assert.deepEqual(results, [true, false])
    assert.equal(await send('confirmOnce', 'task'), false)
    assert.deepEqual(clicks, ['创建', '继续'])
  } finally {
    w.close()
  }
})
