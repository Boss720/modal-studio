import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { mediaSettingsSchema } from "./media";

export const studioUrl = "http://127.0.0.1:8787";

export const overviewRpc = defineRpc({
  name: "studio.overview",
  input: z.object({}),
  output: z.object({
    catalog: z.array(z.object({
      kind: z.enum(["chat", "image", "edit", "video"]),
      id: z.string(),
      name: z.string(),
      description: z.string(),
      arch: z.string().optional(),
      defaults: mediaSettingsSchema.optional(),
      supportsAudio: z.boolean().optional(),
      modes: z.array(z.enum(["i2v", "t2v"])).optional(),
      maxRefs: z.number().optional(),
      checkpoints: z.array(z.string()).optional(),
    })),
    loras: z.array(z.object({
      id: z.string(),
      name: z.string(),
      arch: z.string(),
      triggerWords: z.array(z.string()),
      defaultWeight: z.number(),
    })),
    accounts: z.array(z.object({
      profile: z.string(),
      remainingUsd: z.number().nullable(),
      deployedApps: z.number().nullable(),
    })),
    jobs: z.array(z.object({
      id: z.string(),
      kind: z.string(),
      engine: z.string(),
      status: z.string(),
      account: z.string().nullable(),
      gpu: z.string().nullable(),
      estimatedUsd: z.number().nullable(),
    })),
    gallery: z.array(z.object({
      id: z.string(),
      kind: z.string(),
      engine: z.string(),
      width: z.number().nullable(),
      height: z.number().nullable(),
    })),
    unavailable: z.array(z.enum(["catalog", "fleet", "jobs", "gallery"])),
  }),
});
