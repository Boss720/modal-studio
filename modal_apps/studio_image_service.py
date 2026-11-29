"""Modal image generation service supporting FLUX, Pony, Chroma1-HD, and FLUX.3 Klein.

Exposes isolated container images per pipeline family and four `@app.cls` workers:
  - FluxNsfwService   : FLUX.1-dev based text-to-image with FLUX LoRAs
  - PonyService       : SDXL Pony Realism with Pony LoRAs
  - ChromaService     : lodestones/Chroma1-HD pipeline
  - Flux3KleinSfwService : black-forest-labs/flux-3-image-klein (T2I + multi-ref edit)
"""
from __future__ import annotations

import io
import os
import time
from pathlib import Path
from typing import Any

import modal

from modal_apps.common import (
    DEFAULT_MAX_CONTAINERS,
    DEFAULT_SCALEDOWN_SECS,
    GPU_IMAGE,
    MOUNT_CUSTOM_LORAS,
    MOUNT_IMG_MODELS,
    MOUNT_NEXT_MODELS,
    MOUNT_STUDIO_LORAS,
    SECRET_HUGGINGFACE,
    VOL_CUSTOM_LORAS,
    VOL_IMG_MODELS,
    VOL_NEXT_MODELS,
    VOL_STUDIO_LORAS,
    detect_gpu_vram_gb,
)

app = modal.App("studio-image-service")

# ---------------------------------------------------------------------------
# Container images
# ---------------------------------------------------------------------------

flux_pony_image = (
    modal.Image.debian_slim(python_version="3.12")
    .pip_install(
        "torch",
        "diffusers>=0.35.0",
        "transformers",
        "accelerate",
        "safetensors",
        "peft",
        "sentencepiece",
        "protobuf",
        "pillow",
        "compel",
    )
    .add_local_python_source("modal_apps")
)

chroma_image = (
    modal.Image.debian_slim(python_version="3.12")
    .pip_install(
        "torch",
        "diffusers>=0.36.0",
        "transformers",
        "accelerate",
        "safetensors",
        "sentencepiece",
        "protobuf",
        "pillow",
    )
    .add_local_python_source("modal_apps")
)

flux3_image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("git")
    .pip_install(
        "torch",
        "torchvision",
        "git+https://github.com/huggingface/diffusers.git",
        "transformers>=4.51.0",
        "accelerate",
        "safetensors",
        "sentencepiece",
        "protobuf",
        "pillow",
        "qwen-vl-utils",
    )
    .add_local_python_source("modal_apps")
)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

_PONY_SHARED_MODEL_LORAS = {"pony_example_style.safetensors"}


def _iter_track_lora_files(track: str) -> list[Path]:
    """Return all .safetensors LoRA files belonging strictly to `track` ('flux' or 'pony')."""
    files: list[Path] = []
    img_loras = Path(MOUNT_IMG_MODELS) / "loras"
    if img_loras.exists():
        for fp in sorted(img_loras.glob("*.safetensors")):
            is_pony_shared = fp.name.lower() in _PONY_SHARED_MODEL_LORAS
            if track == "pony" and is_pony_shared:
                files.append(fp)
            elif track == "flux" and not is_pony_shared:
                files.append(fp)

    for root in (
        Path(MOUNT_STUDIO_LORAS) / track,
        Path(MOUNT_CUSTOM_LORAS) / "results" / track,
    ):
        if root.exists():
            # Prefer full/ checkpoints over smoke/ when multiple exist
            all_found = sorted(root.rglob("*.safetensors"))
            full_first = sorted(all_found, key=lambda p: (0 if "/full/" in str(p) else 1, str(p)))
            files.extend(full_first)
    return files


def _collect_loras(
    track: str,
    requested: list[dict[str, Any]] | None = None,
) -> list[tuple[str, float]]:
    """Resolve requested LoRAs strictly within the allowed architecture track."""
    requested = requested or []
    available = _iter_track_lora_files(track)
    resolved: list[tuple[str, float]] = []
    seen: set[str] = set()

    for lr in requested:
        lora_id = str(lr.get("id", "")).strip()
        weight = float(lr.get("weight", 0.8))
        if not lora_id:
            continue

        target_name = os.path.basename(lora_id).lower()
        target_stem = Path(target_name).stem

        match = next(
            (
                fp
                for fp in available
                if fp.name.lower() == target_name
                or fp.stem.lower() == target_stem
                or fp.name.lower() == f"{target_stem}.safetensors"
            ),
            None,
        )
        if match is None:
            # Allow partial stems for custom trained LoRAs
            match = next(
                (fp for fp in available if target_stem in fp.stem.lower() or target_stem in str(fp).lower()),
                None,
            )
        if match is not None and str(match) not in seen:
            seen.add(str(match))
            resolved.append((str(match), weight))
    return resolved


