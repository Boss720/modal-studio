import { useState } from "react";
import type { ChatModel } from "../types";
import { CopyButton, Modal, Notice, Segmented } from "./ui";

type Client = "openwebui" | "sillytavern" | "cursor" | "curl";

export function ConnectModal({ open, onClose, model }: { open: boolean; onClose: () => void; model: ChatModel }) {
  const [client, setClient] = useState<Client>("openwebui");
  // The Vite dev server only proxies the browser; external apps need the backend itself.
  const base = `${import.meta.env.DEV ? "http://127.0.0.1:8787" : window.location.origin}/v1`;
  const key = "modal-studio";

  const config: Record<Client, { note: string; text: string }> = {
    openwebui: {
      note: "In Open WebUI, open Admin settings, then Connections, and add an OpenAI API connection. If Open WebUI runs in Docker, replace 127.0.0.1 with host.docker.internal.",
      text: `API Base URL: ${base}\nAPI Key:      ${key}`,
    },
    sillytavern: {
      note: "In SillyTavern, open API Connections, choose Chat Completion, then Custom (OpenAI-compatible).",
      text: `Custom Endpoint (Base URL): ${base}\nCustom API Key:             ${key}\nModel ID:                   ${model}`,
    },
    cursor: {
      note: "In Cursor, open Settings, then Models, override the OpenAI base URL and add the model name.",
      text: `Override OpenAI Base URL: https://YOUR-TUNNEL-HOST/v1\nOpenAI API Key:           ${key}\nModel name:               ${model}`,
    },
    curl: {
      note: "Run this in a terminal on this computer.",
      text: `curl ${base}/chat/completions \\\n  -H "Content-Type: application/json" \\\n  -H "Authorization: Bearer ${key}" \\\n  -d '{"model": "${model}", "stream": true, "messages": [{"role": "user", "content": "Hello"}]}'`,
    },
  };

  return (
    <Modal open={open} onClose={onClose} title="Connect external apps">
      <p className="hint mb-3">
        Studio serves an OpenAI-compatible API at <code className="font-mono text-ink">{base}</code>. Requests are routed across your accounts the same way chat is.
      </p>
      <Segmented<Client>
        label="App" value={client} onChange={setClient}
        options={[{ id: "openwebui", label: "Open WebUI" }, { id: "sillytavern", label: "SillyTavern" }, { id: "cursor", label: "Cursor" }, { id: "curl", label: "curl" }]}
      />
      <p className="hint mt-3">{config[client].note}</p>
      {client === "cursor" && (
        <Notice tone="amber" className="mt-2">
          Cursor sends requests from its own servers, so a 127.0.0.1 address won't connect. You need an HTTPS tunnel to this computer. The local API doesn't check the key, so protect the tunnel with its own authentication or anyone with the address can spend your credit.
        </Notice>
      )}
      <div className="mt-3 overflow-hidden rounded-lg border border-line bg-canvas">
        <div className="flex justify-end border-b border-line p-1"><CopyButton text={config[client].text} /></div>
        <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed">{config[client].text}</pre>
      </div>
      <dl className="mt-4 grid grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-1 text-xs">
        {([["Creative", "uncensored-creative"], ["Coding", "uncensored-coding"], ["Hard reasoning", "uncensored-hard"]] as const).map(([name, id]) => (
          <div key={id} className="contents">
            <dt className="text-mute">{name}</dt><dd className="font-mono">{id}</dd><dd><CopyButton text={id} label="Copy id" /></dd>
          </div>
        ))}
      </dl>
    </Modal>
  );
}
