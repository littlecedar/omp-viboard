import type {
  Component,
  DefaultTextStyle,
  EditorTheme,
  HeightConstrainedComponent,
  MarkdownTheme,
  MouseRoutable,
  SgrMouseEvent,
  Theme,
} from "@oh-my-pi/pi-tui";
import {
  CURSOR_MARKER,
  Ellipsis,
  Markdown,
  ScrollView,
  SplitPane,
  Stack,
  ensureThemeSync,
  extractSegments,
  getEditorTheme,
  getMarkdownTheme,
  matchesKey,
  replaceTabs,
  routeSgrMouseInput,
  sliceWithWidth,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@oh-my-pi/pi-tui";
import { colorToAnsi, FG_RESET } from "@oh-my-pi/pi-tui/theme/color";
import { DEFAULT_SHIMMER_PALETTE, shimmerText } from "@oh-my-pi/pi-tui/theme/shimmer";
import { getSessionAccentAnsi, getSessionAccentHex } from "@oh-my-pi/pi-tui/theme/session-color";
import { getThemeEpoch, theme as activeTheme } from "@oh-my-pi/pi-tui/theme/theme";
import type { ColorMode, ThemeColor } from "@oh-my-pi/pi-tui/theme/schema";
import { CustomEditor } from "@oh-my-pi/pi-tui/prompt/custom-editor";
import { setMagicKeywords } from "@oh-my-pi/pi-tui/prompt/magic-keywords";
import { HtmlFormDialog } from "@oh-my-pi/pi-tui/html-form/dialog";
import type { ChoiceField, FormField, HtmlForm } from "@oh-my-pi/pi-tui/html-form/parse";
import { parseHtmlForm } from "@oh-my-pi/pi-tui/html-form/parse";
import type { NativeUiEvent } from "@oh-my-pi/pi-tui/native/node";
import { formatBillingSummary } from "@oh-my-pi/pi-tui/status-line";
import {
  activeFormMessage,
  awaitsOperator,
  COMPACTION_LABEL,
  formHtml,
  formatFormInput,
  hasFormNote,
  messageBody,
  normalizeMessage,
  openThreads,
  orderedThreads,
  REVIEW_REQUEST,
  sanitizeText,
  type BoardState,
  type ConversationSize,
  type Message,
  type Thread,
  type ThreadSort,
} from "./state";
import { composerAutocomplete, DEFAULT_COMPOSER_SETTINGS, type ComposerSettings } from "./composer";
import { DEFAULT_PANE_LAYOUT, type PaneLayout } from "./settings";
import { DEFAULT_STYLE_SETTINGS, type StyleSettings } from "./style";
import { blendHex, brandWord, gradientWord, scrollbarPaints, sessionAccentStops, type SessionAccentStops } from "./brand";
import {
  DEFAULT_STATUS_SETTINGS,
  inlineContextText,
  statusGitText,
  statusPathText,
  statusSeparator,
  statusSessionNameText,
  statusStripLine,
  streamStatusText,
  stripBodyRoom,
  type BoardStatusFacts,
  type StatusSettings,
  type StyleFn,
} from "./status";
import type { StreamSnapshot } from "./stream";

export type { StyleFn };

export type PaneFocus = "threads" | "conversation" | "input" | "form";
export type BoardViewResult = { kind: "close" };

/** Cells the frame's `─ ` prefix and ` ─` suffix take from the top border's inner width (corners excluded). */
const TOP_RUN_INSET = 4;

/** Rule cell after the mid junction: pane edge `dividerCol + 2`, indicator `dividerCol + 3`. */
const TOP_RIGHT_INSET = 1;

/** Single source for the top-run cells: frame chrome out of the total width. */
function topRunWidth(frameWidth: number): number {
  return Math.max(0, Math.max(3, frameWidth) - 2 - TOP_RUN_INSET);
}

const REVIEW_ACTION = "ctrl-r review & close";
const NEW_ACTION = "ctrl-n new";
const PLAN_ACTION = "ctrl-p plan";
const UPDATE_ACTION = "ctrl-u request update";
const COMPACTING_NOTICE = "compacting…";
/** The notice row for a reply typed while an ask form is open; the instruction itself stays out of the body. */
const FORM_OPEN_ROW = "typed while the form is open";
/** Shown when a selected mirror has no live feed left; never the director's blocks. */
const EMPTY_STREAM: StreamSnapshot = { blocks: [], active: false, updatedAt: undefined };

export interface BoardViewHost {
  readonly terminal: { readonly rows: number; readonly columns: number };
  requestRender(): void;
}

export interface BoardViewDeps {
  host: BoardViewHost;
  theme: Theme;
  board(): BoardState;
  /** Settled spend accrued for a thread, as the card title shows it; absent draws no cost segment. */
  threadCost?: (id: string) => number | undefined;
  /** Milliseconds until a thread's next nudge; an armed thread draws `mm:ss` on its card. */
  updateCountdown?: (threadId: string) => number | undefined;
  /** Ask the selected thread for a status update; the extension owns the aside and ignores unknown ids. */
  requestUpdate?: (threadId: string) => void;
  /** A selected IRC mirror's own facts for the model and context segments; undefined keeps the session's. */
  factsForThread?: (threadId: string) => BoardStatusFacts | undefined;
  /** Runtime-only IRC threads mirroring running subagents (never session entries). */
  ircThreads?: () => readonly Thread[];
  /** A mirror's own worker stream for the Stream pane; undefined once the mirror is gone. */
  ircStream?: (id: string) => StreamSnapshot | undefined;
  /** Initial thread order; `ctrl-s` flips it for this board session. */
  threadSort?: ThreadSort;
  drafts(): ReadonlyMap<string, string>;
  stream(): StreamSnapshot;
  saveDraft(threadId: string, text: string): void;
  sendReply(threadId: string, text: string): Promise<{ ok: true } | { ok: false; error: string }>;
  sendIrcSteer?(threadId: string, text: string): { ok: true } | { ok: false; error: string };
  sendForm(threadId: string, data: Record<string, unknown>): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Held operator input: oversight items and every other item, disjoint counts. */
  queueCounts?: () => { oversight: number; queued: number };
  /** Ship the newest held item now (the composer's second Enter). */
  flushQueue?: () => void;
  createThread?: (title: string) => { ok: true; id: string } | { ok: false; error: string };
  createPlanThread?: (title: string) => { ok: true; id: string } | { ok: false; error: string };
  cwd: string;
  composer?: ComposerSettings;
  layout?: PaneLayout;
  status?: () => BoardStatusFacts;
  statusSettings?: StatusSettings;
  style?: StyleSettings;
  done(result: BoardViewResult): void;
  initialThreadId?: string;
  initialFocus?: PaneFocus;
  saveDelayMs?: number;
  markdownTheme?: MarkdownTheme;
  editorTheme?: EditorTheme;
  onConversationSizeChange?: (size: ConversationSize) => void;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** `mm:ss` until a deadline, ceiling to whole seconds and capped at 99:59. */
function nextUpdateLabel(ms: number): string {
  const seconds = Math.min(99 * 60 + 59, Math.max(0, Math.ceil(ms / 1000)));
  return `${pad2(Math.floor(seconds / 60))}:${pad2(seconds % 60)}`;
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function plainText(line: string): string {
  // The hardware-cursor marker is zero cells but not zero characters; column math needs it gone.
  return line.replaceAll(CURSOR_MARKER, "").replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
}

/** Replace `texts.length` cells at once: one segment extraction instead of one per cell. */
function replaceCells(line: string, start: number, texts: readonly string[]): string {
  const count = texts.length;
  if (count === 0) return line;
  const width = visibleWidth(line);
  if (start < 0 || start >= width) return line;
  const end = Math.min(width, start + count);
  const { before, after } = extractSegments(line, start, end, width - end, true);
  const body = texts.join("");
  return after === "" ? `${before}${body}` : `${before}${body}\x1b[0m${after}`;
}

/** Replace one cell; `extractSegments` keeps the tail's own style state, and a full reset stops the
 * replaced cell's style from tinting the rest of the row. */
function replaceCell(line: string, col: number, text: string): string {
  return replaceCells(line, col, [text]);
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
  return message.label ?? (message.author === "director" ? "Director" : "Operator");
}

/** A notice marks the session or an operator gesture; the legacy label keeps old rows rendering as notices. */
function isNotice(message: Message): boolean {
  return message.notice !== undefined || message.label === COMPACTION_LABEL;
}

/** `───── ⓘ text ─────`, or the bare truncated label when the pane is too narrow to frame it. */
function noticeRow(
  text: string,
  width: number,
  style: StyleFn,
  glyph: string,
  rule: string,
  tone: ThemeColor = "muted",
): string {
  const inner = Math.max(1, width - 2);
  const cell = visibleWidth(rule) === 1 ? rule : "-";
  const label = ` ${glyph} ${text} `;
  const remaining = inner - visibleWidth(label);
  if (remaining < 4) return `  ${style(tone, truncateToWidth(`${glyph} ${text}`, inner, Ellipsis.Unicode))}`;
  const left = Math.floor(remaining / 2);
  return `  ${style("dim", cell.repeat(left))}${style(tone, label)}${style("dim", cell.repeat(remaining - left))}`;
}

export function summaryText(thread: Thread): string {
  const message = thread.messages.at(-1);
  if (!message) return "starting…";
  if (isNotice(message)) return collapse(sanitizeText(messageBody(message)));
  const label = speakerLabel(message);
  if (message.author === "operator" && message.data && Object.keys(message.data).length > 0) {
    const answers = Object.entries(message.data)
      .map(([key, value]) => `${collapse(sanitizeText(key))}: ${formatValue(value)}`)
      .join(", ");
    return `${label}: answers: ${answers}`;
  }
  const body = collapse(sanitizeText(messageBody(message)));
  const form = formHtml(message) ? " [form]" : "";
  return `${label}: ${body || "[form]"}${body ? form : ""}`;
}

/** A mirror's subject cap: its LLM title never crowds out the fixed name and flavor segments. */
const IRC_SUBJECT_MAX = 32;

/** Kind word on the card's first line; a plan's stage lives on its status row, never here. */
export function threadKindLabel(thread: Thread): string {
  if (thread.kind === "plan") return "PLAN";
  if (thread.kind === "irc") return "IRC";
  if (thread.kind === "oversight") return "OVERSIGHT";
  return "TOPIC";
}

/** Per-kind type token color: TOPIC is the host's custom-message purple, never the IRC green. */
export function threadKindColor(thread: Thread): ThemeColor {
  if (thread.kind === "plan") return "accent";
  if (thread.kind === "irc") return "success";
  if (thread.kind === "oversight") return "warning";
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
export function threadTitleParts(thread: Thread, cost = "", countdown = ""): ThreadTitleParts {
  let session = "";
  let flavor = "";
  if (thread.kind === "irc") {
    const name = collapse(sanitizeText(thread.agentName ?? ""));
    const label = collapse(sanitizeText(thread.agentType ?? ""));
    session = name === "" ? label : name;
    // The definition label rides beside the session name; identical or absent draws once.
    if (name !== "" && label !== "" && label !== name) flavor = label;
  }
  const title = collapse(sanitizeText(thread.title));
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
export function threadTitle(thread: Thread, cost = "", countdown = ""): string {
  const { id, countdown: wait, cost: spend, type, session, flavor, subject } = threadTitleParts(
    thread,
    cost,
    countdown,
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
  const text = formatBillingSummary(
    { cost: rounded, usingSubscription: false, premiumRequests: 0, fractionDigits: 2 },
    theme,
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
  if (theme === undefined || typeof theme.getColorHex !== "function" || typeof theme.getColorMode !== "function") {
    return style("success", text);
  }
  try {
    const lifted = blendHex(theme.getColorHex("success"), "#ffffff", MONEY_LIFT);
    if (lifted === undefined) return style("success", text);
    return `${colorToAnsi(lifted, theme.getColorMode())}${text}${FG_RESET}`;
  } catch {
    return style("success", text);
  }
}

/**
 * The card's fourth row: a live director/worker activity line (shimmered) or a static word
 * (`idle`, a plan stage, the side a thread waits on).
 */
export interface ThreadStatus {
  text: string;
  live: boolean;
}

/**
 * What a thread's fourth row says, with no model calls: the Oversight card and an IRC mirror show
 * their own owner's activity (or `idle`), a plan card its stage, and a topic card who it waits on.
 */
export function threadStatus(thread: Thread, activity: string | undefined): ThreadStatus {
  if (thread.kind === "oversight" || thread.kind === "irc") {
    const text = activity === undefined ? "" : collapse(sanitizeText(activity));
    return text === "" ? { text: "idle", live: false } : { text, live: true };
  }
  if (thread.kind === "plan") {
    const stage = thread.planStage ?? "drafting";
    const text = stage === "review" ? "waiting for you" : stage === "approved" ? "approved" : "drafting plan";
    return { text, live: false };
  }
  // The frame's await count reads the same predicate, so card and count cannot disagree.
  const waiting = awaitsOperator(thread) ? "waiting for you" : "waiting for agent";
  return { text: waiting, live: false };
}

/** One status row: the template's one-space indent, clipped to the card, never wrapped. */
function statusRowLine(
  status: ThreadStatus,
  width: number,
  style: StyleFn,
  paintLive?: (text: string) => string,
  gutter?: string,
  staticPaint: ThemeColor = "muted",
): string {
  const room = gutter === undefined ? width - 1 : width - 2;
  const text = truncateToWidth(collapse(status.text), Math.max(1, room));
  const painted = status.live && paintLive !== undefined ? paintLive(text) : style(staticPaint, text);
  return truncateToWidth(`${gutter ?? " "}${gutter === undefined ? "" : " "}${painted}`, Math.max(1, width));
}

/**
 * Four rows per card when a status is supplied (title, two summary rows, status), else three.
 *
 * The title line is the template `marker [id] countdown spend TYPE session flavor subject`
 * with one space between segments and no dot glyphs. Only the subject shortens: it fills the cells
 * left after the whole segments and the stamp, ellipsizes to one visible character, then vanishes.
 * When even the fixed prefix plus stamp cannot fit, whole segments drop in order: the countdown, the
 * spend, the flavor, the session name, the type token, then the id. The right-aligned stamp always
 * survives, so the card never renders a partial segment or glyph.
 */
export function cardLines(
  thread: Thread,
  selected: boolean,
  width: number,
  style: StyleFn,
  now: number,
  cost = "",
  countdown = "",
  status?: ThreadStatus,
  paintLive?: (text: string) => string,
  theme?: Theme,
  focused = true,
): string[] {
  const safeWidth = Math.max(1, width);
  const time = stamp(thread.messages.at(-1)?.at ?? thread.createdAt, now);
  const paint = selected && focused ? "accent" : "muted";
  const gutter = selected ? style(paint, "▌") : undefined;
  const markerText = selected ? "▌ " : "  ";
  const parts = threadTitleParts(thread, cost, countdown);
  const markerStyle = paint;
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
    return list.length === 0 ? markerText : `${markerText}${list.join(" ")}`;
  };
  const fits = (subject: string): boolean => visibleWidth(headFor(subject)) + 1 + timeWidth <= safeWidth;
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
      const room = safeWidth - timeWidth - 1 - visibleWidth(headFor("")) - separator;
      if (room >= 1) subject = truncateToWidth(parts.subject, room);
    }
  }
  const head = headFor(subject);
  const gap = safeWidth - visibleWidth(head) - timeWidth;
  const styled = [
    style(markerStyle, markerText),
    ...(idPart === "" ? [] : [style("muted", idPart)]),
    ...(waitPart === "" ? [] : [style("muted", waitPart)]),
    ...(spendPart === "" ? [] : [spendPaint(theme, style, spendPart)]),
    ...(typePart === "" ? [] : [style(threadKindColor(thread), typePart)]),
    ...(sessionPart === "" ? [] : [style("statusLineModel", sessionPart)]),
    ...(flavorPart === "" ? [] : [style("dim", flavorPart)]),
    ...(subject === "" ? [] : [style(selected ? "text" : "muted", subject)]),
  ];
  const first =
    gap >= 1
      ? `${styled.slice(0, 1).join("")}${styled.slice(1).join(" ")}${style("muted", `${" ".repeat(gap)}${time}`)}`
      : truncateToWidth(`${head} ${time}`, safeWidth);
  const bodyWidth = Math.max(1, safeWidth - (selected ? 2 : 1));
  const wrapped = wrapTextWithAnsi(summaryText(thread), bodyWidth);
  const body = wrapped.slice(0, 2);
  if (wrapped.length > 2 && body.length === 2) {
    body[1] = truncateToWidth(`${body[1]}…`, bodyWidth);
  }
  const rows = [
    first,
    selected ? `${gutter}${style("text", ` ${body[0] ?? ""}`)}` : style("muted", ` ${body[0] ?? ""}`),
    selected ? `${gutter}${style("text", ` ${body[1] ?? ""}`)}` : style("muted", ` ${body[1] ?? ""}`),
  ];
  if (status !== undefined)
    rows.push(statusRowLine(status, safeWidth, style, paintLive, gutter, selected ? "text" : "muted"));
  return rows;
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

/** Fixed speaker palettes: warm light gold to deep gold, sky blue to deep blue. */
const DIRECTOR_GOLD = { from: "#ffd75e", to: "#c9962b" };
const OPERATOR_BLUE = { from: "#8fd3ff", to: "#2f6fd0" };

/** Director and Operator names fade fixed palettes; worker names hash quietly. */
function speakerPaint(label: string, style: StyleFn, theme?: Theme): string {
  if (label === "Director")
    return gradientWord(theme, label, "accent", "border", DIRECTOR_GOLD) ?? tokenLabel("accent", label, style);
  if (label === "Operator")
    return (
      gradientWord(theme, label, "customMessageLabel", "accent", OPERATOR_BLUE) ??
      tokenLabel("userMessageText", label, style)
    );
  if (theme === undefined) return accentLabel(label, style);
  try {
    const ansi = getSessionAccentAnsi(getSessionAccentHex(label, theme.sessionAccentInputs));
    if (ansi !== undefined) return `${ansi}${label}\x1b[39m`;
  } catch {
    // A partial or throwing theme (or an unsupported hex) keeps the old accent label.
  }
  return accentLabel(label, style);
}

export function conversationLines(
  thread: Thread,
  width: number,
  style: StyleFn,
  markdownTheme: MarkdownTheme,
  marks: Map<string, Markdown>,
  now: number,
  theme?: Theme,
): string[] {
  const lines: string[] = [];
  const bodyWidth = Math.max(1, width - 2);
  const start = turnStart(thread);
  const messages = thread.messages.slice(start);
  const glyph = theme?.symbol("status.info") || "·";
  const rule = theme?.symbol("boxRound.horizontal") || "─";
  messages.forEach((message, offset) => {
    const index = start + offset;
    if (isNotice(message)) {
      const body = messageBody(message);
      const note = hasFormNote(message);
      if (body) lines.push(noticeRow(body, width, style, glyph, rule));
      if (note) lines.push(noticeRow(FORM_OPEN_ROW, width, style, glyph, rule));
      if ((body || note) && index < thread.messages.length - 1) lines.push("");
      return;
    }
    const answered = message.author === "operator" && message.data && Object.keys(message.data).length > 0;
    const body = messageBody(message);
    const form = message.author === "director" && formHtml(message) !== undefined;
    const note = hasFormNote(message);
    // A message left with nothing drawable (bare markup, a stripped form) draws no header at all.
    if (!answered && !body && !form && !note) return;
    const name = speakerLabel(message);
    const label = truncateToWidth(name, 32);
    lines.push(`${speakerPaint(label, style, theme)}${style("muted", ` · ${stamp(message.at, now)}`)}`);
    if (answered) {
      lines.push(style("muted", "  answers:"));
      for (const [key, value] of Object.entries(message.data!)) {
        const text = replaceTabs(`${collapse(sanitizeText(key))}: ${formatValue(value)}`);
        for (const wrapped of wrapTextWithAnsi(text, Math.max(1, width - 4))) lines.push(`    ${wrapped}`);
      }
    } else if (body) {
      const mark = `${thread.id}:${index}`;
      let markdown = marks.get(mark);
      if (!markdown) {
        markdown = new Markdown(sanitizeText(body), 0, 0, markdownTheme);
        marks.set(mark, markdown);
      }
      for (const line of markdown.render(bodyWidth)) lines.push(`  ${line}`);
    }
    if (form) lines.push(style("muted", "  [form]"));
    if (note) lines.push(noticeRow(FORM_OPEN_ROW, width, style, glyph, rule));
    if (index < thread.messages.length - 1) lines.push("");
  });
  return lines;
}

function streamLines(
  snapshot: StreamSnapshot,
  width: number,
  style: StyleFn,
  markdownTheme: MarkdownTheme,
  marks: Map<number, Markdown>,
  theme: Theme,
): string[] {
  const lines: string[] = [];
  if (snapshot.blocks.length === 0) {
    if (!snapshot.turn) lines.push(style("muted", " no output yet"));
    else lines.push(style("muted", snapshot.turn));
    return lines;
  }
  const thinkingStyle: DefaultTextStyle = { color: text => style("thinkingText", text), italic: true };
  const proseStyle: DefaultTextStyle | undefined =
    typeof theme.hasColor === "function" && theme.hasColor("assistantMessageText")
      ? { color: text => style("assistantMessageText", text), proseFg: true }
      : undefined;
  const live = new Set<number>();
  for (const block of snapshot.blocks) {
    live.add(block.id);
    // One condensed row per tool call; truncating here keeps the pane from wrapping it.
    if (block.kind === "tool") {
      lines.push(truncateToWidth(style("dim", `▸ ${block.text}`), Math.max(1, width)));
      continue;
    }
    if (block.kind === "thinking") lines.push(style("thinkingText", " · thinking"));
    let markdown = marks.get(block.id);
    if (!markdown) {
      markdown = new Markdown(
        block.text,
        0,
        0,
        markdownTheme,
        block.kind === "thinking" ? thinkingStyle : proseStyle,
      );
      marks.set(block.id, markdown);
    } else {
      markdown.setText(block.text);
    }
    for (const line of markdown.render(Math.max(1, width))) lines.push(line);
    lines.push("");
  }
  for (const id of [...marks.keys()]) if (!live.has(id)) marks.delete(id);
  if (snapshot.turn) lines.push("", style("muted", snapshot.turn));
  // A one-row viewport must show the newest content row, not the block spacer above it.
  while (lines.at(-1) === "") lines.pop();
  return lines;
}

interface PaneOptions {
  body: (width: number, height: number) => readonly string[];
  onMouse?: (event: SgrMouseEvent, line: number, col: number) => boolean;
}

/** Exact-height pane: the body, then one blank row above the pane's bottom edge. */
class Pane implements Component, HeightConstrainedComponent, MouseRoutable {
  #height = 1;

  constructor(private readonly options: PaneOptions) {}

  setHeight(height: number | undefined): void {
    if (height === undefined) return;
    this.#height = Math.max(0, Math.floor(height));
  }

  render(width: number): readonly string[] {
    const safeWidth = Math.max(1, width);
    const height = this.#height;
    if (height <= 0) return [];
    const lines: string[] = [];
    // shortcut: panes under 2 content rows drop the bottom padding, their content row wins.
    const pad = height >= 2 ? 1 : 0;
    const bodyHeight = Math.max(0, height - pad);
    const body = bodyHeight > 0 ? this.options.body(safeWidth, bodyHeight) : [];
    // Soft-wrap body rows, then clip to the fixed pane height so wrapping never resizes the board.
    const wrapped: string[] = [];
    for (const line of body) wrapped.push(...wrapTextWithAnsi(replaceTabs(line), safeWidth));
    for (let line = 0; line < bodyHeight; line++) {
      // Host rows end in a full reset; a board row concatenates panes, so each body row closes its own SGR.
      const row = wrapped[line] ?? "";
      lines.push(row.includes("\x1b[") ? `${row}\x1b[0m` : row);
    }
    if (pad > 0) lines.push("");
    return lines;
  }

  routeMouse(event: SgrMouseEvent, line: number, col: number): void {
    this.options.onMouse?.(event, line, col);
  }
}

/** What a rendered form row draws: an option/Other row, a field value row, or the Submit row. */
function formRowKind(line: string): { kind: "option" | "bar" | "submit"; text: string } | undefined {
  const host = activeTheme;
  const inner = plainText(line).slice(2);
  const body = inner.slice(inner.startsWith(host.nav.cursor) ? visibleWidth(host.nav.cursor) : 0).trimStart();
  if (body.startsWith("Submit")) return { kind: "submit", text: "" };
  if (inner.startsWith(`  ${host.boxRound.vertical}`)) return { kind: "bar", text: "" };
  const markers = [host.radio.selected, host.radio.unselected, host.checkbox.checked, host.checkbox.unchecked];
  const marker = markers.find(glyph => body.startsWith(glyph));
  if (marker === undefined) return undefined;
  return { kind: "option", text: body.slice(visibleWidth(marker)).trim() };
}

/** Labels match when one is the other or its truncated head; rows clip wide labels with `…`. */
function labelMatches(row: string, label: string): boolean {
  const shown = row.replace(/…$/, "").trim();
  const wanted = collapse(label);
  return shown !== "" && wanted !== "" && (wanted.startsWith(shown) || shown.startsWith(wanted));
}

/**
 * Row → the event the dialog's own native surface would send for the control drawn there. Walks the
 * rendered rows against the parsed form in order; a page that starts mid-form re-anchors on labels.
 */
function formRowActions(lines: readonly string[], spec: HtmlForm): Map<number, NativeUiEvent> {
  const actions = new Map<number, NativeUiEvent>();
  const pick = (field: number, option: number, multi: boolean): NativeUiEvent => ({
    type: multi ? "select" : "activate",
    key: `f${field}`,
    item: `o${option}`,
  });
  let field = 0;
  let option = 0;
  let other = false;
  let barField: number | undefined;
  const leaveBar = (): void => {
    if (barField === undefined) return;
    field = barField + 1;
    option = 0;
    other = false;
    barField = undefined;
  };
  for (const [row, line] of lines.entries()) {
    const kind = formRowKind(line);
    if (kind === undefined) {
      // A label or error row between two bar runs ends the first field's rows.
      leaveBar();
      continue;
    }
    if (kind.kind === "bar") {
      if (barField === undefined) {
        while (field < spec.fields.length && formRowKindIsChoiceRow(spec.fields[field]!)) field += 1;
        if (field >= spec.fields.length) continue;
        barField = field;
        actions.set(row, { type: "action", key: "", act: `open:${field}`, mods: [] });
      } else {
        actions.set(row, actions.get(barField)!);
      }
      continue;
    }
    leaveBar();
    if (kind.kind === "submit") {
      actions.set(row, { type: "action", key: "", act: "submit", mods: [] });
      continue;
    }
    while (field < spec.fields.length) {
      const candidate = spec.fields[field]!;
      if (!formRowKindIsChoiceRow(candidate)) {
        field += 1;
        option = 0;
        other = false;
        continue;
      }
      if (other) {
        // The Other row is the field's last row, so a non-Other row means the page skipped it.
        if (kind.text.startsWith("Other")) {
          actions.set(row, { type: "activate", key: `f${field}`, item: "other" });
          field += 1;
          option = 0;
          other = false;
        }
        break;
      }
      if (option >= candidate.options.length) {
        field += 1;
        option = 0;
        continue;
      }
      const choice = candidate.options[option]!;
      if (!labelMatches(kind.text, choice.label.map(span => span.text).join(""))) {
        // The page may start further down this field's options.
        option += 1;
        continue;
      }
      if (!choice.disabled) actions.set(row, pick(field, option, candidate.multi));
      option += 1;
      if (option === candidate.options.length) {
        if (candidate.other) other = true;
        else {
          field += 1;
          option = 0;
        }
      }
      break;
    }
  }
  return actions;
}

/** A choice field that draws option rows rather than a one-row dropdown. */
function formRowKindIsChoiceRow(field: FormField): field is ChoiceField {
  return field.kind === "choice" && !(field.select && !field.multi);
}

/**
 * Host-private shape of `HtmlFormDialog`'s body cap (pi-tui 19.0.1): 70% of the terminal rows it is
 * told, less two chrome rows, and never more than `rows - 8` (the composer/status reservation).
 * `#formTerminalRows` inverts both clamps; the form-pane tests fail if the host changes either.
 */
const FORM_DIALOG_HEIGHT_RATIO = 0.7;
const FORM_DIALOG_RESERVED_ROWS = 8;

/** One-row labelled rule above pane. */
class StatusStrip implements Component {
  constructor(private readonly line: (width: number) => string) {}

  render(width: number): readonly string[] {
    return [this.line(Math.max(1, width))];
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

/** One-cell border around the fullscreen board; the border rows carry status and footer. */
class BoardFrame implements Component, HeightConstrainedComponent, MouseRoutable {
  #height = 1;

  constructor(
    private readonly content: Component &
      MouseRoutable & {
        setHeight?: (height: number | undefined) => void;
        invalidate?: () => void;
        dispose?: () => void;
      },
    private readonly top: (width: number) => string,
    private readonly bottom: (width: number) => string,
    private readonly glyphs: () => FrameGlyphs,
    private readonly style: StyleFn,
  ) {}

  setHeight(height: number | undefined): void {
    if (height === undefined) return;
    this.#height = Math.max(2, Math.floor(height));
    this.content.setHeight?.(this.#height - 2);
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
    const body = this.content.render(inner);
    for (let row = 0; row < this.#height - 2; row += 1) {
      const line = truncateToWidth(body[row] ?? "", inner);
      const pad = " ".repeat(Math.max(0, inner - visibleWidth(line)));
      lines.push(
        `${this.style("borderMuted", glyphs.vertical)}${line}${pad}${this.style("borderMuted", glyphs.vertical)}`,
      );
    }
    // The footer owns its two chrome cells; only a shortfall is padded here.
    const bottomText = truncateToWidth(this.bottom(inner), inner);
    lines.push(
      this.style(
        "borderMuted",
        `${glyphs.bottomLeft}${bottomText}${glyphs.horizontal.repeat(Math.max(0, inner - visibleWidth(bottomText)))}${glyphs.bottomRight}`,
      ),
    );
    return lines;
  }

  routeMouse(event: SgrMouseEvent, line: number, col: number): void {
    if (line <= 0 || line >= this.#height - 1 || col <= 0) return;
    this.content.routeMouse(event, line - 1, col - 1);
  }

  invalidate(): void {
    this.content.invalidate?.();
  }

  dispose(): void {
    this.content.dispose?.();
  }
}

/** Fullscreen four-pane board: threads, stream, conversation, input. */
export class BoardView implements Component {
  /** Set by TUI focus changes; the board routes focus internally. */
  focused = false;

  readonly #deps: BoardViewDeps;
  readonly #style: StyleFn;
  readonly #saveDelayMs: number;
  readonly #markdownTheme: MarkdownTheme;
  readonly #settings: ComposerSettings;
  readonly #editor: CustomEditor;
  readonly #titleEditor: CustomEditor;
  readonly #root: BoardFrame;
  readonly #threadsView: ScrollView;
  readonly #conversationView: ScrollView;
  readonly #streamView: ScrollView;
  readonly #right: Stack;
  readonly #left: Stack;
  readonly #split: SplitPane;
  readonly #statusSettings: StatusSettings;
  readonly #threadsPane: Pane;
  readonly #streamPane: Pane;
  readonly #leftStrip: StatusStrip;
  readonly #rightStrip: StatusStrip;
  readonly #conversationPane: Pane;
  readonly #inputPane: Pane;
  #leftRatio: number;
  #threadsRatio: number;
  #conversationRatio: number;
  #drag: "columns" | "threads" | "conversation" | "cross" | undefined;
  #lastWidth = 0;
  #lastHeight = 0;
  /** Threads content width from the last render; the reveal runs before the next one. */
  #threadsWidth = 1;
  /** This render's session accent stops; absent leaves every gradient on today's tokens. */
  #accent: SessionAccentStops | undefined;

  #selected: string | undefined;
  #sort: ThreadSort;
  #focus: PaneFocus;
  #notice: { text: string; threadId: string | undefined } | undefined;
  #progress: string | undefined;
  get #busy(): boolean {
    return this.#progress !== undefined;
  }
  #titlePrompt: "topic" | "plan" | false = false;
  #titleError: string | undefined;
  #titleFocus: PaneFocus | undefined;
  #saveTimer: Timer | undefined;
  #dirtyText: string | undefined;
  #loadingDraft = false;
  #useTerminalCursor = false;
  #conversationHeight = 1;
  #conversationSize: ConversationSize | undefined;
  #pendingScroll: "bottom" | number | undefined;
  #conversationCache: { key: string; theme: Theme; epoch: number; lines: string[] } | undefined;
  /** The thread list, its counts and status facts for the frame being rendered: all die with it. */
  #threadsCache: { list: Thread[]; board: number; awaiting: number } | undefined;
  #statusCache: BoardStatusFacts | undefined;
  #marks = new Map<string, Markdown>();
  #streamMarks = new Map<number, Markdown>();
  #streamSource = "";
  #form: HtmlFormDialog | undefined;
  #formThreadId: string | undefined;
  #formMessage: Message | undefined;
  /** The parsed form the dialog draws, so a click can name the control it hit. */
  #formSpec: HtmlForm | undefined;
  #formVisible = false;
  /** Lines the form rendered last, so a click can map its row to a focus stop. */
  #formLines: readonly string[] = [];
  /** Host key hints drawn under the panel (pi-tui 19.x); empty when the panel carries its own footer. */
  #formHintLines: readonly string[] = [];
  #autoFocusForm = false;
  #formBodyHeight = 0;

  constructor(deps: BoardViewDeps) {
    this.#deps = deps;
    this.#style = (color, text) => deps.theme.fg(color, text);
    this.#saveDelayMs = Math.max(0, Math.floor(deps.saveDelayMs ?? 800));
    this.#sort = deps.threadSort ?? "created";
    this.#markdownTheme = deps.markdownTheme ?? getMarkdownTheme();
    this.#settings = deps.composer ?? DEFAULT_COMPOSER_SETTINGS;
    this.#statusSettings = deps.statusSettings ?? DEFAULT_STATUS_SETTINGS;
    const layout = deps.layout ?? DEFAULT_PANE_LAYOUT;
    const ratio = (value: number): number => Math.max(0.2, Math.min(0.8, value / 100));
    this.#leftRatio = ratio(layout.leftColumnPercent);
    this.#threadsRatio = ratio(layout.threadsPercent);
    this.#conversationRatio = ratio(layout.conversationPercent);
    this.#selected = deps.initialThreadId;
    this.#focus = deps.initialFocus ?? "threads";
    const editorTheme = deps.editorTheme ?? getEditorTheme();
    this.#editor = new CustomEditor(editorTheme);
    this.#editor.setBorderVisible(false);
    this.#editor.setPromptGutter(undefined);
    this.#editor.setPaddingX(0);
    this.#editor.setAutocompleteMaxVisible(this.#settings.autocompleteMaxVisible);
    this.#editor.setSpellingFeatures(this.#settings.spelling);
    this.#editor.setImeSafeCursorLayout(this.#settings.imeSafeCursor);
    this.#editor.setVimMode(this.#settings.vimMode);
    this.#editor.setAutocompleteProvider(composerAutocomplete(this.#settings, deps.cwd));
    this.#editor.magicKeywordsEnabled = () => this.#settings.magicKeywords.length > 0;
    setMagicKeywords(this.#settings.magicKeywords);
    this.#editor.onLargePaste = text => {
      this.#editor.insertTextAttachment(text);
      return true;
    };
    this.#editor.onVimModeChange = () => {
      this.#deps.host.requestRender();
    };
    this.#editor.placeholder = () =>
      this.#queuedTotal() > 0
        ? "press enter again to send your last as a nudge/steer"
        : this.#readOnly()
          ? "Steer this worker (via the director)"
          : "Reply to this thread";
    this.#editor.focused = this.#focus === "input";
    this.#editor.onSubmit = text => {
      this.#editor.clearDraft(text);
      // A plain Enter over an empty buffer is the second Enter: ship the newest held item.
      if (text === "" && this.#queuedTotal() > 0) {
        this.#deps.flushQueue?.();
        this.#deps.host.requestRender();
        return;
      }
      void this.#send(text);
    };
    this.#editor.onChange = () => {
      if (this.#loadingDraft) return;
      this.#dirtyText = this.#editor.getExpandedText();
      this.#scheduleDraftSave();
    };
    this.#loadText(this.#selected === undefined ? "" : (deps.drafts().get(this.#selected) ?? ""));
    this.#pendingScroll = "bottom";

    this.#titleEditor = new CustomEditor(editorTheme);
    this.#titleEditor.setBorderVisible(false);
    this.#titleEditor.setPromptGutter(undefined);
    this.#titleEditor.setPaddingX(0);
    this.#titleEditor.placeholder = () => "Thread title";
    this.#titleEditor.onSubmit = text => this.#submitTitle(text);

    // Resolved per render from the live theme, so a theme swap repaints the scrollbars.
    const scrollbarTheme = {
      track: (text: string) => scrollbarPaints(this.#deps.theme)?.track(text) ?? text,
      thumb: (text: string) => scrollbarPaints(this.#deps.theme)?.thumb(text) ?? text,
    };
    this.#threadsView = new ScrollView([], {
      height: 1,
      scrollbar: "auto",
      ellipsis: Ellipsis.Omit,
      theme: scrollbarTheme,
    });
    // Always-on scrollbar owns the gutter, keeping the Markdown width stable when content overflows.
    this.#conversationView = new ScrollView([], {
      height: 1,
      scrollbar: "always",
      anchor: "end",
      ellipsis: Ellipsis.Omit,
      theme: scrollbarTheme,
    });
    this.#streamView = new ScrollView([], {
      height: 1,
      scrollbar: "auto",
      followTail: true,
      ellipsis: Ellipsis.Omit,
      theme: scrollbarTheme,
    });

    this.#threadsPane = new Pane({
      body: (width, height) => this.#renderThreads(width, height),
      onMouse: (event, line) => this.#threadsMouse(event, line),
    });
    this.#streamPane = new Pane({
      body: (width, height) => {
        if (this.#titlePrompt) return this.#renderTitlePrompt(width);
        return this.#renderStream(width, height);
      },
      onMouse: event => this.#scrollMouse(this.#streamView, event),
    });
    this.#conversationPane = new Pane({
      body: (width, height) => this.#renderConversation(width, height),
      onMouse: event => this.#conversationMouse(event),
    });
    this.#inputPane = new Pane({
      body: (width, height) => {
        if (this.#formVisible && this.#form) {
          this.#formBodyHeight = height;
          this.#formHintLines = this.#formKeyHints(this.#form);
          // Forms use the software caret, so no marker may move the terminal cursor off it.
          const lines = this.#form.render(width).map(line => line.replaceAll(CURSOR_MARKER, ""));
          this.#formLines = this.#fillForm(lines, height, width);
          return this.#formLines;
        }
        const chips = this.#composerChipLines(width);
        this.#editor.setMaxHeight(Math.max(1, height - chips.length));
        // Prompt pip from the theme's nav cursor symbol: ❯ unicode, nerd chevron, > ascii.
        const prefix = this.#style("accent", `${this.#deps.theme.symbol("nav.cursor")} `);
        const lines = this.#editor.render(Math.max(1, width - visibleWidth(prefix)));
        let [first = "", ...rest] = lines;
        // An empty composer keeps its caret on the first text cell: the hardware marker sits
        // directly after the pip, and the software fallback draws a visible thin caret there.
        if (this.#focus === "input" && this.#editor.getText() === "" && !first.includes(CURSOR_MARKER)) {
          if (this.#useTerminalCursor) first = `${CURSOR_MARKER}${first}`;
          else if (!first.includes("\x1b[7m")) first = `${this.#style("muted", "▏")}${first}`;
        }
        return [...chips, `${prefix}${first}`, ...rest];
      },
      onMouse: (event, line, col) => {
        if (!event.leftClick) return false;
        if (this.#formVisible && this.#form) {
          this.#focus = "form";
          const form = this.#form as HtmlFormDialog & Partial<MouseRoutable>;
          if (form.routeMouse) form.routeMouse(event, line, col);
          else this.#formClick(line);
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
        this.#deps.host.requestRender();
        return true;
      },
    });

    this.#leftStrip = new StatusStrip(width => this.#streamStrip(width));
    this.#rightStrip = new StatusStrip(width => this.#inputStrip(width));
    this.#left = new Stack({ children: [] });
    this.#right = new Stack({ children: [] });
    this.#split = new SplitPane({
      left: this.#left,
      right: this.#right,
      leftSize: { ratio: this.#leftRatio, min: 24 },
      rightMinWidth: 24,
      divider: () => this.#style("borderMuted", this.#frameGlyphs().vertical),
    });
    this.#root = new BoardFrame(
      this.#split,
      width => this.#frameStatusLayout(width).text,
      width => this.#footerLayout(width).line,
      () => this.#frameGlyphs(),
      this.#style,
    );
    this.#applyLayout();
  }

  /** Frame glyphs from the resolved theme, read per render so a symbol-preset swap repaints the border. */
  #frameGlyphs(): FrameGlyphs {
    const symbol = (key: Parameters<Theme["symbol"]>[0]): string => this.#deps.theme.symbol(key);
    return {
      topLeft: symbol("boxRound.topLeft"),
      topRight: symbol("boxRound.topRight"),
      bottomLeft: symbol("boxRound.bottomLeft"),
      bottomRight: symbol("boxRound.bottomRight"),
      horizontal: symbol("boxRound.horizontal"),
      vertical: symbol("boxRound.vertical"),
      teeDown: symbol("boxSharp.teeDown"),
      teeUp: symbol("boxSharp.teeUp"),
      teeLeft: symbol("boxSharp.teeLeft"),
      teeRight: symbol("boxSharp.teeRight"),
      cross: symbol("boxSharp.cross"),
    };
  }

  /** This render's session accent stops; the theme, name and opened status settings stay live. */
  #accentStops(): SessionAccentStops | undefined {
    return sessionAccentStops(this.#deps.theme, this.#status().sessionName, this.#statusSettings.sessionAccent);
  }

  /** The ramp's eight banded SGR strings for this render; rebuilt only when the stops or mode change. */
  #bandTable: { key: string; ansi: (string | undefined)[] } = { key: "", ansi: [] };

  /** A band with no ANSI string means an unblendable color there: the cell keeps its own paint. */
  #bandAnsi(
    stops: SessionAccentStops,
    mode: ColorMode,
    row: number,
    col: number,
    vertical: boolean,
    width: number,
    height: number,
  ): string | undefined {
    const t = vertical ? row / Math.max(1, height - 1) : col / Math.max(1, width - 1);
    const band = Math.min(7, Math.floor(t * 8));
    const key = `${stops.accent}|${stops.quiet}|${mode}`;
    if (this.#bandTable.key !== key) {
      const ansi: (string | undefined)[] = [];
      for (let step = 0; step <= 7; step += 1) {
        const hex = blendHex(stops.accent, stops.quiet, step / 7);
        ansi.push(hex === undefined ? undefined : colorToAnsi(hex, mode));
      }
      this.#bandTable = { key, ansi };
    }
    return this.#bandTable.ansi[band];
  }

  /** Repaint the frame's own rule cells from the accent ramp; text and the gauge keep their tokens. */
  #paintFrame(lines: string[], width: number, stops: SessionAccentStops | undefined): void {
    if (!stops) return;
    const theme = this.#deps.theme;
    let mode: ColorMode | undefined;
    if (typeof theme.getColorMode === "function") {
      try {
        mode = theme.getColorMode();
      } catch {
        mode = undefined;
      }
    }
    const flat = getSessionAccentAnsi(stops.accent);
    if (mode === undefined && flat === undefined) return;
    const glyphs = this.#frameGlyphs();
    const rules = new Set([
      glyphs.horizontal,
      glyphs.vertical,
      glyphs.topLeft,
      glyphs.topRight,
      glyphs.bottomLeft,
      glyphs.bottomRight,
      glyphs.teeDown,
      glyphs.teeUp,
      glyphs.teeLeft,
      glyphs.teeRight,
      glyphs.cross,
    ]);
    // Only borderMuted rule cells repaint: the gauge's used run and remainder carry their own paints.
    const sentinel = "\u0000";
    const styledMuted = this.#style("borderMuted", sentinel);
    const muted = styledMuted.slice(0, Math.max(0, styledMuted.indexOf(sentinel)));
    const height = lines.length;
    for (let row = 0; row < height; row += 1) {
      const line = lines[row]!;
      let out = "";
      let col = 0;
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
      let at = 0;
      while (at < line.length) {
        const code = line.charCodeAt(at);
        // One SGR token skips straight to the next glyph: no token object per character.
        if (code === 0x1b && line.charCodeAt(at + 1) === 0x5b) {
          let end = at + 2;
          while (end < line.length && "0123456789;".includes(line[end]!)) end += 1;
          if (end < line.length && line[end] === "m") {
            const token = line.slice(at, end + 1);
            flush();
            out += token;
            sgr = token;
            at = end + 1;
            continue;
          }
        }
        const pair = code >= 0xd800 && code <= 0xdbff;
        const glyph = pair ? line.slice(at, at + 2) : line[at]!;
        at += pair ? 2 : 1;
        const cellsWide = pair || code >= 0x80 ? visibleWidth(glyph) : 1;
        // Corners sit after nested style resets, so they never carry the muted run's SGR.
        const corner =
          glyph === glyphs.topLeft ||
          glyph === glyphs.topRight ||
          glyph === glyphs.bottomLeft ||
          glyph === glyphs.bottomRight;
        const repaint = rules.has(glyph) && (corner || sgr === muted);
        if (repaint) {
          const ansi =
            mode === undefined
              ? flat
              : this.#bandAnsi(stops, mode, row, col, glyph === glyphs.vertical, width, height);
          if (ansi !== undefined) {
            if (paint === ansi && run === glyph) cells += 1;
            else {
              flush();
              paint = ansi;
              run = glyph;
              cells = 1;
            }
            col += cellsWide;
            continue;
          }
        }
        flush();
        out += glyph;
        col += cellsWide;
      }
      flush();
      lines[row] = out;
    }
  }

  #applyLayout(): void {
    this.#split.setLeftSize({ ratio: this.#leftRatio, min: 24 });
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

  get selectedThreadId(): string | undefined {
    return this.#selected;
  }

  get focus(): PaneFocus {
    return this.#focus;
  }

  /** Keep the composer and title editor on TUI's hardware-cursor preference; forms opt out. */
  setUseTerminalCursor(useTerminalCursor: boolean): void {
    this.#useTerminalCursor = useTerminalCursor;
    this.#editor.setUseTerminalCursor(useTerminalCursor);
    this.#titleEditor.setUseTerminalCursor(useTerminalCursor);
  }

  /** Markdown body width and visible row count of the last conversation render. */
  get conversationSize(): ConversationSize | undefined {
    return this.#conversationSize;
  }

  invalidate(): void {
    this.#deps.host.requestRender();
  }

  dispose(): void {
    this.#flushDraft();
    this.#cancelSave();
    this.#form?.dispose();
    this.#form = undefined;
    this.#titlePrompt = false;
    this.#titleError = undefined;
    this.#titleEditor.clearDraft();
    this.#titleEditor.setText("");
    this.#drag = undefined;
    // The registry is process-global and the host composer shares it.
    setMagicKeywords(DEFAULT_COMPOSER_SETTINGS.magicKeywords);
  }

  render(width: number): readonly string[] {
    // Both memos belong to one frame: a selection or board change inside a render refills them.
    this.#threadsCache = undefined;
    this.#statusCache = undefined;
    this.#resolveSelection();
    this.#syncForm();
    this.#applyLayout();
    this.#editor.focused = this.focused && this.#focus === "input" && !this.#titlePrompt;
    this.#titleEditor.focused = this.focused && this.#titlePrompt !== false;
    if (this.#form) this.#form.focused = this.focused && this.#focus === "form" && !this.#titlePrompt;
    this.#root.setHeight(Math.max(1, Math.floor(this.#deps.host.terminal.rows)));
    const safeWidth = Math.max(1, width);
    this.#lastWidth = safeWidth;
    this.#lastHeight = Math.max(1, Math.floor(this.#deps.host.terminal.rows));
    this.#accent = this.#accentStops();
    const lines = [...this.#root.render(safeWidth)];
    this.#paintFrame(lines, safeWidth, this.#accent);
    return this.#patchJunctions(lines, safeWidth);
  }

  handleInput(data: string): void {
    if (this.#titlePrompt) {
      if (matchesKey(data, "escape")) {
        this.#closeTitlePrompt();
        this.#deps.host.requestRender();
        return;
      }
      this.#titleEditor.handleInput(data);
      this.#deps.host.requestRender();
      return;
    }
    if (data.startsWith("\x1b[<")) {
      routeSgrMouseInput(data, event => {
        if (this.#dragMouse(event)) {
          this.#deps.host.requestRender();
          return true;
        }
        if (this.#sortClick(event)) return true;
        if (this.#reviewClick(event)) {
          this.#requestReview();
          return true;
        }
        this.#root.routeMouse(event, event.row, event.col);
        this.#deps.host.requestRender();
        return true;
      });
      return;
    }
    if (matchesKey(data, "ctrl+p")) {
      this.#openTitlePrompt("plan");
      return;
    }
    if (matchesKey(data, "ctrl+n")) {
      this.#openTitlePrompt("topic");
      return;
    }
    if (matchesKey(data, "ctrl+s") && this.#focus === "threads") {
      this.#toggleSort();
      return;
    }
    if (
      this.#focus === "input" &&
      matchesKey(data, "escape") &&
      (this.#editor.isShowingAutocomplete() || (this.#editor.vimEnabled && this.#editor.vimConsumesEscape()))
    ) {
      this.#editor.handleInput(data);
      this.#deps.host.requestRender();
      return;
    }
    if (matchesKey(data, "escape")) {
      if (this.#focus === "form") {
        this.#leaveForm();
        this.#deps.host.requestRender();
        return;
      }
      if (this.#focus === "input") {
        this.#focus = "threads";
        this.#deps.host.requestRender();
        return;
      }
      this.dispose();
      this.#deps.done({ kind: "close" });
      return;
    }
    if (matchesKey(data, "ctrl+f")) {
      this.#cueForm();
      return;
    }
    if (matchesKey(data, "ctrl+r")) {
      this.#requestReview();
      return;
    }
    if (matchesKey(data, "ctrl+u")) {
      const thread = this.#thread();
      if (thread && thread.kind !== "irc" && this.#deps.requestUpdate !== undefined) {
        this.#deps.requestUpdate(thread.id);
        return;
      }
    }
    if (matchesKey(data, "tab") || matchesKey(data, "shift+tab")) {
      if (this.#focus === "form") {
        this.#form?.handleInput(data);
        this.#deps.host.requestRender();
        return;
      }
      if (this.#focus === "input" && matchesKey(data, "tab") && this.#editor.getText().trim().length > 0) {
        this.#editor.handleInput(data);
        return;
      }
      const order = this.#focusOrder();
      const step = matchesKey(data, "shift+tab") ? -1 : 1;
      const at = order.indexOf(this.#focus);
      const next = order[(at + step + order.length) % order.length]!;
      this.#focus = next;
      if (next === "form") this.#formVisible = true;
      this.#deps.host.requestRender();
      return;
    }
    if (this.#focus === "form") {
      this.#form?.handleInput(data);
      this.#deps.host.requestRender();
      return;
    }
    if (this.#focus === "input") {
      this.#editor.handleInput(data);
      return;
    }
    if (matchesKey(data, "up") || data === "k") {
      this.#move(-1);
      return;
    }
    if (matchesKey(data, "down") || data === "j") {
      this.#move(1);
      return;
    }
    if (matchesKey(data, "pageUp")) {
      if (this.#focus === "threads") this.#threadsView.page(-1);
      else this.#conversationView.scroll(-this.#conversationHeight);
      this.#deps.host.requestRender();
      return;
    }
    if (matchesKey(data, "pageDown")) {
      if (this.#focus === "threads") this.#threadsView.page(1);
      else this.#conversationView.scroll(this.#conversationHeight);
      this.#deps.host.requestRender();
      return;
    }
    if (this.#focus === "threads" || this.#focus === "conversation") {
      const view = this.#focus === "threads" ? this.#threadsView : this.#conversationView;
      if (matchesKey(data, "home")) {
        view.scrollToTop();
        this.#deps.host.requestRender();
        return;
      }
      if (matchesKey(data, "end")) {
        view.scrollToBottom();
        this.#deps.host.requestRender();
        return;
      }
    }
    if (matchesKey(data, "enter")) {
      if (this.#selected) {
        this.#focus = this.#formVisible && this.#form ? "form" : "input";
        this.#deps.host.requestRender();
      }
      return;
    }
    if (this.#selected && /^[^\x00-\x1f\x7f]/.test(data) && !data.startsWith("\x1b")) {
      const form = this.#formVisible ? this.#form : undefined;
      this.#focus = form ? "form" : "input";
      if (form) form.handleInput(data);
      else this.#editor.handleInput(data);
      this.#deps.host.requestRender();
    }
  }

  #focusOrder(): PaneFocus[] {
    const order: PaneFocus[] = ["threads", "conversation", "input"];
    if (!this.#readOnly() && this.#form) order.push("form");
    return order;
  }

  #leaveForm(): void {
    this.#formVisible = false;
    this.#formLines = [];
    this.#focus = "input";
  }

  /**
   * The frame's thread list and the counts its borders show. Rebuilt once per render: callers ask
   * a dozen times (selection, panes, strips), and the extension's mirrors are not free to list.
   */
  #frameThreads(): { list: Thread[]; board: number; awaiting: number } {
    const cached = this.#threadsCache;
    if (cached !== undefined) return cached;
    const board = openThreads(this.#deps.board());
    const mirrors = this.#deps.ircThreads?.() ?? [];
    this.#threadsCache = {
      list: orderedThreads([...board, ...mirrors], this.#sort),
      board: board.length,
      awaiting: board.filter(awaitsOperator).length,
    };
    return this.#threadsCache;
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
    return this.#threads().find(thread => thread.id === this.#selected);
  }

  /**
   * IRC threads are a looking glass, not a board conversation: no reply answer, no form, and no
   * review action. Typing steers the worker through the director instead.
   */
  #readOnly(): boolean {
    return this.#thread()?.kind === "irc";
  }

  /** Held input the composer's second Enter can ship; self-heals when a wait drains the queue. */
  #queuedTotal(): number {
    const counts = this.#deps.queueCounts?.();
    return counts ? counts.oversight + counts.queued : 0;
  }

  /** Board threads only; IRC mirrors count as their own frame part. */
  #boardCount(): number {
    return this.#frameThreads().board;
  }

  #awaitCount(): number {
    return this.#frameThreads().awaiting;
  }

  #resolveSelection(): void {
    const threads = this.#threads();
    if (this.#selected !== undefined && threads.some(thread => thread.id === this.#selected)) return;
    this.#select(threads[0]?.id, false);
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
    if (id === this.#selected) {
      this.#revealSelection();
      if (requestRender) this.#deps.host.requestRender();
      return;
    }
    this.#flushDraft();
    this.#selected = id;
    this.#threadsCache = undefined;
    this.#marks.clear();
    this.#conversationCache = undefined;
    this.#notice = undefined;
    this.#autoFocusForm = false;
    this.#loadText(id === undefined ? "" : (this.#deps.drafts().get(id) ?? ""));
    // A new selection starts at its newest message; streamed updates never set this themselves.
    this.#pendingScroll = "bottom";
    this.#revealSelection();
    if (requestRender) this.#deps.host.requestRender();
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
    this.#loadingDraft = false;
    this.#dirtyText = undefined;
  }

  #scheduleDraftSave(): void {
    // Mirrors never persist drafts: their text is a steer note, not a board reply.
    if (this.#readOnly()) return;
    this.#cancelSave();
    if (this.#saveDelayMs <= 0) {
      this.#flushDraft();
      return;
    }
    this.#saveTimer = setTimeout(() => {
      this.#saveTimer = undefined;
      this.#flushDraft();
    }, this.#saveDelayMs);
  }

  #cancelSave(): void {
    if (this.#saveTimer !== undefined) {
      clearTimeout(this.#saveTimer);
      this.#saveTimer = undefined;
    }
  }

  #flushDraft(): void {
    this.#cancelSave();
    const text = this.#dirtyText;
    if (text === undefined) return;
    this.#dirtyText = undefined;
    if (this.#selected !== undefined && !this.#readOnly()) this.#deps.saveDraft(this.#selected, text);
  }

  async #send(text: string): Promise<void> {
    const threadId = this.#selected;
    if (threadId === undefined || this.#busy) return;
    const normalized = normalizeMessage(text);
    if (!normalized.ok) {
      this.#showNotice(normalized.error, threadId);
      this.#deps.host.requestRender();
      return;
    }
    if (this.#readOnly()) {
      this.#steer(threadId, normalized.text);
      return;
    }
    const thread = this.#thread();
    const body = thread && activeFormMessage(thread) ? formatFormInput(normalized.text) : normalized.text;
    const appended = normalizeMessage(body);
    if (!appended.ok) {
      this.#loadText(normalized.text);
      this.#deps.saveDraft(threadId, normalized.text);
      this.#showNotice(appended.error, threadId);
      this.#deps.host.requestRender();
      return;
    }
    this.#progress = "sending…";
    this.#notice = undefined;
    this.#deps.host.requestRender();
    const result = await this.#deps.sendReply(threadId, appended.text);
    this.#progress = undefined;
    if (result.ok) {
      this.#dirtyText = undefined;
      this.#cancelSave();
      this.#deps.saveDraft(threadId, "");
      this.#notice = undefined;
    } else {
      this.#loadText(normalized.text);
      this.#deps.saveDraft(threadId, normalized.text);
      this.#showNotice(result.error, threadId);
    }
    this.#deps.host.requestRender();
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
      this.#cancelSave();
      this.#notice = undefined;
    } else {
      this.#loadText(text);
      this.#showNotice(result.error, threadId);
    }
    this.#deps.host.requestRender();
  }

  #openTitlePrompt(mode: "topic" | "plan"): void {
    const create = mode === "plan" ? this.#deps.createPlanThread : this.#deps.createThread;
    if (this.#titlePrompt || !create) return;
    this.#titleFocus = this.#focus;
    this.#titlePrompt = mode;
    this.#autoFocusForm = false;
    this.#titleError = undefined;
    this.#titleEditor.clearDraft();
    this.#titleEditor.setText("");
    this.#deps.host.requestRender();
  }

  #closeTitlePrompt(): void {
    this.#titlePrompt = false;
    this.#titleError = undefined;
    this.#titleEditor.clearDraft();
    this.#titleEditor.setText("");
    if (this.#titleFocus !== undefined) this.#focus = this.#titleFocus;
    this.#titleFocus = undefined;
  }

  #submitTitle(text: string): void {
    if (this.#titlePrompt === false) return;
    const create = this.#titlePrompt === "plan" ? this.#deps.createPlanThread : this.#deps.createThread;
    if (!create) return;
    const result = create(text);
    if (!result.ok) {
      this.#titleError = result.error;
      this.#deps.host.requestRender();
      return;
    }
    this.#closeTitlePrompt();
    this.#select(result.id);
    this.#focus = "input";
    this.#notice = undefined;
    this.#deps.host.requestRender();
  }

  #renderTitlePrompt(width: number): readonly string[] {
    // The Stream pane has no title row, so the prompt names itself on its first line.
    const name = this.#style("accent", this.#titlePrompt === "plan" ? "New plan" : "New thread");
    const lines = [name, this.#style("muted", "Thread title:"), ...this.#titleEditor.render(width)];
    if (this.#titleError !== undefined) lines.push(this.#style("error", this.#titleError));
    lines.push(this.#style("muted", "Enter to create · Esc to cancel"));
    return lines;
  }

  /** Drop the dialog and its click map, hide the form, and hand focus back to the composer. */
  #dropForm(): void {
    this.#form?.dispose();
    this.#form = undefined;
    this.#formSpec = undefined;
    this.#formVisible = false;
    this.#formLines = [];
    this.#formHintLines = [];
    if (this.#focus === "form") this.#focus = "input";
  }

  /** Terminal rows to report so the dialog's own cap fills the pane body, leaving the hint row. */
  #formTerminalRows(bodyHeight: number): number {
    const body = Math.max(1, bodyHeight - this.#formHintLines.length);
    return Math.max(1, Math.ceil(body / FORM_DIALOG_HEIGHT_RATIO), body + FORM_DIALOG_RESERVED_ROWS);
  }

  /** The host's key-hint line, when it moved the panel footer out of `render()` (pi-tui 19.x). */
  #formKeyHints(form: HtmlFormDialog): readonly string[] {
    const hints = (form as HtmlFormDialog & { keyHints?: () => string }).keyHints;
    return typeof hints === "function" ? [hints.call(form)] : [];
  }

  /** Trailing panel rows that stay at the bottom: the bottom border, plus an in-panel divider and footer. */
  #formChrome(lines: readonly string[]): number {
    const glyphs = this.#frameGlyphs();
    const bottom = plainText(lines[lines.length - 1] ?? "");
    if (!bottom.startsWith(glyphs.bottomLeft)) return 0;
    const divider = plainText(lines[lines.length - 3] ?? "");
    return divider.startsWith(glyphs.teeRight) ? 3 : 1;
  }

  /** Blank body rows above the chrome, so a form shorter than the pane still fills the box it draws in. */
  #fillForm(lines: readonly string[], height: number, width: number): readonly string[] {
    const hints = this.#formHintLines.map(line => truncateToWidth(line, width, Ellipsis.Omit));
    const budget = Math.max(0, height - hints.length);
    // A one-row hidden form is not a box; a box that already reaches the budget keeps its rows.
    if (lines.length <= 4 || lines.length >= budget) {
      return lines.length + hints.length <= height ? [...lines, ...hints] : lines;
    }
    const chrome = this.#formChrome(lines);
    if (chrome === 0) return [...lines, ...hints].slice(0, height);
    const bar = this.#style("border", this.#frameGlyphs().vertical);
    const blank = `${bar}${" ".repeat(Math.max(0, width - 2))}${bar}`;
    const fill = Array.from({ length: budget - lines.length }, () => blank);
    return [...lines.slice(0, lines.length - chrome), ...fill, ...lines.slice(lines.length - chrome), ...hints];
  }

  #syncForm(): void {
    const thread = this.#thread();
    const message = thread && thread.kind !== "irc" ? activeFormMessage(thread) : undefined;
    if (!thread || !message) {
      this.#formThreadId = undefined;
      this.#formMessage = undefined;
      this.#autoFocusForm = false;
      this.#dropForm();
      return;
    }
    if (this.#form && this.#formThreadId === thread.id && this.#formMessage === message) return;
    // The replaced dialog goes now, but the operator's form focus stays for the new one.
    this.#form?.dispose();
    this.#form = undefined;
    this.#formSpec = undefined;
    this.#formThreadId = thread.id;
    this.#formMessage = message;
    this.#formLines = [];
    const html = formHtml(message);
    if (!html) {
      this.#autoFocusForm = false;
      this.#dropForm();
      return;
    }
    ensureThemeSync();
    const owner = this;
    const formHost = {
      terminal: {
        get rows() {
          // The dialog caps its body from the rows it is told; report the pane body through the
          // host-private mapping in #formTerminalRows, never the body itself.
          return owner.#formTerminalRows(owner.#formBodyHeight);
        },
      },
      requestRender: () => this.#deps.host.requestRender(),
    };
    let dialog: HtmlFormDialog;
    const parsed = parseHtmlForm(html);
    try {
      dialog = new HtmlFormDialog(parsed, {
        title: message.choice === "plan" ? "Plan review" : "Form",
        tui: formHost,
        onSubmit: data => {
          void this.#submitForm(data);
        },
        onCancel: () => {
          this.#leaveForm();
          this.#deps.host.requestRender();
        },
      });
    } catch {
      this.#dropForm();
      this.#notice = {
        text: "ViBoard: the agent sent a form that could not be read; ask it to resend the form.",
        threadId: thread.id,
      };
      return;
    }
    this.#form = dialog;
    this.#formSpec = parsed;
    this.#formVisible = true;
    // Forms stay on the software caret: their controls draw the cursor cell and the board
    // strips the markers, so the Other input line cannot lose its caret to the host cursor.
    dialog.setUseTerminalCursor(false);
    // Auto-open must not steal focus from an operator already typing a reply or a title,
    // but a form landing after our own submit is this thread's next turn.
    if (!this.#titlePrompt && (this.#autoFocusForm || (this.#focus !== "input" && this.#focus !== "form"))) {
      this.#focus = "form";
    }
    this.#autoFocusForm = false;
  }

  async #submitForm(data: Record<string, unknown>): Promise<void> {
    const threadId = this.#formThreadId;
    if (threadId === undefined || this.#busy) return;
    const refocusForm = this.#focus === "form";
    this.#progress = data.decision === "compact" ? COMPACTING_NOTICE : "sending…";
    // The decision is submitted: take the form off screen now, not after the host's compaction delay.
    this.#formVisible = false;
    this.#formLines = [];
    if (refocusForm) this.#focus = "input";
    this.#deps.host.requestRender();
    const result = await this.#deps.sendForm(threadId, data);
    this.#progress = undefined;
    if (result.ok) {
      this.#leaveForm();
      // This thread's next form is this turn's answer; focus it when it lands.
      this.#autoFocusForm = true;
      this.#notice = undefined;
    } else {
      // Keep the dialog usable: the same form comes back with the operator's answers and the error.
      this.#formVisible = this.#form !== undefined;
      if (refocusForm && this.#form !== undefined) this.#focus = "form";
      this.#showNotice(result.error, threadId);
    }
    this.#deps.host.requestRender();
  }

  #move(delta: number): void {
    if (this.#focus === "threads") {
      this.#selectIndex(Math.max(0, this.#indexOfSelected()) + delta);
      return;
    }
    this.#conversationView.scroll(delta);
    this.#deps.host.requestRender();
  }

  #threadsMouse(event: SgrMouseEvent, line: number): boolean {
    if (event.wheel !== null) {
      this.#selectIndex(Math.max(0, this.#indexOfSelected()) + event.wheel);
      return true;
    }
    if (!event.leftClick) return false;
    const threads = this.#threads();
    const index = cardIndexAt(line, this.#threadsView.getScrollOffset());
    if (index < 0 || index >= threads.length) return true;
    this.#focus = "threads";
    this.#select(threads[index]!.id);
    return true;
  }

  #scrollMouse(view: ScrollView, event: SgrMouseEvent): boolean {
    if (event.wheel === null) return false;
    view.scroll(event.wheel * 3);
    this.#deps.host.requestRender();
    return true;
  }

  #conversationMouse(event: SgrMouseEvent): boolean {
    if (event.wheel !== null) {
      this.#conversationView.scroll(event.wheel * 3);
      this.#deps.host.requestRender();
      return true;
    }
    if (event.leftClick) {
      this.#focus = "conversation";
      this.#deps.host.requestRender();
      return true;
    }
    return false;
  }

  /** Click a form row: send the dialog's own native event for the control drawn there. */
  #formClick(line: number): void {
    const form = this.#form;
    if (!form || !this.#formSpec) return;
    const event = formRowActions(this.#formLines, this.#formSpec).get(line);
    if (event) form.handleNativeEvent(event);
  }

  #renderThreads(width: number, height: number): readonly string[] {
    // Reserve auto-scrollbar column so content never hits ScrollView's truncation.
    const contentWidth = Math.max(1, width - 1);
    this.#threadsWidth = contentWidth;
    const lines: string[] = [];
    const now = Date.now();
    const threadsFocus = this.focused && this.#focus === "threads";
    for (const thread of this.#threads()) {
      const delay = thread.kind === "irc" ? undefined : this.#deps.updateCountdown?.(thread.id);
      const countdown = typeof delay === "number" && Number.isFinite(delay) ? nextUpdateLabel(delay) : "";
      // Only the owner's own card carries activity: the Oversight card the session's, a mirror its worker's.
      const activity =
        thread.kind === "oversight"
          ? this.#status().working
          : thread.kind === "irc"
            ? this.#deps.factsForThread?.(thread.id)?.working
            : undefined;
      lines.push(
        ...cardLines(
          thread,
          thread.id === this.#selected,
          contentWidth,
          this.#style,
          now,
          threadCostText(this.#deps.threadCost?.(thread.id), this.#deps.theme),
          countdown,
          threadStatus(thread, activity),
          text => this.#workingText(text),
          this.#deps.theme,
          threadsFocus,
        ),
      );
      lines.push("");
    }
    this.#threadsView.setHeight(height);
    this.#threadsView.setLines(lines);
    return this.#threadsView.render(width);
  }

  /**
   * The stream the pane shows: a selected IRC mirror's own worker feed, else the director's.
   * Worker block ids can reuse the director's, so the markdown cache is dropped on a source switch.
   */
  #streamSnapshot(): StreamSnapshot {
    const thread = this.#thread();
    const source = thread?.kind === "irc" ? thread.id : "";
    if (source !== this.#streamSource) {
      this.#streamSource = source;
      this.#streamMarks.clear();
    }
    if (thread?.kind !== "irc") return this.#deps.stream();
    return this.#deps.ircStream?.(thread.id) ?? EMPTY_STREAM;
  }

  #renderStream(width: number, height: number): readonly string[] {
    this.#streamView.setHeight(height);
    this.#streamView.setLines(
      streamLines(
        this.#streamSnapshot(),
        Math.max(1, width - 1),
        this.#style,
        this.#markdownTheme,
        this.#streamMarks,
        this.#deps.theme,
      ),
    );
    return this.#streamView.render(width);
  }

  #conversationContent(width: number, thread: Thread): string[] {
    const key = `${thread.id}|${turnStart(thread)}|${thread.messages.length}|${thread.messages.at(-1)?.at ?? thread.createdAt}|${width}`;
    const theme = this.#deps.theme;
    const epoch = getThemeEpoch();
    const cache = this.#conversationCache;
    if (cache?.key === key && cache.theme === theme && cache.epoch === epoch) return cache.lines;
    const lines = conversationLines(thread, width, this.#style, this.#markdownTheme, this.#marks, Date.now(), theme);
    this.#conversationCache = { key, theme, epoch, lines };
    return lines;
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
    const glyph = theme.symbol("status.info");
    const rule = theme.symbol("boxRound.horizontal");
    return ["", noticeRow(notice.text, width, this.#style, glyph, rule, "error")];
  }

  #renderConversation(width: number, height: number): readonly string[] {
    // The always-on scrollbar owns one column; the Markdown body spans the rest minus its 2-space indent.
    const contentWidth = Math.max(1, width - 1);
    this.#conversationHeight = Math.max(1, height);
    this.#setConversationSize(Math.max(1, contentWidth - 2), Math.max(1, height));
    const thread = this.#thread();
    this.#conversationView.setHeight(height);
    if (!thread) {
      const empty = this.#style("muted", " no open threads");
      this.#conversationView.setLines([empty, ...this.#noticeLines(contentWidth)]);
    } else {
      const body = this.#conversationContent(contentWidth, thread);
      this.#conversationView.setLines([...body, ...this.#noticeLines(contentWidth)]);
    }
    const pending = this.#pendingScroll;
    this.#pendingScroll = undefined;
    if (pending === "bottom") this.#conversationView.scrollToBottom();
    else if (pending !== undefined) this.#conversationView.setScrollOffset(pending);
    return this.#conversationView.render(width);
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
    const own = this.#deps.factsForThread?.(thread.id);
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
    const input = {
      facts: this.#stripFacts(),
      settings: this.#statusSettings,
      form: false,
      accent: this.#accent,
      theme: this.#deps.theme,
      style: this.#style,
    };
    const glyphs = this.#frameGlyphs();
    const right = this.#queueSegment(glyphs);
    const context = inlineContextText(input, stripBodyRoom(width, right, true));
    return statusStripLine(context, width, this.#style, glyphs.horizontal, true, right);
  }

  /** Rule-inset live rate segment on the Stream strip's right: `─┤ 12.3 t/s ├─`. */
  #rateSegment(rate: string, glyphs: FrameGlyphs): string {
    return `${this.#style("borderMuted", `${glyphs.horizontal}${glyphs.teeLeft}`)} ${this.#style(
      "dim",
      `${rate} t/s`,
    )} ${this.#style("borderMuted", `${glyphs.teeRight}${glyphs.horizontal}`)}`;
  }

  /** Held input on the Input strip's right: `─┤ 1 oversight  3 queued ─`, hidden when empty. */
  #queueSegment(glyphs: FrameGlyphs): string {
    const counts = this.#deps.queueCounts?.();
    const parts: string[] = [];
    if ((counts?.oversight ?? 0) > 0) parts.push(`${counts!.oversight} oversight`);
    if ((counts?.queued ?? 0) > 0) parts.push(`${counts!.queued} queued`);
    if (parts.length === 0) return "";
    return `${this.#style("borderMuted", `${glyphs.horizontal}${glyphs.teeLeft}`)} ${this.#style(
      "dim",
      parts.join("  "),
    )}${this.#style("borderMuted", ` ${glyphs.horizontal}`)}`;
  }

  #dividerAt(event: SgrMouseEvent): "columns" | "threads" | "conversation" | "cross" | undefined {
    const geometry = this.#split.measure(Math.max(1, this.#lastWidth - 2));
    if (geometry.mode !== "split" || geometry.dividerCol === undefined) return undefined;
    const divider = geometry.dividerCol + 1;
    const leftRow = this.#left.childRect(1)?.row;
    const rightRow = this.#right.childRect(1)?.row;
    // Both strips on one row: their `┼` is the only cell that drags both axes.
    if (leftRow !== undefined && leftRow === rightRow && event.row === leftRow + 1 && event.col === divider) {
      return "cross";
    }
    if (event.col === divider && event.row > 0 && event.row < this.#lastHeight - 1) return "columns";
    if (leftRow !== undefined && event.row === leftRow + 1 && event.col < divider) return "threads";
    if (rightRow !== undefined && event.row === rightRow + 1 && event.col > divider) return "conversation";
    return undefined;
  }

  #resize(event: SgrMouseEvent): void {
    const innerWidth = Math.max(1, this.#lastWidth - 2);
    const innerHeight = Math.max(1, this.#lastHeight - 2);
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
    this.#applyLayout();
  }

  #dragMouse(event: SgrMouseEvent): boolean {
    if (this.#drag !== undefined) {
      if (event.release) {
        this.#drag = undefined;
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
    return true;
  }

  #patchJunctions(lines: string[], width: number): string[] {
    const geometry = this.#split.measure(Math.max(1, width - 2));
    if (geometry.mode !== "split" || geometry.dividerCol === undefined) return lines;
    const col = geometry.dividerCol + 1;
    const glyphs = this.#frameGlyphs();
    const hot = this.#accent ? getSessionAccentAnsi(this.#accent.accent) : undefined;
    const patch = (row: number, at: number, glyph: string): void => {
      if (row < 0 || row >= lines.length) return;
      // Frame rows may carry status/hint text across the divider; only paint a rule cell.
      if (row === 0 || row === lines.length - 1) {
        const cell = lines[row]!.replace(/\x1b\[[0-9;]*m/g, "")[at];
        // Top text run may cross the junction; only paint a rule cell there. Bottom keeps
        // its centre gap cell, which is a space.
        if (cell !== glyphs.horizontal && !(row !== 0 && cell === " ")) return;
      }
      lines[row] = replaceCell(
        lines[row]!,
        at,
        hot === undefined ? this.#style("borderAccent", glyph) : `${hot}${glyph}\x1b[39m`,
      );
    };
    patch(0, col, glyphs.teeDown);
    patch(lines.length - 1, col, glyphs.teeUp);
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
    this.#glowJunctions(lines, width, col);
    return lines;
  }

  /** Fade border cells outward from each junction, horizontally and vertically; text stops the walk. */
  #glowJunctions(lines: string[], width: number, col: number): void {
    const { cells, enabled } = this.#deps.style?.glow ?? DEFAULT_STYLE_SETTINGS.glow;
    if (!enabled || cells <= 0) return;
    const theme = this.#deps.theme;
    if (typeof theme.getColorHex !== "function" || typeof theme.getColorMode !== "function") return;
    const stops = this.#accent;
    let hot: string;
    let far: string;
    let mode: ColorMode;
    try {
      hot = stops?.accent ?? theme.getColorHex("borderAccent");
      far = stops?.quiet ?? theme.getColorHex("borderMuted");
      mode = theme.getColorMode();
    } catch {
      return;
    }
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
      return sliceWithWidth(plain, at, 1).text;
    };
    const glow = (row: number, from: number, step: 1 | -1): void => {
      const texts: string[] = [];
      for (let distance = 1; distance <= cells; distance += 1) {
        const at = from + step * distance;
        if (glyphAt(row, at) !== horizontal) break;
        // No session accent: fade from the theme's hot/far hexes with the same bands.
        const hex = stops ? undefined : blendHex(hot, far, distance / (cells + 1));
        const ansi = stops
          ? this.#bandAnsi(stops, mode, row, at, false, width, lines.length)
          : hex === undefined
            ? undefined
            : colorToAnsi(hex, mode);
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
        if (glyphAt(row, at) !== vertical) return;
        const hex = stops ? undefined : blendHex(hot, far, distance / (verticalCells + 1));
        const ansi = stops
          ? this.#bandAnsi(stops, mode, row, at, true, width, lines.length)
          : hex === undefined
            ? undefined
            : colorToAnsi(hex, mode);
        if (ansi === undefined) return;
        lines[row] = replaceCell(lines[row]!, at, `${ansi}${vertical}`);
      }
    };
    const last = lines.length - 1;
    glow(0, col, -1);
    glow(0, col, 1);
    glow(last, col, -1);
    glow(last, col, 1);
    glowColumn(col, 0, 1);
    glowColumn(col, last, -1);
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
    const geometry = this.#split.measure(Math.max(1, total - 2));
    const split = geometry.mode === "split" && geometry.dividerCol !== undefined;
    // 0-based line cells: the run starts at 3, the left column ends at the divider, the junction is
    // divider+1, the pane edge divider+2, and the indicator divider+3 after TOP_RIGHT_INSET.
    const divider = split ? geometry.dividerCol! : 0;
    const leftLimit = split ? Math.max(0, divider - 2) : runWidth;
    const rightLimit = split ? Math.max(0, total - divider - 5 - TOP_RIGHT_INSET) : 0;
    const separator = statusSeparator(this.#statusSettings, this.#deps.theme, this.#style);
    const facts = this.#status();
    type FramePart = { key: "brand" | "open" | "await" | "sort" | "badge"; text: string };
    const brand = {
      key: "brand" as const,
      text: brandWord(this.#deps.theme, "ViBoard", this.#deps.style?.brand, this.#accent?.quiet),
    };
    const open = { key: "open" as const, text: this.#style("muted", `${this.#boardCount()} open`) };
    const awaiting = this.#awaitCount();
    const awaitPart =
      awaiting > 0 ? { key: "await" as const, text: this.#style("muted", `${awaiting} await`) } : undefined;
    const sortPart = { key: "sort" as const, text: this.#style("muted", `sort ${this.#sort}`) };
    const subagents = facts.subagents ?? 0;
    const badge =
      subagents > 0
        ? { key: "badge" as const, text: this.#style("statusLineSubagents", `${this.#deps.theme.icon.agents} ${subagents}`) }
        : undefined;
    const joinedWidth = (kept: readonly FramePart[]): number =>
      kept.length === 0 ? 0 : visibleWidth(kept.map(part => part.text).join(separator));
    const settle = (parts: readonly (FramePart | undefined)[], limit: number): { text: string; sort: { start: number; end: number } | undefined } => {
      const kept = parts.filter((part): part is FramePart => part !== undefined && part.text !== "");
      // Render order is priority order: counts drop from the tail first.
      while (kept.length > 1 && joinedWidth(kept) > limit) kept.pop();
      const fullWidth = joinedWidth(kept);
      const text = fullWidth <= limit ? kept.map(part => part.text).join(separator) : truncateToWidth(kept.map(part => part.text).join(separator), limit, Ellipsis.Omit);
      const sortIndex = kept.findIndex(part => part.key === "sort");
      const sortPrefix = sortIndex > 0 ? visibleWidth(kept.slice(0, sortIndex).map(part => part.text).join(separator) + separator) : 0;
      const sort = sortIndex < 0 || fullWidth > limit ? undefined : { start: 3 + sortPrefix, end: 3 + sortPrefix + visibleWidth(sortPart.text) };
      return { text, sort };
    };
    // Without a column split there is no right segment; the left run fills the frame.
    if (!split || divider < 2) return settle([brand, open, awaitPart, sortPart, badge], runWidth);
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

  #composerChipLines(width: number): string[] {
    const chips = this.#editor.composerChips();
    if (chips.length === 0) return [];
    const labels = chips.map(chip =>
      chip.kind === "paste"
        ? `${chip.text.label} ${chip.text.lineCount > 1 ? `${chip.text.lineCount} lines` : `${chip.text.charCount} chars`}`
        : `${chip.kind} ${chip.n}`,
    );
    return [truncateToWidth(this.#style("muted", `staged: ${labels.join(" · ")}`), Math.max(1, width))];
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

  /** Ctrl-R / the footer action: ask the director to review this thread and close it if settled. */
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

  /**
   * Bottom border: under Stream the live progress marker alone (otherwise a rule run); under Input the
   * single key-hint indicator, actions included. Messages live in the conversation now.
   */
  #footerLayout(width: number): { line: string; review: { start: number; end: number } | undefined } {
    const inner = Math.max(1, width);
    const geometry = this.#split.measure(inner);
    const divider = geometry.mode === "split" && geometry.dividerCol !== undefined ? geometry.dividerCol : inner - 1;
    const usable = Math.max(0, inner - 2);
    const leftRoom = Math.max(0, divider - 2);
    const rightStart = Math.max(0, divider - 1);
    const rightRoom = Math.max(0, usable - rightStart);
    // Bottom border ends with ` ─` against the corner, so hints lose those two cells.
    const rightTailWidth = Math.min(2, rightRoom);
    const rightContentRoom = Math.max(0, rightRoom - rightTailWidth);
    const separator = statusSeparator(this.#statusSettings, this.#deps.theme, this.#style);
    const join = (parts: readonly string[]): string => parts.map(part => this.#style("dim", part)).join(separator);
    // Left segment carries no hints: the in-flight marker, else a pure rule run.
    const progress = this.#progress;
    const leftText =
      progress === undefined
        ? ""
        : truncateToWidth(this.#style("muted", progress), Math.max(0, leftRoom - 1), Ellipsis.Omit);
    // Hints share the right segment: the packer keeps the head of the priority list and drops the tail.
    let rightText = "";
    let review: { start: number; end: number } | undefined;
    if (progress === undefined) {
      let kept = this.#footerHints();
      while (kept.length > 1 && visibleWidth(join(kept)) > Math.max(0, rightContentRoom - 1)) {
        kept = kept.slice(0, -1);
      }
      rightText = truncateToWidth(join(kept), Math.max(0, rightContentRoom - 1), Ellipsis.Omit);
      const reviewIndex = kept.indexOf(this.#style("dim", REVIEW_ACTION));
      if (reviewIndex >= 0) {
        const offset =
          reviewIndex === 0 ? 0 : visibleWidth(kept.slice(0, reviewIndex).map(part => this.#style("dim", part)).join(separator) + separator);
        const start = inner - rightTailWidth - visibleWidth(rightText) + 1 + offset;
        review = { start, end: start + visibleWidth(REVIEW_ACTION) };
      }
    }
    const horizontal = this.#frameGlyphs().horizontal;
    // Left segment runs to the pane's last column (`divider - 2`), then the junction cell the patch paints.
    const leftGap = Math.max(0, leftRoom - visibleWidth(leftText));
    const leftCells =
      leftText === ""
        ? this.#style("borderMuted", horizontal.repeat(leftRoom))
        : `${leftText}${this.#style(
            "borderMuted",
            leftGap === 0 ? "" : leftGap === 1 ? horizontal : ` ${horizontal.repeat(leftGap - 1)}`,
          )}`;
    const middle = this.#style("borderMuted", " ");
    const rightTail =
      rightTailWidth === 2
        ? this.#style("borderMuted", ` ${horizontal}`)
        : this.#style("borderMuted", horizontal.repeat(rightTailWidth));
    const rightCells =
      this.#style(
        "borderMuted",
        `${horizontal.repeat(Math.max(0, rightContentRoom - (rightText === "" ? 0 : 1) - visibleWidth(rightText)))}${
          rightText === "" ? "" : " "
        }`,
      ) + rightText + rightTail;
    // Rule when idle, space before a live status, so an empty left run never breaks the rule.
    const lead = this.#style("borderMuted", leftText === "" ? `${horizontal}${horizontal}` : `${horizontal} `);
    return { line: `${lead}${leftCells}${middle}${rightCells}`, review };
  }

  /** Host shimmer over the working text; theme doubles without ANSI helpers fall back to muted text. */
  #workingText(text: string): string {
    const theme = this.#deps.theme;
    return typeof theme.getFgAnsi === "function" && typeof theme.bold === "function"
      ? shimmerText(text, theme, DEFAULT_SHIMMER_PALETTE)
      : this.#style("muted", text);
  }

  /** Key hints, highest priority first: the right packer keeps the head and drops the tail. */
  #footerHints(): string[] {
    const actions: string[] = [];
    if (this.#reviewable()) actions.push(REVIEW_ACTION);
    if (this.#deps.createPlanThread !== undefined) actions.push(PLAN_ACTION);
    if (this.#deps.createThread !== undefined) actions.push(NEW_ACTION);
    // The pane's primary action, then the state-changing actions (review is about the selected
    // thread, so it outranks navigation), then `esc`, then view-only toggles that drop first.
    const update = this.#updateAction();
    const parts =
      this.#focus === "threads"
        ? this.#readOnly()
          ? ["↑/↓ select", update, "enter or type to steer", ...actions, "esc exit", "ctrl-s sort", "tab pane"]
          : ["↑/↓ select", update, "enter or type to reply", ...actions, "esc exit", "ctrl-s sort", "tab pane"]
        : this.#focus === "conversation"
          ? ["↑/↓ scroll", update, ...actions, "esc exit", "pgup/pgdn page", "home/end", "tab pane"]
          : this.#focus === "form"
            ? ["↑/↓ move", update, "enter submit", ...actions, "esc back", "tab fields", "space pick"]
            : [update, ...actions, "esc exit"];
    const kept = parts.filter(part => part !== "");
    if (this.#focus !== "form" && this.#threads().some(thread => activeFormMessage(thread) !== undefined)) {
      const planChoice = this.#threads().some(thread => activeFormMessage(thread)?.choice === "plan");
      kept.push(planChoice ? "ctrl-f plan review" : "ctrl-f ask form");
    }
    return kept;
  }

  /** The `ctrl-u` hint only when the key does something: a board thread and the wiring seam. */
  #updateAction(): string {
    const thread = this.#thread();
    return thread && thread.kind !== "irc" && this.#deps.requestUpdate !== undefined ? UPDATE_ACTION : "";
  }

  /** Clicking the `sort <mode>` run flips the mode exactly like ctrl-s. */
  #sortClick(event: SgrMouseEvent): boolean {
    if (!event.leftClick || event.row !== 0) return false;
    const { sort } = this.#frameStatusLayout(this.#lastWidth);
    if (sort === undefined || event.col < sort.start || event.col >= sort.end) return false;
    this.#toggleSort();
    return true;
  }

  #toggleSort(): void {
    this.#sort = this.#sort === "created" ? "activity" : "created";
    const order = this.#sort === "created" ? "oldest first" : "most recent first";
    this.#showNotice(`ViBoard: thread order: ${this.#sort} (${order}).`, this.#selected);
    this.#deps.host.requestRender();
  }

  /** The review hint lives on the bottom border now; its rect is measured from the drawn run. */
  #reviewClick(event: SgrMouseEvent): boolean {
    if (!event.leftClick || this.#selected === undefined || this.#busy) return false;
    // Mouse rows are frame-local 0-based; the bottom border is the last one.
    if (event.row !== this.#lastHeight - 1) return false;
    const { review } = this.#footerLayout(Math.max(1, this.#lastWidth - 2));
    return review !== undefined && event.col >= review.start && event.col < review.end;
  }

}
