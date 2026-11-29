import type { AccountState, AccountStatus, GalleryItem } from "../types";

export const usd = (n: number | null | undefined, digits = 2) =>
  `$${(Number.isFinite(n) ? (n as number) : 0).toFixed(digits)}`;

export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ");

/** Backend timestamps are unix seconds. */
export function timeAgo(ts: number | null | undefined): string {
  if (!ts) return "never";
  const s = Math.max(0, Date.now() / 1000 - ts);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

export function duration(sec: number | null | undefined): string {
  if (sec === null || sec === undefined) return "–";
  if (sec < 60) return `${sec.toFixed(sec < 10 ? 1 : 0)} s`;
  return `${Math.floor(sec / 60)} min ${Math.round(sec % 60)} s`;
}

export function resetCountdown(reset: string | number | null | undefined): string {
  if (reset === null || reset === undefined || reset === "") {
    // No date from the backend: assume monthly credit renews on the 1st, and say so.
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const days = Math.max(1, Math.ceil((next.getTime() - now.getTime()) / 86_400_000));
    return `Resets about ${next.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, in ${days} d`;
  }
  // Date-only strings are parsed as local midnight so the day count doesn't drift by timezone.
  const date =
    typeof reset === "number"
      ? new Date(reset * 1000)
      : new Date(/^\d{4}-\d{2}-\d{2}$/.test(reset) ? `${reset}T00:00:00` : reset);
  if (Number.isNaN(date.getTime())) return `Resets ${reset}`;
  const ms = date.getTime() - Date.now();
  const when = date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  if (ms <= 0) return `Reset due ${when}`;
  const days = Math.floor(ms / 86_400_000);
  const hours = Math.floor((ms % 86_400_000) / 3_600_000);
  return days > 0 ? `Resets ${when}, in ${days} d ${hours} h` : `Resets ${when}, in ${hours} h`;
}

export const STATE_META: Record<AccountState, { label: string; dot: string; text: string; bar: string }> = {
  healthy: { label: "Healthy", dot: "bg-emerald-400", text: "text-emerald-300", bar: "bg-emerald-400" },
  soft_capped: { label: "Near cap", dot: "bg-amber-400", text: "text-amber-300", bar: "bg-amber-400" },
  hard_capped: { label: "At hard stop", dot: "bg-rose-400", text: "text-rose-300", bar: "bg-rose-400" },
  exhausted: { label: "Out of credit", dot: "bg-rose-500", text: "text-rose-300", bar: "bg-rose-500" },
  cooldown: { label: "Cooling down", dot: "bg-cyan-400", text: "text-cyan-300", bar: "bg-cyan-400" },
  error: { label: "Error", dot: "bg-rose-400", text: "text-rose-300", bar: "bg-rose-400" },
  disabled: { label: "Disabled", dot: "bg-slate-500", text: "text-slate-400", bar: "bg-slate-500" },
};

export const stateOf = (a: AccountStatus) => STATE_META[a.enabled ? a.state : "disabled"] ?? STATE_META.error;

export function describeWarm(task: Record<string, unknown>): { name: string; gpu: string; count: number } {
  const pick = (...keys: string[]) => {
    for (const k of keys) if (typeof task[k] === "string" && task[k]) return task[k] as string;
    return "";
  };
  const count = Number(task.containers ?? task.count ?? 1);
  return {
    name: pick("app", "app_name", "engine", "function", "name", "description") || "Container",
    gpu: pick("gpu", "gpu_type", "gpu_name"),
    count: Number.isFinite(count) && count > 0 ? count : 1,
  };
}

export const isVideo = (item: Pick<GalleryItem, "kind">) => item.kind === "video";

export function fileToDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("Could not read that file"));
    reader.readAsDataURL(file);
  });
}

/** Backend *_b64 fields take bare base64, without the data: prefix. */
export const stripDataUrl = (dataUrl: string) => dataUrl.replace(/^data:[^,]*,/, "");

export async function urlToDataUrl(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load ${url} (${res.status})`);
  return fileToDataUrl(await res.blob());
}

export const randomSeed = () => Math.floor(Math.random() * 2_147_483_647);

export const parseSeed = (value: string): number | null => {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
};

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
