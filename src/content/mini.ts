import { CLONE, formatTime, type MiniLayout, type MiniView } from '../domain'

// 仅渲染任务摘要。页面里没有表单、授权、继续或创建接口，也不读取扩展存储。
let current: ReturnType<typeof mount> | undefined
export function showMini(view?: MiniView) {
  if (current && (!view || current.job !== view.job || !current.connected())) {
    current.remove()
    current = undefined
  }
  if (!view || location.pathname !== CLONE) return
  current ??= mount(view)
  current.render(view)
}
export function markSelecting(locked = false) {
  current?.selecting(locked)
}

function mount(view: MiniView) {
  const host = document.createElement('div')
  const root = host.attachShadow({ mode: 'closed' })
  const style = document.createElement('style')
  style.textContent = `
:host{all:initial;position:fixed;z-index:1800;color-scheme:light dark;display:block;max-width:calc(100vw - 16px)}
section{--bg:#fff;--ink:#191d34;--muted:#59617b;--accent:#5942cb;--tint:#efedff;--line:#dfe2ed;--ok:#009576;--warn:#bd5909;
font:14px/1.4 "Segoe UI","Noto Sans SC","Microsoft YaHei UI","Microsoft YaHei",sans-serif;color:var(--ink);background:var(--bg);
box-sizing:border-box;width:252px;max-width:100%;padding:9px 11px;border-radius:15px;border:1px solid var(--line);box-shadow:0 4px 18px #13163020,0 1px 4px #13163010;user-select:none}
@media(prefers-color-scheme:dark){section{--bg:#1c1f2b;--ink:#eef0ff;--muted:#c4cce2;--accent:#c5baff;--tint:#353056;--line:#414657;--ok:#66dfb8;--warn:#ffc671}}
header,footer,div{display:flex;align-items:center;gap:6px}
header{gap:4px}
small{display:none;color:var(--muted);font:12px/1.35 "Segoe UI","Microsoft YaHei",sans-serif;white-space:nowrap}
.fold small{display:block}
div{flex:1;min-width:0;cursor:grab;touch-action:none}
div:active{cursor:grabbing}
b{display:grid;place-items:center;color:white;background:#5c43db;border-radius:8px;width:26px;height:26px;font:800 17px/1 "Segoe UI",sans-serif}
strong{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
strong:before{content:"";display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--ok);margin:0 6px 2px 1px}
.warn strong:before{background:var(--warn)}
p{margin:7px 0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
span{color:var(--muted);font-size:13px;flex:1;font-variant-numeric:tabular-nums;white-space:pre-line}
button{font:inherit;font-size:13px;color:var(--accent);border:0;padding:5px 9px;min-height:30px;border-radius:8px;background:var(--tint);cursor:pointer}
header button{min-width:28px;padding:0;font-size:19px;color:var(--muted);background:none}
button:hover{background:var(--line)}
:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
[hidden],.fold p,.fold footer{display:none}
.fold{width:196px;padding:5px 8px;border-radius:13px}
.fold header button:last-child{display:none}
@media(max-width:260px){footer{flex-wrap:wrap}span{flex-basis:100%;white-space:normal}}
`
  root.append(style)
  const add = <K extends keyof HTMLElementTagNameMap>(parent: ParentNode, tag: K, label = '') => {
    const node = document.createElement(tag)
    node.textContent = label
    parent.append(node)
    return node
  }
  const card = add(root, 'section')
  card.setAttribute('aria-label', 'AutoDL Watch 悬浮窗')
  const header = add(card, 'header')
  const grip = add(header, 'div')
  grip.title = '拖动移动，方向键微调'
  grip.tabIndex = 0
  grip.setAttribute('aria-label', grip.title)
  add(grip, 'b', 'W')
  const title = add(grip, 'strong')
  title.setAttribute('role', 'status')
  const count = add(header, 'small')
  const fold = add(header, 'button')
  const hide = add(header, 'button', '×')
  hide.setAttribute('aria-label', (hide.title = '隐藏悬浮窗，任务继续'))
  const model = add(card, 'p')
  const footer = add(card, 'footer')
  const progress = add(footer, 'span')
  const pause = add(footer, 'button', '暂停')
  const open = add(footer, 'button', '打开侧栏')
  const job = view.job
  const origin = location.href
  // 官网会复用同一文档切换路由。离开后不能在其他页面或返回时显示旧的监控状态。
  const navigation = (window as Window & { navigation?: EventTarget }).navigation
  function changed() {
    if (location.href !== origin) showMini()
  }
  let { x, y, folded } = view
  const clamp = (n: number) => Math.max(0, Math.min(1, n))
  function bounds() {
    const box = document.documentElement
    return [Math.max(0, box.clientWidth - card.offsetWidth - 16), Math.max(0, box.clientHeight - card.offsetHeight - 16)]
  }
  function place([w, h] = bounds()) {
    host.style.left = Math.round(x * w + 8) + 'px'
    host.style.top = Math.round(y * h + 8) + 'px'
  }
  function resize() {
    host.style.width = Math.min(folded ? 196 : 252, Math.max(0, document.documentElement.clientWidth - 16)) + 'px'
    place()
  }
  function remove() {
    navigation?.removeEventListener('currententrychange', changed)
    window.removeEventListener('resize', resize)
    host.remove()
  }
  async function request(op: 'open' | 'hide' | 'pause' | 'layout', layout?: MiniLayout) {
    try {
      const r = await chrome.runtime.sendMessage({ channel: 'watch-mini', job, op, layout })
      if (r?.ok) return
    } catch { /* 未收到后台回执，不能假定已暂停。 */ }
    if (op === 'hide') remove()
    else if (op !== 'layout' && host.isConnected) {
      if (op === 'pause' && pause.hidden) return
      status(op === 'pause' ? '暂停未确认' : '请从工具栏打开', !pause.hidden, true)
    }
  }
  function toggle() {
    card.classList.toggle('fold', folded)
    fold.textContent = folded ? '+' : '−'
    fold.setAttribute('aria-label', (fold.title = folded ? '展开悬浮窗' : '收起悬浮窗'))
    fold.setAttribute('aria-expanded', String(!folded))
    resize()
  }
  const save = () => void request('layout', { x, y, folded })
  fold.onclick = (e) => {
    if (!e.isTrusted) return
    folded = !folded
    toggle()
    save()
  }
  hide.onclick = (e) => { if (e.isTrusted) void request('hide') }
  open.onclick = (e) => { if (e.isTrusted) void request('open') }
  pause.onclick = (e) => { if (e.isTrusted && !pause.hidden) void request('pause') }
  grip.onpointerdown = (event) => {
    if (!event.isTrusted || !event.isPrimary || event.button !== 0) return
    const size = bounds()
    const [w,h] = size
    const left = event.clientX - x * w, top = event.clientY - y * h
    grip.setPointerCapture(event.pointerId)
    grip.onpointermove = (e) => {
      if (!e.isTrusted || e.pointerId !== event.pointerId) return
      x = clamp((e.clientX - left) / (w || 1))
      y = clamp((e.clientY - top) / (h || 1))
      place(size)
    }
    grip.onlostpointercapture = () => {
      grip.onpointermove = grip.onlostpointercapture = null
      save()
    }
  }
  grip.onkeydown = (e) => {
    if (!e.isTrusted || !['ArrowDown','ArrowUp','ArrowLeft','ArrowRight'].includes(e.key)) return
    e.preventDefault()
    e.stopPropagation()
    const [w,h] = bounds()
    x = clamp(x + (Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')) * 12 / (w || 1))
    y = clamp(y + (Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp')) * 12 / (h || 1))
    place([w,h])
    save()
  }
  document.documentElement.append(host)
  navigation?.addEventListener('currententrychange', changed)
  window.addEventListener('resize', resize)
  toggle()
  function status(label: string, canPause: boolean, warning = !canPause) {
    if (title.textContent !== label) title.textContent = label
    card.classList.toggle('warn', warning)
    pause.hidden = !canPause
  }
  function selecting(locked: boolean) {
    status(locked ? '已锁定提交' : '正在选机', false)
  }
  return {
    job, remove, selecting, connected: () => host.isConnected && origin === location.href,
    render(next: MiniView) {
      const labels = {
        BACKOFF: '等待重试', PAUSED: '已暂停', LOGIN_REQUIRED: '请重新登录',
        VERIFYING: '待核对订单', CONFIRMING: '已锁定提交', VALIDATING: '正在选机',
        READY: next.mode === 'watch' ? '发现匹配库存' : '模拟通过，未提交', STOPPED: '已停止', REJECTED: '已确认失败', RECORDED: '已核对'
      }
      const waiting = next.mode === 'once' ? '付费等卡' : next.mode === 'watch' ? '监控提醒' : '模拟等卡'
      const label = next.phase in labels ? labels[next.phase as keyof typeof labels] : waiting
      const resized = title.textContent !== label || !model.textContent
      status(label, next.phase === 'MONITORING' || next.phase === 'BACKOFF',
        next.mode === 'once' || next.phase !== 'MONITORING')
      const text = next.model + ' × ' + next.count
      if (model.textContent !== text) model.textContent = model.title = text
      const checked = next.checks + ' 次'
      if (count.textContent !== checked) count.textContent = checked
      const info = '已查 ' + checked + '\n' + formatTime(next.last)
      if (progress.textContent !== info) progress.textContent = info
      if (resized && !grip.onpointermove) resize()
    }
  }
}
