# PanghuSec MCP 服务

[English](README.md)

随 PanghuSec 提供的独立 [MCP（Model Context Protocol）](https://modelcontextprotocol.io/)
服务。每个服务都是单个 Python 文件，通过 stdio 以换行分隔的 JSON-RPC 2.0
说 MCP 协议，任意 MCP 客户端都能拉起它——PanghuSec 本身、Cursor、带 MCP
扩展的 VS Code、Claude Code，或你自己的工具。运行它们不需要 PanghuSec
后端在跑。

## 服务一览

| 目录 | 用途 | 额外依赖 |
|------|------|----------|
| [reverse_shell](reverse_shell/) | 已授权反向 Shell 会话的 TCP 监听：启停、状态、发命令、断开。 | 无——仅需 Python 3.10+ 标准库。 |
| [pent_claude_agent](pent_claude_agent/) | Claude 驱动的渗透测试工程师：执行任务、分析漏洞、诊断目标。 | `claude-agent-sdk`、`pyyaml` |

## 接入客户端

stdio 服务由客户端拉起，`command` 与 `args` 中的路径都必须用绝对路径。
PanghuSec：**设置 → 外部 MCP → 添加**，粘贴各服务 README 中的 JSON，
保存后点**启动**。其他客户端在各自的 MCP 配置文件（`~/.cursor/mcp.json`、
`.mcp.json` 等）中填同样的 `command`/`args`，具体位置见该客户端文档。

## 约定

- 仅用于已授权、隔离的测试环境。这些工具会执行命令、探测目标，
  所有目标必须在约定范围内。
- 密钥（API Key）放在环境变量或本机 Agent 配置文件中，不要把真实密钥提交进仓库。
