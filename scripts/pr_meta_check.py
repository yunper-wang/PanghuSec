#!/usr/bin/env python3
"""L0 meta 门禁（#813 L0 / #818 B4）：PR 描述五段 + 关联需求校验。

环境变量：PR_BODY（pull_request 事件正文；push 事件为空则跳过并留痕）、
PR_TITLE。缺段/无关联需求号 (#NNN) 即红。大小/行数校验由空间 presubmit
（flow-engine validateSmallPR，服务端 diff）负责，本脚本不自报行数。
"""
import os
import re
import sys

SECTIONS = {
    "why": ("为什么", "why"),
    "what": ("改了什么", "做了什么", "what"),  # #2271: 影子 PR #3 用「做了什么」，同义段名不得误红
    "verify": ("怎么验证", "verify", "验证"),
    "issue": ("关联需求", "issue", "关联"),
    "risk_rollback": ("风险", "回滚", "risk", "rollback"),
}


def check(body, title=""):
    errors = []
    text = f"{title}\n{body or ''}"
    for name, keywords in SECTIONS.items():
        if not any(k.lower() in text.lower() for k in keywords):
            errors.append(f"PR 描述缺「{name}」段（为什么/改了什么或做了什么/怎么验证/关联需求/风险与回滚）")
    if not re.search(r"#\d+", text):
        errors.append("PR 描述缺关联需求号（#NNN）")
    return errors


def main():
    if os.environ.get("GITHUB_EVENT_NAME") != "pull_request":
        print("非 pull_request 事件，L0 meta 描述校验跳过并留痕")
        return 0
    errors = check(os.environ.get("PR_BODY", ""), os.environ.get("PR_TITLE", ""))
    if errors:
        for e in errors:
            print(f"::error::{e}")
        return 1
    print("L0 meta 通过：描述五段齐全且有关联需求号")
    return 0


if __name__ == "__main__":
    sys.exit(main())
