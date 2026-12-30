// 回环测量与复算共用一份试验表。被测文件、顺序和样本数必须完全匹配。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { cpus, release } from 'node:os'
import { join } from 'node:path'
import { gzipSync, gunzipSync } from 'node:zlib'
import { execFileSync } from 'node:child_process'

const [mode, directory] = process.argv.slice(2)
const archive = 'docs/samples.json.gz', report = 'docs/metrics.md'
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const hashes = names => Object.fromEntries(names.sort().map(n => [n, sha(readFileSync(n))]))
const version = JSON.parse(readFileSync('manifest.json')).version
const baseline = {
  version: '1.8.4',
  commit: '28b01c1a5a4dfac3680d9a78fac358747cf04424',
  edge: '39cbeb77a19305f930590e7404cee0cc16b360a4aacb139000ddea1d51826ae1',
  files: '45000846ec755626a2106a6f267db03470716264cc162191cb44b030f795b49e'
}
const versions = {before: baseline.version, after: version}
const sides = Object.keys(versions)
const tools = () => hashes([
  'scripts/sample.py','scripts/trace.py','scripts/measure.mjs','scripts/edge-check.mjs',
  'scripts/edge-lab.mjs','scripts/edge-ui.mjs','scripts/edge-order.mjs','tests/fixture.ts','src/authorization.ts'
])
const files = () => hashes([
  'manifest.json', 'package.json', 'package-lock.json', 'tsconfig.json', 'scripts/build.mjs',
  ...readdirSync('src',{recursive:true,withFileTypes:true}).filter(f=>f.isFile()).map(f=>join(f.parentPath,f.name).replaceAll('\\','/'))
])
const dist = () => Object.fromEntries(readdirSync('dist').sort().map(n=>[n,sha(readFileSync(join('dist',n)))]))
const plan = []
const sizes = '10,250,1000'
for (const group of ['latency', 'steady']) {
  for (const block of [1, 2]) {
    const add = (label, side, script, args, options={}) =>
      plan.push({group, name:label+'-'+block+'-'+side, side, script, args, ...options})
    const order = block === 1 ? sides : sides.toReversed()
    const pair = (label, script, args, options) => {
      for (const side of order) add(label, side, script, args, options)
    }
    if (group === 'steady') {
      pair('native250','edge-check',[80,'--inventory',250,1])
      pair('native1000','edge-check',[20,'--inventory',1000,1])
      pair('navigation','edge-check',[10,'--lifecycle',250,'--discard-now'])
      continue
    }
    pair('normal','measure',[sizes,10,'normal'])
    pair('light','measure',['250',6,'normal'],{light:true})
    pair('simulateWait','measure',['250',8,'simulateWait'])
    pair('watch','measure',['250',6,'watch'])
    pair('slow','measure',['250',3,'slow'])
    for (const kind of ['middle','tail','invalid','pending'])
      pair(kind,'measure',[sizes,3,kind])
    for (const kind of block === 1 ? ['choice','first'] : ['first','choice'])
      add(kind,'after','measure',['250,1000',4,kind])
    add('paired','after','measure',[sizes,10,'paired'])
    pair('race','edge-check',[3,'--watch',250,'--race'])
  }
}
// 常规组的小表尾延迟波动较大。另行复测，不和原组混合。
for (const block of [1, 2]) {
  for (const side of block===1 ? sides : sides.toReversed())
    plan.push({group:'steady',name:'small-'+block+'-'+side,side,script:'measure',args:['10',30,'normal'],light:true})
}
if (mode === '--plan') {
  console.log(JSON.stringify(plan))
  process.exit(0)
}

