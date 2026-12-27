#!/usr/bin/env python3
"""M6 deprecation-observation report for PanghuSec legacy guards/aliases.

Log line format (v1), emitted to stderr / browser console by the guards:

    PANGHU_DEPRECATION v=1 ts=<unix-seconds> item=<item-id> detail=<token>

``detail`` is a name only (e.g. an environment-variable name); values,
tokens and paths must never be logged.  This script also accepts ISO-8601
timestamps in ``ts=`` so hand-written / simulated logs stay readable.

Eligibility rule (see M6-OBSERVATION.md): an item is retirement-eligible
only when ALL of the following hold -- the 14 days cannot be compressed,
back-dated, or inferred from a missing log file:

* ``--since`` (observation start, i.e. when the instrumented build was
  deployed) is set;
* at least ``--required-days`` (default 14) x 24h have elapsed since
  ``max(since, last hit)`` up to ``--as-of``;
* log coverage is attested with ``--coverage-start/--coverage-end``
  spanning that whole zero-hit window (a silent log that was rotated
  away or a server that was down proves nothing);
* the item's evidence scope is server-side, unless the operator passes
  ``--allow-client-evidence`` / ``--allow-partial-evidence`` attesting
  that client / partial logs were actually collected for the fleet.

Usage:
    python3 scripts/deprecation_report.py --since 2027-01-01 \
        --coverage-start 2027-01-01 --coverage-end 2027-01-20 \
        --as-of 2027-01-20 server.log [more.log ...]
    python3 scripts/deprecation_report.py --json ... < server.log
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

MARKER = "PANGHU_DEPRECATION"
SECONDS_PER_DAY = 86_400


@dataclass(frozen=True)
class Item:
    id: str
    category: str
    # server: hits land in server/container stderr.
    # client: hits land in a browser/extension console only; a server log
    #         can never prove zero for these.
    # partial: some paths are instrumented, others are not countable.
    # none: no code path accepts the old form; nothing to observe.
    scope: str
    description: str
    retirement: str


# Registry: keep in sync with M6-OBSERVATION.md.  Ids are stable log keys;
# never rename an id mid-observation (that would reset its history).
ITEMS: tuple[Item, ...] = (
    Item(
        "legacy-env-guard", "env", "server",
        "Startup rejection of non-empty CSAI_*/CYBERSTRIKE_* variables "
        "(env_guard.rs, docker/entrypoint.sh, compose presence passthrough).",
        "Remove guard + compose passthrough only at a major version; "
        "removal re-enables silent-ignore of bind/TLS/data-dir settings.",
    ),
    Item(
        "legacy-auth-storage-purge", "storage", "client",
        "Web UI delete-only purge of the pre-rename auth storage key "
        "(web/frontend/src/lib/http.js).",
        "Remove purge; any surviving old token then stays in storage "
        "indefinitely instead of being deleted on next visit.",
    ),
    Item(
        "legacy-extension-token-purge", "storage", "client",
        "Browser-extension delete-only purge of pre-rename token keys "
        "(plugins/browser-extension/.../lib/storage.js).",
        "Remove purge; same residual-token caveat as the web purge.",
    ),
    Item(
        "legacy-backup-format-reject", "backup", "server",
        "Inspect/restore rejecting a pre-rename backup magic "
        "(backup.rs; only PANGHUB1 / .panghu-backup is accepted).",
        "Nothing to remove functionally (old format already rejected); "
        "retirement only drops the explicit detection/logging branch.",
    ),
    Item(
        "legacy-envelope-marker-neutralize", "protocol", "partial",
        "Neutralizing pre-rename data-envelope markers in tool output "
        "(agent-runtime output_policy.rs). History-replay neutralization "
        "(project_context.rs) is generic and not counted.",
        "Do not remove on zero hits alone: this is an anti-spoofing "
        "guard, not a compatibility alias.",
    ),
    Item(
        "legacy-runtime-path-migration", "storage", "server",
        "Startup migration of legacy runtime paths/engine id "
        "(server.rs: pi-sessions, .pi/plantask, engine=pi).",
        "Remove migration; unmigrated installs would start with empty "
        "session/plantask dirs instead of moved data.",
    ),
    Item(
        "legacy-session-dir-fallback", "storage", "server",
        "Fallback to data/pi-sessions when data/agent-sessions is absent "
        "(backup.rs build_plan, compat/storage_terminal.rs).",
        "Remove fallback once runtime-path migration is retired.",
    ),
    Item(
        "legacy-db-pi-migration", "storage", "server",
        "DB migration of pre-rename pi session records (db.rs, M5 surface "
        "db_pi_migration; metrics panghusec_legacy_contract_hits_total).",
        "Remove migration once zero hits are proven; unmigrated records "
        "would no longer be converted.",
    ),
    Item(
        "legacy-plantask-alias", "storage", "server",
        "plantask storage-category/config-key alias accepted by M5 "
        "(config_plantask_key, storage_category_plantask surfaces).",
        "Remove alias after zero-hit observation; old category id then "
        "stops resolving.",
    ),
    Item(
        "legacy-protocol-alias", "protocol", "none",
        "No pre-rename protocol alias is accepted: plugin apiVersion / "
        "manifest name / ready header, metrics names and agent/skill ids "
        "only recognize the panghusec forms.",
        "Already retired; listed so the registry is complete. Zero "
        "hits here are meaningless and never gate anything.",
    ),
)

ITEM_BY_ID = {item.id: item for item in ITEMS}
_KV_RE = re.compile(r"(\w+)=([^\s]+)")


def parse_time(value: str) -> float:
    """Parse epoch seconds, an ISO-8601 datetime, or a YYYY-MM-DD date (UTC)."""
    text = value.strip()
    try:
        return float(text)
    except ValueError:
        pass
    normalized = text[:-1] + "+00:00" if text.endswith(("Z", "z")) else text
    try:
        parsed = datetime.fromisoformat(normalized)
    except ValueError as exc:
        raise ValueError(f"unparseable timestamp: {value!r}") from exc
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.timestamp()


def format_time(epoch: float | None) -> str | None:
    if epoch is None:
        return None
    return datetime.fromtimestamp(epoch, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


@dataclass
class Hit:
    item: str
    ts: float
    detail: str


def parse_lines(lines, *, dedupe: bool = False):
    """Return (hits, malformed_count, unknown_item_ids)."""
    hits: list[Hit] = []
    malformed = 0
    unknown: set[str] = set()
    seen: set[str] = set()
    for raw in lines:
        line = raw.strip()
        if MARKER not in line:
            continue
        if dedupe:
            if line in seen:
                continue
            seen.add(line)
        fields = dict(_KV_RE.findall(line.split(MARKER, 1)[1]))
        item = fields.get("item", "")
        if fields.get("v") != "1" or not item or "ts" not in fields:
            malformed += 1
            continue
        try:
            ts = parse_time(fields["ts"])
        except ValueError:
            malformed += 1
            continue
        if item not in ITEM_BY_ID:
            unknown.add(item)
            continue
        hits.append(Hit(item=item, ts=ts, detail=fields.get("detail", "")))
    return hits, malformed, sorted(unknown)


def build_report(hits, *, since, as_of, required_days,
                 coverage_start, coverage_end,
                 allow_client=False, allow_partial=False,
                 malformed=0, unknown=()):
    rows = []
    for item in ITEMS:
        own = sorted(h.ts for h in hits if h.item == item.id)
        future = [ts for ts in own if ts > as_of]
        past = [ts for ts in own if ts <= as_of]
        last = past[-1] if past else None
        in_window = [ts for ts in past if since is not None and ts >= since]

        reasons: list[str] = []
        zero_days = None
        if item.scope == "none":
            reasons.append("no-accepted-alias:nothing-to-observe")
        if since is None:
            reasons.append("observation-start-not-set")
        else:
            zero_since = max(since, last) if last is not None else since
            elapsed = as_of - zero_since
            zero_days = int(elapsed // SECONDS_PER_DAY) if elapsed >= 0 else 0
            if elapsed < required_days * SECONDS_PER_DAY:
                reasons.append(
                    f"zero-window-{zero_days}d<required-{required_days}d")
            if coverage_start is None or coverage_end is None:
                reasons.append("coverage-not-attested")
            elif coverage_start > zero_since or coverage_end < as_of:
                reasons.append("coverage-gap")
        if future:
            reasons.append("future-hit-clock-skew")
        if item.scope == "client" and not allow_client:
            reasons.append("client-evidence-not-collected")
        if item.scope == "partial" and not allow_partial:
            reasons.append("partial-evidence-not-attested")

        rows.append({
            "item": item.id,
            "category": item.category,
            "scope": item.scope,
            "calls_total": len(past),
            "calls_in_window": len(in_window),
            "future_calls": len(future),
            "last_call": format_time(last),
            "zero_days": zero_days,
            "required_days": required_days,
            "retirement_eligible": not reasons,
            "blocked_by": reasons,
        })
    return {
        "observation_start": format_time(since),
        "as_of": format_time(as_of),
        "required_days": required_days,
        "coverage_start": format_time(coverage_start),
        "coverage_end": format_time(coverage_end),
        "malformed_lines": malformed,
        "unknown_items": list(unknown),
        "items": rows,
    }


def render_text(report) -> str:
    lines = [
        f"observation_start={report['observation_start']} "
        f"as_of={report['as_of']} required_days={report['required_days']} "
        f"coverage={report['coverage_start']}..{report['coverage_end']} "
        f"malformed={report['malformed_lines']} "
        f"unknown={','.join(report['unknown_items']) or '-'}",
        f"{'item':38} {'scope':8} {'calls':>5} {'window':>6} "
        f"{'last_call':21} {'zero_d':>6}  eligible / blocked_by",
    ]
    for row in report["items"]:
        lines.append(
            f"{row['item']:38} {row['scope']:8} {row['calls_total']:>5} "
            f"{row['calls_in_window']:>6} {row['last_call'] or '-':21} "
            f"{row['zero_days'] if row['zero_days'] is not None else '-':>6}  "
            f"{'YES' if row['retirement_eligible'] else 'no'}"
            + ("" if row["retirement_eligible"]
               else " (" + "; ".join(row["blocked_by"]) + ")")
        )
    return "\n".join(lines)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("logs", nargs="*", help="log files (default: stdin)")
    parser.add_argument("--since", help="observation start (epoch/ISO/date)")
    parser.add_argument("--as-of", help="report time (default: now, UTC)")
    parser.add_argument("--required-days", type=int, default=14)
    parser.add_argument("--coverage-start",
                        help="attested log-coverage window start")
    parser.add_argument("--coverage-end",
                        help="attested log-coverage window end")
    parser.add_argument("--allow-client-evidence", action="store_true",
                        help="attest client console logs were collected")
    parser.add_argument("--allow-partial-evidence", action="store_true",
                        help="attest partial-coverage items were reviewed")
    parser.add_argument("--dedupe", action="store_true",
                        help="drop exact duplicate lines (log-rotation overlap)")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)

    if args.required_days <= 0:
        parser.error("--required-days must be positive")
    try:
        since = parse_time(args.since) if args.since else None
        as_of = (parse_time(args.as_of) if args.as_of
                 else datetime.now(timezone.utc).timestamp())
        coverage_start = (parse_time(args.coverage_start)
                          if args.coverage_start else None)
        coverage_end = (parse_time(args.coverage_end)
                        if args.coverage_end else None)
    except ValueError as exc:
        parser.error(str(exc))
    if since is not None and as_of < since:
        parser.error("--as-of is before --since")

    lines: list[str] = []
    if args.logs:
        for name in args.logs:
            try:
                lines.extend(Path(name).read_text(
                    encoding="utf-8", errors="replace").splitlines())
            except OSError as exc:
                print(f"deprecation_report: cannot read {name}: {exc}",
                      file=sys.stderr)
                return 2
    else:
        lines = sys.stdin.read().splitlines()

    hits, malformed, unknown = parse_lines(lines, dedupe=args.dedupe)
    report = build_report(
        hits, since=since, as_of=as_of, required_days=args.required_days,
        coverage_start=coverage_start, coverage_end=coverage_end,
        allow_client=args.allow_client_evidence,
        allow_partial=args.allow_partial_evidence,
        malformed=malformed, unknown=unknown)
    print(json.dumps(report, ensure_ascii=False, indent=2)
          if args.json else render_text(report))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
