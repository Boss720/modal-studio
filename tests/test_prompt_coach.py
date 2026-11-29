"""Exercise Prompt Coach with a mocked NanoGPT subscription API."""

import json

import httpx
import pytest
from fastapi.testclient import TestClient

from studio_backend import main, prompt_coach


ROUTE = "/api/prompt-coach"
SUBSCRIPTION = "/api/subscription/v1"
MODEL = "test/subscription-model"
DRAFT = "A fox in the rain, like a candid photo"


@pytest.fixture
def recommendation():
    return {
        "engine": "flux_pulsar",
        "prompt": "Candid photograph of a fox in soft rain, overcast daylight",
        "negative_prompt": "",
        "loras": [{"id": "flux_amateur_photo", "weight": 0.7}],
        "settings": {"width": 1024, "height": 1024, "steps": 28, "guidance_scale": 3.5},
        "reason": "Pulsar and the photo LoRA suit the candid aesthetic.",
    }


@pytest.fixture
def provider(monkeypatch, recommendation):
    monkeypatch.setenv("NANOGPT_API_KEY", "test-nanogpt-key")
    monkeypatch.setenv("NANOGPT_PROMPT_COACH_MODEL", MODEL)
    requests = []
    replies = {"model_ids": [MODEL], "completion_status": 200}
    monkeypatch.setenv("NANOGPT_PASEO_API_KEY_FILE", "")

    def respond(request):
        requests.append(request)
        assert request.headers["Authorization"] == "Bearer test-nanogpt-key"
        if request.method == "GET" and request.url.path == f"{SUBSCRIPTION}/usage":
            return httpx.Response(200, json={
                "active": True,
                "routing": {
                    "paidSpendPolicyAllowsBalance": replies.get("paid_balance", False),
                    "subscriptionRequestsPermitted": True,
                    "subscriptionQuotaAvailable": replies.get("allowance_available", True),
                },
            })
        if request.method == "GET" and request.url.path == f"{SUBSCRIPTION}/models":
            return httpx.Response(200, json={"data": [{"id": model} for model in replies["model_ids"]]})
        if request.method == "POST" and request.url.path == f"{SUBSCRIPTION}/chat/completions":
            if replies["completion_status"] != 200:
                return httpx.Response(
                    replies["completion_status"],
                    json={"error": {"message": "private upstream diagnostic"}},
                )
            return httpx.Response(
                200,
                json={"choices": [{"message": {"content": json.dumps(recommendation)}}]},
            )
        pytest.fail(f"Unexpected provider request: {request.method} {request.url.path}")

    async_client = httpx.AsyncClient

    def mock_client(*args, **kwargs):
        return async_client(*args, **kwargs, transport=httpx.MockTransport(respond))

    monkeypatch.setattr(prompt_coach.httpx, "AsyncClient", mock_client)
    return requests, replies


@pytest.fixture
def client():
    # The preview route does not need a running generation, billing, or database service.
    preview_client = TestClient(main.create_app())
    try:
        yield preview_client
    finally:
        preview_client.close()


def test_preview_uses_studio_catalog_without_creating_jobs(client, provider, recommendation):
    requests, _ = provider

    response = client.post(ROUTE, json={"kind": "image", "prompt": DRAFT, "has_reference": False})

    assert response.status_code == 200, response.text
    result = response.json()
    assert result["engine"] == recommendation["engine"]
    assert result["prompt"] == recommendation["prompt"]
    assert result["loras"] == recommendation["loras"]
    assert result["settings"]["steps"] == 28
    assert result["reason"] == recommendation["reason"]
    assert "test-nanogpt-key" not in response.text
    assert "job_id" not in result
    assert client.app.state.job_tasks == {}
    assert [request.method for request in requests] == ["GET", "POST"]
    body = json.loads(requests[-1].content)
    assert body["model"] == MODEL
    context = json.dumps(body["messages"])
    assert DRAFT in context
    assert "flux_pulsar" in context
    assert "flux_amateur_photo" in context
    assert "test-nanogpt-key" not in context


def test_optional_checkpoint_can_be_null(client, provider, recommendation):
    recommendation["settings"]["checkpoint"] = None

    response = client.post(ROUTE, json={"kind": "image", "prompt": DRAFT})

    assert response.status_code == 200, response.text
    assert "checkpoint" not in response.json()["settings"]


