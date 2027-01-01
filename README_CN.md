<div align="center">
  <img src="images/logo.png" alt="PanghuSec" width="144">
  <h1>PanghuSec</h1>
  <p><strong>胖虎安全 · Rust 高性能安全 Agent 平台。</strong></p>
  <p><strong>中文</strong> · <a href="README.md">English</a></p>
</div>

PanghuSec（胖虎安全）是一个自托管的 Rust 高性能安全 Agent 平台：Rust 原生后端 `panghusec-server`、Rust Agent Runtime 与 React 19 单页前端，整合交互式安全对话、目标驱动的深度测评、批量任务队列、项目资产、漏洞记录、证据采集、工具治理与运维能力，强调可核查的执行证据，数据由 SQLite 支撑。

**为什么选 PanghuSec**

- **轻量**：Rust 服务空闲内存约 33MB，生产环境无需 JVM/Node 运行时。
- **技能系统**：技能包（Skills）、角色、YAML 工具配方与子代理，均可在 Web 界面扩展。
- **Docker 一键部署**：`docker compose up -d` 拉取已发布的 `slim` 镜像（amd64/arm64，`ghcr.io/yunper-wang/panghusec:slim`）；`kali` 全量工具版在预构建镜像发布前需本地构建（`PANGHU_DOCKER_TARGET=kali docker compose up -d --build`）。
- **CI 测试**：Rust workspace 测试、前端单测、API 契约审计（`audit:api`）与插件鉴权检查均在本仓库 GitHub Actions 工作流中运行。

PanghuSec（胖虎安全）是由胖虎安全团队独立维护的 Rust 安全作业平台。配置使用 `PANGHU_*` 环境变量；加密备份使用 `.panghu-backup` 格式。

## 界面预览

| 系统仪表盘 | 系统仪表盘（深色） |
| :---: | :---: |
| ![系统仪表盘](images/dashboard.png) | ![系统仪表盘（深色）](images/dark.png) |
## 核心特性

- **Rust 智能体运行时**：支持 OpenAI 兼容、DeepSeek、Anthropic 与 echo Provider，具备流式输出、工具调用循环、上下文压缩、取消与 Steering、HITL 审批、JSON Schema 校验、YAML 工具配方、子代理、工作流、Mission 验收和 Run 持久化/恢复。
- **多代理协调**：`deep`、`plan_execute`、`supervisor` 模式挂载真实的 `subagent`、`write_todos` / `Task*`、`transfer`、`exit` 工具。Plan Board、transfer 状态和唯一终态 exit 按对话持久化，并由运行时门禁约束。
- **安全工作台**：项目、资产、漏洞、证据、攻击链、ASM 任务、C2 监听器/会话/任务、WebShell、知识库、技能、角色、智能体、MCP 联邦、Plugin Hub 和对话机器人。
- **治理与运维**：RBAC 与逐权限 scope、审计日志、Token 监控、范围纪律、工具调用守卫、加密备份/恢复、带回滚的系统更新、存储清理和 Prometheus 指标。
- **React 19 前端**：Vite 构建的单页应用，使用仓库内轻量组件层与 Cytoscape 图谱；页面按领域收敛为工作台，支持深链接、权限感知标签页以及共享抽屉/表格。

## 功能模块

