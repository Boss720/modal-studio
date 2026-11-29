import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUp, ImagePlus, MessageSquarePlus, PanelLeft, Plug, Settings2, Square, Trash2, X } from "lucide-react";
import { api, streamChat } from "../api";
import { ConnectModal } from "../components/ConnectModal";
import { Markdown } from "../components/Markdown";
import { readImages } from "../components/Media";
import { RoutingSelect } from "../components/RoutingSelect";
import { Button, ChoiceCards, CopyButton, Field, Notice, Pill, Slider } from "../components/ui";
import { fromApiMessages, loadCache, saveCache, toApiMessage, type CachedChat, type UiMessage } from "../lib/chatCache";
import { cx, timeAgo } from "../lib/format";
import { errorText, useStudio } from "../state/store";
import type { ChatMessage, ChatModel, Conversation } from "../types";

const MODELS: { id: ChatModel; title: string; detail: string; vision: boolean; gpu: string }[] = [
  { id: "uncensored-creative", title: "Creative, Gemma 4 31B", detail: "Best for stories, roleplay, brainstorming and describing images", vision: true, gpu: "H100" },
  { id: "uncensored-coding", title: "Coding, Qwen 3.6 MoE", detail: "Best for writing, fixing and refactoring code quickly", vision: false, gpu: "H100" },
  { id: "uncensored-hard", title: "Hard reasoning, Qwen 3.8 27B", detail: "Best for math, planning and difficult multi-step problems", vision: true, gpu: "H100" },
];

const PROMPTS = [
  { id: "default", name: "Model default", text: "" },
  { id: "concise", name: "Concise assistant", text: "Answer directly and briefly. Use lists or code only when they make the answer clearer." },
  { id: "writer", name: "Creative writer", text: "You are a skilled fiction writer. Use concrete sensory detail, distinct character voices and natural dialogue." },
  { id: "reviewer", name: "Senior code reviewer", text: "You are a senior software engineer. Point out bugs and risks first, then show corrected code in fenced blocks." },
  { id: "reasoner", name: "Step-by-step reasoner", text: "Work through the problem step by step, state your assumptions, and verify the result before giving the final answer." },
  { id: "custom", name: "Custom", text: "" },
];

const STARTERS: Record<ChatModel, string[]> = {
  "uncensored-creative": ["Write the opening page of a heist story set on a night ferry.", "Give me ten unusual names for a coffee roastery."],
  "uncensored-coding": ["Write a Python function that retries an HTTP request with backoff.", "Explain this stack trace and how to fix it."],
  "uncensored-hard": ["Plan a four week study schedule for linear algebra.", "Prove that the square root of 2 is irrational."],
};

