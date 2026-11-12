import { describe, expect, test, vi } from "bun:test";
import type { MarkdownTheme, Theme } from "@oh-my-pi/pi-tui";
import { ensureThemeSync, isFocusable, visibleWidth } from "@oh-my-pi/pi-tui";
import { setWordPredictionHost } from "@oh-my-pi/pi-tui/prompt/word-completion";
import {
  BoardView,
  cardIndexAt,
  type BoardViewDeps,
  type BoardViewHost,
  type BoardViewResult,
  type PaneFocus,
} from "../src/board-view";
import {
  applyEvent,
  buildCreateEvent,
  buildOpenEvent,
  buildPostEvent,
  buildReplyEvent,
  createBoard,
  formatFormInput,
  REVIEW_REQUEST,
  type BoardState,
} from "../src/state";
import { DEFAULT_COMPOSER_SETTINGS, type ComposerSettings } from "../src/composer";
import type { BoardStatusFacts, StatusSettings } from "../src/status";
import type { StreamSnapshot } from "../src/stream";

const identityMarkdown: MarkdownTheme = {
  heading: text => text,
  link: text => text,
  linkUrl: text => text,
  code: text => text,
  codeBlock: text => text,
  codeBlockBorder: text => text,
  quote: text => text,
  quoteBorder: text => text,
  hr: text => text,
  listBullet: text => text,
  bold: text => text,
  italic: text => text,
  strikethrough: text => text,
  underline: text => text,
};

// Only fg, symbol, and icon are exercised; the fake theme keeps rendered rows free of ANSI.
const GLYPHS: Record<string, string> = {
  "boxRound.topLeft": "╭",
  "boxRound.topRight": "╮",
  "boxRound.bottomLeft": "╰",
  "boxRound.bottomRight": "╯",
  "boxRound.horizontal": "─",
  "boxRound.vertical": "│",
  "boxSharp.teeDown": "┬",
  "boxSharp.teeUp": "┴",
  "boxSharp.teeLeft": "┤",
  "boxSharp.teeRight": "├",
};
const ICONS = {
  model: "⬢",
  folder: "📁",
  branch: "⑂",
  context: "◫",
  tokens: "🪙",
  throughput: "⚡",
  cost: "💲",
  time: "⏱",
  input: "⤵",
  output: "⤴",
  cache: "cache",
  git: "git",
  session: "🆔",
};
const identityTheme = {
  fg: (_color: string, text: string) => text,
  symbol: (key: string) => GLYPHS[key] ?? "",
  icon: ICONS,
} as unknown as Theme;
// HtmlFormDialog draws with pi-tui's global theme; the board supplies only its own panes.
ensureThemeSync();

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

