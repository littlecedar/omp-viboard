export const EVENT_TYPE = "omp-viboard";
export const EVENT_VERSION = 1;
export const MAX_TITLE = 120;
export const MAX_MESSAGE = 20_000;
/** Whole `viboard_read` output ceiling; past it the transcript keeps 1/3 head and 2/3 newest tail. */
export const MAX_READ_CHARS = 12_000;
/** Compact-mode `viboard_read` ceiling: small-context sessions spill sooner while still saving the full transcript. */
export const COMPACT_READ_CHARS = 4_000;
/** Room for omission markers and their joining newlines inside the read ceiling. */
const READ_MARKER_ALLOWANCE = 480;
export const MAX_HTML = 20_000;
export const MAX_SLUG = 64;
/** Child plans one split may create; the side turn is asked for 2..this many. */
export const MAX_PLAN_PARTS = 6;
/** Questions one propose may ask; the form is tabbed and each question takes its own block. */
export const MAX_PLAN_QUERIES = 6;
/** One plan question is a one-line prompt; longer text belongs in the plan itself. */
export const MAX_QUERY_LENGTH = 500;
/** One typed answer; caps the combined refine reply comfortably under MAX_MESSAGE. */
export const MAX_QUERY_ANSWER = 1_000;
/** Refine feedback typed beside the answers on a query form. */
export const MAX_QUERY_FEEDBACK = 4_000;
/** Parent form field name a QUESTION thread is linked to. */
export const MAX_QUESTION_FIELD = 200;
/** Human label for the linked field, used to find it again after a rename. */
export const MAX_QUESTION_LABEL = 2_000;
/** Backfilled field answer read from a closed QUESTION thread's accepted close. */
export const MAX_QUESTION_ANSWER = 4_000;
/** Proposed answer carried by a QUESTION close request; fits the escaped close form under MAX_HTML. */
export const MAX_PROPOSED_ANSWER = 2_000;
/** Clarification text the operator sends when keeping a QUESTION thread open. */
export const MAX_CLARIFY = 4_000;
/** Cap on a run id a cost event may name; registry ids are short, so anything long is corrupt. */
export const MAX_RUN_ID = 200;
/** Budget ceilings and the warning band; all caps enforce together and `0` means unset. */
export const BUDGET_WARN_RATIO = 0.8;
export const MAX_BUDGET_TOKENS = 1_000_000_000_000;
export const MAX_BUDGET_COST = 1_000_000;
export const MAX_BUDGET_SECONDS = 604_800;
/** Speaker label of the budget notice rows. */
export const BUDGET_LABEL = "Budget";
/** Cross-factory budget snapshot seam: main publishes, workers read synchronously. */
export const BUDGET_GLOBAL_KEY = Symbol.for("omp-viboard.budget");
/** Cross-factory run-id → task-tag attribution seam: main publishes, workers read synchronously. */
export const TODO_TASK_GLOBAL_KEY = Symbol.for("omp-viboard.todo-task");
export const BUDGET_CHANNEL = "omp-viboard:budget";
export const BUDGET_QUERY = "omp-viboard:budget-query";
/** Speaker label of the compaction notice rows; they mark the session and never speak for a side. */
export const COMPACTION_LABEL = "Compaction";
/** Speaker label of the context-control notice rows; a mark on the request, never a side's words. */
export const CONTEXT_LABEL = "Context";
/** Speaker label of the host advisor's note rows; they never speak for a side either. */
export const ADVISOR_LABEL = "Advisor";
/** Speaker label of the decision model call rows; records only, never a side's words. */
export const DECISION_LABEL = "Decision";
/** The model calls that can record a Decision row. */
export const DECISION_CALLS = ["await", "telegraphic", "plan-offer", "plan-split", "split"] as const;
export type DecisionCall = (typeof DECISION_CALLS)[number];
export const MAX_DECISION_TEXT = 400;
export const PLAN_URL = new RegExp(`^local://[A-Za-z0-9_-]{1,${MAX_SLUG}}-plan\\.md$`);

const DECISION_CALLS_SET: ReadonlySet<string> = new Set(DECISION_CALLS);

export function isDecisionCall(value: unknown): value is DecisionCall {
  return typeof value === "string" && DECISION_CALLS_SET.has(value);
}

export type Author = "director" | "operator" | "advisor" | "decision";
/** A row that marks the session or records an operator gesture; it never speaks for a side. */
export type NoticeKind = "compaction" | "update" | "review" | "gate" | "error" | "budget";
export type ThreadKind = "topic" | "plan" | "question" | "irc" | "oversight" | "todo";
/** A QUESTION thread's link back to the parent field it was opened to generate an answer for. */
export interface QuestionLink {
  parentId: string;
  field: string;
  label: string;
}
export type TodoActorSource = "operator-editor" | "prose" | "operator-command" | "operator-retention";
export type PlanStage = "drafting" | "review" | "approved";

export const PLAN_DECISIONS = ["execute", "refine", "save"] as const;
export type PlanDecision = (typeof PLAN_DECISIONS)[number];

/** A `compact` decision a pre-three-choice build stored; replayed to its stage, never offered. */
const LEGACY_PLAN_DECISION = "compact";

export function isPlanDecision(value: unknown): value is PlanDecision {
  return typeof value === "string" && (PLAN_DECISIONS as readonly string[]).includes(value);
}

export interface PlanMeta {
  path: string;
}

export interface Message {
  author: Author;
  text: string;
  at: number;
  html?: string;
  choice?: "plan";
  /** A propose's open questions; their form's answers arrive as a refine pass. */
  query?: string[];
  data?: Record<string, unknown>;
  /** Speaker override: IRC rows (`<agent> #1`, `Main`) and the `Compaction`/`Advisor` marker rows; topic/plan rows leave it unset. */
  label?: string;
  /** Decision rows only: which model call recorded this row; replayed for plan-offer markers. */
  call?: DecisionCall;
  notice?: NoticeKind;
  /** Runtime-only: the form's answer is queued, not yet delivered; never persisted or replayed. */
  answered?: boolean;
  /** Board-authored close request: the only form whose `close` answer closes the thread. */
  closeRequest?: true;
  /** QUESTION close request: the proposed field answer the operator accepts or rejects. */
  proposedAnswer?: string;
  /** Board-authored Operator prompt (empty-field QUESTION discuss); never an operator answer. */
  automated?: true;
}

export interface Thread {
  id: string;
  title: string;
  status: "open" | "closed";
  createdAt: number;
  messages: Message[];
  kind: ThreadKind;
  planPath?: string;
  planStage?: PlanStage;
  /** IRC threads mirror one subagent and carry its registry id; they never come from session entries. */
  agentId?: string;
  /** IRC threads carry the worker's session name (the run id); title builder prepends it. */
  agentName?: string;
  /** IRC threads carry the worker's agent definition label (`task`, `sonic`), shown after the session name. */
  agentType?: string;
  /** A QUESTION thread's parent field link; absent on every other kind. */
  questionLink?: QuestionLink;
  /** A QUESTION thread's accepted proposed answer, durable in its close event and read for backfill. */
  closeAnswer?: string;
  /** When an explicit close or split closed the thread; absent while open and on legacy rows. */
  closedAt?: number;
  /** `ctrl+t` muted this thread's automatic update countdown and deadline reminders. */
  deadlineMuted?: true;
  /** Timestamp of the operator's last `ctrl+t` unmute; it keeps a settled director-last thread's
   *  countdown on until an explicit mute clears it or the thread closes. */
  deadlineUnmutedAt?: number;
  /** Per-thread budget; absent means none. `anchorAt` is runtime-only accrual start. */
  budget?: ThreadBudget;
}

export type BudgetMeasure = "tokens" | "cost" | "seconds";
export type BudgetLevel = "ok" | "warn" | "exhausted";
export interface BudgetCaps {
  tokens: number | null;
  cost: number | null;
  seconds: number | null;
}
export interface ThreadBudget extends BudgetCaps {
  /** Accumulated active wallclock checkpointed in the transcript. */
  elapsedMs: number;
  /** Epoch ms accrual started; absent while paused or closed. Runtime-only. */
  anchorAt?: number;
}
export interface ThreadSpend {
  tokens: number;
  cost: number;
}
export interface BudgetSnapshotEntry {
  budget: ThreadBudget | null;
  spend: ThreadSpend;
  level: BudgetLevel;
  exhausted: boolean;
  remaining: { tokens: number | null; cost: number | null; seconds: number | null };
  at: number;
}
export type BudgetSnapshot = Record<string, BudgetSnapshotEntry>;
export type CostEventSource = "director" | "task" | "spawn";
export type CostSource = CostEventSource | "legacy";

export interface BoardState {
  seq: number;
  threads: Map<string, Thread>;
  /** Thread id → settled spend accrued for it; live runs are added by the caller. */
  spend: Map<string, ThreadSpend>;
  /** Run id → settled spend and its source, for Oversight's detached ledger. */
  runs: Map<string, ThreadSpend & { source: CostSource }>;
  /** Stable task tag → tag-keyed task budget (todo-task-budget events). */
  taskBudgets: Map<string, ThreadBudget>;
  /** Stable task tag → checkpointed active wallclock milliseconds (todo-task-time events). */
  taskTime: Map<string, number>;
  /** Canonical task content → completion timestamp (todo-completion events). */
  taskCompletedAt: Map<string, number>;
}

export interface OpenEvent {
  v: 1;
  kind: "open";
  id: string;
  title: string;
  text: string;
  html?: string;
  plan?: PlanMeta;
  at: number;
}

export interface PostEvent {
  v: 1;
  kind: "post";
  id: string;
  text: string;
  html?: string;
  /** Speaker label for a notice row that is not the director's own words (`Compaction`). */
  label?: string;
  notice?: NoticeKind;
  /** Board-authored close request form; only the operator's `close` answer closes the thread. */
  closeRequest?: true;
  /** QUESTION close request: the proposed field answer, valid only on a question close request. */
  proposedAnswer?: string;
  at: number;
}

export interface ReplyEvent {
  v: 1;
  kind: "reply";
  id: string;
  text: string;
  data?: Record<string, unknown>;
  notice?: NoticeKind;
  /** Durable board-authored Operator prompt; valid only on a QUESTION with no `data`/`notice`. */
  automated?: true;
  at: number;
}

/** One advisor row: the host's notes on a turn, appended as neither side's speech. */
export interface AdvisorEvent {
  v: 1;
  kind: "advisor";
  id: string;
  text: string;
  at: number;
}

/** One decision row: a model call's verdict or score, recorded as neither side's speech. */
export interface DecisionEvent {
  v: 1;
  kind: "decision";
  id: string;
  text: string;
  call: DecisionCall;
  at: number;
}

export interface CloseEvent {
  v: 1;
  kind: "close";
  id: string;
  /** A QUESTION thread's accepted proposed answer; absent on every other close. */
  closeAnswer?: string;
  at: number;
}

/** Opens a QUESTION thread linked to one parent form field. */
export interface QuestionEvent {
  v: 1;
  kind: "question";
  id: string;
  title: string;
  parentId: string;
  field: string;
  label: string;
  at: number;
}

export interface ProposeEvent {
  v: 1;
  kind: "propose";
  id: string;
  path: string;
  text: string;
  html: string;
  query?: string[];
  at: number;
}

/** A topic promoted in place: same id and history, now drafting a plan at `plan.path`. */
export interface PromoteEvent {
  v: 1;
  kind: "promote";
  id: string;
  plan: PlanMeta;
  at: number;
}

/** One recalled queued row: the conversation message it removes, named by its stamp and text. */
export interface RecallEvent {
  v: 1;
  kind: "recall";
  id: string;
  rowAt: number;
  text: string;
  at: number;
}

/** One child plan a split creates: its id, title, plan file, and the scope row it opens on. */
export interface SplitPart {
  id: string;
  title: string;
  path: string;
  scope: string;
}

export interface SplitEvent {
  v: 1;
  kind: "split";
  id: string;
  parts: SplitPart[];
  at: number;
}

export interface CreateEvent {
  v: 1;
  kind: "create";
  id: string;
  title: string;
  plan?: PlanMeta;
  /** The permanent Oversight thread: pinned first and never closable. */
  oversight?: true;
  at: number;
}

/**
 * Settled spend of one subagent run, folded into its thread's sum. Written once when the run
 * finishes: a thread's card outlives neither the session nor the registry entry for that run.
 */
export interface CostEvent {
  v: 1;
  kind: "cost";
  id: string;
  runId: string;
  cost: number;
  /** Billable tokens for the same delta; absent on legacy events. */
  tokens?: number;
  /** Who spent it; absent reads as legacy on replay. */
  source?: CostEventSource;
  at: number;
}

/** Sets or clears one thread's budget caps; `elapsedMs` preserves checked-in wallclock. */
export interface BudgetEvent {
  v: 1;
  kind: "budget";
  id: string;
  tokens: number | null;
  cost: number | null;
  seconds: number | null;
  elapsedMs: number;
  at: number;
}

/** Checkpoints accumulated active wallclock; replay keeps the largest value. */
export interface BudgetTimeEvent {
  v: 1;
  kind: "budget-time";
  id: string;
  elapsedMs: number;
  at: number;
}

export interface DeadlineEvent {
  v: 1;
  kind: "deadline";
  id: string;
  /** True mutes the thread's countdown and automatic reminders; false re-arms them. */
  muted: boolean;
  at: number;
}

/** Opens the permanent TODO thread; stored title is `TODO` and a second one is refused. */
export interface TodoThreadEvent {
  v: 1;
  kind: "todo";
  id: string;
  title: string;
  at: number;
}

/** Provenance annotation appended after a host todo edit (old builds skip it; the ledger reads it). */
export interface TodoActorEvent {
  v: 1;
  kind: "todo-actor";
  id: string;
  source: TodoActorSource;
  at: number;
}

/** Per-task budget keyed by the stable content-derived tag, reusing ThreadBudget caps. */
export interface TodoTaskBudgetEvent {
  v: 1;
  kind: "todo-task-budget";
  id: string;
  task: string;
  tokens: number | null;
  cost: number | null;
  seconds: number | null;
  elapsedMs: number;
  at: number;
}

/** Per-task active-wallclock checkpoint keyed by the stable content-derived tag. */
export interface TodoTaskTimeEvent {
  v: 1;
  kind: "todo-task-time";
  id: string;
  task: string;
  elapsedMs: number;
  at: number;
}

/** Completion timestamp for one task (canonical trimmed content); `null` clears it. */
export interface TodoCompletionEvent {
  v: 1;
  kind: "todo-completion";
  id: string;
  task: string;
  completedAt: number | null;
  at: number;
}

/** Removes the named explicitly closed threads and records the sequence so their ids stay retired. */
export interface PruneEvent {
  v: 1;
  kind: "prune";
  threads: string[];
  seq: number;
  at: number;
}

/** Drops the oldest `drop` rows of one open thread. */
export interface TrimEvent {
  v: 1;
  kind: "trim";
  id: string;
  drop: number;
  at: number;
}

export type BoardEvent =
  | CreateEvent
  | OpenEvent
  | QuestionEvent
  | PostEvent
  | ReplyEvent
  | AdvisorEvent
  | DecisionEvent
  | CloseEvent
  | ProposeEvent
  | PromoteEvent
  | SplitEvent
  | RecallEvent
  | CostEvent
  | DeadlineEvent
  | BudgetEvent
  | BudgetTimeEvent
  | TodoThreadEvent
  | TodoActorEvent
  | TodoTaskBudgetEvent
  | TodoTaskTimeEvent
  | TodoCompletionEvent
  | PruneEvent
  | TrimEvent;

