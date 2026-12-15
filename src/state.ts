export const EVENT_TYPE = "omp-viboard";
export const EVENT_VERSION = 1;
export const MAX_TITLE = 120;
export const MAX_MESSAGE = 20_000;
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
/** Cap on a run id a cost event may name; registry ids are short, so anything long is corrupt. */
export const MAX_RUN_ID = 200;
/** Speaker label of the compaction notice rows; they mark the session and never speak for a side. */
export const COMPACTION_LABEL = "Compaction";
/** Speaker label of the context-control notice rows; a mark on the request, never a side's words. */
export const CONTEXT_LABEL = "Context";
/** Speaker label of the host advisor's note rows; they never speak for a side either. */
export const ADVISOR_LABEL = "Advisor";
export const PLAN_URL = new RegExp(`^local://[A-Za-z0-9_-]{1,${MAX_SLUG}}-plan\\.md$`);

export type Author = "director" | "operator" | "advisor";
/** A row that marks the session or records an operator gesture; it never speaks for a side. */
export type NoticeKind = "compaction" | "update" | "review" | "gate" | "error";
export type ThreadKind = "topic" | "plan" | "irc" | "oversight";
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
  notice?: NoticeKind;
  /** Runtime-only: the form's answer is queued, not yet delivered; never persisted or replayed. */
  answered?: boolean;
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
}

export interface BoardState {
  seq: number;
  threads: Map<string, Thread>;
  /** Thread id → settled subagent spend accrued for it; live runs are added by the caller. */
  costs: Map<string, number>;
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
  at: number;
}

export interface ReplyEvent {
  v: 1;
  kind: "reply";
  id: string;
  text: string;
  data?: Record<string, unknown>;
  notice?: NoticeKind;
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

export interface CloseEvent {
  v: 1;
  kind: "close";
  id: string;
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
  at: number;
}

export type BoardEvent =
  | CreateEvent
  | OpenEvent
  | PostEvent
  | ReplyEvent
  | AdvisorEvent
  | CloseEvent
  | ProposeEvent
  | PromoteEvent
  | SplitEvent
  | RecallEvent
  | CostEvent;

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
  return value === "compaction" || value === "update" || value === "review" || value === "gate" || value === "error"
    ? value
    : undefined;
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
  return { seq: 0, threads: new Map(), costs: new Map() };
}

/**
 * Allocate the next board id for a runtime-only IRC mirror and advance the sequence, so a board
 * thread created next skips that number. Replaying a session without its mirrors may reuse one.
 */
export function allocateThreadId(state: BoardState): string {
  state.seq += 1;
  return `t${state.seq}`;
}

export function parseEvent(value: unknown): BoardEvent | undefined {
  if (!isPlainObject(value)) return undefined;
  if (value.v !== EVENT_VERSION) return undefined;
  if (!isThreadId(value.id)) return undefined;
  if (typeof value.at !== "number" || !Number.isFinite(value.at)) return undefined;
  const id = value.id;
  const at = value.at;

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
      return {
        v: EVENT_VERSION,
        kind: "post",
        id,
        text: value.text,
        at,
        ...(html === undefined ? {} : { html }),
        ...(label === undefined ? {} : { label }),
        ...(notice === undefined ? {} : { notice }),
      };
    }
    case "reply": {
      if (typeof value.text !== "string" || value.text.length > MAX_MESSAGE) return undefined;
      const data = optionalData(value.data);
      if (data === false) return undefined;
      const notice = optionalNotice(value.notice);
      return {
        v: EVENT_VERSION,
        kind: "reply",
        id,
        text: value.text,
        at,
        ...(data === undefined ? {} : { data }),
        ...(notice === undefined ? {} : { notice }),
      };
    }
    case "advisor": {
      if (typeof value.text !== "string" || value.text.length > MAX_MESSAGE) return undefined;
      return { v: EVENT_VERSION, kind: "advisor", id, text: value.text, at };
    }
    case "close":
      return { v: EVENT_VERSION, kind: "close", id, at };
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
      return { v: EVENT_VERSION, kind: "cost", id, runId: value.runId, cost: value.cost, at };
    }
    default:
      return undefined;
  }
}