@pytest.mark.parametrize("unavailable", ["paid_balance", "no_allowance", None])
def test_paseo_coach_requires_subscription_only_access(client, provider, unavailable):
    requests, replies = provider
    if unavailable == "paid_balance":
        replies["paid_balance"] = True
    if unavailable == "no_allowance":
        replies["allowance_available"] = False

    response = client.post("/api/paseo/prompt-coach", json={"kind": "image", "prompt": DRAFT})

    assert requests[0].url.path == f"{SUBSCRIPTION}/usage"
    assert response.status_code == (503 if unavailable else 200)
    assert [request.method for request in requests] == (["GET"] if unavailable else ["GET", "GET", "POST"])


def test_attachment_payload_is_rejected_before_contacting_nanogpt(client, provider):
    requests, _ = provider

    response = client.post(ROUTE, json={
        "kind": "edit",
        "prompt": DRAFT,
        "has_reference": True,
        "init_image_b64": "private-attachment-bytes",
    })

    assert response.status_code == 422
    assert requests == []


def test_nonlocal_origin_cannot_send_a_prompt(client, provider):
    requests, _ = provider

    response = client.post(
        ROUTE,
        json={"kind": "image", "prompt": DRAFT},
        headers={"Origin": "https://untrusted.test"},
    )

    assert response.status_code == 403
    assert requests == []


def test_model_outside_subscription_is_never_used(client, provider):
    requests, replies = provider
    replies["model_ids"] = ["another/model"]

    response = client.post(ROUTE, json={"kind": "image", "prompt": DRAFT})

    assert response.status_code == 503
    assert len(requests) == 1
    assert requests[0].method == "GET"


def test_exhausted_subscription_never_falls_back_to_paygo(client, provider):
    requests, replies = provider
    replies["completion_status"] = 429

    response = client.post(ROUTE, json={"kind": "image", "prompt": DRAFT})

    assert response.status_code == 503
    assert "private upstream diagnostic" not in response.text
    assert [request.method for request in requests] == ["GET", "POST"]
    assert all(request.url.path.startswith(f"{SUBSCRIPTION}/") for request in requests)


@pytest.mark.parametrize(
    "invalid_field",
    [
        {"engine": "made-up-engine"},
        {"loras": [{"id": "pony_amateur_real", "weight": 0.7}]},
        {"settings": {"steps": 1000}},
        {"settings": {"steps": None}},
        {"settings": {"pin_account": "override-routing"}},
    ],
)
def test_invalid_provider_recommendation_cannot_be_applied(client, provider, recommendation, invalid_field):
    recommendation.update(invalid_field)

    response = client.post(ROUTE, json={"kind": "image", "prompt": DRAFT})

    assert response.status_code == 502
    assert client.app.state.job_tasks == {}


@pytest.mark.parametrize(
    ("engine", "has_reference"),
    [("wan22_i2v", True), ("ltx23", False)],
)
def test_video_mode_requires_engine_support_and_reference(client, provider, recommendation, engine, has_reference):
    mode = "t2v" if has_reference else "i2v"
    recommendation.update(engine=engine, loras=[], settings={"mode": mode})

    response = client.post(ROUTE, json={
        "kind": "video",
        "prompt": DRAFT,
        "mode": mode,
        "has_reference": has_reference,
    })

    assert response.status_code == 502


@pytest.mark.parametrize("low_weight", [None, 0.4, 0.7])
def test_wan_pair_matches_the_single_weight_used_for_generation(client, provider, recommendation, low_weight):
    loras = [{"id": "example_motion_high", "weight": 0.7}]
    if low_weight is not None:
        loras.append({"id": "example_motion_low", "weight": low_weight})
    recommendation.update(engine="wan22_i2v", loras=loras, settings={"mode": "i2v"})

    response = client.post(ROUTE, json={
        "kind": "video",
        "prompt": DRAFT,
        "mode": "i2v",
        "has_reference": True,
    })

    if low_weight == 0.7:
        assert response.status_code == 200, response.text
        assert response.json()["loras"] == loras
    else:
        assert response.status_code == 502
