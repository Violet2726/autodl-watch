import {CLONE,Fault,type Command,type Reply} from '../domain'
import {execute} from './actions'
import {observeInventory} from './watch'
import {observeCatalog} from './catalog'

let running:AbortController|undefined
let disconnect:(()=>void)|undefined
function signal(op:'changed'|'loaded'|'due',job?:string,due?:number){
  if(chrome.runtime?.id)void chrome.runtime.sendMessage({channel:'watch-stock',op,job,due}).catch(()=>{})
}
chrome.runtime.onMessage.addListener((msg,sender,send:(r:Reply|boolean)=>void)=>{
  if(sender.id!==chrome.runtime.id||msg?.channel!=='watch-page')return
  if(msg.op==='listen'||msg.op==='unlisten'||msg.op==='cancel'){
    disconnect?.();disconnect=undefined
    if(msg.op==='listen')disconnect=observeInventory(msg.baseline,()=>signal('changed',msg.job),
      {due:msg.due,run:()=>signal('due',msg.job,msg.due)})
    if(msg.op!=='cancel'){send(true);return}
  }
  if(msg.op==='cancel'){running?.abort();send({ok:false,kind:'任务',message:'已终止'});return}
  if(running){send({ok:false,kind:'加载',message:'网页操作进行中'});return}
  running=new AbortController()
  execute(msg as Command,running.signal).then(page=>send({ok:true,page})).catch(error=>{
    const e=error instanceof Fault?error:new Fault('网页','网页结构异常，请检查后重试')
    send({ok:false,kind:e.kind,message:e.message})
  }).finally(()=>{running=undefined})
  return true
})
if(location.pathname===CLONE)signal('loaded')
observeCatalog(item=>{
  if(chrome.runtime?.id)void chrome.runtime.sendMessage({channel:'watch-stock',op:'catalog',item}).catch(()=>{})
})
