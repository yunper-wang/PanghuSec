// 程序开发空间新流程引擎（需求 #809 / 子任务 #815，返工 #834/#841/#848）
// 纯函数 + 单一串行队列类，零依赖，可直接嵌入空间后端（Node >=18）。
// 设计依据：#812 PRD、#813 设计文档（D1-D7 定版）、#814 重排台账、#817 时延契约 v1.0。
// 返工原则（#818/#819 门禁）：一切判定 fail-closed——缺证据/未知枚举/自报字段一律不放行；
// 状态只能由真实事件派生，禁止手填「已绿/已合」；本引擎永远不执行推送/合并/发布，
// 队列终点是「可合（待长官批）」，批准后状态为 approved（≠已交付，交付以合并后 CI 绿+产物可得为准）。

export const DEFAULT_CONFIG = Object.freeze({
  smallPr: {
    targetEffectiveLines: 200,
    targetFiles: 10,
    explainUpToLines: 400,
    branchAgeTargetDays: 1,
    branchAgeHardDays: 2,
    exceptionCategories: ['generated_bundle', 'mechanical_rename', 'deletion_only'],
    exceptionMinShare: 0.8,          // 例外类别对应文件占比下限（防标签滥用，#818 B5）
    requiredDescriptionSections: ['why', 'what', 'verify', 'issue', 'risk_rollback'],
  },
  ci: {
    wallClockP50BudgetMin: 10, queueBudgetMin: 1, summaryBudgetMin: 0.5,
    requiredLaneIds: ['L0-meta', 'L1-frontend', 'L2-rust', 'L3-security', 'L4-docker-slim'],
    // finish 必需检查名单由 config 定版（#835 R1/#836 S1）：调用方不得自报/降级/挑报，
    // 逐名齐备、每项 required 且绿、且绑定 headSha+combinationSha 才可合。
    requiredCheckNames: ['L0-meta', 'L1-frontend', 'L2-rust', 'L3-security', 'L4-docker-slim'],
    // 无条件/条件拆分（#842/#843 T1）：L0-meta（含无条件 secret-scan/meta/flaky，#836 S2）
    // 每 PR 必跑，必须 conclusion=success，skipped 永不绿；条件车道 skipped 须带
    // 系统签发的路径无关证明对象（见 validatePathIrrelevantProof），裸布尔不算证明。
    unconditionalCheckNames: ['L0-meta'],
    conditionalCheckNames: ['L1-frontend', 'L2-rust', 'L3-security', 'L4-docker-slim'],
    // 条件车道 -> changed_areas 区域名，证明对象 area 必须与之相符
    checkAreaMap: { 'L1-frontend': 'frontend', 'L2-rust': 'rust', 'L3-security': 'security', 'L4-docker-slim': 'container' },
    lanes: [
      { id: 'L0-meta', budgetMin: 1, dependsOn: [] },
      { id: 'L1-frontend', budgetMin: 3, dependsOn: [] },
      { id: 'L2-rust', budgetMin: 6, dependsOn: [] },
      { id: 'L3-security', budgetMin: 3, dependsOn: [] },
      { id: 'L4-docker-slim', budgetMin: 8, dependsOn: [] },
    ],
  },
  // flaky 统一定版（#933 设计 2.6，#2392 f4 对齐）：cap=5、期限 7 天、续期仅一次且安全+测试双确认、退出连续 50 次或全绿满 3 天
  flaky: { maxRetries: 1, quarantineCap: 5, fixDeadlineDays: 7, maxRenewals: 1, fixedMinConsecutivePasses: 50, fixedMinGreenDays: 3,
           // 封闭枚举（#835 R4）：归一化小写后不在表内直接拒绝，同义词/改写法不得绕安全类禁隔离
           categories: ['general', 'security', 'auth', 'ui', 'integration', 'unit', 'performance'],
           forbiddenCategories: ['security', 'auth'] },
  review: {
    mechanicalChecks: ['format', 'lint', 'typecheck', 'unit-tests', 'coverage',
      'static-scan', 'secret-scan', 'dependency-scan', 'pr-description', 'pr-size', 'issue-link'],
    humanOnly: ['design-tradeoff', 'business-correctness', 'security-boundary', 'test-adequacy'],
    requiredLanes: ['codeReview', 'securityReview', 'tests', 'autoChecks'],
  },
  redline: {
    actions: ['push', 'merge_main', 'publish', 'tag', 'push_image', 'spend', 'bind_card', 'writeback_device'],
    aliases: { merge: 'merge_main', release: 'publish', deploy: 'publish' },
    safeActions: ['run_checks', 'read', 'plan', 'enqueue', 'review', 'comment'],
  },
  // 时延契约唯一口径（#817 v1.0，#818 B6）：ready_at→delivered_at、percentile_cont 线性插值、
  // 分段可重叠不相加、样本门槛 n<5 只列原始值 / 5≤n<20 只报 P50 / n≥20 报 P90、时区 Asia/Shanghai 展示
  latency: { contractVersion: 'latency-v1.0', timezone: 'Asia/Shanghai', targetP50ChangePct: -30, minSampleForTarget: 10 },
});

const DAY = 86400000;
const issue = (code, severity, message) => ({ code, severity, message }); // severity: block|warn
const isNonNegInt = v => Number.isInteger(v) && v >= 0;
const isFiniteNum = v => typeof v === 'number' && Number.isFinite(v);
const nonEmpty = v => typeof v === 'string' && v.trim().length > 0;

// ---------- 1. 小 PR 规则校验 ----------
// file: {path, additions, deletions, kind: 'code'|'generated'|'lockfile'|'deleted'|'moved'|'docs'|'test'}
// 文件 kind/行数必须由服务端 diff 计算（pr.provenance.source==='server-diff' + headSha），作者自报不采信（#819 B3）。
const FILE_KINDS = ['code', 'generated', 'lockfile', 'deleted', 'moved', 'docs', 'test'];
export function effectiveLines(files = []) {
  let lines = 0, countedFiles = 0;
  for (const f of files) {
    if (f.kind === 'generated' || f.kind === 'lockfile' || f.kind === 'moved') continue; // 不计
    countedFiles += 1;
    lines += f.kind === 'deleted' ? 1 : (f.additions ?? 0) + (f.deletions ?? 0); // 整删按1行
  }
  return { lines, countedFiles, totalFiles: files.length };
}

