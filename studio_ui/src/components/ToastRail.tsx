import { AlertTriangle, CheckCircle2, Info, OctagonAlert, X } from "lucide-react";
import { cx } from "../lib/format";
import { useStudio, type ToastTone } from "../state/store";

const META: Record<ToastTone, { icon: typeof Info; color: string; edge: string }> = {
  info: { icon: Info, color: "text-cyan-300", edge: "border-cyan-400/40" },
  success: { icon: CheckCircle2, color: "text-emerald-300", edge: "border-emerald-400/40" },
  warning: { icon: AlertTriangle, color: "text-amber-300", edge: "border-amber-400/50" },
  error: { icon: OctagonAlert, color: "text-rose-300", edge: "border-rose-400/50" },
};

export function ToastRail() {
  const { toasts, dismissToast } = useStudio();
  return (
    <div role="status" aria-live="polite" className="pointer-events-none fixed right-4 top-[5.25rem] z-40 max-md:bottom-24 max-md:top-auto flex w-[min(22rem,calc(100vw-2rem))] flex-col gap-2">
      {toasts.map((t) => {
        const { icon: Icon, color, edge } = META[t.tone];
        return (
          <div key={t.id} className={cx("pointer-events-auto flex gap-2.5 rounded-xl border bg-raised p-3 shadow-2xl", edge)}>
            <Icon className={cx("mt-0.5 h-4 w-4 shrink-0", color)} aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-semibold">{t.title}</p>
              {t.body && <p className="hint mt-0.5 break-words">{t.body}</p>}
            </div>
            <button type="button" aria-label="Dismiss notice" onClick={() => dismissToast(t.id)} className="self-start text-faint hover:text-ink">
              <X className="h-4 w-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
