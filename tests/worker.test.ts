import { scope } from '../src/authorization'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import {
  EMAIL_ORIGIN,
  savedState,
  migrateStored,
  updateDue,
  updateSettings,
  releaseVersion,
  compareVersion,
  type EmailStatus,
  type Updates
} from '../src/protocol'
import { runInNewContext } from 'node:vm'
import assert from 'node:assert/strict'
import { SITE, LIST, CLONE, CREATE_PROMPT, type State } from '../src/domain'
import { clone, list, plan, source, host } from './fixture'

type Msg = {
  kind?: string
  layout?: unknown
  mini?: unknown
  stamp?: string
  op: string
  channel: string
  job?: string
  input?: unknown
  item?: unknown
  diskFor?: string
  summary?: boolean
  taskId?: string
  documentKey?: string
  due?: number
  key?: string
  turn?: number
  revision?: number
}
type Sender = {
  tab?: { id: number; url?: string; pendingUrl?: string; active?: boolean; windowId?: number }
  origin?: string
  url: string
  id: string
  frameId: number
  documentId?: string
  documentLifecycle?: string
}
type Result = {
  waiting?: { tab: number; started?: number; previous?: string }
  ok?: boolean
  message?: string
  retry?: boolean
  result?: string
  dispatched?: boolean
}
type Listener = (msg: Msg, sender: Sender, reply: (r: Result) => void) => boolean | undefined
const target = { ...source, id: 'testtarget-87654321', machine: host.id, status: '运行中' }
const code = readFileSync('dist/worker.js', 'utf8')

function worker(initial = code) {
  // 只给真实旧版工作进程提供当时的网页回复格式。
  const previous = initial !== code
  const priorRow = { cpu:8, memory:32, vram:16, disk:20, cpuModel:'X', cents:320, billing:plan.billing }
  let receive!: Listener
  const alarms = new Map<string, { scheduledTime: number }>()
  let onAlarm!: (info: { name: string }) => void
  type Update = (id: number, info: { status?: string; frozen?: boolean }) => void
  const updates = new Set<Update>()
  let removed!: (id: number) => void
  let replaceTab!: (added: number, removed: number) => void
  const actions: string[] = []
  const mailbox: { email?: EmailStatus; emailKey?: string; emailLimit?: unknown } = {}
  const floating = {
    saved: undefined as unknown, writes: 0, fail: false, show: true, opened: 0,
    payloads: [] as unknown[], url: SITE + CLONE
  }
  const upgrade = {
    saved: undefined as Updates | undefined,
    writes: 0,
    downloads: [] as string[],
    reloads: 0,
    fail: false
  }
  const mail = {
    grant: false,
    reads: 0,
    writes: 0,
    fail: false,
    login: false,
    denied: false,
    changedGrant: () => {},
    beforePermission: async () => {},
    beforeMailWrite: async () => {},
    now: () => Date.now(),
    times: [] as number[],
    requests: [] as { url: string; options: RequestInit; phase?: string; job?: string }[],
    respond: async (_request: RequestInit) => new Response('OK'),
    revoke: () => {}
  }
  const targets: [string, number, string | undefined][] = []
  const env = {
    tab: 2,
    pageOffset: 0,
    free: 0,
    armed: 0,
    key: '',
    list: structuredClone(list),
    session: true,
    failWrite: false,
    failVerify: false,
    failSession: false,
    failNote: false,
    failLog: false,
    failBadge: false,
    failWake: false,
    lockEvents: [] as string[],
    failClear: false,
    alarmReads: 0,
    alarmClears: 0,
    badge: '',
    failFinalOnce: false,
    lost: false,
    listGone: false,
    newListChange: false,
    writes: 0,
    foreground: true,
    activations: 0,
    minimized: false,
    documentKey: 'page-one',
    listAge: 0,
    movingList: '',
    delayReloadReply: false,
    navigateOnRead: false,
    cloneAge: 0,
    keepDocument: false,
    timeoutFirstRead: false,
    optOutDisk: false,
    otherAccount: false,
    listKey: 'list-one',
    replaceAtSelect: false,
    failStop: false,
    failPause: false,
    failReadBack: false,
    failRead: false,
    corruptReadBack: false,
    reads: 0,
    rotating: false,
    rotateOnRead: false,
    listSignal: '' as '' | 'same' | 'repeat' | 'new' | 'other' | 'disconnect',
    failRecheck: false,
    filtered: false,
    missingReaders: [] as number[],
    staleReader: false,
    sourceDocument: SITE + CLONE,
    currentPage: SITE + CLONE,
    nativeRefresh: false,
    inventoryAt: 0,
    switchDuringStart: false,
    waitForScan: false,
    failSelection: false,
    lockedLoss: "",
    hovers: 0,
    draft: undefined as unknown,
    draftWrites: 0,
    holdDraft: false,
    notices: [] as string[],
    offline: false,
    hold: false,
    holdCheckpoint: false,
    holdLock: false,
    holdFinalTab: false,
    pendingClone: false,
    windows: 0,
    holdSubmit: false,
    loading: false,
    deferLoad: false,
    replacement: -1,
    replaceUrl: SITE + CLONE + '?id=' + source.id,
    discarded: false,
    frozenList: false,
    frozenClone: false,
    emptyTable: false,
    summary: false,
    documentId: undefined as string | undefined
  }
  const sourceTab = (id: number) =>
    id === 1 || (id === env.replacement && env.replaceUrl === SITE + LIST)
  const testURL = 'chrome-extension://test/panel.html'
  let state: State = {
    presets: [],
    logs: [],
    revision: 1,
    bind: { tab: 2, at: 100, page: { ...clone, ...(previous && {hosts:[{ ...host,...priorRow }]}), documentKey: env.documentKey } }
  }
  const ignore = async () => {}
  const stub = { addListener: () => {} }
  let reached!: () => void, unblock!: () => void
  const selecting = new Promise<void>((r) => {
    reached = r
  })
  const block = new Promise<void>((r) => {
    unblock = r
  })
  const focused = async () => {
    env.windows++
    return { id: 7, focused: env.foreground, state: env.minimized ? 'minimized' : 'normal' }
  }
  const chrome = {
    permissions: {
      contains: async (details: { origins: string[] }) => {
        await mail.beforePermission()
        return mail.grant && details.origins.join() === EMAIL_ORIGIN
      },
      remove: async () => {
        mail.revoke()
        return true
      },
      onRemoved: {
        addListener(fn: (permissions: { origins: string[] }) => void) {
          mail.changedGrant = () => fn({ origins: [EMAIL_ORIGIN] })
          mail.revoke = () => {
            const had = mail.grant
            mail.grant = false
            if (had) fn({ origins: [EMAIL_ORIGIN] })
          }
        }
      }
    },
    sidePanel: {
      setPanelBehavior: ignore,
      open: async ({windowId}:{windowId:number}) => {
        assert.equal(windowId,7)
        floating.opened++
      }
    },
    windows: { get: focused, update: async () => { env.activations++ } },
    action: {
      setBadgeText: async ({ text }: { text: string }) => {
        if (state.job?.phase === 'CONFIRMING') env.lockEvents.push('badge')
        if (env.failBadge) throw Error('badge unavailable')
        env.badge = text
      },
      setBadgeBackgroundColor: ignore
    },
    alarms: {
      onAlarm: {
        addListener: (handler: typeof onAlarm) => {
          onAlarm = handler
        }
      },
      clear: async (id: string) => {
        if (env.failClear) throw Error('alarm unavailable')
        return alarms.delete(id)
      },
      get: async (id: string) => alarms.get(id),
      getAll: async () => {
        env.alarmReads++
        return Array.from(alarms, ([name, value]) => ({ name, ...value }))
      },
      clearAll: async () => {
        env.alarmClears++
        if (env.failClear) throw Error('alarm unavailable')
        alarms.clear()
      },
      create: async (id: string, o: { when?: number }) => {
        if (id === 'watch-next' && env.failWake) throw Error('alarm unavailable')
        if (state.job?.phase === 'CONFIRMING') env.lockEvents.push('alarm')
        alarms.set(id, { scheduledTime: o.when ?? Date.now() + 120000 })
      }
    },
    storage: {
      session: {
        get: async () => {
          if (env.failSession) throw new Error('session unavailable')
          return { active: env.session, mini: structuredClone(floating.saved) }
        },
        set: async ({ active, mini }: { active?: boolean; mini?: unknown }) => {
          if (active !== undefined) env.session = active
          if (mini !== undefined) {
            if (floating.fail) throw Error('session write failed')
            floating.saved = structuredClone(mini)
            floating.writes++
          }
        }
      },
      local: {
        setAccessLevel: async ({ accessLevel }: { accessLevel: string }) => {
          assert.equal(accessLevel, 'TRUSTED_CONTEXTS')
          if (mail.denied) throw Error('no storage access')
        },
        get: async (key: string | (keyof typeof mailbox)[]) => {
          if (key === 'updates') return { updates: structuredClone(upgrade.saved) }
          if (Array.isArray(key)) {
            mail.reads++
            if (mail.fail) throw Error('storage unavailable')
            return structuredClone(Object.fromEntries(key.map((k) => [k, mailbox[k]])))
          }
          if (key === 'email' || key === 'emailKey') {
            mail.reads++
            if (mail.fail) throw Error('mail storage unavailable')
            return { [key]: structuredClone(mailbox[key]) }
          }
          env.reads++
          if (env.failRead) throw new Error('read unavailable')
          if (state.job?.phase === 'CONFIRMING') {
            env.lockEvents.push('read')
            if (env.failReadBack) throw Error('storage unavailable')
            if (env.corruptReadBack) state.job.picked!.free = 1
          }
          return { state: structuredClone(state) }
        },
        remove: async (keys: ('email' | 'emailKey')[]) => {
          for (const key of keys) delete mailbox[key]
        },
        set: async (o: { state: State; lastDraft?: unknown; updates?: Updates }) => {
          if (o.updates) {
            if (upgrade.fail) throw Error('unavailable')
            upgrade.writes++
            upgrade.saved = structuredClone(o.updates)
            return
          }
          if ('lastDraft' in o && !o.state) {
            if (env.holdDraft) {
              reached()
              await block
            }
            env.draftWrites++
            env.draft = structuredClone(o.lastDraft)
            return
          }
          if ('email' in o) {
            await mail.beforeMailWrite()
            if (mail.fail) throw Error('mail storage unavailable')
            assert.ok(!('state' in o))
            Object.assign(mailbox, structuredClone(o))
            mail.writes++
            return
          }
          if (env.failPause && o.state.job?.phase === 'PAUSED') {
            env.failPause = false
            throw Error('storage unavailable')
          }
          if (env.failStop && o.state.job?.phase === 'STOPPED') throw Error('storage unavailable')
          if (env.failLog && o.state.logs[0]?.message.includes('未能送达'))
            throw Error('log storage unavailable')
          if (env.failFinalOnce && o.state.job?.phase === 'READY') {
            env.failFinalOnce = false
            throw Error('storage full')
          }
          if (env.holdCheckpoint && o.state.job?.phase === 'VALIDATING') {
            reached()
            await block
          }
          if (env.failWrite && o.state.job?.phase === 'CONFIRMING') throw new Error('storage full')
          if (env.failVerify && o.state.job?.phase === 'VERIFYING') throw new Error('storage full')
          env.writes++
          if ('lastDraft' in o) env.draft = structuredClone(o.lastDraft)
          state = structuredClone(o.state)
          if (state.job?.phase === 'CONFIRMING') env.lockEvents.push('write')
          if (env.holdLock && o.state.job?.phase === 'CONFIRMING') {
            reached()
            await block
          }
        }
      }
    },
    runtime: {
      id: 'test',
      getURL: () => testURL,
      getManifest: () => ({ version: '1.7.0' }),
      reload: () => {
        upgrade.reloads++
      },
      onInstalled: stub,
      onStartup: stub,
      onMessage: {
        addListener: (cb: Listener) => {
          receive = cb
        }
      },
      sendMessage: async () => true
    },
    offscreen: { hasDocument: async () => true },
    notifications: {
      create: async ({ title }: { title: string }) => {
        env.notices.push(title)
        if (env.failNote) throw Error('notifications unavailable')
      }
    },
    tabs: {
      onReplaced: {
        addListener: (fn: typeof replaceTab) => {
          replaceTab = fn
        }
      },
      onRemoved: {
        addListener: (fn: typeof removed) => {
          removed = fn
        }
      },
      query: async (q: { active?: boolean }) =>
        q.active
          ? !env.foreground
            ? []
            : [
                {
                  id: env.tab,
                  windowId: 7,
                  status:
                    env.tab === 2
                      ? env.loading
                        ? 'loading'
                        : 'complete'
                      : env.movingList === 'loading'
                        ? 'loading'
                        : 'complete',
                  pendingUrl: env.tab === 1 && env.movingList === 'pending' ? SITE + LIST : undefined,
                  url: SITE + (env.tab === 2 ? CLONE : LIST)
                }
              ]
          : [...(env.filtered || env.staleReader ? [{ id: 4, url: SITE + LIST }] : []), { id: 1, url: SITE + LIST }],
      get: async (id: number) => {
        if (env.holdFinalTab && state.job?.phase === 'CONFIRMING' && id === 2) {
          reached()
          await block
        }
        if ((env.lost && id === 2) || (env.listGone && id === 1)) throw Error('tab closed')
        return {
          id,
          windowId: 7,
          pendingUrl: id === 2 && env.pendingClone ? SITE + CLONE :
            sourceTab(id) && env.movingList === 'pending' ? SITE + LIST + '?page=2' : undefined,
          url: id === env.replacement ? env.replaceUrl : id === 2 ? floating.url : SITE + LIST,
          discarded: id === env.replacement && env.discarded,
          frozen: (sourceTab(id) && env.frozenList) || (id === 2 && env.frozenClone),
          active: id === env.tab,
          status:
            id === env.replacement && env.discarded
              ? 'unloaded'
              : (id === 2 && env.loading) || (sourceTab(id) && env.movingList === 'loading')
                ? 'loading'
                : 'complete'
        }
      },
      create: async (options: { active: boolean; url: string; windowId?: number }) => {
        if (options.url.startsWith('https://github.com/')) {
          assert.equal(options.active, false)
          upgrade.downloads.push(options.url)
          return { id: 9 }
        }
        if (options.active) env.activations++
        actions.push('openList')
        return { id: 8 }
      },
      onUpdated: {
        addListener: (update: Update) => updates.add(update),
        removeListener: (update: Update) => updates.delete(update)
      },
      reload: async (id: number) => {
        actions.push(sourceTab(id) ? 'reloadList' : 'reload')
        if (sourceTab(id)) {
          env.discarded = false
          env.listAge = 0
          env.listKey += 'x'
        }
        if (!sourceTab(id) && !env.keepDocument) {
          env.cloneAge = 0
          env.documentKey = 'page-' + env.writes
        }
        env.loading = env.deferLoad
        for (const update of updates) {
          update(id, { status: 'loading' })
          if (!env.loading) update(id, { status: 'complete' })
        }
        if (env.delayReloadReply) await block
      },
      sendMessage: async (id: number, m: Msg, opts: { documentId?: string }) => {
        actions.push(m.op)
        targets.push([m.op, id, opts.documentId])
        if (m.mini) floating.payloads.push(structuredClone(m.mini))
        if (m.op === 'mini') return floating.show
        if (m.op === 'cancel') {
          unblock()
          return true
        }
        if (m.op === 'scan' && env.missingReaders.includes(id))
          throw Error('Could not establish connection. Receiving end does not exist.')
        if (m.op === 'scan' && env.staleReader && id === 4)
          return { ok: false, kind: '身份', message: '清单证据冲突' }
        if (m.op === 'select' && env.hold) {
          reached()
          await block
        }
        if (m.op === 'scan' && m.diskFor && sourceTab(id)) env.hovers++
        if (m.op === 'select' && env.failSelection)
          return { ok:false, kind:'库存', message:'已掉卡' }
        if (m.op === 'scan' && env.waitForScan) {
          reached()
          await block
        }
        if (m.op === 'scanReady' && env.navigateOnRead) env.movingList = 'pending'
        if (m.op === 'scan' && env.switchDuringStart) env.tab = 3
        if (m.op === 'confirmOnce') {
          env.lockEvents.push('command')
          assert.equal(state.job?.phase, 'CONFIRMING')
          assert.ok(state.job?.attempted)
          if (env.lockedLoss) return {
            ok: false, kind:'库存', message:'已掉卡',
            notClicked: env.lockedLoss === 'none' ? undefined : [
              env.lockedLoss === 'task' ? 'other' : m.taskId,
              env.lockedLoss === 'doc' ? 'other' : m.documentKey
            ]
          }
          if (env.holdSubmit) {
            reached()
            await block
            throw Error('connection closed')
          }
          if (env.offline) throw new Error('connection closed')
        }
        if (m.op === 'listen') {
          env.armed = m.due!
          env.key = m.key!
        }
        if (m.op === 'listen' || m.op === 'unlisten') return true
        const p = structuredClone(clone)
        if (mail.login && (m.op === 'configure' || m.op === 'inspect'))
          return { ok: false, kind: '登录', message: '请登录' }
        if ((m.op === 'configure' || m.op === 'inspect') && env.timeoutFirstRead) {
          env.timeoutFirstRead = false
          env.cloneAge = 26001
          return { ok: false, kind: '加载', message: '读取主机超时' }
        }
        if (env.optOutDisk) p.copy = false
        if (env.otherAccount) p.account = "b".repeat(64)
        if (previous) Object.assign(p.hosts[0], priorRow)
        p.hosts[0].free = env.free
        p.hosts[0].at = p.at = Date.now() + env.pageOffset
        if (env.loading && m.op === 'configure') {
          p.hosts = []
          p.loading = true
        }
        if (env.emptyTable) p.hosts = []
        if (m.op === 'scanReady' && m.summary) {
          p.scanned = p.hosts.length
          p.hosts = []
        }
        if (m.op === 'select' && env.replaceAtSelect) env.documentKey = 'replaced'
        if (id === 2 && env.nativeRefresh && m.op === 'reloadCheck' && 'refresh' in m &&
            (m.refresh === 'due' || (m.refresh === 'expired' && env.cloneAge >= 25000)))
          env.inventoryAt = Date.now()
        const documentKey = sourceTab(id) ? env.listKey : env.documentKey
        const documentAt = Date.now() - (sourceTab(id) ? env.listAge : env.cloneAge)
        if (m.op === 'scan' && sourceTab(id) && env.failRecheck) throw Error('Disconnected during recheck')
        if (m.op === 'scan' && sourceTab(id) && env.listSignal) {
          const event = env.listSignal
          if (event !== 'repeat') env.listSignal = ''
          for (const update of updates) {
            update(id, { status: 'loading' })
            update(id, { status: 'complete' })
          }
          if (event === 'new') env.listKey += '-next'
          if (event === 'other') env.list.account = 'e'.repeat(64)
          if (event === 'disconnect') env.failRecheck = true
        }
        if (id === 8 && env.newListChange)
          return { ok: true, page: { ...list, sources: [source, target], documentKey, documentAt } }
        if (id === 4 && env.filtered)
          return { ok: true, page: { ...list, complete: false, sources: [], documentKey, documentAt } }
        if ((env.rotating && m.op === 'scanReady') || (env.rotateOnRead && m.op === 'scan')) {
          for (const update of updates) update(id, { status: 'loading' })
          env.documentKey = 'another'
        }
        return {
          ok: true,
          page: {
            ...(id === 2 || (id === env.replacement && !sourceTab(id)) ? p : structuredClone(env.list)),
            documentKey,
            documentAt,
            ...(id === 2 && env.inventoryAt
              ? { inventoryAt: env.inventoryAt, ...(m.op === 'reloadCheck' && { refreshed: true }) } : {})
          }
        }
      }
    }
  }
  const restart = (script = code) => {
    const timeOrigin = mail.now()
    return runInNewContext(script, {
      chrome,
      structuredClone,
      crypto,
      URL,
      AbortController,
      TextDecoder,
      SyntaxError,
      performance: { timeOrigin, now: () => mail.now() - timeOrigin },
      fetch: (url: string, options: RequestInit) => {
        mail.times.push(mail.now())
        mail.requests.push({ url, options, phase: state.job?.phase, job: state.job?.id })
        return mail.respond(options)
      },
      Date,
      clearTimeout,
      console,
      setTimeout: (fn: () => void, delay: number) => setTimeout(fn, delay).unref()
    })
  }
  restart(initial)
  function send(
    op: string,
    input?: unknown,
    tab?: number,
    job = state.job?.id,
    turn = state.job?.checks,
    revision = state.revision,
    key = env.key
  ) {
    return new Promise<Result>((resolve) => {
      const m: Msg = {
        op,
        input,
        item: op === 'catalog' ? input : undefined,
        ...(op === 'autoScan' && env.summary && { summary: true }),
        job,
        turn,
        key,
        revision,
        due: typeof input === 'number' ? input : undefined,
        channel: tab ? 'watch-stock' : 'watch-panel'
      }
      if (
        !receive(
          m,
          {
            frameId: 0,
            tab: tab ? { id: tab, url: env.currentPage } : undefined,
            url: tab ? env.sourceDocument : testURL,
            id: 'test',
            documentId: tab ? env.documentId : undefined
          },
          resolve
        )
      )
        resolve({})
    })
  }
  function request() {
    const authorization = {
      issued: Date.now(),
      platformAllowed: true,
      acceptPlatformRate: true,
      scope: previous ? scope(list.account, source.id, plan, true).replace('允许后台创建，按官网实际计费，不核价','开机时平台价') : scope(list.account, source.id, plan, true)
    }
    return {
      tab: 2,
      documentKey: state.bind?.page.documentKey ?? env.documentKey,
      mode: 'once',
      plan,
      permission: true,
      sourceId: source.id,
      authorization
    }
  }
  const nonPaid = (mode: string) => {
    const { tab, documentKey, plan, sourceId } = request()
    return { tab, documentKey, mode, plan, sourceId, permission: mode === 'watch' }
  }
  const start = () => send('start', request())
  const paid = () => actions.filter((a) => a === 'confirmOnce').length
  return {
    send,
    env,
    mail,
    mailbox,
    upgrade,
    update(op: string, fields: Record<string, unknown> = {}, sender: Partial<Sender> = {}) {
      return new Promise<Result>((resolve) => {
        if (
          !receive(
            { op, channel: 'watch-update', revision: state.revision, ...fields },
            { frameId: 0, id: 'test', url: testURL, ...sender },
            resolve
          )
        )
          resolve({})
      })
    },
    floating,
    mini(op: string, layout?: unknown, fields: Partial<Sender & {windowId:number}> = {}, job = state.job?.id) {
      return new Promise<Result>(resolve => {
        if (!receive(
          {channel: 'watch-mini', job, op, layout},
          {id:'test',frameId:0, tab:{id:2, active:true,windowId:7,url:fields.url ?? floating.url}, url:floating.url, ...fields} as Sender,
          resolve
        )) resolve({})
      })
    },
    reportOrder(kind: string, override: Partial<Sender> = {}, job = state.job?.id) {
      return new Promise<unknown>((resolve) => {
        if (!receive(
          { channel: 'watch-stock', op: 'orderNotice', job, kind },
          { frameId: 0, id: 'test', url: SITE + CLONE + '?id=' + source.id,
            tab: { id: 2, url: override.url ?? SITE + CLONE + '?id=' + source.id }, documentLifecycle: 'active', ...override },
          resolve
        )) resolve(undefined)
      })
    },
    configure(op: string, fields: Record<string, unknown> = {}, sender: Partial<Sender> = {}) {
      return new Promise<Result>((resolve) => {
        if (
          !receive(
            { channel: 'watch-email', op, stamp: mailbox.email?.stamp, ...fields },
            { frameId: 0, id: 'test', url: testURL, ...sender },
            resolve
          )
        )
          resolve({})
      })
    },
    restart,
    actions,
    alarms,
    fireAlarm: (name: string) => onAlarm({ name }),
    request,
    nonPaid,
    start,
    paid,
    selecting,
    unblock,
    targets,
    updates,
    closeTab: (id: number) => removed(id),
    replace: (from: number, to: number) => {
      env.replacement = to
      replaceTab(to, from)
    },
    loaded(fields: Partial<Sender> = {}) {
      let accepted = false
      receive(
        { op: 'loaded', channel: 'watch-stock' },
        {
          id: 'test',
          tab: { id: 2, url: fields.url ?? SITE + CLONE },
          frameId: 0,
          url: SITE + CLONE,
          documentId: 'new',
          documentLifecycle: 'active',
          ...fields
        },
        () => {
          accepted = true
        }
      )
      return accepted
    },
    complete() {
      env.loading = false
      for (const update of updates) update(2, { status: 'complete' })
    },
    get state() {
      return state
    }
  }
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
test('新文档可在整页完成前恢复筛选，必须等加载结束并重读，再向同一文档提交', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const w = worker()
  w.env.documentId = 'old'
  w.env.deferLoad = true
  await w.start()
  t.mock.timers.tick(1000)
  const pending = w.send('due', w.env.armed, 2)
  await flush()
  assert.equal(w.actions.at(-1), 'reload')
  for (const invalid of [
    { documentId: 'old' },
    { documentId: undefined },
    { tab: { id: 7 } },
    { url: SITE + CLONE + '?x=1' },
    { frameId: 8 },
    { id: 'other' },
    { documentLifecycle: 'prerender' }
  ])
    assert.equal(w.loaded(invalid), false)
  await flush()
  assert.equal(w.actions.at(-1), 'reload')
  w.env.free = 2
  assert.equal(w.loaded(), true)
  await flush()
  assert.deepEqual(w.targets.at(-1), ['configure', 2, 'new'])
  assert.equal(w.paid(), 0)
  assert.equal(w.updates.size, 1)
  w.complete()
  await pending
  assert.equal(w.updates.size, 0)
  assert.equal(w.paid(), 1)
  assert.deepEqual(
    w.targets.filter((x) => x[2] === 'new').map((x) => x[0]),
    ['configure', 'inspect', 'select', 'confirmOnce']
  )
  assert.deepEqual(
    w.targets.filter((x) => x[2] === 'old'),
    [['reloadCheck', 2, 'old']]
  )
  assert.ok(w.targets.every(([, tab, doc]) => !doc || tab === 2))
  assert.equal(w.loaded(), false)
})
test('完整加载前出现的库存已经消失，拒绝使用提前返回的旧行', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const w = worker()
  w.env.documentId = 'old'
  w.env.deferLoad = true
  await w.start()
  t.mock.timers.tick(1000)
  const pending = w.send('due', w.env.armed, 2)
  await flush()
  w.env.free = 2
  assert.equal(w.loaded(), true)
  await flush()
  w.env.free = 0
  w.complete()
  t.mock.timers.tick(250)
  await pending
  assert.equal(w.state.job?.phase, 'MONITORING')
  assert.equal(w.state.job?.checks, 2)
  assert.ok(!w.actions.includes('select'))
  assert.equal(w.paid(), 0)
})
test('提前恢复筛选后收到停止，立即结束等待，不再复读或创建', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const w = worker()
  w.env.documentId = 'old'
  w.env.deferLoad = true
  await w.start()
  t.mock.timers.tick(1000)
  const attempt = w.send('due', w.env.armed, 2)
  await flush()
  w.env.free = 2
  assert.equal(w.loaded(), true)
  await flush()
  assert.equal(w.actions.at(-1), 'configure')
  const stopped = w.send('stop')
  t.mock.timers.tick(250)
  await Promise.all([attempt, stopped])
  w.complete()
  await flush()
  assert.equal(w.state.job?.phase, 'STOPPED')
  assert.equal(w.updates.size, 0)
  assert.ok(!w.actions.includes('inspect'))
  assert.equal(w.paid(), 0)
})
test('无文档标识时回到整页完成事件，加载超时清理监听、只退避不付费', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  for (const timeout of [false, true]) {
    const w = worker()
    w.env.deferLoad = true
    await w.start()
    t.mock.timers.tick(1000)
    const attempt = w.send('due', w.env.armed, 2)
    await flush()
    assert.equal(w.loaded(), false)
    assert.equal(w.actions.at(-1), 'reload')
    if (timeout) t.mock.timers.tick(15000)
    else w.complete()
    await attempt
    assert.equal(w.state.job?.phase, timeout ? 'BACKOFF' : 'MONITORING')
    assert.equal(w.updates.size, 0)
    assert.ok(w.targets.every(([, , doc]) => !doc))
    assert.equal(w.paid(), 0)
    await w.send('stop')
  }
})

