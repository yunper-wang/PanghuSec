#!/usr/bin/env python3
"""F1 guard: no workflow may publish automatically (#898).

Merge != publish. This structural check parses every workflow YAML and
fails (exit 1, one line per problem) if any of these regress:

1. A tag trigger exists anywhere (pushing a tag must publish nothing).
2. A workflow with publish capability (write permission, registry/cloud
   login, image push -- including build-push-action `outputs:
   type=registry|image` with `push: false` and registry cache export --
   release creation, package publish, a job-level reusable-workflow
   `uses:`, a local composite-action or `docker://` `uses:`, or a
   publish-named / publish-containing referenced script) has any trigger
   other than workflow_dispatch. Manual, explicitly dispatched
   publishing is the only allowed kind. `uses:` matching is
   case-insensitive (GitHub owner/repo names are).
3. docker-publish.yml regains any publish capability at all: it is
   build-only on every event, including manual dispatch, and holds no
   credentials (any `secrets.*` or `github.token` reference there
   fails).
7. A non-manual workflow references `secrets.*` other than
   `secrets.GITHUB_TOKEN` (a PAT or registry/cloud credential in an
   automatically triggered workflow is publish capability with zero
   other signal). Secret references are matched case-insensitively in
   every expression spelling (`SECRETS.X`, `secrets['X']`,
   `secrets . X`, `toJSON(secrets)`): GitHub secret names are
   case-insensitive and stored uppercase, so a capitalised spelling
   is the same credential, and names are normalised to uppercase
   before the GITHUB_TOKEN comparison (`secrets.github_token` is the
   token, not a PAT). `github.token` / `github['token']` is the same
   credential as `secrets.GITHUB_TOKEN` and follows the same caliber.
   `secrets.GITHUB_TOKEN` in a non-manual workflow is named in the
   summary but not failed: its power is bounded by the
   `permissions:` this guard already checks for write grants -- that
   bound is the registered caliber for the exception. In a manual-only
   workflow any secret is allowed (rule 2 already governs it).
4. The audit:api gate disappears or is softened: ci-quality.yml must run
   on push-to-main (no paths/branches-ignore filter) and on
   pull_request with NO filter keys at all (`types`, `branches`,
   `branches-ignore`, `paths`, `paths-ignore` would narrow the gate
   until it silently never runs), and must have an `audit-api` job
   with no `if` condition and no continue-on-error, whose gate step
   has no `if` condition, no continue-on-error, runs in web/frontend,
   and whose entire run is exactly one of the whitelisted forms
   (`npm run audit:api`, or the pipefail+tee form that preserves the
   exit code while logging). A suffix such as `|| true`, `; true` or
   `|| echo ...` swallows the failure and fails this guard by name.
   The only `if` tolerated inside the job is `if: always()` on the
   non-gate summary step. When web/frontend/package.json is present
   in the tree, its `audit:api` script must be exactly
   `node tests/api-contract.mjs --strict` (an `echo` no-op fails);
   when the file is absent (workflow-only overlay tree) the summary
   says so explicitly instead of claiming coverage -- in a real
   checkout its absence makes the audit job itself fail loudly.
5. A workflow omits top-level permissions (relying on repo defaults).
6. The guard's own wiring disappears or is softened: ci-quality.yml
   must keep an `f1-guard` job with no `if: false` and no
   continue-on-error (job or step), a step whose entire run is exactly
   `python scripts/check_f1.py --workflows .github/workflows` (a suffix
   such as `|| true` fails), and the guard unit-test step. Without
   this, deleting the guard job while restoring an automatic publish
   path would leave CI green and silent.

Comments cannot satisfy or evade these checks; everything is read from
the parsed YAML structure. Duplicate keys and invalid YAML fail closed.

Honest limit: someone who can edit workflows can also edit this script.
This is a drift/mistake gate, not a security boundary against repo
writers; branch protection and required review are that wall.

Explicitly NOT covered (indirect publish surface cannot be exhausted):
- an arbitrary referenced script with an innocuous name whose publish
  command is obfuscated, encoded, built from variables, or downloaded
  at runtime (referenced local scripts are scanned two levels deep for
  the known patterns below, and publish/release/deploy-named scripts
  or make/npm targets fail by name, but that is not a proof);
- a third-party action not in PUBLISH_USES whose internals publish
  (only known publish/login actions and login/publish/build-push name
  fragments are matched; pinning + review of new actions is the wall);
- reusable workflows and local composite actions are treated as opaque
  publish capability rather than recursively scanned, so a benign one
  in a non-manual workflow fails closed until this guard learns to
  recurse into it;
- publish via a generic HTTP client to an unlisted endpoint, or via
  credentials baked into the runner image / OIDC role assumption by an
  unlisted action.

Usage: python3 scripts/check_f1.py --workflows .github/workflows
Requires: PyYAML (CI pins pyyaml==6.0.1).
"""

