export const SITE='https://www.autodl.com'
export const LIST='/console/instance/list', CLONE='/cloneInstance'
export const MIN_REFRESH_SECONDS=0.1
export const instancePattern=/^[a-z0-9]{10}-[a-z0-9]{8}$/
export type Issue='登录'|'权限'|'网页'|'网络'|'加载'|'配置'|'库存'|'费用'|'身份'|'任务'
export class Fault extends Error {
  constructor(public kind:Issue, message:string){ super(message) }
}
export function check(ok:unknown,message:string,kind:Issue='网页'):asserts ok {
  if (!ok) throw new Fault(kind,message)
}
export interface Source {
  id:string; name:string; region:string; machine:string; status:string; gpu:string; count:number
}
export interface Host {
  id:string; gpu:string; vram:number|null; free:number; total:number; enabled:boolean; selected:boolean
  region:string; billing:string; cpu:number|null; memory:number|null; cpuModel:string
  disk:number|null; expand:number|null; driver:string; cuda:string; cents:number|null; at:number
}
export type Mode='simulate'|'watch'|'once'|'auto'
export interface Plan {
  models:string[]; count:number; region:string; billing:'按量计费'; copy:boolean
  minExpand:number
  cuda:string; driver:string
  interval:number; minutes:number; failures:number; extraPage:boolean
}
export interface Preset {name:string; plan:Plan}
export interface Authorization {scope:string; issued:number; platformAllowed:true; acceptPlatformRate:true}
export type RunSettings=Pick<Plan,'minutes'|'interval'|'failures'>
export const defaults:Plan={
  models:[], count:1, region:'', billing:'按量计费',copy:false,
  minExpand:0,cuda:'13.0',driver:'',
  interval:1,minutes:120,failures:5,extraPage:false
}
export type InstancePage={kind:'list'; account:string; sources:Source[]; complete:boolean}
export type ClonePage={kind:'clone'; account:string; sourceId:string; name:string; region:string; copy:boolean
  billing:string; count:number; models:string[]; choices:string[]; hosts:Host[]; selected:string; at:number}
export type Page=InstancePage|ClonePage
export interface Guard {account:string;sourceId:string;plan:Plan;until:number}
export type Command={op:'scan'}|{op:'scanReady'}|({op:'enter'|'configure'|'inspect'|'reloadCheck'}&Guard)|
  ({op:'select';expected:Host}&Guard)|({op:'confirmOnce';expected:Host;taskId:string;prompt:'ada-11.3'}&Guard)
export type Reply={ok:true;page:Page}|{ok:false;kind:Issue;message:string}
export type Phase='PRECHECK'|'NAVIGATING'|'MONITORING'|'MATCH_FOUND'|'VALIDATING'|'READY'|'PAUSED'|'STOPPED'|'BACKOFF'|'LOGIN_REQUIRED'|'CONFIRMING'|'VERIFYING'|'RECORDED'|'ERROR'
export interface Job extends Guard {
  id:string; mode:Mode; phase:Phase; listTab:number; tab:number; source:Source; baseline:string[]
  started:number; ended?:number; next:number; last:number; lastReload?:number; checks:number; errors:number; reason:string
  hosts:Host[]; picked?:Host; result?:Source; baselineComplete:boolean; lastError:string; attempted?:number
  waitForStock?:boolean; nextRefresh?:number; changes?:number
  authorization?:Authorization&{task:string}
}
export interface Entry {time:number;level:'信息'|'警告'|'错误';kind:Issue;message:string}
export interface Binding {tab:number;page:Page;at:number}
export interface Catalog {account:string;region:string;choices:string[];at:number}
export interface State {job?:Job;bind?:Binding;logs:Entry[];presets:Preset[];revision:number;catalogs?:Catalog[]}
export const busy=(j?:Job)=>!!j && ['PRECHECK','NAVIGATING','MONITORING','MATCH_FOUND','VALIDATING','BACKOFF'].includes(j.phase)
export const resumable=(j?:Job)=>!!j && ['PAUSED','LOGIN_REQUIRED','ERROR'].includes(j.phase)
export const locked=(j?:Job)=>busy(j)||resumable(j)||j?.phase==='READY'||j?.phase==='VERIFYING'||j?.phase==='CONFIRMING'
export const continuous=(j:Job)=>j.mode==='watch'||(j.mode==='once'&&j.waitForStock===true)
export const listening=(j:Job)=>continuous(j)&&j.phase==='MONITORING'&&j.next>0&&!j.attempted&&!j.picked
export const inventoryKey=(hosts:Host[])=>JSON.stringify(hosts.map(({at:_,...rest})=>rest))
export const formatMoney=(c:number|null)=>c===null?'未知':'¥'+(c/100).toFixed(2)
export const formatTime=(v:number)=>v?new Date(v).toLocaleTimeString('zh-CN',{hour12:false}):'—'
export const sameList=(a:string[],b:string[])=>a.length===b.length&&a.every(x=>b.includes(x))
