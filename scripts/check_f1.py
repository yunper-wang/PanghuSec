#!/usr/bin/env python3
"""F1 guard: pushing to main must never publish an image (#898/#931 f2).

Carried by ci-fast.yml `f1-guard` job (ci-quality.yml is deleted by PR-A,
so the guard lives in the fast lane and is a required, unconditional job
in the `gate` aggregation). Structural checks on parsed YAML only --
comments cannot satisfy or evade them; duplicate keys / bad YAML fail
closed.

Rules:
1. docker-publish.yml exists, declares top-level permissions, grants no
   `*: write` permission (top-level or per-job), references no
   `secrets.*` / `github.token`, and has no tag trigger.
2. A job with image-publish capability (registry login action,
   build-push-action whose `push` is not literally false or whose
   `outputs` target a registry, or a run step invoking docker push /
   buildx --push / crane / skopeo / helm push) is allowed ONLY when it
   is manual-dispatch-only (`if:` pins github.event_name to
   'workflow_dispatch') AND declares an `environment:` (approval gate).
   On push / pull_request / tag triggers such a job fails by name --
   that is exactly the F1 regression (push main -> auto-push GHCR).
   This applies to every workflow file, so moving the publish step to a
   new workflow does not evade it.
3. Self-wiring: ci-fast.yml must keep an unconditional `f1-guard` job
   (no `if`, no continue-on-error on job or steps) running exactly
   `python3 scripts/check_f1.py --workflows .github/workflows` plus the
   unit-test step, and `gate` must list `f1-guard` in `needs` and check
   its result as an unconditional required job. Deleting/softening the
   guard therefore turns CI red instead of silently green.

Explicitly out of scope (separate, already-known surface, upstream
decision "release.yml 不动"): release.yml's tag-triggered GitHub Release
creation. This guard covers image publishing (F1); it does not claim
release automation is gated.

Honest limit: a repo writer can edit this script too. This is a
drift/mistake gate; CODEOWNERS review of /.github/ and this file plus
branch protection are the wall against deliberate removal.

Usage: python3 scripts/check_f1.py --workflows .github/workflows
Requires: PyYAML (CI pins pyyaml==6.0.1).
"""

import argparse
import re
import sys
from pathlib import Path

try:
    import yaml
except ImportError:
    print("FAIL: PyYAML is required (pip install pyyaml==6.0.1)")
    sys.exit(1)


class UniqueKeyLoader(yaml.SafeLoader):
    """SafeLoader that rejects duplicate mapping keys (fail closed)."""


def _construct_mapping(loader, node, deep=False):
    keys = []
    for key_node, _ in node.value:
        key = loader.construct_object(key_node, deep=deep)
        if key in keys:
            raise yaml.YAMLError(f"duplicate key: {key!r}")
        keys.append(key)
    return yaml.SafeLoader.construct_mapping(loader, node, deep=deep)


UniqueKeyLoader.add_constructor(
    yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG, _construct_mapping
)

CHECK_CMD = "python3 scripts/check_f1.py --workflows .github/workflows"
TEST_CMD = "python3 -m unittest discover -s scripts -p 'test_check_f1.py' -v"

LOGIN_USES = re.compile(r"(docker/login-action|login-action|docker-login)", re.I)
PUSH_RUN = re.compile(
    r"(\bdocker\s+(image\s+)?push\b|\bbuildx\s+build\b[^\n]*--push\b"
    r"|\bcrane\s+(push|copy)\b|\bskopeo\s+copy\b|\bhelm\s+push\b"
    r"|\bbuildah\s+push\b|\bpodman\s+push\b)",
    re.I,
)
SECRET_REF = re.compile(r"(secrets\s*[.\[]|github\s*[.\[]\s*['\"]?token)", re.I)
DISPATCH_ONLY = re.compile(
    r"github\.event_name\s*==\s*['\"]workflow_dispatch['\"]"
)


def load_workflow(path):
    """Return (doc, error). `on:` parses as boolean True in YAML 1.1."""
    try:
        doc = yaml.load(path.read_text(encoding="utf-8"), Loader=UniqueKeyLoader)
    except (OSError, yaml.YAMLError) as exc:
        return None, f"{path.name}: cannot parse YAML ({exc})"
    if not isinstance(doc, dict):
        return None, f"{path.name}: top level is not a mapping"
    if True in doc and "on" not in doc:
        doc["on"] = doc.pop(True)
    return doc, None


def triggers(doc):
    on = doc.get("on")
    if isinstance(on, str):
        return {on: None}
    if isinstance(on, list):
        return {str(t): None for t in on}
    if isinstance(on, dict):
        return on
    return {}


def write_permissions(perms):
    """Names of `*: write` grants in a permissions block (or 'write-all')."""
    if perms == "write-all":
        return ["write-all"]
    if isinstance(perms, dict):
        return [k for k, v in perms.items() if str(v).strip() == "write"]
    return []


