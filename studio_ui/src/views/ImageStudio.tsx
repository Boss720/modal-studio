import { useEffect, useRef, useState } from "react";
import { ChevronDown, Dices, ImageIcon, Plus, Sparkles, X } from "lucide-react";
import { api } from "../api";
import { lorasForEngine, type LoraInfo, type Preset } from "../catalog";
import { ItemActions } from "../components/ItemActions";
import { JobStepper } from "../components/JobStepper";
import { MultiRefPicker, type SourceImage } from "../components/Media";
import { PromptCoach } from "../components/PromptCoach";
import { RoutingSelect } from "../components/RoutingSelect";
import { Button, ChoiceCards, EmptyState, Field, Notice, Pill, Segmented, Slider, ViewHeader } from "../components/ui";
import { cx, parseSeed, randomSeed, stripDataUrl, urlToDataUrl, usd } from "../lib/format";
import { appendTriggers, applyTemplate, removeTriggers } from "../lib/prompt";
import { errorText, isActive, useStudio } from "../state/store";
import type { GalleryItem, ImageEngine, LoraSelection, PromptCoachRecommendation } from "../types";

const ASPECTS = [
  { id: "1:1", w: 1024, h: 1024 },
  { id: "3:4", w: 896, h: 1152 },
  { id: "4:3", w: 1152, h: 896 },
  { id: "16:9", w: 1344, h: 768 },
  { id: "9:16", w: 768, h: 1344 },
];

interface ActiveLora extends LoraSelection {
  added: string[]; // trigger words this selection wrote into the prompt
}