export function validateSmallPR(pr, config = DEFAULT_CONFIG) {
  const c = config.smallPr, issues = [];
  if (!pr || typeof pr !== 'object') return { verdict: 'block', issues: [issue('INVALID_INPUT', 'block', 'pr 必须是对象')] };
  // 输入校验：缺失/负数/NaN 一律 block（fail-closed，#818 B5 / #819 B3）
  if (!isNonNegInt(pr.concerns) || pr.concerns < 1) issues.push(issue('INVALID_CONCERNS', 'block', 'concerns 必须是正整数'));
  if (!Array.isArray(pr.files) || pr.files.length === 0) issues.push(issue('INVALID_FILES', 'block', 'files 必须是非空数组（服务端 diff）'));
  for (const f of pr.files ?? []) {
    if (!nonEmpty(f?.path) || !FILE_KINDS.includes(f?.kind) || !isNonNegInt(f?.additions) || !isNonNegInt(f?.deletions))
      issues.push(issue('INVALID_FILE_ENTRY', 'block', `文件条目非法（path/kind 枚举/非负整数行数）: ${JSON.stringify(f)?.slice(0, 80)}`));
  }
  if (pr.provenance?.source !== 'server-diff' || !nonEmpty(pr.provenance?.headSha))
    issues.push(issue('SELF_REPORTED_DIFF', 'block', '文件 kind/行数须由服务端 diff 计算并绑定 headSha，作者自报不采信'));
  if (typeof pr.hasTests !== 'boolean') issues.push(issue('INVALID_HAS_TESTS', 'block', 'hasTests 必须是布尔值'));
  if (!isFiniteNum(pr.branchCreatedAt)) issues.push(issue('MISSING_BRANCH_CREATED_AT', 'block', 'branchCreatedAt 必填（双时钟计量）'));
  const now = pr.now ?? Date.now();
  if (!isFiniteNum(now) || (pr.mergeableAt != null && !isFiniteNum(pr.mergeableAt)))
    issues.push(issue('INVALID_TIMESTAMPS', 'block', 'now/mergeableAt 必须是有限时间戳'));
  if (isFiniteNum(pr.branchCreatedAt) && ((pr.mergeableAt ?? now) < pr.branchCreatedAt || now < pr.branchCreatedAt))
    issues.push(issue('NEGATIVE_BRANCH_AGE', 'block', '时间戳倒挂：mergeableAt/now 早于 branchCreatedAt'));

  const files = Array.isArray(pr.files) ? pr.files : [];
  const eff = effectiveLines(files);
  const share = kinds => files.length ? files.filter(f => kinds.includes(f.kind)).length / files.length : 0;
  // 例外：类别须在枚举内 + 文件构成达标 + 评审确认字段（确认人/时间）；例外不豁免同批测试（#818 B5）
  let isException = false;
  if (pr.exceptionCategory != null) {
    if (!c.exceptionCategories.includes(pr.exceptionCategory)) {
      issues.push(issue('UNKNOWN_EXCEPTION_CATEGORY', 'block', `未知例外类别 ${pr.exceptionCategory}，默认拒绝`));
    } else {
      const compositionOk =
        (pr.exceptionCategory === 'generated_bundle' && share(['generated', 'lockfile']) >= c.exceptionMinShare) ||
        (pr.exceptionCategory === 'mechanical_rename' && share(['moved']) >= c.exceptionMinShare) ||
        (pr.exceptionCategory === 'deletion_only' && share(['deleted']) === 1);
      if (!compositionOk) issues.push(issue('EXCEPTION_COMPOSITION_MISMATCH', 'block',
        `例外类别 ${pr.exceptionCategory} 与文件构成不符（对应 kind 占比须 ≥${c.exceptionMinShare * 100}%，deletion_only 须全删）`));
      else if (!nonEmpty(pr.exceptionReview?.reviewer) || !isFiniteNum(pr.exceptionReview?.at))
        issues.push(issue('EXCEPTION_UNCONFIRMED', 'block', '例外整包须有评审确认字段 exceptionReview{reviewer,at}'));
      else if (eff.lines > c.targetEffectiveLines)
        issues.push(issue('EXCEPTION_COUNTED_LINES_OVER', 'block', `例外包计入行 ${eff.lines} 仍超目标 ${c.targetEffectiveLines}，须拆分`));
      else isException = true;
    }
  }

  if (isNonNegInt(pr.concerns) && pr.concerns > 1) issues.push(issue('MULTI_CONCERN', 'block', '单 PR 只做一件事：多 concern 必须拆分'));
  if (eff.lines > c.explainUpToLines && !isException)
    issues.push(issue('PR_TOO_LARGE', 'block', `有效行 ${eff.lines} > ${c.explainUpToLines}，默认打回拆分（例外须构成达标+评审确认）`));
  else if (eff.lines > c.targetEffectiveLines && !isException && !nonEmpty(pr.unsplittableReason))
    issues.push(issue('NEEDS_SPLIT_REASON', 'block', `有效行 ${eff.lines} 在 ${c.targetEffectiveLines}-${c.explainUpToLines}，描述必须写「为何不可再拆」`));
  else if (eff.lines > c.targetEffectiveLines && !isException)
    issues.push(issue('OVER_TARGET', 'warn', `有效行 ${eff.lines} 超目标 ${c.targetEffectiveLines}，已附不可拆理由，单次评审确认`));
  if (eff.countedFiles > c.targetFiles && !isException)
    issues.push(issue('TOO_MANY_FILES', 'warn', `计入文件 ${eff.countedFiles} > ${c.targetFiles}（生成/删除/纯移动不计）`));

  for (const s of c.requiredDescriptionSections)
    if (!String(pr.description?.[s] ?? '').trim())
      issues.push(issue('DESCRIPTION_MISSING', 'block', `PR 描述缺「${s}」（为什么/改了什么/怎么验证/关联需求/风险与回滚）`));

  // 同批测试：例外不豁免；无测试须显式 waiver（批准人+理由+时间）；docsOnly 须全 docs 文件
  const docsOnlyOk = pr.docsOnly === true && files.length > 0 && files.every(f => f.kind === 'docs');
  const waiverOk = nonEmpty(pr.testWaiver?.approvedBy) && nonEmpty(pr.testWaiver?.reason) && isFiniteNum(pr.testWaiver?.at);
  if (pr.hasTests === false && !docsOnlyOk && !waiverOk)
    issues.push(issue('TESTS_NOT_SAME_BATCH', 'block', '测试须与生产代码同批交付（豁免须 testWaiver{approvedBy,reason,at}，例外标签不豁免）'));
  if (pr.complete === false && !pr.featureFlagged)
    issues.push(issue('UNFINISHED_NO_FLAG', 'block', '未完成能力须用 feature flag（默认关）或 expand-contract 隔离，不用长命分支藏半成品'));
  if (pr.base && pr.base !== 'main' && !pr.hasCodeDependencyOnBase)
    issues.push(issue('FAKE_SERIAL_BASE', 'warn', '仅逻辑依赖、无代码依赖时 base 应为 main，避免假串行（真依赖才 stacked）'));

  // 双时钟：author_age 计入考核；approval_wait（可合→长官批）单独计量、不考核
  const authorAgeDays = isFiniteNum(pr.branchCreatedAt) ? ((pr.mergeableAt ?? now) - pr.branchCreatedAt) / DAY : null;
  const approvalWaitDays = pr.mergeableAt ? Math.max(0, (now - pr.mergeableAt) / DAY) : 0;
  if (authorAgeDays != null && authorAgeDays > c.branchAgeHardDays)
    issues.push(issue('BRANCH_TOO_OLD', 'block', `分支 author_age ${authorAgeDays.toFixed(1)} 天 > 硬上限 ${c.branchAgeHardDays} 天，须拆分或写明阻塞原因（approval_wait ${approvalWaitDays.toFixed(1)} 天不计）`));
  else if (authorAgeDays != null && authorAgeDays > c.branchAgeTargetDays)
    issues.push(issue('BRANCH_AGING', 'warn', `分支 author_age ${authorAgeDays.toFixed(1)} 天超目标 ${c.branchAgeTargetDays} 天`));

  const blocked = issues.some(i => i.severity === 'block');
  return { verdict: blocked ? 'block' : issues.length ? 'warn' : 'pass',
           effectiveLines: eff.lines, countedFiles: eff.countedFiles,
           authorAgeDays: authorAgeDays == null ? null : +authorAgeDays.toFixed(3),
           approvalWaitDays: +approvalWaitDays.toFixed(3), issues };
}

