# M6 退役观察（深度解耦）

目的：给改名前旧守卫/旧存储清理/旧备份拒绝/旧协议残留建立**可证明的**
退役判定，而不是凭「最近没人提」删守卫。观察期**不可压缩**：没有
埋点、没有日志覆盖证明、或未满连续 14×24 小时零命中，一律不判定
可退役。报表工具：`scripts/deprecation_report.py`（登记表以该脚本的
`ITEMS` 为准，本文与之同步；item id 一经启用不得改名，改名即重置历史）。

## 日志行格式（v1）

```
PANGHU_DEPRECATION v=1 ts=<unix-seconds> item=<item-id> detail=<token>
```

- 服务端/容器入口写 stderr（即服务日志）；前端/扩展写浏览器 console。
- `detail` 只记名称类 token（如环境变量名），**绝不记变量值、令牌、路径**。
- 报表也接受 ISO-8601 的 `ts=`（便于人工/模拟日志）；真实埋点统一 epoch 秒。
- 只在旧物**实际存在/被触发**时记一行：旧 env 非空、旧存储键存在、
  旧备份魔数命中、旧目录存在、旧包络标记出现。无命中行本身不证明零调用。

## 登记表（现状，5375397 + 本次埋点）

| item id | 类别/证据域 | 现状（逐条） | 退役动作与风险 |
|---|---|---|---|
| `legacy-env-guard` | env / server | `env_guard.rs` 对任意非空 `CSAI_*`/`CYBERSTRIKE_*` fail-closed 拒绝启动（只报名字、提示 `PANGHU_*` 对应名，空值与相似前缀不拒）；`docker/entrypoint.sh` 同规则复检；`docker-compose.yml` 以 `present` 占位透传 16 个旧名（两前缀各 BIND_HOST/DATA_DIR/IMAGE/HTTP/HTTPS/PORT/SECRET_KEY/ADMIN_PASSWORD），真值不进容器。旧指标 token 名亦被此守卫覆盖（`metrics.rs` 只查 `PANGHU_METRICS_TOKEN`）。 | 删守卫+compose 透传。**风险最高**：删后旧 `.env` 被静默忽略，绑定地址/TLS/数据目录回落更宽松默认值。仅限大版本，且须长官拍板；零命中只是必要条件。 |
| `legacy-auth-storage-purge` | storage / client | `web/frontend/src/lib/http.js`：旧会话键只删不读（local+session 两处，读/写会话时执行），预置旧键等同未登录；现行键 `panghusec-auth` 只存 sessionStorage。其余偏好键均为 `panghusec-*`，旧偏好键无 purge、无读取，直接回默认。 | 删 purge。残存旧令牌将不再被清除、无限期留在浏览器存储。服务端日志**无法**证明此项零命中（见下）。 |
| `legacy-extension-token-purge` | storage / client | 扩展 `lib/storage.js`：旧令牌/过期键只删不读（local+session，load/save 配置时执行）；现行键 `panghusec-token`/`panghusec-token-expires-at`。 | 同上：删 purge 后残存旧令牌不再清除；服务端日志无法证明零命中。 |
| `legacy-backup-format-reject` | backup / server | `backup.rs` 只接受魔数 `PANGHUB1` + manifest `format=1`（`.panghu-backup`）；改名前魔数在 inspect/restore 两路均被拒（本次起显式识别并计数；后缀本身不作判定，明文 tar.gz 亦拒）。旧格式**早已不可恢复**，无兼容读取。 | 无功能可删；退役仅指去掉显式识别/计数分支。判定门槛最低，但删之无收益，可长期保留。 |
| `legacy-envelope-marker-neutralize` | protocol / partial | `agent-runtime/output_policy.rs` 中和工具输出中的旧数据包络标记（只中和、不识别）；`project_context.rs` 对历史回放做通用 `[[<TOKEN>_DATA` 中和，不区分新旧、**不计数**。 | **不得仅凭零命中删除**：这是防伪造可信包络的安全守卫，不是兼容别名。报表默认门控此项。 |
| `legacy-runtime-path-migration` | storage / server | `server.rs` 启动迁移：`data/pi-sessions`→`data/agent-sessions`、`.pi/plantask`→`.agent/plantask`（含配置改写）、`engine=pi`→`rust`。冲突文件保留旧目录不覆盖。 | 删迁移。未迁移存量将以空会话/任务目录启动（数据还在旧目录但不被读）。须在 fallback 之前或同时评估。 |
| `legacy-session-dir-fallback` | storage / server | `backup.rs` 备份计划与 `compat/storage_terminal.rs`：新会话目录不存在且旧目录存在时回退读旧目录。 | 删回退。应在 runtime-path 迁移退役后或同时删，避免备份/终端与主服务看到不同目录。 |
| `legacy-db-pi-migration` | storage / server | M5 桥接新增：`db.rs` 旧 pi 会话记录迁移计数（surface `db_pi_migration`），日志统一 PANGHU_DEPRECATION，metrics 补充。 | 零命中后删迁移。 |
| `legacy-plantask-alias` | storage / server | M5 桥接新增：plantask 存储类别/配置键别名（surface `config_plantask_key`/`storage_category_plantask`），唯一被接受的别名。 | 零命中后删别名。 |
| `legacy-protocol-alias` | protocol / none | **无旧协议别名被接受**：插件 `apiVersion: plugins.panghusec.io/v1`、清单名 `panghusec-plugin.yaml`、就绪头 `X-Panghu-Plugin-Ready`、Prometheus `panghusec_*`、agent/skill id 均为现行名，旧包/旧查询直接失效（见 CHANGELOG 破坏性清单）。代码中其余 serde alias 为通用 camel/snake 字段别名，与改名无关，不在 M6 范围。 | 已退役。登记仅为完整性；此项零命中无意义，报表永不判其 eligible。 |

