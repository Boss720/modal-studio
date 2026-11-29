import type { RpcOutput } from "@getpaseo/plugin";
import { useRpc, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import {
  mediaCoachRpc,
  mediaEstimateRpc,
  mediaExportRpc,
  mediaJobRpc,
  mediaSubmitRpc,
  type MediaDraft,
} from "../shared/media";
import type { overviewRpc } from "../shared/studio";

type Overview = RpcOutput<typeof overviewRpc>;
type Model = Overview["catalog"][number];
type Lora = Overview["loras"][number];
type Source = NonNullable<MediaDraft["source"]>;
type Job = RpcOutput<typeof mediaJobRpc>;
type Kind = MediaDraft["kind"];
type Settings = MediaDraft["settings"];
type Colors = PluginWorkspacePanelProps["theme"]["colors"];

const WORKFLOWS: readonly [Kind, string][] = [
  ["image", "Generate image"],
  ["edit", "Edit image"],
  ["video", "Generate video"],
];
const FIELD_NAMES: Record<string, string> = {
  steps: "Steps",
  width: "Width",
  height: "Height",
  guidance_scale: "Guidance",
  true_cfg: "True CFG",
  num_images: "Image count",
  num_frames: "Frames",
  fps: "Frames per second",
  seed: "Seed (optional)",
};
const WORKFLOW_FIELDS: Record<Kind, string[]> = {
  image: ["width", "height", "steps", "guidance_scale", "num_images", "seed"],
  edit: ["steps", "true_cfg", "seed"],
  video: ["width", "height", "steps", "guidance_scale", "num_frames", "fps", "seed"],
};
const RUNNING = new Set(["queued", "routing", "running"]);

function stylesFor(colors: Colors, compact: boolean) {
  const control = {
    padding: 10,
    backgroundColor: colors.surface2,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 8,
  };
  return StyleSheet.create({
    section: { gap: 14, padding: compact ? 14 : 18, backgroundColor: colors.surface1, borderRadius: 10 },
    group: { gap: 8 },
    choices: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    field: { gap: 4, flexBasis: compact ? "45%" : 135, flexGrow: 1 },
    outline: { ...control, gap: 8 },
    button: { ...control, minHeight: 38, justifyContent: "center" },
    active: { backgroundColor: colors.accent, borderColor: colors.accent },
    title: { color: colors.foreground, fontSize: 17, fontWeight: "600" },
    label: { color: colors.foreground, fontSize: 13, fontWeight: "600" },
    text: { color: colors.foreground, fontSize: 14 },
    muted: { color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 },
    error: { color: colors.statusDanger, fontSize: 13 },
    activeLabel: { color: colors.accentForeground },
    input: { ...control, color: colors.foreground, fontSize: 14 },
    multiline: { minHeight: 75, textAlignVertical: "top" },
  });
}
type Styles = ReturnType<typeof stylesFor>;

function Action({ label, onPress, styles, active, selected, disabled }: {
  label: string;
  onPress: () => void;
  styles: Styles;
  active?: boolean;
  selected?: boolean;
  disabled?: boolean;
}) {
  const emphasized = active || selected;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [styles.button, emphasized && styles.active, { opacity: disabled ? 0.55 : pressed ? 0.75 : 1 }]}
    >
      <Text style={[styles.label, emphasized && styles.activeLabel]}>{label}</Text>
    </Pressable>
  );
}

function Group({ label, styles, children }: { label: string; styles: Styles; children: ReactNode }) {
  return (
    <View style={styles.group}>
      <Text style={styles.label}>{label}</Text>
      {children}
    </View>
  );
}

function money(value: number) {
  return `$${value.toFixed(value < 0.01 ? 4 : 2)}`;
}

