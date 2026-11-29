"""Each chat endpoint starts vLLM with tool and reasoning parsers for its model family."""
from __future__ import annotations

import pytest

from modal_apps import vllm_apps


@pytest.mark.parametrize(("serve", "tool_parser", "reasoning_parser"), [
    ("serve_creative", "gemma4", "gemma4"),
    ("serve_coding", "qwen3_coder", "qwen3"),
    ("serve_hard", "qwen3_coder", "qwen3"),
])
def test_serve_enables_tool_calls(monkeypatch, serve, tool_parser, reasoning_parser):
    launched = []
    monkeypatch.setenv("LLM_API_KEY", "test-key")
    monkeypatch.setattr(vllm_apps.subprocess, "Popen", launched.append)

    getattr(vllm_apps, serve).local()

    cmd, = launched
    assert "--enable-auto-tool-choice" in cmd
    assert cmd[cmd.index("--tool-call-parser") + 1] == tool_parser
    assert cmd[cmd.index("--reasoning-parser") + 1] == reasoning_parser
