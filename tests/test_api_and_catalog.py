"""Tests for the catalog, API endpoints, and SQLite persistence."""
from __future__ import annotations

import asyncio
import base64
import json
import time

import pytest
from fastapi.testclient import TestClient

from studio_backend import catalog
from studio_backend.catalog import validate_loras_for_engine
from studio_backend.db import StudioDB
from studio_backend.modal_bridge import ModalBridge
from studio_backend.schemas import (
    AccountStatus,
    RoutingPolicy,
)


# --------------------------------------------------------------------------- #
# Catalog
# --------------------------------------------------------------------------- #
def test_llm_models_have_required_fields():
    for m in catalog.LLM_MODELS:
        assert m["id"] in {"uncensored-creative", "uncensored-coding", "uncensored-hard"}
        assert m["gpu"] == "H100"
        assert "default_system_prompt" in m
        assert "supports_vision" in m


def test_image_engines_arch_tags():
    ids = {e["id"] for e in catalog.IMAGE_ENGINES}
    assert ids == {"flux_pulsar", "flux_clean", "pony", "chroma1_hd", "flux3_klein"}
    assert catalog.IMAGE_ENGINES[0]["arch"] == "flux"
    assert "checkpoints" in catalog.IMAGE_ENGINES[2]


def test_video_engines():
    ids = {e["id"] for e in catalog.VIDEO_ENGINES}
    assert ids == {"wan22_i2v", "ltx23"}
    wan = next(e for e in catalog.VIDEO_ENGINES if e["id"] == "wan22_i2v")
    assert wan["arch"] == "wan22"
    assert wan["supports_audio"] is False
    ltx = next(e for e in catalog.VIDEO_ENGINES if e["id"] == "ltx23")
    assert ltx["supports_audio"] is True


def test_loras_registry_complete():
    required = {
        "flux_amateur_photo", "flux_example_style",
        "pony_amateur_real", "pony_example_style",
        "lightning_high", "lightning_low", "example_motion_high", "example_motion_low",
    }
    ids = {l["id"] for l in catalog.LORAS}
    assert required == ids
    for l in catalog.LORAS:
        assert l["arch"] in {"flux", "pony", "wan22"}


def test_validate_loras_cross_arch_rejected():
    with pytest.raises(ValueError):
        validate_loras_for_engine("pony", [{"id": "flux_example_style", "weight": 0.8}])


def test_validate_loras_matching_ok():
    validate_loras_for_engine("flux_pulsar", [{"id": "flux_example_style", "weight": 0.8}])
    validate_loras_for_engine("pony", [{"id": "pony_example_style", "weight": 0.8}])


def test_validate_loras_video_wan():
    validate_loras_for_engine("wan22_i2v", [{"id": "example_motion", "weight": 0.8}])
    with pytest.raises(ValueError):
        validate_loras_for_engine("wan22_i2v", [{"id": "flux_example_style", "weight": 0.8}])


# --------------------------------------------------------------------------- #
# Database CRUD
# --------------------------------------------------------------------------- #
@pytest.fixture
def db(tmp_path):
    return StudioDB(tmp_path / "test.db")


def test_gallery_crud(db):
    item = {
        "id": "g1", "kind": "image", "engine": "flux_pulsar",
        "account": "account-a", "gpu": "H100", "prompt": "hello",
        "params": {"steps": 28}, "file_path": "/tmp/x.png", "url": "/outputs/images/x.png",
        "created_at": time.time(),
    }
    db.insert_gallery_item(item)
    got = db.get_gallery_item("g1")
    assert got["prompt"] == "hello"
    assert got["params"] == {"steps": 28}

    assert db.list_gallery_items(kind="image")
    assert not db.list_gallery_items(kind="video")

    assert db.set_gallery_starred("g1", True)
    assert db.get_gallery_item("g1")["starred"] is True
    assert db.delete_gallery_item("g1")
    assert db.get_gallery_item("g1") is None