interface HarnessOptions {
  board: BoardState;
  rows?: number;
  drafts?: Map<string, string>;
  initialThreadId?: string;
  initialFocus?: PaneFocus;
  saveDelayMs?: number;
  sendReply?: (id: string, text: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  sendForm?: (id: string, data: Record<string, unknown>) => Promise<{ ok: true } | { ok: false; error: string }>;
  stream?: () => StreamSnapshot;
  composer?: ComposerSettings;
  status?: () => BoardStatusFacts;
  statusSettings?: StatusSettings;
  cwd?: string;
  theme?: Theme;
}

interface Harness {
  view: BoardView;
  host: BoardViewHost;
  results: BoardViewResult[];
  saved: Array<[string, string]>;
  sent: Array<[string, string]>;
  sentForms: Array<[string, Record<string, unknown>]>;
  sizes: Array<{ width: number; height: number }>;
  renders: () => number;
}

function harness(options: HarnessOptions): Harness {
  let renders = 0;
  const results: BoardViewResult[] = [];
  const saved: Array<[string, string]> = [];
  const sent: Array<[string, string]> = [];
  const sentForms: Array<[string, Record<string, unknown>]> = [];
  const sizes: Array<{ width: number; height: number }> = [];
  const host: BoardViewHost = {
    terminal: { rows: options.rows ?? 40, columns: 120 },
    requestRender: () => {
      renders += 1;
    },
  };
  const deps: BoardViewDeps = {
    host,
    theme: options.theme ?? identityTheme,
    board: () => options.board,
    drafts: () => options.drafts ?? new Map(),
    stream: options.stream ?? (() => ({ blocks: [], active: false, updatedAt: undefined })),
    saveDraft: (id, text) => saved.push([id, text]),
    sendReply: (id, text) => {
      sent.push([id, text]);
      return options.sendReply ? options.sendReply(id, text) : Promise.resolve({ ok: true } as const);
    },
    sendForm: (id, data) => {
      sentForms.push([id, data]);
      return options.sendForm ? options.sendForm(id, data) : Promise.resolve({ ok: true } as const);
    },
    cwd: options.cwd ?? "/tmp/viboard",
    composer: options.composer ?? DEFAULT_COMPOSER_SETTINGS,
    status: options.status,
    statusSettings: options.statusSettings,
    done: result => results.push(result),
    initialThreadId: options.initialThreadId,
    initialFocus: options.initialFocus,
    saveDelayMs: options.saveDelayMs,
    markdownTheme: identityMarkdown,
    onConversationSizeChange: size => sizes.push(size),
  };
  const view = new BoardView(deps);
  view.focused = true;
  return { view, host, results, saved, sent, sentForms, sizes, renders: () => renders };
}

function plain(line: string): string {
  return line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
}

function inner(lines: readonly string[]): string[] {
  return lines.slice(1, -1);
}

function dividerColumn(lines: readonly string[]): number {
  const text = plain(lines[1]!);
  const unicode = text.indexOf("│", 1);
  return unicode >= 0 ? unicode : text.indexOf("|", 1);
}

function rightText(lines: readonly string[]): string {
  const divider = dividerColumn(lines);
  return inner(lines)
    .map(line => plain(line).slice(divider + 1, -1))
    .join("\n");
}

function leftText(lines: readonly string[]): string {
  const divider = dividerColumn(lines);
  return inner(lines)
    .map(line => plain(line).slice(1, divider))
    .join("\n");
}

function tabToForm(view: BoardView): void {
  for (let step = 0; step < 4 && view.focus !== "form"; step += 1) view.handleInput("\t");
  expect(view.focus).toBe("form");
}

describe("board view", () => {
  test("renders exactly the terminal height with the fullscreen frame and 40/60 split", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const h = harness({ board });
    const lines = h.view.render(120);
    expect(lines).toHaveLength(40);
    expect(lines[0]!.startsWith("╭")).toBe(true);
    expect(lines[0]).toContain("viboard");
    expect(lines[0]).toContain("┬");
    expect(lines.at(-1)!.startsWith("╰")).toBe(true);
    expect(lines.at(-1)).toContain("┴");
    const divider = dividerColumn(lines);
    expect(divider).toBeGreaterThan(0);
    expect(rightText(lines)).toContain("t1 · One");
    expect(leftText(lines)).toContain("Threads · 1 open");
    for (const line of inner(lines)) {
      expect(line.startsWith("│")).toBe(true);
      expect(line.endsWith("│")).toBe(true);
      expect(visibleWidth(line)).toBe(120);
    }
  });

  test("the left column splits the inner height 30/70", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const lines = harness({ board }).view.render(120);
    const body = inner(lines);
    const divider = dividerColumn(lines);
    const streamRow = body.findIndex(line => plain(line).slice(1, divider).includes("○ idle"));
    expect(streamRow).toBeGreaterThan(0);
    expect(streamRow / body.length).toBeGreaterThanOrEqual(0.25);
    expect(streamRow / body.length).toBeLessThanOrEqual(0.35);
    const inputRow = body.findIndex(line => plain(line).slice(divider + 1, -1).includes("/tmp/viboard"));
    expect(inputRow).toBeGreaterThan(streamRow);
    expect(plain(body[streamRow]!)).toContain("┤");
    expect(plain(body[inputRow]!)).toContain("├");
  });

  test("ascii symbol preset patches plain junctions", () => {
    const board = createBoard();
    open(board, "One", "first", 1_000);
    const ascii = {
      fg: (_color: string, text: string) => text,
      symbol: (key: string) => (key.includes("horizontal") ? "-" : key.includes("vertical") ? "|" : "+"),
      icon: ICONS,
    } as unknown as Theme;
    const lines = harness({ board, theme: ascii }).view.render(120);
    const body = inner(lines);
    const divider = dividerColumn(lines);
    const streamRow = body.findIndex(line => plain(line).slice(1, divider).includes("○ idle"));
    const inputRow = body.findIndex(line => plain(line).slice(divider + 1, -1).includes("/tmp/viboard"));
    expect(lines[0]).toContain("+");
    expect(lines.at(-1)).toContain("+");
    expect(plain(body[streamRow]!)[divider]).toBe("+");
    expect(plain(body[inputRow]!)[divider]).toBe("+");
    expect(lines.join("\n")).not.toMatch(/[┬┴├┤]/);
  });

