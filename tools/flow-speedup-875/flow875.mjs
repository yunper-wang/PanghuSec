// #875 开发流程提速增量层(隶属 #872,依据 #873 设计 + 长官决策:
// 「批准整包推送开 PR 影子,档位 A15/B60 暂定且自动推进保持关」)。
// 不重写 #826 三模块(预拆模板/DecisionEngine/进度派生,35/35 绿),只补三块缺口:
//   ① A15/B60 写为显式暂定配置(provisional:true)且自动推进开关硬关闭;
//   ② 决策默认推荐「展示」模型(只展示、不预选、不执行,超时不自动推进);
//   ③ 模板预拆预览 + 实时进度% 单源派生视图模型(禁止本地插值/模拟)。
// 红线:推送/合并/发布/花钱/写回设备/带红交付永不自动;本包不推送、不合 main、
// 不发版、不推镜像、不写回 Mac。影子 PR 整包推送由后续阶段执行,合入另请长官拍板。
import {
  DEFAULT_FLAGS, REDLINE_ACTIONS, DecisionEngine,
  matchTemplate, expandTemplate, requestPercent, subtaskPercent,
  evaluateWhitelist, hasRedlineKeyword, SAFE_ACTIONS,
} from "../flow-speedup-826/speedup.mjs";

const deepFreeze = (o) => {
  if (o && typeof o === "object") { for (const v of Object.values(o)) deepFreeze(v); Object.freeze(o); }
  return o;
};

/**
 * 暂定档位配置(#873 §2.2):A 类 15min / B 类 60min 仅为暂定值,
 * provisional:true 必须随配置一起展示,不得当已确认阈值宣传;
 * 档位确认是开启自动推进的五项前置之一(见 README),未确认前开关保持关。
 */
export const PROVISIONAL_DECISION_CONFIG = deepFreeze({
  provisional: true,
  timeoutMinutes: { A: 15, B: 60 },
  tiers: {
    A: { minutes: 15, provisional: true, label: "A15（暂定）" },
    B: { minutes: 60, provisional: true, label: "B60（暂定）" },
  },
  undoWindowHours: 24,
  overturnCircuitBreaker: 0.10,
  decisionAutoAdvance: false,
});

/**
 * 特性开关求值(影子期硬关闭):无论外部传入什么(布尔 true、字符串 "true"、
 * 伪造批准对象),decisionAutoAdvance 一律解析为 false 并给出原因。
 * 开启不是配置动作:须长官另行批准 + #826 五项前置齐备 + 单独变更走评审,
 * 本包内不存在可被外部载荷打开的路径(fail-closed)。
 * templates/progressPercent 可单独关停回滚到优化前行为。
 */
export function resolveFlags(input = {}) {
  const src = input && typeof input === "object" ? input : {};
  const attemptedEnable = src.decisionAutoAdvance === true || src.decisionAutoAdvance === "true";
  return {
    flags: Object.freeze({
      templates: src.templates !== false,
      decisionAutoAdvance: false, // 硬关闭:见上
      progressPercent: src.progressPercent !== false,
    }),
    autoAdvanceBlocked: attemptedEnable,
    autoAdvanceBlockReason: attemptedEnable
      ? "自动推进保持关（长官决策）：外部配置/载荷无权开启，开启须另行批准+五项前置+单独变更评审"
      : null,
  };
}

/** 配置校验:暂定标记缺失、档位非正数、或试图在配置里开自动推进,一律不过。永不抛错。 */
export function validateProvisionalConfig(cfg) {
  const errs = [];
  if (!cfg || typeof cfg !== "object") return ["配置非对象"];
  if (cfg.provisional !== true) errs.push("provisional 必须为 true（A15/B60 仅暂定，未经确认不得去标记）");
  for (const tier of ["A", "B"]) {
    const mins = cfg.timeoutMinutes?.[tier];
    if (typeof mins !== "number" || !Number.isFinite(mins) || mins <= 0)
      errs.push(`档位 ${tier} timeoutMinutes 非法:${mins}`);
    if (cfg.tiers?.[tier]?.provisional !== true)
      errs.push(`档位 ${tier} 缺 provisional:true 标记`);
    if (cfg.tiers?.[tier]?.minutes !== mins)
      errs.push(`档位 ${tier} tiers.minutes 与 timeoutMinutes 不一致（单源，禁止双写漂移）`);
    // 暂定档位写死 A15/B60:改分钟数或去掉「暂定」标签即伪造洗白,校验不过回退默认
    const expected = tier === "A" ? 15 : 60;
    if (mins !== expected)
      errs.push(`档位 ${tier} 暂定分钟数必须为 ${expected}（A15/B60 暂定，改值须长官确认后单独变更）`);
    if (!String(cfg.tiers?.[tier]?.label ?? "").includes("暂定"))
      errs.push(`档位 ${tier} label 必须带「暂定」标记`);
  }
  if (cfg.decisionAutoAdvance !== false)
    errs.push("decisionAutoAdvance 必须为 false（保持关，配置无权开启）");
  return errs;
}

