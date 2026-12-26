// #875 开关关闭验证证据 + 本地微基准(诚实口径:只测本层派生/预览成本,
// 不与拆解墙钟等不同口径基线直接宣称下降百分比,量化前后对比由并行线统一口径)。
// 用法:node verify.mjs(任一检查失败 exit 1)
import {
  runAutoAdvanceOffVerification, previewTemplate, realtimeProgress, decisionDisplayModel,
} from "./flow875.mjs";

const evidence = runAutoAdvanceOffVerification();
for (const c of evidence.checks)
  console.log(`${c.pass ? "PASS" : "FAIL"} ${c.name} — ${c.detail}`);
console.log(`config: provisional=${evidence.config.provisional} ` +
  `A=${evidence.config.timeoutMinutes.A}min B=${evidence.config.timeoutMinutes.B}min ` +
  `decisionAutoAdvance=${evidence.config.decisionAutoAdvance}`);

const N = 1000;
const bench = (name, fn) => {
  fn(); // 预热
  const t0 = performance.now();
  for (let i = 0; i < N; i++) fn();
  console.log(`bench ${name}: ${((performance.now() - t0) / N).toFixed(3)}ms/次 (${N} 次均值)`);
};
bench("previewTemplate(tech)", () => previewTemplate(
  { requestType: "技术任务", title: "CI 缓存优化提速", acceptance: "量化", parentId: 872 }));
bench("realtimeProgress(6 子任务)", () => realtimeProgress([
  { stage: "product", weight: 10, status: "done", progressAt: Date.now() },
  { stage: "design", weight: 15, status: "done", progressAt: Date.now() },
  { stage: "development", weight: 35, status: "doing", basePercent: 30,
    milestones: ["a", "b", "c"], milestonesDone: 2, progressAt: Date.now() },
  { stage: "review", weight: 15, status: "pending" },
  { stage: "testing", weight: 15, status: "pending" },
  { stage: "release", weight: 10, status: "pending" },
]));
bench("decisionDisplayModel", () => decisionDisplayModel({
  id: 1, question: "内部路由顺序选哪个", category: "内部路由/派单顺序", actionType: "route",
  tier: "A", recommendation: "先派后端", reason: "依赖在后端",
  options: ["先派后端", "先派前端"], state: "awaiting", createdAt: Date.now(), expiredAt: null,
}));

console.log(evidence.ok ? "ALL CHECKS PASS" : "CHECKS FAILED");
process.exit(evidence.ok ? 0 : 1);
