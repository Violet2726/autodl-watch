"use strict";
(() => {
  // src/domain.ts
  var SITE = "https://www.autodl.com";
  var LIST = "/console/instance/list";
  var CLONE = "/cloneInstance";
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
  var inventoryKey = (hosts) => JSON.stringify(hosts.map(({ at: _, ...rest }) => rest));
  var sameList = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

  // src/filters.ts
  function money(raw) {
    const m = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(raw.trim());
    return m ? Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0")) : null;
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
  function verifyQuote(h, p, now, q) {
    check(!reasons(h, p, now).length && h.selected, "主机已变化，请重新核对", "库存");
    check(q.hour !== null && q.hour === h.cents * p.count && q.day === 0, "整机报价不符、缺失或有额外日费", "费用");
    check(q.gpu === h.gpu + " * " + p.count + "卡" && q.cpu === h.cpu * p.count + "核心" && q.memory === h.memory * p.count + "GB", "实例规格与主机行不符", "库存");
    check((q.extra === "" || q.extra === "0") && new RegExp("^免费" + h.disk + "GB(?: SSD)?$").test(q.disk), "未确认免费数据盘，禁止付费扩容", "费用");
  }

  // src/content/dom.ts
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
    return unique(all(root, selector).filter((e) => txt(e) === name), name);
  }
  var enabled = (e) => !e.matches(':disabled,.is-disabled,[aria-disabled="true"]') && !e.closest('.is-disabled,[aria-disabled="true"]');
  var loading = () => all(document, ".el-loading-mask,[aria-busy=true]").some((e) => e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0);
  var visibleDialogs = () => all(document, '[role="dialog"],[role="alertdialog"],dialog,.el-message-box,[aria-modal=true]');
  function inspectSafety(dialogAllowed = false) {
    check(location.origin === SITE, "仅支持 AutoDL 官网", "权限");
    if (!navigator.onLine) throw new Fault("网络", "网络断开");
    if (location.pathname === "/login" || all(document, "input[type=password]").length) throw new Fault("登录", "请在官网手动登录");
    check(location.pathname === LIST || location.pathname === CLONE, "请打开容器实例列表或克隆选机页");
    if (all(document, "iframe").some((x) => /captcha|验证/i.test(x.getAttribute("title") || ""))) throw new Fault("权限", "需要人工验证");
    const dialog = visibleDialogs();
    if (dialog.length || typeof dialogAllowed !== "boolean") {
      const allowed = dialog.length === 1 && (dialogAllowed === true ? dialog[0].matches(".copy-dialog") : dialog[0] === dialogAllowed);
      check(allowed, "存在未处理弹窗，请先在网页核对", "权限");
    }
    for (const e of all(document, "[role=alert],.el-message,.el-notification,[aria-live=assertive]")) {
      const s = txt(e);
      if (/余额不足|欠费/.test(s)) throw new Fault("费用", "网页提示余额或欠费问题，请人工核查");
      if (/登录|登陆/.test(s)) throw new Fault("登录", "请检查登录状态");
      if (/频繁|限流|验证|限制|稍后|权限/.test(s)) throw new Fault("权限", "网页出现限制或验证提示，请人工处理");
      if (e.matches(".el-message,.el-notification") || !s.includes("克隆实例仅能在同一地区内进行") && !s.includes("克隆后源实例不受影响") && !s.includes("安全提醒")) throw new Fault("网页", "出现未识别的页面消息");
    }
    if (loading()) throw new Fault("加载", "页面仍在加载");
  }
  async function account() {
    const node = one(document, ".navigator .user-info > div > span", "账号显示区");
    const s = txt(node);
    check(s.length > 0 && !/登录|注册/.test(s), "登录状态待确认", "登录");
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
    return Array.from(new Uint8Array(hash)).map((v) => v.toString(16).padStart(2, "0")).join("");
  }
  function table(root, names) {
    const heads = all(one(root, "table.el-table__header", "表头"), "th").map(compact);
    const positions = names.map((n) => unique(heads.flatMap((x, i) => x === n ? [i] : []), "列「" + n + "」"));
    const body = one(root, "table.el-table__body", "数据表");
    return all(body, "tbody > tr").map((row) => {
      const cells = Array.from(row.children);
      check(cells.length === heads.length, "表格列数变化");
      return { row, cells: positions.map((i) => cells[i]) };
    });
  }
  function sourceRows() {
    const rows = table(one(document, ".el-table.instance-table", "实例列表"), ["实例ID/名称", "状态", "规格详情", "操作"]);
    const result = rows.map(({ cells: [info, state, spec, actions] }) => {
      const region = txt(one(info, ".region", "来源地区")).match(/^(.+?)\s*\/\s*([A-Za-z0-9-]+机)$/);
      const lines = txt(info).split(/\n+/).map((x) => x.trim()).filter(Boolean);
      const id = lines[1], gpu = txt(spec).split("\n")[0].match(/^(.+?)\s*\*\s*(\d+)卡$/);
      check(region && id && instancePattern.test(id) && lines.length <= 3 && gpu, "无法核实实例 ID、地区或规格");
      const source = {
        id,
        name: lines[2] === "设置名称" ? "" : lines[2] || "",
        region: region[1],
        machine: region[2],
        status: txt(state).replace(/\s+/g, " "),
        gpu: gpu[1],
        count: Number(gpu[2])
      };
      return { source, actions };
    });
    check(new Set(result.map((x) => x.source.id)).size === rows.length, "实例 ID 重复");
    return result;
  }
  function readList(account2) {
    const sources = sourceRows().map((x) => x.source);
    const total = all(document, ".el-pagination__total");
    const filter = all(document, 'input[placeholder="搜索实例名称/ID"],input[placeholder="筛选标签/子账号"]');
    const complete = total.length === 1 && compact(total[0]) === "共" + sources.length + "条" && filter.length === 2 && filter.every((e) => !e.value);
    return { kind: "list", account: account2, sources, complete };
  }
  function options(name) {
    const wrap = one(document, ".create-wrap .select-server", "选机区");
    const group = unique(all(wrap, ".filter-item").filter((node) => all(node, ".filter-label").some((e) => txt(e) === name)), name);
    return all(group, "label").map((label) => {
      const input = unique([...label.querySelectorAll("input")], name + "输入框");
      return { label, input };
    });
  }
  var selected = (name) => txt(unique(options(name).filter((x) => x.input.checked), name + "选中项").label);
  function gpuOptions() {
    const items = options("GPU型号:").filter((x) => txt(x.label) !== "全部");
    check(items.length > 0 && items.every(({ input, label }) => input.type === "checkbox" && input.value && txt(label).replace(/\s*\(\d+\/\d+\)$/, "") === input.value), "型号与网页选项不符");
    check(new Set(items.map((x) => x.input.value)).size === items.length, "型号重复");
    return items;
  }
  function labeledCard(name) {
    return unique(all(document, ".create-wrap .card").filter((e) => all(e, ":scope > .label").some((l) => txt(l) === name)), name);
  }
  function context(account2, g) {
    check(location.pathname === CLONE, "需要进入克隆选机页面");
    const params = new URL(location.href).searchParams;
    const source = txt(one(labeledCard("源实例:"), ":scope > .value", "源实例"));
    const [sourceId, ...names] = source.split(" / ");
    check(instancePattern.test(sourceId) && params.getAll("id").length === 1 && params.get("id") === sourceId, "页面源实例身份不一致", "身份");
    check(txt(labeledCard("镜像:")).includes("以实例：" + sourceId + "的系统创建新实例"), "未核实系统盘模板", "身份");
    const disk = params.getAll("copy_data_disk");
    check(disk.length === 1 && ["1", ""].includes(disk[0]), "无法核实复制数据盘选项", "配置");
    const copy = disk[0] === "1";
    const billing = txt(one(labeledCard("计费方式:"), "label[role=radio][aria-checked=true]", "计费方式"));
    const region = selected("选择地区:"), count = Number(selected("GPU数量:"));
    check(Number.isSafeInteger(count) && count > 0, "GPU 数量未知");
    const opts = gpuOptions(), models = opts.filter((x) => x.input.checked).map((x) => x.input.value);
    if (g) {
      check(g.account === account2 && sourceId === g.sourceId && region === g.plan.region, "账号、源实例或地区变化", "身份");
      check(copy === g.plan.copy && billing === g.plan.billing, "磁盘或计费选项与方案不同", "配置");
      check(params.getAll("expand_size").length === 1 && params.get("expand_size") === "0", "不支持带扩容的克隆配置", "费用");
      check(Date.now() < g.until, "已超过操作时限", "任务");
    }
    return { kind: "clone", sourceId, name: names.join(" / "), copy, billing, region, count, account: account2, models, choices: opts.map((x) => x.input.value) };
  }
  function price(cell) {
    const prices = all(cell, ".price-slot .price");
    if (prices.length !== 1) return null;
    const lines = txt(prices[0]).split("\n").map((s) => s.trim()).filter(Boolean);
    const struck = all(prices[0], "span").filter((e) => getComputedStyle(e).textDecorationLine.includes("line-through"));
    if (lines.length !== 1 + struck.length || struck.some((s, i) => txt(s) !== lines[i + 1])) return null;
    const match = /^[￥¥](\d+(?:\.\d{1,2})?)\/时$/.exec(lines[0]);
    return match ? money(match[1]) : null;
  }
  function hostRows(c) {
    const root = one(document, ".machine-table", "主机表");
    const columns = ["主机ID", "算力型号/显存", "空闲GPU", "每GPU分配", "CPU型号", "硬盘", "驱动/CUDA", "价格(单卡)"];
    const rows = table(root, columns);
    const mapped = rows.map(({ row, cells: [machine, gpu, stock, alloc, cpuModel, disk, versions, cost] }) => {
      const id = txt(one(machine, ".machineId", "主机编号"));
      const label = one(row, "label[role=radio]", "主机单选框");
      const radio = unique([...label.querySelectorAll("input[type=radio]")], "主机控件");
      const [model, ram, ...rest] = txt(gpu).split(/\n+/).map((x) => x.trim());
      const qty = /^(\d+)\s*\/\s*(\d+)$/.exec(txt(stock));
      check(/^[A-Za-z0-9-]+机$/.test(id) && model && ram && rest.length === 0 && qty && Number(qty[1]) <= Number(qty[2]), "主机编号、型号或库存结构变化");
      const value = (s, re) => {
        const m = re.exec(s);
        return m ? Number(m[1]) : null;
      };
      const host = {
        id,
        gpu: model,
        vram: value(ram, /^(\d+(?:\.\d+)?)GB$/),
        free: Number(qty[1]),
        total: Number(qty[2]),
        enabled: enabled(label) && !radio.disabled,
        selected: radio.checked && label.getAttribute("aria-checked") === "true",
        region: c.region,
        billing: c.billing,
        cpu: value(compact(alloc), /CPU：(\d+)核/),
        memory: value(compact(alloc), /内存：(\d+)GB/),
        cpuModel: txt(cpuModel).slice(0, 100),
        disk: value(compact(disk), /数据盘：(\d+)GB/),
        expand: value(compact(disk), /可扩容：(\d+)GB/),
        driver: compact(versions).match(/驱动：([\d.]+)/)?.[1] || "",
        cuda: compact(versions).match(/CUDA：([\d.]+)/)?.[1] || "",
        cents: price(cost),
        at: Date.now()
      };
      return { host, label };
    });
    check(new Set(mapped.map((x) => x.host.id)).size === mapped.length, "同一主机编号出现多次");
    return mapped;
  }
  function readClone(account2, g) {
    const c = context(account2, g);
    check(c.billing === "按量计费", "当前仅支持按量计费，不会自动切换", "费用");
    const hosts = hostRows(c).map((x) => x.host);
    const picked = hosts.filter((x) => x.selected);
    check(picked.length <= 1, "出现多个已选主机");
    return { ...c, hosts, at: Date.now(), selected: picked[0]?.id ?? "" };
  }
  function summary() {
    const details = one(document, ".desc-right", "实例规格");
    const get = (s) => txt(one(unique(all(details, ".item").filter((e) => all(e, ".ins-label").some((l) => txt(l) === s)), s), ".ins-value", s + "字段"));
    const sum = one(document, ".pay-wrap .sum", "费用摘要");
    const fee = (name, unit) => {
      const box = exact(sum, ".pay-mode", name).parentElement;
      if (txt(one(box, ".unit", "价格单位")) !== unit || !/^元$|^[￥¥]$/.test(txt(one(box, ".rmb", "币种")))) return null;
      return money(txt(one(box, ".num", "价格")));
    };
    const inputs = all(document, ".data-disk input[role=spinbutton]");
    check(inputs.length <= 1, "无法核实扩容设置", "费用");
    return { hour: fee("配置费用：", "/时"), day: fee("日常费用：", "/日"), gpu: get("GPU型号"), cpu: get("CPU"), memory: get("内存"), disk: get("数据盘"), extra: inputs[0]?.value ?? "" };
  }

  // src/content/confirmation.ts
  var normalize = (s) => s.normalize("NFKC").replace(/\s/g, "");
  var ada = normalize("您当前选择的为Ada架构的GPU（40系列、H800等）, 该架构的GPU需使用CUDA11.3及以上版本的CUDA");
  function adaPrompt(box) {
    inspectSafety(box);
    const body = normalize(txt(box));
    if (/[￥¥元]|费用|支付|扣费|充值|余额|续费|计费|价格|折扣|付费|优惠券/.test(body))
      throw new Fault("费用", "出现费用提示，未自动确认，请在官网核价");
    const unknown = "未识别的二次确认，已停止点击，请在官网核对";
    check(all(document, ".el-overlay").length === 1 && box.matches(".el-overlay.is-message-box > .el-message-box[aria-modal=true][aria-label=dialog]") && body === ada + "重新选择继续", unknown);
    const message = one(box, ".el-message-box__content .el-message-box__message", "兼容提示正文");
    check(normalize(txt(message)) === ada && all(box, ".el-message-box__status.el-icon-warning").length === 1, unknown);
    const actions = one(box, ":scope > .el-message-box__btns", "兼容提示操作区");
    const back = exact(actions, ":scope > button[type=button]", "重新选择");
    const confirm = exact(actions, ":scope > button[type=button]", "继续");
    const close = one(box, "button.el-message-box__headerbtn[type=button][aria-label=Close]", "关闭按钮");
    const buttons = all(box, "button,[role=button]");
    check(buttons.length === 3 && buttons.every((e) => [back, confirm, close].includes(e)) && all(box, "input,textarea,select,a,[role=checkbox],[role=link],iframe,form").length === 0 && confirm.matches(".el-button--primary") && enabled(confirm) && enabled(back), unknown);
    return confirm;
  }
  function waitForPrompt(signal2, deadline) {
    return new Promise((resolve, reject) => {
      const observer = new MutationObserver(probe);
      const timer = setTimeout(() => finish(new Fault("任务", "未等到可核实的二次确认，请检查官网")), Math.max(0, deadline - Date.now()));
      const events = ["pointerdown", "keydown", "pagehide", "visibilitychange"];
      function intervene() {
        finish(new Fault("任务", "已切换页面或用户接管，未自动确认"));
      }
      function finish(value) {
        clearTimeout(timer);
        observer.disconnect();
        signal2.removeEventListener("abort", intervene);
        for (const type of events) window.removeEventListener(type, intervene, true);
        if (value instanceof Error) reject(value);
        else resolve(value);
      }
      function probe() {
        try {
          check(
            !signal2.aborted && document.visibilityState === "visible" && location.pathname === CLONE && Date.now() < deadline,
            "页面、任务或确认时限变化",
            "任务"
          );
          const dialogs = visibleDialogs();
          check(dialogs.length <= 1, "出现多个弹窗，未自动确认");
          if (!dialogs.length) {
            try {
              inspectSafety();
            } catch (e) {
              if (!(e instanceof Fault && e.kind === "加载")) throw e;
            }
            return;
          }
          const box = dialogs[0];
          adaPrompt(box);
          finish(box);
        } catch (error) {
          finish(error instanceof Error ? error : new Fault("网页", "未能核实二次确认"));
        }
      }
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["class", "style", "aria-hidden", "hidden", "aria-modal"]
      });
      signal2.addEventListener("abort", intervene, { once: true });
      for (const type of events) window.addEventListener(type, intervene, true);
      probe();
    });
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
        const accountKey = await account();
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
        return el?.closest(".user-info,.filter-item,.instanceID") || [...m.addedNodes].some((n) => n.nodeType === 1 && (n.matches(".select-server,.filter-item,.user-info") || !!n.querySelector(".st-checkbox,.user-info")));
      })) schedule();
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["aria-checked"] });
    schedule();
    return () => {
      ++generation;
      clearTimeout(timer);
      observer.disconnect();
    };
  }
  function readyToScan() {
    const root = location.pathname === CLONE ? ".select-server .filter-item label" : location.pathname === LIST ? ".el-table.instance-table tbody tr" : "";
    return !!root && [...document.querySelectorAll(root)].some(visible);
  }

  // src/content/actions.ts
  function active(signal2) {
    check(!signal2.aborted, "操作已取消", "任务");
  }
  function until(test, signal2, timeout = 9e3, quiet = 100, scope = document.body, label = "页面") {
    active(signal2);
    if (scope === document.body && test()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      let timer, done = false;
      const observer = new MutationObserver(changed);
      const limit = setTimeout(() => finish(new Fault("加载", label + "响应超时，未继续操作")), timeout);
      const cancel = () => finish(new Fault("任务", "操作已取消"));
      function finish(error) {
        if (done) return;
        done = true;
        observer.disconnect();
        clearTimeout(timer);
        clearTimeout(limit);
        signal2.removeEventListener("abort", cancel);
        if (error) reject(error);
        else resolve();
      }
      function changed() {
        clearTimeout(timer);
        timer = setTimeout(() => {
          try {
            active(signal2);
            if (test()) finish();
            else changed();
          } catch (e) {
            finish(e);
          }
        }, quiet);
      }
      if (scope !== document.body) observer.observe(scope, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["aria-checked", "disabled", "aria-busy"] });
      signal2.addEventListener("abort", cancel, { once: true });
      changed();
    });
  }
  function safeClick(node, signal2, dialog = false) {
    active(signal2);
    inspectSafety(dialog);
    check(node.isConnected && visible(node) && enabled(node) && !node.closest("a,form") && !node.matches("button:not([type=button])"), "控件不可用或类型已变");
    node.click();
  }
  async function enter(g, signal2) {
    const find = () => {
      const r = unique(sourceRows().filter((x) => x.source.id === g.sourceId), "源实例");
      check(r.source.status === "已关机" && r.source.region === g.plan.region, "源实例必须已关机且在指定地区", "身份");
      return r;
    };
    const before = readList(g.account);
    const button = exact(find().actions, "button[aria-controls]", "更多");
    const id = button.getAttribute("aria-controls");
    check(id && /^dropdown-menu-[\w-]+$/.test(id), "未找到归属菜单");
    const dropdown = button.closest(".el-dropdown");
    check(dropdown && button.getAttribute("aria-haspopup") === "list" && enabled(button), "更多菜单结构变化");
    active(signal2);
    inspectSafety();
    for (const el of [dropdown, button]) {
      el.dispatchEvent(new MouseEvent("mouseenter", { view: window }));
    }
    button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, view: window }));
    await until(() => !!document.getElementById(id) && visible(document.getElementById(id)), signal2, 5e3, 120, document.body, "更多菜单");
    check(exact(find().actions, "button[aria-controls]", "更多") === button, "源实例行已变化");
    const menu = one(document, "ul.el-dropdown-menu#" + CSS.escape(id), "源实例菜单");
    const item = exact(menu, "li > span", "克隆实例").parentElement;
    check(item.getAttribute("aria-disabled") === "false" && /^克隆实例新?$/.test(compact(item)), "克隆入口不可用");
    safeClick(item, signal2);
    await until(() => all(document, "[role=dialog].copy-dialog").length === 1, signal2, 5e3, 150, document.body, "克隆弹窗");
    function dialog() {
      inspectSafety(true);
      const root = one(document, "[role=dialog].copy-dialog", "克隆弹窗");
      exact(root, ".el-dialog__title", "克隆实例");
      check(txt(root).includes("克隆后源实例不受影响") && Number(compact(root).match(/今天剩余克隆次数：(\d+)次/)?.[1]) > 0, "请核对当日剩余克隆次数", "权限");
      const disk = (s) => {
        const label = exact(root, "label", s);
        const input = unique([...label.querySelectorAll("input[type=checkbox]")], s);
        return { label, input };
      };
      const sys = disk("系统盘"), data = disk("数据盘");
      check(sys.input.checked && sys.input.disabled && !data.input.disabled && all(root, "label").length === 2, "磁盘选项发生变化");
      check(all(root, ".el-dialog__footer button").length === 2 && !!exact(root, ".el-dialog__footer button", "取消"), "按钮结构已变");
      return { root, data };
    }
    let d = dialog();
    if (d.data.input.checked !== g.plan.copy) {
      safeClick(d.data.label, signal2, true);
      await until(() => dialog().data.input.checked === g.plan.copy, signal2);
    }
    check(await account() === g.account, "账号显示发生变化", "身份");
    find();
    d = dialog();
    check(d.data.input.checked === g.plan.copy && Date.now() < g.until, "磁盘选项不符或已超时");
    safeClick(exact(d.root, ".el-dialog__footer button", "继续"), signal2, true);
    return before;
  }
  async function settled(signal2, quiet = 650) {
    const scope = one(document, ".select-server", "选机区");
    await until(() => !all(scope, ".el-loading-mask,[aria-busy=true]").length && all(scope, ".machine-table table.el-table__body").length === 1, signal2, 1e4, quiet, scope);
    inspectSafety();
  }
  function assertCriteria(g) {
    const c = context(g.account, g);
    check(c.count === g.plan.count && sameList(c.models, g.plan.models), "页面筛选条件已变化", "配置");
    return c;
  }
  async function configure(g, signal2) {
    const { plan } = g;
    const c = context(g.account, g);
    check(plan.models.every((x) => c.choices.includes(x)), "该地区页面未提供所填型号，请按网页原文填写", "配置");
    const amount = unique(options("GPU数量:").filter((x) => txt(x.label) === String(plan.count)), "GPU 卡数");
    check(!amount.input.disabled, "卡数不可选", "配置");
    if (!amount.input.checked) {
      safeClick(amount.label, signal2);
      await settled(signal2);
      check(context(g.account, g).count === plan.count, "网页未应用卡数", "配置");
    }
    const changes = [...plan.models.filter((x) => !c.models.includes(x)), ...c.models.filter((x) => !plan.models.includes(x))];
    check(changes.length <= 8, "请先在网页缩小型号范围，单次最多变更 8 项", "配置");
    for (const name of changes) {
      const cur = context(g.account, g);
      if (cur.models.includes(name) === plan.models.includes(name)) continue;
      const o = unique(gpuOptions().filter((x) => x.input.value === name), "GPU 型号");
      check(!o.input.disabled, "该型号已禁用", "配置");
      safeClick(o.label, signal2);
      await settled(signal2, 950);
      check(context(g.account, g).models.includes(name) === plan.models.includes(name), "网页未应用型号", "配置");
    }
    const verified = assertCriteria(g);
    if (plan.extraPage && !hostRows(verified).some((x) => !reasons(x.host, plan, Date.now()).length)) {
      const body = one(document, ".machine-table .el-table__body-wrapper", "主机滚动区域");
      if (body.scrollHeight > body.clientHeight && body.scrollTop + body.clientHeight < body.scrollHeight - 2) {
        active(signal2);
        body.scrollTop = body.scrollHeight;
        await settled(signal2, 1100);
      }
    }
    assertCriteria(g);
  }
  async function selectHost(g, h, signal2) {
    const c = assertCriteria(g);
    const target = unique(hostRows(c).filter((x) => x.host.id === h.id), "候选主机");
    const recheck = (fresh2) => {
      check(h.id === fresh2.id && h.gpu === fresh2.gpu && h.cents === fresh2.cents && !reasons(h, g.plan, Date.now()).length && !reasons(fresh2, g.plan, Date.now()).length, "库存、型号或价格已变化", "库存");
    };
    recheck(target.host);
    if (!target.host.selected) {
      safeClick(target.label, signal2);
      await settled(signal2, 120);
      await until(() => hostRows(c).some((x) => x.host.id === h.id && x.host.selected), signal2, 3e3, 70, document.body, "主机选中");
    }
    check(await account() === g.account, "账号显示发生变化", "身份");
    assertCriteria(g);
    const final = readClone(g.account, g);
    const selected2 = final.hosts.filter((x) => x.id === h.id && x.selected);
    check(selected2.length === 1, "候选主机已不可选", "库存");
    const fresh = selected2[0];
    recheck(fresh);
    verifyQuote(fresh, g.plan, Date.now(), summary());
    const action = exact(document, ".pay-wrap .operation button", "创建并开机");
    check(enabled(action), "网页当前不允许创建，请人工检查", "库存");
    return final;
  }
  async function execute(cmd, signal2) {
    if (cmd.op === "confirmOnce") return confirmOnce(cmd, signal2);
    if (cmd.op === "scanReady") {
      check(readyToScan(), "页面尚未就绪", "加载");
      const key2 = await account();
      active(signal2);
      inspectSafety();
      if (location.pathname === LIST) return readList(key2);
      if (all(document, ".machine-table table.el-table__body").length === 0)
        return { ...context(key2), hosts: [], selected: "", at: Date.now() };
      return readClone(key2);
    }
    await until(() => location.pathname === "/login" || all(document, ".navigator .user-info > div > span").length > 0 || all(document, "input[type=password]").length > 0, signal2, 7e3);
    await until(() => {
      if (location.pathname === "/login" || all(document, "input[type=password]").length) return true;
      if (loading()) return false;
      return location.pathname === LIST ? all(document, ".el-table.instance-table tbody tr").length > 0 : location.pathname !== CLONE || all(document, ".machine-table tbody tr").length > 0;
    }, signal2, 12500, 350, document.body, "表格加载");
    inspectSafety();
    const key = await account();
    active(signal2);
    inspectSafety();
    if (cmd.op === "scan") return location.pathname === LIST ? readList(key) : readClone(key);
    check(key === cmd.account && Date.now() < cmd.until, "账号发生变化或已超时", "身份");
    if (cmd.op === "enter") {
      check(location.pathname === LIST, "实例列表已切换");
      return enter(cmd, signal2);
    }
    context(key, cmd);
    if (cmd.op === "configure") await configure(cmd, signal2);
    if (cmd.op === "select") return selectHost(cmd, cmd.expected, signal2);
    if (cmd.op === "inspect") assertCriteria(cmd);
    active(signal2);
    inspectSafety();
    return readClone(key, cmd);
  }
  var used = /* @__PURE__ */ new WeakSet();
  function revalidate(cmd, key, signal2, modal) {
    check(document.visibilityState === "visible" && cmd.prompt === "ada-11.3" && cmd.taskId, "前台页面或二次确认授权已变化", "任务");
    inspectSafety(modal);
    active(signal2);
    assertCriteria(cmd);
    const page = readClone(key, cmd), p = cmd.plan, h = cmd.expected;
    const fresh = unique(page.hosts.filter((x) => x.selected), "当前选中主机");
    const now = Date.now();
    check(h.selected && !reasons(h, p, now).length && now - h.at <= FRESH && fresh.id === h.id && fresh.gpu === h.gpu && fresh.cents === h.cents && fresh.cpu === h.cpu && fresh.memory === h.memory && fresh.disk === h.disk && fresh.cuda === h.cuda && fresh.driver === h.driver, "已选主机或报价变化", "库存");
    verifyQuote(fresh, p, now, summary());
    return page;
  }
  async function confirmOnce(cmd, signal2) {
    const key = await account();
    check(!used.has(document), "本页已尝试提交，禁止重复操作", "任务");
    revalidate(cmd, key, signal2);
    const button = exact(document, ".pay-wrap .operation button", "创建并开机");
    check(button.matches("button[type=button]") && !button.closest("form,a") && enabled(button) && Date.now() < cmd.until, "提交按钮不可用或已过期");
    const deadline = Math.min(Date.now() + 8e3, cmd.until, cmd.expected.at + FRESH);
    used.add(document);
    safeClick(button, signal2);
    const box = await waitForPrompt(signal2, deadline);
    const current = await account();
    const page = revalidate(cmd, current, signal2, box);
    check(current === key && Date.now() < deadline && button === exact(document, ".pay-wrap .operation button", "创建并开机") && button.matches(".is-loading:disabled"), "创建操作已变化，未自动确认", "任务");
    safeClick(adaPrompt(box), signal2, box);
    return page;
  }

  // src/content/watch.ts
  function observeInventory(baseline, wake, deadline) {
    let stopped = false;
    let timer;
    const observer = new MutationObserver((mutations) => {
      if (mutations.some((change) => {
        const el = change.target.nodeType === 1 ? change.target : change.target.parentElement;
        if (el?.closest(".machine-table,.filter-item,.user-info,[role=alert],[role=dialog],.el-message")) return true;
        if (change.type !== "childList") return false;
        const relevant = ".machine-table,[role=dialog],[role=alert],[role=alertdialog],.el-message,input[type=password]";
        return [...change.addedNodes, ...change.removedNodes].some((node) => {
          if (node.nodeType !== 1) return false;
          const elem = node;
          return elem.matches(relevant) || !!elem.querySelector(relevant);
        });
      })) compare();
    });
    function stop() {
      stopped = true;
      clearTimeout(timer);
      observer.disconnect();
      window.removeEventListener("popstate", compare);
      window.removeEventListener("pageshow", compare);
    }
    function compare() {
      if (stopped) return;
      try {
        if (location.pathname === CLONE) {
          inspectSafety();
          if (inventoryKey(readClone("").hosts) === baseline) return;
        }
      } catch {
      }
      stop();
      wake();
    }
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["aria-disabled", "disabled", "aria-checked", "aria-busy", "hidden"]
    });
    window.addEventListener("popstate", compare);
    window.addEventListener("pageshow", compare);
    compare();
    function arm() {
      if (stopped || !deadline || !Number.isFinite(deadline.due)) return;
      const left = deadline.due - Date.now();
      if (left > 0) {
        timer = setTimeout(arm, left);
        return;
      }
      compare();
      if (!stopped) {
        stop();
        deadline.run();
      }
    }
    arm();
    return stop;
  }

  // src/content/index.ts
  var running;
  var disconnect;
  function signal(op, job, due) {
    if (chrome.runtime?.id) void chrome.runtime.sendMessage({ channel: "watch-stock", op, job, due }).catch(() => {
    });
  }
  chrome.runtime.onMessage.addListener((msg, sender, send) => {
    if (sender.id !== chrome.runtime.id || msg?.channel !== "watch-page") return;
    if (msg.op === "listen" || msg.op === "unlisten" || msg.op === "cancel") {
      disconnect?.();
      disconnect = void 0;
      if (msg.op === "listen") disconnect = observeInventory(
        msg.baseline,
        () => signal("changed", msg.job),
        { due: msg.due, run: () => signal("due", msg.job, msg.due) }
      );
      if (msg.op !== "cancel") {
        send(true);
        return;
      }
    }
    if (msg.op === "cancel") {
      running?.abort();
      send({ ok: false, kind: "任务", message: "已终止" });
      return;
    }
    if (running) {
      send({ ok: false, kind: "加载", message: "网页操作进行中" });
      return;
    }
    running = new AbortController();
    execute(msg, running.signal).then((page) => send({ ok: true, page })).catch((error) => {
      const e = error instanceof Fault ? error : new Fault("网页", "网页结构异常，请检查后重试");
      send({ ok: false, kind: e.kind, message: e.message });
    }).finally(() => {
      running = void 0;
    });
    return true;
  });
  if (location.pathname === CLONE) signal("loaded");
  observeCatalog((item) => {
    if (chrome.runtime?.id) void chrome.runtime.sendMessage({ channel: "watch-stock", op: "catalog", item }).catch(() => {
    });
  });
})();
