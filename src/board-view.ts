import type {
  Component,
  EditorTheme,
  HeightConstrainedComponent,
  MarkdownTheme,
  MouseRoutable,
  SgrMouseEvent,
  Theme,
} from "@oh-my-pi/pi-tui";
import {
  Ellipsis,
  Markdown,
  ScrollView,
  SplitPane,
  Stack,
  ensureThemeSync,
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
import { CustomEditor } from "@oh-my-pi/pi-tui/prompt/custom-editor";
import { setMagicKeywords } from "@oh-my-pi/pi-tui/prompt/magic-keywords";
import type { VimMode } from "@oh-my-pi/pi-tui/vim";
import { HtmlFormDialog } from "@oh-my-pi/pi-tui/html-form/dialog";
import { parseHtmlForm } from "@oh-my-pi/pi-tui/html-form/parse";
import {
  activeFormMessage,
  formHtml,
  formatFormInput,
  lastMessage,
  messageText,
  normalizeMessage,
  orderedOpenThreads,
  REVIEW_REQUEST,
  sanitizeText,
  type BoardState,
  type ConversationSize,
  type Message,
  type Thread,
} from "./state";
import { composerAutocomplete, DEFAULT_COMPOSER_SETTINGS, type ComposerSettings } from "./composer";
import {
  DEFAULT_STATUS_SETTINGS,
  inputStatusText,
  statusStripLine,
  streamStatusText,
  type BoardStatusFacts,
  type StatusSettings,
  type StyleFn,
} from "./status";
import type { StreamSnapshot } from "./stream";

export type { StyleFn };

export type PaneFocus = "threads" | "conversation" | "input" | "form";
export type BoardViewResult = { kind: "close" };

const REVIEW_ACTION = "[ctrl-r review & close]";

export interface BoardViewHost {
  readonly terminal: { readonly rows: number; readonly columns: number };
  requestRender(): void;
}

export interface BoardViewDeps {
  host: BoardViewHost;
  theme: Theme;
  board(): BoardState;
  drafts(): ReadonlyMap<string, string>;
  stream(): StreamSnapshot;
  saveDraft(threadId: string, text: string): void;
  sendReply(threadId: string, text: string): Promise<{ ok: true } | { ok: false; error: string }>;
  sendForm(threadId: string, data: Record<string, unknown>): Promise<{ ok: true } | { ok: false; error: string }>;
  cwd: string;
  composer?: ComposerSettings;
  status?: () => BoardStatusFacts;
  statusSettings?: StatusSettings;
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

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function replaceCell(line: string, col: number, text: string): string {
  const width = visibleWidth(line);
  if (col <= 0 || col >= width) return line;
  const before = truncateToWidth(line, col, null);
  const rest = sliceWithWidth(line, col + 1, width - col - 1, true).text;
  return `${before}${text}${rest}`;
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

export function summaryText(thread: Thread): string {
  const message = lastMessage(thread);
  const label = message.author === "director" ? "Agent" : "You";
  if (message.author === "operator" && message.data && Object.keys(message.data).length > 0) {
    const answers = Object.entries(message.data)
      .map(([key, value]) => `${collapse(sanitizeText(key))}: ${formatValue(value)}`)
      .join(", ");
    return `${label}: answers: ${answers}`;
  }
  const body = collapse(sanitizeText(messageText(message)));
  const form = formHtml(message) ? " [form]" : "";
  return `${label}: ${body || "[form]"}${body ? form : ""}`;
}

/** Exactly three rows per card: title + time, then two summary rows. */
export function cardLines(
  thread: Thread,
  selected: boolean,
  width: number,
  style: StyleFn,
  now: number,
): string[] {
  const safeWidth = Math.max(1, width);
  const time = stamp(lastMessage(thread).at, now);
  const marker = selected ? "▸" : " ";
  const title = `${marker} ${collapse(sanitizeText(thread.title))}`;
  const room = Math.max(1, safeWidth - visibleWidth(time) - 1);
  const head = truncateToWidth(title, room);
  const gap = Math.max(1, safeWidth - visibleWidth(head) - visibleWidth(time));
  const first = truncateToWidth(`${head}${" ".repeat(gap)}${time}`, safeWidth);
  const bodyWidth = Math.max(1, safeWidth - 3);
  const wrapped = wrapTextWithAnsi(summaryText(thread), bodyWidth);
  const body = wrapped.slice(0, 2);
  if (wrapped.length > 2 && body.length === 2) {
    body[1] = truncateToWidth(`${body[1]}…`, bodyWidth);
  }
  return [
    style(selected ? "accent" : "muted", first),
    style("muted", `   ${body[0] ?? ""}`),
    style("muted", `   ${body[1] ?? ""}`),
  ];
}

/** Cards occupy three rows plus one blank row each. */
export function cardIndexAt(bodyLine: number, scrollOffset: number): number {
  return Math.floor((scrollOffset + Math.max(0, bodyLine)) / 4);
}

export function conversationLines(
  thread: Thread,
  width: number,
  style: StyleFn,
  markdownTheme: MarkdownTheme,
  marks: Map<string, Markdown>,
  now: number,
): string[] {
  const lines: string[] = [];
  const bodyWidth = Math.max(1, width - 2);
  thread.messages.forEach((message, index) => {
    const label = message.author === "director" ? "Agent" : "You";
    lines.push(`${style("accent", label)}${style("muted", ` · ${stamp(message.at, now)}`)}`);
    const answered = message.author === "operator" && message.data && Object.keys(message.data).length > 0;
    if (answered) {
      lines.push(style("muted", "  answers:"));
      for (const [key, value] of Object.entries(message.data!)) {
        const text = replaceTabs(`${collapse(sanitizeText(key))}: ${formatValue(value)}`);
        for (const wrapped of wrapTextWithAnsi(text, Math.max(1, width - 4))) lines.push(`    ${wrapped}`);
      }
    } else {
      const body = messageText(message);
      if (body) {
        const mark = `${thread.id}:${index}`;
        let markdown = marks.get(mark);
        if (!markdown) {
          markdown = new Markdown(sanitizeText(body), 0, 0, markdownTheme);
          marks.set(mark, markdown);
        }
        for (const line of markdown.render(bodyWidth)) lines.push(`  ${line}`);
      }
    }
    if (message.author === "director" && formHtml(message)) lines.push(style("muted", "  [form]"));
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
): string[] {
  const lines: string[] = [];
  if (!snapshot.active && snapshot.blocks.length === 0) {
    if (!snapshot.turn) lines.push(style("muted", " no output yet"));
    else lines.push("", style("muted", snapshot.turn));
    return lines;
  }
  const live = new Set<number>();
  for (const block of snapshot.blocks) {
    live.add(block.id);
    if (block.kind === "thinking") lines.push(style("dim", " · thinking"));
    let markdown = marks.get(block.id);
    if (!markdown) {
      markdown = new Markdown(block.text, 0, 0, markdownTheme);
      marks.set(block.id, markdown);
    } else {
      markdown.setText(block.text);
    }
    for (const line of markdown.render(Math.max(1, width))) lines.push(line);
    lines.push("");
  }
  for (const id of [...marks.keys()]) if (!live.has(id)) marks.delete(id);
  if (snapshot.turn) lines.push("", style("muted", snapshot.turn));
  return lines;
}

interface PaneOptions {
  title: () => string;
  focused: () => boolean;
  style: StyleFn;
  body: (width: number, height: number) => readonly string[];
  onMouse?: (event: SgrMouseEvent, line: number, col: number) => boolean;
}

/** Exact-height pane: one title row, then the body clipped and padded to budget. */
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
    const focused = this.options.focused();
    const head = truncateToWidth(`${focused ? "▸" : " "} ${this.options.title()}`, safeWidth);
    const lines: string[] = [this.options.style(focused ? "accent" : "muted", head)];
    const body = height > 1 ? this.options.body(safeWidth, height - 1) : [];
    // Soft-wrap body rows, then clip to the fixed pane height so wrapping never resizes the board.
    const wrapped: string[] = [];
    for (const line of body) wrapped.push(...wrapTextWithAnsi(replaceTabs(line), safeWidth));
    for (let line = 0; line < height - 1; line++) {
      lines.push(wrapped[line] ?? "");
    }
    return lines;
  }

  routeMouse(event: SgrMouseEvent, line: number, col: number): void {
    if (line <= 0) return;
    this.options.onMouse?.(event, line - 1, col);
  }
}

/** One-row labelled rule above a pane. */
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
    private readonly glyphs: FrameGlyphs,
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
    const glyphs = this.glyphs;
    const topText = truncateToWidth(`${glyphs.horizontal} ${this.top(inner)} `, inner);
    const lines = [
      this.style(
        "borderMuted",
        `${glyphs.topLeft}${topText}${glyphs.horizontal.repeat(Math.max(0, inner - visibleWidth(topText)))}${glyphs.topRight}`,
      ),
    ];
    const body = this.content.render(inner);
    for (let row = 0; row < this.#height - 2; row += 1) {
      const line = truncateToWidth(body[row] ?? "", inner);
      const pad = " ".repeat(Math.max(0, inner - visibleWidth(line)));
      lines.push(
        `${this.style("borderMuted", glyphs.vertical)}${line}${pad}${this.style("borderMuted", glyphs.vertical)}`,
      );
    }
    const bottomText = truncateToWidth(`${glyphs.horizontal} ${this.bottom(inner)} `, inner);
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
  readonly #root: BoardFrame;
  readonly #threadsView: ScrollView;
  readonly #conversationView: ScrollView;
  readonly #streamView: ScrollView;
  readonly #right: Stack;
  readonly #left: Stack;
  readonly #split: SplitPane;
  readonly #statusSettings: StatusSettings;
  readonly #glyphs: FrameGlyphs;
  readonly #conversationPane: Pane;
  readonly #inputPane: Pane;

  #selected: string | undefined;
  #focus: PaneFocus;
  #notice: string | undefined;
  #sending = false;
  #saveTimer: Timer | undefined;
  #dirtyText: string | undefined;
  #loadingDraft = false;
  #useTerminalCursor = false;
  #conversationHeight = 1;
  #conversationSize: ConversationSize | undefined;
  #pendingScroll: "bottom" | number | undefined;
  #conversationCache: { key: string; lines: string[] } | undefined;
  #marks = new Map<string, Markdown>();
  #streamMarks = new Map<number, Markdown>();
  #scrollByThread = new Map<string, number>();
  #form: HtmlFormDialog | undefined;
  #formThreadId: string | undefined;
  #formMessage: Message | undefined;
  #formVisible = false;
  #streamBodyHeight = 0;
  #vimMode: VimMode = "insert";

  constructor(deps: BoardViewDeps) {
    this.#deps = deps;
    this.#style = (color, text) => deps.theme.fg(color, text);
    this.#saveDelayMs = Math.max(0, Math.floor(deps.saveDelayMs ?? 800));
    this.#markdownTheme = deps.markdownTheme ?? getMarkdownTheme();
    this.#settings = deps.composer ?? DEFAULT_COMPOSER_SETTINGS;
    this.#statusSettings = deps.statusSettings ?? DEFAULT_STATUS_SETTINGS;
    const symbol = (key: Parameters<Theme["symbol"]>[0]): string => deps.theme.symbol(key);
    this.#glyphs = {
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
    };
    this.#selected = deps.initialThreadId;
    this.#focus = deps.initialFocus ?? "threads";
    this.#editor = new CustomEditor(deps.editorTheme ?? getEditorTheme());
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
    this.#editor.onVimModeChange = mode => {
      this.#vimMode = mode;
      this.#deps.host.requestRender();
    };
    this.#editor.placeholder = () => "Reply to this thread";
    this.#editor.focused = this.#focus === "input";
    this.#editor.onSubmit = text => {
      this.#editor.clearDraft(text);
      void this.#send(text);
    };
    this.#editor.onChange = () => {
      if (this.#loadingDraft) return;
      this.#dirtyText = this.#editor.getExpandedText();
      this.#scheduleDraftSave();
    };
    this.#loadText(this.#selected === undefined ? "" : (deps.drafts().get(this.#selected) ?? ""));
    this.#pendingScroll = "bottom";

    this.#threadsView = new ScrollView([], { height: 1, scrollbar: "auto", ellipsis: Ellipsis.Omit });
    // Always-on scrollbar owns the gutter, keeping the Markdown width stable when content overflows.
    this.#conversationView = new ScrollView([], {
      height: 1,
      scrollbar: "always",
      anchor: "end",
      ellipsis: Ellipsis.Omit,
    });
    this.#streamView = new ScrollView([], {
      height: 1,
      scrollbar: "auto",
      followTail: true,
      ellipsis: Ellipsis.Omit,
    });

    const threads = new Pane({
      title: () => {
        const count = this.#threads().length;
        return count === 0 ? "Threads · none" : `Threads · ${count} open`;
      },
      focused: () => this.#focus === "threads",
      style: this.#style,
      body: (width, height) => this.#renderThreads(width, height),
      onMouse: (event, line) => this.#threadsMouse(event, line),
    });
    const stream = new Pane({
      title: () => this.#streamTitle(),
      focused: () => this.#focus === "form",
      style: this.#style,
      body: (width, height) => {
        this.#streamBodyHeight = height;
        return this.#formVisible && this.#form ? this.#form.render(width) : this.#renderStream(width, height);
      },
      onMouse: event => {
        if (this.#formVisible && this.#form && event.leftClick) {
          this.#focus = "form";
          this.#deps.host.requestRender();
          return true;
        }
        return this.#scrollMouse(this.#streamView, event);
      },
    });
    this.#conversationPane = new Pane({
      title: () => {
        const thread = this.#thread();
        return thread ? `${thread.id} · ${collapse(sanitizeText(thread.title))}` : "Conversation";
      },
      focused: () => this.#focus === "conversation",
      style: this.#style,
      body: (width, height) => this.#renderConversation(width, height),
      onMouse: event => this.#conversationMouse(event),
    });
    this.#inputPane = new Pane({
      title: () => this.#inputTitle(),
      focused: () => this.#focus === "input",
      style: this.#style,
      body: (width, height) => {
        const chips = this.#composerChipLines(width);
        this.#editor.setMaxHeight(Math.max(1, height - chips.length));
        return [...chips, ...this.#editor.render(width)];
      },
      onMouse: event => {
        if (!event.leftClick || !this.#thread()) return false;
        this.#focus = "input";
        this.#deps.host.requestRender();
        return true;
      },
    });

    const leftStrip = new StatusStrip(width => this.#streamStrip(width));
    const rightStrip = new StatusStrip(width => this.#inputStrip(width));
    this.#left = new Stack({
      children: [
        { content: threads, grow: 3 },
        { content: leftStrip, height: 1 },
        { content: stream, grow: 7 },
      ],
    });
    this.#right = new Stack({
      children: [
        { content: this.#conversationPane, grow: 7 },
        { content: rightStrip, height: 1 },
        { content: this.#inputPane, grow: 3 },
      ],
    });
    this.#split = new SplitPane({
      left: this.#left,
      right: this.#right,
      leftSize: { ratio: 0.4, min: 24 },
      rightMinWidth: 24,
      divider: () => this.#style("borderMuted", this.#glyphs.vertical),
    });
    this.#root = new BoardFrame(
      this.#split,
      width => this.#frameStatus(width),
      width => this.#footerLine(width),
      this.#glyphs,
      this.#style,
    );
  }

  get selectedThreadId(): string | undefined {
    return this.#selected;
  }

  get focus(): PaneFocus {
    return this.#focus;
  }

  /** Keep the composer and any form dialog on TUI's hardware-cursor preference. */
  setUseTerminalCursor(useTerminalCursor: boolean): void {
    this.#useTerminalCursor = useTerminalCursor;
    this.#editor.setUseTerminalCursor(useTerminalCursor);
    this.#form?.setUseTerminalCursor(useTerminalCursor);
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
    // The registry is process-global and the host composer shares it.
    setMagicKeywords(DEFAULT_COMPOSER_SETTINGS.magicKeywords);
  }

  render(width: number): readonly string[] {
    this.#resolveSelection();
    this.#syncForm();
    this.#editor.focused = this.focused && this.#focus === "input";
    if (this.#form) this.#form.focused = this.focused && this.#focus === "form";
    this.#root.setHeight(Math.max(1, Math.floor(this.#deps.host.terminal.rows)));
    const safeWidth = Math.max(1, width);
    return this.#patchJunctions([...this.#root.render(safeWidth)], safeWidth);
  }

  handleInput(data: string): void {
    if (data.startsWith("\x1b[<")) {
      routeSgrMouseInput(data, event => {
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
      this.#conversationView.scroll(-this.#conversationHeight);
      this.#deps.host.requestRender();
      return;
    }
    if (matchesKey(data, "pageDown")) {
      this.#conversationView.scroll(this.#conversationHeight);
      this.#deps.host.requestRender();
      return;
    }
    if (this.#focus === "conversation") {
      if (matchesKey(data, "home")) {
        this.#conversationView.scrollToTop();
        this.#deps.host.requestRender();
        return;
      }
      if (matchesKey(data, "end")) {
        this.#conversationView.scrollToBottom();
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
    if (this.#form) order.push("form");
    return order;
  }

  #leaveForm(): void {
    this.#formVisible = false;
    this.#focus = "input";
  }

  #threads(): Thread[] {
    return orderedOpenThreads(this.#deps.board());
  }

  #thread(): Thread | undefined {
    return this.#selected === undefined ? undefined : this.#deps.board().threads.get(this.#selected);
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
    if (this.#selected !== undefined) {
      this.#scrollByThread.set(this.#selected, this.#conversationView.getScrollOffset());
    }
    this.#selected = id;
    this.#marks.clear();
    this.#conversationCache = undefined;
    this.#notice = undefined;
    this.#loadText(id === undefined ? "" : (this.#deps.drafts().get(id) ?? ""));
    if (id === undefined) {
      this.#pendingScroll = "bottom";
    } else {
      const saved = this.#scrollByThread.get(id);
      this.#pendingScroll = saved === undefined ? "bottom" : saved;
    }
    this.#revealSelection();
    if (requestRender) this.#deps.host.requestRender();
  }

  #revealSelection(): void {
    const index = this.#indexOfSelected();
    this.#threadsView.setActiveRow(index < 0 ? undefined : index * 4);
  }

  #loadText(text: string): void {
    this.#loadingDraft = true;
    this.#editor.clearDraft();
    this.#editor.setText(text);
    this.#loadingDraft = false;
    this.#dirtyText = undefined;
  }

  #scheduleDraftSave(): void {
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
    if (this.#selected !== undefined) this.#deps.saveDraft(this.#selected, text);
  }

  async #send(text: string): Promise<void> {
    const threadId = this.#selected;
    if (threadId === undefined || this.#sending) return;
    const normalized = normalizeMessage(text);
    if (!normalized.ok) {
      this.#notice = normalized.error;
      this.#deps.host.requestRender();
      return;
    }
    const thread = this.#selected === undefined ? undefined : this.#thread();
    const body = thread && activeFormMessage(thread) ? formatFormInput(normalized.text) : normalized.text;
    const appended = normalizeMessage(body);
    if (!appended.ok) {
      this.#loadText(normalized.text);
      this.#deps.saveDraft(threadId, normalized.text);
      this.#notice = appended.error;
      this.#deps.host.requestRender();
      return;
    }
    this.#sending = true;
    this.#notice = undefined;
    this.#deps.host.requestRender();
    const result = await this.#deps.sendReply(threadId, appended.text);
    this.#sending = false;
    if (result.ok) {
      this.#dirtyText = undefined;
      this.#cancelSave();
      this.#deps.saveDraft(threadId, "");
      this.#notice = undefined;
    } else {
      this.#loadText(normalized.text);
      this.#deps.saveDraft(threadId, normalized.text);
      this.#notice = result.error;
    }
    this.#deps.host.requestRender();
  }

  #syncForm(): void {
    const thread = this.#thread();
    const message = thread ? activeFormMessage(thread) : undefined;
    if (!thread || !message) {
      this.#form?.dispose();
      this.#form = undefined;
      this.#formThreadId = undefined;
      this.#formMessage = undefined;
      this.#formVisible = false;
      if (this.#focus === "form") this.#focus = "input";
      return;
    }
    if (this.#form && this.#formThreadId === thread.id && this.#formMessage === message) return;
    this.#form?.dispose();
    this.#formThreadId = thread.id;
    this.#formMessage = message;
    const html = formHtml(message);
    if (!html) {
      this.#form = undefined;
      this.#formVisible = false;
      if (this.#focus === "form") this.#focus = "input";
      return;
    }
    ensureThemeSync();
    const owner = this;
    const formHost = {
      terminal: {
        get rows() {
          return Math.max(1, owner.#streamBodyHeight || owner.#deps.host.terminal.rows);
        },
      },
      requestRender: () => this.#deps.host.requestRender(),
    };
    let dialog: HtmlFormDialog;
    try {
      dialog = new HtmlFormDialog(parseHtmlForm(html), {
        title: "Form",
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
      this.#form = undefined;
      this.#formVisible = false;
      if (this.#focus === "form") this.#focus = "input";
      this.#notice = "viboard: the agent sent a form that could not be read; ask it to resend the form.";
      return;
    }
    this.#form = dialog;
    this.#formVisible = true;
    dialog.setUseTerminalCursor(this.#useTerminalCursor);
    // Auto-open must not steal focus from an operator already typing a reply.
    if (this.#focus !== "input" && this.#focus !== "form") this.#focus = "form";
  }

  async #submitForm(data: Record<string, unknown>): Promise<void> {
    const threadId = this.#formThreadId;
    if (threadId === undefined || this.#sending) return;
    this.#sending = true;
    this.#notice = undefined;
    this.#deps.host.requestRender();
    const result = await this.#deps.sendForm(threadId, data);
    this.#sending = false;
    if (result.ok) {
      this.#leaveForm();
      this.#notice = undefined;
    } else {
      this.#notice = result.error;
    }
    this.#deps.host.requestRender();
  }

  #move(delta: number): void {
    if (this.#focus === "threads") {
      this.#selectIndex((this.#indexOfSelected() < 0 ? 0 : this.#indexOfSelected()) + delta);
      return;
    }
    this.#conversationView.scroll(delta);
    this.#deps.host.requestRender();
  }

  #threadsMouse(event: SgrMouseEvent, line: number): boolean {
    if (event.wheel !== null) {
      this.#selectIndex((this.#indexOfSelected() < 0 ? 0 : this.#indexOfSelected()) + event.wheel);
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

  #renderThreads(width: number, height: number): readonly string[] {
    // Reserve the auto-scrollbar column so content never hits ScrollView's truncation.
    const contentWidth = Math.max(1, width - 1);
    const lines: string[] = [];
    const now = Date.now();
    for (const thread of this.#threads()) {
      lines.push(...cardLines(thread, thread.id === this.#selected, contentWidth, this.#style, now));
      lines.push("");
    }
    this.#threadsView.setHeight(height);
    this.#threadsView.setLines(lines);
    return this.#threadsView.render(width);
  }

  #renderStream(width: number, height: number): readonly string[] {
    this.#streamView.setHeight(height);
    this.#streamView.setLines(
      streamLines(this.#deps.stream(), Math.max(1, width - 1), this.#style, this.#markdownTheme, this.#streamMarks),
    );
    return this.#streamView.render(width);
  }

  #conversationContent(width: number, thread: Thread): string[] {
    const key = `${thread.id}|${thread.messages.length}|${lastMessage(thread).at}|${width}`;
    if (this.#conversationCache?.key === key) return this.#conversationCache.lines;
    const lines = conversationLines(thread, width, this.#style, this.#markdownTheme, this.#marks, Date.now());
    this.#conversationCache = { key, lines };
    return lines;
  }

  #renderConversation(width: number, height: number): readonly string[] {
    // The always-on scrollbar owns one column; the Markdown body spans the rest minus its 2-space indent.
    const contentWidth = Math.max(1, width - 1);
    this.#conversationHeight = Math.max(1, height);
    this.#setConversationSize(Math.max(1, contentWidth - 2), Math.max(1, height));
    const thread = this.#thread();
    this.#conversationView.setHeight(height);
    if (!thread) {
      this.#conversationView.setLines([this.#style("muted", " no open threads")]);
    } else {
      this.#conversationView.setLines(this.#conversationContent(contentWidth, thread));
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

  #streamStrip(width: number): string {
    const snapshot = this.#deps.stream();
    const text = streamStatusText({
      facts: this.#deps.status?.() ?? { cwd: this.#deps.cwd },
      settings: this.#statusSettings,
      streaming: snapshot.active,
      form: this.#formVisible && this.#form !== undefined,
      theme: this.#deps.theme,
      style: this.#style,
    });
    return statusStripLine(text, width, this.#style, this.#glyphs.horizontal);
  }

  #inputStrip(width: number): string {
    const text = inputStatusText({
      facts: this.#deps.status?.() ?? { cwd: this.#deps.cwd },
      settings: this.#statusSettings,
      streaming: false,
      form: false,
      theme: this.#deps.theme,
      style: this.#style,
    });
    return statusStripLine(text, width, this.#style, this.#glyphs.horizontal);
  }

  #patchJunctions(lines: string[], width: number): string[] {
    const geometry = this.#split.measure(Math.max(1, width - 2));
    if (geometry.mode !== "split" || geometry.dividerCol === undefined) return lines;
    const col = geometry.dividerCol + 1;
    const patch = (row: number, glyph: string): void => {
      if (row < 0 || row >= lines.length) return;
      lines[row] = replaceCell(lines[row]!, col, this.#style("borderAccent", glyph));
    };
    patch(0, this.#glyphs.teeDown);
    patch(lines.length - 1, this.#glyphs.teeUp);
    const leftRow = this.#left.childRect(1)?.row;
    if (leftRow !== undefined) patch(leftRow + 1, this.#glyphs.teeLeft);
    const rightRow = this.#right.childRect(1)?.row;
    if (rightRow !== undefined) patch(rightRow + 1, this.#glyphs.teeRight);
    return lines;
  }

  #frameStatus(width: number): string {
    return truncateToWidth(`viboard · ${this.#threads().length} open`, Math.max(1, width));
  }

  #streamTitle(): string {
    if (this.#formVisible && this.#form) return "Stream · ask form";
    const rate = this.#deps.stream().rate;
    return rate === undefined ? "Stream" : `Stream · ${rate.toFixed(1)} tok/s`;
  }

  #inputTitle(): string {
    const label = VIM_LABELS[this.#vimMode];
    const mode =
      !this.#settings.vimMode || this.#settings.vimModeDisplay === "none"
        ? undefined
        : this.#settings.vimModeDisplay === "icon"
          ? label[0]
          : label;
    return mode === undefined ? "Input" : `Input · ${mode}`;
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
      this.#notice = "viboard: no active form in the open threads.";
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
    if (threadId === undefined || this.#sending) return;
    void this.#sendReview(threadId);
  }

  async #sendReview(threadId: string): Promise<void> {
    this.#sending = true;
    this.#notice = undefined;
    this.#deps.host.requestRender();
    const result = await this.#deps.sendReply(threadId, REVIEW_REQUEST);
    this.#sending = false;
    if (!result.ok) this.#notice = result.error;
    this.#deps.host.requestRender();
  }

  #reviewClick(event: SgrMouseEvent): boolean {
    if (!event.leftClick || this.#selected === undefined || this.#sending || this.#notice !== undefined) return false;
    if (event.row !== this.#deps.host.terminal.rows - 1) return false;
    // The bottom frame line is `╰─ <footer>`; REVIEW_ACTION starts at column 4 (1-based).
    return event.col >= 3 && event.col <= 2 + visibleWidth(REVIEW_ACTION);
  }

  #footerLine(width: number): string {
    if (this.#notice !== undefined) return truncateToWidth(this.#style("error", this.#notice), Math.max(1, width));
    if (this.#sending) return truncateToWidth(this.#style("muted", "sending…"), Math.max(1, width));
    const form =
      this.#focus !== "form" && this.#threads().some(thread => activeFormMessage(thread) !== undefined)
        ? " · ctrl-f ask form"
        : "";
    const hints =
      this.#focus === "threads"
        ? "↑/↓ select · enter or type to reply · tab pane · esc close"
        : this.#focus === "conversation"
          ? "↑/↓ scroll · pgup/pgdn page · home/end · tab pane · esc close"
          : this.#focus === "form"
            ? "↑/↓ move · tab fields · space pick · enter submit · esc back"
            : "enter send · shift+enter newline · esc leave";
    const action = this.#selected === undefined ? "" : `${this.#style("accent", REVIEW_ACTION)} `;
    return truncateToWidth(`${action}${this.#style("dim", hints + form)}`, Math.max(1, width));
  }
}

const VIM_LABELS: Record<VimMode, string> = {
  insert: "INSERT",
  normal: "NORMAL",
  visual: "VISUAL",
  "visual-line": "V-LINE",
  replace: "REPLACE",
};
