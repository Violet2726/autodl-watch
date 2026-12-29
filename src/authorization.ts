import { check, CREATE_PROMPT, instancePattern, type Job, type Plan, type Authorization } from './domain'
import { checkLimit, validate } from './filters'

// 固定字段顺序，序列化与浏览器重启都不能改变授权的含义。
export function scope(account: string, sourceId: string, p: Plan, wait: boolean, hourLimit: number) {
  validate(p)
  checkLimit(hourLimit)
  check(account && instancePattern.test(sourceId), '请先选择来源并核对完整 ID', '身份')
  return JSON.stringify([
    CREATE_PROMPT,
    account,
    sourceId,
    p.region,
    p.billing,
    p.models,
    p.count,
    p.copy,
    p.cuda,
    p.driver,
    p.minExpand,
    p.extraPage,
    p.minutes,
    p.interval,
    p.failures,
    wait,
    1,
    hourLimit,
    '开机时平台价',
    0
  ])
}
export function checkGrant(grant: Authorization | undefined, expected: string, now: number) {
  check(
    grant &&
      grant.platformAllowed === true &&
      grant.acceptPlatformRate === true &&
      grant.scope === expected &&
      Number.isSafeInteger(grant.issued) &&
      grant.issued <= now &&
      now - grant.issued <= 30000,
    '本次授权无效或条件变化，请重新检查单次抢卡范围',
    '权限'
  )
}
export function assertAuthorized(job: Job, now: number): asserts job is Job & { hourLimit: number } {
  const a = job.authorization
  check(
    job.mode === 'once' &&
      a &&
      a.task === job.id &&
      a.platformAllowed === true &&
      a.acceptPlatformRate === true &&
      job.hourLimit !== undefined &&
      a.scope === scope(job.account, job.sourceId, job.plan, job.waitForStock, job.hourLimit) &&
      job.until === a.issued + job.plan.minutes * 60000 &&
      now >= job.started &&
      now < job.until &&
      job.source.id === job.sourceId &&
      job.source.region === job.plan.region &&
      job.source.status === '已关机' &&
      job.baselineComplete === true &&
      job.baseline.includes(job.sourceId) &&
      job.baseline.every((id) => instancePattern.test(id)) &&
      new Set(job.baseline).size === job.baseline.length &&
      Number.isSafeInteger(a.issued) &&
      a.issued <= job.started &&
      job.started - a.issued <= 30000,
    '本次任务缺少有效付费授权，请停止后重新开始',
    '权限'
  )
}
