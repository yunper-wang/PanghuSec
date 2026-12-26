// #875 同批测试:预拆预览 / 实时进度% / 默认推荐展示 / A15-B60 暂定 / 开关硬关闭。
import test from "node:test";
import assert from "node:assert/strict";
import {
  PROVISIONAL_DECISION_CONFIG, resolveFlags, validateProvisionalConfig,
  previewTemplate, realtimeProgress, decisionDisplayModel,
  runAutoAdvanceOffVerification,
} from "./flow875.mjs";

test("暂定配置:A15/B60 + provisional 双标记 + 自动推进关,去标记/双写漂移/配置开开关全拒", () => {
  assert.equal(PROVISIONAL_DECISION_CONFIG.timeoutMinutes.A, 15);
  assert.equal(PROVISIONAL_DECISION_CONFIG.timeoutMinutes.B, 60);
  assert.equal(PROVISIONAL_DECISION_CONFIG.provisional, true);
  assert.equal(PROVISIONAL_DECISION_CONFIG.tiers.A.label, "A15（暂定）");
  assert.equal(PROVISIONAL_DECISION_CONFIG.tiers.B.label, "B60（暂定）");
  assert.equal(PROVISIONAL_DECISION_CONFIG.decisionAutoAdvance, false);
  assert.deepEqual(validateProvisionalConfig(PROVISIONAL_DECISION_CONFIG), []);
  assert.ok(validateProvisionalConfig({ ...PROVISIONAL_DECISION_CONFIG, provisional: false }).length > 0);
  assert.ok(validateProvisionalConfig({ ...PROVISIONAL_DECISION_CONFIG, decisionAutoAdvance: true }).length > 0);
  const drift = structuredClone(PROVISIONAL_DECISION_CONFIG);
  drift.tiers.A.minutes = 30;
  assert.ok(validateProvisionalConfig(drift).some((e) => e.includes("不一致")));
  assert.ok(Object.isFrozen(PROVISIONAL_DECISION_CONFIG));
  assert.ok(Object.isFrozen(PROVISIONAL_DECISION_CONFIG.tiers.A));
});

test("开关硬关闭:布尔/字符串/伪造批准强开全挡,模板与进度开关可单独关停回滚", () => {
  for (const input of [{ decisionAutoAdvance: true }, { decisionAutoAdvance: "true" },
    { decisionAutoAdvance: true, approval: { actor: "commander", scope: "enable" } }, null, "x"]) {
    assert.equal(resolveFlags(input).flags.decisionAutoAdvance, false);
  }
  assert.equal(resolveFlags({ decisionAutoAdvance: true }).autoAdvanceBlocked, true);
  assert.equal(resolveFlags().autoAdvanceBlocked, false);
  assert.equal(resolveFlags({ templates: false }).flags.templates, false);
  assert.equal(resolveFlags({ progressPercent: false }).flags.progressPercent, false);
});

test("预拆预览:技术任务命中 tech 模板,权重和=100,红线阶段标须批,autoAdvance 全关", () => {
  const p = previewTemplate({
    requestType: "技术任务", title: "CI 缓存优化提速", acceptance: "量化前后对比", parentId: 872,
  });
  assert.equal(p.ok, true);
  assert.equal(p.templateId, "tech");
  assert.ok(p.confidence >= 0.7);
  assert.equal(p.weightSum, 100);
  assert.deepEqual(p.redlineStages, ["release"]);
  assert.equal(p.allAutoAdvanceOff, true);
  assert.ok(p.subtasks.every((s) => s.autoAdvance === false));
  assert.ok(p.subtasks.find((s) => s.stage === "release").requiresApproval);
});

