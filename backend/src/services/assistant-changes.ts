import { randomUUID } from "node:crypto";
import type { AppDb } from "../db/client.js";
import { isRealDate } from "../utils/dates.js";
import { AppError } from "../utils/errors.js";
import { listAccounts } from "./account.service.js";
import { parseMoney } from "./assistant-calc.js";
import { resolveSelection, toRow } from "./assistant-select.js";
import type { AssistantProposal, ProposalBlocked, ProposalRow, TxRow } from "./assistant-types.js";
import { createCategory, deleteCategory, listCategories } from "./category.service.js";
import {
  createManualTransaction,
  deleteManualTransaction,
  updateAnyTransaction,
  type ManualTransactionInput,
  type ManualTransactionPatch,
} from "./manual-transaction.service.js";
import { getTransaction, type TransactionDto } from "./transaction.service.js";

/**
 * Changes the assistant suggests to transactions. A suggestion is worked out by running the real
 * edits inside a database transaction that is then rolled back, so the preview is exactly what
 * Confirm would do, and a row the app refuses shows the app's own reason. Nothing is written until
 * `applyProposal`, which is all or nothing and remembers how to undo itself. Kept in memory: a
 * suggestion, and its undo, last as long as the app is open.
 */

const MAX_ADDED = 50;
/** Suggestions kept; older ones are long since replaced. */
const MAX_KEPT = 50;

type Status = "pending" | "applied" | "cancelled" | "replaced" | "undone";

interface Plan {
  action: AssistantProposal["action"];
  /** Update and delete: the transactions, by id. */
  ids: number[];
  patch: ManualTransactionPatch;
  /** Add: the transactions to enter. */
  inputs: ManualTransactionInput[];
  /** A category to create first; the patch's or inputs' category then becomes it. */
  newCategory: string | null;
}

type UndoStep =
  | { kind: "update"; before: TransactionDto }
  | { kind: "delete"; before: TransactionDto }
  | { kind: "add"; id: number };

interface Stored {
  proposal: AssistantProposal;
  plan: Plan;
  status: Status;
  undo: { steps: UndoStep[]; createdCategoryId: number | null } | null;
}

const proposals = new Map<string, Stored>();

export function resetProposalsForTests(): void {
  proposals.clear();
}

/** Thrown to roll a preview back. */
class Rollback extends Error {}

const asObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : "The app could not make this change.";

function accountIdByName(db: AppDb, value: unknown): number {
  const name = String(value ?? "")
    .trim()
    .toLowerCase();
  const all = listAccounts(db, undefined, true);
  const found = all.find((a) => a.name.toLowerCase() === name);
  if (!found) {
    throw new Error(
      `No account "${String(value ?? "")}". Accounts: ${all.map((a) => a.name).join(", ")}.`,
    );
  }
  return found.id;
}

/** A category by name: its id, null for "Uncategorized", or a name to create on Confirm. */
function categoryByName(
  db: AppDb,
  value: unknown,
): { categoryId: number | null } | { create: string } {
  if (value === null || String(value).trim().toLowerCase() === "uncategorized") {
    return { categoryId: null };
  }
  const name = String(value ?? "").trim();
  if (!name) throw new Error(`"category" must be a category name.`);
  const found = listCategories(db, true).find((c) => c.name.toLowerCase() === name.toLowerCase());
  if (!found) return { create: name.slice(0, 60) };
  if (!found.active) throw new Error(`The category "${found.name}" is archived. Restore it first.`);
  return { categoryId: found.id };
}

function centsOf(value: unknown, field: string): number {
  const n = parseMoney(value);
  if (n === null || n <= 0) throw new Error(`"${field}" must be a positive amount in dollars.`);
  return Math.round(n * 100);
}

function dateOf(value: unknown, field: string): string {
  if (typeof value === "string" && isRealDate(value)) return value;
  throw new Error(`"${field}" must be a date written YYYY-MM-DD.`);
}

