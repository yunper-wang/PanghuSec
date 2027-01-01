<div align="center">
  <img src="images/logo.svg" alt="PanghuSec" width="120">
  <h1>PanghuSec · 胖虎安全</h1>
  <p><strong>自托管的 Rust 安全 Agent 平台：让 AI 智能体在可核查、可治理的边界内完成安全作业。</strong></p>
  <p>
    <a href="https://github.com/yunper-wang/PanghuSec/actions/workflows/rust.yml"><img alt="Rust quality" src="https://github.com/yunper-wang/PanghuSec/actions/workflows/rust.yml/badge.svg"></a>
    <a href="https://github.com/yunper-wang/PanghuSec/actions/workflows/frontend-build.yml"><img alt="Frontend build" src="https://github.com/yunper-wang/PanghuSec/actions/workflows/frontend-build.yml/badge.svg"></a>
    <a href="LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/license-Apache--2.0-blue.svg"></a>
  </p>
  <p><strong>中文</strong> · <a href="README.md">English</a></p>
</div>

PanghuSec（胖虎安全）把交互式安全对话、目标驱动的深度测评、批量任务、项目资产、漏洞与证据管理整合在一个自托管平台里。后端与 Agent Runtime 均为 Rust 原生实现（`panghusec-server`），前端为 React 19 单页应用，数据由 SQLite 支撑，单容器即可部署。

它强调三件事：**执行可核查**（每一步工具调用都有回执与证据账本）、**能力可扩展**（技能、角色、智能体、工具配方、MCP 与插件均可在界面中管理）、**边界可治理**（RBAC、范围纪律、HITL 审批、审计日志与默认回环发布）。

## 界面预览

| 系统仪表盘 | 系统仪表盘（深色） |
| :---: | :---: |
| ![系统仪表盘](images/dashboard.svg) | ![系统仪表盘（深色）](images/dark.svg) |

## 快速开始（Docker，推荐）

新机器只需装好 Docker（含 Compose），然后：

```bash
git clone https://github.com/yunper-wang/PanghuSec.git
cd PanghuSec
docker compose pull && docker compose up -d
```

打开 **https://127.0.0.1:8080/**，用 `admin` / 初始密码 `Admin@123` 登录，首次登录会强制修改密码。默认是自签名证书，浏览器报隐私警告时点**高级 → 继续前往 127.0.0.1** 一次即可，否则登录请求会被证书拦截。

开箱即用的默认行为：

- **只发布在回环地址**：控制台端口默认绑定 `127.0.0.1`，把 compose 文件照抄到云主机也不会暴露到局域网或公网。
- **存储自动绑定**：六个 Docker 命名卷自动创建，数据随容器/镜像升级保留；软配额默认 10GB（`PANGHU_STORAGE_QUOTA_GB` 可调，`0` 为不限），超额只警告、不阻断启动、不删数据。
- **容器插件一键安装**：compose 默认挂载 Docker socket，镜像内置 Docker CLI 与 Compose 插件，能力市场的容器插件（如 ARTEX）点安装即可。注意 socket 访问等同宿主 root 权限，只装可信插件；不需要时删掉 `docker-compose.yml` 里 socket 那一行再 `docker compose up -d`。
- **双架构镜像**：已发布的 `ghcr.io/yunper-wang/panghusec:slim` 同时支持 `linux/amd64` 与 `linux/arm64`（原生构建，无模拟）。

若 `docker compose` 不识别（没装 Compose 插件，Colima 常见），安装独立版（macOS：`brew install docker-compose`）后用 `docker-compose` 代替 `docker compose` 即可。

### 第一次使用

1. 登录后先改初始密码（强制流程，无法跳过）。
2. 到 **设置 → 模型通道与连接测试** 配置一个支持工具调用（Tool Calling）的模型渠道：OpenAI 兼容、DeepSeek、Anthropic 均可；API Key 只保存在服务端，浏览器不接触密钥。
3. 在**对话**页直接下达任务；输入 `/` 可从技能库选择技能注入本次对话。
4. 需要长时间自主探索时用**深度测评**；批量作业用**任务**队列。