def test_jobs_crud(db):
    job = {"id": "j1", "kind": "image", "engine": "flux_pulsar", "status": "queued",
           "created_at": time.time(), "updated_at": time.time()}
    db.upsert_job(job)
    assert db.get_job("j1")["status"] == "queued"
    db.upsert_job({**job, "status": "completed", "output_ids": ["g1"]})
    assert db.get_job("j1")["status"] == "completed"
    assert db.get_job("j1")["output_ids"] == ["g1"]


def test_conversations_and_messages(db):
    db.create_conversation("c1")
    db.add_message("c1", "user", "hi")
    db.add_message("c1", "assistant", "hello")
    msgs = db.list_messages("c1")
    assert [m["role"] for m in msgs] == ["user", "assistant"]
    assert len(db.list_conversations()) == 1
    db.delete_conversation("c1")
    assert db.list_messages("c1") == []


def test_settings_policy_roundtrip(db):
    policy = RoutingPolicy(hard_stop_usd=29.0, prefer_warm_container=False)
    db.set_policy(policy)
    got = db.get_policy()
    assert got.hard_stop_usd == 29.0
    assert got.prefer_warm_container is False


# --------------------------------------------------------------------------- #
# API endpoints
# --------------------------------------------------------------------------- #
def _stub_account(profile="account-a"):
    return AccountStatus(
        profile=profile, monthly_credit_usd=30.0, reported_remaining_usd=30.0,
        effective_remaining_usd=30.0, deployed_apps=[
            "uncensored-creative", "uncensored-coding", "uncensored-hard",
            "studio-image-service", "studio-edit-service", "wan-video", "ltx-video",
        ],
    )


class _FakeBridge(ModalBridge):
    def __init__(self):
        self.set_policy(RoutingPolicy())

    async def fetch_account_snapshot(self, profile):
        status = _stub_account(profile)
        status.warm_tasks = [{"app_name": "ltx-video", "count": 2}]
        return status

    async def fetch_parity_report(self):
        return {"account-a": {"apps": [], "gpus": [], "max_containers": 1,
                              "scaledown_window": 90, "volumes": [], "secrets": [], "warm_tasks": 0}}

    async def execute_kill_switch(self, req):
        if req.mode == "hard_apps" and not req.confirm_hard_stop:
            raise ValueError("hard_apps requires confirm_hard_stop=True")
        return {"mode": req.mode, "stopped_containers": [], "stopped_apps": []}

    async def _call_rpc(self, app_name, cls_name, method, profile, **kwargs):
        if method == "warm":
            return {"app": app_name, "class": cls_name, "profile": profile}
        if app_name == "studio-image-service":
            return {"images_png": [b"first", b"second"], "seeds": [0, 73]}
        if app_name == "studio-edit-service":
            return {"image_png": b"edit", "seed": 42, "width": 768, "height": 512}
        return {"mp4_bytes": b"video", "seed": 99, "width": 768, "fps": 24}

    async def stream_vllm_chat(self, profile, model, payload):
        if not payload.get("stream"):
            yield json.dumps({
                "model": model, "object": "chat.completion",
                "choices": [{"message": {"role": "assistant", "content": "hi"}}],
            }).encode()
            return
        chunk = json.dumps({
            "model": model, "object": "chat.completion.chunk",
            "choices": [{"delta": {"content": "hi ☃"}}],
        }, ensure_ascii=False).encode()
        raw = b"data: " + chunk + b"\r\n\r\ndata: [DONE]\r\n\r\n"
        split = raw.index("☃".encode()) + 1
        yield raw[:split]
        yield raw[split:]