export type Validation = { ok: true; text: string } | { ok: false; error: string };
export type HtmlValidation = { ok: true; html: string | undefined } | { ok: false; error: string };

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isThreadId(value: unknown): value is string {
  return typeof value === "string" && /^t\d+$/.test(value);
}

function optionalString(value: unknown, max: number): string | undefined | false {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > max) return false;
  return value;
}

/** Exactly the five notice kinds; anything else reads as absent, so an old build drops the field. */
function optionalNotice(value: unknown): NoticeKind | undefined {
  return value === "compaction" ||
    value === "update" ||
    value === "review" ||
    value === "gate" ||
    value === "error" ||
    value === "budget"
    ? value
    : undefined;
}

/** Validate one stored budget cap; `false` rejects the event, `null` means unset. */
function parseBudgetCapValue(field: BudgetMeasure, value: unknown): number | null | false {
  if (value === null || value === undefined || value === 0) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return false;
  if (field === "tokens") {
    return Number.isInteger(value) && value <= MAX_BUDGET_TOKENS ? value : false;
  }
  if (field === "cost") return value <= MAX_BUDGET_COST ? value : false;
  return Number.isInteger(value) && value <= MAX_BUDGET_SECONDS ? value : false;
}

export type BudgetFieldParse = { ok: true; value: number | null } | { ok: false; error: string };

function normalizeBudgetTokenCount(raw: string): number | null | { error: string } {
  const text = raw.trim().toLowerCase();
  if (text === "" || text === "0") return null;
  const suffix = /^([0-9]+(?:\.[0-9]+)?)([km]?)$/.exec(text);
  if (suffix === null) return { error: `ViBoard: bad token budget "${raw}"; use digits with k or m.` };
  const base = Number(suffix[1]);
  const scale = suffix[2] === "k" ? 1_000 : suffix[2] === "m" ? 1_000_000 : 1;
  const value = base * scale;
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0 || value > MAX_BUDGET_TOKENS) {
    return { error: `ViBoard: token budget must be a whole number up to ${MAX_BUDGET_TOKENS}.` };
  }
  return value === 0 ? null : value;
}

function normalizeBudgetCost(raw: string): number | null | { error: string } {
  const text = raw.trim().replace(/^\$/, "");
  if (text === "" || text === "0") return null;
  if (!/^[0-9]+(?:\.[0-9]+)?$/.test(text)) return { error: `ViBoard: bad cost budget "${raw}"; use dollars like $5.` };
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0 || value > MAX_BUDGET_COST) {
    return { error: `ViBoard: cost budget must be at most $${MAX_BUDGET_COST}.` };
  }
  return value === 0 ? null : value;
}

function normalizeBudgetSeconds(raw: string): number | null | { error: string } {
  const text = raw.trim().toLowerCase();
  if (text === "" || text === "0") return null;
  const colon = /^([0-9]+):([0-5][0-9])$/.exec(text);
  if (colon !== null) {
    const value = Number(colon[1]) * 60 + Number(colon[2]);
    if (value < 0 || value > MAX_BUDGET_SECONDS) {
      return { error: `ViBoard: time budget must be at most ${MAX_BUDGET_SECONDS} seconds.` };
    }
    return value === 0 ? null : value;
  }
  const match = /^([0-9]+(?:\.[0-9]+)?)([smh]?)$/.exec(text);
  if (match === null) return { error: `ViBoard: bad time budget "${raw}"; use 30s, 5m, 1h or mm:ss.` };
  const base = Number(match[1]);
  const scale = match[2] === "h" ? 3_600 : match[2] === "m" ? 60 : 1;
  const value = base * scale;
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0 || value > MAX_BUDGET_SECONDS) {
    return { error: `ViBoard: time budget must be a whole number of seconds up to ${MAX_BUDGET_SECONDS}.` };
  }
  return value === 0 ? null : value;
}

/** Parse one bar field or cap string; blank and zero clear the cap. */
export function parseBudgetField(field: BudgetMeasure, raw: string): BudgetFieldParse {
  const parsed =
    field === "tokens"
      ? normalizeBudgetTokenCount(raw)
      : field === "cost"
        ? normalizeBudgetCost(raw)
        : normalizeBudgetSeconds(raw);
  if (typeof parsed === "object" && parsed !== null && "error" in parsed) return { ok: false, error: parsed.error };
  return { ok: true, value: parsed };
}

export type BudgetArgsParse = { ok: true; caps: BudgetCaps | null } | { ok: false; error: string };

/** Parse a `/budget` argument string: off, tokens (bare or k/m), $cost, and time (s/m/h or mm:ss). */
export function parseBudgetArgs(args: string): BudgetArgsParse {
  const parts = args.trim().split(/\s+/).filter(part => part !== "");
  if (parts.length === 0 || (parts.length === 1 && parts[0]!.toLowerCase() === "off")) {
    return { ok: true, caps: null };
  }
  const caps: BudgetCaps = { tokens: null, cost: null, seconds: null };
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === "off") return { ok: false, error: "ViBoard: off clears the budget by itself." };
    let field: BudgetMeasure;
    let value: BudgetFieldParse;
    if (part.startsWith("$")) {
      field = "cost";
      value = parseBudgetField("cost", part);
    } else if (part.includes(":") || /^[0-9]+(?:\.[0-9]+)?[sh]$/i.test(part)) {
      field = "seconds";
      value = parseBudgetField("seconds", part);
    } else {
      field = "tokens";
      value = parseBudgetField("tokens", part);
    }
    if (!value.ok) return { ok: false, error: value.error };
    caps[field] = value.value;
  }
  if (caps.tokens === null && caps.cost === null && caps.seconds === null) return { ok: true, caps: null };
  return { ok: true, caps };
}

export function billableTokens(usage: unknown): number {
  if (typeof usage !== "object" || usage === null) return 0;
  const count = (key: string): number => {
    const value = Reflect.get(usage, key);
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
  };
  return count("input") + count("cacheWrite") + count("output");
}

/** Clamp checked-in wallclock to the seconds cap; unset or non-positive caps are unbounded. */
function cappedElapsedMs(elapsedMs: number, seconds: number | null): number {
  const elapsed = Math.max(0, elapsedMs);
  return seconds === null || seconds <= 0 ? elapsed : Math.min(elapsed, seconds * 1_000);
}

/** Accumulated active wallclock, including the open anchor, frozen at the budget's seconds cap. */
export function budgetWallclockMs(
  budget: (Pick<ThreadBudget, "elapsedMs"> & Partial<Pick<ThreadBudget, "anchorAt" | "seconds">>) | null | undefined,
  now: number,
): number {
  if (budget === null || budget === undefined) return 0;
  const anchored = budget.anchorAt === undefined ? 0 : Math.max(0, now - budget.anchorAt);
  return cappedElapsedMs(budget.elapsedMs + anchored, budget.seconds ?? null);
}

export interface BudgetState {
  used: { tokens: number; cost: number; seconds: number };
  remaining: { tokens: number | null; cost: number | null; seconds: number | null };
  ratios: { tokens: number | null; cost: number | null; seconds: number | null };
  /** Tightest used/limit ratio; 0 with no cap. */
  ratio: number;
  /** Remaining fraction of the tightest cap, clamped to 0..1; 1 with no cap. */
  remainingRatio: number;
  tightest: BudgetMeasure | null;
  level: BudgetLevel;
  exhausted: boolean;
}

/** Evaluate all caps together; the tightest remaining ratio governs the level. */
export function budgetState(
  budget: BudgetCaps | ThreadBudget | null | undefined,
  spend: ThreadSpend,
  wallclockMs: number,
): BudgetState {
  const used = { tokens: spend.tokens, cost: spend.cost, seconds: wallclockMs / 1_000 };
  const caps: BudgetCaps = {
    tokens: budget?.tokens ?? null,
    cost: budget?.cost ?? null,
    seconds: budget?.seconds ?? null,
  };
  const measures: BudgetMeasure[] = ["tokens", "cost", "seconds"];
  const ratios: BudgetState["ratios"] = { tokens: null, cost: null, seconds: null };
  const remaining: BudgetState["remaining"] = { tokens: null, cost: null, seconds: null };
  let tightest: BudgetMeasure | null = null;
  let ratio = 0;
  for (const measure of measures) {
    const cap = caps[measure];
    if (cap === null || cap <= 0) continue;
    ratios[measure] = used[measure] / cap;
    remaining[measure] = Math.max(0, cap - used[measure]);
    if (tightest === null || ratios[measure]! > ratio) {
      tightest = measure;
      ratio = ratios[measure]!;
    }
  }
  const level: BudgetLevel =
    tightest === null ? "ok" : ratio >= 1 ? "exhausted" : ratio >= BUDGET_WARN_RATIO ? "warn" : "ok";
  return {
    used,
    remaining,
    ratios,
    ratio,
    remainingRatio: tightest === null ? 1 : Math.max(0, Math.min(1, 1 - ratio)),
    tightest,
    level,
    exhausted: level === "exhausted",
  };
}

/** Split spend across ordered slots; duplicate targets sum. Remainders favor sorted numeric ids. */
export function splitThreadSpend(spend: ThreadSpend, threadIds: readonly string[]): Map<string, ThreadSpend> {
  const result = new Map<string, ThreadSpend>();
  if (threadIds.length === 0) return result;
  const numeric = (id: string): number | undefined => (/^t\d+$/.test(id) ? Number(id.slice(1)) : undefined);
  const sorted = [...threadIds].sort((a, b) => {
    const na = numeric(a);
    const nb = numeric(b);
    if (na !== undefined && nb !== undefined) return na - nb;
    return a < b ? -1 : a > b ? 1 : 0;
  });
  const n = sorted.length;
  if (n === 1) {
    result.set(sorted[0]!, { tokens: spend.tokens, cost: spend.cost });
    return result;
  }
  const base = Math.floor(spend.tokens / n);
  const rem = spend.tokens - base * n;
  const unit = spend.cost / n;
  sorted.forEach((id, index) => {
    const tokens = base + (index < rem ? 1 : 0);
    const cost = index < n - 1 ? unit : spend.cost - unit * (n - 1);
    const prior = result.get(id);
    result.set(id, { tokens: (prior?.tokens ?? 0) + tokens, cost: (prior?.cost ?? 0) + cost });
  });
  return result;
}

/** Compact token count for budget warnings and the bar: 164000 becomes 164k. */
export function formatBudgetTokens(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value >= 1_000_000) return `${Number((value / 1_000_000).toFixed(1))}m`;
  if (value >= 1_000) return `${Number((value / 1_000).toFixed(1))}k`;
  return String(Math.floor(value));
}

/** Compact clock for budget warnings and the bar: 480000 becomes 8m. */
export function formatBudgetClock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1_000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3_600) {
    const minutes = Math.floor(seconds / 60);
    const rest = seconds % 60;
    return rest === 0 ? `${minutes}m` : `${minutes}m${String(rest).padStart(2, "0")}s`;
  }
  const hours = Math.floor(seconds / 3_600);
  const rest = Math.floor((seconds % 3_600) / 60);
  return rest === 0 ? `${hours}h` : `${hours}h${String(rest).padStart(2, "0")}m`;
}

function optionalData(value: unknown): Record<string, unknown> | undefined | false {
  if (value === undefined) return undefined;
  if (!isPlainObject(value)) return false;
  return value;
}

function optionalPlan(value: unknown): PlanMeta | undefined | false {
  if (value === undefined) return undefined;
  if (!isPlainObject(value) || typeof value.path !== "string" || !PLAN_URL.test(value.path)) return false;
  return { path: value.path };
}

/** A validated question list; one forged or overlong entry rejects the whole propose event. */
function optionalQuery(value: unknown): string[] | undefined | false {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_PLAN_QUERIES) return false;
  const query: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.trim() === "" || entry.length > MAX_QUERY_LENGTH) return false;
    query.push(entry);
  }
  return query;
}

/** One validated child part; any bad field rejects the whole split, so a half-applied split cannot replay. */
function splitPart(value: unknown, parentId: string): SplitPart | undefined {
  if (!isPlainObject(value)) return undefined;
  const { id, title, path, scope } = value;
  if (!isThreadId(id) || id === parentId) return undefined;
  if (typeof title !== "string" || title.trim() === "" || title.length > MAX_TITLE) return undefined;
  if (typeof path !== "string" || !PLAN_URL.test(path)) return undefined;
  if (typeof scope !== "string" || scope.trim() === "" || scope.length > MAX_MESSAGE) return undefined;
  return { id, title, path, scope };
}

function splitParts(value: unknown, parentId: string): SplitPart[] | undefined {
  if (!Array.isArray(value) || value.length < 2 || value.length > MAX_PLAN_PARTS) return undefined;
  const parts: SplitPart[] = [];
  const ids = new Set<string>();
  for (const entry of value) {
    const part = splitPart(entry, parentId);
    if (!part || ids.has(part.id)) return undefined;
    ids.add(part.id);
    parts.push(part);
  }
  return parts;
}

export function createBoard(): BoardState {
  return {
    seq: 0,
    threads: new Map(),
    spend: new Map(),
    runs: new Map(),
    taskBudgets: new Map(),
    taskTime: new Map(),
    taskCompletedAt: new Map(),
  };
}

function isTodoActorSource(value: unknown): value is TodoActorSource {
  return (
    value === "operator-editor" ||
    value === "prose" ||
    value === "operator-command" ||
    value === "operator-retention"
  );
}

function isTodoTaskTag(value: unknown): value is string {
  return typeof value === "string" && /^task-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && value.length <= 64;
}

/**
 * Allocate the next board id for a runtime-only IRC mirror and advance the sequence, so a board
 * thread created next skips that number. Replaying a session without its mirrors may reuse one.
 */
export function allocateThreadId(state: BoardState): string {
  state.seq += 1;
  return `t${state.seq}`;
}

/** Parse the tokens/cost/seconds caps and elapsedMs of a budget event; undefined when any field is invalid. */
function parseBudgetFields(value: Record<string, unknown>): {
  tokens: number | null;
  cost: number | null;
  seconds: number | null;
  elapsedMs: number;
} | undefined {
  const tokens = parseBudgetCapValue("tokens", value.tokens);
  const cost = parseBudgetCapValue("cost", value.cost);
  const seconds = parseBudgetCapValue("seconds", value.seconds);
  if (tokens === false || cost === false || seconds === false) return undefined;
  const elapsedMs = value.elapsedMs === undefined ? 0 : value.elapsedMs;
  if (typeof elapsedMs !== "number" || !Number.isFinite(elapsedMs) || elapsedMs < 0) return undefined;
  return { tokens, cost, seconds, elapsedMs: Math.floor(elapsedMs) };
}

