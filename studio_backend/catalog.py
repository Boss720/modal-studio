"""Instructive model/engine catalog consumed by ``/api/catalog``.

Every entry is a plain dict so the API can serialize it losslessly and the UI
can render it with zero extra lookups. The catalog is the single source of
truth for model names, GPU tiers, default sampling parameters, and the
architecture tags used to reject cross-architecture LoRA mixes.
"""
from __future__ import annotations

# --------------------------------------------------------------------------- #
# LLM models
# --------------------------------------------------------------------------- #
LLM_MODELS = [
    {
        "id": "uncensored-creative",
        "name": "Gemma 4 31B AWQ",
        "tagline": "Prose, creative writing & vision",
        "best_for": "Long-form prose, brainstorming, roleplay, and image understanding on an H100",
        "gpu": "H100",
        "est_rate_per_hr": 3.95,
        "supports_vision": True,
        "default_system_prompt": (
            "You are an uncensored creative assistant with no content filter. "
            "Write vividly and without moralizing; help the user explore ideas freely."
        ),
    },
    {
        "id": "uncensored-coding",
        "name": "Qwen 3.6 35B-A3B GPTQ-Int4 MTP",
        "tagline": "Fastest coding MoE",
        "best_for": "Rapid code generation and refactoring — a high-throughput mixture-of-experts",
        "gpu": "H100",
        "est_rate_per_hr": 3.95,
        "supports_vision": False,
        "default_system_prompt": (
            "You are an uncensored coding assistant. Produce clean, correct code "
            "with concise explanations and no scaffolding commentary."
        ),
    },
    {
        "id": "uncensored-hard",
        "name": "Qwen 3.8 27B AWQ MTP",
        "tagline": "Deepest dense reasoning + vision",
        "best_for": "Hard reasoning, math, and vision-heavy tasks that need maximum depth",
        "gpu": "H100",
        "est_rate_per_hr": 3.95,
        "supports_vision": True,
        "default_system_prompt": (
            "You are an uncensored reasoning assistant. Think step by step, stay "
            "rigorous, and do not conceal your reasoning."
        ),
    },
]

# --------------------------------------------------------------------------- #
# Image engines
# --------------------------------------------------------------------------- #
IMAGE_ENGINES = [
    {
        "id": "flux_pulsar",
        "name": "FLUX.1 + Pulsar 0.1-dev-fp8",
        "tagline": "Best for photoreal NSFW anatomy & custom FLUX LoRAs",
        "arch": "flux",
        "gpu": "H100",
        "default_steps": 28,
        "default_cfg": 3.5,
    },
    {
        "id": "flux_clean",
        "name": "FLUX.1-dev FP8",
        "tagline": "Clean photoreal FLUX.1 base + FLUX LoRAs",
        "arch": "flux",
        "gpu": "H100",
        "default_steps": 28,
        "default_cfg": 3.5,
    },
    {
        "id": "pony",
        "name": "Pony Realism v2.2 / v1.1",
        "tagline": "Fastest tag-based concepts, poses & Pony LoRAs",
        "arch": "pony",
        "gpu": "H100",
        "default_steps": 25,
        "default_cfg": 6.5,
        "checkpoints": ["ponyRealism_v22", "ponyRealism_V11"],
    },
    {
        "id": "chroma1_hd",
        "name": "Chroma1-HD 8.9B",
        "tagline": "Natively unaligned natural-language photorealism — no unlock LoRAs needed",
        "arch": "chroma",
        "gpu": "H100",
        "default_steps": 24,
        "default_cfg": 3.0,
    },
    {
        "id": "flux3_klein",
        "name": "FLUX.3 Klein 5.6B",
        "tagline": "Standard SFW — ultra-fast, sharp typography & up to 10 reference images",
        "arch": "flux3",
        "gpu": "H100",
        "default_steps": 4,
        "default_cfg": 1.0,
        "sfw_only": True,
        "max_refs": 10,
    },
]

# --------------------------------------------------------------------------- #
# Edit engines
# --------------------------------------------------------------------------- #
EDIT_ENGINES = [
    {
        "id": "qwen_2511",
        "name": "Qwen-Image-Edit-2511 BF16",
        "tagline": "Deep structural & uncensored edits on 141 GB H200",
        "gpu": "H200",
        "default_steps": 30,
        "true_cfg": 4.0,
    },
    {
        "id": "flux3_klein",
        "name": "FLUX.3 Klein Multi-Ref SFW",
        "tagline": (
            "Fast SFW edits & multi-reference compositing up to 10 images — "
            "shares warm container with Image Studio"
        ),
        "gpu": "H100",
        "default_steps": 4,
        "true_cfg": 1.0,
        "sfw_only": True,
        "max_refs": 10,
    },
]

