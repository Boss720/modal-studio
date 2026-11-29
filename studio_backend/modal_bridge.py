"""Bridge between the local Studio backend and Modal's gRPC client + RPCs.

Reads the four deployment profiles from ``~/.modal.toml`` and the API keys from
``.env.local``. Builds lazy per-profile Modal clients and exposes both
administrative (read-only billing/app/task/volume inspection) and job-
generating (image/edit/video/chat) operations.

**Security:** secrets are read but never logged, echoed, or embedded in any
error message or API response.
"""
from __future__ import annotations

import asyncio
import os
import tomllib
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, AsyncIterator

from dotenv import dotenv_values
from modal_proto import api_pb2
from modal.exception import NotFoundError

try:
    import modal
    from modal.client import _Client
except Exception:  # pragma: no cover - modal is heavy; imported lazily elsewhere
    modal = None  # type: ignore
    _Client = None  # type: ignore

from .schemas import (
    AccountStatus,
    ImageEditRequest,
    ImageGenerateRequest,
    KillSwitchRequest,
    VideoGenerateRequest,
)

IMAGE_CHECKPOINT_DEFAULTS = {"flux_pulsar": "pulsar", "flux_clean": "clean", "pony": "v22"}
# LoRA id -> path inside a volume, for files that are not named <id>.safetensors.
CUSTOM_LORA_PATHS: dict[str, str] = {}
PONY_CHECKPOINT_ALIASES = {"ponyRealism_v22": "v22", "ponyRealism_V11": "v11"}

VLLM_FUNCTIONS = {
    "uncensored-creative": "serve_creative",
    "uncensored-coding": "serve_coding",
    "uncensored-hard": "serve_hard",
}
EXPECTED_VOLUMES = {
    "hf-cache", "vllm-cache", "img-models", "studio-loras",
    "custom-loras", "studio-edit-models", "wan-video-weights",
    "studio-next-models",
}
EXPECTED_SECRETS = {"llm-api-key", "huggingface"}

PROFILES = ("account-a", "account-b", "account-c", "account-d")


class _NoModalError(RuntimeError):
    pass


def _modal_or_raise():
    if modal is None:
        raise _NoModalError("modal is not importable in this environment")
    return modal


