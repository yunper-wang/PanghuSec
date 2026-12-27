---
name: binary-mobile-reversing
description: >-
  移动与二进制逆向判定：APK 分型（原生、UniApp/DCloud、Flutter）、证书
  固定与导出组件、native 库字符串反混淆、PE 分析、内存破坏利用链与
  IoT 固件。适用于从客户端样本提取接口、密钥与逻辑缺陷时。
metadata:
  tags: [reverse-engineering, android, flutter, uniapp, firmware]
---

# 移动与二进制逆向判定

## 触发场景

- 拿到 APK、EXE、固件镜像或 native 库，需要提取接口地址、密钥、
  签名算法或业务逻辑缺陷。
- 客户端是主要攻击面，服务端接口需要靠逆向才能摸清。
- 样本出现崩溃，需要判断能否发展为内存破坏利用链。

## 判定标准

### 先分型，再动手

- 通用起手：apktool 解包、jadx 看 DEX；Manifest 先查 exported
  组件、deeplink 与 debuggable 标志；全包搜硬编码密钥与 API 地址；
  `.so` 用 strings 与 Ghidra 看，动态侧备 frida / objection。
- 分型判据决定工具链：出现 `__UNI__` 目录与 uni-jsframework.js
  是 UniApp；出现 `libapp.so` 是 Flutter；两者都没有按原生应用处理。
  分型错了，后面全是无用功。

### UniApp / DCloud 样本

这类应用业务逻辑在 JS 而不在 DEX，jadx 只能看到壳与 native 插件
注册，真正的逻辑在 `assets/apps/__UNI__<id>/www/app-service.js`
（常见八百 KB 以上的混淆 JS）。

- **识别**：`assets/apps/` 目录、`uni-jsframework.js`、
  manifest.json 含 `uni-app` 字段，且不存在 Flutter 的 `libapp.so`。
- **JS 解混淆**：典型为 RC4 加字符串数组旋转。提取大数组
  （`a0G()`，上万元素）、解码函数（`a0m(idx, key)`，base64 后
  RC4）与 rotation IIFE，拼成可执行 JS 后用 node 批量解码，
  产出 offset 到明文的字典。陷阱：rotation IIFE 可能以逗号而非
  分号结尾（属于更大表达式的一部分），提取时按实际结束符截取，
  否则 node 报 Unexpected token。
- **加密配置**：`zlsioh.dat` / `dcloud3.dat` 为三段结构，96 字节
  header 是偏移表（偏移 40/44 对应 block1 解压与压缩大小，60/64
  对应 block2 偏移与大小，80 为 block3 偏移）；block1 是 zlib
  压缩的 DEX，block3 是 AndroidX 类映射，block2 为加密段且含
  API 域名列表，是全包最关键的一段，解密密钥在 `.so` 里。
  判据：zlib 魔数 `78DA` 开头即未加密可直接解；无魔数即加密块，
  密钥藏在 `.so` 的 .rodata 或汇编立即数中。
- **`.so` 字符串**：常见混淆是偶数位字符提取再反转，例如
  `mAojcl.dubdFiHaebP.nwywfwb` 还原为 `www.baidu.com`；
  `strings -n 8` 后筛含点号的长串批量处理。
- **易误判项**：`.so` 中以 x 分隔的 IP 串（如
  `x111.230.69.120x118.126.105.164`）是 DCloud 的 HTTPDNS 节点，
  不是 API 后端（140.205.11.x 属阿里云 DNS，111.230 / 118.126 /
  106.52 / 42.193 等段属腾讯云）；resources.arsc 解析报错是故意
  的反编译保护，不影响 jadx；assets 里 1–8 像素的伪 PNG 是完整性
  校验而非数据；fcapp.run 域名在此只是 APK 下载代理。
- **关键变量与端点**：`$apiHost` / `$opHost` 运行时动态赋值、
  不硬编码，靠 `urlList` 与 `checkAvailableDomainList` 逐个
  HEAD `domain/favicon.ico` 测连通（状态码 200–399 视为可用）。
  高价值端点优先核：`/app_init`、`/user/gustRegister`
  （游客免验证注册）、`/user/getOssSts`（下发 OSS 临时凭据）、
  `/uploadFile2`。
- **配置文件**：manifest.json 看 appId、版本与 nativePlugins
  （出现 wrs-httpserver 说明内嵌 HTTP 服务）；supplierconfig.json
  含各厂商渠道 appid；dcloud_uniplugins.json 是插件清单。
- **ChengZi SDK**：init3 接口返回单字节 XOR（密钥 `0x96`）加密的
  JSON，解密得真实下载链接（fu 字段）与渠道码，细节见
  `cloud-attack-methods` 的对应判定。