import argparse
import json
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

# Run-command patterns that publish something. Case-insensitive: shell
# wrappers and tool aliases vary in case, and failing closed on a
# capitalised spelling costs nothing here.
_I = re.IGNORECASE
# Global options that may sit between a JS package manager and its
# publish subcommand: `npm --prefix web publish`, `pnpm --filter pkg
# publish`, `npm --workspace=pkg publish`, `pnpm -r publish`. Each
# option may carry an `=value` or a separate value token; the value
# group backtracks so a flag directly before `publish` (e.g. `-r`)
# does not swallow the subcommand. `npm --prefix web run build` still
# does not match: after the options the next word must be publish.
_JS_GLOBAL_OPTS = r"(?:\s+--?[\w][\w-]*(?:=\S+|\s+(?!--?\w)\S+)?)*"
PUBLISH_RUN_PATTERNS = [
    (re.compile(r"\bdocker\s+push\b", _I), "docker push"),
    (re.compile(r"\bbuildx\s+(build|bake)\b[^\n]*--push\b", _I), "buildx --push"),
    # buildx/docker build exporting straight to a registry or image
    # store publishes even without --push (same for bake `output=`).
    (
        re.compile(r"--output[= ][^\n]*?type\s*=\s*(registry|image)\b", _I),
        "build --output type=registry/image",
    ),
    (
        re.compile(r"\boutput\s*=\s*[\"']?type\s*=\s*(registry|image)\b", _I),
        "bake output type=registry/image",
    ),
    # Direct HTTP to the GitHub Releases API (curl/wget instead of gh).
    (
        re.compile(
            r"\b(curl|wget)\b[^\n]*(api\.github\.com[^\n]*\breleases\b"
            r"|uploads\.github\.com)",
            _I,
        ),
        "HTTP client to GitHub Releases API",
    ),
    (re.compile(r"\bimagetools\s+create\b", _I), "imagetools create"),
    (re.compile(r"\bgh\s+release\s+(create|edit|upload|delete)\b", _I), "gh release write"),
    # Array form: ARGS=(release create ...) then `gh "${ARGS[@]}"`.
    (re.compile(r"\(\s*release\s+(create|edit|upload|delete)\b", _I), "gh release write (array form)"),
    # gh api creating/editing a release (implicit POST via -f fields),
    # and any explicit write-method gh api call.
    (re.compile(r"\bgh\s+api\b[^\n]*\breleases\b", _I), "gh api releases"),
    (
        re.compile(r"\bgh\s+api\b[^\n]*(-X|--method)[= ]+(POST|PUT|PATCH|DELETE)\b", _I),
        "gh api write method",
    ),
    (re.compile(r"\bskopeo\s+copy\b", _I), "skopeo copy"),
    (re.compile(r"\bcrane\s+(push|copy)\b", _I), "crane push/copy"),
    (re.compile(r"\b(docker|podman|buildah|nerdctl)\s+(push|login)\b", _I), "container push/login"),
    (re.compile(r"\boras\s+push\b", _I), "oras push"),
    (re.compile(r"\bhelm\s+push\b", _I), "helm push"),
    (
        re.compile(
            r"\b(?:npm|pnpm|yarn|bun|deno)" + _JS_GLOBAL_OPTS
            + r"(?:\s+workspace\s+\S+)?\s+(?:npm\s+)?publish\b",
            _I,
        ),
        "npm publish",
    ),
    (re.compile(r"\bcargo\s+publish\b", _I), "cargo publish"),
    # Release automation / other ecosystems' publish + registry login.
    (re.compile(r"\bgoreleaser\s+(release|publish)\b", _I), "goreleaser release"),
    (re.compile(r"\bsemantic-release\b", _I), "semantic-release"),
    (re.compile(r"\bchangeset\s+publish\b", _I), "changeset publish"),
    (
        re.compile(
            r"\b(az\s+acr\s+login|gcloud\s+auth\s+configure-docker"
            r"|oras\s+login|helm\s+registry\s+login"
            r"|aws\s+ecr\s+get-login|skopeo\s+login|crane\s+auth\s+login)\b",
            _I,
        ),
        "registry login",
    ),
    (re.compile(r"\bnuget\s+push\b", _I), "nuget push"),
    (re.compile(r"\b(mvn|mvnw)\b[^\n]*\bdeploy\b", _I), "mvn deploy"),
    (re.compile(r"\b(gradle|gradlew)\b[^\n]*\bpublish\w*\b", _I), "gradle publish"),
    (re.compile(r"\bko\s+publish\b", _I), "ko publish"),
    (re.compile(r"\btwine\s+upload\b", _I), "twine upload"),
    (re.compile(r"\bpoetry\s+publish\b", _I), "poetry publish"),
    (re.compile(r"\bgem\s+push\b", _I), "gem push"),
    (re.compile(r"\bdocker\s+manifest\s+push\b", _I), "docker manifest push"),
    (re.compile(r"\bgit\s+push\b", _I), "git push"),
    # Indirect publish by name: `bash scripts/publish.sh`,
    # `./scripts/release.sh`, `make deploy`, `npm run publish`.
    # Referenced local scripts are additionally content-scanned below;
    # an innocuously named script is only caught by that scan (see the
    # not-covered list in the module docstring).
    (
        # Basename starts with publish/release/deploy, ends with
        # -publish/-deploy, or contains publish anywhere. Deliberately
        # not `extract-release-notes.sh` (benign, content-scanned).
        re.compile(
            r"(?:^|[\s;&|])(?:bash|sh|python3?|node|\./|source|\.)\s*"
            r"(?:\S*/)?(?:(?:publish|release|deploy)[\w.-]*|[\w.-]*publish[\w.-]*"
            r"|[\w.-]*-(?:publish|deploy))\.(?:sh|py|js|mjs|rb|pl)\b",
            _I,
        ),
        "publish-named script invocation",
    ),
    (
        re.compile(
            r"\b(?:make|(?:npm|pnpm|yarn)" + _JS_GLOBAL_OPTS
            + r"\s+run|yarn" + _JS_GLOBAL_OPTS
            + r")\s+(publish|release|deploy)\b",
            _I,
        ),
        "publish-named make/npm target",
    ),
]

