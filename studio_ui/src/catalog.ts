/*
 * schemas.py pins request/response models but not the shape of /api/catalog entries.
 * Everything here reads those entries defensively and falls back to built-in guidance.
 */
import type { EditEngine, ImageEngine, RawCatalog, RawEntry, VideoEngine } from "./types";

export type Arch = "flux1" | "sdxl" | "chroma" | "flux3" | "wan" | "ltx" | "qwen";

export interface EngineInfo<Id extends string = string> {
  id: Id;
  name: string;
  bestFor: string;
  gpu: string;
  steps?: number;
  guidance?: number;
  checkpoints?: string[];
}

export interface LoraInfo {
  id: string;
  name: string;
  description: string;
  arch: Arch | null;
  engines: string[];
  triggers: string[];
  defaultWeight: number;
}

export interface Preset {
  id: string;
  name: string;
  engine: string;
  description: string;
  template: string;
  negative: string;
  steps?: number;
  guidance?: number;
  width?: number;
  height?: number;
}

export interface GuideCard {
  title: string;
  engine: string;
  body: string;
}

export interface ChatModelInfo {
  gpu?: string;
  vision?: boolean;
  systemPrompt?: string;
}

export interface Catalog {
  imageEngines: EngineInfo<ImageEngine>[];
  editEngines: EngineInfo<EditEngine>[];
  videoEngines: EngineInfo<VideoEngine>[];
  chatModels: Record<string, ChatModelInfo>;
  loras: LoraInfo[];
  presets: Preset[];
  guideCards: GuideCard[];
}

export const ENGINE_ARCH: Record<string, Arch> = {
  flux_pulsar: "flux1",
  flux_clean: "flux1",
  pony: "sdxl",
  chroma1_hd: "chroma",
  flux3_klein: "flux3",
  qwen_2511: "qwen",
  wan22_i2v: "wan",
  ltx23: "ltx",
};

const IMAGE_ENGINES: EngineInfo<ImageEngine>[] = [
  { id: "flux_pulsar", name: "FLUX.1 + Pulsar", bestFor: "Uncensored photoreal people and scenes", gpu: "H100" },
  { id: "flux_clean", name: "FLUX.1 Clean", bestFor: "General art, products and legible text", gpu: "H100" },
  { id: "pony", name: "Pony Realism", bestFor: "Tag-style prompts and character work", gpu: "H100" },
  { id: "chroma1_hd", name: "Chroma1-HD", bestFor: "Detailed uncensored images with no LoRAs", gpu: "H100" },
  { id: "flux3_klein", name: "FLUX.3 Klein SFW", bestFor: "Fast safe-for-work images from up to 10 references", gpu: "H100" },
];

const EDIT_ENGINES: EngineInfo<EditEngine>[] = [
  { id: "qwen_2511", name: "Qwen-Image-Edit-2511", bestFor: "Deep structural, uncensored edits (BF16)", gpu: "H200" },
  { id: "flux3_klein", name: "FLUX.3 Klein", bestFor: "Fast safe-for-work edits with up to 10 images", gpu: "H100" },
];

const VIDEO_ENGINES: EngineInfo<VideoEngine>[] = [
  { id: "wan22_i2v", name: "Wan 2.2 I2V", bestFor: "NSFW and motion LoRAs, 4-step Lightning", gpu: "H200" },
  { id: "ltx23", name: "LTX-2.3", bestFor: "Fast text or image to video with native stereo audio", gpu: "H100" },
];

const p = (
  id: string, engine: string, name: string, description: string, template: string,
  steps: number, guidance: number, width: number, height: number, negative = "",
): Preset => ({ id, engine, name, description, template, steps, guidance, width, height, negative });