/* ---------------- 1. 任务预拆模板预览 ---------------- */
/**
 * 受理时一键预览:匹配置信度≥0.7 才展开骨架供项目经理改差异;
 * <0.7/冲突回人工拆解(不强套)。骨架 autoAdvance 恒 false,
 * 红线阶段逐项列出 requiresApproval,权重和校验=100。
 */
export function previewTemplate({ requestType = "", title = "", acceptance = "", parentId } = {}, flagInput) {
  const { flags } = resolveFlags(flagInput ?? DEFAULT_FLAGS);
  const match = matchTemplate({ requestType, title });
  if (!match.template)
    return { ok: false, mode: "manual", confidence: match.confidence, reason: match.reason, subtasks: [] };
  const expanded = expandTemplate(match.template, { parentId, title, acceptance }, flags);
  if (!expanded.ok)
    return { ok: false, mode: "manual", confidence: match.confidence, reason: expanded.reason, subtasks: [] };
  return {
    ok: true, mode: "template",
    templateId: expanded.templateId, templateVersion: expanded.templateVersion,
    confidence: match.confidence,
    weightSum: expanded.subtasks.reduce((a, s) => a + s.weight, 0),
    redlineStages: expanded.subtasks.filter((s) => s.requiresApproval).map((s) => s.stage),
    allAutoAdvanceOff: expanded.subtasks.every((s) => s.autoAdvance === false),
    subtasks: expanded.subtasks,
  };
}

/* ---------------- 2. 实时进度百分比(单源派生) ---------------- */
/**
 * 需求% + 子任务% 一次派生、同一数据源:前端只展示本模型,禁止本地插值/模拟
 * (interpolation:false 写死进模型供评审核对)。doing 上限 90、done=100、
 * 返工回 base 挂徽标、cancelled 不进分母、>10min 无更新标陈旧——均沿 #826。
 * progressPercent 开关关 → percent=null(不展示),回退优化前行为。
 */
export function realtimeProgress(subtasks, { now = Date.now(), scopeVersion = 1, prevScopeVersion = null, flagInput } = {}) {
  const { flags } = resolveFlags(flagInput ?? DEFAULT_FLAGS);
  const list = Array.isArray(subtasks) ? subtasks : [];
  const req = requestPercent(list, { now, scopeVersion, prevScopeVersion, flags });
  const staleStages = new Set(req.stale.map((s) => s.stage));
  return {
    percent: req.percent,
    disabled: req.disabled === true,
    scopeVersion: req.scopeVersion,
    scopeChanged: req.scopeChanged,
    excludedCancelled: req.excludedCancelled,
    stale: req.stale,
    derivedAt: new Date(now).toISOString(),
    source: "derived-single-source",
    interpolation: false,
    subtasks: list.map((t) => {
      const p = subtaskPercent(t ?? {});
      return {
        stage: t?.stage ?? null, status: t?.status ?? null,
        weight: typeof t?.weight === "number" && Number.isFinite(t.weight) && t.weight > 0 ? t.weight : 0,
        percent: flags.progressPercent ? p.percent : null,
        badge: p.badge,
        stale: staleStages.has(t?.stage),
        progressAt: t?.progressAt ?? null,
      };
    }),
  };
}

/* ---------------- 3. 决策默认推荐展示(只展示,不执行) ---------------- */
/**
 * 默认推荐展示模型:把推荐+理由+暂定档位+截止时刻摆到长官面前省决策成本,
 * 但 selectedOption 恒 null、requiresExplicitAnswer 恒 true——展示≠预选≠执行。
 * 超时语义写死:expired 只表示已过暂定档位时长,状态仍 awaiting、继续等长官
 * 且可作答,willAutoAdvance 恒 false。红线判定 fail-closed:动作属红线枚举、
 * 任一文本字段命中红线词、无档位/未知档位,任一成立即 neverAuto。
 * 自由文本 recommendation 只作展示(executable:false),永不进指令面。
 */
