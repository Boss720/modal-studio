#!/usr/bin/env uv run
"""Benchmark GPU performance for Modal apps.

Uses the real Modal 1.6.4 RPC surface: ``modal.Client.from_credentials.aio``
for the RPC client and ``modal.Cls.from_name(app, cls, client=...)`` +
``<method>.remote.aio(...)`` to call deployed classes across profiles.

Default is a safe ``--dry-run`` (read-only: lists targets and checks the apps
are deployed, spending nothing). GPU calls that can spend credits only run
when ``--execute`` is passed explicitly.

Usage:
    uv run python scripts/benchmark_gpus.py [--dry-run] [--execute]
        [--profiles <p1,p2,...>] [--models <m1,m2,...>] [--include-b200]
"""
from __future__ import annotations

import asyncio
import json
import os
import sys
import time
import tomllib
from pathlib import Path

import modal

from modal.client import _Client

from modal_proto import api_pb2

DEFAULT_PROFILES = ("account-a",)
ALL_PROFILES = ("account-a", "account-b", "account-c", "account-d")

# model key -> (deployed app name, Cls tag in that app)
MODEL_TO_APP: dict[str, tuple[str, str]] = {
    "chroma1_hd": ("studio-image-service", "ChromaService"),
    "flux3_klein": ("studio-image-service", "Flux3KleinSfwService"),
    "pony": ("studio-image-service", "PonyService"),
    "flux_pulsar": ("studio-image-service", "FluxNsfwService"),
    "qwen_edit": ("studio-edit-service", "QwenEdit2511Service"),
    "ltx23": ("ltx-video", "Ltx23Service"),
    "wan22": ("wan-video", "Wan22I2VService"),
}

VRAM_RESIDENT_THRESHOLD_GB = 120.0
GPU_USD_PER_GB_MIN = 0.001  # rough cost knob for estimates


def load_profile_creds(profile: str, modal_toml: str | None = None) -> tuple[str, str]:
    """Return (token_id, token_secret) from a top-level [<profile>] section.

    Never logs or echoes the credential values.
    """
    path = Path(modal_toml or os.path.expanduser("~/.modal.toml"))
    try:
        with path.open("rb") as fh:
            data = tomllib.load(fh)
    except (FileNotFoundError, OSError, ValueError) as exc:
        raise RuntimeError(f"unable to read Modal config ({exc.__class__.__name__})") from None
    section = data.get(profile)
    if not isinstance(section, dict):
        raise RuntimeError(f"profile '{profile}' missing")
    token_id = section.get("token_id")
    token_secret = section.get("token_secret")
    if not (isinstance(token_id, str) and isinstance(token_secret, str) and token_id and token_secret):
        raise RuntimeError(f"profile '{profile}' has incomplete credentials")
    return token_id, token_secret


def get_models(models_arg: str | None) -> list[str]:
    """Parse model list (or default to all known model keys)."""
    if models_arg is None:
        return list(MODEL_TO_APP)
    models = [m.strip() for m in models_arg.split(",") if m.strip()]
    return [m for m in models if m in MODEL_TO_APP] or models


async def get_rpc_client(profile: str):
    """RPC client for calling deployed Cls/Functions on a profile."""
    token_id, token_secret = load_profile_creds(profile)
    return await modal.Client.from_credentials.aio(token_id, token_secret)


async def get_control_client(profile: str) -> _Client:
    """Control-plane client for read-only AppList checks."""
    token_id, token_secret = load_profile_creds(profile)
    return await _Client.from_credentials(token_id, token_secret)


async def list_deployed_apps(profile: str) -> set[str]:
    """Read-only: names of apps currently deployed/ephemeral on a profile."""
    client = await get_control_client(profile)
    resp = await client.stub.AppList(api_pb2.AppListRequest(environment_name="main"))
    return {
        app.description or app.name or app.app_id
        for app in resp.apps
        if app.state in (api_pb2.APP_STATE_DEPLOYED, api_pb2.APP_STATE_EPHEMERAL)
    }