function message(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

function defaultsFor(model: Model | undefined, kind: Kind): Settings {
  const defaults = { ...model?.defaults };
  if (kind === "image") {
    return { width: 1024, height: 1024, steps: 28, guidance_scale: 3.5, num_images: 1, ...defaults };
  }
  if (kind === "edit") {
    return { steps: 30, true_cfg: 4, ...defaults };
  }
  return {
    width: 832, height: 480, steps: 30, guidance_scale: 3, num_frames: 81, fps: 24,
    lightning: false, mode: model?.modes?.[0] ?? "i2v", ...defaults,
  };
}

function adapterGroups(loras: Lora[], arch: string | undefined) {
  const compatible = loras.filter((lora) => lora.arch === arch);
  return compatible.flatMap((lora) => {
    if (arch !== "wan22") return [{ lora, members: [lora] }];
    if (lora.id.startsWith("lightning_") || !lora.id.endsWith("_high")) return [];
    const low = compatible.find(({ id }) => id === `${lora.id.slice(0, -5)}_low`);
    return low ? [{ lora, members: [lora, low] }] : [];
  });
}

function appendTriggers(prompt: string, loras: Lora[], selected: MediaDraft["loras"]) {
  return loras
    .filter((lora) => selected.some(({ id }) => id === lora.id))
    .flatMap((lora) => lora.triggerWords)
    .reduce((result, trigger) => {
      const escaped = trigger.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`(?:^|[^\\w])${escaped}(?:$|[^\\w])`, "i").test(result)
        ? result
        : `${result}, ${trigger}`;
    }, prompt);
}

function serializeSettings(kind: Kind, settings: Settings): Settings | null {
  const result = { ...settings };
  for (const field of WORKFLOW_FIELDS[kind]) {
    const value = settings[field];
    if (value === undefined || String(value).trim() === "") {
      delete result[field];
      if (field === "seed") continue;
      return null;
    }
    const parsed = Number(value);
    const decimal = field === "guidance_scale" || field === "true_cfg";
    if (!Number.isFinite(parsed) || (!decimal && !Number.isSafeInteger(parsed))) return null;
    result[field] = parsed;
  }
  return result;
}

function SaveMediaButton({ id, workspaceId, label, styles }: {
  id: string;
  workspaceId: string;
  label: string;
  styles: Styles;
}) {
  const exportMedia = useRpc(mediaExportRpc);
  const save = useMutation({ mutationFn: () => exportMedia({ workspaceId, id }) });
  return (
    <View style={styles.group}>
      {save.data ? (
        <Text selectable accessibilityLiveRegion="polite" style={styles.muted}>Saved {save.data.path}</Text>
      ) : (
        <View style={styles.choices}>
          <Action styles={styles} label={save.isPending ? "Saving…" : label} disabled={save.isPending} onPress={() => save.mutate()} />
        </View>
      )}
      {save.isError && <Text accessibilityRole="alert" style={styles.error}>{message(save.error, "Couldn’t save the result.")}</Text>}
    </View>
  );
}

export function GalleryExport({ id, workspaceId, theme, layout }: {
  id: string;
  workspaceId: string;
  theme: PluginWorkspacePanelProps["theme"];
  layout: PluginWorkspacePanelProps["layout"];
}) {
  const styles = useMemo(() => stylesFor(theme.colors, layout.compact), [theme.colors, layout.compact]);
  return <SaveMediaButton id={id} workspaceId={workspaceId} label="Save to workspace" styles={styles} />;
}

