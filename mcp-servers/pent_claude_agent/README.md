# Pentest Agent MCP

[中文](README_CN.md)

An MCP server that fronts a Claude-backed penetration-testing engineer. The
calling client hands over a task; internally one agent session runs with its
own tools, optional nested MCP servers, and system prompt from
`pent_claude_agent_config.yaml`, then returns its final report as text.
Tasks execute one at a time; status stays answerable while a task runs.

## Tools

| Tool | Parameters | Returns |
|------|------------|---------|
| `pent_claude_run_pentest_task` | `task` (string) | Result of the penetration-testing task. |
| `pent_claude_analyze_vulnerability` | `vuln_info` (string) | Risk rating, impact, exploitation prerequisites, remediation. |
| `pent_agent_execute` | `task` (string) | Result of a general task; the agent picks its own tools. |
| `pent_agent_diagnose` | `target` (string: URL, IP, or domain) | Preliminary security assessment of the target. |
| `pent_claude_status` | — | Task count, last task/result preview, SDK and config availability. |

## Requirements

- Python 3.10+
- `claude-agent-sdk` and `pyyaml` in the interpreter that launches the
  server (`pip install claude-agent-sdk pyyaml`, or use the project venv).

Both packages are imported lazily: without them the server still starts,
lists tools, and answers `pent_claude_status`, while task tools return a
message naming the missing piece instead of failing the connection.

## Configuration

Default: `pent_claude_agent_config.yaml` beside the script. Override with
`--config /path/to/config.yaml` or the `PENT_CLAUDE_AGENT_CONFIG`
environment variable. Recognized keys:

- `cwd` — agent working directory
- `allowed_tools` / `disallowed_tools` — agent tool allow/deny lists
- `mcp_servers` — nested MCP servers the agent may call (for example the
  sibling `reverse_shell` server)
- `env` — environment for the agent process (API key, model, base URL);
  values are passed through as strings
- `system_prompt` — role and rules for the agent
- `setting_sources` — where the agent loads its own settings from

`${PROJECT_ROOT}` (repository root) and `${SCRIPT_DIR}` (this directory)
are expanded in `cwd` and anywhere inside `mcp_servers`.

## Setup in PanghuSec

**Settings → External MCP → Add**, then paste (with your real paths):

```json
{
  "pent-claude-agent": {
    "command": "/absolute/path/to/PanghuSec/venv/bin/python3",
    "args": [
      "/absolute/path/to/PanghuSec/mcp-servers/pent_claude_agent/mcp_pent_claude_agent.py",
      "--config",
      "/absolute/path/to/PanghuSec/mcp-servers/pent_claude_agent/pent_claude_agent_config.yaml"
    ],
    "description": "Penetration-testing engineer agent",
    "timeout": 300,
    "external_mcp_enable": true
  }
}
```

Save and click **Start**. A generous `timeout` matters: real tasks run for
minutes. Other MCP clients take the same stdio `command`/`args`.

## Run standalone

```bash
python3 mcp-servers/pent_claude_agent/mcp_pent_claude_agent.py [--config PATH]
```

The process then speaks MCP on stdin/stdout.

## Security

- Authorized targets and scope only; state them in every task.
- The agent can run shell commands via its allowed tools. Treat the config
  (especially `allowed_tools`, `mcp_servers`, and `env`) as privileged, keep
  real API keys out of version control, and prefer environment variables.