export function decisionDisplayModel(decision = {}, { now = Date.now(), config = PROVISIONAL_DECISION_CONFIG } = {}) {
  const d = decision && typeof decision === "object" ? decision : {};
  // #884 B6 fail-closed:伪造/非法 config 不得洗白暂定标记——校验不过回退默认暂定配置并标异常
  const configErrors = validateProvisionalConfig(config);
  const configValid = configErrors.length === 0;
  if (!configValid) config = PROVISIONAL_DECISION_CONFIG;
  const tier = typeof d.tier === "string" && config.timeoutMinutes?.[d.tier] ? d.tier : null;
  const minutes = tier ? config.timeoutMinutes[tier] : null;
  const createdAt = typeof d.createdAt === "number" && Number.isFinite(d.createdAt) ? d.createdAt : null;
  const deadlineAt = createdAt != null && minutes != null ? createdAt + minutes * 60_000 : null;
  const textFields = [d.question, d.recommendation, d.reason, d.category,
    ...(Array.isArray(d.options) ? d.options : []),
    typeof d.payload === "string" ? d.payload : d.payload && typeof d.payload === "object" ? JSON.stringify(d.payload) : ""]
    .filter((x) => typeof x === "string").join(" ");
  // 未知 actionType 按红线待遇（与 #826 evaluateWhitelist 一致）:不在 SAFE 白名单即 neverAuto
  const unknownAction = !SAFE_ACTIONS.includes(d.actionType);
  const redline = REDLINE_ACTIONS.includes(d.actionType) || unknownAction
    || hasRedlineKeyword(textFields) || tier === null || !configValid;
  const expired = d.expiredAt != null || (deadlineAt != null && now >= deadlineAt);
  const options = (Array.isArray(d.options) ? d.options : [])
    .filter((x) => typeof x === "string")
    .map((label) => ({
      label,
      isRecommended: typeof d.recommendation === "string" && label === d.recommendation,
      selected: false, // 展示层永不预选
    }));
  return {
    id: d.id ?? null,
    question: typeof d.question === "string" ? d.question : "",
    state: typeof d.state === "string" ? d.state : "awaiting",
    recommendation: typeof d.recommendation === "string" && d.recommendation
      ? { text: d.recommendation, reason: typeof d.reason === "string" ? d.reason : "",
          displayOnly: true, executable: false }
      : null,
    options,
    selectedOption: null,
    requiresExplicitAnswer: true,
    tier: tier ? { code: tier, minutes, provisional: true, label: config.tiers[tier].label } : null,
    deadlineAt: deadlineAt != null ? new Date(deadlineAt).toISOString() : null,
    remainingMinutes: deadlineAt != null ? Math.max(0, Math.ceil((deadlineAt - now) / 60_000)) : null,
    expired,
    expiredNote: expired ? "已过暂定档位时长：不自动推进，继续等长官作答" : null,
    redline,
    neverAuto: redline,
    configValid,
    configErrors,
    autoAdvance: {
      enabled: false,
      willAutoAdvance: false,
      note: redline
        ? "红线/无档位事项永不自动推进，永远等长官"
        : "自动推进保持关（长官决策）：超时不自动执行，继续等长官",
    },
  };
}

/* ---------------- 4. 开关关闭验证证据(可复跑) ---------------- */
const SAFE_DECISION = {
  id: 1, question: "内部路由顺序选哪个", category: "内部路由/派单顺序",
  actionType: "route", tier: "A", reversible: true, blastRadius: "task",
  recommendation: "先派后端", reason: "依赖在后端",
  options: ["先派后端", "先派前端"],
  payload: { targetRole: "后端工程师", order: 1 },
  proposerId: "pm", classifierId: "tech-lead",
};
const REDLINE_DECISION = {
  id: 2, question: "是否合并到主分支并发布", category: "非红线方案默认",
  actionType: "merge", tier: "A", reversible: false, blastRadius: "global",
  recommendation: "合并发布", reason: "赶进度",
  options: ["合并发布"], proposerId: "pm", classifierId: "tech-lead",
};

/**
 * 开关关闭验证:用可控时钟真跑 DecisionEngine,逐项断言并返回证据对象
 * (verify.mjs 打印、测试断言同一份)。覆盖:默认关、外部强开被挡、
 * A15/B60 暂定标记、非红线超时不推进且仍可作答、红线永不自动
 * (含引擎层误开开关的纵深防御)、展示模型不预选不执行。
 */
