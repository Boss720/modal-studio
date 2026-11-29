import type {
  ChatRequest,
  ChatStreamChunk,
  Conversation,
  FleetParity,
  FleetStatus,
  GalleryItem,
  ImageEditRequest,
  ImageGenerateRequest,
  JobRecord,
  KillSwitchRequest,
  PromptCoachRecommendation,
  PromptCoachRequest,
  RawCatalog,
  RoutingPolicy,
  VideoGenerateRequest,
} from "./types";
import {
  conversationList, galleryList, jobFromSubmit, jobList, normalizeChunk, normalizeFleet, normalizeItem, normalizeParity,
} from "./lib/normalize";

export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

async function errorFrom(res: Response): Promise<ApiError> {
  let message = `${res.status} ${res.statusText}`;
  try {
    const body = await res.json();
    const detail = body?.detail ?? body?.error?.message ?? body?.error ?? body?.message;
    if (typeof detail === "string") message = detail;
    else if (Array.isArray(detail)) {
      message = detail
        .map((d) => `${(d.loc ?? []).slice(1).join(".")}: ${d.msg}`)
        .join("; ");
    }
  } catch {
    /* non-JSON error body: keep the status line */
  }
  return new ApiError(message, res.status);
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("Can't reach the Studio backend. Start it with `modal-studio`, then retry.", 0);
  }
  if (!res.ok) throw await errorFrom(res);
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export interface GalleryQuery {
  kind?: string;
  engine?: string;
  account?: string;
  starred?: boolean;
  q?: string;
}

export const api = {
  catalog: () => request<RawCatalog>("GET", "/api/catalog"),
  coachPrompt: (body: PromptCoachRequest) =>
    request<PromptCoachRecommendation>("POST", "/api/prompt-coach", body),
  fleetStatus: async (): Promise<FleetStatus> => normalizeFleet(await request("GET", "/api/fleet/status")),
  fleetRefresh: async (): Promise<FleetStatus> => normalizeFleet(await request("POST", "/api/fleet/refresh")),
  fleetParity: async (): Promise<FleetParity> => normalizeParity(await request("GET", "/api/fleet/parity")),
  savePolicy: (policy: RoutingPolicy) => request<unknown>("PUT", "/api/fleet/policy", policy),
  kill: (body: KillSwitchRequest) => request<unknown>("POST", "/api/fleet/kill", body),
  /** `profile` names the account chosen for the warm-up; `pin_account` stays as the user set it. */
  warm: (engine: string, pin_account: string | null, profile: string) =>
    request<unknown>("POST", "/api/fleet/warm", { engine, pin_account, profile }),
  generateImage: async (body: ImageGenerateRequest): Promise<JobRecord> =>
    jobFromSubmit(await request("POST", "/api/image/generate", body), "image", body.engine, body.prompt),
  editImage: async (body: ImageEditRequest): Promise<JobRecord> =>
    jobFromSubmit(await request("POST", "/api/image/edit", body), "edit", body.engine, body.prompt),
  generateVideo: async (body: VideoGenerateRequest): Promise<JobRecord> =>
    jobFromSubmit(await request("POST", "/api/video/generate", body), "video", body.engine, body.prompt),
  jobs: async () => ({ jobs: jobList(await request("GET", "/api/jobs")) }),
  gallery: async (query: GalleryQuery = {}) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== "" && value !== false) params.set(key, String(value));
    }
    const qs = params.toString();
    return { items: galleryList(await request("GET", `/api/gallery${qs ? `?${qs}` : ""}`)) };
  },
  star: async (id: string): Promise<GalleryItem> =>
    normalizeItem(await request<GalleryItem>("POST", `/api/gallery/${encodeURIComponent(id)}/star`)),
  deleteItem: (id: string) => request<unknown>("DELETE", `/api/gallery/${encodeURIComponent(id)}`),
  conversations: async (): Promise<{ conversations: Conversation[] }> => ({
    conversations: conversationList(await request("GET", "/api/chat/conversations")),
  }),
  deleteConversation: (id: string) =>
    request<unknown>("DELETE", `/api/chat/conversations/${encodeURIComponent(id)}`),
};

/** POST /api/chat/completions and feed each SSE `data:` payload to onChunk. */
export async function streamChat(
  body: ChatRequest,
  onChunk: (chunk: ChatStreamChunk) => void,
  signal: AbortSignal,
): Promise<void> {
  const res = await fetch("/api/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) throw await errorFrom(res);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finished = false;

  const consume = (event: string) => {
    const data = event
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data) return;
    if (data === "[DONE]") {
      finished = true;
      return;
    }
    let chunk: ChatStreamChunk;
    try {
      chunk = normalizeChunk(JSON.parse(data));
    } catch {
      return; // ignore keep-alives and malformed frames
    }
    if (chunk.done) finished = true;
    onChunk(chunk);
  };

  for (;;) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value, { stream: !done }).replace(/\r/g, "");
    let split = buffer.indexOf("\n\n");
    while (split !== -1) {
      consume(buffer.slice(0, split));
      buffer = buffer.slice(split + 2);
      split = buffer.indexOf("\n\n");
    }
    if (done) break;
  }
  if (buffer.trim()) consume(buffer);
  if (!finished) throw new ApiError("The reply stream ended early. Send the message again.", 0);
}
