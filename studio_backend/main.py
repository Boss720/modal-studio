"""Modal Studio local backend: FastAPI control plane.

Exposes the catalog, fleet telemetry, credit-aware job routing with automatic
failover, gallery + chat persistence, and an OpenAI-compatible chat proxy.
Serves the SPA build under ``studio_backend/static`` (with a graceful message
when the UI has not been built yet).
"""
from __future__ import annotations

import asyncio
import base64
import json
import re
import secrets
import time
import uuid
from contextlib import aclosing, asynccontextmanager
from datetime import date, timedelta
from pathlib import Path
from typing import Any, AsyncIterator, Literal

import httpx
from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, ValidationError
from starlette.datastructures import Headers
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException

from . import catalog
from .catalog import validate_loras_for_engine
from .credit_router import CreditRouter, NoEligibleAccountError
from .db import StudioDB
from .modal_bridge import IMAGE_CHECKPOINT_DEFAULTS, ModalBridge
from .prompt_coach import PromptCoachRequest, PromptCoachResult, recommend_prompt
from .schemas import (
    JobRecord,
    ChatRequest,
    ImageEditRequest,
    ImageGenerateRequest,
    KillSwitchRequest,
    RoutingPolicy,
    VideoGenerateRequest,
)

BASE_DIR = Path(__file__).resolve().parents[1]
OUTPUT_DIR = BASE_DIR / "outputs"
IMAGE_DIR = OUTPUT_DIR / "images"
EDIT_DIR = OUTPUT_DIR / "edits"
VIDEO_DIR = OUTPUT_DIR / "videos"
STATIC_DIR = BASE_DIR / "studio_backend" / "static"
DB_PATH = BASE_DIR / "data" / "studio.db"
# Covers a cold start plus the gap between agent turns.
CHAT_AFFINITY_SECS = 600.0
_affinity_clock = time.monotonic
# Quick upstream refusals keep their HTTP status. Slower replies are cold starts, so
# headers and SSE comments go out before clients time out (OpenCode: about 300s).
CHAT_STATUS_WAIT_SECS = 30.0
CHAT_KEEPALIVE_SECS = 15.0


class MediaEstimateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["image", "edit", "video"]
    payload: dict[str, Any]


class MediaEstimateResponse(BaseModel):
    estimatedUsd: float
    gpu: str


def _generation_cost_inputs(
    req: ImageGenerateRequest | ImageEditRequest | VideoGenerateRequest,
) -> tuple[str, float, dict[str, int]]:
    gpu = "H200" if req.engine in {"qwen_2511", "wan22_i2v"} else "H100"
    size = {key: getattr(req, key) for key in ("num_images", "num_frames") if hasattr(req, key)}
    return gpu, req.steps * 1.5, size


def _gallery_output_path(item: dict) -> Path | None:
    try:
        path = Path(item["file_path"]).resolve()
        return path if path.is_relative_to(OUTPUT_DIR.resolve()) and path.is_file() else None
    except (OSError, RuntimeError):
        return None


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.db = StudioDB(DB_PATH)
    app.state.bridge = ModalBridge()
    app.state.router = CreditRouter(app.state.bridge)
    app.state.ws_clients: set[WebSocket] = set()

    policy = app.state.db.get_policy()
    app.state.bridge.set_policy(policy)

    app.state.billing_task = asyncio.create_task(_billing_loop(app))
    try:
        yield
    finally:
        tasks = [app.state.billing_task, *app.state.job_tasks.values()]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        app.state.db.close()


async def _billing_loop(app: FastAPI) -> None:
    while True:
        try:
            await app.state.router.refresh_snapshots(force=True)
            await _broadcast(app, {"type": "fleet_update", "data": _fleet_status(app)})
        except Exception:
            pass
        await asyncio.sleep(60)


async def _broadcast(app: FastAPI, message: dict[str, Any]) -> None:
    clients = list(getattr(app.state, "ws_clients", set()))
    dead = []
    for ws in clients:
        try:
            await ws.send_text(json.dumps(message))
        except Exception:
            dead.append(ws)
    for ws in dead:
        app.state.ws_clients.discard(ws)


