// 样本只含回环页数据。复算时逐项核对构建、采样器、顺序、完整性和付费边界。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { cpus, release } from 'node:os'
import { join } from 'node:path'
import { gzipSync, gunzipSync } from 'node:zlib'

const [mode, directory] = process.argv.slice(2)
const archive = 'docs/samples.json.gz', report = 'docs/metrics.md'
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const hashes = (names) => Object.fromEntries(names.sort().map(n => [n, sha(readFileSync(n))]))
const version = JSON.parse(readFileSync('manifest.json')).version
const baseline = {
  version: '1.8.0',
  commit: '394583b7ff0101241ddb620bee6e463672d0f485',
  edge: '1468fa52c11018f47b832367e208f6b6143f1865ce1a6028518431b0161df9da'
}
const versions = {before: baseline.version, after: version}
const sides = Object.keys(versions)
const scenarios = ['off', 'ok', 'timeout', 'error']
const controlOrder=['before','after','after','before']
const tools = () => hashes([
  'scripts/sample.py','scripts/trace.py','scripts/measure.mjs','scripts/edge-check.mjs',
  'scripts/edge-lab.mjs','scripts/edge-ui.mjs','scripts/edge-order.mjs','tests/fixture.ts','src/authorization.ts'
])
const files = () => hashes([
  'manifest.json', 'package.json', 'package-lock.json', 'tsconfig.json', 'scripts/build.mjs', 'scripts/edge-mini.mjs',
  ...readdirSync('src',{recursive:true,withFileTypes:true}).filter(f=>f.isFile()).map(f=>join(f.parentPath,f.name).replaceAll('\\','/')),
  ...readdirSync('docs').filter(f=>/^preview.*\.png$/.test(f)).map(f=>'docs/'+f)
])
const dist = () => Object.fromEntries(readdirSync('dist').sort().map(n=>[n,sha(readFileSync(join('dist',n)))]))
const round = n => +n.toFixed(3)
function distribution(values) {
  assert.ok(values.length && values.every(Number.isFinite))
  const numbers = values.toSorted((x,y)=>x-y), n = numbers.length
  const mid = (numbers[Math.floor((n-1)/2)]+numbers[Math.floor(n/2)])/2
  return [mid,numbers[Math.ceil(.95*n)-1],numbers[Math.ceil(.99*n)-1],numbers.at(-1)].map(round)
}
const format = values => distribution(values).join(' / ')
const timed = (file) => file.split(/\r?\n/).filter(l=>l.startsWith('{')||l.startsWith('[')).map(l=>JSON.parse(l))
const expected = []
function trial(name,side,script,args,mail=null) {
  expected.push({name,side,script,args,mail})
}
for (const i of [1,2]) {
  const pair=(name,script,...args)=>{
    for(const side of i===1?sides:sides.toReversed()) trial(name+'-'+i+'-'+side,side,script,args)
  }
  pair('normal','measure','10,250,1000',4,'normal')
  pair('watch','measure','250',5,'watch')
  pair('simulate','measure','250',5,'simulate')
  pair('source','edge-order','--source')
  for(const name of i===1?['simulateWait','normal']:['normal','simulateWait'])
    trial('mirror-'+i+'-'+name,'after','measure',['250',8,name])
  pair('cards','edge-ui','--timing')
  pair('panel','measure','250,1000',8,'panel')
  pair('hidden','measure','250,1000',20,'hidden')
  pair('open','measure','1',12,'reopen')
}
for(const [i,mail] of scenarios.entries())
  for(const side of i%2?sides.toReversed():sides) trial('email-'+side+'-'+mail,side,'measure',['250',3,'normal'],mail)
for(const t of ['0.1','0.5','1'])
  trial('stock-'+t.replace('.','_'),'after','edge-check',[8,'--inventory',10,t])

