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
const manifest = JSON.parse(readFileSync('manifest.json'))
const version = manifest.version_name ?? manifest.version
const baseline = {
  version: '1.10.0',
  commit: '20f2a07a1314c7e2bb47714646fc1a8d9856f734',
  edge: '17cf913bd702da8214186dcb7b606e85310da3e21f4838c9afe2396e8d47aba2',
  files: 'f2f207ded2b1281565835d2e87d61f370f179526f51d4847c2f8ef1692bb7d57'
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
for (const group of ['latency', 'steady']) {
  for (const block of [1,2]) {
    const pair = (label, script, args) => {
      for (const side of block === 1 ? sides : sides.toReversed())
        plan.push({group,name:label+'-'+block+'-'+side,side,script,args})
    }
    if (group === 'latency') {
      pair('small','measure',['10',20,'normal'])
      pair('large','measure',['250,1000',6,'normal'])
      pair('watch','measure',['10,250',4,'watch'])
      pair('simulateWait','measure',['10',8,'simulateWait'])
      pair('choice','measure',['10',5,'choice'])
    } else {
      pair('restore','edge-order',['--restore'])
      pair('race','edge-check',[3,'--watch',10,'--race'])
      pair('native10','edge-check',[10,'--inventory',10,1])
      pair('native250','edge-check',[8,'--inventory',250,1])
    }
  }
}
// 用同一 DOM 交替检查两份内容脚本，隔离消息和网页导航。
const pairedReads = ['empty','full','ready','readyTail','dense','tail','eventTail']
plan.push({group:'steady',name:'paired',side:'after',script:'measure',args:['10,250,1000',12,'paired']})
// 延长常用十行场景，区分浏览器启动附近的开销与后续空轮。仍按正反顺序各一对。
for (const block of [1,2])
  for (const side of block === 1 ? sides : sides.toReversed())
    plan.push({group:'steady',name:'native10x30-'+block+'-'+side,side,script:'edge-check',args:[30,'--inventory',10,1]})
if (mode === '--plan') {
  console.log(JSON.stringify(plan))
  process.exit(0)
}

const lines = raw => raw.split(/\r?\n/).filter(l=>l.startsWith('{')||l.startsWith('[')).map(l=>JSON.parse(l))
function collect(folder) {
  const read = file => readFileSync(join(folder,file),'utf8')
  const builds = {}, probes = tools()
  assert.deepEqual(readdirSync(folder).filter(n=>n.endsWith('.info')).sort(),plan.map(r=>r.name+'.info').sort())
  function readRun(name) {
    const {dist,tools,...entry}=JSON.parse(read(name+'.info'))
    assert.deepEqual(tools,probes,name)
    builds[entry.side] ??= dist
    assert.deepEqual(dist,builds[entry.side],name)
    const raw=lines(read(name+'.jsonl'))
    if (entry.script==='measure' && raw.length) delete raw[0].pid
    return {...entry,raw,memory:lines(read(name+'.memory'))}
  }
  const runs=plan.map(({name})=>readRun(name))
  // 中断的批次连同已成功的另一侧单独保存，不混入对照分布，也不打包带本机路径的错误日志。
  const incomplete=readdirSync(folder,{withFileTypes:true}).filter(d=>d.isDirectory() && /^failed-\d+$/.test(d.name))
    .flatMap(d=>readdirSync(join(folder,d.name)).filter(n=>n.endsWith('.info')).map(n=>({
      attempt:d.name,...readRun(join(d.name,n.slice(0,-5)))
    }))).sort((a,b)=>a.start-b.start)
  const edge=execFileSync('powershell.exe',['-NoProfile','-Command',
    "(Get-Item -LiteralPath (Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Microsoft/Edge/Application/msedge.exe')).VersionInfo.ProductVersion"
  ],{encoding:'utf8',windowsHide:true}).trim()
  return {version,baseline,environment:{os:process.platform+' '+release(),cpu:cpus()[0].model,node:process.version,edge},
    tools:probes,files:files(),builds,runs,incomplete}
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
  for (const {attempt,start,finish,code,raw,memory,...entry} of data.incomplete) {
    assert.deepEqual(entry,plan.find(r=>r.name===entry.name))
    assert.ok(/^failed-\d+$/.test(attempt) && finish>start && Number.isInteger(code) && Array.isArray(memory))
    if (raw.length) assert.equal(raw[0].version,versions[entry.side])
  }
  let end=0
  for (const [index, run] of data.runs.entries()) {
    const {start,finish,code,raw,memory,...entry}=run
    assert.deepEqual(entry,plan[index])
    const {side,args,script}=entry
    assert.ok(start>=end && finish>start && code===0, entry.name)
    end=finish
    resources(memory)
    assert.equal(raw[0].version,versions[side])
    const prior=side==='before'
    if (script==='edge-order') {
      assert.deepEqual(raw.map(c=>c.stage),['backoff','resume','pending'])
      for (const c of raw) {
        assert.equal(c.version,versions[side])
        assert.ok(!c.trace.sent && !c.trace.create && !c.trace.continue && c.trace.selected.length===1)
        if(c.stage==='pending'){
          assert.equal(c.phase,'PAUSED')
          assert.equal(c.locked,false)
        } else {
          assert.equal(c.phase,'READY')
          assert.equal(c.clones,1)
          assert.equal(c.trace.refresh?.length??0,1)
          assert.ok(c.trace.selected[0]>=c.start)
        }
      }
      continue
    }
    if (script==='edge-check') {
      const [r]=raw
      assert.equal(raw.length,1)
      assert.equal(r.mode,'simulate')
      assert.equal(r.attempted,false)
      if (args.includes('--race')) {
        assert.equal(r.phase,'READY')
        assert.equal(r.errors,0)
        assert.equal(r.competition.filter(([k])=>k==='selected').length,2)
        assert.ok(r.competition.some(([k])=>k==='returned'))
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
      }
      continue
    }
    const [sizes, count, kind]=args
    assert.equal(raw[0].scenario,kind)
    assert.equal(raw[0].light,kind==='paired')
    assert.ok(raw[1].cold>0 && raw[1].panel>0)
    const rows=samples(run)
    const ns=sizes.split(',').map(Number)
    const seen=new Set()
    if (kind==='paired') {
      assert.equal(rows.length,ns.length*count*pairedReads.length)
      for (const c of rows) {
        const key = [c.n,c.i,c.action].join('/')
        assert.ok(!seen.has(key) && c.scenario===kind && ns.includes(c.n) && pairedReads.includes(c.action) &&
          Number.isInteger(c.i) && c.i>=0 && c.i<count && [c.peer,c.test].every(t=>Number.isFinite(t)&&t>=0),key)
        seen.add(key)
      }
      continue
    }
    assert.equal(rows.length,ns.length*count)
    for(const c of rows) {
      const k=[c.n,c.i].join('/')
      assert.ok(!seen.has(k) && ns.includes(c.n) && c.scenario===kind &&
        Number.isInteger(c.i) && c.i>=0 && c.i<count,entry.name+' '+k)
      seen.add(k)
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
      const lookups=alert || simulate ? c.windowCalls : c.api.filter(([op])=>op==='windows.get').length
      assert.equal(lookups,prior && !alert ? 1 : 0)
      assert.equal(c.prices,0)
      if(kind==='choice')assert.equal(c.picked,'T1机')
      if(alert){
        assert.equal(c.clicks,0)
        assert.ok(c.ready>=0 && c.finalChecks===0)
        assert.equal(c.prices,0)
      } else if(simulate) {
        assert.equal(c.clicks,1)
        assert.equal(c.finalChecks,1)
        assert.ok(c.finalRead>=0 && c.ready>=c.preflightReply && c.preflightReply>=c.readyStamp)
        assert.ok(c.preflight>0 && c.fromMatch>0)
        assert.ok(c.preparation>0)
      } else {
        const stamps=[c.wake,c.candidate,c.select,c.selectedReply,c.lock,c.send,c.create,c.confirm]
        assert.ok(stamps.every((x,i)=>x>=0 && (!i || x>=stamps[i-1])),k+' 时序')
        const lock = c.storage.findIndex(([op])=>op==='CONFIRMING')
        assert.ok(lock>0 && c.storage[lock+1][0]==='read' && c.lockWrite>=0 && c.lockRead>=0)
        assert.equal(c.messages,ops.length)
        assert.ok(c.content.mutation>=0 && c.content.mutation<=c.candidate && c.firstRead>=0)
        assert.ok(c.readyStamp>=c.send && c.readyStamp<=c.create && c.preflight>0)
        const tabs=c.api.filter(([op,t])=>op==='tabs.get' && t>=0 && t<c.send)
        assert.ok(tabs.length===3 && tabs[1][1]>=c.candidate-0.2 && tabs[1][1]<=c.select && tabs.at(-1)[1]>=c.lock-0.2)
        assert.ok(Number.isFinite(c.reported) && c.reported>=0)
      }
    }
  }
}

function summary(data) {
  const {environment:e}=data
  const out=[
    '# AutoDL Watch '+version+' 性能对照','',
    'v'+baseline.version+' Beta 1（'+baseline.commit.slice(0,7)+'）与 v'+version+'。'+
    e.os+'，'+e.cpu+'，Edge '+e.edge+'，Node '+e.node+'。'+
    '本表使用最终脚本的 '+plan.length+' 个串行测量批次。相同构建的[首轮数据](samples-initial.json.gz)单独保留，差异见[审计](audit.md)。另有 '+data.incomplete.length+' 条未组成完整配对的试验记录，单独保存在原始数据的 incomplete 字段，不进入分布。每个恢复批次包含三个独立浏览器会话，其他批次各一个。前 36 批按先旧后新、再新后旧的顺序串行运行，随后在同一文档轮换检查，最后按相同交叉顺序追加 4 批各 30 轮的十行测试。原始数据与测量工具指纹见 [samples.json.gz](samples.json.gz)，[复跑说明](test-report.md#复跑)。','',
    '旧安装包 SHA-256 `'+baseline.edge+'`。当前后台脚本 SHA-256 `'+data.builds.after['worker.js']+'`。全部文件的逐项摘要随原始记录保存。','',
    '表中分布按 **中位数 / P95 / 最大值** 排列。默认单位为毫秒。P95 取向上取整的经验秩，低于 20 个样本时等于最大值。所有样本均保留，启动另记，不估计总体 P99。差值取后列中位数减前列中位数。','',
    '仅使用隔离 Edge 和回环网页。创建与继续是本机按钮事件，无真实平台订单、扣费或网络响应。计时使用临时副本，替换本机站点、注入计时和计数、隔离通知。通知在独立验收里开启。首行待报价组同时给首尾各一台足量主机，两版均自行决定选择顺序。'
  ]
  const table=(label,head=['v'+baseline.version+' Beta 1','v'+version])=>{
    out.push('','## '+label,'','| 指标 | 每组 n | '+head.join(' | ')+' | 中位数差 |',
      '| --- | ---: | ---: | ---: | ---: |')
  }
  const row=(label,group,field)=>{
    const [a,b]=group.map(list=>list.map(typeof field==='function'?field:c=>c[field]))
    assert.equal(a.length,b.length,label)
    out.push('| '+[label,a.length,format(a),format(b),number(distribution(b)[0]-distribution(a)[0])].join(' | ')+' |')
  }
  const paired=(label,n)=>sides.map(s=>cases(data,label,s,n))
  const signals = c => c.wire.find(([op])=>op==='inspect')[1]-c.stockAt
  const api = (c,name) => c.api.filter(([op,t])=>op===name && t>=0 && t<c.send)
  const duration = (c,name) => api(c,name).reduce((sum,x)=>sum+x[2],0)
  const firstRead = c => c.storage.find(([op,t])=>op==='read' && t>=0)
  const tabCount = c => api(c,'tabs.get').length
  const winCount = c => api(c,'windows.get').length
  const scales = [10,250,1000]
  table('正常路径')
  for(const n of scales) {
    const g=paired(n===10?'small':'large',n)
    for(const [title,k] of [
      ['已加载克隆页绑定','bind'],['开始到建立监听','startToListen'],['首次任务读表','firstRead'],
      ['到货至 DOM 观察器',c=>c.content.mutation],['观察器至发信',c=>c.content.posted-c.content.mutation],
      ['发信至后台收到信号',c=>c.wake-c.content.posted],['到货至后台收到信号','wake'],
      ['信号至开始读存储',c=>firstRead(c)[1]-c.wake],['首次任务状态读取',c=>firstRead(c)[2]],
      ['信号至发起页面检查',c=>signals(c)-c.wake],
      ['检查消息往返',c=>c.wire.find(([op])=>op==='inspect')[2]],
      ['页面检查实际执行',c=>c.content.inspectEnd-c.content.inspectStart],
      ['信号至匹配',c=>c.candidate-c.wake],['点选前标签查询',c=>api(c,'tabs.get')[1][2]],
      ['匹配至点选',c=>c.select-c.candidate],['并行写入恢复记录',c=>c.storage.find(([op])=>op==='VALIDATING')[2]],
      ['到货至点选','select'],['点选至配置更新事件','platformWait'],
      ['点选至选机回信',c=>c.selectedReply-c.select],
      ['选机回信至开始写锁',c=>c.storage.find(([op])=>op==='CONFIRMING')[1]-c.selectedReply],
      ['提交锁写入','lockWrite'],['提交锁回读','lockRead'],
      ['锁后标签查询',c=>api(c,'tabs.get').at(-1)[2]],['锁核对完毕至发出创建指令',c=>c.send-c.lock],
      ['发出指令至网页收到',c=>c.content.confirmOnceStart-c.send],
      ['点选至最后只读检查（含锁）','preflight'],['到货至创建','create'],['到货至继续','confirm']
    ]) row(n+' 行 · '+title,g,k)
  }
  out.push('','到货是夹具写库存的起点，点选取真实单选框 change。这里两版均使用前台选机页，以便直接比较。后台标签和失焦行为另在真实窗口及回环用例验证。两版都含页面、调度和消息开销。信号至开始读存储是串行队列及其入口的观测上界。首次任务状态读取是该次请求到回调的墙钟时间，也包含调度等待。检查执行是内容脚本在网页内的时间，包含在消息往返中。点选前标签查询取到货后第二次查询，锁后查询取最后一次。恢复记录与选机并行，各阶段不可直接相加。')
  table('同页读表复核')
  const local = samples(data.runs.find(r=>r.name==='paired'))
  const labels = ['全缺货探测','缺货诊断','首行命中','末行命中','全有货探测','末行探测','到货事件复读']
  for (const n of scales) for (const [i,action] of pairedReads.entries()) {
    const group = local.filter(c=>c.n===n && c.action===action)
    row(n+' 行 · '+labels[i],['peer','test'].map(k=>group.map(c=>c[k])),v=>v)
  }
  out.push('','同页对照单独测量，不混入完整任务统计。每种规模共用同一文档和已完成的布局，轮换两份打包脚本的先后顺序。统计内容脚本只读指令，包括身份与页面检查，不含后台、消息往返、存储或付费。全缺货探测保留全部行，仅将空闲数设为零。首行与末行命中使用完整条件同步路径，探测使用刷新前检查。单一文档内的重复次数不能当作独立浏览器数。')
  table('工作量与浏览器调用')
  for (const n of scales) {
    const g=paired(n===10?'small':'large',n)
    for(const [title,k] of [
      ['到货至派发前 tabs.get 次数',tabCount],['窗口核实次数',winCount],
      ['标签调用累计毫秒',c=>duration(c,'tabs.get')],['窗口调用累计毫秒',c=>duration(c,'windows.get')],
      ['读表函数调用次数',c=>c.reads.length],['单价读取','prices'],['DOM 查询','queries'],
      ['页面消息数','messages'],['消息字节','messageBytes'],['状态写入','writes'],['写入字节','writeBytes'],
      ['准备时间与终检探针绝对差',c=>Math.abs(c.reported-c.fromMatch)]
    ]) row(n+' 行 · '+title,g,k)
  }
  out.push('','消息按后台发往页面、页面回复及页面主动信号的 JSON 字节计，不含浏览器封装及测试命令。写入字节包含任务和日志，实际磁盘流量另受缓存影响。DOM 计数含自动绑定时的 querySelector 和 querySelectorAll，未计直接遍历和布局。读表次数包括监听交接时的余量探测和点选后的目标行核对，不能视作同样次数的完整解析。')
  table('只读任务')
  const sim=paired('simulateWait',10)
  for(const [label,k] of [['窗口查询','windowCalls'],['到货至点选','selected'],['点选至终检','preflight'],['匹配至终检','fromMatch'],['最终只读消息','finalRead'],['到货至 READY','ready'],['写入次数','writes']])
    row('持续模拟 10 行 · '+label,sim,k)
  for(const n of [10,250])
    for (const [label,k] of [['到货至 READY','ready'],['DOM 查询','queries'],['点选次数','clicks'],['单价解析','prices'],['最终检查','finalChecks'],['消息字节','bytes']])
      row('提醒 '+n+' 行 · '+label,paired('watch',n),k)
  out.push('','模拟和提醒均不写提交锁。READY 以观察到本地状态变更为终点，不含声音、桌面通知或邮件投递。')
  table('首行待报价与末行已报价同时有货')
  for (const [label,k] of [['到货至点选','select'],['点选至终检','preflight'],['到货至创建','create'],['单价解析','prices']])
    row('10 行 · '+label,paired('choice',10),k)
  out.push('','两版均选择待报价的首行 T1机。夹具在点选后同步显示单价。不能由此推断官网未报价主机一定可创建。')
  out.push('','## 交叉顺序与慢样本','',
    '| 会话 | 行数 | 创建分布 | 最慢样本 i | 信号到达 | 后台匹配 | 点选 | 选机回信 | 锁回读 | 创建指令 | 创建点击 | 最慢 API | 系统 CPU 中位数 |',
    '| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |')
  for(const r of data.runs.filter(r=>['normal','choice'].includes(r.args[2]))) {
    for(const n of r.args[0].split(',').map(Number)) {
      const g=samples(r).filter(c=>c.n===n)
      const c=g.reduce((x,y)=>x.create>y.create?x:y)
      const apiMax=[...c.storage,...c.api].filter(([,t])=>t>=0 && t<c.create).reduce((x,y)=>x[2]>y[2]?x:y)
      out.push('| '+[r.name,n,format(g.map(x=>x.create)),c.i,c.wake,c.candidate,c.select,c.selectedReply,c.lock,c.send,
        c.create,apiMax[0]+' '+apiMax[2],resources(r.memory).load+'%'].join(' | ')+' |')
    }
  }
  out.push('','各时间点相对到货起点。最慢 API 取创建前、到货后发起的浏览器查询、保存和调度调用，页面消息往返另有原始记录。即使各次调用都很快，调用之间也可能存在任务调度、解析及进程切换等待。')
  out.push('','## 原地恢复与派发','',
    '| 会话 | 分支 | 选机文档加载次数 | 原地刷新次数 | 继续或到期至点选 | 状态 | 发出创建 | 留锁 |',
    '| --- | --- | ---: | ---: | ---: | --- | ---: | --- |')
  for(const r of data.runs.filter(r=>r.script==='edge-order')) for(const c of r.raw) {
    out.push('| '+[r.name,c.stage,c.clones,c.trace.refresh?.length??0,c.start?c.trace.selected[0]-c.start:'—',
      c.phase,c.trace.sent?.length??0,c.locked?'是':'否'].join(' | ')+' |')
  }
  out.push('','backoff 和 resume 在临时副本首次配置时注入加载失败，并让原文档年龄超过 25 秒。前者按退避截止时间恢复，后者为单轮模拟手动继续。回环网页原地更新需约 100 毫秒，整页也由本机提供。pending 在回读提交锁后模拟原标签即将导航，验证两版均不派发创建。')
  out.push('','## 库存竞争','',
    '| 会话 | 首次到货至点选 | 掉卡后重新到货至点选 | 最终状态 | 故障累计 | 创建次数 |',
    '| --- | ---: | ---: | --- | ---: | ---: |')
  for(const r of data.runs.filter(r=>r.name.startsWith('race-'))){
    const [c]=r.raw
    const picked=c.competition.filter(([k])=>k==='selected')
    const returned=c.competition.find(([k])=>k==='returned')
    out.push('| '+[r.name,c.selectMs,picked[1][1]-returned[1],c.phase,c.errors,c.clicks.length].join(' | ')+' |')
  }
  out.push('','## 持续缺货到末轮命中','',
    '| 会话 | 检查 | 耗时秒 | 进程组 CPU 秒 | 全程 CPU 毫秒/轮 | 稳态 CPU 毫秒/秒 | 稳态私有 MiB | 私有峰值 MiB | 空轮保存次数 | 保存字节 | 相邻间隔 | 末轮到货到选中 | 整机 CPU 中位数 |',
    '| --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: | --- | ---: | ---: |')
  for(const r of data.runs.filter(r=>r.name.startsWith('native'))){
    const [c]=r.raw, m=activeSamples(r)
    const {wall,cpu,peak,load}=resources(r.memory)
    const a=m[0],b=m.at(-1)
    const steady=(b[1]-a[1])*1000/(b[0]-a[0])
    const gaps=c.times.slice(1).map((t,i)=>t-c.times[i])
    out.push('| '+[r.name,c.checks,wall,cpu,number(cpu*1000/c.checks),number(steady),format(m.map(x=>x[2])),
      peak,c.writes,c.bytes,format(gaps),c.selectMs,load+'%'].join(' | ')+' |')
  }
  out.push('','每轮读完等待 1 秒，最后一轮加载完成后有货。加载遮罩约 400 毫秒，按钮约 1 秒恢复。稳态取首末次读表间每约 0.5 秒采集的进程组样本。全程包含启动，CPU 为整个隔离 Edge 子树的累计时间，不能归给单一脚本。短命进程与瞬时峰值可能漏记。每版每种表格和轮数组合只有两次独立运行，不能推断整天运行情况。')
  out.push('','### 稳态进程组分项','','| 会话 | 浏览器主进程 | 渲染进程 | GPU 进程 | 其他 |',
    '| --- | ---: | ---: | ---: | ---: |')
  for (const r of data.runs.filter(r=>r.name.startsWith('native'))) {
    const m=activeSamples(r), a=m[0], b=m.at(-1)
    const split=[3,4,5,6].map(k=>number((b[k][0]-a[k][0])*1000/(b[0]-a[0])))
    out.push('| '+[r.name,...split].join(' | ')+' |')
  }
  out.push('','单位为每秒墙钟时间占用的 CPU 毫秒。渲染进程包括网页和扩展，其他进程包括浏览器服务。不能据此把波动全部归给某个扩展函数。')
  out.push('','### 启动影响与延长观察','',
    '| 十行 30 轮 | 首个区间样点（秒） | 前段 CPU | 后段 CPU | 前段 GPU 进程 | 后段 GPU 进程 | 后段私有 MiB |',
    '| --- | ---: | ---: | ---: | ---: | ---: | --- |')
  for (const r of data.runs.filter(r=>r.name.startsWith('native10x30-'))) {
    const m=activeSamples(r), a=m[0], b=m.at(-1), split=m.find(s=>s[0]>=a[0]+10)
    assert.ok(split && b[0]-split[0]>10)
    const rate=(x,y,gpu=false)=>number(1000*(gpu?y[5][0]-x[5][0]:y[1]-x[1])/(y[0]-x[0]))
    out.push('| '+[r.name,a[0],rate(a,split),rate(split,b),rate(a,split,true),rate(split,b,true),
      format(m.filter(x=>x[0]>=split[0]).map(x=>x[2]))].join(' | ')+' |')
  }
  out.push('','为区分冷启动与连续运行，测试计划预留了 30 轮观察。首个样点相对采集启动，取首次读表以后第一个样点。分界点是再过 10 秒的首个样点，前后两段都报告 CPU 毫秒/秒。GPU 进程已含在总数中。延长观察用于分辨时序，保留上表全部完整区间。')
  return out.join('\n')+'\n'
}

const collecting=mode==='--collect'||mode==='--directory'
const data=collecting?collect(directory):JSON.parse(gunzipSync(readFileSync(archive)))
validate(data)
const text=summary(data)
if(mode==='--check') {
  assert.equal(sha(readFileSync(report)),sha(text),'指标和样本不一致')
  console.log('已核实 '+plan.length+' 个隔离批次、受测文件、原始样本与报告。')
} else if(mode==='--raw') writeFileSync(1, JSON.stringify(data))
else if(mode==='--collect'||mode==='--write'){
  if(collecting) writeFileSync(archive,gzipSync(JSON.stringify(data),{level:9}))
  writeFileSync(report,text)
} else writeFileSync(1,text)