test('已释放实例由本人确认成功，不猜 ID，不重发，不要求列表仍有这台实例', async () => {
  const w = worker()
  w.env.free = 2
  await w.start()
  const j = w.state.job!
  const revision = w.state.revision
  assert.equal((await w.send('review', '已核实抢到', undefined, 'other')).ok, false)
  assert.equal((await w.send('review', '已核实抢到', undefined, j.id, undefined, revision - 1)).ok, false)
  assert.equal(w.state.job?.phase, 'VERIFYING')
  assert.equal((await w.send('review', '已核实抢到')).ok, true)
  w.restart()
  await w.send('changed', null, 2)
  assert.equal(w.state.job?.phase, 'RECORDED')
  assert.equal(w.state.job?.result?.id, undefined)
  assert.equal(w.state.job?.attempted, j.attempted)
  assert.equal((await w.send('review', '已核实抢到')).ok, false)
  assert.equal(w.paid(), 1)
})
test('核对期间可配置下一次任务，但未确认前新授权不能覆盖交易', async () => {
  const w = worker()
  w.env.free = 2
  await w.start()
  const j = structuredClone(w.state.job!)
  assert.equal((await w.send('settings', { minutes: 7, failures: 2, interval: 0.5 })).ok, true)
  assert.equal((await w.send('presets', [{ name: '下次', plan }])).ok, true)
  assert.equal((await w.start()).ok, false)
  assert.deepEqual(w.state.job, j)
  await w.send('review', '已核实抢到')
  await w.send('autoScan')
  w.env.free = 0
  assert.equal((await w.start()).ok, true)
  assert.notEqual(w.state.job?.id, j.id)
  assert.equal(w.paid(), 1)
})
test('待核对期间可运行模拟或提醒，重启及停止后仍保留上次待核对订单', async () => {
  for (const mode of ['simulate', 'watch']) {
    const w = worker()
    w.env.free = 2
    await w.start()
    const old = structuredClone(w.state.job!)
    await w.send('autoScan')
    const r = w.nonPaid(mode)
    assert.equal((await w.send('start', r)).ok, true)
    assert.equal(w.state.job?.phase, 'READY')
    assert.deepEqual(w.state.pendingOrder, old)
    w.restart()
    assert.equal((await w.start()).ok, false)
    assert.equal((await w.send('forget')).ok, false)
    assert.equal((await w.send('stop')).ok, true)
    assert.deepEqual(w.state.pendingOrder, old)
    assert.equal((await w.send('autoScan')).ok, true)
    w.env.free = 0
    assert.equal((await w.send('start', r)).ok, true)
    if (mode === 'watch') await w.send('stop')
    assert.deepEqual(w.state.pendingOrder, old)
    assert.equal((await w.send('review', '已核实抢到', undefined, old.id)).ok, true)
    assert.equal(w.state.job?.id, old.id)
    assert.equal(w.state.job?.phase, 'RECORDED')
    assert.equal(w.state.pendingOrder, undefined)
    assert.equal(w.paid(), 1)
  }
})
test('生产后台拒绝未授权、错误来源及重复的启动意图，第一次提交前已锁定', async () => {
  const w = worker()
  await w.send('autoScan')
  assert.deepEqual(w.state.catalogs?.[0].choices, plan.models)
  assert.deepEqual(w.actions, ['scanReady'])
  const r = w.request()
  for (const bad of [
    null,
    { ...r, authorization: undefined },
    {
      ...r,
      authorization: { ...r.authorization, scope: r.authorization.scope.replace(CREATE_PROMPT, '只点击创建') }
    },
    { ...r, authorization: { ...r.authorization, platformAllowed: false } },
    { ...r, plan: { ...plan, count: 1 } },
    { ...r, sourceId: target.id }
  ]) {
    assert.equal((await w.send('start', bad)).ok, false)
  }
  w.env.free = 2
  const before = w.state.revision
  const results = await Promise.all([w.start(), w.start()])
  assert.deepEqual(
    results.map((x) => x.ok),
    [true, false]
  )
  assert.equal(w.paid(), 1)
  assert.equal(w.state.job?.phase, 'VERIFYING')
  assert.equal(w.alarms.size, 0)
  for (const op of ['start', 'stop', 'pause', 'forget', 'resume'])
    assert.equal((await w.send(op, r)).ok, false)
  assert.equal((await w.send('start', r, undefined, undefined, undefined, before)).ok, false)
  assert.equal(w.paid(), 1)
})

test('网页时间领先 1 毫秒，首次无卡只检查一轮时正常结束，持续等待时继续监听', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  for (const wait of [false, true]) {
    const w = worker()
    w.env.pageOffset = 1
    const r = w.request()
    r.permission = wait
    r.authorization.scope = scope(list.account, source.id, plan, wait)
    assert.ok((await w.send('start', r)).ok)
    const j = w.state.job!
    assert.equal(j.phase, wait ? 'MONITORING' : 'READY', j.reason)
    assert.equal(j.errors, 0)
    assert.equal(j.checks, 1)
    assert.equal(w.paid(), 0)
    if (wait) {
      w.env.free = 2
      await w.send('changed', null, 2)
      assert.equal(w.state.job?.phase, 'VERIFYING')
      assert.equal(w.state.job?.picked?.at, Date.now())
      assert.equal(w.paid(), 1)
    }
  }
})
test('持续抢一台时多轮缺货继续刷新，首次有货才提交，结束后忽略到期消息', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const w = worker()
  assert.ok((await w.start()).ok)
  for (let round = 1; round <= 4; round++) {
    const j = w.state.job!
    assert.equal(j.phase, 'MONITORING')
    assert.equal(j.checks, round)
    assert.match(j.reason, /暂无足够的空闲卡。继续等卡/)
    assert.equal(w.state.logs.filter((x) => x.message.includes('继续等卡')).length, 1)
    assert.equal(j.errors, 0)
    assert.equal(w.paid(), 0)
    assert.equal(w.env.armed, Date.now() + 1000)
    if (round === 4) w.env.free = 2
    t.mock.timers.tick(1000)
    await w.send('due', w.env.armed, 2)
  }
  assert.equal(w.state.job?.phase, 'VERIFYING')
  await w.send('due', w.env.armed, 2)
  // 第四次到期时页面已出现候选，直接复核这台，不能刷掉。
  assert.equal(w.actions.filter((x) => x === 'reload').length, 3)
  assert.equal(w.paid(), 1)
})
test('页面到期信号提前 1 毫秒或丢失时按原期限补查，两个来源不能双刷', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const w = worker()
  await w.start()
  const due = w.env.armed
  t.mock.timers.tick(999)
  await w.send('due', due, 2)
  assert.equal(w.state.job?.checks, 1)
  t.mock.timers.tick(251)
  await w.send('autoScan')
  assert.equal(w.state.job?.checks, 2)
  await w.send('due', due, 2)
  assert.equal(w.actions.filter((a) => a === 'reload').length, 1)
  t.mock.timers.tick(1250)
  await w.send('autoScan')
  assert.equal(w.state.job?.checks, 3)
  assert.equal(w.paid(), 0)
  await w.send('pause')
  t.mock.timers.tick(60000)
  await w.send('autoScan')
  assert.equal(w.state.job?.phase, 'PAUSED')
  assert.equal(w.actions.filter((a) => a === 'reload').length, 2)
})
test('暂时加载异常按退避时间重试，恢复后首次有卡仅发送一次提交', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const w = worker()
  await w.start()
  w.env.pageOffset = -26000
  await w.send('changed', null, 2)
  assert.equal(w.state.job?.phase, 'BACKOFF')
  w.env.pageOffset = 0
  w.env.free = 2
  t.mock.timers.tick(1999)
  await w.send('autoScan')
  assert.equal(w.paid(), 0)
  t.mock.timers.tick(1)
  await w.send('autoScan')
  assert.equal(w.paid(), 1)
  t.mock.timers.tick(30000)
  await w.send('changed', null, 2)
  assert.equal(w.paid(), 1)
})
test('仅当前任务的当前轮次和目标标签可唤醒，不改动刷新截止时间', async () => {
  const w = worker()
  assert.ok((await w.start()).ok)
  const { env, send, actions } = w
  assert.equal(actions.at(-1), 'listen')
  const deadline = w.alarms.get('watch-next')
  assert.equal(env.armed, w.state.job?.next)
  assert.equal(env.armed - w.state.job!.last, 1000)
  assert.ok(deadline && deadline.scheduledTime > env.armed)
  const n = actions.length
  env.tab = 1
  await send('autoScan')
  env.tab = 2
  assert.equal(w.state.bind, undefined)
  assert.equal(w.state.job?.tab, 2)
  await send('due', env.armed - 10000, 2)
  await send('changed', null, 3)
  await send('changed', null, 2, 'earlier')
  await send('changed', null, 2, w.state.job?.id, 0)
  assert.equal(actions.length, n)
  env.free = 1
  await Promise.all([send('changed', null, 2), send('changed', null, 2)])
  assert.equal(w.state.job?.checks, 2)
  assert.equal(w.alarms.get('watch-next'), deadline)
  env.free = 2
  await Promise.all([send('changed', null, 2), send('changed', null, 2)])
  assert.ok(!actions.includes('reload'))
  assert.equal(w.paid(), 1)
})
test('确认期间进程中断、网页断线或锁写入失败均不重放', async () => {
  for (const fault of ['offline', 'failWrite', 'crash'] as const) {
    const w = worker()
    w.env.free = 2
    if (fault !== 'crash') w.env[fault] = true
    await w.start()
    if (fault === 'crash') w.state.job!.phase = 'CONFIRMING'
    w.restart()
    await w.send('changed', null, 2)
    if (fault === 'failWrite') {
      assert.equal(w.paid(), 0)
      assert.equal(w.state.job?.phase, 'PAUSED')
      assert.equal(w.state.job?.attempted, undefined)
      assert.match(w.state.job!.reason, /未发送创建/)
      continue
    }
    assert.equal(w.state.job?.phase, 'VERIFYING')
    for (const op of ['start', 'stop', 'forget', 'resume'])
      assert.equal((await w.send(op, w.request())).ok, false)
    assert.equal(w.paid(), 1)
  }
})
test('恢复后仅允许同账号新标签核对唯一 ID，多个同规格新增记录不能确认成功或失败', async () => {
  const w = worker()
  w.env.free = 2
  await w.start()
  w.restart()
  w.env.tab = 7
  w.env.list.account = 'b'.repeat(64)
  assert.equal((await w.send('scan')).ok, false)
  w.env.list.account = list.account
  w.env.list.sources.push(target, { ...target, id: 'anotherttt-87654321' })
  await w.send('autoScan')
  assert.equal((await w.send('review', target.id)).ok, false)
  assert.equal((await w.send('review', '确认失败')).ok, false)
  w.env.list.sources.pop()
  await w.send('autoScan')
  assert.equal((await w.send('review', target.id, undefined, 'other')).ok, false)
  assert.equal((await w.send('review', target.id)).ok, true)
  assert.equal(w.state.job?.result?.id, target.id)
  assert.equal(w.state.job?.phase, 'RECORDED')
  await w.send('changed', null, 2)
  assert.equal(w.paid(), 1)
})
test('确认失败要求本任务读取及新列表复查，同毫秒操作不混用旧快照或授权', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const w = worker()
  w.env.free = 2
  const r = w.request(),
    revision = w.state.revision
  await w.start()
  assert.equal((await w.send('review', '确认失败')).ok, false)
  w.env.tab = 1
  await w.send('scan')
  assert.equal(w.state.bind?.reviewFor, w.state.job?.id)
  assert.equal(w.state.bind?.at, w.state.job?.attempted)
  w.env.list.sources.push(target)
  assert.equal((await w.send('review', '确认失败')).ok, false)
  assert.equal(w.state.job?.phase, 'VERIFYING')
  w.env.list.sources.pop()
  assert.equal((await w.send('review', '确认失败')).ok, true)
  assert.equal(w.state.job?.phase, 'REJECTED')
  assert.equal(w.actions.filter((x) => x === 'openList').length, 1)
  assert.equal((await w.send('start', r, undefined, undefined, undefined, revision)).ok, false)
  assert.equal(w.paid(), 1)
})
test('选机中可立即暂停，过期的停止消息不能中断其他任务', async () => {
  const w = worker()
  w.env.hold = true
  w.env.free = 2
  const start = w.start()
  await w.selecting
  await Promise.all([start, w.send('pause')])
  assert.equal(w.state.job?.phase, 'PAUSED')
  assert.equal(w.paid(), 0)
  assert.equal((await w.send('stop', null, undefined, 'other')).ok, false)
  await w.send('stop')
  assert.equal(w.state.job?.phase, 'STOPPED')
  await w.send('changed', null, 2)
  assert.equal(w.paid(), 0)
})
test('空闲回收重新监听，浏览器重启暂停，失效的页面回复不能提交', async () => {
  const w = worker()
  await w.start()
  w.restart()
  await w.send('autoScan')
  assert.equal(w.state.job?.phase, 'MONITORING')
  assert.ok(w.actions.filter((x) => x === 'listen').length >= 2)
  w.env.session = false
  w.restart()
  await w.send('changed', null, 2)
  assert.equal(w.state.job?.phase, 'PAUSED')
  w.env.free = NaN
  await w.send('resume')
  assert.equal(w.state.job?.phase, 'PAUSED')
  assert.match(w.state.job!.reason, /回复格式/)
  assert.equal(w.paid(), 0)
})
test('默认运行设置与预设由后台校验后写入，拒绝过期覆盖', async () => {
  const w = worker()
  const settings = { interval: 0.5, failures: 3, minutes: 12 }
  await w.send('settings', settings)
  await w.send('presets', [{ plan, name: '训练' }])
  assert.deepEqual(w.state.settings, settings)
  const result = await w.send('presets', [], undefined, undefined, undefined, 1)
  assert.equal(result.ok, false)
  assert.deepEqual(w.state.presets, [{ plan, name: '训练' }])
  await w.send('settings', null)
  assert.equal(w.state.settings, undefined)
})