export function parseEvent(value: unknown): BoardEvent | undefined {
  if (!isPlainObject(value)) return undefined;
  if (value.v !== EVENT_VERSION) return undefined;
  if (typeof value.at !== "number" || !Number.isFinite(value.at)) return undefined;
  const at = value.at;
  // Prune names no single thread, so it bypasses the per-thread id check below.
  if (value.kind === "prune") {
    if (!Array.isArray(value.threads) || value.threads.length === 0) return undefined;
    const threads: string[] = [];
    const seen = new Set<string>();
    for (const entry of value.threads) {
      if (!isThreadId(entry)) return undefined;
      if (seen.has(entry)) continue;
      seen.add(entry);
      threads.push(entry);
    }
    if (typeof value.seq !== "number" || !Number.isInteger(value.seq) || value.seq < 0) return undefined;
    const seq = value.seq;
    if (threads.some(thread => Number(thread.slice(1)) > seq)) return undefined;
    return { v: EVENT_VERSION, kind: "prune", threads, seq, at };
  }
  if (!isThreadId(value.id)) return undefined;
  const id = value.id;

  switch (value.kind) {
    case "create": {
      if (typeof value.title !== "string" || value.title.length > MAX_TITLE) return undefined;
      const plan = optionalPlan(value.plan);
      if (plan === false) return undefined;
      if (value.oversight !== undefined && value.oversight !== true) return undefined;
      return {
        v: EVENT_VERSION,
        kind: "create",
        id,
        title: value.title,
        at,
        ...(plan === undefined ? {} : { plan }),
        ...(value.oversight === true ? { oversight: true as const } : {}),
      };
    }
    case "open": {
      if (typeof value.title !== "string" || value.title.length > MAX_TITLE) return undefined;
      if (typeof value.text !== "string" || value.text.length > MAX_MESSAGE) return undefined;
      const html = optionalString(value.html, MAX_HTML);
      if (html === false) return undefined;
      const plan = optionalPlan(value.plan);
      if (plan === false) return undefined;
      return {
        v: EVENT_VERSION,
        kind: "open",
        id,
        title: value.title,
        text: value.text,
        at,
        ...(html === undefined ? {} : { html }),
        ...(plan === undefined ? {} : { plan }),
      };
    }
    case "post": {
      if (typeof value.text !== "string" || value.text.length > MAX_MESSAGE) return undefined;
      const html = optionalString(value.html, MAX_HTML);
      if (html === false) return undefined;
      const label = optionalString(value.label, MAX_TITLE);
      if (label === false) return undefined;
      const notice = optionalNotice(value.notice);
      if (value.closeRequest !== undefined && value.closeRequest !== true) return undefined;
      if (value.closeRequest === true && html === undefined) return undefined;
      let proposedAnswer: string | undefined;
      if (value.proposedAnswer !== undefined) {
        if (value.closeRequest !== true || typeof value.proposedAnswer !== "string") return undefined;
        const cleaned = sanitizeText(value.proposedAnswer.replace(/\r\n?/g, "\n")).trim();
        if (cleaned === "" || cleaned.length > MAX_PROPOSED_ANSWER) return undefined;
        proposedAnswer = cleaned;
      }
      return {
        v: EVENT_VERSION,
        kind: "post",
        id,
        text: value.text,
        at,
        ...(html === undefined ? {} : { html }),
        ...(label === undefined ? {} : { label }),
        ...(notice === undefined ? {} : { notice }),
        ...(value.closeRequest === true ? { closeRequest: true as const } : {}),
        ...(proposedAnswer === undefined ? {} : { proposedAnswer }),
      };
    }
    case "reply": {
      if (typeof value.text !== "string" || value.text.length > MAX_MESSAGE) return undefined;
      const data = optionalData(value.data);
      if (data === false) return undefined;
      const notice = optionalNotice(value.notice);
      if (value.automated !== undefined && value.automated !== true) return undefined;
      const automated = value.automated === true ? true : undefined;
      return {
        v: EVENT_VERSION,
        kind: "reply",
        id,
        text: value.text,
        at,
        ...(data === undefined ? {} : { data }),
        ...(notice === undefined ? {} : { notice }),
        ...(automated === undefined ? {} : { automated }),
      };
    }
    case "advisor": {
      if (typeof value.text !== "string" || value.text.length > MAX_MESSAGE) return undefined;
      return { v: EVENT_VERSION, kind: "advisor", id, text: value.text, at };
    }
    case "decision": {
      if (typeof value.text !== "string" || value.text.length < 1 || value.text.length > MAX_DECISION_TEXT)
        return undefined;
      if (!isDecisionCall(value.call)) return undefined;
      return { v: EVENT_VERSION, kind: "decision", id, text: value.text, call: value.call, at };
    }
    case "close": {
      let closeAnswer: string | undefined;
      if (value.closeAnswer !== undefined) {
        if (typeof value.closeAnswer !== "string") return undefined;
        const cleaned = sanitizeText(value.closeAnswer.replace(/\r\n?/g, "\n")).trim();
        if (cleaned === "" || cleaned.length > MAX_QUESTION_ANSWER) return undefined;
        closeAnswer = cleaned;
      }
      return { v: EVENT_VERSION, kind: "close", id, at, ...(closeAnswer === undefined ? {} : { closeAnswer }) };
    }
    case "question": {
      if (typeof value.title !== "string" || value.title.trim() === "" || value.title.length > MAX_TITLE) return undefined;
      if (!isThreadId(value.parentId) || value.parentId === id) return undefined;
      if (typeof value.field !== "string") return undefined;
      const field = value.field.trim();
      if (field === "" || field.length > MAX_QUESTION_FIELD) return undefined;
      if (typeof value.label !== "string") return undefined;
      const label = value.label.trim();
      if (label === "" || label.length > MAX_QUESTION_LABEL) return undefined;
      return {
        v: EVENT_VERSION,
        kind: "question",
        id,
        title: value.title,
        parentId: value.parentId,
        field,
        label,
        at,
      };
    }
    case "propose": {
      if (typeof value.path !== "string" || !PLAN_URL.test(value.path)) return undefined;
      if (typeof value.text !== "string" || value.text.length < 1 || value.text.length > MAX_MESSAGE) return undefined;
      if (typeof value.html !== "string" || value.html.length < 1 || value.html.length > MAX_HTML) return undefined;
      if (!value.html.includes("<form")) return undefined;
      const query = optionalQuery(value.query);
      if (query === false) return undefined;
      return {
        v: EVENT_VERSION,
        kind: "propose",
        id,
        path: value.path,
        text: value.text,
        html: value.html,
        at,
        ...(query === undefined ? {} : { query }),
      };
    }
    case "promote": {
      const plan = optionalPlan(value.plan);
      if (plan === false || plan === undefined) return undefined;
      return { v: EVENT_VERSION, kind: "promote", id, plan, at };
    }
    case "split": {
      const parts = splitParts(value.parts, id);
      if (parts === undefined) return undefined;
      return { v: EVENT_VERSION, kind: "split", id, parts, at };
    }
    case "recall": {
      if (typeof value.rowAt !== "number" || !Number.isFinite(value.rowAt)) return undefined;
      if (typeof value.text !== "string" || value.text.length < 1 || value.text.length > MAX_MESSAGE) return undefined;
      return { v: EVENT_VERSION, kind: "recall", id, rowAt: value.rowAt, text: value.text, at };
    }
    case "cost": {
      if (typeof value.runId !== "string" || value.runId.length < 1 || value.runId.length > MAX_RUN_ID) return undefined;
      if (typeof value.cost !== "number" || !Number.isFinite(value.cost) || value.cost < 0) return undefined;
      const tokens = value.tokens;
      if (tokens !== undefined && (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens < 0)) {
        return undefined;
      }
      const source = value.source;
      if (source !== undefined && source !== "director" && source !== "task" && source !== "spawn") {
        return undefined;
      }
      return {
        v: EVENT_VERSION,
        kind: "cost",
        id,
        runId: value.runId,
        cost: value.cost,
        at,
        ...(tokens === undefined ? {} : { tokens }),
        ...(source === undefined ? {} : { source }),
      };
    }
    case "deadline": {
      if (typeof value.muted !== "boolean") return undefined;
      return { v: EVENT_VERSION, kind: "deadline", id, muted: value.muted, at };
    }
    case "budget": {
      const fields = parseBudgetFields(value);
      if (fields === undefined) return undefined;
      return { v: EVENT_VERSION, kind: "budget", id, ...fields, at };
    }
    case "budget-time": {
      if (typeof value.elapsedMs !== "number" || !Number.isFinite(value.elapsedMs) || value.elapsedMs < 0) {
        return undefined;
      }
      return { v: EVENT_VERSION, kind: "budget-time", id, elapsedMs: Math.floor(value.elapsedMs), at };
    }
    case "todo": {
      if (typeof value.title !== "string" || value.title.length < 1 || value.title.length > MAX_TITLE) return undefined;
      return { v: EVENT_VERSION, kind: "todo", id, title: value.title, at };
    }
    case "todo-actor": {
      if (!isTodoActorSource(value.source)) return undefined;
      return { v: EVENT_VERSION, kind: "todo-actor", id, source: value.source, at };
    }
    case "todo-task-budget": {
      if (!isTodoTaskTag(value.task)) return undefined;
      const fields = parseBudgetFields(value);
      if (fields === undefined) return undefined;
      return { v: EVENT_VERSION, kind: "todo-task-budget", id, task: value.task, ...fields, at };
    }
    case "todo-task-time": {
      if (!isTodoTaskTag(value.task)) return undefined;
      if (typeof value.elapsedMs !== "number" || !Number.isFinite(value.elapsedMs) || value.elapsedMs < 0) {
        return undefined;
      }
      return { v: EVENT_VERSION, kind: "todo-task-time", id, task: value.task, elapsedMs: Math.floor(value.elapsedMs), at };
    }
    case "todo-completion": {
      if (typeof value.task !== "string") return undefined;
      const task = value.task.trim();
      if (task.length < 1 || task.length > 500) return undefined;
      const completedAt = value.completedAt;
      if (
        completedAt !== null &&
        (typeof completedAt !== "number" || !Number.isFinite(completedAt) || completedAt <= 0)
      ) {
        return undefined;
      }
      return { v: EVENT_VERSION, kind: "todo-completion", id, task, completedAt, at };
    }
    case "trim": {
      if (typeof value.drop !== "number" || !Number.isInteger(value.drop) || value.drop < 1) return undefined;
      return { v: EVENT_VERSION, kind: "trim", id, drop: value.drop, at };
    }
    default:
      return undefined;
  }
}

