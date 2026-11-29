import { Check, Loader2, X } from "lucide-react";
import { cx, usd } from "../lib/format";
import type { JobRecord } from "../types";
import { Notice, Pill } from "./ui";

export function jobStep(job: JobRecord): number {
  if (job.status === "completed") return 4;
  if (job.status === "queued" || job.status === "routing") return 0;
  const stage = job.stage.toLowerCase();
  if (/encod|mux|mp4|sav|upload|download|final/.test(stage)) return 3;
  if (/boot|cold|start|load|warm|spin|container/.test(stage)) return 1;
  if (job.status === "failed" || job.status === "cancelled") return /rout|queue/.test(stage) ? 0 : 2;
  return 2;
}

export function JobStepper({ job }: { job: JobRecord }) {
  const last = job.kind === "video" ? "Encoding MP4" : "Saving";
  const steps = ["Routing", "Booting GPU", "Generating", last];
  const current = jobStep(job);
  const failed = job.status === "failed" || job.status === "cancelled";
  return (
    <div className="panel p-4" aria-live="polite">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <p className="mr-auto text-[13px] font-semibold">{failed ? (job.status === "cancelled" ? "Cancelled" : "Failed") : job.stage}</p>
        {job.account && <Pill tone="cyan">{job.account}</Pill>}
        {job.gpu && <Pill>{job.gpu}</Pill>}
        <Pill>{job.status === "completed" ? "Cost" : "Estimate"} {usd(job.est_cost_usd, 3)}</Pill>
      </div>
      <ol className="grid grid-cols-4 gap-2">
        {steps.map((name, i) => {
          const done = i < current;
          const now = i === current;
          return (
            <li key={name} aria-current={now ? "step" : undefined}>
              <div className={cx("h-1 rounded-full", done ? "bg-emerald-400" : now ? (failed ? "bg-rose-400" : "animate-pulse bg-cyan-400") : "bg-white/10")} />
              <div className={cx("mt-1.5 flex items-center gap-1 text-[11px]", done || now ? "text-ink" : "text-faint")}>
                {done && <Check className="h-3 w-3 text-emerald-300" aria-hidden />}
                {now && !failed && <Loader2 className="h-3 w-3 animate-spin text-cyan-300" aria-hidden />}
                {now && failed && <X className="h-3 w-3 text-rose-300" aria-hidden />}
                {name}
              </div>
            </li>
          );
        })}
      </ol>
      {job.failover_note && <Notice tone="amber" className="mt-3">{job.failover_note}</Notice>}
      {job.error && <Notice tone="rose" className="mt-3">{job.error}</Notice>}
    </div>
  );
}
