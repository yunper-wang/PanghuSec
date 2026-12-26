// 同批测试：node --test flow-engine.test.mjs（零依赖，Node >=18）
// 返工 #834：每条门禁阻塞（#818 B1-B9 / #819 B1-B6）都有「绕过用例现在被拒」的负例。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateSmallPR, planParallelChecks, classifyCheckRun, routeReview,
         redlineGate, IntegrationQueue, FlakyRegistry, latencySegments,
         latencyReport, percentile, deriveStatus, effectiveLines,
         toViewModel, safeEvidenceLink, escapeHtml } from './flow-engine.mjs';
import config from './flow-config.json' with { type: 'json' };

const DESC = { why: '砍等待', what: '小PR校验', verify: 'node --test 全绿', issue: '#809', risk_rollback: '关开关回旧流程' };
const NOW = Date.parse('2026-12-26T13:30:00+08:00');
const goodPR = (over = {}) => ({ concerns: 1, description: DESC, hasTests: true, base: 'main',
  branchCreatedAt: NOW - 3600000, now: NOW,
  provenance: { source: 'server-diff', headSha: 'abc123' },
  files: [{ path: 'a.mjs', additions: 80, deletions: 10, kind: 'code' },
          { path: 'a.test.mjs', additions: 40, deletions: 0, kind: 'test' }], ...over });
const EVIDENCE = Object.fromEntries(['codeReview', 'securityReview', 'tests', 'autoChecks']
  .map(k => [k, { done: true, by: 'gate-role', at: NOW, evidenceUrl: 'https://example.invalid/ev' }]));
const APPROVAL = (over = {}) => ({ actor: 'commander', scope: { action: 'merge_main', prId: 'M0-3', headSha: 'sha-m03' },
  at: NOW, expiresAt: NOW + 3600000, evidenceUrl: 'https://example.invalid/decision', ...over });

test('小PR: 合规 PR 通过；生成整包构成达标+评审确认才放行', () => {
  assert.equal(validateSmallPR(goodPR()).verdict, 'pass');
  const gen = Array.from({ length: 36 }, (_, i) => ({ path: `assets/${i}.js`, additions: 500, deletions: 0, kind: 'generated' }));
  assert.deepEqual(effectiveLines(gen), { lines: 0, countedFiles: 0, totalFiles: 36 });
  assert.equal(validateSmallPR(goodPR({ files: gen, exceptionCategory: 'generated_bundle',
    exceptionReview: { reviewer: 'code-gate', at: NOW } })).verdict, 'pass');
  // 无评审确认字段 => block
  assert.equal(validateSmallPR(goodPR({ files: gen, exceptionCategory: 'generated_bundle' })).verdict, 'block');
});

test('小PR负例(#818 B5/#819 B3): 例外标签滥用/自报diff/负数/NaN/缺字段全 block', () => {
  const big = [{ path: 'x.mjs', additions: 5000, deletions: 0, kind: 'code' }];
  assert.equal(validateSmallPR(goodPR({ files: big, exceptionCategory: 'generated_bundle',
    exceptionReview: { reviewer: 'r', at: NOW }, hasTests: false })).verdict, 'block'); // 构成不符+无测试
  assert.equal(validateSmallPR(goodPR({ provenance: undefined })).verdict, 'block'); // 自报 diff
  assert.equal(validateSmallPR(goodPR({ files: [{ path: 'x', additions: -9999, deletions: 0, kind: 'code' },
    { path: 'y', additions: 500, deletions: 0, kind: 'code' }] })).verdict, 'block'); // 负数抵消
  assert.equal(validateSmallPR(goodPR({ concerns: NaN })).verdict, 'block');
  assert.equal(validateSmallPR(goodPR({ branchCreatedAt: undefined })).verdict, 'block');
  assert.equal(validateSmallPR(goodPR({ exceptionCategory: 'whatever' })).verdict, 'block'); // 未知类别
  assert.equal(validateSmallPR(goodPR({ hasTests: false })).verdict, 'block');
  assert.equal(validateSmallPR(goodPR({ hasTests: false,
    testWaiver: { approvedBy: 'test-gate', reason: '纯配置', at: NOW } })).verdict, 'pass'); // 显式 waiver
});

test('小PR: >400行/多concern/缺描述 block；201-400须不可拆理由；双时钟不误判', () => {
  assert.equal(validateSmallPR(goodPR({ files: [{ path: 'x', additions: 401, deletions: 0, kind: 'code' }] })).verdict, 'block');
  assert.equal(validateSmallPR(goodPR({ concerns: 2 })).verdict, 'block');
  assert.equal(validateSmallPR(goodPR({ description: { why: 'x' } })).verdict, 'block');
  const mid = [{ path: 'x', additions: 300, deletions: 0, kind: 'code' }];
  assert.equal(validateSmallPR(goodPR({ files: mid })).verdict, 'block');
  assert.equal(validateSmallPR(goodPR({ files: mid, unsplittableReason: '校验器六类同表' })).verdict, 'warn');
  const r = validateSmallPR(goodPR({ branchCreatedAt: NOW - 5 * 86400000, mergeableAt: NOW - 4 * 86400000 }));
  assert.equal(r.verdict, 'pass'); assert.equal(r.approvalWaitDays, 4);
});

