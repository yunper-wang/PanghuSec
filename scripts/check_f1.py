#!/usr/bin/env python3
"""F1 guard: publishing must never happen automatically.

Rules (fail-closed; anything unparseable is a failure, never a skip):
  1. No workflow may trigger on tags (push.tags / tags-ignore).
  2. release.yml may only trigger via workflow_dispatch (manual).
  3. Any publish-capable workflow (GitHub Release creation, registry
     login/push, packages:write, ...) may only be workflow_dispatch.
  4. Automatically triggered workflows get no secrets (GITHUB_TOKEN
     excepted), no write permissions, and must declare permissions.
  5. ci-quality.yml must wire audit-api and f1-guard jobs with no
     softening (no job-level `if:`, no continue-on-error, no
     `|| true`-style error swallowing) and no paths filter that could
     keep the gate from ever running on push-to-main / pull_request.
  6. web/frontend/package.json scripts.audit:api must be exactly
     `node tests/api-contract.mjs --strict`.

Stdlib only, so CI needs no extra install. The parser is a strict
indentation reader for the workflow subset this repo uses; it handles
`on:`, `"on":` and `'on':` spellings textually, avoiding the YAML 1.1
`on:` -> boolean True pitfall entirely.

Usage: python3 scripts/check_f1.py [--workflows .github/workflows]
                                   [--root .]
Exit code 0 = pass, 1 = at least one problem (printed one per line).
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

EXPECTED_AUDIT_API = "node tests/api-contract.mjs --strict"

PUBLISH_PATTERNS = [
    (re.compile(r"\bgh\s+release\s+(create|edit|upload|delete)\b"),
     "gh release mutation"),
    (re.compile(r"docker/login-action"), "registry login action"),
    (re.compile(r"^\s*push:\s*true\s*$", re.M), "image push: true"),
    (re.compile(r"\bdocker\s+push\b"), "docker push"),
    (re.compile(r"softprops/action-gh-release"), "release action"),
    (re.compile(r"pypa/gh-action-pypi-publish"), "pypi publish action"),
    (re.compile(r"^\s*packages:\s*write\s*$", re.M), "packages: write"),
]

SECRET_RE = re.compile(r"secrets\.([A-Za-z0-9_]+)")
WRITE_PERM_RE = re.compile(r"^\s{2,}([A-Za-z-]+):\s*write\s*$", re.M)
SWALLOW_RE = re.compile(r"(\|\|\s*(true|echo|exit\s+0)\b|;\s*true\b)")


class Workflow:
    """Minimal strict reader: top-level keys, triggers, jobs."""

    def __init__(self, path: Path, text: str):
        self.path = path
        self.name = path.name
        self.text = text
        self.problems: list[str] = []
        # Full-line comments never count as capability or wiring.
        self.code = "\n".join(
            line for line in text.splitlines()
            if not line.lstrip().startswith("#")
        )
        self.top: dict[str, list[str]] = {}
        self._split_top()
        self.triggers = self._triggers()
        self.jobs = self._jobs()

    def _fail(self, msg: str) -> None:
        self.problems.append(f"{self.name}: {msg}")

    def _split_top(self) -> None:
        if not self.code.strip():
            self._fail("empty workflow file")
            return
        if "\t" in self.code:
            self._fail("tab indentation is not valid workflow YAML")
        current = None
        for line in self.code.splitlines():
            if not line.strip():
                continue
            if not line[0].isspace():
                m = re.match(r"""^["']?([A-Za-z0-9_-]+)["']?\s*:(.*)$""", line)
                if not m:
                    self._fail(f"unparseable top-level line: {line!r}")
                    current = None
                    continue
                key, rest = m.group(1), m.group(2).strip()
                if key in self.top:
                    self._fail(f"duplicate top-level key {key!r}")
                current = key
                self.top[key] = [rest] if rest else []
            elif current is not None:
                self.top[current].append(line)
        for required in ("on", "jobs"):
            if required not in self.top:
                self._fail(f"missing top-level {required!r} (fail-closed)")

    def _triggers(self) -> dict[str, list[str]]:
        """trigger name -> its sub-key lines (indent >= 4)."""
        lines = self.top.get("on", [])
        triggers: dict[str, list[str]] = {}
        if lines and not lines[0].startswith(" "):
            # Inline form: `on: push` or `on: [push, pull_request]`.
            inline = lines[0].strip("[]")
            for item in inline.split(","):
                item = item.strip().strip("'\"")
                if item:
                    triggers[item] = []
            return triggers
        current = None
        for line in lines:
            m = re.match(r"^  ([A-Za-z0-9_-]+)\s*:(.*)$", line)
            if m:
                current = m.group(1)
                triggers[current] = [m.group(2).strip()] if m.group(2).strip() else []
            elif current is not None:
                triggers[current].append(line)
        if "on" in self.top and not triggers:
            self._fail("could not parse any trigger under 'on:' (fail-closed)")
        return triggers

    def _jobs(self) -> dict[str, list[str]]:
        jobs: dict[str, list[str]] = {}
        current = None
        for line in self.top.get("jobs", []):
            m = re.match(r"^  ([A-Za-z0-9_-]+)\s*:\s*$", line)
            if m:
                current = m.group(1)
                jobs[current] = []
            elif current is not None:
                jobs[current].append(line)
        if "jobs" in self.top and not jobs:
            self._fail("could not parse any job under 'jobs:' (fail-closed)")
        return jobs

    @property
    def automatic(self) -> bool:
        return any(t != "workflow_dispatch" for t in self.triggers)


def check_workflow(wf: Workflow) -> list[str]:
    problems = list(wf.problems)

    # Rule 1: no tag triggers anywhere.
    for trigger, sub in wf.triggers.items():
        for line in sub:
            if re.match(r"^\s+(tags|tags-ignore)\s*:", line):
                problems.append(
                    f"{wf.name}: tag trigger under {trigger!r} is forbidden "
                    "(publishing must be manual)")

    # Rule 2: release.yml is manual-only.
    if wf.name == "release.yml" and set(wf.triggers) != {"workflow_dispatch"}:
        problems.append(
            f"release.yml: triggers must be exactly workflow_dispatch, "
            f"got {sorted(wf.triggers)}")

    # Rule 3: publish capability implies manual-only.
    for pattern, label in PUBLISH_PATTERNS:
        if pattern.search(wf.code) and wf.automatic:
            problems.append(
                f"{wf.name}: publish-capable ({label}) but automatically "
                f"triggered by {sorted(wf.triggers)}; workflow_dispatch only")

    # Rule 4: automatic workflows are read-only and secret-free.
    if wf.automatic:
        if "permissions" not in wf.top:
            problems.append(
                f"{wf.name}: automatic workflow must declare top-level "
                "permissions (fail-closed)")
        for perm in WRITE_PERM_RE.findall("\n".join(wf.top.get("permissions", []))):
            problems.append(
                f"{wf.name}: automatic workflow has write permission {perm!r}")
        if re.search(r"^permissions:\s*write-all\s*$", wf.code, re.M):
            problems.append(f"{wf.name}: permissions: write-all is forbidden")
        for secret in sorted(set(SECRET_RE.findall(wf.code))):
            if secret != "GITHUB_TOKEN":
                problems.append(
                    f"{wf.name}: automatic workflow references secrets.{secret}")
    return problems


def check_ci_quality(wf: Workflow) -> list[str]:
    problems: list[str] = []
    if "push" not in wf.triggers or "pull_request" not in wf.triggers:
        problems.append(
            "ci-quality.yml: must trigger on push and pull_request, "
            f"got {sorted(wf.triggers)}")
    for trigger in ("push", "pull_request"):
        for line in wf.triggers.get(trigger, []):
            if re.match(r"^\s+(paths|paths-ignore)\s*:", line):
                problems.append(
                    f"ci-quality.yml: {trigger} paths filter could keep "
                    "the gate from running; remove it")
    push_lines = "\n".join(wf.triggers.get("push", []))
    if "branches" in push_lines and "main" not in push_lines:
        problems.append("ci-quality.yml: push trigger must include main")

    expected_runs = {
        "audit-api": ["npm run audit:api"],
        "f1-guard": ["scripts/check_f1.py", "test_check_f1"],
    }
    for job, needles in expected_runs.items():
        if job not in wf.jobs:
            problems.append(f"ci-quality.yml: missing required job {job!r}")
            continue
        body_lines = wf.jobs[job]
        body = "\n".join(body_lines)
        for line in body_lines:
            if re.match(r"^    if\s*:", line):
                problems.append(
                    f"ci-quality.yml: job {job!r} has a job-level if: "
                    "(gate must not be conditional)")
            if "continue-on-error" in line:
                problems.append(
                    f"ci-quality.yml: job {job!r} uses continue-on-error "
                    "(gate must not be softened)")
            if SWALLOW_RE.search(line):
                problems.append(
                    f"ci-quality.yml: job {job!r} swallows errors: "
                    f"{line.strip()!r}")
        for needle in needles:
            if needle not in body:
                problems.append(
                    f"ci-quality.yml: job {job!r} must run {needle!r}")
    if "audit-api" in wf.jobs:
        body = "\n".join(wf.jobs["audit-api"])
        if "web/frontend" not in body:
            problems.append(
                "ci-quality.yml: audit-api must run in web/frontend")
    return problems


def check_package_json(root: Path) -> list[str]:
    pkg = root / "web" / "frontend" / "package.json"
    if not pkg.is_file():
        return [f"missing {pkg} (fail-closed)"]
    try:
        data = json.loads(pkg.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        return [f"{pkg}: unreadable package.json: {exc}"]
    actual = (data.get("scripts") or {}).get("audit:api")
    if actual != EXPECTED_AUDIT_API:
        return [
            f"web/frontend/package.json: scripts.audit:api must be exactly "
            f"{EXPECTED_AUDIT_API!r}, got {actual!r}"]
    return []


def validate(workflows_dir: Path, root: Path) -> list[str]:
    problems: list[str] = []
    if not workflows_dir.is_dir():
        return [f"workflows dir not found: {workflows_dir} (fail-closed)"]
    files = sorted(
        p for p in workflows_dir.iterdir()
        if p.suffix in (".yml", ".yaml") and p.is_file())
    if not files:
        return [f"no workflows in {workflows_dir} (fail-closed)"]
    by_name = {}
    for path in files:
        try:
            text = path.read_text(encoding="utf-8")
        except OSError as exc:
            problems.append(f"{path.name}: unreadable: {exc}")
            continue
        wf = Workflow(path, text)
        by_name[wf.name] = wf
        problems.extend(check_workflow(wf))
    for required in ("ci-quality.yml", "release.yml"):
        if required not in by_name:
            problems.append(f"missing required workflow {required} (fail-closed)")
    if "ci-quality.yml" in by_name:
        problems.extend(check_ci_quality(by_name["ci-quality.yml"]))
    problems.extend(check_package_json(root))
    return problems


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--workflows", default=".github/workflows")
    parser.add_argument("--root", default=".")
    args = parser.parse_args(argv)
    problems = validate(Path(args.workflows), Path(args.root))
    if problems:
        for problem in problems:
            print(f"FAIL {problem}")
        print(f"check_f1: {len(problems)} problem(s)")
        return 1
    print("check_f1: OK (no tag/auto publish path; audit-api + f1-guard wired)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