def _fleet_status(app: FastAPI) -> dict[str, Any]:
    router: CreditRouter = app.state.router
    policy = app.state.bridge.get_policy() or RoutingPolicy()
    accounts = []
    for profile in router._profiles:
        try:
            status = router.get_status(profile)
        except Exception:
            status = router._unavailable_status(profile)
        account = status.model_dump()
        account["in_flight_reserved_usd"] = router.sum_active_reservations(profile)
        account["effective_remaining_usd"] = router.effective_remaining(status)
        account["enabled"] = status.enabled and policy.account_enabled.get(profile, True)
        if not account["enabled"]:
            account["state"] = "disabled"
        accounts.append(account)

    next_month = (date.today().replace(day=28) + timedelta(days=4)).replace(day=1)
    return {
        "accounts": accounts,
        "policy": policy.model_dump(),
        "total_remaining_usd": sum((a["effective_remaining_usd"] for a in accounts), 0.0),
        "active_gpu_count": sum(t.get("count", 1) for a in accounts for t in a["warm_tasks"]),
        "reset_date": next_month.isoformat(),
    }


class LocalRequestGuard:
    _host = re.compile(r"(?:127\.0\.0\.1|localhost|\[::1\]|testserver)(?::[0-9]{1,5})?", re.IGNORECASE)
    _origin = re.compile(r"http://(?:127\.0\.0\.1|localhost)(?::[0-9]{1,5})?", re.IGNORECASE)

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        websocket = scope["type"] == "websocket" and scope["path"] == "/ws/telemetry"
        mutation = scope["type"] == "http" and scope["method"] not in {"GET", "HEAD", "OPTIONS"}
        if websocket or mutation:
            headers = Headers(scope=scope)
            hosts, origins = headers.getlist("host"), headers.getlist("origin")
            if (len(hosts) != 1 or not self._host.fullmatch(hosts[0])
                    or len(origins) > 1 or (origins and not self._origin.fullmatch(origins[0]))):
                response = JSONResponse({"detail": "Local requests only"}, status_code=403)
                if websocket:
                    if "websocket.http.response" in scope.get("extensions", {}):
                        await WebSocket(scope, receive, send).send_denial_response(response)
                    else:
                        await send({"type": "websocket.close", "code": 1008})
                else:
                    await response(scope, receive, send)
                return
        await self.app(scope, receive, send)


def _is_rejected_request(exc: Exception) -> bool:
    """True when the model server refused the request itself, such as a context overflow."""
    return isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code in {400, 413, 422}


def _upstream_message(response: httpx.Response) -> str:
    try:
        body = response.json()
        message = body.get("error", body).get("message")
    except (ValueError, AttributeError):
        message = None
    return message[:500] if isinstance(message, str) else "Modal chat request rejected"


def _decode_image(data: str) -> bytes:
    try:
        decoded = base64.b64decode(data, validate=True)
        if decoded:
            return decoded
    except ValueError:
        pass
    raise HTTPException(status_code=400, detail="Invalid base64 image")


