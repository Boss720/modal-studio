"""Shared constants, volumes, secrets, and GPU specs across all 7 Modal apps."""
from __future__ import annotations

import modal

# Standardized workspaces (identical stack replicated across all 4)
PROFILES = ("account-a", "account-b", "account-c", "account-d")

# Standard Modal 1.6.x GPU priority chains (speed-first; never A100-40GB)
GPU_VLLM = ["H100", "H200", "L40S"]
GPU_IMAGE = ["H100", "H200"]
GPU_EDIT_QWEN = ["H200", "H100"]
GPU_VIDEO_WAN = ["H200", "H100"]
GPU_VIDEO_LTX = ["H100", "H200"]

# Guardrails: protect $30/mo credits while running fast Hopper/Blackwell GPUs
DEFAULT_SCALEDOWN_SECS = 90
DEFAULT_MAX_CONTAINERS = 1
VRAM_RESIDENT_THRESHOLD_GB = 120.0  # >=120 GB (H200/B200) stays 100% resident; <120 GB enables CPU offload

# Standardized Modal Volumes (existing v1 volumes preserved; new unified volume is v2)
VOL_HF_CACHE = modal.Volume.from_name("hf-cache", create_if_missing=True)
VOL_VLLM_CACHE = modal.Volume.from_name("vllm-cache", create_if_missing=True)
VOL_IMG_MODELS = modal.Volume.from_name("img-models", create_if_missing=True)
VOL_STUDIO_LORAS = modal.Volume.from_name("studio-loras", create_if_missing=True)
VOL_CUSTOM_LORAS = modal.Volume.from_name("custom-loras", create_if_missing=True)
VOL_EDIT_MODELS = modal.Volume.from_name("studio-edit-models", create_if_missing=True)
VOL_WAN_WEIGHTS = modal.Volume.from_name("wan-video-weights", create_if_missing=True)
VOL_NEXT_MODELS = modal.Volume.from_name("studio-next-models", create_if_missing=True, version=2)

# Standardized Modal Secrets
SECRET_LLM_API_KEY = modal.Secret.from_name("llm-api-key")
SECRET_HUGGINGFACE = modal.Secret.from_name("huggingface")
SECRET_CIVITAI = modal.Secret.from_name("civitai")

# Canonical model repository IDs
MODELS = {
    "uncensored-creative": "alonsoko/gemma-4-31b-it-abliterated-heretic-AWQ-W4A16",
    "uncensored-coding": "llmfan46/Qwen3.6-35B-A3B-uncensored-heretic-Native-MTP-Preserved-GPTQ-Int4",
    "uncensored-hard": "twolven/Qwen3.8-27B-abliterated-AWQ-MTP",
    "qwen-edit-2511": "Qwen/Qwen-Image-Edit-2511",
    "wan-2.2-i2v": "Wan-AI/Wan2.2-I2V-A14B-Diffusers",
    "chroma1-hd": "lodestones/Chroma1-HD",
    "flux3-klein": "black-forest-labs/flux-3-image-klein",
    "ltx-2.3": "diffusers/LTX-2.3-Diffusers",
}

# Expected 7 standardized deployed apps per account
EXPECTED_APPS = (
    "uncensored-creative",
    "uncensored-coding",
    "uncensored-hard",
    "studio-image-service",
    "studio-edit-service",
    "wan-video",
    "ltx-video",
)

# Mount paths inside containers
MOUNT_HF_CACHE = "/root/.cache/huggingface"
MOUNT_VLLM_CACHE = "/root/.cache/vllm"
MOUNT_IMG_MODELS = "/models"
MOUNT_STUDIO_LORAS = "/studio-loras"
MOUNT_CUSTOM_LORAS = "/custom-loras"
MOUNT_EDIT_MODELS = "/edit-models"
MOUNT_WAN_WEIGHTS = "/weights"
MOUNT_NEXT_MODELS = "/next-models"


def detect_gpu_vram_gb() -> tuple[str, float]:
    """Return (gpu_name, total_vram_gb) inside a GPU container."""
    import torch

    if not torch.cuda.is_available():
        return ("CPU", 0.0)
    props = torch.cuda.get_device_properties(0)
    return (props.name, round(props.total_memory / (1024**3), 1))
