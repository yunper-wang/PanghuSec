#!/usr/bin/env python3
"""变更区域判定（#816，返工 #841 R3 / #843 T2）：ci-fast changes job 的唯一映射实现，可表驱动测试。

原则（fail-closed）：
- 每个非纯文档已知路径至少映射一个实质区域，否则按未知全跑——「已知前缀≠已映射」
  的零实质检查报绿（web/server.py、web/templates/*）由此关闭。
- 未知路径 / 空变更集 => 全部区域 true（保守全跑，绝不漏检）。
- 纯文档豁免锚定精确名/文档扩展名（T2）：docs/** 限 .md/.txt/.rst/.adoc，
  README/LICENSE/NOTICE 限精确名或文档扩展名（LICENSE-MIT 等无代码扩展名变体可）。
  代码扩展名（.py/.sh/.js/.rs 等）无论位于 docs/ 还是伪装 README/LICENSE/NOTICE 前缀，
  一律映射 security+flow，绝不豁免条件扫描。
- 豁免只豁免条件区域；密钥扫描（secret-scan）+ meta + flaky-registry 是无条件 job，
  文档改动照样扫密钥（#836 S2）。
输入：stdin 每行一个变更文件路径；输出 `area=true|false`（GITHUB_OUTPUT 格式）。
"""
import re
import sys

AREAS = ("rust", "frontend", "container", "proxy", "plugin", "security", "flow")

# 代码/可执行/配置扩展名：出现即非纯文档（docs/ 内、README 前缀伪装同样适用）
CODE_EXT = re.compile(
    r"\.(py|sh|bash|zsh|js|mjs|cjs|ts|tsx|jsx|rs|go|rb|php|java|kt|c|cc|cpp|h|hpp|"
    r"yml|yaml|toml|json|html|htm|css|scss|sql|pl|lua|r|swift|scala|groovy|ps1|bat|cmd|exe|dll|so|dylib)$",
    re.IGNORECASE)

# 纯文档豁免（锚定，T2）：docs/ 下文档扩展名；根目录 README/LICENSE/NOTICE 精确名
# 或带文档扩展名；LICENSE-MIT/LICENSE-APACHE-2.0/NOTICE.txt 等变体（无代码扩展名）。
DOCS_EXEMPT = re.compile(
    r"^(docs/.+\.(md|txt|rst|adoc)"
    r"|README(\.(md|txt|rst|adoc))?"
    r"|(LICENSE|NOTICE)(-[A-Za-z0-9][A-Za-z0-9.\-]*)?(\.(md|txt|rst|adoc))?)$",
    re.IGNORECASE)

# 伪装文档的可执行文件：docs/ 内代码扩展名，或 README/LICENSE/NOTICE 前缀 + 代码扩展名
DISGUISED_CODE = re.compile(r"^(docs/|README|LICENSE|NOTICE)", re.IGNORECASE)

KNOWN = re.compile(
    r"^(rust/|web/|run\.sh|upgrade\.sh|Dockerfile|\.dockerignore|docker/|docker-compose\.yml|"
    r"tools/|scripts/|plugins/|agents/|roles/|skills/|mcp-servers/|knowledge_base/|"
    r"config\.example\.yaml|requirements\.txt|\.github/|flow-809/|tests/)")

AREA_PATTERNS = {
    "rust": r"^(rust/|run\.sh|upgrade\.sh|Dockerfile|docker/|docker-compose\.yml|\.github/)",
    "frontend": r"^(web/frontend/|web/static/app/|web/static/i18n/|\.github/)",
    # web/ 全量进 container：web 后端/模板改动至少跑容器配置+docker-slim 构建（R3）
    "container": r"^(run\.sh|upgrade\.sh|Dockerfile|\.dockerignore|docker/|docker-compose\.yml|"
                 r"rust/|web/|agents/|roles/|skills/|tools/|knowledge_base/|mcp-servers/|"
                 r"config\.example\.yaml|requirements\.txt|\.github/)",
    "proxy": r"^(tools/http-framework-test\.yaml|scripts/test_http_proxy_pool\.py|requirements\.txt|\.github/)",
    "plugin": r"^(plugins/|scripts/test-plugin-auth\.sh|\.github/)",
    # web/ 全量进 security：后端代码同样过 SCA/静态扫描（密钥扫描另为无条件 job，S2）
    "security": r"^(rust/|web/|scripts/|requirements\.txt|Dockerfile|docker/|\.github/|"
                r"config\.example\.yaml|plugins/|mcp-servers/|tools/|agents/|roles/|skills/|"
                r"knowledge_base/|flow-809/|tests/)",
    "flow": r"^(scripts/|tests/|flow-809/|\.github/)",
}
_COMPILED = {k: re.compile(v) for k, v in AREA_PATTERNS.items()}


def is_docs_exempt(path):
    """纯文档才豁免：锚定名/扩展名且无代码扩展名（LICENSE-MIT.py 不豁免）。"""
    return bool(DOCS_EXEMPT.match(path)) and not CODE_EXT.search(path)


def is_disguised_code(path):
    """docs/ 或 README/LICENSE/NOTICE 前缀下的代码扩展名文件（T2 伪装面）。"""
    return bool(DISGUISED_CODE.match(path)) and bool(CODE_EXT.search(path)) \
        and not is_docs_exempt(path)


def is_known(path):
    return is_docs_exempt(path) or is_disguised_code(path) or bool(KNOWN.match(path))


def detect(files):
    """files: 变更路径列表 -> {area: bool}。未知/空 => 全 True。"""
    files = [f.strip() for f in files if f and f.strip()]
    if not files or any(not is_known(f) for f in files):
        return {a: True for a in AREAS}
    result = {a: any(_COMPILED[a].match(f) for f in files) for a in AREAS}
    # 伪装代码文件至少 security+flow（SAST/SCA+流程门禁自测），不许零条件扫描
    if any(is_disguised_code(f) for f in files):
        result["security"] = True
        result["flow"] = True
    return result


def main():
    files = sys.stdin.read().splitlines()
    result = detect(files)
    unknown = [f for f in files if f.strip() and not is_known(f.strip())]
    if unknown:
        print(f"未知路径，保守全跑: {unknown}", file=sys.stderr)
    if not [f for f in files if f.strip()]:
        print("变更集为空，保守全跑", file=sys.stderr)
    for area in AREAS:
        print(f"{area}={'true' if result[area] else 'false'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