function readPatch(
  db: AppDb,
  raw: unknown,
): { patch: ManualTransactionPatch; newCategory: string | null } {
  const set = asObject(raw);
  const patch: ManualTransactionPatch = {};
  let newCategory: string | null = null;
  if (set.category !== undefined) {
    const c = categoryByName(db, set.category);
    if ("create" in c) newCategory = c.create;
    else patch.categoryId = c.categoryId;
  }
  if (set.merchant !== undefined)
    patch.merchant = set.merchant === null ? null : String(set.merchant);
  if (set.notes !== undefined) patch.notes = set.notes === null ? null : String(set.notes);
  if (set.is_transfer !== undefined) patch.isTransfer = Boolean(set.is_transfer);
  if (set.date !== undefined) patch.date = dateOf(set.date, "date");
  if (set.amount !== undefined) patch.amountMinor = centsOf(set.amount, "amount");
  if (set.direction !== undefined) {
    if (set.direction !== "in" && set.direction !== "out") {
      throw new Error(`"direction" must be "in" or "out".`);
    }
    patch.direction = set.direction;
  }
  if (set.account !== undefined) patch.accountId = accountIdByName(db, set.account);
  if (Object.keys(patch).length === 0 && newCategory === null) {
    throw new Error(
      `Say what to change in "set": category, merchant, notes, is_transfer, date, amount, direction or account.`,
    );
  }
  return { patch, newCategory };
}

function readInputs(
  db: AppDb,
  raw: unknown,
): { inputs: ManualTransactionInput[]; newCategory: string | null } {
  const list = Array.isArray(raw) ? raw : [];
  if (list.length === 0) throw new Error(`Give "transactions" to add.`);
  if (list.length > MAX_ADDED) throw new Error(`Add at most ${MAX_ADDED} transactions at a time.`);
  let newCategory: string | null = null;
  const inputs = list.map((item): ManualTransactionInput => {
    const t = asObject(item);
    if (t.direction !== "in" && t.direction !== "out") {
      throw new Error(`Each added transaction needs "direction": "in" or "out".`);
    }
    const input: ManualTransactionInput = {
      accountId: accountIdByName(db, t.account),
      date: dateOf(t.date, "date"),
      merchant: String(t.merchant ?? "").trim(),
      amountMinor: centsOf(t.amount, "amount"),
      direction: t.direction,
      notes: typeof t.notes === "string" ? t.notes : null,
    };
    if (t.category !== undefined) {
      const c = categoryByName(db, t.category);
      if ("create" in c) {
        if (newCategory !== null && newCategory.toLowerCase() !== c.create.toLowerCase()) {
          throw new Error("Added transactions can create only one new category at a time.");
        }
        newCategory = c.create;
        input.categoryId = NEW_CATEGORY;
      } else input.categoryId = c.categoryId;
    }
    return input;
  });
  return { inputs, newCategory };
}

/** Stands for the category a change creates, until it exists. */
const NEW_CATEGORY = -1;

function withCategory<T extends { categoryId?: number | null | undefined }>(
  value: T,
  created: number | null,
): T {
  return value.categoryId === NEW_CATEGORY ? { ...value, categoryId: created } : value;
}

/** Why a transaction cannot be deleted here, or null. */
function deleteBlocker(t: TransactionDto): string | null {
  const linked =
    t.splits.length > 0 ||
    t.transferWith !== null ||
    t.mirror !== null ||
    t.refundOf !== null ||
    t.refundedMinor > 0 ||
    t.instalmentOfId !== null ||
    t.instalmentPlan !== null;
  return linked
    ? "It is split or linked to another transaction; delete it from Activity instead."
    : null;
}

/** Applies one part of a plan. Returns the transaction's id afterwards (null once deleted). */
function applyItem(
  db: AppDb,
  plan: Plan,
  item: number | ManualTransactionInput,
  created: number | null,
  now: string,
): number | null {
  if (typeof item !== "number")
    return createManualTransaction(db, withCategory(item, created), now).id;
  if (plan.action === "delete") {
    const blocker = deleteBlocker(getTransaction(db, item));
    if (blocker) throw new Error(blocker);
    deleteManualTransaction(db, item, now);
    return null;
  }
  const patch = plan.newCategory === null ? plan.patch : { ...plan.patch, categoryId: created };
  updateAnyTransaction(db, item, patch, now);
  return item;
}

function changedFields(before: TxRow | null, after: TxRow | null): string[] {
  if (!before || !after) return [];
  const fields: Array<[string, keyof TxRow]> = [
    ["category", "category"],
    ["merchant", "merchant"],
    ["notes", "notes"],
    ["transfer", "transfer"],
    ["date", "date"],
    ["amount", "amountMinor"],
    ["account", "account"],
  ];
  return fields.filter(([, k]) => before[k] !== after[k]).map(([name]) => name);
}

const keyOf = (item: number | ManualTransactionInput, index: number): string =>
  typeof item === "number" ? String(item) : `new-${index}`;

