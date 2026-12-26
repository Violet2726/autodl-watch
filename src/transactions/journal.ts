// 离线验收模块，未导入发行包。没有网页确认或交易执行器。
import {check,instancePattern,type Job,type InstancePage,type Host} from '../domain'
import {matchNew} from '../workflow'
import {reasons,validate} from '../filters'

export interface Approval {
  task:Job; platformApproved:boolean; userApproved:boolean; quantity:1; lockedHourly:number
  day:number; account:string; sourceId:string; copy:boolean; until:number; selected:Host
}
type Stage='SUBMITTING'|'VERIFYING'|'ACCEPTED'|'USABLE'|'CLONING'|'SUCCESS'|'REJECTED'|'COPY_FAILED'
export interface RecordState {auth:Approval; at:number; phase:Stage; target?:string; accepted?:number; usable?:number; system?:number; data?:number}
type Evidence={taskId:string;sourceId:string;page:InstancePage;target?:string;accepted?:boolean;rejected?:boolean;usable?:boolean;systemCopied?:boolean;dataCopied?:boolean;copyFailed?:boolean}
function guard(a:Approval,t:number){
  const j=a.task,h=a.selected
  validate(j.plan)
  check(Number.isSafeInteger(a.lockedHourly)&&a.lockedHourly>0,'必须核实授权报价')
  check(a.platformApproved===true&&a.userApproved===true&&a.quantity===1&&j.mode==='auto'&&j.phase==='VALIDATING','授权无效')
  check(a.account===j.account&&j.sourceId===a.sourceId&&a.copy===j.plan.copy&&a.until===j.until&&t<j.until&&t>=j.started,'授权范围变化')
  check(j.baselineComplete&&j.baseline.includes(j.sourceId)&&j.baseline.every(x=>instancePattern.test(x)),'实例基线不完整')
  check(j.picked?.id===h.id&&j.picked.gpu===h.gpu&&j.picked.cents===h.cents&&h.selected&&!reasons(h,j.plan,t).length,'主机校验失败')
  check(a.day===0&&a.lockedHourly===h.cents!*j.plan.count,'价格未锁定')
}
export class Journal {
  private db:Promise<IDBDatabase>
  constructor(factory:IDBFactory,name='watch-verification'){
    this.db=new Promise((resolve,reject)=>{
      const req=factory.open(name,1)
      req.onupgradeneeded=()=>req.result.createObjectStore('journal')
      req.onsuccess=()=>resolve(req.result)
      req.onerror=()=>reject(req.error)
    })
  }
  // 读取、检查和落盘必须在同一读写事务中，提交成功前不准调用执行器。
  private async change(fn:(prev?:RecordState)=>RecordState){
    const db=await this.db
    return new Promise<RecordState>((resolve,reject)=>{
      const tx=db.transaction('journal','readwrite',{durability:'strict'})
      const table=tx.objectStore('journal'),req=table.get('single')
      let next:RecordState
      req.onsuccess=()=>{
        try{next=fn(req.result);table.put(next,'single')}
        catch(e){tx.abort();reject(e)}
      }
      tx.oncomplete=()=>resolve(next)
      tx.onabort=()=>reject(tx.error)
    })
  }
  begin(input:Approval,time:number){
    const auth=structuredClone(input)
    return this.change(prev=>{
      check(!prev||prev.phase==='REJECTED'&&prev.auth.task.id!==auth.task.id,'存在不可重放的提交记录')
      guard(auth,time)
      return {auth,phase:'SUBMITTING',at:time}
    })
  }
  reconcile(e:Evidence,time:number){
    return this.change(r=>{
      check(r,'缺少提交记录')
      const j=r.auth.task
      check(j.id===e.taskId&&r.auth.sourceId===e.sourceId&&e.page.account===j.account&&time>=r.at,'证据不属于本次任务')
      if(['SUCCESS','REJECTED','COPY_FAILED'].includes(r.phase))return r
      if(r.phase==='SUBMITTING')r.phase='VERIFYING'
      if(!e.page.complete||!j.baseline.every(id=>e.page.sources.some(s=>s.id===id)))return r
      const fresh=e.page.sources.filter(s=>!j.baseline.includes(s.id))
      if(e.rejected&&!e.accepted&&!r.accepted&&!e.target&&!fresh.length){r.phase='REJECTED';return r}
      if(e.rejected)return r
      if(e.accepted){r.accepted??=time;if(r.phase==='VERIFYING')r.phase='ACCEPTED'}
      const matches=matchNew(j,e.page)
      if(!r.accepted||!e.target||!instancePattern.test(e.target)||matches.length!==1||matches[0].id!==e.target||r.target&&r.target!==e.target)return r
      r.target=e.target
      if(e.copyFailed){r.phase='COPY_FAILED';return r}
      if(e.usable)r.usable??=time
      if(e.systemCopied)r.system??=time
      if(e.dataCopied&&r.system&&j.plan.copy)r.data??=time
      if(r.usable)r.phase=r.system?'CLONING':'USABLE'
      if(r.usable&&r.system&&(!j.plan.copy||r.data))r.phase='SUCCESS'
      return r
    })
  }
}
