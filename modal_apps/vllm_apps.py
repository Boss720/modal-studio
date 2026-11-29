"""vLLM inference endpoints for 3 uncensored models (H100 → H200 → L40S, Proxy Auth enabled)."""
from __future__ import annotations

import os
import shlex
import subprocess

import modal

from modal_apps.common import (
    DEFAULT_MAX_CONTAINERS,
    DEFAULT_SCALEDOWN_SECS,
    GPU_VLLM,
    MODELS,
    MOUNT_HF_CACHE,
    MOUNT_VLLM_CACHE,
    SECRET_HUGGINGFACE,
    SECRET_LLM_API_KEY,
    VOL_HF_CACHE,
    VOL_VLLM_CACHE,
)


def make_vllm_image() -> modal.Image:
    """Build isolated vLLM image supporting Gemma 4, Qwen 3.6 MoE, and Qwen 3.8 MTP."""
    return (
        modal.Image.from_registry(
            "nvidia/cuda:12.8.1-devel-ubuntu22.04", add_python="3.12"
        )
        .uv_pip_install("vllm", "huggingface_hub", "hf_transfer", "transformers", "accelerate")
        .env(
            {
                "HF_HUB_ENABLE_HF_TRANSFER": "1",
                "HF_HOME": MOUNT_HF_CACHE,
                "VLLM_CACHE_ROOT": MOUNT_VLLM_CACHE,
                "FLASHINFER_WORKSPACE_BASE": MOUNT_VLLM_CACHE,
                "VLLM_USE_FLASHINFER_SAMPLER": "0",
            }
        )
        .add_local_python_source("modal_apps")
    )


VLLM_IMAGE = make_vllm_image()


def _agent_args(tool_parser: str, reasoning_parser: str) -> list[str]:
    """Flags that let OpenAI-compatible agents receive tool calls and separate reasoning."""
    return [
        "--enable-auto-tool-choice",
        "--tool-call-parser", tool_parser,
        "--reasoning-parser", reasoning_parser,
    ]


GEMMA4_AGENT_ARGS = _agent_args("gemma4", "gemma4")
QWEN3_AGENT_ARGS = _agent_args("qwen3_coder", "qwen3")


def _spawn_vllm(
    model_id: str,
    served_name: str,
    enable_mtp: bool = False,
    extra_args: list[str] | None = None,
) -> None:
    """Start vLLM OpenAI-compatible server in background for @modal.web_server."""
    api_key = os.environ.get("LLM_API_KEY", "")
    if not api_key.strip():
        raise RuntimeError("LLM_API_KEY secret is required and missing")
    cmd = [
        "vllm",
        "serve",
        model_id,
        "--host",
        "0.0.0.0",
        "--port",
        "8000",
        "--served-model-name",
        served_name,
        "--enable-prefix-caching",
        "--trust-remote-code",
        "--gpu-memory-utilization",
        "0.90",
        "--max-model-len",
        "65536",
        "--enforce-eager",
        "--api-key",
        api_key,
    ]
    if enable_mtp and os.environ.get("ENABLE_MTP", "1") == "1":
        cmd.extend(
            [
                "--speculative-config",
                '{"method":"mtp","num_speculative_tokens":1}',
            ]
        )
    if extra_args:
        cmd.extend(extra_args)
    print(f"[vllm] launching {served_name} ({model_id}): {' '.join(shlex.quote(c) for c in cmd if c != api_key)}")
    subprocess.Popen(cmd)


# =============================================================================
# uncensored-creative (Gemma 4 31B AWQ W4A16)
# =============================================================================
app_creative = modal.App("uncensored-creative")


@app_creative.function(
    image=VLLM_IMAGE,
    gpu=GPU_VLLM,
    max_containers=DEFAULT_MAX_CONTAINERS,
    scaledown_window=DEFAULT_SCALEDOWN_SECS,
    timeout=3600,
    volumes={MOUNT_HF_CACHE: VOL_HF_CACHE, MOUNT_VLLM_CACHE: VOL_VLLM_CACHE},
    secrets=[SECRET_LLM_API_KEY, SECRET_HUGGINGFACE],
)
@modal.concurrent(max_inputs=32)
@modal.web_server(port=8000, startup_timeout=600, requires_proxy_auth=True)
def serve_creative():
    _spawn_vllm(
        MODELS["uncensored-creative"],
        "uncensored-creative",
        enable_mtp=False,
        extra_args=GEMMA4_AGENT_ARGS,
    )


