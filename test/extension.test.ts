import { describe, expect, test } from "bun:test";
import type { ExtensionAPI, ExtensionContext, ExtensionUIContext } from "@oh-my-pi/pi-coding-agent";
import type { Theme } from "@oh-my-pi/pi-tui";
import viboardExtension, { VIBOARD_ACK_PROMPT_MARKER, VIBOARD_PROMPT, VIBOARD_PROMPT_MARKER } from "../src/extension";
import type { BoardView, BoardViewResult } from "../src/board-view";
import { DEFAULT_COMPOSER_SETTINGS } from "../src/composer";
import { DEFAULT_STATUS_SETTINGS, type BoardUsage } from "../src/status";
import { DRAFT_TYPE, EVENT_TYPE, REVIEW_REQUEST } from "../src/state";

interface ViboardParams {
  action: string;
  title?: string;
  thread?: string;
  text?: string;
  html?: string;
}

interface ToolResult {
  content: Array<{ type: string; text: string }>;
  details: { action?: string; id?: string; open?: number; error?: string };
}

interface FakeTool {
  name: string;
  defaultInactive?: boolean;
  renderCall: (args: ViboardParams, options: unknown, theme: Theme) => { render(width: number): readonly string[] };
  describeCall: (args: ViboardParams) => { tool?: { title?: string; target?: string } };
  loadMode?: string;
  approval?: string;
  description: string;
  execute: (
    id: string,
    params: ViboardParams,
    signal?: unknown,
    update?: unknown,
    ctx?: ExtensionContext,
  ) => Promise<ToolResult>;
}

interface StoredEvent {
  kind?: string;
  id?: string;
  title?: string;
  text?: string;
  html?: string;
  data?: unknown;
}

function chain() {
  const schema: Record<string, unknown> = {};
  schema.optional = () => schema;
  schema.describe = () => schema;
  return schema;
}

const zodStub = { object: () => chain(), enum: () => chain(), string: () => chain() };

interface FakePi {
  tools: FakeTool[];
  commands: Map<string, { handler: (args: string, ctx: ExtensionContext) => Promise<void> }>;
  handlers: Map<string, (event: unknown, ctx: ExtensionContext) => unknown>;
  entries: Array<{ customType: string; data: unknown }>;
  sent: Array<{ text: string; options?: unknown }>;
  active: string[];
  setActiveCalls: string[][];
  execCalls: Array<{ command: string; args: string[]; cwd?: string }>;
  exec?: (command: string, args: string[]) => Promise<{ stdout: string; stderr: string; code: number; killed: boolean }>;
  logger: { warn: string[]; debug: string[] };
  appendError?: Error;
  sendError?: Error;
  sendGate?: Promise<void>;
  api: ExtensionAPI;
}

function fakePi(): FakePi {
  const fake: FakePi = {
    tools: [],
    commands: new Map(),
    handlers: new Map(),
    entries: [],
    sent: [],
    active: ["read", "todo", "vibe_spawn"],
    setActiveCalls: [],
    execCalls: [],
    logger: { warn: [], debug: [] },
    api: {} as ExtensionAPI,
  };
  const api = {
    logger: {
      warn: (message: string) => fake.logger.warn.push(message),
      debug: (message: string) => fake.logger.debug.push(message),
      info: () => {},
      error: () => {},
    },
    zod: zodStub,
    setLabel: () => {},
    getActiveTools: () => [...fake.active],
    exec: async (command: string, args: string[], options?: { cwd?: string }) => {
      fake.execCalls.push({ command, args, cwd: options?.cwd });
      if (fake.exec) return fake.exec(command, args);
      return { stdout: "", stderr: "", code: 1, killed: false };
    },
    setActiveTools: async (names: string[]) => {
      fake.active = [...names];
      fake.setActiveCalls.push([...names]);
    },
    registerTool: (tool: FakeTool) => fake.tools.push(tool),
    registerCommand: (name: string, options: { handler: (args: string, ctx: ExtensionContext) => Promise<void> }) =>
      fake.commands.set(name, options),
    on: (event: string, handler: (event: unknown, ctx: ExtensionContext) => unknown) =>
      fake.handlers.set(event, handler),
    appendEntry: (customType: string, data: unknown) => {
      if (fake.appendError) throw fake.appendError;
      fake.entries.push({ customType, data });
    },
    sendUserMessage: async (text: string, options?: unknown) => {
      if (fake.sendError) throw fake.sendError;
      if (fake.sendGate) await fake.sendGate;
      fake.sent.push({ text, options });
    },
  };
  fake.api = api as unknown as ExtensionAPI;
  return fake;
}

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
};
const identityTheme = {
  fg: (_color: string, text: string) => text,
  bold: (text: string) => text,
  symbol: (key: string) => GLYPHS[key] ?? "",
  icon: ICONS,
} as unknown as Theme;
const fakeKeybindings = { matches: () => false };

interface Driven {
  view: BoardView;
  done: (result: BoardViewResult) => void;
}

type CustomAction = BoardViewResult | undefined | ((driven: Driven) => Promise<BoardViewResult | undefined>);

interface FakeCtxOptions {
  kind?: "main" | "sub";
  hasUI?: boolean;
  mode?: "tui" | "rpc";
  vibe?: boolean;
  actions?: CustomAction[];
  inputs?: Array<string | undefined>;
  modeSetFailure?: { code: "busy" | "conflict" | "disabled" | "invalid_request"; message: string };
  settings?: (cwd: string) => Promise<Record<string, unknown>>;
  usage?: BoardUsage;
  sessionName?: string;
  contextUsage?: { tokens: number; contextWindow: number; percent: number };
  subscription?: boolean;
}

