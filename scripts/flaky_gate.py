#!/usr/bin/env python3
"""Flaky 隔离登记门禁（#816，返工 #834 与 flow-engine 定版统一）。

统一定版口径（#933 设计 2.6，#2392 f4 对齐）：存量 cap<=5、隔离期 <=7 天、
续期仅一次（renewals<=1 且须安全+测试双确认字段）、since<=today<expires、
登记须附同 SHA 间歇失败证据（evidence_url + intermittent=true，100% 稳定失败
是回归不许隔离）、安全/认证类测试禁止隔离（或须 security_approved_by）、
到期未处置 CI 直接红（恢复阻塞，不是只展示）。回门禁 = 修复 PR 同批删登记
+ 退出证据机械校验（validate_exit / exit-check）：连续 50 次通过，或全绿
满 3 天（green_until - green_since >= 3 天且窗口内失败数 = 0）；20 次不退出。
command 不得是 true/echo 等假跑命令。
主车道移出（#931 返工，代码评审阻塞 4）：登记不等于隔离——每条登记必须
main_lane_removed=true 且 main_lane_removal_ref 指向移出主车道的提交/PR
（skip/排除/分片移除均可，须可查），否则 registry 门禁红。只登记不移出
主车道时 flaky 仍挡门禁，禁止以登记冒充隔离。移出动作与登记同 PR 落地，
负责人=登记 owner，期限=expires（<=7 天）；退出隔离=根因修复后同批恢复
主车道 + 删登记 + 退出证据（连续 50 次通过或全绿满 3 天，validate_exit 机械校验）。
登记文件：.github/flaky-quarantine.json，格式 {"entries": [ {...}, ... ]}
退出证据文件同格式，条目含 id、consecutive_passes 和/或
green_since/green_until、failures_in_window。
"""
import json
import subprocess
import sys
from datetime import date

MAX_QUARANTINE_DAYS = 7
QUARANTINE_CAP = 5
MAX_RENEWALS = 1
EXIT_CONSECUTIVE_PASSES = 50
EXIT_GREEN_DAYS = 3
REQUIRED = ("id", "owner", "issue", "since", "expires", "reason", "command",
            "evidence_url", "category")
TRIVIAL_COMMANDS = {"true", "echo", "exit", ":"}
# 封闭枚举（#835 R4，与 flow-engine 同表）：归一化小写后不在表内直接拒绝，
# 'Security' 归一为 security 仍禁隔离，'authentication' 等同义词不映射、按未知拒绝。
CATEGORIES = {"general", "security", "auth", "ui", "integration", "unit", "performance"}
FORBIDDEN_CATEGORIES = {"security", "auth"}


def _is_trivial_wrapped(cmd):
    """bash -c true / sh -c 'exit 0' / python3 -c pass 等包装假跑（#843 Nit）。"""
    parts = [str(c) for c in cmd]
    head = parts[0].split("/")[-1] if parts else ""
    if head in ("bash", "sh", "zsh") and len(parts) >= 3 and parts[1] == "-c":
        body = parts[2].strip().strip(";").strip()
        return body in TRIVIAL_COMMANDS or body in ("exit 0", "true;true")
    if head.startswith("python") and len(parts) >= 3 and parts[1] == "-c":
        return parts[2].strip() in ("pass", "", "exit(0)", "sys.exit(0)")
    return False


def load(path):
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    entries = data.get("entries")
    if not isinstance(entries, list):
        raise ValueError("登记文件必须含 entries 数组")
    return entries


def validate_exit(evidence):
    """退出隔离机械校验（#933 2.6）：连续 50 次通过，或全绿满 3 天。

    evidence: {id, consecutive_passes?, green_since?, green_until?,
               failures_in_window?}。窗口内有失败、类型造假（bool 冒充
    int）、日期倒置一律拒绝；两条路径都不满足（含旧口径 20 次）拒绝。
    返回错误列表，空 = 可退出。
    """
    eid = evidence.get("id", "<missing id>")
    failures = evidence.get("failures_in_window", 0)
    if isinstance(failures, bool) or not isinstance(failures, int) or failures < 0:
        return [f"{eid}: failures_in_window 必须是非负整数"]
    if failures > 0:
        return [f"{eid}: 全绿窗口内有 {failures} 次失败，连续计数清零，不得退出隔离"]
    passes = evidence.get("consecutive_passes", 0)
    if isinstance(passes, bool) or not isinstance(passes, int) or passes < 0:
        return [f"{eid}: consecutive_passes 必须是非负整数"]
    if passes >= EXIT_CONSECUTIVE_PASSES:
        return []
    since, until = evidence.get("green_since"), evidence.get("green_until")
    if since or until:
        try:
            green_days = (date.fromisoformat(until) - date.fromisoformat(since)).days
        except (ValueError, TypeError):
            return [f"{eid}: green_since/green_until 必须是 YYYY-MM-DD"]
        if green_days >= EXIT_GREEN_DAYS:
            return []
        return [f"{eid}: 全绿 {green_days} 天未满 {EXIT_GREEN_DAYS} 天"
                f"（连续通过 {passes}/{EXIT_CONSECUTIVE_PASSES}），不得退出隔离"]
    return [f"{eid}: 连续通过 {passes} 次未满 {EXIT_CONSECUTIVE_PASSES} 次"
            f"且无满 {EXIT_GREEN_DAYS} 天全绿证据，不得退出隔离"]