# Known publish / login / credential actions, matched case-insensitively
# as substrings of `uses:` (GitHub owner/repo names are case-insensitive,
# so `Docker/Build-Push-Action` must not slip past). The generic
# fragments login/publish/build-push catch same-purpose variants.
PUBLISH_USES = [
    ("login", "login action"),
    ("amazon-ecr-login", "ECR login"),
    ("configure-aws-credentials", "cloud credentials"),
    ("google-github-actions/auth", "cloud credentials"),
    ("azure/login", "cloud login"),
    ("action-gh-release", "release creation"),
    ("create-release", "release creation"),
    ("release-action", "release creation"),
    ("action-automatic-releases", "release creation"),
    ("gh-action-pypi-publish", "package publish"),
    ("publish", "publish action"),
    ("build-push", "image build-push action"),
    ("docker-push", "image push action"),
    ("github-pages-deploy-action", "pages deploy"),
    ("actions-gh-pages", "pages deploy"),
    ("deploy-pages", "pages deploy"),
    ("changesets/action", "package publish"),
    ("goreleaser", "release creation"),
]

# actions/github-script runs arbitrary JS with the workflow token; a
# script body calling release/tag write APIs is publish capability.
# Read-only scripts stay allowed; obfuscated bodies are in the
# not-covered list in the module docstring.
GITHUB_SCRIPT_PUBLISH = re.compile(
    r"\b(createRelease|uploadReleaseAsset|updateRelease|deleteRelease"
    r"|createRef|createTag|deleteRef)\b"
)