def _images_to_png_bytes(images: list[Any]) -> list[bytes]:
    pngs: list[bytes] = []
    for img in images:
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        pngs.append(buf.getvalue())
    return pngs


def _pil_from_bytes(image_bytes: bytes) -> Any:
    from PIL import Image
    return Image.open(io.BytesIO(image_bytes)).convert("RGB")


def _pick_seed(seed: int | None) -> int:
    import random
    return seed if seed is not None else random.randint(0, 2**31 - 1)


def _make_result(images: list[Any], seed: int, duration_sec: float) -> dict[str, Any]:
    gpu, vram_gb = detect_gpu_vram_gb()
    width, height = images[0].size if images else (0, 0)
    return {
        "images_png": _images_to_png_bytes(images),
        "seeds": [seed] * len(images),
        "width": width,
        "height": height,
        "duration_sec": duration_sec,
        "gpu": gpu,
        "vram_gb": vram_gb,
    }


def _base_flux_lora_paths() -> tuple[str, ...]:
    return (
        os.path.join(MOUNT_IMG_MODELS, "loras"),
        os.path.join(MOUNT_STUDIO_LORAS, "flux"),
        os.path.join(MOUNT_CUSTOM_LORAS, "results", "flux"),
    )


def _base_pony_lora_paths() -> tuple[str, ...]:
    return (
        os.path.join(MOUNT_STUDIO_LORAS, "pony"),
        os.path.join(MOUNT_CUSTOM_LORAS, "results", "pony"),
    )


def _fixed_pony_loras() -> list[tuple[str, float]]:
    """Pony can additionally use the fixed model-loras shipped under /models/loras."""
    fixed: list[tuple[str, float]] = []
    for name in sorted(_PONY_SHARED_MODEL_LORAS):
        path = os.path.join(MOUNT_IMG_MODELS, "loras", name)
        if Path(path).exists():
            fixed.append((path, 0.8))
    return fixed


# ---------------------------------------------------------------------------
# FLUX worker
# ---------------------------------------------------------------------------