- **域名兜底**：静态拿不到 `$apiHost` 时，上模拟器（Waydroid /
  AVD）配合 tcpdump 或 mitmproxy 抓运行时 DNS 与请求。
- 配套资料：`references/uniapp-apk-reverse-engineering.md`、
  `references/uniapp-apk-reversing.md`、
  `scripts/js_rc4_deobfuscate.js`、`scripts/chengzi_decrypt.py`。

### Flutter 样本

加固（MogoSec、梆梆、360 等）通常只保护 DEX 层，Dart AOT 的
`lib/arm64-v8a/libapp.so` 多半不加密，无需脱壳即可快速摸底：

- `strings -n 8 libapp.so | grep 'https\?://'` 拉全部硬编码
  URL、API 域名、对象存储与 CDN 地址。
- `strings -n 8 libapp.so | grep -E '^/'` 拉 API 路径矩阵
  （形如 `/Member/Login`、`/Web/VideoList`、`/BBS/GetSTSToken`）。
- `strings -n 8 libapp.so | grep -iE 'key|secret|token|aws|bucket'`
  筛凭据类泄露。
- `assets/config_*.xml` 与 `assets/data_*.dat` 是加密配置，
  可能含域名与接口地址；`.DS_Store` 泄露开发者机器信息；
  `assets/xinstall*` 是渠道追踪 SDK，判定隐私面时一并记录。

### Native 库字符串反混淆（通用）

- 混淆串多在 .rodata 段，常见三种：偶数位提取加反转、单字节
  XOR 常量、RC4 加 base64。
- 识别抓手：`strings -n 8` 后找 16 字节等长串（疑似 AES 密钥
  或 IV）、含点号串（域名）、x 分隔 IP 串（HTTPDNS）；
  `nm --dynamic` 看 16 字符随机大小写的混淆导出符号。
- 验证方法：拿已知明文（如 `classes.dex`、`io.dcloud.application`）
  与其混淆形态对照，逆推算法后再批量解码，不要靠猜。

### 移动应用通用面

- **证书固定**：抓 HTTPS 前先处理 pinning，顺序为 objection 的
  `android sslpinning disable`、frida 通用 unpinning 脚本、
  最后改 smali 删校验重打包。
- **导出组件**：Manifest 中 `exported=true` 的 Activity、Service、
  Provider、Receiver 可被跨应用调用（drozer / `adb am start`
  验证）；ContentProvider 重点查 SQL 注入与路径穿越。
- **深链接**：scheme 参数未校验时，WebView 可被诱导加载任意 URL
  （XSS、本地文件读），intent 参数还可能导致组件劫持。
- **不安全存储**：`/data/data/<pkg>/` 下 shared_prefs 明文令牌、
  未加密数据库、logcat 泄露，以及 sdcard 世界可读文件。
- **WebView**：`addJavascriptInterface`（旧版本可致 RCE）、
  `file://` 读本地、`setAllowFileAccess` 开启状态逐项核。
- 静态扫描可用 MobSF 做基线；iOS 侧为砸壳（frida-ios-dump）后
  Ghidra 看 Mach-O，再以 objection 做动态验证。

### PE 与内存破坏链

- PE 起手：file 与 strings 定性，Ghidra / IDA 反编译找硬编码、
  加密与网络逻辑，x64dbg 动态跟踪；缺陷面包括溢出、格式化串、
  UAF 与 DLL 劫持。
- 从崩溃到 RCE 的判定链：checksec 先看防护等级；确认原语类型
  （栈溢出、UAF、格式化串分别对应不同的读写能力）；信息泄露
  绕 ASLR；ROP 链（ROPgadget、pwntools 的 ret2libc）或堆利用
  （tcache poison、劫持 `__free_hook`）；任意写改 GOT、hook、
  vtable 或 exit_funcs 完成控制流劫持。缺任何一环，结论只能
  写到「可崩溃」为止。
- IoT 固件：binwalk `-Me` 提取文件系统，qemu-user 模拟调试；
  这类设备防护普遍弱，栈溢出常可直达执行。

## 证据要求

- 样本记录哈希、包名、版本与来源，结论可对应到具体样本。
- 提取的接口、密钥、域名注明出处文件与偏移或解码方式，
  密钥本体脱敏展示。
- 动态结论附抓包或 frida 日志；利用链结论附防护状态与
  每一步原语的实证输出，不跳步宣称 RCE。

## 处置出口

- 逆向产出的接口与凭据登记为原语，交
  `capability-primitive-search` 与服务端面拼链。
- 静态路径走不通（强加固、密钥在服务端下发）时转动态抓取，
  仍无果则如实记录覆盖缺口，不臆测接口行为。
- 内存破坏只完成崩溃验证时按拒绝服务定级，利用链补齐后再升级。