const clamp = (v: unknown, min: number, max: number, fallback: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;

function LoraDrawer({
  available, active, engineName, noneNeeded, onToggle, onWeight,
}: {
  available: LoraInfo[]; active: ActiveLora[]; engineName: string; noneNeeded: boolean;
  onToggle: (l: LoraInfo) => void; onWeight: (id: string, w: number) => void;
}) {
  const [open, setOpen] = useState(false);
  if (noneNeeded) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-emerald-400/25 bg-emerald-400/[0.06] px-3 py-2.5">
        <Pill tone="emerald">No LoRAs needed</Pill>
        <span className="hint">{engineName} works from the prompt alone.</span>
      </div>
    );
  }
  return (
    <div className="rounded-xl border border-line">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left">
        <span>
          <span className="label">LoRAs</span>
          <span className="hint ml-2">{active.length ? `${active.length} active` : `${available.length} fit ${engineName}`}</span>
        </span>
        <ChevronDown className={cx("h-4 w-4 text-faint transition-transform", open && "rotate-180")} aria-hidden />
      </button>
      {(open || active.length > 0) && (
        <div className="space-y-2 border-t border-line p-3">
          {active.map((sel) => {
            const info = available.find((l) => l.id === sel.id);
            if (!info) return null;
            return (
              <div key={sel.id} className="rounded-lg border border-cyan-400/40 bg-cyan-400/[0.06] p-2.5">
                <div className="mb-2 flex items-start justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold">{info.name}</p>
                    {info.triggers.length > 0 && <p className="hint">Trigger words in prompt: {info.triggers.join(", ")}</p>}
                  </div>
                  <button type="button" aria-label={`Remove ${info.name}`} onClick={() => onToggle(info)} className="text-faint hover:text-ink">
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <Slider label="Strength" value={sel.weight} min={0} max={2} step={0.05} format={(v) => v.toFixed(2)} onChange={(w) => onWeight(sel.id, w)} />
              </div>
            );
          })}
          {open && (
            available.length === 0 ? (
              <p className="hint">The backend catalog lists no LoRAs for this engine.</p>
            ) : (
              <ul className="max-h-60 space-y-1 overflow-y-auto">
                {available.filter((l) => !active.some((a) => a.id === l.id)).map((l) => (
                  <li key={l.id}>
                    <button type="button" onClick={() => onToggle(l)} className="flex w-full items-start gap-2 rounded-lg border border-line px-2.5 py-2 text-left hover:border-line-strong">
                      <Plus className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cyan-300" aria-hidden />
                      <span>
                        <span className="block text-xs font-medium">{l.name}</span>
                        <span className="hint block">{l.description}{l.triggers.length ? ` Adds: ${l.triggers.join(", ")}` : ""}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )
          )}
        </div>
      )}
    </div>
  );
}

function ResultCard({ item }: { item: GalleryItem }) {
  return (
    <li className="panel overflow-hidden">
      <a href={item.url} target="_blank" rel="noreferrer" className="checker block">
        <img src={item.url} alt={item.prompt} loading="lazy" className="mx-auto max-h-[26rem] w-full object-contain" />
      </a>
      <div className="space-y-2 p-3">
        <p className="line-clamp-2 text-xs">{item.prompt}</p>
        <p className="hint">{item.engine} on {item.account}{item.gpu ? ` (${item.gpu})` : ""}{item.est_cost_usd > 0 ? `, ${usd(item.est_cost_usd, 3)}` : ""}</p>
        <ItemActions item={item} />
      </div>
    </li>
  );
}

export function ImageStudio() {
  const { catalog, handoff, jobs, gallery, galleryError, trackJob, toast } = useStudio();
  const [engine, setEngine] = useState<ImageEngine>("flux_pulsar");
  const [prompt, setPrompt] = useState("");
  const [negative, setNegative] = useState("");
  const [size, setSize] = useState({ w: 1024, h: 1024 });
  const [count, setCount] = useState(1);
  const [seed, setSeed] = useState("");
  const [steps, setSteps] = useState(28);
  const [cfg, setCfg] = useState(3.5);
  const [checkpoint, setCheckpoint] = useState("");
  const [loras, setLoras] = useState<ActiveLora[]>([]);
  const [refs, setRefs] = useState<SourceImage[]>([]);
  const [pin, setPin] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [presetId, setPresetId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lastPreset = useRef<{ subject: string; output: string } | null>(null);

  const info = catalog.imageEngines.find((e) => e.id === engine)!;
  const available = lorasForEngine(catalog.loras, engine);
  const klein = engine === "flux3_klein";
  const noLoras = engine === "chroma1_hd" || klein;
  const uploads = klein && refs.some((r) => r.kind === "upload");
  const presets = catalog.presets.filter((x) => x.engine === engine);
  const aspect = ASPECTS.find((a) => a.w === size.w && a.h === size.h)?.id ?? "custom";

  const switchEngine = (next: ImageEngine) => {
    if (next === engine) return;
    // Drop LoRAs the new architecture can't load, along with the words they added.
    const fits = new Set(lorasForEngine(catalog.loras, next).map((l) => l.id));
    const dropped = loras.filter((l) => !fits.has(l.id));
    if (dropped.length) {
      setPrompt(removeTriggers(prompt, dropped.flatMap((l) => l.added)));
      setLoras(loras.filter((l) => fits.has(l.id)));
      toast("info", "Removed LoRAs that don't fit this engine");
    }
    const target = catalog.imageEngines.find((e) => e.id === next);
    setEngine(next);
    setSteps(target?.steps ?? (next === "flux3_klein" ? 4 : 28));
    setCfg(target?.guidance ?? (next === "flux3_klein" ? 1 : 3.5));
    setCheckpoint("");
    setPresetId(null);
    setError(null);
  };

  const toggleLora = (l: LoraInfo) => {
    const current = loras.find((x) => x.id === l.id);
    if (current) {
      const rest = loras.filter((x) => x.id !== l.id);
      // Keep any word another active LoRA still relies on, and hand ownership to it.
      const stillNeeded = new Set(rest.flatMap((x) => catalog.loras.find((c) => c.id === x.id)?.triggers ?? []));
      setPrompt(removeTriggers(prompt, current.added.filter((w) => !stillNeeded.has(w))));
      setLoras(rest.map((x) => {
        const mine = catalog.loras.find((c) => c.id === x.id)?.triggers ?? [];
        return { ...x, added: [...x.added, ...current.added.filter((w) => mine.includes(w) && !x.added.includes(w))] };
      }));
    } else {
      const result = appendTriggers(prompt, l.triggers);
      setPrompt(result.prompt);
      setLoras([...loras, { id: l.id, weight: l.defaultWeight, added: result.added }]);
    }
  };

  const applyPreset = (preset: Preset) => {
    const owned = loras.flatMap((l) => l.added);
    const previous = lastPreset.current;
    const bare = removeTriggers(prompt, owned);
    const subject = previous && bare === previous.output ? previous.subject : bare;
    if (preset.template) {
      const output = applyTemplate(preset.template, subject);
      lastPreset.current = { subject, output };
      setPrompt(appendTriggers(output, owned).prompt);
    }
    if (preset.negative) setNegative(preset.negative);
    if (preset.steps) setSteps(clamp(preset.steps, 4, 60, steps));
    if (preset.guidance) setCfg(clamp(preset.guidance, 1, 15, cfg));
    if (preset.width && preset.height) setSize({ w: preset.width, h: preset.height });
    setPresetId(preset.id);
  };

  const applyCoach = ({ engine: suggested, prompt: rewritten, negative_prompt, settings, loras: selections, added_triggers }: PromptCoachRecommendation) => {
    const target = catalog.imageEngines.find((e) => e.id === suggested);
    if (!target) return;
    setEngine(target.id);
    setPrompt(rewritten);
    setNegative(negative_prompt);
    setLoras(selections.map((selection) => ({
      ...selection,
      added: added_triggers?.[selection.id] ?? [],
    })));
    setSteps(settings.steps ?? target.steps ?? 28);
    setCfg(settings.guidance_scale ?? target.guidance ?? 3.5);
    if (settings.width && settings.height) setSize({ w: settings.width, h: settings.height });
    if (settings.num_images !== undefined) setCount(settings.num_images);
    setCheckpoint(settings.checkpoint ?? "");
    setPresetId(null);
    lastPreset.current = null;
    setError(null);
  };

  const seen = useRef(0);
  useEffect(() => {
    if (!handoff || handoff.to !== "image" || handoff.nonce === seen.current) return;
    seen.current = handoff.nonce;
    const { item } = handoff;
    const params = item.params;
    const nextEngine = catalog.imageEngines.find((e) => e.id === item.engine);
    if (nextEngine) setEngine(nextEngine.id);
    setPrompt(item.prompt);
    setNegative(item.negative_prompt);
    setSize({
      w: clamp(params.width ?? item.width, 512, 2048, 1024),
      h: clamp(params.height ?? item.height, 512, 2048, 1024),
    });
    setSteps(clamp(params.steps, 4, 60, nextEngine?.steps ?? 28));
    setCfg(clamp(params.guidance_scale, 1, 15, nextEngine?.guidance ?? 3.5));
    const known = Array.isArray(params.loras) ? (params.loras as LoraSelection[]) : [];
    setLoras(known.map((l) => ({ id: l.id, weight: clamp(l.weight, 0, 2, 0.8), added: [] })));
    if (typeof params.seed === "number") setSeed(String(params.seed));
    else {
      setSeed("");
      toast("info", "Recipe loaded without a seed", "This image didn't record one, so the next run uses a random seed.");
    }
    setPresetId(null);
  }, [handoff, catalog.imageEngines, toast]);

  const submit = async () => {
    setError(null);
    if (!prompt.trim()) return setError("Write a prompt first.");
    if (seed.trim() && parseSeed(seed) === null) return setError("Seed must be a whole number, or leave it empty for random.");
    setBusy(true);
    try {
      let job;
      if (uploads) {
        // Only the edit endpoint accepts raw image data, so uploaded references go through it.
        const data = await Promise.all(refs.map(async (r) => stripDataUrl(r.kind === "upload" ? r.url : await urlToDataUrl(r.url))));
        job = await api.editImage({
          engine: "flux3_klein",
          prompt: prompt.trim(),
          negative_prompt: negative,
          steps,
          true_cfg: clamp(cfg, 1, 12, 1),
          seed: parseSeed(seed),
          init_image_b64: data[0],
          extra_reference_b64s: data.slice(1),
          pin_account: pin || null,
        });
      } else {
        job = await api.generateImage({
          engine,
          checkpoint: checkpoint || null,
          prompt: prompt.trim(),
          negative_prompt: negative,
          width: size.w,
          height: size.h,
          steps,
          guidance_scale: cfg,
          seed: parseSeed(seed),
          num_images: count,
          loras: noLoras ? [] : loras.map(({ id, weight }) => ({ id, weight })),
          reference_image_ids: klein ? refs.flatMap((r) => (r.kind === "gallery" ? [r.id] : [])) : [],
          pin_account: pin || null,
        });
      }
      trackJob(job);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const myJobs = jobs.filter((j) => j.kind === "image" || (j.kind === "edit" && j.engine === "flux3_klein"));
  const running = myJobs.filter(isActive);
  const latestFailed = myJobs[0]?.status === "failed" ? myJobs[0] : null;
  const kleinOutputs = new Set(myJobs.flatMap((j) => j.output_ids));
  const results = gallery.filter((g) => g.kind === "image" || kleinOutputs.has(g.id)).slice(0, 12);

  return (
    <div>
      <ViewHeader title="Image Studio" description="Pick an engine, start from a preset, then describe your picture. Results can go straight into editing or video." />

      <ChoiceCards<ImageEngine>
        label="Image engine"
        value={engine}
        onChange={switchEngine}
        columns="grid-cols-2 md:grid-cols-3 xl:grid-cols-5"
        options={catalog.imageEngines.map((e) => ({
          id: e.id, title: e.name, detail: `Best for: ${e.bestFor}`,
          badge: <Pill tone={e.gpu.includes("H200") ? "cyan" : "neutral"}>{e.gpu}</Pill>,
        }))}
      />

      <div className="mt-5 grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(20rem,28rem)_minmax(0,1fr)]">
        <form className="panel space-y-4 p-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          {presets.length > 0 && (
            <div>
              <p className="label mb-1.5">Presets</p>
              <div className="flex flex-wrap gap-1.5">
                {presets.map((pr) => (
                  <button
                    key={pr.id}
                    type="button"
                    aria-pressed={presetId === pr.id}
                    title={pr.description}
                    onClick={() => applyPreset(pr)}
                    className={cx("rounded-full border px-3 py-1.5 text-xs", presetId === pr.id ? "border-cyan-400/70 bg-cyan-400/10" : "border-line hover:border-line-strong")}
                  >
                    {pr.name}
                  </button>
                ))}
              </div>
              <p className="hint mt-1.5">{presets.find((x) => x.id === presetId)?.description ?? "A preset sets steps, guidance, size and prompt wording."}</p>
            </div>
          )}

          <Field label="Prompt">
            {(id) => (
              <textarea
                id={id} rows={4} className="field resize-y" value={prompt}
                placeholder={engine === "pony" ? "1girl, red raincoat, city street at night" : "A lighthouse keeper reading by lamplight during a storm"}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void submit(); } }}
              />
            )}
          </Field>

          <PromptCoach
            request={{ kind: "image", engine, prompt, has_reference: klein && refs.length > 0, reference_count: klein ? refs.length : 0 }}
            engines={catalog.imageEngines}
            loras={catalog.loras}
            onApply={applyCoach}
          />

          <LoraDrawer
            available={available} active={loras} engineName={info.name} noneNeeded={noLoras}
            onToggle={toggleLora}
            onWeight={(id, weight) => setLoras((list) => list.map((l) => (l.id === id ? { ...l, weight } : l)))}
          />

          {klein && (
            <>
              <MultiRefPicker label="Reference images" value={refs} onChange={setRefs} max={10} hint="Up to 10, optional. Safe-for-work only." />
              {uploads && <Notice tone="cyan">Uploaded references run as a FLUX.3 multi-reference edit. Size and count don't apply to that run.</Notice>}
            </>
          )}

          <div>
            <p className="label mb-1.5">Aspect ratio</p>
            <Segmented
              label="Aspect ratio"
              value={aspect}
              onChange={(v) => { const a = ASPECTS.find((x) => x.id === v); if (a) setSize({ w: a.w, h: a.h }); }}
              options={[...ASPECTS.map((a) => ({ id: a.id, label: a.id })), ...(aspect === "custom" ? [{ id: "custom", label: "Custom" }] : [])]}
            />
            <p className="hint mt-1">{size.w} × {size.h} pixels</p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <p className="label mb-1.5">Count</p>
              <Segmented label="Number of images" value={String(count)} onChange={(v) => setCount(Number(v))} options={[1, 2, 3, 4].map((n) => ({ id: String(n), label: n }))} />
            </div>
            <Field label="Seed">
              {(id) => (
                <div className="flex gap-1">
                  <input id={id} inputMode="numeric" className="field" placeholder="Random" value={seed} onChange={(e) => setSeed(e.target.value)} />
                  <Button size="sm" aria-label="Pick a random seed" icon={<Dices className="h-4 w-4" />} onClick={() => setSeed(String(randomSeed()))} />
                </div>
              )}
            </Field>
          </div>

          <RoutingSelect value={pin} onChange={setPin} />

          <div className="border-t border-line pt-3">
            <button type="button" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)} className="flex w-full items-center justify-between text-[13px] font-medium">
              Advanced settings
              <ChevronDown className={cx("h-4 w-4 text-faint transition-transform", advanced && "rotate-180")} aria-hidden />
            </button>
            {advanced && (
              <div className="mt-3 space-y-4">
                <Slider label="Steps" value={steps} min={4} max={60} onChange={setSteps} tip="How many refinement passes. More takes longer and costs more, with little gain past the preset value." />
                <Slider label="Guidance (CFG)" value={cfg} min={1} max={15} step={0.1} format={(v) => v.toFixed(1)} onChange={setCfg} tip="How strictly the image follows your prompt. Too high looks harsh and oversaturated." />
                <Field label="Negative prompt" tip="Things to keep out of the picture. Some distilled models ignore it at low guidance.">
                  {(id) => <textarea id={id} rows={2} className="field" value={negative} onChange={(e) => setNegative(e.target.value)} />}
                </Field>
                {!!info.checkpoints?.length && (
                  <Field label="Checkpoint">
                    {(id) => (
                      <select id={id} className="field" value={checkpoint} onChange={(e) => setCheckpoint(e.target.value)}>
                        <option value="">Engine default</option>
                        {info.checkpoints!.map((c) => <option key={c}>{c}</option>)}
                      </select>
                    )}
                  </Field>
                )}
              </div>
            )}
          </div>

          {error && <Notice tone="rose">{error}</Notice>}
          <Button type="submit" variant="primary" size="lg" className="w-full" busy={busy} icon={<Sparkles className="h-4 w-4" />}>
            {uploads || count === 1 ? "Generate image" : `Generate ${count} images`}
          </Button>
        </form>

        <div className="space-y-4">
          {running.map((j) => <JobStepper key={j.id} job={j} />)}
          {latestFailed && <JobStepper job={latestFailed} />}
          {galleryError && <Notice tone="rose">Results can't load. {galleryError}</Notice>}
          {results.length ? (
            <ul className="grid gap-4 xl:grid-cols-2">{results.map((item) => <ResultCard key={item.id} item={item} />)}</ul>
          ) : (
            !running.length && <EmptyState icon={<ImageIcon className="h-7 w-7" />} title="Your images appear here" body="Choose a preset or write a prompt, then generate. The first run on a cold GPU takes longer while it boots." />
          )}
        </div>
      </div>
    </div>
  );
}
