import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { Script } from 'node:vm'
import { JSDOM } from 'jsdom'
const names = await readdir('dist')
const required = [
  'manifest.json',
  'LICENSE',
  'panel.html',
  'panel.css',
  'github.svg',
  'icon16.png',
  'icon32.png',
  'icon48.png',
  'icon128.png',
  'audio.html',
  'worker.js',
  'content.js',
  'audio.js',
  'panel.js'
]
assert.deepEqual(names.sort(), required.sort())
const manifest = JSON.parse(await readFile('dist/manifest.json', 'utf8'))
const pkg = JSON.parse(await readFile('package.json', 'utf8'))
const lock = JSON.parse(await readFile('package-lock.json', 'utf8'))
assert.equal(manifest.name, 'AutoDL Watch')
assert.equal(manifest.action.default_title, '打开 ' + manifest.name)
assert.equal(pkg.name, 'autodl-watch')
assert.equal(pkg.license, 'MIT')
assert.equal(lock.packages[''].license, pkg.license)
const license = await readFile('LICENSE', 'utf8')
assert.ok(license.startsWith('MIT License\n\nCopyright (c) 2026 Violet2726'))
assert.equal(await readFile('dist/LICENSE', 'utf8'), license)
assert.equal(pkg.version, manifest.version)
assert.equal(lock.version, pkg.version)
assert.equal(lock.packages[''].version, pkg.version)
assert.deepEqual(lock.packages[''].engines, pkg.engines)
assert.equal(pkg.engines.node, lock.packages['node_modules/jsdom'].engines.node)
assert.deepEqual(lock.packages[''].devDependencies, pkg.devDependencies)
assert.ok(!pkg.dependencies, '扩展运行时不得引入外部依赖')
for (const [path, dep] of Object.entries(lock.packages)) {
  if (!path) continue
  assert.match(dep.resolved, /^https:\/\/registry\.npmjs\.org\//, path)
  assert.match(dep.integrity, /^sha512-[\w+/]+=*$/, path)
}
for (const size of [16, 32, 48, 128]) {
  const icon = manifest.icons[size]
  assert.equal(icon, 'icon' + size + '.png')
  const data = await readFile('dist/' + icon)
  assert.deepEqual(data, await readFile('src/' + icon))
  assert.equal(data.readUInt32BE(16), size)
  assert.equal(data.readUInt32BE(20), size)
}
const readme = await readFile('README.md', 'utf8')
assert.ok(
  readme.includes('src/icon.svg') &&
    readme.includes('docs/preview.png') &&
    readme.includes('docs/preview-dark.png')
)
assert.ok(readme.includes('[MIT](LICENSE)'))
assert.deepEqual(await readFile('dist/github.svg'), await readFile('src/github.svg'))
const downloads = 'https://github.com/Violet2726/autodl-watch/raw/refs/heads/main/release'
assert.ok(readme.includes('v' + manifest.version + ' '), 'README 版本与清单不一致')
for (const name of ['AutoDL-Watch-edge.zip', 'AutoDL-Watch-source.zip']) {
  assert.ok(readme.includes('](' + downloads + '/' + name + ')'), name + ' 主分支下载地址不正确')
  assert.ok(
    readme.includes('](https://github.com/Violet2726/autodl-watch/releases/latest/download/' + name + ')'),
    name + ' 正式版下载地址不正确'
  )
}
assert.deepEqual(manifest, JSON.parse(await readFile('manifest.json', 'utf8')))
assert.equal(manifest.background.service_worker, 'worker.js')
assert.equal(manifest.side_panel.default_path, 'panel.html')
assert.deepEqual(manifest.content_scripts, [
  { matches: ['https://www.autodl.com/*'], js: ['content.js'], run_at: 'document_end' }
])
const endpoint = 'https://api.emailjs.com/api/v1.0/email/send'
const updateEndpoint = 'https://api.github.com/repos/Violet2726/autodl-watch/releases/latest'
const releases = 'https://github.com/Violet2726/autodl-watch/releases'
assert.deepEqual(manifest.content_security_policy, {
  extension_pages:
    "default-src 'self'; script-src 'self'; object-src 'none'; connect-src " + endpoint + ' ' + updateEndpoint
})
assert.deepEqual(manifest.optional_host_permissions, ['https://api.emailjs.com/*'])
for (const key of [
  'optional_permissions',
  'web_accessible_resources',
  'externally_connectable',
  'sandbox',
  'update_url'
])
  assert.ok(!Object.hasOwn(manifest, key), key)
for (const file of [
  'docs/architecture.md',
  'docs/audit.md',
  'docs/maintenance.md',
  'docs/metrics.md',
  'docs/research.md',
  'docs/test-report.md',
  'docs/user-guide.md'
])
  assert.ok((await readFile(file, 'utf8')).includes(manifest.version), file + ' 版本与清单不一致')
assert.equal(manifest.manifest_version, 3)
assert.deepEqual(manifest.host_permissions, ['https://www.autodl.com/*'])
assert.deepEqual(manifest.permissions.sort(), [
  'alarms',
  'notifications',
  'offscreen',
  'sidePanel',
  'storage'
])
for (const name of ['panel.html', 'audio.html']) {
  const { window } = new JSDOM(await readFile('dist/' + name, 'utf8'))
  try {
    if (name === 'panel.html') {
      assert.equal(window.document.title, manifest.name)
      assert.equal(window.document.querySelector('header strong')?.textContent, manifest.name)
      assert.equal(
        window.document.querySelector('header #emailButton')?.getAttribute('aria-controls'),
        'emailDialog'
      )
      assert.equal(window.document.querySelector('#emailDialog #emailKey')?.getAttribute('type'), 'password')
      assert.equal(window.document.getElementById('mailSubject')?.textContent, 'AutoDL Watch · {{title}}')
      assert.equal(window.document.getElementById('mailBody')?.textContent, '{{message}}')
      for (const id of ['emailService', 'emailTemplate', 'emailKey'])
        assert.equal(window.document.getElementById(id)?.getAttribute('value'), null)
    }
    const nodes = (query) => [...window.document.querySelectorAll(query)]
    const ids = nodes('[id]').map((e) => e.id)
    assert.equal(new Set(ids).size, ids.length, name + ' 包含重复 ID')
    for (const el of nodes('[src],[href]')) {
      const asset = el.getAttribute('src') ?? el.getAttribute('href')
      assert.ok(required.includes(asset), name + ' 引用了包外或缺失资源 ' + asset)
    }
    for (const attr of ['aria-describedby', 'aria-controls', 'aria-labelledby'])
      for (const el of nodes('[' + attr + ']')) {
        for (const id of el.getAttribute(attr).split(/\s+/))
          assert.ok(ids.includes(id), '无效的可访问性引用 ' + id)
      }
    if (name === 'panel.html') {
      assert.equal(nodes('dialog').length, 6)
      assert.equal(nodes('header button#version[aria-controls="updates"][aria-haspopup="dialog"]').length, 1)
      assert.equal(nodes('#updates input#autoUpdate:not([checked])').length, 1)
      assert.match(window.document.getElementById('updatePrivacy').textContent, /默认开启/)
      assert.equal(nodes('#connection button#float[hidden]').length, 1)
      for (const id of ['downloadUpdate', 'reloadUpdate'])
        assert.equal(nodes('#updates #' + id + '[hidden]').length, 1)
      for (const card of nodes('dialog')) {
        assert.ok(card.hasAttribute('aria-labelledby') && card.querySelector('button.close[aria-label]'))
        assert.ok(!card.querySelector('dialog'))
      }
      assert.equal(nodes('script:not([src]),form,a[href],iframe,object,embed').length, 0)
    }
  } finally {
    window.close()
  }
}
for (const name of names.filter((n) => n.endsWith('.js'))) {
  const code = await readFile('dist/' + name, 'utf8')
  new Script(code)
  // 任务不关闭任何网页。只允许用户或浏览器管理标签生命周期。
  assert.doesNotMatch(code, /chrome\.tabs\.remove\s*\(/)
  assert.doesNotMatch(
    code,
    /127\.0\.0\.1|localhost|testtarget-|pricesRead|bench-armed|measure-armed|candidateTime|traceSend|showState|measureRows|lockTime|markContent|executeProbe|observeProbe|readBench|storageSpans|measureStorage|measureApi|comparePeer|collectMailStats|prepareMail|uiSnapshot|draftTimes|uiTimes|service_mock|template_mock/,
    '发行版不得含本地测试代码'
  )
  // 只扣除后台内两处固定请求。任一新增请求、改址或传参变化都须重新核对。
  let checked = code
  if (name === 'worker.js') {
    const allowed =
      'fetch("' +
      endpoint +
      '",{method:"POST",credentials:"omit",redirect:"error",referrerPolicy:"no-referrer",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({service_id:config.service,template_id:config.template,user_id:key,template_params:{title,message}}),signal:request.signal})'
    assert.ok(code.includes(allowed), 'EmailJS 调用已改变，必须重新审查权限与字段')
    checked = code.replace(allowed, '')
    assert.ok(!checked.includes(endpoint))
    const query =
      'fetch("' +
      updateEndpoint +
      '",{method:"GET",credentials:"omit",redirect:"error",referrerPolicy:"no-referrer",cache:"no-store",signal:request.signal})'
    assert.ok(checked.includes(query), '正式版检查必须使用无凭据、无参数的固定 GET')
    checked = checked.replace(query, '')
    assert.ok(!checked.includes(updateEndpoint))
    assert.deepEqual(
      checked.match(/https?:\/\/[^"' )]+/g)?.sort(),
      ['https://www.autodl.com', 'https://api.emailjs.com/*', releases].sort()
    )
    assert.ok(
      checked.includes(
        'installer="AutoDL-Watch-edge.zip",zip=version=>releases+"/download/v"+version+"/"+installer'
      )
    )
    assert.match(checked, /chrome\.tabs\.create\(\{url:zip\(\w+\.version\),active:!1\}\)/)
    assert.equal(checked.match(/chrome\.runtime\.reload\(/g)?.length, 1)
  }
  if (name === 'panel.js') {
    assert.doesNotMatch(
      code,
      /\b(innerHTML|outerHTML|insertAdjacentHTML)\b|chrome\.runtime\.reload/,
      '侧栏不能解释外部 HTML 或绕开后台重载保护'
    )
    const links = code.match(/https?:\/\/[^"' )]+/g) || []
    assert.deepEqual(
      links.sort(),
      [
        'https://www.autodl.com',
        'https://api.emailjs.com/*',
        'https://github.com/Violet2726/autodl-watch',
        releases + '/latest',
        'https://dashboard.emailjs.com/admin',
        'https://dashboard.emailjs.com/admin/templates',
        'https://dashboard.emailjs.com/admin/account'
      ].sort(),
      '侧栏外部链接已改变，需检查域名及传递内容'
    )
  }
  assert.doesNotMatch(
    code,
    /\bclipboard\s*(?:\.|\?\.)\s*read(?:Text)?\b|\bexecCommand\s*\(/,
    '禁止读取剪贴板或执行旧版剪贴板命令'
  )
  if (name === 'content.js' || name === 'audio.js')
    assert.doesNotMatch(code, /emailjs|emailKey|watch-email|watch-update|github\.com|chrome\.storage/i)
  assert.doesNotMatch(
    checked,
    /\b(fetch|XMLHttpRequest|WebSocket|sendBeacon|EventSource|WebTransport|eval|importScripts|requestSubmit)\b|document\.cookie|chrome\.cookies|\.submit\s*\(/,
    name + ' 中存在不允许的调用'
  )
  if (name === 'content.js') {
    assert.equal((code.match(/\.click\(\)/g) ?? []).length, 1)
    assert.match(code, /attachShadow\(\{mode:"closed"\}\)/)
    assert.doesNotMatch(code, /watch-panel|\binnerHTML\b|\bouterHTML\b|insertAdjacentHTML|chrome\.sidePanel/)
    assert.doesNotMatch(code, /https?:\/\/(?!www\.autodl\.com)/)
  }
}
console.log(
  '已核对 MV3 清单、权限、' + names.length + ' 个文件、品牌、许可、脚本语法及禁用的网络和表单调用。'
)
