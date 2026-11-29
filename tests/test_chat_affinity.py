"""Consecutive chat turns stay on one account so only one GPU cold-starts."""
from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock

import httpx
import pytest

from studio_backend import main
from studio_backend.modal_bridge import ModalBridge
from tests.test_api_and_catalog import _stub_account, client  # noqa: F401 - fixture

FIRST, SECOND = "account-a", "account-b"


@pytest.fixture
def fleet(client, monkeypatch):  # noqa: F811 - pytest injects the fixture
    bridge, router = client.app.state.bridge, client.app.state.router
    credit = {FIRST: 20.0, SECOND: 10.0}
    calls: list[str] = []

    async def snapshot(profile):
        status = _stub_account(profile)
        status.reported_remaining_usd = status.effective_remaining_usd = credit.get(profile, 0.0)
        status.compute_spent_usd = 30.0 - status.reported_remaining_usd
        return status

    original = bridge.stream_vllm_chat

    async def upstream(profile, model, payload):
        calls.append(profile)
        async for chunk in original(profile, model, payload):
            yield chunk

    monkeypatch.setattr(bridge, "fetch_account_snapshot", snapshot)
    monkeypatch.setattr(bridge, "stream_vllm_chat", upstream)

    def ask(model="uncensored-coding", **extra):
        client.portal.call(router.refresh_snapshots, True)
        return client.post("/v1/chat/completions", json={
            "model": model, "messages": [{"role": "user", "content": "hi"}], **extra,
        })

    return ask, credit, calls


def test_next_turn_reuses_account_after_ranking_changes(fleet):
    ask, credit, calls = fleet
    assert ask().status_code == 200
    credit.update({FIRST: 10.0, SECOND: 20.0})
    assert ask().status_code == 200
    assert calls == [FIRST, FIRST]


def test_affinity_is_per_model(fleet):
    ask, credit, calls = fleet
    ask("uncensored-coding")
    credit.update({FIRST: 10.0, SECOND: 20.0})
    ask("uncensored-hard")
    assert calls == [FIRST, SECOND]


def test_affinity_expires(fleet, monkeypatch):
    ask, credit, calls = fleet
    clock = [1000.0]
    monkeypatch.setattr(main, "_affinity_clock", lambda: clock[0])
    ask()
    credit.update({FIRST: 10.0, SECOND: 20.0})
    clock[0] += main.CHAT_AFFINITY_SECS + 1
    ask()
    assert calls == [FIRST, SECOND]


def test_drained_account_falls_over(fleet):
    ask, credit, calls = fleet
    ask()
    credit.update({FIRST: 0.0, SECOND: 20.0})
    assert ask().status_code == 200
    assert calls == [FIRST, SECOND]


def test_explicit_pin_wins(fleet):
    ask, _, calls = fleet
    ask()
    ask(pin_account=SECOND)
    assert calls == [FIRST, SECOND]


def _failing(status):
    async def upstream(profile, model, payload):
        request = httpx.Request("POST", "https://modal.test/v1/chat/completions")
        response = httpx.Response(status, request=request, json={"error": {"message": "maximum context length"}})
        raise httpx.HTTPStatusError("upstream", request=request, response=response)
        yield b""

    return upstream


@pytest.mark.parametrize("stream", [False, True])
def test_failing_account_is_skipped_on_next_turn(fleet, client, monkeypatch, stream):  # noqa: F811
    ask, _, calls = fleet
    bridge = client.app.state.bridge
    working = bridge.stream_vllm_chat
    monkeypatch.setattr(bridge, "stream_vllm_chat", _failing(503))
    assert ask(stream=stream).status_code == 502
    monkeypatch.setattr(bridge, "stream_vllm_chat", working)
    ask()
    assert calls == [SECOND]


@pytest.mark.parametrize("stream", [False, True])
def test_rejected_request_reports_status_and_keeps_account(fleet, client, monkeypatch, stream):  # noqa: F811
    ask, credit, calls = fleet
    bridge = client.app.state.bridge
    working = bridge.stream_vllm_chat
    ask()
    monkeypatch.setattr(bridge, "stream_vllm_chat", _failing(400))
    rejected = ask(stream=stream)
    assert rejected.status_code == 400
    assert rejected.json() == {"error": {"message": "maximum context length"}}
    monkeypatch.setattr(bridge, "stream_vllm_chat", working)
    credit.update({FIRST: 10.0, SECOND: 20.0})
    ask()
    assert calls == [FIRST, FIRST]


async def test_bridge_keeps_upstream_error_body(monkeypatch, tmp_path):
    bridge = ModalBridge(env_path=str(tmp_path / "missing.env"))
    bridge._web_url = AsyncMock(return_value="https://studio.test")
    monkeypatch.setattr(bridge, "proxy_auth_headers", lambda profile: {})
    client_type = httpx.AsyncClient

    async def body():
        yield b'{"error": {"message": "too long"}}'

    transport = httpx.MockTransport(lambda request: httpx.Response(400, content=body()))
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: client_type(transport=transport, **kwargs))
    with pytest.raises(httpx.HTTPStatusError) as caught:
        async for _ in bridge.stream_vllm_chat(FIRST, "uncensored-coding", {"stream": True}):
            pass
    assert caught.value.response.json() == {"error": {"message": "too long"}}


@pytest.mark.parametrize("fails", [False, True])
def test_slow_cold_start_sends_headers_and_keepalives(fleet, client, monkeypatch, fails):  # noqa: F811
    ask, _, calls = fleet
    monkeypatch.setattr(main, "CHAT_STATUS_WAIT_SECS", 0.01)
    monkeypatch.setattr(main, "CHAT_KEEPALIVE_SECS", 0.01)

    async def slow(profile, model, payload):
        calls.append(profile)
        await asyncio.sleep(0.1)
        if fails:
            raise RuntimeError("cold start failed")
        yield b"data: [DONE]\n\n"

    monkeypatch.setattr(client.app.state.bridge, "stream_vllm_chat", slow)
    response = ask(stream=True)
    assert response.status_code == 200
    assert response.text.startswith(": waiting for model\n\n")
    assert response.text.count(": waiting for model") > 1
    assert ("Modal chat request failed" if fails else "data: [DONE]") in response.text
    assert client.app.state.router.sum_active_reservations(FIRST) == 0
