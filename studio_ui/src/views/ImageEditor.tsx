import { useEffect, useRef, useState } from "react";
import { ArrowLeftRight, ChevronDown, Dices, Wand2 } from "lucide-react";
import { api } from "../api";
import { CompareSlider } from "../components/CompareSlider";
import { ItemActions } from "../components/ItemActions";
import { JobStepper } from "../components/JobStepper";
import { fromGallery, MultiRefPicker, SourcePicker, sourceFields, type SourceImage } from "../components/Media";
import { PromptCoach } from "../components/PromptCoach";
import { RoutingSelect } from "../components/RoutingSelect";
import { Button, ChoiceCards, EmptyState, Field, Notice, Pill, Slider, ViewHeader } from "../components/ui";
import { cx, parseSeed, randomSeed, stripDataUrl, urlToDataUrl } from "../lib/format";
import { errorText, isActive, useStudio } from "../state/store";
import type { EditEngine, PromptCoachRecommendation } from "../types";

const QUICK = [
  { label: "Relight scene", text: "Relight the scene with warm golden-hour light from the left, keeping everything else unchanged." },
  { label: "Change outfit", text: "Change the outfit to a tailored dark wool suit. Keep the face, pose and background unchanged." },
  { label: "Enhance anatomy and hands", text: "Fix the anatomy and hands so fingers and proportions look natural. Keep the composition unchanged." },
  { label: "Change camera angle", text: "Show the same scene from a low three-quarter camera angle, keeping the subject's identity." },
  { label: "Swap background", text: "Replace the background with a rainy city street at night. Keep the subject unchanged." },
];

const DEFAULTS: Record<EditEngine, { steps: number; cfg: number }> = {
  qwen_2511: { steps: 30, cfg: 4 },
  flux3_klein: { steps: 4, cfg: 1 },
};

interface Run {
  jobId: string;
  before: SourceImage;
}