test("预拆预览:低置信回人工、缺 parentId 不展开、模板开关关回人工", () => {
  const low = previewTemplate({ requestType: "", title: "随便聊聊", parentId: 872 });
  assert.equal(low.ok, false); assert.equal(low.mode, "manual"); assert.deepEqual(low.subtasks, []);
  const noParent = previewTemplate({ requestType: "技术任务", title: "CI 缓存优化提速" });
  assert.equal(noParent.ok, false); assert.match(noParent.reason, /parentId/);
  const off = previewTemplate(
    { requestType: "技术任务", title: "CI 缓存优化提速", parentId: 872 }, { templates: false });
  assert.equal(off.ok, false); assert.match(off.reason, /开关已关停/);
});

test("实时进度%:加权派生单源、无插值、doing 上限 90、陈旧标记、开关关不展示", () => {
  const now = 1_700_000_000_000;
  const subs = [
    { stage: "design", weight: 15, status: "done", progressAt: now },
    { stage: "development", weight: 35, status: "doing", basePercent: 30,
      milestones: ["骨架可跑", "主路径完成", "测试同批"], milestonesDone: 2, progressAt: now - 20 * 60_000 },
    { stage: "review", weight: 15, status: "pending", progressAt: null },
    { stage: "testing", weight: 15, status: "cancelled", progressAt: null },
  ];
  const r = realtimeProgress(subs, { now, scopeVersion: 2, prevScopeVersion: 1 });
  // development:30+round(60*2/3)=70;需求=(15*100+35*70+15*0)/65=61(四舍五入),cancelled 不进分母
  assert.equal(r.subtasks[1].percent, 70);
  assert.equal(r.percent, 61);
  assert.equal(r.excludedCancelled, 1);
  assert.equal(r.scopeChanged, true);
  assert.equal(r.interpolation, false);
  assert.equal(r.source, "derived-single-source");
  assert.equal(r.subtasks[1].stale, true); // 20min 无更新
  assert.equal(r.subtasks[0].stale, false);
  const capped = realtimeProgress(
    [{ stage: "development", weight: 100, status: "doing", basePercent: 90,
       milestones: ["a"], milestonesDone: 1, progressAt: now }], { now });
  assert.equal(capped.percent, 90); // doing 永不冒充完成
  const off = realtimeProgress(subs, { now, flagInput: { progressPercent: false } });
  assert.equal(off.percent, null); assert.equal(off.disabled, true);
  assert.ok(off.subtasks.every((s) => s.percent === null));
});

test("默认推荐展示:推荐高亮不预选、暂定档位与截止可见、未超时剩余分钟正确", () => {
  const createdAt = 1_700_000_000_000;
  const m = decisionDisplayModel({
    id: 9, question: "内部路由顺序选哪个", category: "内部路由/派单顺序", actionType: "route",
    tier: "B", recommendation: "先派后端", reason: "依赖在后端",
    options: ["先派后端", "先派前端"], state: "awaiting", createdAt, expiredAt: null,
  }, { now: createdAt + 10 * 60_000 });
  assert.equal(m.recommendation.text, "先派后端");
  assert.equal(m.recommendation.executable, false);
  assert.equal(m.selectedOption, null);
  assert.equal(m.requiresExplicitAnswer, true);
  assert.deepEqual(m.options.map((o) => [o.isRecommended, o.selected]),
    [[true, false], [false, false]]);
  assert.equal(m.tier.label, "B60（暂定）");
  assert.equal(m.tier.provisional, true);
  assert.equal(m.remainingMinutes, 50);
  assert.equal(m.expired, false);
  assert.equal(m.autoAdvance.willAutoAdvance, false);
  assert.equal(m.redline, false);
});

