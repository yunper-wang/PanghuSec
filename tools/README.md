# PanghuSec 工具定义说明

`tools/` 下每个 `.yaml` 文件定义一个可被 Agent 调用的工具：它叫什么、
实际跑哪条命令、接受哪些参数、以及怎样向模型解释自己。服务启动时
扫描本目录加载全部定义；某个文件写错只会让该工具被跳过并在日志里
留警告，不影响其他工具。新增或修改定义后重启服务生效。

当前目录里有多少工具、以哪些为准，直接看文件列表；某个工具是否
对外可用，看它自己的 `enabled` 字段，不要以本文的举例为准。

## 一个定义长什么样

```yaml
name: "dirsearch"
command: "dirsearch"
enabled: true
short_description: "用字典逐个试探站点路径，找出没挂在导航上的目录与文件"
description: |
  dirsearch 拿一份路径字典对目标站点逐条发请求，靠状态码和响应特征
  判断哪些目录/文件真实存在……（用途、适用场景、输出要点、注意事项）
parameters:
  - name: "url"
    type: "string"
    description: "目标URL"
    required: true
    flag: "-u"
    format: "flag"
  - name: "threads"
    type: "int"
    description: "线程数"
    required: false
    flag: "-t"
    format: "flag"
    default: 30
  - name: "additional_args"
    type: "string"
    description: "透传给 dirsearch 的其余选项，如 `-x 404,403` 排除状态码。"
    required: false
    format: "positional"
```

顶层字段：

| 字段 | 必填 | 说明 |
|------|------|------|
| `name` | 是 | 工具唯一标识，小写字母、数字、短横线或下划线；改名等于换了一个工具 |
| `command` | 是 | 真正执行的命令名（需在 PATH 中）或绝对路径 |
| `args` | 否 | 固定前缀参数，拼在命令名之后、运行时参数之前，常用于固定子命令（如 `dalfox url`、`spectral lint`） |
| `enabled` | 是 | `false` 时不注册、不出现在工具列表；高风险或需先部署依赖的工具默认关 |
| `short_description` | 否 | 一句话摘要，进工具列表；缺失时取 `description` 开头 |
| `description` | 是 | 完整说明，支持多行 Markdown |
| `parameters` | 否 | 运行时参数清单，见下节 |

## 描述怎么写

`short_description` 控制在一句话：说清这个工具干什么，最好带上它
区别于同类工具的那一点。工具列表里每个工具都占模型上下文，
写长了是全体工具一起买单。

`description` 建议按四件事组织，顺序可调，缺一不可的是第一件：

1. **用途与原理**：输入什么、怎么工作、产出什么；
2. **适用场景**：什么时候该选它，什么时候该选别的工具；
3. **输出要点**：结果长什么样、哪些字段最值得看、什么情况算无结果；
4. **注意事项**：授权边界、流量/噪声、凭据要求、是否默认预装、
   已知的参数映射限制。

写描述时以当前执行器与镜像的真实情况为准：工具没预装就明说，
参数当前不生效就明说，不要把上游工具官网的功能清单抄进来充数。

## 参数定义

每个参数包含：`name`（参数名）、`type`（`string`/`int`/`bool`/`array`）、
`description`、`required`、`default`、`flag`、`position`、`format`
（`flag`/`positional`/`combined`/`template`）、`template`、`options`
（枚举可选值）。未声明的参数一律被拒绝，调用方不能临时发明参数名。

拼命令行的规则（与执行器实现一致）：

1. `command` + 固定 `args` 打头；
2. `position: 0` 的位置参数紧随其后，兼容「子命令 + 选项」式 CLI；
3. 其余带 `flag` 的参数按声明顺序拼入；
4. `position: 1、2、…` 的位置参数依次补上；
5. `additional_args` 拆词后追加到最末尾。

各 `format` 的拼法：

- `flag`：`--flag value`；无 `flag` 时只拼值本身；
- `combined`：`--flag=value` 单个 token；
- `positional`：裸值，按 `position` 排序；
- `template`：按 `template` 模板渲染（`{flag}`/`{value}`/`{name}`
  占位），渲染后拆词；值含空白或 shell 元字符会被拒绝。

