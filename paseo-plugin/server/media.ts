/// <reference types="node" />

import { Buffer } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, mkdir, open, realpath, unlink } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import type {
  mediaCoachRpc, mediaEstimateRpc, mediaExportRpc, mediaJobRpc, mediaSubmitRpc,
} from "../shared/media";
import { studioUrl } from "../shared/studio";

type Draft = RpcInput<typeof mediaEstimateRpc>;
type MediaKind = Draft["kind"];
type StudioPayload = Record<string, unknown>;

const quoteLifetimeMs = 5 * 60_000;
const maxQuotes = 64;
const maxSourceBytes = 10 * 1024 * 1024;
const maxExportBytes = 128 * 1024 * 1024;
const outputDirectory = "studio-outputs";
const outputPath = /^\/outputs\/(?:images|edits|videos)\/[a-z0-9_-]+\.(png|mp4)$/;
const studioIdSchema = z.string().regex(/^[a-f0-9]{32}$/);
const generationPaths = {
  image: "/api/image/generate",
  edit: "/api/image/edit",
  video: "/api/video/generate",
} as const;
const allowedSettings = {
  image: new Set(["checkpoint", "width", "height", "steps", "guidance_scale", "seed", "num_images"]),
  edit: new Set(["steps", "true_cfg", "seed"]),
  video: new Set([
    "mode", "audio_prompt", "width", "height", "steps", "guidance_scale", "seed", "num_frames", "fps", "lightning",
  ]),
} satisfies Record<MediaKind, Set<string>>;

const estimateSchema = z.object({ estimatedUsd: z.number().nonnegative(), gpu: z.string() });
const jobSchema = z.object({
  id: studioIdSchema,
  kind: z.enum(["image", "edit", "video"]),
  engine: z.string(),
  status: z.string(),
  account: z.string().nullish(),
  gpu: z.string().nullish(),
  est_cost_usd: z.number().nullish(),
  output_ids: z.array(studioIdSchema).optional(),
});
const gallerySchema = z.object({ id: studioIdSchema, kind: z.enum(["image", "edit", "video"]), url: z.string() });
const safeEstimateDetails = new Set([
  "An initial image is required",
  "Invalid base64 image",
  "Width and height must be divisible by 32",
  "Generation reference images require FLUX.3 Klein",
  "Extra edit references require FLUX.3 Klein",
  "Wan 2.2 requires image-to-video mode",
  "Frame count must be a multiple of 4 plus one",
  "Frame count must be a multiple of 8 plus one",
  "At most 10 reference images are supported",
]);
const coachSchema = z.object({
  engine: z.string(),
  prompt: z.string(),
  negative_prompt: z.string(),
  loras: z.array(z.object({ id: z.string(), weight: z.number() })),
  settings: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
  reason: z.string(),
  added_triggers: z.record(z.string(), z.array(z.string())).optional(),
});

type PostRoute = (typeof generationPaths)[MediaKind] | "/api/media/estimate" | "/api/paseo/prompt-coach";
type GetRoute = `/api/jobs/${string}` | `/api/gallery/${string}` | `/outputs/${string}`;
type StudioRoute = PostRoute | GetRoute;

function studioError(path: StudioRoute, status: number): string {
  if (path === "/api/paseo/prompt-coach") {
    return status === 503
      ? "Prompt Coach needs a subscription-only NanoGPT key with available allowance."
      : "Prompt Coach could not return a valid recipe. Try again or choose settings manually.";
  }
  if (status === 404) return "Studio could not find that item. Refresh the panel.";
  if (status === 400 || status === 422) return "Studio rejected these settings or the source image. Review the draft.";
  if (status === 409) return "Studio cannot submit a job right now. Check the fleet status.";
  if (status === 503) return "Studio is temporarily unavailable. Check the fleet status.";
  return "The Studio request failed. Check Studio before retrying.";
}

