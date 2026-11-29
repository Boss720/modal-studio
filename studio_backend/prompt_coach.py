"""Generate validated Studio recipes using the NanoGPT subscription API."""

from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Literal

import httpx
from dotenv import dotenv_values
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from studio_backend.catalog import (
    EDIT_ENGINES,
    IMAGE_ENGINES,
    LORAS,
    PRESETS,
    VIDEO_ENGINES,
    WAN_LORA_PAIRS,
    validate_loras_for_engine,
)
from studio_backend.schemas import (
    ImageEditRequest,
    ImageGenerateRequest,
    LoraSelection,
    VideoGenerateRequest,
)

SUBSCRIPTION_API = "https://nano-gpt.com/api/subscription/v1"
ENV_PATH = Path(__file__).resolve().parents[1] / ".env.local"
ENGINES = {"image": IMAGE_ENGINES, "edit": EDIT_ENGINES, "video": VIDEO_ENGINES}
SCHEMAS = {"image": ImageGenerateRequest, "edit": ImageEditRequest, "video": VideoGenerateRequest}
SETTINGS = {
    "image": ("width", "height", "steps", "guidance_scale", "checkpoint", "num_images"),
    "edit": ("steps", "true_cfg"),
    "video": (
        "mode", "width", "height", "steps", "guidance_scale", "num_frames",
        "fps", "audio_prompt", "lightning",
    ),
}
SYSTEM_PROMPT = """You are Modal Studio's Prompt Coach. Use the supplied catalog and settings schema.
Return one JSON object with engine, prompt, negative_prompt, loras, settings, reason.
Use exact catalog IDs for the engine and for each LoRA {id, weight}. Use an empty list when
no adapter is useful. Preserve the user's subject, intent, framing, and explicit constraints.
Rewrite in natural language except for Pony, which uses comma-separated tags.
For edits, describe both the requested change and important elements to preserve.
Use FLUX.3 Klein in Image Studio when references were attached and in Image Editor when
more than one reference was attached. For Image Studio references, steps and guidance
apply, while width, height, and number of images are managed by the editor.
For video, describe motion over time and separate sound into settings.audio_prompt when supported.
Use an attached still for I2V. Without a reference, use T2V. Respect the requested mode if it
can use the provided input. Use complete settings based on the chosen engine's defaults and
presets. Choose width and height in multiples of 32, and video frame counts of 8n+1 for LTX or
4n+1 for Wan. For Wan, select both high and low ends of each motion pair with the same
weight; use settings.lightning for the 4-step Lightning preset. LTX has no Lightning switch;
for a fast LTX draft use 8 steps and guidance_scale 1. Never invent resources, settings,
or attachment details.
LoRA trigger words will be inserted by Studio. Explain the main choice in one sentence."""


class PromptCoachRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    kind: Literal["image", "edit", "video"]
    prompt: str = Field(min_length=1, max_length=6000)
    engine: str | None = Field(default=None, max_length=100)
    mode: Literal["t2v", "i2v"] | None = None
    has_reference: bool = False
    reference_count: int = Field(default=0, ge=0, le=10)
    audio_prompt: str = Field(default="", max_length=2000)


