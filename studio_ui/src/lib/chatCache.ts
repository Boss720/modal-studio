/* The conversations endpoint may list titles only, so transcripts are also kept in this browser. */
import type { ChatContentPart, ChatMessage, ChatModel } from "../types";

export interface UiMessage {
  role: "user" | "assistant";
  text: string;
  images?: string[];
  account?: string;
  note?: string;
  error?: string;
}

export interface CachedChat {
  title: string;
  model: ChatModel;
  updated: number;
  messages: UiMessage[];
}

const KEY = "modal-studio.chats.v1";
const LIMIT = 40;

export function loadCache(): Record<string, CachedChat> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, CachedChat>;
  } catch {
    return {};
  }
}

/** Image data is left out: it would exhaust browser storage within a few chats. */
export function saveCache(cache: Record<string, CachedChat>) {
  const trimmed = Object.entries(cache)
    .sort(([, a], [, b]) => b.updated - a.updated)
    .slice(0, LIMIT)
    .map(([id, chat]) => [id, { ...chat, messages: chat.messages.map(({ images: _images, ...m }) => m) }]);
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(trimmed)));
  } catch {
    /* storage full or blocked: history still works for this session */
  }
}

function parseContent(content: unknown): Pick<UiMessage, "text" | "images"> {
  // Stored content may arrive JSON-encoded.
  if (typeof content === "string" && /^["[]/.test(content)) {
    try {
      const decoded: unknown = JSON.parse(content);
      if (typeof decoded === "string" || Array.isArray(decoded)) return parseContent(decoded);
    } catch {
      /* ordinary text that happens to start with a quote or bracket */
    }
  }
  if (Array.isArray(content)) {
    const parts = content as ChatContentPart[];
    return {
      text: parts.map((p) => (p.type === "text" ? p.text : "")).join(""),
      images: parts.flatMap((p) => (p.type === "image_url" ? [p.image_url.url] : [])),
    };
  }
  return { text: typeof content === "string" ? content : "" };
}

export const fromApiMessages = (messages: ChatMessage[]): UiMessage[] =>
  messages.flatMap((m) => (m.role === "system" ? [] : [{ role: m.role, ...parseContent(m.content) }]));

export const toApiMessage = (m: UiMessage): ChatMessage => ({
  role: m.role,
  content: m.images?.length
    ? [{ type: "text", text: m.text }, ...m.images.map((url): ChatContentPart => ({ type: "image_url", image_url: { url } }))]
    : m.text,
});