export function applyEvent(state: BoardState, event: BoardEvent): boolean {
  if (event.kind === "prune") {
    let removed = false;
    for (const id of event.threads) {
      const thread = state.threads.get(id);
      // Only explicitly closed board threads qualify; baselines and open threads stay.
      if (!thread || thread.status !== "closed") continue;
      if (thread.kind === "oversight" || thread.kind === "todo") continue;
      state.threads.delete(id);
      removed = true;
    }
    state.seq = Math.max(state.seq, event.seq);
    return removed;
  }
  if (event.kind === "todo") {
    state.seq = Math.max(state.seq, Number(event.id.slice(1)));
    if (state.threads.has(event.id)) return false;
    if ([...state.threads.values()].some(thread => thread.kind === "todo")) return false;
    state.threads.set(event.id, {
      id: event.id,
      title: event.title,
      status: "open",
      createdAt: event.at,
      messages: [{ author: "operator", text: event.title, at: event.at }],
      kind: "todo",
    });
    return true;
  }
  if (event.kind === "todo-actor") {
    const thread = state.threads.get(event.id);
    return thread !== undefined && thread.kind === "todo";
  }
  if (event.kind === "todo-completion") {
    const thread = state.threads.get(event.id);
    if (thread === undefined || thread.kind !== "todo") return false;
    if (event.completedAt === null) state.taskCompletedAt.delete(event.task);
    else state.taskCompletedAt.set(event.task, event.completedAt);
    return true;
  }
  if (event.kind === "todo-task-budget") {
    const thread = state.threads.get(event.id);
    if (thread === undefined || thread.kind !== "todo") return false;
    if (event.tokens === null && event.cost === null && event.seconds === null) {
      state.taskBudgets.delete(event.task);
      return true;
    }
    const prior = state.taskBudgets.get(event.task);
    const priorElapsed = prior === undefined ? 0 : cappedElapsedMs(prior.elapsedMs, prior.seconds);
    const timeElapsed = state.taskTime.get(event.task) ?? 0;
    const elapsedMs = cappedElapsedMs(Math.max(priorElapsed, event.elapsedMs, timeElapsed), event.seconds);
    state.taskBudgets.set(event.task, {
      tokens: event.tokens,
      cost: event.cost,
      seconds: event.seconds,
      elapsedMs,
    });
    if (elapsedMs > timeElapsed) state.taskTime.set(event.task, elapsedMs);
    return true;
  }
  if (event.kind === "todo-task-time") {
    const thread = state.threads.get(event.id);
    if (thread === undefined || thread.kind !== "todo") return false;
    const prior = state.taskTime.get(event.task) ?? 0;
    const elapsedMs = Math.max(prior, event.elapsedMs);
    state.taskTime.set(event.task, elapsedMs);
    const budget = state.taskBudgets.get(event.task);
    if (budget !== undefined) {
      budget.elapsedMs = cappedElapsedMs(Math.max(budget.elapsedMs, elapsedMs), budget.seconds);
    }
    return true;
  }
  if (event.kind === "create" || event.kind === "open") {
    state.seq = Math.max(state.seq, Number(event.id.slice(1)));
    if (state.threads.has(event.id)) return false;
    // Only the flag marks oversight here; old sessions get promoted after a full replay.
    const oversight = event.kind === "create" && !event.plan && event.oversight === true;
    if (oversight && [...state.threads.values()].some(thread => thread.kind === "oversight")) return false;
    // A `create` opens on its title, an `open` on the director's first message.
    const opening: Message =
      event.kind === "create"
        ? { author: "operator", text: event.title, at: event.at }
        : { author: "director", text: event.text, at: event.at, ...(event.html ? { html: event.html } : {}) };
    state.threads.set(event.id, {
      id: event.id,
      title: event.title,
      status: "open",
      createdAt: event.at,
      messages: [opening],
      kind: event.plan ? "plan" : oversight ? "oversight" : "topic",
      ...(event.plan ? { planPath: event.plan.path, planStage: "drafting" as const } : {}),
    });
    return true;
  }
  if (event.kind === "question") {
    if (state.threads.has(event.id)) return false;
    const label = event.label.trim();
    if (label === "" || label.length > MAX_QUESTION_LABEL) return false;
    const parent = state.threads.get(event.parentId);
    if (!parent || parent.status !== "open") return false;
    if (parent.kind !== "topic" && parent.kind !== "plan" && parent.kind !== "question") return false;
    if (activeFormMessage(parent) === undefined) return false;
    // Parent links always run upward by id, so a child can never close a cycle.
    if (Number(event.id.slice(1)) <= Number(event.parentId.slice(1))) return false;
    for (const thread of state.threads.values()) {
      if (
        thread.status === "open" &&
        thread.kind === "question" &&
        thread.questionLink?.parentId === event.parentId &&
        thread.questionLink.field === event.field
      ) {
        return false;
      }
    }
    state.seq = Math.max(state.seq, Number(event.id.slice(1)));
    state.threads.set(event.id, {
      id: event.id,
      title: event.title,
      status: "open",
      createdAt: event.at,
      // The opening row carries the complete field question for the director; the operator's typed
      // text stays only in the persisted draft until they send it.
      messages: [{ author: "director", text: label, at: event.at }],
      kind: "question",
      questionLink: {
        parentId: event.parentId,
        field: event.field,
        label,
      },
    });
    return true;
  }

  // Spend folds without the open guard: a settled run's cost survives the card it accumulated under.
  if (event.kind === "cost") {
    const tokens = event.tokens ?? 0;
    const source: CostSource = event.source ?? "legacy";
    const prior = state.spend.get(event.id);
    state.spend.set(event.id, {
      tokens: (prior?.tokens ?? 0) + tokens,
      cost: (prior?.cost ?? 0) + event.cost,
    });
    const run = state.runs.get(event.runId);
    if (run === undefined) {
      state.runs.set(event.runId, { tokens, cost: event.cost, source });
    } else if (run.source === "legacy" && source !== "legacy") {
      // A new tagged entry wins over a legacy source-less event for the same run.
      state.runs.set(event.runId, { tokens, cost: event.cost, source });
    } else if (run.source !== "legacy" && source === "legacy") {
      // Legacy residue of a run already classified by a tagged event is not counted twice.
    } else {
      state.runs.set(event.runId, {
        tokens: run.tokens + tokens,
        cost: run.cost + event.cost,
        source,
      });
    }
    return true;
  }
  // A recall removes the queued row from the conversation, so a thread closed after queueing it
  // still drops the row on replay.
  if (event.kind === "recall") {
    const thread = state.threads.get(event.id);
    if (!thread) return false;
    for (let index = thread.messages.length - 1; index >= 0; index -= 1) {
      const message = thread.messages[index]!;
      if (message.author === "operator" && message.at === event.rowAt && message.text === event.text) {
        thread.messages.splice(index, 1);
        return true;
      }
    }
    return false;
  }

  const thread = state.threads.get(event.id);
  if (!thread || thread.status !== "open") return false;
  if (event.kind === "trim") {
    if (event.drop < 1 || event.drop > maxTrimDrop(thread)) return false;
    thread.messages.splice(0, event.drop);
    return true;
  }
  if (event.kind === "budget") {
    if (event.tokens === null && event.cost === null && event.seconds === null) {
      delete thread.budget;
      return true;
    }
    const prior = thread.budget;
    // Edits keep the accumulated clock; a fresh set after a clear starts at zero. Legacy
    // over-cap values clamp to their old cap first, then to the new one.
    const kept = prior === undefined ? 0 : cappedElapsedMs(prior.elapsedMs, prior.seconds);
    const elapsedMs = cappedElapsedMs(Math.max(kept, event.elapsedMs), event.seconds);
    const atCap = event.seconds !== null && event.seconds > 0 && elapsedMs >= event.seconds * 1_000;
    thread.budget = {
      tokens: event.tokens,
      cost: event.cost,
      seconds: event.seconds,
      elapsedMs,
      ...(prior?.anchorAt === undefined || atCap ? {} : { anchorAt: prior.anchorAt }),
    };
    return true;
  }
  if (event.kind === "budget-time") {
    const budget = thread.budget;
    if (budget === undefined) return false;
    const elapsedMs = cappedElapsedMs(Math.max(budget.elapsedMs, event.elapsedMs), budget.seconds);
    budget.elapsedMs = elapsedMs;
    if (budget.anchorAt !== undefined) {
      if (budget.seconds !== null && budget.seconds > 0 && elapsedMs >= budget.seconds * 1_000) delete budget.anchorAt;
      else budget.anchorAt = event.at;
    }
    return true;
  }
  // A split closes its unapproved parent and opens one drafting plan per child.
  if (event.kind === "split") {
    if (thread.kind !== "plan") return false;
    if (openQuestionChildIds(state, thread.id).length > 0) return false;
    // Children must be new: a replayed or forged split cannot overwrite an existing thread.
    for (const part of event.parts) if (state.threads.has(part.id)) return false;
    thread.status = "closed";
    thread.closedAt = event.at;
    for (const part of event.parts) {
      state.threads.set(part.id, {
        id: part.id,
        title: part.title,
        status: "open",
        createdAt: event.at,
        messages: [{ author: "director", text: part.scope, at: event.at }],
        kind: "plan",
        planPath: part.path,
        planStage: "drafting",
      });
    }
    state.seq = Math.max(state.seq, ...event.parts.map(part => Number(part.id.slice(1))));
    return true;
  }
  if (event.kind === "deadline") {
    if (event.muted) {
      thread.deadlineMuted = true;
      delete thread.deadlineUnmutedAt;
    } else {
      delete thread.deadlineMuted;
      thread.deadlineUnmutedAt = event.at;
    }
    return true;
  }
  // A topic promotes in place: same id, history and queue; only the plan contract changes. The
  // branch must run before the tail fallthrough, which closes a thread for any unhandled kind.
  if (event.kind === "promote") {
    if (thread.kind !== "topic" || thread.planPath !== undefined) return false;
    for (const item of state.threads.values()) if (item.planPath === event.plan.path) return false;
    thread.kind = "plan";
    thread.planPath = event.plan.path;
    thread.planStage = "drafting";
    return true;
  }
  // The Oversight and TODO threads are permanent: a forged or replayed close cannot remove them.
  if (event.kind === "close" && (thread.kind === "oversight" || thread.kind === "todo")) return false;
  // A plan thread closes only after the operator's decision, so a replayed close cannot drop an unapproved plan.
  if (event.kind === "close" && thread.kind === "plan" && thread.planStage !== "approved") return false;
  // A thread with open direct QUESTION children never closes: the child would be orphaned along
  // with its pending answer backfill.
  if (event.kind === "close" && openQuestionChildIds(state, thread.id).length > 0) return false;
  // Only a QUESTION thread carries an accepted answer on its close; other kinds keep the old shape.
  if (event.kind === "close" && event.closeAnswer !== undefined && thread.kind !== "question") return false;
  // A QUESTION closes only with its accepted answer; there is no answerless fallback.
  if (event.kind === "close" && thread.kind === "question" && event.closeAnswer === undefined) return false;

  if (event.kind === "propose") {
    if (thread.kind !== "plan") return false;
    thread.planPath = event.path;
    thread.planStage = "review";
    thread.messages.push({
      author: "director",
      text: event.text,
      at: event.at,
      html: event.html,
      choice: "plan",
      ...(event.query === undefined ? {} : { query: event.query }),
    });
    return true;
  }
  if (event.kind === "post") {
    if (event.proposedAnswer !== undefined && (event.closeRequest !== true || thread.kind !== "question")) return false;
    if (event.closeRequest === true && thread.kind === "question" && event.proposedAnswer === undefined) return false;
    const message: Message = {
      author: "director",
      text: event.text,
      at: event.at,
      ...(event.html ? { html: event.html } : {}),
      ...(event.label === undefined ? {} : { label: event.label }),
      ...(event.notice === undefined ? {} : { notice: event.notice }),
      ...(event.closeRequest === true ? { closeRequest: true as const } : {}),
      ...(event.proposedAnswer === undefined ? {} : { proposedAnswer: event.proposedAnswer }),
    };
    thread.messages.push(message);
    return true;
  }
  if (event.kind === "advisor") {
    thread.messages.push({ author: "advisor", text: event.text, at: event.at, label: ADVISOR_LABEL });
    return true;
  }
  if (event.kind === "decision") {
    thread.messages.push({ author: "decision", text: event.text, at: event.at, call: event.call });
    return true;
  }
  if (event.kind === "reply") {
    if (
      event.automated === true &&
      (thread.kind !== "question" || event.data !== undefined || event.notice !== undefined)
    ) {
      return false;
    }
    const choiceOpen = thread.kind === "plan" && thread.planStage === "review" && activeFormMessage(thread)?.choice === "plan";
    thread.messages.push({
      author: "operator",
      text: event.text,
      at: event.at,
      ...(event.data ? { data: event.data } : {}),
      ...(event.notice === undefined ? {} : { notice: event.notice }),
      ...(event.automated === true ? { automated: true as const } : {}),
    });
    const decision = event.data?.decision;
    if (choiceOpen && (isPlanDecision(decision) || decision === LEGACY_PLAN_DECISION)) {
      thread.planStage = decision === "refine" ? "drafting" : "approved";
    }
    return true;
  }
  if (event.kind === "close" && thread.kind === "question" && event.closeAnswer !== undefined) {
    thread.closeAnswer = event.closeAnswer;
  }
  thread.status = "closed";
  thread.closedAt = event.at;
  return true;
}

interface Lifecycle {
  kind: ThreadKind;
  status: "open" | "closed";
  planStage?: PlanStage;
  /** The latest unanswered director form; only a proposal form makes a plan decision count. */
  formKind?: "propose" | "other";
  /** A QUESTION lifecycle's parent link, for duplicate open parent+field checks. */
  questionParent?: string;
  questionField?: string;
}

/** A real named form control; `data-name` metadata does not make a form answerable. */
const NAMED_FORM_CONTROL = /<(?:input|select|textarea)\b[^>]*\sname\s*=/i;

function hasNamedFormControl(html: string): boolean {
  return NAMED_FORM_CONTROL.test(html);
}

/** Mirrors the accepted-form check `formHtml` applies to a director message body. */
function acceptedDirectorForm(html: string | undefined, text: string): boolean {
  const candidate = html || messageForm(text);
  return candidate !== undefined && candidate.length <= MAX_HTML && hasNamedFormControl(candidate);
}

/**
 * Pre-scan the parsed branch for prune markers so replay can skip events of threads that will be
 * removed anyway; the lifecycle mirror keeps skip eligibility, `seq` and split children exact.
 */
function scanPrunedThreads(events: readonly BoardEvent[]): { skip: Set<string>; maxSeq: number } {
  const live = new Map<string, Lifecycle>();
  const pruned = new Set<string>();
  const splitParents = new Set<string>();
  let maxSeq = 0;
  let hasTodo = false;
  const hasOpenQuestionChild = (parentId: string): boolean => {
    for (const thread of live.values()) {
      if (thread.status === "open" && thread.kind === "question" && thread.questionParent === parentId) return true;
    }
    return false;
  };
  for (const event of events) {
    if (event.kind === "prune") {
      maxSeq = Math.max(maxSeq, event.seq);
      for (const id of event.threads) {
        const thread = live.get(id);
        if (!thread || thread.status !== "closed") continue;
        if (thread.kind === "oversight" || thread.kind === "todo") continue;
        live.delete(id);
        pruned.add(id);
      }
      continue;
    }
    if (event.kind === "cost" || event.kind === "trim") continue;
    if (event.kind === "todo") {
      maxSeq = Math.max(maxSeq, Number(event.id.slice(1)));
      if (live.has(event.id) || hasTodo) continue;
      hasTodo = true;
      live.set(event.id, { kind: "todo", status: "open" });
      pruned.delete(event.id);
      continue;
    }
    if (event.kind === "question") {
      maxSeq = Math.max(maxSeq, Number(event.id.slice(1)));
      if (live.has(event.id)) continue;
      const parent = live.get(event.parentId);
      if (!parent || parent.status !== "open") continue;
      if (parent.kind !== "topic" && parent.kind !== "plan" && parent.kind !== "question") continue;
      if (parent.formKind === undefined) continue;
      if (Number(event.id.slice(1)) <= Number(event.parentId.slice(1))) continue;
      let duplicate = false;
      for (const thread of live.values()) {
        if (
          thread.status === "open" &&
          thread.kind === "question" &&
          thread.questionParent === event.parentId &&
          thread.questionField === event.field
        ) {
          duplicate = true;
          break;
        }
      }
      if (duplicate) continue;
      live.set(event.id, {
        kind: "question",
        status: "open",
        questionParent: event.parentId,
        questionField: event.field,
      });
      pruned.delete(event.id);
      continue;
    }
    const id = event.id;
    if (event.kind === "create" || event.kind === "open") {
      maxSeq = Math.max(maxSeq, Number(id.slice(1)));
      if (live.has(id)) continue;
      const oversight = event.kind === "create" && !event.plan && event.oversight === true;
      if (oversight && [...live.values()].some(thread => thread.kind === "oversight")) continue;
      live.set(id, {
        kind: event.plan ? "plan" : oversight ? "oversight" : "topic",
        status: "open",
        ...(event.plan ? { planStage: "drafting" as PlanStage } : {}),
        ...(event.kind === "open" && acceptedDirectorForm(event.html, event.text) ? { formKind: "other" as const } : {}),
      });
      pruned.delete(id);
      continue;
    }
    if (event.kind === "split") {
      const parent = live.get(id);
      if (!parent || parent.status !== "open" || parent.kind !== "plan") continue;
      if (hasOpenQuestionChild(id)) continue;
      if (event.parts.some(part => live.has(part.id))) continue;
      parent.status = "closed";
      splitParents.add(id);
      for (const part of event.parts) {
        live.set(part.id, {
          kind: "plan",
          status: "open",
          planStage: "drafting",
          ...(acceptedDirectorForm(undefined, part.scope) ? { formKind: "other" as const } : {}),
        });
        pruned.delete(part.id);
      }
      maxSeq = Math.max(maxSeq, ...event.parts.map(part => Number(part.id.slice(1))));
      continue;
    }
    if (
      event.kind === "todo-actor" ||
      event.kind === "todo-task-budget" ||
      event.kind === "todo-task-time" ||
      event.kind === "todo-completion"
    ) {
      continue;
    }
    const thread = live.get(id);
    if (!thread || thread.status !== "open") continue;
    if (event.kind === "close") {
      if (thread.kind === "oversight" || thread.kind === "todo") continue;
      if (thread.kind === "plan" && thread.planStage !== "approved") continue;
      if (hasOpenQuestionChild(id)) continue;
      if (event.closeAnswer !== undefined && thread.kind !== "question") continue;
      if (thread.kind === "question" && event.closeAnswer === undefined) continue;
      thread.status = "closed";
      continue;
    }
    if (event.kind === "promote") {
      if (thread.kind !== "topic") continue;
      thread.kind = "plan";
      thread.planStage = "drafting";
      thread.formKind = undefined;
      continue;
    }
    if (event.kind === "propose") {
      if (thread.kind !== "plan") continue;
      thread.planStage = "review";
      if (acceptedDirectorForm(event.html, event.text)) thread.formKind = "propose";
      continue;
    }
    if (event.kind === "post") {
      if (event.proposedAnswer !== undefined && (event.closeRequest !== true || thread.kind !== "question")) continue;
      if (event.closeRequest === true && thread.kind === "question" && event.proposedAnswer === undefined) continue;
      if (acceptedDirectorForm(event.html, event.text)) thread.formKind = "other";
      continue;
    }
    if (event.kind === "reply") {
      // An automated Operator prompt is valid only on a QUESTION and carries no `data`/`notice`;
      // `applyEvent` rejects any other shape, and neither formKind nor the plan stage moves here.
      if (event.automated === true) continue;
      const choiceOpen = thread.kind === "plan" && thread.planStage === "review" && thread.formKind === "propose";
      const data = event.data;
      if (data && Object.keys(data).length > 0) thread.formKind = undefined;
      const decision = data?.decision;
      if (choiceOpen && (isPlanDecision(decision) || decision === LEGACY_PLAN_DECISION)) {
        thread.planStage = decision === "refine" ? "drafting" : "approved";
      }
    }
  }
  const skip = new Set<string>();
  for (const id of pruned) if (!splitParents.has(id)) skip.add(id);
  return { skip, maxSeq };
}

export function rebuildBoard(entries: Iterable<unknown>): BoardState {
  const state = createBoard();
  const events: BoardEvent[] = [];
  for (const entry of entries) {
    if (!isPlainObject(entry)) continue;
    if (entry.type !== "custom" || entry.customType !== EVENT_TYPE) continue;
    const event = parseEvent(entry.data);
    if (event) events.push(event);
  }
  const scan = scanPrunedThreads(events);
  for (const event of events) {
    // Cost folds into the board ledger even for a pruned thread; prune and trim keep their order.
    if (event.kind !== "cost" && event.kind !== "prune" && event.kind !== "trim" && scan.skip.has(event.id)) {
      continue;
    }
    applyEvent(state, event);
  }
  // A split can create a child whose own events were skipped and whose prune then found it unclosed;
  // the pre-scan already proved the child is gone at the end of the branch.
  for (const id of scan.skip) state.threads.delete(id);
  state.seq = Math.max(state.seq, scan.maxSeq);
  promoteOversight(state);
  retitleLegacyOversight(state);
  return state;
}