interface CustomOptions {
  overlay?: boolean;
  overlayOptions?: unknown;
}

interface FakeCtx {
  ctx: ExtensionContext;
  widget: Array<{ content: unknown; options: unknown }>;
  notes: Array<{ message: string; type?: string }>;
  customCalls: number;
  customOptions: CustomOptions[];
  renders: number;
  actions: CustomAction[];
  modeSetCalls: Array<{ mode: string; action: string }>;
}

const ZERO_USAGE: BoardUsage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  orchestrationInput: 0,
  orchestrationOutput: 0,
  orchestrationCacheRead: 0,
  premiumRequests: 0,
  cost: 0,
  subagentCost: 0,
};

function fakeCtx(pi: FakePi, options: FakeCtxOptions = {}): FakeCtx {
  const actions = [...(options.actions ?? [])];
  let vibe = options.vibe !== false;
  const inputs = [...(options.inputs ?? [])];
  const modeState = () => ({
    plan: { status: "inactive" },
    vibe: { status: vibe ? "active" : "inactive" },
    goal: { status: "inactive" },
    loop: { status: "inactive" },
  });
  const result: FakeCtx = {
    ctx: undefined as unknown as ExtensionContext,
    widget: [],
    notes: [],
    customCalls: 0,
    customOptions: [],
    renders: 0,
    actions,
    modeSetCalls: [],
  };
  // Fake UI implements only the surfaces under test; the casts keep the fake small.
  const ui = {
    setWidget: (_key: string, content: unknown, widgetOptions: unknown) => {
      result.widget.push({ content, options: widgetOptions });
    },
    notify: (message: string, type?: string) => result.notes.push({ message, type }),
    input: async () => inputs.shift(),
    custom: async (
      factory: (
        tui: unknown,
        theme: Theme,
        keybindings: unknown,
        done: (value: BoardViewResult | undefined) => void,
      ) => unknown,
      customOptions: CustomOptions,
    ) => {
      result.customCalls += 1;
      result.customOptions.push(customOptions);
      const next = actions.shift();
      if (next === undefined) return undefined;
      if (typeof next !== "function") return next;
      const { promise, resolve } = Promise.withResolvers<BoardViewResult | undefined>();
      const tui = {
        terminal: { rows: 40, columns: 120 },
        requestRender: () => {
          result.renders += 1;
        },
      };
      const view = (await factory(tui, identityTheme, fakeKeybindings, value => resolve(value))) as BoardView;
      view.focused = true;
      resolve(await next({ view, done: value => resolve(value) }));
      return promise;
    },
  } as unknown as ExtensionUIContext;
  const ctx = {
    agent: { kind: options.kind ?? "main", id: "Main" },
    hasUI: options.hasUI ?? true,
    mode: options.mode ?? "tui",
    cwd: "/tmp/viboard",
    sessionModes: {
      getState: () => modeState(),
      set: async (request: { mode: string; action: string }) => {
        result.modeSetCalls.push(request);
        if (options.modeSetFailure) {
          return { ok: false, ...options.modeSetFailure, state: modeState() };
        }
        const changed = !vibe;
        vibe = true;
        return { ok: true, changed, state: modeState() };
      },
    },
    sessionManager: {
      getBranch: () => pi.entries.map(entry => ({ type: "custom", customType: entry.customType, data: entry.data })),
      getUsageStatistics: () => options.usage ?? ZERO_USAGE,
      getSessionName: () => options.sessionName,
    },
    getContextUsage: () => options.contextUsage,
    modelRegistry: { isUsingSubscription: () => options.subscription ?? false },
    ui,
  } as unknown as ExtensionContext;
  result.ctx = ctx;
  return result;
}

function setup(options: FakeCtxOptions = {}) {
  const pi = fakePi();
  const fake = fakeCtx(pi, options);
  viboardExtension(pi.api, {
    settings: options.settings ?? (async () => ({})),
    composer: async () => DEFAULT_COMPOSER_SETTINGS,
    statusSettings: async () => DEFAULT_STATUS_SETTINGS,
  });
  const tool = pi.tools[0];
  const command = pi.commands.get("viboard")!;
  return { pi, fake, tool, command };
}

function stored(pi: FakePi, index: number): StoredEvent {
  const data = pi.entries[index].data;
  if (typeof data !== "object" || data === null) throw new Error("bad stored event");
  return data as StoredEvent;
}

/** Select the form-bearing thread t1, enter its inline form pane, and submit the first field's preselected answer. */
async function submitFormFromBoard(view: BoardView, label: string): Promise<void> {
  view.render(120);
  view.handleInput("\x1b");
  // Threads sharing a millisecond sort by id; probe both directions instead of assuming a card order.
  if (view.selectedThreadId !== "t1") view.handleInput("\x1b[B");
  if (view.selectedThreadId !== "t1") view.handleInput("\x1b[A");
  view.render(120);
  for (let step = 0; step < 4 && view.focus !== "form"; step += 1) view.handleInput("\t");
  expect(view.selectedThreadId).toBe("t1");
  expect(view.focus).toBe("form");
  expect(view.render(120).join("\n")).toContain(label);
  view.handleInput("\t");
  view.handleInput("\r");
  // sendForm settles through nested awaits; drain microtasks instead of waiting on a wall-clock timer.
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
}

const startEvent = { type: "before_agent_start", reason: "prompt", prompt: "", systemPrompt: [] as string[] };