# secrets.NAME, secrets . NAME and secrets['NAME'] are all valid
# GitHub expression spellings, and the context/secret names are
# case-insensitive (SECRETS.RELEASE_PAT is the same credential;
# secrets.github_token is the token). toJSON(secrets) exposes every
# secret. Captured names are normalised to uppercase in secret_refs.
SECRET_REF = re.compile(
    r"\bsecrets\s*(?:\.\s*([A-Za-z_][A-Za-z0-9_]*)"
    r"|\[\s*['\"]([A-Za-z_][A-Za-z0-9_]*)['\"]\s*\])",
    _I,
)
SECRET_ALL_REF = re.compile(
    r"\btojson\(\s*secrets\s*\)|\bsecrets\s*\.\s*\*", _I
)
# github.token / github['token'] is the same credential as
# secrets.GITHUB_TOKEN (GitHub contexts reference), in any case.
GITHUB_TOKEN_REF = re.compile(
    r"\bgithub\s*(?:\.\s*token\b|\[\s*['\"]token['\"]\s*\])", _I
)
# A referenced local script in a run command (content-scanned below).
SCRIPT_REF = re.compile(r"(?<![\w./-])((?:\./)?[\w./-]+\.(?:sh|py|js|mjs|rb|pl))\b")

WRITE_PERMISSIONS = {"write", "write-all"}

# Rule 6: the exact commands the f1-guard job must run, nothing more.
# Whole-run equality is deliberate: `... || true`, `...; exit 0`, or a
# multi-line script that buries the check all soften the gate.
F1_GUARD_CHECK_RUN = "python scripts/check_f1.py --workflows .github/workflows"
F1_GUARD_TEST_RUN = (
    "python -m unittest discover -s scripts -p 'test_check_f1.py' -v"
)

# Rule 4: the exact run forms the audit-api gate step may use, nothing
# more. Whole-run equality is deliberate: `npm run audit:api || true`,
# `...; true` or `... || echo softened` all swallow the failure while
# looking like the gate still runs. The pipefail+tee form is the one
# ci-quality.yml ships: pipefail keeps npm's exit code, tee only logs.
AUDIT_RUN_FORMS = {
    "npm run audit:api",
    "set -o pipefail\n"
    'npm run audit:api 2>&1 | tee "$RUNNER_TEMP/audit-api.log"',
}

# Rule 4: web/frontend/package.json's audit:api script, exactly. An
# `echo`-style no-op there would hollow out the gate from inside.
EXPECTED_AUDIT_SCRIPT = "node tests/api-contract.mjs --strict"


def is_false_condition(value):
    """True for `if: false` spellings: false, 'false', '${{ false }}'."""
    if value is False:
        return True
    if isinstance(value, str):
        normalized = value.strip().strip("'\"").replace(" ", "").lower()
        if normalized.startswith("${{") and normalized.endswith("}}"):
            normalized = normalized[3:-2]
        return normalized in ("false", "0")
    return False


def softens_failure(mapping):
    """True if continue-on-error is anything other than absent/false."""
    return str(mapping.get("continue-on-error", "false")).lower() != "false"


def is_always_condition(value):
    """True for `if: always()` spellings (the summary-step allowance)."""
    if not isinstance(value, str):
        return False
    normalized = value.strip().replace(" ", "").lower()
    if normalized.startswith("${{") and normalized.endswith("}}"):
        normalized = normalized[3:-2]
    return normalized == "always()"


def normalize_run(run):
    """Canonical run text: stripped non-empty lines, one per line."""
    return "\n".join(
        line.strip() for line in str(run).splitlines() if line.strip()
    )


def join_continuations(text):
    """Join shell line continuations so `gh api \\<newline> .../releases`
    is scanned as the single command it is."""
    return re.sub(r"\\\r?\n", " ", str(text))


