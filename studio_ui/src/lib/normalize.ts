/*
 * Accepts both the documented API contract (wrapped objects) and the looser shapes the
 * backend may return (bare arrays, accounts keyed by profile, SQLite 0/1 and JSON strings).
 */
import type {
  AccountStatus, ChatStreamChunk, Conversation, FleetParity, FleetStatus, GalleryItem, JobKind,
  JobRecord, RoutingPolicy,
} from "../types";
import { describeWarm } from "./format";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const n = (v: unknown, fallback = 0) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

function parseJson<T>(v: unknown, fallback: T): T {
  if (typeof v !== "string") return (v ?? fallback) as T;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
}

function listFrom<T>(raw: unknown, key: string): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (isObj(raw) && Array.isArray(raw[key])) return raw[key] as T[];
  throw new Error(`The backend sent an unexpected ${key} response.`);
}

export const DEFAULT_POLICY: RoutingPolicy = {
  soft_warn_usd: 27,
  hard_stop_usd: 29.5,
  allow_overage: false,
  prefer_warm_container: true,
  account_enabled: { "account-a": true, "account-b": true, "account-c": true, "account-d": true },
};

export function normalizeFleet(raw: unknown): FleetStatus {
  if (!isObj(raw)) throw new Error("The backend sent an unexpected fleet response.");
  const source = raw.accounts;
  const rows: Obj[] = Array.isArray(source)
    ? (source as Obj[])
    : isObj(source)
      ? Object.entries(source).map(([profile, a]) => ({ profile, ...(a as Obj) }))
      : [];
  const policy: RoutingPolicy = { ...DEFAULT_POLICY, ...(isObj(raw.policy) ? (raw.policy as Partial<RoutingPolicy>) : {}) };
  const accounts: AccountStatus[] = rows.map((a) => {
    const monthly = n(a.monthly_credit_usd, 30);
    const profile = String(a.profile);
    return {
      profile,
      enabled: a.enabled !== false && policy.account_enabled[profile] !== false,
      state: (a.state as AccountStatus["state"]) ?? "healthy",
      monthly_credit_usd: monthly,
      compute_spent_usd: n(a.compute_spent_usd),
      in_flight_reserved_usd: n(a.in_flight_reserved_usd),
      reported_remaining_usd: n(a.reported_remaining_usd, monthly),
      effective_remaining_usd: n(a.effective_remaining_usd, monthly),
      storage_gb: n(a.storage_gb),
      storage_free_cap_gb: n(a.storage_free_cap_gb, 1024),
      billed_overage_usd: n(a.billed_overage_usd),
      warm_tasks: Array.isArray(a.warm_tasks) ? (a.warm_tasks as Obj[]) : [],
      deployed_apps: Array.isArray(a.deployed_apps) ? (a.deployed_apps as string[]) : [],
      cooldown_until: (a.cooldown_until as number | null) ?? null,
      last_error: (a.last_error as string | null) ?? null,
      last_updated: (a.last_updated as number | null) ?? null,
    };
  });
  const warm = accounts.reduce((sum, a) => sum + a.warm_tasks.reduce((s, t) => s + describeWarm(t).count, 0), 0);
  return {
    accounts,
    policy,
    total_remaining_usd: n(
      raw.total_remaining_usd,
      accounts.reduce((s, a) => s + Math.max(0, a.effective_remaining_usd), 0),
    ),
    active_gpu_count: n(raw.active_gpu_count, warm),
    reset_date: (raw.reset_date as string | number | null) ?? null,
  };
}

export function normalizeJob(j: JobRecord): JobRecord {
  return {
    ...j,
    stage: j.stage || "Queued",
    account: j.account ?? null,
    gpu: j.gpu ?? null,
    failover_note: j.failover_note ?? null,
    prompt: j.prompt ?? "",
    params: parseJson<Obj>(j.params, {}),
    output_ids: parseJson<string[]>(j.output_ids, []),
    error: j.error ?? null,
    est_cost_usd: n(j.est_cost_usd),
    duration_sec: j.duration_sec ?? null,
  };
}

/** Generate endpoints return a JobRecord, or just {job_id, status}; fill the gap until the next update. */
export function jobFromSubmit(raw: unknown, kind: JobKind, engine: string, prompt: string): JobRecord {
  if (isObj(raw) && typeof raw.id === "string") return normalizeJob(raw as unknown as JobRecord);
  if (!isObj(raw) || typeof raw.job_id !== "string") throw new Error("The backend did not return a job id.");
  const now = Date.now() / 1000;
  return normalizeJob({
    id: raw.job_id, kind, engine, prompt,
    status: (raw.status as JobRecord["status"]) ?? "queued",
    stage: "Queued", account: null, gpu: null, failover_note: null, params: {}, output_ids: [],
    error: null, est_cost_usd: 0, duration_sec: null, created_at: now,
    // Zero so any record from the server supersedes this placeholder.
    updated_at: 0,
  });
}

export const jobList = (raw: unknown) => listFrom<JobRecord>(raw, "jobs").map(normalizeJob);

export function normalizeItem(i: GalleryItem): GalleryItem {
  return {
    ...i,
    gpu: i.gpu ?? "",
    prompt: i.prompt ?? "",
    negative_prompt: i.negative_prompt ?? "",
    params: parseJson<Obj>(i.params, {}),
    starred: Boolean(i.starred),
    est_cost_usd: n(i.est_cost_usd),
  };
}

export const galleryList = (raw: unknown) => listFrom<GalleryItem>(raw, "items").map(normalizeItem);
export const conversationList = (raw: unknown) => listFrom<Conversation>(raw, "conversations");

export function normalizeParity(raw: unknown): FleetParity {
  if (!isObj(raw)) throw new Error("The backend sent an unexpected parity response.");
  return { accounts: (isObj(raw.accounts) ? raw.accounts : raw) as FleetParity["accounts"] };
}

/** Handles the Studio stream format and raw OpenAI chunks relayed from vLLM. */
export function normalizeChunk(raw: unknown): ChatStreamChunk {
  if (!isObj(raw)) return {};
  const chunk = raw as ChatStreamChunk & { choices?: { delta?: { content?: unknown } }[] };
  const content = chunk.choices?.[0]?.delta?.content;
  const error = isObj(raw.error) ? String((raw.error as Obj).message ?? "Model error") : chunk.error;
  return { ...chunk, error, delta: typeof chunk.delta === "string" ? chunk.delta : typeof content === "string" ? content : undefined };
}