describe("registration", () => {
  test("registers one inactive essential tool and the command", () => {
    const { pi, tool, command } = setup();
    expect(pi.tools).toHaveLength(1);
    expect(tool.name).toBe("viboard");
    expect(tool.defaultInactive).toBe(true);
    expect(tool.loadMode).toBe("essential");
    expect(tool.approval).toBe("read");
    expect(tool.description).toContain("plain, human language for a non-expert");
    expect(tool.description).toContain("Ask forms open automatically over the stream pane");
    expect(command).toBeDefined();
  });
});

describe("activation", () => {
  test("before_agent_start adds viboard once while vibe is active", async () => {
    const { pi } = setup();
    const ctx = fakeCtx(pi).ctx;
    await pi.handlers.get("before_agent_start")!(startEvent, ctx);
    expect(pi.active).toEqual(["read", "todo", "vibe_spawn", "viboard"]);
    expect(pi.setActiveCalls).toHaveLength(1);
    await pi.handlers.get("before_agent_start")!(startEvent, ctx);
    expect(pi.setActiveCalls).toHaveLength(1);
    expect(pi.logger.debug.some(line => line.includes("active"))).toBe(true);
  });

  test("before_agent_start removes viboard when vibe is inactive", async () => {
    const { pi } = setup({ vibe: false });
    const ctx = fakeCtx(pi, { vibe: false }).ctx;
    pi.active.push("viboard");
    await pi.handlers.get("before_agent_start")!(startEvent, ctx);
    expect(pi.active).toEqual(["read", "todo", "vibe_spawn"]);
  });

  test("mode_changed syncs the same way and subagents are skipped", async () => {
    const { pi } = setup();
    const ctx = fakeCtx(pi).ctx;
    await pi.handlers.get("mode_changed")!({}, ctx);
    expect(pi.active).toContain("viboard");
    const sub = fakeCtx(pi, { kind: "sub" }).ctx;
    await pi.handlers.get("mode_changed")!({}, sub);
    expect(pi.active).toContain("viboard");
    expect(pi.setActiveCalls).toHaveLength(1);
  });
});

describe("session reload", () => {
  test("session_start rebuilds the board and sets the widget", async () => {
    const { pi } = setup();
    pi.entries.push({
      customType: EVENT_TYPE,
      data: { v: 1, kind: "open", id: "t1", title: "One", text: "first", at: 10 },
    });
    const fake = fakeCtx(pi);
    await pi.handlers.get("session_start")!({}, fake.ctx);
    expect(fake.widget.at(-1)!.content).toEqual(["viboard · 1 thread · /viboard to open", " t1 * One"]);
    expect(fake.widget.at(-1)!.options).toEqual({ placement: "aboveEditor" });
  });

  test("session_start rebuilds an operator-created thread", async () => {
    const { pi } = setup();
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "create", id: "t1", title: "Fresh", at: 10 } });
    const fake = fakeCtx(pi);
    await pi.handlers.get("session_start")!({}, fake.ctx);
    expect(fake.widget.at(-1)!.content).toEqual(["viboard · 1 thread · /viboard to open", " t1   Fresh"]);
  });

  test("session_start in a subagent does nothing", async () => {
    const { pi } = setup();
    const fake = fakeCtx(pi, { kind: "sub" });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    expect(fake.widget).toHaveLength(0);
    expect(pi.entries).toHaveLength(0);
  });
});