async function estimateError(response: Response) {
  try {
    const { detail } = z.object({ detail: z.string().max(200) }).parse(await response.json());
    if (safeEstimateDetails.has(detail) || /^Invalid generation settings: \w+(?:, \w+)*$/.test(detail)) {
      return detail;
    }
    if (detail.startsWith("LoRA architecture mismatch") || detail.includes("does not support LoRAs")) {
      return "Choose LoRAs compatible with the selected model.";
    }
  } catch {
    // Studio may return a non-JSON error while restarting.
  }
  return studioError("/api/media/estimate", response.status);
}

async function studioRequest<T>(
  path: StudioRoute,
  read: (response: Response) => Promise<T>,
  payload?: object,
  timeoutMs = 12_000,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const headers: Record<string, string> = { Accept: "application/json" };
  if (payload !== undefined) headers["Content-Type"] = "application/json";
  const options = {
    method: payload === undefined ? "GET" : "POST",
    headers,
    body: payload === undefined ? undefined : JSON.stringify(payload),
    redirect: "error" as const,
    signal: controller.signal as RequestInit["signal"],
  };
  try {
    let response: Response;
    try {
      response = await fetch(`${studioUrl}${path}`, options);
    } catch {
      throw new Error("Could not reach Modal Studio. Check Studio before retrying.");
    }
    if (!response.ok) {
      const message = path === "/api/media/estimate" && (response.status === 400 || response.status === 422)
        ? await estimateError(response)
        : studioError(path, response.status);
      throw new Error(message);
    }
    return await read(response);
  } finally {
    clearTimeout(timer);
  }
}

function studioJson<T>(path: StudioRoute, schema: z.ZodType<T>, payload?: object, timeoutMs?: number) {
  return studioRequest(path, async (response) => {
    try {
      return schema.parse(await response.json());
    } catch {
      throw new Error("Studio returned an unexpected response. Check Studio before retrying.");
    }
  }, payload, timeoutMs);
}

async function workspacePath(workspaceId: string, { paseo }: PluginHandlerContext) {
  const workspace = paseo.workspaces.ref(workspaceId);
  const descriptor = await workspace.refresh();
  const directory = workspace.directory;
  if (!descriptor || descriptor.archivingAt || !directory || !isAbsolute(directory)) {
    throw new Error("The selected Paseo workspace is unavailable.");
  }
  return directory;
}

function relativeParts(path: string) {
  const parts = path.split("/");
  if (parts.length > 32 || path.includes("\\") || path.includes("\0") ||
      parts.some((part) => !part || part === "." || part === "..")) {
    throw new Error("Use a file path relative to this workspace.");
  }
  return parts;
}

// On the Linux daemon, opening relative to a directory descriptor pins that directory
// through concurrent renames. O_NOFOLLOW rejects symlinks at every user-controlled step.
const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
function directoryEntry(directory: number, name: string) {
  return `/proc/self/fd/${directory}/${name}`;
}

async function useWorkspaceDirectory<T>(root: string, parts: string[], run: (fd: number) => Promise<T>) {
  let directory = await open(await realpath(root), directoryFlags);
  try {
    for (const part of parts) {
      const next = await open(directoryEntry(directory.fd, part), directoryFlags);
      await directory.close();
      directory = next;
    }
    return await run(directory.fd);
  } finally {
    await directory.close();
  }
}

