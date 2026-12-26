#!/usr/bin/env python3
"""时延度量唯一口径实现（#817 契约 v1.0，返工 #834 定版）。

三处实现共用本契约、禁止各自近似（#818 B6）：
- 本文件：Python 规范实现，ci_metrics.py 直接引用；
- workspace/flow-809/flow-engine.mjs：JS 镜像实现，同公式同测试向量；
- SQL 侧：percentile_cont(p) WITHIN GROUP (ORDER BY total_s)，与此处线性插值一致。

口径（变更须升版，旧版可复算）：
- 主指标 pr_to_delivery_latency = delivered_at - ready_at（秒，墙钟）。
  ready_at = PR 首次转 Ready for review；从未 Draft 用 opened_at；Draft 期间不计时。
  delivered_at = 合并后主干 CI 全绿且产物可得（或空间验收回执），须在需求单预声明；
  未声明/未接入记 NA，严禁用 created→merged 或空间任务时延冒充。
- 分位数 percentile_cont 线性插值 rank=p*(n-1)；禁止最近秩/round 近似/均值代替。
- 样本门槛：n<5 只列原始值；5<=n<20 报 P50、P90=NA；n>=20 报 P50/P90。数字必带 n。
- 存储 UTC ISO-8601，展示与窗口切分 Asia/Shanghai，窗口按 delivered_at 上海日期归属。
- 分段（排队/检查/评审/集成/CI）可重叠，分段和 != 总时延；归因看最后满足的门禁。
- 排除（Draft 未 Ready 关闭/bot/纯文档/revert/重复关闭）带 excluded_reason 单独计数；
  未交付开放 PR 记删失并报 WIP age；返工不重置 t0；外部阻塞双报 total/net。
"""
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

CONTRACT_VERSION = "latency-v1.0"
DISPLAY_TZ = ZoneInfo("Asia/Shanghai")
MIN_SAMPLE_FOR_TARGET = 10
TARGET_P50_CHANGE_PCT = -30


def parse(ts):
    """ISO-8601 -> aware datetime；无时区视为非法返回 None（不猜时区）。"""
    if not ts:
        return None
    try:
        dt = datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo is not None else None