describe("tool actions", () => {
  test("open queues a thread and does not send a user message", async () => {
    const { pi, tool, fake } = setup();
    const result = await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    expect(result.content[0].text).toContain("Keep working");
    expect(result.content[0].text).toContain("Do not poll");
    expect(result.details.open).toBe(1);
    expect(pi.sent).toHaveLength(0);
    expect(pi.entries).toHaveLength(1);
    expect(fake.widget.at(-1)!.content).toEqual(["viboard · 1 thread · /viboard to open", " t1 * One"]);
  });

  test("open/post store forms and invalid forms are rejected", async () => {
    const { pi, tool, fake } = setup();
    const ok = await tool.execute("1", {
      action: "open",
      title: "One",
      text: "first",
      html: "<form><input name=a></form>",
    }, undefined, undefined, fake.ctx);
    expect(ok.content[0].text).toContain("Opened viboard thread t1");
    expect(stored(pi, 0).html).toBe("<form><input name=a></form>");
    const oversized = await tool.execute(
      "3",
      { action: "open", title: "Too long", text: "x".repeat(20_001), html: "<form><input name=a></form>" },
      undefined,
      undefined,
      fake.ctx,
    );
    expect(oversized.details.error).toContain("too long");
    expect(pi.entries).toHaveLength(1);
    for (const html of ["<div>x</div>", "<form><input></form>", "x".repeat(20001)]) {
      const bad = await tool.execute("2", { action: "open", title: "Bad", text: "x", html }, undefined, undefined, fake.ctx);
      expect(bad.content[0].text).toContain("viboard:");
      expect(pi.entries).toHaveLength(1);
    }
  });

  test("open and post accept a form with empty text", async () => {
    const { pi, tool, fake } = setup();
    const opened = await tool.execute(
      "1",
      { action: "open", title: "Form only", html: "<form><input name=a></form>" },
      undefined,
      undefined,
      fake.ctx,
    );
    expect(opened.details.id).toBe("t1");
    expect(stored(pi, 0)).toMatchObject({ kind: "open", text: "", html: "<form><input name=a></form>" });
    const posted = await tool.execute(
      "2",
      { action: "post", html: "<form><input name=b></form>" },
      undefined,
      undefined,
      fake.ctx,
    );
    expect(posted.details.id).toBe("t1");
    expect(stored(pi, 1)).toMatchObject({ kind: "post", id: "t1", text: "", html: "<form><input name=b></form>" });
  });

  test("post without a thread requires a single open thread", async () => {
    const { tool, fake } = setup();
    await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    await tool.execute("2", { action: "open", title: "Two", text: "second" }, undefined, undefined, fake.ctx);
    const result = await tool.execute("3", { action: "post", text: "third" }, undefined, undefined, fake.ctx);
    expect(result.content[0].text).toContain("No viboard thread (missing thread)");
    expect(result.details.error).toBe("unknown thread");
  });

  test("post, list, read, and close work on an open thread", async () => {
    const { pi, tool, fake } = setup();
    await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    const posted = await tool.execute("2", { action: "post", thread: "t1", text: "second", html: "<form><input name=b></form>" }, undefined, undefined, fake.ctx);
    expect(posted.content[0].text).toBe("Posted to viboard thread t1. Keep working; operator replies arrive as user messages.");
    const list = await tool.execute("3", { action: "list" }, undefined, undefined, fake.ctx);
    expect(list.content[0].text).toContain("2 messages");
    const read = await tool.execute("4", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(read.content[0].text).toContain("[2] director: second [form]");
    const closed = await tool.execute("5", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(closed.content[0].text).toBe("Closed viboard thread t1.");
    expect(fake.widget.at(-1)!.content).toBeUndefined();
    const readClosed = await tool.execute("6", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(readClosed.content[0].text).toContain("(closed, 2 messages)");
  });

  test("open/post include the conversation size only after the board has rendered it", async () => {
    let measured: { width: number; height: number } | undefined;
    let livePost = "";
    const { pi, tool, fake, command } = setup({
      actions: [
        async ({ view }) => {
          view.render(120);
          measured = view.conversationSize;
          const posted = await tool.execute(
            "3",
            { action: "post", thread: "t1", text: "second" },
            undefined,
            undefined,
            fake.ctx,
          );
          livePost = posted.content[0].text;
          return { kind: "close" };
        },
      ],
    });
    const opened = await tool.execute(
      "1",
      { action: "open", title: "One", text: "first" },
      undefined,
      undefined,
      fake.ctx,
    );
    expect(opened.content[0].text).not.toContain("Conversation size");
    await command.handler("Fresh topic", fake.ctx);
    expect(measured).toBeDefined();
    const guidance = `Conversation size: ${measured!.width} character columns × ${measured!.height} visible rows (terminal cells). Avoid tables wider than ${measured!.width} columns; prefer lists.`;
    expect(livePost).toContain(guidance);
    const afterClose = await tool.execute(
      "4",
      { action: "post", thread: "t1", text: "third" },
      undefined,
      undefined,
      fake.ctx,
    );
    expect(afterClose.content[0].text).toContain(guidance);
    const nextOpen = await tool.execute(
      "5",
      { action: "open", title: "Two", text: "next" },
      undefined,
      undefined,
      fake.ctx,
    );
    expect(nextOpen.content[0].text).toContain(guidance);
  });

  test("post refuses unknown and closed threads; close is idempotent", async () => {
    const { pi, tool, fake } = setup();
    const unknown = await tool.execute("1", { action: "post", thread: "t9", text: "x" }, undefined, undefined, fake.ctx);
    expect(unknown.details.error).toBe("unknown thread");
    await tool.execute("2", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    await tool.execute("3", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
    const closed = await tool.execute("4", { action: "post", thread: "t1", text: "x" }, undefined, undefined, fake.ctx);
    expect(closed.details.error).toBe("closed thread");
    const again = await tool.execute("5", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(again.details.error).toBe("already closed");
    expect(pi.entries).toHaveLength(2);
  });

  test("guards refuse subagents, no UI, and outside vibe", async () => {
    const { pi, tool } = setup();
    const sub = await tool.execute("1", { action: "open", title: "One", text: "x" }, undefined, undefined, fakeCtx(pi, { kind: "sub" }).ctx);
    expect(sub.content[0].text).toContain("top-level session");
    expect(pi.entries).toHaveLength(0);
    const noUi = await tool.execute("2", { action: "open", title: "One", text: "x" }, undefined, undefined, fakeCtx(pi, { hasUI: false }).ctx);
    expect(noUi.content[0].text).toContain("interactive TUI");
    const idle = await tool.execute("3", { action: "open", title: "One", text: "x" }, undefined, undefined, fakeCtx(pi, { vibe: false }).ctx);
    expect(idle.content[0].text).toContain("vibe mode");
    expect(pi.entries).toHaveLength(0);
  });

  test("invalid title/text and append failures leave state untouched", async () => {
    const { pi, tool, fake } = setup();
    const noTitle = await tool.execute("1", { action: "open", text: "x" }, undefined, undefined, fake.ctx);
    expect(noTitle.details.error).toContain("title is required");
    const noText = await tool.execute("2", { action: "open", title: "One" }, undefined, undefined, fake.ctx);
    expect(noText.details.error).toContain("message is required");
    pi.appendError = new Error("disk full");
    const failed = await tool.execute("3", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    expect(failed.content[0].text).toContain("disk full");
    expect(pi.entries).toHaveLength(0);
    expect(fake.widget).toHaveLength(0);
  });

  test("list with no threads", async () => {
    const { tool, fake } = setup();
    const result = await tool.execute("1", { action: "list" }, undefined, undefined, fake.ctx);
    expect(result.content[0].text).toBe("No open viboard threads.");
  });
});

describe("command", () => {
  test("refuses subagents and non-TUI modes", async () => {
    const { pi, command } = setup();
    const sub = fakeCtx(pi, { kind: "sub" });
    await command.handler("", sub.ctx);
    expect(sub.notes[0].message).toContain("top-level session");
    const rpc = fakeCtx(pi, { mode: "rpc" });
    await command.handler("", rpc.ctx);
    expect(rpc.notes[0].message).toContain("interactive TUI");
  });

  test("starts a topic thread, selects it, and focuses the input", async () => {
    let selected: string | undefined;
    let focus = "";
    let text = "";
    const { pi, fake, command } = setup({
      vibe: false,
      actions: [
        async ({ view }) => {
          text = view.render(120).join("\n");
          selected = view.selectedThreadId;
          focus = view.focus;
          return { kind: "close" };
        },
      ],
    });
    await command.handler("Fresh topic", fake.ctx);
    expect(fake.modeSetCalls).toEqual([{ mode: "vibe", action: "enter" }]);
    expect(selected).toBe("t1");
    expect(focus).toBe("input");
    expect(text).toContain("You: Fresh topic");
    expect(stored(pi, 0)).toMatchObject({ kind: "create", id: "t1", title: "Fresh topic" });
    expect(fake.customCalls).toBe(1);
  });

  test("reopens the board without creating a thread when the topic is omitted", async () => {
    let selected: string | undefined;
    let focus = "";
    const { pi, tool, fake, command } = setup({
      actions: [
        async ({ view }) => {
          view.render(120);
          selected = view.selectedThreadId;
          focus = view.focus;
          return { kind: "close" };
        },
      ],
    });
    await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    await command.handler("", fake.ctx);
    expect(pi.entries).toHaveLength(1);
    expect(fake.customCalls).toBe(1);
    expect(fake.modeSetCalls).toEqual([]);
    expect(selected).toBe("t1");
    expect(focus).toBe("threads");
  });

  test("prompts for a topic when the command has none", async () => {
    const { pi, fake, command } = setup({ inputs: ["Typed topic"], actions: [{ kind: "close" }] });
    await command.handler("", fake.ctx);
    expect(stored(pi, 0).title).toBe("Typed topic");
    expect(fake.customCalls).toBe(1);
  });

  test("a cancelled topic prompt opens nothing", async () => {
    const { pi, fake, command } = setup({ inputs: [undefined] });
    await command.handler("", fake.ctx);
    expect(pi.entries).toHaveLength(0);
    expect(fake.customCalls).toBe(0);
  });

  test("an invalid topic and a failed mode entry leave state untouched", async () => {
    const long = setup();
    await long.command.handler("x".repeat(121), long.fake.ctx);
    expect(long.fake.notes.some(note => note.message.includes("too long"))).toBe(true);
    expect(long.pi.entries).toHaveLength(0);
    expect(long.fake.customCalls).toBe(0);

    const blocked = setup({ vibe: false, modeSetFailure: { code: "conflict", message: "Exit plan mode first." } });
    await blocked.command.handler("Topic", blocked.fake.ctx);
    expect(blocked.fake.notes.some(note => note.message.includes("Exit plan mode first."))).toBe(true);
    expect(blocked.pi.entries).toHaveLength(0);
    expect(blocked.fake.customCalls).toBe(0);
  });

  test("an already-active vibe skips the mode call", async () => {
    const { fake, command } = setup({ actions: [{ kind: "close" }] });
    await command.handler("Topic", fake.ctx);
    expect(fake.modeSetCalls).toEqual([]);
  });

  test("the first operator reply posts to the new thread", async () => {
    const { pi, fake, command } = setup({
      actions: [
        async ({ view }) => {
          view.render(120);
          view.handleInput("hello");
          view.handleInput("\r");
          return undefined;
        },
      ],
    });
    await command.handler("Fresh topic", fake.ctx);
    expect(pi.sent).toEqual([{ text: "[viboard thread t1] Fresh topic\n\nhello", options: { deliverAs: "aside" } }]);
    expect(stored(pi, 1)).toMatchObject({ kind: "reply", id: "t1", text: "hello" });
  });

  test("ctrl-r sends the review request end to end", async () => {
    const { pi, fake, command } = setup({
      actions: [
        async ({ view }) => {
          view.render(120);
          view.handleInput("\x12");
          for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
          return undefined;
        },
      ],
    });
    await command.handler("Fresh topic", fake.ctx);
    expect(pi.sent).toEqual([
      { text: `[viboard thread t1] Fresh topic\n\n${REVIEW_REQUEST}`, options: { deliverAs: "aside" } },
    ]);
  });

  test("stream turn summary reaches the board and clears on next start", async () => {
    let text = "";
    const { pi, fake, command } = setup({
      actions: [
        async ({ view }) => {
          const start = pi.handlers.get("agent_start")!;
          const end = pi.handlers.get("message_end")!;
          const finish = pi.handlers.get("agent_end")!;
          await start({}, fake.ctx);
          await end(
            {
              message: {
                role: "assistant",
                usage: {
                  input: 10,
                  output: 20,
                  cacheWrite: 0,
                  cacheRead: 0,
                  cost: { total: 0 },
                  reasoningTokens: 0,
                },
                stopReason: "stop",
                completedAt: Date.now() + 1_000,
              },
            },
            fake.ctx,
          );
          text = view.render(120).join("\n");
          await finish({}, fake.ctx);
          text += view.render(120).join("\n");
          await start({}, fake.ctx);
          text += view.render(120).join("\n");
          return undefined;
        },
      ],
    });
    await command.handler("Fresh topic", fake.ctx);
    expect(text).toContain("30 tok");
    expect(text).toContain("this turn");
    const afterReset = text.slice(text.lastIndexOf("Stream ·"));
    expect(afterReset).not.toContain("this turn");
  });

  test("mounts one fullscreen page and closes on back", async () => {
    const { pi, tool, fake, command } = setup({ actions: [{ kind: "close" }] });
    await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    await command.handler("Fresh topic", fake.ctx);
    expect(fake.customCalls).toBe(1);
    const options = fake.customOptions[0]!;
    expect(options.overlay).toBe(true);
    const overlay = (options.overlayOptions as () => Record<string, unknown>)();
    expect(overlay.fullscreen).toBe(true);
    expect(overlay.mouseTracking).toBe(true);
    expect(overlay.margin).toBe(0);
    expect(overlay.width).toBe("100%");
    expect(overlay.maxHeight).toBe("100%");
    expect(pi.sent).toHaveLength(0);
  });

  test("mouse tracking follows the settings knob", async () => {
    const { pi, tool, fake, command } = setup({
      actions: [{ kind: "close" }],
      settings: async () => ({ mouse: false }),
    });
    await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    await command.handler("Fresh topic", fake.ctx);
    const overlay = (fake.customOptions[0]!.overlayOptions as () => Record<string, unknown>)();
    expect(overlay.mouseTracking).toBe(false);
  });

  test("inline form submit sends answers, appends a reply, and keeps the board mounted", async () => {
    const { pi, tool, fake, command } = setup({
      actions: [
        async ({ view }) => {
          await submitFormFromBoard(view, "Storage for the migration?");
          return undefined;
        },
      ],
    });
    await tool.execute("1", {
      action: "open",
      title: "Migration storage",
      text: "Which?",
      html: "<form><p>Storage for the migration?</p><label><input type=\"text\" name=\"store\" value=\"redis\"> Store name</label></form>",
    }, undefined, undefined, fake.ctx);
    await command.handler("Fresh topic", fake.ctx);
    expect(pi.sent).toEqual([
      {
        text: '[viboard thread t1] Migration storage\n\nUser answers:\n{\n  "store": "redis"\n}',
        options: { deliverAs: "aside" },
      },
    ]);
    expect(stored(pi, 2)).toMatchObject({
      kind: "reply",
      id: "t1",
      text: 'User answers:\n{\n  "store": "redis"\n}',
      data: { store: "redis" },
    });
    expect(fake.customCalls).toBe(1);
  });

  test("a failed inline form delivery notifies and keeps the saved answer", async () => {
    let text = "";
    const { pi, tool, fake, command } = setup({
      actions: [
        async ({ view }) => {
          await submitFormFromBoard(view, "Storage for the migration?");
          text = view.render(120).join("\n");
          return undefined;
        },
      ],
    });
    await tool.execute("1", {
      action: "open",
      title: "Migration storage",
      text: "Which?",
      html: "<form><p>Storage for the migration?</p><label><input type=\"text\" name=\"store\" value=\"redis\"> Store name</label></form>",
    }, undefined, undefined, fake.ctx);
    pi.sendError = new Error("offline");
    await command.handler("Fresh topic", fake.ctx);
    expect(fake.notes).toContainEqual({
      message: "viboard: form answer saved locally but could not be delivered (offline).",
      type: "error",
    });
    expect(text).toContain("redis");
    expect(pi.sent).toHaveLength(0);
    expect(stored(pi, 2)).toMatchObject({
      kind: "reply",
      id: "t1",
      text: 'User answers:\n{\n  "store": "redis"\n}',
      data: { store: "redis" },
    });
    expect(fake.customCalls).toBe(1);
  });

  test("two replies append and render while delivery is pending", async () => {
    const gate = Promise.withResolvers<void>();
    let text = "";
    const { pi, fake, command } = setup({
      actions: [
        async ({ view }) => {
          view.render(120);
          view.handleInput("first");
          view.handleInput("\r");
          for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
          view.handleInput("second");
          view.handleInput("\r");
          for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
          text = view.render(120).join("\n");
          return undefined;
        },
      ],
    });
    pi.sendGate = gate.promise;
    await command.handler("Fresh topic", fake.ctx);
    expect(pi.sent).toEqual([]);
    expect(pi.entries.filter(entry => (entry.data as StoredEvent).kind === "reply").map(entry => (entry.data as StoredEvent).text)).toEqual(["first", "second"]);
    expect(text).toContain("first");
    expect(text).toContain("second");
    expect(text).toContain("Reply to this thread");
    gate.resolve();
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    expect(pi.sent.map(message => message.text)).toEqual([
      "[viboard thread t1] Fresh topic\n\nfirst",
      "[viboard thread t1] Fresh topic\n\nsecond",
    ]);
    expect(pi.entries.filter(entry => (entry.data as StoredEvent).kind === "reply")).toHaveLength(2);
  });

  test("a form answer is appended and rendered before delivery settles", async () => {
    const gate = Promise.withResolvers<void>();
    let text = "";
    const { pi, tool, fake, command } = setup({
      actions: [
        async ({ view }) => {
          await submitFormFromBoard(view, "Storage for the migration?");
          text = view.render(120).join("\n");
          return undefined;
        },
      ],
    });
    await tool.execute("1", {
      action: "open",
      title: "Migration storage",
      text: "Which?",
      html: "<form><p>Storage for the migration?</p><label><input type=\"text\" name=\"store\" value=\"redis\"> Store name</label></form>",
    }, undefined, undefined, fake.ctx);
    pi.sendGate = gate.promise;
    await command.handler("Fresh topic", fake.ctx);
    expect(pi.sent).toEqual([]);
    expect(stored(pi, 2)).toMatchObject({
      kind: "reply",
      id: "t1",
      data: { store: "redis" },
    });
    expect(text).toContain("redis");
    gate.resolve();
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    expect(pi.sent).toHaveLength(1);
    expect(pi.entries.filter(entry => (entry.data as StoredEvent).kind === "reply")).toHaveLength(1);
  });

  test("a failed text delivery notifies and keeps the saved reply", async () => {
    const { pi, fake, command } = setup({
      actions: [
        async ({ view }) => {
          view.render(120);
          view.handleInput("hello");
          view.handleInput("\r");
          for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
          return undefined;
        },
      ],
    });
    pi.sendError = new Error("offline");
    await command.handler("Fresh topic", fake.ctx);
    expect(fake.notes).toContainEqual({
      message: "viboard: reply saved locally but could not be delivered (offline).",
      type: "error",
    });
    expect(pi.sent).toHaveLength(0);
    expect(stored(pi, 1)).toMatchObject({ kind: "reply", id: "t1", text: "hello" });
    expect(pi.entries.some(entry => entry.customType === DRAFT_TYPE && (entry.data as StoredEvent).text === "hello")).toBe(false);
  });

  test("undefined closes without sending", async () => {
    const { pi, tool, fake, command } = setup({ actions: [undefined] });
    await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    await command.handler("Fresh topic", fake.ctx);
    expect(pi.sent).toHaveLength(0);
    expect(fake.customCalls).toBe(1);
  });

  test("a text reply sends from inside the page without remounting", async () => {
    const { pi, tool, fake, command } = setup({
      actions: [
        async ({ view }) => {
          view.render(120);
          view.handleInput("hi");
          view.handleInput("\r");
          expect(fake.customCalls).toBe(1);
          return undefined;
        },
      ],
    });
    await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    await command.handler("Fresh topic", fake.ctx);
    expect(pi.sent).toHaveLength(1);
    expect(pi.sent[0]!.text).toBe("[viboard thread t2] Fresh topic\n\nhi");
    expect(pi.sent[0]!.options).toEqual({ deliverAs: "aside" });
    expect(stored(pi, 2).kind).toBe("reply");
    expect(fake.customCalls).toBe(1);
  });

  test("typing then closing the page stores a draft", async () => {
    const { pi, tool, fake, command } = setup({
      actions: [
        async ({ view }) => {
          view.render(120);
          view.handleInput("half a thought");
          view.handleInput("\x1b");
          view.handleInput("\x1b");
          return undefined;
        },
      ],
    });
    await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    await command.handler("Fresh topic", fake.ctx);
    const draft = pi.entries.find(entry => entry.customType === DRAFT_TYPE);
    expect(draft).toBeDefined();
    expect(draft!.data).toMatchObject({ v: 1, id: "t2", text: "half a thought" });
  });

  test("git facts reach the input strip and refresh after a turn", async () => {
    let text = "";
    const { pi, fake, command } = setup({
      actions: [
        async ({ view }) => {
          for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
          text = view.render(120).join("\n");
          return undefined;
        },
      ],
    });
    pi.exec = async (_command, args) =>
      args.includes("--abbrev-ref")
        ? { stdout: "main\n", stderr: "", code: 0, killed: false }
        : { stdout: " M a.ts\n?? b.ts\n", stderr: "", code: 0, killed: false };
    await command.handler("Fresh topic", fake.ctx);
    expect(text).toContain("⑂ main");
    expect(text).toContain("*1");
    expect(text).toContain("?1");
    const calls = pi.execCalls.length;
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    expect(pi.execCalls.length).toBe(calls + 2);
  });
});

describe("prompt", () => {
  test("appends the reminder while vibe is active", async () => {
    const { pi } = setup();
    const ctx = fakeCtx(pi).ctx;
    const result = await pi.handlers.get("before_agent_start")!(
      { ...startEvent, systemPrompt: ["base"] },
      ctx,
    );
    expect(result).toEqual({ systemPrompt: ["base", VIBOARD_PROMPT] });
    expect(VIBOARD_PROMPT).toContain(VIBOARD_PROMPT_MARKER);
    expect(VIBOARD_PROMPT).toContain("do not wait or poll");
    expect(VIBOARD_PROMPT).toContain("plain, human language for a non-expert");
    expect(VIBOARD_PROMPT).toContain("Ask forms open automatically over the stream pane");
    expect(VIBOARD_PROMPT).toContain("update the form with `post` plus `html`");
  });

  test("skips outside vibe mode and for subagents", async () => {
    const { pi } = setup({ vibe: false });
    const idle = await pi.handlers.get("before_agent_start")!({ ...startEvent, systemPrompt: [] }, fakeCtx(pi, { vibe: false }).ctx);
    expect(idle).toBeUndefined();
    const { pi: pi2 } = setup();
    const sub = await pi2.handlers.get("before_agent_start")!({ ...startEvent, systemPrompt: [] }, fakeCtx(pi2, { kind: "sub" }).ctx);
    expect(sub).toBeUndefined();
  });

  test("reminds every turn by default", async () => {
    const { pi } = setup();
    const ctx = fakeCtx(pi).ctx;
    for (let turn = 0; turn < 2; turn++) {
      const result = await pi.handlers.get("before_agent_start")!({ ...startEvent, systemPrompt: [] }, ctx);
      expect(result).toEqual({ systemPrompt: [VIBOARD_PROMPT] });
    }
  });


  test("tool call summaries never expose HTML form source", () => {
    const { tool } = setup();
    const args = {
      action: "open",
      title: "Migration storage",
      text: "Private message body",
      html: '<form><input name="secret" value="do-not-render"></form>',
    };
    const component = tool.renderCall(args, {}, identityTheme);
    const rendered = component.render(120).join("\n");
    expect(rendered).toContain("Vibe Board");
    expect(rendered).toContain("open Migration storage [form]");
    expect(rendered).not.toContain("<form>");
    expect(rendered).not.toContain("do-not-render");
    expect(rendered).not.toContain("Private message body");
    const native = tool.describeCall(args);
    expect(native.tool).toEqual({ title: "Vibe Board", target: "open Migration storage [form]" });
    expect(JSON.stringify(native)).not.toContain("do-not-render");
  });
  test("promptNudgeGap spaces reminders and reload resets the cadence", async () => {
    const { pi } = setup({ settings: async () => ({ promptNudgeGap: 2 }) });
    const ctx = fakeCtx(pi).ctx;
    const run = () => pi.handlers.get("before_agent_start")!({ ...startEvent, systemPrompt: [] }, ctx);
    expect(await run()).toEqual({ systemPrompt: [VIBOARD_PROMPT] });
    expect(await run()).toBeUndefined();
    expect(await run()).toBeUndefined();
    expect(await run()).toEqual({ systemPrompt: [VIBOARD_PROMPT] });
    await pi.handlers.get("session_switch")!({}, ctx);
    expect(await run()).toEqual({ systemPrompt: [VIBOARD_PROMPT] });
  });

  test("leaving vibe mode resets the cadence", async () => {
    const { pi } = setup({ settings: async () => ({ promptNudgeGap: 2 }) });
    const ctx = fakeCtx(pi).ctx;
    await pi.handlers.get("before_agent_start")!({ ...startEvent, systemPrompt: [] }, ctx);
    await pi.handlers.get("before_agent_start")!({ ...startEvent, systemPrompt: [] }, ctx);
    await pi.handlers.get("mode_changed")!({}, fakeCtx(pi, { vibe: false }).ctx);
    const result = await pi.handlers.get("before_agent_start")!({ ...startEvent, systemPrompt: [] }, ctx);
    expect(result).toEqual({ systemPrompt: [VIBOARD_PROMPT] });
  });

  test("the marker prevents a duplicate block", async () => {
    const { pi } = setup();
    const result = await pi.handlers.get("before_agent_start")!(
      { ...startEvent, systemPrompt: [VIBOARD_PROMPT] },
      fakeCtx(pi).ctx,
    );
    expect(result).toBeUndefined();
  });

  test("a pending operator reply appends one ack reminder", async () => {
    const { pi, tool, fake, command } = setup({
      actions: [
        async ({ view }) => {
          view.render(120);
          view.handleInput("ack me");
          view.handleInput("\r");
          for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
          return undefined;
        },
      ],
    });
    await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    await command.handler("", fake.ctx);
    expect(pi.sent.map(message => message.text)).toEqual(["[viboard thread t1] One\n\nack me"]);
    const run = async (systemPrompt: string[]) =>
      (await pi.handlers.get("before_agent_start")!({ ...startEvent, systemPrompt }, fake.ctx)) as {
        systemPrompt: string[];
      };
    const result = await run([]);
    expect(result.systemPrompt).toHaveLength(2);
    expect(result.systemPrompt[0]).toBe(VIBOARD_PROMPT);
    expect(result.systemPrompt[1]).toContain(VIBOARD_ACK_PROMPT_MARKER);
    expect(result.systemPrompt[1]).toContain("t1");
    expect(result.systemPrompt[1]).toContain("brief acknowledgment");
    expect(await run([])).toEqual({ systemPrompt: [VIBOARD_PROMPT] });
  });

  test("a pending form answer appends the ack reminder", async () => {
    const { pi, tool, fake, command } = setup({
      actions: [
        async ({ view }) => {
          await submitFormFromBoard(view, "Storage for the migration?");
          return undefined;
        },
      ],
    });
    await tool.execute("1", {
      action: "open",
      title: "Migration storage",
      text: "Which?",
      html: "<form><p>Storage for the migration?</p><label><input type=\"text\" name=\"store\" value=\"redis\"> Store name</label></form>",
    }, undefined, undefined, fake.ctx);
    await command.handler("Fresh topic", fake.ctx);
    const result = (await pi.handlers.get("before_agent_start")!({ ...startEvent, systemPrompt: [] }, fake.ctx)) as {
      systemPrompt: string[];
    };
    expect(result.systemPrompt).toHaveLength(2);
    expect(result.systemPrompt[1]).toContain(VIBOARD_ACK_PROMPT_MARKER);
    expect(result.systemPrompt[1]).toContain("t1");
  });

  test("the ack reminder ignores the regular prompt marker", async () => {
    const { pi, tool, fake, command } = setup({
      actions: [
        async ({ view }) => {
          view.render(120);
          view.handleInput("ack me");
          view.handleInput("\r");
          for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
          return undefined;
        },
      ],
    });
    await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    await command.handler("", fake.ctx);
    const result = (await pi.handlers.get("before_agent_start")!(
      { ...startEvent, systemPrompt: [VIBOARD_PROMPT] },
      fake.ctx,
    )) as { systemPrompt: string[] };
    expect(result.systemPrompt).toHaveLength(2);
    expect(result.systemPrompt[0]).toBe(VIBOARD_PROMPT);
    expect(result.systemPrompt[1]).toContain(VIBOARD_ACK_PROMPT_MARKER);
    expect(result.systemPrompt[1]).toContain("t1");
  });
});
