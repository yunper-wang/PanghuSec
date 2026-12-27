# 引用写法（演示包配套）

本文件演示 `references/` 子目录的两种引用：
包内回链与包外链接。两者都要不断链——
包内路径必须真实存在，外链必须写全地址。

## 包内回链

- 主说明与判定口径：`SKILL.md`
- 授权与验收检查表：`FORMS.md`
- 接口参数与配置键：`REFERENCE.md`
- 占位资源说明：`assets/README.txt`
- 自检脚本与探针清单：`scripts/check-env.sh`、
  `scripts/payloads.txt`
- 发现条目样例：`scripts/report-snippet.json`

回链一律写包内相对路径，不写本机绝对路径，
这样包被搬到任何技能目录下引用都不失效。
取数验证方式：对上面每个路径各发一次
`resource_path` 请求，返回原文即为不断链。

## 包外链接

外链只作格式示例，引用时注明出处与用途，
不把外部页面内容整段搬进包内：

- [OWASP Web 安全测试指南](https://owasp.org/www-project-web-security-testing-guide/)
  ——测试方法论的公开参考，冒烟本身不依赖它。
