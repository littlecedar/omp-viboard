/**
 * Context control without the host: the marks the `viboard_context` tool edits, the request rewrite that
 * applies them, and the measurable misuse the session warns and revokes on. The extension persists
 * these, the request hook applies them, and the board never reads them.
 *
 * Every token figure here is a host estimate (`buildSessionContextView`), never a billed count.
 */
import { isPlainObject } from "./state";
import { formatTokenCount } from "./tui/format";

export const CONTEXT_ENTRY_TYPE = "omp-viboard-context";
export const CONTEXT_DISCIPLINE_TYPE = "omp-viboard-context-discipline";
export const CONTEXT_SKILL = "context-control";
export const MAX_MARKS = 50;
export const MAX_PIN_TEXT = 2_000;
/** `status` calls in one turn before a no-mutation loop counts as misuse. */
export const MAX_STATUS_CALLS = 3;
/** Offences before the tools are revoked for the session. */
export const WARNINGS_BEFORE_REVOKE = 3;
/** `session.compacting` splices one line per pin; keep a whole summary prompt bounded. */
export const MAX_PINS = 10;

export type ContextAnchor = { callId: string } | { timestamp: number };

export interface ElideMark {
  kind: "elide";
  anchor: ContextAnchor;
  /** The host's own estimate for the entry when it was marked; shown, never rederived. */
  tokens: number;
  at: number;
}

export interface PinMark {
  kind: "pin";
  text: string;
  at: number;
}

export type ContextMark = ElideMark | PinMark;

/** The status list's copyable item: `call:<id>` or `msg:<timestamp>`. */
export function anchorKey(anchor: ContextAnchor): string {
  return "callId" in anchor ? `call:${anchor.callId}` : `msg:${anchor.timestamp}`;
}

export function parseAnchorKey(key: string): ContextAnchor | undefined {
  if (key.startsWith("call:")) {
    const callId = key.slice("call:".length);
    return callId === "" ? undefined : { callId };
  }
  if (!key.startsWith("msg:")) return undefined;
  const timestamp = Number(key.slice("msg:".length));
  return Number.isFinite(timestamp) && timestamp >= 0 ? { timestamp } : undefined;
}

/** The one-line stand-in a request carries for an elided entry; the bytes stay in the session. */
export function elidedAnchorText(mark: ElideMark): string {
  return `[elided · ~${formatTokenCount(mark.tokens)} tokens · full text: history://current/full]`;
}

function blockArray(content: unknown): readonly unknown[] {
  return Array.isArray(content) ? content : [];
}

/** An assistant message with a tool call still needs its result message; rewriting either breaks a pair. */
function carriesToolCall(content: unknown): boolean {
  return blockArray(content).some(block => isPlainObject(block) && block.type === "toolCall");
}

/**
 * The per-request rewrite: a marked tool result or message becomes one text block carrying the
 * anchor. The result keeps its call id and tool name, so call/result pairing stays valid; an
 * assistant message that carries a tool call is skipped whole, and a result the host already
 * collapsed or pruned is left alone. Pure and idempotent; returns the original array unchanged.
 */
export function applyMarks(messages: readonly unknown[], marks: readonly ContextMark[]): unknown[] {
  const elides = marks.filter((mark): mark is ElideMark => mark.kind === "elide");
  if (elides.length === 0) return messages as unknown[];
  const byCall = new Map<string, ElideMark>();
  const byTime = new Map<number, ElideMark>();
  for (const mark of elides) {
    if ("callId" in mark.anchor) byCall.set(mark.anchor.callId, mark);
    else byTime.set(mark.anchor.timestamp, mark);
  }
  let changed = false;
  const next = messages.map(message => {
    if (!isPlainObject(message)) return message;
    const role = message.role;
    if (role === "toolResult") {
      const callId = typeof message.toolCallId === "string" ? message.toolCallId : undefined;
      const mark = callId === undefined ? undefined : byCall.get(callId);
      if (mark === undefined || message.collapsedAt !== undefined || message.prunedAt !== undefined) return message;
      changed = true;
      return { ...message, content: [{ type: "text" as const, text: elidedAnchorText(mark) }] };
    }
    if (role !== "user" && role !== "assistant" && role !== "developer") return message;
    const timestamp = typeof message.timestamp === "number" ? message.timestamp : undefined;
    const mark = timestamp === undefined ? undefined : byTime.get(timestamp);
    if (mark === undefined) return message;
    if (role === "assistant" && carriesToolCall(message.content)) return message;
    changed = true;
    const content = [{ type: "text" as const, text: elidedAnchorText(mark) }];
    if (role === "user") {
      // A structured prompt is projected to provider content; the elided copy must not keep both.
      const { richText: _richText, ...rest } = message;
      return { ...rest, content };
    }
    return { ...message, content };
  });
  return changed ? next : (messages as unknown[]);
}

