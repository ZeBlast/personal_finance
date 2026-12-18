export interface Health {
  ok: boolean;
  database: boolean;
  version: string;
}

export type PlaidEnvironment = "fake" | "sandbox" | "production";

export interface Settings {
  syncCooldownMinutes: number;
  autoSyncIntervalMinutes: number;
  theme: "system" | "light" | "dark";
  currency: string;
  plaidEnvironment: PlaidEnvironment;
  plaidDaysRequested: number;
  autoBackupEnabled: boolean;
  backupsToKeep: number;
  /** The sidebar's pages in the user's order (paths); empty is the usual order. */
  navOrder: string[];
  navHidden: string[];
  /** Names you go by on bank descriptions: money to or from them is moving your own money. */
  ownNames: string[];
  /** The debt plan's extra monthly payment counted in the cash forecast (0: not counted). */
  debtExtraInForecastMinor: number;
  /** Hold back the rest of this month's spending caps in the cash forecast. */
  forecastHoldCaps: boolean;
  /** The income safe-to-spend counts up to (null: the next money coming in). */
  briefIncomeKey: string | null;
  /** The user said they saved the recovery key somewhere safe. */
  recoveryKeySaved: boolean;
  /** The user closed the first-run welcome. */
  welcomeDismissed: boolean;
  dashboardViewsAdded: boolean;
  /** Desktop notifications the user turned on. */
  reminders: { bills: boolean; signIn: boolean; budgets: boolean };
  /** Categories the safety net counts a month of (a parent includes its subcategories). */
  essentialCategoryIds: number[];
  /** Load map images from OpenFreeMap on the Places page (off: dots on a plain background). */
  mapTilesOnline: boolean;
  /** Look up street addresses without coordinates with Nominatim, when started. */
  geocodeEnabled: boolean;
  /** The Nominatim server asked. */
  geocodeServer: string;
  /** This copy's random tag, sent beside the app's name with address lookups (null until the first). */
  geocodeInstallId: string | null;
  /** When saved address answers were last all cleared. */
  geocodeResetAt: string | null;
  /** The Places map's colours. */
  mapTheme: "auto" | "light" | "dark";
  /** Local AI assistant toggle (off until enabled; talks only to a loopback server). */
  localLlmEnabled: boolean;
  /** Loopback URL for the local model server (127.0.0.1 / localhost). */
  localLlmUrl: string;
  /** Selected local model identifier. */
  localLlmModel: string;
  /** Include compact net worth and account overview in the local AI system prompt. */
  localLlmIncludeSummary: boolean;
}

export interface LocalModelDiscovery {
  reachable: boolean;
  models: string[];
  serverKind: "openai" | "ollama" | "unknown";
  error?: string;
}

/** A date range an assistant answer looked at ("last month": 2026-11-01 to 2026-11-30). */
export interface LocalLlmPeriod {
  from: string;
  to: string;
  label: string;
}

export interface LocalLlmChatResponse {
  reply: string;
  model: string;
  toolsUsed: string[];
  /** The date ranges behind the answer (missing from an older backend). */
  periods?: LocalLlmPeriod[];
  /** Charts the answer drew from the database (missing from an older backend). */
  charts?: AssistantChart[];
  /** Transaction tables the answer asked for. */
  tables?: AssistantTable[];
  /** A change the answer suggests; nothing is written until the user confirms it. */
  proposal?: AssistantProposal | null;
}

/** One transaction as the chat shows it; money out is negative, in minor units. */
export interface TxRow {
  id: number;
  date: string;
  merchant: string;
  account: string;
  category: string | null;
  amountMinor: number;
  currency: string;
  notes: string | null;
  transfer: boolean;
}

export interface AssistantTable {
  title: string;
  /** How many matched; `rows` holds the first of them. */
  total: number;
  rows: TxRow[];
}

export interface ProposalRow {
  key: string;
  before: TxRow | null;
  after: TxRow | null;
  /** Which fields change: category, merchant, notes, transfer, date, amount, account. */
  changed: string[];
}

export interface AssistantProposal {
  id: string;
  action: "update" | "delete" | "add";
  title: string;
  newCategory: string | null;
  rows: ProposalRow[];
  blocked: Array<{ key: string; row: TxRow | null; reason: string }>;
  /** Matching transactions already as asked, so left alone. */
  unchanged: number;
  /** The exact request (action, filter, set or transactions) as JSON, so a refinement starts from it. */
  request: string;
}