// ---------- 2. 检查全并行调度 ----------
// lane: {id, budgetMin, dependsOn?:string[]}  串行边只许真依赖；空车道/重复 id/负预算/缺必需车道一律不达标
export function planParallelChecks(lanes, config = DEFAULT_CONFIG) {
  if (!Array.isArray(lanes) || lanes.length === 0) throw new Error('lanes 必须是非空数组（空车道不许报 withinBudget）');
  const ids = lanes.map(l => l?.id);
  if (ids.some(id => !nonEmpty(id)) || new Set(ids).size !== ids.length) throw new Error('lane id 必须非空且唯一（重复 id 不静默合并）');
  for (const l of lanes) if (!isFiniteNum(l.budgetMin) || l.budgetMin <= 0) throw new Error(`lane ${l.id} budgetMin 必须是正数`);
  const byId = new Map(lanes.map(l => [l.id, l]));
  for (const l of lanes) for (const d of l.dependsOn ?? [])
    if (!byId.has(d)) throw new Error(`lane ${l.id} depends on unknown ${d}`);
  const waves = [], done = new Set(), remaining = new Map(byId);
  while (remaining.size) {
    const wave = [...remaining.values()].filter(l => (l.dependsOn ?? []).every(d => done.has(d)));
    if (!wave.length) throw new Error('检查依赖成环，无法并行编排');
    waves.push(wave.map(l => l.id).sort());
    wave.forEach(l => { done.add(l.id); remaining.delete(l.id); });
  }
  const criticalPathMin = waves.reduce((s, w) => s + Math.max(...w.map(id => byId.get(id).budgetMin)), 0);
  const wallClockMin = +(config.ci.queueBudgetMin + criticalPathMin + config.ci.summaryBudgetMin).toFixed(2);
  const longest = lanes.reduce((a, b) => (b.budgetMin > a.budgetMin ? b : a), lanes[0]);
  const missingRequired = (config.ci.requiredLaneIds ?? []).filter(id => !byId.has(id));
  return { waves, criticalPathMin, wallClockMin, budgetMin: config.ci.wallClockP50BudgetMin,
           missingRequired,
           withinBudget: missingRequired.length === 0 && wallClockMin <= config.ci.wallClockP50BudgetMin,
           longestLane: longest.id, longestLaneMin: longest.budgetMin,
           policy: { failFastCancelsOthers: false,
                     cancelSuperseded: 'pr-runs-only', neverCancel: ['main', 'integration-queue'],
                     perJobTimeoutRequired: true } };
}

// CI 状态判定（与 ci-fast gate 共用一份口径，#819 §3 定版，#842/#843 T1 收紧）：
// 只有必需集在确切 SHA 上 success 才绿；无条件车道（L0-meta）skipped 永不绿；
// 条件车道 skipped 仅当带系统签发的路径无关证明对象才算过，裸布尔
// pathIrrelevantProven 不再是证明（调用方自报、无证据绑定）；
// 未触发≠失败绝不派返工；cancelled/timed_out/action_required/stale/未知一律非绿但不派代码返工。
// 证明对象：{source:'changed_areas', area, changesEvidenceUrl, headSha}
//   source 必须是区域判定脚本（系统侧），area 须与车道映射相符（已知车道名时校验），
//   changesEvidenceUrl 指向 changes 判定记录，headSha 绑定本次确切 SHA（防旧证明复用）。
// 证据链接展示安全（#820 Nit-1，#857 接线顺手修）：只许 https，展示前转义，
// javascript:/data:/http: 一律不作证据、不渲染为链接。
export function isHttpsUrl(v) {
  if (!nonEmpty(v)) return false;
  try { return new URL(v).protocol === 'https:'; } catch { return false; }
}
export function escapeHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, ch =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
export function safeEvidenceLink(v) {
  return isHttpsUrl(v) ? escapeHtml(v) : null;
}

export function validatePathIrrelevantProof(check, config = DEFAULT_CONFIG) {
  const proof = check?.pathIrrelevantProof;
  if (!proof || typeof proof !== 'object' || Array.isArray(proof)) return false;
  if (proof.source !== 'changed_areas') return false;
  if (!nonEmpty(proof.area) || !isHttpsUrl(proof.changesEvidenceUrl) || !nonEmpty(proof.headSha)) return false;
  // check 本身必须绑定确切 SHA 且与证明一致（缺 headSha 不得借证明判绿）
  if (!nonEmpty(check?.headSha) || proof.headSha !== check.headSha) return false;
  // 展示面 fail-closed（#820 Nit-1）：无 name / 未知车道 / 无条件车道 skipped 永不绿；
  // 只有条件车道名单内、且 area 与 checkAreaMap 映射相符才算证明成立。
  const name = check?.name;
  if (!nonEmpty(name)) return false;
  if (!(config.ci.conditionalCheckNames ?? []).includes(name)) return false;
  const expectedArea = config.ci.checkAreaMap?.[name];
  if (!expectedArea || proof.area !== expectedArea) return false;
  if (!Object.values(config.ci.checkAreaMap ?? {}).includes(proof.area)) return false;
  return true;
}

export function classifyCheckRun(run, config = DEFAULT_CONFIG) {
  if (!run || run.status === 'not_triggered')
    return { state: 'not_triggered', green: false, blocking: true, dispatchRework: false, label: '未触发（路径/tag原因），只标注等待' };
  if (run.status === 'queued') return { state: 'queued', green: false, blocking: true, dispatchRework: false, label: '排队中' };
  if (run.status === 'in_progress') return { state: 'running', green: false, blocking: true, dispatchRework: false, label: '运行中' };
  if (run.status !== 'completed')
    return { state: 'unknown', green: false, blocking: true, dispatchRework: false, label: `未知状态 ${run.status}，非绿待人工确认` };
  switch (run.conclusion) {
    case 'success': return { state: 'success', green: true, blocking: false, dispatchRework: false, label: '绿' };
    case 'failure': return { state: 'failure', green: false, blocking: true, dispatchRework: true, label: '真失败' };
    case 'skipped':
      return validatePathIrrelevantProof(run, config)
        ? { state: 'skipped', green: true, blocking: false, dispatchRework: false, label: '已跳过（changed_areas 证明对象：区域判定+证据链接+SHA绑定）' }
        : { state: 'skipped', green: false, blocking: true, dispatchRework: false, label: '已跳过但无有效路径无关证明对象（裸布尔不算/无条件车道不可跳过），非绿' };
    case 'neutral': return { state: 'neutral', green: false, blocking: true, dispatchRework: false, label: 'neutral，非绿待确认' };
    case 'cancelled': return { state: 'cancelled', green: false, blocking: true, dispatchRework: false, label: '已取消（旧 SHA 永不转绿，新 SHA 须重跑）' };
    case 'timed_out': return { state: 'timed_out', green: false, blocking: true, dispatchRework: false, label: '超时，非绿（查基础设施/拆分，不派代码返工）' };
    case 'action_required': return { state: 'action_required', green: false, blocking: true, dispatchRework: false, label: '需人工动作，非绿' };
    case 'stale': return { state: 'stale', green: false, blocking: true, dispatchRework: false, label: 'stale，非绿须重跑' };
    default: return { state: 'unknown', green: false, blocking: true, dispatchRework: false, label: `未知结论 ${run.conclusion}，非绿待人工确认` };
  }
}