@pytest.fixture
def client(tmp_path, monkeypatch):
    from studio_backend import main
    monkeypatch.setattr(main, "DB_PATH", tmp_path / "studio.db")
    monkeypatch.setattr(main, "OUTPUT_DIR", tmp_path / "outputs")
    monkeypatch.setattr(main, "IMAGE_DIR", tmp_path / "outputs" / "images")
    monkeypatch.setattr(main, "EDIT_DIR", tmp_path / "outputs" / "edits")
    monkeypatch.setattr(main, "VIDEO_DIR", tmp_path / "outputs" / "videos")
    static = tmp_path / "static"
    static.mkdir()
    (static / "index.html").write_text("<h1>Studio test build</h1>")
    (static / "app.js").write_text("console.log('studio')")
    monkeypatch.setattr(main, "STATIC_DIR", static)
    monkeypatch.setattr(main, "ModalBridge", _FakeBridge)

    broadcasts = []
    broadcast = main._broadcast

    async def record_broadcast(app, event):
        broadcasts.append(event)
        await broadcast(app, event)

    monkeypatch.setattr(main, "_broadcast", record_broadcast)
    with TestClient(main.create_app()) as client:
        client.broadcasts = broadcasts
        yield client


def test_health(client):
    r = client.get("/api/health")
    assert r.status_code == 200
    assert r.json()["status"] == "ok"


def test_catalog_endpoint(client):
    r = client.get("/api/catalog")
    assert r.status_code == 200
    data = r.json()
    assert "llm_models" in data
    assert "loras" in data
    assert "presets" in data


@pytest.mark.parametrize(("method", "endpoint"), [("GET", "status"), ("POST", "refresh")])
def test_fleet_status(client, method, endpoint):
    from datetime import date, timedelta

    r = client.request(method, f"/api/fleet/{endpoint}")
    assert r.status_code == 200
    data = r.json()
    assert set(data) == {"accounts", "policy", "total_remaining_usd", "active_gpu_count", "reset_date"}
    assert len([AccountStatus.model_validate(account) for account in data["accounts"]]) == 4
    assert RoutingPolicy.model_validate(data["policy"]) == RoutingPolicy()
    assert data["total_remaining_usd"] == 120.0
    assert data["active_gpu_count"] == 8
    assert data["reset_date"] == (date.today().replace(day=28) + timedelta(days=4)).replace(day=1).isoformat()


def test_fleet_policy_update(client):
    r = client.put("/api/fleet/policy", json={"hard_stop_usd": 29.0})
    assert r.status_code == 200
    assert r.json()["hard_stop_usd"] == 29.0


def test_kill_switch_guard(client):
    r = client.post("/api/fleet/kill", json={"mode": "hard_apps", "confirm_hard_stop": False})
    assert r.status_code == 400


def test_kill_switch_hard_confirmed(client):
    r = client.post("/api/fleet/kill", json={"mode": "hard_apps", "confirm_hard_stop": True})
    assert r.status_code == 200


def test_loRA_cross_arch_http_400(client):
    r = client.post("/api/image/generate", json={
        "engine": "pony", "prompt": "test", "loras": [{"id": "flux_example_style", "weight": 0.8}],
    })
    assert r.status_code == 400


def test_v1_models(client):
    r = client.get("/v1/models")
    assert r.status_code == 200
    assert r.json()["object"] == "list"


def test_v1_chat_completions_non_stream(client):
    r = client.post("/v1/chat/completions", json={
        "model": "uncensored-coding", "stream": False,
        "messages": [{"role": "user", "content": "hi"}],
    })
    assert r.status_code == 200
    assert r.json()["choices"][0]["message"]["content"] == "hi"
    assert r.json()["model"] == "uncensored-coding"


def test_empty_collection_envelopes(client):
    assert client.get("/api/gallery").json() == {"items": []}
    assert client.get("/api/chat/conversations").json() == {"conversations": []}
    assert client.get("/api/jobs").json() == {"jobs": []}


def _events(response):
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    return [json.loads(event[6:]) for event in response.text.splitlines() if event.startswith("data: ")]


