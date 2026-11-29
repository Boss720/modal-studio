import { useState } from "react";
import { Sparkles } from "lucide-react";
import { api } from "../api";
import type { EngineInfo, LoraInfo } from "../catalog";
import { errorText } from "../state/store";
import type { PromptCoachRecommendation, PromptCoachRequest } from "../types";
import { Button, Notice } from "./ui";

const SETTING_LABELS: Record<keyof PromptCoachRecommendation["settings"], string> = {
  checkpoint: "Checkpoint",
  width: "Width",
  height: "Height",
  num_images: "Image count",
  steps: "Steps",
  guidance_scale: "Guidance",
  true_cfg: "True CFG",
  num_frames: "Frames",
  fps: "Frames per second",
  lightning: "Lightning",
  mode: "Starting point",
  audio_prompt: "Audio prompt",
};

function formatSetting(key: string, value: string | number | boolean | null) {
  if (key === "mode") return value === "i2v" ? "Image" : "Text";
  if (typeof value === "boolean") return value ? "On" : "Off";
  return value ?? "Default";
}

export function PromptCoach({
  request, engines, loras, onApply,
}: {
  request: PromptCoachRequest;
  engines: EngineInfo[];
  loras: LoraInfo[];
  onApply: (recommendation: PromptCoachRecommendation) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ key: string; recommendation: PromptCoachRecommendation } | null>(null);
  const key = JSON.stringify(request);
  const recommendation = preview?.key === key ? preview.recommendation : null;

  const suggest = async () => {
    setBusy(true);
    setError(null);
    setPreview(null);
    try {
      const result = await api.coachPrompt({ ...request, prompt: request.prompt.trim() });
      setPreview({ key, recommendation: result });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Prompt Coach" className="space-y-2">
      <Button size="sm" busy={busy} disabled={!request.prompt.trim()} onClick={suggest} icon={<Sparkles className="h-4 w-4" aria-hidden />}>
        {busy ? "Preparing suggestion…" : "Improve prompt"}
      </Button>
      <p className="hint">Sends your draft and relevant Studio settings to NanoGPT. Attachments stay local.</p>
      {error && <Notice tone="rose">{error}</Notice>}
      {preview && !recommendation && <p className="hint" role="status">Your inputs changed. Request a new suggestion to match them.</p>}
      {recommendation && (
        <div className="space-y-3 rounded-xl border border-cyan-400/25 bg-cyan-400/[0.05] p-3">
          <div>
            <h3 className="label">Suggested prompt</h3>
            <p className="mt-1 whitespace-pre-wrap break-words text-sm">{recommendation.prompt}</p>
          </div>
          <dl className="grid grid-cols-2 gap-2 text-xs">
            <div><dt className="hint">Engine</dt><dd>{engines.find((e) => e.id === recommendation.engine)?.name ?? recommendation.engine}</dd></div>
            <div>
              <dt className="hint">LoRAs</dt>
              <dd>{recommendation.loras.map(({ id, weight }) => `${loras.find((l) => l.id === id)?.name ?? id} (${weight})`).join(", ") || "None"}</dd>
            </div>
            {Object.entries(recommendation.settings).filter(([setting, value]) =>
              value !== undefined && value !== "" && (setting !== "lightning" || recommendation.engine === "wan22_i2v"),
            ).map(([setting, value]) => (
              <div key={setting} className={setting === "audio_prompt" ? "col-span-2" : undefined}>
                <dt className="hint">{SETTING_LABELS[setting as keyof typeof SETTING_LABELS] ?? setting}</dt>
                <dd className="whitespace-pre-wrap break-words">{formatSetting(setting, value)}</dd>
              </div>
            ))}
            {recommendation.negative_prompt && (
              <div className="col-span-2">
                <dt className="hint">Negative prompt</dt>
                <dd className="whitespace-pre-wrap break-words">{recommendation.negative_prompt}</dd>
              </div>
            )}
          </dl>
          <p className="text-xs text-mute">{recommendation.reason}</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="primary" onClick={() => { onApply(recommendation); setPreview(null); }}>Apply suggestion</Button>
            <Button size="sm" variant="ghost" onClick={() => setPreview(null)}>Dismiss</Button>
          </div>
        </div>
      )}
    </section>
  );
}
