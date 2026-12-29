"use strict";
(() => {
  // src/domain.ts
  var MIN_REFRESH_SECONDS = 0.1;
  var CREATE_PROMPT = "仅对本单已核实的 GPU 兼容提示自动继续一次";
  var instancePattern = /^[a-z0-9]{10}-[a-z0-9]{8}$/;
  var issues = ["登录", "权限", "网页", "网络", "加载", "配置", "库存", "费用", "身份", "任务"];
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
  var phases = {
    PRECHECK: "检查源实例",
    NAVIGATING: "进入克隆页",
    MONITORING: "监控中",
    VALIDATING: "复核配置",
    READY: "检查完成",
    PAUSED: "已暂停",
    STOPPED: "已停止",
    BACKOFF: "等待重试",
    LOGIN_REQUIRED: "请重新登录",
    CONFIRMING: "已锁定提交",
    VERIFYING: "待人工核对",
    RECORDED: "已记录核对结果",
    REJECTED: "已确认创建失败"
  };
  var busy = (j) => !!j && ["PRECHECK", "NAVIGATING", "MONITORING", "VALIDATING", "BACKOFF"].includes(j.phase);
  var resumable = (j) => !!j && j.tab >= 0 && j.listTab >= 0 && ["PAUSED", "LOGIN_REQUIRED"].includes(j.phase);
  var unresolved = (j) => !!j && (j.phase === "CONFIRMING" || j.phase === "VERIFYING" || j.attempted !== void 0 && j.phase !== "REJECTED" && !(j.phase === "RECORDED" && j.result));
  var locked = (j) => !!j && (unresolved(j) || !["READY", "STOPPED", "RECORDED", "REJECTED"].includes(j.phase));
  var editable = (j) => !locked(j) || j?.phase === "VERIFYING";
  function reviewTarget({ pendingOrder, job }) {
    if (pendingOrder) return pendingOrder;
    if (job?.phase === "VERIFYING" || job?.phase === "READY" && job.mode === "watch" && job.picked) return job;
  }
  var continuous = (j) => j.mode === "watch" || j.mode === "once" && j.waitForStock === true;
  var inventoryKey = (hosts) => JSON.stringify(
    hosts.map((h) => [
      h.id,
      h.gpu,
      h.vram,
      h.free,
      h.total,
      h.enabled,
      h.selected,
      h.region,
      h.billing,
      h.cpu,
      h.memory,
      h.cpuModel,
      h.disk,
      h.expand,
      h.driver,
      h.cuda,
      h.cents
    ])
  );
  var formatMoney = (c) => c === null ? "未知" : "¥" + (c / 100).toFixed(2);
  var diagnostic = (message) => message.replace(/https?:\/\/\S+/gi, "[网址]").replace(/[a-z0-9]{10}-[a-z0-9]{8}/gi, "[实例]").replace(/[0-9a-f]{64}/gi, "[账号摘要]").replace(/[\r\n\t]+/g, " ");
  var formatTime = (v) => v ? new Date(v).toLocaleTimeString("zh-CN", { hour12: false }) : "—";

  // src/filters.ts
  function runSettings(input2) {
    check(
      input2 && typeof input2 === "object" && "interval" in input2 && "minutes" in input2 && "failures" in input2,
      "运行设置不完整",
      "配置"
    );
    const { interval, minutes, failures } = input2;
    check(
      typeof interval === "number" && Number.isInteger(interval * 10) && interval >= MIN_REFRESH_SECONDS && interval <= 86400,
      "刷新间隔须为 0.1 至 86400 秒，最多一位小数",
      "配置"
    );
    check(
      typeof minutes === "number" && Number.isInteger(minutes) && minutes >= 1 && minutes <= 10080,
      "最长时长须为 1 至 10080 分钟的整数",
      "配置"
    );
    check(
      typeof failures === "number" && Number.isInteger(failures) && failures >= 1 && failures <= 100,
      "连续异常次数须为 1 至 100 的整数",
      "配置"
    );
    return { interval, minutes, failures };
  }
  function money(raw) {
    const m = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(raw.trim());
    return m ? Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0")) : null;
  }
  function checkLimit(cents) {
    check(
      typeof cents === "number" && Number.isSafeInteger(cents) && cents > 0 && cents <= 99999999,
      "请填写整机每小时报价上限，范围 0.01 至 999999.99 元",
      "费用"
    );
  }
  var validModel = (x) => typeof x === "string" && x.trim() === x && x.length > 0 && x.length <= 64 && !/[\p{C}<>,，、]/u.test(x);
  function validate(input2) {
    check(input2 && typeof input2 === "object" && !Array.isArray(input2), "配置格式不正确", "配置");
    const p = input2;
    const valid = (v, msg = "配置格式不正确") => check(v, msg, "配置");
    valid(
      Object.keys(p).length === Object.keys(defaults).length && Object.keys(defaults).every((k) => Object.hasOwn(p, k))
    );
    runSettings(p);
    for (const [key, max, min] of [
      ["count", 64, 1],
      ["minExpand", 1e6, 0]
    ]) {
      valid(Number.isSafeInteger(p[key]) && p[key] >= min && p[key] <= max, "请检查 GPU 数量及可扩容空间");
    }
    valid(p.billing === "按量计费" && typeof p.copy === "boolean" && typeof p.extraPage === "boolean");
    valid(
      typeof p.region === "string" && p.region.trim() === p.region && /^[\p{L}\d][\p{L}\d -]{0,31}$/u.test(p.region),
      "请读取源实例所在地区"
    );
    for (const v of [p.cuda, p.driver])
      valid(typeof v === "string" && (!v || /^\d{1,4}(\.\d{1,4}){0,3}$/.test(v)), "版本号格式有误");
    valid(Array.isArray(p.models) && p.models.length >= 1 && p.models.length <= 8, "请填写 1 至 8 种 GPU 型号");
    valid(p.models.every(validModel), "请按网页型号填写，多个型号用逗号分隔");
    valid(new Set(p.models).size === p.models.length, "请去掉重复型号");
    return p;
  }
  function presets(input2) {
    check(Array.isArray(input2) && input2.length <= 50, "最多保存 50 个方案", "配置");
    const seen = /* @__PURE__ */ new Set();
    return input2.map((x) => {
      check(
        x && typeof x.name === "string" && x.name.trim() === x.name && /^[^\p{C}<>]{1,40}$/u.test(x.name) && !seen.has(x.name),
        "方案名无效或重复",
        "配置"
      );
      seen.add(x.name);
      return { name: x.name, plan: validate(x.plan) };
    });
  }
  function versionOK(v, min) {
    if (!/^[1-9]\d{0,3}(\.\d{1,4}){0,3}$/.test(v)) return false;
    if (!min) return true;
    const a = v.split(".").map(Number), b = min.split(".").map(Number);
    for (let i = 0; i < Math.max(a.length, b.length); i++)
      if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
    return true;
  }
  var FRESH = 25e3;
  function reasons(h, p, now, hourLimit) {
    const r = [];
    if (!Number.isSafeInteger(h.at) || h.at <= 0 || now < h.at || now - h.at > FRESH) r.push("快照已过期");
    if (!p.models.includes(h.gpu)) r.push("型号不符");
    if (!h.region || h.region !== p.region) r.push("地区不符");
    if (h.billing !== p.billing) r.push("计费不符");
    if (!Number.isSafeInteger(h.free) || !Number.isSafeInteger(h.total) || h.free < 0 || h.free > h.total || h.total < 1 || h.total > 64)
      r.push("库存无效");
    else if (h.free < p.count) r.push("空闲不足");
    if (!h.enabled) r.push("页面不可选");
    if (!h.cents || h.cents > 99999999 || !Number.isSafeInteger(h.cents) || h.cents < 0) r.push("单价或单位未知");
    else if (hourLimit !== void 0 && h.cents * p.count > hourLimit) r.push("超过整机报价上限");
    if (h.vram === null || !Number.isFinite(h.vram) || h.vram <= 0) r.push("显存未知");
    if (!h.cpuModel.trim() || /^[-—]+$|^未知$/.test(h.cpuModel)) r.push("CPU 型号未知");
    for (const [v, name, min] of [
      [h.cpu, "CPU", 1],
      [h.memory, "内存", 1],
      [h.disk, "数据盘", 1],
      [h.expand, "可扩容", 0]
    ])
      if (v === null || !Number.isSafeInteger(v) || v < min || !Number.isSafeInteger(v * p.count))
        r.push(name + "未知");
    if (h.expand !== null && h.expand < p.minExpand) r.push("可扩容不足");
    if (/^99(?:\.|$)/.test(h.cuda)) r.push("CUDA 99 无法核实");
    else if (!versionOK(h.cuda, p.cuda))
      r.push(h.cuda && p.cuda ? "CUDA " + h.cuda + " 不满足 ≥ " + p.cuda : "CUDA 版本未知");
    if (!versionOK(h.driver, p.driver)) r.push(h.driver && p.driver ? "驱动不符" : "驱动版本未知");
    if (!/^[A-Za-z0-9-]+机$/.test(h.id)) r.push("主机编号未知");
    return r;
  }
  function sameOffer(a, b) {
    return a.id === b.id && a.gpu === b.gpu && a.cents === b.cents && a.region === b.region && a.billing === b.billing && a.vram === b.vram && a.cpu === b.cpu && a.cpuModel === b.cpuModel && a.memory === b.memory && a.disk === b.disk && a.expand === b.expand && a.driver === b.driver && a.cuda === b.cuda && a.total === b.total;
  }

  // src/authorization.ts
  function scope(account2, sourceId, p, wait, hourLimit) {
    validate(p);
    checkLimit(hourLimit);
    check(account2 && instancePattern.test(sourceId), "请先选择来源并核对完整 ID", "身份");
    return JSON.stringify([
      CREATE_PROMPT,
      account2,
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
      "开机时平台价",
      0
    ]);
  }
  function assertAuthorized(job, now) {
    const a = job.authorization;
    check(
      job.mode === "once" && a && a.task === job.id && a.platformAllowed === true && a.acceptPlatformRate === true && job.hourLimit !== void 0 && a.scope === scope(job.account, job.sourceId, job.plan, job.waitForStock, job.hourLimit) && job.until === a.issued + job.plan.minutes * 6e4 && now >= job.started && now < job.until && job.source.id === job.sourceId && job.source.region === job.plan.region && job.source.status === "已关机" && job.baselineComplete === true && job.baseline.includes(job.sourceId) && job.baseline.every((id2) => instancePattern.test(id2)) && new Set(job.baseline).size === job.baseline.length && Number.isSafeInteger(a.issued) && a.issued <= job.started && job.started - a.issued <= 3e4,
      "本次任务缺少有效付费授权，请停止后重新开始",
      "权限"
    );
  }

  // src/workflow.ts
  function reviewEvidence(job, page2) {
    const h = job.picked;
    if (!h || !job.baselineComplete || !page2?.complete || page2.account !== job.account)
      return { target: void 0, canReject: false };
    const before = new Set(job.baseline);
    const added = page2.sources.filter((s2) => !before.has(s2.id) && s2.region === h.region && s2.machine === h.id);
    const matches = added.filter((s2) => s2.gpu === h.gpu && s2.count === job.plan.count);
    return {
      target: matches.length === 1 ? matches[0] : void 0,
      canReject: job.phase === "VERIFYING" && !added.length && page2.sources.some(
        (s2) => s2.id === job.sourceId && s2.region === job.source.region && s2.machine === job.source.machine && s2.gpu === job.source.gpu && s2.count === job.source.count
      )
    };
  }

  // src/catalog.ts
  var lifetime = 24 * 36e5;
  function modelSuggestions(page2, region, catalogs, now) {
    const entry = catalogs.find(
      (x) => x.account === page2.account && x.region === region && now >= x.at && now - x.at < lifetime
    );
    if (page2.kind === "clone") return { choices: page2.choices, caption: "本页可选型号" };
    if (entry) return { choices: entry.choices, caption: region + " · 最近读取的型号" };
    const choices = [...new Set(page2.sources.filter((x) => !region || x.region === region).map((x) => x.gpu))];
    return { choices, caption: choices.length ? "实例列表中的型号 · 进入选机页自动补全" : "" };
  }

  // src/protocol.ts
  function object(v) {
    return !!v && typeof v === "object" && !Array.isArray(v);
  }
  var text = (v, max = 128) => typeof v === "string" && v.length <= max;
  var nonempty = (v, max = 128) => text(v, max) && !!v.trim();
  var id = (v) => text(v) && instancePattern.test(v);
  var int = (v, min = 0, max = Number.MAX_SAFE_INTEGER) => typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
  var machine = (v) => text(v) && /^[A-Za-z0-9-]+机$/.test(v);
  var names = (v) => Array.isArray(v) && v.length <= 150 && new Set(v).size === v.length && v.every(validModel);
  var account = (v) => nonempty(v, 64) && /^[\da-f]{64}$/.test(v);
  function source(v) {
    return object(v) && id(v.id) && text(v.name, 256) && nonempty(v.status) && machine(v.machine) && validModel(v.gpu) && int(v.count, 1, 64) && nonempty(v.region, 32);
  }
  function host(v) {
    return object(v) && machine(v.id) && validModel(v.gpu) && nonempty(v.region, 32) && nonempty(v.billing) && typeof v.enabled === "boolean" && typeof v.selected === "boolean" && int(v.at, 1) && int(v.free) && int(v.total, 1, 64) && v.free <= v.total && text(v.driver) && text(v.cuda) && text(v.cpuModel) && (v.vram === null || typeof v.vram === "number" && Number.isFinite(v.vram) && v.vram > 0) && [v.cpu, v.memory, v.disk, v.expand, v.cents].every((n) => n === null || int(n));
  }
  function rows(v, isRow) {
    return Array.isArray(v) && v.length <= 2e3 && v.every(isRow) && new Set(v.map((x) => x.id)).size === v.length;
  }
  function catalog(v) {
    return object(v) && account(v.account) && nonempty(v.region, 32) && names(v.choices) && v.choices.length > 0 && int(v.at, 1);
  }
  function page(v) {
    if (!object(v) || !account(v.account) || v.documentKey !== void 0 && !nonempty(v.documentKey, 64) || v.documentAt !== void 0 && !int(v.documentAt, 1))
      return false;
    if (v.kind === "list") return typeof v.complete === "boolean" && rows(v.sources, source);
    return v.kind === "clone" && catalog(v) && (v.loading === void 0 || v.loading === true && Array.isArray(v.hosts) && !v.hosts.length) && id(v.sourceId) && text(v.name, 256) && typeof v.copy === "boolean" && nonempty(v.billing) && int(v.count, 1, 64) && (v.counts === void 0 || Array.isArray(v.counts) && new Set(v.counts).size === v.counts.length && v.counts.every((n) => int(n, 1, 64))) && names(v.models) && v.models.every((x) => v.choices.includes(x)) && rows(v.hosts, host) && v.hosts.every((h) => h.billing === v.billing && h.region === v.region && h.at <= v.at) && v.hosts.filter((h) => h.selected).length <= 1;
  }
  function jobFields(v) {
    if (!object(v) || !nonempty(v.id) || !text(v.phase) || !Object.hasOwn(phases, v.phase) || v.mode !== "simulate" && v.mode !== "watch" && v.mode !== "once" || !source(v.source) || v.source.id !== v.sourceId || !account(v.account) || !int(v.tab, -1) || !int(v.listTab, -1) || !int(v.started, 1) || !int(v.until, v.started + 1) || !nonempty(v.reason, 512) || !text(v.lastError, 256) || v.ended !== void 0 && !int(v.ended, 1) || v.sourceCheckedAt !== void 0 && !int(v.sourceCheckedAt, 1) || v.nextRefresh !== void 0 && !int(v.nextRefresh, 1) || !int(v.last) || !int(v.next) || !int(v.checks) || !int(v.errors, 0, 100) || typeof v.waitForStock !== "boolean" || !Array.isArray(v.baseline) || v.baseline.length > 2e3 || !v.baseline.includes(v.sourceId) || !v.baseline.every(id) || new Set(v.baseline).size !== v.baseline.length || typeof v.baselineComplete !== "boolean" || !rows(v.hosts, host) || v.picked !== void 0 && !host(v.picked) || v.attempted !== void 0 && !int(v.attempted, v.started, v.until - 1) || v.result !== void 0 && (!object(v.result) || !nonempty(v.result.status) || v.result.id !== void 0 && (!id(v.result.id) || v.baseline.includes(v.result.id))) || v.authorization !== void 0 && (!object(v.authorization) || !nonempty(v.authorization.scope, 2048) || v.authorization.task !== v.id || !int(v.authorization.issued, 1, v.started) || v.authorization.platformAllowed !== true || v.authorization.acceptPlatformRate !== true))
      return false;
    validate(v.plan);
    if (v.hourLimit !== void 0) checkLimit(v.hourLimit);
    return true;
  }
  function storedJob(j) {
    if (!jobFields(j)) return false;
    const { phase, source: source2, plan, picked: picked2, attempted, mode: mode2, authorization } = j;
    const paid = mode2 === "once";
    const recorded = phase === "RECORDED";
    const transaction = phase === "CONFIRMING" || phase === "VERIFYING" || phase === "REJECTED" || paid && recorded;
    if (source2.region !== plan.region || source2.status !== "已关机" || j.tab >= 0 && j.tab === j.listTab || j.checks === 0 !== (j.last === 0) || j.last && j.last < j.started || !j.last && j.hosts.length || j.next && (!continuous(j) || !["MONITORING", "BACKOFF"].includes(phase)) || phase === "BACKOFF" && (!j.next || !j.errors) || j.ended === void 0 !== locked(j) || transaction !== (attempted !== void 0) || transaction && (!paid || !picked2) || recorded !== !!j.result || recorded && (!picked2 || mode2 === "simulate" || !paid && !j.result?.id) || !paid && (authorization || j.waitForStock || j.hourLimit !== void 0) || paid && (!j.baselineComplete || !authorization) || j.hosts.filter((x) => x.selected).length > 1 || !j.hosts.every((h) => h.billing === plan.billing && h.region === plan.region && plan.models.includes(h.gpu)))
      return false;
    if (paid && (j.hourLimit !== void 0 || !transaction && phase !== "READY" && phase !== "STOPPED"))
      assertAuthorized(j, j.started);
    if (picked2) {
      const row = j.hosts.find((h) => h.selected);
      if (!transaction && !recorded && !(phase === "READY" && !paid) || !picked2.selected || !row || !sameOffer(row, picked2) || row.free !== picked2.free || row.enabled !== picked2.enabled || !j.checks)
        return false;
      if (j.hourLimit !== void 0 && reasons(picked2, plan, attempted ?? picked2.at, j.hourLimit).length)
        return false;
    }
    return !attempted || attempted >= j.last;
  }
  function validState(s2) {
    if (!object(s2) || !int(s2.revision) || !Array.isArray(s2.logs) || s2.logs.length > 300 || !s2.logs.every(
      (e) => object(e) && int(e.time, 1) && nonempty(e.message, 220) && issues.some((k) => k === e.kind) && ["信息", "警告", "错误"].some((l) => l === e.level)
    ) || s2.catalogs !== void 0 && (!Array.isArray(s2.catalogs) || s2.catalogs.length > 12 || !s2.catalogs.every(catalog) || new Set(s2.catalogs.map((c) => c.region)).size !== s2.catalogs.length || new Set(s2.catalogs.map((c) => c.account)).size > 1))
      return false;
    presets(s2.presets);
    if (s2.settings !== void 0) {
      if (!object(s2.settings) || Object.keys(s2.settings).length !== 3) return false;
      runSettings(s2.settings);
    }
    return (s2.job === void 0 || storedJob(s2.job)) && (s2.pendingOrder === void 0 || storedJob(s2.pendingOrder) && s2.pendingOrder.phase === "VERIFYING" && s2.job && s2.job.mode !== "once" && s2.pendingOrder.id !== s2.job.id) && (s2.bind === void 0 || object(s2.bind) && int(s2.bind.at, 1) && int(s2.bind.tab) && page(s2.bind.page) && (s2.bind.reviewFor === void 0 || nonempty(s2.bind.reviewFor)));
  }
  function savedState(s2) {
    try {
      if (validState(s2)) return;
    } catch {
    }
    check(false, "本地任务记录不完整，请先核对官网订单，禁止清除记录", "任务");
  }

  // src/panel/sync.ts
  function followActivePage(canRead, scan) {
    let timer, token = 0, stopped = false;
    const delays = [80, 200, 500, 1e3, 2e3, 3500];
    function schedule() {
      if (stopped) return;
      const current = ++token;
      clearTimeout(timer);
      function retry(index) {
        if (current !== token || index >= delays.length || !canRead()) return;
        timer = setTimeout(async () => {
          if (current !== token || !canRead()) return;
          try {
            if (await scan(index === delays.length - 1)) return;
          } catch {
          }
          retry(index + 1);
        }, delays[index]);
      }
      retry(0);
    }
    function updated(_id, change, tab) {
      if (tab.active && (change.url || change.status)) schedule();
    }
    chrome.tabs.onActivated.addListener(schedule);
    chrome.tabs.onUpdated.addListener(updated);
    chrome.windows?.onFocusChanged?.addListener(schedule);
    schedule();
    function stop() {
      stopped = true;
      ++token;
      clearTimeout(timer);
      chrome.tabs.onActivated.removeListener(schedule);
      chrome.tabs.onUpdated.removeListener(updated);
      chrome.windows?.onFocusChanged?.removeListener(schedule);
    }
    return { schedule, stop };
  }

  // src/panel/index.ts
  var $ = (id2) => document.getElementById(id2);
  var input = (id2) => $(id2);
  var select = (id2) => $(id2);
  var val = (id2) => input(id2).value.trim();
  var visible = (id2, show) => {
    const e = $(id2);
    if (e.hidden === show) e.hidden = !show;
  };
  var write = (id2, s2) => {
    const e = $(id2);
    if (e.textContent !== String(s2)) e.textContent = String(s2);
  };
  var disable = (id2, b) => {
    const e = input(id2);
    if (e.disabled !== b) e.disabled = b;
  };
  var element = (type, text2, cls = "") => {
    const node = document.createElement(type);
    node.textContent = text2;
    node.className = cls;
    return node;
  };
  var split = (v) => v.split(/[,，、\n]+/).map((x) => x.trim()).filter(Boolean);
  var runKeys = ["interval", "minutes", "failures"];
  var consentKey = "";
  var closed = false;
  var pageSync;
  function fillSettings(settings) {
    for (const k of runKeys) input(k).value = String(settings[k]);
  }
  var strings = ["cuda", "driver"];
  var nums = ["count", "interval", "failures", "minutes", "minExpand"];
  var s = { presets: [], logs: [], revision: 0 };
  var mode = "simulate";
  var pending = false;
  var storageInvalid = false;
  var scanning = false;
  var lastBind;
  var initialized = false;
  var modelEdits = false;
  var countEdits = false;
  var copyDraft = false;
  var chipKey = "";
  var savedNames = "";
  var editingName = "";
  var lastAccount = "";
  var lastSource = "";
  function notice(message = "") {
    if (storageInvalid) message = "本地记录无法核实，已禁止启动。请保留扩展数据，核对官网订单，检查存储后重开侧栏。";
    const id2 = $("plans").open ? "planError" : "notice";
    write(id2, message);
    visible(id2, !!message);
  }
  async function send(op, data, job = s.job?.id) {
    notice();
    try {
      const r = await chrome.runtime.sendMessage({
        channel: "watch-panel",
        op,
        input: data,
        job,
        revision: s.revision
      });
      if (!r?.ok) throw new Error(r?.message || "后台未响应");
      return true;
    } catch (e) {
      notice(
        e instanceof Error && /[\u4e00-\u9fff]/.test(e.message) ? e.message : "后台连接中断，请重新打开侧栏并核对任务，勿重复下单"
      );
      return false;
    }
  }
  function on(id2, run) {
    $(id2).onclick = () => {
      notice();
      void Promise.resolve().then(run).catch((e) => notice(e.message));
    };
  }
  function download(name, content) {
    const a = document.createElement("a");
    a.download = name;
    a.href = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5e3);
  }
  function fromForm() {
    const p = {
      ...defaults,
      models: split(val("models")),
      copy: input("copy").checked,
      extraPage: input("extraPage").checked,
      region: val("region"),
      cuda: val("cuda"),
      driver: val("driver")
    };
    for (const key of nums) p[key] = val(key) === "" ? NaN : Number(val(key));
    return validate(p);
  }
  function fill(p) {
    for (const k of [...strings, ...nums]) input(k).value = String(p[k]);
    input("models").value = p.models.join(", ");
    input("copy").checked = p.copy;
    input("extraPage").checked = p.extraPage;
  }
  function updateSource(reset = false) {
    const page2 = s.bind?.page;
    const pick = page2?.kind === "list" ? page2.sources.find((x) => x.id === val("source")) : void 0;
    const clone = page2?.kind === "clone" ? page2 : void 0;
    const off = pick?.status === "已关机";
    const hasSources = page2?.kind === "list" && page2.sources.length > 0;
    const region = pick?.region || clone?.region;
    write("region", region || "");
    $("region").title = "跟随源实例，仅支持同地区克隆";
    write("sourceState", pick?.status || (clone ? "克隆页" : !page2 ? "未连接" : hasSources ? "待选择" : "列表为空"));
    $("sourceState").classList.toggle("ok", off || !!clone);
    write(
      "identity",
      pick ? pick.id + " · " + pick.gpu + " × " + pick.count : clone ? (clone.name ? clone.name + " · " : "") + clone.sourceId : page2 ? "" : "登录 AutoDL 并打开容器实例列表或克隆页，扩展会自动读取。"
    );
    input("copy").checked = clone?.copy ?? copyDraft;
    visible("copySwitch", hasSources);
    visible("diskHint", !!clone);
    write("diskHint", clone ? (clone.copy ? "含数据盘" : "仅系统盘") + " · 从实例列表重新进入可更改" : "");
    if (reset && !val("presets") && (pick || clone)) {
      if (!modelEdits) input("models").value = clone ? clone.models.join(", ") : pick?.gpu ?? "";
      if (!countEdits) input("count").value = String(clone?.count ?? pick?.count ?? 1);
    }
    disable("copy", !!clone);
    visible("sourcePicker", hasSources);
  }
  function drawModels() {
    const page2 = s.bind?.page, region = val("region");
    const picked2 = split(val("models"));
    const suggestion = page2 ? modelSuggestions(page2, region, s.catalogs ?? [], Date.now()) : { choices: [], caption: "" };
    const box = $("available");
    const key = JSON.stringify(suggestion);
    if (key !== chipKey) {
      chipKey = key;
      write("modelOrigin", suggestion.caption);
      visible("modelOrigin", !!suggestion.caption);
      const top = box.scrollTop;
      box.replaceChildren(
        ...suggestion.choices.map((name) => {
          const b = element("button", name);
          b.onclick = () => {
            const values = split(val("models"));
            const selected = values.includes(name);
            if (!selected && values.length >= 8) return notice("最多选择 8 种型号，请先取消一个");
            input("models").value = (selected ? values.filter((x) => x !== name) : [...values, name]).join(", ");
            input("models").dispatchEvent(new Event("input", { bubbles: true }));
          };
          return b;
        })
      );
      box.scrollTop = top;
    }
    for (const b of box.children) {
      const selected = String(picked2.includes(b.textContent));
      if (b.getAttribute("aria-pressed") !== selected) b.setAttribute("aria-pressed", selected);
    }
  }
  function binding() {
    const page2 = s.bind?.page, box = select("source"), before = page2?.account === lastAccount ? lastSource : "";
    box.replaceChildren();
    if (page2?.kind === "list") {
      box.add(new Option("请选择源实例（" + page2.sources.length + "）", ""));
      for (const item of page2.sources)
        box.add(
          new Option((item.name || item.gpu) + " · " + item.machine + " · " + item.status + " · " + item.id, item.id)
        );
      if (page2.sources.some((x) => x.id === before)) box.value = before;
      else if (!before && page2.sources.length === 1) box.value = page2.sources[0].id;
    } else if (page2?.kind === "clone") {
      box.add(new Option(page2.name || page2.sourceId, page2.sourceId));
    } else box.add(new Option("请打开 AutoDL 实例列表或克隆页", ""));
    if (page2) {
      lastAccount = page2.account;
      lastSource = page2.kind === "list" ? box.value || before : before || box.value;
    }
    disable("source", !page2 || page2.kind === "clone" || !page2.sources.length);
    updateSource(true);
    const saved = s.presets.find((p) => p.name === val("presets"));
    if (saved && page2 && (val("region") && saved.plan.region !== val("region") || saved.plan.copy !== input("copy").checked)) {
      input("presets").value = "";
      editingName = "";
      notice("来源地区或磁盘选项已改变，请核对当前草稿");
    }
  }
  function presetEdited() {
    if (!val("presets")) return;
    editingName = val("presets");
    input("presets").value = "";
    modelEdits = countEdits = true;
  }
  function waitForStock() {
    return mode === "once" ? input("untilStock").checked : mode === "watch" && input("permission").checked;
  }
  function limitCents() {
    return money(val("hourLimit")) || void 0;
  }
  function grantScope() {
    if (!s.bind || mode !== "once") return "";
    const plan = fromForm();
    const cents = limitCents();
    return cents ? scope(s.bind.page.account, val("source"), plan, waitForStock(), cents) : "";
  }
  function draftProblem() {
    const p = s.bind?.page;
    if (!p) return "请先打开已登录的实例列表或克隆页";
    if (p.kind === "clone" && p.loading) return "型号已识别，正在等待主机表。若未更新，请点读取当前页";
    if (p.kind === "clone" && p.billing !== "按量计费") return "仅支持按量计费，请先在官网调整并重新读取";
    if (p.kind === "list") {
      if (!p.sources.length) return "当前列表没有实例，请核对账号和筛选后重新读取";
      const item = p.sources.find((x) => x.id === val("source"));
      if (!item) return lastSource ? "当前列表未显示上次来源，请检查筛选或重新选择" : "请选择一个已关机的源实例";
      if (item.status !== "已关机") return "该来源未关机，请切换到已关机的实例";
      if (mode === "once" && !p.complete) return "请清空列表筛选并在同一页显示全部实例";
    }
    try {
      const plan = fromForm();
      if (p.kind === "clone") {
        const missing = plan.models.filter((x) => !p.choices.includes(x));
        if (missing.length) return "本页未提供 " + missing.join("、") + "，请使用页面型号";
        if (p.counts && !p.counts.length) return "官网暂无可选卡数，请检查网页并重新读取";
        if (p.counts && !p.counts.includes(plan.count)) return "单机可选卡数为 " + p.counts.join("、") + "，请调整";
      }
    } catch (error) {
      return error instanceof Error ? error.message : "请核对任务设置";
    }
    return "";
  }
  var reviewing = () => mode === "once" && editable(s.job) && !!(s.pendingOrder || unresolved(s.job));
  function drawAuthorization() {
    if (storageInvalid) {
      disable("start", true);
      return;
    }
    const j = s.job;
    const review = reviewing();
    const active = mode === "once" && !locked(j) && !review;
    const problem = editable(j) && !review ? draftProblem() : "";
    visible("authorization", active && !problem);
    visible("waitChoice", active && !problem);
    $("start").title = pending || scanning ? "正在读取页面，请稍候" : problem || (active && !input("payConsent").checked ? "请核对并勾选本次授权" : "");
    visible("blocked", !!problem && !!s.bind);
    write("blocked", problem);
    if (active) {
      const limit = limitCents();
      disable("hourLimit", pending);
      input("hourLimit").setAttribute("aria-invalid", String(!limit && !!val("hourLimit")));
      write(
        "limitHint",
        limit ? "单卡价 × 卡数 ≤ " + formatMoney(limit) + "/时。报价不锁价，按开机时平台价计费至关机。" : "请输入本次整机上限，须大于 0，最多两位小数。"
      );
      write(
        "grantText",
        waitForStock() ? "已确认平台允许每 " + val("interval") + " 秒监测及自动下单。" : "已确认平台允许本轮自动下单。"
      );
      if (problem) write("scope", problem);
      else {
        const p = fromForm();
        write(
          "scope",
          val("source") + " · " + p.region + " · " + p.models.join(" / ") + " × " + p.count + " · " + (p.copy ? "含数据盘" : "仅系统盘") + "。" + (waitForStock() ? "持续等卡，最长 " + p.minutes + " 分钟" : "只检查一轮，无卡即结束") + "。开机 1 台，按量计费，不扩容。"
        );
      }
      if (problem || !limit || grantScope() !== consentKey) input("payConsent").checked = false;
      write("authLink", limit ? "查看并勾选本次授权 ↑" : "填写整机报价上限 ↑");
      visible("authLink", !problem && !input("payConsent").checked);
      disable("payConsent", !limit || !!problem || pending || scanning);
      disable("start", !limit || pending || scanning || !!problem || !input("payConsent").checked);
      return;
    }
    visible("authLink", false);
    consentKey = "";
    input("payConsent").checked = false;
    disable(
      "start",
      pending || scanning || resumable(j) && Date.now() >= j.until || !review && !resumable(j) && (!editable(j) || !!problem || mode === "watch" && !input("permission").checked)
    );
  }
  function startLabel() {
    if (pending && editable(s.job)) return "正在核对页面…";
    if (reviewing()) return "核对上次抢卡结果";
    if (resumable(s.job)) return mode === "once" ? "继续付费抢卡" : "继续任务";
    if (mode === "once") return waitForStock() ? "授权持续等卡并开机 1 台" : "授权只查一轮，匹配即开机";
    return mode === "watch" ? "开始监控" : "开始模拟（仅一轮）";
  }
  function drawControls() {
    write("runSummary", (val("interval") || "—") + " 秒 · " + (val("minutes") || "—") + " 分钟");
    write(
      "filterSummary",
      [
        val("cuda") ? "CUDA ≥ " + val("cuda") : "",
        val("driver") ? "驱动 ≥ " + val("driver") : "",
        Number(val("minExpand")) > 0 ? "可扩容 ≥ " + val("minExpand") + " GB" : "",
        input("extraPage").checked ? "多读一批" : ""
      ].filter(Boolean).join(" · ") || "不限"
    );
    for (const b of document.querySelectorAll("[data-mode]")) {
      b.classList.toggle("active", b.dataset.mode === mode);
      b.setAttribute("aria-pressed", String(b.dataset.mode === mode));
    }
    const job = s.job;
    const shown = job?.mode ?? mode;
    const badge = shown === "once" ? job?.waitForStock ?? waitForStock() ? "抢卡 · 持续等卡" : "抢卡 · 只查一轮" : shown === "watch" ? "监控提醒" : "模拟检查";
    write("modeBadge", (job && !locked(job) ? "上次 · " : "") + badge);
    visible("consent", mode === "watch" && editable(job));
    write("permissionText", "已确认平台允许每 " + val("interval") + " 秒刷新");
    write("start", startLabel());
    drawAuthorization();
  }
  function elapsed(ms) {
    const n = Math.max(0, Math.floor(ms / 1e3));
    return [Math.floor(n / 3600), Math.floor(n / 60) % 60, n % 60].map((x) => String(x).padStart(2, "0")).join(":");
  }
  var clock;
  function timing() {
    clearTimeout(clock);
    const j = s.job, now = Date.now();
    if (j) {
      const running = busy(j) || resumable(j);
      const end = running ? Math.min(now, j.until) : j.attempted || j.ended || j.last || j.started;
      if (running && now < j.until && !document.hidden && !$("task").hidden)
        clock = setTimeout(timing, j.next && j.plan.interval < 1 ? 100 : 1e3);
      if (resumable(j) && now >= j.until) {
        disable("start", true);
        write("reason", "任务已到期，请停止后重新开始");
      }
      write("duration", elapsed(end - j.started));
      const unit = j.plan.interval < 1 ? 100 : 1e3;
      const due = Math.max(0, Math.ceil((Math.min(j.next, j.until) - now) / unit) * unit / 1e3);
      const next = j.next >= j.until ? "结束" : j.phase === "BACKOFF" ? "重试" : "刷新";
      write(
        "timing",
        "最近读取 " + formatTime(j.last) + (busy(j) && j.next ? due ? " · " + due + " 秒后" + next : " · 正在" + next : "") + (j.last && (!busy(j) || now < j.last || now - (j.hosts[0]?.at ?? j.last) > FRESH) ? " · 历史快照" : "")
      );
    }
  }
  var displayedRows = "";
  var snapshotExpiry;
  function renderRows() {
    clearTimeout(snapshotExpiry);
    const p = s.bind?.page, j = s.job;
    const current = !editable(j);
    const useJob = j && (current || !p || p.kind === "list" && p.account === j.account && (!val("source") || val("source") === j.sourceId) && p.sources.some((x) => x.id === j.sourceId));
    const rows2 = useJob ? j.hosts : p?.kind === "clone" ? p.hosts : [];
    write("total", rows2.length);
    if ($("hosts").hidden || document.visibilityState === "hidden") return;
    let plan;
    try {
      plan = useJob ? j.plan : fromForm();
    } catch {
    }
    const box = $("rows");
    const at = rows2[0]?.at ?? 0, age = Date.now() - at;
    const historical = !!useJob && !busy(j) || age < 0 || age > FRESH;
    if (rows2.length && !historical) snapshotExpiry = setTimeout(renderRows, FRESH - age + 1);
    const source2 = useJob ? j.sourceId : p?.kind === "clone" ? p.sourceId : "";
    const description = useJob ? current ? "当前任务" : "上次任务" : "当前页";
    write(
      "snapshot",
      rows2.length ? description + " · " + source2 + "\n页面加载 " + formatTime(at) + " · 读取 " + formatTime(useJob ? j.last : s.bind?.at ?? 0) + (historical ? " 历史快照" : "") + " · " + rows2.length + " 行 · " + (useJob ? "按任务条件" : plan ? "按当前草稿" : "请补全条件") : ""
    );
    const empty = rows2.length ? "本次没有候选主机" : !useJob && p?.kind === "clone" ? p.loading ? "正在等待主机表与网页筛选同步。" : "当前网页暂未显示主机行，请在加载完成后重读。" : useJob && j.last ? "本轮未读到主机行。" : "读取克隆选机页后，这里会显示已加载的主机。";
    const limit = useJob ? j.hourLimit : mode === "once" && !reviewing() ? limitCents() : void 0;
    const key = JSON.stringify([inventoryKey(rows2), plan, limit, input("only").checked, historical, empty]);
    if (displayedRows === key) return;
    displayedRows = key;
    box.replaceChildren();
    const list = rows2.map((h) => ({ h, r: plan ? reasons(h, plan, h.at, limit) : ["未设置条件"] }));
    for (const { h, r } of list) {
      if (r.length && input("only").checked) continue;
      const div = element("div", "", "card"), head = element("div", "", "row");
      head.append(
        element("b", h.id + " · " + h.gpu),
        element(
          "span",
          r.length ? "未匹配" : historical ? "当时匹配" : "候选",
          "tag " + (r.length || historical ? "" : "ok")
        )
      );
      div.append(
        head,
        element("p", h.region + "　空闲 " + h.free + " / " + h.total + "　" + formatMoney(h.cents) + "/卡/时"),
        element(
          "div",
          "每卡 " + (h.cpu ?? "—") + " 核 · " + (h.memory ?? "—") + " GB　显存 " + (h.vram ?? "—") + " GB"
        ),
        element("div", "数据盘 " + (h.disk ?? "—") + " GB · 可扩容 " + (h.expand ?? "—") + " GB"),
        element("p", h.cpuModel + " · 驱动 " + (h.driver || "—") + " · CUDA " + (h.cuda || "—"))
      );
      if (r.length) div.append(element("div", r.join(" · "), "bad"));
      box.append(div);
    }
    if (!box.children.length) box.append(element("div", empty, "empty"));
  }
  function logEntries() {
    const level = val("level");
    return s.logs.filter((e) => !level || e.level === level);
  }
  var displayedLog = "";
  function renderLogs() {
    const box = $("entries");
    const key = JSON.stringify([s.logs.length, s.logs[0], val("level")]);
    if (displayedLog === key) return;
    displayedLog = key;
    box.replaceChildren();
    const list = logEntries();
    for (const e of list) {
      const row = element("div", "", e.level === "错误" ? "error" : "");
      row.append(
        element("b", new Date(e.time).toLocaleString("zh-CN") + " · " + e.level + " / " + e.kind),
        document.createTextNode(diagnostic(e.message))
      );
      box.append(row);
    }
    if (!list.length) box.append(element("div", "暂无相关日志", "empty"));
  }
  function logText() {
    return logEntries().map(
      (e) => new Date(e.time).toLocaleString("zh-CN") + " [" + e.level + "/" + e.kind + "] " + diagnostic(e.message)
    ).join("\n");
  }
  function picked(j) {
    const h = j?.picked;
    visible(
      "chosen",
      !!h && (j?.phase === "READY" || j?.phase === "CONFIRMING" || j?.phase === "VERIFYING" || !!j?.result)
    );
    visible("confirmedFailure", false);
    visible("acknowledge", false);
    if (!j || !h) return;
    const order = j.phase === "VERIFYING";
    const parent = j === s.pendingOrder ? $("task") : $("reportBody");
    if ($("chosen").parentElement !== parent) {
      if (j === s.pendingOrder) $("report").after($("chosen"));
      else parent.append($("chosen"));
    }
    const total = h.cents === null ? null : h.cents * j.plan.count;
    write(
      "pick",
      (order ? j.sourceId + " · " + (j.plan.copy ? "含数据盘" : "仅系统盘") + "\n" : "") + h.id + " · " + h.gpu + " × " + j.plan.count + " · " + j.plan.region + "\n网页报价 " + formatMoney(total) + "/时 · 无额外日费" + (j.hourLimit ? "\n本次报价上限 " + formatMoney(j.hourLimit) + "/时" : "")
    );
    if (j.result) write("outcome", j.result.id ? j.result.id + " · " + j.result.status : j.result.status);
    visible("outcome", !!j.result);
    write(
      "pickHeading",
      j.phase === "RECORDED" ? "已记录的抢卡结果" : j.phase === "VERIFYING" ? "待核对订单" : "已核对的主机"
    );
    visible("tracking", reviewTarget(s)?.id === j.id && editable(s.job));
    const b = s.bind;
    const page2 = b && b.reviewFor === j.id && b.page.account === j.account && b.page.kind === "list" ? b.page : void 0;
    const { target, canReject } = reviewEvidence(j, page2);
    visible("record", !!target);
    visible("acknowledge", order && !target);
    visible("confirmedFailure", canReject);
    write(
      "reviewHint",
      target ? "有一个新增 ID 与主机和规格一致，请先在官网确认归属。" : !j.baselineComplete ? "启动时列表不完整，请在官网自行核对结果。" : !page2 ? "请刷新同账号实例列表，核对官网订单和新 ID。" : !page2.complete ? "清空搜索和筛选，在同一页显示全部实例后重读。" : canReject ? "目标主机暂未发现新实例。只有官网明确拒绝且无待处理订单时才可确认失败。" : order ? "无法唯一核实订单，请查看官网。已核实成功时可只记录结果。" : "未找到唯一匹配的新 ID。手动创建后请刷新列表再核对。"
    );
    if (target) write("record", "确认抢到 · " + target.id);
    $("record").onclick = (event) => {
      if (event.isTrusted && target) void send("review", target.id, j.id);
    };
  }
  function render(state) {
    if (closed || storageInvalid || state.revision < s.revision) return;
    const previous = s.job;
    const prev = val("presets");
    const previousPreset = prev && s.presets.find((x) => x.name === prev);
    s = state;
    const j = s.job, lock = locked(j), page2 = s.bind?.page, key = page2 ? JSON.stringify([
      s.bind?.tab,
      page2.documentKey,
      page2.account,
      page2.kind,
      page2.kind === "list" ? page2.sources : [page2.sourceId, page2.name, page2.copy, page2.region, page2.billing, page2.count, page2.models]
    ]) : "";
    const samePreset = previousPreset && JSON.stringify(previousPreset.plan) === JSON.stringify(s.presets.find((x) => x.name === prev)?.plan);
    if (previousPreset && !samePreset) {
      input("presets").value = "";
      editingName = "";
      modelEdits = countEdits = true;
    }
    const names2 = JSON.stringify(s.presets.map((x) => x.name));
    if (savedNames !== names2) {
      savedNames = names2;
      select("presets").replaceChildren(
        new Option("自定义方案", ""),
        ...s.presets.map((x) => new Option(x.name, x.name))
      );
      if (samePreset) select("presets").value = prev;
    }
    if (!initialized) {
      initialized = true;
      if (s.settings)
        try {
          fillSettings(runSettings(s.settings));
        } catch {
          notice("保存的运行设置无效，已使用默认值");
        }
    }
    const editable2 = editable(j);
    if (j && !editable2) mode = j.mode;
    const finished = !editable(previous) && editable2 || locked(previous) && !lock;
    if (finished) {
      if (j?.phase === "RECORDED" || j?.phase === "REJECTED") mode = "simulate";
      input("permission").checked = false;
      consentKey = "";
      if (!pending) pageSync?.schedule();
    }
    if (editable2 && (key !== lastBind || finished)) {
      binding();
      lastBind = key;
      consentKey = "";
      input("permission").checked = false;
    }
    const history = !!j && !lock;
    const report = $("report");
    visible("report", !!j);
    if (j && (previous?.id !== j.id || previous.phase !== j.phase)) {
      report.open = !history;
      if (!$("task").hidden && (finished || !editable2)) document.querySelector("main").scrollTop = 0;
    }
    visible("pendingOrder", !!s.pendingOrder && !editable2);
    if (s.pendingOrder)
      write(
        "pendingOrder",
        "另有待核对订单 · " + s.pendingOrder.sourceId + "。当前任务结束后可核对，暂不能再次付费。"
      );
    visible("draft", editable2 && !!(unresolved(j) || s.pendingOrder));
    visible("settings", editable2);
    visible("modes", editable2);
    visible("stats", !!j && !unresolved(j));
    visible("start", editable2 || resumable(j));
    visible("pause", busy(j));
    visible("stop", lock && !unresolved(j));
    visible("controls", j?.phase !== "CONFIRMING" && (!editable2 || !$("task").hidden));
    disable("forget", lock || !!s.pendingOrder);
    $("forget").title = lock || s.pendingOrder ? "请先结束当前任务并核对所有订单" : "保留方案和运行设置";
    $("task").dataset.status = history ? "history" : unresolved(j) || j?.phase === "PAUSED" || j?.phase === "BACKOFF" || j?.phase === "LOGIN_REQUIRED" ? "warning" : "live";
    const tab = !editable2 && j ? j.tab : s.bind?.tab;
    const connected = editable2 ? !!page2 : j?.phase !== "LOGIN_REQUIRED" && j.tab >= 0 && j.listTab >= 0;
    const label = editable2 ? page2?.kind === "list" ? "实例列表" : "克隆选机" : j?.checks ? "受控选机页" : "任务页";
    write(
      "connected",
      connected ? (editable2 ? "当前页 " : "") + "#" + tab + " · " + label : j?.phase === "LOGIN_REQUIRED" ? "需重新登录" : editable2 ? "等待连接 AutoDL" : busy(j) ? "准备连接选机页" : "任务标签已关闭"
    );
    $("connection").classList.toggle("good", connected);
    visible("focus", !editable2 && !!j && j.tab >= 0);
    const refreshing = j && continuous(j) && j.checks && (j.phase === "PRECHECK" || j.phase === "MONITORING" && !j.next);
    const title = j?.phase === "READY" ? !j.picked ? j.hosts.length ? "本轮未匹配" : "本轮未读到主机行" : j.mode === "watch" ? "已发现主机" : "模拟命中" : j ? phases[j.phase] : "";
    write("phase", refreshing ? "刷新库存中" : title);
    visible("pastSource", history);
    if (history) write("pastSource", "来源 " + j.sourceId + " · " + (j.plan.copy ? "含数据盘" : "仅系统盘"));
    write("reason", j?.reason ?? "");
    const h = j?.picked;
    const result = j?.result?.id ?? (h && j?.phase === "READY" ? h.id + " · " + h.gpu + " × " + j.plan.count + " · " + formatMoney(h.cents === null ? null : h.cents * j.plan.count) + "/时" : j?.phase === "READY" ? "仅查一轮，未提交" : "");
    write("brief", history ? [result, formatTime(j.ended || j.last)].filter(Boolean).join(" · ") : "");
    write("checks", j?.checks ?? 0);
    write("hits", j?.hosts.filter((h2) => !reasons(h2, j.plan, h2.at, j.hourLimit).length).length ?? 0);
    disable("settings", !editable2 || pending);
    disable("pause", !busy(j));
    disable("stop", !lock || unresolved(j));
    visible("scan", editable2);
    disable("scan", scanning || !editable2 || pending);
    for (const b of document.querySelectorAll("[data-mode]")) b.disabled = !editable2 || pending;
    drawControls();
    visible("diagnosis", !editable2 && !unresolved(j));
    write("jobHeading", "当前任务");
    if (j && !$("diagnosis").hidden)
      write(
        "jobInfo",
        j.source.id + " · " + j.plan.region + " · " + (j.mode === "once" ? "授权 1 台，整机报价 ≤ " + formatMoney(j.hourLimit ?? null) + "/时，按开机价付费至关机" : "不会自动付费") + "\n" + j.plan.models.join("、") + " × " + j.plan.count + " · " + (j.plan.copy ? "含数据盘" : "仅系统盘") + "\nCUDA " + (j.plan.cuda ? "≥ " + j.plan.cuda : "不限") + " · 驱动 " + (j.plan.driver ? "≥ " + j.plan.driver : "不限") + " · 可扩容 ≥ " + j.plan.minExpand + " GB\n" + (continuous(j) ? "持续等卡 · 每轮读完等 " + j.plan.interval + " 秒 · 最长 " + j.plan.minutes + " 分钟\n连续异常 " + j.errors + "/" + j.plan.failures : "只检查一轮，无卡即结束") + (j.lastError && !j.reason.includes(j.lastError) ? "\n最近异常 · " + j.lastError : "")
      );
    if (editable2) drawModels();
    picked(editable2 && s.pendingOrder ? s.pendingOrder : j);
    timing();
    renderRows();
    if (!$("logs").hidden) renderLogs();
  }
  for (const b of document.querySelectorAll("[data-view]"))
    b.onclick = () => {
      for (const peer of document.querySelectorAll("[data-view]")) peer.classList.toggle("active", b === peer);
      for (const v of ["task", "hosts", "logs"]) visible(v, v === b.dataset.view);
      visible("controls", s.job?.phase !== "CONFIRMING" && (!editable(s.job) || b.dataset.view === "task"));
      timing();
      renderRows();
      if (b.dataset.view === "logs") renderLogs();
      document.querySelector("main").scrollTop = 0;
    };
  function resetConsent() {
    consentKey = "";
    input("payConsent").checked = false;
    input("permission").checked = false;
    drawControls();
  }
  for (const b of document.querySelectorAll("[data-mode]"))
    b.onclick = () => {
      if (mode === b.dataset.mode) return;
      mode = b.dataset.mode;
      resetConsent();
      if (!$("authorization").hidden) input("hourLimit").scrollIntoView?.({ block: "center" });
    };
  $("settings").addEventListener("input", (event) => {
    if (event.target !== input("presets") && event.target !== input("source")) presetEdited();
    write("savedRun", "");
    if (!scanning) notice();
    resetConsent();
  });
  input("source").onchange = () => {
    const page2 = s.bind?.page;
    lastSource = val("source");
    if (page2?.kind === "list" && val("presets") && s.presets.find((p) => p.name === val("presets"))?.plan.region !== page2.sources.find((x) => x.id === val("source"))?.region)
      input("presets").value = "";
    updateSource(true);
    drawModels();
    renderRows();
    resetConsent();
  };
  input("models").oninput = () => {
    modelEdits = true;
    drawModels();
  };
  input("count").oninput = () => {
    countEdits = true;
  };
  input("copy").onchange = () => {
    copyDraft = input("copy").checked;
  };
  input("permission").onchange = () => {
    consentKey = "";
    input("payConsent").checked = false;
    drawAuthorization();
  };
  $("waitChoice").onchange = resetConsent;
  input("hourLimit").oninput = resetConsent;
  input("payConsent").onchange = (event) => {
    consentKey = "";
    if (event.isTrusted && input("payConsent").checked) {
      try {
        consentKey = grantScope();
      } catch {
        input("payConsent").checked = false;
      }
    }
    drawAuthorization();
  };
  on("resetRun", async () => {
    const before = runKeys.map(val).join("/");
    if (!await send("settings", null)) return;
    if (runKeys.map(val).join("/") !== before) {
      notice("已恢复本机默认值，保留刚编辑的草稿");
      return;
    }
    fillSettings(defaults);
    presetEdited();
    resetConsent();
    write("savedRun", "已恢复默认");
  });
  on("saveRun", async () => {
    const next = runSettings({
      interval: Number(val("interval")),
      minutes: Number(val("minutes")),
      failures: Number(val("failures"))
    });
    if (await send("settings", next) && runKeys.every((k) => Number(val(k)) === next[k]))
      write("savedRun", "已保存到本机");
  });
  input("level").onchange = renderLogs;
  input("only").onchange = renderRows;
  input("presets").onchange = () => {
    const preset = s.presets.find((x) => x.name === val("presets"));
    editingName = "";
    if (preset) {
      if (val("region") && preset.plan.region !== val("region")) {
        notice("方案与源实例地区不同，未切换");
        input("presets").value = "";
        return;
      }
      if (s.bind?.page.kind === "clone" && preset.plan.copy !== s.bind.page.copy) {
        notice("数据盘选项不同，未切换");
        input("presets").value = "";
        return;
      }
      fill(preset.plan);
      copyDraft = preset.plan.copy;
      modelEdits = countEdits = true;
    } else {
      modelEdits = countEdits = copyDraft = false;
      fill(defaults);
      fillSettings(s.settings ?? defaults);
      updateSource(true);
    }
    drawModels();
    resetConsent();
  };
  var dialog = $("plans");
  on("manage", () => {
    input("name").value = val("presets") || editingName;
    disable("delete", !val("presets"));
    dialog.showModal();
    input("name").select();
    notice();
  });
  dialog.onclose = () => pageSync?.schedule();
  on("close", () => dialog.close());
  on("commit", async () => {
    const name = val("name");
    const next = presets([...s.presets.filter((p) => p.name !== name), { name, plan: fromForm() }]);
    if (s.presets.some((p) => p.name === name) && !confirm("更新同名方案？")) return;
    if (await send("presets", next)) {
      acceptState((await chrome.storage.local.get("state")).state);
      dialog.close();
      if (s.presets.some((x) => x.name === name)) input("presets").value = name;
      editingName = name;
      modelEdits = countEdits = true;
      notice("方案已保存 · " + name);
    }
  });
  on("delete", async () => {
    dialog.close();
    if (val("presets") && confirm("删除当前选中方案？")) {
      editingName = "";
      await send(
        "presets",
        s.presets.filter((x) => x.name !== val("presets"))
      );
    }
  });
  on("exportPlan", () => download("AutoDL-Watch-plans.json", JSON.stringify(presets(s.presets), null, 2)));
  on("importPlan", () => input("file").click());
  input("file").onchange = async () => {
    dialog.close();
    const file = input("file").files?.[0];
    input("file").value = "";
    if (!file) return;
    try {
      if (file.size > 2e5) throw new Error("文件过大");
      const incoming = presets(JSON.parse(await file.text()));
      await send("presets", presets([...s.presets, ...incoming]));
    } catch {
      notice("导入失败，请检查格式、大小或重名。原方案已保留。");
    }
  };
  $("start").onclick = async (event) => {
    if (storageInvalid || pending || scanning || !event.isTrusted && mode === "once") return;
    if (reviewing()) {
      $("report").open = true;
      document.querySelector('[data-view="task"]')?.click();
      $("tracking").scrollIntoView({ block: "center" });
      return;
    }
    pending = true;
    disable("start", true);
    disable("settings", true);
    write("start", "正在核对页面…");
    notice();
    try {
      if (resumable(s.job)) return void await send("resume");
      if (!val("source")) throw new Error("请先选择已关机的源实例");
      const b = s.bind, plan = fromForm(), permission = waitForStock(), hourLimit = mode === "once" ? limitCents() : void 0;
      let authorization;
      if (mode === "once") {
        if (!input("payConsent").checked || !consentKey || grantScope() !== consentKey)
          throw new Error("请先核对本次授权范围");
        authorization = {
          scope: consentKey,
          platformAllowed: true,
          acceptPlatformRate: true,
          issued: Date.now()
        };
      }
      resetConsent();
      const started = await send("start", {
        tab: b.tab,
        documentKey: b.page.documentKey,
        plan,
        mode,
        sourceId: val("source"),
        permission,
        hourLimit,
        authorization
      });
      if (started && hourLimit) input("hourLimit").value = "";
    } catch (e) {
      notice(e instanceof Error ? e.message : "请检查任务设置");
    } finally {
      pending = false;
      render(s);
      if (editable(s.job)) pageSync?.schedule();
    }
  };
  for (const op of ["pause", "stop", "focus"]) on(op, () => send(op));
  $("repo").onclick = async () => {
    try {
      await chrome.tabs.create({ url: "https://github.com/Violet2726/autodl-watch", active: false });
    } catch {
      notice("仓库未打开，请在浏览器访问 github.com/Violet2726/autodl-watch");
    }
  };
  on("test", async () => {
    if (await send("test")) notice("已发送测试提醒。若未收到，请查看日志和系统通知设置。");
  });
  on("scan", async () => {
    if (scanning) return;
    scanning = true;
    drawAuthorization();
    disable("scan", true);
    write("scanLabel", "读取中…");
    try {
      if (await send("scan")) {
        notice();
        const p = s.bind?.page;
        if (p && (p.kind === "list" ? !p.sources.length : !p.hosts.length)) pageSync?.schedule();
      }
    } finally {
      scanning = false;
      write("scanLabel", "读取当前页");
      render(s);
    }
  });
  on("authLink", () => {
    const field = input(limitCents() ? "payConsent" : "hourLimit");
    field.scrollIntoView?.({ block: "center" });
    field.focus();
  });
  on("listFocus", async () => {
    if (await send("focus", "list", reviewTarget(s)?.id)) pageSync?.schedule();
  });
  $("acknowledge").onclick = (event) => {
    const order = reviewTarget(s);
    if (event.isTrusted && order?.phase === "VERIFYING" && confirm("你已在官网核实本单创建成功？将记录本人确认的结果，不关联新 ID。结果不明请取消。"))
      void send("review", "已核实抢到", order.id);
  };
  on(
    "confirmedFailure",
    () => reviewTarget(s)?.phase === "VERIFYING" && prompt(
      "仅当官网明确拒绝、无待处理弹窗且确认无新订单时，输入“确认失败”。扩展将新开列表复查。结果不明请勿解锁。"
    ) === "确认失败" && send("review", "确认失败", reviewTarget(s)?.id)
  );
  on("clear", () => confirm("清空本地日志？") && send("clear"));
  on("forget", () => confirm("清除本地页面、任务、结果与日志？预设将保留。") && send("forget"));
  on("clipboard", async () => {
    try {
      await navigator.clipboard.writeText(logText());
      notice("已复制当前筛选日志");
    } catch {
      notice("无法写入剪贴板，请改用导出日志");
    }
  });
  on("exportLog", () => download("AutoDL-Watch-log.txt", logText()));
  fill(defaults);
  write("version", "v" + chrome.runtime.getManifest().version);
  function acceptState(value) {
    try {
      savedState(value);
      if (storageInvalid && value.revision >= s.revision) {
        storageInvalid = false;
        notice();
      }
      render(value);
    } catch {
      storageInvalid = true;
      consentKey = "";
      input("payConsent").checked = false;
      input("permission").checked = false;
      disable("start", true);
      disable("forget", true);
      disable("settings", true);
      visible("tracking", false);
      visible("authorization", false);
      notice();
    }
  }
  function stateChanged(changes, area) {
    if (area === "local" && changes.state) acceptState(changes.state.newValue);
  }
  chrome.storage.onChanged.addListener(stateChanged);
  void chrome.storage.local.get("state").then((data) => {
    if (closed) return;
    if (!initialized) acceptState(data.state === void 0 ? s : data.state);
    if (chrome.tabs?.onActivated) {
      pageSync = followActivePage(
        () => !storageInvalid && !dialog.open && !pending && editable(s.job),
        async (last) => {
          if (scanning) return false;
          scanning = true;
          disable("scan", true);
          drawAuthorization();
          try {
            const r = await chrome.runtime.sendMessage({ channel: "watch-panel", op: "autoScan" });
            if (last && !r?.ok && !s.bind && editable(s.job)) {
              write("identity", (r?.message || "自动读取未完成") + "。处理后点「读取当前页」。");
            }
            return !!r?.ok && !r.retry;
          } finally {
            scanning = false;
            disable("scan", !editable(s.job) || pending);
            drawAuthorization();
          }
        }
      );
    }
  }).catch(() => acceptState(void 0));
  function refreshVisible() {
    timing();
    renderRows();
  }
  document.addEventListener("visibilitychange", refreshVisible);
  window.addEventListener(
    "pagehide",
    () => {
      closed = true;
      pageSync?.stop();
      clearTimeout(clock);
      chrome.storage.onChanged.removeListener(stateChanged);
      clearTimeout(snapshotExpiry);
      document.removeEventListener("visibilitychange", refreshVisible);
    },
    { once: true }
  );
})();