| 模块 | 能力 |
| --- | --- |
| 对话与 Agent Runtime | 单代理、Deep、Plan-Execute、Supervisor 模式；流式 SSE/NDJSON；取消、Steering、审批、工具调用与结果展示；会话持久化与恢复 |
| 深度测评 | 目标、验收条件、探索图谱、意图队列、人工问答、暂停/恢复/重开/归档、步骤依赖、死锁诊断与回执核对 |
| 批量任务 | 任务队列、子任务、并发控制、暂停/恢复/重跑、Cron 调度与执行记录 |
| 项目与资产 | 项目、项目事实板、证据关联、资产库、资产批量导入/更新/删除与范围纪律 |
| 漏洞与证据 | 漏洞 CRUD、筛选与统计、验证等级、复测、证据请求/导入/导出、漏洞与会话/项目关联 |
| 攻击链 | 基于真实工具执行、证据和漏洞构建节点与关系，支持缓存、重放与按权限过滤 |
| ASM | 资源管理、任务创建/同步/停止、continuation、结果同步、截图与资产/漏洞导入 |
| C2 | HTTP/HTTPS/WebSocket/TCP 监听器、会话、任务、事件、Profile、文件传输、原生 Rust payload 构建与运行时 watchdog |
| WebShell | 连接 CRUD、连接测试、命令执行历史、文件读写、多编码输出解码 |
| MCP | 外部 MCP 配置、HTTP/SSE/stdio 工具发现、启停、工具目录 SHA-256 信任基线与漂移检测 |
| 知识库 | Markdown 文件与 SQLite 双写、分类分页、关键词/本地向量检索、目录扫描、索引重建与检索日志 |
| 技能与角色 | 角色 YAML、Markdown Agent front matter、Skills 包创建/更新/删除、文件树与文件读写 |
| 工作流 | 工作流定义 CRUD、DAG/节点校验、Dry Run、规则草稿、运行详情、节点重放与审批恢复 |
| HITL 与工具守卫 | 会话级审批策略、全局默认策略、免审批白名单、审批日志、正则拦截、参数/URL 编码检查与版本控制 |
| Plugin Hub | 插件目录、Manifest 校验、安装/升级/启停/卸载、运行时租约、数据快照回滚、健康检查、Embed 代理与 LLM 网关 |
| 机器人 | 一次性绑定码、微信 iLink、企业微信、Telegram、Slack Socket Mode、Discord Gateway、钉钉 Stream、飞书 Long Connection、QQ 官方机器人 Gateway |
| 通知中心 | 聚合 HITL、漏洞、失败工具执行与 C2 在线事件，按权限与资源范围过滤并持久化已读状态 |
| 备份与更新 | `PANGHUB1` 加密备份、清单与逐文件 SHA-256 校验；Git 更新、Rust release 构建、原子替换与回滚 |
| RBAC 与审计 | 用户、角色、资源授权、逐权限 scope、登录失败限流、会话撤销、审计日志、Token 用量与 Prometheus 指标 |

## 架构

| 组件 | 职责 |
| --- | --- |
| `rust/crates/panghusec-server` | HTTP/SSE/NDJSON API、SQLite schema 与迁移、RBAC、运行时执行、调度 worker、Plugin Hub、C2/ASM/WebShell、更新、备份和静态前端托管 |
| `rust/crates/agent-runtime` | Run 状态机、工具循环、压缩、Steering、证据账本、Mission、子代理、协调状态机和 Workflow |
| `rust/crates/agent-provider` | OpenAI 兼容、DeepSeek、Anthropic 与 echo Provider，支持流式事件、重试和故障切换 |
| `rust/crates/agent-tools`、`agent-builtin-tools`、`agent-tool-recipes` | 工具注册表、工作区边界内置工具、YAML 安全工具配方、HITL 与执行回执 |
| `rust/crates/agent-host` | 可选的 stdio JSONL 与 HTTP 嵌入宿主 |
| `web/frontend` | React 19 + Vite 源码，构建产物写入 `web/static/app` |
| `data/`、`config.yaml` | SQLite 数据库与 YAML 配置 |

### 目录结构

```text
PanghuSec/
├── rust/
│   └── crates/
│       ├── panghusec-server/          # 产品后端服务
│       ├── agent-runtime/        # Agent 状态机与协调
│       ├── agent-provider/       # 模型 Provider
│       ├── agent-tools/          # 工具注册表与审批
│       ├── agent-builtin-tools/  # 工作区内置工具
│       ├── agent-tool-recipes/   # YAML 工具配方
│       ├── agent-session/        # 会话存储
│       ├── agent-host/           # 嵌入宿主
│       └── agent-core/           # 公共类型
├── web/
│   ├── frontend/                 # React 19 + Vite 前端源码
│   └── static/app/               # 预构建静态资源
├── agents/                       # 智能体提示词
├── roles/                        # 角色配置
├── skills/                       # 技能包
├── tools/                        # 工具配方
├── docs/                         # 中英文文档
├── scripts/                      # 构建与验收脚本
├── plugins/                      # 浏览器与 Burp 扩展
├── config.example.yaml           # 配置模板
├── run.sh                        # 启动脚本
├── upgrade.sh                    # 升级脚本
├── Dockerfile
└── docker-compose.yml
```

## 快速上手