test('并行检查: 五车道同波墙钟9.5；空车道/重复id/负预算/缺必需车道不达标', () => {
  const plan = planParallelChecks(config.ci.lanes);
  assert.equal(plan.waves.length, 1); assert.equal(plan.wallClockMin, 9.5);
  assert.equal(plan.withinBudget, true); assert.equal(plan.longestLane, 'L4-docker-slim');
  assert.throws(() => planParallelChecks([]), /非空/);
  assert.throws(() => planParallelChecks([{ id: 'a', budgetMin: 1 }, { id: 'a', budgetMin: 2 }]), /唯一/);
  assert.throws(() => planParallelChecks([{ id: 'a', budgetMin: -1 }]), /正数/);
  const missing = planParallelChecks(config.ci.lanes.filter(l => l.id !== 'L4-docker-slim'));
  assert.equal(missing.withinBudget, false); assert.deepEqual(missing.missingRequired, ['L4-docker-slim']);
  assert.throws(() => planParallelChecks([{ id: 'a', budgetMin: 1, dependsOn: ['b'] },
                                          { id: 'b', budgetMin: 1, dependsOn: ['a'] }]), /成环/);
});

test('CI判定(#818 B9/#819 B6): skipped/neutral/stale 非绿不派返工，未触发不派返工', () => {
  for (const s of ['not_triggered', 'queued', 'in_progress'])
    assert.equal(classifyCheckRun({ status: s }).dispatchRework, false);
  assert.equal(classifyCheckRun(null).state, 'not_triggered');
  const fail = classifyCheckRun({ status: 'completed', conclusion: 'failure' });
  assert.equal(fail.dispatchRework, true); assert.equal(fail.green, false);
  for (const c of ['skipped', 'neutral', 'stale', 'cancelled', 'timed_out', 'action_required']) {
    const r = classifyCheckRun({ status: 'completed', conclusion: c });
    assert.equal(r.dispatchRework, false, c); assert.equal(r.green, false, c);
  }
  // 裸布尔不再是证明（#842/#843 T1）；证明对象才绿，无条件车道永不绿
  assert.equal(classifyCheckRun({ status: 'completed', conclusion: 'skipped', pathIrrelevantProven: true }).green, false);
  const proof = { source: 'changed_areas', area: 'frontend', changesEvidenceUrl: 'https://example.invalid/changes', headSha: 'sha-a' };
  assert.equal(classifyCheckRun({ name: 'L1-frontend', status: 'completed', conclusion: 'skipped', headSha: 'sha-a', pathIrrelevantProof: proof }).green, true);
  assert.equal(classifyCheckRun({ name: 'L0-meta', status: 'completed', conclusion: 'skipped', headSha: 'sha-a',
    pathIrrelevantProof: { ...proof, area: 'meta' } }).green, false);
  assert.equal(classifyCheckRun({ name: 'L1-frontend', status: 'completed', conclusion: 'skipped', headSha: 'sha-a',
    pathIrrelevantProof: { ...proof, area: 'rust' } }).green, false); // area与车道不符
  assert.equal(classifyCheckRun({ status: 'completed', conclusion: 'success' }).green, true);
  assert.equal(classifyCheckRun({ status: 'completed', conclusion: 'weird' }).green, false);
});

test('评审(#818 B1/#819 B3): 空评审/缺证据不可集成，门禁角色阻塞，降级受控', () => {
  assert.equal(routeReview([]).canIntegrate, false);               // 根本没评审过
  assert.equal(routeReview([], EVIDENCE).canIntegrate, true);      // 四车道证据齐
  assert.equal(routeReview([{ kind: 'security-boundary', severity: 'block', source: 'security-gate' }], EVIDENCE).canIntegrate, false);
  assert.equal(routeReview([{ kind: 'security-boundary', severity: 'block', source: 'ai' }], EVIDENCE).canIntegrate, false); // AI阻塞待门禁处置
  assert.equal(routeReview([{ kind: 'design-tradeoff', severity: 'nit', source: 'ai' }], EVIDENCE).canIntegrate, true);  // AI nit advisory 不挡
  assert.equal(routeReview([{ kind: 'x', severity: 'critical', source: 'human' }], EVIDENCE).canIntegrate, false);
  assert.equal(routeReview([{ kind: 'secret-scan', severity: 'nit', source: 'auto' }], EVIDENCE).canIntegrate, false); // 密钥finding标nit
  assert.equal(routeReview([{ kind: 'secret-scan', severity: 'nit', source: 'auto',
    downgradedFrom: 'block', downgradedByRole: 'security', downgradeReason: '测试夹具假密钥' }], EVIDENCE).canIntegrate, true);
  assert.equal(routeReview([{ kind: 'lint', severity: 'nit', source: 'auto' }], EVIDENCE).nitBlocksIntegration, false);
});

