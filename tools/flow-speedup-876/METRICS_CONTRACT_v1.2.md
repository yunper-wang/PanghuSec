# 提速指标口径 v1.2（#881 返工，继承 #876 v1.1，修 #877 B4）

角色：数据工程师（十角色共用同一 AI 大脑）。用户决策不变：整包开 PR 影子、
A15/B60 暂定、自动推进保持关。本件不推送/不合并/不发布。口径不清不交付。

## 通用契约（不变）
存储 UTC ISO8601 `Z`，汇报 Asia/Shanghai；时长秒。n≥20 报 p50/p95/max，
n<20 逐值+中位标小样本。同 workflow/event/分支类/结论类才可比；
cancelled/skipped 不入时长分母单计数。提速宣称须同口径 p50 与 p95 同降
且护栏（漏选/flaky 分歧/缓存污染/越红线自动推进）不劣化。
`decision_auto_advance` 恒 false，A=15min/B=60min 仅暂定，超时只标 expired
保持 awaiting 不自动执行；自动推进次数 >0 即事故。CI 红只挡最终交付。

## M1 CI 时长（不变）
workflow 墙钟 = `updated_at − run_started_at`；分子=窗内已完成 run 墙钟，
分母=窗内已完成 run 数（workflow×event 分组）。来源 Actions API + run 页 URL。
基线（#876，来源 https://github.com/yunper-wang/PanghuSec/actions 2026-12-26
公开页样本）：Rust 中位 374s（232/374/408，n=3）、Frontend 完整 335s（n=1）、
Docker PR 700s（n=1）。代码内硬编码上限基线（旧 408）已删除，不再误导对比。

## M2 受影响测试与影子对照（B4 修复，四集契约）
输入四集 fullRan/fullFailed/incRan/incFailed（`shadow_compare.py compare`，
旧三集输入直接报错 exit 2，不猜 fullRan）：
- 漏跑 missed = fullFailed − incRan；漏选率 = |missed|/|fullFailed|。
  fullFailed=0 时分母 0 → leakRate=null、leak_status=unmeasured，**不报 0 达标**。
- 分歧 divergence = 两边都跑但结论不一致者（flaky 信号），>0 即本 run 不 pass 并上报。
- 浪费 waste = incRan − fullRan（跑了全量集之外的测试，正常 0）。旧定义
  ran−failures 把全过正常执行全算浪费，已废弃（评审探针全过 waste=3 → 现 0）。
- 选中率 = |incRan∩fullRan|/|fullRan|，savedRate=1−选中率，仅执行量代理，
  不是墙钟削减，禁止冒充提速。Rust 以 crate 包数（full=9）、前端以 spec 为单位，不合并。
- 输入一致性 fail-closed：failed⊆ran、fullRan 非空，否则 valid=false/pass=false。
- 单 run pass 只表示未观察到漏跑/分歧；影子毕业须 n≥30、漏测=0、长官批准。

## M3 缓存命中（B4 修复，按类拆分）
按 kind 分开（rust-test/rust-clippy/npm/playwright/docker-gha/pip），
**不提供合并命中率**（mergedHitRate=null 并注明原因）。
npm/playwright/pip：exact/(exact+miss)；rust/docker：exact/(exact+partial+miss)，
partial≠hit（下界）。cold-no-restore 不入命中分母，单报
warmMissRate=cold/(exact+partial+miss+cold)。无 kind/result 的旧式 {hit} 行
计 invalid 不可测，不并入。来源 workflow summary `cache-telemetry` 行；
无遥测行=不可测。目标 ≥70% 仍未达证（无 runner 数据）。

## M4 重跑 / M5 等待（口径不变，采集字段对齐）
M4：同 SHA 重跑墙钟，failed-only/full 分开，saved_vs_full 与墙钟分开报，
attempt 上限 2（API 实查为准，见 B3 由 DevOps 线修执行侧）；同 SHA 先红后绿标 flaky。
M5：CI 排队=run_started−created；决策等待=answered−notice（红线单列，
影子期只测等待与 expired 次数，自动推进须恒 0）；拆解/排队分开，禁止合成。

