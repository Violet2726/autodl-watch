"use strict";
(() => {
  // src/domain.ts
  var SITE = "https://www.autodl.com";
  var LIST = "/console/instance/list";
  var CLONE = "/cloneInstance";
  var MIN_REFRESH_SECONDS = 0.1;
  var CREATE_PROMPT = "仅对本单已核实的 GPU 兼容提示自动继续一次";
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
    copy: true,
    minExpand: 0,
    cuda: "",
    driver: "",
    interval: 1,
    minutes: 120,
    failures: 5,
    extraPage: false
  };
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
  function sameList(a, b) {
    if (a.length !== b.length) return false;
    const remaining = new Set(a);
    return remaining.size === a.length && b.every((item) => remaining.delete(item));
  }

  // src/filters.ts
  function runSettings(input) {
    check(
      input && typeof input === "object" && "interval" in input && "minutes" in input && "failures" in input,
      "运行设置不完整",
      "配置"
    );
    const { interval, minutes, failures } = input;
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
    const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(raw.trim());
    if (!m) return null;
    const cents = Number(m[1] + (m[2] ?? "").padEnd(2, "0"));
    return Number.isSafeInteger(cents) ? cents : null;
  }
  function hourly(h, count) {
    if (h.cents === null || !Number.isSafeInteger(h.cents) || h.cents <= 0) return null;
    const total = h.cents * count;
    return Number.isSafeInteger(total) && total > 0 ? total : null;
  }
  var validModel = (x) => typeof x === "string" && x.trim() === x && x.length > 0 && x.length <= 64 && !/[\p{C}<>,，、]/u.test(x);
  function validate(input) {
    check(input && typeof input === "object" && !Array.isArray(input), "配置格式不正确", "配置");
    const p = input;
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
  function versionOK(v, min) {
    if (!/^[1-9]\d{0,3}(\.\d{1,4}){0,3}$/.test(v)) return false;
    if (!min) return true;
    const a = v.split(".").map(Number), b = min.split(".").map(Number);
    for (let i = 0; i < Math.max(a.length, b.length); i++)
      if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
    return true;
  }
  var FRESH = 25e3;
  function reasons(h, p, now, sourceDiskGB) {
    const r = [];
    if (!Number.isSafeInteger(h.at) || h.at <= 0 || now < h.at || now - h.at > FRESH) r.push("快照已过期");
    if (!p.models.includes(h.gpu)) r.push("型号不符");
    if (!h.region || h.region !== p.region) r.push("地区不符");
    if (h.billing !== p.billing) r.push("计费不符");
    if (!Number.isSafeInteger(h.free) || !Number.isSafeInteger(h.total) || h.free < 0 || h.free > h.total || h.total < 1 || h.total > 64)
      r.push("库存无效");
    else if (h.free < p.count) r.push("空闲不足");
    if (!h.enabled) r.push("页面不可选");
    if (p.copy && sourceDiskGB !== void 0 && h.disk !== null && h.disk < sourceDiskGB)
      r.push("免费盘小于源数据盘 " + sourceDiskGB + " GB");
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
  function sameMachine(a, b) {
    return a.id === b.id && a.gpu === b.gpu && a.region === b.region && a.billing === b.billing && a.vram === b.vram && a.cpu === b.cpu && a.cpuModel === b.cpuModel && a.memory === b.memory && a.disk === b.disk && a.expand === b.expand && a.driver === b.driver && a.cuda === b.cuda && a.total === b.total;
  }
  var sameOffer = (a, b) => sameMachine(a, b) && a.cents === b.cents;
  function verifyQuote(h, p, now, q) {
    check(!reasons(h, p, now).length && h.selected, "主机已变化，请重新核对", "库存");
    check(q.day === 0, "日费非零或无法核实，请核对磁盘及其他费用", "费用");
    check(q.hour !== null && hourly(h, p.count) !== null, "当前价格或计费单位不明确，请核对网页", "费用");
    check(q.hour === hourly(h, p.count), "单卡现价和整机报价尚未同步，请重新核价", "费用");
    check(
      h.cpu !== null && h.memory !== null && q.gpu === h.gpu + " * " + p.count + "卡" && q.cpu === h.cpu * p.count + "核心" && q.memory === h.memory * p.count + "GB",
      "实例规格与主机行不符",
      "库存"
    );
    check(
      q.disk === "免费" + h.disk + "GB" || q.disk === "免费" + h.disk + "GB SSD",
      "未确认免费数据盘，禁止付费扩容",
      "费用"
    );
  }

  // src/authorization.ts
  function scope(account3, sourceId, p, wait) {
    validate(p);
    check(account3 && instancePattern.test(sourceId), "请先选择来源并核对完整 ID", "身份");
    return JSON.stringify([
      CREATE_PROMPT,
      account3,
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

  // src/protocol.ts
  function object(v) {
    return !!v && typeof v === "object" && !Array.isArray(v);
  }
  var text = (v, max = 128) => typeof v === "string" && v.length <= max;
  var nonempty = (v, max = 128) => text(v, max) && !!v.trim();
  var id = (v) => text(v) && instancePattern.test(v);
  var int = (v, min = 0, max = Number.MAX_SAFE_INTEGER) => typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
  var machine = (v) => text(v) && /^[A-Za-z0-9-]+机$/.test(v);
  var account = (v) => nonempty(v, 64) && /^[\da-f]{64}$/.test(v);
  function host(v) {
    return object(v) && machine(v.id) && validModel(v.gpu) && nonempty(v.region, 32) && nonempty(v.billing) && typeof v.enabled === "boolean" && typeof v.selected === "boolean" && int(v.at, 1) && int(v.free) && int(v.total, 1, 64) && v.free <= v.total && text(v.driver) && text(v.cuda) && text(v.cpuModel) && (v.vram === null || typeof v.vram === "number" && Number.isFinite(v.vram) && v.vram > 0) && [v.cpu, v.memory, v.disk, v.expand, v.cents].every((n) => n === null || int(n));
  }
  function command(v) {
    const error = "网页指令不完整，已拒绝";
    check(object(v), error);
    if (v.op === "scan") {
      check(v.diskFor === void 0 || id(v.diskFor), error);
      return;
    }
    if (v.op === "scanReady") return;
    check(account(v.account) && id(v.sourceId) && int(v.until, 1) && v.plan, error);
    validate(v.plan);
    if (v.op === "configure") {
      check(v.diskGB === void 0 || int(v.diskGB, 1), error);
      return;
    }
    if (v.op === "enter" || v.op === "inspect" || v.op === "reloadCheck") return;
    check(
      nonempty(v.documentKey, 64) && host(v.expected) && (v.op === "select" && (v.taskId === void 0 || nonempty(v.taskId)) || v.op === "confirmOnce" && nonempty(v.taskId) && v.expected.selected && v.prompt === CREATE_PROMPT),
      error
    );
  }

  // src/content/dom.ts
  var documentAt = () => Math.floor(window.performance.timeOrigin);
  var txt = (e) => e.innerText.trim();
  var compact = (e) => txt(e).replace(/\s/g, "");
  function visible(e) {
    return e.getClientRects().length > 0 && getComputedStyle(e).visibility === "visible" && !e.closest('[hidden],[inert],[aria-hidden="true"]');
  }
  var all = (root, selector) => Array.from(root.querySelectorAll(selector)).filter(visible);
  function unique(items, what) {
    check(items.length === 1, what + "匹配到 " + items.length + " 项，已停止");
    return items[0];
  }
  var one = (root, selector, what) => unique(all(root, selector), what);
  function exact(root, selector, name) {
    return unique(
      all(root, selector).filter((e) => txt(e) === name),
      name
    );
  }
  var enabled = (e) => !e.matches(':disabled,.is-disabled,[aria-disabled="true"]') && !e.closest('.is-disabled,[aria-disabled="true"]');
  var loading = (scope2) => all(document, ".el-loading-mask,[aria-busy=true]").some(
    (e) => (!scope2 || e.closest(scope2)) && e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0
  );
  var visibleDialogs = () => all(document, '[role="dialog"],[role="alertdialog"],dialog,.el-message-box,[aria-modal=true]');
  function inspectSafety(dialogAllowed = false, allowLoading = false) {
    check(location.origin === SITE, "仅支持 AutoDL 官网", "权限");
    if (!navigator.onLine) throw new Fault("网络", "网络已断开，请检查网络连接");
    if (location.pathname === "/login" || all(document, "input[type=password]").length)
      throw new Fault("登录", "请在官网手动登录");
    check(location.pathname === LIST || location.pathname === CLONE, "请打开容器实例列表或克隆选机页");
    if (all(document, "iframe").some((x) => /captcha|验证/i.test([x.title, x.id, x.getAttribute("src")].join(" "))) || all(document, "[id*=captcha i],[class*=captcha i]").length)
      throw new Fault("权限", "网页要求验证，请在官网手动完成后继续");
    const dialog = visibleDialogs();
    const overlays = all(document, ".el-overlay");
    if (overlays.length && (overlays.length !== 1 || !dialog.length || !overlays[0].contains(dialog[0])))
      throw new Fault("权限", "页面存在未识别遮罩，请先核对");
    if (dialog.length || typeof dialogAllowed !== "boolean") {
      const allowed = dialog.length === 1 && (dialogAllowed === true ? dialog[0].matches(".copy-dialog") : dialog[0] === dialogAllowed);
      check(allowed, "存在未处理弹窗，请先在网页核对", "权限");
    }
    for (const e of all(document, "[role=alert],.el-message,.el-notification,[aria-live=assertive]")) {
      const s = txt(e);
      if (/余额不足|欠费/.test(s)) throw new Fault("费用", "网页提示余额或欠费问题，请人工核查");
      if (/登录|登陆/.test(s)) throw new Fault("登录", "请检查登录状态");
      if (/频繁|限流|验证|限制|稍后|权限/.test(s)) throw new Fault("权限", "网页出现限制或验证提示，请人工处理");
      if (e.matches(".el-message,.el-notification") || !s.includes("克隆实例仅能在同一地区内进行") && !s.includes("克隆后源实例不受影响") && !s.includes("安全提醒"))
        throw new Fault("网页", "网页出现未知消息，请在官网核实后继续");
    }
    if (!allowLoading && loading()) throw new Fault("加载", "页面仍在加载");
  }
  function accountLabel() {
    const node = one(document, ".navigator .user-info > div > span", "账号显示区");
    const s = txt(node);
    check(s.length > 0 && !/登录|注册/.test(s), "登录状态待确认", "登录");
    return s;
  }
  var lastLabel = "";
  var lastKey = "";
  async function account2() {
    const s = accountLabel();
    if (s !== lastLabel) {
      const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
      check(accountLabel() === s, "账号显示已切换，请重新读取", "身份");
      lastLabel = s;
      lastKey = Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, "0")).join("");
    }
    return lastKey;
  }
  function table(root, names) {
    const heads = all(one(root, "table.el-table__header", "表头"), "th").map(compact);
    const positions = names.map(
      (n) => unique(
        heads.flatMap((x, i) => x === n ? [i] : []),
        "列「" + n + "」"
      )
    );
    const body = one(root, "table.el-table__body", "数据表");
    check(body.querySelectorAll("tbody").length === 1, "数据表尚未就绪", "加载");
    const rows = Array.from(body.querySelectorAll("tbody > tr"));
    check(rows.every(visible), "表格含未显示行，请等待页面稳定", "加载");
    return rows.map((row) => {
      const cells = Array.from(row.children);
      check(
        cells.length === heads.length && positions.every((i) => visible(cells[i])),
        "表格列数或可见列发生变化，请核对官网"
      );
      return { row, cells: positions.map((i) => cells[i]) };
    });
  }
  function sourceRows() {
    const rows = table(one(document, ".el-table.instance-table", "实例列表"), [
      "实例ID/名称",
      "状态",
      "规格详情",
      "操作"
    ]);
    const result = rows.map(({ cells: [info, state, spec, actions] }) => {
      const region = txt(one(info, ".region", "来源地区")).match(/^(.+?)\s*\/\s*([A-Za-z0-9-]+机)$/);
      const lines = txt(info).split(/\n+/).map((x) => x.trim()).filter(Boolean);
      const id2 = lines[1], gpu = txt(spec).split("\n")[0].match(/^(.+?)\s*\*\s*(\d+)卡$/);
      check(
        region && lines[0] === region[0] && id2 && instancePattern.test(id2) && lines.length <= 3 && gpu && validModel(gpu[1]) && Number(gpu[2]) > 0 && Number(gpu[2]) <= 64,
        "无法核实实例 ID、地区或规格"
      );
      const source = {
        id: id2,
        name: lines[2] === "设置名称" ? "" : lines[2] || "",
        region: region[1],
        machine: region[2],
        status: txt(state).replace(/\s+/g, " "),
        gpu: gpu[1],
        count: Number(gpu[2])
      };
      return { source, actions, spec };
    });
    check(new Set(result.map((x) => x.source.id)).size === rows.length, "实例 ID 重复");
    return result;
  }
  function instanceTotal() {
    const total = all(document, ".el-pagination__total");
    const match = total.length === 1 && /^共\s*(0|[1-9]\d*)\s*条$/.exec(txt(total[0]));
    return match ? Number(match[1]) : void 0;
  }
  function rowsConsistent(rows, total) {
    return rows ? total === void 0 || rows <= total : total === 0;
  }
  function listReady() {
    const body = all(document, ".el-table.instance-table table.el-table__body");
    return body.some(
      (t) => t.querySelector("tbody") && rowsConsistent(t.querySelectorAll("tbody > tr").length, instanceTotal())
    );
  }
  function readList(account3, rows = sourceRows()) {
    const sources = rows.map((x) => x.source);
    const count = instanceTotal();
    check(rowsConsistent(sources.length, count), "实例列表行和总数尚未同步，请等待加载完成", "加载");
    const unfiltered = ["搜索实例名称/ID", "筛选标签/子账号"].every((name) => {
      const fields = all(document, 'input[placeholder="' + name + '"]');
      if (fields.length !== 1 || fields[0].value || !enabled(fields[0])) return false;
      const select = fields[0].closest(".el-select,[role=combobox]");
      return !select || !all(select, ".el-tag,[aria-selected=true],[aria-checked=true]").length;
    });
    const filtered = all(
      document,
      ".instance-table th [aria-pressed=true],.instance-table th [aria-checked=true],.instance-table th .highlight"
    );
    const complete = count === sources.length && unfiltered && !filtered.length;
    return { kind: "list", account: account3, sources, complete };
  }
  function sourceDisk(button) {
    const id2 = button.getAttribute("ariadescribedby");
    if (!id2 || !/^el-popper-[\w-]+$/.test(id2)) return;
    const matches = document.querySelectorAll("#" + id2);
    check(matches.length <= 1, "源实例详情标识重复，请重新读取", "身份");
    const popover = matches[0];
    if (!popover?.matches(".el-popover[role=tooltip]") || !visible(popover)) return;
    const label = exact(popover, ".config .harDisk > div > span.label", "数据盘:");
    const value = one(label.parentElement, ":scope > span:not(.label)", "源数据盘容量");
    const sizes = /^免费:(\d+)GB付费:(\d+)GB$/.exec(compact(value));
    check(sizes, "无法核实源数据盘容量，请在官网查看详情", "配置");
    const diskGB = Number(sizes[1]) + Number(sizes[2]);
    check(Number.isSafeInteger(diskGB) && diskGB > 0, "源数据盘容量无效", "配置");
    return diskGB;
  }
  function filterGroups() {
    const wrap = one(document, ".create-wrap .select-server", "选机区");
    return all(wrap, ".filter-item").map((group) => ({ group, labels: all(group, ".filter-label").map(txt) }));
  }
  function options(name, allowMissing = false, filters = filterGroups()) {
    const groups = filters.filter((x) => x.labels.includes(name)).map((x) => x.group);
    if (allowMissing && !groups.length) return [];
    const group = unique(groups, name);
    return all(group, "label").map((label) => {
      const input = unique([...label.querySelectorAll("input")], name + "输入框");
      return { label, input };
    });
  }
  var selected = (name, items) => txt(
    unique(
      items.filter((x) => x.input.checked),
      name + "选中项"
    ).label
  );
  var modelInputs = (filters = filterGroups()) => options("GPU型号:", true, filters).filter((x) => txt(x.label) !== "全部");
  function gpuLabelsReady() {
    const items = modelInputs();
    return items.length > 0 && items.every(({ input, label }) => !!input.value && !!txt(label));
  }
  function gpuOptions(filters = filterGroups()) {
    const items = modelInputs(filters);
    check(items.length, "GPU 型号尚未加载", "加载");
    check(
      items.every(
        ({ input, label }) => input.type === "checkbox" && validModel(input.value) && txt(label).replace(/\s*\(\s*\d+\s*\/\s*\d+\s*\)$/, "") === input.value
      ),
      "型号与网页选项不符"
    );
    check(new Set(items.map((x) => x.input.value)).size === items.length, "型号重复");
    return items;
  }
  function context(account3, g) {
    check(location.pathname === CLONE, "需要进入克隆选机页面");
    const params = new URL(location.href).searchParams;
    const labels = all(document, ".create-wrap .card > .label");
    const labeledCard = (name) => unique(
      labels.filter((l) => txt(l) === name && visible(l.parentElement)),
      name
    ).parentElement;
    const source = txt(one(labeledCard("源实例:"), ":scope > .value", "源实例"));
    const [sourceId, ...names] = source.split(" / ");
    check(
      instancePattern.test(sourceId) && params.getAll("id").length === 1 && params.get("id") === sourceId,
      "页面源实例身份不一致",
      "身份"
    );
    const image = txt(labeledCard("镜像:"));
    check(
      image.includes("以实例：" + sourceId + "的系统创建新实例") && image.match(/[a-z0-9]{10}-[a-z0-9]{8}/g)?.length === 1,
      "未核实唯一的系统盘模板",
      "身份"
    );
    const disk = params.getAll("copy_data_disk");
    check(disk.length === 1 && ["1", ""].includes(disk[0]), "无法核实复制数据盘选项", "配置");
    const copy = disk[0] === "1";
    check(
      params.getAll("ft_sparse").length === 1 && params.get("ft_sparse") === "",
      "稀疏文件拷贝选项未核实。请从实例列表重新进入，保持优化开关关闭",
      "配置"
    );
    check(
      params.getAll("expand_size").length === 1 && params.get("expand_size") === "0",
      "当前克隆页含扩容或参数不明，请从实例列表按零扩容重新进入",
      "费用"
    );
    const billing = txt(one(labeledCard("计费方式:"), "label[role=radio][aria-checked=true]", "计费方式"));
    const filters = filterGroups();
    const region = selected("选择地区", options("选择地区:", false, filters));
    const amounts = options("GPU数量:", false, filters);
    const quantities = amounts.map(({ label, input }) => {
      const n = txt(label);
      check(input.type === "radio" && /^[1-9]\d?$/.test(n) && Number(n) <= 64, "GPU 卡数无法识别，请核对官网");
      return Number(n);
    });
    check(new Set(quantities).size === amounts.length, "GPU 卡数重复，请核对官网");
    const count = Number(selected("GPU 数量", amounts));
    const counts = quantities.filter((_, i) => !amounts[i].input.disabled && enabled(amounts[i].label));
    const opts = gpuOptions(filters), models = opts.filter((x) => x.input.checked).map((x) => x.input.value);
    if (g) {
      check(
        g.account === account3 && sourceId === g.sourceId && region === g.plan.region,
        "账号、源实例或地区变化",
        "身份"
      );
      check(copy === g.plan.copy && billing === g.plan.billing, "磁盘或计费选项与方案不同", "配置");
      check(Date.now() < g.until, "已超过操作时限", "任务");
    }
    return {
      kind: "clone",
      sourceId,
      name: names.join(" / "),
      copy,
      billing,
      region,
      count,
      counts,
      account: account3,
      models,
      choices: opts.map((x) => x.input.value)
    };
  }
  function price(cell) {
    const prices = all(cell, ".price-slot .price");
    if (prices.length !== 1 || getComputedStyle(prices[0]).textDecorationLine.includes("line-through")) return null;
    const lines = txt(prices[0]).split("\n").map((s) => s.trim()).filter(Boolean);
    const struck = all(prices[0], "span").filter(
      (e) => getComputedStyle(e).textDecorationLine.includes("line-through")
    );
    if (lines.length !== 1 + struck.length || struck.some((s, i) => txt(s) !== lines[i + 1])) return null;
    const match = /^[￥¥](\d+(?:\.\d{1,2})?)\/时$/.exec(lines[0]);
    return match ? money(match[1]) : null;
  }
  function tableMatches(models) {
    const rows = table(one(document, ".machine-table", "主机表"), ["算力型号/显存"]);
    return rows.length > 0 && rows.every(({ cells }) => models.includes(txt(cells[0]).split("\n")[0].trim()));
  }
  function stockOf(cell) {
    const qty = /^(\d+)\s*\/\s*(\d+)$/.exec(txt(cell));
    check(qty && Number(qty[2]) > 0 && Number(qty[2]) <= 64 && Number(qty[1]) <= Number(qty[2]), "主机库存结构变化");
    return { free: Number(qty[1]), total: Number(qty[2]) };
  }
  function hostRows(c, { minFree = 0, target = "" } = {}) {
    const root = one(document, ".machine-table", "主机表");
    const columns = ["主机ID", "算力型号/显存", "空闲GPU", "每GPU分配", "CPU型号", "硬盘", "驱动/CUDA", "价格(单卡)"];
    const rows = table(root, columns);
    if (minFree && rows.every(({ cells }) => stockOf(cells[2]).free < minFree)) return [];
    const at = documentAt();
    const ids = rows.map(({ cells }) => txt(one(cells[0], ".machineId", "主机编号")));
    check(new Set(ids).size === ids.length, "同一主机编号出现多次");
    return rows.flatMap(({ row, cells: [, gpu, stock, alloc, cpuModel, disk, versions, cost] }, index) => {
      const id2 = ids[index];
      if (target && target !== id2) return [];
      const label = one(row, "label[role=radio]", "主机单选框");
      const radio = unique([...label.querySelectorAll("input[type=radio]")], "主机控件");
      const [model, ram, ...rest] = txt(gpu).split(/\n+/).map((x) => x.trim());
      check(/^[A-Za-z0-9-]+机$/.test(id2) && validModel(model) && ram && rest.length === 0, "主机编号或型号结构变化");
      const value = (s, re) => {
        const m = re.exec(s);
        return m ? Number(m[1]) : null;
      };
      const hardware = /^CPU：\s*(\d+)\s*核\s*内存：\s*(\d+)\s*GB$/.exec(txt(alloc));
      const capacity = /^数据盘：\s*(\d+)\s*GB\s*可扩容：\s*(\d+)\s*GB$/.exec(txt(disk));
      const capabilities = /^驱动：\s*(\d{1,4}(?:\.\d{1,4}){0,3})\s*CUDA：\s*(\d{1,4}(?:\.\d{1,4}){0,3})$/.exec(
        txt(versions)
      );
      check(radio.checked === (label.getAttribute("aria-checked") === "true"), "主机选中状态尚未同步", "加载");
      const host2 = {
        id: id2,
        gpu: model,
        vram: value(ram, /^(\d+(?:\.\d+)?)GB$/),
        ...stockOf(stock),
        enabled: enabled(label) && !radio.disabled,
        selected: radio.checked && label.getAttribute("aria-checked") === "true",
        region: c.region,
        billing: c.billing,
        cpu: hardware ? Number(hardware[1]) : null,
        memory: hardware ? Number(hardware[2]) : null,
        cpuModel: txt(cpuModel).replace(/\s+/g, " "),
        disk: capacity ? Number(capacity[1]) : null,
        expand: capacity ? Number(capacity[2]) : null,
        driver: capabilities?.[1] ?? "",
        cuda: capabilities?.[2] ?? "",
        cents: price(cost),
        at
      };
      return { host: host2, label };
    });
  }
  function readClone(account3, g, minFree = 0) {
    const c = context(account3, g);
    check(c.billing === "按量计费", "当前仅支持按量计费，不会自动切换", "费用");
    const hosts = hostRows(c, { minFree }).map((x) => x.host);
    const picked = hosts.filter((x) => x.selected);
    check(picked.length <= 1, "出现多个已选主机");
    return { ...c, hosts, at: Date.now() };
  }
  function summary() {
    const details = one(document, ".desc-right", "实例规格");
    const get = (s) => txt(
      one(
        unique(
          all(details, ".item").filter((e) => all(e, ".ins-label").some((l) => txt(l) === s)),
          s
        ),
        ".ins-value",
        s + "字段"
      )
    );
    const sum = one(document, ".pay-wrap .sum", "费用摘要");
    check(
      [".pay-mode", ".num", ".rmb", ".unit"].every((selector) => all(sum, selector).length === 2) && txt(sum).match(/[￥¥元]/g)?.length === 2,
      "费用项目数量变化，请在官网核对",
      "费用"
    );
    const fee = (name, unit) => {
      const box = exact(sum, ".pay-mode", name).parentElement;
      if (txt(one(box, ".unit", "价格单位")) !== unit || !/^元$|^[￥¥]$/.test(txt(one(box, ".rmb", "币种"))))
        return null;
      const number = one(box, ".num", "价格");
      if (getComputedStyle(number).textDecorationLine.includes("line-through")) return null;
      return money(txt(number));
    };
    const section = one(document, ".data-disk", "数据盘设置");
    const inputs = all(section, "input:not([type=hidden])");
    const toggle = unique(
      inputs.filter((e) => e.type === "checkbox" && e.closest("label.needExpand")),
      "扩容开关"
    );
    const sizes = inputs.filter((e) => e.matches("input[role=spinbutton]") && e.closest(".disk-size"));
    const field = sizes[0];
    const amount = field?.getAttribute("aria-valuenow");
    check(
      inputs.length === 1 + sizes.length && (!toggle.checked && !sizes.length || sizes.length === 1 && field.getAttribute("aria-valuemin") === "0" && (amount === "undefined" || amount === "0") && (field.value === "" || field.value === "0")),
      "无法确认零扩容，请核对数据盘设置",
      "费用"
    );
    const free = txt(section).match(/免费\s*(\d+)\s*GB/g);
    const disk = get("数据盘");
    check(
      free?.length === 1 && free[0].replace(/\s/g, "") === disk.replace(/ SSD$/, ""),
      "免费盘容量与配置摘要不符，请核对官网",
      "费用"
    );
    return {
      hour: fee("配置费用：", "/时"),
      day: fee("日常费用：", "/日"),
      gpu: get("GPU型号"),
      cpu: get("CPU"),
      memory: get("内存"),
      disk
    };
  }

  // src/content/confirmation.ts
  var boxSelector = ".el-overlay.is-message-box > .el-message-box[aria-modal=true][aria-label=dialog]";
  function permitted(text2, cmd) {
    const normalized = text2.replaceAll("（", "(").replaceAll("）", ")").replaceAll("，", ",").replace(/。$/, "");
    const { gpu, vram, cuda, driver } = cmd.expected;
    if (!driver || /^99(?:\.|$)/.test(cuda)) return false;
    if (normalized === "您当前选择的为Ada架构的GPU(40系列、H800等),该架构的GPU需使用CUDA11.3及以上版本的CUDA")
      return (gpu === "RTX 4090" && vram === 24 || gpu === "vGPU-32GB" && vram === 32) && versionOK(cuda, "11.3");
    return normalized === "您当前选择的为Blackwell架构的GPU(如50系列等),该架构的GPU需使用CUDA12.8及以上版本的CUDA" && gpu === "RTX 5090" && vram === 32 && versionOK(cuda, "12.8");
  }
  function continueButton(box, cmd) {
    const unknown = "无法确认这是本次创建弹窗，请在官网核对，未自动继续";
    check(all(document, ".el-overlay").length === 1 && box.matches(boxSelector), unknown);
    const message = one(box, ":scope > .el-message-box__content .el-message-box__message", "确认说明");
    const actions = one(box, ":scope > .el-message-box__btns", "创建弹窗操作区");
    const confirm = exact(actions, ":scope > button[type=button]", "继续");
    const buttons = all(actions, ":scope > button[type=button]");
    check(
      buttons.length === 2 && buttons[1] === confirm && compact(buttons[0]) === "重新选择" && enabled(buttons[0]) && all(box, "button,[role=button]").every(
        (e) => buttons.includes(e) || e.matches("button.el-message-box__headerbtn[type=button][aria-label=Close]")
      ) && !all(box, "a,input,textarea,select,[role=checkbox],[role=radio],iframe,form,[contenteditable=true]").length && compact(box) === compact(message) + compact(buttons[0]) + "继续" && all(actions, "button.el-button--primary").length === 1 && confirm.matches(".el-button--primary") && enabled(confirm),
      unknown
    );
    const h = cmd.expected;
    check(
      hourly(h, cmd.plan.count) !== null && cmd.plan.models.includes(h.gpu) && permitted(compact(message), cmd),
      "型号、兼容提示或费用与授权范围不符，请在官网核对，未自动继续",
      "权限"
    );
    return confirm;
  }
  function onTakeover(intervene) {
    const events = ["pointerdown", "keydown", "pagehide", "visibilitychange", "popstate", "hashchange"];
    const manualClick = (event) => {
      if (event.isTrusted) intervene();
    };
    window.addEventListener("click", manualClick, true);
    for (const event of events) window.addEventListener(event, intervene, true);
    window.addEventListener("blur", intervene);
    return () => {
      window.removeEventListener("click", manualClick, true);
      for (const event of events) window.removeEventListener(event, intervene, true);
      window.removeEventListener("blur", intervene);
    };
  }
  function waitForPrompt(signal, deadline, click) {
    return new Promise((resolve, reject) => {
      const previous = new Set(document.querySelectorAll(".el-message-box"));
      const original = location.href;
      let first;
      let firstText = "";
      let finished = false;
      const observer = new MutationObserver(probe);
      const timer = setTimeout(
        () => finish(new Fault("任务", "未等到可核实的二次确认，请检查官网")),
        Math.max(0, deadline - Date.now())
      );
      const stop = onTakeover(intervene);
      function intervene() {
        finish(new Fault("任务", "已切换页面或用户接管，未自动确认"));
      }
      function finish(value) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        observer.disconnect();
        signal.removeEventListener("abort", intervene);
        stop();
        if (value instanceof Error) reject(value);
        else resolve(value);
      }
      function probe(changes = []) {
        if (finished) return;
        try {
          check(
            !signal.aborted && document.visibilityState === "visible" && location.pathname === CLONE && location.href === original && Date.now() < deadline,
            "页面、任务或确认时限变化，请核对官网",
            "任务"
          );
          const dialogs = visibleDialogs();
          check(dialogs.length <= 1, "出现多个弹窗，未自动确认");
          for (const m of changes) {
            for (const node of m.removedNodes)
              if (node.nodeType === 1) {
                const e = node;
                check(
                  !e.matches(".el-message-box,[role=dialog],.el-overlay") && !e.querySelector(".el-message-box,[role=dialog]"),
                  "弹窗已撤换，未自动确认"
                );
              }
          }
          if (first) check(dialogs[0] === first, "弹窗已变化，未自动确认");
          if (!dialogs.length) {
            if (all(document, ".el-overlay.is-message-box").length === 1) return;
            try {
              inspectSafety();
            } catch (e) {
              if (!(e instanceof Fault && e.kind === "加载")) throw e;
            }
            return;
          }
          const box = dialogs[0];
          check(box.matches(boxSelector) && !previous.has(box), "出现无关或先前的弹窗，未自动确认");
          first = box;
          inspectSafety(box);
          const message = all(box, ".el-message-box__message");
          if (message.length) {
            const text2 = compact(message[0]);
            check(!firstText || firstText === text2, "确认内容已变化，请在官网核对");
            firstText = text2;
          }
          if (!all(box, ":scope > .el-message-box__btns button").length) return;
          finish(box);
        } catch (error) {
          finish(error instanceof Error ? error : new Fault("网页", "请在官网核实二次确认"));
        }
      }
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["class", "style", "aria-hidden", "hidden", "aria-modal"]
      });
      signal.addEventListener("abort", intervene, { once: true });
      try {
        check(!signal.aborted && Date.now() < deadline, "已取消或超时，未点击创建", "任务");
        click();
        probe(observer.takeRecords());
      } catch (e) {
        finish(e instanceof Error ? e : new Fault("任务", "创建时出现异常，请核对官网"));
      }
    });
  }

  // src/content/actions.ts
  function active(signal) {
    check(!signal.aborted, "操作已取消", "任务");
  }
  function until(test, signal, timeout = 9e3, quiet = 100, scope2 = document.body, label = "页面") {
    active(signal);
    const page = scope2 === document.body;
    if (page && test()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      let timer, done = false;
      let urgent = false;
      const observer = new MutationObserver(() => {
        if (!urgent) changed(page);
      });
      const limit = setTimeout(() => finish(new Fault("加载", label + "响应超时，未继续操作")), timeout);
      const cancel2 = () => finish(new Fault("任务", "操作已取消"));
      function finish(error) {
        if (done) return;
        done = true;
        observer.disconnect();
        clearTimeout(timer);
        clearTimeout(limit);
        signal.removeEventListener("abort", cancel2);
        if (error) reject(error);
        else resolve();
      }
      function changed(early = false) {
        clearTimeout(timer);
        urgent = early;
        timer = setTimeout(
          () => {
            try {
              active(signal);
              if (test()) finish();
              else changed();
            } catch (e) {
              finish(e);
            }
          },
          early ? 40 : typeof quiet === "number" ? quiet : quiet()
        );
      }
      observer.observe(scope2, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["aria-checked", "disabled", "aria-busy"]
      });
      signal.addEventListener("abort", cancel2, { once: true });
      changed();
    });
  }
  function safeClick(node, signal, dialog = false) {
    active(signal);
    inspectSafety(dialog);
    check(
      node.isConnected && visible(node) && enabled(node) && !node.closest("a,form") && !node.matches("button:not([type=button])"),
      "控件不可用或类型已变"
    );
    node.click();
  }
  async function scanList(key, diskFor, signal) {
    const rows = sourceRows();
    const initial = rows.find(({ source }) => source.id === diskFor);
    if (!initial || initial.source.status !== "已关机") return readList(key, rows);
    const button = exact(initial.spec, "button[type=button]", "查看详情");
    check(enabled(button), "源实例详情不可用，请在官网核对");
    const owner = accountLabel();
    let diskGB;
    try {
      for (const type of ["mouseenter", "mouseover"])
        button.dispatchEvent(new MouseEvent(type, { view: window, bubbles: type === "mouseover" }));
      await until(
        () => {
          inspectSafety();
          check(button.isConnected && accountLabel() === owner, "来源行或账号已切换，请重新读取", "身份");
          diskGB = sourceDisk(button);
          return diskGB !== void 0;
        },
        signal,
        3500,
        120,
        document.body,
        "源数据盘详情"
      );
      active(signal);
      const checked = sourceRows();
      const current = checked.find((r) => r.source.id === diskFor);
      check(
        current && current.spec.contains(button) && current.source.status === "已关机" && accountLabel() === owner && diskGB && sourceDisk(button) === diskGB,
        "无法确认数据盘属于当前来源，请重新读取",
        "身份"
      );
      current.source.diskGB = diskGB;
      return readList(key, checked);
    } finally {
      for (const type of ["mouseout", "mouseleave"])
        button.dispatchEvent(new MouseEvent(type, { view: window, bubbles: type === "mouseout" }));
    }
  }
  async function enter(g, signal) {
    const find = () => {
      const r = unique(
        sourceRows().filter((x) => x.source.id === g.sourceId),
        "源实例"
      );
      check(
        r.source.status === "已关机" && r.source.region === g.plan.region,
        "源实例必须已关机且在指定地区",
        "身份"
      );
      return r;
    };
    const before = readList(g.account);
    const button = exact(find().actions, "button[aria-controls]", "更多");
    const id2 = button.getAttribute("aria-controls");
    check(id2 && /^dropdown-menu-[\w-]+$/.test(id2), "未找到归属菜单");
    const dropdown = button.closest(".el-dropdown");
    check(dropdown && button.getAttribute("aria-haspopup") === "list" && enabled(button), "更多菜单结构变化");
    active(signal);
    inspectSafety();
    for (const el of [dropdown, button]) {
      el.dispatchEvent(new MouseEvent("mouseenter", { view: window }));
    }
    button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, view: window }));
    await until(
      () => !!document.getElementById(id2) && visible(document.getElementById(id2)),
      signal,
      5e3,
      120,
      document.body,
      "更多菜单"
    );
    check(exact(find().actions, "button[aria-controls]", "更多") === button, "源实例行已变化");
    const menu = one(document, "ul.el-dropdown-menu#" + CSS.escape(id2), "源实例菜单");
    const item = exact(menu, "li > span", "克隆实例").parentElement;
    check(item.getAttribute("aria-disabled") === "false" && /^克隆实例新?$/.test(compact(item)), "克隆入口不可用");
    safeClick(item, signal);
    await until(
      () => all(document, "[role=dialog].copy-dialog").length === 1,
      signal,
      5e3,
      150,
      document.body,
      "克隆弹窗"
    );
    function dialog() {
      inspectSafety(true);
      const root = one(document, "[role=dialog].copy-dialog", "克隆弹窗");
      exact(root, ".el-dialog__title", "克隆实例");
      check(
        txt(root).includes("克隆后源实例不受影响") && Number(compact(root).match(/今天剩余克隆次数：(\d+)次/)?.[1]) > 0,
        "请核对当日剩余克隆次数",
        "权限"
      );
      const disk = (s) => {
        const label = exact(root, "label", s);
        const input = unique([...label.querySelectorAll("input[type=checkbox]")], s);
        return { label, input };
      };
      const sys = disk("系统盘"), data = disk("数据盘");
      const sparse = one(root, ".el-switch[role=switch]", "稀疏文件优化开关");
      const sparseInput = unique(
        [...sparse.querySelectorAll("input[type=checkbox]")],
        "稀疏文件优化"
      );
      check(
        txt(root).includes("优化稀疏文件拷贝") && sparse.getAttribute("aria-checked") === "false" && !sparseInput.checked && root.querySelectorAll("input[type=checkbox]").length === 3,
        "请核对克隆选项，关闭优化稀疏文件拷贝后重新开始",
        "配置"
      );
      check(
        sys.input.checked && sys.input.disabled && !data.input.disabled && all(root, "label").length === 2,
        "磁盘选项发生变化"
      );
      check(
        all(root, ".el-dialog__footer button").length === 2 && !!exact(root, ".el-dialog__footer button", "取消"),
        "按钮结构已变"
      );
      return { root, data };
    }
    let d = dialog();
    if (d.data.input.checked !== g.plan.copy) {
      safeClick(d.data.label, signal, true);
      await until(() => dialog().data.input.checked === g.plan.copy, signal);
    }
    check(await account2() === g.account, "账号显示发生变化", "身份");
    find();
    d = dialog();
    check(d.data.input.checked === g.plan.copy && Date.now() < g.until, "磁盘选项不符或已超时");
    safeClick(exact(d.root, ".el-dialog__footer button", "继续"), signal, true);
    return before;
  }
  async function settled(signal, quiet = 650) {
    const scope2 = one(document, ".select-server", "选机区");
    await until(
      () => !all(scope2, ".el-loading-mask,[aria-busy=true]").length && all(scope2, ".machine-table table.el-table__body").length === 1,
      signal,
      1e4,
      quiet,
      scope2
    );
    inspectSafety();
  }
  function assertCriteria(g, c = context(g.account, g)) {
    check(
      c.count === g.plan.count && c.counts?.includes(c.count) && sameList(c.models, g.plan.models),
      "网页筛选条件已变化，请恢复后继续或停止并重新配置",
      "配置"
    );
    return c;
  }
  async function configure(g, signal) {
    const { plan } = g;
    const owner = accountLabel();
    let c = context(g.account, g);
    check(
      plan.models.every((x) => c.choices.includes(x)),
      "该地区页面未提供所填型号，请按网页原文填写",
      "配置"
    );
    check(c.counts?.includes(plan.count), "该卡数在官网不可选，请停止并调整卡数", "配置");
    if (!plan.extraPage && c.count === plan.count && sameList(c.models, plan.models)) return;
    const amount = unique(
      options("GPU数量:").filter((x) => txt(x.label) === String(plan.count)),
      "GPU 卡数"
    );
    if (!amount.input.checked) {
      safeClick(amount.label, signal);
      await settled(signal);
      c = context(g.account, g);
      check(c.count === plan.count, "网页未应用卡数", "配置");
    }
    const changes = [
      ...plan.models.filter((x) => !c.models.includes(x)),
      ...c.models.filter((x) => !plan.models.includes(x))
    ];
    check(changes.length <= 8, "请先在网页缩小型号范围，单次最多变更 8 项", "配置");
    for (const [index, name] of changes.entries()) {
      check(accountLabel() === owner, "切换型号期间账号变化，已停止操作", "身份");
      const cur = context(g.account, g);
      if (cur.models.includes(name) === plan.models.includes(name)) continue;
      const o = unique(
        gpuOptions().filter((x) => x.input.value === name),
        "GPU 型号"
      );
      check(!o.input.disabled, "该型号已禁用", "配置");
      const machineIds = () => all(document, ".machine-table tbody .machineId").map(txt);
      const previous = new Set(machineIds());
      let tableLoading = false;
      safeClick(o.label, signal);
      await settled(signal, () => {
        if (loading(".machine-table")) {
          tableLoading = true;
          return 950;
        }
        const ids = machineIds();
        return previous.size > 0 && ids.length >= previous.size && ids.every((id2) => /^[A-Za-z0-9-]+机$/.test(id2)) && (tableLoading || ids.some((id2) => !previous.has(id2))) ? tableLoading && index < changes.length - 1 ? 40 : 100 : 950;
      });
      check(context(g.account, g).models.includes(name) === plan.models.includes(name), "网页未应用型号", "配置");
    }
    if (plan.extraPage && !hostRows(assertCriteria(g)).some((x) => !reasons(x.host, plan, Date.now(), g.diskGB).length)) {
      const body = one(document, ".machine-table .el-table__body-wrapper", "主机滚动区域");
      if (body.scrollHeight > body.clientHeight && body.scrollTop + body.clientHeight < body.scrollHeight - 2) {
        active(signal);
        body.scrollTop = body.scrollHeight;
        await settled(signal, 1100);
      }
    }
  }
  function selectedRow(id2) {
    const labels = all(document, ".machine-table tbody label[role=radio][aria-checked=true]");
    if (labels.length !== 1 || !labels[0].querySelector("input[type=radio]:checked")) return;
    const row = labels[0].closest("tr");
    if (row && txt(one(row, ".machineId", "已选主机编号")) === id2) return row;
  }
  async function selectHost(g, h, signal) {
    const c = assertCriteria(g);
    const [target] = hostRows(c, { target: h.id });
    check(target, "候选主机已离开列表，请重新核对库存", "库存");
    check(
      sameMachine(h, target.host) && !reasons(h, g.plan, Date.now()).length && !reasons(target.host, g.plan, Date.now()).length,
      "库存或配置发生变化",
      "库存"
    );
    if (!target.host.selected) {
      safeClick(target.label, signal);
      await settled(signal, 120);
      await until(() => !!selectedRow(h.id), signal, 3e3, 70, document.body, "主机选中");
    }
    check(await account2() === g.account, "账号显示发生变化", "身份");
    const { page: final } = await checkedSelection(g, h, signal);
    const action = exact(document, ".pay-wrap .operation button", "创建并开机");
    check(enabled(action), "网页当前不允许创建，请人工检查", "库存");
    return final;
  }
  function preview(key) {
    if (location.pathname === LIST) return readList(key);
    if (!all(document, ".machine-table table.el-table__body").length)
      return { ...context(key), hosts: [], loading: true, at: Date.now() };
    const page = readClone(key);
    return page.models.length && page.hosts.some((h) => !page.models.includes(h.gpu)) ? { ...page, loading: true, hosts: [] } : page;
  }
  async function execute(cmd, signal) {
    if (cmd.op === "confirmOnce") return confirmOnce(cmd, signal);
    if (cmd.op === "reloadCheck" && Date.now() - documentAt() > FRESH) {
      inspectSafety(false, true);
      const key2 = await account2();
      active(signal);
      inspectSafety(false, true);
      return { ...context(key2, cmd), hosts: [], at: Date.now() };
    }
    if (cmd.op === "reloadCheck") check(document.readyState === "complete", "选机页尚未加载完成", "加载");
    if (cmd.op === "scanReady") {
      inspectSafety();
      check(
        location.pathname === LIST ? listReady() : all(document, ".select-server .filter-item label").length,
        "页面尚未就绪",
        "加载"
      );
      const key2 = await account2();
      active(signal);
      inspectSafety();
      return preview(key2);
    }
    await until(
      () => {
        if (all(document, ".navigator .user-info > div > span").some((node) => !!txt(node))) return true;
        inspectSafety(false, true);
        return false;
      },
      signal,
      7e3,
      150,
      document.body,
      "登录状态"
    );
    let emptySince;
    await until(
      () => {
        const ready = !loading() && (location.pathname === LIST ? listReady() : location.pathname === CLONE && all(document, ".machine-table table.el-table__body").some((t) => !!t.querySelector("tbody")) && gpuLabelsReady());
        if (!ready) {
          emptySince = void 0;
          inspectSafety(false, true);
          return false;
        }
        if (location.pathname !== LIST || document.querySelector(".el-table.instance-table tbody tr")) return true;
        inspectSafety();
        emptySince ??= performance.now();
        return performance.now() - emptySince >= 1500;
      },
      signal,
      12500,
      350,
      document.body,
      location.pathname === CLONE ? "GPU 型号和主机表加载" : "实例列表加载"
    );
    const key = await account2();
    active(signal);
    inspectSafety();
    if (cmd.op === "scan")
      return cmd.diskFor && location.pathname === LIST ? scanList(key, cmd.diskFor, signal) : preview(key);
    check(key === cmd.account && Date.now() < cmd.until, "账号发生变化或已超时", "身份");
    if (cmd.op === "enter") {
      check(location.pathname === LIST, "实例列表已切换");
      return enter(cmd, signal);
    }
    if (cmd.op === "select") {
      if (cmd.taskId) check(!used.has(document), "此页面已尝试过创建，请核对订单并刷新后再开始", "任务");
      return selectHost(cmd, cmd.expected, signal);
    }
    if (cmd.op === "configure") {
      await configure(cmd, signal);
      check(await account2() === key, "操作期间账号变化，请重新读取", "身份");
      active(signal);
      inspectSafety();
      if (document.readyState !== "complete")
        return { ...assertCriteria(cmd), hosts: [], at: Date.now(), loading: true };
    }
    if (cmd.op === "reloadCheck") return readClone(key, cmd, cmd.plan.count);
    const page = readClone(key, cmd);
    assertCriteria(cmd, page);
    if (page.hosts.length && page.hosts.every((h) => cmd.plan.models.includes(h.gpu))) return page;
    emptySince = void 0;
    await until(
      () => {
        inspectSafety(false, true);
        if (loading() || !document.querySelector(".machine-table table.el-table__body tbody")) {
          emptySince = void 0;
          return false;
        }
        if (document.querySelector(".machine-table tbody tr")) {
          emptySince = void 0;
          return tableMatches(cmd.plan.models);
        }
        emptySince ??= performance.now();
        return performance.now() - emptySince >= 2500;
      },
      signal,
      4500,
      250,
      document.body,
      "主机表未同步筛选条件，"
    );
    check(await account2() === key, "操作期间账号变化，请重新读取", "身份");
    active(signal);
    inspectSafety();
    const settledPage = readClone(key, cmd);
    assertCriteria(cmd, settledPage);
    check(
      settledPage.hosts.every((h) => cmd.plan.models.includes(h.gpu)),
      "主机表未同步筛选条件，请等待加载完成",
      "加载"
    );
    return settledPage;
  }
  var used = /* @__PURE__ */ new WeakSet();
  async function checkedSelection(g, expected, signal, modal) {
    const owner = accountLabel();
    function read() {
      active(signal);
      inspectSafety(modal);
      check(owner === accountLabel(), "核价时账号已变化", "身份");
      const page = readClone(g.account, g);
      assertCriteria(g, page);
      const selected2 = unique(
        page.hosts.filter((x) => x.selected),
        "当前选中主机"
      );
      const now = Date.now();
      check(
        sameMachine(expected, selected2) && !reasons(selected2, g.plan, now).length && !reasons(expected, g.plan, now).length,
        "库存、型号或配置发生变化",
        "库存"
      );
      if (modal) check(sameOffer(expected, selected2), "点击创建后报价变化，请本人核对，不再自动继续", "费用");
      return { page, selected: selected2, quote: summary() };
    }
    let current = read();
    const total = hourly(current.selected, g.plan.count);
    if (!modal && total !== null && current.quote.hour !== null && current.quote.day === 0 && (!sameOffer(expected, current.selected) || total !== current.quote.hour)) {
      let seen = current.selected.cents;
      await until(
        () => {
          inspectSafety();
          check(owner === accountLabel(), "核价时账号已变化", "身份");
          const row = selectedRow(expected.id);
          check(row, "选中主机已变化，请重新核对", "库存");
          const cents = price(row), quote = summary();
          check(quote.day === 0 && cents && quote.hour !== null, "日费或价格无法核实，请核对官网", "费用");
          const stable = seen === cents && cents * g.plan.count === quote.hour;
          seen = cents;
          return stable;
        },
        signal,
        1600,
        80,
        one(document, ".pay-wrap", "费用区域"),
        "网页报价同步"
      );
      current = read();
      check(current.selected.cents === seen, "网页报价仍在变化，请重新核价", "库存");
    }
    active(signal);
    verifyQuote(current.selected, g.plan, Date.now(), current.quote);
    return current;
  }
  async function confirmOnce(cmd, signal) {
    const owner = accountLabel();
    const key = await account2();
    check(owner === accountLabel() && key === cmd.account, "账号发生变化，未点击创建", "身份");
    check(!used.has(document), "本页已尝试提交，禁止重复操作", "任务");
    check(cmd.expected.selected && cmd.prompt === CREATE_PROMPT && cmd.taskId, "未核实本次选机凭据", "任务");
    const { selected: selected2 } = await checkedSelection(cmd, cmd.expected, signal);
    check(
      accountLabel() === owner && document.visibilityState === "visible" && document.readyState === "complete",
      "选机页面已切换或未加载完成",
      "任务"
    );
    const button = exact(document, ".pay-wrap .operation button", "创建并开机");
    check(
      button.matches("button[type=button]") && !button.closest("form,a") && enabled(button) && Date.now() < cmd.until,
      "提交按钮不可用或已过期"
    );
    const deadline = Math.min(Date.now() + 8e3, cmd.until, cmd.expected.at + FRESH, documentAt() + FRESH);
    used.add(document);
    const here = location.href;
    const box = await waitForPrompt(signal, deadline, () => safeClick(button, signal));
    check(accountLabel() === owner && location.href === here, "账号或页面发生变化，未自动继续", "身份");
    const { page } = await checkedSelection(cmd, selected2, signal, box);
    const confirm = continueButton(box, { ...cmd, expected: selected2 });
    check(
      document.visibilityState === "visible" && document.readyState === "complete" && accountLabel() === owner && location.href === here && Date.now() < deadline && button === exact(document, ".pay-wrap .operation button", "创建并开机") && button.matches(".is-loading:disabled"),
      "创建操作已变化，未自动确认",
      "任务"
    );
    safeClick(confirm, signal, box);
    return page;
  }

  // src/content/watch.ts
  var warnings = "[role=dialog],[role=alert],[role=alertdialog],dialog,[aria-modal=true],.el-overlay,.el-message-box,.el-message,.el-notification,input[type=password],iframe,[id*=captcha i],[class*=captcha i]";
  var relevantNode = ".machine-table,.filter-item,.user-info,.create-wrap .card > .value," + warnings;
  function observeInventory(baseline, wake, deadline, guard) {
    let stopped = false;
    const url = location.href;
    const expires = documentAt() + FRESH;
    let timer;
    const observer = new MutationObserver((mutations) => {
      if (location.href !== url) return signal();
      let relevant = false;
      for (const change of mutations) {
        const el = change.target.nodeType === 1 ? change.target : change.target.parentElement;
        let old = change.oldValue, value = change.target.nodeValue;
        if (change.type === "childList" && change.addedNodes.length === 1 && change.removedNodes.length === 1 && change.addedNodes[0].nodeType === 3 && change.removedNodes[0].nodeType === 3) {
          old = change.removedNodes[0].nodeValue;
          value = change.addedNodes[0].nodeValue;
        }
        if (value != null && value === old) continue;
        if (change.type === "attributes" && (change.attributeName === "class" || change.attributeName === "style") && !el?.matches(warnings))
          continue;
        if (el?.closest(".user-info,.instanceID") || Date.now() <= expires && value && /^\s*\d+\s*\/\s*\d+\s*$/.test(value) && el?.closest(".machine-table tbody td"))
          return signal();
        if (el?.closest(relevantNode)) relevant = true;
        if (relevant || change.type !== "childList") continue;
        relevant = [...change.addedNodes, ...change.removedNodes].some((node) => {
          if (node.nodeType !== 1) return false;
          const elem = node;
          return elem.matches(relevantNode) || !!elem.querySelector(relevantNode);
        });
      }
      if (relevant) compare();
    });
    function signal() {
      if (stopped) return;
      stop();
      wake();
    }
    function filterChanged(event) {
      if (event.target instanceof window.Element && event.target.closest(".select-server .filter-item")) signal();
    }
    function stop() {
      stopped = true;
      clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener("change", filterChanged, true);
      window.removeEventListener("popstate", signal);
      window.removeEventListener("hashchange", signal);
      window.removeEventListener("offline", signal);
      window.removeEventListener("pageshow", compare);
    }
    function compare() {
      if (stopped) return;
      try {
        if (location.pathname === CLONE && location.href === url) {
          inspectSafety();
          const c = context(guard?.account ?? "", guard);
          if (guard && (c.count !== guard.plan.count || !sameList(c.models, guard.plan.models))) return signal();
          if (guard)
            void account2().then((key) => {
              if (key !== guard.account) signal();
            }, signal);
          if (Date.now() > expires || inventoryKey(hostRows(c).map((x) => x.host)) === baseline) return;
        }
      } catch {
      }
      signal();
    }
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      characterDataOldValue: true,
      attributes: true,
      attributeFilter: [
        "aria-disabled",
        "disabled",
        "aria-checked",
        "aria-busy",
        "hidden",
        "aria-hidden",
        "class",
        "style"
      ]
    });
    document.addEventListener("change", filterChanged, true);
    window.addEventListener("popstate", signal);
    window.addEventListener("hashchange", signal);
    window.addEventListener("offline", signal);
    window.addEventListener("pageshow", compare);
    compare();
    function arm() {
      if (stopped || !deadline || !Number.isFinite(deadline.due)) return;
      const left = deadline.due - Date.now();
      if (left > 0) {
        timer = setTimeout(arm, left);
        return;
      }
      stop();
      deadline.run();
    }
    arm();
    return stop;
  }

  // src/content/catalog.ts
  function observeCatalog(announce) {
    let last = "", timer, generation = 0;
    async function read() {
      timer = void 0;
      if (location.pathname !== CLONE) {
        last = "";
        return;
      }
      const version = ++generation;
      try {
        const accountKey = await account2();
        if (version !== generation || location.pathname !== CLONE) return;
        const { choices, region } = context(accountKey);
        const signature = JSON.stringify([accountKey, region, choices]);
        if (signature !== last) {
          last = signature;
          announce({ account: accountKey, region, choices, at: Date.now() });
        }
      } catch {
      }
    }
    function schedule() {
      clearTimeout(timer);
      timer = setTimeout(() => void read(), 100);
    }
    const observer = new MutationObserver((events) => {
      if (location.pathname !== CLONE) {
        last = "";
        return;
      }
      if (!last && timer === void 0 || events.some((m) => {
        const el = m.target.nodeType === 1 ? m.target : m.target.parentElement;
        return el?.closest(".user-info,.filter-item,.instanceID") || [...m.addedNodes].some(
          (n) => n.nodeType === 1 && (n.matches(".select-server,.filter-item,.user-info") || !!n.querySelector(".st-checkbox,.user-info"))
        );
      }))
        schedule();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["aria-checked"]
    });
    schedule();
    return () => {
      ++generation;
      clearTimeout(timer);
      observer.disconnect();
    };
  }

  // src/content/index.ts
  var running;
  var documentKey = crypto.randomUUID();
  var prepared;
  function expireSelection() {
    prepared?.clear();
    prepared = void 0;
  }
  function remember(request) {
    const stop = onTakeover(expireSelection);
    const timeout = setTimeout(expireSelection, FRESH);
    prepared = {
      request,
      url: location.href,
      clear: () => {
        clearTimeout(timeout);
        stop();
      }
    };
  }
  function selectionKey(c) {
    return scope(c.account, c.sourceId, c.plan, false);
  }
  var disconnect;
  function post(message) {
    if (chrome.runtime?.id) void chrome.runtime.sendMessage({ channel: "watch-stock", ...message }).catch(() => {
    });
  }
  function cancel() {
    expireSelection();
    disconnect?.();
    disconnect = void 0;
    running?.abort();
  }
  chrome.runtime.onMessage.addListener((msg, sender, send) => {
    if (sender.id !== chrome.runtime.id || sender.tab || !object(msg) || msg.channel !== "watch-page") return;
    if (msg.op === "cancel") {
      cancel();
      send(true);
      return;
    }
    if (msg.op === "listen" || msg.op === "unlisten") {
      disconnect?.();
      disconnect = void 0;
      const { job, turn, due, baseline, key } = msg;
      if (msg.op === "listen" && typeof job === "string" && typeof key === "string" && !!key && Number.isSafeInteger(turn) && typeof due === "number" && Number.isSafeInteger(due) && typeof baseline === "string") {
        const guard = { ...msg, op: "inspect" };
        try {
          command(guard);
        } catch {
          send(false);
          return;
        }
        disconnect = observeInventory(
          baseline,
          () => post({ op: "changed", job, turn, key }),
          {
            due,
            run: () => post({ op: "due", job, turn, due, key })
          },
          guard
        );
      }
      send(msg.op === "unlisten" || !!disconnect);
      return;
    }
    if (running) {
      send({ ok: false, kind: "加载", message: "网页操作进行中" });
      return;
    }
    const controller = running = new AbortController();
    const release = (msg.op === "select" || msg.op === "confirmOnce") && msg.taskId ? onTakeover(() => controller.abort()) : void 0;
    void (async () => {
      try {
        const request = msg;
        command(request);
        const last = prepared;
        expireSelection();
        if ((request.op === "select" || request.op === "confirmOnce") && request.documentKey !== documentKey)
          throw new Fault("身份", "选机文档已更换，请重新检查库存");
        if (request.op === "confirmOnce" && (!last || last.request.taskId !== request.taskId || last.url !== location.href || last.request.until !== request.until || selectionKey(last.request) !== selectionKey(request) || !sameOffer(last.request.expected, request.expected) || last.request.expected.at !== request.expected.at))
          throw new Fault("任务", "本次选机已失效或被接管，请核对官网");
        const page = await execute(request, controller.signal);
        if (controller.signal.aborted) throw new Fault("任务", "网页操作已取消");
        if (request.op === "select" && request.taskId && page.kind === "clone") {
          const selected2 = page.hosts.find((h) => h.selected);
          if (selected2) remember({ ...request, expected: { ...selected2, at: request.expected.at } });
        }
        page.documentKey = documentKey;
        page.documentAt = documentAt();
        send({ ok: true, page });
      } catch (error) {
        const e = error instanceof Fault ? error : new Fault("网页", "网页结构异常，请检查后重试");
        send({ ok: false, kind: e.kind, message: e.message });
      } finally {
        release?.();
        running = void 0;
      }
    })();
    return true;
  });
  function attach() {
    if (location.pathname === CLONE) post({ op: "loaded" });
    const stop = observeCatalog((item) => post({ op: "catalog", item }));
    window.addEventListener(
      "pagehide",
      () => {
        stop();
        cancel();
      },
      { once: true }
    );
  }
  attach();
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) attach();
  });
})();