function TrackedJob({ job, workspaceId, models, styles }: {
  job: Job;
  workspaceId: string;
  models: Overview["catalog"];
  styles: Styles;
}) {
  const readJob = useRpc(mediaJobRpc);
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["modal-studio-job", job.id],
    queryFn: () => readJob({ id: job.id }),
    initialData: job,
    refetchInterval: ({ state }) => RUNNING.has(state.data?.status ?? "") ? 2500 : false,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const current = query.data;
  const running = RUNNING.has(current.status);
  useEffect(() => {
    if (!running) void queryClient.invalidateQueries({ queryKey: ["modal-studio-overview"] });
  }, [queryClient, running]);
  const model = models.find(({ id, kind }) => id === current.engine && kind === current.kind);
  return (
    <View style={styles.outline}>
      <Text accessibilityRole="header" style={styles.label}>{model?.name ?? current.engine}</Text>
      <Text accessibilityLiveRegion="polite" style={styles.text}>
        {[current.status, current.account, current.gpu].filter(Boolean).join(" · ")}
      </Text>
      <Text selectable style={styles.muted}>{current.id}</Text>
      {current.estimatedUsd != null && <Text style={styles.muted}>Estimated {money(current.estimatedUsd)}</Text>}
      {current.error && <Text accessibilityRole="alert" style={styles.error}>{current.error}</Text>}
      {query.isError && <Text accessibilityRole="alert" style={styles.error}>Job progress is temporarily unavailable.</Text>}
      {query.isError && <View style={styles.choices}><Action styles={styles} label="Refresh job" onPress={() => void query.refetch()} /></View>}
      {current.outputIds.map((id, index) => (
        <SaveMediaButton key={id} id={id} workspaceId={workspaceId} styles={styles}
          label={current.outputIds.length > 1 ? `Save result ${index + 1} to workspace` : "Save result to workspace"} />
      ))}
    </View>
  );
}

