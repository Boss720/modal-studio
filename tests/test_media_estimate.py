from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient

from studio_backend import main
from studio_backend.credit_router import CreditRouter
from studio_backend.db import StudioDB


@pytest.fixture
def client(tmp_path, monkeypatch):
    app = main.create_app()
    app.state.db = Mock(spec=StudioDB)
    app.state.db.get_gallery_item.return_value = None
    monkeypatch.setattr(main, "OUTPUT_DIR", tmp_path / "outputs")
    # Skip lifespan so estimates exercise no billing or Modal calls.
    client = TestClient(app)
    try:
        yield client
    finally:
        client.close()


@pytest.mark.parametrize(("kind", "payload", "gpu", "size"), [
    ("image", {"num_images": 3}, "H100", {"num_images": 3}),
    ("edit", {"engine": "qwen_2511", "init_image_b64": "aW1hZ2U="}, "H200", {}),
    ("edit", {"engine": "flux3_klein", "init_image_b64": "aW1hZ2U="}, "H100", {}),
    ("video", {"engine": "ltx23", "mode": "t2v", "num_frames": 121}, "H100", {"num_frames": 121}),
    ("video", {"init_image_b64": "aW1hZ2U=", "num_frames": 49}, "H200", {"num_frames": 49}),
])
def test_media_estimate_is_read_only(client, kind, payload, gpu, size):
    response = client.post("/api/media/estimate", json={
        "kind": kind,
        "payload": {"prompt": "A mountain at sunrise", "steps": 12, **payload},
    })

    assert response.status_code == 200
    assert response.json() == {
        "estimatedUsd": CreditRouter.estimate_job_cost(gpu, 12 * 1.5, **size),
        "gpu": gpu,
    }
    assert client.app.state.job_tasks == {}
    client.app.state.db.upsert_job.assert_not_called()


@pytest.mark.parametrize(("kind", "payload", "status"), [
    ("image", {"width": 511}, 422),
    ("image", {"width": 721}, 400),
    ("image", {"loras": [{"id": "pony_amateur_real"}]}, 400),
    ("image", {"engine": "qwen_2511"}, 422),
    ("image", {"reference_image_ids": ["missing"]}, 400),
    ("image", {"engine": "flux3_klein", "reference_image_ids": ["missing"]}, 400),
    ("edit", {}, 400),
    ("edit", {"init_image_b64": "broken image"}, 400),
    ("video", {"mode": "t2v"}, 400),
    ("video", {"engine": "ltx23", "mode": "t2v", "num_frames": 32}, 400),
])
def test_estimate_validates_media_inputs(client, kind, payload, status):
    response = client.post("/api/media/estimate", json={
        "kind": kind, "payload": {"prompt": "A mountain at sunrise", **payload},
    })

    assert response.status_code == status
    assert "broken image" not in response.text
    assert client.app.state.job_tasks == {}


def test_estimate_redacts_invalid_request_values(client):
    payload = {"prompt": "private prompt", "init_image_b64": ["private image"]}
    for body in ({"payload": payload}, {"kind": "edit", "payload": payload}):
        response = client.post("/api/media/estimate", json=body)

        assert response.status_code == 422
        assert "private prompt" not in response.text
        assert "private image" not in response.text


def test_gallery_item_returns_only_scoped_output_metadata(client):
    source = main.OUTPUT_DIR / "images" / "asset.png"
    source.parent.mkdir(parents=True)
    source.write_bytes(b"image")
    item = {"id": "test", "kind": "image", "file_path": str(source), "prompt": "private prompt"}
    client.app.state.db.get_gallery_item.return_value = item

    response = client.get("/api/gallery/test")

    assert response.status_code == 200
    assert response.json() == {"id": "test", "kind": "image", "url": "/outputs/images/asset.png"}
    estimate = client.post("/api/media/estimate", json={
        "kind": "edit", "payload": {"prompt": "Add sunlight", "gallery_item_id": "test"},
    })
    assert estimate.status_code == 200

    outside = main.OUTPUT_DIR.parent / "private.png"
    outside.write_bytes(b"outside")
    item["file_path"] = str(outside)
    assert client.get("/api/gallery/test").status_code == 404
