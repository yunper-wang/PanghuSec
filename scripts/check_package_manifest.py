#!/usr/bin/env python3
"""整包清单完整性校验（#885 B4 / #918）。

整包 = ci-parallel-816 + flow-speedup-826 + ci-speedup-874 + flow-speedup-875
+ flow-speedup-876 + flow-809（flow-engine 依赖）。推送阶段按 package-manifest.json
一次批量落地；本校验 fail-closed 保证：
- workspace 模式：每包每个文件（除 __pycache__）在清单中恰出现一次、源文件存在；
- 目标路径冲突恰一个 ship=true 胜出，其余 ship=false 并注明被谁取代；
  声明 identical 的冲突须源文件哈希逐字相同；
- shipped workflow 引用的 scripts//flow-809//.github/ 路径都在清单 shipped
  目标内，或在 existingRepoPaths 显式声明为仓库既有文件；
- shipped workflow 全部 uses 锁 40 位 SHA；CODEOWNERS 胜出版覆盖 .github/ 与
  全部 shipped 门禁脚本/flow-809/tools 流程目录；
- flow875 的相对 import 在目标布局下可解析（tools/flow-speedup-875/../flow-speedup-826）。
- repo 模式（入仓后）：全部 shipped 目标在仓库内存在。
CLI: --manifest package-manifest.json [--workspace ~/workspace | --repo .]
"""
import argparse, hashlib, json, os, re, sys

REF_RE = re.compile(r"(?:scripts|flow-809|\.github)/[A-Za-z0-9_./-]+")
USES_RE = re.compile(r"uses:\s*(\S+)")


def check(manifest, workspace=None, repo=None):
    errors = []
    entries = manifest.get("entries") or []
    packs = manifest.get("packs") or []
    existing = set(manifest.get("existingRepoPaths") or [])
    if not entries or not packs:
        return {"pass": False, "errors": ["manifest 缺 entries/packs（fail-closed）"]}
    sources = [e["source"] for e in entries]
    if len(sources) != len(set(sources)):
        errors.append("清单 source 重复")
    shipped = {}
    for e in entries:
        if e.get("ship"):
            if e["target"] in shipped:
                errors.append(f"目标冲突无唯一胜出: {e['target']}")
            shipped[e["target"]] = e
        elif not e.get("supersededBy"):
            errors.append(f"ship=false 未注明 supersededBy: {e['source']}")
    for e in entries:
        if not e.get("ship") and e.get("supersededBy") not in sources:
            errors.append(f"supersededBy 不在清单内: {e['source']} -> {e.get('supersededBy')}")
    if workspace:
        for pack in packs:
            root = os.path.join(workspace, pack)
            if not os.path.isdir(root):
                errors.append(f"包目录不存在: {pack}"); continue
            for dirpath, dirnames, filenames in os.walk(root):
                dirnames[:] = [d for d in dirnames if d != "__pycache__"]
                for fn in filenames:
                    rel = os.path.relpath(os.path.join(dirpath, fn), workspace)
                    if rel not in sources:
                        errors.append(f"包内文件未入清单（推送会漏带）: {rel}")
        for e in entries:
            if not os.path.isfile(os.path.join(workspace, e["source"])):
                errors.append(f"清单源文件不存在: {e['source']}")
        for e in entries:
            if not e.get("ship") and e.get("identical"):
                winner = next((x for x in entries if x["source"] == e["supersededBy"]), None)
                if winner:
                    def h(p):
                        return hashlib.sha256(open(os.path.join(workspace, p), "rb").read()).hexdigest()
                    if h(e["source"]) != h(winner["source"]):
                        errors.append(f"声明 identical 但内容不同: {e['source']} vs {winner['source']}")
        # workflow 引用与 SHA 锁版（读 shipped workflow 源文件）
        for target, e in shipped.items():
            if not (target.startswith(".github/workflows/") and target.endswith(".yml")):
                continue
            text = open(os.path.join(workspace, e["source"]), encoding="utf-8").read()
            for line in text.splitlines():
                m = USES_RE.search(line)
                if m and not re.search(r"@[0-9a-f]{40}$", m.group(1)):
                    errors.append(f"{target} uses 未锁全长 SHA: {line.strip()}")
            for ref in sorted(set(REF_RE.findall(text))):
                ref = ref.rstrip(".")
                if ref.endswith("/*") or "*" in ref:
                    continue
                if ref not in shipped and ref + ".md" not in shipped and ref not in existing:
                    errors.append(f"{target} 引用未入清单且未声明既有: {ref}")
        # CODEOWNERS 覆盖
        co = shipped.get(".github/CODEOWNERS")
        if not co:
            errors.append("清单缺 shipped .github/CODEOWNERS")
        else:
            text = open(os.path.join(workspace, co["source"]), encoding="utf-8").read()
            for needle in ["/.github/", "/flow-809/", "/tools/flow-speedup-826/",
                           "/tools/flow-speedup-875/", "/tools/flow-speedup-876/"]:
                if needle not in text:
                    errors.append(f"CODEOWNERS 未覆盖 {needle}")
            for target in shipped:
                if target.startswith("scripts/") and target.endswith(".py"):
                    if f"/{target} " not in text and "/scripts/ " not in text:
                        errors.append(f"CODEOWNERS 未覆盖门禁脚本 {target}")
    # flow875 相对 import 在目标布局可解析
    if "tools/flow-speedup-875/flow875.mjs" in shipped:
        resolved = os.path.normpath("tools/flow-speedup-875/../flow-speedup-826/speedup.mjs")
        if resolved not in shipped:
            errors.append(f"flow875 import 目标不在清单: {resolved}")
    if repo:
        for target in shipped:
            if not os.path.isfile(os.path.join(repo, target)):
                errors.append(f"repo 内缺 shipped 目标: {target}")
    return {"pass": not errors, "errors": errors,
            "entries": len(entries), "shipped": len(shipped)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--manifest", required=True)
    ap.add_argument("--workspace")
    ap.add_argument("--repo")
    a = ap.parse_args()
    manifest = json.load(open(a.manifest, encoding="utf-8"))
    out = check(manifest, workspace=a.workspace, repo=a.repo)
    print(json.dumps(out, ensure_ascii=False, indent=2))
    return 0 if out["pass"] else 1


if __name__ == "__main__":
    sys.exit(main())