test('提交回执连续写入失败，持久化锁与唤醒保留，存储恢复后仍不能重发', async () => {
  const w = worker()
  w.env.free = 2
  w.env.failVerify = true
  assert.equal((await w.start()).ok, false)
  assert.equal(w.state.job?.phase, 'CONFIRMING')
  assert.equal(w.paid(), 1)
  assert.ok(w.alarms.has('watch-next'))
  assert.equal((await w.send('forget')).ok, false)
  w.env.failVerify = false
  await w.send('autoScan')
  assert.equal(w.state.job?.phase, 'VERIFYING')
  assert.equal(w.alarms.size, 0)
  assert.equal((await w.start()).ok, false)
  assert.equal(w.paid(), 1)
})
test('会话读取失败时不能自动接管浏览器重启前的任务', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const w = worker()
  await w.start()
  w.env.session = false
  w.env.failSession = true
  w.env.free = 2
  t.mock.timers.tick(1000)
  w.restart()
  await w.send('due', w.env.armed, 2)
  assert.equal(w.paid(), 0)
  w.env.failSession = false
  await w.send('autoScan')
  assert.equal(w.state.job?.phase, 'PAUSED')
  assert.equal(w.paid(), 0)
})
test('同任务同轮次重新挂载后，旧监听器不能触发选机', async () => {
  const w = worker()
  await w.start()
  const old = w.env.key
  await w.send('loaded', undefined, 2)
  assert.notEqual(w.env.key, old)
  w.env.free = 2
  await w.send('changed', undefined, 2, undefined, undefined, undefined, old)
  assert.equal(w.state.job?.checks, 1)
  assert.equal(w.paid(), 0)
  await w.send('changed', undefined, 2)
  assert.equal(w.paid(), 1)
})
test('刷新等待时停止立即移除监听，迟到的新文档不能继续', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const w = worker()
  w.env.deferLoad = true
  await w.start()
  t.mock.timers.tick(1000)
  const next = w.send('due', w.env.armed, 2)
  await flush()
  assert.equal(w.updates.size, 1)
  await Promise.all([next, w.send('stop')])
  assert.equal(w.updates.size, 0)
  w.complete()
  assert.equal(w.state.job?.phase, 'STOPPED')
  assert.equal(w.alarms.size, 0)
  assert.equal(w.paid(), 0)
})
test('在后台等卡、切标签或最小化不改目标。关闭或冻结原选机页才阻断', async () => {
  for (const mode of ['once','simulate'] as const) {
    for (const change of ['lost','frozenClone','foreground','minimized','tab'] as const) {
      const w = worker()
      await w.send('start', mode === 'once' ? w.request() : { ...w.nonPaid(mode), permission: true })
      w.env.free = 2
      if (change === 'tab') w.env.tab = 1
      else w.env[change] = change !== 'foreground'
      await w.send('changed', undefined, 2)
      const blocked = change === 'lost' || change === 'frozenClone'
      assert.equal(w.state.job?.phase, blocked ? 'PAUSED' : mode === 'once' ? 'VERIFYING' : 'READY', change)
      assert.equal(w.state.job?.tab, 2)
      assert.equal(w.paid(), Number(!blocked && mode === 'once'))
      assert.equal(w.env.windows + w.env.activations, 0)
    }
  }
})
test('连续 3600 轮模拟时间每轮只持久化一次，监听与日志有界，结束不重复下单', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const w = worker()
  await w.start()
  const writes = w.env.writes
  for (let n = 0; n < 3600; n++) {
    t.mock.timers.tick(1000)
    await w.send('due', w.env.armed, 2)
  }
  assert.equal(w.state.job?.checks, 3601)
  assert.equal(w.env.writes - writes, 3600)
  assert.equal(w.actions.filter((a) => a === 'reload').length, 3600)
  assert.equal(w.updates.size, 0)
  assert.equal(w.alarms.size, 2)
  assert.ok(w.state.logs.length < 10)
  w.env.free = 2
  await Promise.all([w.send('changed', null, 2), w.send('changed', null, 2)])
  assert.equal(w.state.job?.phase, 'VERIFYING')
  assert.equal(w.alarms.size, 0)
  assert.equal(w.paid(), 1)
})

test('手动刷新后只向新文档应用一次条件，等待完整加载再读，不追加重载', async () => {
  const w = worker()
  await w.start()
  w.env.documentId = 'manual'
  const n = w.targets.length
  await Promise.all([w.send('loaded', null, 2), w.send('loaded', null, 2)])
  assert.equal(w.state.job?.checks, 2)
  assert.equal(w.state.job?.phase, 'MONITORING')
  assert.deepEqual(
    w.targets.slice(n).filter((x) => x[2]),
    [['configure', 2, 'manual']]
  )
  assert.ok(!w.actions.includes('reload'))
  assert.equal(w.paid(), 0)
})
test('关闭来源或无关标签不打扰任务，关闭选机页才暂停', async () => {
  const w = worker()
  await w.start()
  for (const tab of [3,1]) {
    w.closeTab(tab)
    await flush()
    assert.equal(w.state.job?.phase,'MONITORING')
  }
  w.closeTab(2)
  await flush()
  assert.equal(w.state.job?.phase,'PAUSED')
  assert.match(w.state.job!.reason,/关闭/)
  assert.equal(w.alarms.size,0)
  assert.equal((await w.send('resume')).ok,false)
  assert.equal(w.paid(),0)
})
test('自动读取失败不保留旧绑定，无变化的完整列表不反复写入', async () => {
  const w = worker()
  w.env.tab = 1
  await w.send('autoScan')
  const n = w.env.writes
  await w.send('autoScan')
  assert.equal(w.env.writes, n)
  w.env.tab = 2
  w.env.free = NaN
  await w.send('autoScan')
  assert.equal(w.state.bind, undefined)
})

test('持久化订单损坏时拒绝覆盖、清除和再次授权，原记录不变', async () => {
  const w = worker()
  w.env.free = 2
  await w.start()
  const r = w.request()
  delete w.state.job!.picked
  const original = structuredClone(w.state)
  for (const cmd of ['forget', 'start', 'stop', 'clear']) assert.equal((await w.send(cmd, r)).ok, false)
  assert.deepEqual(w.state, original)
  assert.equal(w.paid(), 1)
})

test('模拟与提醒命中后可直接开始下一轮，旧的启动消息不能重新执行', async () => {
  for (const mode of ['simulate', 'watch']) {
    const w = worker()
    w.env.free = 2
    const input = w.nonPaid(mode)
    const revision = w.state.revision
    assert.ok((await w.send('start', input)).ok)
    assert.equal(w.state.job?.phase, 'READY')
    const id = w.state.job?.id
    assert.ok(!(await w.send('start', input, undefined, id, undefined, revision)).ok)
    await w.send('autoScan')
    assert.ok((await w.send('start', { ...input, documentKey: w.state.bind!.page.documentKey })).ok)
    assert.notEqual(w.state.job?.id, id)
    assert.equal(w.paid(), 0)
  }
})

test('清空日志、型号缓存和自动同步不作废任务或设置，真实的并发编辑仍拒绝', async () => {
  const w = worker()
  const initial = w.state.revision
  await w.send('clear')
  await w.send('autoScan')
  assert.ok((await w.send('settings', { ...plan }, undefined, undefined, undefined, initial)).ok)
  assert.ok(!(await w.send('settings', null, undefined, undefined, undefined, initial)).ok)
  const revision = w.state.revision
  const req = w.request()
  await w.send('clear')
  assert.ok((await w.send('start', req, undefined, undefined, undefined, revision)).ok)
  await w.send('pause')
  const paused = w.state.revision
  await w.send('clear')
  assert.ok((await w.send('resume', undefined, undefined, w.state.job?.id, undefined, paused)).ok)
  await w.send('stop')
})

test('同地址换文档时旧读页不能绑定或启动，重新读取后才能继续', async () => {
  const w = worker()
  w.env.free = 2
  w.env.documentKey = 'replacement'
  assert.equal((await w.start()).ok, false)
  assert.ok(!w.actions.includes('select'))
  await w.send('autoScan')
  assert.equal(w.state.bind?.page.documentKey, 'replacement')
  w.env.rotating = true
  await w.send('autoScan')
  assert.equal(w.state.bind, undefined)
  assert.equal(w.updates.size, 0)
  assert.equal(w.paid(), 0)
})

test('暂停期间关闭选机页会禁用继续并保留停止入口', async () => {
  const w = worker()
  await w.start()
  await w.send('pause')
  w.closeTab(2)
  await flush()
  assert.equal(w.state.job?.tab, -1)
  assert.equal((await w.send('resume')).ok, false)
  assert.ok((await w.send('stop')).ok)
  assert.equal(w.paid(), 0)
})

test('自动读页遇到表头和空表体先返回型号，补读到真实行后停止，不重载或重复写空表', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const w = worker()
  w.env.emptyTable = true
  assert.equal((await w.send('autoScan')).retry, true)
  const writes = w.env.writes
  assert.equal(w.state.bind?.page.kind === 'clone' && w.state.bind.page.choices.length, plan.models.length)
  t.mock.timers.tick(5000)
  assert.equal((await w.send('autoScan')).retry, true)
  assert.equal(w.env.writes, writes)
  w.env.emptyTable = false
  assert.equal((await w.send('autoScan')).retry, false)
  assert.equal(w.state.bind?.page.kind === 'clone' && w.state.bind.page.hosts.length, 1)
  assert.deepEqual(w.actions, ['scanReady', 'scanReady', 'scanReady'])
})

test('主机表晚于文档出现时，手动刷新补读明细，自动预览仍只读行数', async () => {
  for (const manual of [true, false]) {
    const w = worker()
    delete w.state.bind
    w.env.summary = true
    w.env.emptyTable = true
    const first = await w.send(manual ? 'scan' : 'autoScan')
    assert.equal(first.retry, true)
    assert.equal(w.state.logs.length, 0)
    w.env.emptyTable = false
    assert.equal((await w.send('autoScan')).retry, false)
    const page = (w.state.bind as State['bind'])?.page
    assert.ok(page?.kind === 'clone')
    assert.equal(page.hosts.length, manual ? 1 : 0)
    assert.equal(page.scanned, manual ? undefined : 1)
    assert.deepEqual(w.state.logs.map(l => l.message), manual ? ['已读取 1 行主机'] : [])
    assert.equal(w.actions.filter(a => a === 'reload').length, Number(manual))
  }
})

test('点击开始后切走仍按原绑定核实，点击前已换页则拒绝', async () => {
  const w = worker()
  w.env.free = 2
  w.env.switchDuringStart = true
  assert.ok((await w.start()).ok)
  assert.equal(w.state.job?.tab, 2)
  assert.equal(w.env.tab, 3)
  assert.equal(w.paid(), 1)
  assert.equal(w.env.activations, 0)
  const other = worker()
  other.env.tab = 1
  assert.equal((await other.start()).ok, false)
  assert.equal(other.state.job, undefined)
  assert.equal(other.paid(), 0)
})

test('上一轮的迟到停止请求不取消新一轮的首次读页', async () => {
  const w = worker()
  w.env.free = 2
  const r = w.nonPaid('simulate')
  await w.send('start', r)
  const old = w.state.job!.id
  await w.send('autoScan')
  w.env.waitForScan = true
  const next = w.send('start', r)
  await w.selecting
  const stale = w.send('stop', null, undefined, old)
  w.unblock()
  assert.equal((await next).ok, true)
  assert.equal((await stale).ok, false)
  assert.notEqual(w.state.job!.id, old)
  assert.equal(w.state.job!.phase, 'READY')
  assert.ok(!w.actions.includes('cancel'))
  assert.equal(w.paid(), 0)
})
test('订单核对清单同址换文档时需重读，结果未明不解除锁', async () => {
  const w = worker()
  w.env.free = 2
  await w.start()
  w.env.tab = 1
  w.env.list.sources.push(target)
  await w.send('autoScan')
  w.env.listKey = 'new-list'
  assert.equal((await w.send('review', target.id)).ok, false)
  assert.equal(w.state.job?.phase, 'VERIFYING')
  assert.equal((await w.start()).ok, false)
  await w.send('autoScan')
  assert.equal((await w.send('review', target.id)).ok, true)
  assert.equal(w.paid(), 1)
})

test('任务页上报型号不重复写入，无关标签的真实型号仍可缓存', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const w = worker()
  await w.send('autoScan')
  await w.start()
  const before = w.env.writes
  const item = { account: list.account, region: '其他区', choices: ['TEST Series'], at: Date.now() }
  const reads = w.env.reads
  await w.send('catalog', item, 2)
  assert.equal(w.env.reads, reads)
  assert.equal(w.env.writes, before)
  await w.send('catalog', item, 5)
  assert.equal(w.env.writes, before + 1)
  assert.equal(w.state.catalogs?.[0].region, '其他区')
  assert.equal(w.state.job?.phase, 'MONITORING')
  await w.send('stop')
})

test('原清单有无关增删，仍可复读同账号完整列表确认唯一同机同规格新 ID', async () => {
  const w = worker()
  const other = { ...source, id: 'otherthing-00000001', machine: 'T7机' }
  w.env.list.sources.push(other)
  w.env.free = 2
  await w.start()
  w.env.tab = 1
  w.env.list.sources = [source, target, { ...other, id: 'otherthing-00000002' }]
  await w.send('scan')
  assert.equal((await w.send('review', other.id)).ok, false)
  assert.equal((await w.send('review', '确认失败')).ok, false)
  assert.equal((await w.send('review', target.id)).ok, true)
  assert.equal(w.state.job?.result?.id, target.id)
  assert.equal(w.paid(), 1)
})

test('明确拒绝只允许稳定的无关增删，清单仍变化、来源消失或目标机有新增时保持锁定', async () => {
  const w = worker()
  const other = { ...source, id: 'otherthing-00000001', machine: 'T7机' }
  w.env.list.sources.push(other)
  w.env.free = 2
  await w.start()
  w.env.tab = 1
  for (const sources of [[], [source, { ...target, count: 1 }], [source, target]]) {
    w.env.list.sources = sources
    await w.send('scan')
    assert.equal((await w.send('review', '确认失败')).ok, false)
    assert.equal(w.state.job?.phase, 'VERIFYING')
  }
  w.env.list.sources = [source]
  await w.send('scan')
  w.env.list.sources.push({ ...other, id: 'otherthing-00000002' })
  assert.equal((await w.send('review', '确认失败')).ok, false)
  assert.equal(w.state.job?.phase, 'VERIFYING')
  await w.send('scan')
  assert.equal((await w.send('review', '确认失败')).ok, true)
  assert.equal(w.state.job?.phase, 'REJECTED')
  assert.equal(w.paid(), 1)
})

test('提醒或徽标、清理闹钟和警告日志失败不改写已落盘结果', async () => {
  for (const mode of ['watch', 'once']) {
    for (const problem of ['failClear', 'failLog', 'failBadge'] as const) {
      const w = worker()
      w.env[problem] = true
      w.env.failNote = true
      w.env.free = 2
      const status = await w.send('start', mode === 'once' ? w.request() : w.nonPaid(mode))
      assert.ok(status.ok, mode + '/' + problem + ' ' + status.message)
      assert.equal(w.state.job?.phase, mode === 'watch' ? 'READY' : 'VERIFYING')
      assert.match(w.state.job!.reason, mode === 'watch' ? /库存匹配/ : /已点击/)
      assert.equal(w.state.job?.lastError, '')
      assert.equal(w.paid(), mode === 'watch' ? 0 : 1)
      if (problem !== 'failLog') assert.ok(w.state.logs.some((x) => x.message.includes('桌面通知')))
    }
  }
})

test('单轮无匹配的核心落盘失败时不滞留在监控中，禁止虚报完成', async () => {
  const w = worker()
  w.env.failFinalOnce = true
  await w.send('start', w.nonPaid('simulate'))
  assert.equal(w.state.job?.phase, 'PAUSED')
  assert.match(w.state.job!.reason, /存储/)
  assert.equal(w.paid(), 0)
})

test('清除已结束的任务后同步清除命中徽标', async () => {
  const w = worker()
  w.env.free = 2
  await w.send('start', w.nonPaid('watch'))
  assert.equal(w.env.badge, '✓')
  assert.ok((await w.send('forget')).ok)
  assert.equal(w.env.badge, '')
})

test('首次同步空实例列表时补读至出现数据，不重复写相同空表', async () => {
  const w = worker()
  w.env.tab = 1
  w.env.list.sources = []
  assert.equal((await w.send('autoScan')).retry, true)
  const writes = w.env.writes
  assert.equal((await w.send('autoScan')).retry, true)
  assert.equal(w.env.writes, writes)
  w.env.list.sources = [source]
  assert.equal((await w.send('autoScan')).retry, false)
  assert.equal(w.state.bind?.page.kind === 'list' && w.state.bind.page.sources[0].id, source.id)
})

test('浏览器替换受控标签只暂停，唤醒后人工继续核实身份，错误来源不能接管', async () => {
  for (const same of [false, true]) {
    const w = worker()
    await w.start()
    const id = w.state.job!.id
    w.env.discarded = true
    if (!same) w.env.replaceUrl = SITE + CLONE + '?id=' + target.id
    w.replace(2, 12)
    await flush()
    assert.equal(w.state.job?.phase, 'PAUSED')
    assert.equal(w.state.job?.tab, same ? 12 : -1)
    assert.equal(w.alarms.size, 0)
    w.env.free = 2
    await w.send('changed', null, 2)
    assert.equal(w.paid(), 0)
    w.env.discarded = false
    w.env.tab = 12
    await w.send('resume')
    assert.equal(w.state.job?.id, id)
    assert.equal(w.paid(), same ? 1 : 0)
  }
})

test('接管克隆页时跳过未包含源的筛选页，复用已有完整清单', async () => {
  const w = worker()
  w.env.filtered = true
  await w.start()
  assert.equal(w.state.job?.listTab, 1)
  assert.ok(!w.actions.includes('openList'))
  assert.equal(w.state.job?.phase, 'MONITORING')
  await w.send('stop')
})

test('核对新 ID 前切至其他标签或核对期间同地址刷新，不能用旧回复解除锁定', async () => {
  const w = worker()
  w.env.free = 2
  await w.start()
  w.env.tab = 1
  w.env.list.sources.push(target)
  await w.send('autoScan')
  w.env.tab = 2
  assert.equal((await w.send('review', target.id)).ok, false)
  w.env.tab = 1
  w.env.rotateOnRead = true
  assert.equal((await w.send('review', target.id)).ok, false)
  assert.equal(w.state.job?.phase, 'VERIFYING')
  assert.equal(w.updates.size, 0)
  assert.equal(w.paid(), 1)
})

test('锁写入中取消且确定未发送时可安全停止，指令发出后的取消始终保留锁', async () => {
  for (const submitted of [false, true]) {
    const w = worker()
    w.env.free = 2
    w.env.holdLock = !submitted
    w.env.holdSubmit = submitted
    const launch = w.start()
    await w.selecting
    assert.equal(w.state.job!.phase, 'CONFIRMING')
    const stop = w.send('stop')
    w.unblock()
    await Promise.all([launch, stop])
    assert.equal(w.paid(), submitted ? 1 : 0)
    assert.equal(w.state.job?.phase, submitted ? 'VERIFYING' : 'STOPPED')
    assert.equal(!!w.state.job?.attempted, submitted)
    w.restart()
    await w.send('autoScan')
    assert.equal(w.paid(), submitted ? 1 : 0)
    assert.equal(w.state.job?.phase, submitted ? 'VERIFYING' : 'STOPPED')
  }
})

test('手动测试通知明确报告失败，不覆盖已经完成的任务', async () => {
  const w = worker()
  await w.send('start', w.nonPaid('simulate'))
  const before = structuredClone(w.state.job)
  w.env.failNote = true
  const result = await w.send('test')
  assert.equal(result.ok, false)
  assert.match(result.message!, /桌面通知/)
  assert.deepEqual(w.state.job, before)
  assert.equal(w.paid(), 0)
})

