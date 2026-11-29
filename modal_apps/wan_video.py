"""Wan2.2 I2V video generation service."""
from __future__ import annotations

import os
import re
import time
import io
import tempfile
from pathlib import Path
import modal
from modal_apps.common import (
    GPU_VIDEO_WAN,
    DEFAULT_MAX_CONTAINERS,
    DEFAULT_SCALEDOWN_SECS,
    VOL_WAN_WEIGHTS,
    SECRET_HUGGINGFACE,
    MOUNT_WAN_WEIGHTS,
    MODELS,
    VRAM_RESIDENT_THRESHOLD_GB,
    detect_gpu_vram_gb,
)


def make_wan_image():
    """Build isolated Diffusers video image."""
    return (
        modal.Image.from_registry(
            "nvidia/cuda:12.4.1-devel-ubuntu22.04", add_python="3.12"
        )
        .apt_install("ffmpeg", "libgl1", "libglib2.0-0")
        .pip_install(
            "torch",
            "torchvision",
            "diffusers>=0.35.0",
            "transformers",
            "accelerate",
            "safetensors",
            "peft",
            "ftfy",
            "imageio[ffmpeg]",
            "imageio-ffmpeg",
            "einops",
            "pillow",
        )
        .add_local_python_source("modal_apps")
    )


WAN_IMAGE = make_wan_image()

app = modal.App("wan-video")