### 环境要求

| 依赖 | 要求 | 用途 |
| --- | --- | --- |
| Rust | 稳定工具链 | 编译并运行 `panghusec-server` 与 Agent Runtime |
| Node.js + npm | Node.js 22+ | 重新构建前端（仓库已包含预构建产物） |
| Python | 3.10+，支持 `venv` | 本地安全工具依赖 |
| Git | 已加入 `PATH` | 拉取源码与 Web 端系统更新 |

运行前还需准备支持工具调用（Tool Calling）的模型渠道，以及任务所需的本地安全工具或外部 MCP 服务。仓库提供工具配方，但不自带第三方安全二进制。

### 本地启动

```bash
cp config.example.yaml config.yaml
bash run.sh --http
```

`run.sh` 会构建 Rust release 二进制、准备 Python 虚拟环境并启动服务。使用 `--http` 启用明文 HTTP；不带该参数时，如果未配置证书，服务会使用可复用的本地自签证书启用 HTTPS。默认端口为 `8080`，实际访问地址与首次生成的 `admin` 密码会输出到终端。

手动构建：

```bash
cargo build --release --manifest-path rust/Cargo.toml -p panghusec-server
./rust/target/release/panghusec-server --config config.yaml --http
```

注意各入口默认值不同：`run.sh` 与 Docker（经 `config.example.yaml`）默认启用可复用自签证书的 HTTPS；裸二进制默认是明文 HTTP，须显式传 `--https`、设 `PANGHU_HTTPS=true`，或在配置中启用 `tls_enabled`/`tls_auto_self_sign`（或证书对）才走 HTTPS。监听/发布在非回环地址时启动会打印警告（HTTPS 也一样）；明文 HTTP 时管理员口令与会话 token 还会明文过线。

重新构建前端：

```bash
cd web/frontend
npm ci
npm run build
```

构建产物写入 `web/static/app`，由 `panghusec-server` 直接托管。

### Docker Compose

```bash
docker compose pull && docker compose up -d   # 拉已发布 slim 镜像，不本地构建
```

然后打开 **https://127.0.0.1:8080/**，以 `admin` / 初始密码 `Admin@123` 登录。
首次登录会强制修改密码后才能使用平台（若初始账号已通过
`PANGHU_ADMIN_PASSWORD` 设置则除外）。`--reset-admin-password` 同样重置为
`Admin@123` 并强制修改。
默认是自签名证书，浏览器会先报隐私警告：点**高级 → 继续前往 127.0.0.1** 一次，
否则登录请求会被证书拦截。若 `docker compose` 不识别（没装 Compose 插件，
Colima 常见），装一下（macOS：`brew install docker-compose`）并用
`docker-compose` 代替 `docker compose`。能力市场容器插件开箱可用：compose 默认挂载 Docker socket，镜像内置
Docker CLI + Compose 插件，一键安装即可。注意 socket 访问等同宿主
root 权限，只装可信插件；如需关闭，删掉 `docker-compose.yml` 里
socket 那一行后重建（`docker compose up -d`）。

compose 默认使用已发布的 `slim` 镜像（`ghcr.io/yunper-wang/panghusec:slim`）；`docker compose up -d --build` 改为本地构建，`PANGHU_DOCKER_TARGET=kali` 选择全量工具本地构建（kali 预构建镜像尚未发布）。若使用其它预构建镜像，请在 `.env` 中设置 `PANGHU_IMAGE` 后执行 `docker compose pull && docker compose up -d`。存储默认自动绑定 Docker 命名卷（无需手动挂载），软配额默认 10GB，可用 `PANGHU_STORAGE_QUOTA_GB` 调整（`0` 为不限）；由反向代理终止 TLS 时设置 `PANGHU_HTTP=true`。

控制台端口**默认只发布在 127.0.0.1**，把 compose 文件照抄到云主机也不会把控制台暴露到局域网或公网。确需对外时在 `.env` 显式设置 `PANGHU_BIND_HOST=0.0.0.0`——先改初始管理员密码，并放在 TLS 反向代理后加防火墙/白名单（默认挂载的 Docker socket 等同宿主 root）。非回环绑定启动时会打印警告，HTTPS 也一样。

## 配置说明

完整配置项以 [`config.example.yaml`](config.example.yaml) 为准。常用配置段：

