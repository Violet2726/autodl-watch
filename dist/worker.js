"use strict";
(() => {
  // src/domain.ts
  var SITE = "https://www.autodl.com";
  var LIST = "/console/instance/list";
  var CLONE = "/cloneInstance";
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
    copy: true,
    minExpand: 0,
    cuda: "",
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
  var listening = (j) => continuous(j) && j.phase === "MONITORING" && j.next > 0 && j.attempted === void 0 && !j.picked;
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
  function presets(input) {
    check(Array.isArray(input) && input.length <= 50, "最多保存 50 个方案", "配置");
    const seen = /* @__PURE__ */ new Set();
    return input.map((x) => {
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

  // src/authorization.ts
  function scope(account2, sourceId, p, wait) {
    validate(p);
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
    check(
      job.mode === "once" && a && a.task === job.id && a.platformAllowed === true && a.acceptPlatformRate === true && a.scope === scope(job.account, job.sourceId, job.plan, job.waitForStock) && job.until === a.issued + job.plan.minutes * 6e4 && now >= job.started && now < job.until && job.source.id === job.sourceId && job.source.region === job.plan.region && job.source.status === "已关机" && (!job.plan.copy || job.source.diskGB !== void 0 && job.source.diskGB > 0) && job.baselineComplete === true && job.baseline.includes(job.sourceId) && job.baseline.every((id2) => instancePattern.test(id2)) && new Set(job.baseline).size === job.baseline.length && Number.isSafeInteger(a.issued) && a.issued <= job.started && job.started - a.issued <= 3e4,
      "本次任务缺少有效付费授权，请停止后重新开始",
      "权限"
    );
  }

  // src/workflow.ts
  function getSource(page2, id2, p) {
    const items = page2.sources.filter((x) => x.id === id2);
    check(items.length === 1, "实例列表未唯一匹配源 ID，请清空搜索并核对分页", "身份");
    const s = items[0];
    check(s.status === "已关机", "源实例未关机，请在官网确认后自行关机", "身份");
    check(s.region === p.region, "仅支持源实例所在地区", "配置");
    return s;
  }
  function failure(job, err, now) {
    const fault = err instanceof Fault ? err : new Fault("网页", "出现未识别异常，已暂停");
    delete job.ended;
    delete job.picked;
    job.lastError = fault.message;
    const temporary = ["网络", "加载", "库存"].includes(fault.kind);
    job.errors = temporary ? job.errors + 1 : 0;
    const retry = temporary && continuous(job) && job.attempted === void 0 && job.errors < job.plan.failures;
    job.next = retry ? now + Math.max(job.plan.interval, Math.min(2400, Math.max(1, job.plan.interval) * 2 ** Math.min(job.errors, 6))) * 1e3 : 0;
    job.phase = fault.kind === "登录" ? "LOGIN_REQUIRED" : retry ? "BACKOFF" : "PAUSED";
    job.reason = fault.message + (temporary && continuous(job) ? " · 连续异常 " + job.errors + "/" + job.plan.failures : "");
    if (retry) job.reason += "，将自动重试";
    else if (!/请|继续|重新|停止后/.test(fault.message))
      job.reason += fault.kind === "配置" ? "。请停止任务并调整条件" : "。请核对官网后继续或停止";
    return fault;
  }
  function reviewEvidence(job, page2) {
    const h = job.picked;
    if (!h || !job.baselineComplete || !page2?.complete || page2.account !== job.account)
      return { target: void 0, canReject: false };
    const before = new Set(job.baseline);
    const added = page2.sources.filter((s) => !before.has(s.id) && s.region === h.region && s.machine === h.id);
    const matches = added.filter((s) => s.gpu === h.gpu && s.count === job.plan.count);
    return {
      target: matches.length === 1 ? matches[0] : void 0,
      canReject: job.phase === "VERIFYING" && !added.length && page2.sources.some(
        (s) => s.id === job.sourceId && s.region === job.source.region && s.machine === job.source.machine && s.gpu === job.source.gpu && s.count === job.source.count
      )
    };
  }
  function verifyPage(page2, j) {
    check(
      page2.kind === "clone" && !page2.loading && page2.account === j.account && page2.sourceId === j.sourceId && page2.region === j.plan.region && page2.copy === j.plan.copy && page2.billing === j.plan.billing,
      "选机页账号、源实例、地区、磁盘或计费方式已变化",
      "身份"
    );
    return page2;
  }
  var Workflow = class {
    constructor(io) {
      this.io = io;
    }
    io;
    alive(j) {
      check(!this.io.cancelled(), "操作已取消", "任务");
      if (j) {
        const now = this.io.now();
        check(now >= j.started && now >= j.last, "系统时间发生回拨，请校准后继续", "任务");
        check(now < j.until, "已达到监控时长", "任务");
      }
    }
    // 通知通道独立于业务回执。即使音频、通知或附属日志失败，任务也不应重新执行。
    notify(title, message) {
      return this.io.notify(title, message).catch(() => {
      });
    }
    async phase(j, p, s) {
      this.alive();
      if (p === "STOPPED") {
        j.next = 0;
        delete j.picked;
      }
      j.phase = p;
      j.reason = s;
      await this.io.save(j);
      this.alive();
    }
    async inventory(j, cmd) {
      const sent = this.io.now();
      const page2 = verifyPage(await this.io.ask(j.tab, cmd), j);
      const configured = page2.count === j.plan.count && sameList(page2.models, j.plan.models) && page2.hosts.every((h) => j.plan.models.includes(h.gpu));
      check(cmd.op === "reloadCheck" || configured, "选机页筛选条件变化", "配置");
      this.alive(j);
      const received = this.io.now();
      const { documentAt, documentKey } = page2;
      check(
        documentKey && documentAt && documentAt <= received + 1e3 && (!("documentKey" in cmd) || cmd.documentKey === documentKey),
        "选机文档已更换或时间异常，请重新读取",
        "身份"
      );
      const expired = received - documentAt > FRESH;
      check(received >= sent, "系统时间发生回拨，请校准后继续", "任务");
      check(received - sent <= FRESH, "读取主机耗时超过 25 秒，未使用本轮数据", "加载");
      check(
        Number.isSafeInteger(page2.at) && page2.at <= received + 1e3,
        "网页与后台时间不一致，请刷新选机页后继续",
        "任务"
      );
      check(received - page2.at <= FRESH, "主机快照已超过 25 秒，未使用本轮数据", "加载");
      for (const h of page2.hosts) {
        const age = received - h.at;
        check(Number.isSafeInteger(h.at) && age >= -1e3, "网页与后台时间不一致，请刷新选机页后继续", "任务");
        check(expired || age <= FRESH, "主机数据已超过 25 秒，未使用本轮数据", "加载");
        h.at = Math.min(documentAt, age < 0 ? sent : h.at);
      }
      return { hosts: page2.hosts, received, configured, documentKey, expired };
    }
    checkSource(j, list) {
      check(list.kind === "list" && list.account === j.account, "请核对原列表及登录账号", "身份");
      const source2 = getSource(list, j.sourceId, j.plan);
      check(
        source2.machine === j.source.machine && source2.gpu === j.source.gpu && source2.count === j.source.count,
        "源实例规格发生变化",
        "身份"
      );
      if (j.mode === "once") {
        check(list.complete, "原实例列表不完整，请清空筛选并在一页显示全部实例", "身份");
        const before = new Set(j.baseline);
        check(
          !list.sources.some(
            (s) => !before.has(s.id) && s.region === j.plan.region && j.plan.models.includes(s.gpu) && s.count === j.plan.count
          ),
          "已有新增实例符合本次目标，请先到官网核实，避免重复创建",
          "身份"
        );
      }
    }
    async verifyList(j, beforePayment = false) {
      const scan = async (capacity = false) => {
        const page2 = await this.io.ask(j.listTab, {
          op: "scan",
          diskFor: capacity && j.plan.copy ? j.sourceId : void 0
        });
        this.alive(j);
        this.checkSource(j, page2);
        return page2;
      };
      let list = await scan(beforePayment);
      if (beforePayment) {
        if (list.documentAt && this.io.now() - list.documentAt > FRESH) {
          const previous = list.documentKey;
          await this.io.reload(j.listTab, true);
          this.alive(j);
          list = await scan(true);
          check(list.documentKey && list.documentKey !== previous, "原实例列表未完成刷新，请核对后继续", "身份");
        }
        const now = this.io.now();
        check(
          list.documentAt && list.documentAt <= now + 1e3 && now - list.documentAt <= FRESH,
          "无法核实来源页面时间，请刷新原列表后继续",
          "身份"
        );
        if (j.plan.copy) {
          const source2 = getSource(list, j.sourceId, j.plan);
          check(
            source2.diskGB && source2.diskGB === j.source.diskGB && j.picked?.disk && j.picked.disk >= source2.diskGB,
            "源盘容量变化或目标免费容量不足，请核实后重开任务",
            "配置"
          );
        }
        j.baseline = list.sources.map((s) => s.id);
      }
      j.sourceCheckedAt = this.io.now();
    }
    async submitOnce(j, documentKey) {
      const io = this.io, h = j.picked;
      check(j.phase === "VALIDATING" && h?.selected && j.attempted === void 0, "没有可提交的单次任务", "任务");
      await this.verifyList(j, true);
      check(await io.activeClone(j.tab), "请先定位至当前选机页", "网页");
      this.alive(j);
      const now = io.now();
      assertAuthorized(j, now);
      check(
        hourly(h, j.plan.count) !== null && !reasons(h, j.plan, now, j.source.diskGB).length,
        "报价过期或主机不符，请重新核价",
        "费用"
      );
      j.attempted = now;
      j.phase = "CONFIRMING";
      j.reason = "已锁定本次提交，正在核对官网确认流程";
      try {
        await io.save(j);
      } catch (e) {
        const prior = await io.readJob().catch(() => void 0);
        if (prior?.id === j.id && prior.phase === "VALIDATING" && prior.attempted === void 0) {
          delete j.attempted;
          throw new Fault("任务", "未能保存提交保护，未发送创建。请检查本地存储后继续");
        }
        throw e;
      }
      const saved = await io.readJob();
      check(
        saved?.id === j.id && saved.phase === "CONFIRMING" && saved.attempted === now && saved.tab === j.tab && saved.listTab === j.listTab && saved.source.diskGB === j.source.diskGB && saved.started === j.started && saved.until === j.until && saved.authorization?.scope === j.authorization?.scope && sameList(saved.baseline, j.baseline) && saved.picked?.selected && saved.picked.at === h.at && sameOffer(saved.picked, h),
        "无法核实本次提交记录",
        "任务"
      );
      if (io.cancelled() || io.now() >= j.until || reasons(h, j.plan, io.now(), j.source.diskGB).length) {
        delete j.attempted;
        delete j.picked;
        j.phase = io.now() >= j.until ? "STOPPED" : "PAUSED";
        j.reason = io.cancelled() ? "已在发送创建前取消，未下单" : "时限或报价已失效，未发送创建，请重新核对";
        await io.save(j, "警告");
        return;
      }
      this.alive(j);
      assertAuthorized(saved, io.now());
      const submitted = verifyPage(
        await io.ask(j.tab, {
          op: "confirmOnce",
          documentKey,
          prompt: CREATE_PROMPT,
          taskId: j.id,
          account: j.account,
          sourceId: j.sourceId,
          expected: h,
          plan: j.plan,
          until: j.until
        }),
        j
      );
      const receipt = submitted.hosts.find((x) => x.selected);
      check(
        submitted.documentKey === documentKey && submitted.count === j.plan.count && sameList(submitted.models, j.plan.models) && receipt && sameMachine(h, receipt) && hourly(receipt, j.plan.count) !== null,
        "创建回执不符，结果未确认",
        "任务"
      );
      j.phase = "VERIFYING";
      j.hosts = submitted.hosts;
      j.picked = { ...receipt, at: h.at };
      j.reason = "已点击创建和继续，尚未确认平台受理。请核对官网订单和新实例";
      await io.save(j);
      await this.notify("请核对新实例", h.id + " · " + h.gpu + " × " + j.plan.count + "，请查看官网受理结果和新 ID");
    }
    async start(input, bound, listTabs = []) {
      check(input.mode === "simulate" || input.mode === "watch" || input.mode === "once", "运行模式无效", "权限");
      check(input.mode !== "watch" || input.permission === true, "请先确认平台允许持续监测及所选频率", "权限");
      const plan = structuredClone(validate(input.plan));
      const at = this.io.now();
      check(typeof input.permission === "boolean", "请核对监控许可", "权限");
      const wait = input.permission;
      if (input.mode === "once")
        checkGrant(input.authorization, scope(bound.page.account, input.sourceId, plan, wait), at);
      this.alive();
      const scan = { op: "scan", diskFor: plan.copy ? input.sourceId : void 0 };
      const live = await this.io.ask(bound.tab, bound.page.kind === "list" ? scan : { op: "scan" });
      check(live.documentKey === bound.page.documentKey, "网页已经刷新，请等待读取新页面后再开始", "身份");
      check(live.account === bound.page.account && live.kind === bound.page.kind, "页面已切换，请重新读取", "身份");
      if (live.kind === "clone") {
        check(
          bound.page.kind === "clone" && bound.page.sourceId === live.sourceId && bound.page.copy === live.copy && bound.page.region === live.region && live.sourceId === input.sourceId && live.copy === plan.copy && live.region === plan.region && live.billing === plan.billing,
          "克隆页源、地区、数据盘或计费与方案不符",
          "配置"
        );
      }
      this.alive();
      let srcTab = bound.tab, list = live;
      if (live.kind === "clone") {
        if (!listTabs.length) listTabs = [await this.io.openList()];
        for (const id2 of listTabs) {
          this.alive();
          srcTab = id2;
          list = await this.io.ask(id2, scan);
          check(list.kind === "list" && list.account === live.account, "请核对实例列表和选机页的登录账号", "身份");
          if (list.complete || input.mode !== "once" && list.sources.some((x) => x.id === input.sourceId)) break;
        }
      }
      check(list.kind === "list" && list.account === live.account, "未找到同账号的实例列表", "身份");
      const source2 = getSource(list, input.sourceId, plan);
      check(!plan.copy || source2.diskGB, "未取得源数据盘容量，请回到原实例列表查看详情后重试", "配置");
      if (bound.page.kind === "list") {
        const prior = getSource(bound.page, input.sourceId, plan);
        check(
          prior.gpu === source2.gpu && prior.count === source2.count && prior.machine === source2.machine,
          "来源规格与授权时不符，请重新读取",
          "身份"
        );
      }
      if (input.mode === "once")
        check(list.complete, "单次抢卡要求无筛选且全部实例在同一页，请调整列表后重读", "身份");
      this.alive();
      const job = {
        id: crypto.randomUUID(),
        account: live.account,
        sourceId: source2.id,
        source: source2,
        plan,
        mode: input.mode,
        phase: "PRECHECK",
        listTab: srcTab,
        tab: live.kind === "clone" ? bound.tab : -1,
        started: at,
        until: at + plan.minutes * 6e4,
        next: 0,
        last: 0,
        sourceCheckedAt: this.io.now(),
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
        check(input.authorization, "缺少本次授权", "权限");
        const { scope: scope2, issued, acceptPlatformRate, platformAllowed } = input.authorization;
        job.authorization = { scope: scope2, issued, acceptPlatformRate, platformAllowed, task: job.id };
        job.until = job.authorization.issued + plan.minutes * 6e4;
        assertAuthorized(job, this.io.now());
      }
      await this.phase(job, "PRECHECK", "源实例已关机，已记录现有实例");
      await this.cycle(job, "start", live.kind === "clone" ? live : void 0);
    }
    // 普通变更只读 DOM。到期先看有没有新候选，只有确实需要时才进行一次导航。
    async readRound(j, g, why, refreshAt, initial) {
      const io = this.io;
      const routine = why === "alarm" && listening(j);
      const checking = why === "resume" || why === "alarm";
      j.next = 0;
      delete j.picked;
      if (checking) {
        check(j.tab >= 0 && j.tab !== j.listTab, "导航未完成，请停止后重新开始");
        if (!routine) await this.phase(j, "PRECHECK", "重新核对账号与源实例");
      }
      const age = io.now() - (j.sourceCheckedAt ?? 0);
      const required = why === "page" || checking && !routine || !j.sourceCheckedAt || age < 0;
      if (why !== "start" && (required || age >= 3e4)) {
        if (!required && j.baselineComplete && await io.listSleeping(j.listTab)) j.sourceCheckedAt = io.now();
        else await this.verifyList(j);
      }
      if (why === "change") {
        const page3 = await this.inventory(j, { ...g, op: "inspect" });
        if (page3.expired || page3.received - j.last > FRESH) return;
        return page3;
      }
      let replaced;
      if (j.tab < 0) {
        await this.phase(j, "NAVIGATING", "在独立标签页进入克隆设置");
        j.tab = await io.openList(true);
        this.alive(j);
        await io.save(j);
        this.alive(j);
        await io.ask(j.tab, { ...g, op: "enter" });
        await io.waitTab(j.tab, "clone");
      } else if (initial?.documentAt && io.now() - initial.documentAt > FRESH) {
        replaced = initial.documentKey;
      } else if (checking) {
        const live = await this.inventory(j, { ...g, op: "reloadCheck" });
        check(!routine || live.configured, "网页筛选条件已变化，请恢复原条件后继续", "配置");
        const stale = live.expired || j.last > 0 && live.received - j.last > FRESH;
        if (routine && !stale && live.hosts.some((h) => !reasons(h, j.plan, live.received, j.source.diskGB).length))
          return live;
        if (continuous(j) ? io.now() >= refreshAt : live.expired) replaced = live.documentKey;
        else if (continuous(j) && stale) return;
      }
      this.alive(j);
      if (replaced) {
        await io.reload(j.tab);
        this.alive(j);
      }
      if (why !== "page" && !routine) await this.phase(j, "MONITORING", "同步网页型号和卡数，读取主机");
      const page2 = await this.inventory(j, { ...g, op: "configure", diskGB: j.source.diskGB });
      check(page2.documentKey !== replaced, "页面刷新尚未产生新文档，未采用原表", "加载");
      check(!page2.expired, "选机文档已过期，请继续任务以重新读取", "加载");
      return page2;
    }
    async cycle(j, why, initial) {
      const io = this.io, now = io.now();
      if (j.attempted !== void 0 || (why === "change" || why === "page") && !listening(j)) return;
      if (why === "resume") check(resumable(j), "当前任务不能继续", "任务");
      else if (!busy(j)) return;
      if (now >= j.until) return this.phase(j, "STOPPED", "已达到最大监控时长");
      if (why === "alarm" && j.next > now && now >= j.last && now >= j.started) return;
      const refreshAt = j.next || (continuous(j) && j.last ? j.last + j.plan.interval * 1e3 : 0);
      if (why === "change" && now >= refreshAt) why = "alarm";
      try {
        this.alive(j);
        if (j.mode === "once") assertAuthorized(j, now);
        const g = { account: j.account, sourceId: j.sourceId, plan: j.plan, until: j.until };
        const page2 = await this.readRound(j, g, why, refreshAt, initial);
        this.alive(j);
        if (!page2) {
          j.next = refreshAt;
          return await this.phase(j, "MONITORING", "库存已过期，等待原定时间刷新");
        }
        j.checks++;
        j.last = page2.received;
        j.hosts = page2.hosts;
        const first = page2.hosts.find((h2) => !reasons(h2, j.plan, j.last, j.source.diskGB).length);
        if (!first) {
          j.errors = 0;
          if (!continuous(j)) {
            const result = j.hosts.length ? "未找到匹配主机" : "主机表为空，暂未读到主机行";
            const hint = j.mode === "simulate" ? "模拟只查一轮。要持续等卡，请选「监控提醒」或「单次抢卡」。" : "本次只查一轮。需要继续等待，请选「持续等卡」。";
            return await this.phase(j, "READY", result + "，未提交。" + hint);
          }
          j.next = why === "change" || why === "resume" && refreshAt > j.last ? refreshAt : j.last + j.plan.interval * 1e3;
          const reason = !j.hosts.length ? "主机表为空" : j.hosts.some((h2) => h2.free >= j.plan.count) ? "有空闲卡，当前配置未匹配，可在「主机」查看原因" : "已读 " + j.hosts.length + " 台，暂无足够的空闲卡";
          return await this.phase(j, "MONITORING", reason + "。继续等卡");
        }
        await this.phase(j, "VALIDATING", "匹配到 " + first.id + "，正在核对来源、主机和费用");
        await this.verifyList(j);
        this.alive(j);
        const final = await this.inventory(j, {
          ...g,
          op: "select",
          documentKey: page2.documentKey,
          expected: first,
          taskId: j.mode === "once" ? j.id : void 0
        });
        const h = final.hosts.find(
          (h2) => h2.selected && sameMachine(first, h2) && !reasons(h2, j.plan, io.now(), j.source.diskGB).length
        );
        check(
          h && !final.expired && !reasons(first, j.plan, io.now(), j.source.diskGB).length,
          "复核时库存、报价或配置已变化",
          "库存"
        );
        check(hourly(h, j.plan.count) !== null, "未核实单卡价及整机报价，请在官网核对", "费用");
        j.hosts = final.hosts;
        j.picked = { ...h, at: first.at };
        j.errors = 0;
        j.next = 0;
        if (j.mode === "once") {
          await this.submitOnce(j, page2.documentKey);
          return;
        }
        await this.phase(
          j,
          "READY",
          j.mode === "watch" ? "已备好表单并停止刷新，请人工核价" : "模拟通过，表单已核对，未提交"
        );
        if (continuous(j))
          await this.notify(
            "发现符合条件的主机",
            h.id + " · " + h.gpu + " × " + j.plan.count + " · " + formatMoney(hourly(h, j.plan.count)) + "/时，最终由你核价创建"
          );
      } catch (error) {
        if (j.attempted !== void 0) {
          j.phase = "VERIFYING";
          j.next = 0;
          j.lastError = error instanceof Fault ? error.message : "未取得明确回执";
          j.reason = j.lastError + "。已锁定，请核对官网，勿重复下单";
          await io.save(j, "警告", error instanceof Fault ? error.kind : "任务");
          await this.notify("请核实创建结果", j.reason);
          return;
        }
        if (io.cancelled()) return;
        if (io.now() >= j.until) return this.phase(j, "STOPPED", "已达到最大监控时长");
        const e = failure(j, error, io.now());
        if (continuous(j) && refreshAt > io.now()) j.next = Math.max(j.next, refreshAt);
        if (j.tab < 0) {
          j.phase = "PAUSED";
          j.next = 0;
          j.reason = e.message + "。导航未完成，请停止后重新开始";
        } else if (!j.checks && j.phase !== "LOGIN_REQUIRED" && e.message.includes("更多菜单")) {
          j.phase = "PAUSED";
          j.next = 0;
          j.reason = "更多菜单未打开。请在新标签页手动进入同一源实例的克隆选机页，再点继续任务";
        }
        await io.save(j, "错误", e.kind);
        if (j.phase !== "BACKOFF") await this.notify("选机任务暂停", j.reason);
      }
    }
  };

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
    return object(v) && id(v.id) && text(v.name, 256) && nonempty(v.status) && machine(v.machine) && (v.diskGB === void 0 || int(v.diskGB, 1)) && validModel(v.gpu) && int(v.count, 1, 64) && nonempty(v.region, 32);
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
    if (!object(v) || !int(v.started, 1) || !int(v.until, v.started + 1) || !Array.isArray(v.baseline)) return false;
    const a = v.authorization, result = v.result;
    const fields = {
      id: nonempty(v.id),
      phase: text(v.phase) && Object.hasOwn(phases, v.phase),
      mode: v.mode === "simulate" || v.mode === "watch" || v.mode === "once",
      source: source(v.source) && v.source.id === v.sourceId,
      sourceId: id(v.sourceId),
      account: account(v.account),
      plan: !!validate(v.plan),
      tab: int(v.tab, -1),
      listTab: int(v.listTab, -1),
      started: int(v.started, 1),
      until: int(v.until, v.started + 1),
      ended: v.ended === void 0 || int(v.ended, 1),
      next: int(v.next),
      last: int(v.last),
      sourceCheckedAt: v.sourceCheckedAt === void 0 || int(v.sourceCheckedAt, 1),
      checks: int(v.checks),
      errors: int(v.errors, 0, 100),
      lastError: text(v.lastError, 256),
      reason: nonempty(v.reason, 512),
      waitForStock: typeof v.waitForStock === "boolean",
      baseline: v.baseline.length <= 2e3 && v.baseline.includes(v.sourceId) && v.baseline.every(id) && new Set(v.baseline).size === v.baseline.length,
      baselineComplete: typeof v.baselineComplete === "boolean",
      hosts: rows(v.hosts, host),
      picked: v.picked === void 0 || host(v.picked),
      attempted: v.attempted === void 0 || int(v.attempted, v.started, v.until - 1),
      result: result === void 0 || object(result) && nonempty(result.status) && (result.id === void 0 || id(result.id) && !v.baseline.includes(result.id)),
      authorization: a === void 0 || object(a) && nonempty(a.scope, 2048) && a.task === v.id && int(a.issued, 1, v.started) && a.platformAllowed === true && a.acceptPlatformRate === true
    };
    if (!Object.values(fields).every(Boolean)) return false;
    for (const key of Object.keys(v)) if (!Object.hasOwn(fields, key)) delete v[key];
    return true;
  }
  function storedJob(j) {
    if (!jobFields(j)) return false;
    const { phase, source: source2, plan, picked, attempted, mode, authorization } = j;
    const paid = mode === "once";
    const recorded = phase === "RECORDED";
    const transaction = phase === "CONFIRMING" || phase === "VERIFYING" || phase === "REJECTED" || paid && recorded;
    if (source2.region !== plan.region || source2.status !== "已关机" || j.tab >= 0 && j.tab === j.listTab || j.checks === 0 !== (j.last === 0) || j.last && j.last < j.started || !j.last && j.hosts.length || j.next && (!continuous(j) || !["MONITORING", "BACKOFF", "PAUSED", "LOGIN_REQUIRED"].includes(phase)) || phase === "BACKOFF" && (!j.next || !j.errors) || j.ended === void 0 !== locked(j) || transaction !== (attempted !== void 0) || transaction && (!paid || !picked) || recorded !== !!j.result || recorded && (!picked || mode === "simulate" || !paid && !j.result?.id) || !paid && (authorization || j.waitForStock) || paid && (!j.baselineComplete || !authorization || j.until !== authorization.issued + plan.minutes * 6e4 || j.started - authorization.issued > 3e4) || j.hosts.filter((x) => x.selected).length > 1 || !j.hosts.every((h) => h.billing === plan.billing && h.region === plan.region && plan.models.includes(h.gpu)))
      return false;
    if (picked) {
      const row = j.hosts.find((h) => h.selected);
      if (!transaction && !recorded && !(phase === "READY" && !paid) || !picked.selected || !row || !sameOffer(row, picked) || row.free !== picked.free || row.enabled !== picked.enabled || !j.checks)
        return false;
      if (hourly(picked, plan.count) === null || reasons(picked, plan, attempted ?? picked.at, source2.diskGB).length)
        return false;
    }
    return !attempted || attempted >= j.last;
  }
  function validState(s) {
    if (!object(s) || !int(s.revision) || !Array.isArray(s.logs) || s.logs.length > 300 || !s.logs.every(
      (e) => object(e) && int(e.time, 1) && nonempty(e.message, 220) && issues.some((k) => k === e.kind) && ["信息", "警告", "错误"].some((l) => l === e.level)
    ) || s.catalogs !== void 0 && (!Array.isArray(s.catalogs) || s.catalogs.length > 12 || !s.catalogs.every(catalog) || new Set(s.catalogs.map((c) => c.region)).size !== s.catalogs.length || new Set(s.catalogs.map((c) => c.account)).size > 1))
      return false;
    presets(s.presets);
    if (s.settings !== void 0) {
      if (!object(s.settings) || Object.keys(s.settings).length !== 3) return false;
      runSettings(s.settings);
    }
    return (s.job === void 0 || storedJob(s.job)) && (s.pendingOrder === void 0 || storedJob(s.pendingOrder) && s.pendingOrder.phase === "VERIFYING" && s.job && s.job.mode !== "once" && s.pendingOrder.id !== s.job.id) && (s.bind === void 0 || object(s.bind) && int(s.bind.at, 1) && int(s.bind.tab) && page(s.bind.page) && (s.bind.reviewFor === void 0 || nonempty(s.bind.reviewFor)));
  }
  function savedState(s) {
    try {
      if (validState(s)) return;
    } catch {
    }
    check(false, "本地任务记录不完整，请先核对官网订单，禁止清除记录", "任务");
  }
  function reply(v) {
    return object(v) && (v.ok === true ? page(v.page) && nonempty(v.page.documentKey, 64) && int(v.page.documentAt, 1) : v.ok === false && issues.some((x) => x === v.kind) && nonempty(v.message, 256));
  }
  function startRequest(v) {
    check(
      object(v) && int(v.tab) && nonempty(v.documentKey, 64) && id(v.sourceId) && typeof v.permission === "boolean" && (v.mode === "once" || v.mode === "watch" || v.mode === "simulate"),
      "启动参数不完整",
      "配置"
    );
    validate(v.plan);
    const a = v.authorization;
    if (v.mode === "once") {
      check(
        object(a) && a.platformAllowed === true && a.acceptPlatformRate === true && int(a.issued, 1) && nonempty(a.scope, 2048),
        "请确认本次付费授权",
        "权限"
      );
    } else check(a === void 0, "非付费任务不能携带创建授权", "权限");
  }

  // src/background/browser.ts
  async function limit(work, ms, error) {
    let t;
    try {
      return await Promise.race([
        work,
        new Promise((_, reject) => {
          t = setTimeout(() => reject(new Fault("加载", error)), ms);
        })
      ]);
    } finally {
      clearTimeout(t);
    }
  }
  var interruptReload;
  function cancel(id2) {
    interruptReload?.();
    if (id2 >= 0)
      void chrome.tabs.sendMessage(id2, { channel: "watch-page", op: "cancel" }, { frameId: 0 }).catch(() => {
      });
  }
  async function tabInfo(id2, allowSleeping = false) {
    const tab = await chrome.tabs.get(id2).catch(() => void 0);
    check(tab, "受控标签页已关闭，请停止任务后重新读取", "网页");
    check(tab.url?.startsWith(SITE + "/"), "请切换到 www.autodl.com 的实例列表或克隆页面");
    const path = new URL(tab.url).pathname;
    check(path !== "/login", "请在官网重新登录", "登录");
    check(allowSleeping || !tab.discarded && !tab.frozen, "受控标签页已休眠，请激活后继续", "网页");
    return { path, tab };
  }
  function sleepingList(tab) {
    return !tab.active && !tab.pendingUrl && (tab.discarded ? tab.status === "unloaded" : !!tab.frozen && tab.status === "complete");
  }
  async function foreground(tab) {
    if (!tab.active || tab.pendingUrl || tab.status !== "complete") return false;
    const window = await chrome.windows.get(tab.windowId);
    return window.focused && window.state !== "minimized";
  }
  async function ask(tab, command, documentId, cancelled, sourceList = false) {
    const { path, tab: info } = await tabInfo(tab, sourceList);
    if (command.op === "reloadCheck" && path === LIST)
      throw new Fault("网页", "此标签仍在实例列表。请在此页从同一来源进入克隆页，核对复制选项后继续");
    if (sourceList && (info.frozen || info.discarded)) {
      check(command.op === "scan" && path === LIST, "原实例列表已切换，请核对页面后继续");
      await reload(tab, void 0, cancelled, LIST);
    }
    if (command.op === "confirmOnce") {
      check(path === CLONE && await foreground(info), "选机页已切换，未发送创建，请核对官网", "任务");
    }
    check(!cancelled?.(), "操作已取消", "任务");
    check(path === LIST || path === CLONE, "请打开容器实例列表或克隆选机页");
    const scanning = command.op === "scan" || command.op === "scanReady";
    let replaced = false;
    function changed(id2, update) {
      if (id2 === tab && (update.status === "loading" || update.url)) replaced = true;
    }
    const bound = scanning || command.op === "select" || command.op === "confirmOnce";
    if (bound) chrome.tabs.onUpdated.addListener(changed);
    let result;
    try {
      result = await limit(
        chrome.tabs.sendMessage(
          tab,
          { ...command, channel: "watch-page" },
          documentId ? { documentId } : { frameId: 0 }
        ),
        26e3,
        "等待页面超时"
      );
    } catch (e) {
      cancel(tab);
      if (e instanceof Fault) throw e;
      throw new Fault("加载", "网页脚本未连接，请刷新 AutoDL 标签页后重试");
    } finally {
      if (bound) chrome.tabs.onUpdated.removeListener(changed);
    }
    check(!replaced, "页面发生切换或刷新，请等待读取新页面", "加载");
    check(reply(result), "网页回复格式异常，请刷新 AutoDL 页面");
    if (!result.ok) throw new Fault(result.kind, result.message);
    return result.page;
  }
  async function waitTab(tab, kind, cancelled) {
    const start = Date.now();
    let wake;
    function updated(id2, change) {
      if (id2 === tab && (change.url || change.status === "complete")) wake?.();
    }
    chrome.tabs.onUpdated.addListener(updated);
    try {
      for (; ; ) {
        check(!cancelled?.(), "已取消", "任务");
        const t = await chrome.tabs.get(tab).catch(() => void 0);
        check(t, "受控标签页已关闭");
        if (t.url?.startsWith(SITE + "/")) {
          const path = new URL(t.url).pathname;
          check(path !== "/login", "请在官网重新登录", "登录");
          if (t.status === "complete" && path === (kind === "list" ? LIST : CLONE)) return;
        }
        check(Date.now() - start < 15e3, "导航未完成，请核对页面", "加载");
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 250);
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        wake = void 0;
      }
    } finally {
      chrome.tabs.onUpdated.removeListener(updated);
    }
  }
  async function openList(active = false, cancelled) {
    check(!cancelled?.(), "已取消", "任务");
    const tab = await chrome.tabs.create({ url: SITE + LIST, active });
    check(tab.id !== void 0, "无法打开新的实例列表");
    await waitTab(tab.id, "list", cancelled);
    return tab.id;
  }
  var waiting;
  function acceptDocument(sender) {
    return waiting?.(sender) === true;
  }
  async function reload(id2, previousDocument, cancelled, expected = CLONE, refreshList = false) {
    const { path, tab } = await tabInfo(id2, expected === LIST);
    check(path === expected, "待刷新标签已切换，请先核对网页");
    check(!tab.pendingUrl, "受控页面正在跳转，请核对网页");
    if (expected === LIST)
      check(
        sleepingList(tab) || refreshList && !tab.active && tab.status === "complete",
        "原实例列表状态已变化，请激活列表后继续"
      );
    check(!cancelled?.(), "已取消", "任务");
    let finish;
    const loaded = new Promise((resolve) => {
      finish = resolve;
    });
    let started = false;
    function updated(tabId, change) {
      if (tabId !== id2) return;
      if (change.status === "loading") started = true;
      if (started && change.status === "complete") finish();
    }
    waiting = (sender) => {
      if (!started || !previousDocument || !sender.documentId || sender.documentId === previousDocument || sender.documentLifecycle !== "active" || sender.tab?.id !== id2 || sender.frameId !== 0 || sender.id !== chrome.runtime.id || !sender.url || sender.url !== tab.url)
        return false;
      finish(sender.documentId);
      return true;
    };
    chrome.tabs.onUpdated.addListener(updated);
    interruptReload = () => finish();
    try {
      await chrome.tabs.reload(id2);
      const documentId = await limit(loaded, 15e3, "等待网页刷新超时");
      check(!cancelled?.(), "操作已取消", "任务");
      check((await tabInfo(id2)).path === expected, "刷新后页面发生变化，请重新核对");
      return documentId;
    } finally {
      interruptReload = void 0;
      waiting = void 0;
      chrome.tabs.onUpdated.removeListener(updated);
    }
  }

  // src/background/notify.ts
  async function notify(title, message) {
    const results = await limit(
      Promise.allSettled([
        chrome.notifications.create({ type: "basic", iconUrl: "icon128.png", title, message, priority: 2 }),
        (async () => {
          if (!await chrome.offscreen.hasDocument()) {
            await chrome.offscreen.createDocument({
              url: "audio.html",
              reasons: [chrome.offscreen.Reason.AUDIO_PLAYBACK],
              justification: "仅在任务提醒或用户测试时播放本地提示音"
            });
          }
          const played = await chrome.runtime.sendMessage({ channel: "watch-sound" });
          if (!played) throw new Error();
        })()
      ]),
      4500,
      "通知超时，请检查 Edge 和系统通知"
    );
    const failed = results.map((v, i) => v.status === "rejected" ? ["桌面通知", "提示音"][i] : "").filter(Boolean);
    check(!failed.length, failed.join("、") + "未能送达，请检查 Edge 和系统通知", "任务");
  }

  // src/catalog.ts
  function pagePath(url) {
    if (!url?.startsWith(SITE + "/")) return;
    const path = new URL(url).pathname;
    if (path === CLONE || path === LIST) return path;
  }
  var lifetime = 24 * 36e5;
  function addCatalog(old, entry, now) {
    const { account: account2, region, choices } = entry;
    if (!account2 || !region || !Array.isArray(choices) || !choices.length || choices.length > 150 || !choices.every(validModel))
      return old;
    const previous = old.find((x) => x.account === account2 && x.region === region);
    if (previous && now >= previous.at && now - previous.at < 6e4 && JSON.stringify(choices) === JSON.stringify(previous.choices))
      return old;
    return [
      { account: account2, region, choices: [...new Set(choices)], at: now },
      ...old.filter((x) => x.account === account2 && x.region !== region && now - x.at < lifetime)
    ].slice(0, 12);
  }

  // src/background/index.ts
  var WAKE = "watch-next";
  var WATCHDOG = "watch-guard";
  var wakeTimer;
  var listenerKey = "";
  var badgeText;
  var epoch = 0;
  var current = -1;
  var working;
  var stopping = /* @__PURE__ */ new Set();
  var chain = Promise.resolve();
  var initialized = false;
  var lastRevision = 0;
  var pauseOnRecovery = false;
  function queue(run2) {
    const task = chain.then(async () => {
      if (!initialized) {
        await initialize();
        initialized = true;
      }
      return run2();
    }).finally(() => {
      working = void 0;
      current = -1;
    });
    chain = task.then(
      () => {
      },
      () => {
      }
    );
    return task;
  }
  async function suspendRecovery() {
    pauseOnRecovery = true;
    initialized = false;
    await chrome.storage.session.set({ active: false }).catch(() => {
    });
  }
  async function load() {
    try {
      const { state } = await chrome.storage.local.get("state");
      if (state === void 0 && !lastRevision) return { presets: [], logs: [], revision: 0 };
      savedState(state);
      check(state.revision >= lastRevision, "本地记录回退，请先核对官网订单，勿重复启动", "任务");
      lastRevision = state.revision;
      return state;
    } catch (error) {
      if (stopping.size) await suspendRecovery();
      throw error;
    }
  }
  function log(s, message, kind = "任务", level = "信息") {
    s.logs.unshift({ time: Date.now(), message: diagnostic(message).slice(0, 220), kind, level });
    s.logs.length = Math.min(300, s.logs.length);
  }
  async function observe(j) {
    if (j.tab < 0 || !listenerKey && !listening(j)) return;
    listenerKey = listening(j) ? crypto.randomUUID() : "";
    const cmd = listenerKey ? {
      op: "listen",
      key: listenerKey,
      job: j.id,
      turn: j.checks,
      baseline: inventoryKey(j.hosts),
      account: j.account,
      sourceId: j.sourceId,
      plan: j.plan,
      until: j.until,
      due: Math.min(j.until, j.next)
    } : { op: "unlisten" };
    await limit(
      chrome.tabs.sendMessage(j.tab, { channel: "watch-page", ...cmd }, { frameId: 0 }),
      1500,
      "网页监听超时"
    ).catch(() => {
    });
  }
  async function schedule(j) {
    clearTimeout(wakeTimer);
    wakeTimer = void 0;
    if (j?.phase === "CONFIRMING") {
      await chrome.alarms.create(WAKE, { when: Date.now() + 3e4 });
      return;
    }
    if (!j || !busy(j)) {
      await Promise.allSettled([chrome.alarms.clear(WAKE), chrome.alarms.clear(WATCHDOG)]);
      return;
    }
    const next = Math.min(j.until, j.next || Date.now() + 9e4);
    if (j.next && next - Date.now() < 3e4) {
      const grace = listening(j) && next < j.until ? 250 : 0;
      const timer = setTimeout(
        () => {
          void queue(async () => {
            if (wakeTimer === timer) await tick();
          });
        },
        Math.max(0, next + grace - Date.now())
      );
      wakeTimer = timer;
    }
    const scheduled = await chrome.alarms.get(WAKE);
    const when = Math.max(next, Date.now() + 3e4);
    if (!scheduled || scheduled.scheduledTime > when + 500) await chrome.alarms.create(WAKE, { when });
    if (!await chrome.alarms.get(WATCHDOG)) await chrome.alarms.create(WATCHDOG, { periodInMinutes: 2 });
  }
  async function store(s, change) {
    const j = s.job;
    if (j && !locked(j)) j.ended ??= Date.now();
    if (change) s.revision++;
    savedState(s);
    try {
      await chrome.storage.local.set({ state: s });
      lastRevision = s.revision;
    } catch {
      if (change === "job" && j && !busy(j) && !unresolved(j)) await suspendRecovery();
      throw new Fault("任务", "本地状态未保存，请检查扩展存储并核对官网订单");
    }
    if (change !== "job") return;
    const text2 = busy(j) ? "ON" : locked(j) || s.pendingOrder ? "!" : j?.phase === "READY" && j.picked ? "✓" : "";
    async function badge() {
      if (badgeText === text2) return;
      await chrome.action.setBadgeText({ text: text2 });
      if (text2) await chrome.action.setBadgeBackgroundColor({ color: text2 === "!" ? "#bf5418" : "#5145ca" });
      badgeText = text2;
    }
    await Promise.all([schedule(j), Promise.allSettled([badge(), j && observe(j)])]);
  }
  function ports(s, token, previousDocument, documentId) {
    working = s.job && !editable(s.job) ? s.job : void 0;
    const cancelled = () => token !== epoch || !!working && stopping.has(working.id);
    let unreadable = false;
    return {
      now: Date.now,
      openList: (active) => openList(active, cancelled),
      waitTab: (tab, kind) => waitTab(tab, kind, cancelled),
      async reload(tab, list) {
        if (list) {
          await reload(tab, void 0, cancelled, LIST, true);
          return;
        }
        documentId = await reload(tab, previousDocument, cancelled);
        previousDocument = void 0;
      },
      cancelled,
      async listSleeping(id2) {
        const { path, tab } = await tabInfo(id2, true);
        return path === LIST && sleepingList(tab);
      },
      async activeClone(id2) {
        const { path, tab } = await tabInfo(id2);
        return path === CLONE && await foreground(tab);
      },
      async readJob() {
        unreadable = true;
        const saved = await load();
        check(saved.job?.id === s.job?.id, "提交记录已变化，请核对官网", "任务");
        unreadable = false;
        return saved.job;
      },
      async ask(tab, c) {
        check(!cancelled(), "已取消", "任务");
        current = tab;
        try {
          const doc = tab === s.job?.tab ? documentId ?? previousDocument : void 0;
          const j = s.job;
          const sourceList = !!j && busy(j) && j.baselineComplete && tab === j.listTab && c.op === "scan";
          const page2 = await ask(tab, c, doc, cancelled, sourceList);
          if (c.op === "configure" && page2.kind === "clone" && page2.loading) {
            await waitTab(tab, "clone", cancelled);
            check(!cancelled(), "已取消", "任务");
            return await ask(tab, { ...c, op: "inspect" }, doc, cancelled);
          }
          return page2;
        } finally {
          current = -1;
        }
      },
      async save(job, level = "信息", kind = "任务") {
        check(!unreadable, "无法回读提交保护，请核对官网，勿重复下单", "任务");
        working = job;
        if (job.id !== s.job?.id) {
          check(
            s.bind && (await activeTab())?.id === s.bind.tab,
            "启动期间切换了标签页，请核对来源后重新开始",
            "身份"
          );
          delete s.bind;
        }
        s.job = job;
        const checking = job.checks > 0 && (job.phase === "PRECHECK" || job.phase === "MONITORING" && !job.next);
        if ((!checking || level !== "信息") && s.logs[0]?.message !== job.reason) log(s, job.reason, kind, level);
        await store(s, "job");
      },
      async notify(title, message) {
        try {
          await notify(title, message);
        } catch (error) {
          log(s, error instanceof Fault ? error.message : "提醒失败，请检查 Edge 和系统通知", "任务", "警告");
          await store(s).catch(() => {
          });
        }
      }
    };
  }
  async function recoverOrder(s) {
    const j = s.job;
    if (!j || !unresolved(j) || j.phase === "VERIFYING") return false;
    j.phase = "VERIFYING";
    j.next = 0;
    j.reason = "创建期间连接或存储中断，请核对官网订单，禁止重复提交";
    log(s, j.reason, "任务", "警告");
    await store(s, "job");
    return true;
  }
  async function tick() {
    const s = await load(), j = s.job;
    if (await recoverOrder(s)) return;
    if (!j || !busy(j) || unresolved(j)) return schedule();
    if (!j.next) {
      j.phase = "PAUSED";
      j.reason = j.tab < 0 ? "未完成导航，请停止后重新开始" : "上次网页操作中断，请核对页面后继续";
      log(s, j.reason, "任务", "警告");
      await store(s, "job");
      return;
    }
    if (j.next > Date.now() && j.until > Date.now() && Date.now() >= j.last && Date.now() >= j.started) {
      await schedule(j);
      return;
    }
    await new Workflow(ports(s, epoch)).cycle(j, "alarm");
  }
  var activeTab = async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
  async function readActive(s, automatic) {
    if (!editable(s.job)) {
      if (automatic) return;
      throw new Fault("任务", "任务已绑定页面，请先停止或核对订单");
    }
    const order = reviewTarget(s);
    const tab = await activeTab();
    const loading = automatic && tab?.status === "loading";
    if (loading || tab?.id === void 0 || !pagePath(tab.url) || tab.frozen || tab.discarded) {
      if (automatic) {
        if (s.bind) {
          delete s.bind;
          await store(s);
        }
        return loading;
      }
      throw new Fault("网页", "请切换至已加载的实例列表或克隆选机页");
    }
    let page2;
    try {
      page2 = await ask(tab.id, { op: automatic ? "scanReady" : "scan" });
      const latest = await activeTab();
      check(
        tab.id === latest?.id && latest.url === tab.url && latest.status !== "loading",
        "页面发生切换或刷新，请等待读取新页面"
      );
      if (order?.phase === "VERIFYING")
        check(page2.account === order.account, "请打开待核对订单所属账号的页面", "身份");
    } catch (error) {
      if (automatic && s.bind) {
        delete s.bind;
        await store(s);
      }
      throw error;
    }
    const reviewFor = page2.kind === "list" && page2.account === order?.account ? order.id : void 0;
    const at = Date.now();
    if (page2.kind === "clone") s.catalogs = addCatalog(s.catalogs ?? [], page2, at);
    const retry = automatic && !(page2.kind === "clone" ? page2.hosts.length : page2.sources.length);
    if (automatic && s.bind?.tab === tab.id && s.bind.page.documentKey === page2.documentKey && s.bind.reviewFor === reviewFor) {
      const old = s.bind.page;
      if (page2.kind === "list" && old.kind === "list" && old.account === page2.account && old.complete === page2.complete && JSON.stringify(old.sources) === JSON.stringify(page2.sources))
        return retry;
      if (page2.kind === "clone" && old.kind === "clone" && page2.loading === old.loading && page2.name === old.name && at >= s.bind.at && (retry || at - s.bind.at < 3e3) && page2.sourceId === old.sourceId && page2.account === old.account && page2.copy === old.copy && page2.region === old.region && page2.count === old.count && JSON.stringify(page2.counts) === JSON.stringify(old.counts) && page2.billing === old.billing && sameList(page2.models, old.models) && sameList(page2.choices, old.choices) && inventoryKey(page2.hosts) === inventoryKey(old.hosts))
        return retry;
    }
    s.bind = { tab: tab.id, page: page2, at, reviewFor };
    if (!automatic)
      log(
        s,
        page2.kind === "list" ? "已读取 " + page2.sources.length + " 个实例" : page2.loading ? "已读到型号，主机表尚未同步" : "已读取 " + page2.hosts.length + " 行主机",
        "网页"
      );
    await store(s);
    return retry;
  }
  async function review(s, j, outcome) {
    check(editable(s.job) && j.picked, "请在任务结束后核对本单", "任务");
    s.job = j;
    delete s.pendingOrder;
    if (outcome === "已核实抢到") {
      check(j.phase === "VERIFYING" && j.mode === "once" && j.attempted, "没有待确认的单次提交", "任务");
      j.phase = "RECORDED";
      j.result = { status: "本人已确认创建成功，未关联新 ID" };
      j.reason = "已人工确认抢到，本次任务已结束";
      log(s, "本人已确认创建，未关联新 ID");
      await store(s, "job");
      return;
    }
    const b = s.bind;
    check(
      b && b.page.kind === "list" && b.page.account === j.account && b.reviewFor === j.id,
      "请先刷新并读取同账号的实例列表",
      "身份"
    );
    check((await activeTab())?.id === b.tab, "当前标签已切换，请回到已核对的实例列表再操作", "身份");
    const page2 = await ask(b.tab, { op: "scan" });
    check(
      page2.kind === "list" && page2.documentKey === b.page.documentKey && (await activeTab())?.id === b.tab,
      "实例列表已刷新或切换，请重新读取后核对",
      "身份"
    );
    if (outcome === "确认失败") {
      check(
        j.mode === "once" && reviewEvidence(j, b.page).canReject && reviewEvidence(j, page2).canReject && sameList(
          b.page.sources.map((x) => x.id),
          page2.sources.map((x) => x.id)
        ),
        "列表不完整、已变化或目标主机有新增，请重新读取后核对",
        "身份"
      );
      const opened = Date.now();
      const fresh = await ask(await openList(true), { op: "scan" });
      check(
        fresh.kind === "list" && fresh.documentKey !== page2.documentKey && fresh.documentAt && fresh.documentAt >= opened - 1e3 && fresh.documentAt <= Date.now() + 1e3 && reviewEvidence(j, fresh).canReject && sameList(
          b.page.sources.map((x) => x.id),
          fresh.sources.map((x) => x.id)
        ),
        "复查清单有变化或无法排除创建，请重新核对官网",
        "身份"
      );
      j.phase = "REJECTED";
      j.reason = "本人已确认官网拒绝，已复查完整列表，目标主机无新增";
      log(s, j.reason, "任务", "警告");
    } else {
      check(
        typeof outcome === "string" && reviewEvidence(j, b.page).target?.id === outcome,
        "请重新核对目标 ID",
        "身份"
      );
      const { target } = reviewEvidence(j, page2);
      check(target && target.id === outcome, "新 ID 或主机规格发生变化，请核对官网", "身份");
      j.result = { id: target.id, status: target.status };
      j.phase = "RECORDED";
      j.reason = "本人已核对新实例 ID，可用性和复制进度请在官网查看";
      log(s, "本人已核对新实例 ID");
    }
    await store(s, "job");
    if (j.result) await ports(s, epoch).notify("新实例 ID 已记录", j.result.id + " · " + j.result.status);
  }
  async function run(msg, token) {
    const s = await load(), j = s.job, io = ports(s, token);
    await recoverOrder(s);
    const input = msg.input;
    const currentJob = () => {
      check(j && j.id === msg.job, "任务已变化，请核对当前任务", "任务");
      return j;
    };
    try {
      switch (msg.op) {
        case "autoScan":
          return readActive(s, true);
        case "scan":
          return await readActive(s, false);
        case "start": {
          startRequest(input);
          check(editable(j), "请先结束当前任务", "任务");
          if (j?.phase === "VERIFYING") s.pendingOrder = j;
          check(!s.pendingOrder || input.mode !== "once", "再次付费前请先确认上次抢卡结果", "任务");
          check(
            msg.revision === s.revision && s.bind && s.bind.tab === input.tab && s.bind.page.documentKey === input.documentKey,
            "配置或页面已更新，请重新检查"
          );
          check((await activeTab())?.id === s.bind.tab, "标签页已切换，本次未启动。请核对当前页后重新开始", "身份");
          const tabs = s.bind.page.kind === "clone" ? await chrome.tabs.query({ url: SITE + LIST + "*" }) : [];
          const lists = tabs.flatMap(
            (t) => t.id !== void 0 && !t.discarded && !t.frozen && pagePath(t.url) === LIST ? [t.id] : []
          );
          await new Workflow(io).start(input, s.bind, lists);
          return;
        }
        case "pause":
        case "stop": {
          const job = currentJob();
          check(!unresolved(job), "已锁定，请先核对新实例", "任务");
          if (!locked(job) || msg.op === "pause" && !busy(job)) return;
          job.phase = msg.op === "pause" ? "PAUSED" : "STOPPED";
          if (msg.op === "stop") job.next = 0;
          job.reason = msg.op === "pause" ? "手动暂停" : "已停止，官网实例及订单不受影响";
          return await io.save(job);
        }
        case "resume": {
          const job = currentJob();
          check(msg.revision === s.revision && !unresolved(job), "状态已变化，请重新核对", "任务");
          if (job.errors >= job.plan.failures) job.errors = 0;
          await new Workflow(io).cycle(job, "resume");
          return;
        }
        case "presets":
          check(editable(j) && s.revision === msg.revision, "方案已变化或有活动任务，请重试", "配置");
          s.presets = presets(input);
          break;
        case "settings":
          check(editable(j) && s.revision === msg.revision, "请先核对当前设置", "配置");
          if (input === null) delete s.settings;
          else s.settings = runSettings(input);
          break;
        case "test":
          await notify("AutoDL Watch", "这是本机提醒测试");
          return;
        case "focus": {
          const list = input === "list";
          const job = list ? reviewTarget(s) : currentJob();
          check(job && job.id === msg.job, "请核对当前任务后定位页面", "任务");
          if (list && pagePath((await activeTab())?.url) === LIST) return;
          const id2 = list ? job.listTab : job.tab;
          const info = list ? await tabInfo(id2, true).catch(() => void 0) : await tabInfo(id2, true);
          if (list && info?.path !== LIST) {
            await openList(true);
            return;
          }
          check(info && (info.path === LIST || info.path === CLONE), "标签页已经切换，请核对官网");
          await chrome.tabs.update(id2, { active: true });
          await chrome.windows.update(info.tab.windowId, { focused: true });
          return;
        }
        case "review": {
          const order = reviewTarget(s);
          check(order && order.id === msg.job && msg.revision === s.revision, "核对目标已变化，请确认当前订单");
          return await review(s, order, input);
        }
        case "clear":
          s.logs = [];
          break;
        case "forget":
          check(!s.pendingOrder && !locked(j) && msg.revision === s.revision, "请先核对并结束当前任务");
          delete s.bind;
          delete s.job;
          delete s.catalogs;
          s.logs = [];
          return await store(s, "job");
        default:
          throw new Fault("任务", "不支持的操作");
      }
      await store(s, msg.op === "clear" ? void 0 : "settings");
    } catch (error) {
      if (token !== epoch) return;
      const fault = error instanceof Fault ? error : new Fault("任务", "操作未完成，请检查扩展存储及官网状态");
      const saved = await load();
      if (msg.op === "scan" && editable(saved.job)) delete saved.bind;
      log(saved, fault.message, fault.kind, "错误");
      if (!await recoverOrder(saved)) await store(saved);
      throw fault;
    }
  }
  chrome.runtime.onMessage.addListener((m, sender, reply2) => {
    if (sender.id !== chrome.runtime.id || !object(m)) return;
    if (m.channel === "watch-stock") {
      const tab = sender.tab?.id;
      if (sender.frameId !== 0 || tab === void 0 || pagePath(sender.url) !== CLONE || sender.documentLifecycle && sender.documentLifecycle !== "active")
        return;
      if (m.op === "loaded" && acceptDocument(sender)) {
        reply2(true);
        return;
      }
      if (m.op === "catalog" && working?.tab === tab && busy(working)) {
        reply2(true);
        return;
      }
      const signal = m.op === "changed" || m.op === "due";
      if (!signal && m.op !== "loaded" && m.op !== "catalog") return;
      if (signal && (listenerKey && m.key !== listenerKey || !Number.isSafeInteger(m.turn) || typeof m.job !== "string" || m.op === "due" && !Number.isSafeInteger(m.due)))
        return;
      const token2 = epoch, keyAtLoad = listenerKey;
      void queue(async () => {
        if (token2 !== epoch || signal && m.key !== listenerKey || m.op === "loaded" && keyAtLoad !== listenerKey)
          return;
        const s = await load(), j = s.job;
        if (m.op === "catalog" && catalog(m.item)) {
          if (j?.tab === tab && !editable(j)) return;
          const old = s.catalogs ?? [];
          const next = addCatalog(old, m.item, Date.now());
          if (next !== old) {
            s.catalogs = next;
            await store(s);
          }
          return;
        }
        if (token2 !== epoch || !j || j.tab !== tab || !listening(j)) return;
        if (m.op === "loaded") {
          if (!sender.documentId) return observe(j);
          return new Workflow(ports(s, token2, void 0, sender.documentId)).cycle(j, "page");
        }
        if (!signal || !listenerKey || m.key !== listenerKey || m.job !== j.id || m.turn !== j.checks) return;
        const due = Math.min(j.until, j.next);
        if (m.op === "due" && m.due === due && Date.now() >= due)
          return new Workflow(ports(s, token2, sender.documentId)).cycle(j, "alarm");
        if (m.op === "changed") return new Workflow(ports(s, token2, sender.documentId)).cycle(j, "change");
      }).then(
        () => reply2(true),
        () => reply2(false)
      );
      return true;
    }
    if (sender.url !== chrome.runtime.getURL("panel.html") || m.channel !== "watch-panel") return;
    const stop = (m.op === "pause" || m.op === "stop") && typeof m.job === "string" ? m.job : "";
    if (stop) {
      stopping.add(stop);
      if (working?.id === stop) {
        epoch++;
        cancel(current);
      }
    }
    const token = epoch;
    void queue(() => run(m, token)).finally(() => {
      if (stop) stopping.delete(stop);
    }).then(
      (retry) => reply2({ ok: true, retry }),
      (err) => reply2({ ok: false, message: err instanceof Fault ? err.message : "任务异常，请检查扩展存储" })
    );
    return true;
  });
  function detached(id2, replacement = -1) {
    if (working && (working.tab === id2 || working.listTab === id2) && (working.phase === "VALIDATING" || working.phase === "CONFIRMING")) {
      epoch++;
      cancel(current);
    }
    void queue(async () => {
      const s = await load(), j = s.job;
      if (id2 === s.bind?.tab) {
        delete s.bind;
        await store(s);
      }
      if (!j || !locked(j) || unresolved(j) || id2 !== j.tab && id2 !== j.listTab) return;
      const isList = id2 === j.listTab;
      if (replacement >= 0) {
        const next = await chrome.tabs.get(replacement).catch(() => void 0);
        const valid = next?.url && pagePath(next.url) === (isList ? LIST : CLONE) && (isList || new URL(next.url).searchParams.get("id") === j.sourceId);
        if (!valid) replacement = -1;
        else if (isList && next?.discarded && sleepingList(next) && j.baselineComplete && listening(j)) {
          j.listTab = replacement;
          await store(s, "job");
          return;
        }
      }
      if (isList) j.listTab = replacement;
      else j.tab = replacement;
      j.phase = "PAUSED";
      j.reason = replacement < 0 ? "任务依赖的标签页已关闭或已切换。请停止后重新打开实例列表或克隆页" : (isList ? "原实例列表" : "选机页") + "已被浏览器替换，请激活并等待加载后再继续";
      await ports(s, epoch).save(j, "警告", "网页");
      await ports(s, epoch).notify("选机任务暂停", j.reason);
    });
  }
  chrome.tabs.onRemoved.addListener((id2) => detached(id2));
  chrome.tabs.onReplaced.addListener((added, removed) => detached(removed, added));
  chrome.alarms.onAlarm.addListener((a) => {
    if (a.name === WAKE || a.name === WATCHDOG) void queue(tick);
  });
  async function initialize() {
    await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {
    });
    const s = await load(), j = s.job;
    const { active } = await chrome.storage.session.get("active");
    if (!await recoverOrder(s) && j && busy(j)) {
      if (active !== true || pauseOnRecovery) {
        j.phase = "PAUSED";
        j.reason = j.tab < 0 ? "未完成导航，请停止后重新开始" : "浏览器、扩展或存储操作中断，请核对原页面后继续";
        log(s, j.reason, "任务", "警告");
        await store(s, "job");
      } else {
        if (listening(j) && j.next > Date.now()) await observe(j);
        await tick();
      }
    }
    if (active !== true) await chrome.storage.session.set({ active: true });
    pauseOnRecovery = false;
  }
  chrome.runtime.onStartup.addListener(() => {
    void queue(tick);
  });
  chrome.runtime.onInstalled.addListener(() => {
    void queue(tick);
  });
  void queue(async () => {
  });
})();