def test_studio_chat_stream_and_persisted_history(client):
    body = {
        "model": "uncensored-hard", "pin_account": "account-c",
        "messages": [{"role": "user", "content": "First prompt"}],
    }
    events = _events(client.post("/api/chat/completions", json=body))
    conversation_id = events[0]["conversation_id"]
    expected = {"account": "account-c", "model": "uncensored-hard", "conversation_id": conversation_id}
    assert events == [
        {**expected, "done": False, "delta": "hi ☃"},
        {**expected, "done": True, "failover_note": None},
    ]

    body["conversation_id"] = conversation_id
    body["messages"] += [
        {"role": "assistant", "content": "hi ☃"},
        {"role": "user", "content": [{"type": "text", "text": "Continue"}]},
    ]
    assert _events(client.post("/api/chat/completions", json=body))[-1]["conversation_id"] == conversation_id
    conversation, = client.get("/api/chat/conversations").json()["conversations"]
    assert conversation["id"] == conversation_id
    assert conversation["title"] == "First prompt"
    assert conversation["model"] == "uncensored-hard"
    assert isinstance(conversation["updated_at"], float)
    saved = [{key: msg[key] for key in ("role", "content")} for msg in conversation["messages"]]
    assert saved == [*body["messages"], {"role": "assistant", "content": "hi ☃"}]


def test_v1_chat_stream_preserves_upstream_chunks(client):
    response = client.post("/v1/chat/completions", json={
        "model": "uncensored-coding", "stream": True,
        "messages": [{"role": "user", "content": "hello"}],
    })
    assert response.status_code == 200
    chunk, done = [line for line in response.text.splitlines() if line]
    assert json.loads(chunk[6:]) == {
        "model": "uncensored-coding", "object": "chat.completion.chunk",
        "choices": [{"delta": {"content": "hi ☃"}}],
    }
    assert done == "data: [DONE]"
    assert client.get("/api/chat/conversations").json() == {"conversations": []}


@pytest.mark.parametrize(("engine", "app_name", "class_name"), [
    ("flux_pulsar", "studio-image-service", "FluxNsfwService"),
    ("flux_clean", "studio-image-service", "FluxNsfwService"),
    ("pony", "studio-image-service", "PonyService"),
    ("chroma1_hd", "studio-image-service", "ChromaService"),
    ("flux3_klein", "studio-image-service", "Flux3KleinSfwService"),
    ("qwen_2511", "studio-edit-service", "QwenEdit2511Service"),
    ("wan22_i2v", "wan-video", "Wan22I2VService"),
    ("ltx23", "ltx-video", "Ltx23Service"),
])
def test_warm_routes(client, engine, app_name, class_name):
    response = client.post("/api/fleet/warm", json={"engine": engine})
    assert response.json() == {"app": app_name, "class": class_name, "profile": "account-a"}
    job, = client.get("/api/jobs").json()["jobs"]
    assert (job["kind"], job["status"], job["engine"]) == ("warm", "completed", engine)


@pytest.mark.parametrize(("payload", "expected"), [
    ({"profile": "account-c"}, "account-c"),
    ({"pin_account": "account-d", "profile": "account-c"}, "account-d"),
])
def test_warm_optional_account_pin(client, payload, expected):
    response = client.post("/api/fleet/warm", json={"engine": "ltx23", **payload})
    assert response.json()["profile"] == expected


def _complete_job(client, endpoint, request):
    from studio_backend.schemas import JobRecord

    response = client.post(endpoint, json=request)
    assert response.status_code == 201
    job = JobRecord.model_validate(response.json())
    assert job.status == "queued"
    assert job.prompt == request["prompt"]
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline:
        record = client.get(f"/api/jobs/{job.id}").json()
        if record["status"] in {"completed", "failed"}:
            break
        time.sleep(0.01)
    states = [
        event["data"]["status"] for event in client.broadcasts
        if event["type"] == "job_update" and event["data"]["id"] == job.id
    ]
    assert states == ["routing", "running", "completed"]
    assert record in client.get("/api/jobs").json()["jobs"]
    return record


