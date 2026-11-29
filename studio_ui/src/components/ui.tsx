import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Check, Copy, HelpCircle, Loader2, X } from "lucide-react";
import { copyText, cx } from "../lib/format";

type Variant = "primary" | "secondary" | "ghost" | "danger" | "dangerSoft";

const VARIANTS: Record<Variant, string> = {
  primary: "bg-ink text-canvas hover:bg-white font-semibold",
  secondary: "border border-line bg-raised text-ink hover:border-line-strong",
  ghost: "text-mute hover:bg-white/5 hover:text-ink",
  danger: "bg-rose-500 text-white hover:bg-rose-400 font-semibold",
  dangerSoft: "border border-rose-400/40 bg-rose-500/10 text-rose-200 hover:bg-rose-500/20",
};

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: "sm" | "md" | "lg";
  busy?: boolean;
  icon?: ReactNode;
}

export function Button({ variant = "secondary", size = "md", busy, icon, className, children, disabled, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      className={cx(
        "inline-flex items-center justify-center gap-1.5 rounded-lg transition-colors disabled:cursor-not-allowed disabled:opacity-45",
        size === "sm" ? "px-2.5 py-1.5 text-xs" : size === "lg" ? "px-5 py-3 text-sm" : "px-3.5 py-2 text-[13px]",
        VARIANTS[variant],
        className,
      )}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      {...rest}
    >
      {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
}

export type Tone = "emerald" | "cyan" | "amber" | "rose" | "neutral";

const TONES: Record<Tone, string> = {
  emerald: "border-emerald-400/30 bg-emerald-400/10 text-emerald-200",
  cyan: "border-cyan-400/30 bg-cyan-400/10 text-cyan-200",
  amber: "border-amber-400/30 bg-amber-400/10 text-amber-200",
  rose: "border-rose-400/30 bg-rose-400/10 text-rose-200",
  neutral: "border-line bg-white/5 text-mute",
};

export function Pill({ tone = "neutral", children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <span className={cx("inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium", TONES[tone], className)}>
      {children}
    </span>
  );
}

export function ViewHeader({ title, description, actions }: { title: string; description: string; actions?: ReactNode }) {
  return (
    <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold">{title}</h1>
        <p className="mt-1 max-w-2xl text-[13px] text-mute">{description}</p>
      </div>
      {actions}
    </header>
  );
}

/** Large radio-style cards for picking an engine or model. */
export function ChoiceCards<T extends string>({
  label, value, onChange, options, columns, compact,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: { id: T; title: string; detail: string; badge?: ReactNode }[];
  columns: string;
  /** On phones, show detail only for the selected card. */
  compact?: boolean;
}) {
  const name = useId();
  return (
    <fieldset>
      <legend className="sr-only">{label}</legend>
      <div className={cx("grid gap-2.5", columns)}>
        {options.map((o) => {
          const selected = o.id === value;
          return (
            <label
              key={o.id}
              className={cx(
                "relative flex cursor-pointer flex-col rounded-xl border p-3 transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-cyan-400",
                selected ? "border-cyan-400/70 bg-cyan-400/[0.07]" : "border-line bg-panel hover:border-line-strong",
              )}
            >
              <input type="radio" className="sr-only" name={name} checked={selected} onChange={() => onChange(o.id)} />
              <span className="flex items-start justify-between gap-2">
                <span className="text-[13px] font-semibold leading-snug">{o.title}</span>
                {selected && <Check className="h-4 w-4 shrink-0 text-cyan-300" aria-hidden />}
              </span>
              <span className={cx("hint mt-1 flex-1", compact && !selected && "max-sm:hidden")}>{o.detail}</span>
              {o.badge && <span className={cx("mt-2 flex flex-wrap gap-1.5", compact && !selected && "max-sm:hidden")}>{o.badge}</span>}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

export function Segmented<T extends string>({
  label, value, onChange, options,
}: { label: string; value: T; onChange: (v: T) => void; options: { id: T; label: ReactNode }[] }) {
  return (
    <div role="group" aria-label={label} className="inline-flex flex-wrap gap-1 rounded-lg border border-line bg-canvas p-1">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={o.id === value}
          onClick={() => onChange(o.id)}
          className={cx(
            "rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
            o.id === value ? "bg-raised text-ink ring-1 ring-line-strong" : "text-mute hover:text-ink",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({
  checked, onChange, label, hint, disabled,
}: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-3">
      <div>
        <label htmlFor={id} className="label cursor-pointer">{label}</label>
        {hint && <p className="hint mt-0.5">{hint}</p>}
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cx("relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-45", checked ? "bg-emerald-500" : "bg-white/15")}
      >
        <span className={cx("absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white transition-transform", checked && "translate-x-4")} />
      </button>
    </div>
  );
}

export function InfoTip({ text }: { text: string }) {
  const id = useId();
  return (
    <span className="group relative inline-flex">
      <button type="button" aria-describedby={id} aria-label="What does this do?" className="text-faint hover:text-ink">
        <HelpCircle className="h-3.5 w-3.5" aria-hidden />
      </button>
      <span
        id={id}
        role="tooltip"
        className="pointer-events-none invisible absolute bottom-full left-1/2 z-30 mb-2 w-56 -translate-x-1/2 rounded-lg border border-line-strong bg-raised p-2.5 text-xs font-normal leading-relaxed text-ink shadow-xl group-focus-within:visible group-hover:visible"
      >
        {text}
      </span>
    </span>
  );
}

export function Slider({
  label, value, onChange, min, max, step = 1, tip, format,
}: {
  label: string; value: number; onChange: (v: number) => void; min: number; max: number; step?: number; tip?: string; format?: (v: number) => string;
}) {
  const id = useId();
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5">
          <label htmlFor={id} className="label">{label}</label>
          {tip && <InfoTip text={tip} />}
        </span>
        <output htmlFor={id} className="text-xs text-mute">{format ? format(value) : value}</output>
      </div>
      <input id={id} type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </div>
  );
}

export function Field({ label, tip, hint, children }: { label: string; tip?: string; hint?: ReactNode; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div>
      <div className="mb-1.5 flex items-center gap-1.5">
        <label htmlFor={id} className="label">{label}</label>
        {tip && <InfoTip text={tip} />}
      </div>
      {children(id)}
      {hint && <p className="hint mt-1">{hint}</p>}
    </div>
  );
}

export function Modal({
  open, onClose, title, children, wide,
}: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);
  if (!open) return null;
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onMouseDown={(e) => { if (e.target === ref.current) onClose(); }}
      className={cx(
        "m-auto max-h-[90vh] w-[calc(100vw-2rem)] overflow-hidden rounded-2xl border border-line-strong bg-panel p-0 text-ink shadow-2xl backdrop:bg-black/70 backdrop:backdrop-blur-sm",
        wide ? "max-w-5xl" : "max-w-xl",
      )}
    >
      <div className="flex max-h-[90vh] flex-col">
        <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3.5">
          <h2 id={titleId} className="text-lg font-semibold">{title}</h2>
          <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close" icon={<X className="h-4 w-4" />} />
        </div>
        <div className="overflow-y-auto p-5">{children}</div>
      </div>
    </dialog>
  );
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [state, setState] = useState<"idle" | "ok" | "fail">("idle");
  return (
    <Button
      size="sm"
      variant="ghost"
      icon={state === "ok" ? <Check className="h-3.5 w-3.5 text-emerald-300" /> : <Copy className="h-3.5 w-3.5" />}
      onClick={async () => {
        setState((await copyText(text)) ? "ok" : "fail");
        window.setTimeout(() => setState("idle"), 1600);
      }}
    >
      {state === "ok" ? "Copied" : state === "fail" ? "Select and copy manually" : label}
    </Button>
  );
}

export function EmptyState({ icon, title, body, action }: { icon: ReactNode; title: string; body: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-line-strong px-6 py-12 text-center">
      <div className="mb-3 text-faint" aria-hidden>{icon}</div>
      <p className="text-sm font-semibold">{title}</p>
      <p className="hint mt-1 max-w-sm">{body}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Notice({ tone = "amber", children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return <div role={tone === "rose" ? "alert" : undefined} className={cx("rounded-lg border px-3 py-2 text-xs leading-relaxed", TONES[tone], className)}>{children}</div>;
}