| 配置段 | 说明 |
| --- | --- |
| `server` | 监听地址、端口、TLS 证书、HTTP→HTTPS 重定向、静态目录 |
| `database` | SQLite 数据库路径 |
| `auth` | 会话有效期、初始管理员与登录策略 |
| `ai.channels` / `ai.default_channel` | 模型渠道、Provider、Base URL、API Key 与默认模型 |
| `openai` | 旧版 OpenAI 兼容配置兼容入口 |
| `agent` | 最大迭代次数、任务超时、工作区根目录、shell/网络工具开关 |
| `security` | 工具目录、命令策略、沙箱与执行限制 |
| `mcp` | 内置 MCP 服务与外部 MCP 配置 |
| `knowledge` | 知识库启用状态、存储路径与检索参数 |
| `update` | 系统更新仓库与构建配置 |

浏览器不会传入模型密钥；API Key 与令牌只保存在服务端配置或环境变量中。模型渠道可在界面的 **系统设置 → 模型通道与连接测试** 中配置。

## Agent Runtime 说明

Runtime 直接持有内置工具与 YAML 工具配方。默认内置工具为 `read_file`、`write_file`、`list_files`、`grep`，全部限制在 `agent.workspace_root_dir` 内，并阻止路径穿越与符号链接逃逸；`shell` 与 `http_fetch` 默认关闭，需显式启用。

- **Provider**：OpenAI 兼容、DeepSeek、Anthropic 与 echo；支持文本、推理、工具调用增量和 usage 事件，以及超时、重试和 `fallback_models` 故障切换。
- **工具安全**：参数增量拼接与 JSON 校验、并发执行、取消、幂等执行回执、输出隔离与 spill 文件、JSON Schema 输入/输出校验。
- **上下文与恢复**：滑动窗口/模型摘要压缩、孤立 Tool 消息清理、步数预算收尾、`native-session.json` 原子持久化与中断恢复。
- **HITL 与证据**：审批策略、审批超时、`hitl_interrupts` 持久化、工具证据账本、独立 Reviewer Mission 与 checkpoint。
- **多代理协调**：
  - `subagent`：隔离子 Run，继承父 Run 当前模型与白名单工具，限制递归深度。
  - `write_todos` / `TaskCreate` / `TaskGet` / `TaskUpdate` / `TaskList`：操作按对话持久化的 Plan Board，强制最多一个 `in_progress`、依赖存在且无环、Run 隔离。
  - `transfer`：仅 `supervisor` 根 Run 可用，真实调用子代理并持久化 `running → completed/failed` 状态。
  - `exit`：`plan_execute` / `supervisor` 的唯一完成出口；未完成计划、运行中的 transfer、过期 `planRevision` 或重复退出都会被拒绝。
  - 角色 YAML 的 `tools` 白名单必须显式允许模式所需的控制工具；子代理不继承控制工具。
- **Workflow**：顺序步骤与 `depends_on` DAG、缺失依赖/循环检测、拓扑波次并行、模板变量与审批恢复。

## 前端开发

前端位于 `web/frontend`，使用 React 19、Vite 和 Cytoscape：

```bash
cd web/frontend
npm ci
npm run dev       # 本地开发
npm run build     # 构建到 web/static/app
npm run audit:api # 校验前端调用与 Rust 路由契约
npm run test:unit
npm run test:ui
```

`npm run audit:api` 以 Rust `Router::route` 为唯一来源，检查前端 API 调用是否与后端契约匹配。

前端 21 页共用一套统一布局系统：内容边距 44px、间距只用 24/16 两档、卡片圆角 18px/内边距 28px、列表行高 64px、控件高 42px、页面头一层不叠卡；对话页为无框画布，消息列与输入框同宽 1000px。错位/重叠由 `tests/overlap-audit.spec.mjs` 回归排查（21 页 × 1440/1024/390）。

> **变更规矩**：本仓库只要有变更，就必须在同一个 PR 内同步更新 README（`README.md` 与 `README_CN.md` 中英文都要）。

## 文档

