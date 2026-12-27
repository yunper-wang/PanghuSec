# PanghuSec v1.0.0 发布说明（草稿，未发布）

> 状态：**草稿**。未打 tag、未创建 GitHub Release、未推送镜像。
> 正式发布须经项目所有者批准后按本文末尾顺序手动执行；
> 推 main / 推 tag 均不会自动发布（M0 门禁）。
> 目标提交：main `5375397` 及其后经批准合入的收尾提交（发布时锁定并记录 SHA）。
> 本文件与 `CHANGELOG.md` 顶部 v1.0.0 章节同源：Release 页正文由
> `release.yml` 从 CHANGELOG 抽取，本文是给维护者核对的完整版。

## 这是什么

PanghuSec（胖虎安全）v1.0.0 是首个独立版本：AI 驱动的安全作业平台，
Rust 服务端（`panghusec-server`）+ React 前端，含多 Agent 编排、深度测评、
漏洞/资产管理、知识库、MCP 工具生态、插件平台、浏览器与 Burp 扩展。
Apache 2.0 许可，`NOTICE` 保留上游归属声明。

## 本版重点

- **深度解耦完成**：品牌、命名体系、内容资产（agents/roles/skills/tools/
  mcp-servers/plugins）全部为 PanghuSec 自有表述；旧兼容层全部删除，
  只认 `PANGHU_*` 环境变量，残留旧名变量时启动护栏 fail-closed 拒绝启动。
- **发布门禁**：CI 新增 `audit:api` 契约校验与 F1 防回流守卫；
  镜像构建与 Release 均为人工批准后手动执行，不再自动发布。
- **知识库**：第三方速查正文全部移除，只保留自有分类骨架与自建条目指南；
  需要原内容请访问 PayloadsAllTheThings 官方仓库。
- **Burp / 浏览器扩展**：均已重写（Burp 保留并整体重写），旧版须重新构建/加载。
- **安全修复**：审计日志真正落库（此前恒为空）；全部响应下发 CSP 与
  安全响应头（插件 UI 路径跳过 CSP，TLS 下发 HSTS）。

## 安装

Docker（推荐，slim 预构建镜像）：

```bash
git clone https://github.com/yunper-wang/PanghuSec.git
cd PanghuSec
cp .env.example .env   # 按需修改，至少设置管理员口令相关项
docker compose pull
docker compose up -d
```

- 镜像：`ghcr.io/yunper-wang/panghusec:slim`（amd64/arm64）。
  发布时在此回填 digest：`sha256:<待发布后记录>`，并建议按 digest 固定拉取。
- `kali` 全量工具版无预构建镜像，本地构建：
  `PANGHU_DOCKER_TARGET=kali docker compose up -d --build`。
- 源码构建与裸二进制运行见 `README_CN.md` / `docs/zh-CN/deployment.md`。
- 本版不提供预编译二进制资产；Release 资产为 GitHub 源码包 + GHCR 镜像。

## 升级（破坏性变更，逐项核对）

1. **先备份**：停服务后备份 `config.yaml`、`data/`（含 `data/secret.key`）
   与自定义 agents/roles/skills/tools/knowledge_base 条目。
2. 环境变量全部改 `PANGHU_*`；残留非空旧名变量会拒绝启动（只报变量名）。
3. 旧备份（`.csai-backup` / `CSAIBKP1`）不可恢复，用新版重新导出。
4. ASM 存量凭据须重新录入（加密 AAD 已改名）。
5. 前端与浏览器扩展需重新登录、重填连接设置（旧存储键不读）。
6. Prometheus 指标改名为 `panghusec_*`，同步更新告警/仪表盘。
7. 插件按新协议重新打包（`plugins.panghusec.io/v1`、
   `panghusec-plugin.yaml`、`X-Panghu-Plugin-Ready`）。
8. agent id：`panghusec-deep` / `panghusec-supervisor` /
   `panghusec-plan-execute`；`intel-collection`、`opsec-evasion` 已删除。
9. 升级后触发一次知识库扫描，清除索引中的第三方条目；自建条目不受影响。
10. Burp 扩展重新构建安装，旧 jar 不兼容。

## 已知遗留

- Burp 扩展重写后尚未在有 JDK 的环境编译验证，发布前须补验或在说明中明示。
- 审计日志默认保留 15 天（`audit.retention_days`，0 为不清理）；升级后超期记录会被清理，需要长期留存请先调大或设 0 并导出归档。
- `kali` 版仅本地构建；无 `latest` 镜像标签，请使用 `slim` 或 digest。
- 前端 i18n 迁移未完成部分见 CHANGELOG `Unreleased`（代码已在 main，随本版发布）。

## 发布执行顺序（批准后手动，本文不执行）

1. 锁定目标 SHA，确认该提交 CI 全绿（ci-quality 含 audit:api + F1 守卫）。
2. 按 `GHCR-SLIM-PUBLISH-CHECKLIST.md` 手动发布 slim 镜像并回填 digest。
3. 打附注 tag `v1.0.0` 并推送（推 tag 本身不触发任何自动发布）。
4. 手动触发 `release.yml`（workflow_dispatch，输入 `v1.0.0`）创建 Release，
   正文自动取 CHANGELOG v1.0.0 章节；发布后核对页面与 compare 链接。
5. 匿名拉取验证镜像、冒烟启动、记录 digest 与 SHA 到发布台账。
