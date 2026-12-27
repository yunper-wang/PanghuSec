# Audit and Monitoring

[中文](../zh-CN/audit-and-monitoring.md)

PanghuSec has separate observability streams:

- Audit: who performed platform management actions.
- Monitor: how tool executions ran.
- HITL logs: why a tool call was approved, edited, or rejected.
- Process details: how an Agent chained reasoning, tools, and outputs.

Use them together during review.

## Audit

Config:

```yaml
audit:
  enabled: true
  retention_days: 15
  max_detail_bytes: 8192
```

Entries are written by middleware for every `/api` write operation and login success/failure (plugin proxy/gateway forwarding excluded), recording only method, path, status, actor and source — never request bodies, query strings, tokens or passwords; permission-denied write attempts are recorded too. `audit.enabled: false` disables writing; `retention_days` (default 15, 0 keeps everything) prunes older entries on write.

Endpoints:

- `GET /api/audit/meta`
- `GET /api/audit/summary`
- `GET /api/audit/logs`
- `GET /api/audit/logs/:id`
- `GET /api/audit/logs/export`

Watch for login failures, password changes, config updates, external MCP changes, WebShell/C2 actions, and HITL rejections.

## Tool Monitoring

Config:

```yaml
monitor:
  retention_days: 90
```

Endpoints:

- `GET /api/monitor`
- `GET /api/monitor/execution/:id`
- `POST /api/monitor/execution/:id/cancel`
- `GET /api/monitor/stats`
- `GET /api/monitor/calls-timeline`

Monitoring is for execution state, duration, cancellation, and result review. It is not a substitute for platform audit.

## Retention Guidance

Security-tool logs can include targets, paths, commands, and sensitive outputs. Longer retention is not always safer.

- Short engagements: 15-30 days.
- Continuous red-team platform: 90-180 days.
- Compliance archive: export and encrypt.

## Review Checklist

Weekly:

- failed logins and unusual IPs;
- config changes;
- long-running or frequently failing tools;
- external MCP state;
- DB size and disk.

After engagement:

- export required evidence;
- delete stale WebShell/C2 resources;
- clean uploads and temporary workspaces;
- archive reports, vulnerabilities, and project facts.

## Source Anchors

- Audit and monitoring logic: `rust/crates/panghusec-server/src/operations.rs`
- Persistent records and retention: `rust/crates/panghusec-server/src/db.rs`
- HTTP handlers: `rust/crates/panghusec-server/src/server.rs`
- HITL records: `rust/crates/panghusec-server/src/hitl.rs`
