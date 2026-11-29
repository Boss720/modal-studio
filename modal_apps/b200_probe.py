"""Blackwell B200 probe for Qwen-Edit and Wan2.2 I2V load time measurements."""
from __future__ import annotations

import time
import os
import modal
from modal_apps.common import (
    VOL_EDIT_MODELS,
    VOL_WAN_WEIGHTS,
    SECRET_HUGGINGFACE,
    MOUNT_EDIT_MODELS,
    MOUNT_WAN_WEIGHTS,
    MODELS,
)


def make_b200_image():
    """Build dedicated Blackwell cu128 image."""
    return (
        modal.Image.from_registry(
            "nvidia/cuda:12.8.1-devel-ubuntu22.04", add_python="3.12"
        )
        .pip_install(
            "torch",
            "torchvision",
            "diffusers",
            "transformers",
            "accelerate",
            "safetensors",
            "peft",
            "pillow",
            "imageio[ffmpeg]",
        )
        .run_commands(
            "pip install --extra-index-url https://download.pytorch.org/whl/cu128 torch torchvision --upgrade"
        )
        .add_local_python_source("modal_apps")
    )


B200_IMAGE = make_b200_image()

app = modal.App("modal-studio-b200-probe")


@app.function(
    image=B200_IMAGE,
    gpu="B200",
    timeout=600,
    max_containers=1,
    scaledown_window=30,
    volumes={MOUNT_EDIT_MODELS: VOL_EDIT_MODELS},
    secrets=[SECRET_HUGGINGFACE],
)
def probe_qwen_edit_b200() -> dict:
    """Probe Qwen-Edit-2511 load and inference timing on B200."""
    start = time.time()

    import torch

    load_start = time.time()
    from diffusers import AutoPipelineForImageEditing

    models_path = "/edit-models"
    if not os.path.exists(models_path):
        models_path = MODELS["qwen-edit-2511"]

    pipe = AutoPipelineForImageEditing.from_pretrained(
        models_path,
        torch_dtype=torch.bfloat16,
        variant="bf16",
        enable_model_cpu_offload=False,
    )
    pipe.to("cuda")
    load_time = time.time() - load_start

    warm_start = time.time()
    import numpy as np

    dummy_image = np.zeros((512, 512, 3), dtype=np.uint8)
    _ = pipe(
        prompt="test",
        image=dummy_image,
        num_inference_steps=2,
    )
    warm_time = time.time() - warm_start

    inference_start = time.time()
    _ = pipe(
        prompt="test inference",
        image=dummy_image,
        num_inference_steps=4,
    )
    inference_time = time.time() - inference_start

    peak_vram = 0.0
    if torch.cuda.is_available():
        peak_vram = torch.cuda.max_memory_allocated(0) / (1024**3)

    gpu_name = "B200" if torch.cuda.is_available() else "CPU"

    return {
        "model": "qwen-edit-2511",
        "gpu": gpu_name,
        "load_time_sec": round(load_time, 3),
        "warm_time_sec": round(warm_time, 3),
        "inference_time_sec": round(inference_time, 3),
        "peak_vram_gb": round(peak_vram, 2),
    }


@app.function(
    image=B200_IMAGE,
    gpu="B200",
    timeout=600,
    max_containers=1,
    scaledown_window=30,
    volumes={MOUNT_WAN_WEIGHTS: VOL_WAN_WEIGHTS},
    secrets=[SECRET_HUGGINGFACE],
)
def probe_wan_b200() -> dict:
    """Probe Wan2.2 I2V load and inference timing on B200."""
    start = time.time()

    import torch

    load_start = time.time()
    from diffusers import WanImageToVideoPipeline

    models_path = "/weights/base"
    if not os.path.exists(models_path):
        models_path = MODELS["wan-2.2-i2v"]

    pipe = WanImageToVideoPipeline.from_pretrained(
        models_path,
        torch_dtype=torch.bfloat16,
    )
    pipe.to("cuda")
    load_time = time.time() - load_start

    warm_start = time.time()
    import numpy as np
    from PIL import Image

    dummy_image = Image.fromarray(np.zeros((832, 480, 3), dtype=np.uint8))
    _ = pipe(
        prompt="test",
        image=dummy_image,
        width=832,
        height=480,
        num_frames=5,
        num_inference_steps=2,
    )
    warm_time = time.time() - warm_start

    inference_start = time.time()
    _ = pipe(
        prompt="test inference",
        image=dummy_image,
        width=832,
        height=480,
        num_frames=5,
        num_inference_steps=4,
    )
    inference_time = time.time() - inference_start

    peak_vram = 0.0
    if torch.cuda.is_available():
        peak_vram = torch.cuda.max_memory_allocated(0) / (1024**3)

    gpu_name = "B200" if torch.cuda.is_available() else "CPU"

    return {
        "model": "wan-2.2-i2v",
        "gpu": gpu_name,
        "load_time_sec": round(load_time, 3),
        "warm_time_sec": round(warm_time, 3),
        "inference_time_sec": round(inference_time, 3),
        "peak_vram_gb": round(peak_vram, 2),
    }
