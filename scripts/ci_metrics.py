#!/usr/bin/env python3
"""CI 时延与 flaky 度量（#816，返工 #834 对齐 #817 契约 v1.0）。

口径唯一来源 scripts/latency.py（percentile_cont 线性插值、样本门槛、
ready_at->delivered_at 主指标）；本文件不再自带近似分位/created->merged 口径。
- run 墙钟 = updated_at - run_started_at，排队 = run_started_at - created_at；
  每 workflow 报 n + P50（n>=5）/ P95（n>=20，否则 NA），快车道 SLO p95<600s
  样本不足记 None（不得宣称达标）。
- flaky 翻转 = 同 head_sha + 同 workflow 先 failure 后 success（passed-on-retry
  计数上报，目标 0 未登记者）。
- PR 主指标只认 ready_at/delivered_at；GitHub PR 列表 JSON 无此二字段时记
  NA（未接入），严禁用 created->merged 冒充 PR 到交付。
用法：python3 scripts/ci_metrics.py runs.json [prs.json]
"""
import json
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import latency


def pct(values, q):
    """percentile_cont（#817 定版），q in [0,1]。"""
    return latency.percentile_cont(values, q)


def fmt(sec):
    return "NA" if sec is None else f"{sec / 60:.1f}m"


def summarize_runs(runs):
    by_wf, queue = defaultdict(list), defaultdict(list)
    outcomes = defaultdict(lambda: defaultdict(int))
    flips, seen_fail = [], {}
    for r in sorted(runs, key=lambda x: x.get("created_at") or ""):
        wf = r.get("name") or "?"
        started = latency.parse(r.get("run_started_at"))
        created = latency.parse(r.get("created_at"))
        updated = latency.parse(r.get("updated_at"))
        if started and updated and r.get("status") == "completed":
            by_wf[wf].append((updated - started).total_seconds())
        if started and created:
            queue[wf].append(max(0.0, (started - created).total_seconds()))
        outcomes[wf][r.get("conclusion") or r.get("status") or "?"] += 1
        key = (r.get("head_sha"), wf)
        if r.get("conclusion") == "failure":
            seen_fail[key] = r.get("id")
        elif r.get("conclusion") == "success" and key in seen_fail:
            flips.append({"head_sha": key[0], "workflow": wf,
                          "failed_run": seen_fail.pop(key), "passed_run": r.get("id")})
    rows = []
    for wf in sorted(by_wf):
        vals, n = by_wf[wf], len(by_wf[wf])
        p50 = pct(vals, 0.50) if n >= 5 else None
        p95 = pct(vals, 0.95) if n >= 20 else None
        rows.append({
            "workflow": wf, "n": n, "p50": p50, "p95": p95, "max": max(vals),
            "raw_values_s": vals if n < 5 else None,
            "queue_p95": pct(queue[wf], 0.95) if len(queue[wf]) >= 20 else None,
            "outcomes": dict(outcomes[wf]),
            "slo_p95_lt_10m": (p95 < 600) if p95 is not None else None,
        })
    return rows, flips


def summarize_prs(prs):
    """#817 主指标；无 ready_at/delivered_at 的 PR 记未接入，不进分母。"""
    report = latency.latency_report(prs)
    return {"contract_version": latency.CONTRACT_VERSION,
            "delivered_n": report["current"]["n"],
            "p50_s": report["current"]["p50_s"], "p90_s": report["current"]["p90_s"],
            "excluded_n": report["excluded_n"], "censored_n": report["censored_n"],
            "note": report["note"] if report["current"]["n"] else
                    "NA（未接入 ready_at/delivered_at 事件源，不报数）"}


def main(argv):
    if len(argv) < 2:
        print(__doc__)
        return 2
    with open(argv[1], encoding="utf-8") as f:
        data = json.load(f)
    runs = data.get("workflow_runs", data) if isinstance(data, dict) else data
    rows, flips = summarize_runs(runs)
    print("| workflow | n | p50 | p95 | max | 排队p95 | p95<10m | 结果分布 |")
    print("|---|---|---|---|---|---|---|---|")
    for r in rows:
        slo = "NA(n<20)" if r["slo_p95_lt_10m"] is None else ("✅" if r["slo_p95_lt_10m"] else "❌")
        print(f"| {r['workflow']} | {r['n']} | {fmt(r['p50'])} | {fmt(r['p95'])} | {fmt(r['max'])} "
              f"| {fmt(r['queue_p95'])} | {slo} | {r['outcomes']} |")
    print(f"\nflaky 翻转（同 SHA 先红后绿，passed-on-retry 计数上报）：{len(flips)}")
    for f in flips:
        print(f"  - {f['workflow']} sha={str(f['head_sha'])[:7]} fail_run={f['failed_run']} pass_run={f['passed_run']}")
    if len(argv) > 2:
        with open(argv[2], encoding="utf-8") as f:
            prs = json.load(f)
        s = summarize_prs(prs if isinstance(prs, list) else prs.get("items", []))
        print(f"\nPR 到交付（#817 ready_at->delivered_at）：delivered_n={s['delivered_n']} "
              f"p50={fmt(s['p50_s'])} p90={fmt(s['p90_s'])} excluded={s['excluded_n']} "
              f"censored={s['censored_n']}；{s['note']}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
