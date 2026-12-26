#!/usr/bin/env python3
"""增量 CI 受影响判定（#874，按 #873 设计 §3.1 三层 fail-closed）。

L1 区域层复用 changed_areas.detect（唯一映射实现，不另写一份）；
L2 包层：Rust 按 crate 依赖图取变更 crate + 全部反向依赖；前端/Python 按
   .github/ci-speedup.config.json 表驱动映射，映射不到 -> 该域全跑；
L3 全量触发器（最高优先）：锁文件/工具链/workflow/门禁脚本/映射表本身、
   push main、tag、dispatch full、空变更集、未知路径、base 不可用。
输出 JSON: {areas, rustPackages, rustShards, frontendGlobs, pythonGlobs,
            fullRun, reasons}。纯函数 decide() 可表驱动测试；workflow 只消费 JSON。
"""
import argparse, json, os, re, subprocess, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from changed_areas import detect, is_known, is_docs_exempt, AREAS

FULL_TRIGGERS = (
    "Cargo.lock", "rust/Cargo.lock", "web/frontend/package-lock.json",
    "rust-toolchain.toml", "rust/rust-toolchain.toml", "requirements.txt",
    ".github/ci-speedup.config.json", "scripts/changed_areas.py",
    "scripts/affected.py", "scripts/flaky_gate.py", "scripts/ci_metrics.py",
    "scripts/latency.py", "scripts/pr_meta_check.py",
)
ALL_FRONTEND = ["web/frontend/tests/*.spec.mjs"]
CRATE_RE = re.compile(r"^[A-Za-z0-9_-]+$")
GLOB_RE = re.compile(r"^[A-Za-z0-9_./*-]+$")
# 区域 -> 影子 workflow 中必须真跑的 job（gate 逐项核对，#882 B1）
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
ALL_PYTHON = ["tests/test_*.py"]

def reverse_closure(changed, deps):
    """deps: {crate: [直接依赖]} -> changed + 全部反向依赖（传递）。"""
    rev = {}
    for crate, ds in deps.items():
        for d in ds:
            rev.setdefault(d, []).append(crate)
    out, stack = set(changed), list(changed)
    while stack:
        for up in rev.get(stack.pop(), []):
            if up not in out:
                out.add(up); stack.append(up)
    return sorted(out)

def deps_from_metadata(meta):
    """cargo metadata JSON -> {workspace crate: [workspace 内直接依赖]}。"""
    members = {p["id"]: p["name"] for p in meta.get("packages", [])}
    ws = set(meta.get("workspace_members", []))
    deps = {}
    for p in meta.get("packages", []):
        if ws and p["id"] not in ws:
            continue
        deps[p["name"]] = [d["name"] for d in p.get("dependencies", [])
                           if d["name"] in set(members.values())]
    return deps

def metadata_index(meta):
    """cargo metadata -> {deps, workspaceCrates, dirToCrate}。workspace 成员是全量集唯一真相（#883 B3）。"""
    deps = deps_from_metadata(meta)
    ws_ids = set(meta.get("workspace_members", []))
    workspace, dir_to_crate = [], {}
    for pkg in meta.get("packages", []):
        if ws_ids and pkg["id"] not in ws_ids:
            continue
        workspace.append(pkg["name"])
        mp = str(pkg.get("manifest_path", ""))
        parts = mp.replace("\\", "/").split("/")
        if "crates" in parts:
            i = parts.index("crates")
            if i + 1 < len(parts):
                dir_to_crate[parts[i + 1]] = pkg["name"]
    return {"deps": deps, "workspaceCrates": sorted(workspace), "dirToCrate": dir_to_crate}

