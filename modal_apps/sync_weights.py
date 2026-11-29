"""Cloud-side idempotent CPU sync jobs for Modal Studio volumes.

All functions run on lightweight CPU containers to avoid GPU cost.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

import modal

from modal_apps.common import (
    MOUNT_EDIT_MODELS,
    MOUNT_HF_CACHE,
    MOUNT_NEXT_MODELS,
    MOUNT_WAN_WEIGHTS,
    MODELS,
    SECRET_HUGGINGFACE,
    VOL_EDIT_MODELS,
    VOL_HF_CACHE,
    VOL_NEXT_MODELS,
    VOL_WAN_WEIGHTS,
)

app = modal.App("studio-sync-weights")

sync_image = (
    modal.Image.debian_slim(python_version="3.12")
    .pip_install("huggingface_hub", "hf_transfer", "httpx")
    .env(
        {
            "HF_HUB_ENABLE_HF_TRANSFER": "1",
            "HF_HOME": MOUNT_HF_CACHE,
        }
    )
    .add_local_python_source("modal_apps")
)


def _civitai_token() -> str | None:
    return os.environ.get("CIVITAI_TOKEN") or os.environ.get("CIVITAI_KEY")


def _write_manifest(base_dir: str, entries: dict[str, Any]) -> None:
    manifest_path = os.path.join(base_dir, "manifest.json")
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(entries, f, indent=2)


@app.function(
    image=sync_image,
    cpu=4,
    memory=8192,
    timeout=3600,
    volumes={MOUNT_NEXT_MODELS: VOL_NEXT_MODELS},
    secrets=[SECRET_HUGGINGFACE],
)
def sync_next_models(models: list[str] | None = None) -> dict[str, Any]:
    """Download missing next-generation models into /next-models idempotently."""
    from huggingface_hub import snapshot_download

    os.makedirs(MOUNT_NEXT_MODELS, exist_ok=True)
    selected = set(models or ["chroma1-hd", "flux3-klein", "ltx-2.3"])
    results: dict[str, Any] = {}

    if "chroma1-hd" in selected:
        target = os.path.join(MOUNT_NEXT_MODELS, "chroma1-hd")
        if not Path(os.path.join(target, "model_index.json")).exists() and not Path(
            os.path.join(target, "config.json")
        ).exists():
            snapshot_download(MODELS["chroma1-hd"], local_dir=target)
            results["chroma1-hd"] = {"status": "synced", "path": target}
        else:
            results["chroma1-hd"] = {"status": "skipped", "path": target, "reason": "already present"}

    if "flux3-klein" in selected:
        target = os.path.join(MOUNT_NEXT_MODELS, "flux3-klein")
        if not Path(os.path.join(target, "model_index.json")).exists() and not Path(
            os.path.join(target, "config.json")
        ).exists():
            snapshot_download(
                MODELS["flux3-klein"],
                local_dir=target,
                ignore_patterns=[
                    "*fp8*",
                    "*FP8*",
                    "*nvfp4*",
                    "*NVFP4*",
                    "*int8*",
                    "*INT8*",
                    "*.gguf",
                ],
            )
            results["flux3-klein"] = {"status": "synced", "path": target}
        else:
            results["flux3-klein"] = {"status": "skipped", "path": target, "reason": "already present"}

    if "ltx-2.3" in selected:
        target = os.path.join(MOUNT_NEXT_MODELS, "ltx-2.3")
        if not Path(os.path.join(target, "model_index.json")).exists() and not Path(
            os.path.join(target, "config.json")
        ).exists():
            snapshot_download(
                MODELS["ltx-2.3"],
                local_dir=target,
                ignore_patterns=["*.gguf", "*fp8*"],
            )
            results["ltx-2.3"] = {"status": "synced", "path": target}
        else:
            results["ltx-2.3"] = {"status": "skipped", "path": target, "reason": "already present"}

    _write_manifest(MOUNT_NEXT_MODELS, results)
    VOL_NEXT_MODELS.commit()
    return {"status": "ok", "synced": results}


@app.function(
    image=sync_image,
    cpu=2,
    memory=4096,
    timeout=3600,
    volumes={MOUNT_HF_CACHE: VOL_HF_CACHE},
    secrets=[SECRET_HUGGINGFACE],
)
def sync_llm_models() -> dict[str, Any]:
    """Cache the three vLLM model repositories in the shared Hugging Face cache."""
    from huggingface_hub import snapshot_download

    repo_ids = [
        MODELS["uncensored-creative"],
        MODELS["uncensored-coding"],
        MODELS["uncensored-hard"],
    ]
    results: dict[str, Any] = {}
    for repo_id in repo_ids:
        snapshot_download(repo_id)
        results[repo_id] = {"status": "cached"}

    VOL_HF_CACHE.commit()
    return {"status": "ok", "cached": results}


@app.function(
    image=sync_image,
    cpu=4,
    memory=8192,
    timeout=3600,
    volumes={MOUNT_EDIT_MODELS: VOL_EDIT_MODELS},
    secrets=[SECRET_HUGGINGFACE],
)
def sync_edit_model() -> dict[str, Any]:
    """Ensure Qwen-Image-Edit-2511 is present in /edit-models/qwen-2511."""
    from huggingface_hub import snapshot_download

    target = os.path.join(MOUNT_EDIT_MODELS, "qwen-2511")
    marker_files = ("studio-prepared.json", "model_index.json")
    if any(Path(os.path.join(target, name)).exists() for name in marker_files):
        return {"status": "skipped", "path": target, "reason": "already present"}

    os.makedirs(target, exist_ok=True)
    snapshot_download(MODELS["qwen-edit-2511"], local_dir=target)
    VOL_EDIT_MODELS.commit()
    return {"status": "synced", "path": target}


@app.function(
    image=sync_image,
    cpu=4,
    memory=8192,
    timeout=3600,
    volumes={MOUNT_WAN_WEIGHTS: VOL_WAN_WEIGHTS},
    secrets=[SECRET_HUGGINGFACE],
)
def sync_wan_model() -> dict[str, Any]:
    """Ensure Wan2.2 I2V A14B Diffusers weights are present in /weights/base."""
    from huggingface_hub import snapshot_download

    target = os.path.join(MOUNT_WAN_WEIGHTS, "base")
    if Path(target).exists() and any(Path(target).iterdir()):
        return {"status": "skipped", "path": target, "reason": "already present"}

    os.makedirs(target, exist_ok=True)
    snapshot_download(MODELS["wan-2.2-i2v"], local_dir=target)
    VOL_WAN_WEIGHTS.commit()
    return {"status": "synced", "path": target}


@app.local_entrypoint()
def main(only: str = "") -> None:
    """Run all 4 CPU-only volume sync jobs in parallel on the active Modal profile."""
    selected = {s.strip() for s in only.split(",") if s.strip()} if only else {"next", "llm", "edit", "wan"}
    handles = {}
    if "next" in selected:
        handles["next"] = sync_next_models.spawn()
    if "llm" in selected:
        handles["llm"] = sync_llm_models.spawn()
    if "edit" in selected:
        handles["edit"] = sync_edit_model.spawn()
    if "wan" in selected:
        handles["wan"] = sync_wan_model.spawn()

    summary = {}
    for key, handle in handles.items():
        summary[key] = handle.get()
        print(f"[SYNC {key}] {summary[key]}")
    print(json.dumps(summary, indent=2))
