import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { CREATE_PROMPT, type Command, type Reply } from '../src/domain'
import assert from 'node:assert/strict'
import { account } from '../src/content/dom'
import { execute } from '../src/content/actions'
import { continueButton, waitForPrompt } from '../src/content/confirmation'
import { adaMarkup, adaText, host, install, plan, source, paidCard } from './fixture'

async function simulate(html: string, mutate?: () => void, card = paidCard()) {
  const w = install(card.html),
    events: string[] = []
  if (document.readyState !== 'complete')
    await new Promise((done) => w.addEventListener('load', done, { once: true }))
  const original = document.querySelector('button')!
  const ctrl = new AbortController()
  const cmd: Command = {
    op: 'confirmOnce' as const,
    prompt: CREATE_PROMPT,
    taskId: 'test',
    account: await account(),
    sourceId: source.id,
    ...card,
    until: Date.now() + 30000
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
const quoted = '创建并开机：T1机，RTX 4090 * 2卡，配置费用：￥6.40/时，日常费用：￥0.00/日'
test('受支持的兼容提示仅按明确型号及显存自动继续一次', async () => {
  for (const [gpu, text] of [
    ['RTX 5090', blackwell],
    ['vGPU-32GB', adaText]
  ]) {
    const { w, events, run } = await simulate(adaMarkup.replace(adaText, text), undefined, paidCard(gpu, 32))
    try {
      await run()
      await assert.rejects(run())
      assert.deepEqual(events, ['first', '继续'])
    } finally {
      w.close()
    }
  }
})
test('同结构的无关弹窗、额外条款、限流、账号操作和冲突报价均不属于本单', async () => {
  for (const body of [
    '解除访问限制后继续',
    '余额不足，请充值',
    '费用 ￥6.40/时',
    quoted,
    '授权登录',
    '释放实例',
    adaText + '，另收服务费',
    adaText.replace('11.3', '12.0'),
    ...[
      ['6.40', '6.41'],
      ['0.00', '1.00'],
      ['T1机', 'T4机'],
      ['2卡', '1卡'],
      ['4090', 'Other'],
      ['/时', '/月']
    ].map(([a, b]) => quoted.replace(a, b))
  ]) {
    const { w, events, run } = await simulate(adaMarkup.replace(adaText, body))
    try {
      await assert.rejects(run())
      assert.deepEqual(events, ['first'])
    } finally {
      w.close()
    }
  }
})
test('按钮稍晚出现仍识别首次创建框，替换的弹窗不再继续', async () => {
  for (const replaced of [false, true]) {
    const html = adaMarkup.slice(0, adaMarkup.indexOf('<div class="el-message-box__btns">')) + '</div></div>'
    const { w, events, run } = await simulate(html, () => {
      setTimeout(() => {
        if (replaced) document.querySelector('.el-overlay')!.outerHTML = adaMarkup
        else
          document
            .querySelector('.el-message-box')!
            .insertAdjacentHTML(
              'beforeend',
              '<div class="el-message-box__btns"><button type="button">重新选择</button><button type="button" class="el-button--primary">继续</button></div>'
            )
        document.querySelector('.el-button--primary')!.addEventListener('click', () => events.push('继续'))
      }, 1)
    })
    try {
      if (replaced) await assert.rejects(run())
      else await run()
      assert.deepEqual(events, replaced ? ['first'] : ['first', '继续'])
    } finally {
      w.close()
    }
  }
})
test('多个弹窗、表单或不唯一的继续按钮均不放行', async () => {
  for (const html of [
    adaMarkup + adaMarkup,
    adaMarkup.replace('<button type="button">重新选择</button>', ''),
    adaMarkup.replace('重新选择', '删除实例'),
    adaMarkup.replace(
      '<div class="el-message-box__btns">',
      '<div>自动充值</div><div class="el-message-box__btns">'
    ),
    adaMarkup.replace(adaText, adaText + '<a href="#">付费条款</a>'),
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
    () => window.dispatchEvent(new window.Event('blur')),
    () => window.dispatchEvent(new window.Event('keydown')),
    () => window.history.replaceState({}, '', location.href + '&x=1'),
    () => window.history.replaceState({}, '', location.href.replace('copy_data_disk=1', 'copy_data_disk=')),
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
  await assert.rejects(
    waitForPrompt(ctrl.signal, Date.now() + 20, () => {}),
    /未等到|时限/
  )
  const waiting = waitForPrompt(ctrl.signal, Date.now() + 1000, () => {})
  w.dispatchEvent(new w.Event('pointerdown'))
  await assert.rejects(waiting, /用户接管/)
  w.close()
})
test('打包网页脚本要求同一文档内完成本次付费选机，取消、跨任务和重放均无效', async () => {
  const card = paidCard('RTX 5090', 32)
  const w = install(card.html)
  if (document.readyState !== 'complete')
    await new Promise((done) => w.addEventListener('load', done, { once: true }))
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
    const documentKey = await new Promise<string | undefined>((ok) => {
      receive({ channel: 'watch-page', op: 'scan' }, { id: 'test' }, (r) =>
        ok(typeof r !== 'boolean' && r.ok ? r.page.documentKey : undefined)
      )
    })
    assert.ok(documentKey)
    const common = {
      channel: 'watch-page',
      account: await account(),
      plan: card.plan,
      documentKey,
      until: Date.now() + 30000,
      sourceId: source.id,
      expected: card.expected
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
    await send('select', 'task')
    w.dispatchEvent(new w.Event('pointerdown'))
    assert.equal(await send('confirmOnce', 'task'), false)
    await send('select', 'task')
    common.until++
    assert.equal(await send('confirmOnce', 'task'), false)
    assert.deepEqual(clicks, [])
    assert.equal(await send('select', 'task'), true)
    const stock = document.querySelector('tbody tr')!.children[3]
    stock.textContent = '0 / 4'
    const lost = await new Promise<Reply | boolean>((ok) =>
      receive({ ...common, op: 'confirmOnce', taskId: 'task', prompt: CREATE_PROMPT }, { id: 'test' }, ok))
    assert.ok(typeof lost !== 'boolean' && !lost.ok && lost.kind === '库存')
    assert.deepEqual([...lost.notClicked!], ['task', documentKey])
    assert.deepEqual(clicks, [])
    stock.textContent = '2 / 4'
    assert.equal(await send('confirmOnce', 'task'), false)
    assert.equal(await send('select', 'task'), true)
    const results = await Promise.all([send('confirmOnce', 'task'), send('confirmOnce', 'task')])
    assert.deepEqual(results, [true, false])
    assert.equal(await send('confirmOnce', 'task'), false)
    assert.deepEqual(clicks, ['创建', '继续'])
  } finally {
    w.close()
  }
})

test('创建前已挂载的隐藏确认框稍后显示也不具备本次授权', async () => {
  const { w, events, run } = await simulate('', () => {
    document.querySelector<HTMLElement>('.el-overlay')!.hidden = false
  })
  try {
    document.body.insertAdjacentHTML(
      'beforeend',
      adaMarkup.replace('<div class="el-overlay', '<div hidden class="el-overlay')
    )
    await assert.rejects(run(), /先前/)
    assert.deepEqual(events, ['first'])
  } finally {
    w.close()
  }
})

test('兼容提示必须与当前卡型及网页可核实的 CUDA 能力一致', async (t) => {
  for (const [gpu, cuda, message] of [
    ['RTX 4090', '13.2', blackwell],
    ['RTX 5090', '13.2', adaText],
    ['RTX 5090', '12.6', blackwell],
    ['RTX 3090', '13.2', adaText],
    ['vGPU-32GB', '11.2', adaText]
  ]) {
    const w = install()
    t.after(() => w.close())
    document.body.insertAdjacentHTML('beforeend', adaMarkup.replace(adaText, message))
    const box = document.querySelector<HTMLElement>('.el-message-box')!
    const cmd: Command = {
      op: 'confirmOnce',
      prompt: CREATE_PROMPT,
      taskId: 'quoted',
      documentKey: 'fixture',
      account: await account(),
      plan: { ...plan, models: [gpu], cuda: '' },
      sourceId: source.id,
      until: Date.now() + 30000,
      expected: { ...host, gpu, cuda, at: Date.now() }
    }
    assert.throws(() => continueButton(box, cmd), /不符/)
  }
})

test('同架构文案不能证明陌生型号或显存，匹配价格的费用弹窗也留给本人', async () => {
  for (const [card, prompt] of [
    [paidCard('TESTX'), adaText],
    [paidCard('RTX 4090 Custom'), adaText],
    [paidCard('RTX 4090', 32), adaText],
    [paidCard('RTX 5090 D', 32), blackwell],
    [paidCard(), quoted]
  ] as const) {
    const { w, events, run } = await simulate(adaMarkup.replace(adaText, prompt), undefined, card)
    try {
      await assert.rejects(run(), /未自动继续/)
      assert.deepEqual(events, ['first'])
    } finally {
      w.close()
    }
  }
})
test('创建点击后金额变化不得自动继续', async () => {
  const increased = await simulate(adaMarkup, () => {
    document.querySelector('.sum .num')!.textContent = '6.41'
  })
  try {
    await assert.rejects(increased.run(), /报价/)
    assert.deepEqual(increased.events, ['first'])
  } finally {
    increased.w.close()
  }
})

test('同一主机在首次点击前正常变价，费用摘要稍晚同步时使用最终核对价且只点击一次', async (t) => {
  for (const cents of [219, 490]) {
    const { w, events, run } = await simulate(adaMarkup)
    t.after(() => w.close())
    document.querySelector('.price span')!.textContent = '￥' + (cents / 100).toFixed(2)
    setTimeout(() => (document.querySelector('.sum .num')!.textContent = ((cents * 2) / 100).toFixed(2)), 90)
    const page = await run()
    assert.ok(page.kind === 'clone' && page.hosts[0].cents === cents)
    await assert.rejects(run())
    assert.deepEqual(events, ['first', '继续'])
  }
})
test('创建之后即使单价与整机价同步变化也不自动继续', async (t) => {
  const { w, events, run } = await simulate(adaMarkup, () => {
    document.querySelector('.price span')!.textContent = '￥4.20'
    document.querySelector('.sum .num')!.textContent = '8.40'
  })
  t.after(() => w.close())
  await assert.rejects(run(), /报价变化/)
  await assert.rejects(run())
  assert.deepEqual(events, ['first'])
})
test('同步报价期间新增日费或库存不足，创建按钮保持未点击', async (t) => {
  for (const charge of [false, true]) {
    const card = paidCard()
    const { w, events, run } = await simulate(adaMarkup, undefined, card)
    t.after(() => w.close())
    document.querySelector('.price span')!.textContent = '￥4.20'
    setTimeout(() => {
      document.querySelector('.sum .num')!.textContent = '8.40'
      if (charge) document.querySelectorAll('.sum .num')[1].textContent = '0.01'
      else document.querySelector('tbody tr')!.children[3].textContent = '0 / 4'
    }, 40)
    await assert.rejects(run(), /日费|库存/)
    assert.deepEqual(events, [])
  }
})

test('提交前变价时小时费先同步、日费稍后出现，禁止点击创建', async (t) => {
  const { w, events, run } = await simulate(adaMarkup)
  t.after(() => w.close())
  document.querySelector('.price span')!.textContent = '￥4.20'
  const prices = document.querySelectorAll('.sum .num')
  setTimeout(() => {
    prices[0].textContent = '8.40'
    setTimeout(() => (prices[1].textContent = '0.01'), 45)
  }, 60)
  await assert.rejects(run(), /日费/)
  assert.deepEqual(events, [])
})

test('点创建后官网立即提示缺货，不再点继续或再次创建', async (t) => {
  const { w, events, run } = await simulate('<div class="el-message el-message--error" role="alert">当前主机空闲 GPU 不足，请重新选择主机。</div>')
  t.after(() => w.close())
  await assert.rejects(run(), {kind:'库存'})
  await assert.rejects(run(), /禁止重复/)
  assert.deepEqual(events, ['first'])
})
test('点击继续后的官网警告只上报分类一次，切换来源后忽略迟到消息', async (t) => {
  const { observeOrderNotice } = await import('../src/content/confirmation')
  for (const kind of ['stock','error','navigated','hidden']) {
    const w = install()
    t.after(() => w.close())
    const notices: string[] = []
    observeOrderNotice(value => notices.push(value))
    if (kind === 'navigated') w.history.pushState({}, '', '/console/instance/list')
    if (kind === 'hidden') w.dispatchEvent(new w.Event('pagehide'))
    document.body.insertAdjacentHTML('beforeend','<div class="el-message el-message--error">' +
      (kind === 'stock' ? 'GPU 库存不足' : '不应上报的原始错误内容') + '</div>')
    await new Promise<void>((ok) => setImmediate(ok))
    document.body.append(document.createElement('p'))
    await new Promise<void>((ok) => setImmediate(ok))
    assert.deepEqual(notices, kind === 'stock' || kind === 'error' ? [kind] : [])
  }
})