def decide(files, config, deps=None, event="pull_request", ref="", workspace_crates=None, dir_to_crate=None, base_available=True):
    files = [f.strip() for f in files if f and f.strip()]
    reasons, full = [], False
    shards_cfg = config.get("rustShards", {})
    errors = []
    shard_crates = sorted({c for cs in shards_cfg.values() for c in cs})
    for c in shard_crates:
        if not CRATE_RE.match(str(c)):
            errors.append(f"非法 crate 名（白名单 ^[A-Za-z0-9_-]+$）: {c!r}")
    # 全量集以 cargo metadata workspace 成员为准，配置只能分片不能缩小全量（#883 B3）
    if workspace_crates is not None:
        all_crates = sorted(workspace_crates)
        for c in all_crates:
            if not CRATE_RE.match(str(c)):
                errors.append(f"非法 workspace crate 名: {c!r}")
        missing = sorted(set(all_crates) - set(shard_crates))
        extra = sorted(set(shard_crates) - set(all_crates))
        if missing or extra:
            errors.append(f"分片并集 != workspace 全集: 未分片={missing} 配置多余={extra}")
    else:
        all_crates = shard_crates
    if event == "push" and ref in ("refs/heads/main", "main"):
        full, reasons = True, ["push main 全量"]
    if ref.startswith("refs/tags/"):
        full, reasons = True, ["tag 全量"]
    if event == "workflow_dispatch_full":
        full, reasons = True, ["dispatch full 全量"]
    if not base_available:
        full, reasons = True, reasons + ["base 不可用保守全跑（本次未测收窄，不计入影子毕业样本）"]
    if not files:
        full, reasons = True, reasons + ["空变更集保守全跑"]
    unknown = [f for f in files if not is_known(f)]
    if unknown:
        full, reasons = True, reasons + [f"未知路径保守全跑: {unknown}"]
    for f in files:
        if f in FULL_TRIGGERS or f.startswith(".github/workflows/") or f == "rust/Cargo.toml":
            full = True; reasons.append(f"全量触发器: {f}")
    areas_map = detect(files) if files else {a: True for a in AREAS}
    if full:
        areas_map = {a: True for a in AREAS}
    areas = sorted(a for a, v in areas_map.items() if v)
    # L2 Rust
    if full or areas_map.get("rust"):
        changed_crates = set()
        for f in files:
            parts = f.split("/")
            if len(parts) >= 4 and parts[:2] == ["rust", "crates"]:
                # 目录名 != crate 名时以 metadata manifest_path 映射为准；映射不到保守全 crate
                crate = (dir_to_crate or {}).get(parts[2], parts[2] if dir_to_crate is None else None)
                if crate:
                    changed_crates.add(crate)
                else:
                    changed_crates.update(all_crates)
                    reasons.append(f"crate 目录无 metadata 映射，保守全 crate: {parts[2]}")
            elif f.startswith("rust/") and not f.startswith("rust/crates/"):
                changed_crates.update(all_crates); reasons.append(f"rust 非 crate 路径全 crate: {f}")
        if full or not changed_crates:
            rust_packages = all_crates
            if areas_map.get("rust") and not full:
                reasons.append("rust 区域命中但无 crate 定位，保守全 crate")
        elif deps:
            rust_packages = reverse_closure(changed_crates, deps)
            reasons.append(f"crate 反向依赖闭包: {sorted(changed_crates)} -> {rust_packages}")
        else:
            rust_packages = all_crates
            reasons.append("无 cargo metadata 依赖图，保守全 crate")
    else:
        rust_packages = []
    rust_shards = {s: [c for c in cs if c in rust_packages]
                   for s, cs in shards_cfg.items()}
    rust_shards = {s: cs for s, cs in rust_shards.items() if cs}
    # L2 前端 / Python（映射不到 -> 该域全跑）
    def mapped(area, table, all_globs, prefixes):
        if full:
            return list(all_globs)
        if not areas_map.get(area):
            return []
        globs, unmapped = set(), []
        for f in files:
            if is_docs_exempt(f):
                continue
            hit = [g for row in table if f.startswith(row["prefix"]) for g in row["globs"]]
            if hit:
                globs.update(hit)
            elif any(f.startswith(p) for p in prefixes):
                unmapped.append(f)
        if unmapped:
            reasons.append(f"{area} 未映射路径保守全跑: {unmapped}")
            return list(all_globs)
        return sorted(globs) or list(all_globs)
    frontend = mapped("frontend", config.get("frontendMap", []), ALL_FRONTEND,
                      ("web/frontend/", "web/static/"))
    python = mapped("flow", config.get("pythonMap", []), ALL_PYTHON,
                    ("scripts/", "tests/"))
    if workspace_crates is None and (full or areas_map.get("rust")):
        errors.append("缺 cargo metadata：全量 crate 集无真相源，判定无效（fail-closed，CI 必须喂 --metadata）")
    for label, globs in (("frontendGlobs", frontend), ("pythonGlobs", python)):
        for g in globs:
            if not GLOB_RE.match(g) or ".." in g:
                errors.append(f"非法 {label} glob（防 shell 注入）: {g!r}")
    for c in rust_packages:
        if not CRATE_RE.match(str(c)):
            errors.append(f"非法 rustPackages crate 名: {c!r}")
    expected = sorted({j for a in areas for j in AREA_JOBS.get(a, [])})
    return {"areas": areas, "rustPackages": rust_packages, "rustShards": rust_shards,
            "frontendGlobs": frontend, "pythonGlobs": python,
            "fullRun": full, "reasons": reasons, "valid": not errors, "errors": errors,
            "workspaceCrates": all_crates if workspace_crates is not None else None,
            "expectedJobs": expected, "unconditionalJobs": list(UNCONDITIONAL_JOBS),
            "allConditionalJobs": list(ALL_CONDITIONAL_JOBS),
            "baseAvailable": bool(base_available),
            # #885 B1: base 不可用退化全量时增量==全量,漏跑=0 无证明力,不计毕业样本
            "countsTowardShadowGraduation": bool(base_available)}

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base"); ap.add_argument("--head", default="HEAD")
    ap.add_argument("--event", default="pull_request"); ap.add_argument("--ref", default="")
    ap.add_argument("--config", default=".github/ci-speedup.config.json")
    ap.add_argument("--metadata", help="cargo metadata JSON 文件（可选，缺失则 rust 保守全 crate）")
    ap.add_argument("--format", default="json")
    ap.add_argument("--base-available", choices=["true","false"], default="true")
    a = ap.parse_args()
    with open(a.config, encoding="utf-8") as fh:
        config = json.load(fh)
    if a.base:
        try:
            out = subprocess.check_output(["git", "diff", "--name-only", f"{a.base}...{a.head}"],  # merge-base diff
                                          text=True)
            files = out.splitlines()
        except subprocess.CalledProcessError:
            files = []; a.base_available = "false"  # base 不可用 -> 保守全跑且不计毕业样本
    else:
        files = sys.stdin.read().splitlines()
    deps = workspace = dir_map = None
    if a.metadata and os.path.exists(a.metadata):
        with open(a.metadata, encoding="utf-8") as fh:
            idx = metadata_index(json.load(fh))
        deps, workspace, dir_map = idx["deps"], idx["workspaceCrates"], idx["dirToCrate"]
    plan = decide(files, config, deps, a.event, a.ref, workspace, dir_map, base_available=(a.base_available == "true"))
    print(json.dumps(plan, ensure_ascii=False))
    if not plan["valid"]:
        # #2270: workflow 用 $(...) 捕获 stdout，错误只进 JSON 会被吞、CI 日志只剩 exit 2
        for e in plan["errors"]:
            print(f"::error::affected plan invalid: {e}", file=sys.stderr)
        return 2
    return 0

if __name__ == "__main__":
    sys.exit(main())
