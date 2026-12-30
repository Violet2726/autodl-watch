// 连接本次临时 Edge 的两个页面，用可信输入操作实际封闭 Shadow DOM。
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { connect, wait, runEdgeTrial } from './edge-lab.mjs'
import { listMarkup, paidCard, source } from '../tests/fixture.ts'

const [, , dir = 'dist', output] = process.argv
const demo = paidCard('RTX 5090',32)
const markup = demo.html.replaceAll('TEST Plus', 'RTX 4090')
const plan = { ...demo.plan, models:['RTX 5090','RTX 4090'] }
const header = '<!doctype html><meta charset="utf-8"><style>body{font:14px/1.6 "Microsoft YaHei";margin:0;color:#1f2a42;background:#f5f7fb}h1{margin:0 0 30px;padding:15px 20px;background:#385ffd;color:white;font-size:17px}.create-wrap,.navigator{background:white;border-radius:10px;padding:16px;margin:12px}.filter-item,.label{display:inline-block;margin:8px}.filter-label{margin-right:12px;font-weight:600}td,th{white-space:pre-line;min-width:78px;padding:8px}th{background:#f4f7fb}label,span{display:inline-block}.machine-table{overflow:auto}</style><body><h1>AutoDL · 本地模拟选机</h1>'
let site, started = false
async function seed(site, id, plan) {
  // 仅首个测试面板布置回环页面。悬浮按钮随后打开的是浏览器的真实侧栏。
  if ((await chrome.storage.session.get('seeded')).seeded) return
  await chrome.storage.session.set({seeded:true})
  const url = site + '/console/instance/list?enter=1'
  await chrome.tabs.create({ url: site + '/console/instance/list',active:false })
  const tab = await chrome.tabs.create({ url, active:true })
  const end = Date.now() + 14000
  while (Date.now() < end) {
    const s = (await chrome.storage.local.get('state')).state
    if (s?.bind?.tab === tab.id && (s.bind.page.scanned ?? s.bind.page.hosts?.length)) {
      const reply = await chrome.runtime.sendMessage({
        channel:'watch-panel',op:'start',revision:s.revision,input:{
          mode:'watch',tab:tab.id,documentKey:s.bind.page.documentKey,permission:true,
          plan:{...plan,interval:60},sourceId:id
        }
      })
      if (reply.ok) {
        new Image().src = site+'/mini'
        return
      }
    }
    await new Promise((resolve)=>setTimeout(resolve,80))
  }
  new Image().src = site + '/done?out=no-binding'
}
async function exercise(profile) {
  const port=Number(readFileSync(join(profile,'DevToolsActivePort'),'utf8').split('\n')[0])
  assert.ok(port>0 && port<65536)
  const targets = await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()
  const panel = await connect(targets.find(t=>t.type==='page' && /^chrome-extension:\/\/[a-p]{32}\/panel\.html$/.test(t.url)),port)
  const page = await connect(targets.find(t=>t.type==='page' && t.url.startsWith(site+'/cloneInstance?')),port)
  try {
    const phase=()=>panel.read('chrome.storage.local.get("state").then(v=>v.state.job.phase)')
    const stored=()=>panel.read('chrome.storage.session.get("mini").then(v=>v.mini||null)')
    const counts=()=>panel.read('chrome.storage.local.get("state").then(v=>v.state.job.checks)')
    const tree=async()=>{
      const {root}=await page.send('DOM.getDocument',{depth:-1,pierce:true})
      const node=root.children.find(n=>n.nodeName==='HTML')?.children.find(n=>n.shadowRoots?.some(s=>s.shadowRootType==='closed'))
      if(!node) return
      const section=node.shadowRoots[0].children.find(n=>n.nodeName==='SECTION')
      assert.ok(section?.attributes.includes('AutoDL Watch 悬浮窗'))
      return section
    }
    const rect=async(selector)=>{
      const card=await tree()
      assert.ok(card)
      const [head,,foot]=card.children
      const buttons = (el) => el.children.filter(n=>n.nodeName === 'BUTTON')
      const [fold, hide] = buttons(head)
      const [pause, open] = buttons(foot)
      const node=({card,grip:head.children[0],fold,hide,pause,open})[selector]
      const m=(await page.send('DOM.getBoxModel',{backendNodeId:node.backendNodeId})).model
      const b=m.border
      return {x:b[0]+m.width/2,y:b[1]+m.height/2,width:m.width,height:m.height}
    }
    const mouse=(type,x,y,buttons)=>page.send('Input.dispatchMouseEvent',{type,x,y,button:'left',buttons,clickCount:1})
    const click=async key=>{
      const {x,y}=await rect(key)
      await mouse('mousePressed',x,y,1)
      await mouse('mouseReleased',x,y,0)
    }
    const shot=async(name)=>{
      if(!output)return
      const {data}=await page.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})
      writeFileSync(join(output,name+'.png'),Buffer.from(data,'base64'))
      if (name !== 'paused') {
        const r = await rect('card')
        const clip = { x: r.x - r.width/2-12, y: r.y-r.height/2-12,
          width:r.width+24, height:r.height+24, scale:2 }
        const card = await page.send('Page.captureScreenshot',{format:'png', clip, captureBeyondViewport:false})
        writeFileSync(join(output,name+'-detail.png'),Buffer.from(card.data,'base64'))
      }
    }
    const viewport=(width,height)=>page.send('Emulation.setDeviceMetricsOverride',{width,height,mobile:false,deviceScaleFactor:1})
    await page.send('DOM.enable')
    await viewport(980,580)
    await page.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'light'}]})
    assert.equal(await phase(),'MONITORING')
    assert.equal(await stored(),null)
    assert.equal(await tree(),undefined)
    const width=await page.read('innerWidth')
    await panel.click('float')
    await wait(stored,'保存悬浮位置')
    const card=await rect('card')
    assert.equal(card.width,252)
    assert.equal(await page.read('innerWidth'),width)
    assert.equal(await page.read('document.querySelectorAll("html > div button").length'),0)
    assert.equal(await page.read('document.querySelector("html > div").shadowRoot'),null)
    // 同一页面在收起侧栏后可能自动显示右上方菜单。普通网页浮层不能接走暂停点击。
    await page.read("document.body.insertAdjacentHTML('beforeend','<div id=account-menu style=\"position:fixed;right:0;top:0;width:350px;height:45vh;z-index:2300\"></div>');true")
    const hit = await rect('pause')
    assert.ok(await page.read('document.elementFromPoint(' + hit.x + ',' + hit.y + ') === document.querySelector("html > div")'))
    await page.read('document.getElementById("account-menu").remove();true')
    await shot('mini')
    // 此处仍为原来的列表文档。真实点击必须能立即暂停、打开浏览器侧栏。
    const panels = () => panel.read('chrome.runtime.getContexts({contextTypes:["SIDE_PANEL"]}).then(c=>c.length)')
    await click('pause')
    await wait(async()=>await phase()==='PAUSED' && JSON.stringify(await tree()).includes('已暂停'),'同文档切页后暂停',3500)
    await click('open')
    await wait(async()=>!(await tree()) && await panels()===1,'同文档切页后打开侧栏',3500)
    assert.equal(await stored(),null)
    await panel.click('start')
    await wait(async()=>await phase()==='MONITORING' && await counts()>=2,'继续原监控')
    const continued = await counts()
    await panel.click('float')
    await wait(tree,'重新挂载小窗')
    const grip=await rect('grip')
    await mouse('mousePressed',grip.x,grip.y,1)
    await mouse('mouseMoved',grip.x-180,grip.y+138,1)
    await mouse('mouseReleased',grip.x-180,grip.y+138,0)
    await wait(async()=> (await stored())?.x < 0.9, '拖动')
    const moved=await rect('card')
    assert.ok(moved.x<card.x-100 && moved.y>card.y+100)
    await click('fold')
    await wait(async()=> (await stored())?.folded,'折叠')
    const folded=await rect('card')
    assert.ok(folded.width<card.width && folded.height<card.height)
    await page.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'dark'}]})
    await shot('folded')
    await page.send('Page.reload')
    await wait(async()=> (await counts())>continued, '换文档后恢复')
    await wait(tree,'重建悬浮窗')
    assert.equal((await rect('card')).width,folded.width)
    await viewport(260,425)
    // Edge 可在 resize 回调重新定位小窗前返回旧坐标。等展开键进入新视口，只点一次。
    await wait(async()=>{
      const {x,y}=await rect('fold')
      return page.read('innerWidth===260 && innerHeight===425 && document.elementFromPoint(' +
        x + ',' + y + ')===document.querySelector("html > div")')
    },'窄屏展开按钮就位')
    await click('fold')
    await wait(async()=> (await stored())?.folded===false,'展开')
    const small=await rect('card')
    assert.ok(small.x-small.width/2>=0 && small.x+small.width/2<=await page.read('document.documentElement.clientWidth') && small.y+small.height/2<=425)
    await click('pause')
    await wait(async()=>await phase()==='PAUSED','悬浮暂停')
    await shot('paused')
    assert.ok(JSON.stringify(await tree()).includes('已暂停'))
    await click('hide')
    await wait(async()=>!(await tree()),'隐藏')
    assert.equal(await phase(),'PAUSED')
    assert.equal(await stored(),null)
    await panel.click('float')
    await wait(stored,'再次显示')
    await click('open')
    await wait(async()=>!(await tree()),'返回侧栏')
    await wait(async()=>await panels()===1,'独立 Edge 侧栏已打开')
    const closeAPI = await panel.read('typeof chrome.sidePanel.close === "function"')
    if (closeAPI) {
      await panel.read('globalThis.seenClose=false;chrome.sidePanel.onClosed?.addListener(()=>{globalThis.seenClose=true});true')
      await panel.click('float')
      try {
        await wait(async()=> !!(await tree()) && (await panels()===0 ||
          await panel.read('!!globalThis.seenClose')), '收起真实侧栏', 3600)
      } catch (e) {
        const diagnostic=await panel.read('({seenClose,hasEvent:!!chrome.sidePanel.onClosed,notice:document.getElementById("notice").innerText})')
        throw Error(JSON.stringify({diagnostic,contexts:await panels(),mounted:!!(await tree()),stored:!!(await stored())}))
      }
    }
    assert.equal(await phase(),'PAUSED')
    assert.equal(await panel.read('chrome.storage.local.get("state").then(v=>!!v.state.job.attempted)'),false)
    if (!(await tree())) {
      await panel.click('float')
      await wait(tree,'准备单页导航')
    }
    const original = await page.read('location.href')
    await page.read('history.pushState(null,"","/console/homepage/personal");true')
    await wait(async()=>!(await tree()),'离开选机页时移除旧小窗',2000)
    await page.read('history.replaceState(null,"",' + JSON.stringify(original) + ');true')
    assert.equal(await tree(), undefined)
    assert.equal(await phase(), 'PAUSED')
    return {width, card, moved, folded, small, restored:true, paused:true, returned:true, attempted:false, closeAPI,
      clearOfMenu:true, routeCleared:true, spaPaused:true, spaOpened:true}
  } finally { panel.close(); page.close() }
}
const result = await runEdgeTrial(dir,{
  timeout:60000,
  flags:['--remote-debugging-port=0','--remote-debugging-address=127.0.0.1'],
  prepare({site:base,read,write}){
    site=base
    for(const name of ['content.js','worker.js']) {
      const code=read(name).replaceAll('https://www.autodl.com',site).replaceAll('www.autodl.com','本地站点')
      assert.ok(!code.includes('autodl.com'))
      write(name,code)
    }
    write('panel.js',read('panel.js')+'\n;('+seed+')('+[site, source.id, plan].map((x)=>JSON.stringify(x)).join(',')+');')
  },
  serve(u,res,req,profile){
    res.setHeader('Content-Type','text/html;charset=utf-8')
    if(u.pathname==='/console/instance/list' && u.searchParams.get('enter')==='1') {
      const path='/cloneInstance?id='+source.id+'&copy_data_disk=1&expand_size=0&ft_sparse='
      // 和官网一致，内容脚本先在列表地址注入，随后只换 History 条目和可见表单。
      return res.end(header+'<script>addEventListener("load",()=>{history.pushState(null,"",'+
        JSON.stringify(path)+');document.body.insertAdjacentHTML("beforeend",'+
        JSON.stringify(markup.replace('2 / 4','0 / 4'))+')})</script>')
    }
    if(u.pathname==='/console/instance/list')
      return res.end(header+listMarkup+'<script>const b=document.querySelector("button[ariadescribedby]"),p=document.getElementById(b.getAttribute("ariadescribedby"));b.onmouseenter=()=>p.hidden=false;b.onmouseleave=()=>p.hidden=true</script>')
    if(u.pathname==='/cloneInstance')
      return res.end(header+markup.replace('2 / 4','0 / 4'))
    if(u.pathname==='/mini' && !started) {
      started=true
      exercise(profile).then((r)=>JSON.stringify(r),(e)=>'failed '+e.stack).then((s)=>fetch(site+'/done?out='+encodeURIComponent(s)))
    }
    res.end()
  }
})
assert.ok(result.output.startsWith('{'),result.output)
console.log(JSON.stringify({version:result.version,...JSON.parse(result.output)}))