const FALLBACK_PRESETS: Preset[] = [
  p("pulsar-portrait", "flux_pulsar", "Photoreal portrait", "85 mm look, soft window light",
    "{subject}, candid photograph, 85mm lens, soft window light, natural skin texture, shallow depth of field", 28, 3.5, 896, 1152),
  p("pulsar-scene", "flux_pulsar", "Cinematic scene", "Wide frame with film color",
    "{subject}, cinematic still, anamorphic framing, volumetric light, film grain", 30, 3.5, 1344, 768),
  p("clean-product", "flux_clean", "Product shot", "Studio sweep, crisp edges",
    "{subject}, studio product photograph, seamless backdrop, softbox lighting, sharp focus", 28, 3.5, 1024, 1024),
  p("clean-poster", "flux_clean", "Poster art", "Bold composition with headline space",
    "{subject}, poster illustration, bold shapes, limited palette, clear space for a headline", 28, 3.5, 896, 1152),
  p("pony-character", "pony", "Character render", "Score tags added for you",
    "score_9, score_8_up, score_7_up, {subject}, detailed face, realistic lighting", 30, 7, 896, 1152,
    "score_4, score_3, blurry, bad anatomy, extra fingers, watermark"),
  p("chroma-detail", "chroma1_hd", "High detail", "Long natural-language prompt",
    "{subject}, highly detailed photograph, rich texture, balanced exposure", 30, 4, 1024, 1024,
    "blurry, low quality, watermark"),
  p("klein-fast", "flux3_klein", "Quick draft", "Four steps, fast turnaround",
    "{subject}, clean composition, even lighting", 4, 1, 1024, 1024),
  p("klein-merge", "flux3_klein", "Combine references", "Blend subjects from your uploads",
    "{subject}. Keep the identity and colors from the reference images.", 4, 1, 1152, 896),
];

const FALLBACK_GUIDE: GuideCard[] = [
  { title: "Stories, roleplay and describing images", engine: "Gemma 4 31B", body: "Pick Creative in Chat & Code." },
  { title: "Writing and fixing code", engine: "Qwen 3.6 MoE", body: "Pick Coding in Chat & Code." },
  { title: "Math, planning and tricky logic", engine: "Qwen 3.8 27B", body: "Pick Hard Reasoning in Chat & Code." },
  { title: "Photoreal images", engine: "FLUX.1 + Pulsar", body: "Switch to Chroma1-HD if you want results with no LoRAs." },
  { title: "Change an existing picture", engine: "Qwen-Image-Edit-2511", body: "Use FLUX.3 Klein for faster safe-for-work edits." },
  { title: "Animate a still", engine: "Wan 2.2 I2V", body: "Motion LoRAs control how the subject moves." },
  { title: "Video with sound or dialogue", engine: "LTX-2.3", body: "Starts from text or an image and generates stereo audio." },
];

const isRecord = (v: unknown): v is RawEntry => typeof v === "object" && v !== null && !Array.isArray(v);

/** Accepts an array of entries, or an object keyed by id (possibly of arrays). */
function entries(value: unknown): RawEntry[] {
  if (Array.isArray(value)) return value.filter(isRecord);
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([key, v]): RawEntry[] => {
    if (Array.isArray(v)) return v.filter(isRecord).map((e) => ({ group: key, ...e }));
    return isRecord(v) ? [{ id: key, ...v }] : [];
  });
}

const str = (e: RawEntry, ...keys: string[]): string => {
  for (const k of keys) {
    const v = e[k];
    if (typeof v === "string" && v.trim()) return v;
    if (Array.isArray(v) && v.length && v.every((x) => typeof x === "string")) return v.join(", ");
  }
  return "";
};

const num = (e: RawEntry, ...keys: string[]): number | undefined => {
  for (const k of keys) if (typeof e[k] === "number") return e[k] as number;
  return undefined;
};

const list = (e: RawEntry, ...keys: string[]): string[] => {
  for (const k of keys) {
    const v = e[k];
    if (Array.isArray(v)) return v.filter((x): x is string => typeof x === "string" && !!x.trim());
    if (typeof v === "string" && v.trim()) return v.split(",").map((s) => s.trim()).filter(Boolean);
  }
  return [];
};

export function archFromText(text: string): Arch | null {
  const t = text.toLowerCase().replace(/[\s._-]/g, "");
  if (!t) return null;
  if (t.includes("wan")) return "wan";
  if (t.includes("ltx")) return "ltx";
  if (t.includes("qwen")) return "qwen";
  if (t.includes("chroma")) return "chroma";
  if (t.includes("flux3") || t.includes("klein")) return "flux3";
  if (t.includes("pony") || t.includes("sdxl") || t === "xl") return "sdxl";
  if (t.includes("flux")) return "flux1";
  return null;
}