@app.cls(
    image=WAN_IMAGE,
    gpu=GPU_VIDEO_WAN,
    max_containers=DEFAULT_MAX_CONTAINERS,
    scaledown_window=DEFAULT_SCALEDOWN_SECS,
    timeout=1800,
    volumes={MOUNT_WAN_WEIGHTS: VOL_WAN_WEIGHTS},
    secrets=[SECRET_HUGGINGFACE],
)
class Wan22I2VService:
    @modal.enter()
    def setup(self):
        gpu_name, vram_gb = detect_gpu_vram_gb()
        self.gpu_name = gpu_name
        self.vram_gb = vram_gb

        from diffusers import WanImageToVideoPipeline
        import torch

        weights_path = "/weights/base"
        snapshot_path = None

        if os.path.exists(weights_path):
            import glob

            pattern = os.path.join(weights_path, "model_index.json")
            if os.path.isfile(pattern):
                snapshot_path = weights_path
            else:
                snapshots = glob.glob(
                    os.path.join(weights_path, "models--Wan-AI--Wan2.2-I2V-A14B-Diffusers", "snapshots", "*")
                )
                if snapshots:
                    snapshot_path = max(snapshots, key=os.path.getmtime)
                    if not os.path.isfile(os.path.join(snapshot_path, "model_index.json")):
                        snapshot_path = weights_path
                else:
                    snapshot_path = weights_path
        else:
            snapshot_path = MODELS["wan-2.2-i2v"]

        self.pipe = WanImageToVideoPipeline.from_pretrained(
            snapshot_path,
            torch_dtype=torch.bfloat16,
        )

        if self.vram_gb >= VRAM_RESIDENT_THRESHOLD_GB:
            self.pipe.to("cuda")
            self.is_resident = True
        else:
            self.pipe.enable_model_cpu_offload()
            self.is_resident = False

    @modal.method()
    def warm(self) -> dict:
        return {
            "status": "warm",
            "gpu": self.gpu_name,
            "vram_gb": self.vram_gb,
            "resident": self.is_resident,
        }

    @modal.method()
    def list_loras(self) -> list[str]:
        loras_path = "/weights/loras"
        if not os.path.exists(loras_path):
            return []
        files = os.listdir(loras_path)
        prefixes = set()
        for f in files:
            if f.endswith("_high.safetensors"):
                prefixes.add(f[:-15])
            elif f.endswith("_low.safetensors"):
                base = f[:-14]
                if f"{base}_high.safetensors" in files:
                    prefixes.add(base)
        return sorted(prefixes)

    @modal.method()
    def generate(
        self,
        image_bytes: bytes,
        prompt: str,
        negative_prompt: str = "",
        loras: list[dict] | None = None,
        width: int = 832,
        height: int = 480,
        num_frames: int = 81,
        fps: int = 16,
        steps: int = 4,
        guidance_scale: float = 3.0,
        seed: int | None = None,
        lightning: bool = True,
    ) -> dict:
        import random
        import torch
        from PIL import Image
        import diffusers.utils

        if seed is None:
            seed = random.randint(0, 2**31 - 1)
        generator = torch.Generator(device="cuda").manual_seed(seed)

        image = Image.open(io.BytesIO(image_bytes)).convert("RGB").resize((width, height))
        loras_dir = os.path.join(MOUNT_WAN_WEIGHTS, "loras")

        def _resolve_lora_files(lora_id: str) -> list[str]:
            clean = lora_id.strip()
            if not clean:
                return []
            if clean.endswith(".safetensors"):
                p = os.path.join(loras_dir, os.path.basename(clean))
                return [p] if os.path.isfile(p) else []
            exact = os.path.join(loras_dir, f"{clean}.safetensors")
            if os.path.isfile(exact):
                return [exact]
            out_paths: list[str] = []
            for suffix in ("_high.safetensors", "_low.safetensors"):
                cand = os.path.join(loras_dir, f"{clean}{suffix}")
                if os.path.isfile(cand):
                    out_paths.append(cand)
            return out_paths

        start = time.time()
        try:
            requested_items: list[tuple[str, float]] = []
            seen_paths: set[str] = set()
            if lightning:
                for p in _resolve_lora_files("lightning"):
                    if p not in seen_paths:
                        seen_paths.add(p)
                        requested_items.append((p, 1.0))
            if loras:
                for lora_cfg in loras:
                    lora_id = str(lora_cfg.get("id", "")).strip()
                    weight = float(lora_cfg.get("weight", 1.0))
                    for p in _resolve_lora_files(lora_id):
                        if p not in seen_paths:
                            seen_paths.add(p)
                            requested_items.append((p, weight))

            high_adapters: list[str] = []
            high_weights: list[float] = []
            low_adapters: list[str] = []
            low_weights: list[float] = []
            has_t2 = hasattr(self.pipe, "transformer_2") and self.pipe.transformer_2 is not None

            for lora_path, weight in requested_items:
                fname = os.path.basename(lora_path)
                adapter_name = re.sub(r"[^a-zA-Z0-9_]", "_", Path(fname).stem)
                is_low = "_low" in fname.lower()
                if is_low and has_t2:
                    self.pipe.load_lora_weights(
                        os.path.dirname(lora_path),
                        weight_name=fname,
                        adapter_name=adapter_name,
                        load_into_transformer_2=True,
                    )
                    low_adapters.append(adapter_name)
                    low_weights.append(weight)
                else:
                    self.pipe.load_lora_weights(
                        os.path.dirname(lora_path),
                        weight_name=fname,
                        adapter_name=adapter_name,
                    )
                    high_adapters.append(adapter_name)
                    high_weights.append(weight)

            all_names = high_adapters + low_adapters
            all_weights = high_weights + low_weights
            if all_names:
                try:
                    self.pipe.set_adapters(all_names, adapter_weights=all_weights)
                except Exception as exc:
                    print(f"[wan-video] combined set_adapters fallback ({exc}); setting per transformer")
                    if high_adapters and hasattr(self.pipe, "transformer"):
                        self.pipe.transformer.set_adapter(high_adapters)
                    if low_adapters and has_t2:
                        self.pipe.transformer_2.set_adapter(low_adapters)

            video = self.pipe(
                prompt=prompt,
                negative_prompt=negative_prompt,
                image=image,
                width=width,
                height=height,
                num_frames=num_frames,
                num_inference_steps=steps,
                guidance_scale=guidance_scale,
                generator=generator,
            ).frames[0]
        finally:
            try:
                self.pipe.unload_lora_weights()
            except Exception:
                pass

        elapsed = time.time() - start

        with tempfile.TemporaryDirectory() as td:
            mp4_path = os.path.join(td, "out.mp4")
            diffusers.utils.export_to_video(video, mp4_path, fps=fps)
            with open(mp4_path, "rb") as f:
                mp4_bytes = f.read()

        return {
            "mp4_bytes": mp4_bytes,
            "seed": seed,
            "width": width,
            "height": height,
            "num_frames": num_frames,
            "fps": fps,
            "duration_sec": elapsed,
            "gpu": self.gpu_name,
            "vram_gb": self.vram_gb,
            "resident": self.is_resident,
        }