test('红线闸(#819 B4): 未知动作默认拒绝，布尔批准无效，绑定批准才放行', () => {
  for (const a of ['merge', 'MERGE_MAIN', 'release', 'deploy', null, '', 'whatever'])
    assert.equal(redlineGate(a).allowed, false, String(a));
  assert.equal(redlineGate('merge_main', { commanderApproved: true }).allowed, false); // 布尔自报
  assert.equal(redlineGate('run_checks').allowed, true);
  assert.equal(redlineGate('merge_main', { approval: APPROVAL(), prId: 'M0-3', headSha: 'sha-m03', now: NOW }).allowed, true);
  assert.equal(redlineGate('merge_main', { approval: APPROVAL(), prId: 'M0-3', headSha: 'new-sha', now: NOW }).allowed, false);
  assert.equal(redlineGate('merge_main', { approval: APPROVAL(), prId: 'M0-3', headSha: 'sha-m03', now: NOW + 7200000 }).allowed, false); // 过期
});

const REQUIRED_CHECKS = ['L0-meta', 'L1-frontend', 'L2-rust', 'L3-security', 'L4-docker-slim'];
const GREEN_CHECKS = (sha, combo = 'combo-1') => REQUIRED_CHECKS.map(name =>
  ({ name, status: 'completed', conclusion: 'success', required: true, headSha: sha, combinationSha: combo }));
const GREEN_EVIDENCE = sha => ({ actor: 'integration', evidenceUrl: 'https://example.invalid/ci',
  combinationSha: 'combo-1', headSha: sha, testsGreen: true, codeReviewDone: true, securityReviewDone: true,
  reviewBlockers: 0, securityBlockers: 0, checks: GREEN_CHECKS(sha) });

test('集成队列(#818 B1/B2): 无证据finish不放行、乱序approve拒绝、SHA失效回队', () => {
  const q = new IntegrationQueue();
  q.enqueue({ requirementId: 809, stage: 'dev', prId: 'A', headSha: 'sha-a' }, NOW);
  q.enqueue({ requirementId: 809, stage: 'dev', prId: 'B', headSha: 'sha-b' }, NOW);
  assert.equal(q.enqueue({ requirementId: 809, stage: 'dev', prId: 'A', headSha: 'sha-a' }, NOW).accepted, false);
  q.startNext(NOW);
  assert.equal(q.finish('A', { checksGreen: true }, NOW).ok, false); // 自填布尔无证据
  assert.equal(q.finish('A', GREEN_EVIDENCE('sha-a'), NOW).state, 'mergeable_awaiting_approval');
  q.startNext(NOW);
  assert.deepEqual(q.current().combination.aheadPrIds, ['A']);
  q.finish('B', GREEN_EVIDENCE('sha-b'), NOW);
  const approvalB = { actor: 'commander', scope: { action: 'merge_main', prId: 'B', headSha: 'sha-b' },
    at: NOW, expiresAt: NOW + 3600000, evidenceUrl: 'https://example.invalid/d' };
  assert.equal(q.approve('B', { approval: approvalB, headSha: 'sha-b', now: NOW }).ok, false); // 乱序
  const approvalA = { ...approvalB, scope: { action: 'merge_main', prId: 'A', headSha: 'sha-a' } };
  assert.equal(q.approve('A', { approval: approvalA, headSha: 'sha-a', now: NOW + 60000 }).state, 'approved');
  assert.equal(q.approve('B', { approval: approvalB, headSha: 'sha-b', now: NOW + 120000 }).ok, true);
  // SHA 变化失效
  const q2 = new IntegrationQueue();
  q2.enqueue({ requirementId: 809, stage: 'dev', prId: 'C', headSha: 'sha-c' }, NOW);
  q2.startNext(NOW); q2.finish('C', GREEN_EVIDENCE('sha-c'), NOW);
  assert.equal(q2.invalidate('C', { newHeadSha: 'sha-c2', actor: 'webhook' }, NOW).state, 'queued');
});

