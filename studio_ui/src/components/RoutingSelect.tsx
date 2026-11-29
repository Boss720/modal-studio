import { stateOf, usd } from "../lib/format";
import { useStudio } from "../state/store";
import { Field } from "./ui";

export const PROFILES = ["account-a", "account-b", "account-c", "account-d"];

/** "" means automatic routing (pin_account: null). */
export function RoutingSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { fleet } = useStudio();
  const accounts = fleet?.accounts ?? [];
  return (
    <Field
      label="Run on"
      tip="Automatic picks an account with enough credit, preferring one that already has a warm GPU, and moves to another if one runs out."
    >
      {(id) => (
        <select id={id} className="field" value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">Automatic (recommended)</option>
          {accounts.length
            ? accounts.map((a) => (
                <option key={a.profile} value={a.profile} disabled={!a.enabled}>
                  {a.profile}, {usd(a.effective_remaining_usd)} left{a.enabled ? "" : ", disabled"}
                  {a.enabled && a.state !== "healthy" ? `, ${stateOf(a).label.toLowerCase()}` : ""}
                </option>
              ))
            : PROFILES.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
      )}
    </Field>
  );
}
