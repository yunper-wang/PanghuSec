# 角色预设目录

这里放的是会话级角色预设：选定一个预设，等于给本轮对话加一段
视角提示，并可顺带收窄可用工具。它与 `agents/` 下的子代理不是
一回事——子代理是被编排者派单的执行单元，预设只是入口姿态。
两者的对应关系写在每个预设的 `agent_refs` 里，见下表。

## 与子代理角色集的对应

子代理共十一个，另有三位编排者；预设只引用其中存在的 id。
公开情报已并入侦察测绘，低干扰约束已并入测评规划的约束单，
因此不再有单独承接这两件事的预设或子代理。

| 预设文件 | 主域 | 对应子代理 / 编排者 |
|---|---|---|
| 默认.yaml | work 作业 | panghusec-deep、panghusec-plan-execute、panghusec-supervisor、engagement-planning |
| 信息收集.yaml | risk 风险 | recon、attack-surface-enumeration |
| 综合漏洞扫描.yaml | watch 态势 | vulnerability-triage、penetration |
| Web应用扫描.yaml | risk 风险 | attack-surface-enumeration、penetration |
| Web框架测试.yaml | risk 风险 | attack-surface-enumeration、vulnerability-triage |
| API安全测试.yaml | risk 风险 | attack-surface-enumeration、penetration |
| 渗透测试.yaml | risk 风险 | penetration、vulnerability-triage |
| 后渗透测试.yaml | risk 风险 | privilege-escalation、lateral-movement、persistence-maintenance、cleanup-rollback |
| 云安全审计.yaml | watch 态势 | vulnerability-triage、reporting-remediation |
| 容器安全.yaml | risk 风险 | privilege-escalation、vulnerability-triage |
| 二进制分析.yaml | risk 风险 | penetration、impact-exfiltration |
| 数字取证.yaml | watch 态势 | impact-exfiltration、reporting-remediation |
| CTF.yaml | work 作业 | penetration、privilege-escalation |

主域取五任务域之一（watch / work / risk / capability / platform），
按交付物最终被处置的页面归类；`domain` 与 `agent_refs` 是声明
字段，后端原样透传、不参与运行时决策，改动它们不改变行为。

## 文件与字段

后端按文件名加载本目录的 `.yaml` / `.yml`，`name` 必须与文件名
（去扩展名）一致：子代理 front matter 的 `bind_role`、会话里选的
角色名，都按这个名字查表，改名即断链。字段如下：

- `name`：角色名，与文件名一致（必填）。
- `description`：一句话职责，目录页与选角时展示（必填）。
- `domain`：主域声明，取值见上（可选）。
- `agent_refs`：对应子代理或编排者 id 列表（可选，声明用）。
- `user_prompt`：追加到会话的视角提示；空字符串表示不追加。
- `icon`：展示用图标（可选）。
- `tools`：工具白名单（可选，见下节）。
- `enabled`：`false` 时该预设不可选（必填）。

## 工具白名单

不写 `tools` 时，沿用 MCP 管理中已开启的全部工具；写了则只
放行列表内的工具。若要收窄，记得把落库与知识检索这三项留住，
否则结论无处沉淀：

```yaml
tools:
  - record_vulnerability
  - list_knowledge_risk_types
  - search_knowledge_base
```

技能包由会话内的 `skill` 工具按需加载，与预设无绑定关系。

## 新增预设

复制一份现有文件，改文件名与 `name`（保持一致），重写
`description` 与 `user_prompt`，并在 `agent_refs` 里填真实存在的
子代理 id。提示词里写清三件事即可：本预设看什么、交付长什么
样、什么情况下停下回报。范围纪律与各子代理一致：只对派单写明
的目标行动，越界或范围矛盾时停损，不自行扩大。