/**
 * Sessions that predate the flag: after the replay, the newest still-open thread titled exactly
 * "Oversight" becomes the permanent one. Closed history never qualifies, so an old closed topic
 * thread stays closed and a later open one takes the pin.
 */
function promoteOversight(state: BoardState): void {
  const threads = [...state.threads.values()];
  if (threads.some(thread => thread.kind === "oversight")) return;
  const candidate = threads
    .filter(thread => thread.status === "open" && thread.kind === "topic" && thread.title.trim() === "Oversight")
    .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))[0];
  if (candidate) candidate.kind = "oversight";
}

/**
 * Default oversight title is `General`, but a transcript written under the old default carries
 * `Oversight` in its create event, so replay renames the pinned thread. Idempotent; other titles
 * and the seeded first message are left alone.
 */
function retitleLegacyOversight(state: BoardState): void {
  for (const thread of state.threads.values()) {
    if (thread.kind === "oversight" && thread.title.trim() === "Oversight") thread.title = "General";
  }
}

export function buildCreateEvent(
  state: BoardState,
  title: string,
  now: number,
  plan?: PlanMeta,
  oversight?: boolean,
): CreateEvent {
  return {
    v: EVENT_VERSION,
    kind: "create",
    id: `t${state.seq + 1}`,
    title,
    at: now,
    ...(plan ? { plan } : {}),
    ...(oversight ? { oversight: true as const } : {}),
  };
}

/** The permanent Oversight thread: a flagged create under the next free thread id. */
export function buildOversightThreadEvent(state: BoardState, now: number): CreateEvent {
  return buildCreateEvent(state, "General", now, undefined, true);
}

export function buildOpenEvent(
  state: BoardState,
  title: string,
  text: string,
  html: string | undefined,
  now: number,
  plan?: PlanMeta,
): OpenEvent {
  return {
    v: EVENT_VERSION,
    kind: "open",
    id: `t${state.seq + 1}`,
    title,
    text,
    at: now,
    ...(html ? { html } : {}),
    ...(plan ? { plan } : {}),
  };
}

export function buildProposeEvent(
  id: string,
  path: string,
  text: string,
  html: string,
  now: number,
  query?: readonly string[],
): ProposeEvent {
  return {
    v: EVENT_VERSION,
    kind: "propose",
    id,
    path,
    text,
    html,
    at: now,
    ...(query === undefined || query.length === 0 ? {} : { query: [...query] }),
  };
}

export function buildDeadlineEvent(id: string, muted: boolean, now: number): DeadlineEvent {
  return { v: EVENT_VERSION, kind: "deadline", id, muted, at: now };
}

export function buildPromoteEvent(id: string, path: string, now: number): PromoteEvent {
  return { v: EVENT_VERSION, kind: "promote", id, plan: { path }, at: now };
}

export function buildSplitEvent(parentId: string, parts: readonly SplitPart[], now: number): SplitEvent {
  return { v: EVENT_VERSION, kind: "split", id: parentId, parts: [...parts], at: now };
}

export function buildPostEvent(
  id: string,
  text: string,
  html: string | undefined,
  now: number,
  label?: string,
  notice?: NoticeKind,
): PostEvent {
  return {
    v: EVENT_VERSION,
    kind: "post",
    id,
    text,
    at: now,
    ...(html ? { html } : {}),
    ...(label ? { label } : {}),
    ...(notice === undefined ? {} : { notice }),
  };
}

export function buildReplyEvent(
  id: string,
  text: string,
  now: number,
  data?: Record<string, unknown>,
  notice?: NoticeKind,
): ReplyEvent {
  return {
    v: EVENT_VERSION,
    kind: "reply",
    id,
    text,
    at: now,
    ...(data ? { data } : {}),
    ...(notice === undefined ? {} : { notice }),
  };
}

/** The board's automated Operator prompt for an empty-field QUESTION discuss; never an answer. */
export function buildAutomatedOperatorEvent(id: string, text: string, now: number): ReplyEvent {
  return { v: EVENT_VERSION, kind: "reply", id, text, automated: true, at: now };
}

export function buildRecallEvent(id: string, rowAt: number, text: string, now: number): RecallEvent {
  return { v: EVENT_VERSION, kind: "recall", id, rowAt, text, at: now };
}

export function buildAdvisorEvent(id: string, text: string, now: number): AdvisorEvent {
  return { v: EVENT_VERSION, kind: "advisor", id, text, at: now };
}

export function buildDecisionEvent(id: string, call: DecisionCall, text: string, now: number): DecisionEvent {
  return { v: EVENT_VERSION, kind: "decision", id, call, text, at: now };
}

/** The board's own close-request form: only this message marker makes a `close` answer close. */
export function buildCloseRequestEvent(id: string, now: number): PostEvent {
  return {
    v: EVENT_VERSION,
    kind: "post",
    id,
    text: CLOSE_REQUEST_TEXT,
    html: closeRequestHtml(),
    closeRequest: true,
    at: now,
  };
}

/** A QUESTION close request: the proposed answer is durable and shown read-only beside the radios. */
export function buildQuestionCloseRequestEvent(id: string, answer: string, now: number): PostEvent {
  const proposedAnswer = sanitizeText(answer.replace(/\r\n?/g, "\n")).trim();
  return {
    v: EVENT_VERSION,
    kind: "post",
    id,
    text: QUESTION_CLOSE_REQUEST_TEXT,
    html: questionCloseHtml(proposedAnswer),
    closeRequest: true,
    proposedAnswer,
    at: now,
  };
}

export function buildCloseEvent(id: string, now: number, closeAnswer?: string): CloseEvent {
  const cleaned = closeAnswer === undefined ? undefined : sanitizeText(closeAnswer.replace(/\r\n?/g, "\n")).trim();
  return {
    v: EVENT_VERSION,
    kind: "close",
    id,
    ...(cleaned === undefined || cleaned === "" ? {} : { closeAnswer: cleaned }),
    at: now,
  };
}

/** Open a QUESTION thread linked to one parent form field; the id is the next board number. */
export function buildQuestionEvent(
  state: BoardState,
  parentId: string,
  field: string,
  label: string,
  now: number,
): QuestionEvent {
  const cleanField = sanitizeText(field).trim();
  const cleanLabel = sanitizeText(label).trim();
  return {
    v: EVENT_VERSION,
    kind: "question",
    id: `t${state.seq + 1}`,
    title: questionTitle(cleanField, cleanLabel),
    parentId,
    field: cleanField,
    label: cleanLabel,
    at: now,
  };
}

export function buildPruneEvent(threads: readonly string[], seq: number, now: number): PruneEvent {
  return { v: EVENT_VERSION, kind: "prune", threads: [...threads], seq, at: now };
}

export function buildTrimEvent(id: string, drop: number, now: number): TrimEvent {
  return { v: EVENT_VERSION, kind: "trim", id, drop, at: now };
}

export function buildCostEvent(
  id: string,
  runId: string,
  cost: number,
  now: number,
  tokens?: number,
  source?: CostEventSource,
): CostEvent {
  return {
    v: EVENT_VERSION,
    kind: "cost",
    id,
    runId,
    cost,
    at: now,
    ...(tokens === undefined ? {} : { tokens }),
    ...(source === undefined ? {} : { source }),
  };
}

export function buildBudgetEvent(
  id: string,
  caps: BudgetCaps | null,
  now: number,
  elapsedMs = 0,
): BudgetEvent {
  return {
    v: EVENT_VERSION,
    kind: "budget",
    id,
    tokens: caps?.tokens ?? null,
    cost: caps?.cost ?? null,
    seconds: caps?.seconds ?? null,
    elapsedMs: Math.max(0, Math.floor(elapsedMs)),
    at: now,
  };
}

export function buildBudgetTimeEvent(id: string, elapsedMs: number, now: number): BudgetTimeEvent {
  return { v: EVENT_VERSION, kind: "budget-time", id, elapsedMs: Math.max(0, Math.floor(elapsedMs)), at: now };
}

/** Open the permanent TODO thread; the caller checks none exists before appending. */
export function buildTodoThreadEvent(state: BoardState, now: number, id = `t${state.seq + 1}`): TodoThreadEvent {
  return { v: EVENT_VERSION, kind: "todo", id, title: "TODO", at: now };
}

export function buildTodoActorEvent(id: string, source: TodoActorSource, now: number): TodoActorEvent {
  return { v: EVENT_VERSION, kind: "todo-actor", id, source, at: now };
}

export function buildTodoTaskBudgetEvent(
  id: string,
  task: string,
  caps: BudgetCaps | null,
  now: number,
  elapsedMs = 0,
): TodoTaskBudgetEvent {
  return {
    v: EVENT_VERSION,
    kind: "todo-task-budget",
    id,
    task,
    tokens: caps?.tokens ?? null,
    cost: caps?.cost ?? null,
    seconds: caps?.seconds ?? null,
    elapsedMs: Math.max(0, Math.floor(elapsedMs)),
    at: now,
  };
}

export function buildTodoTaskTimeEvent(
  id: string,
  task: string,
  elapsedMs: number,
  now: number,
): TodoTaskTimeEvent {
  return {
    v: EVENT_VERSION,
    kind: "todo-task-time",
    id,
    task,
    elapsedMs: Math.max(0, Math.floor(elapsedMs)),
    at: now,
  };
}

export function buildTodoCompletionEvent(
  id: string,
  task: string,
  completedAt: number | null,
  now: number,
): TodoCompletionEvent {
  return { v: EVENT_VERSION, kind: "todo-completion", id, task: task.trim(), completedAt, at: now };
}

export const DRAFT_TYPE = "omp-viboard-draft";

export interface DraftEvent {
  v: 1;
  id: string;
  text: string;
  at: number;
}

export function buildDraftEvent(id: string, text: string, now: number): DraftEvent {
  return { v: EVENT_VERSION, id, text, at: now };
}

export function parseDraftEvent(value: unknown): DraftEvent | undefined {
  if (!isPlainObject(value)) return undefined;
  if (value.v !== EVENT_VERSION) return undefined;
  if (!isThreadId(value.id)) return undefined;
  if (typeof value.text !== "string" || value.text.length > MAX_MESSAGE) return undefined;
  if (typeof value.at !== "number" || !Number.isFinite(value.at)) return undefined;
  return { v: EVENT_VERSION, id: value.id, text: value.text, at: value.at };
}

export function rebuildDrafts(entries: Iterable<unknown>): Map<string, string> {
  const drafts = new Map<string, string>();
  for (const entry of entries) {
    if (!isPlainObject(entry)) continue;
    if (entry.type !== "custom" || entry.customType !== DRAFT_TYPE) continue;
    const draft = parseDraftEvent(entry.data);
    if (!draft) continue;
    if (draft.text === "") drafts.delete(draft.id);
    else drafts.set(draft.id, draft.text);
  }
  return drafts;
}

export const PANE_SHAPE_TYPE = "omp-viboard-pane-shape";
/** Durable key sharing one pane shape across every runtime-only IRC worker mirror. */
export const PANE_SHAPE_MIRROR_KEY = "__worker__";
export const PANE_PERCENT_MIN = 20;
export const PANE_PERCENT_MAX = 80;

export interface PaneShape {
  leftColumnPercent: number;
  threadsPercent: number;
  conversationPercent: number;
}

export interface PaneShapeEvent {
  v: 1;
  id: string;
  shape: PaneShape | null;
  at: number;
}

export function isPaneShapeKey(value: unknown): value is string {
  return value === PANE_SHAPE_MIRROR_KEY || isThreadId(value);
}

function clampPanePercent(value: number): number {
  return Math.round(Math.max(PANE_PERCENT_MIN, Math.min(PANE_PERCENT_MAX, value)) * 100) / 100;
}

export function buildPaneShapeEvent(id: string, shape: PaneShape | null, now: number): PaneShapeEvent {
  return {
    v: EVENT_VERSION,
    id,
    shape:
      shape === null
        ? null
        : {
            leftColumnPercent: clampPanePercent(shape.leftColumnPercent),
            threadsPercent: clampPanePercent(shape.threadsPercent),
            conversationPercent: clampPanePercent(shape.conversationPercent),
          },
    at: now,
  };
}

function parsePanePercent(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  if (value < PANE_PERCENT_MIN || value > PANE_PERCENT_MAX) return undefined;
  return Math.round(value * 100) / 100;
}

export function parsePaneShapeEvent(value: unknown): PaneShapeEvent | undefined {
  if (!isPlainObject(value)) return undefined;
  if (value.v !== EVENT_VERSION) return undefined;
  if (!isPaneShapeKey(value.id)) return undefined;
  if (typeof value.at !== "number" || !Number.isFinite(value.at)) return undefined;
  let shape: PaneShape | null;
  if (value.shape === null) shape = null;
  else {
    if (!isPlainObject(value.shape)) return undefined;
    const leftColumnPercent = parsePanePercent(value.shape.leftColumnPercent);
    const threadsPercent = parsePanePercent(value.shape.threadsPercent);
    const conversationPercent = parsePanePercent(value.shape.conversationPercent);
    if (leftColumnPercent === undefined || threadsPercent === undefined || conversationPercent === undefined) {
      return undefined;
    }
    shape = { leftColumnPercent, threadsPercent, conversationPercent };
  }
  return { v: EVENT_VERSION, id: value.id, shape, at: value.at };
}

export function rebuildPaneShapes(entries: Iterable<unknown>): Map<string, PaneShape> {
  const shapes = new Map<string, PaneShape>();
  for (const entry of entries) {
    if (!isPlainObject(entry)) continue;
    if (entry.type !== "custom" || entry.customType !== PANE_SHAPE_TYPE) continue;
    const event = parsePaneShapeEvent(entry.data);
    if (!event) continue;
    if (event.shape === null) shapes.delete(event.id);
    else shapes.set(event.id, event.shape);
  }
  return shapes;
}

export function openThreads(state: BoardState): Thread[] {
  return [...state.threads.values()].filter(thread => thread.status === "open");
}

/** A QUESTION thread's title: the field label when it has one, else the field name, capped. */
export function questionTitle(field: string, label: string): string {
  const collapsed = (text: string): string => sanitizeText(text).replace(/\s+/g, " ").trim();
  const raw = collapsed(label) || collapsed(field);
  return raw.length <= MAX_TITLE ? raw : raw.slice(0, MAX_TITLE).trimEnd();
}

/** The exact placeholder painted on a parent field locked by an open QUESTION thread. */
export function questionLockText(id: string): string {
  return `[${id}] QUESTION opened to generate an answer. Discuss there.`;
}

export interface QuestionLinkView {
  id: string;
  parentId: string;
  field: string;
  label: string;
  status: Thread["status"];
  /** A closed QUESTION thread's accepted answer clipped to MAX_QUESTION_ANSWER, else undefined. */
  answer: string | undefined;
  clipped: boolean;
}

