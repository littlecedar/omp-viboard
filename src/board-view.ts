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
  Editor,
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
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@oh-my-pi/pi-tui";
import { HtmlFormDialog } from "@oh-my-pi/pi-tui/html-form/dialog";
import { parseHtmlForm } from "@oh-my-pi/pi-tui/html-form/parse";
import {
  lastMessage,
  latestFormMessage,
  normalizeMessage,
  orderedOpenThreads,
  sanitizeText,
  type BoardState,
  type ConversationSize,
  type Message,
  type Thread,
} from "./state";
import type { StreamSnapshot } from "./stream";

export type PaneFocus = "threads" | "conversation" | "input" | "form";
export type BoardViewResult = { kind: "close" };
export type StyleFn = (color: "accent" | "muted" | "dim" | "border" | "error" | "warning", text: string) => string;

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
  return `${label}: ${collapse(sanitizeText(message.text))}`;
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
      const mark = `${thread.id}:${index}`;
      let markdown = marks.get(mark);
      if (!markdown) {
        markdown = new Markdown(sanitizeText(message.text), 0, 0, markdownTheme);
        marks.set(mark, markdown);
      }
      for (const line of markdown.render(bodyWidth)) lines.push(`  ${line}`);
    }
    if (message.author === "director" && message.html) lines.push(style("muted", "  [form]"));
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
    lines.push(style("muted", " no output yet"));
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

/** Fullscreen four-pane board: threads, stream, conversation, input. */
export class BoardView implements Component {
  readonly #deps: BoardViewDeps;
  readonly #style: StyleFn;
  readonly #saveDelayMs: number;
  readonly #markdownTheme: MarkdownTheme;
  readonly #editor: Editor;
  readonly #root: Stack;
  readonly #threadsView: ScrollView;
  readonly #conversationView: ScrollView;
  readonly #streamView: ScrollView;
  readonly #right: Stack;
  readonly #rule: (width: number) => string[];
  readonly #conversationPane: Pane;
  readonly #inputPane: Pane;

  #selected: string | undefined;
  #focus: PaneFocus;
  #notice: string | undefined;
  #sending = false;
  #saveTimer: Timer | undefined;
  #dirtyText: string | undefined;
  #loadingDraft = false;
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
  #formLayout = false;
  #formLayoutRows = 0;

