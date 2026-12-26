#!/usr/bin/env python3
"""影子对照采集（#884，修 #882 B2 未接线）：把增量 job 结果与 shadow-full
全量结果组装成 shadow_compare 四集（suite 粒度）并产出 compare 工件。

粒度诚实声明：suite 级（rust:test/rust:clippy/frontend:ui/python:tests/
container:config/docker:slim/proxy:pool/plugin:auth/security:scan +
无条件 secret:scan/meta/flaky:registry），不是单测级；增量子集通过而
全量同 suite 失败即记 missed（选择漏跑），两边结论不一致记 divergence。
单 run pass 只表示未观察到漏跑/分歧，影子毕业须 n>=30+漏测=0+长官批准（#876）。
CLI: --plan --inc-results {job:result} --full-results {ran:[],failed:[]}
     --out compare.json [--summary-md file]；missed/divergence>0 或 invalid exit 1。
"""
import argparse, json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from shadow_compare import compare

JOB_SUITE = {
    "rust-incremental": "rust:test", "rust-clippy": "rust:clippy",
    "frontend-incremental": "frontend:ui", "python-incremental": "python:tests",
    "container-config": "container:config", "docker-slim": "docker:slim",
    "proxy-pool": "proxy:pool", "plugin-auth": "plugin:auth",
    "security-scan": "security:scan", "npm-audit": "frontend:npm-audit",
    "audit-api": "frontend:audit-api", "flow-engine": "flow:engine",
    "secret-scan": "secret:scan", "meta": "meta", "flaky-registry": "flaky:registry",
}
ALL_SUITES = sorted(set(JOB_SUITE.values()))

def collect(plan, inc_results, full):
    expected = list(plan.get("expectedJobs") or []) + list(plan.get("unconditionalJobs") or [])
    inc_ran, inc_failed = [], []
    for job in expected:
        suite = JOB_SUITE.get(job)
        if suite is None:
            continue
        result = (inc_results or {}).get(job)
        if result in ("success", "failure"):
            inc_ran.append(suite)
        if result == "failure":
            inc_failed.append(suite)
        # skipped/cancelled/缺失不计入 ran：full 若失败将记 missed，fail-closed 可见
    full_ran = list((full or {}).get("ran") or [])
    full_failed = list((full or {}).get("failed") or [])
    out = compare(full_ran, full_failed, inc_ran, inc_failed)
    out["granularity"] = "suite"
    out["baseAvailable"] = plan.get("baseAvailable")
    out["countsTowardShadowGraduation"] = plan.get("countsTowardShadowGraduation") is True
    out["incRan"] = sorted(inc_ran); out["incFailed"] = sorted(inc_failed)
    out["fullRan"] = sorted(full_ran); out["fullFailed"] = sorted(full_failed)
    out["collectionRow"] = {  # 对齐 #876 v1.2 compare 列
        "full_ran_n": out["fullRanCount"], "full_failed_n": out["fullFailedCount"],
        "inc_ran_n": out["incRanCount"], "inc_failed_n": out["incFailedCount"],
        "missed_n": out["missedCount"], "divergence_n": out["divergenceCount"],
        "waste_n": out["wasteCount"], "leak_rate": out["leakRate"],
        "leak_status": out["leakStatus"], "selection_rate": out["selectionRate"],
        "compare_valid": out["valid"], "compare_pass": out["pass"],
    }
    return out

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--plan", required=True); ap.add_argument("--inc-results", required=True)
    ap.add_argument("--full-results", required=True); ap.add_argument("--out", required=True)
    ap.add_argument("--summary-md")
    a = ap.parse_args()
    plan = json.load(open(a.plan, encoding="utf-8"))
    inc = json.load(open(a.inc_results, encoding="utf-8"))
    full = json.load(open(a.full_results, encoding="utf-8"))
    out = collect(plan, inc, full)
    with open(a.out, "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, indent=2)
    flag = "PASS（未观察到漏跑/分歧）" if out["pass"] else "FAIL（漏跑/分歧/无效，标红）"
    md = (f"## Shadow compare: {flag}\n\n"
          f"- missed={out['missed']} divergence={out['divergence']} waste={out['waste']}\n"
          f"- leakRate={out['leakRate']} ({out['leakStatus']}) selectionRate={out['selectionRate']}（执行量代理，非墙钟）\n"
          f"- granularity=suite；单 run pass 非影子毕业（须 n>=30+漏测=0+长官批准）\n"
          f"- baseAvailable={out['baseAvailable']} countsTowardShadowGraduation={out['countsTowardShadowGraduation']}"
          + ("" if out['countsTowardShadowGraduation'] else "（base 不可用退化全量，本次未测收窄，不计毕业样本）") + "\n")
    print(md); print(json.dumps(out, ensure_ascii=False))
    if a.summary_md:
        with open(a.summary_md, "a", encoding="utf-8") as fh: fh.write(md)
    return 0 if out["pass"] else 1

if __name__ == "__main__":
    sys.exit(main())
