import { api } from "../../api/client";
import { formatMinor, parseMoneyToMinor } from "../../lib/money";
import type { PaymentPlan } from "../../types/planning";
import { inputClass } from "../common/styles";

export type PlanKind = PaymentPlan["kind"];

/** A plan as the form holds it: the kind, and the set amount as typed. Pure. */
export function planDraft(plan: PaymentPlan): { kind: PlanKind; fixed: string } {
  return {
    kind: plan.kind,
    fixed: plan.fixedMinor === null ? "" : (plan.fixedMinor / 100).toFixed(2),
  };
}

/** The plan the form describes, or what to fix. Pure. */
export function parsePlanDraft(
  draft: { kind: PlanKind; fixed: string },
  currency: string,
): PaymentPlan | { error: string } {
  if (draft.kind !== "fixed") return { kind: draft.kind, fixedMinor: null };
  const fixedMinor = parseMoneyToMinor(draft.fixed, currency);
  if (fixedMinor === null) return { error: "Enter the amount you pay each month, such as 200.00." };
  return { kind: "fixed", fixedMinor };
}

/** Saves how a card is paid each month. */
export async function savePaymentPlan(accountId: number, plan: PaymentPlan): Promise<void> {
  await api(`/accounts/${accountId}/payment-plan`, {
    method: "PUT",
    body: JSON.stringify(plan),
  });
}

const CHOICES: Array<{ kind: PlanKind; label: string }> = [
  { kind: "full", label: "The full statement" },
  { kind: "minimum", label: "The minimum" },
  { kind: "fixed", label: "A set amount" },
];

/**
 * How a card is paid each month: the full statement, the minimum, or a set amount. The cash
 * forecast and the debt payoff plan both follow it.
 */
export function PaymentPlanFields({
  draft,
  onChange,
  minimumMinor,
  minimumEstimated,
  currency,
}: {
  draft: { kind: PlanKind; fixed: string };
  onChange: (draft: { kind: PlanKind; fixed: string }) => void;
  minimumMinor: number;
  minimumEstimated: boolean;
  currency: string;
}) {
  const minimum = formatMinor(minimumMinor, currency);
  return (
    <fieldset className="space-y-1">
      <legend className="font-medium">Each month you pay</legend>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {CHOICES.map((c) => (
          <label key={c.kind} className="inline-flex items-center gap-1">
            <input
              type="radio"
              checked={draft.kind === c.kind}
              onChange={() => onChange({ ...draft, kind: c.kind })}
            />
            {c.label}
          </label>
        ))}
        {draft.kind === "fixed" && (
          <input
            aria-label="Amount paid each month"
            inputMode="decimal"
            value={draft.fixed}
            placeholder="200.00"
            onChange={(e) => onChange({ ...draft, fixed: e.target.value })}
            className={`${inputClass} w-28`}
          />
        )}
      </div>
      <p className="text-xs text-slate-500">
        {draft.kind === "full"
          ? "No interest and nothing left to pay off: the forecast takes each statement in full."
          : `The forecast takes ${
              draft.kind === "minimum" ? "the minimum" : "this amount (at least the minimum)"
            } each due day, and the debt plan pays it down the same way. Minimum: ${minimum}${
              minimumEstimated ? " (estimated)" : ""
            }.`}
      </p>
    </fieldset>
  );
}
