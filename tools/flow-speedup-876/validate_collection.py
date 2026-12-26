#!/usr/bin/env python3
"""影子采集表数据契约校验 v1.2（#881，继承 #876 v1.1，仅补 compare 字段）。
一行=一个 run×job（cache 行另以 cache_kind 区分）。校验 fail-closed：
- 表头必须与 CONTRACT_COLUMNS 逐字一致（顺序含），多/缺/重名即红；
- decision_auto_advance 恒 false（红线护栏），decision_tier ∈ {A,B,''} 且
  A=15min/B=60min 仅暂定配置，超时不自动执行——本表只记录，不触发；
- 时间戳 UTC ISO8601 Z；queue_s/wall_s 与时间戳差 ±2s 内一致（可复算）；
- cache_result ∈ {exact,partial,miss,cold-no-restore,''}，partial 仅 rust/docker 类；
- compare 字段一致性：leak_rate = missed_n/full_failed_n（full_failed_n=0 时必须为空
  且 leak_status=unmeasured_no_full_failure，禁止填 0 冒充达标）；
  compare_pass=true 仅当 compare_valid=true 且 missed_n=0 且 divergence_n=0；
- 主键 (run_id,job_id,cache_kind) 不重复（幂等回填：重跑采集同键覆盖而非追加，
  校验器只报重复不静默去重）。0 数据行合法（影子未跑不编造）。
时区：存储 UTC，汇报 Asia/Shanghai。来源 source_url 必填（Actions run 页）。
"""
import csv, sys
from datetime import datetime

CONTRACT_COLUMNS = """contract_version,repo,pr_number,head_sha,base_sha,workflow,event,run_id,run_attempt,job_id,job_name,conclusion,created_at_utc,run_started_at_utc,completed_at_utc,queue_s,wall_s,selection_mode,selection_reason,changed_files_n,selected_suites,selected_n,full_n,fallback_full,cache_kind,cache_result,warm_result,rerun_of_run_id,rerun_scope,decision_tier,decision_auto_advance,source_url,collected_at_utc,full_ran_n,full_failed_n,inc_ran_n,inc_failed_n,missed_n,divergence_n,waste_n,leak_rate,leak_status,selection_rate,compare_valid,compare_pass""".split(",")
CACHE_RESULTS = {"exact","partial","miss","cold-no-restore",""}
NO_PARTIAL_KINDS = {"npm","playwright","pip",""}

def _ts(v):
    return datetime.strptime(v, "%Y-%m-%dT%H:%M:%SZ") if v else None

def validate(path):
    errors, seen = [], {}
    with open(path, newline="", encoding="utf-8") as fh:
        rdr = csv.DictReader(fh)
        if rdr.fieldnames != CONTRACT_COLUMNS:
            return [f"header mismatch: got {rdr.fieldnames}"]
        rows = list(rdr)
    for i, r in enumerate(rows, start=2):
        def err(m): errors.append(f"line {i}: {m}")
        if r["contract_version"] != "1.2": err(f"contract_version={r['contract_version']!r} != 1.2")
        if r["decision_auto_advance"].lower() != "false": err("decision_auto_advance must be false (red line)")
        if r["decision_tier"] not in ("A","B",""): err("decision_tier must be A/B/empty (provisional A15/B60)")
        if not r["source_url"].startswith("https://"): err("source_url required https")
        if r["cache_result"] not in CACHE_RESULTS: err(f"bad cache_result {r['cache_result']!r}")
        if r["cache_result"] == "partial" and r["cache_kind"] in NO_PARTIAL_KINDS:
            err("partial undefined for npm/playwright/pip")
        key = (r["run_id"], r["job_id"], r["cache_kind"])
        if key in seen: err(f"duplicate key {key} first at line {seen[key]}")
        seen[key] = i
        try:
            c, s, done = _ts(r["created_at_utc"]), _ts(r["run_started_at_utc"]), _ts(r["completed_at_utc"])
            if c and s and r["queue_s"] and abs(float(r["queue_s"]) - (s-c).total_seconds()) > 2:
                err("queue_s inconsistent with timestamps")
            if s and done and r["wall_s"] and abs(float(r["wall_s"]) - (done-s).total_seconds()) > 2:
                err("wall_s inconsistent with timestamps")
        except ValueError as e:
            err(f"timestamp not UTC ISO8601 Z: {e}")
        # compare consistency (only when compare fields present)
        if r["full_failed_n"] != "":
            try:
                ff, missed = int(r["full_failed_n"]), int(r["missed_n"] or 0)
                div = int(r["divergence_n"] or 0)
                if ff == 0:
                    if r["leak_rate"] != "": err("leak_rate must be empty when full_failed_n=0 (unmeasured, not 0)")
                    if r["leak_status"] != "unmeasured_no_full_failure": err("leak_status must be unmeasured_no_full_failure")
                else:
                    if not r["leak_rate"] or abs(float(r["leak_rate"]) - missed/ff) > 0.001:
                        err("leak_rate != missed_n/full_failed_n")
                if r["compare_pass"].lower() == "true" and not (
                        r["compare_valid"].lower() == "true" and missed == 0 and div == 0):
                    err("compare_pass=true requires valid and missed=0 and divergence=0")
            except ValueError:
                err("compare numeric fields not integers")
    return errors

if __name__ == "__main__":
    errs = validate(sys.argv[1] if len(sys.argv) > 1 else "shadow_collection.csv")
    print("\n".join(errs) if errs else "OK: contract v1.2 valid")
    sys.exit(1 if errs else 0)