// ---------- 3. 自动验证替代重复人工评审 ----------
// findings: [{kind, severity:'block'|'nit'|'critical', source:'auto'|'human'|'ai'|'code-gate'|'security-gate',
//             downgradedFrom?, downgradedByRole?, downgradeReason?}]
// evidence: {codeReview:{done,by,at,evidenceUrl}, securityReview:{...}, tests:{...}, autoChecks:{...}}
// 无必需车道完成证据（含空 findings）一律 canIntegrate=false（#818 B1 / #819 B3）。
// 门禁角色结论（code-gate/security-gate）是阻塞源；AI nit 仅 advisory 不挡集成，
// 但 AI block/critical（不限 kind 命名，#836 S3）一律待门禁角色处置：
// disposition{byRole:code-gate|security-gate, decision:dismissed|confirmed, reason, at}，
// 未处置/处置非法 canIntegrate=false；confirmed 转为阻塞，dismissed 才解除。
// 降级 block→nit 仅安全角色+理由；secret-scan 标 nit 无安全降级一律按 block；未知 severity 按 block。
export function routeReview(findings, evidence = {}, config = DEFAULT_CONFIG) {
  const auto = [], human = [], advisory = [], invalid = [];
  // findings 必须显式数组（#843 T4）：null/undefined/非数组 = 评审结论缺失，
  // 与「已评审无阻塞（空数组）」不可混同，fail-closed 不可集成。
  const findingsValid = Array.isArray(findings);
  for (const raw of findingsValid ? findings : []) {
    const f = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
    if (!f) { invalid.push(raw); human.push({ kind: 'invalid-finding', severity: 'block', source: 'human' }); continue; }
    const downgradeOk = f.downgradedByRole === 'security' && nonEmpty(f.downgradeReason);
    let severity = f.severity;
    if (!['block', 'nit', 'critical'].includes(severity)) { invalid.push(f); severity = 'block'; }
    if (severity === 'nit' && (f.downgradedFrom === 'block' || f.kind === 'secret-scan') && !downgradeOk) severity = 'block';
    const norm = { ...f, severity };
    if (f.source === 'ai') advisory.push(norm);
    else if (['code-gate', 'security-gate'].includes(f.source)) human.push(norm);
    else if (config.review.mechanicalChecks.includes(f.kind)) auto.push(norm);
    else human.push(norm);
  }
  const missingLanes = config.review.requiredLanes.filter(lane => {
    const e = evidence?.[lane];
    return !(e?.done === true && nonEmpty(e?.by) && isFiniteNum(e?.at) && nonEmpty(e?.evidenceUrl));
  });
  const blockers = [...auto, ...human].filter(f => f.severity === 'block' || f.severity === 'critical');
  const nits = [...auto, ...human].filter(f => f.severity === 'nit');
  // AI block/critical 不靠 kind 子串判安全属性（auth-bypass/credential-leak 等换名同样待处置）
  const aiPendingBlocks = [], aiConfirmedBlocks = [];
  for (const f of advisory.filter(x => x.severity === 'block' || x.severity === 'critical')) {
    const d = f.disposition;
    const valid = ['code-gate', 'security-gate'].includes(d?.byRole) &&
      ['dismissed', 'confirmed'].includes(d?.decision) && nonEmpty(d?.reason) && isFiniteNum(d?.at);
    if (!valid) aiPendingBlocks.push(f);
    else if (d.decision === 'confirmed') aiConfirmedBlocks.push(f);
  }
  const allBlockers = [...blockers, ...aiConfirmedBlocks];
  const aiPendingBlock = aiPendingBlocks.length > 0;
  return { autoVerified: auto, humanReview: human, advisoryOnly: advisory, invalidFindings: invalid,
           findingsValid, invalidInput: !findingsValid,
           ...(findingsValid ? {} : { invalidReason: 'findings 必须显式数组（空数组=已评审无阻塞）；非数组视为评审结论缺失' }),
           reviewLanes: ['code', 'security'], // 单次综合评审：代码∥安全同波，一份结论
           blockers: allBlockers, nits, nitBlocksIntegration: false, missingLanes,
           aiPendingBlocks, aiPendingBlock, aiSecurityBlock: aiPendingBlock,
           canIntegrate: findingsValid && allBlockers.length === 0 && missingLanes.length === 0 && !aiPendingBlock };
}

// 红线闸：默认拒绝。已知安全动作放行；红线动作须绑定批准记录
// approval={actor:'commander', scope:{action, prId?, headSha?}, at, expiresAt, evidenceUrl}，布尔自报不算批准。
export function validateApproval(approval, { action, prId, headSha, now = Date.now() } = {}) {
  const reasons = [];
  if (!approval || typeof approval !== 'object') return { ok: false, reasons: ['缺批准记录（布尔自报不算批准）'] };
  if (approval.actor !== 'commander') reasons.push('批准人必须是长官决策通道（actor=commander）');
  if (approval.scope?.action !== action) reasons.push(`批准范围动作不符（批准 ${approval.scope?.action} ≠ ${action}）`);
  if (prId != null && approval.scope?.prId !== prId) reasons.push('批准范围 PR 不符');
  if (headSha != null && approval.scope?.headSha !== headSha) reasons.push('批准范围 headSha 不符（新提交使批准失效）');
  if (!isFiniteNum(approval.at) || !isFiniteNum(approval.expiresAt) || approval.expiresAt <= now) reasons.push('批准已过期或缺时间');
  else if (approval.at > now) reasons.push('批准签发时间在未来，无效');
  else if (approval.expiresAt <= approval.at) reasons.push('批准过期时间须晚于签发时间');
  if (!nonEmpty(approval.evidenceUrl)) reasons.push('批准缺证据链接');
  return { ok: reasons.length === 0, reasons };
}

