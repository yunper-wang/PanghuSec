---
name: cloud-attack-methods
description: >-
  云环境渗透判定：实例元数据、对象存储与 Kubernetes 暴露面、主流云厂商的
  身份权限提升路径，以及 MinIO、Serverless 函数入口等自建/托管组件的核查。
  适用于已获得云内立足点、临时凭据或云上资产线索后评估影响范围时。
metadata:
  tags: [cloud, iam, kubernetes, object-storage]
---

# 云环境攻击判定

## 触发场景

出现以下任一线索时启用本技能，先确认资产归属与授权范围，再往下判定：

- 通过 SSRF、容器内执行或主机立足点，能触达云厂商的元数据服务。
- 手中已有云访问密钥、会话令牌、服务账户凭据，需要摸清其权限边界。
- 侦察发现对象存储桶、Kubernetes API、MinIO 控制台等云上组件暴露。
- 目标域名呈现 Serverless 函数形态，或应用配置里出现云函数下载链路。

## 判定标准

### 元数据服务与临时凭据

各厂商的元数据入口与校验方式不同，按指纹逐一核对，不要混用：

| 厂商 | 入口 | 备注 |
| --- | --- | --- |
| AWS | `169.254.169.254/latest/meta-data/iam/` | 优先确认是否强制 IMDSv2 令牌 |
| Azure | 同址加请求头 `Metadata: true` | 托管标识令牌从此处签发 |
| GCP | `metadata.google.internal` | 需带 `Metadata-Flavor: Google` 头 |
| 阿里云 | `100.100.100.200` | RAM 角色临时凭据的常见来源 |

拿到临时凭据只说明「有身份」，不说明「权限大」。先枚举该身份能列举、
能读取、能假设（assume）什么，再决定是否值得横向。

### 对象存储与 Kubernetes

- 存储桶先测匿名面：未签名列举（`aws s3 ls --no-sign-request`）能通，
  即判定为匿名可读；匿名写入要单独验证，不能由可读推断。
- Pod 内优先看挂载的服务账户令牌（`/var/run/secrets/` 下），再用
  `kubectl auth can-i --list` 之类方式核对该身份在集群内的实际权限，
  能读 secrets 或 exec 进 Pod 才算高价值。
- 集群侧常见暴露点逐项排查：kubelet 10250 未授权（列 Pod、进容器）、
  etcd 2379 无认证（可读全部 secrets）、API Server 匿名访问、
  特权 Pod 挂载宿主目录导致的逃逸面。
- 云上托管集群还要多问一步：节点身份能否被 Pod 借用，进而回打元数据
  服务拿到云层凭据——这是容器面与云面之间的桥。

### 身份权限提升（拿到密钥/令牌之后）

- **AWS**：先用 enumerate-iam、cloudfox、ScoutSuite 一类工具把现有
  权限盘清，再对照 pacu 的提权路径库找组合（如 `iam:PassRole` 配合
  Lambda、EC2、Glue 等服务）。STS AssumeRole 是跨账户横向的主通道；
  Lambda 环境变量常藏有下游密钥，值得逐个函数核查。
- **Azure / Entra ID**：roadtools（roadrecon）与 AADInternals 用于租户
  枚举；设备码与刷新令牌是常见的令牌获取面；托管标识可经 IMDS 取令牌；
  Automation Runbook 若可写即近似远程执行；Key Vault 读权限直接等于
  一批密钥。深入阶段关注 Graph API 枚举（GraphRunner 一类工具）、给
  服务主体新增凭据形成的隐蔽持久化、动态组成员规则滥用，以及 PRT
  令牌被窃后的横向。
- **GCP**：服务账户令牌多来自元数据服务；`serviceAccountTokenCreator`
  与 actAs 类权限是提权关键；枚举以 gcloud 为主，先确认项目与组织层级。

### MinIO 组件核查

- 指纹：响应头 `Server: MinIO`，健康检查 `/minio/health/live` 与
  `/minio/health/cluster` 返回 200；默认 9000 为 API、9001 为控制台。
