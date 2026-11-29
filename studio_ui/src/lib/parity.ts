export const EXPECTED_APPS = [
  "uncensored-creative",
  "uncensored-coding",
  "uncensored-hard",
  "studio-image-service",
  "studio-edit-service",
  "wan-video",
  "ltx-video",
] as const;

export type CellState = "ok" | "warn" | "missing" | "unknown";

export interface Cell {
  state: CellState;
  detail: string;
}

const GOOD = /^(deployed|ok|ready|healthy|running|live|green|true)$/i;
const BAD = /^(missing|absent|not.?deployed|red|false)$/i;

function judge(value: unknown): Cell {
  if (value === undefined || value === null || value === false) return { state: "missing", detail: "Not deployed" };
  if (value === true) return { state: "ok", detail: "Deployed" };
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>;
    if (rec.deployed === false) return { state: "missing", detail: "Not deployed" };
    if (rec.deployed === true) return { state: "ok", detail: "Deployed" };
  }
  const text = typeof value === "string" ? value : String((value as Record<string, unknown>).state ?? (value as Record<string, unknown>).status ?? "deployed");
  if (GOOD.test(text)) return { state: "ok", detail: "Deployed" };
  if (BAD.test(text)) return { state: "missing", detail: "Not deployed" };
  return { state: "warn", detail: text };
}

/** `apps` may be a list of names, a list of objects, or a name to state map. */
export function appCell(apps: unknown, expected: string): Cell {
  const names = [expected, `${expected}-serve`];
  if (Array.isArray(apps)) {
    for (const entry of apps) {
      if (typeof entry === "string") {
        if (names.includes(entry)) return { state: "ok", detail: entry === expected ? "Deployed" : `Deployed as ${entry}` };
      } else if (entry && typeof entry === "object") {
        const e = entry as Record<string, unknown>;
        if (names.includes(String(e.name ?? e.app ?? e.app_name ?? e.description))) return judge(e);
      }
    }
    return judge(undefined);
  }
  if (apps && typeof apps === "object") {
    const map = apps as Record<string, unknown>;
    return judge(map[expected] ?? map[`${expected}-serve`]);
  }
  return { state: "unknown", detail: "No data" };
}
