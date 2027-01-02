import { createRoot, type KeyEvent, type PasteEvent, type UiNode } from "@oh-my-pi/pi-tui";
import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";
import { shimmerText, type ShimmerMode } from "@oh-my-pi/pi-tui/text/shimmer";
import { FG_DEFAULT, fgSgr } from "@oh-my-pi/pi-tui/theme/color";
import { staticEnvironment, type StaticEnvironment } from "@oh-my-pi/pi-tui/term/paint";
import { adjustHsv } from "@oh-my-pi/pi-utils/color";
import { parseHtmlForm } from "@oh-my-pi/pi-coding-agent/tools/html-form/parse";
import type { HtmlFormData } from "@oh-my-pi/pi-coding-agent/tools/html-form/data";
import { sessionAccentSgr, sessionAccentStops, type SessionAccentStops } from "./tui/accent";
import { boardNode } from "./tui/board-node";
import {
  EditorModel,
  type AutocompleteView,
  type ComposerAutocomplete,
  type MentionPaletteView,
} from "./tui/editor";
import { decodeFormEntities } from "./tui/entities";
import {
  BoardForm,
  type AskInfo,
  type FormAnswers,
  type FormQuestionLink,
  formTextPalette,
} from "./tui/form";
import { billingSummary, formatTokenCount } from "./tui/format";
import { enterHintKey, hintAt, hintKey, layoutHints, type HintKey, type HintRect, type HintSpec } from "./tui/hints";
import { type BoardMouseEvent, decodeInput, type MouseEvent, toBoardMouse } from "./tui/keys";
import { ColumnSplit, type LayoutChild, RowStack } from "./tui/layout";
import { markdownRows } from "./tui/markdown";
import {
  begin,
  extend,
  inverseRow,
  ranges,
  text as selectionText,
  visibleText,
  type Selection,
  type SelectionPane,
  type SelectionSource,
} from "./tui/selection";
import {
  Ellipsis,
  replaceCell,
  replaceCells,
  replaceSpan,
  replaceTabs,
  sliceWithWidth,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "./tui/text";
import { shimmerTiers, tintedShimmerTiers, blendHex, themeHex, type ThemeColor } from "./tui/theme";
import { Viewport } from "./tui/viewport";
import {
  COMPACT_CASCADE_STEP_MS,
  COMPACT_PRESENTATION,
  COMPACT_SCAN_CELLS,
  COMPACT_SCAN_STEP_MS,
  COMPACT_SHORT_LABEL,
  compactClearedMap,
  compactDeleteProgress,
  compactDeleteState,
  compactDisplayUsed,
  compactLandedMap,
  compactMapCells,
  compactMapGeometry,
  compactMarqueeText,
  compactRunBusy,
  compactRunPainted,
  compactScanCell,
  compactScanGlow,
  compactStage,
  compactSweptMap,
  type CompactRun,
} from "./compaction";
import {
  activeFormMessage,
  authorLabel,
  awaitsOperator,
  budgetState,
  COMPACTION_LABEL,
  formHtml,
  formatBudgetClock,
  formatBudgetTokens,
  formatFormInput,
  hasFormNote,
  hasQueueMarker,
  isActorNote,
  messageBody,
  normalizeMessage,
  openThreads,
  orderedThreads,
  parseBudgetField,
  questionLinksFor,
  questionLockText,
  QUEUE_MARKER,
  REVIEW_REQUEST,
  sanitizeText,
  splitComposer,
  PANE_PERCENT_MAX,
  PANE_PERCENT_MIN,
  PANE_SHAPE_MIRROR_KEY,
  type BoardState,
  type BudgetCaps,
  type BudgetLevel,
  type BudgetState,
  type ConversationSize,
  type Message,
  type NoticeKind,
  type PaneShape,
  type Thread,
  type ThreadSort,
  type ThreadSpend,
} from "./state";
import { DEFAULT_COMPOSER_SETTINGS, type ComposerSettings } from "./composer";
import { DEFAULT_PANE_LAYOUT, type PaneLayout } from "./settings";
import { DEFAULT_FRAME_FOCUS, DEFAULT_STYLE_SETTINGS, type StyleSettings } from "./style";
import { brandWord, gradientWord, scrollbarPaints } from "./brand";
import { isPlanOfferForm } from "./plan";
import {
  stripTodoMarkers,
  taskBudgetMeter,
  todoHeaderText,
  todoPhasesFingerprint,
  todoStatusText,
  todoSubject,
  type TaskBudgetView,
  type TodoActorSource,
  type TodoLedgerEntry,
  type TodoPhase,
  type TodoStatus,
} from "./todo";
import { TodoEditor } from "./todo-editor";
import {
  DEFAULT_STATUS_SETTINGS,
  inlineContextGauge,
  statusGitText,
  statusPathText,
  statusSeparator,
  statusSessionNameText,
  statusStripLine,
  streamStatusText,
  stripBodyRoom,
  statusTone,
  type BoardStatusFacts,
  type StatusSettings,
  type StyleFn,
} from "./status";
import {
  ContextDetailModel,
  categoryColor,
  detailMeterCells,
  entryBodyLines,
  entryHeaderText,
  entryMetaLines,
  entryPreviewLines,
  groupHeaderText,
  type ContextDetailSnapshot,
  type ContextOverviewRow,
} from "./context-detail";
import type { StreamSnapshot } from "./stream";

export type { StyleFn };

export type PaneFocus = "threads" | "conversation" | "input" | "stream" | "form";
export type BoardViewResult = { kind: "close" };

/** Cells the frame's `─ ` prefix and ` ─` suffix take from the top border's inner width (corners excluded). */
const TOP_RUN_INSET = 4;

/** Rule cell after the mid junction: pane edge `dividerCol + 2`, indicator `dividerCol + 3`. */
const TOP_RIGHT_INSET = 1;

/** Single source for the top-run cells: frame chrome out of the total width. */
function topRunWidth(frameWidth: number): number {
  return Math.max(0, Math.max(3, frameWidth) - 2 - TOP_RUN_INSET);
}

const BUDGET_FIELDS = ["tokens", "cost", "seconds"] as const;
type BudgetField = (typeof BUDGET_FIELDS)[number];
const BUDGET_FIELD_LABEL: Record<BudgetField, string> = { tokens: "tokens", cost: "cost", seconds: "time" };

type NewThreadKind = "topic" | "plan";

/** The notice row for a reply typed while an ask form is open; the instruction itself stays out of the body. */
const FORM_OPEN_ROW = "typed while the form is open";
/** Shown when a selected mirror has no live feed left; never the director's blocks. */
const EMPTY_STREAM: StreamSnapshot = { blocks: [], active: false, updatedAt: undefined };

/** A single-line leading-slash buffer, trimmed; undefined for prose and multi-line buffers. */
function slashLine(text: string): string | undefined {
  if (text.includes("\n")) return undefined;
  const line = text.trim();
  return line.startsWith("/") ? line : undefined;
}

/** A slash line's command names: the whole first token, plus its pre-colon bare form. */
function slashNames(line: string): readonly string[] {
  const match = /^\/(\S+)/.exec(line);
  if (match === null) return [];
  const token = match[1]!;
  const colon = token.indexOf(":");
  return colon > 0 ? [token, token.slice(0, colon)] : [token];
}

/** Rendered Markdown bodies kept before the cache resets; content-keyed, so any entry is reusable. */
const MARKDOWN_CACHE_LIMIT = 500;

export interface BoardViewHost {
  readonly terminal: { readonly rows: number; readonly columns: number };
  requestRender(): void;
}

/** Rows of a Markdown body at a width; the test seam replaces the host renderer. */
export type MarkdownFn = (text: string, width: number, theme: Theme, textStyle?: string) => readonly string[];

/** A held item's row, as the view draws it; it is never a `Message` and never reaches state. */
export interface PendingReply {
  threadId: string;
  queuedAt: number;
  text: string;
  data?: Record<string, unknown>;
  notice?: NoticeKind;
}

export interface ThreadBudgetView {
  caps: BudgetCaps;
  spend: ThreadSpend;
  wallclockMs: number;
  state: BudgetState;
}

export interface BoardViewDeps {
  host: BoardViewHost;
  theme: Theme;
  /** Bumped by the host on every theme switch; markdown and frame caches key on it. */
  themeEpoch?: () => number;
  /** A host repaint request as a reactive read: the mounted node repaints when it changes. */
  revision?: () => number;
  /** Markdown renderer; the default is the host's own. */
  markdown?: MarkdownFn;
  /** Clipboard write for pane copy; partial results carry tmux-buffer guidance. */
  copyText?: (text: string) => Promise<
    | { ok: true; partial?: boolean; tmuxBuffer?: boolean; via?: string }
    | { ok: false; partial?: boolean; tmuxBuffer?: boolean; via?: string; error: string }
  >;
  /** The host's shimmer style; undefined paints activity rows statically. */
  shimmer?: () => ShimmerMode | undefined;
  board(): BoardState;
  /** Settled spend accrued for a thread, as the card title shows it; absent draws no cost segment. */
  threadCost?: (id: string) => number | undefined;
  /** Per-thread budget caps, spend and wallclock for the bar and card meter. */
  budget?: (id: string) => ThreadBudgetView | undefined;
  /** Commit one bar edit; the extension writes one budget event only when caps changed. */
  setBudget?: (id: string, caps: BudgetCaps | null) => { ok: true } | { ok: false; error: string };
  /** Operator interaction with the board (keys, clicks, pastes, submits) for away detection. */
  onActivity?: () => void;
  /** Milliseconds until a thread's next nudge, or a parked IRC mirror's expiry; the card draws `mm:ss`. */
  updateCountdown?: (threadId: string) => number | undefined;
  /** One countdown map per frame (thread id → ms until its next nudge or mirror expiry). */
  countdownMap?: () => ReadonlyMap<string, number | undefined>;
  /** A mirror's live activity sentence, without reading its full status facts. */
  threadActivity?: (threadId: string) => string | undefined;
  /** Held-reply counts by thread, built once per frame instead of filtering the queue per card. */
  queuedRepliesByThread?: () => ReadonlyMap<string, number>;
  /** Bumped when budget caps, settled spend, or live mirror usage change. */
  budgetEpoch?: () => number;
  /** Ask the selected thread for a status update; the extension owns the aside and ignores unknown ids. */
  requestUpdate?: (threadId: string) => void;
  /** Toggle a thread's automatic update countdown; returns its new muted state, undefined for no-op. */
  toggleDeadlines?: (threadId: string) => boolean | undefined;
  /** Compact the session; the extension owns the host call and its failure notice. */
  compact?: () => Promise<void> | void;
  /** The live compaction run (board and host), or undefined when idle. */
  compactRun?: () => CompactRun | undefined;
  /** A selected IRC mirror's own facts for the model and context segments; undefined keeps the session's. */
  factsForThread?: (threadId: string) => BoardStatusFacts | undefined;
  /** A director thread's guarded `/context` snapshot for the Context detail overlay. */
  readContextDetail?: (threadId: string) => Promise<ContextDetailSnapshot | undefined>;
  /** Cancel the viewed handle's queued cold-resume/model-switch compaction. */
  cancelPendingCompaction?: (threadId: string) => void;
  /** The selected thread changed, so the extension refreshes its per-agent meter cache. */
  onThreadSelect?: (threadId: string | undefined) => void;
  /** Runtime-only IRC threads mirroring running subagents (never session entries). */
  ircThreads?: () => readonly Thread[];
  /** A mirror's own worker stream for the Stream pane; undefined once the mirror is gone. */
  ircStream?: (id: string) => StreamSnapshot | undefined;
  /** Initial thread order; `ctrl-s` flips it for this board session. */
  threadSort?: ThreadSort;
  drafts(): ReadonlyMap<string, string>;
  /** Saved pane shapes per durable thread id and the shared Worker mirror sentinel. */
  paneShapes(): ReadonlyMap<string, PaneShape>;
  /** Persist a thread's/mirror's pane shape; undefined clears the override. */
  savePaneShape(threadId: string, shape: PaneShape | undefined): void;
  /** Pointer timing clock for pane-frame double-clicks; defaults to `Date.now`. */
  now?: () => number;
  /** Runtime-only read state owned by the extension, so a reopened board keeps it: seen message counts. */
  seenCounts?: () => ReadonlyMap<string, number>;
  /** Record a thread as read at `count` messages. */
  markSeen?: (threadId: string, count: number) => void;
  /** Latest plan-review message index already shown per thread, owned by the extension so a reopen keeps it. */
  planRevealed?: () => ReadonlyMap<string, number>;
  /** Record the plan-review message index a thread has now shown. */
  markPlanRevealed?: (threadId: string, index: number) => void;
  stream(): StreamSnapshot;
  saveDraft(threadId: string, text: string): void;
  /** Host autocomplete for the composer; absent disables the suggestion popup. */
  autocomplete?: ComposerAutocomplete;
  /** A ViBoard-owned command; true when it ran and the board stays up. */
  viBoardCommand?: (text: string, threadId: string) => Promise<boolean> | boolean;
  /** A host inline command run in place over the board; true when it ran. */
  inlineCommand?: (text: string) => boolean;
  /** Command names the session's host exposes; a single-line `/name` hands off. */
  hostCommands?: ReadonlySet<string>;
  /** Prefill the host composer with a known host command and close; false when it could not. */
  handOffComposer?: (text: string) => boolean;
  sendReply(threadId: string, text: string, deferred?: boolean): Promise<{ ok: true } | { ok: false; error: string }>;
  sendIrcSteer?(threadId: string, text: string): { ok: true } | { ok: false; error: string };
  sendForm(threadId: string, data: Record<string, unknown>): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Held operator input: oversight items and every other item, disjoint counts. */
  queueCounts?: () => { oversight: number; queued: number };
  /** How many of a thread's replies are held in the delivery queue; absent counts zero. */
  queuedReplies?: (threadId: string) => number;
  /** Held replies pending a row, in queue order; they draw below the conversation, muted. */
  pendingReplies?: () => readonly PendingReply[];
  /** Take the thread's newest queued prompt back into the composer. */
  recallQueued?: (threadId: string) => string | undefined;
  /** Ship the thread's oldest non-deferred queued prompt as a nudge/steer; undefined when it has none. */
  shipQueued?: (threadId: string) => Promise<{ ok: true } | { ok: false; error: string } | undefined>;
  /** What the selected thread's queue offers the empty composer. */
  queueHint?: (threadId: string) => "ship" | "recall" | undefined;
  /** A composer edit: the extension re-arms the shimmer clock while a deferred marker is shown. */
  onComposerChange?: () => void;
  createThread?: (title: string) => { ok: true; id: string } | { ok: false; error: string };
  createPlanThread?: (title: string) => { ok: true; id: string } | { ok: false; error: string };
  /** Open a QUESTION thread for one field of the selected thread's active Director form. */
  openQuestion?: (info: {
    parentId: string;
    field: string;
    label: string;
    text: string;
    entered: boolean;
  }) => { ok: true; id: string } | { ok: false; error: string };
  cwd: string;
  composer?: ComposerSettings;
  layout?: PaneLayout;
  status?: () => BoardStatusFacts;
  statusSettings?: StatusSettings;
  style?: StyleSettings;
  done(result: BoardViewResult): void;
  initialThreadId?: string;
  initialFocus?: PaneFocus;
  onConversationSizeChange?: (size: ConversationSize) => void;
  /** The TODO thread's authoritative list snapshot (branch / live host). */
  todoPhases?: () => readonly TodoPhase[];
  /** Ledger rows newest first; absent keeps an empty ledger until the host posts one. */
  todoLedger?: () => readonly TodoLedgerEntry[];
  /** Commit a checklist edit through the extension's host seam (undo snapshot, provenance, migrations). */
  commitTodo?: (
    phases: TodoPhase[],
    actor: TodoActorSource,
    options?: { undo?: boolean; action?: string; removed?: boolean },
  ) => { ok: true } | { ok: false; error: string };
  /** A task's tag-keyed budget view; absent disables task meters and prompts. */
  todoTaskBudget?: (tag: string) => TaskBudgetView | undefined;
  /** Write or clear a task budget via the extension; `null` removes the budget. */
  setTodoTaskBudget?: (tag: string, caps: BudgetCaps | null) => { ok: true } | { ok: false; error: string };
}

/** Lexical completion triggers: plain prose typing makes no host provider call. */
function couldComplete(lines: readonly string[], cursorLine: number, cursorCol: number): boolean {
  const before = (lines[cursorLine] ?? "").slice(0, cursorCol);
  for (const token of ["/", "@", "#", "^", ":", '"', "\\", "."]) {
    if (before.includes(token)) return true;
  }
  return false;
}

/**
 * Wrap the host provider so a plain prose keystroke never enters its async suggestion path.
 * Mention sync, inline replacement, and forced Tab completions keep their own trigger paths.
 */
function gateAutocomplete(provider: ComposerAutocomplete | undefined): ComposerAutocomplete | undefined {
  if (provider === undefined) return undefined;
  const gated: ComposerAutocomplete = {
    getSuggestions: (lines, cursorLine, cursorCol, signal, onPartial) =>
      couldComplete(lines, cursorLine, cursorCol)
        ? provider.getSuggestions(lines, cursorLine, cursorCol, signal, onPartial)
        : Promise.resolve(null),
  };
  if (provider.applyCompletion !== undefined) gated.applyCompletion = provider.applyCompletion.bind(provider);
  if (provider.getForceFileSuggestions !== undefined) {
    gated.getForceFileSuggestions = provider.getForceFileSuggestions.bind(provider);
  }
  if (provider.shouldTriggerFileCompletion !== undefined) {
    gated.shouldTriggerFileCompletion = provider.shouldTriggerFileCompletion.bind(provider);
  }
  if (provider.trySyncMentionCompletion !== undefined) {
    gated.trySyncMentionCompletion = (lines, cursorLine, cursorCol, lock) =>
      couldComplete(lines, cursorLine, cursorCol)
        ? provider.trySyncMentionCompletion!(lines, cursorLine, cursorCol, lock)
        : null;
  }
  if (provider.getMentionSuggestions !== undefined) {
    gated.getMentionSuggestions = (lines, cursorLine, cursorCol, signal, onPartial, lock) =>
      couldComplete(lines, cursorLine, cursorCol)
        ? provider.getMentionSuggestions!(lines, cursorLine, cursorCol, signal, onPartial, lock)
        : Promise.resolve(null);
  }
  if (provider.applyMentionCompletion !== undefined) {
    gated.applyMentionCompletion = provider.applyMentionCompletion.bind(provider);
  }
  if (provider.trySyncInlineReplace !== undefined) {
    gated.trySyncInlineReplace = provider.trySyncInlineReplace.bind(provider);
  }
  return gated;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** `mm:ss` until a deadline, ceiling to whole seconds and capped at 99:59. */
function nextUpdateLabel(ms: number): string {
  const seconds = Math.min(99 * 60 + 59, Math.max(0, Math.ceil(ms / 1000)));
  return `${pad2(Math.floor(seconds / 60))}:${pad2(seconds % 60)}`;
}

/** How long a pending row has waited: `12s`, `1m 05s`, `1h 05m`. */
function queuedAge(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${pad2(seconds % 60)}s`;
  return `${Math.floor(seconds / 3600)}h ${pad2(Math.floor(seconds / 60) % 60)}m`;
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function plainText(line: string): string {
  return line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
}

function formatValue(value: unknown): string {
  if (typeof value === "string") return collapse(sanitizeText(value));
  if (Array.isArray(value)) return value.map(formatValue).join(", ");
  if (value === null) return "null";
  if (typeof value === "object") return sanitizeText(JSON.stringify(value));
  return String(value);
}

/** `HH:MM` same local day, `MM-DD` same year, `YYYY-MM-DD` otherwise. */
export function stamp(at: number, now: number): string {
  const date = new Date(at);
  const today = new Date(now);
  const sameDay =
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate();
  if (sameDay) return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  if (date.getFullYear() === today.getFullYear()) {
    return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  }
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function speakerLabel(message: Message): string {
  return message.label ?? authorLabel(message.author);
}

/** A notice marks the session or an operator gesture; the legacy label keeps old rows rendering as notices. */
function isNotice(message: Message): boolean {
  return message.notice !== undefined || message.label === COMPACTION_LABEL;
}

/** A wrapped framed notice's fixed left rule, and the least text width worth framing. */
const NOTICE_GUTTER = 2;
const NOTICE_MIN_FRAME_TEXT = 4;

/**
 * `───── ⓘ text ─────`, or the bare label when the pane is too narrow to frame it. Long text
 * wraps inside the same rule frame, continuation rows aligned under the first row's text; a
 * pane too narrow for the frame hangs continuation rows under the glyph instead.
 */
function noticeRow(
  text: string,
  width: number,
  style: StyleFn,
  glyph: string,
  rule: string,
  tone: ThemeColor = "muted",
): string[] {
  const inner = Math.max(1, width - 2);
  const cell = visibleWidth(rule) === 1 ? rule : "-";
  const label = ` ${glyph} ${text} `;
  const remaining = inner - visibleWidth(label);
  if (remaining >= 4) {
    const left = Math.floor(remaining / 2);
    return [
      `  ${style("dim", cell.repeat(left))}${style(tone, label)}${style("dim", cell.repeat(remaining - left))}`,
    ];
  }
  const bare = `${glyph} ${text}`;
  if (visibleWidth(bare) <= inner) return [`  ${style(tone, bare)}`];
  const prefix = ` ${glyph} `;
  const prefixWidth = visibleWidth(prefix);
  // Reserve one space and at least one rule cell after every wrapped chunk.
  const frameTextWidth = inner - NOTICE_GUTTER - prefixWidth - 2;
  if (frameTextWidth >= NOTICE_MIN_FRAME_TEXT) {
    return wrapTextWithAnsi(text, frameTextWidth).map((chunk, index) => {
      const lead = index === 0 ? prefix : " ".repeat(prefixWidth);
      const trail = Math.max(1, inner - NOTICE_GUTTER - prefixWidth - visibleWidth(chunk) - 1);
      return `  ${style("dim", cell.repeat(NOTICE_GUTTER))}${style(tone, `${lead}${chunk} `)}${style("dim", cell.repeat(trail))}`;
    });
  }
  const barePrefix = `${glyph} `;
  const barePrefixWidth = visibleWidth(barePrefix);
  const hangWidth = inner - barePrefixWidth;
  if (hangWidth >= 1) {
    return wrapTextWithAnsi(text, hangWidth).map((chunk, index) => {
      const lead = index === 0 ? barePrefix : " ".repeat(barePrefixWidth);
      return `  ${style(tone, `${lead}${chunk}`)}`;
    });
  }
  return wrapTextWithAnsi(`${glyph} ${text}`, inner).map(chunk => `  ${style(tone, chunk)}`);
}

/**
 * A card's summary reads as one line of prose: markdown syntax drops and its words stay.
 * Block markers strip per line before collapsing, so a prose dash or `C#` survives.
 * An empty result falls back to the raw text, so a card never loses its summary entirely.
 */
export function plainSummary(text: string): string {
  const clean = sanitizeText(text)
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]{0,3}>[ \t]?/gm, "")
    .replace(/^[ \t]{0,3}[-*+][ \t]+/gm, "")
    .replace(/^[ \t]{0,3}\d+[.)][ \t]+/gm, "");
  const stripped = clean
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__/g, "")
    .replace(/(^|[^\w*])\*(?=\S)([^*]*?\S)\*(?![\w*])/g, "$1$2")
    .replace(/(^|[^\w_])_(?=\S)([^_]*?\S)_(?![\w_])/g, "$1$2")
    .replace(/`+/g, "");
  return collapse(stripped) || collapse(clean);
}

export function summaryText(thread: Thread): string {
  // An actor note speaks for no side, so the card keeps the newest real message as its summary.
  let at = thread.messages.length - 1;
  while (at >= 0 && isActorNote(thread.messages[at]!)) at -= 1;
  const message = at < 0 ? undefined : thread.messages[at];
  if (!message) return "starting…";
  if (isNotice(message)) return collapse(sanitizeText(messageBody(message)));
  const label = speakerLabel(message);
  if (message.author === "operator" && message.data && Object.keys(message.data).length > 0) {
    const answers = Object.entries(message.data)
      .map(([key, value]) => `${collapse(sanitizeText(key))}: ${plainSummary(formatValue(value))}`)
      .join(", ");
    return `${label}: answers: ${answers}`;
  }
  const body = plainSummary(stripTodoMarkers(messageBody(message)));
  const form = formHtml(message) ? " [form]" : "";
  return `${label}: ${body || "[form]"}${body ? form : ""}`;
}

/** A mirror's subject cap: its LLM title never crowds out the fixed name and flavor segments. */
const IRC_SUBJECT_MAX = 32;

/** Kind word on the card's first line; a plan's stage lives on its status row, never here. */
export function threadKindLabel(thread: Thread): string {
  if (thread.kind === "plan") return "PLAN";
  if (thread.kind === "question") return "QUESTION";
  if (thread.kind === "irc") return "WORKER";
  if (thread.kind === "oversight") return "OVERSIGHT";
  if (thread.kind === "todo") return "TODO";
  return "TOPIC";
}

/** Per-kind type token color: TOPIC/QUESTION is the host's custom-message purple, never the IRC green. */
export function threadKindColor(thread: Thread): ThemeColor {
  if (thread.kind === "plan") return "accent";
  if (thread.kind === "irc") return "success";
  if (thread.kind === "oversight" || thread.kind === "todo") return "warning";
  return "customMessageLabel";
}

/** Card's first-line segments in template order: `[id] countdown spend TYPE session flavor subject`. */
export interface ThreadTitleParts {
  id: string;
  countdown: string;
  cost: string;
  type: string;
  session: string;
  flavor: string;
  subject: string;
}

/** Card parts joined by single spaces; only the subject may shorten (IRC caps it at 32). */
export function threadTitleParts(
  thread: Thread,
  cost = "",
  countdown = "",
  todoSubjectOverride?: string,
): ThreadTitleParts {
  let session = "";
  let flavor = "";
  if (thread.kind === "irc") {
    const name = collapse(sanitizeText(thread.agentName ?? ""));
    const label = collapse(sanitizeText(thread.agentType ?? ""));
    session = name === "" ? label : name;
    // The definition label rides beside the session name; identical or absent draws once.
    if (name !== "" && label !== "" && label !== name) flavor = label;
  }
  const title =
    thread.kind === "todo"
      ? collapse(sanitizeText(todoSubjectOverride ?? "no tasks"))
      : collapse(sanitizeText(thread.title));
  return {
    id: `[${thread.id}]`,
    countdown,
    cost: cost.trim(),
    type: threadKindLabel(thread),
    session,
    flavor,
    subject: thread.kind === "irc" ? truncateToWidth(title, IRC_SUBJECT_MAX) : title,
  };
}

/** Plain first line: every segment whole except the IRC subject cap, joined by single spaces. */
export function threadTitle(thread: Thread, cost = "", countdown = "", todoSubjectOverride?: string): string {
  const { id, countdown: wait, cost: spend, type, session, flavor, subject } = threadTitleParts(
    thread,
    cost,
    countdown,
    todoSubjectOverride,
  );
  return [id, wait, spend, type, session, flavor, subject].filter(segment => segment !== "").join(" ");
}

/**
 * That thread's spend as a leading title segment (`$0.42 `), or empty. Formatting goes through the
 * host's own billing summary so the strip and the cards round alike; a figure that rounds to zero
 * draws nothing rather than a `$0.00` pad.
 */
export function threadCostText(cost: number | undefined, theme: Theme): string {
  if (cost === undefined || !Number.isFinite(cost)) return "";
  const rounded = Math.round(cost * 100) / 100;
  if (!(rounded > 0)) return "";
  const text = billingSummary(
    { cost: rounded, usingSubscription: false, premiumRequests: 0, digits: 2 },
    theme.symbols,
  );
  return text === undefined ? "" : `${text} `;
}

/** Spend's lift toward white over the theme's success green; keeps it apart from the IRC token. */
const MONEY_LIFT = 0.35;

/**
 * Paint a spend segment the bright money green: the theme's `success` hex blended 35% toward
 * white, so spend never reads as the IRC type token. A theme that cannot resolve colors keeps
 * the plain `success` token.
 */
function spendPaint(theme: Theme | undefined, style: StyleFn, text: string): string {
  if (theme === undefined) return style("success", text);
  try {
    const base = themeHex(theme, "success");
    const lifted = base === undefined ? undefined : blendHex(base, "#ffffff", MONEY_LIFT);
    if (lifted === undefined) return style("success", text);
    return `${fgSgr(lifted, theme.depth)}${text}${FG_DEFAULT}`;
  } catch {
    return style("success", text);
  }
}

/**
 * The card's fourth row: a live activity line (shimmered) or a static word. A row waiting on the
 * operator also carries `highlight`: it paints in the theme's warning token instead of the row's
 * own selected/muted paint.
 */
export interface ThreadStatus {
  text: string;
  live: boolean;
  highlight?: true;
}

/**
 * What a thread's fourth row says, with no model calls: a reply still held in the delivery queue
 * says `N responses queued` and outranks everything below; otherwise the Oversight card and an IRC
 * mirror show their own owner's activity (or `idle`), a plan card its stage (an approved plan shows
 * the director's live activity while it works), and a topic card who it waits on.
 */
export function threadStatus(
  thread: Thread,
  activity: string | undefined,
  queued = 0,
  todoStatus?: string,
): ThreadStatus {
  // The operator already answered, so their words outrank every waiting word; an IRC mirror
  // never queues (it is steered, not replied to).
  if (thread.kind !== "irc" && queued > 0)
    return { text: queued === 1 ? "1 response queued" : `${queued} responses queued`, live: false };
  if (thread.kind === "oversight" || thread.kind === "irc") {
    const text = activity === undefined ? "" : collapse(sanitizeText(activity));
    return text === "" ? { text: "idle", live: false } : { text, live: true };
  }
  if (thread.kind === "plan") {
    const stage = thread.planStage ?? "drafting";
    if (stage === "review") return { text: "waiting for you", live: false, highlight: true };
    if (stage === "approved") {
      const text = activity === undefined ? "" : collapse(sanitizeText(activity));
      return text === "" ? { text: "approved", live: false } : { text, live: true };
    }
    // Drafting is running activity: the director is still writing the plan.
    return { text: "drafting plan", live: true };
  }
  if (thread.kind === "todo") {
    if (activeFormMessage(thread) !== undefined) return { text: "waiting for you", live: false, highlight: true };
    return { text: todoStatus ?? "no tasks", live: false };
  }
  // The frame's await count reads the same predicate, so card and count cannot disagree.
  if (awaitsOperator(thread)) return { text: "waiting for you", live: false, highlight: true };
  return { text: "waiting for agent", live: false };
}

/** Plan-rooted QUESTION tree geometry a Threads card paints its curvy connector from. */
export interface CardTree {
  /** 0 for a plan (or an unlinked card); 1 for a direct plan QUESTION, +1 per nested QUESTION. */
  depth: number;
  /** Whether the card has visible direct QUESTION children in the ordered list. */
  hasChildren: boolean;
  /** Per level 1..depth: whether that level's rail continues past this card (later sibling). */
  continues: readonly boolean[];
}

function cardTreeKey(tree: CardTree | undefined): string {
  if (tree === undefined) return "";
  return `${tree.depth}|${tree.hasChildren ? 1 : 0}|${tree.continues.map(flag => (flag ? 1 : 0)).join("")}`;
}

interface TreeGlyphs {
  vertical: string;
  horizontal: string;
  teeRight: string;
  bottomLeft: string;
}

function fittedTree(tree: CardTree | undefined, width: number): CardTree | undefined {
  if (tree === undefined) return undefined;
  if (tree.depth > 0 && 1 + 3 * tree.depth + 2 >= Math.max(1, width)) return undefined;
  return tree;
}

function treeGlyphs(theme: Theme | undefined): TreeGlyphs {
  const box = theme?.symbols.box;
  return {
    vertical: box?.vertical ?? " ",
    horizontal: box?.horizontal ?? " ",
    teeRight: box?.teeRight ?? " ",
    bottomLeft: box?.bottomLeft ?? " ",
  };
}

/**
 * The connector cells left of a card's title or body: column 0 keeps the selection bar, every
 * depth level owns three cells (rail, arm, spacer), and body rows add the next-level rail.
 */
function treePrefix(
  tree: CardTree,
  row: "title" | "body",
  selected: boolean,
  focused: boolean,
  style: StyleFn,
  glyphs: TreeGlyphs,
): string {
  const paint = selected && focused ? "accent" : "muted";
  const bar = selected ? style(paint, "▌") : " ";
  const border = (text: string): string => style("borderMuted", text);
  if (tree.depth === 0) {
    if (row === "title") return selected ? style(paint, "▌ ") : style(paint, "  ");
    const rail = tree.hasChildren ? border(glyphs.vertical) : " ";
    return selected ? `${bar}${rail}  ` : ` ${rail}  `;
  }
  let prefix = bar;
  for (let level = 1; level <= tree.depth; level += 1) {
    const continues = tree.continues[level - 1] === true;
    if (row === "title" && level === tree.depth) {
      prefix += border(continues ? glyphs.teeRight : glyphs.bottomLeft);
      prefix += border(glyphs.horizontal);
      prefix += " ";
    } else {
      prefix += continues ? border(glyphs.vertical) : " ";
      prefix += "  ";
    }
  }
  if (row === "body") {
    prefix += tree.hasChildren ? border(glyphs.vertical) : " ";
    prefix += " ";
  }
  return prefix;
}

/** The blank separator row after a card: it carries the rails that connect to what follows. */
export function questionTreeBlankLine(
  tree: CardTree,
  width: number,
  style: StyleFn,
  theme?: Theme,
): string {
  const fitted = fittedTree(tree, width);
  if (fitted === undefined || (fitted.depth === 0 && !fitted.hasChildren)) return "";
  const prefix = treePrefix(fitted, "body", false, false, style, treeGlyphs(theme)).replace(/ +$/, "");
  return truncateToWidth(prefix, Math.max(1, width));
}

/** One status row: the card's hanging body indent, clipped to the card, never wrapped. */
function statusRowLine(
  status: ThreadStatus,
  width: number,
  style: StyleFn,
  paintLive: ((fullText: string, text: string) => string) | undefined,
  prefix: string,
  bodyCol: number,
  staticPaint: ThemeColor = "muted",
): string {
  const full = collapse(status.text);
  const text = truncateToWidth(full, Math.max(1, width - bodyCol));
  const painted =
    status.live && paintLive !== undefined
      ? paintLive(full, text)
      : style(status.highlight === true ? "warning" : staticPaint, text);
  return truncateToWidth(`${prefix}${painted}`, Math.max(1, width));
}

/**
 * Four rows per card when a status is supplied (title, two summary rows, status), else three.
 *
 * The title line is the template `marker [id] countdown spend TYPE session flavor subject`
 * with one space between segments and no dot glyphs. Only the subject shortens: it fills the cells
 * left after the whole segments and the stamp, ellipsizes to one visible character, then vanishes.
 * When even the fixed prefix plus stamp cannot fit, whole segments drop in order: the countdown, the
 * spend, the flavor, the session name, the type token, then the id. The right-aligned stamp always
 * survives, so the card never renders a partial segment or glyph. An unread card only repaints its
 * `[t#]` token with the accent; its glyphs and cells stay identical.
 */
export interface TodoCardView {
  subject: string;
  summary: readonly string[];
  ledgerLink?: boolean;
}

export function cardLines(
  thread: Thread,
  selected: boolean,
  width: number,
  style: StyleFn,
  now: number,
  cost = "",
  countdown = "",
  status?: ThreadStatus,
  paintLive?: (fullText: string, text: string) => string,
  theme?: Theme,
  focused = true,
  unread = false,
  todo?: TodoCardView,
  tree?: CardTree,
): string[] {
  const safeWidth = Math.max(1, width);
  const time = stamp(thread.messages.at(-1)?.at ?? thread.createdAt, now);
  const paint = selected && focused ? "accent" : "muted";
  const gutter = selected ? style(paint, "▌") : undefined;
  const markerText = selected ? "▌ " : "  ";
  const treeInfo = fittedTree(tree, safeWidth);
  const depth = treeInfo !== undefined && treeInfo.depth > 0 ? Math.floor(treeInfo.depth) : 0;
  const titleCol = depth === 0 ? 2 : 1 + 3 * depth;
  const bodyCol = titleCol + 2;
  const glyphs = treeGlyphs(theme);
  const titlePrefix =
    depth > 0 && treeInfo !== undefined ? treePrefix(treeInfo, "title", selected, focused, style, glyphs) : "";
  const titlePrefixWidth = visibleWidth(titlePrefix);
  const bodyPrefix =
    treeInfo !== undefined && (depth > 0 || treeInfo.hasChildren)
      ? treePrefix(treeInfo, "body", selected, focused, style, glyphs)
      : undefined;
  const parts = threadTitleParts(thread, cost, countdown, todo?.subject);
  const timeWidth = visibleWidth(time);
  let idPart = parts.id;
  let waitPart = parts.countdown;
  let spendPart = parts.cost;
  let typePart = parts.type;
  let sessionPart = parts.session;
  let flavorPart = parts.flavor;
  const tokens = (): string[] =>
    [idPart, waitPart, spendPart, typePart, sessionPart, flavorPart].filter(token => token !== "");
  const headFor = (subject: string): string => {
    const list = tokens();
    if (subject !== "") list.push(subject);
    if (depth > 0) return list.join(" ");
    return list.length === 0 ? markerText : `${markerText}${list.join(" ")}`;
  };
  const fits = (subject: string): boolean =>
    titlePrefixWidth + visibleWidth(headFor(subject)) + 1 + timeWidth <= safeWidth;
  // Whole segments drop from the optional end (countdown → id) until the prefix plus stamp fits;
  // the subject then takes the cells that are left.
  if (!fits("")) waitPart = "";
  if (!fits("")) spendPart = "";
  if (!fits("")) flavorPart = "";
  if (!fits("")) sessionPart = "";
  if (!fits("")) typePart = "";
  if (!fits("")) idPart = "";
  let subject = "";
  if (parts.subject !== "") {
    if (fits(parts.subject)) {
      subject = parts.subject;
    } else {
      const separator = tokens().length === 0 ? 0 : 1;
      const room = safeWidth - timeWidth - 1 - titlePrefixWidth - visibleWidth(headFor("")) - separator;
      if (room >= 1) subject = truncateToWidth(parts.subject, room);
    }
  }
  const head = headFor(subject);
  const gap = safeWidth - titlePrefixWidth - visibleWidth(head) - timeWidth;
  const styled = [
    ...(depth === 0 ? [style(paint, markerText)] : []),
    ...(idPart === "" ? [] : [style(unread ? "accent" : "muted", idPart)]),
    ...(waitPart === "" ? [] : [style("muted", waitPart)]),
    ...(spendPart === "" ? [] : [spendPaint(theme, style, spendPart)]),
    ...(typePart === "" ? [] : [style(threadKindColor(thread), typePart)]),
    ...(sessionPart === "" ? [] : [style("statusLineModel", sessionPart)]),
    ...(flavorPart === "" ? [] : [style("dim", flavorPart)]),
    ...(subject === "" ? [] : [style(selected ? "text" : "muted", subject)]),
  ];
  const first =
    gap >= 1
      ? `${titlePrefix}${styled.slice(0, 1).join("")}${styled.slice(1).join(" ")}${style("muted", `${" ".repeat(gap)}${time}`)}`
      : truncateToWidth(`${titlePrefix}${head} ${time}`, safeWidth);
  // The title's text starts at its depth column; the body rows hang two cells deeper in both states.
  const bodyWidth = Math.max(1, safeWidth - bodyCol);
  const wrappedSummary = todo === undefined ? wrapTextWithAnsi(summaryText(thread), bodyWidth) : undefined;
  const summaryLines =
    wrappedSummary === undefined
      ? todo!.summary.slice(0, 2).map(line => truncateToWidth(line, bodyWidth))
      : wrappedSummary.slice(0, 2);
  if (wrappedSummary !== undefined && wrappedSummary.length > 2 && summaryLines.length === 2) {
    summaryLines[1] = truncateToWidth(`${summaryLines[1]}…`, bodyWidth);
  }
  if (summaryLines.length === 0) summaryLines.push("");
  const body = [summaryLines[0] ?? "", summaryLines[1] ?? ""];
  const bodyLine = (text: string): string => {
    if (bodyPrefix !== undefined) return `${bodyPrefix}${selected ? style("text", text) : style("muted", text)}`;
    return selected ? `${gutter}${style("text", `   ${text}`)}` : style("muted", `    ${text}`);
  };
  const rows = [first, bodyLine(body[0]), bodyLine(body[1])];
  if (status !== undefined)
    rows.push(
      todo?.ledgerLink === true
        ? todoStatusRowLine(status, safeWidth, style, paintLive, gutter, selected ? "text" : "muted")
        : statusRowLine(
            status,
            safeWidth,
            style,
            paintLive,
            bodyPrefix ?? (selected ? `${gutter}   ` : "    "),
            bodyCol,
            selected ? "text" : "muted",
          ),
    );
  return rows;
}

/** A TODO status row ends in the dim clickable ` · ledger` link when it fits. */
function todoStatusRowLine(
  status: ThreadStatus,
  width: number,
  style: StyleFn,
  paintLive: ((fullText: string, text: string) => string) | undefined,
  gutter: string | undefined,
  staticPaint: ThemeColor,
): string {
  const suffix = " · ledger";
  const lead = `${gutter ?? " "}   `;
  const room = Math.max(1, width - visibleWidth(lead) - visibleWidth(suffix));
  const full = collapse(status.text);
  const text = truncateToWidth(full, room);
  const painted =
    status.live && paintLive !== undefined
      ? paintLive(full, text)
      : style(status.highlight === true ? "warning" : staticPaint, text);
  const suffixPainted = visibleWidth(lead) + visibleWidth(text) + visibleWidth(suffix) <= width ? style("dim", suffix) : "";
  return truncateToWidth(`${lead}${painted}${suffixPainted}`, Math.max(1, width));
}

/** Glyph for a TODO task's status in cards and checklist rows. */
function todoStatusGlyph(status: TodoStatus): string {
  if (status === "completed") return "✓";
  if (status === "in_progress") return "▣";
  if (status === "abandoned") return "⊘";
  return "☐";
}

/** Cards occupy four content rows plus one blank row each. */
export function cardIndexAt(bodyLine: number, scrollOffset: number): number {
  return Math.floor((scrollOffset + Math.max(0, bodyLine)) / 5);
}

/**
 * Plan threads show the current round: it starts at the operator's refinement whose
 * revised plan has since been posted, so drafting keeps the old round and the posted
 * revision snaps the window to "your refinement + the new plan".
 */
function turnStart(thread: Thread): number {
  if (thread.kind !== "plan") return 0;
  const messages = thread.messages;
  let revision = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (revision < 0) {
      if (message.author === "director" && message.choice === "plan") revision = index;
      continue;
    }
    if (message.author === "operator" && message.data?.decision === "refine") return index;
  }
  return 0;
}

/** Current accent paint, used when a role token or a resolved name color cannot be applied. */
function accentLabel(label: string, style: StyleFn): string {
  try {
    return style("accent", label);
  } catch {
    return label;
  }
}

function tokenLabel(color: ThemeColor, label: string, style: StyleFn): string {
  try {
    return style(color, label);
  } catch {
    return accentLabel(label, style);
  }
}

/** Fixed speaker palettes: warm light gold to deep gold, sky blue to deep blue, light red to deep red, violet. */
const DIRECTOR_GOLD = { from: "#ffd75e", to: "#c9962b" };
const OPERATOR_BLUE = { from: "#8fd3ff", to: "#2f6fd0" };
const ADVISOR_RED = { from: "#ff8f8f", to: "#c02b2b" };
const DECISION_VIOLET = { from: "#b9a8ff", to: "#6a52c9" };

/** Director, Operator, Advisor and Decision names fade fixed palettes; worker names hash quietly. */
function speakerPaint(label: string, style: StyleFn, theme?: Theme): string {
  if (label === "Director")
    return gradientWord(theme, label, "accent", "border", DIRECTOR_GOLD) ?? tokenLabel("accent", label, style);
  if (label === "Operator")
    return (
      gradientWord(theme, label, "customMessageLabel", "accent", OPERATOR_BLUE) ??
      tokenLabel("userMessageText", label, style)
    );
  if (label === "Advisor")
    return gradientWord(theme, label, "warning", "error", ADVISOR_RED) ?? tokenLabel("warning", label, style);
  if (label === "Decision")
    return (
      gradientWord(theme, label, "borderAccent", "accent", DECISION_VIOLET) ??
      tokenLabel("borderAccent", label, style)
    );
  if (theme === undefined) return accentLabel(label, style);
  try {
    const ansi = sessionAccentSgr(theme, label);
    if (ansi !== undefined) return `${ansi}${label}\x1b[39m`;
  } catch {
    // A partial or throwing theme (or an unsupported hex) keeps the old accent label.
  }
  return accentLabel(label, style);
}

/** Per-message block cache for conversation rendering; a miss builds and stores the block. */
interface ConversationBlockCache {
  message(message: Message, key: string, build: () => string[]): string[];
  stripped(message: Message, text: string): string;
}

/** The pending band: held rows that have no `Message` yet, in queue order below the conversation. */
function conversationPendingLines(
  pending: readonly PendingReply[],
  width: number,
  style: StyleFn,
  render: (text: string, textStyle?: string) => readonly string[],
  now: number,
  theme?: Theme,
): string[] {
  const lines: string[] = [];
  if (pending.length === 0) return lines;
  const glyph = theme?.symbols.symbol("status.info") || "·";
  const rule = theme?.symbols.box.horizontal || "─";
  // A held row reads dark and italic; outside the board a partial theme keeps the dim fallback.
  const quiet = (text: string): string => (theme ? theme.style("muted em", text) : style("dim", text));
  for (const row of pending) {
    lines.push("");
    if (row.notice !== undefined) {
      lines.push(...noticeRow(`${row.text} · queued for: ${queuedAge(now - row.queuedAt)}`, width, style, glyph, rule));
      continue;
    }
    lines.push(quiet(`Operator · ${stamp(row.queuedAt, now)} · queued for: ${queuedAge(now - row.queuedAt)}`));
    if (row.data !== undefined) {
      lines.push(quiet("  answers:"));
      for (const [key, value] of Object.entries(row.data)) {
        const text = replaceTabs(`${collapse(sanitizeText(key))}: ${formatValue(value)}`);
        for (const wrapped of wrapTextWithAnsi(text, Math.max(1, width - 5))) lines.push(quiet(`    ${wrapped}`));
      }
    } else {
      for (const line of render(sanitizeText(stripTodoMarkers(row.text)), "muted em")) lines.push(`  ${line}`);
    }
  }
  return lines;
}

/** The selected thread's delivered rows, each cached as a block keyed by width, stamp, and separator. */
function conversationMessageLines(
  thread: Thread,
  width: number,
  style: StyleFn,
  render: (text: string, textStyle?: string) => readonly string[],
  now: number,
  theme: Theme | undefined,
  cache: ConversationBlockCache | undefined,
): string[] {
  const lines: string[] = [];
  const start = turnStart(thread);
  const messages = thread.messages;
  const glyph = theme?.symbols.symbol("status.info") || "·";
  const rule = theme?.symbols.box.horizontal || "─";
  for (let index = start; index < messages.length; index += 1) {
    const message = messages[index]!;
    const separator = index < messages.length - 1 ? 1 : 0;
    const key = `${width}\u0000${stamp(message.at, now)}\u0000${separator}`;
    const build = (): string[] => {
      const block: string[] = [];
      if (isNotice(message)) {
        const body = messageBody(message);
        const note = hasFormNote(message);
        const tone = message.notice === "error" ? "error" : "muted";
        if (body) block.push(...noticeRow(body, width, style, glyph, rule, tone));
        if (note) block.push(...noticeRow(FORM_OPEN_ROW, width, style, glyph, rule, tone));
        if ((body || note) && separator === 1) block.push("");
        return block;
      }
      const answered = message.author === "operator" && message.data && Object.keys(message.data).length > 0;
      const body = messageBody(message);
      const form = message.author === "director" && formHtml(message) !== undefined;
      const note = hasFormNote(message);
      // A message left with nothing drawable (bare markup, a stripped form) draws no header at all.
      if (!answered && !body && !form && !note) return block;
      const name = speakerLabel(message);
      const label = truncateToWidth(name, 32);
      block.push(`${speakerPaint(label, style, theme)}${style("muted", ` · ${stamp(message.at, now)}`)}`);
      if (answered) {
        block.push(style("muted", "  answers:"));
        for (const [key, value] of Object.entries(message.data!)) {
          const text = replaceTabs(`${collapse(sanitizeText(key))}: ${formatValue(value)}`);
          // One cell short of the indent plus the bar's blank gap, like the markdown body above.
          for (const wrapped of wrapTextWithAnsi(text, Math.max(1, width - 5))) {
            block.push(`    ${wrapped}`);
          }
        }
      } else if (body) {
        const stripped = cache === undefined ? sanitizeText(stripTodoMarkers(body)) : cache.stripped(message, body);
        for (const line of render(stripped)) block.push(`  ${line}`);
      }
      if (form) block.push(style("muted", "  [form]"));
      if (note) block.push(...noticeRow(FORM_OPEN_ROW, width, style, glyph, rule));
      if (separator === 1) block.push("");
      return block;
    };
    const rows = cache === undefined ? build() : cache.message(message, key, build);
    for (const row of rows) lines.push(row);
  }
  return lines;
}

export function conversationLines(
  thread: Thread,
  width: number,
  style: StyleFn,
  render: (text: string, textStyle?: string) => readonly string[],
  now: number,
  theme?: Theme,
  pending: readonly PendingReply[] = [],
  cache?: ConversationBlockCache,
): string[] {
  const lines = conversationMessageLines(thread, width, style, render, now, theme, cache);
  for (const row of conversationPendingLines(pending, width, style, render, now, theme)) lines.push(row);
  return lines;
}

function streamLines(
  snapshot: StreamSnapshot,
  width: number,
  style: StyleFn,
  render: (text: string, textStyle?: string, block?: { id: number; kind: string; text: string }) => readonly string[],
  theme: Theme,
): string[] {
  const lines: string[] = [];
  if (snapshot.blocks.length === 0) {
    lines.push(style("muted", snapshot.turn || " no output yet"));
    return lines;
  }
  const proseStyle = theme.has("assistantMessageText") ? "assistantMessageText" : undefined;
  for (const block of snapshot.blocks) {
    // One condensed row per tool call; truncating here keeps the pane from wrapping it.
    if (block.kind === "tool") {
      lines.push(truncateToWidth(style("dim", `▸ ${block.text}`), Math.max(1, width)));
      continue;
    }
    if (block.kind === "thinking") lines.push(style("thinkingText", " · thinking"));
    for (const line of render(block.text, block.kind === "thinking" ? "thinkingText em" : proseStyle, block)) {
      lines.push(line);
    }
    lines.push("");
  }
  if (snapshot.turn) lines.push("", style("muted", snapshot.turn));
  // A one-row viewport must show the newest content row, not the block spacer above it.
  while (lines.at(-1) === "") lines.pop();
  return lines;
}

interface PaneOptions {
  body: (width: number, height: number) => readonly string[];
  onMouse?: (event: BoardMouseEvent, line: number, col: number, width: number) => boolean;
  /** Cells of gutter on each side: the body draws `pad * 2` narrower and sits that far off both frame edges. */
  pad?: number;
  /** Cells of right gutter alone; defaults to `pad`. `0` lets a body's last column sit against the frame. */
  padRight?: number;
  /** Whether this render's body takes the pane's full height: no blank row above the bottom edge. */
  fill?: () => boolean;
}

/** Exact-height pane: the body, then one blank row above the pane's bottom edge (`fill` drops it). */
class Pane {
  #height = 1;
  #width = 1;
  #bodyBox = { bodyTop: 0, inset: 0, bodyWidth: 1, bodyHeight: 1 };
  /** The body array identity and geometry the last render wrapped; a reused body skips the wrap pass. */
  #cachedBody: readonly string[] | undefined;
  #cachedWidth = -1;
  #cachedHeight = -1;
  #cachedBlank = -1;
  #cachedRows: readonly string[] | undefined;

  constructor(private readonly options: PaneOptions) {}

  setHeight(height: number): void {
    this.#height = Math.max(0, Math.floor(height));
  }

  /** Body box from the last render, including the geometry skipped by the row cache. */
  bodyBox(): { bodyTop: number; inset: number; bodyWidth: number; bodyHeight: number } {
    return this.#bodyBox;
  }

  render(width: number): readonly string[] {
    const safeWidth = Math.max(1, width);
    this.#width = safeWidth;
    const height = this.#height;
    if (height <= 0) {
      this.#bodyBox = { bodyTop: 0, inset: Math.max(0, this.options.pad ?? 0), bodyWidth: this.#width, bodyHeight: 0 };
      return [];
    }
    // shortcut: panes under 2 content rows drop the bottom padding, their content row wins.
    const blank = height >= 2 && this.options.fill?.() !== true ? 1 : 0;
    const inset = Math.max(0, this.options.pad ?? 0);
    const right = Math.max(0, this.options.padRight ?? inset);
    const bodyWidth = Math.max(1, safeWidth - inset - right);
    const bodyHeight = Math.max(0, height - blank);
    this.#bodyBox = { bodyTop: 0, inset, bodyWidth, bodyHeight };
    const body = bodyHeight > 0 ? this.options.body(bodyWidth, bodyHeight) : [];
    if (
      this.#cachedRows !== undefined &&
      body === this.#cachedBody &&
      safeWidth === this.#cachedWidth &&
      height === this.#cachedHeight &&
      blank === this.#cachedBlank
    ) {
      return this.#cachedRows;
    }
    const lines: string[] = [];
    // Soft-wrap body rows at the inset width, then clip to the fixed pane height so wrapping never resizes the board.
    const wrapped: string[] = [];
    for (const line of body) wrapped.push(...wrapTextWithAnsi(replaceTabs(line), bodyWidth));
    const gutter = " ".repeat(inset);
    const suffix = " ".repeat(right);
    for (let line = 0; line < bodyHeight; line++) {
      // Host rows end in a full reset; a board row concatenates panes, so each body row closes its own SGR.
      const row = `${gutter}${wrapped[line] ?? ""}${suffix}`;
      lines.push(row.includes("\x1b[") ? `${row}\x1b[0m` : row);
    }
    if (blank > 0) lines.push("");
    this.#cachedBody = body;
    this.#cachedWidth = safeWidth;
    this.#cachedHeight = height;
    this.#cachedBlank = blank;
    this.#cachedRows = lines;
    return lines;
  }

  routeMouse(event: BoardMouseEvent, line: number, col: number): void {
    const inset = Math.max(0, this.options.pad ?? 0);
    const right = Math.max(0, this.options.padRight ?? inset);
    this.options.onMouse?.(event, line, col - inset, Math.max(1, this.#width - inset - right));
  }
}

/** One-row labelled rule above pane. */
class StatusStrip {
  constructor(
    private readonly line: (width: number) => string,
    private readonly onMouse?: (event: BoardMouseEvent, col: number) => void,
  ) {}

  render(width: number): readonly string[] {
    return [this.line(Math.max(1, width))];
  }

  routeMouse(event: BoardMouseEvent, _line: number, col: number): void {
    this.onMouse?.(event, col);
  }
}

interface FrameGlyphs {
  topLeft: string;
  topRight: string;
  bottomLeft: string;
  bottomRight: string;
  horizontal: string;
  vertical: string;
  teeDown: string;
  teeUp: string;
  teeLeft: string;
  teeRight: string;
  cross: string;
}

/** Top border + at least 3 body rows + separator + bottom row + border. */
const FULL_FRAME_MIN_ROWS = 7;

/** Which frame cells carry the accent this render, and each cell's place inside its lit run. */
interface FrameMask {
  lit: Uint8Array;
  /** 0 at the start of the cell's lit horizontal run, 1 at its end. */
  across: Float32Array;
  /** Same, down the cell's lit vertical run. */
  down: Float32Array;
}

/** A pane's cells in board coordinates, both edges inclusive. */
interface PaneRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** Per-render selection geometry for one text pane, in board coordinates. */
interface SelectionFrame {
  /** Pane rect inside the frame border (top row, left column, and its size). */
  rect: { top: number; left: number; width: number; height: number };
  /** First body row offset, left inset, and the body box computed by `Pane.render`. */
  bodyTop: number;
  inset: number;
  bodyWidth: number;
  bodyHeight: number;
  /** Rows a pointer selection may address (TODO footer rows are excluded). */
  selectableHeight: number;
  /** The pane's viewport (lines, scroll, width). */
  viewport: Viewport;
}

/** One-cell border around the fullscreen board; the top border carries status, the bottom row the footer. */
class BoardFrame {
  #height = 1;

  constructor(
    private readonly content: LayoutChild,
    private readonly top: (width: number) => string,
    private readonly bottom: (width: number) => string,
    private readonly glyphs: () => FrameGlyphs,
    private readonly style: StyleFn,
  ) {}

  setHeight(height: number): void {
    this.#height = Math.max(2, Math.floor(height));
    this.content.setHeight?.(this.#bodyHeight());
  }

  #fullChrome(): boolean {
    return this.#height >= FULL_FRAME_MIN_ROWS;
  }

  #bodyHeight(): number {
    return this.#height - (this.#fullChrome() ? 4 : 2);
  }

  render(width: number): readonly string[] {
    const total = Math.max(3, width);
    const inner = total - 2;
    const glyphs = this.glyphs();
    // Status segments carry their own SGR; only the border rule around them is borderMuted.
    // Frame chrome is `╭─ ` before and ` ─...─╮` after; the builder gets the frame width
    // and owns the whole top-run budget so it can place a segment by column.
    const statusWidth = topRunWidth(total);
    const status = this.top(total);
    const topFill = glyphs.horizontal.repeat(Math.max(0, statusWidth - visibleWidth(status)));
    // Keep the reserved cell before the corner, but never leave a blank inside a rule run.
    const topJoin = plainText(status).at(-1) === glyphs.horizontal ? glyphs.horizontal : " ";
    const lines = [
      `${this.style("borderMuted", `${glyphs.topLeft}${glyphs.horizontal} `)}${status}${this.style(
        "borderMuted",
        `${topJoin}${topFill}${glyphs.horizontal}${glyphs.topRight}`,
      )}`,
    ];
    // In full chrome the footer builder owns the bottom row's `inner` cells and the frame adds the
    // side rules and any shortfall pad; in compact chrome it owns the border row itself.
    const footer = truncateToWidth(this.bottom(inner), inner);
    const body = this.content.render(inner);
    for (let row = 0; row < this.#bodyHeight(); row += 1) {
      const line = truncateToWidth(body[row] ?? "", inner);
      const pad = " ".repeat(Math.max(0, inner - visibleWidth(line)));
      lines.push(
        `${this.style("borderMuted", glyphs.vertical)}${line}${pad}${this.style("borderMuted", glyphs.vertical)}`,
      );
    }
    if (this.#fullChrome()) {
      const rule = glyphs.horizontal.repeat(inner);
      const pad = " ".repeat(Math.max(0, inner - visibleWidth(footer)));
      lines.push(this.style("borderMuted", `${glyphs.teeRight}${rule}${glyphs.teeLeft}`));
      lines.push(`${this.style("borderMuted", glyphs.vertical)}${footer}${pad}${this.style("borderMuted", glyphs.vertical)}`);
      lines.push(this.style("borderMuted", `${glyphs.bottomLeft}${rule}${glyphs.bottomRight}`));
      return lines;
    }
    // Hint text ends in its own reset; each chrome segment carries its own muted SGR so the
    // fill and the corner never inherit the reset.
    lines.push(
      `${this.style("borderMuted", glyphs.bottomLeft)}${footer}${this.style(
        "borderMuted",
        `${glyphs.horizontal.repeat(Math.max(0, inner - visibleWidth(footer)))}${glyphs.bottomRight}`,
      )}`,
    );
    return lines;
  }

  routeMouse(event: BoardMouseEvent, line: number, col: number): void {
    if (line <= 0 || line > this.#bodyHeight() || col <= 0) return;
    this.content.routeMouse?.(event, line - 1, col - 1);
  }

  dispose(): void {
    this.content.dispose?.();
  }
}

type ContextDetailPhase = "idle" | "loading" | "ready" | "unavailable";

interface ContextDetailOpenState {
  model: ContextDetailModel;
  phase: ContextDetailPhase;
  returnFocus: PaneFocus;
  threadId: string | undefined;
}

type ContextDetailHit =
  | { line: number; kind: "overview"; rowKey: string; selectable: boolean }
  | { line: number; kind: "entry"; entryId: string };

interface ContextDetailBodyItem {
  text: string;
  hit?: { kind: "overview"; rowKey: string; selectable: boolean } | { kind: "entry"; entryId: string };
}

/** Pointer double-click window and slop for resetting the selected thread's pane shape. */
const PANE_RESET_DOUBLE_CLICK_MS = 500;
const PANE_RESET_CLICK_SLOP = 1;

/** A pane percentage clamped to the supported band and rounded to two decimals. */
function panePercent(value: number): number {
  return Math.round(Math.max(PANE_PERCENT_MIN, Math.min(PANE_PERCENT_MAX, value)) * 100) / 100;
}

/** Fullscreen four-pane board: threads, stream, conversation, input. */
export class BoardView {
  /** Set by the host mount; the board routes focus internally. */
  focused = false;

  readonly #deps: BoardViewDeps;
  readonly #style: StyleFn;
  readonly #markdown: MarkdownFn;
  /** Read for the settings contract; the board's own editor draws none of it (see `composer.ts`). */
  readonly #settings: ComposerSettings;
  readonly #editor: EditorModel;
  readonly #titleEditor: EditorModel;
  readonly #todoEditor: TodoEditor;
  readonly #todoPromptEditor: EditorModel;
  readonly #todoBudgetEditor: EditorModel;
  /** The prompt shape the one-line editor was last seeded from. */
  #todoPromptKey: string | undefined;
  /** The active budget field the budget editor was last seeded from. */
  #todoBudgetKey: string | undefined;
  /** A pointer drag on a task row, armed on press and committed on release. */
  #todoDrag: { content: string } | undefined;
  /** Render-time TODO pane hits in content-row coordinates (scrolled by the viewport offset). */
  #todoRowHits: Array<{
    line: number;
    kind: "phase" | "task";
    phase: string;
    index: number;
    content?: string;
    glyphStart?: number;
    glyphEnd?: number;
    meterStart?: number;
    meterEnd?: number;
  }> = [];
  /** Header ledger/list hit rect on the TODO pane's header line (content-column range). */
  #todoHeaderHit: { line: number; start: number; end: number } | undefined;
  /** TODO footer hint rects, pane-body local rows. */
  #todoHintRects: HintRect[] = [];
  /** TODO prompt hint rects, Input-pane body local rows. */
  #todoPromptHintRects: HintRect[] = [];
  /** Visible TODO card ledger links from the last threads render. */
  #todoCardLedgerHits: Array<{ threadId: string; card: number; start: number; end: number }> = [];
  /** Last rendered TODO content viewport height, for page moves, pointer bounds and selection. */
  #todoPaneHeight = 1;
  readonly #root: BoardFrame;
  readonly #threadsView: Viewport;
  readonly #conversationView: Viewport;
  readonly #streamView: Viewport;
  readonly #right: RowStack;
  readonly #left: RowStack;
  readonly #split: ColumnSplit;
  readonly #statusSettings: StatusSettings;
  readonly #threadsPane: Pane;
  readonly #streamPane: Pane;
  readonly #leftStrip: StatusStrip;
  readonly #rightStrip: StatusStrip;
  readonly #conversationPane: Pane;
  readonly #inputPane: Pane;
  /** The paint environment the mounted node's rows are drawn in: theme, focus, clock. */
  readonly #paint: StaticEnvironment;
  /** The host mount: one fullscreen canvas of the board's own role. */
  readonly #node: UiNode;
  #leftRatio: number;
  #threadsRatio: number;
  #conversationRatio: number;
  /** The board-open settings layout, normalized: the baseline for unsaved threads and frame resets. */
  #baselineShape: PaneShape;
  /** Whether the live ratios differ from the selected thread's persisted shape. */
  #shapeDirty = false;
  #drag: "columns" | "threads" | "conversation" | "cross" | undefined;
  /** Whether the active drag actually moved a divider. */
  #dragMoved = false;
  /** A left press on a pane-frame cell waiting for its release to become a clean click. */
  #framePress: { row: number; col: number; at: number } | undefined;
  /** The last clean frame click, for matching a double-click reset. */
  #lastFrameClick: { row: number; col: number; at: number } | undefined;
  /** Swallow the release that belongs to the reset press that just fired. */
  #swallowRelease = false;
  /** A live scrollbar-thumb grab: the view, its render width, the pointer's grip and pane-top row. */
  #scrollDrag: { view: Viewport; width: number; grab: number; origin: number } | undefined;
  #lastWidth = 0;
  #lastHeight = 0;
  /** Active pane text selection (absolute content lines) or undefined. */
  #selection: Selection | undefined;
  /** Whether the current left press-drag created or extended the selection. */
  #selectionDragged = false;
  /** A left press inside a text pane body waiting for the first drag motion. */
  #selectionCandidate: { pane: SelectionPane; line: number; col: number } | undefined;
  /** Per-render geometry of the three text panes (threads, stream, conversation). */
  #paneFrames: Partial<Record<SelectionPane, SelectionFrame>> = {};
  /** Budget bar hit rectangles and body row from the last render. */
  #budgetHits: Array<{ field: "tokens" | "cost" | "seconds"; start: number; end: number }> = [];
  #budgetBarRow = -1;
  #budgetEdit:
    | { threadId: string; field: "tokens" | "cost" | "seconds"; draft: string; selectAll: boolean; error: boolean }
    | undefined;
  /** Threads content width from the last render; the reveal runs before the next one. */
  #threadsWidth = 1;
  /** This render's session accent stops; absent leaves every gradient on today's tokens. */
  #accent: SessionAccentStops | undefined;
  #disposed = false;

  #selected: string | undefined;
  #sort: ThreadSort;
  #focus: PaneFocus;
  #notice: { text: string; threadId: string | undefined } | undefined;
  #progress: string | undefined;
  get #busy(): boolean {
    return this.#progress !== undefined;
  }
  #newThread:
    | { step: "kind" | "title"; kind: NewThreadKind; kinds: readonly NewThreadKind[] }
    | undefined;
  /** Kind-menu row hits from the last render, in Pane body-local line indices. */
  #newThreadHits: Array<{ line: number; kind: NewThreadKind }> = [];
  /** New-thread menu hint rects, in Pane body-local line indices. */
  #newThreadHintRects: HintRect[] = [];
  #titleError: string | undefined;
  #titleFocus: PaneFocus | undefined;
  #dirtyText: string | undefined;
  #loadingDraft = false;
  #conversationHeight = 1;
  #conversationSize: ConversationSize | undefined;
  #pendingScroll: "bottom" | number | undefined;
  /** Fallback plan-review reveal record when the extension does not supply shared state. */
  #planRevealed = new Map<string, number>();
  #conversationCache: { key: string; epoch: number; lines: string[] } | undefined;
  /** Rendered Markdown bodies by `width | epoch | textStyle | text`; content-keyed, so it never goes stale. */
  #markdownCache = new Map<string, readonly string[]>();
  /** The thread list, its counts and status facts for the frame being rendered: all die with it. */
  #threadsCache:
    | { list: Thread[]; board: number; awaiting: number; selectedId?: string; selected?: Thread }
    | undefined;
  #statusCache: BoardStatusFacts | undefined;
  /** The board state read once for this frame; the signature and cards share it. */
  #frameBoardState: BoardState | undefined;
  /** The Stream snapshot for this frame; the pane and the live focus gate read the same copy. */
  #streamCache: StreamSnapshot | undefined;
  /** One countdown map, queued-count map, seen map, activity map and facts memo per frame. */
  #countdownsFrame: ReadonlyMap<string, number | undefined> | undefined;
  #queuedCountsFrame: ReadonlyMap<string, number> | undefined;
  #activityFrame = new Map<string, string | undefined>();
  /** Fallback mirror activity keyed by the mirror's content fields, so a stable frame re-reads nothing. */
  #activityCache = new Map<string, { version: string; activity: string | undefined }>();
  #factsFrame = new Map<string, BoardStatusFacts | undefined>();
  #seenFrame: ReadonlyMap<string, number> | undefined;
  #todoPhasesFrame: readonly TodoPhase[] | undefined;
  #todoPhasesFingerprintFrame: string | undefined;
  #budgetViewFrame = new Map<string, ThreadBudgetView | undefined>();
  /** Pane rows keyed by explicit signatures; a hit skips the pane body entirely. */
  #threadsPaneCache: { key: string; rows: readonly string[] } | undefined;
  #streamPaneCache: { key: string; rows: readonly string[]; legendRows: number } | undefined;
  /** The content key whose lines the stream viewport currently holds. */
  #streamViewKey: string | undefined;
  #conversationPaneCache: { key: string; rows: readonly string[] } | undefined;
  #todoPaneCache:
    | {
        key: string;
        rows: readonly string[];
        rowHits: Array<{
          line: number;
          kind: "phase" | "task";
          phase: string;
          index: number;
          content?: string;
          glyphStart?: number;
          glyphEnd?: number;
          meterStart?: number;
          meterEnd?: number;
        }>;
        headerHit: { line: number; start: number; end: number } | undefined;
        hintRects: HintRect[];
        paneHeight: number;
      }
    | undefined;
  /** Per-card rendered rows keyed by their inputs; survives pane misses so unchanged cards skip work. */
  #cardRowsCache = new Map<string, { key: string; rows: string[] }>();
  /** Per-message conversation blocks and stripped bodies. */
  #conversationMessageCache = new WeakMap<Message, { key: string; rows: string[] }>();
  #conversationStrippedCache = new WeakMap<Message, { text: string; stripped: string }>();
  #conversationMessageEpoch = -1;
  /** The combined base + pending conversation rows for the last body key. */
  #conversationBodyCache: { key: string; lines: string[] } | undefined;
  #conversationPendingCache: { key: string; lines: string[] } | undefined;
  /** Held replies read once per frame and filtered once per thread. */
  #pendingRepliesFrame: readonly PendingReply[] | undefined;
  #pendingByThreadFrame = new Map<string, readonly PendingReply[]>();
  /** Stream block markdown rows keyed by the stable snapshot block object and its content. */
  #streamBlockRows = new WeakMap<object, { text: string; textStyle: string | undefined; width: number; epoch: number; rows: readonly string[] }>();
  /** The conversation viewport's current lines identity and the keys that produced them. */
  #conversationViewKey: string | undefined;
  /** TODO ledger lines keyed by the stable ledger array and width/theme. */
  #todoLedgerLines: { entries: readonly TodoLedgerEntry[]; width: number; epoch: number; lines: string[] } | undefined;
  /** Context detail wrapped rows keyed by width/paint/text. */
  #contextWrapCache = new Map<string, readonly string[]>();
  /** The first shown plan-review anchor is computed only when the conversation content changes. */
  #planAnchorKey: string | undefined;
  /** Whether the composer currently shows a deferred `->` marker. */
  #composerMarker = false;
  /** The TODO phases fingerprint the editor was last synced from. */
  #todoPhasesSynced: string | undefined;
  /** Stream body rows the last frame gave a running compaction's category key; the mouse skips them. */
  #streamLegendRows = 0;
  /** The accent mask for the geometry it was built from: a key mismatch rebuilds it. */
  #maskCache: { key: string; mask: FrameMask | undefined } | undefined;
  #form: BoardForm | undefined;
  /** Disposer of the detached owner that keeps the form's nodes alive across paints. */
  #formRoot: (() => void) | undefined;
  #formThreadId: string | undefined;
  #formMessage: Message | undefined;
  /** Operator answers kept per thread, so a switch away and back rebuilds them. */
  #formAnswers = new Map<string, Readonly<Record<string, FormAnswers>>>();
  /** The form message that was answered: its answers must not be stashed again on release. */
  #formAnswered: Message | undefined;
  /** The form and links signature last synced, so applyQuestionLinks runs only on a change. */
  #questionLinksForm: BoardForm | undefined;
  #questionLinksKey = "";
  /** The last link failure notice shown for this form, so a stable failure paints once. */
  #questionLinkNoticeKey = "";
  #formVisible = false;
  #autoFocusForm = false;
  /** The open Context detail overlay: model, load phase, viewed thread, and focus to restore. */
  #contextDetail: ContextDetailOpenState | undefined;
  /** Per-render hit rows of the Context detail body, in pane body rows. */
  #contextDetailHits: ContextDetailHit[] = [];
  /** Per-render hint rects of the Context detail overlay, in Input-pane body rows. */
  #contextDetailHintRects: HintRect[] = [];
  /** Last detail render's body row count, for page keys. */
  #contextDetailBodyHeight = 1;
  /** Whether the next detail render should reveal its selected row or entry block. */
  #contextDetailReveal = true;
  /** Input strip gauge hit columns from the last render; zero/negative when inert. */
  #stripHits: { gaugeWidth: number; shrinkCol: number } = { gaugeWidth: 0, shrinkCol: -1 };

  constructor(deps: BoardViewDeps) {
    this.#deps = deps;
    this.#style = (color, text) => deps.theme.fg(color, text);
    this.#sort = deps.threadSort ?? "activity";
    this.#markdown = deps.markdown ?? markdownRows;
    this.#settings = deps.composer ?? DEFAULT_COMPOSER_SETTINGS;
    this.#statusSettings = deps.statusSettings ?? DEFAULT_STATUS_SETTINGS;
    const layout = deps.layout ?? DEFAULT_PANE_LAYOUT;
    this.#baselineShape = {
      leftColumnPercent: panePercent(layout.leftColumnPercent),
      threadsPercent: panePercent(layout.threadsPercent),
      conversationPercent: panePercent(layout.conversationPercent),
    };
    this.#selected = deps.initialThreadId;
    const initialKey = this.#paneShapeKey(this.#selected);
    const initial = this.#ratiosFor(initialKey === undefined ? undefined : deps.paneShapes().get(initialKey));
    this.#leftRatio = initial.left;
    this.#threadsRatio = initial.threads;
    this.#conversationRatio = initial.conversation;
    this.#focus = deps.initialFocus ?? "threads";
    this.#paint = staticEnvironment(deps.theme);
    this.#editor = new EditorModel({
      placeholder: "Reply to this thread",
      autocomplete: gateAutocomplete(deps.autocomplete),
      maxSuggestions: deps.composer?.autocompleteMaxVisible ?? 5,
      onChange: () => {
        if (this.#loadingDraft) return;
        const text = this.#editor.text();
        this.#dirtyText = text;
        const marker = text.split("\n").some(line => hasQueueMarker(line));
        if (marker !== this.#composerMarker) {
          this.#composerMarker = marker;
          this.#deps.onComposerChange?.();
        }
      },
      onSubmit: text => {
        this.#editor.clearDraft();
        void this.#submit(text);
      },
    });
    this.#loadText(this.#selected === undefined ? "" : (deps.drafts().get(this.#selected) ?? ""));
    this.#pendingScroll = "bottom";

    this.#titleEditor = new EditorModel({ placeholder: "Thread title", onSubmit: text => this.#submitTitle(text) });
    this.#todoEditor = new TodoEditor({
      phases: () => this.#deps.todoPhases?.() ?? [],
      commit: (phases, actor, options) => {
        if (this.#deps.commitTodo === undefined) return { ok: false, error: "ViBoard: todo editing is unavailable." };
        const result = this.#deps.commitTodo(phases, actor, options);
        if (result.ok) this.#deps.host.requestRender();
        return result;
      },
      taskBudget: tag => this.#deps.todoTaskBudget?.(tag)?.budget ?? undefined,
      setTaskBudget: (tag, caps) => {
        if (this.#deps.setTodoTaskBudget === undefined)
          return { ok: false, error: "ViBoard: task budgets are unavailable." };
        const result = this.#deps.setTodoTaskBudget(tag, caps);
        if (result.ok) this.#deps.host.requestRender();
        return result;
      },
      notify: text => this.#showNotice(text, this.#selected),
    });
    this.#todoPromptEditor = new EditorModel({
      placeholder: "",
      onChange: () => {
        const text = this.#todoPromptEditor.text();
        if (this.#todoEditor.prompt !== undefined) this.#todoEditor.setPromptText(text);
      },
      onSubmit: () => {
        this.#todoEditor.setPromptText(this.#todoPromptEditor.text());
        this.#todoEditor.submitPrompt();
      },
    });
    this.#todoBudgetEditor = new EditorModel({
      placeholder: "",
      onChange: () => {
        const prompt = this.#todoEditor.budgetPrompt;
        if (prompt !== undefined) this.#todoEditor.setBudgetDraft(prompt.field, this.#todoBudgetEditor.text());
      },
      onSubmit: () => {
        const prompt = this.#todoEditor.budgetPrompt;
        if (prompt === undefined) return;
        this.#todoEditor.setBudgetDraft(prompt.field, this.#todoBudgetEditor.text());
        this.#todoEditor.submitBudgetField();
      },
    });

    // Resolved per render from the live theme, so a theme swap repaints the scrollbars.
    const scrollbarTheme = {
      track: (text: string) => scrollbarPaints(this.#deps.theme)?.track(text) ?? text,
      thumb: (text: string) => scrollbarPaints(this.#deps.theme)?.thumb(text) ?? text,
    };
    this.#threadsView = new Viewport({
      height: 1,
      scrollbar: "auto",
      ellipsis: Ellipsis.Omit,
      theme: scrollbarTheme,
    });
    // Always-on scrollbar owns the gutter, keeping the Markdown width stable when content overflows.
    this.#conversationView = new Viewport({
      height: 1,
      scrollbar: "always",
      anchor: "end",
      ellipsis: Ellipsis.Omit,
      theme: scrollbarTheme,
    });
    this.#streamView = new Viewport({
      height: 1,
      scrollbar: "auto",
      followTail: true,
      ellipsis: Ellipsis.Omit,
      theme: scrollbarTheme,
    });

    this.#threadsPane = new Pane({
      body: (width, height) => this.#renderThreads(width, height),
      onMouse: (event, line, col, width) => this.#threadsMouse(event, line, col, width),
    });
    this.#streamPane = new Pane({
      body: (width, height) => {
        if (this.#newThread !== undefined) return this.#renderNewThreadMenu(width);
        return this.#renderStream(width, height);
      },
      onMouse: (event, line, col, width) =>
        this.#newThreadMouse(event, line, col, width) ||
        this.#scrollMouse(this.#streamView, event, line, col, width),
      pad: 1,
      padRight: 0,
    });
    this.#conversationPane = new Pane({
      body: (width, height) => this.#renderConversation(width, height),
      onMouse: (event, line, col, width) => this.#conversationMouse(event, line, col, width),
      pad: 1,
      padRight: 0,
      fill: () => this.#todoEditorActive(),
    });
    this.#inputPane = new Pane({
      body: (width, height) => {
        this.#budgetHits = [];
        this.#budgetBarRow = -1;
        this.#todoPromptHintRects = [];
        if (this.#compactionRun() !== undefined) {
          this.#closeContextDetail(false);
          if (this.#newThread !== undefined) this.#closeNewThreadMenu();
        }
        const overlay = this.#renderCompactOverlay(width, height);
        if (overlay !== undefined) {
          this.#budgetEdit = undefined;
          return overlay;
        }
        if (this.#contextDetail !== undefined) {
          this.#budgetEdit = undefined;
          return this.#renderContextDetail(width, height);
        }
        if (this.#formVisible && this.#form) {
          this.#budgetEdit = undefined;
          return this.#form.render(width, height, this.#paint);
        }
        if (this.#todoEditorActive() && this.#todoEditor.activePrompt !== undefined) {
          return this.#renderTodoPrompt(width, height);
        }
        if (this.#budgetEdit !== undefined && this.#budgetEdit.threadId !== this.#selected) this.#blurBudget();
        const footer = this.#budgetFooter(width, height);
        const { contentHeight: composerHeight } = this.#paneFooterLayout(height, footer?.length ?? 0);
        const popup =
          this.focused && this.#focus === "input" && this.#newThread === undefined
            ? this.#editor.autocompleteView()
            : { items: [], selected: 0, offset: 0 };
        // The mention palette's scope strip takes one popup row of its own.
        const stripRows = popup.mention === undefined ? 0 : 1;
        const popupRows = Math.min(popup.items.length + stripRows, Math.max(0, composerHeight - 1));
        const editorRows = Math.max(1, composerHeight - popupRows);
        this.#editor.setMaxLines(editorRows);
        this.#editor.setPageRows(editorRows);
        // A large paste draws as one chip row (display only; the draft keeps the text) until an edit.
        const chip = popupRows === 0 ? this.#editor.chip() : undefined;
        let content: string[];
        if (chip !== undefined) {
          content = [truncateToWidth(this.#style("accent", chip), Math.max(1, width), Ellipsis.Omit)];
        } else {
          // Prompt pip from the theme's nav cursor symbol: ❯ unicode, nerd chevron, > ascii.
          const prefix = this.#style("accent", `${this.#deps.theme.symbols.symbol("nav.cursor")} `);
          const painted = this.#editor.paint(Math.max(1, width - visibleWidth(prefix)), this.#paint);
          const [first = "", ...rest] = this.#composerRows(painted.rows, painted.cursor);
          const composer = [`${prefix}${first}`, ...rest];
          content =
            popupRows === 0 ? composer : [...this.#renderSuggestions(popup, width, popupRows), ...composer];
        }
        return this.#fitPaneRows(content, height, footer);
      },
      fill: () =>
        this.#compactionCovering() ||
        this.#contextDetail !== undefined ||
        (this.#formVisible && this.#form !== undefined) ||
        this.#selectedBudget() !== undefined,
      onMouse: (event, line, col) => {
        if (this.#newThread !== undefined) return true;
        if (this.#compactionCovering()) return true;
        if (this.#contextDetail !== undefined) return this.#contextDetailMouse(event, line, col);
        if (event.wheel !== null && this.#formVisible && this.#form) {
          this.#form.wheel(event.wheel);
          this.#deps.host.requestRender();
          return true;
        }
        if (event.leftClick && line === this.#budgetBarRow && this.#budgetHits.length > 0) {
          const hit = this.#budgetHits.find(entry => col >= entry.start && col < entry.end);
          if (hit !== undefined) this.#budgetClick(hit.field);
          else if (this.#budgetEdit !== undefined) this.#blurBudget();
          this.#deps.host.requestRender();
          return true;
        }
        if (!event.leftClick) return false;
        const promptHit = hintAt(this.#todoPromptHintRects, line, col);
        if (promptHit !== undefined) {
          const key = this.#hintPress(this.#todoPromptHintSpecs(), promptHit);
          if (key !== undefined) {
            this.#handleKey(key.press);
            this.#deps.host.requestRender();
          }
          return true;
        }
        if (this.#formVisible && this.#form) {
          this.#focus = "form";
          const hit = this.#form.hitAt(line, col);
          if (hit) {
            if ("hint" in hit) {
              const spec = this.#form.hintSpecs().find(candidate => candidate.id === hit.hint.specId);
              const key = spec?.enabled === true ? spec.keys[hit.hint.keyIndex] : undefined;
              if (key !== undefined) this.#handleKey(key.press);
            } else {
              this.#form.handleMouse(hit);
            }
          }
          this.#deps.host.requestRender();
          return true;
        }
        if (!this.#thread()) return false;
        if (this.#readOnly()) {
          this.#focus = "conversation";
          this.#deps.host.requestRender();
          return true;
        }
        this.#focus = "input";
        // The popup's first row is body row 0, above the composer; it is only drawn while focused.
        if (this.focused && this.#newThread === undefined) {
          const popup = this.#editor.autocompleteView();
          const row = line - (popup.mention === undefined ? 0 : 1);
          if (row >= 0 && row < popup.items.length) this.#editor.autocompleteAccept(popup.offset + row);
        }
        this.#deps.host.requestRender();
        return true;
      },
      pad: 1,
    });

    this.#leftStrip = new StatusStrip(width => this.#streamStrip(width));
    this.#rightStrip = new StatusStrip(
      width => this.#inputStrip(width),
      (event, col) => this.#inputStripMouse(event, col),
    );
    this.#left = new RowStack();
    this.#right = new RowStack();
    this.#split = new ColumnSplit(this.#left, this.#right, () =>
      this.#style("borderMuted", this.#frameGlyphs().vertical),
    );
    this.#split.setLeftSize({ ratio: this.#leftRatio, min: 24 }, 24);
    this.#root = new BoardFrame(
      this.#split,
      width => this.#frameStatusLayout(width).text,
      width => this.#footerLayout(width).row,
      () => this.#frameGlyphs(),
      this.#style,
    );
    this.#applyLayout();
    this.#node = boardNode({
      paint: width => this.render(width),
      key: key => this.#handleKey(key),
      paste: paste => this.#handlePaste(paste),
      mouse: event => this.#mouse(event),
    });
  }

  /** The board's node: what the host mounts, paints and feeds. */
  get node(): UiNode {
    return this.#node;
  }

  /** Frame glyphs from the resolved theme, read per render so a symbol-preset swap repaints the border. */
  #frameGlyphs(): FrameGlyphs {
    const symbols = this.#deps.theme.symbols;
    return {
      topLeft: symbols.box.topLeft,
      topRight: symbols.box.topRight,
      bottomLeft: symbols.box.bottomLeft,
      bottomRight: symbols.box.bottomRight,
      horizontal: symbols.box.horizontal,
      vertical: symbols.box.vertical,
      teeDown: symbols.sharp.teeDown,
      teeUp: symbols.sharp.teeUp,
      teeLeft: symbols.sharp.teeLeft,
      teeRight: symbols.sharp.teeRight,
      cross: symbols.sharp.cross,
    };
  }

  /** This render's session accent stops; the theme, name and opened status settings stay live. */
  #accentStops(): SessionAccentStops | undefined {
    return sessionAccentStops(this.#deps.theme, this.#status().sessionName, this.#statusSettings.sessionAccent);
  }

  /** The ramp's eight banded SGR strings for this render; rebuilt only when the stops or mode change. */
  #bandTable: { key: string; ansi: (string | undefined)[] } = { key: "", ansi: [] };

  /** A band with no ANSI string means an unblendable color there: the cell keeps its own paint. */
  #bandAnsi(stops: SessionAccentStops, t: number): string | undefined {
    const band = Math.min(7, Math.floor(t * 8));
    const depth = this.#deps.theme.depth;
    const key = `${stops.accent}|${stops.quiet}|${depth}`;
    if (this.#bandTable.key !== key) {
      const ansi: (string | undefined)[] = [];
      for (let step = 0; step <= 7; step += 1) {
        const hex = blendHex(stops.accent, stops.quiet, step / 7);
        ansi.push(hex === undefined ? undefined : fgSgr(hex, depth));
      }
      this.#bandTable = { key, ansi };
    }
    return this.#bandTable.ansi[band];
  }

  /** Repaint the frame's own rule cells from the accent ramp; text and the gauge keep their tokens. */
  #paintFrame(
    lines: string[],
    width: number,
    stops: SessionAccentStops | undefined,
    mask: FrameMask | undefined,
  ): void {
    if (!stops) return;
    const theme = this.#deps.theme;
    let flat: string | undefined;
    try {
      flat = fgSgr(stops.accent, theme.depth);
    } catch {
      flat = undefined;
    }
    if (flat === undefined) return;
    const glyphs = this.#frameGlyphs();
    const rules: Readonly<Record<string, true>> = {
      [glyphs.horizontal]: true,
      [glyphs.vertical]: true,
      [glyphs.topLeft]: true,
      [glyphs.topRight]: true,
      [glyphs.bottomLeft]: true,
      [glyphs.bottomRight]: true,
      [glyphs.teeDown]: true,
      [glyphs.teeLeft]: true,
      [glyphs.teeRight]: true,
      [glyphs.cross]: true,
    };
    // Only borderMuted rule cells repaint: the gauge's used run and remainder carry their own paints.
    const sentinel = "\u0000";
    const styledMuted = this.#style("borderMuted", sentinel);
    const muted = styledMuted.slice(0, Math.max(0, styledMuted.indexOf(sentinel)));
    // Pane bodies (the form included) own their chrome: the frame pass never repaints inside them.
    const panes = [
      this.#paneRect(this.#left, 0, true, width),
      this.#paneRect(this.#left, 2, true, width),
      this.#paneRect(this.#right, 0, false, width),
      this.#paneRect(this.#right, 2, false, width),
    ].filter((rect): rect is PaneRect => rect !== undefined);
    const height = lines.length;
    // A masked frame paints its chrome only: the cells no pane owns, read once from the pane rects.
    // Every other cell is markup and is copied through as a run instead of being classified.
    const chrome = mask === undefined ? undefined : this.#frameChrome(panes, width, height);
    const inPane = (row: number, col: number): boolean => {
      for (const rect of panes) {
        if (row >= rect.top && row <= rect.bottom && col >= rect.left && col <= rect.right) return true;
      }
      return false;
    };
    for (let row = 0; row < height; row += 1) {
      const line = lines[row]!;
      const base = row * width;
      let out = "";
      /** String index of the verbatim run not yet copied to `out`. */
      let copied = 0;
      let sgr = "";
      let paint: string | undefined;
      let run = "";
      let cells = 0;
      const flush = (): void => {
        if (paint !== undefined) out += `${paint}${run.repeat(cells)}\x1b[39m`;
        paint = undefined;
        run = "";
        cells = 0;
      };
      const copy = (end: number): void => {
        if (end > copied) {
          out += line.slice(copied, end);
          copied = end;
        }
      };
      let at = 0;
      let col = 0;
      while (at < line.length) {
        const code = line.charCodeAt(at);
        // One SGR token skips straight to the next glyph: no token object per character.
        if (code === 0x1b && line.charCodeAt(at + 1) === 0x5b) {
          let end = at + 2;
          while (end < line.length && "0123456789;".includes(line[end]!)) end += 1;
          if (end < line.length && line[end] === "m") {
            const token = line.slice(at, end + 1);
            flush();
            copy(at);
            out += token;
            sgr = token;
            at = end + 1;
            copied = at;
            continue;
          }
        }
        const pair = code >= 0xd800 && code <= 0xdbff;
        const glyph = pair ? line.slice(at, at + 2) : line[at]!;
        const cellsWide = pair || code >= 0x80 ? visibleWidth(glyph) : 1;
        // Only a single-cell chrome glyph can repaint; the masked walk never looks inside a pane.
        if (cellsWide === 1 && (chrome === undefined ? !inPane(row, col) : col < width && chrome[base + col] === 1)) {
          // Corners sit after nested style resets, so they never carry the muted run's SGR.
          const corner =
            glyph === glyphs.topLeft ||
            glyph === glyphs.topRight ||
            glyph === glyphs.bottomLeft ||
            glyph === glyphs.bottomRight;
          if (rules[glyph] === true && (corner || sgr === muted)) {
            const index = base + col;
            // A masked, unlit cell restates the frame's own chrome, so a lit run's reset cannot
            // leak into it; a lit cell ramps inside its own run. Unmasked keeps the whole-frame ramp.
            const ansi =
              mask !== undefined && mask.lit[index] !== 1
                ? muted || undefined
                : this.#bandAnsi(
                    stops,
                    glyph === glyphs.vertical
                      ? (mask?.down[index] ?? row / Math.max(1, height - 1))
                      : (mask?.across[index] ?? col / Math.max(1, width - 1)),
                  );
            if (ansi !== undefined) {
              if (paint === ansi && run === glyph) cells += 1;
              else {
                flush();
                copy(at);
                paint = ansi;
                run = glyph;
                cells = 1;
              }
              col += 1;
              at += 1;
              copied = at;
              continue;
            }
          }
        }
        // A glyph the pass does not touch ends any pending run before it joins the copied text.
        if (paint !== undefined) {
          flush();
          copy(at);
        }
        at += pair ? 2 : 1;
        col += cellsWide;
      }
      flush();
      copy(line.length);
      lines[row] = out;
    }
  }

  /** The cells no pane owns — the frame chrome, and the only cells a masked paint pass may touch. */
  #frameChrome(panes: readonly PaneRect[], width: number, height: number): Uint8Array {
    const chrome = new Uint8Array(width * height);
    const columns = [...panes].sort((a, b) => a.left - b.left);
    for (let row = 0; row < height; row += 1) {
      const base = row * width;
      let cursor = 0;
      for (const rect of columns) {
        if (row < rect.top || row > rect.bottom) continue;
        const left = Math.max(0, rect.left);
        const right = Math.min(width - 1, rect.right);
        if (right < cursor) continue;
        if (left > cursor) chrome.fill(1, base + cursor, base + left);
        cursor = Math.max(cursor, right + 1);
      }
      if (cursor < width) chrome.fill(1, base + cursor, base + width);
    }
    return chrome;
  }

  /** One pane's cells in board coordinates: its stack rows inside the border, its column's cells. */
  #paneRect(stack: RowStack, index: number, left: boolean, width: number): PaneRect | undefined {
    const rect = stack.childRect(index);
    if (rect === undefined || rect.height <= 0) return undefined;
    const { leftWidth } = this.#split.measure(Math.max(1, width - 2));
    return {
      top: rect.row + 1,
      bottom: rect.row + rect.height,
      left: left ? 1 : leftWidth + 2,
      right: left ? leftWidth : width - 2,
    };
  }

  /**
   * The accent mask for this render. A pane's boundary is the one-cell ring around its rect: the
   * outer border over its column, the divider column beside it, the strip row toward its neighbour.
   * The divider column is shared by both columns and a strip row lights when either neighbour is
   * lit. `undefined` keeps the whole-frame paint (off, or no session accent).
   *
   * The geometry is all the mask reads, so it survives across frames: every input that can move a
   * pane — both sizes, the focus, the focus setting, whether an accent exists, the live feed, and
   * the three split ratios a divider or strip drag rewrites — is in the key.
   */
  #frameMask(width: number, height: number): FrameMask | undefined {
    const focus = this.#deps.style?.frame?.focus ?? DEFAULT_FRAME_FOCUS;
    const key = `${width}x${height}|${this.#focus}|${focus}|${this.#accent === undefined ? 0 : 1}|${
      this.#streamSnapshot().active ? 1 : 0
    }|${this.#leftRatio}|${this.#threadsRatio}|${this.#conversationRatio}`;
    if (this.#maskCache?.key === key) return this.#maskCache.mask;
    if (focus === "off" || this.#accent === undefined) {
      this.#maskCache = { key, mask: undefined };
      return undefined;
    }
    const lit = new Uint8Array(width * height);
    const light = (rect: PaneRect | undefined): void => {
      if (rect === undefined) return;
      for (let row = Math.max(0, rect.top - 1); row <= Math.min(height - 1, rect.bottom + 1); row += 1) {
        for (let col = Math.max(0, rect.left - 1); col <= Math.min(width - 1, rect.right + 1); col += 1) {
          if (row >= rect.top && row <= rect.bottom && col >= rect.left && col <= rect.right) continue;
          lit[row * width + col] = 1;
        }
      }
    };
    light(
      this.#focus === "threads"
        ? this.#paneRect(this.#left, 0, true, width)
        : this.#focus === "stream"
          ? this.#paneRect(this.#left, 2, true, width)
          : this.#focus === "conversation"
            ? this.#paneRect(this.#right, 0, false, width)
            : this.#paneRect(this.#right, 2, false, width), // input, and the form drawn in it
    );
    // Stream is the left column's lower pane; `live` lights it only while its feed is producing.
    if (focus === "always" || this.#streamSnapshot().active) {
      light(this.#paneRect(this.#left, 2, true, width));
    }
    const across = new Float32Array(width * height);
    const down = new Float32Array(width * height);
    // Every lit run ramps on its own: bright at its start, quiet at its end.
    const ramp = (cells: Float32Array, from: number, step: number, count: number, span: number): void => {
      for (let index = 0; index < count; index += 1) cells[from + step * index] = index / span;
    };
    for (let row = 0; row < height; row += 1) {
      for (let col = 0; col < width; col += 1) {
        if (lit[row * width + col] === 0) continue;
        let end = col;
        while (end + 1 < width && lit[row * width + end + 1] === 1) end += 1;
        ramp(across, row * width + col, 1, end - col + 1, Math.max(1, end - col));
        col = end;
      }
    }
    for (let col = 0; col < width; col += 1) {
      for (let row = 0; row < height; row += 1) {
        if (lit[row * width + col] === 0) continue;
        let end = row;
        while (end + 1 < height && lit[(end + 1) * width + col] === 1) end += 1;
        ramp(down, row * width + col, width, end - row + 1, Math.max(1, end - row));
        row = end;
      }
    }
    const mask = { lit, across, down };
    // The bottom border is chrome end to end: the footer row keeps the pane ring off it, so light
    // the whole run and ramp it left to right like the top border.
    const bottom = (height - 1) * width;
    for (let col = 0; col < width; col += 1) lit[bottom + col] = 1;
    ramp(across, bottom, 1, width, Math.max(1, width - 1));
    this.#maskCache = { key, mask };
    return mask;
  }

  #applyLayout(): void {
    this.#split.setLeftSize({ ratio: this.#leftRatio, min: 24 }, 24);
    this.#left.setChildren([
      { content: this.#threadsPane, grow: this.#threadsRatio * 100 },
      { content: this.#leftStrip, height: 1 },
      { content: this.#streamPane, grow: (1 - this.#threadsRatio) * 100, minHeight: 1 },
    ]);
    const conversation = this.#conversationRatio;
    this.#right.setChildren([
      { content: this.#conversationPane, grow: conversation * 100 },
      { content: this.#rightStrip, height: 1 },
      { content: this.#inputPane, grow: (1 - conversation) * 100, minHeight: 1 },
    ]);
  }

  /** Ratios for a saved shape, or the board-open baseline when the thread has none. */
  #ratiosFor(shape: PaneShape | undefined): { left: number; threads: number; conversation: number } {
    const source = shape ?? this.#baselineShape;
    const ratio = (percent: number): number =>
      Math.max(PANE_PERCENT_MIN / 100, Math.min(PANE_PERCENT_MAX / 100, percent / 100));
    return {
      left: ratio(source.leftColumnPercent),
      threads: ratio(source.threadsPercent),
      conversation: ratio(source.conversationPercent),
    };
  }

  /** The live ratios as the two-decimal percentages a shape entry stores. */
  #currentShape(): PaneShape {
    return {
      leftColumnPercent: panePercent(this.#leftRatio * 100),
      threadsPercent: panePercent(this.#threadsRatio * 100),
      conversationPercent: panePercent(this.#conversationRatio * 100),
    };
  }

  #applyShape(shape: PaneShape | undefined): void {
    const ratios = this.#ratiosFor(shape);
    this.#leftRatio = ratios.left;
    this.#threadsRatio = ratios.threads;
    this.#conversationRatio = ratios.conversation;
    this.#applyLayout();
  }

  /** The durable shape key for a thread: its own id, the shared mirror sentinel, or undefined. */
  #paneShapeKey(id: string | undefined): string | undefined {
    if (id === undefined) return undefined;
    if (this.#deps.ircThreads?.().some(thread => thread.id === id && thread.kind === "irc")) {
      return PANE_SHAPE_MIRROR_KEY;
    }
    const thread = this.#threads().find(entry => entry.id === id);
    if (thread?.kind === "irc") return PANE_SHAPE_MIRROR_KEY;
    if (thread !== undefined) return id;
    return this.#boardFrame().threads.has(id) ? id : undefined;
  }

  #loadThreadShape(id: string | undefined): void {
    const key = this.#paneShapeKey(id);
    this.#applyShape(key === undefined ? undefined : this.#deps.paneShapes().get(key));
    this.#shapeDirty = false;
  }

  /** Save the selected thread's (or mirror's) live shape; equal-to-baseline clears the override. */
  #persistShape(clear: boolean): void {
    const key = this.#paneShapeKey(this.#selected);
    if (key === undefined) return;
    if (clear) {
      this.#deps.savePaneShape(key, undefined);
      this.#shapeDirty = false;
      return;
    }
    if (!this.#shapeDirty) return;
    const current = this.#currentShape();
    const baseline = this.#baselineShape;
    const atBaseline =
      current.leftColumnPercent === baseline.leftColumnPercent &&
      current.threadsPercent === baseline.threadsPercent &&
      current.conversationPercent === baseline.conversationPercent;
    this.#deps.savePaneShape(key, atBaseline ? undefined : current);
    this.#shapeDirty = false;
  }

  /** Flush any unsaved pane shape under the current map before the extension replaces it on reload. */
  flushPaneShape(): void {
    this.#persistShape(false);
  }

  /**
   * Re-read the selected thread's (or shared mirror's) shape after the extension rebuilt its map on
   * reload or a branch switch, returning to the baseline when the key has none.
   */
  reloadPaneShapes(): void {
    this.#frameBoardState = undefined;
    this.#threadsCache = undefined;
    this.#loadThreadShape(this.#selected);
    this.#shapeDirty = false;
    this.#framePress = undefined;
    this.#lastFrameClick = undefined;
    this.#swallowRelease = false;
    this.#dragMoved = false;
    this.#drag = undefined;
    this.#deps.host.requestRender();
  }

  get selectedThreadId(): string | undefined {
    return this.#selected;
  }

  get focus(): PaneFocus {
    return this.#focus;
  }

  /** Markdown body width and visible row count of the last conversation render. */
  get conversationSize(): ConversationSize | undefined {
    return this.#conversationSize;
  }

  /**
   * Select a thread and put the caret in `focus`, for a command that acts on the board itself
   * (`/plan` selects its new thread, `/plan-review` the review form). Safe outside a render:
   * `#select` stashes the outgoing form's answers and loads the incoming draft.
   */
  reveal(id: string, focus: PaneFocus): void {
    this.#threadsCache = undefined;
    this.#select(id);
    this.#focus = focus;
    this.#deps.host.requestRender();
  }

  invalidate(): void {
    this.#deps.host.requestRender();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#persistShape(false);
    this.#flushDraft();
    this.#releaseForm();
    this.#contextDetail = undefined;
    this.#contextDetailHits = [];
    this.#newThread = undefined;
    this.#newThreadHits = [];
    this.#titleError = undefined;
    this.#titleFocus = undefined;
    this.#editor.dispose();
    this.#titleEditor.dispose();
    this.#drag = undefined;
    this.#scrollDrag = undefined;
    this.#node.dispose();
  }

  /** Whether a displayed plan card is still drafting: its `drafting plan` row needs the shimmer clock. */
  draftingPlanVisible(): boolean {
    return this.#threads().some(thread => thread.kind === "plan" && (thread.planStage ?? "drafting") === "drafting");
  }

  /** Whether a deferred prompt in the composer needs the shimmer clock: mode defined and a `->` line. */
  composerShimmer(): boolean {
    if (this.#deps.shimmer?.() === undefined) return false;
    return this.#editor.text().split("\n").some(line => hasQueueMarker(line));
  }

  /** Shimmer each deferred prompt's two marker cells; the caret's own marker cells stay the painter's. */
  #composerRows(
    rows: readonly string[],
    cursor: { readonly row: number; readonly col: number } | undefined,
  ): readonly string[] {
    if (this.#deps.shimmer?.() === undefined) return rows;
    const marker = this.#workingText(QUEUE_MARKER, QUEUE_MARKER);
    return rows.map((row, index) => {
      if (!plainText(row).startsWith(QUEUE_MARKER)) return row;
      if (cursor !== undefined && cursor.row === index && cursor.col < QUEUE_MARKER.length) return row;
      return replaceSpan(row, 0, QUEUE_MARKER.length, marker);
    });
  }

  /** The composer's placeholder: what the thread's queue offers, a steer hint on a mirror, else the reply prompt. */
  #placeholder(): string {
    if (this.#editor.text() === "") {
      const hint = this.#selected === undefined ? undefined : this.#deps.queueHint?.(this.#selected);
      if (hint === "ship") return "enter sends the next queued prompt";
      if (hint === "recall") return "C+up recalls the next queued prompt";
    }
    return this.#readOnly() ? "Steer this worker (via the director)" : "Reply to this thread";
  }

  /** The composer popup: the mention scope strip, then icon, label and dim detail. */
  #renderSuggestions(view: AutocompleteView, width: number, rows: number): string[] {
    const lines: string[] = [];
    let start = 0;
    if (view.mention !== undefined && rows > 0) {
      lines.push(truncateToWidth(` ${this.#renderScopes(view.mention)}`, Math.max(1, width), Ellipsis.Omit));
      start = 1;
    }
    for (let index = start; index < rows; index += 1) {
      const item = view.items[index - start];
      if (!item) break;
      const text = item.icon === undefined ? item.label : `${item.icon} ${item.label}`;
      const label = view.offset + index - start === view.selected ? this.#style("accent", text) : text;
      const detail = item.description ?? item.nativeDetail;
      const row = detail === undefined ? label : `${label} ${this.#style("dim", detail)}`;
      lines.push(truncateToWidth(` ${row}`, Math.max(1, width), Ellipsis.Omit));
    }
    return lines;
  }

  /** Every mention scope, the active one in the accent token. */
  #renderScopes(mention: MentionPaletteView): string {
    return mention.scopes
      .map(scope =>
        scope.id === mention.scope ? this.#style("accent", scope.label) : this.#style("dim", scope.label),
      )
      .join("  ");
  }

  render(width: number): readonly string[] {
    // A host repaint request is a reactive read: the mounted node repaints when it changes.
    this.#deps.revision?.();
    // Every per-frame read belongs to one render: a selection or board change refills them.
    this.#threadsCache = undefined;
    this.#statusCache = undefined;
    this.#streamCache = undefined;
    this.#frameBoardState = undefined;
    this.#countdownsFrame = undefined;
    this.#queuedCountsFrame = undefined;
    this.#activityFrame.clear();
    this.#factsFrame.clear();
    this.#seenFrame = undefined;
    this.#todoPhasesFrame = undefined;
    this.#todoPhasesFingerprintFrame = undefined;
    this.#budgetViewFrame.clear();
    this.#pendingRepliesFrame = undefined;
    this.#pendingByThreadFrame.clear();
    this.#resolveSelection();
    this.#syncTodoEditor();
    this.#syncRead(this.#threads());
    this.#syncForm();
    this.#applyLayout();
    this.#paint.setTheme(this.#deps.theme);
    this.#editor.setPlaceholder(this.#placeholder());
    // The Input pane draws the form while one is visible: its editor, not the hidden composer, holds the caret.
    const contextDetailOpen = this.#contextDetail !== undefined;
    const formVisible = !contextDetailOpen && this.#formVisible && this.#form !== undefined;
    const formFocused =
      !contextDetailOpen &&
      this.focused &&
      this.#newThread === undefined &&
      (this.#focus === "form" || (formVisible && this.#focus === "input"));
    this.#form?.setCaret(formFocused);
    const todoEditorActive = !contextDetailOpen && this.#todoEditorActive();
    const todoPromptActive = todoEditorActive && this.#todoEditor.activePrompt !== undefined;
    const todoPrompt = todoPromptActive ? this.#todoEditor.prompt : undefined;
    const todoBudgetPrompt = todoPromptActive ? this.#todoEditor.budgetPrompt : undefined;
    const todoPromptFocused =
      this.focused && this.#focus === "input" && !formVisible && !contextDetailOpen && this.#newThread === undefined;
    this.#todoPromptEditor.setCaret(todoPromptFocused && todoPrompt !== undefined && todoPrompt.kind !== "confirm-delete");
    this.#todoBudgetEditor.setCaret(todoPromptFocused && todoBudgetPrompt !== undefined);
    this.#editor.setCaret(
      this.focused &&
        this.#focus === "input" &&
        !formVisible &&
        this.#newThread === undefined &&
        !todoPromptActive &&
        !contextDetailOpen,
    );
    this.#titleEditor.setCaret(this.focused && this.#newThread?.step === "title");
    const formEditor = formFocused ? this.#form?.activeEditor() : undefined;
    const todoInputEditor =
      todoPromptFocused && todoPrompt !== undefined && todoPrompt.kind !== "confirm-delete"
        ? this.#todoPromptEditor.node
        : todoPromptFocused && todoBudgetPrompt !== undefined
          ? this.#todoBudgetEditor.node
          : undefined;
    const inputEditor =
      this.#newThread !== undefined
        ? this.#newThread.step === "title"
          ? this.#titleEditor.node
          : undefined
        : contextDetailOpen
          ? undefined
          : todoInputEditor !== undefined
            ? todoInputEditor
            : this.#focus === "input" && !formVisible && !todoPromptActive
              ? this.#editor.node
              : undefined;
    this.#paint.setFocus(this.focused ? (formEditor ?? inputEditor ?? null) : null);
    this.#root.setHeight(Math.max(2, Math.floor(this.#deps.host.terminal.rows)));
    const safeWidth = Math.max(1, width);
    this.#lastWidth = safeWidth;
    this.#lastHeight = Math.max(2, Math.floor(this.#deps.host.terminal.rows));
    this.#accent = this.#accentStops();
    const lines = [...this.#root.render(safeWidth)];
    this.#captureSelectionFrames(safeWidth);
    const mask = this.#frameMask(safeWidth, lines.length);
    this.#paintFrame(lines, safeWidth, this.#accent, mask);
    const painted = this.#patchJunctions(lines, safeWidth, mask);
    return this.#paintSelection(painted);
  }

  #captureSelectionFrames(width: number): void {
    const frame = (pane: SelectionPane, stack: RowStack, index: number, left: boolean, paneView: Pane, viewport: Viewport): void => {
      const rect = this.#paneRect(stack, index, left, width);
      if (rect === undefined) return;
      const box = paneView.bodyBox();
      this.#paneFrames[pane] = {
        rect: { top: rect.top, left: rect.left, width: rect.right - rect.left + 1, height: rect.bottom - rect.top + 1 },
        ...box,
        selectableHeight:
          pane === "conversation" && this.#todoEditorActive() ? Math.max(1, this.#todoPaneHeight) : box.bodyHeight,
        viewport,
      };
    };
    this.#paneFrames = {};
    frame("threads", this.#left, 0, true, this.#threadsPane, this.#threadsView);
    frame("stream", this.#left, 2, true, this.#streamPane, this.#streamView);
    frame("conversation", this.#right, 0, false, this.#conversationPane, this.#conversationView);
  }

  /** The selectable pane whose body content cell holds a board position, with its content coordinates. */
  #selectionCellAt(col: number, row: number): { pane: SelectionPane; line: number; col: number } | undefined {
    for (const pane of ["threads", "stream", "conversation"] as const) {
      const frame = this.#paneFrames[pane];
      const source = this.#selectionSource(pane);
      if (frame === undefined || source === undefined || source.height <= 0) continue;
      const top = frame.rect.top + frame.bodyTop;
      const left = frame.rect.left + frame.inset;
      if (row < top || row >= top + source.height) continue;
      if (col < left || col >= left + source.width) continue;
      return { pane, line: source.offset + row - top, col: col - left };
    }
    return undefined;
  }

  /** Clamp a board position into a pane's visible body cells (drag past an edge). */
  #selectionPoint(pane: SelectionPane, col: number, row: number): { line: number; col: number } | undefined {
    const frame = this.#paneFrames[pane];
    const source = this.#selectionSource(pane);
    if (frame === undefined || source === undefined || source.height <= 0) return undefined;
    const top = frame.rect.top + frame.bodyTop;
    const left = frame.rect.left + frame.inset;
    const width = frame.viewport.contentWidth(frame.bodyWidth);
    const localRow = Math.max(0, Math.min(source.height - 1, row - top));
    const cellCol = Math.max(0, Math.min(width, col - left));
    return { line: source.offset + localRow, col: cellCol };
  }

  /** Copy the active selection, else the focused text pane's visible rows, through the copyText seam. */
  #copyPaneText(): void {
    let text = "";
    const selection = this.#selection;
    if (selection !== undefined) {
      const source = this.#selectionSource(selection.pane);
      if (source !== undefined) text = selectionText(selection, source);
    } else if (this.#focus === "threads" || this.#focus === "stream" || this.#focus === "conversation") {
      const source = this.#selectionSource(this.#focus);
      if (source !== undefined) text = visibleText(source);
    }
    const notice = (message: string): void => {
      this.#showNotice(message, this.#selected);
      this.#deps.host.requestRender();
    };
    if (text === "") {
      notice("ViBoard: nothing to copy.");
      return;
    }
    const copy = this.#deps.copyText;
    if (copy === undefined) {
      notice("ViBoard: copy failed: clipboard unavailable.");
      return;
    }
    const count = text.split("\n").length;
    void copy(text)
      .then(result => {
        if (this.#disposed) return;
        if (result.ok) {
          notice(`ViBoard: copied ${count} line${count === 1 ? "" : "s"}.`);
          return;
        }
        if (result.partial) {
          const text = result.error.startsWith("ViBoard:") ? result.error : `ViBoard: ${result.error}`;
          notice(text);
          return;
        }
        notice(`ViBoard: copy failed: ${result.error}`);
      })
      .catch((error: unknown) => {
        if (this.#disposed) return;
        notice(`ViBoard: copy failed: ${error instanceof Error ? error.message : String(error)}`);
      });
  }
  #selectionSource(pane: SelectionPane): SelectionSource | undefined {
    const frame = this.#paneFrames[pane];
    if (frame === undefined) return undefined;
    const width = frame.viewport.contentWidth(frame.bodyWidth);
    return {
      lines: frame.viewport.getLines().map(line => truncateToWidth(replaceTabs(line), width, Ellipsis.Omit)),
      offset: frame.viewport.getScrollOffset(),
      height: frame.selectableHeight,
      width,
    };
  }

  /** Invert the selected cells on the freshly painted rows; nothing outside the selected pane changes. */
  #paintSelection(rows: readonly string[]): readonly string[] {
    const selection = this.#selection;
    if (selection === undefined) return rows;
    const frame = this.#paneFrames[selection.pane];
    const source = this.#selectionSource(selection.pane);
    if (frame === undefined || source === undefined) return rows;
    const found = ranges(selection, source);
    if (found.length === 0) return rows;
    const out = [...rows];
    for (const range of found) {
      const row = frame.rect.top + frame.bodyTop + range.row;
      const line = out[row];
      if (line === undefined) continue;
      const start = frame.rect.left + frame.inset + range.start;
      const end = frame.rect.left + frame.inset + range.end;
      out[row] = inverseRow(line, start, end);
    }
    return out;
  }
  /** Raw terminal input, as the rows contract and the tests feed it: every event decoded and dispatched. */
  handleInput(data: string): void {
    this.#deps.onActivity?.();
    for (const event of decodeInput(data, { kitty: true })) {
      if (event.type === "key") this.#handleKey(event.key);
      else if (event.type === "paste") this.#handlePaste(event.paste);
      else if (event.type === "mouse") this.#mouse(event.mouse);
    }
  }

  /** One key; true keeps it from the host (the board is a fullscreen modal). */
  #handleKey(key: KeyEvent): boolean {
    // The overlay covers the composer: typing waits for it; escape keeps its normal meaning.
    if (this.#compactionCovering()) {
      if (this.#newThread !== undefined) this.#closeNewThreadMenu();
      if (key.id !== "escape") return true;
    } else if (this.#newThread !== undefined) {
      this.#newThreadKey(key);
      this.#deps.host.requestRender();
      return true;
    }
    if (this.#contextDetail !== undefined && !this.#compactionCovering()) {
      const passThrough = key.id === "tab" || key.id === "shift+tab" || key.id.startsWith("ctrl+");
      if (!passThrough) {
        this.#contextDetailKey(key);
        this.#deps.host.requestRender();
        return true;
      }
    }
    if (this.#budgetEdit !== undefined && this.#budgetKey(key)) return true;
    // The open composer popup owns up/down/tab/enter/escape; every other key flows as today.
    if (this.#focus === "input" && !(this.#formVisible && this.#form) && this.#editor.autocompleteKey(key)) {
      this.#deps.host.requestRender();
      return true;
    }
    if (this.#todoKeyScope() && this.#todoKey(key)) return true;
    if (key.id === "ctrl+n") {
      this.#openNewThreadMenu();
      return true;
    }
    if (
      (key.id === "alt+c" || key.id === "super+c" || key.id === "ctrl+shift+c") &&
      (this.#focus === "threads" || this.#focus === "stream" || this.#focus === "conversation")
    ) {
      this.#copyPaneText();
      return true;
    }
    if (key.id === "ctrl+s" && this.#focus === "threads") {
      this.#toggleSort();
      return true;
    }
    if (
      key.id === "escape" &&
      (this.#selection !== undefined || this.#selectionCandidate !== undefined)
    ) {
      this.#selection = undefined;
      this.#selectionCandidate = undefined;
      this.#deps.host.requestRender();
      return true;
    }
    if (key.id === "escape") {
      const form = this.#formVisible ? this.#form : undefined;
      // The overlay covers Input: escape must not reach the hidden form (it would cancel the
      // operator's answers) and must not close the board; it only leaves focus until the run clears.
      if (this.#compactionCovering()) {
        this.#focus = "threads";
        this.#deps.host.requestRender();
        return true;
      }
      if (form && (this.#focus === "form" || this.#focus === "input")) {
        form.handleKey(key);
        this.#deps.host.requestRender();
        return true;
      }
      if (this.#focus === "input") {
        this.#focus = "threads";
        this.#deps.host.requestRender();
        return true;
      }
      this.dispose();
      this.#deps.done({ kind: "close" });
      return true;
    }
    if (key.id === "ctrl+f") {
      this.#cueForm();
      return true;
    }
    if (key.id === "ctrl+r") {
      this.#requestReview();
      return true;
    }
    if (
      key.id === "ctrl+k" &&
      this.#deps.compact !== undefined &&
      !this.#busy &&
      this.#deps.compactRun?.() === undefined
    ) {
      this.#closeContextDetail(false);
      void this.#deps.compact();
      return true;
    }
    if (key.id === "ctrl+u") {
      const thread = this.#thread();
      if (thread && thread.kind !== "irc" && this.#deps.requestUpdate !== undefined) {
        this.#deps.requestUpdate(thread.id);
        return true;
      }
    }
    if (key.id === "ctrl+t") {
      const thread = this.#thread();
      if (thread && thread.kind !== "irc" && this.#deps.toggleDeadlines !== undefined) {
        const muted = this.#deps.toggleDeadlines(thread.id);
        if (muted !== undefined) {
          const noCountdown =
            !muted && this.#deps.updateCountdown !== undefined && this.#deps.updateCountdown(thread.id) === undefined;
          this.#showNotice(
            noCountdown
              ? `ViBoard: update countdown on for ${thread.id}; no countdown is due.`
              : `ViBoard: update countdown ${muted ? "off" : "on"} for ${thread.id}.`,
            thread.id,
          );
        }
        this.#deps.host.requestRender();
      }
      return true;
    }
    const visibleForm = this.#formVisible ? this.#form : undefined;
    const formFocused = visibleForm !== undefined && (this.#focus === "form" || this.#focus === "input");
    if (key.id === "ctrl+d") {
      if (
        formFocused &&
        !this.#compactionCovering() &&
        this.#newThread === undefined &&
        this.#contextDetail === undefined &&
        this.#budgetEdit === undefined &&
        !(this.#todoEditorActive() && this.#todoEditor.activePrompt !== undefined)
      ) {
        const info = visibleForm.askInfo();
        if (info !== undefined) {
          this.#askField(info);
          this.#deps.host.requestRender();
          return true;
        }
      }
    }
    if (key.id === "tab" || key.id === "shift+tab") {
      if (this.#focus === "form") {
        this.#form?.handleKey(key);
        this.#deps.host.requestRender();
        return true;
      }
      if (this.#focus === "input" && key.id === "tab" && this.#editor.text().trim().length > 0) {
        this.#editor.handleKey(key);
        return true;
      }
      const order = this.#focusOrder();
      const step = key.id === "shift+tab" ? -1 : 1;
      const at = order.indexOf(this.#focus);
      const next = order[(at + step + order.length) % order.length]!;
      this.#focus = next;
      if (next === "form") this.#formVisible = true;
      this.#deps.host.requestRender();
      return true;
    }
    if (formFocused) {
      visibleForm.handleKey(key);
      this.#deps.host.requestRender();
      return true;
    }
    if (this.#focus === "input") {
      // Ctrl+Up over an empty composer recalls the newest queued prompt; otherwise it is the editor's.
      if (key.id === "ctrl+up" && this.#editor.text() === "") {
        const recalled = this.#selected === undefined ? undefined : this.#deps.recallQueued?.(this.#selected);
        if (recalled !== undefined) {
          this.#editor.replaceDraft(recalled);
          this.#deps.host.requestRender();
          return true;
        }
      }
      this.#editor.handleKey(key);
      this.#deps.host.requestRender();
      return true;
    }
    if (key.id === "up" || key.id === "k") {
      this.#move(-1);
      return true;
    }
    if (key.id === "down" || key.id === "j") {
      this.#move(1);
      return true;
    }
    if (key.id === "pageUp") {
      if (this.#focus === "threads") this.#threadsView.page(-1);
      else if (this.#focus === "stream") this.#streamView.page(-1);
      else this.#conversationView.scroll(-this.#conversationHeight);
      this.#deps.host.requestRender();
      return true;
    }
    if (key.id === "pageDown") {
      if (this.#focus === "threads") this.#threadsView.page(1);
      else if (this.#focus === "stream") this.#streamView.page(1);
      else this.#conversationView.scroll(this.#conversationHeight);
      this.#deps.host.requestRender();
      return true;
    }
    if (this.#focus === "threads" || this.#focus === "conversation" || this.#focus === "stream") {
      const view =
        this.#focus === "threads"
          ? this.#threadsView
          : this.#focus === "stream"
            ? this.#streamView
            : this.#conversationView;
      if (key.id === "home") {
        view.scrollToTop();
        this.#deps.host.requestRender();
        return true;
      }
      if (key.id === "end") {
        view.scrollToBottom();
        this.#deps.host.requestRender();
        return true;
      }
    }
    if (key.id === "enter") {
      if (this.#selected) {
        this.#focus = this.#formVisible && this.#form ? "form" : "input";
        this.#deps.host.requestRender();
      }
      return true;
    }
    if (this.#selected && key.text !== undefined && key.text !== "") {
      const form = this.#formVisible ? this.#form : undefined;
      this.#focus = form ? "form" : "input";
      if (form) form.handleKey(key);
      else this.#editor.handleKey(key);
      this.#deps.host.requestRender();
      return true;
    }
    return true;
  }

  /** Keys for the selected TODO thread: checklist navigation, prompts, reorder, conversation toggle. */
  #todoKey(key: KeyEvent): boolean {
    const rendered = (): true => {
      this.#deps.host.requestRender();
      return true;
    };
    if (this.#todoDrag !== undefined) {
      if (key.id === "escape") {
        this.#todoEditor.dragCancel();
        this.#todoDrag = undefined;
        return rendered();
      }
      return true;
    }
    const prompt = this.#todoEditor.prompt;
    if (prompt !== undefined) {
      if (prompt.kind === "confirm-delete") {
        if (key.id === "escape") {
          this.#todoEditor.cancelPrompt();
          this.#todoPromptKey = undefined;
          this.#focus = "conversation";
          return rendered();
        }
        if (key.id === "enter") {
          this.#todoEditor.confirmDelete();
          if (this.#todoEditor.prompt === undefined) {
            this.#todoPromptKey = undefined;
            this.#focus = "conversation";
          }
          return rendered();
        }
        return true;
      }
      if (key.id === "escape") {
        this.#todoEditor.cancelPrompt();
        this.#todoPromptKey = undefined;
        this.#focus = "conversation";
        return rendered();
      }
      if (key.id === "enter") {
        this.#todoEditor.setPromptText(this.#todoPromptEditor.text());
        this.#todoEditor.submitPrompt();
        if (this.#todoEditor.prompt === undefined) {
          this.#todoPromptKey = undefined;
          this.#focus = "conversation";
        }
        return rendered();
      }
      this.#todoPromptEditor.handleKey(key);
      this.#todoEditor.setPromptText(this.#todoPromptEditor.text());
      return rendered();
    }
    const budget = this.#todoEditor.budgetPrompt;
    if (budget !== undefined) {
      const resyncBudget = (): void => {
        const next = this.#todoEditor.budgetPrompt;
        if (next === undefined) {
          this.#todoBudgetKey = undefined;
          this.#focus = "conversation";
          return;
        }
        this.#todoBudgetKey = `${next.tag}|${next.field}|${next.baseFingerprint}`;
        this.#todoBudgetEditor.setText(next.values[next.field]);
      };
      if (key.id === "escape") {
        this.#todoEditor.cancelPrompt();
        this.#todoBudgetKey = undefined;
        this.#focus = "conversation";
        return rendered();
      }
      if (key.id === "tab" || key.id === "shift+tab" || key.id === "up" || key.id === "down") {
        this.#todoEditor.setBudgetDraft(budget.field, this.#todoBudgetEditor.text());
        this.#todoEditor.moveBudgetField(key.id === "shift+tab" || key.id === "up" ? -1 : 1);
        resyncBudget();
        return rendered();
      }
      if (key.id === "enter") {
        this.#todoEditor.setBudgetDraft(budget.field, this.#todoBudgetEditor.text());
        this.#todoEditor.submitBudgetField();
        resyncBudget();
        return rendered();
      }
      this.#todoBudgetEditor.handleKey(key);
      this.#todoEditor.setBudgetDraft(budget.field, this.#todoBudgetEditor.text());
      return rendered();
    }
    if (this.#todoEditor.mode === "conversation") {
      if (key.id === "c") {
        if (this.#focus === "conversation" || this.#editor.text() === "") {
          this.#selection = undefined;
          this.#selectionCandidate = undefined;
          this.#todoEditor.setMode("editor");
          this.#focus = "conversation";
          return rendered();
        }
        return false;
      }
      if (key.id === "escape") {
        if (this.#editor.text() === "" || this.#focus === "conversation") {
          this.#selection = undefined;
          this.#selectionCandidate = undefined;
          this.#todoEditor.setMode("editor");
          this.#focus = "conversation";
          return rendered();
        }
        return false;
      }
      return false;
    }
    if (key.id === "tab" || key.id === "shift+tab" || key.id === "escape" || key.id === "enter") return false;
    if (key.id.startsWith("ctrl+") || key.id.startsWith("meta+") || key.id.startsWith("alt+")) {
      if (key.id === "ctrl+up" || key.id === "ctrl+shift+up") {
        this.#todoEditor.reorder(-1);
        return rendered();
      }
      if (key.id === "ctrl+down" || key.id === "ctrl+shift+down") {
        this.#todoEditor.reorder(1);
        return rendered();
      }
      return false;
    }
    if (key.id === "l") {
      this.#todoEditor.toggleLedger();
      return rendered();
    }
    if (key.id === "c") {
      this.#selection = undefined;
      this.#selectionCandidate = undefined;
      this.#todoEditor.setMode("conversation");
      this.#focus = "conversation";
      return rendered();
    }
    const view = this.#todoEditor.view;
    if (view === "ledger") {
      if (key.id === "up" || key.id === "k") {
        this.#conversationView.scroll(-1);
        return rendered();
      }
      if (key.id === "down" || key.id === "j") {
        this.#conversationView.scroll(1);
        return rendered();
      }
      if (key.id === "pageUp") {
        this.#conversationView.page(-1);
        return rendered();
      }
      if (key.id === "pageDown") {
        this.#conversationView.page(1);
        return rendered();
      }
      if (key.id === "home") {
        this.#conversationView.scrollToTop();
        return rendered();
      }
      if (key.id === "end") {
        this.#conversationView.scrollToBottom();
        return rendered();
      }
      return true;
    }
    if (key.id === "up" || key.id === "k") {
      this.#todoEditor.moveSelection(-1);
      return rendered();
    }
    if (key.id === "down" || key.id === "j") {
      this.#todoEditor.moveSelection(1);
      return rendered();
    }
    if (key.id === "pageUp") {
      this.#todoEditor.pageSelection(-1, Math.max(1, this.#todoPaneHeight - 1));
      return rendered();
    }
    if (key.id === "pageDown") {
      this.#todoEditor.pageSelection(1, Math.max(1, this.#todoPaneHeight - 1));
      return rendered();
    }
    if (key.id === "home") {
      this.#todoEditor.selectFirst();
      return rendered();
    }
    if (key.id === "end") {
      this.#todoEditor.selectLast();
      return rendered();
    }
    if (key.id === "space" || key.id === "d") {
      this.#todoEditor.toggleCompleted();
      return rendered();
    }
    if (key.id === "s") {
      this.#todoEditor.startSelected();
      return rendered();
    }
    if (key.id === "x") {
      this.#todoEditor.toggleAbandoned();
      return rendered();
    }
    if (key.id === "a") {
      this.#todoEditor.beginAdd();
      this.#todoPromptKey = undefined;
      this.#focus = "input";
      return rendered();
    }
    if (key.id === "n") {
      this.#todoEditor.beginNewPhase();
      this.#todoPromptKey = undefined;
      this.#focus = "input";
      return rendered();
    }
    if (key.id === "r") {
      this.#todoEditor.beginRename();
      this.#todoPromptKey = undefined;
      if (this.#todoEditor.prompt !== undefined) this.#focus = "input";
      return rendered();
    }
    if (key.id === "b") {
      this.#todoEditor.beginBudget();
      this.#todoBudgetKey = undefined;
      if (this.#todoEditor.budgetPrompt !== undefined) this.#focus = "input";
      return rendered();
    }
    if (key.id === "delete" || key.id === "backspace") {
      this.#todoEditor.beginDelete();
      this.#todoPromptKey = undefined;
      if (this.#todoEditor.prompt !== undefined) this.#focus = "input";
      return rendered();
    }
    if (key.id === "u") {
      this.#todoEditor.undo();
      return rendered();
    }
    return true;
  }

  /** A paste goes where the cursor is: the menu title step, the form's field, or the composer. */
  #handlePaste(paste: PasteEvent): boolean {
    if (this.#compactionCovering()) return true;
    if (this.#newThread !== undefined) {
      return this.#newThread.step === "title" ? this.#titleEditor.handlePaste(paste) : true;
    }
    if (this.#contextDetail !== undefined) return true;
    const form = this.#formVisible ? this.#form : undefined;
    if (form && (this.#focus === "form" || this.#focus === "input")) return form.handlePaste(paste);
    if (this.#todoEditorActive()) {
      const prompt = this.#todoEditor.prompt;
      if (prompt !== undefined) {
        if (prompt.kind === "confirm-delete") return true;
        const handled = this.#todoPromptEditor.handlePaste(paste);
        this.#todoEditor.setPromptText(this.#todoPromptEditor.text());
        return handled;
      }
      if (this.#todoEditor.budgetPrompt !== undefined) {
        const handled = this.#todoBudgetEditor.handlePaste(paste);
        const active = this.#todoEditor.budgetPrompt;
        if (active !== undefined) this.#todoEditor.setBudgetDraft(active.field, this.#todoBudgetEditor.text());
        return handled;
      }
    }
    if (this.#focus === "input") return this.#editor.handlePaste(paste);
    if (!this.#selected) return false;
    this.#focus = form ? "form" : "input";
    return form ? form.handlePaste(paste) : this.#editor.handlePaste(paste);
  }

  /** Clear the selected thread's (or shared mirror's) saved shape and return to the baseline. */
  #resetPaneShape(): void {
    const key = this.#paneShapeKey(this.#selected);
    if (key !== undefined) this.#persistShape(true);
    this.#applyShape(undefined);
    this.#shapeDirty = false;
    this.#framePress = undefined;
    this.#lastFrameClick = undefined;
    this.#drag = undefined;
    this.#dragMoved = false;
    this.#swallowRelease = true;
    this.#deps.host.requestRender();
  }

  /**
   * Whether a board cell is pane-frame chrome: the one-cell ring around any pane rect, outside
   * every pane body and below/above the footer row. Interactive frame controls keep their clicks.
   */
  #frameResetCell(row: number, col: number): boolean {
    if (this.#lastWidth <= 0 || this.#lastHeight <= 0) return false;
    // Full chrome keeps the review link on the footer row; compact chrome makes it the bottom border.
    if (row === this.#footerRow()) return false;
    if (row === 0) {
      const { sort } = this.#frameStatusLayout(this.#lastWidth);
      if (sort !== undefined && col >= sort.start && col < sort.end) return false;
    }
    if (this.#inputStripCell(row, col) !== undefined) return false;
    const width = this.#lastWidth;
    for (const rect of [
      this.#paneRect(this.#left, 0, true, width),
      this.#paneRect(this.#left, 2, true, width),
      this.#paneRect(this.#right, 0, false, width),
      this.#paneRect(this.#right, 2, false, width),
    ]) {
      if (rect === undefined) continue;
      if (col < rect.left - 1 || col > rect.right + 1 || row < rect.top - 1 || row > rect.bottom + 1) continue;
      if (col >= rect.left && col <= rect.right && row >= rect.top && row <= rect.bottom) continue;
      return true;
    }
    return false;
  }

  /**
   * Track frame clicks for the double-click pane reset. Returns true when the event was the reset
   * press or the release that press swallows, so no drag, selection, or pane routing sees it.
   */
  #frameResetMouse(board: BoardMouseEvent): boolean {
    if (board.motion || board.wheel !== null) {
      this.#framePress = undefined;
      this.#lastFrameClick = undefined;
      return false;
    }
    if (board.leftClick) {
      this.#swallowRelease = false;
      this.#dragMoved = false;
      if (!this.#frameResetCell(board.row, board.col)) {
        this.#framePress = undefined;
        this.#lastFrameClick = undefined;
        return false;
      }
      const now = (this.#deps.now ?? Date.now)();
      const prior = this.#lastFrameClick;
      if (
        prior !== undefined &&
        now - prior.at <= PANE_RESET_DOUBLE_CLICK_MS &&
        Math.abs(board.row - prior.row) <= PANE_RESET_CLICK_SLOP &&
        Math.abs(board.col - prior.col) <= PANE_RESET_CLICK_SLOP
      ) {
        this.#resetPaneShape();
        return true;
      }
      this.#framePress = { row: board.row, col: board.col, at: now };
      this.#lastFrameClick = undefined;
      return false;
    }
    if (board.leftRelease) {
      if (this.#swallowRelease) {
        this.#swallowRelease = false;
        return true;
      }
      const press = this.#framePress;
      this.#framePress = undefined;
      if (
        press !== undefined &&
        !this.#dragMoved &&
        this.#frameResetCell(board.row, board.col) &&
        Math.abs(board.row - press.row) <= PANE_RESET_CLICK_SLOP &&
        Math.abs(board.col - press.col) <= PANE_RESET_CLICK_SLOP
      ) {
        this.#lastFrameClick = { row: press.row, col: press.col, at: press.at };
      } else {
        this.#lastFrameClick = undefined;
      }
    }
    return false;
  }

  /** A pointer report in board cells: a divider or thumb drag wins, then the frame's click targets. */
  #mouse(event: MouseEvent): void {
    const board = toBoardMouse(event);
    if (this.#newThread !== undefined) {
      // The menu is modal for pointers too: only a Stream kind-row hit can act; panes guard the rest.
      this.#framePress = undefined;
      this.#lastFrameClick = undefined;
      this.#root.routeMouse(board, board.row, board.col);
      return;
    }
    const selecting = this.#selection !== undefined || this.#selectionCandidate !== undefined;
    const selectingMotion = selecting && event.button === "left" && board.motion;
    // Bare hover and unowned button-held reports paint nothing. Selection starts from a press;
    // owned divider, thumb and TODO drags keep their existing paths.
    if (
      board.motion &&
      !selectingMotion &&
      !board.leftClick &&
      !board.release &&
      board.wheel === null &&
      this.#drag === undefined &&
      this.#scrollDrag === undefined &&
      this.#todoDrag === undefined
    ) {
      this.#framePress = undefined;
      this.#lastFrameClick = undefined;
      return;
    }
    this.#deps.onActivity?.();
    if (this.#frameResetMouse(board)) return;
    const stripHit = this.#inputStripHit(board);
    if (stripHit !== undefined) {
      this.#inputStripMouse(board, stripHit);
      return;
    }
    if (this.#dragMouse(board)) {
      this.#deps.host.requestRender();
      return;
    }
    if (this.#scrollbarDragMouse(board)) {
      this.#deps.host.requestRender();
      return;
    }
    if (this.#todoMouse(board)) {
      this.#deps.host.requestRender();
      return;
    }
    const budgetHit = this.#budgetHitAt(board);
    if (budgetHit !== undefined) {
      this.#budgetClick(budgetHit);
      this.#deps.host.requestRender();
      return;
    }
    if (this.#sortClick(board)) return;
    if (this.#footerHintAt(board)) return;
    if (board.leftClick && this.#budgetEdit !== undefined) this.#blurBudget();
    if (board.leftClick) {
      const cell = this.#selectionCellAt(board.col, board.row);
      this.#selectionCandidate = cell;
      this.#selectionDragged = false;
      if (this.#selection !== undefined && (cell === undefined || cell.pane !== this.#selection.pane)) {
        this.#selection = undefined;
      }
    }
    if (selectingMotion) {
      const selection = this.#selection;
      const candidate = this.#selectionCandidate;
      const pane = selection?.pane ?? candidate?.pane;
      if (pane !== undefined) {
        const point = this.#selectionPoint(pane, board.col, board.row);
        const source = this.#selectionSource(pane);
        if (point !== undefined && source !== undefined) {
          if (selection === undefined && candidate !== undefined) {
            if (candidate.line !== point.line || candidate.col !== point.col) {
              this.#selection = extend(begin(pane, source, candidate.line, candidate.col), source, point.line, point.col);
              this.#selectionDragged = true;
              this.#selectionCandidate = undefined;
              this.#deps.host.requestRender();
            }
          } else if (selection !== undefined && (selection.focus.line !== point.line || selection.focus.col !== point.col)) {
            this.#selection = extend(selection, source, point.line, point.col);
            this.#selectionDragged = true;
            this.#deps.host.requestRender();
          }
        }
      }
    }
    if (event.action === "release" && event.button === "left") {
      const changed = this.#selectionCandidate !== undefined || this.#selection !== undefined;
      const copied = this.#selectionDragged && this.#selection !== undefined;
      this.#selectionCandidate = undefined;
      this.#selectionDragged = false;
      if (copied) this.#copyPaneText();
      if (changed || copied) this.#deps.host.requestRender();
    }
    this.#root.routeMouse(board, board.row, board.col);
    this.#deps.host.requestRender();
  }

  /** Pointer handling on the TODO pane: row hits, header/hint hits, task drag with insertion bar. */
  #todoMouse(event: BoardMouseEvent): boolean {
    if (this.#newThread !== undefined) return true;
    if (event.wheel !== null) return false;
    const thread = this.#thread();
    if (thread?.kind !== "todo" || !this.#todoEditorActive()) return false;
    const rect = this.#paneRect(this.#right, 0, false, this.#lastWidth);
    if (rect === undefined) return false;
    const viewportHeight = Math.max(1, this.#todoPaneHeight);
    const inside =
      event.row >= rect.top && event.row <= rect.bottom && event.col >= rect.left && event.col <= rect.right;
    const localLine = event.row - rect.top;
    const contentLine =
      localLine >= 0 && localLine < viewportHeight
        ? localLine + this.#conversationView.getScrollOffset()
        : undefined;
    const bodyCol = event.col - (rect.left + 1);
    const rowHitAt = (line: number | undefined) =>
      line === undefined ? undefined : this.#todoRowHits.find(hit => hit.line === line);
    const aimDrag = (hit: { kind: "phase" | "task"; phase: string; index: number }): void => {
      if (hit.kind === "phase") {
        const phase = this.#todoPhases().find(item => item.name === hit.phase);
        this.#todoEditor.dragTarget(hit.phase, phase?.tasks.length ?? 0);
      } else {
        this.#todoEditor.dragTarget(hit.phase, hit.index);
      }
    };
    if (this.#todoDrag !== undefined) {
      if (event.leftClick) {
        // A new press aborts any unpressed-but-unreleased drag and is handled as a fresh click.
        this.#todoEditor.dragCancel();
        this.#todoDrag = undefined;
      } else if (event.release) {
        if (inside) {
          const hit = rowHitAt(contentLine);
          if (hit !== undefined) {
            aimDrag(hit);
            this.#todoEditor.dragRelease();
          } else {
            this.#todoEditor.dragCancel();
          }
        } else {
          this.#todoEditor.dragCancel();
        }
        this.#todoDrag = undefined;
        return true;
      } else if (event.motion) {
        if (inside) {
          const hit = rowHitAt(contentLine);
          if (hit !== undefined) aimDrag(hit);
          // Edge hover scrolls one row per report, matching the scrollbar's own step.
          if (localLine <= 0) this.#conversationView.scroll(-1);
          else if (localLine >= viewportHeight - 1) this.#conversationView.scroll(1);
        }
        return true;
      }
      return true;
    }
    if (!inside || !event.leftClick) return false;
    const hint = hintAt(this.#todoHintRects, localLine, bodyCol);
    if (hint !== undefined) {
      const key = this.#hintPress(this.#todoHintSpecs(), hint);
      if (key !== undefined) {
        this.#focus = "conversation";
        this.#handleKey(key.press);
      }
      return true;
    }
    if (
      this.#todoHeaderHit !== undefined &&
      contentLine === this.#todoHeaderHit.line &&
      bodyCol >= this.#todoHeaderHit.start &&
      bodyCol < this.#todoHeaderHit.end
    ) {
      this.#focus = "conversation";
      this.#todoEditor.toggleLedger();
      return true;
    }
    const hit = rowHitAt(contentLine);
    if (hit === undefined) return false;
    this.#focus = "conversation";
    if (hit.kind === "phase") {
      this.#todoEditor.selectPhase(hit.phase);
      return true;
    }
    if (hit.content !== undefined) {
      if (hit.glyphStart !== undefined && hit.glyphEnd !== undefined && bodyCol >= hit.glyphStart && bodyCol < hit.glyphEnd) {
        this.#todoEditor.selectTask(hit.content);
        this.#todoEditor.toggleCompleted();
        return true;
      }
      if (
        hit.meterStart !== undefined &&
        hit.meterEnd !== undefined &&
        bodyCol >= hit.meterStart &&
        bodyCol < hit.meterEnd
      ) {
        this.#todoEditor.selectTask(hit.content);
        this.#todoEditor.beginBudget();
        if (this.#todoEditor.budgetPrompt !== undefined) {
          this.#focus = "input";
          this.#todoBudgetKey = undefined;
        }
        return true;
      }
      this.#todoEditor.selectTask(hit.content);
      this.#todoEditor.dragStart(hit.content);
      this.#todoDrag = { content: hit.content };
      return true;
    }
    return false;
  }

  /** The bar field under a board-cell click, from the rectangles recorded by the last render. */
  #budgetHitAt(event: BoardMouseEvent): BudgetField | undefined {
    if (!event.leftClick || this.#budgetHits.length === 0 || this.#budgetBarRow < 0) return undefined;
    const rect = this.#paneRect(this.#right, 2, false, this.#lastWidth);
    if (rect === undefined) return undefined;
    if (event.row !== rect.top + this.#budgetBarRow) return undefined;
    const col = event.col - (rect.left + 1);
    return this.#budgetHits.find(hit => col >= hit.start && col < hit.end)?.field;
  }

  #focusOrder(): PaneFocus[] {
    const order: PaneFocus[] = ["threads", "conversation", "input", "stream"];
    if (!this.#readOnly() && this.#form) order.push("form");
    return order;
  }

  #leaveForm(): void {
    this.#formVisible = false;
    this.#focus = "input";
  }

  /**
   * The frame's thread list and the counts its borders show. Rebuilt once per render: callers ask
   * a dozen times (selection, panes, strips), and the extension's mirrors are not free to list.
   */
  #frameThreads(): { list: Thread[]; board: number; awaiting: number } {
    const cached = this.#threadsCache;
    if (cached !== undefined) return cached;
    const state = this.#boardFrame();
    const board = openThreads(state);
    const mirrors = this.#deps.ircThreads?.() ?? [];
    this.#threadsCache = {
      list: orderedThreads([...board, ...mirrors], this.#sort),
      board: board.length,
      awaiting: board.filter(awaitsOperator).length,
    };
    return this.#threadsCache;
  }

  /** The board state once per frame; the signature and the thread list share the read. */
  #boardFrame(): BoardState {
    return (this.#frameBoardState ??= this.#deps.board());
  }

  #threads(): Thread[] {
    return this.#frameThreads().list;
  }

  /** The session's status facts once per frame; the extension rebuilds them on every call. */
  #status(): BoardStatusFacts {
    return (this.#statusCache ??= this.#deps.status?.() ?? { cwd: this.#deps.cwd });
  }

  #thread(): Thread | undefined {
    if (this.#selected === undefined) return undefined;
    const cache = this.#threadsCache;
    if (cache === undefined) return this.#threads().find(thread => thread.id === this.#selected);
    if (cache.selectedId === this.#selected) return cache.selected;
    cache.selectedId = this.#selected;
    cache.selected = cache.list.find(thread => thread.id === this.#selected);
    return cache.selected;
  }

  /** One countdown map per frame: a single deadline pass serves every card. */
  #countdowns(): ReadonlyMap<string, number | undefined> {
    if (this.#countdownsFrame !== undefined) return this.#countdownsFrame;
    const map = new Map<string, number | undefined>();
    if (this.#deps.countdownMap !== undefined) {
      for (const [id, delay] of this.#deps.countdownMap()) map.set(id, delay);
    } else if (this.#deps.updateCountdown !== undefined) {
      for (const thread of this.#threads()) map.set(thread.id, this.#deps.updateCountdown(thread.id));
    }
    this.#countdownsFrame = map;
    return map;
  }

  /** Held-reply counts once per frame: the queue is filtered once, not once per card. */
  #queuedCounts(): ReadonlyMap<string, number> {
    if (this.#queuedCountsFrame !== undefined) return this.#queuedCountsFrame;
    const map = new Map<string, number>();
    if (this.#deps.queuedRepliesByThread !== undefined) {
      for (const [id, count] of this.#deps.queuedRepliesByThread()) map.set(id, count);
    } else if (this.#deps.queuedReplies !== undefined) {
      for (const thread of this.#threads()) map.set(thread.id, this.#deps.queuedReplies(thread.id));
    }
    this.#queuedCountsFrame = map;
    return map;
  }

  #seenMap(): ReadonlyMap<string, number> | undefined {
    return (this.#seenFrame ??= this.#deps.seenCounts?.());
  }

  #todoPhasesForFrame(): readonly TodoPhase[] {
    return (this.#todoPhasesFrame ??= this.#todoPhases());
  }

  #todoPhasesFingerprint(): string {
    return (this.#todoPhasesFingerprintFrame ??= todoPhasesFingerprint(this.#todoPhasesForFrame()));
  }

  /** Selected-mirror facts only, memoized per frame: unselected cards never read them. */
  #factsForFrame(threadId: string): BoardStatusFacts | undefined {
    if (this.#factsFrame.has(threadId)) return this.#factsFrame.get(threadId);
    const facts = this.#deps.factsForThread?.(threadId);
    this.#factsFrame.set(threadId, facts);
    return facts;
  }

  /** A card's owner activity: Oversight and plans the session's, a mirror its own cheap seam or cached facts. */
  #threadActivityFor(thread: Thread, mirrorVersion?: string): string | undefined {
    if (thread.kind === "oversight" || thread.kind === "plan") return this.#status().working;
    if (thread.kind !== "irc") return undefined;
    if (this.#activityFrame.has(thread.id)) return this.#activityFrame.get(thread.id);
    let activity: string | undefined;
    if (this.#deps.threadActivity !== undefined) {
      activity = this.#deps.threadActivity(thread.id);
    } else if (mirrorVersion !== undefined) {
      const cached = this.#activityCache.get(thread.id);
      if (cached?.version === mirrorVersion) activity = cached.activity;
      else {
        activity = this.#factsForFrame(thread.id)?.working;
        this.#activityCache.set(thread.id, { version: mirrorVersion, activity });
      }
    } else {
      activity = this.#factsForFrame(thread.id)?.working;
    }
    this.#activityFrame.set(thread.id, activity);
    return activity;
  }

  /** Mirror card fields that decide its activity row and card content. */
  #mirrorVersion(thread: Thread): string {
    const last = thread.messages.at(-1);
    return `${thread.id}|${thread.title}|${thread.agentName ?? ""}|${thread.agentType ?? ""}|${thread.messages.length}|${last?.at ?? 0}|${last?.author ?? ""}|${last?.text.length ?? 0}`;
  }

  /**
   * IRC threads are a looking glass, not a board conversation: no reply answer, no form, and no
   * review action. Typing steers the worker through the director instead.
   */
  #readOnly(): boolean {
    return this.#thread()?.kind === "irc";
  }

  /** The authoritative TODO list snapshot, or an empty list when the extension supplied none. */
  #todoPhases(): readonly TodoPhase[] {
    return this.#deps.todoPhases?.() ?? [];
  }

  /** Whether the TODO checklist/ledger owns the selected thread's panes this frame. */
  #todoEditorActive(): boolean {
    const thread = this.#thread();
    if (thread?.kind !== "todo") return false;
    if (this.#formVisible && this.#form !== undefined) return false;
    if (this.#compactionCovering()) return false;
    return this.#todoEditor.mode === "editor";
  }

  /** Whether the TODO checklist/conversation or an open prompt owns keys instead of the composer. */
  #todoKeyScope(): boolean {
    const thread = this.#thread();
    if (thread?.kind !== "todo") return false;
    if (this.#formVisible && this.#form !== undefined) return false;
    if (this.#compactionCovering()) return false;
    if (this.#todoEditor.activePrompt !== undefined) return true;
    if (this.#focus === "conversation") return true;
    // Conversation mode keeps its empty-composer c/Escape shortcuts; typing and submission fall
    // through #todoKey to the composer, while a non-empty draft owns every key itself.
    return this.#focus === "input" && this.#todoEditor.mode === "conversation" && this.#editor.text() === "";
  }

  /** Pull the host list into the editor, cancel a vanished drag, and seed the prompt editors when shapes change. */
  #syncTodoEditor(): void {
    const phases = this.#todoPhasesForFrame();
    const fingerprint = this.#todoPhasesFingerprint();
    if (fingerprint !== this.#todoPhasesSynced) {
      this.#todoPhasesSynced = fingerprint;
      this.#todoEditor.sync(phases);
    }
    if (this.#todoDrag !== undefined) {
      const exists = phases.some(phase => phase.tasks.some(task => task.content === this.#todoDrag!.content));
      if (!exists) {
        this.#todoDrag = undefined;
        this.#todoEditor.dragCancel();
      }
    }
    const prompt = this.#todoEditor.prompt;
    if (prompt === undefined) {
      this.#todoPromptKey = undefined;
    } else if (prompt.kind !== "confirm-delete") {
      const target = prompt.kind === "rename" ? ("content" in prompt.target ? `t:${prompt.target.content}` : `p:${prompt.target.name}`) : "";
      const key = `${prompt.kind}|${target}|${prompt.baseFingerprint}`;
      if (this.#todoPromptKey !== key) {
        this.#todoPromptKey = key;
        this.#todoPromptEditor.setText(prompt.text);
      }
    } else {
      this.#todoPromptKey = undefined;
    }
    const budget = this.#todoEditor.budgetPrompt;
    if (budget === undefined) {
      this.#todoBudgetKey = undefined;
      return;
    }
    const budgetKey = `${budget.tag}|${budget.field}|${budget.baseFingerprint}`;
    if (this.#todoBudgetKey !== budgetKey) {
      this.#todoBudgetKey = budgetKey;
      this.#todoBudgetEditor.setText(budget.values[budget.field]);
    }
  }

  /** Unread director prose past the last look; TODO keeps it while the checklist hides messages. */
  #todoUnreadDirector(thread: Thread, seen: ReadonlyMap<string, number> | undefined): boolean {
    const count = seen?.get(thread.id);
    if (count === undefined || thread.messages.length <= count) return false;
    return thread.messages.slice(count).some(message => message.author === "director");
  }

  /** Card summary rows for TODO: the first two pending tasks, else `no tasks` or blank when only active tasks remain. */
  #todoCardSummary(phases: readonly TodoPhase[]): string[] {
    const open = phases.flatMap(phase =>
      phase.tasks.filter(task => task.status === "pending" || task.status === "in_progress"),
    );
    if (open.length === 0) return ["no tasks"];
    return open
      .filter(task => task.status === "pending")
      .slice(0, 2)
      .map(task => `${todoStatusGlyph(task.status)} ${task.content}`);
  }

  /** A task row's tag-keyed budget meter, right-aligned; undefined when the tag has no cap. */
  #todoTaskMeter(tag: string): { text: string; level: "ok" | "warn" | "exhausted" } | undefined {
    if (tag === "" || this.#deps.todoTaskBudget === undefined) return undefined;
    const view = this.#deps.todoTaskBudget(tag);
    if (view === undefined) return undefined;
    return taskBudgetMeter(view.budget, view.spend, view.wallclockMs);
  }

  /** Select the TODO thread, focus its pane, and show the requested list/ledger view. */
  revealTodo(id: string, view: "editor" | "ledger" = "editor"): void {
    if (id !== this.#selected) this.#select(id, false);
    const thread = this.#thread();
    if (thread?.kind !== "todo") return;
    this.#todoEditor.resetForSelection();
    this.#todoEditor.sync(this.#todoPhases());
    if (view === "ledger") this.#todoEditor.showLedger();
    this.#focus = "conversation";
    this.#pendingScroll = 0;
    this.#deps.host.requestRender();
  }

  #resolveSelection(): void {
    const threads = this.#threads();
    if (this.#selected !== undefined && threads.some(thread => thread.id === this.#selected)) return;
    // The permanent TODO reference sits above ordinary threads but never hijacks an untouched board.
    const fallback = threads.find(thread => thread.kind !== "todo") ?? threads[0];
    this.#select(fallback?.id, false);
  }

  #indexOfSelected(): number {
    return this.#threads().findIndex(thread => thread.id === this.#selected);
  }

  #selectIndex(index: number): void {
    const threads = this.#threads();
    if (threads.length === 0) {
      this.#select(undefined);
      return;
    }
    const clamped = Math.max(0, Math.min(threads.length - 1, index));
    this.#select(threads[clamped]!.id);
  }

  #select(id: string | undefined, requestRender = true): void {
    this.#scrollDrag = undefined;
    this.#todoDrag = undefined;
    if (id === this.#selected) {
      this.#revealSelection();
      if (requestRender) this.#deps.host.requestRender();
      return;
    }
    this.#selection = undefined;
    this.#selectionCandidate = undefined;
    if (this.#budgetEdit !== undefined && this.#budgetEdit.threadId !== id) this.#blurBudget();
    // A selection is a look: the card is read from here on; only rows arriving later can mark it.
    // The TODO checklist hides messages, so its director prose stays unread until conversation opens.
    const target = id === undefined ? undefined : this.#threads().find(thread => thread.id === id);
    if (target !== undefined && target.kind !== "todo") this.#deps.markSeen?.(target.id, target.messages.length);
    this.#flushDraft();
    this.#persistShape(false);
    this.#drag = undefined;
    this.#dragMoved = false;
    this.#framePress = undefined;
    this.#lastFrameClick = undefined;
    this.#swallowRelease = false;
    this.#selected = id;
    this.#todoEditor.resetForSelection();
    this.#todoEditor.sync(this.#todoPhases());
    this.#todoPromptKey = undefined;
    this.#todoBudgetKey = undefined;
    this.#threadsCache = undefined;
    this.#loadThreadShape(id);
    this.#conversationCache = undefined;
    this.#notice = undefined;
    this.#autoFocusForm = false;
    this.#loadText(id === undefined ? "" : (this.#deps.drafts().get(id) ?? ""));
    // A new selection starts at its newest message; streamed updates never set this themselves.
    this.#pendingScroll = "bottom";
    // The feed resumes at its tail too; the next frame's lines re-arm followTail from this offset.
    this.#streamView.scrollToBottom();
    this.#revealSelection();
    if (this.#contextDetail !== undefined) {
      this.#contextDetailReveal = true;
      this.#syncContextDetail(true);
    }
    this.#deps.onThreadSelect?.(id);
    if (requestRender) this.#deps.host.requestRender();
  }

  /**
   * A thread with no record opens read (first mount, or a card that appeared later); the selected
   * card is read for as long as it is on screen. The record lives in the extension, so reopening
   * the board still flags what arrived while it was closed. Mirrors stay out of the record.
   */
  #syncRead(threads: readonly Thread[]): void {
    const mark = this.#deps.markSeen;
    if (mark === undefined) return;
    const seen = this.#seenMap();
    for (const thread of threads) {
      if (thread.kind === "irc") continue;
      const count = seen?.get(thread.id);
      if (count === undefined) {
        mark(thread.id, thread.messages.length);
        continue;
      }
      if (thread.id === this.#selected && count !== thread.messages.length && !(thread.kind === "todo" && this.#todoEditorActive())) {
        mark(thread.id, thread.messages.length);
      }
    }
    // The selected card with no record was just marked above; no second find over the list.
  }

  /** News from a side that speaks: a director or advisor row past the last look; operator rows wait. */
  #unread(thread: Thread, seen: ReadonlyMap<string, number> | undefined): boolean {
    if (thread.kind === "irc") return false;
    if (thread.id === this.#selected) {
      return thread.kind === "todo" && this.#todoEditorActive() && this.#todoUnreadDirector(thread, seen);
    }
    const count = seen?.get(thread.id);
    if (count === undefined || thread.messages.length <= count) return false;
    return thread.messages.slice(count).some(message => message.author !== "operator");
  }

  #revealSelection(): void {
    const index = this.#indexOfSelected();
    const thread = index < 0 ? undefined : this.#threads()[index];
    // Forget the last anchor so an explicit selection always re-reveals, as the pinned row did.
    this.#threadsView.revealRange(undefined, this.#threadsWidth);
    if (!thread) return;
    // Whole five-row card, not just its title, and once: a pinned row would undo a manual scroll.
    this.#threadsView.revealRange(
      { id: thread.id, start: index * 5, end: index * 5 + 4, mode: "once" },
      this.#threadsWidth,
    );
  }

  #loadText(text: string): void {
    this.#loadingDraft = true;
    this.#editor.clearDraft();
    this.#editor.setText(text);
    this.#composerMarker = text.split("\n").some(line => hasQueueMarker(line));
    this.#loadingDraft = false;
    this.#dirtyText = undefined;
  }

  /** Persist the composer's unsaved text now: the extension calls this at turn boundaries. */
  flushDraft(): void {
    this.#flushDraft();
  }

  #flushDraft(): void {
    const text = this.#dirtyText;
    if (text === undefined) return;
    this.#dirtyText = undefined;
    if (this.#selected !== undefined && !this.#readOnly()) this.#deps.saveDraft(this.#selected, text);
  }

  /**
   * One Enter: an empty buffer ships the thread's oldest non-deferred queued prompt as a steer, a
   * plain reply goes through the single-message path, and `->` lines split off into deferred prompts
   * in line order.
   */
  async #submit(text: string): Promise<void> {
    const threadId = this.#selected;
    if (threadId === undefined) return;
    const line = slashLine(text);
    if (
      line !== undefined &&
      (this.#deps.viBoardCommand !== undefined ||
        this.#deps.inlineCommand !== undefined ||
        this.#deps.hostCommands !== undefined) &&
      (await this.#runSlash(line, threadId))
    ) {
      return;
    }
    if (this.#busy) return;
    if (text === "") {
      const result = await this.#deps.shipQueued?.(threadId);
      if (result !== undefined && !result.ok) this.#showNotice(result.error, threadId);
      this.#deps.host.requestRender();
      return;
    }
    // A mirror steer has no queue to defer into: the whole buffer is the note.
    if (this.#readOnly()) {
      await this.#send(text);
      return;
    }
    const split = splitComposer(text);
    if (!split.ok) {
      // Nothing is sent and the buffer stays in the composer for the operator to fix.
      this.#restoreDraft(threadId, text);
      this.#showNotice(split.error, threadId);
      this.#deps.host.requestRender();
      return;
    }
    if (split.marked.length === 0) {
      await this.#send(text);
      return;
    }
    const marked = split.marked.map(line => `${QUEUE_MARKER} ${line}`);
    if (split.ordinary !== "" && !(await this.#send(split.ordinary))) {
      // The ordinary reply failed; #send put it back, and the marked lines never left either.
      this.#restoreDraft(threadId, [split.ordinary, ...marked].join("\n"));
      return;
    }
    this.#progress = "sending…";
    this.#notice = undefined;
    this.#deps.host.requestRender();
    for (let index = 0; index < split.marked.length; index += 1) {
      const result = await this.#deps.sendReply(threadId, split.marked[index]!, true);
      if (!result.ok) {
        this.#progress = undefined;
        this.#restoreDraft(threadId, marked.slice(index).join("\n"));
        this.#showNotice(result.error, threadId);
        this.#deps.host.requestRender();
        return;
      }
    }
    this.#progress = undefined;
    this.#dirtyText = undefined;
    this.#deps.saveDraft(threadId, "");
    this.#deps.host.requestRender();
  }

  /**
   * A leading-slash line: ViBoard's own command, then a host inline command, then a known host
   * command handed to the host composer. False sends the line on as ordinary prose.
   */
  async #runSlash(line: string, threadId: string): Promise<boolean> {
    const names = slashNames(line);
    if (names.length === 0) return false;
    if (this.#deps.viBoardCommand !== undefined && (await this.#deps.viBoardCommand(line, threadId))) {
      this.#finishSlash(threadId);
      return true;
    }
    if (this.#deps.inlineCommand?.(line) === true) {
      this.#finishSlash(threadId);
      return true;
    }
    const commands = this.#deps.hostCommands;
    if (commands === undefined || !names.some(name => commands.has(name))) return false;
    if (this.#deps.handOffComposer?.(line) === true) {
      this.#finishSlash(threadId);
      return true;
    }
    // A known command must never become prose or vanish: keep it in the field and say why.
    this.#restoreDraft(threadId, line);
    this.#showNotice("ViBoard: the host composer is unavailable; the command stayed in the field.", threadId);
    this.#deps.host.requestRender();
    return true;
  }

  /** A command consumed in place or handed off: save the now-empty draft. */
  #finishSlash(threadId: string): void {
    this.#dirtyText = undefined;
    this.#deps.saveDraft(threadId, "");
    this.#deps.host.requestRender();
  }

  /** Put `text` back in the composer after a failed send and save it as the draft. */
  #restoreDraft(threadId: string, text: string): void {
    this.#loadText(text);
    this.#deps.saveDraft(threadId, text);
  }

  /** Send one ordinary reply; false when it stayed unsent (the field then holds it again). */
  async #send(text: string): Promise<boolean> {
    const threadId = this.#selected;
    if (threadId === undefined || this.#busy) return false;
    const normalized = normalizeMessage(text);
    if (!normalized.ok) {
      this.#showNotice(normalized.error, threadId);
      this.#deps.host.requestRender();
      return false;
    }
    if (this.#readOnly()) {
      this.#steer(threadId, normalized.text);
      return true;
    }
    const thread = this.#thread();
    const body = thread && activeFormMessage(thread) ? formatFormInput(normalized.text) : normalized.text;
    const appended = normalizeMessage(body);
    if (!appended.ok) {
      this.#restoreDraft(threadId, normalized.text);
      this.#showNotice(appended.error, threadId);
      this.#deps.host.requestRender();
      return false;
    }
    this.#progress = "sending…";
    this.#notice = undefined;
    this.#deps.host.requestRender();
    const result = await this.#deps.sendReply(threadId, appended.text);
    this.#progress = undefined;
    if (result.ok) {
      this.#dirtyText = undefined;
      this.#deps.saveDraft(threadId, "");
      this.#notice = undefined;
    } else {
      this.#restoreDraft(threadId, normalized.text);
      this.#showNotice(result.error, threadId);
    }
    this.#deps.host.requestRender();
    return result.ok;
  }

  /** Send an operator steer note for an IRC mirror; the director relays it to the worker. */
  #steer(threadId: string, text: string): void {
    const steer = this.#deps.sendIrcSteer;
    if (!steer) return;
    this.#progress = "sending…";
    this.#notice = undefined;
    this.#deps.host.requestRender();
    const result = steer(threadId, text);
    this.#progress = undefined;
    if (result.ok) {
      this.#dirtyText = undefined;
      this.#notice = undefined;
    } else {
      this.#loadText(text);
      this.#showNotice(result.error, threadId);
    }
    this.#deps.host.requestRender();
  }

  /** The creatable thread kinds, in menu order: Topic unless only Plan can be created. */
  #availableNewThreadKinds(): NewThreadKind[] {
    const kinds: NewThreadKind[] = [];
    if (this.#deps.createThread !== undefined) kinds.push("topic");
    if (this.#deps.createPlanThread !== undefined) kinds.push("plan");
    return kinds;
  }

  #openNewThreadMenu(): void {
    if (this.#newThread !== undefined) return;
    const kinds = this.#availableNewThreadKinds();
    if (kinds.length === 0) return;
    this.#titleFocus = this.#focus;
    this.#newThread = { step: "kind", kind: kinds.includes("topic") ? "topic" : kinds[0]!, kinds };
    this.#autoFocusForm = false;
    this.#titleError = undefined;
    this.#newThreadHits = [];
    // `clearDraft` empties the text too; a half-typed title is not a draft.
    this.#titleEditor.clearDraft();
    this.#deps.host.requestRender();
  }

  #advanceNewThreadStep(): void {
    const state = this.#newThread;
    if (state?.step !== "kind") return;
    state.step = "title";
    this.#titleError = undefined;
  }

  #backNewThreadStep(): void {
    const state = this.#newThread;
    if (state?.step !== "title") return;
    state.step = "kind";
    this.#titleError = undefined;
  }

  /** The new-thread menu's painted key hints for its current step. */
  #newThreadHintSpecs(step: "kind" | "title"): HintSpec[] {
    if (step === "kind") {
      return [
        {
          id: "choose",
          keys: [hintKey("↑", "up"), hintKey("↓", "down")],
          label: "choose",
          enabled: true,
        },
        { id: "next", keys: [hintKey("Enter", "enter")], label: "next", enabled: true },
        { id: "cancel", keys: [hintKey("Esc", "escape")], label: "cancel", enabled: true },
      ];
    }
    return [
      { id: "create", keys: [hintKey("Enter", "enter")], label: "to create", enabled: true },
      { id: "back", keys: [hintKey("Esc", "escape")], label: "back", enabled: true },
    ];
  }

  #closeNewThreadMenu(restoreFocus = true): void {
    if (this.#newThread === undefined) return;
    this.#newThread = undefined;
    this.#newThreadHits = [];
    this.#newThreadHintRects = [];
    this.#titleError = undefined;
    this.#titleEditor.clearDraft();
    if (restoreFocus && this.#titleFocus !== undefined) this.#focus = this.#titleFocus;
    this.#titleFocus = undefined;
  }

  #moveNewThreadKind(step: number): void {
    const state = this.#newThread;
    if (state?.step !== "kind" || state.kinds.length === 0) return;
    const at = state.kinds.indexOf(state.kind);
    const next = (at + step + state.kinds.length) % state.kinds.length;
    state.kind = state.kinds[next]!;
  }

  #newThreadKey(key: KeyEvent): void {
    const state = this.#newThread;
    if (state === undefined) return;
    if (state.step === "kind") {
      if (key.id === "up" || key.id === "k") this.#moveNewThreadKind(-1);
      else if (key.id === "down" || key.id === "j") this.#moveNewThreadKind(1);
      else if (key.id === "enter") this.#advanceNewThreadStep();
      else if (key.id === "escape") this.#closeNewThreadMenu();
      return;
    }
    if (key.id === "escape") {
      this.#backNewThreadStep();
      return;
    }
    this.#titleEditor.handleKey(key);
  }

  #newThreadMouse(event: BoardMouseEvent, line: number, col: number, _width: number): boolean {
    const state = this.#newThread;
    if (state === undefined) return false;
    // The menu is modal over the Stream pane: wheel, scrollbar and focus clicks cannot leak past it.
    if (event.wheel !== null) return true;
    if (event.leftClick) {
      const hint = hintAt(this.#newThreadHintRects, line, col);
      if (hint !== undefined) {
        const key = this.#hintPress(this.#newThreadHintSpecs(state.step), hint);
        if (key !== undefined) {
          this.#handleKey(key.press);
          this.#deps.host.requestRender();
        }
        return true;
      }
      if (state.step === "kind") {
        const hit = this.#newThreadHits.find(candidate => candidate.line === line);
        if (hit !== undefined) {
          state.kind = hit.kind;
          this.#advanceNewThreadStep();
          this.#deps.host.requestRender();
        }
      }
    }
    return true;
  }

  #submitTitle(text: string): void {
    const state = this.#newThread;
    if (state?.step !== "title") return;
    const create = state.kind === "plan" ? this.#deps.createPlanThread : this.#deps.createThread;
    if (!create) return;
    const result = create(text);
    if (!result.ok) {
      this.#titleError = result.error;
      this.#deps.host.requestRender();
      return;
    }
    this.#closeNewThreadMenu(false);
    this.#select(result.id);
    this.#focus = "input";
    this.#notice = undefined;
    this.#deps.host.requestRender();
  }

  #renderNewThreadMenu(width: number): readonly string[] {
    this.#newThreadHits = [];
    this.#newThreadHintRects = [];
    const state = this.#newThread;
    if (state === undefined) return [];
    // The Stream pane has no title row, so the menu names itself on its first line.
    if (state.step === "kind") {
      const lines = [this.#style("accent", "New thread"), this.#style("muted", "Thread kind:")];
      for (const kind of state.kinds) {
        const selected = kind === state.kind;
        const marker = selected ? this.#style("accent", "▌ ") : "  ";
        lines.push(`${marker}${kind === "plan" ? "Plan" : "Topic"}`);
        this.#newThreadHits.push({ line: lines.length - 1, kind });
      }
      this.#appendNewThreadHints(lines, width, state.step);
      return lines;
    }
    const name = this.#style("accent", state.kind === "plan" ? "New plan" : "New thread");
    const lines = [name, this.#style("muted", "Thread title:"), ...this.#titleEditor.render(width, this.#paint)];
    if (this.#titleError !== undefined) lines.push(this.#style("error", this.#titleError));
    this.#appendNewThreadHints(lines, width, state.step);
    return lines;
  }

  /** Paint the menu step's hint run and record its Stream-pane body rows. */
  #appendNewThreadHints(lines: string[], width: number, step: "kind" | "title"): void {
    const layout = layoutHints(
      this.#newThreadHintSpecs(step),
      Math.max(1, width),
      "wrap",
      this.#style("muted", " · "),
      text => this.#style("muted", text),
    );
    const base = lines.length;
    lines.push(...layout.rows);
    for (const rect of layout.rects) this.#newThreadHintRects.push({ ...rect, line: base + rect.line });
  }

  /** Drop the form, hide it, and hand focus back to the composer. */
  #dropForm(): void {
    this.#releaseForm();
    this.#formVisible = false;
    if (this.#focus === "form") this.#focus = "input";
  }

  /**
   * Retire the form's nodes and the detached owner that keeps them alive. A form is built
   * during a paint, so its editor nodes must not be owned by that paint: the paint's cleanup
   * would dispose them, freezing their props (the textarea stopped painting, and the field
   * widget's stale snapshot got the next edit rejected).
   */
  #releaseForm(): void {
    if (this.#form && this.#formThreadId !== undefined && this.#formMessage !== this.#formAnswered)
      this.#formAnswers.set(this.#formThreadId, this.#form.answers());
    this.#form?.dispose();
    this.#formRoot?.();
    this.#formRoot = undefined;
    this.#form = undefined;
    this.#questionLinksForm = undefined;
    this.#questionLinksKey = "";
  }

  #syncForm(): void {
    const thread = this.#thread();
    const message = thread && thread.kind !== "irc" ? activeFormMessage(thread) : undefined;
    if (!thread || !message) {
      // Release while the outgoing thread is still named: that is when its answers are stashed.
      this.#dropForm();
      this.#formThreadId = undefined;
      this.#formMessage = undefined;
      this.#autoFocusForm = false;
      return;
    }
    if (this.#form && this.#formThreadId === thread.id && this.#formMessage === message) {
      this.#syncQuestionLinks(thread, message);
      return;
    }
    // The replaced form goes now, but the operator's form focus stays for the new one.
    this.#releaseForm();
    this.#formThreadId = thread.id;
    this.#formMessage = message;
    const html = formHtml(message);
    if (!html) {
      this.#autoFocusForm = false;
      this.#dropForm();
      return;
    }
    let form: BoardForm;
    this.#formAnswered = undefined;
    try {
      // Detached owner: the form lives until `#releaseForm`, not until this paint reruns.
      form = createRoot(dispose => {
        this.#formRoot = dispose;
        return new BoardForm(parseHtmlForm(decodeFormEntities(html)), {
          title: message.choice === "plan" ? "Plan review" : message.closeRequest === true ? "Close thread" : "Form",
          otherRow: message.choice !== "plan" && message.closeRequest !== true && !isPlanOfferForm(html),
          showAsk: message.closeRequest !== true,
          answers: this.#formAnswers.get(thread.id),
          theme: this.#deps.theme,
          accent: () => this.#accent,
          onChange: () => this.#deps.host.requestRender(),
          onSubmit: data => {
            void this.#submitForm(data);
          },
          onCancel: () => {
            this.#leaveForm();
            this.#deps.host.requestRender();
          },
          onAsk: info => this.#askField(info),
          onOpenQuestion: questionId => this.#openQuestion(questionId),
          onBlockedSubmit: ids => {
            if (ids.length === 0) return;
            const list = ids.map(id => `[${id}]`).join(", ");
            const noun = ids.length === 1 ? "QUESTION" : "QUESTION threads";
            this.#showNotice(
              `ViBoard: Submit waits for ${list} ${noun} to close before this form can be sent.`,
              thread.id,
            );
            this.#deps.host.requestRender();
          },
        });
      });
    } catch {
      this.#dropForm();
      this.#notice = {
        text: "ViBoard: the agent sent a form that could not be read; ask it to resend the form.",
        threadId: thread.id,
      };
      return;
    }
    this.#form = form;
    this.#formVisible = true;
    this.#syncQuestionLinks(thread, message);
    // Auto-open must not steal focus from an operator already typing a reply or a title,
    // but a form landing after our own submit is this thread's next turn.
    if (this.#newThread === undefined && (this.#autoFocusForm || (this.#focus !== "input" && this.#focus !== "form"))) {
      this.#focus = "form";
    }
    this.#autoFocusForm = false;
  }

  #mapQuestionLinks(state: BoardState, parentId: string): FormQuestionLink[] {
    return questionLinksFor(state, parentId).map(link => ({
      id: link.id,
      field: link.field,
      label: link.label,
      placeholder: link.status === "open" ? questionLockText(link.id) : "",
      answer: link.answer,
      clipped: link.clipped,
      status: link.status,
    }));
  }

  #linksKey(links: readonly FormQuestionLink[], stamp: string): string {
    return `${stamp}\n${links
      .map(link => `${link.id}|${link.status}|${link.clipped ? "1" : "0"}|${link.answer ?? ""}`)
      .join("\n")}`;
  }

  /** Apply direct child QUESTION locks/answers to the current form whenever the link set changes. */
  #syncQuestionLinks(thread: Thread, message: Message): void {
    const form = this.#form;
    if (form === undefined || this.#formThreadId !== thread.id || this.#formMessage !== message) return;
    const links = this.#mapQuestionLinks(this.#boardFrame(), thread.id);
    const stamp = `${message.at}|${thread.messages.length}`;
    const key = this.#linksKey(links, stamp);
    if (this.#questionLinksForm === form && this.#questionLinksKey === key) return;
    this.#questionLinksForm = form;
    this.#questionLinksKey = key;
    const failure = form.applyQuestionLinks(links);
    if (failure !== undefined) {
      const noticeKey = `${key}\n${failure}`;
      if (this.#questionLinkNoticeKey !== noticeKey) {
        this.#questionLinkNoticeKey = noticeKey;
        this.#showNotice(failure, thread.id);
      }
    }
  }

  /** Ctrl-D or a top-edge discuss click: move the field's typed text into a new QUESTION thread. */
  #askField(info: AskInfo): void {
    if (this.#busy || !this.#formVisible || this.#form === undefined || this.#deps.openQuestion === undefined) return;
    if (this.#formMessage?.answered === true || this.#formAnswered === this.#formMessage) return;
    const thread = this.#thread();
    if (!thread) return;
    const result = this.#deps.openQuestion({
      parentId: thread.id,
      field: info.field,
      label: info.label,
      text: info.text,
      entered: info.entered,
    });
    if (!result.ok) {
      this.#showNotice(result.error, thread.id);
      this.#deps.host.requestRender();
      return;
    }
    this.#formAnswers.delete(thread.id);
    const links = this.#mapQuestionLinks(this.#deps.board(), thread.id);
    const form = this.#form;
    if (form !== undefined) {
      form.applyQuestionLinks(links);
      this.#questionLinksForm = form;
      this.#questionLinksKey = this.#linksKey(
        links,
        `${this.#formMessage?.at ?? 0}|${thread.messages.length}`,
      );
    }
    this.#select(result.id);
    this.#focus = "input";
    this.#notice = undefined;
    this.#deps.host.requestRender();
  }

  /** A lock placeholder click: reveal the linked QUESTION thread and focus its composer. */
  #openQuestion(questionId: string): void {
    const target = this.#deps.board().threads.get(questionId);
    if (target === undefined || target.kind !== "question") return;
    this.#select(questionId);
    this.#focus = "input";
    this.#notice = undefined;
    this.#deps.host.requestRender();
  }

  async #submitForm(data: HtmlFormData): Promise<void> {
    const threadId = this.#formThreadId;
    if (threadId === undefined || this.#busy) return;
    this.#flushDraft();
    const refocusForm = this.#focus === "form";
    this.#progress = "sending…";
    // The decision is submitted: take the form off screen now.
    this.#formVisible = false;
    if (refocusForm) this.#focus = "input";
    this.#deps.host.requestRender();
    try {
      const result = await this.#deps.sendForm(threadId, data);
      if (result.ok) {
        this.#leaveForm();
        // The answer is delivered: the thread's next form starts clean, and this
        // widget's answers must not be stashed back when its message is replaced.
        this.#formAnswered = this.#formMessage;
        this.#formAnswers.delete(threadId);
        // This thread's next form is this turn's answer; focus it when it lands.
        this.#autoFocusForm = true;
        this.#notice = undefined;
      } else {
        // Keep the form usable: the same answers come back with the error.
        this.#formVisible = this.#form !== undefined;
        if (refocusForm && this.#form !== undefined) this.#focus = "form";
        this.#showNotice(result.error, threadId);
      }
    } finally {
      this.#progress = undefined;
      this.#deps.host.requestRender();
    }
  }

  /** The live run, read per frame like `status()`/`stream()`; the extension owns its transitions. */
  #compactionRun(): CompactRun | undefined {
    return this.#deps.compactRun?.();
  }

  /** Whether an overlay (any run still painting) hides the composer and swallows input. */
  #compactionCovering(): boolean {
    return compactRunPainted(this.#compactionRun(), Date.now());
  }

  /** The Input pane's compaction overlay, or undefined while the composer keeps the pane. */
  #renderCompactOverlay(width: number, height: number): readonly string[] | undefined {
    const run = this.#compactionRun();
    const now = Date.now();
    // The same predicate as the input gates: a host auto-compaction covers Input too, and a settled
    // run paints nothing past its landing.
    if (run === undefined || !compactRunPainted(run, now)) return undefined;
    this.#selection = undefined;
    this.#selectionCandidate = undefined;
    const safeWidth = Math.max(1, width);
    const rows = Math.max(0, Math.floor(height));
    if (rows === 0) return [];
    let lines: string[];
    // The map keeps the pane through the sweep and its landing; the committed row in every thread
    // already carries the result, so only a failed run's error card replaces it.
    if (run.phase === "failed") {
      lines = this.#compactResultRows(run, safeWidth, rows);
    } else {
      // The key lives in Stream; the map keeps every row below the header.
      lines = [this.#compactHeader(run, safeWidth, now)];
      if (rows >= 2) lines.push(...this.#compactMapRows(run, safeWidth, rows - 1, now));
    }
    while (lines.length < rows) lines.push("");
    return lines.slice(0, rows);
  }

  #compactHeader(run: CompactRun, width: number, now: number): string {
    const map = run.map;
    const label =
      gradientWord(this.#deps.theme, "Compacting context", "accent", "border") ??
      this.#style("accent", "Compacting context");
    // The count follows the map the grid paints: the running clear schedule, then the committed
    // walk from the arrangement the grid reached to `after`, which the landing frame keeps.
    const used = compactDisplayUsed(run, now);
    const numbers =
      map === undefined || used === undefined
        ? ""
        : this.#style("dim", ` · ${formatTokenCount(used)} of ${formatTokenCount(map.window)}`);
    const left = ` ${label}${numbers}`;
    const right = this.#style("dim", `${queuedAge(now - run.startedAt)} `);
    const room = width - visibleWidth(left) - visibleWidth(right);
    return room < 1 ? truncateToWidth(left, width, Ellipsis.Omit) : `${left}${" ".repeat(room)}${right}`;
  }

  #compactMapRows(run: CompactRun, width: number, height: number, now: number): string[] {
    const map = run.map;
    const geometry = map === undefined ? undefined : compactMapGeometry(width, height);
    if (map === undefined || geometry === undefined) return this.#compactBandRows(width, height);
    const shimmer = this.#deps.shimmer?.();
    const progress = compactDeleteProgress(run, now);
    const landed = progress !== undefined && progress >= 1;
    // The running clears shrink the used run cell by cell; the settled sweep starts from the
    // arrangement they reached, and once it lands the map is the committed after arrangement, so no
    // removed cell pops back. Reduced motion paints the plain snapshot on the way, but its landing
    // frame is the same.
    const paintedMap = landed
      ? (compactLandedMap(run) ?? map)
      : shimmer === undefined
        ? map
        : run.phase === "running"
          ? (compactClearedMap(run, now) ?? map)
          : (compactSweptMap(run) ?? map);
    const cells = compactMapCells(paintedMap, geometry.columns, geometry.rows);
    // Only used cells animate: the scan and its comet travel the used run's own cells, never the
    // free/padding bins at the tail.
    const usedRank = new Map<number, number>();
    for (let index = 0; index < cells.length; index += 1) {
      if (cells[index]!.id !== "free") usedRank.set(index, usedRank.size);
    }
    const usedCount = usedRank.size;
    // A settled run's committed removal erases the tail of the used run; the leading cell flashes
    // strong while the rest of the span fades behind it. The landed frame has no sweep or scan left.
    const removal = landed || shimmer === undefined ? undefined : compactDeleteState(run, cells.length, now);
    const sweep = removal !== undefined && removal.gone < removal.span ? removal : undefined;
    const scan =
      landed || removal !== undefined || usedCount === 0 ? -1 : compactScanCell(now, run.startedAt, usedCount);
    const phase = ((now - run.startedAt) % COMPACT_SCAN_STEP_MS) / COMPACT_SCAN_STEP_MS;
    // While the host summarizes, the cells of the categories the real summarize set maps to carry a
    // strong base and one moving host-shimmer band; the phase is real, the map span is the model.
    const summarize = run.phase === "running" ? run.summarizing : undefined;
    const summarizedCells: number[] = [];
    if (summarize !== undefined && summarize.length > 0) {
      for (let index = 0; index < cells.length; index += 1) {
        const id = cells[index]!.id;
        if (id !== "free" && summarize.includes(id)) summarizedCells.push(index);
      }
    }
    // A wide pane makes the grid hundreds of cells; membership stays O(1) per cell.
    const summarized = new Set(summarizedCells);
    const shimmerBand =
      summarizedCells.length === 0
        ? -1
        : Math.floor((now - run.startedAt) / COMPACT_SCAN_STEP_MS) % summarizedCells.length;
    // A running map reveals one category at a time; hidden cells stay blank even under the scan band.
    const cascade = run.phase === "running" && shimmer !== undefined && sweep === undefined;
    const order = new Map<string, number>();
    if (cascade) {
      for (const segment of paintedMap.segments) {
        if (segment.id !== "free" && !order.has(segment.id)) order.set(segment.id, order.size);
      }
    }
    const grid: string[] = [];
    // A cleared or not-yet-revealed cell is padding: the same free glyph and dim paint, so the
    // block never opens a hole.
    const fillerPaint = this.#style(this.#compactColor("free"), this.#compactSymbol("free"));
    for (let row = 0; row < geometry.rows; row += 1) {
      const painted: string[] = [];
      for (let col = 0; col < geometry.columns; col += 1) {
        const index = row * geometry.columns + col;
        const cell = cells[index] ?? { id: "free", full: false };
        // Free-context bins (free space, auto-compact buffer, padding) never animate or shimmer.
        if (cell.id === "free") {
          painted.push(fillerPaint);
          continue;
        }
        const color = this.#compactColor(cell.id);
        const glyph = this.#compactSymbol(cell.id);
        const rank = usedRank.get(index) ?? usedCount;
        const gone = sweep !== undefined && index > sweep.to - sweep.gone && index <= sweep.to;
        const leading = sweep !== undefined && index === sweep.leading;
        const scanning =
          scan >= 0 && (rank - scan + usedCount) % usedCount < COMPACT_SCAN_CELLS;
        const isSummarized = summarized.has(index);
        const band = shimmer !== undefined && summarizedCells[shimmerBand] === index;
        // The comet trails behind the band only; the `-1` sentinel (sweep or landing) never reaches
        // the helper.
        const glow = scan >= 0 ? compactScanGlow(rank, scan, usedCount, phase) : 0;
        const hidden =
          cascade && now < run.startedAt + COMPACT_CASCADE_STEP_MS * (order.get(cell.id) ?? order.size);
        // Cells behind the leading erase cell fade out: one or two normal, the rest faint.
        const edge =
          sweep !== undefined && index >= sweep.from && index <= sweep.leading
            ? sweep.leading - index
            : undefined;
        painted.push(
          hidden || gone
            ? fillerPaint
            : leading
              ? this.#deps.theme.style(`strong ${color}`, glyph)
              : isSummarized
                ? band
                  ? shimmerText(glyph, now, shimmer, shimmerTiers(this.#deps.theme))
                  : this.#deps.theme.style(`strong ${color}`, glyph)
                : scanning
                  ? this.#deps.theme.style(`strong ${color}`, glyph)
                  : edge !== undefined
                    ? edge <= 2
                      ? this.#style(color, glyph)
                      : this.#deps.theme.style(`faint ${color}`, glyph)
                    : glow > 0.45
                      ? this.#style(color, glyph)
                      : glow > 0
                        ? this.#deps.theme.style(`faint ${color}`, glyph)
                        : cell.full
                          ? this.#style(color, glyph)
                          : this.#deps.theme.style(`faint ${color}`, glyph),
        );
      }
      const line = painted.join(geometry.gap);
      grid.push(`${" ".repeat(Math.max(0, Math.floor((width - visibleWidth(line)) / 2)))}${line}`);
    }
    const top = Math.max(0, Math.floor((height - geometry.rows) / 2));
    const bottom = Math.max(0, height - geometry.rows - top);
    return [
      ...Array.from({ length: top }, () => ""),
      ...grid,
      ...Array.from({ length: bottom }, () => ""),
    ];
  }

  /** No snapshot: one centered three-band bar from the status facts; no categories, no numbers. */
  #compactBandRows(width: number, height: number): string[] {
    const lines = Array.from({ length: height }, () => "");
    const bar = this.#compactBand(width);
    if (bar !== undefined) {
      lines[Math.floor(height / 2)] = `${" ".repeat(
        Math.max(0, Math.floor((width - visibleWidth(bar)) / 2)),
      )}${bar}`;
    }
    return lines;
  }

  #compactBand(width: number): string | undefined {
    const facts = this.#status();
    const used = facts.contextPercent;
    if (typeof used !== "number" || !Number.isFinite(used)) return undefined;
    const cells = Math.max(1, Math.min(40, width - 4));
    const usedPaint = `faint ${this.#compactColor("system-prompt")}`;
    const freePaint = `faint ${this.#compactColor("free")}`;
    const usedGlyph = this.#compactSymbol("system-prompt");
    const freeGlyph = this.#compactSymbol("free");
    let bar = "";
    for (let index = 0; index < cells; index += 1) {
      const percent = ((index + 0.5) / cells) * 100;
      if (percent <= used) bar += this.#deps.theme.style(usedPaint, usedGlyph);
      else bar += this.#deps.theme.style(freePaint, freeGlyph);
    }
    return bar;
  }

  /**
   * The category key, packed whole-entry by whole-entry into at most `budget` rows. Four tiers:
   * full labels + counts, short labels + counts, short names, then short names with one `+N more`
   * row.
   */
  #compactLegendRows(run: CompactRun, width: number, budget: number): string[] {
    const map = run.map;
    if (map === undefined || budget < 1) return [];
    const segments = map.segments.filter(segment => segment.tokens > 0);
    if (segments.length === 0) return [];
    const full = segments.map(
      segment =>
        `${this.#style(this.#compactColor(segment.id), `${this.#compactSymbol(segment.id)} ${segment.label}`)} ${this.#style("dim", formatTokenCount(segment.tokens))}`,
    );
    const short = segments.map(
      segment =>
        `${this.#style(this.#compactColor(segment.id), `${this.#compactSymbol(segment.id)} ${COMPACT_SHORT_LABEL[segment.id] ?? segment.label}`)} ${this.#style("dim", formatTokenCount(segment.tokens))}`,
    );
    const names = segments.map(
      segment =>
        this.#style(
          this.#compactColor(segment.id),
          `${this.#compactSymbol(segment.id)} ${COMPACT_SHORT_LABEL[segment.id] ?? segment.label}`,
        ),
    );
    const fullRows = this.#compactLegendPack(full, width);
    if (fullRows.length <= budget) return fullRows;
    const shortRows = this.#compactLegendPack(short, width);
    if (shortRows.length <= budget) return shortRows;
    const nameRows = this.#compactLegendPack(names, width);
    if (nameRows.length <= budget) return nameRows;
    const keep = Math.max(0, budget - 1);
    return [
      ...this.#compactLegendPack(names.slice(0, keep), width),
      ` ${this.#style("dim", `+${segments.length - keep} more`)}`,
    ].slice(0, budget);
  }

  /** Greedy whole-entry packing with one leading space and a dim ` · ` between entries. */
  #compactLegendPack(entries: readonly string[], width: number): string[] {
    const separator = this.#style("dim", " · ");
    const separatorWidth = visibleWidth(separator);
    const rows: string[] = [];
    let row = "";
    let rowWidth = 0;
    for (const entry of entries) {
      const entryWidth = visibleWidth(entry);
      if (row !== "" && 1 + rowWidth + separatorWidth + entryWidth <= width) {
        row += `${separator}${entry}`;
        rowWidth += separatorWidth + entryWidth;
        continue;
      }
      if (row !== "") {
        rows.push(` ${row}`);
        row = "";
        rowWidth = 0;
      }
      if (1 + entryWidth <= width) {
        row = entry;
        rowWidth = entryWidth;
        continue;
      }
      // Only an unknown, longer-than-the-pane label reaches here: split it rather than drop it.
      for (const piece of wrapTextWithAnsi(entry, Math.max(1, width - 1))) rows.push(` ${piece}`);
    }
    if (row !== "") rows.push(` ${row}`);
    return rows;
  }

  #compactSymbol(id: string): string {
    const symbol = COMPACT_PRESENTATION[id]?.symbol;
    const glyph = symbol === undefined ? "" : this.#deps.theme.symbols.symbol(symbol);
    return glyph || "·";
  }

  #compactColor(id: string): string {
    const color = COMPACT_PRESENTATION[id]?.color ?? "muted";
    return this.#deps.theme.has(color) ? color : "muted";
  }

  /** A failed run's centered error card: the one settled frame that replaces the map. */
  #compactResultRows(run: CompactRun, width: number, height: number): string[] {
    const error = (run.error ?? "").split("\n")[0]!;
    const content = [
      this.#style("error", "compaction failed"),
      ...(error === "" ? [] : [this.#style("dim", error)]),
    ].map(line => {
      const clipped = truncateToWidth(line, width, Ellipsis.Omit);
      return `${" ".repeat(Math.max(0, Math.floor((width - visibleWidth(clipped)) / 2)))}${clipped}`;
    });
    const lines = Array.from({ length: Math.max(0, Math.floor((height - content.length) / 2)) }, () => "");
    lines.push(...content);
    while (lines.length < height) lines.push("");
    return lines;
  }

  #move(delta: number): void {
    if (this.#focus === "threads") {
      this.#selectIndex(Math.max(0, this.#indexOfSelected()) + delta);
      return;
    }
    if (this.#focus === "stream") this.#streamView.scroll(delta);
    else this.#conversationView.scroll(delta);
    this.#deps.host.requestRender();
  }

  #threadsMouse(event: BoardMouseEvent, line: number, col: number, width: number): boolean {
    if (this.#newThread !== undefined) return true;
    if (event.wheel !== null) {
      this.#selectIndex(Math.max(0, this.#indexOfSelected()) + event.wheel);
      return true;
    }
    if (this.#scrollbarPress(this.#threadsView, event, line, col, width)) return true;
    if (!event.leftClick) return false;
    // A click anywhere in the pane focuses it; only a card under the pointer changes the selection.
    this.#focus = "threads";
    const threads = this.#threads();
    const offset = this.#threadsView.getScrollOffset();
    const index = cardIndexAt(line, offset);
    const cardRow = (offset + Math.max(0, line)) % 5;
    const ledgerHit =
      cardRow === 3
        ? this.#todoCardLedgerHits.find(
            hit => hit.card === index && col >= hit.start && col < hit.end,
          )
        : undefined;
    if (ledgerHit !== undefined) {
      this.#select(ledgerHit.threadId, false);
      this.#todoEditor.resetForSelection();
      this.#todoEditor.sync(this.#todoPhases());
      this.#todoEditor.showLedger();
      this.#focus = "conversation";
      this.#deps.host.requestRender();
      return true;
    }
    if (index >= 0 && index < threads.length) this.#select(threads[index]!.id);
    else this.#deps.host.requestRender();
    return true;
  }

  #scrollMouse(view: Viewport, event: BoardMouseEvent, line: number, col: number, width: number): boolean {
    if (event.wheel !== null) {
      view.scroll(event.wheel * 3);
      this.#deps.host.requestRender();
      return true;
    }
    // A running compaction's key owns the stream body's top rows; the bar's own rows sit below it.
    const offset = view === this.#streamView ? this.#streamLegendRows : 0;
    if (line < offset) return false;
    if (this.#scrollbarPress(view, event, line - offset, col, width)) return true;
    if (event.leftClick) {
      this.#focus = "stream";
      this.#deps.host.requestRender();
      return true;
    }
    return false;
  }

  #conversationMouse(event: BoardMouseEvent, line: number, col: number, width: number): boolean {
    if (this.#newThread !== undefined) return true;
    if (event.wheel !== null) {
      this.#conversationView.scroll(event.wheel * 3);
      this.#deps.host.requestRender();
      return true;
    }
    if (this.#scrollbarPress(this.#conversationView, event, line, col, width)) return true;
    if (event.leftClick) {
      this.#focus = "conversation";
      this.#deps.host.requestRender();
      return true;
    }
    return false;
  }

  /** A press on a viewport's scrollbar cell: the thumb grabs, the track pages by one screen. */
  #scrollbarPress(view: Viewport, event: BoardMouseEvent, line: number, col: number, width: number): boolean {
    if (!event.leftClick || col !== width - 1) return false;
    const hit = view.scrollbarHit(width, line);
    if (hit === undefined) return false;
    const thumb = view.scrollbarThumb(width)!;
    if (hit === "thumb") {
      // Board rows map to viewport rows through the pane top, so the grab survives leaving the pane.
      this.#scrollDrag = { view, width, grab: line - thumb.start, origin: event.row - line };
    } else {
      view.page(line < thumb.start ? -1 : 1);
      this.#deps.host.requestRender();
    }
    return true;
  }

  #oversightThread(): Thread | undefined {
    return this.#threads().find(thread => thread.kind === "oversight");
  }

  /** A thread's budget view once per frame; a TODO mirrors the permanent Oversight thread's view. */
  #budgetViewForId(id: string): ThreadBudgetView | undefined {
    if (this.#budgetViewFrame.has(id)) return this.#budgetViewFrame.get(id);
    let view = this.#deps.budget?.(id);
    if (view === undefined) {
      const thread = this.#threads().find(entry => entry.id === id);
      if (thread?.kind === "todo") {
        const oversight = this.#oversightThread();
        if (oversight !== undefined) view = this.#deps.budget?.(oversight.id);
      }
    }
    this.#budgetViewFrame.set(id, view);
    return view;
  }

  /** The budget event owner for a bar edit: TODO edits write the Oversight event. */
  #budgetTargetId(thread: Thread): string {
    if (thread.kind === "todo") return this.#oversightThread()?.id ?? thread.id;
    return thread.id;
  }

  /** The selected thread's budget view; mirrors and unset budgets synthesize a blank read. */
  #selectedBudget(): { thread: Thread; view: ThreadBudgetView } | undefined {
    const thread = this.#thread();
    if (thread === undefined) return undefined;
    const view = this.#budgetViewForId(thread.id);
    if (view !== undefined) return { thread, view };
    const spend = { tokens: 0, cost: 0 };
    return {
      thread,
      view: {
        caps: { tokens: null, cost: null, seconds: null },
        spend,
        wallclockMs: 0,
        state: budgetState(null, spend, 0),
      },
    };
  }

  #budgetEditable(thread: Thread): boolean {
    return thread.status === "open" && thread.kind !== "irc" && this.#deps.setBudget !== undefined;
  }

  #budgetDraftFor(caps: BudgetCaps, field: BudgetField): string {
    if (field === "tokens") return caps.tokens === null ? "" : String(caps.tokens);
    if (field === "cost") return caps.cost === null ? "" : String(caps.cost);
    return caps.seconds === null ? "" : `${caps.seconds}s`;
  }

  #budgetFieldValue(view: ThreadBudgetView, field: BudgetField): string {
    if (field === "tokens") {
      const cap = view.caps.tokens === null ? "∞" : formatBudgetTokens(view.caps.tokens);
      return `tokens ${formatBudgetTokens(view.spend.tokens)}/${cap}`;
    }
    if (field === "cost") {
      const cap = view.caps.cost === null ? "∞" : `$${view.caps.cost.toFixed(2)}`;
      return `cost $${view.spend.cost.toFixed(2)}/${cap}`;
    }
    const cap = view.caps.seconds === null ? "∞" : formatBudgetClock(view.caps.seconds * 1_000);
    return `time ${formatBudgetClock(view.wallclockMs)}/${cap}`;
  }

  /** The budget bar renderer; `#budgetFooter` wraps it with the rule row above. Records hit rectangles. */
  #budgetRow(width: number, height: number): string | undefined {
    if (height < 2) return undefined;
    const selected = this.#selectedBudget();
    if (selected === undefined) return undefined;
    const { thread, view } = selected;
    const editable = this.#budgetEditable(thread);
    const editing = this.#budgetEdit?.threadId === thread.id ? this.#budgetEdit : undefined;
    const prefixText = thread.kind === "oversight" || thread.kind === "todo" ? "budget session-wide" : "budget";
    const prefix = this.#style("muted", prefixText);
    const parts: string[] = [];
    const hits: Array<{ field: BudgetField; start: number; end: number }> = [];
    let col = visibleWidth(prefixText) + 2;
    const level: BudgetLevel = view.state.level;
    for (const field of BUDGET_FIELDS) {
      const label = BUDGET_FIELD_LABEL[field];
      const text =
        editing?.field === field
          ? `${label} ${editing.draft}`
          : this.#budgetFieldValue(view, field);
      const start = col;
      const end = col + visibleWidth(text);
      hits.push({ field, start, end });
      let tone: ThemeColor;
      if (editing?.field === field) tone = editing.error ? "error" : "accent";
      else if (!editable && editing === undefined) tone = "muted";
      else if (!editing && level === "exhausted") tone = "error";
      else if (!editing && level === "warn") tone = "warning";
      else tone = "muted";
      parts.push(this.#style(tone, text));
      col = end + 2;
    }
    const rendered = `${prefix}  ${parts.join("  ")}`;
    if (col - 2 > width) return truncateToWidth(rendered, width, Ellipsis.Omit);
    this.#budgetHits = hits;
    this.#budgetBarRow = height - 1;
    return rendered;
  }

  /**
   * Shared Input footer arithmetic: full body height plus footer row count in, content height and
   * optional blank spacer out. Height 1 has no footer; height 2 is composer + bar with no rule or
   * spacer; height 3 is composer + rule + bar; height 4+ adds a blank spacer when room allows.
   */
  #paneFooterLayout(height: number, footerRows: number): { contentHeight: number; spacer: boolean } {
    const spacer = footerRows > 0 && height - footerRows >= 2;
    return { contentHeight: Math.max(1, height - footerRows - (spacer ? 1 : 0)), spacer };
  }

  /** An inert full-width horizontal chrome rule for pane footers. */
  #chromeRule(width: number): string {
    return this.#style("borderMuted", this.#frameGlyphs().horizontal.repeat(Math.max(1, width)));
  }

  /** The budget footer: an inert full-width rule above the bar when the body is tall enough. */
  #budgetFooter(width: number, height: number): string[] | undefined {
    const bar = this.#budgetRow(width, height);
    if (bar === undefined) return undefined;
    if (height < 3) return [bar];
    return [this.#chromeRule(width), bar];
  }

  #budgetEditAt(
    threadId: string,
    caps: BudgetCaps,
    field: BudgetField,
    selectAll: boolean,
    error: boolean,
  ): { threadId: string; field: BudgetField; draft: string; selectAll: boolean; error: boolean } {
    return { threadId, field, draft: this.#budgetDraftFor(caps, field), selectAll, error };
  }

  #budgetClick(field: BudgetField): void {
    const selected = this.#selectedBudget();
    if (selected === undefined || !this.#budgetEditable(selected.thread)) return;
    if (this.#budgetEdit !== undefined && !this.#commitBudgetField()) return;
    const view = this.#budgetViewForId(selected.thread.id);
    if (view === undefined) return;
    this.#focus = "input";
    this.#budgetEdit = this.#budgetEditAt(selected.thread.id, view.caps, field, true, false);
    this.#deps.host.requestRender();
  }

  #commitBudgetField(): boolean {
    const edit = this.#budgetEdit;
    if (edit === undefined) return true;
    const view = this.#budgetViewForId(edit.threadId);
    const thread = this.#threads().find(entry => entry.id === edit.threadId);
    if (view === undefined || thread === undefined) {
      this.#budgetEdit = undefined;
      return true;
    }
    const parsed = parseBudgetField(edit.field, edit.draft);
    if (!parsed.ok) {
      this.#showNotice(parsed.error, edit.threadId);
      this.#budgetEdit = this.#budgetEditAt(edit.threadId, view.caps, edit.field, false, true);
      this.#deps.host.requestRender();
      return false;
    }
    const caps: BudgetCaps = { ...view.caps, [edit.field]: parsed.value };
    const changed =
      caps.tokens !== view.caps.tokens || caps.cost !== view.caps.cost || caps.seconds !== view.caps.seconds;
    if (changed) {
      if (this.#deps.setBudget === undefined) return false;
      const result = this.#deps.setBudget(
        this.#budgetTargetId(thread),
        caps.tokens === null && caps.cost === null && caps.seconds === null ? null : caps,
      );
      if (!result.ok) {
        this.#showNotice(result.error, edit.threadId);
        this.#budgetEdit = this.#budgetEditAt(edit.threadId, view.caps, edit.field, false, true);
        this.#deps.host.requestRender();
        return false;
      }
    }
    this.#budgetEdit = this.#budgetEditAt(edit.threadId, caps, edit.field, false, false);
    return true;
  }

  #moveBudgetField(field: BudgetField): void {
    const edit = this.#budgetEdit;
    if (edit === undefined) return;
    const view = this.#budgetViewForId(edit.threadId);
    if (view === undefined) {
      this.#budgetEdit = undefined;
      return;
    }
    this.#budgetEdit = this.#budgetEditAt(edit.threadId, view.caps, field, true, false);
    this.#deps.host.requestRender();
  }

  #blurBudget(): void {
    if (this.#budgetEdit === undefined) return;
    this.#commitBudgetField();
    this.#budgetEdit = undefined;
    this.#deps.host.requestRender();
  }

  #budgetKey(key: KeyEvent): boolean {
    const edit = this.#budgetEdit;
    if (edit === undefined) return false;
    if (key.id === "escape") {
      this.#budgetEdit = undefined;
      this.#focus = "input";
      this.#deps.host.requestRender();
      return true;
    }
    if (key.id === "enter") {
      if (!this.#commitBudgetField()) return true;
      if (edit.field === "seconds") {
        this.#budgetEdit = undefined;
        this.#focus = "input";
        this.#deps.host.requestRender();
      } else {
        const next = BUDGET_FIELDS[BUDGET_FIELDS.indexOf(edit.field) + 1]!;
        this.#moveBudgetField(next);
      }
      return true;
    }
    if (key.id === "tab" || key.id === "shift+tab" || key.id === "right" || key.id === "left") {
      const reverse = key.id === "shift+tab" || key.id === "left";
      if (!this.#commitBudgetField()) return true;
      const at = BUDGET_FIELDS.indexOf(edit.field);
      const next = BUDGET_FIELDS[(at + (reverse ? -1 : 1) + BUDGET_FIELDS.length) % BUDGET_FIELDS.length]!;
      this.#moveBudgetField(next);
      return true;
    }
    if (key.id === "backspace") {
      const draft = edit.selectAll ? "" : edit.draft.slice(0, -1);
      this.#budgetEdit = { ...edit, draft, selectAll: false, error: false };
      this.#deps.host.requestRender();
      return true;
    }
    if (key.text !== undefined && key.text !== "") {
      const allowed =
        edit.field === "tokens"
          ? /[0-9.km]/i
          : edit.field === "cost"
            ? /[0-9.$]/
            : /[0-9.:smh]/i;
      let typed = "";
      for (const char of key.text) if (allowed.test(char)) typed += char;
      if (typed === "") return true;
      const draft = `${edit.selectAll ? "" : edit.draft}${typed}`;
      this.#budgetEdit = { ...edit, draft, selectAll: false, error: false };
      this.#deps.host.requestRender();
      return true;
    }
    return true;
  }

  /** A card's tightest-measure meter from a shared budget/spend view; the cost slot keeps it. */
  #cardBudgetMeterFromView(view: ThreadBudgetView): string | undefined {
    if (view.state.tightest === null) return undefined;
    const measure = view.state.tightest;
    if (measure === "tokens") {
      const limit = view.caps.tokens === null ? 0 : view.caps.tokens;
      return `${formatBudgetTokens(view.spend.tokens)}/${formatBudgetTokens(limit)} tok`;
    }
    if (measure === "cost") {
      const limit = view.caps.cost === null ? 0 : view.caps.cost;
      return `$${view.spend.cost.toFixed(2)}/$${limit.toFixed(2)}`;
    }
    const limit = view.caps.seconds === null ? 0 : view.caps.seconds * 1_000;
    return `${formatBudgetClock(view.wallclockMs)}/${formatBudgetClock(limit)}`;
  }

  /** Plan-rooted QUESTION tree geometry for the ordered Threads list, computed before clipping. */
  #threadTree(threads: readonly Thread[]): Map<string, CardTree> {
    const byId = new Map(threads.map(thread => [thread.id, thread]));
    const children = new Map<string, Thread[]>();
    const rooted = (thread: Thread): boolean => {
      let current: Thread | undefined = thread;
      const seen = new Set<string>();
      while (current !== undefined && current.kind === "question") {
        if (seen.has(current.id)) return false;
        seen.add(current.id);
        const parentId: string | undefined = current.questionLink?.parentId;
        current = parentId === undefined ? undefined : byId.get(parentId);
        if (current === undefined || current.status !== "open") return false;
      }
      return current !== undefined && current.kind === "plan" && current.status === "open";
    };
    for (const thread of threads) {
      if (thread.kind !== "question" || !rooted(thread)) continue;
      const parentId = thread.questionLink?.parentId;
      if (parentId === undefined) continue;
      const list = children.get(parentId) ?? [];
      list.push(thread);
      children.set(parentId, list);
    }
    const info = new Map<string, CardTree>();
    const visit = (node: Thread, depth: number, continues: readonly boolean[]): void => {
      const kids = children.get(node.id) ?? [];
      info.set(node.id, { depth, hasChildren: kids.length > 0, continues });
      kids.forEach((child, index) => visit(child, depth + 1, [...continues, index < kids.length - 1]));
    };
    for (const thread of threads) {
      if (thread.kind === "plan" && thread.status === "open") visit(thread, 0, []);
    }
    return info;
  }

  /** Explicit threads-pane signature: every input the cards paint from, plus the 1s countdown bucket. */
  #threadsSignature(
    width: number,
    height: number,
    threads: readonly Thread[],
    tree: ReadonlyMap<string, CardTree>,
  ): string {
    const now = Date.now();
    const seen = this.#seenMap();
    const countdowns = this.#countdowns();
    const queued = this.#queuedCounts();
    const board = this.#boardFrame();
    const shimmerMode = this.#deps.shimmer?.();
    let liveCard = false;
    const parts: string[] = [
      `${width}x${height}`,
      this.focused ? "f" : "u",
      this.#focus,
      this.#selected ?? "",
      this.#sort,
      String(this.#deps.themeEpoch?.() ?? 0),
      String(Math.floor(now / 1_000)),
      String(this.#threadsView.getScrollOffset()),
      String(this.#deps.budgetEpoch?.() ?? 0),
      this.#todoPhasesFingerprint(),
      `${this.#todoEditor.mode}|${this.#todoEditor.view}`,
      this.#formVisible && this.#form !== undefined ? "form" : "",
    ];
    for (const thread of threads) {
      const last = thread.messages.at(-1);
      const budget = thread.budget;
      const spend = board.spend.get(thread.id);
      const mirrorVersion = thread.kind === "irc" ? this.#mirrorVersion(thread) : undefined;
      const activity = this.#threadActivityFor(thread, mirrorVersion);
      const delay = countdowns.get(thread.id);
      const wait = typeof delay === "number" && Number.isFinite(delay) ? nextUpdateLabel(delay) : "";
      const planStage = thread.planStage ?? "drafting";
      if (
        !liveCard &&
        ((thread.kind === "oversight" || thread.kind === "irc") && (activity ?? "").trim() !== "" ||
          (thread.kind === "plan" &&
            (planStage === "drafting" || (planStage === "approved" && (activity ?? "").trim() !== ""))))
      ) {
        liveCard = true;
      }
      parts.push(
        [
          thread.id,
          thread.kind,
          thread.status,
          thread.title,
          thread.createdAt,
          thread.planStage ?? "",
          thread.deadlineMuted === true ? "m" : "",
          thread.agentName ?? "",
          thread.agentType ?? "",
          thread.messages.length,
          last?.at ?? 0,
          last?.author ?? "",
          last?.text.length ?? 0,
          last !== undefined && last.text.length > 0 ? last.text.charCodeAt(0) : 0,
          last !== undefined && last.text.length > 0 ? last.text.charCodeAt(last.text.length - 1) : 0,
          last?.html?.length ?? 0,
          last?.choice ?? "",
          last?.label ?? "",
          last?.notice ?? "",
          last?.closeRequest === true ? "c" : "",
          last?.answered === true ? "a" : "",
          activeFormMessage(thread) === undefined ? "" : "form",
          budget === undefined ? "" : `${budget.tokens},${budget.cost},${budget.seconds}`,
          spend === undefined ? "" : `${spend.tokens},${spend.cost}`,
          queued.get(thread.id) ?? 0,
          this.#unread(thread, seen) ? "u" : "",
          activity ?? "",
          wait,
          cardTreeKey(tree.get(thread.id)),
        ].join(","),
      );
    }
    // A live card animates on the 66 ms shimmer cadence; quantize the key so typing inside one
    // tick still reuses the pane while each shimmer frame repaints.
    if (liveCard && shimmerMode !== undefined) parts.push(String(Math.floor(now / 66)));
    return parts.join("|");
  }

  #renderThreads(width: number, height: number): readonly string[] {
    // Reserve auto-scrollbar column so content never hits the viewport's truncation.
    const contentWidth = Math.max(1, width - 1);
    const threads = this.#threads();
    const tree = this.#threadTree(threads);
    const key = this.#threadsSignature(width, height, threads, tree);
    const cachedPane = this.#threadsPaneCache;
    if (cachedPane?.key === key) return cachedPane.rows;
    this.#threadsWidth = contentWidth;
    this.#todoCardLedgerHits = [];
    const lines: string[] = [];
    const now = Date.now();
    const threadsFocus = this.focused && this.#focus === "threads";
    const seen = this.#seenMap();
    const countdowns = this.#countdowns();
    const queued = this.#queuedCounts();
    const phases = this.#todoPhasesForFrame();
    const phasesKey = this.#todoPhasesFingerprint();
    const hasTodo = threads.some(thread => thread.kind === "todo");
    const todoSubjectText = hasTodo ? todoSubject(phases) : "";
    const todoSummary = hasTodo ? this.#todoCardSummary(phases) : [];
    const todoCard: TodoCardView | undefined = hasTodo
      ? { subject: todoSubjectText, summary: todoSummary, ledgerLink: true }
      : undefined;
    const todoStatus = hasTodo ? todoStatusText(phases) : undefined;
    const epoch = this.#deps.themeEpoch?.() ?? 0;
    const shimmerMode = this.#deps.shimmer?.();
    const shimmerBucket = shimmerMode === undefined ? "" : String(Math.floor(now / 66));
    const nextCardCache = new Map<string, { key: string; rows: string[] }>();
    threads.forEach((thread, card) => {
      const delay = countdowns.get(thread.id);
      const countdown = typeof delay === "number" && Number.isFinite(delay) ? nextUpdateLabel(delay) : "";
      const mirrorVersion = thread.kind === "irc" ? this.#mirrorVersion(thread) : undefined;
      const activity = this.#threadActivityFor(thread, mirrorVersion);
      // One budget/spend read per card: the meter and the cost slot share the same view.
      const budgetView = this.#budgetViewForId(thread.id);
      const budgetMeter = budgetView === undefined ? undefined : this.#cardBudgetMeterFromView(budgetView);
      const costText =
        budgetMeter !== undefined
          ? `${budgetMeter} `
          : threadCostText(
              budgetView === undefined
                ? this.#deps.threadCost?.(thread.id)
                : budgetView.spend.cost > 0
                  ? budgetView.spend.cost
                  : undefined,
              this.#deps.theme,
            );
      const threadTodo = thread.kind === "todo" ? todoCard : undefined;
      const status = threadStatus(
        thread,
        activity,
        queued.get(thread.id) ?? 0,
        thread.kind === "todo" ? todoStatus : undefined,
      );
      const unread = this.#unread(thread, seen);
      const last = thread.messages.at(-1);
      const cardTree = tree.get(thread.id);
      const cardKey = [
        contentWidth,
        thread.id === this.#selected ? "s" : "",
        threadsFocus ? "f" : "",
        epoch,
        stamp(last?.at ?? thread.createdAt, now),
        last === undefined
          ? ""
          : `${last.at}|${last.author}|${last.text.length}|${last.text.length > 0 ? last.text.charCodeAt(0) : 0}|${last.text.length > 0 ? last.text.charCodeAt(last.text.length - 1) : 0}|${last.html?.length ?? 0}|${last.choice ?? ""}|${last.label ?? ""}|${last.notice ?? ""}|${last.closeRequest === true ? 1 : 0}|${last.answered === true ? 1 : 0}`,
        thread.title,
        thread.status,
        thread.createdAt,
        thread.planStage ?? "",
        thread.agentName ?? "",
        thread.agentType ?? "",
        thread.messages.length,
        activeFormMessage(thread) === undefined ? "" : "af",
        costText,
        countdown,
        `${status.text}|${status.live ? 1 : 0}|${status.highlight === true ? 1 : 0}`,
        status.live ? shimmerBucket : "",
        unread ? "u" : "",
        activity ?? "",
        thread.kind === "todo" ? `${phasesKey}|${todoSubjectText}` : "",
        cardTreeKey(cardTree),
      ].join("\0");
      const cachedCard = this.#cardRowsCache.get(thread.id);
      const cardRows =
        cachedCard?.key === cardKey
          ? cachedCard.rows
          : cardLines(
              thread,
              thread.id === this.#selected,
              contentWidth,
              this.#style,
              now,
              costText,
              countdown,
              status,
              (full, text) => this.#workingText(full, text),
              this.#deps.theme,
              threadsFocus,
              unread,
              threadTodo,
              cardTree,
            );
      nextCardCache.set(thread.id, { key: cardKey, rows: cardRows });
      lines.push(...cardRows);
      if (threadTodo !== undefined) {
        const lastPlain = plainText(cardRows.at(-1) ?? "");
        const suffixAt = lastPlain.lastIndexOf(" · ledger");
        if (suffixAt >= 0) {
          const start = visibleWidth(lastPlain.slice(0, suffixAt));
          this.#todoCardLedgerHits.push({
            threadId: thread.id,
            card,
            start,
            end: start + visibleWidth(" · ledger"),
          });
        }
      }
      lines.push(
        cardTree === undefined
          ? ""
          : questionTreeBlankLine(cardTree, contentWidth, this.#style, this.#deps.theme),
      );
    });
    this.#cardRowsCache = nextCardCache;
    this.#threadsView.setHeight(height);
    this.#threadsView.setLines(lines);
    const rows = this.#threadsView.render(width);
    this.#threadsPaneCache = { key, rows };
    return rows;
  }

  /** The stream the pane shows: a selected IRC mirror's own worker feed, else the director's; one copy per frame. */
  #streamSnapshot(): StreamSnapshot {
    if (this.#streamCache !== undefined) return this.#streamCache;
    const thread = this.#thread();
    const snapshot =
      thread?.kind !== "irc" ? this.#deps.stream() : (this.#deps.ircStream?.(thread.id) ?? EMPTY_STREAM);
    this.#streamCache = snapshot;
    return snapshot;
  }

  #renderStream(width: number, height: number): readonly string[] {
    // The auto scrollbar owns the pane's last column; text stops one cell short so a blank cell separates them.
    const textWidth = Math.max(1, width - 2);
    const legend = this.#compactStreamLegend(textWidth, width, height);
    if (legend !== undefined) {
      // A covering compaction clears the Stream body before the key: no live feed leaks around it.
      const rows = Math.max(0, Math.floor(height));
      this.#streamLegendRows = rows;
      return Array.from({ length: rows }, (_, row) => legend[row] ?? "");
    }
    const thread = this.#thread();
    const snapshot = this.#streamSnapshot();
    const blocks = snapshot.blocks;
    const streamVersion =
      snapshot.version ??
      `${blocks.length}|${blocks.map(block => `${block.id}:${block.text.length}`).join(",")}|${snapshot.turn ?? ""}`;
    const run = this.#compactionRun();
    const contentKey = [
      width,
      height,
      thread?.kind === "irc" ? thread.id : "",
      String(this.#deps.themeEpoch?.() ?? 0),
      String(this.#deps.shimmer?.() ?? ""),
      String(streamVersion),
      snapshot.active ? "a" : "i",
      run === undefined ? "" : `${run.phase}|${run.startedAt}`,
    ].join("|");
    if (this.#streamViewKey !== contentKey) {
      this.#streamViewKey = contentKey;
      this.#streamView.setHeight(height);
      this.#streamView.setLines(
        streamLines(
          snapshot,
          textWidth,
          this.#style,
          (text, textStyle, block) =>
            block === undefined
              ? this.#markdownRows(text, textStyle, textWidth)
              : this.#streamBlockMarkdownRows(block, text, textStyle, textWidth),
          this.#deps.theme,
        ),
      );
    } else {
      this.#streamView.setHeight(height);
    }
    this.#streamLegendRows = 0;
    const key = `${contentKey}|${this.#streamView.getScrollOffset()}`;
    const cachedPane = this.#streamPaneCache;
    if (cachedPane?.key === key) {
      this.#streamLegendRows = cachedPane.legendRows;
      return cachedPane.rows;
    }
    const rows = this.#streamView.render(width);
    this.#streamPaneCache = { key, rows, legendRows: 0 };
    return rows;
  }

  /** Markdown rows for one stream block, keyed by the stable block object and its text. */
  #streamBlockMarkdownRows(
    block: { id: number; kind: string; text: string },
    text: string,
    textStyle: string | undefined,
    width: number,
  ): readonly string[] {
    const epoch = this.#deps.themeEpoch?.() ?? 0;
    const cached = this.#streamBlockRows.get(block);
    if (
      cached !== undefined &&
      cached.text === text &&
      cached.textStyle === textStyle &&
      cached.width === width &&
      cached.epoch === epoch
    ) {
      return cached.rows;
    }
    const rows = this.#markdown(text, Math.max(1, width), this.#deps.theme, textStyle);
    this.#streamBlockRows.set(block, { text, textStyle, width, epoch, rows });
    return rows;
  }

  /**
   * The category key for an active compaction, centered in the Stream body; undefined while the
   * feed owns the pane. The whole Stream body is cleared first, so no agent stream text leaks into
   * the key.
   */
  #compactStreamLegend(packWidth: number, centerWidth: number, height: number): string[] | undefined {
    const run = this.#compactionRun();
    if (run === undefined || run.phase === "failed" || !compactRunPainted(run, Date.now())) return undefined;
    const budget = Math.max(0, Math.floor(height));
    const rows = this.#compactLegendRows(run, packWidth, budget);
    const centered = rows.map(row => {
      // The pack adds a one-cell leading inset; center the visible content, not that inset.
      const content = row.startsWith(" ") ? row.slice(1) : row;
      const lead = Math.max(0, Math.floor((centerWidth - visibleWidth(content)) / 2));
      return `${" ".repeat(lead)}${content}`;
    });
    // The Pane appends one blank row below this body; center within the pane's visible body.
    const top = Math.max(0, Math.floor((budget + 1 - centered.length) / 2));
    return [...Array.from({ length: top }, () => ""), ...centered];
  }

  /** Markdown rows at a width, cached by content: a re-render never re-lexes a body. */
  #markdownRows(text: string, textStyle: string | undefined, width: number): readonly string[] {
    const key = `${width}\0${this.#deps.themeEpoch?.() ?? 0}\0${textStyle ?? ""}\0${text}`;
    const cached = this.#markdownCache.get(key);
    if (cached !== undefined) return cached;
    const rows = this.#markdown(text, Math.max(1, width), this.#deps.theme, textStyle);
    if (this.#markdownCache.size >= MARKDOWN_CACHE_LIMIT) this.#markdownCache.clear();
    this.#markdownCache.set(key, rows);
    return rows;
  }

  /** Held replies for one thread, filtered from the frame's queue snapshot once. */
  #pendingFor(threadId: string): readonly PendingReply[] {
    const cached = this.#pendingByThreadFrame.get(threadId);
    if (cached !== undefined) return cached;
    const all = (this.#pendingRepliesFrame ??= this.#deps.pendingReplies?.() ?? []);
    const mine = all.filter(row => row.threadId === threadId);
    this.#pendingByThreadFrame.set(threadId, mine);
    return mine;
  }

  #conversationBlocks(): ConversationBlockCache {
    const epoch = this.#deps.themeEpoch?.() ?? 0;
    if (epoch !== this.#conversationMessageEpoch) {
      this.#conversationMessageEpoch = epoch;
      this.#conversationMessageCache = new WeakMap();
    }
    return {
      message: (message, key, build) => {
        const cached = this.#conversationMessageCache.get(message);
        if (cached?.key === key) return cached.rows;
        const rows = build();
        this.#conversationMessageCache.set(message, { key, rows });
        return rows;
      },
      stripped: (message, text) => {
        const cached = this.#conversationStrippedCache.get(message);
        if (cached?.text === text) return cached.stripped;
        const stripped = sanitizeText(stripTodoMarkers(text));
        this.#conversationStrippedCache.set(message, { text, stripped });
        return stripped;
      },
    };
  }

  /** The selected thread's delivered rows, cached without the pending band on message/width/theme changes. */
  #conversationBase(width: number, thread: Thread): { key: string; lines: string[] } {
    const bodyWidth = Math.max(1, width - 3);
    const epoch = this.#deps.themeEpoch?.() ?? 0;
    const key = `${thread.id}|${turnStart(thread)}|${thread.messages.length}|${thread.messages.at(-1)?.at ?? thread.createdAt}|${width}|${epoch}`;
    const cache = this.#conversationCache;
    if (cache?.key === key && cache.epoch === epoch) return cache;
    const lines = conversationMessageLines(
      thread,
      width,
      this.#style,
      (text, textStyle) => this.#markdownRows(text, textStyle, bodyWidth),
      Date.now(),
      this.#deps.theme,
      this.#conversationBlocks(),
    );
    this.#conversationCache = { key, epoch, lines };
    return this.#conversationCache;
  }

  /** The pending band rows, rebuilt only when its rows or one-second age bucket change. */
  #conversationPending(width: number, mine: readonly PendingReply[]): { key: string; lines: string[] } {
    if (mine.length === 0) return { key: "", lines: [] };
    const now = Date.now();
    const key = `${width}|${Math.floor(now / 1_000)}|${mine.map(row => `${row.queuedAt}:${row.text.length}:${row.data ? 1 : 0}:${row.notice ?? ""}:${row.text}`).join("|")}`;
    const cache = this.#conversationPendingCache;
    if (cache?.key === key) return cache;
    const bodyWidth = Math.max(1, width - 3);
    const lines = conversationPendingLines(
      mine,
      width,
      this.#style,
      (text, textStyle) => this.#markdownRows(text, textStyle, bodyWidth),
      now,
      this.#deps.theme,
    );
    this.#conversationPendingCache = { key, lines };
    return this.#conversationPendingCache;
  }

  /** Combined conversation rows, reusing the cached array when neither the base nor the pending band moved. */
  #conversationBody(
    width: number,
    thread: Thread,
  ): { key: string; lines: string[] } {
    const base = this.#conversationBase(width, thread);
    const pending = this.#conversationPending(width, this.#pendingFor(thread.id));
    const key = `${base.key}||${pending.key}`;
    const cache = this.#conversationBodyCache;
    if (cache?.key === key) return cache;
    const lines = pending.lines.length === 0 ? base.lines : [...base.lines, ...pending.lines];
    this.#conversationBodyCache = { key, lines };
    return this.#conversationBodyCache;
  }

  /** Show a runtime notice at its thread's conversation tail; it is never persisted. */
  showNotice(text: string, threadId: string | undefined = this.#selected): void {
    this.#showNotice(text, threadId);
    this.#deps.host.requestRender();
  }

  /** Show a runtime notice at its thread's conversation tail; it is never persisted. */
  #showNotice(text: string, threadId: string | undefined): void {
    this.#notice = { text, threadId };
    this.#pendingScroll = "bottom";
  }

  /** The selected thread's runtime notice row, drawn after the cached body so the cache stays pure. */
  #noticeLines(width: number): string[] {
    const notice = this.#notice;
    if (!notice || notice.threadId !== this.#selected) return [];
    const theme = this.#deps.theme;
    const glyph = theme.symbols.symbol("status.info");
    const rule = theme.symbols.box.horizontal;
    return ["", ...noticeRow(notice.text, width, this.#style, glyph, rule, "error")];
  }

  #markPlanRevealed(threadId: string, index: number): void {
    const mark = this.#deps.markPlanRevealed;
    if (mark !== undefined) mark(threadId, index);
    else this.#planRevealed.set(threadId, index);
  }

  /**
   * The Conversation row of a plan review shown for the first time on this view: a proposal that
   * landed while its thread was selected, while another thread was selected, or before the board
   * opened all open at the plan's first row. Once shown, only a newer proposal re-anchors; a
   * switch back baselines at the newest row and later replies follow the tail-distance rule.
   */
  #planAnchor(thread: Thread | undefined, width: number, bodyRows: number): number | undefined {
    if (!thread || thread.kind !== "plan") return undefined;
    let index = -1;
    for (let at = thread.messages.length - 1; at >= 0; at -= 1) {
      const message = thread.messages[at]!;
      if (message.author === "director" && message.choice === "plan") {
        index = at;
        break;
      }
    }
    const seen = (this.#deps.planRevealed?.() ?? this.#planRevealed).get(thread.id);
    if (seen === undefined) {
      // No review yet still records the baseline so the first proposal anchors when it lands.
      if (index < 0) this.#markPlanRevealed(thread.id, -1);
      else this.#markPlanRevealed(thread.id, index);
    } else if (index > seen) {
      this.#markPlanRevealed(thread.id, index);
    } else return undefined;
    if (index < 0) return undefined;
    // Rows concatenate per message, so the tail's own row count gives the message's first row.
    const rows = conversationLines(
      { ...thread, messages: thread.messages.slice(index) },
      width,
      this.#style,
      (text, textStyle) => this.#markdownRows(text, textStyle, Math.max(1, width - 3)),
      Date.now(),
      this.#deps.theme,
      this.#pendingFor(thread.id),
    );
    return Math.max(0, bodyRows - rows.length);
  }

  /** Format one ledger row: `12:04 ✓ Fix parser · Director (todo start)` or an operator task budget. */
  #todoLedgerLine(entry: TodoLedgerEntry, width: number): string {
    const date = new Date(entry.at);
    const clock = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
    const budgetText = (): string => {
      if (entry.budget === null || entry.budget === undefined) return "cleared";
      const parts: string[] = [];
      if (entry.budget.tokens !== null) parts.push(`${formatBudgetTokens(entry.budget.tokens)} tok`);
      if (entry.budget.cost !== null) parts.push(`$${entry.budget.cost.toFixed(2)}`);
      if (entry.budget.seconds !== null) parts.push(formatBudgetClock(entry.budget.seconds * 1_000));
      return parts.join(" / ");
    };
    let glyph = "·";
    let glyphColor: ThemeColor = "muted";
    let text = "";
    switch (entry.kind) {
      case "created":
        glyph = "+";
        glyphColor = "success";
        text = entry.task ?? entry.phase ?? "";
        break;
      case "started":
        glyph = "▣";
        glyphColor = "accent";
        text = entry.task ?? entry.phase ?? "";
        break;
      case "completed":
        glyph = "✓";
        glyphColor = "success";
        text = entry.task ?? entry.phase ?? "";
        break;
      case "dropped":
        glyph = "⊘";
        glyphColor = "dim";
        text = entry.task ?? entry.phase ?? "";
        break;
      case "reopened":
        glyph = "↺";
        glyphColor = "warning";
        text = entry.task ?? entry.phase ?? "";
        break;
      case "removed":
        glyph = "−";
        glyphColor = "error";
        text = entry.task ?? entry.phase ?? "";
        break;
      case "renamed":
        glyph = "✎";
        text = `${entry.previous ?? ""} → ${entry.task ?? entry.phase ?? ""}`;
        break;
      case "moved":
      case "reordered":
        glyph = "↕";
        text = `${entry.task ?? ""}${entry.phase !== undefined && entry.fromPhase !== undefined && entry.phase !== entry.fromPhase ? ` → ${entry.phase}` : ""}`;
        break;
      case "phase-added":
        glyph = "+";
        glyphColor = "success";
        text = `Phase ${entry.phase ?? ""}`;
        break;
      case "phase-renamed":
        glyph = "✎";
        text = `Phase ${entry.previous ?? ""} → ${entry.phase ?? ""}`;
        break;
      case "phase-removed":
        glyph = "−";
        glyphColor = "error";
        text = `Phase ${entry.phase ?? ""}`;
        break;
      case "task-budget":
        glyph = "▤";
        glyphColor = "warning";
        text = `${entry.tag ?? ""}: ${budgetText()}`;
        break;
    }
    const actor =
      entry.kind === "task-budget"
        ? "Operator (task budget)"
        : entry.actor === "director-tool"
          ? `Director (todo ${entry.op ?? entry.kind})`
          : entry.actor === "operator-editor"
            ? "Operator"
            : entry.actor === "operator-command"
              ? "Operator"
              : entry.actor === "operator-retention"
                ? "Operator (retention)"
                : entry.actor === "prose"
                  ? "Director (prose)"
                  : "Operator";
    const line = `${this.#style("dim", clock)} ${this.#style(glyphColor, glyph)} ${text} ${this.#style("dim", `· ${actor}`)}`;
    return truncateToWidth(line, Math.max(1, width));
  }

  /** Ledger rows in display order, cached by the stable ledger array, width, and theme epoch. */
  #todoLedgerLinesFor(
    entries: readonly TodoLedgerEntry[],
    width: number,
    epoch: number,
  ): string[] {
    const cached = this.#todoLedgerLines;
    if (cached !== undefined && cached.entries === entries && cached.width === width && cached.epoch === epoch) {
      return cached.lines;
    }
    const sorted = [...entries].sort((a, b) => b.at - a.at);
    const lines = sorted.map(entry => this.#todoLedgerLine(entry, width));
    this.#todoLedgerLines = { entries, width, epoch, lines };
    return lines;
  }

  /** The TODO pane's painted key hints; task actions are inert in the ledger view. */
  #todoHintSpecs(): HintSpec[] {
    const ledger = this.#todoEditor.view === "ledger";
    return [
      {
        id: "view",
        keys: [hintKey("l", "l")],
        label: ledger ? "list" : "ledger",
        enabled: true,
      },
      { id: "messages", keys: [hintKey("c", "c")], label: "messages", enabled: true },
      {
        id: "move",
        keys: [hintKey("↑", "up"), hintKey("↓", "down")],
        label: "move",
        keySeparator: "",
        enabled: true,
      },
      { id: "done", keys: [hintKey("space", "space")], label: "done", enabled: !ledger },
      { id: "start", keys: [hintKey("s", "s")], label: "start", enabled: !ledger },
      { id: "drop", keys: [hintKey("x", "x")], label: "drop", enabled: !ledger },
      { id: "add", keys: [hintKey("a", "a")], label: "add", enabled: !ledger },
      { id: "phase", keys: [hintKey("n", "n")], label: "phase", enabled: !ledger },
      { id: "rename", keys: [hintKey("r", "r")], label: "rename", enabled: !ledger },
      { id: "delete", keys: [hintKey("del", "delete")], label: "delete", enabled: !ledger },
      { id: "budget", keys: [hintKey("b", "b")], label: "budget", enabled: !ledger },
      { id: "undo", keys: [hintKey("u", "u")], label: "undo", enabled: !ledger },
      {
        id: "reorder",
        keys: [hintKey("C+↑", "ctrl+up"), hintKey("↓", "ctrl+down")],
        label: "reorder",
        enabled: true,
      },
      {
        id: "reorder-shift",
        keys: [hintKey("C+shift+↑", "ctrl+shift+up"), hintKey("↓", "ctrl+shift+down")],
        label: "",
        enabled: true,
      },
      { id: "drag", keys: [], label: "drag task", enabled: false },
    ];
  }

  /** TODO checklist/ledger pane: header, rows with status glyphs and meters, viewport scrolling. */
  #renderTodoPane(width: number, height: number): readonly string[] {
    const contentWidth = Math.max(1, width - 1);
    const phases = this.#todoPhasesForFrame();
    const editor = this.#todoEditor;
    const view = editor.view;
    const epoch = this.#deps.themeEpoch?.() ?? 0;
    const rawLedger = this.#deps.todoLedger?.();
    const notice = this.#notice !== undefined && this.#notice.threadId === this.#selected ? this.#notice.text : "";
    const thread = this.#thread();
    const seen = this.#deps.seenCounts?.();
    const seenCount = thread === undefined ? "" : String(seen?.get(thread.id) ?? "");
    const unreadDirector = thread !== undefined && this.#todoUnreadDirector(thread, seen);
    const viewLabel = view === "ledger" ? "list" : "ledger";
    const hintLayout = layoutHints(
      this.#todoHintSpecs(),
      Math.max(1, width),
      "wrap",
      this.#style("muted", " · "),
      text => this.#style("muted", text),
    );
    const wrappedHints = hintLayout.rows;
    const footerRows = 1 + wrappedHints.length;
    const { contentHeight: viewportHeight, spacer } = this.#paneFooterLayout(height, footerRows);
    const footerSignature = `${footerRows}:${spacer ? 1 : 0}:${wrappedHints.join("\n")}`;
    const baseKey = [
      width,
      height,
      epoch,
      this.#todoPhasesFingerprint(),
      view,
      footerSignature,
      unreadDirector ? "unread" : "",
      seenCount,
      editor.rowIndex(),
      editor.drag === undefined
        ? ""
        : `${editor.drag.content}|${editor.drag.target?.phase ?? ""}|${editor.drag.target?.index ?? -1}`,
      rawLedger === undefined ? "" : `${rawLedger.length}:${rawLedger.at(-1)?.at ?? 0}:${rawLedger.at(-1)?.kind ?? ""}`,
      String(this.#deps.budgetEpoch?.() ?? 0),
      notice,
    ].join("|");
    const pendingBefore = this.#pendingScroll === undefined ? "" : String(this.#pendingScroll);
    const cacheKey = `${baseKey}|${this.#conversationView.getScrollOffset()}|${pendingBefore}`;
    const cachedPane = this.#todoPaneCache;
    if (cachedPane?.key === cacheKey) {
      this.#todoPaneHeight = cachedPane.paneHeight;
      this.#todoRowHits = cachedPane.rowHits.map(hit => ({ ...hit }));
      this.#todoHeaderHit = cachedPane.headerHit === undefined ? undefined : { ...cachedPane.headerHit };
      this.#todoHintRects = cachedPane.hintRects.map(rect => ({ ...rect }));
      this.#conversationView.setHeight(cachedPane.paneHeight);
      return cachedPane.rows;
    }
    this.#todoPaneHeight = Math.max(1, viewportHeight);
    this.#todoRowHits = [];
    this.#todoHeaderHit = undefined;
    this.#todoHintRects = [];
    const headerText = todoHeaderText(phases);
    const leftPlain = `TODO · ${headerText}`;
    const leftPainted = `${this.#style("accent", "TODO")}${this.#style("muted", ` · ${headerText}`)}`;
    const rightPainted = this.#style("dim", viewLabel);
    const room = contentWidth - visibleWidth(leftPlain) - visibleWidth(viewLabel);
    const lines: string[] = [];
    if (room >= 1) {
      lines.push(`${leftPainted}${" ".repeat(room)}${rightPainted}`);
      this.#todoHeaderHit = {
        line: 0,
        start: contentWidth - visibleWidth(viewLabel),
        end: contentWidth,
      };
    } else {
      lines.push(truncateToWidth(leftPainted, contentWidth));
    }
    if (unreadDirector) {
      lines.push(truncateToWidth(this.#style("warning", "new message from Director · c to read"), contentWidth));
    }
    if (view === "ledger") {
      const entries = rawLedger ?? [];
      if (entries.length === 0) lines.push(this.#style("muted", "No changes recorded yet."));
      else lines.push(...this.#todoLedgerLinesFor(entries, contentWidth, epoch));
    } else {
      const rows = editor.rows();
      if (rows.length === 0) {
        lines.push(this.#style("muted", "No tasks yet; press a to add one."));
      }
      const drag = editor.drag;
      for (const row of rows) {
        const line = lines.length;
        if (row.kind === "phase") {
          const phase = phases.find(item => item.name === row.name);
          const taskCount = phase?.tasks.length ?? 0;
          const bar = drag?.target !== undefined && drag.target.phase === row.name && drag.target.index >= taskCount;
          const prefix = bar ? this.#style("accent", "┃ ") : row.selected ? this.#style("accent", "▌ ") : "  ";
          const glyph = this.#style(row.selected ? "accent" : "muted", "▸");
          const text = this.#style(row.selected ? "text" : "muted", `${row.name} (${row.done}/${row.total})`);
          lines.push(truncateToWidth(`${prefix}${glyph} ${text}`, contentWidth));
          this.#todoRowHits.push({
            line,
            kind: "phase",
            phase: row.name,
            index: row.index,
          });
          continue;
        }
        const bar = drag?.target !== undefined && drag.target.phase === row.phase && drag.target.index === row.index;
        const prefix = bar ? this.#style("accent", "┃ ") : row.selected ? this.#style("accent", "▌ ") : "  ";
        const glyph = todoStatusGlyph(row.status);
        const glyphColor: ThemeColor =
          row.status === "completed"
            ? "success"
            : row.status === "in_progress"
              ? "accent"
              : row.status === "abandoned"
                ? "dim"
                : "muted";
        const meter = this.#todoTaskMeter(row.tag);
        const meterText = meter?.text ?? "";
        const meterWidth = meter === undefined ? 0 : visibleWidth(meterText) + 1;
        const contentRoom = Math.max(1, contentWidth - 6 - meterWidth);
        const content = truncateToWidth(row.content, contentRoom);
        const contentPainted = row.selected ? this.#style("text", content) : content;
        let rendered = `${prefix}  ${this.#style(glyphColor, glyph)} ${contentPainted}`;
        let meterStart: number | undefined;
        let meterEnd: number | undefined;
        if (meter !== undefined) {
          const gap = Math.max(1, contentWidth - visibleWidth(rendered) - visibleWidth(meterText));
          const target = contentWidth - visibleWidth(meterText);
          rendered += " ".repeat(gap);
          meterStart = target;
          meterEnd = target + visibleWidth(meterText);
          rendered += this.#style(meter.level === "exhausted" ? "error" : meter.level === "warn" ? "warning" : "muted", meterText);
        }
        lines.push(truncateToWidth(rendered, contentWidth));
        this.#todoRowHits.push({
          line,
          kind: "task",
          phase: row.phase,
          index: row.index,
          content: row.content,
          glyphStart: 4,
          glyphEnd: 5,
          ...(meterStart === undefined ? {} : { meterStart, meterEnd }),
        });
      }
    }
    if (this.#notice !== undefined && this.#notice.threadId === this.#selected) {
      lines.push(...this.#noticeLines(contentWidth));
    }
    this.#conversationView.setHeight(viewportHeight);
    this.#conversationView.setLines(lines);
    const pending = this.#pendingScroll;
    this.#pendingScroll = undefined;
    if (view === "list") {
      const selectedRow = editor.rowIndex();
      if (selectedRow >= 0) {
        const target = 1 + (unreadDirector ? 1 : 0) + selectedRow;
        const offset = this.#conversationView.getScrollOffset();
        if (target < offset) this.#conversationView.setScrollOffset(target);
        else if (target >= offset + viewportHeight) {
          this.#conversationView.setScrollOffset(target - viewportHeight + 1);
        }
      }
      if (pending === "bottom") this.#conversationView.scrollToBottom();
      else if (typeof pending === "number") this.#conversationView.setScrollOffset(pending);
    } else if (pending === "bottom") {
      this.#conversationView.scrollToBottom();
    } else if (typeof pending === "number") {
      this.#conversationView.setScrollOffset(pending);
    }
    const footerLines: string[] = [this.#chromeRule(width), ...wrappedHints];
    const rows = this.#fitPaneRows(this.#conversationView.render(width), height, footerLines).slice(0, height);
    const footerOffset = viewportHeight + (spacer ? 1 : 0) + 1;
    const hintRects: HintRect[] = [];
    for (const rect of hintLayout.rects) {
      const line = footerOffset + rect.line;
      if (line < rows.length) hintRects.push({ ...rect, line });
    }
    this.#todoHintRects = hintRects;
    this.#todoPaneCache = {
      key: `${baseKey}|${this.#conversationView.getScrollOffset()}|`,
      rows,
      rowHits: this.#todoRowHits.map(hit => ({ ...hit })),
      headerHit: this.#todoHeaderHit === undefined ? undefined : { ...this.#todoHeaderHit },
      hintRects: hintRects.map(rect => ({ ...rect })),
      paneHeight: this.#todoPaneHeight,
    };
    return rows;
  }

  /**
   * Fit content into the full body height: clip and pad to `contentHeight`, push the optional blank
   * spacer, then append the footer rows (rule and bar) in order. Returns exactly `height` rows.
   */
  #fitPaneRows(rows: readonly string[], height: number, footer: readonly string[] | undefined): readonly string[] {
    const { contentHeight, spacer } = this.#paneFooterLayout(height, footer?.length ?? 0);
    const fitted = rows.slice(0, contentHeight);
    while (fitted.length < contentHeight) fitted.push("");
    if (spacer) fitted.push("");
    if (footer !== undefined) fitted.push(...footer);
    return fitted;
  }

  /** The active TODO prompt's painted key hints. */
  #todoPromptHintSpecs(): HintSpec[] {
    const prompt = this.#todoEditor.prompt;
    if (prompt !== undefined) {
      const action = prompt.kind === "confirm-delete" ? "confirm" : prompt.kind === "add" ? "add" : "save";
      return [
        {
          id: "confirm",
          keys: [hintKey("Enter", "enter")],
          label: `to ${action}`,
          enabled: true,
        },
        { id: "cancel", keys: [hintKey("Esc", "escape")], label: "to cancel", enabled: true },
      ];
    }
    if (this.#todoEditor.budgetPrompt !== undefined) {
      return [
        { id: "next", keys: [hintKey("tab", "tab")], label: "next", enabled: true },
        { id: "save", keys: [hintKey("enter", "enter")], label: "save", enabled: true },
        { id: "cancel", keys: [hintKey("esc", "escape")], label: "cancel", enabled: true },
      ];
    }
    return [];
  }

  /** Append one wrapped hint run to the prompt rows and record its Input-body rects. */
  #pushPromptHints(rows: string[], width: number, rects: HintRect[]): void {
    const layout = layoutHints(
      this.#todoPromptHintSpecs(),
      Math.max(1, width),
      "wrap",
      this.#style("muted", " · "),
      text => this.#style("muted", text),
    );
    const base = rows.length;
    rows.push(...layout.rows);
    for (const rect of layout.rects) rects.push({ ...rect, line: base + rect.line });
  }

  /** TODO prompt Input body: labeled prompts and the budget three-field form. */
  #renderTodoPrompt(width: number, height: number): readonly string[] {
    const footer = this.#budgetFooter(width, height);
    const rows: string[] = [];
    const rects: HintRect[] = [];
    const prompt = this.#todoEditor.prompt;
    const budget = this.#todoEditor.budgetPrompt;
    if (prompt !== undefined) {
      if (prompt.kind === "confirm-delete") {
        rows.push(truncateToWidth(this.#style("warning", prompt.label), width));
        this.#pushPromptHints(rows, width, rects);
      } else {
        rows.push(truncateToWidth(this.#style("muted", prompt.label), width));
        const painted = this.#todoPromptEditor.render(width, this.#paint);
        for (const row of painted) rows.push(row);
        this.#pushPromptHints(rows, width, rects);
      }
    } else if (budget !== undefined) {
      rows.push(truncateToWidth(this.#style("accent", `Task budget: ${budget.task}`), width));
      const summary = `tokens ${budget.values.tokens || "—"}  cost ${budget.values.cost || "—"}  time ${budget.values.seconds || "—"}`;
      rows.push(truncateToWidth(this.#style("dim", summary), width));
      const fieldLabel = budget.field === "seconds" ? "time" : budget.field;
      const label = `${fieldLabel}:`;
      const editorWidth = Math.max(1, width - visibleWidth(label) - 1);
      const editorRow = this.#todoBudgetEditor.render(editorWidth, this.#paint)[0] ?? "";
      rows.push(truncateToWidth(`${this.#style("accent", label)} ${editorRow}`, width));
      if (budget.error !== undefined) rows.push(truncateToWidth(this.#style("error", budget.error), width));
      this.#pushPromptHints(rows, width, rects);
    }
    const { contentHeight } = this.#paneFooterLayout(height, footer?.length ?? 0);
    this.#todoPromptHintRects = rects.filter(rect => rect.line < contentHeight);
    return this.#fitPaneRows(rows, height, footer);
  }

  #renderConversation(width: number, height: number): readonly string[] {
    // The always-on scrollbar owns the pane's last column; the Markdown body spans the rest minus its
    // 2-space indent and one blank cell before the bar.
    const contentWidth = Math.max(1, width - 1);
    this.#conversationHeight = Math.max(1, height);
    this.#setConversationSize(Math.max(1, contentWidth - 3), Math.max(1, height));
    const thread = this.#thread();
    if (thread !== undefined && this.#todoEditorActive()) {
      // The TODO pane reuses this viewport, so its lines no longer match the cached conversation key.
      this.#conversationViewKey = undefined;
      return this.#renderTodoPane(width, height);
    }
    this.#todoHintRects = [];
    this.#conversationView.setHeight(height);
    const epoch = this.#deps.themeEpoch?.() ?? 0;
    const notice = this.#notice;
    const noticeActive = notice !== undefined && notice.threadId === this.#selected;
    const noticeKey = noticeActive ? notice.text : "";
    let anchor: number | undefined;
    let viewKey: string;
    let bodyLines: readonly string[] | undefined;
    if (thread === undefined) {
      viewKey = `none|${noticeKey}`;
    } else {
      const base = this.#conversationBase(contentWidth, thread);
      const body = this.#conversationBody(contentWidth, thread);
      bodyLines = body.lines;
      viewKey = `${body.key}|${noticeKey}`;
      if (thread.kind === "plan" && this.#planAnchorKey !== base.key) {
        this.#planAnchorKey = base.key;
        anchor = this.#planAnchor(thread, contentWidth, body.lines.length);
      }
    }
    if (this.#conversationViewKey !== viewKey) {
      this.#conversationViewKey = viewKey;
      const noticeLines = this.#noticeLines(contentWidth);
      if (thread === undefined) {
        const empty = this.#style("muted", " no open threads");
        this.#conversationView.setLines([empty, ...noticeLines]);
      } else {
        const lines = bodyLines!;
        this.#conversationView.setLines(noticeLines.length === 0 ? [...lines] : [...lines, ...noticeLines]);
      }
    }
    const pending = anchor ?? this.#pendingScroll;
    this.#pendingScroll = undefined;
    if (pending === "bottom") this.#conversationView.scrollToBottom();
    else if (pending !== undefined) this.#conversationView.setScrollOffset(pending);
    const paneKey = `${viewKey}|${width}|${height}|${epoch}|${this.#conversationView.getScrollOffset()}`;
    const cachedPane = this.#conversationPaneCache;
    if (cachedPane?.key === paneKey) return cachedPane.rows;
    const rows = this.#conversationView.render(width);
    this.#conversationPaneCache = { key: paneKey, rows };
    return rows;
  }

  #setConversationSize(width: number, height: number): void {
    if (this.#conversationSize?.width === width && this.#conversationSize.height === height) return;
    this.#conversationSize = { width, height };
    this.#deps.onConversationSizeChange?.(this.#conversationSize);
  }

  /** A mirror's own model and context facts; path, git and session name stay session's. */
  #stripFacts(): BoardStatusFacts {
    const session = this.#status();
    const thread = this.#thread();
    if (thread?.kind !== "irc") return session;
    const own = this.#factsForFrame(thread.id);
    // A worker whose handle is gone must not impersonate the director: identity facts stay, the
    // model and everything derived from its context read as unknown.
    if (!own) {
      return {
        ...session,
        model: undefined,
        thinkingLevel: undefined,
        contextPercent: undefined,
        contextTokens: undefined,
        contextWindow: undefined,
        compactionPercent: undefined,
        speculationPercent: undefined,
        compactionCount: undefined,
        pendingCompaction: undefined,
        speculationState: undefined,
      };
    }
    return {
      ...session,
      model: own.model,
      thinkingLevel: own.thinkingLevel,
      advisor: own.advisor,
      contextPercent: own.contextPercent,
      contextTokens: own.contextTokens,
      contextWindow: own.contextWindow,
      compactionPercent: own.compactionPercent,
      speculationPercent: own.speculationPercent,
      compactionCount: own.compactionCount,
      pendingCompaction: own.pendingCompaction,
      speculationState: own.speculationState,
    };
  }

  #streamStrip(width: number): string {
    const thread = this.#thread();
    const glyphs = this.#frameGlyphs();
    const snapshot = this.#streamSnapshot();
    const rate = snapshot.active && snapshot.rate !== undefined ? snapshot.rate.toFixed(1) : undefined;
    const right = rate === undefined ? "" : this.#rateSegment(rate, glyphs);
    const base = streamStatusText(
      {
        facts: this.#stripFacts(),
        settings: this.#statusSettings,
        form: this.#formVisible && this.#form !== undefined,
        formKind: thread && activeFormMessage(thread)?.choice === "plan" ? "plan" : "ask",
        accent: this.#accent,
        theme: this.#deps.theme,
        style: this.#style,
      },
      right === "" ? undefined : stripBodyRoom(width, right),
    );
    return statusStripLine(base, width, this.#style, glyphs.horizontal, false, right);
  }

  #inputStrip(width: number): string {
    const mode = this.#deps.shimmer?.();
    const animation = mode === undefined ? undefined : { now: Date.now(), mode };
    const input = {
      facts: this.#stripFacts(),
      settings: this.#statusSettings,
      form: false,
      accent: this.#accent,
      theme: this.#deps.theme,
      style: this.#style,
      ...(animation === undefined ? {} : { animation }),
    };
    const glyphs = this.#frameGlyphs();
    const right = this.#queueSegment(glyphs);
    const bodyRoom = stripBodyRoom(width, right, true);
    const stage = this.#compactStageText(Date.now());
    let phase = "";
    if (stage !== "") {
      const candidate = `${this.#style("dim", " · ")}${stage}`;
      // Skip the phase when the strip is too narrow to keep the context reading beside it.
      if (visibleWidth(candidate) < bodyRoom) phase = candidate;
    }
    let gauge = inlineContextGauge(input, Math.max(0, bodyRoom - visibleWidth(phase)));
    if (gauge.text === "" && phase !== "") {
      const fullGauge = inlineContextGauge(input, bodyRoom);
      if (fullGauge.text !== "") {
        phase = "";
        gauge = fullGauge;
      } else {
        phase = stage;
      }
    }
    this.#stripHits = { gaugeWidth: gauge.gaugeWidth, shrinkCol: gauge.shrinkCol };
    return statusStripLine(`${gauge.text}${phase}`, width, this.#style, glyphs.horizontal, true, right);
  }

  /**
   * Input strip interactive cell for a left click, or undefined to leave the rest of the strip
   * row to the pane-resize drag handles. The real gauge span and painted shrink mark only.
   */
  #inputStripHit(event: BoardMouseEvent): number | undefined {
    if (!event.leftClick) return undefined;
    return this.#inputStripCell(event.row, event.col);
  }

  /** The interactive gauge/shrink cell on the Input strip, independent of the pointer action. */
  #inputStripCell(row: number, col: number): number | undefined {
    const rightRow = this.#right.childRect(1)?.row;
    if (rightRow === undefined || row !== rightRow + 1) return undefined;
    const divider = this.#split.measure(Math.max(1, this.#lastWidth - 2)).dividerCol + 1;
    const local = col - divider - 1;
    if (local < 0) return undefined;
    const hits = this.#stripHits;
    if (hits.shrinkCol >= 0 && local === hits.shrinkCol) return local;
    if (hits.gaugeWidth > 0 && local < hits.gaugeWidth) return local;
    return undefined;
  }

  /** Input strip clicks: the pending-compaction mark cancels; the gauge toggles Context detail. */
  #inputStripMouse(event: BoardMouseEvent, col: number): void {
    if (!event.leftClick) return;
    const hits = this.#stripHits;
    if (hits.shrinkCol >= 0 && col === hits.shrinkCol) {
      if (this.#selected !== undefined) this.#deps.cancelPendingCompaction?.(this.#selected);
      this.#deps.host.requestRender();
      return;
    }
    if (hits.gaugeWidth > 0 && col >= 0 && col < hits.gaugeWidth) {
      if (this.#compactionRun() !== undefined) return;
      if (this.#contextDetail !== undefined) this.#closeContextDetail(false);
      else this.openContextDetail();
      this.#deps.host.requestRender();
    }
  }

  /** Open the Context detail overlay for the viewed thread; gauge clicks toggle it. */
  openContextDetail(): void {
    if (this.#disposed) return;
    if (this.#contextDetail !== undefined) {
      this.#focus = "input";
      this.#deps.host.requestRender();
      return;
    }
    if (this.#compactionCovering()) return;
    this.#selection = undefined;
    this.#selectionCandidate = undefined;
    const returnFocus: PaneFocus = this.#focus === "form" ? "form" : "input";
    this.#contextDetail = {
      model: new ContextDetailModel({ facts: this.#stripFacts() }),
      phase: "idle",
      returnFocus,
      threadId: this.#selected,
    };
    this.#focus = "input";
    this.#contextDetailReveal = true;
    this.#syncContextDetail(true);
    this.#deps.host.requestRender();
  }

  #closeContextDetail(requestRender = true): void {
    const state = this.#contextDetail;
    if (state === undefined) return;
    this.#contextDetail = undefined;
    this.#contextDetailHits = [];
    this.#contextDetailHintRects = [];
    this.#contextDetailReveal = true;
    this.#focus = state.returnFocus === "form" && this.#formVisible && this.#form !== undefined ? "form" : "input";
    if (requestRender) this.#deps.host.requestRender();
  }

  /** Refresh the detail model's live facts/flags; `startLoad` may launch the one snapshot read. */
  #syncContextDetail(startLoad: boolean): void {
    const state = this.#contextDetail;
    if (state === undefined) return;
    const thread = this.#thread();
    const worker = thread?.kind === "irc";
    const model = state.model;
    model.facts = this.#stripFacts();
    model.worker = worker;
    model.gone = worker && thread !== undefined && this.#factsForFrame(thread.id) === undefined;
    if (worker) {
      model.loading = false;
      model.unavailable = false;
      return;
    }
    if (state.phase === "idle" && startLoad) {
      state.phase = "loading";
      model.loading = true;
      model.unavailable = false;
      void this.#loadContextDetail(state);
      return;
    }
    model.loading = state.phase === "loading";
    model.unavailable = state.phase === "unavailable";
  }

  async #loadContextDetail(state: ContextDetailOpenState): Promise<void> {
    const reader = this.#deps.readContextDetail;
    if (reader === undefined) {
      state.phase = "unavailable";
      state.model.loading = false;
      state.model.unavailable = true;
      this.#deps.host.requestRender();
      return;
    }
    let snapshot: ContextDetailSnapshot | undefined;
    try {
      snapshot = await reader(this.#selected ?? state.threadId ?? "");
    } catch {
      snapshot = undefined;
    }
    if (this.#disposed || this.#contextDetail !== state) return;
    if (snapshot === undefined) {
      state.phase = "unavailable";
      state.model.loading = false;
      state.model.unavailable = true;
    } else {
      state.phase = "ready";
      state.model.loading = false;
      state.model.unavailable = false;
      state.model.setData({
        breakdown: snapshot.breakdown,
        categories: snapshot.view.categories,
        ...(snapshot.view.notices === undefined ? {} : { notices: snapshot.view.notices }),
      });
    }
    this.#deps.host.requestRender();
  }

  #contextDetailKey(key: KeyEvent): void {
    const state = this.#contextDetail;
    if (state === undefined) return;
    const model = state.model;
    switch (key.id) {
      case "escape":
      case "left":
        if (model.back()) this.#closeContextDetail(false);
        else this.#contextDetailReveal = true;
        return;
      case "right":
      case "enter":
        model.activate();
        this.#contextDetailReveal = true;
        return;
      case "up":
        model.move(-1);
        this.#contextDetailReveal = true;
        return;
      case "down":
        model.move(1);
        this.#contextDetailReveal = true;
        return;
      case "pageUp":
        model.page(-1, Math.max(1, this.#contextDetailBodyHeight - 1));
        this.#contextDetailReveal = false;
        return;
      case "pageDown":
        model.page(1, Math.max(1, this.#contextDetailBodyHeight - 1));
        this.#contextDetailReveal = false;
        return;
      case "home":
        model.home();
        this.#contextDetailReveal = false;
        return;
      case "end":
        model.end();
        this.#contextDetailReveal = false;
        return;
      default:
        return;
    }
  }

  #contextDetailMouse(event: BoardMouseEvent, line: number, col: number): boolean {
    const state = this.#contextDetail;
    if (state === undefined) return true;
    const model = state.model;
    if (event.wheel !== null) {
      model.scroll(event.wheel * 3);
      this.#contextDetailReveal = false;
      this.#deps.host.requestRender();
      return true;
    }
    if (!event.leftClick) return true;
    this.#focus = "input";
    const hint = hintAt(this.#contextDetailHintRects, line, col);
    if (hint !== undefined) {
      const key = this.#hintPress(model.hints(), hint);
      if (key !== undefined) {
        this.#handleKey(key.press);
        this.#deps.host.requestRender();
      }
      return true;
    }
    const hit = this.#contextDetailHits.find(candidate => candidate.line === line);
    if (hit?.kind === "overview") {
      if (!hit.selectable) return true;
      if (model.overviewKey === hit.rowKey) model.activate();
      else model.selectOverviewRow(hit.rowKey);
      this.#contextDetailReveal = true;
      this.#deps.host.requestRender();
      return true;
    }
    if (hit?.kind === "entry") {
      if (model.entryId === hit.entryId) model.activate();
      else model.selectEntry(hit.entryId);
      this.#contextDetailReveal = true;
      this.#deps.host.requestRender();
      return true;
    }
    return true;
  }

  #paintContextDetailTitle(model: ContextDetailModel): string {
    const plain = model.title();
    const cut = plain.indexOf(" · ");
    if (cut < 0) return this.#style("accent", plain);
    return `${this.#style("accent", plain.slice(0, cut))}${this.#style("dim", plain.slice(cut))}`;
  }

  #paintStrong(color: string, text: string): string {
    try {
      return this.#deps.theme.style(`${color} strong`, text);
    } catch {
      return this.#style(color, text);
    }
  }

  #dimmedColorPaint(color: string, text: string): string {
    const theme = this.#deps.theme;
    try {
      if (theme.has(color)) {
        const hex = theme.hex(color);
        if (hex !== undefined) return `${fgSgr(adjustHsv(hex, { s: 0.7, v: 0.75 }), theme.depth)}${text}\x1b[39m`;
      }
    } catch {
      // A theme without hex/ANSI helpers still draws the mark in its token.
    }
    return this.#style(color, text);
  }

  #paintOverviewRow(row: ContextOverviewRow, selected: boolean, width: number): string {
    const glyph = this.#deps.theme.symbols.symbol(row.symbol) || "·";
    const lead = selected ? "▌ " : "  ";
    const indent = row.child ? "  " : "";
    const prefixPlain = `${lead}${indent}${glyph} `;
    const suffixPlain = ` ${row.tokenColumn}${row.shareColumn}`;
    const labelRoom = Math.max(0, width - visibleWidth(prefixPlain) - visibleWidth(suffixPlain));
    const label = truncateToWidth(row.label.replace(/\n/g, " "), labelRoom, Ellipsis.Omit);
    const pad = " ".repeat(Math.max(0, labelRoom - visibleWidth(label)));
    const prefixStyled = `${selected ? this.#style("accent", lead) : lead}${indent}${this.#style(row.color, glyph)} `;
    const labelStyled = selected ? this.#paintStrong(row.color, label) : label;
    const suffixStyled = ` ${
      selected ? this.#style(row.color, row.tokenColumn) : row.tokenColumn
    }${selected ? this.#style(row.color, row.shareColumn) : this.#style("dim", row.shareColumn)}`;
    return truncateToWidth(`${prefixStyled}${labelStyled}${pad}${suffixStyled}`, width, Ellipsis.Omit);
  }

  #renderContextDetail(width: number, height: number): readonly string[] {
    const state = this.#contextDetail;
    if (state === undefined) return [];
    this.#contextDetailHits = [];
    this.#contextDetailHintRects = [];
    this.#todoHintRects = [];
    this.#syncContextDetail(false);
    const model = state.model;
    const widthSafe = Math.max(1, Math.floor(width));
    const rows = Math.max(0, Math.floor(height));
    if (rows === 0) return [];
    const title = truncateToWidth(this.#paintContextDetailTitle(model), widthSafe, Ellipsis.Omit);
    const hintLayout = layoutHints(
      model.hints(),
      widthSafe,
      "wrap",
      this.#style("dim", " · "),
      text => this.#style("dim", text),
    );
    if (rows === 1) {
      this.#contextDetailBodyHeight = 1;
      return [title];
    }
    if (rows === 2) {
      this.#contextDetailBodyHeight = 1;
      const hintRows = hintLayout.rows.slice(0, 1);
      for (const rect of hintLayout.rects) {
        if (rect.line < hintRows.length) this.#contextDetailHintRects.push({ ...rect, line: 1 });
      }
      return [title, ...hintRows];
    }
    const hintRows = hintLayout.rows.slice(0, Math.max(1, rows - 2));
    const hintLine = 1 + Math.max(1, rows - 1 - hintRows.length);
    for (const rect of hintLayout.rects) {
      if (rect.line < hintRows.length) {
        this.#contextDetailHintRects.push({ ...rect, line: hintLine + rect.line });
      }
    }
    const bodyHeight = Math.max(1, rows - 1 - hintRows.length);
    this.#contextDetailBodyHeight = bodyHeight;
    const items: ContextDetailBodyItem[] = [];
    const dim = (text: string): string => this.#style("dim", text);
    const pushWrapped = (
      text: string,
      paint?: (line: string) => string,
      hit?: ContextDetailBodyItem["hit"],
    ): void => {
      const key = `${widthSafe}\u0000${paint === undefined ? 0 : 1}\u0000${text}`;
      let rendered = this.#contextWrapCache.get(key);
      if (rendered === undefined) {
        const wrapped = text === "" ? [""] : wrapTextWithAnsi(text, widthSafe);
        rendered = wrapped.map(line =>
          truncateToWidth(paint === undefined ? line : paint(line), widthSafe, Ellipsis.Omit),
        );
        if (this.#contextWrapCache.size >= 500) this.#contextWrapCache.clear();
        this.#contextWrapCache.set(key, rendered);
      }
      for (const line of rendered) {
        items.push({ text: line, ...(hit === undefined ? {} : { hit }) });
      }
    };
    const finish = (offset: number): readonly string[] => {
      const visible = items.slice(offset, offset + bodyHeight);
      const rendered: string[] = [];
      for (let index = 0; index < visible.length; index += 1) {
        const item = visible[index]!;
        rendered.push(item.text);
        if (item.hit?.kind === "overview") {
          this.#contextDetailHits.push({
            line: 1 + index,
            kind: "overview",
            rowKey: item.hit.rowKey,
            selectable: item.hit.selectable,
          });
        } else if (item.hit?.kind === "entry") {
          this.#contextDetailHits.push({ line: 1 + index, kind: "entry", entryId: item.hit.entryId });
        }
      }
      while (rendered.length < bodyHeight) rendered.push("");
      return [title, ...rendered, ...hintRows];
    };
    if (model.state === "overview") {
      for (const line of model.factLines()) pushWrapped(line);
      for (const line of model.noticeLines()) pushWrapped(line, dim);
      let selectedIndex = -1;
      if (model.hasFull() && model.data !== undefined) {
        const data = model.data;
        const meterRows = rows >= 18 ? 2 : 1;
        const geometry = compactMapGeometry(widthSafe, meterRows);
        const columns = geometry?.columns ?? Math.max(1, widthSafe);
        const gap = geometry?.gap ?? "";
        const gridRows = geometry?.rows ?? meterRows;
        const cells = detailMeterCells(data.breakdown, data.categories, columns, gridRows);
        for (let row = 0; row < gridRows; row += 1) {
          const slice = cells.slice(row * columns, (row + 1) * columns);
          if (slice.length === 0) continue;
          const painted = slice
            .map(cell => {
              const glyph = this.#deps.theme.symbols.symbol(cell.symbol) || "·";
              return cell.id === "threshold"
                ? this.#dimmedColorPaint("warning", glyph)
                : this.#style(cell.color, glyph);
            })
            .join(gap);
          items.push({ text: truncateToWidth(painted, widthSafe, Ellipsis.Omit) });
        }
        for (const row of model.rows) {
          const selected = row.key === model.overviewKey;
          items.push({
            text: this.#paintOverviewRow(row, selected, widthSafe),
            hit: { kind: "overview", rowKey: row.key, selectable: row.category !== undefined },
          });
          if (selected) selectedIndex = items.length - 1;
        }
        for (const line of model.tailLines()) pushWrapped(line, dim);
      }
      const max = Math.max(0, items.length - bodyHeight);
      model.overviewMax = max;
      let offset = Math.min(max, Math.max(0, model.overviewOffset));
      if (this.#contextDetailReveal && selectedIndex >= 0) {
        if (selectedIndex < offset) offset = selectedIndex;
        else if (selectedIndex >= offset + bodyHeight) offset = selectedIndex - bodyHeight + 1;
        offset = Math.min(max, Math.max(0, offset));
        this.#contextDetailReveal = false;
      }
      model.overviewOffset = offset;
      return finish(offset);
    }
    if (model.state === "category" && model.category !== undefined) {
      const category = model.category;
      const color = categoryColor(category.id);
      const groups = new Set<string>();
      const previewBudget = Math.max(1, Math.min(10, bodyHeight - 2));
      let selectedRange: { start: number; end: number } | undefined;
      for (const entry of category.entries) {
        const selected = entry.id === model.entryId;
        const group = entry.thinkingGroup;
        const indent = group === undefined ? "" : "  ";
        const gutter = selected ? this.#style("accent", "▌ ") : "  ";
        const hit = { kind: "entry" as const, entryId: entry.id };
        if (selected) selectedRange = { start: items.length, end: items.length };
        if (group !== undefined && !groups.has(group.id)) {
          groups.add(group.id);
          for (const line of wrapTextWithAnsi(groupHeaderText(group), Math.max(1, widthSafe - 2))) {
            items.push({ text: truncateToWidth(`  ${dim(line)}`, widthSafe, Ellipsis.Omit), hit });
            if (selected && selectedRange !== undefined) selectedRange.end = items.length;
          }
        }
        items.push({
          text: truncateToWidth(`${gutter}${indent}${this.#style(color, entryHeaderText(entry))}`, widthSafe, Ellipsis.Omit),
          hit,
        });
        if (selected && selectedRange !== undefined) selectedRange.end = items.length;
        if (!selected) continue;
        const previewWidth = Math.max(1, widthSafe - 2 - indent.length);
        const preview = entryPreviewLines(entry, {
          width: previewWidth,
          rows: Math.max(1, previewBudget - (group === undefined ? 0 : 1)),
        });
        for (const meta of preview.meta) {
          for (const line of wrapTextWithAnsi(meta, previewWidth)) {
            items.push({
              text: truncateToWidth(`${gutter}${indent}${dim(line)}`, widthSafe, Ellipsis.Omit),
              hit,
            });
          }
        }
        for (const line of preview.body) {
          items.push({ text: truncateToWidth(`${gutter}${indent}${line}`, widthSafe, Ellipsis.Omit), hit });
        }
        if (!preview.complete) {
          items.push({
            text: truncateToWidth(`${gutter}${indent}${dim(" … more · enter view")}`, widthSafe, Ellipsis.Omit),
            hit,
          });
        }
        if (selectedRange !== undefined) selectedRange.end = items.length;
      }
      const max = Math.max(0, items.length - bodyHeight);
      model.categoryMax = max;
      let offset = Math.min(max, Math.max(0, model.categoryOffset));
      if (this.#contextDetailReveal && selectedRange !== undefined) {
        const range = selectedRange;
        if (range.end - range.start >= bodyHeight) offset = range.start;
        else if (range.start < offset) offset = range.start;
        else if (range.end > offset + bodyHeight) offset = range.end - bodyHeight;
        offset = Math.min(max, Math.max(0, offset));
        this.#contextDetailReveal = false;
      }
      model.categoryOffset = offset;
      return finish(offset);
    }
    if (model.entry !== undefined) {
      for (const meta of entryMetaLines(model.entry, { withGroup: true })) {
        for (const line of wrapTextWithAnsi(meta, widthSafe)) {
          items.push({ text: truncateToWidth(dim(line), widthSafe, Ellipsis.Omit) });
        }
      }
      for (const line of entryBodyLines(model.entry, widthSafe)) {
        items.push({ text: truncateToWidth(line, widthSafe, Ellipsis.Omit) });
      }
    }
    const max = Math.max(0, items.length - bodyHeight);
    model.entryMax = max;
    const offset = Math.min(max, Math.max(0, model.entryOffset));
    model.entryOffset = offset;
    if (this.#contextDetailReveal) this.#contextDetailReveal = false;
    return finish(offset);
  }

  /** The live compaction stage for the Input strip, shimmered left-to-right; empty without a run. */
  #compactStageText(now: number): string {
    const run = this.#compactionRun();
    if (run === undefined || !compactRunPainted(run, now)) return "";
    const stage = compactStage(run, now);
    if (stage === undefined) return "";
    const mode = this.#deps.shimmer?.();
    if (mode === undefined) return this.#style("muted", stage);
    return shimmerText(stage, now, mode, shimmerTiers(this.#deps.theme));
  }

  /** Rule-inset live rate segment on the Stream strip's right: `─┤ 12.3 t/s ├─`. */
  #rateSegment(rate: string, glyphs: FrameGlyphs): string {
    return `${this.#style("borderMuted", `${glyphs.horizontal}${glyphs.teeLeft}`)} ${this.#style(
      "dim",
      `${rate} t/s`,
    )} ${this.#style("borderMuted", `${glyphs.teeRight}${glyphs.horizontal}`)}`;
  }

  /** Held input on the Input strip's right: `─┤ 1 oversight  3 queued ├─`, hidden when empty. */
  #queueSegment(glyphs: FrameGlyphs): string {
    const counts = this.#deps.queueCounts?.();
    const parts: string[] = [];
    if ((counts?.oversight ?? 0) > 0) parts.push(`${counts!.oversight} oversight`);
    if ((counts?.queued ?? 0) > 0) parts.push(`${counts!.queued} queued`);
    if (parts.length === 0) return "";
    return `${this.#style("borderMuted", `${glyphs.horizontal}${glyphs.teeLeft}`)} ${this.#style(
      "dim",
      parts.join("  "),
    )}${this.#style("borderMuted", ` ${glyphs.teeRight}${glyphs.horizontal}`)}`;
  }

  #fullChrome(): boolean {
    return this.#lastHeight >= FULL_FRAME_MIN_ROWS;
  }

  #bodyHeight(): number {
    return this.#lastHeight - (this.#fullChrome() ? 4 : 2);
  }

  #separatorRow(): number | undefined {
    return this.#fullChrome() ? this.#lastHeight - 3 : undefined;
  }

  #footerRow(): number {
    return this.#fullChrome() ? this.#lastHeight - 2 : this.#lastHeight - 1;
  }

  #dividerAt(event: BoardMouseEvent): "columns" | "threads" | "conversation" | "cross" | undefined {
    const divider = this.#split.measure(Math.max(1, this.#lastWidth - 2)).dividerCol + 1;
    const leftRow = this.#left.childRect(1)?.row;
    const rightRow = this.#right.childRect(1)?.row;
    // Both strips on one row: their `┼` is the only cell that drags both axes.
    if (leftRow !== undefined && leftRow === rightRow && event.row === leftRow + 1 && event.col === divider) {
      return "cross";
    }
    // The pane divider ends at the separator (or the compact bottom border).
    if (event.col === divider && event.row > 0 && event.row <= this.#bodyHeight()) {
      return "columns";
    }
    if (leftRow !== undefined && event.row === leftRow + 1 && event.col < divider) return "threads";
    if (rightRow !== undefined && event.row === rightRow + 1 && event.col > divider) return "conversation";
    return undefined;
  }

  #resize(event: BoardMouseEvent): void {
    const before = [this.#leftRatio, this.#threadsRatio, this.#conversationRatio];
    const innerWidth = Math.max(1, this.#lastWidth - 2);
    // The split owns the body rows, above the separator or the compact border.
    const innerHeight = Math.max(1, this.#bodyHeight());
    const cross = this.#drag === "cross";
    if (cross || this.#drag === "columns") {
      const min = 24 / innerWidth;
      const max = 1 - 24 / innerWidth;
      if (max > min) this.#leftRatio = Math.max(min, Math.min(max, (event.col - 0.5) / innerWidth));
    }
    if (cross || this.#drag === "threads" || this.#drag === "conversation") {
      const available = innerHeight - 1;
      if (available >= 6) {
        const paneHeight = Math.max(3, Math.min(available - 3, event.row - 1));
        // A cross drag moves one shared rule, so both columns keep meeting at the pointer.
        if (cross) this.#threadsRatio = this.#conversationRatio = paneHeight / available;
        else if (this.#drag === "threads") this.#threadsRatio = paneHeight / available;
        else this.#conversationRatio = paneHeight / available;
      }
    }
    if (
      before[0] !== this.#leftRatio ||
      before[1] !== this.#threadsRatio ||
      before[2] !== this.#conversationRatio
    ) {
      this.#shapeDirty = true;
      this.#dragMoved = true;
    }
    this.#applyLayout();
  }

  #dragMouse(event: BoardMouseEvent): boolean {
    if (this.#drag !== undefined) {
      if (event.release) {
        this.#drag = undefined;
        this.#dragMoved = false;
        if (this.#shapeDirty) this.#persistShape(false);
        return true;
      }
      if (event.motion) {
        this.#resize(event);
        return true;
      }
      return true;
    }
    if (!event.leftClick) return false;
    const hit = this.#dividerAt(event);
    if (hit === undefined) return false;
    this.#drag = hit;
    this.#dragMoved = false;
    return true;
  }

  /** A live thumb grab: motion maps the pointer to an offset, release drops the grab. */
  #scrollbarDragMouse(event: BoardMouseEvent): boolean {
    const drag = this.#scrollDrag;
    if (!drag) return false;
    if (event.release) {
      this.#scrollDrag = undefined;
      return true;
    }
    if (event.motion) {
      drag.view.setScrollOffset(drag.view.scrollbarOffsetForRow(drag.width, event.row - drag.origin, drag.grab));
      return true;
    }
    // A press or wheel with no release behind it: drop the grab rather than let it steer later.
    this.#scrollDrag = undefined;
    return false;
  }

  #patchJunctions(lines: string[], width: number, mask: FrameMask | undefined): string[] {
    const col = this.#split.measure(Math.max(1, width - 2)).dividerCol + 1;
    const glyphs = this.#frameGlyphs();
    let hot: string | undefined;
    try {
      hot = this.#accent ? fgSgr(this.#accent.accent, this.#deps.theme.depth) : undefined;
    } catch {
      hot = undefined;
    }
    const patch = (row: number, at: number, glyph: string): void => {
      if (row < 0 || row >= lines.length) return;
      // The top border may carry status text across the divider; only paint a rule cell there.
      if (row === 0) {
        const cell = lines[row]!.replace(/\x1b\[[0-9;]*m/g, "")[at];
        if (cell !== glyphs.horizontal) return;
      }
      // The mask picks the junction's color; the rule-cell guard above picks whether it exists.
      const lit = mask === undefined || mask.lit[row * width + at] === 1;
      const paint = !lit
        ? this.#style("borderMuted", glyph)
        : hot === undefined
          ? this.#style("borderAccent", glyph)
          : `${hot}${glyph}\x1b[39m`;
      lines[row] = replaceCell(lines[row]!, at, paint);
    };
    patch(0, col, glyphs.teeDown);
    // The separator is the lower panes' bottom boundary: the divider's verticals end there, so the
    // tee joins them without touching the bottom row or the hint run.
    const separator = this.#separatorRow();
    if (separator !== undefined) patch(separator, col, glyphs.teeUp);
    const leftRow = this.#left.childRect(1)?.row;
    const rightRow = this.#right.childRect(1)?.row;
    // Both strips on one row join the two rules, so the divider is a cross, not a tee.
    const shared = leftRow !== undefined && leftRow === rightRow;
    if (leftRow !== undefined) {
      patch(leftRow + 1, col, shared ? glyphs.cross : glyphs.teeLeft);
      patch(leftRow + 1, 0, glyphs.teeRight);
    }
    if (rightRow !== undefined) {
      if (!shared) patch(rightRow + 1, col, glyphs.teeRight);
      patch(rightRow + 1, width - 1, glyphs.teeLeft);
    }
    this.#glowJunctions(lines, width, col, mask);
    return lines;
  }

  /** Fade border cells outward from each junction, horizontally and vertically; text stops the walk. */
  #glowJunctions(lines: string[], width: number, col: number, mask: FrameMask | undefined): void {
    const { cells, enabled } = this.#deps.style?.glow ?? DEFAULT_STYLE_SETTINGS.glow;
    if (!enabled || cells <= 0) return;
    const theme = this.#deps.theme;
    const stops = this.#accent;
    let hot: string | undefined;
    let far: string | undefined;
    const depth = theme.depth;
    try {
      hot = stops?.accent ?? themeHex(theme, "borderAccent");
      far = stops?.quiet ?? themeHex(theme, "borderMuted");
    } catch {
      return;
    }
    if (hot === undefined || far === undefined) return;
    const glyphs = this.#frameGlyphs();
    const horizontal = glyphs.horizontal;
    const vertical = glyphs.vertical;
    const plainRows = new Map<number, string>();
    const glyphAt = (row: number, at: number): string => {
      if (row < 0 || row >= lines.length || at < 0 || at >= width) return "";
      let plain = plainRows.get(row);
      if (plain === undefined) {
        plain = plainText(lines[row]!);
        plainRows.set(row, plain);
      }
      return sliceWithWidth(plain, at, 1);
    };
    const glow = (row: number, from: number, step: 1 | -1): void => {
      const texts: string[] = [];
      for (let distance = 1; distance <= cells; distance += 1) {
        const at = from + step * distance;
        // The glow belongs to lit segments only; an unmasked frame glows along every border cell.
        if (glyphAt(row, at) !== horizontal || (mask !== undefined && mask.lit[row * width + at] !== 1)) break;
        // Fade by distance from the junction, so the cell beside it is the brightest halo.
        const hex = blendHex(hot, far, distance / (cells + 1));
        const ansi = hex === undefined ? undefined : fgSgr(hex, depth);
        if (ansi === undefined) break;
        texts.push(`${ansi}${horizontal}`);
      }
      if (texts.length === 0) return;
      if (step === -1) texts.reverse();
      lines[row] = replaceCells(lines[row]!, step === 1 ? from + 1 : from - texts.length, texts);
    };
    // Vertical runs from a junction row: walk up or down the same border column over half the cells.
    const verticalCells = Math.max(1, Math.ceil(cells / 2));
    const glowColumn = (at: number, from: number, step: 1 | -1): void => {
      for (let distance = 1; distance <= verticalCells; distance += 1) {
        const row = from + step * distance;
        if (glyphAt(row, at) !== vertical || (mask !== undefined && mask.lit[row * width + at] !== 1)) return;
        const hex = blendHex(hot, far, distance / (verticalCells + 1));
        const ansi = hex === undefined ? undefined : fgSgr(hex, depth);
        if (ansi === undefined) return;
        lines[row] = replaceCell(lines[row]!, at, `${ansi}${vertical}`);
      }
    };
    // The separator (or the compact border) is the frame's lower boundary; the plain bottom border
    // carries no junction, so only the verticals above the boundary glow.
    const footerTop = this.#separatorRow() ?? lines.length - 1;
    glow(0, col, -1);
    glow(0, col, 1);
    glowColumn(col, 0, 1);
    glowColumn(col, footerTop, -1);
    const separator = this.#separatorRow();
    if (separator !== undefined) {
      glow(separator, col, -1);
      glow(separator, col, 1);
      glow(separator, 0, 1);
      glow(separator, width - 1, -1);
      glowColumn(0, separator, -1);
      glowColumn(0, separator, 1);
      glowColumn(width - 1, separator, -1);
      glowColumn(width - 1, separator, 1);
    }
    const leftRow = this.#left.childRect(1)?.row;
    if (leftRow !== undefined) {
      glow(leftRow + 1, col, -1);
      glow(leftRow + 1, 0, 1);
      glowColumn(col, leftRow + 1, -1);
      glowColumn(col, leftRow + 1, 1);
      glowColumn(0, leftRow + 1, -1);
      glowColumn(0, leftRow + 1, 1);
    }
    const rightRow = this.#right.childRect(1)?.row;
    if (rightRow !== undefined) {
      glow(rightRow + 1, col, 1);
      glow(rightRow + 1, width - 1, -1);
      glowColumn(col, rightRow + 1, -1);
      glowColumn(col, rightRow + 1, 1);
      glowColumn(width - 1, rightRow + 1, -1);
      glowColumn(width - 1, rightRow + 1, 1);
    }
  }

  /**
   * Whether review & close may be offered or run: a selection that still resolves, no plan
   * decision open, not read-only, and never the permanent oversight thread the close refuses.
   */
  #reviewable(): boolean {
    if (this.#selected === undefined) return false;
    const thread = this.#thread();
    if (thread?.kind === "oversight") return false;
    if (thread !== undefined && activeFormMessage(thread)?.choice === "plan") return false;
    return !this.#readOnly();
  }

  /** Kind label for the frame title: special threads only, with its own trailing separator. */
  #frameStatusLayout(totalWidth: number): {
    text: string;
    sort: { start: number; end: number } | undefined;
  } {
    const total = Math.max(3, totalWidth);
    const runWidth = topRunWidth(total);
    // 0-based line cells: the run starts at 3, the left column ends at the divider, the junction is
    // divider+1, the pane edge divider+2, and the indicator divider+3 after TOP_RIGHT_INSET.
    const divider = this.#split.measure(Math.max(1, total - 2)).dividerCol;
    const leftLimit = Math.max(0, divider - 2);
    const rightLimit = Math.max(0, total - divider - 5 - TOP_RIGHT_INSET);
    const separator = statusSeparator(this.#statusSettings, this.#deps.theme, this.#style);
    const facts = this.#status();
    const { board: openCount, awaiting } = this.#frameThreads();
    type FramePart = { key: "brand" | "open" | "await" | "sort" | "badge"; text: string };
    const brand = {
      key: "brand" as const,
      text: brandWord(this.#deps.theme, "ViBoard", this.#deps.style?.brand, this.#accent?.quiet),
    };
    const open = { key: "open" as const, text: this.#style("muted", `${openCount} open`) };
    const awaitPart =
      awaiting > 0 ? { key: "await" as const, text: this.#style("muted", `${awaiting} await`) } : undefined;
    const sortPart = { key: "sort" as const, text: this.#style("muted", `sort ${this.#sort}`) };
    const subagents = facts.subagents ?? 0;
    const badge =
      subagents > 0
        ? {
            key: "badge" as const,
            text: this.#style(
              "statusLineSubagents",
              `${this.#deps.theme.symbols.icon("agents")} ${subagents}`,
            ),
          }
        : undefined;
    const joinedWidth = (kept: readonly FramePart[]): number =>
      kept.length === 0 ? 0 : visibleWidth(kept.map(part => part.text).join(separator));
    const settle = (parts: readonly (FramePart | undefined)[], limit: number): { text: string; sort: { start: number; end: number } | undefined } => {
      const kept = parts.filter((part): part is FramePart => part !== undefined && part.text !== "");
      // Render order is priority order: counts drop from the tail first.
      while (kept.length > 1 && joinedWidth(kept) > limit) kept.pop();
      const joined = kept.map(part => part.text).join(separator);
      const fits = visibleWidth(joined) <= limit;
      const sortIndex = kept.findIndex(part => part.key === "sort");
      const sortPrefix = sortIndex > 0 ? visibleWidth(kept.slice(0, sortIndex).map(part => part.text).join(separator) + separator) : 0;
      const sort = sortIndex < 0 || !fits ? undefined : { start: 3 + sortPrefix, end: 3 + sortPrefix + visibleWidth(sortPart.text) };
      return { text: fits ? joined : truncateToWidth(joined, limit, Ellipsis.Omit), sort };
    };
    // Without a column split there is no right segment; the left run fills the frame.
    if (divider < 2) return settle([brand, open, awaitPart, sortPart, badge], runWidth);
    const left = settle([brand, open, awaitPart, sortPart, badge], leftLimit);
    const statusInput = {
      facts,
      settings: this.#statusSettings,
      form: false,
      accent: this.#accent,
      theme: this.#deps.theme,
      style: this.#style,
    };
    let path = statusPathText(statusInput);
    let git = statusGitText(statusInput);
    let name = statusSessionNameText(statusInput);
    // Path then git then session name; git drops first, then path, then the name last, each whole.
    const rightWidth = (): number => {
      const parts = [path, git, name].filter((part): part is string => part !== undefined);
      return parts.length === 0 ? 0 : visibleWidth(parts.join(separator)) + 1;
    };
    if (rightWidth() > rightLimit) git = undefined;
    if (rightWidth() > rightLimit) path = undefined;
    if (rightWidth() > rightLimit) name = undefined;
    const rightParts = [path, git, name].filter(
      (part): part is string => part !== undefined && part !== "",
    );
    // Keep one breathing cell between the frame rule and the first directory character.
    const rightText = rightParts.length === 0 ? "" : ` ${rightParts.join(separator)}`;
    const rule = (cells: number): string => this.#style("borderMuted", this.#frameGlyphs().horizontal.repeat(Math.max(0, cells)));
    // One breathing cell after the left group; empty group keeps the pure rule run.
    const air = left.text !== "" && visibleWidth(left.text) < leftLimit ? 1 : 0;
    const text = `${left.text}${" ".repeat(air)}${rule(leftLimit - air - visibleWidth(left.text))}${rule(1 + TOP_RIGHT_INSET)}${rightText}`;
    return { text, sort: left.sort };
  }

  /** Ctrl-F: focus the selected thread's active form, else the newest open thread that has one. */
  #cueForm(): void {
    const current = this.#thread();
    const target =
      current && activeFormMessage(current) ? current : this.#threads().find(thread => activeFormMessage(thread));
    if (!target) {
      this.#showNotice("ViBoard: no active form in the open threads.", this.#selected);
      this.#deps.host.requestRender();
      return;
    }
    if (target.id !== this.#selected) this.#select(target.id);
    this.#notice = undefined;
    this.#formVisible = true;
    this.#focus = "form";
    this.#deps.host.requestRender();
  }

  /** Ctrl-R / the footer action: ask the director to review this thread and request its close if settled. */
  #requestReview(): void {
    const threadId = this.#selected;
    if (threadId === undefined || this.#busy || !this.#reviewable()) return;
    void this.#sendReview(threadId);
  }

  async #sendReview(threadId: string): Promise<void> {
    this.#progress = "sending…";
    this.#notice = undefined;
    this.#deps.host.requestRender();
    const result = await this.#deps.sendReply(threadId, REVIEW_REQUEST);
    this.#progress = undefined;
    if (!result.ok) this.#showNotice(result.error, threadId);
    this.#deps.host.requestRender();
  }

  /** Footer hints wear the form's dimmed question tone, falling back to the dim token. */
  #hintPaint(text: string): string {
    const hex = formTextPalette(this.#accent)?.question;
    if (hex !== undefined) {
      try {
        return `${fgSgr(hex, this.#deps.theme.depth)}${text}${FG_DEFAULT}`;
      } catch {
        // Fall through to the dim token.
      }
    }
    return this.#style("dim", text);
  }

  /**
   * The bottom row's one container: the in-flight marker (a send or either compaction initiator)
   * owns the row when present, left-justified; otherwise the key hints sit as one right-justified
   * run that ends at the blank tail before the corner, with blank fill to its left. Below seven
   * terminal rows the same container is the compact frame's bottom border, where the fill stays
   * rule because the footer is the border row itself. The run keeps the head
   * of the priority list and drops whole tail indicators; a terminal too narrow to seat even the
   * leading hint shows blank fill only, never a cut hint and never a second row.
   */
  #footerLayout(width: number): {
    row: string;
    rects: HintRect[];
  } {
    const inner = Math.max(1, width);
    const lead = Math.min(2, inner);
    const tail = Math.min(2, Math.max(0, inner - lead));
    const room = Math.max(0, inner - lead - tail);
    const separator = statusSeparator(this.#statusSettings, this.#deps.theme, this.#style);
    const horizontal = this.#frameGlyphs().horizontal;
    const rule = (cells: number): string => this.#style("borderMuted", horizontal.repeat(Math.max(0, cells)));
    // Full chrome pads the bottom row with blanks; compact chrome IS the border row, so it keeps rules.
    const blank = this.#fullChrome();
    const tailCells = blank ? " ".repeat(tail) : tail === 2 ? ` ${horizontal}` : horizontal.repeat(tail);
    const compactRun = this.#deps.compactRun?.();
    const busy = compactRunBusy(compactRun);
    if (busy || this.#progress !== undefined) {
      const mode = this.#deps.shimmer?.();
      const marquee =
        busy && mode !== undefined
          ? compactMarqueeText(room, Date.now(), compactRun?.startedAt ?? 0)
          : busy
            ? compactMarqueeText(room, 0, 0)
            : "";
      const progress = busy ? marquee : this.#progress!;
      // The marquee/marker keeps its left-justified seat after the one-cell breathing lead.
      const text = truncateToWidth(this.#style("muted", progress), room, Ellipsis.Omit);
      const leadCells = lead === 0 ? "" : blank ? " ".repeat(lead) : `${rule(lead - 1)} `;
      const rest = Math.max(0, room - visibleWidth(text));
      return { row: `${leadCells}${text}${blank ? " ".repeat(rest) : rule(rest)}${tailCells}`, rects: [] };
    }
    const { rows, rects } = layoutHints(
      this.#footerHintSpecs(),
      room,
      "fit",
      separator,
      part => this.#hintPaint(part),
    );
    const run = rows[0] ?? "";
    const fill = Math.max(0, lead + room - visibleWidth(run));
    const shifted = rects.map(rect => ({
      ...rect,
      start: 1 + fill + rect.start,
      end: 1 + fill + rect.end,
    }));
    return { row: `${blank ? " ".repeat(fill) : rule(fill)}${run}${tailCells}`, rects: shifted };
  }

  /** Shimmer the live status row in its state's hue; a disabled style keeps the hue as a solid paint. */
  #workingText(fullText: string, text: string): string {
    const mode = this.#deps.shimmer?.();
    const tone = statusTone(fullText);
    if (mode === undefined) return this.#style(tone, text);
    return shimmerText(text, Date.now(), mode, tintedShimmerTiers(this.#deps.theme, tone));
  }
  /** Key hints, highest priority first; the fitter keeps the head and drops the whole tail. */
  #footerHintSpecs(): HintSpec[] {
    const actions: HintSpec[] = [];
    if (this.#reviewable()) {
      actions.push({
        id: "review",
        keys: [hintKey("C-r", "ctrl+r")],
        label: "review & close",
        enabled: !this.#busy,
      });
    }
    if (this.#deps.compact !== undefined) {
      actions.push({
        id: "compact",
        keys: [hintKey("C-k", "ctrl+k")],
        label: "compact",
        enabled: !this.#busy && this.#deps.compactRun?.() === undefined,
      });
    }
    if (this.#deps.createThread !== undefined || this.#deps.createPlanThread !== undefined) {
      actions.push({ id: "new", keys: [hintKey("C-n", "ctrl+n")], label: "new", enabled: true });
    }
    const timer = this.#deadlineHint();
    if (timer !== undefined) actions.push(timer);
    // Navigation first (the pane's arrows and Tab), then the pane's primary action, then the
    // state-changing actions, then `esc`, then view-only toggles that drop first.
    const update = this.#updateHint();
    const updateSpecs = update === undefined ? [] : [update];
    const pane: HintSpec = { id: "pane", keys: [hintKey("tab", "tab")], label: "pane", enabled: true };
    const exit: HintSpec = { id: "exit", keys: [hintKey("esc", "escape")], label: "exit", enabled: true };
    const specs: HintSpec[] =
      this.#focus === "threads"
        ? [
            {
              id: "select",
              keys: [hintKey("↑", "up"), hintKey("↓", "down")],
              label: "select",
              enabled: true,
            },
            pane,
            ...updateSpecs,
            {
              id: "reply",
              keys: [hintKey("enter", "enter")],
              label: this.#readOnly() ? "or type to steer" : "or type to reply",
              enabled: this.#selected !== undefined,
            },
            ...actions,
            exit,
            { id: "sort", keys: [hintKey("C-s", "ctrl+s")], label: "sort", enabled: true },
          ]
        : this.#focus === "conversation" || this.#focus === "stream"
          ? [
              {
                id: "scroll",
                keys: [
                  hintKey("↑", "up"),
                  hintKey("↓", "down"),
                  hintKey("pg", "pageUp"),
                  hintKey("home", "home"),
                  hintKey("end", "end"),
                ],
                label: "scroll",
                enabled: true,
              },
              pane,
              ...updateSpecs,
              ...actions,
              exit,
            ]
          : this.#focus === "form"
            ? [
                {
                  id: "move",
                  keys: [hintKey("↑", "up"), hintKey("↓", "down")],
                  label: "move",
                  enabled: true,
                },
                { id: "fields", keys: [hintKey("tab", "tab")], label: "fields", enabled: true },
                ...updateSpecs,
                {
                  id: "submit",
                  keys: [enterHintKey(this.#form?.activeMultiline() === true)],
                  label: "submit",
                  enabled: true,
                },
                {
                  id: "discuss",
                  keys: [hintKey("C-d", "ctrl+d")],
                  label: "discuss",
                  enabled: this.#form?.askInfo() !== undefined,
                },
                ...actions,
                { id: "back", keys: [hintKey("esc", "escape")], label: "back", enabled: true },
                { id: "pick", keys: [hintKey("space", "space")], label: "pick", enabled: true },
              ]
            : [pane, ...updateSpecs, ...actions, exit];
    if (this.#selection !== undefined) {
      const copyFocus = this.#focus === "threads" || this.#focus === "conversation" || this.#focus === "stream";
      specs.unshift(
        { id: "copy", keys: [hintKey("alt+c", "alt+c")], label: "copy", enabled: copyFocus },
        { id: "clear", keys: [hintKey("esc", "escape")], label: "clear", enabled: true },
      );
    }
    if (this.#focus !== "form" && this.#threads().some(thread => activeFormMessage(thread) !== undefined)) {
      const planChoice = this.#threads().some(thread => activeFormMessage(thread)?.choice === "plan");
      specs.push({
        id: "cue-form",
        keys: [hintKey("C-f", "ctrl+f")],
        label: planChoice ? "plan review" : "ask form",
        enabled: true,
      });
    }
    return specs;
  }

  /** The `ctrl-u` hint only when the key does something: a board thread and the wiring seam. */
  #updateHint(): HintSpec | undefined {
    const thread = this.#thread();
    if (!thread || thread.kind === "irc" || this.#deps.requestUpdate === undefined) return undefined;
    return { id: "update", keys: [hintKey("C-u", "ctrl+u")], label: "request update", enabled: true };
  }

  /** The `ctrl-t` hint only when the key does something: a board thread and the wiring seam. */
  #deadlineHint(): HintSpec | undefined {
    const thread = this.#thread();
    if (thread === undefined || thread.kind === "irc" || this.#deps.toggleDeadlines === undefined) return undefined;
    return {
      id: "timer",
      keys: [hintKey("C-t", "ctrl+t")],
      label: thread.deadlineMuted === true ? "unmute timer" : "mute timer",
      enabled: true,
    };
  }

  /** Clicking the `sort <mode>` run flips the mode exactly like ctrl-s. */
  #sortClick(event: BoardMouseEvent): boolean {
    if (!event.leftClick || event.row !== 0) return false;
    const { sort } = this.#frameStatusLayout(this.#lastWidth);
    if (sort === undefined || event.col < sort.start || event.col >= sort.end) return false;
    this.#toggleSort();
    return true;
  }

  #toggleSort(): void {
    this.#sort = this.#sort === "created" ? "activity" : "created";
    // The reorder moves the selected card, so rebuild the order before revealing it.
    this.#threadsCache = undefined;
    const order = this.#sort === "created" ? "oldest first" : "most recent first";
    this.#showNotice(`ViBoard: thread order: ${this.#sort} (${order}).`, this.#selected);
    this.#revealSelection();
    this.#deps.host.requestRender();
  }

  /** Dispatch a footer hint press through the board's key path; false when no hint is under the pointer. */
  #footerHintAt(event: BoardMouseEvent): boolean {
    if (!event.leftClick || event.row !== this.#footerRow()) return false;
    const { rects } = this.#footerLayout(Math.max(1, this.#lastWidth - 2));
    const hit = hintAt(rects, 0, event.col);
    if (hit === undefined) return false;
    const key = this.#hintPress(this.#footerHintSpecs(), hit);
    if (key !== undefined) {
      this.#handleKey(key.press);
      this.#deps.host.requestRender();
    }
    return true;
  }

  /** Resolve a laid-out hint hit to its key press; disabled specs and missing keys stay inert. */
  #hintPress(
    specs: readonly HintSpec[],
    hit: { specId: string; keyIndex: number },
  ): HintKey | undefined {
    const spec = specs.find(candidate => candidate.id === hit.specId);
    if (spec === undefined || !spec.enabled) return undefined;
    return spec.keys[hit.keyIndex];
  }
}
