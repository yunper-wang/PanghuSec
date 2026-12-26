#!/usr/bin/env python3
"""影子聚合门禁（#884 返工，修 #882 B1/#883 B2 fail-open）。

判定抽成纯函数表驱动测试，不靠 YAML 字符串断言：
- plan.valid 必须为 true（metadata 缺失/分片不覆盖/非法 crate 名 -> 红）；
- 无条件 job（secret-scan/meta/flaky-registry）必须 success，纯文档也不例外；
- plan.expectedJobs（命中区域对应 job）必须 success，skipped/缺失/失败 -> 红；
- 未命中区域的 conditional job 必须 skipped，意外 success 同样红（plan 与执行不一致）；
- areas 为空（纯文档）仅当无条件 job 全 success 才绿，零检查永不绿。
CLI: --plan plan.json --results results.json（{job: result}），红 exit 1。
"""
import argparse, json, sys

# gate 内置独立表（#885 B2）：由 plan.areas 独立推导应跑/应跳并与 plan 自报
# 清单交叉核对——判定代码回归出 areas 与 expectedJobs 不一致时零检查不得绿。
# 与 affected.AREA_JOBS 故意双写：改一处漏一处即在 gate 交叉核对时红。
AREA_JOBS = {
    "rust": ["rust-incremental", "rust-clippy"],
    "frontend": ["frontend-incremental", "npm-audit", "audit-api"],
    "container": ["container-config", "docker-slim"],
    "proxy": ["proxy-pool"],
    "plugin": ["plugin-auth"],
    "security": ["security-scan"],
    "flow": ["python-incremental", "flow-engine"],
}
UNCONDITIONAL_JOBS = ["secret-scan", "meta", "flaky-registry"]
ALL_CONDITIONAL_JOBS = sorted({j for js in AREA_JOBS.values() for j in js})

def evaluate(plan, results):
    errors = []
    if not isinstance(plan, dict):
        return {"pass": False, "errors": ["plan 非对象"]}
    if plan.get("valid") is not True:
        errors.append(f"plan.valid != true: {plan.get('errors')}")
    areas = plan.get("areas")
    if not isinstance(areas, list) or not all(isinstance(a, str) for a in areas):
        errors.append(f"plan.areas 非字符串列表: {areas!r}（fail-closed）"); areas = []
    unknown_areas = sorted(set(areas) - set(AREA_JOBS))
    if unknown_areas:
        errors.append(f"plan.areas 含未知区域（gate 无对应 job 表，fail-closed）: {unknown_areas}")
    derived_expected = sorted({j for a in areas for j in AREA_JOBS.get(a, [])})
    unconditional = plan.get("unconditionalJobs") or []
    expected = plan.get("expectedJobs") or []
    all_conditional = plan.get("allConditionalJobs") or []
    if sorted(expected) != derived_expected:
        errors.append(f"plan.expectedJobs 与 areas 独立推导不一致: 自报={sorted(expected)} 推导={derived_expected}（areas={areas}）")
    if sorted(unconditional) != sorted(UNCONDITIONAL_JOBS):
        errors.append(f"plan.unconditionalJobs 与 gate 表不一致: 自报={sorted(unconditional)} 应为={sorted(UNCONDITIONAL_JOBS)}")
    if sorted(all_conditional) != ALL_CONDITIONAL_JOBS:
        errors.append(f"plan.allConditionalJobs 与 gate 表不一致: 自报={sorted(all_conditional)} 应为={ALL_CONDITIONAL_JOBS}")
    # 判定以 gate 独立推导为准，不信任自报清单
    expected, unconditional, all_conditional = derived_expected, list(UNCONDITIONAL_JOBS), list(ALL_CONDITIONAL_JOBS)
    results = results or {}
    for job in unconditional:
        if results.get(job) != "success":
            errors.append(f"无条件 job {job} 结果={results.get(job)!r}，必须 success")
    for job in expected:
        if results.get(job) != "success":
            errors.append(f"命中区域 job {job} 结果={results.get(job)!r}，必须 success（skipped=漏跑）")
    for job in all_conditional:
        if job not in expected and results.get(job) != "skipped":
            errors.append(f"未命中 job {job} 结果={results.get(job)!r}，必须 skipped（与 plan 不一致）")
    unknown = sorted(set(results) - set(unconditional) - set(all_conditional) - {"changes", "shadow-full", "shadow-compare"})
    if unknown:
        errors.append(f"未知 job 结果（plan 未声明）: {unknown}")
    if results.get("changes") not in (None, "success"):
        errors.append(f"changes 结果={results.get('changes')!r}，必须 success")
    return {"pass": not errors, "errors": errors,
            "areas": plan.get("areas"), "expectedJobs": expected,
            "unconditionalJobs": unconditional}

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--plan", required=True); ap.add_argument("--results", required=True)
    a = ap.parse_args()
    with open(a.plan, encoding="utf-8") as fh: plan = json.load(fh)
    with open(a.results, encoding="utf-8") as fh: results = json.load(fh)
    out = evaluate(plan, results)
    print(json.dumps(out, ensure_ascii=False))
    return 0 if out["pass"] else 1

if __name__ == "__main__":
    sys.exit(main())