  constructor(deps: BoardViewDeps) {
    this.#deps = deps;
    this.#style = (color, text) => deps.theme.fg(color, text);
    this.#saveDelayMs = Math.max(0, Math.floor(deps.saveDelayMs ?? 800));
    this.#markdownTheme = deps.markdownTheme ?? getMarkdownTheme();
    this.#selected = deps.initialThreadId;
    this.#focus = deps.initialFocus ?? "threads";
    this.#editor = new Editor(deps.editorTheme ?? getEditorTheme());
    this.#editor.setBorderStyle("borderless");
    this.#editor.setPaddingX(1);
    this.#editor.setPromptGutter("> ");
    this.#editor.placeholder = () => "Reply to this thread";
    this.#editor.focused = this.#focus === "input";
    this.#editor.onSubmit = text => {
      void this.#send(text);
    };
    this.#editor.onChange = text => {
      if (this.#loadingDraft) return;
      this.#dirtyText = text;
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

    this.#rule = (width: number) => [this.#style("border", "─".repeat(Math.max(0, width)))];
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
      title: () => `Stream · ${this.#deps.stream().active ? "streaming" : "idle"}`,
      focused: () => false,
      style: this.#style,
      body: (width, height) => this.#renderStream(width, height),
      onMouse: event => this.#scrollMouse(this.#streamView, event),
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
      title: () => (this.#formVisible && this.#form ? "Input · form" : "Input"),
      focused: () => this.#focus === "input" || this.#focus === "form",
      style: this.#style,
      body: (width, height) => {
        if (this.#formVisible && this.#form) return this.#form.render(width);
        this.#editor.setMaxHeight(height);
        return this.#editor.render(width);
      },
      onMouse: event => {
        if (!event.leftClick || !this.#thread()) return false;
        this.#focus = this.#formVisible && this.#form ? "form" : "input";
        this.#deps.host.requestRender();
        return true;
      },
    });

    const left = new Stack({
      children: [
        { content: threads, grow: 1 },
        { content: this.#rule, height: 1 },
        { content: stream, grow: 1 },
      ],
    });
    this.#right = new Stack({
      children: [
        { content: this.#conversationPane, grow: 7 },
        { content: this.#rule, height: 1 },
        { content: this.#inputPane, grow: 3 },
      ],
    });
    this.#formLayoutRows = this.#deps.host.terminal.rows;
    const split = new SplitPane({
      left,
      right: this.#right,
      leftSize: { ratio: 0.4, min: 24 },
      rightMinWidth: 24,
      divider: () => this.#style("border", "│"),
    });
    this.#root = new Stack({
      children: [
        { content: split, grow: 1 },
        { content: (width: number) => [this.#footerLine(width)], height: 1 },
      ],
    });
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

  invalidate(): void {
    this.#deps.host.requestRender();
  }

  dispose(): void {
    this.#flushDraft();
    this.#cancelSave();
    this.#form?.dispose();
    this.#form = undefined;
  }

  render(width: number): readonly string[] {
    this.#resolveSelection();
    this.#syncForm();
    this.#syncFormLayout();
    this.#editor.focused = this.#focus === "input";
    if (this.#form) this.#form.focused = this.#focus === "form";
    this.#root.setHeight(Math.max(1, Math.floor(this.#deps.host.terminal.rows)));
    return this.#root.render(Math.max(1, width));
  }

  handleInput(data: string): void {
    if (data.startsWith("\x1b[<")) {
      routeSgrMouseInput(data, event => {
        this.#root.routeMouse(event, event.row, event.col);
        this.#deps.host.requestRender();
        return true;
      });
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
    if (matchesKey(data, "tab") || matchesKey(data, "shift+tab")) {
      if (this.#focus === "form") {
        this.#form?.handleInput(data);
        this.#deps.host.requestRender();
        return;
      }
      const order = this.#focusOrder();
      const step = matchesKey(data, "shift+tab") ? -1 : 1;
      const at = order.indexOf(this.#focus);
      const next = order[(at + step + order.length) % order.length]!;
      this.#focus = next;
      if (next === "form") this.#formVisible = true;
      if (next === "input") this.#formVisible = false;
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
    this.#sending = true;
    this.#notice = undefined;
    this.#deps.host.requestRender();
    const result = await this.#deps.sendReply(threadId, normalized.text);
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
    const message = thread ? latestFormMessage(thread) : undefined;
    if (!thread || !message) {
      if (this.#form) {
        this.#form.dispose();
        this.#form = undefined;
      }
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
    ensureThemeSync();
    this.#form = new HtmlFormDialog(parseHtmlForm(message.html!), {
      title: "Form",
      tui: this.#deps.host,
      onSubmit: data => {
        void this.#submitForm(data);
      },
      onCancel: () => {
        this.#leaveForm();
        this.#deps.host.requestRender();
      },
    });
    this.#formVisible = true;
    if (this.#focus === "input") this.#focus = "form";
  }

  #syncFormLayout(): void {
    const rows = Math.max(1, Math.floor(this.#deps.host.terminal.rows));
    const form = this.#formVisible && this.#form !== undefined;
    if (form === this.#formLayout && rows === this.#formLayoutRows) return;
    this.#formLayout = form;
    this.#formLayoutRows = rows;
    if (form) {
      const inputHeight = Math.max(1, Math.min(rows - 1, Math.floor(rows * 0.7) + 1));
      this.#right.setChildren([
        { content: this.#conversationPane, grow: 1 },
        { content: this.#rule, height: 1 },
        { content: this.#inputPane, height: inputHeight },
      ]);
    } else {
      this.#right.setChildren([
        { content: this.#conversationPane, grow: 7 },
        { content: this.#rule, height: 1 },
        { content: this.#inputPane, grow: 3 },
      ]);
    }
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

  #footerLine(width: number): string {
    if (this.#notice !== undefined) return truncateToWidth(this.#style("error", this.#notice), Math.max(1, width));
    if (this.#sending) return truncateToWidth(this.#style("muted", "sending…"), Math.max(1, width));
    const form = this.#form && this.#focus !== "form" ? " · tab form" : "";
    const hints =
      this.#focus === "threads"
        ? "↑/↓ select · enter or type to reply · tab pane · esc close"
        : this.#focus === "conversation"
          ? "↑/↓ scroll · pgup/pgdn page · home/end · tab pane · esc close"
          : this.#focus === "form"
            ? "↑/↓ move · tab fields · space pick · enter submit · esc back"
            : "enter send · shift+enter newline · esc leave";
    return truncateToWidth(this.#style("dim", hints + form), Math.max(1, width));
  }
}