export function redlineGate(action, { approval, prId, headSha, now = Date.now() } = {}, config = DEFAULT_CONFIG) {
  const norm = typeof action === 'string' ? action.trim().toLowerCase() : '';
  const canonical = config.redline.aliases[norm] ?? norm;
  if (config.redline.safeActions.includes(canonical)) return { allowed: true, redline: false, action: canonical };
  if (!config.redline.actions.includes(canonical))
    return { allowed: false, redline: true, action: canonical || null, reason: `未知动作「${action}」默认拒绝（fail-closed）` };
  const v = validateApproval(approval, { action: canonical, prId, headSha, now });
  return { allowed: v.ok, redline: true, action: canonical,
           reason: v.ok ? '长官已确认（批准绑定动作/PR/SHA 且未过期）'
                        : `红线：未经长官确认不得 ${canonical}，停在「可合（待长官批）」；${v.reasons.join('；')}` };
}

// ---------- 4. 实现并行 / 集成串行队列 ----------
// 实现池不限并发；集成槽一次一项。去重键 = 需求+阶段+PR。
// finish 须显式证据（必需检查终态+headSha+组合SHA+评审/测试完成+证据链接），缺任一不放行也不误杀；
// approve 只许队头可合项、批准绑定 PR+headSha；SHA 变化使条目失效回队列重测（#818 B1/B2、#819 B4）。
export class IntegrationQueue {
  constructor(config = DEFAULT_CONFIG) { this.items = []; this.seq = 0; this.config = config; }
  static dedupKey({ requirementId, stage, prId }) { return `${requirementId}:${stage}:${prId}`; }
  #log(entry, type, now, extra = {}) { entry.events.push({ ts: now, type, actor: extra.actor ?? 'system', reason: extra.reason ?? null, evidenceUrl: extra.evidenceUrl ?? null }); }
  #find(ref, states) {
    const matches = this.items.filter(i => (i.key === ref || i.prId === ref) && states.includes(i.state));
    if (matches.length > 1 && !matches.some(i => i.key === ref)) return { ambiguous: true };
    return { entry: matches.find(i => i.key === ref) ?? matches[0] ?? null };
  }

  enqueue(item, now = Date.now()) {
    if (item?.requirementId == null || !nonEmpty(item?.stage) || !nonEmpty(item?.prId) || !nonEmpty(item?.headSha))
      return { accepted: false, reason: '入队须 requirementId/stage/prId/headSha 齐全' };
    const key = IntegrationQueue.dedupKey(item);
    if (this.items.some(i => i.key === key && !['approved', 'removed'].includes(i.state)))
      return { accepted: false, reason: `重复派单拒绝（去重键 ${key} 已在队）` };
    const entry = { ...item, key, seq: ++this.seq, state: 'queued', enqueuedAt: now, events: [] };
    this.#log(entry, 'enqueued', now, { actor: item.actor });
    this.items.push(entry);
    return { accepted: true, entry, queuedPosition: this.items.filter(i => i.state === 'queued').length };
  }
  #active() { return this.items.filter(i => ['queued', 'integrating', 'mergeable_awaiting_approval'].includes(i.state)); }
  current() { return this.items.find(i => i.state === 'integrating') ?? null; }
  static #fingerprint(ahead, entry) {
    return ['main', ...ahead.map(a => `${a.prId}@${a.headSha}`), `${entry.prId}@${entry.headSha}`].join('+');
  }
  // 组合仍有效：记录的前方条目须仍以同 SHA 处于可合（finish 时）或已批准（approve 时，
  // 前方按序批准出队是合法流）；且不得有未记录的前方活跃条目混入组合。
  #combinationValid(e, { allowApproved = false } = {}) {
    if (!e.combination || e.needsRetest) return false;
    if (e.combination.headSha !== e.headSha) return false;
    if (e.combination.fingerprint !== IntegrationQueue.#fingerprint(e.combination.ahead ?? [], e)) return false;
    for (const a of e.combination.ahead ?? []) {
      const item = this.items.find(i => i.prId === a.prId && i.seq < e.seq);
      if (!item || item.headSha !== a.headSha) return false;
      if (item.state !== 'mergeable_awaiting_approval' && !(allowApproved && item.state === 'approved')) return false;
    }
    const recorded = new Set((e.combination.ahead ?? []).map(a => a.prId));
    return !this.items.some(i => i.seq < e.seq && !recorded.has(i.prId) &&
      ['queued', 'integrating', 'mergeable_awaiting_approval'].includes(i.state));
  }
  // 使某条目之后全部活跃条目（含 integrating，#835 R2）回队重测并清组合
  #requeueBehind(entry, now, reason) {
    const behind = this.items.filter(i => i.seq > entry.seq &&
      ['queued', 'integrating', 'mergeable_awaiting_approval'].includes(i.state));
    for (const i of behind) {
      i.state = 'queued'; i.needsRetest = true; i.mergeableAt = null;
      i.combination = null; i.combinationSha = null;
      this.#log(i, 'requeued_for_retest', now, { reason });
    }
    return behind;
  }

  startNext(now = Date.now()) {
    if (this.current()) return { started: null, reason: '集成槽占用中（串行，一次一项）' };
    const next = this.items.filter(i => i.state === 'queued').sort((a, b) => a.seq - b.seq)[0];
    if (!next) return { started: null, reason: '队列为空' };
    next.state = 'integrating'; next.startedAt = now; next.needsRetest = false;
    this.#log(next, 'integration_started', now);
    const ahead = this.items.filter(i => i.seq < next.seq && i.state === 'mergeable_awaiting_approval')
      .map(i => ({ prId: i.prId, headSha: i.headSha }));
    // 组合指纹绑定前方条目+其 SHA（#835 R2）：前方任一 SHA 变化/被移出，指纹即失效须重测
    next.combination = { base: 'main', ahead, aheadPrIds: ahead.map(a => a.prId),
                         prId: next.prId, headSha: next.headSha,
                         fingerprint: IntegrationQueue.#fingerprint(ahead, next) };
    return { started: next, combination: next.combination };
  }

  finish(ref, evidence = {}, now = Date.now()) {
    const { entry: e, ambiguous } = this.#find(ref, ['integrating']);
    if (ambiguous) return { ok: false, reason: '同 prId 多条目，请用去重键定位' };
    if (!e) return { ok: false, reason: '该 PR 不在集成槽内' };
    const missing = [];
    if (!nonEmpty(evidence.actor)) missing.push('actor');
    if (!nonEmpty(evidence.evidenceUrl)) missing.push('evidenceUrl');
    if (!nonEmpty(evidence.combinationSha)) missing.push('combinationSha');
    if (evidence.headSha !== e.headSha) missing.push('headSha 与入队 SHA 不符');
    if (!Array.isArray(evidence.checks) || evidence.checks.length === 0) missing.push('checks 必需检查终态清单');
    for (const k of ['testsGreen', 'codeReviewDone', 'securityReviewDone'])
      if (evidence[k] !== true) missing.push(`${k} 必须显式为 true`);
    for (const k of ['reviewBlockers', 'securityBlockers'])
      if (!isNonNegInt(evidence[k])) missing.push(`${k} 必须显式为非负整数`);
    // 必需集完整性（#835 R1/#836 S1）：名单由 config 定版，逐名校验——
    // 缺名/重名/未知检查/把必需项标 required:false 降级/check 未绑 head+combination SHA，
    // 一律留槽不放行（补证据可恢复，不误杀）；挑报/漏报失败项无法凑绿。
    if (Array.isArray(evidence.checks)) {
      const requiredNames = this.config.ci.requiredCheckNames ?? [];
      const names = evidence.checks.map(ch => ch?.name);
      if (names.some(n => !nonEmpty(n))) missing.push('checks 每项须有 name');
      const dup = names.filter((n, i) => names.indexOf(n) !== i);
      if (dup.length) missing.push(`checks 重名凑数拒绝: ${[...new Set(dup)].join(',')}`);
      for (const name of requiredNames) {
        const ch = evidence.checks.find(c => c?.name === name);
        if (!ch) { missing.push(`必需检查缺项: ${name}`); continue; }
        if (ch.required === false) missing.push(`必需检查 ${name} 不得由调用方降级为非必需`);
        if (ch.headSha !== e.headSha) missing.push(`必需检查 ${name} 未绑定 headSha`);
        if (!nonEmpty(evidence.combinationSha) || ch.combinationSha !== evidence.combinationSha)
          missing.push(`必需检查 ${name} 未绑定 combinationSha`);
        // T1：非终态（queued/in_progress/not_triggered/未知状态）留槽等待，不移出误杀；
        // skipped：无条件车道永不绿，条件车道须有效证明对象，缺/不符留槽补证明。
        if (ch.status !== 'completed')
          missing.push(`必需检查 ${name} 非终态（${ch.status ?? '缺status'}），留槽等待终态`);
        else if (ch.conclusion === 'skipped') {
          if ((this.config.ci.unconditionalCheckNames ?? []).includes(name))
            missing.push(`无条件必需检查 ${name} 必须 success，skipped 永不绿（每 PR 必跑）`);
          else if (!validatePathIrrelevantProof(ch, this.config))
            missing.push(`条件必需检查 ${name} skipped 缺有效路径无关证明对象（source=changed_areas+area与车道相符+changesEvidenceUrl+headSha绑定；裸布尔不算）`);
        }
      }
      const unknown = names.filter(n => nonEmpty(n) && !requiredNames.includes(n));
      if (unknown.length) missing.push(`未知检查拒绝（名单外不计绿）: ${unknown.join(',')}`);
    }
    if (e.needsRetest || !this.#combinationValid(e))
      missing.push('组合已失效（前方 SHA 变化/被移出/needsRetest），须回队按新组合重测');
    if (missing.length) return { ok: false, blocked: true, waiting: missing.some(m => m.includes('非终态')),
      state: e.state, reasons: missing, note: '证据不全/必需集不完整/组合失效/非终态不放行（条目留在槽内补证据或回队重测，不误杀）' };
    const notGreen = evidence.checks.filter(ch => !classifyCheckRun(ch, this.config).green);
    if (notGreen.length === 0 && evidence.reviewBlockers === 0 && evidence.securityBlockers === 0) {
      e.state = 'mergeable_awaiting_approval'; e.mergeableAt = now; e.combinationSha = evidence.combinationSha;
      this.#log(e, 'mergeable', now, evidence);
      return { ok: true, state: e.state, note: '可合（待长官批）；批准等待单独计量' };
    }
    e.state = 'removed'; e.removedAt = now;
    this.#log(e, 'removed', now, { ...evidence, reason: notGreen.length ? `checks_not_green:${notGreen.map(c => c.name).join(',')}` : 'review_blocked' });
    const behind = this.#requeueBehind(e, now, 'ahead_removed');
    return { ok: true, state: e.state, note: '移出队列回作者；后方基于新组合重测，不阻塞无关 PR 实现',
             retestBehind: behind.map(i => i.prId) };
  }

  // 新 push 使可合/集成中条目失效：回队列、清组合、后方一并重测；旧批准随 SHA 失效
  invalidate(ref, { newHeadSha, actor, reason = 'head_sha_changed' } = {}, now = Date.now()) {
    const { entry: e, ambiguous } = this.#find(ref, ['queued', 'integrating', 'mergeable_awaiting_approval']);
    if (ambiguous || !e) return { ok: false, reason: ambiguous ? '同 prId 多条目，请用去重键' : '条目不在队列' };
    if (!nonEmpty(newHeadSha)) return { ok: false, reason: 'invalidate 须带 newHeadSha' };
    e.headSha = newHeadSha; e.state = 'queued'; e.mergeableAt = null; e.combination = null; e.combinationSha = null; e.needsRetest = true;
    this.#log(e, 'invalidated', now, { actor, reason });
    // 后方 integrating/mergeable/queued 一律回队重测（#835 R2：旧组合不得继续 finish/approve）
    const behind = this.#requeueBehind(e, now, 'ahead_invalidated');
    return { ok: true, state: e.state, retestBehind: behind.map(i => i.prId),
             note: 'SHA 变化：自身与后方（含集成中）回队列按新组合重测，评审批准随 SHA 失效' };
  }

  approve(ref, { approval, headSha, now = Date.now() } = {}) {
    const { entry: e, ambiguous } = this.#find(ref, ['mergeable_awaiting_approval']);
    if (ambiguous) return { ok: false, reason: '同 prId 多条目，请用去重键定位' };
    if (!e) return { ok: false, reason: '该 PR 不在「可合」状态' };
    const earlier = this.items.filter(i => i.seq < e.seq && ['queued', 'integrating', 'mergeable_awaiting_approval'].includes(i.state));
    if (earlier.length) return { ok: false, reason: `串行集成：前方 ${earlier.map(i => i.prId).join(',')} 未出队，禁止乱序批准（组合测试失效）` };
    if (headSha !== e.headSha) return { ok: false, reason: 'headSha 与可合 SHA 不符，须 invalidate 后重测' };
    if (e.needsRetest || !this.#combinationValid(e, { allowApproved: true }))
      return { ok: false, reason: '组合已失效（needsRetest/前方 SHA 变化），禁止批准旧组合，须回队重测' };
    const gate = redlineGate('merge_main', { approval, prId: e.prId, headSha: e.headSha, now });
    if (!gate.allowed) return { ok: false, ...gate };
    e.state = 'approved'; e.approvedAt = now; // approved ≠ delivered：交付另以合并后 CI 绿+产物可得为准（#817）
    this.#log(e, 'approved', now, { actor: approval.actor, evidenceUrl: approval.evidenceUrl });
    return { ok: true, state: e.state, approvalWaitMin: +(((now - e.mergeableAt) / 60000)).toFixed(2) };
  }

  snapshot(now = Date.now()) {
    return this.#active().sort((a, b) => a.seq - b.seq).map(i => ({
      key: i.key, prId: i.prId, state: i.state, headSha: i.headSha, needsRetest: !!i.needsRetest,
      queuedPosition: i.state === 'queued'
        ? this.items.filter(x => x.state === 'queued' && x.seq < i.seq).length + 1 : 0,
      queuedMin: +(((i.startedAt ?? now) - i.enqueuedAt) / 60000).toFixed(2),
      approvalWaitMin: i.mergeableAt ? +(((now - i.mergeableAt) / 60000)).toFixed(2) : 0,
      combination: i.combination ?? null,
    }));
  }
}