  test("reports the conversation markdown body size and notifies only on change", () => {
    const board = createBoard();
    open(board, "One", "first", 10);
    const h = harness({ board });
    expect(h.view.conversationSize).toBeUndefined();
    h.view.render(120);
    expect(h.view.conversationSize).toEqual({ width: 67, height: 25 });
    expect(h.sizes).toEqual([{ width: 67, height: 25 }]);
    h.view.render(120);
    expect(h.sizes).toHaveLength(1);
    h.view.render(60);
    expect(h.view.conversationSize).toEqual({ width: 30, height: 25 });
    expect(h.sizes).toEqual([
      { width: 67, height: 25 },
      { width: 30, height: 25 },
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
    expect(h.view.selectedThreadId).toBe("t2");
    h.view.handleInput("\x1b[B");
    expect(h.view.selectedThreadId).toBe("t1");
    expect(h.view.render(120).some(line => line.includes("▸ One"))).toBe(true);
  });

  test("each thread keeps its own draft and switching flushes the previous one", () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const t2 = open(board, "Two", "second", 11);
    const drafts = new Map([
      [t1, "draft one"],
      [t2, "draft two"],
    ]);
    const h = harness({ board, drafts, initialThreadId: t2, initialFocus: "input", saveDelayMs: 100_000 });
    expect(h.view.render(120).join("\n")).toContain("draft two");
    h.view.handleInput("!");
    h.view.handleInput("\x1b");
    h.view.handleInput("\x1b[B");
    expect(h.view.selectedThreadId).toBe(t1);
    expect(h.saved).toEqual([[t2, "draft two!"]]);
    expect(h.view.render(120).join("\n")).toContain("draft one");
  });

  test("the selected thread's form renders over the stream pane, not the input pane", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, FORM_HTML);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input" });
    const lines = h.view.render(120);
    const full = lines.join("\n");
    const input = rightText(lines);
    expect(h.view.focus).toBe("input");
    expect(full).toContain("Which database?");
    expect(full).toContain("SQLite");
    expect(full).toContain("Postgres");
    expect(input).not.toContain("SQLite");
    expect(lines).toHaveLength(40);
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

  test("a form inside message text renders over the stream pane and not as markup", () => {
    const board = createBoard();
    const t1 = open(board, "One", `Pick one:\n\n${FORM_HTML}`, 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input" });
    const lines = h.view.render(120);
    const full = lines.join("\n");
    expect(h.view.focus).toBe("input");
    expect(full).toContain("Which database?");
    expect(full).toContain("SQLite");
    expect(full).toContain("Postgres");
    expect(rightText(lines)).not.toContain("Postgres");
    expect(full).not.toContain("<form>");
    expect(leftText(lines)).toContain("[form]");
  });

  test("auto-open focuses the form when the operator was in threads", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, FORM_HTML);
    const h = harness({ board, initialThreadId: t1, initialFocus: "threads" });
    const lines = h.view.render(120);
    expect(h.view.focus).toBe("form");
    expect(leftText(lines)).toContain("Stream · ask form");
  });