test('集成队列: 红移出回作者、后方重测、去重键定位', () => {
  const q = new IntegrationQueue();
  q.enqueue({ requirementId: 809, stage: 'dev', prId: 'B2-1', headSha: 's1' }, NOW);
  q.enqueue({ requirementId: 809, stage: 'dev', prId: 'M0-4', headSha: 's2' }, NOW);
  q.startNext(NOW);
  const red = q.finish('809:dev:B2-1', { ...GREEN_EVIDENCE('s1'),
    checks: GREEN_CHECKS('s1').map(c => c.name === 'L2-rust' ? { ...c, conclusion: 'failure' } : c) }, NOW);
  assert.equal(red.state, 'removed'); assert.deepEqual(red.retestBehind, ['M0-4']);
});

test('flaky(#818 B7/#819 B5): 重登记拒绝、续期一次双确认、出口API、到期恢复阻塞', () => {
  const f = new FlakyRegistry();
  const reg = { owner: '测试工程师', issue: '#1', evidenceUrl: 'https://example.invalid/flaky', now: NOW };
  assert.equal(f.register('t1', { owner: 'x' }).ok, false); // 无证据
  assert.equal(f.register('sec-test', { ...reg, category: 'security' }).ok, false); // 安全类禁隔离
  assert.equal(f.register('t1', reg).ok, true);
  assert.equal(f.register('t1', { ...reg, owner: 'y', now: NOW + 6 * 86400000 }).ok, false); // 不重置期限
  assert.equal(f.renew('t1', { approvedBySecurity: 's', reason: 'r', now: NOW }).ok, false); // 缺测试确认
  assert.equal(f.renew('t1', { approvedBySecurity: 's', approvedByTest: 't', reason: 'r', now: NOW }).ok, true);
  assert.equal(f.renew('t1', { approvedBySecurity: 's', approvedByTest: 't', reason: 'r', now: NOW }).ok, false); // 仅一次
  assert.equal(f.resolve('t1', { outcome: 'fixed', evidenceUrl: 'e', consecutivePasses: 5 }).ok, false);
  assert.equal(f.resolve('t1', { outcome: 'fixed', evidenceUrl: 'e', consecutivePasses: 20 }).ok, false); // #2392 f4 旧口径拒绝
  assert.equal(f.resolve('t1', { outcome: 'fixed', evidenceUrl: 'e', consecutivePasses: 49 }).ok, false);
  assert.equal(f.resolve('t1', { outcome: 'fixed', evidenceUrl: 'e', greenDays: 2 }).ok, false);
  assert.equal(f.resolve('t1', { outcome: 'fixed', evidenceUrl: 'e', consecutivePasses: 50, failuresInWindow: 1 }).ok, false);
  assert.equal(f.resolve('t1', { outcome: 'fixed', evidenceUrl: 'e', greenDays: 3 }).ok, true); // 全绿满3天可退出
  assert.equal(f.register('t1', reg).ok, true);
  assert.equal(f.resolve('t1', { outcome: 'fixed', evidenceUrl: 'e', consecutivePasses: 50 }).ok, true);
  for (let i = 2; i <= 6; i++) f.register(`t${i}`, reg);
  assert.equal(f.register('t7', reg).ok, false); // cap=5，第6项拒绝
  assert.equal(f.gateStatus(NOW + 8 * 86400000).blocking, true); // 到期恢复阻塞
  assert.equal(f.recordRun('t2', { passed: true, retriesUsed: 2 }).ok, false);
  assert.equal(f.recordRun('t2', { passed: true, retriesUsed: 1 }).passedOnRetryTotal, 1);
});

test('时延(#817/#818 B6): percentile_cont插值、ready->delivered、样本不足targetMet=null', () => {
  assert.equal(percentile([0, 10], 50), 5);            // 线性插值，非最近秩
  assert.equal(percentile([1, 2, 3, 4], 90), 3.7);
  const rec = { readyAt: 0, firstRequiredCheckStartedAt: 60000, checksPassedAt: 600000,
    firstReviewAt: 120000, approvedAt: 900000, mergeQueueEnteredAt: 900000,
    mergedAt: 960000, postMergeCiPassedAt: 1200000, deliveredAt: 1260000 };
  const seg = latencySegments(rec);
  assert.equal(seg.totalS, 1260); assert.equal(seg.queueS, 60); assert.equal(seg.reviewS, 900);
  assert.equal(seg.bottleneck, 'review');              // 检查与评审并行，分段可重叠不相加
  const small = latencyReport([rec], [rec, rec]);
  assert.equal(small.targetMet, null); assert.equal(small.current.p50S, null); // n<5 只列原始值
  const cur = Array.from({ length: 20 }, () => rec);
  const base = Array.from({ length: 20 }, () => ({ ...rec, deliveredAt: 2520000 }));
  const rep = latencyReport(cur, base);
  assert.equal(rep.current.p50S, 1260); assert.equal(rep.current.p90S, 1260);
  assert.equal(rep.p50ChangePct, -50); assert.equal(rep.targetMet, true);
  assert.equal(latencySegments({ wasDraft: true, prOpenedAt: 0, deliveredAt: 1000 }).totalS, null); // Draft未Ready不计时
});

