import assert from 'node:assert/strict'
import {readdir,readFile} from 'node:fs/promises'
import {Script} from 'node:vm'
const names=await readdir('dist')
const required=['manifest.json','panel.html','panel.css','icon16.png','icon48.png','icon128.png','audio.html','worker.js','content.js','audio.js','panel.js']
assert.deepEqual(names.sort(),required.sort())
const manifest=JSON.parse(await readFile('dist/manifest.json','utf8'))
assert.equal(manifest.manifest_version,3)
assert.deepEqual(manifest.host_permissions,['https://www.autodl.com/*'])
assert.deepEqual(manifest.content_scripts[0].matches,manifest.host_permissions)
assert.deepEqual(manifest.permissions.sort(),['alarms','notifications','offscreen','sidePanel','storage'])
for(const name of names.filter(n=>n.endsWith('.js'))){
  const code=await readFile('dist/'+name,'utf8')
  new Script(code)
  assert.doesNotMatch(code,/\b(fetch|XMLHttpRequest|WebSocket|sendBeacon|EventSource|eval|importScripts|requestSubmit)\b|document\.cookie|chrome\.cookies|\.submit\s*\(/)
  if(name==='content.js'){
    assert.equal((code.match(/\.click\(\)/g)??[]).length,1)
    assert.doesNotMatch(code,/https?:\/\/(?!www\.autodl\.com)/)
  }
}
console.log('已核对 MV3 清单、权限、11 个文件、脚本语法及禁用的网络和表单调用。')