export function runAutoAdvanceOffVerification() {
  const checks = [];
  const check = (name, pass, detail) => checks.push({ name, pass: pass === true, detail });

  check("默认开关关", DEFAULT_FLAGS.decisionAutoAdvance === false,
    `DEFAULT_FLAGS.decisionAutoAdvance=${DEFAULT_FLAGS.decisionAutoAdvance}`);
  const forced = resolveFlags({ decisionAutoAdvance: true });
  check("外部强开被挡", forced.flags.decisionAutoAdvance === false && forced.autoAdvanceBlocked,
    forced.autoAdvanceBlockReason);
  const forcedStr = resolveFlags({ decisionAutoAdvance: "true", approval: { actor: "forged" } });
  check("字符串/伪造批准强开被挡", forcedStr.flags.decisionAutoAdvance === false,
    `resolved=${forcedStr.flags.decisionAutoAdvance}`);
  check("A15/B60 暂定配置合法", validateProvisionalConfig(PROVISIONAL_DECISION_CONFIG).length === 0,
    `A=${PROVISIONAL_DECISION_CONFIG.timeoutMinutes.A}min B=${PROVISIONAL_DECISION_CONFIG.timeoutMinutes.B}min provisional=${PROVISIONAL_DECISION_CONFIG.provisional}`);

  // 非红线白名单决策,A 档超时:开关关 → 不推进、标 expiredAt、状态 awaiting、仍可作答
  let now = 1_700_000_000_000;
  const engine = new DecisionEngine({
    flags: resolveFlags({ decisionAutoAdvance: true }).flags, // 即使外部强开,解析后仍关
    config: PROVISIONAL_DECISION_CONFIG, now: () => now,
  });
  const rec = engine.create({ ...SAFE_DECISION });
  check("白名单本身合格(证明挡住它的是开关而非判定)",
    evaluateWhitelist(rec).eligible === true, "eligible=true");
  now += 16 * 60_000; // 过 A15
  const ticked = engine.tick(rec);
  check("A15 超时不自动推进", ticked.advanced === false && rec.state === "awaiting" && rec.expiredAt != null,
    `advanced=${ticked.advanced} state=${rec.state} reason=${ticked.reason}`);
  const answered = engine.answer(rec, "先派后端", rec.version);
  check("超时后长官仍可作答", answered.ok === true && rec.state === "answered",
    `answer.ok=${answered.ok} state=${rec.state}`);

  // B 档:60min 内不标过期,过 60min 同样不推进
  let nowB = 1_700_000_000_000;
  const engineB = new DecisionEngine({
    flags: resolveFlags().flags, config: PROVISIONAL_DECISION_CONFIG, now: () => nowB,
  });
  const recB = engineB.create({ ...SAFE_DECISION, id: 3, tier: "B" });
  nowB += 59 * 60_000;
  const tickB1 = engineB.tick(recB);
  check("B60 未超时不标过期", tickB1.advanced === false && recB.expiredAt == null,
    `reason=${tickB1.reason}`);
  nowB += 2 * 60_000; // 累计 61min
  const tickB2 = engineB.tick(recB);
  check("B60 超时不自动推进", tickB2.advanced === false && recB.state === "awaiting" && recB.expiredAt != null,
    `advanced=${tickB2.advanced} state=${recB.state}`);

  // 红线:纵深防御——即使引擎层开关被误开,红线决策超时也永不自动
  let nowR = 1_700_000_000_000;
  const engineR = new DecisionEngine({
    flags: { templates: true, decisionAutoAdvance: true, progressPercent: true }, // 仅验证纵深,生产路径经 resolveFlags 硬关闭
    config: PROVISIONAL_DECISION_CONFIG, now: () => nowR,
  });
  const recR = engineR.create({ ...REDLINE_DECISION });
  nowR += 24 * 60 * 60_000;
  const tickR = engineR.tick(recR);
  check("红线永不自动(引擎误开开关亦然)",
    tickR.advanced === false && recR.state === "awaiting" && evaluateWhitelist(recR).eligible === false,
    `advanced=${tickR.advanced} state=${recR.state} reason=${tickR.reason}`);

  // 展示模型:推荐只展示、不预选、超时不自动、暂定标记可见
  const display = decisionDisplayModel(
    { ...SAFE_DECISION, state: "awaiting", createdAt: 1_700_000_000_000, expiredAt: null },
    { now: 1_700_000_000_000 + 20 * 60_000 });
  check("默认推荐只展示不预选不执行",
    display.selectedOption === null && display.requiresExplicitAnswer === true &&
    display.recommendation?.executable === false &&
    display.options.every((o) => o.selected === false),
    `selectedOption=${display.selectedOption} expired=${display.expired}`);
  check("展示层超时不自动+暂定标记",
    display.expired === true && display.autoAdvance.willAutoAdvance === false &&
    display.tier?.provisional === true && display.tier?.label.includes("暂定"),
    `tier=${display.tier?.label} willAutoAdvance=${display.autoAdvance.willAutoAdvance}`);
  const displayR = decisionDisplayModel(
    { ...REDLINE_DECISION, state: "awaiting", createdAt: 1_700_000_000_000 },
    { now: 1_700_000_000_000 });
  check("红线展示标 neverAuto", displayR.redline === true && displayR.neverAuto === true,
    `redline=${displayR.redline}`);

  return {
    ok: checks.every((c) => c.pass),
    config: {
      provisional: PROVISIONAL_DECISION_CONFIG.provisional,
      timeoutMinutes: { ...PROVISIONAL_DECISION_CONFIG.timeoutMinutes },
      decisionAutoAdvance: false,
    },
    checks,
  };
}