export function ImageEditor() {
  const { catalog, handoff, jobs, gallery, trackJob } = useStudio();
  const [engine, setEngine] = useState<EditEngine>("qwen_2511");
  const [source, setSource] = useState<SourceImage | null>(null);
  const [refs, setRefs] = useState<SourceImage[]>([]);
  const [prompt, setPrompt] = useState("");
  const [negative, setNegative] = useState("");
  const [steps, setSteps] = useState(30);
  const [cfg, setCfg] = useState(4);
  const [seed, setSeed] = useState("");
  const [pin, setPin] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [runs, setRuns] = useState<Run[]>([]);
  const [viewing, setViewing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const switchEngine = (next: EditEngine) => {
    const info = catalog.editEngines.find((e) => e.id === next);
    setEngine(next);
    setSteps(info?.steps ?? DEFAULTS[next].steps);
    setCfg(info?.guidance ?? DEFAULTS[next].cfg);
  };

  const applyCoach = ({ engine: suggested, prompt: rewritten, negative_prompt, settings }: PromptCoachRecommendation) => {
    const target = catalog.editEngines.find((e) => e.id === suggested);
    if (!target) return;
    switchEngine(target.id);
    setPrompt(rewritten);
    setNegative(negative_prompt);
    if (settings.steps !== undefined) setSteps(settings.steps);
    if (settings.true_cfg !== undefined) setCfg(settings.true_cfg);
    setError(null);
  };

  const seen = useRef(0);
  useEffect(() => {
    if (!handoff || handoff.to !== "editor" || handoff.nonce === seen.current) return;
    seen.current = handoff.nonce;
    const { item } = handoff;
    if (handoff.engine) {
      switchEngine(handoff.engine);
      setSource(fromGallery(item));
    } else {
      // Remix of an edit: restore its recipe on top of the image it started from.
      const parent = gallery.find((g) => g.id === item.parent_id);
      if (item.engine === "qwen_2511" || item.engine === "flux3_klein") switchEngine(item.engine);
      setSource(fromGallery(parent ?? item));
      setPrompt(item.prompt);
      setNegative(item.negative_prompt);
      setSeed(typeof item.params.seed === "number" ? String(item.params.seed) : "");
    }
    setViewing(null);
    setError(null);
    // Only a new handoff should apply; gallery refreshes must not overwrite the form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handoff]);

  const submit = async () => {
    setError(null);
    if (!source) return setError("Add the image you want to change.");
    if (!prompt.trim()) return setError("Describe the change you want.");
    if (seed.trim() && parseSeed(seed) === null) return setError("Seed must be a whole number, or leave it empty for random.");
    setBusy(true);
    try {
      const extras = engine === "flux3_klein"
        ? await Promise.all(refs.map(async (r) => stripDataUrl(r.kind === "upload" ? r.url : await urlToDataUrl(r.url))))
        : [];
      const job = await api.editImage({
        engine,
        prompt: prompt.trim(),
        negative_prompt: negative,
        steps,
        true_cfg: cfg,
        seed: parseSeed(seed),
        ...sourceFields(source),
        extra_reference_b64s: extras,
        pin_account: pin || null,
      });
      setRuns((r) => [{ jobId: job.id, before: source }, ...r]);
      setViewing(job.id);
      trackJob(job);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const outputFor = (jobId: string) => {
    const job = jobs.find((j) => j.id === jobId);
    return gallery.find((g) => job?.output_ids.includes(g.id)) ?? null;
  };
  const run = runs.find((r) => r.jobId === viewing) ?? null;
  const job = run ? jobs.find((j) => j.id === run.jobId) ?? null : null;
  const result = run ? outputFor(run.jobId) : null;
  const history = runs.map((r) => ({ run: r, item: outputFor(r.jobId) })).filter((x) => x.item);

  return (
    <div>
      <ViewHeader title="Image Editor" description="Describe a change in plain words. Compare it with the original, then keep refining from the result." />

      <ChoiceCards<EditEngine>
        label="Edit engine"
        value={engine}
        onChange={switchEngine}
        columns="sm:grid-cols-2"
        options={catalog.editEngines.map((e) => ({
          id: e.id, title: e.name, detail: `Best for: ${e.bestFor}`,
          badge: (
            <>
              <Pill tone={e.gpu.includes("H200") ? "cyan" : "neutral"}>{e.gpu}</Pill>
              <Pill tone={e.id === "qwen_2511" ? "rose" : "emerald"}>{e.id === "qwen_2511" ? "Uncensored" : "Safe for work, up to 10 images"}</Pill>
            </>
          ),
        }))}
      />

      <div className="mt-5 grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(20rem,28rem)_minmax(0,1fr)]">
        <form className="panel space-y-4 p-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <SourcePicker label="Image to edit" value={source} onChange={(s) => { setSource(s); setViewing(null); }} />
          {engine === "flux3_klein" && (
            <MultiRefPicker label="Extra references" value={refs} onChange={setRefs} max={9} hint="Optional. With the main image, up to 10." />
          )}
          <div>
            <p className="label mb-1.5">Quick instructions</p>
            <div className="flex flex-wrap gap-1.5">
              {QUICK.map((q) => (
                <button key={q.label} type="button" onClick={() => setPrompt(q.text)} className={cx("rounded-full border px-3 py-1.5 text-xs", prompt === q.text ? "border-cyan-400/70 bg-cyan-400/10" : "border-line hover:border-line-strong")}>
                  {q.label}
                </button>
              ))}
            </div>
          </div>
          <Field label="What should change?">
            {(id) => (
              <textarea
                id={id} rows={3} className="field resize-y" value={prompt}
                placeholder="Turn the daytime sky into a starry night"
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void submit(); } }}
              />
            )}
          </Field>
          <PromptCoach
            request={{ kind: "edit", engine, prompt, has_reference: !!source, reference_count: Number(!!source) + (engine === "flux3_klein" ? refs.length : 0) }}
            engines={catalog.editEngines}
            loras={catalog.loras}
            onApply={applyCoach}
          />
          <RoutingSelect value={pin} onChange={setPin} />
          <div className="border-t border-line pt-3">
            <button type="button" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)} className="flex w-full items-center justify-between text-[13px] font-medium">
              Advanced settings
              <ChevronDown className={cx("h-4 w-4 text-faint transition-transform", advanced && "rotate-180")} aria-hidden />
            </button>
            {advanced && (
              <div className="mt-3 space-y-4">
                <Slider label="Steps" value={steps} min={4} max={60} onChange={setSteps} tip="Refinement passes. More is slower and costs more." />
                <Slider label="True CFG" value={cfg} min={1} max={12} step={0.1} format={(v) => v.toFixed(1)} onChange={setCfg} tip="How hard the edit follows your instruction. Higher changes more and can distort the original." />
                <Field label="Negative prompt" tip="What the result should avoid.">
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
          <Button type="submit" variant="primary" size="lg" className="w-full" busy={busy} icon={<Wand2 className="h-4 w-4" />}>Apply edit</Button>
        </form>

        <div className="space-y-4">
          {job && (isActive(job) || job.status === "failed") && <JobStepper job={job} />}
          {run && result ? (
            <div className="panel space-y-3 p-4">
              <CompareSlider before={run.before.url} after={result.url} />
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="primary" icon={<ArrowLeftRight className="h-4 w-4" />}
                  onClick={() => { setSource(fromGallery(result)); setViewing(null); setPrompt(""); }}
                >
                  Use result as next input
                </Button>
                <span className="hint">{result.account}{result.gpu ? ` (${result.gpu})` : ""}</span>
              </div>
              <ItemActions item={result} />
            </div>
          ) : source ? (
            <div className="panel p-4">
              <img src={source.url} alt="Image to edit" className="checker mx-auto max-h-[70vh] rounded-xl" />
              <p className="hint mt-2 text-center">{job && isActive(job) ? "Editing this image now." : "Describe a change, then apply it to compare before and after."}</p>
            </div>
          ) : (
            <EmptyState icon={<Wand2 className="h-7 w-7" />} title="Nothing to edit yet" body="Upload a picture, pick one from your gallery, or send one over from Image Studio." />
          )}
          {history.length > 1 && (
            <div>
              <p className="label mb-2">Edits this session</p>
              <ul className="flex gap-2 overflow-x-auto pb-1">
                {history.map(({ run: r, item }) => (
                  <li key={r.jobId}>
                    <button type="button" aria-pressed={viewing === r.jobId} onClick={() => setViewing(r.jobId)} className={cx("checker block h-20 w-20 overflow-hidden rounded-lg border", viewing === r.jobId ? "border-cyan-400" : "border-line")}>
                      <img src={item!.url} alt={item!.prompt} className="h-full w-full object-cover" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