function isImage(bytes: Buffer) {
  return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
    (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) ||
    (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP");
}

async function workspaceImage(root: string, path: string) {
  const parts = relativeParts(path);
  const name = parts.pop()!;
  if (!/\.(?:png|jpe?g|webp)$/i.test(name)) {
    throw new Error("Choose a PNG, JPEG, or WebP image in the workspace.");
  }
  let bytes: Buffer;
  try {
    bytes = await useWorkspaceDirectory(root, parts, async (dir) => {
      const source = await open(directoryEntry(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await source.stat();
        if (!stat.isFile() || stat.size <= 0 || stat.size > maxSourceBytes) throw new Error();
        const buffer = Buffer.allocUnsafe(stat.size + 1);
        let total = 0;
        while (total < buffer.length) {
          const { bytesRead } = await source.read(buffer, total, buffer.length - total, total);
          if (!bytesRead) break;
          total += bytesRead;
        }
        if (total !== stat.size) throw new Error();
        return buffer.subarray(0, total);
      } finally {
        await source.close();
      }
    });
  } catch {
    throw new Error("Could not read this workspace image. Choose a regular file under 10 MB.");
  }
  if (!isImage(bytes)) throw new Error("The selected file is not a PNG, JPEG, or WebP image.");
  return bytes.toString("base64");
}

async function galleryItem(value: string) {
  const id = studioIdSchema.safeParse(value);
  if (!id.success) throw new Error("Choose an item from the Studio Gallery.");
  return studioJson(`/api/gallery/${id.data}`, gallerySchema);
}

async function prepareMedia(draft: Draft, context: PluginHandlerContext): Promise<StudioPayload> {
  const root = await workspacePath(draft.workspaceId, context);
  if (Object.keys(draft.settings).some((key) => !allowedSettings[draft.kind].has(key))) {
    throw new Error("This workflow does not support a setting in the draft.");
  }
  const payload: StudioPayload = {
    ...draft.settings,
    engine: draft.engine,
    prompt: draft.prompt,
    negative_prompt: draft.negativePrompt ?? "",
  };
  if (draft.kind !== "edit") payload.loras = draft.loras;
  if (draft.kind === "video") {
    payload.mode ??= draft.engine === "wan22_i2v" || draft.source ? "i2v" : "t2v";
  }
  if (!draft.source) return payload;
  if ((draft.kind === "image" && draft.engine !== "flux3_klein") ||
      (draft.kind === "video" && payload.mode !== "i2v")) {
    throw new Error("Select a workflow that accepts a source image.");
  }
  if (draft.source.kind === "gallery") {
    const item = await galleryItem(draft.source.value);
    if (item.kind === "video") throw new Error("Select an image from the Gallery.");
    if (draft.kind === "image") payload.reference_image_ids = [item.id];
    else payload.gallery_item_id = item.id;
  } else {
    const image = await workspaceImage(root, draft.source.value);
    if (draft.kind === "image") payload.ref_images_b64 = [image];
    else payload.init_image_b64 = image;
  }
  return payload;
}

function payloadDigest(payload: StudioPayload) {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function normalizeJob(job: z.infer<typeof jobSchema>): RpcOutput<typeof mediaJobRpc> {
  return {
    id: job.id,
    kind: job.kind,
    engine: job.engine,
    status: job.status,
    account: job.account ?? null,
    gpu: job.gpu ?? null,
    estimatedUsd: job.est_cost_usd ?? null,
    error: job.status === "failed" ? "Studio could not complete this job. Open Studio for details." : null,
    outputIds: job.output_ids ?? [],
  };
}

async function readJob({ id }: RpcInput<typeof mediaJobRpc>) {
  const jobId = studioIdSchema.safeParse(id);
  if (!jobId.success) throw new Error("Invalid Studio job ID.");
  return normalizeJob(await studioJson(`/api/jobs/${jobId.data}`, jobSchema));
}

async function coach(draft: RpcInput<typeof mediaCoachRpc>, context: PluginHandlerContext) {
  await workspacePath(draft.workspaceId, context);
  const mode = draft.settings.mode;
  const audio = draft.settings.audio_prompt;
  const recipe = await studioJson("/api/paseo/prompt-coach", coachSchema, {
    kind: draft.kind,
    engine: draft.engine,
    prompt: draft.prompt,
    ...(draft.kind === "video" && (mode === "i2v" || mode === "t2v") ? { mode } : {}),
    ...(draft.kind === "video" && typeof audio === "string" ? { audio_prompt: audio } : {}),
    has_reference: Boolean(draft.source),
    reference_count: Number(Boolean(draft.source)),
  }, 100_000);
  const settings = Object.fromEntries(
    Object.entries(recipe.settings).filter((entry): entry is [string, string | number | boolean] => entry[1] !== null),
  );
  return { ...recipe, settings };
}

type BinaryBody = { getReader(): {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  releaseLock(): void;
} };

async function saveOutput(root: string, filename: string, response: Response) {
  const contentLength = Number(response.headers.get("content-length"));
  if (contentLength > maxExportBytes) throw new Error("This Gallery item exceeds the 128 MB export limit.");
  const body = (response as Response & { body?: BinaryBody }).body;
  if (!body) throw new Error("Studio did not return a media file.");
  await useWorkspaceDirectory(root, [], async (workspace) => {
    try {
      await mkdir(directoryEntry(workspace, outputDirectory), { mode: 0o755 });
    } catch (error) {
      if ((error as { code?: string }).code !== "EEXIST") throw error;
    }
    const directory = await open(directoryEntry(workspace, outputDirectory), directoryFlags);
    const temporary = directoryEntry(directory.fd, `.${randomUUID()}.part`);
    const target = directoryEntry(directory.fd, filename);
    try {
      const file = await open(temporary, "wx", 0o644);
      try {
        const reader = body.getReader();
        let written = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) throw new Error();
            written += value.byteLength;
            if (written > maxExportBytes) throw new Error();
            await file.writeFile(value);
          }
          if (written === 0 || (contentLength > 0 && written !== contentLength)) throw new Error();
        } finally {
          reader.releaseLock();
        }
      } finally {
        await file.close();
      }
      // A hard link publishes the completed file atomically and refuses an existing name.
      await link(temporary, target);
    } finally {
      try {
        await unlink(temporary);
      } catch (error) {
        if ((error as { code?: string }).code !== "ENOENT") throw error;
      } finally {
        await directory.close();
      }
    }
  });
}