  test("thread switch hides the old form and paints the new active form", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, FORM_HTML);
    const t2 = open(board, "Two", "plain", 11);
    const h = harness({ board, initialThreadId: t1, initialFocus: "threads" });
    expect(h.view.render(120).join("\n")).toContain("Which database?");
    h.view.handleInput("\x1b");
    h.view.handleInput("\x1b");
    h.view.handleInput("\x1b[A");
    const plain = h.view.render(120).join("\n");
    expect(h.view.selectedThreadId).toBe(t2);
    expect(plain).not.toContain("Which database?");
    expect(plain).not.toContain("Stream · ask form");
    h.view.handleInput("\x1b[<0;4;7M");
    const back = h.view.render(120).join("\n");
    expect(h.view.selectedThreadId).toBe(t1);
    expect(back).toContain("Which database?");
    expect(back).toContain("Stream · ask form");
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
    expect(full).not.toContain("Stream · ask form");
  });

  test("typing while a form is active appends the form note and keeps the form", () => {
    const board = createBoard();
    const t1 = open(board, "One", "Which?", 10, FORM_HTML);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input" });
    h.view.render(120);
    h.view.handleInput("use sqlite instead");
    h.view.handleInput("\r");
    expect(h.sent).toEqual([[t1, formatFormInput("use sqlite instead")]]);
    expect(h.view.render(120).join("\n")).toContain("Which database?");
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
    open(board, "One", "plain", 10);
    const h = harness({ board, initialFocus: "threads" });
    h.view.render(120);
    h.view.handleInput("\x06");
    expect(h.view.render(120).join("\n")).toContain("no active form in the open threads");
  });

  test("ctrl-r records and sends the review request", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "threads" });
    h.view.render(120);
    h.view.handleInput("\x12");
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    expect(h.sent).toEqual([[t1, REVIEW_REQUEST]]);
  });

  test("submitted replies enter the editor history", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "input", saveDelayMs: 0 });
    h.view.render(120);
    h.view.handleInput("hello");
    h.view.handleInput("\r");
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    h.view.handleInput("\x1b[A");
    expect(rightText(h.view.render(120))).toContain("hello");
  });

  test("clicking the framed footer action requests review", async () => {
    const board = createBoard();
    const t1 = open(board, "One", "first", 10);
    const h = harness({ board, initialThreadId: t1, initialFocus: "threads" });
    h.view.render(120);
    h.view.handleInput("\x1b[<0;4;40M");
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    expect(h.sent).toEqual([[t1, REVIEW_REQUEST]]);
    h.view.handleInput("\x1b[<0;30;40M");
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    expect(h.sent).toHaveLength(1);
  });

  test("a created thread shows the operator turn and focuses the input for the first reply", () => {
    const board = createBoard();
    const id = create(board, "Fresh topic", 10);
    const h = harness({ board, initialThreadId: id, initialFocus: "input" });
    const text = h.view.render(120).join("\n");
    expect(h.view.selectedThreadId).toBe(id);
    expect(h.view.focus).toBe("input");
    expect(text).toContain("Fresh topic");
    expect(text).toContain("You: Fresh topic");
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
    expect(h.view.focus).toBe("threads");
    h.view.handleInput("\t");
    h.view.handleInput("\t");
    expect(h.view.focus).toBe("input");
    h.view.handleInput("reply");
    h.view.handleInput("\t");
    expect(h.view.focus).toBe("input");
    h.view.handleInput("\x1b[Z");
    expect(h.view.focus).toBe("conversation");
  });

  test("input title shows vim mode and the stream strip shows model and context", () => {
    const board = createBoard();
    create(board, "Fresh", 10);
    const h = harness({
      board,
      initialFocus: "input",
      composer: { ...DEFAULT_COMPOSER_SETTINGS, vimMode: true, vimModeDisplay: "text" },
      status: () => ({
        cwd: "/tmp/viboard",
        model: "demo-model",
        contextPercent: 42,
        contextWindow: 200_000,
        contextTokens: 84_000,
      }),
    });
    const lines = h.view.render(120);
    expect(rightText(lines)).toContain("Input · INSERT");
    expect(leftText(lines)).toContain("demo-model");
    expect(leftText(lines)).toContain("42.0%/200K");
    expect(rightText(lines)).not.toContain("demo-model");
    expect(lines[0]).not.toContain("demo-model");
  });

  test("orch plus Tab completes a magic keyword in the editor", async () => {
    const board = createBoard();
    create(board, "Fresh", 10);
    const h = harness({ board, initialFocus: "input" });
    h.view.render(120);
    h.view.handleInput("orch");
    h.view.handleInput("\t");
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    h.view.render(120);
    h.view.handleInput("\t");
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    expect(rightText(h.view.render(120))).toContain("orchestrate");
  });

  test("large paste renders a staged chip on the input pane", () => {
    const board = createBoard();
    create(board, "Fresh", 10);
    const h = harness({ board, initialFocus: "input" });
    h.view.render(120);
    const paste = `\x1b[200~${Array.from({ length: 12 }, (_, index) => `line ${index}`).join("\n")}\x1b[201~`;
    h.view.handleInput(paste);
    const full = h.view.render(120).join("\n");
    expect(full).toContain("staged:");
    expect(full).toContain("12 lines");
    expect(full).not.toContain("line 11");
  });

  test("a staged paste saves its expanded text as the draft", () => {
    const board = createBoard();
    const id = create(board, "Fresh", 10);
    const h = harness({ board, initialThreadId: id, initialFocus: "input", saveDelayMs: 0 });
    h.view.render(120);
    const paste = `\x1b[200~${Array.from({ length: 12 }, (_, index) => `line ${index}`).join("\n")}\x1b[201~`;
    h.view.handleInput(paste);
    expect(h.saved.at(-1)?.[0]).toBe(id);
    expect(h.saved.at(-1)?.[1]).toContain("line 11");
  });

  test("stream pane renders the live rate and turn summary", () => {
    const board = createBoard();
    create(board, "Fresh", 10);
    const h = harness({
      board,
      initialFocus: "input",
      stream: () => ({
        active: false,
        updatedAt: 1,
        blocks: [{ id: 1, kind: "text", text: "done" }],
        rate: 42.5,
        turn: "1.0s · 30 tok this turn",
      }),
    });
    const full = h.view.render(120).join("\n");
    expect(full).toContain("Stream · 42.5 tok/s");
    expect(full).not.toContain("⚡ 42.5 tok/s");
    expect(full).not.toContain("Stream · idle");
    expect(full).toContain("1.0s · 30 tok this turn");
  });

  test("a blurred board emits no cursor marker", () => {
    const board = createBoard();
    create(board, "Fresh", 10);
    const h = harness({ board, initialFocus: "input" });
    h.view.focused = false;
    expect(h.view.render(120).join("\n")).not.toContain("\x1b_pi:c\x07");
    h.view.focused = true;
    expect(h.view.render(120).join("\n")).toContain("\x1b_pi:c\x07");
  });

  test("input pane puts ghost text at the hardware cursor without an extra cell", async () => {
    setWordPredictionHost(() => ({
      complete: async (_before, prefix) => (prefix === "he" ? "llo" : null),
      feedback: () => {},
    }));
    try {
      const board = createBoard();
      create(board, "Fresh", 10);
      const h = harness({ board, initialFocus: "input" });
      expect(isFocusable(h.view)).toBe(true);
      h.view.setUseTerminalCursor(true);
      h.view.render(120);
      h.view.handleInput("he");
      h.view.render(120);
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      const input = rightText(h.view.render(120)).replace(/\x1b_pi:c\x07/g, "");
      expect(input).toContain("hello");
    } finally {
      setWordPredictionHost(undefined);
    }
  });

  test("input pane has no editor border", () => {
    const board = createBoard();
    create(board, "Fresh", 10);
    const h = harness({ board, initialFocus: "input" });
    const input = rightText(h.view.render(120));
    expect(input).toContain("Input");
    for (const line of input.split("\n")) {
      expect(line.trimStart().startsWith("╭")).toBe(false);
      expect(line.trimStart().startsWith("│")).toBe(false);
      expect(line.trimStart().startsWith("╰")).toBe(false);
    }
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
    const h = harness({ board });
    h.view.render(120);
    expect(h.view.selectedThreadId).toBe("t2");
    h.view.handleInput("\x1b[<0;4;7M");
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
    expect(text).toContain("Agent");
    expect(text).toContain("You");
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

  test("dispose flushes a pending draft exactly once", () => {
    const board = createBoard();
    const id = open(board, "One", "first", 10);
    const drafts = new Map([[id, "start"]]);
    const h = harness({ board, drafts, initialThreadId: id, initialFocus: "input", saveDelayMs: 100_000 });
    h.view.render(120);
    h.view.handleInput("!");
    h.view.dispose();
    expect(h.saved).toEqual([[id, "start!"]]);
    h.view.dispose();
    expect(h.saved).toHaveLength(1);
  });

  test("the draft debounce saves after the configured pause", () => {
    vi.useFakeTimers();
    try {
      const board = createBoard();
      const id = open(board, "One", "first", 10);
      const h = harness({ board, initialThreadId: id, initialFocus: "input", saveDelayMs: 100 });
      h.view.render(120);
      h.view.handleInput("x");
      vi.advanceTimersByTime(99);
      expect(h.saved).toHaveLength(0);
      vi.advanceTimersByTime(1);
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
      saveDelayMs: 100_000,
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
      saveDelayMs: 100_000,
      sendReply: () => pending,
    });
    h.view.render(120);
    h.view.handleInput("hi");
    h.view.handleInput("\r");
    finish({ ok: false, error: "viboard: could not deliver the reply (boom); text kept." });
    await pending;
    await Promise.resolve();
    const lines = h.view.render(120).join("\n");
    expect(lines).toContain("boom");
    expect(lines).toContain("hi");
    expect(h.saved).toContainEqual([id, "hi"]);
  });

  test("card index maps viewport rows through the scroll offset", () => {
    expect(cardIndexAt(17, 0)).toBe(4);
    expect(cardIndexAt(17, 4)).toBe(5);
  });

  test("six threads: five downs reveal the last card and a click selects it", () => {
    const board = createBoard();
    for (let index = 1; index <= 6; index++) open(board, `T${index}`, `message ${index}`, 9 + index);
    const h = harness({ board });
    h.view.render(120);
    for (let index = 0; index < 5; index++) h.view.handleInput("\x1b[B");
    expect(h.view.selectedThreadId).toBe("t1");
    const lines = h.view.render(120);
    expect(lines.join("\n")).toContain("▸ T1");
    h.view.handleInput("\x1b[<0;4;19M");
    expect(h.view.selectedThreadId).toBe("t1");
  });
});