class ModalBridge:
    """Encapsulates all Modal interactions for the Studio backend."""

    def __init__(self, modal_toml_path: str | None = None, env_path: str | None = None):
        self._modal_toml_path = str(
            modal_toml_path or os.path.expanduser("~/.modal.toml")
        )
        self._clients: dict[str, Any] = {}
        self._rpc_clients: dict[str, Any] = {}
        self._layout_cache: dict[tuple[str, str, str], str] = {}
        self._policy = None

        self._env = dotenv_values(env_path or Path(__file__).resolve().parents[1] / ".env.local")
        self._llm_api_key = os.getenv("LLM_API_KEY", self._env.get("LLM_API_KEY") or "")

    # -- profile/credential resolution ----------------------------------- #
    def _profile_creds(self, profile: str) -> tuple[str, str]:
        """Return (token_id, token_secret) for Modal control-plane/RPC from ~/.modal.toml."""
        try:
            with open(self._modal_toml_path, "rb") as fh:
                data = tomllib.load(fh)
        except FileNotFoundError:
            raise RuntimeError("Modal config not found") from None
        except (OSError, ValueError):
            raise RuntimeError("Unable to read Modal config") from None

        candidates = [data.get(profile)]
        for section in ("profiles", "environment"):
            nested = data.get(section)
            if isinstance(nested, dict):
                candidates.append(nested.get(profile))
        for entry in candidates:
            if isinstance(entry, dict):
                token_id = entry.get("token_id")
                token_secret = entry.get("token_secret")
                if isinstance(token_id, str) and isinstance(token_secret, str) and token_id and token_secret:
                    return token_id, token_secret
        raise RuntimeError("No credentials found for the Modal profile")

    def proxy_auth_headers(self, profile: str) -> dict[str, str]:
        """Return Modal Proxy Auth headers (wk-... / ws-...) from .env.local or env."""
        suffix = profile.replace("-", "_").upper()
        id_key = f"MODAL_PROXY_KEY_{suffix}"
        secret_key = f"MODAL_PROXY_SECRET_{suffix}"
        token_id = os.getenv(id_key, self._env.get(id_key))
        token_secret = os.getenv(secret_key, self._env.get(secret_key))
        if token_id and token_secret:
            return {"Modal-Key": token_id, "Modal-Secret": token_secret}
        raise RuntimeError(f"Missing Modal Proxy Auth credentials for profile {profile}")

    # -- client management ------------------------------------------------ #
    async def client(self, profile: str):
        if profile in self._clients:
            return self._clients[profile]
        token_id, token_secret = self._profile_creds(profile)
        _modal_or_raise()
        client = await _Client.from_credentials(token_id, token_secret)
        if getattr(client, "stub", None) is None and hasattr(client, "_open"):
            await client._open()
        self._clients[profile] = client
        return client

    async def rpc_client(self, profile: str):
        """Return public synchronicity-wrapped modal.Client for Cls/Function RPC calls."""
        if profile in self._rpc_clients:
            return self._rpc_clients[profile]
        if profile in self._clients and not isinstance(self._clients[profile], _Client):
            return self._clients[profile]
        token_id, token_secret = self._profile_creds(profile)
        m = _modal_or_raise()
        client = await m.Client.from_credentials.aio(token_id, token_secret)
        self._rpc_clients[profile] = client
        return client

    # -- policy passthrough ---------------------------------------------- #
    def set_policy(self, policy: Any) -> None:
        self._policy = policy

    def get_policy(self):
        return self._policy

    # -- administrative snapshots ---------------------------------------- #
    async def fetch_account_snapshot(self, profile: str) -> AccountStatus:
        """Read-only billing + task + app + volume inspection."""
        client = await self.client(profile)
        billing_req = api_pb2.WorkspaceBillingSummaryRequest()
        billing_req.start_timestamp.FromDatetime(
            datetime.now(timezone.utc).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        )
        billing, deployments = await asyncio.gather(
            client.stub.WorkspaceBillingSummary(billing_req),
            client.stub.AppList(api_pb2.AppListRequest(environment_name="main")),
        )
        breakdown = dict(getattr(billing, "metered_cost_breakdown", {}) or {})
        if "Deployed Apps" in breakdown or "Ephemeral Apps" in breakdown:
            spent = float(breakdown.get("Deployed Apps", 0.0)) + float(breakdown.get("Ephemeral Apps", 0.0))
        else:
            adj = dict(getattr(billing, "adjustments", {}) or {})
            free_storage = float(adj.get("Free Storage", 0.0))
            free_egress = float(adj.get("Network Egress Allowance", 0.0))
            spent = max(0.0, float(billing.metered_cost or 0.0) + free_storage + free_egress)
        overage = float(getattr(billing, "billed_cost", 0.0) or 0.0)

        apps = [app for app in deployments.apps if app.state == api_pb2.APP_STATE_DEPLOYED]
        deployed_apps = [app.description or getattr(app, "name", "") or app.app_id for app in apps]
        warm_tasks = [
            {"app_name": app.description or getattr(app, "name", "") or app.app_id, "count": app.n_running_tasks}
            for app in apps
            if app.n_running_tasks
        ]
        monthly = 30.0
        remaining = max(0.0, round(monthly - spent, 4))
        spent = round(spent, 4)
        policy = self._policy
        soft_warn = getattr(policy, "soft_warn_usd", 27.0) if policy else 27.0
        hard_stop = getattr(policy, "hard_stop_usd", 29.5) if policy else 29.5
        if remaining <= 0.0:
            state = "exhausted"
        elif spent >= hard_stop:
            state = "hard_capped"
        elif spent >= soft_warn:
            state = "soft_capped"
        else:
            state = "healthy"

        return AccountStatus(
            profile=profile,
            state=state,
            monthly_credit_usd=monthly,
            compute_spent_usd=spent,
            reported_remaining_usd=remaining,
            effective_remaining_usd=remaining,
            billed_overage_usd=round(overage, 4),
            warm_tasks=warm_tasks,
            deployed_apps=deployed_apps,
            last_updated=datetime.now(timezone.utc).timestamp(),
        )

    async def fetch_parity_report(self) -> dict[str, Any]:
        """Read-only 4x7 parity matrix across the four profiles."""
        from modal_apps.common import EXPECTED_APPS

        async def _one(profile: str) -> tuple[str, dict[str, Any]]:
            try:
                client = await self.client(profile)
                apps_resp, vols_resp, secs_resp = await asyncio.gather(
                    client.stub.AppList(api_pb2.AppListRequest(environment_name="main")),
                    client.stub.VolumeList(api_pb2.VolumeListRequest(environment_name="main")),
                    client.stub.SecretList(api_pb2.SecretListRequest(environment_name="main")),
                )
                deployed_map = {
                    (a.description or a.app_id): a
                    for a in apps_resp.apps
                    if a.state == api_pb2.APP_STATE_DEPLOYED
                }
                async def app_detail(name):
                    deployment = deployed_map.get(name)
                    detail = {"deployed": deployment is not None, "gpu": None,
                              "max_containers": None, "scaledown_window": None}
                    if deployment is not None:
                        detail.update(app_id=deployment.app_id, running_tasks=deployment.n_running_tasks)
                        try:
                            detail.update(await self._inspect_functions(client, deployment.app_id, name))
                        except Exception as exc:
                            detail["inspection_error"] = f"{type(exc).__name__}: App inspection failed"
                    return name, detail

                volumes = {v.label for v in vols_resp.items}
                secrets = {s.label for s in secs_resp.items}
                return profile, {
                    "apps": dict(await asyncio.gather(*(app_detail(name) for name in EXPECTED_APPS))),
                    "deployed_names": sorted(deployed_map),
                    "volumes": sorted(volumes),
                    "secrets": sorted(secrets),
                    "missing_apps": sorted(set(EXPECTED_APPS) - deployed_map.keys()),
                    "missing_volumes": sorted(EXPECTED_VOLUMES - volumes),
                    "missing_secrets": sorted(EXPECTED_SECRETS - secrets),
                }
            except Exception as exc:
                return profile, {"error": f"{type(exc).__name__}: Fleet inventory failed",
                                 "apps": {}, "volumes": [], "secrets": []}

        rows = await asyncio.gather(*(_one(p) for p in PROFILES))
        return {"accounts": dict(rows)}

    async def _inspect_functions(self, client, app_id: str, app_name: str) -> dict:
        response = await client.stub.AppGetLayout(api_pb2.AppGetLayoutRequest(app_id=app_id))
        tags = response.app_layout.function_ids
        if app_name in VLLM_FUNCTIONS:
            tags = [tag for tag in (VLLM_FUNCTIONS[app_name], "serve") if tag in tags][:1]

        async def inspect(tag):
            response = await client.stub.FunctionGet(api_pb2.FunctionGetRequest(
                app_name=app_name, object_tag=tag, environment_name="main",
            ))
            if not response.HasField("function"):
                return None
            function = response.function
            if function.is_method:
                return None
            ranked = [entry.function for entry in function.ranked_functions]
            gpu = list(dict.fromkeys(
                item.resources.gpu_config.gpu_type for item in ranked
                if item.resources.gpu_config.gpu_type
            ))
            settings = function.autoscaler_settings
            return {
                "gpu": gpu or None,
                "max_containers": (
                    settings.max_containers if settings.HasField("max_containers")
                    else function.concurrency_limit or None
                ),
                "scaledown_window": (
                    settings.scaledown_window if settings.HasField("scaledown_window")
                    else function.task_idle_timeout_secs or None
                ),
            }

        results = await asyncio.gather(*(inspect(tag) for tag in tags), return_exceptions=True)
        functions = {tag: result for tag, result in zip(tags, results) if isinstance(result, dict)}
        detail = {"functions": functions}
        if any(isinstance(result, Exception) for result in results):
            detail["inspection_error"] = "Some function metadata could not be retrieved"
        for field in ("gpu", "max_containers", "scaledown_window"):
            values = [result[field] for result in functions.values()]
            if values and all(value == values[0] for value in values) and "inspection_error" not in detail:
                detail[field] = values[0]
        return detail

    # -- RPC helpers ------------------------------------------------------ #
    def _cls_ref(self, app_name: str, cls_name: str, client):
        m = _modal_or_raise()
        return m.Cls.from_name(app_name, cls_name, client=client)

    async def _call_rpc(self, app_name: str, cls_name: str, method: str, profile: str, **kwargs) -> Any:
        client = await self.rpc_client(profile)
        cls = self._cls_ref(app_name, cls_name, client)
        fn = getattr(cls(), method)
        return await fn.remote.aio(**kwargs)

    # -- image generation ------------------------------------------------- #
    async def call_image_generate(
        self,
        profile: str,
        req: ImageGenerateRequest,
        ref_bytes: list[bytes],
    ) -> dict:
        app_name, cls_name, method = self._image_target(req.engine)
        payload = {
            "prompt": req.prompt,
            "negative_prompt": req.negative_prompt,
            "width": req.width,
            "height": req.height,
            "steps": req.steps,
            "guidance_scale": req.guidance_scale,
            "seed": req.seed,
            "num_images": req.num_images,
            "loras": [
                {"id": CUSTOM_LORA_PATHS.get(lora.id, f"{lora.id}.safetensors"), "weight": lora.weight}
                for lora in req.loras
            ],
        }
        if req.engine in IMAGE_CHECKPOINT_DEFAULTS:
            payload["checkpoint"] = req.checkpoint or IMAGE_CHECKPOINT_DEFAULTS[req.engine]
            if req.engine == "pony":
                payload["checkpoint"] = PONY_CHECKPOINT_ALIASES.get(payload["checkpoint"], payload["checkpoint"])
        if req.engine == "flux3_klein":
            del payload["negative_prompt"], payload["loras"]
            payload["reference_images_bytes"] = ref_bytes or None
        result = await self._call_rpc(app_name, cls_name, method, profile, **payload)
        return self._normalize_result(result)

    def _image_target(self, engine: str) -> tuple[str, str, str]:
        mapping = {
            "flux_pulsar": ("studio-image-service", "FluxNsfwService", "generate"),
            "flux_clean": ("studio-image-service", "FluxNsfwService", "generate"),
            "pony": ("studio-image-service", "PonyService", "generate"),
            "chroma1_hd": ("studio-image-service", "ChromaService", "generate"),
            "flux3_klein": ("studio-image-service", "Flux3KleinSfwService", "generate"),
        }
        return mapping[engine]

    # -- image edit ------------------------------------------------------- #
    async def call_image_edit(
        self,
        profile: str,
        req: ImageEditRequest,
        init_bytes: bytes,
        extra_refs: list[bytes],
    ) -> dict:
        app_name, cls_name, method = self._edit_target(req.engine)
        payload = {
            "prompt": req.prompt,
            "negative_prompt": req.negative_prompt,
            "steps": req.steps,
            "true_cfg": req.true_cfg,
            "seed": req.seed,
        }
        payload["init_image_bytes"] = init_bytes
        if req.engine == "flux3_klein":
            del payload["negative_prompt"]
            payload["guidance_scale"] = payload.pop("true_cfg")
            payload["extra_reference_bytes"] = extra_refs or None
        result = await self._call_rpc(app_name, cls_name, method, profile, **payload)
        return self._normalize_result(result)

    def _edit_target(self, engine: str) -> tuple[str, str, str]:
        mapping = {
            "qwen_2511": ("studio-edit-service", "QwenEdit2511Service", "generate"),
            "flux3_klein": ("studio-image-service", "Flux3KleinSfwService", "edit"),
        }
        return mapping[engine]

    # -- video generation ------------------------------------------------- #
    async def call_video_generate(
        self,
        profile: str,
        req: VideoGenerateRequest,
        init_bytes: bytes | None,
    ) -> dict:
        app_name, cls_name, method = self._video_target(req.engine)
        payload = {
            "prompt": req.prompt,
            "negative_prompt": req.negative_prompt,
            "width": req.width,
            "height": req.height,
            "num_frames": req.num_frames,
            "fps": req.fps,
            "steps": req.steps,
            "guidance_scale": req.guidance_scale,
            "seed": req.seed,
            "image_bytes": init_bytes,
        }
        if req.engine == "wan22_i2v":
            # The deployed worker takes paired prefixes, while the catalog lists files.
            pairs = {}
            for lora in req.loras:
                prefix, sep, suffix = lora.id.rpartition("_")
                pair_id = prefix if sep and suffix in {"high", "low"} else lora.id
                pairs.setdefault(pair_id, {"id": pair_id, "weight": lora.weight})
            if req.lightning:
                pairs.pop("lightning", None)
            payload.update(lightning=req.lightning, loras=list(pairs.values()))
        else:
            payload.update(audio_prompt=req.audio_prompt, mode=req.mode)
        result = await self._call_rpc(app_name, cls_name, method, profile, **payload)
        return self._normalize_result(result)

    def _video_target(self, engine: str) -> tuple[str, str, str]:
        mapping = {
            "wan22_i2v": ("wan-video", "Wan22I2VService", "generate"),
            "ltx23": ("ltx-video", "Ltx23Service", "generate"),
        }
        return mapping[engine]

    # -- warm-up ---------------------------------------------------------- #
    def warm_target(self, engine: str) -> tuple[str, str, str]:
        if engine == "qwen_2511":
            app_name, cls_name, _ = self._edit_target(engine)
        elif engine in {"wan22_i2v", "ltx23"}:
            app_name, cls_name, _ = self._video_target(engine)
        else:
            app_name, cls_name, _ = self._image_target(engine)
        return app_name, cls_name, "warm"

    async def call_warm(self, profile: str, engine: str) -> dict:
        result = await self._call_rpc(*self.warm_target(engine), profile)
        return self._normalize_result(result)

    @staticmethod
    def _normalize_result(result: Any) -> dict:
        if isinstance(result, dict):
            return result
        return {"result": result}

    # -- LLM streaming ---------------------------------------------------- #
    async def _web_url(self, profile: str, app_name: str, func_name: str | None = None) -> str:
        function_name = func_name or VLLM_FUNCTIONS.get(app_name, "serve")
        key = (profile, app_name, function_name)
        if key in self._layout_cache:
            return self._layout_cache[key]
        client = await self.rpc_client(profile)
        m = _modal_or_raise()
        try:
            url = await m.Function.from_name(app_name, function_name, environment_name="main", client=client).get_web_url.aio()
        except NotFoundError:
            if func_name is not None or function_name == "serve":
                raise
            url = None
        if not url and func_name is None and function_name != "serve":
            url = await self._web_url(profile, app_name, "serve")
        if not url:
            raise RuntimeError("Modal chat endpoint has no web URL")
        self._layout_cache[key] = url
        return url

    async def stream_vllm_chat(
        self, profile: str, model: str, payload: dict
    ) -> AsyncIterator[bytes]:
        headers = self.proxy_auth_headers(profile)
        base_url = await self._web_url(profile, model)
        headers["Authorization"] = f"Bearer {self._llm_api_key}"
        headers["Content-Type"] = "application/json"

        import httpx

        base = httpx.URL(base_url)

        async def check_origin(request):
            url = request.url
            if (url.scheme, url.host, url.port) != (base.scheme, base.host, base.port):
                raise RuntimeError("Modal chat redirect changed origin")

        async with httpx.AsyncClient(
            timeout=600.0, follow_redirects=True, event_hooks={"request": [check_origin]},
        ) as http:
            async with http.stream(
                "POST", base_url + "/v1/chat/completions", json=payload, headers=headers
            ) as resp:
                if resp.is_error:
                    await resp.aread()  # keep the reason available to the proxy
                resp.raise_for_status()
                async for chunk in resp.aiter_bytes():
                    yield chunk

    # -- kill switch ------------------------------------------------------ #
    async def execute_kill_switch(self, req: KillSwitchRequest) -> dict:
        profiles = req.profiles or list(PROFILES)
        stopped_containers: list[str] = []
        stopped_apps: list[str] = []
        errors: list[str] = []

        if req.mode == "soft_containers":
            for profile in profiles:
                try:
                    client = await self.client(profile)
                    if hasattr(client, "get_task_list"):
                        tasks = await client.get_task_list()
                        for task in tasks:
                            task_id = getattr(task, "task_id", None)
                            if task_id:
                                await client.container_stop(task_id=task_id, graceful=True)
                                stopped_containers.append(f"{profile}:{task_id}")
                    else:
                        tasks_resp = await client.stub.TaskList(
                            api_pb2.TaskListRequest(environment_name="main")
                        )
                        for task in tasks_resp.tasks:
                            if task.task_id:
                                await client.stub.ContainerStop(
                                    api_pb2.ContainerStopRequest(task_id=task.task_id, graceful=True)
                                )
                                stopped_containers.append(f"{profile}:{task.task_id}")
                except Exception as exc:
                    errors.append(f"{profile}: {type(exc).__name__}: Modal stop failed")

        elif req.mode == "hard_apps":
            if not req.confirm_hard_stop:
                raise ValueError("hard_apps requires confirm_hard_stop=True")
            for profile in profiles:
                try:
                    client = await self.client(profile)
                    if hasattr(client, "get_app_list"):
                        apps = await client.get_app_list()
                        for app in apps:
                            await client.app_stop(app.name)
                            stopped_apps.append(f"{profile}:{app.name}")
                    else:
                        apps_resp = await client.stub.AppList(
                            api_pb2.AppListRequest(environment_name="main")
                        )
                        for app in apps_resp.apps:
                            if app.state == api_pb2.APP_STATE_DEPLOYED:
                                await client.stub.AppStop(
                                    api_pb2.AppStopRequest(
                                        app_id=app.app_id,
                                        source=api_pb2.APP_STOP_SOURCE_CLI,
                                    )
                                )
                                stopped_apps.append(f"{profile}:{app.description or app.app_id}")
                except Exception as exc:
                    errors.append(f"{profile}: {type(exc).__name__}: Modal stop failed")

        return {
            "mode": req.mode,
            "stopped": stopped_containers + stopped_apps,
            "stopped_containers": stopped_containers,
            "stopped_apps": stopped_apps,
            "errors": errors,
        }
