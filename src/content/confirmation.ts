import {check,CLONE,Fault} from '../domain'
import {all,enabled,exact,inspectSafety,one,txt,visibleDialogs} from './dom'

// 仅匹配在 Edge 实测的 AutoDL 文案。只归一全角标点和空白，不使用关键词放行。
const normalize=(s:string)=>s.normalize('NFKC').replace(/\s/g,'')
const ada=normalize('您当前选择的为Ada架构的GPU（40系列、H800等）, 该架构的GPU需使用CUDA11.3及以上版本的CUDA')
export function adaPrompt(box:HTMLElement){
  inspectSafety(box)
  const body=normalize(txt(box))
  if(/[￥¥元]|费用|支付|扣费|充值|余额|续费|计费|价格|折扣|付费|优惠券/.test(body))
    throw new Fault('费用','出现费用提示，未自动确认，请在官网核价')
  const unknown='未识别的二次确认，已停止点击，请在官网核对'
  check(all(document,'.el-overlay').length===1&&
    box.matches('.el-overlay.is-message-box > .el-message-box[aria-modal=true][aria-label=dialog]')&&
    body===ada+'重新选择继续',unknown)
  const message=one(box,'.el-message-box__content .el-message-box__message','兼容提示正文')
  check(normalize(txt(message))===ada&&all(box,'.el-message-box__status.el-icon-warning').length===1,unknown)
  const actions=one(box,':scope > .el-message-box__btns','兼容提示操作区')
  const back=exact(actions,':scope > button[type=button]','重新选择')
  const confirm=exact(actions,':scope > button[type=button]','继续')
  const close=one(box,'button.el-message-box__headerbtn[type=button][aria-label=Close]','关闭按钮')
  const buttons=all(box,'button,[role=button]')
  check(buttons.length===3&&buttons.every(e=>[back,confirm,close].includes(e))&&
    all(box,'input,textarea,select,a,[role=checkbox],[role=link],iframe,form').length===0&&
    confirm.matches('.el-button--primary')&&enabled(confirm)&&enabled(back),unknown)
  return confirm
}

// 只监听当前文档中本次创建引发的首个弹窗；超时、换页、人工介入均不得补点。
export function waitForPrompt(signal:AbortSignal,deadline:number){
  return new Promise<HTMLElement>((resolve,reject)=>{
    const observer=new MutationObserver(probe)
    const timer=setTimeout(()=>finish(new Fault('任务','未等到可核实的二次确认，请检查官网')),Math.max(0,deadline-Date.now()))
    const events=['pointerdown','keydown','pagehide','visibilitychange'] as const
    function intervene(){finish(new Fault('任务','已切换页面或用户接管，未自动确认'))}
    function finish(value:HTMLElement|Error){
      clearTimeout(timer);observer.disconnect()
      signal.removeEventListener('abort',intervene)
      for(const type of events)window.removeEventListener(type,intervene,true)
      if(value instanceof Error)reject(value)
      else resolve(value)
    }
    function probe(){
      try{
        check(!signal.aborted&&document.visibilityState==='visible'&&location.pathname===CLONE&&Date.now()<deadline,
          '页面、任务或确认时限变化','任务')
        const dialogs=visibleDialogs()
        check(dialogs.length<=1,'出现多个弹窗，未自动确认')
        if(!dialogs.length){
          try{inspectSafety()}catch(e){if(!(e instanceof Fault&&e.kind==='加载'))throw e}
          return
        }
        const box=dialogs[0]
        adaPrompt(box)
        finish(box)
      }catch(error){finish(error instanceof Error?error:new Fault('网页','未能核实二次确认'))}
    }
    observer.observe(document.body,{childList:true,subtree:true,characterData:true,attributes:true,
      attributeFilter:['class','style','aria-hidden','hidden','aria-modal']})
    signal.addEventListener('abort',intervene,{once:true})
    for(const type of events)window.addEventListener(type,intervene,true)
    probe()
  })
}