function parseAnchor(value: unknown): ContextAnchor | undefined {
  if (!isPlainObject(value)) return undefined;
  const callId = value.callId;
  if (typeof callId === "string" && callId !== "") return { callId };
  const timestamp = value.timestamp;
  if (typeof timestamp === "number" && Number.isFinite(timestamp) && timestamp >= 0) return { timestamp };
  return undefined;
}

function parseMark(value: unknown): ContextMark | undefined {
  if (!isPlainObject(value)) return undefined;
  const at = value.at;
  if (typeof at !== "number" || !Number.isFinite(at)) return undefined;
  if (value.kind === "pin") {
    if (typeof value.text !== "string" || value.text.trim() === "" || value.text.length > MAX_PIN_TEXT) {
      return undefined;
    }
    return { kind: "pin", text: value.text, at };
  }
  if (value.kind !== "elide") return undefined;
  const anchor = parseAnchor(value.anchor);
  const tokens = value.tokens;
  if (anchor === undefined || typeof tokens !== "number" || !Number.isFinite(tokens) || tokens < 0) return undefined;
  return { kind: "elide", anchor, tokens, at };
}

/** The last marks entry wins; a malformed entry reads as absent, never as an empty list. */
export function rebuildMarks(entries: Iterable<unknown>): ContextMark[] {
  let marks: ContextMark[] = [];
  for (const entry of entries) {
    if (!isPlainObject(entry)) continue;
    if (entry.type !== "custom" || entry.customType !== CONTEXT_ENTRY_TYPE) continue;
    const data = entry.data;
    if (!isPlainObject(data) || data.v !== 1 || !Array.isArray(data.marks)) continue;
    const parsed: ContextMark[] = [];
    for (const value of data.marks) {
      const mark = parseMark(value);
      if (mark === undefined) continue;
      parsed.push(mark);
    }
    marks = parsed;
  }
  return marks;
}

export interface DisciplineState {
  strikes: number;
  revokedAt?: number;
  /** The trips that revoked the tools, named in the prompt and the Oversight row. */
  reason?: string;
}

export const INITIAL_DISCIPLINE: DisciplineState = { strikes: 0 };

/** The last discipline entry wins; an unknown corruption keeps the initial state. */
export function rebuildDiscipline(entries: Iterable<unknown>): DisciplineState {
  let state: DisciplineState = INITIAL_DISCIPLINE;
  for (const entry of entries) {
    if (!isPlainObject(entry)) continue;
    if (entry.type !== "custom" || entry.customType !== CONTEXT_DISCIPLINE_TYPE) continue;
    const data = entry.data;
    if (!isPlainObject(data) || data.v !== 1) continue;
    const strikes = data.strikes;
    if (typeof strikes !== "number" || !Number.isInteger(strikes) || strikes < 0 || strikes > WARNINGS_BEFORE_REVOKE) {
      continue;
    }
    const revokedAt = data.revokedAt;
    const reason = data.reason;
    state = {
      strikes,
      ...(typeof revokedAt === "number" && Number.isFinite(revokedAt) ? { revokedAt } : {}),
      ...(typeof reason === "string" && reason.length <= MAX_PIN_TEXT ? { reason } : {}),
    };
  }
  return state;
}

export type ContextTrip =
  | "same-anchor"
  | "restore-same-turn"
  | "batch-ignored"
  | "threshold-repeat"
  | "status-spin";

/** What the prompt and the Oversight row say the model did. */
export const TRIP_TEXT: Record<ContextTrip, string> = {
  "same-anchor": "elided the same anchor twice in one turn",
  "restore-same-turn": "restored a result that was elided in the same turn",
  "batch-ignored": "split the work across three or more elide calls in one turn",
  "threshold-repeat": "crossed the compaction threshold twice without compacting",
  "status-spin": "called status more than three times in one turn without changing anything",
};

export function tripPhrase(trips: readonly ContextTrip[]): string {
  return trips.map(trip => TRIP_TEXT[trip]).join("; ");
}

/**
 * One turn's measurable use of the tool. A trip is judged once per turn by the caller, so a model
 * that trips several rules in one call gets one warning naming them all.
 */
