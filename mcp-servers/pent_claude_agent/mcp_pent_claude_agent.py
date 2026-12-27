#!/usr/bin/env python3
"""PanghuSec pentest-agent MCP server.

Exposes a Claude-backed penetration-testing engineer as MCP tools over stdio
(JSON-RPC 2.0, newline-delimited). Each task tool builds one prompt, runs a
single agent session with the options from the YAML config next to this file
(overridable with ``--config`` or ``PENT_CLAUDE_AGENT_CONFIG``), and returns
the agent's final text. Tasks run one at a time; ``pent_claude_status``
reports the most recent run without starting the agent.

Dependencies: ``claude-agent-sdk`` for execution and ``pyyaml`` for the
config file. Both are imported lazily, so the server still starts, lists its
tools, and answers status when they are absent; task tools then return an
explanatory message instead of crashing the transport.

Authorized testing only: keep targets inside the agreed scope.
"""

from __future__ import annotations

import argparse
import asyncio
import copy
import json
import os
import sys
import threading
from typing import Any, Callable

SERVER_NAME = "pent-claude-agent"
SERVER_VERSION = "1.0.0"
DEFAULT_PROTOCOL_VERSION = "2024-11-05"
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(os.path.dirname(SCRIPT_DIR))
DEFAULT_CONFIG_PATH = os.path.join(SCRIPT_DIR, "pent_claude_agent_config.yaml")
CONFIG_ENV_VAR = "PENT_CLAUDE_AGENT_CONFIG"
STATUS_PREVIEW_CHARS = 200

try:  # optional at transport level; required to actually run tasks
    from claude_agent_sdk import ClaudeAgentOptions, query

    SDK_AVAILABLE = True
except ImportError:  # pragma: no cover - depends on environment
    ClaudeAgentOptions = None  # type: ignore[assignment]
    query = None  # type: ignore[assignment]
    SDK_AVAILABLE = False

try:
    import yaml

    YAML_AVAILABLE = True
except ImportError:  # pragma: no cover - depends on environment
    yaml = None  # type: ignore[assignment]
    YAML_AVAILABLE = False


# --------------------------------------------------------------------------
# Configuration
# --------------------------------------------------------------------------

def _default_config() -> dict[str, Any]:
    return {
        "cwd": PROJECT_ROOT,
        "allowed_tools": ["Read", "Write", "Bash", "Grep", "Glob"],
        "disallowed_tools": [],
        "mcp_servers": {},
        "env": {
            "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
            "DISABLE_TELEMETRY": "1",
            "DISABLE_ERROR_REPORTING": "1",
            "DISABLE_BUG_COMMAND": "1",
        },
        "system_prompt": (
            "你是一名渗透测试工程师，在已授权的测试范围内工作。"
            "根据任务进行信息收集、安全测试与漏洞分析，按步骤执行，"
            "输出清晰、可复现的结果，并注明证据与修复建议。"
            "目标或范围不明确时先说明假设，不要扩大到未授权目标。"
        ),
        "setting_sources": ["user", "project"],
    }


def _deep_merge(base: dict[str, Any], override: dict[str, Any]) -> dict[str, Any]:
    merged = copy.deepcopy(base)
    for key, value in override.items():
        if isinstance(merged.get(key), dict) and isinstance(value, dict):
            merged[key] = _deep_merge(merged[key], value)
        else:
            merged[key] = copy.deepcopy(value)
    return merged


def load_config(config_path: str | None) -> dict[str, Any]:
    """Defaults overlaid with the YAML file; unreadable files keep defaults."""
    config = _default_config()
    path = config_path or os.environ.get(CONFIG_ENV_VAR) or DEFAULT_CONFIG_PATH
    if not YAML_AVAILABLE or not os.path.isfile(path):
        return config
    try:
        with open(path, encoding="utf-8") as handle:
            user_config = yaml.safe_load(handle) or {}
    except Exception:
        return config
    if isinstance(user_config, dict):
        config = _deep_merge(config, user_config)
    return config


def _expand_placeholders(value: Any) -> Any:
    """Expand ${PROJECT_ROOT} / ${SCRIPT_DIR} in strings, lists, and dicts."""
    if isinstance(value, str):
        return value.replace("${PROJECT_ROOT}", PROJECT_ROOT).replace(
            "${SCRIPT_DIR}", SCRIPT_DIR
        )
    if isinstance(value, list):
        return [_expand_placeholders(item) for item in value]
    if isinstance(value, dict):
        return {key: _expand_placeholders(item) for key, item in value.items()}
    return value


def build_agent_options(config: dict[str, Any]) -> Any:
    """Translate the merged config into ClaudeAgentOptions (SDK required)."""
    env = dict(os.environ)
    env.update({str(k): str(v) for k, v in (config.get("env") or {}).items()})
    return ClaudeAgentOptions(
        cwd=_expand_placeholders(str(config.get("cwd") or PROJECT_ROOT)),
        allowed_tools=list(config.get("allowed_tools") or []),
        disallowed_tools=list(config.get("disallowed_tools") or []),
        mcp_servers=_expand_placeholders(config.get("mcp_servers") or {}),
        env=env,
        system_prompt=config.get("system_prompt"),
        setting_sources=config.get("setting_sources", ["user", "project"]),
    )