/** A chart in an assistant answer; values are in minor units (cents). */
export type AssistantChart =
  | {
      kind: "bars";
      title: string;
      period: LocalLlmPeriod;
      currency: string;
      rows: Array<{ label: string; valueMinor: number; color: string | null }>;
    }
  | {
      kind: "columns";
      title: string;
      period: LocalLlmPeriod;
      currency: string;
      series: Array<{ key: string; label: string }>;
      groups: Array<{ label: string; values: number[] }>;
    }
  | {
      kind: "line";
      title: string;
      period: LocalLlmPeriod;
      currency: string;
      points: Array<{ date: string; valueMinor: number }>;
    };

export interface PlaidStatus {
  environment: PlaidEnvironment;
  linkMode: "fake" | "plaid";
  credentialsSaved: { sandbox: boolean; production: boolean };
}

export interface LinkTokenResponse {
  linkToken: string;
  expiration: string;
  environment: PlaidEnvironment;
}

export interface Account {
  id: number;
  itemId: number | null;
  institutionName: string | null;
  connectionStatus: string | null;
  name: string;
  officialName: string | null;
  type: string;
  subtype: string | null;
  mask: string | null;
  currency: string;
  currentBalanceMinor: number | null;
  availableBalanceMinor: number | null;
  lastBalanceUpdateAt: string | null;
  source: string;
  isManual: boolean;
  /** Left out of balances, totals, charts, and lists by the user's choice. */
  hidden: boolean;
  /** Its money counts toward totals: false when hidden, and for store credit (gift card) accounts. */
  countsInTotals: boolean;
  color: string | null;
  creditLimitMinor: number | null;
  /** For a credit card: the day of the month its statement closes, when set. */
  statementClosingDay: number | null;
  /** For a credit card: the day of the month its payment is due, when set. */
  statementDueDay: number | null;
  /** For a connected account: when Plaid stopped reporting it, so its balance stopped updating. */
  noLongerSharedAt: string | null;
  /** The newest saved statement check, or null when there is none. */
  lastReconciled: {
    statementDate: string;
    status: "matched" | "unresolved";
    /** Statement minus the app's figure when the check was saved. */
    differenceMinor: number;
  } | null;
}