def audit_package_problems(repo_root, summary):
    """Rule 4, package.json side: audit:api must not be an echo no-op.

    Only checked when the file is present in the tree; a workflow-only
    overlay has no package.json, and the summary must say that surface
    was not covered rather than silently claim it was.
    """
    if repo_root is None:
        summary.append(
            "audit:api script content NOT covered "
            "(no canonical .github/workflows layout to locate "
            "web/frontend/package.json)"
        )
        return []
    package_json = Path(repo_root) / "web" / "frontend" / "package.json"
    if not package_json.is_file():
        summary.append(
            "audit:api script content NOT covered "
            f"({package_json} absent in this tree; in a real checkout "
            "the audit job itself fails loudly without it)"
        )
        return []
    try:
        doc = json.loads(package_json.read_text(encoding="utf-8"))
    except Exception as exc:  # invalid JSON: fail closed
        return [f"web/frontend/package.json: unparseable: {exc}"]
    script = (doc.get("scripts") or {}).get("audit:api")
    if script != EXPECTED_AUDIT_SCRIPT:
        return [
            "web/frontend/package.json: scripts.audit:api must be "
            f"exactly `{EXPECTED_AUDIT_SCRIPT}`, got {script!r} "
            "(an echo-style no-op would hollow out the audit gate)"
        ]
    summary.append(
        "audit:api script content covered "
        f"(web/frontend/package.json scripts.audit:api == "
        f"`{EXPECTED_AUDIT_SCRIPT}`)"
    )
    return []


def triggers_of(doc):
    """Return {event_name: config} handling YAML 1.1 `on` -> True."""
    raw = doc.get("on", doc.get(True))
    if raw is None:
        return {}
    if isinstance(raw, str):
        return {raw: None}
    if isinstance(raw, list):
        return {str(item): None for item in raw}
    if isinstance(raw, dict):
        return {str(k): v for k, v in raw.items()}
    return {"<invalid>": raw}


def permission_writes(perms):
    """List write grants in a permissions value (str or mapping)."""
    if isinstance(perms, str):
        return [perms] if perms in WRITE_PERMISSIONS else []
    if isinstance(perms, dict):
        return [f"{k}: {v}" for k, v in perms.items() if str(v) in WRITE_PERMISSIONS]
    return []


def secret_refs(doc):
    """All secret references anywhere in the workflow, names
    normalised to uppercase (GitHub stores secret names uppercase and
    references are case-insensitive), plus 'inherit' for a
    reusable-workflow job passing all secrets through, plus
    'GITHUB_TOKEN' for the equivalent `github.token` spelling."""
    names = set()

    def walk(value):
        if isinstance(value, str):
            for dotted, bracketed in SECRET_REF.findall(value):
                names.add((dotted or bracketed).upper())
            if SECRET_ALL_REF.search(value):
                names.add("toJSON(secrets)")
            if GITHUB_TOKEN_REF.search(value):
                names.add("GITHUB_TOKEN")
        elif isinstance(value, dict):
            for key, item in value.items():
                if key == "secrets" and item == "inherit":
                    names.add("inherit")
                walk(key)
                walk(item)
        elif isinstance(value, list):
            for item in value:
                walk(item)

    walk(doc)
    return names


def referenced_script_caps(run, repo_root, depth=0, seen=None):
    """Content-scan local scripts a run command invokes (two levels).

    Indirect publish (`bash scripts/ci.sh` where ci.sh pushes) is only
    visible in the script body. Syntax checks (`bash -n x.sh`) do not
    execute and are skipped, as is this guard itself (its pattern table
    names the very commands it bans). Missing files are not flagged
    here; publish-named invocations already fail by name above.
    """
    caps = []
    if repo_root is None or depth > 1:
        return caps
    seen = seen if seen is not None else set()
    for line in run.splitlines():
        if re.search(r"\b(bash|sh)\s+-[a-z]*n\b", line):
            continue
        for ref in SCRIPT_REF.findall(line):
            path = (Path(repo_root) / ref).resolve()
            if path.name == "check_f1.py" or path in seen:
                continue
            seen.add(path)
            try:
                if not path.is_file() or path.stat().st_size > 1_000_000:
                    continue
                body = path.read_text(encoding="utf-8", errors="replace")
            except OSError:
                continue
            for pattern, label in PUBLISH_RUN_PATTERNS:
                if pattern.search(join_continuations(body)):
                    caps.append(f"referenced script {ref} contains {label}")
            caps += referenced_script_caps(body, repo_root, depth + 1, seen)
    return caps