// ---------- 5. flaky 隔离（定版：cap5 / 7天 / 续期一次双确认 / 证据必填 / 安全类禁隔离 / 退出50次或全绿3天） ----------
export class FlakyRegistry {
  constructor(config = DEFAULT_CONFIG) { this.config = config.flaky; this.entries = new Map(); this.passedOnRetry = 0; this.history = []; }
  register(testId, { owner, issue: issueRef, evidenceUrl, category = 'general', securityApprovedBy, now = Date.now() } = {}) {
    if (!nonEmpty(testId) || !nonEmpty(owner) || !nonEmpty(issueRef) || !nonEmpty(evidenceUrl))
      return { ok: false, reason: 'flaky 登记必须有 testId/owner/issue/间歇失败证据链接' };
    const normCategory = typeof category === 'string' ? category.trim().toLowerCase() : '';
    if (!this.config.categories.includes(normCategory))
      return { ok: false, reason: `未知 flaky 类别「${category}」拒绝（封闭枚举 ${this.config.categories.join('/')}，同义词不映射）` };
    if (this.config.forbiddenCategories.includes(normCategory) && !nonEmpty(securityApprovedBy))
      return { ok: false, reason: '安全/认证类测试禁止隔离（或须安全评审批准 securityApprovedBy）' };
    if (this.entries.has(testId))
      return { ok: false, reason: '已登记，拒绝重登记重置期限（延期走 renew 双确认并留痕）' };
    if (this.entries.size >= this.config.quarantineCap)
      return { ok: false, reason: `quarantine 已达上限 ${this.config.quarantineCap}，冻结新增隔离，先修存量` };
    const e = { testId, owner, issue: issueRef, evidenceUrl, category: normCategory, lane: 'quarantine', blocking: false,
                registeredAt: now, deadlineAt: now + this.config.fixDeadlineDays * DAY,
                renewals: 0, failures: 0, runs: 0 };
    this.entries.set(testId, e);
    return { ok: true, entry: e, note: '移出阻塞路径进 quarantine 继续跑；出口只有修好回岗或判定不值得维护而删除' };
  }
  renew(testId, { approvedBySecurity, approvedByTest, reason, now = Date.now() } = {}) {
    const e = this.entries.get(testId);
    if (!e) return { ok: false, reason: '未登记' };
    if (e.renewals >= this.config.maxRenewals) return { ok: false, reason: `续期已用完（上限 ${this.config.maxRenewals} 次），到期必须修好回岗或删除` };
    if (!nonEmpty(approvedBySecurity) || !nonEmpty(approvedByTest) || !nonEmpty(reason))
      return { ok: false, reason: '续期须安全+测试双确认并写理由' };
    e.renewals += 1; e.deadlineAt += this.config.fixDeadlineDays * DAY;
    this.history.push({ testId, type: 'renewed', ts: now, approvedBySecurity, approvedByTest, reason });
    return { ok: true, entry: e };
  }
  resolve(testId, { outcome, evidenceUrl, consecutivePasses = 0, greenDays = 0,
                    failuresInWindow = 0, now = Date.now() } = {}) {
    const e = this.entries.get(testId);
    if (!e) return { ok: false, reason: '未登记' };
    if (!['fixed', 'deleted'].includes(outcome) || !nonEmpty(evidenceUrl))
      return { ok: false, reason: '出口只有 fixed/deleted 且须证据链接' };
    if (!isNonNegInt(consecutivePasses) || !isNonNegInt(greenDays) || !isNonNegInt(failuresInWindow))
      return { ok: false, reason: 'consecutivePasses/greenDays/failuresInWindow 须非负整数' };
    // 退出机械校验（#933 2.6）：连续 50 次或全绿满 3 天，窗口内有失败清零；20 次不退出
    if (outcome === 'fixed' && (failuresInWindow > 0 ||
        (consecutivePasses < this.config.fixedMinConsecutivePasses &&
         greenDays < this.config.fixedMinGreenDays)))
      return { ok: false, reason: `修好回岗须连续 ${this.config.fixedMinConsecutivePasses} 次通过或全绿满 ${this.config.fixedMinGreenDays} 天且窗口零失败（现 ${consecutivePasses} 次/${greenDays} 天/失败 ${failuresInWindow}）` };
    this.entries.delete(testId);
    this.history.push({ testId, type: outcome, ts: now, evidenceUrl, consecutivePasses, greenDays, failuresInWindow });
    return { ok: true, outcome };
  }
  recordRun(testId, { passed, retriesUsed = 0 } = {}) {
    if (typeof passed !== 'boolean' || !isNonNegInt(retriesUsed)) return { ok: false, reason: 'passed 须布尔、retriesUsed 须非负整数' };
    if (retriesUsed > this.config.maxRetries)
      return { ok: false, reason: `重试 ${retriesUsed} 次超上限 ${this.config.maxRetries}，禁止重试到绿掩盖` };
    const e = this.entries.get(testId);
    if (e) { e.runs += 1; if (!passed) e.failures += 1; }
    if (passed && retriesUsed > 0) this.passedOnRetry += 1; // 必须计数上报
    return { ok: true, passedOnRetryTotal: this.passedOnRetry, mustReport: this.passedOnRetry > 0 };
  }
  overdue(now = Date.now()) { return [...this.entries.values()].filter(e => now > e.deadlineAt); }
  // 到期未处置自动恢复阻塞（gate 红），不是只展示（#819 B5）
  gateStatus(now = Date.now()) {
    const od = this.overdue(now);
    return { blocking: od.length > 0 || this.entries.size > this.config.quarantineCap,
             quarantined: this.entries.size, cap: this.config.quarantineCap,
             overdue: od.map(e => e.testId), passedOnRetry: this.passedOnRetry };
  }
}