const lines = raw => raw.split(/\r?\n/).filter(l=>l.startsWith('{')||l.startsWith('[')).map(l=>JSON.parse(l))
function collect(folder) {
  const read = file => readFileSync(join(folder,file),'utf8')
  const builds = {}, probes = tools()
  assert.deepEqual(readdirSync(folder).filter(n=>n.endsWith('.info')).sort(),plan.map(r=>r.name+'.info').sort())
  const runs = plan.map(({name})=>{
    const {dist,tools,...entry}=JSON.parse(read(name+'.info'))
    assert.deepEqual(tools,probes,name)
    builds[entry.side] ??= dist
    assert.deepEqual(dist,builds[entry.side],name)
    const raw=lines(read(name+'.jsonl'))
    if (entry.script==='measure') delete raw[0].pid
    return {...entry,raw,memory:lines(read(name+'.memory'))}
  })
  const edge=execFileSync('powershell.exe',['-NoProfile','-Command',
    "(Get-Item -LiteralPath (Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Microsoft/Edge/Application/msedge.exe')).VersionInfo.ProductVersion"
  ],{encoding:'utf8',windowsHide:true}).trim()
  return {version,baseline,environment:{os:process.platform+' '+release(),cpu:cpus()[0].model,node:process.version,edge},
    tools:probes,files:files(),builds,runs}
}
const number = x => +x.toFixed(3)
function distribution(values) {
  assert.ok(values.length && values.every(Number.isFinite))
  const sorted = values.toSorted((a,b)=>a-b), n = values.length
  const mid = (sorted[Math.floor((n-1)/2)] + sorted[Math.floor(n/2)])/2
  return [mid,sorted[Math.ceil(.95*n)-1],sorted.at(-1)].map(number)
}
const format = values => distribution(values).join(' / ')
const samples = run => run.raw.slice(2)
const inputs = (data,label,side) => data.runs.filter(r=>r.side===side && r.name.startsWith(label+'-'))
const cases = (data,label,side,n) => inputs(data,label,side).flatMap(samples).filter(v=>v.n===n)
function resources(memory) {
  assert.ok(memory.length>1 && memory.every((r,i)=>r.length===13 && r[1]>=0 && r[2]>0 &&
    r[8]>0 && r[9]>0 && Number.isSafeInteger(r[10]) && (!i || r[0]>=memory[i-1][0])))
  return {wall:memory.at(-1)[0],cpu:memory.at(-1)[1],peak:Math.max(...memory.map(r=>r[2])),
    load:distribution(memory.map(r=>r[7]))[0]}
}
function activeSamples({raw:[result], memory}) {
  const t=result.times
  return memory.filter(x=>x[10]>=t[0] && x[10]<=t.at(-1))
}
function validate(data) {
  assert.equal(data.version, version)
  assert.deepEqual(data.baseline, baseline)
  assert.deepEqual(data.tools, tools(), '测量脚本已变更')
  assert.deepEqual(data.files, files(), '请使用当前源码重新测量')
  assert.deepEqual(data.builds.after, dist(), 'dist 与受测构建不一致')
  const old=data.builds.before
  assert.equal(sha(JSON.stringify(Object.fromEntries(Object.keys(old).sort().map(k=>[k,old[k]])))),baseline.files)
  assert.equal(data.runs.length,plan.length)
  let end=0
  for (const [index, run] of data.runs.entries()) {
    const {start,finish,code,raw,memory,...entry}=run
    assert.deepEqual(entry,plan[index])
    const {side,args,script,light}=entry
    assert.ok(start>=end && finish>start && code===0, entry.name)
    end=finish
    resources(memory)
    assert.equal(raw[0].version,versions[side])
    if (script==='edge-check') {
      const [r]=raw
      assert.equal(raw.length,1)
      assert.equal(r.mode,'simulate')
      assert.equal(r.attempted,false)
      if (args.includes('--race')) {
        const prior=side==='before'
        assert.equal(r.phase,prior?'BACKOFF':'READY')
        assert.equal(r.errors,Number(prior))
        assert.equal(r.competition.filter(([k])=>k==='selected').length,prior?1:2)
        assert.equal(r.clicks.length,0)
      } else if (args.includes('--inventory')) {
        assert.equal(r.round,1)
        assert.equal(r.checks,args[0])
        assert.equal(r.times.length,r.checks)
        assert.equal(r.counts.length,r.checks)
        assert.ok(r.counts.every((v,i)=>Number.isSafeInteger(v) && (!i || v>=r.counts[i-1])))
        assert.equal(r.requests.length,r.checks-1)
        assert.equal(r.writes,r.checks-1)
        assert.equal(r.painted.length,r.requests.length)
        assert.equal(r.errors,0)
        assert.ok(r.requests.every((t,i)=>!i || t>=r.enabled[i-1]))
        assert.ok(r.matched && r.selectMs>=0 && r.selectMs<600 && r.bytes>0)
      } else {
        assert.equal(r.phase,'READY')
        assert.ok(r.checks===args[0]+1 && !r.finalHovers && r.totalListLoads===1 && !r.hiddenRows)
        assert.ok(r.lifecycle.some(e=>e[1]==='forced' && e[5]))
      }
      continue
    }
    const [sizes, count, kind]=args
    assert.equal(raw[0].scenario,kind)
    assert.equal(raw[0].light,!!light || kind==='paired')
    assert.ok(raw[1].cold>0 && raw[1].panel>0)
    const rows=samples(run)
    const ns=sizes.split(',').map(Number)
    const actions=kind==='paired'?['empty','full','ready','readyTail','dense','tail','eventTail']:['']
    const seen=new Set()
    assert.equal(rows.length,ns.length*count*actions.length)
    for(const c of rows) {
      const k=[c.n,c.i,c.action].join('/')
      assert.ok(!seen.has(k) && ns.includes(c.n) && c.scenario===kind &&
        Number.isInteger(c.i) && c.i>=0 && c.i<count && actions.includes(c.action??''),entry.name+' '+k)
      seen.add(k)
      if (kind==='paired') {
        assert.ok(c.test>=0 && c.peer>=0)
        continue
      }
      const ops=c.wire.map(x=>x[0])
      assert.equal(c.hidden,0)
      assert.equal(c.checks,2)
      const alert=kind==='watch', simulate=kind==='simulateWait'
      assert.equal(ops.filter(op=>op==='scan').length,alert?1:2)
      assert.equal(ops.filter(op=>op==='select').length,Number(!alert))
      assert.equal(ops.filter(op=>op==='recheck').length,Number(simulate))
      assert.equal(ops.filter(op=>op==='confirmOnce').length,Number(!simulate && !alert))
      assert.ok(ops.includes('changed') && !ops.slice(ops.indexOf('changed')).includes('scan'))
      assert.equal(c.wire.reduce((n,x)=>n+x[3],0),c.messageBytes??c.bytes)
      if(alert){
        assert.equal(c.clicks,0)
        assert.ok(c.ready>=0 && c.finalChecks===0)
        if(side==='after') assert.equal(c.prices,0)
      } else if(simulate) {
        assert.equal(c.clicks,1)
        assert.equal(c.finalChecks,1)
        assert.ok(c.finalRead>=0 && c.ready>=c.preflightReply && c.preflightReply>=c.readyStamp)
        assert.ok(c.preflight>0 && c.fromMatch>0)
        if(side==='after') assert.ok(c.preparation>0)
      } else {
        const stamps=[c.wake,c.candidate,c.select,c.quote,c.lock,c.send,c.create,c.confirm]
        assert.ok(stamps.every((x,i)=>x>=0 && (!i || x>=stamps[i-1])),k+' 时序')
        const lock = c.storage.findIndex(([op])=>op==='CONFIRMING')
        assert.ok(lock>0 && c.storage[lock+1][0]==='read' && c.lockWrite>=0 && c.lockRead>=0)
        assert.equal(c.messages,ops.length)
        if (!light) {
          assert.ok(c.content.mutation>=0 && c.content.mutation<=c.candidate && c.firstRead>=0)
          assert.ok(c.readyStamp>=c.send && c.readyStamp<=c.create && c.preflight>0)
          if (side==='after') assert.ok(Number.isFinite(c.reported) && c.reported>=0)
        }
      }
    }
  }
}