### 更新已有部署

```bash
cd PanghuSec
git pull
docker compose pull && docker compose up -d
```

命名卷中的数据不受影响。若你的旧部署用的是 `./docker-data` 目录挂载，更新前先看[部署文档](docs/zh-CN/deployment.md)里的迁移说明，避免新 compose 切到命名卷后看起来像数据不见了。

### 对外暴露（慎重）

确需从局域网/公网访问时，在 `.env` 显式设置 `PANGHU_BIND_HOST=0.0.0.0`，并同时满足：已修改初始管理员密码、放在 TLS 反向代理之后、加防火墙/白名单。非回环绑定启动时会打印警告（HTTPS 也一样）。由反向代理终止 TLS 时设置 `PANGHU_HTTP=true`，让容器内走明文 HTTP。

## 功能一览

界面共 21 页，左轨 9 个入口按作业域组织；「能力」只保留 6 个核心（能力平台 / MCP / 知识 / 技能 / 智能体 / 角色管理），项目与文件归「任务」，WebShell 与 C2 归「测评」。

| 领域 | 能力 |
| --- | --- |
| 对话与 Agent Runtime | 单代理、Deep、Plan-Execute、Supervisor 多代理模式；流式输出、工具调用循环、取消与 Steering、上下文压缩、会话持久化与中断恢复；对话框 `/` 调用技能，发送时把完整技能指令注入系统提示词，未知/禁用技能明确报错 |
| 深度测评 | 目标与验收条件驱动的长时间自主探索：探索图谱、意图队列、人工问答、暂停/恢复/重开/归档、步骤依赖与死锁诊断、回执核对 |
| 任务与项目 | 批量任务队列（并发控制、暂停/恢复/重跑、Cron 调度）、项目与项目事实板、文件管理、证据关联 |
| 资产与漏洞 | 资产库（批量导入/更新/删除、范围纪律）、漏洞 CRUD 与统计、验证等级、复测、证据请求/导入/导出、攻击链图谱、ASM 任务与结果同步 |
| 测评工具 | WebShell 连接与命令执行历史、多编码输出解码；C2 HTTP/HTTPS/WebSocket/TCP 监听器、会话、任务、Profile、文件传输与原生 Rust payload 构建 |
| 能力与工具 | 能力平台（插件目录、Manifest 校验、安装/升级/启停/卸载、健康检查、数据快照回滚）、MCP 联邦（HTTP/SSE/stdio 工具发现、启停、工具目录 SHA-256 信任基线与漂移检测）、知识库（Markdown + SQLite 双写、关键词/本地向量检索）、技能包、智能体、角色 |
| 工作流 | 工作流定义 CRUD、DAG/节点校验、Dry Run、运行详情、节点重放与审批恢复 |
| 治理与运维 | RBAC 与逐权限 scope、HITL 审批策略与白名单、工具调用守卫、审计日志、Token 用量监控、通知中心、加密备份/恢复、带回滚的系统更新、存储清理、Prometheus 指标 |
| 机器人接入 | 一次性绑定码；微信 iLink、企业微信、Telegram、Slack、Discord、钉钉、飞书、QQ 官方机器人 |

仓库内置 **23 个技能包、13 个角色、14 个智能体与 90 个 YAML 工具配方**，均可在 Web 界面查看与扩展。工具配方只描述如何调用工具，不自带第三方安全二进制；`kali` 镜像变体（本地构建）预装常用工具。

