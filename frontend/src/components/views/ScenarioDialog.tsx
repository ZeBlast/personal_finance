import { useState } from "react";
import { api, errorMessage } from "../../api/client";
import { useApi } from "../../hooks/useApi";
import { CADENCE_LABEL } from "../../lib/insights";
import { loanPayment, parseRateToBps, termText } from "../../lib/loan";
import { formatMinor, parseMoneyToMinor } from "../../lib/money";
import { describeAdjustment, forecastedSeries, unmatchedNote } from "../../lib/scenarios";
import type { Goal } from "../../pages/GoalsPage";
import type { Account } from "../../types/api";
import type { PlannedItem } from "../../types/calendar";
import type { RecurringReport, RecurringSeries } from "../../types/insights";
import type { CardBill, Scenario, ScenarioAdjustment, ScenarioCadence } from "../../types/planning";
import { ActionMenu } from "../common/ActionMenu";
import { ConfirmDialog, Modal } from "../common/Modal";
import { Select } from "../common/Select";
import { buttonClass, inputClass, primaryClass } from "../common/styles";

type Kind = ScenarioAdjustment["kind"];

const KIND_LABEL: Record<Kind, string> = {
  one_off: "A one-off amount",
  recurring: "A new regular amount",
  change_series: "Change or stop a regular payment",
  goal: "A different goal contribution",
  loan: "A new loan",
};

interface Draft {
  id: number | null;
  name: string;
  adjustments: ScenarioAdjustment[];
  skipped: number;
}

export interface ScenarioPickers {
  series: RecurringSeries[];
  planned: PlannedItem[];
  goals: Goal[];
  names: {
    series: Map<string, string>;
    planned: Map<number, string>;
    goals: Map<number, string>;
  };
}

/**
 * The payments, planned items and goals a change can point at, and their names for describing
 * changes. The payments are the same detected series the forecast uses (paychecks included).
 * Nothing loads until `enabled`.
 */
export function useScenarioPickers(enabled: boolean): ScenarioPickers {
  const series = useApi<RecurringReport>(enabled ? "/insights/recurring" : null).data?.series;
  const plannedItems = useApi<PlannedItem[]>(enabled ? "/planned" : null).data;
  const goalList = useApi<Goal[]>(enabled ? "/goals" : null).data;
  const accounts = useApi<Account[]>(enabled ? "/accounts" : null).data;
  const bills = useApi<CardBill[]>(enabled ? "/bills" : null).data;
  const active = (series ?? []).filter((s) => s.status === "active" && !s.dismissed);
  const planned = plannedItems ?? [];
  const goals = goalList ?? [];
  return {
    // The forecast skips some detected payments, so a change to one would do nothing: not offered.
    series: forecastedSeries(
      active,
      planned.map((p) => p.merchant),
      accounts ?? [],
      bills ?? [],
    ),
    planned,
    goals,
    names: {
      series: new Map(active.map((s) => [s.key, s.merchant])),
      planned: new Map(planned.map((p) => [p.id, p.merchant])),
      goals: new Map(goals.map((g) => [g.id, g.name])),
    },
  };
}

/**
 * The saved what-ifs: make, rename, change and delete them. A scenario is only a list of changes
 * kept by name; the forecast tries them out on its own copy, so nothing here touches your real data.
 */