export function MediaWorkflow({ workspaceId, data, theme, layout }: {
  workspaceId: string;
  data: Overview;
  theme: PluginWorkspacePanelProps["theme"];
  layout: PluginWorkspacePanelProps["layout"];
}) {
  const styles = useMemo(() => stylesFor(theme.colors, layout.compact), [theme.colors, layout.compact]);
  const [kind, setKind] = useState<Kind>("image");
  const [engineId, setEngineId] = useState("");
  const [settings, setSettings] = useState<Settings | null>(null);
  const [prompt, setPrompt] = useState("");
  const [negativePrompt, setNegativePrompt] = useState("");
  const [sourceMode, setSourceMode] = useState<Source["kind"] | null>(null);
  const [source, setSource] = useState<Source | undefined>();
  const [loras, setLoras] = useState<MediaDraft["loras"]>([]);
  const [extra, setExtra] = useState(false);
  const [job, setJob] = useState<Job | null>(null);

  const models = data.catalog.filter((model) => model.kind === kind);
  const engine = models.find((model) => model.id === engineId) ?? models[0];
  const values = settings ?? defaultsFor(engine, kind);
  const mode = values.mode === "t2v" ? "t2v" : "i2v";
  const sourceRequired = kind === "edit" || (kind === "video" && mode === "i2v");
  const sourceEnabled = sourceRequired || (kind === "image" && !!engine?.maxRefs);
  const imageSources = data.gallery.filter((item) => item.kind === "image" || item.kind === "edit");
  const groups = adapterGroups(data.loras, engine?.arch);
  const numericSettings = serializeSettings(kind, values);
  const sourceValue = source?.value.trim();
  const jobPrompt = appendTriggers(prompt.trim(), data.loras, loras);
  const draft: MediaDraft | null = engine && numericSettings && prompt.trim() && (!sourceRequired || sourceValue)
    ? {
      workspaceId, kind, engine: engine.id, prompt: jobPrompt, negativePrompt,
      settings: numericSettings, loras,
      source: sourceEnabled && source && sourceValue ? { ...source, value: sourceValue } : undefined,
    }
    : null;
  const draftKey = draft === null ? null : JSON.stringify(draft);

  const estimate = useRpc(mediaEstimateRpc);
  const generate = useRpc(mediaSubmitRpc);
  const coach = useRpc(mediaCoachRpc);
  const queryClient = useQueryClient();
  const quoteRequest = useMutation({ mutationFn: ({ draft }: { draft: MediaDraft; key: string }) => estimate(draft) });
  const coachRequest = useMutation({ mutationFn: ({ draft }: { draft: MediaDraft; key: string }) => coach(draft) });
  const submit = useMutation({
    mutationFn: (quoteId: string) => generate({ quoteId, workspaceId }),
    onSuccess: (created) => {
      setJob(created);
      void queryClient.invalidateQueries({ queryKey: ["modal-studio-overview"] });
    },
  });
  const quote = quoteRequest.variables?.key === draftKey ? quoteRequest.data : undefined;
  const coachResult = coachRequest.variables?.key === draftKey ? coachRequest.data : undefined;
  const busy = quoteRequest.isPending || coachRequest.isPending || submit.isPending;
  const activeError = submit.isError ? submit.error
    : quoteRequest.variables?.key === draftKey && quoteRequest.isError ? quoteRequest.error
    : coachRequest.variables?.key === draftKey && coachRequest.isError ? coachRequest.error : null;

  function changeSetting(field: string, value: string | number | boolean) {
    setSettings((prior) => ({ ...(prior ?? defaultsFor(engine, kind)), [field]: value }));
  }

  function chooseEngine(selected: Model, workflow: Kind) {
    setKind(workflow);
    setEngineId(selected.id);
    setSettings(defaultsFor(selected, workflow));
    setLoras([]);
    setSource(undefined);
    setSourceMode(null);
  }

  function chooseSource(type: Source["kind"] | null) {
    if (sourceMode === type) return;
    setSourceMode(type);
    setSource(undefined);
  }

  function toggleLora(members: Lora[]) {
    setLoras((prior) => prior.some(({ id }) => id === members[0].id)
      ? prior.filter(({ id }) => !members.some((member) => member.id === id))
      : [...prior, ...members.map(({ id }) => ({ id, weight: members[0].defaultWeight }))]);
  }

  function applyCoaching() {
    if (!coachResult) return;
    const target = models.find(({ id }) => id === coachResult.engine);
    if (!target) return;
    setEngineId(target.id);
    const added = Object.values(coachResult.added_triggers ?? {}).flat().reverse();
    setPrompt(added.reduce((text, trigger) => text.endsWith(`, ${trigger}`) ? text.slice(0, -(trigger.length + 2)) : text, coachResult.prompt));
    setNegativePrompt(coachResult.negative_prompt);
    setSettings({ ...defaultsFor(target, kind), ...coachResult.settings });
    setLoras(coachResult.loras);
    coachRequest.reset();
    quoteRequest.reset();
  }

  if (!engine) return <Text style={styles.muted}>Studio’s media catalog is unavailable. Refresh the panel to try again.</Text>;

  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.title}>Create media</Text>
      <View style={styles.choices}>
        {WORKFLOWS.map(([id, label]) => (
          <Action key={id} styles={styles} label={label} selected={kind === id} disabled={busy || !data.catalog.some((model) => model.kind === id)} onPress={() => {
            const first = data.catalog.find((model) => model.kind === id);
            if (first) chooseEngine(first, id);
          }} />
        ))}
      </View>

      <Group label="Model" styles={styles}>
        <View style={styles.choices}>
          {models.map((model) => <Action key={model.id} styles={styles} label={model.name} selected={model.id === engine.id} disabled={busy} onPress={() => chooseEngine(model, kind)} />)}
        </View>
        {!!engine.description && <Text style={styles.muted}>{engine.description}</Text>}
      </Group>

      {kind === "video" && (engine.modes?.length ?? 0) > 0 && (
        <Group label="Video input" styles={styles}>
          <View style={styles.choices}>
            {engine.modes?.map((option) => (
              <Action key={option} styles={styles} label={option === "i2v" ? "Image to video" : "Text to video"} selected={mode === option} disabled={busy} onPress={() => changeSetting("mode", option)} />
            ))}
          </View>
          {engine.id === "ltx23" && mode === "i2v" && (
            <Text style={styles.muted}>The recent H100 image-to-video fix still needs a live GPU check.</Text>
          )}
        </Group>
      )}

      {sourceEnabled && (
        <Group label={sourceRequired ? "Source image" : "Reference image (optional)"} styles={styles}>
          <View style={styles.choices}>
            <Action styles={styles} label="Gallery" selected={sourceMode === "gallery"} disabled={busy} onPress={() => chooseSource("gallery")} />
            <Action styles={styles} label="Workspace file" selected={sourceMode === "workspace"} disabled={busy} onPress={() => chooseSource("workspace")} />
            {!sourceRequired && <Action styles={styles} label="None" selected={sourceMode === null} disabled={busy} onPress={() => chooseSource(null)} />}
          </View>
          {sourceMode === "workspace" && (
            <TextInput
              accessibilityLabel="Workspace-relative image filename"
              autoCapitalize="none"
              autoCorrect={false}
              editable={!busy}
              placeholder="images/source.png"
              placeholderTextColor={theme.colors.foregroundMuted}
              style={styles.input}
              value={source?.value ?? ""}
              onChangeText={(value) => setSource({ kind: "workspace", value })}
            />
          )}
          {sourceMode === "gallery" && (
            imageSources.length > 0
              ? <View style={styles.choices}>
                {imageSources.map((item) => {
                  const name = data.catalog.find(({ id, kind }) => id === item.engine && kind === item.kind)?.name ?? item.engine;
                  return <Action key={item.id} styles={styles} label={`${name} · ${item.id.slice(0, 6)}`} selected={source?.value === item.id} disabled={busy} onPress={() => setSource({ kind: "gallery", value: item.id })} />;
                })}
              </View>
              : <Text style={styles.muted}>No recent Gallery images. Choose a workspace file instead.</Text>
          )}
        </Group>
      )}

      <Group label="Prompt" styles={styles}>
        <TextInput
          accessibilityLabel="Prompt"
          editable={!busy}
          multiline
          style={[styles.input, styles.multiline]}
          placeholder={kind === "edit" ? "Describe the change you want" : "Describe what you want to create"}
          placeholderTextColor={theme.colors.foregroundMuted}
          value={prompt}
          onChangeText={setPrompt}
        />
        {jobPrompt !== prompt.trim() && <Text style={styles.muted}>Selected LoRA trigger words will be included.</Text>}
      </Group>

      {engine.supportsAudio && kind === "video" && (
        <Group label="Audio prompt" styles={styles}>
          <TextInput accessibilityLabel="Audio prompt" editable={!busy} style={styles.input} value={String(values.audio_prompt ?? "")} onChangeText={(value) => changeSetting("audio_prompt", value)} />
        </Group>
      )}

      {groups.length > 0 && (
        <Group label="Compatible LoRAs" styles={styles}>
          <View style={styles.choices}>
            {groups.map(({ lora, members }) => {
              const chosen = loras.find(({ id }) => id === lora.id);
              const name = lora.name.replace(/ \(high\)$/, "");
              return (
                <Action key={lora.id} styles={styles} label={chosen ? `${name} · ${chosen.weight}` : name} selected={!!chosen} disabled={busy} onPress={() => toggleLora(members)} />
              );
            })}
          </View>
        </Group>
      )}

      <View style={styles.choices}>
        <Action styles={styles} label={extra ? "Hide settings" : "Settings"} onPress={() => setExtra(!extra)} />
      </View>
      {extra && (
        <View style={styles.group}>
          <Group label="Negative prompt" styles={styles}>
            <TextInput accessibilityLabel="Negative prompt" editable={!busy} style={styles.input} value={negativePrompt} onChangeText={setNegativePrompt} />
          </Group>
          {!!engine.checkpoints?.length && kind === "image" && (
            <Group label="Checkpoint" styles={styles}>
              <View style={styles.choices}>
                {[["", "Default"], ...engine.checkpoints.map((checkpoint) => [checkpoint, checkpoint])].map(([id, label]) => (
                  <Action key={id} styles={styles} label={label} selected={(values.checkpoint ?? "") === id} disabled={busy} onPress={() => changeSetting("checkpoint", id)} />
                ))}
              </View>
            </Group>
          )}
          <View style={styles.choices}>
            {WORKFLOW_FIELDS[kind].map((field) => (
              <View key={field} style={styles.field}>
                <Text style={styles.muted}>{FIELD_NAMES[field]}</Text>
                <TextInput
                  accessibilityLabel={FIELD_NAMES[field]}
                  autoCorrect={false}
                  editable={!busy}
                  keyboardType="decimal-pad"
                  style={styles.input}
                  value={String(values[field] ?? "")}
                  onChangeText={(value) => changeSetting(field, value)}
                />
              </View>
            ))}
          </View>
          {kind === "video" && engine.arch === "wan22" && (
            <View style={styles.choices}>
              <Action styles={styles} label="Lightning" selected={values.lightning === true} disabled={busy} onPress={() => changeSetting("lightning", values.lightning !== true)} />
            </View>
          )}
        </View>
      )}

      {!numericSettings && <Text accessibilityRole="alert" style={styles.error}>Enter valid numbers in Settings before preparing a job.</Text>}
      {sourceRequired && !sourceValue && <Text style={styles.muted}>Choose a source image to prepare this job.</Text>}
      {submit.isError && <Text style={styles.muted}>Check Recent jobs before submitting again.</Text>}
      {activeError && <Text accessibilityRole="alert" style={styles.error}>{message(activeError, "Studio couldn’t complete the request.")}</Text>}

      <View style={styles.choices}>
        <Action styles={styles} label={coachRequest.isPending ? "Improving…" : "Improve prompt"} disabled={busy || !draft} onPress={() => {
          if (!draft || !draftKey) return;
          submit.reset();
          coachRequest.mutate({ draft: { ...draft, prompt: prompt.trim() }, key: draftKey });
        }} />
        <Action styles={styles} label={quoteRequest.isPending ? "Estimating…" : "Estimate cost"} disabled={busy || !draft} onPress={() => {
          if (!draft || !draftKey) return;
          submit.reset();
          quoteRequest.mutate({ draft, key: draftKey });
        }} />
      </View>

      {coachResult && (
        <View style={styles.outline}>
          <Text style={styles.label}>{models.find(({ id }) => id === coachResult.engine)?.name ?? coachResult.engine}</Text>
          <Text selectable style={styles.text}>{coachResult.prompt}</Text>
          {coachResult.negative_prompt && <Text selectable style={styles.muted}>Negative prompt · {coachResult.negative_prompt}</Text>}
          <Text style={styles.muted}>{coachResult.reason}</Text>
          <Text style={styles.muted}>
            {coachResult.loras.length ? coachResult.loras.map(({ id, weight }) => `${data.loras.find((lora) => lora.id === id)?.name ?? id} (${weight})`).join(", ") : "No LoRAs"}
          </Text>
          {Object.entries(coachResult.settings).map(([name, value]) => (
            <Text key={name} style={styles.muted}>{FIELD_NAMES[name] ?? name.replace(/_/g, " ")} · {String(value)}</Text>
          ))}
          <View style={styles.choices}>
            <Action styles={styles} label="Apply suggestion" active disabled={busy} onPress={applyCoaching} />
            <Action styles={styles} label="Dismiss" disabled={busy} onPress={() => coachRequest.reset()} />
          </View>
        </View>
      )}

      {quote && (
        <View style={styles.outline}>
          <Text accessibilityLiveRegion="polite" style={styles.label}>Estimated {money(quote.estimatedUsd)} · {quote.gpu}</Text>
          <Text style={styles.muted}>Studio selects an eligible account at submission. This estimate expires after 5 minutes.</Text>
          <View style={styles.choices}>
            <Action styles={styles} label="Generate" active disabled={busy} onPress={() => {
              quoteRequest.reset();
              submit.mutate(quote.quoteId);
            }} />
          </View>
        </View>
      )}

      {submit.isPending && <Text accessibilityLiveRegion="polite" style={styles.muted}>Submitting to Studio…</Text>}
      {job && <TrackedJob key={job.id} job={job} workspaceId={workspaceId} models={data.catalog} styles={styles} />}
    </View>
  );
}