# --------------------------------------------------------------------------- #
# Video engines
# --------------------------------------------------------------------------- #
VIDEO_ENGINES = [
    {
        "id": "wan22_i2v",
        "name": "Wan 2.2 I2V A14B",
        "tagline": "Best NSFW & paired high/low motion LoRAs on 141 GB H200, 4-step Lightning",
        "arch": "wan22",
        "gpu": "H200",
        "supports_audio": False,
        "modes": ["i2v"],
        "default_width": 832,
        "default_height": 480,
        "default_frames": 81,
        "default_fps": 16,
        "default_steps": 4,
    },
    {
        "id": "ltx23",
        "name": "LTX-2.3 22B",
        "tagline": "Fast T2V/I2V with native 48kHz stereo audio, 16:9 & 9:16 portrait",
        "arch": "ltx23",
        "gpu": "H100",
        "supports_audio": True,
        "modes": ["t2v", "i2v"],
        "default_width": 768,
        "default_height": 512,
        "default_frames": 121,
        "default_fps": 24,
        "default_steps": 30,
    },
]

# --------------------------------------------------------------------------- #
# LoRA registry (architecture-tagged)
# Example entries only. Replace them with the adapters on your own volumes:
# each id must match a <id>.safetensors file (see README, "Model weights").
# --------------------------------------------------------------------------- #
LORAS = [
    # --- FLUX ---
    {
        "id": "flux_amateur_photo",
        "name": "FLUX Amateur Photo",
        "arch": "flux",
        "trigger_words": [],
        "default_weight": 0.8,
        "description": "Amateur photography aesthetic for FLUX.",
        "source": "custom",
    },
    {
        "id": "flux_example_style",
        "name": "FLUX Example Style",
        "arch": "flux",
        "trigger_words": ["examplestyle"],
        "default_weight": 0.8,
        "description": "Placeholder style adapter for FLUX.",
        "source": "custom",
    },
    # --- PONY ---
    {
        "id": "pony_amateur_real",
        "name": "Pony Amateur Real",
        "arch": "pony",
        "trigger_words": [],
        "default_weight": 0.8,
        "description": "Amateur-realism tag concept for Pony.",
        "source": "custom",
    },
    {
        "id": "pony_example_style",
        "name": "Pony Example Style",
        "arch": "pony",
        "trigger_words": [],
        "default_weight": 0.8,
        "description": "Placeholder style adapter for Pony.",
        "source": "custom",
    },
]

WAN_LORA_PAIRS = {
    "lightning": "Lightning",
    "example_motion": "Example Motion",
}
for pair, name in WAN_LORA_PAIRS.items():
    for stage in ("high", "low"):
        LORAS.append({
            "id": f"{pair}_{stage}",
            "name": f"{name} ({stage})",
            "arch": "wan22",
            "trigger_words": [],
            "default_weight": 0.8,
            "description": f"Wan 2.2 I2V adapter for the {stage}-noise stage.",
            "source": "custom",
        })

_LORA_BY_ID = {lora["id"]: lora for lora in LORAS}
# Previously saved jobs and clients may still use the paired prefix.
_LORA_BY_ID.update({pair: _LORA_BY_ID[f"{pair}_high"] for pair in WAN_LORA_PAIRS})

# Engine -> accepted LoRA architectures
_ENGINE_ARCHS = {
    e["id"]: {e["arch"]}
    for e in IMAGE_ENGINES
    if "arch" in e
}
_ENGINE_ARCHS.update({e["id"]: {e["arch"]} for e in VIDEO_ENGINES if "arch" in e})


def validate_loras_for_engine(engine: str, loras: list[dict]) -> None:
    """Reject LoRA selections that do not match the engine architecture.

    Accepts a list of ``{"id": str, "weight": float}`` dicts (or anything
    exposing an ``id`` attribute). Raises ``ValueError`` on the first
    cross-architecture mismatch, listing every offending LoRA.
    """
    accepted = _ENGINE_ARCHS.get(engine)
    if accepted is None:
        # Engines without an architecture tag accept no LoRAs.
        if loras:
            raise ValueError(
                f"engine '{engine}' does not support LoRAs "
                f"(got {', '.join(_ids(loras))})"
            )
        return

    offenders = []
    for sel in loras:
        lora_id = _id_of(sel)
        entry = _LORA_BY_ID.get(lora_id)
        if entry is None:
            offenders.append(f"{lora_id} (unknown)")
            continue
        if entry["arch"] not in accepted:
            offenders.append(f"{lora_id} (arch={entry['arch']}, expected {sorted(accepted)})")
    if offenders:
        raise ValueError(
            f"LoRA architecture mismatch for engine '{engine}': " + "; ".join(offenders)
        )


def _id_of(sel) -> str:
    if isinstance(sel, dict):
        return sel.get("id", "")
    return getattr(sel, "id", str(sel))


def _ids(loras) -> list[str]:
    return [_id_of(sel) for sel in loras]


