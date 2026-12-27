import { test } from 'node:test'
import assert from 'node:assert/strict'
import { install, listMarkup, plan, source } from './fixture'
import { execute } from '../src/content/actions'
import { account } from '../src/content/dom'

function mockMenu(quota: number) {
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
        '<div class="el-dialog__footer">今天剩余克隆次数：' +
        quota +
        '次<button type="button">取消</button><button type="button">继续</button></div>'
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
