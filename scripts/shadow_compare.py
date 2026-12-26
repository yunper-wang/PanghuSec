#!/usr/bin/env python3
"""影子对照 + 缓存度量（#881 返工，口径对齐 #876 v1.2）。

compare 四集输入：fullRan/fullFailed/incRan/incFailed。
- missed（选择漏跑）= fullFailed - incRan；漏选率 = |missed|/|fullFailed|，
  fullFailed 为空时分母为 0 -> leakRate=None、status=unmeasured，绝不报 0 达标。
- divergence（同测结果分歧/flaky 信号）= (incRan∩fullRan) 中两边结论不一致者：
  (incFailed - fullFailed) ∪ (fullFailed ∩ incRan - incFailed)。
- waste（真浪费）= incRan - fullRan（增量跑了全量集之外的测试，正常应为 0）；
  旧定义 ran-failures 把全过时的正常执行全算浪费，已废弃。
  收窄收益另报 selectionRate=|incRan∩fullRan|/|fullRan|、savedRate=1-selectionRate，
  这是执行量代理，不是墙钟削减（#876 M2）。
- 输入一致性：failed 必须 ⊆ ran、fullRan 非空，否则 valid=False、pass=False。
- pass 仅当 valid 且 missed=0 且 divergence=0；但 leakRate 未测时 pass 只表示
  "本 run 未观察到漏跑/分歧"，不构成影子达标宣称（达标须 n>=30 且漏测=0，#876）。
cache_metrics 按 #876 M3 按 kind 分开，禁止合并命中率：
  npm/playwright: exact/(exact+miss)；rust-*/docker-gha: exact/(exact+partial+miss)
  （partial 不是 hit，计入分母不计分子，为下界口径）；
  cold-no-restore 不入命中分母，单报 warmMissRate=cold/应查数(exact+partial+miss+cold)。
  无 kind/result 的旧式 {hit:bool} 行不可测，计入 invalid，不并入任何命中率。
基线常量已删除：墙钟基线以 #876 表为准（Rust 中位 374s n=3 等），不在代码里硬编码上限冒充基线。
"""
import argparse, json, sys
from collections import Counter, defaultdict

CACHE_KINDS = {"rust-test", "rust-clippy", "npm", "playwright", "docker-gha", "pip"}
CACHE_RESULTS = {"exact", "partial", "miss", "cold-no-restore"}
# npm/playwright 无 partial 语义：partial 出现即数据错误，计 invalid 不入分母
_NO_PARTIAL = {"npm", "playwright", "pip"}

def compare(full_ran, full_failed, inc_ran, inc_failed):
    full_ran, full_failed = set(full_ran or []), set(full_failed or [])
    inc_ran, inc_failed = set(inc_ran or []), set(inc_failed or [])
    errors = []
    if not full_ran:
        errors.append("fullRan empty: shadow comparison unmeasurable")
    if not full_failed <= full_ran:
        errors.append(f"fullFailed not subset of fullRan: {sorted(full_failed-full_ran)}")
    if not inc_failed <= inc_ran:
        errors.append(f"incFailed not subset of incRan: {sorted(inc_failed-inc_ran)}")
    missed = sorted(full_failed - inc_ran)
    both = inc_ran & full_ran
    divergence = sorted((inc_failed & full_ran - full_failed) |
                        (full_failed & inc_ran - inc_failed))
    waste = sorted(inc_ran - full_ran)
    leak_rate = round(len(missed)/len(full_failed), 4) if full_failed else None
    sel = round(len(both)/len(full_ran), 4) if full_ran else None
    valid = not errors
    return {
        "valid": valid, "errors": errors,
        "fullRanCount": len(full_ran), "fullFailedCount": len(full_failed),
        "incRanCount": len(inc_ran), "incFailedCount": len(inc_failed),
        "missed": missed, "missedCount": len(missed), "leakRate": leak_rate,
        "leakStatus": "measured" if full_failed else "unmeasured_no_full_failure",
        "divergence": divergence, "divergenceCount": len(divergence),
        "waste": waste, "wasteCount": len(waste),
        "selectionRate": sel,
        "savedRate": round(1-sel, 4) if sel is not None else None,
        "pass": valid and not missed and not divergence,
        "claim": "no_missed_or_divergence_observed_this_run" if valid and not missed and not divergence
                 else "not_passing",
        "shadowGateNote": "single-run pass is not shadow graduation; requires n>=30, missed=0, owner approval (#876)",
    }

def cache_metrics(rows):
    per = defaultdict(Counter); seconds = defaultdict(float); invalid = []
    for i, r in enumerate(rows or []):
        kind, result = r.get("kind"), r.get("result")
        if kind not in CACHE_KINDS or result not in CACHE_RESULTS or (result == "partial" and kind in _NO_PARTIAL):
            invalid.append({"index": i, "kind": kind, "result": result,
                            "reason": "unknown kind/result or partial not defined for kind; unmeasurable, excluded"})
            continue
        per[kind][result] += 1
        seconds[kind] += float(r.get("seconds") or 0)
    by_kind = {}
    for kind in sorted(per):
        c = per[kind]
        denom = c["exact"] + c["partial"] + c["miss"]  # cold-no-restore 不入分母
        checked = denom + c["cold-no-restore"]
        by_kind[kind] = {
            "exact": c["exact"], "partial": c["partial"], "miss": c["miss"],
            "coldNoRestore": c["cold-no-restore"],
            "hitDenominator": denom,
            "hitRateExact": round(c["exact"]/denom, 4) if denom else None,
            "warmMissRate": round(c["cold-no-restore"]/checked, 4) if checked else None,
            "totalSeconds": seconds[kind],
            "formula": "exact/(exact+miss)" if kind in _NO_PARTIAL else "exact/(exact+partial+miss), partial!=hit (lower bound)",
        }
    # 明确不提供合并命中率：跨类合并违反 #876 M3
    return {"byKind": by_kind, "mergedHitRate": None,
            "mergedHitRateNote": "not provided: cache kinds must not be merged (#876 M3)",
            "invalid": invalid, "invalidCount": len(invalid)}

def main():
    ap = argparse.ArgumentParser(); ap.add_argument("mode", choices=["compare", "cache"])
    ap.add_argument("file"); a = ap.parse_args()
    with open(a.file, encoding="utf-8") as fh:
        d = json.load(fh)
    if a.mode == "compare":
        # 新契约四集必填；旧三集输入缺 fullRan -> 直接报错，不猜
        missing = [k for k in ("fullRan", "fullFailed", "incRan", "incFailed") if k not in d]
        if missing:
            print(json.dumps({"valid": False, "errors": [f"missing required fields: {missing} (four-set contract v1.2)"]}, ensure_ascii=False))
            return 2
        out = compare(d["fullRan"], d["fullFailed"], d["incRan"], d["incFailed"])
    else:
        out = cache_metrics(d)
    print(json.dumps(out, ensure_ascii=False))
    return 0 if out.get("pass", True) else 1

if __name__ == "__main__":
    sys.exit(main())
