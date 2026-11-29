import { useEffect, useState } from "react";
import { api } from "../api";
import { errorText, useStudio } from "../state/store";
import type { KillMode } from "../types";
import { PROFILES } from "./RoutingSelect";
import { Button, Modal, Notice } from "./ui";

export function KillSwitchModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { fleet, reloadFleet, toast } = useStudio();
  const names = fleet?.accounts.length ? fleet.accounts.map((a) => a.profile) : PROFILES;
  const [excluded, setExcluded] = useState<string[]>([]);
  const [confirmHard, setConfirmHard] = useState(false);
  const [busy, setBusy] = useState<KillMode | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Every opening starts from the safe default: all accounts, hard stop locked.
  useEffect(() => {
    if (open) { setExcluded([]); setConfirmHard(false); setError(null); }
  }, [open]);

  const chosen = names.filter((p) => !excluded.includes(p));
  const scope = excluded.length ? chosen.join(", ") : "all accounts";

  const run = async (mode: KillMode) => {
    setBusy(mode);
    setError(null);
    try {
      await api.kill({
        mode,
        profiles: excluded.length ? chosen : undefined,
        confirm_hard_stop: mode === "hard_apps" && confirmHard,
      });
      toast(
        mode === "hard_apps" ? "warning" : "success",
        mode === "hard_apps" ? "Deployed apps stopped" : "Warm containers stopped",
        mode === "hard_apps" ? `Redeploy before using ${scope} again.` : `Apps on ${scope} stay deployed.`,
      );
      void reloadFleet();
      onClose();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Stop GPUs">
      <fieldset className="mb-4">
        <legend className="label mb-2">Accounts to stop</legend>
        <div className="flex flex-wrap gap-2">
          {names.map((p) => (
            <label key={p} className="flex cursor-pointer items-center gap-2 rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs">
              <input
                type="checkbox"
                className="accent-cyan-400"
                checked={!excluded.includes(p)}
                onChange={(e) => setExcluded((x) => (e.target.checked ? x.filter((y) => y !== p) : [...x, p]))}
              />
              {p}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="rounded-xl border border-emerald-400/30 bg-emerald-400/[0.06] p-4">
        <h3 className="text-sm font-semibold">Stop warm containers</h3>
        <p className="hint mt-1">
          Ends running GPUs so they stop billing. Apps stay deployed and start again on your next request. Jobs in progress are interrupted.
        </p>
        <Button autoFocus variant="primary" className="mt-3" busy={busy === "soft_containers"} disabled={!chosen.length || busy !== null} onClick={() => void run("soft_containers")}>
          Stop warm containers
        </Button>
      </div>

      <div className="mt-3 rounded-xl border border-rose-400/30 bg-rose-500/[0.06] p-4">
        <h3 className="text-sm font-semibold text-rose-200">Emergency stop deployed apps</h3>
        <p className="hint mt-1">
          Takes the apps on the chosen accounts offline, including chat endpoints used by external tools. Nothing works there until you redeploy.
        </p>
        <label className="mt-3 flex cursor-pointer items-start gap-2 text-xs">
          <input type="checkbox" className="mt-0.5 accent-rose-500" checked={confirmHard} onChange={(e) => setConfirmHard(e.target.checked)} />
          I understand that I will have to redeploy these apps.
        </label>
        <Button variant="danger" className="mt-3" busy={busy === "hard_apps"} disabled={!confirmHard || !chosen.length || busy !== null} onClick={() => void run("hard_apps")}>
          Emergency stop apps
        </Button>
      </div>

      {error && <Notice tone="rose" className="mt-3">Stop failed, so GPUs may still be running: {error}</Notice>}
    </Modal>
  );
}