test('状态派生(#819 B6): CI红覆盖可合标签；待命/排队单源', () => {
  assert.equal(deriveStatus({}).label, '待命');
  assert.equal(deriveStatus({ queueEntry: { state: 'queued' } }).label, '排队集成');
  const masked = deriveStatus({ queueEntry: { state: 'mergeable_awaiting_approval' },
    checkRun: { status: 'completed', conclusion: 'failure' } });
  assert.equal(masked.label, '真失败'); assert.equal(masked.blocking, true);
  assert.equal(deriveStatus({ queueEntry: { state: 'mergeable_awaiting_approval' },
    checkRun: { status: 'completed', conclusion: 'success' } }).label, '可合·待长官批');
});

test('配置一致性: JSON与引擎默认同口径（车道/flaky/时延/红线）', () => {
  assert.equal(config.version, 4);
  assert.deepEqual(config.ci.lanes.map(l => [l.id, l.budgetMin]),
    [['L0-meta', 1], ['L1-frontend', 3], ['L2-rust', 6], ['L3-security', 3], ['L4-docker-slim', 8]]);
  assert.equal(config.flaky.fixDeadlineDays, 7); assert.equal(config.flaky.quarantineCap, 5);
  assert.equal(config.flaky.fixedMinConsecutivePasses, 50); assert.equal(config.flaky.fixedMinGreenDays, 3);
  assert.equal(config.latency.contractVersion, 'latency-v1.0');
  assert.equal(config.redlines.length, 6);
  assert.equal(config.featureFlag.default, false);
  assert.deepEqual(config.ci.requiredCheckNames, REQUIRED_CHECKS);
  assert.deepEqual(config.ci.unconditionalCheckNames, ['L0-meta']);
  assert.deepEqual(config.ci.conditionalCheckNames, REQUIRED_CHECKS.slice(1));
  assert.deepEqual(config.flaky.categories, ['general', 'security', 'auth', 'ui', 'integration', 'unit', 'performance']);
});

test('必需集完整性(#835 R1/#836 S1): 挑报/降级/缺车道/重名/未知/SHA不符全留槽不放行', () => {
  const attempt = checks => {
    const q = new IntegrationQueue();
    q.enqueue({ requirementId: 809, stage: 'dev', prId: 'A', headSha: 'sha-a' }, NOW);
    q.startNext(NOW);
    return q.finish('A', { ...GREEN_EVIDENCE('sha-a'), checks }, NOW);
  };
  // 评审复现原样：一条假检查 required:false
  assert.equal(attempt([{ name: 'fake', status: 'completed', conclusion: 'success', required: false }]).ok, false);
  assert.equal(attempt([{ name: 'only', status: 'completed', conclusion: 'success' }]).ok, false); // 只报1项
  assert.equal(attempt(GREEN_CHECKS('sha-a').filter(c => c.name !== 'L3-security')).ok, false);    // 漏 security
  assert.equal(attempt(GREEN_CHECKS('sha-a').map(c => c.name === 'L3-security' ? { ...c, required: false } : c)).ok, false); // 降级
  assert.equal(attempt([...GREEN_CHECKS('sha-a').slice(0, 4), GREEN_CHECKS('sha-a')[0]]).ok, false); // 重名凑数
  assert.equal(attempt([...GREEN_CHECKS('sha-a'), { name: 'extra', status: 'completed', conclusion: 'success', headSha: 'sha-a', combinationSha: 'combo-1' }]).ok, false); // 未知
  assert.equal(attempt(GREEN_CHECKS('old-sha')).ok, false);                                        // check绑旧SHA
  assert.equal(attempt(GREEN_CHECKS('sha-a', 'other-combo')).ok, false);                            // 组合SHA不符
  const ok = attempt(GREEN_CHECKS('sha-a'));
  assert.equal(ok.ok, true); assert.equal(ok.state, 'mergeable_awaiting_approval');
  // 留槽可补证据恢复（不误杀）
  const q = new IntegrationQueue();
  q.enqueue({ requirementId: 809, stage: 'dev', prId: 'A', headSha: 'sha-a' }, NOW);
  q.startNext(NOW);
  assert.equal(q.finish('A', { ...GREEN_EVIDENCE('sha-a'), checks: [] }, NOW).blocked, true);
  assert.equal(q.finish('A', GREEN_EVIDENCE('sha-a'), NOW).ok, true);
});

