"use strict";
(() => {
  // src/domain.ts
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
  var formatMoney = (c) => c === null ? "未知" : "¥" + (c / 100).toFixed(2);
  var formatTime = (v) => v ? new Date(v).toLocaleTimeString("zh-CN", { hour12: false }) : "—";

  // src/filters.ts
  function runSettings(input2) {
    const { interval, minutes, failures } = input2;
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
  function presets(input2) {
    check(Array.isArray(input2) && input2.length <= 50, "最多保存 50 个方案", "配置");
    const seen = /* @__PURE__ */ new Set();
    return input2.map((x) => {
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

  // src/workflow.ts
  function matchNew(job, page) {
    if (!job.baselineComplete || !job.picked || page.account !== job.account || !page.complete || !job.baseline.every((id) => page.sources.some((s2) => s2.id === id))) return [];
    const h = job.picked;
    return page.sources.filter((s2) => s2.id !== job.sourceId && !job.baseline.includes(s2.id) && s2.region === h.region && s2.machine === h.id && s2.gpu === h.gpu && s2.count === job.plan.count);
  }

  // src/catalog.ts
  var lifetime = 24 * 36e5;
  function modelSuggestions(page, region, catalogs, now) {
    const entry = catalogs.find((x) => x.account === page.account && x.region === region && now >= x.at && now - x.at < lifetime);
    if (page.kind === "clone") return { choices: entry && entry.at >= page.at ? entry.choices : page.choices, caption: "选机页型号" };
    if (entry) return { choices: entry.choices, caption: region + " · 最近读取的型号" };
    const choices = [...new Set(page.sources.filter((x) => !region || x.region === region).map((x) => x.gpu))];
    return { choices, caption: choices.length ? "实例列表中的型号 · 进入选机页自动补全" : "" };
  }

  // src/panel/sync.ts
  function followActivePage(canRead, scan) {
    let timer, token = 0;
    const delays = [80, 200, 500, 1e3, 2e3, 3500];
    function schedule() {
      const current = ++token;
      clearTimeout(timer);
      function retry(index) {
        if (current !== token || index >= delays.length || !canRead()) return;
        timer = setTimeout(async () => {
          if (current !== token || !canRead()) return;
          try {
            if (await scan()) return;
          } catch {
          }
          retry(index + 1);
        }, delays[index]);
      }
      retry(0);
    }
    function updated(_id, change, tab) {
      if (tab.active && (change.url || change.status === "complete")) schedule();
    }
    chrome.tabs.onActivated.addListener(schedule);
    chrome.tabs.onUpdated.addListener(updated);
    chrome.windows?.onFocusChanged?.addListener(schedule);
    schedule();
    return () => {
      ++token;
      clearTimeout(timer);
      chrome.tabs.onActivated.removeListener(schedule);
      chrome.tabs.onUpdated.removeListener(updated);
      chrome.windows?.onFocusChanged?.removeListener(schedule);
    };
  }

  // src/panel/index.ts
  var $ = (id) => document.getElementById(id);
  var input = (id) => $(id);
  var select = (id) => $(id);
  var val = (id) => input(id).value.trim();
  var visible = (id, show) => $(id).hidden = !show;
  var write = (id, s2) => $(id).textContent = String(s2);
  var disable = (id, b) => input(id).disabled = b;
  var element = (type, text, cls = "") => {
    const node = document.createElement(type);
    node.textContent = text;
    node.className = cls;
    return node;
  };
  var phases = { PRECHECK: "检查源实例", NAVIGATING: "进入克隆页", MONITORING: "监控中", MATCH_FOUND: "发现候选", VALIDATING: "复核配置", READY: "表单已准备", PAUSED: "已暂停", STOPPED: "已停止", BACKOFF: "等待重试", LOGIN_REQUIRED: "请重新登录", CONFIRMING: "等待官网二次确认", VERIFYING: "待人工核对", RECORDED: "已记录新实例", ERROR: "异常暂停" };
  var split = (v) => v.split(/[,，、\n]+/).map((x) => x.trim()).filter(Boolean);
  var runKeys = ["interval", "minutes", "failures"];
  var custom;
  var consentKey = "";
  function fillSettings(settings) {
    for (const k of runKeys) input(k).value = String(settings[k]);
  }
  var strings = ["region", "cuda", "driver"];
  var nums = ["count", "interval", "failures", "minutes", "minExpand"];
  var s = { presets: [], logs: [], revision: 0 };
  var mode = "simulate";
  var pending = false;
  var lastBind = 0;
  var lastJob = "";
  var showJob = false;
  var modelEdits = false;
  var lastContext = "";
  var chipKey = "";
  function notice(message = "") {
    write("notice", message);
    visible("notice", !!message);
  }
  async function send(op, data) {
    notice();
    try {
      const r = await chrome.runtime.sendMessage({ channel: "watch-panel", op, input: data });
      if (!r?.ok) throw new Error(r?.message || "后台未响应");
      return true;
    } catch (e) {
      notice(e instanceof Error ? e.message : "请重新打开侧边栏");
      return false;
    }
  }
  function on(id, run) {
    $(id).onclick = () => {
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
    for (const key of nums) p[key] = Number(val(key));
    return validate(p);
  }
  function fill(p) {
    for (const k of [...strings, ...nums]) input(k).value = String(p[k]);
    input("models").value = p.models.join(", ");
    input("copy").checked = p.copy;
    input("extraPage").checked = p.extraPage;
  }
  function updateSource(reset = false) {
    const page = s.bind?.page;
    const pick = page?.kind === "list" ? page.sources.find((x) => x.id === val("source")) : void 0;
    const clone = page?.kind === "clone" ? page : void 0;
    const off = pick?.status === "已关机";
    input("region").value = pick?.region || clone?.region || "";
    write("sourceState", pick?.status || (clone ? "克隆页" : page ? "待选择" : "未连接"));
    $("sourceState").classList.toggle("ok", off || !!clone);
    write("identity", pick ? [pick.id, pick.region + " · " + pick.machine + " · " + pick.gpu + " × " + pick.count, off ? "" : "请先手动关机，助手不会关机"].filter(Boolean).join("\n") : clone ? [clone.sourceId, clone.region + " · " + clone.billing + " · " + (clone.copy ? "复制数据盘" : "仅系统盘"), "开始时将再次核对实例列表"].join("\n") : "只接受已关机的源实例，不会自动关机。");
    if (clone) {
      input("copy").checked = clone.copy;
      if (reset && !val("presets")) {
        input("models").value = clone.models.join(", ");
        input("count").value = String(clone.count);
      }
    }
    if (pick && reset && !val("presets")) {
      input("models").value = pick.gpu;
      input("count").value = String(pick.count);
    }
    disable("copy", !!clone);
  }
  function drawModels() {
    const page = s.bind?.page, region = val("region");
    const picked2 = split(val("models"));
    const suggestion = page ? modelSuggestions(page, region, s.catalogs ?? [], Date.now()) : { choices: [], caption: "" };
    const key = JSON.stringify([suggestion, picked2]);
    if (key === chipKey) return;
    chipKey = key;
    write("modelOrigin", suggestion.caption);
    visible("modelOrigin", !!suggestion.caption);
    const box = $("available"), top = box.scrollTop;
    box.replaceChildren();
    for (const name of suggestion.choices) {
      const selected = picked2.includes(name);
      const b = element("button", (selected ? "✓ " : "+ ") + name);
      b.setAttribute("aria-pressed", String(selected));
      b.onclick = () => {
        input("models").value = (selected ? picked2.filter((x) => x !== name) : [...picked2, name]).join(", ");
        modelEdits = true;
        drawModels();
        resetConsent();
      };
      box.append(b);
    }
    box.scrollTop = top;
  }
  function binding() {
    const page = s.bind?.page, box = select("source"), before = box.value;
    box.replaceChildren();
    if (page?.kind === "list") {
      box.add(new Option("请选择源实例（" + page.sources.length + "）", ""));
      for (const item of page.sources) box.add(new Option((item.name || item.gpu) + " · " + item.machine + " · " + item.id + " · " + item.status, item.id));
      if (page.sources.some((x) => x.id === before)) box.value = before;
      else if (page.sources.length === 1) box.value = page.sources[0].id;
    } else if (page?.kind === "clone") {
      box.add(new Option(page.name || page.sourceId, page.sourceId));
    } else box.add(new Option("请先读取 AutoDL 页面", ""));
    const current = JSON.stringify([page?.account, box.value]);
    if (current !== lastContext) modelEdits = false;
    lastContext = current;
    updateSource(!modelEdits);
  }
  function grantScope() {
    if (!s.bind || mode !== "once") return "";
    const plan = fromForm();
    const key = scope(s.bind.page.account, val("source"), plan, input("permission").checked);
    return key;
  }
  function drawAuthorization() {
    const active = mode === "once" && !locked(s.job);
    visible("authorization", active);
    if (active) {
      let valid = false;
      try {
        const key = grantScope();
        const p = fromForm();
        if (!key) throw new Error("请先读取网页");
        valid = true;
        write("scope", val("source") + " · " + p.region + " · " + p.models.join(" / ") + " × " + p.count + " · " + (p.copy ? "含数据盘" : "仅系统盘") + "。" + p.minutes + " 分钟内匹配即创建并开机 1 台，按量计费，不扩容。");
        if (key !== consentKey) input("payConsent").checked = false;
      } catch (error) {
        write("scope", error instanceof Error ? error.message : "请先核对源实例、GPU 和运行设置");
        input("payConsent").checked = false;
      }
      disable("payConsent", !valid);
      disable("start", pending || !valid || !input("payConsent").checked);
    } else {
      consentKey = "";
      input("payConsent").checked = false;
      disable("start", pending || locked(s.job) && !resumable(s.job) || !s.bind && !resumable(s.job));
    }
  }
  function setMode(m) {
    mode = m;
    for (const b of document.querySelectorAll("[data-mode]")) b.classList.toggle("active", b.dataset.mode === m);
    write("modeBadge", m === "once" ? "单次抢卡" : m === "watch" ? "监控提醒" : "模拟模式");
    visible("consent", (mode === "watch" || mode === "once") && !locked(s.job));
    write("permissionText", (mode === "once" ? "无卡时持续等待 · " : "") + "已确认平台允许每 " + val("interval") + " 秒刷新");
    write("start", resumable(s.job) ? m === "once" ? "继续付费抢卡" : "继续任务" : m === "once" ? "授权抢卡并开机 1 台" : m === "watch" ? "开始监控" : "开始模拟");
    drawAuthorization();
  }
  function elapsed(ms) {
    const n = Math.max(0, Math.floor(ms / 1e3));
    return [Math.floor(n / 3600), Math.floor(n / 60) % 60, n % 60].map((x) => String(x).padStart(2, "0")).join(":");
  }
  function timing() {
    const j = s.job, now = Date.now();
    if (j) {
      const end = busy(j) || resumable(j) ? Math.min(now, j.until) : j.attempted || j.ended || j.last || j.started;
      write("duration", elapsed(end - j.started));
      const unit = j.plan.interval < 1 ? 100 : 1e3;
      const due = Math.max(0, Math.ceil((Math.min(j.next, j.until) - now) / unit) * unit / 1e3);
      const next = j.next >= j.until ? "结束" : j.phase === "BACKOFF" ? "重试" : "刷新";
      write("timing", "最近读取 " + formatTime(j.last) + (busy(j) && j.next ? " · " + due + " 秒后" + next : "") + (j.last && now - j.last > FRESH ? " · 历史快照" : ""));
    } else {
      write("duration", "00:00:00");
      write("timing", s.bind?.page.kind === "clone" ? "最近读取 " + formatTime(s.bind.at) : "尚未读取库存");
    }
  }
  function renderRows() {
    const p = s.bind?.page;
    const j = s.job;
    const use = !!j && (locked(j) || showJob || j.started >= (s.bind?.at ?? 0));
    const rows = use ? j.hosts : p?.kind === "clone" ? p.hosts : [];
    let plan;
    try {
      plan = use ? j.plan : fromForm();
    } catch {
    }
    const box = $("rows");
    box.replaceChildren();
    write("total", rows.length);
    write("snapshot", rows.length ? "已加载 " + rows.length + " 行 · " + formatTime(rows[0].at) + " 快照。" + (plan ? "按读取时的库存和条件判断，提交前请重查。" : "请核对型号和卡数。") : "");
    const list = rows.map((h) => ({ h, r: plan ? reasons(h, plan, h.at) : ["未设置条件"] }));
    for (const { h, r } of list) {
      if (r.length && input("only").checked) continue;
      const div = element("div", "", "card"), head = element("div", "", "row");
      head.append(element("b", h.id + " · " + h.gpu), element("span", r.length ? "未匹配" : "候选", "tag " + (r.length ? "" : "ok")));
      div.append(
        head,
        element("p", h.region + "　空闲 " + h.free + " / " + h.total + "　" + formatMoney(h.cents) + "/卡/时"),
        element("div", "每卡 " + (h.cpu ?? "—") + " 核 · " + (h.memory ?? "—") + " GB　显存 " + (h.vram ?? "—") + " GB"),
        element("div", "数据盘 " + (h.disk ?? "—") + " GB · 可扩容 " + (h.expand ?? "—") + " GB"),
        element("p", h.cpuModel + " · 驱动 " + (h.driver || "—") + " · CUDA " + (h.cuda || "—"))
      );
      if (r.length) div.append(element("div", r.join(" · "), "bad"));
      box.append(div);
    }
    if (!box.children.length) box.append(element("div", rows.length ? "本次没有候选主机" : "读取克隆选机页后，这里会显示已加载的主机。", "empty"));
  }
  function renderLogs() {
    const box = $("entries");
    box.replaceChildren();
    const list = s.logs.filter((e) => !val("level") || e.level === val("level"));
    for (const e of list) {
      const row = element("div", "", e.level === "错误" ? "error" : "");
      row.append(element("b", new Date(e.time).toLocaleString("zh-CN") + " · " + e.level + " / " + e.kind), document.createTextNode(e.message));
      box.append(row);
    }
    if (!list.length) box.append(element("div", "暂无相关日志", "empty"));
    return list.map((e) => new Date(e.time).toLocaleString("zh-CN") + " [" + e.level + "/" + e.kind + "] " + e.message).join("\n");
  }
  function picked(j) {
    const h = j?.picked;
    visible("chosen", !!h && (j?.phase === "READY" || j?.phase === "CONFIRMING" || j?.phase === "VERIFYING" || !!j?.result));
    visible("confirmedFailure", j?.phase === "VERIFYING");
    if (!j || !h) return;
    write("pick", h.id + " · " + h.gpu + " × " + j.plan.count + " · " + formatMoney(h.cents * j.plan.count) + "/时\n" + (j.result ? "已记录 " + j.result.id + " · " + j.result.status : "尚未验证新实例"));
    if (j.mode === "once") $("pick").prepend(j.sourceId + " · " + j.plan.region + " · " + (j.plan.copy ? "系统盘和数据盘" : "仅系统盘") + "\n");
    visible("tracking", (j.mode === "watch" || j.phase === "VERIFYING") && !j.result);
    const page = s.bind?.page;
    const list = page?.kind === "list" && s.bind.tab === j.listTab && s.bind.at > j.last ? matchNew(j, page) : [];
    visible("record", list.length === 1);
    if (list.length === 1) {
      write("record", "人工确认 " + list[0].id);
      on("record", () => confirm("请核对官网，确认新 ID " + list[0].id + " 属于这次克隆。仅记录 ID，不代表已复制完成。") && send("result", list[0].id));
    }
  }
  function render(state) {
    if (state.revision < s.revision) return;
    s = state;
    const j = s.job, lock = locked(j), key = s.bind?.at || 0;
    const prev = val("presets");
    select("presets").replaceChildren(new Option("自定义方案", ""), ...s.presets.map((x) => new Option(x.name, x.name)));
    if (s.presets.some((p) => p.name === prev)) select("presets").value = prev;
    if (key !== lastBind) {
      binding();
      lastBind = key;
      showJob = false;
      consentKey = "";
      input("permission").checked = false;
    }
    const newJob = j && lastJob !== j.id;
    if (newJob) {
      lastJob = j.id;
      fill(j.plan);
      mode = j.mode;
      showJob = true;
      if (s.bind?.page.kind === "list") {
        input("source").value = j.sourceId;
        updateSource();
      }
    }
    if (j && !lock && !val("presets") && (newJob || input("settings").disabled)) {
      if ([30, 300].includes(j.plan.interval)) input("interval").value = String(defaults.interval);
      if (!j.plan.cuda) input("cuda").value = defaults.cuda;
      if (custom) fillSettings(custom);
    }
    const tab = lock && j ? j.tab : s.bind?.tab, connected = !!s.bind && j?.phase !== "LOGIN_REQUIRED";
    const label = lock && j && j.tab !== j.listTab ? j.checks ? "克隆选机" : "任务页" : s.bind?.page.kind === "list" ? "实例列表" : "克隆选机";
    write("connected", connected ? "上次已登录 · " + (tab && tab > 0 ? "#" + tab : "准备连接") + " · " + label : j?.phase === "LOGIN_REQUIRED" ? "需重新登录" : "等待连接 AutoDL");
    $("connection").classList.toggle("good", connected);
    visible("focus", !!j && j.tab >= 0);
    write("phase", j ? phases[j.phase] : s.bind ? "配置任务" : "等待开始");
    write("reason", j?.reason || (s.bind ? "核对源实例、GPU 型号和卡数" : "打开容器实例列表或克隆页，助手会自动读取"));
    write("checks", j?.checks ?? 0);
    write("hits", j?.hosts.filter((h) => !reasons(h, j.plan, h.at).length).length ?? 0);
    disable("settings", lock);
    if (lock) write("savedRun", j?.phase === "VERIFYING" ? "核对订单后可修改" : "停止任务后可修改");
    else if ($("savedRun").textContent?.endsWith("后可修改")) write("savedRun", "");
    disable("pause", !busy(j));
    disable("stop", !lock || j?.phase === "VERIFYING" || j?.phase === "CONFIRMING");
    disable("scan", busy(j) || pending || j?.phase === "CONFIRMING");
    for (const b of document.querySelectorAll("[data-mode]")) b.disabled = lock || b.dataset.mode === "auto";
    setMode(mode);
    visible("diagnosis", !!j);
    if (j) write("jobInfo", j.source.id + " · " + j.plan.region + "\n" + j.plan.models.join("、") + " × " + j.plan.count + " · " + (j.plan.copy ? "含数据盘" : "仅系统盘") + "\n连续异常 " + j.errors + "/" + j.plan.failures + " · 间隔 " + j.plan.interval + " 秒 · 最长 " + j.plan.minutes + " 分钟\n" + (j.lastError ? "最近异常 · " + j.lastError : "无已记录异常"));
    drawModels();
    picked(j);
    timing();
    renderRows();
    renderLogs();
  }
  for (const b of document.querySelectorAll("[data-view]")) b.onclick = () => {
    for (const peer of document.querySelectorAll("[data-view]")) peer.classList.toggle("active", b === peer);
    for (const v of ["task", "hosts", "logs"]) visible(v, v === b.dataset.view);
    if (b.dataset.view === "hosts") renderRows();
    document.querySelector("main").scrollTop = 0;
  };
  function resetConsent() {
    consentKey = "";
    input("payConsent").checked = false;
    input("permission").checked = false;
    setMode(mode);
  }
  for (const b of document.querySelectorAll("[data-mode]")) b.onclick = () => {
    mode = b.dataset.mode;
    resetConsent();
  };
  $("settings").addEventListener("input", () => {
    write("savedRun", "");
    resetConsent();
  });
  input("source").onchange = () => {
    modelEdits = false;
    lastContext = JSON.stringify([s.bind?.page.account, val("source")]);
    updateSource(true);
    drawModels();
    resetConsent();
  };
  input("models").oninput = () => {
    modelEdits = true;
    drawModels();
  };
  input("count").oninput = () => {
    modelEdits = true;
  };
  input("permission").onchange = () => {
    consentKey = "";
    input("payConsent").checked = false;
    drawAuthorization();
  };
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
  on("fast", async () => {
    await chrome.storage.local.remove("runDefaults");
    custom = void 0;
    fillSettings(defaults);
    resetConsent();
    write("savedRun", "已恢复默认");
  });
  on("saveRun", async () => {
    const next = runSettings({ interval: Number(val("interval")), minutes: Number(val("minutes")), failures: Number(val("failures")) });
    await chrome.storage.local.set({ runDefaults: next });
    custom = next;
    write("savedRun", "已保存到本机");
  });
  input("level").onchange = renderLogs;
  input("only").onchange = renderRows;
  input("presets").onchange = () => {
    const preset = s.presets.find((x) => x.name === val("presets"));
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
    } else {
      fill(defaults);
      updateSource(true);
    }
    modelEdits = false;
    drawModels();
    resetConsent();
  };
  var dialog = $("plans");
  for (const k of ["manage", "savePlan"]) on(k, () => {
    input("name").value = val("presets");
    dialog.showModal();
  });
  on("close", () => dialog.close());
  on("commit", async () => {
    const name = val("name");
    if (s.presets.some((p) => p.name === name) && !confirm("更新同名方案？")) return;
    dialog.close();
    if (await send("presets", presets([...s.presets.filter((p) => p.name !== name), { name, plan: fromForm() }]))) input("presets").value = name;
  });
  on("delete", async () => {
    dialog.close();
    if (val("presets") && confirm("删除当前选中方案？")) await send("presets", s.presets.filter((x) => x.name !== val("presets")));
  });
  on("exportPlan", () => download("autodl-plans.json", JSON.stringify(presets(s.presets), null, 2)));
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
    if (pending || !event.isTrusted && mode === "once") return;
    pending = true;
    disable("start", true);
    notice();
    try {
      if (resumable(s.job)) return void await send("resume");
      if (!val("source")) throw new Error("请先选择已关机的源实例");
      const b = s.bind, plan = fromForm(), permission = input("permission").checked;
      let authorization;
      if (mode === "once") {
        if (!input("payConsent").checked || !consentKey || grantScope() !== consentKey) throw new Error("请先核对本次授权范围");
        authorization = { scope: consentKey, platformAllowed: true, acceptPlatformRate: true, issued: Date.now() };
      }
      resetConsent();
      await send("start", { tab: b.tab, at: b.at, plan, mode, sourceId: val("source"), permission, authorization });
    } catch (e) {
      notice(e instanceof Error ? e.message : "请检查任务设置");
    } finally {
      pending = false;
      render(s);
    }
  };
  for (const op of ["pause", "stop", "test", "focus", "scan"]) on(op, () => send(op));
  on("listFocus", () => send("focus", "list"));
  on("confirmedFailure", () => s.job?.phase === "VERIFYING" && prompt("仅当官网明确拒绝且已刷新原列表核对无新实例时，输入“确认失败”。结果不明请勿解锁。") === "确认失败" && send("confirmedFailure", s.job.id));
  on("clear", () => confirm("清空本地日志？") && send("clear"));
  on("forget", () => confirm("清除本地页面、任务、结果与日志？预设将保留。") && send("forget"));
  on("clipboard", async () => {
    await navigator.clipboard.writeText(renderLogs());
    notice("已复制当前筛选日志");
  });
  on("exportLog", () => download("autodl-log.txt", renderLogs()));
  for (let n = 0; n < 18; n++) {
    const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
    line.setAttribute("d", "M 0 " + (75 + n * 2) + " C 64 " + (60 + n * 3) + " 91 " + (-40 + n * 5) + " 181 " + (27 + n * 4));
    $("terrain").append(line);
  }
  fill(defaults);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.state?.newValue) render(changes.state.newValue);
  });
  void chrome.storage.local.get(["state", "runDefaults"]).then((data) => {
    if (data.runDefaults) {
      try {
        custom = runSettings(data.runDefaults);
      } catch {
        notice("保存的运行设置无效，已使用默认值");
      }
      if (custom && !locked(s.job)) fillSettings(custom);
    }
    render(data.state ?? s);
    if (chrome.tabs?.onActivated) {
      const stopSync = followActivePage(
        () => !pending && !input("payConsent").checked && (!locked(s.job) || s.job?.phase === "VERIFYING"),
        async () => !!(await chrome.runtime.sendMessage({ channel: "watch-panel", op: "autoScan" }))?.ok
      );
      window.addEventListener("pagehide", stopSync, { once: true });
    }
  });
  setInterval(timing, 250);
})();
