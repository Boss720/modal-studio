import { useEffect, useRef, useState } from "react";
import { AudioLines, ChevronDown, Dices, Film } from "lucide-react";
import { api } from "../api";
import { lorasForEngine } from "../catalog";
import { ItemActions } from "../components/ItemActions";
import { JobStepper } from "../components/JobStepper";
import { fromGallery, SourcePicker, sourceFields, type SourceImage } from "../components/Media";
import { PromptCoach } from "../components/PromptCoach";
import { RoutingSelect } from "../components/RoutingSelect";
import { Button, ChoiceCards, EmptyState, Field, Notice, Pill, Segmented, Slider, Toggle, ViewHeader } from "../components/ui";
import { cx, parseSeed, randomSeed, usd } from "../lib/format";
import { errorText, isActive, useStudio } from "../state/store";
import type { LoraSelection, PromptCoachRecommendation, VideoEngine, VideoMode } from "../types";

const WAN = {
  sizes: {
    landscape: { w: 832, h: 480, label: "Landscape" },
    portrait: { w: 480, h: 832, label: "Portrait" },
    square: { w: 640, h: 640, label: "Square" },
  },
  frames: [49, 81, 113],
  fps: 16,
};

const LTX = {
  sizes: {
    "16:9": { standard: [768, 448], hd: [1216, 704] },
    "9:16": { standard: [448, 768], hd: [704, 1216] },
    "1:1": { standard: [640, 640], hd: [960, 960] },
  },
  frames: [73, 121, 161],
  fps: 24,
};

type Orientation = keyof typeof WAN.sizes;
type Ratio = keyof typeof LTX.sizes;
type Resolution = "standard" | "hd";

