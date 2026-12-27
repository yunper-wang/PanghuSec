# Mac 并行克隆与迁移清单（只文档，未执行）

> 目标：在 Mac 上把旧目录 `/Users/mac/Documents/CyberStrikeAI` 并行迁移到
> `/Users/mac/Documents/PanghuSec`，旧目录原样保留可回滚。
> 本文只是步骤清单；实际写回 Mac 须经项目所有者批准后另行执行，
> 执行前逐项勾选并留证据（命令输出/截图）。

## 0. 前置确认

- [ ] 确认旧目录现状：`cd /Users/mac/Documents/CyberStrikeAI && git status && git remote -v`
      记录未提交改动、当前分支与 HEAD；有未提交改动先决定提交/暂存/放弃，不直接覆盖。
- [ ] 确认旧目录是否在运行服务（Docker 容器/裸进程占端口），迁移期间先停。
- [ ] 确认磁盘空间足够容纳新克隆 + 数据副本（`df -h /Users/mac/Documents`）。
- [ ] 记录旧部署方式：Docker Compose / 源码 `run.sh` / 裸二进制，三选一，后续步骤按此走。

## 1. 备份（迁移前，缺一不可）

- [ ] 备份旧目录的 `config.yaml`（含模型通道与密钥，只存本机，不上传）。
- [ ] 备份 `data/` 全量（含 `data/secret.key`、数据库、上传附件）；停服务后拷贝保证一致。
- [ ] 备份 `.env`（若有）与自定义资产：`agents/ roles/ skills/ tools/ knowledge_base/` 中的自建文件。
- [ ] 备份落点与旧目录分离（如 `/Users/mac/Documents/PanghuSec-backup-<日期>/`），并校验可读（`ls -la` + 抽查文件大小）。
- [ ] 注意：旧格式备份文件（`.csai-backup`）新版不可恢复，备份的目的是回滚旧版，不是导入新版。

## 2. 并行克隆（不触碰旧目录）

```bash
cd /Users/mac/Documents
git clone https://github.com/yunper-wang/PanghuSec.git PanghuSec
cd PanghuSec
git log --oneline -3        # 记录 HEAD，应为经批准的目标提交
git status                  # 应为干净
```

- [ ] 克隆成功且 HEAD 与批准目标一致；不一致先停下核对，不自行 checkout 未批准提交。
- [ ] 旧目录 `CyberStrikeAI` 未被改动（克隆前后 `git -C ../CyberStrikeAI status` 一致）。

## 3. 配置与数据迁移

- [ ] `config.yaml`：以新仓 `config.example.yaml` 为基线，把旧配置的通道/模型/端口逐项搬入；
      不整文件覆盖（字段已改名/增删）。`version` 字段为 `v1.0.0`。
- [ ] 环境变量：`.env` 与 shell 配置中旧名变量全部改为 `PANGHU_*`；
      残留非空旧名会触发 fail-closed 拒绝启动，这是预期行为，按报错变量名逐个改。
- [ ] `data/`：把备份的 `data/` 拷入新目录（Docker 部署则拷入
      `${PANGHU_DATA_DIR:-./docker-data}/data`，`config/`、`knowledge_base/` 同理对应挂载目录）。
- [ ] `data/secret.key` 必须与数据库配套迁移，缺失将导致加密数据不可解。
- [ ] 自定义资产：自建 agents/roles/skills/tools 条目拷入对应目录；
      知识库只拷自建条目，不把第三方正文拷回；拷后触发知识库扫描清旧索引。
- [ ] ASM 凭据：预期不可解密，准备重新录入清单。
- [ ] 浏览器扩展重新加载新版并重填连接设置；Burp 扩展按新 README 重新构建（需 JDK）。

## 4. 启动与验收

- [ ] Docker：`docker compose pull && docker compose up -d`（或本地构建）；
      源码：按 `README_CN.md` 构建启动。记录实际用的镜像 digest / 提交 SHA。
- [ ] 健康检查：`/health`、`/readyz` 正常；首页可打开且为 PanghuSec 品牌。
- [ ] 登录成功（旧会话失效需重登属预期）；模型通道测试通过；流式对话一轮正常。
- [ ] 工具列表、知识库检索（自建条目可命中、第三方条目已清除）、审计日志页有新记录。
- [ ] 响应头抽查：`curl -sI https://<地址>/ | grep -iE 'content-security-policy|x-content-type|x-frame'`
- [ ] 旧目录服务保持停止，避免双开抢端口/写同一数据。

## 5. 回滚（任一步失败）

1. 停新目录服务（`docker compose down` 或停进程），**不删**新目录与备份。
2. 旧目录原样启动（旧 `config.yaml`/`data/` 未被迁移过程改动，这是并行克隆的前提）。
3. 验证旧版登录与核心功能恢复；记录失败步骤与报错，修复后再从第 3 步重试。
4. 注意：新版已写入的数据库变更不回灌旧版；回滚后新版期间产生的数据以备份/导出为准。
   若新版已改数据库结构，只换二进制不足以回滚，必须用迁移前备份的 `data/`。

## 6. 收尾（验收通过后，另行批准）

- [ ] 观察期（如一周）内保留旧目录与备份不动。
- [ ] 更新本机书签/脚本/快捷方式指向 `PanghuSec` 新目录与新端口（如有变化）。
- [ ] 删除旧目录与备份须单独批准，删除前再确认新版备份已建立（新版 `.panghu-backup` 导出一份）。
