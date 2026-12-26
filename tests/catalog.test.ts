import test from 'node:test'
import assert from 'node:assert/strict'
import {addCatalog,lifetime,modelSuggestions,pagePath} from '../src/catalog'
import {observeCatalog} from '../src/content/catalog'
import {execute} from '../src/content/actions'
import {CLONE,LIST,SITE,type Catalog} from '../src/domain'
import {clone,install,list,listMarkup,markup,plan,source} from './fixture'
const pause=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms))

test('型号早于主机表出现时先显示标签，未触发页面操作',async()=>{
  const w=install()
  const table=document.querySelector('.machine-table')!
  table.remove()
  let clicks=0;document.addEventListener('click',()=>clicks++)
  const page=await execute({op:'scanReady'},new AbortController().signal)
  assert.equal(page.kind,'clone')
  if(page.kind==='clone'){
    assert.deepEqual(page.choices,plan.models)
    assert.deepEqual(page.hosts,[])
  }
  assert.equal(clicks,0);w.close()
})
test('列表切换到克隆路由时自动发现型号，普通库存数字变化不会重复上报',async()=>{
  const w=install(listMarkup,LIST)
  const found:Catalog[]=[]
  const stop=observeCatalog(entry=>found.push(entry))
  try{
    await pause(120)
    assert.equal(found.length,0)
    w.history.pushState({},'',CLONE+'?id='+source.id+'&copy_data_disk=&expand_size=0')
    document.body.innerHTML=markup
    await pause(180)
    assert.deepEqual(found[0].choices,plan.models)
    const change=document.querySelector('.filter-item input[type=checkbox]')!.parentElement!
    change.lastChild!.textContent=plan.models[0]+' (0/4)'
    await pause(160)
    assert.equal(found.length,1)
    change.parentElement!.insertAdjacentHTML('beforeend','<label><input type="checkbox" value="Test new">Test new (0/8)</label>')
    await pause(180)
    assert.deepEqual(found[1].choices,[...plan.models,'Test new'])
  }finally{stop();w.close()}
})
test('仅使用同账号同地区最近读到的选项，无缓存回退到该区实例的真实型号',()=>{
  const cache=addCatalog([],clone,10000)
  assert.deepEqual(modelSuggestions(list,source.region,cache,10001).choices,clone.choices)
  assert.deepEqual(modelSuggestions({...list,account:'different'},source.region,cache,10001).choices,[source.gpu])
  assert.deepEqual(modelSuggestions(list,'其他区',cache,10001).choices,[])
  assert.deepEqual(modelSuggestions(list,source.region,cache,10000+lifetime).choices,[source.gpu])
  assert.equal(addCatalog(cache,clone,10002),cache)
  assert.equal(Object.hasOwn(cache[0],'hosts'),false)
  assert.equal(pagePath(SITE+LIST),LIST)
  assert.equal(pagePath(SITE+CLONE+'?id=test'),CLONE)
  assert.equal(pagePath(SITE+'/login'),undefined)
  assert.equal(pagePath(SITE+'.invalid'+CLONE),undefined)
})