def percentile_cont(values, p):
    """连续分位数线性插值，p in [0,1]。空集/非法返回 None。"""
    s = sorted(v for v in values if isinstance(v, (int, float)) and v == v)
    if not s or not (0 <= p <= 1):
        return None
    rank = p * (len(s) - 1)
    lo, hi = int(rank // 1), min(len(s) - 1, int(rank // 1) + 1)
    if lo == hi:
        return float(s[lo])
    return s[lo] + (s[hi] - s[lo]) * (rank - lo)


def summarize(values):
    """按样本门槛汇总：n<5 原始值，5<=n<20 只 P50，n>=20 P50/P90。"""
    vals = [float(v) for v in values if isinstance(v, (int, float))]
    n = len(vals)
    if n < 5:
        return {"n": n, "p50_s": None, "p90_s": None, "raw_values_s": vals,
                "note": "n<5 只列原始值"}
    if n < 20:
        return {"n": n, "p50_s": percentile_cont(vals, 0.50), "p90_s": None,
                "note": "5<=n<20 报 P50，P90=NA（n<20）"}
    return {"n": n, "p50_s": percentile_cont(vals, 0.50),
            "p90_s": percentile_cont(vals, 0.90), "note": "n>=20 报 P50/P90"}


def _sec(a, b):
    return (b - a).total_seconds() if a and b and b >= a else None


def pr_latency(pr):
    """一行一 PR 的分段时延。字段缺失记 None（NA），不记 0、不冒充。

    输入字段（GitHub webhook/API staging 归一后）：opened_at, ready_at, was_draft,
    first_required_check_started_at, checks_passed_at, first_review_at, approved_at,
    merge_queue_entered_at, merged_at, post_merge_ci_passed_at, delivered_at,
    blocked_external_s, excluded_reason, state。
    """
    ready = parse(pr.get("ready_at")) or (None if pr.get("was_draft") else parse(pr.get("opened_at")))
    delivered = parse(pr.get("delivered_at"))
    checks_start = parse(pr.get("first_required_check_started_at"))
    checks_passed = parse(pr.get("checks_passed_at"))
    approved = parse(pr.get("approved_at"))
    merged = parse(pr.get("merged_at"))
    queue_in = parse(pr.get("merge_queue_entered_at"))
    # 偏序单调（#835 R5，与 JS 镜像同约束）：检查与评审并行，approved 可早于
    # checks_passed（合法流），只校验真实先后约束，违例逐对列明。
    first_review = parse(pr.get("first_review_at"))
    post_merge = parse(pr.get("post_merge_ci_passed_at"))
    pairs = [
        ("ready_at", ready, "first_required_check_started_at", checks_start),
        ("first_required_check_started_at", checks_start, "checks_passed_at", checks_passed),
        ("ready_at", ready, "first_review_at", first_review),
        ("first_review_at", first_review, "approved_at", approved),
        ("ready_at", ready, "approved_at", approved),
        ("ready_at", ready, "merge_queue_entered_at", queue_in),
        ("merge_queue_entered_at", queue_in, "merged_at", merged),
        ("checks_passed_at", checks_passed, "merged_at", merged),
        ("approved_at", approved, "merged_at", merged),
        ("merged_at", merged, "post_merge_ci_passed_at", post_merge),
        ("post_merge_ci_passed_at", post_merge, "delivered_at", delivered),
        ("merged_at", merged, "delivered_at", delivered),
        ("ready_at", ready, "delivered_at", delivered),
    ]
    violations = [f"{bn} 早于 {an}，进隔离表告警，不静默修正"
                  for an, a, bn, b in pairs if a and b and b < a]
    monotonic = not violations
    total = _sec(ready, delivered)
    blocked = pr.get("blocked_external_s") or 0
    last_gate = max([t for t in (checks_passed, approved) if t], default=None)
    return {
        "contract_version": CONTRACT_VERSION, "timezone": "Asia/Shanghai",
        "monotonic": monotonic,
        "violations": violations,
        "queue_s": _sec(ready, checks_start),
        "checks_s": _sec(checks_start, checks_passed),
        "review_s": _sec(ready, approved),
        "first_review_s": _sec(ready, first_review),
        "integration_s": _sec(queue_in or last_gate, merged),
        "ci_post_merge_s": _sec(merged, post_merge),
        "total_s": total,
        "net_s": (total - blocked) if total is not None else None,
        "blocked_external_s": blocked,
        "bottleneck": ("checks" if checks_passed >= approved else "review")
                      if checks_passed and approved else None,
        "excluded_reason": pr.get("excluded_reason"),
        "censored": delivered is None and not pr.get("excluded_reason"),
        "delivered_date_shanghai": (delivered.astimezone(DISPLAY_TZ).date().isoformat()
                                    if delivered else None),
    }


def latency_report(prs, baseline_prs=()):
    """主指标报表：排除/删失单独计数，样本不足 target_met=None（布尔不得被消费成达标）。"""
    rows = [pr_latency(p) for p in prs]
    base_rows = [pr_latency(p) for p in baseline_prs]
    cur = [r["total_s"] for r in rows if r["total_s"] is not None and not r["excluded_reason"]]
    base = [r["total_s"] for r in base_rows if r["total_s"] is not None and not r["excluded_reason"]]
    cur_sum, base_sum = summarize(cur), summarize(base)
    enough = len(cur) >= MIN_SAMPLE_FOR_TARGET and len(base) >= MIN_SAMPLE_FOR_TARGET
    p50, base_p50 = cur_sum["p50_s"], base_sum["p50_s"]
    return {
        "contract_version": CONTRACT_VERSION, "timezone": "Asia/Shanghai", "unit": "s",
        "metric": "pr_to_delivery_latency (ready_at->delivered_at)",
        "current": cur_sum, "baseline": base_sum,
        "excluded_n": sum(1 for r in rows if r["excluded_reason"]),
        "censored_n": sum(1 for r in rows if r["censored"]),
        "p50_change_pct": (round((p50 - base_p50) / base_p50 * 100, 1)
                           if enough and p50 is not None and base_p50 else None),
        "target_met": (p50 <= base_p50 * (1 + TARGET_P50_CHANGE_PCT / 100)
                       if enough and p50 is not None and base_p50 else None),
        "note": "样本充足（当前与基线均 >=10），可判 -30% 目标" if enough
                else "样本不足，不得宣称达标（target_met=None）",
    }


def utc_now_iso():
    return datetime.now(timezone.utc).isoformat()