function collect(folder) {
  assert.ok(folder,'请指定测量目录')
  const read = name => readFileSync(join(folder,name),'utf8').trim()
  const json = name => JSON.parse(read(name))
  const builds = {}, instruments = tools()
  assert.deepEqual(readdirSync(folder).filter(n=>n.endsWith('.info')).sort(),expected.map(r=>r.name+'.info').sort())
  const runs=expected.map(({name})=>{
    const {dist,tools,trace,...record}=json(name+'.info')
    assert.equal(trace,false)
    assert.deepEqual(tools,instruments,name)
    builds[record.side]??=dist
    assert.deepEqual(builds[record.side],dist,name)
    const raw=read(name+'.jsonl').split(/\r?\n/).map(l=>JSON.parse(l))
    if (record.script==='measure') delete raw[0].pid
    return {...record,raw,memory:timed(read(name+'.memory'))}
  })
  const steady=sides.map(side=>{
    const p=side==='before'?'initial-soak':'final-soak'
    return {side,watch:timed(read(p+'.jsonl')).at(-1),memory:timed(read(p+'.memory'))}
  })
  return {
    version,baseline,tools:instruments,files:files(),builds,runs,steady,
    controls: controlOrder.flatMap((side,i)=>['cycles','paid'].map(task=>{
      const key='control/'+(i+1)+'-'+side+'-'+task
      const raw=timed(read(key+'.jsonl'))
      if(task==='paid') delete raw[0].pid
      return {side,task,code:json(key+'.exit'),raw,memory:timed(read(key+'.memory'))}
    })),
    environment:{os:process.platform+' '+release(),cpu:cpus()[0].model,node:process.version},
    ui:json('ui.json'),mini:json('mini.json'),navigation:json('refresh.json'),
    alerts:timed(read('alerts.jsonl')),orders:timed(read('order.jsonl'))
  }
}
function memory(m) {
  assert.ok(m.length>1)
  assert.ok(m.every((r,i)=>r.length===13 && Number.isFinite(r[0]) && r[1]>=0 && r[2]>0 &&
    r[8]>0 && r[9]>0 && Number.isSafeInteger(r[10]) && (!i || r[0]>=m[i-1][0])))
  return {wall:m.at(-1)[0],cpu:m.at(-1)[1],peak:Math.max(...m.map(r=>r[2]))}
}
const samples = r=>r.raw.slice(2,r.mail?-1:undefined)
const ops = c=>c.wire.map(w=>w[0])
const afterMatch = c=>ops(c).slice(ops(c).indexOf('select'))
function validate(data) {
  const {runs,builds,steady,ui,mini,alerts,orders,navigation}=data
  assert.equal(data.version,version)
  assert.deepEqual(data.baseline,baseline)
  assert.deepEqual(data.files,files(),'源码、预览或构建配置变化，请重新验证')
  assert.deepEqual(data.tools,tools())
  assert.deepEqual(builds.after,dist())
  assert.equal(sha(JSON.stringify(Object.fromEntries(Object.entries(builds.before).sort()))),
    '49b2b11f9ef7c1206a620216f891ca7d801a3d93306c4423a5655631d92f2b7f')
  assert.deepEqual(runs.map(({name,side,script,args,mail})=>({name,side,script,args,mail})),expected)
  let end = 0
  for(const r of runs) {
    const {raw,side,args,name}=r
    assert.ok(r.start>=end && r.finish>r.start && r.code===0,name)
    end=r.finish
    memory(r.memory)
    const head=raw[0],current=side==='after'
    assert.equal(head.version,versions[side])
    if(r.script==='edge-ui'){
      assert.equal(raw.length,1)
      assert.ok(head.draft.messages===20 && head.draft.changes.length===20 && head.draft.values.length===20)
      assert.deepEqual(Object.keys(head.dialogs).sort(),['email','filters','help','plans','run','updates'])
      for(const xs of Object.values(head.dialogs)) assert.equal(xs.length,30)
      continue
    }
    if(r.script==='edge-order'){
      const t=head.trace
      assert.equal(raw.length,1)
      assert.ok(head.phase==='READY' && head.mode==='simulate' && head.selected && !head.notices && !head.audio)
      assert.deepEqual(Object.keys(t).sort(),current?['result','selected']:['disk','hover','reload','render','result','selected'])
      assert.ok(Object.values(t).every(a=>a.length===1 && Number.isSafeInteger(a[0])))
      assert.ok(t.result[0]>=t.selected[0])
      continue
    }
    if(r.script==='edge-check') {
      const w=head
      assert.ok(w.round===1 && w.rowCount===10 && w.checks===8 && w.writes===7 && !w.attempted && !w.errors)
      assert.equal(w.interval,+args[3])
      assert.ok(w.matched==='Z2机' && w.requests.length===7 && w.painted.length===7 && w.gaps.length===6)
      assert.ok(w.requests.every((v,i)=>w.painted[i]>=v && (!i || (w.gaps[i-1]===v-w.requests[i-1] &&
        v>=w.enabled[i-1] && v>=w.painted[i-1]+1000*w.interval-2))))
      assert.ok(w.selectMs>=0 && w.selectMs<600)
      continue
    }
    const [sizes,count,scenario]=args
    const ns=sizes.split(',').map(Number)
    assert.ok(head.scenario===scenario && !head.light && !head.fullBill)
    assert.ok(raw[1].cold>=0 && raw[1].panel>=0)
    const rows=samples(r)
    for(const n of ns) {
      const group=rows.filter(c=>c.n===n)
      assert.equal(group.length,scenario==='panel'?2*count+1:count,name)
      if(scenario!=='panel') assert.deepEqual(group.map(c=>c.i),Array.from({length:count},(_,i)=>i))
    }
    for(const c of rows){
      assert.ok(ns.includes(c.n) && c.scenario===scenario,name)
      if(scenario==='panel'){
        if(c.action==='same')assert.equal(c.mutations,0)
        if(c.action==='row')assert.equal(c.mutations,1)
        continue
      }
      if(scenario==='hidden'||scenario==='reopen')continue
      assert.ok(!c.hidden && c.checks===(scenario==='simulate'?1:2))
      if(scenario==='normal') {
        assert.ok(c.wake<=c.candidate && c.candidate<=c.select && c.select<=c.quote && c.quote<=c.lock &&
          c.lock<=c.send && c.send<=c.create && c.create<=c.confirm && c.preparation>=0,name)
        assert.equal(c.messages,c.wire.length)
        assert.equal(c.messageBytes,c.wire.reduce((sum,w)=>sum+w[3],0))
        assert.equal(c.storage.filter(v=>v[0]==='CONFIRMING').length,1)
        assert.equal(ops(c).filter(k=>k==='confirmOnce').length,1)
        if(current)assert.deepEqual(afterMatch(c).filter(k=>k!=='catalog'),['select','confirmOnce'])
      } else {
        assert.ok(!ops(c).includes('confirmOnce') && c.ready>=0)
        if(current && scenario==='watch'){
          assert.ok(!c.clicks && c.quote===null && c.selected===null && !c.finalChecks)
          assert.equal(ops(c).filter(k=>k==='scan').length,1)
        }else{
          assert.equal(c.clicks,1)
          if(current)assert.deepEqual(afterMatch(c).filter(k=>k!=='catalog'),['select','recheck'])
        }
      }
      if(current && scenario!=='watch')assert.equal(ops(c).filter(k=>k==='scan').length,2)
    }
    if(r.mail){
      const {stats,mode,receipts,cancelled}=raw.at(-1)
      assert.equal(mode,r.mail)
      assert.ok(stats.settled && stats.results.length===count)
      assert.equal(receipts.length,r.mail==='off'?0:count)
      assert.equal(stats.requests.length,receipts.length)
      assert.equal(cancelled.length,r.mail==='timeout'?count:0)
      assert.ok(stats.requests.every(([i,t],k)=>i===k+1 && t>=stats.results[k] &&
        (!k || t-stats.requests[k-1][1]>=1000)))
      assert.ok(stats.mailReads.concat(stats.mailWrites).every(t=>t>=stats.results[0]))
    }
  }
  assert.deepEqual(steady.map(s=>s.side),sides)
  for(const {side,watch:w,memory:m} of steady){
    assert.equal(w.version,versions[side])
    assert.ok(w.round===160 && w.rowCount===250 && w.phase==='READY' && w.checks===161 &&
      w.writes===160 && !w.errors && !w.hiddenRows && !w.attempted && !w.clicks.length)
    assert.ok(memory(m).wall>=155)
    if(side==='after') assert.ok(!w.finalHovers && w.totalListLoads===1 && w.mode==='simulate')
  }
  assert.deepEqual(data.controls.map(r=>[r.side,r.task]),controlOrder.flatMap(side=>[[side,'cycles'],[side,'paid']]))
  let lastSample=0
  for(const r of data.controls){
    const c=r.raw[0]
    assert.equal(r.code,0)
    assert.equal(c.version,versions[r.side])
    assert.ok(r.memory[0][10]>lastSample && memory(r.memory).cpu>0)
    lastSample=r.memory.at(-1)[10]
    if(r.task==='cycles'){
      assert.ok(c.round===8 && c.rowCount===250 && c.checks===9 && c.writes===8 && !c.attempted &&
        c.phase==='READY' && !c.hiddenRows && !c.errors && !c.clicks.length)
      if(r.side==='after')assert.ok(!c.finalHovers && c.totalListLoads===1)
    }else{
      assert.equal(c.scenario,'normal')
      assert.equal(samples(r).length,8)
      for(const run of samples(r)){
        assert.ok(run.n===250 && run.checks===2 && run.create>=run.send && run.confirm>=run.create && !run.hidden)
        assert.equal(run.storage.filter(s=>s[0]==='CONFIRMING').length,1)
        assert.equal(ops(run).filter(op=>op==='confirmOnce').length,1)
      }
    }
  }
  assert.equal(navigation.version,version)
  assert.ok(navigation.round===2 && navigation.listLoads===2 && navigation.waitMs>=1900 &&
    navigation.totalMs>navigation.waitMs && navigation.clone==='R2机' && navigation.list==='刷新后')
  assert.ok(mini.version===version && mini.paused && mini.restored && mini.returned &&
    !mini.attempted && mini.clearOfMenu && mini.routeCleared && mini.spaPaused && mini.spaOpened)
  assert.ok(mini.moved.x<mini.card.x && mini.moved.y>mini.card.y && mini.folded.width<mini.card.width)
  assert.deepEqual(alerts.map(r=>[r.entry,r.mode]),[['list','simulate'],['clone','simulate'],['list','watch'],['clone','watch']])
  for(const r of alerts){
    const alert=r.mode==='watch'
    assert.ok(r.version===version && r.phase==='READY' && r.selected===!alert && r.audio===alert &&
      r.notices===Number(alert) && r.checks===(alert?2:1))
    assert.deepEqual(Object.keys(r.trace).sort(), alert?['available','refresh','result']:['selected'])
    assert.ok(alert?r.trace.result[0]>=r.trace.available[0]:r.disk===20 && r.cents===320)
  }
  assert.deepEqual(orders.map(o=>o.stage),['create','continue'])
  for (const o of orders) {
    assert.ok(o.version===version && o.phase==='VERIFYING' && o.locked && o.stock && o.clicksProtected)
    assert.equal(o.trace.create.length,1)
    assert.equal(o.trace.continue?.length??0,Number(o.stage==='continue'))
  }
  assert.deepEqual(ui.errors,[])
  assert.equal(ui.results.length,200)
  assert.equal(new Set(ui.results.map(r=>[r.width,r.theme,r.name].join('/'))).size,200)
  for(const selector of ['nav button','#copySwitch','#filterEntry','#modelOrigin','#start']) assert.ok(ui.fonts[selector]?.length)
  for(const r of ui.results){
    assert.ok(!r.overflow.length && !r.authorized && r.footer<=r.height+1 && r.versionVisible)
    assert.ok(r.fontSizes.length===7 && r.fontSizes[0]===14 && r.fontSizes.every(v=>v>=13))
    if(r.modal)assert.ok(r.inside && r.access)
    assert.equal(r.showDownload,r.name==='updates' && r.theme==='dark')
    if(r.name==='order')assert.ok(r.order)
  }
  assert.equal(ui.results.filter(r=>r.modal).length,60)
  assert.deepEqual(ui.zoom.map(v=>v.factor),[1.25,1.5,1])
  assert.ok(ui.zoom.every(v=>!v.overflow.length))
}