def create_app() -> FastAPI:
    app = FastAPI(lifespan=lifespan, title="Modal Studio")
    app.state.job_tasks = {}
    app.state.chat_affinity = {}
    app.state.kill_in_progress = False

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["http://127.0.0.1", "http://localhost", "http://127.0.0.1:8787", "http://localhost:8787"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.add_middleware(LocalRequestGuard)

    # -------------------------------------------------- health / catalog --- #
    @app.get("/api/health")
    async def health():
        return {"status": "ok", "time": time.time()}

    @app.get("/api/catalog")
    async def get_catalog():
        return catalog.get_catalog()

    @app.post("/api/prompt-coach", response_model=PromptCoachResult)
    async def prompt_coach(req: PromptCoachRequest) -> PromptCoachResult:
        return await recommend_prompt(req)

    @app.post("/api/paseo/prompt-coach", response_model=PromptCoachResult)
    async def paseo_prompt_coach(req: PromptCoachRequest) -> PromptCoachResult:
        return await recommend_prompt(req, subscription_only=True)

    # ------------------------------------------------------ fleet ---------- #
    @app.get("/api/fleet/status")
    async def fleet_status():
        await app.state.router.refresh_snapshots()
        return _fleet_status(app)

    @app.post("/api/fleet/refresh")
    async def fleet_refresh():
        await app.state.router.refresh_snapshots(force=True)
        status = _fleet_status(app)
        await _broadcast(app, {"type": "fleet_update", "data": status})
        return status

    @app.get("/api/fleet/parity")
    async def fleet_parity():
        try:
            return await app.state.bridge.fetch_parity_report()
        except Exception:
            raise HTTPException(status_code=502, detail="Modal parity inspection failed") from None

    @app.put("/api/fleet/policy")
    async def fleet_policy(payload: dict[str, Any]):
        current = app.state.db.get_policy().model_dump()
        try:
            patch = RoutingPolicy.model_validate(payload).model_dump(exclude_unset=True)
        except ValidationError:
            raise HTTPException(status_code=422, detail="Invalid routing policy") from None
        if "account_enabled" in patch:
            patch["account_enabled"] = {**current["account_enabled"], **patch["account_enabled"]}
        policy = RoutingPolicy.model_validate({**current, **patch})
        app.state.db.set_policy(policy)
        app.state.bridge.set_policy(policy)
        return policy.model_dump()

    @app.post("/api/fleet/kill")
    async def fleet_kill(req: KillSwitchRequest):
        if req.mode == "hard_apps" and not req.confirm_hard_stop:
            raise HTTPException(status_code=400, detail="Hard stop requires confirmation")
        if app.state.kill_in_progress:
            raise HTTPException(status_code=409, detail="Kill switch already running")
        app.state.kill_in_progress = True
        try:
            jobs = list(app.state.job_tasks.items())
            for _, task in jobs:
                task.cancel()
            await asyncio.gather(*(task for _, task in jobs), return_exceptions=True)
            for job_id, _ in jobs:
                # A task can be cancelled before its coroutine enters the runner.
                job = app.state.db.get_job(job_id)
                if job and job["status"] in {"queued", "routing", "running"}:
                    await _update_job(job, status="cancelled", stage="Cancelled")
            result = await app.state.bridge.execute_kill_switch(req)
        except Exception:
            raise HTTPException(status_code=502, detail="Modal kill switch failed") from None
        finally:
            app.state.kill_in_progress = False
        await _broadcast(app, {"type": "toast", "data": {"level": "warning", "message": f"Kill switch ran in {req.mode} mode"}})
        return result

    @app.post("/api/fleet/warm")
    async def fleet_warm(payload: dict[str, Any]):
        pin = payload.get("pin_account") or payload.get("profile")
        if pin is not None and not isinstance(pin, str):
            raise HTTPException(status_code=400, detail="Account pin must be a string")
        engine = payload.get("engine")
        if not isinstance(engine, str):
            raise HTTPException(status_code=400, detail="engine is required")
        try:
            app_name, _, _ = app.state.bridge.warm_target(engine)
        except KeyError:
            raise HTTPException(status_code=400, detail="Unknown warm engine") from None

        gpu = "H200" if engine in {"qwen_2511", "wan22_i2v"} else "H100"
        job = _new_job("warm", engine, gpu, 30.0)
        try:
            result = await _start_job(
                job, app_name, gpu, 30.0, pin,
                lambda profile: app.state.bridge.call_warm(profile, engine),
            )
        except asyncio.CancelledError:
            if asyncio.current_task().cancelling():
                raise
            raise HTTPException(status_code=409, detail="Warm job cancelled") from None
        if result is None:
            raise HTTPException(status_code=503, detail=job["error"])
        return result

    # ------------------------------------------------------- websocket ----- #
    @app.websocket("/ws/telemetry")
    async def ws_telemetry(ws: WebSocket):
        await ws.accept()
        app.state.ws_clients.add(ws)
        try:
            while True:
                await ws.receive_text()
        except WebSocketDisconnect:
            app.state.ws_clients.discard(ws)

    # -------------------------------------------------------- job runners -- #
    def _new_job(kind, engine, gpu, runtime, prompt="", params=None, **size):
        if app.state.kill_in_progress:
            raise HTTPException(status_code=409, detail="Kill switch running")
        now = time.time()
        job = JobRecord(
            id=uuid.uuid4().hex, kind=kind, engine=engine, status="queued",
            gpu=gpu, prompt=prompt, params=params or {},
            est_cost_usd=CreditRouter.estimate_job_cost(gpu, runtime, **size),
            created_at=now, updated_at=now,
        )
        return app.state.db.upsert_job(job.model_dump())

    async def _update_job(job, **changes):
        job.update(changes, updated_at=time.time())
        saved = app.state.db.upsert_job(job)
        await _broadcast(app, {"type": "job_update", "data": saved})

    def _start_job(job, *args, **kwargs):
        job_id = job["id"]
        task = asyncio.create_task(_run_job(job, *args, **kwargs))
        app.state.job_tasks[job_id] = task
        task.add_done_callback(lambda _: app.state.job_tasks.pop(job_id, None))
        return task

    async def _run_job(job, app_name, gpu, runtime, pin, call, save=None, **size):
        try:
            return await _route_job(job, app_name, gpu, runtime, pin, call, save, **size)
        except asyncio.CancelledError:
            if job["status"] in {"queued", "routing", "running"}:
                await _update_job(job, status="cancelled", stage="Cancelled")
            raise
        except Exception as exc:
            await _update_job(job, status="failed", stage="Failed", error=f"{type(exc).__name__}: Job failed")
            return None

    async def _route_job(job, app_name, gpu, runtime, pin, call, save, **size):
        router: CreditRouter = app.state.router
        await _update_job(job, status="routing", stage="Routing")
        await router.refresh_snapshots()
        tried: set[str] = set()
        error = "No eligible account"
        while True:
            try:
                profile, note = router.select_account(app_name, gpu, runtime, pin_account=pin, exclude=tried, **size)
                cost = router.estimate_for_profile(profile, app_name, gpu, runtime, **size)
                router.reserve_for_profile(profile, job["id"], cost)
            except NoEligibleAccountError:
                break

            tried.add(profile)
            started = False
            try:
                await _update_job(
                    job, status="running", stage="Warming" if save is None else "Generating",
                    account=profile, failover_note=note or job["failover_note"], est_cost_usd=cost,
                )
                started = True
                result = await call(profile)
            except ValueError:
                error = "Invalid job input"
                break
            except Exception as exc:
                status_code = getattr(exc, "status_code", None)
                if status_code == 400 or getattr(getattr(exc, "response", None), "status_code", None) == 400:
                    error = "Invalid job input"
                    break
                error = f"{type(exc).__name__}: Modal {job['kind']} request failed on {profile}"
                router.mark_error(profile, app_name)
                await _update_job(job, status="routing", stage="Failover", account=None, failover_note=error)
                continue
            finally:
                router.release_for_profile(job["id"], incurred=started)

            outputs = save(job, profile, result) if save else []
            await _update_job(
                job, status="completed", stage="Done", output_ids=outputs,
                duration_sec=result.get("duration_sec"), gpu=result.get("gpu") or gpu,
            )
            return result

        await _update_job(job, status="failed", stage="Failed", error=error)
        return None

    def _read_gallery_image(item_id, *, check_source=False):
        item = app.state.db.get_gallery_item(item_id) if item_id else None
        if check_source and item_id:
            path = _gallery_output_path(item) if item and item["kind"] in {"image", "edit"} else None
            if path is None:
                raise HTTPException(status_code=400, detail="Gallery source image is unavailable")
            try:
                return path.read_bytes()
            except OSError:
                raise HTTPException(status_code=400, detail="Gallery source image is unavailable") from None
        return Path(item["file_path"]).read_bytes() if item and Path(item["file_path"]).is_file() else None

    def _save_outputs(job, profile, result, directory, req):
        if isinstance(result.get("result"), dict):
            result = result["result"]
        kind = job["kind"]
        files = _extract_outputs(result, video=kind == "video")
        if not files:
            raise ValueError("Modal returned no media")
        directory.mkdir(parents=True, exist_ok=True)
        output_ids = []
        for index, media in enumerate(files):
            params = job["params"].copy()
            for key in ("width", "height", "num_frames", "fps", "checkpoint"):
                if result.get(key) is not None:
                    params[key] = result[key]
            seeds = result.get("seeds") or []
            seed = seeds[index] if index < len(seeds) else result.get("seed")
            if seed is not None:
                params["seed"] = seed

            item_id = uuid.uuid4().hex
            suffix = "mp4" if kind == "video" else "png"
            fname = f"{job['id']}_{index}.{suffix}"
            path = directory / fname
            path.write_bytes(media)
            app.state.db.insert_gallery_item({
                "id": item_id, "kind": kind, "engine": job["engine"],
                "account": profile, "gpu": result.get("gpu") or job["gpu"],
                "prompt": req.prompt, "negative_prompt": req.negative_prompt,
                "params": params, "file_path": str(path),
                "url": f"/outputs/{directory.name}/{fname}",
                "width": params.get("width"), "height": params.get("height"),
                "duration_sec": result.get("duration_sec"),
                "parent_id": getattr(req, "gallery_item_id", None),
            })
            output_ids.append(item_id)
        return output_ids

    def _queue_generation(kind, req, app_name, directory, call):
        params = req.model_dump(exclude={
            "engine", "prompt", "negative_prompt", "pin_account",
            "init_image_b64", "extra_reference_b64s", "ref_images_b64",
        })
        gpu, runtime, size = _generation_cost_inputs(req)
        job = _new_job(kind, req.engine, gpu, runtime, req.prompt, params, **size)
        _start_job(
            job.copy(), app_name, gpu, runtime, req.pin_account, call,
            lambda record, profile, result: _save_outputs(record, profile, result, directory, req),
            **size,
        )
        return job

    def _validate_loras(req, *, error_detail=None):
        try:
            validate_loras_for_engine(req.engine, req.model_dump()["loras"])
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=error_detail or str(exc)) from None

    def _initial_image(req, *, required, check_source=False):
        if req.init_image_b64 is not None:
            return _decode_image(req.init_image_b64)
        image = _read_gallery_image(req.gallery_item_id, check_source=check_source)
        if required and not image:
            raise HTTPException(status_code=400, detail="An initial image is required")
        return image

    def _image_references(req, *, check_source=False):
        refs = [_decode_image(ref) for ref in req.ref_images_b64]
        refs += [
            image for rid in req.reference_image_ids
            if (image := _read_gallery_image(rid, check_source=check_source))
        ]
        return refs

    def _edit_inputs(req, *, check_source=False):
        init = _initial_image(req, required=True, check_source=check_source)
        refs = [_decode_image(ref) for ref in (*req.extra_reference_b64s, *req.ref_images_b64)]
        return init, refs

    def _video_input(req, *, check_source=False):
        init = _initial_image(
            req, required=req.mode == "i2v" or req.engine == "wan22_i2v", check_source=check_source,
        )
        for ref in req.ref_images_b64:
            _decode_image(ref)
        return init

    @app.post("/api/media/estimate", response_model=MediaEstimateResponse)
    async def media_estimate(body: Request):
        try:
            spec = MediaEstimateRequest.model_validate(await body.json())
        except ValueError:
            raise HTTPException(status_code=422, detail="Expected a media kind and generation payload") from None
        schema = {"image": ImageGenerateRequest, "edit": ImageEditRequest, "video": VideoGenerateRequest}[spec.kind]
        if spec.payload.keys() - schema.model_fields.keys():
            raise HTTPException(status_code=422, detail="Payload contains unsupported generation settings")
        try:
            req = schema.model_validate(spec.payload)
        except ValidationError as exc:
            fields = ", ".join(dict.fromkeys(str(error["loc"][0]) for error in exc.errors(include_input=False)))
            raise HTTPException(status_code=422, detail=f"Invalid generation settings: {fields}") from None

        if isinstance(req, (ImageGenerateRequest, VideoGenerateRequest)):
            _validate_loras(req, error_detail="One or more LoRAs are unavailable for this model")
            if req.width % 32 or req.height % 32:
                raise HTTPException(status_code=400, detail="Width and height must be divisible by 32")
        if isinstance(req, ImageGenerateRequest):
            if req.reference_image_ids or req.ref_images_b64:
                if req.engine != "flux3_klein":
                    raise HTTPException(status_code=400, detail="Generation reference images require FLUX.3 Klein")
                if len(req.reference_image_ids) + len(req.ref_images_b64) > 10:
                    raise HTTPException(status_code=400, detail="At most 10 reference images are supported")
            _image_references(req, check_source=True)
        elif isinstance(req, ImageEditRequest):
            ref_count = len(req.extra_reference_b64s) + len(req.ref_images_b64)
            if ref_count and req.engine != "flux3_klein":
                raise HTTPException(status_code=400, detail="Extra edit references require FLUX.3 Klein")
            if ref_count >= 10:
                raise HTTPException(status_code=400, detail="At most 10 reference images are supported")
            _edit_inputs(req, check_source=True)
        else:
            if req.engine == "wan22_i2v" and req.mode != "i2v":
                raise HTTPException(status_code=400, detail="Wan 2.2 requires image-to-video mode")
            if req.ref_images_b64:
                raise HTTPException(status_code=400, detail="Video generation supports one initial image")
            stride = 8 if req.engine == "ltx23" else 4
            if (req.num_frames - 1) % stride:
                raise HTTPException(status_code=400, detail=f"Frame count must be a multiple of {stride} plus one")
            _video_input(req, check_source=True)

        gpu, runtime, size = _generation_cost_inputs(req)
        return MediaEstimateResponse(
            estimatedUsd=CreditRouter.estimate_job_cost(gpu, runtime, **size), gpu=gpu,
        )

    @app.post("/api/image/generate", status_code=201, response_model=JobRecord)
    async def image_generate(req: ImageGenerateRequest):
        _validate_loras(req)
        if req.checkpoint is None and req.engine in IMAGE_CHECKPOINT_DEFAULTS:
            req = req.model_copy(update={"checkpoint": IMAGE_CHECKPOINT_DEFAULTS[req.engine]})
        refs = _image_references(req)
        return _queue_generation(
            "image", req, "studio-image-service", IMAGE_DIR,
            lambda profile: app.state.bridge.call_image_generate(profile, req, refs),
        )

    @app.post("/api/image/edit", status_code=201, response_model=JobRecord)
    async def image_edit(req: ImageEditRequest):
        init, refs = _edit_inputs(req)
        app_name = "studio-edit-service" if req.engine == "qwen_2511" else "studio-image-service"
        return _queue_generation(
            "edit", req, app_name, EDIT_DIR,
            lambda profile: app.state.bridge.call_image_edit(profile, req, init, refs),
        )

    @app.post("/api/video/generate", status_code=201, response_model=JobRecord)
    async def video_generate(req: VideoGenerateRequest):
        _validate_loras(req)
        if req.seed is None:
            req = req.model_copy(update={"seed": secrets.randbelow(2**31)})
        init = _video_input(req)
        app_name = "wan-video" if req.engine == "wan22_i2v" else "ltx-video"
        return _queue_generation(
            "video", req, app_name, VIDEO_DIR,
            lambda profile: app.state.bridge.call_video_generate(profile, req, init),
        )

    @app.get("/api/jobs")
    async def list_jobs():
        return {"jobs": app.state.db.list_jobs()}

    @app.get("/api/jobs/{job_id}")
    async def get_job(job_id: str):
        job = app.state.db.get_job(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="job not found")
        return job

    # ---------------------------------------------------- gallery ---------- #
    @app.get("/api/gallery")
    async def list_gallery(
        kind: str | None = None, engine: str | None = None, account: str | None = None,
        starred: bool | None = None, q: str | None = None,
    ):
        return {"items": app.state.db.list_gallery_items(
            kind=kind, engine=engine, account=account, starred=starred, q=q,
        )}

    @app.get("/api/gallery/{item_id}")
    async def get_gallery_item(item_id: str):
        item = app.state.db.get_gallery_item(item_id)
        if not item:
            raise HTTPException(status_code=404, detail="Gallery item not found")
        path = _gallery_output_path(item)
        if path is None:
            raise HTTPException(status_code=404, detail="Gallery output not found")
        output = path.relative_to(OUTPUT_DIR.resolve()).as_posix()
        return {"id": item["id"], "kind": item["kind"], "url": f"/outputs/{output}"}

    @app.post("/api/gallery/{item_id}/star")
    async def star_gallery(item_id: str):
        item = app.state.db.get_gallery_item(item_id)
        if not item:
            raise HTTPException(status_code=404, detail="item not found")
        app.state.db.set_gallery_starred(item_id, not item["starred"])
        return app.state.db.get_gallery_item(item_id)

    @app.delete("/api/gallery/{item_id}")
    async def delete_gallery(item_id: str):
        item = app.state.db.get_gallery_item(item_id)
        if not item:
            raise HTTPException(status_code=404, detail="item not found")
        root = OUTPUT_DIR.resolve()
        path = Path(item["file_path"]).resolve()
        if path == root or not path.is_relative_to(root):
            raise HTTPException(status_code=403, detail="Gallery file is outside the output directory")
        try:
            path.unlink(missing_ok=True)
        except OSError:
            raise HTTPException(status_code=500, detail="Could not remove gallery file") from None
        app.state.db.delete_gallery_item(item_id)
        return {"ok": True}

    # -------------------------------------------------------- chat --------- #
    @app.get("/api/chat/conversations")
    async def list_conversations():
        return {"conversations": app.state.db.list_conversations()}

    @app.delete("/api/chat/conversations/{conv_id}")
    async def delete_conversation(conv_id: str):
        if not app.state.db.delete_conversation(conv_id):
            raise HTTPException(status_code=404, detail="conversation not found")
        return {"ok": True}

    @app.post("/api/chat")
    @app.post("/api/chat/completions")
    async def chat_completions(req: ChatRequest):
        profile, note, cost = await _select_chat_account(req.model, req.pin_account, req.max_tokens)
        db: StudioDB = app.state.db
        conv_id = req.conversation_id or uuid.uuid4().hex
        if db.get_conversation(conv_id) is None:
            title = next((m.content[:80] for m in req.messages if m.role == "user" and isinstance(m.content, str)), "New conversation")
            db.create_conversation(conv_id, title=title, model=req.model)

        # Studio sends the entire thread on each turn. Match its persisted prefix.
        history = [m for m in db.list_messages(conv_id) if m["role"] != "system"]
        incoming = [m for m in req.messages if m.role != "system"]
        prefix = 0
        for saved, message in zip(history, incoming):
            if (saved["role"], saved["content"]) != (message.role, message.content):
                break
            prefix += 1
        for message in incoming[prefix:]:
            db.add_message(conv_id, message.role, message.content)

        payload = req.model_dump(include={"model", "messages", "temperature", "max_tokens"})
        payload["stream"] = True
        envelope = {"account": profile, "model": req.model, "conversation_id": conv_id}

        async def event_stream() -> AsyncIterator[bytes]:
            parts = []
            error = None
            try:
                async with aclosing(_chat_stream(profile, req.model, payload, cost)) as upstream:
                    async for chunk in _sse_chunks(upstream):
                        for choice in chunk.get("choices", [])[:1]:
                            delta = choice.get("delta", {}).get("content")
                            if isinstance(delta, str) and delta:
                                parts.append(delta)
                                yield _sse_event(delta=delta, done=False, **envelope)
            except Exception:
                error = "Modal chat request failed"
            finally:
                if parts:
                    db.add_message(conv_id, "assistant", "".join(parts))
            terminal = {"error": error} if error else {}
            yield _sse_event(done=True, failover_note=note, **envelope, **terminal)

        return StreamingResponse(
            event_stream(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"},
        )

    async def _select_chat_account(model, pin, max_tokens):
        router = app.state.router
        # Reserve at least 30 seconds and scale for longer requested responses.
        runtime = max(30.0, max_tokens / 32)
        await router.refresh_snapshots()
        sticky, expires = app.state.chat_affinity.get(model, (None, 0.0))
        preferred = pin or (sticky if expires > _affinity_clock() else None)
        try:
            try:
                profile, note = router.select_account(model, "H200", runtime, pin_account=preferred)
            except NoEligibleAccountError:
                if pin or not preferred:
                    raise
                profile, note = router.select_account(model, "H200", runtime)
            cost = router.estimate_for_profile(profile, model, "H200", runtime)
        except NoEligibleAccountError:
            raise HTTPException(status_code=503, detail="No eligible chat account") from None
        _keep_chat_account(model, profile)
        return profile, note, cost

    def _keep_chat_account(model, profile):
        app.state.chat_affinity[model] = (profile, _affinity_clock() + CHAT_AFFINITY_SECS)

    async def _chat_stream(profile, model, payload, cost):
        with app.state.router.reserve_for_chat(profile, cost):
            try:
                async with aclosing(app.state.bridge.stream_vllm_chat(profile, model, payload)) as upstream:
                    async for part in upstream:
                        yield part
            except Exception as exc:
                if not _is_rejected_request(exc):
                    app.state.router.mark_error(profile, model)
                    app.state.chat_affinity.pop(model, None)
                raise
            _keep_chat_account(model, profile)

    # ------------------------------------- OpenAI-compatible proxy --------- #
    @app.get("/v1/models")
    async def v1_models():
        return {
            "object": "list",
            "data": [
                {"id": m["id"], "object": "model", "owned_by": "modal-studio"}
                for m in catalog.LLM_MODELS
            ],
        }

    @app.post("/v1/chat/completions")
    async def v1_chat_completions(req: Request):
        try:
            body = await req.json()
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid JSON body") from None
        if not isinstance(body, dict):
            raise HTTPException(status_code=400, detail="Expected a JSON object")
        model = body.get("model", "uncensored-creative")
        stream = body.get("stream", False)
        max_tokens = body.get("max_completion_tokens", body.get("max_tokens", 2048))
        if (not isinstance(model, str) or model not in {entry["id"] for entry in catalog.LLM_MODELS}
                or type(max_tokens) is not int or not 1 <= max_tokens <= 32768):
            raise HTTPException(status_code=400, detail="Invalid model or token limit")
        pin = body.get("pin_account")
        if pin is not None and not isinstance(pin, str):
            raise HTTPException(status_code=400, detail="Invalid account pin")
        profile, _, cost = await _select_chat_account(model, pin, max_tokens)
        payload = {**body, "model": model}
        payload.pop("pin_account", None)
        if "max_completion_tokens" not in payload:
            payload["max_tokens"] = max_tokens
        upstream = _chat_stream(profile, model, payload, cost)
        first = asyncio.ensure_future(anext(upstream, b""))

        async def events():
            try:
                async with aclosing(upstream):
                    try:
                        while not first.done():
                            yield b": waiting for model\n\n"
                            await asyncio.wait({first}, timeout=CHAT_KEEPALIVE_SECS)
                        yield first.result()
                        async for part in upstream:
                            yield part
                    finally:
                        # The generator cannot close while its first read is still running.
                        first.cancel()
                        await asyncio.gather(first, return_exceptions=True)
            except Exception:
                yield _sse_event(error={"message": "Modal chat request failed"})

        try:
            if stream:
                await asyncio.wait({first}, timeout=CHAT_STATUS_WAIT_SECS)
                if not first.done() or first.exception() is None:
                    return StreamingResponse(events(), media_type="text/event-stream")
            # The upstream returns standard OpenAI JSON when stream is false.
            head = await first
            raw = head + b"".join([part async for part in upstream])
            return JSONResponse(json.loads(raw))
        except NoEligibleAccountError:
            raise HTTPException(status_code=503, detail="No eligible chat account") from None
        except Exception as exc:
            if _is_rejected_request(exc):
                return JSONResponse(
                    {"error": {"message": _upstream_message(exc.response)}},
                    status_code=exc.response.status_code,
                )
            raise HTTPException(status_code=502, detail="Invalid Modal chat response") from None

    # ---------------------------------------------------- static files ----- #
    @app.get("/outputs/{rest:path}")
    async def outputs(rest: str):
        path = (OUTPUT_DIR / rest).resolve()
        if not path.is_relative_to(OUTPUT_DIR.resolve()):
            raise HTTPException(status_code=403, detail="forbidden")
        if not path.is_file():
            raise HTTPException(status_code=404, detail="not found")
        return FileResponse(path)

    if STATIC_DIR.exists():
        app.mount("/", _SPAStaticFiles(directory=STATIC_DIR, html=True), name="static")
    else:
        @app.get("/", response_class=HTMLResponse)
        async def spa_fallback():
            return HTMLResponse(
                "<html><body><h1>Modal Studio</h1>"
                "<p>UI not built yet. Run the frontend build or hit the API "
                "at <code>/api/catalog</code>.</p></body></html>"
            )

    return app


class _SPAStaticFiles(StaticFiles):
    async def get_response(self, path, scope):
        parts = Path(path).parts
        if parts and parts[0] in {"api", "v1", "outputs", "ws"}:
            raise HTTPException(status_code=404)
        try:
            response = await super().get_response(path, scope)
            if response.status_code != 404:
                return response
        except StarletteHTTPException as exc:
            if exc.status_code != 404:
                raise
        if Path(path).suffix:
            raise HTTPException(status_code=404)
        return await super().get_response("index.html", scope)


def _extract_outputs(result: dict, *, video: bool) -> list[bytes]:
    keys = (
        ("mp4_bytes", "videos", "video", "result") if video else
        ("images_png", "image_png", "images", "image", "images_b64", "result")
    )
    for key in keys:
        if key not in result:
            continue
        value = result[key]
        files = value if isinstance(value, list) else [value]
        return [
            media if isinstance(media, bytes) else base64.b64decode(media.split(",", 1)[-1])
            for media in files
        ]
    return []


def _sse_event(**payload) -> bytes:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n".encode()


async def _sse_chunks(upstream) -> AsyncIterator[dict]:
    pending = b""
    async for chunk in upstream:
        lines = (pending + chunk).split(b"\n")
        pending = lines.pop()
        for line in lines:
            if not line.startswith(b"data:"):
                continue
            data = line[5:].strip()
            if data == b"[DONE]":
                return
            if data:
                yield json.loads(data)


app = create_app()


def cli() -> None:
    import uvicorn

    uvicorn.run("studio_backend.main:app", host="127.0.0.1", port=8787)