def test_image_background_job_saves_remix_params_and_filters_gallery(client):
    settings = {
        "width": 768, "height": 1024, "steps": 12, "guidance_scale": 4.5,
        "checkpoint": "clean", "loras": [{"id": "flux_example_style", "weight": 0.6}], "num_images": 2,
    }
    job = _complete_job(client, "/api/image/generate", {
        **settings, "engine": "flux_clean", "prompt": "Mountain lookout", "pin_account": "account-c",
    })
    items = {item["id"]: item for item in client.get("/api/gallery").json()["items"]}
    for item_id, seed, media in zip(job["output_ids"], [0, 73], [b"first", b"second"], strict=True):
        item = items[item_id]
        assert item["params"] == {**settings, "seed": seed, "reference_image_ids": []}
        assert client.get(item["url"]).content == media

    keep, other = job["output_ids"]
    assert client.post(f"/api/gallery/{keep}/star").json()["starred"] is True
    filters = {"kind": "image", "engine": "flux_clean", "account": "account-c", "starred": True, "q": "MOUNTAIN"}
    assert [item["id"] for item in client.get("/api/gallery", params=filters).json()["items"]] == [keep]
    for key, mismatch in {"kind": "video", "engine": "pony", "account": "account-d", "q": "%"}.items():
        assert client.get("/api/gallery", params={**filters, key: mismatch}).json() == {"items": []}
    assert [item["id"] for item in client.get("/api/gallery", params={"starred": False}).json()["items"]] == [other]


def test_edit_and_video_jobs_save_remix_params(client):
    edit = _complete_job(client, "/api/image/edit", {
        "prompt": "Retouch", "init_image_b64": "aW1hZ2U=", "true_cfg": 6, "steps": 20,
    })
    video_settings = {
        "width": 832, "height": 480, "num_frames": 33, "fps": 20, "steps": 9,
        "audio_prompt": "Wind", "mode": "t2v", "lightning": False, "guidance_scale": 5,
    }
    video = _complete_job(client, "/api/video/generate", {
        **video_settings, "engine": "ltx23", "prompt": "Forest",
    })
    items = {item["id"]: item for item in client.get("/api/gallery").json()["items"]}
    edit_params = items[edit["output_ids"][0]]["params"]
    assert edit_params == {"seed": 42, "true_cfg": 6, "steps": 20, "width": 768, "height": 512, "gallery_item_id": None}
    video_params = items[video["output_ids"][0]]["params"]
    assert video_params == {
        **video_settings, "width": 768, "fps": 24, "seed": 99, "loras": [], "gallery_item_id": None,
    }


def test_spa_static_fallback_reserves_backend_paths(client):
    with client.websocket_connect("/ws/telemetry") as socket:
        socket.send_text("ping")
    assert client.get("/gallery/item").text == "<h1>Studio test build</h1>"
    assert client.get("/app.js").text == "console.log('studio')"
    for path in ("/api/missing", "/v1/missing", "/outputs/missing", "/ws/missing", "/missing.js"):
        assert client.get(path).status_code == 404