export function ScenarioDialog({
  scenarios,
  currency,
  today,
  days,
  unmatched,
  pickers,
  onChanged,
  onClose,
}: {
  scenarios: Scenario[];
  pickers: ScenarioPickers;
  currency: string;
  today: string;
  /** The forecast window, for saying which changes match nothing in it. */
  days: number;
  /** For the scenario being compared: the changes that matched nothing, as saved. */
  unmatched: { scenarioId: number; adjustments: ScenarioAdjustment[] } | null;
  /** After any save or delete; `savedId` is the scenario just saved (none after a delete). */
  onChanged: (savedId?: number) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [deleting, setDeleting] = useState<Scenario | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { names } = pickers;

  async function save(): Promise<void> {
    if (!draft) return;
    setBusy(true);
    setError(null);
    try {
      const body = JSON.stringify({ name: draft.name.trim(), adjustments: draft.adjustments });
      const saved =
        draft.id === null
          ? await api<Scenario>("/forecast/scenarios", { method: "POST", body })
          : await api<Scenario>(`/forecast/scenarios/${draft.id}`, { method: "PUT", body });
      setDraft(null);
      onChanged(saved.id);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove(s: Scenario): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await api(`/forecast/scenarios/${s.id}`, { method: "DELETE" });
      setDeleting(null);
      onChanged();
    } catch (e) {
      setError(errorMessage(e));
      setDeleting(null);
    } finally {
      setBusy(false);
    }
  }

  if (draft) {
    // A note belongs to the change itself, not its place in the list: a row removed or edited since
    // the last save no longer has one.
    const missed =
      unmatched && draft.id === unmatched.scenarioId
        ? new Set(unmatched.adjustments.map((a) => JSON.stringify(a)))
        : new Set<string>();
    return (
      <Modal
        title={draft.id === null ? "New scenario" : "Edit scenario"}
        onClose={() => setDraft(null)}
        wide
        dismissible={false}
      >
        <div className="space-y-3 text-sm">
          <label className="block">
            Name
            <input
              className={inputClass}
              value={draft.name}
              maxLength={80}
              placeholder="For example: Rent goes up"
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          {draft.skipped > 0 && (
            <p role="status" className="text-xs text-amber-700 dark:text-amber-400">
              {draft.skipped === 1
                ? "One saved change couldn't be read, so it isn't shown here. Saving drops it."
                : `${draft.skipped} saved changes couldn't be read, so they aren't shown here. Saving drops them.`}
            </p>
          )}
          <ul className="space-y-1">
            {draft.adjustments.map((a, i) => (
              <li
                key={i}
                className="flex items-start justify-between gap-2 rounded border border-slate-200 px-2 py-1 dark:border-slate-700"
              >
                <span>
                  {describeAdjustment(a, currency, names)}
                  {missed.has(JSON.stringify(a)) && (
                    <span className="block text-xs text-amber-700 dark:text-amber-400">
                      {unmatchedNote(a, today, days)}
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  className="shrink-0 text-xs text-brand-600 hover:underline dark:text-brand-400"
                  onClick={() =>
                    setDraft({ ...draft, adjustments: draft.adjustments.filter((_, j) => j !== i) })
                  }
                >
                  Remove
                </button>
              </li>
            ))}
            {draft.adjustments.length === 0 && (
              <li className="text-slate-500 dark:text-slate-400">No changes yet.</li>
            )}
          </ul>
          <AddChange
            currency={currency}
            today={today}
            pickers={pickers}
            room={50 - draft.adjustments.length}
            onAdd={(...a) => setDraft({ ...draft, adjustments: [...draft.adjustments, ...a] })}
          />
          <p className="text-xs text-slate-500 dark:text-slate-400">
            A scenario only changes what you see in the forecasts (cash forecast, year ahead,
            long-range and What if). It doesn&apos;t change your transactions, plans or goals, or
            how much is held back for spending caps.
          </p>
          {error && (
            <p role="alert" className="text-red-600">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" className={buttonClass} onClick={() => setDraft(null)}>
              Cancel
            </button>
            <button
              type="button"
              className={primaryClass}
              disabled={busy || draft.name.trim() === ""}
              onClick={() => void save()}
            >
              {busy ? "Saving..." : "Save scenario"}
            </button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="Scenarios" onClose={onClose} wide>
      <div className="space-y-3 text-sm">
        <p className="text-slate-600 dark:text-slate-300">
          Try a change on the forecast without touching your real plans, like dropping a
          subscription, a bigger rent or a new loan.
        </p>
        <ul className="space-y-1">
          {scenarios.map((s) => (
            <li
              key={s.id}
              className="flex items-center justify-between gap-2 rounded border border-slate-200 px-3 py-2 dark:border-slate-700"
            >
              <span>
                <span className="font-medium">{s.name}</span>{" "}
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  {s.adjustments.length} change{s.adjustments.length === 1 ? "" : "s"}
                </span>
                {s.skipped > 0 && (
                  <span className="block text-xs text-amber-700 dark:text-amber-400">
                    Some saved changes couldn&apos;t be read.
                  </span>
                )}
              </span>
              <span className="flex items-center gap-2">
                <button
                  type="button"
                  className={buttonClass}
                  onClick={() =>
                    setDraft({
                      id: s.id,
                      name: s.name,
                      adjustments: s.adjustments,
                      skipped: s.skipped,
                    })
                  }
                >
                  Edit
                </button>
                <ActionMenu
                  label={`More for ${s.name}`}
                  items={[{ label: "Delete", danger: true, onSelect: () => setDeleting(s) }]}
                />
              </span>
            </li>
          ))}
          {scenarios.length === 0 && (
            <li className="text-slate-500 dark:text-slate-400">No scenarios yet.</li>
          )}
        </ul>
        {error && (
          <p role="alert" className="text-red-600">
            {error}
          </p>
        )}
        <div className="flex justify-between gap-2">
          <button
            type="button"
            className={primaryClass}
            onClick={() => setDraft({ id: null, name: "", adjustments: [], skipped: 0 })}
          >
            New scenario
          </button>
          <button type="button" className={buttonClass} onClick={onClose}>
            Done
          </button>
        </div>
      </div>
      {deleting && (
        <ConfirmDialog
          title="Delete this scenario?"
          message={`“${deleting.name}” will be removed. Your real plans are not affected.`}
          confirmLabel="Delete"
          danger
          busy={busy}
          onConfirm={() => void remove(deleting)}
          onCancel={() => setDeleting(null)}
        />
      )}
    </Modal>
  );
}

/** The small form that adds one change to the scenario being edited. */
function AddChange({
  currency,
  today,
  pickers,
  room,
  onAdd,
}: {
  currency: string;
  today: string;
  pickers: ScenarioPickers;
  /** How many more changes the scenario takes. */
  room: number;
  /** One change, or two for a loan with a down payment. */
  onAdd: (...a: ScenarioAdjustment[]) => void;
}) {
  const { series, planned, goals } = pickers;
  const [kind, setKind] = useState<Kind>("one_off");
  const [label, setLabel] = useState("");
  const [direction, setDirection] = useState<"out" | "in">("out");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(today);
  const [endDate, setEndDate] = useState("");
  const [cadence, setCadence] = useState<ScenarioCadence>("monthly");
  const [target, setTarget] = useState("");
  const [goalId, setGoalId] = useState("");
  const [goalDay, setGoalDay] = useState("1");
  const [rate, setRate] = useState("");
  const [years, setYears] = useState("5");
  const [down, setDown] = useState("");
  const [intoCash, setIntoCash] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  function add(): void {
    setProblem(null);
    const minor = parseMoneyToMinor(amount, currency);
    const signed = minor === null ? null : direction === "out" ? -minor : minor;
    let built: ScenarioAdjustment;
    const extra: ScenarioAdjustment[] = [];
    if (kind === "loan") {
      if (label.trim() === "") return setProblem("Give this loan a name.");
      if (minor === null) return setProblem("Enter how much you'd borrow.");
      const aprBps = parseRateToBps(rate);
      if (aprBps === null) return setProblem("Enter the yearly rate as a percent, like 6.5.");
      const termMonths = Math.round(Number(years) * 12);
      if (!Number.isFinite(termMonths) || termMonths < 1 || termMonths > 480)
        return setProblem("Enter a length from 1 month (0.1 years) to 40 years.");
      if (!date) return setProblem("Pick the day of the first payment.");
      const downMinor = down.trim() === "" ? null : parseMoneyToMinor(down, currency);
      if (down.trim() !== "" && downMinor === null)
        return setProblem("Enter a down payment above zero, or leave it blank.");
      if (downMinor !== null && room < 2)
        return setProblem("There's no room for a down payment too. Remove a change first.");
      built = {
        kind,
        label: label.trim(),
        amountMinor: minor,
        aprBps,
        termMonths,
        firstPaymentDate: date,
        intoCash,
      };
      if (downMinor !== null) {
        extra.push({
          kind: "one_off",
          label: `${label.trim()} down payment`,
          date: monthBefore(date),
          amountMinor: -downMinor,
        });
      }
    } else if (kind === "one_off" || kind === "recurring") {
      if (label.trim() === "") return setProblem("Give this change a name.");
      if (signed === null) return setProblem("Enter an amount above zero.");
      if (!date) return setProblem("Pick a day.");
      built =
        kind === "one_off"
          ? { kind, label: label.trim(), date, amountMinor: signed }
          : {
              kind,
              label: label.trim(),
              amountMinor: signed,
              cadence,
              startDate: date,
              endDate: endDate || null,
            };
      if (built.kind === "recurring" && built.endDate !== null && built.endDate < date)
        return setProblem("The end day is before the start.");
    } else if (kind === "change_series") {
      if (!target) return setProblem("Pick a payment.");
      if (!date) return setProblem("Pick a day.");
      if (amount.trim() !== "" && minor === null) return setProblem("Enter an amount above zero.");
      built = {
        kind,
        target: target.startsWith("p:")
          ? { plannedId: Number(target.slice(2)) }
          : { seriesKey: target.slice(2) },
        fromDate: date,
        amountMinor: minor,
      };
    } else {
      if (!goalId) return setProblem("Pick a goal.");
      const dayNumber = Number(goalDay);
      if (minor === null && amount.trim() !== "") return setProblem("Enter an amount above zero.");
      if (!Number.isInteger(dayNumber) || dayNumber < 1 || dayNumber > 28)
        return setProblem("Pick a day of the month from 1 to 28.");
      built = {
        kind,
        goalId: Number(goalId),
        forecast: minor === null ? null : { monthlyMinor: minor, day: dayNumber },
      };
    }
    onAdd(built, ...extra);
    setLabel("");
    setAmount("");
    setEndDate("");
    setDown("");
  }

  const stopping = (kind === "change_series" || kind === "goal") && amount.trim() === "";
  return (
    <fieldset className="space-y-2 rounded border border-dashed border-slate-300 p-3 dark:border-slate-600">
      <legend className="px-1 text-xs font-medium text-slate-500 dark:text-slate-400">
        Add a change
      </legend>
      <label className="block">
        What kind of change
        <Select
          value={kind}
          onChange={(e) => setKind(e.target.value as Kind)}
          className={inputClass}
        >
          {(Object.keys(KIND_LABEL) as Kind[]).map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </Select>
      </label>
      <div className="grid gap-2 sm:grid-cols-2">
        {kind === "loan" && (
          <label className="block sm:col-span-2">
            Name
            <input
              className={inputClass}
              value={label}
              maxLength={80}
              placeholder="For example: Car loan"
              onChange={(e) => setLabel(e.target.value)}
            />
          </label>
        )}
        {(kind === "one_off" || kind === "recurring") && (
          <>
            <label className="block">
              Name
              <input
                className={inputClass}
                value={label}
                maxLength={80}
                onChange={(e) => setLabel(e.target.value)}
              />
            </label>
            <label className="block">
              Money
              <Select
                value={direction}
                onChange={(e) => setDirection(e.target.value as "out" | "in")}
                className={inputClass}
              >
                <option value="out">Going out</option>
                <option value="in">Coming in</option>
              </Select>
            </label>
          </>
        )}
        {kind === "change_series" && (
          <label className="block sm:col-span-2">
            Which payment
            <Select
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              className={inputClass}
            >
              <option value="">Choose one</option>
              {series.map((s) => (
                <option key={s.key} value={`s:${s.key}`}>
                  {s.merchant}, {s.direction === "in" ? "coming in" : "going out"}, usually{" "}
                  {formatMinor(s.typicalAmountMinor, currency)}
                </option>
              ))}
              {planned.map((p) => (
                <option key={p.id} value={`p:${p.id}`}>
                  {p.merchant} (expected), {p.direction === "in" ? "coming in" : "going out"},{" "}
                  {formatMinor(p.amountMinor, currency)}
                </option>
              ))}
            </Select>
          </label>
        )}
        {kind === "goal" && (
          <>
            <label className="block">
              Which goal
              <Select
                value={goalId}
                onChange={(e) => setGoalId(e.target.value)}
                className={inputClass}
              >
                <option value="">Choose one</option>
                {goals.map((g) => (
                  <option key={g.id} value={String(g.id)}>
                    {g.name}
                  </option>
                ))}
              </Select>
            </label>
            <label className="block">
              Day of the month
              <input
                className={inputClass}
                inputMode="numeric"
                value={goalDay}
                onChange={(e) => setGoalDay(e.target.value)}
              />
            </label>
          </>
        )}
        <label className="block">
          {kind === "goal"
            ? "Set aside each month"
            : kind === "change_series"
              ? "New amount"
              : kind === "loan"
                ? "Amount borrowed"
                : "Amount"}
          <input
            className={inputClass}
            inputMode="decimal"
            value={amount}
            placeholder={stopping ? "Leave blank to stop" : "0.00"}
            onChange={(e) => setAmount(e.target.value)}
          />
        </label>
        {kind !== "goal" && (
          <label className="block">
            {kind === "one_off"
              ? "On"
              : kind === "recurring"
                ? "Starting"
                : kind === "loan"
                  ? "First payment"
                  : "From"}
            <input
              type="date"
              className={inputClass}
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </label>
        )}
        {kind === "recurring" && (
          <>
            <label className="block">
              How often
              <Select
                value={cadence}
                onChange={(e) => setCadence(e.target.value as ScenarioCadence)}
                className={inputClass}
              >
                {(Object.keys(CADENCE_LABEL) as ScenarioCadence[]).map((c) => (
                  <option key={c} value={c}>
                    {CADENCE_LABEL[c]}
                  </option>
                ))}
              </Select>
            </label>
            <label className="block">
              Until (optional)
              <input
                type="date"
                className={inputClass}
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
              />
            </label>
          </>
        )}
      </div>
      {kind === "loan" && (
        <LoanFields
          currency={currency}
          amount={amount}
          rate={rate}
          years={years}
          down={down}
          intoCash={intoCash}
          onRate={setRate}
          onYears={setYears}
          onDown={setDown}
          onIntoCash={setIntoCash}
        />
      )}
      {problem && (
        <p role="alert" className="text-xs text-red-600">
          {problem}
        </p>
      )}
      <button type="button" className={buttonClass} disabled={room < 1} onClick={add}>
        Add this change
      </button>
    </fieldset>
  );
}

/** The day a month before `date` (the same day, or that month's last), where a down payment goes. Pure. */
export function monthBefore(date: string): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) - 1;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

/** A loan's rate, length, down payment and where the money goes, with the payment they come to. */
function LoanFields({
  currency,
  amount,
  rate,
  years,
  down,
  intoCash,
  onRate,
  onYears,
  onDown,
  onIntoCash,
}: {
  currency: string;
  amount: string;
  rate: string;
  years: string;
  down: string;
  intoCash: boolean;
  onRate: (v: string) => void;
  onYears: (v: string) => void;
  onDown: (v: string) => void;
  onIntoCash: (v: boolean) => void;
}) {
  const minor = parseMoneyToMinor(amount, currency);
  const bps = parseRateToBps(rate);
  const months = Math.round(Number(years) * 12);
  const ready = minor !== null && bps !== null && Number.isFinite(months) && months >= 1;
  return (
    <div className="space-y-2">
      <div className="grid gap-2 sm:grid-cols-3">
        <label className="block">
          Rate (% a year)
          <input
            className={inputClass}
            inputMode="decimal"
            value={rate}
            placeholder="6.5"
            onChange={(e) => onRate(e.target.value)}
          />
        </label>
        <label className="block">
          Length (years)
          <input
            className={inputClass}
            inputMode="decimal"
            value={years}
            onChange={(e) => onYears(e.target.value)}
          />
        </label>
        <label className="block">
          Down payment (optional)
          <input
            className={inputClass}
            inputMode="decimal"
            value={down}
            placeholder="0.00"
            onChange={(e) => onDown(e.target.value)}
          />
        </label>
      </div>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={intoCash} onChange={(e) => onIntoCash(e.target.checked)} />
        The money comes into my bank account (a personal loan, not one paid to a seller)
      </label>
      <p role="status" className="text-xs text-slate-500 dark:text-slate-400">
        {ready
          ? `About ${formatMinor(loanPayment(minor, bps, months), currency)} a month for ${termText(months)}. A down payment goes out a month before the first payment.`
          : "Enter the amount, rate and length to see the monthly payment."}
      </p>
    </div>
  );
}