test('选机页冻结时不会提交，原列表冻结不影响启动后的操作', async () => {
  for(const clone of [false,true]) {
    const w=worker()
    await w.start()
    w.env.frozenList=!clone
    w.env.frozenClone=clone
    w.env.free=2
    await w.send('changed',null,2)
    assert.equal(w.state.job!.phase,clone?'PAUSED':'VERIFYING')
    assert.equal(w.paid(),clone?0:1)
    assert.equal(w.updates.size,0)
  }
})
test('提醒不依赖列表完整性或后台清单是否冻结', async () => {
  const w = worker()
  w.env.list.complete = false
  await w.send('start', w.nonPaid('watch'))
  w.env.frozenList = true
  w.env.free = 2
  await w.send('changed', null, 2)
  assert.equal(w.state.job?.phase, 'READY')
  assert.equal(w.env.hovers,0)
  assert.ok(!w.actions.includes('reloadList') && !w.actions.includes('select'))
  assert.equal(w.paid(), 0)
})

test('原列表被关闭后，已在同账号核对列表时无需重复打开页面', async () => {
  const w = worker()
  w.env.free = 2
  await w.start()
  w.env.listGone = true
  w.env.tab = 7
  await w.send('autoScan')
  await w.send('focus', 'list')
  await w.send('focus', 'list')
  assert.equal(w.actions.filter((x) => x === 'openList').length, 0)
  assert.equal(w.paid(), 1)
})
test('确认失败前文档被替换或独立新清单出现目标时，不能确认失败', async () => {
  const w = worker()
  w.env.free = 2
  await w.start()
  w.env.tab = 1
  await w.send('autoScan')
  w.env.listKey = 'different'
  assert.equal((await w.send('review', '确认失败')).ok, false)
  assert.equal(w.state.job!.phase, 'VERIFYING')
  await w.send('autoScan')
  w.env.newListChange = true
  assert.equal((await w.send('review', '确认失败')).ok, false)
  assert.equal(w.actions.filter((x) => x === 'openList').length, 1)
  assert.equal(w.state.job!.phase, 'VERIFYING')
  assert.equal(w.paid(), 1)
})

test('等卡期间原清单被关闭、卸载、替换、跳转、改动，模拟和抢卡只查当前选机页',async(t)=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000})
  for (const mode of ['simulate','once']) {
    for (const event of ['closed','discarded','other','navigating','edited','broken']) {
      const w=worker()
      await w.send('start',mode==='simulate'?{...w.nonPaid(mode),permission:true}:w.request())
      const pos=w.targets.length
      const writes=w.env.writes
      if(event==='closed') w.closeTab(1)
      if(event==='discarded'||event==='other') {
        w.env.replaceUrl=event==='discarded'?SITE+LIST:SITE+CLONE
        w.env.discarded=true
        w.replace(1,9)
      }
      if(event==='navigating') w.env.movingList='pending'
      if(event==='broken') w.env.missingReaders=[1]
      if(event==='edited') {
        w.env.list.sources[0].status='运行中'
        w.env.list.sources.push(target)
      }
      await flush()
      assert.equal(w.state.job!.phase,'MONITORING')
      assert.equal(w.env.writes,writes)
      t.mock.timers.tick(31000)
      await w.send('due',w.env.armed,2)
      w.env.free=2
      await w.send('changed',null,2)
      assert.equal(w.state.job!.phase,mode==='simulate'?'READY':'VERIFYING',mode+event)
      assert.equal(w.paid(),Number(mode==='once'))
      assert.ok(w.targets.slice(pos).every(([op,id])=>id===2 && op!=='scan'))
      assert.ok(!w.actions.some(op=>op==='reloadList'||op==='openList'))
      assert.equal(w.env.hovers, 0)
      assert.deepEqual(w.state.job!.baseline, mode === 'once' ? [source.id] : [])
    }
  }
})

test('非付费模式不能夹带创建授权', async () => {
  const w = worker()
  for (const mode of ['simulate', 'watch'])
    assert.equal((await w.send('start', { ...w.request(), mode })).ok, false)
  assert.equal(w.actions.length, 0)
})

test('过期选机页只重载目标，不重复请求已经完成启动检查的源列表', async()=>{
  const w=worker()
  w.env.listAge=w.env.cloneAge=30000
  await w.start()
  assert.equal(w.actions.filter(x=>x==='reload').length,1)
  w.env.free=2
  await w.send('changed',null,2)
  assert.equal(w.env.hovers, 0)
  assert.ok(!w.actions.includes('openList') && !w.actions.includes('reloadList'))
  assert.equal(w.state.job?.phase,'VERIFYING')
  assert.equal(w.paid(),1)
})

test('过期库存不提前刷新，目标页复制选择变化必须拦截', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const w = worker()
  const r = w.request()
  r.plan = { ...plan, interval: 120 }
  r.authorization.scope = scope(list.account, source.id, r.plan, true)
  await w.send('start', r)
  const next = w.state.job!.next
  t.mock.timers.tick(27000)
  w.env.cloneAge = 27000
  w.env.free = 2
  await w.send('changed', null, 2)
  assert.equal(w.state.job!.next, next)
  assert.equal(w.state.job!.checks, 1)
  assert.ok(w.actions.includes('inspect'))
  assert.ok(!w.actions.includes('reload') && !w.actions.includes('select'))
  w.env.optOutDisk=true
  t.mock.timers.tick(4000)
  await w.send('changed', null, 2)
  assert.ok(!w.actions.includes('reload') && !w.actions.includes('select'))
  assert.equal(w.state.job?.phase, 'PAUSED')
  assert.equal(w.paid(), 0)
})

test('选机时文档替换，或选机页在点选和锁写入期间关闭，不发出创建', async () => {
  for (const when of ['replace', 'select', 'lock']) {
    const w = worker()
    w.env.free = 2
    w.env.hold = when === 'select'
    w.env.holdLock = when === 'lock'
    w.env.replaceAtSelect = when === 'replace'
    const start = w.start()
    if (when !== 'replace') {
      await w.selecting
      w.closeTab(2)
      w.unblock()
    }
    await start
    await flush()
    assert.equal(w.paid(), 0)
    assert.equal(w.state.job?.phase, 'PAUSED')
    assert.equal(w.updates.size, 0)
  }
})

test('锁回读失败或内容损坏后不发指令，不用内存副本覆盖记录，存储恢复只进核对', async () => {
  for (const fault of ['failReadBack', 'corruptReadBack'] as const) {
    const w = worker()
    w.env.free = 2
    w.env[fault] = true
    const started = await w.start()
    assert.equal(started.ok, false)
    assert.equal(w.state.job?.phase, 'CONFIRMING')
    const record = structuredClone(w.state)
    assert.equal((await w.send('forget')).ok, false)
    assert.deepEqual(w.state, record)
    w.env[fault] = false
    if (fault === 'corruptReadBack') {
      assert.equal(w.state.job!.picked!.free, 1)
      w.state.job!.picked!.free = host.free
    }
    w.restart()
    await w.send('autoScan')
    assert.equal(w.state.job?.phase, 'VERIFYING')
    assert.equal((await w.start()).ok, false)
    assert.equal(w.paid(), 0)
  }
})

test('停止写入失败后，工作进程重新启动和迟到的库存提醒都不能复活任务', async () => {
  const w = worker()
  await w.start()
  w.env.failStop = true
  assert.equal((await w.send('stop')).ok, false)
  w.env.free = 2
  w.env.failStop = false
  w.restart()
  await w.send('changed', null, 2)
  assert.equal(w.state.job?.phase, 'PAUSED')
  assert.equal(w.paid(), 0)
})

test('并发重复信号只读一次当前轮次，重启及随机交错消息不能解开未核对订单', async () => {
  let seed = 37193
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed
  }
  for (let run = 0; run < 12; run++) {
    const w = worker()
    await w.start()
    const reads = w.env.reads
    await Promise.all(Array.from({ length: 100 }, () => w.send('changed', null, 2)))
    assert.equal(w.env.reads - reads, 1)
    assert.equal(w.state.job?.checks, 2)
    w.env.free = 2
    w.env.offline = run % 2 === 0
    await Promise.all(Array.from({ length: 30 }, () => w.send('changed', null, 2)))
    const id = w.state.job!.id
    const noise = [
      () => w.send('resume'),
      () => w.send('pause'),
      () => w.send('stop'),
      () => w.start(),
      () => w.send('forget'),
      () => w.send('autoScan'),
      () => w.send('changed', null, 2),
      () => w.send('due', w.env.armed, 2),
      () => w.send('review', '确认失败', undefined, 'stale')
    ]
    for (let i = 0; i < 4; i++) {
      if (i === 0 || random() >>> 31) w.restart()
      await Promise.all(Array.from({ length: 7 }, () => noise[random() % noise.length]()))
      assert.equal(w.state.job?.id, id)
      assert.equal(w.state.job?.phase, 'VERIFYING')
      assert.equal(w.paid(), 1)
    }
  }
})

test('浏览器报告完成而页面文档未更换，不能把原表作为新一轮库存', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const w = worker()
  await w.start()
  w.env.keepDocument = true
  t.mock.timers.tick(1000)
  await w.send('due', w.env.armed, 2)
  assert.equal(w.state.job?.phase, 'BACKOFF')
  assert.equal(w.state.job?.checks, 1)
  assert.equal(w.paid(), 0)
})

test('损坏的交易组合不能启动、覆盖或解除原始本地保护', async () => {
  const w = worker()
  w.env.free = 2
  await w.start()
  const locked = structuredClone(w.state.job!)
  for (const patch of [
    { phase: 'STOPPED' },
    { phase: 'READY', ended: Date.now() },
    { phase: 'REJECTED' },
    { phase: 'RECORDED', ended: Date.now(), result: { id: source.id, status: '运行中' } },
    { picked: { ...locked.picked, id: 'Other机' } },
    { picked: { ...locked.picked, enabled: false } },
    { authorization: { ...locked.authorization, task: 'other' } },
    { attempted: locked.started - 1 },
    { attempted: undefined },
    { baseline: [source.id, source.id] },
    { baselineComplete: false },
    { reason: null },
    { next: Date.now() + 5000 },
    { mode: 'watch' },
    { source: { ...source, region: '另一地区' } },
    { tab: 1 },
    { authorization: { ...locked.authorization, issued: locked.started + 1 } }
  ]) {
    w.state.job = structuredClone(locked)
    Object.assign(w.state.job, patch)
    const before = structuredClone(w.state)
    for (const op of ['start', 'clear', 'forget', 'resume', 'review'])
      assert.equal((await w.send(op, op === 'review' ? '已核实抢到' : w.request())).ok, false)
    assert.deepEqual(w.state, before)
  }
  assert.equal(w.paid(), 1)
})

test('存档只有订单证据时仍可核对，无法恢复创建授权。更低修订号不得覆盖已处理订单', async () => {
  const w = worker()
  w.env.free = 2
  await w.start()
  w.state.job!.authorization!.scope = '仅供核对的授权记录'
  w.restart()
  assert.equal((await w.send('autoScan')).ok, true)
  assert.equal((await w.start()).ok, false)
  assert.equal((await w.send('forget')).ok, false)
  assert.equal(w.state.job!.phase, 'VERIFYING')
  assert.equal((await w.send('review', '已核实抢到')).ok, true)
  assert.equal(w.state.job!.phase, 'RECORDED')
  w.state.revision--
  const before = structuredClone(w.state)
  assert.equal((await w.send('clear')).ok, false)
  assert.deepEqual(w.state, before)
  assert.equal(w.paid(), 1)
})

test('单轮首次读表超时，过期后继续只换一次文档。重复继续不会多开实例', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  for (const mode of ['simulate', 'once'] as const)
    for (const stock of [0, 2]) {
      const w = worker()
      const paid = w.request()
      paid.permission = false
      paid.authorization.scope = scope(list.account, source.id, plan, false)
      const request = mode === 'once' ? paid : w.nonPaid(mode)
      w.env.timeoutFirstRead = true
      await w.send('start', request)
      assert.equal(w.state.job!.phase, 'PAUSED')
      assert.equal(w.state.job!.checks, 0)
      assert.equal(w.paid(), 0)
      assert.deepEqual(
        w.actions.filter((x) => x === 'reload'),
        []
      )
      const id = w.state.job!.id
      w.env.free = stock
      await Promise.all([w.send('resume'), w.send('resume')])
      assert.equal(w.state.job!.id, id)
      assert.equal(w.state.job!.checks, 1)
      assert.equal(w.actions.filter((x) => x === 'reload').length, 1)
      assert.equal(w.paid(), mode === 'once' && stock ? 1 : 0)
      assert.equal(w.state.job!.phase, w.paid() ? 'VERIFYING' : 'READY')
      assert.equal(w.updates.size, 0)
      assert.equal(w.alarms.size, 0)
    }
})

test('长间隔内暂停、重启、继续，旧文档不提前刷新，截止时只刷新一次', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const w = worker()
  const req = w.request()
  req.plan = { ...plan, interval: 90 }
  req.authorization.scope = scope(list.account, source.id, req.plan, true)
  await w.send('start', req)
  const due = w.env.armed
  await w.send('pause')
  assert.equal(w.state.job!.next, due)
  assert.equal(w.alarms.size, 0)
  w.env.session = false
  w.restart()
  t.mock.timers.tick(32000)
  w.env.cloneAge = 32000
  w.env.free = 2
  await w.send('resume')
  assert.equal(w.state.job!.phase, 'MONITORING')
  assert.equal(w.state.job!.next, due)
  assert.ok(!w.actions.includes('reload') && !w.actions.includes('select'))
  t.mock.timers.tick(due - Date.now())
  w.env.cloneAge = 90000
  await w.send('due', due, 2)
  assert.equal(w.actions.filter((x) => x === 'reload').length, 1)
  assert.equal(w.paid(), 1)
})
test('恢复仍返回同一份过期文档或过期期间收到取消时，均不得创建', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  for (const cancel of [true, false]) {
    const w = worker(),
      req = w.request()
    req.permission = false
    req.authorization.scope = scope(list.account, source.id, plan, false)
    w.env.timeoutFirstRead = true
    await w.send('start', req)
    w.env.keepDocument = !cancel
    w.env.deferLoad = cancel
    w.env.free = 2
    const resumed = w.send('resume')
    await flush()
    if (cancel) await w.send('stop')
    await resumed
    assert.equal(w.state.job!.phase, cancel ? 'STOPPED' : 'PAUSED')
    assert.equal(w.paid(), 0)
    assert.equal(w.updates.size, 0)
    assert.ok(!w.actions.includes('select'))
  }
})
test('复制数据盘和仅系统盘均不读源盘容量，授权只适用于本次复制选项', async () => {
  for (const copy of [true, false]) {
    const w = worker()
    w.env.free = 2
    const req = w.request()
    w.env.optOutDisk = !copy
    const bound = w.state.bind!.page
    if (bound.kind === 'clone') bound.copy = copy
    req.plan = { ...plan, copy }
    req.authorization.scope = scope(list.account, source.id, req.plan, true)
    assert.ok((await w.send('start', req)).ok)
    assert.equal(w.paid(), 1)
    assert.equal(w.env.hovers, 0)
  }
})

test('暂停或停止命令读存储失败，随后库存到达和后台重启都不会恢复创建', async () => {
  for (const op of ['pause', 'stop']) {
    const w = worker()
    await w.start()
    w.env.failRead = true
    assert.equal((await w.send(op)).ok, false)
    assert.equal(w.env.session, false)
    w.env.failRead = false
    w.env.free = 2
    w.restart()
    await w.send('autoScan')
    assert.equal(w.state.job?.phase, 'PAUSED')
    assert.equal(w.paid(), 0)
  }
})
test('结束时闹钟清理暂时失败，下次唤醒只做清理，不重新发起任务', async () => {
  const w = worker()
  await w.start()
  w.env.failClear = true
  await w.send('stop')
  assert.ok(w.alarms.size > 0)
  w.env.failClear = false
  const calls = w.actions.length
  w.fireAlarm('watch-guard')
  await flush()
  assert.equal(w.alarms.size, 0)
  assert.equal(w.actions.length, calls)
  assert.equal(w.state.job?.phase, 'STOPPED')
})

test('模拟与抢卡必须核实启动时的来源身份及关机状态', async()=>{
  for(const mode of ['simulate','once']) for(const problem of ['account','status','region','duplicate']) {
    const w=worker(),s=w.env.list.sources[0]
    if(problem==='account')w.env.list.account='a'.repeat(64)
    if(problem==='status')s.status='运行中'
    if(problem==='region')s.region='不同区'
    if(problem==='duplicate') w.env.list.sources.push({...s})
    w.env.free=2
    const r=await w.send('start',mode==='once'?w.request():w.nonPaid(mode))
    assert.equal(r.ok,false,mode+problem)
    assert.equal(w.state.job,undefined)
    assert.equal(w.paid(),0)
    assert.ok(!w.actions.includes('select'))
  }
})
test('提醒命中不读过期的清单或源盘，不点选，不产生报价或订单', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const w = worker()
  w.env.free = 2
  w.env.listAge = 31000
  await w.send('start', w.nonPaid('watch'))
  assert.ok(!w.actions.some((op) => ['openList','select','recheck','confirmOnce'].includes(op)))
  assert.equal(w.env.hovers,0)
  assert.equal(w.state.job!.picked,undefined)
  assert.equal(w.state.job!.source,undefined)
  assert.deepEqual(w.env.notices,['发现匹配库存'])
  assert.equal(w.state.job?.phase, 'READY')
  assert.equal(w.paid(), 0)
})

test('已消费页面信号不再发送多余的取消监听，手动暂停仍通知网页', async () => {
  const w = worker()
  await w.start()
  w.env.free = 2
  await w.send('changed', null, 2)
  assert.equal(w.paid(), 1)
  assert.equal(w.actions.filter((x) => x === 'unlisten').length, 0)
  const other = worker()
  await other.start()
  await other.send('pause')
  assert.equal(other.actions.filter((x) => x === 'unlisten').length, 1)
})

test('仅付费要求完整清单，模拟核实唯一可见来源，提醒只需要选机页', async () => {
  for (const mode of ['once','simulate','watch']) {
    const w = worker()
    w.env.list.complete = false
    w.env.listAge = 30000
    w.env.free = 2
    const res = await w.send('start',mode==='once'?w.request():w.nonPaid(mode))
    assert.equal(res.ok, mode !== 'once')
    assert.equal(w.state.job?.phase, mode === 'once' ? undefined : 'READY')
    assert.ok(!w.actions.includes('openList'))
    assert.equal(w.actions.includes('select'), mode === 'simulate')
    if (w.state.job) {
      assert.deepEqual(w.state.job.baseline, [])
      assert.equal(w.state.job.baselineComplete, false)
    }
    assert.equal(w.paid(),0)
  }
})

if (process.env.AUTODL_WATCH_DAY === '1')
  test('虚拟时钟 24 小时，每秒一轮，截止不补刷', async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
    const w = worker()
    const request = w.request()
    request.plan = { ...request.plan, minutes: 1440 }
    request.authorization.scope = scope(list.account, source.id, request.plan, true)
    assert.ok((await w.send('start', request)).ok)
    const writes = w.env.writes
    const profile: (number | string)[][] = []
    const sample = () => {
      const j = w.state.job!
      assert.equal(w.paid(), 0)
      assert.equal(w.updates.size, 0)
      profile.push([
        j.checks,
        j.phase,
        j.errors,
        w.alarms.size,
        w.env.writes - writes,
        w.state.logs.length,
        Buffer.byteLength(JSON.stringify(w.state))
      ])
      w.actions.length = 0
      w.targets.length = 0
    }
    sample()
    for (let i = 1; i <= 86400; i++) {
      t.mock.timers.tick(1000)
      await w.send('due', w.env.armed, 2)
      if (i % 3600 === 0) sample()
    }
    const j = w.state.job!
    assert.equal(j.checks, 86400)
    assert.equal(j.phase, 'STOPPED')
    assert.equal(w.env.writes - writes, 86400)
    assert.equal(w.alarms.size, 0)
    assert.ok(w.state.logs.length < 10)
    console.log(JSON.stringify(profile))
  })

test('手动读取在同一活动标签刷新一次，等完整加载再读取，自动跟随不会触发刷新', async () => {
  const w = worker()
  await w.send('autoScan')
  assert.deepEqual(w.actions, ['scanReady'])
  const old = w.state.bind!.page.documentKey
  w.env.deferLoad = true
  const requested = w.send('scan')
  await flush()
  assert.deepEqual(w.actions, ['scanReady', 'reload'])
  w.env.free = 2
  w.complete()
  assert.ok((await requested).ok)
  assert.deepEqual(w.actions, ['scanReady', 'reload', 'scan'])
  const bound = w.state.bind!
  assert.ok(bound.page.kind === 'clone')
  assert.notEqual(bound.page.documentKey, old)
  assert.equal(bound.page.hosts[0].free, 2)
  assert.equal(w.updates.size, 0)
  assert.equal(w.paid(), 0)
})