test('组合失效(#835 R2): 前方invalidate后后方integrating回队，旧组合不得finish/approve', () => {
  const q = new IntegrationQueue();
  q.enqueue({ requirementId: 809, stage: 'dev', prId: 'A', headSha: 'a1' }, NOW);
  q.enqueue({ requirementId: 809, stage: 'dev', prId: 'B', headSha: 'b1' }, NOW);
  q.startNext(NOW); q.finish('A', GREEN_EVIDENCE('a1'), NOW);
  q.startNext(NOW);
  assert.deepEqual(q.current().combination.ahead, [{ prId: 'A', headSha: 'a1' }]);
  const inv = q.invalidate('A', { newHeadSha: 'a2', actor: 'webhook' }, NOW);
  assert.deepEqual(inv.retestBehind, ['B']);
  assert.equal(q.current(), null);                       // B 不再 integrating
  assert.equal(q.finish('B', GREEN_EVIDENCE('b1'), NOW).ok, false); // 旧组合 finish 拒绝
  // A 以 a2 重跑可合并批准后，B 须基于新组合重测才能批准
  q.startNext(NOW); q.finish('A', GREEN_EVIDENCE('a2'), NOW);
  const approvalA = { actor: 'commander', scope: { action: 'merge_main', prId: 'A', headSha: 'a2' },
    at: NOW, expiresAt: NOW + 3600000, evidenceUrl: 'https://example.invalid/d' };
  assert.equal(q.approve('A', { approval: approvalA, headSha: 'a2', now: NOW }).ok, true);
  const approvalB = { ...approvalA, scope: { action: 'merge_main', prId: 'B', headSha: 'b1' } };
  assert.equal(q.approve('B', { approval: approvalB, headSha: 'b1', now: NOW }).ok, false); // 未重测
  q.startNext(NOW); q.finish('B', GREEN_EVIDENCE('b1'), NOW);
  assert.equal(q.approve('B', { approval: approvalB, headSha: 'b1', now: NOW }).ok, true);
});

test('AI阻塞处置(#836 S3): 换名kind同样待处置，门禁驳回才放行、确认则阻塞', () => {
  for (const kind of ['auth-bypass', 'privilege-escalation', 'credential-leak', 'whatever'])
    assert.equal(routeReview([{ kind, severity: 'block', source: 'ai' }], EVIDENCE).canIntegrate, false, kind);
  const dismissed = { kind: 'auth-bypass', severity: 'block', source: 'ai',
    disposition: { byRole: 'security-gate', decision: 'dismissed', reason: '已核为测试夹具', at: NOW } };
  assert.equal(routeReview([dismissed], EVIDENCE).canIntegrate, true);
  const confirmed = { ...dismissed, disposition: { byRole: 'security-gate', decision: 'confirmed', reason: '真绕过', at: NOW } };
  assert.equal(routeReview([confirmed], EVIDENCE).canIntegrate, false);
  const fakeDismiss = { ...dismissed, disposition: { byRole: 'ai', decision: 'dismissed', reason: 'x', at: NOW } };
  assert.equal(routeReview([fakeDismiss], EVIDENCE).canIntegrate, false); // AI不能自处置
});

test('flaky类别封闭枚举(#835 R4): Security/authentication/未知全拒，归一化存储', () => {
  const f = new FlakyRegistry();
  const reg = { owner: 'o', issue: '#1', evidenceUrl: 'https://example.invalid/e', now: NOW };
  assert.equal(f.register('s1', { ...reg, category: 'Security' }).ok, false);
  assert.equal(f.register('s2', { ...reg, category: ' SECURITY ' }).ok, false);
  assert.equal(f.register('s3', { ...reg, category: 'authentication' }).ok, false);
  assert.equal(f.register('s4', { ...reg, category: 'whatever' }).ok, false);
  assert.equal(f.register('s5', { ...reg, category: 'security', securityApprovedBy: 'security-gate' }).ok, true);
  const ok = f.register('u1', { ...reg, category: ' UI ' });
  assert.equal(ok.ok, true); assert.equal(ok.entry.category, 'ui');
});

test('时延偏序(#835 R5): 评审先于检查全绿合法，真倒挂才违规', () => {
  const parallel = latencySegments({ readyAt: 0, firstRequiredCheckStartedAt: 1000,
    approvedAt: 2000, checksPassedAt: 5000, mergedAt: 6000, deliveredAt: 7000 });
  assert.equal(parallel.monotonic, true);
  assert.deepEqual(parallel.violations, []);
  assert.equal(parallel.bottleneck, 'checks');
  const bad = latencySegments({ readyAt: 0, approvedAt: 5000, mergedAt: 4000, deliveredAt: 7000 });
  assert.equal(bad.monotonic, false);
  assert.ok(bad.violations.some(v => v.includes('mergedAt')));
});