export function applyEvent(state: BoardState, event: BoardEvent): boolean {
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

  // Spend folds without the open guard: a settled run's cost survives the card it accumulated under.
  if (event.kind === "cost") {
    state.costs.set(event.id, (state.costs.get(event.id) ?? 0) + event.cost);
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
  // A split closes its unapproved parent and opens one drafting plan per child.
  if (event.kind === "split") {
    if (thread.kind !== "plan") return false;
    // Children must be new: a replayed or forged split cannot overwrite an existing thread.
    for (const part of event.parts) if (state.threads.has(part.id)) return false;
    thread.status = "closed";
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
  // The Oversight thread is permanent: a forged or replayed close cannot remove it.
  if (event.kind === "close" && thread.kind === "oversight") return false;
  // A plan thread closes only after the operator's decision, so a replayed close cannot drop an unapproved plan.
  if (event.kind === "close" && thread.kind === "plan" && thread.planStage !== "approved") return false;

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
    thread.messages.push({
      author: "director",
      text: event.text,
      at: event.at,
      ...(event.html ? { html: event.html } : {}),
      ...(event.label === undefined ? {} : { label: event.label }),
      ...(event.notice === undefined ? {} : { notice: event.notice }),
    });
    return true;
  }
  if (event.kind === "advisor") {
    thread.messages.push({ author: "advisor", text: event.text, at: event.at, label: ADVISOR_LABEL });
    return true;
  }
  if (event.kind === "reply") {
    const choiceOpen = thread.kind === "plan" && thread.planStage === "review" && activeFormMessage(thread)?.choice === "plan";
    thread.messages.push({
      author: "operator",
      text: event.text,
      at: event.at,
      ...(event.data ? { data: event.data } : {}),
      ...(event.notice === undefined ? {} : { notice: event.notice }),
    });
    const decision = event.data?.decision;
    if (choiceOpen && (isPlanDecision(decision) || decision === LEGACY_PLAN_DECISION)) {
      thread.planStage = decision === "refine" ? "drafting" : "approved";
    }
    return true;
  }
  thread.status = "closed";
  return true;
}

export function rebuildBoard(entries: Iterable<unknown>): BoardState {
  const state = createBoard();
  for (const entry of entries) {
    if (!isPlainObject(entry)) continue;
    if (entry.type !== "custom" || entry.customType !== EVENT_TYPE) continue;
    const event = parseEvent(entry.data);
    if (event) applyEvent(state, event);
  }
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

export function buildRecallEvent(id: string, rowAt: number, text: string, now: number): RecallEvent {
  return { v: EVENT_VERSION, kind: "recall", id, rowAt, text, at: now };
}

export function buildAdvisorEvent(id: string, text: string, now: number): AdvisorEvent {
  return { v: EVENT_VERSION, kind: "advisor", id, text, at: now };
}

export function buildCloseEvent(id: string, now: number): CloseEvent {
  return { v: EVENT_VERSION, kind: "close", id, at: now };
}

export function buildCostEvent(id: string, runId: string, cost: number, now: number): CostEvent {
  return { v: EVENT_VERSION, kind: "cost", id, runId, cost, at: now };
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

export function openThreads(state: BoardState): Thread[] {
  return [...state.threads.values()].filter(thread => thread.status === "open");
}

/**
 * A thread the operator opened but has not written in yet: its only row is the title echo the
 * create event produces (`applyEvent` opens a `create` on its title). The agent must not see such
 * a draft until the operator sends the first message; the operator still sees it on the board.
 */
export function awaitingOperator(thread: Thread): boolean {
  if (thread.kind === "oversight") return false;
  const only = thread.messages[0];
  return thread.messages.length === 1 && only.author === "operator" && only.text === thread.title;
}

export type ThreadSort = "created" | "activity";

/** Fixed group order; topic is the catch-all rank. */
const KIND_RANK: Record<Thread["kind"], number> = { oversight: 0, plan: 1, topic: 2, irc: 3 };

/**
 * Group by kind (oversight, plan, topic, IRC), then within a group either oldest-created first
 * (`created`) or last activity first (`activity`); id breaks ties.
 */
export function orderedThreads(threads: readonly Thread[], sort: ThreadSort = "activity"): Thread[] {
  return [...threads].sort((a, b) => {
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
  });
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

/**
 * Newest message that is not a session notice or an advisor note; a compaction, gate or error row
 * marks the session and an advisor row speaks for no side, so neither decides who moves next.
 * Update and review rows are operator gestures and do count.
 */
export function lastReplyMessage(thread: Thread): Message {
  for (let i = thread.messages.length - 1; i >= 0; i -= 1) {
    const message = thread.messages[i];
    if (
      message.notice === "compaction" ||
      message.notice === "gate" ||
      message.notice === "error" ||
      message.label === COMPACTION_LABEL
    )
      continue;
    if (message.author === "advisor") continue;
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
export function authorLabel(author: Author): "Director" | "Operator" | "Advisor" {
  return author === "director" ? "Director" : author === "advisor" ? "Advisor" : "Operator";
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
  const accepted = html === undefined || html.length > MAX_HTML || !/\bname\s*=/i.test(html) ? undefined : html;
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

export function formatList(state: BoardState, sort: ThreadSort = "created"): string {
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
    const tag =
      thread.kind === "plan"
        ? ` [plan ${thread.planStage ?? "drafting"}]`
        : thread.kind === "oversight"
          ? " [oversight]"
          : "";
    const last = lastMessage(thread);
    const body = messageText(last).replace(/\s+/g, " ").trim();
    const snippet = shorten(body || "[form]", 160);
    lines.push(`- ${thread.id}${tag} "${thread.title}" · ${plural(count, "message")} · last: ${speakerWord(last)} · "${snippet}"`);
  }
  return lines.join("\n");
}

export function formatReadThread(thread: Thread): string {
  const count = thread.messages.length;
  const planSuffix = thread.kind === "plan" ? `, plan ${thread.planPath} · ${thread.planStage ?? "drafting"}` : "";
  const kindSuffix = thread.kind === "oversight" ? ", oversight" : "";
  const lines = [
    `Thread ${thread.id} "${thread.title}" (${thread.status}${kindSuffix}${planSuffix}, ${plural(count, "message")}):`,
  ];
  thread.messages.forEach((message, index) => {
    const body = messageText(message);
    lines.push(
      `[${index + 1}] ${speakerWord(message)}:${body ? ` ${body}` : ""}${formHtml(message) ? " [form]" : ""}`,
    );
  });
  return lines.join("\n");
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

export function formatCloseResult(id: string): string {
  return `Closed ViBoard thread ${id}.`;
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
  if (!/\bname\s*=/i.test(html)) return { ok: false, error: "ViBoard: the form needs at least one control with a name." };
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
