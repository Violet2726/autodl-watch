// 在回环页让同一订单分别在两次点击后出现缺货提示。绝不打开真实实例。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { runEdgeTrial } from './edge-lab.mjs'
import { scope } from '../src/authorization.ts'
import { adaMarkup, listMarkup, paidCard, source } from '../tests/fixture.ts'

const dir = process.argv[2] || 'dist'
const card = paidCard()
const plan = { ...card.plan, interval: 0.1 }
const auth = scope(createHash('sha256').update('fixture').digest('hex'), source.id, plan, true)
const shell = '<!doctype html><meta charset="utf-8"><style>td,body{white-space:pre-line}label,span{display:inline-block}</style><body>'

function sourcePage() {
  const b = document.querySelector('button[ariadescribedby]')
  const box = document.getElementById(b.getAttribute('ariadescribedby'))
  b.onmouseenter = () => { box.hidden = false }
  b.onmouseleave = () => { box.hidden = true }
}

function clonePage(prompt, stage) {
  const mark = (key) => { new Image().src = '/event?key=' + key + '&t=' + Date.now() }
  const row = document.querySelector('tbody tr')
  const radio = row.querySelector('input')
  const label = radio.closest('label')
  const price = row.querySelector('.price span')
  radio.checked = false
  label.setAttribute('aria-checked','false')
  const refresh = document.createElement('button')
  refresh.textContent = '刷新库存'
  refresh.className = 'refresh-inventory'
  refresh.type = 'button'
  refresh.setAttribute('aria-busy','false')
  document.querySelectorAll('.filter-item')[1].append(refresh)
  refresh.onclick = () => {
    mark('refresh')
    const mask = document.createElement('div')
    mask.className = 'el-loading-mask'
    mask.style.cssText = 'width:30px;height:30px'
    document.querySelector('.machine-table').append(mask)
    refresh.disabled = true
    refresh.setAttribute('aria-busy', 'true')
    setTimeout(() => {
      price.textContent = '待报价'
      row.cells[3].textContent = '2 / 4'
      mask.remove()
      mark('available')
    }, 100)
    setTimeout(() => {
      refresh.setAttribute('aria-busy','false')
      refresh.disabled = false
    }, 1100)
  }
  radio.onchange = () => {
    mark('selected')
    label.setAttribute('aria-checked','true')
    price.textContent = '￥3.20'
  }
  function shortage() {
    mark('shortage')
    document.body.insertAdjacentHTML('beforeend',
      '<div role="alert" class="el-message el-message--error">当前主机空闲 GPU 不足，请重新选择主机。</div>')
  }
  const create = document.querySelector('.operation button')
  create.onclick = () => {
    mark('create')
    create.disabled = true
    create.classList.add('is-loading')
    if (stage === 'create') return shortage()
    document.body.insertAdjacentHTML('beforeend', prompt)
    document.querySelector('.el-button--primary').onclick = () => {
      mark('continue')
      document.querySelector('.el-overlay').remove()
      setTimeout(shortage, 100)
    }
  }
}

async function panel(site, id, plan, scope) {
  const state = async () => (await chrome.storage.local.get('state')).state
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const wait = async (fn) => {
    const until = Date.now() + 16000
    do {
      const s = await state()
      if (fn(s)) return s
      await pause(50)
    } while (Date.now() < until)
    throw Error((await state())?.job?.reason ?? '页面未关联')
  }
  const out = (data) => { new Image().src = site + '/done?out=' + encodeURIComponent(JSON.stringify(data)) }
  try {
    await chrome.tabs.create({ url: site + '/console/instance/list', active: false })
    const tab = await chrome.tabs.create({
      url: site + '/cloneInstance?id=' + id + '&copy_data_disk=1&expand_size=0&ft_sparse=', active: true
    })
    const s = await wait((s) => s?.bind?.tab === tab.id && s.bind.page.hosts.length)
    const input = { tab: tab.id, documentKey: s.bind.page.documentKey, sourceId: id, mode: 'once',
      plan, permission: true,
      authorization: { issued: Date.now(), scope, platformAllowed: true, acceptPlatformRate: true } }
    const request = (op, revision, job) =>
      chrome.runtime.sendMessage({ channel: 'watch-panel', op, revision, job, input })
    if (!(await request('start', s.revision)).ok) throw Error('启动失败')
    const done = await wait((s) => s?.job?.phase === 'VERIFYING' && s.job.lastError)
    const { job, revision } = done
    for (const op of ['start','resume','forget']) {
      if ((await request(op, revision, job.id)).ok) throw Error('未阻止 ' + op)
    }
    await pause(250)
    const last = (await state()).job
    out({ phase:last.phase, locked:!!last.attempted && last.attempted === job.attempted && job.id === last.id,
      stock:/库存|空闲 GPU/.test(last.reason), clicksProtected:!last.next, checks:last.checks })
  } catch (e) { out({ error: String(e) }) }
}

for (const stage of ['create','continue']) {
  const trace = {}
  const result = await runEdgeTrial(dir, {
    timeout: 36000,
    prepare({site, read, write}) {
      for (const name of ['content.js','worker.js']) {
        const code = read(name).replaceAll('https://www.autodl.com', site)
          .replaceAll('www.autodl.com','本地站点')
          .replace(/async function notify\([^)]*\)\s*\{/, '$& return [];')
        assert.ok(code.includes(site) && !code.includes('autodl.com'))
        write(name, code)
      }
      write('panel.js',read('panel.js')+'\n;('+panel+')('+
        [site,source.id,plan,auth].map((v) => JSON.stringify(v)).join(',')+');')
    },
    serve(url, res) {
      res.setHeader('Content-Type','text/html; charset=utf-8')
      if (url.pathname === '/event') {
        const key = url.searchParams.get('key')
        ;(trace[key] ??= []).push(Number(url.searchParams.get('t')))
      } else if (url.pathname === '/console/instance/list')
        return res.end(shell+listMarkup+'<script>('+sourcePage+')()</script>')
      else if (url.pathname === '/cloneInstance')
        return res.end(shell+card.html.replace('2 / 4','0 / 4')+'<script>('+clonePage+')('+
          JSON.stringify(adaMarkup)+','+JSON.stringify(stage)+')</script>')
      res.end()
    }
  })
  const data = JSON.parse(result.output)
  assert.deepEqual(data, {phase:'VERIFYING',locked:true,stock:true,clicksProtected:true,checks:2})
  for (const key of ['refresh','available','selected','create','shortage'])
    assert.equal(trace[key]?.length, 1, key)
  assert.equal(trace.continue?.length ?? 0, stage === 'continue' ? 1 : 0)
  console.log(JSON.stringify({ version:result.version, stage, ...data, trace }))
}
