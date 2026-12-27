#!/usr/bin/env bash
# 演示包只读自检：打印运行环境，并核对包内八个文件是否齐全。
# 不写文件、不改配置、不联网；缺文件时以非零状态退出。
set -u

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
package_dir=$(dirname -- "$script_dir")

echo "技能包自检：panghusec-agent-demo"
echo "系统：$(uname -s 2>/dev/null || echo 未知) / $(uname -m 2>/dev/null || echo 未知)"
echo "包目录：$package_dir"

missing=0
for rel in \
  SKILL.md \
  FORMS.md \
  REFERENCE.md \
  references/citations.md \
  assets/README.txt \
  scripts/check-env.sh \
  scripts/payloads.txt \
  scripts/report-snippet.json
do
  if [ -f "$package_dir/$rel" ]; then
    echo "  齐全  $rel"
  else
    echo "  缺失  $rel"
    missing=$((missing + 1))
  fi
done

if [ "$missing" -eq 0 ]; then
  echo "结论：八个文件齐全"
  exit 0
fi
echo "结论：缺失 $missing 个文件"
exit 1