/** Direct QUESTION children of one parent, oldest first; only explicit closeAnswer fills an answer. */
export function questionLinksFor(state: BoardState, parentId: string): QuestionLinkView[] {
  const children: Array<{ thread: Thread; link: QuestionLink }> = [];
  for (const thread of state.threads.values()) {
    const link = thread.questionLink;
    if (thread.kind === "question" && link !== undefined && link.parentId === parentId) {
      children.push({ thread, link });
    }
  }
  children.sort(
    (a, b) => a.thread.createdAt - b.thread.createdAt || Number(a.thread.id.slice(1)) - Number(b.thread.id.slice(1)),
  );
  return children.map(({ thread, link }) => {
    let answer: string | undefined;
    let clipped = false;
    if (thread.status === "closed" && thread.closeAnswer !== undefined) {
      if (thread.closeAnswer.length > MAX_QUESTION_ANSWER) {
        answer = thread.closeAnswer.slice(0, MAX_QUESTION_ANSWER);
        clipped = true;
      } else answer = thread.closeAnswer;
    }
    return {
      id: thread.id,
      parentId: link.parentId,
      field: link.field,
      label: link.label,
      status: thread.status,
      answer,
      clipped,
    };
  });
}

/** Direct open QUESTION children of one parent, oldest first. */
export function openQuestionThreadsFor(state: BoardState, parentId: string): Thread[] {
  return [...state.threads.values()]
    .filter(
      thread =>
        thread.status === "open" && thread.kind === "question" && thread.questionLink?.parentId === parentId,
    )
    .sort((a, b) => a.createdAt - b.createdAt || Number(a.id.slice(1)) - Number(b.id.slice(1)));
}

/** Ids of one parent's direct open QUESTION children, oldest first. */
export function openQuestionChildIds(state: BoardState, parentId: string): string[] {
  return openQuestionThreadsFor(state, parentId).map(thread => thread.id);
}

/**
 * A thread the operator opened but has not written in yet: its only row is the title echo the
 * create event produces (`applyEvent` opens a `create` on its title), or for a QUESTION the
 * Director-authored opening row carrying the field question. The agent must not see such a draft
 * until the operator sends the first message; the operator still sees it on the board.
 */
export function awaitingOperator(thread: Thread): boolean {
  if (thread.kind === "oversight" || thread.kind === "todo") return false;
  const only = thread.messages[0];
  if (thread.messages.length !== 1 || only === undefined) return false;
  if (thread.kind === "question") return only.author === "director";
  return only.author === "operator" && only.text === thread.title;
}

export interface ClosedThreadPruneOptions {
  /** Clock for the age trigger and the event stamp. */
  now: number;
  /** Seconds a closed thread may age before pruning; `0` disables the age trigger. */
  retentionSeconds: number;
  /** Newest closed threads to keep; `0` disables the count cap. */
  retentionMax: number;
  /** Closed ids the caller must keep, such as one with queued operator input. */
  protectedIds?: ReadonlySet<string>;
}

export interface ClosedThreadPrunePlan {
  /** Closed thread ids to prune, oldest close first. */
  ids: string[];
  /** The event to append; absent when `ids` is empty. */
  event?: PruneEvent;
}

/** When a closed thread closed, falling back to its newest row or creation for legacy rows. */
function closedThreadAt(thread: Thread): number {
  return thread.closedAt ?? thread.messages.at(-1)?.at ?? thread.createdAt;
}

/** Closed board threads eligible for pruning: never Oversight, TODO, or IRC mirrors. */
function isPrunableClosedThread(thread: Thread): boolean {
  if (thread.status !== "closed") return false;
  return thread.kind !== "oversight" && thread.kind !== "todo" && thread.kind !== "irc";
}

/**
 * A closed QUESTION whose accepted answer still has an open parent form to backfill: pruning it
 * would lose the answer before the operator submits the parent. Once the parent is answered
 * (no active form) or closed, the question prunes normally.
 */
function holdsPendingBackfill(state: BoardState, thread: Thread): boolean {
  if (thread.kind !== "question" || thread.closeAnswer === undefined) return false;
  const parentId = thread.questionLink?.parentId;
  if (parentId === undefined) return false;
  const parent = state.threads.get(parentId);
  if (parent === undefined || parent.status !== "open") return false;
  return activeFormMessage(parent) !== undefined;
}

/** Plan the closed-thread prune: aged threads first, then the newest-count cap as a backstop. */
export function planClosedThreadPrune(
  state: BoardState,
  options: ClosedThreadPruneOptions,
): ClosedThreadPrunePlan {
  const protectedIds = options.protectedIds;
  const closed = [...state.threads.values()].filter(
    thread =>
      isPrunableClosedThread(thread) &&
      !protectedIds?.has(thread.id) &&
      !holdsPendingBackfill(state, thread),
  );
  const selected = new Set<string>();
  if (options.retentionSeconds > 0) {
    const cutoff = options.now - options.retentionSeconds * 1_000;
    for (const thread of closed) if (closedThreadAt(thread) <= cutoff) selected.add(thread.id);
  }
  if (options.retentionMax > 0) {
    const newestFirst = [...closed].sort(
      (a, b) => closedThreadAt(b) - closedThreadAt(a) || Number(b.id.slice(1)) - Number(a.id.slice(1)),
    );
    for (let index = options.retentionMax; index < newestFirst.length; index += 1) {
      selected.add(newestFirst[index]!.id);
    }
  }
  const ids = [...selected].sort(
    (a, b) =>
      closedThreadAt(state.threads.get(a)!) - closedThreadAt(state.threads.get(b)!) ||
      Number(a.slice(1)) - Number(b.slice(1)),
  );
  if (ids.length === 0) return { ids };
  const seq = Math.max(state.seq, ...ids.map(id => Number(id.slice(1))));
  return { ids, event: buildPruneEvent(ids, seq, options.now) };
}

export interface ThreadTrimOptions {
  /** Clock for the event stamp. */
  now: number;
  /** Messages kept per open thread; `0` disables trimming. */
  limit: number;
  /** Caller-known protection, such as queued operator input on this thread. */
  protected?: boolean;
}

/** The synthetic opening row a `create`/`todo` event seeds from the title, never a real operator reply. */
function isOpeningTitleEcho(thread: Thread, index: number, message: Message): boolean {
  if (index !== 0 || message.author !== "operator" || message.at !== thread.createdAt) return false;
  if (message.text === thread.title) return true;
  return thread.kind === "oversight" && thread.title === "General" && message.text.trim() === "Oversight";
}

/** Whether a close-request form row still awaits an operator answer with data. */
function hasPendingCloseRequest(thread: Thread): boolean {
  for (let index = thread.messages.length - 1; index >= 0; index -= 1) {
    if (thread.messages[index]!.closeRequest !== true) continue;
    for (let later = index + 1; later < thread.messages.length; later += 1) {
      const reply = thread.messages[later]!;
      if (reply.author === "operator" && reply.data && Object.keys(reply.data).length > 0) return false;
    }
    return true;
  }
  return false;
}

/**
 * Largest prefix trim that keeps the newest row, the latest director proposal/form, the newest
 * operator row, and any live form; `0` when nothing can be dropped.
 */
function maxTrimDrop(thread: Thread): number {
  const length = thread.messages.length;
  if (length <= 1) return 0;
  let limit = length - 1;
  const active = activeFormMessage(thread);
  if (active !== undefined) {
    const index = thread.messages.indexOf(active);
    if (index >= 0) limit = Math.min(limit, index);
  }
  for (let index = length - 1; index >= 0; index -= 1) {
    const message = thread.messages[index]!;
    if (message.author === "director" && (message.choice === "plan" || formHtml(message) !== undefined)) {
      limit = Math.min(limit, index);
      break;
    }
  }
  for (let index = length - 1; index >= 0; index -= 1) {
    const message = thread.messages[index]!;
    if (message.author !== "operator" || isOpeningTitleEcho(thread, index, message)) continue;
    limit = Math.min(limit, index);
    break;
  }
  return Math.max(0, limit);
}

/**
 * Plan one open thread's trim: over the limit, drop oldest rows to 80%; never while a live form,
 * plan review, pending close request, queued input, or a protected row would be removed.
 */
export function planThreadTrim(thread: Thread, options: ThreadTrimOptions): TrimEvent | undefined {
  if (options.limit <= 0 || options.protected === true) return undefined;
  if (thread.status !== "open" || thread.kind === "irc") return undefined;
  if (activeFormMessage(thread) !== undefined) return undefined;
  if (thread.kind === "plan" && thread.planStage === "review") return undefined;
  if (hasPendingCloseRequest(thread)) return undefined;
  const length = thread.messages.length;
  if (length <= options.limit) return undefined;
  const target = Math.max(1, Math.floor(options.limit * 0.8));
  const desired = length - target;
  if (desired < 1) return undefined;
  const drop = Math.min(desired, maxTrimDrop(thread));
  if (drop < 1) return undefined;
  return buildTrimEvent(thread.id, drop, options.now);
}

export type ThreadSort = "created" | "activity";

/** Fixed group order: OVERSIGHT, TODO, topic, plan, QUESTION (plan-linked ones nest under their plan), IRC. */
export const KIND_RANK: Record<Thread["kind"], number> = {
  oversight: 0,
  todo: 1,
  topic: 2,
  plan: 3,
  question: 4,
  irc: 5,
};

/**
 * Group by kind (oversight, TODO, topic, plan, IRC), then within a group either oldest-created first
 * (`created`) or last activity first (`activity`); id breaks ties. Plan-linked QUESTIONs follow
 * their plan depth-first (siblings sorted, nested children after their parent); QUESTIONs rooted at
 * a topic, an absent or closed parent, or a malformed cycle stay in the flattened QUESTION group.
 */