def test_modal_profile_layouts_and_dotenv(tmp_path, monkeypatch):
    config = tmp_path / "modal.toml"
    config.write_text(
        '[demo]\ntoken_id = "top-id"\ntoken_secret = "top-secret"\n'
        '[profiles.demo]\ntoken_id = "shadow-id"\ntoken_secret = "shadow-secret"\n'
        '[profiles.nested]\ntoken_id = "nested-id"\ntoken_secret = "nested-secret"\n'
    )
    env = tmp_path / ".env.local"
    env.write_text('MODAL_PROXY_KEY_ENV_ONLY="env-id"\nMODAL_PROXY_SECRET_ENV_ONLY="env-secret"\n')
    for prefix in ("MODAL_PROXY_KEY", "MODAL_PROXY_SECRET"):
        for suffix in ("DEMO", "NESTED", "ENV_ONLY"):
            monkeypatch.delenv(f"{prefix}_{suffix}", raising=False)
    bridge = ModalBridge(modal_toml_path=str(config), env_path=str(env))
    assert bridge._profile_creds("demo") == ("top-id", "top-secret")
    assert bridge._profile_creds("nested") == ("nested-id", "nested-secret")
    config.unlink()
    assert bridge.proxy_auth_headers("env-only") == {"Modal-Key": "env-id", "Modal-Secret": "env-secret"}
    config.write_text('token_secret = "malformed-secret')
    with pytest.raises(RuntimeError, match="^Unable to read Modal config$") as exc:
        bridge._profile_creds("demo")
    assert exc.value.__suppress_context__


@pytest.mark.asyncio
async def test_modal_chat_resolves_model_app_and_authenticates(monkeypatch, tmp_path):
    import httpx
    from unittest.mock import AsyncMock

    bridge = ModalBridge(env_path=str(tmp_path / "missing.env"))
    bridge._llm_api_key = "fake-bearer"
    bridge._web_url = AsyncMock(return_value="https://studio.test")
    monkeypatch.setenv("MODAL_PROXY_KEY_ACCOUNT_C", "fake-id")
    monkeypatch.setenv("MODAL_PROXY_SECRET_ACCOUNT_C", "fake-secret")

    def respond(request):
        if request.url.path == "/v1/chat/completions":
            assert request.method == "POST"
            return httpx.Response(303, headers={"Location": "/poll"})
        assert request.url.path == "/poll"
        assert request.method == "GET"
        assert request.headers["Modal-Key"] == "fake-id"
        assert request.headers["Modal-Secret"] == "fake-secret"
        assert request.headers["Authorization"] == "Bearer fake-bearer"
        return httpx.Response(200, content=b"data: [DONE]\n\n")

    client_type = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: client_type(
        transport=httpx.MockTransport(respond), **kwargs,
    ))
    frames = [frame async for frame in bridge.stream_vllm_chat(
        "account-c", "uncensored-coding", {"stream": True},
    )]
    bridge._web_url.assert_awaited_once_with("account-c", "uncensored-coding")
    assert frames == [b"data: [DONE]\n\n"]


def test_proxy_auth_fails_closed(tmp_path, monkeypatch):
    config = tmp_path / "modal.toml"
    config.write_text('[demo]\ntoken_id = "ak-fake"\ntoken_secret = "as-fake"\n')
    monkeypatch.setenv("MODAL_PROXY_KEY_DEMO", "wk-incomplete")
    monkeypatch.delenv("MODAL_PROXY_SECRET_DEMO", raising=False)
    bridge = ModalBridge(str(config), str(tmp_path / "missing.env"))
    assert bridge._profile_creds("demo") == ("ak-fake", "as-fake")
    with pytest.raises(RuntimeError, match="^Missing Modal Proxy Auth credentials for profile demo$"):
        bridge.proxy_auth_headers("demo")


@pytest.mark.parametrize("headers", [
    {"Origin": "https://evil.example"},
    {"Host": "evil.example", "Origin": "http://localhost:8787"},
])
def test_local_guard_rejects_mutations_and_websocket_upgrade(client, headers):
    from starlette.testclient import WebSocketDenialResponse

    assert client.post("/api/fleet/refresh", headers=headers).status_code == 403
    with pytest.raises(WebSocketDenialResponse) as exc:
        with client.websocket_connect("/ws/telemetry", headers=headers):
            pytest.fail("Accepted a forbidden WebSocket upgrade")
    assert exc.value.status_code == 403