# --------------------------------------------------------------------------
# Agent runner (serialized; keeps last-run bookkeeping for status)
# --------------------------------------------------------------------------

class PentAgentRunner:
    def __init__(self, config_path: str | None = None) -> None:
        self.config_path = config_path
        self._lock = threading.Lock()
        self.task_count = 0
        self.last_task: str | None = None
        self.last_result: str | None = None

    def run(self, prompt: str) -> str:
        with self._lock:
            self.task_count += 1
            self.last_task = prompt
            if not SDK_AVAILABLE:
                self.last_result = (
                    "错误：未安装 claude-agent-sdk，无法执行任务。"
                    "请在运行本服务的 Python 环境中安装：pip install claude-agent-sdk"
                )
                return self.last_result
            try:
                options = build_agent_options(load_config(self.config_path))
                messages = asyncio.run(self._collect(prompt, options))
            except Exception as exc:
                self.last_result = f"Agent 执行异常: {exc}"
                return self.last_result
            self.last_result = _extract_final_text(messages)
            return self.last_result

    @staticmethod
    async def _collect(prompt: str, options: Any) -> list[Any]:
        return [message async for message in query(prompt=prompt, options=options)]

    def status_text(self) -> str:
        result = self.last_result or "-"
        if len(result) > STATUS_PREVIEW_CHARS:
            result = result[:STATUS_PREVIEW_CHARS] + "..."
        task = self.last_task or "-"
        if len(task) > STATUS_PREVIEW_CHARS:
            task = task[:STATUS_PREVIEW_CHARS] + "..."
        return "\n".join(
            [
                f"任务执行次数: {self.task_count}",
                f"最近任务: {task}",
                f"最近结果摘要: {result}",
                f"Claude SDK 可用: {SDK_AVAILABLE}",
                f"PyYAML 可用: {YAML_AVAILABLE}",
                f"配置文件: {self.config_path or os.environ.get(CONFIG_ENV_VAR) or DEFAULT_CONFIG_PATH}",
            ]
        )


def _extract_final_text(messages: list[Any]) -> str:
    """Prefer the last result message; fall back to trailing text blocks."""
    if not messages:
        return "(无输出)"
    for message in reversed(messages):
        result = getattr(message, "result", None)
        if isinstance(result, str) and result.strip():
            return result
    for message in reversed(messages):
        content = getattr(message, "content", None)
        if isinstance(content, str) and content.strip():
            return content
        if isinstance(content, list):
            parts = [
                block.text
                for block in content
                if isinstance(getattr(block, "text", None), str) and block.text.strip()
            ]
            if parts:
                return "\n".join(parts)
    return "(无输出)"


RUNNER = PentAgentRunner()


# --------------------------------------------------------------------------
# Tool surface (names and parameters are the public contract)
# --------------------------------------------------------------------------

def _require_text(args: dict[str, Any], field: str) -> str | None:
    value = args.get(field)
    return value.strip() if isinstance(value, str) and value.strip() else None


def _tool_run_pentest_task(args: dict[str, Any]) -> str:
    task = _require_text(args, "task")
    return RUNNER.run(task) if task else "task 需为非空字符串。"


def _tool_analyze_vulnerability(args: dict[str, Any]) -> str:
    info = _require_text(args, "vuln_info")
    if not info:
        return "vuln_info 需为非空字符串。"
    return RUNNER.run(
        "请分析以下漏洞信息，给出风险等级、影响范围、利用前提与修复建议，"
        f"并区分已证实事实与推测：\n\n{info}"
    )


def _tool_execute(args: dict[str, Any]) -> str:
    task = _require_text(args, "task")
    return RUNNER.run(task) if task else "task 需为非空字符串。"


def _tool_diagnose(args: dict[str, Any]) -> str:
    target = _require_text(args, "target")
    if not target:
        return "target 需为非空字符串。"
    return RUNNER.run(
        f"请对以下已授权目标做初步安全诊断：{target}\n\n"
        "覆盖可达性、开放服务与常见漏洞面，列出证据和下一步建议，"
        "不要对范围外目标发起测试。"
    )


def _string_schema(field: str, description: str) -> dict[str, Any]:
    return {
        "type": "object",
        "properties": {field: {"type": "string", "description": description}},
        "required": [field],
    }