前端为浅色高级感设计系统（DF-1 光圈守望标识），21 页统一布局令牌，桌面与移动端各自统一的控件尺寸与状态；大表（千行级）窗口化虚拟滚动渲染。布局、遮挡、裁剪与组件状态由 400+ 浏览器回归测试持续守卫（见[测试](#开发与测试)）。

## 架构

| 组件 | 职责 |
| --- | --- |
| `rust/crates/panghusec-server` | HTTP/SSE/NDJSON API、SQLite schema 与迁移、RBAC、运行时执行、调度 worker、Plugin Hub、C2/ASM/WebShell、更新、备份、静态前端托管 |
| `rust/crates/agent-runtime` | Run 状态机、工具循环、上下文压缩、Steering、证据账本、Mission 验收、子代理与多代理协调、Workflow |
| `rust/crates/agent-provider` | OpenAI 兼容、DeepSeek、Anthropic 与 echo Provider；流式事件、重试与故障切换 |
| `rust/crates/agent-tools` 等 | 工具注册表、工作区边界内置工具、YAML 安全工具配方、HITL 与执行回执 |
| `web/frontend` | React 19 + Vite 前端源码，构建产物写入 `web/static/app` 并随仓库提交 |
| `skills/`、`roles/`、`agents/`、`tools/` | 技能包、角色、智能体提示词与工具配方 |

```text
PanghuSec/
├── rust/crates/          # 后端与 Agent Runtime（Cargo workspace）
├── web/
│   ├── frontend/         # React 19 + Vite 源码与浏览器回归测试
│   └── static/app/       # 预构建前端产物，由 panghusec-server 托管
├── skills/  roles/  agents/  tools/   # 内置能力资产
├── mcp-servers/          # 内置 MCP 服务
├── plugins/              # Burp Suite 与浏览器扩展
├── docs/                 # 中英文文档
├── config.example.yaml   # 配置模板
├── docker-compose.yml    # 推荐部署方式
└── Dockerfile            # slim / kali 两种构建目标
```

Agent Runtime 的工具安全边界：内置文件工具（`read_file` / `write_file` / `list_files` / `grep`）限制在 `agent.workspace_root_dir` 内并阻止路径穿越与符号链接逃逸；`shell` 与 `http_fetch` 默认关闭，需显式启用。工具调用经 JSON Schema 校验、HITL 审批与幂等回执，输出隔离并可 spill 到文件。

## 配置

完整配置项以 [`config.example.yaml`](config.example.yaml) 为准；环境变量只认 `PANGHU_*` 前缀（旧名会被 fail-closed 护栏拒绝启动并提示改名，不会静默忽略）。常用项：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PANGHU_IMAGE` | `ghcr.io/yunper-wang/panghusec:slim` | compose 拉取的镜像 |
| `PANGHU_BIND_HOST` | `127.0.0.1` | 控制台发布绑定；对外暴露才设 `0.0.0.0` |
| `PANGHU_PORT` | `8080` | 宿主机端口 |
| `PANGHU_HTTP` / `PANGHU_HTTPS` | 跟随配置 | 协议覆盖；反向代理终止 TLS 时设 `PANGHU_HTTP=true` |
| `PANGHU_STORAGE_QUOTA_GB` | `10` | 存储软配额（GB），`0` 不限 |
| `PANGHU_ADMIN_PASSWORD` | 未设 | 设置后初始管理员使用该密码且不强制改密；未设则为 `Admin@123` 并强制改密 |
| `PANGHU_DOCKER_TARGET` | `slim` | 本地构建目标：`slim` 或 `kali`（全量工具，暂无预构建镜像） |

忘记管理员密码时，用 `--reset-admin-password` 重置为 `Admin@123` 并强制改密。模型渠道、知识库、备份、审计保留等均可在界面的设置页管理；配置段说明见[配置文档](docs/zh-CN/configuration.md)。

## 本地开发

环境要求：Rust 稳定工具链、Node.js 22+（重建前端）、Python 3.10+（本地安全工具依赖）、Git。

```bash
cp config.example.yaml config.yaml
bash run.sh --http        # 构建 release 二进制、准备 Python venv 并启动
```

或手动构建：

```bash
cargo build --release --manifest-path rust/Cargo.toml -p panghusec-server
./rust/target/release/panghusec-server --config config.yaml --http
```

注意入口默认值不同：`run.sh` 与 Docker（经 `config.example.yaml`）默认启用可复用自签证书的 HTTPS；裸二进制默认明文 HTTP，须传 `--https`、设 `PANGHU_HTTPS=true` 或在配置中启用 TLS。初始管理员同样是 `admin` / `Admin@123` 并强制改密（除非设置了 `PANGHU_ADMIN_PASSWORD`）。

前端开发：

```bash
cd web/frontend
npm ci
npm run dev        # 本地开发
npm run build      # 构建到 web/static/app
```

## 开发与测试

```bash
# Rust
cd rust
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --all-targets

# 前端
cd web/frontend
npm run build       # 产物须与源码一致提交
npm run audit:api   # 前端调用与 Rust 路由契约审计
npm run test:unit
npm run test:ui     # 400+ Playwright 浏览器回归（CI 分 4 片并行）
```

CI 在每次 push/PR 运行 Rust 质量、前端构建与浏览器回归、API 契约审计、容器配置与插件鉴权检查。`scripts/run-production-acceptance.sh` 封装本地验收流程，`--live` 可检查已部署实例。

> **仓库规矩**：任何变更都必须在同一个 PR 内同步更新 `README.md` 与 `README_CN.md`（中英文都要）。

## 文档

| 主题 | 链接 |
| --- | --- |
| 文档索引 | [中文](docs/zh-CN/README.md) · [English](docs/en-US/README.md) |
| 部署 | [中文](docs/zh-CN/deployment.md) · [English](docs/en-US/deployment.md) |
| 配置 | [中文](docs/zh-CN/configuration.md) · [English](docs/en-US/configuration.md) |
| Agent 运行时 / 多代理协调 | [中文](docs/zh-CN/agent-runtime.md) · [English](docs/en-US/agent-runtime.md) / [中文](docs/zh-CN/multi-agent-runtime.md) · [English](docs/en-US/multi-agent-runtime.md) |
| 安全模型 / 加固 | [中文](docs/zh-CN/security-model.md) · [English](docs/en-US/security-model.md) / [中文](docs/zh-CN/security-hardening.md) · [English](docs/en-US/security-hardening.md) |
| API 参考 | [中文](docs/zh-CN/api-reference.md) · [English](docs/en-US/api-reference.md) |
| 测试 | [中文](docs/zh-CN/testing.md) · [English](docs/en-US/testing.md) |
| 变更记录 | [CHANGELOG.md](CHANGELOG.md) |

浏览器与代理插件：[Burp Suite 扩展](plugins/burp-suite/panghusec-burp-extension) · [Chrome / Edge 扩展](plugins/browser-extension/panghusec-browser-extension)。

## 运行边界与排障

- **模型请求失败**：先在 **设置 → 模型通道与连接测试** 检查 Base URL、API Key、模型名与网络；`provider transport error` 多为网关不可达、代理或超时。
- **知识库未启用/无检索密钥时**会快速失败并给出配置指引，不会长时间挂起。
- **C2 原生 payload 构建**需要运行环境具备 `rustc` / `cargo` 与目标工具链；`slim` / `kali` 镜像默认不内置 Rust 工具链。
- **系统更新**要求服务从 Git worktree 运行并具备 Rust 工具链；容器编排与 systemd/supervisor 由部署环境负责。备份导出可在线完成，恢复为离线流程。
- **插件**的 Release/Git 制品须由插件仓库提供可验证入口；容器驱动要求本机 Docker 与 Compose。个别插件（如 ARTEX）的完整任务执行还依赖其自身沙箱组件，安装成功不等于其全部功能可用。
- 自动化测试不替代真实部署环境的 live 验收；模型兼容性、Token 成本与真实目标效果取决于实际配置。

## 许可证

本项目基于 [Apache License 2.0](LICENSE) 发布，归属声明见 [NOTICE](NOTICE)。安全问题请按 [SECURITY.md](SECURITY.md) 报告。

> **仅限授权使用。** PanghuSec 仅供教育、研究与授权安全测试使用。只能对你拥有或已获得明确书面授权的系统、在约定范围与适用法律内使用；使用者自行承担行为责任。
