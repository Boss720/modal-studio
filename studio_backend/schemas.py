"""Shared Pydantic API schemas between studio_backend and studio_ui."""
from __future__ import annotations

from typing import Any, Literal
from pydantic import BaseModel, Field


class LoraSelection(BaseModel):
    id: str
    weight: float = Field(default=0.8, ge=0.0, le=2.0)


class AccountStatus(BaseModel):
    profile: str
    enabled: bool = True
    state: Literal["healthy", "soft_capped", "hard_capped", "exhausted", "cooldown", "error", "disabled"] = "healthy"
    monthly_credit_usd: float = 30.0
    compute_spent_usd: float = 0.0
    in_flight_reserved_usd: float = 0.0
    reported_remaining_usd: float = 30.0
    effective_remaining_usd: float = 30.0
    storage_gb: float = 0.0
    storage_free_cap_gb: float = 1024.0
    billed_overage_usd: float = 0.0
    warm_tasks: list[dict[str, Any]] = Field(default_factory=list)
    deployed_apps: list[str] = Field(default_factory=list)
    cooldown_until: float | None = None
    last_error: str | None = None
    last_updated: float | None = None


class RoutingPolicy(BaseModel):
    soft_warn_usd: float = Field(default=27.0, ge=0.0, le=30.0)
    hard_stop_usd: float = Field(default=29.5, ge=0.0, le=30.0)
    allow_overage: bool = False
    prefer_warm_container: bool = True
    account_enabled: dict[str, bool] = Field(
        default_factory=lambda: {
            "account-a": True,
            "account-b": True,
            "account-c": True,
            "account-d": True,
        }
    )


class ImageGenerateRequest(BaseModel):
    engine: Literal["flux_pulsar", "flux_clean", "pony", "chroma1_hd", "flux3_klein"] = "flux_pulsar"
    checkpoint: str | None = None
    prompt: str = Field(..., min_length=1)
    negative_prompt: str = ""
    width: int = Field(default=1024, ge=512, le=2048)
    height: int = Field(default=1024, ge=512, le=2048)
    steps: int = Field(default=28, ge=4, le=60)
    guidance_scale: float = Field(default=3.5, ge=1.0, le=15.0)
    seed: int | None = None
    num_images: int = Field(default=1, ge=1, le=4)
    loras: list[LoraSelection] = Field(default_factory=list)
    reference_image_ids: list[str] = Field(default_factory=list)
    ref_images_b64: list[str] = Field(default_factory=list)
    pin_account: str | None = None


class ImageEditRequest(BaseModel):
    engine: Literal["qwen_2511", "flux3_klein"] = "qwen_2511"
    prompt: str = Field(..., min_length=1)
    negative_prompt: str = ""
    steps: int = Field(default=30, ge=4, le=60)
    true_cfg: float = Field(default=4.0, ge=1.0, le=12.0)
    seed: int | None = None
    init_image_b64: str | None = None
    gallery_item_id: str | None = None
    extra_reference_b64s: list[str] = Field(default_factory=list)
    ref_images_b64: list[str] = Field(default_factory=list)
    pin_account: str | None = None


class VideoGenerateRequest(BaseModel):
    engine: Literal["wan22_i2v", "ltx23"] = "wan22_i2v"
    mode: Literal["i2v", "t2v"] = "i2v"
    prompt: str = Field(..., min_length=1)
    audio_prompt: str = ""
    negative_prompt: str = ""
    init_image_b64: str | None = None
    gallery_item_id: str | None = None
    width: int = Field(default=832, ge=384, le=1280)
    height: int = Field(default=480, ge=384, le=1280)
    num_frames: int = Field(default=81, ge=17, le=161)
    fps: int = Field(default=24, ge=8, le=30)
    steps: int = Field(default=4, ge=4, le=50)
    guidance_scale: float = Field(default=3.0, ge=1.0, le=12.0)
    seed: int | None = None
    lightning: bool = True
    loras: list[LoraSelection] = Field(default_factory=list)
    ref_images_b64: list[str] = Field(default_factory=list)
    pin_account: str | None = None


class ChatMessage(BaseModel):
    role: Literal["system", "user", "assistant"]
    content: Any


class ChatRequest(BaseModel):
    model: Literal["uncensored-creative", "uncensored-coding", "uncensored-hard"] = "uncensored-creative"
    messages: list[ChatMessage]
    temperature: float = Field(default=0.7, ge=0.0, le=2.0)
    max_tokens: int = Field(default=2048, ge=1, le=32768)
    stream: bool = True
    conversation_id: str | None = None
    pin_account: str | None = None


class JobRecord(BaseModel):
    id: str
    kind: Literal["image", "edit", "video", "chat", "warm"]
    engine: str
    status: Literal["queued", "routing", "running", "completed", "failed", "cancelled"]
    stage: str = "Queued"
    account: str | None = None
    gpu: str | None = None
    failover_note: str | None = None
    prompt: str = ""
    params: dict[str, Any] = Field(default_factory=dict)
    output_ids: list[str] = Field(default_factory=list)
    error: str | None = None
    est_cost_usd: float = 0.0
    duration_sec: float | None = None
    created_at: float
    updated_at: float


class GalleryItem(BaseModel):
    id: str
    kind: Literal["image", "edit", "video"]
    engine: str
    account: str
    gpu: str = ""
    prompt: str
    negative_prompt: str = ""
    params: dict[str, Any] = Field(default_factory=dict)
    file_path: str
    url: str
    width: int | None = None
    height: int | None = None
    duration_sec: float | None = None
    est_cost_usd: float = 0.0
    starred: bool = False
    parent_id: str | None = None
    created_at: float


class KillSwitchRequest(BaseModel):
    mode: Literal["soft_containers", "hard_apps"] = "soft_containers"
    profiles: list[str] | None = None
    confirm_hard_stop: bool = False
