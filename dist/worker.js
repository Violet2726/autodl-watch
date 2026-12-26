"use strict";
(() => {
  // src/domain.ts
  var SITE = "https://www.autodl.com";
  var LIST = "/console/instance/list";
  var CLONE = "/cloneInstance";
  var MIN_REFRESH_SECONDS = 0.1;
  var instancePattern = /^[a-z0-9]{10}-[a-z0-9]{8}$/;
  var Fault = class extends Error {
    constructor(kind, message) {
      super(message);
      this.kind = kind;
    }
    kind;
  };
  function check(ok, message, kind = "网页") {
    if (!ok) throw new Fault(kind, message);
  }
  var defaults = {
    models: [],
    count: 1,
    region: "",
    billing: "按量计费",
    copy: false,
    minExpand: 0,
    cuda: "13.0",
    driver: "",
    interval: 1,
    minutes: 120,
    failures: 5,
    extraPage: false
  };
  var busy = (j) => !!j && ["PRECHECK", "NAVIGATING", "MONITORING", "MATCH_FOUND", "VALIDATING", "BACKOFF"].includes(j.phase);
  var resumable = (j) => !!j && ["PAUSED", "LOGIN_REQUIRED", "ERROR"].includes(j.phase);
  var locked = (j) => busy(j) || resumable(j) || j?.phase === "READY" || j?.phase === "VERIFYING" || j?.phase === "CONFIRMING";
  var continuous = (j) => j.mode === "watch" || j.mode === "once" && j.waitForStock === true;
  var listening = (j) => continuous(j) && j.phase === "MONITORING" && j.next > 0 && !j.attempted && !j.picked;
  var inventoryKey = (hosts) => JSON.stringify(hosts.map(({ at: _, ...rest }) => rest));
  var sameList = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

  // src/filters.ts
  function runSettings(input) {
    const { interval, minutes, failures } = input;
    check(
      Number.isFinite(interval) && Number.isInteger(interval * 10) && interval >= MIN_REFRESH_SECONDS && interval <= 86400,
      "刷新间隔须为 0.1 至 86400 秒，最多一位小数",
      "配置"
    );
    check(Number.isInteger(minutes) && minutes >= 1 && minutes <= 10080, "最长时长须为 1 至 10080 分钟的整数", "配置");
    check(Number.isInteger(failures) && failures >= 1 && failures <= 100, "连续异常次数须为 1 至 100 的整数", "配置");
    return { interval, minutes, failures };
  }
  var removed = ["card", "whole", "sort", "minCpu", "minRam", "minDisk", "allow", "deny", "target"];
  function upgradePlan(raw) {
    if (!raw || !removed.some((k) => Object.hasOwn(raw, k))) return raw;
    const copy = { ...raw };
    for (const key of removed) delete copy[key];
    return copy;
  }
  function validate(p) {
    const valid = (v, msg = "配置格式不正确") => check(v, msg, "配置");
    valid(p && Object.keys(p).length === Object.keys(defaults).length && Object.keys(defaults).every((k) => Object.hasOwn(p, k)));
    runSettings(p);
    for (const [key, max, min] of [["count", 64, 1], ["minExpand", 1e6, 0]]) {
      valid(Number.isSafeInteger(p[key]) && p[key] >= min && p[key] <= max, "请检查 GPU 数量及可扩容空间");
    }
    valid(p.billing === "按量计费" && typeof p.copy === "boolean" && typeof p.extraPage === "boolean");
    valid(typeof p.region === "string" && /^[\p{L}\d -]{1,32}$/u.test(p.region), "请读取源实例所在地区");
    for (const v of [p.cuda, p.driver]) valid(typeof v === "string" && (!v || /^\d{1,4}(\.\d{1,4}){0,3}$/.test(v)), "版本号格式有误");
    valid(Array.isArray(p.models) && p.models.length >= 1 && p.models.length <= 8, "请填写 1 至 8 种 GPU 型号");
    valid(p.models.every((x) => typeof x === "string" && x.trim() === x && x.length > 0 && x.length <= 64 && !/[\p{C}<>]/u.test(x)));
    valid(new Set(p.models).size === p.models.length, "请去掉重复型号");
    return p;
  }
  function presets(input) {
    check(Array.isArray(input) && input.length <= 50, "最多保存 50 个方案", "配置");
    const seen = /* @__PURE__ */ new Set();
    return input.map((x) => {
      check(x && typeof x.name === "string" && x.name.trim() === x.name && /^[^\p{C}<>]{1,40}$/u.test(x.name) && !seen.has(x.name), "方案名无效或重复", "配置");
      seen.add(x.name);
      return { name: x.name, plan: validate(upgradePlan(x.plan)) };
    });
  }
  function versionOK(v, min) {
    if (!min) return true;
    if (!/^\d+(\.\d+){0,3}$/.test(v)) return false;
    const a = v.split(".").map(Number), b = min.split(".").map(Number);
    for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
    return true;
  }
  var FRESH = 25e3;
  function reasons(h, p, now) {
    const r = [];
    if (!Number.isFinite(h.at) || now < h.at || now - h.at > FRESH) r.push("快照已过期");
    if (!p.models.includes(h.gpu)) r.push("型号不符");
    if (!h.region || h.region !== p.region) r.push("地区不符");
    if (h.billing !== p.billing) r.push("计费不符");
    if (!Number.isInteger(h.free) || !Number.isInteger(h.total) || h.free < 0 || h.free > h.total || h.total < 1) r.push("库存无效");
    else if (h.free < p.count) r.push("空闲不足");
    if (!h.enabled) r.push("页面不可选");
    if (!h.cents || !Number.isSafeInteger(h.cents) || h.cents < 0) r.push("单价或单位未知");
    for (const [v, name] of [[h.cpu, "CPU"], [h.memory, "内存"], [h.disk, "数据盘"], [h.expand, "可扩容"]])
      if (v === null || !Number.isFinite(v) || v < 0) r.push(name + "未知");
    if (h.expand !== null && h.expand < p.minExpand) r.push("可扩容不足");
    if (!versionOK(h.cuda, p.cuda)) r.push(h.cuda ? "CUDA " + h.cuda + " 不满足 ≥ " + p.cuda : "CUDA 版本未知");
    if (!versionOK(h.driver, p.driver)) r.push("驱动不符");
    if (!h.id.trim()) r.push("主机编号未知");
    return r;
  }

  // src/authorization.ts
  var authorizationVersion = "single-v2-ada-11.3";
  function scope(account, sourceId, p, wait) {
    validate(p);
    check(account && instancePattern.test(sourceId), "请先选择来源并核对完整 ID", "身份");
    return JSON.stringify([
      authorizationVersion,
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
      "开机时平台价",
      0
    ]);
  }
  function checkGrant(grant, expected, now) {
    check(
      grant && grant.platformAllowed === true && grant.acceptPlatformRate === true && grant.scope === expected && Number.isSafeInteger(grant.issued) && grant.issued <= now && now - grant.issued <= 3e4,
      "本次授权无效或条件变化，请重新检查单次抢卡范围",
      "权限"
    );
  }
  function assertAuthorized(job, now) {
    const a = job.authorization;
    check(job.mode === "once" && a && a.task === job.id && a.platformAllowed === true && a.acceptPlatformRate === true && a.scope === scope(job.account, job.sourceId, job.plan, job.waitForStock === true) && job.until === a.issued + job.plan.minutes * 6e4 && now >= a.issued && now < job.until && job.source.id === job.sourceId && job.source.region === job.plan.region && job.source.status === "已关机" && job.baselineComplete && job.baseline.includes(job.sourceId), "本次任务缺少有效付费授权，请停止后重新开始", "权限");
  }

  // src/workflow.ts
  function getSource(page, id, p) {
    const items = page.sources.filter((x) => x.id === id);
    check(items.length === 1, "实例列表未唯一匹配源 ID，请清空搜索并核对分页", "身份");
    const s = items[0];
    check(s.status === "已关机", "源实例未关机，助手不会关机", "身份");
    check(s.region === p.region, "仅支持源实例所在地区", "配置");
    return s;
  }
  function failure(job, err, now) {
    const fault = err instanceof Fault ? err : new Fault("网页", "出现未识别异常，已暂停");
    job.lastError = fault.message;
    const temporary = ["网络", "加载", "库存"].includes(fault.kind);
    job.errors = temporary ? job.errors + 1 : 0;
    const retry = temporary && continuous(job) && !job.attempted && job.errors < job.plan.failures;
    job.next = retry ? now + Math.min(Math.max(job.plan.interval, 2400), Math.max(1, job.plan.interval) * 2 ** Math.min(job.errors, 6)) * 1e3 : 0;
    job.phase = fault.kind === "登录" ? "LOGIN_REQUIRED" : retry ? "BACKOFF" : "PAUSED";
    job.reason = fault.message + (temporary && continuous(job) ? " · 连续异常 " + job.errors + "/" + job.plan.failures : "");
    return fault;
  }
  function matchNew(job, page) {
    if (!job.baselineComplete || !job.picked || page.account !== job.account || !page.complete || !job.baseline.every((id) => page.sources.some((s) => s.id === id))) return [];
    const h = job.picked;
    return page.sources.filter((s) => s.id !== job.sourceId && !job.baseline.includes(s.id) && s.region === h.region && s.machine === h.id && s.gpu === h.gpu && s.count === job.plan.count);
  }
  var Workflow = class {
    constructor(io) {
      this.io = io;
    }
    io;
    alive(j) {
      check(!this.io.cancelled(), "操作已取消", "任务");
      if (j) check(this.io.now() < j.until, "已达到监控时长", "任务");
    }
    async phase(j, p, s) {
      this.alive();
      j.phase = p;
      j.reason = s;
      await this.io.save(j);
      this.alive();
    }
    async start(input, bound, listTab) {
      check(input.mode === "simulate" || input.mode === "watch" || input.mode === "once", "运行模式无效", "权限");
      check(input.mode !== "watch" || input.permission === true, "请先确认平台允许持续监测及所选频率", "权限");
      const plan = structuredClone(validate(input.plan));
      const at = this.io.now();
      const wait = input.permission === true;
      if (input.mode === "once") checkGrant(input.authorization, scope(bound.page.account, input.sourceId, plan, wait), at);
      const live = await this.io.ask(bound.tab, { op: "scan" });
      check(live.account === bound.page.account && live.kind === bound.page.kind, "页面已切换，请重新读取", "身份");
      if (live.kind === "clone") {
        check(live.sourceId === input.sourceId && live.copy === plan.copy && live.region === plan.region && live.billing === plan.billing, "克隆页源、地区、数据盘或计费与方案不符", "配置");
      }
      this.alive();
      const srcTab = live.kind === "list" ? bound.tab : listTab ?? await this.io.openList();
      const list = live.kind === "list" ? live : await this.io.ask(srcTab, { op: "scan" });
      check(list.kind === "list" && list.account === live.account, "未找到同账号的实例列表", "身份");
      const source = getSource(list, input.sourceId, plan);
      if (input.mode === "once") check(list.complete, "单次抢卡要求无筛选且全部实例在同一页，请调整列表后重读", "身份");
      this.alive();
      const job = {
        id: crypto.randomUUID(),
        account: live.account,
        sourceId: source.id,
        source,
        plan,
        mode: input.mode,
        phase: "PRECHECK",
        listTab: srcTab,
        tab: live.kind === "clone" ? bound.tab : -1,
        started: at,
        until: at + plan.minutes * 6e4,
        next: 0,
        last: 0,
        checks: 0,
        waitForStock: input.mode === "once" && input.permission === true,
        errors: 0,
        reason: "核对源实例",
        hosts: [],
        baseline: list.sources.map((s) => s.id),
        baselineComplete: list.complete,
        lastError: ""
      };
      if (input.mode === "once") {
        job.authorization = { ...input.authorization, task: job.id };
        job.until = job.authorization.issued + plan.minutes * 6e4;
        assertAuthorized(job, this.io.now());
      }
      await this.phase(job, "PRECHECK", "源实例已关机，已记录现有实例");
      await this.cycle(job, "start");
    }
    async cycle(j, why) {
      const io = this.io;
      if (j.attempted || why === "change" && !listening(j)) return;
      if (why === "resume") check(resumable(j), "当前任务不能继续", "任务");
      else if (!busy(j)) return;
      if (io.now() >= j.until) return this.phase(j, "STOPPED", "已达到最大监控时长");
      if (why === "alarm" && j.next > io.now()) return;
      const local = why === "change";
      const refreshAt = j.nextRefresh ?? j.next;
      try {
        this.alive(j);
        if (j.mode === "once") assertAuthorized(j, io.now());
        j.next = 0;
        if (why !== "start" && !local) {
          check(j.tab >= 0 && j.tab !== j.listTab, "导航未完成，请停止后重新开始", "网页");
          await this.phase(j, "PRECHECK", "重新核对账号与源实例");
        }
        const g = { account: j.account, sourceId: j.sourceId, plan: j.plan, until: j.until };
        const verifyList = async () => {
          const list = await io.ask(j.listTab, { op: "scan" });
          this.alive(j);
          check(list.kind === "list" && list.account === j.account, "原实例列表已关闭或账号发生变化", "身份");
          const source = getSource(list, j.sourceId, j.plan);
          check(source.machine === j.source.machine && source.gpu === j.source.gpu && source.count === j.source.count, "源实例规格发生变化", "身份");
          if (j.baselineComplete) check(list.complete && sameList(j.baseline, list.sources.map((s) => s.id)), "实例清单已变化，请人工核对", "身份");
        };
        if (!local && why !== "start") await verifyList();
        if (j.tab < 0) {
          await this.phase(j, "NAVIGATING", "在独立标签页进入克隆设置");
          j.tab = await io.openList(true);
          this.alive(j);
          await io.save(j);
          this.alive(j);
          await io.ask(j.tab, { ...g, op: "enter" });
          await io.waitTab(j.tab, "clone");
        } else if (why !== "start" && !local) {
          const existing = await io.ask(j.tab, { ...g, op: "reloadCheck" });
          check(existing.kind === "clone", "请在受控标签页手动进入相同来源的克隆选机页，然后继续");
          check(existing.sourceId === j.sourceId && existing.account === j.account && existing.copy === j.plan.copy && existing.region === j.plan.region && existing.billing === j.plan.billing, "原克隆页身份或配置发生变化", "身份");
          if (continuous(j) && io.now() >= refreshAt) {
            this.alive(j);
            j.lastReload = io.now();
            j.nextRefresh = j.lastReload + j.plan.interval * 1e3;
            await io.save(j);
            this.alive(j);
            await io.reload(j.tab);
          }
        }
        this.alive(j);
        if (!local) await this.phase(j, "MONITORING", "同步网页型号和卡数，读取主机");
        const page = await io.ask(j.tab, { ...g, op: local ? "inspect" : "configure" });
        this.alive(j);
        check(page.kind === "clone" && page.sourceId === j.sourceId && page.account === j.account && page.copy === j.plan.copy && page.count === j.plan.count && sameList(page.models, j.plan.models), "选机页校验失败", "身份");
        if (local) j.changes = (j.changes ?? 0) + 1;
        j.checks++;
        j.last = io.now();
        j.hosts = page.hosts;
        j.picked = void 0;
        const first = page.hosts.find((h2) => !reasons(h2, j.plan, j.last).length);
        if (!page.hosts.length) throw new Fault("加载", "主机列表暂无数据");
        if (!first) {
          j.errors = 0;
          if (!continuous(j)) return this.phase(j, "STOPPED", "已加载行暂无匹配，未提交");
          if (local || why === "resume" && refreshAt > j.last) j.nextRefresh = refreshAt;
          else j.nextRefresh = j.last + j.plan.interval * 1e3;
          j.next = j.nextRefresh;
          return this.phase(j, "MONITORING", "暂无匹配，正在监听网页库存变化");
        }
        await this.phase(j, "MATCH_FOUND", "已找到首台匹配主机，正在核对 " + first.id);
        await verifyList();
        await this.phase(j, "VALIDATING", "核对已选主机、配置费用和日费");
        this.alive(j);
        const final = await io.ask(j.tab, { ...g, op: "select", expected: first });
        this.alive(j);
        check(final.kind === "clone" && final.account === j.account && final.sourceId === j.sourceId && final.copy === j.plan.copy && final.count === j.plan.count, "复核失败", "身份");
        const h = final.hosts.find((h2) => h2.selected && h2.id === first.id && h2.cents === first.cents && h2.gpu === first.gpu && !reasons(h2, j.plan, io.now()).length);
        check(h, "复核时库存或价格变化", "库存");
        j.hosts = final.hosts;
        j.picked = h;
        j.errors = 0;
        j.next = 0;
        if (j.mode === "once") {
          this.alive(j);
          assertAuthorized(j, io.now());
          await io.dispatchOnce(j);
          await io.notify("已发出一次创建操作", h.id + " · " + h.gpu + " × " + j.plan.count + "，请核实新实例与复制进度");
          return;
        }
        await this.phase(j, "READY", j.mode === "watch" ? "已备好表单并停止刷新，请人工核价" : "模拟通过，表单已核对，未提交");
        if (continuous(j)) await io.notify("发现符合条件的主机", h.id + " · " + h.gpu + " × " + j.plan.count + " · ¥" + (h.cents * j.plan.count / 100).toFixed(2) + "/时，最终由你核价创建");
      } catch (error) {
        if (j.attempted !== void 0) {
          j.phase = "VERIFYING";
          j.next = 0;
          j.lastError = error instanceof Fault ? error.message : "未取得明确回执";
          j.reason = j.lastError + "。已锁定，请核对官网，勿重复下单";
          await io.save(j, "警告", "任务");
          await io.notify("请核实创建结果", j.reason);
          return;
        }
        if (io.cancelled()) return;
        if (io.now() >= j.until) return this.phase(j, "STOPPED", "已达到最大监控时长");
        const e = failure(j, error, io.now());
        if (!j.checks && j.phase !== "LOGIN_REQUIRED" && e.message.includes("更多菜单")) {
          j.phase = "PAUSED";
          j.next = 0;
          j.reason = "更多菜单未打开。请在新标签页手动进入同一源实例的克隆选机页，再点继续任务";
        }
        await io.save(j, "错误", e.kind);
        if (j.phase !== "BACKOFF") await io.notify("选机任务暂停", j.reason);
      }
    }
  };

  // src/background/browser.ts
  var delay = (ms) => new Promise((r) => setTimeout(r, ms));
  async function limit(work, ms, error) {
    let t;
    try {
      return await Promise.race([work, new Promise((_, reject) => {
        t = setTimeout(() => reject(new Fault("加载", error)), ms);
      })]);
    } finally {
      clearTimeout(t);
    }
  }
  function cancel(id) {
    if (id >= 0) void chrome.tabs.sendMessage(id, { channel: "watch-page", op: "cancel" }, { frameId: 0 }).catch(() => {
    });
  }
  async function tabInfo(id) {
    const tab = await chrome.tabs.get(id).catch(() => void 0);
    check(tab, "受控标签页已关闭，请停止任务后重新读取", "网页");
    check(tab.url?.startsWith(SITE + "/"), "请切换到 www.autodl.com 的实例列表或克隆页面");
    const path = new URL(tab.url).pathname;
    check(path !== "/login", "请在官网重新登录", "登录");
    check(!tab.discarded && !tab.frozen, "受控标签页已休眠，请激活后继续", "网页");
    return { path, tab };
  }
  async function ask(tab, command) {
    const { path } = await tabInfo(tab);
    check(path === LIST || path === CLONE, "请打开容器实例列表或克隆选机页");
    let result;
    try {
      result = await limit(chrome.tabs.sendMessage(tab, { ...command, channel: "watch-page" }, { frameId: 0 }), 26e3, "等待页面超时");
    } catch (e) {
      cancel(tab);
      if (e instanceof Fault) throw e;
      throw new Fault("加载", "网页脚本未连接，请刷新 AutoDL 标签页后重试");
    }
    check(result, "页面响应为空", "加载");
    if (!result.ok) throw new Fault(result.kind, result.message);
    return result.page;
  }
  async function waitTab(tab, kind, oldDoc = false) {
    const start = Date.now();
    for (; ; ) {
      const t = await chrome.tabs.get(tab).catch(() => void 0);
      check(t, "受控标签页已关闭");
      if (t.url?.startsWith(SITE + "/")) {
        const path = new URL(t.url).pathname;
        check(path !== "/login", "请在官网重新登录", "登录");
        if (t.status === "complete" && path === (kind === "list" ? LIST : CLONE) && (!oldDoc || Date.now() - start > 700)) return;
      }
      check(Date.now() - start < 15e3, "导航未完成，请核对页面", "加载");
      await delay(250);
    }
  }
  async function openList(active = false) {
    const tab = await chrome.tabs.create({ url: SITE + LIST, active });
    check(tab.id !== void 0, "无法打开新的实例列表");
    await waitTab(tab.id, "list");
    return tab.id;
  }
  async function reload(id) {
    const { path } = await tabInfo(id);
    check(path === CLONE, "标签页不再是克隆页面");
    await chrome.tabs.reload(id);
    await waitTab(id, "clone", true);
  }

  // src/background/notify.ts
  async function notify(title, message) {
    const results = await Promise.allSettled([
      chrome.notifications.create({ type: "basic", iconUrl: "icon128.png", title, message, priority: 2 }),
      (async () => {
        if (!await chrome.offscreen.hasDocument()) {
          await chrome.offscreen.createDocument({ url: "audio.html", reasons: [chrome.offscreen.Reason.AUDIO_PLAYBACK], justification: "仅在任务提醒或用户测试时播放本地提示音" });
        }
        const played = await chrome.runtime.sendMessage({ channel: "watch-sound" });
        if (!played) throw new Error();
      })()
    ]);
    return results.map((v, i) => v.status === "rejected" ? ["桌面通知", "提示音"][i] : "").filter(Boolean);
  }

  // src/catalog.ts
  function pagePath(url) {
    if (!url?.startsWith(SITE + "/")) return;
    const path = new URL(url).pathname;
    if (path === CLONE || path === LIST) return path;
  }
  var lifetime = 24 * 36e5;
  function addCatalog(old, entry, now) {
    const { account, region, choices } = entry;
    if (!account || !region || !Array.isArray(choices) || !choices.length || choices.length > 150 || !choices.every((x) => typeof x === "string" && x.trim() === x && x.length > 0 && x.length <= 64 && !/[\p{C}<>]/u.test(x))) return old;
    const previous = old.find((x) => x.account === account && x.region === region);
    if (previous && now >= previous.at && now - previous.at < 6e4 && JSON.stringify(choices) === JSON.stringify(previous.choices)) return old;
    return [
      { account, region, choices: [...new Set(choices)], at: now },
      ...old.filter((x) => x.account === account && x.region !== region && now - x.at < lifetime)
    ].slice(0, 12);
  }

  // src/background/index.ts
  var WAKE = "watch-next";
  var WATCHDOG = "watch-guard";
  var epoch = 0;
  var current = -1;
  var chain = Promise.resolve();
  function queue(run2) {
    const task = chain.then(run2);
    chain = task.then(() => {
    }, () => {
    });
    return task;
  }
  async function load() {
    return (await chrome.storage.local.get("state")).state ?? { presets: [], logs: [], revision: 0 };
  }
  function log(s, message, kind = "任务", level = "信息") {
    s.logs.unshift({ time: Date.now(), message: message.slice(0, 220), kind, level });
    s.logs.length = Math.min(300, s.logs.length);
  }
  async function observe(j) {
    if (j.tab < 0) return;
    const cmd = listening(j) ? { op: "listen", job: j.id, baseline: inventoryKey(j.hosts), due: Math.min(j.until, j.next) } : { op: "unlisten" };
    await chrome.tabs.sendMessage(j.tab, { channel: "watch-page", ...cmd }, { frameId: 0 }).catch(() => {
    });
  }
  async function schedule(j) {
    if (!j || !busy(j)) {
      await chrome.alarms.clear(WAKE);
      await chrome.alarms.clear(WATCHDOG);
      return;
    }
    const next = Math.min(j.until, j.next || Date.now() + 9e4);
    const scheduled = await chrome.alarms.get(WAKE);
    const when = Math.max(next, Date.now() + 3e4);
    if (!scheduled || scheduled.scheduledTime > when + 500)
      await chrome.alarms.create(WAKE, { when });
    if (!await chrome.alarms.get(WATCHDOG)) await chrome.alarms.create(WATCHDOG, { periodInMinutes: 2 });
  }
  async function store(s) {
    if (s.job && ["READY", "STOPPED", "RECORDED"].includes(s.job.phase)) s.job.ended ??= Date.now();
    s.revision++;
    await chrome.storage.local.set({ state: s });
    const j = s.job;
    await Promise.all([schedule(j), j ? observe(j) : void 0]);
    const text = j?.phase === "READY" ? "✓" : busy(j) ? "ON" : locked(j) ? "!" : "";
    await chrome.action.setBadgeText({ text });
    if (text) await chrome.action.setBadgeBackgroundColor({ color: text === "!" ? "#bf5418" : "#5145ca" });
  }
  function ports(s, token) {
    return {
      now: Date.now,
      openList,
      waitTab,
      reload,
      cancelled: () => token !== epoch,
      async dispatchOnce(job) {
        check(s.job === job, "任务已更换", "身份");
        await submitOnce(s, job.id, this);
      },
      async ask(tab, c) {
        check(token === epoch, "已取消", "任务");
        current = tab;
        try {
          return await ask(tab, c);
        } finally {
          current = -1;
        }
      },
      async save(job, level = "信息", kind = "任务") {
        s.job = job;
        if (s.logs[0]?.message !== job.reason) log(s, job.reason, kind, level);
        await store(s);
      },
      async notify(title, message) {
        const failed = await limit(notify(title, message), 4500, "通知超时").catch(() => ["通知"]);
        if (failed.length) {
          log(s, failed.join("、") + "未能送达，请检查 Edge 和系统通知", "任务", "警告");
          await store(s);
        }
      }
    };
  }
  async function tick(restart = false) {
    const s = await load(), j = s.job;
    if (!j || !busy(j)) return;
    if (j.next && j.next > Date.now() && j.until > Date.now()) {
      await schedule(j);
      return;
    }
    if (!j.next && restart) {
      j.phase = "PAUSED";
      j.reason = "上次网页操作被中断，请确认页面后继续";
      log(s, j.reason, "任务", "警告");
      await store(s);
      return;
    }
    const flow = new Workflow(ports(s, epoch));
    await flow.cycle(j, "alarm");
  }
  async function readActive() {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    check(tab?.id !== void 0, "未找到当前标签页");
    const page = await ask(tab.id, { op: "scan" });
    return { page, tab: tab.id, at: Date.now() };
  }
  async function syncActive(s) {
    const j = s.job;
    if (locked(j) && j?.phase !== "VERIFYING") return;
    const active = async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
    const tab = await active();
    if (tab?.id === void 0 || !pagePath(tab.url) || tab.frozen || tab.discarded) return;
    if (j?.phase === "VERIFYING" && (j.listTab !== tab.id || pagePath(tab.url) !== LIST)) return;
    const page = await ask(tab.id, { op: "scanReady" });
    const latest = await active();
    if (tab.id !== latest?.id || latest.url !== tab.url) return;
    if (j?.phase === "VERIFYING" && (page.account !== j.account || page.kind !== "list")) return;
    const at = Date.now();
    if (page.kind === "clone") s.catalogs = addCatalog(s.catalogs ?? [], page, at);
    s.bind = { tab: tab.id, page, at };
    await store(s);
  }
  async function record(s, id) {
    const j = s.job;
    check(j && (j.phase === "READY" && j.mode === "watch" || j.phase === "VERIFYING" && j.mode === "once"), "尚无待人工核实的克隆");
    const page = await ask(j.listTab, { op: "scan" });
    check(page.kind === "list", "请返回原实例列表");
    const matches = matchNew(j, page);
    check(matches.length === 1 && matches[0].id === id, "新 ID、主机与规格未唯一对应，请人工核对", "身份");
    j.result = matches[0];
    j.phase = "RECORDED";
    j.reason = "已人工核对并记录新 ID，未验证磁盘进度";
    log(s, j.reason);
    await store(s);
    await notify("新实例 ID 已记录", j.result.id + " · " + j.result.status + "，请核对磁盘复制进度");
  }
  async function submitOnce(s, id, io) {
    const j = s.job;
    check(j && j.id === id && j.mode === "once" && j.phase === "VALIDATING" && j.picked && j.attempted === void 0 && j.baselineComplete, "没有可确认的单次抢卡任务", "任务");
    assertAuthorized(j, Date.now());
    const h = j.picked;
    const list = await io.ask(j.listTab, { op: "scan" });
    check(list.kind === "list" && list.complete && list.account === j.account && sameList(j.baseline, list.sources.map((x) => x.id)) && list.sources.some((x) => x.id === j.sourceId && x.status === "已关机" && x.region === j.plan.region && x.machine === j.source.machine), "实例清单或来源已变化", "身份");
    const { path, tab } = await tabInfo(j.tab);
    check(tab.active && path === CLONE && !io.cancelled(), "请先定位至当前选机页", "网页");
    check(Date.now() < j.until && Date.now() >= h.at && Date.now() - h.at < FRESH, "报价已过期，请重新核对", "费用");
    j.attempted = Date.now();
    j.phase = "CONFIRMING";
    j.next = 0;
    j.reason = "已锁定本次提交，等待官网二次确认，仅自动处理已授权的 Ada 提示";
    await io.save(j);
    const stored = (await load()).job;
    check(stored?.id === id && stored.attempted === j.attempted && stored.phase === "CONFIRMING" && stored.tab === j.tab && stored.picked?.id === h.id && stored.picked.cents === h.cents && stored.authorization?.scope === j.authorization?.scope, "没有确认提交记录", "任务");
    assertAuthorized(stored, Date.now());
    await io.ask(j.tab, { op: "confirmOnce", prompt: "ada-11.3", taskId: id, account: j.account, sourceId: j.sourceId, expected: h, plan: j.plan, until: j.until });
    j.phase = "VERIFYING";
    j.reason = "已通过 Ada 兼容提示，请核对官网是否受理和新实例 ID";
    log(s, j.reason, "任务");
    await store(s);
  }
  async function run(msg, token) {
    const s = await load(), j = s.job, io = ports(s, token);
    const flow = new Workflow(io);
    try {
      switch (msg.op) {
        case "autoScan":
          return await syncActive(s);
        case "scan": {
          check(!busy(j) && j?.phase !== "CONFIRMING", "监控期间请先暂停再读取");
          s.bind = await readActive();
          if (s.bind.page.kind === "clone") s.catalogs = addCatalog(s.catalogs ?? [], s.bind.page, Date.now());
          log(s, s.bind.page.kind === "list" ? "已读取当前页 " + s.bind.page.sources.length + " 个实例" : "已读取克隆页 " + s.bind.page.hosts.length + " 行主机", "网页");
          break;
        }
        case "start": {
          check(!locked(j), "存在未结束任务，请先停止或核对结果", "任务");
          check(s.bind, "请先读取当前页");
          check(s.bind.tab === msg.input.tab && s.bind.at === msg.input.at, "绑定页面已变更，请重读");
          const tabs = s.bind.page.kind === "clone" ? await chrome.tabs.query({ url: SITE + LIST + "*" }) : [];
          const list = tabs.find((t) => t.id !== void 0 && !t.discarded && !t.frozen && t.url && new URL(t.url).pathname === LIST);
          await flow.start(msg.input, s.bind, list?.id);
          return;
        }
        case "pause":
        case "stop": {
          if (!j || !locked(j)) return;
          check(j.phase !== "VERIFYING" && j.phase !== "CONFIRMING", "提交记录已锁定，请先核对新实例", "任务");
          if (msg.op === "pause" && !busy(j)) return;
          j.phase = msg.op === "pause" ? "PAUSED" : "STOPPED";
          j.next = 0;
          j.reason = msg.op === "pause" ? "手动暂停" : "手动停止，未操作网页订单";
          log(s, j.reason);
          break;
        }
        case "resume": {
          check(j, "没有可继续的任务");
          if (j.errors >= j.plan.failures) j.errors = 0;
          await flow.cycle(j, "resume");
          return;
        }
        case "presets":
          s.presets = presets(msg.input);
          break;
        case "test":
          await io.notify("AutoDL 选机助手", "这是本机提醒测试");
          return;
        case "focus": {
          check(j && j.tab >= 0, "尚未绑定选机页");
          const { tab } = await tabInfo(msg.input === "list" ? j.listTab : j.tab);
          await chrome.tabs.update(tab.id, { active: true });
          await chrome.windows.update(tab.windowId, { focused: true });
          return;
        }
        case "result":
          await record(s, msg.input);
          return;
        case "confirmedFailure": {
          check(j && j.mode === "once" && j.id === msg.input && j.phase === "VERIFYING", "当前没有待核实订单", "任务");
          const page = await ask(j.listTab, { op: "scan" });
          check(page.kind === "list" && page.complete && page.account === j.account && sameList(j.baseline, page.sources.map((x) => x.id)), "实例清单不同，不能解除锁定", "身份");
          j.phase = "STOPPED";
          j.reason = "已人工确认失败，停止本次任务";
          log(s, j.reason, "任务", "警告");
          break;
        }
        case "clear":
          s.logs = [];
          break;
        case "forget":
          check(!locked(j), "请先停止当前任务");
          delete s.bind;
          delete s.job;
          delete s.catalogs;
          s.logs = [];
          break;
        default:
          throw new Fault("任务", "不支持的操作");
      }
      await store(s);
    } catch (error) {
      if (token !== epoch) return;
      const fault = error instanceof Fault ? error : new Fault("任务", "操作未完成，请核对页面并重试");
      if (msg.op === "autoScan") throw fault;
      if (msg.op === "scan") delete s.bind;
      log(s, fault.message, fault.kind, "错误");
      await store(s);
      throw fault;
    }
  }
  chrome.runtime.onMessage.addListener((m, sender, reply) => {
    if (m?.channel === "watch-stock") {
      const tab = sender.tab?.id;
      if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || tab === void 0 || !sender.url || new URL(sender.url).origin !== SITE || new URL(sender.url).pathname !== CLONE) return;
      const token2 = epoch;
      void queue(async () => {
        const s = await load(), j = s.job;
        if (m.op === "catalog" && m.item) {
          const old = s.catalogs ?? [];
          const next = addCatalog(old, m.item, Date.now());
          if (next !== old) {
            s.catalogs = next;
            s.revision++;
            await chrome.storage.local.set({ state: s });
          }
          return;
        }
        if (token2 !== epoch || !j || j.tab !== tab || !listening(j)) return;
        if (m.op === "loaded") return observe(j);
        if (m.job !== j.id) return;
        const due = Math.min(j.until, j.next);
        if (m.op === "due" && m.due === due && Date.now() >= due)
          await new Workflow(ports(s, token2)).cycle(j, "alarm");
        if (m.op === "changed") await new Workflow(ports(s, token2)).cycle(j, "change");
      }).then(() => reply(true), () => reply(false));
      return true;
    }
    if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL("panel.html") || m?.channel !== "watch-panel") return;
    if (["pause", "stop"].includes(m.op)) {
      epoch++;
      cancel(current);
    }
    const token = epoch;
    void queue(() => run(m, token)).then(() => reply({ ok: true }), (err) => reply({ ok: false, message: err instanceof Fault ? err.message : "任务异常，请检查扩展存储" }));
    return true;
  });
  chrome.alarms.onAlarm.addListener((a) => {
    if (a.name === WAKE || a.name === WATCHDOG) void queue(() => tick(true));
  });
  async function initialize() {
    await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    const s = await load(), j = s.job;
    let changed = false;
    for (const item of s.presets) {
      const next = upgradePlan(item.plan);
      if (next !== item.plan) {
        item.plan = next;
        changed = true;
      }
    }
    if (j) {
      if (j.phase === "CONFIRMING") {
        j.phase = "VERIFYING";
        j.next = 0;
        j.reason = "二次确认期间连接中断，请核对官网，禁止重复提交";
        log(s, j.reason, "任务", "警告");
        changed = true;
      }
      if (j.mode === "once" && !j.authorization?.scope?.startsWith('["' + authorizationVersion + '",') && !j.attempted && locked(j) && j.phase !== "VERIFYING") {
        j.phase = "STOPPED";
        j.next = 0;
        j.reason = "旧版任务没有预授权，已停止";
        log(s, j.reason, "权限", "警告");
        changed = true;
      }
      const next = upgradePlan(j.plan);
      if (next !== j.plan) {
        j.plan = next;
        changed = true;
        if (!j.attempted && locked(j) && j.phase !== "VERIFYING" && !(j.phase === "READY" && j.mode === "watch")) {
          j.phase = "STOPPED";
          j.next = 0;
          j.reason = "选机条件已更新，请核对后重新开始";
          log(s, j.reason, "配置", "警告");
        }
      }
    }
    if (changed) await store(s);
    if (busy(j)) await tick(true);
  }
  chrome.runtime.onInstalled.addListener(() => {
    void queue(initialize);
  });
  chrome.runtime.onStartup.addListener(() => {
    void queue(initialize);
  });
  void queue(initialize);
})();