test('点击刷新后读表途中再次收到加载事件，丢弃旧回复并自动补全，同一标签只刷新一次', async () => {
  for (const tab of [1, 2]) {
    const w = worker()
    w.env.tab = tab
    w.env.rotateOnRead = true
    w.env.summary = true
    const request = await w.send('scan')
    assert.equal(request.ok, true)
    assert.equal(request.waiting?.tab, tab)
    assert.ok(request.waiting?.started)
    assert.equal(w.state.bind, undefined)
    assert.equal(w.state.logs.length, 0)
    w.env.free = 2
    w.env.list.sources[0].name = '更新后'
    assert.equal((await w.send('autoScan', request.waiting)).ok, true)
    const page = (w.state.bind as State['bind'])?.page
    assert.ok(page)
    if (tab === 1) assert.ok(page.kind === 'list' && page.sources[0].name === '更新后')
    else assert.ok(page.kind === 'clone' && page.hosts[0].free === 2 && page.documentKey === 'another')
    assert.deepEqual(w.actions, [tab === 1 ? 'reloadList' : 'reload', 'scan', 'scanReady'])
    assert.equal(w.state.logs.length, 1)
    assert.equal(w.paid(), 0)
  }
})

test('未连接旧脚本时从实例列表直接刷新，读取新文档，空表只要求补读', async () => {
  const w = worker()
  w.env.tab = 1
  delete w.state.bind
  w.env.list.sources = []
  const result = await w.send('scan')
  assert.equal(result.ok, true)
  assert.equal(result.retry, true)
  assert.deepEqual(w.actions, ['reloadList', 'scan'])
  w.env.list.sources.push(source)
  await w.send('autoScan')
  assert.deepEqual(w.actions, ['reloadList', 'scan', 'scanReady'])
  assert.equal(w.state.bind!.page.kind, 'list')
  assert.equal(w.state.bind!.page.documentKey, 'list-onex')
})

test('刷新失败、无新文档、加载期间切页都不绑定旧库存，不留监听或创建', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  for (const problem of ['timeout', 'unchanged', 'switch', 'closed', 'frozen']) {
    const w = worker()
    if (problem === 'unchanged') w.env.keepDocument = true
    else if (problem === 'frozen') w.env.frozenClone = true
    else w.env.deferLoad = true
    const pending = w.send('scan')
    await flush()
    if (problem === 'timeout') {
      w.env.loading = false
      t.mock.timers.tick(15000)
    }
    if (problem === 'switch') {
      w.env.tab = 1
      w.complete()
    }
    if (problem === 'closed') {
      w.env.lost = true
      w.complete()
    }
    assert.equal((await pending).ok, false, problem)
    assert.equal(w.state.bind, undefined, problem)
    assert.equal(w.updates.size, 0, problem)
    assert.equal(w.paid(), 0)
    assert.ok(!w.actions.includes('reloadList'))
    if (problem === 'frozen') assert.ok(!w.actions.includes('reload'))
  }
})

test('手动刷新不打扰监控，不改变未核实订单，也不会自动解除保护', async () => {
  const w = worker()
  await w.start()
  const actions = w.actions.length
  assert.equal((await w.send('scan')).ok, false)
  assert.equal(w.actions.length, actions)
  w.env.free = 2
  await w.send('changed', null, 2)
  const order = structuredClone(w.state.job)
  assert.equal(order?.phase, 'VERIFYING')
  w.env.tab = 1
  assert.ok((await w.send('scan')).ok)
  assert.deepEqual(w.state.job, order)
  assert.equal(w.state.bind?.reviewFor, order.id)
  assert.equal(w.paid(), 1)
})

test('点击后在后台排队时切到另一张可用网页，拒绝改刷新标签', async () => {
  const w = worker()
  const request = w.send('scan')
  w.env.tab = 1
  const response = await request
  assert.equal(response.ok, false)
  assert.match(response.message!, /标签页已切换/)
  assert.deepEqual(w.actions, [])
  assert.equal(w.state.bind, undefined)
})

test('连续试选掉卡超过故障上限，仍按原间隔等卡，下一次成功后只提交一次',async(t)=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000})
  for(const mode of ['simulate','once']){
    const w=worker()
    const p={...plan,failures:2}
    const request=w.request()
    request.plan=p
    request.authorization.scope=scope(list.account,source.id,p,true)
    w.env.failSelection=true
    w.env.free=2
    await w.send('start', mode==='once'?request:{...w.nonPaid(mode),plan:p,permission:true})
    for (let i = 0; i < 6; i++) {
      assert.equal(w.state.job!.phase, 'MONITORING')
      assert.equal(w.state.job!.errors, 0)
      assert.equal(w.state.job!.next, Date.now() + 1000)
      assert.ok(!w.state.job!.picked && !w.state.job!.attempted && !w.state.job!.hosts.length)
      assert.equal(w.paid(), 0)
      assert.deepEqual(w.env.notices, [])
      t.mock.timers.tick(1000)
      if (i === 5) w.env.failSelection = false
      await w.send('due', w.env.armed, 2)
    }
    assert.equal(w.paid(), Number(mode === 'once'))
    assert.equal(w.state.job!.phase, mode === 'once' ? 'VERIFYING' : 'READY')
    assert.equal(w.env.hovers, 0)
  }
})

test('锁后只有本次任务和文档的明确未点击回执才能恢复等卡，缺失和错配都保持锁定', async () => {
  for (const proof of ['none', 'doc', 'task', 'exact']) {
    const w = worker()
    w.env.lockedLoss = proof
    w.env.free = 2
    await w.start()
    const retry = proof === 'exact'
    assert.equal(w.state.job!.phase, retry ? 'MONITORING' : 'VERIFYING')
    assert.equal(w.state.job!.attempted === undefined, retry)
    assert.equal(w.state.job!.picked === undefined, retry)
    assert.equal(w.state.job!.errors, 0)
    assert.equal(w.paid(), 1)
    w.env.lockedLoss = ''
    await w.send('changed', null, 2)
    assert.equal(w.paid(), retry ? 2 : 1)
    assert.equal(w.state.job!.phase, 'VERIFYING')
  }
})

test('已收到未点击证明但状态写回失败，重启按盘上的提交锁核对，不会接续创建', async () => {
  const w = worker()
  const req = w.request()
  req.permission = false
  req.authorization.scope = scope(list.account, source.id, plan, false)
  w.env.free = 2
  w.env.lockedLoss = 'exact'
  w.env.failFinalOnce = true
  await w.send('start', req)
  assert.equal(w.env.failFinalOnce, false)
  assert.equal(w.state.job!.phase, 'VERIFYING')
  const lockedAt = w.state.job!.attempted
  assert.ok(lockedAt && w.state.job!.picked)
  assert.equal(w.paid(), 1)
  w.restart()
  w.env.lockedLoss = ''
  await w.send('autoScan')
  await w.send('changed', null, 2)
  assert.equal((await w.start()).ok, false)
  assert.equal(w.state.job!.attempted, lockedAt)
  assert.equal(w.paid(), 1)
})

test('提交锁回读为另一份合法记录时保留盘上清单，不能用本轮内存覆盖', async () => {
  const w = worker()
  w.env.free = 2
  w.env.holdLock = true
  const started = w.start()
  await w.selecting
  assert.equal(w.state.job!.phase, 'CONFIRMING')
  w.state.job!.baseline.push(target.id)
  const persisted = structuredClone(w.state.job!)
  w.unblock()
  await started
  assert.equal(w.paid(), 0)
  assert.deepEqual(w.state.job!.baseline, persisted.baseline)
  assert.equal(w.state.job!.attempted, persisted.attempted)
  assert.equal(w.state.job!.phase, 'VERIFYING')
  assert.equal((await w.start()).ok, false)
  assert.equal(w.paid(), 0)
})

test('模拟直接报告准备耗时，不增加写入、重选或额外通知', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const writes: number[] = []
  for (const ms of [999, 1000, 2100]) {
    const w = worker()
    w.env.free = 2
    w.env.hold = true
    const started = w.send('start', w.nonPaid('simulate'))
    await w.selecting
    t.mock.timers.tick(ms)
    w.unblock()
    await started
    assert.equal(w.state.job?.phase, 'READY')
    assert.equal(w.paid(), 0)
    assert.equal(w.actions.filter((op) => op === 'select').length, 1)
    assert.equal(w.env.notices.length, 0)
    assert.ok(w.state.job!.reason.includes(ms+' 毫秒'))
    const slow = w.state.logs.filter((l) => l.message.includes('用时')).map((l) => l.message)
    assert.deepEqual(slow,[])
    writes.push(w.env.writes)
  }
  assert.ok(writes.every((n) => n === writes[0]))
})

test('只复制系统盘仍核实启动时的关机状态，不打开数据盘详情',async()=>{
  for(const running of [true,false]){
    const w=worker()
    const page=w.state.bind!.page
    assert.ok(page.kind==='clone')
    page.copy=false
    w.env.optOutDisk=true
    if(running)w.env.list.sources[0].status='运行中'
    w.env.free=2
    const r=await w.send('start',{ ...w.nonPaid('simulate'),plan:{ ...plan,copy:false } })
    assert.equal(r.ok,!running)
    assert.equal(w.env.hovers,0)
    assert.equal(w.paid(),0)
  }
})

test('锁定后回读到合法但不同的等待方式、修订号或目标记录，只核对盘上证据', async () => {
  for (const change of ['wait', 'revision', 'host']) {
    const w = worker()
    w.env.free = 2
    w.env.holdLock = true
    const started = w.start()
    await w.selecting
    const j = w.state.job!
    if (change === 'wait') j.waitForStock = !j.waitForStock
    if (change === 'revision') w.state.revision++
    if (change === 'host') j.picked!.id = j.hosts[0].id = 'Other机'
    const stored = structuredClone(w.state)
    w.unblock()
    await started
    assert.equal(w.paid(), 0)
    assert.equal(w.state.job!.phase, 'VERIFYING', change)
    assert.equal(w.state.job!.waitForStock, stored.job!.waitForStock)
    assert.deepEqual(w.state.job!.picked, stored.job!.picked)
    assert.ok(w.state.revision > stored.revision)
    w.restart()
    await w.send('autoScan')
    assert.equal((await w.start()).ok, false)
    assert.equal(w.paid(), 0)
  }
})

test('库存事件触发的提交锁冲突无需等待下一次闹钟，保留盘上证据立即转入核对', async () => {
  const w = worker()
  await w.start()
  w.env.free = 2
  w.env.holdLock = true
  const pending = w.send('changed', undefined, 2)
  await w.selecting
  w.state.job!.baseline.push(target.id)
  w.unblock()
  await pending
  assert.equal(w.state.job!.phase, 'VERIFYING')
  assert.deepEqual(w.state.job!.baseline, [source.id, target.id])
  assert.equal(w.alarms.size, 0)
  w.fireAlarm('watch-guard')
  await flush()
  assert.equal(w.paid(), 0)
})

const priorDist = process.env.AUTODL_WATCH_PREVIOUS
if (priorDist)
  test('升级存档保留订单证据、设置与预设，更新时不继续提交', async () => {
    const prior = readFileSync(join(priorDist, 'worker.js'), 'utf8')
    const version = JSON.parse(readFileSync(join(priorDist, 'manifest.json'), 'utf8')).version as string
    assert.equal(version, '1.9.1')
    assert.equal(createHash('sha256').update(prior).digest('hex'),
      '8f0a2df649c214f16a9b71cf040259103d9cbc71cf567263652397ca541b7306')
    const results = []
    const expected = {
      waiting: 'PAUSED',
      paused: 'PAUSED',
      lock: 'VERIFYING',
      unknown: 'VERIFYING',
      pending: 'READY',
      accepted: 'RECORDED',
      rejected: 'REJECTED',
      recorded: 'RECORDED',
      multi: 'VERIFYING'
    }
    for (const [scenario, phase] of Object.entries(expected)) {
      const w = worker(prior)
      Object.assign(w.env.list.sources[0],{diskGB:20})
      await w.send('settings', { minutes: 50, interval: 1.2, failures: 6 })
      await w.send('presets', [{ name: '同区', plan }])
      if (!['waiting', 'paused'].includes(scenario)) w.env.free = 2
      w.env.failVerify = scenario === 'lock'
      w.env.offline = scenario === 'unknown'
      await w.start()
      if (scenario === 'paused') await w.send('pause')
      if (scenario === 'pending') {
        await w.send('autoScan')
        await w.send('start', w.nonPaid('simulate'))
      }
      if (scenario === 'accepted') await w.send('review', '已核实抢到')
      if (scenario === 'recorded' || scenario === 'rejected') {
        w.env.tab = 1
        if (scenario === 'recorded') w.env.list.sources.push(target)
        await w.send('scan')
        await w.send('review', scenario === 'recorded' ? target.id : '确认失败')
      }
      if (scenario === 'multi') w.state.job!.hosts.push({ ...host, id: 'Old机', selected: false })
      const before = structuredClone(w.state)
      migrateStored(before)
      savedState(before)
      const sent = w.paid()
      w.env.failVerify = w.env.offline = w.env.session = false
      w.restart()
      await w.send('changed', null, 2)
      await flush()
      const current = structuredClone(w.state)
      savedState(current)
      assert.equal(current.job!.phase, phase, scenario)
      for (const key of ['presets', 'settings', 'pendingOrder'] as const)
        assert.deepEqual(current[key], before[key], scenario)
      for (const key of [
        'id',
        'source',
        'baseline',
        'picked',
        'attempted',
        'authorization',
        'result',
        'hosts'
      ] as const)
        assert.deepEqual(current.job![key], before.job![key], scenario + ' ' + key)
      if (phase === 'VERIFYING' || current.pendingOrder) {
        assert.equal((await w.send('forget')).ok, false)
        assert.equal((await w.start()).ok, false)
      }
      assert.equal(w.paid(), sent)
      assert.equal(w.mail.requests.length, 0)
      assert.deepEqual(w.mailbox, {})
      results.push([scenario, before.job!.phase, current.job!.phase, sent, w.paid()])
    }
    console.log(JSON.stringify(results))
  })

test('选机文档在读回锁的瞬间达到 25 秒，不派发已失效的指令', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const w = worker()
  w.env.free = 2
  w.env.cloneAge = 24950
  w.env.holdLock = true
  const started = w.start()
  await w.selecting
  const lock = structuredClone(w.state)
  t.mock.timers.tick(50)
  w.unblock()
  await started
  assert.equal(w.paid(), 0)
  assert.equal(w.state.job!.phase, 'PAUSED')
  assert.equal(w.state.job!.attempted, undefined)
  // 即使存档是在先前允许的边界落盘，也仍应能打开和核对。
  lock.job!.attempted! += 50
  savedState(lock)
})

test('锁回读期间切换窗口或标签，只给原任务派发一次，不能重放', async () => {
  const w = worker()
  w.env.free = 2
  w.env.holdLock = true
  const started = w.start()
  await w.selecting
  w.env.foreground = false
  w.env.tab = 1
  w.env.minimized = true
  w.unblock()
  await started
  assert.equal(w.paid(), 1)
  assert.equal(w.state.job!.phase, 'VERIFYING')
  assert.equal(w.state.job!.tab, 2)
  assert.ok(w.state.job!.attempted)
  assert.equal(w.env.windows + w.env.activations, 0)
  await w.send('resume')
  assert.equal(w.paid(), 1)
})

test('只允许本次明确含后台创建的授权，旧授权既不能启动也不能恢复付款', async () => {
  const w = worker()
  const input = w.request()
  input.authorization.scope = input.authorization.scope.replace('允许后台创建，','')
  assert.equal((await w.send('start',input)).ok,false)
  assert.equal(w.state.job?.phase,undefined)
  await w.start()
  await w.send('pause')
  w.state.job!.authorization!.scope = input.authorization.scope
  w.env.free = 2
  await w.send('resume')
  assert.equal(w.paid(),0)
  assert.equal(w.state.job?.phase,'PAUSED')
})

test('写入恢复记录仍在等待时已派发点选，迟到的停止命令仍能阻止落锁', async () => {
  for (const stop of [true, false]) {
    const w = worker()
    await w.start()
    w.env.holdCheckpoint = true
    w.env.free = 2
    const hit = w.send('changed', null, 2)
    await w.selecting
    await flush()
    assert.equal(w.actions.filter(op => op === 'select').length, 1)
    assert.equal(w.state.job!.phase, 'MONITORING')
    assert.deepEqual(w.env.lockEvents, [])
    const stopped = stop && w.send('stop')
    w.unblock()
    await hit
    if (stopped) await stopped
    assert.equal(w.state.job!.phase, stop ? 'STOPPED' : 'VERIFYING')
    assert.equal(w.paid(), Number(!stop))
  }
})

test('点选不等恢复闹钟，闹钟失败禁止付费，落锁后立即回读，徽标不阻塞创建', async () => {
  const w = worker()
  await w.start()
  w.env.failWake = true
  w.env.free = 2
  await w.send('changed', undefined, 2)
  assert.equal(w.state.job!.phase, 'PAUSED')
  assert.ok(w.actions.includes('select'))
  assert.deepEqual(w.env.lockEvents, [])
  assert.equal(w.paid(), 0)
  const ok = worker()
  ok.env.free = 2
  ok.env.holdLock = true
  const started = ok.start()
  await ok.selecting
  assert.ok(ok.alarms.has('watch-next') && ok.alarms.has('watch-guard'))
  assert.deepEqual(ok.env.lockEvents, ['write'])
  ok.unblock()
  await started
  assert.deepEqual(ok.env.lockEvents, ['write', 'read', 'command'])
  assert.equal(ok.state.job!.phase, 'VERIFYING')
  assert.equal(ok.env.badge, '!')
  assert.equal(ok.alarms.size, 0)
  assert.equal(ok.paid(), 1)
})

test('最终标签 API 回信超出时限时未派发创建，暂停并清除本次提交标记', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const w = worker()
  w.env.free = 2
  w.env.cloneAge = 24950
  w.env.holdFinalTab = true
  const started = w.start()
  await w.selecting
  t.mock.timers.tick(50)
  w.unblock()
  await started
  assert.equal(w.paid(), 0)
  assert.equal(w.state.job!.phase, 'PAUSED')
  assert.equal(w.state.job!.attempted, undefined)
  assert.match(w.state.job!.reason, /时限/)
  assert.equal((await w.start()).ok, false)
})

test('缺货轮只读一次闹钟清单，缺少兜底时补建，停止时一次清理', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const w = worker()
  await w.start()
  const wake = w.alarms.get('watch-next')
  assert.ok(wake)
  w.alarms.delete('watch-guard')
  const before = w.env.alarmReads
  t.mock.timers.tick(1000)
  await w.send('due', w.env.armed, 2)
  assert.equal(w.state.job!.checks, 2)
  assert.equal(w.env.alarmReads - before, 1)
  assert.equal(w.alarms.get('watch-next'), wake)
  assert.ok(w.alarms.has('watch-guard'))
  const clearing = w.env.alarmClears
  await w.send('stop')
  assert.equal(w.state.job!.phase, 'STOPPED')
  assert.equal(w.env.alarmClears - clearing, 1)
  assert.equal(w.alarms.size, 0)
})