export interface SyncRun {
  id: number;
  itemId: number;
  institutionName: string;
  trigger: "launch" | "manual" | "interval";
  status: "running" | "success" | "error" | "offline" | "pending";
  startedAt: string;
  finishedAt: string | null;
  added: number;
  modified: number;
  removed: number;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface SyncResult {
  runs: SyncRun[];
  skipped: Array<{
    itemId: number;
    institutionName: string;
    reason: string;
    /** For `too_soon`: when it may sync again (each connection syncs at most every 5 minutes). */
    nextAllowedAt?: string;
  }>;
}

export interface SyncStatus {
  environment: PlaidEnvironment;
  syncing: boolean;
  cooldownMinutes: number;
  intervalMinutes: number;
  items: Array<{
    itemId: number;
    institutionName: string;
    connectionStatus: ItemStatus;
    lastSuccessfulSyncAt: string | null;
    launchSyncEligibleAt: string | null;
    nextAutoSyncAt: string | null;
    syncing: boolean;
    lastRun: SyncRun | null;
  }>;
}

/** How a refund of a split purchase is divided across the purchase's categories (cents, positive). */
export interface RefundAllocation {
  refundId: number;
  originalId: number;
  refundMinor: number;
  chosen: boolean;
  lines: Array<{
    categoryId: number | null;
    categoryName: string | null;
    spentMinor: number;
    refundedElsewhereMinor: number;
    leftMinor: number;
    thisMinor: number;
  }>;
}

export interface Transaction {
  id: number;
  accountId: number;
  accountName: string;
  accountColor: string | null;
  institutionName: string | null;
  date: string;
  authorizedDate: string | null;
  /** The raw description from the bank. */
  name: string;
  /** What is shown: the user's edit, else the bank's merchant, else the description. */
  merchant: string;
  merchantEdited: boolean;
  /** The merchant's own name; `merchant` shows its group's name when it is in a group. */
  merchantOriginal: string;
  merchantGroup: { id: number; name: string } | null;
  providerMerchant: string;
  /** Positive = money left the account; negative = money came in. */
  amountMinor: number;
  currency: string;
  pending: boolean;
  /** The bank's own category labels, kept for reference. */
  categoryPrimary: string | null;
  categoryDetailed: string | null;
  /** The category in use and how it was chosen. */
  category: {
    id: number;
    name: string;
    color: string | null;
    active: boolean;
    source: "manual" | "rule";
    ruleName: string | null;
  } | null;
  recipient: string | null;
  recipientSource: "plaid" | "parsed" | "manual" | null;
  providerRecipient: string | null;
  /** Who sent the money, for money coming in. */
  sender: string | null;
  senderSource: "plaid" | "parsed" | "manual" | null;
  providerSender: string | null;
  /** `manual` for a transaction entered by hand, which can be edited in full. */
  source: "plaid" | "manual";
  /** A transfer between the user's own accounts: neither income nor spending. */
  isTransfer: boolean;
  /** Who decided: `auto` (matched with the other side), `manual` (the user), `system`, or null. */
  transferSource: "auto" | "manual" | "system" | "category" | "mirror" | "instalment" | null;
  /**
   * The same purchase on another account (PayPal and the card that paid): `copy` when this row is
   * left out of totals, `counts` when this row counts and `with` is the copy.
   */
  mirror: {
    role: "copy" | "counts";
    source: "auto" | "manual";
    with: NonNullable<Transaction["transferWith"]>;
  } | null;
  /** A PayPal transaction older than every other connected account's history. */
  beforeOtherHistory: boolean;
  /** For a refund linked to the charge it gives back: that charge. */
  refundOf:
    | (NonNullable<Transaction["transferWith"]> & {
        amountMinor: number;
        /** `auto` (found by the app) or `manual` (linked by the user). */
        source: "auto" | "manual";
      })
    | null;
  /** For a charge: how much linked refunds have given back (cents, positive). */
  refundedMinor: number;
  /** For a repayment of a purchase paid in instalments: that purchase. */
  instalmentOfId: number | null;
  /** For a purchase paid in instalments: the plan and what linked repayments have paid. */
  instalmentPlan: { instalments: number; paidMinor: number; repaymentCount: number } | null;
  /** The parts it is split into across categories (empty when not split). */
  splits: Array<{
    id: number;
    categoryId: number | null;
    categoryName: string | null;
    categoryColor: string | null;
    /** Same sign as the transaction: positive is money out. */
    amountMinor: number;
    note: string | null;
  }>;
  /** False when the parts no longer add up to the amount (it then counts whole). */
  splitValid: boolean;
  /** For an automatic match, the other side of the transfer. */
  /** The app added this as the other side of a transfer linked by hand to this account. */
  createdForTransfer: boolean;
  transferWith: {
    id: number;
    accountName: string;
    institutionName: string | null;
    accountType: string;
    date: string;
    transactionDate: string;
    merchant: string;
  } | null;
  /** `credit`, `loan`, `depository`, ... of this transaction's account. */
  accountType: string;
  paymentChannel: string | null;
  /** Whether it was bought online: the user's call if there is one, else the bank's channel. */
  online: boolean;
  /** True when the user set `online` by hand. */
  onlineEdited: boolean;
  /** What the bank's channel says: true online, false in store, null when it does not say. */
  providerOnline: boolean | null;
  /** For a purchase: whether the best card was used, and its estimated cashback (never part of a balance). */
  cashback?: {
    status: "best" | "card" | "missed";
    cashbackMinor: number;
    rateBps: number;
    bestRateBps: number;
    bestCard: string | null;
    online: boolean;
  } | null;
  /** What the bank and Plaid sent beyond the basics; every part may be null or empty. */
  details: TransactionDetails;
  notes: string | null;
}

export interface Category {
  id: number;
  name: string;
  parentId: number | null;
  color: string | null;
  active: boolean;
  /** How money coming in under it counts: taxable income, a refund, or the usual rules (null). */
  incomeTreatment: "income" | "refund" | "transfer" | null;
  transactionCount: number;
  ruleCount: number;
}

export type RuleField = "merchant" | "name" | "recipient" | "sender" | "plaid_category";
export type RuleOperator = "equals" | "contains" | "starts_with" | "same_merchant";
export type RuleDirection = "in" | "out";

export interface Rule {
  id: number;
  name: string;
  field: RuleField;
  operator: RuleOperator;
  matchValue: string;
  /** `in` (money coming in), `out` (money going out), or null for either. */
  direction: RuleDirection | null;
  /** `YYYY-MM-DD`: the rule ignores transactions dated before this day; null covers every date. */
  appliesFrom: string | null;
  categoryId: number;
  categoryName: string;
  categoryActive: boolean;
  priority: number;
  enabled: boolean;
}

/** A rule as saved, with the batch its save recorded (null when nothing moved). */
export interface SavedRule extends Rule {
  batchId: number | null;
  changeCount: number;
}

export interface RuleChange {
  id: number;
  date: string;
  merchant: string;
  amountMinor: number;
  from: string | null;
  to: string | null;
}

export interface RulePreview {
  matchCount: number;
  sample: Array<{ id: number; date: string; merchant: string; amountMinor: number }>;
  /** With a category: how many transactions saving the rule would really change. */
  changeCount?: number;
  /** One page of those changes, newest first. */
  changes?: RuleChange[];
  /** The change to spending in each category (transfers and income left out), largest first. */
  totals?: Array<{
    categoryId: number | null;
    name: string | null;
    changeMinor: number;
    count: number;
  }>;
  /** Matches whose category was chosen by hand, which rules never change. */
  manualCount?: number;
}

/** A saved set of category changes made by a rule, which can be undone. */
export interface ChangeBatch {
  id: number;
  kind: "rule_saved" | "rules_applied";
  label: string;
  ruleId: number | null;
  changeCount: number;
  createdAt: string;
  undoneAt: string | null;
}

export interface BatchUndoResult {
  restored: number;
  kept: Array<{
    id: number;
    date: string;
    merchant: string;
    category: string | null;
    reason?: string;
  }>;
}

export interface ApplyResult {
  examined: number;
  changed: number;
}

/** `txdate` is the transaction date (when it was made); `date` is the posted date. */
export type TransactionSort =
  | "txdate_desc"
  | "txdate_asc"
  | "date_desc"
  | "date_asc"
  | "amount_asc"
  | "amount_desc"
  | "merchant_asc"
  | "merchant_desc";

export interface TransactionPage {
  items: Transaction[];
  total: number;
  page: number;
  pageSize: number;
}

export interface CreditLimitEntry {
  id: number;
  limitMinor: number;
  currency: string;
  effectiveDate: string;
  source: "plaid" | "manual";
  note: string | null;
  changeMinor: number | null;
  changePercent: number | null;
}

export interface CreditLimitHistory {
  current: { limitMinor: number; effectiveDate: string; source: string } | null;
  entries: CreditLimitEntry[];
}

export type ItemStatus = "active" | "login_required" | "error";

export interface PlaidItem {
  id: number;
  institutionId: string | null;
  institutionName: string;
  /** The institution's logo (an image data URL), when it has been looked up. */
  logo: string | null;
  environment: PlaidEnvironment;
  status: ItemStatus;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  daysRequested: number;
  lastSuccessfulSyncAt: string | null;
  createdAt: string;
  /** Belongs to the real app (this is a development copy): read-only here. */
  borrowed: boolean;
  accounts: Account[];
}

export interface ExchangeResult {
  item: PlaidItem;
  warning?: string;
  duplicateOfItemId?: number;
}

export interface FakeInstitution {
  id: string;
  name: string;
  accountCount: number;
}

export interface TransactionDetails {
  /** The time of day (ISO 8601), when the bank reports one. */
  datetime: string | null;
  authorizedDatetime: string | null;
  /** The bank's own wording, before cleanup. */
  originalDescription: string | null;
  location: {
    address: string | null;
    city: string | null;
    region: string | null;
    postalCode: string | null;
    country: string | null;
    lat: number | null;
    lon: number | null;
    storeNumber: string | null;
  } | null;
  merchant: {
    entityId: string | null;
    categoryCode: string | null;
    logoUrl: string | null;
    website: string | null;
  } | null;
  /** VERY_HIGH, HIGH, MEDIUM, LOW, or UNKNOWN. */
  categoryConfidence: string | null;
  payment: {
    method: string | null;
    processor: string | null;
    reference: string | null;
    reason: string | null;
    byOrderOf: string | null;
    ppdId: string | null;
  } | null;
  counterparties: Array<{
    name: string;
    type: string;
    entityId: string | null;
    website: string | null;
    logoUrl: string | null;
    confidenceLevel: string | null;
  }>;
}