TOOLS: list[dict[str, Any]] = [
    {
        "name": "pent_claude_run_pentest_task",
        "description": "执行渗透测试任务：内部 Agent 独立完成信息收集、漏洞探测等并返回结果。",
        "inputSchema": _string_schema("task", "渗透测试任务描述（含已授权目标与范围）"),
        "handler": _tool_run_pentest_task,
    },
    {
        "name": "pent_claude_analyze_vulnerability",
        "description": "分析漏洞信息（描述、PoC、影响范围），给出风险评级与修复建议。",
        "inputSchema": _string_schema("vuln_info", "漏洞信息"),
        "handler": _tool_analyze_vulnerability,
    },
    {
        "name": "pent_agent_execute",
        "description": "通用任务执行入口，Agent 按任务内容自行选择工具与方法。",
        "inputSchema": _string_schema("task", "任务描述"),
        "handler": _tool_execute,
    },
    {
        "name": "pent_agent_diagnose",
        "description": "对已授权目标（URL、IP、域名）做初步安全诊断与评估。",
        "inputSchema": _string_schema("target", "目标 URL、IP 或域名"),
        "handler": _tool_diagnose,
    },
    {
        "name": "pent_claude_status",
        "description": "查看运行状态：执行次数、最近任务与结果摘要、SDK/配置可用性。",
        "inputSchema": {"type": "object", "properties": {}},
        "handler": lambda args: RUNNER.status_text(),
    },
]


# --------------------------------------------------------------------------
# Minimal MCP stdio transport (JSON-RPC 2.0, one message per line)
# --------------------------------------------------------------------------

class StdioMcpServer:
    """Dispatches initialize / ping / tools/list / tools/call.

    Each request runs on its own thread so status stays answerable while a
    task is executing; agent tasks themselves are serialized by the runner.
    Replies are serialized with a write lock and carry the request id.
    """

    def __init__(self, name: str, version: str, instructions: str, tools: list[dict[str, Any]]):
        self._name = name
        self._version = version
        self._instructions = instructions
        self._tools = {tool["name"]: tool for tool in tools}
        self._write_lock = threading.Lock()

    def serve(self) -> None:
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                message = json.loads(line)
            except json.JSONDecodeError:
                self._reply_error(None, -32700, "Parse error")
                continue
            if not isinstance(message, dict):
                self._reply_error(None, -32600, "Invalid Request")
                continue
            if "id" not in message:  # notification: never answered
                continue
            threading.Thread(target=self._dispatch, args=(message,), daemon=True).start()

    def _dispatch(self, message: dict[str, Any]) -> None:
        request_id = message.get("id")
        method = message.get("method")
        params = message.get("params") or {}
        if not isinstance(params, dict):
            self._reply_error(request_id, -32602, "Invalid params")
            return
        if method == "initialize":
            requested = params.get("protocolVersion")
            self._reply(request_id, {
                "protocolVersion": requested if isinstance(requested, str) else DEFAULT_PROTOCOL_VERSION,
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": {"name": self._name, "version": self._version},
                "instructions": self._instructions,
            })
        elif method == "ping":
            self._reply(request_id, {})
        elif method == "tools/list":
            self._reply(request_id, {"tools": [
                {key: tool[key] for key in ("name", "description", "inputSchema")}
                for tool in self._tools.values()
            ]})
        elif method == "tools/call":
            self._call_tool(request_id, params)
        else:
            self._reply_error(request_id, -32601, f"Method not found: {method}")

    def _call_tool(self, request_id: Any, params: dict[str, Any]) -> None:
        tool = self._tools.get(params.get("name"))
        if tool is None:
            self._reply_error(request_id, -32602, f"Unknown tool: {params.get('name')}")
            return
        arguments = params.get("arguments") or {}
        if not isinstance(arguments, dict):
            self._reply_error(request_id, -32602, "arguments must be an object")
            return
        handler: Callable[[dict[str, Any]], str] = tool["handler"]
        try:
            text = handler(arguments)
            is_error = False
        except Exception as exc:  # surfaced to the client, never to stdout raw
            text, is_error = f"工具执行异常: {exc}", True
        self._reply(request_id, {
            "content": [{"type": "text", "text": text}],
            "isError": is_error,
        })

    def _reply(self, request_id: Any, result: dict[str, Any]) -> None:
        self._write({"jsonrpc": "2.0", "id": request_id, "result": result})

    def _reply_error(self, request_id: Any, code: int, message: str) -> None:
        self._write({"jsonrpc": "2.0", "id": request_id,
                     "error": {"code": code, "message": message}})

    def _write(self, payload: dict[str, Any]) -> None:
        with self._write_lock:
            sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
            sys.stdout.flush()


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="PanghuSec pentest-agent MCP server")
    parser.add_argument(
        "--config",
        default=None,
        help=f"Path to the agent config YAML (env: {CONFIG_ENV_VAR})",
    )
    args, _unknown = parser.parse_known_args(argv)
    if args.config:
        RUNNER.config_path = args.config
    StdioMcpServer(
        name=SERVER_NAME,
        version=SERVER_VERSION,
        instructions="渗透测试工程师 MCP：接收已授权范围内的任务，内部 Agent 独立执行并返回结果。",
        tools=TOOLS,
    ).serve()


if __name__ == "__main__":
    main()