async function exportMedia({ workspaceId, id }: RpcInput<typeof mediaExportRpc>, context: PluginHandlerContext) {
  const root = await workspacePath(workspaceId, context);
  const item = await galleryItem(id);
  const match = outputPath.exec(item.url);
  if (!match || (item.kind === "video" ? match[1] !== "mp4" : match[1] !== "png")) {
    throw new Error("This Gallery item does not point to a Studio image or video.");
  }
  const filename = `${item.id}.${match[1]}`;
  await studioRequest(item.url as GetRoute, async (response) => {
    try {
      await saveOutput(root, filename, response);
    } catch (error) {
      if ((error as { code?: string }).code === "EEXIST") {
        throw new Error("This Gallery item is already saved in the workspace.");
      }
      throw new Error("Could not export that item. Check the workspace folder and file size.");
    }
  }, undefined, 60_000);
  return { path: `${outputDirectory}/${filename}` };
}

export function createMediaHandlers() {
  const quotes = new Map<string, { draft: Draft; digest: string; expires: number }>();

  async function estimate(draft: Draft, context: PluginHandlerContext): Promise<RpcOutput<typeof mediaEstimateRpc>> {
    const payload = await prepareMedia(draft, context);
    const estimate = await studioJson("/api/media/estimate", estimateSchema, { kind: draft.kind, payload });
    const now = Date.now();
    for (const [key, quote] of quotes) {
      if (quote.expires <= now) quotes.delete(key);
    }
    if (quotes.size >= maxQuotes) {
      const oldest = quotes.keys().next().value;
      if (oldest) quotes.delete(oldest);
    }
    const quoteId = randomUUID().replaceAll("-", "");
    quotes.set(quoteId, { draft, digest: payloadDigest(payload), expires: now + quoteLifetimeMs });
    return { quoteId, ...estimate };
  }

  async function submit({ workspaceId, quoteId }: RpcInput<typeof mediaSubmitRpc>, context: PluginHandlerContext) {
    const quote = quotes.get(quoteId);
    if (!quote || quote.expires <= Date.now() || quote.draft.workspaceId !== workspaceId) {
      throw new Error("This estimate expired or belongs to another workspace. Request a new estimate.");
    }
    quotes.delete(quoteId);
    const payload = await prepareMedia(quote.draft, context);
    if (payloadDigest(payload) !== quote.digest) throw new Error("The source image changed. Request a new estimate.");
    const job = await studioJson(generationPaths[quote.draft.kind], jobSchema, payload);
    return normalizeJob(job);
  }

  return { estimate, submit, readJob, coach, exportMedia };
}