def job_publish_capability(job):
    """Reasons this job can publish an image (empty list = build-only)."""
    reasons = []
    for step in job.get("steps") or []:
        if not isinstance(step, dict):
            continue
        uses = str(step.get("uses", ""))
        if LOGIN_USES.search(uses):
            reasons.append(f"registry login action {uses!r}")
        if "build-push-action" in uses.lower():
            with_ = step.get("with") or {}
            push = with_.get("push")
            # Only a literal false is build-only; expressions fail closed.
            if push is not False and str(push).strip().lower() != "false":
                reasons.append(f"build-push-action push={push!r} (not literal false)")
            outputs = str(with_.get("outputs", ""))
            if re.search(r"type\s*=\s*(registry|image)", outputs):
                reasons.append(f"build-push-action outputs={outputs!r}")
        run = str(step.get("run", ""))
        if PUSH_RUN.search(run):
            reasons.append("run step pushes an image")
    return reasons


def check_docker_publish(doc, problems):
    name = "docker-publish.yml"
    trig = triggers(doc)
    push = trig.get("push")
    if isinstance(push, dict) and ("tags" in push or "tags-ignore" in push):
        problems.append(f"{name}: tag trigger present (tag push must publish nothing)")
    if "permissions" not in doc:
        problems.append(f"{name}: no top-level permissions (repo defaults are not a gate)")
    for scope, perms in [("top-level", doc.get("permissions"))] + [
        (f"job {j!r}", (job or {}).get("permissions"))
        for j, job in (doc.get("jobs") or {}).items()
    ]:
        for grant in write_permissions(perms):
            problems.append(f"{name}: {scope} grants {grant}: write")
    text = yaml.safe_dump(doc)
    if SECRET_REF.search(text):
        problems.append(f"{name}: references secrets/github.token (build-only holds no credentials)")


def check_publish_jobs(fname, doc, problems):
    trig = triggers(doc)
    auto = [t for t in trig if t != "workflow_dispatch"]
    for jname, job in (doc.get("jobs") or {}).items():
        if not isinstance(job, dict):
            continue
        reasons = job_publish_capability(job)
        if not reasons:
            continue
        dispatch_only = bool(DISPATCH_ONLY.search(str(job.get("if", ""))))
        has_env = bool(job.get("environment"))
        if auto and not dispatch_only:
            problems.append(
                f"{fname}: job {jname!r} can publish ({'; '.join(reasons)}) "
                f"and is reachable from automatic trigger(s) {auto} "
                f"without a workflow_dispatch-only if (F1 regression)"
            )
        elif not has_env:
            problems.append(
                f"{fname}: job {jname!r} can publish ({'; '.join(reasons)}) "
                f"without an environment approval gate"
            )


def check_self_wiring(doc, problems):
    name = "ci-fast.yml"
    jobs = doc.get("jobs") or {}
    guard = jobs.get("f1-guard")
    if not isinstance(guard, dict):
        problems.append(f"{name}: f1-guard job missing (guard deleted = silent F1)")
        return
    if "if" in guard:
        problems.append(f"{name}: f1-guard job has an if condition (must be unconditional)")
    if guard.get("continue-on-error"):
        problems.append(f"{name}: f1-guard job has continue-on-error")
    runs = []
    for step in guard.get("steps") or []:
        if not isinstance(step, dict):
            continue
        if step.get("continue-on-error"):
            problems.append(f"{name}: f1-guard step has continue-on-error")
        if "if" in step:
            problems.append(f"{name}: f1-guard step has an if condition")
        if step.get("run"):
            runs.append(str(step["run"]).strip())
    if CHECK_CMD not in runs:
        problems.append(f"{name}: f1-guard must run exactly {CHECK_CMD!r} (got {runs})")
    if TEST_CMD not in runs:
        problems.append(f"{name}: f1-guard must run exactly {TEST_CMD!r} (got {runs})")
    gate = jobs.get("gate") or {}
    needs = gate.get("needs") or []
    if isinstance(needs, str):
        needs = [needs]
    if "f1-guard" not in needs:
        problems.append(f"{name}: gate needs does not include f1-guard (got {needs})")
    gate_text = yaml.safe_dump(gate)
    if "f1-guard=$R_F1_GUARD" not in gate_text:
        problems.append(f"{name}: gate does not check f1-guard as unconditional required job")


def check_workflows(wf_dir):
    problems = []
    wf_dir = Path(wf_dir)
    files = sorted(wf_dir.glob("*.yml")) + sorted(wf_dir.glob("*.yaml"))
    if not files:
        return [f"{wf_dir}: no workflow files found (fail closed)"]
    docs = {}
    for path in files:
        doc, err = load_workflow(path)
        if err:
            problems.append(err)
        else:
            docs[path.name] = doc
    if "docker-publish.yml" not in docs:
        problems.append("docker-publish.yml: missing (cannot prove push does not publish)")
    else:
        check_docker_publish(docs["docker-publish.yml"], problems)
    if "ci-fast.yml" not in docs:
        problems.append("ci-fast.yml: missing (f1-guard has no home)")
    else:
        check_self_wiring(docs["ci-fast.yml"], problems)
    for fname, doc in docs.items():
        check_publish_jobs(fname, doc, problems)
    return problems


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--workflows", default=".github/workflows")
    args = ap.parse_args(argv)
    problems = check_workflows(args.workflows)
    if problems:
        for p in problems:
            print(f"FAIL: {p}")
        print(f"f1-guard: {len(problems)} problem(s) -- F1 NOT proven closed")
        return 1
    print("f1-guard: OK (push/PR cannot publish an image; publish requires "
          "workflow_dispatch + environment approval; guard wiring intact)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