几条容易踩的语义：

- **默认值必拼**：声明了 `default` 的参数，调用方不传也会把默认值
  拼进命令行。默认值因此必须是「不传时也安全且正确」的值，
  而不是占位符。
- **bool 只拼 flag**：值为真时只加入 `flag` 本身，不带值；为假时
  什么都不加。需要 `-o key=value` 这类带值的开关时，用 `string`
  类型加默认值表达，不要把空格写进 bool 的 `flag`（flag 按单个
  token 推送，含空格必然失效）。
- **array 逗号连接**：数组值拼成 `a,b,c` 一个字符串。
- **options 是硬约束**：声明了 `options` 的参数，值不在列表内
  直接报错；以 `-` 开头的值同样会被拦下，防止把参数值伪装成新选项。

## additional_args 与 scan_type

`additional_args` 是留给高级选项的透传口：字符串按 shell 规则拆词
后追加到命令末尾。它只在定义里显式声明了才可用，且执行器会逐词
拦截脚本执行/写文件/命令执行类危险选项（如 `--script`、`-o`、
`--output`、`-e`、`--exec`、`--command` 及其等号形式）。写参数
描述举例时避开这些选项，免得示例本身被拒。

`scan_type` 是个别工具用来覆盖默认扫描方式的特殊参数（如 nmap）；
无枚举声明时只接受单个安全 token。普通工具不要新增这两个名字之外的
特殊参数；尤其注意参数名 `action` 当前被执行器按特殊参数处理、
不会拼进命令行，新定义不要用这个名字承载子命令。

## 新增一个工具

1. 在本目录建 `<name>.yaml`，按上文结构填写；参数只声明常用项，
   其余靠 `additional_args` 透传。
2. `description` 按「用途/场景/输出/注意事项」写，`short_description`
   一句话。
3. 默认值逐项自问：不传时拼上它，命令还安全、还正确吗？
   高噪声、高权限、需凭据或需外部服务的工具，`enabled` 先设 `false`，
   在描述里写清启用前置条件。
4. 提交前做两道本地检查：YAML 能解析、字段齐全。

```bash
python3 - <<'PY'
import glob, yaml
for f in sorted(glob.glob('tools/*.yaml')):
    d = yaml.safe_load(open(f, encoding='utf-8'))
    assert d.get('name') and d.get('command') and 'enabled' in d, f
print('ok')
PY
```

5. 重启服务后确认工具出现在列表中，再用一个无害目标试跑一次，
   核对实际拼出的命令行与预期一致。

## 禁用与下线

把 `enabled` 改为 `false` 即下线：定义保留、随时可恢复，适合
「暂时不让模型调用」的场景。彻底删除文件也可以，但会丢失参数
映射的历史，优先用禁用。

## 运行时注意

- 单次工具执行有超时上限，由配置 `agent.tool_timeout_minutes`
  控制（代码默认 60 分钟）；长时间扫描请在工具参数里自带限时/限速，
  不要指望超时兜底，更不要把上限改成不限制。
- 工具进程以服务进程的权限运行，`exec`、`execute-python-script`
  这类通用执行工具等同于本机 shell，只应在受控环境启用。
- 多数扫描类工具会向目标产生真实流量。描述里写清授权边界，
  调用方也只应对授权范围内的目标使用。
- 定义里不要写死密钥。需要 API Key 的工具从环境变量读取，
  并在描述中注明变量名。

## 常见问题

**工具没出现在列表里？** 依次查：`enabled` 是否为 `true`、
YAML 是否能解析、必填字段是否齐全、服务是否已重启、日志里
有没有该文件的加载警告。

**调用报 command not found？** 定义存在不等于二进制已装。
精简镜像只预装一部分工具，其余需自行安装或换用已装的同类工具；
各工具描述的注意事项里标注了预装情况。

**参数传了却没生效？** 对照上文拼行规则检查：`position`/`flag`/
`format` 是否写对、默认值是否覆盖了预期、参数名是否撞上
`additional_args`/`scan_type`/`action` 三个特殊名。

**想传多个值怎么办？** 数组类型会自动逗号连接；需要多个独立
选项时用 `additional_args`，注意危险选项黑名单。