test('全skipped不得可合(#842/#843 T1): 全跳过/L0跳过/无证明对象留槽，docs-only合法流可合', () => {
  const AREAS = { 'L1-frontend': 'frontend', 'L2-rust': 'rust', 'L3-security': 'security', 'L4-docker-slim': 'container' };
  const skipped = (name, withProof) => ({ name, status: 'completed', conclusion: 'skipped', required: true,
    headSha: 'sha-a', combinationSha: 'combo-1', pathIrrelevantProven: true,
    ...(withProof && AREAS[name] ? { pathIrrelevantProof: { source: 'changed_areas', area: AREAS[name],
      changesEvidenceUrl: 'https://example.invalid/changes/1', headSha: 'sha-a' } } : {}) });
  const attempt = checks => {
    const q = new IntegrationQueue();
    q.enqueue({ requirementId: 809, stage: 'dev', prId: 'A', headSha: 'sha-a' }, NOW);
    q.startNext(NOW);
    return { q, r: q.finish('A', { ...GREEN_EVIDENCE('sha-a'), checks }, NOW) };
  };
  // 评审复现原样：五车道全 skipped + 裸布尔
  let { q, r } = attempt(REQUIRED_CHECKS.map(n => skipped(n, false)));
  assert.equal(r.ok, false); assert.equal(r.state, 'integrating'); // 留槽不放行
  assert.equal(q.current()?.prId, 'A');
  // 全 skipped 即使条件车道带证明，L0 无条件跳过仍拒
  ({ r } = attempt(REQUIRED_CHECKS.map(n => skipped(n, true))));
  assert.equal(r.ok, false);
  assert.ok(r.reasons.some(x => x.includes('L0-meta')));
  // 仅 L0 skipped、其余 success
  ({ r } = attempt(GREEN_CHECKS('sha-a').map(c => c.name === 'L0-meta' ? skipped('L0-meta', true) : c)));
  assert.equal(r.ok, false);
  // 条件车道 skipped 无证明对象 / 证明 area 不符 / 证明绑旧 SHA
  ({ r } = attempt(GREEN_CHECKS('sha-a').map(c => c.name === 'L1-frontend' ? skipped('L1-frontend', false) : c)));
  assert.equal(r.ok, false);
  const badArea = skipped('L1-frontend', true); badArea.pathIrrelevantProof.area = 'rust';
  ({ r } = attempt(GREEN_CHECKS('sha-a').map(c => c.name === 'L1-frontend' ? badArea : c)));
  assert.equal(r.ok, false);
  const staleProof = skipped('L1-frontend', true); staleProof.pathIrrelevantProof.headSha = 'old-sha';
  ({ r } = attempt(GREEN_CHECKS('sha-a').map(c => c.name === 'L1-frontend' ? staleProof : c)));
  assert.equal(r.ok, false);
  // 合法 docs-only：L0 success + 条件车道带证明 skipped => 可合（防误杀）
  ({ r } = attempt(REQUIRED_CHECKS.map(n => n === 'L0-meta'
    ? GREEN_CHECKS('sha-a')[0] : skipped(n, true))));
  assert.equal(r.ok, true); assert.equal(r.state, 'mergeable_awaiting_approval');
  // 非终态检查留槽等待，不移出（Nit）
  const waiting = attempt(GREEN_CHECKS('sha-a').map(c => c.name === 'L2-rust'
    ? { ...c, status: 'in_progress', conclusion: undefined } : c));
  assert.equal(waiting.r.ok, false); assert.equal(waiting.r.waiting, true);
  assert.equal(waiting.q.current()?.prId, 'A');
  assert.equal(waiting.q.finish('A', GREEN_EVIDENCE('sha-a'), NOW).ok, true); // 终态后可恢复
});

test('状态派生(#843 T3): queued/running/not_triggered 覆盖可合标签', () => {
  for (const status of ['queued', 'in_progress', 'not_triggered']) {
    const d = deriveStatus({ queueEntry: { state: 'mergeable_awaiting_approval' }, checkRun: { status } });
    assert.notEqual(d.label, '可合·待长官批', status);
    assert.equal(d.blocking, true, status);
    assert.equal(d.dispatchRework, false, status); // 未触发/排队不派返工口径不变
  }
  // success / 带证明的条件 skipped 才允许显示可合
  assert.equal(deriveStatus({ queueEntry: { state: 'mergeable_awaiting_approval' },
    checkRun: { status: 'completed', conclusion: 'success' } }).label, '可合·待长官批');
  assert.equal(deriveStatus({ queueEntry: { state: 'mergeable_awaiting_approval' },
    checkRun: { name: 'L1-frontend', status: 'completed', conclusion: 'skipped', headSha: 's',
      pathIrrelevantProof: { source: 'changed_areas', area: 'frontend',
        changesEvidenceUrl: 'https://example.invalid/c', headSha: 's' } } }).label, '可合·待长官批');
  assert.equal(deriveStatus({ queueEntry: { state: 'mergeable_awaiting_approval' },
    checkRun: { status: 'completed', conclusion: 'skipped', pathIrrelevantProven: true } }).blocking, true);
});

