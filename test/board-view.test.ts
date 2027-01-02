import { describe, expect, test, vi } from "bun:test";
import { computed, createRoot, signal } from "@oh-my-pi/pi-tui";
import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";
import { presetSymbols, ThemeSymbols } from "@oh-my-pi/pi-tui/theme/symbols";
import { hexToOklch, hueDistance, oklchToHex } from "@oh-my-pi/pi-utils";
import { fgSgr } from "@oh-my-pi/pi-tui/theme/color";
import { loadThemeSync } from "@oh-my-pi/pi-tui/theme/loader";
import { sessionAccentHex, sessionAccentStops } from "../src/tui/accent";
import { formTextPalette } from "../src/tui/form";
import { sliceWithWidth, visibleWidth } from "../src/tui/text";
import { fakeTheme, hostMarkdown, plainMarkdown } from "./helpers/tui";
import {
  BoardView,
  cardIndexAt,
  cardLines,
  type BoardViewDeps,
  type BoardViewHost,
  type BoardViewResult,
  type PaneFocus,
  type PendingReply,
  threadTitle,
  threadTitleParts,
  threadCostText,
  threadStatus,
  threadKindLabel,
  plainSummary,
  summaryText,
  conversationLines,
} from "../src/board-view";
import {
  applyEvent,
  type BudgetCaps,
  buildAdvisorEvent,
  buildCloseRequestEvent,
  buildCloseEvent,
  buildCreateEvent,
  buildDecisionEvent,
  buildProposeEvent,
  buildPromoteEvent,
  buildOpenEvent,
  buildPostEvent,
  buildQuestionCloseRequestEvent,
  buildQuestionEvent,
  buildTrimEvent,
  budgetState,
  buildReplyEvent,
  buildTodoThreadEvent,
  closeRequestHtml,
  COMPACTION_LABEL,
  createBoard,
  formatFormInput,
  MAX_HTML,
  MAX_QUESTION_ANSWER,
  PANE_SHAPE_MIRROR_KEY,
  questionLinksFor,
  questionLockText,
  rebuildBoard,
  REVIEW_REQUEST,
  REVIEW_ROW,
  type BoardState,
  type Message,
  type PaneShape,
  type Thread,
  type ThreadSort,
} from "../src/state";
import { blendHex } from "../src/tui/theme";
import { DEFAULT_COMPOSER_SETTINGS, type ComposerSettings } from "../src/composer";
import type { ContextDetailSnapshot } from "../src/context-detail";
import { PLAN_OFFER_TEXT, planChoiceHtml, planOfferHtml, planQuestionFormHtml } from "../src/plan";
import { cloneTodoPhases, todoTaskBudgetView, type TodoLedgerEntry, type TodoPhase } from "../src/todo";
import type { TaskBudgetView } from "../src/todo";
import type { PaneLayout } from "../src/settings";
import { DEFAULT_STATUS_SETTINGS, type BoardStatusFacts, type StatusSettings } from "../src/status";
import { DEFAULT_STYLE_SETTINGS, type StyleSettings } from "../src/style";
import { StreamFeed, type StreamSnapshot } from "../src/stream";
import {
  COMPACT_DELETE_MS,
  COMPACT_LANDING_MS,
  COMPACT_MARQUEE_STEP_MS,
  COMPACT_SCAN_CELLS,
  COMPACT_SCAN_STEP_MS,
  type CompactMap,
  type CompactRun,
} from "../src/compaction";

const identityTheme = fakeTheme();
// Emits real SGR so a test can inspect how the board re-balances styles around a junction.
const ansiTheme = fakeTheme({
  fg: (color: string, text: string) => `\x1b[38;5;${color === "borderAccent" ? 33 : 240}m${text}\x1b[39m`,
});
// Distinct SGR per stream color; only assistantMessageText is declared, like a host theme.
const streamTheme = fakeTheme({
  fg: (color: string, text: string) =>
    `\x1b[38;5;${color === "thinkingText" ? 141 : color === "assistantMessageText" ? 42 : 240}m${text}\x1b[39m`,
  style: (tokens: string | undefined, text: string) =>
    `\x1b[38;5;${tokens?.includes("thinkingText") ? 141 : tokens?.includes("assistantMessageText") ? 42 : 240}m${text}\x1b[39m`,
  has: (color: string) => color === "assistantMessageText",
});
/** Markdown seam that applies the style tokens the board asks for, as the host renderer does. */
function sgrMarkdown(text: string, width: number, theme: Theme, textStyle?: string): readonly string[] {
  const rows = plainMarkdown(text, width);
  if (textStyle === undefined) return rows;
  return rows.map(row => (textStyle.split(" ").includes("em") ? `\x1b[3m${theme.style(textStyle, row)}\x1b[23m` : theme.style(textStyle, row)));
}
// Distinct SGR per frame color so segment and border styling can be told apart.
const FRAME_COLORS: Record<string, number> = {
  accent: 33,
  borderAccent: 33,
  muted: 240,
  statusLineSubagents: 141,
  statusLineSep: 244,
  borderMuted: 238,
  dim: 244,
  warning: 202,
  success: 42,
  error: 196,
  statusLineModel: 111,
  customMessageLabel: 45,
  text: 250,
};
// Hex tokens feed the brand gradient, the junction glow and the lifted money green.
const FRAME_HEX: Record<string, string> = {
  accent: "#ff2fd6",
  borderAccent: "#3b82f6",
  borderMuted: "#303030",
  success: "#00ff00",
  border: "#4b5563",
};
const frameTheme = fakeTheme({
  has: () => true,
  hex: (color: string) => FRAME_HEX[color] ?? "#e5e5e7",
  fg: (color: string, text: string) => `\x1b[38;5;${FRAME_COLORS[color] ?? 250}m${text}\x1b[39m`,
});
/** Colour-capable theme with distinct role tokens; the session accent derives from the name. */
const ACCENT_NAME = "Fix context rows";
const speakerTheme = fakeTheme({
  has: () => true,
  hex: (color: string) => FRAME_HEX[color] ?? "#e5e5e7",
  fg: (color: string, text: string) =>
    `\x1b[38;5;${color === "accent" ? 33 : color === "userMessageText" ? 45 : color === "muted" ? 240 : 250}m${text}\x1b[39m`,
});

const FORM_HTML = [
  "<form><fieldset><legend>Deployment</legend>",
  "<p>Which database?</p>",
  '<label><input type="radio" name="db" value="sqlite"> SQLite</label>',
  '<label><input type="radio" name="db" value="postgres"> Postgres</label>',
  "</fieldset></form>",
].join("");

function open(state: BoardState, title: string, text: string, at: number, html?: string): string {
  const event = buildOpenEvent(state, title, text, html, at);
  applyEvent(state, event);
  return event.id;
}

function post(state: BoardState, id: string, text: string, at: number, html?: string): void {
  applyEvent(state, buildPostEvent(id, text, html, at));
}

function create(state: BoardState, title: string, at: number): string {
  const event = buildCreateEvent(state, title, at);
  applyEvent(state, event);
  return event.id;
}

function compactMapFixture(): CompactMap {
  return {
    window: 10_000,
    used: 5_000,
    free: 4_000,
    buffer: 1_000,
    segments: [
      { id: "system-prompt", label: "System Prompt", tokens: 1_000 },
      { id: "assistant-messages", label: "Assistant Messages", tokens: 4_000 },
    ],
  };
}

/** All ten host categories plus the buffer and free rows, for the wrapped key's tiers. */
function compactCategoryMap(): CompactMap {
  return {
    window: 100_000,
    used: 55_000,
    free: 30_000,
    buffer: 15_000,
    segments: [
      { id: "system-prompt", label: "System Prompt", tokens: 6_000 },
      { id: "instruction-files", label: "Instruction Files", tokens: 2_000 },
      { id: "skills", label: "Skills", tokens: 1_000 },
      { id: "built-in-tools", label: "Built-in Tools", tokens: 4_000 },
      { id: "custom-tools", label: "Custom Tools", tokens: 1_500 },
      { id: "user-messages", label: "User / Developer Messages", tokens: 8_000 },
      { id: "assistant-messages", label: "Assistant Messages", tokens: 20_000 },
      { id: "assistant-thinking", label: "Assistant Thinking", tokens: 6_000 },
      { id: "tool-calls", label: "Tool Calls", tokens: 2_500 },
      { id: "tool-output", label: "Tool Output", tokens: 4_000 },
    ],
  };
}

interface HarnessOptions {
  board: BoardState;
  rows?: number;
  drafts?: Map<string, string>;
  paneShapes?: Map<string, PaneShape>;
  now?: () => number;
  initialThreadId?: string;
  initialFocus?: PaneFocus;
  sendReply?: (id: string, text: string, deferred?: boolean) => Promise<{ ok: true } | { ok: false; error: string }>;
  autocomplete?: BoardViewDeps["autocomplete"];
  viBoardCommand?: (text: string, threadId: string) => Promise<boolean> | boolean;
  inlineCommand?: (text: string) => boolean;
  hostCommands?: ReadonlySet<string>;
  handOffComposer?: (text: string) => boolean;
  sendIrcSteer?: (id: string, text: string) => { ok: true } | { ok: false; error: string };
  sendForm?: (id: string, data: Record<string, unknown>) => Promise<{ ok: true } | { ok: false; error: string }>;
  queueCounts?: () => { oversight: number; queued: number };
  queuedReplies?: BoardViewDeps["queuedReplies"];
  /** Held replies pending a row, in queue order; they draw below the conversation, muted. */
  pendingReplies?: () => readonly PendingReply[];
  recallQueued?: (id: string) => string | undefined;
  shipQueued?: (id: string) => Promise<{ ok: true } | { ok: false; error: string } | undefined>;
  queueHint?: (id: string) => "ship" | "recall" | undefined;
  onComposerChange?: () => void;
  createThread?: (title: string) => { ok: true; id: string } | { ok: false; error: string };
  createPlanThread?: (title: string) => { ok: true; id: string } | { ok: false; error: string };
  openQuestion?: BoardViewDeps["openQuestion"];
  stream?: () => StreamSnapshot;
  composer?: ComposerSettings;
  status?: () => BoardStatusFacts;
  statusSettings?: StatusSettings;
  style?: StyleSettings;
  layout?: PaneLayout;
  ircThreads?: () => readonly Thread[];
  ircStream?: (id: string) => StreamSnapshot | undefined;
  updateCountdown?: (threadId: string) => number | undefined;
  countdownMap?: BoardViewDeps["countdownMap"];
  threadActivity?: BoardViewDeps["threadActivity"];
  queuedRepliesByThread?: BoardViewDeps["queuedRepliesByThread"];
  budgetEpoch?: BoardViewDeps["budgetEpoch"];
  threadCost?: BoardViewDeps["threadCost"];
  requestUpdate?: (threadId: string) => void;
  toggleDeadlines?: (threadId: string) => boolean | undefined;
  compact?: () => Promise<void> | void;
  compactRun?: () => CompactRun | undefined;
  shimmer?: BoardViewDeps["shimmer"];
  readContextDetail?: BoardViewDeps["readContextDetail"];
  cancelPendingCompaction?: BoardViewDeps["cancelPendingCompaction"];
  onThreadSelect?: BoardViewDeps["onThreadSelect"];
  factsForThread?: (threadId: string) => BoardStatusFacts | undefined;
  threadSort?: ThreadSort;
  /** Leave the dep unset so the board's own fallback decides the order. */
  omitThreadSort?: boolean;
  budget?: BoardViewDeps["budget"];
  setBudget?: BoardViewDeps["setBudget"];
  todoPhases?: BoardViewDeps["todoPhases"];
  todoLedger?: BoardViewDeps["todoLedger"];
  commitTodo?: BoardViewDeps["commitTodo"];
  todoTaskBudget?: BoardViewDeps["todoTaskBudget"];
  setTodoTaskBudget?: BoardViewDeps["setTodoTaskBudget"];
  onActivity?: BoardViewDeps["onActivity"];
  cwd?: string;
  theme?: Theme;
  /** The extension-owned read record; absent gives this view its own map, baselined on first render. */
  seen?: Map<string, number>;
  markdown?: (text: string, width: number, theme: Theme, textStyle?: string) => readonly string[];
  /** Records clipboard text and returns a settle result; defaults to ok. */
  copy?: BoardViewDeps["copyText"];
  themeEpoch?: () => number;
}

interface Harness {
  view: BoardView;
  deps: BoardViewDeps;
  host: BoardViewHost;
  results: BoardViewResult[];
  saved: Array<[string, string]>;
  /** savePaneShape calls in order; undefined clears the saved override. */
  savedShapes: Array<[string, PaneShape | undefined]>;
  paneShapes: Map<string, PaneShape>;
  sent: Array<[string, string]>;
  /** Sends that carried `deferred: true`, in order. */
  deferredSends: Array<[string, string]>;
  steers: Array<[string, string]>;
  sentForms: Array<[string, Record<string, unknown>]>;
  /** Slash lines the board resolved through each route, in call order. */
  viBoardCalls: string[];
  /** Thread ids handed to the ViBoard command dep, in call order. */
  viBoardThreads: string[];
  inlineCalls: string[];
  handOffs: string[];
  sizes: Array<{ width: number; height: number }>;
  renders: () => number;
  /** Per-render memo probes: the board list and the status facts a frame asks for. */
  boardCalls: () => number;
  statusCalls: () => number;
  setRows: (rows: number) => void;
}

function harness(options: HarnessOptions): Harness {
  let renders = 0;
  const results: BoardViewResult[] = [];
  const saved: Array<[string, string]> = [];
  const savedShapes: Array<[string, PaneShape | undefined]> = [];
  const paneShapes = options.paneShapes ?? new Map<string, PaneShape>();
  const sent: Array<[string, string]> = [];
  const deferredSends: Array<[string, string]> = [];
  const steers: Array<[string, string]> = [];
  const sentForms: Array<[string, Record<string, unknown>]> = [];
  const viBoardCalls: string[] = [];
  const viBoardThreads: string[] = [];
  const inlineCalls: string[] = [];
  const handOffs: string[] = [];
  const sizes: Array<{ width: number; height: number }> = [];
  let boardCalls = 0;
  let statusCalls = 0;
  /** A theme swapped through `deps.theme` counts as a switch for the render caches. */
  let epoch = 0;
  let lastTheme = options.theme ?? identityTheme;
  const seen = options.seen ?? new Map<string, number>();
  const terminal = { rows: options.rows ?? 40, columns: 120 };
  const host: BoardViewHost = {
    terminal,
    requestRender: () => {
      renders += 1;
    },
  };
  const deps: BoardViewDeps = {
    host,
    copyText: options.copy ?? (async () => ({ ok: true })),
    theme: options.theme ?? identityTheme,
    board: () => {
      boardCalls += 1;
      return options.board;
    },
    seenCounts: () => seen,
    markSeen: (id, count) => {
      seen.set(id, count);
    },
    ircThreads: options.ircThreads,
    ircStream: options.ircStream,
    updateCountdown: options.updateCountdown,
    countdownMap: options.countdownMap,
    threadActivity: options.threadActivity,
    queuedRepliesByThread: options.queuedRepliesByThread,
    budgetEpoch: options.budgetEpoch,
    threadCost: options.threadCost,
    requestUpdate: options.requestUpdate,
    toggleDeadlines: options.toggleDeadlines,
    compact: options.compact,
    compactRun: options.compactRun,
    readContextDetail: options.readContextDetail,
    cancelPendingCompaction: options.cancelPendingCompaction,
    onThreadSelect: options.onThreadSelect,
    factsForThread: options.factsForThread,
    budget: options.budget,
    setBudget: options.setBudget,
    todoPhases: options.todoPhases,
    todoLedger: options.todoLedger,
    commitTodo: options.commitTodo,
    todoTaskBudget: options.todoTaskBudget,
    setTodoTaskBudget: options.setTodoTaskBudget,
    onActivity: options.onActivity,
    threadSort: options.omitThreadSort ? undefined : (options.threadSort ?? "created"),
    drafts: () => options.drafts ?? new Map(),
    paneShapes: () => paneShapes,
    savePaneShape: (id, shape) => {
      savedShapes.push([id, shape]);
      if (shape === undefined) paneShapes.delete(id);
      else paneShapes.set(id, shape);
    },
    now: options.now,
    stream: options.stream ?? (() => ({ blocks: [], active: false, updatedAt: undefined })),
    saveDraft: (id, text) => saved.push([id, text]),
    autocomplete: options.autocomplete,
    ...(options.viBoardCommand === undefined
      ? {}
      : {
          viBoardCommand: (text: string, threadId: string) => {
            viBoardCalls.push(text);
            viBoardThreads.push(threadId);
            return options.viBoardCommand!(text, threadId);
          },
        }),
    ...(options.inlineCommand === undefined
      ? {}
      : {
          inlineCommand: (text: string) => {
            inlineCalls.push(text);
            return options.inlineCommand!(text);
          },
        }),
    hostCommands: options.hostCommands,
    ...(options.hostCommands === undefined
      ? {}
      : {
          handOffComposer: (text: string) => {
            handOffs.push(text);
            return options.handOffComposer ? options.handOffComposer(text) : true;
          },
        }),
    sendReply: (id, text, deferred) => {
      sent.push([id, text]);
      if (deferred) deferredSends.push([id, text]);
      return options.sendReply ? options.sendReply(id, text, deferred) : Promise.resolve({ ok: true } as const);
    },
    sendIrcSteer: (id, text) => {
      steers.push([id, text]);
      return options.sendIrcSteer ? options.sendIrcSteer(id, text) : ({ ok: true } as const);
    },
    sendForm: (id, data) => {
      sentForms.push([id, data]);
      return options.sendForm ? options.sendForm(id, data) : Promise.resolve({ ok: true } as const);
    },
    queueCounts: options.queueCounts,
    queuedReplies: options.queuedReplies,
    pendingReplies: options.pendingReplies,
    recallQueued: options.recallQueued,
    shipQueued: options.shipQueued,
    queueHint: options.queueHint,
    onComposerChange: options.onComposerChange,
    createThread: options.createThread,
    createPlanThread: options.createPlanThread,
    openQuestion: options.openQuestion,
    cwd: options.cwd ?? "/tmp/viboard",
    composer: options.composer ?? DEFAULT_COMPOSER_SETTINGS,
    layout: options.layout,
    status:
      options.status === undefined
        ? undefined
        : () => {
            statusCalls += 1;
            return options.status!();
          },
    statusSettings: options.statusSettings,
    style: options.style,
    done: result => results.push(result),
    initialThreadId: options.initialThreadId,
    initialFocus: options.initialFocus,
    markdown: options.markdown ?? hostMarkdown,
    themeEpoch:
      options.themeEpoch ??
      (() => {
        if (deps.theme !== lastTheme) {
          lastTheme = deps.theme;
          epoch += 1;
        }
        return epoch;
      }),
    revision: () => renders,
    shimmer: options.shimmer ?? (() => "classic"),
    onConversationSizeChange: size => sizes.push(size),
  };
  const view = new BoardView(deps);
  view.focused = true;
  return {
    view,
    deps,
    host,
    results,
    saved,
    savedShapes,
    paneShapes,
    sent,
    deferredSends,
    steers,
    sentForms,
    viBoardCalls,
    viBoardThreads,
    inlineCalls,
    handOffs,
    sizes,
    renders: () => renders,
    boardCalls: () => boardCalls,
    statusCalls: () => statusCalls,
    setRows: rows => {
      terminal.rows = rows;
    },
  };
}

function plain(line: string): string {
  // The hardware-cursor marker is zero cells but not zero characters: drop it so column math holds.
  return line.replace(/\x1b_pi:c\x07/g, "").replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
}
/** Glyph at a visible column, so border cells stay addressable beside wide body text. */
function cellAt(line: string, col: number): string {
  let at = 0;
  for (const token of line.matchAll(/\x1b\[([0-9;]*)m|([\s\S])/gu)) {
    const char = token[2];
    if (char === undefined) continue;
    if (at === col) return char;
    at += visibleWidth(char);
  }
  return "";
}
/** SGR active at a visible column, so a test can read one border cell's color. */
function sgrAt(line: string, col: number): string {
  let sgr = "";
  let at = 0;
  for (const token of line.matchAll(/\x1b\[([0-9;]*)m|([\s\S])/gu)) {
    if (token[1] !== undefined) {
      sgr = token[0];
      continue;
    }
    if (at === col) return sgr;
    at += visibleWidth(token[2]!);
  }
  return sgr;
}

/** SGR active at each visible cell of `label`; a per-letter gradient repeats no color. */
function labelSgrs(line: string, label: string): string[] {
  const at = plain(line).indexOf(label);
  const out: string[] = [];
  let sgr = "";
  let col = 0;
  for (const token of line.matchAll(/\x1b\[([0-9;]*)m|([\s\S])/gu)) {
    if (token[1] !== undefined) {
      sgr = token[0];
      continue;
    }
    if (col >= at && col < at + label.length) out.push(sgr);
    col += visibleWidth(token[2]!);
    if (col >= at + label.length) break;
  }
  return out;
}

const SGR_ATTRS: Record<number, string> = { 1: "bold", 3: "italic", 4: "underline", 7: "inverse" };
const SGR_ATTR_OFF: Record<number, string> = { 22: "bold", 23: "italic", 24: "underline", 27: "inverse" };

/**
 * Attributes still active at a visible column, replaying SGR the way a terminal would. Foreground is
 * ignored: every styled segment resets it, so only bold/italic/underline/inverse outlive the pane edge.
 */
function openAttrsAt(line: string, col: number): string[] {
  const active = new Set<string>();
  let at = 0;
  for (const token of line.matchAll(/\x1b\[([0-9;]*)m|([\s\S])/g)) {
    const codes = token[1];
    if (codes !== undefined) {
      const parts = codes.split(";").filter(Boolean).map(Number);
      if (parts.length === 0 || parts.includes(0)) active.clear();
      for (const part of parts) {
        const name = SGR_ATTRS[part];
        const off = SGR_ATTR_OFF[part];
        if (name !== undefined) active.add(name);
        else if (off !== undefined) active.delete(off);
      }
      continue;
    }
    if (at >= col) break;
    at += visibleWidth(token[2]!);
  }
  return [...active].sort();
}

function hasBottomRows(lines: readonly string[]): boolean {
  // In full chrome the separator is three rows from the end; compact chrome ends on its border.
  return lines.length >= 7 && /^[├+]/.test(plain(lines.at(-3)!));
}

function inner(lines: readonly string[]): string[] {
  return hasBottomRows(lines) ? lines.slice(1, -3) : lines.slice(1, -1);
}

/** The bottom row carries the hints (or the marker); the compact shape keeps them in the border. */
function footerText(lines: readonly string[]): string {
  return plain(lines[footerTop(lines)]!);
}

/** The one footer row: the bottom row in full chrome, the border in compact chrome. */
function footerTop(lines: readonly string[]): number {
  return hasBottomRows(lines) ? lines.length - 2 : lines.length - 1;
}

/** The separator row, or -1 when the compact chrome is in force. */
function separatorRow(lines: readonly string[]): number {
  return hasBottomRows(lines) ? lines.length - 3 : -1;
}

/** The plain bottom border. */
function bottomBorderText(lines: readonly string[]): string {
  return plain(lines.at(-1)!);
}

function dividerColumn(lines: readonly string[]): number {
  // The top border always carries the split's down tee; body text can never hide it.
  const top = plain(lines[0]!);
  const tee = top.indexOf("┬");
  if (tee > 0) return tee;
  const text = plain(lines[1]!);
  const unicode = text.indexOf("│", 1);
  return unicode >= 0 ? unicode : text.indexOf("|", 1);
}

/** SGR pointer reports in 0-based board cells (the decoder normalizes terminal coordinates). */
function mousePress(view: BoardView, row: number, col: number, button = 0): void {
  view.handleInput(`\x1b[<${button};${col + 1};${row + 1}M`);
}
function mouseRelease(view: BoardView, row: number, col: number, button = 0): void {
  view.handleInput(`\x1b[<${button};${col + 1};${row + 1}m`);
}
function mouseClick(view: BoardView, row: number, col: number): void {
  mousePress(view, row, col);
  mouseRelease(view, row, col);
}
function mouseDrag(view: BoardView, fromRow: number, fromCol: number, toRow: number, toCol: number): void {
  mousePress(view, fromRow, fromCol);
  view.handleInput(`\x1b[<32;${toCol + 1};${toRow + 1}M`);
  mouseRelease(view, toRow, toCol);
}
function mouseHover(view: BoardView, row: number, col: number): void {
  view.handleInput(`\x1b[<35;${col + 1};${row + 1}M`);
}

/** Body rows carrying a status strip: their frame or divider edge is a junction, not a vertical. */
function stripRows(lines: readonly string[]): number[] {
  const divider = dividerColumn(lines);
  const vertical = plain(lines[1]!)[0];
  return inner(lines).flatMap((line, row) => {
    const cells = plain(line);
    return cells[0] === vertical && cells[divider] === vertical ? [] : [row];
  });
}

function rightText(lines: readonly string[]): string {
  const divider = dividerColumn(lines);
  return inner(lines)
    .map(line => plain(line).slice(divider + 1, -1))
    .join("\n");
}

/** The Input pane's body rows: below its strip, down to the pane's bottom frame. */
function inputRows(lines: readonly string[]): string[] {
  const rows = rightText(lines).split("\n");
  const strip = stripRows(lines).at(-1) ?? -1;
  return rows.slice(strip + 1);
}

/** The compaction overlay's rows in the right pane, header first (found by its label). */
function overlayRows(lines: readonly string[]): string[] {
  const rows = rightText(lines).split("\n");
  const start = rows.findIndex(row => row.includes("Compacting"));
  return start < 0 ? [] : rows.slice(start);
}

/** Category-key short names, as the Stream pane's compaction key spells them. */
const COMPACT_KEY_NAMES = [
  "System",
  "Instruction",
  "Skills",
  "Tools",
  "Custom",
  "User",
  "Assistant",
  "Thinking",
  "Calls",
  "Output",
];

/** The overlay's map block: every Input body row below the header, to the pane's bottom frame. */
function compactMapRows(lines: readonly string[]): string[] {
  return overlayRows(lines).slice(1);
}

/** The Stream pane's body rows in the left column, from the compaction key down. */
function streamBodyRows(lines: readonly string[]): string[] {
  const divider = dividerColumn(lines);
  const left = inner(lines).map(line => plain(line).slice(1, divider));
  const [first = -1, second = left.length] = stripRows(lines);
  return first < 0 ? [] : left.slice(first + 1, second);
}

/** One-line text blocks that overflow the Stream pane at the default 40 rows. */
function streamBlocks(count = 24): Array<{ id: number; kind: "text"; text: string }> {
  return Array.from({ length: count }, (_, index) => ({ id: index + 1, kind: "text", text: `block ${index}` }));
}

/** The compaction key block in the Stream body: its contiguous rows that name a category. */
function compactKeySpan(lines: readonly string[]): { start: number; key: string[] } {
  const body = streamBodyRows(lines);
  const isKey = (row: string): boolean => {
    const text = plain(row);
    return COMPACT_KEY_NAMES.some(name => text.includes(name)) || /^\s*\+\d+ more\s*$/.test(text);
  };
  const start = body.findIndex(isKey);
  if (start < 0) return { start: -1, key: [] };
  const key: string[] = [];
  for (const row of body.slice(start)) {
    if (row.trim() === "") break;
    key.push(row);
  }
  return { start, key };
}

function compactKeyRows(lines: readonly string[]): string[] {
  return compactKeySpan(lines).key;
}

/** The cleared key block sits vertically centered in the Stream body, within a row of balance. */
function expectKeyCenteredInStream(lines: readonly string[]): void {
  const body = streamBodyRows(lines);
  const { start, key } = compactKeySpan(lines);
  expect(key.length).toBeGreaterThan(0);
  expect(start).toBeGreaterThanOrEqual(0);
  const above = body.slice(0, start);
  const below = body.slice(start + key.length);
  expect(above.join("").trim()).toBe("");
  expect(below.join("").trim()).toBe("");
  expect(Math.abs(above.length - below.length)).toBeLessThanOrEqual(1);
}

/** Painted used-category cells (content and message glyphs) across the map block. */
function usedMapCells(lines: readonly string[]): number {
  return compactMapRows(lines)
    .join("")
    .split("")
    .filter(ch => ch === "⛁" || ch === "⛃").length;
}

/** Painted free-context cells (free space, auto-compact buffer, and padding) across the map block. */
function freeMapCells(lines: readonly string[]): number {
  return compactMapRows(lines)
    .join("")
    .split("")
    .filter(ch => ch === "⛶").length;
}

/** Whether any free-context glyph was painted through a theme style (the bracketed marker theme). */
function freeGlyphStyled(lines: readonly string[]): boolean {
  return compactMapRows(lines).some(row => row.includes("[⛶]"));
}

/** Every painted map row spans the Input pane's body width, off by at most the parity cell. */
function expectMapFillsPane(lines: readonly string[]): void {
  // The Input pane's body sits one gutter cell off each frame edge.
  const body = visibleWidth(lines[0]!) - dividerColumn(lines) - 2 - 2;
  const mapRows = compactMapRows(lines).filter(row => row.trim() !== "");
  expect(mapRows.length).toBeGreaterThan(0);
  for (const row of mapRows) {
    const lead = row.length - row.trimStart().length;
    const painted = visibleWidth(row.trim());
    // One glyph per column (plus one gap cell on the wide layout): only the parity cell stays free.
    expect(lead).toBeGreaterThanOrEqual(1);
    expect(lead).toBeLessThanOrEqual(2);
    expect(painted).toBeGreaterThanOrEqual(body - 1);
    expect(painted).toBeLessThanOrEqual(body);
    expect(lead + painted).toBeGreaterThanOrEqual(body);
    expect(lead + painted).toBeLessThanOrEqual(body + 1);
  }
}

function leftText(lines: readonly string[]): string {
  const divider = dividerColumn(lines);
  return inner(lines)
    .map(line => plain(line).slice(1, divider))
    .join("\n");
}

/** The composer's row, after the prompt pip and caret; an empty field shows its placeholder. */
function composerText(lines: readonly string[]): string {
  const row = rightText(lines).split("\n").filter(line => line.includes("❯")).at(-1);
  return row?.slice(row.indexOf("❯") + 1).replace(/[▏█]/gu, "").trim() ?? "";
}

/** Card ids drawn in the Threads list, top to bottom. */
function cardIds(lines: readonly string[]): string[] {
  return [...leftText(lines).matchAll(/\[(t\d+)\]/g)].map(match => match[1]!);
}

/** Threads pane body height: rows above its strip row and the strip's trailing blank row. */
function threadsBodyHeight(lines: readonly string[]): number {
  const strip = inner(lines).findIndex(line => (plain(line)[0] ?? "").match(/[├+]/) !== null);
  return strip < 0 ? 0 : strip - 1;
}

/** A card's five rows (title, two summaries, status, blank), or undefined when one is below the fold. */
function visibleCardRows(lines: readonly string[], id: string): string[] | undefined {
  const rows = leftText(lines).split("\n");
  const at = rows.findIndex(row => row.includes(`[${id}]`));
  return at >= 0 && at + 4 < threadsBodyHeight(lines) ? rows.slice(at, at + 5) : undefined;
}

/** Screen row of the right column's strip: its right side is a pure rule run. */
function conversationBoundary(lines: readonly string[]): number {
  const divider = dividerColumn(lines);
  const row = inner(lines).findIndex(line => /^[─ ]+$/.test(plain(line).slice(divider + 1, -1)));
  return row < 0 ? -1 : row + 1;
}

/** First screen row whose right column carries `needle`, or -1. */
function rightRow(lines: readonly string[], needle: string): number {
  const divider = dividerColumn(lines);
  return lines.findIndex(line => plain(line).slice(divider + 1, -1).includes(needle));
}

/** Scrollbar cells of one column, one per board body row. */
function barCells(lines: readonly string[], side: "left" | "right"): string[] {
  const divider = dividerColumn(lines);
  return inner(lines).map(line => {
    const cells = plain(line);
    // Every pane's scrollbar owns its last column, against the frame.
    return side === "left"
      ? (cells.slice(1, divider).at(-1) ?? "")
      : (cells.slice(divider + 1, -1).at(-1) ?? "");
  });
}

/** Terminal column (1-based, as the mouse protocol counts) of a column's scrollbar cell. */
function barColumn(lines: readonly string[], side: "left" | "right"): number {
  const divider = dividerColumn(lines);
  const row = plain(lines[1]!);
  return side === "left" ? visibleWidth(row.slice(0, divider)) : visibleWidth(row) - 1;
}

/** A pane's scrollbar rows: its leading run of track and thumb cells, up to the blank pad row. */
function barRows(cells: readonly string[]): number[] {
  const rows: number[] = [];
  for (const [row, cell] of cells.entries()) {
    if (cell !== "│" && cell !== "█") break;
    rows.push(row);
  }
  return rows;
}

/** The stream pane's scrollbar rows: its run ends at the column's last body row, above the pad. */
function lastBarRows(cells: readonly string[]): number[] {
  const rows: number[] = [];
  for (let row = cells.length - 2; row >= 0; row -= 1) {
    if (cells[row] !== "│" && cells[row] !== "█") break;
    rows.unshift(row);
  }
  return rows;
}

function tabToForm(view: BoardView): void {
  for (let step = 0; step < 4 && view.focus !== "form"; step += 1) view.handleInput("\t");
  expect(view.focus).toBe("form");
}

describe("board view", () => {
  test("renders exactly the terminal height with the fullscreen frame and 34/66 split", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const h = harness({ board });
    const lines = h.view.render(120);
    expect(lines).toHaveLength(40);
    expect(lines[0]!.startsWith("╭")).toBe(true);
    expect(lines[0]).toContain("ViBoard");
    expect(lines[0]).toContain("┬");
    expect(lines.at(-1)!.startsWith("╰")).toBe(true);
    // The bottom chrome is a separator, the hints/marker row and a plain border.
    const divider = dividerColumn(lines);
    const separator = plain(lines.at(-3)!);
    expect(separator.startsWith("├")).toBe(true);
    expect(separator.endsWith("┤")).toBe(true);
    expect(separator.split("┴")).toHaveLength(2);
    expect(separator.indexOf("┴")).toBe(divider);
    expect(cellAt(lines.at(-4)!, divider)).toBe("│");
    expect(plain(lines.at(-2)!)).toMatch(/^│.*│$/u);
    expect(plain(lines.at(-1)!)).not.toContain("┴");
    expect(divider).toBeGreaterThan(0);
    expect(plain(lines[0]!)).toContain("📁 /tmp/viboard");
    expect(rightText(lines)).toContain("first");
    expect(leftText(lines)).toContain("One");
    // The removed Threads title lives on as the frame's sort segment.
    expect(plain(lines[0]!)).toContain("sort created");
    for (const line of inner(lines)) {
      expect(/^[│├]/.test(line)).toBe(true);
      expect(/[│┤]$/.test(line)).toBe(true);
      expect(visibleWidth(line)).toBe(120);
    }
  });

  for (const width of [85, 120]) {
    test(`the bottom chrome is separator, bottom row and plain border at ${width} columns`, () => {
      const board = createBoard();
      open(board, "One", "first", 1_000);
      const lines = harness({ board }).view.render(width);
      const divider = dividerColumn(lines);
      const sep = separatorRow(lines);
      expect(lines).toHaveLength(40);
      for (const line of lines) expect(visibleWidth(line)).toBe(width);
      expect(plain(lines[0]!).indexOf("┬")).toBe(divider);
      expect(cellAt(lines[stripRows(lines)[0]! + 1]!, divider)).toBe("┼");
      expect(plain(lines[sep]!).indexOf("┴")).toBe(divider);
      expect(plain(lines[sep]!).startsWith("├")).toBe(true);
      expect(plain(lines[sep]!).endsWith("┤")).toBe(true);
      expect(plain(lines[footerTop(lines)]!).startsWith("│")).toBe(true);
      expect(plain(lines[footerTop(lines)]!).endsWith("│")).toBe(true);
      expect(plain(lines.at(-1)!)).toMatch(/^╰─+╯$/u);
      expect(plain(lines.at(-1)!)).not.toContain("┴");
    });
  }

  test("tiny terminals keep the compact chrome", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    for (const rows of [2, 4, 6]) {
      const lines = harness({ board, rows }).view.render(80);
      expect(lines).toHaveLength(rows);
      expect(separatorRow(lines)).toBe(-1);
      expect(footerText(lines)).toBe(plain(lines.at(-1)!));
      // At two rows the zero-height strip row collapses onto the border, so only taller compact
      // frames keep clean corners; the footer itself always owns the last row.
      if (rows >= 4) expect(plain(lines.at(-1)!)).toMatch(/^╰.*╯$/u);
      for (const line of lines) expect(visibleWidth(line)).toBe(80);
    }
    const full = harness({ board, rows: 7 }).view.render(80);
    expect(full).toHaveLength(7);
    expect(separatorRow(full)).toBe(4);
    expect(plain(full[4]!).startsWith("├")).toBe(true);
    expect(plain(full[5]!).startsWith("│")).toBe(true);
    expect(plain(full[6]!).startsWith("╰")).toBe(true);
  });

  test("the left column splits the inner height 67/33", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const lines = harness({ board }).view.render(120);
    const body = inner(lines);
    const divider = dividerColumn(lines);
    const streamRow = stripRows(lines)[0]!;
    expect(streamRow).toBeGreaterThan(0);
    expect(streamRow / body.length).toBeGreaterThanOrEqual(0.62);
    expect(streamRow / body.length).toBeLessThanOrEqual(0.66);
    // Both strips start at 67%, so they share one row and the divider joins two rules.
    expect(stripRows(lines)).toHaveLength(1);
    expect(plain(body[streamRow]!).at(0)).toBe("├");
    expect(plain(body[streamRow]!).at(-1)).toBe("┤");
  });

  test("every pane keeps a blank row above its bottom content", () => {
    const board = createBoard();
    for (let index = 1; index <= 8; index += 1) open(board, `T${index}`, `thread ${index}`, 1_000 + index);
    post(board, "t1", Array.from({ length: 40 }, (_, index) => `conversation row ${index}`).join("\n"), 2_000);
    const blocks = Array.from({ length: 24 }, (_, index) => ({
      id: index + 1,
      kind: "tool" as const,
      text: `read src/file-${index}.ts`,
    }));
    const drafts = new Map([["t1", Array.from({ length: 20 }, (_, index) => `draft row ${index}`).join("\n")]]);
    const lines = harness({
      board,
      rows: 41,
      drafts,
      initialThreadId: "t1",
      initialFocus: "input",
      stream: () => ({ blocks, active: false, updatedAt: undefined }),
    }).view.render(120);
    const divider = dividerColumn(lines);
    const body = inner(lines).map(plain);
    const sides = [
      (row: string): string => row.slice(1, divider),
      (row: string): string => row.slice(divider + 1, -1),
    ];
    const strip = stripRows(lines)[0]!;
    expect(strip).toBeGreaterThan(0);
    // No title rows: upper panes start with content, lower ones right under the strips.
    expect(body[0]!.slice(1, divider)).toContain("T1");
    expect(body[0]!.slice(divider + 1, -1)).toContain("conversation row");
    expect(body[strip + 1]!.slice(1, divider).trim()).not.toBe("");
    expect(body[strip + 1]!.slice(divider + 1, -1).trimStart()).toStartWith("❯");
    // The removed pane titles are gone from the whole frame.
    expect(leftText(lines)).not.toContain("Threads ·");
    expect(leftText(lines)).not.toContain("Stream ·");
    expect(rightText(lines)).not.toContain("Input");
    // Upper panes end blank above the shared strip row, content on the row before.
    for (const side of sides) {
      expect(side(body[strip - 1]!).trim()).toBe("");
      expect(side(body[strip - 2]!).trim()).not.toBe("");
    }
    // Lower panes: Stream ends blank above the separator; Input ends on the budget bar with a rule above it
    // and a blank spacer above the rule.
    const last = body.length - 1;
    expect(sides[0]!(body[last]!).trim()).toBe("");
    expect(sides[0]!(body[last - 1]!).trim()).not.toBe("");
    expect(sides[1]!(body[last]!)).toContain("budget  tokens");
    const ruleRow = sides[1]!(body[last - 1]!);
    expect(ruleRow.trim()).toMatch(/^─+$/);
    expect(ruleRow.length).toBe(sides[1]!(body[last]!).length);
    expect(sides[1]!(body[last - 2]!).trim()).toBe("");
    expect(sides[1]!(body[last - 3]!).trim()).not.toBe("");
    expect(plain(lines[body.length + 1]!).startsWith("├")).toBe(true);
    expect(plain(lines[body.length + 2]!).startsWith("│")).toBe(true);
    // A short terminal keeps the Stream row and, at two Input rows, both composer and bar (no spacer).
    const short = harness({ board, rows: 9 }).view.render(120);
    expect(leftText(short)).toContain("no output yet");
    const shortRight = rightText(short).split("\n");
    expect(shortRight.at(-2)).toContain("Reply to this thread");
    expect(shortRight.at(-1)).toContain("budget  tokens");
    // One Input row keeps the composer alone and drops the bar.
    const oneRow = rightText(harness({ board, rows: 7 }).view.render(120));
    expect(oneRow).toContain("Reply to this thread");
    expect(oneRow).not.toContain("budget  tokens");
  });

  for (const width of [120, 85]) {
    test(`Conversation, Input and Stream keep their insets and bar columns at ${width} columns`, () => {
      const board = createBoard();
      const id = open(board, "One", "first", 1_000);
      post(board, id, "second row", 1_001);
      const blocks = [{ id: 1, kind: "text" as const, text: "stream row" }];
      const lines = harness({
        board,
        stream: () => ({ blocks, active: false, updatedAt: undefined }),
        initialFocus: "input",
      }).view.render(width);
      const divider = dividerColumn(lines);
      const body = inner(lines).map(line => plain(line));
      const left = body.map(line => line.slice(1, divider));
      const right = body.map(line => line.slice(divider + 1, -1));
      const strips = stripRows(lines);
      expect(strips).toHaveLength(1);
      const strip = strips[0]!;
      // Conversation: every content row keeps its first cell blank, then the body's own indents.
      for (let row = 0; row < strip - 1; row += 1) expect(right[row]![0]).toBe(" ");
      // The same blank cell now sits against the right frame: one blank between the text and the bar, and
      // the always-on bar owns the pane's last column, directly against the frame.
      for (let row = 0; row < strip - 1; row += 1) {
        expect(right[row]!.at(-2)).toBe(" ");
        expect(/[│█]/.test(right[row]!.at(-1) ?? "")).toBe(true);
      }
      expect(right[0]!.indexOf("Director ·")).toBe(1);
      const secondHeader = right.findIndex((row, at) => at > 0 && at < strip - 1 && row.includes("Director ·"));
      expect(secondHeader).toBeGreaterThan(0);
      expect(right[secondHeader]!.indexOf("Director ·")).toBe(1);
      const messageRow = right.findIndex((row, at) => at > 0 && at < strip - 1 && row.includes("second row"));
      expect(messageRow).toBeGreaterThan(0);
      // The markdown body keeps its 2-space indent, one cell further right.
      expect(right[messageRow]!.indexOf("second row")).toBe(3);
      // Stream: every content row keeps the blank first cell and its text starts one cell in.
      for (let row = strip + 1; row < body.length - 1; row += 1) {
        expect(left[row]![0]).toBe(" ");
        expect(left[row]!.at(-1)).toBe(" ");
      }
      const streamRow = left.findIndex((row, at) => at > strip && row.includes("stream row"));
      expect(streamRow).toBeGreaterThan(strip);
      expect(left[streamRow]!.indexOf("stream row")).toBe(1);
      // Input: the pip sits one cell in, and every row keeps both blank gutter cells.
      for (let row = strip + 1; row < body.length - 1; row += 1) {
        expect(right[row]![0]).toBe(" ");
        expect(right[row]!.at(-1)).toBe(" ");
      }
      const pipRow = right.findIndex((row, at) => at > strip && row.includes("❯"));
      expect(pipRow).toBeGreaterThan(strip);
      expect(right[pipRow]!.indexOf("❯")).toBe(1);
      // Frame rows keep their geometry: the strips still start on the divider rule, not an inset cell.
      const stripRow = plain(inner(lines)[strip]!);
      expect(stripRow.startsWith("├─")).toBe(true);
      expect(stripRow[divider]).toBe("┼");
      expect(stripRow[divider + 1]).toBe("─");
      expect(plain(lines[0]!).startsWith("╭")).toBe(true);
      expect(plain(lines.at(-1)!).startsWith("╰")).toBe(true);
      for (const line of lines) expect(visibleWidth(line)).toBe(width);
    });
  }

  for (const width of [120, 85]) {
    test(`the form's field blocks sit one cell inside both frames at ${width} columns`, () => {
      const board = createBoard();
      const id = open(board, "Pick", "Pick one", 10, FORM_HTML);
      const lines = harness({ board, rows: 63, initialThreadId: id, initialFocus: "input" }).view.render(width);
      const divider = dividerColumn(lines);
      const row = plain(lines[rightRow(lines, "┤ discuss ├─ Which database?")]!);
      // Left edge: one blank pane cell, then the block's corner.
      expect(row[divider + 1]).toBe(" ");
      expect(row[divider + 2]).toBe("╭");
      // Right edge: the corner, then one blank cell before the frame.
      expect(row[width - 3]).toBe("╮");
      expect(row[width - 2]).toBe(" ");
      expect(row[width - 1]).toBe("│");
      // The title row starts in that same gutter, on the pane's first body row.
      const title = plain(lines[rightRow(lines, "Form ·")]!);
      expect(title[divider + 1]).toBe(" ");
      expect(title[divider + 2]).toBe("F");
      for (const line of lines) expect(visibleWidth(line)).toBe(width);
    });
  }

  test("Threads rows keep their card gutter and gain no pane inset", () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    open(board, "Two", "second", 20);
    const lines = harness({ board, initialThreadId: id, initialFocus: "threads" }).view.render(120);
    const divider = dividerColumn(lines);
    const rows = inner(lines).map(line => plain(line).slice(1, divider));
    // The selected card's bar owns the pane's first cell, then its own one-space gap.
    const selected = rows.find(row => row.includes("[t1]"))!;
    expect(selected.startsWith("▌ [t1] ")).toBe(true);
    // An unselected card keeps the card's own two-space gutter, not a pane inset.
    const other = rows.find(row => row.includes("[t2]"))!;
    expect(other.startsWith("  [t2] ")).toBe(true);
  });

  test("custom pane percentages set the starting layout", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const h = harness({
      board,
      layout: { leftColumnPercent: 50, threadsPercent: 40, conversationPercent: 60 },
    });
    const lines = h.view.render(120);
    const body = inner(lines);
    const divider = dividerColumn(lines);
    expect(divider).toBe(60);
    expect(h.view.conversationSize?.width).toBe(53);
    const [streamRow, inputRow] = stripRows(lines);
    expect(streamRow).toBeGreaterThan(11);
    expect(inputRow).toBeLessThan(25);
    expect(inputRow).toBeGreaterThan(streamRow!);
    // Strips on separate rows keep their tees.
    expect(plain(body[streamRow!]!)[divider]).toBe("┤");
    expect(plain(body[inputRow!]!)[divider]).toBe("├");
  });

  describe("pane shapes", () => {
    const mirrorThread = (id: string): Thread => ({
      id,
      title: `Worker ${id}`,
      status: "open",
      createdAt: 5_000,
      messages: [],
      kind: "irc",
      agentId: id,
    });

    test("a saved shape overrides the baseline on open and unsaved threads use layout defaults", () => {
      const board = createBoard();
      open(board, "Saved", "first", 1_000);
      open(board, "Default", "second", 2_000);
      const paneShapes = new Map<string, PaneShape>([
        ["t1", { leftColumnPercent: 50, threadsPercent: 50, conversationPercent: 50 }],
      ]);
      const saved = harness({ board, paneShapes, initialThreadId: "t1" });
      const savedLines = saved.view.render(120);
      expect(dividerColumn(savedLines)).toBe(60);
      const savedStrip = stripRows(savedLines)[0]!;
      const baseline = harness({ board, initialThreadId: "t2" });
      const baselineLines = baseline.view.render(120);
      expect(dividerColumn(baselineLines)).toBe(41);
      expect(stripRows(baselineLines)[0]!).not.toBe(savedStrip);
      expect(saved.savedShapes).toEqual([]);
    });

    test("dragging a divider saves the rounded shape and switching restores each thread's shape", () => {
      const board = createBoard();
      open(board, "One", "first", 1_000);
      open(board, "Two", "second", 2_000);
      const h = harness({ board, initialThreadId: "t1" });
      expect(dividerColumn(h.view.render(120))).toBe(41);
      mouseDrag(h.view, 2, 41, 2, 71);
      expect(h.savedShapes).toEqual([["t1", { leftColumnPercent: 59.75, threadsPercent: 67, conversationPercent: 67 }]]);
      expect(dividerColumn(h.view.render(120))).toBe(71);
      h.view.reveal("t2", "threads");
      expect(dividerColumn(h.view.render(120))).toBe(41);
      h.view.reveal("t1", "threads");
      expect(dividerColumn(h.view.render(120))).toBe(71);
      expect(h.savedShapes).toHaveLength(1);
    });

    test("dragging a strip saves the rounded ratios for the selected thread", () => {
      const board = createBoard();
      open(board, "One", "first", 1_000);
      const h = harness({ board, initialThreadId: "t1" });
      const lines = h.view.render(120);
      const strip = stripRows(lines)[0]! + 1;
      const divider = dividerColumn(lines);
      mouseDrag(h.view, strip, 5, strip + 3, divider);
      expect(h.savedShapes).toEqual([
        ["t1", { leftColumnPercent: 34, threadsPercent: 74.29, conversationPercent: 67 }],
      ]);
      expect(h.paneShapes.get("t1")).toEqual({
        leftColumnPercent: 34,
        threadsPercent: 74.29,
        conversationPercent: 67,
      });
    });

    test("dispose persists a dirty shape that never saw a drag release", () => {
      const board = createBoard();
      open(board, "One", "first", 1_000);
      const h = harness({ board, initialThreadId: "t1" });
      h.view.render(120);
      mousePress(h.view, 2, 41);
      h.view.handleInput("\x1b[<32;72;3M");
      expect(h.savedShapes).toEqual([]);
      h.view.dispose();
      expect(h.savedShapes).toEqual([["t1", { leftColumnPercent: 59.75, threadsPercent: 67, conversationPercent: 67 }]]);
    });

    test("dragging back to the baseline clears the saved override", () => {
      const board = createBoard();
      open(board, "One", "first", 1_000);
      const h = harness({
        board,
        layout: { leftColumnPercent: 50, threadsPercent: 50, conversationPercent: 50 },
        rows: 45,
      });
      expect(dividerColumn(h.view.render(119))).toBe(59);
      mouseDrag(h.view, 2, 59, 2, 70);
      expect(h.savedShapes.at(-1)).toEqual([
        "t1",
        { leftColumnPercent: 59.4, threadsPercent: 50, conversationPercent: 50 },
      ]);
      mouseDrag(h.view, 2, 70, 2, 59);
      expect(h.savedShapes.at(-1)).toEqual(["t1", undefined]);
      expect(h.paneShapes.has("t1")).toBe(false);
      expect(dividerColumn(h.view.render(119))).toBe(59);
    });

    test("IRC mirrors share one saved shape under the worker sentinel", () => {
      const board = createBoard();
      open(board, "Durable", "first", 1_000);
      const mirrorA = mirrorThread("0-Explore");
      const mirrorB = mirrorThread("1-Worker");
      const shared: PaneShape = { leftColumnPercent: 55, threadsPercent: 45, conversationPercent: 55 };
      const durable: PaneShape = { leftColumnPercent: 45, threadsPercent: 60, conversationPercent: 50 };
      const paneShapes = new Map<string, PaneShape>([
        [PANE_SHAPE_MIRROR_KEY, shared],
        ["t1", durable],
      ]);
      const h = harness({
        board,
        ircThreads: () => [mirrorA, mirrorB],
        paneShapes,
        initialThreadId: "0-Explore",
      });
      const first = h.view.render(120);
      expect(dividerColumn(first)).toBe(65);
      const left = leftText(first);
      expect(left).toContain("[0-Explore]");
      expect(left).toContain("[1-Worker]");
      h.view.reveal("1-Worker", "threads");
      expect(dividerColumn(h.view.render(120))).toBe(65);
      h.view.reveal("t1", "threads");
      expect(dividerColumn(h.view.render(120))).toBe(54);
      h.view.reveal("0-Explore", "threads");
      h.view.render(120);
      mouseDrag(h.view, 2, 65, 2, 71);
      expect(h.savedShapes.at(-1)).toEqual([
        PANE_SHAPE_MIRROR_KEY,
        { leftColumnPercent: 59.75, threadsPercent: 45, conversationPercent: 55 },
      ]);
      expect(h.paneShapes.get("t1")).toEqual(durable);
      h.view.reveal("1-Worker", "threads");
      expect(dividerColumn(h.view.render(120))).toBe(71);
      h.view.reveal("t1", "threads");
      expect(dividerColumn(h.view.render(120))).toBe(54);
      h.view.reveal("0-Explore", "threads");
      expect(dividerColumn(h.view.render(120))).toBe(71);
    });

    test("double-click frame reset on a mirror clears the shared shape and leaves durable threads alone", () => {
      const board = createBoard();
      open(board, "Durable", "first", 1_000);
      const mirrorA = mirrorThread("0-Explore");
      const mirrorB = mirrorThread("1-Worker");
      const durable: PaneShape = { leftColumnPercent: 45, threadsPercent: 60, conversationPercent: 50 };
      const paneShapes = new Map<string, PaneShape>([
        [PANE_SHAPE_MIRROR_KEY, { leftColumnPercent: 55, threadsPercent: 45, conversationPercent: 55 }],
        ["t1", durable],
      ]);
      const h = harness({
        board,
        ircThreads: () => [mirrorA, mirrorB],
        paneShapes,
        initialThreadId: "0-Explore",
      });
      const lines = h.view.render(120);
      expect(dividerColumn(lines)).toBe(65);
      mouseClick(h.view, 2, 65);
      mouseClick(h.view, 2, 65);
      expect(h.savedShapes).toEqual([[PANE_SHAPE_MIRROR_KEY, undefined]]);
      expect(h.paneShapes.has(PANE_SHAPE_MIRROR_KEY)).toBe(false);
      expect(h.paneShapes.get("t1")).toEqual(durable);
      expect(dividerColumn(h.view.render(120))).toBe(41);
      expect(h.view.selectedThreadId).toBe("0-Explore");
      h.view.reveal("1-Worker", "threads");
      expect(dividerColumn(h.view.render(120))).toBe(41);
      h.view.reveal("t1", "threads");
      expect(dividerColumn(h.view.render(120))).toBe(54);
    });

    test("shape load and reset rebuild the accent mask for the new divider geometry", () => {
      const board = createBoard();
      open(board, "One", "first", 10);
      open(board, "Two", "second", 11);
      const paneShapes = new Map<string, PaneShape>([
        ["t1", { leftColumnPercent: 55, threadsPercent: 67, conversationPercent: 50 }],
        ["t2", { leftColumnPercent: 50, threadsPercent: 67, conversationPercent: 67 }],
      ]);
      const h = harness({
        board,
        paneShapes,
        initialThreadId: "t1",
        initialFocus: "conversation",
        theme: frameTheme,
        status: () => ({ cwd: "/tmp/viboard", sessionName: ACCENT_NAME }),
        style: { ...DEFAULT_STYLE_SETTINGS, frame: { focus: "always" } },
      });
      const ramp = /^\x1b\[38;2;[\d;]+m$/;
      const first = h.view.render(120);
      expect(dividerColumn(first)).toBe(65);
      expect(sgrAt(first[1]!, 65)).toMatch(ramp);
      h.view.reveal("t2", "conversation");
      const loaded = h.view.render(120);
      expect(dividerColumn(loaded)).toBe(60);
      expect(sgrAt(loaded[1]!, 60)).toMatch(ramp);
      mouseClick(h.view, 2, 60);
      mouseClick(h.view, 2, 60);
      const reset = h.view.render(120);
      expect(dividerColumn(reset)).toBe(41);
      expect(sgrAt(reset[1]!, 41)).toMatch(ramp);
      expect(h.view.selectedThreadId).toBe("t2");
    });
  });

  test("ascii symbol preset patches plain junctions", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const ascii = fakeTheme({ symbols: new ThemeSymbols({ preset: "ascii" }) });
    const lines = harness({ board, theme: ascii }).view.render(120);
    const body = inner(lines);
    const divider = dividerColumn(lines);
    const [streamRow] = stripRows(lines);
    expect(lines[0]).toContain("+");
    expect(lines.at(-1)).toContain("+");
    expect(plain(body[streamRow!]!)[divider]).toBe("+");
    expect(plain(body[streamRow!]!)[0]).toBe("+");
    expect(plain(body[streamRow!]!).at(-1)).toBe("+");
    expect(lines.join("\n")).not.toMatch(/[┬┴├┤]/);
    // The prompt pip follows the same preset: ascii `> `, not the unicode angle bracket.
    const inputRow = rightText(lines).split("\n").find(row => row.includes("Reply to this thread"))!;
    expect(inputRow.trimStart().startsWith(">")).toBe(true);
  });

  test("a shared strip row crosses into the outer frame and the column divider", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const lines = harness({ board }).view.render(120);
    const body = inner(lines);
    const divider = dividerColumn(lines);
    const streamRow = stripRows(lines)[0]!;
    expect(plain(body[streamRow]!)[0]).toBe("├");
    expect(plain(body[streamRow]!)[divider]).toBe("┼");
    expect(plain(body[streamRow]!).at(-1)).toBe("┤");
  });

  test("the divider ends at the continuous bottom border in every focus", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const muted = `\x1b[38;5;${FRAME_COLORS.borderMuted!}m`;
    for (const initialFocus of ["threads", "conversation", "input"] as const) {
      const lines = harness({
        board,
        theme: frameTheme,
        status: () => ({ cwd: "/tmp/viboard", sessionName: ACCENT_NAME }),
        initialFocus,
      }).view.render(120);
      const divider = dividerColumn(lines);
      const strip = stripRows(lines)[0]!;
      const body = plain(inner(lines)[strip]!);
      expect(cellAt(lines[0]!, divider)).toBe("┬");
      expect(cellAt(lines[1]!, divider)).toBe("│");
      // The separator carries the tee; the divider's last vertical sits above it.
      expect(cellAt(lines.at(-3)!, divider)).toBe("┴");
      expect(cellAt(lines.at(-4)!, divider)).toBe("│");
      expect(plain(lines.at(-1)!)).not.toContain("┴");
      expect(body[0]).toBe("├");
      expect(body[divider]).toBe("┼");
      expect(body.at(-1)).toBe("┤");
      // Input focus leaves the top junction unlit: the glyph stays, painted with the frame's chrome.
      if (initialFocus === "input") expect(sgrAt(lines[0]!, divider)).toBe(muted);
      else expect(sgrAt(lines[0]!, divider)).not.toBe(muted);
    }
  });

  test("a Stream strip with no model leaves no gap in its rule run", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    for (const width of [120, 85]) {
      const lines = harness({
        board,
        theme: frameTheme,
        status: () => ({ cwd: "/tmp/viboard", sessionName: ACCENT_NAME }),
        initialFocus: "input",
      }).view.render(width);
      const divider = dividerColumn(lines);
      const strip = stripRows(lines)[0]!;
      const body = plain(inner(lines)[strip]!);
      // No model, no form, no rate: the strip is only its rule run.
      expect(body.slice(0, divider)).toBe(`├─ ${"─".repeat(divider - 3)}`);
      expect(body[divider - 1]).toBe("─");
      expect(body[divider]).toBe("┼");
    }
  });

  test("a no-model Stream strip keeps its rule beside a form marker or a live rate", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, FORM_HTML);
    const stripLeft = (lines: readonly string[]): string => {
      const divider = dividerColumn(lines);
      return plain(inner(lines)[stripRows(lines)[0]!]!).slice(0, divider);
    };
    for (const width of [120, 85]) {
      const form = harness({
        board,
        theme: frameTheme,
        status: () => ({ cwd: "/tmp/viboard", sessionName: ACCENT_NAME }),
        initialThreadId: t1,
        initialFocus: "input",
      }).view.render(width);
      expect(stripLeft(form)).toMatch(/^├─ ● ask form ─+$/);
      expect(stripLeft(form)).not.toContain("  ");
    }
    const plainBoard = createBoard();
    open(plainBoard, "One", "first", 1_000);
    const rate = harness({
      board: plainBoard,
      theme: frameTheme,
      status: () => ({ cwd: "/tmp/viboard", sessionName: ACCENT_NAME }),
      initialFocus: "input",
      stream: () => ({ blocks: [], active: true, updatedAt: 1, rate: 12.3 }),
    }).view.render(120);
    // The absent model leaves no trailing separator; the rule fills the strip.
    expect(stripLeft(rate)).toMatch(/^├─ ─+┤ 12\.3 t\/s ├─$/);
    expect(stripLeft(rate)).not.toContain("  ");
  });

  test("an overlong strip never puts an ellipsis next to a junction", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const h = harness({
      board,
      status: () => ({
        cwd: "/tmp/viboard",
        model: "m".repeat(80),
        contextPercent: 42,
        contextWindow: 200_000,
        contextTokens: 84_000,
      }),
    });
    const lines = h.view.render(120);
    expect(leftText(lines)).toContain("m".repeat(20));
    for (const line of lines) expect(plain(line)).not.toMatch(/…[┤├┬┴]/);
  });

  test("a junction resets the border style before the row tail", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const lines = harness({ board, theme: ansiTheme }).view.render(120);
    const divider = dividerColumn(lines);
    const streamRow = stripRows(lines)[0]!;
    const raw = inner(lines)[streamRow]!;
    const at = raw.indexOf("┼");
    expect(raw.slice(at)).toStartWith("┼\x1b[39m\x1b[0m");
    const tail = raw.slice(at + "┼\x1b[39m\x1b[0m".length);
    // The tail resumes the strip's own muted rule instead of the junction's accent.
    expect(tail.startsWith("\x1b[38;5;240m")).toBe(true);
  });

  test("frame status shows the running subagent badge after the thread count", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const h = harness({ board, status: () => ({ cwd: "/tmp/viboard", subagents: 3 }) });
    // Wide enough for the whole status run left of the junction.
    const lines = h.view.render(200);
    const top = plain(lines[0]!);
    expect(top).toContain("👥 3");
    expect(top.indexOf("ViBoard")).toBeLessThan(top.indexOf("1 open"));
    expect(top.indexOf("1 open")).toBeLessThan(top.indexOf("sort created"));
    expect(top.indexOf("sort created")).toBeLessThan(top.indexOf("👥 3"));
    expect(top.indexOf("👥 3")).toBeLessThan(top.indexOf("📁 /tmp/viboard"));
    expect(visibleWidth(lines[0]!)).toBe(200);
    expect(plain(h.view.render(120)[0]!)).not.toContain("👥┬");
  });

  test("frame status hides the subagent badge at zero or undefined", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    for (const subagents of [0, undefined]) {
      const h = harness({ board, status: () => ({ cwd: "/tmp/viboard", subagents }) });
      expect(plain(h.view.render(120)[0]!)).not.toContain("👥");
    }
  });

  test("frame status segments keep their own SGR inside the border", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const h = harness({
      board,
      theme: frameTheme,
      status: () => ({ cwd: "/tmp/viboard", subagents: 3 }),
    });
    const raw = h.view.render(200)[0]!;
    // The brand word is a truecolor gradient; the frame prefix and rule stay borderMuted.
    expect(raw).toContain("\x1b[38;5;238m╭─ \x1b[39m\x1b[38;2;");
    expect(raw).toContain("\x1b[38;5;240m1 open\x1b[39m");
    expect(raw).toContain("\x1b[38;5;244m>\x1b[39m");
    expect(raw).toContain("\x1b[38;5;141m👥 3\x1b[39m");
    // The review action moved to the bottom row; the top carries no action run.
    expect(raw).not.toContain("C-r");
    const lines = h.view.render(200);
    expect(lines[footerTop(lines)]!).toContain("\x1b[38;5;244mC-r review & close\x1b[39m");
    expect(plain(raw).endsWith("╮")).toBe(true);
  });

  test("top border paints the brand word in the configured style color", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const h = harness({
      board,
      theme: frameTheme,
      style: { ...DEFAULT_STYLE_SETTINGS, brand: { from: "#00ff00", capBoost: 0 } },
    });
    const raw = h.view.render(200)[0]!;
    // capBoost 0 keeps the first letter at the configured start: green, not the default magenta.
    expect(raw).toContain("\x1b[38;2;0;255;0mV");
    expect(raw).not.toContain("\x1b[38;2;255;47;214mV");
  });

  test("reports conversation markdown body size and notifies only on change", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    const h = harness({ board });
    expect(h.view.conversationSize).toBeUndefined();
    h.view.render(120);
    expect(h.view.conversationSize).toEqual({ width: 72, height: 22 });
    expect(h.sizes).toEqual([{ width: 72, height: 22 }]);
    h.view.render(120);
    expect(h.sizes).toHaveLength(1);
    h.view.render(60);
    expect(h.view.conversationSize).toEqual({ width: 28, height: 22 });
    expect(h.sizes).toEqual([
      { width: 72, height: 22 },
      { width: 28, height: 22 },
    ]);
  });

  test("long body lines wrap without ellipses or lost content", () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    for (let index = 0; index < 8; index++) post(board, id, `line ${index}`, 11 + index);
    const long = "z".repeat(200);
    const cell = "debug ".repeat(20).trim();
    post(
      board,
      id,
      [`| ${cell} | ${cell} |`, "| --- | --- |", `| ${cell} | ${cell} |`, "", "```", long, "```"].join("\n"),
      30,
    );
    const lines = harness({ board }).view.render(120);
    const conversation = rightText(lines);
    expect(conversation).not.toContain("…");
    expect(conversation.match(/z/g)).toHaveLength(long.length);
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(120);
  });

  test("down moves selection and the selected card shows the marker", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    open(board, "Two", "second", 11);
    const h = harness({ board });
    h.view.render(120);
    // Created order: oldest first, so the first thread is selected and down moves to the newer one.
    expect(h.view.selectedThreadId).toBe("t1");
    h.view.handleInput("\x1b[B");
    expect(h.view.selectedThreadId).toBe("t2");
    expect(h.view.render(120).some(line => line.includes("▌ [t2] TOPIC Two"))).toBe(true);
  });

  test("each thread keeps its own draft and switching flushes the previous one", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const t2 = open(board, "Two", "second", 11);
    const drafts = new Map([
      [t1, "draft one"],
      [t2, "draft two"],
    ]);
    const h = harness({ board, drafts, initialThreadId: t2, initialFocus: "input" });
    expect(h.view.render(120).join("\n")).toContain("draft two");
    h.view.handleInput("!");
    h.view.handleInput("\x1b");
    h.view.handleInput("\x1b[A");
    expect(h.view.selectedThreadId).toBe(t1);
    expect(h.saved).toEqual([[t2, "draft two!"]]);
    expect(h.view.render(120).join("\n")).toContain("draft one");
  });

  test("the selected thread's form renders in the Input pane while the Stream stays visible", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, FORM_HTML);
    const h = harness({
      board,
      initialThreadId: t1,
      initialFocus: "input",
      stream: () => ({
        blocks: [{ id: 1, kind: "text" as const, text: "live stream answer" }],
        active: true,
        updatedAt: 1,
      }),
    });
    const lines = h.view.render(120);
    const full = lines.join("\n");
    const input = rightText(lines);
    expect(h.view.focus).toBe("input");
    expect(full).toContain("Which database?");
    expect(input).toContain("SQLite");
    expect(input).toContain("Postgres");
    expect(leftText(lines)).toContain("live stream answer");
    expect(leftText(lines)).not.toContain("SQLite");
    expect(full).not.toContain("❯");
    expect(lines).toHaveLength(40);
  });

  test("an offer form becomes the active form in the Input pane", () => {
    const board = createBoard();
    const id = open(board, "Auth refresh", "plan it", 10);
    applyEvent(board, buildPostEvent(id, PLAN_OFFER_TEXT, planOfferHtml(), 20));
    const h = harness({ board, initialThreadId: id, initialFocus: "input" });
    const lines = h.view.render(120);
    // An operator already typing keeps the composer; the form waits beside it.
    expect(h.view.focus).toBe("input");
    const input = rightText(lines);
    expect(input).toContain("Move it into a plan thread");
    expect(input).toContain("Keep talking here");
    expect(input).not.toContain("plan_offer");
  });

  test("a promoted thread renders as a PLAN card with its history", () => {
    const board = createBoard();
    const id = open(board, "Auth refresh", "plan it", 10);
    applyEvent(board, buildPostEvent(id, "second step", undefined, 20));
    applyEvent(board, buildReplyEvent(id, "operator note", 30));
    applyEvent(board, buildPromoteEvent(id, "local://auth-refresh-plan.md", 40));
    const thread = board.threads.get(id)!;
    expect(threadKindLabel(thread)).toBe("PLAN");
    expect(threadStatus(thread, "Working…")).toEqual({ text: "drafting plan", live: true });
    const lines = harness({ board, initialThreadId: id, initialFocus: "threads" }).view.render(120);
    expect(leftText(lines)).toContain("PLAN");
    expect(rightText(lines)).toContain("second step");
    expect(rightText(lines)).toContain("operator note");
  });

  test("ask and plan forms render inside the Input pane at 120 and 85 in both presets", () => {
    const topic = createBoard();
    const topicId = open(topic, "Topic", "Which?", 10, FORM_HTML);
    const plan = createBoard();
    const planOpen = buildOpenEvent(plan, "Plan", "plan it", undefined, 10, { path: "local://auth-plan.md" });
    applyEvent(plan, planOpen);
    const planId = planOpen.id;
    applyEvent(plan, buildProposeEvent(planId, "local://auth-plan.md", "body", planChoiceHtml(), 20));
    const ascii = fakeTheme({ symbols: new ThemeSymbols({ preset: "ascii" }) });
    const status = () => ({ cwd: "/tmp/viboard", sessionName: "split-probe" });
    for (const theme of [frameTheme, ascii]) {
      for (const [board, id, short, marker] of [
        [topic, topicId, "Which database?", "SQLite"],
        [plan, planId, "Execute the plan now", "Execute"],
      ] as const) {
        for (const width of [120, 85]) {
          const lines = harness({
            board,
            theme,
            status,
            initialThreadId: id,
            initialFocus: "threads",
            stream: () => ({
              blocks: [{ id: 1, kind: "text" as const, text: "stream stays visible" }],
              active: true,
              updatedAt: 1,
            }),
          }).view.render(width);
          const divider = dividerColumn(lines);
          const row = rightRow(lines, short);
          const boundary = conversationBoundary(lines);
          expect(row).toBeGreaterThan(0);
          expect(boundary).toBeGreaterThan(0);
          // The form starts below the Conversation/Input strip and stays inside the pane.
          expect(row).toBeGreaterThan(boundary);
          expect(rightRow(lines, "answered")).toBeGreaterThan(boundary);
          expect(plain(lines[row]!).slice(divider + 1, -1)).toContain(short);
          expect(leftText(lines)).not.toContain(marker);
          expect(leftText(lines)).toContain("stream stays visible");
          for (const line of lines) expect(visibleWidth(line)).toBe(width);
        }
      }
    }
  });

  test("an ask form never moves the Conversation/Input split", () => {
    const board = createBoard();
    const idle = open(board, "Plain", "no form here", 10);
    const topic = open(board, "Topic", "Which?", 11, FORM_HTML);
    const h = harness({
      board,
      status: () => ({ cwd: "/tmp/viboard", sessionName: "split-probe" }),
      initialThreadId: idle,
      initialFocus: "input",
    });
    const before = conversationBoundary(h.view.render(120));
    expect(before).toBeGreaterThan(0);
    clickText(h.view, "Topic");
    const opened = h.view.render(120);
    expect(conversationBoundary(opened)).toBe(before);
    const question = opened.findIndex(line => plain(line).includes("Which database?"));
    expect(question).toBeGreaterThan(before);
    expect(question).toBeLessThan(opened.length - 1);
    tabToForm(h.view);
    h.view.handleInput("\x1b");
    expect(conversationBoundary(h.view.render(120))).toBe(before);
  });

  test("an ask form keeps the split through submit", async () => {
    const board = createBoard();
    const idle = open(board, "Plain", "no form here", 10);
    const topic = open(board, "Topic", "Which?", 11, FORM_HTML);
    const h = harness({
      board,
      rows: 63,
      status: () => ({ cwd: "/tmp/viboard", sessionName: "split-probe" }),
      initialThreadId: idle,
      initialFocus: "input",
    });
    const before = conversationBoundary(h.view.render(120));
    clickText(h.view, "Topic");
    expect(conversationBoundary(h.view.render(120))).toBe(before);
    tabToForm(h.view);
    h.view.handleInput("\x1b[B");
    h.view.handleInput("\r");
    h.view.handleInput("\r");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.sentForms).toEqual([[topic, { db: "postgres" }]]);
    expect(conversationBoundary(h.view.render(120))).toBe(before);
  });

  test("a plan review form keeps the split and stays inside the Input pane", () => {
    const board = createBoard();
    const idle = open(board, "Plain", "no form here", 10);
    const planOpen = buildOpenEvent(board, "Plan", "plan it", undefined, 11, { path: "local://auth-plan.md" });
    applyEvent(board, planOpen);
    applyEvent(board, buildProposeEvent(planOpen.id, "local://auth-plan.md", "body", planChoiceHtml(), 20));
    const h = harness({
      board,
      status: () => ({ cwd: "/tmp/viboard", sessionName: "split-probe" }),
      initialThreadId: idle,
      initialFocus: "input",
    });
    const before = conversationBoundary(h.view.render(120));
    clickText(h.view, "Plan");
    const opened = h.view.render(120);
    expect(conversationBoundary(opened)).toBe(before);
    expect(rightRow(opened, "Plan review")).toBeGreaterThan(before);
    expect(rightText(opened)).toContain("answered");
    expect(plain(opened.join("\n"))).not.toContain("Reply to this thread");
  });

  test("a long form scrolls inside the Input pane instead of growing it", () => {
    const options = Array.from(
      { length: 12 },
      (_, index) => `<label><input type="radio" name="q${index}" value="a${index}"> Option ${index}</label>`,
    ).join("");
    const board = createBoard();
    const idle = open(board, "Plain", "no form here", 10);
    open(board, "Long", "Pick one", 11, `<form><p>Long form</p>${options}</form>`);
    const h = harness({
      board,
      status: () => ({ cwd: "/tmp/viboard", sessionName: "split-probe" }),
      initialThreadId: idle,
      initialFocus: "input",
    });
    const before = conversationBoundary(h.view.render(120));
    clickText(h.view, "Long");
    const first = h.view.render(120);
    expect(conversationBoundary(first)).toBe(before);
    expect(rightRow(first, "Form")).toBeGreaterThan(before);
    const top = rightRow(first, "┤ discuss ├");
    expect(top).toBeGreaterThan(before);
    expect(rightRow(first, "╰")).toBeLessThan(first.length - 1);
    tabToForm(h.view);
    for (let step = 0; step < 6; step += 1) h.view.handleInput("\t");
    const second = h.view.render(120);
    expect(conversationBoundary(second)).toBe(before);
    expect(rightRow(second, "┤ discuss ├")).toBeGreaterThan(before);
    expect(rightRow(second, "╰")).toBeLessThan(second.length - 1);
  });

  test("a form draws from the Input pane's first row and leaves the split alone", () => {
    const options = Array.from(
      { length: 12 },
      (_, index) => `<label><input type="radio" name="q${index}" value="a${index}"> Option ${index}</label>`,
    ).join("");
    const forms = [
      ["Tall", `<form><p>Tall form</p>${options}</form>`, "Option 0"],
      [
        "Short",
        '<form><p>Short form</p><label><input type="radio" name="a" value="x"> X</label><label><input type="radio" name="a" value="y"> Y</label></form>',
        "○ Y",
      ],
    ] as const;
    for (const [title, html, marker] of forms) {
      const board = createBoard();
      const idle = open(board, "Plain", "no form here", 10);
      open(board, title, "Pick one", 11, html);
      const h = harness({
        board,
        rows: 63,
        status: () => ({ cwd: "/tmp/viboard", sessionName: "split-probe" }),
        initialThreadId: idle,
        initialFocus: "input",
      });
      const before = conversationBoundary(h.view.render(120));
      clickText(h.view, title);
      const lines = h.view.render(120);
      expect(conversationBoundary(lines)).toBe(before);
      // The form's title is the Input pane's first body row; its rows follow, then the pane pads.
      expect(rightRow(lines, "answered")).toBe(stripRows(lines)[0]! + 2);
      expect(rightText(lines)).toContain(marker);
    }
  });

  test("a plan review textarea keeps its wrapped text contiguous", () => {
    const text =
      "Change the plan to move this whole arm to the attic and note it could be retried on a bigger cluster later.";
    for (const rows of [40, 60]) {
      const board = createBoard();
      applyEvent(board, buildOpenEvent(board, "Auth refresh", "plan it", undefined, 10, { path: "local://auth-plan.md" }));
      applyEvent(board, buildProposeEvent("t1", "local://auth-plan.md", "Plan: body", planChoiceHtml(), 20));
      const h = harness({ board, rows, initialThreadId: "t1", initialFocus: "threads" });
      h.view.render(124);
      tabToForm(h.view);
      // The decision field holds focus; Tab opens the feedback field's editor.
      h.view.handleInput("\t");
      for (const char of text) h.view.handleInput(char);
      const lines = h.view.render(124);
      const divider = dividerColumn(lines);
      const right = lines.map(line => plain(line).slice(divider + 1, -1));
      const first = right.findIndex(line => line.includes("Change the plan to move"));
      const last = right.findIndex(line => line.includes("cluster later."));
      expect(first).toBeGreaterThan(0);
      expect(last).toBeGreaterThan(first);
      // No blank row may split the textarea's wrapped lines.
      for (let row = first; row <= last; row += 1) {
        expect(right[row]!.slice(1, -1).trim(), `rows=${rows} row ${row}`).not.toBe("");
      }
    }
  });

  test("a long form question, option and select wrap inside their blocks at 85 and 120", () => {
    const question =
      "Which deployment strategy should the release candidate follow when the primary cluster is drained for a maintenance window and every shard needs a deliberate restart order?";
    const option =
      "Roll the whole fleet at once behind the maintenance notice so every shard restarts in one coordinated pass after the final drain completes";
    const select =
      "Gradual canary across the eastern region only while the western pool stays untouched and the standby cluster keeps draining";
    const html = [
      "<form><fieldset>",
      `<legend>${question}</legend>`,
      `<label><input type="radio" name="strategy" value="all"> ${option}</label>`,
      `<label><select name="zone"><option>${select}</option></select></label>`,
      "</fieldset></form>",
    ].join("");
    for (const width of [120, 85]) {
      const board = createBoard();
      const id = open(board, "Long", "Pick one", 10, html);
      const lines = harness({ board, rows: 140, initialThreadId: id, initialFocus: "input" }).view.render(width);
      const divider = dividerColumn(lines);
      const rows = inner(lines).map(line => plain(line).slice(divider + 1, -1));
      const top = rows.findIndex(row => row.includes("╭"));
      const border = rows[top]!.lastIndexOf("╮");
      let bottom = top;
      for (let at = top + 1; at < rows.length; at += 1) if (rows[at]![border] === "╯") bottom = at;
      expect(top).toBeGreaterThan(0);
      expect(bottom).toBeGreaterThan(top);
      const form = rows.slice(top, bottom + 1);
      // Every drawn block row keeps its right border in one column, a gutter cell off the frame.
      for (const row of form) {
        expect(visibleWidth(row), `width=${width} |${row}|`).toBeLessThanOrEqual(rows[0]!.length);
        if (row.trim() === "") continue;
        expect(row[border], `width=${width} |${row}|`).toMatch(/^[╮│╯]$/);
        expect(row[rows[0]!.length - 1]).toBe(" ");
      }
      const body = form
        .map(row => row.replace(/[│╭╮╰╯─]/g, " "))
        .join(" ")
        .replace(/\s+/g, " ");
      // The question outgrows the edge, so it moves inside a plain-edged block with every word.
      expect(body).toContain(question);
      expect(form.some(row => /╭─+┤[^╮]*├─* 1\/2 ╮/.test(row))).toBe(true);
      // An option's continuation sits under its label, after the marker.
      const optionRow = form.findIndex(row => row.includes("Roll the whole fleet"));
      const optionLabel = form[optionRow]!.indexOf("Roll the whole fleet");
      expect(form[optionRow]![optionLabel - 2]).toBe("○");
      expect(form[optionRow + 1]![optionLabel]).not.toBe(" ");
      expect(form[optionRow + 1]!.slice(0, optionLabel).trim()).toBe("│");
      // A select's continuation lines up under its label, not under the arrow.
      const selectRow = form.findIndex(row => row.includes("▸ Gradual canary"));
      const selectLabel = form[selectRow]!.indexOf("Gradual canary");
      expect(form[selectRow]![selectLabel - 2]).toBe("▸");
      expect(form[selectRow + 1]![selectLabel]).not.toBe(" ");
      expect(form[selectRow + 1]!.slice(0, selectLabel).trim()).toBe("│");
    }
    // A question that fits stays on the block's top edge.
    const board = createBoard();
    const id = open(board, "Short", "Which?", 10, FORM_HTML);
    const lines = harness({ board, rows: 63, initialThreadId: id, initialFocus: "input" }).view.render(120);
    expect(rightText(lines)).toContain("╭──┤ discuss ├─ Which database? ─");
  });

  test("a field block ramps complement-derived chrome and keeps plain question text", () => {
    const html = [
      "<form><fieldset><legend>Deployment</legend>",
      "<p>Which database?</p>",
      '<label><input type="radio" name="db" value="sqlite"> SQLite</label>',
      "</fieldset><fieldset><legend>Region</legend>",
      "<p>Which zone?</p>",
      '<label><input type="radio" name="zone" value="eu"> EU</label>',
      "</fieldset></form>",
    ].join("");
    const board = createBoard();
    const id = open(board, "Tones", "Which?", 10, html);
    const status = () => ({ cwd: "/tmp/viboard", sessionName: "split-probe" });
    const render = (theme: Theme, withStatus = true): readonly string[] =>
      harness({ board, theme, status: withStatus ? status : undefined, rows: 63, initialThreadId: id, initialFocus: "input" }).view.render(120);
    const lines = render(frameTheme);
    const stops = sessionAccentStops(frameTheme, "split-probe", true)!;
    const sessionAccent = sessionAccentHex(frameTheme, "split-probe")!;
    const text = `\x1b[38;5;${FRAME_COLORS.text!}m`;
    const reset = "\x1b[39m";
    const rowWith = (needle: string): string => lines.find(line => plain(line).includes(needle))!;
    const runsOf = (row: string): string[] => row.match(/(?:\x1b\[38;2;\d+;\d+;\d+m.\x1b\[39m)+/gu) ?? [];
    const hexesOf = (run: string): string[] =>
      [...run.matchAll(/\x1b\[38;2;(\d+);(\d+);(\d+)m/gu)].map(
        ([, r, g, b]) => `#${[r, g, b].map(value => Number(value).toString(16).padStart(2, "0")).join("")}`,
      );
    const hexOfSgr = (sgr: string): string => hexesOf(sgr)[0]!;
    const hueOf = (hex: string): number => hexToOklch(hex).h;
    const lumaOf = (hex: string): number => {
      const [r, g, b] = [1, 3, 5].map(at => Number.parseInt(hex.slice(at, at + 2), 16)) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    // A block's rule run under its block: corners and rule cells share the chrome paint.
    const bottomRule = (from: string): string => {
      for (let at = lines.findIndex(line => plain(line).includes(from)); at < lines.length; at += 1) {
        const run = runsOf(lines[at]!).find(candidate => /^╰─+╯$/u.test(plain(candidate)));
        if (run !== undefined) return run;
      }
      throw new Error("no block rule run");
    };
    const questions = [
      { row: rowWith("Which database?"), rule: bottomRule("Which database?") },
      { row: rowWith("Which zone?"), rule: bottomRule("Which zone?") },
    ] as const;
    const activeRule = hexesOf(questions[0]!.rule).slice(1, -1);
    const faintRule = hexesOf(questions[1]!.rule).slice(1, -1);
    const chrome = activeRule[0]!;
    // The chrome hue is a complementary rotation: far from the session accent and the theme accent.
    expect(hueDistance(hueOf(chrome), hueOf(sessionAccent))).toBeGreaterThanOrEqual(100);
    expect(hueDistance(hueOf(chrome), hueOf(FRAME_HEX.accent!))).toBeGreaterThanOrEqual(45);
    expect(chrome).not.toBe("#febc38");
    // Restraint: chroma under its cap (a highlighter is not chrome) and lightness inside the band.
    const chromeLch = hexToOklch(chrome);
    expect(chromeLch.c).toBeLessThanOrEqual(0.16);
    expect(chromeLch.c).toBeLessThan(hexToOklch(sessionAccent).c);
    expect(chromeLch.l).toBeGreaterThanOrEqual(0.55);
    expect(chromeLch.l).toBeLessThanOrEqual(0.85);
    // Questions come off the frame ramp: body text dimmed toward the quiet end, weighted on the cursor's.
    const questionSgrOf = (row: string, question: string): string =>
      row.match(new RegExp(`(\\x1b\\[38;2;\\d+;\\d+;\\d+m)${question.replace("?", "\\?")}`))![1]!;
    const questionSgr = questionSgrOf(questions[0]!.row, "Which database?");
    const questionHex = hexOfSgr(questionSgr);
    expect(questionSgrOf(questions[1]!.row, "Which zone?")).toBe(questionSgr);
    expect(questions[0]!.row).not.toContain(`${text}Which database?`);
    const accentLch = hexToOklch(stops.accent);
    const questionLch = hexToOklch(questionHex);
    expect(hueDistance(questionLch.h, accentLch.h)).toBeLessThan(5);
    // A visible cast, not a highlighter: between a fifth and a third of the accent's chroma.
    expect(questionLch.c).toBeGreaterThanOrEqual(accentLch.c * 0.2);
    expect(questionLch.c).toBeLessThanOrEqual(accentLch.c * 0.35);
    expect(questionLch.l).toBeGreaterThanOrEqual(0.55);
    expect(questionHex).not.toBe(chrome);
    // The cursor question carries the strong weight; the inactive one does not.
    const strongTheme = fakeTheme({
      ...frameTheme,
      style: (tokens: string | undefined, value: string) => (tokens?.includes("strong") ? `\x1b[1m${value}\x1b[22m` : value),
    });
    const strongLines = render(strongTheme);
    const strongRow = strongLines.find(line => plain(line).includes("Which database?"))!;
    expect(strongRow).toContain(`\x1b[1m${fgSgr(questionHex, "truecolor")}Which database?`);
    const quietRow = strongLines.find(line => plain(line).includes("Which zone?"))!;
    expect(quietRow).not.toContain(`\x1b[1m${fgSgr(questionHex, "truecolor")}Which zone?`);
    // The option cursor's marker glyph is the chrome hue spun 33% of the wheel; its label is body text.
    const optionRow = rowWith("SQLite");
    const markerSgr = optionRow.match(/(\x1b\[38;2;\d+;\d+;\d+m)○/)![1]!;
    const marker = hexOfSgr(markerSgr);
    expect(marker).not.toBe(chrome);
    expect(hueDistance(hueOf(marker), (hueOf(chrome) + 0.33 * 360) % 360)).toBeLessThan(2);
    const labelSgr = optionRow.match(/(\x1b\[38;2;\d+;\d+;\d+m)SQLite/)![1]!;
    const labelHex = hexOfSgr(labelSgr);
    const labelLch = hexToOklch(labelHex);
    expect(labelHex).not.toBe(questionHex);
    expect(hueDistance(labelLch.h, accentLch.h)).toBeLessThan(5);
    expect(labelLch.c).toBeLessThanOrEqual(accentLch.c * 0.12);
    // The label is body text: same hue, less chroma than the question title.
    expect(labelLch.c).toBeLessThan(questionLch.c);
    // One band below body, never as bright as the theme text token (#d4d4d4, luma 212),
    // and clearly above the block rule.
    expect(lumaOf(questionHex)).toBeLessThan(lumaOf(labelHex));
    expect(lumaOf(questionHex)).toBeLessThan(212);
    expect(lumaOf(questionHex)).toBeGreaterThan(lumaOf(stops.quiet) + 40);
    // The cursor block fades from its chrome to the quiet end; the faint block starts dimmer.
    expect(activeRule.at(-1)).toBe(stops.quiet);
    expect(activeRule).toHaveLength(faintRule.length);
    for (let at = 1; at < activeRule.length; at += 1) expect(lumaOf(activeRule[at]!)).toBeLessThanOrEqual(lumaOf(activeRule[at - 1]!));
    expect(faintRule[0]).not.toBe(chrome);
    expect(lumaOf(faintRule[0]!)).toBeLessThan(lumaOf(chrome));
    expect(faintRule.at(-1)).toBe(stops.quiet);
    // Counters and all four corners carry the chrome hue.
    const counter = questions[0]!.row.match(/(\x1b\[38;2;\d+;\d+;\d+m) 1\/2 \x1b\[39m/)![1]!;
    expect(hueDistance(hueOf(hexOfSgr(counter)), hueOf(sessionAccent))).toBeGreaterThanOrEqual(100);
    const all = lines.join("\n");
    for (const corner of ["╭", "╮", "╰", "╯"]) expect(all).toMatch(new RegExp(`\\x1b\\[38;2;[\\d;]+m${corner}\\x1b\\[39m`));
    // No cell carries the theme accent or the rejected gold.
    const themesHue = hexesOf(all);
    expect(themesHue).not.toContain(FRAME_HEX.accent);
    expect(themesHue).not.toContain("#febc38");
    // The paint adds no cells: the same rows read the same in a theme that paints no colors.
    const plainLines = harness({ board, theme: identityTheme, rows: 63, initialThreadId: id, initialFocus: "input" }).view.render(120);
    for (const needle of ["Which database?", "Which zone?"]) {
      expect(plain(rowWith(needle))).toBe(plain(plainLines.find(line => plain(line).includes(needle))!));
    }
    // The form still paints no background anywhere.
    expect(all).not.toContain("\x1b[48;");
    // Without a session accent the chrome falls back to the host's borderAccent token.
    const borderAccent = `\x1b[38;5;${FRAME_COLORS.borderAccent!}m`;
    const fallback = render(fakeTheme({ has: color => color === "borderAccent", hex: () => "#e5e5e7", fg: frameTheme.fg }), false);
    expect(fallback.find(line => plain(line).includes("Which database?"))!).toContain(`${borderAccent} 1/2 ${reset}`);
    expect(fallback.join("\n")).toContain(`${borderAccent}───`);
  });

  test("the built-in dark theme takes text from the ramp and its tokens without one", () => {
    const dark = loadThemeSync("dark");
    const html = [
      "<form><fieldset><legend>Deployment</legend>",
      "<p>Which database?</p>",
      '<label><input type="radio" name="db" value="sqlite"> SQLite</label>',
      "</fieldset><fieldset><legend>Region</legend>",
      "<p>Which zone?</p>",
      '<label><input type="radio" name="zone" value="eu"> EU</label>',
      "</fieldset></form>",
    ].join("");
    const board = createBoard();
    const id = open(board, "Tones", "Which?", 10, html);
    const lines = harness({
      board,
      theme: dark,
      status: () => ({ cwd: "/tmp/viboard", sessionName: "split-probe" }),
      rows: 63,
      initialThreadId: id,
      initialFocus: "input",
    }).view.render(120);
    const active = lines.find(line => plain(line).includes("Which database?"))!;
    const inactive = lines.find(line => plain(line).includes("Which zone?"))!;
    const hexOf = (sgr: string): string => {
      const match = /38;2;(\d+);(\d+);(\d+)/u.exec(sgr)!;
      return `#${[match[1], match[2], match[3]].map(value => Number(value).toString(16).padStart(2, "0")).join("")}`;
    };
    // The theme leaves `text` at the terminal default, so the ramp supplies the tone.
    expect(dark.fgSgr("text")).toBe("\x1b[39m");
    const stops = sessionAccentStops(dark, "split-probe", true)!;
    const questionSgr = active.match(/(\x1b\[38;2;\d+;\d+;\d+m)Which database\?/)![1]!;
    const questionLch = hexToOklch(hexOf(questionSgr));
    const accentLch = hexToOklch(stops.accent);
    expect(hueDistance(questionLch.h, accentLch.h)).toBeLessThan(5);
    expect(questionLch.c).toBeGreaterThanOrEqual(accentLch.c * 0.2);
    expect(questionLch.c).toBeLessThanOrEqual(accentLch.c * 0.35);
    const luma = (hex: string): number => {
      const value = Number.parseInt(hex.slice(1), 16);
      return 0.2126 * ((value >> 16) & 0xff) + 0.7152 * ((value >> 8) & 0xff) + 0.0722 * (value & 0xff);
    };
    const bodyHex = oklchToHex({ l: 0.92, c: accentLch.c * 0.1, h: accentLch.h });
    expect(luma(hexOf(questionSgr))).toBeLessThan(luma(bodyHex));
    expect(luma(hexOf(questionSgr))).toBeLessThan(212);
    expect(inactive).toContain(`${questionSgr}Which zone?`);
    expect(active).not.toContain("\x1b[38;2;162;168;180mWhich database?");
    // The cursor's question carries the strong weight, never the raw default paint.
    expect(active).toContain("\x1b[1m");
    expect(active).not.toContain("\x1b[39mWhich database?");
    // Without a ramp the token ladder stands: the theme's muted token.
    const withoutRamp = harness({ board, theme: dark, rows: 63, initialThreadId: id, initialFocus: "input" }).view.render(120);
    const fallback = withoutRamp.find(line => plain(line).includes("Which database?"))!;
    expect(fallback).toContain(`\x1b[38;2;162;168;180mWhich database?\x1b[39m`);
  });

  test("a light theme inverts the form text band and the footer hint tone", () => {
    const light = fakeTheme({
      dark: false,
      has: () => true,
      hex: color => (color === "statusLineBg" ? "#f5f5f5" : color === "accent" ? "#3b82f6" : "#7a7a7a"),
    });
    const board = createBoard();
    const id = open(board, "Light", "Which?", 10, FORM_HTML);
    const lines = harness({
      board,
      theme: light,
      status: () => ({ cwd: "/tmp/viboard", sessionName: "split-probe" }),
      rows: 40,
      initialThreadId: id,
      initialFocus: "input",
    }).view.render(120);
    const stops = sessionAccentStops(light, "split-probe", true)!;
    expect(stops.dark).toBe(false);
    const lch = hexToOklch(stops.accent);
    const mix = (l: number, share: number): string => oklchToHex({ l, c: lch.c * share, h: lch.h });
    const body = mix(0.35, 0.1);
    const question = mix(0.23, 0.3);
    const hexOf = (sgr: string): string => {
      const match = /38;2;(\d+);(\d+);(\d+)/u.exec(sgr)!;
      return `#${[match[1], match[2], match[3]].map(value => Number(value).toString(16).padStart(2, "0")).join("")}`;
    };
    const luma = (hex: string): number => {
      const value = Number.parseInt(hex.slice(1), 16);
      return 0.2126 * ((value >> 16) & 0xff) + 0.7152 * ((value >> 8) & 0xff) + 0.0722 * (value & 0xff);
    };
    const questionRow = lines.find(line => plain(line).includes("Which database?"))!;
    const questionHex = hexOf(questionRow.match(/(\x1b\[38;2;\d+;\d+;\d+m)Which database\?/)![1]!);
    expect(questionHex).toBe(question);
    // The accent hue survives the inversion, and the question is neither body nor chrome.
    expect(hueDistance(hexToOklch(questionHex).h, lch.h)).toBeLessThan(5);
    expect(questionHex).not.toBe(body);
    const cornerHex = hexOf(questionRow.match(/(\x1b\[38;2;\d+;\d+;\d+m)╭/)![1]!);
    expect(questionHex).not.toBe(cornerHex);
    // Not the dark band's high-lightness mix, and darker than the page.
    expect(questionHex).not.toBe(mix(0.92, 0.3));
    expect(luma(questionHex)).toBeLessThan(luma(body));
    expect(luma(questionHex)).toBeLessThan(luma("#f5f5f5"));
    const labelRow = lines.find(line => plain(line).includes("SQLite"))!;
    const labelHex = hexOf(labelRow.match(/(\x1b\[38;2;\d+;\d+;\d+m)SQLite/)![1]!);
    expect(labelHex).toBe(body);
    expect(luma(labelHex)).toBeLessThan(luma("#f5f5f5"));
    // Footer hints share the same inverted question tone.
    const hintRow = lines.find(line => plain(line).includes("esc exit"))!;
    expect(hexOf(hintRow.match(/(\x1b\[38;2;\d+;\d+;\d+m)esc exit/)![1]!)).toBe(question);
  });

  test("a board mounted with an active form draws it inside the Input pane on the first frame", () => {
    const board = createBoard();
    const idle = open(board, "Plain", "no form here", 10);
    const topic = open(board, "Topic", "Which?", 11, FORM_HTML);
    const status = () => ({ cwd: "/tmp/viboard", sessionName: "split-probe" });
    const plainLines = harness({ board, status, initialThreadId: idle, initialFocus: "input" }).view.render(120);
    const formLines = harness({ board, status, initialThreadId: topic, initialFocus: "input" }).view.render(120);
    const boundary = conversationBoundary(formLines);
    expect(boundary).toBe(conversationBoundary(plainLines));
    expect(rightRow(formLines, "answered")).toBeGreaterThan(boundary);
    expect(rightText(formLines)).toContain("Which database?");
  });

  test("keyboard selection submits the inline form and returns to the editor", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, FORM_HTML);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input" });
    h.view.render(120);
    tabToForm(h.view);
    h.view.handleInput("\x1b[B");
    h.view.handleInput("\r");
    h.view.handleInput("\r");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.sentForms).toEqual([[t1, { db: "postgres" }]]);
    expect(h.results).toHaveLength(0);
    expect(h.view.focus).toBe("input");
    const after = h.view.render(120);
    expect(after).toHaveLength(40);
    expect(leftText(after)).not.toContain("SQLite");
  });

  test("escape leaves the inline form for the text input without closing the board", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, FORM_HTML);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input" });
    h.view.render(120);
    tabToForm(h.view);
    h.view.handleInput(" ");
    h.view.handleInput("\x1b");
    expect(h.view.focus).toBe("input");
    expect(h.results).toHaveLength(0);
    h.view.handleInput("hi");
    h.view.handleInput("\r");
    expect(h.sent).toEqual([[t1, formatFormInput("hi")]]);
  });

  test("a failed inline submit keeps the form usable and shows the error", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, FORM_HTML);
    let attempts = 0;
    const h = harness({
      board,
      rows: 63,
      initialThreadId: t1,
      initialFocus: "input",
      sendForm: () => {
        attempts += 1;
        return attempts === 1
          ? Promise.resolve({ ok: false as const, error: "viboard: could not save the answers (boom); kept." })
          : Promise.resolve({ ok: true as const });
      },
    });
    h.view.render(120);
    tabToForm(h.view);
    h.view.handleInput("\x1b[B");
    h.view.handleInput("\r");
    h.view.handleInput("\r");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.view.focus).toBe("form");
    expect(h.sentForms).toEqual([[t1, { db: "postgres" }]]);
    const failed = h.view.render(120);
    expect(failed.join("\n")).toContain("boom");
    expect(failed.join("\n")).toContain("Postgres");
    h.view.handleInput("\r");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.sentForms).toHaveLength(2);
    expect(h.sentForms[1]).toEqual([t1, { db: "postgres" }]);
    expect(h.view.focus).toBe("input");
    expect(h.results).toHaveLength(0);
  });

  test("a thread without a form keeps the text input", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input" });
    h.view.render(120);
    expect(h.view.focus).toBe("input");
    h.view.handleInput("hi");
    h.view.handleInput("\r");
    expect(h.sent).toEqual([[t1, "hi"]]);
  });

  test("shift+Enter and a bare LF insert newlines; CR sends", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input" });
    h.view.render(120);
    h.view.handleInput("h");
    h.view.handleInput("\x1b[13;2u");
    h.view.handleInput("\n");
    h.view.handleInput("i");
    expect(h.sent).toEqual([]);
    h.view.handleInput("\r");
    expect(h.sent).toEqual([[t1, "h\n\ni"]]);
  });

  test("a large paste draws one chip row and the pane keeps its height", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input" });
    const before = h.view.render(120);
    const text = Array.from({ length: 30 }, (_, index) => `line ${index}`).join("\n");
    h.view.handleInput(`\x1b[200~${text}\x1b[201~`);
    const after = h.view.render(120);
    expect(after).toHaveLength(before.length);
    const right = rightText(after);
    expect(right).toContain("pasted 30 lines");
    expect(right).not.toContain("line 0");
    expect(after.join("\n")).not.toContain("❯");
    h.view.handleInput("\r");
    expect(h.sent).toEqual([[t1, text]]);
  });

  test("typing after a large paste replaces the chip with the real text", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input" });
    h.view.handleInput(`\x1b[200~${Array.from({ length: 30 }, (_, index) => `line ${index}`).join("\n")}\x1b[201~`);
    expect(rightText(h.view.render(120))).toContain("pasted 30 lines");
    h.view.handleInput("x");
    const typed = rightText(h.view.render(120));
    expect(typed).not.toContain("pasted 30 lines");
    expect(typed).toContain("line 29x");
  });

  test("a small paste draws its text, not a chip", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input" });
    h.view.handleInput("\x1b[200~hello\x1b[201~");
    const right = rightText(h.view.render(120));
    expect(right).not.toContain("pasted");
    expect(right).toContain("hello");
  });

  test("a large paste into a visible form fills its field, not the composer chip", async () => {
    const board = createBoard();
    const t1 = open(
      board,
      "One",
      "Notes?",
      10,
      '<form><p>Notes?</p><label>Details <textarea name="notes" rows="3"></textarea></label></form>',
    );
    const h = harness({ board, initialThreadId: t1, initialFocus: "input" });
    h.view.render(120);
    tabToForm(h.view);
    const text = Array.from({ length: 30 }, (_, index) => `line ${index}`).join("\n");
    h.view.handleInput(`\x1b[200~${text}\x1b[201~`);
    const right = rightText(h.view.render(120));
    expect(right).not.toContain("pasted 30 lines");
    expect(right).toContain("line 29");
    expect(h.sent).toEqual([]);
    h.view.handleInput("\x1b[13;5u");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.sentForms).toEqual([[t1, { notes: text }]]);
    expect(h.sent).toEqual([]);
  });

  test("ctrl+z undoes the last edit through the host widget", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input" });
    h.view.render(120);
    h.view.handleInput("hi");
    h.view.handleInput("\x1a");
    h.view.handleInput("\r");
    expect(h.sent).toEqual([[t1, "h"]]);
  });

  test("a form inside message text renders in Input without markup or a composer", () => {
    const board = createBoard();
    const t1 = open(board, "One", `Pick one:\n\n${FORM_HTML}`, 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input" });
    const lines = h.view.render(120);
    const full = lines.join("\n");
    expect(h.view.focus).toBe("input");
    expect(full).toContain("Which database?");
    expect(rightText(lines)).toContain("SQLite");
    expect(rightText(lines)).toContain("Postgres");
    expect(leftText(lines)).not.toContain("Postgres");
    expect(full).not.toContain("<form>");
    expect(full).not.toContain("❯");
    expect(leftText(lines)).toContain("[form]");
  });

  test("auto-open focuses the form when the operator was in threads", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, FORM_HTML);
    const h = harness({ board, initialThreadId: t1, initialFocus: "threads" });
    const lines = h.view.render(120);
    expect(h.view.focus).toBe("form");
    expect(leftText(lines)).toContain("● ask form");
  });

  test("thread switch hides the old form and paints the new active form", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, FORM_HTML);
    const t2 = open(board, "Two", "plain", 11);
    const h = harness({ board, initialThreadId: t1, initialFocus: "threads" });
    expect(h.view.render(120).join("\n")).toContain("Which database?");
    h.view.handleInput("\x1b");
    h.view.handleInput("\x1b");
    h.view.handleInput("\x1b[B");
    const plain = h.view.render(120).join("\n");
    expect(h.view.selectedThreadId).toBe(t2);
    expect(plain).not.toContain("Which database?");
    expect(plain).not.toContain("● ask form");
    clickText(h.view, "One");
    const back = h.view.render(120).join("\n");
    expect(h.view.selectedThreadId).toBe(t1);
    expect(back).toContain("Which database?");
    expect(back).toContain("● ask form");
  });

  test("answered forms are never painted", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, FORM_HTML);
    applyEvent(board, buildReplyEvent(t1, "answered", 20, { db: "sqlite" }));
    const h = harness({ board, initialThreadId: t1, initialFocus: "input" });
    const lines = h.view.render(120);
    const full = lines.join("\n");
    expect(h.view.focus).toBe("input");
    expect(full).not.toContain("Which database?");
    expect(full).not.toContain("Postgres");
    expect(full).not.toContain("● ask form");
  });

  /** Click the first board row showing `text`, in whichever column draws it. */
  function clickText(view: BoardView, text: string): void {
    const lines = view.render(120);
    const divider = dividerColumn(lines);
    const index = lines.findIndex(line => plain(line).includes(text));
    expect(index).toBeGreaterThan(0);
    const row = plain(lines[index]!);
    const col = row.slice(0, divider).includes(text) ? 4 : divider + 3;
    view.handleInput(`\x1b[<0;${col};${index + 1}M`);
  }

  test("clicking a form option row picks it and clicking Submit sends it", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, FORM_HTML);
    const h = harness({ board, rows: 63, initialThreadId: t1, initialFocus: "input" });
    h.view.render(120);
    tabToForm(h.view);
    clickText(h.view, "Postgres");
    clickText(h.view, "Submit");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.sentForms).toEqual([[t1, { db: "postgres" }]]);
    expect(h.view.focus).toBe("input");
  });

  test("clicking Submit sends the preselected radio", async () => {
    const board = createBoard();
    const html = [
      "<form><p>Which database?</p>",
      '<label><input type="radio" name="db" value="sqlite" checked> SQLite</label>',
      '<label><input type="radio" name="db" value="postgres"> Postgres</label>',
      "</form>",
    ].join("");
    const t1 = open(board, "One", "Which?", 10, html);
    const h = harness({ board, rows: 60, initialThreadId: t1, initialFocus: "input" });
    h.view.render(120);
    tabToForm(h.view);
    clickText(h.view, "Submit");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.sentForms).toEqual([[t1, { db: "sqlite" }]]);
  });

  test("clicking the Other row types there and Submit sends the typed answer", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, FORM_HTML);
    const h = harness({ board, rows: 63, initialThreadId: t1, initialFocus: "input" });
    h.view.render(120);
    tabToForm(h.view);
    clickText(h.view, "Other");
    for (const char of "mysql") h.view.handleInput(char);
    expect(plain(h.view.render(120).join("\n"))).toContain("mysql");
    clickText(h.view, "Submit");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.sentForms).toEqual([[t1, { db: "mysql" }]]);
  });

  test("a plan review form offers no free-text Other row", () => {
    const board = createBoard();
    applyEvent(board, buildOpenEvent(board, "Plan", "plan it", undefined, 10, { path: "local://auth-plan.md" }));
    applyEvent(board, buildProposeEvent("t1", "local://auth-plan.md", "body", planChoiceHtml(), 20));
    const h = harness({ board, rows: 63, initialThreadId: "t1", initialFocus: "input" });
    const lines = h.view.render(120);
    expect(rightText(lines)).toContain("Execute the plan now");
    // The decision is a closed set: neither the Other label nor its editor row is drawn.
    expect(lines.filter(line => plain(line).includes("Other"))).toHaveLength(0);
  });

  test("a director's form keeps one Other row per radio and checkbox group", () => {
    const html = [
      "<form><p>Two answers</p>",
      '<label><input type="radio" name="one" value="a"> Alpha</label>',
      '<label><input type="radio" name="one" value="b"> Beta</label>',
      '<label><input type="checkbox" name="two" value="c"> Gamma</label>',
      '<label><input type="checkbox" name="two" value="d"> Delta</label>',
      "</form>",
    ].join("");
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, html);
    const h = harness({ board, rows: 63, initialThreadId: t1, initialFocus: "input" });
    // Each group draws its Other label and the empty editor's "Other…" placeholder.
    expect(h.view.render(120).filter(line => plain(line).includes("Other"))).toHaveLength(4);
  });

  test("a plan offer form offers no Other row and still moves the conversation", async () => {
    const board = createBoard();
    const id = open(board, "Auth refresh", "plan it", 10);
    post(board, id, PLAN_OFFER_TEXT, 20, planOfferHtml());
    const h = harness({ board, rows: 63, initialThreadId: id, initialFocus: "input" });
    const lines = h.view.render(120);
    expect(rightText(lines)).toContain("Keep talking here");
    expect(lines.filter(line => plain(line).includes("Other"))).toHaveLength(0);
    tabToForm(h.view);
    const divider = dividerColumn(h.view.render(120));
    const row = h.view.render(120).findIndex(line => {
      const right = plain(line).slice(divider + 1);
      return right.includes("Move it into a plan thread") && !right.includes("thread?");
    });
    expect(row).toBeGreaterThan(0);
    h.view.handleInput(`\x1b[<0;${divider + 3};${row + 1}M`);
    clickText(h.view, "Submit");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.sentForms).toEqual([[id, { plan_offer: "move" }]]);
  });

  test("a close request form offers no Other row and submits close", async () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    applyEvent(board, buildCloseRequestEvent(id, 20));
    const h = harness({ board, rows: 63, initialThreadId: id, initialFocus: "input" });
    const lines = h.view.render(120);
    expect(rightText(lines)).toContain("Close the thread");
    expect(rightText(lines)).toContain("Keep it open");
    expect(rightText(lines)).toContain("○ Close the thread");
    expect(rightText(lines)).toContain("◉ Keep it open");
    expect(lines.filter(line => plain(line).includes("Other"))).toHaveLength(0);
    tabToForm(h.view);
    const divider = dividerColumn(h.view.render(120));
    const row = h.view.render(120).findIndex(line => {
      const right = plain(line).slice(divider + 1);
      return right.includes("Close the thread");
    });
    expect(row).toBeGreaterThan(0);
    h.view.handleInput(`\x1b[<0;${divider + 3};${row + 1}M`);
    clickText(h.view, "Submit");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.sentForms).toEqual([[id, { close_request: "close" }]]);
  });

  test("clicking the second text field's row types into that field", async () => {
    const board = createBoard();
    const html = [
      "<form><p>Two answers</p>",
      '<label>First answer<input type="text" name="first"></label>',
      '<label>Second answer<input type="text" name="second"></label>',
      "</form>",
    ].join("");
    const t1 = open(board, "One", "Both?", 10, html);
    // Tall enough for both fields and Submit on one page.
    const h = harness({ board, rows: 140, initialThreadId: t1, initialFocus: "input" });
    h.view.render(120);
    tabToForm(h.view);
    // The first field holds focus, so Tab opens the second one before its row is clicked.
    h.view.handleInput("\t");
    const lines = h.view.render(120);
    const divider = dividerColumn(lines);
    const label = lines.findIndex(line => plain(line).includes("Second answer"));
    expect(label).toBeGreaterThan(0);
    h.view.handleInput(`\x1b[<0;${divider + 3};${label + 2}M`);
    for (const char of "beta") h.view.handleInput(char);
    expect(plain(h.view.render(120).join("\n"))).toContain("beta");
    clickText(h.view, "Submit");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.sentForms).toEqual([[t1, { first: "", second: "beta" }]]);
  });

  test("clicking a non-control form row only focuses the form", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, FORM_HTML);
    const h = harness({ board, rows: 60, initialThreadId: t1, initialFocus: "threads" });
    h.view.render(120);
    expect(h.view.focus).toBe("form");
    clickText(h.view, "Which database?");
    expect(h.sentForms).toEqual([]);
    expect(h.view.focus).toBe("form");
    expect(h.view.render(120).join("\n")).toContain("SQLite");
  });

  test("clicking a plan review option after typing in the textarea keeps the text and decides", async () => {
    const planPath = "local://auth-plan.md";
    const board = createBoard();
    applyEvent(board, buildOpenEvent(board, "Auth refresh", "plan it", undefined, 10, { path: planPath }));
    applyEvent(board, buildProposeEvent("t1", planPath, "Plan: body", planChoiceHtml(), 20));
    // Tall enough that the whole review form fits one page, so every control is clickable.
    const h = harness({ board, rows: 140, initialThreadId: "t1", initialFocus: "threads" });
    h.view.render(120);
    expect(h.view.focus).toBe("form");
    // The decision field holds focus, so Tab opens the feedback field before its bar is clicked.
    h.view.handleInput("\t");
    const lines = h.view.render(120);
    const divider = dividerColumn(lines);
    const label = lines.findIndex(line => plain(line).includes("Feedback for refine"));
    expect(label).toBeGreaterThan(0);
    h.view.handleInput(`\x1b[<0;${divider + 3};${label + 2}M`);
    for (const char of "Add a rollback step.") h.view.handleInput(char);
    expect(plain(h.view.render(120).join("\n"))).toContain("step.");
    // Focus sits in the textarea, so the decision field is folded; Shift+Tab opens its rows again.
    h.view.handleInput("\x1b[Z");
    clickText(h.view, "Refine the plan");
    clickText(h.view, "Submit");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.sentForms).toEqual([["t1", { decision: "refine", feedback: "Add a rollback step." }]]);
  });

  test("a click below a disabled option picks the right option", async () => {
    const html = [
      "<form><p>Pick one</p>",
      '<label><input type="radio" name="pick" value="a"> Alpha</label>',
      '<label><input type="radio" name="pick" value="b" disabled> Bravo</label>',
      '<label><input type="radio" name="pick" value="c"> Charlie</label>',
      "</form>",
    ].join("");
    // A click on the disabled row decides nothing: Submit sends no answer at all.
    const first = createBoard();
    const disabled = open(first, "One", "Which?", 10, html);
    const off = harness({ board: first, rows: 63, initialThreadId: disabled, initialFocus: "threads" });
    off.view.render(120);
    clickText(off.view, "Bravo");
    clickText(off.view, "Submit");
    await Promise.resolve();
    await Promise.resolve();
    expect(off.sentForms).toEqual([["t1", {}]]);
    // A click on the row below it picks that option, not the one the count drifted to.
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, html);
    const h = harness({ board, rows: 63, initialThreadId: t1, initialFocus: "threads" });
    h.view.render(120);
    clickText(h.view, "Charlie");
    clickText(h.view, "Submit");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.sentForms).toEqual([["t1", { pick: "c" }]]);
  });

  test("a form's text field draws its own caret", () => {
    const board = createBoard();
    const html = [
      "<form><p>Which database?</p>",
      '<label><input type="radio" name="db" value="sqlite"> SQLite</label>',
      '<label>Notes <input type="text" name="notes" value="keep me"></label>',
      "</form>",
    ].join("");
    const t1 = open(board, "One", "Which?", 10, html);
    const h = harness({ board, rows: 60, initialThreadId: t1, initialFocus: "threads" });
    h.view.render(120);
    // The radio group holds focus, so Tab opens the text field before its row is clicked.
    tabToForm(h.view);
    h.view.handleInput("\t");
    clickText(h.view, "keep me");
    // The focused field's caret is the editor painter's own bar at the end of its text.
    const row = h.view.render(120).find(line => plain(line).includes("keep me"))!;
    expect(row).toContain("▏");
  });

  test("typing while a form is active appends the form note and keeps the form", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, FORM_HTML);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input" });
    h.view.render(120);
    // The Input pane draws the form, so typing edits the form, not the hidden composer.
    h.view.handleInput("use sqlite instead");
    expect(h.sent).toEqual([]);
    // Escape hands the pane back to the composer; a prose reply then carries the form note.
    h.view.handleInput("\x1b");
    h.view.handleInput("use sqlite instead");
    h.view.handleInput("\r");
    expect(h.sent).toEqual([[t1, formatFormInput("use sqlite instead")]]);
    // Leaving the form hands the Input pane back to the composer.
    expect(rightText(h.view.render(120))).toContain("❯");
  });

  test("ctrl-f cues the newest active-form thread", () => {
    const board = createBoard();
    const t1 = open(board, "One", "plain", 10);
    const t2 = open(board, "Two", "Which?", 11, FORM_HTML);
    const h = harness({ board, initialThreadId: t1, initialFocus: "threads" });
    h.view.render(120);
    h.view.handleInput("\x06");
    expect(h.view.selectedThreadId).toBe(t2);
    expect(h.view.focus).toBe("form");
  });

  test("ctrl-f with no active forms shows a notice", () => {
    const board = createBoard();
    const t1 = open(board, "One", "plain", 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "threads" });
    h.view.render(120);
    h.view.handleInput("\x06");
    expect(rightText(h.view.render(120))).toContain("no active form in the open threads");
  });

  test("ctrl-n opens the thread kind menu in the Stream pane", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    const h = harness({
      board,
      createThread: () => ({ ok: true, id: "t2" }),
      createPlanThread: () => ({ ok: true, id: "t3" }),
    });
    h.view.render(120);
    h.view.handleInput("\x0e");
    const left = leftText(h.view.render(120));
    expect(left).toContain("New thread");
    expect(left).toContain("Thread kind:");
    expect(left).toContain("▌ Topic");
    expect(left).toContain("  Plan");
    expect(left).toContain("↑/↓ choose · Enter next · Esc cancel");
    expect(left).not.toContain("Thread title:");
    expect(left).not.toContain("▌ Plan");
  });

  test("enter on Topic opens the title step and creates a topic thread", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    const titles: string[] = [];
    const planTitles: string[] = [];
    const h = harness({
      board,
      createThread: title => {
        titles.push(title);
        return { ok: true, id: create(board, title, 11) };
      },
      createPlanThread: title => {
        planTitles.push(title);
        return { ok: true, id: "t3" };
      },
    });
    h.view.render(120);
    h.view.handleInput("\x0e");
    h.view.handleInput("\r");
    const titleStep = leftText(h.view.render(120));
    expect(titleStep).toContain("New thread");
    expect(titleStep).toContain("Thread title:");
    expect(titleStep).toContain("Enter to create · Esc back");
    expect(titleStep).not.toContain("Thread kind:");
    h.view.handleInput("Fresh topic");
    expect(leftText(h.view.render(120))).toContain("Fresh topic");
    h.view.handleInput("\r");
    expect(titles).toEqual(["Fresh topic"]);
    expect(planTitles).toEqual([]);
    expect(h.view.selectedThreadId).toBe("t2");
    expect(h.view.focus).toBe("input");
    expect(leftText(h.view.render(120))).not.toContain("Thread title:");
  });

  test("down/j picks Plan, up/k wraps over the available kinds, and Plan creates through createPlanThread", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    const planTitles: string[] = [];
    const topicTitles: string[] = [];
    const h = harness({
      board,
      createThread: title => {
        topicTitles.push(title);
        return { ok: true, id: "t2" };
      },
      createPlanThread: title => {
        planTitles.push(title);
        return { ok: true, id: "t3" };
      },
    });
    h.view.render(120);
    h.view.handleInput("\x0e");
    h.view.handleInput("j");
    expect(leftText(h.view.render(120))).toContain("▌ Plan");
    h.view.handleInput("j");
    expect(leftText(h.view.render(120))).toContain("▌ Topic");
    h.view.handleInput("\x1b[A");
    expect(leftText(h.view.render(120))).toContain("▌ Plan");
    h.view.handleInput("k");
    expect(leftText(h.view.render(120))).toContain("▌ Topic");
    h.view.handleInput("\x1b[B");
    h.view.handleInput("\r");
    const titleStep = leftText(h.view.render(120));
    expect(titleStep).toContain("New plan");
    expect(titleStep).toContain("Thread title:");
    expect(titleStep).not.toContain("Thread kind:");
    h.view.handleInput("Auth refresh");
    h.view.handleInput("\r");
    expect(planTitles).toEqual(["Auth refresh"]);
    expect(topicTitles).toEqual([]);
    expect(h.view.selectedThreadId).toBe("t3");
    expect(h.view.focus).toBe("input");
  });

  test("plan-only wiring selects Plan and hides Topic; topic-only hides Plan", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    const planTitles: string[] = [];
    const planOnly = harness({
      board,
      createPlanThread: title => {
        planTitles.push(title);
        return { ok: true, id: "t3" };
      },
    });
    planOnly.view.render(120);
    planOnly.view.handleInput("\x0e");
    let left = leftText(planOnly.view.render(120));
    expect(left).toContain("▌ Plan");
    expect(left).not.toContain("Topic");
    planOnly.view.handleInput("\r");
    expect(leftText(planOnly.view.render(120))).toContain("New plan");
    planOnly.view.handleInput("Plan only");
    planOnly.view.handleInput("\r");
    expect(planTitles).toEqual(["Plan only"]);

    const topicTitles: string[] = [];
    const topicOnly = harness({
      board,
      createThread: title => {
        topicTitles.push(title);
        return { ok: true, id: "t2" };
      },
    });
    topicOnly.view.render(120);
    topicOnly.view.handleInput("\x0e");
    left = leftText(topicOnly.view.render(120));
    expect(left).toContain("▌ Topic");
    expect(left).not.toContain("Plan");
    topicOnly.view.handleInput("\r");
    expect(leftText(topicOnly.view.render(120))).toContain("New thread");
    topicOnly.view.handleInput("Topic only");
    topicOnly.view.handleInput("\r");
    expect(topicTitles).toEqual(["Topic only"]);
  });

  test("ctrl-n does nothing without either create dep", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    const h = harness({ board });
    h.view.render(120);
    h.view.handleInput("\x0e");
    const lines = h.view.render(120);
    expect(leftText(lines)).not.toContain("New thread");
    expect(leftText(lines)).not.toContain("Thread kind:");
    expect(footerText(lines)).not.toContain("C-n");
  });

  test("escape backs from the title to kinds and a second escape cancels and restores focus", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    let calls = 0;
    const h = harness({
      board,
      initialThreadId: t1,
      initialFocus: "threads",
      createThread: () => {
        calls += 1;
        return { ok: true, id: "t2" };
      },
    });
    h.view.render(120);
    h.view.handleInput("\x0e");
    h.view.handleInput("\r");
    h.view.handleInput("Discard me");
    h.view.handleInput("\x1b");
    let left = leftText(h.view.render(120));
    expect(left).toContain("Thread kind:");
    expect(left).not.toContain("Thread title:");
    expect(calls).toBe(0);
    // Enter again keeps the typed title; then Escape backs to kinds, and another cancels.
    h.view.handleInput("\r");
    expect(leftText(h.view.render(120))).toContain("Discard me");
    h.view.handleInput("\x1b");
    h.view.handleInput("\x1b");
    left = leftText(h.view.render(120));
    expect(left).not.toContain("New thread");
    expect(left).not.toContain("Thread kind:");
    expect(calls).toBe(0);
    expect(h.view.selectedThreadId).toBe(t1);
    expect(h.view.focus).toBe("threads");
    // Reopening starts with an empty title: cancel cleared the prompt draft.
    h.view.handleInput("\x0e");
    h.view.handleInput("\r");
    expect(leftText(h.view.render(120))).not.toContain("Discard me");
  });

  test("a failed create keeps the title step and inline error for both kinds", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    const h = harness({
      board,
      createThread: () => ({ ok: false, error: "ViBoard: title already used." }),
      createPlanThread: () => ({ ok: false, error: "ViBoard: plan refused." }),
    });
    h.view.render(120);
    h.view.handleInput("\x0e");
    h.view.handleInput("\r");
    h.view.handleInput("One");
    h.view.handleInput("\r");
    let left = leftText(h.view.render(120));
    expect(left).toContain("Thread title:");
    expect(left).toContain("title already used");
    expect(h.view.selectedThreadId).toBe("t1");
    h.view.handleInput("\x1b");
    h.view.handleInput("j");
    h.view.handleInput("\r");
    h.view.handleInput("\r");
    left = leftText(h.view.render(120));
    expect(left).toContain("New plan");
    expect(left).toContain("Thread title:");
    expect(left).toContain("plan refused");
    expect(h.view.selectedThreadId).toBe("t1");
  });

  test("ctrl-p opens nothing, creates nothing, and leaves no C-p hint", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    const calls: string[] = [];
    const h = harness({
      board,
      initialFocus: "input",
      createThread: () => {
        calls.push("topic");
        return { ok: true, id: "t2" };
      },
      createPlanThread: () => {
        calls.push("plan");
        return { ok: true, id: "t3" };
      },
    });
    h.view.render(120);
    h.view.handleInput("\x10");
    const lines = h.view.render(120);
    expect(leftText(lines)).not.toContain("New plan");
    expect(leftText(lines)).not.toContain("New thread");
    expect(leftText(lines)).not.toContain("Thread kind:");
    expect(calls).toEqual([]);
    expect(footerText(lines)).toContain("C-n new");
    expect(footerText(lines)).not.toContain("C-p");
  });

  test("bottom hints advertise ctrl-n for either creation dependency and omit it with neither", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const bottom = (deps: Pick<HarnessOptions, "createThread" | "createPlanThread">): string => {
      const h = harness({ board, initialThreadId: t1, ...deps });
      const lines = h.view.render(200);
      expect(plain(lines[0]!)).not.toContain("C-");
      return footerText(lines);
    };
    const both = bottom({
      createThread: () => ({ ok: true, id: "t2" }),
      createPlanThread: () => ({ ok: true, id: "t3" }),
    });
    expect(both).toContain("C-n new");
    expect(both).toContain("C-r review & close");
    expect(both.indexOf("C-r review & close")).toBeLessThan(both.indexOf("C-n new"));
    expect(both).not.toContain("C-p");
    const topicOnly = bottom({ createThread: () => ({ ok: true, id: "t2" }) });
    expect(topicOnly).toContain("C-n new");
    expect(topicOnly.indexOf("C-r review & close")).toBeLessThan(topicOnly.indexOf("C-n new"));
    expect(topicOnly).not.toContain("C-p");
    const planOnly = bottom({ createPlanThread: () => ({ ok: true, id: "t3" }) });
    expect(planOnly).toContain("C-n new");
    expect(planOnly.indexOf("C-r review & close")).toBeLessThan(planOnly.indexOf("C-n new"));
    expect(planOnly).not.toContain("C-p");
    const none = bottom({});
    expect(none).not.toContain("C-n new");
    expect(none).not.toContain("C-p");
    // The top border is brand, counts and the right path segment.
    const h = harness({ board, initialThreadId: t1, createThread: () => ({ ok: true, id: "t2" }) });
    const narrow = plain(h.view.render(50)[0]!);
    expect(narrow).toContain("📁");
    expect(narrow).not.toContain("C-");
  });

  test("ctrl-n is modal over an active form: menu keys move the menu, escape returns to the form unanswered", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, FORM_HTML);
    const h = harness({
      board,
      rows: 63,
      initialThreadId: t1,
      initialFocus: "input",
      createThread: () => ({ ok: true, id: "t2" }),
      createPlanThread: () => ({ ok: true, id: "t3" }),
    });
    h.view.render(120);
    tabToForm(h.view);
    expect(h.view.focus).toBe("form");
    const before = rightText(h.view.render(120));
    h.view.handleInput("\x0e");
    let left = leftText(h.view.render(120));
    expect(left).toContain("Thread kind:");
    expect(left).toContain("▌ Topic");
    // j/k move the menu, never the form's controls.
    h.view.handleInput("j");
    expect(leftText(h.view.render(120))).toContain("▌ Plan");
    h.view.handleInput("k");
    expect(leftText(h.view.render(120))).toContain("▌ Topic");
    h.view.handleInput("\x1b");
    expect(h.view.focus).toBe("form");
    left = leftText(h.view.render(120));
    expect(left).not.toContain("Thread kind:");
    expect(h.sentForms).toEqual([]);
    expect(rightText(h.view.render(120))).toBe(before);
  });

  test("ctrl-n overlays the TODO checklist while an active TODO prompt keeps input", () => {
    const board = createBoard();
    applyEvent(board, buildCreateEvent(board, "General", 10, undefined, true));
    const todoEvent = buildTodoThreadEvent(board, 20, "t0");
    applyEvent(board, todoEvent);
    let current: TodoPhase[] = cloneTodoPhases([
      { name: "Plan", tasks: [{ content: "Add tests", status: "pending" }] },
    ]);
    const commits: TodoPhase[][] = [];
    const h = harness({
      board,
      initialThreadId: todoEvent.id,
      initialFocus: "conversation",
      createThread: () => ({ ok: true, id: "t2" }),
      createPlanThread: () => ({ ok: true, id: "t3" }),
      todoPhases: () => current,
      commitTodo: next => {
        current = cloneTodoPhases(next);
        commits.push(cloneTodoPhases(next));
        return { ok: true as const };
      },
    });
    h.view.render(120);
    h.view.handleInput("\x0e");
    expect(leftText(h.view.render(120))).toContain("Thread kind:");
    // Menu keys never reach the checklist.
    h.view.handleInput(" ");
    h.view.handleInput("a");
    h.view.handleInput("j");
    expect(leftText(h.view.render(120))).toContain("▌ Plan");
    expect(commits).toEqual([]);
    h.view.handleInput("\x1b");
    expect(h.view.focus).toBe("conversation");
    expect(plain(rightText(h.view.render(120)))).not.toContain("Add task:");
    // An open TODO prompt owns input: ctrl-n never opens the menu.
    h.view.handleInput("a");
    h.view.handleInput("\x0e");
    expect(plain(rightText(h.view.render(120)))).toContain("Add task:");
    expect(leftText(h.view.render(120))).not.toContain("Thread kind:");
    h.view.handleInput("\x1b");
    expect(h.view.focus).toBe("conversation");
  });

  test("a compaction cover swallows ctrl-n and cancels an open menu while escape keeps the overlay behavior", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    let run: CompactRun | undefined;
    const h = harness({
      board,
      initialThreadId: t1,
      initialFocus: "input",
      createThread: () => ({ ok: true, id: "t2" }),
      createPlanThread: () => ({ ok: true, id: "t3" }),
      compactRun: () => run,
    });
    h.view.render(120);
    h.view.handleInput("\x0e");
    expect(leftText(h.view.render(120))).toContain("Thread kind:");
    run = { initiator: "board", phase: "running", startedAt: Date.now() - 500 };
    expect(footerText(h.view.render(120))).toContain("Compacting...");
    expect(leftText(h.view.render(120))).not.toContain("Thread kind:");
    // While covered, ctrl-n is swallowed and escape changes only the focus.
    h.view.handleInput("\x0e");
    expect(leftText(h.view.render(120))).not.toContain("Thread kind:");
    h.view.handleInput("\x1b");
    expect(h.view.focus).toBe("threads");
    expect(footerText(h.view.render(120))).toContain("Compacting...");
    expect(h.results).toEqual([]);
  });

  test("ctrl-n opens the thread menu over an open Context detail overlay", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({
      board,
      initialThreadId: t1,
      initialFocus: "input",
      createThread: () => ({ ok: true, id: "t2" }),
      createPlanThread: () => ({ ok: true, id: "t3" }),
      readContextDetail: async () => undefined,
    });
    h.view.render(120);
    h.view.openContextDetail();
    for (let step = 0; step < 10; step += 1) await Promise.resolve();
    expect(rightText(h.view.render(120))).toContain("Full breakdown unavailable on this host.");
    h.view.handleInput("\x0e");
    let left = leftText(h.view.render(120));
    expect(left).toContain("Thread kind:");
    expect(rightText(h.view.render(120))).toContain("Full breakdown unavailable on this host.");
    h.view.handleInput("j");
    expect(leftText(h.view.render(120))).toContain("▌ Plan");
    // Escape cancels the menu first; the next Escape closes Context detail.
    h.view.handleInput("\x1b");
    left = leftText(h.view.render(120));
    expect(left).not.toContain("Thread kind:");
    expect(rightText(h.view.render(120))).toContain("Full breakdown unavailable on this host.");
    h.view.handleInput("\x1b");
    expect(rightText(h.view.render(120))).toContain("Reply to this thread");
  });

  test("clicking a kind row in the Stream menu selects and advances; outside rows and stale hits are ignored", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    const h = harness({
      board,
      initialFocus: "threads",
      createThread: () => ({ ok: true, id: "t2" }),
      createPlanThread: () => ({ ok: true, id: "t3" }),
    });
    const clickText = (text: string): void => {
      const lines = h.view.render(120);
      const index = lines.findIndex(line => plain(line).includes(text));
      expect(index).toBeGreaterThan(0);
      const col = plain(lines[index]!).indexOf(text);
      h.view.handleInput(`\x1b[<0;${col + 1};${index + 1}M`);
    };
    h.view.render(120);
    h.view.handleInput("\x0e");
    clickText("Plan");
    let left = leftText(h.view.render(120));
    expect(left).toContain("New plan");
    expect(left).toContain("Thread title:");
    h.view.handleInput("\x1b");
    clickText("Topic");
    left = leftText(h.view.render(120));
    expect(left).toContain("New thread");
    expect(left).not.toContain("New plan");
    expect(left).toContain("Thread title:");
    h.view.handleInput("\x1b");
    clickText("Thread kind:");
    left = leftText(h.view.render(120));
    expect(left).toContain("Thread kind:");
    expect(left).not.toContain("Thread title:");
    const lines = h.view.render(120);
    const planRow = lines.findIndex(line => plain(line).includes("Plan"));
    const planCol = plain(lines[planRow]!).indexOf("Plan") + 1;
    expect(planRow).toBeGreaterThan(0);
    h.view.handleInput("\x1b");
    expect(leftText(h.view.render(120))).not.toContain("Thread kind:");
    h.view.handleInput(`\x1b[<0;${planCol};${planRow + 1}M`);
    left = leftText(h.view.render(120));
    expect(left).not.toContain("Thread kind:");
    expect(left).not.toContain("Thread title:");
  });

  test("menu keys and title-step clicks never edit or focus the composer", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({
      board,
      initialThreadId: t1,
      initialFocus: "input",
      createThread: () => ({ ok: true, id: "t2" }),
      createPlanThread: () => ({ ok: true, id: "t3" }),
    });
    h.view.render(120);
    h.view.handleInput("draft");
    expect(composerText(h.view.render(120))).toBe("draft");
    h.view.handleInput("\x0e");
    h.view.handleInput("j");
    expect(leftText(h.view.render(120))).toContain("▌ Plan");
    h.view.handleInput("k");
    h.view.handleInput("\r");
    expect(leftText(h.view.render(120))).toContain("Thread title:");
    h.view.handleInput("Z");
    let lines = h.view.render(120);
    expect(leftText(lines)).toContain("Z");
    expect(composerText(lines)).toBe("draft");
    expect(h.view.focus).toBe("input");
    // A click in the Stream menu's title step changes neither focus nor the composer draft.
    const firstRow = lines.findIndex(line => plain(line).includes("New thread"));
    expect(firstRow).toBeGreaterThan(0);
    h.view.handleInput(`\x1b[<0;4;${firstRow + 1}M`);
    expect(h.view.focus).toBe("input");
    lines = h.view.render(120);
    expect(composerText(lines)).toBe("draft");
    h.view.handleInput("\x1b");
    h.view.handleInput("\x1b");
    expect(h.view.focus).toBe("input");
    expect(composerText(h.view.render(120))).toBe("draft");
  });

  test("the menu is modal for pointer events in Threads, Conversation, Input and Stream", () => {
    for (const step of ["kind", "title"] as const) {
      const board = createBoard();
      const t1 = open(board, "One", "first line", 1_000);
      post(board, t1, "alpha line one\nalpha line two", 1_001);
      open(board, "Two", "second line", 1_002);
      const copies: string[] = [];
      const drafts = new Map([[t1, "keep draft"]]);
      const h = harness({
        board,
        rows: 50,
        drafts,
        initialThreadId: t1,
        initialFocus: "threads",
        createThread: () => ({ ok: true, id: "t3" }),
        createPlanThread: () => ({ ok: true, id: "t4" }),
        copy: async text => {
          copies.push(text);
          return { ok: true };
        },
      });
      const send = (action: "press" | "drag" | "release", col: number, row: number): void => {
        const button = action === "drag" ? 32 : 0;
        const suffix = action === "release" ? "m" : "M";
        h.view.handleInput(`\x1b[<${button};${col + 1};${row + 1}${suffix}`);
      };
      const wheel = (down: boolean, col: number, row: number): void => {
        h.view.handleInput(`\x1b[<${down ? 65 : 64};${col + 1};${row + 1}M`);
      };
      h.view.render(120);
      h.view.handleInput("\x0e");
      if (step === "title") h.view.handleInput("\r");
      const lines = h.view.render(120);
      const baseline = [...lines];
      expect(h.view.focus).toBe("threads");
      expect(h.view.selectedThreadId).toBe(t1);
      expect(composerText(lines)).toBe("keep draft");
      const divider = dividerColumn(lines);
      // Threads card and pane-space coordinates.
      const secondCardRow = lines.findIndex(line => plain(line).slice(0, divider).includes("[t2]"));
      expect(secondCardRow).toBeGreaterThan(0);
      const secondCardCol = plain(lines[secondCardRow]!).indexOf("[t2]");
      // Conversation row and Input composer row coordinates.
      const conversationRow = lines.findIndex(line =>
        plain(line).slice(divider + 1, -1).includes("alpha line one"),
      );
      expect(conversationRow).toBeGreaterThan(0);
      const conversationPaneRow = plain(lines[conversationRow]!).slice(divider + 1, -1);
      const conversationCol = divider + 1 + conversationPaneRow.indexOf("alpha line one");
      const inputRow = lines.findIndex(line => plain(line).includes("keep draft"));
      expect(inputRow).toBeGreaterThan(0);
      const inputCol = plain(lines[inputRow]!).indexOf("keep draft");
      // Threads: press/drag/release on the other card and wheel over the list.
      send("press", secondCardCol, secondCardRow);
      send("drag", secondCardCol + 4, secondCardRow);
      send("release", secondCardCol + 4, secondCardRow);
      wheel(true, secondCardCol, secondCardRow);
      wheel(false, secondCardCol, secondCardRow);
      // Conversation: click, drag text, wheel.
      send("press", conversationCol, conversationRow);
      send("drag", conversationCol + 12, conversationRow);
      send("release", conversationCol + 12, conversationRow);
      wheel(true, conversationCol, conversationRow);
      // Input: click, drag, wheel around the composer draft.
      send("press", inputCol, inputRow);
      send("drag", inputCol + 4, inputRow);
      send("release", inputCol + 4, inputRow);
      wheel(true, inputCol, inputRow);
      // Stream outside hit rows: heading clicks are ignored.
      const heading = step === "kind" ? "Thread kind:" : "Thread title:";
      const headingRow = lines.findIndex(line => plain(line).slice(1, divider).includes(heading));
      expect(headingRow).toBeGreaterThan(0);
      const headingCol = plain(lines[headingRow]!).indexOf(heading);
      send("press", headingCol, headingRow);
      send("release", headingCol, headingRow);
      expect(h.view.focus).toBe("threads");
      expect(h.view.selectedThreadId).toBe(t1);
      expect(composerText(h.view.render(120))).toBe("keep draft");
      expect(copies).toEqual([]);
      expect(h.view.render(120)).toEqual(baseline);
      if (step === "kind") {
        // The one live pointer path: a Stream kind-row click selects Plan and advances.
        const planRow = lines.findIndex(line => plain(line).slice(1, divider).includes("Plan"));
        expect(planRow).toBeGreaterThan(0);
        const planCol = plain(lines[planRow]!).indexOf("Plan");
        send("press", planCol, planRow);
        send("release", planCol, planRow);
        const left = leftText(h.view.render(120));
        expect(left).toContain("New plan");
        expect(left).toContain("Thread title:");
      }
    }
  });

  test("an oversight thread offers no review & close", async () => {
    const board = createBoard();
    applyEvent(board, buildCreateEvent(board, "Oversight", 10, undefined, true));
    const h = harness({
      board,
      initialThreadId: "t1",
      initialFocus: "threads",
      createThread: () => ({ ok: true, id: "t2" }),
      createPlanThread: () => ({ ok: true, id: "t3" }),
    });
    expect(h.view.selectedThreadId).toBe("t1");
    const bottom = footerText(h.view.render(200));
    expect(bottom).not.toContain("C-r review & close");
    expect(bottom).toContain("C-n new");
    expect(plain(h.view.render(200)[0]!)).not.toContain("OVERSIGHT");
    // No review hint, so a click on that stretch cannot request a review.
    h.view.handleInput("\x1b[<0;40;40M");
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    expect(h.sent).toEqual([]);
    // A topic thread keeps the review hint.
    const topic = createBoard();
    const topicId = open(topic, "One", "first", 10);
    const topicBottom = footerText(
      harness({
        board: topic,
        initialThreadId: topicId,
        createThread: () => ({ ok: true, id: "t2" }),
        createPlanThread: () => ({ ok: true, id: "t3" }),
      }).view.render(200),
    );
    expect(topicBottom).toContain("C-r review & close");
    expect(topicBottom).toContain("C-n new");
  });

  test("bottom actions share the hint style instead of accent", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({
      board,
      initialThreadId: t1,
      initialFocus: "threads",
      theme: frameTheme,
      createThread: () => ({ ok: true, id: "t2" }),
    });
    const lines = h.view.render(200);
    const dim = `\x1b[38;5;${FRAME_COLORS.dim}m`;
    const reviewLine = lines.find(line => plain(line).includes("C-r review & close"))!;
    const newLine = lines.find(line => plain(line).includes("C-n new"))!;
    expect(reviewLine).toContain(`${dim}C-r review & close\x1b[39m`);
    expect(newLine).toContain(`${dim}C-n new\x1b[39m`);
    expect(lines.join("")).not.toContain(`\x1b[38;5;${FRAME_COLORS.accent}mC-r review & close`);
    // The top border carries no hints at all.
    expect(lines[0]!).not.toContain("↑/↓ select");
    expect(lines[0]!).not.toContain("C-r");
  });

  test("ctrl-r records and sends the review request", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "threads" });
    h.view.render(120);
    h.view.handleInput("\x12");
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    expect(h.sent).toEqual([[t1, REVIEW_REQUEST]]);
    // The oversight thread can never be closed, so the key posts nothing there.
    const oversight = createBoard();
    applyEvent(oversight, buildCreateEvent(oversight, "Oversight", 10, undefined, true));
    const o = harness({ board: oversight, initialThreadId: "t1", initialFocus: "threads" });
    o.view.render(120);
    o.view.handleInput("\x12");
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    expect(o.sent).toEqual([]);
  });

  test("bottom hints advertise C-k compact only when the seam exists", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const withSeam = harness({ board, initialThreadId: t1, initialFocus: "input", compact: () => {} });
    const wide = footerText(withSeam.view.render(200));
    // Review first (the click target never moves), then compact before the create actions.
    expect(wide.indexOf("C-r review & close")).toBeLessThan(wide.indexOf("C-k compact"));
    expect(wide.indexOf("C-k compact")).toBeLessThan(wide.indexOf("esc exit"));
    const inputRun = (width: number): string => footerText(withSeam.view.render(width));
    expect(inputRun(120)).toContain("C-k compact");
    // The narrow frame keeps its invariants: review survives, nothing is cut mid-word.
    expect(inputRun(85)).toContain("C-r review & close");
    expect(inputRun(85)).toContain("C-k compact");
    expect(inputRun(85)).not.toContain("…");
    const without = harness({ board, initialThreadId: t1, initialFocus: "input" });
    expect(footerText(without.view.render(200))).not.toContain("C-k");
  });

  test("ctrl-k compacts once while the injected run holds the marker", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    let run: CompactRun | undefined;
    let calls = 0;
    const h = harness({
      board,
      initialThreadId: t1,
      initialFocus: "threads",
      compact: () => {
        calls += 1;
      },
      compactRun: () => run,
    });
    h.view.render(120);
    h.view.handleInput("\x0b");
    expect(calls).toBe(1);
    // The extension starts the run after its snapshot: until it reports, the footer is clean.
    expect(footerText(h.view.render(120))).not.toContain("Compacting...");
    run = { initiator: "board", phase: "running", startedAt: Date.now() };
    expect(footerText(h.view.render(120))).toContain("Compacting...");
    // A second press while the run is live is a no-op.
    h.view.handleInput("\x0b");
    h.view.handleInput("\x0b");
    expect(calls).toBe(1);
    run = undefined;
    expect(footerText(h.view.render(120))).not.toContain("Compacting...");

    // Without the seam the key is inert and draws no marker.
    const inert = harness({ board, initialThreadId: t1, initialFocus: "input" });
    inert.view.render(120);
    inert.view.handleInput("\x0b");
    expect(footerText(inert.view.render(120))).not.toContain("Compacting...");
  });

  test("the compaction marquee owns the footer row and hides the hints", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    let run: CompactRun | undefined = { initiator: "board", phase: "running", startedAt: Date.now() };
    const h = harness({ board, initialThreadId: t1, initialFocus: "input", compactRun: () => run });
    const lines = h.view.render(120);
    const row = plain(lines[footerTop(lines)]!);
    // The repeating marquee fills the footer row and keeps every hint out.
    expect(row).toContain(" · Compacting... · Compacting...");
    expect(footerText(lines)).not.toContain("tab pane");
    expect(row).not.toMatch(/C-/);
    expect(visibleWidth(lines[footerTop(lines)]!)).toBe(120);
    expect(bottomBorderText(lines)).toMatch(/^╰─+╯$/u);
    run = undefined;
    expect(footerText(h.view.render(120))).not.toContain("Compacting...");
  });

  test("a host auto-compaction paints the overlay like a board run", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    // Past the reveal: a long host run covers Input exactly like a board run.
    let run: CompactRun | undefined = {
      initiator: "host",
      phase: "running",
      startedAt: Date.now() - 500,
      map: compactMapFixture(),
    };
    const h = harness({ board, initialThreadId: t1, initialFocus: "input", compactRun: () => run });
    const host = h.view.render(120);
    expect(footerText(host)).toContain("Compacting...");
    expect(rightText(host)).toContain("Compacting context");
    expect(rightText(host)).not.toContain("Reply to this thread");
    // A failed host run paints its error over Input, then the composer returns.
    run = {
      initiator: "host",
      phase: "failed",
      startedAt: Date.now() - 500,
      finishedAt: Date.now(),
      error: "boom",
    };
    const failed = h.view.render(120);
    expect(footerText(failed)).not.toContain("Compacting...");
    expect(rightText(failed)).toContain("compaction failed");
    expect(rightText(failed)).not.toContain("Reply to this thread");
    run = undefined;
    expect(footerText(h.view.render(120))).not.toContain("Compacting...");
  });

  test("escape while the overlay covers Input never cancels the hidden form", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, FORM_HTML);
    let run: CompactRun | undefined;
    const h = harness({ board, rows: 63, initialThreadId: t1, initialFocus: "input", compactRun: () => run });
    h.view.render(120);
    tabToForm(h.view);
    // SQLite, Postgres, then the automatic Other row and its editor: answer before the run starts.
    h.view.handleInput("\x1b[B");
    h.view.handleInput("\x1b[B");
    h.view.handleInput("needle");
    expect(rightText(h.view.render(120))).toContain("needle");
    // The overlay now covers Input; escape must reach neither the form's cancel nor the board.
    run = { initiator: "host", phase: "running", startedAt: Date.now() - 500, map: compactMapFixture() };
    expect(rightText(h.view.render(120))).toContain("Compacting context");
    h.view.handleInput("\x1b");
    expect(h.view.focus).toBe("threads");
    expect(rightText(h.view.render(120))).toContain("Compacting context");
    // The hold clears: the form is still open with the operator's answer intact.
    run = undefined;
    const restored = h.view.render(120);
    expect(rightText(restored)).toContain("Which database?");
    expect(rightText(restored)).toContain("needle");
  });

  test("an empty composer recalls history and down restores it", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input" });
    h.view.render(120);
    h.view.handleInput("hello");
    h.view.handleInput("\r");
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    h.view.handleInput("\x1b[A");
    expect(composerText(h.view.render(120))).toBe("hello");
    h.view.handleInput("\x1b[B");
    expect(composerText(h.view.render(120))).toBe("Reply to this thread");
  });

  test("a typed draft keeps up/down for the caret", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input" });
    h.view.render(120);
    h.view.handleInput("hello");
    h.view.handleInput("\r");
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    h.view.handleInput("draft");
    h.view.handleInput("\x1b[A");
    expect(composerText(h.view.render(120))).toBe("draft");
  });

  test("editing a recalled entry then up keeps the edit", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input" });
    h.view.render(120);
    h.view.handleInput("hello");
    h.view.handleInput("\r");
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    h.view.handleInput("\x1b[A");
    h.view.handleInput("!");
    h.view.handleInput("\x1b[A");
    expect(composerText(h.view.render(120))).toBe("hello!");
  });

  test("clicking the bottom review hint requests review", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "threads", rows: 40 });
    const lines = h.view.render(160);
    const hintRow = lines.findIndex(line => plain(line).includes("C-r review & close"));
    expect(hintRow).toBeGreaterThan(0);
    const col = plain(lines[hintRow]!).indexOf("C-r review & close");
    expect(col).toBeGreaterThan(0);
    // Mouse rows and columns are 1-based.
    h.view.handleInput(`\x1b[<0;${col + 1};${hintRow + 1}M`);
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    expect(h.sent).toEqual([[t1, REVIEW_REQUEST]]);
    // The same column on the top border and a blank bottom column are not review targets.
    h.view.handleInput(`\x1b[<0;${col + 1};1M`);
    h.view.handleInput("\x1b[<0;4;40M");
    // Neither the separator nor a blank fill cell of the bottom row requests review.
    h.view.handleInput(`\x1b[<0;${col + 1};${hintRow}M`);
    h.view.handleInput(`\x1b[<0;4;${hintRow + 1}M`);
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    expect(h.sent).toHaveLength(1);
    // At 120 the review sits inside the single run: the rect follows its drawn offset.
    const narrow = h.view.render(120);
    const narrowRow = footerTop(narrow);
    const narrowCol = plain(narrow[narrowRow]!).indexOf("C-r review & close");
    expect(narrowCol).toBeGreaterThan(0);
    h.view.handleInput(`\x1b[<0;${narrowCol + 1};${narrowRow + 1}M`);
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    expect(h.sent).toHaveLength(2);
  });

  test("the hints form one right-justified run ending at the corner tail", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({
      board,
      initialThreadId: t1,
      initialFocus: "input",
      requestUpdate: () => {},
      compact: () => {},
      createThread: () => ({ ok: true, id: "t2" }),
      createPlanThread: () => ({ ok: true, id: "t3" }),
    });
    // Room is inner - lead - tail; the run ends at the blank tail, and the blank fill is to its left.
    const cases = [
      {
        width: 120,
        start: 32,
        visible: [
          "tab pane",
          "C-u request update",
          "C-r review & close",
          "C-k compact",
          "C-n new",
          "esc exit",
        ],
        dropped: [] as string[],
      },
      {
        width: 85,
        start: 8,
        visible: [
          "tab pane",
          "C-u request update",
          "C-r review & close",
          "C-k compact",
          "C-n new",
        ],
        dropped: ["esc exit"],
      },
    ];
    for (const { width, start, visible, dropped } of cases) {
      const lines = h.view.render(width);
      const row = plain(lines[footerTop(lines)]!);
      expect(lines).toHaveLength(40);
      expect(row.endsWith("  │")).toBe(true);
      expect(row.slice(1, start)).toMatch(/^ +$/u);
      expect(row.indexOf(visible[0]!)).toBe(start);
      // Blank fill around the content: no rule before or after the run.
      expect(row).not.toContain("─");
      for (const hint of visible) expect(row).toContain(hint);
      for (const hint of dropped) expect(row).not.toContain(hint);
      // One continuous container: no divider tee cuts a hint, and nothing is cut mid-word.
      expect(row).not.toContain("┴");
      expect(row).not.toContain("…");
      // The separator above carries the only bottom tee; the border below is plain.
      expect(cellAt(lines[separatorRow(lines)]!, dividerColumn(lines))).toBe("┴");
      expect(bottomBorderText(lines)).toMatch(/^╰─+╯$/u);
    }
  });

  test("border rows keep a space and rule before the right corner", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: t1 });
    for (const width of [120, 94, 80]) {
      const lines = h.view.render(width);
      const top = plain(lines[0]!);
      const bottom = bottomBorderText(lines);
      expect(top.endsWith("─╮")).toBe(true);
      expect(bottom.endsWith("──╯")).toBe(true);
      expect(visibleWidth(lines[0]!)).toBe(width);
      expect(visibleWidth(lines.at(-1)!)).toBe(width);
      // The bottom row keeps its framed right corner, and a blank cell sits before it.
      const footer = plain(lines[footerTop(lines)]!);
      expect(footer.endsWith("  │")).toBe(true);
      expect(footer.at(-2)).toBe(" ");
    }
    const top = plain(h.view.render(120)[0]!);
    expect(top).toContain("📁 /tmp/viboard ─");
    expect(top.at(-2)).toBe("─");
    // The hint run drops whole; the reply hint is on screen, not cut at the corner.
    expect(footerText(h.view.render(120))).toContain("enter or type to reply");
  });

  test("top border carries path then git and drops git before path", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    const status = () => ({
      cwd: "/tmp/viboard",
      git: { branch: "main", staged: 0, unstaged: 2, untracked: 1 },
    });
    const h = harness({ board, status });
    for (const width of [85, 94, 120, 160]) {
      expect(visibleWidth(h.view.render(width)[0]!)).toBe(width);
    }
    const wide = h.view.render(160);
    expect(plain(wide[0]!)).toContain("📁 /tmp/viboard > ⑂ main *2 ?1");
    expect(plain(wide[0]!)).not.toContain("[t1]");
    expect(visibleWidth(wide[0]!)).toBe(160);
    const mid = h.view.render(47);
    expect(plain(mid[0]!)).toContain("📁 /tmp/viboard");
    expect(plain(mid[0]!)).not.toContain("⑂");
    expect(visibleWidth(mid[0]!)).toBe(47);
    expect(plain(mid[0]!).endsWith("─╮")).toBe(true);
    const tight = h.view.render(25);
    expect(plain(tight[0]!)).not.toContain("📁");
    expect(plain(tight[0]!)).not.toContain("⑂");
    expect(visibleWidth(tight[0]!)).toBe(25);
  });

  test("an empty board keeps its rule run to the corner without a blank inside it", () => {
    const board = createBoard();
    const h = harness({ board });
    for (const width of [120, 94, 25]) {
      const top = plain(h.view.render(width)[0]!);
      expect(top.endsWith("─╮")).toBe(true);
      expect(visibleWidth(h.view.render(width)[0]!)).toBe(width);
      expect(top).not.toMatch(/─+ ─+/);
    }
  });

test("row 0 puts path in the right segment after muted counts", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 1_000);
    // Answered, so the await count stays suppressed and the counts under test are unchanged.
    applyEvent(board, buildReplyEvent(t1, "ok", 1_001));
    const lines = harness({ board, theme: frameTheme, initialFocus: "threads" }).view.render(200);
    const top = lines[0]!;
    expect(plain(top)).toContain("ViBoard > 1 open > sort created");
    expect(plain(top)).toContain("📁 /tmp/viboard");
    expect(plain(top).indexOf("📁")).toBeGreaterThan(plain(top).indexOf("sort created"));
    expect(plain(top)).not.toContain("[t1]");
    expect(top).toContain("\x1b[38;5;240m1 open\x1b[39m");
    expect(top).not.toContain("Threads");
  });

  test("the right segment starts one rule cell right of the junction", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const lines = harness({ board, theme: frameTheme, initialFocus: "threads" }).view.render(200);
    const top = plain(lines[0]!);
    const junction = top.indexOf("┬");
    expect(junction).toBeGreaterThan(0);
    // One rule cell and one gap cell: `┬─ 📁`.
    expect(top[junction + 1]).toBe("─");
    expect(top[junction + 2]).toBe(" ");
    expect(top.indexOf("📁")).toBe(junction + 3);
    // The conversation pane's first row is the label row, one cell in from the frame.
    const firstRow = rightText(lines).split("\n")[0]!;
    expect(firstRow).toMatch(/^ (Director|Operator) · /);
    expect(rightText(lines)).not.toContain("t1 · One");
  });

  test("a live status row shimmers on its card while the bottom border stays a rule run", () => {
    const board = createBoard();
    applyEvent(board, buildCreateEvent(board, "General", 10, undefined, true));
    const shimmerTheme = fakeTheme({
      style: (tokens: string | undefined, text: string) =>
        `\x1b[38;5;${tokens?.includes("accent") ? "33" : tokens?.includes("muted") ? "250" : "244"}m${text}\x1b[39m`,
    });
    let working: string | undefined;
    const h = harness({
      board,
      theme: shimmerTheme,
      status: () => ({ cwd: "/tmp/viboard", working }),
    });
    const quiet = h.view.render(120);
    expect(leftText(quiet)).toContain("idle");
    // Idle rows are plain: no palette ANSI on the card.
    expect(leftText(quiet)).not.toContain("\x1b[38;5;");

    working = "Working…";
    const live = h.view.render(120);
    expect(leftText(live)).toContain("Working…");
    // The host shimmer paints the row from its palette tiers; the muted fallback emits none.
    expect(live.some(line => plain(line).includes("Working…") && line.includes("\x1b[38;5;"))).toBe(true);
    // The bottom border owns no messages: the marker is only for a send or a compaction run.
    const bottom = bottomBorderText(live);
    expect(bottom).not.toContain("Working…");
    expect(bottom).toMatch(/^╰─+╯$/u);
    expect(bottom).not.toContain("┴");
    // Hints keep their full-width run while a card shows activity.
    expect(footerText(live)).toContain("↑/↓ select");
    expect(footerText(live)).toContain("tab pane");
  });

  test("the Stream strip shows the model, never activity, with shimmer off across selections", () => {
    const board = createBoard();
    const ids = Array.from({ length: 8 }, (_, index) => open(board, `Thread ${index}`, `body ${index}`, 10 + index));
    let working: string | undefined;
    const h = harness({
      board,
      shimmer: () => undefined,
      status: () => ({ cwd: "/tmp/viboard", model: "m", working }),
      stream: () => ({ blocks: [], active: true, updatedAt: 1, rate: 12.3 }),
      initialThreadId: ids[0],
    });
    const stripText = (lines: readonly string[]): string => {
      const row = stripRows(lines)[0]!;
      return leftText(lines).split("\n")[row]!;
    };
    const idle = h.view.render(120);
    expect(stripText(idle)).toContain("m");
    expect(stripText(idle)).toContain("12.3 t/s");
    expect(stripText(idle)).not.toContain("idle");
    expect(stripText(idle)).not.toContain("Working…");
    expect(stripText(idle)).not.toContain("waiting for worker…");
    expect(stripText(idle)).not.toContain("worker result pending");

    working = "Waiting for palette worker to finish";
    const live = h.view.render(120);
    expect(stripText(live)).toContain("m");
    expect(stripText(live)).toContain("12.3 t/s");
    expect(stripText(live)).not.toContain("Waiting for palette worker to finish");
    expect(stripText(live)).not.toContain("Working…");
    expect(stripText(live)).not.toContain("idle");
    expect(stripText(live)).not.toContain("waiting for worker…");
    expect(stripText(live)).not.toContain("worker result pending");
    // Shimmer is off, so repeated frames are byte-identical and never depend on an animation tick.
    expect(stripText(h.view.render(120))).toBe(stripText(live));
    // Changing the selected thread keeps the model and rate on the strip.
    h.view.reveal(ids.at(-1)!, "threads");
    expect(stripText(h.view.render(120))).toContain("m");
    expect(stripText(h.view.render(120))).toContain("12.3 t/s");
    expect(stripText(h.view.render(120))).not.toContain("Waiting for palette worker to finish");

    working = undefined;
    const settled = h.view.render(120);
    expect(stripText(settled)).toContain("m");
    expect(stripText(settled)).not.toContain("idle");
    expect(stripText(settled)).not.toContain("Working…");
  });

  test("an approved plan card shows Director activity while working and approved when idle", () => {
    const board = createBoard();
    applyEvent(board, buildCreateEvent(board, "Approved", 40, { path: "local://approved-plan.md" }));
    applyEvent(board, buildProposeEvent("t1", "local://approved-plan.md", "Plan body", planChoiceHtml(), 50));
    applyEvent(board, buildReplyEvent("t1", "go", 60, { decision: "execute" }));
    let working: string | undefined;
    const h = harness({
      board,
      initialThreadId: "t1",
      status: () => ({ cwd: "/tmp/viboard", working }),
    });
    const idleRows = visibleCardRows(h.view.render(120), "t1");
    expect(idleRows).toBeDefined();
    expect(idleRows![3]).toContain("approved");

    working = "Working…";
    const workingRows = visibleCardRows(h.view.render(120), "t1");
    expect(workingRows).toBeDefined();
    expect(workingRows![3]).toContain("Working…");

    working = "Implementing the plan";
    const intentRows = visibleCardRows(h.view.render(120), "t1");
    expect(intentRows).toBeDefined();
    expect(intentRows![3]).toContain("Implementing the plan");

    working = undefined;
    const backRows = visibleCardRows(h.view.render(120), "t1");
    expect(backRows).toBeDefined();
    expect(backRows![3]).toContain("approved");
    expect(backRows![3]).not.toContain("Working…");
  });

  test("a drafting plan shimmers its row while a review row paints warning and approved stays muted", () => {
    vi.useFakeTimers();
    try {
      const board = createBoard();
      applyEvent(board, buildCreateEvent(board, "Draft", 10, { path: "local://draft-plan.md" }));
      applyEvent(board, buildCreateEvent(board, "Review", 20, { path: "local://review-plan.md" }));
      applyEvent(board, buildProposeEvent("t2", "local://review-plan.md", "Plan body", planChoiceHtml(), 30));
      applyEvent(board, buildCreateEvent(board, "Approved", 40, { path: "local://approved-plan.md" }));
      applyEvent(board, buildProposeEvent("t3", "local://approved-plan.md", "Plan body", planChoiceHtml(), 50));
      applyEvent(board, buildReplyEvent("t3", "go", 60, { decision: "execute" }));
      const paint = (tokens: string | undefined, text: string) =>
        `\x1b[38;5;${
          tokens?.includes("warning") ? "202" : tokens?.includes("accent") ? "33" : tokens?.includes("text") ? "250" : "244"
        }m${text}\x1b[39m`;
      const statusTheme = fakeTheme({
        style: paint,
        fg: paint,
        has: (key: string) => ["borderAccent", "success", "warning", "text"].includes(key),
        hex: (key: string) =>
          ({ borderAccent: "#4ca1ff", success: "#89d281", warning: "#e1d22a", text: "#ffffff" })[key]!,
      });
      // The review card is selected: the highlight overrides its selected `text` row paint.
      const h = harness({ board, theme: statusTheme, initialThreadId: "t2" });
      const frames = (word: string): string[] => {
        const rows: string[] = [];
        for (let tick = 0; tick < 12; tick += 1) {
          const row = h.view.render(120).find(line => plain(line).includes(word));
          expect(row).toBeDefined();
          rows.push(row!);
          vi.advanceTimersByTime(100);
        }
        return rows;
      };
      const drafting = frames("drafting plan");
      expect(new Set(drafting).size).toBeGreaterThan(1);
      expect(drafting.join("")).not.toContain("\x1b[38;5;202m");
      // A wait paints warning whether the card is selected or not.
      const waiting = frames("waiting for you")[0]!;
      expect(waiting).toContain("\x1b[38;5;202m");
      // An approved plan is a static muted row: the same paint at every tick.
      const approved = frames("approved");
      expect(new Set(approved).size).toBe(1);
      expect(approved[0]!).toContain("\x1b[38;5;244m");
    } finally {
      vi.useRealTimers();
    }
  });

  test("live status rows paint their state hue in truecolor, statically when shimmer is off", () => {
    const board = createBoard();
    applyEvent(board, buildCreateEvent(board, "General", 10, undefined, true));
    const paint = (tokens: string | undefined, text: string) =>
      `\x1b[38;5;${
        tokens?.includes("warning") ? "202" : tokens?.includes("success") ? "42" : tokens?.includes("accent") ? "33" : tokens?.includes("text") ? "250" : "244"
      }m${text}\x1b[39m`;
    const hexTheme = fakeTheme({
      style: paint,
      fg: paint,
      has: (key: string) => ["borderAccent", "success", "warning", "text"].includes(key),
      hex: (key: string) =>
        ({ borderAccent: "#4ca1ff", success: "#89d281", warning: "#e1d22a", text: "#ffffff" })[key]!,
    });
    let working: string | undefined;
    const h = harness({ board, theme: hexTheme, status: () => ({ cwd: "/tmp/viboard", working }), initialThreadId: "t1" });
    const row = (lines: readonly string[], word: string): string => lines.find(line => plain(line).includes(word))!;
    // The shimmer sweeps three blends of the state's hex toward the text colour,
    // so assert the hue by the first painted cell's blend of that state's hex.
    const hueOf = (text: string): string => {
      working = text;
      const liveRow = row(h.view.render(120), text);
      return sgrAt(liveRow, plain(liveRow).indexOf(text));
    };
    expect(["137;210;129", "178;226;173", "220;242;217"]).toContain(hueOf("waiting for worker…").slice(7, -1));
    expect(["225;210;42", "236;226;117", "246;242;191"]).toContain(hueOf("worker result pending").slice(7, -1));
    expect(["76;161;255", "139;194;255", "201;227;255"]).toContain(hueOf("Working…").slice(7, -1));
    for (const text of ["waiting for worker…", "worker result pending", "Working…"]) {
      working = text;
      const liveRow = row(h.view.render(120), text);
      // The status text itself paints in the state hue; border chrome keeps its muted 244.
      const at = plain(liveRow).indexOf(text);
      expect(sgrAt(liveRow, at)).toMatch(/^\x1b\[38;2;[\d;]+m$/);
      expect(labelSgrs(liveRow, text).every(sgr => /^\x1b\[38;2;[\d;]+m$/.test(sgr))).toBe(true);
    }
    const still = harness({
      board,
      theme: hexTheme,
      shimmer: () => undefined,
      status: () => ({ cwd: "/tmp/viboard", working: "waiting for worker…" }),
      initialThreadId: "t1",
    });
    expect(row(still.view.render(120), "waiting for worker…")).toContain("\x1b[38;5;42m");
    expect(row(still.view.render(120), "waiting for worker…")).not.toContain("\x1b[38;2;");
  });

  test("a narrow Oversight card clips a pending status but keeps its warning hue", () => {
    const board = createBoard();
    applyEvent(board, buildCreateEvent(board, "General", 10, undefined, true));
    const hexTheme = fakeTheme({
      has: key => ["borderAccent", "success", "warning", "text"].includes(key),
      hex: key =>
        ({ borderAccent: "#4ca1ff", success: "#89d281", warning: "#e1d22a", text: "#ffffff" })[key as string]!,
    });
    const h = harness({
      board,
      theme: hexTheme,
      shimmer: () => "classic",
      status: () => ({ cwd: "/tmp/viboard", working: "worker result pending" }),
      initialThreadId: "t1",
    });
    // The 34% left column at width 64 leaves the status row clipped mid-word.
    const row = h.view.render(64).find(line => plain(line).includes("worker result"))!;
    const clipped = plain(row).slice(plain(row).indexOf("worker result"));
    expect(clipped.startsWith("worker result pend")).toBe(true);
    expect(clipped).not.toContain("worker result pending");
    expect(["225;210;42", "236;226;117", "246;242;191"]).toContain(sgrAt(row, plain(row).indexOf("worker result")).slice(7, -1));
    expect(row).not.toContain("\x1b[38;2;76;161;255m");
  });

  test("the bottom border runs unbroken under each pane's scrollbar", () => {
    const board = createBoard();
    for (let i = 0; i < 12; i += 1) open(board, `Thread ${i}`, `body ${i}`, 10 + i);
    const blocks = Array.from({ length: 24 }, (_, index) => ({
      id: index + 1,
      kind: "text" as const,
      text: `stream line ${index}`,
    }));
    const h = harness({ board, rows: 30, stream: () => ({ blocks, active: false, updatedAt: 1 }) });
    const rendered = h.view.render(120);
    const junction = dividerColumn(rendered);
    const lines = rendered.map(plain);
    const bottom = lines.at(-1)!;
    const body = lines.slice(1, -1);
    const barColumns = new Set<number>();
    for (const row of body) for (let col = 0; col < row.length; col += 1) if (row[col] === "█") barColumns.add(col);
    // Both the Threads pane (left) and the always-on Conversation pane (right) show a scrollbar here.
    expect([...barColumns].some(col => col < junction)).toBe(true);
    expect([...barColumns].some(col => col > junction)).toBe(true);
    // A scrollbar never paints over the bottom border; the hint run and its rule fill own that row.
    for (const col of barColumns) expect(bottom[col]).not.toBe("█");
    expect(bottom).not.toContain("┴");
    // The narrow frame keeps the same rule: no bar cell on the border, one continuous row.
    const narrowRendered = harness({ board, rows: 30, stream: () => ({ blocks, active: false, updatedAt: 1 }) })
      .view.render(80);
    const narrow = narrowRendered.map(plain);
    const narrowBottom = narrow.at(-1)!;
    const narrowCols = new Set<number>();
    for (const row of narrow.slice(1, -1)) for (let col = 0; col < row.length; col += 1) if (row[col] === "█") narrowCols.add(col);
    for (const col of narrowCols) expect(narrowBottom[col]).not.toBe("█");
    expect(narrowBottom).not.toContain("┴");

    const plainBoard = createBoard();
    open(plainBoard, "One", "first", 10);
    const quiet = harness({ board: plainBoard, rows: 30 }).view.render(120).map(plain);
    const quietBottom = quiet.at(-1)!;
    const quietJunction = dividerColumn(quiet);
    // Nothing scrolls on the left, and the border row is one unbroken rule-and-hint run.
    for (const row of quiet.slice(1, -1)) {
      expect(row.slice(1, quietJunction).includes("█")).toBe(false);
    }
    expect(quietBottom).not.toContain("┴");
  });

  test("dark theme paints the scrollbars neutral and light keeps the host bytes", () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    for (let i = 0; i < 40; i += 1) applyEvent(board, buildPostEvent(id, `line ${i}`, undefined, 20 + i));
    const hex = (color: string): string => (color === "borderMuted" ? "#2b3440" : (FRAME_HEX[color] ?? "#e5e5e7"));
    const dark = fakeTheme({ dark: true, has: () => true, hex, fg: speakerTheme.fg });
    const light = fakeTheme({ dark: false, has: () => true, hex, fg: speakerTheme.fg });
    const h = harness({ board, theme: dark });
    const lines = h.view.render(120);
    const rows = lines.map(plain);
    const junction = dividerColumn(lines);
    const thumbRow = rows.findIndex(
      (row, index) => index > 0 && index < lines.length - 1 && row.lastIndexOf("█") > junction,
    );
    expect(thumbRow).toBeGreaterThan(0);
    const col = rows[thumbRow]!.lastIndexOf("█");
    const thumb = sgrAt(lines[thumbRow]!, col);
    const trackRow = rows.findIndex(
      (row, index) => index > 0 && index !== thumbRow && index < lines.length - 1 && cellAt(row, col) === "│",
    );
    expect(trackRow).toBeGreaterThan(0);
    // Thumb at the theme's rule brightness (#333333), track 35% darker (#212121); both neutral.
    const channels = (sgr: string): number[] => {
      const match = /^\x1b\[38;2;(\d+);(\d+);(\d+)m$/.exec(sgr);
      expect(match).not.toBeNull();
      return match!.slice(1).map(Number);
    };
    expect(channels(thumb)).toEqual([51, 51, 51]);
    expect(channels(sgrAt(lines[trackRow]!, col))).toEqual([33, 33, 33]);
    // Content cells keep their own paint.
    expect(sgrAt(lines[thumbRow]!, junction + 3)).not.toBe(thumb);
    // A light theme keeps the host bytes and never sees the neutral pair; a swap repaints the cell.
    const lightLines = harness({ board, theme: light }).view.render(120);
    expect(lightLines.join("")).not.toContain("\x1b[38;2;51;51;51m");
    // A theme that cannot resolve hexes keeps the host look too: no truecolor anywhere.
    const plainLines = harness({ board, theme: fakeTheme({ fg: speakerTheme.fg }) }).view.render(120);
    expect(plainLines.join("")).not.toContain("\x1b[38;2;");
    h.deps.theme = light;
    expect(sgrAt(h.view.render(120)[thumbRow]!, col)).not.toBe(thumb);
  });

  test("the idle bottom row keeps a blank fill into the run", () => {
    for (const width of [160, 130]) {
      const board = createBoard();
      open(board, "One", "first", 10);
      const lines = harness({ board }).view.render(width);
      const bottom = plain(lines[footerTop(lines)]!);
      const start = bottom.indexOf("↑/↓ select");
      expect(start).toBeGreaterThan(1);
      // The blank fill runs straight into the run: no divider tee where a status would sit.
      expect(bottom.slice(1, start)).toMatch(/^ +$/u);
      expect(bottom).not.toContain("┴");
      expect(bottom.endsWith("  │")).toBe(true);
      expect(bottomBorderText(lines)).toMatch(/^╰─+╯$/u);
    }
  });

  test("threads and form focus keep their hints whole in the right-justified run", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const lines = harness({ board, initialThreadId: t1, initialFocus: "threads" }).view.render(120);
    const threads = footerText(lines);
    expect(threads).toContain("↑/↓ select");
    expect(threads).toContain("enter or type to reply");
    const row = plain(lines[footerTop(lines)]!);
    const start = row.indexOf("↑/↓ select");
    expect(start).toBeGreaterThan(1);
    expect(row.slice(1, start)).toMatch(/^ +$/u);
    expect(row).not.toContain("┴");
    const formBoard = createBoard();
    const formId = open(formBoard, "One", "Which?", 10, FORM_HTML);
    const h = harness({ board: formBoard, initialThreadId: formId, initialFocus: "threads" });
    const formLines = h.view.render(120);
    expect(h.view.focus).toBe("form");
    const form = footerText(formLines);
    expect(form).toContain("↑/↓ move");
    expect(form).toContain("enter submit");
    const formRow = plain(formLines[footerTop(formLines)]!);
    expect(formRow.slice(1, formRow.indexOf("↑/↓ move"))).toMatch(/^ +$/u);
    expect(formRow).not.toContain("┴");
  });

  test("the update hint survives at normal widths in both focuses", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const run = (focus: PaneFocus, width: number): string => {
      const lines = harness({
        board,
        initialThreadId: t1,
        initialFocus: focus,
        requestUpdate: () => {},
        createThread: () => ({ ok: true, id: "t2" }),
        createPlanThread: () => ({ ok: true, id: "t2" }),
      }).view.render(width);
      return footerText(lines);
    };
    expect(run("input", 120)).toContain("tab pane > C-u request update");
    expect(run("input", 120)).toContain("C-r review & close");
    expect(run("input", 85)).toContain("C-u request update");
    expect(run("input", 85)).not.toContain("…");
    expect(run("threads", 120)).toContain("↑/↓ select > tab pane");
    expect(run("threads", 120)).toContain("C-u request update");
    expect(run("threads", 85)).toContain("↑/↓ select");
    expect(run("threads", 85)).toContain("C-u request update");
  });

  test("the tab hint survives the full action set at 120 columns", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const deps = {
      board,
      initialThreadId: t1,
      requestUpdate: () => {},
      compact: () => {},
      createThread: () => ({ ok: true as const, id: "t2" }),
      createPlanThread: () => ({ ok: true as const, id: "t2" }),
    };
    const input = footerText(harness({ ...deps, initialFocus: "input" }).view.render(120));
    const threads = footerText(harness({ ...deps, initialFocus: "threads" }).view.render(120));
    expect(input).toContain("tab pane > C-u request update");
    expect(threads).toContain("↑/↓ select > tab pane > C-u request update");
    // The action run starts whole; the tail drops as whole indicators, never cut.
    for (const hint of ["C-r review & close", "C-k compact"]) {
      expect(input).toContain(hint);
      expect(threads).toContain(hint);
    }
    for (const hint of ["C-n new", "esc exit"]) {
      for (const block of [input, threads]) {
        if (!block.includes(hint)) expect(block).not.toContain(hint.slice(0, 6));
      }
    }
    expect(input).not.toContain("…");
    expect(threads).not.toContain("…");
  });

  test("a narrow frame drops whole hints instead of cutting or wrapping", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    // At a normal narrow width the one run still seats the head: one row, whole parts.
    const narrowLines = harness({ board, initialThreadId: t1, initialFocus: "threads" }).view.render(80);
    expect(narrowLines).toHaveLength(40);
    const narrow = footerText(narrowLines);
    expect(narrow).toContain("↑/↓ select > tab pane");
    expect(narrow).not.toContain("…");
    // Too narrow for even the leading indicator: it drops whole, and the row stays a plain rule.
    const tinyLines = harness({ board, initialThreadId: t1, initialFocus: "threads" }).view.render(14);
    expect(tinyLines).toHaveLength(40);
    const tiny = footerText(tinyLines);
    for (const hint of ["↑/↓ select", "tab pane", "esc exit"]) expect(tiny).not.toContain(hint);
    expect(tiny).not.toContain("…");
    expect(tiny).toMatch(/^│ +│$/u);
  });

  test("all seams keep one footer row of whole hints at 85 and 120 columns", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({
      board,
      initialThreadId: t1,
      initialFocus: "threads",
      requestUpdate: () => {},
      compact: () => {},
      createThread: () => ({ ok: true, id: "t2" }),
      createPlanThread: () => ({ ok: true, id: "t3" }),
    });
    // Priority order is the list order: the run keeps the head and drops the whole tail.
    const cases = [
      {
        width: 120,
        visible: [
          "↑/↓ select",
          "tab pane",
          "C-u request update",
          "enter or type to reply",
          "C-r review & close",
          "C-k compact",
          "C-n new",
        ],
        dropped: ["esc exit", "C-s sort"],
      },
      {
        width: 85,
        visible: ["↑/↓ select", "tab pane", "C-u request update", "enter or type to reply"],
        dropped: ["C-r review & close", "C-k compact", "C-n new", "esc exit", "C-s sort"],
      },
    ];
    for (const { width, visible, dropped } of cases) {
      const lines = h.view.render(width);
      expect(lines).toHaveLength(40);
      for (const line of lines) expect(visibleWidth(line)).toBe(width);
      const row = plain(lines[footerTop(lines)]!);
      for (const hint of visible) {
        // Whole and exactly once: a hint is never cut mid-word.
        expect(row.split(hint).length - 1).toBe(1);
      }
      for (const hint of dropped) expect(row).not.toContain(hint);
      expect(row).not.toContain("…");
      expect(row).not.toContain("┴");
      expect(row.startsWith("│")).toBe(true);
      expect(row.endsWith("  │")).toBe(true);
      expect(bottomBorderText(lines)).toMatch(/^╰─+╯$/u);
      // The body rows above the separator end on the frame rules.
      for (const line of inner(lines)) expect(plain(line)).toMatch(/^[│├].*[│┤]$/u);
    }
  });

  test("the footer keeps one height across focuses", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({
      board,
      initialThreadId: t1,
      initialFocus: "threads",
      requestUpdate: () => {},
      compact: () => {},
      createThread: () => ({ ok: true, id: "t2" }),
      createPlanThread: () => ({ ok: true, id: "t3" }),
    });
    const boundaries = new Set<number>();
    const heights = new Set<number>();
    for (let step = 0; step < 3; step += 1) {
      const lines = h.view.render(85);
      heights.add(lines.length);
      const sep = separatorRow(lines);
      expect(sep).toBeGreaterThan(0);
      expect(plain(lines[sep]!).startsWith("├")).toBe(true);
      expect(plain(lines[sep + 1]!).startsWith("│")).toBe(true);
      expect(plain(lines.at(-1)!).startsWith("╰")).toBe(true);
      boundaries.add(conversationBoundary(lines));
      h.view.handleInput("\t");
    }
    // One separator, one bottom row and one bottom border in every focus: Tab never grows the
    // chrome, drops a row or moves the split.
    expect([...heights]).toEqual([40]);
    expect(boundaries.size).toBe(1);
  });

  test("separator setting drives the frame status and the key hints", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    applyEvent(board, buildReplyEvent(t1, "ok", 11));
    const thin = harness({ board, initialThreadId: t1, initialFocus: "threads" });
    const thinLines = thin.view.render(120);
    expect(plain(thinLines[0]!)).toContain("ViBoard > 1 open > sort created");
    expect(plain(thinLines[0]!)).toContain("📁 /tmp/viboard");
    expect(footerText(thinLines)).toContain("↑/↓ select > tab pane");
    expect(footerText(thinLines)).toContain("enter or type to reply");

    const settings: StatusSettings = { ...DEFAULT_STATUS_SETTINGS, separator: "pipe" };
    const pipe = harness({ board, initialThreadId: t1, initialFocus: "threads", statusSettings: settings });
    const pipeLines = pipe.view.render(120);
    expect(plain(pipeLines[0]!)).toContain("ViBoard │ 1 open │ sort created");
    expect(plain(pipeLines[0]!)).toContain("📁 /tmp/viboard");
    expect(footerText(pipeLines)).toContain("↑/↓ select │ tab pane");
    expect(footerText(pipeLines)).toContain("enter or type to reply");
  });

  test("junction glow fades borderAccent into borderMuted along border cells only", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    applyEvent(board, buildReplyEvent(t1, "ok", 11));
    const lines = harness({
      board,
      initialThreadId: t1,
      theme: frameTheme,
      status: () => ({ cwd: "/tmp/viboard", model: "demo-model", contextPercent: 42, contextWindow: 200_000 }),
    }).view.render(160);
    const top = lines[0]!;
    const tee = top.indexOf("\x1b[38;5;33m┬");
    expect(tee).toBeGreaterThan(0);
    const before = top.slice(0, tee);
    const after = top.slice(tee + "\x1b[38;5;33m┬".length);
    // The status run leaves rule cells left of the junction: blended near the junction,
    // plain borderMuted fill further out. The right segment starts with the path.
    expect(before).toMatch(/\x1b\[38;2;[\d;]+m─/);
    expect(before).toContain("\x1b[38;5;238m─");
    expect(after).toContain("\x1b[38;5;250m📁 /tmp/viboard");
    // Strip text keeps its own styling; the context gauge legitimately paints its window label.
    const divider = dividerColumn(lines);
    const strip = inner(lines)[stripRows(lines)[0]!]!;
    expect(strip).toContain("\x1b[38;5;33m");
    expect(plain(strip).slice(1, divider)).toContain("demo-model");
  });

  test("junction glow width follows glow.cells", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    applyEvent(board, buildReplyEvent(t1, "ok", 11));
    const glowRun = (text: string): number => [...text.matchAll(/\x1b\[38;2;[\d;]+m─/g)].length;
    // Row 0's right segment starts with status text, so only the rule left of the junction blends.
    const sides = (line: string): number => {
      const tee = line.indexOf("┬");
      return glowRun(line.slice(0, tee));
    };
    const wide = harness({ board, initialThreadId: t1, theme: frameTheme }).view.render(120);
    const narrow = harness({
      board,
      initialThreadId: t1,
      theme: frameTheme,
      style: { ...DEFAULT_STYLE_SETTINGS, glow: { cells: 2, enabled: true } },
    }).view.render(120);
    expect(sides(wide[0]!)).toBe(6);
    expect(sides(narrow[0]!)).toBe(2);
    expect(narrow.map(plain)).toEqual(wide.map(plain));
    expect(visibleWidth(narrow[0]!)).toBe(120);
  });

  test("the four-pane corner is the brightest cell and its glow fades outward", () => {
    const luma = (sgr: string): number => {
      const rgb = /^\x1b\[38;2;(\d+);(\d+);(\d+)m$/.exec(sgr);
      if (rgb === null) throw new Error(`not a 24-bit SGR: ${JSON.stringify(sgr)}`);
      const [r, g, b] = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    for (const width of [120, 85]) {
      for (const name of [ACCENT_NAME, undefined]) {
        const board = createBoard();
        const t1 = open(board, "One", "first", 10);
        const lines = harness({
          board,
          initialThreadId: t1,
          theme: frameTheme,
          status: () => ({ cwd: "/tmp/viboard", sessionName: name }),
          // This test pins the whole-frame glow: the mask would mute the right column.
          style: { ...DEFAULT_STYLE_SETTINGS, frame: { focus: "off" } },
        }).view.render(width);
        const divider = dividerColumn(lines);
        const strip = inner(lines)[stripRows(lines)[0]!]!;
        const cross = sgrAt(strip, divider);
        // The corner keeps the session accent, or the documented borderAccent token without one.
        expect(cross).toBe(
          name === undefined ? "\x1b[38;5;33m" : fgSgr(sessionAccentHex(frameTheme, name)!, "truecolor"),
        );
        // The cell beside the corner is the halo's bright end, the sixth cell its far end.
        const near = luma(sgrAt(strip, divider - 1));
        const far = luma(sgrAt(strip, divider - 6));
        expect(near).toBeGreaterThan(far);
        if (name !== undefined) expect(luma(cross)).toBeGreaterThan(near);
        expect(luma(sgrAt(strip, divider + 1))).toBe(near);
      }
    }
  });

  test("junction glow fades vertical border cells above and below inner junctions", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const lines = harness({ board, initialThreadId: t1, theme: frameTheme }).view.render(120);
    const divider = dividerColumn(lines);
    const body = lines.slice(1, -1);
    const junctionRows = (col: number, glyphs: string[]): number[] =>
      body.flatMap((line, row) => (glyphs.includes(cellAt(line, col)) ? [row + 1] : []));
    const blended = (cells: string[]): boolean =>
      cells.every(cell => /^\x1b\[38;2;[\d;]+m$/.test(cell)) && new Set(cells).size > 1;
    const run = (col: number, from: number, step: 1 | -1): string[] =>
      Array.from({ length: 3 }, (_, index) => sgrAt(lines[from + step * (index + 1)]!, col));
    const dividerTees = junctionRows(divider, ["┤", "├", "┼"]);
    expect(dividerTees).toHaveLength(1);
    for (const row of dividerTees) {
      expect(blended(run(divider, row, -1))).toBe(true);
      expect(blended(run(divider, row, 1))).toBe(true);
    }
    // The outer frame verticals fade on the strip junctions and off the separator's tees.
    const leftTees = junctionRows(0, ["├"]);
    const rightTees = junctionRows(119, ["┤"]);
    expect(leftTees).toHaveLength(2);
    expect(rightTees).toHaveLength(2);
    expect(leftTees[1]).toBe(separatorRow(lines));
    expect(rightTees[1]).toBe(separatorRow(lines));
    expect(blended(run(0, leftTees[0]!, -1))).toBe(true);
    expect(blended(run(0, leftTees[0]!, 1))).toBe(true);
    expect(blended(run(119, rightTees[0]!, -1))).toBe(true);
    expect(blended(run(119, rightTees[0]!, 1))).toBe(true);
    // The separator's outer tees glow up the pane edges and inward along the rule; the walks stop
    // at the plain bottom row.
    expect(blended(run(0, leftTees[1]!, -1))).toBe(true);
    expect(blended(run(119, rightTees[1]!, -1))).toBe(true);
    const runAcross = (row: number, step: 1 | -1): string[] =>
      Array.from({ length: 6 }, (_, index) => sgrAt(lines[row]!, step === 1 ? index + 1 : 119 - index - 1));
    expect(blended(runAcross(leftTees[1]!, 1))).toBe(true);
    expect(blended(runAcross(rightTees[1]!, -1))).toBe(true);
    for (const line of lines) expect(visibleWidth(line)).toBe(120);
  });

  test("disabling the glow leaves vertical border cells plain", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const lines = harness({
      board,
      initialThreadId: t1,
      theme: frameTheme,
      style: { ...DEFAULT_STYLE_SETTINGS, glow: { cells: 6, enabled: false } },
    }).view.render(120);
    const divider = dividerColumn(lines);
    expect(lines.filter(line => /\x1b\[38;2;[\d;]+m│/.test(line))).toHaveLength(0);
    const tee = lines.findIndex(line => ["┤", "├", "┼"].includes(cellAt(line, divider)));
    expect(tee).toBeGreaterThan(1);
    const muted = `\x1b[38;5;${FRAME_COLORS.borderMuted!}m`;
    expect(sgrAt(lines[tee - 1]!, divider)).toBe(muted);
    expect(sgrAt(lines[tee + 1]!, divider)).toBe(muted);
    expect(sgrAt(lines[tee - 1]!, 0)).toBe(muted);
    for (const line of lines) expect(visibleWidth(line)).toBe(120);
  });

  test("disabling the glow leaves no blended border cells around junctions", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    applyEvent(board, buildReplyEvent(t1, "ok", 11));
    const lines = harness({
      board,
      initialThreadId: t1,
      theme: frameTheme,
      style: { ...DEFAULT_STYLE_SETTINGS, glow: { cells: 6, enabled: false } },
    }).view.render(120);
    expect(lines.filter(line => /\x1b\[38;2;[\d;]+m─/.test(line))).toHaveLength(0);
    // The junction glyph is still accent-patched; the left group keeps one breathing cell before it.
    const tee = plain(lines[0]!).indexOf("┬");
    expect(tee).toBeGreaterThan(0);
    expect(sgrAt(lines[0]!, tee)).toBe(`\x1b[38;5;${FRAME_COLORS.borderAccent!}m`);
    // The left group keeps one breathing cell before its rule fill.
    expect(plain(lines[0]!).slice(0, tee)).toContain("sort created ─");
  });

  test("frame.focus off restores the whole-frame accent ramp", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    applyEvent(board, buildReplyEvent(t1, "ok", 11));
    const lines = harness({
      board,
      initialThreadId: t1,
      theme: frameTheme,
      status: () => ({ cwd: "/tmp/viboard", sessionName: ACCENT_NAME }),
      style: { ...DEFAULT_STYLE_SETTINGS, frame: { focus: "off" } },
    }).view.render(120);
    const muted = `\x1b[38;5;${FRAME_COLORS.borderMuted!}m`;
    const ramp = /^\x1b\[38;2;[\d;]+m$/;
    const strip = stripRows(lines)[0]! + 1;
    // All four outer edges sit on the ramp, and the right column's junctions stay tees.
    for (const cell of [sgrAt(lines[0]!, 0), sgrAt(lines[0]!, 119), sgrAt(lines.at(-1)!, 0), sgrAt(lines.at(-1)!, 119)]) {
      expect(cell).toMatch(ramp);
      expect(cell).not.toBe(muted);
    }
    expect(cellAt(lines[strip]!, 119)).toBe("┤");
  });

  test("a board mounted with the default settings masks the frame to the focused pane", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    applyEvent(board, buildReplyEvent(t1, "ok", 11));
    const h = harness({
      board,
      initialThreadId: t1,
      initialFocus: "threads",
      theme: frameTheme,
      status: () => ({ cwd: "/tmp/viboard", sessionName: ACCENT_NAME }),
      style: DEFAULT_STYLE_SETTINGS,
      stream: () => ({ blocks: [], active: false, updatedAt: undefined }),
    });
    const muted = `\x1b[38;5;${FRAME_COLORS.borderMuted!}m`;
    const ramp = /^\x1b\[38;2;[\d;]+m$/;
    const atRest = h.view.render(120);
    const strip = stripRows(atRest)[0]! + 1;
    const divider = dividerColumn(atRest);
    // The shipped default is live: only the focused pane is lit at rest, Stream and the rest muted.
    expect(sgrAt(atRest[0]!, 0)).toMatch(ramp);
    expect(sgrAt(atRest[strip]!, 0)).toMatch(ramp);
    expect(sgrAt(atRest[strip + 1]!, 0)).toBe(muted);
    expect(sgrAt(atRest[separatorRow(atRest)]!, 0)).toBe(muted);
    expect(sgrAt(atRest[atRest.length - 2]!, 0)).toBe(muted);
    // The bottom rule ramps like the top even when the panes above are masked.
    expect(sgrAt(atRest.at(-1)!, 0)).toMatch(ramp);
    expect(sgrAt(atRest[0]!, 119)).toBe(muted);
    // The separator is the only boundary tee; the bottom row carries no junction.
    expect(cellAt(atRest[separatorRow(atRest)]!, divider)).toBe("┴");
    expect(plain(atRest.at(-1)!)).not.toContain("┴");
    expect(sgrAt(atRest.at(-1)!, 1)).toMatch(ramp);
    // Moving the focus moves the lit run.
    h.view.handleInput("\t");
    expect(h.view.focus).toBe("conversation");
    const moved = h.view.render(120);
    expect(sgrAt(moved[0]!, 0)).toBe(muted);
    expect(sgrAt(moved[0]!, 119)).toMatch(ramp);
    expect(sgrAt(moved[1]!, 119)).toMatch(ramp);
    expect(sgrAt(moved[footerTop(moved)]!, 119)).toBe(muted);
    expect(plain(moved.at(-1)!)).not.toContain("┴");
    // Input focus lights the separator's right half; the top junction stays a muted tee and the
    // bottom row/border keep the frame's muted chrome.
    h.view.handleInput("\t");
    expect(h.view.focus).toBe("input");
    const typing = h.view.render(120);
    const sep = separatorRow(typing);
    expect(cellAt(typing[0]!, divider)).toBe("┬");
    expect(sgrAt(typing[0]!, divider)).toBe(muted);
    expect(cellAt(typing[sep]!, divider)).toBe("┴");
    expect(sgrAt(typing[sep]!, divider)).toMatch(ramp);
    expect(sgrAt(typing[sep]!, 119)).toMatch(ramp);
    expect(sgrAt(typing[sep]!, 0)).toBe(muted);
    expect(sgrAt(typing[footerTop(typing)]!, 0)).toBe(muted);
    expect(sgrAt(typing[footerTop(typing)]!, 119)).toBe(muted);
    expect(sgrAt(typing.at(-1)!, 0)).toMatch(ramp);
    expect(plain(typing.at(-1)!)).not.toContain("┴");
  });

  test("frame.focus always lights the focused pane and Stream, muting the rest", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    applyEvent(board, buildReplyEvent(t1, "ok", 11));
    const common = {
      board,
      initialThreadId: t1,
      theme: frameTheme,
      status: () => ({ cwd: "/tmp/viboard", sessionName: ACCENT_NAME }),
      style: { ...DEFAULT_STYLE_SETTINGS, frame: { focus: "always" as const } },
    };
    const muted = `\x1b[38;5;${FRAME_COLORS.borderMuted!}m`;
    const ramp = /^\x1b\[38;2;[\d;]+m$/;
    for (const width of [120, 85]) {
      const lines = harness({ ...common, initialFocus: "threads" }).view.render(width);
      const last = width - 1;
      const strip = stripRows(lines)[0]! + 1;
      const divider = dividerColumn(lines);
      // Threads and Stream share the left column, so its whole boundary wears the ramp; the
      // separator carries the lower edge, while the bottom row and border stay muted.
      expect(sgrAt(lines[0]!, 0)).toMatch(ramp);
      expect(sgrAt(lines[1]!, 0)).toMatch(ramp);
      expect(sgrAt(lines[strip]!, 0)).toMatch(ramp);
      expect(sgrAt(lines[separatorRow(lines)]!, 0)).toMatch(ramp);
      expect(sgrAt(lines[footerTop(lines)]!, 0)).toBe(muted);
      expect(sgrAt(lines[1]!, divider)).toMatch(ramp);
      // The right column's outer edges keep the frame's own borderMuted bytes.
      expect(sgrAt(lines[0]!, last)).toBe(muted);
      expect(sgrAt(lines[1]!, last)).toBe(muted);
      expect(sgrAt(lines[strip]!, last)).toBe(muted);
      expect(sgrAt(lines[separatorRow(lines)]!, last)).toBe(muted);
      expect(sgrAt(lines[footerTop(lines)]!, last)).toBe(muted);
      expect(lines.every(line => visibleWidth(line) === width)).toBe(true);
    }
    // Conversation focus lights the right column's upper pane; Stream keeps its lower-left edge.
    const conversation = harness({ ...common, initialFocus: "conversation" }).view.render(120);
    expect(sgrAt(conversation[0]!, 119)).toMatch(ramp);
    expect(sgrAt(conversation[1]!, 119)).toMatch(ramp);
    expect(sgrAt(conversation[0]!, 0)).toBe(muted);
    expect(sgrAt(conversation[1]!, 0)).toBe(muted);
    expect(sgrAt(conversation[separatorRow(conversation)]!, 0)).toMatch(ramp);
    expect(sgrAt(conversation[footerTop(conversation)]!, 0)).toBe(muted);
    // Input's bottom edge belongs to Input, which only an input or form focus lights.
    expect(sgrAt(conversation[separatorRow(conversation)]!, 119)).toBe(muted);
    // Input and form focus light the right column's lower pane only.
    const input = harness({ ...common, initialFocus: "input" }).view.render(120);
    expect(sgrAt(input[0]!, 119)).toBe(muted);
    expect(sgrAt(input[separatorRow(input)]!, 119)).toMatch(ramp);
    expect(sgrAt(input[footerTop(input)]!, 119)).toBe(muted);
  });

  test("frame.focus live lights Stream only while its feed is active", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    let active = false;
    const h = harness({
      board,
      initialThreadId: t1,
      theme: frameTheme,
      status: () => ({ cwd: "/tmp/viboard", sessionName: ACCENT_NAME }),
      initialFocus: "threads",
      style: { ...DEFAULT_STYLE_SETTINGS, frame: { focus: "live" } },
      stream: () => ({ blocks: [], active, updatedAt: undefined }),
    });
    const muted = `\x1b[38;5;${FRAME_COLORS.borderMuted!}m`;
    const ramp = /^\x1b\[38;2;[\d;]+m$/;
    const idle = h.view.render(120);
    const strip = stripRows(idle)[0]! + 1;
    // At rest the strip row is Threads' boundary, but the separator, bottom row and border stay
    // muted because no lower pane is lit.
    expect(sgrAt(idle[0]!, 0)).toMatch(ramp);
    expect(sgrAt(idle[strip]!, 0)).toMatch(ramp);
    expect(sgrAt(idle[strip + 1]!, 0)).toBe(muted);
    expect(sgrAt(idle[separatorRow(idle)]!, 0)).toBe(muted);
    expect(sgrAt(idle[footerTop(idle)]!, 0)).toBe(muted);
    // The border fill outside the lit run stays muted; the bottom rule is chrome end to end and
    // the hint text wears the form's dimmed question tone.
    expect(sgrAt(idle.at(-1)!, 1)).toMatch(ramp);
    expect(plain(idle.at(-1)!)).not.toContain("┴");
    active = true;
    const live = h.view.render(120);
    expect(sgrAt(live[strip + 1]!, 0)).toMatch(ramp);
    expect(sgrAt(live[separatorRow(live)]!, 0)).toMatch(ramp);
    expect(sgrAt(live[footerTop(live)]!, 0)).toBe(muted);
    // The right column is never part of the mask.
    expect(sgrAt(live[0]!, 119)).toBe(muted);
    expect(sgrAt(live[1]!, 119)).toBe(muted);
  });

  test("frame.focus live follows the displayed feed, not the director's", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    const mirror: Thread = {
      id: "0-Explore",
      title: "Explore #1",
      status: "open",
      createdAt: 5_000,
      messages: [],
      kind: "irc",
      agentId: "0-Explore",
    };
    const muted = `\x1b[38;5;${FRAME_COLORS.borderMuted!}m`;
    const ramp = /^\x1b\[38;2;[\d;]+m$/;
    // Threads stays the focus pane, so only Stream's own boundary can move between the two frames.
    const render = (directorActive: boolean, mirrorActive: boolean): readonly string[] =>
      harness({
        board,
        ircThreads: () => [mirror],
        ircStream: () => ({
          blocks: [{ id: 1, kind: "text" as const, text: "live" }],
          active: mirrorActive,
          updatedAt: undefined,
        }),
        stream: () => ({ blocks: [], active: directorActive, updatedAt: undefined }),
        initialThreadId: "0-Explore",
        initialFocus: "threads",
        theme: frameTheme,
        status: () => ({ cwd: "/tmp/viboard", sessionName: ACCENT_NAME }),
        style: { ...DEFAULT_STYLE_SETTINGS, frame: { focus: "live" } },
      }).view.render(120);
    // The mirror's feed is live while the director is idle: Stream's boundary is lit.
    const workerLive = render(false, true);
    const strip = stripRows(workerLive)[0]! + 1;
    expect(sgrAt(workerLive[separatorRow(workerLive)]!, 0)).toMatch(ramp);
    expect(sgrAt(workerLive[footerTop(workerLive)]!, 0)).toBe(muted);
    expect(sgrAt(workerLive[strip + 1]!, 0)).toMatch(ramp);
    expect(plain(workerLive.at(-1)!)).not.toContain("┴");
    // The director is live but the displayed mirror is idle: Stream keeps the muted bytes.
    const directorLive = render(true, false);
    const idleStrip = stripRows(directorLive)[0]! + 1;
    expect(sgrAt(directorLive[separatorRow(directorLive)]!, 0)).toBe(muted);
    expect(sgrAt(directorLive[footerTop(directorLive)]!, 0)).toBe(muted);
    expect(sgrAt(directorLive[idleStrip + 1]!, 0)).toBe(muted);
    // The plain border carries no junction in either frame, so the row stays continuous.
    expect(plain(directorLive.at(-1)!)).not.toContain("┴");
  });

  test("frame.focus masks junction color and glow to the lit segments", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    applyEvent(board, buildReplyEvent(t1, "ok", 11));
    const common = {
      board,
      initialThreadId: t1,
      theme: frameTheme,
      status: () => ({ cwd: "/tmp/viboard", sessionName: ACCENT_NAME }),
      initialFocus: "threads" as const,
      // The comparison frame is the unmasked whole-frame paint.
      style: { ...DEFAULT_STYLE_SETTINGS, frame: { focus: "off" as const } },
    };
    const muted = `\x1b[38;5;${FRAME_COLORS.borderMuted!}m`;
    const blended = /^\x1b\[38;2;[\d;]+m$/;
    const off = harness(common).view.render(120);
    const masked = harness({
      ...common,
      style: { ...DEFAULT_STYLE_SETTINGS, frame: { focus: "always" } },
    }).view.render(120);
    const divider = dividerColumn(masked);
    const strip = stripRows(masked)[0]! + 1;
    // Off mode glows into the right segment; the mask stops the walk at the divider.
    expect(sgrAt(off[0]!, divider + 1)).toMatch(blended);
    expect(sgrAt(masked[0]!, divider + 1)).toBe(muted);
    // Lit junctions keep the accent tee; unlit ones keep the tee in the frame's muted chrome.
    expect(cellAt(masked[strip]!, 0)).toBe("├");
    expect(cellAt(masked[strip]!, 119)).toBe("┤");
    expect(sgrAt(masked[strip]!, 119)).toBe(muted);
    expect(cellAt(off[strip]!, 119)).toBe("┤");
    // The left column still fades up and down from its junction; the right column does not.
    expect(sgrAt(masked[strip - 1]!, 0)).toMatch(blended);
    expect(sgrAt(masked[strip + 1]!, 0)).toMatch(blended);
    expect(sgrAt(masked[strip - 1]!, 119)).toBe(muted);
    expect(sgrAt(masked[strip + 1]!, 119)).toBe(muted);
  });

  test("frame.focus falls back to today's bytes without a session accent", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    applyEvent(board, buildReplyEvent(t1, "ok", 11));
    const common = {
      board,
      initialThreadId: t1,
      theme: frameTheme,
      status: () => ({ cwd: "/tmp/viboard", sessionName: ACCENT_NAME }),
      statusSettings: { ...DEFAULT_STATUS_SETTINGS, sessionAccent: false },
      initialFocus: "threads" as const,
    };
    const off = harness(common).view.render(120);
    const masked = harness({
      ...common,
      style: { ...DEFAULT_STYLE_SETTINGS, frame: { focus: "always" } },
    }).view.render(120);
    expect(masked).toEqual(off);
    // Both junctions still take the accent token when no mask applies.
    const strip = stripRows(masked)[0]! + 1;
    expect(cellAt(masked[strip]!, 0)).toBe("├");
    expect(cellAt(masked[strip]!, 119)).toBe("┤");
  });

  test("session accent ramps the frame rules bright to quiet", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const accent = sessionAccentHex(speakerTheme, ACCENT_NAME)!;
    const bright = fgSgr(accent, "truecolor");
    // A dark theme's quiet stop is the untinted gray at borderMuted's brightness.
    const quiet = fgSgr("#303030", "truecolor");
    for (const width of [120, 85]) {
      const lines = harness({
        board,
        initialThreadId: t1,
        theme: speakerTheme,
        status: () => ({ cwd: "/tmp/viboard", sessionName: ACCENT_NAME }),
        // The whole-frame ramp is the off mode; the live default would mask the right column.
        style: { ...DEFAULT_STYLE_SETTINGS, frame: { focus: "off" } },
      }).view.render(width);
      expect(sgrAt(lines[0]!, 0)).toBe(bright);
      expect(sgrAt(lines.at(-1)!, 0)).toBe(bright);
      expect(sgrAt(lines.at(-1)!, width - 1)).toBe(quiet);
      expect(sgrAt(lines[0]!, 0)).not.toBe(sgrAt(lines.at(-1)!, width - 1));
      // Body frame verticals and the divider carry the vertical ramp.
      expect(sgrAt(lines[5]!, 0)).toMatch(/^\x1b\[38;2;/);
      // A junction tee takes the bright accent, not the old borderAccent token.
      const tee = plain(lines[0]!).indexOf("┬");
      expect(sgrAt(lines[0]!, tee)).toBe(fgSgr(accent, "truecolor"));
      expect(lines.every(line => visibleWidth(line) === width)).toBe(true);
    }
  });

  test("dark theme frame ramp ends on a neutral gray", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const dark = fakeTheme({
      dark: true,
      has: () => true,
      hex: (color: string) => (color === "borderMuted" ? "#2b3440" : (FRAME_HEX[color] ?? "#e5e5e7")),
      fg: speakerTheme.fg,
    });
    const accent = sessionAccentHex(dark, ACCENT_NAME)!;
    const status = () => ({ cwd: "/tmp/viboard", sessionName: ACCENT_NAME });
    const off = { ...DEFAULT_STYLE_SETTINGS, frame: { focus: "off" as const } };
    const lines = harness({ board, initialThreadId: t1, theme: dark, status, style: off }).view.render(120);
    const bright = fgSgr(accent, "truecolor");
    // Bright accent at the top-left, untinted gray at the bottom-right.
    expect(sgrAt(lines[0]!, 0)).toBe(bright);
    expect(sgrAt(lines.at(-1)!, 0)).toBe(bright);
    expect(sgrAt(lines.at(-1)!, 119)).toBe(fgSgr("#333333", "truecolor"));
    const light = fakeTheme({
      dark: false,
      has: () => true,
      hex: (color: string) => (color === "borderMuted" ? "#2b3440" : (FRAME_HEX[color] ?? "#e5e5e7")),
      fg: speakerTheme.fg,
    });
    const lightAccent = sessionAccentHex(light, ACCENT_NAME)!;
    const lightLines = harness({ board, initialThreadId: t1, theme: light, status, style: off }).view.render(120);
    expect(sgrAt(lightLines.at(-1)!, 119)).toBe(fgSgr(blendHex(lightAccent, "#2b3440", 0.55)!, "truecolor"));
  });

  test("session accent off paints no gradient", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    const status = () => ({ cwd: "/tmp/viboard", sessionName: ACCENT_NAME });
    const off = harness({
      board,
      theme: speakerTheme,
      status,
      statusSettings: { ...DEFAULT_STATUS_SETTINGS, sessionAccent: false },
    }).view.render(120);
    // Every frame rule keeps its flat token; the brand gradient is not a frame paint.
    expect(sgrAt(off[0]!, 0)).not.toMatch(/^\x1b\[38;2;/);
    expect(plain(off.join("\n"))).toContain(ACCENT_NAME);
  });

  test("a landed rename repaints the accent on the next frame", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    let name = ACCENT_NAME;
    const h = harness({ board, theme: speakerTheme, status: () => ({ cwd: "/tmp/viboard", sessionName: name }) });
    const before = sgrAt(h.view.render(120)[0]!, 0);
    name = "another session title";
    const after = sgrAt(h.view.render(120)[0]!, 0);
    expect(after).not.toBe(before);
    expect(after).toBe(fgSgr(sessionAccentHex(speakerTheme, name)!, "truecolor"));
  });

  test("one frame reads the board list and the status facts once", () => {
    const board = createBoard();
    for (let index = 1; index <= 6; index += 1) open(board, `T${index}`, `body ${index}`, 1_000 + index);
    const h = harness({ board, status: () => ({ cwd: "/tmp/viboard", sessionName: "memo" }) });
    h.view.render(120);
    const boards = h.boardCalls();
    const statuses = h.statusCalls();
    h.view.render(120);
    expect(h.boardCalls() - boards).toBe(1);
    expect(h.statusCalls() - statuses).toBe(1);
    // The memo dies with its frame, so the count the border shows follows the live board.
    open(board, "Late arrival", "opened between frames", 9_000);
    expect(plain(h.view.render(120).join("\n"))).toContain("7 open");
  });

  test("status facts are re-read every frame, never carried across one", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    let model = "first-model";
    const h = harness({ board, rows: 40, status: () => ({ cwd: "/tmp/viboard", model }) });
    expect(h.view.render(120).join("")).toContain("first-model");
    model = "second-model";
    expect(h.view.render(120).join("")).toContain("second-model");
  });

  test("a composer key reuses unchanged panes and reads only the frame's cheap seams", () => {
    const board = createBoard();
    for (let index = 1; index <= 20; index += 1) open(board, `T${index}`, `body ${index}`, 1_000 + index);
    const selected = "t20";
    for (let index = 0; index < 40; index += 1) post(board, selected, `row ${index}`, 2_000 + index);
    const mirrors: Thread[] = Array.from({ length: 8 }, (_, index) => ({
      id: `run-${index}`,
      title: `Worker ${index}`,
      status: "open",
      createdAt: 3_000 + index,
      messages: [{ author: "director", text: "work", at: 3_100 + index }],
      kind: "irc",
      agentId: `run-${index}`,
      agentName: `run-${index}`,
      agentType: "task",
    }));
    const feed = new StreamFeed();
    feed.begin(1);
    feed.startBlock("text");
    feed.delta("text", "stream body ".repeat(700));
    const spend = { tokens: 10, cost: 0.25 };
    const budgetView = {
      caps: { tokens: 100, cost: null, seconds: null },
      spend,
      wallclockMs: 0,
      state: budgetState({ tokens: 100, cost: null, seconds: null, elapsedMs: 0 }, spend, 0),
    };
    let factsCalls = 0;
    let countdownPasses = 0;
    let markdownCalls = 0;
    let budgetCalls = 0;
    let costCalls = 0;
    let composerChanges = 0;
    const h = harness({
      board,
      initialThreadId: selected,
      initialFocus: "input",
      ircThreads: () => mirrors,
      threadActivity: id => (id.startsWith("run-") ? "running read" : undefined),
      factsForThread: id => {
        factsCalls += 1;
        return { cwd: "/tmp/viboard", working: "running read" };
      },
      countdownMap: () => {
        countdownPasses += 1;
        return new Map();
      },
      budget: () => {
        budgetCalls += 1;
        return budgetView;
      },
      threadCost: () => {
        costCalls += 1;
        return 0.25;
      },
      stream: () => feed.cachedSnapshot(),
      markdown: (text, width, theme, style) => {
        markdownCalls += 1;
        return hostMarkdown(text, width, theme, style);
      },
      onComposerChange: () => {
        composerChanges += 1;
      },
      shimmer: () => undefined,
    });
    h.view.render(120);
    factsCalls = 0;
    countdownPasses = 0;
    markdownCalls = 0;
    budgetCalls = 0;
    costCalls = 0;
    composerChanges = 0;
    h.view.handleInput("a");
    h.view.render(120);
    expect(factsCalls).toBe(0);
    expect(countdownPasses).toBe(1);
    expect(markdownCalls).toBe(0);
    // Only the Input pane's selected budget bar reads spend on a composer key.
    expect(budgetCalls).toBe(1);
    expect(costCalls).toBe(0);
    expect(composerChanges).toBe(0);
    // A change on an unselected card repaints only Threads: conversation and stream stay cached,
    // and the shared budget/spend view is read once per card, never twice.
    const budgetsBeforePost = budgetCalls;
    post(board, "t1", "fresh row", 9_000);
    h.view.render(120);
    expect(markdownCalls).toBe(0);
    expect(factsCalls).toBe(0);
    expect(costCalls).toBe(0);
    expect(budgetCalls - budgetsBeforePost).toBe(28);
    expect(countdownPasses).toBe(2);
  });

  test("StreamFeed cached snapshots reuse block objects until the feed changes", () => {
    const feed = new StreamFeed();
    feed.begin(1);
    feed.delta("text", "one");
    feed.tool("read", "a.ts");
    const first = feed.cachedSnapshot();
    const second = feed.cachedSnapshot();
    expect(second.blocks).toBe(first.blocks);
    expect(second.blocks[0]).toBe(first.blocks[0]);
    expect(second.version).toBe(first.version);
    // The public snapshot still copies its blocks.
    const copied = feed.snapshot();
    expect(copied.blocks).not.toBe(first.blocks);
    expect(copied.blocks[0]).not.toBe(first.blocks[0]);
    copied.blocks[0]!.text = "mutated";
    expect(feed.cachedSnapshot().blocks[0]!.text).toBe("one");
    feed.tool("read", "b.ts");
    const third = feed.cachedSnapshot();
    expect(third.version).toBeGreaterThan(first.version!);
    expect(third.blocks).not.toBe(first.blocks);
    // Unchanged earlier blocks keep their cloned object across versions.
    expect(third.blocks[0]).toBe(first.blocks[0]);
  });

  test("threads pane invalidates on selection, resize, theme, seen, queue, budget, sort, focus", () => {
    const board = createBoard();
    const one = open(board, "One", "first", 10);
    const two = open(board, "Two", "second", 20);
    post(board, two, "news from director", 30);
    const seen = new Map<string, number>([
      [one, board.threads.get(one)!.messages.length],
      [two, 2],
    ]);
    let queued = 0;
    let epoch = 0;
    let spend = { tokens: 10, cost: 0 };
    const caps = { tokens: 100, cost: null, seconds: null };
    let delay = 90_000;
    const h = harness({
      board,
      initialThreadId: one,
      initialFocus: "threads",
      theme: frameTheme,
      seen,
      queuedReplies: id => (id === one ? queued : 0),
      budget: id =>
        id === one
          ? {
              caps,
              spend,
              wallclockMs: 0,
              state: budgetState({ ...caps, elapsedMs: 0 }, spend, 0),
            }
          : undefined,
      budgetEpoch: () => epoch,
      countdownMap: () => new Map([[one, delay]]),
    });
    const width = 160;
    let previous = h.view.render(width).join("\n");
    const changed = (label: string): void => {
      const next = h.view.render(width).join("\n");
      expect(next, label).not.toBe(previous);
      previous = next;
    };
    // Seen/unread: a director row beyond the last look flips the id paint.
    seen.set(two, 1);
    changed("seen");
    queued = 1;
    changed("queue");
    spend = { tokens: 40, cost: 0 };
    epoch += 1;
    changed("budget");
    delay = 89_000;
    changed("countdown");
    post(board, one, "another row", 40);
    changed("board");
    h.view.reveal(two, "threads");
    changed("selection");
    expect(h.view.render(100).join("\n")).not.toBe(previous);
    previous = h.view.render(width).join("\n");
    h.deps.theme = fakeTheme({ fg: (color, text) => `<${color}>${text}</${color}>` });
    changed("theme");
  });

  test("threads pane invalidates on sort, focus, and a one-second countdown tick", () => {
    vi.useFakeTimers();
    try {
      const board = createBoard();
      const one = open(board, "One", "first", 10);
      open(board, "Two", "second", 20);
      post(board, "t2", "later activity", 30);
      const start = Date.now();
      const h = harness({
        board,
        initialThreadId: one,
        initialFocus: "threads",
        theme: frameTheme,
        countdownMap: () => new Map([[one, 61_000 - (Date.now() - start)]]),
      });
      expect(plain(leftText(h.view.render(120)))).toContain("01:01");
      vi.advanceTimersByTime(1_000);
      expect(plain(leftText(h.view.render(120)))).toContain("01:00");
      const beforeSort = h.view.render(120).join("\n");
      h.view.handleInput("\x13"); // ctrl+s
      const afterSort = h.view.render(120).join("\n");
      expect(afterSort).not.toBe(beforeSort);
      const beforeFocus = h.view.render(120).join("\n");
      h.view.handleInput("\t");
      expect(h.view.focus).toBe("conversation");
      h.view.handleInput("\t");
      h.view.handleInput("\t");
      h.view.handleInput("\t");
      expect(h.view.focus).toBe("threads");
      h.view.handleInput("\t");
      const afterFocus = h.view.render(120).join("\n");
      expect(afterFocus).not.toBe(beforeFocus);
    } finally {
      vi.useRealTimers();
    }
  });

  test("plain composer keys do not re-arm the shimmer; a deferred marker transition does", () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    let changes = 0;
    const h = harness({
      board,
      initialThreadId: id,
      initialFocus: "input",
      onComposerChange: () => {
        changes += 1;
      },
    });
    h.view.render(120);
    h.view.handleInput("a");
    h.view.handleInput("b");
    h.view.handleInput("c");
    expect(changes).toBe(0);
    h.view.handleInput("\x7f");
    h.view.handleInput("\x7f");
    h.view.handleInput("\x7f");
    expect(changes).toBe(0);
    h.view.handleInput("->");
    expect(changes).toBe(1);
    h.view.handleInput(" x");
    expect(changes).toBe(1);
  });

  test("plain prose keys never reach the host autocomplete provider", async () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    let suggestions = 0;
    let mentions = 0;
    const h = harness({
      board,
      initialThreadId: id,
      initialFocus: "input",
      autocomplete: {
        getSuggestions: async () => {
          suggestions += 1;
          return null;
        },
        trySyncMentionCompletion: () => {
          mentions += 1;
          return null;
        },
      },
    });
    h.view.render(120);
    h.view.handleInput("hello");
    await Promise.resolve();
    expect(suggestions).toBe(0);
    expect(mentions).toBe(0);
    h.view.handleInput("@");
    await Promise.resolve();
    expect(mentions).toBeGreaterThan(0);
    expect(suggestions).toBeGreaterThan(0);
  });

  test("a form posted after a frame flips the card status on the next one", () => {
    const board = createBoard();
    const id = open(board, "Pick", "which one?", 10);
    const h = harness({ board, rows: 40 });
    h.view.render(120);
    post(board, id, '<form><label><input type="radio" name="a" value="1">one</label></form>', 20);
    // The form scan memo keys on the message count and stamp, so the new row is re-scanned.
    expect(plain(h.view.render(120).join("\n"))).toContain("waiting for you");
  });

  test("an unnamed session or a theme without hex keeps today's paint", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    const muted = `\x1b[38;5;${FRAME_COLORS.borderMuted!}m`;
    // A theme that cannot resolve hexes never derives accent stops.
    const partial = harness({
      board,
      theme: fakeTheme({ fg: frameTheme.fg }),
      status: () => ({ cwd: "/tmp/viboard", sessionName: ACCENT_NAME }),
    }).view.render(120);
    expect(sgrAt(partial[0]!, 0)).toBe(muted);
    expect(sgrAt(partial[0]!, plain(partial[0]!).indexOf("┬"))).toBe(`\x1b[38;5;${FRAME_COLORS.borderAccent!}m`);
    const status = () => ({ cwd: "/tmp/viboard" });
    const unnamed = harness({ board, theme: speakerTheme, status }).view.render(120);
    const off = harness({
      board,
      theme: speakerTheme,
      status,
      statusSettings: { ...DEFAULT_STATUS_SETTINGS, sessionAccent: false },
    }).view.render(120);
    expect(unnamed).toEqual(off);
  });

  test("bottom hints keep whole parts instead of cutting words", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const threadLines = harness({ board, initialThreadId: t1, initialFocus: "threads" }).view.render(120);
    const threads = footerText(threadLines);
    // Priority order survives in one container: navigation head, action run, esc, view-only tail.
    const order = [
      "↑/↓ select",
      "tab pane",
      "enter or type to reply",
      "C-r review & close",
      "esc exit",
      "C-s sort",
    ];
    for (const hint of order) expect(threads).toContain(hint);
    for (let index = 1; index < order.length; index += 1) {
      expect(threads.indexOf(order[index - 1]!)).toBeLessThan(threads.indexOf(order[index]!));
    }
    expect(threads).not.toContain("…");
    const conversation = footerText(
      harness({ board, initialThreadId: t1, initialFocus: "conversation" }).view.render(120),
    );
    for (const hint of ["↑/↓/pg/home/end scroll", "tab pane", "C-r review & close", "esc exit"]) {
      expect(conversation).toContain(hint);
    }
    expect(conversation).not.toContain("pgup/pgdn page");
    expect(conversation).not.toMatch(/home\/end(?! scroll)/);
    expect(conversation).not.toContain("…");
    const formBoard = createBoard();
    const formId = open(formBoard, "One", "Which?", 10, FORM_HTML);
    const form = footerText(
      harness({ board: formBoard, initialThreadId: formId, initialFocus: "threads" }).view.render(120),
    );
    for (const hint of ["↑/↓ move", "tab fields", "enter submit", "C-r review & close", "esc back", "space pick"]) {
      expect(form).toContain(hint);
    }
    expect(form).not.toContain("…");
  });

  test("ctrl+backspace word-deletes through the host editor in the Input pane", () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    const typeAndDelete = (key: string): string | undefined => {
      const h = harness({ board, initialThreadId: id, initialFocus: "input" });
      for (const char of "alpha beta gamma") h.view.handleInput(char);
      h.view.handleInput(key);
      h.view.handleInput("\r");
      return h.sent.at(-1)?.[1];
    };
    // The board forwards keys to the host editor, whose deleteWordBackward binding covers
    // ctrl+w, ctrl+backspace as kitty/modifyOtherKeys report it, and alt+backspace.
    expect(typeAndDelete("\x17")).toBe("alpha beta");
    expect(typeAndDelete("\x1b[127;5u")).toBe("alpha beta");
    expect(typeAndDelete("\x1b[27;5;127~")).toBe("alpha beta");
    // A raw `0x08` is the ambiguous BS byte the host reads as plain Backspace unless the terminal
    // opts into `PI_TUI_RAW_BACKSPACE_IS_CTRL`; the board keeps that host policy.
    expect(typeAndDelete("\x08")).toBe("alpha beta gamm");
  });

  test("word delete at the start is a no-op and a form focus ignores it", () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: id, initialFocus: "input" });
    h.view.handleInput("\x17");
    h.view.handleInput("x");
    h.view.handleInput("\r");
    // Nothing was there to delete, and the draft is intact.
    expect(h.sent).toEqual([[id, "x"]]);

    const formBoard = createBoard();
    const formId = open(formBoard, "One", "Which?", 10, FORM_HTML);
    const form = harness({ board: formBoard, initialThreadId: formId, initialFocus: "threads" });
    form.view.render(120);
    form.view.handleInput("\x17");
    // The form owns the keystroke path: no editor edit, no reply.
    expect(form.view.focus).toBe("form");
    expect(form.sent).toEqual([]);
    expect(form.sentForms).toEqual([]);
  });

  test("clicking the sort segment flips the order like ctrl-s", () => {
    const board = createBoard();
    open(board, "First", "one", 10);
    open(board, "Second", "two", 20);
    const h = harness({ board, initialThreadId: "t2" });
    const top = plain(h.view.render(200)[0]!);
    const divider = dividerColumn(h.view.render(200));
    const head = top.slice(0, divider);
    expect(head).toContain("ViBoard");
    expect(head).toContain("2 open");
    expect(head).toContain("sort created");
    expect(top.slice(divider)).not.toContain("sort created");
    const at = top.indexOf("sort created");
    expect(at).toBeGreaterThan(0);
    h.view.handleInput(`\x1b[<0;${at + 3};1M`);
    const flipped = plain(h.view.render(200)[0]!);
    expect(flipped).toContain("sort activity");
    expect(leftText(h.view.render(200)).indexOf("Second")).toBeLessThan(leftText(h.view.render(200)).indexOf("First"));
    // A click beside the run (the pane label) leaves the mode alone.
    const label = flipped.indexOf("Threads");
    h.view.handleInput(`\x1b[<0;${label + 2};1M`);
    expect(plain(h.view.render(200)[0]!)).toContain("sort activity");
  });

  test("the sort target exists only where the run renders", () => {
    const board = createBoard();
    open(board, "First", "one", 10);
    open(board, "Second", "two", 20);
    // At 80 columns the tail drop has removed the sort run: nothing to click, no stale target.
    const narrow = harness({ board, initialThreadId: "t2" });
    const top = plain(narrow.view.render(46)[0]!);
    expect(top).not.toContain("[t2]");
    expect(top).toContain("📁");
    expect(top).not.toContain("sort");
    narrow.view.handleInput("\x1b[<0;20;1M");
    narrow.view.handleInput("\x1b[<0;30;1M");
    const after = plain(narrow.view.render(46)[0]!);
    expect(after).toBe(top);
    expect(plain(narrow.view.render(200)[0]!)).toContain("sort created");

    // At 200 the run is drawn, measured from the same parts, and clicking it flips the mode.
    const wide = harness({ board, initialThreadId: "t2" });
    const wideTop = plain(wide.view.render(200)[0]!);
    const at = wideTop.indexOf("sort created");
    wide.view.handleInput(`\x1b[<0;${at + 3};1M`);
    expect(plain(wide.view.render(200)[0]!)).toContain("sort activity");

    // A tiny frame falls back gracefully and keeps no target.
    const tiny = harness({ board, initialThreadId: "t2" });
    const hidden = plain(tiny.view.render(23)[0]!);
    expect(hidden).not.toContain("sort");
    tiny.view.handleInput("\x1b[<0;5;1M");
    expect(plain(tiny.view.render(23)[0]!)).toBe(hidden);
  });
  test("top border keeps one breathing cell between the left group and the rule fill", () => {
    const board = createBoard();
    open(board, "First", "one", 10);
    open(board, "Second", "two", 20);
    // Answered threads keep the await count suppressed, so the exact fill stays the subject.
    applyEvent(board, buildReplyEvent("t1", "ok", 21));
    applyEvent(board, buildReplyEvent("t2", "ok", 22));
    for (const width of [120, 110]) {
      const h = harness({ board, initialThreadId: "t2" });
      const top = plain(h.view.render(width)[0]!);
      expect(top).toContain("sort created ─");
      expect(top).not.toContain("sort created─");
      expect(top).not.toMatch(/─ ─| {2}─/);
      expect(visibleWidth(h.view.render(width)[0]!)).toBe(width);
    }
    // At 100 the left group exactly fills its column, so there is no fill cell to breathe against and
    // the run meets the junction; never a doubled blank.
    const exact = plain(harness({ board, initialThreadId: "t2" }).view.render(100)[0]!);
    expect(exact).toContain("sort created┬");
    expect(exact).not.toMatch(/─ ─| {2}─/);
    // Narrow frame: sort drops whole, and no stray blank is left behind it.
    const narrow = plain(harness({ board, initialThreadId: "t2" }).view.render(47)[0]!);
    expect(narrow).not.toContain("sort");
    expect(narrow).not.toMatch(/─ ─| {2}─/);
  });

  test("the frame counts open threads awaiting the operator at 140, 85 and 47", () => {
    const board = createBoard();
    open(board, "First", "one?", 10);
    open(board, "Second", "two?", 20);
    // A director closing statement waits on the agent, so it never inflates the count.
    open(board, "Third", "done.", 25);
    const mirror: Thread = {
      id: "t9",
      title: "WORKER Explore task Audit",
      status: "open",
      createdAt: 30,
      messages: [{ author: "director", text: "starting…", at: 30 }],
      kind: "irc",
      agentId: "0-Explore",
      agentName: "Explore",
    };
    // A mirror never counts as awaiting and never adds an `irc` segment.
    for (const ircThreads of [undefined, () => [mirror]]) {
      const h = harness({ board, initialThreadId: "t2", ...(ircThreads ? { ircThreads } : {}) });
      for (const width of [140, 85, 47]) {
        const lines = h.view.render(width);
        for (const line of lines) expect(visibleWidth(line)).toBe(width);
        expect(lines.join("\n")).not.toContain("irc");
      }
      const wide = plain(h.view.render(140)[0]!);
      expect(wide).toContain("ViBoard > 3 open > 2 await > sort created");
      const mid = plain(h.view.render(85)[0]!);
      expect(mid).toContain("ViBoard > 3 open > 2 await");
      expect(mid).not.toContain("sort");
      const narrow = plain(h.view.render(47)[0]!);
      expect(narrow).toContain("ViBoard > 3 open");
      expect(narrow).not.toContain("await");
      expect(narrow).not.toContain("sort");
    }
  });

  test("left segment drops sort before counts and tiny frames stay rule-only", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    // 47: the split leaves the left segment too narrow for sort, but counts survive.
    const narrow = harness({ board });
    const narrowTop = plain(narrow.view.render(47)[0]!);
    expect(narrowTop).not.toContain("[t1]");
    expect(narrowTop).toContain("1 open");
    expect(narrowTop).not.toContain("sort");
    expect(visibleWidth(narrow.view.render(47)[0]!)).toBe(47);

    // 200: the sort run is back and clicking it flips the mode.
    const wide = harness({ board });
    const wideTop = plain(wide.view.render(200)[0]!);
    expect(wideTop).toContain("sort created");
    wide.view.handleInput(`\x1b[<0;${wideTop.indexOf("sort created") + 1};1M`);
    expect(plain(wide.view.render(200)[0]!)).toContain("sort activity");

    // A tiny frame still carries no title and no sort target.
    const tiny = harness({ board });
    const hidden = plain(tiny.view.render(25)[0]!);
    expect(hidden).not.toContain("[t1]");
    expect(hidden).not.toContain("sort");
    expect(visibleWidth(tiny.view.render(25)[0]!)).toBe(25);
  });

  test("a created thread shows the operator turn and focuses the input for the first reply", () => {
    const board = createBoard();
    const id = create(board, "Fresh topic", 10);
    const h = harness({ board, initialThreadId: id, initialFocus: "input" });
    const text = h.view.render(120).join("\n");
    expect(h.view.selectedThreadId).toBe(id);
    expect(h.view.focus).toBe("input");
    expect(text).toContain("Fresh topic");
    expect(text).toContain("Operator: Fresh topic");
    h.view.handleInput("hello");
    h.view.handleInput("\r");
    expect(h.sent).toEqual([[id, "hello"]]);
  });

  test("tab moves focus out of the input and cycles panes both ways", () => {
    const board = createBoard();
    create(board, "Fresh", 10);
    const h = harness({ board, initialFocus: "input" });
    h.view.render(120);
    expect(h.view.focus).toBe("input");
    h.view.handleInput("\t");
    expect(h.view.focus).toBe("stream");
    h.view.handleInput("\t");
    expect(h.view.focus).toBe("threads");
    h.view.handleInput("\t");
    expect(h.view.focus).toBe("conversation");
    h.view.handleInput("\t");
    expect(h.view.focus).toBe("input");
    h.view.handleInput("\x1b[Z");
    expect(h.view.focus).toBe("conversation");
    h.view.handleInput("\x1b[Z");
    expect(h.view.focus).toBe("threads");
  });

  test("tab cycles while input is empty and reaches the editor when it has text", () => {
    const board = createBoard();
    create(board, "Fresh", 10);
    const h = harness({ board, initialFocus: "input" });
    h.view.render(120);
    h.view.handleInput("\t");
    expect(h.view.focus).toBe("stream");
    h.view.handleInput("\t");
    h.view.handleInput("\t");
    expect(h.view.focus).toBe("conversation");
    h.view.handleInput("\t");
    expect(h.view.focus).toBe("input");
    h.view.handleInput("reply");
    h.view.handleInput("\t");
    expect(h.view.focus).toBe("input");
    h.view.handleInput("\x1b[Z");
    expect(h.view.focus).toBe("conversation");
  });

test("the input pane leads with context then the large prompt pip; the stream strip keeps model only", () => {
    const board = createBoard();
    create(board, "Fresh", 10);
    const h = harness({
      board,
      initialFocus: "input",
      composer: { ...DEFAULT_COMPOSER_SETTINGS, vimMode: true, vimModeDisplay: "text" },
      status: () => ({
        cwd: "/tmp/viboard",
        model: "demo-model",
        thinkingLevel: "max",
        contextPercent: 42,
        contextTokens: 84_000,
        contextWindow: 200_000,
      }),
    });
    const lines = h.view.render(120);
    const input = rightText(lines);
    // No title row: host context gauge, one space, large pip, then the composer.
    expect(input).toContain("42%");
    expect(input).toContain("200K");
    expect(input).toContain("❯");
    expect(input).toContain("Reply to this thread");
    expect(input).not.toContain("Input");
    expect(leftText(lines)).toContain("◉ demo-model");
    expect(leftText(lines)).not.toContain("42%");
    expect(input).not.toContain("demo-model");
    expect(lines[0]).not.toContain("demo-model");
  });

  test("the flush Input strip starts on its gauge while Stream keeps rule plus space", () => {
  const board = createBoard();
  create(board, "Fresh", 10);
  const h = harness({
    board,
    initialFocus: "input",
    status: () => ({ cwd: "/tmp/viboard", model: "demo-model", contextPercent: 42, contextWindow: 200_000 }),
  });
  const lines = h.view.render(120);
  const [stripRow] = stripRows(lines);
  const divider = dividerColumn(lines);
  const strip = plain(inner(lines)[stripRow!]!);
  const stream = strip.slice(1, divider);
  const input = strip.slice(divider + 1, -1);
  expect(stream.startsWith("─ ")).toBe(true);
  expect(input.charAt(0)).toBe("─");
  expect(input.charAt(1)).not.toBe(" ");
});

  test("a tool block renders as one dim condensed line", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    const feed = new StreamFeed();
    feed.begin(20);
    expect(feed.tool("read", "src/state.ts", 21)).toBe(1);
    const wide = harness({ board, stream: () => feed.snapshot(30), theme: frameTheme }).view.render(120);
    const dim = `\x1b[38;5;${FRAME_COLORS.dim!}m`;
    expect(wide.join("\n")).toContain(`${dim}▸ read src/state.ts\x1b[39m`);
    const rows = leftText(wide)
      .split("\n")
      .map(line => line.trimEnd())
      .filter(line => line.includes("▸ read src/state.ts"));
    expect(rows).toEqual([" ▸ read src/state.ts"]);

    const long = new StreamFeed();
    long.tool("bash", "rg --files-with-matches src/board-view.ts", 21);
    const narrow = harness({ board, stream: () => long.snapshot(30), theme: frameTheme }).view.render(60);
    const clipped = leftText(narrow)
      .split("\n")
      .map(line => line.trimEnd())
      .filter(line => line.includes("▸ bash"));
    expect(clipped).toHaveLength(1);
    expect(clipped[0]!.startsWith(" ▸ bash rg")).toBe(true);
    expect(clipped[0]).not.toContain("board-view.ts");
    for (const line of narrow) expect(visibleWidth(line)).toBe(60);
  });

  test("a large paste collapses to one chip row in the composer", () => {
    const board = createBoard();
    create(board, "Fresh", 10);
    const h = harness({ board, initialFocus: "input" });
    h.view.render(120);
    const paste = `\x1b[200~${Array.from({ length: 12 }, (_, index) => `line ${index}`).join("\n")}\x1b[201~`;
    h.view.handleInput(paste);
    const full = plain(h.view.render(120).join("\n"));
    // The chip stands in for the pasted block; the draft keeps the expanded text (next test).
    expect(full).toContain("pasted 12 lines");
    expect(full).not.toContain("line 11");
    expect(full).not.toContain("staged:");
  });

  test("a paste writes no draft until a flush", () => {
    const board = createBoard();
    const id = create(board, "Fresh", 10);
    const h = harness({ board, initialThreadId: id, initialFocus: "input" });
    h.view.render(120);
    const paste = `\x1b[200~${Array.from({ length: 12 }, (_, index) => `line ${index}`).join("\n")}\x1b[201~`;
    h.view.handleInput(paste);
    expect(h.saved).toHaveLength(0);
    h.view.flushDraft();
    expect(h.saved.at(-1)?.[0]).toBe(id);
    expect(h.saved.at(-1)?.[1]).toContain("line 11");
  });

  test("the composer hint follows what the selected thread's queue offers", () => {
    const board = createBoard();
    const id = create(board, "Fresh", 10);
    const rendered = (queueHint: (thread: string) => "ship" | "recall" | undefined): string =>
      rightText(harness({ board, initialThreadId: id, initialFocus: "input", queueHint }).view.render(120));
    expect(rendered(() => "ship")).toContain("enter sends the next queued prompt");
    expect(rendered(() => "recall")).toContain("C+up recalls the next queued prompt");
    expect(rendered(() => undefined)).toContain("Reply to this thread");
    const h = harness({ board, initialThreadId: id, initialFocus: "input", queueHint: () => "ship" });
    h.view.handleInput("x");
    expect(rightText(h.view.render(120))).not.toContain("enter sends the next queued prompt");
  });

  test("an empty Enter ships the queue head and leaves the composer empty", async () => {
    const board = createBoard();
    const id = create(board, "Fresh", 10);
    const shipped: string[] = [];
    const h = harness({
      board,
      initialThreadId: id,
      initialFocus: "input",
      shipQueued: thread => {
        shipped.push(thread);
        return Promise.resolve({ ok: true } as const);
      },
    });
    h.view.render(120);
    h.view.handleInput("\r");
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    expect(shipped).toEqual([id]);
    // The field is empty: the fallback placeholder is drawn, nothing was loaded.
    expect(composerText(h.view.render(120))).toBe("Reply to this thread");
    expect(h.sent).toEqual([]);
  });

  test("a failed ship shows at the thread tail and leaves the composer empty", async () => {
    const board = createBoard();
    const id = create(board, "Fresh", 10);
    const h = harness({
      board,
      initialThreadId: id,
      initialFocus: "input",
      shipQueued: () => Promise.resolve({ ok: false, error: "ViBoard: queued prompt could not be delivered (boom)." }),
    });
    h.view.render(120);
    h.view.handleInput("\r");
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    expect(plain(h.view.render(120).join("\n"))).toContain("could not be delivered (boom)");
    expect(composerText(h.view.render(120))).toBe("Reply to this thread");
  });

  test("an empty Enter with nothing queued stays silent", () => {
    const board = createBoard();
    const id = create(board, "Fresh", 10);
    const h = harness({ board, initialThreadId: id, initialFocus: "input" });
    h.view.render(120);
    h.view.handleInput("\r");
    expect(h.sent).toEqual([]);
    expect(plain(h.view.render(120).join("\n"))).not.toContain("message is required");
  });

  test("ctrl+up recalls the newest queued prompt plainly over an empty composer", async () => {
    const board = createBoard();
    const id = create(board, "Fresh", 10);
    const recalls: string[] = [];
    const h = harness({
      board,
      initialThreadId: id,
      initialFocus: "input",
      recallQueued: thread => {
        recalls.push(thread);
        return "queued prompt";
      },
    });
    h.view.render(120);
    h.view.handleInput("typed");
    h.view.handleInput("\x1b[1;5A");
    expect(recalls).toEqual([]);
    expect(composerText(h.view.render(120))).toBe("typed");
    // Emptying the field lets the key reach the queue.
    for (let step = 0; step < 5; step += 1) h.view.handleInput("\x7f");
    h.view.handleInput("\x1b[1;5A");
    expect(recalls).toEqual([id]);
    expect(composerText(h.view.render(120))).toBe("queued prompt");
    h.view.handleInput("\r");
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    expect(h.sent).toEqual([[id, "queued prompt"]]);
    expect(h.deferredSends).toEqual([]);
  });

  test("Enter splits a mixed composer into one reply and deferred prompts in line order", async () => {
    const board = createBoard();
    const id = create(board, "Fresh", 10);
    const h = harness({ board, initialThreadId: id, initialFocus: "input" });
    h.view.render(120);
    h.view.handleInput("intro");
    h.view.handleInput("\x1b[13;2u");
    h.view.handleInput("-> first");
    h.view.handleInput("\x1b[13;2u");
    h.view.handleInput("-> second");
    h.view.handleInput("\r");
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    expect(h.sent).toEqual([
      [id, "intro"],
      [id, "first"],
      [id, "second"],
    ]);
    expect(h.deferredSends).toEqual([
      [id, "first"],
      [id, "second"],
    ]);
    expect(h.saved.at(-1)).toEqual([id, ""]);
  });

  test("a bare marker refuses the composer and keeps its text", () => {
    const board = createBoard();
    const id = create(board, "Fresh", 10);
    const h = harness({ board, initialThreadId: id, initialFocus: "input" });
    h.view.render(120);
    h.view.handleInput("intro");
    h.view.handleInput("\x1b[13;2u");
    h.view.handleInput("->");
    h.view.handleInput("\r");
    expect(h.sent).toEqual([]);
    expect(rightText(h.view.render(120))).toContain("needs a prompt after the marker");
    // The whole buffer stays in the composer, marker line included.
    expect(h.saved.at(-1)).toEqual([id, "intro\n->"]);
  });

  test("deferred prompt markers shimmer, and the caret's own marker cells stay the painter's", () => {
    const board = createBoard();
    const id = create(board, "Fresh", 10);
    const themed = fakeTheme({ style: (_tokens, text) => `«${text}»` });
    let changes = 0;
    const h = harness({
      board,
      initialThreadId: id,
      initialFocus: "input",
      theme: themed,
      onComposerChange: () => {
        changes += 1;
      },
    });
    h.view.render(120);
    h.view.handleInput("-> one");
    h.view.handleInput("\x1b[13;2u");
    h.view.handleInput("-> two");
    // Home puts the caret on the second marker's first cell: that row stays the painter's.
    h.view.handleInput("\x1b[H");
    // Match the prompt words, not `->`: a shimmer tier boundary can wrap the marker cells apart.
    const rows = rightText(h.view.render(120))
      .split("\n")
      .filter(row => plain(row).includes(" one") || plain(row).includes(" two"));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("«");
    expect(rows[1]).not.toContain("«");
    expect(h.view.composerShimmer()).toBe(true);
    expect(changes).toBeGreaterThan(0);
  });

  test("reduced motion paints deferred markers statically and arms no shimmer clock", () => {
    const board = createBoard();
    const id = create(board, "Fresh", 10);
    const themed = fakeTheme({ style: (_tokens, text) => `«${text}»` });
    const h = harness({
      board,
      initialThreadId: id,
      initialFocus: "input",
      theme: themed,
      shimmer: () => undefined,
    });
    h.view.render(120);
    h.view.handleInput("-> one");
    const row = rightText(h.view.render(120))
      .split("\n")
      .find(line => plain(line).includes("-> one"))!;
    expect(row).not.toContain("«");
    expect(h.view.composerShimmer()).toBe(false);
  });

  test("the Stream strip carries the live rate and the Input strip keeps the context reading", () => {
    const board = createBoard();
    applyEvent(board, buildCreateEvent(board, "General", 10, undefined, true));
    const snapshot = {
      updatedAt: 1,
      blocks: [{ id: 1, kind: "text" as const, text: "done" }],
      rate: 42.5,
    };
    const h = harness({
      board,
      initialFocus: "input",
      stream: () => ({ ...snapshot, active: true }),
      status: () => ({
        cwd: "/tmp/viboard",
        model: "m",
        working: "Working…",
        contextPercent: 23.7,
        contextWindow: 1_000_000,
      }),
    });
    const lines = h.view.render(120);
    const bottom = plain(lines[footerTop(lines)]!);
    // The director's line lives on the Oversight card, never the bottom border.
    expect(bottom).not.toContain("Working…");
    expect(bottom).not.toContain("t/s");
    expect(bottom).not.toContain("┴");
    expect(bottom.endsWith("  │")).toBe(true);
    expect(bottomBorderText(lines)).toMatch(/^╰─+╯$/u);
    // The rate sits on the Stream strip's right edge, after the model; the Input strip has none.
    const stream = leftText(lines).split("\n").find(row => row.includes("t/s"))!;
    expect(stream).toContain("─┤ 42.5 t/s ├─");
    expect(stream.indexOf("m")).toBeLessThan(stream.indexOf("t/s"));
    // The body keeps one blank before the rule fill, and every row is exactly the frame width.
    for (const width of [85, 120, 160]) {
      const rows = h.view.render(width);
      const strip = leftText(rows).split("\n").find(row => row.includes("t/s"))!;
      expect(strip).toMatch(/\S ─+┤ 42\.5 t\/s ├─$/);
      for (const line of inner(rows)) expect(visibleWidth(line)).toBe(width);
    }
    expect(rightText(lines)).not.toContain("t/s");
    expect(rightText(lines)).toContain("%");
    // Idle prints no rate anywhere; the card row falls back to `idle`.
    const idleH = harness({
      board,
      initialFocus: "input",
      stream: () => ({ ...snapshot, active: false }),
      status: () => ({ cwd: "/tmp/viboard", model: "m", working: "Working…" }),
    });
    const idleLines = idleH.view.render(120);
    expect(idleLines.join("\n")).not.toContain("t/s");
    expect(footerText(idleLines)).not.toContain("Working…");
  });

  test("a long activity status truncates inside its card while the Stream strip keeps the whole rate", () => {
    const board = createBoard();
    applyEvent(board, buildCreateEvent(board, "General", 10, undefined, true));
    const h = harness({
      board,
      initialFocus: "input",
      stream: () => ({ blocks: [], active: true, updatedAt: 1, rate: 7 }),
      status: () => ({ cwd: "/tmp/viboard", working: "w".repeat(200) }),
    });
    const lines = h.view.render(120);
    const bottom = plain(lines[footerTop(lines)]!);
    expect(bottom).not.toContain("t/s");
    expect(bottom).not.toContain("w");
    expect(bottom).not.toContain("┴");
    expect(bottom.endsWith("  │")).toBe(true);
    expect(bottomBorderText(lines)).toMatch(/^╰─+╯$/u);
    // The card row clips at its own width instead of wrapping or spilling into the divider.
    const card = leftText(lines);
    expect(card).toContain("www");
    expect(card).not.toContain("w".repeat(50));
    for (const line of inner(lines)) expect(visibleWidth(line)).toBe(120);
    expect(leftText(lines)).toContain("─┤ 7.0 t/s ├─");
  });

  test("a narrow Stream strip truncates the model and keeps the rate; under 12 cells it drops the model", () => {
    const board = createBoard();
    create(board, "Fresh", 10);
    const long = "a-very-long-model-name";
    const render = (rate: number): readonly string[] =>
      harness({
        board,
        stream: () => ({ blocks: [], active: true, updatedAt: 1, rate }),
        status: () => ({ cwd: "/tmp/viboard", model: long }),
      }).view.render(120);
    const truncated = leftText(render(12.3)).split("\n").find(row => row.includes("t/s"))!;
    expect(truncated).not.toContain("idle");
    expect(truncated).toContain("─┤ 12.3 t/s ├─");
    expect(truncated).toContain("a-very-long");
    for (const line of inner(render(12.3))) expect(visibleWidth(line)).toBe(120);
    // A rate wide enough leaves the model under twelve cells: the rate wins and the model goes.
    const dropped = leftText(render(1234567890123)).split("\n").find(row => row.includes("t/s"))!;
    expect(dropped).toContain("1234567890123.0 t/s");
    expect(dropped).not.toContain("a-very");
  });

  test("the Input strip shows held input on its right edge at every width", () => {
    const board = createBoard();
    create(board, "Fresh", 10);
    const status = () => ({
      cwd: "/tmp/viboard",
      contextPercent: 23.7,
      contextTokens: 237_000,
      contextWindow: 1_000_000,
    });
    for (const width of [85, 120, 160]) {
      const h = harness({
        board,
        initialFocus: "input",
        status,
        queueCounts: () => ({ oversight: 1, queued: 3 }),
      });
      const lines = h.view.render(width);
      const strip = rightText(lines).split("\n").find(row => row.includes("oversight"))!;
      expect(strip.endsWith("─┤ 1 oversight  3 queued ├─")).toBe(true);
      expect(plain(lines.find(row => row.includes("oversight"))!).endsWith("queued ├─┤")).toBe(true);
      // The context gauge survives beside the indicator.
      expect(strip).toContain("%");
      for (const line of inner(lines)) expect(visibleWidth(line)).toBe(width);
    }
  });

  test("each queue count hides at zero and the whole segment hides when empty", () => {
    const board = createBoard();
    create(board, "Fresh", 10);
    const status = () => ({ cwd: "/tmp/viboard", contextPercent: 23.7, contextTokens: 237_000, contextWindow: 1_000_000 });
    const stripRow = (counts: { oversight: number; queued: number }): string =>
      rightText(harness({ board, initialFocus: "input", status, queueCounts: () => counts }).view.render(120))
        .split("\n")
        .find(row => row.includes("%"))!;
    const empty = stripRow({ oversight: 0, queued: 0 });
    expect(empty).not.toContain("oversight");
    expect(empty).not.toContain("queued");
    const queued = stripRow({ oversight: 0, queued: 2 });
    expect(queued.endsWith("─┤ 2 queued ├─")).toBe(true);
    expect(queued).not.toContain("oversight");
    const oversight = stripRow({ oversight: 1, queued: 0 });
    expect(oversight.endsWith("─┤ 1 oversight ├─")).toBe(true);
    expect(oversight).not.toContain("queued");
  });

  test("the live send marker shows alone, with no rate after it", async () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    const streams = () => ({ blocks: [], active: true, updatedAt: 1, rate: 9.9 });
    const { promise: pending, resolve: finish } = Promise.withResolvers<{ ok: true } | { ok: false; error: string }>();
    const sending = harness({
      board,
      initialThreadId: id,
      initialFocus: "input",
      stream: streams,
      sendReply: () => pending,
    });
    sending.view.render(120);
    sending.view.handleInput("hi");
    sending.view.handleInput("\r");
    const during = footerText(sending.view.render(120));
    expect(during).toContain("sending…");
    expect(during).not.toContain("t/s");
    finish({ ok: true });
    await pending;
  });

  test("stream thinking blocks render italic thinkingText and prose uses assistantMessageText", () => {
    const board = createBoard();
    create(board, "Fresh", 10);
    const h = harness({
      board,
      initialFocus: "input",
      theme: streamTheme,
      markdown: sgrMarkdown,
      stream: () => ({
        active: false,
        updatedAt: 1,
        blocks: [
          { id: 1, kind: "thinking", text: "pondering" },
          { id: 2, kind: "text", text: "answer" },
        ],
      }),
    });
    const raw = h.view.render(120).join("\n");
    expect(raw).toContain("\x1b[3m");
    expect(raw).toContain("\x1b[38;5;141m");
    expect(raw).toContain("\x1b[38;5;42m");
  });

  test("a styled stream row closes its attributes before the column divider", () => {
    const board = createBoard();
    const id = create(board, "Fresh", 10);
    post(board, id, "plain conversation body", 11);
    const h = harness({
      board,
      theme: streamTheme,
      markdown: sgrMarkdown,
      // Narrow left column so the thinking block wraps into the rows the conversation pane also paints.
      layout: { leftColumnPercent: 26, threadsPercent: 30, conversationPercent: 80 },
      stream: () => ({
        active: true,
        updatedAt: 2,
        blocks: [{ id: 1, kind: "thinking", text: "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda" }],
      }),
    });
    const lines = h.view.render(120);
    const divider = dividerColumn(lines);
    const italic = inner(lines).filter(line => /\x1b\[3[;m]/.test(line));
    expect(italic.length).toBeGreaterThan(1);
    for (const line of italic) {
      // Wrapped rows end with the open italic run; the pane row must close it before the divider joins.
      expect(line).toMatch(/\x1b\[0m +\x1b\[[0-9;]*m│/);
      expect(openAttrsAt(line, divider)).toEqual([]);
    }
    expect(rightText(lines)).toContain("plain conversation body");
    for (const line of lines) expect(visibleWidth(line)).toBe(120);
  });

  test("a blurred board draws no caret", () => {
    const board = createBoard();
    create(board, "Fresh", 10);
    const h = harness({ board, initialFocus: "input" });
    h.view.focused = false;
    expect(h.view.render(120).join("\n")).not.toContain("▏");
    h.view.focused = true;
    expect(h.view.render(120).join("\n")).toContain("▏");
  });

  test("input pane has no editor border", () => {
    const board = createBoard();
    create(board, "Fresh", 10);
    const h = harness({ board, initialFocus: "input" });
    const input = rightText(h.view.render(120));
    expect(input).toContain("❯");
    expect(input).not.toContain("Input");
    for (const line of input.split("\n")) {
      expect(line.trimStart().startsWith("╭")).toBe(false);
      expect(line.trimStart().startsWith("│")).toBe(false);
      expect(line.trimStart().startsWith("╰")).toBe(false);
    }
  });

  /** A provider that offers two file completions for a bare `@` and nothing else. */
  function fakeCompletions(): NonNullable<BoardViewDeps["autocomplete"]> {
    return {
      getSuggestions: async (lines, cursorLine, cursorCol) =>
        (lines[cursorLine] ?? "").slice(0, cursorCol).endsWith("@")
          ? {
              items: [
                { value: "@alpha", label: "alpha", description: "file" },
                { value: "@beta", label: "beta", description: "file" },
              ],
              prefix: "@",
            }
          : null,
    };
  }

  test("typing @ opens the composer popup above the editor without moving the split", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input", autocomplete: fakeCompletions() });
    const before = h.view.render(120);
    const split = h.view.conversationSize;
    h.view.handleInput("@");
    await Promise.resolve();
    const lines = h.view.render(120);
    const rows = lines.map(plain);
    const alpha = rows.findIndex(row => row.includes("alpha"));
    const beta = rows.findIndex(row => row.includes("beta"));
    const composer = rows.findIndex(row => row.includes("❯"));
    expect(alpha).toBeGreaterThan(0);
    expect(beta).toBeGreaterThan(alpha);
    expect(composer).toBeGreaterThan(beta);
    expect(lines).toHaveLength(before.length);
    expect(h.view.conversationSize).toEqual(split);
  });

  test("down and tab accept the selected suggestion without sending", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input", autocomplete: fakeCompletions() });
    h.view.render(120);
    h.view.handleInput("@");
    await Promise.resolve();
    h.view.render(120);
    h.view.handleInput("\x1b[B");
    h.view.handleInput("\t");
    expect(h.sent).toEqual([]);
    const text = h.view.render(120).join("\n");
    expect(text).toContain("@beta");
    expect(text).not.toContain("alpha");
    h.view.handleInput("\r");
    expect(h.sent).toEqual([[t1, "@beta"]]);
  });

  test("enter with the popup open accepts and does not send", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input", autocomplete: fakeCompletions() });
    h.view.render(120);
    h.view.handleInput("@");
    await Promise.resolve();
    h.view.render(120);
    h.view.handleInput("\r");
    expect(h.sent).toEqual([]);
    expect(h.view.render(120).join("\n")).toContain("@alpha");
    h.view.handleInput("\r");
    expect(h.sent).toEqual([[t1, "@alpha"]]);
  });

  test("escape closes the popup and leaves the typed text", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input", autocomplete: fakeCompletions() });
    h.view.render(120);
    h.view.handleInput("@");
    await Promise.resolve();
    expect(h.view.render(120).join("\n")).toContain("alpha");
    h.view.handleInput("\x1b");
    const text = h.view.render(120).join("\n");
    expect(text).not.toContain("alpha");
    expect(text).toContain("❯ @");
    expect(h.view.focus).toBe("input");
    h.view.handleInput("x");
    h.view.handleInput("\r");
    expect(h.sent).toEqual([[t1, "@x"]]);
  });

  test("a throwing provider leaves typing untouched", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({
      board,
      initialThreadId: t1,
      initialFocus: "input",
      autocomplete: {
        getSuggestions: () => {
          throw new Error("boom");
        },
      },
    });
    h.view.render(120);
    h.view.handleInput("@");
    await Promise.resolve();
    h.view.render(120);
    h.view.handleInput("hi");
    h.view.handleInput("\r");
    expect(h.sent).toEqual([[t1, "@hi"]]);
  });

  test("clicking a suggestion row accepts it without sending", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input", autocomplete: fakeCompletions() });
    h.view.render(120);
    h.view.handleInput("@");
    await Promise.resolve();
    clickText(h.view, "beta");
    expect(h.sent).toEqual([]);
    expect(h.view.render(120).join("\n")).toContain("@beta");
  });

  /** A host mention palette: Files/Models/Chat scopes over `@`, models over `@m:`. */
  function fakeMentions(): NonNullable<BoardViewDeps["autocomplete"]> {
    const scopes = [
      { id: "files", label: "Files" },
      { id: "models", label: "Models" },
      { id: "chat", label: "Chat" },
    ];
    const snapshot = (scope: string | undefined, typed: string) => ({
      prefix: scope === "models" ? `@m:${typed}` : `@${typed}`,
      mention: { scopes, scope, typed, trigger: "@" as const },
      items:
        scope === "models"
          ? [{ value: "opus", label: "opus", icon: "◇" }]
          : [{ value: "alpha", label: "alpha", description: "file" }],
    });
    return {
      getSuggestions: async () => null,
      trySyncMentionCompletion: (lines, line, col, lock) => {
        const before = (lines[line] ?? "").slice(0, col);
        if (before.endsWith("@m:")) return snapshot("models", "");
        if (lock === "files") return snapshot("files", "");
        if (before.endsWith("@")) return snapshot(undefined, "");
        return null;
      },
    };
  }

  test("a mention shows every scope and Tab walks them", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input", autocomplete: fakeMentions() });
    h.view.render(120);
    h.view.handleInput("@");
    await Promise.resolve();
    const rows = h.view.render(120).map(plain);
    const strip = rows.findIndex(row => row.includes("Files") && row.includes("Models") && row.includes("Chat"));
    expect(strip).toBeGreaterThan(0);
    expect(rows.findIndex(row => row.includes("alpha"))).toBeGreaterThan(strip);
    h.view.handleInput("\t");
    await Promise.resolve();
    // Files is the first scope and has no token: the first Tab keeps `@`, the second enters Models.
    h.view.handleInput("\t");
    await Promise.resolve();
    const text = h.view.render(120).join("\n");
    expect(text).toContain("@m:");
    expect(text).toContain("◇ opus");
  });

  test("enter submits on a description-only slash row", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({
      board,
      initialThreadId: t1,
      initialFocus: "input",
      autocomplete: {
        getSuggestions: async () => ({
          items: [{ value: "/model", label: "/model", description: "model", descriptionMatch: true }],
          prefix: "/mod",
        }),
      },
    });
    h.view.render(120);
    h.view.handleInput("/mod");
    await Promise.resolve();
    h.view.handleInput("\r");
    expect(h.sent).toEqual([[t1, "/mod"]]);
  });

  test("a known host command hands off verbatim", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input", hostCommands: new Set(["git"]) });
    h.view.render(120);
    h.view.handleInput("/git");
    h.view.handleInput("\r");
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    expect(h.handOffs).toEqual(["/git"]);
    expect(h.sent).toEqual([]);
  });

  test("a known host command with arguments hands off the whole line", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input", hostCommands: new Set(["git"]) });
    h.view.render(120);
    h.view.handleInput("/git status --short");
    h.view.handleInput("\r");
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    expect(h.handOffs).toEqual(["/git status --short"]);
    expect(h.sent).toEqual([]);
  });

  test("a skill command keeps its colon and hands off", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({
      board,
      initialThreadId: t1,
      initialFocus: "input",
      hostCommands: new Set(["skill:viboard"]),
    });
    h.view.render(120);
    h.view.handleInput("/skill:viboard plan auth");
    h.view.handleInput("\r");
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    expect(h.handOffs).toEqual(["/skill:viboard plan auth"]);
    expect(h.sent).toEqual([]);
  });

  test("a namespaced file command hands off", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({
      board,
      initialThreadId: t1,
      initialFocus: "input",
      hostCommands: new Set(["plugin:cmd"]),
    });
    h.view.render(120);
    h.view.handleInput("/plugin:cmd x");
    h.view.handleInput("\r");
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    expect(h.handOffs).toEqual(["/plugin:cmd x"]);
    expect(h.sent).toEqual([]);
  });

  test("a colon name falls back to its bare prefix", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input", hostCommands: new Set(["git"]) });
    h.view.render(120);
    h.view.handleInput("/git:status");
    h.view.handleInput("\r");
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    expect(h.handOffs).toEqual(["/git:status"]);
    expect(h.sent).toEqual([]);
  });

  test("an unknown slash line is sent to the director as prose", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input", hostCommands: new Set(["git"]) });
    h.view.render(120);
    h.view.handleInput("/nope");
    h.view.handleInput("\r");
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    expect(h.sent).toEqual([[t1, "/nope"]]);
    expect(h.handOffs).toEqual([]);
  });

  test("a ViBoard-owned name never reaches handoff", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({
      board,
      initialThreadId: t1,
      initialFocus: "input",
      viBoardCommand: () => true,
      hostCommands: new Set(["viboard"]),
    });
    h.view.render(120);
    h.view.handleInput("/viboard plan x");
    h.view.handleInput("\r");
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    expect(h.viBoardCalls).toEqual(["/viboard plan x"]);
    expect(h.handOffs).toEqual([]);
    expect(h.sent).toEqual([]);
  });

  test("the ViBoard command receives the selected thread id and clears the draft", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({
      board,
      initialThreadId: t1,
      initialFocus: "input",
      viBoardCommand: () => true,
    });
    h.view.render(120);
    h.view.handleInput("/goal ship it");
    h.view.handleInput("\r");
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    expect(h.viBoardCalls).toEqual(["/goal ship it"]);
    expect(h.viBoardThreads).toEqual([t1]);
    expect(h.saved.at(-1)).toEqual([t1, ""]);
    expect(h.sent).toEqual([]);
  });

  test("a ViBoard command that declines falls through to the host handoff", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({
      board,
      initialThreadId: t1,
      initialFocus: "input",
      viBoardCommand: () => false,
      hostCommands: new Set(["goal"]),
    });
    h.view.render(120);
    h.view.handleInput("/goal ship it");
    h.view.handleInput("\r");
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    expect(h.viBoardThreads).toEqual([t1]);
    expect(h.handOffs).toEqual(["/goal ship it"]);
    expect(h.sent).toEqual([]);
  });

  test("a visible form keeps Enter, so a slash line never dispatches", async () => {
    const board = createBoard();
    const t1 = open(
      board,
      "One",
      "Which?",
      10,
      '<form><p>Which store?</p><input type="text" name="store" value="redis"></form>',
    );
    const h = harness({
      board,
      initialThreadId: t1,
      initialFocus: "input",
      viBoardCommand: () => true,
    });
    h.view.render(120);
    h.view.handleInput("/goal ship it");
    h.view.handleInput("\r");
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    expect(h.viBoardCalls).toEqual([]);
    expect(h.sent).toEqual([]);
  });

  test("an inline host command runs in place and the board stays", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({
      board,
      initialThreadId: t1,
      initialFocus: "input",
      inlineCommand: () => true,
      hostCommands: new Set(["settings"]),
    });
    h.view.render(120);
    h.view.handleInput("/settings");
    h.view.handleInput("\r");
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    expect(h.inlineCalls).toEqual(["/settings"]);
    expect(h.handOffs).toEqual([]);
    expect(h.sent).toEqual([]);
  });

  test("an inline command without a row hands off", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({
      board,
      initialThreadId: t1,
      initialFocus: "input",
      inlineCommand: () => false,
      hostCommands: new Set(["model"]),
    });
    h.view.render(120);
    h.view.handleInput("/model gpt-x");
    h.view.handleInput("\r");
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    expect(h.inlineCalls).toEqual(["/model gpt-x"]);
    expect(h.handOffs).toEqual(["/model gpt-x"]);
    expect(h.sent).toEqual([]);
  });

  test("a refused handoff keeps the command in the field and sends nothing", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({
      board,
      initialThreadId: t1,
      initialFocus: "input",
      hostCommands: new Set(["git"]),
      handOffComposer: () => false,
    });
    h.view.render(120);
    h.view.handleInput("/git");
    h.view.handleInput("\r");
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    expect(h.sent).toEqual([]);
    expect(composerText(h.view.render(120))).toBe("/git");
    expect(plain(h.view.render(120).join("\n"))).toContain("host composer");
  });

  test("a multi-line buffer beginning with a known command stays prose", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input", hostCommands: new Set(["git"]) });
    h.view.render(120);
    h.view.handleInput("/git");
    h.view.handleInput("\n");
    h.view.handleInput("status");
    h.view.handleInput("\r");
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    expect(h.sent).toEqual([[t1, "/git\nstatus"]]);
    expect(h.handOffs).toEqual([]);
  });

  test("reveal selects a thread and focuses its form", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const t2 = open(board, "Two", "second", 20, FORM_HTML);
    const h = harness({ board, initialThreadId: t1, initialFocus: "threads" });
    h.view.render(120);
    h.view.reveal(t2, "form");
    expect(h.view.selectedThreadId).toBe(t2);
    expect(h.view.focus).toBe("form");
    expect(plain(h.view.render(120).join("\n"))).toContain("Which database?");
    // A reveal of the thread already selected still moves focus.
    h.view.reveal(t2, "threads");
    expect(h.view.focus).toBe("threads");
    h.view.reveal(t2, "form");
    expect(h.view.focus).toBe("form");
  });

  test("a multi-line buffer beginning with a skill command stays prose", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({
      board,
      initialThreadId: t1,
      initialFocus: "input",
      hostCommands: new Set(["skill:viboard"]),
    });
    h.view.render(120);
    h.view.handleInput("/skill:viboard");
    h.view.handleInput("\n");
    h.view.handleInput("plan auth");
    h.view.handleInput("\r");
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    expect(h.sent).toEqual([[t1, "/skill:viboard\nplan auth"]]);
    expect(h.handOffs).toEqual([]);
  });

  test("typing a complete emoji shortcode replaces it", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({
      board,
      initialThreadId: t1,
      initialFocus: "input",
      autocomplete: {
        getSuggestions: async () => null,
        trySyncInlineReplace: text => (text.endsWith(":smile:") ? { replaceLen: 7, insert: "😄" } : null),
      },
    });
    h.view.render(120);
    for (const char of ":smile:") h.view.handleInput(char);
    h.view.handleInput("\r");
    expect(h.sent).toEqual([[t1, "😄"]]);
  });

  test("escape closes from a pane, returns focus from the input", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    const closing = harness({ board });
    closing.view.render(120);
    closing.view.handleInput("\x1b");
    expect(closing.results).toEqual([{ kind: "close" }]);

    const inside = harness({ board });
    inside.view.render(120);
    inside.view.handleInput("\r");
    expect(inside.view.focus).toBe("input");
    inside.view.handleInput("\x1b");
    expect(inside.view.focus).toBe("threads");
    expect(inside.results).toHaveLength(0);
  });

  test("mouse selects a card and wheel scrolls the conversation", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    open(board, "Two", "second", 11);
    const h = harness({ board, initialFocus: "input" });
    h.view.render(120);
    // Created order puts t1 first; clicking the second card selects it and focuses the pane.
    expect(h.view.selectedThreadId).toBe(t1);
    expect(h.view.focus).toBe("input");
    clickText(h.view, "Two");
    expect(h.view.selectedThreadId).toBe("t2");
    expect(h.view.focus).toBe("threads");
  });

  test("a click on empty thread-list space focuses the pane without changing the selection", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    open(board, "Two", "second", 11);
    const h = harness({ board, initialFocus: "input" });
    const lines = h.view.render(120);
    expect(h.view.selectedThreadId).toBe(t1);
    const body = leftText(lines).split("\n");
    // Past the last card's five rows, so the click lands on pane space and not a card's trailing blank.
    const lastCard = body.findIndex(row => row.includes("[t2]"));
    const blank = body.findIndex(
      (row, index) => index > lastCard + 4 && index < threadsBodyHeight(lines) && row.trim() === "",
    );
    expect(lastCard).toBeGreaterThan(0);
    expect(blank).toBeGreaterThan(lastCard + 4);
    // Terminal rows sit one below the body line (top border at row 1), matching the card-click tests.
    h.view.handleInput(`\x1b[<0;4;${blank + 2}M`);
    expect(h.view.focus).toBe("threads");
    expect(h.view.selectedThreadId).toBe(t1);
  });

  test("conversation wheel leaves the tail", () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    for (let index = 0; index < 40; index++) post(board, id, `line ${index}`, 11 + index);
    const h = harness({ board });
    const before = h.view.render(120);
    const conversationBefore = rightText(before);
    h.view.handleInput("\x1b[<64;81;6M");
    const after = h.view.render(120);
    expect(rightText(after)).not.toBe(conversationBefore);
  });

  /** A plan long enough that its review marker starts below the 23-row Conversation pane. */
  const longPlan = (tag: string): string =>
    `Plan: local://auth-plan.md\n\n${Array.from(
      { length: 60 },
      (_, index) => `${tag} step ${index}: change the thing`,
    ).join("\n\n")}`;

  test("a plan proposal opens the conversation at the plan's first line", () => {
    const board = createBoard();
    applyEvent(board, buildOpenEvent(board, "Auth refresh", "plan it", undefined, 10, { path: "local://auth-plan.md" }));
    const h = harness({ board, initialThreadId: "t1" });
    h.view.render(120);
    // The proposal lands while its plan thread is the selected one.
    applyEvent(board, buildProposeEvent("t1", "local://auth-plan.md", longPlan("FIRST"), planChoiceHtml(), 20));
    const rows = rightText(h.view.render(120)).split("\n");
    expect(rows[0]).toContain("Director");
    expect(rows[1]).toContain("Plan: local://auth-plan.md");
    // The review marker sits 100+ rows below, so the pane really did move to the plan's top.
    expect(rows.join("\n")).not.toContain("[form]");
  });

  test("a review landing while another thread is selected opens at its first row when first shown, and a switch back baselines at the tail", () => {
    const board = createBoard();
    applyEvent(board, buildOpenEvent(board, "Auth refresh", "plan it", undefined, 10, { path: "local://auth-plan.md" }));
    const topic = open(board, "Topic", "hello", 11);
    const h = harness({ board, initialThreadId: topic });
    h.view.render(120);
    // This proposal lands on a thread that is not selected: the open conversation is untouched.
    applyEvent(board, buildProposeEvent("t1", "local://auth-plan.md", longPlan("PLAN"), planChoiceHtml(), 20));
    expect(rightText(h.view.render(120))).toContain("hello");
    // Selecting the unseen review opens at the plan's first row.
    clickText(h.view, "Auth refresh");
    let rows = rightText(h.view.render(120)).split("\n");
    expect(rows[0]).toContain("Director");
    expect(rows[1]).toContain("Plan: local://auth-plan.md");
    expect(rows.join("\n")).not.toContain("[form]");
    // Having shown it once, a switch away and back baselines at its newest row.
    clickText(h.view, "Topic");
    h.view.render(120);
    clickText(h.view, "Auth refresh");
    rows = rightText(h.view.render(120)).split("\n");
    expect(rows[0]).not.toContain("Director");
    expect(rows.join("\n")).toContain("[form]");
  });

  test("a revised plan re-anchors and a later reply does not", () => {
    const board = createBoard();
    applyEvent(board, buildOpenEvent(board, "Auth refresh", "plan it", undefined, 10, { path: "local://auth-plan.md" }));
    const h = harness({ board, initialThreadId: "t1" });
    h.view.render(120);
    applyEvent(board, buildProposeEvent("t1", "local://auth-plan.md", longPlan("FIRST"), planChoiceHtml(), 20));
    expect(rightText(h.view.render(120)).split("\n")[0]).toContain("Director");
    // A refinement round keeps the operator row above the fold and snaps to the new plan header.
    applyEvent(board, buildReplyEvent("t1", "Add a rollback step.", 30, { decision: "refine" }));
    applyEvent(board, buildProposeEvent("t1", "local://auth-plan.md", longPlan("SECOND"), planChoiceHtml(), 40));
    const rows = rightText(h.view.render(120)).split("\n");
    expect(rows[0]).toContain("Director");
    expect(rows[1]).toContain("Plan: local://auth-plan.md");
    // A later reply appends below; it must not snap the pane back to the plan header.
    applyEvent(board, buildReplyEvent("t1", "looks good", 50));
    expect(rightText(h.view.render(120)).split("\n")[0]).not.toContain("Director");
  });

  test("keyboard selection past the fold scrolls the thread list and keeps the selected card visible", () => {
    const board = createBoard();
    for (let index = 1; index <= 14; index += 1) open(board, `T${index}`, `body ${index}`, 1_000 + index);
    const h = harness({ board });
    const before = cardIds(h.view.render(120));
    expect(before[0]).toBe("t1");
    expect(before).not.toContain("t14");
    for (let step = 1; step < 14; step += 1) h.view.handleInput("\x1b[B");
    const after = cardIds(h.view.render(120));
    expect(h.view.selectedThreadId).toBe("t14");
    expect(after).not.toEqual(before);
    expect(after.at(-1)).toBe("t14");
  });

  test("keyboard past the fold brings the whole last card into view, trailing blank included", () => {
    const board = createBoard();
    for (let index = 1; index <= 14; index += 1) open(board, `T${index}`, `body ${index}?`, 1_000 + index);
    const h = harness({ board });
    h.view.render(120);
    for (let step = 1; step < 14; step += 1) h.view.handleInput("\x1b[B");
    expect(h.view.selectedThreadId).toBe("t14");
    const lines1 = h.view.render(120);
    const rows = visibleCardRows(lines1, "t14");
    expect(rows).toBeDefined();
    // Title and status rows both on screen, the card's trailing blank row included.
    expect(rows![0]).toContain("[t14]");
    // The selected card's status row starts with its gutter bar and a three-space run.
    expect(rows![3]!.slice(0, -1).trim()).toBe("▌   waiting for you");
    expect(rows![4]!.slice(0, -1).trim()).toBe("");
    // One-shot: nothing re-pins on the next render, so the window it revealed stays.
    expect(visibleCardRows(h.view.render(120), "t14")).toEqual(rows);
  });

  test("wheel past the fold brings the whole last card into view", () => {
    const board = createBoard();
    for (let index = 1; index <= 14; index += 1) open(board, `T${index}`, `body ${index}`, 1_000 + index);
    const h = harness({ board });
    h.view.render(120);
    for (let step = 0; step < 13; step += 1) h.view.handleInput("\x1b[<65;4;5M");
    expect(h.view.selectedThreadId).toBe("t14");
    const rows = visibleCardRows(h.view.render(120), "t14");
    expect(rows).toBeDefined();
    expect(rows![4]!.slice(0, -1).trim()).toBe("");
  });

  test("clicking a card cut off by the fold selects it and reveals the whole card", () => {
    const board = createBoard();
    for (let index = 1; index <= 14; index += 1) open(board, `T${index}`, `body ${index}`, 1_000 + index);
    const h = harness({ board });
    h.view.render(120);
    // Two pages put a card across the fold, so its last rows are below the pane.
    h.view.handleInput("\x1b[6~");
    h.view.handleInput("\x1b[6~");
    const lines = h.view.render(120);
    expect(h.view.selectedThreadId).toBe("t1");
    const body = leftText(lines).split("\n").slice(0, threadsBodyHeight(lines));
    const titles = body.flatMap((row, index) => (/\[t\d+\]/.test(row) ? [index] : []));
    const clipped = titles.find(index => index + 4 >= threadsBodyHeight(lines))!;
    expect(clipped).toBeDefined();
    const id = body[clipped]!.match(/\[(t\d+)\]/)![1]!;
    expect(visibleCardRows(lines, id)).toBeUndefined();
    h.view.handleInput(`\x1b[<0;4;${clipped + 2}M`);
    expect(h.view.selectedThreadId).toBe(id);
    expect(visibleCardRows(h.view.render(120), id)).toBeDefined();
  });

  test("wheel over the thread list steps the selection and scrolls once it passes the fold", () => {
    const board = createBoard();
    for (let index = 1; index <= 14; index += 1) open(board, `T${index}`, `body ${index}`, 1_000 + index);
    const h = harness({ board });
    const before = cardIds(h.view.render(120));
    expect(before[0]).toBe("t1");
    for (let step = 0; step < 5; step += 1) h.view.handleInput("\x1b[<65;4;5M");
    const after = cardIds(h.view.render(120));
    expect(h.view.selectedThreadId).toBe("t6");
    expect(after).not.toEqual(before);
    expect(after.at(-1)).toBe("t6");
    // The reveal is one-shot: the next render keeps the scrolled window instead of snapping back.
    expect(cardIds(h.view.render(120))).toEqual(after);
  });

  test("a thread-list scroll survives the next render and still selects the card under the cursor", () => {
    const board = createBoard();
    for (let index = 1; index <= 14; index += 1) open(board, `T${index}`, `body ${index}`, 1_000 + index);
    const h = harness({ board });
    h.view.render(120);
    for (let step = 0; step < 6; step += 1) h.view.handleInput("\x1b[<65;4;5M");
    const scrolled = cardIds(h.view.render(120));
    for (let step = 0; step < 3; step += 1) expect(cardIds(h.view.render(120))).toEqual(scrolled);
    const lines = h.view.render(120);
    const row = lines.findIndex(line => plain(line).includes(`[${scrolled[1]}]`));
    expect(row).toBeGreaterThan(0);
    h.view.handleInput(`\x1b[<0;4;${row + 1}M`);
    expect(h.view.selectedThreadId).toBe(scrolled[1]!);
  });

  test("page, home and end keys scroll the focused thread list and clamp at both ends", () => {
    const board = createBoard();
    for (let index = 1; index <= 14; index += 1) open(board, `T${index}`, `body ${index}`, 1_000 + index);
    const h = harness({ board });
    h.view.render(120);
    h.view.handleInput("\x1b[6~");
    expect(cardIds(h.view.render(120))[0]).not.toBe("t1");
    h.view.handleInput("\x1b[F");
    expect(cardIds(h.view.render(120)).at(-1)).toBe("t14");
    // Paging past the bottom keeps the last card and does not overshoot.
    h.view.handleInput("\x1b[6~");
    expect(cardIds(h.view.render(120)).at(-1)).toBe("t14");
    h.view.handleInput("\x1b[H");
    expect(cardIds(h.view.render(120))[0]).toBe("t1");
    h.view.handleInput("\x1b[5~");
    expect(cardIds(h.view.render(120))[0]).toBe("t1");
    // The keys never moved the selection: paging is a viewport action on the list.
    expect(h.view.selectedThreadId).toBe("t1");
  });

  test("page and end keep scrolling the conversation when it holds focus", () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    for (let index = 0; index < 60; index++) post(board, id, `line ${index}`, 11 + index);
    const h = harness({ board, initialFocus: "conversation" });
    const before = rightText(h.view.render(120));
    h.view.handleInput("\x1b[5~");
    expect(rightText(h.view.render(120))).not.toBe(before);
    h.view.handleInput("\x1b[F");
    expect(rightText(h.view.render(120))).toBe(before);
  });

  test("conversation wheel leaves the thread list untouched", () => {
    const board = createBoard();
    for (let index = 1; index <= 14; index += 1) open(board, `T${index}`, `body ${index}`, 1_000 + index);
    const h = harness({ board });
    const before = cardIds(h.view.render(120));
    h.view.handleInput("\x1b[<65;81;6M");
    expect(cardIds(h.view.render(120))).toEqual(before);
    expect(h.view.selectedThreadId).toBe("t1");
  });

  test("dragging the column divider resizes both columns", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    const h = harness({ board });
    const before = dividerColumn(h.view.render(120));
    const widthBefore = h.view.conversationSize?.width;
    h.view.handleInput(`\x1b[<0;${before + 1};2M`);
    h.view.handleInput(`\x1b[<32;${before + 11};2M`);
    h.view.handleInput(`\x1b[<0;${before + 11};2m`);
    const after = h.view.render(120);
    expect(dividerColumn(after)).toBeGreaterThan(before);
    expect(h.view.conversationSize?.width).not.toBe(widthBefore);
  });

  test("dragging the stream strip resizes Threads and Stream", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    const h = harness({ board });
    const before = stripRows(h.view.render(120))[0]!;
    const row = before + 2;
    h.view.handleInput(`\x1b[<0;5;${row}M`);
    h.view.handleInput(`\x1b[<32;5;${row + 6}M`);
    h.view.handleInput(`\x1b[<0;5;${row + 6}m`);
    const after = stripRows(h.view.render(120)).at(-1)!;
    expect(after).toBeGreaterThan(before);
  });

  test("dragging the four-pane cross moves both dividers at once", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    const h = harness({ board });
    const before = h.view.render(120);
    const divider = dividerColumn(before);
    const strip = stripRows(before)[0]!;
    // The four panes meet on the shared strip row's `┼`; that one cell drags both axes.
    expect(plain(inner(before)[strip]!)[divider]).toBe("┼");
    h.view.handleInput(`\x1b[<0;${divider + 1};${strip + 2}M`);
    h.view.handleInput(`\x1b[<32;${divider + 11};${strip + 8}M`);
    h.view.handleInput(`\x1b[<0;${divider + 11};${strip + 8}m`);
    const after = h.view.render(120);
    const moved = dividerColumn(after);
    expect(moved).toBeGreaterThan(divider);
    const nextStrip = stripRows(after)[0]!;
    expect(nextStrip).toBeGreaterThan(strip);
    // Both columns still share the rule, so the cell under the pointer stays a cross.
    expect(plain(inner(after)[nextStrip]!)[moved]).toBe("┼");
  });

  test("the cells beside the cross still drag one axis", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    const h = harness({ board });
    const start = h.view.render(120);
    const divider = dividerColumn(start);
    const strip = stripRows(start)[0]!;
    // Same strip row, left of the cross: rows move, columns stay.
    h.view.handleInput(`\x1b[<0;5;${strip + 2}M`);
    h.view.handleInput(`\x1b[<32;${divider + 21};${strip + 8}M`);
    h.view.handleInput(`\x1b[<0;5;${strip + 8}m`);
    const rows = h.view.render(120);
    expect(dividerColumn(rows)).toBe(divider);
    expect(stripRows(rows).at(-1)!).toBeGreaterThan(strip);
    // The divider column away from that row: columns move, rows stay.
    const other = createBoard();
    open(other, "One", "first", 10);
    const c = harness({ board: other });
    const first = c.view.render(120);
    const col = dividerColumn(first);
    const row = stripRows(first)[0]!;
    c.view.handleInput(`\x1b[<0;${col + 1};2M`);
    c.view.handleInput(`\x1b[<32;${col + 11};${row + 6}M`);
    c.view.handleInput(`\x1b[<0;${col + 11};${row + 6}m`);
    const resized = c.view.render(120);
    expect(dividerColumn(resized)).toBeGreaterThan(col);
    expect(stripRows(resized)[0]!).toBe(row);
  });

  test("dragging the column divider stops at the 24-column minimum", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    const h = harness({ board });
    const before = dividerColumn(h.view.render(120));
    h.view.handleInput(`\x1b[<0;${before + 1};2M`);
    h.view.handleInput("\x1b[<32;1;2M");
    h.view.handleInput("\x1b[<0;1;2m");
    expect(dividerColumn(h.view.render(120))).toBeGreaterThanOrEqual(25);
  });

  test("clicks off the dividers do not resize", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    const h = harness({ board });
    const before = dividerColumn(h.view.render(120));
    h.view.handleInput("\x1b[<0;10;2M");
    expect(dividerColumn(h.view.render(120))).toBe(before);
  });

  describe("pane frame double-click reset", () => {
    test("double-clicking divider, strip, outer border, or separator resets the current thread to baseline", () => {
      for (const target of ["divider", "strip", "border", "separator"] as const) {
        const board = createBoard();
        open(board, "One", "first", 1_000);
        open(board, "Two", "second", 2_000);
        const saved: PaneShape = { leftColumnPercent: 55, threadsPercent: 45, conversationPercent: 55 };
        const other: PaneShape = { leftColumnPercent: 45, threadsPercent: 60, conversationPercent: 50 };
        const paneShapes = new Map<string, PaneShape>([
          ["t1", saved],
          ["t2", other],
        ]);
        const h = harness({ board, paneShapes, initialThreadId: "t1", initialFocus: "conversation" });
        const lines = h.view.render(120);
        const divider = dividerColumn(lines);
        expect(divider).toBe(65);
        const strip = stripRows(lines)[0]! + 1;
        const cell =
          target === "divider"
            ? { row: 3, col: divider }
            : target === "strip"
              ? { row: strip, col: 5 }
              : target === "border"
                ? { row: 3, col: 0 }
                : { row: separatorRow(lines), col: 10 };
        mouseClick(h.view, cell.row, cell.col);
        mouseClick(h.view, cell.row, cell.col);
        expect(h.savedShapes).toEqual([["t1", undefined]]);
        expect(h.paneShapes.has("t1")).toBe(false);
        expect(h.paneShapes.get("t2")).toEqual(other);
        const after = h.view.render(120);
        expect(dividerColumn(after)).toBe(41);
        expect(stripRows(after)[0]! + 1).not.toBe(strip);
        expect(h.view.selectedThreadId).toBe("t1");
        expect(h.view.focus).toBe("conversation");
      }
    });

    test("a reset press and its swallowed release arm neither a drag nor a selection", () => {
      const board = createBoard();
      open(board, "One", "first", 1_000);
      const saved: PaneShape = { leftColumnPercent: 55, threadsPercent: 45, conversationPercent: 55 };
      const h = harness({
        board,
        paneShapes: new Map([["t1", saved]]),
        initialThreadId: "t1",
        initialFocus: "conversation",
      });
      h.view.render(120);
      mouseClick(h.view, 2, 65);
      mouseClick(h.view, 2, 65);
      expect(dividerColumn(h.view.render(120))).toBe(41);
      // A drag report after the swallowed release must not resize anything.
      h.view.handleInput("\x1b[<32;82;3M");
      expect(dividerColumn(h.view.render(120))).toBe(41);
      expect(h.view.selectedThreadId).toBe("t1");
      expect(h.view.focus).toBe("conversation");
    });

    test("single, distant, slow, right-button, hover-broken, and pane-body clicks never reset", () => {
      const board = createBoard();
      open(board, "One", "first", 1_000);
      open(board, "Two", "second", 2_000);
      const saved: PaneShape = { leftColumnPercent: 55, threadsPercent: 45, conversationPercent: 55 };
      let clock = 1_000;
      const h = harness({
        board,
        paneShapes: new Map([["t1", saved]]),
        initialThreadId: "t1",
        now: () => clock,
      });
      expect(dividerColumn(h.view.render(120))).toBe(65);
      mouseClick(h.view, 2, 65);
      expect(h.savedShapes).toEqual([]);
      expect(dividerColumn(h.view.render(120))).toBe(65);
      // A slow second click past the 500 ms window does not count.
      clock += 501;
      mouseClick(h.view, 2, 65);
      expect(h.savedShapes).toEqual([]);
      // Two top-border clicks two cells apart exceed the one-cell slop.
      mouseClick(h.view, 0, 5);
      mouseClick(h.view, 0, 7);
      expect(h.savedShapes).toEqual([]);
      // Hover motion between the clicks clears the first click.
      clock += 100;
      mouseClick(h.view, 2, 65);
      mouseHover(h.view, 2, 65);
      mouseClick(h.view, 2, 65);
      expect(h.savedShapes).toEqual([]);
      // Right-button presses are not left clicks.
      clock += 100;
      mousePress(h.view, 2, 65, 2);
      mouseRelease(h.view, 2, 65, 2);
      mousePress(h.view, 2, 65, 2);
      mouseRelease(h.view, 2, 65, 2);
      expect(h.savedShapes).toEqual([]);
      // Pane-body clicks never reset the shape.
      clock += 100;
      mouseClick(h.view, 3, 5);
      mouseClick(h.view, 3, 5);
      expect(h.savedShapes).toEqual([]);
      expect(dividerColumn(h.view.render(120))).toBe(65);
      expect(h.paneShapes.get("t1")).toEqual(saved);
    });

    test("interactive strip gauge, sort, and review links keep their click behavior", async () => {
      const sortBoard = createBoard();
      open(sortBoard, "One", "first", 1_000);
      const sortShapes = new Map<string, PaneShape>([
        ["t1", { leftColumnPercent: 55, threadsPercent: 67, conversationPercent: 67 }],
      ]);
      const sort = harness({ board: sortBoard, paneShapes: sortShapes, initialThreadId: "t1" });
      const top = plain(sort.view.render(200)[0]!);
      const sortAt = top.indexOf("sort created");
      expect(sortAt).toBeGreaterThan(0);
      mouseClick(sort.view, 0, sortAt + 2);
      mouseClick(sort.view, 0, sortAt + 2);
      expect(plain(sort.view.render(200)[0]!)).toContain("sort created");
      expect(sort.savedShapes).toEqual([]);
      expect(sort.paneShapes.get("t1")!.leftColumnPercent).toBe(55);

      const reviewBoard = createBoard();
      open(reviewBoard, "One", "first", 1_000);
      const reviewShapes = new Map<string, PaneShape>([
        ["t1", { leftColumnPercent: 55, threadsPercent: 67, conversationPercent: 67 }],
      ]);
      const review = harness({ board: reviewBoard, paneShapes: reviewShapes, initialThreadId: "t1" });
      const reviewLines = review.view.render(120);
      const footerRow = footerTop(reviewLines);
      const reviewText = plain(reviewLines[footerRow]!);
      const reviewAt = reviewText.indexOf("C-r review & close");
      expect(reviewAt).toBeGreaterThan(0);
      mouseClick(review.view, footerRow, reviewAt + 2);
      for (let step = 0; step < 8; step += 1) await Promise.resolve();
      expect(review.sent.some(([, text]) => text === REVIEW_REQUEST)).toBe(true);
      expect(review.savedShapes).toEqual([]);
      expect(review.paneShapes.get("t1")!.leftColumnPercent).toBe(55);

      const gaugeBoard = createBoard();
      open(gaugeBoard, "One", "first", 1_000);
      const gaugeShapes = new Map<string, PaneShape>([
        ["t1", { leftColumnPercent: 55, threadsPercent: 67, conversationPercent: 67 }],
      ]);
      const calls: string[] = [];
      const gauge = harness({
        board: gaugeBoard,
        paneShapes: gaugeShapes,
        initialThreadId: "t1",
        status: () => ({
          cwd: "/tmp/viboard",
          model: "demo-model",
          contextPercent: 42,
          contextTokens: 84_000,
          contextWindow: 200_000,
          compactionPercent: 85,
          speculationPercent: 70,
        }),
        readContextDetail: threadId => {
          calls.push(threadId);
          return new Promise(() => {});
        },
      });
      const gaugeLines = gauge.view.render(120);
      const gaugeDivider = dividerColumn(gaugeLines);
      const gaugeRow = stripRows(gaugeLines).at(-1)! + 1;
      mousePress(gauge.view, gaugeRow, gaugeDivider + 4);
      mouseRelease(gauge.view, gaugeRow, gaugeDivider + 4);
      mousePress(gauge.view, gaugeRow, gaugeDivider + 4);
      mouseRelease(gauge.view, gaugeRow, gaugeDivider + 4);
      expect(calls).toEqual(["t1"]);
      expect(gauge.savedShapes).toEqual([]);
      expect(gauge.paneShapes.get("t1")!.leftColumnPercent).toBe(55);
      expect(dividerColumn(gauge.view.render(120))).toBe(gaugeDivider);
    });
  });

  for (const width of [120, 85]) {
    test(`conversation scrollbar thumb drag reaches the tail and back at ${width} columns`, () => {
      const board = createBoard();
      const id = open(board, "One", "first", 10);
      for (let index = 0; index < 60; index += 1) post(board, id, `line ${index}`, 11 + index);
      const h = harness({ board, initialFocus: "conversation" });
      // The first frame consumes the constructor's tail scroll; Home then pins the top.
      h.view.render(width);
      h.view.handleInput("\x1b[H");
      const top = h.view.render(width);
      expect(rightText(top)).not.toContain("line 59");
      const bar = barColumn(top, "right");
      const cells = barCells(top, "right");
      const lastBody = barRows(cells).at(-1)!;
      expect(cells[0]).toBe("█");
      // The bar owns the pane's last cell, directly against the right frame.
      const firstPaneRow = plain(inner(top)[0]!);
      expect(firstPaneRow[width - 2]).toBe("█");
      expect(firstPaneRow[width - 1]).toBe("│");
      // Press the thumb's first row, drag to the last body row, release.
      h.view.handleInput(`\x1b[<0;${bar};2M`);
      h.view.handleInput(`\x1b[<32;${bar};${lastBody + 2}M`);
      h.view.handleInput(`\x1b[<0;${bar};${lastBody + 2}m`);
      const tail = h.view.render(width);
      expect(rightText(tail)).toContain("line 59");
      expect(barCells(tail, "right")[lastBody]).toBe("█");
      // The tail thumb is the same cell; drag it back to the first body row.
      h.view.handleInput(`\x1b[<0;${bar};${lastBody + 2}M`);
      h.view.handleInput(`\x1b[<32;${bar};2M`);
      h.view.handleInput(`\x1b[<0;${bar};2m`);
      expect(rightText(h.view.render(width))).toBe(rightText(top));
    });
  }

  test("a scrollbar track press pages up without grabbing the thumb", () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    for (let index = 0; index < 60; index += 1) post(board, id, `line ${index}`, 11 + index);
    const h = harness({ board });
    const tail = h.view.render(120);
    expect(rightText(tail)).toContain("line 59");
    const bar = barColumn(tail, "right");
    const cells = barCells(tail, "right");
    const lastBody = barRows(cells).at(-1)!;
    expect(cells[0]).toBe("│");
    h.view.handleInput(`\x1b[<0;${bar};2M`);
    h.view.handleInput(`\x1b[<0;${bar};2m`);
    const paged = rightText(h.view.render(120));
    expect(paged).not.toBe(rightText(tail));
    // No drag was started: a later motion leaves the paged view where it is.
    h.view.handleInput(`\x1b[<32;${bar};${lastBody + 2}M`);
    h.view.handleInput(`\x1b[<0;${bar};${lastBody + 2}m`);
    expect(rightText(h.view.render(120))).toBe(paged);
  });

  test("releasing the thumb stops the drag so later motion does not scroll", () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    for (let index = 0; index < 60; index += 1) post(board, id, `line ${index}`, 11 + index);
    const h = harness({ board, initialFocus: "conversation" });
    h.view.render(120);
    h.view.handleInput("\x1b[H");
    const top = h.view.render(120);
    const bar = barColumn(top, "right");
    const lastBody = barRows(barCells(top, "right")).at(-1)!;
    h.view.handleInput(`\x1b[<0;${bar};2M`);
    h.view.handleInput(`\x1b[<32;${bar};${lastBody + 2}M`);
    h.view.handleInput(`\x1b[<0;${bar};${lastBody + 2}m`);
    const tail = rightText(h.view.render(120));
    expect(tail).toContain("line 59");
    h.view.handleInput(`\x1b[<32;${bar};2M`);
    h.view.handleInput(`\x1b[<0;${bar};2m`);
    expect(rightText(h.view.render(120))).toBe(tail);
  });

  test("wheel over the scrollbar column still scrolls the conversation", () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    for (let index = 0; index < 60; index += 1) post(board, id, `line ${index}`, 11 + index);
    const h = harness({ board });
    const tail = h.view.render(120);
    const bar = barColumn(tail, "right");
    h.view.handleInput(`\x1b[<64;${bar};6M`);
    expect(rightText(h.view.render(120))).not.toBe(rightText(tail));
  });

  test("a card click one cell left of the scrollbar still selects it", () => {
    const board = createBoard();
    for (let index = 1; index <= 14; index += 1) open(board, `T${index}`, `body ${index}`, 1_000 + index);
    const h = harness({ board });
    const lines = h.view.render(120);
    const divider = dividerColumn(lines);
    const titleRow = lines.findIndex(line => plain(line).includes("[t2]"));
    expect(titleRow).toBeGreaterThan(0);
    // The bar cell itself is a scrollbar press, not a card click.
    h.view.handleInput(`\x1b[<0;${divider};${titleRow + 1}M`);
    h.view.handleInput(`\x1b[<0;${divider};${titleRow + 1}m`);
    expect(h.view.selectedThreadId).toBe("t1");
    // One cell left is the card's own last column.
    h.view.handleInput(`\x1b[<0;${divider - 1};${titleRow + 1}M`);
    expect(h.view.selectedThreadId).toBe("t2");
  });

  test("dragging the thread list scrollbar scrolls the list without changing the selection", () => {
    const board = createBoard();
    for (let index = 1; index <= 14; index += 1) open(board, `T${index}`, `body ${index}`, 1_000 + index);
    const h = harness({ board });
    const before = h.view.render(120);
    const bar = barColumn(before, "left");
    const lastBody = barRows(barCells(before, "left")).at(-1)!;
    expect(barCells(before, "left")[0]).toBe("█");
    h.view.handleInput(`\x1b[<0;${bar};2M`);
    h.view.handleInput(`\x1b[<32;${bar};${lastBody + 2}M`);
    h.view.handleInput(`\x1b[<0;${bar};${lastBody + 2}m`);
    const after = h.view.render(120);
    expect(cardIds(after)[0]).not.toBe("t1");
    expect(h.view.selectedThreadId).toBe("t1");
  });

  test("dragging the stream scrollbar scrolls the stream", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    const blocks = Array.from({ length: 24 }, (_, index) => ({
      id: index + 1,
      kind: "text" as const,
      text: `block ${index}`,
    }));
    const h = harness({ board, stream: () => ({ blocks, active: false, updatedAt: undefined }) });
    const tail = h.view.render(120);
    expect(leftText(tail)).toContain("block 23");
    const bar = barColumn(tail, "left");
    const cells = barCells(tail, "left");
    // Stream text stops one cell short: a blank cell separates it from the bar in the pane's last column.
    const divider = dividerColumn(tail);
    const streamRow = plain(inner(tail)[cells.length - 2]!);
    expect(/[│█]/.test(streamRow[divider - 1] ?? "")).toBe(true);
    expect(streamRow[divider - 2]).toBe(" ");
    const rows = lastBarRows(cells);
    const firstBody = rows[0]!;
    const lastBody = rows.at(-1)!;
    expect(cells[lastBody]).toBe("█");
    h.view.handleInput(`\x1b[<0;${bar};${lastBody + 2}M`);
    h.view.handleInput(`\x1b[<32;${bar};${firstBody + 2}M`);
    h.view.handleInput(`\x1b[<0;${bar};${firstBody + 2}m`);
    const top = leftText(h.view.render(120));
    expect(top).toContain("block 0");
    expect(top).not.toContain("block 23");
  });

  test("stream is the last focus stop and advertises its scroll keys", () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: id });
    h.view.render(120);
    expect(h.view.focus).toBe("threads");
    // Appended last: after the three existing stops, not inserted between them.
    for (let step = 0; step < 3; step += 1) h.view.handleInput("\t");
    expect(h.view.focus).toBe("stream");
    const footer = footerText(h.view.render(120));
    for (const hint of ["↑/↓/pg/home/end scroll", "tab pane"]) expect(footer).toContain(hint);
    expect(footer).not.toContain("pgup/pgdn page");
    expect(footer).not.toMatch(/home\/end(?! scroll)/);
    h.view.handleInput("\t");
    expect(h.view.focus).toBe("threads");
    // Shift+Tab from the head reaches the appended tail.
    h.view.handleInput("\x1b[Z");
    expect(h.view.focus).toBe("stream");
  });

  test("arrows, page keys and home/end scroll the focused stream", () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    const blocks = streamBlocks();
    const h = harness({
      board,
      initialThreadId: id,
      initialFocus: "stream",
      stream: () => ({ blocks, active: false, updatedAt: undefined }),
    });
    const tail = streamBodyRows(h.view.render(120)).join("\n");
    expect(tail).toContain("block 23");
    h.view.handleInput("\x1b[A");
    const afterUp = streamBodyRows(h.view.render(120)).join("\n");
    expect(afterUp).not.toBe(tail);
    h.view.handleInput("\x1b[5~");
    const afterPage = streamBodyRows(h.view.render(120)).join("\n");
    expect(afterPage).not.toBe(afterUp);
    h.view.handleInput("\x1b[H");
    const top = leftText(h.view.render(120));
    expect(top).toContain("block 0");
    expect(top).not.toContain("block 23");
    // Paging up at the top clamps; it never wraps.
    h.view.handleInput("\x1b[5~");
    expect(leftText(h.view.render(120))).toContain("block 0");
    h.view.handleInput("\x1b[F");
    const bottom = leftText(h.view.render(120));
    expect(bottom).toContain("block 23");
    expect(bottom).not.toContain("block 0");
    h.view.handleInput("\x1b[6~");
    expect(leftText(h.view.render(120))).toContain("block 23");
  });

  test("a new block leaves a scrolled stream where it is, and End re-arms the tail", () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    const blocks = streamBlocks();
    const h = harness({
      board,
      initialThreadId: id,
      initialFocus: "stream",
      stream: () => ({ blocks, active: false, updatedAt: undefined }),
    });
    h.view.render(120);
    h.view.handleInput("\x1b[5~");
    const held = streamBodyRows(h.view.render(120))
      .map(row => row.slice(0, -1))
      .join("\n");
    expect(held).not.toContain("block 23");
    // The live feed grows under a reader who scrolled away: the window must not move.
    blocks.push({ id: 25, kind: "text", text: "block 24" });
    const after = streamBodyRows(h.view.render(120))
      .map(row => row.slice(0, -1))
      .join("\n");
    expect(after).toBe(held);
    expect(after).not.toContain("block 24");
    h.view.handleInput("\x1b[F");
    expect(leftText(h.view.render(120))).toContain("block 24");
    // Back at the tail, the next block follows without another key.
    blocks.push({ id: 26, kind: "text", text: "block 25" });
    expect(leftText(h.view.render(120))).toContain("block 25");
  });

  test("clicking the stream body focuses it without changing the thread", () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    open(board, "Two", "second", 11);
    const blocks = streamBlocks();
    const h = harness({
      board,
      initialThreadId: id,
      stream: () => ({ blocks, active: false, updatedAt: undefined }),
    });
    const lines = h.view.render(120);
    expect(h.view.focus).toBe("threads");
    const row = lines.findIndex(line => plain(line).includes("block 23"));
    expect(row).toBeGreaterThan(0);
    h.view.handleInput(`\x1b[<0;4;${row + 1}M`);
    expect(h.view.focus).toBe("stream");
    expect(h.view.selectedThreadId).toBe(id);
  });

  test("stream focus lights its own pane boundary instead of Input", () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    const blocks = streamBlocks(1);
    const status = () => ({ cwd: "/tmp/viboard", sessionName: ACCENT_NAME });
    const stream = () => ({ blocks, active: false, updatedAt: undefined });
    const muted = `\x1b[38;5;${FRAME_COLORS.borderMuted!}m`;
    const ramp = /^\x1b\[38;2;[\d;]+m$/;
    const streamFocus = harness({
      board,
      initialThreadId: id,
      initialFocus: "stream",
      theme: frameTheme,
      status,
      stream,
    }).view.render(120);
    const inputFocus = harness({
      board,
      initialThreadId: id,
      initialFocus: "input",
      theme: frameTheme,
      status,
      stream,
    }).view.render(120);
    const row = stripRows(streamFocus)[0]! + 2;
    expect(sgrAt(streamFocus[row]!, 0)).toMatch(ramp);
    expect(sgrAt(inputFocus[row]!, 0)).toBe(muted);
  });

  test("markdown renders, labels stay human, and answers replace raw JSON", () => {
    const board = createBoard();
    const id = open(board, "One", "**bold**\n\n- item\n\n| a | b |\n| --- | --- |\n| 1 | 2 |", 10);
    applyEvent(board, buildReplyEvent(id, 'User answers:\n{"store":"redis"}', 20, { store: "redis" }));
    const text = harness({ board }).view.render(120).join("\n");
    expect(text).toContain("bold");
    expect(text).not.toContain("**bold**");
    expect(text).toContain("item");
    expect(text).toContain("1");
    expect(text).toContain("2");
    expect(text).toContain("Director");
    expect(text).toContain("Operator");
    expect(text).not.toContain("director");
    expect(text).not.toContain("operator");
    expect(text).not.toContain('{"');
    expect(text).toContain("answers:");
    expect(text).toContain("store: redis");
  });

  test("a 60-column render keeps every row inside the width", () => {
    const board = createBoard();
    open(board, "One long thread title that must be clipped somewhere", "first message with **markdown**", 10);
    open(board, "Two", "second", 11);
    const lines = harness({ board }).view.render(60);
    expect(lines).toHaveLength(40);
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(60);
  });

  for (const width of [85, 120]) {
    test(`answered form rows stop before the scrollbar at ${width} columns`, () => {
      const board = createBoard();
      const id = open(board, "One", "first", 10);
      applyEvent(board, buildReplyEvent(id, "answered", 20, { detail: "v".repeat(200) }));
      const rendered = harness({ board }).view.render(width);
      const divider = dividerColumn(rendered);
      const body = inner(rendered).map(plain);
      const start = body.findIndex(row => row.slice(divider + 1, -1).includes("answers:"));
      expect(start).toBeGreaterThan(-1);
      const dataRows = body
        .slice(start + 1)
        .map(row => row.slice(divider + 1, -1))
        .filter(row => row.includes("v"));
      expect(dataRows.length).toBeGreaterThan(2);
      // Every wrapped answer row keeps the blank cell before the bar in the pane's last column.
      for (const cells of dataRows) {
        expect(/[│█]/.test(cells.at(-1) ?? "")).toBe(true);
        expect(cells.at(-2)).toBe(" ");
      }
    });
  }

  test("dispose flushes a pending draft exactly once", () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    const drafts = new Map([[id, "start"]]);
    const h = harness({ board, drafts, initialThreadId: id, initialFocus: "input" });
    h.view.render(120);
    h.view.handleInput("!");
    h.view.flushDraft();
    expect(h.saved).toEqual([[id, "start!"]]);
    h.view.flushDraft();
    h.view.dispose();
    expect(h.saved).toHaveLength(1);
  });

  test("typing writes no draft, even after every timer runs", () => {
    vi.useFakeTimers();
    try {
      const board = createBoard();
      const id = open(board, "One", "first", 10);
      const h = harness({ board, initialThreadId: id, initialFocus: "input" });
      h.view.render(120);
      h.view.handleInput("x");
      vi.advanceTimersByTime(100_000);
      expect(h.saved).toHaveLength(0);
      h.view.flushDraft();
      expect(h.saved).toEqual([[id, "x"]]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("send keeps the page mounted and a later post appears in place", async () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    const { promise: pending, resolve: finish } = Promise.withResolvers<{ ok: true } | { ok: false; error: string }>();
    const h = harness({
      board,
      initialThreadId: id,
      initialFocus: "input",
      sendReply: () => pending,
    });
    h.view.render(120);
    h.view.handleInput("hi");
    h.view.handleInput("\r");
    expect(h.results).toHaveLength(0);
    const during = h.view.render(120);
    expect(during).toHaveLength(40);
    expect(during.join("\n")).toContain("sending…");
    finish({ ok: true });
    await pending;
    await Promise.resolve();
    const after = h.view.render(120);
    expect(h.results).toHaveLength(0);
    expect(h.view.focus).toBe("input");
    expect(h.view.selectedThreadId).toBe(id);
    expect(h.sent).toEqual([[id, "hi"]]);
    expect(h.saved).toContainEqual([id, ""]);
    h.view.handleInput("\r");
    expect(h.sent).toHaveLength(1);
    post(board, id, "a new post", 200);
    const updated = h.view.render(120).join("\n");
    expect(updated).toContain("a new post");
    expect(h.results).toHaveLength(0);
  });

  test("fail a send restores the text and shows the error", async () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    const { promise: pending, resolve: finish } = Promise.withResolvers<{ ok: false; error: string }>();
    const h = harness({
      board,
      initialThreadId: id,
      initialFocus: "input",
      sendReply: () => pending,
    });
    h.view.render(120);
    h.view.handleInput("hi");
    h.view.handleInput("\r");
    finish({ ok: false, error: "viboard: could not deliver the reply (boom); text kept." });
    await pending;
    await Promise.resolve();
    const lines = h.view.render(120);
    expect(rightText(lines)).toContain("boom");
    expect(rightText(lines)).toContain("hi");
    expect(h.saved).toContainEqual([id, "hi"]);
  });

  test("a failed send draws an error notice row in the conversation at every width", async () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    const { promise: pending, resolve: finish } = Promise.withResolvers<{ ok: false; error: string }>();
    const h = harness({
      board,
      initialThreadId: id,
      initialFocus: "input",
      theme: frameTheme,
      sendReply: () => pending,
    });
    h.view.render(120);
    h.view.handleInput("hi");
    h.view.handleInput("\r");
    finish({ ok: false, error: "ViBoard: could not deliver the reply (boom); text kept." });
    await pending;
    await Promise.resolve();
    for (const width of [85, 120, 160]) {
      const lines = h.view.render(width);
      const row = lines.find(line => plain(line).includes("ViBoard: could not deliver"))!;
      expect(row).toBeDefined();
      expect(visibleWidth(row)).toBe(width);
      expect(sgrAt(row, plain(row).indexOf("ViBoard"))).toBe(`\x1b[38;5;${FRAME_COLORS.error}m`);
      const bottom = plain(lines[footerTop(lines)]!);
      expect(bottom).not.toContain("ViBoard");
      expect(bottom).toContain("esc exit");
    }
  });

  test("a long error notice wraps inside the pane without losing text", async () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    const { promise: pending, resolve: finish } = Promise.withResolvers<{ ok: false; error: string }>();
    const h = harness({
      board,
      initialThreadId: id,
      initialFocus: "input",
      theme: frameTheme,
      sendReply: () => pending,
    });
    h.view.render(120);
    h.view.handleInput("hi");
    h.view.handleInput("\r");
    finish({ ok: false, error: `ViBoard: ${"x".repeat(190)}end.` });
    await pending;
    await Promise.resolve();
    const lines = h.view.render(120);
    const text = rightText(lines);
    const first = lines.find(line => plain(line).includes("ⓘ ViBoard:"))!;
    expect(first).toBeDefined();
    expect(visibleWidth(first)).toBe(120);
    expect(sgrAt(first, plain(first).indexOf("ViBoard"))).toBe(`\x1b[38;5;${FRAME_COLORS.error}m`);
    const noticeRows = text.split("\n").filter(row => row.includes("ViBoard:") || /x{2,}|end\./.test(row));
    expect(noticeRows.length).toBeGreaterThan(1);
    const last = noticeRows.at(-1)!;
    expect(last).toContain("end.");
    expect(last).not.toContain("ⓘ");
    expect(text).not.toContain("…");
    for (const row of noticeRows) expect(row).toContain("──");
    const lastLine = lines.find(line => plain(line).includes("end."))!;
    expect(sgrAt(lastLine, plain(lastLine).indexOf("end."))).toBe(`\x1b[38;5;${FRAME_COLORS.error}m`);
  });

  test("a notice belongs to its thread and a switch clears it", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    open(board, "Two", "second", 20);
    const { promise: pending, resolve: finish } = Promise.withResolvers<{ ok: false; error: string }>();
    const h = harness({ board, initialThreadId: t1, initialFocus: "input", sendReply: () => pending });
    h.view.render(120);
    h.view.handleInput("hi");
    h.view.handleInput("\r");
    finish({ ok: false, error: "ViBoard: could not deliver the reply (boom); text kept." });
    await pending;
    await Promise.resolve();
    const lines = h.view.render(120);
    expect(rightText(lines)).toContain("could not deliver");
    // A thread switch clears it; the other thread never showed it.
    const title = lines.findIndex(line => plain(line).includes("[t2] TOPIC Two"));
    h.view.handleInput(`\x1b[<0;4;${title + 1}M`);
    expect(h.view.selectedThreadId).toBe("t2");
    expect(rightText(h.view.render(120))).not.toContain("could not deliver");
    // Back on t1 it stays cleared.
    h.view.handleInput(`\x1b[<0;4;${title - 3}M`);
    expect(h.view.selectedThreadId).toBe(t1);
    expect(rightText(h.view.render(120))).not.toContain("could not deliver");
  });

  test("a successful send clears the previous notice", async () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    let fail = true;
    const h = harness({
      board,
      initialThreadId: id,
      initialFocus: "input",
      sendReply: async () =>
        fail ? { ok: false, error: "ViBoard: could not deliver the reply (boom); text kept." } : { ok: true },
    });
    h.view.render(120);
    h.view.handleInput("hi");
    h.view.handleInput("\r");
    await Promise.resolve();
    await Promise.resolve();
    expect(rightText(h.view.render(120))).toContain("could not deliver");
    fail = false;
    h.view.handleInput("\r");
    await Promise.resolve();
    await Promise.resolve();
    expect(rightText(h.view.render(120))).not.toContain("could not deliver");
  });

  test("a board notice with no thread sits under the empty conversation line", () => {
    const board = createBoard();
    const h = harness({ board });
    h.view.render(120);
    h.view.handleInput("\x06");
    const rows = rightText(h.view.render(120)).split("\n");
    const empty = rows.findIndex(row => row.includes("no open threads"));
    expect(empty).toBeGreaterThanOrEqual(0);
    expect(rows[empty + 1]!.replace("█", "").trim()).toBe("");
    expect(rows[empty + 2]).toContain("no active form in the open threads");
  });

  test("card index maps viewport rows through the scroll offset at the five-row stride", () => {
    expect(cardIndexAt(17, 0)).toBe(3);
    expect(cardIndexAt(17, 4)).toBe(4);
    expect(cardIndexAt(4, 0)).toBe(0);
    expect(cardIndexAt(9, 0)).toBe(1);
    expect(cardIndexAt(0, 10)).toBe(2);
  });

  test("a click on a card's status row selects that card", () => {
    const board = createBoard();
    open(board, "One", "first?", 10);
    open(board, "Two", "second?", 20);
    const h = harness({ board });
    const lines = h.view.render(120);
    const title = lines.findIndex(line => plain(line).includes("[t2] TOPIC Two"));
    expect(title).toBeGreaterThan(0);
    // Title, two summary rows, then the status row: every one of the five heights hits the same card.
    expect(plain(lines[title + 3]!)).toContain("waiting for you");
    h.view.handleInput(`\x1b[<0;4;${title + 3 + 1}M`);
    expect(h.view.selectedThreadId).toBe("t2");
  });

  test("a live thinking level change reaches the next stream strip", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    let level = "low";
    const h = harness({ board, status: () => ({ cwd: "/tmp/viboard", model: "m", thinkingLevel: level }) });
    expect(leftText(h.view.render(120))).toContain("◔ m");
    level = "max";
    expect(leftText(h.view.render(120))).toContain("◉ m");
    level = "bogus";
    const unknown = leftText(h.view.render(120));
    expect(unknown).toContain("m");
    expect(unknown).not.toContain("◉");
  });

  test("the advisor icon follows the facts between renders", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    let advisor = true;
    const h = harness({
      board,
      status: () => ({ cwd: "/tmp/viboard", model: "m", thinkingLevel: "high", advisor }),
    });
    expect(leftText(h.view.render(120))).toContain("◒ m 👁");
    advisor = false;
    const hidden = leftText(h.view.render(120));
    expect(hidden).toContain("◒ m");
    expect(hidden).not.toContain("👁");
  });

  test("a symbol preset change reaches the next stream strip and the frame", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    let preset: "unicode" | "nerd" | "ascii" = "nerd";
    const symbols = () => presetSymbols(preset);
    // A live theme, like the host's module binding after a preset swap builds a new Theme.
    const live = {
      ...fakeTheme({
        has: () => true,
        hex: (color: string) => (color === "borderAccent" ? "#3b82f6" : "#303030"),
      }),
      get symbols() {
        return new ThemeSymbols({ preset });
      },
    } as unknown as Theme;
    const h = harness({
      board,
      theme: live,
      status: () => ({
        cwd: "/tmp/viboard",
        model: "m",
        thinkingLevel: "high",
        advisor: true,
        contextPercent: 42,
        contextTokens: 84_000,
        contextWindow: 200_000,
        compactionPercent: 85,
        speculationPercent: 58,
      }),
    });
    const nerd = h.view.render(160);
    expect(leftText(nerd)).toContain(
      `${presetSymbols("nerd")["thinking.high"].split(" ")[0]} m ${presetSymbols("nerd")["icon.advisor"]}`,
    );
    expect(plain(nerd[0]!).startsWith(presetSymbols("nerd")["boxRound.topLeft"])).toBe(true);
    const stripRow = (rows: readonly string[]): string =>
      rightText(rows).split("\n").find(row => row.includes("42%"))!;
    const promptRow = (rows: readonly string[]): string =>
      rightText(rows).split("\n").find(row => row.includes("Reply to this thread"))!;
    expect(promptRow(nerd)).toContain(presetSymbols("nerd")["nav.cursor"]);
    expect(stripRow(nerd)).toContain(presetSymbols("nerd")["boxRound.horizontal"]);
    expect(stripRow(nerd)).toContain(presetSymbols("nerd")["context.speculation"]);
    expect(stripRow(nerd)).toContain(presetSymbols("nerd")["context.compaction"]);
    expect(stripRow(nerd)).toContain("42%");
    expect(stripRow(nerd)).toContain("200K");
    expect(visibleWidth(inner(nerd)[stripRows(nerd)[0]!]!)).toBe(160);

    preset = "ascii";
    const lines = h.view.render(160);
    expect(promptRow(lines)).toContain(">");
    expect(stripRow(lines)).toContain(presetSymbols("ascii")["boxRound.horizontal"]);
    expect(stripRow(lines)).toContain(presetSymbols("ascii")["context.speculation"]);
    expect(stripRow(lines)).toContain(presetSymbols("ascii")["context.compaction"]);
    expect(leftText(lines)).toContain(
      `${presetSymbols("ascii")["thinking.high"].split(" ")[0]} m ${presetSymbols("ascii")["icon.advisor"]}`,
    );
    // The frame repaints in the ascii family: `+` corners, `-` rules, `|` columns.
    const body = inner(lines);
    const divider = dividerColumn(lines);
    const [strip] = stripRows(lines);
    expect(plain(lines[0]!).startsWith("+")).toBe(true);
    expect(plain(lines.at(-1)!).endsWith("+")).toBe(true);
    expect(plain(body[strip]!)[0]).toBe("+");
    expect(plain(body[strip]!)[divider]).toBe("+");
    expect(plain(body[strip]!).at(-1)).toBe("+");
    // Glow and the junction patch keep the same cells: the cross is flanked by ascii rules, no flood.
    const crossRow = plain(body[strip]!);
    expect(crossRow[divider - 1]).toBe("-");
    expect(crossRow[divider + 1]).toBe("-");
    // The cross-cell hit test still lands on the shared-strip cell under the ascii cross.
    h.view.handleInput(`\x1b[<0;${divider + 1};${strip + 2}M`);
    h.view.handleInput(`\x1b[<32;${divider + 11};${strip + 8}M`);
    h.view.handleInput(`\x1b[<0;${divider + 11};${strip + 8}m`);
    const moved = h.view.render(160);
    const movedDivider = dividerColumn(moved);
    const [movedStrip] = stripRows(moved);
    expect(movedDivider).toBeGreaterThan(divider);
    expect(movedStrip).toBeGreaterThan(strip);
    expect(plain(inner(moved)[movedStrip]!)[movedDivider]).toBe("+");

    preset = "unicode";
    const unicode = h.view.render(160);
    expect(promptRow(unicode)).toContain(presetSymbols("unicode")["nav.cursor"]);
    expect(stripRow(unicode)).toContain(presetSymbols("unicode")["boxRound.horizontal"]);
    expect(stripRow(unicode)).toContain(presetSymbols("unicode")["context.speculation"]);
    expect(stripRow(unicode)).toContain(presetSymbols("unicode")["context.compaction"]);
    expect(stripRow(unicode)).toContain("42%");
    expect(stripRow(unicode)).toContain("200K");
    expect(visibleWidth(inner(unicode)[stripRows(unicode)[0]!]!)).toBe(160);
  });

  test("Input strip gives the whole row to the reading now the name lives on the top border", () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    const status = () => ({
      cwd: "/tmp/viboard",
      sessionName: "Fix context rows",
      contextPercent: 23.7,
      contextTokens: 237_000,
      contextWindow: 1_000_000,
      compactionPercent: 33,
      speculationPercent: 40,
    });
    const render = (width: number): readonly string[] =>
      harness({ board, initialThreadId: id, initialFocus: "input", status }).view.render(width);
    for (const width of [85, 94, 120, 160] as const) {
      const lines = render(width);
      const right = rightText(lines);
      expect(right).not.toContain("Fix context rows");
      const strip = right.split("\n").find(row => row.includes("%"))!;
      expect(strip.startsWith("─")).toBe(true);
      expect(strip).not.toContain("23.7%/1M");
      // No name sharing the row: the 40-cell gauge cap holds from 85 columns up, and the row
      // continues as one unbroken rule run to the frame (no blank cell after the gauge).
      expect(strip.slice(0, 40)).toContain("24%");
      expect(strip.slice(40)).toBe("─".repeat(Math.max(0, strip.length - 40)));
      expect(strip.endsWith("─")).toBe(true);
      expect(visibleWidth(inner(lines)[stripRows(lines)[0]!]!)).toBe(width);
    }
  });

  test("the reading keeps the Input strip at every width and the name never returns to it", () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    const status = () => ({
      cwd: "/tmp/viboard",
      sessionName: "Fix context rows",
      contextPercent: 23.7,
      contextTokens: 237_000,
      contextWindow: 1_000_000,
      compactionPercent: 40,
      speculationPercent: 33,
    });
    const render = (width: number): readonly string[] =>
      harness({ board, initialThreadId: id, initialFocus: "input", status }).view.render(width);
    for (const width of [160, 120, 85, 47]) {
      const right = rightText(render(width));
      expect(right).toContain("%");
      expect(right).not.toContain("Fix context rows");
    }
    for (const width of [85, 94, 120, 160]) {
      const lines = render(width);
      const row = stripRows(lines)[0]!;
      expect(visibleWidth(inner(lines)[row]!)).toBe(width);
    }
  });

  test("the top border carries path, git, then the session name and never a countdown", () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    const status = () => ({
      cwd: "/tmp/viboard",
      sessionName: "Fix context rows",
      contextPercent: 23.7,
      contextTokens: 237_000,
      contextWindow: 1_000_000,
      git: { branch: "main", staged: 0, unstaged: 0, untracked: 0 },
    });
    const render = (width = 120): readonly string[] =>
      harness({
        board,
        initialThreadId: id,
        initialFocus: "input",
        status,
        updateCountdown: () => 599_000,
      }).view.render(width);
    const lines = render();
    const top = plain(lines[0]!);
    expect(top).toContain("📁");
    expect(top).toContain("⑂");
    expect(top).toContain("Fix context rows");
    expect(top.indexOf("📁")).toBeLessThan(top.indexOf("⑂"));
    expect(top.indexOf("⑂")).toBeLessThan(top.indexOf("Fix context rows"));
    expect(top).not.toContain("next update");
    expect(top).not.toContain("09:59");
    // The selected thread's own card carries the countdown instead.
    expect(leftText(lines)).toContain("[t1] 09:59 ");
    // At 85 all three fit; narrower drops git first, then path, and the name goes last.
    expect(plain(render(85)[0]!)).toContain("📁");
    expect(plain(render(85)[0]!)).toContain("⑂");
    expect(plain(render(85)[0]!)).toContain("Fix context rows");
    const dropGit = plain(render(72)[0]!);
    expect(dropGit).not.toContain("⑂");
    expect(dropGit).not.toContain("main");
    expect(dropGit).toContain("📁");
    expect(dropGit).toContain("Fix context rows");
    const dropPath = plain(render(64)[0]!);
    expect(dropPath).toContain("┬");
    expect(dropPath).not.toContain("📁");
    expect(dropPath).toContain("Fix context rows");
    const narrow = plain(render(50)[0]!);
    expect(narrow).not.toContain("⑂");
    expect(narrow).not.toContain("main");
    expect(narrow).not.toContain("📁");
    expect(narrow).toContain("Fix context rows");
    // A path too long for the right segment drops whole too, leaving the split in place.
    const longPath = plain(
      harness({
        board,
        initialThreadId: id,
        status: () => ({ ...status(), cwd: "/home/siv/src/a-rather-long-workspace-name/omp-viboard" }),
      }).view.render(60)[0]!,
    );
    expect(longPath).toContain("┬");
    expect(longPath).not.toContain("📁");
    expect(longPath).toContain("Fix context rows");
    expect(render().join("\n")).not.toContain("next update");
  });

  test("each armed thread card shows its own mm:ss, rounded up and capped", () => {
    const board = createBoard();
    const first = open(board, "One", "first", 10);
    const second = open(board, "Two", "second", 20);
    const third = open(board, "Three", "third", 30);
    const delays: Record<string, number> = { [first]: 599_000, [second]: 1, [third]: 6_000_000 };
    const lines = harness({
      board,
      initialThreadId: first,
      updateCountdown: id => delays[id],
    }).view.render(120);
    const cards = leftText(lines);
    expect(cards).toContain("[t1] 09:59 ");
    expect(cards).toContain("[t2] 00:01 ");
    expect(cards).toContain("[t3] 99:59 ");
    expect(cards).not.toContain("next update");
  });

  test("an unarmed thread card draws no countdown", () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    const lines = harness({
      board,
      initialThreadId: id,
      updateCountdown: () => undefined,
    }).view.render(120);
    const cards = leftText(lines).split("\n");
    expect(cards.some(line => line.includes("[t1] TOPIC One"))).toBe(true);
    expect(cards.join("\n")).not.toContain("09:59");
  });

  test("a parked Worker mirror counts its remaining TTL down in the same slot", () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    const mirror: Thread = {
      id: "0-Explore",
      title: "Audit the auth flow",
      status: "open",
      createdAt: 5_000,
      messages: [{ author: "operator", text: "Audit", at: 5_000, label: "Director" }],
      kind: "irc",
      agentId: "0-Explore",
      agentName: "Explore",
    };
    const parked = harness({
      board,
      ircThreads: () => [mirror],
      initialThreadId: id,
      updateCountdown: threadId => (threadId === "0-Explore" ? 120_000 : undefined),
    }).view.render(160);
    const cards = leftText(parked).split("\n");
    const title = cards.findIndex(line => line.includes("[0-Explore]"));
    expect(cards[title]).toContain("[0-Explore] 02:00 WORKER Explore");
    // The countdown rides the title only; the mirror's own status row is still drawn under it.
    expect(cards[title + 3]).toContain("idle");
    // A running mirror has no TTL, so the seam answers undefined and the card draws no countdown.
    const running = harness({
      board,
      ircThreads: () => [mirror],
      initialThreadId: id,
      updateCountdown: () => undefined,
    }).view.render(160);
    const runningTitle = leftText(running)
      .split("\n")
      .find(line => line.includes("[0-Explore]"))!;
    expect(runningTitle).toContain("[0-Explore] WORKER Explore");
    expect(runningTitle).not.toContain("02:00");
  });

  test("an off or absent context leaves the Input strip a pure rule run", () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    const input = (status: BoardStatusFacts, contextLine: "embedded" | "off"): string => {
      const lines = harness({
        board,
        initialThreadId: id,
        initialFocus: "input",
        status: () => status,
        statusSettings: { ...DEFAULT_STATUS_SETTINGS, contextLine },
      }).view.render(120);
      const divider = dividerColumn(lines);
      return plain(inner(lines)[stripRows(lines)[0]!]!).slice(divider + 1, -1);
    };
    const off = input(
      { cwd: "/tmp/viboard", sessionName: "Fix context rows", contextPercent: 42, contextWindow: 200_000 },
      "off",
    );
    expect(off).not.toContain("42%");
    expect(off).toMatch(/^[─ ]+$/);
    const noReading = input({ cwd: "/tmp/viboard", sessionName: "Fix context rows" }, "embedded");
    expect(noReading).toMatch(/^[─ ]+$/);
    const neither = input({ cwd: "/tmp/viboard" }, "embedded");
    expect(neither).not.toContain("%");
    expect(plain(neither)).toMatch(/^[─ ]+$/);
    // The name moved to the top border, which keeps it whatever the reading does.
    const lines = harness({
      board,
      initialThreadId: id,
      initialFocus: "input",
      status: () => ({ cwd: "/tmp/viboard", sessionName: "Fix context rows" }),
      statusSettings: { ...DEFAULT_STATUS_SETTINGS, contextLine: "off" },
    }).view.render(120);
    expect(plain(lines[0]!)).toContain("Fix context rows");
  });

  test("input context follows the configured form and disappears at off", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    const facts = () => ({
      cwd: "/tmp/viboard",
      contextPercent: 42,
      contextWindow: 200_000,
      contextTokens: 84_000,
    });
    const input = (contextLine: "embedded" | "percentage" | "off"): string =>
      rightText(
        harness({
          board,
          status: facts,
          statusSettings: { ...DEFAULT_STATUS_SETTINGS, contextLine },
        }).view.render(120),
      );
    expect(input("embedded")).toContain("42%");
    expect(input("embedded")).toContain("200K");
    expect(input("embedded")).toContain("❯");
    expect(input("percentage")).toContain(presetSymbols("unicode")["boxRound.horizontal"]);
    expect(input("percentage")).not.toContain("42%");
    expect(input("percentage")).not.toContain("200K");
    expect(input("off")).toContain("❯");
    expect(input("off")).not.toContain("42%");
  });

  test("the prompt line starts with the pip regardless of context facts", () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    const long = "x".repeat(200);
    const firstInputRow = (withContext: boolean): string => {
      const lines = harness({
        board,
        initialThreadId: id,
        initialFocus: "input",
        drafts: new Map([[id, long]]),
        status: () =>
          withContext
            ? { cwd: "/tmp/viboard", contextPercent: 42, contextWindow: 200_000, contextTokens: 84_000 }
            : { cwd: "/tmp/viboard" },
      }).view.render(120);
      const divider = dividerColumn(lines);
      return inner(lines)
        .map(line => plain(line).slice(divider + 1, -1))
        .find(row => row.includes("❯"))!;
    };
    const bare = firstInputRow(false);
    const withContext = firstInputRow(true);
    expect(bare.startsWith(" ❯ x")).toBe(true);
    expect(withContext.startsWith(" ❯ x")).toBe(true);
    expect(withContext).not.toContain("42%");
    expect(bare.match(/x/g)!.length).toBe(withContext.match(/x/g)!.length);
    expect(visibleWidth(bare)).toBe(visibleWidth(withContext));
  });

  test("the input cursor stays visible at the start of the composer line", () => {
    const board = createBoard();
    create(board, "Fresh", 10);
    const h = harness({
      board,
      initialThreadId: "t1",
      initialFocus: "input",
      drafts: new Map([["t1", "hello"]]),
    });
    h.view.render(120);
    h.view.handleInput("\x1b[H");
    const divider = dividerColumn(h.view.render(120));
    const composerRow = (): string =>
      inner(h.view.render(120)).find(line => plain(line).slice(divider + 1, -1).includes("❯ hello"))!;
    // The host editor's block caret reverses the cell under it: the first letter after the pip.
    expect(composerRow()).toMatch(/❯ .*?\x1b\[7mh/);
  });

  test("open forms never leak markup into the Conversation pane", () => {
    const topic = createBoard();
    const topicId = open(topic, "Topic", "question", 10, FORM_HTML);
    const topicView = harness({ board: topic, initialThreadId: topicId, initialFocus: "threads" }).view.render(120);
    const plan = createBoard();
    const planId = open(plan, "Plan", "plan it", 10);
    applyEvent(plan, buildProposeEvent(planId, "local://auth-plan.md", "body", planChoiceHtml(), 20));
    const planView = harness({ board: plan, initialThreadId: planId, initialFocus: "threads" }).view.render(120);
    const both = createBoard();
    const bothId = open(
      both,
      "Both",
      '<form><label><input name="a"> A</label></form>Plain question',
      10,
      '<form><label><input name="a"> A</label></form>',
    );
    const bothView = harness({ board: both, initialThreadId: bothId, initialFocus: "threads" }).view.render(120);
    const fragment = createBoard();
    const fragmentId = open(
      fragment,
      "Fragment",
      'Question <label>Pick</label><input name="a"><option>x</option>',
      10,
      FORM_HTML,
    );
    const fragmentView = harness({ board: fragment, initialThreadId: fragmentId, initialFocus: "threads" }).view.render(120);
    for (const lines of [topicView, planView, bothView, fragmentView]) {
      const conversation = rightText(lines);
      for (const markup of ["<form", "<label", "<input", "<option", "</"]) {
        expect(conversation).not.toContain(markup);
      }
    }
  });

  test("rejected form markup is removed unless it is fenced prose", () => {
    const cases = [
      ["unclosed", 'Intro <form><label>Pick</label><input name="a">'],
      ["no-name", '<form><label>Pick</label><input></form>'],
      ["oversized", `<form><label>Pick</label><input name="a">${"x".repeat(MAX_HTML)}</form>`],
    ] as const;
    for (const [name, text] of cases) {
      const board = createBoard();
      const id = open(board, name, text, 10);
      const conversation = rightText(harness({ board, initialThreadId: id, rows: 80 }).view.render(120));
      for (const tag of ["<form", "<label", "<input", "</"]) expect(conversation).not.toContain(tag);
    }
    const operator = createBoard();
    const operatorId = open(operator, "One", "first", 10);
    applyEvent(operator, buildReplyEvent(operatorId, "<label>Operator pick</label>", 20));
    const operatorConversation = rightText(
      harness({ board: operator, initialThreadId: operatorId, rows: 40 }).view.render(120),
    );
    expect(operatorConversation).not.toContain("<label");
    expect(operatorConversation).toContain("Operator pick");
    const fenced = createBoard();
    const fencedId = open(fenced, "Code", 'Example:\n```html\n<form><input name="a"></form>\n```', 10);
    const fencedLines = harness({ board: fenced, initialThreadId: fencedId, rows: 40 }).view.render(120);
    const fencedConversation = rightText(fencedLines);
    expect(fencedConversation).toContain("form");
    expect(fencedConversation).toContain("input");
    expect(leftText(fencedLines)).not.toContain("● ask form");
  });

  test("the stream keeps its newest row in a one-row pane across resize", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const stream = () => ({
      blocks: [{ id: 1, kind: "text" as const, text: "first line\nlast line" }],
      active: true,
      updatedAt: 1,
    });
    const h = harness({ board, rows: 20, stream, initialThreadId: "t1" });
    expect(leftText(h.view.render(120))).toContain("first line");
    h.setRows(4);
    expect(leftText(h.view.render(120))).toContain("last line");
    h.setRows(20);
    expect(leftText(h.view.render(120))).toContain("last line");
  });

  test("a streaming turn with no blocks still says no output yet", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const h = harness({
      board,
      rows: 4,
      initialThreadId: "t1",
      stream: () => ({ blocks: [], active: true, updatedAt: 1 }),
    });
    expect(leftText(h.view.render(120))).toContain("no output yet");
  });

  test("the empty composer draws its caret on the first text cell", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const h = harness({ board, rows: 20, initialThreadId: "t1", initialFocus: "input" });
    const composer = (): string => h.view.render(120).find(line => plain(line).includes("❯"))!;
    expect(plain(composer())).toContain("❯ ▏");
  });

  test("ctr-u requests an update from the selected board thread and names the hint", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 1_000);
    const updates: string[] = [];
    const h = harness({
      board,
      rows: 30,
      initialThreadId: t1,
      initialFocus: "input",
      requestUpdate: id => updates.push(id),
    });
    const hintLines = h.view.render(200);
    expect(plain(hintLines[footerTop(hintLines)]!)).toContain("C-u request update");
    h.view.handleInput("\x15");
    expect(updates).toEqual([t1]);
  });

  test("ctr-u stays inert on a Worker mirror and its hint is absent", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const irc: Thread[] = [
      {
        id: "0-Explore",
        title: "Explore #1",
        status: "open",
        createdAt: 5_000,
        messages: [{ author: "operator", text: "Audit", at: 5_000, label: "Director" }],
        kind: "irc",
        agentId: "0-Explore",
        agentName: "Explore",
      },
    ];
    const updates: string[] = [];
    const h = harness({
      board,
      ircThreads: () => irc,
      initialThreadId: "0-Explore",
      initialFocus: "input",
      requestUpdate: id => updates.push(id),
    });
    expect(plain(h.view.render(120).at(-1)!)).not.toContain("C-u request update");
    const ircCard = leftText(h.view.render(120))
      .split("\n")
      .find(line => line.includes("0-Explore"))!;
    expect(ircCard).toContain("WORKER Explore ");
    h.view.handleInput("\x15");
    expect(updates).toEqual([]);
  });

  test("ctrl-t toggles the selected thread's countdown and names the hint", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 1_000);
    const toggles: string[] = [];
    const h = harness({
      board,
      rows: 30,
      initialThreadId: t1,
      initialFocus: "input",
      updateCountdown: id => (board.threads.get(id)?.deadlineMuted ? undefined : 90_000),
      toggleDeadlines: id => {
        toggles.push(id);
        const thread = board.threads.get(id)!;
        if (thread.deadlineMuted) delete thread.deadlineMuted;
        else thread.deadlineMuted = true;
        return thread.deadlineMuted === true;
      },
    });
    const before = h.view.render(200);
    expect(leftText(before)).toContain("[t1] 01:30 ");
    expect(plain(before[footerTop(before)]!)).toContain("C-t mute timer");
    h.view.handleInput("\x14");
    expect(toggles).toEqual([t1]);
    const muted = h.view.render(200);
    expect(leftText(muted)).not.toContain("01:30");
    expect(rightText(muted)).toContain("ViBoard: update countdown off for t1.");
    expect(plain(muted[footerTop(muted)]!)).toContain("C-t unmute timer");
    h.view.handleInput("\x14");
    const unmuted = h.view.render(200);
    expect(leftText(unmuted)).toContain("[t1] 01:30 ");
    expect(rightText(unmuted)).toContain("ViBoard: update countdown on for t1.");
    expect(plain(unmuted[footerTop(unmuted)]!)).toContain("C-t mute timer");
  });

  test("ctrl-t stays inert on a Worker mirror and its hint is absent", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const irc: Thread[] = [
      {
        id: "0-Explore",
        title: "Explore #1",
        status: "open",
        createdAt: 5_000,
        messages: [{ author: "operator", text: "Audit", at: 5_000, label: "Director" }],
        kind: "irc",
        agentId: "0-Explore",
        agentName: "Explore",
      },
    ];
    const toggles: string[] = [];
    const h = harness({
      board,
      ircThreads: () => irc,
      initialThreadId: "0-Explore",
      initialFocus: "input",
      toggleDeadlines: id => {
        toggles.push(id);
        return true;
      },
    });
    expect(plain(h.view.render(120).at(-1)!)).not.toContain("C-t");
    h.view.handleInput("\x14");
    const after = h.view.render(120);
    expect(toggles).toEqual([]);
    expect(rightText(after)).not.toContain("update countdown");
  });

  test("ctrl-t is offered for oversight and plan threads", () => {
    const board = createBoard();
    applyEvent(board, buildCreateEvent(board, "General", 10, undefined, true));
    applyEvent(
      board,
      buildOpenEvent(board, "Auth", "plan it", undefined, 20, { path: "local://auth-plan.md" }),
    );
    const toggles: string[] = [];
    const toggleDeadlines = (id: string): boolean => {
      toggles.push(id);
      return true;
    };
    for (const id of ["t1", "t2"]) {
      const h = harness({ board, initialThreadId: id, initialFocus: "input", toggleDeadlines });
      const lines = h.view.render(200);
      expect(plain(lines[footerTop(lines)]!)).toContain("C-t mute timer");
      h.view.handleInput("\x14");
      expect(toggles.at(-1)).toBe(id);
    }
  });

  test("a mirror's facts override model and context but never its session identity", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const irc: Thread[] = [
      {
        id: "0-Explore",
        title: "Explore #1",
        status: "open",
        createdAt: 5_000,
        messages: [{ author: "operator", text: "Audit", at: 5_000, label: "Director" }],
        kind: "irc",
        agentId: "0-Explore",
        agentName: "Explore",
      },
    ];
    const facts: BoardStatusFacts = {
      cwd: "/worker",
      model: "worker-model",
      thinkingLevel: "low",
      contextPercent: 12,
      contextTokens: 1_200,
      contextWindow: 10_000,
      sessionName: "Worker session",
      git: { branch: "worker", staged: 0, unstaged: 0, untracked: 0 },
    };
    const h = harness({
      board,
      ircThreads: () => irc,
      initialThreadId: "0-Explore",
      initialFocus: "input",
      factsForThread: id => (id === "0-Explore" ? facts : undefined),
      status: () => ({
        cwd: "/tmp/session",
        model: "session-model",
        thinkingLevel: "high",
        contextPercent: 80,
        contextTokens: 8_000,
        contextWindow: 10_000,
        sessionName: "Main session",
        git: { branch: "main", staged: 0, unstaged: 0, untracked: 0 },
      }),
    });
    const lines = h.view.render(160);
    // The worker's own glyph leads its model on the very first frame.
    expect(leftText(lines)).toContain("◔ worker-model");
    expect(leftText(lines)).not.toContain("◒");
    expect(leftText(lines)).not.toContain("session-model");
    expect(rightText(lines)).toContain("12%");
    expect(rightText(lines)).not.toContain("80%");
    // Session identity stays the director's, and the name rides the top border.
    expect(plain(lines[0]!)).toContain("Main session");
    expect(plain(lines[0]!)).not.toContain("Worker session");
    const top = plain(lines[0]!);
    expect(top).toContain("/tmp/session");
    expect(top).toContain("main");
    expect(top).not.toContain("/worker");
    expect(top).not.toContain("worker");
  });

  test("the stream strip's model and glyph follow the selected thread and back", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const irc: Thread[] = [
      {
        id: "0-Explore",
        title: "Explore #1",
        status: "open",
        createdAt: 5_000,
        messages: [{ author: "operator", text: "Audit", at: 5_000, label: "Director" }],
        kind: "irc",
        agentId: "0-Explore",
        agentName: "Explore",
      },
    ];
    const worker: BoardStatusFacts = { cwd: "/worker", model: "worker-model", thinkingLevel: "low" };
    const h = harness({
      board,
      ircThreads: () => irc,
      factsForThread: id => (id === "0-Explore" ? worker : undefined),
      status: () => ({ cwd: "/tmp/session", model: "session-model", thinkingLevel: "high" }),
    });
    const director = leftText(h.view.render(120));
    expect(director).toContain("◒ session-model");
    expect(director).not.toContain("worker-model");
    h.view.handleInput("\x1b[B");
    expect(h.view.selectedThreadId).toBe("0-Explore");
    const mirror = leftText(h.view.render(120));
    expect(mirror).toContain("◔ worker-model");
    expect(mirror).not.toContain("session-model");
    h.view.handleInput("\x1b[A");
    expect(h.view.selectedThreadId).toBe("t1");
    const back = leftText(h.view.render(120));
    expect(back).toContain("◒ session-model");
    expect(back).not.toContain("worker-model");
  });

  test("a Worker mirror with no facts shows no session model or glyph", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const irc: Thread[] = [
      {
        id: "0-Explore",
        title: "Explore #1",
        status: "open",
        createdAt: 5_000,
        messages: [{ author: "operator", text: "Audit", at: 5_000, label: "Director" }],
        kind: "irc",
        agentId: "0-Explore",
        agentName: "Explore",
      },
    ];
    const h = harness({
      board,
      ircThreads: () => irc,
      initialThreadId: "0-Explore",
      status: () => ({
        cwd: "/tmp/viboard",
        model: "session-model",
        thinkingLevel: "high",
        contextPercent: 80,
        contextWindow: 200_000,
        sessionName: "Main session",
      }),
    });
    const lines = h.view.render(120);
    // The dead handle's worker must not impersonate the director.
    expect(leftText(lines)).not.toContain("session-model");
    expect(leftText(lines)).not.toContain("◒");
    expect(rightText(lines)).not.toContain("80%");
    // Identity facts stay the session's own; the name rides the top border.
    expect(plain(lines[0]!)).toContain("Main session");
    expect(plain(lines[0]!)).toContain("/tmp/viboard");
  });

  test("the form's Other row focuses its own editor", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, FORM_HTML);
    const h = harness({ board, rows: 63, initialThreadId: t1, initialFocus: "input" });
    h.view.render(120);
    tabToForm(h.view);
    // SQLite, Postgres, then the automatic Other row and its editor.
    h.view.handleInput("\x1b[B");
    h.view.handleInput("\x1b[B");
    expect(plain(h.view.render(120).join("\n"))).toContain("Other");
    const caret = h.view.render(120).find(line => plain(line).includes("▏"))!;
    expect(caret).toBeDefined();
    h.view.handleInput("x");
    expect(plain(h.view.render(120).join("\n"))).toContain("x");
  });

  test("submitting a decision hides the review form on the same frame and restores it on failure", async () => {
    const board = createBoard();
    const opened = buildOpenEvent(board, "Plan", "plan it", undefined, 10, { path: "local://auth-plan.md" });
    applyEvent(board, opened);
    const t1 = opened.id;
    const html = planChoiceHtml();
    applyEvent(board, buildProposeEvent(t1, "local://auth-plan.md", "body", html, 20));
    const deferred = Promise.withResolvers<{ ok: true } | { ok: false; error: string }>();
    let run: CompactRun | undefined = { initiator: "board", phase: "running", startedAt: Date.now() };
    const h = harness({
      board,
      rows: 63,
      initialThreadId: t1,
      initialFocus: "input",
      compactRun: () => run,
      sendForm: () => deferred.promise,
    });
    h.view.render(120);
    tabToForm(h.view);
    clickText(h.view, "Refine the plan");
    clickText(h.view, "Submit");
    const hidden = h.view.render(120);
    expect(rightText(hidden)).not.toContain("Refine the plan");
    expect(leftText(hidden)).toContain("body");
    expect(footerText(hidden)).toContain("Compacting...");
    // The extension clears the run before the submit settles; the form then comes back.
    run = undefined;
    deferred.resolve({ ok: false, error: "compaction exploded" });
    await Promise.resolve();
    await Promise.resolve();
    const restored = h.view.render(120);
    expect(rightText(restored)).toContain("Refine the plan");
    // The failure is a notice row in the thread's conversation, not the bottom border.
    expect(rightText(restored)).toContain("compaction exploded");
    expect(footerText(restored)).not.toContain("compaction exploded");
  });

  test("a slow compaction covers Input only after the reveal and swallows keys", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 1);
    let run: CompactRun | undefined = {
      initiator: "board",
      phase: "running",
      startedAt: Date.now(),
      map: compactMapFixture(),
    };
    const h = harness({ board, initialThreadId: t1, initialFocus: "input", compactRun: () => run });
    h.view.render(120);
    h.view.handleInput("draft");
    expect(composerText(h.view.render(120))).toBe("draft");
    // Before the reveal the composer is on screen and accepts input (the pure test pins the 150 ms edge).
    expect(rightText(h.view.render(120))).not.toContain("Compacting context");
    h.view.handleInput("!");
    expect(composerText(h.view.render(120))).toBe("draft!");
    // Past the reveal the overlay covers the pane: keys, paste and Input clicks are swallowed.
    run = { initiator: "board", phase: "running", startedAt: Date.now() - 500, map: compactMapFixture() };
    const covered = h.view.render(120);
    expect(rightText(covered)).toContain("Compacting context");
    expect(rightText(covered)).not.toContain("Reply to this thread");
    h.view.handleInput("x");
    h.view.handleInput("\x1b[200~pasted\x1b[201~");
    // Clearing the run returns the same draft, focus and caret: nothing reached the covered composer.
    run = undefined;
    const restored = h.view.render(120);
    expect(composerText(restored)).toBe("draft!");
    expect(plain(restored.join("\n"))).toContain("▏");
    expect(h.view.focus).toBe("input");
  });

  test("the compaction overlay never moves the panes", () => {
    for (const width of [40, 60, 80, 85, 120]) {
      const board = createBoard();
      const t1 = open(board, "One", "first", 10);
      let run: CompactRun | undefined;
      const h = harness({ board, initialThreadId: t1, initialFocus: "input", compactRun: () => run });
      const idle = h.view.render(width);
      run = { initiator: "board", phase: "running", startedAt: Date.now() - 500, map: compactMapFixture() };
      const covered = h.view.render(width);
      run = undefined;
      const restored = h.view.render(width);
      expect(covered.length).toBe(idle.length);
      expect(dividerColumn(covered)).toBe(dividerColumn(idle));
      expect(dividerColumn(restored)).toBe(dividerColumn(idle));
      expect(covered.every(line => visibleWidth(line) === width)).toBe(true);
    }
  });

  test("a failed run paints the error and the composer returns when it clears", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    let run: CompactRun | undefined = {
      initiator: "board",
      phase: "failed",
      startedAt: Date.now() - 500,
      finishedAt: Date.now(),
      beforeTokens: 182_400,
      error: "Nothing to compact\nmore detail",
    };
    const h = harness({ board, initialThreadId: t1, initialFocus: "input", compactRun: () => run });
    const failed = h.view.render(120);
    expect(rightText(failed)).toContain("compaction failed");
    expect(rightText(failed)).toContain("Nothing to compact");
    expect(rightText(failed)).not.toContain("more detail");
    expect(rightText(failed)).not.toContain("Reply to this thread");
    run = undefined;
    expect(rightText(h.view.render(120))).toContain("Reply to this thread");
  });

  test("the settled map erases the committed dropped cells and holds the after arrangement", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    // A theme that marks the host's strong style, the sweep's leading cell.
    const theme = fakeTheme({
      style: (tokens: string | undefined, text: string) => (tokens?.includes("strong") ? `[${text}]` : text),
    });
    let run: CompactRun | undefined = {
      initiator: "board",
      phase: "done",
      startedAt: Date.now() - 1_000,
      finishedAt: Date.now(),
      map: compactMapFixture(),
      beforeTokens: 5_000,
      afterTokens: 2_000,
    };
    const h = harness({ board, initialThreadId: t1, initialFocus: "input", compactRun: () => run, theme });
    const duringFrame = h.view.render(120);
    const during = rightText(duringFrame);
    expect(during).toContain("Compacting context");
    expect(compactKeyRows(duringFrame).join("\n")).toContain("System");
    expect(during).not.toContain("compacted · 5k → 2k tokens");
    // The leading removed cell flashes strong; the scan band is off during the sweep.
    expect((during.match(/\[/g) ?? []).length).toBe(1);
    // Reduced motion paints the plain snapshot at once, never the result text.
    const reduced = harness({
      board,
      initialThreadId: t1,
      initialFocus: "input",
      compactRun: () => run,
      theme,
      shimmer: () => undefined,
    });
    const reducedFrame = reduced.view.render(120);
    const reducedDuring = rightText(reducedFrame);
    expect(reducedDuring).toContain("Compacting context");
    expect(compactKeyRows(reducedFrame).join("\n")).toContain("System");
    expect(reducedDuring).not.toContain("compacted · 5k → 2k tokens");
    // Past the sweep the map holds through the landing, clipped to the committed after so no
    // removed cell pops back; the thread row carries the result.
    run = { ...run, finishedAt: Date.now() - COMPACT_DELETE_MS - 1 };
    const landed = h.view.render(120);
    const settled = rightText(landed);
    expect(settled).toContain("Compacting context");
    expect(compactKeyRows(landed).join("\n")).toContain("System");
    expect(settled).not.toContain("compacted · 5k → 2k tokens");
    expect(settled).toContain("2k of 10k");
    // The landing is the post-commit arrangement: the same grid as a map already clipped to after,
    // with no scan band left moving over it.
    const clippedMap: CompactMap = {
      ...compactMapFixture(),
      used: 2_000,
      free: 7_000,
      segments: [
        { id: "system-prompt", label: "System Prompt", tokens: 1_000 },
        { id: "assistant-messages", label: "Assistant Messages", tokens: 1_000 },
      ],
    };
    const reference = harness({
      board,
      initialThreadId: t1,
      initialFocus: "input",
      compactRun: () => ({ initiator: "board", phase: "running", startedAt: Date.now() - 1_000, map: clippedMap }),
    });
    expect(compactMapRows(landed).map(plain)).toEqual(compactMapRows(reference.view.render(120)).map(plain));
    // Reduced motion lands on the same arrangement, statically.
    const reducedLanded = reduced.view.render(120);
    expect(rightText(reducedLanded)).toContain("Compacting context");
    expect(rightText(reducedLanded)).not.toContain("compacted · 5k → 2k tokens");
    expect(compactMapRows(reducedLanded).map(plain)).toEqual(compactMapRows(landed).map(plain));
  });

  test("the map shimmers the summarized categories while the window is live", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    // A theme that marks the host's strong style; the moving band uses the real shimmer text.
    const theme = fakeTheme({
      style: (tokens: string | undefined, text: string) => (tokens?.includes("strong") ? `[${text}]` : text),
    });
    const base: CompactRun = {
      initiator: "board",
      phase: "running",
      startedAt: Date.now() - 500,
      map: compactMapFixture(),
    };
    let current: CompactRun = base;
    const h = harness({ board, initialThreadId: t1, initialFocus: "input", compactRun: () => current, theme });
    const marked = (lines: readonly string[]): number => (rightText(lines).match(/\[/g) ?? []).length;
    // Without the window only the 3-cell scan band is strong.
    expect(marked(h.view.render(120))).toBe(COMPACT_SCAN_CELLS);
    current = { ...base, summarizing: ["assistant-messages"] };
    const shimmered = marked(h.view.render(120));
    expect(shimmered).toBeGreaterThan(COMPACT_SCAN_CELLS);
    // Reduced motion keeps the summarized cells marked, statically.
    const reduced = harness({
      board,
      initialThreadId: t1,
      initialFocus: "input",
      compactRun: () => current,
      theme,
      shimmer: () => undefined,
    });
    const staticCount = marked(reduced.view.render(120));
    expect(staticCount).toBeGreaterThan(COMPACT_SCAN_CELLS);
    expect(staticCount).toBeGreaterThanOrEqual(shimmered);
    // The commit clears the window: the map falls back to the scan band.
    current = base;
    expect(marked(h.view.render(120))).toBe(COMPACT_SCAN_CELLS);
  });

  test("free map bins never animate while used bins carry the scan and shimmer", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const now = 1_000_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      // Brackets every glyph painted through theme.style, leaving fg (the free filler) bare.
      const theme = fakeTheme({ style: (_tokens, text) => `[${text}]` });
      let run: CompactRun = {
        initiator: "board",
        phase: "running",
        startedAt: now - 500,
        map: compactCategoryMap(),
      };
      const h = harness({ board, initialThreadId: t1, initialFocus: "input", compactRun: () => run, theme });
      const base = h.view.render(120);
      const gridCells = usedMapCells(base) + freeMapCells(base);
      expect(gridCells).toBeGreaterThan(COMPACT_SCAN_CELLS);
      expect(freeMapCells(base)).toBeGreaterThan(0);
      expect(freeGlyphStyled(base)).toBe(false);
      expect(compactMapRows(base).join("")).toMatch(/\[[⛁⛃]\]/);
      // Where the unconfined scan index would sit on the free tail, used cells still carry the
      // band and no free glyph is styled.
      for (const step of [gridCells - COMPACT_SCAN_CELLS, gridCells - 1, COMPACT_SCAN_CELLS]) {
        run = { ...run, startedAt: now - step * COMPACT_SCAN_STEP_MS };
        const frame = h.view.render(120);
        expect(freeGlyphStyled(frame)).toBe(false);
        expect(compactMapRows(frame).join("")).toMatch(/\[[⛁⛃]\]/);
      }
      // A summarize set naming free never shimmers the free bins.
      run = { ...run, startedAt: now - 500, summarizing: ["free", "assistant-messages"] };
      const shimmered = h.view.render(120);
      expect(freeGlyphStyled(shimmered)).toBe(false);
      expect(compactMapRows(shimmered).join("")).toMatch(/\[[⛁⛃]\]/);
      // The cascade reveal leaves free bins as static free glyphs.
      run = { ...run, startedAt: now - 160, summarizing: undefined };
      const cascaded = h.view.render(120);
      expect(freeGlyphStyled(cascaded)).toBe(false);
      expect(plain(cascaded.join("\n"))).toContain("⛶");
    } finally {
      clock.mockRestore();
    }
  });

  test("free map bins stay static through the delete sweep and landing", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const now = 1_000_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      const theme = fakeTheme({ style: (_tokens, text) => `[${text}]` });
      let run: CompactRun = {
        initiator: "board",
        phase: "settling",
        startedAt: now - 5_000,
        finishedAt: now,
        deleteStartedAt: now - COMPACT_DELETE_MS / 2,
        map: compactCategoryMap(),
        beforeTokens: 55_000,
        afterTokens: 20_000,
      };
      const h = harness({ board, initialThreadId: t1, initialFocus: "input", compactRun: () => run, theme });
      const erasing = h.view.render(120);
      expect(freeMapCells(erasing)).toBeGreaterThan(0);
      expect(freeGlyphStyled(erasing)).toBe(false);
      // Used cells keep the sweep's leading flash and fading edge.
      expect(compactMapRows(erasing).join("")).toMatch(/\[[⛁⛃]\]/);
      // Landing holds the committed after arrangement; free bins stay bare free glyphs.
      run = { ...run, deleteStartedAt: now - COMPACT_DELETE_MS - 500 };
      const landed = h.view.render(120);
      expect(rightText(landed)).toContain("Compacting context");
      expect(usedMapCells(landed)).toBeGreaterThan(0);
      expect(freeMapCells(landed)).toBeGreaterThan(0);
      expect(freeGlyphStyled(landed)).toBe(false);
    } finally {
      clock.mockRestore();
    }
  });

  test("the category key names host categories in Stream and a missing map paints the bands", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    let run: CompactRun | undefined = {
      initiator: "board",
      phase: "running",
      startedAt: Date.now() - 500,
      map: compactMapFixture(),
    };
    const h = harness({
      board,
      initialThreadId: t1,
      initialFocus: "input",
      compactRun: () => run,
      status: () => ({ cwd: "/tmp/viboard", contextPercent: 50, compactionPercent: 85 }),
    });
    const covering = h.view.render(120);
    // The key names the host's categories in Stream; Input is the map alone.
    const key = compactKeyRows(covering).join("\n");
    expect(key).toContain("⛁ System");
    expect(key).toContain("⛃ Assistant");
    expect(key).toContain("1k");
    expect(rightText(covering)).not.toContain("System");
    // Without a map: the same header, one status-facts band, and no category key.
    run = { initiator: "board", phase: "running", startedAt: Date.now() - 500 };
    const lines = h.view.render(120);
    const bands = rightText(lines);
    expect(bands).toContain("Compacting context");
    expect(bands).toContain("⛁");
    expect(compactKeyRows(lines)).toEqual([]);
  });

  test("the compaction overlay never paints a background, only foreground", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const backgrounds: string[] = [];
    const theme = fakeTheme({
      bg: (color, text) => {
        backgrounds.push(color);
        return `\x1b[48;5;236m${text}\x1b[49m`;
      },
    });
    let run: CompactRun | undefined;
    const h = harness({ board, initialThreadId: t1, initialFocus: "input", compactRun: () => run, theme });
    const now = Date.now();
    const states: CompactRun[] = [
      { initiator: "board", phase: "running", startedAt: now - 500, map: compactCategoryMap() },
      {
        initiator: "board",
        phase: "running",
        startedAt: now - 900,
        map: compactCategoryMap(),
        summarizing: ["user-messages", "assistant-messages", "tool-output"],
      },
      { initiator: "board", phase: "running", startedAt: now - 500 },
      {
        initiator: "board",
        phase: "settling",
        startedAt: now - 5_000,
        finishedAt: now,
        deleteStartedAt: now - 350,
        map: compactMapFixture(),
        beforeTokens: 5_000,
        afterTokens: 2_000,
      },
      {
        initiator: "board",
        phase: "settling",
        startedAt: now - 5_000,
        finishedAt: now,
        deleteStartedAt: now - 350,
        map: compactMapFixture(),
        beforeTokens: 5_000,
        afterTokens: 2_000,
        clearedTokens: 2_000,
      },
      {
        initiator: "board",
        phase: "done",
        startedAt: now - 5_000,
        finishedAt: now - COMPACT_DELETE_MS - 500,
        map: compactMapFixture(),
        beforeTokens: 5_000,
        afterTokens: 2_000,
      },
      { initiator: "board", phase: "failed", startedAt: now - 500, finishedAt: now, error: "boom" },
    ];
    for (const state of states) {
      run = state;
      expect(h.view.render(120).join("\n")).not.toContain("\x1b[48;");
    }
    expect(backgrounds).toEqual([]);
  });

  test("the category key clears Stream, centers it and hides the live feed", () => {
    for (const width of [120, 80]) {
      const board = createBoard();
      const t1 = open(board, "One", "first", 10);
      let run: CompactRun | undefined = {
        initiator: "board",
        phase: "running",
        startedAt: Date.now() - 500,
        map: compactCategoryMap(),
      };
      const h = harness({
        board,
        initialThreadId: t1,
        initialFocus: "input",
        compactRun: () => run,
        stream: () => ({
          blocks: [{ id: 1, kind: "text", text: "LIVE-FEED-ROW" }],
          active: true,
          updatedAt: Date.now(),
        }),
      });
      const lines = h.view.render(width);
      expect(lines.every(line => visibleWidth(line) === width)).toBe(true);
      const body = streamBodyRows(lines);
      const key = compactKeyRows(lines);
      // The key is vertically centered; the cleared pane carries no live feed.
      expect(key.length).toBeGreaterThan(0);
      expect(key.length).toBeLessThan(body.length);
      expect(body.join("\n")).not.toContain("LIVE-FEED-ROW");
      expectKeyCenteredInStream(lines);
      // Every key row is horizontally centered in the Stream pane.
      for (const row of key) {
        const lead = row.length - row.trimStart().length;
        const trail = row.length - row.trimEnd().length;
        expect(Math.abs(lead - trail)).toBeLessThanOrEqual(1);
      }
      const text = key.join("\n");
      // Every entry stays a whole word: nothing is cut mid-label, and no entry is dropped.
      for (const name of COMPACT_KEY_NAMES) {
        expect(text).toMatch(new RegExp(`(^|[^A-Za-z])${name}([^A-Za-z/]|$)`));
      }
      expect(text).not.toContain("more");
      // Free and the auto-compact buffer are padding, not key entries.
      expect(text).not.toContain("Buffer");
      expect(text).not.toContain("Free");
      // Ten entries fit the counts tier at both widths; twelve used to drop them at 80.
      expect(text).toMatch(/\d+(\.\d+)?k/);
      // Input is the map alone: no category name lands in the right column.
      const right = rightText(lines);
      for (const name of COMPACT_KEY_NAMES) expect(right).not.toContain(name);
      // Once the run ends, the cleared pane restores the live feed.
      run = undefined;
      const restored = h.view.render(width);
      expect(compactKeyRows(restored)).toEqual([]);
      expect(streamBodyRows(restored).join("\n")).toContain("LIVE-FEED-ROW");
    }
  });

  test("a short Stream pane gives the key the body and hides the feed", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    let run: CompactRun | undefined = {
      initiator: "board",
      phase: "running",
      startedAt: Date.now() - 500,
      map: compactCategoryMap(),
    };
    const h = harness({
      board,
      rows: 14,
      initialThreadId: t1,
      initialFocus: "input",
      compactRun: () => run,
      stream: () => ({
        blocks: [{ id: 1, kind: "text", text: "LIVE-FEED-ROW" }],
        active: true,
        updatedAt: Date.now(),
      }),
    });
    const covered = h.view.render(120);
    // The Stream body is three rows here: the key fits the body and the feed waits.
    const body = streamBodyRows(covered);
    expect(body.length).toBe(3);
    const key = compactKeyRows(covered);
    expect(key.length).toBeGreaterThan(0);
    expect(key.length).toBeLessThanOrEqual(body.length);
    expectKeyCenteredInStream(covered);
    expect(leftText(covered)).toContain("more");
    expect(leftText(covered)).not.toContain("LIVE-FEED-ROW");
    // A one-row Stream body clamps the key to the available rows without overflow.
    h.setRows(10);
    const tiny = h.view.render(120);
    const tinyBody = streamBodyRows(tiny);
    expect(tinyBody.length).toBeGreaterThan(0);
    expect(compactKeyRows(tiny).length).toBeLessThanOrEqual(tinyBody.length);
    expectKeyCenteredInStream(tiny);
    expect(tiny.every(line => visibleWidth(line) === 120)).toBe(true);
    // Idle, the same pane carries the feed and no key.
    run = undefined;
    const idle = h.view.render(120);
    expect(compactKeyRows(idle)).toEqual([]);
    expect(streamBodyRows(idle)).toContainEqual(expect.stringContaining("LIVE-FEED-ROW"));
  });

  test("a failed run keeps the key off Stream and the error card in Input", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const run: CompactRun = {
      initiator: "board",
      phase: "failed",
      startedAt: Date.now() - 500,
      finishedAt: Date.now(),
      map: compactCategoryMap(),
      error: "Nothing to compact",
    };
    const h = harness({ board, initialThreadId: t1, initialFocus: "input", compactRun: () => run });
    const lines = h.view.render(120);
    expect(compactKeyRows(lines)).toEqual([]);
    expect(rightText(lines)).toContain("compaction failed");
    // The card centers in the Input pane's taller body: no pad row shrinks it.
    const body = inputRows(lines);
    expect(body.findIndex(row => row.includes("compaction failed"))).toBe(Math.floor((body.length - 2) / 2));
  });

  test("reduced motion paints the same key, statically", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const run: CompactRun = {
      initiator: "board",
      phase: "running",
      startedAt: Date.now() - 500,
      map: compactCategoryMap(),
    };
    const moving = harness({ board, initialThreadId: t1, initialFocus: "input", compactRun: () => run });
    const still = harness({
      board,
      initialThreadId: t1,
      initialFocus: "input",
      compactRun: () => run,
      shimmer: () => undefined,
    });
    expect(compactKeyRows(still.view.render(120))).toEqual(compactKeyRows(moving.view.render(120)));
  });

  test("a covering compaction clears the live Stream feed before printing the key", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    let run: CompactRun | undefined;
    const h = harness({
      board,
      initialThreadId: t1,
      initialFocus: "input",
      compactRun: () => run,
      stream: () => ({
        blocks: [{ id: 1, kind: "text", text: "LIVE-FEED-ROW" }],
        active: true,
        updatedAt: Date.now(),
      }),
    });
    expect(streamBodyRows(h.view.render(120)).join("\n")).toContain("LIVE-FEED-ROW");
    run = { initiator: "board", phase: "running", startedAt: Date.now() - 500, map: compactCategoryMap() };
    const covered = h.view.render(120);
    const body = streamBodyRows(covered);
    const key = compactKeyRows(covered);
    // The pane was cleared: only centered key rows show, and no stale feed row survives.
    expect(key.length).toBeGreaterThan(0);
    expect(body.join("\n")).not.toContain("LIVE-FEED-ROW");
    expectKeyCenteredInStream(covered);
    // Ending the run restores the live feed on the next frame.
    run = undefined;
    expect(streamBodyRows(h.view.render(120)).join("\n")).toContain("LIVE-FEED-ROW");
  });

  test("the info key is horizontally centered in the Stream pane", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const run: CompactRun = {
      initiator: "board",
      phase: "running",
      startedAt: Date.now() - 500,
      map: compactMapFixture(),
    };
    const h = harness({ board, initialThreadId: t1, initialFocus: "input", compactRun: () => run });
    const lines = h.view.render(120);
    expectKeyCenteredInStream(lines);
    const key = compactKeyRows(lines);
    expect(key.length).toBeGreaterThan(0);
    for (const row of key) {
      const lead = row.length - row.trimStart().length;
      const trail = row.length - row.trimEnd().length;
      expect(Math.abs(lead - trail)).toBeLessThanOrEqual(1);
    }
  });

  test("the Input strip shows the compaction phase right of the context reading", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const now = 1_000_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      const map = compactMapFixture();
      const cases: Array<{ run: CompactRun; stage: string }> = [
        { run: { initiator: "board", phase: "running", startedAt: now - 500, map }, stage: "scanning" },
        {
          run: {
            initiator: "board",
            phase: "running",
            startedAt: now - 500,
            map,
            summarizing: ["user-messages"],
            summarizingAt: now - 500,
          },
          stage: "summarizing",
        },
        {
          run: {
            initiator: "board",
            phase: "running",
            startedAt: now - 500,
            map,
            beforeTokens: 5_000,
            afterTokens: 2_000,
          },
          stage: "committing",
        },
        {
          run: {
            initiator: "board",
            phase: "done",
            startedAt: now - 5_000,
            finishedAt: now - 10,
            deleteStartedAt: now - 10,
            map,
            beforeTokens: 5_000,
            afterTokens: 2_000,
          },
          stage: "clearing",
        },
        {
          run: {
            initiator: "board",
            phase: "done",
            startedAt: now - 5_000,
            finishedAt: now - 4_000,
            deleteStartedAt: now - COMPACT_DELETE_MS - 100,
            map,
            beforeTokens: 5_000,
            afterTokens: 2_000,
          },
          stage: "landing",
        },
      ];
      for (const width of [120, 85, 40]) {
        for (const { run, stage } of cases) {
          const h = harness({
            board,
            initialThreadId: t1,
            initialFocus: "input",
            compactRun: () => run,
            status: () => ({
              cwd: "/tmp/viboard",
              model: "demo-model",
              contextPercent: 42,
              contextTokens: 84_000,
              contextWindow: 200_000,
            }),
          });
          const lines = h.view.render(width);
          expect(lines.every(line => visibleWidth(line) === width)).toBe(true);
          const strip = rightText(lines).split("\n")[stripRows(lines)[0]!]!;
          expect(strip).toContain("%");
          expect(strip).toContain(stage);
          expect(strip.indexOf(stage)).toBeGreaterThan(strip.indexOf("%"));
        }
      }
    } finally {
      clock.mockRestore();
    }
  });

  test("the compaction phase shimmer travels left to right", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const clock = vi.spyOn(Date, "now");
    const theme = fakeTheme({
      style: (tokens: string | undefined, text: string) =>
        tokens?.includes("accent")
          ? `\x1b[38;5;33m${text}\x1b[39m`
          : tokens?.includes("text")
            ? `\x1b[38;5;250m${text}\x1b[39m`
            : `\x1b[38;5;244m${text}\x1b[39m`,
    });
    const run: CompactRun = { initiator: "board", phase: "running", startedAt: 0 };
    const h = harness({ board, initialThreadId: t1, initialFocus: "input", compactRun: () => run, theme });
    const lit = (now: number): number[] => {
      clock.mockReturnValue(now);
      const lines = h.view.render(120);
      const strip = inner(lines)[stripRows(lines)[0]!]!;
      return labelSgrs(strip, "scanning")
        .map((sgr, index) => (sgr.includes("33") ? index : -1))
        .filter(index => index >= 0);
    };
    try {
      const early = lit(500);
      const late = lit(700);
      expect(early.length).toBeGreaterThan(0);
      expect(late.length).toBeGreaterThan(0);
      expect(Math.max(...late)).toBeGreaterThan(Math.max(...early));
    } finally {
      clock.mockRestore();
    }
  });

  test("the footer marquee travels right to left", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const now = 10_200;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      const run: CompactRun = { initiator: "board", phase: "running", startedAt: now };
      const h = harness({ board, initialThreadId: t1, initialFocus: "input", compactRun: () => run });
      const marquee = (at: number): string => {
        clock.mockReturnValue(at);
        return footerText(h.view.render(120)).slice(3, -3);
      };
      const first = marquee(now);
      const next = marquee(now + COMPACT_MARQUEE_STEP_MS);
      expect(first).toContain(" · Compacting... · Compacting...");
      expect(next.slice(0, first.length - 1)).toBe(first.slice(1));
    } finally {
      clock.mockRestore();
    }
  });

  test("the compaction map's last row is the Input pane's last body row", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const run: CompactRun = {
      initiator: "board",
      phase: "running",
      startedAt: Date.now() - 500,
      map: compactCategoryMap(),
    };
    const h = harness({ board, initialThreadId: t1, initialFocus: "input", compactRun: () => run });
    const lines = h.view.render(120);
    // The header opens the pane's body and the map takes every row down to its bottom frame.
    expect(overlayRows(lines)).toEqual(inputRows(lines));
  });

  test("every painted map row fills the Input pane at any board width", () => {
    for (const width of [40, 60, 80, 120, 160, 200]) {
      const board = createBoard();
      const t1 = open(board, "One", "first", 10);
      const run: CompactRun = {
        initiator: "board",
        phase: "running",
        startedAt: Date.now() - 500,
        map: compactCategoryMap(),
      };
      const h = harness({ board, initialThreadId: t1, initialFocus: "input", compactRun: () => run });
      expectMapFillsPane(h.view.render(width));
    }
  });

  test("a running compaction clears the swept categories and re-flows the map", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const now = 1_000_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      let run: CompactRun = {
        initiator: "board",
        phase: "running",
        startedAt: now - 500,
        map: compactCategoryMap(),
        summarizing: ["user-messages", "assistant-messages", "assistant-thinking", "tool-calls", "tool-output"],
      };
      const h = harness({ board, initialThreadId: t1, initialFocus: "input", compactRun: () => run });
      const first = usedMapCells(h.view.render(120));
      run = { ...run, startedAt: now - 1_000 };
      const mid = usedMapCells(h.view.render(120));
      run = { ...run, startedAt: now - 10_000 };
      const cleared = usedMapCells(h.view.render(120));
      // Items clear one after another and the remaining cells re-flow into the freed space.
      expect(first).toBeGreaterThan(0);
      expect(mid).toBeLessThan(first);
      expect(cleared).toBeLessThan(mid);
      // The header follows the painted map: it falls with the cells, then lands on the committed
      // after instead of holding the snapshot reading.
      run = { ...run, startedAt: now - 500 };
      expect(rightText(h.view.render(120))).toContain("52.7k of 100k");
      run = { ...run, startedAt: now - 1_000 };
      expect(rightText(h.view.render(120))).toContain("27k of 100k");
      run = { ...run, startedAt: now - 10_000 };
      expect(rightText(h.view.render(120))).toContain("14.5k of 100k");
      expectMapFillsPane(h.view.render(120));
      // Reduced motion holds the same snapshot at both elapsed times.
      const reduced = harness({
        board,
        initialThreadId: t1,
        initialFocus: "input",
        compactRun: () => ({ ...run, startedAt: now - 1_000 }),
        shimmer: () => undefined,
      });
      const staticMid = usedMapCells(reduced.view.render(120));
      run = { ...run, startedAt: now - 1_000 };
      const reducedLater = harness({
        board,
        initialThreadId: t1,
        initialFocus: "input",
        compactRun: () => ({ ...run, startedAt: now - 10_000 }),
        shimmer: () => undefined,
      });
      expect(usedMapCells(reducedLater.view.render(120))).toBe(staticMid);
    } finally {
      clock.mockRestore();
    }
  });

  test("cleared and erased cells become padding, so the block stays a solid rectangle", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const now = 1_000_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      // Mid-clear: the summarize sweep has taken cells; each one is padding now.
      let run: CompactRun = {
        initiator: "board",
        phase: "running",
        startedAt: now - 1_000,
        map: compactCategoryMap(),
        summarizing: ["user-messages", "assistant-messages", "assistant-thinking", "tool-calls", "tool-output"],
        mapAt: now - 1_000,
        summarizingAt: now - 1_000,
      };
      const h = harness({ board, initialThreadId: t1, initialFocus: "input", compactRun: () => run });
      const clearing = h.view.render(120);
      expect(compactMapRows(clearing).every(row => row.trim() !== "")).toBe(true);
      expect(clearing.join("\n")).not.toContain("⛝");
      expectMapFillsPane(clearing);
      // Mid-erase: the swept cells are padding too, never blanks, and the tail keeps no buffer run.
      run = {
        initiator: "board",
        phase: "done",
        startedAt: now - 5_000,
        finishedAt: now,
        deleteStartedAt: now,
        map: compactCategoryMap(),
        beforeTokens: 55_000,
        afterTokens: 20_000,
      };
      const start = usedMapCells(h.view.render(120));
      run = { ...run, deleteStartedAt: now - COMPACT_DELETE_MS / 2 };
      const erasing = h.view.render(120);
      expect(compactMapRows(erasing).every(row => row.trim() !== "")).toBe(true);
      expect(erasing.join("\n")).not.toContain("⛝");
      expectMapFillsPane(erasing);
      // The erase takes category cells, and the erased ones read as padding.
      expect(usedMapCells(erasing)).toBeLessThan(start);
    } finally {
      clock.mockRestore();
    }
  });

  test("a mid-clear map still fills the pane at every board width", () => {
    const now = 1_000_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      for (const width of [40, 80, 120, 200]) {
        const board = createBoard();
        const t1 = open(board, "One", "first", 10);
        const run: CompactRun = {
          initiator: "board",
          phase: "running",
          startedAt: now - 900,
          map: compactCategoryMap(),
          summarizing: ["user-messages", "assistant-messages", "tool-output"],
        };
        const h = harness({ board, initialThreadId: t1, initialFocus: "input", compactRun: () => run });
        expectMapFillsPane(h.view.render(width));
      }
    } finally {
      clock.mockRestore();
    }
  });

  test("the settled sweep starts from the arrangement the running clears reached", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const now = 1_000_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      const base: CompactRun = {
        initiator: "board",
        phase: "settling",
        startedAt: now - 5_000,
        finishedAt: now,
        deleteStartedAt: now - 10,
        map: compactMapFixture(),
        beforeTokens: 5_000,
        afterTokens: 2_000,
      };
      const cells = (overrides: Partial<CompactRun>): number => {
        const h = harness({
          board,
          initialThreadId: t1,
          initialFocus: "input",
          compactRun: () => ({ ...base, ...overrides }),
        });
        return usedMapCells(h.view.render(120));
      };
      // A stale arrangement re-erases cells the run already cleared; the compacted one starts shorter.
      const stale = cells({});
      const compacted = cells({ clearedTokens: 2_000 });
      expect(stale).toBeGreaterThan(compacted);
      // Over-cleared: the map lands on the committed after and no sweep remains.
      expect(cells({ clearedTokens: 3_500 })).toBeLessThan(compacted);
      // The committed pair lands as the after map through the landing, never a result line.
      const done = harness({
        board,
        initialThreadId: t1,
        initialFocus: "input",
        compactRun: () => ({ ...base, clearedTokens: 2_000, deleteStartedAt: now - COMPACT_DELETE_MS - 1 }),
      });
      const landingFrame = done.view.render(120);
      const landing = rightText(landingFrame);
      expect(landing).toContain("Compacting context");
      expect(compactKeyRows(landingFrame).join("\n")).toContain("System");
      expect(landing).not.toContain("compacted · 5k → 2k tokens");
      expect(usedMapCells(done.view.render(120))).toBeLessThan(compacted);
    } finally {
      clock.mockRestore();
    }
  });

  test("a running run that already carries the commit paints the frozen arrangement", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const now = 1_000_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      // The commit lands on a still-running run (summarize set cleared, pair and frozen total set):
      // the frame must match the settled sweep's start instead of popping the cleared cells back.
      const base: CompactRun = {
        initiator: "board",
        phase: "running",
        startedAt: now - 5_000,
        map: compactMapFixture(),
        beforeTokens: 5_000,
        afterTokens: 2_000,
        clearedTokens: 2_000,
      };
      const frame = (run: CompactRun): readonly string[] => {
        const h = harness({ board, initialThreadId: t1, initialFocus: "input", compactRun: () => run });
        return h.view.render(120);
      };
      const frozen = frame(base);
      const settled = frame({ ...base, phase: "settling", finishedAt: now, deleteStartedAt: now - 10 });
      expect(usedMapCells(frozen)).toBe(usedMapCells(settled));
      // Not the unswept snapshot the pre-commit path would paint.
      expect(usedMapCells(frozen)).toBeLessThan(usedMapCells(frame({ ...base, clearedTokens: undefined })));
      expectMapFillsPane(frozen);
      expect(frozen.join("\n")).not.toContain("\x1b[48;");
    } finally {
      clock.mockRestore();
    }
  });

  test("the header label gradients on hex themes and falls back to plain accent", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const run: CompactRun = {
      initiator: "board",
      phase: "running",
      startedAt: Date.now() - 500,
      map: compactMapFixture(),
    };
    const gradient = fakeTheme({
      has: () => true,
      hex: color => (color === "accent" ? "#febc38" : color === "border" ? "#30a6d3" : "#e5e5e7"),
      depth: "truecolor",
    });
    const painted = harness({ board, initialThreadId: t1, initialFocus: "input", compactRun: () => run, theme: gradient });
    const header = painted.view.render(120).find(line => plain(line).includes("Compacting context"))!;
    const colors = new Set(labelSgrs(header, "Compacting context").filter(sgr => sgr !== ""));
    expect(colors.size).toBeGreaterThan(1);
    expect([...colors].every(sgr => sgr.includes("38;2;"))).toBe(true);
    // The default theme cannot resolve hex, so the label keeps the plain accent text.
    const fallback = harness({ board, initialThreadId: t1, initialFocus: "input", compactRun: () => run });
    const fallbackHeader = fallback.view.render(120).find(line => plain(line).includes("Compacting context"))!;
    expect(plain(fallbackHeader)).toContain(" Compacting context");
    expect(labelSgrs(fallbackHeader, "Compacting context").every(sgr => sgr === "")).toBe(true);
  });

  test("a running map cascades its categories in before the scan reaches them", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const now = 1_000_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      let run: CompactRun = {
        initiator: "board",
        phase: "running",
        startedAt: now - 500,
        map: compactCategoryMap(),
      };
      const h = harness({ board, initialThreadId: t1, initialFocus: "input", compactRun: () => run });
      const mapRows = (): string[] => compactMapRows(h.view.render(120));
      run = { ...run, startedAt: now - 160 };
      const early = mapRows();
      expect(early.length).toBeGreaterThan(1);
      expect(early[0]!.trim()).not.toBe("");
      // A not-yet-revealed cell is padding, not a blank: the block never opens a hole.
      expect(early.at(-1)!.trim()).not.toBe("");
      expect(early.at(-1)).not.toMatch(/[⛁⛃]/);
      expectMapFillsPane(h.view.render(120));
      run = { ...run, startedAt: now - 500 };
      expect(mapRows().every(row => row.trim() !== "")).toBe(true);
    } finally {
      clock.mockRestore();
    }
  });

  test("the header walks the committed count down while the erase runs", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const now = 1_000_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      let run: CompactRun = {
        initiator: "board",
        phase: "settling",
        startedAt: now - 5_000,
        finishedAt: now,
        deleteStartedAt: now - COMPACT_DELETE_MS / 2,
        map: compactMapFixture(),
        beforeTokens: 5_000,
        afterTokens: 2_000,
      };
      const h = harness({ board, initialThreadId: t1, initialFocus: "input", compactRun: () => run });
      expect(rightText(h.view.render(120))).toContain("3.5k of 10k");
      // At 99% the header has reached the committed after count.
      run = { ...run, deleteStartedAt: now - COMPACT_DELETE_MS * 0.99 };
      expect(rightText(h.view.render(120))).toContain("2k of 10k");
      // Past the sweep the clamped count stays on the committed after through the landing.
      run = { ...run, deleteStartedAt: now - COMPACT_DELETE_MS };
      expect(rightText(h.view.render(120))).toContain("2k of 10k");
      run = { ...run, deleteStartedAt: now - COMPACT_DELETE_MS - 500 };
      expect(rightText(h.view.render(120))).toContain("2k of 10k");
    } finally {
      clock.mockRestore();
    }
  });

  test("the final map holds through the landing and the overlay then retires", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const now = 1_000_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      const title = "compacted · 5k → 2k tokens";
      let run: CompactRun = {
        initiator: "board",
        phase: "done",
        startedAt: now - 5_000,
        finishedAt: now - COMPACT_DELETE_MS - 100,
        deleteStartedAt: now - COMPACT_DELETE_MS - 100,
        map: compactMapFixture(),
        beforeTokens: 5_000,
        afterTokens: 2_000,
      };
      const h = harness({ board, initialThreadId: t1, initialFocus: "input", compactRun: () => run });
      const holdingFrame = h.view.render(120);
      const holding = rightText(holdingFrame);
      expect(holding).toContain("Compacting context");
      expect(compactKeyRows(holdingFrame).join("\n")).toContain("System");
      expect(holding).not.toContain(title);
      // Reduced motion paints the same final map, statically, with no result text.
      const reduced = harness({
        board,
        initialThreadId: t1,
        initialFocus: "input",
        compactRun: () => run,
        shimmer: () => undefined,
      });
      expect(rightText(reduced.view.render(120))).toContain("Compacting context");
      expect(rightText(reduced.view.render(120))).not.toContain(title);
      // The composer returns only at the dismissal deadline, and the overlay then paints nothing.
      const dismissAt = run.deleteStartedAt! + COMPACT_DELETE_MS + COMPACT_LANDING_MS;
      clock.mockReturnValue(dismissAt - 1);
      expect(rightText(h.view.render(120))).toContain("Compacting context");
      expect(rightText(h.view.render(120))).not.toContain("Reply to this thread");
      clock.mockReturnValue(dismissAt);
      const gone = rightText(h.view.render(120));
      expect(gone).not.toContain("Compacting context");
      expect(gone).not.toContain(title);
      expect(gone).toContain("Reply to this thread");
    } finally {
      clock.mockRestore();
    }
  });

  test("ctrl-s flips the thread order and the frame tracks it", () => {
    const board = createBoard();
    open(board, "Old", "first", 10);
    open(board, "New", "second", 20);
    const h = harness({ board });
    const initial = h.view.render(200);
    expect(plain(initial[0]!)).toContain("sort created");
    expect(leftText(initial).indexOf("Old")).toBeLessThan(leftText(initial).indexOf("New"));
    // Wide footer carries the sort toggle; the notice never takes it over.
    expect(plain(initial[footerTop(initial)]!)).toContain("C-s sort");
    h.view.handleInput("\x13");
    const toggled = h.view.render(200);
    // The notice lands at the conversation tail and the hints stay on the bottom row.
    expect(rightText(toggled)).toContain("ViBoard: thread order: activity");
    expect(plain(toggled[footerTop(toggled)]!)).toContain("C-s sort");
    expect(plain(toggled[footerTop(toggled)]!)).not.toContain("ViBoard: thread order");
    expect(plain(toggled[0]!)).toContain("sort activity");
    expect(leftText(toggled).indexOf("New")).toBeLessThan(leftText(toggled).indexOf("Old"));
  });

  test("a ctrl-s reorder reveals the selected card instead of losing it", () => {
    const board = createBoard();
    for (let index = 1; index <= 7; index++) open(board, `T${index}`, `message ${index}`, 9 + index);
    const h = harness({ board, rows: 16, initialThreadId: "t1" });
    // Created order puts t1 first and seven cards overflow the short pane.
    expect(leftText(h.view.render(120))).toContain("▌ [t1] TOPIC T1");
    h.view.handleInput("\x13");
    const lines = h.view.render(120);
    const left = leftText(lines).split("\n");
    expect(h.view.selectedThreadId).toBe("t1");
    // Activity order moves t1 to the last card; the list scrolled to keep the whole card on screen.
    const at = left.findIndex(row => row.includes("▌ [t1] TOPIC T1"));
    expect(at).toBeGreaterThan(-1);
    expect(left.slice(at + 1, at + 4)).toHaveLength(3);
    for (const row of left.slice(at + 1, at + 4)) expect(row.startsWith("▌ ")).toBe(true);
    expect(left[at + 3]).toContain("waiting for");
    // The notice still lands in the conversation.
    expect(rightText(lines)).toContain("ViBoard: thread order: activity");
  });

  test("without a threadSort dep the board falls back to the knob's activity order", () => {
    const board = createBoard();
    open(board, "Old", "first", 10);
    open(board, "New", "second", 20);
    const lines = harness({ board, omitThreadSort: true }).view.render(120);
    expect(plain(lines[0]!)).toContain("sort activity");
    expect(leftText(lines).indexOf("New")).toBeLessThan(leftText(lines).indexOf("Old"));
  });

  test("the threadSort dep starts the board in that mode", () => {
    const board = createBoard();
    open(board, "Old", "first", 10);
    open(board, "New", "second", 20);
    const h = harness({ board, threadSort: "activity" });
    const lines = h.view.render(120);
    expect(plain(lines[0]!)).toContain("sort activity");
    expect(leftText(lines).indexOf("New")).toBeLessThan(leftText(lines).indexOf("Old"));
  });

  test("six threads: five downs reveal the last card and a click selects it", () => {
    const board = createBoard();
    for (let index = 1; index <= 6; index++) open(board, `T${index}`, `message ${index}`, 9 + index);
    const h = harness({ board });
    h.view.render(120);
    for (let index = 0; index < 5; index++) h.view.handleInput("\x1b[B");
    expect(h.view.selectedThreadId).toBe("t6");
    const lines = h.view.render(120);
    expect(lines.join("\n")).toContain("▌ [t6] TOPIC T6");
    const card = lines.findIndex(line => plain(line).includes("▌ [t6] T6"));
    h.view.handleInput(`\x1b[<0;4;${card + 1}M`);
    expect(h.view.selectedThreadId).toBe("t6");
  });
});

describe("card labels", () => {
  const thread = (kind: Thread["kind"], id = "t1", title = "Auth"): Thread => ({
    id,
    title,
    status: "open",
    createdAt: 10,
    messages: [{ author: "operator", text: title, at: 10 }],
    kind,
    ...(kind === "plan" ? { planPath: "local://auth-plan.md", planStage: "review" as const } : {}),
    ...(kind === "irc" ? { agentId: id } : {}),
  });
  const row = (item: Thread, theme = frameTheme, selected = false): string =>
    cardLines(item, selected, 40, theme.fg, 30, "", "", undefined, undefined, theme)[0]!;

  test("title parts compose one title cards and the border share", () => {
    const cases: Thread[] = [
      thread("topic", "t1", "Auth"),
      thread("plan", "t1", "Auth"),
      thread("oversight", "t2", "Oversight"),
      thread("irc", "0-Explore", "Explore #1"),
      { ...thread("irc", "0-Scout", "Scout #2"), agentName: "pane-spacer", agentType: "task" },
      // A label equal to the session name draws once; a missing label draws the name alone.
      { ...thread("irc", "task", "Audit"), agentName: "task", agentType: "task" },
      { ...thread("irc", "card-activity-rows", "Audit"), agentName: "card-activity-rows" },
    ];
    for (const item of cases) {
      const { id, countdown, cost, type, session, flavor, subject } = threadTitleParts(item);
      expect([id, countdown, cost, type, session, flavor, subject].filter(segment => segment !== "").join(" ")).toBe(
        threadTitle(item),
      );
    }
    expect(threadTitle(cases[0]!)).toBe("[t1] TOPIC Auth");
    expect(threadTitle(cases[1]!)).toBe("[t1] PLAN Auth");
    expect(threadTitle(cases[2]!)).toBe("[t2] OVERSIGHT Oversight");
    expect(threadTitle(cases[3]!)).toBe("[0-Explore] WORKER Explore #1");
    expect(threadTitle(cases[4]!)).toBe("[0-Scout] WORKER pane-spacer task Scout #2");
    expect(threadTitleParts(cases[4]!).flavor).toBe("task");
    expect(threadTitle(cases[5]!)).toBe("[task] WORKER task Audit");
    expect(threadTitle(cases[6]!)).toBe("[card-activity-rows] WORKER card-activity-rows Audit");
    expect(threadTitleParts(cases[0]!).session).toBe("");
    expect(threadTitleParts(cases[0]!).flavor).toBe("");
  });

  test("each kind paints its own TYPE token and the selected subject wears text", () => {
    const purple = `\x1b[38;5;${FRAME_COLORS.customMessageLabel!}m`;
    const accent = `\x1b[38;5;${FRAME_COLORS.accent!}m`;
    const success = `\x1b[38;5;${FRAME_COLORS.success!}m`;
    const warning = `\x1b[38;5;${FRAME_COLORS.warning!}m`;
    const muted = `\x1b[38;5;${FRAME_COLORS.muted!}m`;
    expect(row(thread("topic"))).toContain(`${purple}TOPIC\x1b[39m`);
    expect(row(thread("plan"))).toContain(`${accent}PLAN\x1b[39m`);
    expect(row(thread("irc", "0-Explore", "Explore #1"))).toContain(`${success}WORKER\x1b[39m`);
    expect(row(thread("irc", "0-Explore", "Explore #1"))).not.toContain(accent);
    expect(row(thread("oversight", "t2", "Oversight"))).toContain(`${warning}OVERSIGHT\x1b[39m`);
    // A plan stage never joins the type token, and an unselected subject stays muted.
    expect(row(thread("plan"))).not.toContain("review");
    for (const item of [thread("topic"), thread("plan"), thread("oversight", "t2", "Oversight")]) {
      expect(row(item)).toContain(`${muted}${item.title}\x1b[39m`);
    }
    const topicRow = row(thread("topic"));
    for (const tag of ["PLAN", "WORKER", "OVERSIGHT"]) expect(topicRow).not.toContain(tag);
    for (const color of [accent, success, warning]) expect(topicRow).not.toContain(color);
  });

  test("identity themes render every kind plain", () => {
    for (const kind of ["plan", "irc", "oversight", "topic"] as const) {
      expect(row(thread(kind, kind === "irc" ? "0-Explore" : "t1"), identityTheme)).not.toContain("\x1b[");
    }
  });

  test("per-kind first lines read TYPE then the subject, Worker name before the flavor", () => {
    const cases: [Thread, string][] = [
      [thread("topic"), "[t1] TOPIC Auth"],
      [thread("plan"), "[t1] PLAN Auth"],
      [thread("oversight", "t2", "Oversight"), "[t2] OVERSIGHT Oversight"],
      [{ ...thread("irc", "0-Scout", "Scout #2"), agentName: "pane-spacer", agentType: "task" }, "[0-Scout] WORKER pane-spacer task Scout #2"],
    ];
    for (const [item, line] of cases) {
      const rendered = cardLines(item, false, 120, identityTheme.fg, 30)[0]!;
      expect(rendered).toContain(line);
      expect(rendered).not.toContain(" · ");
    }
  });

  test("a Worker card paints its session name model, flavor dim, and subject muted", () => {
    const item = { ...thread("irc", "0-Scout", "Scout #2"), agentName: "pane-spacer", agentType: "task" };
    const row = cardLines(item, false, 60, frameTheme.fg, 30, "", "", undefined, undefined, frameTheme)[0]!;
    const model = `\x1b[38;5;${FRAME_COLORS.statusLineModel!}m`;
    const dim = `\x1b[38;5;${FRAME_COLORS.dim!}m`;
    const muted = `\x1b[38;5;${FRAME_COLORS.muted!}m`;
    const success = `\x1b[38;5;${FRAME_COLORS.success!}m`;
    expect(row).toContain(`${success}WORKER\x1b[39m`);
    expect(row).toContain(`${model}pane-spacer\x1b[39m`);
    expect(row).toContain(`${dim}task\x1b[39m`);
    expect(row).toContain(`${muted}Scout #2\x1b[39m`);
  });

  test("a Worker subject caps at 32 visible characters with the stored title unchanged", () => {
    const title = "Audit the pane gap and every overflow path";
    const irc = { ...thread("irc", "0-Scout", title), agentName: "pane-spacer", agentType: "task" };
    const subject = threadTitleParts(irc).subject;
    expect(visibleWidth(subject)).toBe(32);
    expect(subject.endsWith("…")).toBe(true);
    expect(irc.title).toBe(title);
    // A board thread's subject is never capped.
    expect(threadTitleParts(thread("topic", "t1", title)).subject).toBe(title);
  });
});

describe("unread cards", () => {
  const accent = `\x1b[38;5;${FRAME_COLORS.accent!}m`;
  const muted = `\x1b[38;5;${FRAME_COLORS.muted!}m`;
  const cardRow = (lines: readonly string[], token: string): string => {
    const row = lines.find(line => plain(line).includes(token));
    expect(row).toBeDefined();
    return row!;
  };

  test("a director post chromes the id token until the card is selected", () => {
    const board = createBoard();
    const one = open(board, "One", "first", 10);
    const two = open(board, "Two", "second", 11);
    const h = harness({ board, theme: frameTheme, initialThreadId: one });
    expect(cardRow(h.view.render(120), "[t2]")).toContain(`${muted}[t2]\x1b[39m`);
    post(board, two, "news from the director", 20);
    expect(cardRow(h.view.render(120), "[t2]")).toContain(`${accent}[t2]\x1b[39m`);
    expect(cardRow(h.view.render(120), "[t1]")).toContain(`${muted}[t1]\x1b[39m`);
    // Runtime state, not a one-frame flicker: the next frame draws the same chrome.
    expect(cardRow(h.view.render(120), "[t2]")).toContain(`${accent}[t2]\x1b[39m`);
    h.view.handleInput("\x1b[B");
    expect(h.view.selectedThreadId).toBe(two);
    expect(cardRow(h.view.render(120), "[t2]")).toContain(`${muted}[t2]\x1b[39m`);
    post(board, two, "while the operator watches", 30);
    expect(cardRow(h.view.render(120), "[t2]")).toContain(`${muted}[t2]\x1b[39m`);
  });

  test("an operator-only append never flags a card", () => {
    const board = createBoard();
    const one = open(board, "One", "first", 10);
    const two = open(board, "Two", "second", 11);
    const h = harness({ board, theme: frameTheme, initialThreadId: one });
    h.view.render(120);
    applyEvent(board, buildReplyEvent(two, "operator words", 20));
    expect(cardRow(h.view.render(120), "[t2]")).toContain(`${muted}[t2]\x1b[39m`);
  });

  test("an advisor row or a notice row is news", () => {
    const board = createBoard();
    const one = open(board, "One", "first", 10);
    const two = open(board, "Two", "second", 11);
    const three = open(board, "Three", "third", 12);
    const four = open(board, "Four", "fourth", 13);
    const h = harness({ board, theme: frameTheme, initialThreadId: one });
    h.view.render(120);
    applyEvent(board, buildAdvisorEvent(two, "Concern", 20));
    applyEvent(board, buildPostEvent(three, "compacted", undefined, 21, COMPACTION_LABEL, "compaction"));
    applyEvent(board, buildDecisionEvent(four, "plan-offer", "Should this conversation become a plan (60%)? No (38%)", 22));
    const lines = h.view.render(120);
    expect(cardRow(lines, "[t2]")).toContain(`${accent}[t2]\x1b[39m`);
    // A notice rides its author: the director's compaction row still marks the card.
    expect(cardRow(lines, "[t3]")).toContain(`${accent}[t3]\x1b[39m`);
    // Decision rows are news like Advisor rows.
    expect(cardRow(lines, "[t4]")).toContain(`${accent}[t4]\x1b[39m`);
  });

  test("the initial board and a card first drawn later open read", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    const h = harness({ board, theme: frameTheme });
    expect(cardRow(h.view.render(120), "[t1]")).toContain(`${muted}[t1]\x1b[39m`);
    const late = create(board, "Late", 20);
    expect(cardRow(h.view.render(120), `[${late}]`)).toContain(`${muted}[${late}]\x1b[39m`);
  });

  test("a Worker mirror never chromes even after a director row", () => {
    const board = createBoard();
    const one = open(board, "One", "first", 10);
    const mirror: Thread = {
      id: "0-Explore",
      title: "Explore #1",
      status: "open",
      createdAt: 20,
      messages: [{ author: "director", text: "Audit", at: 20 }],
      kind: "irc",
      agentId: "0-Explore",
      agentName: "Explore",
    };
    const h = harness({ board, ircThreads: () => [mirror], theme: frameTheme, initialThreadId: one });
    h.view.render(120);
    mirror.messages.push({ author: "director", text: "still working", at: 30 });
    expect(cardRow(h.view.render(120), "[0-Explore]")).toContain(`${muted}[0-Explore]\x1b[39m`);
  });

  test("a record that predates the mount flags rows that arrived since", () => {
    const board = createBoard();
    const one = open(board, "One", "first", 10);
    const two = open(board, "Two", "second", 11);
    post(board, two, "landed while the board was closed", 20);
    // The extension's map outlives the view: this mount sees the old counts.
    const h = harness({ board, theme: frameTheme, initialThreadId: one, seen: new Map([[one, 1], [two, 1]]) });
    expect(cardRow(h.view.render(120), "[t2]")).toContain(`${accent}[t2]\x1b[39m`);
    expect(cardRow(h.view.render(120), "[t1]")).toContain(`${muted}[t1]\x1b[39m`);
  });

  test("the unread paint changes no glyph or cell and the id survives truncation", () => {
    const item: Thread = {
      id: "t1",
      title: "Auth",
      status: "open",
      createdAt: 10,
      messages: [{ author: "operator", text: "Auth", at: 10 }],
      kind: "topic",
    };
    const read = cardLines(item, false, 40, frameTheme.fg, 30, "", "", undefined, undefined, frameTheme)[0]!;
    const unread = cardLines(
      item,
      false,
      40,
      frameTheme.fg,
      30,
      "",
      "",
      undefined,
      undefined,
      frameTheme,
      true,
      true,
    )[0]!;
    expect(plain(unread)).toBe(plain(read));
    expect(unread).toContain(`${accent}[t1]\x1b[39m`);
    for (const width of [40, 26, 20]) {
      const row = cardLines(item, false, width, frameTheme.fg, 30, "", "", undefined, undefined, frameTheme, true, true)[0]!;
      expect(plain(row)).toContain("[t1]");
      expect(visibleWidth(row)).toBe(width);
    }
  });
});

describe("card cost", () => {
  const topic = (title = "Auth"): Thread => ({
    id: "t1",
    title,
    status: "open",
    createdAt: 10,
    messages: [{ author: "operator", text: title, at: 10 }],
    kind: "topic",
  });
  const plan = (): Thread => ({
    ...topic(),
    kind: "plan",
    planPath: "local://auth-plan.md",
    planStage: "review",
  });
  const irc = (): Thread => ({
    id: "t9",
    title: "Explore #1",
    status: "open",
    createdAt: 10,
    messages: [{ author: "operator", text: "Explore #1", at: 10 }],
    kind: "irc",
    agentId: "t9",
    agentName: "pane-spacer",
    agentType: "task",
  });

  test("spend sits after the id and before the type token", () => {
    const spend = threadCostText(0.42, identityTheme);
    expect(spend).toBe("$0.42 ");
    expect(threadTitle(topic(), spend)).toBe("[t1] $0.42 TOPIC Auth");
    expect(threadTitle(plan(), spend)).toBe("[t1] $0.42 PLAN Auth");
    expect(threadTitle(irc(), threadCostText(0.11, identityTheme))).toBe(
      "[t9] $0.11 WORKER pane-spacer task Explore #1",
    );
    expect(cardLines(topic(), false, 40, identityTheme.fg, 30, spend)[0]).toContain("[t1] $0.42 TOPIC Auth");
  });

  test("absent, zero, and sub-cent spend draw no segment", () => {
    expect(threadCostText(undefined, identityTheme)).toBe("");
    expect(threadCostText(0, identityTheme)).toBe("");
    expect(threadCostText(0.004, identityTheme)).toBe("");
    expect(threadCostText(Number.NaN, identityTheme)).toBe("");
    expect(threadTitle(topic(), "")).toBe("[t1] TOPIC Auth");
    const row = cardLines(topic(), false, 40, identityTheme.fg, 30)[0]!;
    expect(row).not.toContain("$");
    // Rounding half a cent up is the formatter's call, not the card's.
    expect(threadCostText(0.005, identityTheme)).toBe("$0.01 ");
  });

  test("spend paints a lifted green distinct from Worker green and stays plain under identity", () => {
    const money = "\x1b[38;2;89;255;89m";
    const success = `\x1b[38;5;${FRAME_COLORS.success!}m`;
    const card = (theme: Theme = frameTheme): string =>
      cardLines(topic(), false, 40, theme.fg, 30, "$0.42 ", "", undefined, undefined, theme)[0]!;
    expect(card()).toContain(`${money}$0.42\x1b[39m`);
    expect(money).not.toBe(success);
    // An IRC card carries both greens: the success type token and the lifted spend.
    const ircRow = cardLines(irc(), false, 120, frameTheme.fg, 30, "$0.11 ", "", undefined, undefined, frameTheme)[0]!;
    expect(ircRow).toContain(`${success}WORKER\x1b[39m`);
    expect(ircRow).toContain(`${money}$0.11\x1b[39m`);
    // A theme that cannot resolve its success hex keeps the plain success token.
    const unresolved = fakeTheme({
      has: () => true,
      hex: () => {
        throw new Error("no theme");
      },
      fg: frameTheme.fg,
    });
    expect(card(unresolved)).toContain(`${success}$0.42\x1b[39m`);
    expect(cardLines(topic(), false, 40, identityTheme.fg, 30, "$0.42 ")[0]).not.toContain("\x1b[");
  });

  test("cost holds its place at 120 and 85 columns", () => {
    for (const width of [120, 85]) {
      const row = cardLines(plan(), false, width, identityTheme.fg, 30, "$0.42 ")[0]!;
      expect(row).toContain("[t1] $0.42 PLAN Auth");
      expect(visibleWidth(row)).toBe(width);
    }
  });

  test("a long title loses its tail and keeps the cost at 120, 85 and 40 columns", () => {
    const long = "Audit".repeat(40);
    for (const width of [120, 85, 40]) {
      const row = cardLines(topic(long), false, width, identityTheme.fg, 30, "$0.42 ")[0]!;
      expect(row).toContain("[t1] $0.42 TOPIC ");
      expect(row).not.toContain(long);
      expect(row).toContain("…");
      expect(visibleWidth(row)).toBe(width);
    }
  });

  test("a Worker card drops its spend before shortening the session name and flavor", () => {
    for (const width of [120, 85]) {
      const full = cardLines(irc(), false, width, identityTheme.fg, 30, "$0.11 ")[0]!;
      expect(full).toContain("[t9] $0.11 WORKER pane-spacer task Explore #1");
      expect(visibleWidth(full)).toBe(width);
    }
    // Spend is a whole segment: it leaves before the fixed name and flavor are touched.
    const narrow = cardLines(irc(), false, 38, identityTheme.fg, 30, "$0.11 ")[0]!;
    expect(narrow).toContain("[t9] WORKER pane-spacer task …");
    expect(narrow).not.toContain("$0.11");
    expect(visibleWidth(narrow)).toBe(38);
  });
});

describe("card countdown", () => {
  const topic = (title = "Auth"): Thread => ({
    id: "t1",
    title,
    status: "open",
    createdAt: 10,
    messages: [{ author: "operator", text: title, at: 10 }],
    kind: "topic",
  });
  const plan = (): Thread => ({
    ...topic(),
    kind: "plan",
    planPath: "local://auth-plan.md",
    planStage: "review",
  });
  test("the countdown is plain mm:ss right after the id", () => {
    const spend = threadCostText(0.42, identityTheme);
    expect(threadTitleParts(topic(), spend).countdown).toBe("");
    expect(threadTitleParts(topic(), spend, "04:59").countdown).toBe("04:59");
    expect(threadTitle(topic(), spend, "04:59")).toBe("[t1] 04:59 $0.42 TOPIC Auth");
    expect(threadTitle(plan(), spend, "04:59")).toBe("[t1] 04:59 $0.42 PLAN Auth");
    expect(cardLines(topic(), false, 120, identityTheme.fg, 30, spend, "04:59")[0]).toContain(
      "[t1] 04:59 $0.42 TOPIC Auth",
    );
  });

  test("the countdown paints muted and carries no bracket glyphs", () => {
    const muted = `\x1b[38;5;${FRAME_COLORS.muted!}m`;
    const row = cardLines(topic(), false, 120, frameTheme.fg, 30, "", "04:59")[0]!;
    expect(row).toContain(`${muted}04:59\x1b[39m`);
    expect(row).not.toContain("[04:59]");
    expect(cardLines(topic(), false, 120, identityTheme.fg, 30, "", "04:59")[0]).not.toContain("\x1b[");
  });

  test("spend, type and subject keep their own paint with a countdown", () => {
    const muted = `\x1b[38;5;${FRAME_COLORS.muted!}m`;
    const money = "\x1b[38;2;89;255;89m";
    const accent = `\x1b[38;5;${FRAME_COLORS.accent!}m`;
    const row = cardLines(plan(), false, 120, frameTheme.fg, 30, "$0.42 ", "04:59", undefined, undefined, frameTheme)[0]!;
    expect(row).toContain(
      `${muted}[t1]\x1b[39m ${muted}04:59\x1b[39m ${money}$0.42\x1b[39m ${accent}PLAN\x1b[39m ${muted}Auth\x1b[39m`,
    );
  });

  test("a narrow card drops the countdown whole, never partially", () => {
    for (const width of [8, 10, 12, 14, 16, 20]) {
      const row = cardLines(topic(), false, width, identityTheme.fg, 30, "", "04:59")[0]!;
      expect(visibleWidth(row)).toBe(width);
      expect(row).not.toMatch(/04:5|04:|4:5|:59/);
    }
    // Once its whole segment fits, the countdown returns and only the subject later ellipsizes.
    expect(cardLines(topic(), false, 24, identityTheme.fg, 30, "", "04:59")[0]).toContain("[t1] 04:59 TOPIC");
    expect(cardLines(topic(), false, 23, identityTheme.fg, 30, "", "04:59")[0]).toContain("[t1] TOPIC Auth");
    expect(cardLines(topic(), false, 26, identityTheme.fg, 30, "", "04:59")[0]).toContain("[t1] 04:59 TOPIC …");
  });

  test("a long title still ends in the ellipsis while the countdown stays whole", () => {
    const row = cardLines(topic("Audit".repeat(20)), false, 40, identityTheme.fg, 30, "", "04:59")[0]!;
    expect(row).toContain("[t1] 04:59 TOPIC ");
    expect(row).toContain("…");
    expect(visibleWidth(row)).toBe(40);
  });

  test("the card width stays exact with a countdown at 120 and 85 columns", () => {
    for (const width of [120, 85]) {
      const row = cardLines(plan(), false, width, identityTheme.fg, 30, "$0.42 ", "04:59")[0]!;
      expect(row).toContain("[t1] 04:59 $0.42 PLAN Auth");
      expect(visibleWidth(row)).toBe(width);
    }
  });
});

describe("card status row", () => {
  const thread = (kind: Thread["kind"], extra: Partial<Thread> = {}): Thread => ({
    id: "t1",
    title: "Auth",
    status: "open",
    createdAt: 10,
    messages: [{ author: "director", text: "Which?", at: 10 }],
    kind,
    ...(kind === "plan" ? { planPath: "local://auth-plan.md", planStage: "review" as const } : {}),
    ...(kind === "irc" ? { agentId: "0-Explore", agentName: "Explore" } : {}),
    ...extra,
  });

  test("the row maps each kind to its own words", () => {
    expect(threadStatus(thread("oversight"), undefined)).toEqual({ text: "idle", live: false });
    expect(threadStatus(thread("oversight"), "Waiting on hints")).toEqual({ text: "Waiting on hints", live: true });
    expect(threadStatus(thread("irc"), undefined)).toEqual({ text: "idle", live: false });
    expect(threadStatus(thread("irc"), "running read")).toEqual({ text: "running read", live: true });
    expect(threadStatus(thread("plan", { planStage: "drafting" }), undefined)).toEqual({
      text: "drafting plan",
      live: true,
    });
    expect(threadStatus(thread("plan"), undefined)).toEqual({ text: "waiting for you", live: false, highlight: true });
    expect(threadStatus(thread("plan", { planStage: "approved" }), undefined)).toEqual({
      text: "approved",
      live: false,
    });
    expect(threadStatus(thread("plan", { planStage: "approved" }), "Working…")).toEqual({
      text: "Working…",
      live: true,
    });
    expect(threadStatus(thread("plan", { planStage: "approved" }), "   ")).toEqual({
      text: "approved",
      live: false,
    });
    // A review plan still waits for the operator even while the director streams.
    expect(threadStatus(thread("plan"), "Working…")).toEqual({ text: "waiting for you", live: false, highlight: true });
    // Collapse keeps a host intent on one row.
    expect(threadStatus(thread("irc"), "  running \n read  ").text).toBe("running read");
  });

  test("a held reply outranks every waiting word, and a Worker mirror never queues", () => {
    expect(threadStatus(thread("topic"), undefined, 0).text).toBe("waiting for you");
    expect(threadStatus(thread("topic"), undefined, 1)).toEqual({ text: "1 response queued", live: false });
    expect(threadStatus(thread("topic"), undefined, 2).text).toBe("2 responses queued");
    // A plan in review has no decision until the queued one lands.
    expect(threadStatus(thread("plan"), undefined, 1).text).toBe("1 response queued");
    // An open form still waits on the queued answer.
    const formBoard = createBoard();
    const formId = open(formBoard, "Deploy", "Which?", 10, FORM_HTML);
    expect(threadStatus(formBoard.threads.get(formId)!, undefined, 1).text).toBe("1 response queued");
    // The Oversight card's idle fallback yields too.
    expect(threadStatus(thread("oversight"), undefined, 1).text).toBe("1 response queued");
    // An IRC mirror is steered, never replied to.
    expect(threadStatus(thread("irc"), "running read", 2)).toEqual({ text: "running read", live: true });
  });

  test("a queued reply reads the same on a selected and an unselected card", () => {
    const board = createBoard();
    const first = open(board, "One", "first", 10);
    open(board, "Two", "second", 20);
    const h = harness({ board, queuedReplies: id => (id === "t1" || id === "t2" ? 2 : 0), initialThreadId: first });
    const statusOf = (id: string): string => {
      const lines = h.view.render(120);
      const title = lines.findIndex(line => plain(line).includes(`[${id}]`));
      expect(title).toBeGreaterThanOrEqual(0);
      return plain(lines[title + 3]!);
    };
    expect(statusOf("t1")).toContain("2 responses queued");
    expect(statusOf("t2")).toContain("2 responses queued");
    const title = h.view.render(120).findIndex(line => plain(line).includes("[t2]"));
    h.view.handleInput(`\x1b[<0;4;${title + 3 + 1}M`);
    expect(h.view.selectedThreadId).toBe("t2");
    expect(statusOf("t1")).toContain("2 responses queued");
    expect(statusOf("t2")).toContain("2 responses queued");
  });

  test("a topic card names the side it waits on, and an open form blocks the director", () => {
    expect(threadStatus(thread("topic"), undefined)).toEqual({ text: "waiting for you", live: false, highlight: true });
    // A director closing statement asks nothing, so the card waits on the agent.
    const closing = thread("topic", { messages: [{ author: "director", text: "Done.", at: 10 }] });
    expect(threadStatus(closing, undefined)).toEqual({ text: "waiting for agent", live: false });
    // A freshly created topic has only the operator's opening row, so the agent moves first.
    const fresh = createBoard();
    const freshId = create(fresh, "Auth", 10);
    expect(threadStatus(fresh.threads.get(freshId)!, undefined)).toEqual({ text: "waiting for agent", live: false });
    applyEvent(fresh, buildPostEvent(freshId, "Which?", undefined, 20));
    expect(threadStatus(fresh.threads.get(freshId)!, undefined)).toEqual({
      text: "waiting for you",
      live: false,
      highlight: true,
    });
    // A form opened after the operator reply still blocks the director on the operator.
    const formBoard = createBoard();
    const id = open(formBoard, "Ask", "Which?", 10, FORM_HTML);
    expect(threadStatus(formBoard.threads.get(id)!, undefined)).toEqual({
      text: "waiting for you",
      live: false,
      highlight: true,
    });
  });

  test("a compaction notice on top never speaks for a side", () => {
    const notice: Message = {
      author: "director",
      text: "📦 context compacted: 100k → 20k tokens",
      at: 30,
      label: COMPACTION_LABEL,
    };
    const answered = thread("topic", {
      messages: [
        { author: "director", text: "Which?", at: 10 },
        { author: "operator", text: "SATA", at: 20 },
        notice,
      ],
    });
    expect(threadStatus(answered, undefined)).toEqual({ text: "waiting for agent", live: false });
    const asked = thread("topic", { messages: [{ author: "director", text: "Which?", at: 10 }, notice] });
    expect(threadStatus(asked, undefined)).toEqual({ text: "waiting for you", live: false, highlight: true });
    const closed = thread("topic", { messages: [{ author: "director", text: "Done.", at: 10 }, notice] });
    expect(threadStatus(closed, undefined)).toEqual({ text: "waiting for agent", live: false });
  });

  test("the card grows a fourth content row after the two summary rows", () => {
    const item = thread("topic");
    expect(cardLines(item, false, 40, identityTheme.fg, 30)).toHaveLength(3);
    const four = cardLines(item, false, 40, identityTheme.fg, 30, "", "", threadStatus(item, undefined));
    expect(four).toHaveLength(4);
    expect(plain(four[3]!)).toBe("    waiting for you");
  });

  test("a live row goes through the caller's paint while a wait keeps the warning paint", () => {
    const live = cardLines(
      thread("irc"),
      false,
      40,
      frameTheme.fg,
      30,
      "",
      "",
      threadStatus(thread("irc"), "running read"),
      text => `<live>${text}</live>`,
    )[3]!;
    expect(live).toContain("<live>running read</live>");
    const still = cardLines(
      thread("plan"),
      false,
      40,
      frameTheme.fg,
      30,
      "",
      "",
      threadStatus(thread("plan"), "running read"),
    )[3]!;
    expect(still).not.toContain("<live>");
    expect(still).toContain("waiting for you");
    // A row waiting on the operator wears warning; the paint callback is live rows only.
    expect(still).toContain(`\x1b[38;5;${FRAME_COLORS.warning!}m`);
  });

  test("the status row clips at the card width, never wrapping, at 85 and 120", () => {
    for (const width of [120, 85]) {
      for (const kind of ["oversight", "irc", "plan", "topic"] as const) {
        const item = thread(kind);
        const row = cardLines(item, false, width, identityTheme.fg, 30, "", "", threadStatus(item, "w".repeat(200)))[3]!;
        expect(visibleWidth(row)).toBeLessThanOrEqual(width);
        expect(row.includes("\n")).toBe(false);
      }
      const long = thread("oversight");
      const clipped = cardLines(long, false, width, identityTheme.fg, 30, "", "", threadStatus(long, "x".repeat(500)))[3]!;
      expect(visibleWidth(clipped)).toBe(width);
      expect(clipped).toContain("…");
      // The row carries the body's fixed four-space indent, so it lines up with the summary rows.
      expect(clipped.startsWith("    ")).toBe(true);
      expect(clipped.slice(0, 5)).toBe("    x");
      const short = thread("plan");
      const rows = cardLines(short, false, width, identityTheme.fg, 30, "", "", threadStatus(short, undefined));
      expect(rows[1]!.startsWith("    ")).toBe(true);
      expect(rows[3]!.startsWith("    waiting for you")).toBe(true);
      expect(visibleWidth(rows[3]!)).toBeLessThan(width);
    }
  });

  test("cards render their words per kind, with activity on the owner's card only", () => {
    const board = createBoard();
    applyEvent(board, buildCreateEvent(board, "General", 10, undefined, true));
    applyEvent(board, buildOpenEvent(board, "Plan", "plan it", undefined, 20, { path: "local://auth-plan.md" }));
    open(board, "Ask", "Which?", 30);
    const mirrors: Thread[] = [
      {
        id: "t9",
        title: "Explore · Audit",
        status: "open",
        createdAt: 40,
        messages: [],
        kind: "irc",
        agentId: "0-Explore",
        agentName: "Explore",
      },
    ];
    const h = harness({
      board,
      ircThreads: () => mirrors,
      status: () => ({ cwd: "/tmp/viboard", working: "fixing the pane gap" }),
      factsForThread: id => (id === "t9" ? { cwd: "/tmp/viboard", working: "running read" } : undefined),
    });
    const left = leftText(h.view.render(120));
    // The director's line belongs to the Oversight card, the worker's to its own mirror — selected or not.
    expect(left).toContain("fixing the pane gap");
    expect(left).toContain("running read");
    expect(left).toContain("drafting plan");
    expect(left).toContain("waiting for you");
  });
});

describe("selected card gutter", () => {
  const topic: Thread = {
    id: "t1",
    title: "Auth",
    status: "open",
    createdAt: 10,
    messages: [{ author: "director", text: "Which?", at: 10 }],
    kind: "topic",
  };
  const accentBar = `\x1b[38;5;${FRAME_COLORS.accent!}m▌ \x1b[39m`;
  const mutedBar = `\x1b[38;5;${FRAME_COLORS.muted!}m▌ \x1b[39m`;
  const muted = `\x1b[38;5;${FRAME_COLORS.muted!}m`;
  const text = `\x1b[38;5;${FRAME_COLORS.text!}m`;

  test("the selected card carries a bar on its four content rows and a blank spacer", () => {
    const board = createBoard();
    open(board, "One", "first?", 10);
    open(board, "Two", "second?", 11);
    const lines = harness({ board }).view.render(120);
    const rows = leftText(lines).split("\n");
    const at = rows.findIndex(row => row.includes("[t1]"));
    expect(at).toBeGreaterThan(-1);
    // Title keeps the gutter's trailing space; the status row carries the bar plus a three-space run.
    for (const row of rows.slice(at, at + 3)) expect(row.startsWith("▌ ")).toBe(true);
    expect(rows[at + 3]!.startsWith("▌   waiting for you")).toBe(true);
    // The card's trailing blank row is the pane-padding contract, never painted.
    expect(rows[at + 4]!.trim()).toBe("");
    // The unselected card keeps its four-space body indent and no glyph anywhere on its five rows.
    const other = rows.findIndex(row => row.includes("[t2]"));
    for (const row of rows.slice(other, other + 5)) expect(row).not.toContain("▌");
    for (const line of lines) expect(visibleWidth(line)).toBe(120);
  });

  test("the bar softens when Threads loses focus and never stays bright", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    const h = harness({ board, theme: frameTheme });
    const lifted = `\x1b[38;5;${FRAME_COLORS.text!}mOne\x1b[39m`;
    const title = (): string => h.view.render(120).find(line => line.includes("[t1]"))!;
    expect(title()).toContain(accentBar);
    expect(title()).toContain(lifted);
    h.view.handleInput("\t");
    expect(h.view.focus).not.toBe("threads");
    expect(title()).not.toContain(accentBar);
    expect(title()).toContain(mutedBar);
    // The lifted subject survives the soft echo, so the selected card stays readable.
    expect(title()).toContain(lifted);
    h.view.focused = false;
    expect(title()).not.toContain(accentBar);
    expect(title()).toContain(mutedBar);
  });

  test("a selected card still paints no ANSI under an identity theme", () => {
    const row = cardLines(topic, true, 40, identityTheme.fg, 30)[0]!;
    expect(row).toContain("▌ [t1] TOPIC Auth");
    expect(row).not.toContain("\x1b[");
  });

  test("the selected live row keeps its shimmer while a wait keeps the warning paint", () => {
    const irc: Thread = { ...topic, kind: "irc", agentId: "0-Explore", agentName: "Explore" };
    const live = cardLines(
      irc,
      true,
      40,
      frameTheme.fg,
      30,
      "",
      "",
      threadStatus(irc, "running read"),
      word => `<live>${word}</live>`,
    )[3]!;
    expect(live).toContain("▌");
    expect(live).toContain("<live>running read</live>");
    const warning = `\x1b[38;5;${FRAME_COLORS.warning!}m`;
    const selectedStill = cardLines(topic, true, 40, frameTheme.fg, 30, "", "", threadStatus(topic, undefined))[3]!;
    expect(selectedStill).toContain(`${warning}waiting for you\x1b[39m`);
    const plainStill = cardLines(topic, false, 40, frameTheme.fg, 30, "", "", threadStatus(topic, undefined))[3]!;
    expect(plainStill).toContain(`${warning}waiting for you\x1b[39m`);
    expect(plainStill).not.toContain("▌");
  });

  test("the selected status row keeps its four-cell hanging indent and still fills the card", () => {
    const irc: Thread = { ...topic, kind: "irc", agentId: "0-Explore", agentName: "Explore" };
    const long = threadStatus(irc, "w".repeat(300));
    for (const width of [85, 120]) {
      const row = cardLines(irc, true, width, identityTheme.fg, 30, "", "", long)[3]!;
      expect(row.startsWith("▌   ")).toBe(true);
      expect(visibleWidth(row)).toBe(width);
      expect(row).toContain("…");
      // The bar and its three spaces cost four cells, so the word holds `width - 4`.
      expect(row.slice(4, 7)).toBe("www");
    }
    // The unselected row keeps the same four-cell indent and clip width.
    const plain = cardLines(irc, false, 85, identityTheme.fg, 30, "", "", long)[3]!;
    expect(plain.startsWith("    ")).toBe(true);
    expect(visibleWidth(plain)).toBe(85);
  });

  test("the gutter holds at 85, 120 and 160 columns in both presets", () => {
    const ascii = fakeTheme({ symbols: new ThemeSymbols({ preset: "ascii" }) });
    for (const theme of [identityTheme, ascii]) {
      for (const width of [85, 120, 160]) {
        const board = createBoard();
        open(board, "One", "first", 10);
        open(board, "Two", "second", 11);
        const lines = harness({ board, theme }).view.render(width);
        const rows = leftText(lines).split("\n");
        const at = rows.findIndex(row => row.includes("[t1]"));
        expect(at).toBeGreaterThan(-1);
        expect(rows[at]!.startsWith("▌ ")).toBe(true);
        expect(rows[at + 4]!.trim()).toBe("");
        for (const row of rows.slice(at + 5)) expect(row).not.toContain("▌");
        expect(dividerColumn(lines)).toBeGreaterThan(0);
        for (const line of lines) expect(visibleWidth(line)).toBe(width);
      }
    }
  });

  test("plainSummary drops markdown syntax and keeps its words", () => {
    expect(plainSummary("## Evidence\n\n**History:** read `code` at [docs](https://x.y)")).toBe(
      "Evidence History: read code at docs",
    );
    expect(plainSummary("![shot](a.png) > quoted")).toBe("shot > quoted");
    expect(plainSummary("- one\n- two\n1. three")).toBe("one two three");
    // Block markers anchor to line starts: prose dashes and `C#` keep their characters.
    expect(plainSummary("a - b")).toBe("a - b");
    expect(plainSummary("C# 12")).toBe("C# 12");
    expect(plainSummary("## Heading")).toBe("Heading");
    expect(plainSummary("Evidence\n\n- **History:** x")).toBe("Evidence History: x");
    // Emphasis delimiters need word boundaries: identifiers and a lone star survive.
    expect(plainSummary("snake_case and 3*4 stay")).toBe("snake_case and 3*4 stay");
    expect(plainSummary("_emphasis_ and *strong*")).toBe("emphasis and strong");
    // Stripping everything still leaves the card a summary.
    expect(plainSummary("**")).toBe("**");
  });

  test("a markdown director post reads plain on the card and keeps markdown in the conversation", () => {
    const board = createBoard();
    const id = open(board, "One", "## Evidence\n\n**History:** see [docs](https://x.y)", 10);
    const thread = board.threads.get(id)!;
    expect(summaryText(thread)).toBe("Director: Evidence History: see docs");
    const rows = cardLines(thread, false, 60, identityTheme.fg, 30);
    const card = rows.slice(1, 3).map(row => plain(row)).join(" ");
    expect(card).toContain("Evidence History: see docs");
    expect(card).not.toContain("**");
    expect(card).not.toContain("##");
    // The Conversation pane still hands the raw markdown to the host renderer.
    const seen: string[] = [];
    const h = harness({
      board,
      initialThreadId: id,
      markdown: (text, width) => {
        seen.push(text);
        return hostMarkdown(text, width, identityTheme);
      },
    });
    const text = rightText(h.view.render(120));
    expect(seen.some(body => body.includes("**History:**"))).toBe(true);
    expect(text).toContain("History:");
    expect(text).not.toContain("**History:**");
  });

  test("an advisor note never becomes the card summary", () => {
    const board = createBoard();
    const id = open(board, "One", "Which one?", 10);
    applyEvent(board, buildReplyEvent(id, "SATA", 20));
    applyEvent(board, buildAdvisorEvent(id, "**Concern** · Guard the retry path", 30));
    const thread = board.threads.get(id)!;
    expect(thread.messages.at(-1)!.author).toBe("advisor");
    expect(summaryText(thread)).toBe("Operator: SATA");
    const card = cardLines(thread, false, 60, identityTheme.fg, 30).map(row => plain(row)).join("\n");
    expect(card).toContain("Operator: SATA");
    expect(card).not.toContain("Guard the retry path");
  });

  test("a decision row never becomes the card summary", () => {
    const board = createBoard();
    const id = open(board, "One", "Which one?", 10);
    applyEvent(board, buildReplyEvent(id, "SATA", 20));
    applyEvent(board, buildDecisionEvent(id, "plan-offer", "Should this conversation become a plan (60%)? No (38%)", 30));
    const thread = board.threads.get(id)!;
    expect(summaryText(thread)).toBe("Operator: SATA");
    const card = cardLines(thread, false, 60, identityTheme.fg, 30).map(row => plain(row)).join("\n");
    expect(card).toContain("Operator: SATA");
    expect(card).not.toContain("Should this conversation become a plan");
  });

  test("a summary hangs four cells in from the card edge in both states", () => {
    const long: Thread = { ...topic, messages: [{ author: "director", text: "w".repeat(400), at: 10 }] };
    const source = summaryText(long);
    for (const width of [85, 120]) {
      const status = threadStatus(long, "w".repeat(300));
      const rows = cardLines(long, true, width, identityTheme.fg, 30, "", "", status);
      const plain = cardLines(long, false, width, identityTheme.fg, 30, "", "", status);
      expect(rows).toHaveLength(4);
      // The bar and its three spaces cost four cells; no row ever spills past the card.
      for (const row of rows) expect(visibleWidth(row)).toBeLessThanOrEqual(width);
      for (const row of rows) expect(row.startsWith("▌ ")).toBe(true);
      // The title's text starts at column 2; the summary rows hang at column 4.
      expect(rows[0]!.slice(2, 4)).toBe("[t");
      expect(rows[1]!.slice(4)).toBe(source.slice(0, "Director:".length));
      expect(rows[2]!.slice(4)).toBe(`${"w".repeat(width - 5)}…`);
      expect(visibleWidth(rows[2]!)).toBe(width);
      // Same body behind the unselected card's four-space indent, same wrap width.
      expect(plain[1]!.startsWith("    ")).toBe(true);
      expect(plain[1]!.slice(4)).toBe(source.slice(0, "Director:".length));
      expect(plain[2]!.slice(4)).toBe(`${"w".repeat(width - 5)}…`);
      expect(visibleWidth(plain[2]!)).toBe(width);
    }
  });

  test("nothing is drawn when nothing is selected and the stride is untouched", () => {
    const empty = harness({ board: createBoard() }).view.render(120);
    expect(leftText(empty)).not.toContain("▌");
    expect(cardLines(topic, false, 40, identityTheme.fg, 30).join("\n")).not.toContain("▌");
    expect(cardIndexAt(4, 0)).toBe(0);
    expect(cardIndexAt(5, 0)).toBe(1);
  });
});

describe("oversight thread", () => {
  function oversightBoard(secondAt = 20): BoardState {
    const board = createBoard();
    applyEvent(board, buildCreateEvent(board, "Oversight", 10, undefined, true));
    open(board, "One", "first", secondAt);
    return board;
  }

  test("the pinned card leads even when another thread is newer, and opens selected", () => {
    const board = oversightBoard(500);
    const h = harness({ board });
    const lines = h.view.render(120);
    expect(h.view.selectedThreadId).toBe("t1");
    const cards = leftText(lines).split("\n");
    const pinnedAt = cards.findIndex(line => line.includes("Oversight"));
    const newerAt = cards.findIndex(line => line.includes("One"));
    expect(pinnedAt).toBeGreaterThan(-1);
    expect(pinnedAt).toBeLessThan(newerAt);
    expect(cards[pinnedAt]).toContain("▌ [t1] OVERSIGHT Oversight");
    // Frame count treats it as an ordinary open thread.
    expect(plain(lines[0]!)).toContain("2 open");
  });

  test("the OVERSIGHT token warning, subject muted, and time muted", () => {
    const board = oversightBoard();
    const thread = board.threads.get("t1")!;
    const warning = `\x1b[38;5;${FRAME_COLORS.warning!}m`;
    const muted = `\x1b[38;5;${FRAME_COLORS.muted!}m`;
    const row = cardLines(thread, false, 40, frameTheme.fg, 30)[0]!;
    expect(row).toContain(`${warning}OVERSIGHT\x1b[39m`);
    expect(row).toContain(`${muted}Oversight\x1b[39m`);
    expect(row).toContain(muted);
    expect(row).not.toContain(`\x1b[38;5;${FRAME_COLORS.warning!}mOversight`);
    // Identity themes render the title plain.
    const plainRow = cardLines(thread, false, 40, identityTheme.fg, 30)[0]!;
    expect(plainRow).toContain("Oversight");
    expect(plainRow).not.toContain("\x1b[");
  });
});

describe("irc threads", () => {
  function ircThread(messages: Thread["messages"] = []): Thread {
    return {
      id: "0-Explore",
      title: "Explore #1",
      status: "open",
      createdAt: 5_000,
      messages,
      kind: "irc",
      agentId: "0-Explore",
    };
  }

  test("the card carries the WORKER tag and an empty thread reads as starting", () => {
    const board = createBoard();
    open(board, "One", "first?", 1_000);
    const irc = [ircThread()];
    const h = harness({
      board,
      ircThreads: () => irc,
      initialThreadId: "0-Explore",
    });
    const lines = h.view.render(160);
    expect(leftText(lines)).toContain("WORKER Explore #1");
    expect(plain(lines[0]!)).toContain("1 open");
    expect(plain(lines[0]!)).toContain("1 await");
    expect(plain(lines[0]!)).not.toContain("irc");
    // Mirrors sit after the board groups; the harness pins the selection.
    expect(h.view.selectedThreadId).toBe("0-Explore");
    // The card carries the IRC tag; the top border carries only path and git.
    expect(plain(h.view.render(160)[0]!)).not.toContain("0-Explore");
    expect(leftText(h.view.render(160))).toContain("▌ [0-Explore] WORKER Explore #1");
    expect(leftText(h.view.render(160))).toContain("starting…");
  });

  test("the Stream pane follows the selected mirror's own feed", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const director = {
      blocks: [{ id: 1, kind: "text" as const, text: "DIRECTOR-ONLY" }],
      active: false,
      updatedAt: 1_000,
    };
    const worker = {
      blocks: [{ id: 1, kind: "text" as const, text: "WORKER-ONLY" }],
      active: true,
      updatedAt: 2_000,
      rate: 12.3,
    };
    const h = harness({
      board,
      ircThreads: () => [ircThread()],
      ircStream: () => worker,
      stream: () => director,
      status: () => ({ cwd: "/tmp/viboard", model: "demo-model" }),
    });
    expect(leftText(h.view.render(120))).toContain("DIRECTOR-ONLY");
    h.view.handleInput("\x1b[B");
    expect(h.view.selectedThreadId).toBe("0-Explore");
    const mirror = leftText(h.view.render(120));
    expect(mirror).toContain("WORKER-ONLY");
    expect(mirror).not.toContain("DIRECTOR-ONLY");
    // The rate follows the shown stream into the Input strip; the model blanks with no mirror facts.
    expect(leftText(h.view.render(120))).toContain("12.3 t/s");
    expect(mirror).not.toContain("demo-model");
    h.view.handleInput("\x1b[A");
    const back = leftText(h.view.render(120));
    expect(back).toContain("DIRECTOR-ONLY");
    expect(back).not.toContain("WORKER-ONLY");
    expect(leftText(h.view.render(120))).not.toContain("12.3 t/s");
    expect(back).toContain("demo-model");
  });

  test("an empty mirror feed shows the empty state, never the director's blocks", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const h = harness({
      board,
      ircThreads: () => [ircThread()],
      ircStream: () => ({ blocks: [], active: false, updatedAt: undefined }),
      stream: () => ({
        blocks: [{ id: 7, kind: "text" as const, text: "DIRECTOR-ONLY" }],
        active: false,
        updatedAt: 1,
      }),
      initialThreadId: "0-Explore",
    });
    const left = leftText(h.view.render(120));
    expect(left).toContain("no output yet");
    expect(left).not.toContain("DIRECTOR-ONLY");
  });

  test("two mirrors reusing block ids never paint into each other", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const alpha: Thread = { ...ircThread(), id: "0-Alpha", title: "Alpha", agentId: "0-Alpha" };
    const beta: Thread = { ...ircThread(), id: "0-Beta", title: "Beta", agentId: "0-Beta" };
    const snapshot = (text: string) => ({
      blocks: [{ id: 1, kind: "text" as const, text }],
      active: true,
      updatedAt: 1,
    });
    const h = harness({
      board,
      ircThreads: () => [alpha, beta],
      ircStream: id => snapshot(id === "0-Alpha" ? "ALPHA-TEXT" : "BETA-TEXT"),
      stream: () => snapshot("DIRECTOR-TEXT"),
      initialThreadId: "0-Alpha",
    });
    expect(leftText(h.view.render(120))).toContain("ALPHA-TEXT");
    h.view.handleInput("\x1b[B");
    expect(h.view.selectedThreadId).toBe("0-Beta");
    const second = leftText(h.view.render(120));
    expect(second).toContain("BETA-TEXT");
    expect(second).not.toContain("ALPHA-TEXT");
    h.view.handleInput("\x1b[A");
    const again = leftText(h.view.render(120));
    expect(again).toContain("ALPHA-TEXT");
    expect(again).not.toContain("BETA-TEXT");
  });

  test("conversation labels each side", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const irc = [
      ircThread([
        { author: "operator", text: "Audit the auth flow", at: 2_000, label: "Director" },
        { author: "operator", text: "Reading it now.", at: 2_200, label: "pane-spacer" },
      ]),
    ];
    const h = harness({ board, ircThreads: () => irc, theme: frameTheme, initialThreadId: "0-Explore" });
    h.view.render(120);
    expect(h.view.selectedThreadId).toBe("0-Explore");
    const lines = h.view.render(120);
    const text = rightText(lines);
    expect(text).toContain("Director");
    expect(text).toContain("Audit the auth flow");
    expect(text).toContain("pane-spacer");
    // Tool calls reach Stream pane only, never conversation.
    expect(text).not.toContain("▸");
  });

  test("a fenced json yield keeps its code-block lines in the conversation pane", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const row = '```json\n{\n  "findings": [\n    "src/auth.ts"\n  ],\n  "count": 2\n}\n```';
    const irc = [ircThread([{ author: "operator", text: row, at: 2_000, label: "0-Explore" }])];
    const h = harness({ board, ircThreads: () => irc, initialThreadId: "0-Explore", rows: 60 });
    const text = rightText(h.view.render(120));
    expect(text).toContain("```json");
    expect(text).toContain('"findings"');
    expect(text).toContain('"count"');
  });

  test("speaker colors separate the bright roles from quiet worker names and survive a theme swap", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const labels: Thread["messages"] = [
      { author: "operator", text: "one", at: 2_000, label: "Director" },
      { author: "operator", text: "two", at: 2_100, label: "Operator" },
      { author: "operator", text: "three", at: 2_200, label: "Advisor" },
      { author: "operator", text: "four", at: 2_300, label: "Explore" },
      { author: "operator", text: "five", at: 2_400, label: "fixer" },
    ];
    const irc = [ircThread(labels)];
    const h = harness({
      board,
      ircThreads: () => irc,
      theme: speakerTheme,
      initialThreadId: "0-Explore",
    });
    const line = (lines: readonly string[], label: string): string => {
      const found = lines.find(row => plain(row).includes(`${label} · `));
      expect(found).toBeDefined();
      return sgrAt(found!, plain(found!).indexOf(label));
    };
    const lines = h.view.render(120);
    const director = line(lines, "Director");
    const operator = line(lines, "Operator");
    const advisor = line(lines, "Advisor");
    const explore = line(lines, "Explore");
    const fixer = line(lines, "fixer");
    expect(new Set([director, operator, advisor, explore]).size).toBe(4);
    expect(director).not.toBe(operator);
    expect(director).not.toBe(explore);
    expect(operator).not.toBe(explore);
    expect(advisor).not.toBe(explore);
    expect(explore).not.toBe(fixer);
    // Same worker name yields the same SGR on a second render.
    expect(line(h.view.render(120), "Explore")).toBe(explore);
    const text = rightText(lines);
    expect(text).toContain("Director · ");
    expect(text).toContain("Operator · ");
    expect(text).toContain("Advisor · ");
    expect(text).toContain("Explore · ");
    expect(text).toContain("fixer · ");
    const directorLine = lines.find(row => plain(row).includes("Director · "))!;
    expect(labelSgrs(directorLine, "Director")).toHaveLength(8);
    expect(new Set(labelSgrs(directorLine, "Director")).size).toBe(8);
    expect(labelSgrs(directorLine, "Director").every(sgr => sgr.startsWith("\x1b[38;2;"))).toBe(true);
    const operatorLine = lines.find(row => plain(row).includes("Operator · "))!;
    expect(labelSgrs(operatorLine, "Operator")).toHaveLength(8);
    expect(new Set(labelSgrs(operatorLine, "Operator")).size).toBe(8);
    const advisorLine = lines.find(row => plain(row).includes("Advisor · "))!;
    expect(labelSgrs(advisorLine, "Advisor")).toHaveLength(7);
    expect(new Set(labelSgrs(advisorLine, "Advisor")).size).toBe(7);
    // Fixed palettes: Director gold #ffd75e → #c9962b, Operator blue #8fd3ff → #2f6fd0, Advisor red #ff8f8f → #c02b2b.
    const ansi = (hex: string): string => fgSgr(hex, "truecolor");
    expect(labelSgrs(directorLine, "Director")[0]!).toBe(ansi("#ffd75e"));
    expect(labelSgrs(directorLine, "Director").at(-1)).toBe(ansi("#c9962b"));
    expect(labelSgrs(operatorLine, "Operator")[0]!).toBe(ansi("#8fd3ff"));
    expect(labelSgrs(operatorLine, "Operator").at(-1)).toBe(ansi("#2f6fd0"));
    expect(labelSgrs(advisorLine, "Advisor")[0]!).toBe(ansi("#ff8f8f"));
    expect(labelSgrs(advisorLine, "Advisor").at(-1)).toBe(ansi("#c02b2b"));
    // The three roles never share a palette.
    const roleStops = new Set([
      ...labelSgrs(directorLine, "Director"),
      ...labelSgrs(operatorLine, "Operator"),
      ...labelSgrs(advisorLine, "Advisor"),
    ]);
    expect(roleStops.size).toBe(23);
    for (const sgr of labelSgrs(advisorLine, "Advisor")) {
      expect(labelSgrs(directorLine, "Director")).not.toContain(sgr);
      expect(labelSgrs(operatorLine, "Operator")).not.toContain(sgr);
    }
    expect(sgrAt(directorLine, plain(directorLine).indexOf(" · "))).toBe("\x1b[38;5;240m");
    // A theme swap while the board is open repaints labels; nothing is captured at mount.
    h.deps.theme = fakeTheme({
      has: () => true,
      hex: (color: string) =>
        color === "accent" ? "#00ff00" : color === "border" ? "#101010" : color === "customMessageLabel" ? "#ff0000" : "#e5e5e7",
      fg: (color: string, text: string) =>
        `\x1b[38;5;${color === "accent" ? 34 : color === "userMessageText" ? 46 : color === "muted" ? 241 : 251}m${text}\x1b[39m`,
    });
    const changed = h.view.render(120);
    // Fixed speaker palettes survive a token swap; the worker hash follows the new accent.
    expect(line(changed, "Director")).toBe(director);
    expect(line(changed, "Operator")).toBe(operator);
    expect(line(changed, "Advisor")).toBe(advisor);
    expect(line(changed, "Explore")).not.toBe(explore);
    // Advisor's red stops survive even when the theme repoints its own warning/error hexes.
    h.deps.theme = fakeTheme({
      has: () => true,
      hex: (color: string) => (color === "warning" ? "#0000ff" : color === "error" ? "#00ffff" : "#e5e5e7"),
      fg: speakerTheme.fg,
    });
    const retinted = h.view.render(120);
    expect(labelSgrs(retinted.find(row => plain(row).includes("Advisor · "))!, "Advisor")).toEqual(
      labelSgrs(advisorLine, "Advisor"),
    );
    // The identity theme still renders plain labels without throwing.
    const identity = harness({ board, ircThreads: () => irc, initialThreadId: "0-Explore" });
    expect(rightText(identity.view.render(120))).toContain("Director · ");
    expect(rightText(identity.view.render(120))).toContain("Explore · ");
  });

  // Pending rows: italic paint is visible only through a theme that declares the `em` attribute.
  const emTheme = fakeTheme({
    style: (tokens: string | undefined, text: string) => (tokens?.includes("em") ? `\x1b[3m${text}\x1b[23m` : text),
  });
  const pendingReply = (fields: Partial<PendingReply> = {}): PendingReply => ({
    threadId: "t1",
    queuedAt: 5_000,
    text: "use sqlite",
    ...fields,
  });

  test("a pending reply paints muted italic with its age at 85 and 120", () => {
    vi.useFakeTimers();
    try {
      const board = createBoard();
      open(board, "One", "Which store?", 1_000);
      const queuedAt = Date.now() - 12_000;
      for (const width of [85, 120]) {
        const h = harness({
          board,
          theme: emTheme,
          markdown: sgrMarkdown,
          pendingReplies: () => [pendingReply({ queuedAt })],
        });
        const lines = h.view.render(width);
        const text = rightText(lines);
        expect(text).toContain("Operator · ");
        expect(text).toContain("queued for: 12s");
        const divider = dividerColumn(lines);
        expect(lines.find(line => plain(line).slice(divider + 1).includes("use sqlite"))).toContain("\x1b[3m");
      }
    } finally {
      vi.useRealTimers();
    }
  });

  test("an empty band renders exactly as a conversation without one", () => {
    const board = createBoard();
    open(board, "One", "Which store?", 1_000);
    const before = harness({ board, theme: emTheme, markdown: sgrMarkdown }).view.render(120);
    const after = harness({
      board,
      theme: emTheme,
      markdown: sgrMarkdown,
      pendingReplies: () => [],
    }).view.render(120);
    expect(after.join("\n")).toBe(before.join("\n"));
    expect(rightText(after)).not.toContain("queued for:");
    expect(after.some(line => line.includes("\x1b[3m"))).toBe(false);
  });

  test("a pending age advances once the second turns", () => {
    vi.useFakeTimers();
    try {
      const board = createBoard();
      open(board, "One", "Which store?", 1_000);
      const queuedAt = Date.now() - 12_000;
      const h = harness({
        board,
        theme: emTheme,
        markdown: sgrMarkdown,
        pendingReplies: () => [pendingReply({ queuedAt })],
      });
      expect(rightText(h.view.render(120))).toContain("queued for: 12s");
      vi.advanceTimersByTime(3_000);
      expect(rightText(h.view.render(120))).toContain("queued for: 15s");
    } finally {
      vi.useRealTimers();
    }
  });

  test("the conversation stays cached within the second a pending age is bucketed to", () => {
    vi.useFakeTimers();
    try {
      // Land just past a wall-clock second so the advance below stays inside one bucket.
      vi.advanceTimersByTime(1_000 - (Date.now() % 1_000) + 10);
      const board = createBoard();
      open(board, "One", "Which store?", 1_000);
      const queuedAt = Date.now() - 12_000;
      const h = harness({
        board,
        theme: emTheme,
        markdown: sgrMarkdown,
        pendingReplies: () => [pendingReply({ queuedAt })],
      });
      const first = h.view.render(120);
      expect(rightText(first)).toContain("queued for: 12s");
      vi.advanceTimersByTime(500);
      // Same second, same descriptor: the cached lines are reused, age and all.
      expect(h.view.render(120)).toEqual(first);
      vi.advanceTimersByTime(600);
      // The next second rebuilds, and the age is read at that render's own clock.
      expect(rightText(h.view.render(120))).toContain("queued for: 13s");
    } finally {
      vi.useRealTimers();
    }
  });

  test("a pending form answer paints its values dark italic", () => {
    const board = createBoard();
    open(board, "One", "Which store?", 1_000);
    const lines = harness({
      board,
      theme: emTheme,
      markdown: sgrMarkdown,
      pendingReplies: () => [pendingReply({ queuedAt: 8_000, text: "store: redis", data: { store: "redis" } })],
    }).view.render(120);
    const divider = dividerColumn(lines);
    const right = (needle: string): string | undefined =>
      lines.find(line => plain(line).slice(divider + 1).includes(needle));
    expect(rightText(lines)).toContain("answers:");
    expect(rightText(lines)).toContain("store: redis");
    expect(right("answers:")).toContain("\x1b[3m");
    expect(right("store: redis")).toContain("\x1b[3m");
  });

  test("a message delivered after it was queued renders above the pending band", () => {
    const board = createBoard();
    open(board, "One", "Which store?", 1_000);
    post(board, "t1", "landed", 2_000);
    const h = harness({
      board,
      theme: emTheme,
      markdown: sgrMarkdown,
      pendingReplies: () => [pendingReply({ queuedAt: 3_000, text: "still waiting" })],
    });
    const text = rightText(h.view.render(120));
    expect(text.indexOf("landed")).toBeGreaterThanOrEqual(0);
    expect(text.indexOf("landed")).toBeLessThan(text.indexOf("still waiting"));
  });

  test("a pending review request draws a notice row with its age", () => {
    vi.useFakeTimers();
    try {
      const board = createBoard();
      open(board, "One", "Which store?", 1_000);
      const h = harness({
        board,
        theme: emTheme,
        markdown: sgrMarkdown,
        pendingReplies: () => [pendingReply({ queuedAt: Date.now() - 12_000, text: REVIEW_ROW, notice: "review" })],
      });
      expect(rightText(h.view.render(120))).toContain("ⓘ review requested · queued for: 12s");
    } finally {
      vi.useRealTimers();
    }
  });

  test("the pending band is never a message", () => {
    const board = createBoard();
    const id = open(board, "One", "Which store?", 1_000);
    const h = harness({
      board,
      theme: emTheme,
      markdown: sgrMarkdown,
      pendingReplies: () => [pendingReply({ queuedAt: 2_000 })],
    });
    h.view.render(120);
    expect(board.threads.get(id)!.messages.map(message => message.text)).toEqual(["Which store?"]);
    expect(summaryText(board.threads.get(id)!)).toBe("Director: Which store?");
  });

  test("a plan card still says waiting for you while its decision is pending", () => {
    const board = createBoard();
    const opened = buildOpenEvent(board, "Auth refresh", "plan it", undefined, 1_000, {
      path: "local://Auth-refresh-plan.md",
    });
    applyEvent(board, opened);
    const id = opened.id;
    applyEvent(board, buildProposeEvent(id, "local://Auth-refresh-plan.md", "Plan: body", planChoiceHtml(), 2_000));
    const thread = board.threads.get(id)!;
    expect(thread.planStage).toBe("review");
    expect(threadStatus(thread, undefined)).toEqual({ text: "waiting for you", live: false, highlight: true });
    const h = harness({
      board,
      theme: emTheme,
      markdown: sgrMarkdown,
      initialThreadId: id,
      pendingReplies: () => [pendingReply({ queuedAt: 3_000, text: "execute the plan", data: { decision: "execute" } })],
    });
    expect(plain(h.view.render(120).join("\n"))).toContain("waiting for you");
    expect(board.threads.get(id)!.messages).toHaveLength(2);
  });

  test("a compaction notice draws a labelled rule, not a speaker row", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    applyEvent(board, buildPostEvent("t1", "compacted · 182.4k → 40k tokens", undefined, 2_000, COMPACTION_LABEL, "compaction"));
    expect(summaryText(board.threads.get("t1")!)).toBe("compacted · 182.4k → 40k tokens");
    for (const width of [85, 120, 160]) {
      const lines = harness({ board, theme: speakerTheme }).view.render(width);
      const text = rightText(lines);
      expect(text).toContain("ⓘ compacted · 182.4k → 40k tokens");
      expect(text).not.toContain("Compaction · ");
      const row = lines.find(line => plain(line).includes("ⓘ compacted"))!;
      // A rule frames the label, which wears one muted SGR instead of a hashed speaker gradient.
      expect(plain(row)).toContain("─── ⓘ compacted");
      expect(labelSgrs(row, "compacted")).toEqual(Array(9).fill(`\x1b[38;5;${FRAME_COLORS.muted}m`));
      expect(conversationBoundary(lines)).toBeGreaterThan(0);
      for (const line of lines) expect(visibleWidth(line)).toBe(width);
    }
  });

  test("update and review requests draw as notices, never as operator rows", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    applyEvent(board, buildReplyEvent("t1", "status update requested", 2_000, undefined, "update"));
    applyEvent(board, buildReplyEvent("t1", REVIEW_ROW, 3_000, undefined, "review"));
    const lines = harness({ board }).view.render(120);
    const text = rightText(lines);
    expect(text).toContain("ⓘ status update requested");
    expect(text).toContain("ⓘ review requested");
    expect(text).not.toContain("Operator · ");
    expect(text).not.toContain(REVIEW_REQUEST);
  });

  test("a reply typed while the form is open keeps the note out of the operator's words", () => {
    const board = createBoard();
    open(board, "One", "Which?", 1_000, FORM_HTML);
    applyEvent(board, buildReplyEvent("t1", formatFormInput("use sqlite"), 2_000));
    const thread = board.threads.get("t1")!;
    expect(summaryText(thread)).toBe("Operator: use sqlite");
    const lines = harness({ board }).view.render(120);
    const text = rightText(lines);
    const words = lines.find(line => plain(line).includes("use sqlite"))!;
    expect(plain(words)).not.toContain("update the form");
    expect(text).toContain("ⓘ typed while the form is open");
  });

  test("bare markup lines never paint in the conversation", () => {
    const board = createBoard();
    open(board, "One", "<system-reminder>\nKeep working.\n</system-reminder>", 1_000);
    const lines = harness({ board }).view.render(120);
    const text = rightText(lines);
    expect(text).toContain("Keep working.");
    expect(text).not.toContain("<system-reminder>");
    // A markup-only post draws no header at all.
    post(board, "t1", "<vibe-mode>", 2_000);
    const after = harness({ board }).view.render(120);
    expect(rightText(after).match(/Director · /g) ?? []).toHaveLength(1);
  });

  test("a long persisted notice wraps inside the rule frame with aligned continuation rows", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const text = `compacted · ${"context detail words ".repeat(16)}final context line.`;
    applyEvent(board, buildPostEvent("t1", text, undefined, 2_000, COMPACTION_LABEL, "compaction"));
    const rows = conversationLines(
      board.threads.get("t1")!,
      60,
      identityTheme.fg,
      (body, textStyle) => plainMarkdown(body, 58),
      2_000,
      identityTheme,
    );
    const noticeRows = rows.filter(row => plain(row).startsWith("  ──"));
    expect(noticeRows.length).toBeGreaterThan(1);
    expect(plain(noticeRows[0]!)).toContain("  ── ⓘ compacted");
    expect(plain(noticeRows[0]!)).not.toContain("final context line.");
    expect(plain(noticeRows[1]!)).toMatch(/^  ──   \S/);
    const joined = noticeRows.map(row => plain(row)).join(" ");
    expect(joined).toContain("final context line.");
    expect(joined).not.toContain("…");
    for (const row of noticeRows) expect(visibleWidth(row)).toBe(60);
  });

  test("a narrow pane wraps a notice instead of truncating it", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    applyEvent(board, buildPostEvent("t1", "compacted · 182.4k → 40k tokens", undefined, 2_000, COMPACTION_LABEL, "compaction"));
    for (const width of [24, 12]) {
      const rows = conversationLines(
        board.threads.get("t1")!,
        width,
        identityTheme.fg,
        (text, textStyle) => plainMarkdown(text, width - 2),
        2_000,
        identityTheme,
      );
      const start = rows.findIndex(row => plain(row).includes("ⓘ"));
      expect(start).toBeGreaterThanOrEqual(0);
      const noticeRows = rows.slice(start);
      const joined = noticeRows.map(row => plain(row)).join(" ");
      const compact = joined.replace(/[─\s]/g, "");
      expect(compact).toBe("ⓘcompacted·182.4k→40ktokens");
      expect(joined).toContain("tokens");
      expect(joined).not.toContain("…");
      for (const row of noticeRows) expect(visibleWidth(row)).toBeLessThanOrEqual(width);
      if (width === 24) {
        expect(plain(noticeRows[0]!)).toMatch(/^  ── ⓘ compacted/);
        expect(plain(noticeRows[1]!)).toMatch(/^  ──   /);
        expect(noticeRows.length).toBeGreaterThan(1);
      } else {
        expect(plain(noticeRows[0]!)).toMatch(/^  ⓘ /);
        expect(plain(noticeRows[1]!)).toMatch(/^    \S/);
        expect(noticeRows.length).toBeGreaterThan(1);
      }
    }
  });

  test("a wide-glyph notice wraps by display cells without losing text", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const text = "通知：上下文已压缩😀😀这是一条很长的中文通知用于检查宽字符换行。";
    applyEvent(board, buildPostEvent("t1", text, undefined, 2_000, "Context", "compaction"));
    const rows = conversationLines(
      board.threads.get("t1")!,
      30,
      identityTheme.fg,
      (body, textStyle) => plainMarkdown(body, 28),
      2_000,
      identityTheme,
    );
    const noticeRows = rows.filter(row => plain(row).startsWith("  ──"));
    expect(noticeRows.length).toBeGreaterThan(1);
    expect(plain(noticeRows[0]!)).toContain("ⓘ 通知：");
    expect(noticeRows.map(row => plain(row)).join("")).not.toContain("…");
    expect(noticeRows.map(row => plain(row).replace(/[─\s]/g, "")).join("")).toBe(`ⓘ${text}`);
    for (const row of noticeRows) expect(visibleWidth(row)).toBe(30);
  });

  test("speaker gradient falls back to single-color labels when the theme cannot resolve hexes", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const irc = [
      ircThread([
        { author: "operator", text: "one", at: 2_000, label: "Director" },
        { author: "operator", text: "two", at: 2_100, label: "Operator" },
        { author: "operator", text: "three", at: 2_200, label: "Advisor" },
      ]),
    ];
    const accent = "\x1b[38;5;33m";
    const userMessage = "\x1b[38;5;45m";
    const warning = "\x1b[38;5;250m";
    const unset = fakeTheme({ hex: () => "", fg: speakerTheme.fg });
    const lines = harness({ board, ircThreads: () => irc, theme: unset, initialThreadId: "0-Explore" }).view.render(120);
    const directorLine = lines.find(row => plain(row).includes("Director · "))!;
    const operatorLine = lines.find(row => plain(row).includes("Operator · "))!;
    const advisorLine = lines.find(row => plain(row).includes("Advisor · "))!;
    expect(labelSgrs(directorLine, "Director")).toEqual(Array(8).fill(accent));
    expect(labelSgrs(operatorLine, "Operator")).toEqual(Array(8).fill(userMessage));
    expect(labelSgrs(advisorLine, "Advisor")).toEqual(Array(7).fill(warning));
    expect(rightText(lines)).toContain("Director · ");
    const broken = fakeTheme({
      hex: () => {
        throw new Error("no theme");
      },
      fg: speakerTheme.fg,
    });
    const brokenLines = harness({ board, ircThreads: () => irc, theme: broken, initialThreadId: "0-Explore" }).view.render(120);
    expect(labelSgrs(brokenLines.find(row => plain(row).includes("Director · "))!, "Director")).toEqual(Array(8).fill(accent));
    expect(labelSgrs(brokenLines.find(row => plain(row).includes("Operator · "))!, "Operator")).toEqual(
      Array(8).fill(userMessage),
    );
    expect(labelSgrs(brokenLines.find(row => plain(row).includes("Advisor · "))!, "Advisor")).toEqual(Array(7).fill(warning));
  });

  test("Decision rows print as Decision with the violet speaker palette", () => {
    const board = createBoard();
    const id = open(board, "One", "first", 1_000);
    applyEvent(board, buildDecisionEvent(id, "await", "Does this reply stop for Operator input (70%)? Yes (70%)", 2_000));
    const thread = board.threads.get(id)!;
    const rows = conversationLines(
      thread,
      80,
      speakerTheme.fg,
      (body, textStyle) => sgrMarkdown(body, 76, speakerTheme, textStyle),
      3_000,
      speakerTheme,
    );
    const lineIndex = rows.findIndex(row => plain(row).includes("Decision · "));
    expect(lineIndex).toBeGreaterThanOrEqual(0);
    const line = rows[lineIndex]!;
    expect(rows.slice(lineIndex, lineIndex + 2).map(plain).join("\n")).toContain(
      "Does this reply stop for Operator input (70%)? Yes (70%)",
    );
    expect(labelSgrs(line, "Decision")).toHaveLength(8);
    expect(new Set(labelSgrs(line, "Decision")).size).toBe(8);
    const ansi = (hex: string): string => fgSgr(hex, "truecolor");
    expect(labelSgrs(line, "Decision")[0]!).toBe(ansi("#b9a8ff"));
    expect(labelSgrs(line, "Decision").at(-1)).toBe(ansi("#6a52c9"));
    // Without resolvable hexes the label falls back to the borderAccent token.
    const unset = fakeTheme({ hex: () => "", fg: speakerTheme.fg });
    const fallbackRows = conversationLines(
      thread,
      80,
      unset.fg,
      (body, textStyle) => plainMarkdown(body, 76),
      3_000,
      unset,
    );
    const fallbackLine = fallbackRows.find(row => plain(row).includes("Decision · "))!;
    expect(labelSgrs(fallbackLine, "Decision")).toEqual(Array(8).fill("\x1b[38;5;250m"));
  });

  test("speaker paint falls back to the accent when a role token or name color throws", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const irc = [
      ircThread([
        { author: "operator", text: "one", at: 2_000, label: "Director" },
        { author: "operator", text: "two", at: 2_100, label: "Operator" },
        { author: "operator", text: "three", at: 2_200, label: "Explore" },
      ]),
    ];
    const accent = "\x1b[38;5;33m";
    const throwing = fakeTheme({
      has: () => true,
      hex: () => "",
      fg: (color: string, text: string) => {
        if (color === "userMessageText") throw new Error("unknown color");
        return `\x1b[38;5;${color === "accent" ? 33 : color === "muted" ? 240 : 250}m${text}\x1b[39m`;
      },
    });
    const withThrowing = harness({
      board,
      ircThreads: () => irc,
      theme: throwing,
      initialThreadId: "0-Explore",
    });
    const fallback = withThrowing.view.render(120);
    const divider = dividerColumn(fallback);
    const operatorLine = fallback[rightRow(fallback, "Operator · ")]!;
    const operatorCol = divider + 1 + plain(operatorLine).slice(divider + 1, -1).indexOf("Operator");
    expect(sgrAt(operatorLine, operatorCol)).toBe(accent);
    const noAccent = fakeTheme({
      has: () => true,
      hex: () => {
        throw new Error("theme unavailable");
      },
      fg: throwing.fg,
    });
    const withNoAccent = harness({
      board,
      ircThreads: () => irc,
      theme: noAccent,
      initialThreadId: "0-Explore",
    });
    const noAccentLines = withNoAccent.view.render(120);
    const exploreLine = noAccentLines[rightRow(noAccentLines, "Explore · ")]!;
    const exploreCol = divider + 1 + plain(exploreLine).slice(divider + 1, -1).indexOf("Explore");
    expect(sgrAt(exploreLine, exploreCol)).toBe(accent);
  });

  test("a Worker thread hides review and reply hints but keeps its steering input", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const irc = [ircThread([{ author: "operator", text: "hi", at: 2_000, label: "Director" }])];
    const h = harness({ board, ircThreads: () => irc, createThread: () => ({ ok: true, id: "t9" }), initialThreadId: "0-Explore" });
    h.view.render(120);
    expect(h.view.selectedThreadId).toBe("0-Explore");
    const lines = h.view.render(120);
    expect(plain(lines[0]!)).not.toContain("C-");
    const footer = footerText(lines);
    expect(footer).not.toContain("C-r review & close");
    expect(footer).toContain("C-n new");
    expect(footer).not.toContain("enter or type reply");
    expect(footer).toContain("enter or type to steer");
    expect(footer).toContain("↑/↓ select > tab pane");
    expect(footer).toContain("esc exit");
    expect(plain(lines[0]!)).not.toContain("0-Explore");
  });

  test("typing and enter on a Worker thread steer the worker through the seam", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const irc = [ircThread([{ author: "operator", text: "hi", at: 2_000, label: "Director" }])];
    const h = harness({ board, ircThreads: () => irc, initialThreadId: "0-Explore" });
    h.view.render(120);
    for (const char of "tighten it") h.view.handleInput(char);
    expect(h.view.focus).toBe("input");
    h.view.handleInput("\r");
    expect(h.steers).toEqual([["0-Explore", "tighten it"]]);
    expect(h.sent).toEqual([]);
    expect(h.saved).toEqual([]);
    // The editor cleared and the placeholder is back.
    const lines = h.view.render(120).join("\n");
    expect(lines).toContain("Steer this worker (via the director)");
    expect(lines).not.toContain("tighten it");
  });

  test("a failed steer restores the text and shows the error", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const irc = [ircThread([{ author: "operator", text: "hi", at: 2_000, label: "Director" }])];
    const h = harness({
      board,
      ircThreads: () => irc,
      initialThreadId: "0-Explore",
      sendIrcSteer: () => ({ ok: false, error: "ViBoard: Worker thread 0-Explore is gone; nothing was sent." }),
    });
    h.view.render(120);
    for (const char of "steer this") h.view.handleInput(char);
    h.view.handleInput("\r");
    const lines = h.view.render(120);
    expect(rightText(lines)).toContain("steer this");
    // The error is a notice row in the IRC thread's conversation, clipped to the pane.
    expect(rightText(lines)).toContain("ViBoard: Worker thread 0-Explore is gone");
    expect(plain(lines.at(-1)!)).not.toContain("ViBoard");
  });

  test("enter and tab reach the steering input on a Worker thread", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const irc = [ircThread([{ author: "operator", text: "hi", at: 2_000, label: "Director" }])];
    const h = harness({ board, ircThreads: () => irc, initialThreadId: "0-Explore" });
    h.view.render(120);
    expect(h.view.focus).toBe("threads");
    h.view.handleInput("\r");
    expect(h.view.focus).toBe("input");
    h.view.handleInput("\t");
    expect(h.view.focus).toBe("stream");
    h.view.handleInput("\t");
    expect(h.view.focus).toBe("threads");
    h.view.handleInput("\t");
    expect(h.view.focus).toBe("conversation");
    h.view.handleInput("\t");
    expect(h.view.focus).toBe("input");
  });

  test("ctrl-r is inert and a removed Worker thread reselects a board thread", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 1_000);
    const irc = [ircThread([{ author: "operator", text: "hi", at: 2_000, label: "Director" }])];
    const h = harness({ board, ircThreads: () => irc, initialThreadId: "0-Explore" });
    h.view.render(120);
    expect(h.view.selectedThreadId).toBe("0-Explore");
    h.view.handleInput("\x12");
    expect(h.sent).toEqual([]);
    // The run ends: the mirror disappears and the board falls back to its own thread.
    irc.length = 0;
    h.view.render(120);
    expect(h.view.selectedThreadId).toBe(t1);
  });
});

describe("plan threads", () => {
  const planPath = "local://auth-refresh-plan.md";

  function planBoard(): BoardState {
    const board = createBoard();
    applyEvent(board, buildOpenEvent(board, "Auth refresh", "plan it", undefined, 10, { path: planPath }));
    return board;
  }

  function reviewBoard(): BoardState {
    const board = planBoard();
    applyEvent(board, buildProposeEvent("t1", planPath, "Plan: body", '<form><input name="a"></form>', 20));
    return board;
  }

  test("a plan thread shows the round since the revision landed, a topic thread every message", () => {
    const planHtml = '<form><input name="a"></form>';
    const board = createBoard();
    applyEvent(board, buildOpenEvent(board, "Auth refresh", "plan it", undefined, 10, { path: planPath }));
    applyEvent(board, buildProposeEvent("t1", planPath, "Plan: v1\n\nOLD-PLAN-BODY", planHtml, 20));
    const h = harness({ board });
    const rounds = (): string => rightText(h.view.render(120));
    const refinements = (text: string): number => (text.match(/decision: refine/g) ?? []).length;
    const before = rounds();
    expect(before).toContain("OLD-PLAN-BODY");
    expect(before).toContain("plan it");
    // A refinement resets nothing while its revision is still being drafted.
    applyEvent(board, buildReplyEvent("t1", "Add a rollback step.", 30, { decision: "refine" }));
    const drafting = rounds();
    expect(drafting).toContain("OLD-PLAN-BODY");
    expect(refinements(drafting)).toBe(1);
    // The posted revision snaps the window to that refinement: the earlier round is gone.
    applyEvent(board, buildProposeEvent("t1", planPath, "Plan: v2\n\nNEW-PLAN-BODY", planHtml, 40));
    const after = rounds();
    expect(after).toContain("NEW-PLAN-BODY");
    // The refinement keeps its message, rendered as answers rather than prose.
    expect(after).toContain("decision: refine");
    expect(after).not.toContain("OLD-PLAN-BODY");
    expect(after).not.toContain("plan it");
    // A second refinement still awaiting its revision leaves the last round's start in place.
    applyEvent(board, buildReplyEvent("t1", "Also cover the token refresh.", 50, { decision: "refine" }));
    const redrafting = rounds();
    expect(redrafting).toContain("NEW-PLAN-BODY");
    expect(refinements(redrafting)).toBe(2);
    // Its revision moves the window forward: only the newer refinement round remains.
    applyEvent(board, buildProposeEvent("t1", planPath, "Plan: v3\n\nTHIRD-PLAN-BODY", planHtml, 60));
    const next = rounds();
    expect(next).toContain("THIRD-PLAN-BODY");
    expect(refinements(next)).toBe(1);
    expect(next).not.toContain("NEW-PLAN-BODY");
    // A non-refine operator reply never moves the window.
    applyEvent(board, buildReplyEvent("t1", "go ahead", 70, { decision: "execute" }));
    const decided = rounds();
    expect(decided).toContain("THIRD-PLAN-BODY");
    expect(decided).toContain("decision: execute");
    expect(refinements(decided)).toBe(1);
    expect(decided).not.toContain("NEW-PLAN-BODY");
    const topicBoard = createBoard();
    const t1 = open(topicBoard, "Topic", "FIRST-MESSAGE", 10);
    post(topicBoard, t1, "SECOND-MESSAGE", 20);
    applyEvent(topicBoard, buildReplyEvent(t1, "MY-ANSWER", 30));
    post(topicBoard, t1, "THIRD-MESSAGE", 40);
    const topicText = rightText(harness({ board: topicBoard }).view.render(120));
    for (const text of ["FIRST-MESSAGE", "MY-ANSWER", "THIRD-MESSAGE"]) expect(topicText).toContain(text);
  });

  test("plan card paints the PLAN type token accent and the subject text", () => {
    const accent = `\x1b[38;5;${FRAME_COLORS.accent!}m`;
    const muted = `\x1b[38;5;${FRAME_COLORS.muted!}m`;
    const text = `\x1b[38;5;${FRAME_COLORS.text!}m`;
    const now = 30;
    const drafting = cardLines(planBoard().threads.get("t1")!, false, 45, frameTheme.fg, now)[0]!;
    expect(drafting).toContain(`${muted}  \x1b[39m${muted}[t1]\x1b[39m ${accent}PLAN\x1b[39m ${muted}Auth refresh\x1b[39m`);
    const reviewing = cardLines(reviewBoard().threads.get("t1")!, false, 45, frameTheme.fg, now)[0]!;
    expect(reviewing).toContain(`${muted}  \x1b[39m${muted}[t1]\x1b[39m ${accent}PLAN\x1b[39m ${muted}Auth refresh\x1b[39m`);
    // The stage stays off the first line: drafting and review draw the same title text.
    expect(reviewing).not.toContain("review");
    // Selected: the marker and the type token are separate accent spans.
    const selected = cardLines(planBoard().threads.get("t1")!, true, 45, frameTheme.fg, now)[0]!;
    expect(selected.match(/\x1b\[38;5;33m/g)).toHaveLength(2);
    expect(selected).toContain(`${text}Auth refresh\x1b[39m`);
    const topicBoard = createBoard();
    const topicId = open(topicBoard, "Topic", "question", 20);
    const topicRow = cardLines(topicBoard.threads.get(topicId)!, false, 40, frameTheme.fg, now)[0]!;
    expect(topicRow).not.toContain("PLAN");
    expect(topicRow.startsWith(`${muted} `)).toBe(true);
  });

  test("a plan thread card carries the PLAN type token", () => {
    const h = harness({ board: planBoard() });
    const lines = h.view.render(120);
    expect(leftText(lines)).toContain("▌ [t1] PLAN Auth refresh");
  });

  test("plan review shows its form title and hides review action", () => {
    const h = harness({ board: reviewBoard(), createThread: () => ({ ok: true, id: "t9" }) });
    const lines = h.view.render(200);
    expect(leftText(lines)).toContain("● plan review");
    expect(plain(lines[0]!)).not.toContain("C-");
    expect(plain(lines[footerTop(lines)]!)).toContain("C-n new");
    expect(plain(lines[footerTop(lines)]!)).not.toContain("C-r review & close");
  });

  test("the footer hint names the plan review", () => {
    const h = harness({ board: reviewBoard() });
    h.view.render(120);
    h.view.handleInput("\x1b");
    const lines = h.view.render(120);
    expect(plain(lines[footerTop(lines)]!)).toContain("C-f plan review");
  });

test("an ask form still uses the topic title and the review action", () => {
    const board = createBoard();
    open(board, "Topic", "question", 10, '<form><input name="a"></form>');
    const h = harness({ board });
    const lines = h.view.render(200);
    expect(leftText(lines)).toContain("● ask form");
    expect(plain(lines[0]!)).not.toContain("C-");
    expect(plain(lines[footerTop(lines)]!)).toContain("C-r review & close");
  });
});

test("ask and plan forms walk inside the Input pane at the operator's sizes", () => {
  const topic = createBoard();
  const topicId = open(topic, "Topic", "question", 10, FORM_HTML);
  const plan = createBoard();
  const planOpen = buildOpenEvent(plan, "Plan", "plan it", undefined, 10, { path: "local://auth-plan.md" });
  applyEvent(plan, planOpen);
  applyEvent(plan, buildProposeEvent(planOpen.id, "local://auth-plan.md", "body", planChoiceHtml(), 20));
  const status = () => ({ cwd: "/tmp/viboard", sessionName: "split-probe" });
  const cases = [
    ["topic", topic, topicId, "answered", ["Which database?", "SQLite", "Postgres", "Other"]],
    ["plan", plan, planOpen.id, "answered", ["Execute the plan now", "Refine the plan", "Save the plan and stop", "Feedback for refine"]],
  ] as const;
  for (const [name, board, id, title, controls] of cases) {
    for (const [width, rows] of [[85, 27], [120, 40]] as const) {
      const h = harness({
        board,
        rows,
        status,
        theme: frameTheme,
        drafts: new Map([[id, "saved draft"]]),
        initialThreadId: id,
        initialFocus: "threads",
        stream: () => ({
          blocks: [{ id: 1, kind: "text" as const, text: "stream stays visible" }],
          active: true,
          updatedAt: 1,
        }),
      });
      const lines = h.view.render(width);
      const boundary = conversationBoundary(lines);
      expect(boundary).toBeGreaterThan(0);
      expect(rightRow(lines, title)).toBeGreaterThan(boundary);
      expect(leftText(lines)).toContain("stream stays visible");
      for (const line of lines) expect(visibleWidth(line)).toBe(width);
      // Every control stays reachable: ↓ walks the form and the dialog scrolls inside the pane.
      const pages: string[] = [];
      for (let step = 0; step < 14; step += 1) {
        const frame = h.view.render(width);
        expect(conversationBoundary(frame)).toBe(boundary);
        const divider = dividerColumn(frame);
        // The raw right column: a moving accent counts as a page change too.
        const right = inner(frame)
          .map(line => sliceWithWidth(line, divider + 1, Math.max(0, visibleWidth(line) - divider - 2)))
          .join("\n");
        if (pages.at(-1) === right) break;
        pages.push(right);
        h.view.handleInput("\x1b[B");
      }
      expect(pages.length).toBeGreaterThan(1);
      const text = plain(pages.join("\n"));
      expect(text).not.toContain("Reply to this thread");
      for (const control of controls) expect(text, `${name} ${width}x${rows}: ${control}`).toContain(control);
      // Submit sits below the fold on a short body; the host's ⏎ submit key still submits.
      // Leaving the form restores the composer and its saved text in the same split.
      h.view.handleInput("\x1b");
      const restored = h.view.render(width);
      expect(conversationBoundary(restored)).toBe(boundary);
      expect(rightText(restored)).toContain("saved draft");
      expect(rightText(restored)).toContain("❯");
      expect(leftText(restored)).toContain("stream stays visible");
    }
  }
});

describe("form pane", () => {
  const TEXT_FORM = [
    "<form><p>Your answer</p>",
    '<label>Notes <input type="text" name="notes"></label>',
    "</form>",
  ].join("");

  /** Click the first board row showing `text`, in whichever column draws it. */
  const clickRow = (view: BoardView, text: string): void => {
    const lines = view.render(120);
    const divider = dividerColumn(lines);
    const index = lines.findIndex(line => plain(line).includes(text));
    expect(index).toBeGreaterThan(0);
    const row = plain(lines[index]!);
    const col = row.slice(0, divider).includes(text) ? 4 : divider + 3;
    view.handleInput(`\x1b[<0;${col};${index + 1}M`);
  };

  test("typing into a visible form's text field keeps every keystroke and paints it", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Notes?", 10, TEXT_FORM);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input" });
    h.view.render(120);
    expect(h.view.focus).toBe("input");
    const before = h.renders();
    h.view.handleInput("a");
    h.view.handleInput("b");
    // The edit repaints through the form's onChange: both keys are drawn, none reached the composer.
    expect(h.renders()).toBeGreaterThan(before);
    const shown = plain(h.view.render(120).join("\n"));
    expect(shown).toContain("ab");
    expect(h.sent).toEqual([]);
  });

  test("a blank text field is not counted as answered, but a typed one is", () => {
    const form = [
      "<form>",
      '<label><input type="radio" name="db" value="sqlite"> SQLite</label>',
      '<label><input type="radio" name="db" value="postgres"> Postgres</label>',
      '<label>Notes <input type="text" name="notes"></label>',
      "</form>",
    ].join("");
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, form);
    const h = harness({ board, rows: 63, initialThreadId: t1, initialFocus: "input" });
    expect(plain(h.view.render(120).join("\n"))).toContain("0 of 2 answered");
    h.view.handleInput(" ");
    // The radio is answered; the blank text field beside it is not.
    expect(plain(h.view.render(120).join("\n"))).toContain("1 of 2 answered");
    clickRow(h.view, "Notes");
    h.view.handleInput("x");
    expect(plain(h.view.render(120).join("\n"))).toContain("2 of 2 answered");
  });

  test("a prefilled text default counts as answered", () => {
    const board = createBoard();
    const t1 = open(
      board,
      "One",
      "Notes?",
      10,
      '<form><label>Notes <input type="text" name="notes" value="prefilled"></label></form>',
    );
    const h = harness({ board, rows: 63, initialThreadId: t1, initialFocus: "input" });
    expect(plain(h.view.render(120).join("\n"))).toContain("1 of 1 answered");
  });

  const SWITCH_FORM = [
    "<form><p>Deployment</p>",
    '<label><input type="radio" name="db" value="sqlite"> SQLite</label>',
    '<label><input type="radio" name="db" value="postgres"> Postgres</label>',
    '<label>Note <input type="text" name="note"></label>',
    "</form>",
  ].join("");

  test("answers survive a switch to another thread and back", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, SWITCH_FORM);
    open(board, "Two", "Plain thread", 20);
    const h = harness({ board, rows: 63, initialThreadId: t1, initialFocus: "input" });
    h.view.render(120);
    tabToForm(h.view);
    clickRow(h.view, "Postgres");
    clickRow(h.view, "Note");
    for (const char of "keep me") h.view.handleInput(char);
    expect(rightText(h.view.render(120))).toContain("keep me");
    // Away to a thread with no form, and back: the rebuilt form restores the answers.
    clickRow(h.view, "Two");
    h.view.render(120);
    clickRow(h.view, "One");
    const restored = rightText(h.view.render(120));
    expect(restored).toContain("keep me");
    expect(restored).toContain("◉ Postgres");
    tabToForm(h.view);
    clickRow(h.view, "Submit");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.sentForms).toEqual([[t1, { db: "postgres", note: "keep me" }]]);
  });

  test("a replacement form keeps the answers it still asks", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, SWITCH_FORM);
    const h = harness({ board, rows: 63, initialThreadId: t1, initialFocus: "input" });
    h.view.render(120);
    tabToForm(h.view);
    clickRow(h.view, "Postgres");
    clickRow(h.view, "Note");
    for (const char of "keep me") h.view.handleInput(char);
    post(board, t1, "revised", 30, [
      "<form><p>Deployment, revised</p>",
      '<label><input type="radio" name="db" value="postgres"> Postgres</label>',
      '<label><input type="radio" name="db" value="sqlite"> SQLite</label>',
      '<label>Region <input type="text" name="region"></label>',
      "</form>",
    ].join(""));
    const shown = rightText(h.view.render(120));
    expect(shown).toContain("Deployment, revised");
    // Value-matched, though the options are now in the other order; the dropped field is gone.
    expect(shown).toContain("◉ Postgres");
    expect(shown).not.toContain("keep me");
    tabToForm(h.view);
    clickRow(h.view, "Submit");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.sentForms).toEqual([[t1, { db: "postgres", region: "" }]]);
  });

  test("the automatic Other row takes two keystrokes through the board", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, FORM_HTML);
    const h = harness({ board, rows: 63, initialThreadId: t1, initialFocus: "input" });
    h.view.render(120);
    // SQLite, Postgres, then the automatic Other row and its editor.
    h.view.handleInput("\x1b[B");
    h.view.handleInput("\x1b[B");
    h.view.handleInput("m");
    h.view.handleInput("y");
    expect(plain(h.view.render(120).join("\n"))).toContain("my");
    expect(h.sentForms).toEqual([]);
  });

  const CHECKBOX_FORM = [
    "<form><p>Which extras?</p>",
    '<label><input type="checkbox" name="extras" value="logs"> Logs</label>',
    '<label><input type="checkbox" name="extras" value="metrics"> Metrics</label>',
    "</form>",
  ].join("");

  /** A form open on `t1` with the Input pane focused, one frame drawn. */
  const formHarness = (html: string): Harness => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, html);
    const h = harness({ board, rows: 63, initialThreadId: t1, initialFocus: "input" });
    h.view.render(120);
    return h;
  };

  /** Two downs land on the automatic Other row of a two-option group. */
  const toOther = (h: Harness): void => {
    h.view.handleInput("\x1b[B");
    h.view.handleInput("\x1b[B");
  };

  test("a form question decodes entities the host parser does not know", () => {
    const html = [
      '<form><p>Scale 8&rarr;10</p><input name="scale" type="text">',
      '<p>&amp;rarr; literal</p><input name="literal" type="text">',
      '<label>Title 8&rarr;10 <input name="title" type="text"></label>',
      '<label>PR 344 — its diff is one line: <code>parallel: 8&rarr;10</code> <input name="code" type="text"></label></form>',
    ].join("");
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, html);
    const shown = rightText(harness({ board, rows: 90, initialThreadId: t1, initialFocus: "input" }).view.render(120));
    expect(shown).toContain("parallel: 8→10");
    expect(shown).toContain("Title 8→10");
    expect(shown).toContain("Scale 8→10");
    expect(shown).toContain("&rarr; literal");
    expect(shown).not.toContain("8&rarr;10");
  });

  test("a radio group's Other row checks itself only once its text is typed", async () => {
    const h = formHarness(FORM_HTML);
    toOther(h);
    expect(rightText(h.view.render(120))).toContain("○ Other");
    for (const char of "manual") h.view.handleInput(char);
    const shown = rightText(h.view.render(120));
    expect(shown).toContain("◉ Other");
    expect(shown).toContain("manual");
    // Enter steps to Submit now; the second Enter submits.
    h.view.handleInput("\r");
    h.view.handleInput("\r");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.sentForms).toEqual([["t1", { db: "manual" }]]);
  });

  test("landing on an empty Other row submits no Other value", async () => {
    const h = formHarness(FORM_HTML);
    toOther(h);
    expect(rightText(h.view.render(120))).toContain("○ Other");
    // Enter steps to Submit now; the second Enter submits.
    h.view.handleInput("\r");
    h.view.handleInput("\r");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.sentForms).toEqual([["t1", {}]]);
  });

  test("clearing a radio group's Other text unchecks its row and sends no answer", async () => {
    const h = formHarness(FORM_HTML);
    toOther(h);
    for (const char of "manual") h.view.handleInput(char);
    expect(rightText(h.view.render(120))).toContain("◉ Other");
    for (let step = 0; step < 6; step += 1) h.view.handleInput("\x7f");
    expect(rightText(h.view.render(120))).toContain("○ Other");
    // Enter steps to Submit now; the second Enter submits.
    h.view.handleInput("\r");
    h.view.handleInput("\r");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.sentForms).toEqual([["t1", {}]]);
  });

  test("picking a radio option after typing Other clears the typed answer", async () => {
    const h = formHarness(FORM_HTML);
    toOther(h);
    for (const char of "manual") h.view.handleInput(char);
    // Up out of the editor, then up to SQLite, and Enter picks it.
    h.view.handleInput("\x1b[A");
    h.view.handleInput("\x1b[A");
    h.view.handleInput("\r");
    const shown = rightText(h.view.render(120));
    expect(shown).toContain("◉ SQLite");
    expect(shown).toContain("○ Other");
    expect(shown).not.toContain("manual");
    h.view.handleInput("\r");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.sentForms).toEqual([["t1", { db: "sqlite" }]]);
  });

  test("a checkbox group's Other text checks its row and joins the submitted array", async () => {
    const h = formHarness(CHECKBOX_FORM);
    h.view.handleInput(" ");
    toOther(h);
    for (const char of "manual") h.view.handleInput(char);
    const checked = h.deps.theme.symbols.symbol("checkbox.checked");
    expect(rightText(h.view.render(120))).toContain(`${checked} Other`);
    // Enter steps to Submit now; the second Enter submits.
    h.view.handleInput("\r");
    h.view.handleInput("\r");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.sentForms).toEqual([["t1", { extras: ["logs", "manual"] }]]);
  });

  test("emptying a checkbox group's Other text unchecks its row", async () => {
    const h = formHarness(CHECKBOX_FORM);
    toOther(h);
    for (const char of "manual") h.view.handleInput(char);
    const checked = h.deps.theme.symbols.symbol("checkbox.checked");
    expect(rightText(h.view.render(120))).toContain(`${checked} Other`);
    for (let step = 0; step < 6; step += 1) h.view.handleInput("\x7f");
    expect(rightText(h.view.render(120))).toContain("☐ Other");
    // Enter steps to Submit now; the second Enter submits.
    h.view.handleInput("\r");
    h.view.handleInput("\r");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.sentForms).toEqual([["t1", { extras: [] }]]);
  });

  test("a click on a radio group's Other row moves into its field without picking it", () => {
    const h = formHarness(FORM_HTML);
    clickRow(h.view, "Other");
    expect(rightText(h.view.render(120))).toContain("○ Other");
    // The cursor is in the Other editor: the first keystroke lands there and checks the row.
    h.view.handleInput("m");
    expect(rightText(h.view.render(120))).toContain("◉ Other");
  });

  test("a click on a text row focuses it without submitting, and Submit still submits", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "Notes?", 10, TEXT_FORM);
    const h = harness({ board, rows: 63, initialThreadId: t1, initialFocus: "threads" });
    h.view.render(120);
    clickRow(h.view, "Notes");
    expect(h.sentForms).toEqual([]);
    // The field block is now the cursor's: typing lands in its editor.
    h.view.handleInput("q");
    expect(plain(h.view.render(120).join("\n"))).toContain("q");
    clickRow(h.view, "Submit");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.sentForms).toEqual([[t1, { notes: "q" }]]);
  });

  test("two keystrokes with no render between them both reach a form text field", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Notes?", 10, TEXT_FORM);
    const h = harness({ board, rows: 63, initialThreadId: t1, initialFocus: "threads" });
    h.view.render(120);
    expect(h.view.focus).toBe("form");
    h.view.handleInput("a");
    h.view.handleInput("b");
    const shown = plain(h.view.render(120).join("\n"));
    expect(shown).toContain("ab");
  });

  test("a form's editor survives the paint owner rerunning between keystrokes", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Notes?", 10, TEXT_FORM);
    const h = harness({ board, rows: 63, initialThreadId: t1, initialFocus: "threads" });
    // The host paints the board inside a reactive computation: each rerun runs its cleanups.
    // A form editor node built during that paint must not be owned by it, or the rerun disposes
    // the node: its props freeze, nothing paints, and the field widget's stale snapshot gets the
    // next edit rejected.
    const tick = signal(0);
    let paint: (() => void) | undefined;
    const release = createRoot(dispose => {
      const frame = computed(() => {
        tick();
        h.view.render(120);
      });
      paint = () => frame();
      return dispose;
    });
    paint!();
    expect(h.view.focus).toBe("form");
    tick.set(1);
    paint!();
    h.view.handleInput("a");
    tick.set(2);
    paint!();
    h.view.handleInput("b");
    tick.set(3);
    paint!();
    expect(plain(h.view.render(120).join("\n"))).toContain("ab");
    release();
  });

  test("the form paints no background and starts at the Input pane's first body row", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, FORM_HTML);
    const surface = fakeTheme({
      bg: (color: string, text: string) => `\x1b[48;5;${color === "toolPendingBg" ? 236 : 0}m${text}\x1b[49m`,
    });
    const h = harness({ board, rows: 63, theme: surface, initialThreadId: t1, initialFocus: "threads" });
    const lines = h.view.render(120);
    // The rows are pane content on the terminal background: no surface tint at all.
    expect(lines.join("\n")).not.toContain("\x1b[48;");
    const body = inputRows(lines);
    // The title is the pane's first body row; the blocks, Submit and the hints follow it.
    expect(body[0]).toContain("Form · 0 of 1 answered");
    const text = body.join("\n");
    expect(text).toContain("┤ discuss ├─ Which database?");
    expect(text).toContain("Submit");
    expect(text).toContain("esc cancel");
  });

  test("a filled form's last row is the Input pane's last body row", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Fill", 10, TALL_FORM);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input" });
    const first = h.view.render(120);
    const row = conversationBoundary(first) + 3;
    for (let step = 0; step < 20; step += 1) wheel(h, "down", row);
    const body = inputRows(h.view.render(120));
    // Scrolled to the end, the hint row owns the pane's last body row: no blank row above the frame.
    expect(body.at(-1)).toContain("esc cancel");
  });

  test("the composer keeps its blank spacer above the budget footer rule and bar", () => {
    const board = createBoard();
    const t1 = open(board, "One", "no form here", 10);
    const lines = harness({ board, initialThreadId: t1, initialFocus: "input" }).view.render(120);
    const body = inputRows(lines);
    expect(body[0]).toContain("❯");
    expect(body.at(-1)).toContain("budget  tokens");
    expect(body.at(-2)!.trim()).toMatch(/^─+$/);
    expect(body.at(-3)!.trim()).toBe("");
  });

  test("the form's title and its active block keep their own chrome paints", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, FORM_HTML);
    const h = harness({
      board,
      rows: 63,
      theme: frameTheme,
      status: () => ({ cwd: "/tmp/viboard", sessionName: ACCENT_NAME }),
      initialThreadId: t1,
      initialFocus: "input",
    });
    const lines = h.view.render(120);
    const divider = dividerColumn(lines);
    const right = lines.map(line => plain(line).slice(divider + 1, -1));
    const top = right.findIndex(row => row.includes("Form ·"));
    const bottom = right.findIndex(row => row.includes("esc cancel"));
    expect(top).toBeGreaterThan(0);
    expect(bottom).toBeGreaterThan(top);
    const cell = (row: number, col: number): string => sgrAt(lines[row]!, divider + 1 + col);
    const ramp = /^\x1b\[38;2;[\d;]+m$/;
    const hexOf = (sgr: string): string => {
      const match = /38;2;(\d+);(\d+);(\d+)/.exec(sgr)!;
      return `#${[match[1], match[2], match[3]].map(value => Number(value).toString(16).padStart(2, "0")).join("")}`;
    };
    const hueOf = (hex: string): number => hexToOklch(hex).h;
    const sessionAccent = sessionAccentHex(frameTheme, ACCENT_NAME)!;
    // The title word is ramp body text; the thin rule under it is chrome.
    expect(right[top]!.slice(1, -1).trimStart().startsWith("Form ·")).toBe(true);
    const titleSgr = cell(top, 1);
    expect(titleSgr).toMatch(ramp);
    const titleLch = hexToOklch(hexOf(titleSgr));
    expect(hueDistance(titleLch.h, hueOf(sessionAccent))).toBeLessThan(5);
    expect(titleLch.c).toBeLessThanOrEqual(hexToOklch(sessionAccent).c * 0.12);
    expect(hexOf(titleSgr)).not.toBe("#e5e5e7");
    expect(cell(top + 1, 1)).toMatch(ramp);
    const chrome = hexOf(cell(top + 1, 1));
    expect(hueDistance(hueOf(chrome), hueOf(sessionAccent))).toBeGreaterThanOrEqual(100);
    expect(hueDistance(hueOf(chrome), hueOf(FRAME_HEX.accent!))).toBeGreaterThanOrEqual(45);
    expect(chrome).not.toBe("#febc38");
    // The cursor's field block ramps its rules and verticals; the corners carry the chrome hue.
    const fieldRow = right.findIndex(row => row.includes("Which database?"));
    expect(fieldRow).toBeGreaterThan(top);
    const blockLeft = right[fieldRow]!.indexOf("╭");
    const blockRight = right[fieldRow]!.lastIndexOf("╮");
    expect(blockLeft).toBeGreaterThan(0);
    expect(blockRight).toBeGreaterThan(blockLeft);
    expect(cell(fieldRow, blockLeft)).toMatch(ramp);
    expect(cell(fieldRow, blockRight)).toMatch(ramp);
    for (let col = blockLeft + 1; col < blockRight; col += 1) {
      if (right[fieldRow]![col] === "─") expect(cell(fieldRow, col)).toMatch(ramp);
    }
    expect(right[fieldRow + 1]![blockLeft]).toBe("│");
    expect(right[fieldRow + 1]![blockRight]).toBe("│");
    expect(cell(fieldRow + 1, blockLeft)).toMatch(ramp);
    expect(cell(fieldRow + 1, blockRight)).toMatch(ramp);
    // The cursor's Submit row wears the same chrome hue.
    tabToForm(h.view);
    for (let step = 0; step < 4 && !rightText(h.view.render(120)).includes("❯ Submit"); step += 1) h.view.handleInput("\t");
    const submitLines = h.view.render(120);
    const submitRow = submitLines.findIndex(line => plain(line).includes("❯ Submit"));
    expect(submitRow).toBeGreaterThan(top);
    const submitCol = plain(submitLines[submitRow]!).indexOf("❯", divider + 1);
    const submitSgr = sgrAt(submitLines[submitRow]!, submitCol);
    expect(submitSgr).toMatch(ramp);
    expect(hueDistance(hueOf(hexOf(submitSgr)), hueOf(sessionAccent))).toBeGreaterThanOrEqual(100);
    // No form cell carries the theme accent or the rejected gold.
    for (let row = top; row <= bottom; row += 1) {
      for (let col = 0; col < right[row]!.length; col += 1) {
        const sgr = cell(row, col);
        if (sgr === "") continue;
        const similar = /38;2/.test(sgr);
        if (similar) {
          expect(hexOf(sgr)).not.toBe(FRAME_HEX.accent);
          expect(hexOf(sgr)).not.toBe("#febc38");
        }
      }
    }
    // No cell inside the form falls back to the terminal's default foreground.
    for (let row = top; row <= bottom; row += 1) {
      for (let col = 0; col < right[row]!.length; col += 1) {
        if (right[row]![col] !== " ") expect(cell(row, col)).not.toBe("");
      }
    }
  });

  test("frame.focus off keeps the form's paints while the outer border ramps", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, FORM_HTML);
    const h = harness({
      board,
      rows: 63,
      theme: frameTheme,
      status: () => ({ cwd: "/tmp/viboard", sessionName: ACCENT_NAME }),
      initialThreadId: t1,
      initialFocus: "input",
      style: { ...DEFAULT_STYLE_SETTINGS, frame: { focus: "off" } },
    });
    const lines = h.view.render(120);
    const divider = dividerColumn(lines);
    const right = lines.map(line => plain(line).slice(divider + 1, -1));
    const top = right.findIndex(row => row.includes("Form ·"));
    const bottom = right.findIndex(row => row.includes("esc cancel"));
    expect(top).toBeGreaterThan(0);
    expect(bottom).toBeGreaterThan(top);
    const accent = `\x1b[38;5;${FRAME_COLORS.accent!}m`;
    // The unmasked frame pass still ramps along its own rules and verticals.
    const ramp = /^\x1b\[38;2;[\d;]+m$/;
    expect(sgrAt(lines[0]!, 1)).toMatch(ramp);
    expect(sgrAt(lines[1]!, 0)).toMatch(ramp);
    expect(sgrAt(lines.at(-1)!, 1)).toMatch(ramp);
    // The form keeps its own paints under the whole-frame pass: ramp body text under the title.
    const accentLch = hexToOklch(sessionAccentHex(frameTheme, ACCENT_NAME)!);
    const bodyHex = oklchToHex({ l: 0.92, c: accentLch.c * 0.1, h: accentLch.h });
    expect(sgrAt(lines[top]!, divider + 2)).toBe(fgSgr(bodyHex, "truecolor"));
    expect(sgrAt(lines[top + 1]!, divider + 2)).toMatch(ramp);
    const fieldRow = right.findIndex(row => row.includes("Which database?"));
    expect(fieldRow).toBeGreaterThan(top);
    const blockLeft = right[fieldRow]!.indexOf("╭");
    const blockRight = right[fieldRow]!.lastIndexOf("╮");
    expect(sgrAt(lines[fieldRow]!, divider + 1 + blockLeft)).toMatch(ramp);
    expect(sgrAt(lines[fieldRow]!, divider + 1 + blockRight)).toMatch(ramp);
    for (let row = top; row <= bottom; row += 1) {
      for (let col = 0; col < right[row]!.length; col += 1) {
        if (right[row]![col] !== " ") expect(sgrAt(lines[row]!, divider + 1 + col)).not.toBe("");
      }
    }
  });

  const SELECT_FORM = [
    "<form>",
    '<label>Pick <select name="choice"><option value="alpha">alpha</option><option value="beta" selected>beta</option><option value="gamma">gamma</option></select></label>',
    '<label>Notes <input type="text" name="notes"></label>',
    "</form>",
  ].join("");

  /** The option a select's one drawn row shows after its `▸`. */
  const picker = (view: BoardView): string => {
    const match = /▸ ([^│\n]*)/.exec(rightText(view.render(120)));
    expect(match).not.toBeNull();
    return match![1]!.trim();
  };

  const selectHarness = (): Harness => {
    const board = createBoard();
    const t1 = open(board, "One", "Pick", 10, SELECT_FORM);
    const h = harness({ board, rows: 63, initialThreadId: t1, initialFocus: "input" });
    h.view.render(120);
    tabToForm(h.view);
    return h;
  };

  test("a select starts on its preselected option and steps through every option, wrapping both ways", () => {
    const h = selectHarness();
    expect(picker(h.view)).toBe("beta");
    const seen: string[] = [];
    for (let step = 0; step < 3; step += 1) {
      h.view.handleInput("\x1b[C");
      seen.push(picker(h.view));
    }
    expect(seen).toEqual(["gamma", "alpha", "beta"]);
    h.view.handleInput("\x1b[D");
    expect(picker(h.view)).toBe("alpha");
    h.view.handleInput("\x1b[D");
    expect(picker(h.view)).toBe("gamma");
  });

  test("enter on a select keeps the chosen value and moves on to the next field", async () => {
    const h = selectHarness();
    h.view.handleInput("\x1b[C");
    h.view.handleInput("\x1b[C");
    expect(picker(h.view)).toBe("alpha");
    h.view.handleInput("\r");
    // The cursor left the select: typing lands in the next field's editor, and the value stands.
    h.view.handleInput("x");
    expect(plain(h.view.render(120).join("\n"))).toContain("x");
    h.view.handleInput("\t");
    h.view.handleInput("\r");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.sentForms).toEqual([["t1", { choice: "alpha", notes: "x" }]]);
  });

  test("space on a select also keeps the value and moves on", async () => {
    const h = selectHarness();
    expect(picker(h.view)).toBe("beta");
    h.view.handleInput(" ");
    h.view.handleInput("y");
    h.view.handleInput("\t");
    h.view.handleInput("\r");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.sentForms).toEqual([["t1", { choice: "beta", notes: "y" }]]);
  });

  const TALL_FORM = ["<form>"]
    .concat(Array.from({ length: 10 }, (_, at) => `<label>Field ${at + 1} <input type="text" name="f${at + 1}"></label>`))
    .concat("</form>")
    .join("");

  /** The Input pane's body rows, as the board draws them. */
  const formBody = (h: Harness): string[] => inputRows(h.view.render(120));

  /** Wheel `direction` over the open form's body (or the Input pane when `row` is given). */
  const wheel = (h: Harness, direction: "up" | "down", row?: number): void => {
    const lines = h.view.render(120);
    const divider = dividerColumn(lines);
    // A fixed row inside the Input pane: the form's own rows scroll, so its text is no anchor.
    const at = row ?? lines.length - 6;
    h.view.handleInput(`\x1b[<${direction === "down" ? 65 : 64};${divider + 4};${at + 1}M`);
  };

  const tallHarness = (): Harness => {
    const board = createBoard();
    const t1 = open(board, "One", "Fill", 10, TALL_FORM);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input" });
    h.view.render(120);
    return h;
  };

  test("the wheel scrolls an open form's body with the pane keeping its height", () => {
    const h = tallHarness();
    const before = formBody(h);
    expect(before.join("\n")).toContain("Field 1 ");
    for (let step = 0; step < 5; step += 1) wheel(h, "down");
    const down = formBody(h);
    expect(down.join("\n")).not.toContain("Field 1 ");
    expect(down.join("\n")).toContain("Field 5 ");
    // The pane's window never moves: the whole body scrolls inside its full height.
    expect(down.length).toBe(before.length);
    for (let step = 0; step < 5; step += 1) wheel(h, "up");
    expect(formBody(h).join("\n")).toContain("Field 1 ");
  });

  test("the wheel clamps at both ends of the form body", () => {
    const h = tallHarness();
    for (let step = 0; step < 40; step += 1) wheel(h, "down");
    const end = formBody(h);
    expect(end.join("\n")).toContain("Field 10 ");
    wheel(h, "down");
    expect(formBody(h)).toEqual(end);
    for (let step = 0; step < 40; step += 1) wheel(h, "up");
    const start = formBody(h);
    expect(start.join("\n")).toContain("Field 1 ");
    wheel(h, "up");
    expect(formBody(h)).toEqual(start);
  });

  test("a wheel leaves the form's cursor alone, and the next keystroke re-anchors on it", () => {
    const h = tallHarness();
    for (let step = 0; step < 5; step += 1) wheel(h, "down");
    expect(formBody(h).join("\n")).not.toContain("Field 1 ");
    h.view.handleInput("z");
    const after = formBody(h);
    // The caret row is back at the top of the body, holding the letter typed into the first field.
    expect(after[0]).toContain("z");
  });

  test("a wheel over the Input pane with no form visible changes nothing", () => {
    const board = createBoard();
    const t1 = open(board, "One", "no form here", 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input" });
    const before = h.view.render(120);
    wheel(h, "down", before.length - 5);
    expect(h.view.render(120)).toEqual(before);
  });

  test("PageDown scrolls the form body instead of snapping back on the next render", () => {
    // A radio row first: a text editor would eat the page key as its own caret movement.
    const radioFirst = ["<form><fieldset><legend>Pick</legend>"]
      .concat(['<label><input type="radio" name="r" value="a"> A</label>', "</fieldset>"])
      .concat(Array.from({ length: 10 }, (_, at) => `<label>Field ${at + 1} <input type="text" name="f${at + 1}"></label>`))
      .concat("</form>")
      .join("");
    const board = createBoard();
    const t1 = open(board, "One", "Fill", 10, radioFirst);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input" });
    h.view.render(120);
    expect(formBody(h).join("\n")).toContain("Field 1 ");
    h.view.handleInput("\x1b[6~");
    expect(formBody(h).join("\n")).not.toContain("Field 1 ");
    // A second frame with no key keeps the page where it was put.
    expect(formBody(h).join("\n")).not.toContain("Field 1 ");
  });

  test("empty editors show a dim placeholder that typing replaces", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Notes?", 10, TEXT_FORM);
    const h = harness({ board, rows: 63, theme: frameTheme, initialThreadId: t1, initialFocus: "input" });
    const lines = h.view.render(120);
    const row = lines.find(line => plain(line).includes("Type an answer…"));
    expect(row).toBeDefined();
    // Foreground only, in the theme's dim token.
    expect(sgrAt(row!, plain(row!).indexOf("Type an answer…"))).toBe(`\x1b[38;5;${FRAME_COLORS.dim!}m`);
    h.view.handleInput("q");
    expect(rightText(h.view.render(120))).not.toContain("Type an answer…");
  });

  test("the automatic Other editor shows its own placeholder", () => {
    const h = formHarness(FORM_HTML);
    toOther(h);
    expect(rightText(h.view.render(120))).toContain("Other…");
    h.view.handleInput("m");
    expect(rightText(h.view.render(120))).not.toContain("Other…");
  });

  test("each field block's top edge carries its whole label counter", () => {
    const html = ["<form>"]
      .concat(Array.from({ length: 4 }, (_, at) => `<label>Question ${at + 1} <input type="text" name="f${at + 1}"></label>`))
      .concat("</form>")
      .join("");
    const board = createBoard();
    const t1 = open(board, "One", "Fill", 10, html);
    const lines = harness({ board, rows: 63, theme: frameTheme, initialThreadId: t1, initialFocus: "input" }).view.render(120);
    for (let at = 1; at <= 4; at += 1) {
      const row = lines.find(line => plain(line).includes(`Question ${at} `));
      expect(row, `field ${at}`).toBeDefined();
      const text = plain(row!);
      // The counter sits whole at the block's right corner, painted the chrome hue.
      expect(text, `field ${at}`).toContain(` ${at}/4 ╮`);
      expect(sgrAt(row!, text.indexOf(`${at}/4`))).toBe(`\x1b[38;5;${FRAME_COLORS.borderAccent!}m`);
    }
  });

  test("a question too long for the edge moves inside and the counter stays whole", () => {
    const question =
      "Which deployment strategy should the release candidate follow when the primary cluster is drained for maintenance?";
    const html = [
      "<form><fieldset>",
      `<legend>${question}</legend>`,
      '<label><input type="radio" name="strategy" value="all"> Roll it</label>',
      "</fieldset></form>",
    ].join("");
    const board = createBoard();
    const t1 = open(board, "One", "Pick one", 10, html);
    const lines = harness({ board, rows: 63, initialThreadId: t1, initialFocus: "input" }).view.render(120);
    const rows = rightText(lines).split("\n");
    const top = rows.findIndex(row => row.includes(" 1/1 ╮"));
    expect(top).toBeGreaterThan(0);
    // The edge keeps its counter and no question; every word of the question is inside the block.
    expect(rows[top]).not.toContain("Which deployment");
    const inside = rows.slice(top + 1, rows.findIndex((row, at) => at > top && row.includes("╰")));
    const words = inside
      .map(row => row.replace(/[│╭╮╰╯─]/g, " "))
      .join(" ")
      .replace(/\s+/g, " ");
    expect(words).toContain(question);
    // One blank row parts the in-body question from its first option.
    const optionAt = rows.findIndex(row => row.includes("Roll it"));
    expect(optionAt).toBeGreaterThan(top);
    expect(rows[optionAt - 1]!.replace(/[│╭╮╰╯─]/gu, " ").trim()).toBe("");
  });

  test("an in-body question's gap counts against a short pane and keeps the marker last", () => {
    const question =
      "Which deployment strategy should the release candidate follow when the primary cluster is drained for maintenance?";
    const html = [
      "<form><fieldset>",
      `<legend>${question}</legend>`,
      '<label><input type="radio" name="strategy" value="all"> Roll it</label>',
      '<label><input type="radio" name="strategy" value="one"> One at a time</label>',
      "</fieldset></form>",
    ].join("");
    const board = createBoard();
    const t1 = open(board, "One", "Pick one", 10, html);
    const h = harness({ board, rows: 11, initialThreadId: t1, initialFocus: "input" });
    h.view.render(120);
    tabToForm(h.view);
    wheel(h, "down");
    const body = inputRows(h.view.render(120));
    const marker = body.at(-1)!;
    expect(marker).toMatch(/▾ \d+ more/);
    // The marker owns only the last body row; the gap never displaces or joins it.
    for (const row of body.slice(0, -1)) expect(row).not.toContain("more");
  });

  test("a dim rule parts the form's header from its content", () => {
    const h = formHarness(FORM_HTML);
    const lines = h.view.render(120);
    const body = inputRows(lines);
    expect(body[0]).toContain("answered");
    expect(body[1]!.trim()).toBe("─".repeat(body[1]!.trim().length));
    expect(body[1]!.trim().length).toBeGreaterThan(20);
    const row = lines.find(line => plain(line).includes("─".repeat(20)) && plain(line).includes("answered") === false);
    expect(row).toBeDefined();
  });

  test("a long form marks the rows below and drops the marker at the end", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Fill", 10, TALL_FORM);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input" });
    h.view.render(120);
    tabToForm(h.view);
    wheel(h, "down");
    const marked = h.view.render(120);
    const marker = inputRows(marked).at(-1)!;
    expect(marker).toMatch(/▾ \d+ more/);
    // The marker is no hit row: a click on it changes nothing.
    clickRow(h.view, "more");
    expect(h.view.render(120)).toEqual(marked);
    // Scrolled to the end, the marker is gone and the hints own the last body row.
    for (let step = 0; step < 20; step += 1) wheel(h, "down");
    const end = inputRows(h.view.render(120));
    expect(end.join("\n")).not.toContain("more");
    expect(end.at(-1)).toContain("esc cancel");
  });

  test("arrow keys skip a disabled option", async () => {
    const html = [
      "<form><p>Pick one</p>",
      '<label><input type="radio" name="pick" value="a"> Alpha</label>',
      '<label><input type="radio" name="pick" value="b" disabled> Bravo</label>',
      '<label><input type="radio" name="pick" value="c"> Charlie</label>',
      "</form>",
    ].join("");
    const openForm = (): Harness => {
      const board = createBoard();
      const t1 = open(board, "One", "Which?", 10, html);
      const h = harness({ board, rows: 63, initialThreadId: t1, initialFocus: "input" });
      h.view.render(120);
      return h;
    };
    // Down from Alpha lands on Charlie, so a space picks Charlie.
    const down = openForm();
    down.view.handleInput("\x1b[B");
    down.view.handleInput(" ");
    clickRow(down.view, "Submit");
    await Promise.resolve();
    await Promise.resolve();
    expect(down.sentForms).toEqual([["t1", { pick: "c" }]]);
    // Up from Charlie (via Submit) lands on Alpha, so a space picks Alpha.
    const up = openForm();
    up.view.handleInput("\x1b[B");
    up.view.handleInput("\x1b[B");
    up.view.handleInput("\x1b[A");
    up.view.handleInput("\x1b[A");
    up.view.handleInput(" ");
    clickRow(up.view, "Submit");
    await Promise.resolve();
    await Promise.resolve();
    expect(up.sentForms).toEqual([["t1", { pick: "a" }]]);
  });

  test("Tab and Shift+Tab step fields and Submit and wrap", () => {
    const h = formHarness(TEXT_FORM);
    tabToForm(h.view);
    expect(rightText(h.view.render(120))).toContain("  Submit");
    h.view.handleInput("\t");
    expect(rightText(h.view.render(120))).toContain("❯ Submit");
    h.view.handleInput("\t");
    expect(rightText(h.view.render(120))).toContain("  Submit");
    h.view.handleInput("\x1b[Z");
    expect(rightText(h.view.render(120))).toContain("❯ Submit");
  });

  test("Enter in a text field steps to the next field; Ctrl+Enter submits", async () => {
    const html = [
      "<form>",
      '<label>First <input type="text" name="a"></label>',
      '<label>Second <input type="text" name="b"></label>',
      "</form>",
    ].join("");
    const board = createBoard();
    const t1 = open(board, "One", "Notes?", 10, html);
    const h = harness({ board, rows: 63, initialThreadId: t1, initialFocus: "input" });
    h.view.render(120);
    h.view.handleInput("a");
    h.view.handleInput("\r");
    // Enter stepped into the second field instead of submitting.
    expect(h.sentForms).toEqual([]);
    h.view.handleInput("b");
    const shown = rightText(h.view.render(120));
    expect(shown).toContain("a");
    expect(shown).toContain("b");
    h.view.handleInput("\x1b[13;5u");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.sentForms).toEqual([[t1, { a: "a", b: "b" }]]);
  });
});

describe("frame paint cache", () => {
  const accented = (): { board: BoardState; t1: string } => {
    const board = createBoard();
    const t1 = open(board, "One", "first ─│┌ corner 漢字 text", 10);
    applyEvent(board, buildReplyEvent(t1, "reply ──── wide 漢 and more", 11));
    return { board, t1 };
  };

  test("the masked chrome paint keeps the pre-cache frame bytes", () => {
    const { board, t1 } = accented();
    const lines = harness({
      board,
      initialThreadId: t1,
      rows: 12,
      theme: frameTheme,
      status: () => ({ cwd: "/tmp/viboard", sessionName: ACCENT_NAME }),
      initialFocus: "threads",
      style: { ...DEFAULT_STYLE_SETTINGS, frame: { focus: "always" } },
    }).view.render(64);
    // FNV-1a over the whole frame, recorded from the cell-by-cell walk this pass replaced.
    let hash = 0x811c9dc5;
    for (const char of lines.join("\n")) {
      hash ^= char.codePointAt(0)!;
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    expect(hash.toString(16)).toBe("db169227");
    expect(lines.every(line => visibleWidth(line) === 64)).toBe(true);
    expect(lines.map(line => plain(line))).toEqual([
      "\u256d\u2500 ViBoard > 1 open \u2500\u2500\u2500\u2500\u2500\u252c\u2500 Fix context rows \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u256e",
      "\u2502\u258c [t1] TOPIC 1970-01-01\u2588\u2502   first \u2500\u2502\u250c corner \u6f22\u5b57 text       \u2502\u2502",
      "\u2502\u258c   Operator: reply    \u2588\u2502                                    \u2588\u2502",
      "\u2502\u258c   \u2500\u2500\u2500\u2500 wide \u6f22 and\u2026  \u2588\u2502 Operator \u00b7 1970-01-01              \u2588\u2502",
      "\u2502\u258c   waiting for agent  \u2502\u2502   reply \u2500\u2500\u2500\u2500 wide \u6f22 and more      \u2588\u2502",
      "\u2502                        \u2502                                     \u2502",
      "├─ ──────────────────────┼─────────────────────────────────────┤",
      "\u2502  no output yet         \u2502 \u276f              Reply to this thread \u2502",
      "\u2502                        \u2502 budget  tokens 0/∞  cost $0.00/∞  t \u2502",
      "\u251c\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2534\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2524",
      "\u2502              \u2191/\u2193 select > tab pane > enter or type to reply  \u2502",
      "\u2570\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u256f",
    ]);
  });

  test("a mask lit for one focus is not reused for the next", () => {
    const { board, t1 } = accented();
    const common = {
      board,
      initialThreadId: t1,
      rows: 20,
      theme: frameTheme,
      status: () => ({ cwd: "/tmp/viboard", sessionName: ACCENT_NAME }),
      style: { ...DEFAULT_STYLE_SETTINGS, frame: { focus: "always" as const } },
    };
    const shifted = harness({ ...common, initialFocus: "threads" });
    const before = shifted.view.render(100);
    shifted.view.handleInput("\t");
    expect(shifted.view.focus).toBe("conversation");
    const after = shifted.view.render(100);
    // A cold view at that focus never held the Threads mask, so equal bytes mean nothing went stale.
    expect(after).toEqual(harness({ ...common, initialFocus: "conversation" }).view.render(100));
    expect(after).not.toEqual(before);
  });

  test("a divider drag rebuilds the mask for the moved split", () => {
    const { board, t1 } = accented();
    const h = harness({
      board,
      initialThreadId: t1,
      rows: 20,
      theme: frameTheme,
      status: () => ({ cwd: "/tmp/viboard", sessionName: ACCENT_NAME }),
      initialFocus: "threads",
      style: { ...DEFAULT_STYLE_SETTINGS, frame: { focus: "always" } },
    });
    const before = h.view.render(100);
    const stale = dividerColumn(before);
    const ramp = /^\x1b\[38;2;[\d;]+m$/;
    // The Threads ring lights the divider column on every body row of its band.
    expect(sgrAt(before[3]!, stale)).toMatch(ramp);
    h.view.handleInput(`\x1b[<0;${stale + 1};2M`);
    h.view.handleInput(`\x1b[<32;${stale + 11};2M`);
    h.view.handleInput(`\x1b[<0;${stale + 11};2m`);
    const after = h.view.render(100);
    const moved = dividerColumn(after);
    expect(moved).toBeGreaterThan(stale);
    // A mask built for the old split would leave the real divider muted and glow the dead column.
    expect(sgrAt(after[3]!, moved)).toMatch(ramp);
    expect(sgrAt(after[3]!, stale)).not.toMatch(ramp);
  });

  test("bare pointer motion adds no render request; a drag or wheel still does", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: t1 });
    h.view.render(120);
    const settled = h.renders();
    // Hover, then a button-held report no board drag owns, both paint nothing.
    h.view.handleInput("\x1b[<35;40;6M");
    h.view.handleInput("\x1b[<35;80;20M");
    h.view.handleInput("\x1b[<32;40;6M");
    expect(h.renders()).toBe(settled);
    // A press on the column divider opens a drag; its motion must repaint.
    const divider = dividerColumn(h.view.render(120));
    h.view.handleInput(`\x1b[<0;${divider + 1};2M`);
    const pressed = h.renders();
    h.view.handleInput(`\x1b[<32;${divider + 6};2M`);
    expect(h.renders()).toBeGreaterThan(pressed);
    // A wheel report is not motion: it still repaints.
    const wheeled = h.renders();
    h.view.handleInput("\x1b[<65;81;6M");
    expect(h.renders()).toBeGreaterThan(wheeled);
  });

  test("the bottom border carries the accent ramp and keeps the hint run", () => {
    const board = createBoard();
    const t1 = open(board, "One", "hello", 10);
    const h = harness({
      board,
      rows: 40,
      theme: frameTheme,
      status: () => ({ cwd: "/tmp/viboard", sessionName: ACCENT_NAME }),
      initialThreadId: t1,
      initialFocus: "input",
    });
    const lines = h.view.render(120);
    const stops = sessionAccentStops(frameTheme, ACCENT_NAME, true)!;
    const bottom = lines.at(-1)!;
    // The leading rule cell starts on the session accent and fades right toward the quiet end.
    expect(sgrAt(bottom, 1)).toBe(fgSgr(stops.accent, "truecolor"));
    expect(sgrAt(bottom, 20)).toMatch(/^\x1b\[38;2;[\d;]+m$/);
    expect(sgrAt(bottom, 20)).not.toBe(sgrAt(bottom, 1));
    expect(sgrAt(bottom, 118)).toMatch(/^\x1b\[38;2;[\d;]+m$/);
    // The hint row above keeps every hint, in the form's dimmed question tone, never `dim`.
    const hintRow = lines.find(line => plain(line).includes("esc exit"))!;
    expect(hintRow).not.toBe(bottom);
    expect(plain(hintRow)).toContain("tab pane");
    const question = formTextPalette(stops)!.question;
    const hintSgr = hintRow.match(/(\x1b\[38;2;\d+;\d+;\d+m)esc exit/)![1]!;
    expect(hintSgr).toBe(fgSgr(question, "truecolor"));
    expect(hintSgr).not.toBe(`\x1b[38;5;${FRAME_COLORS.dim!}m`);
    // Without a ramp the footer falls back to the dim token.
    const noAccent = harness({ board, rows: 40, theme: frameTheme, initialThreadId: t1, initialFocus: "input" });
    const fallbackRow = noAccent.view.render(120).find(line => plain(line).includes("esc exit"))!;
    expect(fallbackRow).toContain(`\x1b[38;5;${FRAME_COLORS.dim!}mesc exit`);
  });

  test("a compact frame keeps its hint run inside the ramped border", () => {
    const board = createBoard();
    const t1 = open(board, "One", "hello", 10);
    const h = harness({
      board,
      rows: 6,
      theme: frameTheme,
      status: () => ({ cwd: "/tmp/viboard", sessionName: ACCENT_NAME }),
      initialThreadId: t1,
      initialFocus: "input",
    });
    const bottom = h.view.render(120).at(-1)!;
    expect(plain(bottom)).toContain("esc exit");
    const question = formTextPalette(sessionAccentStops(frameTheme, ACCENT_NAME, true)!)!.question;
    const hintSgr = bottom.match(/(\x1b\[38;2;\d+;\d+;\d+m)esc exit/)![1]!;
    expect(hintSgr).toBe(fgSgr(question, "truecolor"));
    // The ramp touches rule cells only, never the hint glyphs.
    expect(sgrAt(bottom, 1)).not.toBe(hintSgr);
  });
});

describe("budget bar", () => {
  const view = (caps: BudgetCaps, spend = { tokens: 0, cost: 0 }, wallclockMs = 0) => ({
    caps,
    spend,
    wallclockMs,
    state: budgetState({ ...caps, elapsedMs: 0 }, spend, wallclockMs),
  });

  const clickField = (boardView: BoardView, label: string): void => {
    const lines = boardView.render(120);
    const index = lines.findIndex(line => {
      const text = plain(line);
      return text.includes("budget  ") || text.includes("budget session-wide");
    });
    expect(index).toBeGreaterThan(0);
    const row = plain(lines[index]!);
    const at = row.indexOf(label, row.indexOf("budget"));
    expect(at).toBeGreaterThanOrEqual(0);
    boardView.handleInput(`\x1b[<0;${at + 1};${index + 1}M`);
  };

  test("bar sits at the Input body bottom and edits fields through the parser", () => {
    const board = createBoard();
    const t1 = open(board, "One", "hello", 10);
    const caps: BudgetCaps = { tokens: null, cost: null, seconds: null };
    const calls: Array<{ id: string; caps: BudgetCaps | null }> = [];
    const h = harness({
      board,
      rows: 40,
      initialThreadId: t1,
      initialFocus: "input",
      budget: () => view(caps, { tokens: 25, cost: 0.5 }, 15_000),
      setBudget: (id, next) => {
        calls.push({ id, caps: next });
        return { ok: true };
      },
    });
    const rows = inputRows(h.view.render(120));
    expect(plain(rows.at(-1)!)).toContain("budget  tokens 25/∞");
    expect(plain(rows.at(-1)!)).toContain("cost $0.50/∞");
    expect(plain(rows.at(-1)!)).toContain("time 15s/∞");
    expect(plain(rows.at(-2)!).trim()).toMatch(/^─+$/);
    expect(plain(rows.at(-3)!).trim()).toBe("");
    // Edited unset field shows its draft with no slash or infinity, restoring /∞ on Esc.
    clickField(h.view, "tokens");
    const editing = inputRows(h.view.render(120));
    expect(plain(editing.at(-1)!)).toContain("tokens ");
    expect(plain(editing.at(-1)!)).not.toContain("tokens 25/∞");
    h.view.handleInput("\x1b");
    expect(plain(inputRows(h.view.render(120)).at(-1)!)).toContain("tokens 25/∞");
    // Composer text survives the bar edit round-trip.
    h.view.handleInput("draft text");
    clickField(h.view, "tokens");
    h.view.handleInput("200k");
    h.view.handleInput("\r");
    expect(calls).toEqual([{ id: t1, caps: { tokens: 200_000, cost: null, seconds: null } }]);
    // Enter moved to the cost field; Escape cancels and returns to the composer.
    h.view.handleInput("/");
    h.view.handleInput("\x1b");
    expect(calls).toHaveLength(1);
    expect(h.view.focus).toBe("input");
    expect(plain(h.view.render(120).join("\n"))).toContain("draft text");
  });

  test("invalid text reverts with a notice and zero removes the budget", () => {
    const board = createBoard();
    const t1 = open(board, "One", "hello", 10);
    const caps: BudgetCaps = { tokens: 100, cost: null, seconds: null };
    const calls: Array<BudgetCaps | null> = [];
    const h = harness({
      board,
      rows: 40,
      initialThreadId: t1,
      initialFocus: "input",
      budget: () => view(caps),
      setBudget: (_id, next) => {
        calls.push(next);
        return { ok: true };
      },
    });
    clickField(h.view, "tokens");
    h.view.handleInput("1.5");
    h.view.handleInput("\r");
    expect(calls).toHaveLength(0);
    expect(plain(h.view.render(120).join("\n"))).toContain("whole number");
    // Blank clears the only cap, which removes the whole budget.
    clickField(h.view, "tokens");
    h.view.handleInput("\x7f");
    h.view.handleInput("\r");
    expect(calls).toEqual([null]);
  });

  test("the bar is hidden over a form, returns afterward, and mirrors stay read-only", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, FORM_HTML);
    const calls: Array<BudgetCaps | null> = [];
    const irc: Thread[] = [
      {
        id: "t9",
        title: "Worker",
        status: "open",
        createdAt: 5,
        messages: [{ author: "director", text: "running", at: 5 }],
        kind: "irc",
      },
    ];
    const h = harness({
      board,
      rows: 40,
      initialThreadId: t1,
      initialFocus: "input",
      ircThreads: () => irc,
      budget: id => (id === t1 ? view({ tokens: 100, cost: null, seconds: null }) : undefined),
      setBudget: (_id, next) => {
        calls.push(next);
        return { ok: true };
      },
    });
    const withForm = h.view.render(120).join("\n");
    expect(plain(withForm)).not.toContain("budget  tokens");
    // Leave the form; the bar returns and the card keeps the tightest meter.
    h.view.handleInput("\x1b");
    h.view.handleInput("\x1b");
    const plainView = plain(h.view.render(120).join("\n"));
    expect(plainView).toContain("budget  tokens 0/100");
    expect(plainView).toContain("0/100 tok");
    // Select the Worker mirror: the bar is drawn muted and clicking it edits nothing.
    h.view.handleInput("\x1b[B");
    h.view.handleInput("\x1b");
    const rendered = h.view.render(120);
    const mirrorText = plain(rendered.join("\n"));
    expect(mirrorText).toContain("budget  tokens");
    clickField(h.view, "tokens");
    h.view.handleInput("5");
    h.view.handleInput("\r");
    expect(calls).toHaveLength(0);
  });

  describe("TODO thread", () => {
    function todoSetup(phases?: TodoPhase[]) {
      const board = createBoard();
      applyEvent(board, buildCreateEvent(board, "General", 10, undefined, true));
      const todoEvent = buildTodoThreadEvent(board, 20, "t0");
      applyEvent(board, todoEvent);
      const topic = open(board, "Topic", "hello", 30);
      let current = cloneTodoPhases(
        phases ?? [
          { name: "Plan", tasks: [{ content: "Fix build", status: "completed" }, { content: "Add tests", status: "in_progress" }] },
          { name: "Ship", tasks: [{ content: "Write notes", status: "pending" }] },
        ],
      );
      const commits: Array<{ phases: TodoPhase[]; actor: string }> = [];
      const ledger: TodoLedgerEntry[] = [
        { at: 200, kind: "completed", actor: "director-tool", task: "Fix build", tag: "task-fix-build", op: "done" },
        { at: 210, kind: "task-budget", actor: "operator-command", tag: "task-fix-build", budget: { tokens: 1000, cost: null, seconds: null } },
      ];
      return {
        board,
        todoId: todoEvent.id,
        topic,
        ledger,
        commits,
        phases: () => current,
        commitTodo: (next: TodoPhase[], actor: string) => {
          current = cloneTodoPhases(next);
          commits.push({ phases: cloneTodoPhases(next), actor });
          return { ok: true as const };
        },
      };
    }

    test("card sits below OVERSIGHT with warning token, subject, status and ledger link", () => {
      const setup = todoSetup();
      const theme = fakeTheme({ fg: (color, text) => (color === "warning" ? `<w>${text}</w>` : text) });
      const h = harness({
        board: setup.board,
        rows: 40,
        theme,
        initialThreadId: setup.todoId,
        todoPhases: setup.phases,
        todoLedger: () => setup.ledger,
      });
      const lines = h.view.render(200);
      const left = leftText(lines);
      expect(left).toContain("<w>TODO</w>");
      expect(left).toContain("[t0] <w>TODO</w> Add tests, Write notes");
      // The active task stays in the title subject only; preview rows show pending tasks.
      expect(left).not.toContain("▣ Add tests");
      expect(left).toContain("☐ Write notes");
      expect(left).toContain("1/3 done · 1 active · ledger");
      const oversightAt = left.indexOf("[t1]");
      const todoAt = left.indexOf("[t0]");
      const topicAt = left.indexOf("[t2]");
      expect(oversightAt).toBeGreaterThanOrEqual(0);
      expect(todoAt).toBeGreaterThan(oversightAt);
      expect(topicAt).toBeGreaterThan(todoAt);
      // Card spend comes from the dep callback; no cost renders at zero.
      expect(plain(lines.join("\n"))).not.toContain("$0.00 TODO");
    });

    test("card preview blanks when only active tasks remain and reads no tasks when none are open", () => {
      const activeOnly = todoSetup([
        { name: "Plan", tasks: [{ content: "Fix build", status: "completed" }, { content: "Add tests", status: "in_progress" }] },
      ]);
      const activeHarness = harness({
        board: activeOnly.board,
        rows: 40,
        initialThreadId: activeOnly.todoId,
        todoPhases: activeOnly.phases,
        todoLedger: () => activeOnly.ledger,
      });
      const activeLeft = leftText(activeHarness.view.render(200));
      expect(activeLeft).toContain("[t0] TODO Add tests");
      expect(activeLeft).toContain("1/2 done · 1 active · ledger");
      expect(activeLeft).not.toContain("▣ Add tests");
      expect(activeLeft).not.toContain("☐");
      const activeRows = activeLeft.split("\n");
      const activeCard = activeRows.findIndex(line => line.includes("[t0]"));
      expect(activeRows[activeCard + 1]!.trim()).toBe("▌");
      expect(activeRows[activeCard + 2]!.trim()).toBe("▌");

      const none = todoSetup([{ name: "Plan", tasks: [{ content: "Fix build", status: "completed" }] }]);
      const noneHarness = harness({
        board: none.board,
        rows: 40,
        initialThreadId: none.todoId,
        todoPhases: none.phases,
        todoLedger: () => none.ledger,
      });
      const noneLeft = leftText(noneHarness.view.render(200));
      expect(noneLeft).toContain("[t0] TODO all 1 done");
      const noneRows = noneLeft.split("\n");
      const noneCard = noneRows.findIndex(line => line.includes("[t0]"));
      expect(noneRows[noneCard + 1]!.replace("▌", "").trim()).toBe("no tasks");
    });

    test("checklist task glyph sits at column 4 and clicking it toggles done", () => {
      const setup = todoSetup();
      const h = harness({
        board: setup.board,
        rows: 40,
        initialThreadId: setup.todoId,
        initialFocus: "conversation",
        todoPhases: setup.phases,
        todoLedger: () => setup.ledger,
        commitTodo: setup.commitTodo,
      });
      const lines = h.view.render(120);
      const row = lines.findIndex(line => plain(line).includes("✓ Fix build"));
      const divider = dividerColumn(lines);
      const glyphCol = plain(lines[row]!).indexOf("✓");
      expect(glyphCol).toBe(divider + 2 + 4);
      h.view.handleInput(`\x1b[<0;${glyphCol + 1};${row + 1}M`);
      expect(setup.commits).toHaveLength(1);
      expect(setup.commits[0]!.phases[0]!.tasks[0]!.status).not.toBe("completed");
    });

    test("editor header, phase/task rows, hints, prompts, ledger toggle and clickable hits", () => {
      const setup = todoSetup();
      const h = harness({
        board: setup.board,
        rows: 40,
        initialThreadId: setup.todoId,
        initialFocus: "conversation",
        theme: frameTheme,
        todoPhases: setup.phases,
        todoLedger: () => setup.ledger,
        commitTodo: setup.commitTodo,
      });
      const firstLines = h.view.render(120);
      const first = plain(firstLines.join("\n"));
      expect(first).toContain("TODO · 1/3 done · 1 active");
      expect(first).toContain("▸ Plan (1/2)");
      expect(first).toContain("✓ Fix build");
      expect(first).toContain("▣ Add tests");
      const paneRows = rightText(h.view.render(120)).split("\n");
      const taskRow = paneRows.find(row => row.includes("✓ Fix build"))!;
      const pendingRow = paneRows.find(row => row.includes("▣ Add tests"))!;
      const phaseRow = paneRows.find(row => row.includes("▸ Plan (1/2)"))!;
      // `rightText` keeps the pane's one-cell pad; body col 0 is index 1.
      // Tasks sit two cells under phases: glyph column 4, content column 6; gutter stays in 0-1.
      expect(taskRow.slice(1, 3)).toMatch(/^(?:▌ |  )$/u);
      expect(taskRow.slice(3, 7)).toMatch(/^  [✓▣] $/u);
      expect(taskRow[5]).toBe("✓");
      expect(taskRow[7]).toBe("F");
      expect(pendingRow.slice(1, 5)).toBe("    ");
      expect(pendingRow[5]).toBe("▣");
      expect(phaseRow.slice(1, 4)).toMatch(/^(?:▌ |  )▸$/u);
      expect(first).toContain("l ledger");
      expect(first).toContain("C+↑/↓");
      expect(first).toContain("reorder");
      expect(first).toContain("C+shift+↑/↓");
      expect(first).toContain("drag task");

      // Hints live in Conversation, below a full-width borderMuted chrome rule; Input has no hints.
      const divider = dividerColumn(firstLines);
      const strip = stripRows(firstLines).at(-1)!;
      const firstPaneRows = rightText(firstLines).split("\n");
      const hintPaneRow = firstPaneRows.findIndex(row => row.includes("l ledger"));
      expect(hintPaneRow).toBeGreaterThan(0);
      expect(hintPaneRow).toBeLessThan(strip);
      const hintLine = firstLines.findIndex(line => plain(line).includes("l ledger"));
      const ruleLine = hintLine - 1;
      const ruleText = plain(firstLines[ruleLine]!).slice(divider + 2, -1);
      expect(ruleText).toMatch(/^─+$/u);
      // A blank spacer sits above the rule; the last hint row sits directly above the Input strip.
      expect(firstPaneRows[hintPaneRow - 2]!.trim()).toBe("");
      expect(firstPaneRows[strip - 1]).toContain("drag task");
      const rightEdge = visibleWidth(firstLines[ruleLine]!) - 2;
      expect(cellAt(firstLines[ruleLine]!, divider + 2)).toBe("─");
      expect(cellAt(firstLines[ruleLine]!, rightEdge)).toBe("─");
      const borderMuted = `\x1b[38;5;${FRAME_COLORS.borderMuted!}m`;
      expect(sgrAt(firstLines[ruleLine]!, divider + 2)).toBe(borderMuted);
      expect(sgrAt(firstLines[ruleLine]!, rightEdge)).toBe(borderMuted);
      const inputText = plain(inputRows(firstLines).join("\n"));
      expect(inputText).not.toContain("l ledger");
      expect(inputText).not.toContain("l list");
      expect(inputText).not.toContain("c messages");
      expect(inputText).not.toContain("drag task");
      expect(inputText).toContain("❯");

      // Prompt label and buffer render on a modally, replacing the composer; Escape cancels.
      h.view.handleInput("a");
      expect(h.view.focus).toBe("input");
      const promptedLines = h.view.render(120);
      const prompted = plain(promptedLines.join("\n"));
      expect(prompted).toContain("Add task:");
      expect(prompted).toContain("Enter to add · Esc to cancel");
      expect(plain(inputRows(promptedLines).join("\n"))).not.toContain("❯");
      h.view.handleInput("\x1b");
      expect(h.view.focus).toBe("conversation");
      const afterCancel = h.view.render(120);
      expect(plain(afterCancel.join("\n"))).not.toContain("Add task:");
      expect(plain(inputRows(afterCancel).join("\n"))).toContain("❯");

      // l toggles to the ledger newest-first and renders actor provenance and task budget rows.
      h.view.handleInput("l");
      const ledger = plain(h.view.render(120).join("\n"));
      expect(ledger).toContain("✓ Fix build");
      expect(ledger).toContain("Director (todo done)");
      expect(ledger).toContain("Operator (task budget)");
      expect(ledger).toContain("l list");
      expect(ledger.indexOf("task-fix-build")).toBeLessThan(ledger.indexOf("Director (todo done)"));
      h.view.handleInput("l");
      expect(plain(h.view.render(120).join("\n"))).toContain("▸ Plan (1/2)");

      // Header hit toggles to ledger and back; the Conversation hint hit toggles too.
      let lines = h.view.render(120);
      let row = plain(lines.find(line => plain(line).includes("TODO · 1/3 done"))!);
      h.view.handleInput(`\x1b[<0;${row.indexOf("ledger") + 1};${lines.findIndex(line => plain(line).includes("TODO · 1/3 done")) + 1}M`);
      expect(plain(h.view.render(120).join("\n"))).toContain("l list");
      // A repeated render hits #todoPaneCache and restores the cached hint hit rect.
      h.view.render(120);
      lines = h.view.render(120);
      const ledgerHintPaneRow = rightText(lines).split("\n").findIndex(paneRow => paneRow.includes("l list"));
      expect(ledgerHintPaneRow).toBeGreaterThan(0);
      expect(ledgerHintPaneRow).toBeLessThan(stripRows(lines).at(-1)!);
      const hintRow = lines.findIndex(line => plain(line).includes("l list"));
      row = plain(lines[hintRow]!);
      h.view.handleInput(`\x1b[<0;${row.indexOf("l list") + 1};${hintRow + 1}M`);
      expect(plain(h.view.render(120).join("\n"))).toContain("▸ Plan (1/2)");

      // Card fourth-row ` · ledger` hit selects the TODO thread in ledger mode.
      const cardLinesNow = plain(h.view.render(120).join("\n")).split("\n");
      const cardRow = cardLinesNow.findIndex(line => line.includes("1/3 done · 1 active · ledger"));
      const suffixAt = cardLinesNow[cardRow]!.indexOf("· ledger");
      h.view.handleInput(`\x1b[<0;${suffixAt + 1};${cardRow + 1}M`);
      expect(h.view.selectedThreadId).toBe(setup.todoId);
      expect(plain(h.view.render(120).join("\n"))).toContain("Operator (task budget)");
    });

    test("checklist footer keeps a blank spacer above the rule and hints against the Input strip", () => {
      const tasks = Array.from({ length: 30 }, (_, index) => ({
        content: `Task ${index + 1}`,
        status: "pending" as const,
      }));
      const setup = todoSetup([{ name: "Plan", tasks }]);
      const h = harness({
        board: setup.board,
        rows: 40,
        initialThreadId: setup.todoId,
        initialFocus: "conversation",
        todoPhases: setup.phases,
        todoLedger: () => setup.ledger,
        commitTodo: setup.commitTodo,
      });
      let lines = h.view.render(120);
      let strip = stripRows(lines).at(-1)!;
      let paneRows = rightText(lines).split("\n");
      const ruleRow = paneRows.slice(0, strip).findIndex(row => /^ *─+ *$/u.test(row));
      const hintRow = paneRows.findIndex(row => row.includes("l ledger"));
      expect(ruleRow).toBeGreaterThan(1);
      expect(hintRow).toBe(ruleRow + 1);
      // Blank spacer directly above the rule, checklist content directly above the spacer.
      expect(paneRows[ruleRow - 1]!.trim()).toBe("");
      expect(paneRows[ruleRow - 2]!.trim()).not.toBe("");
      // Wrapped hints run from the rule to the Input strip with no trailing blank row.
      expect(paneRows[strip - 1]).toContain("drag task");
      for (let row = hintRow; row < strip; row += 1) {
        expect(paneRows[row]!.trim()).not.toBe("");
      }

      // Hint clicks still hit their shifted rows: ledger from the checklist, list from the ledger.
      const clickHint = (label: string): void => {
        lines = h.view.render(120);
        const line = lines.findIndex(row => plain(row).includes(label));
        const col = plain(lines[line]!).indexOf(label);
        h.view.handleInput(`\x1b[<0;${col + 1};${line + 1}M`);
      };
      h.view.render(120);
      clickHint("l ledger");
      lines = h.view.render(120);
      strip = stripRows(lines).at(-1)!;
      paneRows = rightText(lines).split("\n");
      const listHintRow = paneRows.findIndex(row => row.includes("l list"));
      expect(listHintRow).toBeGreaterThan(0);
      expect(listHintRow).toBeLessThan(strip);
      expect(paneRows[strip - 1]).toContain("drag task");
      expect(plain(rightText(lines))).toContain("Operator (task budget)");
      clickHint("l list");
      expect(plain(rightText(h.view.render(120)))).toContain("l ledger");

      // Short panes keep the footer; the spacer returns as soon as one body row fits alongside it.
      h.setRows(12);
      lines = h.view.render(120);
      strip = stripRows(lines).at(-1)!;
      paneRows = rightText(lines).split("\n");
      let shortRule = paneRows.slice(0, strip).findIndex(row => /^ *─+ *$/u.test(row));
      expect(shortRule).toBeGreaterThan(0);
      expect(paneRows[shortRule - 1]!.trim()).not.toBe("");
      expect(paneRows[strip - 1]).toContain("drag task");
      h.setRows(14);
      lines = h.view.render(120);
      strip = stripRows(lines).at(-1)!;
      paneRows = rightText(lines).split("\n");
      shortRule = paneRows.slice(0, strip).findIndex(row => /^ *─+ *$/u.test(row));
      expect(paneRows[shortRule - 1]!.trim()).toBe("");
      expect(paneRows[shortRule - 2]!.trim()).not.toBe("");
      expect(paneRows[strip - 1]).toContain("drag task");
    });

    test("scrolled TODO footer clicks stay inert while visible rows still drag and click hints", () => {
      const buildScrolled = () => {
        const tasks = Array.from({ length: 50 }, (_, index) => ({
          content: `Task ${index + 1}`,
          status: "pending" as const,
        }));
        const setup = todoSetup([{ name: "Plan", tasks }]);
        const h = harness({
          board: setup.board,
          rows: 40,
          initialThreadId: setup.todoId,
          initialFocus: "conversation",
          todoPhases: setup.phases,
          todoLedger: () => setup.ledger,
          commitTodo: setup.commitTodo,
        });
        h.view.render(120);
        h.view.handleInput("\x1b[H");
        h.view.render(120);
        for (let step = 0; step < 20; step += 1) h.view.handleInput("\x1b[B");
        const lines = h.view.render(120);
        const strip = stripRows(lines).at(-1)!;
        const paneRows = rightText(lines).split("\n");
        const ruleRow = paneRows.slice(0, strip).findIndex(row => /^ *─+ *$/u.test(row));
        const contentHeight = ruleRow - 1;
        return { setup, h, lines, strip, paneRows, ruleRow, contentHeight };
      };

      const base = buildScrolled();
      expect(base.paneRows[0]).toContain("Task 3");
      expect(base.paneRows[base.contentHeight - 1]).toContain("Task 20");
      expect(base.paneRows.join("\n")).not.toContain("Task 21");
      expect(base.paneRows[base.contentHeight]!.trim()).toBe("");
      expect(base.paneRows[base.ruleRow]!.trim()).toMatch(/^─+$/u);

      for (const target of ["spacer", "rule", "hint"] as const) {
        const { setup, h, lines, paneRows, ruleRow, contentHeight } = buildScrolled();
        const divider = dividerColumn(lines);
        const before = rightText(lines);
        const paneRow = target === "spacer" ? contentHeight : target === "rule" ? ruleRow : ruleRow + 1;
        const clickRow = paneRow + 1;
        // The hint separator is inert; a painted key token now dispatches its key.
        const clickCol = divider + 2 + 9;
        const targetRow = paneRows.findIndex(row => row.includes("Task 10")) + 1;
        const targetCol = plain(lines[targetRow]!).indexOf("Task 10");
        h.view.handleInput(`\x1b[<0;${clickCol + 1};${clickRow + 1}M`);
        h.view.handleInput(`\x1b[<32;${targetCol + 1};${targetRow + 1}M`);
        h.view.handleInput(`\x1b[<0;${targetCol + 1};${targetRow + 1}m`);
        expect(setup.commits).toHaveLength(0);
        expect(rightText(h.view.render(120))).toBe(before);
      }

      const hint = buildScrolled();
      const hintPaneRow = hint.paneRows.findIndex(row => row.includes("l ledger"));
      const hintCol = plain(hint.lines[hintPaneRow + 1]!).indexOf("l ledger");
      hint.h.view.handleInput(`\x1b[<0;${hintCol + 1};${hintPaneRow + 2}M`);
      expect(plain(rightText(hint.h.view.render(120)))).toContain("Operator (task budget)");

      const drag = buildScrolled();
      const boardRow = (label: string): number => drag.paneRows.findIndex(row => row.includes(label)) + 1;
      const fromRow = boardRow("Task 10");
      const fromCol = plain(drag.lines[fromRow]!).indexOf("Task 10");
      const toRow = boardRow("Task 15");
      const toCol = plain(drag.lines[toRow]!).indexOf("Task 15");
      drag.h.view.handleInput(`\x1b[<0;${fromCol + 1};${fromRow + 1}M`);
      drag.h.view.handleInput(`\x1b[<32;${toCol + 1};${toRow + 1}M`);
      drag.h.view.handleInput(`\x1b[<0;${toCol + 1};${toRow + 1}m`);
      expect(drag.setup.commits).toHaveLength(1);
      const moved = drag.setup.commits[0]!.phases[0]!.tasks.map(task => task.content);
      expect(moved.indexOf("Task 10")).toBeGreaterThan(moved.indexOf("Task 15"));
    });

    test("TODO selection dragged into the footer stays on visible content rows", async () => {
      const entries: TodoLedgerEntry[] = Array.from({ length: 60 }, (_, index) => ({
        at: 1_000 + index,
        kind: "completed",
        actor: "director-tool",
        task: `Entry ${String(index).padStart(2, "0")}`,
        tag: `task-entry-${index}`,
        op: "done",
      }));
      const setup = todoSetup();
      const copies: string[] = [];
      const h = harness({
        board: setup.board,
        rows: 40,
        initialThreadId: setup.todoId,
        initialFocus: "conversation",
        todoPhases: setup.phases,
        todoLedger: () => entries,
        copy: async text => {
          copies.push(text);
          return { ok: true };
        },
      });
      h.view.render(120);
      h.view.handleInput("l");
      h.view.render(120);
      h.view.handleInput("\x1b[H");
      h.view.render(120);
      h.view.handleInput("\x1b[6~");
      const lines = h.view.render(120);
      const strip = stripRows(lines).at(-1)!;
      const paneRows = rightText(lines).split("\n");
      const ruleRow = paneRows.slice(0, strip).findIndex(row => /^ *─+ *$/u.test(row));
      const contentHeight = ruleRow - 1;
      const lastVisible = paneRows[contentHeight - 1]!;
      const text = rightText(lines);
      expect(lastVisible).toContain("Entry 26");
      expect(text).not.toContain("Entry 23");
      expect(paneRows[contentHeight]!.trim()).toBe("");
      expect(paneRows[ruleRow]!.trim()).toMatch(/^─+$/u);
      const divider = dividerColumn(lines);
      const expected = lastVisible.slice(1, -1).trimEnd();
      expect(expected).toContain("Entry 26");
      const startRow = contentHeight;
      const startCol = divider + 2;
      const endRow = ruleRow + 2;
      const endCol = visibleWidth(lines[0]!) - 3;
      h.view.handleInput(`\x1b[<0;${startCol + 1};${startRow + 1}M`);
      h.view.handleInput(`\x1b[<32;${endCol + 1};${endRow + 1}M`);
      h.view.handleInput(`\x1b[<0;${endCol + 1};${endRow + 1}m`);
      const after = h.view.render(120);
      expect(after[contentHeight]!).toContain("\x1b[7m");
      for (let paneRow = contentHeight; paneRow < strip; paneRow += 1) {
        expect(after[paneRow + 1]!).not.toContain("\x1b[7m");
      }
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
      expect(copies).toEqual([expected]);
      expect(copies[0]).not.toMatch(/[─│]/u);
      expect(copies[0]).not.toContain("l ledger");
      expect(copies[0]).not.toContain("drag task");
    });

    test("budget bar mirrors Oversight session-wide, edits target Oversight, and task meter renders", () => {
      const setup = todoSetup();
      const caps: BudgetCaps = { tokens: null, cost: null, seconds: null };
      const budgetView = {
        caps,
        spend: { tokens: 0, cost: 0 },
        wallclockMs: 0,
        state: budgetState({ ...caps, elapsedMs: 0 }, { tokens: 0, cost: 0 }, 0),
      };
      const setCalls: Array<{ id: string; caps: BudgetCaps | null }> = [];
      const taskView: TaskBudgetView = todoTaskBudgetView(
        { tokens: 1000, cost: null, seconds: null, elapsedMs: 0 },
        { tokens: 820, cost: 0 },
        0,
      );
      const h = harness({
        board: setup.board,
        rows: 40,
        initialThreadId: setup.todoId,
        initialFocus: "conversation",
        todoPhases: setup.phases,
        todoLedger: () => setup.ledger,
        budget: id => (id === "t1" ? budgetView : undefined),
        setBudget: (id, next) => {
          setCalls.push({ id, caps: next });
          return { ok: true };
        },
        todoTaskBudget: tag => (tag === "task-fix-build" ? taskView : undefined),
        setTodoTaskBudget: () => ({ ok: true }),
      });
      const text = plain(h.view.render(120).join("\n"));
      expect(text).toContain("budget session-wide");
      expect(text).toContain("82%");
      const lines = h.view.render(120);
      const barRow = lines.findIndex(line => plain(line).includes("budget session-wide"));
      expect(plain(lines[barRow - 1]!).slice(dividerColumn(lines) + 2, -2).trim()).toMatch(/^─+$/);
      const bar = plain(lines[barRow]!);
      const col = bar.indexOf("tokens", bar.indexOf("budget session-wide"));
      h.view.handleInput(`\x1b[<0;${col + 1};${barRow + 1}M`);
      h.view.handleInput("100");
      h.view.handleInput("\r");
      expect(setCalls).toEqual([{ id: "t1", caps: { tokens: 100, cost: null, seconds: null } }]);

      // Clicking the task meter opens the three-field task budget prompt.
      const meterLines = h.view.render(120);
      const meterRow = meterLines.findIndex(line => plain(line).includes("82%"));
      const meterCol = plain(meterLines[meterRow]!).indexOf("82%");
      h.view.handleInput(`\x1b[<0;${meterCol + 1};${meterRow + 1}M`);
      const prompt = plain(h.view.render(120).join("\n"));
      expect(prompt).toContain("Task budget: Fix build");
      expect(prompt).toContain("tab next · enter save · esc cancel");
    });

    test("returning to OVERSIGHT from TODO shows its conversation again", () => {
      const setup = todoSetup();
      const long = Array.from({ length: 40 }, (_, index) => `oversight line ${index}`).join("\n");
      post(setup.board, "t1", long, 25);
      const h = harness({
        board: setup.board,
        rows: 40,
        initialThreadId: "t1",
        todoPhases: setup.phases,
        todoLedger: () => setup.ledger,
      });
      expect(rightText(h.view.render(120))).toContain("oversight line 39");
      h.view.handleInput("\x1b[B");
      expect(h.view.selectedThreadId).toBe(setup.todoId);
      expect(rightText(h.view.render(120))).toContain("TODO · 1/3 done");
      h.view.handleInput("\x1b[A");
      expect(h.view.selectedThreadId).toBe("t1");
      const back = rightText(h.view.render(120));
      expect(back).toContain("oversight line 39");
      expect(back).not.toContain("▸ Plan (1/2)");
    });

    test("form overrides the TODO editor and returns afterward", () => {
      const setup = todoSetup();
      const h = harness({
        board: setup.board,
        rows: 40,
        initialThreadId: setup.todoId,
        initialFocus: "conversation",
        todoPhases: setup.phases,
        commitTodo: setup.commitTodo,
      });
      // A form on the TODO thread: normal conversation under the form, editor after answering.
      post(setup.board, setup.todoId, "Which?", 40, FORM_HTML);
      const withForm = plain(h.view.render(120).join("\n"));
      expect(withForm).toContain("Which database?");
      expect(withForm).not.toContain("▸ Plan (1/2)");
      h.view.handleInput("\x1b");
      h.view.handleInput("\x1b");
      expect(plain(h.view.render(120).join("\n"))).toContain("▸ Plan (1/2)");
    });

    test("Input stays the composer with the checklist visible; Enter sends and Ctrl+Up recalls", async () => {
      const setup = todoSetup();
      post(setup.board, setup.todoId, "Director check-in", 25);
      const recalls: string[] = [];
      const h = harness({
        board: setup.board,
        rows: 40,
        initialThreadId: setup.todoId,
        initialFocus: "conversation",
        todoPhases: setup.phases,
        todoLedger: () => setup.ledger,
        commitTodo: setup.commitTodo,
        recallQueued: id => {
          recalls.push(id);
          return "queued note";
        },
      });

      // The composer shows its prompt pip even while Conversation owns the checklist.
      let lines = h.view.render(120);
      expect(h.view.focus).toBe("conversation");
      const initialInput = plain(inputRows(lines).join("\n"));
      expect(initialInput).toContain("❯");
      expect(initialInput).not.toContain("l ledger");
      expect(initialInput).not.toContain("c messages");

      // Tab and Shift+Tab reach the composer; Enter from Conversation falls through to focus Input.
      h.view.handleInput("\t");
      expect(h.view.focus).toBe("input");
      h.view.handleInput("\x1b[Z");
      expect(h.view.focus).toBe("conversation");
      h.view.handleInput("\r");
      expect(h.view.focus).toBe("input");
      expect(plain(rightText(h.view.render(120)))).toContain("▸ Plan (1/2)");

      // Single-letter TODO shortcuts do not fire while the composer has focus.
      h.view.handleInput("a checklist note");
      lines = h.view.render(120);
      expect(composerText(lines)).toBe("a checklist note");
      expect(plain(lines.join("\n"))).not.toContain("Add task:");
      expect(plain(rightText(lines))).toContain("▸ Plan (1/2)");
      expect(plain(rightText(lines))).toContain("l ledger");

      // Enter sends through the normal composer path; the checklist stays visible.
      h.view.handleInput("\r");
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      expect(h.sent).toEqual([[setup.todoId, "a checklist note"]]);
      lines = h.view.render(120);
      expect(composerText(lines)).toBe("Reply to this thread");
      expect(plain(rightText(lines))).toContain("▸ Plan (1/2)");
      expect(plain(rightText(lines))).toContain("l ledger");

      // Ctrl+Up in the empty composer still recalls the queued prompt.
      h.view.handleInput("\x1b[1;5A");
      expect(recalls).toEqual([setup.todoId]);
      expect(composerText(h.view.render(120))).toBe("queued note");

      // Clicking a checklist row focuses Conversation; clicking Input reaches the composer.
      lines = h.view.render(120);
      const phaseRow = lines.findIndex(line => plain(line).includes("▸ Plan (1/2)"));
      const phaseCol = plain(lines[phaseRow]!).indexOf("Plan");
      h.view.handleInput(`\x1b[<0;${phaseCol + 1};${phaseRow + 1}M`);
      expect(h.view.focus).toBe("conversation");
      lines = h.view.render(120);
      const composerRow = lines.findIndex(line => plain(line).includes("queued note"));
      const composerCol = plain(lines[composerRow]!).indexOf("queued note");
      h.view.handleInput(`\x1b[<0;${composerCol + 1};${composerRow + 1}M`);
      expect(h.view.focus).toBe("input");
    });

    test("c toggles Conversation between checklist and thread messages, hiding the footer", () => {
      const setup = todoSetup();
      post(setup.board, setup.todoId, "Director check-in", 25);
      const h = harness({
        board: setup.board,
        rows: 40,
        initialThreadId: setup.todoId,
        initialFocus: "conversation",
        theme: frameTheme,
        todoPhases: setup.phases,
        todoLedger: () => setup.ledger,
      });
      let lines = h.view.render(120);
      expect(plain(rightText(lines))).toContain("▸ Plan (1/2)");
      expect(plain(rightText(lines))).toContain("l ledger");
      expect(plain(rightText(lines))).not.toContain("Director check-in");

      h.view.handleInput("c");
      expect(h.view.focus).toBe("conversation");
      lines = h.view.render(120);
      let paneRows = rightText(lines).split("\n");
      let strip = stripRows(lines).at(-1)!;
      let conversation = paneRows.slice(0, strip).join("\n");
      expect(conversation).toContain("Director check-in");
      expect(conversation).not.toContain("▸ Plan (1/2)");
      expect(conversation).not.toContain("l ledger");
      expect(conversation).not.toContain("c messages");
      expect(conversation).not.toContain("drag task");
      expect(paneRows.slice(0, strip).some(row => /^ *─+ *$/u.test(row))).toBe(false);
      const modeInput = plain(inputRows(lines).join("\n"));
      expect(modeInput).toContain("❯");
      expect(modeInput).not.toContain("l ledger");
      expect(modeInput).not.toContain("c messages");

      // c returns to the checklist with its rule and hints.
      h.view.handleInput("c");
      lines = h.view.render(120);
      paneRows = rightText(lines).split("\n");
      strip = stripRows(lines).at(-1)!;
      const hintPaneRow = paneRows.findIndex(row => row.includes("l ledger"));
      expect(hintPaneRow).toBeGreaterThan(0);
      expect(hintPaneRow).toBeLessThan(strip);
      expect(paneRows[hintPaneRow - 1]!.trim()).toMatch(/^─+$/u);
      expect(plain(rightText(lines))).toContain("▸ Plan (1/2)");
    });

    test("delete prompt names the phase and tasks, owns keys, and returns focus to Conversation", () => {
      const setup = todoSetup();
      const h = harness({
        board: setup.board,
        rows: 40,
        initialThreadId: setup.todoId,
        initialFocus: "conversation",
        todoPhases: setup.phases,
        todoLedger: () => setup.ledger,
        commitTodo: setup.commitTodo,
      });
      h.view.render(120);
      // Select the phase row (default selection is the first task) and open delete confirmation.
      h.view.handleInput("\x1b[A");
      h.view.handleInput("\x7f");
      let lines = h.view.render(120);
      let text = plain(lines.join("\n"));
      expect(h.view.focus).toBe("input");
      expect(text).toContain('Delete phase "Plan" and 2 tasks');
      expect(text).toContain("Enter to confirm · Esc to cancel");
      const promptInput = plain(inputRows(lines).join("\n"));
      expect(promptInput).not.toContain("❯");
      expect(promptInput).toContain('Delete phase "Plan" and 2 tasks');

      // The modal prompt owns keys: typing does nothing and c does not toggle conversation.
      h.view.handleInput("x");
      h.view.handleInput("c");
      lines = h.view.render(120);
      expect(plain(lines.join("\n"))).toContain('Delete phase "Plan" and 2 tasks');
      expect(plain(rightText(lines))).toContain("▸ Plan (1/2)");

      // Escape cancels and returns to Conversation with the composer restored.
      h.view.handleInput("\x1b");
      expect(h.view.focus).toBe("conversation");
      lines = h.view.render(120);
      expect(plain(lines.join("\n"))).not.toContain('Delete phase "Plan"');
      expect(plain(inputRows(lines).join("\n"))).toContain("❯");
      expect(setup.commits).toHaveLength(0);

      // Reopen and confirm: the phase and its two tasks are deleted.
      h.view.handleInput("\x7f");
      h.view.handleInput("\r");
      expect(h.view.focus).toBe("conversation");
      expect(setup.commits).toHaveLength(1);
      expect(setup.commits[0]!.actor).toBe("operator-editor");
      expect(setup.commits[0]!.phases.map(phase => phase.name)).toEqual(["Ship"]);
      lines = h.view.render(120);
      text = plain(lines.join("\n"));
      expect(text).not.toContain("▸ Plan (1/2)");
      expect(text).not.toContain("✓ Fix build");
      expect(text).toContain("▸ Ship (0/1)");
      expect(plain(inputRows(lines).join("\n"))).toContain("❯");
    });
  });
});

describe("context meter extras", () => {
  const GLYPHS = presetSymbols("unicode");
  const SHRINK = GLYPHS["context.shrink"]!;
  const SPEC = GLYPHS["context.speculation"]!;
  const THRESHOLD = GLYPHS["context.compaction"]!;
  const LONG_BODY = Array.from({ length: 40 }, (_, index) => `Body line ${index + 1}`).join("\n");

  function mainFacts(overrides: Partial<BoardStatusFacts> = {}): BoardStatusFacts {
    return {
      cwd: "/tmp/viboard",
      model: "demo-model",
      contextPercent: 42,
      contextTokens: 84_000,
      contextWindow: 200_000,
      compactionPercent: 85,
      speculationPercent: 70,
      ...overrides,
    };
  }

  function workerThread(id = "0-Explore"): Thread {
    return {
      id,
      title: "Explore #1",
      status: "open",
      createdAt: 5_000,
      messages: [{ author: "operator", text: "Audit", at: 5_000, label: "Director" }],
      kind: "irc",
      agentId: id,
      agentName: "Explore",
    };
  }

  function workerFacts(overrides: Partial<BoardStatusFacts> = {}): BoardStatusFacts {
    return {
      cwd: "/tmp/viboard",
      model: "worker-model",
      thinkingLevel: "low",
      contextPercent: 12,
      contextTokens: 12_000,
      contextWindow: 100_000,
      compactionPercent: 80,
      speculationPercent: 60,
      compactionCount: 3,
      speculationState: "running",
      ...overrides,
    };
  }

  function detailSnapshot(): ContextDetailSnapshot {
    return {
      breakdown: {
        contextWindow: 200_000,
        usedTokens: 84_000,
        autoCompactBufferTokens: 16_000,
        freeTokens: 100_000,
        thresholdTokens: 170_000,
        snapcompact: {
          visionCapable: true,
          systemPrompt: {
            applied: true,
            textTokens: 20_000,
            frames: 2,
            imageTokens: 8_000,
            savedTokens: 12_000,
            scope: "agents-md",
          },
          toolResults: {
            total: 3,
            swapped: 2,
            textTokens: 15_000,
            frames: 2,
            imageTokens: 7_000,
            savedTokens: 7_000,
          },
          savedTokens: 19_000,
        },
      },
      view: {
        categories: [
          {
            id: "system-prompt",
            label: "System Prompt",
            tokens: 10_000,
            entries: [{ id: "sys", label: "System Prompt", text: "Base instructions", tokens: 10_000 }],
          },
          {
            id: "assistant-messages",
            label: "Assistant Messages",
            tokens: 60_000,
            entries: [
              {
                id: "a1",
                label: "Reply one",
                text: LONG_BODY,
                tokens: 45_000,
                info: "assistant",
                path: "/tmp/project/src/file.ts",
                callId: "call_1",
              },
              { id: "a2", label: "Reply two", text: "Second reply body", tokens: 15_000 },
            ],
          },
          {
            id: "tool-output",
            label: "Tool Output",
            tokens: 6_000,
            entries: Array.from({ length: 12 }, (_, index) => ({
              id: `tool-${index}`,
              label: `Result ${index}`,
              text: index === 0 ? LONG_BODY : `Tool body ${index}`,
              tokens: 500,
            })),
          },
          {
            id: "user-messages",
            label: "User / Developer Messages",
            tokens: 8_000,
            entries: [
              { id: "u1", label: "User one", text: "First user request", tokens: 5_000 },
              { id: "u2", label: "User two", text: "Second user request", tokens: 3_000 },
            ],
          },
        ],
        notices: ["Notice line"],
      },
    };
  }

  function stripRow(lines: readonly string[]): number {
    return stripRows(lines)[0]!;
  }

  /** Plain text of the right pane's Input strip row. */
  function inputStripText(lines: readonly string[]): string {
    const row = stripRow(lines);
    const divider = dividerColumn(lines);
    return plain(inner(lines)[row]!).slice(divider + 1, -1);
  }

  function clickInputCell(view: BoardView, localCol: number, width = 120): readonly string[] {
    const lines = view.render(width);
    const divider = dividerColumn(lines);
    const x = divider + 2 + localCol;
    const y = stripRow(lines) + 2;
    view.handleInput(`\x1b[<0;${x};${y}M`);
    return lines;
  }

  /** Click a row showing `text` in the Input pane. */
  function clickDetailRow(view: BoardView, text: string, width = 120): void {
    const lines = view.render(width);
    const divider = dividerColumn(lines);
    const strip = stripRow(lines);
    const index = lines.findIndex((line, at) => {
      if (at < strip + 2) return false;
      return plain(line).slice(divider + 1, -1).includes(text);
    });
    expect(index).toBeGreaterThanOrEqual(0);
    view.handleInput(`\x1b[<0;${divider + 4};${index + 1}M`);
  }

  async function flush(): Promise<void> {
    for (let step = 0; step < 8; step += 1) await Promise.resolve();
  }

  test("gauge paints mark, ×2 and speculation states at 120 and 85 columns without changing height", () => {
    const board = createBoard();
    const id = create(board, "Fresh", 10);
    let facts = mainFacts({
      compactionCount: 2,
      pendingCompaction: { method: "snapcompact", targetTokens: 120_000 },
      speculationState: "armed",
    });
    const h = harness({
      board,
      initialThreadId: id,
      initialFocus: "input",
      rows: 40,
      theme: frameTheme,
      status: () => facts,
    });
    const armed = new Map<number, readonly string[]>();
    for (const width of [120, 85]) {
      const lines = h.view.render(width);
      expect(lines).toHaveLength(40);
      for (const line of lines) expect(visibleWidth(line)).toBe(width);
      const strip = inputStripText(lines);
      expect(strip).toContain("200K ×2");
      expect(strip).toContain(SHRINK);
      expect(strip).toContain(SPEC);
      expect(strip).toContain(THRESHOLD);
      armed.set(width, lines);
      // The extra marks and count never change the height of the frame.
      expect(lines).toHaveLength(h.view.render(width).length);
    }
    // Baseline without extras keeps the same frame height.
    facts = mainFacts();
    for (const width of [120, 85]) expect(h.view.render(width)).toHaveLength(40);
    // Running speculation repaints the strip differently from the armed accent, at both widths.
    for (const width of [120, 85]) {
      facts = mainFacts({
        compactionCount: 2,
        pendingCompaction: { method: "snapcompact", targetTokens: 120_000 },
        speculationState: "running",
      });
      const running = h.view.render(width);
      expect(running).toHaveLength(40);
      for (const line of running) expect(visibleWidth(line)).toBe(width);
      expect(plain(running.join("\n"))).toBe(plain(armed.get(width)!.join("\n")));
      expect(running.join("\n")).not.toBe(armed.get(width)!.join("\n"));
      expect(inputStripText(running)).toContain(SPEC);
    }
  });

  test("shrink click cancels the viewed thread's pending compaction and opens no panel", () => {
    const board = createBoard();
    const id = create(board, "Fresh", 10);
    const cancelled: Array<string | undefined> = [];
    const facts = mainFacts({
      pendingCompaction: { method: "snapcompact", targetTokens: 120_000 },
    });
    const h = harness({
      board,
      initialThreadId: id,
      initialFocus: "input",
      rows: 40,
      status: () => facts,
      cancelPendingCompaction: threadId => cancelled.push(threadId),
    });
    const lines = h.view.render(120);
    const strip = inputStripText(lines);
    const at = strip.indexOf(SHRINK);
    expect(at).toBeGreaterThanOrEqual(0);
    const localCol = visibleWidth(strip.slice(0, at));
    clickInputCell(h.view, localCol);
    expect(cancelled).toEqual([id]);
    const after = h.view.render(120);
    expect(rightText(after)).not.toContain("↑↓ browse · enter open · esc close");
    expect(rightText(after)).toContain("Reply to this thread");
    expect(h.results).toEqual([]);
  });

  test("gauge click opens Context detail with loading facts then the full director overview", async () => {
    const board = createBoard();
    const id = create(board, "Fresh", 10);
    const deferred = Promise.withResolvers<ContextDetailSnapshot | undefined>();
    const calls: string[] = [];
    const facts = mainFacts({
      compactionCount: 2,
      pendingCompaction: { method: "remote", reason: "model-switch", targetTokens: 64_000 },
      speculationState: "armed",
    });
    const h = harness({
      board,
      initialThreadId: id,
      initialFocus: "input",
      rows: 90,
      status: () => facts,
      readContextDetail: threadId => {
        calls.push(threadId);
        return deferred.promise;
      },
    });
    const initial = clickInputCell(h.view, 3);
    expect(inputStripText(initial)).toContain(THRESHOLD);
    expect(calls).toEqual([id]);
    const loading = h.view.render(120);
    const loadingRight = rightText(loading);
    expect(loadingRight).toContain("Context · loading…");
    expect(loadingRight).toContain("84K of 200K tokens");
    expect(loadingRight).toContain("Compacted 2 times");
    expect(loadingRight).toContain("Auto-compact at 85%");
    expect(loadingRight).toContain("Compaction summary ready");
    expect(loadingRight.replace(/\s+/g, " ")).toContain(
      "Server compaction to <64k tokens on send (model switch) · click ⇲ to cancel",
    );
    expect(loadingRight).not.toContain("Reply to this thread");
    expect(calls).toEqual([id]);

    deferred.resolve(detailSnapshot());
    await flush();
    const overview = h.view.render(120);
    const right = rightText(overview);
    expect(right).toContain("Context · 42% used · 84K of 200K");
    expect(right).toContain("86K left before auto-compaction at 85%");
    expect(right).toContain("System Prompt");
    expect(right).toContain("Assistant Messages");
    expect(right).toContain("Auto-Compact Buffer");
    expect(right).toContain("Free Space");
    expect(right).toContain("Snapcompact (estimated wire savings)");
    expect(right).toContain("Next request: ~65K tokens on the wire");
    expect(right).toContain("Notice line");
    expect(right).toContain("↑↓ browse · enter open · esc close");
    expect(right).not.toContain("Reply to this thread");
    expect(calls).toEqual([id]);
  });

  test("missing, undefined or failing detail reads paint facts plus the unavailable note", async () => {
    const board = createBoard();
    const id = create(board, "Fresh", 10);
    const facts = mainFacts({ compactionCount: 2, speculationState: "armed" });
    const cases: Array<(() => Promise<ContextDetailSnapshot | undefined>) | undefined> = [
      undefined,
      async () => undefined,
      async () => {
        throw new Error("snapshot failed");
      },
    ];
    for (const reader of cases) {
      const h = harness({
        board,
        initialThreadId: id,
        initialFocus: "input",
        rows: 70,
        status: () => facts,
        readContextDetail: reader,
      });
      h.view.openContextDetail();
      await flush();
      const right = rightText(h.view.render(120));
      expect(right).toContain("84K of 200K tokens");
      expect(right).toContain("Compacted 2 times");
      expect(right).toContain("Auto-compact at 85%");
      expect(right).toContain("Compaction summary ready");
      expect(right).toContain("Full breakdown unavailable on this host.");
      expect(right).toContain("↑↓ browse · enter open · esc close");
      expect(right).not.toContain("Auto-Compact Buffer");
      expect(right).not.toContain("Reply to this thread");
    }
  });

  test("overview, category and entry views navigate by keys, row clicks and back, Restoring the composer", async () => {
    const board = createBoard();
    const id = create(board, "Fresh", 10);
    const drafts = new Map([[id, "draft text"]]);
    const h = harness({
      board,
      initialThreadId: id,
      initialFocus: "input",
      rows: 90,
      drafts,
      status: () => mainFacts(),
      readContextDetail: async () => detailSnapshot(),
    });
    h.view.openContextDetail();
    await flush();
    let right = rightText(h.view.render(120));
    expect(right).toContain("Context · 42% used · 84K of 200K");
    expect(right).toContain("↑↓ browse · enter open · esc close");
    const selectedRow = right.split("\n").find(row => row.includes("System Prompt") && row.includes("▌"));
    expect(selectedRow).toBeDefined();

    h.view.handleInput("\x1b[B");
    right = rightText(h.view.render(120));
    expect(right.split("\n").find(row => row.includes("Assistant Messages") && row.includes("▌"))).toBeDefined();
    h.view.handleInput("\r");
    right = rightText(h.view.render(120));
    expect(right).toContain("Context · Assistant Messages · 60K tokens · 30.0%");
    expect(right).toContain("↑↓ select · enter view · esc back");
    expect(right).toContain("[Reply one] 45,000 tokens");
    expect(right).toContain("[Reply two] 15,000 tokens");
    expect(right).toContain("assistant · /tmp/project/src/file.ts");
    expect(right).toContain("call_1");
    expect(right).toContain("… more · enter view");
    h.view.handleInput("\x1b[B");
    right = rightText(h.view.render(120));
    expect(right).toContain("Second reply body");
    h.view.handleInput("\r");
    right = rightText(h.view.render(120));
    expect(right).toContain("Context · Assistant Messages · Reply two");
    expect(right).toContain("↑↓ scroll · esc back");
    expect(right).toContain("Second reply body");
    h.view.handleInput("\x1b[D");
    right = rightText(h.view.render(120));
    expect(right).toContain("↑↓ select · enter view · esc back");
    h.view.handleInput("\x1b[D");
    right = rightText(h.view.render(120));
    expect(right).toContain("↑↓ browse · enter open · esc close");
    // Right opens the selected category again; Esc backs out, then closes from the overview.
    h.view.handleInput("\x1b[C");
    right = rightText(h.view.render(120));
    expect(right).toContain("↑↓ select · enter view · esc back");
    h.view.handleInput("\x1b");
    right = rightText(h.view.render(120));
    expect(right).toContain("↑↓ browse · enter open · esc close");
    h.view.handleInput("\x1b");
    expect(h.results).toEqual([]);
    expect(composerText(h.view.render(120))).toBe("draft text");
    expect(rightText(h.view.render(120))).not.toContain("↑↓ browse · enter open · esc close");

    // Row clicks: click selects, clicking the selected row opens; same for entries.
    h.view.openContextDetail();
    await flush();
    clickDetailRow(h.view, "Assistant Messages");
    right = rightText(h.view.render(120));
    expect(right).toContain("↑↓ browse · enter open · esc close");
    expect(right.split("\n").find(row => row.includes("Assistant Messages") && row.includes("▌"))).toBeDefined();
    clickDetailRow(h.view, "Assistant Messages");
    right = rightText(h.view.render(120));
    expect(right).toContain("↑↓ select · enter view · esc back");
    clickDetailRow(h.view, "[Reply two]");
    right = rightText(h.view.render(120));
    expect(right).toContain("Second reply body");
    clickDetailRow(h.view, "[Reply two]");
    right = rightText(h.view.render(120));
    expect(right).toContain("Context · Assistant Messages · Reply two");
    h.view.handleInput("\x1b[D");
    h.view.handleInput("\x1b");
    h.view.handleInput("\x1b");

    // Back at the composer with the draft intact; Esc closed the panel, not the board.
    expect(h.results).toEqual([]);
    expect(h.view.focus).toBe("input");
    expect(composerText(h.view.render(120))).toBe("draft text");
    expect(drafts.get(id)).toBe("draft text");
  });

  test("modal keys swallow typing and paste, tab still moves focus, and Esc restores the form", async () => {
    const board = createBoard();
    const id = open(board, "One", "Which?", 10, FORM_HTML);
    const drafts = new Map<string, string>();
    const h = harness({
      board,
      initialThreadId: id,
      initialFocus: "input",
      rows: 70,
      drafts,
      status: () => mainFacts(),
      readContextDetail: async () => detailSnapshot(),
    });
    h.view.render(120);
    tabToForm(h.view);
    h.view.openContextDetail();
    await flush();
    expect(rightText(h.view.render(120))).toContain("↑↓ browse · enter open · esc close");
    // Typing and paste are swallowed while the panel is modal.
    h.view.handleInput("abc");
    h.view.handleInput(`\x1b[200~pasted\x1b[201~`);
    expect(drafts.get(id)).toBeUndefined();
    // Tab passes through: focus moves, while the panel stays mounted.
    h.view.handleInput("\t");
    expect(h.view.focus).not.toBe("form");
    expect(rightText(h.view.render(120))).toContain("↑↓ browse · enter open · esc close");
    expect(h.view.selectedThreadId).toBe(id);
    // Escape closes only the panel and returns focus to the form with answers intact.
    h.view.handleInput("\x1b");
    const after = h.view.render(120);
    expect(h.results).toEqual([]);
    expect(h.view.focus).toBe("form");
    expect(rightText(after)).toContain("Which database?");
    expect(rightText(after)).toContain("Submit");
    expect(rightText(after)).not.toContain("↑↓ browse · enter open · esc close");
  });

  test("category list and entry body scroll with Page, Home, End, arrows and the wheel", async () => {
    const board = createBoard();
    const id = create(board, "Fresh", 10);
    const h = harness({
      board,
      initialThreadId: id,
      initialFocus: "input",
      rows: 70,
      status: () => mainFacts(),
      readContextDetail: async () => detailSnapshot(),
    });
    h.view.openContextDetail();
    await flush();
    // Select Tool Output (fourth overview row; arrows skip non-openable buffer/free).
    clickDetailRow(h.view, "Tool Output");
    clickDetailRow(h.view, "Tool Output");
    let right = rightText(h.view.render(120));
    expect(right).toContain("Context · Tool Output · 6K tokens · 3.0%");
    expect(right).toContain("[Result 0] 500 tokens");
    expect(right).toContain("… more · enter view");
    expect(right).not.toContain("Body line 40");
    // PageDown scrolls a category with many entries.
    const beforePage = right;
    h.view.handleInput("\x1b[6~");
    right = rightText(h.view.render(120));
    expect(right).not.toBe(beforePage);
    expect(right).toContain("↑↓ select · enter view · esc back");
    // Home jumps the list back and the arrow moves selection, revealing Result 0.
    h.view.handleInput("\x1b[H");
    h.view.handleInput("\x1b[A");
    h.view.handleInput("\x1b[A");
    right = rightText(h.view.render(120));
    expect(right).toContain("[Result 0] 500 tokens");
    h.view.handleInput("\r");
    right = rightText(h.view.render(120));
    expect(right).toContain("Context · Tool Output · Result 0");
    expect(right).toContain("↑↓ scroll · esc back");
    const showsBodyLine = (text: string, line: number): boolean =>
      text.split("\n").some(row => row.trim() === `Body line ${line}`);
    expect(showsBodyLine(right, 1)).toBe(true);
    expect(showsBodyLine(right, 40)).toBe(false);

    // PageDown / End / Home / Down move the entry body.
    h.view.handleInput("\x1b[6~");
    right = rightText(h.view.render(120));
    expect(showsBodyLine(right, 1)).toBe(false);
    h.view.handleInput("\x1b[F");
    right = rightText(h.view.render(120));
    expect(showsBodyLine(right, 40)).toBe(true);
    h.view.handleInput("\x1b[H");
    right = rightText(h.view.render(120));
    expect(showsBodyLine(right, 1)).toBe(true);
    h.view.handleInput("\x1b[B");
    right = rightText(h.view.render(120));
    expect(showsBodyLine(right, 1)).toBe(false);
    expect(showsBodyLine(right, 2)).toBe(true);
    // Wheel down over the body scrolls by three rows and repaints.
    const wheelLine = h.view.render(120).findIndex(line => plain(line).includes("Context · Tool Output · Result 0"));
    expect(wheelLine).toBeGreaterThan(0);
    const divider = dividerColumn(h.view.render(120));
    const beforeWheel = rightText(h.view.render(120));
    h.view.handleInput(`\x1b[<65;${divider + 4};${wheelLine + 1}M`);
    const afterWheel = rightText(h.view.render(120));
    expect(afterWheel).not.toBe(beforeWheel);
  });

  test("compaction overlay outranks Context detail and keeps its Escape behavior", async () => {
    const board = createBoard();
    const id = create(board, "Fresh", 10);
    let run: CompactRun | undefined;
    let compacts = 0;
    let compactsStarted = 0;
    const h = harness({
      board,
      initialThreadId: id,
      initialFocus: "input",
      rows: 70,
      status: () => mainFacts(),
      readContextDetail: async () => detailSnapshot(),
      compactRun: () => run,
      compact: async () => {
        compactsStarted += 1;
      },
    });
    h.view.openContextDetail();
    await flush();
    expect(rightText(h.view.render(120))).toContain("↑↓ browse · enter open · esc close");

    run = { initiator: "board", phase: "running", startedAt: Date.now() - 500, map: compactMapFixture() };
    let lines = h.view.render(120);
    expect(rightText(lines)).toContain("Compacting");
    expect(rightText(lines)).not.toContain("↑↓ browse · enter open · esc close");
    // Escape on the covering overlay moves focus to Threads without closing the board.
    h.view.handleInput("\x1b");
    expect(h.view.focus).toBe("threads");
    expect(h.results).toEqual([]);
    lines = h.view.render(120);
    expect(rightText(lines)).toContain("Compacting");
    run = undefined;
    // The detail was dismissed by compaction and stays closed afterward.
    lines = h.view.render(120);
    expect(rightText(lines)).not.toContain("↑↓ browse · enter open · esc close");
    expect(rightText(lines)).toContain("Reply to this thread");

    // Ctrl+K closes the detail and starts a board compaction.
    h.view.openContextDetail();
    await flush();
    expect(rightText(h.view.render(120))).toContain("↑↓ browse · enter open · esc close");
    h.view.handleInput("\x0b");
    await flush();
    expect(compactsStarted).toBe(1);
    expect(compacts).toBe(0);
    expect(rightText(h.view.render(120))).not.toContain("↑↓ browse · enter open · esc close");
  });

  test("strips follow the viewed agent, restore the director, and clear a gone worker", () => {
    const board = createBoard();
    const id = create(board, "Fresh", 10);
    let worker: BoardStatusFacts | undefined = workerFacts();
    const selected: Array<string | undefined> = [];
    const main = mainFacts({
      compactionCount: 2,
      pendingCompaction: { method: "remote", targetTokens: 120_000 },
      speculationState: "armed",
    });
    const h = harness({
      board,
      initialThreadId: id,
      initialFocus: "threads",
      rows: 40,
      status: () => main,
      statusSettings: { ...DEFAULT_STATUS_SETTINGS, stream: ["context_total"] },
      ircThreads: () => [workerThread()],
      factsForThread: threadId => (threadId === "0-Explore" ? worker : undefined),
      onThreadSelect: threadId => selected.push(threadId),
    });
    const director = h.view.render(120);
    expect(leftText(director)).toContain("200K ×2");
    const directorStrip = inputStripText(director);
    expect(directorStrip).toContain("42%");
    expect(directorStrip).toContain("200K ×2");
    expect(directorStrip).toContain(SHRINK);
    expect(directorStrip).toContain(SPEC);
    expect(directorStrip).toContain(THRESHOLD);

    h.view.handleInput("\x1b[B");
    expect(h.view.selectedThreadId).toBe("0-Explore");
    expect(selected).toContain("0-Explore");
    const mirror = h.view.render(120);
    expect(leftText(mirror)).toContain("100K ×3");
    expect(leftText(mirror)).not.toContain("200K ×2");
    const mirrorStrip = inputStripText(mirror);
    expect(mirrorStrip).toContain("12%");
    expect(mirrorStrip).toContain("100K ×3");
    expect(mirrorStrip).toContain(SPEC);
    expect(mirrorStrip).toContain(THRESHOLD);
    // The worker has no pending compaction, so main's shrink mark never leaks onto its strip.
    expect(mirrorStrip).not.toContain(SHRINK);
    expect(mirrorStrip).not.toContain("42%");

    h.view.handleInput("\x1b[A");
    const restored = h.view.render(120);
    expect(leftText(restored)).toContain("200K ×2");
    expect(inputStripText(restored)).toContain("42%");
    expect(inputStripText(restored)).toContain(SHRINK);

    // A gone worker clears its own context reading without borrowing main's.
    worker = undefined;
    h.view.handleInput("\x1b[B");
    const gone = h.view.render(120);
    expect(leftText(gone)).not.toContain("100K ×3");
    expect(leftText(gone)).not.toContain("200K ×2");
    const goneStrip = inputStripText(gone);
    expect(goneStrip).not.toContain("12%");
    expect(goneStrip).not.toContain("42%");
    expect(goneStrip).not.toContain(SHRINK);
    expect(goneStrip).not.toContain(SPEC);
  });

  test("worker overlay is meter-only; gone worker is unavailable; director loads full snapshot once per open", async () => {
    const board = createBoard();
    const id = create(board, "Fresh", 10);
    let worker: BoardStatusFacts | undefined = workerFacts();
    const calls: string[] = [];
    const h = harness({
      board,
      initialThreadId: id,
      initialFocus: "input",
      rows: 90,
      status: () => mainFacts(),
      ircThreads: () => [workerThread()],
      factsForThread: threadId => (threadId === "0-Explore" ? worker : undefined),
      readContextDetail: async threadId => {
        calls.push(threadId);
        return detailSnapshot();
      },
    });
    h.view.openContextDetail();
    await flush();
    let right = rightText(h.view.render(120));
    expect(calls).toEqual([id]);
    expect(right).toContain("Context · 42% used · 84K of 200K");
    expect(right).toContain("86K left before auto-compaction at 85%");
    expect(right).toContain("Auto-Compact Buffer");
    expect(right).toContain("Snapcompact (estimated wire savings)");
    h.view.handleInput("\x1b");
    expect(h.results).toEqual([]);

    // Select the worker while the board is open, then open detail: no snapshot read, meter only.
    h.view.reveal("0-Explore", "input");
    expect(h.view.selectedThreadId).toBe("0-Explore");
    h.view.openContextDetail();
    await flush();
    right = rightText(h.view.render(120));
    expect(calls).toEqual([id]);
    expect(right).toContain("Context · 12% used · 12K of 100K");
    expect(right).toContain("12K of 100K tokens");
    expect(right).toContain("Compacted 3 times");
    expect(right).toContain("Auto-compact at 80%");
    expect(right).toContain("Compaction summary in progress");
    expect(right).toContain("Category breakdown unavailable for worker sessions on this host.");
    expect(right).not.toContain("Auto-Compact Buffer");
    expect(right).not.toContain("Free Space");
    expect(right).not.toContain("Snapcompact");
    expect(right).not.toContain("left before auto-compaction");
    h.view.handleInput("\x1b");
    expect(h.results).toEqual([]);

    // A gone worker paints the unavailable-context note, never the director's numbers.
    worker = undefined;
    h.view.openContextDetail();
    await flush();
    right = rightText(h.view.render(120));
    expect(calls).toEqual([id]);
    expect(right).toContain("Context unavailable for this worker session.");
    expect(right).not.toContain("12K of 100K tokens");
    expect(right).not.toContain("84K of 200K tokens");
    expect(right).not.toContain("Category breakdown unavailable for worker sessions on this host.");
  });

  test("Context detail hints dispatch keys across views and lock only the Input pointer", async () => {
    const board = createBoard();
    const id = create(board, "Fresh", 10);
    const h = harness({
      board,
      initialThreadId: id,
      initialFocus: "input",
      rows: 70,
      status: () => mainFacts(),
      readContextDetail: async () => detailSnapshot(),
    });
    const clickHint = (text: string, delta = 0): void => {
      const lines = h.view.render(120);
      const row = lines.findIndex(line => plain(line).includes(text));
      expect(row).toBeGreaterThan(0);
      mouseClick(h.view, row, plain(lines[row]!).indexOf(text) + delta);
    };
    h.view.openContextDetail();
    await flush();
    let right = rightText(h.view.render(120));
    expect(right).toContain("↑↓ browse · enter open · esc close");
    // A blank Input click is swallowed: the overlay stays and the composer is untouched.
    const blank = h.view.render(120);
    const titleRow = blank.findIndex(line => plain(line).includes("Context · 42%"));
    mouseClick(h.view, titleRow, dividerColumn(blank) + 4);
    expect(h.view.focus).toBe("input");
    expect(rightText(h.view.render(120))).toContain("Context · 42% used");
    // The arrow token moves the overview selection; Enter opens the category.
    clickHint("↑↓ browse", 1);
    right = rightText(h.view.render(120));
    expect(right.split("\n").find(row => row.includes("Assistant Messages") && row.includes("▌"))).toBeDefined();
    clickHint("enter open");
    right = rightText(h.view.render(120));
    expect(right).toContain("↑↓ select · enter view · esc back");
    expect(right).toContain("Context · Assistant Messages · 60K tokens");
    clickHint("↑↓ select", 1);
    clickHint("enter view");
    right = rightText(h.view.render(120));
    expect(right).toContain("Context · Assistant Messages · Reply two");
    expect(right).toContain("↑↓ scroll · esc back");
    clickHint("esc back");
    expect(rightText(h.view.render(120))).toContain("↑↓ select · enter view · esc back");
    clickHint("esc back");
    expect(rightText(h.view.render(120))).toContain("↑↓ browse · enter open · esc close");
    clickHint("esc close");
    const closed = h.view.render(120);
    expect(rightText(closed)).not.toContain("↑↓ browse");
    expect(composerText(closed)).toContain("Reply to this thread");
  });

  test("plain fallback strip is inert to clicks", () => {
    const board = createBoard();
    const id = create(board, "Fresh", 10);
    const cancelled: Array<string | undefined> = [];
    const h = harness({
      board,
      initialThreadId: id,
      initialFocus: "input",
      rows: 40,
      status: () => mainFacts({ pendingCompaction: { method: "soft" } }),
      cancelPendingCompaction: threadId => cancelled.push(threadId),
    });
    const lines = h.view.render(14);
    const divider = dividerColumn(lines);
    const stripLine = plain(inner(lines)[stripRow(lines)]!).slice(divider + 1, -1);
    expect(stripLine).toContain("42.0%");
    expect(stripLine).not.toContain(SHRINK);
    expect(stripLine).not.toContain(SPEC);
    // Any local strip cell is inert: neither the cancel mark nor the gauge is hit.
    for (const localCol of [0, 1, 2]) {
      const x = divider + 2 + localCol;
      const y = stripRow(lines) + 2;
      h.view.handleInput(`\x1b[<0;${x};${y}M`);
    }
    expect(cancelled).toEqual([]);
    expect(rightText(h.view.render(14))).not.toContain("↑↓ browse · enter open · esc close");
    expect(h.results).toEqual([]);
  });
});

describe("pane text selection — drag and copy", () => {
  const threadWithPost = () => {
    const board = createBoard();
    const id = open(board, "One", "first line", 1_000);
    post(board, id, "alpha line one\nalpha line two\nalpha line three", 1_001);
    return { board, id };
  };

  /** 0-based board cell of `needle`'s first character in the Conversation pane, derived from rendered rows. */
  const conversationCell = (lines: readonly string[], needle: string): { row: number; col: number } => {
    const divider = dividerColumn(lines);
    const row = lines.findIndex(line => plain(line).slice(divider + 1, -1).includes(needle));
    expect(row).toBeGreaterThan(0);
    const right = plain(lines[row]!).slice(divider + 1, -1);
    return { row, col: divider + 1 + right.indexOf(needle) };
  };

  /** SGR mouse report at a 0-based board cell; the protocol counts both axes from 1. */
  const mouse = (view: BoardView, action: "press" | "drag" | "release", col: number, row: number): void => {
    const button = action === "drag" ? 32 : 0;
    const suffix = action === "release" ? "m" : "M";
    view.handleInput(`\x1b[<${button};${col + 1};${row + 1}${suffix}`);
  };

  const drain = async (): Promise<void> => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
  };

  test("pane text selection — drag and copy: multi-line drag copies only Conversation text", async () => {
    const { board, id } = threadWithPost();
    const copies: string[] = [];
    const h = harness({
      board,
      rows: 40,
      initialThreadId: id,
      initialFocus: "conversation",
      copy: async text => {
        copies.push(text);
        return { ok: true };
      },
    });
    const lines = h.view.render(120);
    const one = conversationCell(lines, "alpha line one");
    const two = conversationCell(lines, "alpha line two");
    const three = conversationCell(lines, "alpha line three");
    const end = three.col + "alpha line three".length;
    const messagesBefore = board.threads.get(id)!.messages.map(message => message.text);

    mouse(h.view, "press", one.col, one.row);
    mouse(h.view, "drag", one.col, two.row);
    mouse(h.view, "drag", end, three.row);
    mouse(h.view, "release", end, three.row);
    await drain();

    expect(copies).toEqual(["alpha line one\n  alpha line two\n  alpha line three"]);
    const copied = copies[0]!;
    expect(copied).not.toMatch(/[│─╭╮╰╯]/);
    expect(copied).not.toContain("Reply to this thread");
    expect(copied).not.toContain("TOPIC");
    expect(copied).not.toContain("waiting for agent");
    expect(copied).not.toContain("Director ·");
    expect(board.threads.get(id)!.messages.map(message => message.text)).toEqual(messagesBefore);
    expect(rightText(h.view.render(120))).toContain("ViBoard: copied 3 lines.");
  });

  test("pane text selection — drag and copy: a drag past the pane clamps to Conversation content", async () => {
    const { board, id } = threadWithPost();
    const copies: string[] = [];
    const h = harness({
      board,
      rows: 40,
      initialThreadId: id,
      initialFocus: "conversation",
      copy: async text => {
        copies.push(text);
        return { ok: true };
      },
    });
    const lines = h.view.render(120);
    const start = conversationCell(lines, "alpha line one");

    mouse(h.view, "press", start.col, start.row);
    // Board cell (119, 39) is the bottom-right frame corner, far outside the Conversation body.
    mouse(h.view, "drag", 119, 39);
    mouse(h.view, "release", 119, 39);
    await drain();

    expect(copies).toEqual(["alpha line one\n  alpha line two\n  alpha line three"]);
    const copied = copies[0]!;
    expect(copied).not.toMatch(/[│─╭╮╰╯]/);
    expect(copied).not.toContain("Reply to this thread");
    expect(copied).not.toContain("TOPIC");
    expect(copied).not.toContain("waiting for agent");
    expect(copied).not.toContain("Director ·");
    expect(copied).not.toContain("[t1]");
  });

  test("pane text selection — drag and copy: plain clicks select and focus without copying", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    open(board, "Two", "second", 11);
    const copies: string[] = [];
    const selected: Array<string | undefined> = [];
    const h = harness({
      board,
      rows: 40,
      initialThreadId: t1,
      initialFocus: "input",
      onThreadSelect: id => selected.push(id),
      copy: async text => {
        copies.push(text);
        return { ok: true };
      },
    });
    const lines = h.view.render(120);
    const divider = dividerColumn(lines);
    const cardRow = lines.findIndex(line => plain(line).slice(0, divider).includes("[t2]"));
    expect(cardRow).toBeGreaterThan(0);
    const cardCol = plain(lines[cardRow]!).indexOf("[t2]");

    mouse(h.view, "press", cardCol, cardRow);
    mouse(h.view, "release", cardCol, cardRow);
    await drain();
    expect(h.view.selectedThreadId).toBe("t2");
    expect(h.view.focus).toBe("threads");
    expect(selected).toEqual(["t2"]);
    expect(copies).toEqual([]);

    const next = h.view.render(120);
    const body = conversationCell(next, "second");
    mouse(h.view, "press", body.col, body.row);
    mouse(h.view, "release", body.col, body.row);
    await drain();
    expect(h.view.focus).toBe("conversation");
    expect(copies).toEqual([]);
    expect(rightText(h.view.render(120))).not.toContain("ViBoard: copied");
  });

  test("pane text selection — drag and copy: a failed clipboard write surfaces a notice", async () => {
    const { board, id } = threadWithPost();
    const h = harness({
      board,
      rows: 40,
      initialThreadId: id,
      initialFocus: "conversation",
      copy: async () => ({ ok: false, error: "clipboard unavailable" }),
    });
    const lines = h.view.render(120);
    const one = conversationCell(lines, "alpha line one");
    const two = conversationCell(lines, "alpha line two");
    const end = two.col + "alpha line two".length;

    mouse(h.view, "press", one.col, one.row);
    mouse(h.view, "drag", end, two.row);
    mouse(h.view, "release", end, two.row);
    await drain();

    const rendered = rightText(h.view.render(120));
    expect(rendered).toContain("ViBoard: copy failed: clipboard unavailable");
    expect(rendered).not.toContain("ViBoard: copied");
  });

  test("pane text selection — drag and copy: a partial clipboard write surfaces tmux paste-buffer guidance", async () => {
    const { board, id } = threadWithPost();
    const guidance =
      "tmux blocks clipboard forwarding; text is in the tmux paste buffer; press C-a ] to paste; run tmux set -s set-clipboard on";
    const h = harness({
      board,
      rows: 40,
      initialThreadId: id,
      initialFocus: "conversation",
      copy: async () => ({ ok: false, partial: true, tmuxBuffer: true, error: guidance }),
    });
    const lines = h.view.render(120);
    const one = conversationCell(lines, "alpha line one");
    const two = conversationCell(lines, "alpha line two");
    const end = two.col + "alpha line two".length;

    mouse(h.view, "press", one.col, one.row);
    mouse(h.view, "drag", end, two.row);
    mouse(h.view, "release", end, two.row);
    await drain();

    const rendered = rightText(h.view.render(240));
    expect(rendered).toContain(`ViBoard: ${guidance}`);
    expect(rendered).not.toContain("ViBoard: copy failed");
    expect(rendered).not.toContain("ViBoard: copied");
  });

  test("pane text selection — drag and copy: a plain click after a drag does not copy again", async () => {
    const { board, id } = threadWithPost();
    const copies: string[] = [];
    const h = harness({
      board,
      rows: 40,
      initialThreadId: id,
      initialFocus: "conversation",
      copy: async text => {
        copies.push(text);
        return { ok: true };
      },
    });
    const lines = h.view.render(120);
    const one = conversationCell(lines, "alpha line one");
    const three = conversationCell(lines, "alpha line three");
    const end = three.col + "alpha line three".length;

    mouse(h.view, "press", one.col, one.row);
    mouse(h.view, "drag", end, three.row);
    mouse(h.view, "release", end, three.row);
    await drain();
    expect(copies).toHaveLength(1);

    const again = h.view.render(120);
    const two = conversationCell(again, "alpha line two");
    mouse(h.view, "press", two.col, two.row);
    mouse(h.view, "release", two.col, two.row);
    await drain();
    expect(copies).toHaveLength(1);
  });
});

describe("pane text selection — glyphs and clipping", () => {
  /** Whether an SGR sequence sets inverse (7) rather than clearing it (27). */
  const hasInverse = (sgr: string): boolean => {
    const match = /^\x1b\[([0-9;]*)m$/.exec(sgr);
    if (match === null) return false;
    return match[1]!.split(";").filter(Boolean).map(Number).includes(7);
  };
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
  };
  /** Board columns are 0-based; SGR mouse sequences count from 1. */
  const dragSelect = (view: BoardView, from: { col: number; row: number }, to: { col: number; row: number }): void => {
    view.handleInput(`\x1b[<0;${from.col + 1};${from.row + 1}M`);
    view.handleInput(`\x1b[<32;${to.col + 1};${to.row + 1}M`);
    view.handleInput(`\x1b[<0;${to.col + 1};${to.row + 1}m`);
  };
  const conversationRow = (lines: readonly string[], needle: string): number => {
    const divider = dividerColumn(lines);
    return lines.findIndex(line => plain(line).slice(divider + 1, -1).includes(needle));
  };

  test("pane text selection — glyphs and clipping: a drag ending inside a wide glyph copies the whole glyph", async () => {
    const board = createBoard();
    const id = open(board, "One", "wide 中 and 😀 tail", 10);
    const copies: string[] = [];
    const h = harness({
      board,
      rows: 40,
      initialThreadId: id,
      initialFocus: "conversation",
      copy: async text => {
        copies.push(text);
        return { ok: true };
      },
    });
    const lines = h.view.render(120);
    const divider = dividerColumn(lines);
    const contentLeft = divider + 2;
    const row = conversationRow(lines, "😀");
    expect(row).toBeGreaterThanOrEqual(0);
    const line = lines[row]!;
    let glyphCol = -1;
    for (let col = contentLeft; col < 118; col += 1) {
      if (cellAt(line, col) === "😀") {
        glyphCol = col;
        break;
      }
    }
    expect(glyphCol).toBeGreaterThanOrEqual(contentLeft);
    // Press at the first content cell, drag into the glyph's second cell, release.
    dragSelect(h.view, { col: contentLeft, row }, { col: glyphCol + 1, row });
    await settle();
    expect(copies).toHaveLength(1);
    const copied = copies[0]!;
    expect(copied).toBe("  wide 中 and 😀");
    expect(copied).not.toContain("\uFFFD");
    // No lone surrogate half survived the cell cut.
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(copied)).toBe(false);
  });

  test("pane text selection — glyphs and clipping: a clipped Stream row copies its visible prefix and not the hidden suffix", async () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    const toolText = `read ${"x".repeat(200)}HIDDEN_SUFFIX`;
    const copies: string[] = [];
    const h = harness({
      board,
      rows: 40,
      initialThreadId: id,
      initialFocus: "stream",
      stream: () => ({
        blocks: [{ id: 1, kind: "tool" as const, text: toolText }],
        active: false,
        updatedAt: undefined,
      }),
      copy: async text => {
        copies.push(text);
        return { ok: true };
      },
    });
    const lines = h.view.render(120);
    const divider = dividerColumn(lines);
    const row = lines.findIndex(line => plain(line).slice(1, divider).includes("▸ read"));
    expect(row).toBeGreaterThan(0);
    const visible = plain(lines[row]!).slice(2, divider).trimEnd();
    expect(visible.startsWith("▸ read ")).toBe(true);
    expect(visible.endsWith("…")).toBe(true);
    expect(plain(lines[row]!)).not.toContain("HIDDEN_SUFFIX");
    // Drag from the first content cell across the pane's full inner width to its last cell.
    dragSelect(h.view, { col: 2, row }, { col: divider - 1, row });
    await settle();
    expect(copies).toHaveLength(1);
    expect(copies[0]).toBe(visible);
    expect(copies[0]).toContain("…");
    expect(copies[0]).not.toContain("HIDDEN_SUFFIX");
  });

  test("pane text selection — glyphs and clipping: inverse highlight stays inside the selected Conversation cells", async () => {
    const board = createBoard();
    const id = open(board, "One", "hello selection world", 10);
    const copies: string[] = [];
    const h = harness({
      board,
      rows: 40,
      initialThreadId: id,
      initialFocus: "conversation",
      copy: async text => {
        copies.push(text);
        return { ok: true };
      },
    });
    const linesBefore = h.view.render(120);
    const divider = dividerColumn(linesBefore);
    const contentLeft = divider + 2;
    const row = conversationRow(linesBefore, "hello selection world");
    expect(row).toBeGreaterThanOrEqual(0);
    const selectedCol = contentLeft + 3;
    expect(hasInverse(sgrAt(linesBefore[row]!, selectedCol))).toBe(false);
    dragSelect(h.view, { col: contentLeft, row }, { col: contentLeft + 6, row });
    await settle();
    expect(copies).toHaveLength(1);
    const linesAfter = h.view.render(120);
    // A selected cell between the pane's text columns carries inverse styling.
    expect(selectedCol).toBeGreaterThan(divider + 1);
    expect(selectedCol).toBeLessThan(118);
    expect(hasInverse(sgrAt(linesAfter[row]!, selectedCol))).toBe(true);
    expect(sgrAt(linesAfter[row]!, selectedCol)).toContain("7");
    expect(linesAfter[row]).toContain("\x1b[7m");
    // The top border row keeps its pre-drag SGR and never gains inverse.
    for (let col = 0; col < 120; col += 1) {
      expect(sgrAt(linesAfter[0]!, col)).toBe(sgrAt(linesBefore[0]!, col));
      expect(hasInverse(sgrAt(linesAfter[0]!, col))).toBe(false);
    }
    // The divider column, and every cell left of the pane, stay untouched on every row.
    for (let index = 0; index < linesAfter.length; index += 1) {
      for (let col = 0; col <= divider; col += 1) {
        expect(sgrAt(linesAfter[index]!, col)).toBe(sgrAt(linesBefore[index]!, col));
        expect(hasInverse(sgrAt(linesAfter[index]!, col))).toBe(false);
      }
    }
    // The selected row's scrollbar cell sits outside the selected range too.
    expect(hasInverse(sgrAt(linesAfter[row]!, 118))).toBe(false);
    expect(hasInverse(sgrAt(linesAfter[row]!, contentLeft + 20))).toBe(false);
  });
});

describe("pane text selection — keys and notices", () => {
  const drain = async (): Promise<void> => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  };

  const buildConversation = (): { board: BoardState; threadId: string } => {
    const board = createBoard();
    const threadId = open(board, "Alpha thread", "first message", 10);
    for (let index = 1; index <= 12; index += 1) {
      post(board, threadId, `message number ${index} with enough words to wrap around maybe`, 20 + index);
    }
    return { board, threadId };
  };

  const drag = (h: Harness, fromCol: number, fromRow: number, toCol: number, toRow: number): void => {
    h.view.handleInput(`\x1b[<0;${fromCol + 1};${fromRow + 1}M`);
    h.view.handleInput(`\x1b[<32;${toCol + 1};${toRow + 1}M`);
    h.view.handleInput(`\x1b[<0;${toCol + 1};${toRow + 1}m`);
  };

  const wheelUp = (h: Harness, col: number, row: number): void => {
    h.view.handleInput(`\x1b[<64;${col + 1};${row + 1}M`);
  };

  test("pane text selection — keys and notices: scrolling after a drag keeps the selected text for Alt+C", async () => {
    const { board, threadId } = buildConversation();
    const copies: string[] = [];
    const h = harness({
      board,
      rows: 40,
      initialThreadId: threadId,
      initialFocus: "conversation",
      copy: async text => {
        copies.push(text);
        return { ok: true };
      },
    });
    const before = h.view.render(120);
    const divider = dividerColumn(before);
    const msgRow = rightRow(before, "message number 12");
    expect(msgRow).toBeGreaterThan(0);
    drag(h, divider + 2, msgRow - 1, divider + 2 + 60, msgRow);
    await drain();
    const selected = "Director · 1970-01-01\n  message number 12 with enough words to wrap around maybe";
    expect(copies).toEqual([selected]);
    const afterDrag = h.view.render(120);
    // The copy notice lands at the tail and scrolls the viewport; the selected rows stay visible.
    expect(rightRow(afterDrag, "message number 12")).toBeGreaterThan(0);
    expect(afterDrag.some(line => line.includes("\x1b[7m"))).toBe(true);
    const topBefore = rightText(afterDrag).split("\n")[0];
    for (let step = 0; step < 6; step += 1) wheelUp(h, divider + 10, 3);
    const afterScroll = h.view.render(120);
    expect(rightText(afterScroll).split("\n")[0]).not.toBe(topBefore);
    expect(rightText(afterScroll)).toContain("message number 1 with");
    expect(rightRow(afterScroll, "message number 12")).toBe(-1);
    expect(afterScroll.some(line => line.includes("\x1b[7m"))).toBe(false);
    h.view.handleInput("\x1bc");
    await drain();
    expect(copies).toEqual([selected, selected]);
  });

  test("pane text selection — keys and notices: Alt+C with no selection copies the focused pane's visible rows", async () => {
    const { board, threadId } = buildConversation();
    const copies: string[] = [];
    const h = harness({
      board,
      rows: 40,
      initialThreadId: threadId,
      initialFocus: "conversation",
      copy: async text => {
        copies.push(text);
        return { ok: true };
      },
    });
    const width = 120;
    const lines = h.view.render(width);
    const divider = dividerColumn(lines);
    const boundary = inner(lines).findIndex(line => /^[─ ]+$/.test(plain(line).slice(divider + 1, -1)));
    expect(boundary).toBeGreaterThan(0);
    const visibleRows = inner(lines)
      .slice(0, boundary + 1)
      .map(line => plain(line).slice(divider + 2, width - 2).trimEnd());
    const expected = visibleRows.join("\n").replace(/^(?:[ \t]*\n)+/, "").replace(/\s+$/, "");
    expect(expected).toContain("message number 5 with enough words to wrap around maybe");
    expect(expected).toContain("message number 12 with enough words to wrap around maybe");
    expect(expected).not.toContain("message number 4 with enough words to wrap around maybe");
    expect(expected).not.toContain("Alpha thread");
    expect(expected).not.toContain("Reply to this thread");
    expect(expected).not.toContain("no output yet");
    h.view.handleInput("\x1bc");
    await drain();
    expect(copies).toEqual([expected]);
  });

  test("pane text selection — keys and notices: first escape clears the selection, second closes the board", async () => {
    const { board, threadId } = buildConversation();
    const copies: string[] = [];
    const h = harness({
      board,
      rows: 40,
      initialThreadId: threadId,
      initialFocus: "conversation",
      copy: async text => {
        copies.push(text);
        return { ok: true };
      },
    });
    const lines = h.view.render(120);
    const divider = dividerColumn(lines);
    const msgRow = rightRow(lines, "message number 12");
    expect(msgRow).toBeGreaterThan(0);
    drag(h, divider + 2, msgRow - 1, divider + 2 + 6, msgRow);
    await drain();
    expect(copies).toHaveLength(1);
    const selected = h.view.render(120);
    expect(selected.some(line => line.includes("\x1b[7m"))).toBe(true);
    h.view.handleInput("\x1b");
    const cleared = h.view.render(120);
    expect(cleared.some(line => line.includes("\x1b[7m"))).toBe(false);
    expect(plain(cleared[0]!)).toContain("ViBoard");
    expect(h.results).toEqual([]);
    h.view.handleInput("\x1b");
    expect(h.results).toEqual([{ kind: "close" }]);
  });

  test("pane text selection — keys and notices: copy failure shows a notice and keeps the board open", async () => {
    const { board, threadId } = buildConversation();
    const copies: string[] = [];
    const h = harness({
      board,
      rows: 40,
      initialThreadId: threadId,
      initialFocus: "conversation",
      copy: async text => {
        copies.push(text);
        return { ok: false, error: "nope" };
      },
    });
    const lines = h.view.render(120);
    const divider = dividerColumn(lines);
    const row = rightRow(lines, "Director");
    expect(row).toBeGreaterThan(0);
    drag(h, divider + 2, row, divider + 10, row);
    await drain();
    expect(copies).toEqual(["Director"]);
    const after = h.view.render(120);
    expect(after.map(plain).join("\n")).toContain("ViBoard: copy failed: nope");
    expect(plain(after[0]!)).toContain("ViBoard");
    expect(h.results).toEqual([]);
  });

  test("pane text selection — keys and notices: successful copy shows the copied line count notice", async () => {
    const { board, threadId } = buildConversation();
    const h = harness({ board, rows: 40, initialThreadId: threadId, initialFocus: "conversation" });
    const lines = h.view.render(120);
    const divider = dividerColumn(lines);
    const row = rightRow(lines, "Director");
    expect(row).toBeGreaterThan(0);
    drag(h, divider + 2, row, divider + 10, row);
    await drain();
    const after = h.view.render(120);
    expect(after.map(plain).join("\n")).toContain("ViBoard: copied 1 line.");
    expect(h.results).toEqual([]);
  });

  test("pane text selection — keys and notices: divider drag still resizes and copies nothing", () => {
    const { board, threadId } = buildConversation();
    const copies: string[] = [];
    const h = harness({
      board,
      rows: 40,
      initialThreadId: threadId,
      initialFocus: "conversation",
      copy: async text => {
        copies.push(text);
        return { ok: true };
      },
    });
    const lines = h.view.render(120);
    const divider = dividerColumn(lines);
    h.view.handleInput(`\x1b[<0;${divider + 1};2M`);
    h.view.handleInput(`\x1b[<32;${divider + 11};8M`);
    h.view.handleInput(`\x1b[<0;${divider + 11};8m`);
    const resized = h.view.render(120);
    expect(dividerColumn(resized)).toBeGreaterThan(divider);
    expect(copies).toEqual([]);
    expect(resized.map(plain).join("\n")).not.toContain("ViBoard: copy");
    expect(h.results).toEqual([]);
  });
});

describe("keybind hint mouse targets", () => {
  /** Press the first painted line carrying `text`, at `delta` cells into the match. */
  const clickHintAt = (view: BoardView, text: string, delta = 0, width = 120): void => {
    const lines = view.render(width);
    const row = lines.findIndex(line => plain(line).includes(text));
    expect(row, `line containing ${text}`).toBeGreaterThan(0);
    const col = plain(lines[row]!).indexOf(text) + delta;
    expect(col, `column of ${text}`).toBeGreaterThan(0);
    mousePress(view, row, col);
  };

  /** Press a footer hint by its painted label on the bottom hint row. */
  const clickFooterHint = (view: BoardView, text: string, width = 120, delta = 0): void => {
    const lines = view.render(width);
    const row = footerTop(lines);
    const col = plain(lines[row]!).indexOf(text) + delta;
    expect(col, `footer ${text}`).toBeGreaterThan(0);
    mousePress(view, row, col);
  };

  const makeTodo = (phases?: TodoPhase[]) => {
    const board = createBoard();
    applyEvent(board, buildCreateEvent(board, "General", 10, undefined, true));
    const todoEvent = buildTodoThreadEvent(board, 20, "t0");
    applyEvent(board, todoEvent);
    open(board, "Topic", "hello", 30);
    let current = cloneTodoPhases(
      phases ?? [
        { name: "Plan", tasks: [{ content: "Fix build", status: "completed" }, { content: "Add tests", status: "in_progress" }] },
        { name: "Ship", tasks: [{ content: "Write notes", status: "pending" }] },
      ],
    );
    const commits: TodoPhase[][] = [];
    const ledger: TodoLedgerEntry[] = [
      { at: 200, kind: "completed", actor: "director-tool", task: "Fix build", tag: "task-fix-build", op: "done" },
    ];
    return {
      board,
      todoId: todoEvent.id,
      phases: () => current,
      ledger: () => ledger,
      commits,
      commitTodo: (next: TodoPhase[]) => {
        current = cloneTodoPhases(next);
        commits.push(cloneTodoPhases(next));
        return { ok: true as const };
      },
    };
  };

  const mountTodo = (phases?: TodoPhase[]) => {
    const setup = makeTodo(phases);
    const h = harness({
      board: setup.board,
      rows: 40,
      initialThreadId: setup.todoId,
      initialFocus: "conversation",
      todoPhases: setup.phases,
      todoLedger: setup.ledger,
      commitTodo: setup.commitTodo,
    });
    h.view.render(120);
    return { setup, h };
  };

  /** Run a key on one fresh TODO board and the hint click on another; their outcomes must match. */
  const compareTodo = (keyInput: string, text: string, delta = 0) => {
    const keyed = mountTodo();
    keyed.h.view.handleInput(keyInput);
    const keySnap = {
      commits: keyed.setup.commits.map(phases => cloneTodoPhases(phases)),
      text: plain(rightText(keyed.h.view.render(120))),
      focus: keyed.h.view.focus,
    };
    const clicked = mountTodo();
    clickHintAt(clicked.h.view, text, delta);
    const clickSnap = {
      commits: clicked.setup.commits.map(phases => cloneTodoPhases(phases)),
      text: plain(rightText(clicked.h.view.render(120))),
      focus: clicked.h.view.focus,
    };
    expect(clickSnap).toEqual(keySnap);
    return clicked;
  };

  test("footer hint runs dispatch compact, update, timer, create and pane keys", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 1_000);
    open(board, "Two", "second", 1_100);
    const compacts: number[] = [];
    const updates: string[] = [];
    const toggles: string[] = [];
    const h = harness({
      board,
      rows: 40,
      initialThreadId: t1,
      initialFocus: "input",
      compact: () => {
        compacts.push(1);
      },
      requestUpdate: id => updates.push(id),
      toggleDeadlines: id => {
        toggles.push(id);
        return true;
      },
      createThread: () => ({ ok: true, id: "t9" }),
      createPlanThread: () => ({ ok: true, id: "t9" }),
    });
    h.view.render(200);
    clickFooterHint(h.view, "C-k compact", 200);
    expect(compacts).toHaveLength(1);
    clickFooterHint(h.view, "C-u request update", 200);
    expect(updates).toEqual([t1]);
    clickFooterHint(h.view, "C-t mute timer", 200);
    expect(toggles).toEqual([t1]);
    clickFooterHint(h.view, "tab pane", 200);
    expect(h.view.focus).toBe("stream");
    clickFooterHint(h.view, "tab pane", 200);
    expect(h.view.focus).toBe("threads");
    clickFooterHint(h.view, "C-n new", 200);
    expect(leftText(h.view.render(200))).toContain("Thread kind:");
    h.view.handleInput("\x1b");
    const exited = harness({
      board,
      rows: 40,
      initialThreadId: t1,
      initialFocus: "threads",
    });
    exited.view.render(200);
    clickFooterHint(exited.view, "esc exit", 200);
    expect(exited.results).toEqual([{ kind: "close" }]);
  });

  test("footer arrows, enter, cue-form and selection hints match their keys", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 1_000);
    const t2 = open(board, "Two", "second", 1_100);
    const h = harness({ board, rows: 40, initialThreadId: t1, initialFocus: "threads" });
    h.view.render(200);
    clickFooterHint(h.view, "↑/↓ select", 200, 2);
    expect(h.view.selectedThreadId).toBe(t2);
    clickFooterHint(h.view, "enter or type to reply", 200);
    expect(h.view.focus).toBe("input");
    h.view.handleInput("\t");
    h.view.handleInput("\t");
    expect(h.view.focus).toBe("threads");
    clickFooterHint(h.view, "C-s sort", 200);
    expect(plain(h.view.render(200)[0]!)).toContain("sort activity");

    // C-f ask form cues the thread with an active form.
    const formBoard = createBoard();
    const plainId = open(formBoard, "Plain", "first", 1_000);
    const formId = open(formBoard, "Form", "Which?", 2_000, FORM_HTML);
    const cue = harness({ board: formBoard, rows: 63, initialThreadId: plainId, initialFocus: "threads" });
    cue.view.render(240);
    clickFooterHint(cue.view, "C-f ask form", 240);
    expect(cue.view.selectedThreadId).toBe(formId);
    expect(cue.view.focus).toBe("form");
    expect(rightText(cue.view.render(240))).toContain("Which database?");

    // Selection hints: alt+c copies the current selection, esc clear drops it.
    const selBoard = createBoard();
    const selId = open(selBoard, "One", "alpha line one\nalpha line two", 1_000);
    const copies: string[] = [];
    const sel = harness({
      board: selBoard,
      rows: 40,
      initialThreadId: selId,
      initialFocus: "conversation",
      copy: async text => {
        copies.push(text);
        return { ok: true };
      },
    });
    const initial = sel.view.render(240);
    const line = initial.findIndex(row => plain(row).includes("alpha line one"));
    const col = plain(initial[line]!).indexOf("alpha line one");
    mousePress(sel.view, line, col);
    sel.view.handleInput(`\x1b[<32;${col + 6};${line + 1}M`);
    expect(footerText(sel.view.render(240))).toContain("alt+c copy");
    clickFooterHint(sel.view, "alt+c copy", 240);
    for (let step = 0; step < 8; step += 1) await Promise.resolve();
    expect(copies).toHaveLength(1);
    expect(copies[0]).toContain("alpha");
    clickFooterHint(sel.view, "esc clear", 240);
    expect(footerText(sel.view.render(240))).not.toContain("alt+c copy");
  });

  test("footer form hints dispatch the form keys and disabled discuss stays inert", () => {
    const board = createBoard();
    const id = open(board, "One", "Which?", 10, FORM_HTML);
    const calls: Array<{ parentId: string; field: string; label: string }> = [];
    let at = 5_000;
    const h = harness({
      board,
      rows: 63,
      initialThreadId: id,
      initialFocus: "form",
      openQuestion: info => {
        calls.push(info);
        const event = buildQuestionEvent(board, info.parentId, info.field, info.label, at++);
        applyEvent(board, event);
        return { ok: true, id: event.id };
      },
    });
    h.view.render(240);
    clickFooterHint(h.view, "C-d discuss", 240);
    expect(calls[0]).toMatchObject({ parentId: id, field: "db", label: "Which database?" });

    const pickBoard = createBoard();
    const pickId = open(pickBoard, "One", "Which?", 10, FORM_HTML);
    const pick = harness({ board: pickBoard, rows: 63, initialThreadId: pickId, initialFocus: "form" });
    pick.view.render(240);
    clickFooterHint(pick.view, "space pick", 240);
    expect(rightText(pick.view.render(240))).toContain("◉ SQLite");

    const backBoard = createBoard();
    const backId = open(backBoard, "One", "Which?", 10, FORM_HTML);
    const back = harness({ board: backBoard, rows: 63, initialThreadId: backId, initialFocus: "form" });
    back.view.render(240);
    clickFooterHint(back.view, "esc back", 240);
    expect(back.view.focus).toBe("input");
    expect(rightText(back.view.render(240))).not.toContain("Which database?");

    // A close form offers no discuss action: the footer copy stays painted but registers no rect.
    const closeBoard = createBoard();
    const closeId = open(closeBoard, "Close", "Settled", 10);
    applyEvent(closeBoard, buildCloseRequestEvent(closeId, 20));
    let asked = 0;
    const close = harness({
      board: closeBoard,
      rows: 63,
      initialThreadId: closeId,
      initialFocus: "form",
      openQuestion: () => {
        asked += 1;
        return { ok: true, id: "q1" };
      },
    });
    expect(footerText(close.view.render(240))).toContain("C-d discuss");
    clickFooterHint(close.view, "C-d discuss", 240);
    expect(asked).toBe(0);
    expect(close.view.focus).toBe("form");
  });

  test("TODO pane hint tokens dispatch the same keys as the checklist", () => {
    compareTodo("c", "c messages");
    const ledger = compareTodo("l", "l ledger");
    expect(plain(rightText(ledger.h.view.render(120)))).toContain("Director (todo done)");
    compareTodo("\x1b[B", "↑↓ move", 1);
    compareTodo(" ", "space done");
    compareTodo("s", "s start");
    compareTodo("x", "x drop");
    compareTodo("a", "a add");
    compareTodo("n", "a add · n", 8);
    compareTodo("r", "r rename");
    compareTodo("\x1b[3~", "del delete");
    compareTodo("b", "b budget");
    compareTodo("u", "u undo");
    compareTodo("\x1b[1;5A", "C+↑/↓ reorder", 0);
    compareTodo("\x1b[1;5B", "C+↑/↓ reorder", 4);
    compareTodo("\x1b[1;6A", "C+shift+↑/↓", 0);
    compareTodo("\x1b[1;6B", "C+shift+↑/↓", 10);
  });

  test("TODO ledger task hints, drag task and shared descriptions never dispatch", () => {
    const { setup, h } = mountTodo();
    clickHintAt(h.view, "l ledger");
    expect(plain(rightText(h.view.render(120)))).toContain("Director (todo done)");
    clickHintAt(h.view, "space done");
    clickHintAt(h.view, "s start");
    clickHintAt(h.view, "a add");
    expect(setup.commits).toHaveLength(0);
    expect(h.view.focus).toBe("conversation");
    expect(plain(rightText(h.view.render(120)))).toContain("l list");

    clickHintAt(h.view, "l list");
    clickHintAt(h.view, "drag task");
    clickHintAt(h.view, "reorder");
    clickHintAt(h.view, "· c messages");
    expect(setup.commits).toHaveLength(0);
    expect(plain(rightText(h.view.render(120)))).toContain("l ledger");
  });

  test("TODO prompt hints dispatch confirm, cancel and budget field steps", () => {
    const added = mountTodo();
    clickHintAt(added.h.view, "a add");
    added.h.view.handleInput("Ship it");
    added.h.view.render(120);
    clickHintAt(added.h.view, "Enter to add");
    expect(added.setup.commits).toHaveLength(1);
    expect(added.setup.phases().some(phase => phase.tasks.some(task => task.content === "Ship it"))).toBe(true);
    expect(added.h.view.focus).toBe("conversation");

    const deleted = mountTodo();
    clickHintAt(deleted.h.view, "del delete");
    expect(plain(rightText(deleted.h.view.render(120)))).toContain("Enter to confirm · Esc to cancel");
    clickHintAt(deleted.h.view, "Enter to confirm");
    expect(deleted.setup.commits).toHaveLength(1);
    expect(deleted.h.view.focus).toBe("conversation");

    const cancelled = mountTodo();
    clickHintAt(cancelled.h.view, "r rename");
    expect(plain(rightText(cancelled.h.view.render(120)))).toContain("Enter to save · Esc to cancel");
    clickHintAt(cancelled.h.view, "Esc to cancel");
    expect(cancelled.setup.commits).toHaveLength(0);
    expect(cancelled.h.view.focus).toBe("conversation");

    const budget = mountTodo();
    clickHintAt(budget.h.view, "b budget");
    let text = plain(rightText(budget.h.view.render(120)));
    expect(text).toContain("Task budget:");
    expect(text).toContain("tokens:");
    expect(text).toContain("tab next · enter save · esc cancel");
    clickHintAt(budget.h.view, "tab next");
    text = plain(rightText(budget.h.view.render(120)));
    expect(text).toContain("cost:");
    clickHintAt(budget.h.view, "esc cancel");
    expect(budget.h.view.focus).toBe("conversation");
    expect(plain(rightText(budget.h.view.render(120)))).not.toContain("Task budget:");
  });

  test("new-thread menu hints dispatch step keys and keep the pointer modal", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 1_000);
    const created: string[] = [];
    const h = harness({
      board,
      rows: 40,
      initialThreadId: t1,
      initialFocus: "input",
      createThread: title => {
        created.push(title);
        return { ok: true, id: "t2" };
      },
      createPlanThread: () => ({ ok: true, id: "t3" }),
    });
    h.view.render(120);
    h.view.handleInput("\x0e");
    expect(leftText(h.view.render(120))).toContain("Thread kind:");
    clickHintAt(h.view, "↑/↓ choose", 2);
    expect(leftText(h.view.render(120))).toContain("▌ Plan");
    clickHintAt(h.view, "↑/↓ choose", 0);
    expect(leftText(h.view.render(120))).toContain("▌ Topic");
    clickHintAt(h.view, "· Enter next");
    expect(leftText(h.view.render(120))).toContain("Thread kind:");
    clickHintAt(h.view, "Enter next");
    expect(leftText(h.view.render(120))).toContain("Thread title:");
    clickHintAt(h.view, "Esc back");
    expect(leftText(h.view.render(120))).toContain("Thread kind:");
    clickHintAt(h.view, "Enter next");
    h.view.handleInput("Fresh");
    expect(leftText(h.view.render(120))).toContain("Fresh");
    clickHintAt(h.view, "Enter to create");
    expect(created).toEqual(["Fresh"]);
    expect(leftText(h.view.render(120))).not.toContain("New thread");
    expect(h.view.focus).toBe("input");
    h.view.handleInput("\x0e");
    expect(leftText(h.view.render(120))).toContain("Thread kind:");
    clickHintAt(h.view, "Esc cancel");
    expect(leftText(h.view.render(120))).not.toContain("Thread kind:");
    expect(h.view.focus).toBe("input");
  });

  test("form inline hints dispatch keys and disabled guards stay inert", async () => {
    const mount = () => {
      const board = createBoard();
      const id = open(board, "One", "Which?", 10, FORM_HTML);
      return { board, id, h: harness({ board, rows: 63, initialThreadId: id, initialFocus: "form" }) };
    };
    const tabKey = mount();
    tabKey.h.view.render(120);
    tabKey.h.view.handleInput("\t");
    const keyedTab = { text: plain(rightText(tabKey.h.view.render(120))), focus: tabKey.h.view.focus };
    const tabClick = mount();
    tabClick.h.view.render(120);
    clickHintAt(tabClick.h.view, "tab next");
    expect({ text: plain(rightText(tabClick.h.view.render(120))), focus: tabClick.h.view.focus }).toEqual(keyedTab);

    const enterKey = mount();
    enterKey.h.view.render(120);
    enterKey.h.view.handleInput("\r");
    const keyedEnter = { text: plain(rightText(enterKey.h.view.render(120))), focus: enterKey.h.view.focus };
    const enterClick = mount();
    enterClick.h.view.render(120);
    clickHintAt(enterClick.h.view, "enter choose/advance");
    expect({ text: plain(rightText(enterClick.h.view.render(120))), focus: enterClick.h.view.focus }).toEqual(
      keyedEnter,
    );

    const sent = mount();
    sent.h.view.render(120);
    clickHintAt(sent.h.view, "C+enter submit");
    for (let step = 0; step < 8; step += 1) await Promise.resolve();
    expect(sent.h.sentForms).toHaveLength(1);
    expect(sent.h.sentForms[0]![0]).toBe(sent.id);

    const cancel = mount();
    cancel.h.view.render(120);
    clickHintAt(cancel.h.view, "esc cancel");
    expect(cancel.h.view.focus).toBe("input");
    expect(plain(rightText(cancel.h.view.render(120)))).not.toContain("Which database?");

    const board = createBoard();
    const id = open(board, "One", "Which?", 10, FORM_HTML);
    const calls: Array<{ parentId: string; field: string; label: string }> = [];
    let at = 5_000;
    const discuss = harness({
      board,
      rows: 63,
      initialThreadId: id,
      initialFocus: "form",
      openQuestion: info => {
        calls.push(info);
        const event = buildQuestionEvent(board, info.parentId, info.field, info.label, at++);
        applyEvent(board, event);
        return { ok: true, id: event.id };
      },
    });
    discuss.view.render(120);
    clickHintAt(discuss.view, "C-d discuss");
    expect(calls[0]).toMatchObject({ parentId: id, field: "db", label: "Which database?" });

    // Locked field: Submit and discuss are disabled, so their painted hints register no rects.
    const lockBoard = createBoard();
    const lockId = open(lockBoard, "One", "Which?", 10, FORM_HTML);
    applyEvent(lockBoard, buildQuestionEvent(lockBoard, lockId, "db", "Which database?", 20));
    let asked = 0;
    const locked = harness({
      board: lockBoard,
      rows: 63,
      initialThreadId: lockId,
      initialFocus: "form",
      openQuestion: () => {
        asked += 1;
        return { ok: true, id: "q1" };
      },
    });
    locked.view.render(120);
    clickHintAt(locked.view, "C+enter submit");
    clickHintAt(locked.view, "C-d discuss");
    expect(locked.sentForms).toEqual([]);
    expect(asked).toBe(0);
  });

  test("multiline form Enter hints insert a newline; single-line hints still advance and submit", async () => {
    const mount = (html: string) => {
      const board = createBoard();
      const id = open(board, "One", "Notes?", 10, html);
      return { id, h: harness({ board, rows: 63, initialThreadId: id, initialFocus: "form" }) };
    };
    const multilineHtml = '<form><p>Notes?</p><label>Notes<textarea name="notes"></textarea></label></form>';

    const inline = mount(multilineHtml);
    inline.h.view.render(120);
    inline.h.view.handleInput("a");
    clickHintAt(inline.h.view, "enter choose/advance");
    await Promise.resolve();
    await Promise.resolve();
    expect(inline.h.sentForms).toEqual([]);
    inline.h.view.handleInput("b");
    inline.h.view.handleInput("\x1b[13;5u");
    await Promise.resolve();
    await Promise.resolve();
    expect(inline.h.sentForms).toEqual([[inline.id, { notes: "a\nb" }]]);

    const footer = mount(multilineHtml);
    footer.h.view.render(240);
    footer.h.view.handleInput("a");
    clickFooterHint(footer.h.view, "enter submit", 240);
    await Promise.resolve();
    await Promise.resolve();
    expect(footer.h.sentForms).toEqual([]);
    footer.h.view.handleInput("b");
    footer.h.view.handleInput("\x1b[13;5u");
    await Promise.resolve();
    await Promise.resolve();
    expect(footer.h.sentForms).toEqual([[footer.id, { notes: "a\nb" }]]);

    const single = mount('<form><p>Notes?</p><label>Notes<input type="text" name="notes"></label></form>');
    single.h.view.render(120);
    single.h.view.handleInput("hi");
    clickHintAt(single.h.view, "enter choose/advance");
    await Promise.resolve();
    await Promise.resolve();
    expect(single.h.sentForms).toEqual([]);
    clickHintAt(single.h.view, "enter choose/advance");
    await Promise.resolve();
    await Promise.resolve();
    expect(single.h.sentForms).toEqual([[single.id, { notes: "hi" }]]);
  });

  test("compaction keeps the Input pointer lock and paints no hint targets", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const run: CompactRun = {
      initiator: "board",
      phase: "running",
      startedAt: Date.now() - 500,
      map: compactMapFixture(),
    };
    const h = harness({ board, rows: 40, initialThreadId: t1, initialFocus: "threads", compactRun: () => run });
    const lines = h.view.render(120);
    expect(footerText(lines)).toContain("Compacting...");
    expect(footerText(lines)).not.toContain("tab pane");
    expect(rightText(lines)).toContain("Compacting context");
    const row = lines.findIndex(line => plain(line).includes("Compacting context"));
    const col = plain(lines[row]!).indexOf("Compacting context");
    mousePress(h.view, row, col);
    expect(h.view.focus).toBe("threads");
    expect(rightText(h.view.render(120))).toContain("Compacting context");
    mousePress(h.view, footerTop(lines), 100);
    expect(h.results).toEqual([]);
  });
});

describe("QUESTION threads and the top-edge discuss button", () => {
  type OpenQuestionInfo = Parameters<NonNullable<BoardViewDeps["openQuestion"]>>[0];
  const DB_FORM = [
    "<form><fieldset><legend>Deployment</legend>",
    "<p>Which database?</p>",
    '<label><input type="radio" name="db" value="sqlite"> SQLite</label>',
    '<label><input type="radio" name="db" value="postgres"> Postgres</label>',
    "</fieldset></form>",
  ].join("");
  const TEXT_FORM = [
    "<form><p>Your answer</p>",
    '<label>Notes <input type="text" name="notes"></label>',
    "</form>",
  ].join("");

  /** The board's openQuestion seam: applies a question event and keeps its text as a draft. */
  function questionDep(
    board: BoardState,
    drafts: Map<string, string>,
    calls?: OpenQuestionInfo[],
  ): NonNullable<BoardViewDeps["openQuestion"]> {
    let at = 10_000;
    return info => {
      calls?.push(info);
      const event = buildQuestionEvent(board, info.parentId, info.field, info.label, at++);
      if (!applyEvent(board, event)) return { ok: false, error: "ViBoard: could not open the QUESTION thread." };
      if (info.text !== "") drafts.set(event.id, info.text);
      return { ok: true, id: event.id };
    };
  }

  /** Click the discuss button on the top edge of the block whose row contains `needle`. */
  function clickDiscuss(view: BoardView, needle: string): void {
    const lines = view.render(120);
    const row = rightRow(lines, needle);
    expect(row).toBeGreaterThan(0);
    const text = plain(lines[row]!);
    const col = text.indexOf("┤ discuss ├");
    expect(col).toBeGreaterThan(0);
    view.handleInput(`\x1b[<0;${col + 2};${row + 1}M`);
  }

  /** Click a top-edge row away from its discuss button, at the legend text. */
  function clickEdgeText(view: BoardView, needle: string): void {
    const lines = view.render(120);
    const row = rightRow(lines, needle);
    expect(row).toBeGreaterThan(0);
    const col = plain(lines[row]!).indexOf(needle);
    expect(col).toBeGreaterThan(0);
    view.handleInput(`\x1b[<0;${col + 2};${row + 1}M`);
  }

  async function submitForm(view: BoardView): Promise<void> {
    view.handleInput("\x1b[13;5u");
    await Promise.resolve();
    await Promise.resolve();
  }

  test("the discuss button tiers, borders, counters and hint stay whole with no background SGR", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, DB_FORM);
    for (const [width, tier] of [
      [120, "┤ discuss ├"],
      [85, "┤ discuss ├"],
      [50, "┤ disc ├"],
      [16, "┤d├"],
    ] as const) {
      const h = harness({ board, rows: 63, initialThreadId: t1, initialFocus: "form" });
      const lines = h.view.render(width);
      const text = inputRows(lines).join("\n");
      expect(text, `width ${width}`).toContain(tier);
      expect(text, `width ${width}`).toMatch(/1\/1 ╮/);
      for (const line of lines) expect(visibleWidth(line)).toBe(width);
    }
    const surface = fakeTheme({
      bg: (color: string, text: string) => `\x1b[48;5;${color === "toolPendingBg" ? 236 : 0}m${text}\x1b[49m`,
    });
    const h = harness({ board, rows: 63, theme: surface, initialThreadId: t1, initialFocus: "form" });
    const lines = h.view.render(120);
    expect(lines.join("\n")).not.toContain("\x1b[48;");
    expect(rightText(lines)).toContain("enter choose/advance · tab next · C-d discuss · C+enter submit · esc cancel");
    expect(footerText(lines)).toContain("C-d discuss");
  });

  test("clicking inside the discuss button opens a QUESTION; clicking the edge outside focuses the field", () => {
    const html = [
      "<form><p>First?</p>",
      '<label><input type="radio" name="first" value="a"> A</label>',
      "<p>Second?</p>",
      '<label><input type="radio" name="second" value="b"> B</label>',
      "</form>",
    ].join("");
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, html);
    const drafts = new Map<string, string>();
    const calls: OpenQuestionInfo[] = [];
    const h = harness({
      board,
      rows: 63,
      drafts,
      initialThreadId: t1,
      initialFocus: "threads",
      openQuestion: questionDep(board, drafts, calls),
    });
    h.view.render(120);
    clickDiscuss(h.view, "First?");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ parentId: t1, field: "first", label: "First?", text: "", entered: false });
    expect(h.view.selectedThreadId).toBe("t2");
    expect(h.view.focus).toBe("input");

    const outsideBoard = createBoard();
    const outsideId = open(outsideBoard, "Two", "Which?", 10, html);
    const outsideDrafts = new Map<string, string>();
    const outsideCalls: OpenQuestionInfo[] = [];
    const outside = harness({
      board: outsideBoard,
      rows: 63,
      drafts: outsideDrafts,
      initialThreadId: outsideId,
      initialFocus: "form",
      openQuestion: questionDep(outsideBoard, outsideDrafts, outsideCalls),
    });
    outside.view.render(120);
    clickEdgeText(outside.view, "Second?");
    expect(outsideCalls).toHaveLength(0);
    expect(outside.view.selectedThreadId).toBe(outsideId);
    expect(outside.view.focus).toBe("form");
    outside.view.handleInput("\x04");
    expect(outsideCalls).toHaveLength(1);
    expect(outsideCalls[0]).toMatchObject({ field: "second", label: "Second?" });
  });

  test("C-d moves the typed text into the new QUESTION draft, locks the field and clears the parent prefill", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, TEXT_FORM);
    const drafts = new Map<string, string>();
    const calls: OpenQuestionInfo[] = [];
    const h = harness({
      board,
      rows: 63,
      drafts,
      initialThreadId: t1,
      initialFocus: "form",
      openQuestion: questionDep(board, drafts, calls),
    });
    h.view.render(120);
    for (const char of "why") h.view.handleInput(char);
    expect(rightText(h.view.render(120))).toContain("why");
    h.view.handleInput("\x04");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      parentId: t1,
      field: "notes",
      label: "Notes",
      text: "why",
      entered: true,
    });
    expect(h.view.selectedThreadId).toBe("t2");
    expect(h.view.focus).toBe("input");
    expect(drafts.get("t2")).toBe("why");
    expect(rightText(h.view.render(120))).toContain("why");
    h.view.reveal(t1, "form");
    const parent = rightText(h.view.render(120));
    expect(parent).toContain(questionLockText("t2"));
    expect(parent).toContain("0 of 1 answered");
    expect(parent).not.toContain("┤ discuss ├");
  });

  test("choice-only fields start empty even with a checked option, and only non-close-request forms offer discuss", () => {
    const checked = [
      "<form><p>Pick</p>",
      '<label><input type="radio" name="pick" value="a" checked> Alpha</label>',
      '<label><input type="radio" name="pick" value="b"> Beta</label>',
      "</form>",
    ].join("");
    const board = createBoard();
    const t1 = open(board, "One", "Pick", 10, checked);
    const drafts = new Map<string, string>();
    const calls: OpenQuestionInfo[] = [];
    const h = harness({
      board,
      rows: 63,
      drafts,
      initialThreadId: t1,
      initialFocus: "form",
      openQuestion: questionDep(board, drafts, calls),
    });
    h.view.render(120);
    h.view.handleInput("\x04");
    expect(calls[0]).toMatchObject({ field: "pick", label: "Pick", text: "", entered: false });

    const planBoard = createBoard();
    const planId = open(planBoard, "Plan", "Plan", 10, planChoiceHtml());
    const planDrafts = new Map<string, string>();
    const planCalls: OpenQuestionInfo[] = [];
    const plan = harness({
      board: planBoard,
      rows: 90,
      drafts: planDrafts,
      initialThreadId: planId,
      initialFocus: "form",
      openQuestion: questionDep(planBoard, planDrafts, planCalls),
    });
    plan.view.render(120);
    expect(rightText(plan.view.render(120))).toContain("┤ discuss ├");
    plan.view.handleInput("\x04");
    expect(planCalls[0]).toMatchObject({
      field: "decision",
      label: "Execute the plan now / Refine the plan / Save the plan and stop",
      text: "",
      entered: false,
    });
    plan.view.reveal(planId, "form");
    plan.view.render(120);
    plan.view.handleInput("\x04");
    expect(planCalls[1]).toMatchObject({
      field: "feedback",
      label: "Feedback for refine",
      text: "",
      entered: false,
    });

    const queryBoard = createBoard();
    const queryHtml = planQuestionFormHtml(["Which store?", "Which mode?"]);
    const queryId = open(queryBoard, "Plan", "Plan", 10, queryHtml);
    const queryDrafts = new Map<string, string>();
    const queryCalls: OpenQuestionInfo[] = [];
    const query = harness({
      board: queryBoard,
      rows: 90,
      drafts: queryDrafts,
      initialThreadId: queryId,
      initialFocus: "form",
      openQuestion: questionDep(queryBoard, queryDrafts, queryCalls),
    });
    query.view.render(120);
    query.view.handleInput("\x04");
    query.view.reveal(queryId, "form");
    query.view.render(120);
    query.view.handleInput("\x04");
    expect(queryCalls.map(call => call.label)).toEqual(["Which store?", "Which mode?"]);

    const offerBoard = createBoard();
    const offerId = open(offerBoard, "Offer", "Offer?", 10, planOfferHtml());
    const offerDrafts = new Map<string, string>();
    const offerCalls: OpenQuestionInfo[] = [];
    const offer = harness({
      board: offerBoard,
      rows: 63,
      drafts: offerDrafts,
      initialThreadId: offerId,
      initialFocus: "form",
      openQuestion: questionDep(offerBoard, offerDrafts, offerCalls),
    });
    offer.view.render(120);
    offer.view.handleInput("\x04");
    expect(offerCalls[0]).toMatchObject({ field: "plan_offer", text: "", entered: false });
    expect(offerCalls[0]!.label).toContain("Move");

    const closeBoard = createBoard();
    const closeId = open(closeBoard, "Close", "Settled", 10);
    applyEvent(closeBoard, buildCloseRequestEvent(closeId, 20));
    const closeDrafts = new Map<string, string>();
    const closeCalls: OpenQuestionInfo[] = [];
    const close = harness({
      board: closeBoard,
      rows: 63,
      drafts: closeDrafts,
      initialThreadId: closeId,
      initialFocus: "form",
      openQuestion: questionDep(closeBoard, closeDrafts, closeCalls),
    });
    const closeText = rightText(close.view.render(120));
    expect(closeText).toContain("Close thread");
    expect(closeText).toContain("Close this thread?");
    expect(closeText).not.toContain("close_request");
    expect(closeText).not.toContain("┤ discuss ├");
    expect(closeText).not.toContain("C-d discuss");
    expect(closeText).toContain("Close the thread");
    expect(closeText).toContain("Keep it open");
    expect(closeText).toContain("Submit");
    close.view.handleInput("\x04");
    expect(closeCalls).toHaveLength(0);
  });

  test("an open link locks to the placeholder, omits data, skips cursor and disables Submit", () => {
    const html = [
      "<form><p>Which database?</p>",
      '<label><input type="radio" name="db" value="sqlite" checked> SQLite</label>',
      '<label><input type="radio" name="db" value="postgres"> Postgres</label>',
      "</form>",
    ].join("");
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, html);
    const question = buildQuestionEvent(board, t1, "db", "Which database?", 20);
    applyEvent(board, question);
    const other = open(board, "Other", "Keep", 5);
    const h = harness({ board, rows: 63, initialThreadId: t1, initialFocus: "form" });
    let text = rightText(h.view.render(120));
    expect(text).toContain(questionLockText(question.id));
    expect(text).not.toContain("SQLite");
    expect(text).not.toContain("Postgres");
    expect(text).not.toContain("┤ discuss ├");
    expect(text).toContain("0 of 1 answered");
    expect(text).toContain("  Submit");
    expect(text).not.toContain("❯ Submit");
    // Enter on the disabled Submit row and Ctrl+Enter both do nothing and raise no notice.
    h.view.handleInput("\r");
    h.view.handleInput("\x1b[13;5u");
    expect(h.sentForms).toEqual([]);
    const clickSubmit = (): void => {
      const lines = h.view.render(120);
      const row = lines.findIndex(line => plain(line).includes("Submit"));
      expect(row).toBeGreaterThan(0);
      const col = plain(lines[row]!).indexOf("Submit");
      h.view.handleInput(`\x1b[<0;${col + 1};${row + 1}M`);
    };
    clickSubmit();
    expect(h.sentForms).toEqual([]);
    text = rightText(h.view.render(120));
    expect(text).not.toContain("Submit waits");
    expect(text).not.toContain("❯ Submit");
    // Switching away and back never restores the old checked prefill under the lock.
    h.view.reveal(other, "form");
    h.view.render(120);
    h.view.reveal(t1, "form");
    text = rightText(h.view.render(120));
    expect(text).toContain(questionLockText(question.id));
    expect(text).not.toContain("◉ SQLite");
    expect(text).not.toContain("❯ Submit");
    expect(text).toContain("  Submit");
  });

  test("clicking a locked QUESTION placeholder reveals it without opening another", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, DB_FORM);
    const drafts = new Map<string, string>();
    const calls: OpenQuestionInfo[] = [];
    applyEvent(board, buildQuestionEvent(board, t1, "db", "Which database?", 20));
    const h = harness({
      board,
      rows: 63,
      drafts,
      initialThreadId: t1,
      initialFocus: "form",
      openQuestion: questionDep(board, drafts, calls),
    });
    const lines = h.view.render(120);
    const row = rightRow(lines, questionLockText("t2"));
    expect(row).toBeGreaterThan(0);
    const col = plain(lines[row]!).indexOf(questionLockText("t2"));
    expect(col).toBeGreaterThan(0);
    h.view.handleInput(`\x1b[<0;${col + 2};${row + 1}M`);
    expect(calls).toHaveLength(0);
    expect(h.view.selectedThreadId).toBe("t2");
    expect(h.view.focus).toBe("input");
  });

  test("Submit stays disabled until every linked QUESTION closes, then re-enables and submits", async () => {
    const html = [
      "<form><p>First?</p>",
      '<label><input type="radio" name="a" value="one"> One</label>',
      "<p>Second?</p>",
      '<label><input type="radio" name="b" value="two"> Two</label>',
      "</form>",
    ].join("");
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, html);
    const first = buildQuestionEvent(board, t1, "a", "First?", 20);
    applyEvent(board, first);
    const second = buildQuestionEvent(board, t1, "b", "Second?", 25);
    applyEvent(board, second);
    const h = harness({ board, rows: 63, initialThreadId: t1, initialFocus: "form" });
    let text = rightText(h.view.render(120));
    expect(text).toContain("  Submit");
    expect(text).not.toContain("❯ Submit");
    const clickSubmit = async (): Promise<void> => {
      const lines = h.view.render(120);
      const row = lines.findIndex(line => plain(line).includes("Submit"));
      expect(row).toBeGreaterThan(0);
      const col = plain(lines[row]!).indexOf("Submit");
      h.view.handleInput(`\x1b[<0;${col + 1};${row + 1}M`);
      await Promise.resolve();
    };
    await clickSubmit();
    h.view.handleInput("\r");
    h.view.handleInput("\x1b[13;5u");
    expect(h.sentForms).toEqual([]);
    // Closing one child backfills its field but the second open link keeps Submit disabled.
    applyEvent(board, buildCloseEvent(first.id, 30, "one"));
    text = rightText(h.view.render(120));
    expect(text).toContain("◉ One");
    expect(text).toContain(questionLockText(second.id));
    expect(text).toContain("  Submit");
    expect(text).not.toContain("❯ Submit");
    await clickSubmit();
    h.view.handleInput("\r");
    h.view.handleInput("\x1b[13;5u");
    expect(h.sentForms).toEqual([]);
    // Closing the last child flips Submit enabled; Ctrl+Enter sends without reopening the form.
    applyEvent(board, buildCloseEvent(second.id, 40, "two"));
    text = rightText(h.view.render(120));
    expect(text).toContain("◉ Two");
    expect(text).toContain("❯ Submit");
    expect(text).not.toContain("Submit waits");
    h.view.handleInput("\x1b[13;5u");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.sentForms).toEqual([[t1, { a: "one", b: "two" }]]);
  });

  test("discuss entered follows typed or Other text, not prefills or picks", () => {
    const prefilled = [
      "<form><p>Your answer</p>",
      '<label>Notes <input type="text" name="notes" value="prefilled"></label>',
      "</form>",
    ].join("");
    const pBoard = createBoard();
    const p1 = open(pBoard, "One", "Which?", 10, prefilled);
    const pDrafts = new Map<string, string>();
    const pCalls: OpenQuestionInfo[] = [];
    const pH = harness({
      board: pBoard,
      rows: 63,
      drafts: pDrafts,
      initialThreadId: p1,
      initialFocus: "form",
      openQuestion: questionDep(pBoard, pDrafts, pCalls),
    });
    pH.view.render(120);
    pH.view.handleInput("\x04");
    expect(pCalls[0]).toMatchObject({ field: "notes", text: "prefilled", entered: false });

    const clearBoard = createBoard();
    const c1 = open(clearBoard, "One", "Which?", 10, TEXT_FORM);
    const cDrafts = new Map<string, string>();
    const cCalls: OpenQuestionInfo[] = [];
    const cH = harness({
      board: clearBoard,
      rows: 63,
      drafts: cDrafts,
      initialThreadId: c1,
      initialFocus: "form",
      openQuestion: questionDep(clearBoard, cDrafts, cCalls),
    });
    cH.view.render(120);
    cH.view.handleInput("x");
    cH.view.handleInput("\x7f");
    cH.view.handleInput("\x04");
    expect(cCalls[0]).toMatchObject({ field: "notes", text: "", entered: false });

    const blankBoard = createBoard();
    const b1 = open(blankBoard, "One", "Which?", 10, TEXT_FORM);
    const bDrafts = new Map<string, string>();
    const bCalls: OpenQuestionInfo[] = [];
    const bH = harness({
      board: blankBoard,
      rows: 63,
      drafts: bDrafts,
      initialThreadId: b1,
      initialFocus: "form",
      openQuestion: questionDep(blankBoard, bDrafts, bCalls),
    });
    bH.view.render(120);
    bH.view.handleInput(" ");
    bH.view.handleInput(" ");
    bH.view.handleInput("\x04");
    expect(bCalls[0]).toMatchObject({ field: "notes", text: "  ", entered: false });

    const pickBoard = createBoard();
    const k1 = open(pickBoard, "One", "Which?", 10, DB_FORM);
    const kDrafts = new Map<string, string>();
    const kCalls: OpenQuestionInfo[] = [];
    const kH = harness({
      board: pickBoard,
      rows: 63,
      drafts: kDrafts,
      initialThreadId: k1,
      initialFocus: "form",
      openQuestion: questionDep(pickBoard, kDrafts, kCalls),
    });
    kH.view.render(120);
    kH.view.handleInput(" ");
    kH.view.handleInput("\x04");
    expect(kCalls[0]).toMatchObject({ field: "db", text: "", entered: false });

    const otherBoard = createBoard();
    const o1 = open(otherBoard, "One", "Which?", 10, DB_FORM);
    const oDrafts = new Map<string, string>();
    const oCalls: OpenQuestionInfo[] = [];
    const oH = harness({
      board: otherBoard,
      rows: 63,
      drafts: oDrafts,
      initialThreadId: o1,
      initialFocus: "form",
      openQuestion: questionDep(otherBoard, oDrafts, oCalls),
    });
    oH.view.render(120);
    oH.view.handleInput("\x1b[B");
    oH.view.handleInput("\x1b[B");
    oH.view.handleInput("c");
    oH.view.handleInput("u");
    oH.view.handleInput("\x04");
    expect(oCalls[0]).toMatchObject({ field: "db", text: "cu", entered: true });
  });

  test("a QUESTION close form shows the escaped proposed answer and clarification; keep fills nothing", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, DB_FORM);
    applyEvent(board, buildQuestionEvent(board, t1, "db", "Which database?", 20));
    const answer = '  SQLite & <b>"x"</b> \'quoted\'  ';
    applyEvent(board, buildQuestionCloseRequestEvent("t2", answer, 30));
    const h = harness({ board, rows: 63, initialThreadId: t1, initialFocus: "form" });
    h.view.render(120);
    h.view.reveal("t2", "form");
    const form = rightText(h.view.render(120));
    expect(form).toContain("Close thread");
    expect(form).toContain("Proposed answer:");
    expect(form).toContain('SQLite & <b>"x"</b> \'quoted\'');
    expect(form).toContain("Close with this answer or keep it open.");
    expect(form).not.toContain("close_request");
    expect(form).toContain("Close with this answer");
    expect(form).toContain("Keep open");
    expect(form).toContain("◉ Close with this answer");
    expect(form).toContain("○ Keep open");
    expect(form).not.toContain("◉ Keep open");
    expect(form).toContain("Clarification (needed when keeping open)");
    expect(form).toContain("Submit");
    expect(form).not.toContain("┤ discuss ├");
    expect(form).not.toContain("C-d discuss");
    h.view.handleInput("\x04");
    expect(rightText(h.view.render(120))).not.toContain("┤ discuss ├");
    // The accepted radio is preselected, so Enter submits `close` with an empty clarification.
    await submitForm(h.view);
    expect(h.sentForms).toEqual([["t2", { close_request: "close", clarification: "" }]]);
    // Keeping the thread open forwards the clarification and never fills the parent field.
    applyEvent(
      board,
      buildReplyEvent("t2", "Rejected the proposed answer: still unsure", 40, {
        close_request: "keep",
        clarification: "still unsure",
      }),
    );
    h.view.reveal(t1, "form");
    const parent = rightText(h.view.render(120));
    expect(parent).toContain(questionLockText("t2"));
    expect(parent).not.toContain("◉ Postgres");
  });

  test("accepting a closed answer fills the field, adapts to renamed or retyped fields, and submits", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, DB_FORM);
    applyEvent(board, buildQuestionEvent(board, t1, "db", "Which database?", 20));
    applyEvent(board, buildCloseEvent("t2", 30, "Postgres"));
    const h = harness({ board, rows: 63, initialThreadId: t1, initialFocus: "form" });
    let text = rightText(h.view.render(120));
    expect(text).toContain("◉ Postgres");
    expect(text).toContain("1 of 1 answered");
    expect(text).not.toContain(questionLockText("t2"));
    await submitForm(h.view);
    expect(h.sentForms).toEqual([[t1, { db: "postgres" }]]);

    // Renamed field matches through the normalized question label.
    const renamed = createBoard();
    const renamedHtml = '<form><p>Which database?</p><label><input type="radio" name="database" value="postgres"> Postgres</label></form>';
    const r1 = open(renamed, "Renamed", "Which?", 10, renamedHtml);
    applyEvent(renamed, buildQuestionEvent(renamed, r1, "db", "Which database?", 20));
    applyEvent(renamed, buildCloseEvent("t2", 30, "postgres"));
    const rh = harness({ board: renamed, rows: 63, initialThreadId: r1, initialFocus: "form" });
    expect(rightText(rh.view.render(120))).toContain("◉ Postgres");
    await submitForm(rh.view);
    expect(rh.sentForms).toEqual([[r1, { database: "postgres" }]]);

    // Choice answer fills a former text field's new choice option, and a text field takes any answer.
    const retyped = createBoard();
    const retypedHtml = '<form><p>Notes</p><label><input type="radio" name="notes" value="hello"> Hello</label></form>';
    const y1 = open(retyped, "Retyped", "Which?", 10, retypedHtml);
    applyEvent(retyped, buildQuestionEvent(retyped, y1, "notes", "Notes", 20));
    applyEvent(retyped, buildCloseEvent("t2", 30, "HELLO"));
    const yh = harness({ board: retyped, rows: 63, initialThreadId: y1, initialFocus: "form" });
    expect(rightText(yh.view.render(120))).toContain("◉ Hello");
    await submitForm(yh.view);
    expect(yh.sentForms).toEqual([[y1, { notes: "hello" }]]);

    const textAdapt = createBoard();
    const textHtml = '<form><p>Notes</p><label><input type="text" name="notes"></label></form>';
    const z1 = open(textAdapt, "Text", "Which?", 10, textHtml);
    applyEvent(textAdapt, buildQuestionEvent(textAdapt, z1, "notes", "Notes", 20));
    applyEvent(textAdapt, buildCloseEvent("t2", 30, "custom answer"));
    const zh = harness({ board: textAdapt, rows: 63, initialThreadId: z1, initialFocus: "form" });
    expect(rightText(zh.view.render(120))).toContain("custom answer");
    await submitForm(zh.view);
    expect(zh.sentForms).toEqual([[z1, { notes: "custom answer" }]]);
  });

  test("removed, ambiguous, unrepresentable and clipped answers notice without locking or clobbering", () => {
    const removed = createBoard();
    const t1 = open(removed, "One", "Which?", 10, DB_FORM);
    applyEvent(removed, buildQuestionEvent(removed, t1, "missing", "Gone", 20));
    applyEvent(removed, buildCloseEvent("t2", 30, "x"));
    const rh = harness({ board: removed, rows: 63, initialThreadId: t1, initialFocus: "form" });
    let text = rightText(rh.view.render(120));
    expect(text).toContain('[t2] QUESTION field "missing" is no longer on this form');
    expect(text).toContain("○ SQLite");

    const ambiguous = createBoard();
    const ambiguousHtml = [
      "<form>",
      '<label>Which? <input type="text" name="a"></label>',
      '<label>Which? <input type="text" name="b"></label>',
      "</form>",
    ].join("");
    const a1 = open(ambiguous, "Amb", "Which?", 10, ambiguousHtml);
    applyEvent(ambiguous, buildQuestionEvent(ambiguous, a1, "old", "Which?", 20));
    applyEvent(ambiguous, buildCloseEvent("t2", 30, "x"));
    const ah = harness({ board: ambiguous, rows: 63, initialThreadId: a1, initialFocus: "form" });
    expect(rightText(ah.view.render(120))).toContain('[t2] QUESTION field "old" matches more than one field');

    const unrep = createBoard();
    const unrepHtml = '<form><p>Pick</p><label><input type="radio" name="db" value="sqlite"> SQLite</label></form>';
    const u1 = open(unrep, "Unrep", "Pick", 10, unrepHtml);
    applyEvent(unrep, buildQuestionEvent(unrep, u1, "db", "Pick", 20));
    applyEvent(unrep, buildCloseEvent("t2", 30, "mysql"));
    const uh = harness({ board: unrep, rows: 63, initialThreadId: u1, initialFocus: "form" });
    text = rightText(uh.view.render(120));
    expect(text).toContain('[t2] QUESTION answer for "db" does not match any option');
    expect(text).toContain("○ SQLite");
    expect(text).not.toContain("◉");

    const clipped = createBoard();
    const c1 = open(clipped, "Clip", "Notes?", 10, TEXT_FORM);
    applyEvent(clipped, buildQuestionEvent(clipped, c1, "notes", "Notes", 20));
    applyEvent(clipped, buildCloseEvent("t2", 30, "x"));
    clipped.threads.get("t2")!.closeAnswer = "y".repeat(MAX_QUESTION_ANSWER + 5);
    const ch = harness({ board: clipped, rows: 63, initialThreadId: c1, initialFocus: "form" });
    expect(rightText(ch.view.render(120))).toContain('[t2] QUESTION answer for "notes" was clipped');

    // An open link whose field left the form asks to close the question, and Submit stays disabled.
    const openRemoved = createBoard();
    const o1 = open(openRemoved, "OpenRemoved", "Which?", 10, DB_FORM);
    applyEvent(openRemoved, buildQuestionEvent(openRemoved, o1, "missing", "Gone", 20));
    const oh = harness({ board: openRemoved, rows: 63, initialThreadId: o1, initialFocus: "form" });
    const openText = rightText(oh.view.render(120));
    expect(openText).toContain('[t2] QUESTION field "missing" is no longer on this form');
    expect(openText).toContain("close it before submitting this form");
    expect(openText).not.toContain("❯ Submit");
  });

  test("user edits survive sync, the newest closed answer wins, and rebuild/trim keeps the answer", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, DB_FORM);
    const question = buildQuestionEvent(board, t1, "db", "Which database?", 20);
    applyEvent(board, question);
    applyEvent(board, buildCloseEvent(question.id, 30, "sqlite"));
    const other = open(board, "Other", "Keep", 5);
    const h = harness({ board, rows: 63, initialThreadId: t1, initialFocus: "form" });
    let text = rightText(h.view.render(120));
    expect(text).toContain("◉ SQLite");
    // The operator picks Postgres; switching away and back keeps that edit over the closed link.
    h.view.handleInput("\x1b[B");
    h.view.handleInput(" ");
    expect(rightText(h.view.render(120))).toContain("◉ Postgres");
    h.view.reveal(other, "form");
    h.view.render(120);
    h.view.reveal(t1, "form");
    expect(rightText(h.view.render(120))).toContain("◉ Postgres");
    await submitForm(h.view);
    expect(h.sentForms).toEqual([[t1, { db: "postgres" }]]);

    const newest = createBoard();
    const n1 = open(newest, "Newest", "Which?", 10, DB_FORM);
    applyEvent(newest, buildQuestionEvent(newest, n1, "db", "Which database?", 20));
    applyEvent(newest, buildCloseEvent("t2", 30, "sqlite"));
    applyEvent(newest, buildQuestionEvent(newest, n1, "db", "Which database?", 40));
    applyEvent(newest, buildCloseEvent("t3", 50, "postgres"));
    const nh = harness({ board: newest, rows: 63, initialThreadId: n1, initialFocus: "form" });
    expect(rightText(nh.view.render(120))).toContain("◉ Postgres");

    const events: unknown[] = [];
    const staged = createBoard();
    const push = (event: Parameters<typeof applyEvent>[1]) => {
      applyEvent(staged, event);
      events.push({ type: "custom", customType: "omp-viboard", data: event });
    };
    push(buildOpenEvent(staged, "Reloaded", "Which?", DB_FORM, 10));
    push(buildQuestionEvent(staged, "t1", "db", "Which database?", 20));
    for (let n = 0; n < 5; n += 1) push(buildPostEvent("t2", `row ${n}`, undefined, 30 + n));
    push(buildTrimEvent("t2", 3, 40));
    push(buildQuestionCloseRequestEvent("t2", "postgres", 50));
    push(buildCloseEvent("t2", 60, "postgres"));
    const rebuilt = rebuildBoard(events);
    const load = harness({ board: rebuilt, rows: 63, initialThreadId: "t1", initialFocus: "form" });
    expect(rightText(load.view.render(120))).toContain("◉ Postgres");
    await submitForm(load.view);
    expect(load.sentForms).toEqual([["t1", { db: "postgres" }]]);
  });

  test("nested QUESTIONs lock and backfill their immediate parent, blocking Submit until they close", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, DB_FORM);
    const drafts = new Map<string, string>();
    const calls: OpenQuestionInfo[] = [];
    const h = harness({
      board,
      rows: 90,
      drafts,
      initialThreadId: t1,
      initialFocus: "form",
      openQuestion: questionDep(board, drafts, calls),
    });
    h.view.render(120);
    h.view.handleInput("\x04");
    expect(h.view.selectedThreadId).toBe("t2");
    expect(calls[0]).toMatchObject({ parentId: t1, field: "db" });
    // The parent's own Submit is disabled while its QUESTION is open.
    h.view.reveal(t1, "form");
    const parentText = rightText(h.view.render(120));
    expect(parentText).toContain("  Submit");
    expect(parentText).not.toContain("❯ Submit");
    h.view.handleInput("\r");
    h.view.handleInput("\x1b[13;5u");
    expect(h.sentForms).toEqual([]);
    expect(rightText(h.view.render(120))).not.toContain("Submit waits");

    // The QUESTION accepts a director form: open a nested QUESTION from that form.
    applyEvent(board, buildPostEvent("t2", "Notes?", TEXT_FORM, 200));
    h.view.reveal("t2", "form");
    const qForm = rightText(h.view.render(120));
    expect(qForm).toContain("┤ discuss ├");
    expect(qForm).toContain("Notes");
    h.view.handleInput("\x04");
    expect(calls[1]).toMatchObject({
      parentId: "t2",
      field: "notes",
      label: "Notes",
      text: "",
    });
    expect(h.view.selectedThreadId).toBe("t3");
    h.view.reveal("t2", "form");
    const lockedParent = rightText(h.view.render(120));
    expect(lockedParent).toContain(questionLockText("t3"));
    expect(lockedParent).not.toContain("❯ Submit");
    h.view.handleInput("\x1b[13;5u");
    expect(h.sentForms).toEqual([]);
    // Closing the nested QUESTION backfills the notes field; the parent form then sends.
    applyEvent(board, buildCloseEvent("t3", 300, "detail note"));
    h.view.reveal("t2", "form");
    const unlockedForm = rightText(h.view.render(120));
    expect(unlockedForm).toContain("detail note");
    expect(unlockedForm).toContain("❯ Submit");
    await submitForm(h.view);
    expect(h.sentForms).toEqual([["t2", { notes: "detail note" }]]);
    // Closing t2 with an accepted answer backfills t1's field, and t1 submits.
    applyEvent(board, buildCloseEvent("t2", 400, "postgres"));
    h.view.reveal(t1, "form");
    expect(rightText(h.view.render(120))).toContain("◉ Postgres");
    await submitForm(h.view);
    expect(h.sentForms).toEqual([
      ["t2", { notes: "detail note" }],
      [t1, { db: "postgres" }],
    ]);
  });

  test("plan-linked QUESTIONs render in plan order with a curvy connector", () => {
    const board = createBoard();
    applyEvent(board, buildCreateEvent(board, "Plan", 1, { path: "local://p-plan.md" }));
    applyEvent(board, buildPostEvent("t1", "form", DB_FORM, 2));
    applyEvent(board, buildQuestionEvent(board, "t1", "db", "Which database?", 3));
    applyEvent(board, buildPostEvent("t2", "form", TEXT_FORM, 4));
    applyEvent(board, buildQuestionEvent(board, "t2", "notes", "Notes", 5));
    applyEvent(board, buildQuestionEvent(board, "t1", "other", "Other?", 6));
    const theme = fakeTheme({ symbols: new ThemeSymbols({ preset: "unicode" }) });
    const h = harness({ board, rows: 63, initialThreadId: "t2", initialFocus: "threads", theme });
    const lines = h.view.render(120);
    expect(cardIds(lines)).toEqual(["t1", "t2", "t3", "t4"]);
    const rows = leftText(lines).split("\n");
    const rowOf = (id: string): number => rows.findIndex(row => row.includes(`[${id}]`));
    const sym = presetSymbols("unicode");
    const vertical = sym["boxRound.vertical"]!;
    const tee = sym["boxSharp.teeRight"]!;
    const bottom = sym["boxRound.bottomLeft"]!;
    const horizontal = sym["boxRound.horizontal"]!;
    const planTitle = rowOf("t1");
    expect(planTitle).toBeGreaterThanOrEqual(0);
    expect(rows[planTitle]!.slice(0, 2)).toBe("  ");
    expect(rows[planTitle + 1]!.charAt(1)).toBe(vertical);
    expect(rows[planTitle + 4]!.charAt(1)).toBe(vertical);
    const first = rowOf("t2");
    expect(first).toBe(planTitle + 5);
    expect(rows[first]!.charAt(0)).toBe("▌");
    expect(rows[first]!.charAt(1)).toBe(tee);
    expect(rows[first]!.charAt(2)).toBe(horizontal);
    expect(rows[first]!.charAt(4)).toBe("[");
    expect(rows[first + 1]!.charAt(0)).toBe("▌");
    expect(rows[first + 1]!.charAt(1)).toBe(vertical);
    expect(rows[first + 1]!.charAt(4)).toBe(vertical);
    expect(rows[first + 4]!.charAt(1)).toBe(vertical);
    expect(rows[first + 4]!.charAt(4)).toBe(vertical);
    const nested = rowOf("t3");
    expect(nested).toBe(first + 5);
    expect(rows[nested]!.charAt(1)).toBe(vertical);
    expect(rows[nested]!.charAt(4)).toBe(bottom);
    expect(rows[nested]!.charAt(5)).toBe(horizontal);
    expect(rows[nested]!.charAt(7)).toBe("[");
    expect(rows[nested + 1]!.charAt(1)).toBe(vertical);
    expect(rows[nested + 1]!.charAt(4)).toBe(" ");
    const second = rowOf("t4");
    expect(second).toBe(nested + 5);
    expect(rows[second]!.charAt(1)).toBe(bottom);
    expect(rows[second]!.charAt(2)).toBe(horizontal);
    expect(rows[second]!.charAt(4)).toBe("[");
    // Selection moves the bar at column 0 without changing connector columns.
    h.view.reveal("t3", "threads");
    const selectedRows = leftText(h.view.render(120)).split("\n");
    const selectedNested = selectedRows.findIndex(row => row.includes("[t3]"));
    const selectedFirst = selectedRows.findIndex(row => row.includes("[t2]"));
    expect(selectedRows[selectedNested]!.charAt(0)).toBe("▌");
    expect(selectedRows[selectedNested]!.charAt(1)).toBe(vertical);
    expect(selectedRows[selectedNested]!.charAt(4)).toBe(bottom);
    expect(selectedRows[selectedFirst]!.charAt(0)).toBe(" ");
    expect(selectedRows[selectedFirst]!.charAt(1)).toBe(tee);
    // A depth that would leave no title room drops its connector cleanly.
    const narrow = cardLines(
      board.threads.get("t3")!,
      false,
      15,
      identityTheme.fg,
      30,
      "",
      "",
      undefined,
      undefined,
      identityTheme,
      true,
      false,
      undefined,
      { depth: 4, hasChildren: false, continues: [true, false, false, false] },
    );
    expect(narrow[0]).toContain("[t3]");
    expect(narrow[0]).not.toContain(bottom);
    expect(narrow[0]).not.toContain(vertical);
  });

  test("a scrolled Threads pane keeps child connector rails entering from the top edge", () => {
    const board = createBoard();
    const topic = open(board, "Intro", "plain", 1);
    applyEvent(board, buildCreateEvent(board, "Plan", 2, { path: "local://p-plan.md" }));
    applyEvent(board, buildPostEvent("t2", "form", DB_FORM, 3));
    applyEvent(board, buildQuestionEvent(board, "t2", "db", "Which database?", 4));
    applyEvent(board, buildPostEvent("t3", "form", TEXT_FORM, 5));
    applyEvent(board, buildQuestionEvent(board, "t3", "notes", "Notes", 6));
    applyEvent(board, buildQuestionEvent(board, "t2", "other", "Other?", 7));
    const sym = presetSymbols("unicode");
    const vertical = sym["boxRound.vertical"]!;
    const bottom = sym["boxRound.bottomLeft"]!;
    const h = harness({ board, rows: 20, initialThreadId: topic, initialFocus: "threads" });
    h.view.render(120);
    expect(h.view.focus).toBe("threads");
    let found: string | undefined;
    for (let step = 0; step < 10; step += 1) {
      h.view.handleInput("\x1b[6~");
      const lines = h.view.render(120);
      const left = leftText(lines);
      if (!left.includes("[t2]") && left.includes("[t4]")) {
        found = left;
        break;
      }
    }
    expect(found).toBeDefined();
    const rows = found!.split("\n");
    // The top visible row already carries the rail/hook cells entering from the top edge.
    expect(rows[0]!.charAt(1)).toBe(vertical);
    const nestedRow = rows.find(row => row.includes("[t4]"))!;
    expect(nestedRow).toBeDefined();
    expect(nestedRow.charAt(1)).toBe(vertical);
    expect(nestedRow.charAt(4)).toBe(bottom);
  });

  test("C-n new never lists QUESTION", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, DB_FORM);
    applyEvent(board, buildQuestionEvent(board, t1, "db", "Which database?", 20));
    const h = harness({
      board,
      rows: 63,
      initialThreadId: t1,
      initialFocus: "threads",
      createThread: () => ({ ok: true, id: "t9" }),
      createPlanThread: () => ({ ok: true, id: "t9" }),
    });
    h.view.render(120);
    h.view.handleInput("\x0e");
    const left = leftText(h.view.render(120));
    const menu = left.slice(left.indexOf("Thread kind:"));
    expect(menu).toContain("▌ Topic");
    expect(menu).toContain("  Plan");
    expect(menu).not.toContain("QUESTION");
  });
});