def publish_capabilities(doc, repo_root=None):
    """Return human-readable publish capabilities found in a workflow."""
    caps = []
    caps += [f"top-level permission {w}" for w in permission_writes(doc.get("permissions"))]
    jobs = doc.get("jobs") or {}
    if not isinstance(jobs, dict):
        return caps + ["jobs is not a mapping"]
    for job_name, job in jobs.items():
        if not isinstance(job, dict):
            continue
        caps += [
            f"job {job_name} permission {w}"
            for w in permission_writes(job.get("permissions"))
        ]
        job_uses = str(job.get("uses", ""))
        if job_uses:
            # Reusable workflow: opaque to this guard, may publish.
            caps.append(
                f"job {job_name} reusable-workflow uses {job_uses} (opaque)"
            )
        for step in job.get("steps") or []:
            if not isinstance(step, dict):
                continue
            uses = str(step.get("uses", ""))
            uses_l = uses.lower()
            if uses_l.startswith(("./", "../")) or ".github/actions/" in uses_l:
                caps.append(
                    f"job {job_name} local action uses {uses} (opaque composite)"
                )
            elif uses_l.startswith("docker://"):
                caps.append(f"job {job_name} docker:// uses {uses} (opaque image)")
            elif "build-push-action" in uses_l:
                with_cfg = step.get("with") or {}
                push = with_cfg.get("push")
                # Only an explicit false is build-only; true, an
                # expression, or a missing value all count as capable.
                if push is not False and str(push).lower() != "false":
                    caps.append(
                        f"job {job_name} build-push-action push={push!r} (not false)"
                    )
                # outputs type=registry/image pushes even with
                # push: false; registry cache export writes to a
                # registry too.
                outputs = str(with_cfg.get("outputs", "")).lower()
                if re.search(r"type\s*=\s*(registry|image)\b", outputs):
                    caps.append(
                        f"job {job_name} build-push-action outputs={outputs!r} "
                        "(registry/image export publishes despite push: false)"
                    )
                cache_to = str(with_cfg.get("cache-to", "")).lower()
                if re.search(r"type\s*=\s*registry\b", cache_to):
                    caps.append(
                        f"job {job_name} build-push-action cache-to={cache_to!r} "
                        "(registry cache export)"
                    )
            elif "github-script" in uses_l:
                script = str((step.get("with") or {}).get("script", ""))
                if GITHUB_SCRIPT_PUBLISH.search(script):
                    caps.append(
                        f"job {job_name} uses {uses} "
                        "(github-script release/tag write API)"
                    )
            else:
                for fragment, label in PUBLISH_USES:
                    if fragment in uses_l:
                        caps.append(f"job {job_name} uses {uses} ({label})")
                        break
            run = join_continuations(step.get("run", ""))
            for pattern, label in PUBLISH_RUN_PATTERNS:
                if pattern.search(run):
                    caps.append(f"job {job_name} run contains {label}")
            caps += [
                f"job {job_name} {cap}"
                for cap in referenced_script_caps(run, repo_root)
            ]
    return caps