@app.cls(
    image=flux_pony_image,
    gpu=GPU_IMAGE,
    max_containers=DEFAULT_MAX_CONTAINERS,
    scaledown_window=DEFAULT_SCALEDOWN_SECS,
    timeout=900,
    volumes={
        MOUNT_IMG_MODELS: VOL_IMG_MODELS,
        MOUNT_STUDIO_LORAS: VOL_STUDIO_LORAS,
        MOUNT_CUSTOM_LORAS: VOL_CUSTOM_LORAS,
    },
)
class FluxNsfwService:
    pipe: Any = None
    loaded_checkpoint: str | None = None

    @modal.enter()
    def enter(self) -> None:
        import torch
        from diffusers import FluxPipeline

        components_path = os.path.join(MOUNT_IMG_MODELS, "flux_components")
        # /models/flux_components holds shared encoders, VAE, tokenizers, and scheduler;
        # the transformer weights are loaded on demand from /models/checkpoints/*.safetensors.
        self.pipe = FluxPipeline.from_pretrained(
            components_path,
            transformer=None,
            torch_dtype=torch.bfloat16,
            local_files_only=True,
        ).to("cuda")
        self.loaded_checkpoint = None

    def _load_checkpoint(self, checkpoint: str) -> None:
        """Load or switch the FLUX transformer checkpoint while keeping shared encoders resident."""
        import gc
        import torch
        from diffusers import FluxTransformer2DModel

        if checkpoint == self.loaded_checkpoint and self.pipe is not None and self.pipe.transformer is not None:
            return

        ckpt_dir = os.path.join(MOUNT_IMG_MODELS, "checkpoints")
        available = sorted(os.listdir(ckpt_dir)) if os.path.isdir(ckpt_dir) else []
        want_pulsar = checkpoint == "pulsar"
        matching = [
            f
            for f in available
            if f.endswith(".safetensors")
            and (
                ("pulsar" in f.lower())
                if want_pulsar
                else ("flux1-dev-fp8" in f.lower() or ("flux" in f.lower() and "pulsar" not in f.lower()))
            )
        ]
        if not matching:
            raise RuntimeError(f"FLUX checkpoint '{checkpoint}' not found in {ckpt_dir} (found={available})")

        checkpoint_path = os.path.join(ckpt_dir, matching[0])
        transformer_cfg_dir = os.path.join(MOUNT_IMG_MODELS, "flux_components", "transformer")
        if self.pipe.transformer is not None:
            old_transformer = self.pipe.transformer
            self.pipe.transformer = None
            del old_transformer
            gc.collect()
            torch.cuda.empty_cache()

        load_kwargs: dict[str, Any] = {"torch_dtype": torch.bfloat16}
        if os.path.isdir(transformer_cfg_dir):
            load_kwargs["config"] = transformer_cfg_dir
        transformer = FluxTransformer2DModel.from_single_file(
            checkpoint_path,
            **load_kwargs,
        ).to("cuda")
        self.pipe.transformer = transformer
        self.loaded_checkpoint = checkpoint
        print(f"[flux] loaded checkpoint {matching[0]} cleanly")

    @modal.method()
    def warm(self) -> dict[str, Any]:
        self._load_checkpoint("pulsar")
        gpu, vram_gb = detect_gpu_vram_gb()
        return {"status": "warm", "gpu": gpu, "vram_gb": vram_gb}

    @modal.method()
    def list_loras(self) -> list[dict[str, Any]]:
        return [
            {"id": fp.stem, "filename": fp.name, "path": str(fp), "weight": 0.8}
            for fp in _iter_track_lora_files("flux")
        ]

    @modal.method()
    def generate(
        self,
        prompt: str,
        negative_prompt: str = "",
        checkpoint: str = "pulsar",
        width: int = 1024,
        height: int = 1024,
        steps: int = 28,
        guidance_scale: float = 3.5,
        seed: int | None = None,
        num_images: int = 1,
        loras: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        import re

        self._load_checkpoint(checkpoint)
        pipe = self.pipe

        try:
            applied_loras = _collect_loras("flux", loras)
            adapter_names: list[str] = []
            adapter_weights: list[float] = []
            for lora_path, weight in applied_loras:
                adapter_name = re.sub(r"[^a-zA-Z0-9_]", "_", Path(lora_path).stem)
                pipe.load_lora_weights(
                    os.path.dirname(lora_path),
                    weight_name=os.path.basename(lora_path),
                    adapter_name=adapter_name,
                )
                adapter_names.append(adapter_name)
                adapter_weights.append(weight)
            if adapter_names:
                pipe.set_adapters(adapter_names, adapter_weights=adapter_weights)

            seed = _pick_seed(seed)
            generator = self._make_generator(seed)

            call_kwargs: dict[str, Any] = {
                "prompt": prompt,
                "width": width,
                "height": height,
                "num_inference_steps": steps,
                "guidance_scale": guidance_scale,
                "generator": generator,
                "num_images_per_prompt": num_images,
            }
            if negative_prompt and negative_prompt.strip():
                call_kwargs["negative_prompt"] = negative_prompt

            start = time.time()
            out = pipe(**call_kwargs)
            duration = time.time() - start
            return _make_result(out.images, seed, duration)
        finally:
            try:
                pipe.unload_lora_weights()
            except Exception:
                pass

    def _make_generator(self, seed: int):
        import torch
        return torch.Generator(device="cuda").manual_seed(seed)


# ---------------------------------------------------------------------------
# Pony worker
# ---------------------------------------------------------------------------

@app.cls(
    image=flux_pony_image,
    gpu=GPU_IMAGE,
    max_containers=DEFAULT_MAX_CONTAINERS,
    scaledown_window=DEFAULT_SCALEDOWN_SECS,
    timeout=900,
    volumes={
        MOUNT_IMG_MODELS: VOL_IMG_MODELS,
        MOUNT_STUDIO_LORAS: VOL_STUDIO_LORAS,
        MOUNT_CUSTOM_LORAS: VOL_CUSTOM_LORAS,
    },
)
class PonyService:
    pipe: Any = None
    vae: Any = None
    loaded_checkpoint: str | None = None

    @modal.enter()
    def enter(self) -> None:
        import torch
        from diffusers import AutoencoderKL

        vae_dir = os.path.join(MOUNT_IMG_MODELS, "sdxl_vae_fp16_fix")
        if os.path.isdir(vae_dir):
            self.vae = AutoencoderKL.from_pretrained(
                vae_dir,
                torch_dtype=torch.bfloat16,
                local_files_only=True,
            )
        self._load_checkpoint("v22")

    def _load_checkpoint(self, checkpoint: str) -> None:
        import gc
        import torch
        from diffusers import DPMSolverMultistepScheduler, StableDiffusionXLPipeline

        if checkpoint == self.loaded_checkpoint and self.pipe is not None:
            return

        checkpoint_map = {
            "v22": os.path.join(MOUNT_IMG_MODELS, "checkpoints", "ponyRealism_v22.safetensors"),
            "v11": os.path.join(MOUNT_IMG_MODELS, "checkpoints", "ponyRealism_V11.safetensors"),
        }
        checkpoint_path = checkpoint_map.get(checkpoint, checkpoint_map["v22"])
        if not Path(checkpoint_path).exists():
            available = [k for k, p in checkpoint_map.items() if Path(p).exists()]
            if not available:
                raise RuntimeError(f"No Pony Realism checkpoint found under {MOUNT_IMG_MODELS}/checkpoints")
            checkpoint_path = checkpoint_map[available[0]]

        if self.pipe is not None:
            del self.pipe
            self.pipe = None
            gc.collect()
            torch.cuda.empty_cache()

        kwargs: dict[str, Any] = {"torch_dtype": torch.bfloat16}
        if self.vae is not None:
            kwargs["vae"] = self.vae
        self.pipe = StableDiffusionXLPipeline.from_single_file(
            checkpoint_path,
            **kwargs,
        ).to("cuda")
        self.pipe.scheduler = DPMSolverMultistepScheduler.from_config(
            self.pipe.scheduler.config,
            use_karras_sigmas=True,
        )
        self.loaded_checkpoint = checkpoint

    @modal.method()
    def warm(self) -> dict[str, Any]:
        self._load_checkpoint("v22")
        gpu, vram_gb = detect_gpu_vram_gb()
        return {"status": "warm", "gpu": gpu, "vram_gb": vram_gb}

    @modal.method()
    def list_loras(self) -> list[dict[str, Any]]:
        return [
            {"id": fp.stem, "filename": fp.name, "path": str(fp), "weight": 0.8}
            for fp in _iter_track_lora_files("pony")
        ]

    @modal.method()
    def generate(
        self,
        prompt: str,
        negative_prompt: str = "",
        checkpoint: str = "v22",
        width: int = 1024,
        height: int = 1024,
        steps: int = 28,
        guidance_scale: float = 6.5,
        seed: int | None = None,
        num_images: int = 1,
        loras: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        import re

        self._load_checkpoint(checkpoint)
        pipe = self.pipe

        try:
            applied_loras = _collect_loras("pony", loras)
            adapter_names: list[str] = []
            adapter_weights: list[float] = []
            for lora_path, weight in applied_loras:
                adapter_name = re.sub(r"[^a-zA-Z0-9_]", "_", Path(lora_path).stem)
                pipe.load_lora_weights(
                    os.path.dirname(lora_path),
                    weight_name=os.path.basename(lora_path),
                    adapter_name=adapter_name,
                )
                adapter_names.append(adapter_name)
                adapter_weights.append(weight)
            if adapter_names:
                pipe.set_adapters(adapter_names, adapter_weights=adapter_weights)

            seed = _pick_seed(seed)
            generator = self._make_generator(seed)

            start = time.time()
            out = pipe(
                prompt=prompt,
                negative_prompt=negative_prompt,
                width=width,
                height=height,
                num_inference_steps=steps,
                guidance_scale=guidance_scale,
                generator=generator,
                num_images_per_prompt=num_images,
            )
            duration = time.time() - start
            return _make_result(out.images, seed, duration)
        finally:
            try:
                pipe.unload_lora_weights()
            except Exception:
                pass

    def _make_generator(self, seed: int):
        import torch
        return torch.Generator(device="cuda").manual_seed(seed)


# ---------------------------------------------------------------------------
# Chroma1-HD worker
# ---------------------------------------------------------------------------

@app.cls(
    image=chroma_image,
    gpu=GPU_IMAGE,
    max_containers=DEFAULT_MAX_CONTAINERS,
    scaledown_window=DEFAULT_SCALEDOWN_SECS,
    timeout=900,
    volumes={MOUNT_NEXT_MODELS: VOL_NEXT_MODELS},
    secrets=[SECRET_HUGGINGFACE],
)
class ChromaService:
    pipe: Any = None

    @modal.enter()
    def enter(self) -> None:
        import torch
        from diffusers import ChromaPipeline

        model_path = os.path.join(MOUNT_NEXT_MODELS, "chroma1-hd")
        self.pipe = ChromaPipeline.from_pretrained(
            model_path,
            torch_dtype=torch.bfloat16,
        ).to("cuda")

    @modal.method()
    def warm(self) -> dict[str, Any]:
        gpu, vram_gb = detect_gpu_vram_gb()
        return {"status": "warm", "gpu": gpu, "vram_gb": vram_gb}

    @modal.method()
    def generate(
        self,
        prompt: str,
        negative_prompt: str = "",
        width: int = 1024,
        height: int = 1024,
        steps: int = 28,
        guidance_scale: float = 3.5,
        seed: int | None = None,
        num_images: int = 1,
        loras: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        seed = _pick_seed(seed)
        generator = self._make_generator(seed)

        start = time.time()
        out = self.pipe(
            prompt=prompt,
            negative_prompt=negative_prompt,
            width=width,
            height=height,
            num_inference_steps=steps,
            guidance_scale=guidance_scale,
            generator=generator,
            num_images_per_prompt=num_images,
        )
        duration = time.time() - start
        return _make_result(out.images, seed, duration)

    def _make_generator(self, seed: int):
        import torch
        return torch.Generator(device="cuda").manual_seed(seed)


# ---------------------------------------------------------------------------
# FLUX.3 Klein worker (unified T2I + multi-reference edit)
# ---------------------------------------------------------------------------

@app.cls(
    image=flux3_image,
    gpu=GPU_IMAGE,
    max_containers=DEFAULT_MAX_CONTAINERS,
    scaledown_window=DEFAULT_SCALEDOWN_SECS,
    timeout=900,
    volumes={MOUNT_NEXT_MODELS: VOL_NEXT_MODELS},
    secrets=[SECRET_HUGGINGFACE],
)
class Flux3KleinSfwService:
    pipe: Any = None

    @modal.enter()
    def enter(self) -> None:
        import torch
        from diffusers import AutoencoderKLFlux2, Flux3Transformer2DModel, ModularPipeline
        from transformers import Qwen3VLForConditionalGeneration, Qwen3VLProcessor

        model_path = os.path.join(MOUNT_NEXT_MODELS, "flux3-klein")
        local_ok = os.path.exists(os.path.join(model_path, "modular_model_index.json"))
        repo_or_path = model_path if local_ok else "black-forest-labs/flux-3-image-klein"

        self.pipe = ModularPipeline.from_pretrained(
            repo_or_path,
            load_components=False,
            torch_dtype=torch.bfloat16,
        )

        # Strip prompt_upsampler block recursively from BOTH `_blocks` (active graph) and `blocks`
        def _strip_upsampler(block: Any, visited: set[int] | None = None) -> None:
            if block is None:
                return
            visited = visited if visited is not None else set()
            if id(block) in visited:
                return
            visited.add(id(block))
            for attr in ("sub_blocks", "_sub_blocks"):
                sub = getattr(block, attr, None)
                if isinstance(sub, dict):
                    for key in list(sub.keys()):
                        if "upsampler" in key.lower():
                            sub.pop(key, None)
                        else:
                            _strip_upsampler(sub[key], visited)

        for root_attr in ("_blocks", "blocks"):
            root_block = getattr(self.pipe, root_attr, None)
            if root_block is not None:
                _strip_upsampler(root_block)
        active_root = getattr(self.pipe, "_blocks", getattr(self.pipe, "blocks", None))
        print(
            f"[flux3-klein] active _blocks sub_blocks: "
            f"{list(getattr(active_root, 'sub_blocks', {}).keys())}"
        )

        if local_ok and os.path.isdir(os.path.join(model_path, "transformer")):
            # Load the 4 core BF16 components directly from local volume (zero HF network download)
            text_encoder = Qwen3VLForConditionalGeneration.from_pretrained(
                os.path.join(model_path, "text_encoder"),
                torch_dtype=torch.bfloat16,
                local_files_only=True,
            )
            tokenizer = Qwen3VLProcessor.from_pretrained(
                os.path.join(model_path, "text_encoder"),
                local_files_only=True,
            )
            transformer = Flux3Transformer2DModel.from_pretrained(
                os.path.join(model_path, "transformer"),
                torch_dtype=torch.bfloat16,
                local_files_only=True,
            )
            vae = AutoencoderKLFlux2.from_pretrained(
                os.path.join(model_path, "vae"),
                torch_dtype=torch.bfloat16,
                local_files_only=True,
            )
            self.pipe.update_components(
                text_encoder=text_encoder,
                tokenizer=tokenizer,
                transformer=transformer,
                vae=vae,
            )
        else:
            core_names = ["text_encoder", "tokenizer", "transformer", "vae"]
            self.pipe.load_components(names=core_names, dtype=torch.bfloat16)

        self.pipe.to("cuda")

    def _run_flux3(self, kwargs: dict[str, Any]) -> list[Any]:
        # Filter kwargs to accepted pipeline inputs if exposed, disable prompt upsampler
        input_names = set(getattr(self.pipe, "input_names", []) or [])
        call_kwargs = dict(kwargs)
        if not input_names or "upsample_prompt" in input_names:
            call_kwargs["upsample_prompt"] = False
        if input_names:
            # Map reference_images -> image if the modular pipeline expects `image`
            if "reference_images" in call_kwargs and "reference_images" not in input_names and "image" in input_names:
                refs = call_kwargs.pop("reference_images")
                if refs:
                    call_kwargs["image"] = refs if len(refs) > 1 else refs[0]
            call_kwargs = {k: v for k, v in call_kwargs.items() if k in input_names and v is not None}
        else:
            call_kwargs = {k: v for k, v in call_kwargs.items() if v is not None}

        out = self.pipe(**call_kwargs, output="images")
        if isinstance(out, list):
            return out
        if hasattr(out, "images"):
            return list(out.images)
        if hasattr(out, "values") and isinstance(out.values, dict) and "images" in out.values:
            return list(out.values["images"])
        return [out]

    @modal.method()
    def warm(self) -> dict[str, Any]:
        gpu, vram_gb = detect_gpu_vram_gb()
        return {"status": "warm", "gpu": gpu, "vram_gb": vram_gb}

    @modal.method()
    def generate(
        self,
        prompt: str,
        width: int = 1024,
        height: int = 1024,
        steps: int = 4,
        guidance_scale: float = 1.0,
        seed: int | None = None,
        num_images: int = 1,
        reference_images_bytes: list[bytes] | None = None,
    ) -> dict[str, Any]:
        seed = _pick_seed(seed)
        generator = self._make_generator(seed)

        reference_images = None
        if reference_images_bytes:
            reference_images = [_pil_from_bytes(b) for b in reference_images_bytes[:10]]

        start = time.time()
        images = self._run_flux3(
            {
                "prompt": prompt,
                "width": width,
                "height": height,
                "num_inference_steps": steps,
                "guidance_scale": guidance_scale,
                "generator": generator,
                "num_images_per_prompt": num_images,
                "reference_images": reference_images,
            }
        )
        duration = time.time() - start
        return _make_result(images, seed, duration)

    @modal.method()
    def edit(
        self,
        init_image_bytes: bytes,
        prompt: str,
        extra_reference_bytes: list[bytes] | None = None,
        steps: int = 4,
        guidance_scale: float = 1.0,
        seed: int | None = None,
    ) -> dict[str, Any]:
        init_image = _pil_from_bytes(init_image_bytes)
        seed = _pick_seed(seed)
        generator = self._make_generator(seed)

        all_refs = [init_image]
        if extra_reference_bytes:
            all_refs.extend(_pil_from_bytes(b) for b in extra_reference_bytes[:9])

        start = time.time()
        images = self._run_flux3(
            {
                "image": all_refs if len(all_refs) > 1 else init_image,
                "prompt": prompt,
                "width": init_image.width,
                "height": init_image.height,
                "num_inference_steps": steps,
                "guidance_scale": guidance_scale,
                "generator": generator,
            }
        )
        duration = time.time() - start

        result = _make_result(images, seed, duration)
        # Edit contract returns a single edited image.
        return {
            "image_png": result["images_png"][0] if result["images_png"] else b"",
            "seed": seed,
            "width": result["width"],
            "height": result["height"],
            "duration_sec": duration,
            "gpu": result["gpu"],
            "vram_gb": result["vram_gb"],
        }

    def _make_generator(self, seed: int):
        import torch
        return torch.Generator(device="cuda").manual_seed(seed)