@pytest.mark.parametrize(("url", "payload"), [
    ("image/edit", {}),
    ("image/edit", {"init_image_b64": ""}),
    ("image/edit", {"init_image_b64": "%%"}),
    ("image/edit", {"init_image_b64": "aW1hZ2U=", "ref_images_b64": ["%%"]}),
    ("image/edit", {"init_image_b64": "aW1hZ2U=", "extra_reference_b64s": ["%%"]}),
    ("image/generate", {"ref_images_b64": ["%%"]}),
    ("video/generate", {}),
    ("video/generate", {"init_image_b64": "%%"}),
])
def test_bad_base64_or_missing_image_fails_before_routing(client, monkeypatch, url, payload):
    router = client.app.state.router

    def unexpected(*args, **kwargs):
        pytest.fail("Invalid input reached routing or failover")

    monkeypatch.setattr(router, "select_account", unexpected)
    monkeypatch.setattr(router, "mark_error", unexpected)
    response = client.post(f"/api/{url}", json={"prompt": "Test", **payload})
    assert response.status_code == 400
    assert client.get("/api/jobs").json() == {"jobs": []}


def test_gallery_delete_unlinks_media(client):
    from pathlib import Path

    job = _complete_job(client, "/api/image/generate", {"prompt": "Test"})
    item = client.app.state.db.get_gallery_item(job["output_ids"][0])
    assert Path(item["file_path"]).is_file()
    assert client.delete(f"/api/gallery/{item['id']}").status_code == 200
    assert not Path(item["file_path"]).exists()
    assert client.get(item["url"]).status_code == 404


def test_policy_patch_preserves_omitted_fields(client):
    initial = {"prefer_warm_container": False, "soft_warn_usd": 22,
               "account_enabled": {"account-a": False}}
    assert client.put("/api/fleet/policy", json=initial).status_code == 200
    response = client.put("/api/fleet/policy", json={"hard_stop_usd": 28})
    policy = response.json()
    assert policy["hard_stop_usd"] == 28
    assert policy["soft_warn_usd"] == 22
    assert policy["prefer_warm_container"] is False
    assert policy["account_enabled"]["account-a"] is False


def test_kill_cancels_running_job_before_stopping_modal(client, monkeypatch):
    from threading import Event

    running = Event()
    cancelled = Event()
    bridge = client.app.state.bridge
    original_kill = bridge.execute_kill_switch

    async def blocked(*args):
        running.set()
        try:
            await asyncio.Future()
        finally:
            cancelled.set()

    async def kill(req):
        assert cancelled.is_set()
        assert client.app.state.db.get_job(job_id)["status"] == "cancelled"
        assert client.app.state.router.sum_active_reservations("account-a") == 0
        return await original_kill(req)

    monkeypatch.setattr(bridge, "call_image_generate", blocked)
    monkeypatch.setattr(bridge, "execute_kill_switch", kill)
    response = client.post("/api/image/generate", json={"prompt": "Test", "pin_account": "account-a"})
    job_id = response.json()["id"]
    assert running.wait(3)
    assert client.post("/api/fleet/kill", json={"mode": "soft_containers"}).status_code == 200
    assert client.get(f"/api/jobs/{job_id}").json()["status"] == "cancelled"