test('评审输入(#843 T4): findings 非数组 fail-open 关闭', () => {
  for (const bad of [null, undefined, 'x', {}, 0]) {
    const r = routeReview(bad, EVIDENCE);
    assert.equal(r.canIntegrate, false, String(bad));
    assert.equal(r.invalidInput, true, String(bad));
  }
  assert.equal(routeReview([], EVIDENCE).canIntegrate, true); // 空数组=已评审无阻塞
  assert.equal(routeReview([null], EVIDENCE).canIntegrate, false); // 非对象元素计阻塞不崩
  // 未来签发的批准无效（Nit）
  assert.equal(redlineGate('merge_main', { approval: APPROVAL({ at: NOW + 60000 }),
    prId: 'M0-3', headSha: 'sha-m03', now: NOW }).allowed, false);
});

test('展示面判绿(#820 Nit-1/#857): 无name/未知车道/area不符/非https证据 skipped 永不绿', () => {
  const proof = { source: 'changed_areas', area: 'frontend',
    changesEvidenceUrl: 'https://example.invalid/c', headSha: 's' };
  const skipped = over => classifyCheckRun({ status: 'completed', conclusion: 'skipped', headSha: 's', ...over });
  assert.equal(skipped({ pathIrrelevantProof: proof }).green, false); // 无 name
  assert.equal(skipped({ name: 'L9-unknown', pathIrrelevantProof: proof }).green, false); // 未知车道
  assert.equal(skipped({ name: 'L0-meta', pathIrrelevantProof: proof }).green, false); // 无条件车道
  assert.equal(skipped({ name: 'L1-frontend',
    pathIrrelevantProof: { ...proof, area: 'rust' } }).green, false); // area 与车道不符
  assert.equal(skipped({ name: 'L1-frontend',
    pathIrrelevantProof: { ...proof, area: 'whatever' } }).green, false); // area 不在 checkAreaMap
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'http://example.invalid/c', 'not-a-url'])
    assert.equal(skipped({ name: 'L1-frontend',
      pathIrrelevantProof: { ...proof, changesEvidenceUrl: bad } }).green, false, bad);
  assert.equal(skipped({ name: 'L1-frontend', headSha: undefined,
    pathIrrelevantProof: proof }).green, false); // check 未绑 SHA
  assert.equal(skipped({ name: 'L1-frontend', pathIrrelevantProof: proof }).green, true); // 合法证明仍绿
  // deriveStatus 展示面同口径：无 name skipped 覆盖可合标签
  const d = deriveStatus({ queueEntry: { state: 'mergeable_awaiting_approval' },
    checkRun: { status: 'completed', conclusion: 'skipped', headSha: 's', pathIrrelevantProof: proof } });
  assert.notEqual(d.label, '可合·待长官批'); assert.equal(d.blocking, true);
  // 证据链接转义
  assert.equal(safeEvidenceLink('javascript:alert(1)'), null);
  assert.equal(safeEvidenceLink('https://example.invalid/?a="><script>'),
    'https://example.invalid/?a=&quot;&gt;&lt;script&gt;');
  assert.equal(escapeHtml('<a href="x">\''), '&lt;a href=&quot;x&quot;&gt;&#39;');
});

test('snapshot/toViewModel 补测(#820 Nit-3/#857): 单源视图与队列快照口径', () => {
  const q = new IntegrationQueue();
  assert.deepEqual(q.snapshot(NOW), []);
  assert.equal(q.enqueue({ requirementId: 857, stage: 'development', prId: 'PR-A', headSha: 'sha-a' }, NOW).accepted, true);
  assert.equal(q.enqueue({ requirementId: 857, stage: 'development', prId: 'PR-B', headSha: 'sha-b' }, NOW).accepted, true);
  const snap = q.snapshot(NOW + 120000);
  assert.equal(snap.length, 2);
  assert.deepEqual(snap.map(s => [s.prId, s.state, s.queuedPosition]), [['PR-A', 'queued', 1], ['PR-B', 'queued', 2]]);
  assert.equal(snap[0].queuedMin, 2); assert.equal(snap[0].approvalWaitMin, 0);
  assert.equal(snap[0].needsRetest, false); assert.equal(snap[0].combination, null);
  const flaky = new FlakyRegistry();
  const vm = toViewModel({ queue: q, latency: latencyReport([], []), flaky, now: NOW });
  assert.equal(vm.generatedAt, new Date(NOW).toISOString());
  assert.equal(vm.queue.length, 2);
  assert.equal(vm.latency.targetMet, null); // 样本不足不冒充达标
  assert.deepEqual([vm.flaky.blocking, vm.flaky.quarantined, vm.flaky.cap], [false, 0, 5]);
  assert.deepEqual(toViewModel({ now: NOW }), { generatedAt: new Date(NOW).toISOString(),
    queue: [], latency: null, flaky: null });
});