## 判定标准（全部满足才 eligible）

1. **起算点 `--since`**：埋点版本实际部署到目标环境的时间（服务端=
   含埋点的镜像/二进制上线；前端=含埋点的前端构建产物上线，源码改了
   但 `web/static` 未重建不算；扩展=含埋点版本装到用户浏览器）。
   起算点之前的时间、旧版本运行期、模拟日志，**一律不计**，不可回填。
2. **连续零命中 ≥14×24 小时**：自 `max(since, 最后一次命中)` 起到
   `--as-of` 满 14 天（恰好 14×86400 秒算满，差 1 秒不算）。任一命中
   重置该项计时；不同 item 独立计时。
3. **日志覆盖证明 `--coverage-start/--coverage-end`**：操作者须证明
   该窗口日志完整保留且服务在运行（日志轮转删除、停机、只采了部分
   副本，都不算覆盖）。无覆盖证明时报表只给零天数、不判 eligible。
   建议：日志保留 ≥21 天，覆盖窗口取日志实际最早/最晚时间并留存报表输出。
4. **证据域门控**：client 项（前端/扩展 purge）默认不 eligible——
   console 日志不在服务端，须实际收集到目标浏览器群的 console 证据后
   才可加 `--allow-client-evidence`；partial 项（包络中和）须人工复核
   未计数路径后才可加 `--allow-partial-evidence`。两个开关是**具名
   背书**，不是绕过开关，报表输出须随退役 PR 一并留档。
5. **异常即阻断**：未来时间戳命中（时钟偏移）、未知 item、畸形行
   都会在报表中显式列出；未来命中直接阻断该项判定。日志轮转重叠
   导致重复行时可用 `--dedupe`（仅去完全相同行）。

eligible 只表示「可以进入退役评审」，不等于自动删除：env 守卫与
存储 purge 的删除仍须大版本窗口 + 长官拍板（见登记表风险列）。

## 报表运行

```bash
# 观察期满后（示例日期，按实际部署/覆盖窗口替换）
python3 scripts/deprecation_report.py \
  --since 2027-01-01 --as-of 2027-01-20 \
  --coverage-start 2027-01-01 --coverage-end 2027-01-20 \
  server.log [more.log ...]

python3 scripts/deprecation_report.py --json ...   # 机器可读，留档用
docker compose logs panghusec > server.log         # 容器日志即数据源
```

输出每项：调用次数（总/观察窗内）、最后调用、连续零调用天数、
是否达连续 14 天零调用退役判定及阻断原因。单测：
`python3 -m unittest discover -s scripts -p 'test_deprecation_report.py' -v`

## 退役清单（eligible 后逐项执行，勿打包盲删）

- [ ] `legacy-env-guard`：删 `env_guard.rs` 调用与模块、entrypoint 复检、
      compose 16 项透传、`.env.example`/CHANGELOG 说明同步；大版本发布说明
      明示旧 `.env` 将被静默忽略。删除前确认无部署仍靠守卫报错定位旧配置。
- [ ] `legacy-auth-storage-purge` / `legacy-extension-token-purge`：
      删 purge 常量与调用、同步更新前端/扩展的 exempt-guard 测试豁免；
      发布说明明示残存旧令牌不再自动清除。
- [ ] `legacy-backup-format-reject`：可不删；若删，仅去显式旧魔数分支，
      保留「非 PANGHUB1 一律拒」。
- [ ] `legacy-envelope-marker-neutralize`：默认保留；删除须单独安全评审，
      不走 M6 零命中流程。
- [ ] `legacy-runtime-path-migration` + `legacy-session-dir-fallback`：
      同批删迁移与回退及对应单测夹具；发布说明明示旧目录不再迁移/读取。
- [ ] 每项删除后：旧名残留扫描、相关单测、CHANGELOG 破坏性变更条目、
      报表留档（since/覆盖窗口/eligible 输出）随 PR 附上。