export interface TurnLedger {
  startedAt: number;
  /** Anchor keys already elided in earlier calls this turn; a repeat inside one call is not a trip. */
  elidedKeys: Set<string>;
  elideCalls: number;
  statusCalls: number;
  /** Any elide, pin, restore, or compact this turn; the status-spin rule needs a still turn. */
  mutations: number;
  /** Upward crossings of the compaction threshold this turn; a compact resets them. */
  crossings: number;
  overThreshold: boolean;
  judged: boolean;
}

export function contextLedger(startedAt: number): TurnLedger {
  return {
    startedAt,
    elidedKeys: new Set<string>(),
    elideCalls: 0,
    statusCalls: 0,
    mutations: 0,
    crossings: 0,
    overThreshold: false,
    judged: false,
  };
}

export function noteElide(ledger: TurnLedger, keys: readonly string[]): ContextTrip | undefined {
  const repeated = keys.some(key => ledger.elidedKeys.has(key));
  for (const key of keys) ledger.elidedKeys.add(key);
  ledger.elideCalls += 1;
  ledger.mutations += 1;
  return repeated ? "same-anchor" : undefined;
}

export function noteRestore(ledger: TurnLedger, markAts: readonly number[]): ContextTrip | undefined {
  ledger.mutations += 1;
  return ledger.startedAt > 0 && markAts.some(at => at >= ledger.startedAt) ? "restore-same-turn" : undefined;
}

export function notePin(ledger: TurnLedger): void {
  ledger.mutations += 1;
}

export function noteCompact(ledger: TurnLedger): void {
  ledger.mutations += 1;
  ledger.crossings = 0;
}

/** Samples the breakdown a `status` already read; a crossing is an upward threshold pass. */
export function noteStatus(
  ledger: TurnLedger,
  sample: { usedTokens: number; thresholdTokens?: number },
): ContextTrip[] {
  ledger.statusCalls += 1;
  const trips: ContextTrip[] = [];
  const threshold = sample.thresholdTokens;
  if (threshold !== undefined && threshold > 0) {
    const over = sample.usedTokens >= threshold;
    if (over && !ledger.overThreshold) ledger.crossings += 1;
    ledger.overThreshold = over;
    if (ledger.crossings >= 2) trips.push("threshold-repeat");
  }
  if (ledger.statusCalls > MAX_STATUS_CALLS && ledger.mutations === 0) trips.push("status-spin");
  return trips;
}

/** The prompt block naming the tool state, recomputed every turn from the effective state. */
export function contextAvailabilityNote(state: "on" | "off" | "revoked", reason?: string): string {
  const body =
    state === "on"
      ? "`viboard_context` is available this turn: `status`, `elide`, `pin`, `restore`, `compact`; the `context-control` skill carries the rules."
      : state === "revoked"
        ? `context management tools were revoked for this session after ${WARNINGS_BEFORE_REVOKE} of ${WARNINGS_BEFORE_REVOKE} warnings${reason === undefined || reason === "" ? "" : ` (${reason})`}; if the operator asks for one, say so.`
        : "context management tools are unavailable this session; if the operator asks for one, say so.";
  return `<system-reminder>\nContext control note: ${body}\n</system-reminder>`;
}

/** One paragraph naming the misuse, restating the stopping rules, and counting the strike. */
export function contextWarningNote(strike: number, trips: readonly ContextTrip[]): string {
  return `<system-reminder>\nContext control warning: ${strike} of ${WARNINGS_BEFORE_REVOKE}. This turn you ${tripPhrase(
    trips,
  )}. Stopping rules: (1) never elide one anchor twice in a turn — a result restored this turn stays restored for the turn; (2) batch every anchor into one elide call; (3) two edits of one mark per turn is the cap — if an elide had to be restored, compact with a focus instead. The third warning revokes the context tools for the rest of the session.\n</system-reminder>`;
}

/** The one Oversight row an offence posts; the model sees its own paragraph, the operator this. */
export function contextNoticeText(strike: number, trips: readonly ContextTrip[]): string {
  return strike >= WARNINGS_BEFORE_REVOKE
    ? `context control revoked · ${WARNINGS_BEFORE_REVOKE}/${WARNINGS_BEFORE_REVOKE} · ${tripPhrase(trips)}`
    : `context control · ${strike}/${WARNINGS_BEFORE_REVOKE} · ${tripPhrase(trips)}`;
}
