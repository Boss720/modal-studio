/* Mirrors studio_backend/schemas.py. Keep field names and literal unions identical. */

export interface LoraSelection {
  id: string;
  weight: number; // 0.0 – 2.0
}

export type AccountState =
  | "healthy"
  | "soft_capped"
  | "hard_capped"
  | "exhausted"
  | "cooldown"
  | "error"
  | "disabled";

export interface AccountStatus {
  profile: string;
  enabled: boolean;
  state: AccountState;
  monthly_credit_usd: number;
  compute_spent_usd: number;
  in_flight_reserved_usd: number;
  reported_remaining_usd: number;
  effective_remaining_usd: number;
  storage_gb: number;
  storage_free_cap_gb: number;
  billed_overage_usd: number;
  warm_tasks: Record<string, unknown>[];
  deployed_apps: string[];
  cooldown_until: number | null;
  last_error: string | null;
  last_updated: number | null;
}

export interface RoutingPolicy {
  soft_warn_usd: number; // 0 – 30
  hard_stop_usd: number; // 0 – 30
  allow_overage: boolean;
  prefer_warm_container: boolean;
  account_enabled: Record<string, boolean>;
}

export type ImageEngine = "flux_pulsar" | "flux_clean" | "pony" | "chroma1_hd" | "flux3_klein";
export type EditEngine = "qwen_2511" | "flux3_klein";
export type VideoEngine = "wan22_i2v" | "ltx23";
export type VideoMode = "i2v" | "t2v";
export type ChatModel = "uncensored-creative" | "uncensored-coding" | "uncensored-hard";

export interface PromptCoachRequest {
  kind: "image" | "edit" | "video";
  prompt: string;
  engine: ImageEngine | EditEngine | VideoEngine;
  mode?: VideoMode;
  has_reference: boolean;
  reference_count: number;
  audio_prompt?: string;
}

export interface PromptCoachRecommendation {
  engine: PromptCoachRequest["engine"];
  prompt: string;
  negative_prompt: string;
  loras: LoraSelection[];
  added_triggers?: Record<string, string[]>;
  settings: {
    checkpoint?: string | null;
    width?: number;
    height?: number;
    num_images?: number;
    steps?: number;
    guidance_scale?: number;
    true_cfg?: number;
    num_frames?: number;
    fps?: number;
    lightning?: boolean;
    mode?: VideoMode;
    audio_prompt?: string;
  };
  reason: string;
}

export interface ImageGenerateRequest {
  engine: ImageEngine;
  checkpoint?: string | null;
  prompt: string;
  negative_prompt?: string;
  width?: number; // 512 – 2048
  height?: number; // 512 – 2048
  steps?: number; // 4 – 60
  guidance_scale?: number; // 1 – 15
  seed?: number | null;
  num_images?: number; // 1 – 4
  loras?: LoraSelection[];
  reference_image_ids?: string[];
  pin_account?: string | null;
}

export interface ImageEditRequest {
  engine: EditEngine;
  prompt: string;
  negative_prompt?: string;
  steps?: number; // 4 – 60
  true_cfg?: number; // 1 – 12
  seed?: number | null;
  init_image_b64?: string | null;
  gallery_item_id?: string | null;
  extra_reference_b64s?: string[];
  pin_account?: string | null;
}

export interface VideoGenerateRequest {
  engine: VideoEngine;
  mode: VideoMode;
  prompt: string;
  audio_prompt?: string;
  negative_prompt?: string;
  init_image_b64?: string | null;
  gallery_item_id?: string | null;
  width?: number; // 384 – 1280
  height?: number; // 384 – 1280
  num_frames?: number; // 17 – 161
  fps?: number; // 8 – 30
  steps?: number; // 4 – 50
  guidance_scale?: number; // 1 – 12
  seed?: number | null;
  lightning?: boolean;
  loras?: LoraSelection[];
  pin_account?: string | null;
}

export type ChatRole = "system" | "user" | "assistant";

export type ChatContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export interface ChatMessage {
  role: ChatRole;
  content: string | ChatContentPart[]; // schema: Any (OpenAI-style content)
}

export interface ChatRequest {
  model: ChatModel;
  messages: ChatMessage[];
  temperature?: number; // 0 – 2
  max_tokens?: number; // 1 – 32768
  stream?: boolean;
  conversation_id?: string | null;
  pin_account?: string | null;
}

export type JobKind = "image" | "edit" | "video" | "chat" | "warm";
export type JobStatus = "queued" | "routing" | "running" | "completed" | "failed" | "cancelled";

export interface JobRecord {
  id: string;
  kind: JobKind;
  engine: string;
  status: JobStatus;
  stage: string;
  account: string | null;
  gpu: string | null;
  failover_note: string | null;
  prompt: string;
  params: Record<string, unknown>;
  output_ids: string[];
  error: string | null;
  est_cost_usd: number;
  duration_sec: number | null;
  created_at: number;
  updated_at: number;
}

export type GalleryKind = "image" | "edit" | "video";

export interface GalleryItem {
  id: string;
  kind: GalleryKind;
  engine: string;
  account: string;
  gpu: string;
  prompt: string;
  negative_prompt: string;
  params: Record<string, unknown>;
  file_path: string;
  url: string;
  width: number | null;
  height: number | null;
  duration_sec: number | null;
  est_cost_usd: number;
  starred: boolean;
  parent_id: string | null;
  created_at: number;
}

export type KillMode = "soft_containers" | "hard_apps";

export interface KillSwitchRequest {
  mode: KillMode;
  profiles?: string[] | null;
  confirm_hard_stop: boolean;
}

/* ---------- Endpoint response shapes ---------- */

export interface FleetStatus {
  accounts: AccountStatus[];
  policy: RoutingPolicy;
  total_remaining_usd: number;
  active_gpu_count: number;
  reset_date: string | number | null;
}

export interface FleetParity {
  accounts: Record<
    string,
    { apps: unknown; volumes: unknown; storage_gb: number; secrets: unknown }
  >;
}

/** Catalog entries are not pinned by schemas.py, so they are read defensively (see catalog.ts). */
export type RawEntry = Record<string, unknown>;

export interface RawCatalog {
  llm_models?: unknown;
  image_engines?: unknown;
  edit_engines?: unknown;
  video_engines?: unknown;
  loras?: unknown;
  presets?: unknown;
  guide_cards?: unknown;
}

export interface Conversation {
  id: string;
  title?: string;
  model?: ChatModel;
  updated_at?: number;
  created_at?: number;
  messages?: ChatMessage[];
}

export interface ChatStreamChunk {
  delta?: string;
  account?: string;
  conversation_id?: string;
  done?: boolean;
  failover_note?: string | null;
  error?: string;
}

export type TelemetryMessage =
  | { type: "fleet_update"; data: FleetStatus }
  | { type: "job_update"; data: JobRecord }
  | { type: "toast"; data: unknown };
