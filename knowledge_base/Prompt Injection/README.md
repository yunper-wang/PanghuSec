# Prompt Injection（分类说明）

本分类用于沉淀 PanghuSec 使用者自有的提示注入（Prompt Injection）
相关知识条目，供 `search_knowledge_base` 工具在评估过程中检索引用。

## 本分类放什么

- 自有实验记录：被测应用类型、注入入口（直接输入/间接内容）、
  判定依据与误报排除过程；
- 自有判定清单：系统提示泄露、工具调用越权、输出操纵等风险的确认要点；
- 防护建议模板：指令与数据隔离、输出校验、最小工具权限等整改方向。

## 如何新增条目

在本目录新建 `.md` 文件（文件名即标题），或通过界面/接口新建知识项，
然后触发知识库扫描（`POST /api/knowledge/scan`）即可入库检索。
正文为普通 Markdown，不要求 YAML front matter。条目结构建议见
上级目录 `knowledge_base/README.md`。

## 来源说明

本目录早期版本曾收录第三方开源项目 PayloadsAllTheThings
（作者 swisskyrepo，https://github.com/swisskyrepo/PayloadsAllTheThings ）
的 Prompt Injection 速查文档副本，该批第三方正文已全部移除，
仅保留分类骨架与本原创说明，并在此保留来源署名。
请只写入自有原创内容或已获得授权的内容。