def check_workflows(workflows_dir):
    """Return (problems, summary_lines)."""
    problems = []
    summary = []
    files = sorted(
        p for p in Path(workflows_dir).iterdir()
        if p.suffix in (".yml", ".yaml") and p.is_file()
    )
    if not files:
        return [f"{workflows_dir}: no workflow files found"], summary

    docs = {}
    for path in files:
        try:
            doc = yaml.load(path.read_text(encoding="utf-8"), Loader=UniqueKeyLoader)
        except Exception as exc:  # invalid YAML / duplicate keys: fail closed
            problems.append(f"{path.name}: unparseable workflow: {exc}")
            continue
        if not isinstance(doc, dict):
            problems.append(f"{path.name}: workflow is not a mapping")
            continue
        docs[path.name] = doc

    wf_path = Path(workflows_dir)
    # Referenced-script scanning needs the repo root; only derive it
    # from the canonical .github/workflows layout, never guess.
    repo_root = (
        wf_path.parent.parent
        if wf_path.name == "workflows" and wf_path.parent.name == ".github"
        else None
    )
    for name, doc in docs.items():
        triggers = triggers_of(doc)
        caps = publish_capabilities(doc, repo_root=repo_root)
        secrets = secret_refs(doc)
        manual_only = set(triggers) == {"workflow_dispatch"}
        # Rule 7: non-GITHUB_TOKEN secrets in a non-manual workflow are
        # publish capability; GITHUB_TOKEN is named, bounded by the
        # permissions check (registered caliber, see docstring).
        credential_secrets = sorted(secrets - {"GITHUB_TOKEN"})
        if credential_secrets and not manual_only:
            caps.append(
                f"secrets {credential_secrets} in non-manual workflow "
                "(credential-bearing automatic trigger)"
            )
        if name == "docker-publish.yml" and secrets:
            caps.append(
                f"secrets {sorted(secrets)} in build-only workflow "
                "(docker-publish holds no credentials)"
            )
        summary.append(
            f"{name}: triggers={sorted(triggers)} "
            f"publish_capability={'yes' if caps else 'no'}"
            + (f" secrets={sorted(secrets)}" if secrets else "")
        )
        if "permissions" not in doc:
            problems.append(f"{name}: missing top-level permissions")
        push_cfg = triggers.get("push")
        if isinstance(push_cfg, dict) and ("tags" in push_cfg or "tags-ignore" in push_cfg):
            problems.append(f"{name}: tag trigger present (tag push must publish nothing)")
        if caps and set(triggers) != {"workflow_dispatch"}:
            problems.append(
                f"{name}: publish capability {caps} with non-manual "
                f"triggers {sorted(triggers)} (only workflow_dispatch may publish)"
            )
        if name == "docker-publish.yml" and caps:
            problems.append(
                f"{name}: must stay build-only on every event, found {caps}"
            )

    # Rule 4: the audit:api gate.
    ci = docs.get("ci-quality.yml")
    if ci is None:
        problems.append("ci-quality.yml: missing (audit:api gate lives there)")
    else:
        triggers = triggers_of(ci)
        push_cfg = triggers.get("push")
        branches = push_cfg.get("branches") if isinstance(push_cfg, dict) else None
        if (
            not isinstance(branches, list)
            or "main" not in [str(b) for b in branches]
        ):
            problems.append("ci-quality.yml: must trigger on push to main")
        if isinstance(push_cfg, dict):
            for key in ("paths", "paths-ignore", "branches-ignore"):
                if key in push_cfg:
                    problems.append(
                        f"ci-quality.yml: push {key} filter would let "
                        "audit:api be skipped"
                    )
        if "pull_request" not in triggers:
            problems.append("ci-quality.yml: must trigger on pull_request")
        pr_cfg = triggers.get("pull_request")
        if isinstance(pr_cfg, dict) and pr_cfg:
            # Any pull_request filter key narrows the gate: types
            # [closed] never fires for an open PR, branches
            # [no-such-branch] never matches, paths skip most PRs.
            # The gate must fire on every pull_request, so no keys.
            for key in sorted(str(k) for k in pr_cfg):
                problems.append(
                    f"ci-quality.yml: pull_request {key} filter "
                    f"({pr_cfg.get(key)!r}) would narrow/skip the "
                    "audit:api gate; pull_request must have no "
                    "types/branches/branches-ignore/paths/"
                    "paths-ignore filter"
                )
        elif pr_cfg is not None and not isinstance(pr_cfg, dict):
            problems.append(
                f"ci-quality.yml: pull_request config {pr_cfg!r} is "
                "not a mapping; audit:api trigger cannot be verified"
            )
        job = (ci.get("jobs") or {}).get("audit-api")
        if not isinstance(job, dict):
            problems.append("ci-quality.yml: audit-api job missing")
        else:
            if "if" in job:
                problems.append(
                    "ci-quality.yml: audit-api job has if condition "
                    f"{job.get('if')!r} (a conditional gate can be "
                    "silently skipped; no if is allowed on this job)"
                )
            if softens_failure(job):
                problems.append("ci-quality.yml: audit-api job has continue-on-error")
            found = False
            inexact = False
            for step in job.get("steps") or []:
                if not isinstance(step, dict):
                    continue
                label = step.get("name") or step.get("uses") or "<unnamed>"
                if softens_failure(step):
                    problems.append(
                        f"ci-quality.yml: audit-api step {label!r} "
                        "has continue-on-error"
                    )
                run = normalize_run(step.get("run", ""))
                if "npm run audit:api" in run:
                    # The gate step itself (the summary step only
                    # echoes the audit:api heading; it does not run
                    # the command): no if, exact run form.
                    if "if" in step:
                        problems.append(
                            "ci-quality.yml: audit-api gate step "
                            f"{label!r} has if condition "
                            f"{step.get('if')!r} (a conditional gate "
                            "can be silently skipped; no if is "
                            "allowed on the audit:api step)"
                        )
                    if run not in AUDIT_RUN_FORMS:
                        inexact = True
                        problems.append(
                            "ci-quality.yml: audit-api gate step run "
                            "must be exactly `npm run audit:api` or "
                            "the pipefail+tee form, got "
                            f"`{run}` (suffixes such as `|| true`, "
                            "`; true` or `|| echo ...` swallow the "
                            "failure and soften the gate)"
                        )
                    elif str(step.get("working-directory", "")) != "web/frontend":
                        problems.append(
                            "ci-quality.yml: audit:api must run in web/frontend "
                            "(audit:api is defined in web/frontend/package.json)"
                        )
                    else:
                        found = True
                elif "if" in step and not (
                    is_always_condition(step.get("if"))
                    and str(step.get("name", "")).startswith("Summarize")
                ):
                    # Non-gate steps: only the summary step may carry
                    # if: always() (it reports, it does not gate).
                    # Any other if can skip checkout/setup and hollow
                    # out the job around the gate.
                    problems.append(
                        f"ci-quality.yml: audit-api step {label!r} "
                        f"has if condition {step.get('if')!r} (only "
                        "the Summarize step may use if: always())"
                    )
            if not found and not inexact:
                problems.append("ci-quality.yml: no step runs `npm run audit:api` in web/frontend")

        # Rule 6: the guard's own wiring (self-check). Deleting or
        # softening f1-guard must fail by name, not pass silently.
        guard = (ci.get("jobs") or {}).get("f1-guard")
        if not isinstance(guard, dict):
            problems.append(
                "ci-quality.yml: f1-guard job missing "
                "(guard wiring removed; automatic publish could return unseen)"
            )
        else:
            if is_false_condition(guard.get("if")):
                problems.append("ci-quality.yml: f1-guard job has if: false")
            if softens_failure(guard):
                problems.append("ci-quality.yml: f1-guard job has continue-on-error")
            check_found = test_found = check_inexact = test_inexact = False
            for step in guard.get("steps") or []:
                if not isinstance(step, dict):
                    continue
                label = step.get("name") or step.get("uses") or "<unnamed>"
                if is_false_condition(step.get("if")):
                    problems.append(
                        f"ci-quality.yml: f1-guard step {label!r} has if: false"
                    )
                if softens_failure(step):
                    problems.append(
                        f"ci-quality.yml: f1-guard step {label!r} "
                        "has continue-on-error"
                    )
                run = str(step.get("run", "")).strip()
                if run == F1_GUARD_CHECK_RUN:
                    check_found = True
                elif "scripts/check_f1.py" in run:
                    check_inexact = True
                    problems.append(
                        "ci-quality.yml: f1-guard check step run must be "
                        f"exactly `{F1_GUARD_CHECK_RUN}`, got `{run}` "
                        "(suffixes such as `|| true` soften the gate)"
                    )
                if run == F1_GUARD_TEST_RUN:
                    test_found = True
                elif "test_check_f1" in run:
                    test_inexact = True
                    problems.append(
                        "ci-quality.yml: f1-guard unit-test step run must be "
                        f"exactly `{F1_GUARD_TEST_RUN}`, got `{run}`"
                    )
            if not check_found and not check_inexact:
                problems.append(
                    "ci-quality.yml: f1-guard job has no step running "
                    f"exactly `{F1_GUARD_CHECK_RUN}`"
                )
            if not test_found and not test_inexact:
                problems.append(
                    "ci-quality.yml: f1-guard job has no unit-test step "
                    f"running exactly `{F1_GUARD_TEST_RUN}`"
                )

    # Rule 4, package.json side (echo no-op inside the gate).
    problems += audit_package_problems(repo_root, summary)
    return problems, summary


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workflows", default=".github/workflows")
    args = parser.parse_args(argv)
    problems, summary = check_workflows(args.workflows)
    for line in summary:
        print(line)
    if problems:
        for problem in problems:
            print(f"FAIL: {problem}")
        print(f"F1 guard: FAIL ({len(problems)} problem(s))")
        return 1
    print(
        "F1 guard: PASS (no automatic publish path; "
        "audit:api and f1-guard gates present)"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
