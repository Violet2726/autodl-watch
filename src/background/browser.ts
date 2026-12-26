import {check,Fault,SITE,CLONE,LIST,type Command,type Page,type Reply} from '../domain'
export const delay=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms))
export async function limit<T>(work:Promise<T>,ms:number,error:string):Promise<T>{
  let t:ReturnType<typeof setTimeout>|undefined
  try{
    return await Promise.race([work,new Promise<never>((_,reject)=>{t=setTimeout(()=>reject(new Fault('加载',error)),ms)})])
  }finally{clearTimeout(t)}
}
export function cancel(id:number){
  if(id>=0)void chrome.tabs.sendMessage(id,{channel:'watch-page',op:'cancel'},{frameId:0}).catch(()=>{})
}
export async function tabInfo(id:number){
  const tab=await chrome.tabs.get(id).catch(()=>undefined)
  check(tab,'受控标签页已关闭，请停止任务后重新读取','网页')
  check(tab.url?.startsWith(SITE+'/'),'请切换到 www.autodl.com 的实例列表或克隆页面')
  const path=new URL(tab.url!).pathname
  check(path!=='/login','请在官网重新登录','登录')
  check(!tab.discarded&&!tab.frozen,'受控标签页已休眠，请激活后继续','网页')
  return {path,tab}
}
export async function ask(tab:number,command:Command):Promise<Page>{
  const {path}=await tabInfo(tab)
  check(path===LIST||path===CLONE,'请打开容器实例列表或克隆选机页')
  let result:Reply
  try{
    result=await limit(chrome.tabs.sendMessage(tab,{...command,channel:'watch-page'},{frameId:0}),26000,'等待页面超时')
  }catch(e){
    cancel(tab)
    if(e instanceof Fault)throw e
    throw new Fault('加载','网页脚本未连接，请刷新 AutoDL 标签页后重试')
  }
  check(result,'页面响应为空','加载')
  if(!result.ok)throw new Fault(result.kind,result.message)
  return result.page
}
export async function waitTab(tab:number,kind:'list'|'clone',oldDoc=false){
  const start=Date.now()
  for(;;){
    const t=await chrome.tabs.get(tab).catch(()=>undefined)
    check(t,'受控标签页已关闭')
    if(t.url?.startsWith(SITE+'/')){
      const path=new URL(t.url).pathname
      check(path!=='/login','请在官网重新登录','登录')
      if(t.status==='complete'&&path===(kind==='list'?LIST:CLONE)&&(!oldDoc||Date.now()-start>700))return
    }
    check(Date.now()-start<15000,'导航未完成，请核对页面','加载')
    await delay(250)
  }
}
export async function openList(active=false){
  const tab=await chrome.tabs.create({url:SITE+LIST,active})
  check(tab.id!==undefined,'无法打开新的实例列表')
  await waitTab(tab.id,'list')
  return tab.id
}
export async function reload(id:number){
  const {path}=await tabInfo(id)
  check(path===CLONE,'标签页不再是克隆页面')
  await chrome.tabs.reload(id)
  await waitTab(id,'clone',true)
}