@pytest.mark.asyncio
async def test_parity_uses_rpc_settings_and_flags_missing_inventory(monkeypatch, tmp_path):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from modal_proto import api_pb2

    model = "uncensored-creative"
    app_id = "ap-fake"
    stub = SimpleNamespace(
        AppList=AsyncMock(return_value=api_pb2.AppListResponse(apps=[
            {"description": model, "app_id": app_id, "state": api_pb2.APP_STATE_DEPLOYED},
        ])),
        VolumeList=AsyncMock(return_value=api_pb2.VolumeListResponse(items=[{"label": "hf-cache"}])),
        SecretList=AsyncMock(return_value=api_pb2.SecretListResponse(items=[{"label": "llm-api-key"}])),
        AppGetLayout=AsyncMock(return_value=api_pb2.AppGetLayoutResponse(
            app_layout={"function_ids": {"serve_creative": "fu-fake"}},
        )),
        FunctionGet=AsyncMock(return_value=api_pb2.FunctionGetResponse(
            function={"autoscaler_settings": {"max_containers": 3, "scaledown_window": 42}},
        )),
    )
    bridge = ModalBridge(env_path=str(tmp_path / "missing.env"))
    monkeypatch.setattr(bridge, "client", AsyncMock(return_value=SimpleNamespace(stub=stub)))

    row = (await bridge.fetch_parity_report())["accounts"]["account-a"]
    assert len(row["apps"]) == 7
    assert len(row["missing_apps"]) == 6
    assert row["missing_secrets"] == ["huggingface"]
    assert "img-models" in row["missing_volumes"]
    deployed = row["apps"][model]
    assert (deployed["max_containers"], deployed["scaledown_window"], deployed["gpu"]) == (3, 42, None)
    assert row["apps"]["wan-video"]["max_containers"] is None

    stub.AppGetLayout.side_effect = RuntimeError("as-sensitive")
    row = (await bridge.fetch_parity_report())["accounts"]["account-a"]
    assert row["apps"][model]["max_containers"] is None
    assert "as-sensitive" not in json.dumps(row)


@pytest.mark.asyncio
async def test_web_url_uses_unique_name_then_legacy_serve(monkeypatch, tmp_path):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from modal.exception import NotFoundError

    from studio_backend import modal_bridge

    lookup = AsyncMock(side_effect=[NotFoundError("missing"), "https://studio.test"])
    calls = []

    def from_name(app_name, name, **kwargs):
        calls.append((app_name, name))
        return SimpleNamespace(get_web_url=SimpleNamespace(aio=lookup))

    bridge = ModalBridge(env_path=str(tmp_path / "missing.env"))
    monkeypatch.setattr(bridge, "rpc_client", AsyncMock())
    monkeypatch.setattr(modal_bridge.modal.Function, "from_name", from_name)
    for _ in range(2):
        assert await bridge._web_url("account-a", "uncensored-hard") == "https://studio.test"
    assert calls == [("uncensored-hard", "serve_hard"), ("uncensored-hard", "serve")]


def test_job_valueerror_is_sanitized_without_failover(client, monkeypatch):
    calls = []

    async def invalid(profile, *args):
        calls.append(profile)
        raise ValueError("sensitive input")

    def unexpected(*args, **kwargs):
        pytest.fail("Input error triggered cooldown")

    monkeypatch.setattr(client.app.state.bridge, "call_image_generate", invalid)
    monkeypatch.setattr(client.app.state.router, "mark_error", unexpected)
    job_id = client.post("/api/image/generate", json={"prompt": "Test"}).json()["id"]
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline:
        job = client.get(f"/api/jobs/{job_id}").json()
        if job["status"] == "failed":
            break
        time.sleep(0.01)
    assert job["status"] == "failed"
    assert job["error"] == "Invalid job input"
    assert calls == ["account-a"]


@pytest.mark.parametrize("url", ["/api/chat", "/v1/chat/completions"])
def test_chat_holds_credit_during_upstream_call(client, monkeypatch, url):
    router = client.app.state.router
    bridge = client.app.state.bridge
    original = bridge.stream_vllm_chat
    observed = []

    async def upstream(profile, model, payload):
        observed.append(router.sum_active_reservations(profile))
        async for chunk in original(profile, model, payload):
            yield chunk

    monkeypatch.setattr(bridge, "stream_vllm_chat", upstream)
    response = client.post(url, json={
        "pin_account": "account-a", "messages": [{"role": "user", "content": "Test"}],
    })
    assert response.status_code == 200
    reserved, = observed
    assert reserved > 0
    assert router.sum_active_reservations("account-a") == 0
    assert router.effective_remaining(router.get_status("account-a")) == pytest.approx(30 - reserved)
