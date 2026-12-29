import { test } from 'node:test'
import assert from 'node:assert/strict'
import { install, listMarkup, plan, source } from './fixture'
import { execute } from '../src/content/actions'
import { account } from '../src/content/dom'

function mockMenu(quota: number, sparse = false) {
  const html = listMarkup.replace(
    '<button type="button" aria-controls="dropdown-menu-1">更多</button>',
    '<div class="el-dropdown"><button type="button" aria-haspopup="list" aria-controls="dropdown-menu-1">更多</button></div>'
  )
  const w = install(html, '/console/instance/list')
  const events: string[] = []
  document.querySelector('.el-dropdown')!.addEventListener('mouseenter', () => {
    events.push('hover')
    const ul = document.createElement('ul')
    ul.className = 'el-dropdown-menu'
    ul.id = 'dropdown-menu-1'
    ul.innerHTML = '<li aria-disabled="false"><span>克隆实例</span><span>新</span></li><li>释放实例</li>'
    document.body.append(ul)
    ul.lastElementChild!.addEventListener('click', () => events.push('forbidden'))
    ul.firstElementChild!.addEventListener('click', () => {
      events.push('open')
      const dialog = document.createElement('div')
      dialog.className = 'copy-dialog'
      dialog.setAttribute('role', 'dialog')
      dialog.innerHTML =
        '<div class="el-dialog__title">克隆实例</div><div role="alert">克隆后源实例不受影响，不会释放也不会清理数据</div>' +
        '<label><input type="checkbox" disabled checked>系统盘</label><label><input type="checkbox">数据盘</label>' +
        '<div class="content">优化稀疏文件拷贝：<div class="el-switch" role="switch" aria-checked="false"><input type="checkbox"></div></div>' +
        '<div class="el-dialog__footer">今天剩余克隆次数：' +
        quota +
        '次<button type="button">取消</button><button type="button">继续</button></div>'
      if (sparse) {
        const toggle = dialog.querySelector('[role=switch]')!
        toggle.setAttribute('aria-checked', 'true')
        toggle.querySelector('input')!.checked = true
      }
      document.body.append(dialog)
      dialog
        .querySelector('button:last-child')!
        .addEventListener('click', () =>
          events.push(
            dialog.querySelector<HTMLInputElement>('label input:not(:disabled)')!.checked ? 'copy' : 'system'
          )
        )
    })
  })
  document.body.insertAdjacentHTML(
    'beforeend',
    '<ul class="el-dropdown-menu" id="dropdown-menu-2"><li aria-disabled="false"><span>克隆实例</span></li></ul>'
  )
  document.querySelector('#dropdown-menu-2 li')!.addEventListener('click', () => events.push('wrong'))
  return { events, w }
}
async function enter(copy: boolean) {
  return execute(
    {
      op: 'enter',
      account: await account(),
      sourceId: source.id,
      plan: { ...plan, copy },
      until: Date.now() + 30000
    },
    new AbortController().signal
  )
}
test('悬停只展开源 ID 关联菜单，延迟遮罩消失后勾选数据盘', async () => {
  const { w, events } = mockMenu(1)
  const mask = document.createElement('div')
  mask.className = 'el-loading-mask'
  mask.getBoundingClientRect = () => new w.DOMRect(0, 0, 40, 40)
  document.body.append(mask)
  setTimeout(() => mask.remove(), 680)
  await enter(true)
  assert.deepEqual(events, ['hover', 'open', 'copy'])
})
test('仅系统盘路径不改变默认磁盘设置', async () => {
  const { events } = mockMenu(2)
  await enter(false)
  assert.deepEqual(events, ['hover', 'open', 'system'])
})
test('没有剩余克隆次数时禁止继续', async () => {
  const { events } = mockMenu(0)
  await assert.rejects(enter(false), /次数/)
  assert.deepEqual(events, ['hover', 'open'])
})

test('稀疏优化是独立选项。已开启或状态冲突时不改变它，也不继续进入选机', async (t) => {
  for (const mismatch of [true, false]) {
    const { w, events } = mockMenu(1, true)
    t.after(() => w.close())
    if (mismatch)
      document.addEventListener('click', () =>
        document.querySelector('[role=switch]')?.setAttribute('aria-checked', 'false')
      )
    await assert.rejects(enter(true), /稀疏/)
    assert.equal(document.querySelector<HTMLInputElement>('[role=switch] input')!.checked, true)
    assert.deepEqual(events, ['hover', 'open'])
  }
})
test('悬停只读取所选来源关联的可见详情，按配置容量而非使用百分比判断', async (t) => {
  for (const invalid of [true, false]) {
    const w = install(listMarkup, '/console/instance/list')
    t.after(() => w.close())
    const button = document.querySelector<HTMLButtonElement>('button[ariadescribedby]')!
    const details = document.getElementById(button.getAttribute('ariadescribedby')!)!
    const duplicate = details.cloneNode(true) as HTMLElement
    duplicate.hidden = false
    duplicate.id = 'el-popper-94'
    document.body.prepend(duplicate)
    details.querySelector('.harDisk div:last-child span:nth-child(2)')!.textContent = invalid
      ? '数据盘 83.9%'
      : '免费:50GB  付费:12GB'
    let clicks = 0
    document.addEventListener('click', () => clicks++)
    button.onmouseenter = () => (details.hidden = false)
    button.onmouseleave = () => (details.hidden = true)
    const read = execute({ op: 'scan', diskFor: source.id }, new AbortController().signal)
    if (invalid) await assert.rejects(read, /源数据盘/)
    else {
      const p = await read
      assert.ok(p.kind === 'list' && p.sources[0].diskGB === 62)
    }
    assert.equal(clicks, 0)
    assert.equal(details.hidden, true)
  }
})

test('旧选机文档即使一直加载也能安全预检，验证或来源变化仍必须阻断', async (t) => {
  const w = install()
  t.after(() => w.close())
  const key = await account()
  Object.defineProperty(document, 'readyState', { value: 'loading', configurable: true })
  const mask = document.createElement('div')
  mask.className = 'el-loading-mask'
  mask.getBoundingClientRect = () => new w.DOMRect(0, 0, 100, 80)
  document.body.append(mask)
  const ctrl = new AbortController()
  const check = { op: 'reloadCheck' as const, account: key, sourceId: source.id, plan, until: Date.now() + 80000 }
  await assert.rejects(execute(check, ctrl.signal), /未加载完成/)
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 30000 })
  const next = await execute(check, ctrl.signal)
  assert.ok(next.kind === 'clone' && !next.hosts.length)
  await assert.rejects(execute({ ...check, sourceId: 'wrong' }, ctrl.signal), /变化/)
  document.body.insertAdjacentHTML('beforeend', '<div role="alert">需要验证</div>')
  await assert.rejects(execute(check, ctrl.signal), /验证/)
})