function mergeEngines<Id extends string>(base: EngineInfo<Id>[], raw: unknown): EngineInfo<Id>[] {
  const byId = new Map(entries(raw).map((e) => [str(e, "id", "engine", "key"), e]));
  return base.map((engine) => {
    const e = byId.get(engine.id);
    if (!e) return engine;
    return {
      id: engine.id,
      name: engine.name,
      bestFor: str(e, "best_for", "bestFor") || engine.bestFor,
      gpu: str(e, "gpu", "gpu_label", "gpus") || engine.gpu,
      steps: num(e, "default_steps"),
      guidance: num(e, "default_cfg", "true_cfg"),
      checkpoints: list(e, "checkpoints"),
    };
  });
}

function readLora(e: RawEntry): LoraInfo | null {
  const id = str(e, "id", "key", "filename", "name");
  if (!id) return null;
  const engines = list(e, "engines", "compatible_engines", "engine");
  return {
    id,
    name: str(e, "name", "label", "title") || id,
    description: str(e, "description", "best_for", "notes"),
    arch: archFromText(str(e, "arch", "architecture", "base_model", "base", "family", "group")),
    engines,
    triggers: list(e, "trigger_words", "triggers", "trigger", "trigger_word"),
    defaultWeight: Math.min(2, Math.max(0, num(e, "default_weight", "weight", "strength", "default_strength") ?? 0.8)),
  };
}

function readPreset(e: RawEntry): Preset | null {
  const settings = isRecord(e.params) ? e.params : isRecord(e.settings) ? e.settings : {};
  const m: RawEntry = { ...settings, ...e };
  const engine = str(m, "engine", "engine_id");
  const name = str(m, "name", "label", "title");
  if (!engine || !name) return null;
  return {
    id: str(m, "id", "key") || `${engine}-${name}`,
    engine,
    name,
    description: str(m, "description", "explanation", "best_for"),
    template: str(m, "prompt_template", "template", "prompt"),
    negative: str(m, "negative_prompt", "negative"),
    steps: num(m, "steps", "num_inference_steps"),
    guidance: num(m, "guidance_scale", "cfg", "guidance", "true_cfg"),
    width: num(m, "width"),
    height: num(m, "height"),
  };
}

export function buildCatalog(raw: RawCatalog | null): Catalog {
  const r = raw ?? {};
  const loras = entries(r.loras).map(readLora).filter((l): l is LoraInfo => l !== null);
  const remote = entries(r.presets).map(readPreset).filter((x): x is Preset => x !== null);
  const names = new Set(FALLBACK_PRESETS.map((x) => `${x.engine}:${x.name}`));
  const guide = entries(r.guide_cards)
    .map((e) => ({
      title: str(e, "title", "question", "task", "use_case", "name"),
      engine: str(e, "engine_name", "recommended", "model", "engine"),
      body: str(e, "body", "answer", "description", "best_for", "summary"),
    }))
    .filter((g) => g.title);
  const chatModels: Record<string, ChatModelInfo> = {};
  for (const e of entries(r.llm_models)) {
    const id = str(e, "id", "model", "key");
    if (!id) continue;
    chatModels[id] = {
      gpu: str(e, "gpu", "gpu_label", "gpus") || undefined,
      vision: typeof e.supports_vision === "boolean" ? e.supports_vision : undefined,
      systemPrompt: str(e, "default_system_prompt") || undefined,
    };
  }
  return {
    imageEngines: mergeEngines(IMAGE_ENGINES, r.image_engines),
    editEngines: mergeEngines(EDIT_ENGINES, r.edit_engines),
    videoEngines: mergeEngines(VIDEO_ENGINES, r.video_engines),
    chatModels,
    loras,
    presets: [...FALLBACK_PRESETS, ...remote.filter((x) => !names.has(`${x.engine}:${x.name}`))],
    guideCards: guide.length ? guide : FALLBACK_GUIDE,
  };
}

/** Architecture-safe filter: a LoRA with no declared compatibility is never offered. */
export function lorasForEngine(loras: LoraInfo[], engine: string): LoraInfo[] {
  const arch = ENGINE_ARCH[engine];
  if (arch === "chroma" || arch === "flux3") return [];
  return loras.filter((l) => {
    if (l.arch) return l.arch === arch;
    return l.engines.includes(engine);
  });
}
