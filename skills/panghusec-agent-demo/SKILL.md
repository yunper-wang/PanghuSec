---
name: panghusec-agent-demo
description: >-
  PanghuSec 满配演示技能包：用一个最小但结构完整的包，
  验证技能的渐进加载、包内资源读取与接口字段是否如约工作。
  Use when smoke-testing skill loading, package files,
  section/depth parameters, or resource_path handling.
metadata:
  tags:
    - demo
    - skill-package
    - smoke-test
---

# 满配演示包（PanghuSec）

这个包不承担真实攻击任务，它的职责是当一面镜子：
包里该有的层级都有，接口该返回的字段都可逐项核对。
谁改动了技能加载逻辑，先拿它跑一遍冒烟，
再谈其他技能包是否受影响。

包内文件各司其职，互为引用、互为证据：

| 文件 | 角色 |
|------|------|
| `SKILL.md` | 清单与主说明，即本文 |
| `FORMS.md` | 授权与验收两张检查表 |
| `REFERENCE.md` | 接口参数与配置键速查 |
| `references/citations.md` | 引用写法与回链示例 |
| `assets/README.txt` | 非脚本子目录的占位资源 |
| `scripts/check-env.sh` | 只读自检脚本 |
| `scripts/payloads.txt` | 无害探针占位清单 |
| `scripts/report-snippet.json` | 发现条目的字段样例 |

## 触发场景

- 新装或升级 PanghuSec 后，要确认技能子系统可用，
  而不是等到真实任务里才发现加载失败。
- 改过技能目录、front matter 解析、包文件遍历或
  资源读取路径之后，需要一个固定样本做回归。
- 在守望台五域里巡检时，技能页按能力域归类展示，
  本包应能被找到、点开，并看到完整的包内文件清单。
- 给新成员讲解技能包结构时，用它演示
  「清单在 SKILL.md、细节按需再取」的渐进方式。
- 任何涉及真实目标的测试不在本包范围；
  那类工作先走 `FORMS.md` 的授权检查表，
  再切换到对应能力域的专业技能。

## 判定标准

冒烟通过须同时满足下列各条，缺一即记为不通过：

- 列表可见：`GET /api/skills` 能检索到本包，
  摘要里 `script_count` 为 3（`scripts/` 下文件数）、
  `file_count` 为 8（包内非目录文件总数）、
  `progressive` 为 `true`。
- 名称合规：目录名与 front matter 的 `name` 完全一致，
  且只含小写字母、数字与连字符，长度不超过 100。
- 分节可取：`section=` 传 `##` 标题原文，
  例如 `section=判定标准`，返回的正文只含该节，
  到下一个 `##` 标题为止；传短 id 或改写标题不算数。
- 深度受限：`depth` 只接受 `summary` 与 `full` 两值，
  缺省为 `full`；传其他值应被明确拒绝而非静默忽略。
- 资源可读：`resource_path` 传包内相对路径，
  如 `FORMS.md`、`scripts/payloads.txt`、
  `references/citations.md`、`assets/README.txt`，
  均应返回对应文件原文。
- 越界被拒：`resource_path` 含 `..`、`.`、空段
  （如双斜杠拼出的空段）时应报错；
  路径任一段是符号链接时同样拒绝，
  包文件遍历也不跟随符号链接、不收录点开头的隐藏项。
- 规模有界：包内条目达到 4000 上限时报错，
  而不是无上限地枚举下去。
- 脚本无害：`scripts/check-env.sh` 只打印环境与
  包内文件是否齐全，不写文件、不改配置、不联网；
  `scripts/payloads.txt` 里的探针只是教学占位，
  未经授权不得对任何真实系统发送。

## 证据要求

- 每条判定留一对请求与响应摘要：方法、路径、参数、
  状态码，以及关键字段的实际取值，
  不用「看起来正常」代替字段核对。
- 分节与资源读取要贴出返回正文的首尾各一行，
  证明取到的正是目标节、目标文件，而非整包兜底。
- 越界用例要留被拒的证据：至少覆盖 `..` 穿越、
  空段、符号链接三类，记录各自的错误响应。
- 自检脚本的输出整段保存，并注明运行机器与时间；
  输出里缺了哪个文件，就在验收表里标哪一行未过。
- 引用不断链：正文提到的每个包内路径都真实存在，
  外链只作格式示例，见 `references/citations.md`。
- 验收结论填回 `FORMS.md` 的记录表，
  通过与未通过分开写，未通过项写清复现参数。

## 处置出口

- 全部通过：验收表签字留档，本包继续作为回归样本；
  守望台技能页上按能力域确认它归类无误即可。
- 字段对不上（如计数、渐进标记）：先查包内文件
  是否被增删，再查遍历与摘要的推导逻辑，
  修复后用同一组参数复跑，不换样本掩盖问题。
- 越界未被拒：按安全问题处理，严重度至少 `high`，
  在处置队列建单并置为 `open`，修复验证后
  依次流转 `confirmed`、`fixed`，复核无误再 `closed`；
  确属误报才可置 `ignored` 并写明理由。
- 只是文档与实现不符：改文档对齐实现，
  严重度记 `low` 或 `info`，同样走队列留痕，
  不口头「下次注意」。
- 发现条目的字段写法参照
  `scripts/report-snippet.json`：严重度只用
  `critical`、`high`、`medium`、`low`、`info`，
  状态只用 `open`、`confirmed`、`fixed`、
  `ignored`、`closed`，不自创取值。