class _CoachRecipe(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    engine: str = Field(min_length=1, max_length=100)
    prompt: str = Field(min_length=1, max_length=8000)
    negative_prompt: str = Field(max_length=4000)
    loras: list[LoraSelection] = Field(max_length=10)
    settings: dict[str, str | int | float | bool | None]
    reason: str = Field(min_length=1, max_length=1000)


class PromptCoachResult(_CoachRecipe):
    added_triggers: dict[str, list[str]] = Field(default_factory=dict)


def _context(request: PromptCoachRequest) -> dict:
    engines = ENGINES[request.kind]
    arches = {engine.get("arch") for engine in engines}
    loras = [
        {key: value for key, value in lora.items() if key != "source"}
        for lora in LORAS
        if lora["arch"] in arches and lora["id"] not in {"lightning_high", "lightning_low"}
    ]
    properties = SCHEMAS[request.kind].model_json_schema()["properties"]
    return {
        "input": request.model_dump(),
        "engines": engines,
        "loras": loras,
        "presets": PRESETS[request.kind],
        "settings_schema": {key: properties[key] for key in SETTINGS[request.kind]},
    }


def _validate_recipe(request: PromptCoachRequest, raw: str) -> PromptCoachResult:
    fenced = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", raw.strip(), re.IGNORECASE | re.DOTALL)
    if fenced:
        raw = fenced.group(1)
    recipe = _CoachRecipe.model_validate_json(raw, strict=True)
    engines = {engine["id"]: engine for engine in ENGINES[request.kind]}
    engine = engines[recipe.engine]
    has_reference = request.has_reference or request.reference_count > 0
    if (request.kind == "image" and has_reference) or (
        request.kind == "edit" and request.reference_count > 1
    ):
        if not engine.get("max_refs"):
            raise ValueError("Engine does not accept these references")
    if recipe.settings.keys() - set(SETTINGS[request.kind]):
        raise ValueError("Unsupported settings")

    loras = {
        lora["id"]: lora
        for lora in LORAS
        if lora["arch"] == engine.get("arch") and lora["id"] not in {"lightning_high", "lightning_low"}
    }
    weights = {lora.id: lora.weight for lora in recipe.loras}
    if len(weights) != len(recipe.loras) or weights.keys() - loras.keys():
        raise ValueError("Invalid LoRA selection")
    validate_loras_for_engine(recipe.engine, recipe.loras)

    defaults = {"steps": engine["default_steps"]}
    if request.kind == "image":
        defaults["guidance_scale"] = engine["default_cfg"]
    elif request.kind == "edit":
        defaults["true_cfg"] = engine["true_cfg"]
    else:
        lightning = recipe.settings.get("lightning", recipe.engine == "wan22_i2v")
        defaults.update(
            mode=request.mode or ("i2v" if has_reference else "t2v"),
            width=engine["default_width"],
            height=engine["default_height"],
            num_frames=engine["default_frames"],
            fps=engine["default_fps"],
            lightning=lightning,
            guidance_scale=1.0 if lightning else 3.0,
            audio_prompt=request.audio_prompt if engine["supports_audio"] else "",
        )

    config = SCHEMAS[request.kind].model_validate(
        {**defaults, **recipe.settings, "engine": recipe.engine, "prompt": recipe.prompt},
        strict=True,
    )
    if request.kind != "edit" and (config.width % 32 or config.height % 32):
        raise ValueError("Dimensions must be divisible by 32")
    if request.kind == "image" and config.checkpoint and config.checkpoint not in engine.get("checkpoints", []):
        raise ValueError("Unknown checkpoint")
    if request.kind == "video":
        if config.mode not in engine["modes"] or (config.mode == "i2v" and not has_reference):
            raise ValueError("Unavailable video mode")
        frame_stride = 8 if recipe.engine == "ltx23" else 4
        if (config.num_frames - 1) % frame_stride:
            raise ValueError("Invalid frame count")
        if config.audio_prompt and not engine["supports_audio"]:
            raise ValueError("Audio is unavailable")
        if recipe.engine == "ltx23" and config.lightning:
            raise ValueError("Lightning is unavailable")
        if recipe.engine == "wan22_i2v":
            if config.lightning and config.steps != 4:
                raise ValueError("Lightning expects four steps")
            for pair in WAN_LORA_PAIRS:
                if weights.get(f"{pair}_high") != weights.get(f"{pair}_low"):
                    raise ValueError("Wan adapters must be paired at the same weight")

    prompt = recipe.prompt
    added_triggers: dict[str, list[str]] = {}
    for lora in recipe.loras:
        for trigger in loras[lora.id]["trigger_words"]:
            if trigger and not re.search(rf"(?<!\w){re.escape(trigger)}(?!\w)", prompt, re.IGNORECASE):
                prompt = f"{prompt}, {trigger}"
                added_triggers.setdefault(lora.id, []).append(trigger)
    settings = set(SETTINGS[request.kind])
    if request.kind == "image" and has_reference:
        settings -= {"width", "height", "num_images"}
    return PromptCoachResult.model_validate({
        **recipe.model_dump(),
        "prompt": prompt,
        "settings": config.model_dump(include=settings, exclude_none=True),
        "added_triggers": added_triggers,
    })


def _credentials(*, subscription_only: bool = False) -> tuple[str, str]:
    env = dotenv_values(ENV_PATH, interpolate=False)
    key = (os.environ.get("NANOGPT_API_KEY", env.get("NANOGPT_API_KEY")) or "").strip()
    key_file = os.environ.get("NANOGPT_API_KEY_FILE", env.get("NANOGPT_API_KEY_FILE"))
    if subscription_only:
        paseo_key_file = os.environ.get("NANOGPT_PASEO_API_KEY_FILE", env.get("NANOGPT_PASEO_API_KEY_FILE"))
        if paseo_key_file:
            key, key_file = "", paseo_key_file
    model = (os.environ.get("NANOGPT_PROMPT_COACH_MODEL", env.get("NANOGPT_PROMPT_COACH_MODEL")) or "").strip()
    if not key and key_file:
        try:
            key = Path(key_file).expanduser().read_text(encoding="utf-8").strip()
        except (OSError, UnicodeError):
            raise HTTPException(503, "Prompt Coach could not read its NanoGPT credential.") from None
    if not key or not model:
        raise HTTPException(503, "Prompt Coach requires a NanoGPT API key and subscription model.")
    return key, model


async def recommend_prompt(
    request: PromptCoachRequest, *, subscription_only: bool = False
) -> PromptCoachResult:
    key, model = _credentials(subscription_only=subscription_only)
    try:
        async with httpx.AsyncClient(
            base_url=SUBSCRIPTION_API,
            headers={"Authorization": f"Bearer {key}"},
            timeout=45.0,
        ) as client:
            if subscription_only:
                usage = await client.get("usage")
                usage.raise_for_status()
                status = usage.json()
                routing = status.get("routing") or {}
                if routing.get("paidSpendPolicyAllowsBalance") is not False:
                    raise HTTPException(503, "Paseo Prompt Coach requires a key with paid balance spending disabled.")
                if (
                    status.get("active") is not True
                    or routing.get("subscriptionRequestsPermitted") is not True
                    or routing.get("subscriptionQuotaAvailable") is not True
                ):
                    raise HTTPException(503, "NanoGPT subscription allowance is unavailable for Paseo Prompt Coach.")
            models = await client.get("models", params={"detailed": "true"})
            models.raise_for_status()
            if not any(
                isinstance(entry, dict) and entry.get("id") == model and entry.get("available", True)
                for entry in models.json()["data"]
            ):
                raise HTTPException(503, "The configured Prompt Coach model is outside the NanoGPT subscription.")
            reply = await client.post("chat/completions", json={
                "model": model,
                "messages": [
                    {"role": "system", "content": SYSTEM_PROMPT},
                    {"role": "user", "content": json.dumps(_context(request), ensure_ascii=False)},
                ],
                "max_tokens": 4000 if model.endswith(":thinking") else 1600,
                "stream": False,
            })
            reply.raise_for_status()
            content = reply.json()["choices"][0]["message"]["content"]
            return _validate_recipe(request, content)
    except httpx.HTTPStatusError as exc:
        if exc.response.status_code == 429:
            raise HTTPException(503, "NanoGPT's subscription allowance or rate limit was reached. Try again later.") from None
        if exc.response.status_code in {401, 402, 403}:
            raise HTTPException(503, "NanoGPT could not authorize subscription access. Check the API key and allowance.") from None
        raise HTTPException(502, "NanoGPT could not complete this Prompt Coach request.") from None
    except httpx.RequestError:
        raise HTTPException(502, "Prompt Coach could not reach NanoGPT. Try again.") from None
    except (AttributeError, IndexError, KeyError, TypeError, ValueError):
        raise HTTPException(502, "NanoGPT returned an invalid Studio recipe. Try again or use a preset.") from None
