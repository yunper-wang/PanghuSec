---
name: proxy-tool-bootstrap
description: >-
  出口换路与工具自举：被 403/429/WAF/超时拦截时按序切换 SOCKS5、HTTP
  代理与 Tor，缺工具时用 Python 现场实现，含字典自生成与 OOB 回连基础设施。
  适用于执行环境受限、出口被封或工具链不全时。
metadata:
  tags: [proxy, bootstrap, oob, tooling]
---

# 出口换路与工具自举

## 触发场景

- 请求被目标拒绝、限流或超时（403、429、WAF 拦截、连接挂起）。
- 环境缺少 nmap、ffuf、sqlmap 等常用工具，且无法或不便安装。
- 盲漏洞需要带外（OOB）回连才能确认，尚无可用基础设施。
- 需要针对目标的口令/路径字典，但手头没有现成词表。

## 判定标准

### 被拦先换路，不原地重试

收到拒绝、限流或超时，第一反应是换出口而不是重发同一请求；
原地重试只会加深封禁。按以下顺序逐级尝试，前一级失败才进下一级：

1. **探目标地区**：查目标 IP 的地理位置，出口尽量选同地区，
   降低风控与延迟。例如请求 `http://ip-api.com/json/<目标IP>`，
   取返回的 country 与 countryCode。
2. **取同地区 SOCKS5**：从代理列表源按国家码拉取候选，如
   `https://api.proxyscrape.com/v2/?request=displayproxies&protocol=socks5&country=<countryCode>&timeout=5000`，
   先取前二十个备用。
3. **验证可达**：逐个用
   `curl --socks5 <IP:PORT> --connect-timeout 8 -s -o /dev/null -w "%{http_code}" <目标URL>`
   试探，返回 200 即判定可用，立即用该代理重执行被拦请求；
   非 200 换下一个候选重复验证。
4. **降级 HTTP 代理**：SOCKS5 全部失败时，同源改
   `protocol=http` 拉取 HTTP 代理，用
   `curl --proxy http://<IP:PORT> --connect-timeout 8 ...` 同法验证。
5. **最后 Tor**：代理全灭时走本地 Tor，
   `curl --socks5 127.0.0.1:9050 --connect-timeout 15 <目标URL>`。

工具统一挂代理参数：curl 用 `--socks5`，sqlmap 用
`--proxy=socks5://<P>`，nmap 用 `--proxies socks5://<P>`，
nuclei 用 `-proxy socks5://<P>`，ffuf 用 `-x socks5://<P>`。

### 轮换与协议选择

- 遇 429/403 立即换下一个代理；正常推进时每约二十个请求主动轮换，
  避免新出口也被封。目标前置 Cloudflare 时用代理池加两到五秒随机
  请求间隔。
- HTTP 代理会插入自己的错误页（如 502 或「无法显示此页」），
  导致分不清响应来自代理还是目标；需要探测判定时必须用 SOCKS5，
  HTTP 代理只适合在已确认可达的目标上做匿名与轮换。
- 列表源可按多国拉取，如 `country=CN,JP`；验证单个 SOCKS5 时
  超时压到五秒，快速淘汰死代理。

### 缺工具时现场自举

原则：先 `which` 确认缺失，再用 Python 实现等价的最小功能，
不因缺工具停工。

- 无 nmap 用 socket 做端口扫描；无 ffuf 用 requests 做目录枚举；
  无 sqlmap 手工构造 payload 检测；无 hydra 用 requests 做口令
  尝试；无 nuclei 用 requests 重放已知 payload。
- 复杂需求同样拼装：爬虫用 requests 加 bs4，编码用 base64/hex，
  哈希用 hashlib，加密用 pycryptodome，嗅探用 scapy。
- 自举脚本只实现当前判定所需的最小子集，输出格式与原工具结论
  对齐，避免为造工具而造工具。

### 字典自生成

- 以目标域名、公司名、产品名为词根做变体扩展；从目标网页提取
  关键词入表；用户名与年份、特殊字符组合生成口令候选；
  目标服务的默认凭据单独成表优先尝试。
- 字典规模与锁定策略匹配：先小表高命中，后大表广覆盖，
  顺序不要反。

### OOB 基础设施

- 盲漏洞（盲 SSRF、盲 XXE、无回显注入）的确认依赖带外回连：
  interactsh-client 申请 oast.fun 域名，或在 VPS 上以
  `python3 -m http.server` / nc 监听回连，或用 ngrok、
  cloudflared 建隧道。
- 判定标准只有一条：实际收到 DNS 查询或 HTTP 回连才算确认，
  并把回连记录登记为证据；没有回连就没有结论，不靠响应时间猜。

## 证据要求

- 换路过程记录被拦响应（状态码、拦截页特征）与最终可用出口的
  类型、地区，代理地址本身不进报告正文。
- 自举脚本随结论一并留存，注明替代了哪个工具、覆盖了哪些功能、
  哪些功能未覆盖。
- OOB 结论附回连日志：时间、来源、协议与触发 payload 的对应关系。

## 处置出口

- 换路成功后回到原任务继续推进，并把出口状态同步到任务记录
  （见 `pentest-blackboard`），避免后续步骤又走被封出口。
- 全部出口失败时如实记录为「当前环境不可达」，列明已尝试的
  级别，转其他目标面，不无限重试。
- 自举实现若被反复使用，沉淀为团队脚本并注明适用边界，
  不留在一次性目录里丢失。
