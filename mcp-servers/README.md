# PanghuSec MCP Servers

[中文](README_CN.md)

Standalone [Model Context Protocol](https://modelcontextprotocol.io/) servers
that ship with PanghuSec. Each one is a single Python file speaking MCP over
stdio (newline-delimited JSON-RPC 2.0), so any MCP client can spawn it —
PanghuSec itself, Cursor, VS Code with an MCP extension, Claude Code, or your
own tooling. Nothing here needs the PanghuSec backend to be running.

## Servers

| Directory | Purpose | Extra dependencies |
|-----------|---------|--------------------|
| [reverse_shell](reverse_shell/) | TCP listener for an authorized reverse-shell session: start/stop, status, send commands, disconnect. | None — Python 3.10+ standard library only. |
| [pent_claude_agent](pent_claude_agent/) | Claude-backed penetration-testing engineer: run tasks, analyze vulnerabilities, diagnose targets. | `claude-agent-sdk`, `pyyaml` |

## Wiring a server into a client

Stdio servers are launched by the client, so `command` and every path in
`args` must be absolute. PanghuSec: **Settings → External MCP → Add**, paste
the JSON from the server's own README, save, then **Start**. Other clients
take the same `command`/`args` pair in their own MCP config file
(`~/.cursor/mcp.json`, `.mcp.json`, …); consult that client's documentation
for the exact location.

## Ground rules

- Authorized, isolated test environments only. These tools execute commands
  and probe targets; keep every target inside the agreed scope.
- Secrets (API keys) belong in environment variables or the agent config file
  on your own machine — never commit real keys.