| 主题 | 链接 |
| --- | --- |
| 文档索引 | [中文](docs/zh-CN/README.md) · [English](docs/en-US/README.md) |
| Rust 运行时与后端细节 | [`rust/README.md`](rust/README.md) |
| Agent 运行时 | [中文](docs/zh-CN/agent-runtime.md) · [English](docs/en-US/agent-runtime.md) |
| 多代理协调 | [中文](docs/zh-CN/multi-agent-runtime.md) · [English](docs/en-US/multi-agent-runtime.md) |
| 部署 | [中文](docs/zh-CN/deployment.md) · [English](docs/en-US/deployment.md) |
| 配置 | [中文](docs/zh-CN/configuration.md) · [English](docs/en-US/configuration.md) |
| API 参考 | [中文](docs/zh-CN/api-reference.md) · [English](docs/en-US/api-reference.md) |
| 安全模型 | [中文](docs/zh-CN/security-model.md) · [English](docs/en-US/security-model.md) |
| 测试 | [中文](docs/zh-CN/testing.md) · [English](docs/en-US/testing.md) |

## 测试与质量门禁

```bash
cd rust
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --all-targets
```

```bash
cd web/frontend
npm run build
npm run audit:api
npm run test:unit
npm run test:ui
```

两项默认 `ignored` 的 C2 测试会真实编译并运行原生 beacon：

```bash
cd rust
cargo test -p panghusec-server --lib c2::tests::native_beacon_template_compiles_for_the_host --locked -- --ignored --nocapture
cargo test -p panghusec-server --test server_api native_rust_beacon_runs_real_encrypted_http_task --locked -- --ignored --nocapture
```

`scripts/run-production-acceptance.sh` 封装本地验收流程，并支持通过 `--live` 检查已部署实例。

## 运维与排障

- **HTTPS 自签证书**：浏览器提示证书不受信任属于自签证书正常现象；生产环境建议配置可信证书或由反向代理终止 TLS。
- **模型请求失败**：`provider transport error`、`error decoding response body` 通常与模型网关不可达、代理配置、响应格式或超时有关。先在 **系统设置 → 模型通道与连接测试** 检查 Base URL、API Key、模型名和网络连通性。
- **系统更新**：应用内更新会拉取 `update.repo` 配置的 Git 仓库、构建 Rust release 二进制、原子替换当前二进制，并保留上一版本用于回滚；它不负责 systemd、supervisor 或容器编排。
- **备份恢复**：`PANGHUB1` 导出与清单检查可在线完成；恢复为离线流程，先停止服务、保留 `data/` 与主密钥，再按归档清单恢复。
- **存储清理**：可在界面预览后确认清理，删除范围与权限由后端校验。

## 运行边界

- Plugin 的 Release/Git 制品必须由插件仓库提供可验证入口；容器驱动要求本机 Docker 与 Docker Compose。
- C2 原生 Rust payload 构建要求运行环境具备 `rustc`、`cargo` 与目标工具链；`slim` / `kali` 镜像默认不内置 Rust 工具链。
- 系统更新要求服务从 Git worktree 运行并具备 Rust 工具链；容器编排与 systemd/supervisor 仍由部署环境负责。
- 自动化测试不替代真实部署环境的 live 验收；模型兼容性、Token 成本与真实目标效果取决于实际配置。
- 请仅在拥有或获得明确授权的系统上使用本软件，并遵守约定范围与适用法律。

## 浏览器与代理插件

- Burp Suite 扩展：[`plugins/burp-suite/panghusec-burp-extension`](plugins/burp-suite/panghusec-burp-extension)
- Chrome / Edge 扩展：[`plugins/browser-extension/panghusec-browser-extension`](plugins/browser-extension/panghusec-browser-extension)

## 最近变更

- **2026-12-29 · 布局彻底重构 v2（宽松呼吸感）+ 错位全量排查**：21 页统一到上述布局令牌；对话页去三层套娃（活跃任务并入标题 pill、无框消息画布、消息/输入框同宽 1000px、会话栏 272px 可折叠）；21 页 × 3 视口重叠/裁剪自动排查，修复页签与结果计数挤压（如安全防护「待审批 共 0 条」）、长文件名截断、移动端对话堆叠、工具栏裁切、行操作菜单被下一行 sticky 操作列盖住拦截点击等问题。功能、API、路由不变。

