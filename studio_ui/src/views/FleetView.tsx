import { useCallback, useEffect, useState } from "react";
import { ArrowRight, Check, Flame, HelpCircle, Lock, Minus, RefreshCw, TriangleAlert, X } from "lucide-react";
import { api } from "../api";
import { PROFILES } from "../components/RoutingSelect";
import { accountGpus, CreditCell, warmCount } from "../components/TopRibbon";
import { Button, EmptyState, Modal, Notice, Pill, Slider, Toggle, ViewHeader } from "../components/ui";
import { cx, stateOf, timeAgo, usd } from "../lib/format";
import { appCell, EXPECTED_APPS, type CellState } from "../lib/parity";
import { errorText, useStudio, type Tab } from "../state/store";
import type { AccountStatus, FleetParity, RoutingPolicy } from "../types";

function AccountCard({ account }: { account: AccountStatus }) {
  const { fleet, catalog, reloadFleet, toast } = useStudio();
  const [engine, setEngine] = useState("flux_pulsar");
  const [warming, setWarming] = useState(false);
  const [saving, setSaving] = useState(false);
  const meta = stateOf(account);
  const storagePct = Math.min(100, (account.storage_gb / (account.storage_free_cap_gb || 1024)) * 100);
  const warm = accountGpus(account);
  const engines = [...catalog.imageEngines, ...catalog.editEngines.filter((e) => e.id === "qwen_2511"), ...catalog.videoEngines];

  const setEnabled = async (on: boolean) => {
    if (!fleet) return;
    setSaving(true);
    try {
      await api.savePolicy({ ...fleet.policy, account_enabled: { ...fleet.policy.account_enabled, [account.profile]: on } });
      await reloadFleet();
      toast("success", `${account.profile} ${on ? "enabled" : "disabled"}`);
    } catch (e) {
      toast("error", `Could not ${on ? "enable" : "disable"} ${account.profile}`, errorText(e));
    } finally {
      setSaving(false);
    }
  };

  const warmUp = async () => {
    setWarming(true);
    try {
      await api.warm(engine, account.profile, account.profile);
      toast("success", `Warming a GPU on ${account.profile}`, "It bills credit until it scales down or you stop it.");
      await reloadFleet();
    } catch (e) {
      toast("error", `Could not warm a GPU on ${account.profile}`, errorText(e));
    } finally {
      setWarming(false);
    }
  };

  const policyEnabled = fleet?.policy.account_enabled[account.profile] !== false;

  return (
    <li className={cx("panel flex flex-col gap-3 p-4", !account.enabled && "opacity-70")}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="truncate text-base font-semibold">{account.profile}</h3>
          <p className={cx("flex items-center gap-1.5 text-xs", meta.text)}><span className={cx("h-2 w-2 rounded-full", meta.dot)} aria-hidden />{meta.label}</p>
        </div>
        <button
          type="button" role="switch" aria-checked={policyEnabled} aria-label={`Route jobs to ${account.profile}`} disabled={saving}
          onClick={() => void setEnabled(!policyEnabled)}
          className={cx("relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-45", policyEnabled ? "bg-emerald-500" : "bg-white/15")}
        >
          <span className={cx("absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white transition-transform", policyEnabled && "translate-x-4")} />
        </button>
      </div>

      <div>
        <p className="text-3xl font-semibold [font-stretch:80%]">{usd(account.effective_remaining_usd)}<span className="text-xs font-normal text-mute [font-stretch:100%]"> left of {usd(account.monthly_credit_usd, 0)}</span></p>
        <CreditCell account={account} className="mt-2 !h-2.5" />
      </div>

      <dl className="grid grid-cols-[1fr_auto] gap-y-1 text-xs text-mute">
        <dt>Spent this month</dt><dd className="text-ink">{usd(account.compute_spent_usd)}</dd>
        <dt>Held for running jobs</dt><dd className={account.in_flight_reserved_usd > 0 ? "text-amber-300" : "text-ink"}>{usd(account.in_flight_reserved_usd)}</dd>
        {account.billed_overage_usd > 0 && (<><dt>Billed overage</dt><dd className="text-rose-300">{usd(account.billed_overage_usd)}</dd></>)}
        <dt>Storage</dt><dd className="text-ink">{account.storage_gb.toFixed(1)} GB of {(account.storage_free_cap_gb / 1024).toFixed(0)} TiB free</dd>
      </dl>
      <div role="meter" aria-label={`${account.profile} storage used`} aria-valuemin={0} aria-valuemax={account.storage_free_cap_gb} aria-valuenow={account.storage_gb} className="-mt-1 h-1 overflow-hidden rounded-full bg-white/10">
        <div className={cx("h-full", storagePct > 90 ? "bg-rose-400" : storagePct > 75 ? "bg-amber-400" : "bg-cyan-400")} style={{ width: `${storagePct}%` }} />
      </div>

      <div className="text-xs">
        <p className="text-mute">Warm containers: <span className="text-ink">{warmCount(account)}</span></p>
        {warm.length > 0 && <p className="mt-1 flex flex-wrap gap-1">{warm.map((w, i) => <Pill key={i} tone="emerald">{w.name}{w.gpu ? `, ${w.gpu}` : ""}</Pill>)}</p>}
        {account.cooldown_until && account.cooldown_until * 1000 > Date.now() && <p className="mt-1 text-cyan-300">Cooling down until {new Date(account.cooldown_until * 1000).toLocaleTimeString()}</p>}
        {account.last_error && <p className="mt-1 break-words text-rose-300">{account.last_error}</p>}
      </div>

      <div className="mt-auto flex gap-1.5 border-t border-line pt-3">
        <select aria-label={`Engine to warm on ${account.profile}`} className="field min-w-0 !py-1.5 text-xs" value={engine} onChange={(e) => setEngine(e.target.value)}>
          {engines.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
        </select>
        <Button size="sm" busy={warming} disabled={!account.enabled} icon={<Flame className="h-3.5 w-3.5" />} onClick={() => void warmUp()}>Warm</Button>
      </div>
      <p className="text-[11px] text-faint">Updated {timeAgo(account.last_updated)}</p>
    </li>
  );
}

function PolicyPanel() {
  const { fleet, reloadFleet, toast } = useStudio();
  const [draft, setDraft] = useState<RoutingPolicy | null>(null);
  const [saving, setSaving] = useState(false);
  const [askOverage, setAskOverage] = useState(false);
  const saved = fleet?.policy;
  if (!saved) return <div className="panel p-4"><h2 className="text-lg font-semibold">Routing policy</h2><p className="hint mt-2">Waiting for fleet status.</p></div>;

  // The draft only holds edits to these fields; account switches are saved on their own cards.
  const policy: RoutingPolicy = draft ? { ...draft, account_enabled: saved.account_enabled } : saved;
  const edit = (p: Partial<RoutingPolicy>) => setDraft({ ...policy, ...p });
  const dirty = draft !== null && (["soft_warn_usd", "hard_stop_usd", "allow_overage", "prefer_warm_container"] as const).some((k) => draft[k] !== saved[k]);

  const save = async () => {
    setSaving(true);
    try {
      await api.savePolicy(policy);
      await reloadFleet();
      setDraft(null);
      toast("success", "Routing policy saved");
    } catch (e) {
      toast("error", "Policy not saved", errorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="panel space-y-5 p-4">
      <h2 className="text-lg font-semibold">Routing policy</h2>
      <div>
        <Slider label="Soft warning" value={policy.soft_warn_usd} min={0} max={30} step={0.5} format={(v) => `${usd(v)} spent`}
          onChange={(v) => edit({ soft_warn_usd: v, hard_stop_usd: Math.max(v, policy.hard_stop_usd) })} />
        <p className="hint mt-1">Past this spend an account is marked near cap, and others are preferred.</p>
      </div>
      <div>
        <Slider label="Hard stop" value={policy.hard_stop_usd} min={0} max={30} step={0.5} format={(v) => `${usd(v)} spent`}
          onChange={(v) => edit({ hard_stop_usd: v, soft_warn_usd: Math.min(v, policy.soft_warn_usd) })} />
        <p className="hint mt-1">No new jobs go to an account past this spend, keeping {usd(Math.max(0, 30 - policy.hard_stop_usd))} of its $30 as a margin.</p>
      </div>
      <Toggle label="Prefer a warm container" checked={policy.prefer_warm_container} onChange={(v) => edit({ prefer_warm_container: v })} hint="Send work where a GPU is already running to skip the cold start." />
      <div className={cx("rounded-lg border p-3", policy.allow_overage ? "border-rose-400/50 bg-rose-500/10" : "border-line")}>
        <div className="flex gap-2.5">
          <Lock className={cx("mt-0.5 h-4 w-4 shrink-0", policy.allow_overage ? "text-rose-300" : "text-faint")} aria-hidden />
          <div className="flex-1">
            <Toggle
              label="Allow paid overage"
              checked={policy.allow_overage}
              onChange={(v) => (v ? setAskOverage(true) : edit({ allow_overage: false }))}
              hint={policy.allow_overage ? "Unlocked: jobs may run past free credit and be billed to you." : "Locked off: Studio does not route jobs past an account's free credit."}
            />
          </div>
        </div>
      </div>
      <div className="flex gap-2">
        <Button variant="primary" disabled={!dirty} busy={saving} onClick={() => void save()}>Save policy</Button>
        {dirty && <Button variant="ghost" onClick={() => setDraft(null)}>Discard changes</Button>}
      </div>
      <Modal open={askOverage} onClose={() => setAskOverage(false)} title="Allow paid overage?">
        <p className="text-[13px] leading-relaxed">With overage allowed, Studio can keep running jobs after an account's free credit is gone. Modal bills that usage to the account's payment method.</p>
        <div className="mt-4 flex justify-end gap-2">
          <Button autoFocus onClick={() => setAskOverage(false)}>Keep it locked</Button>
          <Button variant="danger" onClick={() => { edit({ allow_overage: true }); setAskOverage(false); }}>Allow paid overage</Button>
        </div>
      </Modal>
    </div>
  );
}

const CELL: Record<CellState, { icon: typeof Check; cls: string; label: string }> = {
  ok: { icon: Check, cls: "bg-emerald-400/15 text-emerald-300", label: "Deployed" },
  warn: { icon: TriangleAlert, cls: "bg-amber-400/15 text-amber-300", label: "Needs attention" },
  missing: { icon: X, cls: "bg-rose-400/15 text-rose-300", label: "Not deployed" },
  unknown: { icon: HelpCircle, cls: "bg-white/5 text-faint", label: "No data" },
};

function ParityMatrix() {
  const { tab, fleet } = useStudio();
  const [data, setData] = useState<FleetParity | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [requested, setRequested] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setRequested(true);
    try {
      setData(await api.fleetParity());
      setError(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, []);

  // Parity queries every workspace, so wait until the tab is opened.
  useEffect(() => { if (tab === "fleet" && !requested) void load(); }, [tab, requested, load]);

  const cellFor = (profile: string, app: string) =>
    data?.accounts[profile] ? appCell(data.accounts[profile].apps, app) : { state: "unknown" as CellState, detail: "No data" };
  const countOf = (v: unknown) => (Array.isArray(v) ? v.length : v && typeof v === "object" ? Object.keys(v).length : null);
  const pendingAccounts = PROFILES.filter((profile) => {
    const snap = fleet?.accounts.find((a) => a.profile === profile);
    const ready = data?.accounts[profile]
      ? EXPECTED_APPS.filter((a) => cellFor(profile, a).state === "ok").length
      : EXPECTED_APPS.length;
    return ready < EXPECTED_APPS.length || (snap !== undefined && snap.effective_remaining_usd <= 0.5);
  });
  const pastRollover = new Date() >= new Date("2026-12-01T00:00:00Z");

  return (
    <div className="panel p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">Stack parity</h2>
          <p className="hint">All seven apps should be deployed on all four accounts, so any job can fail over anywhere.</p>
        </div>
        <Button size="sm" busy={loading} icon={<RefreshCw className="h-3.5 w-3.5" />} onClick={() => void load()}>Check again</Button>
      </div>
      {error && <Notice tone="rose" className="mb-3">Parity check failed. {error}</Notice>}
      {pendingAccounts.length > 0 && (
        <ul className="mb-3 grid gap-2 sm:grid-cols-2">
          {pendingAccounts.map((p) => {
            const ready = EXPECTED_APPS.filter((a) => cellFor(p, a).state === "ok").length;
            const known = Boolean(data?.accounts[p]);
            return (
              <li key={p}>
                <Notice tone={!known ? "neutral" : ready === EXPECTED_APPS.length ? "emerald" : "amber"}>
                  <strong>{p}</strong>: {known ? (ready === EXPECTED_APPS.length ? "7 of 7 apps deployed." : `${ready} of 7 apps deployed — ${pastRollover ? `ready to run uv run python scripts/deploy_all.py --profiles ${p}` : "deferred until Dec 1 credit reset ($0 free credit left)."}`) : "checking parity..."}
                </Notice>
              </li>
            );
          })}
        </ul>
      )}
      <div className="relative overflow-x-auto">
        <table className="w-full min-w-[34rem] border-separate border-spacing-1 text-xs">
          <thead>
            <tr>
              <th scope="col" className="text-left font-medium text-mute">App</th>
              {PROFILES.map((p) => <th key={p} scope="col" className="px-1 font-medium">{p}</th>)}
            </tr>
          </thead>
          <tbody>
            {EXPECTED_APPS.map((app) => (
              <tr key={app}>
                <th scope="row" className="whitespace-nowrap pr-2 text-left font-normal">{app}</th>
                {PROFILES.map((p) => {
                  const cell = cellFor(p, app);
                  const { icon: Icon, cls } = CELL[cell.state];
                  return (
                    <td key={p} title={`${app} on ${p}: ${cell.detail}`} className={cx("h-8 rounded-md text-center", cls)}>
                      <Icon className="mx-auto h-4 w-4" aria-hidden />
                      <span className="sr-only">{cell.detail}</span>
                    </td>
                  );
                })}
              </tr>
            ))}
            {data && (["volumes", "secrets", "storage_gb"] as const).map((key) => (
              <tr key={key}>
                <th scope="row" className="pr-2 text-left font-normal text-mute">{key === "storage_gb" ? "Storage" : key === "volumes" ? "Volumes" : "Secrets"}</th>
                {PROFILES.map((p) => {
                  const row = data.accounts[p];
                  const count = key === "storage_gb" ? null : countOf(row?.[key]);
                  const value = key === "storage_gb"
                    ? (typeof row?.storage_gb === "number" ? `${row.storage_gb.toFixed(1)} GB` : null)
                    : count === null ? null : String(count);
                  return <td key={p} className="text-center text-mute">{value ?? <Minus className="mx-auto h-3 w-3" aria-label="No data" />}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="mt-2 flex flex-wrap gap-3 text-[11px] text-mute">
        {Object.entries(CELL).map(([k, { icon: Icon, cls, label }]) => (
          <li key={k} className="flex items-center gap-1.5"><span className={cx("rounded p-0.5", cls)}><Icon className="h-3 w-3" aria-hidden /></span>{label}</li>
        ))}
      </ul>
    </div>
  );
}

function ModelGuide() {
  const { catalog, setTab } = useStudio();
  const chat = [
    { name: "Gemma 4 31B", gpu: catalog.chatModels["uncensored-creative"]?.gpu ?? "H100", bestFor: "Creative writing and describing images" },
    { name: "Qwen 3.6 MoE", gpu: catalog.chatModels["uncensored-coding"]?.gpu ?? "H100", bestFor: "Fast code writing and refactoring" },
    { name: "Qwen 3.8 27B", gpu: catalog.chatModels["uncensored-hard"]?.gpu ?? "H100", bestFor: "Math and hard multi-step reasoning" },
  ];
  const lanes: { goal: string; tab: Tab; open: string; engines: { name: string; gpu: string; bestFor: string }[] }[] = [
    { goal: "Talk or write code", tab: "chat", open: "Open Chat & Code", engines: chat },
    { goal: "Make a picture", tab: "image", open: "Open Image Studio", engines: catalog.imageEngines },
    { goal: "Change a picture", tab: "editor", open: "Open Image Editor", engines: catalog.editEngines },
    { goal: "Make a video", tab: "video", open: "Open Video Studio", engines: catalog.videoEngines },
  ];
  return (
    <div className="panel p-4">
      <h2 className="text-lg font-semibold">Which model should I use?</h2>
      <p className="hint">Start from what you want to do, then pick the line that matches.</p>
      <div className="mt-3 grid grid-cols-[minmax(0,1fr)] gap-3 md:grid-cols-2 xl:grid-cols-4">
        {lanes.map((lane) => (
          <div key={lane.goal} className="flex flex-col rounded-xl border border-line bg-canvas/60 p-3">
            <h3 className="mb-2 text-sm font-semibold">{lane.goal}</h3>
            <ul className="flex-1 space-y-2.5">
              {lane.engines.map((e) => (
                <li key={e.name} className="border-l-2 border-cyan-400/50 pl-2.5">
                  <p className="text-xs leading-relaxed">{e.bestFor}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-mute">{e.name} <Pill>{e.gpu}</Pill></p>
                </li>
              ))}
            </ul>
            <Button size="sm" className="mt-3 self-start" icon={<ArrowRight className="h-3.5 w-3.5" />} onClick={() => setTab(lane.tab)}>{lane.open}</Button>
          </div>
        ))}
      </div>
      <h3 className="mb-1 mt-4 text-sm font-semibold">Common questions</h3>
      <div className="grid gap-x-6 md:grid-cols-2">
        {catalog.guideCards.map((g) => (
          <details key={g.title} className="border-b border-line py-2">
            <summary className="cursor-pointer text-xs">{g.title}</summary>
            <p className="hint mt-1.5">{g.engine && <span className="text-ink">{g.engine}. </span>}{g.body}</p>
          </details>
        ))}
      </div>
    </div>
  );
}

export function FleetView() {
  const { fleet, setFleet, toast, live } = useStudio();
  const [refreshing, setRefreshing] = useState(false);
  const accounts = fleet ? [...fleet.accounts].sort((a, b) => PROFILES.indexOf(a.profile) - PROFILES.indexOf(b.profile)) : [];

  const refresh = async () => {
    setRefreshing(true);
    try {
      setFleet(await api.fleetRefresh());
      toast("success", "Credit and GPU status refreshed");
    } catch (e) {
      toast("error", "Refresh failed", errorText(e));
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="space-y-5">
      <ViewHeader
        title="Fleet & Credits"
        description={`Four accounts, one pool of free credit. ${live ? "Updating live." : "Live updates are reconnecting, so status is polled."}`}
        actions={<Button busy={refreshing} icon={<RefreshCw className="h-4 w-4" />} onClick={() => void refresh()}>Refresh</Button>}
      />
      {accounts.length ? (
        <ul className="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2 xl:grid-cols-4">{accounts.map((a) => <AccountCard key={a.profile} account={a} />)}</ul>
      ) : (
        <EmptyState icon={<RefreshCw className="h-7 w-7" />} title="No account status yet" body="Check that the backend is running and your Modal profiles are set up, then refresh." />
      )}
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 xl:grid-cols-[22rem_minmax(0,1fr)]">
        <PolicyPanel />
        <ParityMatrix />
      </div>
      <ModelGuide />
    </div>
  );
}