- 控制台登录接口 `POST :9001/api/v1/login`，默认口令
  `minioadmin/minioadmin` 必须实测是否被改；失败响应含
  `invalid Login`（403）。
- STS 接口 `AssumeRoleWithWebIdentity` 依赖预先配置的 JWT 提供方，
  无配置则此路不通，不要空转。
- 已知漏洞按版本核对：CVE-2023-28432 可经
  `POST /minio/health/cluster?verify` 泄露环境变量（含
  `MINIO_SECRET_KEY`）；CVE-2023-28434 为路径穿越，已修补版本返回
  `XMinioInvalidResourceName` 类错误即视为不可用。
- 匿名面分开判定：`GET /<bucket>/` 返回 ListBucket 结果为匿名可读；
  `PUT` 返回 `AccessDenied`（403）说明匿名写被禁。
- 应用层上传签名若只校验 cid、et、og 等字段而不绑定 dir 参数，
  攻击者可改写目标桶；扩展名黑名单可用 `.jsp;.jpg`、`.jsp%00.jpg`
  之类形态绕过，但 MinIO 只做静态存储、不执行脚本，绕过价值在
  「能存什么」，不在「能跑什么」，判定危害时要说清这一层。

### 阿里云函数计算与 CDN 签名链

- 识别：域名形如 `*.cn-<region>.fcapp.run` 即函数计算入口。
  POST 返回 405 `unauthorized method 'POST'` 说明只接受 GET；
  200 且 body 为 `{"code":200,"msg":"Forbidden"}` 说明路径存在、
  只是缺参数——这两种响应都是枚举时的正信号。
- 访问 `GET /<path>/<id>.html` 若 302 跳转到带 `auth_key` 的 CDN
  签名 URL，等于泄露了真实 CDN 域名、桶结构与签名算法形态。
- 不同路径前缀通常对应不同应用；无效 ID 跳转到
  `qzone.qq.com/404.html` 是兜底页，可作为「ID 不存在」的判据。
- 函数层对 `../` 做规范化，路径穿越基本无效，枚举重心放在
  不同 function 路径的发现上。
- 昆仑 CDN（kunlunaq.com）的 `auth_key` 形态为
  `timestamp-rand-uid-md5(uri-timestamp-rand-uid-privatekey)`，
  无 privatekey 无法伪造；响应头 `x-tengine-error` 出现
  `denied by req auth` 可确认签名校验在生效。函数生成签名 URL 后
  经 kunlun / kijwsks.com 等 CDN 分发，referer 校验有时只认
  百度系来源（如 mo.baidu.com），按实际响应判定。

### ChengZi SDK 配置解密

- 初始化接口形如 `POST https://random.d3504.cn/init3`，请求体含
  appkey、channelCode，响应为 base64 的加密内容。
- 解密方式为单字节 XOR，密钥 `0x96`，明文是 JSON，关键字段：
  `fu` 为真实 APK 下载地址（常是另一 region 的函数 URL，与落地页
  不同）、`csu` 为点击跟踪回调、`ph` 为安装包哈希，另含 channelCode。
- 该域名前置 Cloudflare、阿里云 DDoS 防护与昆仑 CDN 多层防护，
  直接打源站收益低，判定重点放在解密出的字段本身。

## 证据要求

- 每条结论附原始响应：状态码、关键响应头、body 片段，注明请求方式。
- 凭据类证据只记录类型、权限范围与过期时间，密钥本体不落报告正文。
- 权限结论要有枚举输出支撑（can-i 列表、策略文档、列举结果），
  不能只凭「拿到了令牌」推断影响面。
- 漏洞类结论注明组件版本与修补状态的判据响应，避免把已修补误报为可用。

## 处置出口

- 拿到可用云身份后，先把能力登记为原语（读、写、执行、假设角色），
  交 `capability-primitive-search` 拼链，而不是漫无目的横向。
- 影响面确认后转入后渗透阶段的节奏控制，凭据使用留痕、控制频率，
  避免触发云厂商风控导致身份被吊销。
- 若元数据、匿名桶、默认口令均已加固，如实记录为「该面已关闭」，
  转其他攻击面，不在同一入口反复重试。
