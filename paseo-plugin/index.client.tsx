import type { PluginClientContext } from "@getpaseo/plugin/client";
import { StudioPanel } from "./client/studio-panel";

export default function contribute(client: PluginClientContext) {
  const removePanel = client.addWorkspacePanel({
    id: "studio",
    title: "Modal Studio",
    icon: "Clapperboard",
    Component: StudioPanel,
  });
  const removeCommand = client.addCommandCenterItem({
    id: "open-studio-panel",
    title: "Open Modal Studio",
    icon: "Clapperboard",
    context: "workspace",
    onSelect({ openPanel }) {
      openPanel("studio");
    },
  });
  return () => {
    removeCommand();
    removePanel();
  };
}
