import { useState } from "react";
import { ChevronDown, Film, Gauge, Image, Images, Loader2, MessageSquareCode, Wand2 } from "lucide-react";
import { cx, timeAgo } from "../lib/format";
import { isActive, useStudio, type Tab } from "../state/store";
import type { JobRecord } from "../types";

const NAV: { id: Tab; label: string; icon: typeof Image }[] = [
  { id: "chat", label: "Chat & Code", icon: MessageSquareCode },
  { id: "image", label: "Image Studio", icon: Image },
  { id: "editor", label: "Image Editor", icon: Wand2 },
  { id: "video", label: "Video Studio", icon: Film },
  { id: "gallery", label: "Gallery & History", icon: Images },
  { id: "fleet", label: "Fleet & Credits", icon: Gauge },
];

const JOB_TAB: Record<JobRecord["kind"], Tab> = { image: "image", edit: "editor", video: "video", chat: "chat", warm: "fleet" };

function JobRow({ job }: { job: JobRecord }) {
  const { setTab } = useStudio();
  const running = isActive(job);
  return (
    <li>
      <button
        type="button"
        onClick={() => setTab(job.status === "completed" && job.kind !== "warm" ? "gallery" : JOB_TAB[job.kind])}
        className="w-full rounded-lg px-2 py-1.5 text-left hover:bg-white/5"
      >
        <span className="flex items-center gap-1.5">
          {running ? (
            <Loader2 className="h-3 w-3 shrink-0 animate-spin text-cyan-300" aria-hidden />
          ) : (
            <span className={cx("h-2 w-2 shrink-0 rounded-full", job.status === "completed" ? "bg-emerald-400" : job.status === "failed" ? "bg-rose-400" : "bg-slate-500")} aria-hidden />
          )}
          <span className="truncate text-xs">{job.prompt || job.engine}</span>
        </span>
        <span className="block truncate pl-4 text-[11px] text-faint">
          {running ? job.stage : job.status === "completed" ? `Done ${timeAgo(job.updated_at || job.created_at)}` : job.status === "failed" ? "Failed" : "Cancelled"}
          {job.account ? ` on ${job.account}` : ""}
        </span>
      </button>
    </li>
  );
}

export function Sidebar() {
  const { tab, setTab, jobs } = useStudio();
  const [open, setOpen] = useState(true);
  const active = jobs.filter(isActive);
  const shown = [...active, ...jobs.filter((j) => !isActive(j))].slice(0, Math.max(5, active.length));

  return (
    <div className="flex shrink-0 flex-col border-line max-md:border-b md:w-56 md:border-r">
      <nav aria-label="Studio sections">
        <ul className="flex gap-1 overflow-x-auto p-2 md:flex-col">
          {NAV.map(({ id, label, icon: Icon }) => (
            <li key={id}>
              <button
                type="button"
                aria-current={tab === id ? "page" : undefined}
                onClick={() => setTab(id)}
                className={cx(
                  "flex w-full items-center gap-2.5 whitespace-nowrap rounded-lg px-3 py-2 text-[13px] transition-colors",
                  tab === id ? "bg-raised font-semibold text-ink ring-1 ring-line-strong" : "text-mute hover:bg-white/5 hover:text-ink",
                )}
              >
                <Icon className={cx("h-4 w-4", tab === id && "text-cyan-300")} aria-hidden />
                {label}
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <div className="mt-auto hidden min-h-0 border-t border-line p-2 md:block">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-xs font-semibold hover:bg-white/5">
          <span>{active.length ? `${active.length} active job${active.length > 1 ? "s" : ""}` : "Recent jobs"}</span>
          <ChevronDown className={cx("h-4 w-4 text-faint transition-transform", !open && "-rotate-90")} aria-hidden />
        </button>
        {open && (
          shown.length ? (
            <ul className="mt-1 max-h-64 space-y-0.5 overflow-y-auto">{shown.map((j) => <JobRow key={j.id} job={j} />)}</ul>
          ) : (
            <p className="hint px-2 py-1">Jobs you start show up here with live progress.</p>
          )
        )}
      </div>
    </div>
  );
}
