# PanghuSec Burp Suite 插件

English: [`README.md`](README.md)

把 Burp Suite 里抓到的 HTTP 流量直接发给 PanghuSec 后端做流式 Agent
测试，或把关键请求/响应存入 PanghuSec 证据账本，全程不用离开 Burp。

## 功能概述

- Burp 顶部的 **PanghuSec** 标签页：填写 **Host / Port / HTTPS /
  Username / Password** 后点击 **Validate**。插件调用
  `POST /api/auth/login` 登录换取 token，再用
  `GET /api/auth/validate` 校验；token 只保存在本次 Burp 会话内存中，
  改动任意连接信息或账号密码都会作废旧 token，需要重新 Validate。
- 右键任意 HTTP 报文 → **Send to PanghuSec (stream test)**，弹出框中
  按次选择：
  - **项目**（`GET /api/projects`，新建对话时以 `projectId` 绑定）；
  - **角色**（`GET /api/roles`）；
  - **对话模式**——单代理走 `POST /api/agent/stream`，Deep /
    Plan-Execute / Supervisor 走 `POST /api/multi-agent/stream` 并带
    对应的 `orchestration` 取值；
  - **测试指令**，会拼在捕获到的请求（及截断的响应摘要）之前发送。
    选择会在本次会话内记住，连续测同类流量不用反复选。
- 输出以 SSE 流式回显到左侧**测试历史**（可按标题搜索）。每条记录包含
  可折叠的 **Progress** 日志、**Final Response**（流式期间原文，
  完整回复到达后可渲染 Markdown），以及该次的 **Request / Response**
  原文回看；**Copy** 复制当前窗格，**Clear Output** / **Clear All**
  清理记录。
- **Stop** 可直接断开正在跑的流；服务端已创建会话后，则调用
  `POST /api/agent-loop/cancel` 请求后端取消任务。
- 右键 → **Save to PanghuSec Evidence Ledger**：通过
  `POST /api/evidence/import`（`source: burp_suite`）把请求/响应对
  存入证据账本，可选绑定项目并填写备注，完成后回显证据 ID。

运行中 Agent 若请求人工审批（`hitl_interrupt`），插件会在 Progress
里提示，请到 PanghuSec 网页端批准或拒绝。

## 编译

环境要求：JDK 11+。插件没有运行时依赖——JSON 处理为自带实现，
Burp Extender API 由 Burp 在加载时提供。

普通用户不需要编译：直接拿到编译好的 jar，在 Burp 里加载即可。

### 方式 A：Maven（推荐，开发者/CI）

需要 `PATH` 上有 Maven 3.9+；它会从 Maven Central 下载编译期用的
Burp API，不需要本机装 Burp。

```bash
cd plugins/burp-suite/panghusec-burp-extension
./build-mvn.sh
```

产物：`dist/panghusec-burp-extension.jar`

### 方式 B：离线纯 JDK

把 Burp 安装目录里的 `burp-extender-api.jar` 复制到插件目录的
`lib/` 下，然后：

```bash
cd plugins/burp-suite/panghusec-burp-extension
mkdir -p lib
cp /path/to/burp-extender-api.jar lib/
./build.sh
```

产物：`dist/panghusec-burp-extension.jar`

### 方式 C：Gradle

```bash
cd plugins/burp-suite/panghusec-burp-extension
gradle jar
```

产物：`build/libs/panghusec-burp-extension.jar`

## 在 Burp Suite 中加载

**Extensions → Installed → Add**，扩展类型选 **Java**，选择上面的
jar。顶部会出现 **PanghuSec** 标签页。

## 使用说明

1. 打开 PanghuSec 标签页，填写 Host（如 `127.0.0.1`）、Port
   （如 `8080`）。**HTTPS 默认勾选**：PanghuSec 本地部署通常是自签
   证书，插件会对**自己发起的连接**自动信任证书、无需导入（不影响
   Burp 本身和其它插件的 TLS 行为）。这也意味着该通道不防中间人，
   只应连接自己可控的 PanghuSec 实例（本机或可信内网）；纯 HTTP
   部署时才取消勾选 HTTPS。
2. Username 填网页登录用户名（默认 `admin`，自建账号填自己的），
   Password 填该账号的网页登录密码，不要拼接用户名；密码不落盘。
3. 点击 **Validate**，成功显示 `OK (token saved)`；失败会显示具体
   原因（密码错误、服务不可达、401/403 等）。验证整段约 10 秒封顶，
   可点 Cancel/Stop 立即中断。
4. 在 Proxy / HTTP history / Repeater 等列表中选中一条 HTTP 包，
   右键发送或存证据（见上）。
5. 多代理模式需要服务端开启 multi-agent 功能，否则流里会回显后端
   的错误信息。

## 常见问题

- **Validate 失败 / 401**：确认用户名密码与网页登录一致；确认
  IP/端口可达（浏览器能打开 `https://IP:PORT/`）；服务端启用 TLS
  时保持 HTTPS 勾选（自签无需导入），纯 HTTP 时取消勾选。
- **提示用户名不能为空、界面只有 Password**：加载的是旧版 jar，
  重新构建并加载包含 Username 字段的版本；改源码不会更新已加载的
  旧 jar。
- **右键发送后无流式输出**：先确认已 Validate 拿到 token；再确认
  Burp 能访问 PanghuSec（网络/代理/防火墙）；流式端点为 SSE，
  中间件缓冲会影响实时性。

## 测试

在仓库根目录运行（需要 Node.js 与 JDK 11+）：

```bash
bash scripts/test-plugin-auth.sh
```

它会跑浏览器插件的认证测试，以及本插件的 `burp.AuthRegressionTest`
（本地 HTTP 夹具：登录/校验流程、用户名规则、凭据转义、切换账号
作废 token、JSON/Markdown 工具）。脚本会下载编译期 Burp API jar，
离线时可设置 `BURP_API_JAR` 指向已有 jar。

## 源码结构

所有类都在 `burp` 包下（Burp 旧版加载器要求入口类为
`burp.BurpExtender`），其余类名统一走 PanghuSec 口径：

| 文件 | 职责 |
| --- | --- |
| `BurpExtender.java` | 入口：标签页与右键菜单、SSE 事件分发 |
| `PanghuSecPanel.java` | PanghuSec 标签页界面与运行历史 |
| `PanghuSecApiClient.java` | 后端 API 调用（登录、项目/角色、SSE 流、取消、证据） |
| `SendRequestDialog.java` | 发送选项对话框（项目/角色/模式/指令） |
| `CapturedMessageText.java` | 捕获报文 → 指令文本 / 证据字段 |
| `JsonLite.java` | 无依赖 JSON 读写 |
| `MarkdownHtml.java` | Markdown 子集 → HTML（最终回复渲染） |
| `PanghuSecTls.java` | 到 PanghuSec 的连接（自签友好、按连接生效） |