## 采集表契约 v1.2
`shadow_collection.csv` 45 列（v1.1 33 列 + compare 12 列：
full_ran_n/full_failed_n/inc_ran_n/inc_failed_n/missed_n/divergence_n/waste_n/
leak_rate/leak_status/selection_rate/compare_valid/compare_pass），0 数据行
（影子未跑不编造）。`validate_collection.py` 校验：表头逐字、主键
(run_id,job_id,cache_kind) 不重复（幂等回填同键覆盖）、时间戳 UTC 且
queue/wall 可复算 ±2s、cache_result 枚举与 partial 适用类、leak_rate 与
missed/full_failed 一致且零分母禁填 0、compare_pass 须 valid 且 missed=
divergence=0、decision_auto_advance 恒 false、source_url 必填。
血缘：selection.json + cache-telemetry + Actions API → 本表 → M1–M5 汇报，
每行可回溯 run 页。

## 与其他阻塞项的边界（数据线负责/不负责）
本线已修 B4 全部 + B2 的度量产出契约（compare 字段/校验/采集表）。
B1 gate 逐区域核对、B2 增量真跑测试与 workflow 接线 compare 工件、
B3 rerun 执行侧、B5/B4(安全) Action 锁 SHA 与 CODEOWNERS、B5(安全) 展示层
fail-open，属 DevOps/全栈线并行返工；数据线提供其接线所需的字段与校验器，
接线未完成前影子数据仍不可宣称漏跑=0（与评审结论一致，不越界代修冒充完成）。

## 修订（#918，#885 B1）
- base 不可用退化全量的 run：`baseAvailable=false`、`countsTowardShadowGraduation=false`，
  不计入影子毕业样本 n（增量==全量时漏跑=0 无证明力）；采集时按此字段过滤后再数 n≥30。

## 修订（#2270，影子 PR #3 首跑失败的数据口径）
- 首跑 run（changes exit 2、plan 未产出）：compare 未产出，leak_status 记
  unmeasured、compare_valid=false，**不计入影子毕业样本 n**，不得以
  「增量 job 全 skipped」冒充漏跑=0；采集表仍 0 数据行，不回填编造行。
- 根因已定位为分片清单 crate 名错误（panghusec-server→csai-server，
  #2270 已修+回归测试）；修复后首个 plan valid 且 baseAvailable=true 的
  run 才开始计毕业样本。
- 既有面失败（前端 menu-fix spec、trivy zip CVE）与本优化无关，采集时
  按 job 结论如实记 failure 并标注既有面，不剔除、不重跑洗绿；flaky
  隔离须同 SHA 间歇证据，无证据不登记 quarantine。

## 修订（#2379，影子 PR #3 第4次复检的数据口径）
- 本 run 实测：compare valid=true、missed=[]、leakRate=0.0（measured，
  分母 fullFailed=4）、selectionRate=1.0（改动面大、全量触发）、
  divergence=[frontend:ui, proxy:pool]、pass=false。**不计干净毕业样本**：
  全量触发对收窄无证明力，且分歧未清；leakRate=0 只证明本 run 未漏跑，
  不构成漏选率达标（仍须 n≥30 干净样本+长官批准）。
- 分歧定性：frontend:ui（全量侧漏装 Playwright 浏览器）、proxy:pool
  （全量侧系统 Python+两版 httpx 共用环境 vs 增量 3.11 独立 job）、
  security:scan 全量侧失败（cargo-audit 0.22.2 需 rustc≥1.95、全量 job
  钉项目工具链 1.90 装不上）均为增量/全量**环境不对齐的结构性分歧**，
  不是同环境同 SHA 翻转的 flaky 证据：不登记 quarantine、不重跑洗绿；
  环境对齐（Playwright 同键缓存+安装、proxy 3.11+独立 venv、audit 专用
  工具链 1.95.0）由并行线落地后，下轮同口径复测才可判真 flaky/真失败。
- 数据保真（本线 #2379 落地）：full-results 工件新增 subOutcomes 原始
  子步结论与 incomparable 列表；聚合单源 `shadow_collect.aggregate_sub_outcomes`，
  shadow-compare 重算与 workflow 自报不一致即 valid=false；子步
  skipped/cancelled 混杂的 suite 记 incomparable（不计 ran、不洗绿）。
  compare 工件新增 cleanSample：pass 且无 incomparable 且 base 可用且
  非 fullRun 才为干净毕业样本；采集表 45 列契约不变（新字段只进工件）。
- 既有面失败如实记：rust:clippy nonminimal_bool、cargo-audit 两条
  advisory（curve25519-dalek/libsqlite3-sys）为既有代码/依赖面，
  采集不剔除；zip CVE 已由安全批次清零（trivy 0 命中）如实记。