export function VideoStudio() {
  const { catalog, handoff, jobs, gallery, trackJob, toast } = useStudio();
  const [engine, setEngine] = useState<VideoEngine>("wan22_i2v");
  const [ltxMode, setLtxMode] = useState<VideoMode>("t2v");
  const [source, setSource] = useState<SourceImage | null>(null);
  const [prompt, setPrompt] = useState("");
  const [audio, setAudio] = useState("");
  const [negative, setNegative] = useState("");
  const [orientation, setOrientation] = useState<Orientation>("landscape");
  const [ratio, setRatio] = useState<Ratio>("16:9");
  const [resolution, setResolution] = useState<Resolution>("standard");
  const [customSize, setCustomSize] = useState<[number, number] | null>(null);
  const [lightning, setLightning] = useState(true);
  const [wan, setWan] = useState({ steps: 4, cfg: 1, frames: 81, fps: WAN.fps });
  const [fast, setFast] = useState(true);
  const [ltx, setLtx] = useState({ steps: 8, cfg: 1, frames: 121, fps: LTX.fps });
  const [loras, setLoras] = useState<LoraSelection[]>([]);
  const [seed, setSeed] = useState("");
  const [pin, setPin] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);

  const isWan = engine === "wan22_i2v";
  const mode: VideoMode = isWan ? "i2v" : ltxMode;
  const cur = isWan ? wan : ltx;
  const patch = (p: Partial<typeof wan>) => (isWan ? setWan((s) => ({ ...s, ...p })) : setLtx((s) => ({ ...s, ...p })));
  const frameChoices = isWan ? WAN.frames : LTX.frames;
  const available = lorasForEngine(catalog.loras, "wan22_i2v");
  const [width, height] = customSize ?? (isWan
    ? [WAN.sizes[orientation].w, WAN.sizes[orientation].h]
    : LTX.sizes[ratio][resolution]);

  const toggleLightning = (on: boolean) => {
    setLightning(on);
    setWan((s) => ({ ...s, steps: on ? 4 : 30, cfg: on ? 1 : 3.5 }));
  };
  const toggleFast = (on: boolean) => {
    setFast(on);
    setLtx((s) => ({ ...s, steps: on ? 8 : 30, cfg: on ? 1 : 3 }));
  };

  const applyCoach = ({ engine: suggested, prompt: rewritten, negative_prompt, settings, loras: selections }: PromptCoachRecommendation) => {
    if (suggested !== "wan22_i2v" && suggested !== "ltx23") return;
    setEngine(suggested);
    setPrompt(rewritten);
    setNegative(negative_prompt);
    setLoras(selections);
    setError(null);
    const isWanSuggestion = suggested === "wan22_i2v";
    const updateSettings = isWanSuggestion ? setWan : setLtx;
    updateSettings((prior) => ({
      steps: settings.steps ?? prior.steps,
      cfg: settings.guidance_scale ?? prior.cfg,
      frames: settings.num_frames ?? prior.frames,
      fps: settings.fps ?? prior.fps,
    }));
    if (isWanSuggestion) {
      if (settings.lightning !== undefined) setLightning(settings.lightning);
    } else {
      setAudio(settings.audio_prompt ?? "");
      if (settings.mode) setLtxMode(settings.mode);
      if (settings.steps !== undefined) setFast(settings.steps <= 8);
    }
    setCustomSize(null);
    if (settings.width && settings.height) {
      const { width: w, height: h } = settings;
      if (isWanSuggestion) {
        const matched = (Object.keys(WAN.sizes) as Orientation[]).find((key) => WAN.sizes[key].w === w && WAN.sizes[key].h === h);
        if (matched) {
          setOrientation(matched);
          return;
        }
      } else {
        for (const key of Object.keys(LTX.sizes) as Ratio[]) {
          const matched = (Object.keys(LTX.sizes[key]) as Resolution[]).find((option) => {
            const [presetWidth, presetHeight] = LTX.sizes[key][option];
            return presetWidth === w && presetHeight === h;
          });
          if (matched) {
            setRatio(key);
            setResolution(matched);
            return;
          }
        }
      }
      setCustomSize([w, h]);
    }
  };

  // Match the Wan frame to the source picture so it isn't cropped sideways.
  useEffect(() => {
    setCustomSize(null);
    if (!source) return;
    const img = new Image();
    let stale = false;
    img.onload = () => {
      if (stale) return;
      const r = img.naturalWidth / img.naturalHeight;
      setOrientation(r > 1.15 ? "landscape" : r < 0.87 ? "portrait" : "square");
      setRatio(r > 1.15 ? "16:9" : r < 0.87 ? "9:16" : "1:1");
    };
    img.src = source.url;
    return () => { stale = true; };
  }, [source]);

  const seen = useRef(0);
  useEffect(() => {
    if (!handoff || handoff.to !== "video" || handoff.nonce === seen.current) return;
    seen.current = handoff.nonce;
    const { item } = handoff;
    setEngine(handoff.engine);
    setCustomSize(null);
    setError(null);
    if (handoff.remix) {
      setPrompt(item.prompt);
      setNegative(item.negative_prompt);
      setSeed(typeof item.params.seed === "number" ? String(item.params.seed) : "");
      if (typeof item.params.audio_prompt === "string") setAudio(item.params.audio_prompt);
      const parent = gallery.find((g) => g.id === item.parent_id);
      setSource(parent ? fromGallery(parent) : null);
      if (handoff.engine === "ltx23") setLtxMode(parent ? "i2v" : "t2v");
      if (!parent && handoff.engine === "wan22_i2v") toast("info", "Add the source image", "The original still wasn't recorded for this video.");
    } else {
      setSource(fromGallery(item));
      setPrompt((p) => p || item.prompt);
      if (handoff.engine === "ltx23") setLtxMode("i2v");
    }
    // Only a new handoff should apply; gallery refreshes must not overwrite the form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handoff]);

  const submit = async () => {
    setError(null);
    if (mode === "i2v" && !source) return setError("Add the source image to animate.");
    if (!prompt.trim()) return setError("Describe what should happen in the video.");
    if (seed.trim() && parseSeed(seed) === null) return setError("Seed must be a whole number, or leave it empty for random.");
    setBusy(true);
    try {
      const job = await api.generateVideo({
        engine,
        mode,
        prompt: prompt.trim(),
        audio_prompt: isWan ? "" : audio.trim(),
        negative_prompt: negative,
        ...sourceFields(mode === "i2v" ? source : null),
        width,
        height,
        num_frames: cur.frames,
        fps: cur.fps,
        steps: cur.steps,
        guidance_scale: cur.cfg,
        seed: parseSeed(seed),
        lightning: isWan ? lightning : fast,
        loras: isWan ? loras : [],
        pin_account: pin || null,
      });
      setPicked(null);
      trackJob(job);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const videoJobs = jobs.filter((j) => j.kind === "video");
  const running = videoJobs.filter(isActive);
  const latest = videoJobs[0];
  const videos = gallery.filter((g) => g.kind === "video");
  const shown = videos.find((v) => v.id === picked) ?? videos[0] ?? null;

  return (
    <div>
      <ViewHeader title="Video Studio" description="Animate a still with motion LoRAs in Wan 2.2, or make a clip with sound from text or an image in LTX-2.3." />

      <ChoiceCards<VideoEngine>
        label="Video engine"
        value={engine}
        onChange={(v) => { setEngine(v); setCustomSize(null); setError(null); }}
        columns="sm:grid-cols-2"
        options={catalog.videoEngines.map((e) => ({
          id: e.id, title: e.name, detail: `Best for: ${e.bestFor}`,
          badge: (
            <>
              <Pill tone={e.gpu.includes("H200") ? "cyan" : "neutral"}>{e.gpu}</Pill>
              <Pill>{e.id === "wan22_i2v" ? "Image to video, silent" : "Text or image, stereo audio"}</Pill>
            </>
          ),
        }))}
      />

      <div className="mt-5 grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(20rem,28rem)_minmax(0,1fr)]">
        <form className="panel space-y-4 p-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          {!isWan && (
            <Segmented<VideoMode> label="Starting point" value={ltxMode} onChange={setLtxMode} options={[{ id: "t2v", label: "Start from text" }, { id: "i2v", label: "Start from an image" }]} />
          )}
          {mode === "i2v" && <SourcePicker label="Source image" value={source} onChange={setSource} />}
          <Field label={mode === "i2v" ? "Motion prompt" : "Scene prompt"}>
            {(id) => (
              <textarea
                id={id} rows={3} className="field resize-y" value={prompt}
                placeholder={mode === "i2v" ? "The camera slowly pushes in as wind moves their hair" : "A paper boat drifts down a rain gutter, close tracking shot"}
                onChange={(e) => setPrompt(e.target.value)}
              />
            )}
          </Field>

          {!isWan && (
            <div className="rounded-xl border border-cyan-400/25 bg-cyan-400/[0.05] p-3">
              <p className="mb-1.5 flex items-center gap-1.5">
                <AudioLines className="h-4 w-4 text-cyan-300" aria-hidden />
                <label htmlFor="audio-prompt" className="label">Audio, sound and dialogue</label>
              </p>
              <textarea id="audio-prompt" rows={2} className="field" value={audio} onChange={(e) => setAudio(e.target.value)} placeholder={'Rain on tin, distant thunder. A woman says "We should head back."'} />
              <p className="hint mt-1.5">Name ambient sound, music and effects. Put spoken lines in quotes and say who speaks.</p>
            </div>
          )}

          <PromptCoach
            request={{
              kind: "video", engine, prompt, mode,
              has_reference: mode === "i2v" && !!source,
              reference_count: Number(mode === "i2v" && !!source),
              audio_prompt: isWan ? undefined : audio,
            }}
            engines={catalog.videoEngines}
            loras={catalog.loras}
            onApply={applyCoach}
          />

          {isWan ? (
            <>
              <div>
                <p className="label mb-1.5">Frame shape</p>
                <Segmented label="Frame shape" value={customSize ? "custom" : orientation} onChange={(v) => { if (v !== "custom") { setOrientation(v); setCustomSize(null); } }} options={[
                  ...(Object.keys(WAN.sizes) as Orientation[]).map((k) => ({ id: k, label: WAN.sizes[k].label })),
                  ...(customSize ? [{ id: "custom", label: "Custom" } as const] : []),
                ]} />
              </div>
              <Toggle checked={lightning} onChange={toggleLightning} label="Lightning, 4 steps" hint="Much faster and cheaper. Turn off for 30-step quality." />
              <div>
                <p className="label">Motion LoRAs</p>
                <p className="hint mb-2">Each applies its paired high and low noise weights together.</p>
                {available.length === 0 && <p className="hint">The backend catalog lists no Wan 2.2 LoRAs.</p>}
                <ul className="space-y-1.5">
                  {available.map((l) => {
                    const sel = loras.find((x) => x.id === l.id);
                    return (
                      <li key={l.id} className={cx("rounded-lg border p-2.5", sel ? "border-cyan-400/40 bg-cyan-400/[0.06]" : "border-line")}>
                        <label className="flex cursor-pointer items-start gap-2">
                          <input
                            type="checkbox" className="mt-0.5 accent-cyan-400" checked={!!sel}
                            onChange={(e) => setLoras((list) => (e.target.checked ? [...list, { id: l.id, weight: l.defaultWeight }] : list.filter((x) => x.id !== l.id)))}
                          />
                          <span>
                            <span className="block text-xs font-medium">{l.name}</span>
                            <span className="hint block">{l.description}{l.triggers.length ? ` Trigger words: ${l.triggers.join(", ")}` : ""}</span>
                          </span>
                        </label>
                        {sel && (
                          <div className="mt-2">
                            <Slider label={`${l.name} strength`} value={sel.weight} min={0} max={2} step={0.05} format={(v) => v.toFixed(2)} onChange={(w) => setLoras((list) => list.map((x) => (x.id === l.id ? { ...x, weight: w } : x)))} />
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            </>
          ) : (
            <>
              <div className="flex flex-wrap gap-4">
                <div>
                  <p className="label mb-1.5">Aspect ratio</p>
                  <Segmented label="Aspect ratio" value={customSize ? "custom" : ratio} onChange={(v) => { if (v !== "custom") { setRatio(v); setCustomSize(null); } }} options={[
                    ...(Object.keys(LTX.sizes) as Ratio[]).map((k) => ({ id: k, label: k })),
                    ...(customSize ? [{ id: "custom", label: "Custom" } as const] : []),
                  ]} />
                </div>
                <div>
                  <p className="label mb-1.5">Resolution</p>
                  <Segmented<Resolution> label="Resolution" value={resolution} onChange={(v) => { setResolution(v); setCustomSize(null); }} options={[{ id: "standard", label: "Standard" }, { id: "hd", label: "HD" }]} />
                </div>
              </div>
              <div>
                <p className="label mb-1.5">Speed</p>
                <Segmented label="Speed" value={fast ? "fast" : "quality"} onChange={(v) => toggleFast(v === "fast")} options={[{ id: "fast", label: "Fast, 8 steps" }, { id: "quality", label: "Quality, 30 steps" }]} />
              </div>
            </>
          )}

          <div>
            <p className="label mb-1.5">Length</p>
            <Segmented label="Clip length" value={String(cur.frames)} onChange={(v) => patch({ frames: Number(v) })} options={
              (frameChoices.includes(cur.frames) ? frameChoices : [...frameChoices, cur.frames].sort((a, b) => a - b))
                .map((f) => ({ id: String(f), label: `${(f / cur.fps).toFixed(1)} s` }))
            } />
            <p className="hint mt-1">{width} × {height}, {cur.frames} frames at {cur.fps} fps</p>
          </div>

          <RoutingSelect value={pin} onChange={setPin} />

          <div className="border-t border-line pt-3">
            <button type="button" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)} className="flex w-full items-center justify-between text-[13px] font-medium">
              Advanced settings
              <ChevronDown className={cx("h-4 w-4 text-faint transition-transform", advanced && "rotate-180")} aria-hidden />
            </button>
            {advanced && (
              <div className="mt-3 space-y-4">
                <Slider label="Steps" value={cur.steps} min={4} max={50} onChange={(steps) => patch({ steps })} tip="Refinement passes per frame. The speed switch above sets a good value." />
                <Slider label="Guidance (CFG)" value={cur.cfg} min={1} max={12} step={0.1} format={(v) => v.toFixed(1)} onChange={(cfg) => patch({ cfg })} tip="How strictly motion follows the prompt. Keep near 1 in fast modes." />
                <Slider label="Frames per second" value={cur.fps} min={8} max={30} onChange={(fps) => patch({ fps })} tip="Playback speed of the generated frames. More fps with the same frames makes a shorter clip." />
                <Field label="Negative prompt" tip="Things to keep out of the video.">
                  {(id) => <textarea id={id} rows={2} className="field" value={negative} onChange={(e) => setNegative(e.target.value)} />}
                </Field>
                <Field label="Seed">
                  {(id) => (
                    <div className="flex gap-1">
                      <input id={id} inputMode="numeric" className="field" placeholder="Random" value={seed} onChange={(e) => setSeed(e.target.value)} />
                      <Button size="sm" aria-label="Pick a random seed" icon={<Dices className="h-4 w-4" />} onClick={() => setSeed(String(randomSeed()))} />
                    </div>
                  )}
                </Field>
              </div>
            )}
          </div>

          {error && <Notice tone="rose">{error}</Notice>}
          <Button type="submit" variant="primary" size="lg" className="w-full" busy={busy} icon={<Film className="h-4 w-4" />}>Generate video</Button>
        </form>

        <div className="space-y-4">
          {running.map((j) => <JobStepper key={j.id} job={j} />)}
          {latest && !isActive(latest) && <JobStepper job={latest} />}
          {shown ? (
            <div className="panel space-y-3 p-4">
              <video key={shown.id} src={shown.url} controls loop playsInline className="mx-auto max-h-[70vh] w-full rounded-lg bg-black" />
              <p className="text-xs">{shown.prompt}</p>
              <p className="hint">{shown.engine} on {shown.account}{shown.gpu ? ` (${shown.gpu})` : ""}{shown.est_cost_usd > 0 ? `, ${usd(shown.est_cost_usd, 3)}` : ""}</p>
              <ItemActions item={shown} />
            </div>
          ) : (
            !running.length && <EmptyState icon={<Film className="h-7 w-7" />} title="Your videos appear here" body="Video takes minutes, especially on a cold GPU. You can switch tabs while it runs." />
          )}
          {videos.length > 1 && (
            <ul className="flex gap-2 overflow-x-auto pb-1" aria-label="Recent videos">
              {videos.slice(0, 12).map((v) => (
                <li key={v.id}>
                  <button type="button" aria-pressed={shown?.id === v.id} aria-label={`Play: ${v.prompt}`} onClick={() => setPicked(v.id)} className={cx("block h-20 w-28 overflow-hidden rounded-lg border bg-black", shown?.id === v.id ? "border-cyan-400" : "border-line")}>
                    <video src={v.url} preload="metadata" muted className="h-full w-full object-cover" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
