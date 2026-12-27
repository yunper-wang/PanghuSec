# 渗透测试 Agent MCP

[English](README.md)

一个把 Claude 驱动的渗透测试工程师包装成 MCP 工具的服务。调用方下发
任务后，内部以 `pent_claude_agent_config.yaml` 中的工具、可选的嵌套
MCP 服务与系统提示词运行一轮 Agent 会话，并把最终报告以文本返回。
任务串行执行；任务运行期间状态查询仍可应答。

## 工具

| 工具 | 参数 | 返回 |
|------|------|------|
| `pent_claude_run_pentest_task` | `task`（字符串） | 渗透测试任务的执行结果。 |
| `pent_claude_analyze_vulnerability` | `vuln_info`（字符串） | 风险评级、影响、利用前提与修复建议。 |
| `pent_agent_execute` | `task`（字符串） | 通用任务结果；Agent 自行选择工具。 |
| `pent_agent_diagnose` | `target`（字符串：URL、IP 或域名） | 目标的初步安全评估。 |
| `pent_claude_status` | — | 执行次数、最近任务/结果摘要、SDK 与配置可用性。 |

## 依赖

- Python 3.10+
- 启动本服务的解释器中需有 `claude-agent-sdk` 与 `pyyaml`
  （`pip install claude-agent-sdk pyyaml`，或使用项目 venv）。

两个包均为懒加载：缺失时服务仍可启动、列出工具、应答
`pent_claude_status`，任务类工具会返回指明缺失项的提示，而不是让
连接直接失败。

## 配置

默认读取脚本同目录的 `pent_claude_agent_config.yaml`，可用
`--config /path/to/config.yaml` 或环境变量 `PENT_CLAUDE_AGENT_CONFIG`
覆盖。支持的键：

- `cwd` — Agent 工作目录
- `allowed_tools` / `disallowed_tools` — Agent 工具允许/禁用名单
- `mcp_servers` — Agent 可调用的嵌套 MCP 服务（例如同级的
  `reverse_shell` 服务）
- `env` — Agent 进程环境变量（API Key、模型、Base URL），值按字符串透传
- `system_prompt` — Agent 的角色与规则
- `setting_sources` — Agent 自身设置的加载来源

`${PROJECT_ROOT}`（仓库根目录）与 `${SCRIPT_DIR}`（本目录）会在 `cwd`
及 `mcp_servers` 内部任意位置展开。

## 在 PanghuSec 中接入

**设置 → 外部 MCP → 添加**，粘贴以下 JSON（替换为你的真实路径）：

```json
{
  "pent-claude-agent": {
    "command": "/absolute/path/to/PanghuSec/venv/bin/python3",
    "args": [
      "/absolute/path/to/PanghuSec/mcp-servers/pent_claude_agent/mcp_pent_claude_agent.py",
      "--config",
      "/absolute/path/to/PanghuSec/mcp-servers/pent_claude_agent/pent_claude_agent_config.yaml"
    ],
    "description": "渗透测试工程师 Agent",
    "timeout": 300,
    "external_mcp_enable": true
  }
}
```

保存后点**启动**。`timeout` 要给足：真实任务可能跑数分钟。其他 MCP
客户端填同样的 stdio `command`/`args` 即可。

## 单独运行

```bash
python3 mcp-servers/pent_claude_agent/mcp_pent_claude_agent.py [--config PATH]
```

进程随即在 stdin/stdout 上说 MCP 协议。

## 安全

- 仅限已授权目标与范围；每个任务中都应写明。
- Agent 可通过其允许工具执行 Shell 命令。请把配置（尤其是
  `allowed_tools`、`mcp_servers`、`env`）视为特权配置，真实 API Key
  不要进版本库，优先用环境变量。