- **2026-12-30 · 遮挡深扫**：更严格的排查（21 页 × 1440/1280/1024/768/390，含绝对定位元素与文本裁剪断言，补上上一轮排查的盲区）发现并修复：移动端顶栏把用户头像挤出视口、表格排序按钮裁掉文字、长 URL/文件名溢出压到相邻列、对话会话行「更多」按钮浮盖行内容、移动端输入坞 sticky 遮住空状态/示例、卡片头标题与右侧动作挤压、KPI 副文案被环图挤成窄列。后续 CI 修复：移动端卡片头工具条整行换行不再溢出（知识/设置 @390），总览 KPI 副文案可换行不再顶出视口（@1024）。排查以 `tests/overlap-sweep.spec.mjs` 形式随仓库交付。功能、API、路由不变。

- **2026-12-30 · 交互组件全量摸排**：21 页 × 1440/390 枚举全部按钮/链接/输入/下拉/开关/页签/菜单（静态、hover 位移、focus 焦点环、菜单/页签/新建抽屉展开态）逐个排查，修复：sticky 首列表头层级被覆盖、横滚后被后列盖住变空白（C2 @390）、移动端 sticky 首列+操作列占满视口压扁中间列（首列限宽 140px、操作列收紧）、表头排序按钮溢出压相邻列（标签省略号截断）、文件管理长文件名按钮压到操作列、总览 KPI 跳转按钮点击区过小（28px）、对话输入坞焦点环不明显、工作流统计卡内联 outline 压掉键盘焦点环。排查以 `tests/component-sweep.spec.mjs` 形式随仓库交付。功能、API、路由不变。

- **2026-12-30 · 双端按钮/控件样式统一**：移动端与桌面端各自统一、按钮样式再统一——全部按钮/输入/下拉/页签/chip/菜单项走同一套控件令牌（桌面主控件 42px、小控件 34px、圆角 12/10、内边距 18/14、图标钮 42px；移动端令牌整体升档 44/38、图标钮 44px，命中区 ≥44px），hover/active/disabled/focus 状态全站一致；清除 8 个页面内联的胶囊小工具栏分叉样式。功能、API、路由不变。

- **2026-12-30 · 裁剪溢出再修 + 对话框 `/` 调用技能**：修复对话会话筛选下拉裁剪「全部项目/不归属项目」（改堆叠布局）、对话控制条把摘要/「高级」按钮挤成竖排文字（控制条可换行、子项不收缩）、卡内工具栏贴卡片左右边缘导致边缘控件像被切掉（统一内缩 30px，移动 16px）。对话框输入 `/` 可从技能库选择技能（↑↓/Enter/Esc 键盘操作，已选技能以可移除 chip 显示）；发送携带 `skills: [name]`，后端校验技能存在后把完整 SKILL.md 指令注入系统提示词，未知/禁用技能明确报错、不静默失效。回归：`tests/clip-overflow.spec.mjs`。

- **2026-12-30 · 低级 BUG 全量摸排 + Docker socket 默认挂载**：修复对话筛选「未归属项目」传 `project_unassigned=1` 导致整页「请求参数格式不正确」（前端改传 `true`，后端布尔/整数查询参数宽容解析 `1/0/yes/no` 与非数字筛选值，单个筛选框不再打挂整页；资产端口/漏洞数筛选非数字不发送）。compose 默认挂载 Docker socket、镜像内置 Docker CLI + Compose 插件，能力市场容器插件一键安装开箱可用；插件探针错误码与中文一步到位提示修复。回归：`tests/param-sweep.spec.mjs` + Rust 单测。设置模型通道等 5 张表单卡补内边距（左边缘文字裁剪），卡内文本/图表/页签行统一内缩；全量深扫分母 57 路由（21 页+设置 12 分区+子页签）+21 页抽屉打开态（13 个打开）逐个截图排查。回归：`tests/deep-sweep.spec.mjs`。CI Rust clippy 文档注释位置修复（分页说明移至 `normalize_limit` 上方）。
- **2026-12-31 · 总览 KPI 卡片裁剪 + 卡片裁剪全量复核**：总览 KPI 环图与说明横排约 148px、宽于卡片内容区，未修复漏洞/受管资产/MTTR 的环图与文字被卡片右边缘切掉。现改为环图在上、说明在下居中，微图区按内容自适应、大数字区可收缩，任何宽度都不越卡边；活跃事件点阵同步收紧。上一轮深扫只查 `.card` 且把已越出卡边的元素排除在外（`.ph-kpi` 不是 `.card`），所以漏检——新增 `tests/card-clip-sweep.spec.mjs` 对全部卡片类容器（`.card/.ph-kpi/.ph-panel/.hitl-card/.pgb-flex-card/.settings-nav-card`）做 57 路由 × 1440/1024/390 越卡边/文本裁剪审计，另加 KPI 专项 1440/1280/1024/390 检查；复核同时查出并修复项目页「最近事实」行移动端溢出卡片（固定 260px+110px flex 改为可收缩）。功能、API、路由不变。