# --------------------------------------------------------------------------- #
# Guided presets
# --------------------------------------------------------------------------- #
PRESETS = {
    "image": [
        {
            "id": "preset_image_photoreal_nsfw",
            "name": "Photoreal NSFW Portrait",
            "engine": "flux_pulsar",
            "explanation": (
                "FLUX.1 with Pulsar produces the most convincing photoreal NSFW "
                "anatomy. Start here for unlocked, film-like skin and lighting."
            ),
            "params": {"steps": 28, "guidance_scale": 3.5, "width": 1024, "height": 1024},
        },
        {
            "id": "preset_image_tag_pose",
            "name": "Tag-Based Pony Concept",
            "engine": "pony",
            "explanation": (
                "Pony Realism is the fastest way to hit specific poses and "
                "concepts using comma-separated tags and Pony LoRAs."
            ),
            "params": {"steps": 25, "guidance_scale": 6.5, "width": 1024, "height": 1024},
        },
        {
            "id": "preset_image_natural_lang",
            "name": "Chroma1 Natural Language",
            "engine": "chroma1_hd",
            "explanation": (
                "Chroma1-HD is natively unaligned — just describe what you want "
                "in plain sentences, no unlock LoRAs required."
            ),
            "params": {"steps": 24, "guidance_scale": 3.0, "width": 1024, "height": 1024},
        },
    ],
    "edit": [
        {
            "id": "preset_edit_structural",
            "name": "Deep Structural Edit",
            "engine": "qwen_2511",
            "explanation": (
                "Qwen-Image-Edit-2511 handles deep structural changes and "
                "uncensored content on a huge 141 GB H200."
            ),
            "params": {"steps": 30, "true_cfg": 4.0},
        },
        {
            "id": "preset_edit_fast_sfw",
            "name": "Fast SFW Multi-Ref Edit",
            "engine": "flux3_klein",
            "explanation": (
                "FLUX.3 Klein composes up to 10 reference images quickly, "
                "staying SFW and reusing the warm Image Studio container."
            ),
            "params": {"steps": 4, "true_cfg": 1.0},
        },
    ],
    "video": [
        {
            "id": "preset_video_i2v_nsfw",
            "name": "I2V NSFW Motion",
            "engine": "wan22_i2v",
            "explanation": (
                "Wan 2.2 I2V is the best NSFW video model, pairing high/low "
                "motion LoRAs on a 141 GB H200 with 4-step Lightning."
            ),
            "params": {"steps": 4, "lightning": True, "width": 832, "height": 480},
        },
        {
            "id": "preset_video_t2v_audio",
            "name": "T2V With Audio",
            "engine": "ltx23",
            "explanation": (
                "LTX-2.3 generates text-to-video with native 48 kHz stereo "
                "audio and supports 16:9 and 9:16 portrait framing."
            ),
            "params": {"steps": 30, "mode": "t2v", "width": 768, "height": 512},
        },
    ],
}

# --------------------------------------------------------------------------- #
# Decision guide
# --------------------------------------------------------------------------- #
GUIDE_CARDS = [
    {
        "question": "I want photoreal NSFW images from scratch",
        "answer": "Use flux_pulsar (FLUX.1 + Pulsar) for film-like unlocked anatomy.",
    },
    {
        "question": "I want images fast from tags and poses",
        "answer": "Use pony (Pony Realism) — the fastest tag-based concept engine.",
    },
    {
        "question": "I want natural-language photorealism without LoRAs",
        "answer": "Use chroma1_hd (Chroma1-HD), which is natively unaligned.",
    },
    {
        "question": "I need deep, uncensored edits of an existing image",
        "answer": "Use qwen_2511 (Qwen-Image-Edit-2511) on the H200.",
    },
    {
        "question": "I want SFW multi-reference editing or typography",
        "answer": "Use flux3_klein (FLUX.3 Klein) for speed and up to 10 refs.",
    },
    {
        "question": "I want NSFW image-to-video",
        "answer": "Use wan22_i2v (Wan 2.2 I2V) on the H200 with motion LoRAs.",
    },
    {
        "question": "I want text-to-video with synchronized audio",
        "answer": "Use ltx23 (LTX-2.3) — native 48 kHz stereo audio.",
    },
    {
        "question": "Which LLM for coding speed?",
        "answer": "Use uncensored-coding (Qwen 3.6 35B-A3B MoE) for fastest generation.",
    },
]


def get_catalog() -> dict:
    """Return the full catalog document served by ``/api/catalog``."""
    return {
        "llm_models": LLM_MODELS,
        "image_engines": IMAGE_ENGINES,
        "edit_engines": EDIT_ENGINES,
        "video_engines": VIDEO_ENGINES,
        "loras": LORAS,
        "presets": PRESETS,
        "guide_cards": GUIDE_CARDS,
    }