export function ChatView() {
  const { catalog, toast, tab, reloadFleet } = useStudio();
  const [model, setModel] = useState<ChatModel>("uncensored-creative");
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [promptId, setPromptId] = useState("default");
  const [custom, setCustom] = useState("");
  const [temperature, setTemperature] = useState(0.7);
  const [maxTokens, setMaxTokens] = useState(2048);
  const [pin, setPin] = useState("");
  const [settings, setSettings] = useState(false);
  const [connect, setConnect] = useState(false);
  const [history, setHistory] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [localId, setLocalId] = useState<string | null>(null);
  const [remote, setRemote] = useState<Conversation[]>([]);
  const [cache, setCache] = useState<Record<string, CachedChat>>(loadCache);
  const [listError, setListError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);

  const abort = useRef<AbortController | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const pinnedToEnd = useRef(true);
  const fileInput = useRef<HTMLInputElement>(null);

  const meta = MODELS.find((m) => m.id === model)!;
  const vision = catalog.chatModels[model]?.vision ?? meta.vision;
  const preset = PROMPTS.find((p) => p.id === promptId)!;
  const systemPrompt =
    promptId === "custom" ? custom : promptId === "default" ? catalog.chatModels[model]?.systemPrompt ?? "" : preset.text;

  const reloadList = useCallback(async () => {
    try {
      setRemote((await api.conversations()).conversations);
      setListError(null);
    } catch (e) {
      setListError(errorText(e));
    }
  }, []);

  useEffect(() => { void reloadList(); }, [reloadList]);
  useEffect(() => () => abort.current?.abort(), []);

  const activeKey = conversationId ?? localId;

  // Persist once a reply settles rather than on every token.
  useEffect(() => {
    if (streaming || !activeKey || !messages.length) return;
    setCache((c) => {
      const title = messages.find((m) => m.role === "user")?.text.slice(0, 60) || "Image question";
      const unchanged = c[activeKey]?.messages === messages;
      if (unchanged) return c;
      const next = { ...c, [activeKey]: { title, model, updated: Date.now() / 1000, messages } };
      saveCache(next);
      return next;
    });
  }, [streaming, activeKey, messages, model]);

  useEffect(() => {
    const el = scroller.current;
    if (el && pinnedToEnd.current) el.scrollTop = el.scrollHeight;
  }, [messages, tab]);

  /** Leave the current thread: keep what has streamed so far, then detach the request from the view. */
  const leaveThread = () => {
    if (!abort.current) return;
    abort.current.abort();
    abort.current = null;
    setStreaming(false);
    if (activeKey && messages.length) {
      setCache((c) => {
        const title = messages.find((m) => m.role === "user")?.text.slice(0, 60) || "Image question";
        const next = { ...c, [activeKey]: { title, model, updated: Date.now() / 1000, messages } };
        saveCache(next);
        return next;
      });
    }
  };

  const newChat = () => {
    leaveThread();
    setMessages([]);
    setConversationId(null);
    setLocalId(null);
    setImages([]);
    setMissing(false);
    setHistory(false);
  };

  const openChat = (id: string) => {
    if (id === activeKey) return setHistory(false);
    leaveThread();
    const server = remote.find((c) => c.id === id);
    const local = cache[id];
    const loaded = local?.messages ?? (server?.messages ? fromApiMessages(server.messages) : []);
    setMessages(loaded);
    setMissing(!loaded.length);
    const nextModel = local?.model ?? server?.model;
    if (nextModel && MODELS.some((m) => m.id === nextModel)) setModel(nextModel);
    setConversationId(server ? id : null);
    setLocalId(server ? null : id);
    setHistory(false);
    pinnedToEnd.current = true;
  };

  const deleteChat = async (id: string) => {
    try {
      if (remote.some((c) => c.id === id)) await api.deleteConversation(id);
      setRemote((r) => r.filter((c) => c.id !== id));
      setCache((c) => {
        const { [id]: _gone, ...rest } = c;
        saveCache(rest);
        return rest;
      });
      if (id === activeKey) {
        abort.current?.abort();
        abort.current = null;
        setStreaming(false);
        setMessages([]);
        setConversationId(null);
        setLocalId(null);
      }
    } catch (e) {
      toast("error", "Could not delete the conversation", errorText(e));
    }
  };

  const send = async (text = draft) => {
    const trimmed = text.trim();
    if (streaming || (!trimmed && !images.length)) return;
    if (images.length && !vision) {
      toast("warning", "This model can't read images", "Remove the attachment or switch to Creative or Hard reasoning.");
      return;
    }
    const user: UiMessage = { role: "user", text: trimmed, images: images.length ? images : undefined };
    const thread = [...messages, user];
    const payload: ChatMessage[] = [
      ...(systemPrompt.trim() ? [{ role: "system" as const, content: systemPrompt.trim() }] : []),
      ...thread.filter((m) => m.text || m.images?.length).map(toApiMessage),
    ];
    if (!conversationId && !localId) setLocalId(`local-${Date.now()}`);
    setMessages([...thread, { role: "assistant", text: "" }]);
    setDraft("");
    setImages([]);
    setMissing(false);
    setStreaming(true);
    pinnedToEnd.current = true;

    const controller = new AbortController();
    abort.current = controller;
    // A superseded request (new chat, other conversation) must not write into the current thread.
    const patch = (fn: (m: UiMessage) => UiMessage) => {
      if (abort.current !== controller) return;
      setMessages((list) => list.map((m, i) => (i === list.length - 1 && m.role === "assistant" ? fn(m) : m)));
    };
    let received = false;
    try {
      await streamChat(
        { model, messages: payload, temperature, max_tokens: maxTokens, stream: true, conversation_id: conversationId, pin_account: pin || null },
        (chunk) => {
          if (abort.current !== controller) return;
          if (chunk.delta) received = true;
          if (chunk.conversation_id) setConversationId(chunk.conversation_id);
          patch((m) => ({
            ...m,
            text: m.text + (chunk.delta ?? ""),
            account: chunk.account || m.account,
            note: chunk.failover_note || m.note,
            error: chunk.error || m.error,
          }));
          if (chunk.failover_note) toast("warning", "Switched accounts", chunk.failover_note);
        },
        controller.signal,
      );
      if (!received) patch((m) => (m.error ? m : { ...m, error: "The model sent no text. The GPU may have failed to start; try again." }));
    } catch (e) {
      if (!controller.signal.aborted) patch((m) => ({ ...m, error: errorText(e) }));
      else patch((m) => ({ ...m, note: m.note ?? "Stopped early" }));
    } finally {
      if (abort.current === controller) {
        abort.current = null;
        setStreaming(false);
      }
      void reloadList();
      void reloadFleet();
    }
  };

  const stop = () => abort.current?.abort();

  const attach = async (files: File[]) => {
    const read = await readImages(files, (m) => toast("error", "Image not attached", m));
    setImages((list) => [...list, ...read.map((r) => r.url)].slice(0, 4));
  };

  const conversations = [
    ...remote.map((c) => ({
      id: c.id,
      title: cache[c.id]?.title ?? c.title ?? "Untitled conversation",
      updated: cache[c.id]?.updated ?? c.updated_at ?? c.created_at,
    })),
    ...Object.entries(cache).filter(([id]) => id.startsWith("local-")).map(([id, c]) => ({ id, title: c.title, updated: c.updated })),
  ].sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));

  return (
    <div className="flex h-full min-h-[36rem] gap-4">
      <aside
        aria-label="Conversations"
        className={cx("panel w-60 shrink-0 flex-col overflow-hidden", history ? "flex max-lg:fixed max-lg:inset-y-16 max-lg:left-2 max-lg:z-30 max-lg:shadow-2xl" : "hidden lg:flex")}
      >
        <div className="flex gap-1 p-2">
          <Button className="flex-1" icon={<MessageSquarePlus className="h-4 w-4" />} onClick={newChat}>New chat</Button>
          <Button className="lg:hidden" variant="ghost" aria-label="Close conversations" icon={<X className="h-4 w-4" />} onClick={() => setHistory(false)} />
        </div>
        {listError && <Notice tone="rose" className="mx-2 mb-2">History can't load. {listError}</Notice>}
        <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-2">
          {!conversations.length && <li className="hint px-2 py-1">Your conversations are listed here.</li>}
          {conversations.map((c) => (
            <li key={c.id} className={cx("group flex items-center rounded-lg", c.id === activeKey ? "bg-raised ring-1 ring-line-strong" : "hover:bg-white/5")}>
              <button type="button" onClick={() => openChat(c.id)} className="min-w-0 flex-1 px-2 py-1.5 text-left">
                <span className="block truncate text-xs">{c.title}</span>
                <span className="block text-[11px] text-faint">{timeAgo(c.updated)}</span>
              </button>
              <button type="button" aria-label={`Delete ${c.title}`} onClick={() => void deleteChat(c.id)} className="mr-1 rounded p-1 text-faint opacity-0 hover:text-rose-300 focus:opacity-100 group-hover:opacity-100">
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Button className="lg:hidden" size="sm" icon={<PanelLeft className="h-4 w-4" />} onClick={() => setHistory(!history)}>History</Button>
          <h1 className="mr-auto text-2xl font-semibold">Chat & Code</h1>
          <Button size="sm" aria-expanded={settings} icon={<Settings2 className="h-4 w-4" />} onClick={() => setSettings(!settings)}>Chat settings</Button>
          <Button size="sm" icon={<Plug className="h-4 w-4" />} onClick={() => setConnect(true)}>Connect external apps (/v1)</Button>
        </div>

        <ChoiceCards<ChatModel>
          label="Chat model"
          compact
          value={model}
          onChange={setModel}
          columns="grid-cols-1 sm:grid-cols-3"
          options={MODELS.map((m) => ({
            id: m.id, title: m.title, detail: m.detail,
            badge: (
              <>
                <Pill>{catalog.chatModels[m.id]?.gpu ?? m.gpu}</Pill>
                {(catalog.chatModels[m.id]?.vision ?? m.vision) && <Pill tone="cyan">Reads images</Pill>}
              </>
            ),
          }))}
        />

        {settings && (
          <div className="panel mt-3 grid gap-4 p-4 md:grid-cols-2">
            <Field label="System prompt" tip="Standing instructions the model reads before your first message.">
              {(id) => (
                <>
                  <select id={id} className="field" value={promptId} onChange={(e) => { if (e.target.value === "custom") setCustom(systemPrompt); setPromptId(e.target.value); }}>
                    {PROMPTS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                  {promptId === "custom" ? (
                    <textarea aria-label="Custom system prompt" rows={3} className="field mt-2" value={custom} onChange={(e) => setCustom(e.target.value)} />
                  ) : (
                    <p className="hint mt-2">{systemPrompt || "No system prompt is sent."}</p>
                  )}
                </>
              )}
            </Field>
            <div className="space-y-3">
              <Slider label="Temperature" value={temperature} min={0} max={2} step={0.05} format={(v) => v.toFixed(2)} onChange={setTemperature} tip="Lower is predictable and precise. Higher is more varied and inventive." />
              <Slider label="Longest reply (tokens)" value={maxTokens} min={256} max={32768} step={256} onChange={setMaxTokens} tip="An upper limit. Longer replies keep the GPU busy longer." />
              <RoutingSelect value={pin} onChange={setPin} />
            </div>
          </div>
        )}

        <div
          ref={scroller}
          onScroll={(e) => { const el = e.currentTarget; pinnedToEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; }}
          className="mt-3 min-h-40 flex-1 overflow-y-auto"
        >
          {!messages.length ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
              {missing ? (
                <Notice tone="amber" className="max-w-md">This conversation's messages weren't returned by the backend and aren't saved in this browser. Sending a message continues it.</Notice>
              ) : (
                <>
                  <p className="text-base font-semibold">What are you working on?</p>
                  <div className="flex max-w-xl flex-wrap justify-center gap-2">
                    {STARTERS[model].map((s) => (
                      <button key={s} type="button" onClick={() => setDraft(s)} className="rounded-full border border-line px-3 py-1.5 text-xs text-mute hover:border-line-strong hover:text-ink">{s}</button>
                    ))}
                  </div>
                  <p className="hint">The first reply can take a few minutes while a cold GPU boots.</p>
                </>
              )}
            </div>
          ) : (
            <ol className="mx-auto max-w-3xl space-y-4 pb-2">
              {messages.map((m, i) => {
                const live = streaming && i === messages.length - 1;
                return m.role === "user" ? (
                  <li key={i} className="ml-auto w-fit max-w-[85%] rounded-2xl bg-raised px-4 py-2.5">
                    {m.images && (
                      <div className="mb-2 flex flex-wrap gap-2">
                        {m.images.map((src, j) => <img key={j} src={src} alt={`Attachment ${j + 1}`} className="max-h-40 rounded-lg" />)}
                      </div>
                    )}
                    <p className="whitespace-pre-wrap break-words text-[13.5px]">{m.text}</p>
                  </li>
                ) : (
                  <li key={i} className="min-w-0">
                    {m.text ? <Markdown source={m.text} /> : live ? <p className="hint animate-pulse">Waiting for the model. A cold GPU takes a few minutes.</p> : null}
                    {m.error && <Notice tone="rose" className="mt-2">{m.error}</Notice>}
                    <div className="mt-1.5 flex flex-wrap items-center gap-2">
                      {m.account ? <Pill tone="cyan">Answered by {m.account}</Pill> : !live && !m.error && <Pill>Account not reported</Pill>}
                      {m.note && <Pill tone="amber" className="!whitespace-normal">{m.note}</Pill>}
                      {!live && m.text && <CopyButton text={m.text} label="Copy reply" />}
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </div>

        <form
          onSubmit={(e) => { e.preventDefault(); void send(); }}
          className="panel mx-auto mt-2 w-full max-w-3xl p-2 focus-within:border-cyan-400/50"
        >
          {images.length > 0 && (
            <ul className="mb-2 flex gap-2 px-1 pt-1">
              {images.map((src, i) => (
                <li key={i} className="relative">
                  <img src={src} alt={`Attachment ${i + 1}`} className="h-14 w-14 rounded-lg object-cover" />
                  <button type="button" aria-label={`Remove attachment ${i + 1}`} onClick={() => setImages((l) => l.filter((_, j) => j !== i))} className="absolute -right-1.5 -top-1.5 rounded-full border border-line-strong bg-raised p-0.5">
                    <X className="h-3 w-3" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex items-end gap-1.5">
            <Button variant="ghost" aria-label="Attach an image" title={vision ? "Attach an image" : "This model can't read images"} disabled={!vision} icon={<ImagePlus className="h-4 w-4" />} onClick={() => fileInput.current?.click()} />
            <input ref={fileInput} type="file" multiple accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => { void attach(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
            <textarea
              aria-label="Message"
              rows={Math.min(8, Math.max(1, draft.split("\n").length))}
              className="min-h-9 flex-1 resize-none bg-transparent px-1 py-2 text-[13.5px] placeholder:text-faint focus:outline-none"
              placeholder="Message the model"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onPaste={(e) => { if (vision && e.clipboardData.files.length) { e.preventDefault(); void attach(Array.from(e.clipboardData.files)); } }}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }}
            />
            {streaming ? (
              <Button aria-label="Stop reply" icon={<Square className="h-4 w-4 fill-current" />} onClick={stop} />
            ) : (
              <Button type="submit" variant="primary" aria-label="Send message" disabled={!draft.trim() && !images.length} icon={<ArrowUp className="h-4 w-4" />} />
            )}
          </div>
        </form>
      </div>
      <ConnectModal open={connect} onClose={() => setConnect(false)} model={model} />
    </div>
  );
}