- **2026-12-31 · 默认回环发布**：compose 与 `.env.example` 默认把控制台发布在 `127.0.0.1` 而非 `0.0.0.0`，照抄部署不会默认暴露到局域网/公网；局域网/公网访问须显式设置 `PANGHU_BIND_HOST=0.0.0.0`（TLS 反向代理 + 防火墙/白名单 + 先改初始密码）。注释里的 MCP 端口即使控制台绑定放宽也保持回环。启动警告覆盖所有非回环暴露（HTTPS 包含在内，此前只警告明文 HTTP）；Compose 下宿主发布绑定经 `PANGHU_BIND_HOST` 传入，回环发布不会因容器内 `0.0.0.0` 监听误报。回归：Rust 单测 `exposure_warning_covers_https_and_published_bind`。另修复 ARTEX 插件在 arm64 Mac 安装报 `plugin_artifact_unavailable`：内置清单升 ARTEX 0.7.2（amd64+arm64 双架构镜像）、PostgreSQL 镜像摘要锁定；镜像摘要解析校验索引含 linux/<宿主架构> 清单，注册表 HTTP API 不可达（TLS/代理）时回退宿主 Docker CLI（`docker manifest inspect`）解析，不再把注册表故障误报成架构不适配；错误文案同步修正。回归：Rust 单测 `index_and_docker_manifest_arch_selection`。

- **2026-12-31 · 导航乙版拆筐（能力瘦身）**：「能力」只保留 6 核心（能力平台/MCP/知识/技能/智能体/角色管理，徽标 10→6）；原「更多作业」4 页按同类归位——项目管理、文件管理归入「任务」二级栏（任务管理/项目管理/文件管理，共 3 项），WebShell 管理、C2 归入「测评」二级栏（深度测评/WebShell 管理/C2，共 3 项）。左轨仍 9 项，二级栏沿用在流展开+计数样式，移动抽屉与命令面板不变。功能、API、路由不变。回归：`tests/v24-rail.spec.mjs` + `tests/overlay-fix.spec.mjs`。

- **2026-12-31 · 前端 CI 超时修复**：400+ 浏览器回归测试此前在 15 分钟的 Frontend build 任务里单 worker 串行运行并超时。现 workflow 把构建/bundle/单测与浏览器套件拆开，浏览器套件分 4 个并行 job 分片、每片 2 个 worker，缓存 npm 与 Playwright 浏览器，同 ref 新推送自动取消旧运行，每片预算 20 分钟。每次 push/PR 仍全量跑全部测试；功能、API、路由不变。
- **2027-01-01 · 分页模式大表虚拟滚动**：DataTable 此前只要有分页就禁用虚拟滚动，漏洞接口一次回 1000 行时全量渲染进 DOM（首屏约 5.2s）。现按实际行数判定——超过 200 行且超出页大小即窗口化渲染（DOM 约 10 行，回归测试 1000 行首屏约 1.6s），正常分页（行数 ≤ 页大小 ≤ 100）行为不变。行高校准改为每个密度/列集只测一次并锁定实测行高；此前每次渲染都量窗口首行，行高随内容变化时振荡并在滚动时崩溃（React maximum update depth）。回归：`tests/polish.spec.mjs` 1000 行用例新增 DOM 窗口上限断言。功能、API、路由不变。

## 许可证

本项目基于 [Apache License 2.0](LICENSE) 发布，归属声明见 [NOTICE](NOTICE)。安全问题请按 [SECURITY.md](SECURITY.md) 报告。

> **仅限授权使用。** PanghuSec 仅供教育、研究与授权安全测试使用。只能对你拥有或已获得明确书面授权的系统、在约定范围与适用法律内使用；使用者自行承担行为责任。
