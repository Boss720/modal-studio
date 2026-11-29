import { z } from "zod";
import { studioUrl } from "../shared/studio";

const requestTimeoutMs = 5_000;
const recentLimit = 12;
const modelsPerKindLimit = 100;
const accountLimit = 32;
const sectionPaths = {
  catalog: "/api/catalog",
  fleet: "/api/fleet/status",
  jobs: "/api/jobs",
  gallery: "/api/gallery",
} as const;
type Section = keyof typeof sectionPaths;
type StudioPath = "/api/health" | (typeof sectionPaths)[Section];

const model = z.object({
  id: z.string(),
  name: z.string(),
  tagline: z.string().optional(),
  arch: z.string().optional(),
  default_steps: z.number().optional(),
  default_cfg: z.number().optional(),
  true_cfg: z.number().optional(),
  default_width: z.number().optional(),
  default_height: z.number().optional(),
  default_fps: z.number().optional(),
  default_frames: z.number().optional(),
  supports_audio: z.boolean().optional(),
  modes: z.array(z.enum(["i2v", "t2v"])).optional(),
  max_refs: z.number().optional(),
  checkpoints: z.array(z.string()).optional(),
});
const catalogSchema = z.object({
  llm_models: z.array(model),
  image_engines: z.array(model),
  edit_engines: z.array(model),
  video_engines: z.array(model),
  loras: z.array(z.object({
    id: z.string(),
    name: z.string(),
    arch: z.string(),
    trigger_words: z.array(z.string()),
    default_weight: z.number(),
  })).default([]),
});
const fleetSchema = z.object({
  accounts: z.array(z.object({
    profile: z.string(),
    effective_remaining_usd: z.number().nullish(),
    reported_remaining_usd: z.number().nullish(),
    deployed_apps: z.union([z.number().int().nonnegative(), z.array(z.string())]).nullish(),
  })),
});
const jobsSchema = z.object({
  jobs: z.array(z.object({
    id: z.string(),
    kind: z.string(),
    engine: z.string(),
    status: z.string(),
    account: z.string().nullish(),
    gpu: z.string().nullish(),
    est_cost_usd: z.number().nullish(),
  })),
});
const gallerySchema = z.object({
  items: z.array(z.object({
    id: z.string(),
    kind: z.string(),
    engine: z.string(),
    width: z.number().nullish(),
    height: z.number().nullish(),
  })),
});

async function readStudio(path: StudioPath): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
  const options = {
    method: "GET",
    headers: { Accept: "application/json" },
    // The daemon uses Node fetch. React Native's ambient types omit redirect.
    redirect: "error" as const,
    signal: controller.signal as RequestInit["signal"],
  };
  try {
    const response = await fetch(`${studioUrl}${path}`, options);
    if (!response.ok) throw new Error("Studio request failed.");
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

async function readSection<T>(name: Section, schema: z.ZodType<T>): Promise<T | null> {
  try {
    return schema.parse(await readStudio(sectionPaths[name]));
  } catch {
    return null;
  }
}

function describeModels(items: z.infer<typeof model>[], kind: "chat" | "image" | "edit" | "video") {
  return items.slice(0, modelsPerKindLimit).map((item) => {
    const defaults: Record<string, string | number | boolean> = {};
    if (item.default_steps !== undefined) defaults.steps = item.default_steps;
    if (kind === "image") {
      Object.assign(defaults, { width: 1024, height: 1024, guidance_scale: item.default_cfg ?? 3.5, num_images: 1 });
    } else if (kind === "edit") {
      defaults.true_cfg = item.true_cfg ?? 4;
    } else if (kind === "video") {
      const lightning = item.id === "wan22_i2v";
      Object.assign(defaults, {
        mode: item.modes?.[0] ?? "i2v",
        width: item.default_width ?? 832,
        height: item.default_height ?? 480,
        fps: item.default_fps ?? 24,
        num_frames: item.default_frames ?? 81,
        guidance_scale: lightning ? 1 : 3,
        lightning,
      });
    }
    return {
      id: item.id,
      name: item.name,
      kind,
      description: item.tagline ?? "",
      arch: item.arch,
      defaults,
      supportsAudio: item.supports_audio,
      modes: item.modes,
      maxRefs: item.max_refs ?? (kind === "edit" || item.modes?.includes("i2v") ? 1 : 0),
      checkpoints: item.checkpoints,
    };
  });
}

export async function getStudioOverview() {
  try {
    z.object({ status: z.literal("ok") }).parse(await readStudio("/api/health"));
  } catch {
    throw new Error("Modal Studio is unavailable on this Paseo host. Start Studio and refresh.");
  }

  const [catalog, fleet, jobs, gallery] = await Promise.all([
    readSection("catalog", catalogSchema),
    readSection("fleet", fleetSchema),
    readSection("jobs", jobsSchema),
    readSection("gallery", gallerySchema),
  ]);
  const unavailable: Section[] = [];
  if (!catalog) unavailable.push("catalog");
  if (!fleet) unavailable.push("fleet");
  if (!jobs) unavailable.push("jobs");
  if (!gallery) unavailable.push("gallery");

  return {
    catalog: catalog ? [
      ...describeModels(catalog.llm_models, "chat"),
      ...describeModels(catalog.image_engines, "image"),
      ...describeModels(catalog.edit_engines, "edit"),
      ...describeModels(catalog.video_engines, "video"),
    ] : [],
    loras: catalog?.loras.slice(0, modelsPerKindLimit).map((item) => ({
      id: item.id,
      name: item.name,
      arch: item.arch,
      defaultWeight: item.default_weight,
      triggerWords: item.trigger_words,
    })) ?? [],
    accounts: fleet?.accounts.slice(0, accountLimit).map((account) => ({
      profile: account.profile,
      remainingUsd: account.effective_remaining_usd ?? account.reported_remaining_usd ?? null,
      deployedApps: Array.isArray(account.deployed_apps)
        ? account.deployed_apps.length
        : account.deployed_apps ?? null,
    })) ?? [],
    jobs: jobs?.jobs.slice(0, recentLimit).map((job) => ({
      id: job.id,
      kind: job.kind,
      engine: job.engine,
      status: job.status,
      account: job.account ?? null,
      gpu: job.gpu ?? null,
      estimatedUsd: job.est_cost_usd ?? null,
    })) ?? [],
    gallery: gallery?.items.slice(0, recentLimit).map((item) => ({
      id: item.id,
      kind: item.kind,
      engine: item.engine,
      width: item.width ?? null,
      height: item.height ?? null,
    })) ?? [],
    unavailable,
  };
}