// 整个工作进程在隔离上下文中执行。邮件请求全部交给内存响应器。
const route = { service: 'service_mock', template: 'template_mock' }
async function withMail() {
  const w = worker()
  w.mail.grant = true
  const key = crypto.randomUUID()
  const result = await w.configure('enable', { ...route, key })
  assert.ok(result.ok && w.mailbox.email?.enabled)
  assert.equal(w.mailbox.emailKey, key)
  assert.ok(!JSON.stringify(result).includes(key))
  return w
}
test('邮箱配置只接受顶层侧栏，禁用时无请求、无业务写入，不暴露公钥', async () => {
  const w = worker(),
    initial = structuredClone(w.state),
    key = crypto.randomUUID()
  assert.equal((await w.configure('test')).ok, false)
  assert.equal((await w.configure('enable', { ...route, key })).ok, false)
  w.mail.grant = true
  for (const sender of [
    { id: 'other' },
    { frameId: 1 },
    { url: SITE + CLONE, tab: { id: 2 } },
    { url: 'chrome-extension://test/audio.html' },
    { documentLifecycle: 'prerender' }
  ])
    assert.deepEqual(await w.configure('enable', { ...route, key }, sender), {})
  for (const extra of [
    { key: '' },
    { key: 'https://invalid.local' },
    { key: 1 },
    { key: 'x'.repeat(129) },
    { url: 'x' },
    { service: 'to@example.invalid' },
    { template: '../bad' },
    { to: 'other' },
    { accessToken: 'x' }
  ])
    assert.ok(!(await w.configure('enable', { ...route, key, ...extra })).ok)
  assert.ok(!(await w.configure('test', { key })).ok)
  assert.ok(!(await w.configure('enable', route)).ok)
  w.mail.denied = true
  assert.ok(!(await w.configure('enable', { ...route, key })).ok)
  w.mail.denied = false
  assert.deepEqual(w.mailbox, {})
  assert.ok((await w.configure('enable', { ...route, key })).ok)
  w.restart()
  await flush()
  assert.equal(w.mail.requests.length, 0)
  assert.ok((await w.configure('disable')).ok)
  assert.ok(!w.mail.grant && !w.mailbox.email?.enabled)
  assert.equal(w.mailbox.emailKey, key)
  assert.ok(!(await w.configure('test')).ok)
  w.mail.grant = true
  assert.ok((await w.configure('enable', route)).ok)
  const replacement = crypto.randomUUID()
  assert.ok((await w.configure('enable', { ...route, key: replacement })).ok)
  const sent = await w.configure('test')
  assert.equal(w.mail.requests.length, 1)
  const { url, options } = w.mail.requests[0]
  assert.equal(url, 'https://api.emailjs.com/api/v1.0/email/send')
  assert.deepEqual(
    [options.method, options.credentials, options.redirect, options.referrerPolicy, options.cache],
    ['POST', 'omit', 'error', 'no-referrer', 'no-store']
  )
  const body = JSON.parse(String(options.body))
  assert.deepEqual(Object.keys(body).sort(), ['service_id', 'template_id', 'template_params', 'user_id'])
  assert.deepEqual(Object.keys(body.template_params).sort(), ['message', 'title'])
  assert.equal(body.user_id, replacement)
  assert.equal(body.service_id, route.service)
  assert.equal(body.template_id, route.template)
  assert.match(body.template_params.title, /测试/)
  assert.equal(w.mailbox.email!.result, 'accepted')
  assert.ok(!JSON.stringify([w.state, w.mailbox.email, sent]).includes(replacement))
  w.mail.revoke()
  await flush()
  assert.equal(w.mailbox.email!.result, 'revoked')
  w.mail.grant = true
  assert.ok(!(await w.configure('test')).ok)
  assert.ok((await w.configure('clear')).ok)
  assert.deepEqual(Object.keys(w.mailbox), ['emailLimit'])
  assert.deepEqual(w.state, initial)
})
test('邮箱按 HTTP 与 OK 正文共同确认，对授权或配置错误停发，错误正文及原始异常永不回显', async () => {
  for (const [http, text, expected, stop] of [
    [200, 'OK', 'accepted'],
    [200, '"OK"', 'accepted'],
    [200, '', 'format'],
    [200, 'html', 'format'],
    [200, 'x'.repeat(2048), 'format'],
    [201, 'OK', 'format'],
    [400, '', 'invalid', true],
    [401, '', 'denied', true],
    [402, '', 'quota', true],
    [403, '', 'denied', true],
    [404, '', 'invalid', true],
    [412, '', 'denied', true],
    [422, '', 'invalid', true],
    [429, '', 'rate'],
    [502, '', 'server'],
    [0, '', 'network']
  ] as const) {
    const w = await withMail(),
      key = w.mailbox.emailKey!
    w.mail.respond = async () => {
      if (!http) throw Error(key)
      return new Response(http === 200 ? text : key, { status: http })
    }
    const answer = await w.configure('test')
    assert.equal(answer.ok, expected === 'accepted')
    assert.equal(answer.result, expected)
    assert.equal(w.mailbox.email!.result, expected)
    assert.ok(!JSON.stringify([answer, w.state, w.mailbox.email]).includes(key))
    assert.equal(w.mailbox.email!.enabled, !stop)
    if (stop) {
      w.restart()
      w.env.free = 2
      await w.start()
      await flush()
      assert.equal(w.mail.requests.length, 1)
      assert.equal(w.paid(), 1)
    }
  }
})
test('邮箱 6 秒取消请求，工作进程重启不重发，遵守本地限频和 Retry-After', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000000 })
  const w = await withMail()
  w.mail.respond = async (o) =>
    new Promise((_, reject) => o.signal!.addEventListener('abort', () => reject(Error())))
  const trial = w.configure('test')
  await flush()
  const signal = w.mail.requests[0].options.signal!
  assert.equal((await w.configure('test')).ok, false)
  t.mock.timers.tick(5999)
  assert.ok(!signal.aborted)
  t.mock.timers.tick(1)
  await trial
  assert.ok(signal.aborted)
  assert.equal(w.mailbox.email!.result, 'timeout')
  w.restart()
  w.fireAlarm('watch-guard')
  await flush()
  assert.equal(w.mail.requests.length, 1)
  w.mail.respond = async () => new Response(null, { status: 429, headers: { 'Retry-After': '120' } })
  await w.configure('test')
  t.mock.timers.tick(61000)
  assert.equal((await w.configure('test')).ok, false)
  assert.equal(w.mail.requests.length, 2)
  t.mock.timers.tick(60000)
  w.mail.respond = async () => new Response('OK')
  await w.configure('test')
  assert.equal(w.mail.requests.length, 3)
})
test('邮箱请求挂起不阻塞停止、提交和更换配置，迟到的失败回执不能改写新设置', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000000 })
  for (const op of ['enable', 'clear', 'disable', 'revoke']) {
    const w = await withMail()
    let resolve!: (r: Response) => void
    const pending = new Promise<Response>((f) => {
      resolve = f
    })
    w.mail.respond = () => pending
    const test = w.configure('test')
    await flush()
    await w.send('start', w.nonPaid('watch'))
    await w.send('pause')
    await w.send('stop')
    assert.equal(w.state.job!.phase, 'STOPPED')
    w.env.free = 2
    await w.send('autoScan')
    t.mock.timers.tick(1300)
    await w.start()
    await flush()
    assert.equal(w.state.job!.phase, 'VERIFYING')
    assert.equal(w.mail.requests.length, 2)
    if (op === 'revoke') w.mail.revoke()
    else await w.configure(op, op === 'enable' ? { ...route, key: crypto.randomUUID() } : {})
    await flush()
    assert.ok(w.mail.requests.every((r) => r.options.signal!.aborted))
    const next = structuredClone(w.mailbox)
    resolve(new Response('invalid', { status: 403 }))
    await test
    await flush()
    assert.deepEqual(w.mailbox, next)
    assert.equal(w.paid(), 1)
  }
})

test('邮箱只在保存命中后发送，拒绝猜测、渲染重放和已记录实例的二次提醒', async () => {
  for (const mode of ['watch', 'simulate', 'off']) {
    const w = mode === 'off' ? worker() : await withMail()
    w.env.free = 2
    w.env.failNote = true
    await w.send('start', w.nonPaid(mode === 'off' ? 'watch' : mode))
    await flush()
    assert.equal(w.state.job?.phase, 'READY')
    assert.equal(w.mail.requests.length, mode === 'watch' ? 1 : 0)
    if (mode !== 'watch') continue
    const r = w.mail.requests[0]
    assert.equal(r.phase, 'READY')
    assert.equal(r.job, w.state.job.id)
    const { title, message: content } = JSON.parse(String(r.options.body)).template_params
    assert.match(title, /匹配库存/)
    assert.match(content, /扩展未点选或创建/)
    assert.doesNotMatch(content, /已复核|无额外日费/)
    assert.equal(w.state.job.picked, undefined)
    assert.equal(w.state.job.source, undefined)
    for (const field of [
      w.state.job.id,
      w.state.job.account,
      w.state.job.sourceId,
      source.name,
      source.machine,
      host.id,
      w.mailbox.emailKey!
    ]) {
      if (field) assert.ok(!content.includes(field) && !title.includes(field))
    }
    w.restart()
    await w.send('autoScan')
    await w.send('changed', undefined, 2)
    w.fireAlarm('watch-next')
    await flush()
    assert.equal(w.mail.requests.length, 1)
  }
})
test('邮箱缺货监控不读配置，不增加业务写入或唤醒，退避和手动暂停停止静默', async () => {
  for (const enabled of [false, true]) {
    const w = enabled ? await withMail() : worker()
    const before = [w.mail.reads, w.mail.writes]
    assert.ok((await w.send('start', w.nonPaid('watch'))).ok)
    const writes = w.env.writes
    await w.send('changed', undefined, 2)
    assert.equal(w.env.writes, writes + 1)
    w.env.timeoutFirstRead = true
    await w.send('changed', undefined, 2)
    assert.equal(w.state.job!.phase, 'BACKOFF')
    await w.send('pause')
    assert.equal(w.state.job!.phase, 'PAUSED')
    w.closeTab(2)
    await flush()
    await w.send('stop')
    await flush()
    assert.deepEqual([w.mail.reads, w.mail.writes], before)
    assert.equal(w.mail.requests.length, 0)
    assert.equal(w.alarms.size, 0)
  }
})
test('邮箱只在首次持久化登录失效、异常、标签关闭及重启暂停时唤起', async () => {
  for (const issue of ['login', 'identity', 'closed', 'restart', 'interrupted', 'single']) {
    const w = await withMail()
    if (issue === 'login') w.mail.login = true
    await w.send('start', w.nonPaid(issue === 'single' ? 'simulate' : 'watch'))
    if (issue === 'identity') {
      w.env.otherAccount = true
      await w.send('changed', undefined, 2)
    }
    if (issue === 'closed') w.closeTab(2)
    if (issue === 'restart' || issue === 'interrupted') {
      if (issue === 'restart') w.env.session = false
      else w.state.job!.next = 0
      w.restart()
    }
    await flush()
    if (issue !== 'single') {
      assert.equal(w.state.job?.phase, issue === 'login' ? 'LOGIN_REQUIRED' : 'PAUSED', issue)
      assert.equal(w.mail.requests.length, 1, issue)
      assert.equal(w.mail.requests[0].phase, w.state.job!.phase)
      assert.match(String(w.mail.requests[0].options.body), issue === 'login' ? /重新登录/ : /已暂停/)
      w.closeTab(1)
      await flush()
      w.restart()
      await flush()
      assert.equal(w.mail.requests.length, 1)
    } else assert.equal(w.mail.requests.length, 0)
  }
})
test('邮箱在已点击和未获回执时区分提示，不泄露订单，回读失败重启只核对一次', async () => {
  for (const outcome of ['clicked', 'offline', 'restart', 'write']) {
    const w = await withMail()
    w.env.free = 2
    w.env.offline = outcome === 'offline'
    w.env.failVerify = outcome === 'restart'
    w.env.failWrite = outcome === 'write'
    await w.start()
    await flush()
    if (outcome === 'write') {
      assert.equal(w.paid(), 0)
      assert.ok(w.mail.requests.every((r) => r.phase === 'PAUSED'))
      continue
    }
    if (outcome === 'restart') {
      assert.equal(w.state.job!.phase, 'CONFIRMING')
      assert.equal(w.mail.requests.length, 0)
      w.env.failVerify = false
      w.restart()
      await flush()
    }
    assert.equal(w.mail.requests.length, 1, outcome)
    assert.equal(w.mail.requests[0].phase, 'VERIFYING')
    const data = JSON.parse(String(w.mail.requests[0].options.body)).template_params
    assert.match(data.message, outcome === 'clicked' ? /已点击创建和继续/ : /可能已经计费/)
    assert.doesNotMatch(data.title + data.message, /创建成功|迁移成功|已完成迁移|已受理|https:|@/)
    assert.ok(!data.message.includes(w.state.job!.sourceId) && !data.message.includes(w.state.job!.account))
    w.restart()
    await w.send('autoScan')
    assert.equal((await w.start()).ok, false)
    await w.send('review', '已核实抢到')
    await flush()
    assert.equal(w.paid(), 1)
    assert.equal(w.mail.requests.length, 1)
    assert.equal(w.state.job!.phase, 'RECORDED')
  }
})
test('邮箱异常不影响订单锁、任务结果或本地提醒', async () => {
  for (const issue of ['malformed', 'read', 'server', 'offline', 'timeout']) {
    const w = await withMail()
    w.env.free = 2
    if (issue === 'read') w.mail.fail = true
    else if (issue === 'malformed') w.mailbox.email!.next = -2
    else
      w.mail.respond = async (options) => {
        if (issue === 'offline') throw Error(w.mailbox.emailKey)
        if (issue === 'timeout')
          return new Promise((_, reject) => options.signal!.addEventListener('abort', () => reject(Error())))
        return new Response(null, { status: 503 })
      }
    await w.start()
    await flush()
    assert.equal(w.paid(), 1)
    assert.equal(w.state.job!.phase, 'VERIFYING')
    assert.match(w.env.notices.join(), /核对/)
    assert.ok(!JSON.stringify(w.state).includes(w.mailbox.emailKey!))
    assert.equal((await w.start()).ok, false)
    await w.configure('clear')
    assert.equal(w.paid(), 1)
  }
})

test('派发时刻限频，权限或落盘慢 1200 毫秒也不能连续发出两封', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000000 })
  for (const hook of ['beforePermission', 'beforeMailWrite'] as const) {
    const w = await withMail()
    w.mail[hook] = async () => {
      w.mail[hook] = async () => {}
      t.mock.timers.tick(1200)
    }
    const first = w.configure('test')
    const second = w.configure('test')
    const results = await Promise.all([first, second])
    assert.ok(results[0].ok)
    assert.deepEqual(w.mail.times, [w.mail.times[0]], hook + ' 真实派发 ' + JSON.stringify(w.mail.times))
    assert.equal(results[1].ok, false)
    t.mock.timers.tick(1100)
    assert.ok((await w.configure('test')).ok)
    assert.ok(w.mail.times[1] - w.mail.times[0] >= 1000)
  }
})

test('测试邮件服务拒绝时直接回信失败，不能依赖存储事件', async () => {
  const w = await withMail()
  w.mail.respond = async () => new Response('unexpected', { status: 503 })
  const reply = await w.configure('test')
  assert.equal(reply.ok, false, '503 回信 ' + JSON.stringify(reply))
  assert.equal(reply.result, 'server')
  assert.equal(reply.dispatched, true)
})

test('未通过校验的替换不能取消有效的在途邮件', async () => {
  const w = await withMail()
  let finish!: (r: Response) => void
  w.mail.respond = () =>
    new Promise<Response>((resolve) => {
      finish = resolve
    })
  const first = w.configure('test')
  await flush()
  assert.equal(
    (await w.configure('enable', { ...route, service: 'invalid@', key: crypto.randomUUID() })).ok,
    false
  )
  const aborted = w.mail.requests[0].options.signal!.aborted
  finish(new Response('OK'))
  await first
  assert.equal(aborted, false)
  assert.equal(w.mailbox.email!.result, 'accepted')
})

test('订单提醒仅等待余下的本地间隔，回执不阻塞审核，清除或改配置放弃未派发请求', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000000 })
  for (const op of ['keep', 'disable', 'replace', 'clear']) {
    const w = await withMail()
    assert.ok((await w.configure('test')).ok)
    t.mock.timers.tick(300)
    w.env.free = 2
    await w.start()
    await flush()
    assert.equal(w.state.job?.phase, 'VERIFYING')
    assert.equal(w.paid(), 1)
    if (op !== 'keep')
      await w.configure(
        op === 'replace' ? 'enable' : op,
        op === 'replace' ? { ...route, template: 'other' } : {}
      )
    t.mock.timers.tick(799)
    await flush()
    assert.equal(w.mail.requests.length, 1)
    t.mock.timers.tick(1)
    await flush()
    assert.equal(w.mail.requests.length, op === 'keep' ? 2 : 1, op)
    if (op === 'keep') {
      assert.equal(w.mail.times[1] - w.mail.times[0], 1100)
      assert.match(String(w.mail.requests[1].options.body), /请核对新实例/)
    }
    assert.equal((await w.start()).ok, false)
    assert.equal(w.paid(), 1)
  }
})

test('邮箱限频使用实际单调时间，系统时钟前跳或倒退不提前派发，重启和清除后仍冷却', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000000 })
  const w = await withMail()
  let mono = 1000
  w.mail.now = () => mono
  w.restart()
  await flush()
  await w.configure('test')
  t.mock.timers.setTime(30000000)
  assert.equal((await w.configure('test')).result, 'limited')
  mono += 1099
  t.mock.timers.setTime(222222)
  assert.equal((await w.configure('test')).dispatched, false)
  mono++
  assert.ok((await w.configure('test')).ok)
  w.restart()
  await flush()
  assert.equal((await w.configure('test')).result, 'limited')
  await w.configure('clear')
  w.restart()
  await flush()
  w.mail.grant = true
  assert.ok((await w.configure('enable', { ...route, key: crypto.randomUUID() })).ok)
  assert.equal((await w.configure('test')).result, 'limited')
  mono += 1100
  assert.equal((await w.configure('test')).result, 'accepted')
  assert.deepEqual(w.mail.times, [1000, 2100, 3200])
})

test('429 支持 HTTP 日期，换钥、清除和后台重启不绕开服务限流', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000000 })
  for (const [value, ms] of [
    [new Date(10093000).toUTCString(), 93000],
    ['invalid', 60000],
    ['0', 60000],
    ['121', 121000]
  ] as const) {
    t.mock.timers.setTime(10000000)
    const w = await withMail()
    w.mail.respond = async () => new Response(null, { status: 429, headers: { 'retry-after': value } })
    const reply = await w.configure('test')
    assert.ok(!reply.ok && reply.dispatched && reply.result === 'rate')
    await w.configure('enable', { ...route, key: crypto.randomUUID() })
    assert.equal((await w.configure('test')).result, 'rate')
    await w.configure('clear')
    w.restart()
    await flush()
    w.mail.grant = true
    await w.configure('enable', { ...route, key: crypto.randomUUID() })
    w.mail.respond = async () => new Response('OK')
    t.mock.timers.tick(ms - 1)
    assert.equal((await w.configure('test')).result, 'rate')
    t.mock.timers.tick(1)
    assert.ok((await w.configure('test')).ok)
    assert.equal(w.mail.requests.length, 2)
  }
})

test('邮箱并发编辑拒绝旧面板覆盖，失效撤权信号不取消新请求，取消后不误报成功', async () => {
  const w = await withMail()
  const old = w.mailbox.email!.stamp
  const [left, right] = await Promise.all([
    w.configure('enable', { ...route, service: 'left' }),
    w.configure('enable', { ...route, service: 'right' })
  ])
  assert.ok(left.ok && !right.ok)
  assert.equal(w.mailbox.email?.service, 'left')
  assert.equal((await w.configure('clear', { stamp: old })).ok, false)
  let end!: (r: Response) => void
  w.mail.respond = () =>
    new Promise<Response>((resolve) => {
      end = resolve
    })
  const r = w.configure('test')
  await flush()
  w.mail.changedGrant()
  await flush()
  assert.equal(w.mail.requests[0].options.signal!.aborted, false)
  w.mail.fail = true
  assert.equal((await w.configure('enable', { ...route, key: crypto.randomUUID() })).ok, false)
  w.mail.fail = false
  assert.equal(w.mail.requests[0].options.signal!.aborted, false)
  await w.configure('enable', { ...route, template: 'new' })
  assert.ok(w.mail.requests[0].options.signal!.aborted)
  end(new Response('OK'))
  const answer = await r
  assert.equal(answer.ok, false)
  assert.equal(answer.result, 'cancelled')
  assert.equal(answer.dispatched, true)
  assert.equal(w.mailbox.email!.result, 'ready')
})

test('工作进程在派发后无回执时退出，重启不重放并保留首个间隔', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000000 })
  const w = await withMail()
  w.mail.respond = () => new Promise<Response>(() => {})
  void w.configure('test')
  await flush()
  w.restart()
  w.mail.respond = async () => new Response('OK')
  await flush()
  assert.equal(w.mail.requests.length, 1)
  t.mock.timers.tick(1099)
  assert.equal((await w.configure('test')).result, 'limited')
  t.mock.timers.tick(1)
  assert.equal((await w.configure('test')).result, 'accepted')
  assert.equal(w.mail.requests.length, 2)
})

test('邮箱写尝试失败不派发，服务受理后写回执失败也不重复发信', async () => {
  const w = await withMail()
  let fail = 1
  w.mail.beforeMailWrite = async () => {
    if (--fail === 0) throw Error('bad storage')
  }
  const first = await w.configure('test')
  assert.equal(first.ok, false)
  assert.equal(first.dispatched, false)
  assert.equal(w.mail.requests.length, 0)
  fail = 2
  const second = await w.configure('test')
  assert.equal(second.result, 'accepted')
  assert.match(second.message!, /未能保存/)
  assert.equal(w.mailbox.email!.result, 'unknown')
  w.restart()
  await flush()
  assert.equal((await w.configure('test')).result, 'limited')
  assert.equal(w.mail.requests.length, 1)
})

