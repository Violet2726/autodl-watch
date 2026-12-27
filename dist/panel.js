"use strict";
(() => {
  // src/domain.ts
  var MIN_REFRESH_SECONDS = 0.1;
  var CREATE_PROMPT = "创建后不判断正文，自动点击一次继续";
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
  var resumable = (j) => !!j && ["PAUSED", "LOGIN_REQUIRED"].includes(j.phase);
  var pendingReview = (j) => !!j && (j.phase === "VERIFYING" || j.phase === "READY" && j.mode === "watch");
  var unresolved = (j) => !!j && (j.phase === "CONFIRMING" || j.phase === "VERIFYING" || j.attempted !== void 0 && j.phase !== "REJECTED" && !(j.phase === "RECORDED" && j.result));
  var locked = (j) => !!j && (unresolved(j) || !["STOPPED", "RECORDED", "REJECTED"].includes(j.phase));
  var editable = (j) => !locked(j) || j?.phase === "VERIFYING";
  var continuous = (j) => j.mode === "watch" || j.mode === "once" && j.waitForStock === true;
  var formatMoney = (c) => c === null ? "未知" : "¥" + (c / 100).toFixed(2);
  var formatTime = (v) => v ? new Date(v).toLocaleTimeString("zh-CN", { hour12: false }) : "—";
  var sameList = (a, b) => a.length === b.length && new Set(a).size === a.length && a.every((x) => b.includes(x));

  // src/filters.ts
  function runSettings(input2) {
    const { interval, minutes, failures } = input2;
    check(
      Number.isFinite(interval) && Number.isInteger(interval * 10) && interval >= MIN_REFRESH_SECONDS && interval <= 86400,
      "刷新间隔须为 0.1 至 86400 秒，最多一位小数",
      "配置"
    );
    check(
      Number.isInteger(minutes) && minutes >= 1 && minutes <= 10080,
      "最长时长须为 1 至 10080 分钟的整数",
      "配置"
    );
    check(Number.isInteger(failures) && failures >= 1 && failures <= 100, "连续异常次数须为 1 至 100 的整数", "配置");
    return { interval, minutes, failures };
  }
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
    valid(typeof p.region === "string" && /^[\p{L}\d -]{1,32}$/u.test(p.region), "请读取源实例所在地区");
    for (const v of [p.cuda, p.driver])
      valid(typeof v === "string" && (!v || /^\d{1,4}(\.\d{1,4}){0,3}$/.test(v)), "版本号格式有误");
    valid(Array.isArray(p.models) && p.models.length >= 1 && p.models.length <= 8, "请填写 1 至 8 种 GPU 型号");
    valid(
      p.models.every(
        (x) => typeof x === "string" && x.trim() === x && x.length > 0 && x.length <= 64 && !/[\p{C}<>]/u.test(x)
      )
    );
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
    if (!min) return true;
    if (!/^\d+(\.\d+){0,3}$/.test(v)) return false;
    const a = v.split(".").map(Number), b = min.split(".").map(Number);
    for (let i = 0; i < Math.max(a.length, b.length); i++)
      if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
    return true;
  }
  var FRESH = 25e3;
  function reasons(h, p, now) {
    const r = [];
    if (!Number.isFinite(h.at) || now < h.at || now - h.at > FRESH) r.push("快照已过期");
    if (!p.models.includes(h.gpu)) r.push("型号不符");
    if (!h.region || h.region !== p.region) r.push("地区不符");
    if (h.billing !== p.billing) r.push("计费不符");
    if (!Number.isSafeInteger(h.free) || !Number.isSafeInteger(h.total) || h.free < 0 || h.free > h.total || h.total < 1)
      r.push("库存无效");
    else if (h.free < p.count) r.push("空闲不足");
    if (!h.enabled) r.push("页面不可选");
    if (!h.cents || h.cents > 99999999 || !Number.isSafeInteger(h.cents) || h.cents < 0) r.push("单价或单位未知");
    for (const [v, name] of [
      [h.cpu, "CPU"],
      [h.memory, "内存"],
      [h.disk, "数据盘"],
      [h.expand, "可扩容"]
    ])
      if (v === null || !Number.isFinite(v) || v < 0) r.push(name + "未知");
    if (h.expand !== null && h.expand < p.minExpand) r.push("可扩容不足");
    if (p.cuda && !h.driver && h.cuda === "99") r.push("驱动缺失，CUDA 99 无法核实");
    else if (!versionOK(h.cuda, p.cuda)) r.push(h.cuda ? "CUDA " + h.cuda + " 不满足 ≥ " + p.cuda : "CUDA 版本未知");
    if (!versionOK(h.driver, p.driver)) r.push("驱动不符");
    if (!/^[A-Za-z0-9-]+机$/.test(h.id)) r.push("主机编号未知");
    return r;
  }

  // src/authorization.ts
  function scope(account, sourceId, p, wait) {
    validate(p);
    check(account && instancePattern.test(sourceId), "请先选择来源并核对完整 ID", "身份");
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
      "开机时平台价",
      0
    ]);
  }

  // src/workflow.ts
  function matchNew(job, page) {
    if (!job.baselineComplete || !job.picked || page.sources.length !== job.baseline.length + 1 || page.account !== job.account || !page.complete || !job.baseline.every((id) => page.sources.some((s2) => s2.id === id)))
      return [];
    const h = job.picked;
    return page.sources.filter(
      (s2) => s2.id !== job.sourceId && !job.baseline.includes(s2.id) && s2.region === h.region && s2.machine === h.id && s2.gpu === h.gpu && s2.count === job.plan.count
    );
  }

  // src/catalog.ts
  var lifetime = 24 * 36e5;
  function modelSuggestions(page, region, catalogs, now) {
    const entry = catalogs.find(
      (x) => x.account === page.account && x.region === region && now >= x.at && now - x.at < lifetime
    );
    if (page.kind === "clone")
      return { choices: entry && entry.at >= page.at ? entry.choices : page.choices, caption: "选机页型号" };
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
    function stop() {
      ++token;
      clearTimeout(timer);
      chrome.tabs.onActivated.removeListener(schedule);
      chrome.tabs.onUpdated.removeListener(updated);
      chrome.windows?.onFocusChanged?.removeListener(schedule);
    }
    return { schedule, stop };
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
  var phases = {
    PRECHECK: "检查源实例",
    NAVIGATING: "进入克隆页",
    MONITORING: "监控中",
    MATCH_FOUND: "发现候选",
    VALIDATING: "复核配置",
    READY: "表单已准备",
    PAUSED: "已暂停",
    STOPPED: "已停止",
    BACKOFF: "等待重试",
    LOGIN_REQUIRED: "请重新登录",
    CONFIRMING: "等待官网二次确认",
    VERIFYING: "待人工核对",
    RECORDED: "已确认抢到",
    REJECTED: "已确认创建失败"
  };
  var split = (v) => v.split(/[,，、\n]+/).map((x) => x.trim()).filter(Boolean);
  var runKeys = ["interval", "minutes", "failures"];
  var consentKey = "";
  var pageSync;
  function fillSettings(settings) {
    for (const k of runKeys) input(k).value = String(settings[k]);
  }
  var strings = ["region", "cuda", "driver"];
  var nums = ["count", "interval", "failures", "minutes", "minExpand"];
  var s = { presets: [], logs: [], revision: 0 };
  var mode = "simulate";
  var pending = false;
  var lastBind = "";
  var initialized = false;
  var modelEdits = false;
  var countEdits = false;
  var copyDraft = false;
  var chipKey = "";
  function notice(message = "") {
    write("notice", message);
    visible("notice", !!message);
  }
  async function send(op, data) {
    notice();
    try {
      const r = await chrome.runtime.sendMessage({
        channel: "watch-panel",
        op,
        input: data,
        job: s.job?.id,
        revision: s.revision
      });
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
    write(
      "identity",
      pick ? [
        pick.id,
        pick.region + " · " + pick.machine + " · " + pick.gpu + " × " + pick.count,
        off ? "" : "请先手动关机，助手不会关机"
      ].filter(Boolean).join("\n") : clone ? [
        clone.sourceId,
        clone.region + " · " + clone.billing + " · " + (clone.copy ? "复制数据盘" : "仅系统盘"),
        "开始时将再次核对实例列表"
      ].join("\n") : "只接受已关机的源实例，不会自动关机。"
    );
    input("copy").checked = clone?.copy ?? copyDraft;
    if (reset && !val("presets") && (pick || clone)) {
      if (!modelEdits) input("models").value = clone ? clone.models.join(", ") : pick?.gpu ?? "";
      if (!countEdits) input("count").value = String(clone?.count ?? pick?.count ?? 1);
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
        presetEdited();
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
      for (const item of page.sources)
        box.add(
          new Option((item.name || item.gpu) + " · " + item.machine + " · " + item.id + " · " + item.status, item.id)
        );
      if (page.sources.some((x) => x.id === before)) box.value = before;
      else if (page.sources.length === 1) box.value = page.sources[0].id;
    } else if (page?.kind === "clone") {
      box.add(new Option(page.name || page.sourceId, page.sourceId));
    } else box.add(new Option("请打开 AutoDL 实例列表或克隆页", ""));
    updateSource(true);
    const saved = s.presets.find((p) => p.name === val("presets"));
    if (saved && (val("region") && saved.plan.region !== val("region") || saved.plan.copy !== input("copy").checked)) {
      input("presets").value = "";
      notice("来源地区或磁盘选项已改变，请核对当前草稿");
    }
  }
  function presetEdited() {
    if (!val("presets")) return;
    input("presets").value = "";
    modelEdits = countEdits = true;
  }
  function waitForStock() {
    return mode === "once" ? input("untilStock").checked : mode === "watch" && input("permission").checked;
  }
  function grantScope() {
    if (!s.bind || mode !== "once") return "";
    const plan = fromForm();
    return scope(s.bind.page.account, val("source"), plan, waitForStock());
  }
  function drawAuthorization() {
    const active = mode === "once" && !locked(s.job);
    visible("authorization", active);
    visible("waitChoice", active);
    if (active) {
      let valid = false;
      write(
        "grantText",
        waitForStock() ? "已确认平台允许每 " + val("interval") + " 秒监测及自动下单。" : "已确认平台允许本轮自动下单。"
      );
      try {
        const key = grantScope();
        const p = fromForm();
        if (!key) throw new Error("请先读取网页");
        valid = true;
        write(
          "scope",
          val("source") + " · " + p.region + " · " + p.models.join(" / ") + " × " + p.count + " · " + (p.copy ? "含数据盘" : "仅系统盘") + "。" + (waitForStock() ? "持续等卡，最长 " + p.minutes + " 分钟" : "只检查一轮，无卡即结束") + "。匹配即创建并开机 1 台，按量计费，不扩容。"
        );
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
      disable(
        "start",
        pending || !resumable(s.job) && (!editable(s.job) || !s.bind || !val("source") || mode === "watch" && !input("permission").checked)
      );
      if (mode === "once" && s.job?.phase === "VERIFYING") disable("start", pending);
    }
  }
  function setMode(m) {
    mode = m;
    write("runSummary", val("interval") + " 秒 · " + val("minutes") + " 分钟");
    for (const b of document.querySelectorAll("[data-mode]")) {
      b.classList.toggle("active", b.dataset.mode === m);
      b.setAttribute("aria-pressed", String(b.dataset.mode === m));
    }
    const job = s.job;
    const shown = job?.mode ?? m;
    const badge = shown === "once" ? job?.waitForStock ?? waitForStock() ? "抢卡 · 持续等卡" : "抢卡 · 只查一轮" : shown === "watch" ? "监控提醒" : "模拟检查";
    write("modeBadge", (job && !locked(job) ? "上次 · " : "") + badge);
    visible("consent", mode === "watch" && editable(job));
    write("permissionText", "已确认平台允许每 " + val("interval") + " 秒刷新");
    write(
      "start",
      m === "once" && s.job?.phase === "VERIFYING" ? "核对上次抢卡结果" : resumable(s.job) ? m === "once" ? "继续付费抢卡" : "继续任务" : m === "once" ? waitForStock() ? "授权持续等卡并开机 1 台" : "授权只查一轮，匹配即开机" : m === "watch" ? "开始监控" : "开始模拟（仅一轮）"
    );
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
      write(
        "timing",
        "最近读取 " + formatTime(j.last) + (busy(j) && j.next ? due ? " · " + due + " 秒后" + next : " · 等待" + next : "") + (j.last && now - j.last > FRESH ? " · 历史快照" : "")
      );
    } else {
      write("duration", "00:00:00");
      write("timing", s.bind?.page.kind === "clone" ? "最近读取 " + formatTime(s.bind.at) : "尚未读取库存");
    }
  }
  function renderRows() {
    const p = s.bind?.page;
    const j = s.job;
    const use = !!j && (!editable(j) || j.started >= (s.bind?.at ?? 0));
    const rows = use ? j.hosts : p?.kind === "clone" ? p.hosts : [];
    let plan;
    try {
      plan = use ? j.plan : fromForm();
    } catch {
    }
    const box = $("rows");
    box.replaceChildren();
    write("total", rows.length);
    write(
      "snapshot",
      rows.length ? "已加载 " + rows.length + " 行 · " + formatTime(rows[0].at) + " 快照。" + (plan ? "按读取时的库存和条件判断，提交前请重查。" : "请核对型号和卡数。") : ""
    );
    const list = rows.map((h) => ({ h, r: plan ? reasons(h, plan, h.at) : ["未设置条件"] }));
    for (const { h, r } of list) {
      if (r.length && input("only").checked) continue;
      const div = element("div", "", "card"), head = element("div", "", "row");
      head.append(
        element("b", h.id + " · " + h.gpu),
        element("span", r.length ? "未匹配" : "候选", "tag " + (r.length ? "" : "ok"))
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
    if (!box.children.length)
      box.append(
        element("div", rows.length ? "本次没有候选主机" : "读取克隆选机页后，这里会显示已加载的主机。", "empty")
      );
  }
  function renderLogs() {
    const box = $("entries");
    box.replaceChildren();
    const list = s.logs.filter((e) => !val("level") || e.level === val("level"));
    for (const e of list) {
      const row = element("div", "", e.level === "错误" ? "error" : "");
      row.append(
        element("b", new Date(e.time).toLocaleString("zh-CN") + " · " + e.level + " / " + e.kind),
        document.createTextNode(e.message)
      );
      box.append(row);
    }
    if (!list.length) box.append(element("div", "暂无相关日志", "empty"));
    return list.map((e) => new Date(e.time).toLocaleString("zh-CN") + " [" + e.level + "/" + e.kind + "] " + e.message).join("\n");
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
    const total = h.cents === null ? null : h.cents * j.plan.count;
    write(
      "pick",
      h.id + " · " + h.gpu + " × " + j.plan.count + " · " + j.plan.region + "\n网页报价 " + formatMoney(total) + "/时 · 无额外日费"
    );
    if (j.result) write("outcome", j.result.id ? j.result.id + " · " + j.result.status : j.result.status);
    visible("outcome", !!j.result);
    visible("tracking", pendingReview(j));
    const b = s.bind;
    const page = b && b.reviewFor === j.id && b.page.account === j.account && b.page.kind === "list" ? b.page : void 0;
    const list = page ? matchNew(j, page) : [];
    visible("record", list.length === 1);
    visible("acknowledge", j.phase === "VERIFYING" && !list.length);
    const unchanged = page?.complete && sameList(
      j.baseline,
      page.sources.map((x) => x.id)
    );
    visible("confirmedFailure", j.phase === "VERIFYING" && !!unchanged && j.baselineComplete);
    write(
      "reviewHint",
      list.length ? "找到匹配的实例，请确认归属。" : j.phase === "VERIFYING" ? "已在官网确认抢到？即使实例已释放也可结束。结果不明请先核实，不要重复下单。" : "手动创建后刷新实例列表，可记录新 ID。"
    );
    if (list.length === 1) write("record", "确认抢到 · " + list[0].id);
    $("record").onclick = (event) => {
      if (event.isTrusted && list.length === 1) void send("review", list[0].id);
    };
  }
  function render(state) {
    if (state.revision < s.revision) return;
    const wasLocked = locked(s.job);
    s = state;
    const j = s.job, lock = locked(j), key = s.bind ? [s.bind.tab, s.bind.at, s.bind.page.kind].join("/") : "";
    const prev = val("presets");
    select("presets").replaceChildren(
      new Option("自定义方案", ""),
      ...s.presets.map((x) => new Option(x.name, x.name))
    );
    if (s.presets.some((p) => p.name === prev)) select("presets").value = prev;
    if (!initialized) {
      initialized = true;
      if (s.settings)
        try {
          fillSettings(runSettings(s.settings));
        } catch {
          notice("保存的运行设置无效，已使用默认值");
        }
    }
    if (j && !editable(j)) mode = j.mode;
    if (wasLocked && !lock) {
      if (j?.phase !== "STOPPED") mode = "simulate";
      input("permission").checked = false;
      consentKey = "";
      if (!pending) pageSync?.schedule();
    }
    const editable2 = editable(j);
    if (editable2 && (key !== lastBind || wasLocked && !lock)) {
      binding();
      lastBind = key;
      consentKey = "";
      input("permission").checked = false;
    }
    visible("settings", editable2);
    visible("modes", editable2);
    visible("stats", !!j);
    visible("start", editable2 || resumable(j));
    visible("pause", busy(j));
    visible("stop", lock && !unresolved(j));
    visible("controls", j?.phase !== "CONFIRMING");
    disable("forget", lock);
    $("task").dataset.status = unresolved(j) || resumable(j) ? "warning" : j?.phase === "RECORDED" || j?.phase === "READY" ? "ok" : "";
    const tab = !editable2 && j ? j.tab : s.bind?.tab, connected = !!s.bind && j?.phase !== "LOGIN_REQUIRED";
    const label = !editable2 && j && j.tab !== j.listTab ? j.checks ? "克隆选机" : "任务页" : s.bind?.page.kind === "list" ? "实例列表" : "克隆选机";
    write(
      "connected",
      connected ? "上次已登录 · " + (tab && tab > 0 ? "#" + tab : "准备连接") + " · " + label : j?.phase === "LOGIN_REQUIRED" ? "需重新登录" : "等待连接 AutoDL"
    );
    $("connection").classList.toggle("good", connected);
    visible("focus", !editable2 && !!j && j.tab >= 0);
    const refreshing = j && continuous(j) && j.checks && (j.phase === "PRECHECK" || j.phase === "MONITORING" && !j.next);
    write("phase", refreshing ? "刷新库存中" : j ? phases[j.phase] : s.bind ? "配置任务" : "等待开始");
    write(
      "reason",
      j?.reason || (s.bind ? "核对源实例、GPU 型号和卡数" : "登录 AutoDL，打开容器实例列表或克隆页。首次建议先模拟检查。")
    );
    write("checks", j?.checks ?? 0);
    write("hits", j?.hosts.filter((h) => !reasons(h, j.plan, h.at).length).length ?? 0);
    disable("settings", !editable2 || pending);
    disable("pause", !busy(j));
    disable("stop", !lock || unresolved(j));
    disable("scan", lock && !pendingReview(j) || pending && !pendingReview(j));
    for (const b of document.querySelectorAll("[data-mode]")) b.disabled = !editable2 || pending;
    setMode(mode);
    visible("diagnosis", lock);
    if (j)
      write(
        "jobInfo",
        j.source.id + " · " + j.plan.region + " · " + (j.mode === "once" ? "授权 1 台，按开机价付费至关机" : "不会自动付费") + "\n" + j.plan.models.join("、") + " × " + j.plan.count + " · " + (j.plan.copy ? "含数据盘" : "仅系统盘") + "\nCUDA " + (j.plan.cuda ? "≥ " + j.plan.cuda : "不限") + " · 驱动 " + (j.plan.driver ? "≥ " + j.plan.driver : "不限") + " · 可扩容 ≥ " + j.plan.minExpand + " GB\n" + (continuous(j) ? "持续等卡 · 每轮读完等 " + j.plan.interval + " 秒 · 最长 " + j.plan.minutes + " 分钟\n连续异常 " + j.errors + "/" + j.plan.failures : "只检查一轮，无卡即结束") + "\n" + (j.lastError ? "最近异常 · " + j.lastError : "无已记录异常")
      );
    if (editable2) drawModels();
    picked(j);
    timing();
    renderRows();
    if (!$("logs").hidden) renderLogs();
  }
  for (const b of document.querySelectorAll("[data-view]"))
    b.onclick = () => {
      for (const peer of document.querySelectorAll("[data-view]")) peer.classList.toggle("active", b === peer);
      for (const v of ["task", "hosts", "logs"]) visible(v, v === b.dataset.view);
      if (b.dataset.view === "hosts") renderRows();
      if (b.dataset.view === "logs") renderLogs();
      document.querySelector("main").scrollTop = 0;
    };
  function resetConsent() {
    consentKey = "";
    input("payConsent").checked = false;
    input("permission").checked = false;
    setMode(mode);
  }
  for (const b of document.querySelectorAll("[data-mode]"))
    b.onclick = () => {
      mode = b.dataset.mode;
      resetConsent();
    };
  $("settings").addEventListener("input", (event) => {
    if (event.target !== input("presets") && event.target !== input("source")) presetEdited();
    write("savedRun", "");
    resetConsent();
  });
  input("source").onchange = () => {
    const page = s.bind?.page;
    if (page?.kind === "list" && val("presets") && s.presets.find((p) => p.name === val("presets"))?.plan.region !== page.sources.find((x) => x.id === val("source"))?.region)
      input("presets").value = "";
    updateSource(true);
    drawModels();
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
    if (!await send("settings", null)) return;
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
    if (await send("settings", next)) write("savedRun", "已保存到本机");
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
  for (const k of ["manage", "savePlan"])
    on(k, () => {
      input("name").value = val("presets");
      dialog.showModal();
    });
  on("close", () => dialog.close());
  on("commit", async () => {
    const name = val("name");
    if (s.presets.some((p) => p.name === name) && !confirm("更新同名方案？")) return;
    dialog.close();
    if (await send("presets", presets([...s.presets.filter((p) => p.name !== name), { name, plan: fromForm() }])))
      input("presets").value = name;
  });
  on("delete", async () => {
    dialog.close();
    if (val("presets") && confirm("删除当前选中方案？"))
      await send(
        "presets",
        s.presets.filter((x) => x.name !== val("presets"))
      );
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
    if (mode === "once" && s.job?.phase === "VERIFYING") {
      document.querySelector('[data-view="task"]')?.click();
      $("tracking").scrollIntoView({ block: "center" });
      return;
    }
    pending = true;
    disable("start", true);
    disable("settings", true);
    notice();
    try {
      if (resumable(s.job)) return void await send("resume");
      if (!val("source")) throw new Error("请先选择已关机的源实例");
      const b = s.bind, plan = fromForm(), permission = waitForStock();
      let authorization;
      if (mode === "once") {
        if (!input("payConsent").checked || !consentKey || grantScope() !== consentKey)
          throw new Error("请先核对本次授权范围");
        authorization = { scope: consentKey, platformAllowed: true, acceptPlatformRate: true, issued: Date.now() };
      }
      resetConsent();
      await send("start", { tab: b.tab, at: b.at, plan, mode, sourceId: val("source"), permission, authorization });
    } catch (e) {
      notice(e instanceof Error ? e.message : "请检查任务设置");
    } finally {
      pending = false;
      render(s);
      if (editable(s.job)) pageSync?.schedule();
    }
  };
  for (const op of ["pause", "stop", "test", "focus", "scan"]) on(op, () => send(op));
  on("listFocus", () => send("focus", "list"));
  $("acknowledge").onclick = (event) => {
    if (event.isTrusted && s.job?.phase === "VERIFYING") void send("review", "已核实抢到");
  };
  on(
    "confirmedFailure",
    () => s.job?.phase === "VERIFYING" && prompt(
      "仅当官网明确拒绝、无待处理弹窗且确认无新订单时，输入“确认失败”。助手将新开列表复查。结果不明请勿解锁。"
    ) === "确认失败" && send("review", "确认失败")
  );
  on("clear", () => confirm("清空本地日志？") && send("clear"));
  on("forget", () => confirm("清除本地页面、任务、结果与日志？预设将保留。") && send("forget"));
  on("clipboard", async () => {
    await navigator.clipboard.writeText(renderLogs());
    notice("已复制当前筛选日志");
  });
  on("exportLog", () => download("autodl-log.txt", renderLogs()));
  fill(defaults);
  write("version", "v" + chrome.runtime.getManifest().version);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.state?.newValue) render(changes.state.newValue);
  });
  void chrome.storage.local.get("state").then((data) => {
    render(data.state ?? s);
    if (chrome.tabs?.onActivated) {
      pageSync = followActivePage(
        () => !input("payConsent").checked && (!pending && !locked(s.job) || pendingReview(s.job)),
        async () => {
          const r = await chrome.runtime.sendMessage({ channel: "watch-panel", op: "autoScan" });
          return !!r?.ok && !r.retry;
        }
      );
      window.addEventListener("pagehide", pageSync.stop, { once: true });
    }
  }).catch(() => notice("无法读取本地记录，请检查扩展后再操作"));
  var clock = setInterval(timing, 250);
  window.addEventListener("pagehide", () => clearInterval(clock), { once: true });
})();