async def benchmark_model(
    model_key: str,
    profile: str,
    include_b200: bool,
    client,
) -> dict:
    """Benchmark a single model via a real Modal RPC call."""
    app_name, cls_name = MODEL_TO_APP.get(model_key, ("uncensored-creative", "ChromaService"))

    result = {
        "model": model_key,
        "app": app_name,
        "cls": cls_name,
        "profile": profile,
        "wall_time_sec": None,
        "gpu_name": None,
        "vram_gb": None,
        "resident": None,
        "cost_estimate_usd": None,
    }

    try:
        cls = modal.Cls.from_name(app_name, cls_name, client=client)
        instance = cls()

        start = time.perf_counter()
        warm = await instance.warm.remote.aio()
        result["wall_time_sec"] = round(time.perf_counter() - start, 3)

        if isinstance(warm, dict):
            result["gpu_name"] = warm.get("gpu")
            result["vram_gb"] = warm.get("vram_gb")
            result["resident"] = warm.get("resident")

        if result["vram_gb"] is None:
            result["resident"] = None
        else:
            result["resident"] = result["vram_gb"] >= VRAM_RESIDENT_THRESHOLD_GB

        if result["gpu_name"] == "B200" and not include_b200:
            result["cost_estimate_usd"] = 0.0
        elif result["vram_gb"] is not None:
            result["cost_estimate_usd"] = round(result["vram_gb"] * GPU_USD_PER_GB_MIN, 4)

    except Exception as exc:
        result["error"] = f"{exc.__class__.__name__}: {exc}"

    return result


async def main(
    profiles: list[str],
    include_b200: bool,
    models: list[str],
    dry_run: bool,
) -> int:
    """Run benchmarks and save results."""
    print(f"Benchmark profiles: {', '.join(profiles)}")
    print(f"Models: {', '.join(models)}")
    if include_b200:
        print("Including B200 probe")
    print("-" * 50)

    unknown = [m for m in models if m not in MODEL_TO_APP]
    if unknown:
        print(f"ERROR: unknown models: {', '.join(unknown)}")
        print(f"Valid models: {', '.join(MODEL_TO_APP)}")
        return 2

    results: list[dict] = []
    exit_code = 0

    for profile in profiles:
        print(f"\nProfile: {profile}")
        try:
            deployed = await list_deployed_apps(profile)
        except Exception as exc:
            print(f"  ERROR: could not list deployed apps: {exc}")
            exit_code = 1
            continue

        for model_key in models:
            app_name, cls_name = MODEL_TO_APP[model_key]
            if app_name not in deployed:
                print(f"  {model_key}: SKIP (app '{app_name}' not deployed on {profile})")
                results.append({
                    "model": model_key, "app": app_name, "cls": cls_name,
                    "profile": profile, "error": "app not deployed",
                })
                continue

            if dry_run:
                print(
                    f"  {model_key}: [DRY-RUN] Would benchmark "
                    f"{app_name}::{cls_name}.warm() on {profile}"
                )
                results.append({
                    "model": model_key, "app": app_name, "cls": cls_name,
                    "profile": profile, "dry_run": True,
                })
                continue

            print(f"  Benchmarking {model_key} ({app_name}::{cls_name})...")
            try:
                rpc_client = await get_rpc_client(profile)
            except Exception as exc:
                print(f"  ERROR: RPC client init failed: {exc}")
                results.append({
                    "model": model_key, "app": app_name, "cls": cls_name,
                    "profile": profile, "error": "rpc client init failed",
                })
                exit_code = 1
                continue

            result = await benchmark_model(model_key, profile, include_b200, rpc_client)
            results.append(result)
            if result.get("error"):
                print(f"  FAILED: {result['error']}")
                exit_code = 1
            else:
                print(
                    f"  OK: {result['wall_time_sec']}s, "
                    f"{result.get('gpu_name')}, {result.get('vram_gb')} GB"
                )

    data_dir = Path(__file__).parent.parent / "data"
    data_dir.mkdir(exist_ok=True)
    output_file = data_dir / "benchmarks.json"
    with output_file.open("w") as f:
        json.dump(results, f, indent=2)

    print("-" * 50)
    print(f"Results saved to {output_file}")
    if dry_run:
        print("DRY-RUN: No GPU calls made, no credits spent. Pass --execute to run.")
    return exit_code


if __name__ == "__main__":
    args = sys.argv[1:]
    dry_run = "--execute" not in args
    include_b200 = "--include-b200" in args
    profiles_arg = None
    models_arg = None
    for arg in args:
        if arg.startswith("--profiles="):
            profiles_arg = arg.split("=", 1)[1]
        elif arg.startswith("--models="):
            models_arg = arg.split("=", 1)[1]
    profiles = [p.strip() for p in profiles_arg.split(",") if p.strip()] if profiles_arg else list(DEFAULT_PROFILES)
    models = get_models(models_arg)
    sys.exit(asyncio.run(main(profiles, include_b200, models, dry_run)))