test('草稿命令按接收顺序落盘，不读写整表；清除与业务状态同批保存，旧面板不得回写', async () => {
  const w = worker()
  await flush()
  const snapshot = structuredClone(w.state),
    before = w.env.reads
  const input = { account: list.account, sourceId: source.id, plan }
  w.env.holdDraft = true
  const left = w.send('draft', input)
  await w.selecting
  const right = w.send('draft', { ...input, plan: { ...plan, count: 8 } })
  await flush()
  assert.equal(w.env.draftWrites, 0)
  w.unblock()
  assert.ok((await left).ok && (await right).ok)
  assert.deepEqual(w.env.draft, { ...input, plan: { ...plan, count: 8 } })
  assert.equal(w.env.reads, before)
  assert.deepEqual(w.state, snapshot)
  assert.equal(w.env.writes, 0)
  const clearing = w.send('forget')
  const stale = w.send('draft', input)
  assert.ok((await clearing).ok)
  assert.equal((await stale).ok, false)
  assert.equal(w.env.draft, null)
  assert.equal(w.env.draftWrites, 2)
  assert.equal(w.env.writes, 1)
  w.restart()
  await flush()
  assert.equal((await w.send('draft', input, undefined, undefined, undefined, snapshot.revision)).ok, false)
  assert.equal(w.env.draft, null)
})

test('非法草稿和额外授权字段不能进入本机草稿或写入任务', async () => {
  const w = worker()
  const data = { account: list.account, sourceId: source.id, plan }
  for (const patch of [
    { account: 'x' },
    { sourceId: '1' },
    { spec: 22 },
    { plan: { ...plan, count: 0 } },
    { plan: { ...plan, permission: true } },
    { authorization: { scope: 'any' } }
  ]) {
    assert.equal((await w.send('draft', { ...data, ...patch })).ok, false)
  }
  assert.equal(w.env.draftWrites, 0)
  assert.equal(w.paid(), 0)
  assert.equal(w.env.writes, 0)
})

test('订单保护期间旧编辑、清除和其他草稿消息都不能修改提交证据', async () => {
  const w = worker()
  const revision = w.state.revision
  w.env.free = 2
  await w.start()
  const saved = structuredClone(w.state)
  assert.equal(saved.job?.phase, 'VERIFYING')
  const data = { account: list.account, sourceId: source.id, plan }
  assert.equal((await w.send('draft', data, undefined, undefined, undefined, revision)).ok, false)
  assert.equal((await w.send('forget')).ok, false)
  assert.ok((await w.send('draft', data)).ok)
  assert.deepEqual(w.state.job, saved.job)
  assert.equal(w.paid(), 1)
  assert.equal((await w.start()).ok, false)
})

test('浏览器重启不恢复旧页面绑定，待核对订单继续拦截重新提交', async () => {
  const w = worker()
  w.env.free = 2
  await w.start()
  await w.send('autoScan')
  const order = structuredClone(w.state.job)
  assert.ok(w.state.bind)
  w.env.session = false
  w.restart()
  await flush()
  assert.equal(w.state.bind, undefined)
  assert.deepEqual(w.state.job, order)
  assert.equal((await w.send('forget')).ok, false)
  assert.equal((await w.start()).ok, false)
  assert.equal(w.paid(), 1)
})

test('损坏的邮箱冷却记录先退避，独立恢复而不误发或影响任务', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 500000 })
  const w = await withMail()
  w.mailbox.emailLimit = { until: 'wrong', delay: 2 }
  w.restart()
  await flush()
  assert.equal((await w.configure('test')).result, 'rate')
  assert.equal(w.mail.requests.length, 0)
  await w.send('start', w.nonPaid('simulate'))
  assert.equal(w.state.job?.phase, 'READY')
  t.mock.timers.tick(60000)
  assert.ok((await w.configure('test')).ok)
  assert.equal(w.mail.requests.length, 1)
})

test('打开侧栏或点击时已有待提交导航，既不读旧行也不重刷，完成后自动恢复', async () => {
  for (const kind of ['pending', 'loading']) {
    const w = worker()
    w.env.tab = 1
    await w.send('autoScan')
    w.actions.length = 0
    w.env.movingList = kind
    const manual = await w.send('scan')
    assert.equal(manual.ok, true, kind)
    assert.equal(manual.waiting?.tab, 1)
    assert.equal(w.state.bind, undefined)
    const writes = w.env.writes
    const auto = await w.send('autoScan', manual.waiting)
    assert.equal(auto.waiting?.tab, 1)
    assert.deepEqual(w.actions, [])
    assert.equal(w.env.writes, writes)
    assert.equal(w.state.logs.length, 0)
    w.env.movingList = ''
    w.env.listKey = 'reloaded'
    w.env.list.sources[0].name = '新页面'
    assert.ok((await w.send('autoScan', auto.waiting)).ok)
    const result = w.state.bind as State['bind']
    assert.ok(result?.page.kind === 'list' && result.page.sources[0].name === '新页面')
    assert.deepEqual(w.actions, ['scanReady'])
  }
})
test('读页回信前才出现待提交导航，同网址旧页面不能作为新结果', async () => {
  const w = worker()
  w.env.tab = 1
  w.env.navigateOnRead = true
  const result = await w.send('autoScan')
  assert.equal(result.waiting?.tab, 1)
  assert.equal(w.state.bind, undefined)
  assert.equal(w.paid(), 0)
})
test('手动刷新导航等待 246 秒，提前释放队列，自动补读不再请求第二次刷新', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  for (const slowApi of [false, true]) {
    const w = worker()
    w.env.deferLoad = true
    w.env.delayReloadReply = slowApi
    const request = w.send('scan')
    await flush()
    t.mock.timers.tick(2200)
    await flush()
    const first = await Promise.race([request, Promise.resolve({} as Result)])
    assert.equal(first.waiting?.tab, 2)
    assert.equal(first.ok, true)
    assert.equal(w.state.bind, undefined)
    assert.equal(w.updates.size, 0)
    assert.ok((await w.send('clear')).ok)
    const second = await w.send('scan', first.waiting)
    assert.equal(second.waiting?.started, first.waiting?.started)
    assert.deepEqual(w.actions, ['reload'])
    t.mock.timers.tick(244000)
    w.unblock()
    w.complete()
    // 第二种情况在文档刚完成、自动跟随尚未回信时点了按钮。
    const result = await w.send(slowApi ? 'scan' : 'autoScan', second.waiting)
    assert.equal(result.ok, true)
    assert.equal((w.state.bind as State['bind'])?.page.documentKey, w.env.documentKey)
    assert.deepEqual(w.actions, ['reload', 'scanReady'])
    assert.equal(w.paid(), 0)
  }
})
test('慢刷新后来取消，旧文档或导航前的时间戳不能充当自动恢复结果', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  for (const mode of ['time', 'key']) {
    const w = worker()
    w.env.keepDocument = mode === 'key'
    w.env.deferLoad = true
    const request = w.send('scan')
    await flush()
    t.mock.timers.tick(2200)
    await flush()
    const waiting = (await Promise.race([request, Promise.resolve({} as Result)])).waiting
    assert.ok(waiting)
    w.complete()
    if (mode === 'time') w.env.cloneAge = 10000
    const result = await w.send('autoScan', waiting)
    assert.equal(result.ok, false)
    assert.equal(w.state.bind, undefined)
    assert.equal(w.paid(), 0)
  }
})

test('导航等候跨后台回收，账号不符不能让待核对订单失去保护', async () => {
  const w = worker()
  w.env.free = 2
  await w.start()
  const order = structuredClone(w.state.job)
  assert.ok(order && order.phase === 'VERIFYING')
  w.env.tab = 1
  await w.send('autoScan')
  w.env.movingList = 'pending'
  const { waiting } = await w.send('scan')
  assert.ok(waiting)
  assert.equal(w.state.bind, undefined)
  w.restart()
  await flush()
  w.env.listKey = 'other-document'
  w.env.movingList = ''
  w.env.list.account = 'c'.repeat(64)
  assert.equal((await w.send('autoScan', waiting)).ok, false)
  assert.deepEqual(w.state.job, order)
  assert.equal(w.state.bind, undefined)
  w.env.list.account = list.account
  assert.ok((await w.send('autoScan', waiting)).ok)
  assert.equal((w.state.bind as State['bind'])?.reviewFor, order.id)
  assert.equal((await w.send('forget')).ok, false)
  assert.equal((await w.start()).ok, false)
  assert.equal(w.paid(), 1)
})
test('首次打开即遇慢列表，收到等待结果不写入业务状态，切页后只读当前文档', async () => {
  const w = worker()
  w.env.tab = 1
  delete w.state.bind
  w.env.movingList = 'loading'
  const open = await w.send('autoScan')
  assert.equal(open.waiting?.tab, 1)
  assert.equal(w.env.writes, 0)
  assert.deepEqual(w.actions, [])
  w.env.tab = 2
  assert.equal((await w.send('autoScan', open.waiting)).ok, true)
  assert.equal((w.state.bind as State['bind'])?.tab, 2)
  assert.deepEqual(w.actions, ['scanReady'])
  assert.equal(w.paid(), 0)
})

const projectReleases = 'https://github.com/Violet2726/autodl-watch/releases'
function publish(version = '1.10.0') {
  const name = 'AutoDL-Watch-edge.zip'
  return {
    tag_name: 'v' + version,
    html_url: projectReleases + '/tag/v' + version,
    draft: false,
    prerelease: false,
    assets: [
      {
        name,
        state: 'uploaded',
        size: 90000,
        browser_download_url: projectReleases + '/download/v' + version + '/' + name
      }
    ],
    body: '## 更新内容\n- 改进读取\n- 示例第二条\n## 安装\n- 不采集此段'
  }
}
const resultJSON = (data: unknown) => Response.json(data)
test('正式数字版本按段比较，拒绝异常标签与损坏的本机记录', () => {
  assert.ok(compareVersion('1.10.0', { version: '1.9.9' }) > 0)
  assert.ok(compareVersion('1.9.9', { version: '1.10.0', version_name: '1.10.0 β2' }) < 0)
  assert.equal(compareVersion('1.7.0.0', { version: '1.7.0' }), 0)
  assert.ok(compareVersion('1.10.0', { version: '1.10.0', version_name: '1.10.0 β2' }) > 0)
  assert.ok(releaseVersion('65535.0.0.1'))
  for (const v of [
    '1.2',
    '1.3.0-beta',
    '1.3.0+1',
    '1.3.00',
    '1.3.1/',
    '1.3.2\n',
    '1.65536.0',
    '0.0.0',
    'v1.2.3',
    '1.2.3.4.5',
    null
  ])
    assert.equal(releaseVersion(v), false, String(v))
  for (const raw of [
    null,
    {},
    { auto: 1 },
    { auto: true, at: -1 },
    { auto: true, version: '1.2.0' },
    { auto: true, at: 1, version: '2.1.0', url: 'bad' },
    { auto: false, at: 1, error: 'constructor' },
    { auto: true, at: 1, version: '2.0.0', notes: 'x'.repeat(481) }
  ])
    assert.equal(updateSettings(raw), undefined)
  assert.deepEqual(updateSettings(undefined), { auto: true })
  assert.equal(updateDue({ auto: true, at: 1000 }, 500), false)
})
test('新安装默认自动检查一次，重启不重复；关闭后手动检查不会重开', async () => {
  const w = worker()
  w.mail.respond = async () => resultJSON(publish())
  assert.ok((await w.update('automatic')).ok)
  assert.equal(w.upgrade.saved?.auto, true)
  assert.equal(w.mail.requests.length, 1)
  w.restart()
  await w.update('automatic')
  assert.equal(w.mail.requests.length, 1)
  await w.update('disable')
  w.restart()
  await w.update('check')
  assert.equal(w.upgrade.saved?.auto, false)
  assert.equal(w.mail.requests.length, 2)
  assert.equal(w.env.writes, 0)
})
test('明确关闭后自动检查静默，手动查询不订阅，只向本项目发无凭据 GET，不能自选地址', async () => {
  const w = worker()
  const initial = structuredClone(w.state)
  w.upgrade.saved = { auto: false }
  await w.update('automatic')
  assert.equal(w.mail.requests.length, 0)
  assert.equal(w.upgrade.writes, 0)
  for (const sender of [
    { frameId: 3 },
    { documentLifecycle: 'cached' },
    { id: 'foreign' },
    { url: SITE + LIST, tab: { id: 1 } }
  ]) {
    assert.equal((await w.update('check', {}, sender)).ok, undefined)
  }
  assert.equal((await w.update('check', { url: 'https://invalid.example/' })).ok, false)
  assert.equal((await w.update('external')).ok, false)
  assert.equal(w.mail.requests.length, 0)
  w.mail.respond = async () => resultJSON(publish())
  assert.ok((await w.update('check')).ok)
  assert.equal(w.upgrade.saved?.auto, false)
  assert.equal(w.upgrade.saved?.notes, '改进读取\n示例第二条')
  assert.equal(w.mail.requests.length, 1)
  const r = w.mail.requests[0]
  assert.equal(r.url, 'https://api.github.com/repos/Violet2726/autodl-watch/releases/latest')
  assert.deepEqual(Object.keys(r.options).sort(), [
    'cache',
    'credentials',
    'method',
    'redirect',
    'referrerPolicy',
    'signal'
  ])
  assert.deepEqual(
    [r.options.method, r.options.cache, r.options.credentials, r.options.redirect, r.options.referrerPolicy],
    ['GET', 'no-store', 'omit', 'error', 'no-referrer']
  )
  assert.equal(w.upgrade.reloads, 0)
  assert.deepEqual(w.upgrade.downloads, [])
  assert.deepEqual(w.state, initial)
  assert.deepEqual(w.mailbox, {})
  assert.equal(w.env.writes, 0)
})
test('同一安装多面板同时开启仅查一次，后台重启保持完整间隔，手动可立即复查', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const w = worker()
  let finish!: (v: Response) => void
  w.mail.respond = () => new Promise((resolve) => (finish = resolve))
  const first = w.update('enable'),
    other = w.update('automatic'),
    manual = w.update('check')
  await flush()
  assert.equal(w.mail.requests.length, 1)
  finish(resultJSON(publish()))
  assert.ok((await Promise.all([first, other, manual])).every((r) => r.ok))
  assert.equal(w.upgrade.writes, 2)
  assert.ok(w.upgrade.saved?.auto)
  w.restart()
  t.mock.timers.tick(86399999)
  await w.update('automatic')
  assert.equal(w.mail.requests.length, 1)
  w.mail.respond = async () => resultJSON(publish())
  t.mock.timers.tick(1)
  await w.update('automatic')
  assert.equal(w.mail.requests.length, 2)
  await w.update('check')
  assert.equal(w.mail.requests.length, 3)
  await w.update('disable')
  t.mock.timers.tick(86400000)
  await w.update('automatic')
  assert.equal(w.mail.requests.length, 3)
  assert.equal(w.upgrade.saved?.auto, false)
  assert.equal(w.alarms.size, 0)
})
test('异源发布、缺安装包、预发布、重复或异常资源均不提供升级', async () => {
  const w = worker()
  const release = publish(),
    file = release.assets[0]
  for (const data of [
    null,
    [],
    { ...release, draft: true },
    { ...release, prerelease: true },
    { ...release, tag_name: 'v2.1.0-beta' },
    { ...release, html_url: release.html_url + '?url=bad' },
    ...[
      [],
      [file, file],
      [{ ...file, state: 'open' }],
      [{ ...file, size: 0 }],
      [{ ...file, name: 'AutoDL-Watch-source.zip' }],
      [{ ...file, browser_download_url: 'https://invalid.example/' }],
      [{ ...file, browser_download_url: file.browser_download_url + '?x=1' }]
    ].map((assets) => ({ ...release, assets }))
  ]) {
    w.mail.respond = async () => resultJSON(data)
    assert.equal((await w.update('check')).ok, false)
    assert.equal(w.upgrade.saved?.error, 'unavailable')
    assert.equal((await w.update('download', { version: '1.10.0' })).ok, false)
  }
  assert.deepEqual(w.upgrade.downloads, [])
})
test('只下载本次查到的更高正式版本，过期、回拨、更换版本或修订号不符时拒绝重载', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const w = worker()
  for (const version of ['1.5.1', '1.7.0', '1.7.0.0', '1.10.0']) {
    w.mail.respond = async () => resultJSON(publish(version))
    assert.ok((await w.update('check')).ok)
    assert.equal((await w.update('download', { version })).ok, version === '1.10.0')
    assert.equal((await w.update('reload', { version, revision: 123 })).ok, false)
  }
  assert.deepEqual(w.upgrade.downloads, [projectReleases + '/download/v1.10.0/AutoDL-Watch-edge.zip'])
  assert.equal(w.upgrade.reloads, 0)
  assert.ok((await w.update('reload', { version: '1.10.0' })).ok)
  for (const version of ['1.11.0', '1.10.0/../../other']) {
    assert.equal((await w.update('reload', { version })).ok, false)
  }
  t.mock.timers.setTime(99000)
  assert.equal((await w.update('reload', { version: '1.10.0' })).ok, false)
  t.mock.timers.setTime(100000 + 86400000)
  assert.equal((await w.update('download', { version: '1.10.0' })).ok, false)
  assert.equal(w.upgrade.reloads, 1)
})
test('检查不会拖住任务。关闭、启动监控均取消在途检查，迟到回信不能覆盖设置', async () => {
  for (const op of ['disable', 'start']) {
    const w = worker()
    let finish!: (v: Response) => void
    w.mail.respond = () => new Promise((resolve) => (finish = resolve))
    const inflight = w.update('enable')
    await flush()
    if (op === 'disable') await w.update('disable')
    else {
      await w.start()
      assert.equal(w.state.job?.phase, 'MONITORING')
      await w.send('stop')
    }
    assert.equal(w.mail.requests[0].options.signal?.aborted, true)
    finish(resultJSON(publish()))
    assert.equal((await inflight).ok, false)
    assert.equal(w.upgrade.saved?.version, undefined)
    assert.equal(w.upgrade.saved?.auto, op !== 'disable')
    assert.equal(w.paid(), 0)
  }
})
test('运行、暂停、待核对订单及其与模拟并存均阻止检查、下载和重载', async () => {
  for (const phase of ['running', 'paused', 'locked', 'pending']) {
    const w = worker()
    const version = '1.10.0'
    w.upgrade.saved = { auto: true, version, at: Date.now() }
    if (['pending', 'locked'].includes(phase)) w.env.free = 2
    await w.start()
    if (phase === 'paused') await w.send('pause')
    if (phase === 'pending') {
      await w.send('autoScan')
      await w.send('start', w.nonPaid('simulate'))
      assert.ok(w.state.pendingOrder)
    }
    const snapshot = structuredClone(w.state)
    const writes = w.env.writes
    for (const op of ['check', 'automatic', 'enable', 'download', 'reload']) {
      const r = await w.update(op, ['download', 'reload'].includes(op) ? { version } : {})
      assert.equal(r.ok, false, phase + '/' + op)
    }
    assert.deepEqual(w.state, snapshot)
    assert.equal(w.env.writes, writes)
    assert.equal(w.mail.requests.length, 0)
    assert.equal(w.upgrade.reloads, 0)
    assert.equal(w.upgrade.downloads.length, 0)
    assert.equal(w.paid(), ['locked', 'pending'].includes(phase) ? 1 : 0)
  }
})
test('更新限流、断网、超时、异常响应或存储失败不影响原任务，也不直接重试', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 2000000 })
  const w = worker(),
    state = structuredClone(w.state)
  w.mail.respond = async () =>
    new Response('hidden detail', { status: 429, headers: { 'retry-after': '120' } })
  assert.equal((await w.update('enable')).ok, false)
  assert.equal(w.upgrade.saved?.error, 'rate')
  w.restart()
  t.mock.timers.tick(119999)
  assert.equal((await w.update('check')).ok, false)
  assert.equal(w.mail.requests.length, 1)
  t.mock.timers.tick(1)
  w.mail.respond = async () => {
    throw Error('hidden detail')
  }
  assert.equal((await w.update('check')).ok, false)
  assert.equal(w.upgrade.saved?.error, 'network')
  w.mail.respond = ({ signal }) =>
    new Promise((_, reject) => signal?.addEventListener('abort', () => reject(Error())))
  const pending = w.update('check')
  await flush()
  t.mock.timers.tick(8000)
  assert.equal((await pending).ok, false)
  assert.equal(w.upgrade.saved?.error, 'timeout')
  await w.update('automatic')
  assert.equal(w.mail.requests.length, 3)
  for (const r of [
    new Response('oops', { status: 503 }),
    new Response('[]'),
    new Response('{', { headers: { 'content-type': 'application/json' } }),
    resultJSON({ ...publish(), body: 'x'.repeat(132000) })
  ]) {
    w.mail.respond = async () => r
    assert.equal((await w.update('check')).ok, false)
    assert.equal(w.upgrade.saved?.error, 'unavailable')
  }
  assert.ok(!JSON.stringify(w.upgrade.saved).includes('hidden detail'))
  w.upgrade.fail = true
  const total = w.mail.requests.length
  assert.equal((await w.update('check')).ok, false)
  assert.equal(w.mail.requests.length, total)
  assert.deepEqual(w.state, state)
  assert.equal(w.env.writes, 0)
})

