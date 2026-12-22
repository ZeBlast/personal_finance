import { useCallback, useState } from "react";
import { useApi } from "../../hooks/useApi";
import type { Scenario } from "../../types/planning";
import { Select } from "../common/Select";
import { inputClass } from "../common/styles";

const KEY = "pf.whatIfScenario";

function remembered(): string {
  try {
    return sessionStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
}

/**
 * The saved scenario chosen to compare with, shared by the year ahead, the long-range outlook and
 * the What if page so moving between them keeps it (for this visit only). "" is none. A scenario
 * that was deleted no longer counts as chosen.
 */
export function useChosenScenario(): {
  scenarios: Scenario[];
  loading: boolean;
  chosen: Scenario | null;
  choose: (id: string) => void;
  reload: () => void;
} {
  const list = useApi<Scenario[]>("/forecast/scenarios");
  const [id, setId] = useState(remembered);
  const choose = useCallback((next: string) => {
    setId(next);
    try {
      if (next) sessionStorage.setItem(KEY, next);
      else sessionStorage.removeItem(KEY);
    } catch {
      // Storage can be off; the choice then lasts until the page changes.
    }
  }, []);
  const scenarios = list.data ?? [];
  return {
    scenarios,
    loading: list.loading,
    chosen: scenarios.find((s) => String(s.id) === id) ?? null,
    choose,
    reload: list.reload,
  };
}

/** A "Compare with" dropdown of the saved scenarios. */
export function ScenarioPicker({
  scenarios,
  chosen,
  onChoose,
  label = "Compare with",
}: {
  scenarios: Scenario[];
  chosen: Scenario | null;
  onChoose: (id: string) => void;
  label?: string;
}) {
  return (
    <label className="block text-xs text-slate-500 dark:text-slate-400">
      {label}
      <Select
        value={chosen ? String(chosen.id) : ""}
        onChange={(e) => onChoose(e.target.value)}
        className={inputClass}
      >
        <option value="">
          {scenarios.length === 0 ? "No saved scenarios yet" : "Nothing (as you are)"}
        </option>
        {scenarios.map((s) => (
          <option key={s.id} value={String(s.id)}>
            {s.name}
          </option>
        ))}
      </Select>
    </label>
  );
}
