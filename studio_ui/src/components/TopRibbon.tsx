import { useState } from "react";
import { OctagonX } from "lucide-react";
import { cx, describeWarm, resetCountdown, stateOf, usd } from "../lib/format";
import { useStudio } from "../state/store";
import type { AccountStatus } from "../types";
import { KillSwitchModal } from "./KillSwitchModal";
import { PROFILES } from "./RoutingSelect";
import { Button } from "./ui";

export const accountGpus = (a: AccountStatus) => a.warm_tasks.map(describeWarm);
export const warmCount = (a: AccountStatus) => accountGpus(a).reduce((s, t) => s + t.count, 0);

/** One $30 credit cell: solid is spendable, hatched is held by running jobs, empty is spent. */
export function CreditCell({ account, className }: { account: AccountStatus; className?: string }) {
  const cap = account.monthly_credit_usd || 30;
  const left = Math.min(100, Math.max(0, (account.effective_remaining_usd / cap) * 100));
  const held = Math.min(100 - left, Math.max(0, (account.in_flight_reserved_usd / cap) * 100));
  const meta = stateOf(account);
  return (
    <div
      role="meter"
      aria-label={`${account.profile} credit left`}
      aria-valuemin={0}
      aria-valuemax={cap}
      aria-valuenow={Number(account.effective_remaining_usd.toFixed(2))}
      aria-valuetext={`${usd(account.effective_remaining_usd)} of ${usd(cap, 0)} left`}
      className={cx("flex h-1.5 overflow-hidden rounded-full bg-white/10", className)}
    >
      <span className={cx("h-full", meta.bar)} style={{ width: `${left}%` }} />
      <span className="hatch h-full" style={{ width: `${held}%` }} />
    </div>
  );
}

function AccountPill({ account, onOpen }: { account: AccountStatus; onOpen: () => void }) {
  const meta = stateOf(account);
  const warm = accountGpus(account);
  const tipId = `tip-${account.profile}`;
  return (
    <li className="group relative">
      <button
        type="button"
        onClick={onOpen}
        aria-describedby={tipId}
        className="w-36 rounded-lg border border-line bg-panel px-2.5 py-1.5 text-left transition-colors hover:border-line-strong"
      >
        <span className="flex items-center gap-1.5">
          <span className={cx("h-2 w-2 shrink-0 rounded-full", meta.dot)} aria-hidden />
          <span className="sr-only">{meta.label}:</span>
          <span className="truncate text-xs font-medium">{account.profile}</span>
        </span>
        <span className="mt-1 flex items-center gap-2">
          <CreditCell account={account} className="flex-1" />
          <span className="text-[11px] text-mute">{usd(account.effective_remaining_usd)}</span>
        </span>
      </button>
      <div
        id={tipId}
        role="tooltip"
        className="pointer-events-none invisible absolute left-0 top-full z-30 mt-2 w-60 rounded-xl border border-line-strong bg-raised p-3 text-xs shadow-2xl group-focus-within:visible group-hover:visible"
      >
        <p className={cx("mb-2 font-semibold", meta.text)}>{meta.label}</p>
        <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-mute">
          <dt>Spent this month</dt><dd className="text-ink">{usd(account.compute_spent_usd)}</dd>
          <dt>Held for running jobs</dt><dd className="text-ink">{usd(account.in_flight_reserved_usd)}</dd>
          <dt>Storage</dt><dd className="text-ink">{account.storage_gb.toFixed(1)} GB</dd>
          <dt>Warm GPU</dt>
          <dd className="text-ink">{warm.length ? warm.map((w) => `${w.gpu || w.name} ×${w.count}`).join(", ") : "None"}</dd>
        </dl>
        {account.last_error && <p className="mt-2 break-words text-rose-300">{account.last_error}</p>}
      </div>
    </li>
  );
}

export function TopRibbon() {
  const { fleet, setTab, live } = useStudio();
  const [killOpen, setKillOpen] = useState(false);
  const accounts = fleet
    ? [...fleet.accounts].sort((a, b) => PROFILES.indexOf(a.profile) - PROFILES.indexOf(b.profile))
    : [];
  const cap = accounts.reduce((s, a) => s + a.monthly_credit_usd, 0) || 120;
  const warmAccounts = accounts.filter((a) => warmCount(a) > 0);
  const active = fleet?.active_gpu_count ?? 0;

  const warmText = warmAccounts.length
    ? warmAccounts
        .map((a) => {
          const gpus = [...new Set(accountGpus(a).map((g) => g.gpu).filter(Boolean))].join("/");
          return `${a.profile}${gpus ? ` ${gpus}` : ""}, ${warmCount(a)} warm`;
        })
        .join("; ")
    : active > 0 ? `${active} warm` : fleet ? "No warm GPUs" : "GPU state unknown";

  return (
    <header className="z-20 flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-line bg-panel/80 px-4 py-2.5 backdrop-blur">
      <div className="flex items-center gap-2.5">
        <svg viewBox="0 0 32 32" className="h-8 w-8" aria-hidden>
          <rect width="32" height="32" rx="8" className="fill-raised" />
          <path d="M7 24V12h4v12zm7 0V8h4v16zm7 0v-8h4v8z" className="fill-emerald-400" />
        </svg>
        <span className="text-base font-semibold [font-stretch:80%]">Modal Studio</span>
      </div>

      <div>
        <p className="text-lg font-semibold leading-none">
          {fleet ? usd(fleet.total_remaining_usd) : "$–"}
          <span className="text-xs font-normal text-mute"> left of {usd(cap, 0)}</span>
        </p>
        <p className="mt-1 text-[11px] text-mute">{resetCountdown(fleet?.reset_date)}</p>
      </div>

      <ul className="order-last flex w-full gap-2 overflow-x-auto xl:order-none xl:w-auto xl:overflow-visible" aria-label="Credit by account">
        {accounts.length
          ? accounts.map((a) => <AccountPill key={a.profile} account={a} onOpen={() => setTab("fleet")} />)
          : PROFILES.map((p) => (
              <li key={p} className="w-36 rounded-lg border border-dashed border-line px-2.5 py-1.5">
                <span className="block truncate text-xs text-mute">{p}</span>
                <span className="text-[11px] text-faint">Waiting for status</span>
              </li>
            ))}
      </ul>

      <div className="ml-auto flex items-center gap-2">
        <button
          type="button"
          onClick={() => setTab("fleet")}
          className={cx(
            "flex max-w-xs items-center gap-2 rounded-full border px-3 py-1.5 text-xs",
            active > 0 ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-200" : "border-line text-mute",
          )}
          title={`${warmText}. Live updates ${live ? "connected" : "reconnecting, polling instead"}.`}
        >
          <span className="relative flex h-2 w-2 shrink-0" aria-hidden>
            {active > 0 && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />}
            <span className={cx("relative inline-flex h-2 w-2 rounded-full", active > 0 ? "bg-emerald-400" : "bg-slate-500")} />
          </span>
          <span className="truncate">{warmText}</span>
        </button>
        <Button variant="danger" icon={<OctagonX className="h-4 w-4" />} onClick={() => setKillOpen(true)}>Stop GPUs</Button>
      </div>
      <KillSwitchModal open={killOpen} onClose={() => setKillOpen(false)} />
    </header>
  );
}
