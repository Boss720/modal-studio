"""LTX-2.3 video generation service with audio support."""
from __future__ import annotations

import os
import time
import io
import subprocess
import modal
from modal_apps.common import (
    GPU_VIDEO_LTX,
    DEFAULT_MAX_CONTAINERS,
    DEFAULT_SCALEDOWN_SECS,
    VOL_NEXT_MODELS,
    SECRET_HUGGINGFACE,
    MOUNT_NEXT_MODELS,
    MODELS,
)


def make_ltx_image():
    """Build isolated LTX-2.3 image."""
    return (
        modal.Image.from_registry(
            "nvidia/cuda:12.4.1-devel-ubuntu22.04", add_python="3.12"
        )
        .apt_install("ffmpeg", "libsndfile1")
        .pip_install(
            "torch",
            "torchaudio",
            "diffusers>=0.36.0",
            "transformers",
            "accelerate",
            "safetensors",
            "sentencepiece",
            "einops",
            "imageio[ffmpeg]",
            "av",
            "pillow",
            "scipy",
        )
        .add_local_python_source("modal_apps")
    )


LTX_IMAGE = make_ltx_image()

app = modal.App("ltx-video")


@app.cls(
    image=LTX_IMAGE,
    gpu=GPU_VIDEO_LTX,
    max_containers=DEFAULT_MAX_CONTAINERS,
    scaledown_window=DEFAULT_SCALEDOWN_SECS,
    timeout=1800,
    volumes={MOUNT_NEXT_MODELS: VOL_NEXT_MODELS},
    secrets=[SECRET_HUGGINGFACE],
)
class Ltx23Service:
    @modal.enter()
    def setup(self):
        import torch

        gpu_name, vram_gb = self._detect_gpu()
        self.gpu_name = gpu_name
        self.vram_gb = vram_gb

        from diffusers import LTX2Pipeline

        models_path = "/next-models/ltx-2.3"
        if not os.path.exists(models_path):
            models_path = MODELS["ltx-2.3"]

        self.pipe = LTX2Pipeline.from_pretrained(
            models_path,
            torch_dtype=torch.bfloat16,
        )
        self.pipe.to("cuda")
        self.i2v_pipe = None

    def _detect_gpu(self):
        import torch

        if not torch.cuda.is_available():
            return ("CPU", 0.0)
        props = torch.cuda.get_device_properties(0)
        return (props.name, round(props.total_memory / (1024**3), 1))

    @modal.method()
    def warm(self) -> dict:
        return {
            "status": "warm",
            "gpu": self.gpu_name,
            "vram_gb": self.vram_gb,
        }

    @modal.method()
    def generate(
        self,
        prompt: str,
        audio_prompt: str = "",
        negative_prompt: str = "",
        mode: str = "t2v",
        image_bytes: bytes | None = None,
        width: int = 768,
        height: int = 512,
        num_frames: int = 121,
        fps: int = 24,
        steps: int = 30,
        guidance_scale: float = 3.0,
        seed: int | None = None,
    ) -> dict:
        import random
        import subprocess
        import tempfile
        import numpy as np
        import imageio
        import torch

        start = time.time()
        if seed is None:
            seed = random.randint(0, 2**32 - 1)
        generator = torch.Generator(device="cuda").manual_seed(seed)

        combined_prompt = prompt
        if audio_prompt:
            combined_prompt = f"{prompt} {audio_prompt}"

        call_kwargs = {
            "prompt": combined_prompt,
            "negative_prompt": negative_prompt,
            "width": width,
            "height": height,
            "num_frames": num_frames,
            "frame_rate": float(fps),
            "num_inference_steps": steps,
            "guidance_scale": guidance_scale,
            "generator": generator,
            "output_type": "np",
            "return_dict": True,
        }
        active_pipe = self.pipe
        if mode == "i2v" and image_bytes is not None:
            from PIL import Image

            call_kwargs["image"] = (
                Image.open(io.BytesIO(image_bytes)).convert("RGB").resize((width, height))
            )
            if self.i2v_pipe is None:
                from diffusers import LTX2ImageToVideoPipeline

                # from_pipe casts the shared modules to a single dtype, which
                # can exhaust H100 memory and change the working T2V pipeline.
                self.i2v_pipe = LTX2ImageToVideoPipeline(
                    vae=self.pipe.vae,
                    audio_vae=self.pipe.audio_vae,
                    text_encoder=self.pipe.text_encoder,
                    tokenizer=self.pipe.tokenizer,
                    connectors=self.pipe.connectors,
                    transformer=self.pipe.transformer,
                    vocoder=self.pipe.vocoder,
                    scheduler=type(self.pipe.scheduler).from_config(self.pipe.scheduler.config),
                )
            active_pipe = self.i2v_pipe

        res = active_pipe(**call_kwargs)
        elapsed = time.time() - start

        raw_frames = res.frames[0] if hasattr(res, "frames") else res[0][0]
        raw_audio = getattr(res, "audio", None)
        if raw_audio is None and isinstance(res, tuple) and len(res) > 1:
            raw_audio = res[1]

        # Normalize frames into a list of uint8 HxWx3 numpy arrays
        np_frames: list[np.ndarray] = []
        for f in raw_frames:
            if hasattr(f, "detach"):
                arr = f.detach().cpu().float().numpy()
            elif not isinstance(f, np.ndarray):
                arr = np.asarray(f)
            else:
                arr = f
            if arr.dtype != np.uint8:
                if arr.max() <= 1.0 and arr.min() >= 0.0:
                    arr = np.clip(arr * 255.0, 0, 255).astype(np.uint8)
                elif arr.min() < 0.0:
                    arr = np.clip((arr + 1.0) * 127.5, 0, 255).astype(np.uint8)
                else:
                    arr = np.clip(arr, 0, 255).astype(np.uint8)
            np_frames.append(arr)

        has_audio = False
        with tempfile.TemporaryDirectory(prefix="ltx23-") as tmpdir:
            vid_path = os.path.join(tmpdir, "video.mp4")
            out_path = os.path.join(tmpdir, "final.mp4")
            writer = imageio.get_writer(vid_path, fps=fps, codec="libx264", macro_block_size=1)
            for arr in np_frames:
                writer.append_data(arr)
            writer.close()

            if raw_audio is not None:
                try:
                    from scipy.io import wavfile

                    audio_arr = raw_audio[0] if hasattr(raw_audio, "__len__") and len(raw_audio) > 0 else raw_audio
                    if hasattr(audio_arr, "detach"):
                        audio_arr = audio_arr.detach().cpu().float().numpy()
                    else:
                        audio_arr = np.asarray(audio_arr, dtype=np.float32)
                    audio_arr = np.squeeze(audio_arr)
                    if audio_arr.ndim == 2 and audio_arr.shape[0] <= 2 and audio_arr.shape[1] > 2:
                        audio_arr = audio_arr.T  # (samples, channels)
                    audio_int16 = (np.clip(audio_arr, -1.0, 1.0) * 32767.0).astype(np.int16)
                    vocoder = getattr(self.pipe, "vocoder", None)
                    sr = int(getattr(getattr(vocoder, "config", None), "output_sampling_rate", 24000))
                    wav_path = os.path.join(tmpdir, "audio.wav")
                    wavfile.write(wav_path, sr, audio_int16)
                    subprocess.run(
                        [
                            "ffmpeg", "-y", "-loglevel", "error",
                            "-i", vid_path, "-i", wav_path,
                            "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-shortest",
                            out_path,
                        ],
                        check=True,
                    )
                    has_audio = True
                except Exception as exc:
                    print(f"[ltx-video] audio mux fallback to video-only: {exc}")
                    out_path = vid_path
            else:
                out_path = vid_path

            with open(out_path, "rb") as fh:
                mp4_bytes = fh.read()

        return {
            "mp4_bytes": mp4_bytes,
            "has_audio": has_audio,
            "seed": seed,
            "width": width,
            "height": height,
            "num_frames": num_frames,
            "fps": fps,
            "duration_sec": elapsed,
            "gpu": self.gpu_name,
            "vram_gb": self.vram_gb,
        }