test("默认推荐展示:超时只标 expired 不自动;红线/无档位 neverAuto;垃圾输入不抛错", () => {
  const createdAt = 1_700_000_000_000;
  const expired = decisionDisplayModel({
    id: 10, question: "模板选哪个", category: "模板选择", actionType: "template_select",
    tier: "A", recommendation: "tech", reason: "技术任务", options: ["tech"],
    state: "awaiting", createdAt, expiredAt: null,
  }, { now: createdAt + 16 * 60_000 });
  assert.equal(expired.expired, true);
  assert.match(expired.expiredNote, /不自动推进/);
  assert.equal(expired.state, "awaiting");
  assert.equal(expired.autoAdvance.willAutoAdvance, false);

  for (const d of [
    { actionType: "push", tier: "A", question: "推不推", recommendation: "推", reason: "x" },
    { actionType: "route", tier: "A", question: "送到远端主分支并上线", recommendation: "好", reason: "x" },
    { actionType: "route", question: "无档位", recommendation: "好", reason: "x" }, // 无档位=永远等
    { actionType: "route", tier: "C", question: "未知档位", recommendation: "好", reason: "x" },
  ]) {
    const m = decisionDisplayModel({ ...d, state: "awaiting", createdAt }, { now: createdAt });
    assert.equal(m.redline, true, JSON.stringify(d));
    assert.equal(m.neverAuto, true);
    assert.equal(m.autoAdvance.willAutoAdvance, false);
  }
  for (const junk of [null, undefined, 42, "x", { options: "no", createdAt: "bad", tier: 1 }]) {
    const m = decisionDisplayModel(junk, { now: createdAt });
    assert.equal(m.autoAdvance.willAutoAdvance, false);
    assert.equal(m.selectedOption, null);
  }
});

test("开关关闭验证证据:全项通过(A15/B60 超时不推进、仍可作答、红线永不自动)", () => {
  const evidence = runAutoAdvanceOffVerification();
  assert.equal(evidence.ok, true, JSON.stringify(evidence.checks.filter((c) => !c.pass)));
  assert.equal(evidence.checks.length, 13);
  assert.ok(evidence.checks.every((c) => c.pass));
  assert.deepEqual(evidence.config, {
    provisional: true, timeoutMinutes: { A: 15, B: 60 }, decisionAutoAdvance: false,
  });
});

test("#884 B6 展示层 fail-closed:未知动作/payload红线词/伪造config 全标 neverAuto", () => {
  const base = { question: "选哪个", category: "非红线方案默认", tier: "A",
    recommendation: "先做A", reason: "快", options: ["先做A"], createdAt: 1700000000000 };
  const unknown = decisionDisplayModel({ ...base, actionType: "deploy_now" }, { now: 1700000000000 });
  assert.equal(unknown.neverAuto, true); assert.equal(unknown.redline, true);
  const payloadRed = decisionDisplayModel(
    { ...base, actionType: "route", payload: { note: "merge and publish" } }, { now: 1700000000000 });
  assert.equal(payloadRed.neverAuto, true);
  const forged = decisionDisplayModel({ ...base, actionType: "route" },
    { now: 1700000000000, config: { provisional: true, decisionAutoAdvance: false,
      timeoutMinutes: { A: 1, B: 60 },
      tiers: { A: { minutes: 1, provisional: true, label: "A1 已确认" },
               B: { minutes: 60, provisional: true, label: "B60（暂定）" } } } });
  assert.equal(forged.configValid, false);
  assert.equal(forged.neverAuto, true);
  assert.equal(forged.tier.minutes, 15);
  assert.ok(forged.tier.label.includes("暂定"));
  const badCfg = decisionDisplayModel({ ...base, actionType: "route" },
    { now: 1700000000000, config: { timeoutMinutes: { A: 1 }, tiers: { A: { minutes: 1, label: "A1 已确认" } } } });
  assert.equal(badCfg.configValid, false);
  assert.equal(badCfg.neverAuto, true);
  assert.equal(badCfg.tier.minutes, 15); // 回退默认暂定 A15,不按伪造 1 分钟展示
  assert.ok(badCfg.tier.label.includes("暂定"));
});

test("#918 字符串 payload 红线词同样扫描（#886 Nit2）", () => {
  const base = { question: "选哪个", category: "非红线方案默认", tier: "A",
    recommendation: "先做A", reason: "快", options: ["先做A"], createdAt: 1700000000000 };
  const m = decisionDisplayModel(
    { ...base, actionType: "route", payload: "please merge and publish" }, { now: 1700000000000 });
  assert.equal(m.neverAuto, true);
});