export function orderedThreads(threads: readonly Thread[], sort: ThreadSort = "activity"): Thread[] {
  const compare = (a: Thread, b: Thread): number => {
    const group = KIND_RANK[a.kind] - KIND_RANK[b.kind];
    if (group !== 0) return group;
    if (sort === "created") {
      const born = a.createdAt - b.createdAt;
      if (born !== 0) return born;
    } else {
      const delta = (b.messages.at(-1)?.at ?? b.createdAt) - (a.messages.at(-1)?.at ?? a.createdAt);
      if (delta !== 0) return delta;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  };
  const byId = new Map(threads.map(thread => [thread.id, thread]));
  const childrenOf = new Map<string, Thread[]>();
  for (const thread of threads) {
    if (thread.kind !== "question") continue;
    const parentId = thread.questionLink?.parentId;
    if (parentId === undefined) continue;
    const parent = byId.get(parentId);
    if (parent === undefined || parent.status !== "open") continue;
    const list = childrenOf.get(parentId) ?? [];
    list.push(thread);
    childrenOf.set(parentId, list);
  }
  for (const list of childrenOf.values()) list.sort(compare);
  const out: Thread[] = [];
  const visited = new Set<string>();
  const emitQuestion = (thread: Thread): void => {
    if (visited.has(thread.id)) return;
    visited.add(thread.id);
    out.push(thread);
    for (const child of childrenOf.get(thread.id) ?? []) emitQuestion(child);
  };
  const roots = threads.filter(thread => thread.kind !== "question").sort(compare);
  const beforeQuestionRank = roots.filter(thread => KIND_RANK[thread.kind] <= KIND_RANK.question);
  const afterQuestionRank = roots.filter(thread => KIND_RANK[thread.kind] > KIND_RANK.question);
  for (const root of beforeQuestionRank) {
    if (visited.has(root.id)) continue;
    visited.add(root.id);
    out.push(root);
    if (root.kind === "plan") for (const child of childrenOf.get(root.id) ?? []) emitQuestion(child);
  }
  // Topic-rooted, orphaned, closed-parent and cyclic QUESTIONs keep the flattened rank-4 group.
  for (const question of threads.filter(thread => thread.kind === "question").sort(compare)) {
    if (visited.has(question.id)) continue;
    visited.add(question.id);
    out.push(question);
  }
  for (const root of afterQuestionRank) {
    if (visited.has(root.id)) continue;
    visited.add(root.id);
    out.push(root);
  }
  return out;
}

export function orderedOpenThreads(state: BoardState, sort: ThreadSort = "activity"): Thread[] {
  return orderedThreads(openThreads(state), sort);
}

export function lastMessage(thread: Thread): Message {
  return thread.messages[thread.messages.length - 1];
}

export function lastAuthor(thread: Thread): Author {
  return lastMessage(thread).author;
}

/** A session notice records host/system state and speaks for neither side; operator gestures do. */
function isSessionNotice(message: Message): boolean {
  if (message.label === COMPACTION_LABEL) return true;
  return message.notice !== undefined && message.notice !== "update" && message.notice !== "review";
}

/** An actor note records a model's words (advisor notes or judge decisions) and speaks for neither side. */
export function isActorNote(message: Message): boolean {
  return message.author === "advisor" || message.author === "decision";
}

/**
 * Newest message that is not a session notice or an actor note; a compaction, gate, error or
 * Budget row marks the session and an advisor or decision row speaks for no side, so neither
 * decides who moves next. Update and review rows are operator gestures and do count.
 */
export function lastReplyMessage(thread: Thread): Message {
  for (let i = thread.messages.length - 1; i >= 0; i -= 1) {
    const message = thread.messages[i];
    if (isSessionNotice(message) || isActorNote(message)) continue;
    return message;
  }
  return thread.messages[0];
}

/**
 * Comparison form of a message body: inline markdown emphasis/code markers out, whitespace collapsed,
 * lowercased. The post/mirror pair of one reply differs by exactly these.
 */
export function compareText(text: string): string {
  return text
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Distinct words of a comparison form; punctuation splits, so a dotted version splits too. */
function compareWords(text: string): Set<string> {
  return new Set(text.split(/[^\p{L}\p{N}]+/u).filter(word => word !== ""));
}

/** Token-set Jaccard similarity of two bodies, 0..1. */
export function textSimilarity(a: string, b: string): number {
  const left = compareWords(compareText(a));
  const right = compareWords(compareText(b));
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  const union = left.size + right.size - shared;
  return union === 0 ? 0 : shared / union;
}

/** A body shorter than this is cheap to read twice, so only the exact rule collapses it. */
const NEAR_DUPLICATE_MIN_CHARS = 120;
/** Conservative: the quoted post/mirror pair measures 0.932, a shared-opening follow-up 0.25. */
const NEAR_DUPLICATE_SIMILARITY = 0.9;

/** Whether two bodies are the same reply in different clothes: markdown, a SHA, a word or two. */
export function nearDuplicate(a: string, b: string): boolean {
  const left = compareText(a);
  const right = compareText(b);
  if (left.length < NEAR_DUPLICATE_MIN_CHARS || right.length < NEAR_DUPLICATE_MIN_CHARS) return false;
  return textSimilarity(a, b) >= NEAR_DUPLICATE_SIMILARITY;
}

/** One host advisor note as the transcript carries it; unknown fields are dropped on the way in. */
export interface AdvisorNote {
  note: string;
  severity?: string;
  advisor?: string;
  turnsAgo?: number;
}

/**
 * The notes a custom message's `details` carries; a malformed message or note reads as none.
 * `details` belongs to the host, so every step is narrowed before use.
 */
export function advisorNotesOf(value: unknown): AdvisorNote[] {
  if (typeof value !== "object" || value === null) return [];
  const details = Reflect.get(value, "details");
  if (typeof details !== "object" || details === null) return [];
  const notes = Reflect.get(details, "notes");
  if (!Array.isArray(notes)) return [];
  const out: AdvisorNote[] = [];
  for (const note of notes) {
    if (typeof note !== "object" || note === null) continue;
    const text = Reflect.get(note, "note");
    if (typeof text !== "string") continue;
    const severity = Reflect.get(note, "severity");
    const advisor = Reflect.get(note, "advisor");
    const turnsAgo = Reflect.get(note, "turnsAgo");
    out.push({
      note: text,
      ...(typeof severity === "string" ? { severity } : {}),
      ...(typeof advisor === "string" ? { advisor } : {}),
      ...(typeof turnsAgo === "number" && Number.isFinite(turnsAgo) ? { turnsAgo } : {}),
    });
  }
  return out;
}

/** The host's rank labels; a note without a severity is its plain `Note` rank. */
const ADVISOR_RANKS: Readonly<Record<string, string>> = { blocker: "Blocker", concern: "Concern", nit: "Nit" };

/**
 * One markdown line per note: `**Concern** · <note> — <advisor> (T-2)`, with the source and the
 * age only when the note carries them. Blank notes are skipped; "" when nothing survives.
 */
export function formatAdvisorNotes(notes: readonly AdvisorNote[]): string {
  const lines: string[] = [];
  for (const note of notes) {
    const text = sanitizeText(note.note).replace(/\s+/g, " ").trim();
    if (text === "") continue;
    const rank = ADVISOR_RANKS[note.severity ?? ""] ?? "Note";
    const advisor = note.advisor === undefined ? "" : note.advisor.replace(/\s+/g, " ").trim();
    // The host's `default` advisor is the implicit one; it never shows as a name.
    const source = advisor === "" || advisor === "default" ? "" : ` — ${advisor}`;
    const age = note.turnsAgo === undefined ? "" : ` (T-${note.turnsAgo})`;
    lines.push(`**${rank}** · ${text}${source}${age}`);
  }
  return lines.join("\n");
}

/** Fenced code dropped, inline code blanked: code is not prose the operator is asked about. */
export function proseOnly(text: string): string {
  return text
    .split(FENCED)
    .map((part, index) => (index % 2 === 1 ? "" : part.replace(/`[^`\n]*`/g, " ")))
    .join("");
}

/** Phrases that ask the operator for a decision even without a trailing question mark. */
const ASK_PHRASES = [
  "should i",
  "shall i",
  "do you want me to",
  "would you like me to",
  "your call",
  "your preference",
  "your decision",
  "which one",
  "which do you",
  "pick one",
  "choose one",
  "need your",
  "awaiting your",
  "waiting on you",
  "waiting for your",
  "confirm which",
] as const;

/** The prose's non-empty trimmed lines, once fenced and inline code are out of the way. */
function proseLines(text: string): string[] {
  return proseOnly(text)
    .split("\n")
    .map(part => part.trim())
    .filter(part => part !== "");
}

/** Whether one prose line asks the operator something; `mid` also accepts a question mark mid-line. */
function asks(line: string, mid = false): boolean {
  const lower = line.toLowerCase();
  return (
    line.endsWith("?") ||
    (mid && /\?\s+[A-Z0-9]/.test(line)) ||
    ASK_PHRASES.some(phrase => lower.includes(phrase))
  );
}

/** Whether the turn's last non-empty prose line asks the operator something. */
export function awaitingInput(text: string): boolean {
  const line = proseLines(text).at(-1);
  return line !== undefined && asks(line);
}

/** Whether any prose line asks the operator something, wherever it sits in the message. */
export function asksQuestion(text: string): boolean {
  return proseLines(text).some(line => asks(line, true));
}

/** The first `ASK_PHRASES` entry in the prose, or undefined when only a question mark matched. */
export function askPhrase(text: string): string | undefined {
  for (const line of proseLines(text)) {
    const lower = line.toLowerCase();
    const phrase = ASK_PHRASES.find(entry => lower.includes(entry));
    if (phrase !== undefined) return phrase;
  }
  return undefined;
}

/**
 * Whether the operator's move comes next: never on Oversight or an IRC mirror, a plan in review,
 * and on a topic an open form or a director reply whose last prose line asks the operator
 * something. A fresh topic and a director closing statement wait on the agent instead.
 */
export function awaitsOperator(thread: Thread): boolean {
  if (thread.kind === "oversight" || thread.kind === "irc") return false;
  if (thread.kind === "plan") return thread.planStage === "review";
  if (activeFormMessage(thread) !== undefined) return true;
  const last = lastReplyMessage(thread);
  return last.author === "director" && awaitingInput(last.text);
}

/** A judge's 0..(levels-1) level index as a 0..100 score; anything unusable reads as 0. */
export function hungerScore(score: unknown, levels: number): number {
  if (typeof score !== "number" || !Number.isFinite(score) || levels < 2) return 0;
  return Math.round(Math.max(0, Math.min(1, score / (levels - 1))) * 100);
}

/** Human-facing speaker label, used by tool text and the conversation pane. */
export function authorLabel(author: Author): "Director" | "Operator" | "Advisor" | "Decision" {
  if (author === "director") return "Director";
  if (author === "advisor") return "Advisor";
  if (author === "decision") return "Decision";
  return "Operator";
}

/** A notice speaks for neither side, so tool text labels it `Notice`; every other row names its author. */
export function speakerWord(message: Message): string {
  if (message.notice !== undefined || message.label === COMPACTION_LABEL) return "Notice";
  return authorLabel(message.author);
}

const FORM_BLOCK = /<form\b[\s\S]*?<\/form>/i;
const FORM_BLOCKS = /<form\b[\s\S]*?<\/form>/gi;
const FORM_TAG =
  /<\/?(?:form|label|input|select|option|optgroup|textarea|fieldset|legend|button|datalist)\b[^>]*>/gi;
/** Fenced code is prose, never protocol markup; keep it byte-for-byte. */
const FENCED = /(```[\s\S]*?```|~~~[\s\S]*?~~~)/g;

/** Run `transform` only outside fenced code blocks. */
function outsideFences(text: string, transform: (part: string) => string): string {
  return text
    .split(FENCED)
    .map((part, index) => (index % 2 === 1 ? part : transform(part)))
    .join("");
}

/** First form block outside fenced code. */
function messageForm(text: string): string | undefined {
  for (const [index, part] of text.split(FENCED).entries()) {
    if (index % 2 === 1) continue;
    const match = part.match(FORM_BLOCK);
    if (match) return match[0];
  }
  return undefined;
}

/** A message is immutable once appended, so its form scan is computed once. */
const FORM_HTML_CACHE = new WeakMap<Message, string | undefined>();

/** A director message's form: its `html` field, else the first named <form> block in its text. */
export function formHtml(message: Message): string | undefined {
  if (message.author !== "director") return undefined;
  if (FORM_HTML_CACHE.has(message)) return FORM_HTML_CACHE.get(message);
  const html = message.html || messageForm(message.text);
  const accepted = html === undefined || html.length > MAX_HTML || !hasNamedFormControl(html) ? undefined : html;
  FORM_HTML_CACHE.set(message, accepted);
  return accepted;
}

/** A line that is nothing but one HTML/XML tag; system reminders and directives arrive this way. */
const MARKUP_LINE = /^\s*<\/?[A-Za-z][\w:.-]*(\s[^<>]*)?>\s*$/;

/** Drop tag-only lines outside fenced code, then collapse the blank runs they leave behind. */
function stripMarkupLines(text: string): string {
  return outsideFences(text, part =>
    part
      .split("\n")
      .filter(line => !MARKUP_LINE.test(line))
      .join("\n")
      .replace(/\n{3,}/g, "\n\n"),
  );
}

/** The message body with form markup removed outside fenced code; empty when the form was all of it. */
export function messageText(message: Message): string {
  // A form fragment without an accepted <form> still must not paint labels/inputs; prose and
  // fenced HTML examples stay as they are.
  const stripped = outsideFences(message.text, part => part.replace(FORM_BLOCKS, "").replace(FORM_TAG, ""));
  return stripMarkupLines(stripped).trim();
}

export function latestFormMessage(thread: Thread): Message | undefined {
  for (let i = thread.messages.length - 1; i >= 0; i -= 1) {
    const message = thread.messages[i]!;
    if (message.author === "director" && formHtml(message)) return message;
  }
  return undefined;
}

/** Keyed on the thread's message count and newest stamp, so a new message re-scans once. */
const ACTIVE_FORM_CACHE = new WeakMap<Thread, { length: number; last: number; value: Message | undefined }>();

/** Latest director form that has no operator form answer after it. */
export function activeFormMessage(thread: Thread): Message | undefined {
  const length = thread.messages.length;
  const last = thread.messages.at(-1)?.at ?? 0;
  const cached = ACTIVE_FORM_CACHE.get(thread);
  if (cached !== undefined && cached.length === length && cached.last === last) return cached.value;
  const value = scanActiveFormMessage(thread);
  ACTIVE_FORM_CACHE.set(thread, { length, last, value });
  return value;
}

function scanActiveFormMessage(thread: Thread): Message | undefined {
  for (let i = thread.messages.length - 1; i >= 0; i -= 1) {
    const message = thread.messages[i]!;
    if (message.author !== "director" || !formHtml(message)) continue;
    // An answered form's answer is queued: the form is off the operator's screen already.
    if (message.answered) return undefined;
    for (let j = i + 1; j < thread.messages.length; j += 1) {
      const later = thread.messages[j]!;
      if (later.author === "operator" && later.data && Object.keys(later.data).length > 0) return undefined;
    }
    return message;
  }
  return undefined;
}

/**
 * A form's answer is submitted and queued: hide the form now, or `formHolds` would hold that very
 * answer forever. The cache keys on count and stamp, which this does not move, so it is dropped here.
 */
export function markFormAnswered(thread: Thread, message: Message): void {
  message.answered = true;
  ACTIVE_FORM_CACHE.delete(thread);
}

export const FORM_INPUT_NOTE =
  "The operator typed this while the ask form is still open. Consider it; if it changes any asked question or option, update the form with viboard_post and html; otherwise treat it as the reply.";

/** A normal Input-pane reply with the form-open instruction appended. */
export function formatFormInput(text: string): string {
  return `${text}\n\n${FORM_INPUT_NOTE}`;
}

/** Whether this reply's body ends with the form-open instruction the Input pane appends. */
export function hasFormNote(message: Message): boolean {
  return message.author === "operator" && messageText(message).endsWith(FORM_INPUT_NOTE);
}

/** The message body without the trailing form-open instruction; the note draws as its own row. */
export function messageBody(message: Message): string {
  const body = messageText(message);
  return hasFormNote(message) ? body.slice(0, -FORM_INPUT_NOTE.length).trimEnd() : body;
}

export const REVIEW_REQUEST =
  "Please review this thread and close it if you agree it can be closed. If something is still open, post the remaining question and keep it open.";

/** The stored row of a review request: the delivered message carries `REVIEW_REQUEST`, the thread reads this. */
export const REVIEW_ROW = "review requested";

/**
 * Whether the operator's newest durable row is a ctrl-r review request. Director posts/replies,
 * advisor rows, and session notices (compaction, gate, error) do not speak for the operator and are
 * skipped; a later operator reply, form answer, or ctrl-u update row supersedes the request. Queued
 * requests are not in `thread.messages`, so they count only after their row commits.
 */
export function operatorRequestedClose(thread: Thread): boolean {
  for (let index = thread.messages.length - 1; index >= 0; index -= 1) {
    const message = thread.messages[index]!;
    if (isActorNote(message) || isSessionNotice(message)) continue;
    if (message.automated === true) continue;
    if (message.author !== "operator") continue;
    return message.notice === "review";
  }
  return false;
}

export function hasForm(thread: Thread): boolean {
  return latestFormMessage(thread) !== undefined;
}

/** `1 thread`, `2 threads`: the count and its noun as the tool text reads it. */
function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export function formatWidgetLines(state: BoardState): string[] | undefined {
  const threads = orderedOpenThreads(state);
  if (threads.length === 0) return undefined;
  const plans = threads.filter(thread => thread.kind === "plan").length;
  // Waiting is the open form the agent is blocked on.
  const waiting = threads.filter(thread => activeFormMessage(thread) !== undefined).length;
  return [
    `ViBoard · ${plural(threads.length, "thread")} · ${plural(plans, "plan")} · ${waiting} waiting · /viboard to open`,
  ];
}

function shorten(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 3)}...`;
}

export function formatList(
  state: BoardState,
  sort: ThreadSort = "created",
  todoCounts?: { completed: number; total: number },
): string {
  const all = orderedOpenThreads(state, sort);
  // The operator's draft threads stay on the board but never reach the agent before its first message.
  const threads = all.filter(thread => !awaitingOperator(thread));
  const hidden = all.length - threads.length;
  if (threads.length === 0) {
    return hidden === 0
      ? "No open ViBoard threads."
      : `No open ViBoard threads you can answer yet (${plural(hidden, "thread")} awaiting the operator's first message).`;
  }
  const lines = [
    hidden === 0
      ? `Open ViBoard threads (${threads.length}):`
      : `Open ViBoard threads (${threads.length}; ${plural(hidden, "thread")} awaiting the operator's first message):`,
  ];
  for (const thread of threads) {
    const count = thread.messages.length;
    const todoTag =
      thread.kind === "todo" && todoCounts !== undefined
        ? ` [todo ${todoCounts.completed}/${todoCounts.total}]`
        : " [todo]";
    const tag =
      thread.kind === "plan"
        ? ` [plan ${thread.planStage ?? "drafting"}]`
        : thread.kind === "oversight"
          ? " [oversight]"
          : thread.kind === "todo"
            ? todoTag
            : thread.kind === "question"
              ? " [question]"
              : "";
    const last = lastMessage(thread);
    const body = messageText(last).replace(/\s+/g, " ").trim();
    const snippet = shorten(body || "[form]", 160);
    lines.push(`- ${thread.id}${tag} "${thread.title}" · ${plural(count, "message")} · last: ${speakerWord(last)} · "${snippet}"`);
  }
  return lines.join("\n");
}

export interface ReadThreadOptions {
  /** Character ceiling for the whole transcript; `Infinity` disables bounding. Default `MAX_READ_CHARS`. */
  limit?: number;
  /** The `local://` spill URL of the complete transcript, named by the omission marker. */
  fullUrl?: string;
  /** Extra header lines for the TODO thread: dynamic subject, counts and open task tags. */
  todo?: string;
}

/** Comma-grouped character count for omission markers. */
function formatChars(count: number): string {
  return String(count).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function omissionRangeMarker(
  first: number,
  last: number,
  count: number,
  chars: number,
  fullUrl: string | undefined,
): string {
  const range = first === last ? `message ${first}` : `messages ${first}-${last}`;
  const headline = `[... ${range} omitted (${plural(count, "message")}, ${formatChars(chars)} chars)`;
  return fullUrl === undefined
    ? `${headline}; the full transcript was not saved. ...]`
    : `${headline}. Full transcript: ${fullUrl} — read it with line selectors, e.g. read ${fullUrl}:1-200. ...]`;
}

function inlineOmissionMarker(messageNumber: number, chars: number, fullUrl: string | undefined): string {
  const headline = `[... ${formatChars(chars)} chars of message ${messageNumber} omitted`;
  return fullUrl === undefined
    ? `${headline}; the full transcript was not saved. ...]`
    : `${headline}. Full transcript: ${fullUrl} ...]`;
}

interface LineSlice {
  /** The kept slice, with a trailing ellipsis when the end was cut. */
  text: string;
  /** Characters of the original formatted line kept in the text. */
  kept: number;
}

/** Opening slice of an oversized formatted message line; cuts at a newline when one fits. */
function clipHeadLine(line: string, budget: number): LineSlice {
  const contentBudget = Math.max(0, budget - 3);
  if (line.length <= contentBudget) return { text: line, kept: line.length };
  const raw = line.slice(0, contentBudget);
  const newline = raw.lastIndexOf("\n");
  const kept = newline > 0 ? raw.slice(0, newline) : raw;
  return { text: `${kept}...`, kept: kept.length };
}

/** Newest tail slice of an oversized formatted message line; cuts at a newline when one fits. */
function clipTailLine(line: string, budget: number): LineSlice {
  if (line.length <= budget) return { text: line, kept: line.length };
  const raw = line.slice(Math.max(0, line.length - budget));
  const newline = raw.indexOf("\n");
  const kept = newline >= 0 && newline < raw.length - 1 ? raw.slice(newline + 1) : raw;
  return { text: kept, kept: kept.length };
}

/**
 * The transcript for one thread. Under `limit` (default `MAX_READ_CHARS`) this is the exact
 * historical format; over it, the header survives, complete messages are taken 1/3 from the
 * opening and 2/3 from the newest end, oversized boundary messages are clipped inline, and the
 * omitted middle range is named with the full transcript's `local://` URL when one exists.
 */
export function formatReadThread(thread: Thread, options: ReadThreadOptions = {}): string {
  const count = thread.messages.length;
  const planSuffix = thread.kind === "plan" ? `, plan ${thread.planPath} · ${thread.planStage ?? "drafting"}` : "";
  const kindSuffix =
    thread.kind === "oversight"
      ? ", oversight"
      : thread.kind === "todo"
        ? ", todo"
        : thread.kind === "question" && thread.questionLink !== undefined
          ? `, question for ${thread.questionLink.parentId} field ${thread.questionLink.field}`
          : "";
  const baseHeader = `Thread ${thread.id} "${thread.title}" (${thread.status}${kindSuffix}${planSuffix}, ${plural(count, "message")}):`;
  const header = options.todo === undefined ? baseHeader : `${baseHeader}\n${options.todo}`;
  const lines = thread.messages.map((message, index) => {
    const body = messageText(message);
    return `[${index + 1}] ${speakerWord(message)}:${body ? ` ${body}` : ""}${formHtml(message) ? " [form]" : ""}`;
  });
  const full = [header, ...lines].join("\n");
  const limit = options.limit ?? MAX_READ_CHARS;
  if (full.length <= limit) return full;
  const available = limit - header.length - 1;
  if (available <= READ_MARKER_ALLOWANCE) return header;
  const bodyBudget = available - READ_MARKER_ALLOWANCE;
  const headBudget = Math.floor(bodyBudget / 3);
  const tailBudget = bodyBudget - headBudget;

  let headCount = 0;
  let headUsed = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const cost = (headCount === 0 ? 0 : 1) + lines[index]!.length;
    if (headUsed + cost > headBudget) break;
    headUsed += cost;
    headCount += 1;
  }
  let tailCount = 0;
  let tailUsed = 0;
  for (let index = lines.length - 1; index >= headCount; index -= 1) {
    const cost = (tailCount === 0 ? 0 : 1) + lines[index]!.length;
    if (tailUsed + cost > tailBudget) break;
    tailUsed += cost;
    tailCount += 1;
  }

  const blocks: string[] = [];
  for (let index = 0; index < headCount; index += 1) blocks.push(lines[index]!);
  const tailBlocks: string[] = [];
  for (let index = lines.length - tailCount; index < lines.length; index += 1) tailBlocks.push(lines[index]!);

  if (headCount === 0 && tailCount === 0 && lines.length === 1) {
    const line = lines[0]!;
    const head = clipHeadLine(line, headBudget);
    const tail = clipTailLine(line, tailBudget);
    const omitted = Math.max(0, line.length - head.kept - tail.kept);
    blocks.push(head.text);
    blocks.push(inlineOmissionMarker(1, omitted, options.fullUrl));
    blocks.push(tail.text);
    return [header, ...blocks].join("\n");
  }

  let uncoveredStart = headCount;
  let uncoveredEnd = lines.length - tailCount - 1;
  if (headCount === 0) {
    const line = lines[0]!;
    const head = clipHeadLine(line, headBudget);
    blocks.push(head.text);
    blocks.push(inlineOmissionMarker(1, line.length - head.kept, options.fullUrl));
    uncoveredStart = 1;
  }
  let tailClip: { marker: string; text: string } | undefined;
  if (tailCount === 0) {
    const index = lines.length - 1;
    const line = lines[index]!;
    const tail = clipTailLine(line, tailBudget);
    tailClip = {
      marker: inlineOmissionMarker(index + 1, line.length - tail.kept, options.fullUrl),
      text: tail.text,
    };
    uncoveredEnd = lines.length - 2;
  }
  if (uncoveredStart <= uncoveredEnd) {
    const omitted = lines.slice(uncoveredStart, uncoveredEnd + 1);
    const chars = omitted.reduce((sum, line) => sum + line.length, 0);
    blocks.push(
      omissionRangeMarker(uncoveredStart + 1, uncoveredEnd + 1, omitted.length, chars, options.fullUrl),
    );
  }
  if (tailClip !== undefined) {
    blocks.push(tailClip.marker);
    blocks.push(tailClip.text);
  }
  blocks.push(...tailBlocks);
  return [header, ...blocks].join("\n");
}

export function formatReplyMessage(thread: Thread, text: string): string {
  return `[ViBoard thread ${thread.id}] ${thread.title}\n\n${text}`;
}

export function formatFormAnswer(data: Record<string, unknown>): string {
  return `User answers:\n${JSON.stringify(data, null, 2)}`;
}

export interface ConversationSize {
  width: number;
  height: number;
}

export function conversationHint(size: ConversationSize | undefined): string {
  if (!size) return "";
  return ` Conversation size: ${size.width} character columns × ${size.height} visible rows (terminal cells). Avoid tables wider than ${size.width} columns; prefer lists.`;
}

export function formatOpenResult(id: string, open: number, size?: ConversationSize): string {
  return `Opened ViBoard thread ${id} (${plural(open, "thread")} open). Post follow-ups with viboard_post; do not poll.${conversationHint(size)}`;
}

export function formatPostResult(id: string, size?: ConversationSize): string {
  return `Posted to ViBoard thread ${id}.${conversationHint(size)}`;
}

/** The form control whose presence marks the board's close request, like `plan_offer`. */
export const CLOSE_REQUEST_FIELD = "close_request";
export type CloseRequestChoice = "close" | "keep";
export const CLOSE_REQUEST_TEXT =
  "Close this thread? The director thinks it is settled; agree to close it, or keep it open.";
export const QUESTION_CLOSE_REQUEST_TEXT =
  "QUESTION close request: accept the proposed answer or keep it open.";
/** The automated Operator prompt posted when discuss opens a QUESTION from an empty field. */
export const QUESTION_EMPTY_PROMPT_TEXT =
  "The operator opened this QUESTION without entering text in the linked field. Explain the linked question and recommend the answer to enter there; then propose it with viboard_close so the operator can accept it.";

/** One radio group; `keep` is preselected so Enter never closes a thread by accident. */
export function closeRequestHtml(): string {
  return `<form>
  <p>Close this thread?</p>
  <label><input type="radio" name="${CLOSE_REQUEST_FIELD}" value="close"> Close the thread</label>
  <label><input type="radio" name="${CLOSE_REQUEST_FIELD}" value="keep" checked> Keep it open</label>
</form>`;
}

function escapeQuestionHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * A QUESTION thread's close form: the proposed answer as read-only escaped prose, an
 * accept/keep radio pair (accept preselected, unlike plain close requests which keep `keep`),
 * and the clarification textarea keep requires.
 */
export function questionCloseHtml(answer: string): string {
  const safe = escapeQuestionHtml(sanitizeText(answer.replace(/\r\n?/g, "\n")));
  return `<form>
  <p>Proposed answer:</p>
  <pre>${safe}</pre>
  <p>Close with this answer or keep it open.</p>
  <label><input type="radio" name="${CLOSE_REQUEST_FIELD}" value="close" checked> Close with this answer</label>
  <label><input type="radio" name="${CLOSE_REQUEST_FIELD}" value="keep"> Keep open</label>
  <textarea name="clarification" placeholder="Clarification (needed when keeping open)" maxlength="${MAX_CLARIFY}"></textarea>
</form>`;
}

/** The answer this form accepts; anything else is a refusal the caller reports without state change. */
export function closeRequestChoice(data: Record<string, unknown>): CloseRequestChoice | undefined {
  const value = data[CLOSE_REQUEST_FIELD];
  return value === "close" || value === "keep" ? value : undefined;
}

export function formatCloseRequestResult(id: string): string {
  return `Close request posted on ViBoard thread ${id}; pending the operator's answer — it stays open until they agree.`;
}

export function formatQuestionCloseRequestResult(id: string): string {
  return `Close request posted on ViBoard QUESTION thread ${id}; proposed answer recorded; pending the operator's accept or reject.`;
}

export function formatCloseByOperatorRequestResult(id: string): string {
  return `Closed ViBoard thread ${id}; the operator's ctrl-r review request supplied their agreement.`;
}

export function formatPlanOpenResult(id: string, path: string, open: number, size?: ConversationSize): string {
  return `Opened ViBoard plan thread ${id} (${plural(open, "thread")}); plan file ${path}; stage drafting — a worker writes it, then viboard_propose posts it for the operator's decision.${conversationHint(size)}`;
}

export function formatProposeResult(id: string, path: string, queryCount = 0): string {
  if (queryCount > 0) {
    return `Plan ${id} is in review on the board (${path}); the operator answers your ${plural(queryCount, "question")} on the form and the answers arrive as a refine pass. Do not implement or close the thread until the refined plan is approved.`;
  }
  return `Plan ${id} is in review on the board (${path}) from the plan file. Wait for the operator's decision; do not implement or close the thread until it arrives.`;
}

export function sanitizeText(value: string): string {
  return value.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
}

export function normalizeTitle(value: unknown): Validation {
  const raw = String(value ?? "").replace(/\r\n?/g, "\n");
  const text = sanitizeText(raw).replace(/\s+/g, " ").trim();
  if (!text) return { ok: false, error: "ViBoard: title is required (max 120 characters)." };
  if (text.length > MAX_TITLE) return { ok: false, error: `ViBoard: title is too long (${text.length} > 120 characters).` };
  return { ok: true, text };
}

export function normalizeMessage(value: unknown): Validation {
  const raw = String(value ?? "").replace(/\r\n?/g, "\n");
  const text = sanitizeText(raw).trim();
  if (!text) return { ok: false, error: "ViBoard: message is required (max 20000 characters)." };
  if (text.length > MAX_MESSAGE) return { ok: false, error: `ViBoard: message is too long (${text.length} > 20000 characters).` };
  return { ok: true, text };
}

/** A plan body: the same hygiene as a message, with the size left to the propose gate's own refusal. */
export function normalizePlanText(value: unknown): Validation {
  const raw = String(value ?? "").replace(/\r\n?/g, "\n");
  const text = sanitizeText(raw).trim();
  if (!text) return { ok: false, error: "ViBoard: plan text is empty; write the plan file or pass the plan as text." };
  return { ok: true, text };
}

export function normalizeHtml(value: unknown): HtmlValidation {
  const html = String(value ?? "").trim();
  if (!html) return { ok: true, html: undefined };
  if (html.length > MAX_HTML) return { ok: false, error: `ViBoard: form is too long (${html.length} > 20000 characters).` };
  if (!/<form\b/i.test(html)) return { ok: false, error: "ViBoard: form must contain one <form>." };
  if (!hasNamedFormControl(html)) return { ok: false, error: "ViBoard: the form needs at least one control with a name." };
  return { ok: true, html };
}

function sanitizeFormValue(value: unknown): unknown {
  if (typeof value === "string") return sanitizeText(value);
  if (Array.isArray(value)) return value.map(sanitizeFormValue);
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value)) out[key] = sanitizeFormValue(nested);
    return out;
  }
  return value;
}

export function sanitizeFormData(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) out[key] = sanitizeFormValue(value);
  return out;
}