function summary(data) {
  validate(data)
  const {runs}=data
  const out=['# AutoDL Watch '+version+' 性能分布','',
    '以本地 v'+baseline.version+' 安装包（'+baseline.commit.slice(0,7)+'）为基线，同机换序。每格依次为 **P50 / P95 / P99 / 最大值**。时间单位为毫秒。P50 为中位数，P95 与 P99 取向上取整的经验秩。每组不足 100 次，P99 等于最大值，不估计总体尾延迟。详见[测试报告](test-report.md)与[脱敏样本](samples.json.gz)。','']
  const add=(...xs)=>out.push('| '+xs.join(' | ')+' |')
  const header=(name,left='v'+baseline.version,right='v'+version)=>{
    out.push('','## '+name,'')
    add('项目','每侧 n',left,right,'P50 差')
    out.push('|---|---:|---:|---:|---:|')
  }
  const compare=(label,[a,b])=>{
    assert.equal(a.length,b.length)
    add(label,a.length,format(a),format(b),round(distribution(b)[0]-distribution(a)[0]))
  }
  const group=(name,side)=>runs.filter(r=>r.side===side && r.name.startsWith(name+'-'))
  const measure=(label,task,key,filter=()=>true)=>{
    const get=typeof key==='function'?key:c=>c[key]
    compare(label,sides.map(side=>group(task,side).flatMap(samples).filter(filter).map(get)))
  }
  header('到货至本机模拟创建')
  for(const n of [10,250,1000]){
    for(const [label,key] of [
      ['第一轮读表','firstRead'],['至点选','select'],['至核价回信','quote'],
      ['匹配至提交准备','preparation'],['至锁回读','lock'],['至创建','create'],['至继续','confirm'],
      ['页面消息条数','messages'],['消息字节','messageBytes'],['任务写入次数','writes'],
      ['写入字节','writeBytes'],['DOM 查询次数','queries'],['价格读取次数','prices']
    ]) measure(n+' 行 · '+label,'normal',key,c=>c.n===n)
  }
  out.push('','从网页写入足量库存计时。匹配至提交准备单独从后台收到匹配行计时。该段包含选机、官网费用同步和前台核实，截止于付费锁写入之前。首轮读表早于到货。消息、写入和查询是这一轮测试任务的总量。')
  header('同一构建的持续模拟与抢卡','持续模拟','隔离抢卡')
  for(const [label,a,b] of [['到货至点选','selected','select'],['到货至核价回信','quote','quote'],['匹配至提交准备','preparation','preparation']])
    compare(label,[['simulateWait',a],['normal',b]].map(([task,key])=>
      group('mirror','after').filter(r=>r.args[2]===task).flatMap(samples).map(c=>c[key])))
  out.push('','同一 250 行回环页，首轮无卡，下一轮变为可选。两个模式换序各运行两批。模拟在最后一次只读检查后返回，抢卡在隔离页写锁并触发测试按钮。差值不包含真实订单网络。')
  header('库存提醒与直接模拟')
  for(const [task,title] of [['watch','库存出现至提醒状态'],['simulate','启动至单轮模拟结果']]){
    measure(title,task,'ready')
    measure(title+' · 消息条数',task,c=>c.wire.length)
    measure(title+' · 消息字节',task,'bytes')
    measure(title+' · 写入次数',task,'writes')
    measure(title+' · 选机点击次数',task,'clicks')
  }
  compare('旧清单 · 点选至模拟结果',sides.map(side=>group('source',side).map(r=>r.raw[0].trace.result[0]-r.raw[0].trace.selected[0])))
  out.push('','基线提醒会选机并核价，新版只确认当前库存，业务终点已改变。旧清单组把初次列表文档时间提前 30 秒，仍通过真实浏览器读表。新版本命中时不再读取该列表。')
  header('侧栏与编辑')
  compare('冷启动至首次面板渲染',sides.map(side=>group('normal',side).map(r=>r.raw[1].cold)))
  measure('重开侧栏文档','open','reopen')
  for(const n of [250,1000]){
    measure(n+' 行 · 隐藏状态应用','hidden','ms',c=>c.n===n)
    for(const k of ['open','same','row'])measure(n+' 行 · '+({open:'打开主机',same:'同值更新',row:'单行变化'})[k],
      'panel','layout',c=>c.n===n && c.action===k)
  }
  const cards=side=>group('cards',side).map(x=>x.raw[0])
  for(const k of ['email','filters','run','plans','help','updates'])
    compare('打开 '+({email:'邮箱',filters:'筛选',run:'运行设置',plans:'方案',help:'帮助',updates:'版本'})[k],
      sides.map(s=>cards(s).flatMap(x=>x.dialogs[k].map(v=>v[0]))))
  compare('关闭卡片',sides.map(s=>cards(s).flatMap(x=>Object.values(x.dialogs).flatMap(a=>a.map(v=>v[1])))))
  compare('整段输入事件',sides.map(s=>cards(s).flatMap(x=>x.draft.values.map(v=>v[0]))))
  compare('草稿保存',sides.map(s=>cards(s).flatMap(x=>x.draft.values.map(v=>v[1]))))
  out.push('','每个窗口执行 20 次有效编辑，各发送 20 条草稿消息。同值更新不改变列表节点，单行变化只改一个节点。')
  header('邮件与隔离抢卡')
  for (const [i,mail] of scenarios.entries()){
    const pair=sides.map(s=>group('email',s).find(r=>r.mail===mail))
    compare(['关闭','正常受理','服务超时','HTTP 503'][i]+' · 到货至创建',pair.map(r=>samples(r).map(c=>c.create)))
  }
  out.push('','使用内存测试配置和回环服务。每种条件每版 3 次，关闭组无请求，其他各 3 次，超时组连接全部被取消。每次都在结果落盘后才开始邮件请求。')
  header('短会话浏览器进程组')
  for(const task of ['normal','simulate','watch','panel','hidden']){
    for(const [key,label] of [['cpu','累计 CPU 秒'],['peak','私有峰值 MiB']])
      compare(task+' · '+label,sides.map(s=>group(task,s).map(r=>memory(r.memory)[key])))
  }
  out.push('','## 连续 160 轮真实 Edge 进程组','',
    '含启动，每版仅一次。两组均加载 160 份 250 行选机文档。基线使用会试选的监控，新版用持续模拟，末轮都要核对费用。首次加载后每轮读完等 1 秒。','')
  add('版本','墙钟秒','CPU 秒','CPU 毫秒/轮','单核占比','峰值 MiB','写入/检查','写入字节','点选','结果','命中后读盘次数')
  out.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|')
  for(const {watch:w,memory:mem} of data.steady){
    const m=memory(mem)
    add(w.version,m.wall,m.cpu,round(m.cpu*1000/w.round),round(100*m.cpu/m.wall)+'%',m.peak,w.writes+'/'+w.checks,w.bytes,w.selectMs,w.resultMs,w.finalHovers)
  }
  out.push('','进程组包含浏览器、渲染器、网页与 GPU 等。每 0.5 秒取样，已退出子进程保留最后一笔 CPU。后台还有其他活动，不能从单次总量推定扩展的净成本。','',
    '## 串行交叉复核','',
    '前述采集存在并行系统负载。这里单独使用同一台机器，按基线、新版、新版、基线依次启动。每批先读 8 份选机文档，再用另一浏览器模拟 8 单。没有并行运行其他扩展测试。系统其他程序仍可能占用资源。','')
  add('执行顺序','版本','8 轮 CPU 秒','墙钟秒','私有峰值 MiB','系统 CPU 中位数 %','8 单到货至创建')
  out.push('|---|---|---:|---:|---:|---:|---|')
  for(const [i,side] of controlOrder.entries()){
    const load=data.controls[2*i].memory,m=memory(load)
    add(i+1,versions[side],m.cpu,m.wall,m.peak,distribution(load.map(r=>r[7]))[0],
      format(samples(data.controls[2*i+1]).map(c=>c.create)))
  }
  header('串行复核 · 每版 16 单')
  for(const [key,name] of [['select','到货至点选'],['preparation','匹配至提交准备'],['create','到货至创建']])
    compare(name,sides.map(s=>data.controls.filter(r=>r.task==='paid'&&r.side===s).flatMap(samples).map(c=>c[key])))
  out.push('','## 官网刷新控件的隔离回放','')
  add('读完后等待秒数','刷新次数','实际点击间隔','点击到表格可读','到货至点选')
  out.push('|---|---:|---|---|---:|')
  for(const {raw:[w]} of group('stock','after'))
    add(w.interval,w.requests.length,format(w.gaps),format(w.painted.map((t,i)=>t-w.requests[i])),w.selectMs)
  out.push('','回环页模拟表格加载约 400 毫秒、按钮约 1 秒恢复，加载时插入虚假库存。没有叠加刷新或整页重载。这不代表官网允许的刷新间隔。','',
    '## 模拟检查与监控提醒','',
    '实例列表和选机页分别操作一次。监控夹具在刷新后只给库存，始终不提供报价。到货到结果以侧栏收到状态写入为止，不含通知投递。','')
  add('入口','模式','读表','点选','到货至提醒','浏览器通知','创建')
  out.push('|---|---|---:|---:|---:|---:|---:|')
  for(const r of data.alerts){
    const hit=r.mode==='watch'
    add(r.entry==='list'?'列表':'克隆页',hit?'监控':'模拟',r.checks,Number(r.selected),hit?r.trace.result[0]-r.trace.available[0]:'—',r.notices,0)
  }
  out.push('','## 创建后缺货','')
  add('平台提示时机','到货至点选','到货至测试创建','创建/继续','结果')
  out.push('|---|---:|---:|---:|---|')
  for(const {stage,trace:t,phase} of data.orders)
    add(stage==='create'?'点击创建后':'点击继续后',t.selected[0]-t.available[0],t.create[0]-t.available[0],'1/'+(t.continue?.length??0),phase)
  return out.join('\n')+'\n'
}

if (mode === '--collect' || mode === '--directory') {
  const data = collect(directory),
    text = summary(data)
  if (mode === '--collect') {
    const bytes = JSON.stringify(data)
    assert.doesNotMatch(
      bytes,
      /emailKey|user_id|service_id|template_id|chrome-extension:|https?:\/\/|[A-Z]:\\\\|\uFFFD/i
    )
    writeFileSync(archive, gzipSync(bytes, { level: 9 }))
    writeFileSync(report, text)
  } else writeFileSync(1, text)
} else {
  const raw = gunzipSync(readFileSync(archive))
  if (mode === '--raw') writeFileSync(1, raw)
  else {
    const result = summary(JSON.parse(raw))
    if (mode === '--write') writeFileSync(report, result)
    else if (mode === '--check') assert.equal(sha(readFileSync(report)), sha(result), '指标分布与样本不一致')
    else {
      assert.equal(mode, undefined)
      writeFileSync(1, result)
    }
  }
}
