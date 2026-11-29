import { Sidebar } from "./components/Sidebar";
import { ToastRail } from "./components/ToastRail";
import { TopRibbon } from "./components/TopRibbon";
import { Button, Notice } from "./components/ui";
import { cx } from "./lib/format";
import { TABS, useStudio, type Tab } from "./state/store";
import { ChatView } from "./views/ChatView";
import { FleetView } from "./views/FleetView";
import { GalleryView } from "./views/GalleryView";
import { ImageEditor } from "./views/ImageEditor";
import { ImageStudio } from "./views/ImageStudio";
import { VideoStudio } from "./views/VideoStudio";

const VIEWS: Record<Tab, () => JSX.Element> = {
  chat: ChatView,
  image: ImageStudio,
  editor: ImageEditor,
  video: VideoStudio,
  gallery: GalleryView,
  fleet: FleetView,
};

export default function App() {
  const { tab, fleetError, reloadFleet } = useStudio();
  return (
    <div className="flex h-full flex-col">
      <a href="#main" onClick={(e) => { e.preventDefault(); document.getElementById("main")?.focus(); }} className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-ink focus:px-3 focus:py-2 focus:text-canvas">
        Skip to content
      </a>
      <TopRibbon />
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <Sidebar />
        <main id="main" tabIndex={-1} className="min-h-0 min-w-0 flex-1 overflow-y-auto focus:outline-none">
          {fleetError && (
            <Notice tone="rose" className="mx-4 mt-4 flex flex-wrap items-center justify-between gap-2 md:mx-6">
              <span>Fleet status is unavailable. {fleetError}</span>
              <Button size="sm" onClick={() => void reloadFleet()}>Retry</Button>
            </Notice>
          )}
          {/* Views stay mounted so drafts, uploads and streaming replies survive tab switches. */}
          {TABS.map((t) => {
            const View = VIEWS[t];
            return (
              <section key={t} hidden={t !== tab} className={cx("p-4 md:p-6", t === "chat" && t === tab && "h-full")}>
                <View />
              </section>
            );
          })}
        </main>
      </div>
      <ToastRail />
    </div>
  );
}