@app_creative.function(
    image=VLLM_IMAGE,
    cpu=2,
    memory=4096,
    timeout=1800,
    volumes={MOUNT_HF_CACHE: VOL_HF_CACHE},
    secrets=[SECRET_HUGGINGFACE],
)
def download_creative(model_id: str = MODELS["uncensored-creative"]):
    from huggingface_hub import snapshot_download

    snapshot_download(model_id)
    VOL_HF_CACHE.commit()


# =============================================================================
# uncensored-coding (Qwen 3.6 35B-A3B GPTQ-Int4 MTP)
# =============================================================================
app_coding = modal.App("uncensored-coding")


@app_coding.function(
    image=VLLM_IMAGE,
    gpu=GPU_VLLM,
    max_containers=DEFAULT_MAX_CONTAINERS,
    scaledown_window=DEFAULT_SCALEDOWN_SECS,
    timeout=3600,
    volumes={MOUNT_HF_CACHE: VOL_HF_CACHE, MOUNT_VLLM_CACHE: VOL_VLLM_CACHE},
    secrets=[SECRET_LLM_API_KEY, SECRET_HUGGINGFACE],
)
@modal.concurrent(max_inputs=32)
@modal.web_server(port=8000, startup_timeout=600, requires_proxy_auth=True)
def serve_coding():
    # Marlin INT4 MoE kernels avoid NVRTC JIT failures on H100; Triton GDN prefill
    # skips FlashInfer JIT compilation on cold start.
    _spawn_vllm(
        MODELS["uncensored-coding"],
        "uncensored-coding",
        enable_mtp=False,
        extra_args=[
            "--moe-backend", "marlin", "--gdn-prefill-backend", "triton", *QWEN3_AGENT_ARGS,
        ],
    )


@app_coding.function(
    image=VLLM_IMAGE,
    cpu=2,
    memory=4096,
    timeout=1800,
    volumes={MOUNT_HF_CACHE: VOL_HF_CACHE},
    secrets=[SECRET_HUGGINGFACE],
)
def download_coding(model_id: str = MODELS["uncensored-coding"]):
    from huggingface_hub import snapshot_download

    snapshot_download(model_id)
    VOL_HF_CACHE.commit()


# =============================================================================
# uncensored-hard (Qwen 3.8 27B AWQ MTP)
# =============================================================================
app_hard = modal.App("uncensored-hard")


@app_hard.function(
    image=VLLM_IMAGE,
    gpu=GPU_VLLM,
    max_containers=DEFAULT_MAX_CONTAINERS,
    scaledown_window=DEFAULT_SCALEDOWN_SECS,
    timeout=3600,
    volumes={MOUNT_HF_CACHE: VOL_HF_CACHE, MOUNT_VLLM_CACHE: VOL_VLLM_CACHE},
    secrets=[SECRET_LLM_API_KEY, SECRET_HUGGINGFACE],
)
@modal.concurrent(max_inputs=32)
@modal.web_server(port=8000, startup_timeout=600, requires_proxy_auth=True)
def serve_hard():
    _spawn_vllm(
        MODELS["uncensored-hard"],
        "uncensored-hard",
        enable_mtp=True,
        extra_args=QWEN3_AGENT_ARGS,
    )


@app_hard.function(
    image=VLLM_IMAGE,
    cpu=2,
    memory=4096,
    timeout=1800,
    volumes={MOUNT_HF_CACHE: VOL_HF_CACHE},
    secrets=[SECRET_HUGGINGFACE],
)
def download_hard(model_id: str = MODELS["uncensored-hard"]):
    from huggingface_hub import snapshot_download

    snapshot_download(model_id)
    VOL_HF_CACHE.commit()