def validate(entries, today=None):
    today = today or date.today()
    errors, seen = [], set()
    if len(entries) > QUARANTINE_CAP:
        errors.append(f"quarantine 存量 {len(entries)} 超上限 {QUARANTINE_CAP}，冻结新增先修存量")
    for e in entries:
        eid = e.get("id", "<missing id>")
        for field in REQUIRED:
            if not e.get(field):
                errors.append(f"{eid}: 缺字段 {field}")
        if eid in seen:
            errors.append(f"{eid}: id 重复")
        seen.add(eid)
        if e.get("exit_requested") is True:
            errors.extend(validate_exit(e))
        if e.get("intermittent") is not True:
            errors.append(f"{eid}: 须 intermittent=true 并附同 SHA 间歇失败证据（稳定失败是回归，不许隔离）")
        # 只登记不移出主车道 = 假隔离：flaky 仍在主车道挡门禁（#931 评审阻塞 4）
        if e.get("main_lane_removed") is not True or not e.get("main_lane_removal_ref"):
            errors.append(f"{eid}: 须 main_lane_removed=true 且 main_lane_removal_ref 指向移出主车道的提交/PR"
                          f"（只登记不移出主车道不算隔离，owner={e.get('owner')}）")
        category = e.get("category")
        norm_category = category.strip().lower() if isinstance(category, str) else ""
        if norm_category not in CATEGORIES:
            errors.append(f"{eid}: 未知类别 {category!r} 拒绝（封闭枚举 {sorted(CATEGORIES)}，同义词不映射）")
        elif norm_category in FORBIDDEN_CATEGORIES and not e.get("security_approved_by"):
            errors.append(f"{eid}: 安全/认证类测试禁止隔离（或须 security_approved_by）")
        renewals = e.get("renewals", 0)
        # bool 是 int 子类，True 不得冒充 renewals=1（#843 Nit）
        if isinstance(renewals, bool) or not isinstance(renewals, int) or renewals < 0 or renewals > MAX_RENEWALS:
            errors.append(f"{eid}: renewals 必须是 0..{MAX_RENEWALS}（续期仅一次）")
        elif renewals == 1 and not (e.get("renewal_approved_by_security")
                                    and e.get("renewal_approved_by_test")):
            errors.append(f"{eid}: 续期须安全+测试双确认字段")
        cmd = e.get("command")
        if not isinstance(cmd, list) or not cmd:
            errors.append(f"{eid}: command 必须是非空数组")
        elif str(cmd[0]).split("/")[-1] in TRIVIAL_COMMANDS or _is_trivial_wrapped(cmd):
            errors.append(f"{eid}: command 不得是 true/echo 等假跑命令（含 bash -c true / python3 -c pass 包装）")
        try:
            since = date.fromisoformat(e["since"])
            expires = date.fromisoformat(e["expires"])
        except (KeyError, ValueError, TypeError):
            errors.append(f"{eid}: since/expires 必须是 YYYY-MM-DD")
            continue
        if since > today:
            errors.append(f"{eid}: since {since} 在未来，不许预登记永久隔离")
        if expires <= today:
            errors.append(f"{eid}: 已于 {expires} 到期，必须立即修复回门禁或删除测试"
                          f"（owner={e.get('owner')}, issue={e.get('issue')}）")
        if (expires - since).days > MAX_QUARANTINE_DAYS:
            errors.append(f"{eid}: 隔离期 {(expires - since).days} 天超过上限 {MAX_QUARANTINE_DAYS} 天")
        if (expires - today).days > MAX_QUARANTINE_DAYS:
            errors.append(f"{eid}: 距到期 {(expires - today).days} 天超过上限 {MAX_QUARANTINE_DAYS} 天")
    return errors


def main(argv):
    if len(argv) != 3 or argv[1] not in ("check", "run", "exit-check"):
        print(__doc__)
        return 2
    entries = load(argv[2])
    if argv[1] == "exit-check":
        errors = [err for e in entries for err in validate_exit(e)]
        if errors:
            print("flaky 退出隔离不合格（gate 红）：")
            for err in errors:
                print(f"  - {err}")
            return 1
        print(f"flaky 退出隔离合格：{len(entries)} 条"
              f"（连续 {EXIT_CONSECUTIVE_PASSES} 次或全绿满 {EXIT_GREEN_DAYS} 天）")
        return 0
    errors = validate(entries)
    if errors:
        print("flaky 隔离登记不合格（到期/超期恢复阻塞，gate 红）：")
        for err in errors:
            print(f"  - {err}")
        return 1
    if argv[1] == "check":
        print(f"flaky 隔离登记合格：{len(entries)} 条在隔离（cap {QUARANTINE_CAP}，均未到期）")
        return 0
    # run：非门禁执行，逐条留痕；任一失败只报告不冒充绿（job 本身 continue-on-error）
    failed = 0
    for e in entries:
        print(f"[quarantine] {e['id']} owner={e['owner']} expires={e['expires']}: {' '.join(e['command'])}")
        rc = subprocess.run(e["command"]).returncode
        print(f"[quarantine] {e['id']} exit={rc}")
        failed += rc != 0
    print(f"隔离区共 {len(entries)} 条，失败 {failed} 条（非门禁，不计入绿）")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