// ---------- 6. 时延度量（#817 契约 v1.0 唯一口径）与状态派生 ----------
// percentile_cont 线性插值：rank = p/100*(n-1)，与 SQL/Python 实现一致；禁止最近秩/round 近似。
export function percentile(values, p) {
  const s = (values ?? []).filter(isFiniteNum).sort((a, b) => a - b);
  if (!s.length || !isFiniteNum(p) || p < 0 || p > 100) return null;
  const rank = (p / 100) * (s.length - 1), lo = Math.floor(rank), hi = Math.ceil(rank);
  return lo === hi ? s[lo] : s[lo] + (s[hi] - s[lo]) * (rank - lo);
}

// 锚点（系统事件时间，ms）：readyAt（Draft 转 Ready；从未 Draft 用 prOpenedAt，wasDraft 标记区分）
// → firstRequiredCheckStartedAt → checksPassedAt / firstReviewAt / approvedAt（并行）
// → mergeQueueEnteredAt → mergedAt → postMergeCiPassedAt → deliveredAt。
// 分段是流逝时长可重叠，分段和 ≠ 总时延；归因看最后满足的门禁（bottleneck）。
export function latencySegments(e = {}) {
  const readyAt = e.readyAt ?? (e.wasDraft ? null : e.prOpenedAt ?? null);
  const sec = (a, b) => (isFiniteNum(a) && isFiniteNum(b) && b >= a ? +(((b - a) / 1000)).toFixed(3) : null);
  // 偏序单调（#835 R5）：检查与评审并行，approved 可早于 checksPassed（合法流），
  // 只校验真实先后约束；归因仍看最后满足的门禁。违例逐对列明。
  const pairs = [
    ['readyAt', readyAt, 'firstRequiredCheckStartedAt', e.firstRequiredCheckStartedAt],
    ['firstRequiredCheckStartedAt', e.firstRequiredCheckStartedAt, 'checksPassedAt', e.checksPassedAt],
    ['readyAt', readyAt, 'firstReviewAt', e.firstReviewAt],
    ['firstReviewAt', e.firstReviewAt, 'approvedAt', e.approvedAt],
    ['readyAt', readyAt, 'approvedAt', e.approvedAt],
    ['readyAt', readyAt, 'mergeQueueEnteredAt', e.mergeQueueEnteredAt],
    ['mergeQueueEnteredAt', e.mergeQueueEnteredAt, 'mergedAt', e.mergedAt],
    ['checksPassedAt', e.checksPassedAt, 'mergedAt', e.mergedAt],
    ['approvedAt', e.approvedAt, 'mergedAt', e.mergedAt],
    ['mergedAt', e.mergedAt, 'postMergeCiPassedAt', e.postMergeCiPassedAt],
    ['postMergeCiPassedAt', e.postMergeCiPassedAt, 'deliveredAt', e.deliveredAt],
    ['mergedAt', e.mergedAt, 'deliveredAt', e.deliveredAt],
    ['readyAt', readyAt, 'deliveredAt', e.deliveredAt],
  ];
  const violations = pairs
    .filter(([, a, , b]) => isFiniteNum(a) && isFiniteNum(b) && b < a)
    .map(([an, , bn]) => `${bn} 早于 ${an}，进隔离表告警，不静默修正`);
  const monotonic = violations.length === 0;
  const totalS = sec(readyAt, e.deliveredAt);
  const blockedExternalS = isFiniteNum(e.blockedExternalS) && e.blockedExternalS >= 0 ? e.blockedExternalS : 0;
  const lastGate = Math.max(e.checksPassedAt ?? -Infinity, e.approvedAt ?? -Infinity);
  return {
    contractVersion: DEFAULT_CONFIG.latency.contractVersion, timezone: DEFAULT_CONFIG.latency.timezone,
    readyAt, monotonic, violations,
    queueS: sec(readyAt, e.firstRequiredCheckStartedAt),
    checksS: sec(e.firstRequiredCheckStartedAt, e.checksPassedAt),
    reviewS: sec(readyAt, e.approvedAt),                       // 与检查并行，可重叠
    firstReviewS: sec(readyAt, e.firstReviewAt),
    integrationS: sec(e.mergeQueueEnteredAt ?? (isFiniteNum(lastGate) ? lastGate : null), e.mergedAt),
    ciPostMergeS: sec(e.mergedAt, e.postMergeCiPassedAt),
    totalS,                                                    // 主指标 pr_to_delivery_latency
    netS: totalS == null ? null : +(totalS - blockedExternalS).toFixed(3),
    blockedExternalS,
    bottleneck: isFiniteNum(e.checksPassedAt) && isFiniteNum(e.approvedAt)
      ? (e.checksPassedAt >= e.approvedAt ? 'checks' : 'review') : null,
    // 辅助口径（明确标注，非主指标）：ready→可合，不含批准等待
    prToMergeableS: sec(readyAt, e.mergeableAt),
    approvalWaitS: sec(e.mergeableAt, e.approvalAt),
  };
}

