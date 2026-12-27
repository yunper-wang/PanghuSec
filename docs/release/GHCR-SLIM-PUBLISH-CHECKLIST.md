# GHCR slim 镜像手动发布前检查清单（只准备，未执行）

> 背景（M0/F1 门禁）：`docker-publish.yml` 已改为纯构建——push main、PR、
> 手动触发都不登录注册表、无 `packages:write`、`push: false` 硬编码，
> F1 守卫（`scripts/check_f1.py`）在 CI 中阻止其被改回自动发布。
> 因此 slim 镜像发布是**独立的人工批准操作**，本文只做准备，
> 不执行推送；执行须经项目所有者批准并逐项留证据。
>
> 目标镜像：`ghcr.io/yunper-wang/panghusec:slim`（linux/amd64 + linux/arm64）。
> 现有 `slim` 为旧提交构建，发布即覆盖该标签；无 `latest` 标签，不新增。

## 1. 发布前门禁（全部满足才可申请批准）

- [ ] 目标提交已锁定并记录 SHA；该提交在 main 上且 CI 全绿
      （ci-quality 含 `audit:api` + F1 守卫、rust、frontend-build）。
- [ ] 工作区干净：无密钥、真实 `config.yaml`、`data/`、日志混入构建上下文；
      `.dockerignore` 生效（抽查 `docker build` 上下文大小异常即停）。
- [ ] 版本一致性：`rust/Cargo.toml` workspace `version = "1.0.0"`、
      `web/frontend/package.json` `1.0.0`、`config.example.yaml` `v1.0.0` 三处一致。
- [ ] CHANGELOG v1.0.0 章节与目标提交内容一致；
      `bash scripts/extract-release-notes.sh v1.0.0 yunper-wang/PanghuSec ""` 能抽出正文。
- [ ] 本地（或 CI）slim 双架构构建成功；`docker compose config -q` 通过；
      `bash -n docker/entrypoint.sh docker/healthcheck.sh` 通过。
- [ ] 旧 `slim` 当前 digest 已记录（回滚锚点）：
      `docker buildx imagetools inspect ghcr.io/yunper-wang/panghusec:slim`
      记录 digest 与 `org.opencontainers.image.revision` 标签。
- [ ] 确认 GHCR 包可见性为 Public、发布账号有 `packages:write` 权限；
      凭据只走安全入口，不写进命令历史/脚本/仓库。

## 2. 构建与推送（批准后手动执行，命令仅备查）

```bash
# 在目标提交的干净克隆中执行；VCS_REF 写入镜像标签便于溯源
git checkout <目标SHA>
docker buildx build \
  --platform linux/amd64,linux/arm64 \
  --target slim \
  --build-arg VCS_REF=<目标SHA> \
  -t ghcr.io/yunper-wang/panghusec:slim \
  -t ghcr.io/yunper-wang/panghusec:sha-<短SHA> \
  --push .
```

- [ ] 只推 `slim` 与 `sha-<短SHA>` 两个标签；不推 `latest`、不推 kali（kali 仅本地构建）。
- [ ] 推送输出完整保存（digest 行）到发布台账。
- [ ] 若需同时打版本标签（如 `1.0.0`），须在批准时明示，不默认追加。

## 3. 发布后验证

- [ ] `docker buildx imagetools inspect ghcr.io/yunper-wang/panghusec:slim`
      确认双架构 manifest、digest 与推送输出一致、revision 标签 = 目标 SHA。
- [ ] 匿名拉取验证（空 authfile / 未登录环境）：
      `docker pull ghcr.io/yunper-wang/panghusec:slim` 成功，证明 Public 可拉。
- [ ] 冒烟启动：干净目录 `docker compose pull && docker compose up -d`，
      `/health` 正常、首页品牌正确、登录与一轮对话可用、审计日志有记录、
      响应头含 CSP（见 CHANGELOG P2 条目）。
- [ ] 把新 digest 回填 `RELEASE-NOTES-v1.0.0-draft.md` 与发布台账；
      对外说明建议按 digest 固定：`ghcr.io/yunper-wang/panghusec@sha256:<digest>`。

## 4. 回滚

- [ ] 回滚 = 把 `slim` 标签指回发布前记录的旧 digest 重新推送
      （`docker buildx imagetools create -t ghcr.io/yunper-wang/panghusec:slim ghcr.io/yunper-wang/panghusec@sha256:<旧digest>`），
      同样须批准后执行；`sha-<短SHA>` 标签保留不删，便于溯源。
- [ ] 已按新镜像升级的部署回滚时，同时注意数据库/配置兼容（见 Mac 迁移清单回滚节）。

## 5. 红线提醒

- 未经批准：不推送镜像、不打 tag、不发 Release、不改 workflow 恢复自动发布。
- F1 守卫失败时先查清原因，不绕过、不软化守卫。
