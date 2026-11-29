import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const id = z.string().min(1).max(128);
const identifier = z.string().regex(/^[a-f0-9]{32}$/);
const jobKind = z.enum(["image", "edit", "video"]);
const lora = z.object({ id, weight: z.number().min(0).max(2) }).strict();
export const mediaSettingsSchema = z.record(z.string().max(40), z.union([z.string().max(4000), z.number(), z.boolean()]));

export const mediaDraftSchema = z.object({
  workspaceId: id,
  kind: jobKind,
  engine: id,
  prompt: z.string().trim().min(1).max(6000),
  negativePrompt: z.string().max(4000).optional(),
  settings: mediaSettingsSchema,
  loras: z.array(lora).max(24),
  source: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("gallery"), value: identifier }).strict(),
    z.object({ kind: z.literal("workspace"), value: z.string().trim().min(1).max(1024) }).strict(),
  ]).optional(),
}).strict();

const mediaJobSchema = z.object({
  id: identifier,
  kind: jobKind,
  engine: id,
  status: z.string(),
  account: z.string().nullable(),
  gpu: z.string().nullable(),
  estimatedUsd: z.number().nullable(),
  error: z.string().nullable(),
  outputIds: z.array(identifier),
});

export const mediaEstimateRpc = defineRpc({
  name: "studio.media.estimate",
  input: mediaDraftSchema,
  output: z.object({ quoteId: identifier, estimatedUsd: z.number(), gpu: z.string() }),
});
export const mediaSubmitRpc = defineRpc({
  name: "studio.media.submit",
  input: z.object({ quoteId: identifier, workspaceId: id }).strict(),
  output: mediaJobSchema,
});
export const mediaJobRpc = defineRpc({
  name: "studio.media.job",
  input: z.object({ id: identifier }).strict(),
  output: mediaJobSchema,
});
export const mediaCoachRpc = defineRpc({
  name: "studio.media.coach",
  input: mediaDraftSchema,
  output: z.object({
    engine: id,
    prompt: z.string(),
    negative_prompt: z.string(),
    loras: z.array(lora),
    settings: mediaSettingsSchema,
    reason: z.string(),
    added_triggers: z.record(z.string(), z.array(z.string())).optional(),
  }),
});
export const mediaExportRpc = defineRpc({
  name: "studio.media.export",
  input: z.object({ workspaceId: id, id: identifier }).strict(),
  output: z.object({ path: z.string() }),
});

export type MediaDraft = z.infer<typeof mediaDraftSchema>;
export type MediaJob = z.infer<typeof mediaJobSchema>;