function summary(data) {
  const {environment:e}=data
  const out=[
    '# AutoDL Watch '+version+' 性能对照','',
    'v'+baseline.version+'（'+baseline.commit.slice(0,7)+'）与本地 v'+version+'。'+
    e.os+'，'+e.cpu+'，Edge '+e.edge+'，Node '+e.node+'。'+
    '共 '+plan.length+' 个独立浏览器会话。版本对照按先旧后新、再新后旧的顺序串行运行，策略实验和同文档对照另列。原始数据与测量工具指纹见 [samples.json.gz](samples.json.gz)，[复跑说明](test-report.md#复跑)。','',
    '旧安装包 SHA-256 `'+baseline.edge+'`。当前后台脚本 SHA-256 `'+data.builds.after['worker.js']+'`。全部文件的逐项摘要随原始记录保存。','',
    '表中分布按 **中位数 / P95 / 最大值** 排列。默认单位为毫秒。P95 取向上取整的经验秩，低于 20 个样本时等于最大值。所有样本和冷启动均保留，不估计总体 P99。差值取后列中位数减前列中位数。','',
    '仅使用隔离 Edge 和回环网页。创建与继续是本机按钮事件，无真实平台订单、扣费或网络响应。计时使用临时副本，替换本机站点、注入计时和计数、隔离通知。通知在独立验收里开启。首台待报价对照另有一份仅改变选择策略的临时副本。'
  ]
  const table=(label,head=['v'+baseline.version,'v'+version])=>{
    out.push('','## '+label,'','| 指标 | 每组 n | '+head.join(' | ')+' | 中位数差 |',
      '| --- | ---: | ---: | ---: | ---: |')
  }
  const row=(label,group,field)=>{
    const [a,b]=group.map(list=>list.map(typeof field==='function'?field:c=>c[field]))
    assert.equal(a.length,b.length,label)
    out.push('| '+[label,a.length,format(a),format(b),number(distribution(b)[0]-distribution(a)[0])].join(' | ')+' |')
  }
  const paired=(label,n)=>sides.map(s=>cases(data,label,s,n))
  const scales=[10,250,1000]
  table('冷启动与首次渲染')
  const cold=sides.map(side=>data.runs.filter(r=>r.side===side && r.group==='latency' && r.script==='measure' &&
    !['choice','first','paired'].includes(r.args[2])).map(r=>r.raw[1]))
  row('测试启动至面板首次渲染返回',cold,'cold')
  row('面板文档时间原点至首次渲染返回',cold,'panel')
  out.push('','两版各取时延对照的 18 个会话，每个使用独立的临时浏览器配置。前者计入测试引导和 Edge 启动，后者起于面板文档。终点是首轮渲染函数返回，不表示屏幕已经完成绘制或官网数据已经就绪。')
  table('常规场景，库存写入到创建和继续')
  for(const n of scales){
    const group=paired('normal',n)
    for(const [label,field] of [
      ['库存写入至观察器',c=>c.content.mutation],['库存写入至后台信号','wake'],
      ['观察器至后台匹配',c=>c.candidate-c.content.mutation],['后台信号至匹配',c=>c.candidate-c.wake],
      ['匹配至页面处理选机',c=>c.content.selectStart-c.candidate],['匹配至选中',c=>c.select-c.candidate],
      ['到货至选中','select'],['选中至夹具写完报价','platformWait'],['选中至稳定计时器执行',c=>c.content.timer-c.select],
      ['选中至核价回信',c=>c.quote-c.select],
      ['写入提交锁','lockWrite'],['回读提交锁','lockRead'],['发出确认至点击前检查通过',c=>c.readyStamp-c.send],
      ['选中至点击前检查通过（含锁）','preflight'],['到货至创建','create'],['到货至继续','confirm']
    ]) row(n+' 行 · '+label,group,field)
  }
  out.push('','库存写入由页面处理器起始标记，选中取单选框 change 事件。常规组初始表缺货，监听建立 100 毫秒后首行有货，夹具同步更新账单。核价回信包含稳定等待和消息往返。匹配取后台选出候选的时刻，最终检查取页面脚本完成最后一次只读判断、进入付费分支之前的时刻。时间跨度有重叠，不可逐行相加。')
  table('启动、诊断与跨进程开销')
  for(const n of scales){
    const group=paired('normal',n)
    for(const [label,field] of [
      ['已加载克隆页自动绑定','bind'],['绑定数据（字节）','bindBytes'],['启动至监听','startToListen'],
      ['首次任务读表','firstRead'],['读表调用（次）',c=>c.reads.length],['到货后读表合计',c=>c.reads.filter(r=>r[2]>=0).reduce((v,r)=>v+r[1],0)],
      ['DOM 查询（次）','queries'],['单价读取（次）','prices'],['页面消息（条）','messages'],
      ['页面消息（字节）','messageBytes'],['其中型号目录信号（条）',c=>c.wire.filter(r=>r[0]==='catalog').length],
      ['到货信号起的页面消息（条）',c=>c.wire.length-c.wire.findIndex(r=>r[0]==='changed')],
      ['状态写入（次）','writes'],['状态写入（字节）','writeBytes']
    ]) row(n+' 行 · '+label,group,field)
  }
  out.push('','DOM 计数包含自动绑定和任务中的 querySelector / querySelectorAll，不含 matches、closest、直接遍历行以及浏览器内部布局。全表编号核实仍与行数成正比。读表调用包括检查编号和单行的局部操作。自动绑定独立计量，新版任务页只返回上下文与行数，查看「主机」才加载明细。消息和状态统计从自动绑定之后开始，计入来源、查表、监听、点选、写锁和回执。消息按页面请求及回复的 UTF-8 JSON 计算，另计网页主动信号，不含浏览器内部封装、控制面板命令和测试探针。型号目录独立于任务，可能在绑定结束前后上报。状态写入含当时的日志，不等同于磁盘实际写入量。')
  table('候选位置与报价场景')
  for(const [key,title] of [['middle','中间行'],['tail','末行'],['invalid','首行待报价、次行有价'],['pending','唯一待报价、点选后补价'],['slow','180 毫秒后更新整机费用'],['light','减少插桩']]){
    for(const n of key==='slow'||key==='light'?[250]:scales){
      const g=paired(key,n)
      row(n+' 行 · '+title+' · 至选中',g,'select')
      row(n+' 行 · '+title+' · 至创建',g,'create')
      if(key==='slow') row(n+' 行 · 选中至页面实际写价',g,'platformWait')
    }
  }
  out.push('','轻插桩组不替换 DOM 查询函数和读表函数，仍记录页面事件、消息与存储 API。两组各用新浏览器会话，不能直接把差值全部归给插桩。')
  table('10 行独立复测')
  const small=paired('small',10)
  for(const [label,field] of [
    ['自动绑定','bind'],['到货至后台信号','wake'],['后台信号至匹配',c=>c.candidate-c.wake],
    ['匹配至选中',c=>c.select-c.candidate],['到货至选中','select'],['选中至核价回信',c=>c.quote-c.select],
    ['写入提交锁','lockWrite'],['回读提交锁','lockRead'],['到货至创建','create'],['到货至继续','confirm']
  ]) row(label,small,field)
  for (const index of [1,2]){
    const g=sides.map(s=>cases(data,'small-'+index,s,10))
    row('第 '+index+' 批 · 到货至选中',g,'select')
    row('第 '+index+' 批 · 到货至创建',g,'create')
  }
  out.push('','常规组中 10 行创建时间分布波动，另加四个轻插桩会话，每次连续 30 单。两版以相反顺序各跑两次，只生成 10 行表。与轮换三种表格、启用完整计数的主实验分开报告。')
  table('同一张表上的只读命令')
  for(const n of scales){
    for(const [action,title] of Object.entries({empty:'刷新前确认缺货',full:'首轮缺货',ready:'首轮密集有货',readyTail:'首轮末行有货',dense:'刷新前密集有货',tail:'刷新前末行有货',eventTail:'变化后末行有货'})){
      const g=cases(data,'paired','after',n).filter(c=>c.action===action)
      row(n+' 行 · '+title,[g.map(c=>c.peer),g.map(c=>c.test)],x=>x)
    }
  }
  out.push('','在同一隔离文档中轮换两份打包脚本的调用顺序，先完成布局再读表。不计网络、工作进程及跨进程往返。「首轮缺货」对比相同业务需求下生成诊断的代价，新版不再回传空闲不足的每一行。')
  table('首行待报价、末行已有报价的策略实验',['点选首行','优先已有报价'])
  for(const n of [250,1000]) {
    const g=['first','choice'].map(k=>cases(data,k,'after',n))
    for(const [label,key] of [['至选中','select'],['至创建','create'],['单价读取次数','prices']]) row(n+' 行 · '+label,g,key)
  }
  out.push('','仅临时副本改变选机策略。两端都可选，首行仅在点击后立即出现有效单价，这是有利于首行的假设。没有将这一假设套到生产页面。独立的缺价测试还覆盖点击后仍无价格的情况。')
  table('持续模拟与纯库存提醒，250 行')
  const sim=paired('simulateWait',250)
  for(const [label,field] of [['到货至选中','selected'],['选中至最终检查','preflight'],['匹配至最终检查','fromMatch'],
    ['侧栏显示的准备时间','preparation'],['显示值与终检计时的绝对差',c=>Math.abs(c.preparation-c.fromMatch)],
    ['最后一次只读命令','finalRead'],['到货至 READY','ready'],['消息字节','bytes']])
    row('模拟 · '+label,sim,field)
  const news=paired('watch',250)
  for(const [label,field] of [['到货至 READY','ready'],['消息字节','bytes'],['单价读取（含绑定）','prices'],['点选次数','clicks'],['状态写入次数','writes']])
    row('提醒 · '+label,news,field)
  out.push('','v1.8.4 的侧栏数字截止于启动最后一次检查之前，v'+version+' 截止于检查通过。跨版本应看统一插桩的「匹配至最终检查」。READY 取面板收到写入事件之时，不含通知服务投递。')
  table('同一构建的两种准备路径，250 行',['持续模拟','隔离付费流程'])
  const paid=paired('normal',250)[1]
  for(const [key,label] of [['preflight','选中至最终检查'],['fromMatch','匹配至最终检查'],['readyStamp','到货至最终检查']]){
    const groups=[sim[1],paid]
    out.push('| '+[label,groups.map(g=>g.length).join(' / '), ...groups.map(g=>format(g.map(c=>c[key]))),
      number(distribution(paid.map(c=>c[key]))[0]-distribution(sim[1].map(c=>c[key]))[0])].join(' | ')+' |')
  }
  const paidTimes=scales.flatMap(n=>paired('normal',n)[1])
  out.push('','两种模式从同一缺货表等到首行有货，调用同一段最终检查。付费流程包含锁写入和回读。样本分别来自不同会话，不把两个中位数的差当成锁耗时。',
    '', '新版常规付费夹具共 '+paidTimes.length+' 次，任务记录与独立探针从匹配到最终检查的绝对差为 '+
      format(paidTimes.map(c=>Math.abs(c.reported-c.fromMatch)))+' 毫秒。任务记录采用整数毫秒，不包含创建按钮和确认弹窗的后续耗时。')

  out.push('','## 系统负载与慢样本','',
    '| 顺序 | 版本 | 行数 | 到货至选中 | 到货至创建 | 最慢创建的阶段分解 | 系统 CPU 中位数 |',
    '| --- | --- | ---: | ---: | ---: | --- | ---: |')
  for(const r of data.runs.filter(r=>r.name.startsWith('normal-'))){
    for(const n of scales){
      const g=samples(r).filter(c=>c.n===n), max=g.reduce((a,b)=>a.create>b.create?a:b)
      const cuts=[0,max.wake,max.candidate,max.select,max.quote,max.lock,max.create]
      out.push('| '+[r.name,versions[r.side],n,format(g.map(c=>c.select)),format(g.map(c=>c.create)),
        cuts.slice(1).map((t,i)=>number(t-cuts[i])).join(' + '),resources(r.memory).load+'%'].join(' | ')+' |')
    }
  }
  out.push('','每批最慢一单按到达后台、完成匹配、选中、核价回信、锁回读完成、创建依次分解。这里的系统负载包含其他应用。浏览器调度、页面布局和扩展处理交错，各段不能直接当成纯 JavaScript 时间。')
  out.push('','## 轻插桩组最慢样本','',
    '| 批次 | 行数 | 到货至匹配 | 匹配至选中 | 选中至核价回信 | 核价至锁回读 | 锁回读至创建 | 到货至创建 |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |')
  for(const r of data.runs.filter(r=>r.name.startsWith('light-'))){
    const c=samples(r).reduce((a,b)=>a.create>b.create?a:b)
    out.push('| '+[r.name,c.n,c.candidate,number(c.select-c.candidate),number(c.quote-c.select),
      number(c.lock-c.quote),number(c.create-c.lock),c.create].join(' | ')+' |')
  }
  out.push('','## 所有至少 500 毫秒的创建样本','',
    '| 批次 | 行 / 序号 | 到货至创建 | 观察器 | 后台收到 | 页面开始检查 | 匹配 | 点选 | 核价回信 | 锁回读 | 最长浏览器或存储调用 |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |')
  for(const r of data.runs.filter(r=>r.script==='measure')){
    for(const c of samples(r).filter(c=>c.create>=500)){
      const [op,,time]=[...c.storage,...c.api].filter(([,t])=>t>=0 && t<c.create).reduce((a,b)=>a[2]>b[2]?a:b)
      out.push('| '+[r.name,c.n+' / '+c.i,c.create,c.content?.mutation??'—',c.wake,c.content?.inspectStart??'—',
        c.candidate,c.select,c.quote,c.lock,op+' '+time].join(' | ')+' |')
    }
  }
  out.push('','序号 i 从 0 开始。各时点均相对库存写入，最后一列取到货后、创建前发起的浏览器查询、闹钟、徽标或存储调用的最长耗时。消息派发在 wire 中另记。相邻事件间的空档还涉及排队和跨进程调度，无法据此归因于某一个 API。')
  out.push('','## 创建前的库存竞争','',
    '| 批次 | 版本 | 首次点选 | 丢失后再到货至第二次点选 | 终点 | 错误次数 | 创建次数 |',
    '| --- | --- | ---: | ---: | --- | ---: | ---: |')
  for(const run of data.runs.filter(r=>r.name.startsWith('race-'))){
    const [r]=run.raw
    const clicks=r.competition.filter(([k])=>k==='selected')
    const returned=r.competition.find(([k])=>k==='returned')
    out.push('| '+[run.name,r.version,r.selectMs,clicks.length===2?clicks[1][1]-returned[1]:'—',r.phase,r.errors,r.clicks.length].join(' | ')+' |')
  }
  out.push('','候选选中 35 毫秒后失去库存，380 毫秒后重新出现。以第一轮退避或模拟完成为观测终点。旧版进入退避就停止实验，不能由此推断它永远无法恢复。')
  out.push('','## 持续缺货至末轮有货','',
    '| 批次 | 行数 | 检查 | 墙钟秒 | CPU 秒 | CPU 毫秒/轮 | 单核占用 | 私有峰值 MiB | 系统 CPU 中位数 | 空轮写入次数 | 写入字节 | 相邻检查间隔 |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |')
  for (const run of data.runs.filter(r=>r.group==='steady' && r.script==='edge-check')){
    const [r]=run.raw, native=run.args[1]==='--inventory'
    const {wall,cpu,peak,load}=resources(run.memory)
    const intervals=native?r.times.slice(1).map((t,i)=>t-r.times[i]):r.intervals
    out.push('| '+[run.name,r.rowCount,r.checks,wall,cpu,number(1000*cpu/r.checks),number(100*cpu/wall)+'%',peak,
      load+'%',r.writes,r.bytes,format(intervals)].join(' | ')+' |')
  }
  out.push('','native 组模拟官网原地刷新，每次遮罩约 400 毫秒、按钮约 1 秒恢复，空轮结束后等 1 秒才允许下一轮。期间可见旧表短暂显示假库存。navigation 组没有原地刷新按钮，含整页加载、慢图片、筛选和主动卸载后台来源列表，末轮先读空表再到货。两种工作负载分开报告。整页重载的相邻间隔不计末轮读取空表后由库存变化触发的额外检查。','',
    '| 批次 | 样本数 | 稳态私有 MiB | 稳态起止 MiB | 进程组 CPU 毫秒/秒 | 渲染进程 CPU 毫秒/秒 | 首轮至末轮秒数 | 末轮到货至选中 |',
    '| --- | ---: | --- | --- | ---: | ---: | ---: | ---: |')
  for (const run of data.runs.filter(r=>r.group==='steady' && r.script==='edge-check')){
    const [r]=run.raw
    const m=activeSamples(run)
    const start=m[0], last=m.at(-1), wall=last[0]-start[0]
    assert.ok(wall>0)
    out.push('| '+[run.name,m.length,format(m.map(r=>r[2])),start[2]+' → '+last[2],
      number((last[1]-start[1])*1000/wall),number((last[4][0]-start[4][0])*1000/wall),
      number((r.times.at(-1)-r.times[0])/1000),r.selectMs].join(' | ')+' |')
  }
  out.push('','整段 CPU 包含浏览器启动。稳态按首轮读表至末轮读表之间的采样点估算，每约 0.5 秒记录一次该测试进程启动的 Edge 子树，已退出进程保留最后一笔 CPU，私有内存只累计同一时点。短命进程和采样间的峰值可能漏记。进程组含网页、浏览器、GPU 和其他服务，不能归因于扩展本身。没有通过额外请求或改变后台节流来加速。')
  table('持续监测的两次合并结果')
  for(const [name,title] of [['native250','原地刷新 250 行'],['native1000','原地刷新 1000 行'],['navigation','整页重载 250 行']]){
    const groups=sides.map(s=>inputs(data,name,s))
    const perSecond=r=>{
      const m=activeSamples(r)
      return 1000*(m.at(-1)[1]-m[0][1])/(m.at(-1)[0]-m[0][0])
    }
    row(title+' · 全程 CPU 毫秒/轮',groups,r=>resources(r.memory).cpu*1000/r.raw[0].checks)
    row(title+' · 稳态 CPU 毫秒/秒',groups,perSecond)
    row(title+' · 会话私有峰值 MiB',groups,r=>resources(r.memory).peak)
    row(title+' · 稳态私有中位数 MiB',groups,r=>distribution(activeSamples(r).map(x=>x[2]))[0])
    row(title+' · 空轮写入字节/次',groups,r=>r.raw[0].bytes/r.raw[0].writes)
    if(name!=='navigation'){
      row(title+' · 首次刷新检查累计单价解析',groups,r=>r.raw[0].counts[0])
      row(title+' · 后续空轮新增单价解析',groups,r=>{
        const c=r.raw[0].counts
        return c.at(-3)-c[0]
      })
      row(title+' · 点选返回时累计单价解析',groups,r=>r.raw[0].counts.at(-1))
    }
    row(title+' · 相邻检查间隔',groups.map(g=>g.flatMap(r=>{
      const t=r.raw[0].times
      return r.raw[0].intervals ?? t.slice(1).map((v,i)=>v-t[i])
    })),v=>v)
  }
  out.push('','原地刷新按同一文档累计单价读取。首次刷新检查包含页面绑定、启动和第一次刷新。排除首次检查及末次到货和点选两次上报后，计算其间空轮的新增量。点选返回时的累计值不含此后的最终核对。整页重载会重置文档计数，因此不按此法合并。','',
    '每种负载每版只有两次独立运行。会话级分位数仅描述这两次，间隔按同负载合并并保留相关性，不能把同一进程的连续采样当作几百次独立实验。')
  return out.join('\n')+'\n'
}

const collecting=mode==='--collect'||mode==='--directory'
const data=collecting?collect(directory):JSON.parse(gunzipSync(readFileSync(archive)))
validate(data)
const text=summary(data)
if(mode==='--check') {
  assert.equal(sha(readFileSync(report)),sha(text),'指标和样本不一致')
  console.log('已核实 '+plan.length+' 个隔离会话、受测文件、原始样本与报告。')
} else if(mode==='--raw') writeFileSync(1, JSON.stringify(data))
else if(mode==='--collect'||mode==='--write'){
  if(collecting) writeFileSync(archive,gzipSync(JSON.stringify(data),{level:9}))
  writeFileSync(report,text)
} else writeFileSync(1,text)