/** A row for an added transaction the app refused, so the preview can still name it. */
const addedRow = (input: ManualTransactionInput): TxRow => ({
  id: 0,
  date: input.date,
  merchant: input.merchant,
  account: "",
  category: null,
  amountMinor: input.direction === "out" ? -input.amountMinor : input.amountMinor,
  currency: "",
  notes: input.notes ?? null,
  transfer: false,
});

/** Runs the plan and rolls it back, reporting what each row would become. */
function preview(db: AppDb, plan: Plan, now: string) {
  const rows: ProposalRow[] = [];
  const blocked: ProposalBlocked[] = [];
  let unchanged = 0;
  const items: Array<number | ManualTransactionInput> =
    plan.action === "add" ? plan.inputs : plan.ids;
  try {
    db.transaction((txRaw) => {
      const tx = txRaw as unknown as AppDb;
      const created =
        plan.newCategory === null ? null : createCategory(tx, { name: plan.newCategory }).id;
      items.forEach((item, index) => {
        const key = keyOf(item, index);
        const before = typeof item === "number" ? toRow(getTransaction(tx, item)) : null;
        try {
          let id: number | null = null;
          txRaw.transaction((inner) => {
            id = applyItem(inner as unknown as AppDb, plan, item, created, now);
          });
          const after = id === null ? null : toRow(getTransaction(tx, id));
          const changed = changedFields(before, after);
          if (plan.action === "update" && changed.length === 0) unchanged += 1;
          else
            rows.push({ key, before, after: after && { ...after, id: before?.id ?? 0 }, changed });
        } catch (error) {
          blocked.push({
            key,
            row: before ?? (typeof item === "number" ? null : addedRow(item)),
            reason: reasonOf(error),
          });
        }
      });
      throw new Rollback();
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
  return { rows, blocked, unchanged };
}

function titleOf(plan: Plan, rows: number): string {
  const n = `${rows} transaction${rows === 1 ? "" : "s"}`;
  if (plan.action === "delete") return `Delete ${n}`;
  if (plan.action === "add") return `Add ${n}`;
  return `Change ${n}`;
}

/**
 * Works out a change the model described and keeps it as a suggestion; older suggestions still
 * waiting are replaced. Throws for a change it cannot read, so the model can correct it.
 */
export function proposeChange(
  db: AppDb,
  args: Record<string, unknown>,
  now = new Date().toISOString(),
): AssistantProposal {
  const action = args.action;
  if (action !== "update" && action !== "delete" && action !== "add") {
    throw new Error(`"action" must be update, delete or add.`);
  }
  let plan: Plan;
  if (action === "add") {
    const { inputs, newCategory } = readInputs(db, args.transactions);
    plan = { action, ids: [], patch: {}, inputs, newCategory };
  } else {
    const { patch, newCategory } =
      action === "update" ? readPatch(db, args.set) : { patch: {}, newCategory: null };
    const ids = resolveSelection(db, args.filter).map((t) => t.id);
    if (ids.length === 0) throw new Error("No transactions match that filter.");
    plan = { action, ids, patch, inputs: [], newCategory };
  }
  const { rows, blocked, unchanged } = preview(db, plan, now);
  const proposal: AssistantProposal = {
    id: randomUUID(),
    action,
    title: titleOf(plan, rows.length),
    newCategory: plan.newCategory,
    rows,
    blocked,
    unchanged,
    request: JSON.stringify(
      action === "add"
        ? { action, transactions: args.transactions }
        : { action, filter: args.filter, ...(action === "update" ? { set: args.set } : {}) },
    ),
  };
  for (const stored of proposals.values()) {
    if (stored.status === "pending") stored.status = "replaced";
  }
  proposals.set(proposal.id, { proposal, plan, status: "pending", undo: null });
  while (proposals.size > MAX_KEPT) proposals.delete(proposals.keys().next().value!);
  return proposal;
}

function stored(id: string): Stored {
  const found = proposals.get(id);
  if (!found) throw new AppError(404, "not_found", "That suggestion is no longer available.");
  return found;
}

const STATE_MESSAGES: Record<Status, string> = {
  pending: "This suggestion has not been confirmed.",
  applied: "This change was already made.",
  cancelled: "This suggestion was cancelled.",
  replaced: "A newer suggestion replaced this one.",
  undone: "This change was already undone.",
};

function requireStatus(s: Stored, status: Status): void {
  if (s.status !== status) throw new AppError(409, "wrong_state", STATE_MESSAGES[s.status]);
}

/** Makes the change for every row except those left out, all or nothing. */
export function applyProposal(
  db: AppDb,
  id: string,
  exclude: readonly string[],
  now = new Date().toISOString(),
): { changed: number } {
  const s = stored(id);
  requireStatus(s, "pending");
  const left = new Set(exclude);
  const keys = new Set(s.proposal.rows.map((r) => r.key).filter((k) => !left.has(k)));
  if (keys.size === 0) {
    throw new AppError(400, "nothing_chosen", "Choose at least one transaction to change.");
  }
  const items: Array<number | ManualTransactionInput> =
    s.plan.action === "add" ? s.plan.inputs : s.plan.ids;
  let undo: NonNullable<Stored["undo"]>;
  try {
    undo = db.transaction((txRaw) => {
      const tx = txRaw as unknown as AppDb;
      const created =
        s.plan.newCategory === null ? null : createCategory(tx, { name: s.plan.newCategory }).id;
      const steps: UndoStep[] = [];
      items.forEach((item, index) => {
        if (!keys.has(keyOf(item, index))) return;
        const before = typeof item === "number" ? getTransaction(tx, item) : null;
        const after = applyItem(tx, s.plan, item, created, now);
        if (before === null) steps.push({ kind: "add", id: after! });
        else steps.push({ kind: s.plan.action === "delete" ? "delete" : "update", before });
      });
      return { steps, createdCategoryId: created };
    });
  } catch (error) {
    throw new AppError(409, "change_failed", `Nothing was changed: ${reasonOf(error)}`);
  }
  s.status = "applied";
  s.undo = undo;
  return { changed: keys.size };
}

export function cancelProposal(id: string): void {
  const s = stored(id);
  requireStatus(s, "pending");
  s.status = "cancelled";
}

/** The fields of `before` that the change touched, as an edit that puts them back. */
function restorePatch(before: TransactionDto, patch: ManualTransactionPatch, newCategory: boolean) {
  const back: ManualTransactionPatch = {};
  if (patch.categoryId !== undefined || newCategory) {
    back.categoryId = before.category?.source === "manual" ? before.category.id : null;
  }
  if (patch.merchant !== undefined)
    back.merchant = before.merchantEdited ? before.merchantOriginal : null;
  if (patch.notes !== undefined) back.notes = before.notes;
  if (patch.isTransfer !== undefined) {
    back.isTransfer = before.transferSource === "manual" ? before.isTransfer : null;
  }
  if (patch.date !== undefined) back.date = before.date;
  if (patch.amountMinor !== undefined || patch.direction !== undefined) {
    back.amountMinor = Math.abs(before.amountMinor);
    back.direction = before.amountMinor > 0 ? "out" : "in";
  }
  if (patch.accountId !== undefined) back.accountId = before.accountId;
  return back;
}

/** Enters a deleted transaction again, as it was (under a new id). */
function reenter(db: AppDb, before: TransactionDto, now: string): void {
  createManualTransaction(
    db,
    {
      accountId: before.accountId,
      date: before.date,
      merchant: before.merchantEdited
        ? before.merchantOriginal
        : before.providerMerchant || before.merchant,
      description: before.name,
      amountMinor: Math.abs(before.amountMinor),
      direction: before.amountMinor > 0 ? "out" : "in",
      categoryId: before.category?.source === "manual" ? before.category.id : null,
      recipient: before.recipientSource === "manual" ? before.recipient : null,
      sender: before.senderSource === "manual" ? before.sender : null,
      notes: before.notes,
      pending: before.pending,
      isTransfer: before.isTransfer,
    },
    now,
  );
}

/** Puts back what an applied change did, all or nothing. */
export function undoProposal(
  db: AppDb,
  id: string,
  now = new Date().toISOString(),
): { changed: number } {
  const s = stored(id);
  requireStatus(s, "applied");
  const undo = s.undo!;
  try {
    db.transaction((txRaw) => {
      const tx = txRaw as unknown as AppDb;
      for (const step of [...undo.steps].reverse()) {
        if (step.kind === "add") deleteManualTransaction(tx, step.id, now);
        else if (step.kind === "delete") reenter(tx, step.before, now);
        else {
          updateAnyTransaction(
            tx,
            step.before.id,
            restorePatch(step.before, s.plan.patch, s.plan.newCategory !== null),
            now,
          );
        }
      }
      if (undo.createdCategoryId !== null) deleteCategory(tx, undo.createdCategoryId);
    });
  } catch (error) {
    throw new AppError(409, "undo_failed", `Nothing was undone: ${reasonOf(error)}`);
  }
  s.status = "undone";
  return { changed: undo.steps.length };
}
