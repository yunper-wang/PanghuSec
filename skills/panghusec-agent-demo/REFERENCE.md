# 接口与配置速查（演示包配套）

判定口径在 `SKILL.md`，勾选表在 `FORMS.md`。
本文件只汇总参数、字段与配置键的准确写法，
供冒烟时逐项对照，避免凭记忆猜接口。

## 列表接口

`GET /api/skills`，可选参数：

- `search`：在名称、描述、路径、版本与标签拼成的
  文本里做包含匹配，ASCII 字母不区分大小写。
- `limit`：返回条数上限，缺省 20，
  取值被夹在 1 到 10000 之间。
- `offset`：跳过条数，缺省 0。

每条摘要含 `id`、`name`、`description`、`tags`、
`script_count`（`scripts/` 下非目录文件数）、
`file_count`（包内非目录文件总数）、
`file_size`、`mod_time`，以及恒为 `true` 的
`progressive`，表示该包按渐进方式披露。

## 详情接口

`GET /api/skills/{name}`，`{name}` 须为小写字母、
数字、连字符组成且不超过 100 字符，
并与包内 front matter 的 `name` 一致，
不一致直接报错。

三个互斥程度不同的取数方式：

- `resource_path=<包内相对路径>`：返回该文件原文，
  响应形如 `resource.path` 加 `resource.content`。
  路径含 `..`、`.` 或空段会被拒绝；
  任一段为符号链接也会被拒绝；
  只按文本读取，二进制内容不在承诺范围内。
- `section=<标题原文>`：取 `SKILL.md` 中
  `## <标题原文>` 那一节的正文，
  到下一个 `##` 标题为止。传的是标题原文，
  不是把标题转写成的短 id。
- `depth=summary|full`：只接受这两值，缺省 `full`，
  其他值返回参数错误。

不带 `resource_path` 时，响应含正文 `content`、
`sections`（各标题的层级与原文）、
`package_files`（包内条目清单，隐藏项与
符号链接不收录，条目达 4000 上限时报错）、
`scripts`（`scripts/` 下文件及其相对路径）、
以及回显的 `depth` 与 `section`。

## 多代理侧配置

技能在多代理运行时由配置块 `multi_agent.skills`
控制，三个键真实存在，勿自创其他键名：

```yaml
multi_agent:
  skills:
    disable: false
    filesystem_tools: true
    skill_tool_name: skill
```

- `disable` 为真时，不注册技能披露中间件，
  也不挂本机文件与 Shell 工具。
- `filesystem_tools` 为真时，额外注册
  `read_file`、`glob`、`grep`、`write`、`edit`、
  `execute`；为假时只保留技能工具本身。
- `skill_tool_name` 是模型侧调用技能加载的工具名，
  一般保持 `skill`，与文档中的调用名一致。

技能目录本身由顶层 `skills_dir` 指定，
相对路径以配置文件所在目录为基准。