/** Operator input held while the director works; it is delivered at its next wait or turn end. */
export interface QueuedInput {
  message: string;
  oversight: boolean;
  /** The thread the input belongs to; its open form holds the item until the answer. */
  threadId?: string;
  /** A form answer: it goes ahead of every queued item, oversight ones included. */
  front?: boolean;
  /** The conversation row the item speaks for; committed at delivery, never carried as a message. */
  rowText?: string;
  /** The row's `data` (a form's answers or a plan decision); committed at delivery. */
  data?: Record<string, unknown>;
  /** The row's notice kind (`review`); committed at delivery. */
  notice?: NoticeKind;
  /** The row is a board-authored Operator prompt; committed with `automated: true`, never acked. */
  automated?: true;
  /** A close-request form answer; `close` closes the thread at commit after the reply row. */
  closeRequest?: CloseRequestChoice;
  /** A QUESTION close acceptance: the proposed answer becomes the thread's durable closeAnswer. */
  closeAnswer?: string;
  /** When it entered the queue; the pending band's age counts from here. */
  queuedAt?: number;
  /** The composer text it carries, restored by a recall; absent for form answers and steers. */
  text?: string;
  /** A `->` deferred prompt: it always queues, even idle or during a wait, and sends at a turn end. */
  deferred?: boolean;
}

/** FIFO; a form answer joins the very front, an oversight message the front behind earlier oversight ones. */
export function enqueueQueued(queue: QueuedInput[], item: QueuedInput): void {
  if (item.front) {
    queue.unshift(item);
    return;
  }
  if (!item.oversight) {
    queue.push(item);
    return;
  }
  let at = 0;
  for (const [index, entry] of queue.entries()) if (entry.oversight) at = index + 1;
  queue.splice(at, 0, item);
}

/** Remove one exact item; false when it is no longer queued. */
export function takeQueued(queue: QueuedInput[], item: QueuedInput): boolean {
  const at = queue.indexOf(item);
  if (at < 0) return false;
  queue.splice(at, 1);
  return true;
}

/** Disjoint counts: oversight items and every other item. */
export function queueCounts(queue: readonly QueuedInput[]): { oversight: number; queued: number } {
  let oversight = 0;
  for (const item of queue) if (item.oversight) oversight += 1;
  return { oversight, queued: queue.length - oversight };
}

/** A composer line starting with these two cells is a deferred prompt, not part of the reply. */
export const QUEUE_MARKER = "->";

/** Whether the line is a deferred prompt: the marker must be its first two characters. */
export function hasQueueMarker(line: string): boolean {
  return line.startsWith(QUEUE_MARKER);
}

/** The prompt a marker line carries: the line without `->` and one following space; undefined when unmarked. */
export function parseQueueMarker(line: string): string | undefined {
  if (!hasQueueMarker(line)) return undefined;
  const rest = line.slice(QUEUE_MARKER.length);
  return rest.startsWith(" ") ? rest.slice(1) : rest;
}

export type ComposerSplit =
  | { ok: true; ordinary: string; marked: string[] }
  | { ok: false; error: string };

/**
 * Split a composer buffer: unmarked lines are one reply, every marker line its own deferred prompt.
 * A marker with no prompt is refused whole, so a half-sent buffer cannot lose its text.
 */
export function splitComposer(text: string): ComposerSplit {
  const ordinary: string[] = [];
  const marked: string[] = [];
  for (const line of text.split("\n")) {
    const prompt = parseQueueMarker(line);
    if (prompt === undefined) {
      ordinary.push(line);
      continue;
    }
    if (prompt.trim() === "") return { ok: false, error: "ViBoard: a -> line needs a prompt after the marker." };
    marked.push(prompt);
  }
  return { ok: true, ordinary: ordinary.join("\n").trim(), marked };
}
