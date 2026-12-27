#!/usr/bin/env python3
"""F1 guard: no known publish path may run automatically.

Rules (fail-closed; anything unparseable is a failure, never a skip):
  1. No workflow may trigger on tags (push.tags / tags-ignore).
  2. release.yml may only trigger via workflow_dispatch (manual).
  3. Publish capability may only be workflow_dispatch. This is a
     whitelist for actions plus an enumerated command list, not a
     sandbox: an automatically triggered workflow may only use
     actions in AUTOMATIC_ACTION_ALLOWLIST (any other `uses:`,
     including local/reusable workflows, is red until reviewed and
     allowlisted; quoted/flow `uses:`/`push:` keys count too), its
     image `push:` input must be the literal
     `false` (quoted/commented `false` ok; `true` in any spelling,
     an expression, or any other value is red), and known publish
     commands (gh release/api-releases/workflow-run, docker/podman
     push, buildx --push, npm/cargo/twine/... publish, git push,
     registry login, packages:write, ...) are red. Arbitrary shell
     in `run:` can still call a novel endpoint, so this rule blocks
     known publish paths and unreviewed actions; it does not prove
     a shell script cannot publish.
  4. Automatically triggered workflows get no secrets in any
     reference form -- `secrets.NAME`, `secrets['NAME']`,
     `toJSON(secrets)` / bare `secrets` in an expression, and
     reusable-workflow `secrets: inherit` / `secrets:` mapping
     (quoted keys included) --
     except exactly `secrets.GITHUB_TOKEN` /
     `secrets['GITHUB_TOKEN']`; no write permissions, and must
     declare permissions.
  5. ci-quality.yml must wire audit-api and f1-guard jobs with no
     softening: no job- or step-level `if:`, no continue-on-error, no
     shell override, and the jobs' `run:` commands must match the
     expected commands exactly (an `echo` prefix, a `;`-chained
     follow-up, or `|| :`/`|| true`-style error swallowing is not
     wiring). Triggers must not filter the gate away: push is exactly
     branches ['main'] (or unfiltered), pull_request carries no
     branches/branches-ignore/types/paths filter, and neither trigger
     may use branches-ignore/paths/paths-ignore.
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

# Whitelist (rule 3): the only actions an automatically triggered
# workflow may use. Everything else -- publish actions, local actions,
# reusable workflows -- is red until a human reviews it and adds it
# here. docker/build-push-action is allowed only because the `push:`
# input check below forces literal `false` in automatic workflows.
AUTOMATIC_ACTION_ALLOWLIST = {
    "actions/checkout",
    "actions/setup-java",
    "actions/setup-node",
    "actions/setup-python",
    "docker/build-push-action",
    "docker/setup-buildx-action",
    "dtolnay/rust-toolchain",
    "swatinem/rust-cache",
}

# Known publish commands / spellings (rule 3). Kept even where the
# action whitelist already blocks the action, so the failure message
# names the capability and the check survives an allowlist addition.
PUBLISH_PATTERNS = [
    (re.compile(r"\bgh\s+release\s+(create|edit|upload|delete)\b"),
     "gh release mutation"),
    # Any gh api call touching releases (create/edit/upload/delete, or
    # even a read) and any dispatch of another workflow: an automatic
    # workflow must not reach the manual release path sideways.
    (re.compile(r"\bgh\s+api\b[^\n]*\breleases\b"), "gh api releases"),
    (re.compile(r"\bgh\s+api\b[^\n]*/dispatches\b"),
     "gh api workflow dispatch"),
    (re.compile(r"\bgh\s+workflow\s+run\b"), "gh workflow run (dispatch)"),
    (re.compile(r"\b(curl|wget)\b[^\n]*"
                r"(api\.github\.com[^\n]*\breleases\b|uploads\.github\.com)"),
     "curl/wget to GitHub releases API"),
    (re.compile(r"(docker/login-action|amazon-ecr-login|"
                r"azure/docker-login|podman-login)"),
     "registry login action"),
    (re.compile(r"\b(docker|podman|nerdctl|buildah)\s+(image\s+)?push\b"),
     "container image push"),
    (re.compile(r"\bbuildx\b[^\n]*--push\b"), "docker buildx --push"),
    (re.compile(r"--output[= ][^\s]*"
                r"(type=registry|push=true)"),
     "buildx registry output"),
    (re.compile(r"\bkaniko\b[^\n]*--destination\b"),
     "kaniko push destination"),
    (re.compile(r"\b(oras\s+push|crane\s+(push|copy)|skopeo\s+copy)\b"),
     "OCI artifact push/copy"),
    (re.compile(r"\b(npm|pnpm|yarn)\s+(npm\s+)?publish\b"),
     "npm/pnpm/yarn publish"),
    (re.compile(r"\b(cargo\s+publish|gem\s+push|twine\s+upload|"
                r"poetry\s+publish|uv\s+publish|helm\s+push)\b"),
     "package publish"),
    (re.compile(r"\b(dotnet\s+nuget\s+push|nuget\s+push|mvn\b[^\n]*\bdeploy\b)"),
     "nuget/maven publish"),
    (re.compile(r"\bgradlew?\b[^\n]*\bpublish(?!ToMavenLocal)\w*"),
     "gradle publish"),
    (re.compile(r"\b(changeset\s+publish|semantic-release|"
                r"goreleaser\s+(release|publish))\b"),
     "release automation publish"),
    (re.compile(r"\bgit\s+push\b"), "git push"),
    (re.compile(r"(softprops/action-gh-release|actions/create-release|"
                r"ncipollo/release-action|"
                r"marvinpinto/action-automatic-releases|"
                r"taiki-e/create-gh-release-action)"),
     "release action"),
    (re.compile(r"(pypa/gh-action-pypi-publish|npm-publish|"
                r"rubygems/release-gem|katyo/publish-crates)"),
     "package publish action"),
    # packages: write in block, quoted, commented or flow spelling.
    (re.compile(r"\bpackages\s*:\s*['\"]?write\b"), "packages: write"),
]

# `uses:` in block, quoted-key and flow ({uses: ...}) spellings.
USES_RE = re.compile(
    r"(?:^\s*-?\s*|[{,]\s*)['\"]?uses['\"]?\s*:\s*['\"]?([^\s'\"#,}]+)",
    re.M)
# Image-push input, block form (indent >= 4; the `on: push:` trigger
# sits at indent 2 and is not an input) and flow form {push: ...};
# quoted keys ("push": true) are the same input to YAML/GitHub.
PUSH_INPUT_RE = re.compile(
    r"^(\s{4,})(?:-\s*)?['\"]?push['\"]?\s*:\s*(.*?)\s*$", re.M)
PUSH_FLOW_RE = re.compile(r"[{,]\s*['\"]?push['\"]?\s*:\s*([^,}\n]+)")

# Secrets (rule 4): strip the one allowed reference, then any
# remaining secrets reference in any form is red. Context names are
# case-insensitive in GitHub expressions, so match case-insensitively;
# GITHUB_TOKEN2 must not pass as GITHUB_TOKEN (negative lookahead).
ALLOWED_SECRET_RE = re.compile(
    r"\bsecrets\s*(?:\.\s*GITHUB_TOKEN(?![A-Za-z0-9_])"
    r"|\[\s*['\"]GITHUB_TOKEN['\"]\s*\])",
    re.I)
SECRET_REF_RES = [
    (re.compile(r"\bsecrets\s*\.\s*([A-Za-z0-9_]+)", re.I),
     "secrets.{0}"),
    (re.compile(r"\bsecrets\s*\[\s*['\"]([^'\"]+)['\"]\s*\]", re.I),
     "secrets['{0}']"),
    (re.compile(r"\bsecrets\s*\[\s*(?!['\"])", re.I),
     "secrets[...] (dynamic)"),
    (re.compile(r"(?:^\s*-?\s*|[{,]\s*)['\"]?secrets['\"]?\s*:"
                r"\s*['\"]?inherit\b", re.I | re.M),
     "secrets: inherit"),
    (re.compile(r"(?:^\s*-?\s*|[{,]\s*)['\"]?secrets['\"]?\s*:"
                r"(?!\s*['\"]?inherit\b)", re.I | re.M),
     "secrets: mapping (reusable workflow)"),
    # Bare context: toJSON(secrets), format(..., secrets), or any
    # remaining `secrets` word inside a ${{ }} expression.
    (re.compile(r"\(\s*secrets\s*[,)]|,\s*secrets\s*[,)]", re.I),
     "bare secrets context (e.g. toJSON(secrets))"),
]
WRITE_PERM_RE = re.compile(r"^\s{2,}([A-Za-z-]+):\s*write\s*$", re.M)
SWALLOW_RE = re.compile(
    r"(\|\|\s*(:(?=\s|$)|true\b|echo\b|printf\b|exit\s+0\b)"
    r"|;\s*\S"                                    # cmd; <anything>
    r"|\bset\s+\+e\b)")                          # disable errexit

# The gate jobs exist to run exactly these commands, in this order, and
# nothing else. Exact match (never substring): `echo npm run audit:api`
# contains the needle but runs nothing.
EXPECTED_RUNS = {
    "audit-api": ["npm run audit:api"],
    "f1-guard": [
        "python3 scripts/check_f1.py --workflows .github/workflows",
        "python3 -m unittest discover -s scripts -p 'test_check_f1.py'",
        "python3 scripts/validate_m0.py",
    ],
}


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


def _push_value_is_literal_false(raw: str) -> bool:
    """Only literal false (optionally quoted / commented) is safe.

    `true` in any spelling, an expression, yes/on/1, a block scalar
    or an empty value could all enable the push at runtime, so every
    non-literal-false value counts as publish-capable (fail-closed).
    """
    value = raw.strip()
    if value[:1] in ("'", '"'):
        end = value.find(value[0], 1)
        if end == -1:
            return False
        return value[1:end].strip().lower() == "false"
    value = value.split(" #", 1)[0].strip()
    return value.lower() == "false"


def publish_problems(wf: Workflow) -> list[str]:
    """Rule 3 for an automatically triggered workflow."""
    problems: list[str] = []
    for pattern, label in PUBLISH_PATTERNS:
        if pattern.search(wf.code):
            problems.append(
                f"{wf.name}: publish-capable ({label}) but automatically "
                f"triggered by {sorted(wf.triggers)}; workflow_dispatch only")
    for match in PUSH_INPUT_RE.finditer(wf.code):
        if not _push_value_is_literal_false(match.group(2)):
            problems.append(
                f"{wf.name}: publish-capable (image push input "
                f"{match.group(2).strip()!r} is not literal false) but "
                f"automatically triggered by {sorted(wf.triggers)}; "
                "workflow_dispatch only")
    for match in PUSH_FLOW_RE.finditer(wf.code):
        if not _push_value_is_literal_false(match.group(1)):
            problems.append(
                f"{wf.name}: publish-capable (image push input "
                f"{match.group(1).strip()!r} is not literal false) but "
                f"automatically triggered by {sorted(wf.triggers)}; "
                "workflow_dispatch only")
    for uses in USES_RE.findall(wf.code):
        action = uses.split("@", 1)[0].strip().lower()
        if action not in AUTOMATIC_ACTION_ALLOWLIST:
            problems.append(
                f"{wf.name}: action {uses!r} is not in the "
                "automatic-workflow allowlist (unreviewed actions are "
                "treated as publish-capable); workflow_dispatch only, "
                "or review and allowlist it in check_f1.py")
    return problems


def secret_problems(wf: Workflow) -> list[str]:
    """Rule 4 secrets: any reference form except GITHUB_TOKEN."""
    code = ALLOWED_SECRET_RE.sub("ALLOWED_TOKEN", wf.code)
    found: list[str] = []
    for pattern, label in SECRET_REF_RES:
        for match in pattern.finditer(code):
            name = label.format(match.group(1)) if match.groups() else label
            if name not in found:
                found.append(name)
    # Bare `secrets` anywhere inside a ${{ }} expression.
    for expr in re.findall(r"\$\{\{(.*?)\}\}", code, re.S):
        if re.search(r"\bsecrets\b", expr, re.I):
            name = "bare secrets context in expression"
            if name not in found:
                found.append(name)
    return [
        f"{wf.name}: automatic workflow references {name} "
        "(only secrets.GITHUB_TOKEN is allowed)"
        for name in found
    ]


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
    if wf.automatic:
        problems.extend(publish_problems(wf))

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
        problems.extend(secret_problems(wf))
    return problems


def _run_commands(body_lines: list[str]) -> list[str]:
    """Every shell command a job's steps would run, in order.

    Handles `run: <cmd>` and block scalars (`run: |` / `run: >` with
    following more-indented lines). Commands are returned stripped;
    callers compare them exactly.
    """
    commands: list[str] = []
    i = 0
    while i < len(body_lines):
        line = body_lines[i]
        m = re.match(r"^(\s*)(?:-\s+)?run\s*:\s*(.*)$", line)
        if not m:
            i += 1
            continue
        indent, value = len(m.group(1)), m.group(2).strip()
        if re.fullmatch(r"[|>][+-]?\d*", value):
            i += 1
            while i < len(body_lines):
                nxt = body_lines[i]
                if nxt.strip() and len(nxt) - len(nxt.lstrip()) <= indent:
                    break
                if nxt.strip():
                    commands.append(nxt.strip())
                i += 1
            continue
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
            value = value[1:-1]
        commands.append(value)
        i += 1
    return commands


def _trigger_filter_keys(lines: list[str]) -> set[str]:
    """Filter sub-keys under a trigger, block or flow-map spelling."""
    keys = set()
    for line in lines:
        keys.update(re.findall(
            r"(?:^|[{,\s])(branches-ignore|branches|paths-ignore|paths|"
            r"types|tags-ignore|tags)\s*:", line))
    return keys


def _push_branches(lines: list[str]) -> list[str] | None:
    """Branch list of a `branches:` filter, or None if unfiltered."""
    for idx, line in enumerate(lines):
        m = re.search(r"(?:^|[{,\s])branches\s*:\s*(.*)$", line)
        if not m:
            continue
        value = m.group(1).strip().rstrip("}").strip()
        if value:
            items = value.strip("[]").split(",")
            return [it.strip().strip("'\"") for it in items if it.strip()]
        branches = []
        for nxt in lines[idx + 1:]:
            item = re.match(r"^\s+-\s+(.+)$", nxt)
            if not item:
                break
            branches.append(item.group(1).strip().strip("'\""))
        return branches
    return None


def check_ci_quality(wf: Workflow) -> list[str]:
    problems: list[str] = []
    if "push" not in wf.triggers or "pull_request" not in wf.triggers:
        problems.append(
            "ci-quality.yml: must trigger on push and pull_request, "
            f"got {sorted(wf.triggers)}")
    # Trigger filters must not keep the gate from ever running.
    for trigger in ("push", "pull_request"):
        keys = _trigger_filter_keys(wf.triggers.get(trigger, []))
        for key in sorted(keys & {"branches-ignore", "paths", "paths-ignore"}):
            problems.append(
                f"ci-quality.yml: {trigger} {key} filter could keep "
                "the gate from running; remove it")
    pr_keys = _trigger_filter_keys(wf.triggers.get("pull_request", []))
    for key in sorted(pr_keys & {"branches", "types"}):
        problems.append(
            f"ci-quality.yml: pull_request {key} filter could keep "
            "the gate from running on some PRs; remove it")
    branches = _push_branches(wf.triggers.get("push", []))
    if branches is not None and branches != ["main"]:
        problems.append(
            "ci-quality.yml: push branches filter must be exactly "
            f"['main'], got {branches}")
    if any("shell" in line for line in wf.top.get("defaults", [])):
        problems.append(
            "ci-quality.yml: workflow-level defaults shell override "
            "could soften the gate jobs")

    for job, expected in EXPECTED_RUNS.items():
        if job not in wf.jobs:
            problems.append(f"ci-quality.yml: missing required job {job!r}")
            continue
        body_lines = wf.jobs[job]
        for line in body_lines:
            if re.match(r"^    if\s*:", line):
                problems.append(
                    f"ci-quality.yml: job {job!r} has a job-level if: "
                    "(gate must not be conditional)")
            elif re.match(r"^\s+(?:-\s+)?if\s*:", line):
                problems.append(
                    f"ci-quality.yml: job {job!r} has a step-level if: "
                    "(gate step must not be conditional)")
            if "continue-on-error" in line:
                problems.append(
                    f"ci-quality.yml: job {job!r} uses continue-on-error "
                    "(gate must not be softened)")
            if re.match(r"^\s+(?:-\s+)?(shell|needs|defaults)\s*:", line):
                problems.append(
                    f"ci-quality.yml: job {job!r} sets "
                    f"{line.strip().split(':')[0]!r} "
                    "(gate must run unconditionally with the default shell)")
            if SWALLOW_RE.search(line):
                problems.append(
                    f"ci-quality.yml: job {job!r} swallows errors: "
                    f"{line.strip()!r}")
        commands = _run_commands(body_lines)
        if commands != expected:
            problems.append(
                f"ci-quality.yml: job {job!r} run commands must be "
                f"exactly {expected}, got {commands}")
    if "audit-api" in wf.jobs:
        wd = [line.strip() for line in wf.jobs["audit-api"]
              if re.match(r"^\s+(?:-\s+)?working-directory\s*:", line)]
        if wd != ["working-directory: web/frontend"]:
            problems.append(
                "ci-quality.yml: audit-api must run in web/frontend "
                f"(exactly one 'working-directory: web/frontend'), got {wd}")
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