test('其他侧栏订阅共享手动查询，回执写入失败或中途重启均不会立刻重发', async () => {
  const w = worker()
  let release!: (r: Response) => void
  w.mail.respond = () => new Promise((resolve) => (release = resolve))
  w.upgrade.saved = { auto: false }
  const manual = w.update('check')
  await flush()
  const enabling = w.update('enable')
  await flush()
  assert.equal(w.mail.requests.length, 1)
  assert.equal(w.upgrade.saved?.auto, true)
  release(resultJSON(publish()))
  assert.ok((await Promise.all([manual, enabling])).every((r) => r.ok))
  assert.equal(w.upgrade.saved?.version, '1.10.0')
  assert.ok(w.upgrade.saved?.auto)
  const next = w.update('check')
  await flush()
  w.upgrade.fail = true
  release(resultJSON(publish('1.11.0')))
  assert.equal((await next).ok, false)
  assert.equal(w.upgrade.saved?.error, 'interrupted')
  w.upgrade.fail = false
  w.restart()
  await flush()
  assert.ok((await w.update('automatic')).ok)
  assert.equal(w.mail.requests.length, 2)
  assert.equal(w.env.writes, 0)
  assert.equal(w.upgrade.reloads, 0)
})
test('更新仅保存限长的公开摘要，不携带发布者、任意链接字段和服务端错误', async () => {
  const w = worker()
  const long = '测试'.repeat(98)
  const raw = {
    ...publish(),
    author: { login: 'not-cached' },
    body: ['## 更新', '- ' + long, '- **第二条**', '- 第三条', '- not-cached'].join('\n'),
    url: 'not-cached'
  }
  w.mail.respond = async () => resultJSON(raw)
  assert.equal((await w.update('check')).ok, true)
  assert.equal(w.upgrade.saved?.notes?.split('\n').length, 3)
  assert.equal(w.upgrade.saved?.notes?.split('\n')[0].length, 150)
  assert.ok(w.upgrade.saved?.notes?.includes('第二条'))
  assert.ok(!JSON.stringify(w.upgrade.saved).includes('not-cached'))
  assert.deepEqual(Object.keys(w.upgrade.saved!).sort(), ['at', 'auto', 'notes', 'version'])
  w.mail.respond = async () => new Response('not-cached', { status: 503 })
  const r = await w.update('check')
  assert.equal(r.ok, false)
  assert.ok(!JSON.stringify([r, w.upgrade.saved]).includes('not-cached'))
  assert.ok(!w.upgrade.saved?.version)
  assert.equal((await w.update('reload', { version: '1.10.0' })).ok, false)
  assert.equal(w.upgrade.reloads, 0)
})

test('创建后迟到的库存提示只能补充本单核对说明，不改锁、不重提、不覆盖确认结果', async () => {
  const w = worker()
  w.env.free = 2
  await w.start()
  const before = structuredClone(w.state.job!)
  assert.equal(before.phase, 'VERIFYING')
  for (const sender of [
    { frameId: 1 }, { id: 'alien' }, { documentLifecycle: 'cached' }, { url: SITE + LIST },
    { url: SITE + CLONE + '?id=' + target.id }, { tab: { id: 3 } }
  ]) assert.ok(!(await w.reportOrder('stock', sender)))
  assert.ok(!(await w.reportOrder('stock', {}, 'other')))
  assert.ok(!(await w.reportOrder('text-not-accepted')))
  assert.deepEqual(w.state.job, before)
  assert.equal(await w.reportOrder('stock'), true)
  assert.match(w.state.job!.reason, /已被占用.*锁定/)
  const notice = structuredClone(w.state.job!)
  assert.deepEqual(notice, { ...before, reason: notice.reason, lastError: notice.lastError })
  const writes = w.env.writes
  assert.equal(await w.reportOrder('stock'), false)
  assert.equal(w.env.writes, writes)
  w.restart()
  assert.equal((await w.send('resume')).ok, false)
  assert.equal((await w.start()).ok, false)
  assert.equal(w.state.job!.phase, 'VERIFYING')
  assert.ok((await w.send('review', '已核实抢到')).ok)
  assert.equal(await w.reportOrder('stock'), false)
  assert.equal(w.state.job!.phase, 'RECORDED')
  assert.equal(w.paid(), 1)
})

test('悬浮窗只发最小摘要，位置跟随本任务，更新复用监听，不修改授权或每轮写偏好', async (t) => {
  t.mock.timers.enable({ apis: ['Date','setTimeout'], now:100000 })
  const w = worker()
  w.floating.url = SITE + CLONE + '?id=' + source.id
  assert.equal((await w.send('float',7)).ok,false)
  await w.start()
  assert.equal(w.floating.payloads.length,0)
  const original = structuredClone(w.state.job)
  assert.equal((await w.send('float',8)).ok,false)
  assert.equal((await w.send('float',7)).ok,true)
  const view = w.floating.payloads.at(-1) as object
  assert.deepEqual(Object.keys(view).sort(),['checks','count','folded','job','last','mode','model','phase','x','y'])
  assert.doesNotMatch(JSON.stringify(view),new RegExp(source.id+'|'+list.account+'|authorization|emailKey'))
  assert.deepEqual(w.state.job,original)
  assert.equal(w.floating.writes,1)
  const pos = {x:0.33,y:0.81,folded:true}
  for (const invalid of [null,{}, {...pos,x:-1},{...pos,y:Infinity},{...pos,folded:'0'}])
    assert.equal((await w.mini('layout',invalid)).ok,false)
  assert.ok((await w.mini('layout',pos)).ok)
  assert.equal(w.floating.writes,2)
  const before = w.actions.filter(k=>k==='mini').length
  t.mock.timers.tick(1000)
  await w.send('due',w.env.armed,2)
  assert.equal(w.actions.filter(k=>k==='mini').length,before)
  assert.equal(w.floating.writes,2)
  assert.equal((w.floating.payloads.at(-1) as {checks:number}).checks,2)
  w.restart()
  await flush()
  const restored = w.floating.payloads.at(-1) as typeof pos
  assert.deepEqual([restored.x,restored.y,restored.folded],[pos.x,pos.y,true])
  assert.equal((await w.mini('pause')).ok,true)
  assert.equal(w.state.job?.phase,'PAUSED')
  assert.equal((await w.mini('open')).ok,true)
  assert.equal(w.floating.opened,1)
  assert.equal(w.floating.saved,null)
  assert.deepEqual(w.state.job?.authorization,original?.authorization)
  assert.equal(w.paid(),0)
})
test('悬浮窗拒绝错误标签、其他来源、伪造任务和付费命令，已锁定订单不能暂停或清除', async () => {
  const w = worker()
  w.floating.url = SITE + CLONE + '?id=' + source.id
  await w.start()
  assert.ok((await w.send('float',7)).ok)
  for (const fields of [
    {id:'other'}, {tab:{id:3}}, {url:SITE+LIST}, {frameId:1}, {documentLifecycle:'cached'},
    {url:SITE+CLONE+'?id='+target.id}
  ]) assert.ok(!(await w.mini('pause',undefined,fields)).ok)
  assert.ok(!(await w.mini('pause',undefined,{},'unbound')).ok)
  for(const op of ['start','resume','review','stop','confirmOnce','test','forget','download','reload','enable'])
    assert.ok(!(await w.mini(op)).ok)
  assert.equal(w.state.job!.phase,'MONITORING')
  assert.equal(w.paid(),0)
  w.env.free=2
  await w.send('changed',undefined,2)
  assert.equal(w.state.job!.phase,'VERIFYING')
  const saved = structuredClone(w.state.job)
  assert.equal((await w.mini('pause')).ok,false)
  assert.equal((await w.send('forget')).ok,false)
  assert.deepEqual(w.state.job,saved)
  assert.equal(w.paid(),1)
})
test('悬浮窗挂载或保存失败不改变监控，隐藏不停止，正式停止后清理位置',async()=>{
  const w=worker()
  w.floating.url=SITE+CLONE+'?id='+source.id
  await w.send('start',w.nonPaid('watch'))
  const original=structuredClone(w.state.job)
  w.floating.show=false
  assert.equal((await w.send('float',7)).ok,false)
  w.floating.show=true
  w.floating.fail=true
  assert.equal((await w.send('float',7)).ok,false)
  w.floating.fail=false
  assert.ok((await w.send('float',7)).ok)
  assert.ok((await w.mini('hide')).ok)
  assert.deepEqual(w.state.job,original)
  assert.equal(w.floating.saved,null)
  assert.ok((await w.send('float',7)).ok)
  await w.send('stop')
  assert.equal(w.floating.saved,null)
  assert.equal(w.paid(),0)
})

test('悬浮暂停可中断点选，结束后没有创建命令或残留页面监听', async () => {
  const w = worker()
  w.floating.url = SITE + CLONE + '?id=' + source.id
  await w.start()
  assert.ok((await w.send('float', 7)).ok)
  w.env.hold = true
  w.env.free = 2
  const from = w.targets.length
  const hit = w.send('changed', undefined, 2)
  await w.selecting
  await flush()
  const calls = w.targets.slice(from).map(([key]) => key)
  assert.deepEqual(calls, ['inspect', 'select'])
  const paused = w.mini('pause')
  await hit
  assert.ok((await paused).ok)
  const interrupted = w.targets.slice(from).filter(([key]) => key === 'cancel').map(([,tab]) => tab)
  assert.deepEqual(interrupted,[2])
  assert.equal(w.state.job!.phase,'PAUSED')
  assert.equal(w.state.job!.attempted,undefined)
  assert.equal(w.updates.size,0)
  assert.equal(w.paid(),0)
})

test('非本任务或不在前台的标签不能打开悬浮窗，迟到的操作不影响下一单', async () => {
  const w = worker()
  await w.start()
  const original = w.state.job!.id
  w.floating.url = SITE+CLONE+'?id='+target.id
  assert.equal((await w.send('float',7)).ok,false)
  w.floating.url = SITE+CLONE+'?id='+source.id
  w.env.tab = 1
  assert.equal((await w.send('float',7)).ok,false)
  w.env.tab = 2
  assert.ok((await w.send('float',7)).ok)
  await w.send('stop')
  await w.send('autoScan')
  await w.start()
  assert.notEqual(w.state.job!.id,original)
  assert.ok(!(await w.mini('pause', undefined, {}, original)).ok)
  assert.equal(w.state.job!.phase,'MONITORING')
  assert.equal(w.paid(),0)
})

test('克隆页接管遇到旧列表脚本断连时只读下一份清单，全部断连时仅补开一次', async () => {
  for (const mode of ['simulate', 'watch', 'once']) {
    for (const all of [false, true]) {
      const w = worker()
      w.env.filtered = true
      w.env.missingReaders = all ? [4, 1] : [4]
      const result = await w.send('start', mode === 'once' ? w.request() : w.nonPaid(mode))
      assert.equal(result.ok,true)
      assert.equal(w.state.job?.listTab,mode==='watch' ? -1 : all ? 8 : 1)
      assert.equal(w.actions.filter(ac => ac === 'openList').length, Number(all && mode!=='watch'))
      assert.equal(w.paid(),0)
      assert.ok(!w.actions.includes('reloadList'))
      if(mode !== 'simulate') await w.send('stop')
    }
  }
})

test('清单返回身份错误不能被当作断线跳过，已绑定任务也不改用其他来源', async () => {
  const w = worker()
  w.env.staleReader = true
  assert.equal((await w.start()).ok,false)
  assert.equal(w.state.job,undefined)
  assert.ok(!w.actions.includes('openList'))
  w.env.staleReader = false
  await w.start()
  w.env.missingReaders = [1]
  w.env.free = 2
  await w.send('changed',undefined,2)
  assert.equal(w.state.job!.phase,'VERIFYING')
  assert.equal(w.state.job!.listTab,1)
  assert.ok(!w.actions.includes('openList'))
  assert.equal(w.paid(),1)
})

test('后台清单再次报告加载只复读同一文档一次，变化或再次中断不切换清单、不重放选机', async (t) => {
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000})
  for(const issue of ['same','repeat','new','other','disconnect'] as const) {
    const w=worker()
    w.env.listSignal=issue
    const r=await w.start()
    assert.equal(r.ok,issue==='same',issue)
    assert.equal(w.targets.filter(([op,id])=>op==='scan' && id===1).length,2)
    assert.ok(!w.actions.some((x)=>['openList','select','confirmOnce','reloadList'].includes(x)))
    assert.equal(w.updates.size,0)
    if (r.ok) await w.send('stop')
  }
})

test('同文档从列表进入克隆页，库存变化、暂停与打开侧栏均按浏览器当前地址处理', async () => {
  const w = worker()
  const url = SITE + CLONE + '?id=' + source.id
  w.floating.url = w.env.currentPage = url
  w.env.sourceDocument = SITE + LIST
  await w.send('start', w.nonPaid('watch'))
  const sender = { url: SITE + LIST, origin: SITE, tab: { id: 2, active: true, windowId: 7, url } }
  assert.equal((await w.send('float', 7)).ok, true)
  for (const wrong of [
    { ...sender, tab: { ...sender.tab, url: SITE + LIST } },
    { ...sender, tab: { ...sender.tab, pendingUrl: SITE + LIST } },
    { ...sender, origin: 'https://example.org' },
    { ...sender, url: 'https://example.org/' },
    { ...sender, frameId: 1 },
    { ...sender, documentLifecycle: 'cached' }
  ]) {
    assert.ok(!(await w.mini('pause', undefined, wrong)).ok)
    assert.ok(!(await w.mini('open', undefined, wrong)).ok)
  }
  assert.equal(w.floating.opened, 0)
  assert.equal(w.state.job!.phase, 'MONITORING')
  assert.equal((await w.mini('pause', undefined, sender)).ok, true)
  assert.equal(w.state.job!.phase, 'PAUSED')
  assert.equal((await w.mini('open', undefined, sender)).ok, true)
  assert.equal(w.floating.opened, 1)
  assert.equal(w.floating.saved, null)
  await w.send('resume')
  w.env.free = 2
  w.env.currentPage = SITE + LIST
  await w.send('changed', undefined, 2)
  assert.notEqual(w.state.job!.phase, 'READY')
  w.env.currentPage = url
  await w.send('changed', undefined, 2)
  assert.equal(w.state.job!.phase, 'READY')
  assert.equal(w.env.notices.filter((n) => n === '发现匹配库存').length, 1)
  assert.equal(w.paid(), 0)
})

test('旧地址不能覆盖当前来源。切换路由后订单提示只能登记在本次锁下', async () => {
  const w = worker()
  w.env.free = 2
  await w.start()
  const send = (id: string) => w.reportOrder('stock', { url: SITE + LIST,
    tab: { id: 2, url: SITE + CLONE + '?id=' + id } })
  assert.ok(!(await send(target.id)))
  assert.equal(await send(source.id), true)
  assert.equal(w.state.job!.phase, 'VERIFYING')
  assert.equal(w.paid(), 1)
})

test('已选好型号和卡数的旧选机页优先原地获取新表，三个模式都不重载或重做筛选', async () => {
  for (const mode of ['simulate', 'watch', 'once']) {
    const w = worker()
    w.env.cloneAge = 30000
    w.env.free = 2
    w.env.nativeRefresh = true
    await w.send('start', mode === 'once' ? w.request() : w.nonPaid(mode))
    assert.equal(w.state.job!.phase, mode === 'once' ? 'VERIFYING' : 'READY', w.state.job!.reason)
    assert.equal(w.actions.filter((op) => op === 'reloadCheck').length, 1)
    assert.ok(!w.actions.includes('configure') && !w.actions.includes('reload'))
    assert.equal(w.paid(), Number(mode === 'once'))
  }
})

test('模拟与抢卡共用试选。相同输入下到提交准备为止的指令序列相同', async () => {
  for (const age of [0,30000]) {
    const traces = []
    for (const mode of ['simulate','once']) {
      const w = worker()
      w.env.listAge = age
      w.env.free=2
      w.env.hold=true
      const work = mode==='once' ? w.start() : w.send('start',w.nonPaid(mode))
      await w.selecting
      await flush()
      assert.equal(w.actions.includes('openList'),false)
      assert.equal(w.env.hovers, 0)
      assert.equal(w.paid(),0)
      w.unblock()
      await work
      assert.equal(w.state.job!.phase,mode==='once'?'VERIFYING':'READY',w.state.job!.reason)
      assert.equal(w.paid(),Number(mode==='once'))
      assert.equal(w.actions.at(-1),mode==='once'?'confirmOnce':'recheck')
      traces.push(w.actions.slice(0,-1))
    }
    assert.deepEqual(traces[0],traces[1])
  }
})

test('提前到货后掉卡沿用既定刷新时间，真实错误才退避', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const w = worker()
  await w.start()
  const due = w.env.armed
  t.mock.timers.tick(650)
  w.env.free = 2
  w.env.failSelection = true
  await w.send('changed', null, 2)
  assert.equal(w.state.job!.next, due)
  assert.equal(w.state.job!.errors, 0)
  assert.equal(w.paid(), 0)
  w.env.failSelection = false
  w.mail.login = true
  await w.send('changed', null, 2)
  assert.equal(w.state.job!.phase, 'LOGIN_REQUIRED')
  assert.equal(w.paid(), 0)
})

test('手动暂停超过 25 秒再继续，官网刷新按钮可用时只更新库存，不重载整页', async (t) => {
  t.mock.timers.enable({apis: ['Date','setTimeout'], now: 100000})
  const w = worker()
  w.env.nativeRefresh = true
  await w.send('start', {...w.nonPaid('simulate'), permission:true})
  await w.send('pause')
  t.mock.timers.tick(30000)
  w.env.cloneAge = 30000
  const start = w.actions.length
  await w.send('resume')
  assert.equal(w.state.job?.phase, 'MONITORING')
  assert.equal(w.state.job?.checks, 2)
  assert.equal(w.env.inventoryAt, Date.now())
  assert.deepEqual(w.actions.slice(start), ['reloadCheck', 'listen'])
  assert.equal(w.env.hovers, 0)
})

test('官网有刷新控件时，退避到期和单轮过期继续都不重载整页', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  for (const wait of [true, false]) {
    const w = worker()
    w.env.nativeRefresh = true
    w.env.timeoutFirstRead = true
    await w.send('start', { ...w.nonPaid('simulate'), permission: wait })
    const j = w.state.job!
    assert.equal(j.phase, wait ? 'BACKOFF' : 'PAUSED')
    const start = w.actions.length
    if (wait) {
      t.mock.timers.tick(j.next - Date.now())
      w.fireAlarm('watch-next')
      await flush()
    } else {
      w.env.free = 2
      await w.send('resume')
    }
    assert.deepEqual(w.actions.slice(start), wait ? ['reloadCheck', 'listen'] : ['reloadCheck', 'select', 'recheck'])
    assert.equal(w.state.job!.phase, wait ? 'MONITORING' : 'READY')
    assert.equal(w.state.job!.errors, 0)
    assert.equal(w.env.inventoryAt, Date.now())
    assert.equal(w.env.hovers, 0)
    assert.equal(w.paid(), 0)
  }
})

test('回读锁后导航、冻结、标签关闭或用户停止，不派发也不保留不存在的订单', async () => {
  for (const reason of ['pendingClone', 'loading', 'lost', 'frozenClone', 'stop'] as const) {
    const w = worker()
    w.env.free = 2
    w.env.holdFinalTab = true
    const started = w.start()
    await w.selecting
    assert.ok(w.state.job!.attempted)
    if (reason !== 'stop') w.env[reason] = true
    const stop = reason === 'stop' ? w.send('stop') : undefined
    w.unblock()
    await Promise.all([started, stop])
    assert.equal(w.paid(), 0, reason)
    assert.equal(w.state.job!.phase, stop ? 'STOPPED' : 'PAUSED', reason)
    assert.equal(w.state.job!.attempted, undefined)
    assert.equal(w.state.job!.picked, undefined)
    w.restart()
    await w.send('autoScan')
    assert.equal(w.state.job!.attempted, undefined)
    assert.equal(w.paid(), 0)
  }
})

test('模拟和单次抢卡不查询活动窗口，也不激活窗口', async () => {
  for (const mode of ['simulate', 'once']) {
    const w = worker()
    w.env.free = 2
    await w.send('start', mode === 'once' ? w.request() : w.nonPaid(mode))
    assert.equal(w.state.job!.phase, mode === 'once' ? 'VERIFYING' : 'READY')
    assert.equal(w.env.windows + w.env.activations, 0)
    assert.equal(w.paid(), Number(mode === 'once'))
  }
})

test('未派发后若无法保存暂停，按仍在盘上的锁恢复，不能再次创建', async () => {
  const w = worker()
  w.env.holdFinalTab = true
  w.env.free = 2
  const started = w.start()
  await w.selecting
  const at = w.state.job!.attempted
  assert.ok(at)
  w.env.failPause = true
  w.env.pendingClone = true
  w.unblock()
  await started
  assert.equal(w.state.job!.attempted, at)
  w.restart()
  await w.send('autoScan')
  assert.equal(w.state.job!.phase, 'VERIFYING')
  assert.equal((await w.start()).ok, false)
  assert.equal(w.paid(), 0)
})
