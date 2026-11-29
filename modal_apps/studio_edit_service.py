"""Modal image editing service powered by Qwen-Image-Edit-2511.

Exposes a single `@app.cls` worker that selects resident vs CPU-offload behaviour
based on available VRAM.
"""
from __future__ import annotations

import io
import os
import time
from typing import Any

import modal

from modal_apps.common import (
    DEFAULT_MAX_CONTAINERS,
    DEFAULT_SCALEDOWN_SECS,
    GPU_EDIT_QWEN,
    MOUNT_EDIT_MODELS,
    MODELS,
    SECRET_HUGGINGFACE,
    VRAM_RESIDENT_THRESHOLD_GB,
    VOL_EDIT_MODELS,
    detect_gpu_vram_gb,
)

app = modal.App("studio-edit-service")

qwen_edit_image = (
    modal.Image.debian_slim(python_version="3.12")
    .pip_install(
        "torch",
        "torchvision",
        "diffusers>=0.36.0",
        "transformers>=4.51.0",
        "accelerate",
        "safetensors",
        "pillow",
        "qwen-vl-utils",
        "einops",
        "sentencepiece",
        "protobuf",
    )
    .add_local_python_source("modal_apps")
)


def _pil_from_bytes(image_bytes: bytes) -> Any:
    from PIL import Image
    return Image.open(io.BytesIO(image_bytes)).convert("RGB")


def _image_to_png_bytes(image: Any) -> bytes:
    buf = io.BytesIO()
    image.save(buf, format="PNG")
    return buf.getvalue()


def _pick_seed(seed: int | None) -> int:
    import random
    return seed if seed is not None else random.randint(0, 2**31 - 1)


@app.cls(
    image=qwen_edit_image,
    gpu=GPU_EDIT_QWEN,
    max_containers=DEFAULT_MAX_CONTAINERS,
    scaledown_window=DEFAULT_SCALEDOWN_SECS,
    timeout=900,
    volumes={MOUNT_EDIT_MODELS: VOL_EDIT_MODELS},
    secrets=[SECRET_HUGGINGFACE],
)
class QwenEdit2511Service:
    pipe: Any = None
    is_resident: bool = False
    vram_gb: float = 0.0

    @modal.enter()
    def enter(self) -> None:
        import torch
        from diffusers import QwenImageEditPlusPipeline

        _, self.vram_gb = detect_gpu_vram_gb()

        model_path = MOUNT_EDIT_MODELS + "/qwen-2511"
        model_index_path = os.path.join(model_path, "model_index.json")
        start = time.time()
        if os.path.exists(model_index_path):
            self.pipe = QwenImageEditPlusPipeline.from_pretrained(
                model_path,
                local_files_only=True,
                torch_dtype=torch.bfloat16,
            )
            source = f"local:{model_path}"
        else:
            self.pipe = QwenImageEditPlusPipeline.from_pretrained(
                MODELS["qwen-edit-2511"],
                torch_dtype=torch.bfloat16,
            )
            source = f"hf:{MODELS['qwen-edit-2511']}"

        if self.vram_gb >= VRAM_RESIDENT_THRESHOLD_GB:
            self.pipe.to("cuda")
            self.is_resident = True
        else:
            self.pipe.enable_model_cpu_offload()
            self.is_resident = False

        elapsed = time.time() - start
        gpu, vram_gb = detect_gpu_vram_gb()
        print(
            f"[qwen-edit] loaded from {source} in {elapsed:.1f}s "
            f"(gpu={gpu}, vram={vram_gb}GB, resident={self.is_resident})"
        )

    @modal.method()
    def warm(self) -> dict[str, Any]:
        gpu, vram_gb = detect_gpu_vram_gb()
        return {
            "status": "warm",
            "gpu": gpu,
            "vram_gb": vram_gb,
            "resident": self.is_resident,
        }

    @modal.method()
    def generate(
        self,
        init_image_bytes: bytes,
        prompt: str,
        negative_prompt: str = "",
        seed: int | None = None,
        steps: int = 30,
        true_cfg: float = 4.0,
    ) -> dict[str, Any]:
        from PIL import Image

        init_image = _pil_from_bytes(init_image_bytes)
        seed = _pick_seed(seed)

        start = time.time()
        gpu_before, vram_before = detect_gpu_vram_gb()
        out = self.pipe(
            prompt=prompt,
            negative_prompt=negative_prompt,
            image=init_image,
            num_inference_steps=steps,
            true_cfg_scale=true_cfg,
            generator=self._make_generator(seed),
        )
        duration = time.time() - start

        result_image: Image.Image = out.images[0]
        gpu, vram_gb = detect_gpu_vram_gb()
        print(f"[qwen-edit] inference completed in {duration:.1f}s (gpu={gpu}, vram={vram_gb}GB, resident={self.is_resident})")
        return {
            "image_png": _image_to_png_bytes(result_image),
            "seed": seed,
            "width": result_image.width,
            "height": result_image.height,
            "duration_sec": duration,
            "gpu": gpu,
            "vram_gb": vram_gb,
            "resident": self.is_resident,
        }

    def _make_generator(self, seed: int):
        import torch
        return torch.Generator(device="cuda").manual_seed(seed)