function summarizeLatency(values) {
  const n = values.length;
  if (n < 5) return { n, p50S: null, p90S: null, rawValuesS: values, note: 'n<5 只列原始值' };
  if (n < 20) return { n, p50S: percentile(values, 50), p90S: null, note: '5≤n<20 报 P50，P90=NA（n<20）' };
  return { n, p50S: percentile(values, 50), p90S: percentile(values, 90), note: 'n≥20 报 P50/P90' };
}

export function latencyReport(records, baselineRecords = [], config = DEFAULT_CONFIG) {
  const cur = records.map(r => latencySegments(r).totalS).filter(v => v != null);
  const base = baselineRecords.map(r => latencySegments(r).totalS).filter(v => v != null);
  const curSum = summarizeLatency(cur), baseSum = summarizeLatency(base);
  const enough = cur.length >= config.latency.minSampleForTarget && base.length >= config.latency.minSampleForTarget;
  const p50 = curSum.p50S, baseP50 = baseSum.p50S;
  return { contractVersion: config.latency.contractVersion, timezone: config.latency.timezone, unit: 's',
           metric: 'pr_to_delivery_latency (ready_at→delivered_at)',
           current: curSum, baseline: baseSum,
           p50ChangePct: enough && p50 != null && baseP50 ? +(((p50 - baseP50) / baseP50) * 100).toFixed(1) : null,
           // 样本不足 targetMet=null，布尔不得被消费成达标（#818 B6）
           targetMet: enough && p50 != null && baseP50 ? p50 <= baseP50 * (1 + config.latency.targetP50ChangePct / 100) : null,
           note: enough ? '样本充足（当前与基线均 ≥10），可判 -30% 目标' : '样本不足，不得宣称达标（targetMet=null）' };
}

// 单源状态派生：最新必需检查状态最高优先级（#819 B6，#843 T3 收紧）——
// 只要给了最新 checkRun 且非绿（failure/queued/running/not_triggered/skipped未证明/…），
// 一律覆盖「可合」标签并 blocking：新 push 后旧绿不得顶着新 SHA 显示可合。
// 未触发只标注不派返工（dispatchRework=false 口径不变）；仅 success 或带有效
// 证明对象的条件车道 skipped 才允许显示可合。
export function deriveStatus({ activeTask, queueEntry, checkRun } = {}) {
  if (checkRun) {
    const c = classifyCheckRun(checkRun);
    if (!c.green)
      return { label: c.label, reason: `最新必需检查 ${c.state} 非绿，覆盖队列状态（旧绿不得顶新 SHA 显示可合）`,
               blocking: true, dispatchRework: c.dispatchRework };
  }
  if (queueEntry?.state === 'mergeable_awaiting_approval')
    return { label: '可合·待长官批', reason: '检查绿+单次评审过，红线闸等待批准（单独计量）', blocking: false };
  if (queueEntry?.state === 'integrating') return { label: '集成中', reason: '串行集成槽内跑组合检查' };
  if (queueEntry?.state === 'queued') return { label: '排队集成', reason: '实现已就绪，等待集成槽（不阻塞并行实现）' };
  if (checkRun) { const c = classifyCheckRun(checkRun); return { label: c.label, reason: c.state, blocking: false }; }
  if (activeTask) return { label: '进行中', reason: activeTask.title ?? '' };
  return { label: '待命', reason: '无在跑任务' };
}

export function toViewModel({ queue, latency, flaky, now = Date.now() } = {}) {
  return { generatedAt: new Date(now).toISOString(),
           queue: queue ? queue.snapshot(now) : [], latency: latency ?? null,
           flaky: flaky ? flaky.gateStatus(now) : null };
}
