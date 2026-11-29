import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createMediaHandlers } from "./server/media";
import { getStudioOverview } from "./server/studio";
import { mediaCoachRpc, mediaEstimateRpc, mediaExportRpc, mediaJobRpc, mediaSubmitRpc } from "./shared/media";
import { overviewRpc } from "./shared/studio";

export default function contribute(server: PluginServerContext) {
  const media = createMediaHandlers();
  server.handle(overviewRpc, getStudioOverview);
  server.handle(mediaEstimateRpc, media.estimate);
  server.handle(mediaSubmitRpc, media.submit);
  server.handle(mediaJobRpc, media.readJob);
  server.handle(mediaCoachRpc, media.coach);
  server.handle(mediaExportRpc, media.exportMedia);
  return () => {};
}
