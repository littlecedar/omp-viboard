import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import type { ExtensionAPI, ExtensionContext, ExtensionUIContext } from "@oh-my-pi/pi-coding-agent";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";
import { currentTheme, setCurrentTheme } from "@oh-my-pi/pi-tui/theme/runtime";
import { ThemeSymbols } from "@oh-my-pi/pi-tui/theme/symbols";
import { TASK_SUBAGENT_LIFECYCLE_CHANNEL } from "@oh-my-pi/pi-coding-agent/task/session-observer-registry";
import { AgentRegistry, MAIN_AGENT_ID } from "@oh-my-pi/pi-coding-agent/registry/agent-registry";
import type { AgentSessionEvent } from "@oh-my-pi/pi-coding-agent/session/agent-session-events";
import type { ShakeMode, ShakeResult } from "@oh-my-pi/pi-coding-agent/session/compaction";
import type { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import viboardExtension, {
  advisorConfigured,
  compactionBoundaryFacts,
  COMPACT_CONTEXT_WINDOW,
  compactPromptFor,
  SESSION_TITLE_PROMPT,
  VIBE_DELEGATE_NOTE,
  VIBE_DELEGATE_NOTE_MARKER,
  VIBE_WORKER_NOTE,
  VIBE_WORKER_NOTE_MARKER,
  VIBE_WORKER_COMPACT_NOTE,
  VIBE_WORKER_COMPACT_NOTE_MARKER,
  VIBE_DEADLINE_MARKER,
  VIBE_PEER_NOTE,
  VIBE_PEER_NOTE_MARKER,
  VIBE_TOOLSET_NOTE,
  VIBE_TOOLSET_NOTE_MARKER,
  VIBE_TOOLSET_TOOLS,
  ircSteerPrompt,
  VIBE_CONTEXT_MESSAGE_TYPE,
  rewriteVibeToolset,
  VIBOARD_ACK_PROMPT_MARKER,
  VIBOARD_AWAIT_NOTE,
  VIBOARD_BUDGET_MARKER,
  VIBOARD_AWAIT_NOTE_MARKER,
  VIBOARD_COMPACT_RULES,
  VIBOARD_COMPACT_RULES_MARKER,
  VIBOARD_IRC_STEER_MARKER,
  VIBOARD_RULES,
  VIBOARD_RULES_MARKER,
  VIBOARD_REMINDER_TYPE,
  TODO_WORK_TOOLS,
  VIBOARD_NUDGE,
  QUESTION_FORM_ERROR,
  questionFormError,
  planTooLargeError,
  recentSessionWindow,
  sessionTitlePrompt,
  UPDATE_REQUEST_ROW,
  VIBOARD_UPDATE_MARKER,
  VIBOARD_TOOL_NAMES,
  VIBOARD_WORKER_TOOL_NAMES,
} from "../src/extension";
import type { WorkerEvent, WorkerHost } from "../src/worker-runtime";
import { conversationLines, summaryText, type BoardView, type BoardViewDeps, type BoardViewResult } from "../src/board-view";
import { CONTEXT_PROMPT_MARKER, CONTEXT_WARNING_MARKER } from "../src/extension";
import { CONTEXT_DISCIPLINE_TYPE, CONTEXT_ENTRY_TYPE, contextAvailabilityNote } from "../src/context-control";
import {
  readAgentMeter,
  type BuiltinHostSession,
  type ContextViewSnapshot,
  type JudgeVote,
  type MainFollowUpBridge,
  type MainFollowUpSnapshot,
} from "../src/host";
import { DEFAULT_COMPOSER_SETTINGS } from "../src/composer";
import { COMPACT_DELETE_MS, COMPACT_LANDING_MS, type CompactMap, type CompactRun } from "../src/compaction";
import { DEFAULT_STATUS_SETTINGS, type BoardStatusFacts, type BoardUsage } from "../src/status";
import { DEFAULT_STYLE_SETTINGS, type StyleSettings } from "../src/style";
import { z as realZod } from "@oh-my-pi/omptype/zod";
import { adaptSchemaForStrict, isJsonSchemaValueValid, toolWireSchema } from "@oh-my-pi/pi-ai/utils/schema";
import { countTokens, Encoding } from "@oh-my-pi/pi-natives";
import type { IrcSession } from "../src/irc";
import type { TodoPhase, TodoStatus } from "../src/todo";
import {
  BUDGET_CHANNEL,
  BUDGET_GLOBAL_KEY,
  BUDGET_QUERY,
  CLOSE_REQUEST_TEXT,
  COMPACT_READ_CHARS,
  CONTEXT_LABEL,
  DRAFT_TYPE,
  EVENT_TYPE,
  MAX_MESSAGE,
  MAX_PROPOSED_ANSWER,
  MAX_QUESTION_LABEL,
  MAX_READ_CHARS,
  MAX_TITLE,
  PANE_SHAPE_MIRROR_KEY,
  PANE_SHAPE_TYPE,
  QUESTION_CLOSE_REQUEST_TEXT,
  QUESTION_EMPTY_PROMPT_TEXT,
  REVIEW_REQUEST,
  REVIEW_ROW,
  TODO_TASK_GLOBAL_KEY,
  activeFormMessage,
  applyEvent,
  awaitingOperator,
  buildCloseEvent,
  buildProposeEvent,
  closeRequestHtml,
  formatCloseByOperatorRequestResult,
  formatCloseRequestResult,
  formatFormAnswer,
  formatQuestionCloseRequestResult,
  questionLinksFor,
  formatList,
  formatReadThread,
  formatReplyMessage,
  lastReplyMessage,
  operatorRequestedClose,
  rebuildBoard,
  type PaneShape,
  type Thread,
} from "../src/state";
import {
  PLAN_GATE_GLOBAL_KEY,
  PLAN_GATE_MARKER,
  PLAN_OFFER_TEXT,
  PLAN_PROMPT_MARKER,
  formatDecisionReply,
  formatPromoteReply,
  isPlanOfferForm,
  planChoiceHtml,
  planGate,
  planOfferHtml,
  planQuestionFormHtml,
  planSlug,
  planStageNote,
  planSubject,
  type PlanGateSnapshot,
} from "../src/plan";

import { VIBOARD_TELEGRAPHIC_NOTE_MARKER } from "../src/telegraphic";

/** Widget lines carry the brand gradient SGR on the heading; assertions read the text. */
function plain(text: string): string {
  return text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
}

/** Deterministic judge vote for a seam test; the default score agrees with the verdict. */
const judgeVote = (verdict: boolean, score = verdict ? 80 : 20): JudgeVote => ({ verdict, score, threshold: 60 });

function widgetLines(fake: { widget: Array<{ content: unknown }> }): string[] | undefined {
  const content = fake.widget.at(-1)?.content;
  return Array.isArray(content) ? content.map(line => plain(String(line))) : undefined;
}

interface ViboardParams {
  action: string;
  title?: string;
  thread?: string;
  slug?: string;
  text?: string;
  [key: string]: unknown;
  html?: string;
  query?: string[];
  tokens?: number | null;
  cost?: number | null;
  seconds?: number | null;
  items?: string[];
  reason?: string;
  mode?: string;
  focus?: string;
}

interface ToolResult {
  content: Array<{ type: string; text: string }>;
  details: {
    action?: string;
    id?: string;
    open?: number;
    error?: string;
    worker?: { id: string; agent: string; jobId: string; state?: string };
  };
}

interface FakeTool {
  name: string;
  parameters?: unknown;
  defaultInactive?: boolean;
  renderCall: (args: ViboardParams, options: unknown, theme: Theme) => { render(width: number): readonly string[] };
  loadMode?: string;
  approval?: string;
  strict?: boolean;
  lenientArgValidation?: boolean;
  description: string;
  execute: (
    id: string,
    params: Record<string, unknown>,
    signal?: unknown,
    update?: unknown,
    ctx?: ExtensionContext,
  ) => Promise<ToolResult>;
}

interface StoredEvent {
  v?: number;
  kind?: string;
  id?: string;
  title?: string;
  text?: string;
  html?: string;
  label?: string;
  notice?: string;
  closeRequest?: boolean;
  call?: string;
  proposedAnswer?: string;
  closeAnswer?: string;
  at?: number;
  data?: unknown;
}

type StubSchema = Record<string, unknown> & { __optional?: boolean };

function chain(): StubSchema {
  const schema: StubSchema = { __optional: false };
  schema.optional = () => {
    schema.__optional = true;
    return schema;
  };
  schema.describe = () => schema;
  return schema;
}

const zodStub = {
  /** Fields of the last `z.object(...)`, so a test can pin which parameters are required. */
  lastFields: undefined as Record<string, StubSchema> | undefined,
  /** Every `z.object` in registration order; the viboard tools register before viboard_context. */
  allFields: [] as Record<string, StubSchema>[],
  object: (fields: Record<string, StubSchema>) => {
    zodStub.lastFields = fields;
    zodStub.allFields.push(fields);
    return chain();
  },
  enum: () => chain(),
  array: () => chain(),
  string: () => chain(),
  number: () => chain(),
};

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
  /** Extension event bus; tests emit lifecycle frames through `emit`. */
  events: {
    on(channel: string, listener: (data: unknown) => void): () => void;
    emit(channel: string, data: unknown): void;
  };
  emit(channel: string, data: unknown): void;
  appendError?: Error;
  sendError?: Error;
  sendGate?: Promise<void>;
  /** Called after a send lands, so a fake host queue can model delivery. */
  onSent?: (text: string, options?: unknown) => void;
  /** Current session name and every name this extension wrote. */
  sessionName?: string;
  sessionRenames: string[];
  /** Conversation rows the branch reports as `message` entries, for the rename window. */
  transcript: Array<{ role: "user" | "assistant"; text: string }>;
  /** Extension, prompt and skill command names `pi.getCommands()` reports. */
  hostCommands: string[];
  api: ExtensionAPI;
}

function fakePi(): FakePi {
  const listeners = new Map<string, Array<(data: unknown) => void>>();
  const emit = (channel: string, data: unknown): void => {
    for (const listener of [...(listeners.get(channel) ?? [])]) listener(data);
  };
  const events = {
    on: (channel: string, listener: (data: unknown) => void): (() => void) => {
      listeners.set(channel, [...(listeners.get(channel) ?? []), listener]);
      return () => listeners.set(channel, (listeners.get(channel) ?? []).filter(entry => entry !== listener));
    },
    emit,
  };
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
    events,
    emit,
    sessionRenames: [],
    transcript: [],
    hostCommands: [],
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
    events,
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
      fake.onSent?.(text, options);
    },
    getSessionName: () => fake.sessionName,
    getCommands: () => fake.hostCommands.map(name => ({ name, source: "extension" })),
    setSessionName: async (name: string) => {
      fake.sessionName = name;
      fake.sessionRenames.push(name);
    },
  };
  fake.api = api as unknown as ExtensionAPI;
  return fake;
}

/** The extension's own theme: plain text, the host's unicode symbols, and the text attributes it asks for. */
function testTheme(preset: "unicode" | "nerd" | "ascii" = "unicode"): Theme {
  return {
    name: "test",
    dark: true,
    depth: "truecolor",
    style: (_tokens: string | undefined, text: string) => text,
    fg: (_color: string, text: string) => text,
    fgResolved: (_color: string, text: string) => text,
    bg: (_color: string, text: string) => text,
    palette: (_slot: number, text: string) => text,
    has: () => false,
    fgSgr: () => "",
    hex: () => {
      throw new Error("no hex");
    },
    symbols: new ThemeSymbols({ preset }),
    bold: (text: string) => text,
  } as Theme & { bold: (text: string) => string };
}
const identityTheme = testTheme();
/** A theme whose hexes resolve, so the widget's brand gradient paints. */
const widgetTheme = { ...testTheme(), has: () => true, hex: () => "#303030" } as Theme;
const fakeKeybindings = { matches: () => false };

/** The host's own theme at load; the board reads the live theme, so tests pin a plain one. */
const hostTheme = currentTheme();
beforeEach(() => {
  setCurrentTheme(identityTheme as never);
});
afterEach(() => {
  setCurrentTheme(hostTheme);
});

interface Driven {
  view: BoardView;
  done: (result: BoardViewResult) => void;
}

type CustomAction = BoardViewResult | undefined | ((driven: Driven) => Promise<BoardViewResult | undefined>);

interface FakeCtxOptions {
  kind?: "main" | "sub";
  agentId?: string;
  /** Lowercased definition name; defaults to the kind (`main`/`sub`). */
  agentName?: string;
  parentId?: string;
  hasUI?: boolean;
  mode?: "tui" | "rpc";
  vibe?: boolean;
  actions?: CustomAction[];
  inputs?: Array<string | undefined>;
  modeSetFailure?: { code: "busy" | "conflict" | "disabled" | "invalid_request"; message: string };
  /** Mode state overrides for command tests; omitted modes stay inactive. */
  modes?: {
    goal?: { status: "inactive" | "active" | "paused"; objective?: string; tokenBudget?: number };
    loop?: { status: "inactive" | "active" | "paused" };
  };
  /** `set` reports this `changed` value; defaults to the vibe flip. */
  modeSetChanged?: boolean;
  settings?: (cwd: string) => Promise<Record<string, unknown>>;
  style?: (ctx: ExtensionContext) => Promise<StyleSettings>;
  usage?: BoardUsage;
  sessionName?: string;
  /** Side-turn seam; absent stands for a host without `runEphemeralTurn`. */
  ephemeral?: (request: {
    promptText: string;
    tools?: false;
    purpose?: string;
    signal?: AbortSignal;
  }) => Promise<{ replyText: string }>;
  /** The board view `boardView` filled in, for the fake custom UI (set by `setup`). */
  viewRef?: { view?: BoardView };
  /** The host shimmer style the extension reads for this board open. */
  shimmer?: () => Promise<"classic" | "kitt" | undefined>;
  contextUsage?: { tokens: number; contextWindow: number; percent: number };
  subscription?: boolean;
  subagents?: () => number;
  advisor?: () => boolean;
  activity?: () => string | undefined;
  model?: { name: string; thinking?: boolean; contextWindow?: number | null };
  artifactsDir?: string;
  agents?: string[];
  awaitJudge?: (ctx: ExtensionContext, prose: string) => Promise<number | undefined>;
  planJudge?: (plan: string, title: string) => Promise<JudgeVote | undefined>;
  planCandidateJudge?: (title: string, transcript: string) => Promise<JudgeVote | undefined>;
  telegraphicJudge?: (ctx: ExtensionContext, excerpt: string) => Promise<JudgeVote | undefined>;
  workerLabel?: (ctx: ExtensionContext, brief: string) => Promise<string | undefined>;
  ircSession?: (id: string) => IrcSession | null;
  boardDeps?: (deps: BoardViewDeps) => void;
  onTurnAllocation?: () => void;
  compact?: () => Promise<void>;
  compactMap?: () => CompactMap | undefined | Promise<CompactMap | undefined>;
  contextView?: () => Promise<ContextViewSnapshot | undefined>;
  contextDetail?: () => Promise<ContextViewSnapshot | undefined>;
  shake?: (ctx: ExtensionContext, mode: ShakeMode) => Promise<ShakeResult>;
  /** The captured host autocomplete provider, for inline and argument-row cases. */
  autocompleteProvider?: unknown;
  customError?: Error;
  /** Host idle oracle seam; false (the default) stands for a turn in flight. */
  idle?: boolean;
  /** Host pending-message oracle seam. */
  pendingMessages?: boolean;
  /** Number of running async jobs the snapshot reports. */
  asyncJobs?: number;
  /** Make the fake session's `saveArtifact` throw (`"fail"`) or return no id (`"undefined"`). */
  artifactSave?: "fail" | "undefined";
  /** Built-in alias host seam; defaults to a fake local session serving read/bash/write/edit. */
  builtinHost?: (agentId: string) => BuiltinHostSession | undefined;
  /** Follow-up bridge seam; absent stands for no local session bridge. */
  followUpBridge?: () => MainFollowUpBridge | undefined;
  /** Clipboard seam for `/todo copy`. */
  copyClipboard?: (text: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** Worker host seam for the worker tools. */
  workerHost?: (ctx: ExtensionContext) => WorkerHost | undefined;
}

interface CustomOptions {
  overlay?: boolean;
  fullscreen?: boolean;
}

interface FakeModeRequest {
  mode: string;
  action: string;
  objective?: string;
  tokenBudget?: number;
  prompt?: string;
  limit?: { kind: "iterations"; iterations: number } | { kind: "duration"; durationMs: number };
  condition?: { command: string; until: boolean };
}

interface FakeCtx {
  ctx: ExtensionContext;
  /** Live handles scheduled through `ctx.setTimeout`, so tests can prove clears. */
  timers: Set<unknown>;
  compactCalls: number;
  /** The options each `ctx.compact` call carried, in order. */
  compactRequests: unknown[];
  /** Skill names currently hidden by the extension. */
  hiddenSkills: string[];
  widget: Array<{ content: unknown; options: unknown }>;
  notes: Array<{ message: string; type?: string }>;
  customCalls: number;
  customOptions: CustomOptions[];
  renders: number;
  actions: CustomAction[];
  /** Errors thrown by a `custom` action, rethrown by the file-level afterEach guard. */
  actionErrors: unknown[];
  modeSetCalls: FakeModeRequest[];
  /** How many autocomplete factories the extension registered. */
  autocompleteRegistrations: number;
  /** The fake host provider the factories were applied to. */
  autocompleteProvider: unknown;
  /** Live `ctx.isIdle()` value, so a test can flip a missed run-end to idle. */
  idle: boolean;
  /** The host composer text the extension prefilled, when it handed a command off. */
  editorText?: string;
  /** The one-shot composer key handler the handoff armed, when present. */
  composerKeyHandler?: (key: unknown) => boolean;
  /** Local handoff artifacts the session kept, in save order. */
  savedArtifacts: Array<{ id: string; content: string }>;
  /** Latest raw terminal-input handler registered through the fake UI. */
  terminalInput?: (data: string) => unknown;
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
  const goalState = options.modes?.goal ?? { status: "inactive" as const };
  const loopState = options.modes?.loop ?? { status: "inactive" as const };
  const modeState = () => ({
    plan: { status: "inactive" },
    vibe: { status: vibe ? "active" : "inactive" },
    goal: goalState,
    loop: loopState,
  });
  const result: FakeCtx = {
    ctx: undefined as unknown as ExtensionContext,
    timers: new Set(),
    compactCalls: 0,
    compactRequests: [],
    hiddenSkills: [],
    widget: [],
    notes: [],
    customCalls: 0,
    customOptions: [],
    renders: 0,
    actions,
    actionErrors: [],
    modeSetCalls: [],
    autocompleteRegistrations: 0,
    autocompleteProvider: options.autocompleteProvider ?? { getSuggestions: async () => null },
    savedArtifacts: [],
    idle: options.idle ?? false,
  };
  // Fake UI implements only the surfaces under test; the casts keep the fake small.
  const ui = {
    setWidget: (_key: string, content: unknown, widgetOptions: unknown) => {
      result.widget.push({ content, options: widgetOptions });
    },
    notify: (message: string, type?: string) => result.notes.push({ message, type }),
    setEditorText: (text: string) => {
      result.editorText = text;
    },
    composer: {
      addKeyHandler: (handler: (key: unknown) => boolean) => {
        result.composerKeyHandler = handler;
        return () => {
          if (result.composerKeyHandler === handler) result.composerKeyHandler = undefined;
        };
      },
    },
    addAutocompleteProvider: (factory: (current: unknown) => unknown) => {
      result.autocompleteRegistrations += 1;
      result.autocompleteProvider = factory(result.autocompleteProvider);
    },
    input: async () => inputs.shift(),
    size: () => ({ rows: 40, columns: 120 }),
    requestRender: () => {
      result.renders += 1;
    },
    suspend: async (run: () => Promise<unknown>) => await run(),
    onTerminalInput: (handler: (data: string) => unknown) => {
      result.terminalInput = handler;
      return () => {
        if (result.terminalInput === handler) result.terminalInput = undefined;
      };
    },
    theme: widgetTheme,
    custom: async (
      factory: (
        ui: unknown,
        theme: Theme,
        keybindings: unknown,
        done: (value: BoardViewResult | undefined) => void,
      ) => unknown,
      customOptions: CustomOptions,
    ) => {
      result.customCalls += 1;
      result.customOptions.push(customOptions);
      if (options.customError) throw options.customError;
      const next = actions.shift();
      if (next === undefined) return undefined;
      if (typeof next !== "function") return next;
      const { promise, resolve } = Promise.withResolvers<BoardViewResult | undefined>();
      const uiHost = {
        size: () => ({ rows: 40, columns: 120 }),
        requestRender: () => {
          result.renders += 1;
        },
        suspend: async (run: () => Promise<unknown>) => await run(),
      };
      const node = await factory(uiHost, identityTheme, fakeKeybindings, value => resolve(value));
      void node;
      const view = options.viewRef?.view;
      if (!view) throw new Error("the board view was not built");
      try {
        resolve(await next({ view, done: value => resolve(value) }));
      } catch (error) {
        result.actionErrors.push(error);
        throw error;
      }
      return promise;
    },
  } as unknown as ExtensionUIContext;
  pi.sessionName = options.sessionName;
  const ctx = {
    agent: {
      kind: options.kind ?? "main",
      id: options.agentId ?? "Main",
      name: options.agentName ?? options.kind ?? "main",
      depth: 0,
      ...(options.parentId === undefined ? {} : { parentId: options.parentId }),
    },
    hasUI: options.hasUI ?? true,
    mode: options.mode ?? "tui",
    cwd: "/tmp/viboard",
    isIdle: () => result.idle,
    hasPendingMessages: () => options.pendingMessages ?? false,
    getAsyncJobSnapshot: () =>
      (options.asyncJobs ?? 0) > 0
        ? { running: Array.from({ length: options.asyncJobs ?? 0 }, () => ({ type: "task" })) }
        : null,
    sessionModes: {
      getState: () => modeState(),
      set: async (request: FakeModeRequest) => {
        result.modeSetCalls.push(request);
        if (options.modeSetFailure) {
          return { ok: false, ...options.modeSetFailure, state: modeState() };
        }
        const wasVibe = vibe;
        if (request.mode === "vibe") vibe = request.action === "enter";
        const changed = options.modeSetChanged ?? (request.mode === "vibe" ? vibe !== wasVibe : true);
        return { ok: true, changed, state: modeState() };
      },
    },
    sessionManager: {
      getBranch: () => [
        ...pi.entries.map(entry => ({ type: "custom", customType: entry.customType, data: entry.data })),
        ...(pi.transcript ?? []).map(entry => ({
          type: "message",
          message: { role: entry.role, content: [{ type: "text", text: entry.text }] },
        })),
      ],
      getUsageStatistics: () => options.usage ?? ZERO_USAGE,
      getSessionName: () => pi.sessionName,
      saveArtifact: async (content: string) => {
        if (options.artifactSave === "fail") throw new Error("artifact write failed");
        if (options.artifactSave === "undefined") return undefined;
        const id = `artifact-${result.savedArtifacts.length + 1}`;
        result.savedArtifacts.push({ id, content });
        return id;
      },
      getArtifactPath: async (id: string) =>
        result.savedArtifacts.some(artifact => artifact.id === id) ? `/tmp/viboard/${id}.md` : null,
    },
    getContextUsage: () => options.contextUsage,
    model: options.model,
    modelRegistry: { isUsingSubscription: () => options.subscription ?? false },
    localProtocolOptions: options.artifactsDir ? { getArtifactsDir: () => options.artifactsDir } : undefined,
    setTimeout: (callback: (...args: unknown[]) => void, ms?: number) => {
      const handle = setTimeout(() => {
        result.timers.delete(handle);
        callback();
      }, ms);
      (handle as { unref?: () => void }).unref?.();
      result.timers.add(handle);
      return handle;
    },
    clearTimer: (handle: { unref?: () => void }) => {
      clearTimeout(handle as unknown as ReturnType<typeof setTimeout>);
      result.timers.delete(handle);
    },
    compact: async (request?: unknown) => {
      result.compactCalls += 1;
      result.compactRequests.push(request);
      if (options.compact) await options.compact();
    },
    hideSkill: async (name: string) => {
      if (!result.hiddenSkills.includes(name)) result.hiddenSkills.push(name);
    },
    unhideSkill: async (name: string) => {
      result.hiddenSkills = result.hiddenSkills.filter(hidden => hidden !== name);
    },
    runEphemeralTurn: options.ephemeral
      ? async (request: Parameters<NonNullable<FakeCtxOptions["ephemeral"]>>[0]) => ({
          assistantMessage: {} as never,
          ...(await options.ephemeral!(request)),
        })
      : undefined,
    ui,
  } as unknown as ExtensionContext;
  result.ctx = ctx;
  return result;
}

/** Open the board on the existing threads and hand back the deps the view was built with. */
async function openBoard(
  options: FakeCtxOptions & { seed?: (pi: FakePi, fake: FakeCtx) => Promise<void> } = {},
): Promise<{ pi: FakePi; fake: FakeCtx; tool: FakeTool; deps: BoardViewDeps; view: BoardView; close: () => Promise<void> }> {
  const release = Promise.withResolvers<undefined>();
  let deps: BoardViewDeps | undefined;
  const { seed, ...rest } = options;
  const { pi, fake, tool, command, viewRef } = setup({
    ...rest,
    boardDeps: value => {
      deps = value;
    },
    actions: [async () => await release.promise],
  });
  if (seed) await seed(pi, fake);
  const opening = command.handler("", fake.ctx);
  for (let step = 0; step < 40; step += 1) await Promise.resolve();
  if (deps === undefined) throw new Error("the board deps were not captured");
  const view = viewRef.view;
  if (view === undefined) throw new Error("the board view was not captured");
  return {
    pi,
    fake,
    tool,
    deps,
    view,
    close: async () => {
      release.resolve(undefined);
      await opening;
    },
  };
}

/**
 * A throw inside a `custom` action is swallowed by the board-open catch, so an `expect` there would
 * only paint a notification. Every setup made in a test is checked once the test settles.
 */
const openedSetups: FakeCtx[] = [];

afterEach(() => {
  // The snapshot store is process-wide in production; one test's main session must not leak into
  // the next test's worker.
  const planGate = Reflect.get(globalThis, PLAN_GATE_GLOBAL_KEY);
  if (planGate instanceof Map) planGate.clear();
  const errors = openedSetups.splice(0).flatMap(fake => fake.actionErrors);
  if (errors.length > 0) throw errors[0];
});

/**
 * Tests drive one dispatcher; production registers one tool per action. This facade maps the old
 * `{ action }` params onto the registered tool and strips the action key.
 */
function viboardTool(pi: FakePi): FakeTool {
  const workerNames: readonly string[] = Object.values(VIBOARD_WORKER_TOOL_NAMES);
  const tools = pi.tools.filter(candidate => candidate.name.startsWith("viboard_") && !workerNames.includes(candidate.name));
  const first = tools[0];
  if (!first) throw new Error("no viboard tools registered");
  return {
    ...first,
    execute: (id, { action, ...params }, signal, update, ctx) => {
      const targetName = VIBOARD_TOOL_NAMES[action as keyof typeof VIBOARD_TOOL_NAMES];
      const target = tools.find(candidate => candidate.name === targetName);
      if (!target) throw new Error(`unknown ViBoard action: ${action}`);
      return target.execute(id, params as ViboardParams, signal, update, ctx);
    },
  };
}

const FAKE_BUILTIN_SCHEMAS = {
  read: {
    type: "object",
    properties: { path: { type: "string" } },
    required: ["path"],
  },
  bash: {
    type: "object",
    properties: {
      command: { type: "string" },
      timeout: { type: "number" },
      pty: { type: "boolean" },
      notify: { type: "string" },
    },
    required: ["command"],
  },
  write: {
    type: "object",
    properties: { path: { type: "string" }, content: { type: "string" } },
    required: ["path", "content"],
  },
  edit: {
    type: "object",
    properties: { path: { type: "string" }, edits: { type: "array" } },
    required: ["path", "edits"],
  },
} as const;

function fakeBuiltinNative(name: string, schema: unknown): Record<string, unknown> {
  return {
    name,
    label: name,
    description: `fake ${name}`,
    parameters: { toJsonSchema: () => schema },
    strict: true,
    loadMode: "essential",
    approval: () => "read",
    execute: async () => ({ content: [{ type: "text", text: `native ${name}` }], details: {} }),
  };
}

function fakeBuiltinHost(overrides: Record<string, unknown> = {}) {
  const tools: Record<string, unknown> = {
    read: fakeBuiltinNative("read", FAKE_BUILTIN_SCHEMAS.read),
    bash: fakeBuiltinNative("bash", FAKE_BUILTIN_SCHEMAS.bash),
    write: fakeBuiltinNative("write", FAKE_BUILTIN_SCHEMAS.write),
    edit: fakeBuiltinNative("edit", FAKE_BUILTIN_SCHEMAS.edit),
    ...overrides,
  };
  const flags: Record<string, boolean> = {};
  let refreshes = 0;
  const host: BuiltinHostSession = {
    getToolByName: name => tools[name],
    setToolBuiltIn: (name, builtIn) => {
      flags[name] = builtIn;
    },
    proposeHeadRefresh: async () => {
      refreshes += 1;
    },
  };
  return { host, tools, flags, refreshes: () => refreshes };
}

interface FakeFollowUpBridge {
  bridge: MainFollowUpBridge;
  state: {
    available: boolean;
    canPromote: boolean;
    unclaimed: boolean;
    claimOverride?: (before: MainFollowUpSnapshot, after: MainFollowUpSnapshot) => object | undefined;
    promoteOverride?: (handle: object) => "promoted" | "absent" | "unsafe";
  };
  followUp: object[];
  delivering: object[];
  steering: object[];
  liveSteered: object[];
  promotes: object[];
  events: string[];
}

/** In-memory follow-up bridge: snapshots copy its queues and `claim` accepts prefix plus one. */
function fakeFollowUpBridge(): FakeFollowUpBridge {
  const followUp: object[] = [];
  const delivering: object[] = [];
  const steering: object[] = [];
  const liveSteered: object[] = [];
  const promotes: object[] = [];
  const events: string[] = [];
  const state: FakeFollowUpBridge["state"] = { available: true, canPromote: true, unclaimed: true };
  const bridge: MainFollowUpBridge = {
    available: () => state.available,
    snapshot: () =>
      state.available
        ? {
            followUp: [...followUp],
            delivering: [...delivering],
            steering: [...steering],
            liveSteered: [...liveSteered],
            messageCount: 0,
            unclaimed: state.unclaimed,
          }
        : undefined,
    claim: (before, after) => {
      if (state.claimOverride !== undefined) return state.claimOverride(before, after);
      if (before.unclaimed === false || after.unclaimed === false) return undefined;
      if (before.delivering.length !== 0 || after.delivering.length !== 0) return undefined;
      if (before.messageCount !== after.messageCount) return undefined;
      if (before.steering.length !== after.steering.length) return undefined;
      if (before.liveSteered.length !== after.liveSteered.length) return undefined;
      if (after.followUp.length !== before.followUp.length + 1) return undefined;
      for (let index = 0; index < before.followUp.length; index += 1) {
        if (after.followUp[index] !== before.followUp[index]) return undefined;
      }
      const handle = after.followUp[before.followUp.length];
      return typeof handle === "object" && handle !== null ? handle : undefined;
    },
    canPromote: () => state.available && state.canPromote && state.unclaimed && delivering.length === 0,
    promote: handle => {
      if (state.promoteOverride !== undefined) return state.promoteOverride(handle);
      if (!state.available || !state.canPromote || !state.unclaimed || delivering.length !== 0) return "unsafe";
      const index = followUp.indexOf(handle);
      if (index === -1) return "absent";
      if (followUp.indexOf(handle, index + 1) !== -1) return "unsafe";
      promotes.push(handle);
      events.push("promote");
      followUp.splice(index, 1);
      steering.push(handle);
      return "promoted";
    },
  };
  return { bridge, state, followUp, delivering, steering, liveSteered, promotes, events };
}

/** Model the host's follow-up queue growing after each explicit follow-up send. */
function wireFollowUpSends(pi: FakePi, bridge: FakeFollowUpBridge): object[] {
  const handles: object[] = [];
  pi.onSent = (text, options) => {
    if ((options as { deliverAs?: string } | undefined)?.deliverAs !== "followUp") return;
    const handle = { text };
    handles.push(handle);
    bridge.followUp.push(handle);
  };
  return handles;
}

function setup(options: FakeCtxOptions = {}) {
  const pi = fakePi();
  const viewRef: { view?: BoardView } = {};
  const fake = fakeCtx(pi, { ...options, viewRef });
  const defaultBuiltinHost = fakeBuiltinHost();
  viboardExtension(pi.api, {
    builtinHost: options.builtinHost ?? (() => defaultBuiltinHost.host),
    followUpBridge: options.followUpBridge,
    settings: options.settings ?? (async () => ({})),
    composer: async () => DEFAULT_COMPOSER_SETTINGS,
    statusSettings: async () => DEFAULT_STATUS_SETTINGS,
    style: options.style ?? (async () => DEFAULT_STYLE_SETTINGS),
    subagents: options.subagents,
    advisor: options.advisor,
    activity: options.activity,
    agents: async () => options.agents ?? [],
    awaitJudge: options.awaitJudge ?? (async () => undefined),
    planJudge: options.planJudge,
    telegraphicJudge: options.telegraphicJudge,
    workerLabel: options.workerLabel,
    planCandidateJudge: options.planCandidateJudge,
    ircSession: options.ircSession,
    boardDeps: options.boardDeps,
    onTurnAllocation: options.onTurnAllocation,
    boardView: view => {
      viewRef.view = view;
    },
    shimmer: options.shimmer ?? (async () => "classic"),
    compact: options.compact,
    shake: options.shake,
    compactMap: options.compactMap,
    contextView: options.contextView,
    contextDetail: options.contextDetail,
    copyClipboard: options.copyClipboard,
    workerHost: options.workerHost,
  });
  const tool = viboardTool(pi);
  const command = pi.commands.get("viboard")!;
  openedSetups.push(fake);
  return { pi, fake, tool, command, viewRef };
}

/** Open one thread of 42 ~800-char messages: over the 12,000-character read ceiling. */
async function openLongThread(tool: FakeTool, ctx: ExtensionContext): Promise<void> {
  const body = (label: string) => `${label} ${"x".repeat(800 - label.length - 1)}`;
  await tool.execute("open", { action: "open", title: "Bounded", text: body("OPENING") }, undefined, undefined, ctx);
  for (let n = 2; n <= 41; n += 1) {
    await tool.execute(
      `post-${n}`,
      { action: "post", thread: "t1", text: body(`MIDDLE-${n}`) },
      undefined,
      undefined,
      ctx,
    );
  }
  await tool.execute("post-newest", { action: "post", thread: "t1", text: body("NEWEST") }, undefined, undefined, ctx);
}

function stored(pi: FakePi, index: number): StoredEvent {
  const data = pi.entries[index].data;
  if (typeof data !== "object" || data === null) throw new Error("bad stored event");
  return data as StoredEvent;
}

function decisionEvents(pi: FakePi): StoredEvent[] {
  return pi.entries
    .map(entry => entry.data)
    .filter((data): data is StoredEvent => typeof data === "object" && data !== null && (data as StoredEvent).kind === "decision");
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
/** The per-turn availability block every vibe prompt carries while the knob is on and nothing is revoked. */
const CONTEXT_NOTE = contextAvailabilityNote("on");

describe("registration", () => {
  test("registers one small inactive essential tool per action and the command", () => {
    const { pi, command } = setup();
    expect(pi.tools.map(candidate => candidate.name)).toEqual([
      "viboard_open",
      "viboard_post",
      "viboard_threads",
      "viboard_read",
      "viboard_close",
      "viboard_plan",
      "viboard_propose",
      "viboard_budget",
      "viboard_context",
      "viboard_spawn",
      "viboard_send",
      "viboard_kill",
      "viboard_list",
    ]);
    const execTools: Record<string, true> = { viboard_spawn: true, viboard_send: true, viboard_kill: true };
    for (const candidate of pi.tools) {
      expect(candidate.defaultInactive).toBe(true);
      expect(candidate.loadMode).toBe("essential");
      expect(candidate.approval).toBe(execTools[candidate.name] === true ? "exec" : "read");
      if (candidate.name.startsWith("viboard_") && candidate.name !== "viboard_context") {
        expect(candidate.description.split("\n")).toHaveLength(1);
        expect(candidate.description.length).toBeLessThanOrEqual(160);
      }
    }
    expect(pi.tools[0]!.description).toContain("one topic per thread");
    const closeTool = pi.tools.find(candidate => candidate.name === "viboard_close")!;
    expect(closeTool.description).toContain("QUESTION needs answer (proposed field answer)");
    const context = pi.tools.find(candidate => candidate.name === "viboard_context")!;
    expect(context.description).toContain("never elide one anchor twice in a turn");
    expect(context.description).toContain("the third revokes the tools");
    expect(command).toBeDefined();
  });

  test("keeps each call shape exact: messages required, everything else optional", () => {
    setup();
    const [open, post, list, read, close, plan, propose, budget, spawn, send, kill, workerList, context] = zodStub.allFields;
    expect(open!.title).toMatchObject({ __optional: false });
    expect(open!.text).toMatchObject({ __optional: false });
    expect(open!.html).toMatchObject({ __optional: true });
    expect(post!.text).toMatchObject({ __optional: false });
    expect(post!.thread).toMatchObject({ __optional: true });
    expect(post!.html).toMatchObject({ __optional: true });
    expect(list).toEqual({});
    expect(read!.thread).toMatchObject({ __optional: true });
    expect(close!.thread).toMatchObject({ __optional: false });
    expect(close!.answer).toMatchObject({ __optional: true });
    expect(plan!.title).toMatchObject({ __optional: false });
    expect(plan!.text).toMatchObject({ __optional: false });
    expect(plan!.slug).toMatchObject({ __optional: true });
    expect(propose!.thread).toMatchObject({ __optional: false });
    expect(propose!.text).toMatchObject({ __optional: true });
    expect(propose!.query).toMatchObject({ __optional: true });
    expect(budget!.thread).toMatchObject({ __optional: false });
    expect(budget!.tokens).toMatchObject({ __optional: true });
    expect(budget!.cost).toMatchObject({ __optional: true });
    expect(budget!.seconds).toMatchObject({ __optional: true });
    expect(context!.action).toMatchObject({ __optional: false });
    expect(context!.text).toMatchObject({ __optional: true });
    expect(context!.items).toMatchObject({ __optional: true });
    expect(spawn!.task).toMatchObject({ __optional: false });
    expect(spawn!.agent).toMatchObject({ __optional: true });
    expect(spawn!.name).toMatchObject({ __optional: true });
    expect(send!.worker).toMatchObject({ __optional: false });
    expect(send!.message).toMatchObject({ __optional: false });
    expect(kill!.worker).toMatchObject({ __optional: false });
    expect(workerList).toEqual({});
  });
});

class FakeWorkerHost implements WorkerHost {
  spawnCalls: Array<{ agent: string; task: string; name?: string; toolCallId?: string }> = [];
  steerCalls: Array<{ id: string; message: string }> = [];
  followUpCalls: Array<{ id: string; message: string; toolCallId?: string }> = [];
  killCalls: string[] = [];
  /** Toggleable answer for the host's pending-result-delivery probes. */
  deliveryPending = false;
  /** Records returned by `persisted()`. */
  persistedRecords: Array<{ id: string; agent: string; name?: string; jobId?: string }> = [];
  /** How many times a `subscribe()` unsubscribe closure ran. */
  unsubscribeCalls = 0;
  #listeners = new Set<(event: WorkerEvent) => void>();
  #next = 0;

  async spawn(input: { agent: string; task: string; name?: string; toolCallId?: string }) {
    this.spawnCalls.push(input);
    this.#next += 1;
    return { ok: true as const, id: `run-${this.#next}`, jobId: `job-${this.#next}` };
  }
  async steer(id: string, message: string) {
    this.steerCalls.push({ id, message });
    return { ok: true as const };
  }
  async followUpTurn(id: string, message: string, toolCallId?: string) {
    this.followUpCalls.push({ id, message, ...(toolCallId === undefined ? {} : { toolCallId }) });
    return { ok: true as const };
  }
  async ensureLive(_id: string) {
    return true;
  }
  async kill(id: string) {
    this.killCalls.push(id);
    return { ok: true as const };
  }
  definitions() {
    return [{ name: "task" }, { name: "sonic" }];
  }
  persisted() {
    return this.persistedRecords;
  }
  isDeliveryPending() {
    return this.deliveryPending;
  }
  pendingDeliveryJobIds() {
    return [];
  }
  subscribe(listener: (event: WorkerEvent) => void) {
    this.#listeners.add(listener);
    return () => {
      this.unsubscribeCalls += 1;
      this.#listeners.delete(listener);
    };
  }
  emit(event: WorkerEvent): void {
    for (const listener of [...this.#listeners]) listener(event);
  }
}

function workerTool(pi: FakePi, name: string): FakeTool {
  const found = pi.tools.find(candidate => candidate.name === name);
  if (!found) throw new Error(`no worker tool registered: ${name}`);
  return found;
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
}

describe("worker tools", () => {
  test("spawn returns worker details and resolves the worker host once", async () => {
    const workers = new FakeWorkerHost();
    let hostCalls = 0;
    const { pi, fake } = setup({
      workerHost: () => {
        hostCalls += 1;
        return workers;
      },
    });
    const spawn = workerTool(pi, "viboard_spawn");
    const first = await spawn.execute("s1", { task: "build it", agent: "sonic", name: "Builder" }, undefined, undefined, fake.ctx);
    expect(first.content[0]!.text).toBe("ViBoard: worker run-1 (sonic) started; job job-1.");
    expect(first.details).toEqual({
      action: "spawn",
      id: "run-1",
      worker: { id: "run-1", agent: "sonic", jobId: "job-1", state: "running" },
    });
    expect(workers.spawnCalls[0]).toEqual({
      agent: "sonic",
      task: "build it",
      name: "Builder",
      toolCallId: "s1",
    });
    const second = await spawn.execute("s2", { brief: "alias task" }, undefined, undefined, fake.ctx);
    expect(second.content[0]!.text).toBe("ViBoard: worker run-2 (task) started; job job-2.");
    expect(workers.spawnCalls[1]).toEqual({ agent: "task", task: "alias task", toolCallId: "s2" });
    expect(hostCalls).toBe(1);
  });

  test("plan-drafter requires a plan marker, while plan-scouter and good pass through", async () => {
    const workers = new FakeWorkerHost();
    const { pi, fake } = setup({ workerHost: () => workers });
    const spawn = workerTool(pi, "viboard_spawn");
    const refused = await spawn.execute(
      "s1",
      { task: "draft the plan", agent: "plan-drafter" },
      undefined,
      undefined,
      fake.ctx,
    );
    expect(refused.content[0]!.text).toBe(
      "ViBoard: plan-drafter requires a [ViBoard plan <id> <slug>] marker in the brief so the plan gate binds it.",
    );
    expect(refused.details).toEqual({
      action: "spawn",
      error: "plan-drafter requires a [ViBoard plan <id> <slug>] marker in the brief so the plan gate binds it.",
    });
    expect(workers.spawnCalls).toHaveLength(0);

    const draftBrief = "draft it [ViBoard plan t1 auth]";
    const drafted = await spawn.execute(
      "s2",
      { task: draftBrief, agent: "plan-drafter" },
      undefined,
      undefined,
      fake.ctx,
    );
    expect(drafted.content[0]!.text).toBe("ViBoard: worker run-1 (plan-drafter) started; job job-1.");
    expect(workers.spawnCalls[0]).toEqual({ agent: "plan-drafter", task: draftBrief, toolCallId: "s2" });

    const scoutBrief = "survey auth [ViBoard plan t1 auth]";
    const scouted = await spawn.execute(
      "s3",
      { task: scoutBrief, agent: "plan-scouter" },
      undefined,
      undefined,
      fake.ctx,
    );
    expect(scouted.content[0]!.text).toBe("ViBoard: worker run-2 (plan-scouter) started; job job-2.");
    expect(workers.spawnCalls[1]).toEqual({ agent: "plan-scouter", task: scoutBrief, toolCallId: "s3" });

    await spawn.execute("s4", { task: "build it", agent: "good" }, undefined, undefined, fake.ctx);
    expect(workers.spawnCalls[2]).toEqual({ agent: "task", task: "build it", toolCallId: "s4" });
  });

  test("send reports steer, queued, and followUp by worker state", async () => {
    const workers = new FakeWorkerHost();
    const { pi, fake } = setup({ workerHost: () => workers });
    const spawn = workerTool(pi, "viboard_spawn");
    const send = workerTool(pi, "viboard_send");
    await spawn.execute("s1", { task: "build" }, undefined, undefined, fake.ctx);
    const steer = await send.execute("s2", { worker: "run-1", message: "faster" }, undefined, undefined, fake.ctx);
    expect(steer.content[0]!.text).toBe("ViBoard: message steer -> run-1.");
    expect(steer.details).toMatchObject({ action: "send", id: "run-1" });
    expect(workers.steerCalls).toEqual([{ id: "run-1", message: "faster" }]);

    workers.emit({ jobId: "job-1", state: "completed" });
    const queued = await send.execute("s3", { worker: "run-1", message: "and then" }, undefined, undefined, fake.ctx);
    expect(queued.content[0]!.text).toBe("ViBoard: message queued -> run-1.");
    await flushMicrotasks();
    expect(workers.followUpCalls).toEqual([
      { id: "run-1", message: "and then", toolCallId: "s3" },
    ]);

    const followUp = await send.execute("s4", { worker: "run-1", message: "more" }, undefined, undefined, fake.ctx);
    expect(followUp.content[0]!.text).toBe("ViBoard: message followUp -> run-1.");
    expect(workers.followUpCalls).toEqual([
      { id: "run-1", message: "and then", toolCallId: "s3" },
      { id: "run-1", message: "more", toolCallId: "s4" },
    ]);
  });

  test("kill marks the worker dead and list reports roster and definitions", async () => {
    const workers = new FakeWorkerHost();
    const { pi, fake } = setup({ workerHost: () => workers });
    const spawn = workerTool(pi, "viboard_spawn");
    const kill = workerTool(pi, "viboard_kill");
    const list = workerTool(pi, "viboard_list");
    const empty = await list.execute("l0", {}, undefined, undefined, fake.ctx);
    expect(empty.content[0]!.text).toBe("ViBoard: no workers\ndefinitions: task, sonic");
    await spawn.execute("s1", { task: "a", name: "Alpha" }, undefined, undefined, fake.ctx);
    await spawn.execute("s2", { task: "b", agent: "sonic" }, undefined, undefined, fake.ctx);
    const roster = await list.execute("l1", {}, undefined, undefined, fake.ctx);
    expect(roster.content[0]!.text).toBe(
      "ViBoard: run-1 [task] running Alpha\nrun-2 [sonic] running\ndefinitions: task, sonic",
    );
    const killed = await kill.execute("k1", { worker: "run-1" }, undefined, undefined, fake.ctx);
    expect(killed.content[0]!.text).toBe("ViBoard: worker run-1 killed.");
    expect(killed.details).toEqual({ action: "kill", id: "run-1" });
    expect(workers.killCalls).toEqual(["run-1"]);
    const after = await list.execute("l2", {}, undefined, undefined, fake.ctx);
    expect(after.content[0]!.text).toContain("run-1 [task] dead Alpha");
  });

  test("spawn outside vibe is refused while send and list still serve existing workers", async () => {
    const workers = new FakeWorkerHost();
    const { pi, fake } = setup({ workerHost: () => workers });
    const spawn = workerTool(pi, "viboard_spawn");
    const send = workerTool(pi, "viboard_send");
    const list = workerTool(pi, "viboard_list");
    await spawn.execute("s1", { task: "first" }, undefined, undefined, fake.ctx);
    const inactive = fakeCtx(pi, { vibe: false }).ctx;
    const refused = await spawn.execute("s2", { task: "second" }, undefined, undefined, inactive);
    expect(refused.details).toMatchObject({ action: "spawn", error: "not vibe" });
    expect(workers.spawnCalls).toHaveLength(1);
    const sent = await send.execute("s3", { worker: "run-1", message: "still here" }, undefined, undefined, inactive);
    expect(sent.content[0]!.text).toBe("ViBoard: message steer -> run-1.");
    const listed = await list.execute("l1", {}, undefined, undefined, inactive);
    expect(listed.content[0]!.text).toContain("run-1 [task] running");
  });

  test("worker tools outside vibe refuse when no workers exist", async () => {
    const workers = new FakeWorkerHost();
    const { pi, fake } = setup({ vibe: false, workerHost: () => workers });
    const listed = await workerTool(pi, "viboard_list").execute("l1", {}, undefined, undefined, fake.ctx);
    expect(listed.details).toMatchObject({ action: "list", error: "not vibe" });
    expect(listed.content[0]!.text).toContain("vibe mode");
  });

  test("hydrates persisted workers into the roster as idle", async () => {
    const workers = new FakeWorkerHost();
    workers.persistedRecords = [{ id: "parked-1", agent: "sonic", name: "P" }];
    const { pi, fake } = setup({ workerHost: () => workers });
    const roster = await workerTool(pi, "viboard_list").execute("l1", {}, undefined, undefined, fake.ctx);
    expect(roster.content[0]!.text).toContain("parked-1 [sonic] idle P");
  });

  test("session shutdown unsubscribes the worker host and drops the runtime", async () => {
    const workers = new FakeWorkerHost();
    let hostCalls = 0;
    const { pi, fake } = setup({
      workerHost: () => {
        hostCalls += 1;
        return workers;
      },
    });
    const list = workerTool(pi, "viboard_list");
    await list.execute("l1", {}, undefined, undefined, fake.ctx);
    expect(workers.unsubscribeCalls).toBe(0);
    pi.handlers.get("session_shutdown")!({}, fake.ctx);
    expect(workers.unsubscribeCalls).toBe(1);
    await list.execute("l2", {}, undefined, undefined, fake.ctx);
    expect(hostCalls).toBe(2);
    pi.handlers.get("session_shutdown")!({}, fake.ctx);
    expect(workers.unsubscribeCalls).toBe(2);
  });

  test("refuses subagents, non-TUI hosts, invalid arguments, unknown workers, and hosts without a worker seam", async () => {
    const workers = new FakeWorkerHost();
    const { pi, fake } = setup({ workerHost: () => workers });
    const spawn = workerTool(pi, "viboard_spawn");
    const sub = await spawn.execute("s1", { task: "x" }, undefined, undefined, fakeCtx(pi, { kind: "sub" }).ctx);
    expect(sub.details).toMatchObject({ action: "spawn", error: "subagent" });
    const rpc = await spawn.execute("s2", { task: "x" }, undefined, undefined, fakeCtx(pi, { mode: "rpc" }).ctx);
    expect(rpc.details).toMatchObject({ action: "spawn", error: "no ui" });
    const invalid = await spawn.execute("s3", {}, undefined, undefined, fake.ctx);
    expect(invalid.details).toMatchObject({ action: "spawn", error: "invalid arguments" });
    expect(invalid.content[0]!.text).toContain('missing required argument "task"');
    const send = workerTool(pi, "viboard_send");
    const missing = await send.execute("s4", { worker: "run-1" }, undefined, undefined, fake.ctx);
    expect(missing.details).toMatchObject({ action: "send", error: "invalid arguments" });
    const unknown = await send.execute("s5", { worker: "nope", message: "x" }, undefined, undefined, fake.ctx);
    expect(unknown.details).toMatchObject({ action: "send", id: "nope", error: "Unknown worker: nope" });
    expect(unknown.content[0]!.text).toBe("ViBoard: Unknown worker: nope");
    expect(workers.spawnCalls).toEqual([]);
    const noHost = setup();
    const unavailable = await workerTool(noHost.pi, "viboard_spawn").execute(
      "s6",
      { task: "x" },
      undefined,
      undefined,
      noHost.fake.ctx,
    );
    expect(unavailable.details).toMatchObject({ action: "spawn", error: "unavailable" });
    expect(unavailable.content[0]!.text).toBe("ViBoard: worker tools are unavailable on this host.");
  });
});

describe("host autocomplete", () => {
  test("registers one factory per session and keeps the host instance", async () => {
    const { pi, fake } = setup();
    await pi.commands.get("viboard")!.handler("", fake.ctx);
    await pi.commands.get("viboard")!.handler("", fake.ctx);
    expect(fake.autocompleteRegistrations).toBe(1);
    expect(fake.autocompleteProvider).toMatchObject({ getSuggestions: expect.any(Function) });
  });
});

describe("activation", () => {
  test("before_agent_start adds viboard once while vibe is active", async () => {
    const { pi } = setup();
    const ctx = fakeCtx(pi).ctx;
    await pi.handlers.get("before_agent_start")!(startEvent, ctx);
    expect(pi.active).toEqual([
      "read",
      "todo",
      "vibe_spawn",
      "viboard_open",
      "viboard_post",
      "viboard_threads",
      "viboard_read",
      "viboard_close",
      "viboard_plan",
      "viboard_propose",
      "viboard_budget",
      "viboard_context",
    ]);
    expect(pi.setActiveCalls).toHaveLength(1);
    await pi.handlers.get("before_agent_start")!(startEvent, ctx);
    expect(pi.setActiveCalls).toHaveLength(1);
    expect(pi.logger.debug.some(line => line.includes("active"))).toBe(true);
  });

  test("before_agent_start removes viboard when vibe is inactive", async () => {
    const { pi } = setup({ vibe: false });
    const ctx = fakeCtx(pi, { vibe: false }).ctx;
    pi.active.push(...["viboard_open", "viboard_post"]);
    await pi.handlers.get("before_agent_start")!(startEvent, ctx);
    expect(pi.active).toEqual(["read", "todo", "vibe_spawn"]);
  });

  test("mode_changed syncs the same way and subagents are skipped", async () => {
    const { pi } = setup();
    const ctx = fakeCtx(pi).ctx;
    await pi.handlers.get("mode_changed")!({}, ctx);
    expect(pi.active).toContain("viboard_open");
    expect(pi.active).toContain("viboard_propose");
    const sub = fakeCtx(pi, { kind: "sub" }).ctx;
    await pi.handlers.get("mode_changed")!({}, sub);
    expect(pi.active).toContain("viboard_open");
    expect(pi.setActiveCalls).toHaveLength(1);
  });

  test("masks host vibe_* and task tools and offers the worker tools plus wait when vibe is active", async () => {
    const workers = new FakeWorkerHost();
    const { pi } = setup({ workerHost: () => workers });
    pi.active = ["read", "todo", "task", "vibe_spawn", "vibe_send", "vibe_wait", "vibe_kill", "vibe_list"];
    const ctx = fakeCtx(pi).ctx;
    await pi.handlers.get("before_agent_start")!(startEvent, ctx);
    expect(pi.active).toEqual([
      "read",
      "todo",
      "viboard_open",
      "viboard_post",
      "viboard_threads",
      "viboard_read",
      "viboard_close",
      "viboard_plan",
      "viboard_propose",
      "viboard_budget",
      "viboard_context",
      "viboard_spawn",
      "viboard_send",
      "viboard_kill",
      "viboard_list",
      "wait",
    ]);
  });

  test("vibe inactive keeps send, kill, list, and wait active for a live worker and preserves host tools", async () => {
    const workers = new FakeWorkerHost();
    const { pi } = setup({ workerHost: () => workers });
    await workerTool(pi, "viboard_spawn").execute("s1", { task: "first" }, undefined, undefined, fakeCtx(pi).ctx);
    pi.active = ["read", "todo", "task", "vibe_spawn"];
    const inactive = fakeCtx(pi, { vibe: false }).ctx;
    await pi.handlers.get("before_agent_start")!(startEvent, inactive);
    expect(pi.active).toEqual([
      "read",
      "todo",
      "task",
      "vibe_spawn",
      "viboard_send",
      "viboard_kill",
      "viboard_list",
      "wait",
    ]);
  });

  test("vibe inactive with no live workers offers no worker tools and adds no wait", async () => {
    const workers = new FakeWorkerHost();
    const { pi } = setup({ vibe: false, workerHost: () => workers });
    pi.active = ["read", "todo", "vibe_spawn"];
    await pi.handlers.get("before_agent_start")!(startEvent, fakeCtx(pi, { vibe: false }).ctx);
    expect(pi.active).toEqual(["read", "todo", "vibe_spawn"]);
    expect(pi.setActiveCalls).toHaveLength(0);
  });

  test("without a worker-capable host, host vibe_* and task tools are not masked", async () => {
    const { pi } = setup();
    pi.active = ["read", "todo", "task", "vibe_spawn", "vibe_send", "vibe_wait", "vibe_kill", "vibe_list"];
    await pi.handlers.get("before_agent_start")!(startEvent, fakeCtx(pi).ctx);
    expect(pi.active).toEqual([
      "read",
      "todo",
      "task",
      "vibe_spawn",
      "vibe_send",
      "vibe_wait",
      "vibe_kill",
      "vibe_list",
      "viboard_open",
      "viboard_post",
      "viboard_threads",
      "viboard_read",
      "viboard_close",
      "viboard_plan",
      "viboard_propose",
      "viboard_budget",
      "viboard_context",
    ]);
    expect(pi.active).not.toContain("viboard_spawn");
    expect(pi.active).not.toContain("wait");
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
    const content = fake.widget.at(-1)!.content as string[];
    expect(content[0]).toContain("\x1b[38;");
    expect(widgetLines(fake)).toEqual(["ViBoard · 3 threads · 0 plans · 0 waiting · /viboard to open"]);
    expect(fake.widget.at(-1)!.options).toEqual({ placement: "aboveEditor" });
  });

  test("session_start rebuilds an operator-created thread", async () => {
    const { pi } = setup();
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "create", id: "t1", title: "Fresh", at: 10 } });
    const fake = fakeCtx(pi);
    await pi.handlers.get("session_start")!({}, fake.ctx);
    expect(widgetLines(fake)).toEqual(["ViBoard · 3 threads · 0 plans · 0 waiting · /viboard to open"]);
  });

  test("session_start in a subagent does nothing", async () => {
    const { pi } = setup();
    const fake = fakeCtx(pi, { kind: "sub" });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    expect(fake.widget).toHaveLength(0);
    expect(pi.entries).toHaveLength(0);
  });

  test("session_start reads the style seam once and survives a throwing reader", async () => {
    let calls = 0;
    const style: StyleSettings = {
      brand: { from: "#00ff00", capBoost: 0.5 },
      glow: { cells: 2, enabled: false },
    };
    const { pi } = setup({
      style: async () => {
        calls += 1;
        return style;
      },
    });
    await pi.handlers.get("session_start")!({}, fakeCtx(pi).ctx);
    expect(calls).toBe(1);

    const failing = setup({
      style: async () => {
        throw new Error("no style");
      },
    });
    failing.pi.entries.push({
      customType: EVENT_TYPE,
      data: { v: 1, kind: "open", id: "t1", title: "One", text: "first", at: 10 },
    });
    const broken = fakeCtx(failing.pi);
    await failing.pi.handlers.get("session_start")!({}, broken.ctx);
    expect(failing.pi.logger.warn.some(line => line.includes("could not read style settings"))).toBe(true);
    expect(widgetLines(broken)?.[0]).toBe("ViBoard · 3 threads · 0 plans · 0 waiting · /viboard to open");
  });
});

describe("tool actions", () => {
  test("open queues a thread and does not send a user message", async () => {
    const { pi, tool, fake } = setup();
    const result = await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    expect(result.content[0].text).toContain("Opened ViBoard thread t1");
    expect(result.content[0].text).not.toContain("Keep working");
    expect(result.content[0].text).toContain("do not poll");
    expect(result.details.open).toBe(1);
    expect(pi.sent).toHaveLength(0);
    expect(pi.entries).toHaveLength(1);
    expect(widgetLines(fake)).toEqual(["ViBoard · 1 thread · 0 plans · 0 waiting · /viboard to open"]);
  });

  test("pane settings reach the board layout", async () => {
    let width: number | undefined;
    const { fake, command } = setup({
      settings: async () => ({ leftColumnPercent: 50, threadsPercent: 40, conversationPercent: 60 }),
      actions: [
        async ({ view }) => {
          view.render(120);
          width = view.conversationSize?.width;
          return { kind: "close" };
        },
      ],
    });
    await command.handler("Fresh", fake.ctx);
    expect(width).toBe(53);
  });

  test("open/post store forms and invalid forms are rejected", async () => {
    const { pi, tool, fake } = setup();
    const ok = await tool.execute("1", {
      action: "open",
      title: "One",
      text: "first",
      html: "<form><input name=a></form>",
    }, undefined, undefined, fake.ctx);
    expect(ok.content[0].text).toContain("Opened ViBoard thread t1");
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
      expect(bad.content[0].text).toContain("ViBoard:");
      expect(pi.entries).toHaveLength(1);
    }
  });

  test("open and post accept a form with empty text", async () => {
    const { pi, tool, fake } = setup();
    const opened = await tool.execute(
      "1",
      { action: "open", title: "Form only", text: "", html: "<form><input name=a></form>" },
      undefined,
      undefined,
      fake.ctx,
    );
    expect(opened.details.id).toBe("t1");
    expect(stored(pi, 0)).toMatchObject({ kind: "open", text: "", html: "<form><input name=a></form>" });
    const posted = await tool.execute(
      "2",
      { action: "post", text: "", html: "<form><input name=b></form>" },
      undefined,
      undefined,
      fake.ctx,
    );
    expect(posted.details.id).toBe("t1");
    expect(stored(pi, 1)).toMatchObject({ kind: "post", id: "t1", text: "", html: "<form><input name=b></form>" });
  });

  test("a formless question open and post are refused and append nothing", async () => {
    const { pi, tool, fake } = setup();
    const refusedOpen = await tool.execute(
      "1",
      { action: "open", title: "Choice", text: "Which colour should the header use?" },
      undefined,
      undefined,
      fake.ctx,
    );
    expect(refusedOpen.content[0].text).toBe(QUESTION_FORM_ERROR);
    expect(refusedOpen.details).toMatchObject({ action: "open", error: "form required", open: 0 });
    expect(pi.entries).toHaveLength(0);
    await tool.execute("2", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    const refusedPost = await tool.execute(
      "3",
      { action: "post", thread: "t1", text: "Pick one: dark or light?" },
      undefined,
      undefined,
      fake.ctx,
    );
    expect(refusedPost.content[0].text).toBe(questionFormError("Pick one: dark or light?"));
    expect(refusedPost.content[0].text).toContain('"pick one"');
    expect(refusedPost.details).toMatchObject({ action: "post", id: "t1", error: "form required", open: 1 });
    expect(pi.entries).toHaveLength(1);
  });

  test("an ask phrase in a statement is named in the refusal", async () => {
    const { pi, tool, fake } = setup();
    const refused = await tool.execute(
      "1",
      { action: "open", title: "Layout", text: "The storage layout is your decision." },
      undefined,
      undefined,
      fake.ctx,
    );
    expect(refused.content[0].text).toContain("ASK_PHRASES");
    expect(refused.content[0].text).toContain('"your decision"');
    expect(refused.content[0].text).not.toContain("asks a question");
    expect(refused.details).toMatchObject({ action: "open", error: "form required", open: 0 });
    expect(pi.entries).toHaveLength(0);
    expect(questionFormError("would you like me to").length).toBeLessThan(240);
  });

  test("a mid-message question with a statement last line is refused", async () => {
    const { pi, tool, fake } = setup();
    const refusedOpen = await tool.execute(
      "1",
      {
        action: "open",
        title: "Session",
        text: "Do you want a fresh session? Or should I resize the images.",
      },
      undefined,
      undefined,
      fake.ctx,
    );
    expect(refusedOpen.content[0].text).toBe(
      questionFormError("Do you want a fresh session? Or should I resize the images."),
    );
    expect(refusedOpen.content[0].text).toContain('"should i"');
    expect(refusedOpen.details).toMatchObject({ action: "open", error: "form required", open: 0 });
    expect(pi.entries).toHaveLength(0);
    await tool.execute("2", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    const refusedPost = await tool.execute(
      "3",
      {
        action: "post",
        thread: "t1",
        text: "Should I keep the cache? I left the setting alone.",
      },
      undefined,
      undefined,
      fake.ctx,
    );
    expect(refusedPost.content[0].text).toBe(
      questionFormError("Should I keep the cache? I left the setting alone."),
    );
    expect(refusedPost.content[0].text).toContain('"should i"');
    expect(refusedPost.details).toMatchObject({ action: "post", id: "t1", error: "form required", open: 1 });
    expect(pi.entries).toHaveLength(1);
  });

  test("a question with a form and a plain statement still land", async () => {
    const { pi, tool, fake } = setup();
    await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    const withForm = await tool.execute(
      "2",
      { action: "post", thread: "t1", text: "Which colour?", html: "<form><input name=c></form>" },
      undefined,
      undefined,
      fake.ctx,
    );
    expect(withForm.details).toMatchObject({ action: "post", id: "t1" });
    expect(withForm.details.error).toBeUndefined();
    const statement = await tool.execute(
      "3",
      { action: "post", thread: "t1", text: "The header is blue." },
      undefined,
      undefined,
      fake.ctx,
    );
    expect(statement.details.error).toBeUndefined();
    expect(pi.entries).toHaveLength(3);
  });

  test("post without a thread requires a single open thread", async () => {
    const { tool, fake } = setup();
    await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    await tool.execute("2", { action: "open", title: "Two", text: "second" }, undefined, undefined, fake.ctx);
    const result = await tool.execute("3", { action: "post", text: "third" }, undefined, undefined, fake.ctx);
    expect(result.content[0].text).toContain("No ViBoard thread (missing thread)");
    expect(result.details.error).toBe("unknown thread");
  });

  test("post without a thread lands on the thread the operator wrote in last", async () => {
    const { pi, tool, fake } = setup();
    await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    await tool.execute("2", { action: "open", title: "Two", text: "second" }, undefined, undefined, fake.ctx);
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "reply", id: "t1", text: "answer", at: Date.now() } });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    const result = await tool.execute("3", { action: "post", text: "third" }, undefined, undefined, fake.ctx);
    expect(result.details).toMatchObject({ action: "post", id: "t1" });
    expect(result.content[0].text).toBe("Posted to ViBoard thread t1.");
  });

  test("post without a thread skips an automated Operator prompt on a QUESTION", async () => {
    const { pi, tool, fake } = setup();
    const now = Date.now();
    const form = '<form><p>Which database?</p><label><input type="radio" name="db" value="sqlite"> SQLite</label></form>';
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "open", id: "t1", title: "One", text: "Which?", html: form, at: now - 4 } });
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "question", id: "t2", title: "Which database?", parentId: "t1", field: "db", label: "Which database?", at: now - 3 } });
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "reply", id: "t2", text: QUESTION_EMPTY_PROMPT_TEXT, automated: true, at: now } });
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "open", id: "t3", title: "Two", text: "second", at: now - 2 } });
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "reply", id: "t3", text: "answer", at: now - 1 } });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    const result = await tool.execute("1", { action: "post", text: "third" }, undefined, undefined, fake.ctx);
    expect(result.details).toMatchObject({ action: "post", id: "t3" });
    expect(result.content[0].text).toBe("Posted to ViBoard thread t3.");
  });

  test("read without a thread reads the operator's last thread, but close refuses", async () => {
    const { pi, tool, fake } = setup();
    await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    await tool.execute("2", { action: "open", title: "Two", text: "second" }, undefined, undefined, fake.ctx);
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "reply", id: "t2", text: "answer", at: Date.now() } });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    const read = await tool.execute("3", { action: "read" }, undefined, undefined, fake.ctx);
    expect(read.details).toMatchObject({ action: "read", id: "t2" });
    expect(read.content[0].text).toContain("Operator: answer");
    // Closing is destructive: a dropped id must not pick the thread they are still answering.
    const closed = await tool.execute("4", { action: "close" }, undefined, undefined, fake.ctx);
    expect(closed.content[0].text).toBe(
      'viboard_close: missing required argument "thread". viboard_close takes: thread (string, required), answer (string, optional).',
    );
    expect(closed.details).toMatchObject({ action: "close", error: "invalid arguments" });
  });

  test("list, read, and post ignore an operator draft until the first message", async () => {
    const { pi, tool, fake, command } = setup();
    await command.handler("Fresh topic", fake.ctx);
    expect(stored(pi, 0)).toMatchObject({ kind: "create", id: "t1", title: "Fresh topic" });

    const draftList = await tool.execute("1", { action: "list" }, undefined, undefined, fake.ctx);
    expect(draftList.content[0].text).toBe(
      'Open ViBoard threads (2; 1 thread awaiting the operator\'s first message):\n- t2 [oversight] "General" · 1 message · last: Operator · "General"\n- t0 [todo 0/0] "TODO" · 1 message · last: Operator · "TODO"',
    );
    // Neither implicit default may land on the draft; they fall to the seeded Oversight thread.
    const draftRead = await tool.execute("2", { action: "read" }, undefined, undefined, fake.ctx);
    expect(draftRead.details).toMatchObject({ action: "read", id: "t2" });
    expect(draftRead.content[0].text).not.toContain("Fresh topic");
    const draftPost = await tool.execute("3", { action: "post", text: "third" }, undefined, undefined, fake.ctx);
    expect(draftPost.details).toMatchObject({ action: "post", id: "t2" });
    expect(pi.entries).toHaveLength(4);
    expect(stored(pi, 3)).toMatchObject({ kind: "post", id: "t2", text: "third" });

    // The operator's first message publishes it to the agent.
    pi.entries.push({
      customType: EVENT_TYPE,
      data: { v: 1, kind: "reply", id: "t1", text: "the real brief", at: Date.now() },
    });
    await pi.handlers.get("session_start")!({}, fakeCtx(pi).ctx);
    const list = await tool.execute("4", { action: "list" }, undefined, undefined, fake.ctx);
    expect(list.content[0].text).toContain('- t1 "Fresh topic" · 2 messages · last: Operator · "the real brief"');
    const read = await tool.execute("5", { action: "read" }, undefined, undefined, fake.ctx);
    expect(read.details).toMatchObject({ action: "read", id: "t1" });
    const post = await tool.execute("6", { action: "post", text: "third" }, undefined, undefined, fake.ctx);
    expect(post.details).toMatchObject({ action: "post", id: "t1" });
  });

  test("post without a thread skips the draft for the one visible thread", async () => {
    const { pi, tool, fake, command } = setup();
    await command.handler("Draft", fake.ctx);
    expect(stored(pi, 0)).toMatchObject({ kind: "create", id: "t1", title: "Draft" });
    await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    // The draft stays invisible: the implicit post lands on the Oversight thread t2, not the draft or One.
    const result = await tool.execute("2", { action: "post", text: "third" }, undefined, undefined, fake.ctx);
    expect(result.details).toMatchObject({ action: "post", id: "t2" });
    expect(stored(pi, 4)).toMatchObject({ kind: "post", id: "t2", text: "third" });
  });

  test("a notice row does not move the default thread", async () => {
    const { pi, tool, fake } = setup();
    await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    await tool.execute("2", { action: "open", title: "Two", text: "second" }, undefined, undefined, fake.ctx);
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "create", id: "t3", title: "General", oversight: true, at: 1 } });
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "reply", id: "t1", text: "answer", at: 10 } });
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "reply", id: "t2", text: "gate", at: 20, notice: "gate" } });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    const result = await tool.execute("3", { action: "post", text: "third" }, undefined, undefined, fake.ctx);
    expect(result.details).toMatchObject({ action: "post", id: "t1" });
  });

  test("post, list, read, and close work on an open thread", async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: async (pi, fake) => {
        await viboardTool(pi).execute(
          "1",
          { action: "open", title: "One", text: "first" },
          undefined,
          undefined,
          fake.ctx,
        );
      },
    });
    try {
      const tool = viboardTool(pi);
      const posted = await tool.execute("2", { action: "post", thread: "t1", text: "second", html: "<form><input name=b></form>" }, undefined, undefined, fake.ctx);
      expect(posted.content[0].text).toBe("Posted to ViBoard thread t1.");
      const list = await tool.execute("3", { action: "list" }, undefined, undefined, fake.ctx);
      expect(list.content[0].text).toContain("2 messages");
      const read = await tool.execute("4", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(read.content[0].text).toContain("[2] Director: second [form]");
      // The post above left an ask form open, so close refuses rather than dropping it.
      const refused = await tool.execute("5", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(refused.details).toMatchObject({ action: "close", id: "t1", error: "form open" });
      await deps.sendForm("t1", { b: "answer" });
      await tool.execute("6", { action: "post", thread: "t1", text: "third" }, undefined, undefined, fake.ctx);
      const requested = await tool.execute("7", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(requested.content[0].text).toBe(formatCloseRequestResult("t1"));
      expect(requested.details).toMatchObject({ action: "close", id: "t1" });
      expect(deps.board().threads.get("t1")!.status).toBe("open");
      expect(await deps.sendForm("t1", { close_request: "close" })).toEqual({ ok: true });
      expect(deps.board().threads.get("t1")!.status).toBe("closed");
      expect(widgetLines(fake)).toEqual(["ViBoard · 2 threads · 0 plans · 0 waiting · /viboard to open"]);
      const readClosed = await tool.execute("8", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(readClosed.content[0].text).toContain("(closed,");
    } finally {
      await close();
    }
  });

  test("read bounds a long thread, saves the full transcript, and names it in the marker", async () => {
    const { tool, fake } = setup();
    await openLongThread(tool, fake.ctx);
    const read = await tool.execute("read", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
    const text = read.content[0].text;
    expect(text.length).toBeLessThanOrEqual(MAX_READ_CHARS);
    expect(text).toContain("OPENING");
    expect(text).toContain("NEWEST");
    expect(text).not.toContain("MIDDLE-20");
    expect(text).toContain("messages 5-33 omitted");
    expect(text).toContain("local://artifact-1.log");
    expect(fake.savedArtifacts).toHaveLength(1);
    expect(fake.savedArtifacts[0]!.id).toBe("artifact-1");
    expect(fake.savedArtifacts[0]!.content).toContain("MIDDLE-20");
    expect(fake.savedArtifacts[0]!.content.length).toBeGreaterThan(MAX_READ_CHARS);
    expect(read.details).toEqual({ action: "read", id: "t1", open: 1 });
  });

  test("compact read spills a transcript over 4,000 chars while full mode keeps it whole", async () => {
    const body = (label: string) => `${label} ${"y".repeat(800 - label.length - 1)}`;
    const seedThread = async (tool: FakeTool, ctx: ExtensionContext): Promise<void> => {
      await tool.execute("open", { action: "open", title: "Medium", text: body("OPENING") }, undefined, undefined, ctx);
      for (let n = 2; n <= 6; n += 1) {
        await tool.execute(
          `post-${n}`,
          { action: "post", thread: "t1", text: body(`MIDDLE-${n}`) },
          undefined,
          undefined,
          ctx,
        );
      }
    };
    const full = setup();
    await seedThread(full.tool, full.fake.ctx);
    const fullRead = await full.tool.execute(
      "read",
      { action: "read", thread: "t1" },
      undefined,
      undefined,
      full.fake.ctx,
    );
    const fullText = fullRead.content[0]!.text;
    expect(fullText.length).toBeGreaterThan(COMPACT_READ_CHARS);
    expect(fullText.length).toBeLessThanOrEqual(MAX_READ_CHARS);
    expect(full.fake.savedArtifacts).toHaveLength(0);

    const compact = setup({ model: { name: "small", contextWindow: 32_000 } });
    await seedThread(compact.tool, compact.fake.ctx);
    await compact.pi.handlers.get("before_agent_start")!({ ...startEvent, systemPrompt: [] }, compact.fake.ctx);
    const compactRead = await compact.tool.execute(
      "read",
      { action: "read", thread: "t1" },
      undefined,
      undefined,
      compact.fake.ctx,
    );
    const compactText = compactRead.content[0]!.text;
    expect(compactText.length).toBeLessThanOrEqual(COMPACT_READ_CHARS);
    expect(compactText).toContain("local://artifact-1.log");
    expect(compact.fake.savedArtifacts).toHaveLength(1);
    expect(compact.fake.savedArtifacts[0]!.content).toBe(fullText);
    expect(compact.fake.savedArtifacts[0]!.content.length).toBeGreaterThan(COMPACT_READ_CHARS);
  });

  test("read returns an under-ceiling transcript without saving an artifact", async () => {
    const { tool, fake } = setup();
    await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    const read = await tool.execute("2", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(read.content[0].text).toBe('Thread t1 "One" (open, 1 message):\n[1] Director: first');
    expect(fake.savedArtifacts).toHaveLength(0);
    expect(read.details).toEqual({ action: "read", id: "t1", open: 1 });
  });

  test("read still succeeds with a no-link marker when the artifact save fails", async () => {
    for (const artifactSave of ["fail", "undefined"] as const) {
      const { pi, tool, fake } = setup({ artifactSave });
      await openLongThread(tool, fake.ctx);
      const read = await tool.execute("read", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
      const text = read.content[0].text;
      expect(text.length).toBeLessThanOrEqual(MAX_READ_CHARS);
      expect(text).toContain("messages 5-33 omitted (29 messages,");
      expect(text).toContain("; the full transcript was not saved. ...]");
      expect(text).not.toContain("local://");
      expect(text).not.toContain("undefined");
      expect(fake.savedArtifacts).toHaveLength(0);
      expect(read.details).toEqual({ action: "read", id: "t1", open: 1 });
      expect(pi.logger.warn.some(line => line.includes("could not save the full transcript"))).toBe(true);
    }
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
    expect(afterClose.content[0].text).not.toContain("Conversation size");
    const nextOpen = await tool.execute(
      "5",
      { action: "open", title: "Two", text: "next" },
      undefined,
      undefined,
      fake.ctx,
    );
    // Same board geometry: a repeat would spend tokens for nothing.
    expect(nextOpen.content[0].text).not.toContain("Conversation size");
    let resized: string | undefined;
    fake.actions.push(async ({ view }) => {
      view.render(80);
      const posted = await tool.execute(
        "6",
        { action: "post", thread: "t1", text: "fourth" },
        undefined,
        undefined,
        fake.ctx,
      );
      resized = posted.content[0].text;
      return { kind: "close" };
    });
    await command.handler("Fresh topic", fake.ctx);
    expect(resized).toContain("Conversation size");
  });

  test("post refuses unknown and closed threads; close is idempotent", async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: async (pi, fake) => {
        await viboardTool(pi).execute(
          "1",
          { action: "open", title: "One", text: "first" },
          undefined,
          undefined,
          fake.ctx,
        );
      },
    });
    try {
      const tool = viboardTool(pi);
      const unknown = await tool.execute("1", { action: "post", thread: "t9", text: "x" }, undefined, undefined, fake.ctx);
      expect(unknown.details.error).toBe("unknown thread");
      await tool.execute("2", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(await deps.sendForm("t1", { close_request: "close" })).toEqual({ ok: true });
      const closed = await tool.execute("3", { action: "post", thread: "t1", text: "x" }, undefined, undefined, fake.ctx);
      expect(closed.details.error).toBe("closed thread");
      const again = await tool.execute("4", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(again.details.error).toBe("already closed");
      expect(pi.entries).toHaveLength(6);
    } finally {
      await close();
    }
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
    expect(noTitle.details.error).toBe("invalid arguments");
    expect(noTitle.content[0].text).toBe(
      'viboard_open: missing required argument "title". viboard_open takes: title (string, required), text (string, required), html (string, optional).',
    );
    const noText = await tool.execute("2", { action: "open", title: "One" }, undefined, undefined, fake.ctx);
    expect(noText.details.error).toBe("invalid arguments");
    expect(noText.content[0].text).toBe(
      'viboard_open: missing required argument "text". viboard_open takes: title (string, required), text (string, required), html (string, optional).',
    );
    pi.appendError = new Error("disk full");
    const failed = await tool.execute("3", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    expect(failed.content[0].text).toContain("disk full");
    expect(pi.entries).toHaveLength(0);
    expect(fake.widget).toHaveLength(0);
  });

  test("list with no threads", async () => {
    const { tool, fake } = setup();
    const result = await tool.execute("1", { action: "list" }, undefined, undefined, fake.ctx);
    expect(result.content[0].text).toBe("No open ViBoard threads.");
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
    expect(text).toContain("Operator: Fresh topic");
    expect(stored(pi, 0)).toMatchObject({ kind: "create", id: "t1", title: "Fresh topic" });
    expect(fake.customCalls).toBe(1);
  });

  test("the mount focuses the board and teardown clears it", async () => {
    const release = Promise.withResolvers<undefined>();
    const { fake, command, viewRef } = setup({ actions: [async () => await release.promise] });
    const opening = command.handler("", fake.ctx);
    for (let step = 0; step < 40; step += 1) await Promise.resolve();
    const view = viewRef.view;
    if (!view) throw new Error("the board view was not built");
    expect(view.focused).toBe(true);
    release.resolve(undefined);
    await opening;
    expect(view.focused).toBe(false);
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
    expect(pi.entries).toHaveLength(3);
    expect(fake.customCalls).toBe(1);
    expect(fake.modeSetCalls).toEqual([]);
    expect(selected).toBe("t2");
    expect(focus).toBe("threads");
  });

  test("a post that lands while the board is closed chromes the card on reopen", async () => {
    const accent = "\x1b[38;5;33m";
    const muted = "\x1b[38;5;240m";
    const colors = {
      ...testTheme(),
      has: () => true,
      hex: () => "#303030",
      fg: (color: string, text: string) =>
        `\x1b[38;5;${color === "accent" ? 33 : color === "muted" ? 240 : 250}m${text}\x1b[39m`,
    } as Theme;
    setCurrentTheme(colors as never);
    let reopened = "";
    let selected = "";
    const { pi, tool, fake, command } = setup({
      settings: async () => ({ threadSort: "created" }),
      actions: [
        async ({ view }) => {
          view.render(120);
          return { kind: "close" };
        },
        async ({ view }) => {
          reopened = view.render(120).join("\n");
          for (let step = 0; step < 4 && view.selectedThreadId !== "t2"; step += 1) view.handleInput("\x1b[B");
          selected = view.render(120).join("\n");
          return { kind: "close" };
        },
      ],
    });
    await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    await tool.execute("2", { action: "open", title: "Two", text: "second" }, undefined, undefined, fake.ctx);
    await command.handler("", fake.ctx);
    // The director posts with no board mounted; the row must survive the reopen as unread.
    await tool.execute("3", { action: "post", thread: "t2", text: "news while closed" }, undefined, undefined, fake.ctx);
    await command.handler("", fake.ctx);
    const chromed = reopened.split("\n").find(line => line.includes("[t2]"))!;
    expect(chromed).toContain(`${accent}[t2]\x1b[39m`);
    const read = selected.split("\n").find(line => line.includes("[t2]"))!;
    expect(read).toContain(`${muted}[t2]\x1b[39m`);
  });

  test("empty args with no threads creates the General thread without prompting", async () => {
    let selected: string | undefined;
    let text = "";
    const { pi, fake, command } = setup({
      actions: [
        async ({ view }) => {
          text = view.render(120).join("\n");
          selected = view.selectedThreadId;
          return { kind: "close" };
        },
      ],
    });
    await command.handler("", fake.ctx);
    expect(stored(pi, 0)).toMatchObject({ kind: "create", id: "t1", title: "General", oversight: true });
    expect(fake.customCalls).toBe(1);
    expect(selected).toBe("t1");
    expect(text).toContain("OVERSIGHT General");
    expect(text).toContain("Operator: General");
    expect(widgetLines(fake)).toEqual(["ViBoard · 2 threads · 0 plans · 0 waiting · /viboard to open"]);
  });

  test("the Oversight thread cannot be closed and survives a resume", async () => {
    const { pi, tool, fake, command } = setup();
    await command.handler("", fake.ctx);
    const closed = await tool.execute("1", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(closed.content[0]!.text).toBe("ViBoard: the Oversight thread is permanent; post to it instead.");
    expect(closed.details).toMatchObject({ action: "close", id: "t1", error: "permanent" });
    await tool.execute("2", { action: "post", thread: "t1", text: "still here" }, undefined, undefined, fake.ctx);
    // A forged close entry in the transcript never takes it down.
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "close", id: "t1", at: Date.now() } });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    const read = await tool.execute("3", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(read.content[0]!.text).toContain('Thread t1 "General" (open, oversight, 2 messages)');
    const list = await tool.execute("4", { action: "list" }, undefined, undefined, fake.ctx);
    expect(list.content[0]!.text).toContain('[oversight] "General"');
    const again = await tool.execute("5", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(again.details).toMatchObject({ error: "permanent" });
  });

  test("ctrl-n Oversight with an existing one reports the error and appends nothing", async () => {
    let shown = "";
    const { pi, fake, command } = setup({
      actions: [
        async ({ view }) => {
          view.render(160);
          view.handleInput("\x0e");
          for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
          view.handleInput("\r");
          for (const char of "Oversight") view.handleInput(char);
          view.handleInput("\r");
          for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
          shown = view.render(160).join("\n");
          return { kind: "close" };
        },
      ],
    });
    await command.handler("", fake.ctx);
    expect(pi.entries).toHaveLength(2);
    expect(stored(pi, 0)).toMatchObject({ title: "General", oversight: true });
    expect(shown).toContain("already exists");
  });

  test("ctrl-n opens the kind menu and creates a new topic thread from input", async () => {
    let selected: string | undefined;
    let text = "";
    const { pi, fake, command } = setup({
      actions: [
        async ({ view }) => {
          view.render(120);
          view.handleInput("\x0e");
          for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
          view.handleInput("\r");
          for (const char of "From key") view.handleInput(char);
          view.handleInput("\r");
          for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
          selected = view.selectedThreadId;
          text = view.render(120).join("\n");
          return { kind: "close" };
        },
      ],
    });
    await command.handler("First", fake.ctx);
    expect(stored(pi, 3)).toMatchObject({ kind: "create", id: "t3", title: "From key" });
    expect(selected).toBe("t3");
    expect(text).toContain("Operator: From key");
    expect(widgetLines(fake)).toEqual(["ViBoard · 4 threads · 0 plans · 0 waiting · /viboard to open"]);
  });

  test("a cancelled new-thread menu opens nothing", async () => {
    const { pi, fake, command } = setup({
      actions: [
        async ({ view }) => {
          view.render(120);
          view.handleInput("\x0e");
          for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
          view.handleInput("\r");
          for (const char of "Discarded") view.handleInput(char);
          view.handleInput("\x1b");
          view.handleInput("\x1b");
          for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
          return { kind: "close" };
        },
      ],
    });
    await command.handler("First", fake.ctx);
    expect(pi.entries).toHaveLength(3);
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
    expect(pi.sent).toEqual([{ text: "[ViBoard thread t1] Fresh topic\n\nhello" }]);
    expect(stored(pi, 3)).toMatchObject({ kind: "reply", id: "t1", text: "hello" });
  });

  describe("operator input delivery", () => {
    test("an operator reply is sent without an aside option", async () => {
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
      expect(pi.sent).toHaveLength(1);
      expect(pi.sent[0]!.text).toBe("[ViBoard thread t1] Fresh topic\n\nhello");
      expect(pi.sent[0]!.options).toBeUndefined();
    });

    test("a form answer is sent without an aside option", async () => {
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
      expect(pi.sent).toHaveLength(1);
      expect(pi.sent[0]!.text).toContain("User answers:");
      expect(pi.sent[0]!.options).toBeUndefined();
    });

    test("a deadline reminder still carries an aside option", async () => {
      vi.useFakeTimers();
      try {
        const { pi, fake } = setup({ settings: async () => ({ successiveReplyDeadlineMode: "nudge" }) });
        pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "create", id: "t1", title: "Storage choice", at: Date.now() } });
        pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "reply", id: "t1", text: "Which one?", at: Date.now() } });
        await pi.handlers.get("session_start")!({}, fake.ctx);
        vi.advanceTimersByTime(30_000);
        for (let step = 0; step < 5; step += 1) await Promise.resolve();
        const nudge = pi.sent.find(entry => entry.text.includes(VIBE_DEADLINE_MARKER));
        expect(nudge?.options).toEqual({ deliverAs: "aside" });
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("composer slash commands", () => {
    const settle = async (): Promise<void> => {
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    };
    const typeThenEnter = (view: BoardView, line: string): void => {
      view.render(120);
      view.handleInput(line);
      view.handleInput("\r");
    };

    test("a known host command hands off to the host composer and closes", async () => {
      const { pi, fake, command } = setup({
        actions: [
          async ({ view }) => {
            typeThenEnter(view, "/git");
            return undefined;
          },
        ],
      });
      await command.handler("Fresh topic", fake.ctx);
      expect(fake.editorText).toBe("/git");
      expect(pi.sent).toEqual([]);
      expect(fake.notes.some(note => note.message.includes("runs in the host composer"))).toBe(true);
    });

    test("prompt templates and file slash commands hand off", async () => {
      const registry = AgentRegistry.global();
      registry.register({
        id: MAIN_AGENT_ID,
        displayName: "Main",
        kind: "main",
        session: {
          promptTemplates: [{ name: "feature-dev", description: "", content: "", source: "(user)" }],
          slashCommands: [{ name: "plugin:cmd", description: "", content: "", source: "test" }],
        } as never,
      });
      try {
        for (const line of ["/feature-dev add auth", "/plugin:cmd run"]) {
          const { pi, fake, command } = setup({
            actions: [
              async ({ view }) => {
                typeThenEnter(view, line);
                return undefined;
              },
            ],
          });
          await command.handler("Fresh topic", fake.ctx);
          expect(fake.editorText).toBe(line);
          expect(pi.sent).toEqual([]);
        }
      } finally {
        registry.unregister(MAIN_AGENT_ID);
      }
    });

    test("an armed agent_end reopens the board once", async () => {
      const { pi, fake, command } = setup({
        actions: [
          async ({ view }) => {
            typeThenEnter(view, "/git");
            return undefined;
          },
          { kind: "close" },
        ],
      });
      await command.handler("Fresh topic", fake.ctx);
      expect(fake.customCalls).toBe(1);
      pi.handlers.get("input")!({ text: "/git", source: "interactive" }, fake.ctx);
      pi.handlers.get("agent_end")!({}, fake.ctx);
      await settle();
      expect(fake.customCalls).toBe(2);
    });

    test("the composer key fallback reopens and consumes the key", async () => {
      const { pi, fake, command } = setup({
        actions: [
          async ({ view }) => {
            typeThenEnter(view, "/git");
            return undefined;
          },
          { kind: "close" },
        ],
      });
      await command.handler("Fresh topic", fake.ctx);
      pi.handlers.get("input")!({ text: "/git", source: "interactive" }, fake.ctx);
      expect(fake.composerKeyHandler).toBeDefined();
      expect(fake.composerKeyHandler!({})).toBe(true);
      await settle();
      expect(fake.customCalls).toBe(2);
      expect(fake.composerKeyHandler).toBeUndefined();
    });

    test("an unarmed event does not reopen", async () => {
      const { pi, fake, command } = setup({
        actions: [
          async ({ view }) => {
            typeThenEnter(view, "/git");
            return undefined;
          },
        ],
      });
      await command.handler("Fresh topic", fake.ctx);
      pi.handlers.get("agent_end")!({}, fake.ctx);
      await settle();
      expect(fake.customCalls).toBe(1);
    });

    test("a different submission disarms the return", async () => {
      const { pi, fake, command } = setup({
        actions: [
          async ({ view }) => {
            typeThenEnter(view, "/git");
            return undefined;
          },
        ],
      });
      await command.handler("Fresh topic", fake.ctx);
      pi.handlers.get("input")!({ text: "hello", source: "interactive" }, fake.ctx);
      expect(fake.composerKeyHandler).toBeUndefined();
      pi.handlers.get("agent_end")!({}, fake.ctx);
      await settle();
      expect(fake.customCalls).toBe(1);
    });

    test("/viboard stays in ViBoard even when the host lists it", async () => {
      const { pi, fake, command } = setup({
        actions: [
          async ({ view }) => {
            typeThenEnter(view, "/viboard plan auth token refresh");
            await settle();
            return { kind: "close" };
          },
        ],
      });
      pi.hostCommands = ["viboard"];
      await command.handler("Fresh topic", fake.ctx);
      expect(pi.sent).toEqual([]);
      expect(
        pi.entries.some(entry => {
          const data = entry.data as { kind?: string; title?: string };
          return data.kind === "open" && data.title === "auth token refresh";
        }),
      ).toBe(true);
    });
  });

  describe("session mode commands", () => {
    const settle = async (): Promise<void> => {
      for (let step = 0; step < 40; step += 1) await Promise.resolve();
    };
    const openCommandBoard = async (options: FakeCtxOptions = {}) => {
      const opened = await openBoard(options);
      return { ...opened, threadId: opened.view.selectedThreadId! };
    };
    const rendered = (view: BoardView): string => plain(view.render(120).join("\n"));
    const sentText = (pi: FakePi): string[] => pi.sent.map(entry => entry.text);

    test("/goal enters a goal with the whole line as its objective", async () => {
      const { pi, fake, deps, view, threadId, close } = await openCommandBoard();
      expect(await deps.viBoardCommand!("/goal ship the migration", threadId)).toBe(true);
      await settle();
      expect(fake.modeSetCalls).toEqual([{ mode: "goal", action: "enter", objective: "ship the migration" }]);
      expect(rendered(view)).toContain("goal set: ship the migration");
      expect(pi.sent).toEqual([]);
      await close();
    });

    test("/goal set strips the subcommand from the objective", async () => {
      const { pi, fake, deps, threadId, close } = await openCommandBoard();
      await deps.viBoardCommand!("/goal set keep the build green", threadId);
      await settle();
      expect(fake.modeSetCalls).toEqual([
        { mode: "goal", action: "enter", objective: "keep the build green" },
      ]);
      expect(pi.sent).toEqual([]);
      await close();
    });

    test("/goal show reports the active goal without a transition", async () => {
      const { pi, fake, deps, view, threadId, close } = await openCommandBoard({
        modes: { goal: { status: "active", objective: "ship it", tokenBudget: 1000 } },
      });
      await deps.viBoardCommand!("/goal show", threadId);
      await settle();
      expect(fake.modeSetCalls).toEqual([]);
      expect(rendered(view)).toContain("goal active: ship it (budget 1000 tokens)");
      expect(pi.sent).toEqual([]);
      await close();
    });

    test("/goal pause, resume, and drop map to their actions", async () => {
      const { deps, fake, threadId, close } = await openCommandBoard();
      for (const action of ["pause", "resume", "drop"] as const) {
        await deps.viBoardCommand!(`/goal ${action}`, threadId);
      }
      await settle();
      expect(fake.modeSetCalls).toEqual([
        { mode: "goal", action: "pause" },
        { mode: "goal", action: "resume" },
        { mode: "goal", action: "drop" },
      ]);
      await close();
    });

    test("/goal budget refuses without a transition and names the host composer", async () => {
      const { pi, fake, deps, view, threadId, close } = await openCommandBoard();
      await deps.viBoardCommand!("/goal budget 500", threadId);
      await settle();
      expect(fake.modeSetCalls).toEqual([]);
      expect(rendered(view)).toContain("host composer");
      expect(pi.sent).toEqual([]);
      await close();
    });

    test("/goal set without an objective refuses with usage", async () => {
      const { pi, fake, deps, view, threadId, close } = await openCommandBoard();
      await deps.viBoardCommand!("/goal set", threadId);
      await settle();
      expect(fake.modeSetCalls).toEqual([]);
      expect(rendered(view)).toContain("needs an objective");
      expect(pi.sent).toEqual([]);
      await close();
    });

    test("a busy goal transition shows the API message and sends nothing", async () => {
      const { pi, deps, view, threadId, close } = await openCommandBoard({
        modeSetFailure: { code: "busy", message: "The session is busy with a turn or compaction; retry once it is idle." },
      });
      await deps.viBoardCommand!("/goal ship it", threadId);
      await settle();
      expect(rendered(view)).toContain("The session is busy");
      expect(pi.sent).toEqual([]);
      expect(view.render(120).length).toBeGreaterThan(0);
      await close();
    });

    test("/vibe toggles off an active session and ignores a prompt", async () => {
      const { pi, fake, deps, view, threadId, close } = await openCommandBoard();
      await deps.viBoardCommand!("/vibe inspect auth", threadId);
      await settle();
      expect(fake.modeSetCalls).toEqual([{ mode: "vibe", action: "exit" }]);
      expect(rendered(view)).toContain("prompt was not sent");
      expect(pi.sent).toEqual([]);
      await close();
    });

    test("/vibe enters then sends its prompt as a board reply", async () => {
      const { pi, fake, deps, threadId, close } = await openCommandBoard();
      await deps.viBoardCommand!("/vibe", threadId);
      await settle();
      fake.modeSetCalls.length = 0;
      await deps.viBoardCommand!("/vibe inspect auth", threadId);
      await settle();
      expect(fake.modeSetCalls).toEqual([{ mode: "vibe", action: "enter" }]);
      expect(sentText(pi)).toHaveLength(1);
      expect(sentText(pi)[0]).toContain("inspect auth");
      await close();
    });

    test("a vibe conflict shows the API message and sends nothing", async () => {
      const { pi, deps, view, threadId, close } = await openCommandBoard({
        modeSetFailure: { code: "conflict", message: "Exit plan mode first." },
      });
      await deps.viBoardCommand!("/vibe inspect auth", threadId);
      await settle();
      expect(rendered(view)).toContain("Exit plan mode first.");
      expect(pi.sent).toEqual([]);
      await close();
    });

    test("/loop enters with an iteration limit and sends the prompt once", async () => {
      const { pi, fake, deps, view, threadId, close } = await openCommandBoard();
      await deps.viBoardCommand!("/loop 3 fix the tests", threadId);
      await settle();
      expect(fake.modeSetCalls).toEqual([
        {
          mode: "loop",
          action: "enter",
          prompt: "fix the tests",
          limit: { kind: "iterations", iterations: 3 },
        },
      ]);
      expect(rendered(view)).toContain("loop on");
      expect(sentText(pi)).toHaveLength(1);
      expect(sentText(pi)[0]).toContain("fix the tests");
      await close();
    });

    test("/loop parses a duration and an until condition", async () => {
      const { fake, deps, threadId, close } = await openCommandBoard();
      await deps.viBoardCommand!("/loop 10m --until 'bun test' fix the build", threadId);
      await settle();
      expect(fake.modeSetCalls).toEqual([
        {
          mode: "loop",
          action: "enter",
          prompt: "fix the build",
          limit: { kind: "duration", durationMs: 600_000 },
          condition: { command: "bun test", until: true },
        },
      ]);
      await close();
    });

    test("/loop replaces the prompt on an active loop", async () => {
      const { pi, fake, deps, view, threadId, close } = await openCommandBoard({
        modes: { loop: { status: "active" } },
      });
      await deps.viBoardCommand!("/loop new body", threadId);
      await settle();
      expect(fake.modeSetCalls).toEqual([{ mode: "loop", action: "enter", prompt: "new body" }]);
      expect(rendered(view)).toContain("loop prompt replaced");
      expect(sentText(pi)[0]).toContain("new body");
      await close();
    });

    test("a bare /loop exits an active loop", async () => {
      const { pi, fake, deps, view, threadId, close } = await openCommandBoard({
        modes: { loop: { status: "active" } },
      });
      await deps.viBoardCommand!("/loop", threadId);
      await settle();
      expect(fake.modeSetCalls).toEqual([{ mode: "loop", action: "exit" }]);
      expect(rendered(view)).toContain("loop off");
      expect(pi.sent).toEqual([]);
      await close();
    });

    test("/loop refuses to enable without an inline prompt", async () => {
      const { pi, fake, deps, view, threadId, close } = await openCommandBoard();
      await deps.viBoardCommand!("/loop 5", threadId);
      await settle();
      expect(fake.modeSetCalls).toEqual([]);
      expect(rendered(view)).toContain("needs its prompt here");
      expect(pi.sent).toEqual([]);
      await close();
    });

    test("an invalid loop flag shows the host usage and changes nothing", async () => {
      const { pi, fake, deps, view, threadId, close } = await openCommandBoard();
      await deps.viBoardCommand!("/loop --bogus x", threadId);
      await settle();
      expect(fake.modeSetCalls).toEqual([]);
      expect(rendered(view)).toContain("Unknown /loop flag");
      expect(pi.sent).toEqual([]);
      await close();
    });

    test("a busy loop transition shows the API message and sends nothing", async () => {
      const { pi, deps, view, threadId, close } = await openCommandBoard({
        modeSetFailure: { code: "busy", message: "The session is busy with a turn or compaction; retry once it is idle." },
      });
      await deps.viBoardCommand!("/loop 2 go", threadId);
      await settle();
      expect(rendered(view)).toContain("The session is busy");
      expect(pi.sent).toEqual([]);
      await close();
    });

    test("/rename stores a title and notices it", async () => {
      const { pi, deps, view, threadId, close } = await openCommandBoard();
      await deps.viBoardCommand!("/rename Release prep", threadId);
      await settle();
      expect(pi.sessionRenames).toEqual(["Release prep"]);
      expect(rendered(view)).toContain('session renamed to "Release prep"');
      await close();
    });

    test("/rename refuses an unchanged title and bare /rename declines", async () => {
      const { deps, view, threadId, close } = await openCommandBoard({ sessionName: "Release prep" });
      await deps.viBoardCommand!("/rename Release prep", threadId);
      await settle();
      expect(rendered(view)).toContain("did not change");
      expect(await deps.viBoardCommand!("/rename", threadId)).toBe(false);
      await close();
    });

    test("/btw asks a side turn and appends a BTW row", async () => {
      const requests: Array<{ promptText: string; tools?: false; purpose?: string }> = [];
      const { pi, deps, view, threadId, close } = await openCommandBoard({
        ephemeral: async request => {
          requests.push(request);
          return { replyText: "side answer" };
        },
      });
      await deps.viBoardCommand!("/btw what changed", threadId);
      await settle();
      expect(requests).toEqual([{ promptText: "what changed", tools: false, purpose: "btw" }]);
      expect(pi.transcript).toEqual([]);
      expect(pi.sent).toEqual([]);
      expect(pi.entries.some(entry => {
        const data = entry.data as { kind?: string; label?: string; text?: string };
        return data.kind === "post" && data.label === "BTW" && data.text === "side answer";
      })).toBe(true);
      expect(rendered(view)).toContain("side answer");
      await close();
    });

    test("/btw reports a failed side turn and stays open", async () => {
      const { deps, view, threadId, close } = await openCommandBoard({
        ephemeral: async () => {
          throw new Error("side turn exploded");
        },
      });
      await deps.viBoardCommand!("/btw what changed", threadId);
      await settle();
      expect(rendered(view)).toContain("side turn exploded");
      await close();
    });

    test("/btw declines without a question or without the host API", async () => {
      const { deps, threadId, close } = await openCommandBoard();
      expect(await deps.viBoardCommand!("/btw", threadId)).toBe(false);
      expect(await deps.viBoardCommand!("/btw what changed", threadId)).toBe(false);
      await close();
    });

    test("a BTW row survives closing and reopening the board", async () => {
      const release1 = Promise.withResolvers<undefined>();
      const release2 = Promise.withResolvers<undefined>();
      let deps: BoardViewDeps | undefined;
      const { pi, fake, command, viewRef } = setup({
        ephemeral: async () => ({ replyText: "persisted side answer" }),
        boardDeps: value => {
          deps = value;
        },
        actions: [async () => await release1.promise, async () => await release2.promise],
      });
      const first = command.handler("", fake.ctx);
      for (let step = 0; step < 80 && viewRef.view === undefined; step += 1) await Promise.resolve();
      const firstView = viewRef.view!;
      const threadId = firstView.selectedThreadId!;
      await deps!.viBoardCommand!("/btw what changed", threadId);
      await settle();
      expect(plain(firstView.render(120).join("\n"))).toContain("persisted side answer");
      release1.resolve(undefined);
      await first;
      const second = command.handler("", fake.ctx);
      for (let step = 0; step < 80 && viewRef.view === firstView; step += 1) await Promise.resolve();
      const secondView = viewRef.view!;
      expect(plain(secondView.render(120).join("\n"))).toContain("persisted side answer");
      release2.resolve(undefined);
      await second;
      expect(pi.transcript).toEqual([]);
    });
  });

  describe("board-native slash commands", () => {
    const settle = async (): Promise<void> => {
      for (let step = 0; step < 20; step += 1) await Promise.resolve();
    };
    const typeThenEnter = (view: BoardView, line: string): void => {
      view.render(120);
      view.handleInput(line);
      view.handleInput("\r");
    };
    /** Open the board on a fresh topic (input focused), type one command, then close. */
    const runInBoard = async (
      options: FakeCtxOptions,
      line: string,
      hooks: {
        prepare?: (pi: FakePi, fake: FakeCtx) => void;
        after?: (view: BoardView, pi: FakePi) => void;
      } = {},
    ): Promise<{ pi: FakePi; fake: FakeCtx }> => {
      const { pi, fake, command } = setup({
        ...options,
        actions: [
          async ({ view }) => {
            typeThenEnter(view, line);
            await settle();
            hooks.after?.(view, pi);
            return { kind: "close" };
          },
        ],
      });
      hooks.prepare?.(pi, fake);
      await command.handler("Fresh topic", fake.ctx);
      await settle();
      return { pi, fake };
    };
    const contextPosts = (pi: FakePi): Array<{ text?: string; label?: string }> =>
      pi.entries
        .map(entry => entry.data as { kind?: string; label?: string; text?: string })
        .filter(data => data.kind === "post" && data.label === CONTEXT_LABEL);

    test("/compact runs now when idle with the mode and focus", async () => {
      const { pi, fake } = await runInBoard(
        { idle: true, compactMap: () => undefined },
        "/compact handoff tighten the summary",
      );
      expect(fake.compactCalls).toBe(1);
      expect(fake.compactRequests[0]).toMatchObject({
        mode: "handoff",
        customInstructions: "tighten the summary",
        suppressContinuation: true,
      });
      expect(pi.sent).toEqual([]);
    });

    test("/compact queues mid-turn and drains at the terminal agent_end", async () => {
      const { pi, fake } = await runInBoard({ idle: false, compactMap: () => undefined }, "/compact remote");
      expect(fake.compactCalls).toBe(0);
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await settle();
      expect(fake.compactCalls).toBe(1);
      expect(fake.compactRequests[0]).toMatchObject({ mode: "remote", suppressContinuation: true });
    });

    test("/compact refuses focus on a mode that takes none", async () => {
      let frame = "";
      const { fake } = await runInBoard({ idle: true }, "/compact snapcompact why", {
        after: view => {
          frame = plain(view.render(120).join("\n"));
        },
      });
      expect(fake.compactCalls).toBe(0);
      expect(frame).toContain("/compact snapcompact does not take focus instructions.");
    });

    test("a second compaction refuses while the tool's request waits", async () => {
      let frame = "";
      const { pi, fake, command } = setup({
        idle: false,
        compactMap: () => undefined,
        actions: [
          async ({ view }) => {
            typeThenEnter(view, "/compact remote");
            await settle();
            frame = plain(view.render(120).join("\n"));
            return { kind: "close" };
          },
        ],
      });
      const context = pi.tools.find(candidate => candidate.name === "viboard_context")!;
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await context.execute("c1", { action: "compact", focus: "keep the plan" }, undefined, undefined, fake.ctx);
      await command.handler("Fresh topic", fake.ctx);
      await settle();
      expect(frame).toContain("already queued");
      expect(fake.compactCalls).toBe(0);
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await settle();
      expect(fake.compactRequests).toHaveLength(1);
      expect(fake.compactRequests[0]).toMatchObject({ customInstructions: "keep the plan" });
    });

    test("/shake passes the mode and paints one Context row", async () => {
      const modes: ShakeMode[] = [];
      const { pi } = await runInBoard(
        {
          shake: async (_ctx, mode) => {
            modes.push(mode);
            return { mode, toolResultsDropped: 0, blocksDropped: 0, tokensFreed: 0, imagesDropped: 1 };
          },
        },
        "/shake images",
      );
      expect(modes).toEqual(["images"]);
      const posts = contextPosts(pi);
      expect(posts).toHaveLength(3);
      expect(posts.every(post => post.text?.includes("1 image"))).toBe(true);
    });

    test("/shake bogus keeps the host sentence and does nothing", async () => {
      let frame = "";
      const { pi } = await runInBoard({}, "/shake bogus", {
        after: view => {
          frame = plain(view.render(120).join("\n"));
        },
      });
      expect(frame).toContain('Unknown /shake mode "bogus". Use elide, images, or thinking.');
      expect(contextPosts(pi)).toHaveLength(0);
    });

    test("a cancelled shake paints a notice and no row", async () => {
      let frame = "";
      const cancel = new Error("Compaction cancelled");
      cancel.name = "CompactionCancelledError";
      const { pi } = await runInBoard(
        {
          shake: async () => {
            throw cancel;
          },
        },
        "/shake",
        {
          after: view => {
            frame = plain(view.render(120).join("\n"));
          },
        },
      );
      expect(frame).toContain("shake cancelled");
      expect(contextPosts(pi)).toHaveLength(0);
    });

    test("/handoff --local saves a distinct artifact each run and calls no model", async () => {
      const { pi, fake } = await runInBoard({}, "/handoff --local", {
        prepare: (pi, _fake) => {
          pi.transcript.push({ role: "user", text: "ship the board" });
        },
        after: view => {
          typeThenEnter(view, "/handoff --local");
        },
      });
      expect(fake.compactCalls).toBe(0);
      expect(fake.savedArtifacts).toHaveLength(2);
      expect(new Set(fake.savedArtifacts.map(artifact => artifact.id)).size).toBe(2);
      const posts = contextPosts(pi);
      expect(posts).toHaveLength(6);
      const text = posts.map(post => post.text ?? "").join("\n");
      expect(text).toContain("/tmp/viboard/artifact-1.md");
      expect(text).toContain("/tmp/viboard/artifact-2.md");
      expect(fake.savedArtifacts[0]!.content).toContain("ship the board");
    });

    test("/plan opens a plan thread with the brief as its opening message and selects it", async () => {
      let selected: string | undefined;
      const { fake } = await runInBoard({}, "/plan auth refresh", {
        after: view => {
          selected = view.selectedThreadId;
        },
      });
      const plan = [...rebuildBoard(fake.ctx.sessionManager.getBranch()).threads.values()].find(
        thread => thread.kind === "plan",
      );
      if (!plan) throw new Error("no plan thread");
      expect(plan.title).toBe("auth refresh");
      expect(plan.planPath).toBe("local://auth-refresh-plan.md");
      expect(formatReadThread(plan)).toContain("Director: auth refresh");
      expect(selected).toBe(plan.id);
    });

    test("/plan derives a short subject and keeps the whole brief", async () => {
      const brief =
        'Fix "quoted" `input` → parse: drop the stale title rule. Keep every "quote", `tick` and → arrow in ' +
        "the opening message, then re-run the board gate before shipping.";
      let selected: string | undefined;
      const { fake } = await runInBoard({}, `/plan ${brief}`, {
        after: view => {
          selected = view.selectedThreadId;
        },
      });
      const plan = [...rebuildBoard(fake.ctx.sessionManager.getBranch()).threads.values()].find(
        thread => thread.kind === "plan",
      );
      if (!plan) throw new Error("no plan thread");
      expect(plan.title).toBe(planSubject(brief));
      expect(plan.planPath).toBe("local://Fix-quoted-input-parse-drop-the-stale-title-rule-plan.md");
      expect(formatReadThread(plan)).toContain(brief);
      expect(selected).toBe(plan.id);
    });

    test("/plan truncates an over-long subject slug instead of refusing", async () => {
      const brief =
        "Refactor the authentication callback pipeline so every refresh token rotates exactly once. " +
        "Keep the opening message whole.";
      const { fake } = await runInBoard({}, `/plan ${brief}`);
      const plan = [...rebuildBoard(fake.ctx.sessionManager.getBranch()).threads.values()].find(
        thread => thread.kind === "plan",
      );
      if (!plan) throw new Error("no plan thread");
      expect(plan.title).toBe(planSubject(brief));
      const slug = planSlug(plan.planPath!);
      if (slug === undefined) throw new Error(`unparsable plan path ${plan.planPath}`);
      expect(slug).toBe("Refactor-the-authentication-callback-pipeline-so-every-refresh");
      expect(formatReadThread(plan)).toContain(brief);
    });

    test("/plan sanitizes a subject with path separators instead of refusing", async () => {
      const brief = "Fix the a/b parser split, see ../design notes.";
      const { fake } = await runInBoard({}, `/plan ${brief}`);
      const plan = [...rebuildBoard(fake.ctx.sessionManager.getBranch()).threads.values()].find(
        thread => thread.kind === "plan",
      );
      if (!plan) throw new Error("no plan thread");
      expect(plan.title).toBe(brief);
      expect(plan.planPath).toBe("local://Fixtheabparsersplitseedesignnotes-plan.md");
      const slug = planSlug(plan.planPath!);
      if (slug === undefined) throw new Error(`unparsable plan path ${plan.planPath}`);
      expect(slug).not.toContain("..");
      expect(formatReadThread(plan)).toContain(brief);
    });

    test("/plan with a repeated subject opens a second thread on a numbered path", async () => {
      const { fake, command } = setup({ actions: [{ kind: "close" }, { kind: "close" }] });
      await command.handler("plan auth refresh", fake.ctx);
      await command.handler("plan auth refresh", fake.ctx);
      const plans = [...rebuildBoard(fake.ctx.sessionManager.getBranch()).threads.values()]
        .filter(thread => thread.kind === "plan")
        .map(thread => thread.planPath);
      expect(plans).toEqual(["local://auth-refresh-plan.md", "local://auth-refresh-2-plan.md"]);
      expect(fake.customCalls).toBe(2);
    });

    test("bare /plan warns and creates nothing", async () => {
      let frame = "";
      const { pi } = await runInBoard({}, "/plan", {
        after: view => {
          frame = plain(view.render(120).join("\n"));
        },
      });
      expect(frame).toContain("give the plan a topic");
      const threads = pi.entries
        .map(entry => entry.data as { kind?: string; title?: string; oversight?: boolean })
        .filter(
          data =>
            (data.kind === "create" || data.kind === "open") &&
            data.title !== "Fresh topic" &&
            data.oversight !== true,
        );
      expect(threads).toEqual([]);
    });

    test("/plan-review selects the newer undecided review and focuses its form", async () => {
      let selected: string | undefined;
      let focus: string | undefined;
      const { pi, fake, command } = setup({
        actions: [
          async ({ view }) => {
            view.render(120);
            for (let step = 0; step < 6 && view.focus !== "input"; step += 1) view.handleInput("\t");
            expect(view.selectedThreadId).toBe("t4");
            typeThenEnter(view, "/plan-review");
            await settle();
            selected = view.selectedThreadId;
            focus = view.focus;
            return { kind: "close" };
          },
        ],
      });
      pi.entries.push({
        customType: EVENT_TYPE,
        data: { v: 1, kind: "create", id: "t1", title: "Auth", plan: { path: "local://auth-plan.md" }, at: 1 },
      });
      pi.entries.push({
        customType: EVENT_TYPE,
        data: { v: 1, kind: "propose", id: "t1", path: "local://auth-plan.md", text: "Plan: auth", html: planChoiceHtml(), at: 10 },
      });
      pi.entries.push({
        customType: EVENT_TYPE,
        data: { v: 1, kind: "create", id: "t2", title: "Billing", plan: { path: "local://billing-plan.md" }, at: 2 },
      });
      pi.entries.push({
        customType: EVENT_TYPE,
        data: { v: 1, kind: "propose", id: "t2", path: "local://billing-plan.md", text: "Plan: billing", html: planChoiceHtml(), at: 20 },
      });
      pi.entries.push({
        customType: EVENT_TYPE,
        data: { v: 1, kind: "create", id: "t3", title: "Draft", plan: { path: "local://draft-plan.md" }, at: 30 },
      });
      await pi.handlers.get("session_start")!({}, fake.ctx);
      await command.handler("", fake.ctx);
      await settle();
      expect(selected).toBe("t2");
      expect(focus).toBe("form");
    });

    test("/plan-review without a waiting review notifies and leaves selection", async () => {
      let selected: string | undefined;
      let frame = "";
      const { pi, fake, command } = setup({
        actions: [
          async ({ view }) => {
            view.render(120);
            for (let step = 0; step < 6 && view.focus !== "input"; step += 1) view.handleInput("\t");
            typeThenEnter(view, "/plan-review");
            await settle();
            selected = view.selectedThreadId;
            frame = plain(view.render(120).join("\n"));
            return { kind: "close" };
          },
        ],
      });
      pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "create", id: "t1", title: "Work", at: 1 } });
      await pi.handlers.get("session_start")!({}, fake.ctx);
      await command.handler("", fake.ctx);
      await settle();
      expect(selected).toBe("t2");
      expect(frame).toContain("no plan review");
    });

    test("an inline row runs in place, an argument row without one hands off", async () => {
      const runs: string[] = [];
      const provider = {
        getSuggestions: async () => null,
        trySyncMidPromptSlashCompletion: (lines: string[], line: number, column: number) => {
          const text = lines[line]!.slice(0, column);
          if (text === "x /settings") {
            return {
              items: [
                {
                  value: "",
                  label: "settings",
                  inlineAction: { accept: "enter" as const, run: () => runs.push("settings") },
                },
              ],
              prefix: "",
            };
          }
          if (text === "x /model gpt-x") return { items: [{ value: "gpt-x", label: "gpt-x" }], prefix: "gpt-x" };
          return null;
        },
      };
      const inline = await runInBoard({ autocompleteProvider: provider }, "/settings");
      expect(runs).toEqual(["settings"]);
      expect(inline.fake.editorText).toBeUndefined();
      const handed = await runInBoard({ autocompleteProvider: provider }, "/model gpt-x");
      expect(handed.fake.editorText).toBe("/model gpt-x");
    });
  });

  describe("queued operator input", () => {
    const seedTopic = async (pi: FakePi, fake: FakeCtx): Promise<void> => {
      pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "create", id: "t1", title: "Storage choice", at: 1 } });
      await pi.handlers.get("session_start")!({}, fake.ctx);
    };
    const seedMixed = async (pi: FakePi, fake: FakeCtx): Promise<void> => {
      pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "create", id: "t1", title: "General", oversight: true, at: 1 } });
      pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "create", id: "t2", title: "Topic", at: 2 } });
      await pi.handlers.get("session_start")!({}, fake.ctx);
    };
    const drain = async (): Promise<void> => {
      for (let step = 0; step < 10; step += 1) await Promise.resolve();
    };
    const startWait = (pi: FakePi, fake: FakeCtx): void => {
      pi.handlers.get("tool_execution_start")!({ toolCallId: "w", toolName: "vibe_wait", args: {} }, fake.ctx);
    };
    const endWait = (pi: FakePi, fake: FakeCtx): void => {
      pi.handlers.get("tool_execution_end")!({ toolCallId: "w", toolName: "vibe_wait", isError: false }, fake.ctx);
    };
    /** Open a second thread, t2 on top of `seedTopic`, with a form the operator has not answered. */
    const openFormThread = async (pi: FakePi, fake: FakeCtx): Promise<void> => {
      await viboardTool(pi).execute(
        "f",
        {
          action: "open",
          title: "Migration",
          text: "Which store?",
          html: '<form><p>Which store?</p><input name="store" value="redis"></form>',
        },
        undefined,
        undefined,
        fake.ctx,
      );
    };

    test("a turn boundary saves the composer draft, and typing alone saves nothing", async () => {
      const { pi, fake, view, close } = await openBoard({ seed: seedTopic });
      view.render(120);
      for (let step = 0; step < 4 && view.focus !== "input"; step += 1) view.handleInput("\t");
      view.handleInput("half");
      expect(pi.entries.filter(entry => entry.customType === DRAFT_TYPE)).toHaveLength(0);
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      expect(pi.entries.filter(entry => entry.customType === DRAFT_TYPE)).toHaveLength(1);
      expect(pi.entries.filter(entry => entry.customType === DRAFT_TYPE)[0]!.data).toMatchObject({ id: "t2", text: "half" });
      view.handleInput("!");
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      expect(pi.entries.filter(entry => entry.customType === DRAFT_TYPE)).toHaveLength(2);
      expect(pi.entries.filter(entry => entry.customType === DRAFT_TYPE)[1]!.data).toMatchObject({ id: "t2", text: "half!" });
      await close();
    });

    test("a reply during a turn is held, then sent at a wait with no options", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedTopic });
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      expect(await deps.sendReply("t1", "hello")).toEqual({ ok: true });
      expect(pi.sent).toHaveLength(0);
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
      // A held reply is not a transcript row yet: only the queue and the pending band know it.
      expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual(["Storage choice"]);
      expect(deps.pendingReplies!().map(row => row.text)).toEqual(["hello"]);
      startWait(pi, fake);
      await drain();
      expect(pi.sent).toHaveLength(1);
      expect(pi.sent[0]!.text).toBe("[ViBoard thread t1] Storage choice\n\nhello");
      expect(pi.sent[0]!.options).toBeUndefined();
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
      expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual([
        "Storage choice",
        "hello",
      ]);
      expect(deps.pendingReplies!()).toHaveLength(0);
      await close();
    });

    test("a reply queued mid-turn makes the card report it", async () => {
      const { pi, fake, deps, view, close } = await openBoard({ seed: seedTopic });
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      expect(plain(view.render(120).join("\n"))).toContain("waiting for agent");
      expect(await deps.sendReply("t1", "hello")).toEqual({ ok: true });
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
      expect(plain(view.render(120).join("\n"))).toContain("1 response queued");
      await close();
    });

    test("a held reply is sent when the turn ends", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedTopic });
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await deps.sendReply("t1", "later");
      expect(pi.sent).toHaveLength(0);
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drain();
      expect(pi.sent.map(entry => entry.text)).toEqual(["[ViBoard thread t1] Storage choice\n\nlater"]);
      await close();
    });

    test("an oversight reply is flushed before an ordinary one", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedMixed });
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await deps.sendReply("t2", "topic");
      await deps.sendReply("t1", "over");
      expect(deps.queueCounts!()).toEqual({ oversight: 1, queued: 1 });
      startWait(pi, fake);
      await drain();
      expect(pi.sent.map(entry => entry.text)).toEqual([
        "[ViBoard thread t1] General\n\nover",
        "[ViBoard thread t2] Topic\n\ntopic",
      ]);
      await close();
    });

    test("a form answer is held and flushed like a reply", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedTopic });
      await viboardTool(pi).execute(
        "1",
        {
          action: "open",
          title: "Migration",
          text: "Which store?",
          html: '<form><p>Which store?</p><input name="store" value="redis"></form>',
        },
        undefined,
        undefined,
        fake.ctx,
      );
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      expect(await deps.sendForm("t3", { store: "redis" })).toEqual({ ok: true });
      expect(pi.sent).toHaveLength(0);
      startWait(pi, fake);
      await drain();
      expect(pi.sent).toHaveLength(1);
      expect(pi.sent[0]!.text).toContain("User answers:");
      expect(pi.sent[0]!.options).toBeUndefined();
      await close();
    });

    test("a reply on a thread with an open form waits past the wait and the turn end", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedTopic });
      await openFormThread(pi, fake);
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await deps.sendReply("t3", "note");
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
      startWait(pi, fake);
      await drain();
      expect(pi.sent).toHaveLength(0);
      endWait(pi, fake);
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drain();
      expect(pi.sent).toHaveLength(0);
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
      // The next turn still holds it; the answer queues in front, and the next wait ships both.
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await drain();
      expect(pi.sent).toHaveLength(0);
      expect(await deps.sendForm("t3", { store: "redis" })).toEqual({ ok: true });
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 2 });
      startWait(pi, fake);
      await drain();
      expect(pi.sent).toHaveLength(2);
      expect(pi.sent[0]!.text).toContain("User answers:");
      expect(pi.sent[1]!.text).toBe("[ViBoard thread t3] Migration\n\nnote");
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
      await close();
    });

    test("a form answer during a wait goes at once", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedTopic });
      await openFormThread(pi, fake);
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      startWait(pi, fake);
      expect(await deps.sendForm("t3", { store: "redis" })).toEqual({ ok: true });
      expect(pi.sent).toHaveLength(1);
      expect(pi.sent[0]!.text).toContain("User answers:");
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
      expect(deps.pendingReplies!()).toHaveLength(0);
      await close();
    });

    test("another thread's reply still flushes while a form is open", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedTopic });
      await openFormThread(pi, fake);
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await deps.sendReply("t3", "held");
      await deps.sendReply("t1", "free");
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 2 });
      startWait(pi, fake);
      await drain();
      expect(pi.sent.map(entry => entry.text)).toEqual(["[ViBoard thread t1] Storage choice\n\nfree"]);
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
      await close();
    });

    test("a form answer joins the front, ahead of an oversight item", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedMixed });
      await openFormThread(pi, fake);
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await deps.sendReply("t2", "topic");
      await deps.sendReply("t1", "over");
      expect(deps.queueCounts!()).toEqual({ oversight: 1, queued: 1 });
      expect(await deps.sendForm("t3", { store: "redis" })).toEqual({ ok: true });
      expect(deps.queueCounts!()).toEqual({ oversight: 1, queued: 2 });
      startWait(pi, fake);
      await drain();
      expect(pi.sent).toHaveLength(3);
      expect(pi.sent[0]!.text).toContain("User answers:");
      expect(pi.sent[1]!.text).toBe("[ViBoard thread t1] General\n\nover");
      expect(pi.sent[2]!.text).toBe("[ViBoard thread t2] Topic\n\ntopic");
      await close();
    });

    test("a deferred prompt queues while idle and ships at the turn end", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedTopic });
      expect(await deps.sendReply("t1", "later", true)).toEqual({ ok: true });
      expect(pi.sent).toHaveLength(0);
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drain();
      expect(pi.sent.map(entry => entry.text)).toEqual(["[ViBoard thread t1] Storage choice\n\nlater"]);
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
      await close();
    });

    test("an immediate reply ships while idle behind a deferred prompt", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedTopic });
      expect(await deps.sendReply("t1", "later", true)).toEqual({ ok: true });
      expect(await deps.sendReply("t1", "now")).toEqual({ ok: true });
      await drain();
      expect(pi.sent.map(entry => entry.text)).toEqual(["[ViBoard thread t1] Storage choice\n\nnow"]);
      expect(pi.sent[0]!.options).toBeUndefined();
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
      // The deferred prompt still waits for a turn end and ships after the immediate reply.
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drain();
      expect(pi.sent.map(entry => entry.text)).toEqual([
        "[ViBoard thread t1] Storage choice\n\nnow",
        "[ViBoard thread t1] Storage choice\n\nlater",
      ]);
      expect(pi.sent[1]!.options).toBeUndefined();
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
      expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual([
        "Storage choice",
        "now",
        "later",
      ]);
      await close();
    });

    test("a deferred prompt waits even while a wait is in flight", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedTopic });
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      startWait(pi, fake);
      expect(await deps.sendReply("t1", "not yet", true)).toEqual({ ok: true });
      expect(pi.sent).toHaveLength(0);
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
      endWait(pi, fake);
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drain();
      expect(pi.sent.map(entry => entry.text)).toEqual(["[ViBoard thread t1] Storage choice\n\nnot yet"]);
      await close();
    });

    test("an empty Enter ships the queued head as a steer without a recall", async () => {
      const { pi, fake, deps, view, close } = await openBoard({ seed: seedTopic });
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await deps.sendReply("t1", "later");
      expect(pi.sent).toHaveLength(0);
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
      // No row before the send; the band carries it.
      expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual(["Storage choice"]);
      expect(deps.pendingReplies!().map(row => row.text)).toEqual(["later"]);
      view.render(120);
      view.reveal("t1", "threads");
      view.render(120);
      // Enter focuses Input, the next Enter ships the queue head.
      view.handleInput("\r");
      view.handleInput("\r");
      await drain();
      expect(pi.sent.map(entry => entry.text)).toEqual(["[ViBoard thread t1] Storage choice\n\nlater"]);
      expect(pi.sent[0]!.options).toBeUndefined();
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
      const recalls = pi.entries.flatMap((_, index) => {
        const data = stored(pi, index);
        return data.kind === "recall" ? [data] : [];
      });
      expect(recalls).toHaveLength(0);
      // The one row lands at the send, and the band clears with it.
      expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual([
        "Storage choice",
        "later",
      ]);
      expect(deps.pendingReplies!()).toHaveLength(0);
      await close();
    });

    test("the composer hint names what the selected thread's queue offers", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedMixed });
      expect(deps.queueHint!("t2")).toBeUndefined();
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await deps.sendReply("t2", "hold", true);
      expect(deps.queueHint!("t2")).toBe("recall");
      // Another thread's queue never answers for this one.
      expect(deps.queueHint!("t1")).toBeUndefined();
      await deps.sendReply("t2", "now");
      expect(deps.queueHint!("t2")).toBe("ship");
      await close();
    });

    test("shipping takes the oldest non-deferred prompt and leaves deferred ones queued", async () => {
      const { pi, fake, deps, view, close } = await openBoard({ seed: seedTopic });
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await deps.sendReply("t1", "first");
      await deps.sendReply("t1", "hold", true);
      await deps.sendReply("t1", "second");
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 3 });
      view.render(120);
      view.reveal("t1", "threads");
      view.render(120);
      view.handleInput("\r");
      view.handleInput("\r");
      await drain();
      view.handleInput("\r");
      await drain();
      expect(pi.sent.map(entry => entry.text)).toEqual([
        "[ViBoard thread t1] Storage choice\n\nfirst",
        "[ViBoard thread t1] Storage choice\n\nsecond",
      ]);
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
      await close();
    });

    test("a deferred prompt is never shipped by Enter but is still recallable", async () => {
      const { pi, deps, view, close } = await openBoard({ seed: seedTopic });
      expect(await deps.sendReply("t1", "later", true)).toEqual({ ok: true });
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
      view.render(120);
      view.handleInput("\r");
      view.handleInput("\r");
      await drain();
      expect(pi.sent).toHaveLength(0);
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
      expect(deps.recallQueued!("t1")).toBe("later");
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
      // A recall removes only the item: nothing was ever written, so nothing needs erasing.
      const recalls = pi.entries.flatMap((_, index) => {
        const data = stored(pi, index);
        return data.kind === "recall" ? [data] : [];
      });
      expect(recalls).toHaveLength(0);
      expect(deps.pendingReplies!()).toHaveLength(0);
      expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual(["Storage choice"]);
      await close();
    });

    test("shipping and recalling stay inside the selected thread", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedMixed });
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await deps.sendReply("t2", "a");
      await deps.sendReply("t2", "b");
      // Oversight items join the front, so t2's replies sit behind this one.
      await deps.sendReply("t1", "over");
      expect(await deps.shipQueued!("t2")).toEqual({ ok: true });
      expect(pi.sent.map(entry => entry.text)).toEqual(["[ViBoard thread t2] Topic\n\na"]);
      expect(deps.recallQueued!("t2")).toBe("b");
      expect(deps.queueCounts!()).toEqual({ oversight: 1, queued: 0 });
      // The shipped row is on the board; the recalled and the still-held ones are not.
      expect(deps.board().threads.get("t2")!.messages.map(message => message.text)).toEqual(["Topic", "a"]);
      expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual(["General"]);
      expect(deps.pendingReplies!().map(row => row.text)).toEqual(["over"]);
      await close();
    });

    test("successive recalls take the newest items of their own thread", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedMixed });
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await deps.sendReply("t2", "first");
      await deps.sendReply("t2", "second");
      // Oversight items join the front, so t2's replies sit behind this one.
      await deps.sendReply("t1", "over");
      expect(deps.recallQueued!("t2")).toBe("second");
      expect(deps.recallQueued!("t2")).toBe("first");
      expect(deps.queueCounts!()).toEqual({ oversight: 1, queued: 0 });
      // Recalls only drop pending items; nothing was written to remove, and the other thread keeps its item.
      expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual(["General"]);
      expect(deps.board().threads.get("t2")!.messages.map(message => message.text)).toEqual(["Topic"]);
      expect(deps.pendingReplies!().map(row => row.text)).toEqual(["over"]);
      const recalls = pi.entries.flatMap((_, index) => {
        const data = stored(pi, index);
        return data.kind === "recall" ? [data] : [];
      });
      expect(recalls).toHaveLength(0);
      await close();
    });

    test("a recall takes the item back without writing an event", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedTopic });
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await deps.sendReply("t1", "keep me");
      // A recall is queue-only, so a failing append store cannot affect it.
      pi.appendError = new Error("disk");
      expect(deps.recallQueued!("t1")).toBe("keep me");
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
      expect(deps.pendingReplies!()).toHaveLength(0);
      expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual(["Storage choice"]);
      const recalls = pi.entries.flatMap((_, index) => {
        const data = stored(pi, index);
        return data.kind === "recall" ? [data] : [];
      });
      expect(recalls).toHaveLength(0);
      await close();
    });

    test("a failed ship keeps the row and drops the item with no retry", async () => {
      const { pi, fake, deps, view, close } = await openBoard({ seed: seedTopic });
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await deps.sendReply("t1", "keep me");
      pi.sendError = new Error("boom");
      view.render(120);
      view.reveal("t1", "threads");
      view.render(120);
      view.handleInput("\r");
      view.handleInput("\r");
      await drain();
      expect(pi.sent).toHaveLength(0);
      // The row landed before the send, so the item is gone: re-queueing it would duplicate the row.
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
      expect(deps.pendingReplies!()).toHaveLength(0);
      expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual([
        "Storage choice",
        "keep me",
      ]);
      expect(plain(view.render(120).join("\n"))).toContain("could not be delivered (boom)");
      pi.sendError = undefined;
      view.handleInput("\r");
      await drain();
      expect(pi.sent).toHaveLength(0);
      await close();
    });

    test("a closed form thread refuses its held reply instead of shipping it rowless", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedTopic });
      await viboardTool(pi).execute("o", { action: "open", title: "Second", text: "second" }, undefined, undefined, fake.ctx);
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await viboardTool(pi).execute("c", { action: "close", thread: "t3" }, undefined, undefined, fake.ctx);
      await deps.sendReply("t3", "late");
      startWait(pi, fake);
      await drain();
      expect(pi.sent).toHaveLength(0);
      endWait(pi, fake);
      // Answering the close request moves the agreement ahead of the held reply and closes the
      // thread at delivery; the held reply can no longer be stored, so it is refused.
      expect(await deps.sendForm("t3", { close_request: "close" })).toEqual({ ok: true });
      startWait(pi, fake);
      await drain();
      expect(pi.sent).toHaveLength(1);
      expect(pi.sent[0]!.text).toContain('"close_request": "close"');
      expect(pi.sent.some(entry => entry.text.includes("late"))).toBe(false);
      expect(fake.notes).toContainEqual({
        message: "ViBoard: thread t3 is closed; the reply was not sent.",
        type: "error",
      });
      const thread = deps.board().threads.get("t3")!;
      expect(thread.status).toBe("closed");
      expect(thread.messages.map(message => message.text)).not.toContain("late");
      await close();
    });

    test("an immediate send whose thread closed behind an earlier task is refused, not shipped rowless", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedMixed });
      // A deferred prompt on the permanent oversight thread gives the wait flush something to
      // ship, leaving the serialized tail pending for the two immediate sends queued behind it.
      expect(await deps.sendReply("t1", "parked", true)).toEqual({ ok: true });
      await viboardTool(pi).execute("c", { action: "close", thread: "t2" }, undefined, undefined, fake.ctx);
      startWait(pi, fake);
      // In the same tick, the close answer and a reply both enqueue while the wait flush's task
      // is still on the tail. Committing the close answer closes t2 before the reply's task runs.
      const answer = deps.sendForm("t2", { close_request: "close" });
      const late = deps.sendReply("t2", "late");
      expect(await answer).toEqual({ ok: true });
      expect(await late).toEqual({ ok: true });
      await drain();
      expect(fake.notes).toContainEqual({
        message: "ViBoard: thread t2 is closed; the reply was not sent.",
        type: "error",
      });
      expect(pi.sent.map(entry => entry.text)).toContain("[ViBoard thread t1] General\n\nparked");
      expect(pi.sent.some(entry => entry.text.includes("late"))).toBe(false);
      const thread = deps.board().threads.get("t2")!;
      expect(thread.status).toBe("closed");
      expect(thread.messages.map(message => message.text)).not.toContain("late");
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
      expect(deps.pendingReplies!()).toHaveLength(0);
      await close();
    });

    test("a Worker steer is held and flushed like a reply", async () => {
      const { pi, fake, deps, close } = await openBoard({
        ircSession: () => ({ subscribe: () => () => {} }) as unknown as IrcSession,
        seed: seedTopic,
      });
      pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, { id: "0-Explore", agent: "Explore", agentSource: "user", status: "started", index: 0 });
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      expect(deps.sendIrcSteer!("t3", "tighten")).toEqual({ ok: true });
      expect(pi.sent).toHaveLength(0);
      // A steer has no Conversation row, so nothing is painted and the band stays empty.
      expect(deps.pendingReplies!()).toHaveLength(0);
      startWait(pi, fake);
      await drain();
      expect(pi.sent).toHaveLength(1);
      expect(pi.sent[0]!.text).toContain("tighten");
      await close();
    });

    test("input sent while a wait already runs goes at once", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedTopic });
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      startWait(pi, fake);
      expect(await deps.sendReply("t1", "now")).toEqual({ ok: true });
      expect(pi.sent.map(entry => entry.text)).toEqual(["[ViBoard thread t1] Storage choice\n\nnow"]);
      await close();
    });

    test("queued input flushes at a wait while an earlier plain send's run is still settling", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedTopic });
      const runGate = Promise.withResolvers<void>();
      // A plain send to an idle host starts a run and its promise settles only when that run ends.
      pi.sendGate = runGate.promise;
      expect(await deps.sendReply("t1", "first")).toEqual({ ok: true });
      await drain();
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      // Sends admitted into the streaming run resolve at once.
      pi.sendGate = undefined;
      expect(await deps.sendReply("t1", "held")).toEqual({ ok: true });
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
      startWait(pi, fake);
      await drain();
      // The wait's flush must not queue behind the first send's run lifetime.
      expect(pi.sent.map(entry => entry.text)).toEqual(["[ViBoard thread t1] Storage choice\n\nheld"]);
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
      expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual([
        "Storage choice",
        "first",
        "held",
      ]);
      runGate.resolve();
      await drain();
      await close();
    });

    test("recall then resend during a wait delivers instead of vanishing behind an unsettled send", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedTopic });
      const runGate = Promise.withResolvers<void>();
      pi.sendGate = runGate.promise;
      await deps.sendReply("t1", "first");
      await drain();
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      pi.sendGate = undefined;
      await deps.sendReply("t1", "recalled");
      expect(deps.recallQueued!("t1")).toBe("recalled");
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
      startWait(pi, fake);
      await drain();
      // The wait makes the composer send immediately; it must not disappear into a pending flush.
      expect(await deps.sendReply("t1", "recalled")).toEqual({ ok: true });
      await drain();
      expect(pi.sent.map(entry => entry.text)).toEqual(["[ViBoard thread t1] Storage choice\n\nrecalled"]);
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
      expect(deps.pendingReplies!()).toHaveLength(0);
      expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual([
        "Storage choice",
        "first",
        "recalled",
      ]);
      runGate.resolve();
      await drain();
      await close();
    });

    test("a plain queued flush's run does not block a later wait flush", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedTopic });
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await deps.sendReply("t1", "one");
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
      const runGate = Promise.withResolvers<void>();
      // The turn ends idle: the queued flush sends `one` to the idle host, starting the next run.
      pi.sendGate = runGate.promise;
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drain();
      expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual([
        "Storage choice",
        "one",
      ]);
      pi.sendGate = undefined;
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await deps.sendReply("t1", "two");
      startWait(pi, fake);
      await drain();
      expect(pi.sent.map(entry => entry.text)).toEqual(["[ViBoard thread t1] Storage choice\n\ntwo"]);
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
      runGate.resolve();
      await drain();
      await close();
    });

    test("recall then requeue on an idle host delivers the message and later queued input", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedTopic });
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await deps.sendReply("t1", "hello");
      expect(deps.recallQueued!("t1")).toBe("hello");
      // The turn ends while the recalled message sits in the composer.
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      fake.idle = true;
      await drain();
      // Requeueing on the idle host starts a run whose send promise settles only at its end.
      const runGate = Promise.withResolvers<void>();
      pi.sendGate = runGate.promise;
      expect(await deps.sendReply("t1", "hello")).toEqual({ ok: true });
      await drain();
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
      expect(deps.pendingReplies!()).toHaveLength(0);
      expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual([
        "Storage choice",
        "hello",
      ]);
      // The new run streams and reaches a wait; sends admitted into it resolve at once.
      fake.idle = false;
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      pi.sendGate = undefined;
      await deps.sendReply("t1", "next");
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
      expect(deps.pendingReplies!().map(row => row.text)).toEqual(["next"]);
      startWait(pi, fake);
      await drain();
      expect(pi.sent.map(entry => entry.text)).toEqual(["[ViBoard thread t1] Storage choice\n\nnext"]);
      expect(await deps.sendReply("t1", "during")).toEqual({ ok: true });
      await drain();
      expect(pi.sent.map(entry => entry.text)).toEqual([
        "[ViBoard thread t1] Storage choice\n\nnext",
        "[ViBoard thread t1] Storage choice\n\nduring",
      ]);
      expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual([
        "Storage choice",
        "hello",
        "next",
        "during",
      ]);
      runGate.resolve();
      await drain();
      expect(pi.sent.some(entry => entry.text === "[ViBoard thread t1] Storage choice\n\nhello")).toBe(true);
      await close();
    });

    test("dequeueing and requeueing while an earlier serialized send is pending keeps the message queued", async () => {
      const bridge = fakeFollowUpBridge();
      const { pi, fake, deps, close } = await openBoard({
        seed: seedTopic,
        followUpBridge: () => bridge.bridge,
      });
      const handles = wireFollowUpSends(pi, bridge);
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await deps.sendReply("t1", "held");
      const gate = Promise.withResolvers<void>();
      pi.sendGate = gate.promise;
      // The advisor handoff takes the queue lock and parks on its follow-up admission.
      await pi.handlers.get("message_end")!(
        {
          message: {
            role: "custom",
            customType: "advisor",
            display: true,
            details: { notes: [{ note: "Guard the retry path" }] },
            content: "<advisory>Guard the retry path</advisory>",
            timestamp: Date.now(),
          },
        },
        fake.ctx,
      );
      await drain();
      expect(pi.sent).toHaveLength(0);
      startWait(pi, fake);
      // Submit, dequeue (recall) and requeue while the lock is still held by the handoff.
      expect(await deps.sendReply("t1", "recalled")).toEqual({ ok: true });
      expect(deps.pendingReplies!().map(row => row.text)).toEqual(["recalled"]);
      expect(deps.recallQueued!("t1")).toBe("recalled");
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
      expect(await deps.sendReply("t1", "recalled")).toEqual({ ok: true });
      expect(await deps.sendReply("t1", "after")).toEqual({ ok: true });
      // Both live in the queue: visible in the pending band, recallable, rowless while withheld.
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 2 });
      expect(deps.pendingReplies!().map(row => row.text)).toEqual(["recalled", "after"]);
      expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual([
        "Storage choice",
        "held",
      ]);
      gate.resolve();
      await drain();
      expect(handles).toHaveLength(1);
      expect(pi.sent).toHaveLength(1);
      expect(pi.sent[0]!.options).toEqual({ deliverAs: "followUp" });
      // The handoff's follow-up is still pending in the host: the newer items stay visible and queued.
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 2 });
      expect(deps.pendingReplies!().map(row => row.text)).toEqual(["recalled", "after"]);
      // Once the host drops the tracked follow-up, turn end flushes both exactly once, in order.
      expect(bridge.followUp.shift()).toBe(handles[0]);
      endWait(pi, fake);
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drain();
      expect(pi.sent.map(entry => entry.text)).toEqual([
        "[ViBoard thread t1] Storage choice\n\nheld",
        "[ViBoard thread t1] Storage choice\n\nrecalled",
        "[ViBoard thread t1] Storage choice\n\nafter",
      ]);
      expect(pi.sent.slice(1).map(entry => entry.options)).toEqual([undefined, undefined]);
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
      expect(deps.pendingReplies!()).toHaveLength(0);
      expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual([
        "Storage choice",
        "held",
        "recalled",
        "after",
      ]);
      await close();
    });

    test("a session switch drops the queue", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedTopic });
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await deps.sendReply("t1", "gone");
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
      expect(deps.pendingReplies!()).toHaveLength(1);
      await pi.handlers.get("session_switch")!({}, fake.ctx);
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
      expect(deps.pendingReplies!()).toHaveLength(0);
      startWait(pi, fake);
      await drain();
      expect(pi.sent).toHaveLength(0);
      await close();
    });

    test("held replies are pending descriptors, never rows, even in one millisecond", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedTopic });
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      vi.useFakeTimers();
      try {
        await deps.sendReply("t1", "first");
        await deps.sendReply("t1", "second");
        const pending = deps.pendingReplies!();
        expect(pending.map(row => row.text)).toEqual(["first", "second"]);
        // The frozen clock makes both enqueue stamps identical; order is what separates them.
        expect(new Set(pending.map(row => row.queuedAt)).size).toBe(1);
        expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual(["Storage choice"]);
      } finally {
        vi.useRealTimers();
      }
      await close();
    });

    test("recalling a reply drops only its pending descriptor", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedTopic });
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await deps.sendReply("t1", "first");
      await deps.sendReply("t1", "second");
      expect(deps.pendingReplies!()).toHaveLength(2);
      // A recall takes the newest one back into the composer.
      expect(deps.recallQueued!("t1")).toBe("second");
      expect(deps.pendingReplies!()).toHaveLength(1);
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drain();
      expect(deps.pendingReplies!()).toHaveLength(0);
      expect(pi.sent.map(entry => entry.text)).toEqual(["[ViBoard thread t1] Storage choice\n\nfirst"]);
      // Only the sent item became a row; the recalled one never did.
      expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual([
        "Storage choice",
        "first",
      ]);
      await close();
    });

    test("a form answer is pending until its answered flag releases it, then one row lands", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedTopic });
      await openFormThread(pi, fake);
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await deps.sendReply("t3", "note");
      expect(deps.pendingReplies!()).toHaveLength(1);
      startWait(pi, fake);
      await drain();
      endWait(pi, fake);
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drain();
      expect(deps.pendingReplies!()).toHaveLength(1);
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await drain();
      expect(await deps.sendForm("t3", { store: "redis" })).toEqual({ ok: true });
      expect(deps.pendingReplies!()).toHaveLength(2);
      // The answered form is already inactive; only the queued answer releases the hold.
      expect(deps.board().threads.get("t3")!.messages.map(message => message.text)).toEqual(["Which store?"]);
      startWait(pi, fake);
      await drain();
      expect(deps.pendingReplies!()).toHaveLength(0);
      expect(deps.board().threads.get("t3")!.messages.map(message => message.text)).toHaveLength(3);
      await close();
    });

    test("the row lands before the gated send resolves", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedTopic });
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      startWait(pi, fake);
      const gate = Promise.withResolvers<void>();
      pi.sendGate = gate.promise;
      expect(await deps.sendReply("t1", "hello")).toEqual({ ok: true });
      // The send is parked; the row and the band's clear are not.
      expect(pi.sent).toHaveLength(0);
      expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual([
        "Storage choice",
        "hello",
      ]);
      expect(deps.pendingReplies!()).toHaveLength(0);
      gate.resolve();
      await drain();
      expect(pi.sent).toHaveLength(1);
      await close();
    });

    test("a flush commits every row in queue order before the first send", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedMixed });
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await deps.sendReply("t2", "topic");
      // Oversight items join the front, so this one flushes first.
      await deps.sendReply("t1", "over");
      const gate = Promise.withResolvers<void>();
      pi.sendGate = gate.promise;
      startWait(pi, fake);
      await drain();
      // Both rows exist while the first send is still parked, and the band is empty.
      expect(pi.sent).toHaveLength(0);
      expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual(["General", "over"]);
      expect(deps.board().threads.get("t2")!.messages.map(message => message.text)).toEqual(["Topic", "topic"]);
      expect(deps.pendingReplies!()).toHaveLength(0);
      gate.resolve();
      await drain();
      expect(pi.sent.map(entry => entry.text)).toEqual([
        "[ViBoard thread t1] General\n\nover",
        "[ViBoard thread t2] Topic\n\ntopic",
      ]);
      await close();
    });

    test("a form answer's pending entry carries its answers and commits one row", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedTopic });
      await openFormThread(pi, fake);
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      expect(await deps.sendForm("t3", { store: "redis" })).toEqual({ ok: true });
      const pending = deps.pendingReplies!();
      expect(pending).toHaveLength(1);
      expect(pending[0]!.threadId).toBe("t3");
      expect(pending[0]!.text).toContain("User answers:");
      expect(pending[0]!.data).toEqual({ store: "redis" });
      expect(deps.board().threads.get("t3")!.messages.map(message => message.text)).toEqual(["Which store?"]);
      startWait(pi, fake);
      await drain();
      expect(deps.pendingReplies!()).toHaveLength(0);
      expect(deps.board().threads.get("t3")!.messages.filter(message => message.author === "operator")).toHaveLength(1);
      await close();
    });

    test("an execute decision's stage and row wait for delivery", async () => {
      const { pi, fake, deps, close } = await openBoard({
        seed: async (pi, fake) => {
          for (const data of planEvents(planChoiceHtml())) pi.entries.push({ customType: EVENT_TYPE, data });
          await pi.handlers.get("session_start")!({}, fake.ctx);
        },
      });
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      expect(await deps.sendForm("t1", { decision: "execute", feedback: "" })).toEqual({ ok: true });
      const held = deps.board().threads.get("t1")!;
      // Nothing about the decision is public until the director can receive it.
      expect(held.planStage).toBe("review");
      expect(held.messages.map(message => message.text)).toEqual(["plan it", "Plan: body"]);
      expect(activeFormMessage(held)).toBeUndefined();
      expect(planGate([held])).toContain("review: waiting on the operator");
      expect(planStageNote(held)).toContain("Plan stage: review");
      expect(deps.pendingReplies!()).toHaveLength(1);
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drain();
      const delivered = deps.board().threads.get("t1")!;
      expect(delivered.planStage).toBe("approved");
      expect(delivered.messages).toHaveLength(3);
      expect(delivered.messages.at(-1)!.data).toEqual({ decision: "execute", feedback: "" });
      await close();
    });

    test("a save decision stores its reply then its close at delivery", async () => {
      const { pi, fake, deps, close } = await openBoard({
        seed: async (pi, fake) => {
          for (const data of planEvents(planChoiceHtml())) pi.entries.push({ customType: EVENT_TYPE, data });
          await pi.handlers.get("session_start")!({}, fake.ctx);
        },
      });
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      expect(await deps.sendForm("t1", { decision: "save", feedback: "" })).toEqual({ ok: true });
      expect(deps.board().threads.get("t1")!.planStage).toBe("review");
      expect(deps.board().threads.get("t1")!.messages).toHaveLength(2);
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drain();
      expect(stored(pi, 4)).toMatchObject({ kind: "reply", data: { decision: "save" } });
      expect(stored(pi, 5)).toMatchObject({ kind: "close", id: "t1" });
      const thread = deps.board().threads.get("t1")!;
      expect(thread.status).toBe("closed");
      // One row, then the close: the close never adds one.
      expect(thread.messages).toHaveLength(3);
      await close();
    });

    test("a refine decision returns the plan to drafting at delivery", async () => {
      const { pi, fake, deps, close } = await openBoard({
        seed: async (pi, fake) => {
          for (const data of planEvents(planChoiceHtml())) pi.entries.push({ customType: EVENT_TYPE, data });
          await pi.handlers.get("session_start")!({}, fake.ctx);
        },
      });
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      expect(await deps.sendForm("t1", { decision: "refine", feedback: "sharpen it" })).toEqual({ ok: true });
      expect(deps.board().threads.get("t1")!.planStage).toBe("review");
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drain();
      expect(deps.board().threads.get("t1")!.planStage).toBe("drafting");
      await close();
    });

    test("a decision committed past the review stage moves nothing and acks nothing", async () => {
      const { pi, fake, deps, close } = await openBoard({
        seed: async (pi, fake) => {
          for (const data of planEvents(planChoiceHtml())) pi.entries.push({ customType: EVENT_TYPE, data });
          await pi.handlers.get("session_start")!({}, fake.ctx);
        },
      });
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      expect(await deps.sendForm("t1", { decision: "refine", feedback: "sharpen it" })).toEqual({ ok: true });
      // The stage a replayed decision already reached: the commit guard must not move it a second time.
      deps.board().threads.get("t1")!.planStage = "approved";
      const before = pi.entries.length;
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drain();
      const thread = deps.board().threads.get("t1")!;
      expect(thread.planStage).toBe("approved");
      // The reply row still lands; only its stage transition and one-shot ack are suppressed.
      expect(thread.messages).toHaveLength(3);
      expect(stored(pi, before)).toMatchObject({ kind: "reply", data: { decision: "refine" } });
      expect(pi.entries).toHaveLength(before + 1);
      const planned = (await pi.handlers.get("before_agent_start")!(
        { prompt: "next", systemPrompt: [] },
        fake.ctx,
      )) as { systemPrompt: string[] };
      expect(planned.systemPrompt.join("\n")).not.toContain("the operator wants a refinement");
      await close();
    });

    test("a compact decision from an older form is refused, never committed at submit", async () => {
      const { pi, fake, deps, close } = await openBoard({
        seed: async (pi, fake) => {
          for (const data of planEvents(planChoiceHtml())) pi.entries.push({ customType: EVENT_TYPE, data });
          await pi.handlers.get("session_start")!({}, fake.ctx);
        },
        compact: async () => {},
      });
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      const before = pi.entries.length;
      expect(await deps.sendForm("t1", { decision: "compact", feedback: "" })).toEqual({
        ok: false,
        error: "ViBoard: pick execute, refine, or save.",
      });
      const thread = deps.board().threads.get("t1")!;
      expect(thread.planStage).toBe("review");
      expect(thread.messages).toHaveLength(2);
      expect(deps.pendingReplies!()).toHaveLength(0);
      expect(pi.entries).toHaveLength(before);
      expect(pi.sent).toHaveLength(0);
      await close();
    });

    test("an unsent reply never reaches read, list, or the widget", async () => {
      const { pi, fake, deps, close } = await openBoard({ seed: seedTopic });
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await deps.sendReply("t1", "secret draft");
      const thread = deps.board().threads.get("t1")!;
      expect(formatReadThread(thread)).not.toContain("secret draft");
      expect(formatList(deps.board())).not.toContain("secret draft");
      expect((widgetLines(fake) ?? []).join("\n")).not.toContain("secret draft");
      await close();
    });

    test("a reload drops pending replies and a queued plan decision", async () => {
      const { pi, fake, deps, close } = await openBoard({
        seed: async (pi, fake) => {
          for (const data of planEvents(planChoiceHtml())) pi.entries.push({ customType: EVENT_TYPE, data });
          await pi.handlers.get("session_start")!({}, fake.ctx);
        },
      });
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      expect(await deps.sendForm("t1", { decision: "execute", feedback: "" })).toEqual({ ok: true });
      expect(deps.pendingReplies!()).toHaveLength(1);
      await pi.handlers.get("session_switch")!({}, fake.ctx);
      expect(deps.pendingReplies!()).toHaveLength(0);
      const thread = deps.board().threads.get("t1")!;
      // The decision is lost with the queue; the replayed form and stage ask again.
      expect(thread.messages.map(message => message.text)).toEqual(["plan it", "Plan: body"]);
      expect(thread.planStage).toBe("review");
      expect(activeFormMessage(thread)).toBeDefined();
      await close();
    });

    test("one shared clock repaints a queued age and stops once the queue ships", async () => {
      vi.useFakeTimers();
      try {
        const { pi, fake, deps, close } = await openBoard({
          seed: seedTopic,
          // No shimmer: this test counts the one-second queue clock's repaints alone.
          shimmer: async () => undefined,
        });
        await openFormThread(pi, fake);
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await deps.sendReply("t3", "held");
        const before = fake.renders;
        vi.advanceTimersByTime(1_000);
        expect(fake.renders).toBeGreaterThan(before);
        expect(await deps.shipQueued!("t3")).toEqual({ ok: true });
        await drain();
        const flushed = fake.renders;
        vi.advanceTimersByTime(1_000);
        expect(fake.renders).toBe(flushed);
        await close();
      } finally {
        vi.useRealTimers();
      }
    });

    describe("advisor follow-up handoff", () => {
      const advisorEvent = (notes: unknown[] = [{ note: "Guard the retry path" }]): unknown => ({
        message: {
          role: "custom",
          customType: "advisor",
          display: true,
          details: { notes },
          content: "<advisory>Guard the retry path</advisory>",
          timestamp: Date.now(),
        },
      });
      const emitAdvisor = async (pi: FakePi, fake: FakeCtx, notes?: unknown[]): Promise<void> => {
        await pi.handlers.get("message_end")!(advisorEvent(notes), fake.ctx);
        await drain();
      };
      const emitTurnEnd = async (pi: FakePi, fake: FakeCtx): Promise<void> => {
        await pi.handlers.get("turn_end")!(
          { turnIndex: 0, message: { role: "assistant", usage: { output: 1 } }, toolResults: [] },
          fake.ctx,
        );
        await drain();
      };

      test("hands off held input as an explicit follow-up without prompt side effects", async () => {
        const bridge = fakeFollowUpBridge();
        const { pi, fake, deps, close } = await openBoard({
          seed: seedTopic,
          followUpBridge: () => bridge.bridge,
        });
        const handles = wireFollowUpSends(pi, bridge);
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await deps.sendReply("t1", "/exit");
        const entryCount = pi.entries.length;
        await emitAdvisor(pi, fake);
        expect(pi.sent).toHaveLength(1);
        expect(pi.sent[0]!.text).toBe("[ViBoard thread t1] Storage choice\n\n/exit");
        expect(pi.sent[0]!.options).toEqual({ deliverAs: "followUp" });
        expect(pi.execCalls.some(entry => entry.command !== "git")).toBe(false);
        expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual([
          "Storage choice",
          "/exit",
        ]);
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
        expect(deps.pendingReplies!()).toHaveLength(0);
        expect(handles).toHaveLength(1);
        expect(bridge.followUp).toEqual(handles);
        // The reply row and the Oversight advisor row landed; no prompt notices or reminders.
        const added = pi.entries.slice(entryCount).map(entry => entry.data as StoredEvent);
        expect(added.map(event => event.kind).sort()).toEqual(["advisor", "reply"]);
        expect(added.find(event => event.kind === "reply")).toMatchObject({ id: "t1", text: "/exit" });
        expect(added.find(event => event.kind === "advisor")).toMatchObject({ id: "t2" });
        await close();
      });

      test("existing input hands off at the advisor note and post-arm input at turn end", async () => {
        const bridge = fakeFollowUpBridge();
        const { pi, fake, deps, close } = await openBoard({
          seed: seedTopic,
          followUpBridge: () => bridge.bridge,
        });
        wireFollowUpSends(pi, bridge);
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await deps.sendReply("t1", "before");
        expect(pi.sent).toHaveLength(0);
        await emitAdvisor(pi, fake);
        expect(pi.sent.map(entry => entry.text)).toEqual(["[ViBoard thread t1] Storage choice\n\nbefore"]);
        expect(pi.sent[0]!.options).toEqual({ deliverAs: "followUp" });
        await deps.sendReply("t1", "after");
        expect(pi.sent).toHaveLength(1);
        await emitTurnEnd(pi, fake);
        expect(pi.sent.map(entry => entry.text)).toEqual([
          "[ViBoard thread t1] Storage choice\n\nbefore",
          "[ViBoard thread t1] Storage choice\n\nafter",
        ]);
        expect(pi.sent[1]!.options).toEqual({ deliverAs: "followUp" });
        await close();
      });

      test("form-held input stays queued while deferred input ships at the handoff", async () => {
        const bridge = fakeFollowUpBridge();
        const { pi, fake, deps, close } = await openBoard({
          seed: seedTopic,
          followUpBridge: () => bridge.bridge,
        });
        wireFollowUpSends(pi, bridge);
        await openFormThread(pi, fake);
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await deps.sendReply("t3", "note");
        await deps.sendReply("t1", "later", true);
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 2 });
        await emitAdvisor(pi, fake);
        expect(pi.sent).toHaveLength(1);
        expect(pi.sent[0]!.text).toBe("[ViBoard thread t1] Storage choice\n\nlater");
        expect(pi.sent[0]!.options).toEqual({ deliverAs: "followUp" });
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
        expect(deps.pendingReplies!().map(row => row.text)).toEqual(["note"]);
        await close();
      });

      test("a held reply whose thread closed before the handoff is refused", async () => {
        const bridge = fakeFollowUpBridge();
        const { pi, fake, deps, close } = await openBoard({
          seed: seedTopic,
          followUpBridge: () => bridge.bridge,
        });
        wireFollowUpSends(pi, bridge);
        await viboardTool(pi).execute("o", { action: "open", title: "Second", text: "second" }, undefined, undefined, fake.ctx);
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await viboardTool(pi).execute("c", { action: "close", thread: "t3" }, undefined, undefined, fake.ctx);
        await deps.sendReply("t3", "late");
        expect(await deps.sendForm("t3", { close_request: "close" })).toEqual({ ok: true });
        await emitAdvisor(pi, fake);
        expect(pi.sent).toHaveLength(1);
        expect(pi.sent[0]!.text).toContain('"close_request": "close"');
        expect(pi.sent[0]!.options).toEqual({ deliverAs: "followUp" });
        expect(pi.sent.some(entry => entry.text.includes("late"))).toBe(false);
        expect(fake.notes).toContainEqual({
          message: "ViBoard: thread t3 is closed; the reply was not sent.",
          type: "error",
        });
        expect(deps.board().threads.get("t3")!.status).toBe("closed");
        await close();
      });

      test("agent_start clears the advisor arm and a wait flushes plain", async () => {
        const bridge = fakeFollowUpBridge();
        const { pi, fake, deps, close } = await openBoard({
          seed: seedTopic,
          followUpBridge: () => bridge.bridge,
        });
        wireFollowUpSends(pi, bridge);
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await emitAdvisor(pi, fake);
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await deps.sendReply("t1", "held");
        await emitTurnEnd(pi, fake);
        expect(pi.sent).toHaveLength(0);
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
        startWait(pi, fake);
        await drain();
        expect(pi.sent).toHaveLength(1);
        expect(pi.sent[0]!.options).toBeUndefined();
        await close();
      });

      test("a session switch clears tracked handles so a wait promotes nothing", async () => {
        const bridge = fakeFollowUpBridge();
        const { pi, fake, deps, close } = await openBoard({
          seed: seedTopic,
          followUpBridge: () => bridge.bridge,
        });
        const handles = wireFollowUpSends(pi, bridge);
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await deps.sendReply("t1", "before");
        await emitAdvisor(pi, fake);
        expect(handles).toHaveLength(1);
        await pi.handlers.get("session_switch")!({}, fake.ctx);
        await drain();
        startWait(pi, fake);
        await drain();
        expect(bridge.promotes).toHaveLength(0);
        expect(bridge.followUp).toEqual(handles);
        await close();
      });

      test("side turns do not arm the advisor handoff", async () => {
        const dir = await mkdtemp(join(tmpdir(), "viboard-followup-"));
        try {
          const bridge = fakeFollowUpBridge();
          let sideRan = 0;
          let piRef: FakePi | undefined;
          let fakeRef: FakeCtx | undefined;
          const { pi, fake, deps, close } = await openBoard({
            artifactsDir: dir,
            followUpBridge: () => bridge.bridge,
            planJudge: async () => {
              sideRan += 1;
              await piRef!.handlers.get("message_end")!(advisorEvent(), fakeRef!.ctx);
              return judgeVote(false);
            },
            seed: async (p, f) => {
              piRef = p;
              fakeRef = f;
              p.entries.push({
                customType: EVENT_TYPE,
                data: { v: 1, kind: "create", id: "t1", title: "Topic", at: 1 },
              });
              p.entries.push({
                customType: EVENT_TYPE,
                data: { v: 1, kind: "create", id: "t2", title: "Auth", plan: { path: "local://Auth-plan.md" }, at: 2 },
              });
              await p.handlers.get("session_start")!({}, f.ctx);
            },
          });
          pi.exec = async (_command, args) => {
            const target = args[3]!;
            await mkdir(join(target, ".."), { recursive: true });
            await writeFile(target, args[4]!);
            return { stdout: "", stderr: "", code: 0, killed: false };
          };
          wireFollowUpSends(pi, bridge);
          await pi.handlers.get("agent_start")!({}, fake.ctx);
          await deps.sendReply("t1", "held");
          await viboardTool(pi).execute(
            "p",
            { action: "propose", thread: "t2", text: "# Plan\n\n1. Do." },
            undefined,
            undefined,
            fake.ctx,
          );
          expect(sideRan).toBe(1);
          await drain();
          expect(pi.sent).toHaveLength(0);
          await emitTurnEnd(pi, fake);
          expect(pi.sent).toHaveLength(0);
          expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
          startWait(pi, fake);
          await drain();
          expect(pi.sent).toHaveLength(1);
          expect(pi.sent[0]!.options).toBeUndefined();
          await close();
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      });

      test("promotion moves only ViBoard handles and preserves manual follow-ups and steering", async () => {
        const bridge = fakeFollowUpBridge();
        const { pi, fake, deps, close } = await openBoard({
          seed: seedTopic,
          followUpBridge: () => bridge.bridge,
        });
        const manualText = "[ViBoard thread t1] Storage choice\n\nhello";
        const manual = { text: manualText };
        const manualSteer = { text: manualText };
        bridge.followUp.push(manual);
        bridge.steering.push(manualSteer);
        const handles = wireFollowUpSends(pi, bridge);
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await deps.sendReply("t1", "hello");
        await deps.sendReply("t1", "hello");
        await emitAdvisor(pi, fake);
        expect(handles).toHaveLength(2);
        expect(handles[0]).not.toBe(handles[1]);
        expect(pi.sent.map(entry => entry.options)).toEqual([{ deliverAs: "followUp" }, { deliverAs: "followUp" }]);
        expect(bridge.followUp).toEqual([manual, ...handles]);
        startWait(pi, fake);
        await drain();
        expect(bridge.promotes).toEqual(handles);
        expect(bridge.followUp).toEqual([manual]);
        expect(bridge.steering).toEqual([manualSteer, ...handles]);
        await close();
      });

      test("wait promotion runs in order before a plain flush and plain sends carry no options", async () => {
        const bridge = fakeFollowUpBridge();
        const { pi, fake, deps, close } = await openBoard({
          seed: seedTopic,
          followUpBridge: () => bridge.bridge,
        });
        const handles = wireFollowUpSends(pi, bridge);
        const baseOnSent = pi.onSent!;
        pi.onSent = (text, options) => {
          baseOnSent(text, options);
          bridge.events.push(
            (options as { deliverAs?: string } | undefined)?.deliverAs === "followUp" ? "followUp" : "plain",
          );
        };
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await deps.sendReply("t1", "one");
        await deps.sendReply("t1", "two");
        await emitAdvisor(pi, fake);
        expect(bridge.events).toEqual(["followUp", "followUp"]);
        await deps.sendReply("t1", "three");
        startWait(pi, fake);
        await drain();
        expect(bridge.promotes).toEqual(handles);
        expect(bridge.events).toEqual(["followUp", "followUp", "promote", "promote", "plain"]);
        expect(pi.sent.at(-1)!.text).toBe("[ViBoard thread t1] Storage choice\n\nthree");
        expect(pi.sent.at(-1)!.options).toBeUndefined();
        expect(bridge.followUp).toEqual([]);
        expect(bridge.steering).toEqual(handles);
        await close();
      });

      test("unavailable bridge leaves queued input to the existing plain flush", async () => {
        const bridge = fakeFollowUpBridge();
        bridge.state.available = false;
        const { pi, fake, deps, close } = await openBoard({
          seed: seedTopic,
          followUpBridge: () => bridge.bridge,
        });
        wireFollowUpSends(pi, bridge);
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await deps.sendReply("t1", "held");
        await emitAdvisor(pi, fake);
        expect(pi.sent).toHaveLength(0);
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
        startWait(pi, fake);
        await drain();
        expect(pi.sent).toHaveLength(1);
        expect(pi.sent[0]!.options).toBeUndefined();
        await close();
      });

      test("an unsafe promotion withholds newer input and keeps the handle tracked", async () => {
        const bridge = fakeFollowUpBridge();
        const { pi, fake, deps, close } = await openBoard({
          seed: seedTopic,
          followUpBridge: () => bridge.bridge,
        });
        const handles = wireFollowUpSends(pi, bridge);
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await deps.sendReply("t1", "held");
        await emitAdvisor(pi, fake);
        expect(handles).toHaveLength(1);
        await deps.sendReply("t1", "newer");
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
        bridge.state.canPromote = false;
        startWait(pi, fake);
        await drain();
        // The unsafe handle stays host-owned and tracked; newer ViBoard input must not steer past it.
        expect(pi.sent).toHaveLength(1);
        expect(pi.sent[0]!.options).toEqual({ deliverAs: "followUp" });
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
        expect(deps.pendingReplies!().map(row => row.text)).toEqual(["newer"]);
        expect(bridge.promotes).toHaveLength(0);
        expect(bridge.followUp).toEqual(handles);
        // Once safe again, the retained handle promotes before the newer item flushes plain.
        bridge.state.canPromote = true;
        endWait(pi, fake);
        startWait(pi, fake);
        await drain();
        expect(bridge.promotes).toEqual(handles);
        expect(bridge.followUp).toEqual([]);
        expect(bridge.steering).toEqual(handles);
        expect(pi.sent).toHaveLength(2);
        expect(pi.sent[1]!.text).toBe("[ViBoard thread t1] Storage choice\n\nnewer");
        expect(pi.sent[1]!.options).toBeUndefined();
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
        await close();
      });

      test("agent_end withholds newer queued input while a tracked follow-up remains", async () => {
        const bridge = fakeFollowUpBridge();
        const { pi, fake, deps, close } = await openBoard({
          seed: seedTopic,
          followUpBridge: () => bridge.bridge,
        });
        const handles = wireFollowUpSends(pi, bridge);
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await deps.sendReply("t1", "held");
        await emitAdvisor(pi, fake);
        expect(handles).toHaveLength(1);
        await deps.sendReply("t1", "newer");
        bridge.state.canPromote = false;
        startWait(pi, fake);
        await drain();
        expect(bridge.followUp).toEqual(handles);
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
        await pi.handlers.get("agent_end")!({}, fake.ctx);
        await drain();
        expect(pi.sent).toHaveLength(1);
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
        expect(deps.pendingReplies!().map(row => row.text)).toEqual(["newer"]);
        // Once the host drops the older follow-up, the next automatic flush prunes tracking and sends.
        expect(bridge.followUp.shift()).toBe(handles[0]);
        await pi.handlers.get("agent_end")!({}, fake.ctx);
        await drain();
        expect(pi.sent).toHaveLength(2);
        expect(pi.sent[1]!.text).toBe("[ViBoard thread t1] Storage choice\n\nnewer");
        expect(pi.sent[1]!.options).toBeUndefined();
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
        await close();
      });

      test("agent_start withholds automatic flush until a tracked follow-up is absent", async () => {
        const bridge = fakeFollowUpBridge();
        const { pi, fake, deps, close } = await openBoard({
          seed: seedTopic,
          followUpBridge: () => bridge.bridge,
        });
        const handles = wireFollowUpSends(pi, bridge);
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await deps.sendReply("t1", "held");
        await emitAdvisor(pi, fake);
        expect(handles).toHaveLength(1);
        await deps.sendReply("t1", "newer");
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await drain();
        expect(pi.sent).toHaveLength(1);
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
        // The host delivers the tracked follow-up; a later agent_start prunes it and flushes plain.
        bridge.followUp.length = 0;
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await drain();
        expect(pi.sent).toHaveLength(2);
        expect(pi.sent[1]!.text).toBe("[ViBoard thread t1] Storage choice\n\nnewer");
        expect(pi.sent[1]!.options).toBeUndefined();
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
        await close();
      });

      test("a delivering follow-up still withholds automatic flush until recorded", async () => {
        const bridge = fakeFollowUpBridge();
        const { pi, fake, deps, close } = await openBoard({
          seed: seedTopic,
          followUpBridge: () => bridge.bridge,
        });
        const handles = wireFollowUpSends(pi, bridge);
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await deps.sendReply("t1", "held");
        await emitAdvisor(pi, fake);
        expect(handles).toHaveLength(1);
        await deps.sendReply("t1", "newer");
        // The host dequeues the follow-up into delivery before recording it.
        expect(bridge.followUp.shift()).toBe(handles[0]);
        bridge.delivering.push(handles[0]!);
        await pi.handlers.get("agent_end")!({}, fake.ctx);
        await drain();
        expect(pi.sent).toHaveLength(1);
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
        // Recording removes it from delivering; the next automatic flush prunes and ships plain.
        bridge.delivering.length = 0;
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await drain();
        expect(pi.sent).toHaveLength(2);
        expect(pi.sent[1]!.text).toBe("[ViBoard thread t1] Storage choice\n\nnewer");
        expect(pi.sent[1]!.options).toBeUndefined();
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
        await close();
      });

      test("an unavailable bridge fails open and flushes queued input plain", async () => {
        const bridge = fakeFollowUpBridge();
        const { pi, fake, deps, close } = await openBoard({
          seed: seedTopic,
          followUpBridge: () => bridge.bridge,
        });
        const handles = wireFollowUpSends(pi, bridge);
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await deps.sendReply("t1", "held");
        await emitAdvisor(pi, fake);
        expect(handles).toHaveLength(1);
        await deps.sendReply("t1", "newer");
        bridge.state.available = false;
        await pi.handlers.get("agent_end")!({}, fake.ctx);
        await drain();
        expect(pi.sent).toHaveLength(2);
        expect(pi.sent[1]!.text).toBe("[ViBoard thread t1] Storage choice\n\nnewer");
        expect(pi.sent[1]!.options).toBeUndefined();
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
        // Tracking was cleared even though the stale handle still looks queued in the fake host.
        bridge.state.available = true;
        await deps.sendReply("t1", "after");
        await drain();
        expect(pi.sent).toHaveLength(3);
        expect(pi.sent[2]!.options).toBeUndefined();
        await close();
      });

      test("an unavailable snapshot fails open and flushes queued input plain", async () => {
        const bridge = fakeFollowUpBridge();
        const { pi, fake, deps, close } = await openBoard({
          seed: seedTopic,
          followUpBridge: () => bridge.bridge,
        });
        const handles = wireFollowUpSends(pi, bridge);
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await deps.sendReply("t1", "held");
        await emitAdvisor(pi, fake);
        expect(handles).toHaveLength(1);
        await deps.sendReply("t1", "newer");
        const originalSnapshot = bridge.bridge.snapshot;
        bridge.bridge.snapshot = () => undefined;
        await pi.handlers.get("agent_end")!({}, fake.ctx);
        await drain();
        expect(pi.sent).toHaveLength(2);
        expect(pi.sent[1]!.text).toBe("[ViBoard thread t1] Storage choice\n\nnewer");
        expect(pi.sent[1]!.options).toBeUndefined();
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
        // Tracking was cleared even though the stale handle still looks queued once snapshot returns.
        bridge.bridge.snapshot = originalSnapshot;
        await deps.sendReply("t1", "after");
        await drain();
        expect(pi.sent).toHaveLength(3);
        expect(pi.sent[2]!.options).toBeUndefined();
        await close();
      });

      test("a reply during a wait queues behind a retained host follow-up", async () => {
        const bridge = fakeFollowUpBridge();
        const { pi, fake, deps, close } = await openBoard({
          seed: seedTopic,
          followUpBridge: () => bridge.bridge,
        });
        const handles = wireFollowUpSends(pi, bridge);
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await deps.sendReply("t1", "held");
        await emitAdvisor(pi, fake);
        expect(handles).toHaveLength(1);
        bridge.state.canPromote = false;
        startWait(pi, fake);
        await drain();
        expect(bridge.followUp).toEqual(handles);
        // A reply arriving during the wait must not commit or send past the retained follow-up.
        expect(await deps.sendReply("t1", "during")).toEqual({ ok: true });
        await drain();
        expect(pi.sent).toHaveLength(1);
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
        expect(deps.pendingReplies!().map(row => row.text)).toEqual(["during"]);
        expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual([
          "Storage choice",
          "held",
        ]);
        // Once the host drops the older follow-up, the next automatic flush sends the queued reply plain.
        bridge.followUp.length = 0;
        endWait(pi, fake);
        await pi.handlers.get("agent_end")!({}, fake.ctx);
        await drain();
        expect(pi.sent).toHaveLength(2);
        expect(pi.sent[1]!.text).toBe("[ViBoard thread t1] Storage choice\n\nduring");
        expect(pi.sent[1]!.options).toBeUndefined();
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
        expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual([
          "Storage choice",
          "held",
          "during",
        ]);
        await close();
      });

      test("an immediate send waits for a pending handoff and queues behind its follow-up", async () => {
        const bridge = fakeFollowUpBridge();
        const { pi, fake, deps, close } = await openBoard({
          seed: seedTopic,
          followUpBridge: () => bridge.bridge,
        });
        const handles = wireFollowUpSends(pi, bridge);
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await deps.sendReply("t1", "held");
        const gate = Promise.withResolvers<void>();
        pi.sendGate = gate.promise;
        await pi.handlers.get("message_end")!(advisorEvent(), fake.ctx);
        await drain();
        expect(pi.sent).toHaveLength(0);
        expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual([
          "Storage choice",
          "held",
        ]);
        // The host is idle while the handoff send is parked; the immediate path still serializes
        // but the reply is queue-visible and rowless while the serialized task waits.
        fake.idle = true;
        expect(await deps.sendReply("t1", "immediate")).toEqual({ ok: true });
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
        expect(deps.pendingReplies!().map(row => row.text)).toEqual(["immediate"]);
        expect(pi.sent).toHaveLength(0);
        gate.resolve();
        await drain();
        expect(handles).toHaveLength(1);
        expect(pi.sent).toHaveLength(1);
        expect(pi.sent[0]!.options).toEqual({ deliverAs: "followUp" });
        // The immediate check ran after the handoff claimed its handle, so the reply queued instead.
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
        expect(deps.pendingReplies!().map(row => row.text)).toEqual(["immediate"]);
        expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual([
          "Storage choice",
          "held",
        ]);
        // Once the host drops the tracked follow-up, the next automatic flush ships the reply plain.
        expect(bridge.followUp.shift()).toBe(handles[0]);
        fake.idle = false;
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await drain();
        expect(pi.sent).toHaveLength(2);
        expect(pi.sent[1]!.text).toBe("[ViBoard thread t1] Storage choice\n\nimmediate");
        expect(pi.sent[1]!.options).toBeUndefined();
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
        expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual([
          "Storage choice",
          "held",
          "immediate",
        ]);
        await close();
      });

      test("idle advisor handoff withholds newer input behind a tracked follow-up", async () => {
        const bridge = fakeFollowUpBridge();
        const { pi, fake, deps, close } = await openBoard({
          seed: seedTopic,
          followUpBridge: () => bridge.bridge,
        });
        const handles = wireFollowUpSends(pi, bridge);
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await deps.sendReply("t1", "held");
        await emitAdvisor(pi, fake);
        expect(handles).toHaveLength(1);
        await deps.sendReply("t1", "newer");
        bridge.state.canPromote = false;
        startWait(pi, fake);
        await drain();
        expect(bridge.followUp).toEqual(handles);
        endWait(pi, fake);
        fake.idle = true;
        await emitTurnEnd(pi, fake);
        expect(pi.sent).toHaveLength(1);
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
        expect(deps.pendingReplies!().map(row => row.text)).toEqual(["newer"]);
        // Once the host drops the tracked follow-up, the next idle handoff flushes the queued item plain.
        expect(bridge.followUp.shift()).toBe(handles[0]);
        await emitTurnEnd(pi, fake);
        expect(pi.sent).toHaveLength(2);
        expect(pi.sent[1]!.text).toBe("[ViBoard thread t1] Storage choice\n\nnewer");
        expect(pi.sent[1]!.options).toBeUndefined();
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
        await close();
      });

      test("a tracked follow-up clearing without an event retries the plain flush", async () => {
        vi.useFakeTimers();
        try {
          const bridge = fakeFollowUpBridge();
          const { pi, fake, deps, close } = await openBoard({
            seed: seedTopic,
            followUpBridge: () => bridge.bridge,
          });
          const handles = wireFollowUpSends(pi, bridge);
          await pi.handlers.get("agent_start")!({}, fake.ctx);
          await deps.sendReply("t1", "held");
          await emitAdvisor(pi, fake);
          expect(handles).toHaveLength(1);
          // The host is idle while the tracked follow-up still waits in its queue.
          fake.idle = true;
          await deps.sendReply("t1", "newer");
          await deps.sendReply("t1", "last");
          await drain();
          expect(pi.sent).toHaveLength(1);
          expect(pi.sent[0]!.options).toEqual({ deliverAs: "followUp" });
          expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 2 });
          expect(deps.pendingReplies!().map(row => row.text)).toEqual(["newer", "last"]);
          // The host delivers the tracked follow-up with no matching lifecycle event.
          expect(bridge.followUp.shift()).toBe(handles[0]);
          vi.advanceTimersByTime(100);
          await drain();
          expect(pi.sent).toHaveLength(3);
          expect(pi.sent.slice(1).map(entry => entry.text)).toEqual([
            "[ViBoard thread t1] Storage choice\n\nnewer",
            "[ViBoard thread t1] Storage choice\n\nlast",
          ]);
          expect(pi.sent[1]!.options).toBeUndefined();
          expect(pi.sent[2]!.options).toBeUndefined();
          expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
          expect(deps.pendingReplies!()).toHaveLength(0);
          expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual([
            "Storage choice",
            "held",
            "newer",
            "last",
          ]);
          await close();
        } finally {
          vi.useRealTimers();
        }
      });

      test("agent_end withheld flush retries once a tracked follow-up clears without another event", async () => {
        vi.useFakeTimers();
        try {
          const bridge = fakeFollowUpBridge();
          const { pi, fake, deps, close } = await openBoard({
            seed: seedTopic,
            followUpBridge: () => bridge.bridge,
          });
          const handles = wireFollowUpSends(pi, bridge);
          await pi.handlers.get("agent_start")!({}, fake.ctx);
          await deps.sendReply("t1", "held");
          await emitAdvisor(pi, fake);
          expect(handles).toHaveLength(1);
          await deps.sendReply("t1", "newer");
          expect(pi.sent).toHaveLength(1);
          await pi.handlers.get("agent_end")!({}, fake.ctx);
          await drain();
          expect(pi.sent).toHaveLength(1);
          expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
          expect(bridge.followUp.shift()).toBe(handles[0]);
          vi.advanceTimersByTime(100);
          await drain();
          expect(pi.sent).toHaveLength(2);
          expect(pi.sent[1]!.text).toBe("[ViBoard thread t1] Storage choice\n\nnewer");
          expect(pi.sent[1]!.options).toBeUndefined();
          expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
          await close();
        } finally {
          vi.useRealTimers();
        }
      });

      test("a live non-wait run keeps retry-withheld input queued until agent_end", async () => {
        vi.useFakeTimers();
        try {
          const bridge = fakeFollowUpBridge();
          const { pi, fake, deps, close } = await openBoard({
            seed: seedTopic,
            followUpBridge: () => bridge.bridge,
          });
          const handles = wireFollowUpSends(pi, bridge);
          await pi.handlers.get("agent_start")!({}, fake.ctx);
          await deps.sendReply("t1", "held");
          await emitAdvisor(pi, fake);
          expect(handles).toHaveLength(1);
          bridge.state.canPromote = false;
          startWait(pi, fake);
          await drain();
          expect(bridge.followUp).toEqual(handles);
          // Queue during the wait: the withheld flush arms the retry timer.
          expect(await deps.sendReply("t1", "during")).toEqual({ ok: true });
          await drain();
          expect(pi.sent).toHaveLength(1);
          expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
          // The wait ends while the main run stays live; the host also drops the tracked handle.
          endWait(pi, fake);
          expect(bridge.followUp.shift()).toBe(handles[0]);
          for (let step = 0; step < 4; step += 1) {
            vi.advanceTimersByTime(100);
            await drain();
            expect(pi.sent).toHaveLength(1);
            expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
            expect(deps.pendingReplies!().map(row => row.text)).toEqual(["during"]);
          }
          // The run's end is the yield point that flushes the queued reply plain.
          await pi.handlers.get("agent_end")!({}, fake.ctx);
          await drain();
          expect(pi.sent).toHaveLength(2);
          expect(pi.sent[1]!.text).toBe("[ViBoard thread t1] Storage choice\n\nduring");
          expect(pi.sent[1]!.options).toBeUndefined();
          expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
          await close();
        } finally {
          vi.useRealTimers();
        }
      });

      test("an idle advisor handoff behind a tracked follow-up retries once the handle clears", async () => {
        vi.useFakeTimers();
        try {
          const bridge = fakeFollowUpBridge();
          const { pi, fake, deps, close } = await openBoard({
            seed: seedTopic,
            followUpBridge: () => bridge.bridge,
          });
          const handles = wireFollowUpSends(pi, bridge);
          await pi.handlers.get("agent_start")!({}, fake.ctx);
          await deps.sendReply("t1", "held");
          await emitAdvisor(pi, fake);
          expect(handles).toHaveLength(1);
          // Queued while the run is live, so only the idle handoff can arm the retry.
          await deps.sendReply("t1", "newer");
          await drain();
          expect(pi.sent).toHaveLength(1);
          expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
          fake.idle = true;
          await emitTurnEnd(pi, fake);
          expect(pi.sent).toHaveLength(1);
          expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
          // The host drops the handle without another lifecycle event; the retry flushes plain once.
          expect(bridge.followUp.shift()).toBe(handles[0]);
          vi.advanceTimersByTime(100);
          await drain();
          expect(pi.sent).toHaveLength(2);
          expect(pi.sent[1]!.text).toBe("[ViBoard thread t1] Storage choice\n\nnewer");
          expect(pi.sent[1]!.options).toBeUndefined();
          expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
          vi.advanceTimersByTime(500);
          await drain();
          expect(pi.sent).toHaveLength(2);
          await close();
        } finally {
          vi.useRealTimers();
        }
      });

      test("a tracked follow-up delivering out of the delivering list retries the plain flush", async () => {
        vi.useFakeTimers();
        try {
          const bridge = fakeFollowUpBridge();
          const { pi, fake, deps, close } = await openBoard({
            seed: seedTopic,
            followUpBridge: () => bridge.bridge,
          });
          const handles = wireFollowUpSends(pi, bridge);
          await pi.handlers.get("agent_start")!({}, fake.ctx);
          await deps.sendReply("t1", "held");
          await emitAdvisor(pi, fake);
          expect(handles).toHaveLength(1);
          // Move the handle into delivery so the retry must respect the delivering guard.
          expect(bridge.followUp.shift()).toBe(handles[0]);
          bridge.delivering.push(handles[0]!);
          fake.idle = true;
          await deps.sendReply("t1", "newer");
          await drain();
          vi.advanceTimersByTime(250);
          await drain();
          expect(pi.sent).toHaveLength(1);
          expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
          // Recording the delivery clears the tracked handle; the next poll flushes plain.
          bridge.delivering.length = 0;
          vi.advanceTimersByTime(100);
          await drain();
          expect(pi.sent).toHaveLength(2);
          expect(pi.sent[1]!.text).toBe("[ViBoard thread t1] Storage choice\n\nnewer");
          expect(pi.sent[1]!.options).toBeUndefined();
          expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
          await close();
        } finally {
          vi.useRealTimers();
        }
      });

      test("the follow-up retry pulses without spinning or leaking and shutdown stops it", async () => {
        vi.useFakeTimers();
        try {
          const bridge = fakeFollowUpBridge();
          const { pi, fake, deps, close } = await openBoard({
            seed: seedTopic,
            followUpBridge: () => bridge.bridge,
          });
          const handles = wireFollowUpSends(pi, bridge);
          await pi.handlers.get("agent_start")!({}, fake.ctx);
          await deps.sendReply("t1", "held");
          await emitAdvisor(pi, fake);
          expect(handles).toHaveLength(1);
          fake.idle = true;
          await deps.sendReply("t1", "newer");
          await drain();
          const baseline = fake.timers.size;
          expect(baseline).toBeGreaterThan(0);
          for (let step = 0; step < 5; step += 1) {
            vi.advanceTimersByTime(100);
            await drain();
            expect(pi.sent).toHaveLength(1);
            expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
            // One retry timer at most: polling never stacks duplicate timers.
            expect(fake.timers.size).toBeLessThanOrEqual(baseline);
          }
          expect(fake.timers.size).toBeGreaterThan(0);
          pi.handlers.get("session_shutdown")!({}, fake.ctx);
          expect(fake.timers.size).toBe(0);
          bridge.followUp.length = 0;
          vi.advanceTimersByTime(1_000);
          await drain();
          expect(pi.sent).toHaveLength(1);
          expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
          await close();
        } finally {
          vi.useRealTimers();
        }
      });

      test("the follow-up retry clears when session_switch reloads", async () => {
        vi.useFakeTimers();
        try {
          const bridge = fakeFollowUpBridge();
          const { pi, fake, deps, close } = await openBoard({
            seed: seedTopic,
            followUpBridge: () => bridge.bridge,
          });
          const handles = wireFollowUpSends(pi, bridge);
          await pi.handlers.get("agent_start")!({}, fake.ctx);
          await deps.sendReply("t1", "held");
          await emitAdvisor(pi, fake);
          expect(handles).toHaveLength(1);
          fake.idle = true;
          await deps.sendReply("t1", "newer");
          await drain();
          expect(fake.timers.size).toBeGreaterThan(0);
          await pi.handlers.get("session_switch")!({}, fake.ctx);
          await drain();
          // A control session without a withheld flush reloads to the same timer set.
          const controlBridge = fakeFollowUpBridge();
          const control = await openBoard({
            seed: seedTopic,
            followUpBridge: () => controlBridge.bridge,
          });
          const controlHandles = wireFollowUpSends(control.pi, controlBridge);
          await control.pi.handlers.get("agent_start")!({}, control.fake.ctx);
          await control.deps.sendReply("t1", "held");
          await emitAdvisor(control.pi, control.fake);
          expect(controlHandles).toHaveLength(1);
          await control.pi.handlers.get("session_switch")!({}, control.fake.ctx);
          await drain();
          expect(fake.timers.size).toBe(control.fake.timers.size);
          await control.close();
          bridge.followUp.length = 0;
          vi.advanceTimersByTime(1_000);
          await drain();
          expect(pi.sent).toHaveLength(1);
          expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
          await close();
        } finally {
          vi.useRealTimers();
        }
      });

      test("an absent promotion still flushes newer queued input", async () => {
        const bridge = fakeFollowUpBridge();
        const { pi, fake, deps, close } = await openBoard({
          seed: seedTopic,
          followUpBridge: () => bridge.bridge,
        });
        const handles = wireFollowUpSends(pi, bridge);
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await deps.sendReply("t1", "earlier");
        await emitAdvisor(pi, fake);
        expect(handles).toHaveLength(1);
        // The host already delivered the tracked follow-up before the wait starts.
        bridge.followUp.length = 0;
        await deps.sendReply("t1", "newer");
        startWait(pi, fake);
        await drain();
        expect(bridge.promotes).toHaveLength(0);
        expect(pi.sent).toHaveLength(2);
        expect(pi.sent[1]!.text).toBe("[ViBoard thread t1] Storage choice\n\nnewer");
        expect(pi.sent[1]!.options).toBeUndefined();
        expect(bridge.steering).toEqual([]);
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
        await close();
      });

      test("an idle job uses the plain flush path", async () => {
        const bridge = fakeFollowUpBridge();
        const { pi, fake, deps, close } = await openBoard({
          seed: seedTopic,
          followUpBridge: () => bridge.bridge,
        });
        wireFollowUpSends(pi, bridge);
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await emitAdvisor(pi, fake);
        await deps.sendReply("t1", "held");
        fake.idle = true;
        await emitTurnEnd(pi, fake);
        expect(pi.sent).toHaveLength(1);
        expect(pi.sent[0]!.options).toBeUndefined();
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
        await close();
      });

      test("a send that lands idle and moves to delivery stays unowned", async () => {
        const bridge = fakeFollowUpBridge();
        const { pi, fake, deps, close } = await openBoard({
          seed: seedTopic,
          followUpBridge: () => bridge.bridge,
        });
        let moved: object | undefined;
        pi.onSent = (text, options) => {
          if ((options as { deliverAs?: string } | undefined)?.deliverAs !== "followUp") return;
          moved = { text };
          bridge.delivering.push(moved);
        };
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await deps.sendReply("t1", "raced");
        await emitAdvisor(pi, fake);
        expect(moved).toBeDefined();
        expect(pi.sent).toHaveLength(1);
        expect(pi.sent[0]!.options).toEqual({ deliverAs: "followUp" });
        startWait(pi, fake);
        await drain();
        expect(bridge.promotes).toHaveLength(0);
        expect(bridge.delivering).toEqual([moved!]);
        await close();
      });

      test("an unowned ambiguous send is never promoted and leaves the host queue intact", async () => {
        const bridge = fakeFollowUpBridge();
        const { pi, fake, deps, close } = await openBoard({
          seed: seedTopic,
          followUpBridge: () => bridge.bridge,
        });
        const handles = wireFollowUpSends(pi, bridge);
        bridge.state.claimOverride = () => undefined;
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await deps.sendReply("t1", "ambiguous");
        await emitAdvisor(pi, fake);
        expect(handles).toHaveLength(1);
        expect(pi.sent).toHaveLength(1);
        expect(pi.sent[0]!.options).toEqual({ deliverAs: "followUp" });
        startWait(pi, fake);
        await drain();
        expect(bridge.promotes).toHaveLength(0);
        expect(bridge.followUp).toEqual(handles);
        await close();
      });

      test("a rejected follow-up send keeps the row and error behavior and is not tracked", async () => {
        const bridge = fakeFollowUpBridge();
        const { pi, fake, deps, close } = await openBoard({
          seed: seedTopic,
          followUpBridge: () => bridge.bridge,
        });
        wireFollowUpSends(pi, bridge);
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await deps.sendReply("t1", "keep");
        pi.sendError = new Error("boom");
        await emitAdvisor(pi, fake);
        expect(pi.sent).toHaveLength(0);
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
        expect(deps.pendingReplies!()).toHaveLength(0);
        expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual([
          "Storage choice",
          "keep",
        ]);
        expect(fake.notes).toContainEqual({
          message: "ViBoard: reply saved locally but could not be delivered (boom).",
          type: "error",
        });
        pi.sendError = undefined;
        startWait(pi, fake);
        await drain();
        expect(bridge.promotes).toHaveLength(0);
        await close();
      });

      test("no double delivery after agent_end while a handoff send is parked", async () => {
        const bridge = fakeFollowUpBridge();
        const { pi, fake, deps, close } = await openBoard({
          seed: seedTopic,
          followUpBridge: () => bridge.bridge,
        });
        wireFollowUpSends(pi, bridge);
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        await deps.sendReply("t1", "once");
        const gate = Promise.withResolvers<void>();
        pi.sendGate = gate.promise;
        await pi.handlers.get("message_end")!(advisorEvent(), fake.ctx);
        await drain();
        expect(pi.sent).toHaveLength(0);
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
        await pi.handlers.get("agent_end")!({}, fake.ctx);
        await drain();
        expect(pi.sent).toHaveLength(0);
        gate.resolve();
        await drain();
        expect(pi.sent).toHaveLength(1);
        expect(pi.sent[0]!.options).toEqual({ deliverAs: "followUp" });
        expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
        await close();
      });
    });

    describe("worker delivery gating", () => {
      test("a wait start does not flush while a worker result delivery is pending", async () => {
        vi.useFakeTimers();
        try {
          const workers = new FakeWorkerHost();
          const { pi, fake, deps, close } = await openBoard({
            seed: seedTopic,
            workerHost: () => workers,
          });
          await workerTool(pi, "viboard_spawn").execute("s1", { task: "first" }, undefined, undefined, fake.ctx);
          await pi.handlers.get("agent_start")!({}, fake.ctx);
          expect(await deps.sendReply("t1", "held")).toEqual({ ok: true });
          expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
          workers.deliveryPending = true;
          startWait(pi, fake);
          await drain();
          expect(pi.sent).toHaveLength(0);
          expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
          workers.deliveryPending = false;
          vi.advanceTimersByTime(100);
          await drain();
          expect(pi.sent.map(entry => entry.text)).toEqual(["[ViBoard thread t1] Storage choice\n\nheld"]);
          expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
          await close();
        } finally {
          vi.useRealTimers();
        }
      });

      test("a reply submitted at a wait stays queued while worker delivery is pending and flushes after it clears", async () => {
        vi.useFakeTimers();
        try {
          const workers = new FakeWorkerHost();
          const { pi, fake, deps, close } = await openBoard({
            seed: seedTopic,
            workerHost: () => workers,
          });
          await workerTool(pi, "viboard_spawn").execute("s1", { task: "first" }, undefined, undefined, fake.ctx);
          workers.deliveryPending = true;
          startWait(pi, fake);
          expect(await deps.sendReply("t1", "during")).toEqual({ ok: true });
          await drain();
          expect(pi.sent).toHaveLength(0);
          expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
          expect(deps.pendingReplies!().map(row => row.text)).toEqual(["during"]);
          vi.advanceTimersByTime(100);
          await drain();
          expect(pi.sent).toHaveLength(0);
          workers.deliveryPending = false;
          vi.advanceTimersByTime(100);
          await drain();
          expect(pi.sent.map(entry => entry.text)).toEqual(["[ViBoard thread t1] Storage choice\n\nduring"]);
          expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
          await close();
        } finally {
          vi.useRealTimers();
        }
      });
    });

    describe("turn-end flush while the board holds the host prompt", () => {
      const endTurn = async (pi: FakePi, fake: FakeCtx): Promise<void> => {
        await pi.handlers.get("turn_end")!(
          { turnIndex: 0, message: { role: "assistant", usage: { output: 1 } }, toolResults: [] },
          fake.ctx,
        );
        await drain();
      };

      test("a queued reply flushes once the host goes idle without an agent_end", async () => {
        vi.useFakeTimers();
        try {
          const { pi, fake, deps, close } = await openBoard({ seed: seedTopic });
          await pi.handlers.get("agent_start")!({}, fake.ctx);
          expect(await deps.sendReply("t1", "held")).toEqual({ ok: true });
          expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
          expect(deps.pendingReplies!().map(row => row.text)).toEqual(["held"]);
          // The model loop finishes while the open board's /viboard prompt still holds the host;
          // core agent_end clears streaming and no extension agent_end arrives until board close.
          await endTurn(pi, fake);
          fake.idle = true;
          vi.advanceTimersByTime(100);
          await drain();
          expect(pi.sent.map(entry => entry.text)).toEqual(["[ViBoard thread t1] Storage choice\n\nheld"]);
          expect(pi.sent[0]!.options).toBeUndefined();
          expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
          expect(deps.pendingReplies!()).toHaveLength(0);
          expect(deps.board().threads.get("t1")!.messages.map(message => message.text)).toEqual([
            "Storage choice",
            "held",
          ]);
          await close();
        } finally {
          vi.useRealTimers();
        }
      });

      test("a turn_end the run continues past cancels its idle retry until the final turn end", async () => {
        vi.useFakeTimers();
        try {
          const { pi, fake, deps, close } = await openBoard({ seed: seedTopic });
          await pi.handlers.get("agent_start")!({}, fake.ctx);
          await deps.sendReply("t1", "held");
          await endTurn(pi, fake);
          vi.advanceTimersByTime(100);
          await drain();
          expect(pi.sent).toHaveLength(0);
          expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
          // A continuing tool loop starts its next turn: the poll stops; no mid-run steer ships.
          await pi.handlers.get("turn_start")!({ turnIndex: 1, timestamp: Date.now() }, fake.ctx);
          fake.idle = true;
          vi.advanceTimersByTime(1_000);
          await drain();
          expect(pi.sent).toHaveLength(0);
          expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
          // The final turn's end arms the idle flush again.
          await endTurn(pi, fake);
          vi.advanceTimersByTime(100);
          await drain();
          expect(pi.sent.map(entry => entry.text)).toEqual(["[ViBoard thread t1] Storage choice\n\nheld"]);
          expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 0 });
          await close();
        } finally {
          vi.useRealTimers();
        }
      });
    });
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
    expect(pi.sent).toEqual([{ text: `[ViBoard thread t1] Fresh topic\n\n${REVIEW_REQUEST}` }]);
    expect(pi.sent[0]!.options).toBeUndefined();
    // The thread stores the short notice row; the director still receives the full instruction.
    expect(pi.entries.at(-1)!.data).toMatchObject({ kind: "reply", id: "t1", text: REVIEW_ROW, notice: "review" });
  });

  test("ctrl-k through the board compacts the session once", async () => {
    let calls = 0;
    const { fake, command } = setup({
      compact: async () => {
        calls += 1;
      },
      actions: [
        async ({ view }) => {
          view.render(120);
          view.handleInput("\x0b");
          for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
          return undefined;
        },
      ],
    });
    await command.handler("Fresh topic", fake.ctx);
    expect(calls).toBe(1);
    expect(fake.notes).toEqual([]);
  });

  test("a throwing ctrl-k compaction warns once and clears the marker", async () => {
    let bottom = "";
    const { fake, command } = setup({
      compact: async () => {
        throw new Error("boom");
      },
      actions: [
        async ({ view }) => {
          view.render(120);
          view.handleInput("\x0b");
          for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
          bottom = view.render(120).at(-1)!;
          return undefined;
        },
      ],
    });
    await command.handler("Fresh topic", fake.ctx);
    expect(fake.notes).toEqual([{ message: "ViBoard: compaction failed (boom).", type: "warning" }]);
    expect(plain(bottom)).not.toContain("Compacting...");
  });

  test("ctrl-k paints the injected context map and retires it when the landing ends", async () => {
    vi.useFakeTimers();
    try {
      const release = Promise.withResolvers<void>();
      let deps: BoardViewDeps | undefined;
      let started: CompactRun | undefined;
      let committed: CompactRun | undefined;
      let settled: CompactRun | undefined;
      let commitAt = 0;
      const compactEvent = {
        type: "session_compact",
        compactionEntry: { type: "compaction", summary: "s", firstKeptEntryId: "x", tokensBefore: 100_000, tokensAfter: 20_000 },
        fromExtension: false,
      };
      const { pi, fake, command } = setup({
        compactMap: () => ({
          window: 1_000_000,
          used: 150_000,
          free: 700_000,
          buffer: 150_000,
          segments: [{ id: "system-prompt", label: "System Prompt", tokens: 150_000 }],
        }),
        compact: () => release.promise,
        boardDeps: value => {
          deps = value;
        },
        actions: [
          async ({ view }) => {
            view.render(120);
            view.handleInput("\x0b");
            for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
            started = deps?.compactRun?.() === undefined ? undefined : { ...deps.compactRun()! };
            pi.handlers.get("session_compact")!(compactEvent, fake.ctx);
            commitAt = Date.now();
            committed = deps?.compactRun?.() === undefined ? undefined : { ...deps.compactRun()! };
            vi.advanceTimersByTime(200);
            release.resolve();
            for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
            settled = deps?.compactRun?.() === undefined ? undefined : { ...deps.compactRun()! };
            return undefined;
          },
        ],
      });
      await command.handler("Fresh topic", fake.ctx);
      expect(started?.initiator).toBe("board");
      expect(started?.phase).toBe("running");
      expect(started?.map?.used).toBe(150_000);
      expect(started?.beforeTokens).toBe(150_000);
      expect(committed?.beforeTokens).toBe(100_000);
      expect(committed?.afterTokens).toBe(20_000);
      expect(typeof committed?.deleteStartedAt).toBe("number");
      expect(settled?.phase).toBe("done");
      expect(fake.notes).toEqual([]);
      // The frame ends at the animation's landing, not the commit: the sweep and landing still
      // show, then one due tick retires the run with nothing held.
      const deadline = commitAt + COMPACT_DELETE_MS + COMPACT_LANDING_MS;
      vi.advanceTimersByTime(deadline - 1 - Date.now());
      expect(deps?.compactRun?.()?.phase).toBe("done");
      vi.advanceTimersByTime(1);
      expect(deps?.compactRun?.()).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  test("session.compacting marks the summarized categories on the active run", async () => {
    const release = Promise.withResolvers<void>();
    let deps: BoardViewDeps | undefined;
    let summarizing: readonly string[] | undefined;
    let afterSub: readonly string[] | undefined;
    let cleared: readonly string[] | undefined;
    let committed: CompactRun | undefined;
    const { pi, fake, command } = setup({
      compactMap: () => ({
        window: 1_000,
        used: 100,
        free: 800,
        buffer: 100,
        segments: [{ id: "assistant-messages", label: "Assistant Messages", tokens: 100 }],
      }),
      compact: () => release.promise,
      boardDeps: value => {
        deps = value;
      },
      actions: [
        async ({ view }) => {
          view.render(120);
          // Inert with no board run: the observer only marks an active run.
          pi.handlers.get("session.compacting")!(
            { sessionId: "s", messages: [{ role: "user", content: "hi" }] },
            fake.ctx,
          );
          expect(deps?.compactRun?.()).toBeUndefined();
          view.handleInput("\x0b");
          for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
          expect(deps?.compactRun?.()?.phase).toBe("running");
          const event = {
            sessionId: "s",
            messages: [
              { role: "user", content: "hi" },
              {
                role: "assistant",
                content: [{ type: "text" }, { type: "thinking" }, { type: "toolCall" }],
              },
              { role: "toolResult", content: [] },
            ],
          };
          pi.handlers.get("session.compacting")!(event, fake.ctx);
          summarizing = deps?.compactRun?.()?.summarizing;
          // A subagent session's event never marks the main board's run.
          pi.handlers.get("session.compacting")!(
            { sessionId: "s", messages: [{ role: "assistant", content: [{ type: "thinking" }] }] },
            fakeCtx(pi, { kind: "sub" }).ctx,
          );
          afterSub = deps?.compactRun?.()?.summarizing;
          pi.handlers.get("session_compact")!(
            {
              type: "session_compact",
              compactionEntry: {
                type: "compaction",
                summary: "s",
                firstKeptEntryId: "x",
                tokensBefore: 100,
                tokensAfter: 40,
              },
              fromExtension: false,
            },
            fake.ctx,
          );
          committed = deps?.compactRun?.() === undefined ? undefined : { ...deps.compactRun()! };
          cleared = committed?.summarizing;
          release.resolve();
          for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
          return undefined;
        },
      ],
    });
    await command.handler("Fresh topic", fake.ctx);
    expect(summarizing).toEqual([
      "user-messages",
      "assistant-messages",
      "assistant-thinking",
      "tool-calls",
      "tool-output",
    ]);
    expect(afterSub).toEqual(summarizing);
    expect(cleared).toBeUndefined();
    expect(committed?.afterTokens).toBe(40);
    expect(typeof committed?.deleteStartedAt).toBe("number");
  });

  test("a fast ctrl-k never reports a visible panel", async () => {
    vi.useFakeTimers();
    try {
      let deps: BoardViewDeps | undefined;
      let seen: CompactRun | undefined;
      const { fake, command } = setup({
        compactMap: () => undefined,
        compact: async () => {},
        boardDeps: value => {
          deps = value;
        },
        actions: [
          async ({ view }) => {
            view.render(120);
            view.handleInput("\x0b");
            for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
            seen = deps?.compactRun?.();
            return undefined;
          },
        ],
      });
      await command.handler("Fresh topic", fake.ctx);
      expect(seen).toBeUndefined();
      expect(fake.notes).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a throwing ctrl-k reports failed and clears after the failed hold", async () => {
    vi.useFakeTimers();
    try {
      let deps: BoardViewDeps | undefined;
      let failed: CompactRun | undefined;
      const { fake, command } = setup({
        compactMap: () => undefined,
        compact: async () => {
          throw new Error("boom");
        },
        boardDeps: value => {
          deps = value;
        },
        actions: [
          async ({ view }) => {
            view.render(120);
            view.handleInput("\x0b");
            for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
            failed = deps?.compactRun?.() === undefined ? undefined : { ...deps.compactRun()! };
            return undefined;
          },
        ],
      });
      await command.handler("Fresh topic", fake.ctx);
      expect(failed?.phase).toBe("failed");
      expect(failed?.error).toBe("boom");
      expect(fake.notes).toEqual([{ message: "ViBoard: compaction failed (boom).", type: "warning" }]);
      vi.advanceTimersByTime(2_500);
      expect(deps?.compactRun?.()).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  test("a rejected context snapshot still starts the run and paints the bands", async () => {
    vi.useFakeTimers();
    try {
      const release = Promise.withResolvers<void>();
      let deps: BoardViewDeps | undefined;
      let run: CompactRun | undefined;
      let screen = "";
      const { fake, command } = setup({
        compactMap: async () => {
          throw new Error("no modules");
        },
        compact: () => release.promise,
        boardDeps: value => {
          deps = value;
        },
        actions: [
          async ({ view }) => {
            view.render(120);
            view.handleInput("\x0b");
            for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
            run = deps?.compactRun?.() === undefined ? undefined : { ...deps.compactRun()! };
            vi.advanceTimersByTime(200);
            screen = view.render(120).join("\n");
            release.resolve();
            for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
            return undefined;
          },
        ],
      });
      await command.handler("Fresh topic", fake.ctx);
      expect(run?.phase).toBe("running");
      expect(run?.map).toBeUndefined();
      expect(plain(screen)).toContain("Compacting context");
      expect(plain(screen)).not.toContain("System Prompt");
      expect(fake.notes).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a host announcement during the board's map await keeps its own run", async () => {
    let deps: BoardViewDeps | undefined;
    let compacts = 0;
    const map = Promise.withResolvers<CompactMap | undefined>();
    const screens: Record<string, string | number | undefined> = {};
    const { pi, fake, command } = setup({
      compactMap: () => map.promise,
      compact: async () => {
        compacts += 1;
      },
      boardDeps: value => {
        deps = value;
      },
      actions: [
        async () => {
          // The board's start is past its guards and awaiting the snapshot.
          const pending = deps!.compact!();
          for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
          pi.handlers.get("auto_compaction_start")!({ reason: "threshold", action: "context-full" }, fake.ctx);
          screens.hostRun = deps?.compactRun?.()?.initiator;
          map.resolve(undefined);
          await pending;
          for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
          screens.after = deps?.compactRun?.()?.initiator;
          screens.compacts = compacts;
          return undefined;
        },
      ],
    });
    await command.handler("Fresh topic", fake.ctx);
    expect(screens.hostRun).toBe("host");
    // The post-await guard bails on the host run: no board run overwrote it and no compact ran.
    expect(screens.after).toBe("host");
    expect(screens.compacts).toBe(0);
    expect(fake.notes).toEqual([]);
  });

  test("host auto-compaction paints the overlay and settles on the committed counts", async () => {
    vi.useFakeTimers();
    try {
      let deps: BoardViewDeps | undefined;
      const screens: Record<string, string | number | undefined> = {};
      const compactEvent = {
        type: "session_compact",
        compactionEntry: { type: "compaction", summary: "s", firstKeptEntryId: "x", tokensBefore: 100_000, tokensAfter: 20_000 },
        fromExtension: false,
      };
      const { pi, fake, command } = setup({
        compactMap: () => ({
          window: 1_000_000,
          used: 150_000,
          free: 700_000,
          buffer: 150_000,
          segments: [{ id: "system-prompt", label: "System Prompt", tokens: 150_000 }],
        }),
        boardDeps: value => {
          deps = value;
        },
        actions: [
          async ({ view }) => {
            view.render(120);
            pi.handlers.get("auto_compaction_start")!({ reason: "threshold", action: "context-full" }, fake.ctx);
            for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
            // Cross the reveal: the host run owns Input like a board run, on the same 66 ms clock.
            const beforeTicks = fake.renders;
            vi.advanceTimersByTime(200);
            screens.animated = fake.renders - beforeTicks;
            const start = view.render(120);
            screens.start = plain(start.join("\n"));
            screens.startFooter = plain(start.slice(1).join("\n"));
            screens.map = deps?.compactRun?.()?.map?.used;
            pi.handlers.get("session_compact")!(compactEvent, fake.ctx);
            pi.handlers.get("auto_compaction_end")!({ action: "context-full", result: { tokensBefore: 100_000 } }, fake.ctx);
            screens.settledPhase = deps?.compactRun?.()?.phase ?? "";
            // The committed pair sweeps the dropped cells out, then the final map holds through the
            // landing with no result text and nothing held past it.
            vi.advanceTimersByTime(800);
            const sweep = view.render(120);
            screens.sweep = plain(sweep.join("\n"));
            vi.advanceTimersByTime(COMPACT_DELETE_MS - 800 + 100);
            const landed = view.render(120);
            screens.landing = plain(landed.join("\n"));
            screens.landingFooter = plain(landed.slice(1).join("\n"));
            vi.advanceTimersByTime(COMPACT_LANDING_MS - 100 + 1);
            screens.settledScreen = plain(view.render(120).join("\n"));
            screens.cleared = deps?.compactRun?.() === undefined ? "yes" : "no";
            // Aborted: nothing ran, so no panel may claim it did.
            pi.handlers.get("auto_compaction_start")!({ reason: "threshold", action: "context-full" }, fake.ctx);
            pi.handlers.get("auto_compaction_end")!({ action: "context-full", aborted: true }, fake.ctx);
            screens.aborted = deps?.compactRun?.() === undefined ? "yes" : "no";
            // A failed run paints its error, then clears after the failed hold.
            pi.handlers.get("auto_compaction_start")!({ reason: "threshold", action: "context-full" }, fake.ctx);
            pi.handlers.get("auto_compaction_end")!({ action: "context-full", aborted: false, errorMessage: "boom" }, fake.ctx);
            screens.failedPhase = deps?.compactRun?.()?.phase ?? "";
            screens.failed = plain(view.render(120).join("\n"));
            vi.advanceTimersByTime(2_500);
            screens.failedCleared = deps?.compactRun?.() === undefined ? "yes" : "no";
            return undefined;
          },
        ],
      });
      await command.handler("Fresh topic", fake.ctx);
      expect(screens.animated).toBeGreaterThan(0);
      expect(screens.startFooter).toContain("Compacting...");
      expect(screens.start).toContain("Compacting context");
      expect(screens.start).toContain("System Prompt");
      expect(screens.start).not.toContain("Reply to this thread");
      expect(screens.map).toBe(150_000);
      expect(screens.settledPhase).toBe("done");
      expect(screens.sweep).toContain("Compacting context");
      expect(screens.sweep).toContain("System Prompt");
      expect(screens.landing).toContain("Compacting context");
      expect(screens.landing).toContain("System Prompt");
      // The result text stays in the thread rows; the overlay from its header down never paints it.
      const landingLines = String(screens.landing).split("\n");
      const overlay = landingLines.slice(landingLines.findIndex(line => line.includes("Compacting context"))).join("\n");
      expect(overlay).toContain("System Prompt");
      expect(overlay).not.toContain("compacted · 100k → 20k tokens");
      expect(screens.landingFooter).not.toContain("Compacting...");
      // Nothing is held past the landing: the composer is back and no card repeats the result.
      expect(screens.settledScreen).toContain("Reply to this thread");
      expect(screens.cleared).toBe("yes");
      expect(screens.aborted).toBe("yes");
      expect(screens.failedPhase).toBe("failed");
      expect(screens.failed).toContain("compaction failed");
      expect(screens.failed).not.toContain("Reply to this thread");
      expect(screens.failedCleared).toBe("yes");
      expect(fake.notes).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("host aborts, skips and late throws never paint a failure", async () => {
    vi.useFakeTimers();
    try {
      let deps: BoardViewDeps | undefined;
      const screens: Record<string, string | undefined> = {};
      const compactEvent = {
        type: "session_compact",
        compactionEntry: { type: "compaction", summary: "s", firstKeptEntryId: "x", tokensBefore: 100_000, tokensAfter: 20_000 },
        fromExtension: false,
      };
      const start = (): void => {
        pi.handlers.get("auto_compaction_start")!({ reason: "threshold", action: "context-full" }, fake.ctx);
      };
      const { pi, fake, command } = setup({
        compactMap: () => undefined,
        boardDeps: value => {
          deps = value;
        },
        actions: [
          async ({ view }) => {
            view.render(120);
            // An abort carries a message from the host; it must clear without a panel or a hold.
            start();
            vi.advanceTimersByTime(200);
            pi.handlers.get("auto_compaction_end")!(
              { action: "context-full", result: undefined, aborted: true, willRetry: false, errorMessage: "Compaction cancelled" },
              fake.ctx,
            );
            screens.aborted = deps?.compactRun?.() === undefined ? "yes" : "no";
            screens.abortedScreen = plain(view.render(120).join("\n"));
            // A benign skip carries one too ("would not reduce context").
            start();
            vi.advanceTimersByTime(200);
            pi.handlers.get("auto_compaction_end")!(
              {
                action: "context-full",
                result: undefined,
                aborted: false,
                skipped: true,
                willRetry: false,
                errorMessage: "Auto-compaction would not reduce context.",
              },
              fake.ctx,
            );
            screens.skipped = deps?.compactRun?.() === undefined ? "yes" : "no";
            screens.skippedScreen = plain(view.render(120).join("\n"));
            // A throw after the append landed still settles on the committed pair.
            start();
            vi.advanceTimersByTime(200);
            pi.handlers.get("session_compact")!(compactEvent, fake.ctx);
            pi.handlers.get("auto_compaction_end")!(
              { action: "context-full", result: undefined, aborted: false, willRetry: false, errorMessage: "session_compact hook threw" },
              fake.ctx,
            );
            screens.lateThrowPhase = deps?.compactRun?.()?.phase ?? "";
            screens.lateThrowPair = `${deps?.compactRun?.()?.beforeTokens}->${deps?.compactRun?.()?.afterTokens}`;
            screens.lateThrow = plain(view.render(120).join("\n"));
            // No map to sweep, so the frame ends at the finish and the run retires at once.
            vi.advanceTimersByTime(1);
            screens.lateThrowCleared = deps?.compactRun?.() === undefined ? "yes" : "no";
            return undefined;
          },
        ],
      });
      await command.handler("Fresh topic", fake.ctx);
      expect(screens.aborted).toBe("yes");
      expect(screens.abortedScreen).toContain("Reply to this thread");
      expect(screens.abortedScreen).not.toContain("compaction failed");
      expect(screens.skipped).toBe("yes");
      expect(screens.skippedScreen).toContain("Reply to this thread");
      expect(screens.skippedScreen).not.toContain("compaction failed");
      expect(screens.lateThrowPhase).toBe("done");
      expect(screens.lateThrowPair).toBe("100000->20000");
      expect(screens.lateThrow).toContain("Reply to this thread");
      expect(screens.lateThrow).not.toContain("compaction failed");
      expect(screens.lateThrowCleared).toBe("yes");
      expect(fake.notes).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a closed board never loads the context map for a host auto-compaction", async () => {
    vi.useFakeTimers();
    try {
      let mapCalls = 0;
      const { pi, fake } = setup({
        compactMap: () => {
          mapCalls += 1;
          return undefined;
        },
      });
      pi.handlers.get("auto_compaction_start")!({ reason: "threshold", action: "context-full" }, fake.ctx);
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      expect(mapCalls).toBe(0);
      vi.advanceTimersByTime(200);
      pi.handlers.get("auto_compaction_end")!({ action: "context-full", result: {} }, fake.ctx);
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      expect(mapCalls).toBe(0);
      // The run still settles through the shared hold timer even with nothing to paint it; with no
      // map or pair the hold is zero.
      expect(fake.timers.size).toBe(1);
      vi.advanceTimersByTime(1);
      expect(fake.timers.size).toBe(0);
      expect(fake.notes).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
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

  test("tool_execution_start appends one condensed line and skips viboard", async () => {
    let text = "";
    const { pi, fake, command } = setup({
      settings: async () => ({ leftColumnPercent: 80 }),
      actions: [
        async ({ view }) => {
          text = view.render(120).join("\n");
          return undefined;
        },
      ],
    });
    const hook = pi.handlers.get("tool_execution_start")!;
    hook({ type: "tool_execution_start", toolCallId: "c1", toolName: "read", args: { path: "src/state.ts" } }, fake.ctx);
    hook({ type: "tool_execution_start", toolCallId: "c2", toolName: "viboard_open", args: { action: "open" } }, fake.ctx);
    hook(
      { type: "tool_execution_start", toolCallId: "c3", toolName: "bash", args: { command: "rg  foo\n   bar" } },
      fake.ctx,
    );
    hook(
      { type: "tool_execution_start", toolCallId: "c4", toolName: "search", args: { query: "z".repeat(80) } },
      fake.ctx,
    );
    await command.handler("Fresh topic", fake.ctx);
    expect(text).toContain("▸ read src/state.ts");
    expect(text).toContain("▸ bash rg foo bar");
    // The cap keeps a long argument to one condensed line.
    expect(text).toContain(`▸ search ${"z".repeat(59)}…`);
    expect(text).not.toContain("▸ viboard");
  });

  test("tool_execution_end appends the result to the call's row", async () => {
    let text = "";
    const { pi, fake, command } = setup({
      actions: [
        async ({ view }) => {
          text = view.render(120).join("\n");
          return undefined;
        },
      ],
    });
    const start = pi.handlers.get("tool_execution_start")!;
    const end = pi.handlers.get("tool_execution_end")!;
    start({ type: "tool_execution_start", toolCallId: "c1", toolName: "read", args: { path: "src/state.ts" } }, fake.ctx);
    end(
      {
        type: "tool_execution_end",
        toolCallId: "c1",
        toolName: "read",
        result: { content: [{ type: "text", text: "a\nb\nc\n" }] },
        isError: false,
      },
      fake.ctx,
    );
    start({ type: "tool_execution_start", toolCallId: "c2", toolName: "bash", args: { command: "false" } }, fake.ctx);
    end(
      {
        type: "tool_execution_end",
        toolCallId: "c2",
        toolName: "bash",
        result: { content: [{ type: "text", text: "exit 1\nstack" }] },
        isError: true,
      },
      fake.ctx,
    );
    start({ type: "tool_execution_start", toolCallId: "c3", toolName: "viboard_open", args: { action: "open" } }, fake.ctx);
    end(
      {
        type: "tool_execution_end",
        toolCallId: "c3",
        toolName: "viboard_open",
        result: { content: [{ type: "text", text: "ok" }] },
        isError: false,
      },
      fake.ctx,
    );
    // A call whose row never landed (viboard, or already cleared) is ignored.
    end(
      { type: "tool_execution_end", toolCallId: "gone", toolName: "read", result: { content: [] }, isError: false },
      fake.ctx,
    );
    await command.handler("Fresh topic", fake.ctx);
    expect(text).toContain("▸ read src/state.ts · 3 lines");
    expect(text).toContain("▸ bash false · ✗ exit 1");
    expect(text).not.toContain("▸ viboard");
  });

  test("a tool result after agent_start is dropped, leaving the earlier call row", async () => {
    let text = "";
    const { pi, fake, command } = setup({
      actions: [
        async ({ view }) => {
          text = view.render(120).join("\n");
          return undefined;
        },
      ],
    });
    const start = pi.handlers.get("tool_execution_start")!;
    const end = pi.handlers.get("tool_execution_end")!;
    start({ type: "tool_execution_start", toolCallId: "c1", toolName: "read", args: { path: "src/state.ts" } }, fake.ctx);
    pi.handlers.get("agent_start")!({}, fake.ctx);
    end(
      {
        type: "tool_execution_end",
        toolCallId: "c1",
        toolName: "read",
        result: { content: [{ type: "text", text: "a\nb\n" }] },
        isError: false,
      },
      fake.ctx,
    );
    await command.handler("Fresh topic", fake.ctx);
    // The last turn's rows stay in the stream, but its call ids are gone, so the late result never attaches.
    expect(text).toContain("▸ read src/state.ts");
    expect(text).not.toContain("3 lines");
  });

  test("mounts one fullscreen page and closes on back", async () => {
    const { pi, tool, fake, command } = setup({ actions: [{ kind: "close" }] });
    await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    await command.handler("Fresh topic", fake.ctx);
    expect(fake.customCalls).toBe(1);
    const options = fake.customOptions[0]!;
    expect(options.overlay).toBe(true);
    expect(options.fullscreen).toBe(true);
    expect(pi.sent).toHaveLength(0);
  });

  test("a board that fails to open closes the thread it just created", async () => {
    const { pi, fake, command } = setup({ customError: new Error("no overlay") });
    await command.handler("Fresh topic", fake.ctx);
    expect(fake.customCalls).toBe(1);
    expect(stored(pi, 3)).toMatchObject({ kind: "close", id: "t1" });
    expect(fake.notes).toContainEqual({
      message: "ViBoard: the board could not open (no overlay); closed thread t1.",
      type: "warning",
    });
    const read = await viboardTool(pi).execute("1", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(read.content[0]!.text).toContain("(closed,");
  });

  test("the frame shows the running subagent count", async () => {
    let text = "";
    const { fake, command } = setup({
      subagents: () => 3,
      actions: [
        async ({ view }) => {
          // A fresh topic adds no await; only a wide frame fits the whole status run and badge.
          text = view.render(200).join("\n");
          return { kind: "close" };
        },
      ],
    });
    await command.handler("Fresh topic", fake.ctx);
    expect(text.split("\n")[0]).toContain("👥 3");
  });

  test("the frame hides the subagent count when none run", async () => {
    let text = "";
    const { fake, command } = setup({
      subagents: () => 0,
      actions: [
        async ({ view }) => {
          text = view.render(120).join("\n");
          return { kind: "close" };
        },
      ],
    });
    await command.handler("Fresh topic", fake.ctx);
    expect(text.split("\n")[0]).not.toContain("👥");
  });

  test("the stream strip marks a configured advisor and drops it when none are", async () => {
    const render = async (advisor: boolean): Promise<string> => {
      let text = "";
      const { fake, command } = setup({
        advisor: () => advisor,
        model: { name: "mock-model" },
        actions: [
          async ({ view }) => {
            text = view.render(120).join("\n");
            return { kind: "close" };
          },
        ],
      });
      await command.handler("Fresh topic", fake.ctx);
      return text;
    };
    expect((await render(true)).split("\n").join("")).toContain("mock-model 👁");
    expect((await render(false)).split("\n").join("")).not.toContain("👁");
  });

  test("a symbol preset change after the board opens reaches the next render", async () => {
    const unicode = testTheme("unicode");
    const nerd = testTheme("nerd");
    setCurrentTheme(unicode as never);
    const nerdEye = nerd.symbols.icon("advisor");
    let text = "";
    const { fake, command } = setup({
      advisor: () => true,
      model: { name: "mock-model" },
      actions: [
        async ({ view }) => {
          view.render(120);
          setCurrentTheme(nerd as never);
          text = view.render(120).join("\n");
          return { kind: "close" };
        },
      ],
    });
    try {
      await command.handler("Fresh topic", fake.ctx);
    } finally {
      setCurrentTheme(unicode as never);
    }
    expect(text).toContain(nerdEye);
  });

  test("the working shimmer repaints only while a turn streams", async () => {
    vi.useFakeTimers();
    let timerCounts: { base: number; during: number; after: number } | undefined;
    let renders = 0;
    const { pi, fake, command } = setup({
      model: { name: "mock-model" },
      actions: [
        async ({ view }) => {
          view.render(120);
          // The permanent Oversight card carries the director's live line.
          const base = fake.timers.size;
          await pi.handlers.get("agent_start")!({}, fake.ctx);
          const during = fake.timers.size;
          const before = fake.renders;
          vi.advanceTimersByTime(200);
          renders = fake.renders - before;
          const live = view.render(120);
          expect(plain(live.join("\n"))).toContain("Working…");
          expect(plain(live.at(-1)!)).not.toContain("Working…");
          await pi.handlers.get("agent_end")!({}, fake.ctx);
          timerCounts = { base, during, after: fake.timers.size };
          return { kind: "close" };
        },
      ],
    });
    try {
      await command.handler("", fake.ctx);
    } finally {
      vi.useRealTimers();
    }
    expect(timerCounts).toBeDefined();
    expect(timerCounts!.during).toBeGreaterThan(timerCounts!.base);
    // The tick repaints the open board, and the moment the turn ends the timer is gone.
    expect(renders).toBeGreaterThan(0);
    expect(timerCounts!.after).toBe(timerCounts!.base);
  });

  test("the Director working indicator renders without shimmer and repaints on turn_end", async () => {
    let started = "";
    let turned = "";
    let ended = "";
    let startRenders = 0;
    let turnRenders = 0;
    let endRenders = 0;
    const { pi, fake, command } = setup({
      model: { name: "mock-model" },
      shimmer: async () => undefined,
      actions: [
        async ({ view }) => {
          const beforeStart = fake.renders;
          await pi.handlers.get("agent_start")!({}, fake.ctx);
          startRenders = fake.renders - beforeStart;
          started = plain(view.render(120).join("\n"));
          const beforeTurn = fake.renders;
          pi.handlers.get("turn_end")!(
            { type: "turn_end", message: { role: "assistant", usage: { output: 0 } }, toolResults: [] },
            fake.ctx,
          );
          turnRenders = fake.renders - beforeTurn;
          turned = plain(view.render(120).join("\n"));
          const beforeEnd = fake.renders;
          await pi.handlers.get("agent_end")!({}, fake.ctx);
          endRenders = fake.renders - beforeEnd;
          ended = plain(view.render(120).join("\n"));
          return { kind: "close" };
        },
      ],
    });
    await command.handler("", fake.ctx);
    expect(startRenders).toBeGreaterThan(0);
    expect(turnRenders).toBeGreaterThan(0);
    expect(endRenders).toBeGreaterThan(0);
    expect(started).toContain("Working…");
    expect(turned).toContain("Working…");
    expect(ended).not.toContain("Working…");
    expect(ended).toContain("idle");
  });

  test("composer keys and deferred markers keep the pending shimmer timer instead of churning it", async () => {
    vi.useFakeTimers();
    try {
      const { pi, fake, command } = setup({
        model: { name: "mock-model" },
        actions: [
          async ({ view }) => {
            await pi.handlers.get("agent_start")!({}, fake.ctx);
            view.render(120);
            expect(view.focus).toBe("input");
            const before = [...fake.timers];
            for (const char of "hello") view.handleInput(char);
            expect([...fake.timers]).toEqual(before);
            for (let index = 0; index < 5; index += 1) view.handleInput("\x7f");
            expect([...fake.timers]).toEqual(before);
            view.handleInput("->");
            // The marker transition re-arms the clock idempotently: the live timer is kept.
            expect([...fake.timers]).toEqual(before);
            expect(view.composerShimmer()).toBe(true);
            return { kind: "close" };
          },
        ],
      });
      await command.handler("", fake.ctx);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a drafting plan keeps the shimmer clock ticking until it leaves drafting", async () => {
    vi.useFakeTimers();
    try {
      const seedDraftingPlan = async (pi: FakePi, fake: FakeCtx): Promise<void> => {
        pi.entries.push({
          customType: EVENT_TYPE,
          data: { v: 1, kind: "create", id: "t1", title: "Auth", plan: { path: "local://auth-plan.md" }, at: 1 },
        });
        await pi.handlers.get("session_start")!({}, fake.ctx);
      };
      const { pi, fake, view, close } = await openBoard({ seed: seedDraftingPlan });
      expect(plain(view.render(120).join("\n"))).toContain("drafting plan");
      const before = fake.renders;
      vi.advanceTimersByTime(200);
      expect(fake.renders).toBeGreaterThan(before);
      // The plan moves to review: the row stops being live and the clock stops repainting.
      pi.entries.push({
        customType: EVENT_TYPE,
        data: buildProposeEvent("t1", "local://auth-plan.md", "Plan body", planChoiceHtml(), 5),
      });
      await pi.handlers.get("session_start")!({}, fake.ctx);
      expect(plain(view.render(120).join("\n"))).toContain("waiting for you");
      const settled = fake.renders;
      // No repeating tick remains: at most the one farewell paint the tick design allows.
      vi.advanceTimersByTime(1_000);
      expect(fake.renders - settled).toBeLessThanOrEqual(1);
      await close();
    } finally {
      vi.useRealTimers();
    }
  });

  test("the working text shows the host's streamed tool intent while a turn streams", async () => {
    let fallback = "";
    let during = "";
    let idle = "";
    const { pi, fake, command } = setup({
      model: { name: "mock-model" },
      actions: [
        async ({ view }) => {
          await pi.handlers.get("agent_start")!({}, fake.ctx);
          fallback = plain(view.render(120).join("\n"));
          // The same field the host's own working row reads; its trailing period is stripped like there.
          pi.handlers.get("tool_execution_start")!(
            { type: "tool_execution_start", toolCallId: "1", toolName: "read", args: {}, intent: "Waiting on hints, title, rate." },
            fake.ctx,
          );
          during = plain(view.render(120).join("\n"));
          await pi.handlers.get("agent_end")!({}, fake.ctx);
          idle = plain(view.render(120).join("\n"));
          return { kind: "close" };
        },
      ],
    });
    await command.handler("", fake.ctx);
    expect(fallback).toContain("Working…");
    expect(during).toContain("Waiting on hints, title, rate");
    expect(during).not.toContain("rate.");
    expect(idle).not.toContain("Waiting on hints");
    expect(idle).not.toContain("Working…");
    // Nothing to say reads `idle` on the Oversight card.
    expect(idle).toContain("idle");
  });

  test("the activity seam falls back for an empty or throwing reading", async () => {
    let activity: () => string | undefined = () => "seam sentence";
    const seen: string[] = [];
    const { pi, fake, command } = setup({
      model: { name: "mock-model" },
      activity: () => activity(),
      actions: [
        async ({ view }) => {
          await pi.handlers.get("agent_start")!({}, fake.ctx);
          seen.push(plain(view.render(120).join("\n")));
          activity = () => "   ";
          seen.push(plain(view.render(120).join("\n")));
          activity = () => {
            throw new Error("no ref");
          };
          seen.push(plain(view.render(120).join("\n")));
          return { kind: "close" };
        },
      ],
    });
    await command.handler("", fake.ctx);
    expect(seen[0]).toContain("seam sentence");
    expect(seen[1]).toContain("Working…");
    expect(seen[2]).toContain("Working…");
  });

  test("an idle host settles a stale activity line and stops its shimmer", async () => {
    vi.useFakeTimers();
    let working: string | undefined;
    let card = "";
    let animations = 0;
    try {
      let deps: BoardViewDeps | undefined;
      const { pi, fake, command } = setup({
        model: { name: "mock-model" },
        boardDeps: value => {
          deps = value;
        },
        actions: [
          async ({ view }) => {
            await pi.handlers.get("agent_start")!({}, fake.ctx);
            pi.handlers.get("tool_execution_start")!(
              {
                type: "tool_execution_start",
                toolCallId: "1",
                toolName: "read",
                args: {},
                intent: "Killing finished audit worker.",
              },
              fake.ctx,
            );
            // Host drops this run's `agent_end`: only its idle oracle says the turn is over.
            fake.idle = true;
            working = deps!.status!().working;
            card = plain(view.render(120).join("\n"));
            vi.advanceTimersByTime(300);
            const settled = fake.renders;
            vi.advanceTimersByTime(1_000);
            animations = fake.renders - settled;
            return { kind: "close" };
          },
        ],
      });
      await command.handler("", fake.ctx);
    } finally {
      vi.useRealTimers();
    }
    expect(working).toBeUndefined();
    expect(card).not.toContain("Killing finished audit worker");
    expect(card).not.toContain("Working…");
    expect(card).toContain("idle");
    expect(animations).toBe(0);
  });

  test("a running host keeps the activity line and its shimmer", async () => {
    vi.useFakeTimers();
    let working: string | undefined;
    let card = "";
    let animations = 0;
    try {
      let deps: BoardViewDeps | undefined;
      const { pi, fake, command } = setup({
        model: { name: "mock-model" },
        boardDeps: value => {
          deps = value;
        },
        actions: [
          async ({ view }) => {
            await pi.handlers.get("agent_start")!({}, fake.ctx);
            pi.handlers.get("tool_execution_start")!(
              {
                type: "tool_execution_start",
                toolCallId: "1",
                toolName: "read",
                args: {},
                intent: "Killing finished audit worker.",
              },
              fake.ctx,
            );
            working = deps!.status!().working;
            card = plain(view.render(120).join("\n"));
            const before = fake.renders;
            vi.advanceTimersByTime(300);
            animations = fake.renders - before;
            return { kind: "close" };
          },
        ],
      });
      await command.handler("", fake.ctx);
    } finally {
      vi.useRealTimers();
    }
    expect(working).toBe("Killing finished audit worker");
    expect(card).toContain("Killing finished audit worker");
    expect(animations).toBeGreaterThan(0);
  });

  test("an idle Director shows a running worker and clears the pending indicator when a turn starts", async () => {
    vi.useFakeTimers();
    try {
      const workers = new FakeWorkerHost();
      const { pi, fake, deps, view, close } = await openBoard({
        shimmer: async () => undefined,
        workerHost: () => workers,
      });
      const base = fake.timers.size;
      await workerTool(pi, "viboard_spawn").execute("s1", { task: "build" }, undefined, undefined, fake.ctx);
      fake.idle = true;
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      const frame = plain(view.render(120).join("\n"));
      expect(frame).toContain("waiting for worker…");
      expect(deps.status!().working).toBe("waiting for worker…");
      expect(fake.timers.size).toBe(base + 1);
      fake.idle = false;
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      expect(deps.status!().working).toBe("Working…");
      expect(fake.timers.size).toBe(base);
      await close();
      expect(fake.timers.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test("the pending indicator follows a worker to result delivery and stops its timer when cleared", async () => {
    vi.useFakeTimers();
    try {
      const workers = new FakeWorkerHost();
      const { pi, fake, deps, view, close } = await openBoard({
        shimmer: async () => undefined,
        workerHost: () => workers,
      });
      const base = fake.timers.size;
      await workerTool(pi, "viboard_spawn").execute("s1", { task: "build" }, undefined, undefined, fake.ctx);
      fake.idle = true;
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      view.render(120);
      expect(deps.status!().working).toBe("waiting for worker…");
      expect(fake.timers.size).toBe(base + 1);
      workers.emit({ jobId: "job-1", state: "completed" });
      await flushMicrotasks();
      workers.deliveryPending = true;
      vi.advanceTimersByTime(250);
      expect(deps.status!().working).toBe("worker result pending");
      expect(plain(view.render(120).join("\n"))).toContain("worker result pending");
      expect(fake.timers.size).toBe(base + 1);
      workers.deliveryPending = false;
      vi.advanceTimersByTime(250);
      expect(deps.status!().working).toBeUndefined();
      expect(plain(view.render(120).join("\n"))).toContain("idle");
      expect(fake.timers.size).toBe(base);
      await close();
      expect(fake.timers.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a reload re-creates the worker runtime empty when nothing is persisted, so no old probe survives", async () => {
    vi.useFakeTimers();
    try {
      const workers = new FakeWorkerHost();
      const { pi, fake, deps, view, close } = await openBoard({
        shimmer: async () => undefined,
        workerHost: () => workers,
      });
      const base = fake.timers.size;
      await workerTool(pi, "viboard_spawn").execute("s1", { task: "build" }, undefined, undefined, fake.ctx);
      fake.idle = true;
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      view.render(120);
      workers.emit({ jobId: "job-1", state: "completed" });
      await flushMicrotasks();
      workers.deliveryPending = true;
      vi.advanceTimersByTime(250);
      expect(deps.status!().working).toBe("worker result pending");
      expect(fake.timers.size).toBe(base + 1);
      await pi.handlers.get("session_switch")!({}, fake.ctx);
      // Reload re-creates the runtime and hydrates it empty (no persisted workers), so the old
      // probe timer is cleared and the final arm finds nothing pending to arm.
      expect(fake.timers.size).toBe(base);
      expect(deps.status!().working).toBeUndefined();
      expect(plain(view.render(120).join("\n"))).toContain("idle");
      vi.advanceTimersByTime(250);
      expect(fake.timers.size).toBe(base);
      await close();
      expect(fake.timers.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a reload re-hydrates a persisted worker with pending delivery and arms the pending probe", async () => {
    vi.useFakeTimers();
    try {
      const workers = new FakeWorkerHost();
      workers.persistedRecords = [{ id: "w-1", agent: "task", jobId: "job-1" }];
      workers.deliveryPending = true;
      const { pi, fake, deps, view, close } = await openBoard({
        shimmer: async () => undefined,
        workerHost: () => workers,
      });
      const base = fake.timers.size;
      fake.idle = true;
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      view.render(120);
      await pi.handlers.get("session_switch")!({}, fake.ctx);
      expect(deps.status!().working).toBe("worker result pending");
      expect(plain(view.render(120).join("\n"))).toContain("worker result pending");
      expect(fake.timers.size).toBe(base + 1);
      await close();
      expect(fake.timers.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test("the advisor probe tolerates every missing host surface", () => {
    const configured = (value: boolean) => ({
      session: { getAdvisorStatusOverview: () => ({ configured: value, advisors: [] }) },
    });
    expect(advisorConfigured(() => undefined)).toBe(false);
    expect(advisorConfigured(() => ({ session: null }))).toBe(false);
    expect(advisorConfigured(() => ({ session: {} }))).toBe(false);
    expect(advisorConfigured(() => configured(false))).toBe(false);
    expect(advisorConfigured(() => configured(true))).toBe(true);
    expect(
      advisorConfigured(() => ({
        session: {
          getAdvisorStatusOverview: () => {
            throw new Error("handle went away");
          },
        },
      })),
    ).toBe(false);
  });

  test("the compaction probe derives host boundaries and tolerates every missing surface", () => {
    const settings = {
      revision: 0,
      valueCache: [],
      warnState: { invalid: new Map() },
      rawValue: () => undefined,
    } as unknown as Settings;
    const session = { settings, model: undefined };
    const present = compactionBoundaryFacts(200_000, () => ({ session }));
    expect(present.compactionPercent).toBeCloseTo(85, 6);
    expect(present.speculationPercent).toBeCloseTo(74.375, 6);
    expect(compactionBoundaryFacts(undefined, () => ({ session }))).toEqual({});
    expect(compactionBoundaryFacts(200_000, () => undefined)).toEqual({});
    expect(compactionBoundaryFacts(200_000, () => ({ session: null }))).toEqual({});
    expect(
      compactionBoundaryFacts(200_000, () => {
        throw new Error("handle went away");
      }),
    ).toEqual({});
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
      { text: '[ViBoard thread t1] Migration storage\n\nUser answers:\n{\n  "store": "redis"\n}' },
    ]);
    expect(pi.sent[0]!.options).toBeUndefined();
    expect(stored(pi, 4)).toMatchObject({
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
      message: "ViBoard: form answer saved locally but could not be delivered (offline).",
      type: "error",
    });
    expect(text).toContain("redis");
    expect(pi.sent).toHaveLength(0);
    expect(stored(pi, 4)).toMatchObject({
      kind: "reply",
      id: "t1",
      text: 'User answers:\n{\n  "store": "redis"\n}',
      data: { store: "redis" },
    });
    expect(fake.customCalls).toBe(1);
  });

  test("two immediate replies keep row and send order while the first send is pending", async () => {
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
    expect(text.indexOf("first")).toBeGreaterThan(-1);
    expect(text.indexOf("second")).toBeGreaterThan(text.indexOf("first"));
    gate.resolve();
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    expect(pi.sent.map(message => message.text)).toEqual([
      "[ViBoard thread t1] Fresh topic\n\nfirst",
      "[ViBoard thread t1] Fresh topic\n\nsecond",
    ]);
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
    expect(stored(pi, 4)).toMatchObject({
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
      message: "ViBoard: reply saved locally but could not be delivered (offline).",
      type: "error",
    });
    expect(pi.sent).toHaveLength(0);
    expect(stored(pi, 3)).toMatchObject({ kind: "reply", id: "t1", text: "hello" });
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
          return undefined;
        },
      ],
    });
    await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    await command.handler("Fresh topic", fake.ctx);
    expect(pi.sent).toHaveLength(1);
    expect(pi.sent[0]!.text).toBe("[ViBoard thread t2] Fresh topic\n\nhi");
    expect(pi.sent[0]!.options).toBeUndefined();
    expect(stored(pi, 4).kind).toBe("reply");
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

describe("stream pane", () => {
  /** One assistant turn whose text block carries `answer`. */
  async function streamedTurn(pi: FakePi, fake: FakeCtx, answer: string): Promise<void> {
    const update = (assistantMessageEvent: unknown) =>
      pi.handlers.get("message_update")!({ message: { role: "assistant" }, assistantMessageEvent }, fake.ctx);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("message_start")!({ message: { role: "assistant" } }, fake.ctx);
    await update({ type: "text_start" });
    await update({ type: "text_delta", delta: answer });
    await update({ type: "text_end", content: answer });
    await pi.handlers.get("message_end")!(
      {
        message: {
          role: "assistant",
          usage: { input: 10, output: 20, cacheWrite: 0, cacheRead: 0, cost: { total: 0 }, reasoningTokens: 0 },
          stopReason: "stop",
          completedAt: Date.now() + 1_000,
        },
      },
      fake.ctx,
    );
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    for (let step = 0; step < 10; step += 1) await Promise.resolve();
  }

  /** Assistant message whose whole answer bursts in at the end of `duration` ms. */
  async function burstMessage(
    pi: FakePi,
    fake: FakeCtx,
    startedAt: number,
    duration: number,
    output: number,
  ): Promise<void> {
    await pi.handlers.get("message_start")!({ message: { role: "assistant", timestamp: startedAt } }, fake.ctx);
    await pi.handlers.get("message_update")!(
      { message: { role: "assistant" }, assistantMessageEvent: { type: "text_delta", delta: "short answer" } },
      fake.ctx,
    );
    await pi.handlers.get("message_end")!(
      {
        message: {
          role: "assistant",
          usage: { input: 10, output, cacheWrite: 0, cacheRead: 0, cost: { total: 0 }, reasoningTokens: 0 },
          stopReason: "stop",
          timestamp: startedAt,
          duration,
        },
      },
      fake.ctx,
    );
  }

  test("live rate spans the message's request, not its delivery window", async () => {
    const { pi, fake, deps, close } = await openBoard();
    const update = (delta: string) =>
      pi.handlers.get("message_update")!(
        { message: { role: "assistant" }, assistantMessageEvent: { type: "text_delta", delta } },
        fake.ctx,
      );
    vi.useFakeTimers();
    try {
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      // First message streams normally, so the window holds real stream time.
      const first = Date.now();
      await pi.handlers.get("message_start")!({ message: { role: "assistant", timestamp: first } }, fake.ctx);
      for (let step = 0; step < 8; step += 1) {
        vi.advanceTimersByTime(1_000);
        await update("answer text ".repeat(20));
      }
      await pi.handlers.get("message_end")!(
        {
          message: {
            role: "assistant",
            usage: { input: 10, output: 1_200, cacheWrite: 0, cacheRead: 0, cost: { total: 0 }, reasoningTokens: 0 },
            stopReason: "stop",
            timestamp: first,
            duration: 8_000,
          },
        },
        fake.ctx,
      );
      // Second request generates for eight seconds but its first frame only reaches the client
      // after 7.7 s; its whole answer then lands inside the last 300 ms.
      const second = Date.now();
      vi.advanceTimersByTime(7_700);
      await pi.handlers.get("message_start")!({ message: { role: "assistant", timestamp: second } }, fake.ctx);
      for (let step = 0; step < 3; step += 1) {
        vi.advanceTimersByTime(100);
        await update("short answer");
      }
      await pi.handlers.get("message_end")!(
        {
          message: {
            role: "assistant",
            usage: { input: 10, output: 4_800, cacheWrite: 0, cacheRead: 0, cost: { total: 0 }, reasoningTokens: 0 },
            stopReason: "stop",
            timestamp: second,
            duration: 8_000,
          },
        },
        fake.ctx,
      );
      // 6000 billed tokens over sixteen seconds of request, not over the 300 ms delivery window.
      expect(deps.stream!().rate).toBeGreaterThan(250);
      expect(deps.stream!().rate).toBeLessThan(600);
    } finally {
      vi.useRealTimers();
    }
    await close();
  });

  test("agent_end leaves an open generation out of the meter", async () => {
    const { pi, fake, deps, close } = await openBoard();
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await burstMessage(pi, fake, Date.now() - 8_000, 8_000, 2_400);
    const settled = deps.stream!().rate!;
    vi.useFakeTimers();
    try {
      // A second message opens, runs three seconds, and the turn ends before its `message_end`:
      // the turn total has no span of its own and must not land in that one.
      await pi.handlers.get("message_start")!({ message: { role: "assistant", timestamp: Date.now() } }, fake.ctx);
      vi.advanceTimersByTime(3_000);
      await pi.handlers.get("message_update")!(
        { message: { role: "assistant" }, assistantMessageEvent: { type: "text_delta", delta: "ab" } },
        fake.ctx,
      );
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      expect(deps.stream!().rate!).toBeGreaterThan(settled * 0.8);
      expect(deps.stream!().rate!).toBeLessThan(settled * 1.2);
    } finally {
      vi.useRealTimers();
    }
    await close();
  });

  test("a turn that begins and waits adds no modelled rate", async () => {
    const { pi, fake, deps, close } = await openBoard();
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await burstMessage(pi, fake, Date.now() - 8_000, 8_000, 2_400);
    const settled = deps.stream!().rate!;
    // The next turn begins and then waits out a long tool loop with nothing in flight.
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    vi.useFakeTimers();
    try {
      vi.advanceTimersByTime(30_000);
      expect(deps.stream!().rate!).toBeCloseTo(settled, 5);
    } finally {
      vi.useRealTimers();
    }
    await close();
  });

  for (const threadSort of ["created", "activity"] as const) {
    test(`an operator reply keeps the stream's finished answer (${threadSort})`, async () => {
      const { pi, fake, command } = setup({ settings: async () => ({ threadSort }) });
      let before = "";
      let after = "";
      fake.actions.push(async ({ view }) => {
        await streamedTurn(pi, fake, "STREAMKEEP");
        before = plain(view.render(120).join("\n"));
        // Deliver the reply the way the board does, then let its aside turn start.
        view.handleInput("hello");
        view.handleInput("\r");
        for (let step = 0; step < 10; step += 1) await Promise.resolve();
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        after = plain(view.render(120).join("\n"));
        return undefined;
      });
      await command.handler("Fresh topic", fake.ctx);
      expect(before).toContain("STREAMKEEP");
      expect(after).toContain("STREAMKEEP");
    });
  }

  test("a session reload still clears the stream", async () => {
    const { pi, fake, command } = setup();
    let before = "";
    let after = "";
    fake.actions.push(async ({ view }) => {
      await streamedTurn(pi, fake, "STREAMKEEP");
      before = plain(view.render(120).join("\n"));
      await pi.handlers.get("session_start")!({}, fake.ctx);
      after = plain(view.render(120).join("\n"));
      return undefined;
    });
    await command.handler("Fresh topic", fake.ctx);
    expect(before).toContain("STREAMKEEP");
    expect(after).not.toContain("STREAMKEEP");
  });
});

describe("prompt", () => {
  const STATIC = [VIBOARD_RULES, VIBE_TOOLSET_NOTE, VIBE_DELEGATE_NOTE, CONTEXT_NOTE];
  const run = async (pi: FakePi, systemPrompt: string[] = [], ctx = fakeCtx(pi).ctx) =>
    (await pi.handlers.get("before_agent_start")!({ ...startEvent, systemPrompt }, ctx)) as
      | { systemPrompt: string[] }
      | undefined;
  /** Run the per-request context hook and return the one reminder it appended, if any. */
  const tail = async (pi: FakePi, ctx = fakeCtx(pi).ctx) => {
    const result = (await pi.handlers.get("context")!({ type: "context", messages: [] }, ctx)) as
      | { messages: Array<{ content?: unknown }> }
      | undefined;
    return (result?.messages.at(-1)?.content as string | undefined) ?? "";
  };

  test("appends the byte-stable rules, toolset, delegation and availability blocks", async () => {
    const { pi } = setup();
    expect(await run(pi, ["base"])).toEqual({ systemPrompt: ["base", ...STATIC] });
    expect(VIBOARD_RULES).toContain(VIBOARD_RULES_MARKER);
    for (const phrase of [
      "one topic",
      "never wait or poll",
      "one <form> per message",
      "your final assistant message (General)",
      "Workers:",
      "`viboard_spawn` (optional `agent`)",
      "`viboard_send`",
      "`viboard_kill`",
      "`viboard_list`",
      "host `wait` (results also self-deliver)",
      "[ViBoard thread <id>]",
      "[ViBoard plan <id> <slug>]",
      "Keep tables narrow",
    ]) {
      expect(VIBOARD_RULES).toContain(phrase);
    }
  });

  test("keeps every static block byte-identical on the next turn", async () => {
    const { pi } = setup();
    const first = await run(pi);
    expect(await run(pi)).toEqual(first);
  });

  test("director prompts name only the viboard worker tools and host wait", () => {
    const forbidden = ["vibe_spawn", "vibe_send", "vibe_wait", "vibe_kill", "vibe_list", "viboard_wait", "vb_"];
    const prompts = [VIBOARD_RULES, VIBOARD_COMPACT_RULES, VIBE_DELEGATE_NOTE, VIBE_PEER_NOTE, VIBE_TOOLSET_NOTE];
    for (const prompt of prompts) {
      for (const name of forbidden) expect(prompt).not.toContain(name);
    }
    const steer = ircSteerPrompt("t1", "run-1", "hello");
    expect(steer).toContain("viboard_send");
    for (const name of forbidden) expect(steer).not.toContain(name);
    expect(VIBE_TOOLSET_TOOLS).toEqual(
      expect.arrayContaining(["viboard_spawn", "viboard_send", "viboard_kill", "viboard_list", "wait"]),
    );
    for (const name of ["vibe_spawn", "vibe_send", "vibe_wait", "vibe_kill", "vibe_list"]) {
      expect(VIBE_TOOLSET_TOOLS).not.toContain(name);
    }
  });

  test("compact mode triggers at 64k or less and stays full above or when unknown", async () => {
    const compactStatic = [VIBOARD_COMPACT_RULES, CONTEXT_NOTE];
    const small = setup({ model: { name: "small", contextWindow: 32_000 } });
    const firstCompact = await run(small.pi, [], small.fake.ctx);
    expect(firstCompact).toEqual({ systemPrompt: compactStatic });
    expect(await run(small.pi, [], small.fake.ctx)).toEqual(firstCompact);
    expect(VIBOARD_COMPACT_RULES).toContain(VIBOARD_COMPACT_RULES_MARKER);
    for (const phrase of [
      "keep each topic in its own thread",
      "never wait or poll",
      "Put questions in the owning thread with a <form>",
      "Plans are read-only until approved",
      "[ViBoard thread <id>]",
      "[ViBoard plan <id> <slug>]",
      "Answer worker questions with viboard_send",
      "delegate work to viboard_spawn",
      "Reading is your only work tool",
    ]) {
      expect(VIBOARD_COMPACT_RULES).toContain(phrase);
    }
    // The boundary itself is compact; one over is full.
    const boundary = setup({ model: { name: "edge", contextWindow: COMPACT_CONTEXT_WINDOW } });
    expect(await run(boundary.pi, [], boundary.fake.ctx)).toEqual({ systemPrompt: compactStatic });
    const over = setup({ model: { name: "over", contextWindow: COMPACT_CONTEXT_WINDOW + 1 } });
    expect(await run(over.pi, [], over.fake.ctx)).toEqual({ systemPrompt: STATIC });
    const fallback = setup({ contextUsage: { tokens: 0, contextWindow: 32_000, percent: 0 } });
    expect(await run(fallback.pi, [], fallback.fake.ctx)).toEqual({ systemPrompt: compactStatic });
    const large = setup({ model: { name: "large", contextWindow: 128_000 } });
    expect(await run(large.pi, [], large.fake.ctx)).toEqual({ systemPrompt: STATIC });
    const unknown = setup();
    expect(await run(unknown.pi, [], unknown.fake.ctx)).toEqual({ systemPrompt: STATIC });
    const nulled = setup({ model: { name: "null", contextWindow: null } });
    expect(await run(nulled.pi, [], nulled.fake.ctx)).toEqual({ systemPrompt: STATIC });
    expect(
      compactPromptFor({ compactPrompt: "auto" }, { model: { contextWindow: 0 } as never, getContextUsage: () => undefined }),
    ).toBe(false);
  });

  test("compactPrompt forces compact on and disables it off", async () => {
    const compactStatic = [VIBOARD_COMPACT_RULES, CONTEXT_NOTE];
    const forcedOn = setup({
      model: { name: "large", contextWindow: 128_000 },
      settings: async () => ({ compactPrompt: "on" }),
    });
    expect(await run(forcedOn.pi, [], forcedOn.fake.ctx)).toEqual({ systemPrompt: compactStatic });
    const forcedOff = setup({
      model: { name: "small", contextWindow: 8_000 },
      settings: async () => ({ compactPrompt: "off" }),
    });
    expect(await run(forcedOff.pi, [], forcedOff.fake.ctx)).toEqual({ systemPrompt: STATIC });
  });

  test("latches the compact decision for the session and resets it on shutdown", async () => {
    const { pi } = setup();
    const small = fakeCtx(pi, { model: { name: "small", contextWindow: 32_000 } }).ctx;
    const large = fakeCtx(pi, { model: { name: "large", contextWindow: 128_000 } }).ctx;
    const first = await run(pi, [], small);
    expect(first).toEqual({ systemPrompt: [VIBOARD_COMPACT_RULES, CONTEXT_NOTE] });
    expect(await run(pi, [], large)).toEqual(first);
    const bytes = first!.systemPrompt.join("\u0000");
    expect((await run(pi, [], small))!.systemPrompt.join("\u0000")).toBe(bytes);
    pi.handlers.get("session_shutdown")!({}, small);
    expect(await run(pi, [], large)).toEqual({ systemPrompt: STATIC });
  });

  test("a session reload re-derives compact mode and the read ceiling for the next session", async () => {
    const compactStatic = [VIBOARD_COMPACT_RULES, CONTEXT_NOTE];
    const { pi, tool } = setup();
    const body = (label: string) => `${label} ${"x".repeat(800 - label.length - 1)}`;
    const small = fakeCtx(pi, { model: { name: "small", contextWindow: 32_000 } });
    await tool.execute("open", { action: "open", title: "Medium", text: body("OPENING") }, undefined, undefined, small.ctx);
    for (let n = 2; n <= 6; n += 1) {
      await tool.execute(
        `post-${n}`,
        { action: "post", thread: "t1", text: body(`MIDDLE-${n}`) },
        undefined,
        undefined,
        small.ctx,
      );
    }
    expect(await run(pi, [], small.ctx)).toEqual({ systemPrompt: compactStatic });
    const compactRead = await tool.execute("read", { action: "read", thread: "t1" }, undefined, undefined, small.ctx);
    expect(compactRead.content[0]!.text.length).toBeLessThanOrEqual(COMPACT_READ_CHARS);
    expect(small.savedArtifacts).toHaveLength(1);

    const large = fakeCtx(pi, { model: { name: "large", contextWindow: 128_000 } });
    await pi.handlers.get("session_switch")!({}, large.ctx);
    expect(await run(pi, [], large.ctx)).toEqual({ systemPrompt: STATIC });
    const fullRead = await tool.execute("read", { action: "read", thread: "t1" }, undefined, undefined, large.ctx);
    const fullText = fullRead.content[0]!.text;
    expect(fullText.length).toBeGreaterThan(COMPACT_READ_CHARS);
    expect(fullText.length).toBeLessThanOrEqual(MAX_READ_CHARS);
    expect(large.savedArtifacts).toHaveLength(0);

    await pi.handlers.get("session_switch")!({}, small.ctx);
    expect(await run(pi, [], small.ctx)).toEqual({ systemPrompt: compactStatic });
    const againRead = await tool.execute("read", { action: "read", thread: "t1" }, undefined, undefined, small.ctx);
    expect(againRead.content[0]!.text.length).toBeLessThanOrEqual(COMPACT_READ_CHARS);
  });

  test("a session reload clears a worker's latched compact decision", async () => {
    const { pi } = setup();
    const prompt = "[ViBoard thread t1] work";
    const worker = (model: { name: string; contextWindow: number }) =>
      fakeCtx(pi, { kind: "sub", agentId: "0-Worker", parentId: "Main", model }).ctx;
    const first = (await pi.handlers.get("before_agent_start")!(
      { ...startEvent, prompt },
      worker({ name: "small", contextWindow: 32_000 }),
    )) as { systemPrompt: string[] };
    expect(first.systemPrompt).toEqual([VIBE_WORKER_COMPACT_NOTE]);

    await pi.handlers.get("session_switch")!({}, fakeCtx(pi).ctx);
    const next = (await pi.handlers.get("before_agent_start")!(
      { ...startEvent, prompt },
      worker({ name: "large", contextWindow: 128_000 }),
    )) as { systemPrompt: string[] };
    expect(next.systemPrompt).toEqual([VIBE_WORKER_NOTE]);

    await pi.handlers.get("session_switch")!({}, fakeCtx(pi, { model: { name: "small", contextWindow: 32_000 } }).ctx);
    const back = (await pi.handlers.get("before_agent_start")!(
      { ...startEvent, prompt },
      worker({ name: "small", contextWindow: 32_000 }),
    )) as { systemPrompt: string[] };
    expect(back.systemPrompt).toEqual([VIBE_WORKER_COMPACT_NOTE]);
  });

  test("does not duplicate a block the prompt already carries", async () => {
    const { pi } = setup();
    expect(await run(pi, [VIBOARD_RULES])).toEqual({
      systemPrompt: [VIBOARD_RULES, VIBE_TOOLSET_NOTE, VIBE_DELEGATE_NOTE, CONTEXT_NOTE],
    });
    expect(await run(pi, [VIBE_TOOLSET_NOTE])).toEqual({
      systemPrompt: [VIBE_TOOLSET_NOTE, VIBOARD_RULES, VIBE_DELEGATE_NOTE, CONTEXT_NOTE],
    });
    expect(await run(pi, [VIBE_DELEGATE_NOTE])).toEqual({
      systemPrompt: [VIBE_DELEGATE_NOTE, VIBOARD_RULES, VIBE_TOOLSET_NOTE, CONTEXT_NOTE],
    });
    const compact = setup({ model: { name: "small", contextWindow: 32_000 } });
    expect(await run(compact.pi, [VIBOARD_COMPACT_RULES], compact.fake.ctx)).toEqual({
      systemPrompt: [VIBOARD_COMPACT_RULES, CONTEXT_NOTE],
    });
  });

  test("the toolset note points at the authoritative host Toolset line", async () => {
    const { pi } = setup();
    const note = (await run(pi))!.systemPrompt.find(block => block.includes(VIBE_TOOLSET_NOTE_MARKER))!;
    expect(note).toBe(VIBE_TOOLSET_NOTE);
    expect(note).toContain("the vibe-mode message's `Toolset:` line is authoritative");
    expect(note).toContain("do not reason about whether a tool exists");
    expect(note.split("\n")).toHaveLength(3);
    pi.active = ["read"];
    expect((await run(pi))!.systemPrompt.find(block => block.includes(VIBE_TOOLSET_NOTE_MARKER))).toBe(note);
  });

  test("the delegation note rides every vibe turn and is never duplicated", async () => {
    const { pi } = setup();
    const first = (await run(pi))!;
    expect(first.systemPrompt.filter(block => block.includes(VIBE_DELEGATE_NOTE_MARKER))).toHaveLength(1);
    expect(VIBE_DELEGATE_NOTE).toContain("Delegate investigation and implementation to `viboard_spawn`");
    expect(VIBE_DELEGATE_NOTE).toContain("reply with `viboard_send`");
    expect(VIBE_DELEGATE_NOTE).not.toContain("vibe_");
    expect(VIBE_DELEGATE_NOTE).toContain("only work tool");
    expect(VIBE_DELEGATE_NOTE).toContain("Commit to the root-cause design, not a timid patch");
    expect(VIBE_DELEGATE_NOTE).toContain("producer/consumer seams");
    expect(VIBE_DELEGATE_NOTE).toContain("Answer worker questions");
    expect(VIBE_DELEGATE_NOTE).toContain("ask the operator in the owning thread and relay the answer");
    expect((await run(pi))!.systemPrompt).toContain(VIBE_DELEGATE_NOTE);
    const marked = (await run(pi, [VIBE_DELEGATE_NOTE]))!;
    expect(marked.systemPrompt.filter(block => block.includes(VIBE_DELEGATE_NOTE_MARKER))).toHaveLength(1);
  });

  test("a vibe worker gets the worker note once and keeps it after main leaves vibe", async () => {
    const { pi } = setup();
    const main = fakeCtx(pi).ctx;
    await pi.handlers.get("session_start")!({}, main);
    const sub = fakeCtx(pi, { kind: "sub", agentId: "0-Worker", parentId: "Main" }).ctx;
    const first = (await run(pi, [], sub))!;
    expect(first.systemPrompt).toEqual([VIBE_WORKER_NOTE]);
    expect(VIBE_WORKER_NOTE).toContain(VIBE_WORKER_NOTE_MARKER);
    expect(VIBE_WORKER_NOTE).toContain("facts from the brief and its files");
    expect(VIBE_WORKER_NOTE).toContain("Commit to the root-cause design");
    expect(VIBE_WORKER_NOTE).toContain("producer/consumer pairs");
    expect(VIBE_WORKER_NOTE).toContain("report it in your result");
    await pi.handlers.get("mode_changed")!({}, fakeCtx(pi, { vibe: false }).ctx);
    expect(await run(pi, [], sub)).toEqual(first);
    expect(await run(pi, [VIBE_WORKER_NOTE], sub)).toBeUndefined();
  });

  test("compact mode swaps the worker note and keeps plan workers on the plan prompt alone", async () => {
    const subSetup = async (model?: { name: string; contextWindow?: number | null }, settings?: Record<string, unknown>) => {
      const { pi, fake } = setup({
        kind: "sub",
        agentId: "0-Worker",
        parentId: "Main",
        ...(model === undefined ? {} : { model }),
        ...(settings === undefined ? {} : { settings: async () => settings }),
      });
      await pi.handlers.get("session_start")!({}, fakeCtx(pi).ctx);
      return (await run(pi, [], fake.ctx))!;
    };
    const first = await subSetup({ name: "small", contextWindow: 32_000 });
    expect(first.systemPrompt).toEqual([VIBE_WORKER_COMPACT_NOTE]);
    expect(VIBE_WORKER_COMPACT_NOTE).toContain(VIBE_WORKER_COMPACT_NOTE_MARKER);
    expect(VIBE_WORKER_COMPACT_NOTE).toContain("facts from the brief and its files beat assumptions");
    expect(VIBE_WORKER_COMPACT_NOTE).toContain("report it in your result");
    expect(VIBE_WORKER_COMPACT_NOTE).toContain("Never wait mid-turn");
    expect(VIBE_WORKER_COMPACT_NOTE).toContain("Audit seams before reporting done");
    expect((await subSetup({ name: "large", contextWindow: 128_000 })).systemPrompt).toEqual([VIBE_WORKER_NOTE]);
    expect((await subSetup()).systemPrompt).toEqual([VIBE_WORKER_NOTE]);
    expect((await subSetup({ name: "null", contextWindow: null })).systemPrompt).toEqual([VIBE_WORKER_NOTE]);
    expect(
      (await subSetup({ name: "large", contextWindow: 128_000 }, { compactPrompt: "on" })).systemPrompt,
    ).toEqual([VIBE_WORKER_COMPACT_NOTE]);
    expect(
      (await subSetup({ name: "small", contextWindow: 8_000 }, { compactPrompt: "off" })).systemPrompt,
    ).toEqual([VIBE_WORKER_NOTE]);

    const planPi = setup({
      kind: "sub",
      agentId: "0-Plan",
      parentId: "Main",
      model: { name: "small", contextWindow: 32_000 },
    });
    const snapshots = Reflect.get(globalThis, PLAN_GATE_GLOBAL_KEY);
    const map: Map<string, PlanGateSnapshot> =
      snapshots instanceof Map ? (snapshots as Map<string, PlanGateSnapshot>) : new Map();
    Reflect.set(globalThis, PLAN_GATE_GLOBAL_KEY, map);
    map.set("0-Plan", { plans: [], localRoot: "/tmp/viboard", runs: [], vibe: true });
    try {
      const handler = planPi.pi.handlers.get("before_agent_start")!;
      const sub = fakeCtx(planPi.pi, {
        kind: "sub",
        agentId: "0-Plan",
        parentId: "Main",
        model: { name: "small", contextWindow: 32_000 },
      }).ctx;
      const planned = (await handler(
        { ...startEvent, prompt: "[ViBoard plan t1 auth-refresh] research" },
        sub,
      )) as { systemPrompt: string[] };
      expect(planned.systemPrompt).toHaveLength(1);
      expect(planned.systemPrompt[0]).toContain("Plan task: research only");
      expect(planned.systemPrompt[0]).toContain("ask the director in your result");
      expect(planned.systemPrompt[0]).not.toContain(VIBE_WORKER_COMPACT_NOTE_MARKER);
      expect(planned.systemPrompt[0]).not.toContain(VIBE_WORKER_NOTE_MARKER);
    } finally {
      map.delete("0-Plan");
    }
  });

  test("compact mode suppresses only the periodic nudge on the tail", async () => {
    const { pi, tool, fake, command } = setup({
      model: { name: "small", contextWindow: 32_000 },
      settings: async () => ({ promptNudgeGap: 0 }),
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
    await tool.execute("2", { action: "plan", title: "Plan", text: "brief" }, undefined, undefined, fake.ctx);
    expect(await run(pi, [], fake.ctx)).toEqual({ systemPrompt: [VIBOARD_COMPACT_RULES, CONTEXT_NOTE] });
    const content = await tail(pi, fake.ctx);
    expect(content).not.toContain(VIBOARD_NUDGE);
    expect(content).toContain(VIBOARD_ACK_PROMPT_MARKER);
    expect(content).toContain("ViBoard plan thread");
    expect(content).toContain(PLAN_GATE_MARKER);
  });

  test("a non-vibe worker never sees the worker note", async () => {
    const { pi, fake } = setup({ kind: "sub", agentId: "0-Plain", parentId: "Nobody" });
    expect(await run(pi, [], fake.ctx)).toBeUndefined();
  });

  test("a plan worker gets the plan prompt alone, even when main is in vibe", async () => {
    const { pi } = setup({ kind: "sub", agentId: "0-Plan", parentId: "Main" });
    const snapshots = Reflect.get(globalThis, PLAN_GATE_GLOBAL_KEY);
    const map: Map<string, PlanGateSnapshot> =
      snapshots instanceof Map ? (snapshots as Map<string, PlanGateSnapshot>) : new Map();
    Reflect.set(globalThis, PLAN_GATE_GLOBAL_KEY, map);
    map.set("0-Plan", { plans: [], localRoot: "/tmp/viboard", runs: [], vibe: true });
    try {
      const sub = fakeCtx(pi, { kind: "sub", agentId: "0-Plan", parentId: "Main" }).ctx;
      const handler = pi.handlers.get("before_agent_start")!;
      const first = (await handler({ ...startEvent, prompt: "[ViBoard plan t1 auth-refresh] research" }, sub)) as {
        systemPrompt: string[];
      };
      expect(first.systemPrompt).toHaveLength(1);
      expect(first.systemPrompt[0]).toContain("Plan task: research only");
      expect(first.systemPrompt[0]).toContain("timid workaround");
      expect(first.systemPrompt[0]).not.toContain(VIBE_WORKER_NOTE_MARKER);
      // The latch is settled on turn 1, so a later plain turn never flips to the worker note.
      const plain = (await handler({ ...startEvent, prompt: "plain work" }, sub)) as
        | { systemPrompt: string[] }
        | undefined;
      expect(JSON.stringify(plain ?? [])).not.toContain(VIBE_WORKER_NOTE_MARKER);
    } finally {
      map.delete("0-Plan");
    }
  });

  test("a thread-marker worker still latches the worker note", async () => {
    const { pi } = setup({ kind: "sub", agentId: "0-Thread", parentId: "Main" });
    const sub = fakeCtx(pi, { kind: "sub", agentId: "0-Thread", parentId: "Main" }).ctx;
    const handler = pi.handlers.get("before_agent_start")!;
    const first = (await handler({ ...startEvent, prompt: "[ViBoard thread t2] implement" }, sub)) as {
      systemPrompt: string[];
    };
    expect(first.systemPrompt).toEqual([VIBE_WORKER_NOTE]);
    const plain = (await handler({ ...startEvent, prompt: "more work" }, sub)) as { systemPrompt: string[] };
    expect(plain.systemPrompt).toEqual([VIBE_WORKER_NOTE]);
  });

  test("the peer note rides the tail only while a worker runs", async () => {
    const { pi, fake } = setup({ settings: async () => ({ promptNudgeGap: 5 }) });
    await run(pi);
    expect(await tail(pi, fake.ctx)).not.toContain(VIBE_PEER_NOTE_MARKER);
    expect(JSON.stringify(await run(pi))).not.toContain(VIBE_PEER_NOTE_MARKER);
    const registry = AgentRegistry.global();
    registry.register({ id: "0-Peer-Note", displayName: "0-Peer-Note", kind: "sub", status: "running", session: null });
    try {
      expect(VIBE_PEER_NOTE).toContain("Peer questions: you may message the peer at `agent://<its id>`");
      expect(VIBE_PEER_NOTE).toContain("a split plan's sibling drafting workers");
      await run(pi);
      expect(await tail(pi, fake.ctx)).toContain(VIBE_PEER_NOTE_MARKER);
    } finally {
      registry.unregister("0-Peer-Note");
    }
  });

  test("skips outside vibe mode and for subagents", async () => {
    const { pi } = setup({ vibe: false });
    expect(await run(pi, [], fakeCtx(pi, { vibe: false }).ctx)).toBeUndefined();
    const { pi: pi2 } = setup();
    expect(await run(pi2, [], fakeCtx(pi2, { kind: "sub" }).ctx)).toBeUndefined();
    expect(await tail(pi2, fakeCtx(pi2, { kind: "sub" }).ctx)).toBe("");
  });

  test("spaces the ephemeral nudge and reload resets the cadence", async () => {
    const { pi, fake } = setup({ settings: async () => ({ promptNudgeGap: 2 }) });
    const ctx = fake.ctx;
    await run(pi);
    expect(await tail(pi, ctx)).toContain(VIBOARD_NUDGE);
    await run(pi);
    expect(await tail(pi, ctx)).toBe("");
    await run(pi);
    expect(await tail(pi, ctx)).toBe("");
    await run(pi);
    expect(await tail(pi, ctx)).toContain(VIBOARD_NUDGE);
    await pi.handlers.get("session_switch")!({}, ctx);
    await run(pi);
    expect(await tail(pi, ctx)).toContain(VIBOARD_NUDGE);
    await pi.handlers.get("mode_changed")!({}, fakeCtx(pi, { vibe: false }).ctx);
    await run(pi);
    expect(await tail(pi, ctx)).toContain(VIBOARD_NUDGE);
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
    expect(rendered).toContain("ViBoard");
    expect(rendered).toContain("open Migration storage [form]");
    expect(rendered).not.toContain("<form>");
    expect(rendered).not.toContain("do-not-render");
    expect(rendered).not.toContain("Private message body");
  });

  test("a pending operator reply appends one ack reminder to the tail", async () => {
    const { pi, tool, fake, command } = setup({
      actions: [
        async ({ view }) => {
          view.render(120);
          view.reveal("t1", "threads");
          view.handleInput("ack me");
          view.handleInput("\r");
          for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
          return undefined;
        },
      ],
    });
    await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    await command.handler("", fake.ctx);
    expect(pi.sent.map(message => message.text)).toEqual(["[ViBoard thread t1] One\n\nack me"]);
    expect(await run(pi)).toEqual({ systemPrompt: STATIC });
    const content = (await tail(pi, fake.ctx))!;
    expect(content).toContain(VIBOARD_ACK_PROMPT_MARKER);
    expect(content).toContain("t1");
    expect(content).toContain("the operator reads threads, not your stream");
    // One shot: the next turn carries no acknowledgment.
    expect(await run(pi));
    expect(await tail(pi, fake.ctx)).not.toContain(VIBOARD_ACK_PROMPT_MARKER);
  });

  test("closing a thread after an operator reply clears its pending ack", async () => {
    let deps!: BoardViewDeps;
    const { pi, tool, fake, command } = setup({
      boardDeps: value => {
        deps = value;
      },
      actions: [
        async ({ view }) => {
          view.render(120);
          view.reveal("t1", "threads");
          view.handleInput("ack me");
          view.handleInput("\r");
          for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
          return undefined;
        },
      ],
    });
    await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    await command.handler("", fake.ctx);
    expect(pi.sent.map(message => message.text)).toEqual(["[ViBoard thread t1] One\n\nack me"]);
    await tool.execute("2", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(await deps.sendForm("t1", { close_request: "close" })).toEqual({ ok: true });
    expect(await run(pi)).toEqual({ systemPrompt: STATIC });
    expect(await tail(pi, fake.ctx)).not.toContain(VIBOARD_ACK_PROMPT_MARKER);
  });

  test("a director post clears the reply ack instead of repeating it across tool-loop requests", async () => {
    const { pi, tool, fake, command } = setup({
      actions: [
        async ({ view }) => {
          view.reveal("t1", "input");
          view.handleInput("ack me");
          view.handleInput("\r");
          for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
          return undefined;
        },
      ],
    });
    await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    await command.handler("", fake.ctx);
    expect(await run(pi)).toEqual({ systemPrompt: STATIC });
    expect(await tail(pi, fake.ctx)).toContain(VIBOARD_ACK_PROMPT_MARKER);
    await tool.execute("2", { action: "post", thread: "t1", text: "answered" }, undefined, undefined, fake.ctx);
    // The thread's last row is the director's now; later requests in this turn must not re-send the ack.
    expect(await tail(pi, fake.ctx)).not.toContain(VIBOARD_ACK_PROMPT_MARKER);
    expect(await tail(pi, fake.ctx)).not.toContain(VIBOARD_ACK_PROMPT_MARKER);
    // Nor does the next turn re-arm a stale ack for the already-answered reply.
    expect(await run(pi)).toEqual({ systemPrompt: STATIC });
    expect(await tail(pi, fake.ctx)).not.toContain(VIBOARD_ACK_PROMPT_MARKER);
  });

  test("a reply to a closed thread is refused with a notice and stores no row", async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: async (pi, fake) => {
        pi.entries.push({
          customType: EVENT_TYPE,
          data: { v: 1, kind: "open", id: "t1", title: "One", text: "first", at: Date.now() },
        });
        pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "close", id: "t1", at: Date.now() } });
        await pi.handlers.get("session_start")!({}, fake.ctx);
      },
    });
    expect(await deps.sendReply("t1", "late reply")).toEqual({
      ok: false,
      error: "ViBoard: thread t1 is closed.",
    });
    expect(pi.entries.filter(entry => (entry.data as StoredEvent).kind === "reply")).toHaveLength(0);
    expect(pi.sent).toHaveLength(0);
    await close();
  });

  test("a held reply whose thread closes before delivery is refused, not sent without a row", async () => {
    let deps!: BoardViewDeps;
    const { pi, tool, fake, command } = setup({
      boardDeps: value => {
        deps = value;
      },
      actions: [
        async ({ view }) => {
          view.reveal("t1", "input");
          view.handleInput("held reply");
          view.handleInput("\r");
          for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
          return undefined;
        },
      ],
    });
    await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await command.handler("", fake.ctx);
    // In flight, so the reply is held rather than stored.
    expect(pi.sent).toHaveLength(0);
    expect(pi.entries.filter(entry => (entry.data as StoredEvent).kind === "reply")).toHaveLength(0);
    await tool.execute("2", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
    // The agreement is queued ahead of the held reply and closes the thread at delivery.
    expect(await deps.sendForm("t1", { close_request: "close" })).toEqual({ ok: true });
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    expect(fake.notes).toContainEqual({
      message: "ViBoard: thread t1 is closed; the reply was not sent.",
      type: "error",
    });
    expect(pi.sent).toHaveLength(1);
    expect(pi.sent[0]!.text).toContain('"close_request": "close"');
    expect(pi.sent.some(entry => entry.text.includes("held reply"))).toBe(false);
    const replies = pi.entries
      .map(entry => entry.data as StoredEvent)
      .filter(data => data.kind === "reply");
    expect(replies).toHaveLength(1);
    expect(replies[0]!.text).not.toContain("held reply");
  });

  test("a pending form answer appends the ack reminder to the tail", async () => {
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
      html: '<form><p>Storage for the migration?</p><label><input type="text" name="store" value="redis"> Store name</label></form>',
    }, undefined, undefined, fake.ctx);
    await command.handler("Fresh topic", fake.ctx);
    await run(pi);
    const content = (await tail(pi, fake.ctx))!;
    expect(content).toContain(VIBOARD_ACK_PROMPT_MARKER);
    expect(content).toContain("t1");
  });

  test("keeps the ack reminder out of a prompt that already carries the rules", async () => {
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
    const prompt = (await run(pi, [VIBOARD_RULES]))!;
    expect(prompt.systemPrompt).toEqual([VIBOARD_RULES, VIBE_TOOLSET_NOTE, VIBE_DELEGATE_NOTE, CONTEXT_NOTE]);
    expect(await tail(pi, fake.ctx)).toContain(VIBOARD_ACK_PROMPT_MARKER);
  });
});

describe("ask nudge", () => {
  const USAGE = { input: 10, output: 20, cacheWrite: 0, cacheRead: 0, cost: { total: 0 }, reasoningTokens: 0 };
  const textPart = (text: string) => ({ type: "text", text });
  const STATIC = [VIBOARD_RULES, VIBE_TOOLSET_NOTE, VIBE_DELEGATE_NOTE, CONTEXT_NOTE];

  async function drain(): Promise<void> {
    for (let step = 0; step < 10; step += 1) await Promise.resolve();
  }

  /** One main turn whose single assistant message carries `prose`, then `agent_end`. */
  async function turn(pi: FakePi, fake: FakeCtx, prose: string, boardCall?: boolean): Promise<void> {
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    if (boardCall !== undefined) {
      pi.handlers.get("tool_execution_end")!(
        { toolName: "viboard_open", toolCallId: "call", result: {}, isError: !boardCall },
        fake.ctx,
      );
    }
    await pi.handlers.get("message_end")!(
      { message: { role: "assistant", content: [textPart(prose)], usage: USAGE, stopReason: "stop" } },
      fake.ctx,
    );
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    await drain();
  }

  const prompt = (pi: FakePi, ctx: ExtensionContext, systemPrompt: string[] = []) =>
    pi.handlers.get("before_agent_start")!({ ...startEvent, systemPrompt }, ctx) as Promise<{ systemPrompt: string[] }>;
  const tail = async (pi: FakePi, ctx: ExtensionContext) => {
    const result = (await pi.handlers.get("context")!({ type: "context", messages: [] }, ctx)) as
      | { messages: Array<{ content?: unknown }> }
      | undefined;
    return (result?.messages.at(-1)?.content as string | undefined) ?? "";
  };

  test("a prose question without a board call rides the next turn once", async () => {
    const { pi, fake } = setup();
    await turn(pi, fake, "Should I take option A?");
    expect(await prompt(pi, fake.ctx, ["base"])).toEqual({ systemPrompt: ["base", ...STATIC] });
    expect(VIBOARD_AWAIT_NOTE).toContain(VIBOARD_AWAIT_NOTE_MARKER);
    expect(VIBOARD_AWAIT_NOTE).toContain("do not wait in prose");
    expect(await tail(pi, fake.ctx)).toContain(VIBOARD_AWAIT_NOTE_MARKER);
    // One shot: the next turn carries no await note.
    expect(await prompt(pi, fake.ctx)).toEqual({ systemPrompt: STATIC });
    expect(await tail(pi, fake.ctx)).not.toContain(VIBOARD_AWAIT_NOTE_MARKER);
  });

  test("a successful board call in the turn suppresses the note", async () => {
    const { pi, fake } = setup();
    await turn(pi, fake, "Should I take option A?", true);
    expect(await prompt(pi, fake.ctx)).toEqual({ systemPrompt: STATIC });
    expect(await tail(pi, fake.ctx)).not.toContain(VIBOARD_AWAIT_NOTE_MARKER);
  });

  test("a failed board call still leaves the question in prose", async () => {
    const { pi, fake } = setup();
    await turn(pi, fake, "Should I take option A?", false);
    expect(await prompt(pi, fake.ctx)).toEqual({ systemPrompt: STATIC });
    expect(await tail(pi, fake.ctx)).toContain(VIBOARD_AWAIT_NOTE_MARKER);
  });

  test("plain prose earns no note", async () => {
    const { pi, fake } = setup();
    await turn(pi, fake, "Fixed the parser and ran the suite.");
    expect(await prompt(pi, fake.ctx)).toEqual({ systemPrompt: STATIC });
    expect(await tail(pi, fake.ctx)).not.toContain(VIBOARD_AWAIT_NOTE_MARKER);
  });

  test("awaitNudge false consumes the turn without firing", async () => {
    const { pi, fake } = setup({ settings: async () => ({ awaitNudge: false }) });
    await turn(pi, fake, "Should I take option A?");
    expect(await prompt(pi, fake.ctx)).toEqual({ systemPrompt: STATIC });
    expect(await tail(pi, fake.ctx)).not.toContain(VIBOARD_AWAIT_NOTE_MARKER);
    expect(await prompt(pi, fake.ctx)).toEqual({ systemPrompt: STATIC });
  });

  test("subagent turns never fire", async () => {
    const { pi, fake } = setup();
    const sub = fakeCtx(pi, { kind: "sub" });
    await turn(pi, sub, "Should I take option A?");
    expect(await prompt(pi, fake.ctx)).toEqual({ systemPrompt: STATIC });
    expect(await tail(pi, fake.ctx)).not.toContain(VIBOARD_AWAIT_NOTE_MARKER);
  });
});

describe("judge gate", () => {
  const USAGE = { input: 10, output: 20, cacheWrite: 0, cacheRead: 0, cost: { total: 0 }, reasoningTokens: 0 };
  const textPart = (text: string) => ({ type: "text", text });
  const STATIC = { systemPrompt: [VIBOARD_RULES, VIBE_TOOLSET_NOTE, VIBE_DELEGATE_NOTE, CONTEXT_NOTE] };

  async function drain(): Promise<void> {
    for (let step = 0; step < 10; step += 1) await Promise.resolve();
  }

  async function turn(pi: FakePi, fake: FakeCtx, prose: string): Promise<void> {
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("message_end")!(
      { message: { role: "assistant", content: [textPart(prose)], usage: USAGE, stopReason: "stop" } },
      fake.ctx,
    );
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    await drain();
  }

  function deferred<T>() {
    return Promise.withResolvers<T>();
  }

  const prompt = (pi: FakePi, ctx: ExtensionContext, systemPrompt: string[] = []) =>
    pi.handlers.get("before_agent_start")!({ ...startEvent, systemPrompt }, ctx) as Promise<{ systemPrompt: string[] }>;
  const noteInTail = async (pi: FakePi, ctx: ExtensionContext) => {
    const result = (await pi.handlers.get("context")!({ type: "context", messages: [] }, ctx)) as
      | { messages: Array<{ content?: unknown }> }
      | undefined;
    return ((result?.messages.at(-1)?.content as string | undefined) ?? "").includes(VIBOARD_AWAIT_NOTE_MARKER);
  };

  test("a score at the threshold fires the note on a turn that did not ask", async () => {
    const gate = deferred<number | undefined>();
    const { pi, fake } = setup({ awaitJudge: async () => gate.promise });
    await turn(pi, fake, "Fixed the parser.");
    gate.resolve(70);
    await drain();
    expect(await prompt(pi, fake.ctx)).toEqual(STATIC);
    expect(await noteInTail(pi, fake.ctx)).toBe(true);
  });

  test("a score below the threshold stays quiet on a turn that asked", async () => {
    const gate = deferred<number | undefined>();
    const { pi, fake } = setup({ awaitJudge: async () => gate.promise });
    await turn(pi, fake, "Should I take option A?");
    gate.resolve(69);
    await drain();
    expect(await prompt(pi, fake.ctx)).toEqual(STATIC);
    expect(await noteInTail(pi, fake.ctx)).toBe(false);
  });

  test("no judge role falls back to the heuristic", async () => {
    const seen: string[] = [];
    const { pi, fake } = setup({
      awaitJudge: async (_ctx, prose) => {
        seen.push(prose);
        return undefined;
      },
    });
    await turn(pi, fake, "Should I take option A?");
    await drain();
    expect(await prompt(pi, fake.ctx)).toEqual(STATIC);
    expect(await noteInTail(pi, fake.ctx)).toBe(true);
    expect(seen).toEqual(["Should I take option A?"]);
  });

  test("a judge failure falls back to the heuristic and warns once per streak", async () => {
    const { pi, fake } = setup({
      awaitJudge: async () => {
        throw new Error("judge down");
      },
    });
    await turn(pi, fake, "Should I take option A?");
    expect(await prompt(pi, fake.ctx)).toEqual(STATIC);
    expect(await noteInTail(pi, fake.ctx)).toBe(true);
    expect(pi.logger.warn.filter(line => line.includes("could not score"))).toHaveLength(1);
    await turn(pi, fake, "Should I take option B?");
    expect(await prompt(pi, fake.ctx)).toEqual(STATIC);
    expect(await noteInTail(pi, fake.ctx)).toBe(true);
    expect(pi.logger.warn.filter(line => line.includes("could not score"))).toHaveLength(1);
  });

  test("awaitNudge false never calls the judge", async () => {
    let calls = 0;
    const { pi, fake } = setup({
      settings: async () => ({ awaitNudge: false }),
      awaitJudge: async () => {
        calls += 1;
        return 100;
      },
    });
    await turn(pi, fake, "Should I take option A?");
    await drain();
    expect(calls).toBe(0);
    expect(await prompt(pi, fake.ctx)).toEqual(STATIC);
    expect(await noteInTail(pi, fake.ctx)).toBe(false);
  });

  test("a score that lands after the next prompt cannot fire", async () => {
    const gate = deferred<number | undefined>();
    const { pi, fake } = setup({ awaitJudge: async () => gate.promise });
    await turn(pi, fake, "Fixed the parser.");
    // The operator's reply becomes the next prompt before the judge answers: the heuristic decides.
    expect(await prompt(pi, fake.ctx)).toEqual(STATIC);
    expect(await noteInTail(pi, fake.ctx)).toBe(false);
    gate.resolve(100);
    await drain();
    expect(await prompt(pi, fake.ctx)).toEqual(STATIC);
    expect(await noteInTail(pi, fake.ctx)).toBe(false);
  });
});

describe("decision rows", () => {
  const USAGE = { input: 10, output: 20, cacheWrite: 0, cacheRead: 0, cost: { total: 0 }, reasoningTokens: 0 };
  const textPart = (text: string) => ({ type: "text", text });

  async function drain(): Promise<void> {
    for (let step = 0; step < 20; step += 1) await Promise.resolve();
  }

  async function turn(pi: FakePi, fake: FakeCtx, prose: string, boardTool = false): Promise<void> {
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    if (boardTool) {
      pi.handlers.get("tool_execution_end")!(
        { toolName: "viboard_open", toolCallId: "call", result: {}, isError: false },
        fake.ctx,
      );
    }
    await pi.handlers.get("message_end")!(
      { message: { role: "assistant", content: [textPart(prose)], usage: USAGE, stopReason: "stop" } },
      fake.ctx,
    );
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    await drain();
  }

  function oversight(deps: BoardViewDeps): Thread {
    const thread = [...deps.board().threads.values()].find(item => item.kind === "oversight");
    if (thread === undefined) throw new Error("no oversight thread");
    return thread;
  }

  test("an at-or-above-threshold non-board await score records a row and the await note", async () => {
    for (const score of [55, 70]) {
      const { pi, fake, deps, close } = await openBoard({
        awaitJudge: async () => score,
        settings: async () => ({ awaitJudgeThreshold: 55 }),
      });
      try {
        await turn(pi, fake, "Fixed the parser.");
        const general = oversight(deps);
        const text = `Does this reply stop for Operator input (55%)? Yes (${score}%)`;
        expect(general.messages.at(-1)).toMatchObject({ author: "decision", call: "await", text });
        expect(decisionEvents(pi)).toEqual([
          expect.objectContaining({ kind: "decision", id: general.id, call: "await", text }),
        ]);
        // The await nudge fires, the row is never delivered, and it leaves the waiting side alone.
        await pi.handlers.get("before_agent_start")!({ ...startEvent, systemPrompt: [] }, fake.ctx);
        const result = (await pi.handlers.get("context")!({ type: "context", messages: [] }, fake.ctx)) as
          | { messages: Array<{ content?: unknown }> }
          | undefined;
        expect((result?.messages.at(-1)?.content as string | undefined) ?? "").toContain(VIBOARD_AWAIT_NOTE_MARKER);
        expect(pi.sent).toHaveLength(0);
        expect(lastReplyMessage(general).author).not.toBe("decision");
        expect(awaitingOperator(general)).toBe(false);
      } finally {
        await close();
      }
    }
  });

  test("a below-threshold non-board await score records a row without the await note", async () => {
    const { pi, fake, deps, close } = await openBoard({
      awaitJudge: async () => 54,
      settings: async () => ({ awaitJudgeThreshold: 55 }),
    });
    try {
      // A prose question would trip the heuristic fallback, so silence pins the score comparison.
      await turn(pi, fake, "Should I take option A?");
      const general = oversight(deps);
      const text = "Does this reply stop for Operator input (55%)? No (54%)";
      expect(general.messages.at(-1)).toMatchObject({ author: "decision", call: "await", text });
      expect(decisionEvents(pi)).toEqual([
        expect.objectContaining({ kind: "decision", id: general.id, call: "await", text }),
      ]);
      await pi.handlers.get("before_agent_start")!({ ...startEvent, systemPrompt: [] }, fake.ctx);
      const result = (await pi.handlers.get("context")!({ type: "context", messages: [] }, fake.ctx)) as
        | { messages: Array<{ content?: unknown }> }
        | undefined;
      expect((result?.messages.at(-1)?.content as string | undefined) ?? "").not.toContain(VIBOARD_AWAIT_NOTE_MARKER);
    } finally {
      await close();
    }
  });

  test("a board-using turn, an undefined or failed vote, and a late score record nothing", async () => {
    const used = await openBoard({ awaitJudge: async () => 80 });
    try {
      await turn(used.pi, used.fake, "Fixed the parser.", true);
      expect(decisionEvents(used.pi)).toHaveLength(0);
      expect(oversight(used.deps).messages.some(message => message.author === "decision")).toBe(false);
    } finally {
      await used.close();
    }
    for (const awaitJudge of [
      async () => undefined,
      async () => {
        throw new Error("judge down");
      },
    ]) {
      const open = await openBoard({ awaitJudge });
      try {
        await turn(open.pi, open.fake, "Fixed the parser.");
        expect(decisionEvents(open.pi)).toHaveLength(0);
      } finally {
        await open.close();
      }
    }
    const gate = Promise.withResolvers<number | undefined>();
    const late = await openBoard({ awaitJudge: async () => gate.promise });
    try {
      await late.pi.handlers.get("agent_start")!({}, late.fake.ctx);
      await late.pi.handlers.get("message_end")!(
        { message: { role: "assistant", content: [textPart("Fixed the parser.")], usage: USAGE, stopReason: "stop" } },
        late.fake.ctx,
      );
      await late.pi.handlers.get("agent_end")!({}, late.fake.ctx);
      await late.pi.handlers.get("before_agent_start")!({ ...startEvent, systemPrompt: [] }, late.fake.ctx);
      gate.resolve(100);
      await drain();
      expect(decisionEvents(late.pi)).toHaveLength(0);
      expect(oversight(late.deps).messages.some(message => message.author === "decision")).toBe(false);
    } finally {
      await late.close();
    }
  });
});

describe("telegraphic nudge", () => {
  const telegraphicBody = (count = 380, prefix = "Step"): string =>
    Array.from(
      { length: count },
      (_, index) => `${prefix} ${index}: src/p${index}.ts:${index + 1} -> src/q${index}.ts:${index + 2} -> done`,
    ).join("\n");

  async function drain(): Promise<void> {
    for (let step = 0; step < 20; step += 1) await Promise.resolve();
  }

  async function tail(pi: FakePi, ctx: ExtensionContext): Promise<string> {
    const result = (await pi.handlers.get("context")!({ type: "context", messages: [] }, ctx)) as
      | { messages: Array<{ content?: unknown }> }
      | undefined;
    return (result?.messages.at(-1)?.content as string | undefined) ?? "";
  }

  async function startTurn(pi: FakePi, ctx: ExtensionContext): Promise<void> {
    await pi.handlers.get("before_agent_start")!({ ...startEvent, systemPrompt: [] }, ctx);
    await drain();
  }

  test("a near-cap post keeps its text and result and delivers one tail note", async () => {
    let calls = 0;
    const { pi, fake, tool } = setup({ telegraphicJudge: async () => {
      calls += 1;
      return judgeVote(true, 82);
    } });
    const body = telegraphicBody();
    expect(body.length).toBeGreaterThanOrEqual(17_000);
    const result = await tool.execute(
      "1",
      { action: "open", title: "Compressed notes", text: body },
      undefined,
      undefined,
      fake.ctx,
    );
    await drain();
    expect(result.details).toMatchObject({ action: "open", id: "t1" });
    expect(result.details.error).toBeUndefined();
    expect(stored(pi, 0).text).toBe(body);
    expect(calls).toBe(1);
    expect(decisionEvents(pi)).toEqual([
      expect.objectContaining({
        kind: "decision",
        id: "t1",
        call: "telegraphic",
        text: "Does this message read as compressed notes (60%)? Yes (82%)",
      }),
    ]);
    const first = await tail(pi, fake.ctx);
    expect(first).toContain(VIBOARD_TELEGRAPHIC_NOTE_MARKER);
    expect(first).toContain("thread t1");
    expect(await tail(pi, fake.ctx)).not.toContain(VIBOARD_TELEGRAPHIC_NOTE_MARKER);
  });

  test("a false or undefined judge vote produces no note", async () => {
    for (const vote of [judgeVote(false, 38), undefined] as const) {
      const { pi, fake, tool } = setup({ telegraphicJudge: async () => vote });
      const body = telegraphicBody();
      await tool.execute("1", { action: "open", title: "Compressed notes", text: body }, undefined, undefined, fake.ctx);
      await drain();
      expect(await tail(pi, fake.ctx)).not.toContain(VIBOARD_TELEGRAPHIC_NOTE_MARKER);
      if (vote !== undefined) {
        expect(decisionEvents(pi)).toEqual([
          expect.objectContaining({
            id: "t1",
            call: "telegraphic",
            text: "Does this message read as compressed notes (60%)? No (38%)",
          }),
        ]);
      } else {
        expect(decisionEvents(pi)).toHaveLength(0);
      }
    }
  });

  test("judge failures warn once per streak and recover after a success", async () => {
    let calls = 0;
    const { pi, fake, tool } = setup({
      telegraphicJudge: async () => {
        calls += 1;
        if (calls === 3) return judgeVote(true);
        throw new Error("telegraphic judge down");
      },
    });
    const warnings = () => pi.logger.warn.filter(line => line.includes("telegraphic judge failed"));
    await tool.execute("1", { action: "open", title: "One", text: telegraphicBody(380, "Step") }, undefined, undefined, fake.ctx);
    await drain();
    await tool.execute("2", { action: "open", title: "Two", text: telegraphicBody(380, "Move") }, undefined, undefined, fake.ctx);
    await drain();
    expect(warnings()).toHaveLength(1);
    await tool.execute("3", { action: "open", title: "Three", text: telegraphicBody(380, "Jump") }, undefined, undefined, fake.ctx);
    await drain();
    expect(warnings()).toHaveLength(1);
    expect(decisionEvents(pi)).toEqual([
      expect.objectContaining({
        id: "t3",
        call: "telegraphic",
        text: "Does this message read as compressed notes (60%)? Yes (80%)",
      }),
    ]);
    expect(await tail(pi, fake.ctx)).toContain(VIBOARD_TELEGRAPHIC_NOTE_MARKER);
    await startTurn(pi, fake.ctx);
    await tool.execute("4", { action: "open", title: "Four", text: telegraphicBody(380, "Hop") }, undefined, undefined, fake.ctx);
    await drain();
    expect(warnings()).toHaveLength(2);
    expect(decisionEvents(pi)).toHaveLength(1);
  });

  test("telegraphicNudge false never calls the judge", async () => {
    let calls = 0;
    const { pi, fake, tool } = setup({
      settings: async () => ({ telegraphicNudge: false }),
      telegraphicJudge: async () => {
        calls += 1;
        return judgeVote(true);
      },
    });
    await tool.execute("1", { action: "open", title: "Compressed notes", text: telegraphicBody() }, undefined, undefined, fake.ctx);
    await drain();
    expect(calls).toBe(0);
    expect(await tail(pi, fake.ctx)).not.toContain(VIBOARD_TELEGRAPHIC_NOTE_MARKER);
  });

  test("a telegraphic plan is judged without changing the proposed body", async () => {
    const dir = await mkdtemp(join(tmpdir(), "viboard-telegraphic-plan-"));
    try {
      await mkdir(join(dir, "local"), { recursive: true });
      const body = telegraphicBody(280);
      expect(body.length).toBeGreaterThanOrEqual(13_600);
      await writeFile(join(dir, "local", "Auth-refresh-plan.md"), body);
      let calls = 0;
      const { pi, fake, tool } = setup({
        artifactsDir: dir,
        planJudge: async () => judgeVote(false, 38),
        telegraphicJudge: async () => {
          calls += 1;
          return judgeVote(true);
        },
      });
      await tool.execute("1", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
      const result = await tool.execute("2", { action: "propose", thread: "t1" }, undefined, undefined, fake.ctx);
      await drain();
      expect(result.details).toMatchObject({ action: "propose", id: "t1" });
      expect(result.details.error).toBeUndefined();
      expect(result.content[0]!.text).toContain("is in review");
      expect(calls).toBe(1);
      expect(stored(pi, 1)).toMatchObject({
        kind: "decision",
        id: "t1",
        call: "plan-split",
        text: "Should this plan be split into child plans (60%)? No (38%)",
      });
      expect(stored(pi, 2)).toMatchObject({ kind: "propose", id: "t1", path: PLAN_PATH });
      expect(stored(pi, 2).text?.endsWith(body)).toBe(true);
      expect(decisionEvents(pi).map(event => event.call)).toEqual(["plan-split", "telegraphic"]);
      expect(await tail(pi, fake.ctx)).toContain(VIBOARD_TELEGRAPHIC_NOTE_MARKER);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("the same body posted twice is judged only once", async () => {
    let calls = 0;
    const { pi, fake, tool } = setup({ telegraphicJudge: async () => {
      calls += 1;
      return judgeVote(true);
    } });
    const body = telegraphicBody();
    await tool.execute("1", { action: "open", title: "Compressed notes", text: "opening" }, undefined, undefined, fake.ctx);
    await tool.execute("2", { action: "post", thread: "t1", text: body }, undefined, undefined, fake.ctx);
    await drain();
    await tool.execute("3", { action: "post", thread: "t1", text: body }, undefined, undefined, fake.ctx);
    await drain();
    expect(calls).toBe(1);
    expect(await tail(pi, fake.ctx)).toContain(VIBOARD_TELEGRAPHIC_NOTE_MARKER);
  });

  test("two telegraphic bodies in one turn produce only one note", async () => {
    let calls = 0;
    const { pi, fake, tool } = setup({ telegraphicJudge: async () => {
      calls += 1;
      return judgeVote(true);
    } });
    await startTurn(pi, fake.ctx);
    await tool.execute("1", { action: "open", title: "One", text: telegraphicBody(380, "Step") }, undefined, undefined, fake.ctx);
    await tool.execute("2", { action: "open", title: "Two", text: telegraphicBody(380, "Move") }, undefined, undefined, fake.ctx);
    await drain();
    expect(calls).toBe(1);
    expect(decisionEvents(pi)).toHaveLength(1);
    const content = await tail(pi, fake.ctx);
    expect(content.split(VIBOARD_TELEGRAPHIC_NOTE_MARKER)).toHaveLength(2);
  });

  test("a failed decision append warns once and leaves the board and note untouched", async () => {
    const gate = Promise.withResolvers<JudgeVote | undefined>();
    const entered = Promise.withResolvers<void>();
    const { pi, fake, tool } = setup({
      telegraphicJudge: async () => {
        entered.resolve();
        return gate.promise;
      },
    });
    await tool.execute("1", { action: "open", title: "Compressed notes", text: "opening" }, undefined, undefined, fake.ctx);
    const posting = tool.execute(
      "2",
      { action: "post", thread: "t1", text: telegraphicBody() },
      undefined,
      undefined,
      fake.ctx,
    );
    await entered.promise;
    await posting;
    pi.appendError = new Error("disk full");
    gate.resolve(judgeVote(true));
    await drain();
    expect(pi.logger.warn.filter(line => line.includes("could not record a Decision row"))).toHaveLength(1);
    expect(decisionEvents(pi)).toHaveLength(0);
    expect(await tail(pi, fake.ctx)).toContain(VIBOARD_TELEGRAPHIC_NOTE_MARKER);
    const read = await tool.execute("3", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(read.content[0]!.text).not.toContain("Decision:");
  });

  test("a thread closed before the judge answers records the Decision row in General", async () => {
    const gate = Promise.withResolvers<JudgeVote | undefined>();
    const entered = Promise.withResolvers<void>();
    const { pi, fake, tool, deps, close } = await openBoard({
      telegraphicJudge: async () => {
        entered.resolve();
        return gate.promise;
      },
    });
    try {
      const opened = await tool.execute(
        "1",
        { action: "open", title: "Compressed notes", text: "opening" },
        undefined,
        undefined,
        fake.ctx,
      );
      const id = opened.details.id!;
      const posting = tool.execute(
        "2",
        { action: "post", thread: id, text: telegraphicBody() },
        undefined,
        undefined,
        fake.ctx,
      );
      await entered.promise;
      await posting;
      const closeEvent = buildCloseEvent(id, Date.now());
      pi.entries.push({ customType: EVENT_TYPE, data: closeEvent });
      applyEvent(deps.board(), closeEvent);
      gate.resolve(judgeVote(false, 38));
      await drain();
      const general = [...deps.board().threads.values()].find(thread => thread.kind === "oversight")!;
      expect(general.messages.at(-1)).toMatchObject({
        author: "decision",
        call: "telegraphic",
        text: "Does this message read as compressed notes (60%)? No (38%)",
      });
      expect(deps.board().threads.get(id)!.messages.some(message => message.author === "decision")).toBe(false);
      expect(decisionEvents(pi)).toEqual([
        expect.objectContaining({
          id: general.id,
          call: "telegraphic",
          text: "Does this message read as compressed notes (60%)? No (38%)",
        }),
      ]);
    } finally {
      await close();
    }
  });

  test("the session cap admits three threads and withholds the fourth", async () => {
    let calls = 0;
    const { pi, fake, tool } = setup({ telegraphicJudge: async () => {
      calls += 1;
      return judgeVote(true);
    } });
    const prefixes = ["Step", "Move", "Jump", "Hop"];
    for (let index = 0; index < prefixes.length; index += 1) {
      await startTurn(pi, fake.ctx);
      await tool.execute(
        String(index + 1),
        { action: "open", title: `Thread ${index + 1}`, text: telegraphicBody(380, prefixes[index]!) },
        undefined,
        undefined,
        fake.ctx,
      );
      await drain();
      const content = await tail(pi, fake.ctx);
      if (index < 3) expect(content).toContain(VIBOARD_TELEGRAPHIC_NOTE_MARKER);
      else expect(content).not.toContain(VIBOARD_TELEGRAPHIC_NOTE_MARKER);
    }
    expect(calls).toBe(3);
  });

  test("reload and shutdown clear the guard for the same body", async () => {
    let calls = 0;
    const { pi, fake, tool } = setup({ telegraphicJudge: async () => {
      calls += 1;
      return judgeVote(true);
    } });
    const body = telegraphicBody();
    const post = async (id: string) => {
      await tool.execute(id, { action: "open", title: "Compressed notes", text: body }, undefined, undefined, fake.ctx);
      await drain();
    };
    await post("1");
    expect(await tail(pi, fake.ctx)).toContain(VIBOARD_TELEGRAPHIC_NOTE_MARKER);
    await pi.handlers.get("session_switch")!({}, fake.ctx);
    await post("2");
    expect(await tail(pi, fake.ctx)).toContain(VIBOARD_TELEGRAPHIC_NOTE_MARKER);
    await pi.handlers.get("session_shutdown")!({}, fake.ctx);
    await post("3");
    expect(await tail(pi, fake.ctx)).toContain(VIBOARD_TELEGRAPHIC_NOTE_MARKER);
    expect(calls).toBe(3);
  });
});

describe("Oversight prose mirror", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const USAGE = { input: 10, output: 20, cacheWrite: 0, cacheRead: 0, cost: { total: 0 }, reasoningTokens: 0 };
  const textPart = (text: string) => ({ type: "text", text });

  async function drain(): Promise<void> {
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
  }

  async function seedOversight(pi: FakePi, fake: FakeCtx): Promise<void> {
    pi.entries.push({
      customType: EVENT_TYPE,
      data: { v: 1, kind: "create", id: "t1", title: "General", oversight: true, at: 1 },
    });
    await pi.handlers.get("session_start")!({}, fake.ctx);
  }

  /** One turn of main-session assistant messages, each a list of content parts, then `agent_end`. */
  async function proseTurn(pi: FakePi, fake: FakeCtx, messages: unknown[][]): Promise<void> {
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    for (const content of messages) {
      await pi.handlers.get("message_end")!(
        { message: { role: "assistant", content, usage: USAGE, stopReason: "stop" } },
        fake.ctx,
      );
    }
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    await drain();
  }

  test("assistant prose lands in Oversight in message order", async () => {
    const { pi, fake, tool } = setup();
    await seedOversight(pi, fake);
    await proseTurn(pi, fake, [[textPart("First line.")], [textPart("Second line.")]]);

    expect(stored(pi, 2)).toMatchObject({ kind: "post", id: "t1", text: "First line." });
    expect(stored(pi, 3)).toMatchObject({ kind: "post", id: "t1", text: "Second line." });
    expect(typeof stored(pi, 2).at).toBe("number");
    expect(typeof stored(pi, 3).at).toBe("number");

    const read = await tool.execute("1", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
    const body = read.content[0]!.text;
    expect(body).toContain("(open, oversight, 3 messages)");
    expect(body.indexOf("[2] Director: First line.")).toBeLessThan(body.indexOf("[3] Director: Second line."));
  });

  test("prose already posted by a same-turn tool call is skipped", async () => {
    const { pi, fake, tool } = setup();
    await seedOversight(pi, fake);
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "open", id: "t2", title: "Panes", text: "Fix gap", at: 2 } });
    await pi.handlers.get("session_start")!({}, fake.ctx);

    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await tool.execute("1", { action: "post", thread: "t2", text: "Same words" }, undefined, undefined, fake.ctx);
    await pi.handlers.get("message_end")!(
      { message: { role: "assistant", content: [textPart("Same words")], usage: USAGE, stopReason: "stop" } },
      fake.ctx,
    );
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    await drain();

    expect(pi.entries).toHaveLength(4);
    expect(stored(pi, 3)).toMatchObject({ kind: "post", id: "t2", text: "Same words" });
    const read = await tool.execute("2", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(read.content[0]!.text).toContain("(open, oversight, 1 message)");
  });

  test("prose mirrored at message_end is not posted again to Oversight", async () => {
    const { pi, fake, tool } = setup();
    await seedOversight(pi, fake);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("message_end")!(
      { message: { role: "assistant", content: [textPart("Round one.")], usage: USAGE, stopReason: "stop" } },
      fake.ctx,
    );
    expect(stored(pi, 2)).toMatchObject({ kind: "post", id: "t1", text: "Round one." });
    const rows = pi.entries.length;
    const post = await tool.execute("1", { action: "post", thread: "t1", text: "Round one." }, undefined, undefined, fake.ctx);
    expect(pi.entries).toHaveLength(rows);
    expect(post.details).toMatchObject({ action: "post", id: "t1" });
    expect(post.content[0]!.text).toContain("Already recorded in Oversight");
    const read = await tool.execute("2", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
    expect((read.content[0]!.text.match(/Round one\./g) ?? []).length).toBe(1);
  });

  test("the same post to a topic thread still appends there", async () => {
    const { pi, fake, tool } = setup();
    await seedOversight(pi, fake);
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "open", id: "t2", title: "Panes", text: "Fix gap", at: 2 } });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("message_end")!(
      { message: { role: "assistant", content: [textPart("Round one.")], usage: USAGE, stopReason: "stop" } },
      fake.ctx,
    );
    const post = await tool.execute("1", { action: "post", thread: "t2", text: "Round one." }, undefined, undefined, fake.ctx);
    expect(post.details).toMatchObject({ action: "post", id: "t2" });
    const oversight = await tool.execute("2", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
    expect((oversight.content[0]!.text.match(/Round one\./g) ?? []).length).toBe(1);
    const ask = await tool.execute("3", { action: "read", thread: "t2" }, undefined, undefined, fake.ctx);
    expect((ask.content[0]!.text.match(/Round one\./g) ?? []).length).toBe(1);
  });

  test("a post carrying a form always appends, even with mirrored prose text", async () => {
    const { pi, fake, tool } = setup();
    await seedOversight(pi, fake);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("message_end")!(
      { message: { role: "assistant", content: [textPart("Round one.")], usage: USAGE, stopReason: "stop" } },
      fake.ctx,
    );
    const rows = pi.entries.length;
    const form = "<form><input name=when></form>";
    await tool.execute("1", { action: "post", thread: "t1", text: "Round one.", html: form }, undefined, undefined, fake.ctx);
    expect(pi.entries).toHaveLength(rows + 1);
    expect(stored(pi, rows)).toMatchObject({ kind: "post", id: "t1", text: "Round one.", html: form });
    const read = await tool.execute("2", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(read.content[0]!.text).toContain("[3] Director: Round one. [form]");
  });

  test("a post of different text to Oversight still appends", async () => {
    const { pi, fake, tool } = setup();
    await seedOversight(pi, fake);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("message_end")!(
      { message: { role: "assistant", content: [textPart("Round one.")], usage: USAGE, stopReason: "stop" } },
      fake.ctx,
    );
    const rows = pi.entries.length;
    await tool.execute("1", { action: "post", thread: "t1", text: "A different word." }, undefined, undefined, fake.ctx);
    expect(pi.entries).toHaveLength(rows + 1);
    expect(stored(pi, rows)).toMatchObject({ kind: "post", id: "t1", text: "A different word." });
  });

  // The operator-reported pair: one reply posted by the tool, then the turn's final prose. The post
  // now suppresses the mirror, so this case pins the guard; the near-duplicate rule against a
  // same-turn post is no longer reachable and stays pinned by test/state.test.ts.
  const POSTED =
    "Good to hear. The checkout is the live plugin through that symlink, so future fixes land the same way — push, and the next omp start serves the new source. Current state: 0.27.2, gate green at 901 pass / 8204 expects, tree clean, roster empty.";
  const MIRRORED =
    "Good to hear. The checkout is the live plugin through that symlink, so future fixes land the same way — push, and the next omp start serves the new source.\n\nCurrent state: **0.27.2** (`ff2be12`), gate green at 901 pass / 0 fail / 8204 expects, tree clean, worker roster empty.";

  test("a near-identical mirror of a same-turn post is skipped", async () => {
    const { pi, fake, tool } = setup();
    await seedOversight(pi, fake);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await tool.execute("1", { action: "post", thread: "t1", text: POSTED }, undefined, undefined, fake.ctx);
    await pi.handlers.get("message_end")!(
      { message: { role: "assistant", content: [textPart(MIRRORED)], usage: USAGE, stopReason: "stop" } },
      fake.ctx,
    );
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    await drain();

    expect(pi.entries).toHaveLength(3);
    expect(stored(pi, 2)).toMatchObject({ kind: "post", id: "t1", text: POSTED });
    const read = await tool.execute("2", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(read.content[0]!.text).toContain("(open, oversight, 2 messages)");
    expect(read.content[0]!.text).not.toContain("worker roster");
  });

  test("a near-identical post of a mirrored reply is skipped", async () => {
    const { pi, fake, tool } = setup();
    await seedOversight(pi, fake);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("message_end")!(
      { message: { role: "assistant", content: [textPart(MIRRORED)], usage: USAGE, stopReason: "stop" } },
      fake.ctx,
    );
    expect(stored(pi, 2)).toMatchObject({ kind: "post", id: "t1", text: MIRRORED });
    const rows = pi.entries.length;
    const post = await tool.execute("1", { action: "post", thread: "t1", text: POSTED }, undefined, undefined, fake.ctx);
    expect(pi.entries).toHaveLength(rows);
    expect(post.details).toMatchObject({ action: "post", id: "t1" });
    expect(post.content[0]!.text).toContain("Already recorded in Oversight");
    const read = await tool.execute("2", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
    expect((read.content[0]!.text.match(/Good to hear\./g) ?? []).length).toBe(1);
  });

  test("a same-turn follow-up that shares an opening still lands", async () => {
    const { pi, fake } = setup();
    await seedOversight(pi, fake);
    const followUp =
      "Good to hear. Now the next bug is the footer: at 120 columns the right hint run collides with the junction and drops a cell, so the separator moves left of the divider. I will fix the budget helper and add an 85-column case.";
    const otherBody =
      "Good to hear. Now the next bug is the footer: the plan review form's Save decision closes the thread before the ack lands, so a resumed session shows the card closed with no record of the decision. I will move the ack ahead of the close.";
    await proseTurn(pi, fake, [[textPart(followUp)], [textPart(otherBody)]]);

    expect(pi.entries).toHaveLength(4);
    expect(stored(pi, 2)).toMatchObject({ kind: "post", id: "t1", text: followUp });
    expect(stored(pi, 3)).toMatchObject({ kind: "post", id: "t1", text: otherBody });
  });

  test("a near-identical post to another thread still appends there", async () => {
    const { pi, fake, tool } = setup();
    await seedOversight(pi, fake);
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "open", id: "t2", title: "Panes", text: "Fix gap", at: 2 } });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await tool.execute("1", { action: "post", thread: "t2", text: POSTED }, undefined, undefined, fake.ctx);
    await pi.handlers.get("message_end")!(
      { message: { role: "assistant", content: [textPart(MIRRORED)], usage: USAGE, stopReason: "stop" } },
      fake.ctx,
    );
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    await drain();

    expect(pi.entries).toHaveLength(5);
    expect(stored(pi, 3)).toMatchObject({ kind: "post", id: "t2", text: POSTED });
    expect(stored(pi, 4)).toMatchObject({ kind: "post", id: "t1", text: MIRRORED });
  });

  test("a short near pair is left alone; only the exact rule collapses it", async () => {
    const { pi, fake } = setup();
    await seedOversight(pi, fake);
    await proseTurn(pi, fake, [[textPart("ok")], [textPart("**ok**")], [textPart("ok")]]);

    expect(pi.entries).toHaveLength(4);
    expect(stored(pi, 2)).toMatchObject({ kind: "post", id: "t1", text: "ok" });
    expect(stored(pi, 3)).toMatchObject({ kind: "post", id: "t1", text: "**ok**" });
  });

  test("a form post of a near-mirrored body still appends", async () => {
    const { pi, fake, tool } = setup();
    await seedOversight(pi, fake);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("message_end")!(
      { message: { role: "assistant", content: [textPart(MIRRORED)], usage: USAGE, stopReason: "stop" } },
      fake.ctx,
    );
    const rows = pi.entries.length;
    const form = "<form><input name=when></form>";
    await tool.execute("1", { action: "post", thread: "t1", text: POSTED, html: form }, undefined, undefined, fake.ctx);
    expect(pi.entries).toHaveLength(rows + 1);
    expect(stored(pi, rows)).toMatchObject({ kind: "post", id: "t1", text: POSTED, html: form });
  });

  test("a tool-only or empty-prose turn appends nothing", async () => {
    const { pi, fake } = setup();
    await seedOversight(pi, fake);
    await proseTurn(pi, fake, [
      [{ type: "thinking", thinking: "pondering" }, { type: "toolCall", name: "read" }],
      [textPart("   \n ")],
    ]);
    expect(pi.entries).toHaveLength(2);

    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    await drain();
    expect(pi.entries).toHaveLength(2);
  });

  test("no open Oversight thread appends nothing", async () => {
    const { pi, fake } = setup();
    await proseTurn(pi, fake, [[textPart("Standalone.")]]);
    expect(pi.entries).toHaveLength(0);
    expect(pi.logger.warn).toEqual([]);
  });

  test("mirrored rows arm no deadline after agent_end", async () => {
    const { pi, fake } = setup({ settings: async () => ({ successiveReplyDeadlineMode: "nudge" }) });
    await seedOversight(pi, fake);
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "reply", id: "t1", text: "Status?", at: Date.now() } });
    await pi.handlers.get("session_start")!({}, fake.ctx);

    await proseTurn(pi, fake, [[textPart("All done.")]]);
    expect(fake.timers.size).toBe(0);
    vi.advanceTimersByTime(600_000 + 1_000);
    await drain();
    expect(pi.sent.filter(entry => entry.text.includes(VIBE_DEADLINE_MARKER))).toHaveLength(0);
  });

  test("a subagent agent_end appends nothing", async () => {
    const { pi, fake } = setup();
    await seedOversight(pi, fake);
    const sub = fakeCtx(pi, { kind: "sub" });
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("message_end")!(
      { message: { role: "assistant", content: [textPart("Main prose.")], usage: USAGE, stopReason: "stop" } },
      sub.ctx,
    );
    await pi.handlers.get("agent_end")!({}, sub.ctx);
    await drain();
    expect(pi.entries).toHaveLength(2);
  });

  test("mid-turn prose reaches Oversight before agent_end, and the backstop adds no second row", async () => {
    const { pi, fake, tool } = setup();
    await seedOversight(pi, fake);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("message_end")!(
      { message: { role: "assistant", content: [textPart("Halfway report.")], usage: USAGE, stopReason: "stop" } },
      fake.ctx,
    );

    expect(stored(pi, 2)).toMatchObject({ kind: "post", id: "t1", text: "Halfway report." });
    const midTurn = await tool.execute("1", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(midTurn.content[0]!.text).toContain("Halfway report.");

    await pi.handlers.get("agent_end")!({}, fake.ctx);
    await drain();
    expect(pi.entries).toHaveLength(3);
    const after = await tool.execute("2", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
    expect((after.content[0]!.text.match(/Halfway report\./g) ?? []).length).toBe(1);
  });

  test("the open board holds the row mid-turn, before agent_end", async () => {
    const { pi, fake, deps, close } = await openBoard();
    const oversight = [...deps.board().threads.values()].find(thread => thread.kind === "oversight")!;
    const renders = fake.renders;
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("message_end")!(
      { message: { role: "assistant", content: [textPart("Halfway report.")], usage: USAGE, stopReason: "stop" } },
      fake.ctx,
    );
    await drain();

    expect(fake.renders).toBeGreaterThan(renders);
    const row = deps.board().threads.get(oversight.id)?.messages.at(-1);
    expect(row).toMatchObject({ author: "director", text: "Halfway report." });
    await close();
  });

  test("a missed agent_end loses nothing when the next run starts", async () => {
    const { pi, fake, tool } = setup();
    await seedOversight(pi, fake);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("message_end")!(
      { message: { role: "assistant", content: [textPart("Words from the missed run.")], usage: USAGE, stopReason: "stop" } },
      fake.ctx,
    );
    // The host drops that run's `agent_end`; the operator's next prompt starts a fresh run.
    await proseTurn(pi, fake, [[textPart("Words from the next run.")]]);

    const body = (await tool.execute("1", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx)).content[0]!.text;
    expect(body).toContain("Words from the missed run.");
    expect(body).toContain("Words from the next run.");
  });

  test("an identical paragraph repeated in one turn collapses to one row", async () => {
    const { pi, fake } = setup();
    await seedOversight(pi, fake);
    await proseTurn(pi, fake, [[textPart("Same words.")], [textPart("Same words.")]]);
    expect(pi.entries).toHaveLength(3);
    expect(stored(pi, 2)).toMatchObject({ kind: "post", id: "t1", text: "Same words." });
  });

  test("prose after an Oversight post is not mirrored", async () => {
    const { pi, fake, tool } = setup();
    await seedOversight(pi, fake);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await tool.execute("1", { action: "post", thread: "t1", text: "Posted first." }, undefined, undefined, fake.ctx);
    await pi.handlers.get("message_end")!(
      { message: { role: "assistant", content: [textPart("A different closing line.")], usage: USAGE, stopReason: "stop" } },
      fake.ctx,
    );
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    await drain();

    expect(pi.entries).toHaveLength(3);
    const read = await tool.execute("2", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(read.content[0]!.text).toContain("(open, oversight, 2 messages)");
    expect(read.content[0]!.text).not.toContain("A different closing line.");
  });

  test("a post to a non-Oversight thread still mirrors", async () => {
    const { pi, fake, tool } = setup();
    await seedOversight(pi, fake);
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "open", id: "t2", title: "Panes", text: "Fix gap", at: 2 } });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await tool.execute("1", { action: "post", thread: "t2", text: "Topic row." }, undefined, undefined, fake.ctx);
    await pi.handlers.get("message_end")!(
      { message: { role: "assistant", content: [textPart("Prose for General.")], usage: USAGE, stopReason: "stop" } },
      fake.ctx,
    );
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    await drain();

    expect(stored(pi, 3)).toMatchObject({ kind: "post", id: "t2", text: "Topic row." });
    expect(stored(pi, 4)).toMatchObject({ kind: "post", id: "t1", text: "Prose for General." });
  });

  test("the flag resets on the next turn", async () => {
    const { pi, fake, tool } = setup();
    await seedOversight(pi, fake);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await tool.execute("1", { action: "post", thread: "t1", text: "First turn." }, undefined, undefined, fake.ctx);
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    await drain();

    await proseTurn(pi, fake, [[textPart("Second turn prose.")]]);

    const read = await tool.execute("2", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(read.content[0]!.text).toContain("First turn.");
    expect(read.content[0]!.text).toContain("Second turn prose.");
  });

  test("the agent_end backstop respects the flag", async () => {
    const { pi, fake, tool } = setup();
    await seedOversight(pi, fake);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await tool.execute("1", { action: "post", thread: "t1", text: "Only row." }, undefined, undefined, fake.ctx);
    await pi.handlers.get("message_end")!(
      { message: { role: "assistant", content: [textPart("Suppressed prose.")], usage: USAGE, stopReason: "stop" } },
      fake.ctx,
    );
    const rows = pi.entries.length;
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    await drain();

    expect(pi.entries).toHaveLength(rows);
    expect(stored(pi, 2)).toMatchObject({ kind: "post", id: "t1", text: "Only row." });
  });

  test("a form post also suppresses the turn's prose", async () => {
    const { pi, fake, tool } = setup();
    await seedOversight(pi, fake);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    const form = "<form><input name=when></form>";
    await tool.execute("1", { action: "post", thread: "t1", text: "", html: form }, undefined, undefined, fake.ctx);
    await pi.handlers.get("message_end")!(
      { message: { role: "assistant", content: [textPart("Prose after the form.")], usage: USAGE, stopReason: "stop" } },
      fake.ctx,
    );
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    await drain();

    expect(pi.entries).toHaveLength(3);
    expect(stored(pi, 2)).toMatchObject({ kind: "post", id: "t1", html: form });
    const read = await tool.execute("2", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(read.content[0]!.text).not.toContain("Prose after the form.");
  });

  test("a failed request mirrors one Error row that never speaks for the director", async () => {
    const { pi, fake, tool } = setup();
    await seedOversight(pi, fake);
    await proseTurn(pi, fake, [[textPart("Round one.")]]);
    const rows = pi.entries.length;
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("message_end")!(
      {
        message: {
          role: "assistant",
          content: [],
          usage: USAGE,
          stopReason: "error",
          errorMessage: "429 rate limit from provider",
        },
      },
      fake.ctx,
    );
    await drain();

    expect(pi.entries).toHaveLength(rows + 1);
    expect(stored(pi, rows)).toMatchObject({
      kind: "post",
      id: "t1",
      text: "429 rate limit from provider",
      label: "Error",
      notice: "error",
    });
    const thread = rebuildBoard(fake.ctx.sessionManager.getBranch()).threads.get("t1")!;
    expect(lastReplyMessage(thread).text).toBe("Round one.");
    const read = await tool.execute("1", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(read.content[0]!.text).toContain("Notice: 429 rate limit from provider");
  });

  test("a recovered or superseded retry mirrors nothing", async () => {
    const { pi, fake } = setup();
    await seedOversight(pi, fake);
    const rows = pi.entries.length;
    for (const status of ["recovered", "superseded"] as const) {
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await pi.handlers.get("message_end")!(
        {
          message: {
            role: "assistant",
            content: [],
            usage: USAGE,
            stopReason: "error",
            errorMessage: "503 from provider",
            retryRecovery: { status, note: "retried", recovery: "retry" },
          },
        },
        fake.ctx,
      );
      await drain();
    }
    expect(pi.entries).toHaveLength(rows);
  });

  test("a failed reply that made a tool call still mirrors one row", async () => {
    const { pi, fake } = setup();
    await seedOversight(pi, fake);
    const rows = pi.entries.length;
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("message_end")!(
      {
        message: {
          role: "assistant",
          content: [{ type: "toolCall", id: "c1", name: "read", arguments: {} }],
          usage: USAGE,
          stopReason: "error",
          errorMessage: "429 rate limit from provider",
        },
      },
      fake.ctx,
    );
    await drain();
    expect(pi.entries).toHaveLength(rows + 1);
    expect(stored(pi, rows)).toMatchObject({ kind: "post", id: "t1", text: "429 rate limit from provider", label: "Error" });
  });

  test("a failed reply with no error text mirrors nothing", async () => {
    const { pi, fake } = setup();
    await seedOversight(pi, fake);
    const rows = pi.entries.length;
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    for (const errorMessage of [undefined, "", "  \n "]) {
      await pi.handlers.get("message_end")!(
        { message: { role: "assistant", content: [], usage: USAGE, stopReason: "error", errorMessage } },
        fake.ctx,
      );
    }
    await drain();
    expect(pi.entries).toHaveLength(rows);
  });

  test("a silent abort mirrors nothing", async () => {
    const { pi, fake } = setup();
    await seedOversight(pi, fake);
    const rows = pi.entries.length;
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("message_end")!(
      {
        message: {
          role: "assistant",
          content: [],
          usage: USAGE,
          stopReason: "error",
          errorMessage: "__omp.silent_abort__",
        },
      },
      fake.ctx,
    );
    await drain();
    expect(pi.entries).toHaveLength(rows);
  });

  test("the same failure twice in one turn mirrors one row", async () => {
    const { pi, fake } = setup();
    await seedOversight(pi, fake);
    const rows = pi.entries.length;
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await pi.handlers.get("message_end")!(
        {
          message: {
            role: "assistant",
            content: [],
            usage: USAGE,
            stopReason: "error",
            errorMessage: "429 rate limit from provider",
          },
        },
        fake.ctx,
      );
    }
    await drain();
    expect(pi.entries).toHaveLength(rows + 1);
  });
});

describe("advisor notes", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const advisorMessage = (notes: unknown[], display = true): unknown => ({
    role: "custom",
    customType: "advisor",
    display,
    details: { notes },
    content: "<advisory>Guard the retry path</advisory>",
    timestamp: Date.now(),
  });

  async function seedOversight(pi: FakePi, fake: FakeCtx): Promise<void> {
    pi.entries.push({
      customType: EVENT_TYPE,
      data: { v: 1, kind: "create", id: "t1", title: "General", oversight: true, at: 1 },
    });
    await pi.handlers.get("session_start")!({}, fake.ctx);
  }

  test("a main-session advisor message appends one Advisor row to Oversight", async () => {
    const { pi, fake, tool } = setup();
    await seedOversight(pi, fake);
    await pi.handlers.get("message_end")!(
      {
        message: advisorMessage([
          { note: "Guard the retry path", severity: "concern", advisor: "reviewer", turnsAgo: 2 },
          { note: "Drop the dead flag", severity: "nit" },
        ]),
      },
      fake.ctx,
    );
    expect(pi.entries).toHaveLength(3);
    expect(stored(pi, 2)).toEqual({
      v: 1,
      kind: "advisor",
      id: "t1",
      text: "**Concern** · Guard the retry path — reviewer (T-2)\n**Nit** · Drop the dead flag",
      at: expect.any(Number),
    });
    const read = await tool.execute("1", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(read.content[0]!.text).toContain("Advisor: **Concern** · Guard the retry path");
    expect(read.content[0]!.text).not.toContain("<advisory");
  });

  test("an advisor message with no Oversight thread or no notes appends and logs nothing", async () => {
    const { pi, fake } = setup();
    // A fresh session has no Oversight thread yet, so its notes have nowhere to land.
    await pi.handlers.get("message_end")!({ message: advisorMessage([{ note: "Something" }]) }, fake.ctx);
    expect(pi.entries).toHaveLength(0);
    expect(pi.logger.warn).toEqual([]);

    await seedOversight(pi, fake);
    // Session seeding stored the Oversight thread and the TODO seed; empty notes append nothing.
    expect(pi.entries).toHaveLength(2);
    await pi.handlers.get("message_end")!({ message: advisorMessage([]) }, fake.ctx);
    expect(pi.entries).toHaveLength(2);
    expect(pi.logger.warn).toEqual([]);
  });

  test("an advisor row changes neither the card summary nor the deadline anchor", async () => {
    const { pi, fake } = setup({ settings: async () => ({ successiveReplyDeadlineMode: "nudge" }) });
    const at = Date.now();
    pi.entries.push({
      customType: EVENT_TYPE,
      data: { v: 1, kind: "create", id: "t1", title: "General", oversight: true, at },
    });
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "reply", id: "t1", text: "Which one?", at } });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    // A later advisor row has its own stamp, so a wrong anchor would rebuild the deadline state.
    vi.advanceTimersByTime(10_000);
    await pi.handlers.get("message_end")!(
      { message: advisorMessage([{ note: "Guard the retry path" }]) },
      fake.ctx,
    );
    const thread = rebuildBoard(fake.ctx.sessionManager.getBranch()).threads.get("t1")!;
    expect(thread.messages.at(-1)).toMatchObject({ author: "advisor", label: "Advisor" });
    // The card keeps the operator's reply as its summary; the note never speaks for a side.
    expect(summaryText(thread)).toBe("Operator: Which one?");
    // The initial 30s deadline still counts from the reply, not 300s from the advisor row.
    vi.advanceTimersByTime(20_000);
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    const nudges = pi.sent.filter(entry => entry.text.includes(VIBE_DEADLINE_MARKER));
    expect(nudges).toHaveLength(1);
    expect(nudges[0]!.text).toContain('t1 "General" (waiting 30s)');
  });

  test("a failed advisor append logs once and does not crash", async () => {
    const { pi, fake } = setup();
    await seedOversight(pi, fake);
    pi.api.appendEntry = (() => {
      throw new Error("disk full");
    }) as ExtensionAPI["appendEntry"];
    await pi.handlers.get("message_end")!({ message: advisorMessage([{ note: "Guard the retry path" }]) }, fake.ctx);
    expect(pi.logger.warn.filter(line => line.includes("advisor"))).toHaveLength(1);
    expect(pi.entries).toHaveLength(2);
  });
});

describe("compaction notice", () => {
  const compact = (tokensBefore: number, tokensAfter?: number): unknown => ({
    type: "session_compact",
    compactionEntry: { type: "compaction", summary: "s", firstKeptEntryId: "x", tokensBefore, tokensAfter },
    fromExtension: false,
  });
  const posts = (pi: FakePi): StoredEvent[] =>
    pi.entries.map(entry => entry.data as StoredEvent).filter(data => data.kind === "post");

  async function seedBoard(pi: FakePi, fake: FakeCtx): Promise<void> {
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "open", id: "t1", title: "Ask", text: "first", at: 1 } });
    pi.entries.push({
      customType: EVENT_TYPE,
      data: { v: 1, kind: "open", id: "t2", title: "Plan", text: "plan it", at: 2, plan: { path: "local://x-plan.md" } },
    });
    pi.entries.push({
      customType: EVENT_TYPE,
      data: { v: 1, kind: "create", id: "t3", title: "General", oversight: true, at: 3 },
    });
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "open", id: "t4", title: "Done", text: "x", at: 4 } });
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "close", id: "t4", at: 5 } });
    await pi.handlers.get("session_start")!({}, fake.ctx);
  }

  test("a compaction appends one labelled row to every open non-Worker thread", async () => {
    const { pi, fake } = setup();
    await seedBoard(pi, fake);
    pi.handlers.get("session_compact")!(compact(182_400, 40_000), fake.ctx);
    const rows = posts(pi);
    expect(rows.map(row => row.id)).toEqual(["t1", "t2", "t3", "t0"]);
    for (const row of rows) {
      expect(row.label).toBe("Compaction");
      expect(row.notice).toBe("compaction");
      expect(row.text).toBe("compacted · 182.4k → 40k tokens");
    }
  });

  test("a compaction without tokensAfter renders the short form", async () => {
    const { pi, fake } = setup();
    await seedBoard(pi, fake);
    pi.handlers.get("session_compact")!(compact(182_400), fake.ctx);
    expect(posts(pi).map(row => row.text)).toEqual(Array(4).fill("compacted · 182.4k tokens before"));
  });

  test("a non-finite tokensBefore appends nothing", async () => {
    const { pi, fake } = setup();
    await seedBoard(pi, fake);
    pi.handlers.get("session_compact")!(compact(Number.NaN, 10), fake.ctx);
    expect(posts(pi)).toHaveLength(0);
  });

  test("a failed append logs once and the remaining threads still get their rows", async () => {
    const { pi, fake } = setup();
    await seedBoard(pi, fake);
    const append = pi.api.appendEntry;
    pi.api.appendEntry = ((customType: string, data: unknown) => {
      if (typeof data === "object" && data !== null && "id" in data && data.id === "t1") throw new Error("disk full");
      append(customType, data);
    }) as ExtensionAPI["appendEntry"];
    pi.handlers.get("session_compact")!(compact(100_000, 20_000), fake.ctx);
    expect(pi.logger.warn.filter(line => line.includes("could not record compaction notice"))).toHaveLength(1);
    expect(posts(pi).map(row => row.id)).toEqual(["t2", "t3", "t0"]);
  });

  test("a subagent session_compact appends nothing", async () => {
    const { pi, fake } = setup();
    await seedBoard(pi, fake);
    pi.handlers.get("session_compact")!(compact(100_000, 20_000), fakeCtx(pi, { kind: "sub" }).ctx);
    expect(posts(pi)).toHaveLength(0);
  });

  test("a compaction row survives replay and arms no deadline after agent_end", async () => {
    vi.useFakeTimers();
    try {
      const { pi, fake, tool } = setup({ settings: async () => ({ successiveReplyDeadlineMode: "nudge" }) });
      await seedBoard(pi, fake);
      pi.entries.push({
        customType: EVENT_TYPE,
        data: { v: 1, kind: "reply", id: "t1", text: "Status?", at: Date.now() },
      });
      // The director answered, so the settled thread owns no deadline; the notice must add none.
      pi.entries.push({
        customType: EVENT_TYPE,
        data: { v: 1, kind: "post", id: "t1", text: "On it.", at: Date.now() },
      });
      await pi.handlers.get("session_start")!({}, fake.ctx);
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      pi.handlers.get("session_compact")!(compact(100_000, 20_000), fake.ctx);
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      for (let step = 0; step < 10; step += 1) await Promise.resolve();
      expect(fake.timers.size).toBe(0);
      vi.advanceTimersByTime(600_000 + 1_000);
      for (let step = 0; step < 10; step += 1) await Promise.resolve();
      expect(pi.sent.filter(entry => entry.text.includes(VIBE_DEADLINE_MARKER))).toHaveLength(0);
      const read = await tool.execute("1", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(read.content[0]!.text).toContain("(open, 4 messages)");
      expect(read.content[0]!.text).toContain("compacted · 100k → 20k tokens");
    } finally {
      vi.useRealTimers();
    }
  });

  test("a Worker mirror gains no compaction row", async () => {
    const listeners = new Set<(event: AgentSessionEvent) => void>();
    const bus: IrcSession = {
      subscribe: listener => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const { pi, fake, deps } = await openBoard({ ircSession: () => bus });
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "open", id: "t1", title: "Ask", text: "first", at: 1 } });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, {
      id: "0-Explore",
      agent: "Explore",
      agentSource: "user",
      status: "started",
      index: 0,
    });
    const mirror = deps.ircThreads?.().find(thread => thread.kind === "irc")!;
    const before = mirror.messages.length;
    pi.handlers.get("session_compact")!(compact(100_000, 20_000), fake.ctx);
    expect(posts(pi).map(row => row.id)).toEqual(["t1", "t0"]);
    expect(deps.ircThreads?.().find(thread => thread.kind === "irc")!.messages).toHaveLength(before);
  });
});

describe("deadline", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Advance fake time, then drain the aside's microtasks. */
  async function tick(ms: number): Promise<void> {
    vi.advanceTimersByTime(ms);
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
  }

  function nudges(pi: FakePi): Array<{ text: string; options?: unknown }> {
    return pi.sent.filter(entry => entry.text.includes(VIBE_DEADLINE_MARKER));
  }

  async function operatorThread(pi: FakePi, fake: FakeCtx, title = "Storage choice"): Promise<void> {
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "create", id: "t1", title, at: Date.now() } });
    // Opening a thread arms nothing: the deadline starts at the operator's first real reply.
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "reply", id: "t1", text: "Which one?", at: Date.now() } });
    await pi.handlers.get("session_start")!({}, fake.ctx);
  }

  /** Unmute `id`, prove its card counts down and its deadline fires, then prove muting stops it. */
  async function expectUnmuteCountdown(
    options: FakeCtxOptions & { seed: (pi: FakePi, fake: FakeCtx) => Promise<void> },
    id: string,
    kindLabel: string,
  ): Promise<void> {
    const { pi, deps, view, close } = await openBoard(options);
    try {
      view.reveal(id, "input");
      view.render(160);
      expect(deps.updateCountdown?.(id)).toBe(30_000);
      view.handleInput("\x14");
      expect(plain(view.render(160).join("\n"))).toContain(`ViBoard: update countdown off for ${id}.`);
      expect(deps.board().threads.get(id)!.deadlineMuted).toBe(true);
      expect(deps.updateCountdown?.(id)).toBeUndefined();
      expect(plain(view.render(160).join("\n"))).not.toMatch(new RegExp(`\\[${id}\\] 00:\\d\\d`));
      view.handleInput("\x14");
      const unmuted = plain(view.render(160).join("\n"));
      expect(unmuted).toContain(`ViBoard: update countdown on for ${id}.`);
      expect(deps.board().threads.get(id)!.deadlineMuted).toBeUndefined();
      expect(deps.updateCountdown?.(id)).toBeLessThanOrEqual(30_000);
      expect(deps.updateCountdown?.(id)).toBeGreaterThan(29_000);
      expect(unmuted).toContain(`[${id}] 00:30 ${kindLabel}`);
      // The 1 s countdown clock is armed: the card repaints one second down.
      await tick(1_000);
      expect(deps.updateCountdown?.(id)).toBeLessThanOrEqual(29_000);
      expect(deps.updateCountdown?.(id)).toBeGreaterThan(28_000);
      expect(plain(view.render(160).join("\n"))).toContain(`[${id}] 00:29 ${kindLabel}`);
      // The deadline timer is armed: the initial 30 s nudge fires.
      await tick(29_000);
      expect(nudges(pi)).toHaveLength(1);
      // Muting stops the countdown and cancels the later reminders, including the backstop.
      view.handleInput("\x14");
      expect(plain(view.render(160).join("\n"))).toContain(`ViBoard: update countdown off for ${id}.`);
      expect(deps.board().threads.get(id)!.deadlineMuted).toBe(true);
      expect(deps.updateCountdown?.(id)).toBeUndefined();
      expect(plain(view.render(160).join("\n"))).not.toMatch(new RegExp(`\\[${id}\\] 00:\\d\\d`));
      await tick(700_000);
      expect(nudges(pi)).toHaveLength(1);
    } finally {
      await close();
    }
  }

  async function deadlineBlocks(
    pi: FakePi,
    ctx: ExtensionContext,
    systemPrompt: string[] = [],
  ): Promise<string[]> {
    await pi.handlers.get("before_agent_start")!({ ...startEvent, systemPrompt }, ctx);
    const result = (await pi.handlers.get("context")!({ type: "context", messages: [] }, ctx)) as
      | { messages: Array<{ content?: unknown }> }
      | undefined;
    const content = (result?.messages.at(-1)?.content as string | undefined) ?? "";
    return content.split("\n\n").filter(block => block.includes(VIBE_DEADLINE_MARKER));
  }

  /** A context with its own timer registry: clearing another context's handle is a no-op, as in a
   * host that hands each event a fresh context. `live` proves how many timers it still holds. */
  function timerCtx(base: ExtensionContext): { ctx: ExtensionContext; live: Set<unknown> } {
    const live = new Set<unknown>();
    return {
      live,
      ctx: {
        ...base,
        setTimeout: (callback: () => void, ms?: number) => {
          const handle = setTimeout(callback, ms);
          live.add(handle);
          return handle;
        },
        clearTimer: (handle: unknown) => {
          if (!live.has(handle)) return;
          clearTimeout(handle as never);
          live.delete(handle);
        },
      } as unknown as ExtensionContext,
    };
  }

  /** A context that captures callbacks and, like a host that already dropped the handle, never clears. */
  function capturedCtx(base: ExtensionContext): { ctx: ExtensionContext; callbacks: Array<() => void> } {
    const callbacks: Array<() => void> = [];
    return {
      callbacks,
      ctx: {
        ...base,
        setTimeout: (callback: () => void) => {
          callbacks.push(callback);
          return callbacks.length as unknown;
        },
        clearTimer: () => {},
      } as unknown as ExtensionContext,
    };
  }

  test("reloads between arm and fire send exactly one deadline aside", async () => {
    const { pi, tool, fake } = setup({ settings: async () => ({ successiveReplyDeadlineMode: "nudge" }) });
    await operatorThread(pi, fake);
    // Every reload path a live session hits before the 30s deadline: turn bounds, an operator
    // message, a board change, and a resume.
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    await pi.handlers.get("message_end")!({ message: { role: "user" } }, fake.ctx);
    await tool.execute("1", { action: "open", title: "Coffee", text: "tea" }, undefined, undefined, fake.ctx);
    await pi.handlers.get("session_start")!({}, fake.ctx);
    await tick(0);
    await tick(30_000);
    expect(nudges(pi)).toHaveLength(1);
  });

  test("an automated Operator prompt anchors the initial deadline on its QUESTION", async () => {
    const { pi, fake } = setup();
    const now = Date.now();
    const form = '<form><p>Which database?</p><label><input type="radio" name="db" value="sqlite"> SQLite</label></form>';
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "open", id: "t1", title: "Which?", text: "first", html: form, at: now - 2 } });
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "question", id: "t2", title: "Which database?", parentId: "t1", field: "db", label: "Which database?", at: now - 1 } });
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "reply", id: "t2", text: QUESTION_EMPTY_PROMPT_TEXT, automated: true, at: now } });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    await tick(29_000);
    expect(nudges(pi)).toHaveLength(0);
    await tick(1_000);
    expect(nudges(pi)).toHaveLength(1);
    expect(nudges(pi)[0]!.text).toContain('t2 "Which database?" (waiting 30s)');
  });

  test("an event arriving with another context leaves one deadline timer, not two", async () => {
    const { pi, fake } = setup({ settings: async () => ({ successiveReplyDeadlineMode: "nudge" }) });
    const first = timerCtx(fake.ctx);
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "create", id: "t1", title: "Storage choice", at: Date.now() } });
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "reply", id: "t1", text: "Which one?", at: Date.now() } });
    await pi.handlers.get("session_start")!({}, first.ctx);
    expect(first.live.size).toBe(1);
    // The next event carries its own context, so the old timer cannot be cleared through it.
    const second = timerCtx(fake.ctx);
    await pi.handlers.get("agent_start")!({}, second.ctx);
    await tick(0);
    expect(first.live.size).toBe(0);
    expect(second.live.size).toBe(1);
    await tick(30_000);
    expect(nudges(pi)).toHaveLength(1);
  });

  test("the hard backstop fires once through reloads", async () => {
    // Turn-mode deadlines arm only the hard backstop; reloads must not add a second one.
    const { pi, tool, fake } = setup();
    await operatorThread(pi, fake);
    await pi.handlers.get("agent_start")!({}, timerCtx(fake.ctx).ctx);
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    await tool.execute("1", { action: "open", title: "Coffee", text: "tea" }, undefined, undefined, fake.ctx);
    await tick(0);
    await tick(10 * 60_000);
    expect(nudges(pi)).toHaveLength(1);
  });

  test("a superseded deadline callback is inert", async () => {
    const { pi, tool, fake } = setup({ settings: async () => ({ successiveReplyDeadlineMode: "nudge" }) });
    const captured = capturedCtx(fake.ctx);
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "create", id: "t1", title: "Storage choice", at: Date.now() } });
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "reply", id: "t1", text: "Which one?", at: Date.now() } });
    await pi.handlers.get("session_start")!({}, captured.ctx);
    // A board change re-arms while the first handle survives, as a host that already forgot it would.
    await tool.execute("1", { action: "open", title: "Coffee", text: "tea" }, undefined, undefined, captured.ctx);
    await tick(0);
    expect(captured.callbacks).toHaveLength(2);
    await tick(30_000);
    // The superseded callback must not send the aside nor re-arm over the live schedule.
    captured.callbacks[0]!();
    await tick(0);
    expect(nudges(pi)).toHaveLength(0);
    captured.callbacks[1]!();
    await tick(0);
    expect(nudges(pi)).toHaveLength(1);
  });

  test("an operator message nudges at 30s and again after 5m", async () => {
    // Mid-turn successive reminders need the nudge mode; the default delivers them at a boundary.
    const { pi, fake } = setup({ settings: async () => ({ successiveReplyDeadlineMode: "nudge" }) });
    await operatorThread(pi, fake);
    await tick(29_000);
    expect(nudges(pi)).toHaveLength(0);
    await tick(1_000);
    expect(nudges(pi)).toHaveLength(1);
    expect(nudges(pi)[0]!.text).toContain('t1 "Storage choice" (waiting 30s)');
    expect(nudges(pi)[0]!.options).toEqual({ deliverAs: "aside" });
    expect(nudges(pi)[0]!.text).toContain("`viboard_post`");
    expect(nudges(pi)[0]!.text).toContain('`viboard_post` with `thread` set to "t1" and write 1-3 sentences');
    expect(nudges(pi)[0]!.text).toContain("repeats every few minutes");
    // The successive deadline counts from the reminder, so the next nudge is 5m later.
    await tick(5 * 60_000 - 1);
    expect(nudges(pi)).toHaveLength(1);
    await tick(1);
    expect(nudges(pi)).toHaveLength(2);
    expect(nudges(pi)[1]!.text).toContain("(waiting 5m)");
  });

  test("a plan thread's reminder names its stage on the timer and the boundary", async () => {
    const planDecision = () => {
      const at = Date.now();
      return [
        {
          customType: EVENT_TYPE,
          data: { v: 1, kind: "open", id: "t1", title: "Auth plan", text: "plan it", at, plan: { path: PLAN_PATH } },
        },
        {
          customType: EVENT_TYPE,
          data: { v: 1, kind: "propose", id: "t1", path: PLAN_PATH, text: "Plan: body", html: planChoiceHtml(), at },
        },
        {
          customType: EVENT_TYPE,
          data: { v: 1, kind: "reply", id: "t1", text: "go", data: { decision: "execute" }, at },
        },
      ];
    };
    const { pi, fake } = setup({ settings: async () => ({ successiveReplyDeadlineMode: "nudge" }) });
    for (const entry of planDecision()) pi.entries.push(entry);
    await pi.handlers.get("session_start")!({}, fake.ctx);
    await tick(30_000);
    expect(nudges(pi)).toHaveLength(1);
    expect(nudges(pi)[0]!.text).toContain('t1 "Auth plan" (plan approved, waiting 30s)');

    const { pi: boundaryPi, fake: boundaryFake } = setup({
      settings: async () => ({ initialReplyDeadlineMode: "turn" }),
    });
    for (const entry of planDecision()) boundaryPi.entries.push(entry);
    await boundaryPi.handlers.get("session_start")!({}, boundaryFake.ctx);
    await tick(30_000);
    const blocks = await deadlineBlocks(boundaryPi, boundaryFake.ctx);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toContain('t1 "Auth plan" (plan approved, waiting 30s)');
  });

  test("a plan thread with an open form arms no deadline until the answer", async () => {
    const events = (answered: boolean) => {
      const at = Date.now();
      return [
        { v: 1, kind: "open", id: "t1", title: "Auth plan", text: "plan it", at, plan: { path: PLAN_PATH } },
        { v: 1, kind: "reply", id: "t1", text: "Which store?", at },
        { v: 1, kind: "post", id: "t1", text: "", html: "<form><input name=\"store\"></form>", at },
        ...(answered ? [{ v: 1, kind: "reply", id: "t1", text: "redis", data: { store: "redis" }, at }] : []),
      ];
    };
    const { pi, fake } = setup({ settings: async () => ({ successiveReplyDeadlineMode: "nudge" }) });
    for (const data of events(false)) pi.entries.push({ customType: EVENT_TYPE, data });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    await tick(30_000);
    expect(nudges(pi)).toHaveLength(0);
    // Past the hard backstop too: an unanswered form is the operator's turn, not the director's.
    await tick(30 * 60_000);
    expect(nudges(pi)).toHaveLength(0);

    // The answer clears the form, so the deadline can arm again.
    for (const data of events(true).slice(3)) pi.entries.push({ customType: EVENT_TYPE, data });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    await tick(30_000);
    expect(nudges(pi)).toHaveLength(1);
    expect(nudges(pi)[0]!.text).toContain('t1 "Auth plan"');
  });

  test("a director post nudges only while its turn runs", async () => {
    const { pi, tool, fake } = setup({ settings: async () => ({ successiveReplyDeadlineMode: "nudge" }) });
    await operatorThread(pi, fake);
    await tool.execute("1", { action: "post", thread: "t1", text: "Still on it." }, undefined, undefined, fake.ctx);
    await tick(10 * 60_000);
    expect(nudges(pi)).toHaveLength(0);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await tool.execute("2", { action: "post", thread: "t1", text: "Still on it." }, undefined, undefined, fake.ctx);
    await tick(5 * 60_000 - 1);
    expect(nudges(pi)).toHaveLength(0);
    await tick(1);
    expect(nudges(pi)).toHaveLength(1);
    expect(nudges(pi)[0]!.text).toContain("t1 \"Storage choice\" (waiting 5m)");
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    await tick(30 * 60_000);
    expect(nudges(pi)).toHaveLength(1);
  });

  test("a director post in a settled thread never reminds while the session idles", async () => {
    // The live General thread: the operator replies, the director posts inside that turn, the turn
    // ends, and no operator message follows. Nothing may remind after the backstop's 10 minutes.
    const { pi, tool, fake } = setup();
    await operatorThread(pi, fake);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await tool.execute("1", { action: "post", thread: "t1", text: "Still on it." }, undefined, undefined, fake.ctx);
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    await tick(30 * 60_000);
    expect(nudges(pi)).toHaveLength(0);
  });

  test("a later turn never revives a settled director post's backstop", async () => {
    // A director post speaks only for the turn that made it. Unrelated work five minutes later must
    // not re-anchor its 10-minute backstop on the old post and fire it mid-turn.
    const { pi, tool, fake } = setup();
    await operatorThread(pi, fake);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await tool.execute("1", { action: "post", thread: "t1", text: "Still on it." }, undefined, undefined, fake.ctx);
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    await tick(5 * 60_000);
    expect(nudges(pi)).toHaveLength(0);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await tick(0);
    // The settled post's backstop is not re-anchored on unrelated work.
    expect(fake.timers.size).toBe(0);
    await tick(5 * 60_000 + 1_000);
    expect(nudges(pi)).toHaveLength(0);
    await pi.handlers.get("agent_end")!({}, fake.ctx);
  });

  test("an idle host settles a director post whose agent_end never lands", async () => {
    // The live host can drop `agent_end`, leaving `turnStartedAt` stale. The idle oracle is what
    // proves the run is over, so neither the successive nudge nor the backstop may fire.
    const { pi, tool, fake } = setup({ settings: async () => ({ successiveReplyDeadlineMode: "nudge" }) });
    await operatorThread(pi, fake);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await tool.execute("1", { action: "post", thread: "t1", text: "Still on it." }, undefined, undefined, fake.ctx);
    fake.idle = true;
    await tick(10 * 60_000 + 30_000);
    expect(nudges(pi)).toHaveLength(0);
    expect(fake.timers.size).toBe(0);
  });

  test("a running turn keeps the director post's hard backstop", async () => {
    // Same missed `agent_end`, but the host reports the run in flight: the post still needs an answer.
    const { pi, tool, fake } = setup();
    await operatorThread(pi, fake);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await tool.execute("1", { action: "post", thread: "t1", text: "Still on it." }, undefined, undefined, fake.ctx);
    await tick(10 * 60_000);
    expect(nudges(pi)).toHaveLength(1);
    expect(nudges(pi)[0]!.text).toContain('t1 "Storage choice" (waiting 10m)');
  });

  test("a compaction mid-turn does not move a replied thread's anchor", async () => {
    // initial deadline disabled, so the first reminder is the successive one 300s after the reply.
    const { pi, fake } = setup({
      settings: async () => ({
        initialReplyDeadlineSeconds: 0,
        successiveReplyDeadlineMode: "nudge",
      }),
    });
    await operatorThread(pi, fake);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await tick(100_000);
    pi.handlers.get("session_compact")!(
      {
        type: "session_compact",
        compactionEntry: { type: "compaction", summary: "s", firstKeptEntryId: "x", tokensBefore: 100_000, tokensAfter: 20_000 },
        fromExtension: false,
      },
      fake.ctx,
    );
    await tick(200_000);
    // The notice never re-anchors the operator's reply, so the successive nudge is due at T0+300s.
    expect(nudges(pi)).toHaveLength(1);
    expect(nudges(pi)[0]!.text).toContain('t1 "Storage choice" (waiting 5m)');
    await tick(100_000);
    expect(nudges(pi)).toHaveLength(1);
  });

  test("a compaction arms no deadline while the operator never replied", async () => {
    const { pi, tool, fake } = setup({ settings: async () => ({ successiveReplyDeadlineMode: "nudge" }) });
    await tool.execute("1", { action: "open", title: "Storage choice", text: "SATA or NVMe" }, undefined, undefined, fake.ctx);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    pi.handlers.get("session_compact")!(
      {
        type: "session_compact",
        compactionEntry: { type: "compaction", summary: "s", firstKeptEntryId: "x", tokensBefore: 100_000, tokensAfter: 20_000 },
        fromExtension: false,
      },
      fake.ctx,
    );
    expect(fake.timers.size).toBe(0);
    await tick(30 * 60_000);
    expect(nudges(pi)).toHaveLength(0);
  });

  test("an agent-opened thread arms no deadline", async () => {
    const { pi, tool, fake } = setup();
    await tool.execute("1", { action: "open", title: "Storage choice", text: "SATA or NVMe" }, undefined, undefined, fake.ctx);
    expect(fake.timers.size).toBe(0);
    await tick(60 * 60_000);
    expect(nudges(pi)).toHaveLength(0);
    expect(await deadlineBlocks(pi, fake.ctx)).toHaveLength(0);
  });

  test("the first operator reply starts the initial deadline on an opened thread", async () => {
    const { pi, tool, fake } = setup();
    await tool.execute("1", { action: "open", title: "Storage choice", text: "SATA or NVMe" }, undefined, undefined, fake.ctx);
    await tick(60 * 60_000);
    expect(nudges(pi)).toHaveLength(0);
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "reply", id: "t1", text: "SATA", at: Date.now() } });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    await tick(29_000);
    expect(nudges(pi)).toHaveLength(0);
    await tick(1_000);
    expect(nudges(pi)).toHaveLength(1);
    expect(nudges(pi)[0]!.text).toContain("t1 \"Storage choice\" (waiting 30s)");
  });

  test("the default successive reminder lands at the next turn boundary, not as an aside", async () => {
    // The hard backstop has its own tests; here only the boundary delivery is under test.
    const { pi, fake } = setup({ settings: async () => ({ hardUpdateDeadlineSeconds: 0 }) });
    await operatorThread(pi, fake);
    await tick(30_000);
    expect(nudges(pi)).toHaveLength(1);
    await tick(5 * 60_000 - 1);
    expect(nudges(pi)).toHaveLength(1);
    expect(await deadlineBlocks(pi, fake.ctx)).toHaveLength(0);
    await tick(1);
    const due = await deadlineBlocks(pi, fake.ctx);
    expect(due).toHaveLength(1);
    expect(due[0]).toContain("(waiting 5m)");
    await tick(10 * 60_000);
    expect(nudges(pi)).toHaveLength(1);
  });

  test("compact mode keeps the deadline block on the boundary while suppressing the periodic nudge", async () => {
    const { pi, fake } = setup({
      model: { name: "small", contextWindow: 32_000 },
      settings: async () => ({
        promptNudgeGap: 0,
        initialReplyDeadlineMode: "turn",
        successiveReplyDeadlineMode: "turn",
        hardUpdateDeadlineSeconds: 0,
      }),
    });
    await operatorThread(pi, fake);
    await tick(30_000);
    await pi.handlers.get("before_agent_start")!({ ...startEvent, systemPrompt: [] }, fake.ctx);
    const result = (await pi.handlers.get("context")!({ type: "context", messages: [] }, fake.ctx)) as
      | { messages: Array<{ content?: unknown }> }
      | undefined;
    const content = (result?.messages.at(-1)?.content as string | undefined) ?? "";
    expect(content).not.toContain(VIBOARD_NUDGE);
    expect(content).toContain(VIBE_DEADLINE_MARKER);
    expect(content).toContain("t1");
  });

  test("turn-mode deadlines add the block at the boundary and never nudge", async () => {
    const { pi, fake } = setup({
      // The hard backstop is tested separately; with it off, turn mode only ever writes blocks.
      settings: async () => ({
        initialReplyDeadlineMode: "turn",
        successiveReplyDeadlineMode: "turn",
        hardUpdateDeadlineSeconds: 0,
      }),
    });
    await operatorThread(pi, fake);
    expect(fake.timers.size).toBe(0);
    await tick(29_000);
    expect(await deadlineBlocks(pi, fake.ctx)).toHaveLength(0);
    await tick(1_000);
    const due = await deadlineBlocks(pi, fake.ctx);
    expect(due).toHaveLength(1);
    expect(due[0]).toContain('t1 "Storage choice" (waiting 30s)');
    // One block per prompt: an already-marked prompt gets no second copy.
    const kept = await deadlineBlocks(pi, fake.ctx, [due[0]!]);
    expect(kept).toEqual([due[0]!]);
    await tick(10 * 60_000);
    expect(nudges(pi)).toHaveLength(0);
    expect(fake.timers.size).toBe(0);
  });

  test("closing a thread mid-turn clears its ack and its deadline", async () => {
    let deps!: BoardViewDeps;
    const { pi, tool, fake, command } = setup({
      boardDeps: value => {
        deps = value;
      },
      settings: async () => ({
        initialReplyDeadlineMode: "turn",
        successiveReplyDeadlineMode: "turn",
        hardUpdateDeadlineSeconds: 0,
      }),
      actions: [
        async ({ view }) => {
          view.reveal("t1", "input");
          view.handleInput("ack me");
          view.handleInput("\r");
          for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
          return undefined;
        },
      ],
    });
    const tail = async (): Promise<string> => {
      const result = (await pi.handlers.get("context")!({ type: "context", messages: [] }, fake.ctx)) as
        | { messages: Array<{ content?: unknown }> }
        | undefined;
      return (result?.messages.at(-1)?.content as string | undefined) ?? "";
    };
    await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    await command.handler("", fake.ctx);
    // The reply's ack is materialized for this turn.
    await pi.handlers.get("before_agent_start")!({ ...startEvent, systemPrompt: [] }, fake.ctx);
    expect(await tail()).toContain(VIBOARD_ACK_PROMPT_MARKER);
    await tick(30_000);
    // While open, the reply's turn-mode deadline is due at this boundary.
    expect(await deadlineBlocks(pi, fake.ctx)).toHaveLength(1);
    // Closing mid-turn must drop the ack already riding the tail and the armed deadline.
    await tool.execute("2", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(await deps.sendForm("t1", { close_request: "close" })).toEqual({ ok: true });
    const after = await tail();
    expect(after).not.toContain(VIBOARD_ACK_PROMPT_MARKER);
    expect(after).not.toContain("t1");
    expect(await deadlineBlocks(pi, fake.ctx)).toHaveLength(0);
    await tick(10 * 60_000);
    expect(nudges(pi)).toHaveLength(0);
  });

  test("the hard deadline nudges a turn-mode thread when no turn starts", async () => {
    const { pi, fake } = setup({
      settings: async () => ({ initialReplyDeadlineMode: "turn", successiveReplyDeadlineMode: "turn" }),
    });
    await operatorThread(pi, fake);
    // No boundary comes, so the turn-mode deadline stays silent; the backstop is what speaks.
    await tick(600_000 - 1);
    expect(nudges(pi)).toHaveLength(0);
    await tick(1);
    expect(nudges(pi)).toHaveLength(1);
    expect(nudges(pi)[0]!.text).toContain('t1 "Storage choice" (waiting 10m)');
    expect(nudges(pi)[0]!.options).toEqual({ deliverAs: "aside" });
    // Re-armed: the next backstop is one hard interval after the reminder.
    await tick(600_000 - 1);
    expect(nudges(pi)).toHaveLength(1);
    await tick(1);
    expect(nudges(pi)).toHaveLength(2);
  });

  test("the hard deadline never doubles a normal nudge", async () => {
    const { pi, fake } = setup({
      settings: async () => ({ successiveReplyDeadlineSeconds: 600, hardUpdateDeadlineSeconds: 600 }),
    });
    await operatorThread(pi, fake);
    await tick(30_000);
    expect(nudges(pi)).toHaveLength(1);
    // The successive nudge and the backstop fall due at the same instant: one aside, one thread name.
    await tick(600_000 - 1);
    expect(nudges(pi)).toHaveLength(1);
    await tick(1);
    expect(nudges(pi)).toHaveLength(2);
    expect(nudges(pi)[1]!.text.match(/t1 "/g)).toHaveLength(1);
    await tick(600_000);
    expect(nudges(pi)).toHaveLength(3);
    expect(nudges(pi)[2]!.text.match(/t1 "/g)).toHaveLength(1);
  });

  test("a boundary delivery postpones the hard backstop", async () => {
    const { pi, fake } = setup({
      // The hard backstop alone is 10m; the boundary at 5m must postpone it.
      settings: async () => ({
        initialReplyDeadlineMode: "turn",
        successiveReplyDeadlineMode: "turn",
        hardUpdateDeadlineSeconds: 600,
      }),
    });
    await operatorThread(pi, fake);
    await tick(300_000);
    const due = await deadlineBlocks(pi, fake.ctx);
    expect(due).toHaveLength(1);
    await tick(400_000);
    expect(nudges(pi)).toHaveLength(0);
    await tick(200_000);
    expect(nudges(pi)).toHaveLength(1);
  });

  test("requestUpdate asks for a status update and restarts the clocks", async () => {
    const { pi, fake, deps, close } = await openBoard({
      // A nudge-mode successive deadline makes the restarted clock observable as an aside.
      settings: async () => ({ successiveReplyDeadlineMode: "nudge" }),
      seed: (pi, fake) => operatorThread(pi, fake),
    });
    expect(deps.updateCountdown?.("t1")).toBe(30_000);
    const entries = pi.entries.length;
    deps.requestUpdate!("t1");
    // The request is visible in the thread first, exactly like a review request's operator row…
    expect(pi.entries).toHaveLength(entries + 1);
    expect(stored(pi, entries)).toMatchObject({ kind: "reply", id: "t1", text: UPDATE_REQUEST_ROW, notice: "update" });
    // …then the director gets one aside.
    const asked = pi.sent.filter(entry => entry.text.includes(VIBOARD_UPDATE_MARKER));
    expect(asked).toHaveLength(1);
    expect(asked[0]!.text).toContain('t1 "Storage choice"');
    expect(asked[0]!.text).toContain('`viboard_post` with `thread` set to "t1" and write 1-3 sentences');
    expect(asked[0]!.options).toEqual({ deliverAs: "aside" });
    // Both clocks move as after a nudge, not as a fresh initial deadline.
    expect(nudges(pi)).toHaveLength(0);
    expect(deps.updateCountdown?.("t1")).toBe(300_000);
    await tick(300_000 - 1);
    expect(nudges(pi)).toHaveLength(0);
    await tick(1);
    expect(nudges(pi)).toHaveLength(1);
    // Unknown and closed ids are ignored: no row, no aside.
    const afterRequest = pi.entries.length;
    deps.requestUpdate!("t99");
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "close", id: "t1", at: Date.now() } });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    deps.requestUpdate!("t1");
    expect(pi.entries).toHaveLength(afterRequest + 1);
    expect(pi.sent.filter(entry => entry.text.includes(VIBOARD_UPDATE_MARKER))).toHaveLength(1);
    await close();
  });

  test("a request whose row cannot be saved still reaches the director once", async () => {
    const { pi, fake, deps, close } = await openBoard({ seed: (pi, fake) => operatorThread(pi, fake) });
    pi.appendError = new Error("disk full");
    deps.requestUpdate!("t1");
    const asked = pi.sent.filter(entry => entry.text.includes(VIBOARD_UPDATE_MARKER));
    expect(asked).toHaveLength(1);
    expect(asked[0]!.options).toEqual({ deliverAs: "aside" });
    expect(pi.logger.warn.filter(message => message.includes("update request could not be saved"))).toHaveLength(1);
    // The board still carries the row in memory, so the operator sees what they asked for.
    expect(await viboardTool(pi).execute("1", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx))
      .toMatchObject({ content: [{ text: expect.stringContaining(UPDATE_REQUEST_ROW) }] });
    await close();
  });

  test("updateCountdown reads the initial, successive, and hard deadlines", async () => {
    const { pi, fake, deps, close } = await openBoard({
      settings: async () => ({ successiveReplyDeadlineSeconds: 900, hardUpdateDeadlineSeconds: 600 }),
      seed: (pi, fake) => operatorThread(pi, fake),
    });
    // An agent-opened thread with no operator reply has no armed deadline.
    await viboardTool(pi).execute("1", { action: "open", title: "Scope", text: "SATA or NVMe" }, undefined, undefined, fake.ctx);
    expect(deps.updateCountdown?.("t1")).toBe(30_000);
    expect(deps.updateCountdown?.("t2")).toBeUndefined();
    expect(deps.updateCountdown?.("t99")).toBeUndefined();
    await tick(30_000);
    // The successive deadline is 15m out; the hard backstop is 10m out and wins the countdown.
    expect(deps.updateCountdown?.("t1")).toBe(600_000);
    await tick(600_000);
    expect(nudges(pi)).toHaveLength(2);
    expect(deps.updateCountdown?.("t1")).toBe(600_000);
    await close();
  });

  test("a visible countdown repaints the board every second", async () => {
    const { pi, fake, deps, close } = await openBoard({ seed: (pi, fake) => operatorThread(pi, fake) });
    // The operator's reply armed the 30s initial deadline, so the card shows a countdown.
    expect(deps.updateCountdown?.("t1")).toBe(30_000);
    const before = fake.renders;
    await tick(1_000);
    expect(fake.renders).toBeGreaterThan(before);
    expect(deps.updateCountdown?.("t1")).toBe(29_000);
    // Closing the thread drops its countdown; the re-arm finds nothing and stops the clock.
    await viboardTool(pi).execute("1", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(await deps.sendForm("t1", { close_request: "close" })).toEqual({ ok: true });
    await tick(0);
    // The countdown clock stops; the board's 1s meter refresh stays armed while open.
    expect(fake.timers.size).toBe(1);
    const frozen = fake.renders;
    await tick(1_000);
    expect(fake.renders).toBe(frozen);
    await close();
  });

  test("toggleDeadlines mutes the countdown and every reminder, then re-arms them", async () => {
    const { pi, fake, deps, close } = await openBoard({
      settings: async () => ({ successiveReplyDeadlineMode: "nudge" }),
      seed: (pi, fake) => operatorThread(pi, fake),
    });
    expect(deps.updateCountdown?.("t1")).toBe(30_000);
    const before = pi.entries.length;
    expect(deps.toggleDeadlines?.("t1")).toBe(true);
    expect(stored(pi, before)).toMatchObject({ v: 1, kind: "deadline", id: "t1", muted: true });
    expect(deps.updateCountdown?.("t1")).toBeUndefined();
    await tick(700_000);
    expect(nudges(pi)).toHaveLength(0);
    expect(await deadlineBlocks(pi, fake.ctx)).toHaveLength(0);
    // Turning it back on re-arms the normal countdown and the nudge from the operator's reply.
    expect(deps.toggleDeadlines?.("t1")).toBe(false);
    expect(stored(pi, pi.entries.length - 1)).toMatchObject({ kind: "deadline", id: "t1", muted: false });
    expect(deps.updateCountdown?.("t1")).toBeDefined();
    await tick(1_000);
    expect(nudges(pi)).toHaveLength(1);
    await close();
  });

  test("unmuting Oversight re-arms its countdown past a Budget notice", async () => {
    const { pi, fake, deps, view, close } = await openBoard({
      usage: { ...ZERO_USAGE, input: 90, totalTokens: 90 },
      seed: async (pi, fake) => {
        const now = Date.now();
        pi.entries.push({
          customType: EVENT_TYPE,
          data: { v: 1, kind: "create", id: "t1", title: "General", oversight: true, at: now },
        });
        pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "reply", id: "t1", text: "status?", at: now } });
        await pi.handlers.get("session_start")!({}, fake.ctx);
      },
    });
    try {
      await viboardTool(pi).execute("b1", { action: "budget", thread: "t1", tokens: 100 }, undefined, undefined, fake.ctx);
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      // The session-wide Budget warning is a notice row on Oversight, not a director reply.
      expect(deps.board().threads.get("t1")!.messages.at(-1)).toMatchObject({ label: "Budget", notice: "budget" });
      view.render(160);
      expect(deps.updateCountdown?.("t1")).toBe(30_000);
      expect(deps.toggleDeadlines?.("t1")).toBe(true);
      expect(deps.updateCountdown?.("t1")).toBeUndefined();
      expect(deps.toggleDeadlines?.("t1")).toBe(false);
      expect(deps.updateCountdown?.("t1")).toBe(30_000);
      expect(plain(view.render(160).join("\n"))).toMatch(/\[t1\] 00:30 [^\n]*OVERSIGHT/);
      await tick(1_000);
      expect(deps.updateCountdown?.("t1")).toBe(29_000);
      expect(plain(view.render(160).join("\n"))).toMatch(/\[t1\] 00:29 [^\n]*OVERSIGHT/);
      await tick(29_000);
      expect(nudges(pi)).toHaveLength(1);
      expect(deps.toggleDeadlines?.("t1")).toBe(true);
      expect(deps.updateCountdown?.("t1")).toBeUndefined();
      expect(plain(view.render(160).join("\n"))).not.toMatch(/\[t1\] 00:\d\d/);
      await tick(700_000);
      expect(nudges(pi)).toHaveLength(1);
    } finally {
      await close();
    }
  });

  test("unmuting a topic re-arms its countdown", async () => {
    await expectUnmuteCountdown(
      {
        seed: async (pi, fake) => {
          const now = Date.now();
          pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "create", id: "t1", title: "Storage", at: now } });
          pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "reply", id: "t1", text: "status?", at: now } });
          await pi.handlers.get("session_start")!({}, fake.ctx);
        },
      },
      "t1",
      "TOPIC",
    );
  });

  test("unmuting a plan re-arms its countdown", async () => {
    await expectUnmuteCountdown(
      {
        seed: async (pi, fake) => {
          const now = Date.now();
          pi.entries.push({
            customType: EVENT_TYPE,
            data: { v: 1, kind: "create", id: "t1", title: "Auth", plan: { path: "local://auth-plan.md" }, at: now },
          });
          pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "reply", id: "t1", text: "status?", at: now } });
          await pi.handlers.get("session_start")!({}, fake.ctx);
        },
      },
      "t1",
      "PLAN",
    );
  });

  test("unmuting a QUESTION re-arms its countdown", async () => {
    await expectUnmuteCountdown(
      {
        seed: async (pi, fake) => {
          const now = Date.now();
          pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "create", id: "t1", title: "Parent", at: now } });
          pi.entries.push({
            customType: EVENT_TYPE,
            data: {
              v: 1,
              kind: "post",
              id: "t1",
              text: "Question",
              html: '<form><input name="answer" /></form>',
              at: now,
            },
          });
          pi.entries.push({
            customType: EVENT_TYPE,
            data: { v: 1, kind: "question", id: "t2", title: "Which?", parentId: "t1", field: "answer", label: "Which?", at: now },
          });
          pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "reply", id: "t2", text: "status?", at: now } });
          await pi.handlers.get("session_start")!({}, fake.ctx);
        },
      },
      "t2",
      "QUESTION",
    );
  });

  test("ctrl-t unmutes a restarted Oversight thread past historic forms, notices and director prose", async () => {
    const { pi, deps, view, close } = await openBoard({
      idle: true,
      seed: async (pi, fake) => {
        const now = Date.now();
        pi.entries.push({
          customType: EVENT_TYPE,
          data: { v: 1, kind: "create", id: "t1", title: "General", oversight: true, at: now - 60_000 },
        });
        // An answered historic form is replayed from its operator data answer, not an answered flag.
        pi.entries.push({
          customType: EVENT_TYPE,
          data: {
            v: 1,
            kind: "post",
            id: "t1",
            text: "Which next?",
            html: '<form><label><input type="radio" name="next" value="diff"> diff</label></form>',
            at: now - 50_000,
          },
        });
        pi.entries.push({
          customType: EVENT_TYPE,
          data: { v: 1, kind: "reply", id: "t1", text: "User answers", data: { next: "diff" }, at: now - 40_000 },
        });
        pi.entries.push({
          customType: EVENT_TYPE,
          data: { v: 1, kind: "reply", id: "t1", text: "status?", at: now - 30_000 },
        });
        // The Director's mirrored prose settles the turn; notices after it speak for neither side.
        pi.entries.push({
          customType: EVENT_TYPE,
          data: { v: 1, kind: "post", id: "t1", text: "Working on it.", at: now - 20_000 },
        });
        pi.entries.push({
          customType: EVENT_TYPE,
          data: { v: 1, kind: "advisor", id: "t1", text: "Advisor note.", at: now - 15_000 },
        });
        pi.entries.push({
          customType: EVENT_TYPE,
          data: {
            v: 1,
            kind: "post",
            id: "t1",
            text: "budget warning · 24s/30s clock",
            label: "Budget",
            notice: "budget",
            at: now - 10_000,
          },
        });
        pi.entries.push({
          customType: EVENT_TYPE,
          data: { v: 1, kind: "deadline", id: "t1", muted: true, at: now - 5_000 },
        });
        await pi.handlers.get("session_start")!({}, fake.ctx);
      },
    });
    try {
      view.reveal("t1", "input");
      expect(deps.updateCountdown?.("t1")).toBeUndefined();
      expect(plain(view.render(160).join("\n"))).not.toMatch(/\[t1\] 00:\d\d/);
      view.handleInput("\x14");
      const unmuted = plain(view.render(160).join("\n"));
      expect(unmuted).toContain("ViBoard: update countdown on for t1.");
      expect(deps.board().threads.get("t1")!.deadlineMuted).toBeUndefined();
      expect(deps.updateCountdown?.("t1")).toBeLessThanOrEqual(30_000);
      expect(deps.updateCountdown?.("t1")).toBeGreaterThan(29_000);
      expect(unmuted).toMatch(/\[t1\] 00:30 [^\n]*OVERSIGHT/);
      await tick(1_000);
      expect(deps.updateCountdown?.("t1")).toBeLessThanOrEqual(29_000);
      expect(deps.updateCountdown?.("t1")).toBeGreaterThan(28_000);
      expect(plain(view.render(160).join("\n"))).toMatch(/\[t1\] 00:29 [^\n]*OVERSIGHT/);
      await tick(29_000);
      expect(nudges(pi)).toHaveLength(1);
      expect(nudges(pi)[0]!.text).toContain('t1 "General"');
      view.handleInput("\x14");
      expect(plain(view.render(160).join("\n"))).toContain("ViBoard: update countdown off for t1.");
      expect(deps.board().threads.get("t1")!.deadlineMuted).toBe(true);
      expect(deps.updateCountdown?.("t1")).toBeUndefined();
      expect(plain(view.render(160).join("\n"))).not.toMatch(/\[t1\] 00:\d\d/);
      await tick(700_000);
      expect(nudges(pi)).toHaveLength(1);
    } finally {
      await close();
    }
  });

  test("a director post re-anchors a persistent unmute countdown at successive cadence", async () => {
    const { pi, fake, deps, view, close } = await openBoard({
      idle: true,
      seed: async (pi, fake) => {
        const now = Date.now();
        pi.entries.push({
          customType: EVENT_TYPE,
          data: { v: 1, kind: "create", id: "t1", title: "General", oversight: true, at: now - 20_000 },
        });
        pi.entries.push({
          customType: EVENT_TYPE,
          data: { v: 1, kind: "reply", id: "t1", text: "status?", at: now - 10_000 },
        });
        pi.entries.push({
          customType: EVENT_TYPE,
          data: { v: 1, kind: "post", id: "t1", text: "Working on it.", at: now - 5_000 },
        });
        pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "deadline", id: "t1", muted: true, at: now } });
        await pi.handlers.get("session_start")!({}, fake.ctx);
      },
    });
    try {
      view.reveal("t1", "input");
      view.handleInput("\x14");
      expect(deps.updateCountdown?.("t1")).toBeGreaterThan(29_000);
      expect(deps.updateCountdown?.("t1")).toBeLessThanOrEqual(30_000);
      await tick(1_000);
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await viboardTool(pi).execute("p1", { action: "post", thread: "t1", text: "Done." }, undefined, undefined, fake.ctx);
      await tick(0);
      // The unmute stays on; the newer post re-anchors it at the successive 300 s cadence.
      expect(deps.board().threads.get("t1")!.deadlineUnmutedAt).toBeDefined();
      expect(deps.updateCountdown?.("t1")).toBeGreaterThan(299_000);
      expect(deps.updateCountdown?.("t1")).toBeLessThanOrEqual(300_000);
      // The countdown stays visible, so the 1 s clock keeps repainting the board.
      const before = fake.renders;
      await tick(1_000);
      expect(fake.renders).toBeGreaterThan(before);
      expect(deps.updateCountdown?.("t1")).toBeLessThanOrEqual(299_000);
      expect(deps.updateCountdown?.("t1")).toBeGreaterThan(298_000);
      // A settled wait always nudges: it fires at five minutes despite the default turn successive mode.
      await tick(299_000);
      expect(nudges(pi)).toHaveLength(1);
      // Muting stops the countdown and the clock.
      view.handleInput("\x14");
      expect(deps.updateCountdown?.("t1")).toBeUndefined();
      const afterMute = fake.renders;
      await tick(60_000);
      expect(fake.renders).toBe(afterMute);
    } finally {
      await close();
    }
  });

  test("an unmute countdown survives the director turn ending after a post", async () => {
    const { pi, fake, deps, view, close } = await openBoard({
      seed: async (pi, fake) => {
        const now = Date.now();
        pi.entries.push({
          customType: EVENT_TYPE,
          data: { v: 1, kind: "create", id: "t1", title: "General", oversight: true, at: now - 20_000 },
        });
        pi.entries.push({
          customType: EVENT_TYPE,
          data: { v: 1, kind: "reply", id: "t1", text: "status?", at: now - 10_000 },
        });
        pi.entries.push({
          customType: EVENT_TYPE,
          data: { v: 1, kind: "post", id: "t1", text: "Working on it.", at: now - 5_000 },
        });
        pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "deadline", id: "t1", muted: true, at: now } });
        await pi.handlers.get("session_start")!({}, fake.ctx);
      },
    });
    try {
      view.reveal("t1", "input");
      view.handleInput("\x14");
      expect(deps.updateCountdown?.("t1")).toBeGreaterThan(29_000);
      await tick(1_000);
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await viboardTool(pi).execute("p1", { action: "post", thread: "t1", text: "Done." }, undefined, undefined, fake.ctx);
      await tick(0);
      // While the turn runs the post is live, so the thread is not settled yet.
      expect(deps.updateCountdown?.("t1")).toBeGreaterThan(299_000);
      expect(deps.updateCountdown?.("t1")).toBeLessThanOrEqual(300_000);
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await tick(0);
      // Ending the turn settles the thread, but the explicit unmute keeps the wait counting.
      expect(deps.board().threads.get("t1")!.deadlineUnmutedAt).toBeDefined();
      expect(deps.updateCountdown?.("t1")).toBeGreaterThan(299_000);
      expect(deps.updateCountdown?.("t1")).toBeLessThanOrEqual(300_000);
      const before = fake.renders;
      await tick(1_000);
      expect(fake.renders).toBeGreaterThan(before);
      expect(deps.updateCountdown?.("t1")).toBeLessThanOrEqual(299_000);
      expect(deps.updateCountdown?.("t1")).toBeGreaterThan(298_000);
      // The settled wait is a nudge, not a turn block: it fires at the successive five minutes.
      await tick(299_000);
      expect(nudges(pi)).toHaveLength(1);
    } finally {
      await close();
    }
  });

  test("unmuting a thread with no countdown due says so instead of claiming a timer", async () => {
    const { deps, view, close } = await openBoard({
      seed: async (pi, fake) => {
        pi.entries.push({
          customType: EVENT_TYPE,
          data: { v: 1, kind: "open", id: "t1", title: "Scope", text: "SATA or NVMe", at: Date.now() },
        });
        await pi.handlers.get("session_start")!({}, fake.ctx);
      },
    });
    try {
      view.reveal("t1", "input");
      view.render(160);
      view.handleInput("\x14");
      expect(deps.updateCountdown?.("t1")).toBeUndefined();
      view.handleInput("\x14");
      const frame = plain(view.render(160).join("\n"));
      expect(frame).toContain("ViBoard: update countdown on for t1; no countdown is due.");
      expect(deps.board().threads.get("t1")!.deadlineMuted).toBeUndefined();
      expect(deps.updateCountdown?.("t1")).toBeUndefined();
    } finally {
      await close();
    }
  });

  test("a muted thread stays silent in a turn-mode deadline block", async () => {
    const { pi, fake, deps, close } = await openBoard({
      settings: async () => ({
        initialReplyDeadlineMode: "turn",
        successiveReplyDeadlineMode: "turn",
      }),
      seed: (pi, fake) => operatorThread(pi, fake),
    });
    expect(deps.toggleDeadlines?.("t1")).toBe(true);
    await tick(30_000);
    expect(await deadlineBlocks(pi, fake.ctx)).toHaveLength(0);
    expect(deps.toggleDeadlines?.("t1")).toBe(false);
    expect(await deadlineBlocks(pi, fake.ctx)).toHaveLength(1);
    await close();
  });

  test("a muted thread stays muted across a session reload", async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: (pi, fake) => operatorThread(pi, fake),
    });
    expect(deps.toggleDeadlines?.("t1")).toBe(true);
    await pi.handlers.get("session_start")!({}, fake.ctx);
    expect(deps.updateCountdown?.("t1")).toBeUndefined();
    expect(rebuildBoard(fake.ctx.sessionManager.getBranch()).threads.get("t1")!.deadlineMuted).toBe(true);
    await close();
  });

  test("toggleDeadlines ignores a Worker or unknown thread without writing", async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: (pi, fake) => operatorThread(pi, fake),
    });
    const before = pi.entries.length;
    expect(deps.toggleDeadlines?.("0-Explore")).toBeUndefined();
    expect(deps.toggleDeadlines?.("t99")).toBeUndefined();
    expect(pi.entries).toHaveLength(before);
    await close();
  });

  test("a board without a countdown arms no clock tick", async () => {
    const { fake, close } = await openBoard({
      seed: async (pi, fake) => {
        pi.entries.push({
          customType: EVENT_TYPE,
          data: { v: 1, kind: "open", id: "t1", title: "Scope", text: "SATA or NVMe", at: Date.now() },
        });
        await pi.handlers.get("session_start")!({}, fake.ctx);
      },
    });
    // Only the board's 1s meter refresh is armed; no countdown clock ticks.
    expect(fake.timers.size).toBe(1);
    const before = fake.renders;
    await tick(60_000);
    expect(fake.renders).toBe(before);
    await close();
  });

  test("the countdown tick never postpones the deadline nudge", async () => {
    const { pi, close } = await openBoard({
      settings: async () => ({ successiveReplyDeadlineMode: "nudge" }),
      seed: (pi, fake) => operatorThread(pi, fake),
    });
    // Thirty clock ticks run before the nudge; the nudge still lands on its own second.
    await tick(29_000);
    expect(nudges(pi)).toHaveLength(0);
    await tick(1_000);
    expect(nudges(pi)).toHaveLength(1);
    await close();
  });

  test("zero deadlines never nudge or block", async () => {
    const { pi, tool, fake } = setup({
      settings: async () => ({
        initialReplyDeadlineSeconds: 0,
        successiveReplyDeadlineSeconds: 0,
        hardUpdateDeadlineSeconds: 0,
      }),
    });
    await operatorThread(pi, fake);
    await tick(60 * 60_000);
    expect(nudges(pi)).toHaveLength(0);
    expect(fake.timers.size).toBe(0);
    expect(await deadlineBlocks(pi, fake.ctx)).toHaveLength(0);
    // The reminder also stops once the agent posts.
    await tool.execute("1", { action: "post", thread: "t1", text: "On it." }, undefined, undefined, fake.ctx);
    expect(await deadlineBlocks(pi, fake.ctx)).toHaveLength(0);
  });

  test("stored responseDeadlineMinutes drives the later reminders", async () => {
    const { pi, fake } = setup({
      settings: async () => ({ responseDeadlineMinutes: 2, successiveReplyDeadlineMode: "nudge" }),
    });
    await operatorThread(pi, fake);
    await tick(30_000);
    expect(nudges(pi)).toHaveLength(1);
    await tick(2 * 60_000 - 1);
    expect(nudges(pi)).toHaveLength(1);
    await tick(1);
    expect(nudges(pi)).toHaveLength(2);
  });

  test("closing the thread clears its timer and stops the reminder", async () => {
    const { pi, fake, deps, close } = await openBoard({ seed: (pi, fake) => operatorThread(pi, fake) });
    await close();
    expect(fake.timers.size).toBe(1);
    await viboardTool(pi).execute("1", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(await deps.sendForm("t1", { close_request: "close" })).toEqual({ ok: true });
    await tick(0);
    expect(fake.timers.size).toBe(0);
    await tick(60 * 60_000);
    expect(nudges(pi)).toHaveLength(0);
  });

  test("a thread waiting on the operator is never named", async () => {
    const { pi, fake } = setup();
    pi.entries.push({
      customType: EVENT_TYPE,
      data: { v: 1, kind: "open", id: "t1", title: "Which?", text: "question", at: Date.now() - 30 * 60_000 },
    });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    await tick(60 * 60_000);
    expect(nudges(pi)).toHaveLength(0);
    expect(await deadlineBlocks(pi, fake.ctx)).toHaveLength(0);
  });
});

describe("session rename", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** One assistant turn: start, a usage-bearing reply, and the loop's end, then the rename's microtasks. */
  async function assistantTurn(pi: FakePi, fake: FakeCtx, output = 20): Promise<void> {
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("message_end")!(
      {
        message: {
          role: "assistant",
          usage: {
            input: 10,
            output,
            cacheWrite: 0,
            cacheRead: 0,
            cost: { total: 0 },
            reasoningTokens: 0,
          },
          stopReason: "stop",
          completedAt: Date.now(),
        },
      },
      fake.ctx,
    );
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    for (let step = 0; step < 10; step += 1) await Promise.resolve();
  }

  /** One LLM turn of a session that keeps working: the loop's `agent_end` never arrives. */
  async function workingTurn(pi: FakePi, fake: FakeCtx, output = 20): Promise<void> {
    const message = {
      role: "assistant",
      usage: { input: 10, output, cacheWrite: 0, cacheRead: 0, cost: { total: 0 }, reasoningTokens: 0 },
      stopReason: "stop",
      completedAt: Date.now(),
    };
    await pi.handlers.get("message_end")!({ message }, fake.ctx);
    await pi.handlers.get("turn_end")!({ turnIndex: 0, message, toolResults: [] }, fake.ctx);
    for (let step = 0; step < 10; step += 1) await Promise.resolve();
  }

  /** `sessionTitleFrom` drops the quoting, markdown, and trailing period. */
  const titleReply = { replyText: '  "**Deadline gate.**"\nBecause the gate moved.' };

  test("the rename waits for the interval and lands on the next turn", async () => {
    const prompts: string[] = [];
    let asked = 0;
    const { pi, fake } = setup({
      ephemeral: async request => {
        prompts.push(request.promptText);
        return { replyText: `Deadline gate ${(asked += 1)}` };
      },
    });
    await assistantTurn(pi, fake);
    // A turn before the interval, then the first turn after exactly 300s.
    vi.advanceTimersByTime(299_000);
    await assistantTurn(pi, fake);
    expect(pi.sessionRenames).toEqual([]);
    vi.advanceTimersByTime(1_000);
    await assistantTurn(pi, fake);
    expect(pi.sessionRenames).toEqual(["Deadline gate 1"]);
    // The interval counts from that rename, so the next one waits again.
    vi.advanceTimersByTime(299_000);
    await assistantTurn(pi, fake);
    expect(pi.sessionRenames).toHaveLength(1);
    vi.advanceTimersByTime(1_000);
    await assistantTurn(pi, fake);
    expect(pi.sessionRenames).toEqual(["Deadline gate 1", "Deadline gate 2"]);
    expect(prompts[0]).toBe(sessionTitlePrompt(""));
    // The live title is never in the ask, not even in the avoid list: the echo check covers it.
    expect(prompts[1]).toBe(sessionTitlePrompt(""));
    expect(prompts[1]).not.toContain("Deadline gate 1");
  });

  test("a session that keeps working renames without ever reaching agent end", async () => {
    let asked = 0;
    const { pi, fake } = setup({
      settings: async () => ({ sessionRenameSeconds: 60 }),
      ephemeral: async () => ({ replyText: `Work item ${(asked += 1)}` }),
    });
    vi.advanceTimersByTime(59_000);
    await workingTurn(pi, fake);
    expect(pi.sessionRenames).toEqual([]);
    // A continuation turn past the interval names the session even though the loop never ends.
    vi.advanceTimersByTime(1_000);
    await workingTurn(pi, fake);
    expect(asked).toBe(1);
    expect(pi.sessionRenames).toEqual(["Work item 1"]);
    // The interval restarts from the landed rename, mid-loop as well.
    vi.advanceTimersByTime(59_000);
    await workingTurn(pi, fake);
    expect(asked).toBe(1);
    vi.advanceTimersByTime(1_000);
    await workingTurn(pi, fake);
    expect(pi.sessionRenames).toEqual(["Work item 1", "Work item 2"]);
  });

  test("one turn's turn end and loop end share a single rename", async () => {
    let asked = 0;
    const { pi, fake } = setup({
      settings: async () => ({ sessionRenameSeconds: 1 }),
      ephemeral: async () => ({ replyText: `Work item ${(asked += 1)}` }),
    });
    vi.advanceTimersByTime(1_000);
    await workingTurn(pi, fake);
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    for (let step = 0; step < 10; step += 1) await Promise.resolve();
    expect(asked).toBe(1);
    expect(pi.sessionRenames).toEqual(["Work item 1"]);
  });

  test("a mid-loop turn with no assistant output never renames", async () => {
    const { pi, fake } = setup({ settings: async () => ({ sessionRenameSeconds: 1 }), ephemeral: async () => titleReply });
    vi.advanceTimersByTime(1_000);
    await workingTurn(pi, fake, 0);
    expect(pi.sessionRenames).toEqual([]);
    await workingTurn(pi, fake);
    expect(pi.sessionRenames).toEqual(["Deadline gate"]);
  });

  test("a custom interval renames at that many seconds and again after the same wait", async () => {
    let asked = 0;
    const { pi, fake } = setup({
      settings: async () => ({ sessionRenameSeconds: 60 }),
      ephemeral: async () => ({ replyText: `Work item ${(asked += 1)}` }),
    });
    await assistantTurn(pi, fake);
    vi.advanceTimersByTime(59_000);
    await assistantTurn(pi, fake);
    expect(pi.sessionRenames).toEqual([]);
    vi.advanceTimersByTime(1_000);
    await assistantTurn(pi, fake);
    expect(pi.sessionRenames).toEqual(["Work item 1"]);
    vi.advanceTimersByTime(59_000);
    await assistantTurn(pi, fake);
    expect(pi.sessionRenames).toHaveLength(1);
    vi.advanceTimersByTime(1_000);
    await assistantTurn(pi, fake);
    expect(pi.sessionRenames).toEqual(["Work item 1", "Work item 2"]);
  });

  test("zero never renames", async () => {
    const { pi, fake } = setup({ settings: async () => ({ sessionRenameSeconds: 0 }), ephemeral: async () => titleReply });
    for (let turn = 0; turn < 5; turn += 1) {
      await assistantTurn(pi, fake);
      vi.advanceTimersByTime(24 * 60 * 60_000);
    }
    expect(pi.sessionRenames).toEqual([]);
  });

  test("a turn with no assistant output never renames", async () => {
    const { pi, fake } = setup({ ephemeral: async () => titleReply });
    await assistantTurn(pi, fake);
    vi.advanceTimersByTime(300_000);
    await assistantTurn(pi, fake, 0);
    expect(pi.sessionRenames).toEqual([]);
    // The clock kept running, so the next real turn renames.
    await assistantTurn(pi, fake);
    expect(pi.sessionRenames).toEqual(["Deadline gate"]);
  });

  test("a reload restarts the interval", async () => {
    const { pi, fake } = setup({ ephemeral: async () => titleReply });
    await assistantTurn(pi, fake);
    vi.advanceTimersByTime(299_000);
    await pi.handlers.get("session_start")!({}, fake.ctx);
    await assistantTurn(pi, fake);
    expect(pi.sessionRenames).toEqual([]);
    vi.advanceTimersByTime(299_000);
    await assistantTurn(pi, fake);
    expect(pi.sessionRenames).toEqual([]);
    vi.advanceTimersByTime(1_000);
    await assistantTurn(pi, fake);
    expect(pi.sessionRenames).toEqual(["Deadline gate"]);
  });

  test("a title the session already carries is not written again", async () => {
    const { pi, fake } = setup({ settings: async () => ({ sessionRenameSeconds: 1 }), ephemeral: async () => titleReply });
    vi.advanceTimersByTime(1_000);
    await assistantTurn(pi, fake);
    expect(pi.sessionRenames).toEqual(["Deadline gate"]);
    vi.advanceTimersByTime(1_000);
    await assistantTurn(pi, fake);
    expect(pi.sessionRenames).toHaveLength(1);
  });

  test("the rename prompt carries only the recent window and none of the old title", async () => {
    const prompts: string[] = [];
    const { pi, fake } = setup({
      sessionName: "Old hand-picked name",
      settings: async () => ({ sessionRenameSeconds: 1 }),
      ephemeral: async request => {
        prompts.push(request.promptText);
        return { replyText: "Recent window work" };
      },
    });
    for (let step = 0; step < 12; step += 1) {
      pi.transcript.push({ role: step % 2 === 0 ? "user" : "assistant", text: `turn ${step}` });
    }
    await pi.handlers.get("session_start")!({}, fake.ctx);
    vi.advanceTimersByTime(1_000);
    await assistantTurn(pi, fake);
    const prompt = prompts[0]!;
    expect(prompt).toContain("turn 11");
    expect(prompt).toContain("turn 2");
    // Only the newest ten messages: the older turns stay out of the ask.
    expect(prompt).not.toContain("turn 1:");
    expect(prompt).not.toContain("turn 0");
    // The current name is never in the prompt: a model handed its live title copies it back.
    expect(prompt).not.toContain("Old hand-picked name");
    expect(prompt.endsWith(SESSION_TITLE_PROMPT)).toBe(true);
    expect(prompt.length).toBeLessThan(4_000 + SESSION_TITLE_PROMPT.length + 120);
    expect(pi.sessionRenames).toEqual(["Recent window work"]);
  });

  test("an echoed title is not written and the interval keeps retrying", async () => {
    let asked = 0;
    const { pi, fake } = setup({
      sessionName: "ViBoard chrome, costs and timers",
      settings: async () => ({ sessionRenameSeconds: 1 }),
      ephemeral: async () => {
        asked += 1;
        return { replyText: "ViBoard chrome, costs and timers" };
      },
    });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    vi.advanceTimersByTime(1_000);
    await assistantTurn(pi, fake);
    expect(asked).toBe(1);
    expect(pi.sessionRenames).toEqual([]);
    expect(pi.logger.debug.filter(message => message.includes("repeats an earlier name"))).toHaveLength(1);
    // Nothing landed, so the interval was not spent: the next turn asks again.
    await assistantTurn(pi, fake);
    expect(asked).toBe(2);
    expect(pi.sessionRenames).toEqual([]);
  });

  test("an older name this session carried is rejected, a new one is written once", async () => {
    const replies = ["Alpha window work", "Beta window work", "Alpha window work"];
    let asked = 0;
    const { pi, fake } = setup({
      settings: async () => ({ sessionRenameSeconds: 1 }),
      ephemeral: async () => ({ replyText: replies[asked++]! }),
    });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    vi.advanceTimersByTime(1_000);
    await assistantTurn(pi, fake);
    expect(pi.sessionRenames).toEqual(["Alpha window work"]);
    vi.advanceTimersByTime(1_000);
    await assistantTurn(pi, fake);
    expect(pi.sessionRenames).toEqual(["Alpha window work", "Beta window work"]);
    vi.advanceTimersByTime(1_000);
    await assistantTurn(pi, fake);
    // "Alpha window work" is not the current name, but this session already carried it: an echo.
    expect(asked).toBe(3);
    expect(pi.sessionRenames).toEqual(["Alpha window work", "Beta window work"]);
    expect(pi.logger.debug.filter(message => message.includes("repeats an earlier name"))).toHaveLength(1);
  });

  test("older names are listed to avoid, the live title never is", async () => {
    const prompts: string[] = [];
    const replies = ["Alpha window work", "Beta window work", "Gamma window work"];
    let asked = 0;
    const { pi, fake } = setup({
      settings: async () => ({ sessionRenameSeconds: 1 }),
      ephemeral: async request => {
        prompts.push(request.promptText);
        return { replyText: replies[asked++]! };
      },
    });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    for (let turn = 0; turn < 3; turn += 1) {
      vi.advanceTimersByTime(1_000);
      await assistantTurn(pi, fake);
    }
    expect(pi.sessionRenames).toEqual(replies);
    // The third ask lists the earlier title to avoid; the live one is left out of the ask entirely.
    expect(prompts[2]).toContain("Titles this session already used");
    expect(prompts[2]).toContain("- Alpha window work");
    expect(prompts[2]).not.toContain("Beta window work");
  });

  test("two echoes widen the ask and a new name lands on the next boundary", async () => {
    const prompts: string[] = [];
    const replies = ["Seeded name", "seeded  name", "Distinct new work"];
    let asked = 0;
    const { pi, fake } = setup({
      sessionName: "Seeded name",
      settings: async () => ({ sessionRenameSeconds: 1 }),
      ephemeral: async request => {
        prompts.push(request.promptText);
        return { replyText: replies[asked++]! };
      },
    });
    for (let step = 0; step < 20; step += 1) {
      pi.transcript.push({ role: step % 2 === 0 ? "user" : "assistant", text: `turn ${step}` });
    }
    await pi.handlers.get("session_start")!({}, fake.ctx);
    // The narrow ask keeps the newest ten rows.
    vi.advanceTimersByTime(1_000);
    await assistantTurn(pi, fake);
    expect(prompts[0]).toContain("Operator: turn 18");
    expect(prompts[0]).not.toContain("Operator: turn 2\n");
    // Two echoes change nothing and do not spend the interval: each next boundary asks again.
    await assistantTurn(pi, fake);
    await assistantTurn(pi, fake);
    expect(asked).toBe(3);
    expect(pi.sessionRenames).toEqual(["Distinct new work"]);
    // The second rejection onward widened the window, so older work is visible again.
    expect(prompts[0]).not.toContain("Operator: turn 2\n");
    expect(prompts[2]).toContain("Operator: turn 2\n");
    expect(prompts[2]!.length).toBeGreaterThan(prompts[0]!.length);
    expect(
      pi.logger.debug.filter(message => message.includes("repeats an earlier name")),
    ).toEqual([
      'ViBoard: session title "Seeded name" repeats an earlier name; not written (1 in a row).',
      'ViBoard: session title "seeded name" repeats an earlier name; not written (2 in a row).',
    ]);
  });

  test("card-format labels from the host's status card are rejected, not written", async () => {
    const replies = [
      "\u{f030c} KEY: Fix missing ctrl-u hint in status bar",
      "\u{f0318} COMMIT: Commit chrome and spend work",
      "Fix the missing ctrl-u hint",
    ];
    let asked = 0;
    const { pi, fake } = setup({
      settings: async () => ({ sessionRenameSeconds: 1 }),
      ephemeral: async () => ({ replyText: replies[asked++]! }),
    });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    for (let turn = 0; turn < 3; turn += 1) {
      vi.advanceTimersByTime(1_000);
      await assistantTurn(pi, fake);
    }
    // The two card labels never land; the third, an ordinary name, does.
    expect(asked).toBe(3);
    expect(pi.sessionRenames).toEqual(["Fix the missing ctrl-u hint"]);
    expect(pi.logger.debug.filter(message => message.includes("is a card-format label"))).toEqual([
      'ViBoard: session title "KEY: Fix missing ctrl-u hint in status bar" is a card-format label, not a name; not written (1 in a row).',
      'ViBoard: session title "COMMIT: Commit chrome and spend work" is a card-format label, not a name; not written (2 in a row).',
    ]);
  });

  test("a leading card glyph is stripped from an otherwise good title", async () => {
    const { pi, fake } = setup({
      settings: async () => ({ sessionRenameSeconds: 1 }),
      ephemeral: async () => ({ replyText: "\u{f030c} Fix ctrl-u hint" }),
    });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    vi.advanceTimersByTime(1_000);
    await assistantTurn(pi, fake);
    expect(pi.sessionRenames).toEqual(["Fix ctrl-u hint"]);
  });

  test("an all-caps name without a colon is still a name", async () => {
    const { pi, fake } = setup({
      settings: async () => ({ sessionRenameSeconds: 1 }),
      ephemeral: async () => ({ replyText: "HTTP CACHE HIT" }),
    });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    vi.advanceTimersByTime(1_000);
    await assistantTurn(pi, fake);
    expect(pi.sessionRenames).toEqual(["HTTP CACHE HIT"]);
  });

  test("a name the operator set is overwritten while ViBoard is active", async () => {
    const { pi, fake } = setup({
      sessionName: "Hand-picked name",
      settings: async () => ({ sessionRenameSeconds: 1 }),
      ephemeral: async () => ({ replyText: "Fresh recent work" }),
    });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    vi.advanceTimersByTime(1_000);
    await assistantTurn(pi, fake);
    expect(pi.sessionRenames).toEqual(["Fresh recent work"]);
  });

  test("a write the host does not land does not restart the interval", async () => {
    let asked = 0;
    const { pi, fake } = setup({
      settings: async () => ({ sessionRenameSeconds: 1 }),
      ephemeral: async () => {
        asked += 1;
        return { replyText: "Never landed" };
      },
    });
    pi.api.setSessionName = async () => {};
    await pi.handlers.get("session_start")!({}, fake.ctx);
    vi.advanceTimersByTime(1_000);
    await assistantTurn(pi, fake);
    expect(asked).toBe(1);
    // The read-back never shows the candidate, so the next turn retries instead of waiting an interval.
    await assistantTurn(pi, fake);
    expect(asked).toBe(2);
    expect(pi.sessionRenames).toEqual([]);
  });

  test("a host without side turns keeps the session name", async () => {
    const { pi, fake } = setup({ settings: async () => ({ sessionRenameSeconds: 1 }) });
    vi.advanceTimersByTime(1_000);
    await assistantTurn(pi, fake);
    expect(pi.sessionRenames).toEqual([]);
  });

  test("a side turn with no title retries at the next turn instead of spending the interval", async () => {
    let asked = 0;
    const { pi, fake } = setup({
      settings: async () => ({ sessionRenameSeconds: 60 }),
      ephemeral: async () => ({ replyText: asked++ === 0 ? "   \n " : "Deadline gate" }),
    });
    await assistantTurn(pi, fake);
    vi.advanceTimersByTime(60_000);
    await assistantTurn(pi, fake);
    expect(asked).toBe(1);
    expect(pi.sessionRenames).toEqual([]);
    // Still due: the empty reply left the clock alone, so the very next turn asks again.
    await assistantTurn(pi, fake);
    expect(asked).toBe(2);
    expect(pi.sessionRenames).toEqual(["Deadline gate"]);
    // The landed rename is what restarts the interval.
    vi.advanceTimersByTime(59_000);
    await assistantTurn(pi, fake);
    expect(asked).toBe(2);
  });

  test("a failing side turn is logged once and retried on the next turn", async () => {
    let attempts = 0;
    const { pi, fake } = setup({
      settings: async () => ({ sessionRenameSeconds: 60 }),
      ephemeral: async () => {
        attempts += 1;
        if (attempts < 3) throw new Error("model offline");
        return { replyText: "Deadline gate" };
      },
    });
    await assistantTurn(pi, fake);
    vi.advanceTimersByTime(60_000);
    await assistantTurn(pi, fake);
    expect(pi.logger.warn.filter(message => message.includes("could not rename"))).toHaveLength(1);
    await assistantTurn(pi, fake);
    expect(pi.logger.warn.filter(message => message.includes("could not rename"))).toHaveLength(1);
    expect(pi.sessionRenames).toEqual([]);
    await assistantTurn(pi, fake);
    expect(pi.sessionRenames).toEqual(["Deadline gate"]);
  });

  test("a rename repaints the open board so its strip shows the new name", async () => {
    const release = Promise.withResolvers<undefined>();
    let view: BoardView | undefined;
    const { pi, fake, command } = setup({
      settings: async () => ({ sessionRenameSeconds: 1 }),
      ephemeral: async () => ({ replyText: "Deadline gate" }),
      actions: [
        async driven => {
          view = driven.view;
          driven.view.render(120);
          return await release.promise;
        },
      ],
    });
    let rendersAtWrite = -1;
    const write = pi.api.setSessionName;
    pi.api.setSessionName = async (name: string) => {
      rendersAtWrite = fake.renders;
      await write(name);
    };
    const opening = command.handler("Fresh topic", fake.ctx);
    for (let step = 0; step < 10; step += 1) await Promise.resolve();
    expect(view).toBeDefined();
    vi.advanceTimersByTime(1_000);
    await assistantTurn(pi, fake);
    expect(rendersAtWrite).toBeGreaterThanOrEqual(0);
    // The write lands after the turn's own repaint, so the board asks for another frame that
    // re-reads `sessionManager.getSessionName()` in its Input strip.
    expect(fake.renders).toBeGreaterThan(rendersAtWrite);
    release.resolve(undefined);
    await opening;
  });
});

describe("irc looking glass", () => {
  function lifecycle(
    status: string,
    id = "0-Explore",
    agent = "Explore",
    extra: Record<string, unknown> = {},
  ): unknown {
    return { id, agent, agentSource: "user", status, index: 0, ...extra };
  }

  function fakeIrcSession(): { session: IrcSession; send: (event: unknown) => void; listeners: () => number } {
    const entries = new Set<(event: AgentSessionEvent) => void>();
    return {
      session: {
        subscribe: listener => {
          entries.add(listener);
          return () => entries.delete(listener);
        },
      },
      send: event => {
        for (const listener of [...entries]) listener(event as AgentSessionEvent);
      },
      listeners: () => entries.size,
    };
  }

  /** Mirrors sort after the board groups: focus Threads and step down to the mirror card. */
  function selectMirror(view: BoardView): void {
    for (let step = 0; step < 4 && view.focus !== "threads"; step += 1) view.handleInput("\t");
    for (let step = 0; step < 4 && view.selectedThreadId !== "t3"; step += 1) view.handleInput("\x1b[B");
  }

  const mainMessage = (text: string): unknown => ({
    type: "message_end",
    message: { role: "user", content: [{ type: "text", text }] },
  });
  const agentMessage = (text: string): unknown => ({
    type: "message_end",
    message: { role: "assistant", content: [{ type: "text", text }] },
  });

  test("a started run paints a card and mirrors its session without session entries", async () => {
    const bus = fakeIrcSession();
    const { pi, fake, command } = setup({ ircSession: () => bus.session });
    let card = "";
    let mirrored = "";
    fake.actions.push(async ({ view }) => {
      pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
      expect(bus.listeners()).toBe(1);
      bus.send(mainMessage("Audit the auth flow"));
      bus.send(agentMessage("Reading src/auth.ts."));
      const lines = view.render(120);
      card = lines.join("\n");
      // Select the mirror to read its conversation.
      selectMirror(view);
expect(view.selectedThreadId).toBe("t3");
        mirrored = view.render(120).join("\n");
      expect(view.focus).not.toBe("input");
      return undefined;
    });
    await command.handler("Fresh", fake.ctx);
    expect(card).toContain("WORKER Audit the auth flow");
    expect(mirrored).toContain("Audit the auth flow");
    expect(mirrored).toContain("Reading src/auth.ts.");
    expect(mirrored).toContain("Director");
    expect(mirrored).toContain("WORKER Audit the auth flow");
    expect(mirrored).toContain("📁 /tmp/viboard");
    expect(mirrored).toContain("Steer this worker (via the director)");
    // Nothing about the run reaches the transcript: only the created board thread, TODO seed, and Oversight seed are stored.
    expect(pi.entries).toHaveLength(3);
    expect(JSON.stringify(pi.entries)).not.toContain("0-Explore");
  });

  test("a card shows the session name then the agent label, never the registry display name", async () => {
    // The registry's `displayName` is the agent definition label, not a session name: a
    // display-name read here would put `Registry Display` on the card instead of the run id.
    const registry = AgentRegistry.global();
    registry.register({ id: "pane-spacer", displayName: "Registry Display", kind: "sub", session: null });
    try {
      const bus = fakeIrcSession();
      const { pi, fake, command } = setup({ ircSession: () => bus.session });
      let card = "";
      let mirrored = "";
      fake.actions.push(async ({ view }) => {
        pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started", "pane-spacer", "task"));
        bus.send(mainMessage("Fix the pane gap"));
        card = view.render(120).join("\n");
        for (let step = 0; step < 4 && view.focus !== "threads"; step += 1) view.handleInput("\t");
        for (let step = 0; step < 4 && view.selectedThreadId !== "t2"; step += 1) view.handleInput("\x1b[B");
        mirrored = view.render(120).join("\n");
        return undefined;
      });
      await command.handler("Fresh", fake.ctx);
      expect(card).toContain("WORKER Fix the pane gap");
      expect(mirrored).toContain("WORKER Fix the pane gap");
      expect(card).not.toContain("Registry Display");
    } finally {
      registry.unregister("pane-spacer");
    }
  });

  test("an unnamed spawn keeps the agent label instead of the host-generated id", async () => {
    const bus = fakeIrcSession();
    const { pi, fake, command } = setup({ ircSession: () => bus.session });
    let card = "";
    fake.actions.push(async ({ view }) => {
      pi.handlers.get("tool_execution_start")!(
        {
          type: "tool_execution_start",
          toolCallId: "spawn-1",
          toolName: "vibe_spawn",
          args: { cli: "good", prompt: "Audit auth flow" },
        },
        fake.ctx,
      );
      pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started", "EasyPuma", "task"));
      bus.send(mainMessage("Audit auth flow"));
      pi.handlers.get("tool_execution_end")!(
        {
          type: "tool_execution_end",
          toolCallId: "spawn-1",
          toolName: "vibe_spawn",
          result: { details: { spawned: { id: "EasyPuma" } } },
          isError: false,
        },
        fake.ctx,
      );
      card = view.render(120).join("\n");
      return undefined;
    });
    await command.handler("Fresh", fake.ctx);
    expect(card).toContain("WORKER Audit auth flow");
    expect(card).not.toContain("EasyPuma");
  });

  test("a director-named spawn keeps its name on the card", async () => {
    const bus = fakeIrcSession();
    const { pi, fake, command } = setup({ ircSession: () => bus.session });
    let card = "";
    fake.actions.push(async ({ view }) => {
      pi.handlers.get("tool_execution_start")!(
        {
          type: "tool_execution_start",
          toolCallId: "spawn-1",
          toolName: "vibe_spawn",
          args: { cli: "good", name: "pane-spacer", prompt: "Fix pane" },
        },
        fake.ctx,
      );
      pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started", "pane-spacer", "task"));
      bus.send(mainMessage("Fix pane"));
      pi.handlers.get("tool_execution_end")!(
        {
          type: "tool_execution_end",
          toolCallId: "spawn-1",
          toolName: "vibe_spawn",
          result: { details: { spawned: { id: "pane-spacer" } } },
          isError: false,
        },
        fake.ctx,
      );
      card = view.render(160).join("\n");
      return undefined;
    });
    await command.handler("Fresh", fake.ctx);
    expect(card).toContain("WORKER pane-spacer task Fix");
  });

  test("a named viboard_spawn worker keeps its run id on the mirror card", async () => {
    const bus = fakeIrcSession();
    const { pi, fake, command } = setup({ ircSession: () => bus.session });
    let card = "";
    fake.actions.push(async ({ view }) => {
      pi.handlers.get("tool_execution_start")!(
        {
          type: "tool_execution_start",
          toolCallId: "spawn-1",
          toolName: "viboard_spawn",
          args: { task: "Fix pane", name: "Alpha" },
        },
        fake.ctx,
      );
      pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started", "run-9", "task"));
      bus.send(mainMessage("Fix pane"));
      pi.handlers.get("tool_execution_end")!(
        {
          type: "tool_execution_end",
          toolCallId: "spawn-1",
          toolName: "viboard_spawn",
          result: {
            details: {
              action: "spawn",
              id: "run-9",
              worker: { id: "run-9", agent: "task", jobId: "run-9-t1", state: "running" },
            },
          },
          isError: false,
        },
        fake.ctx,
      );
      card = view.render(120).join("\n");
      return undefined;
    });
    await command.handler("Fresh", fake.ctx);
    expect(card).toContain("WORKER run-9 task");
  });

  test("an unnamed single task shows the agent label instead of its generated id", async () => {
    const bus = fakeIrcSession();
    const { pi, fake, command } = setup({ ircSession: () => bus.session });
    let card = "";
    fake.actions.push(async ({ view }) => {
      pi.handlers.get("tool_execution_start")!(
        {
          type: "tool_execution_start",
          toolCallId: "task-1",
          toolName: "task",
          args: { task: "Audit auth flow" },
        },
        fake.ctx,
      );
      pi.emit(
        TASK_SUBAGENT_LIFECYCLE_CHANNEL,
        lifecycle("started", "EasyPuma", "task", { parentToolCallId: "task-1", index: 0 }),
      );
      bus.send(mainMessage("Audit auth flow"));
      pi.handlers.get("tool_execution_end")!(
        {
          type: "tool_execution_end",
          toolCallId: "task-1",
          toolName: "task",
          result: { details: { results: [{ id: "EasyPuma" }] } },
          isError: false,
        },
        fake.ctx,
      );
      card = view.render(120).join("\n");
      return undefined;
    });
    await command.handler("Fresh", fake.ctx);
    expect(card).toContain("WORKER Audit auth flow");
    expect(card).not.toContain("EasyPuma");
  });

  test("unnamed task arrays show the agent label for every run", async () => {
    const bus = fakeIrcSession();
    const { pi, fake, command } = setup({ ircSession: () => bus.session });
    let card = "";
    fake.actions.push(async ({ view }) => {
      pi.handlers.get("tool_execution_start")!(
        {
          type: "tool_execution_start",
          toolCallId: "tasks-1",
          toolName: "task",
          args: { tasks: [{ task: "Audit auth" }, { task: "Read rows" }] },
        },
        fake.ctx,
      );
      pi.emit(
        TASK_SUBAGENT_LIFECYCLE_CHANNEL,
        lifecycle("started", "0-First", "task", { parentToolCallId: "tasks-1", index: 0 }),
      );
      pi.emit(
        TASK_SUBAGENT_LIFECYCLE_CHANNEL,
        lifecycle("started", "0-Second", "task", { parentToolCallId: "tasks-1", index: 1 }),
      );
      pi.handlers.get("tool_execution_end")!(
        {
          type: "tool_execution_end",
          toolCallId: "tasks-1",
          toolName: "task",
          result: { details: { results: [{ id: "0-First" }, { id: "0-Second" }] } },
          isError: false,
        },
        fake.ctx,
      );
      card = view.render(120).join("\n");
      return undefined;
    });
    await command.handler("Fresh", fake.ctx);
    expect(card).toContain("WORKER Audit auth");
    expect(card).toContain("WORKER Read rows");
    expect(card.match(/WORKER /g)).toHaveLength(2);
    expect(card).not.toContain("0-First");
    expect(card).not.toContain("0-Second");
  });

  test("a named task keeps its director-supplied name on the card", async () => {
    const bus = fakeIrcSession();
    const { pi, fake, command } = setup({ ircSession: () => bus.session });
    let card = "";
    fake.actions.push(async ({ view }) => {
      pi.handlers.get("tool_execution_start")!(
        {
          type: "tool_execution_start",
          toolCallId: "task-named",
          toolName: "task",
          args: { task: "Fix pane", name: "pane-spacer" },
        },
        fake.ctx,
      );
      pi.emit(
        TASK_SUBAGENT_LIFECYCLE_CHANNEL,
        lifecycle("started", "pane-spacer", "task", { parentToolCallId: "task-named", index: 0 }),
      );
      bus.send(mainMessage("Fix pane"));
      pi.handlers.get("tool_execution_end")!(
        {
          type: "tool_execution_end",
          toolCallId: "task-named",
          toolName: "task",
          result: { details: { results: [{ id: "pane-spacer" }] } },
          isError: false,
        },
        fake.ctx,
      );
      card = view.render(160).join("\n");
      return undefined;
    });
    await command.handler("Fresh", fake.ctx);
    expect(card).toContain("WORKER pane-spacer task Fix");
  });

  test("a nested task with no main spawn call falls back to the agent label", async () => {
    const bus = fakeIrcSession();
    const { pi, fake, command } = setup({ ircSession: () => bus.session });
    let card = "";
    fake.actions.push(async ({ view }) => {
      pi.emit(
        TASK_SUBAGENT_LIFECYCLE_CHANNEL,
        lifecycle("started", "0-Nested", "task", { parentToolCallId: "worker-call-9", index: 0 }),
      );
      card = view.render(120).join("\n");
      return undefined;
    });
    await command.handler("Fresh", fake.ctx);
    expect(card).toContain("WORKER task");
    expect(card).not.toContain("0-Nested");
  });

  test("a started frame's description never becomes the card session name", async () => {
    const bus = fakeIrcSession();
    const { pi, fake, command } = setup({ ircSession: () => bus.session });
    let card = "";
    fake.actions.push(async ({ view }) => {
      pi.emit(
        TASK_SUBAGENT_LIFECYCLE_CHANNEL,
        lifecycle("started", "0-Described", "task", { description: "Quick audit label" }),
      );
      card = view.render(120).join("\n");
      return undefined;
    });
    await command.handler("Fresh", fake.ctx);
    expect(card).toContain("WORKER task");
    expect(card).not.toContain("Quick audit label");
    expect(card).not.toContain("0-Described");
  });

  test("one model side-turn names a mirror from its briefing and repaints", async () => {
    const bus = fakeIrcSession();
    let asked = 0;
    let card = "";
    const { pi, fake, command } = setup({
      ircSession: () => bus.session,
      ephemeral: async ({ promptText }) => {
        asked += 1;
        expect(promptText).toContain("Audit auth flow");
        return { replyText: '"Auth audit."' };
      },
    });
    fake.actions.push(async ({ view }) => {
      pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
      bus.send(mainMessage("Audit auth flow"));
      bus.send(mainMessage("A second briefing"));
      for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
      card = view.render(120).join("\n");
      return undefined;
    });
    await command.handler("Fresh", fake.ctx);
    expect(asked).toBe(1);
    expect(card).toContain("[t3] WORKER Audit auth flow");
    expect(card).not.toContain("starting…");
  });

  test("a failed side-turn keeps the briefing line and logs once", async () => {
    const bus = fakeIrcSession();
    let asked = 0;
    let card = "";
    const { pi, fake, command } = setup({
      ircSession: () => bus.session,
      ephemeral: async () => {
        asked += 1;
        throw new Error("side turn failed");
      },
    });
    fake.actions.push(async ({ view }) => {
      pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
      bus.send(mainMessage("Audit auth flow"));
      bus.send(mainMessage("Second briefing"));
      for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
      card = view.render(120).join("\n");
      return undefined;
    });
    await command.handler("Fresh", fake.ctx);
    expect(asked).toBe(1);
    expect(card).toContain("WORKER Audit auth flow");
    expect(pi.logger.warn.filter(message => message.includes("could not name Worker thread"))).toHaveLength(1);
  });

  test("an unnamed spawn derives its card name from the brief and calls no seam when the knob is off", async () => {
    let asked = 0;
    const { pi, fake, command } = setup({
      workerLabel: async () => {
        asked += 1;
        return "Model audit";
      },
    });
    let opening = "";
    let final = "";
    fake.actions.push(async ({ view }) => {
      pi.handlers.get("tool_execution_start")!(
        {
          type: "tool_execution_start",
          toolCallId: "spawn-1",
          toolName: "vibe_spawn",
          args: { cli: "good", prompt: "Audit auth flow" },
        },
        fake.ctx,
      );
      pi.emit(
        TASK_SUBAGENT_LIFECYCLE_CHANNEL,
        lifecycle("started", "EasyPuma", "task", { parentToolCallId: "spawn-1", index: 0 }),
      );
      opening = view.render(120).join("\n");
      pi.handlers.get("tool_execution_end")!(
        {
          type: "tool_execution_end",
          toolCallId: "spawn-1",
          toolName: "vibe_spawn",
          result: { details: { spawned: { id: "EasyPuma" } } },
          isError: false,
        },
        fake.ctx,
      );
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      final = view.render(120).join("\n");
      return undefined;
    });
    await command.handler("Fresh", fake.ctx);
    expect(opening).toContain("WORKER Audit auth flow");
    expect(final).toContain("WORKER Audit auth flow");
    expect(final).not.toContain("EasyPuma");
    expect(asked).toBe(0);
  });

  test("workerCardModelName upgrades the derived card name with the normalized widget reply", async () => {
    const bus = fakeIrcSession();
    let asked = 0;
    let briefSeen = "";
    const { pi, fake, command } = setup({
      ircSession: () => bus.session,
      settings: async () => ({ workerCardModelName: true }),
      workerLabel: async (_ctx, brief) => {
        asked += 1;
        briefSeen = brief;
        return "**Auth audit.**";
      },
    });
    let card = "";
    fake.actions.push(async ({ view }) => {
      pi.handlers.get("tool_execution_start")!(
        {
          type: "tool_execution_start",
          toolCallId: "spawn-1",
          toolName: "vibe_spawn",
          args: { cli: "good", prompt: "Audit auth flow" },
        },
        fake.ctx,
      );
      pi.emit(
        TASK_SUBAGENT_LIFECYCLE_CHANNEL,
        lifecycle("started", "EasyPuma", "task", { parentToolCallId: "spawn-1", index: 0 }),
      );
      bus.send(mainMessage("Audit auth flow"));
      pi.handlers.get("tool_execution_end")!(
        {
          type: "tool_execution_end",
          toolCallId: "spawn-1",
          toolName: "vibe_spawn",
          result: { details: { spawned: { id: "EasyPuma" } } },
          isError: false,
        },
        fake.ctx,
      );
      for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
      card = view.render(120).join("\n");
      return undefined;
    });
    await command.handler("Fresh", fake.ctx);
    expect(asked).toBe(1);
    expect(briefSeen).toBe("Audit auth flow");
    expect(card).toContain("WORKER Auth audit");
    expect(card).not.toContain("WORKER Audit auth flow");
  });

  test("a director-named spawn never calls the widget card namer", async () => {
    const bus = fakeIrcSession();
    let asked = 0;
    const { pi, fake, command } = setup({
      ircSession: () => bus.session,
      settings: async () => ({ workerCardModelName: true }),
      workerLabel: async () => {
        asked += 1;
        return "Model name";
      },
    });
    let card = "";
    fake.actions.push(async ({ view }) => {
      pi.handlers.get("tool_execution_start")!(
        {
          type: "tool_execution_start",
          toolCallId: "spawn-1",
          toolName: "vibe_spawn",
          args: { cli: "good", name: "pane-spacer", prompt: "Fix pane" },
        },
        fake.ctx,
      );
      pi.emit(
        TASK_SUBAGENT_LIFECYCLE_CHANNEL,
        lifecycle("started", "pane-spacer", "task", { parentToolCallId: "spawn-1", index: 0 }),
      );
      bus.send(mainMessage("Fix pane"));
      pi.handlers.get("tool_execution_end")!(
        {
          type: "tool_execution_end",
          toolCallId: "spawn-1",
          toolName: "vibe_spawn",
          result: { details: { spawned: { id: "pane-spacer" } } },
          isError: false,
        },
        fake.ctx,
      );
      for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
      card = view.render(160).join("\n");
      return undefined;
    });
    await command.handler("Fresh", fake.ctx);
    expect(asked).toBe(0);
    expect(card).toContain("WORKER pane-spacer task Fix");
  });

  test("a rejecting widget namer keeps derived names and warns once per failure streak", async () => {
    let asked = 0;
    const { pi, fake, command } = setup({
      settings: async () => ({ workerCardModelName: true }),
      workerLabel: async () => {
        asked += 1;
        throw new Error("model down");
      },
    });
    let card = "";
    fake.actions.push(async ({ view }) => {
      for (const [callId, id, prompt] of [
        ["spawn-1", "EasyPuma", "Audit auth flow"],
        ["spawn-2", "Second", "Read rows"],
      ] as const) {
        pi.handlers.get("tool_execution_start")!(
          {
            type: "tool_execution_start",
            toolCallId: callId,
            toolName: "vibe_spawn",
            args: { cli: "good", prompt },
          },
          fake.ctx,
        );
        pi.emit(
          TASK_SUBAGENT_LIFECYCLE_CHANNEL,
          lifecycle("started", id, "task", { parentToolCallId: callId, index: 0 }),
        );
        pi.handlers.get("tool_execution_end")!(
          {
            type: "tool_execution_end",
            toolCallId: callId,
            toolName: "vibe_spawn",
            result: { details: { spawned: { id } } },
            isError: false,
          },
          fake.ctx,
        );
      }
      for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
      card = view.render(120).join("\n");
      return undefined;
    });
    await command.handler("Fresh", fake.ctx);
    expect(asked).toBe(2);
    expect(card).toContain("WORKER Audit auth flow");
    expect(card).toContain("WORKER Read rows");
    expect(pi.logger.warn.filter(message => message.includes("could not name Worker card"))).toHaveLength(1);
  });

  test("a nested first brief derives the card name without the widget seam", async () => {
    const bus = fakeIrcSession();
    let asked = 0;
    const { pi, fake, command } = setup({
      ircSession: () => bus.session,
      workerLabel: async () => {
        asked += 1;
        return "Model name";
      },
    });
    let card = "";
    fake.actions.push(async ({ view }) => {
      pi.emit(
        TASK_SUBAGENT_LIFECYCLE_CHANNEL,
        lifecycle("started", "0-Nested", "task", { parentToolCallId: "worker-call-9", index: 0 }),
      );
      bus.send(mainMessage("Audit the auth flow"));
      for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
      card = view.render(120).join("\n");
      return undefined;
    });
    await command.handler("Fresh", fake.ctx);
    expect(asked).toBe(0);
    expect(card).toContain("WORKER Audit the auth flow");
    expect(card).not.toContain("0-Nested");
  });

  test("a nested first brief honours workerCardModelName through onBrief", async () => {
    const bus = fakeIrcSession();
    let asked = 0;
    let briefSeen = "";
    const { pi, fake, command } = setup({
      ircSession: () => bus.session,
      settings: async () => ({ workerCardModelName: true }),
      workerLabel: async (_ctx, brief) => {
        asked += 1;
        briefSeen = brief;
        return "Nested audit";
      },
    });
    let card = "";
    fake.actions.push(async ({ view }) => {
      pi.emit(
        TASK_SUBAGENT_LIFECYCLE_CHANNEL,
        lifecycle("started", "0-Nested", "task", { parentToolCallId: "worker-call-9", index: 0 }),
      );
      bus.send(mainMessage("[ViBoard thread t3] Audit the auth flow"));
      for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
      card = view.render(120).join("\n");
      return undefined;
    });
    await command.handler("Fresh", fake.ctx);
    expect(asked).toBe(1);
    expect(briefSeen).toBe("[ViBoard thread t3] Audit the auth flow");
    expect(card).toContain("WORKER Nested audit");
  });

  test("settle frames keep the card, its history, and its selection", async () => {
    for (const status of ["completed", "failed", "aborted"]) {
      const bus = fakeIrcSession();
      const { pi, fake, command } = setup({ ircSession: () => bus.session });
      let selected: string | undefined;
      let after = "";
      fake.actions.push(async ({ view }) => {
        pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
        bus.send(mainMessage("Audit the auth flow"));
        bus.send(agentMessage("Read src/auth.ts first."));
        view.render(120);
        selectMirror(view);
        selected = view.selectedThreadId;
        pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle(status));
        expect(bus.listeners()).toBe(1);
        after = view.render(120).join("\n");
        return undefined;
      });
      await command.handler("Fresh", fake.ctx);
expect(selected).toBe("t3");
    expect(after).toContain("[t3] WORKER Audit the auth flow");
      expect(after).toContain("Read src/auth.ts first.");
      expect(pi.entries).toHaveLength(3);
    }
  });

  test("a follow-up turn subscribes the new session and keeps the history", async () => {
    const first = fakeIrcSession();
    const second = fakeIrcSession();
    let session: ReturnType<typeof fakeIrcSession> = first;
    const { pi, fake, command } = setup({ ircSession: () => session.session });
    let after = "";
    fake.actions.push(async ({ view }) => {
      pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
      first.send(mainMessage("Audit the auth flow"));
      first.send(agentMessage("Read src/auth.ts first."));
      pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("completed"));
      session = second;
      pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
      expect(first.listeners()).toBe(0);
      expect(second.listeners()).toBe(1);
      second.send(agentMessage("Second turn result."));
      view.render(120);
      selectMirror(view);
      after = view.render(120).join("\n");
      return undefined;
    });
    await command.handler("Fresh", fake.ctx);
    expect(after).toContain("Read src/auth.ts first.");
    expect(after).toContain("Second turn result.");
  });

  test("removing the worker from the registry drops the card", async () => {
    const registry = AgentRegistry.global();
    registry.register({ id: "0-Explore", displayName: "Explore", kind: "sub", session: null });
    const bus = fakeIrcSession();
    const { pi, fake, command } = setup({ ircSession: () => bus.session });
    let selected: string | undefined;
    let after = "";
    fake.actions.push(async ({ view }) => {
      pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
      view.render(120);
      selectMirror(view);
      selected = view.selectedThreadId;
      registry.unregister("0-Explore");
      expect(bus.listeners()).toBe(0);
      after = view.render(120).join("\n");
      return undefined;
    });
    try {
      await command.handler("Fresh", fake.ctx);
    } finally {
      registry.unregister("0-Explore");
    }
expect(selected).toBe("t3");
  expect(after).not.toContain("WORKER ");
    expect(pi.entries).toHaveLength(3);
  });

  test("steering a mirror shows the row and sends one note to the director only", async () => {
    const bus = fakeIrcSession();
    const { pi, fake, command } = setup({ ircSession: () => bus.session });
    let steerText = "";
    let after = "";
    let entries = 0;
    let selected: string | undefined;
    fake.actions.push(async ({ view }) => {
      pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
      bus.send(mainMessage("Audit the auth flow"));
      bus.send(agentMessage("Reading src/auth.ts."));
      view.render(120);
      selectMirror(view);
      selected = view.selectedThreadId;
      for (let step = 0; step < 4 && view.focus !== "input"; step += 1) view.handleInput("\t");
      for (const char of "tighten the search") view.handleInput(char);
      view.handleInput("\r");
      steerText = pi.sent.at(-1)?.text ?? "";
      entries = pi.entries.length;
      after = view.render(120).join("\n");
      return undefined;
    });
    await command.handler("Fresh", fake.ctx);
    expect(selected).toBe("t3");
    expect(fake.notes).toEqual([]);
    expect(pi.sent).toHaveLength(1);
    expect(steerText).toContain(VIBOARD_IRC_STEER_MARKER);
    expect(steerText).toContain("Worker thread t3 (worker session 0-Explore)");
    expect(steerText).toContain('"tighten the search"');
    expect(pi.sent[0]!.options).toBeUndefined();
    expect(entries).toBe(3);
    expect(after).toContain("Operator");
    expect(after).toContain("tighten the search");
  });

  test("agent ids are never board threads for the tool", async () => {
    const { pi, tool, fake } = setup();
    pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
    for (const action of ["post", "read", "close"]) {
      const result = await tool.execute("1", { action, thread: "0-Explore", text: "x" }, undefined, undefined, fake.ctx);
      expect(result.content[0]!.text).toContain("No ViBoard thread");
    }
    expect(pi.entries).toHaveLength(0);
  });

  test("session_switch forgets the mirrors and their subscriptions", async () => {
    const bus = fakeIrcSession();
    const { pi, fake } = setup({ ircSession: () => bus.session });
    pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
    expect(bus.listeners()).toBe(1);
    await pi.handlers.get("session_switch")!({}, fake.ctx);
    expect(bus.listeners()).toBe(0);
    // A late event from the old run cannot resurrect a row; reload seeds the TODO and Oversight threads.
    bus.send(agentMessage("late"));
    expect(pi.entries).toHaveLength(2);
  });

  describe("mirror activity line", () => {
    const registry = AgentRegistry.global();
    const refs: string[] = [];
    /** A running registry ref for the mirror's run id; the session handle stays the fake bus. */
    function runRef(id: string, activity?: string): void {
      refs.push(id);
      registry.register({ id, displayName: id, kind: "sub", status: "running", session: null, activity });
    }
    afterEach(() => {
      for (const id of refs.splice(0)) registry.unregister(id);
    });

    test("a mirror card shows its own run's activity, never the session's", async () => {
      const bus = fakeIrcSession();
      const { pi, fake, command } = setup({ ircSession: () => bus.session });
      runRef("0-Explore", "  running read  ");
      let card = "";
      let lines: string[] = [];
      fake.actions.push(async ({ view }) => {
        pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
        // The director's own line exists at the same time: a live turn carrying an intent.
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        pi.handlers.get("tool_execution_start")!(
          {
            type: "tool_execution_start",
            toolCallId: "call-read",
            toolName: "read",
            args: { path: "src/auth.ts" },
            intent: "fixing the pane gap",
          },
          fake.ctx,
        );
        selectMirror(view);
        lines = view.render(120).map(plain);
        card = lines.join("\n");
        return undefined;
      });
      await command.handler("Fresh", fake.ctx);
      expect(card).toContain("running read");
      // The Oversight card and the global Stream strip carry the session's own activity; the mirror
      // card's own rows must show only its run's.
      expect(card).toContain("fixing the pane gap");
      const mirrorAt = lines.findIndex(line => line.includes("[t3] WORKER"));
      expect(mirrorAt).toBeGreaterThanOrEqual(0);
      const mirrorCard = lines.slice(mirrorAt, mirrorAt + 4).join("\n");
      expect(mirrorCard).toContain("running read");
      expect(mirrorCard).not.toContain("fixing the pane gap");
    });

    test("a stopped run leaves its mirror card reading idle", async () => {
      const bus = fakeIrcSession();
      const { pi, fake, command } = setup({ ircSession: () => bus.session });
      runRef("0-Explore", "running read");
      let card = "";
      fake.actions.push(async ({ view }) => {
        pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
        registry.setStatus("0-Explore", "idle");
        selectMirror(view);
        card = plain(view.render(120).join("\n"));
        return undefined;
      });
      await command.handler("Fresh", fake.ctx);
      expect(card).not.toContain("running read");
      expect(card).not.toContain("Working\u2026");
      expect(card).toContain("idle");
    });

    test("a running mirror with no intent yet falls back to the host's label", async () => {
      const bus = fakeIrcSession();
      const { pi, fake, command } = setup({ ircSession: () => bus.session });
      runRef("0-Explore");
      let card = "";
      fake.actions.push(async ({ view }) => {
        pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
        selectMirror(view);
        card = plain(view.render(120).join("\n"));
        return undefined;
      });
      await command.handler("Fresh", fake.ctx);
      expect(card).toContain("Working\u2026");
    });

    test("a throwing handle leaves the mirror card reading idle", async () => {
      const bus = fakeIrcSession();
      const { pi, fake, command } = setup({ ircSession: () => bus.session });
      runRef("0-Explore", "running read");
      // The registry read is guarded: a handle that throws on its activity is a missing line.
      Object.defineProperty(registry.get("0-Explore")!, "activity", {
        get() {
          throw new Error("parked");
        },
      });
      let card = "";
      fake.actions.push(async ({ view }) => {
        pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
        selectMirror(view);
        card = plain(view.render(120).join("\n"));
        return undefined;
      });
      await command.handler("Fresh", fake.ctx);
      expect(card).not.toContain("running read");
      expect(card).not.toContain("Working\u2026");
      expect(card).toContain("idle");
    });

    test("the shimmer runs for an unselected working mirror and stops when nothing works", async () => {
      vi.useFakeTimers();
      try {
        const bus = fakeIrcSession();
        const { pi, fake, command } = setup({ ircSession: () => bus.session });
        runRef("0-Explore", "running read");
        let mirrored = 0;
        let idle = 0;
        fake.actions.push(async ({ view }) => {
          pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
          // Every mirror carries its own row, so its sweep arms even while another card is selected.
          expect(view.selectedThreadId).not.toBe("0-Explore");
          // The director's feed is idle: only the mirror's own row is live.
          bus.send(mainMessage("Audit the auth flow"));
          const before = fake.renders;
          vi.advanceTimersByTime(300);
          mirrored = fake.renders - before;
          registry.setStatus("0-Explore", "idle");
          vi.advanceTimersByTime(300);
          const settled = fake.renders;
          vi.advanceTimersByTime(1_000);
          idle = fake.renders - settled;
          return undefined;
        });
        await command.handler("Fresh", fake.ctx);
        expect(mirrored).toBeGreaterThan(0);
        expect(idle).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    test("an idle Main still animates a working mirror", async () => {
      vi.useFakeTimers();
      try {
        const bus = fakeIrcSession();
        const { pi, fake, command } = setup({ ircSession: () => bus.session });
        runRef("0-Explore", "running read");
        let mirrored = 0;
        let card = "";
        fake.actions.push(async ({ view }) => {
          // Main idles while the worker runs: the oracle must not take the mirror's animation away.
          fake.idle = true;
          pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
          bus.send(mainMessage("Audit the auth flow"));
          const before = fake.renders;
          vi.advanceTimersByTime(300);
          mirrored = fake.renders - before;
          card = plain(view.render(120).join("\n"));
          return undefined;
        });
        await command.handler("Fresh", fake.ctx);
        expect(mirrored).toBeGreaterThan(0);
        expect(card).toContain("running read");
        expect(card).not.toContain("Working\u2026");
      } finally {
        vi.useRealTimers();
      }
    });

    test("a disabled shimmer mode keeps the timer off while a mirror works", async () => {
      vi.useFakeTimers();
      try {
        const bus = fakeIrcSession();
        const { pi, fake, command } = setup({ ircSession: () => bus.session, shimmer: async () => undefined });
        runRef("0-Explore", "running read");
        let renders = 0;
        let card = "";
        fake.actions.push(async ({ view }) => {
          pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
          const before = fake.renders;
          vi.advanceTimersByTime(500);
          renders = fake.renders - before;
          // The text still renders statically; only the 66 ms repaint is gone.
          card = plain(view.render(120).join("\n"));
          return undefined;
        });
        await command.handler("Fresh", fake.ctx);
        expect(renders).toBe(0);
        expect(card).toContain("running read");
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("mirror expiry", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    test("a yielded mirror expires after its idle window and repaints", async () => {
      const bus = fakeIrcSession();
      const { pi, fake, command, tool } = setup({
        ircSession: () => bus.session,
        settings: async () => ({ ircMirrorIdleSeconds: 10 }),
      });
      await pi.handlers.get("session_start")!({}, fake.ctx);
      let before = "";
      let after = "";
      let widgets = 0;
      fake.actions.push(async ({ view }) => {
        // A director question keeps one await on the frame; the mirror must never add another.
        await tool.execute("seed", { action: "post", thread: "t2", text: "Which database?", html: "<form><input name=db></form>" }, undefined, undefined, fake.ctx);
        pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
        bus.send({ type: "agent_end", yielded: true });
        before = view.render(120).join("\n");
        widgets = fake.widget.length;
        // Mirror sweep plus the board's 1s meter refresh.
        expect(fake.timers.size).toBe(2);
        vi.advanceTimersByTime(10_000);
        after = view.render(120).join("\n");
        return undefined;
      });
      await command.handler("Fresh", fake.ctx);
      expect(before).toContain("WORKER Explore");
      expect(before).toContain("1 await");
      expect(before).not.toContain("irc");
      expect(after).not.toContain("WORKER Explore");
      expect(after).toContain("1 await");
      expect(after).not.toContain("irc");
      // The prune repaints the open board and refreshes the widget line.
      expect(fake.widget.length).toBe(widgets + 1);
    });

    test("a zero knob keeps every mirror and arms no timer", async () => {
      const bus = fakeIrcSession();
      const { pi, fake, command, tool } = setup({
        ircSession: () => bus.session,
        settings: async () => ({ ircMirrorIdleSeconds: 0 }),
      });
      await pi.handlers.get("session_start")!({}, fake.ctx);
      let after = "";
      fake.actions.push(async ({ view }) => {
        await tool.execute("seed", { action: "post", thread: "t2", text: "Which database?", html: "<form><input name=db></form>" }, undefined, undefined, fake.ctx);
        pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
        bus.send({ type: "agent_end", yielded: true });
        // No mirror sweep timer; only the board's 1s meter refresh.
        expect(fake.timers.size).toBe(1);
        vi.advanceTimersByTime(60_000);
        after = view.render(120).join("\n");
        return undefined;
      });
      await command.handler("Fresh", fake.ctx);
      expect(after).toContain("WORKER Explore");
      expect(after).toContain("1 await");
      expect(after).not.toContain("irc");
    });

    test("a worker still mid-turn is not expired", async () => {
      const bus = fakeIrcSession();
      const { pi, fake, command } = setup({
        ircSession: () => bus.session,
        settings: async () => ({ ircMirrorIdleSeconds: 10 }),
      });
      await pi.handlers.get("session_start")!({}, fake.ctx);
      let after = "";
      fake.actions.push(async ({ view }) => {
        pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
        bus.send(mainMessage("Audit the auth flow"));
        bus.send(agentMessage("Reading src/auth.ts."));
        // A settle frame without the yield flag is a turn boundary, not the worker's end.
        bus.send({ type: "agent_end", yielded: false });
        vi.advanceTimersByTime(10 * 60_000);
        after = view.render(120).join("\n");
        return undefined;
      });
      await command.handler("Fresh", fake.ctx);
      expect(after).toContain("WORKER Audit the auth flow");
      expect(after).toContain("Audit the auth flow: Reading");
      expect(after).toContain("src/auth.ts.");
    });

    test("a worker the registry still reports running keeps its parked card", async () => {
      const registry = AgentRegistry.global();
      registry.register({ id: "0-Explore", displayName: "Explore", kind: "sub", session: null });
      try {
        const bus = fakeIrcSession();
        const { pi, fake, command, tool } = setup({
          ircSession: () => bus.session,
          settings: async () => ({ ircMirrorIdleSeconds: 10 }),
        });
        await pi.handlers.get("session_start")!({}, fake.ctx);
        let kept = "";
        let gone = "";
        fake.actions.push(async ({ view }) => {
          await tool.execute("seed", { action: "post", thread: "t2", text: "Which database?", html: "<form><input name=db></form>" }, undefined, undefined, fake.ctx);
          pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
          bus.send({ type: "agent_end", yielded: true });
          // Past the window while the roster says running: the live card stays.
          vi.advanceTimersByTime(20_000);
          kept = view.render(120).join("\n");
          registry.setStatus("0-Explore", "idle");
          vi.advanceTimersByTime(20_000);
          gone = view.render(120).join("\n");
          return undefined;
        });
        await command.handler("Fresh", fake.ctx);
        expect(kept).toContain("WORKER Explore");
        expect(kept).toContain("1 await");
        expect(kept).not.toContain("irc");
        expect(gone).not.toContain("WORKER Explore");
        expect(gone).toContain("1 await");
        expect(gone).not.toContain("irc");
      } finally {
        registry.unregister("0-Explore");
      }
    });

    test("a reload clears the sweep timer", async () => {
      const bus = fakeIrcSession();
      const { pi, fake } = setup({
        ircSession: () => bus.session,
        settings: async () => ({ ircMirrorIdleSeconds: 10 }),
      });
      await pi.handlers.get("session_start")!({}, fake.ctx);
      pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
      bus.send({ type: "agent_end", yielded: true });
      expect(fake.timers.size).toBe(1);
      await pi.handlers.get("session_start")!({}, fake.ctx);
      expect(fake.timers.size).toBe(0);
      const widgets = fake.widget.length;
      vi.advanceTimersByTime(60 * 60_000);
      expect(fake.widget.length).toBe(widgets);
    });

    /** Seed board thread t1 so the mirror takes t3, past session-seeded TODO t0 and Oversight t2. */
    const seedThread = async (pi: FakePi, fake: FakeCtx): Promise<void> => {
      pi.entries.push({
        customType: EVENT_TYPE,
        data: { v: 1, kind: "create", id: "t1", title: "Storage choice", at: Date.now() },
      });
      await pi.handlers.get("session_start")!({}, fake.ctx);
    };

    test("a countdown tick never prunes while mirror expiry is off", async () => {
      const bus = fakeIrcSession();
      const { pi, deps, close } = await openBoard({
        ircSession: () => bus.session,
        settings: async () => ({ ircMirrorIdleSeconds: 0 }),
        seed: async (pi, fake) => {
          pi.entries.push({
            customType: EVENT_TYPE,
            data: { v: 1, kind: "create", id: "t1", title: "Storage choice", at: Date.now() },
          });
          pi.entries.push({
            customType: EVENT_TYPE,
            data: { v: 1, kind: "reply", id: "t1", text: "Which one?", at: Date.now() },
          });
          await pi.handlers.get("session_start")!({}, fake.ctx);
        },
      });
      pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
      bus.send({ type: "agent_end", yielded: true });
      // The board deadline keeps the clock at 1s; `0` still keeps every mirror.
      expect(deps.updateCountdown?.("t1")).toBe(30_000);
      vi.advanceTimersByTime(60_000);
      expect(deps.ircThreads?.().some(thread => thread.kind === "irc")).toBe(true);
      await close();
    });

    test("a parked mirror's countdown is its remaining idle window", async () => {
      const registry = AgentRegistry.global();
      registry.register({ id: "0-Explore", displayName: "Explore", kind: "sub", session: null });
      try {
        const bus = fakeIrcSession();
        const { pi, deps, close } = await openBoard({
          ircSession: () => bus.session,
          settings: async () => ({ ircMirrorIdleSeconds: 120 }),
          seed: seedThread,
        });
        pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
        // A running mirror has no expiry, so no countdown.
        expect(deps.updateCountdown?.("t3")).toBeUndefined();
        bus.send({ type: "agent_end", yielded: true });
        expect(deps.updateCountdown?.("t3")).toBe(120_000);
        vi.advanceTimersByTime(30_000);
        expect(deps.updateCountdown?.("t3")).toBe(90_000);
        // The registry still reports the run running, so the card outlives its window and clamps at zero.
        vi.advanceTimersByTime(120_000);
        expect(deps.updateCountdown?.("t3")).toBe(0);
        await close();
      } finally {
        registry.unregister("0-Explore");
      }
    });

    test("a zero idle knob leaves a parked mirror without a countdown", async () => {
      const bus = fakeIrcSession();
      const { pi, fake, deps, close } = await openBoard({
        ircSession: () => bus.session,
        settings: async () => ({ ircMirrorIdleSeconds: 0 }),
        seed: seedThread,
      });
      pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
      bus.send({ type: "agent_end", yielded: true });
      expect(deps.updateCountdown?.("t2")).toBeUndefined();
      // No countdown clock; only the board's 1s meter refresh stays armed.
      expect(fake.timers.size).toBe(1);
      await close();
    });

    test("a parked mirror arms a 1s sweep, an unparked one a fifth of the window", async () => {
      const bus = fakeIrcSession();
      const { pi, fake, close } = await openBoard({
        ircSession: () => bus.session,
        settings: async () => ({ ircMirrorIdleSeconds: 300 }),
        seed: seedThread,
      });
      const delays: number[] = [];
      const schedule = fake.ctx.setTimeout;
      fake.ctx.setTimeout = ((callback: (...args: unknown[]) => void, ms?: number) => {
        delays.push(ms ?? 0);
        return schedule(callback, ms);
      }) as typeof fake.ctx.setTimeout;
      pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
      // A running mirror has no countdown: the sweep samples a fifth of the 300s window.
      expect(delays.at(-1)).toBe(60_000);
      const running = fake.renders;
      vi.advanceTimersByTime(1_000);
      expect(fake.renders).toBe(running);
      bus.send({ type: "agent_end", yielded: true });
      expect(delays.at(-1)).toBe(1_000);
      const parked = fake.renders;
      vi.advanceTimersByTime(1_000);
      // The countdown tick repainted the board; nothing pruned, so it re-arms at 1s.
      expect(fake.renders).toBeGreaterThan(parked);
      expect(delays.at(-1)).toBe(1_000);
      // A later row unparks the mirror; the next arm returns to the fifth-of-window sample.
      bus.send(agentMessage("Back at it."));
      expect(delays.at(-1)).toBe(60_000);
      await close();
    });
  });

  describe("mirror facts", () => {
    /** Seed board thread t1 so the mirror takes t3, past session-seeded TODO t0 and Oversight t2. */
    const seedThread = async (pi: FakePi, fake: FakeCtx): Promise<void> => {
      pi.entries.push({
        customType: EVENT_TYPE,
        data: { v: 1, kind: "create", id: "t1", title: "Storage choice", at: Date.now() },
      });
      await pi.handlers.get("session_start")!({}, fake.ctx);
    };

    test("a mirror's own model and context sit over the session's other facts", async () => {
      const bus = fakeIrcSession();
      const worker = {
        subscribe: bus.session.subscribe,
        model: { name: "worker/model", thinking: true },
        thinkingLevel: "low",
        getContextUsage: () => ({ percent: 12.5, tokens: 25_000, contextWindow: 200_000 }),
      };
      const { pi, deps, close } = await openBoard({
        ircSession: () => worker as unknown as IrcSession,
        sessionName: "Main session",
        seed: seedThread,
      });
      pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
      const facts = deps.factsForThread!("t3");
      expect(facts?.model).toBe("worker/model");
      // The worker's own level word leads the strip; the main session has none.
      expect(facts?.thinkingLevel).toBe("low");
      expect(deps.status!().thinkingLevel).toBeUndefined();
      expect(facts?.contextPercent).toBe(12.5);
      expect(facts?.contextTokens).toBe(25_000);
      expect(facts?.contextWindow).toBe(200_000);
      // Everything else stays the session's own.
      expect(facts?.sessionName).toBe("Main session");
      expect(facts?.cwd).toBe("/tmp/viboard");
      expect(deps.factsForThread!("t1")).toBeUndefined();
      expect(deps.factsForThread!("t99")).toBeUndefined();
      // A mirror has no deadline or row of its own, so an update request on it is ignored.
      const persisted = pi.entries.length;
      deps.requestUpdate!("t3");
      expect(pi.sent).toHaveLength(0);
      expect(pi.entries).toHaveLength(persisted);
      await close();
    });

    test("a parked handle leaves the mirror facts model-less instead of throwing", async () => {
      const hostile = {
        subscribe: () => () => {},
        get model(): { name: string } {
          throw new Error("parked");
        },
        getContextUsage(): undefined {
          throw new Error("parked");
        },
      };
      const { pi, deps, close } = await openBoard({
        ircSession: () => hostile as unknown as IrcSession,
        seed: seedThread,
      });
      pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
      const facts = deps.factsForThread!("t3");
      expect(facts).toBeDefined();
      expect(facts?.model).toBeUndefined();
      expect(facts?.thinkingLevel).toBeUndefined();
      expect(facts?.contextPercent).toBeUndefined();
      expect(facts?.cwd).toBe("/tmp/viboard");
      await close();
    });

    test("a mirror whose session is gone has no facts", async () => {
      const { pi, deps, close } = await openBoard({ ircSession: () => null, seed: seedThread });
      pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
      expect(deps.factsForThread!("t2")).toBeUndefined();
      await close();
    });
  });
});

describe("turn allocation", () => {
  test("one allocation pass serves every card in a frame", async () => {
    let allocations = 0;
    const { pi, fake, tool, command } = setup({ onTurnAllocation: () => (allocations += 1) });
    for (let index = 1; index <= 8; index += 1) {
      await tool.execute(`open-${index}`, { action: "open", title: `T${index}`, text: "body" }, undefined, undefined, fake.ctx);
    }
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("message_end")!(
      {
        message: {
          role: "assistant",
          content: [
            { type: "toolCall", id: "call-1", name: "read", arguments: { path: "src/a.ts" } },
            { type: "toolCall", id: "call-2", name: "read", arguments: { path: "src/b.ts" } },
          ],
          usage: { input: 10, output: 10, cacheWrite: 0, cacheRead: 0, cost: { total: 0.01 } },
          stopReason: "stop",
        },
      },
      fake.ctx,
    );
    let rendered = "";
    fake.actions.push(async ({ view }) => {
      // A tool boundary bumps the turn ledger; the next frame runs exactly one allocation pass
      // for every card, and a repeat render reuses the cache.
      pi.handlers.get("tool_execution_start")!({ toolCallId: "call-3", toolName: "read", args: {} }, fake.ctx);
      allocations = 0;
      rendered = view.render(120).join("\n");
      expect(allocations).toBe(1);
      view.render(120);
      expect(allocations).toBe(1);
      return undefined;
    });
    await command.handler("", fake.ctx);
    expect(rendered).toContain("10 open");
  });
});

describe("thread spend", () => {
  const registry = AgentRegistry.global();
  const spawned: string[] = [];

  /** A live registry handle whose own spend the test moves; no real agent session exists. */
  function liveRun(id: string, cost: () => number): void {
    spawned.push(id);
    registry.register({
      id,
      displayName: id,
      kind: "sub",
      status: "running",
      session: { sessionManager: { getUsageStatistics: () => ({ cost: cost() }) } } as never,
    });
  }

  const costEntries = (pi: FakePi): Array<{ id?: string; runId?: string; cost?: number }> =>
    pi.entries
      .map(entry => entry.data as { kind?: string; id?: string; runId?: string; cost?: number })
      .filter(data => data.kind === "cost");

  /** Drive one spawn tool call through both hooks; the result is what names the run. */
  function spawnRun(pi: FakePi, fake: FakeCtx, callId: string, toolName: string, args: unknown, result: unknown) {
    pi.handlers.get("tool_execution_start")!({ type: "tool_execution_start", toolCallId: callId, toolName, args }, fake.ctx);
    pi.handlers.get("tool_execution_end")!(
      { type: "tool_execution_end", toolCallId: callId, toolName, result, isError: false },
      fake.ctx,
    );
  }

  const settle = (id: string, status = "completed"): unknown => ({
    id,
    agent: "Explore",
    agentSource: "user",
    status,
    index: 0,
  });

  /** Reopen the board and return its rendered text. */
  async function renderBoard(pi: FakePi, fake: FakeCtx): Promise<string> {
    let text = "";
    fake.actions.push(async ({ view }) => {
      text = view.render(160).join("\n");
      return undefined;
    });
    await pi.commands.get("viboard")!.handler("", fake.ctx);
    return text;
  }

  const capture = (): void => {
    for (const id of spawned.splice(0)) registry.unregister(id);
  };
  afterEach(capture);

  test("a marked brief puts the run's spend on its card and never bills a turn twice", async () => {
    const { pi, fake, tool } = setup();
    await tool.execute("1", { action: "open", title: "Panes", text: "Fix the gap" }, undefined, undefined, fake.ctx);
    let cost = 0;
    liveRun("0-Fix", () => cost);
    spawnRun(pi, fake, "call-1", "vibe_spawn", { cli: "good", prompt: "[ViBoard thread t1] Fix the pane gap" }, {
      details: { spawned: { id: "0-Fix" } },
    });
    cost = 0.42;
    // In flight: the card reads the live figure, and nothing is written for it.
    expect(costEntries(pi)).toHaveLength(0);
    expect(await renderBoard(pi, fake)).toContain("[t1] $0.42 TOPIC Panes");
    expect(costEntries(pi)).toHaveLength(0);
    // Two turns settle; the second folds only what the first did not already bill.
    pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, settle("0-Fix"));
    const folded = costEntries(pi).map(entry => entry.cost!);
    expect(folded[0]).toBeCloseTo(0.42, 10);
    cost = 0.6;
    pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, settle("0-Fix"));
    const second = costEntries(pi).map(entry => entry.cost!);
    expect(second[0]).toBeCloseTo(0.42, 10);
    expect(second[1]).toBeCloseTo(0.18, 10);
    expect(await renderBoard(pi, fake)).toContain("[t1] $0.60 TOPIC Panes");
  });

  test("a viboard_spawn task brief pairs its worker run and bills its spend as spawn", async () => {
    const { pi, fake, tool } = setup();
    await tool.execute("1", { action: "open", title: "Panes", text: "Fix the gap" }, undefined, undefined, fake.ctx);
    let cost = 0;
    liveRun("run-9", () => cost);
    spawnRun(
      pi,
      fake,
      "call-1",
      "viboard_spawn",
      { task: "[ViBoard thread t1] do work", name: "Alpha" },
      {
        details: {
          action: "spawn",
          id: "run-9",
          worker: { id: "run-9", agent: "task", jobId: "run-9-t1", state: "running" },
        },
      },
    );
    cost = 0.42;
    // In flight: the card reads the live figure, and nothing is written for it.
    expect(costEntries(pi)).toHaveLength(0);
    expect(await renderBoard(pi, fake)).toContain("[t1] $0.42 TOPIC Panes");
    pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, settle("run-9"));
    expect(costEntries(pi)).toHaveLength(1);
    expect(costEntries(pi)[0]).toMatchObject({ id: "t1", runId: "run-9", cost: 0.42, source: "spawn" });
    expect(await renderBoard(pi, fake)).toContain("[t1] $0.42 TOPIC Panes");
  });

  test("every terminal status folds the spend it sees", async () => {
    const { pi, fake, tool } = setup();
    await tool.execute("1", { action: "open", title: "Panes", text: "Fix the gap" }, undefined, undefined, fake.ctx);
    for (const [index, status] of ["completed", "failed", "aborted"].entries()) {
      const runId = `0-${status}`;
      liveRun(runId, () => 0.11);
      spawnRun(pi, fake, `call-${index}`, "vibe_spawn", { prompt: "[ViBoard thread t1] work" }, {
        details: { spawned: { id: runId } },
      });
      pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, settle(runId, status));
    }
    expect(costEntries(pi).map(entry => entry.runId)).toEqual(["0-completed", "0-failed", "0-aborted"]);
    expect(await renderBoard(pi, fake)).toContain("[t1] $0.33 TOPIC Panes");
  });

  test("a plan marker and a task result attribute the same way", async () => {
    const { pi, fake, tool } = setup();
    await tool.execute("1", { action: "plan", title: "Auth", text: "plan it" }, undefined, undefined, fake.ctx);
    liveRun("0-Plan", () => 0.2);
    spawnRun(pi, fake, "call-1", "vibe_spawn", { cli: "good", prompt: "[ViBoard plan t1 auth-refresh] research" }, {
      details: { spawned: { id: "0-Plan" } },
    });
    pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, settle("0-Plan"));
    liveRun("0-Task", () => 0.3);
    spawnRun(pi, fake, "call-2", "task", { task: "[ViBoard thread t1] explore", solutionSpace: "x" }, {
      details: { results: [{ id: "0-Task" }] },
    });
    // A task spawn settles before its own tool result lands, so the fold at the result is the only
    // chance its spend has; the lifecycle frame for it already passed with no attribution.
    pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, settle("0-Task"));
    expect(costEntries(pi).map(entry => entry.runId)).toEqual(["0-Plan", "0-Task"]);
    expect(await renderBoard(pi, fake)).toContain("[t1] $0.50 PLAN Auth");
  });

  test("an unmarked or foreign brief moves only the Oversight total", async () => {
    const { pi, fake, tool } = setup({ usage: { ...ZERO_USAGE, cost: 1, subagentCost: 0 } });
    // The empty board seeds General, the permanent Oversight card.
    await pi.commands.get("viboard")!.handler("", fake.ctx);
    await tool.execute("1", { action: "open", title: "Panes", text: "Fix the gap" }, undefined, undefined, fake.ctx);
    liveRun("0-Marked", () => 0.5);
    liveRun("0-Bare", () => 0.35);
    liveRun("0-Foreign", () => 0.15);
    spawnRun(pi, fake, "call-1", "vibe_spawn", { prompt: "[ViBoard thread t2] work" }, {
      details: { spawned: { id: "0-Marked" } },
    });
    spawnRun(pi, fake, "call-2", "vibe_spawn", { prompt: "no marker here" }, {
      details: { spawned: { id: "0-Bare" } },
    });
    spawnRun(pi, fake, "call-3", "vibe_spawn", { prompt: "[ViBoard thread t9] ghost" }, {
      details: { spawned: { id: "0-Foreign" } },
    });
    for (const runId of ["0-Marked", "0-Bare", "0-Foreign"]) pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, settle(runId));
    const shown = await renderBoard(pi, fake);
    // Only the marked run lands on a card; the session's own spend plus all three runs is Oversight.
    expect(shown).toContain("[t2] $0.50 TOPIC Panes");
    expect(shown).toContain("$2.00 OVERSIGHT General");
    // Detached spawn runs persist an Oversight-only settled event so replay can count them.
    expect(costEntries(pi).map(entry => entry.runId)).toEqual(["0-Marked", "0-Bare", "0-Foreign"]);
  });

  test("a resumed board restores its cards' sums from the stored cost events", async () => {
    const { pi, fake, tool } = setup();
    await tool.execute("1", { action: "open", title: "Panes", text: "Fix the gap" }, undefined, undefined, fake.ctx);
    liveRun("0-Fix", () => 0.42);
    spawnRun(pi, fake, "call-1", "vibe_spawn", { prompt: "[ViBoard thread t1] work" }, {
      details: { spawned: { id: "0-Fix" } },
    });
    pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, settle("0-Fix"));
    // The run is gone after a resume: only the stored event can carry its spend back.
    capture();
    await pi.handlers.get("session_start")!({}, fake.ctx);
    expect(await renderBoard(pi, fake)).toContain("[t1] $0.42 TOPIC Panes");
  });

  test("a branch switch drops stale attribution instead of billing the new branch's twin", async () => {
    const { pi, fake } = setup({ usage: { ...ZERO_USAGE, cost: 1, subagentCost: 0 } });
    // Both branches carry the same permanent Oversight card and reuse the thread id `t2`.
    const oversight = {
      customType: EVENT_TYPE,
      data: { v: 1, kind: "create", id: "t1", title: "General", oversight: true, at: 1 },
    };
    pi.entries.push(oversight, {
      customType: EVENT_TYPE,
      data: { v: 1, kind: "open", id: "t2", title: "Panes", text: "Fix the gap", at: 2 },
    });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    let cost = 0.4;
    liveRun("0-Fix", () => cost);
    spawnRun(pi, fake, "call-1", "vibe_spawn", { prompt: "[ViBoard thread t2] Panes" }, {
      details: { spawned: { id: "0-Fix" } },
    });
    // Branch A's own t2 takes the first turn.
    expect(costEntries(pi).map(entry => entry.id)).toEqual(["t2"]);
    // The new branch numbers threads from scratch and so has a t2 of its own; the host keeps the
    // run alive across the switch.
    pi.entries.splice(
      0,
      pi.entries.length,
      oversight,
      { customType: EVENT_TYPE, data: { v: 1, kind: "open", id: "t2", title: "Panes again", text: "Fix the gap", at: 2 } },
    );
    await pi.handlers.get("session_branch")!({}, fake.ctx);
    cost = 0.7;
    pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, settle("0-Fix"));
    // Nothing lands on a card the run never served; the detached run persists on Oversight only.
    expect(costEntries(pi).map(entry => entry.id)).toEqual(["t1"]);
    const shown = await renderBoard(pi, fake);
    expect(shown).not.toContain("$0.40");
    expect(shown).toContain("[t2] TOPIC Panes again");
    // The spend it does carry shows in the one place a stranger run belongs.
    expect(shown).toContain("$1.70 OVERSIGHT General");
  });

  test("the marker is taught where the director reads it", () => {
    expect(VIBOARD_RULES).toContain("[ViBoard thread <id>]");
    expect(VIBOARD_RULES).toContain("[ViBoard plan <id> <slug>]");
    expect(VIBOARD_RULES).toContain("so spend lands on the card");
    expect(VIBOARD_RULES).toContain("`plan-drafter` worker");
    expect(VIBOARD_COMPACT_RULES).toContain("`plan-drafter` worker");
  });
});

const PLAN_PATH = "local://Auth-refresh-plan.md";

function planEvents(html: string): unknown[] {
  return [
    { v: 1, kind: "open", id: "t1", title: "Auth refresh", text: "plan it", at: 10, plan: { path: PLAN_PATH } },
    { v: 1, kind: "propose", id: "t1", path: PLAN_PATH, text: "Plan: body", html, at: 20 },
  ];
}

async function seed(pi: FakePi, fake: FakeCtx, events: unknown[]): Promise<void> {
  for (const data of events) pi.entries.push({ customType: EVENT_TYPE, data });
  await pi.handlers.get("session_start")!({}, fake.ctx);
}

/** Leave the auto-opened form, refocus it, and confirm the review is on screen. */
async function focusPlanForm(view: BoardView, label: string): Promise<void> {
  view.render(120);
  // The permanent Oversight thread leads the thread list; select the plan thread first.
  if (view.selectedThreadId !== "t1") view.reveal("t1", "threads");
  view.render(120);
  view.handleInput("\x1b");
  view.render(120);
  for (let step = 0; step < 4 && view.focus !== "form"; step += 1) view.handleInput("\t");
  expect(view.selectedThreadId).toBe("t1");
  expect(view.focus).toBe("form");
  expect(view.render(120).join("\n")).toContain(label);
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
}

describe("planning threads", () => {
  test("plan opens a thread with its file, worker brief, and read-only contract", async () => {
    const { pi, tool, fake } = setup({ agents: ["scout"] });
    const result = await tool.execute("1", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
    expect(result.details).toMatchObject({ action: "plan", id: "t1", open: 1 });
    expect(result.content[0]!.text).toContain(`plan file ${PLAN_PATH}`);
    expect(result.content[0]!.text).toContain("stage drafting");
    expect(result.content[0]!.text).toContain("viboard_propose posts it for the operator's decision");
    expect(result.content[0]!.text).toContain("Plan stage: drafting");
    expect(result.content[0]!.text).not.toContain("Keep the repo read-only");
    expect(stored(pi, 0)).toMatchObject({ kind: "open", id: "t1", plan: { path: PLAN_PATH } });
  });

  test("an unapproved plan thread refuses close and stays open", async () => {
    const { pi, tool, fake } = setup();
    await tool.execute("1", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
    const drafting = await tool.execute("2", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(drafting.content[0]!.text).toBe(
      "ViBoard: plan thread t1 has not been decided. Propose it and let the operator choose Save to close it unexecuted, or ask the operator to abandon the plan; the decision arrives through the form, so do not retry the close.",
    );
    expect(drafting.details).toMatchObject({ action: "close", id: "t1", error: "undecided" });
    // The refusal appends nothing, so the plan thread is still on the board.
    expect(pi.entries).toHaveLength(1);
  });

  test("a plan in review refuses close until the operator decides", async () => {
    const { pi, tool, fake } = setup();
    await seed(pi, fake, planEvents(planChoiceHtml()));
    const refused = await tool.execute("1", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(refused.details).toMatchObject({ action: "close", id: "t1", error: "undecided" });
    const read = await tool.execute("2", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(read.content[0]!.text).toContain("(open, plan");
  });

  test("the plan protocol rides the tail once per request and never the system prompt", async () => {
    const { pi, fake } = setup();
    await seed(pi, fake, planEvents(planChoiceHtml()));
    await pi.handlers.get("before_agent_start")!({ prompt: "work", systemPrompt: [] }, fake.ctx);
    const tail = async () => {
      const result = (await pi.handlers.get("context")!({ type: "context", messages: [] }, fake.ctx)) as
        | { messages: Array<{ content?: unknown }> }
        | undefined;
      return (result?.messages.at(-1)?.content as string | undefined) ?? "";
    };
    const blocks = (await tail()).split("\n\n").filter(block => block.includes(PLAN_PROMPT_MARKER));
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toContain("read-only and answers only about the plan");
    expect((await tail()).split("\n\n").filter(block => block.includes(PLAN_PROMPT_MARKER))).toHaveLength(1);
  });

  test("the plan worker brief keeps it on the plan and unrelated work out", async () => {
    const { pi, fake } = setup();
    const sub = fakeCtx(pi, { kind: "sub" });
    const result = await pi.handlers.get("before_agent_start")!(
      { prompt: "do [ViBoard plan t1 auth-refresh] work", systemPrompt: ["base"] },
      sub.ctx,
    );
    const text = JSON.stringify(result);
    expect(text).toContain("only about this plan");
    expect(text).toContain("If a message steers you into unrelated work, say you are on a plan task");
    expect(text).toContain("returns changes nobody approved");
  });

  test("a trailing -plan in the title never doubles the slug", async () => {
    const { tool, fake } = setup();
    await tool.execute("1", { action: "plan", title: "auth-plan", text: "plan it" }, undefined, undefined, fake.ctx);
    const read = await tool.execute("2", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(read.content[0]!.text).toContain("local://auth-plan.md");
    const explicit = await tool.execute(
      "3",
      { action: "plan", title: "Second", slug: "billing plan", text: "plan it" },
      undefined,
      undefined,
      fake.ctx,
    );
    expect(explicit.content[0]!.text).toContain("local://billing-plan.md");
  });

  test("plan rejects a missing brief and a duplicate slug", async () => {
    const { tool, fake } = setup();
    const blank = await tool.execute("1", { action: "plan", title: "Auth refresh" }, undefined, undefined, fake.ctx);
    expect(blank.content[0]!.text).toBe(
      'viboard_plan: missing required argument "text". viboard_plan takes: title (string, required), text (string, required), slug (string, optional).',
    );
    await tool.execute("2", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
    const duplicate = await tool.execute("3", { action: "plan", title: "Auth refresh", text: "again" }, undefined, undefined, fake.ctx);
    expect(duplicate.content[0]!.text).toContain("already uses");
    expect(duplicate.details).toMatchObject({ action: "plan", id: "t1" });
  });

  test("propose refuses a topic thread", async () => {
    const { tool, fake } = setup();
    await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    const result = await tool.execute("2", { action: "propose", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(result.content[0]!.text).toBe("ViBoard: thread t1 is not a plan thread; open one with viboard_plan.");
  });

  test("propose reports a missing plan file and leaves the thread drafting", async () => {
    const dir = await mkdtemp(join(tmpdir(), "viboard-plan-"));
    try {
      const { tool, fake } = setup({ artifactsDir: dir });
      await tool.execute("1", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
      const result = await tool.execute("2", { action: "propose", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(result.content[0]!.text).toBe(`ViBoard: no plan file at ${PLAN_PATH}; write it before proposing.`);
      const read = await tool.execute("3", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(read.content[0]!.text).toContain("· drafting");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("propose without query posts the unchanged three-choice form", async () => {
    const dir = await mkdtemp(join(tmpdir(), "viboard-plan-"));
    try {
      const { pi, tool, fake } = setup({ artifactsDir: dir });
      planWriter(pi);
      await tool.execute("1", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
      await tool.execute(
        "2",
        { action: "propose", thread: "t1", text: "# Plan\n\n1. Add refresh." },
        undefined,
        undefined,
        fake.ctx,
      );
      const propose = pi.entries.map(entry => entry.data as StoredEvent).find(event => event.kind === "propose")!;
      expect(propose).toMatchObject({ kind: "propose", html: planChoiceHtml(), path: PLAN_PATH });
      expect("query" in propose).toBe(false);
      // An explicit empty list is the same standard form.
      await tool.execute("3", { action: "plan", title: "Second", text: "plan it" }, undefined, undefined, fake.ctx);
      await tool.execute(
        "4",
        { action: "propose", thread: "t2", text: "# Plan\n\n1. Add.", query: [] },
        undefined,
        undefined,
        fake.ctx,
      );
      const second = pi.entries
        .map(entry => entry.data as StoredEvent)
        .find(event => event.kind === "propose" && event.id === "t2")!;
      expect(second).toMatchObject({ html: planChoiceHtml() });
      expect("query" in second).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a propose query posts the question form and stores the questions", async () => {
    const dir = await mkdtemp(join(tmpdir(), "viboard-plan-"));
    try {
      const { pi, tool, fake } = setup({ artifactsDir: dir });
      planWriter(pi);
      await tool.execute("1", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
      const queries = [
        "The form chrome is still undecided; which border tone should it use?",
        "The plan's scope is open; should it include the optional table pass?",
      ];
      const proposed = await tool.execute(
        "2",
        { action: "propose", thread: "t1", text: "# Plan", query: queries },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(proposed.content[0]!.text).toContain("answers arrive as a refine pass");
      const propose = pi.entries.map(entry => entry.data as StoredEvent).find(event => event.kind === "propose")!;
      expect(propose).toMatchObject({ query: queries, html: planQuestionFormHtml(queries) });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("propose refuses a plan that asks a question without query", async () => {
    const dir = await mkdtemp(join(tmpdir(), "viboard-plan-"));
    try {
      const { pi, tool, fake } = setup({ artifactsDir: dir });
      planWriter(pi);
      await tool.execute("1", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
      const body =
        "# Plan\n\n## Assumptions and open questions\n\n1. Keep the border tone consistent with the board, or match omp.";
      const refused = await tool.execute(
        "2",
        { action: "propose", thread: "t1", text: body },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(refused.details).toMatchObject({ action: "propose", id: "t1", error: "form required" });
      expect(refused.content[0]!.text).toContain("`query`");
      expect(pi.entries.some(entry => (entry.data as StoredEvent).kind === "propose")).toBe(false);
      const asked = await tool.execute(
        "3",
        { action: "propose", thread: "t1", text: body, query: ["Match the board, or match omp exactly?"] },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(asked.content[0]!.text).toContain("answers arrive as a refine pass");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a bad propose query is refused before the plan file is written", async () => {
    const dir = await mkdtemp(join(tmpdir(), "viboard-plan-"));
    try {
      const { tool, fake } = setup({ artifactsDir: dir });
      await tool.execute("1", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
      const refused = await tool.execute(
        "2",
        { action: "propose", thread: "t1", text: "# Plan", query: ["a", "b", "c", "d", "e", "f", "g"] },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(refused.content[0]!.text).toContain("too many questions");
      expect(refused.details).toMatchObject({ action: "propose", id: "t1", error: "bad query" });
      expect(await Bun.file(join(dir, "local", "Auth-refresh-plan.md")).exists()).toBe(false);
      const long = await tool.execute(
        "3",
        { action: "propose", thread: "t1", text: "# Plan", query: ["x".repeat(501)] },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(long.content[0]!.text).toContain("too long");
      expect(long.details).toMatchObject({ action: "propose", id: "t1", error: "bad query" });
      expect(await Bun.file(join(dir, "local", "Auth-refresh-plan.md")).exists()).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a terse propose query is refused with nothing written", async () => {
    const dir = await mkdtemp(join(tmpdir(), "viboard-plan-"));
    try {
      const { tool, fake } = setup({ artifactsDir: dir });
      await tool.execute("1", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
      const refused = await tool.execute(
        "2",
        { action: "propose", thread: "t1", text: "# Plan", query: ["creds"] },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(refused.content[0]!.text).toContain("context sentence plus the question itself");
      expect(refused.content[0]!.text).toContain("Nothing was written");
      expect(refused.details).toMatchObject({ action: "propose", id: "t1", error: "query too terse" });
      expect(await Bun.file(join(dir, "local", "Auth-refresh-plan.md")).exists()).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a query propose never splits the plan", async () => {
    const dir = await mkdtemp(join(tmpdir(), "viboard-plan-"));
    try {
      const { pi, tool, fake } = setup({ artifactsDir: dir, planJudge: async () => judgeVote(true) });
      planWriter(pi);
      await tool.execute("1", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
      await tool.execute(
        "2",
        { action: "propose", thread: "t1", text: "# Plan", query: ["Which border tone should the form use?"] },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(pi.entries.some(entry => (entry.data as StoredEvent).kind === "split")).toBe(false);
      const propose = pi.entries.map(entry => entry.data as StoredEvent).find(event => event.kind === "propose")!;
      expect(propose).toMatchObject({ html: planQuestionFormHtml(["Which border tone should the form use?"]) });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("the query form draws its questions, hides the refine marker, and submits it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "viboard-plan-"));
    try {
      const queries = ["Which border tone should the form use?", "Should the optional table pass be included?"];
      const { pi, tool, fake, command } = setup({ artifactsDir: dir });
      planWriter(pi);
      await tool.execute("1", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
      await tool.execute(
        "2",
        { action: "propose", thread: "t1", text: "# Plan", query: queries },
        undefined,
        undefined,
        fake.ctx,
      );
      fake.actions.push(async ({ view }) => {
        view.reveal("t1", "threads");
        await focusPlanForm(view, queries[0]!);
        let frame = view.render(120).join("\n");
        expect(frame).toContain(queries[0]!);
        expect(frame).not.toContain("Execute the plan now");
        expect(frame).not.toContain('value="refine"');
        for (const char of "Match the board.") view.handleInput(char);
        view.handleInput("\t"); // q1 -> q2
        frame = view.render(120).join("\n");
        expect(frame).toContain(queries[1]!);
        view.handleInput("\t"); // q2 -> feedback
        frame = view.render(120).join("\n");
        expect(frame).toContain("Feedback for refine");
        expect(frame).not.toContain('value="refine"');
        for (const char of "Keep it small.") view.handleInput(char);
        view.handleInput("\t"); // feedback -> submit
        view.handleInput("\r");
        for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
        return undefined;
      });
      await command.handler("", fake.ctx);
      const reply = stored(pi, 4);
      expect(reply).toMatchObject({ kind: "reply", data: { decision: "refine", q1: "Match the board." } });
      expect(reply.text).toContain("A: Match the board.");
      expect(reply.text).toContain("A: (unanswered)");
      expect(reply.text).toContain("Feedback: Keep it small.");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a query form submit arrives as refine with every answer and the blank one named", async () => {
    const queries = ["Which border tone should the form use?", "Should the optional table pass be included?"];
    const { pi, deps, close } = await boardWith([
      { v: 1, kind: "open", id: "t1", title: "Auth refresh", text: "plan it", at: 10, plan: { path: PLAN_PATH } },
      {
        v: 1,
        kind: "propose",
        id: "t1",
        path: PLAN_PATH,
        text: "Plan: body",
        html: planQuestionFormHtml(queries),
        query: queries,
        at: 20,
      },
    ]);
    try {
      expect(
        await deps.sendForm("t1", { decision: "refine", q1: "x".repeat(1001), feedback: "Keep it small." }),
      ).toEqual({ ok: false, error: "ViBoard: answer 1 is too long (1001 > 1000 characters); shorten it." });
      expect(
        await deps.sendForm("t1", { decision: "refine", q1: "Match the board.", feedback: "x".repeat(4001) }),
      ).toEqual({ ok: false, error: "ViBoard: feedback is too long (4001 > 4000 characters); shorten it." });
      expect(
        await deps.sendForm("t1", {
          decision: "refine",
          q1: "Match the board.",
          q2: "",
          feedback: "Keep it small.",
        }),
      ).toEqual({ ok: true });
      const reply = pi.entries.map(entry => entry.data as StoredEvent).find(event => event.kind === "reply")!;
      expect(reply.text).toBe(
        `Plan file: ${PLAN_PATH}\n\nrefine\n\nQ: Which border tone should the form use?\nA: Match the board.\n\nQ: Should the optional table pass be included?\nA: (unanswered)\n\nFeedback: Keep it small.\n\nUpdate the plan file, answer or incorporate every Q/A above, then call viboard_propose again on thread t1. Do not implement yet.`,
      );
      expect(reply.data).toMatchObject({ decision: "refine", q1: "Match the board.", feedback: "Keep it small." });
      expect(deps.board().threads.get("t1")!.planStage).toBe("drafting");
    } finally {
      await close();
    }
  });

  test("an answered question form accepts blank feedback and names it (none)", async () => {
    const queries = ["Which border tone should the form use?", "Should the optional table pass be included?"];
    const { pi, deps, close } = await boardWith([
      { v: 1, kind: "open", id: "t1", title: "Auth refresh", text: "plan it", at: 10, plan: { path: PLAN_PATH } },
      {
        v: 1,
        kind: "propose",
        id: "t1",
        path: PLAN_PATH,
        text: "Plan: body",
        html: planQuestionFormHtml(queries),
        query: queries,
        at: 20,
      },
    ]);
    try {
      expect(
        await deps.sendForm("t1", { decision: "refine", q1: "Match the board.", q2: "Include it." }),
      ).toEqual({ ok: true });
      const reply = pi.entries.map(entry => entry.data as StoredEvent).find(event => event.kind === "reply")!;
      expect(reply.text).toBe(
        `Plan file: ${PLAN_PATH}\n\nrefine\n\nQ: Which border tone should the form use?\nA: Match the board.\n\nQ: Should the optional table pass be included?\nA: Include it.\n\nFeedback: (none)\n\nUpdate the plan file, answer or incorporate every Q/A above, then call viboard_propose again on thread t1. Do not implement yet.`,
      );
      expect(reply.data).toMatchObject({ decision: "refine", q1: "Match the board.", q2: "Include it." });
      expect(deps.board().threads.get("t1")!.planStage).toBe("drafting");
    } finally {
      await close();
    }
  });

  test("a query form with every answer blank and blank feedback is refused", async () => {
    const queries = ["Which border tone should the form use?", "Should the optional table pass be included?"];
    const { pi, deps, close } = await boardWith([
      { v: 1, kind: "open", id: "t1", title: "Auth refresh", text: "plan it", at: 10, plan: { path: PLAN_PATH } },
      {
        v: 1,
        kind: "propose",
        id: "t1",
        path: PLAN_PATH,
        text: "Plan: body",
        html: planQuestionFormHtml(queries),
        query: queries,
        at: 20,
      },
    ]);
    try {
      expect(await deps.sendForm("t1", { decision: "refine" })).toEqual({
        ok: false,
        error: "ViBoard: answer at least one question or add a note; nothing was submitted.",
      });
      expect(pi.entries.map(entry => entry.data as StoredEvent).some(event => event.kind === "reply")).toBe(false);
    } finally {
      await close();
    }
  });

  test("the three-choice refine still refuses blank feedback", async () => {
    const { deps, close } = await boardWith(planEvents(planChoiceHtml()));
    try {
      expect(await deps.sendForm("t1", { decision: "refine" })).toEqual({
        ok: false,
        error: "ViBoard: refine needs feedback; add a note or pick another option.",
      });
    } finally {
      await close();
    }
  });

  /** A `bash -c` writer stub that really stores the plan, like the host's exec would. */
  function planWriter(pi: FakePi): void {
    pi.exec = async (_command, args) => {
      const target = args[3]!;
      await mkdir(join(target, ".."), { recursive: true });
      await writeFile(target, args[4]!);
      return { stdout: "", stderr: "", code: 0, killed: false };
    };
  }

  test("plan tool results carry the stage, drafting or review", async () => {
    const dir = await mkdtemp(join(tmpdir(), "viboard-plan-"));
    try {
      const { pi, tool, fake } = setup({ artifactsDir: dir });
      planWriter(pi);
      const planned = await tool.execute(
        "1",
        { action: "plan", title: "Auth refresh", text: "plan it" },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(planned.content[0]!.text).toContain("Plan stage: drafting");
      expect(planned.content[0]!.text).toContain("propose when ready");
      const posted = await tool.execute(
        "2",
        { action: "post", thread: "t1", text: "still drafting" },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(posted.content[0]!.text).toContain("Plan stage: drafting");
      const proposed = await tool.execute(
        "3",
        { action: "propose", thread: "t1", text: "# Plan" },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(proposed.content[0]!.text).toContain("Plan stage: review");
      const reviewed = await tool.execute(
        "4",
        { action: "post", thread: "t1", text: "review underway" },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(reviewed.content[0]!.text).toContain("Plan stage: review");
      expect(reviewed.content[0]!.text).not.toContain("not proposed yet");
      // A topic thread carries no stage at all.
      const ask = await tool.execute("5", { action: "open", title: "Coffee", text: "tea" }, undefined, undefined, fake.ctx);
      expect(ask.content[0]!.text).not.toContain("Plan stage:");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("propose writes the plan from its text, posts it, and waits for the review answer before another", async () => {
    const dir = await mkdtemp(join(tmpdir(), "viboard-plan-"));
    try {
      const { pi, tool, fake } = setup({ artifactsDir: dir });
      planWriter(pi);
      await tool.execute("1", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
      const body = "# Plan\n\n1. Add refresh.\n2. Roll back.\n";
      const first = await tool.execute("2", { action: "propose", thread: "t1", text: body }, undefined, undefined, fake.ctx);
      expect(first.content[0]!.text).toContain("is in review");
      // The writer gets the path positionally; the markdown never enters the shell program.
      const call = pi.execCalls.find(entry => entry.command === "bash")!;
      expect(call.args[0]).toBe("-c");
      expect(call.args[1]).toContain('printf %s "$2" > "$1"');
      expect(call.args[2]).toBe("_");
      expect(call.args[3]!.endsWith(join("local", "Auth-refresh-plan.md"))).toBe(true);
      // normalizeMessage trims the composed markdown before it is stored.
      expect(call.args[4]).toBe(body.trim());
      expect(await Bun.file(join(dir, "local", "Auth-refresh-plan.md")).text()).toBe(body.trim());
      expect(stored(pi, 1)).toMatchObject({ kind: "propose", id: "t1", path: PLAN_PATH });
      expect(stored(pi, 1).text).toContain("2. Roll back.");
      expect(stored(pi, 1).html).toContain('<input type="radio" name="decision"');

      // Its own review form is unanswered, so a re-propose waits: nothing written, nothing appended.
      const revised = "# Plan\n\n1. Add refresh.\n2. Roll back.\n3. Emit metrics.\n";
      const second = await tool.execute("3", { action: "propose", thread: "t1", text: revised }, undefined, undefined, fake.ctx);
      expect(second.content[0]!.text).toBe(
        "ViBoard: thread t1 has an open form; wait for the operator's answer before proposing.",
      );
      expect(second.details).toMatchObject({ action: "propose", id: "t1", error: "form open" });
      expect(pi.execCalls.filter(entry => entry.command === "bash")).toHaveLength(1);
      expect(pi.entries).toHaveLength(2);
      expect(await Bun.file(join(dir, "local", "Auth-refresh-plan.md")).text()).toBe(body.trim());
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("propose refuses a plan thread with an open question form and appends nothing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "viboard-plan-"));
    try {
      const { pi, tool, fake } = setup({ artifactsDir: dir });
      planWriter(pi);
      await tool.execute("1", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
      await tool.execute(
        "2",
        { action: "post", thread: "t1", text: "Which store?", html: "<form><input name=\"store\"></form>" },
        undefined,
        undefined,
        fake.ctx,
      );
      const refused = await tool.execute(
        "3",
        { action: "propose", thread: "t1", text: "# Plan" },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(refused.content[0]!.text).toBe(
        "ViBoard: thread t1 has an open form; wait for the operator's answer before proposing.",
      );
      expect(refused.details).toMatchObject({ action: "propose", id: "t1", error: "form open" });
      expect(pi.execCalls.filter(entry => entry.command === "bash")).toHaveLength(0);
      expect(pi.entries).toHaveLength(2);
      expect(await Bun.file(join(dir, "local", "Auth-refresh-plan.md")).exists()).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("propose lands once the operator answers the form", async () => {
    const dir = await mkdtemp(join(tmpdir(), "viboard-plan-"));
    try {
      const { pi, tool, fake } = setup({ artifactsDir: dir });
      planWriter(pi);
      await seed(pi, fake, [
        { v: 1, kind: "open", id: "t1", title: "Auth refresh", text: "plan it", at: 10, plan: { path: PLAN_PATH } },
        { v: 1, kind: "post", id: "t1", text: "Which store?", html: "<form><input name=\"store\"></form>", at: 20 },
        { v: 1, kind: "reply", id: "t1", text: "redis", data: { store: "redis" }, at: 30 },
      ]);
      const proposed = await tool.execute(
        "1",
        { action: "propose", thread: "t1", text: "# Plan\n\n1. Add refresh." },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(proposed.content[0]!.text).toContain("is in review");
      expect(await Bun.file(join(dir, "local", "Auth-refresh-plan.md")).text()).toBe("# Plan\n\n1. Add refresh.");
      expect(stored(pi, pi.entries.length - 1)).toMatchObject({ kind: "propose", id: "t1", path: PLAN_PATH });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  const SPLIT_PARTS = JSON.stringify({
    parts: [
      { title: "Token store", scope: "Move token storage behind the vault boundary." },
      { title: "Refresh API", scope: "Add the refresh endpoint on top of the store." },
    ],
  });

  /** The normal single review: the plan file is posted and no split is recorded. */
  async function expectSinglePropose(
    options: FakeCtxOptions,
    decisions: Array<{ call: string; text: string }>,
  ): Promise<void> {
    const dir = await mkdtemp(join(tmpdir(), "viboard-plan-"));
    try {
      const { pi, tool, fake } = setup({ artifactsDir: dir, ...options });
      planWriter(pi);
      await tool.execute("1", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
      const result = await tool.execute(
        "2",
        { action: "propose", thread: "t1", text: "# Plan\n\n1. Add refresh." },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(result.content[0]!.text).toContain("is in review");
      expect(pi.entries).toHaveLength(2 + decisions.length);
      expect(stored(pi, 0)).toMatchObject({ kind: "open", id: "t1" });
      decisions.forEach((decision, index) => {
        expect(stored(pi, index + 1)).toMatchObject({ kind: "decision", id: "t1", ...decision });
      });
      expect(stored(pi, pi.entries.length - 1)).toMatchObject({ kind: "propose", id: "t1", path: PLAN_PATH });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  test("propose splits a judged plan into child threads and posts no review", async () => {
    const dir = await mkdtemp(join(tmpdir(), "viboard-plan-"));
    try {
      const { pi, tool, fake } = setup({
        artifactsDir: dir,
        planJudge: async () => judgeVote(true, 71),
        ephemeral: async request => {
          expect(request.tools).toBe(false);
          expect(request.purpose).toBe("viboard-plan-split");
          return { replyText: SPLIT_PARTS };
        },
      });
      planWriter(pi);
      await tool.execute("1", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
      const result = await tool.execute(
        "2",
        { action: "propose", thread: "t1", text: "# Plan\n\n1. Add refresh." },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(result.content[0]!.text).toContain("Plan t1 was decomposed into 2 child plan threads");
      expect(result.content[0]!.text).toContain('t2 "Token store" (local://Token-store-plan.md)');
      expect(result.content[0]!.text).toContain('t3 "Refresh API" (local://Refresh-API-plan.md)');
      expect(result.details).toMatchObject({ action: "propose", id: "t1" });
      expect(pi.entries).toHaveLength(4);
      expect(stored(pi, 1)).toMatchObject({
        kind: "decision",
        id: "t1",
        call: "plan-split",
        text: "Should this plan be split into child plans (60%)? Yes (71%)",
      });
      expect(stored(pi, 2)).toMatchObject({
        kind: "decision",
        id: "t1",
        call: "split",
        text: "Plan split: 2 child plans — Token store; Refresh API",
      });
      expect(stored(pi, 3)).toMatchObject({ kind: "split", id: "t1" });
      const list = await tool.execute("3", { action: "list" }, undefined, undefined, fake.ctx);
      expect(list.content[0]!.text).toContain('t2 [plan drafting] "Token store"');
      expect(list.content[0]!.text).toContain('t3 [plan drafting] "Refresh API"');
      expect(list.content[0]!.text).not.toContain("t1");
      // No review form was posted, so no review notification fired either.
      expect(fake.notes.some(note => note.message.includes("plan review waiting"))).toBe(false);
      // The parent's plan file stays; the children have none until each is drafted and proposed.
      expect(await Bun.file(join(dir, "local", "Auth-refresh-plan.md")).text()).toBe("# Plan\n\n1. Add refresh.");
      expect(await Bun.file(join(dir, "local", "Token-store-plan.md")).exists()).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a disagreeing, failing, absent, throwing, or invalid split falls back to one review", async () => {
    await expectSinglePropose({ planJudge: async () => judgeVote(false, 38) }, [
      { call: "plan-split", text: "Should this plan be split into child plans (60%)? No (38%)" },
    ]);
    await expectSinglePropose(
      {
        planJudge: async () => {
          throw new Error("judge down");
        },
      },
      [],
    );
    await expectSinglePropose({ planJudge: async () => judgeVote(true, 71) }, [
      { call: "plan-split", text: "Should this plan be split into child plans (60%)? Yes (71%)" },
    ]);
    await expectSinglePropose(
      {
        planJudge: async () => judgeVote(true, 71),
        ephemeral: async () => {
          throw new Error("side turn down");
        },
      },
      [{ call: "plan-split", text: "Should this plan be split into child plans (60%)? Yes (71%)" }],
    );
    await expectSinglePropose(
      { planJudge: async () => judgeVote(true, 71), ephemeral: async () => ({ replyText: "not json" }) },
      [{ call: "plan-split", text: "Should this plan be split into child plans (60%)? Yes (71%)" }],
    );
  });

  test("a child slug colliding with an existing plan path falls back to one review", async () => {
    await expectSinglePropose(
      {
        planJudge: async () => judgeVote(true, 71),
        ephemeral: async () => ({
          replyText: JSON.stringify({
            parts: [
              { title: "Auth refresh", scope: "The parent's own slug." },
              { title: "Refresh API", scope: "Add the refresh endpoint." },
            ],
          }),
        }),
      },
      [
        { call: "plan-split", text: "Should this plan be split into child plans (60%)? Yes (71%)" },
        { call: "split", text: "Plan split: 2 child plans — Auth refresh; Refresh API" },
      ],
    );
  });

  test("a split append failure returns an error and leaves the board untouched", async () => {
    const dir = await mkdtemp(join(tmpdir(), "viboard-plan-"));
    try {
      const { pi, tool, fake } = setup({
        artifactsDir: dir,
        planJudge: async () => judgeVote(true),
        ephemeral: async () => ({ replyText: SPLIT_PARTS }),
      });
      planWriter(pi);
      await tool.execute("1", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
      pi.appendError = new Error("disk full");
      const failed = await tool.execute(
        "2",
        { action: "propose", thread: "t1", text: "# Plan\n\n1. Add refresh." },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(failed.content[0]!.text).toBe("ViBoard: could not save the plan split (disk full); not proposed.");
      expect(failed.details).toMatchObject({ action: "propose", id: "t1", error: "append failed" });
      expect(pi.entries).toHaveLength(1);
      const list = await tool.execute("3", { action: "list" }, undefined, undefined, fake.ctx);
      expect(list.content[0]!.text).toContain("t1 [plan drafting]");
      expect(list.content[0]!.text).not.toContain("t2");
      // The abandoned attempt's ids were released: a retry still starts at t2.
      pi.appendError = undefined;
      const retry = await tool.execute(
        "4",
        { action: "propose", thread: "t1", text: "# Plan\n\n1. Add refresh." },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(retry.content[0]!.text).toContain('t2 "Token store"');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("propose with text and no local protocol host refuses without appending", async () => {
    const { pi, tool, fake } = setup();
    const result = await tool.execute("1", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
    expect(result.content[0]!.text).toContain("plan file");
    const propose = await tool.execute("2", { action: "propose", thread: "t1", text: "# Plan" }, undefined, undefined, fake.ctx);
    expect(propose.content[0]!.text).toBe("ViBoard: this host cannot store plan files; the plan was not saved.");
    expect(pi.entries).toHaveLength(1);
  });

  test("propose fails cleanly when the writer exits non-zero", async () => {
    const dir = await mkdtemp(join(tmpdir(), "viboard-plan-"));
    try {
      const { pi, tool, fake } = setup({ artifactsDir: dir });
      pi.exec = async () => ({ stdout: "", stderr: "disk full\n", code: 1, killed: false });
      await tool.execute("1", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
      const propose = await tool.execute("2", { action: "propose", thread: "t1", text: "# Plan" }, undefined, undefined, fake.ctx);
      expect(propose.content[0]!.text).toBe("ViBoard: could not write the plan file (disk full); not proposed.");
      expect(pi.entries).toHaveLength(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("propose without text still posts a plan file written elsewhere", async () => {
    const dir = await mkdtemp(join(tmpdir(), "viboard-plan-"));
    try {
      await mkdir(join(dir, "local"), { recursive: true });
      await writeFile(join(dir, "local", "Auth-refresh-plan.md"), "# Plan\n\nfrom a worker\n");
      const { pi, tool, fake } = setup({ artifactsDir: dir });
      await tool.execute("1", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
      const result = await tool.execute("2", { action: "propose", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(result.content[0]!.text).toContain("is in review");
      expect(stored(pi, 1).text).toContain("from a worker");
      expect(pi.execCalls.filter(entry => entry.command === "bash")).toHaveLength(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("propose stores the plan body and the decision form", async () => {
    const dir = await mkdtemp(join(tmpdir(), "viboard-plan-"));
    try {
      await mkdir(join(dir, "local"), { recursive: true });
      await writeFile(join(dir, "local", "Auth-refresh-plan.md"), "# Plan\n\nstep one\n");
      const { pi, tool, fake } = setup({ artifactsDir: dir });
      await tool.execute("1", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
      const result = await tool.execute("2", { action: "propose", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(result.content[0]!.text).toContain("is in review");
      const propose = stored(pi, 1);
      expect(propose).toMatchObject({ kind: "propose", id: "t1", path: PLAN_PATH });
      expect(propose.text?.startsWith(`Plan: ${PLAN_PATH}\n\n# Plan`)).toBe(true);
      expect(propose.html).toContain('<input type="radio" name="decision"');
      expect(propose.html).toContain('<textarea name="feedback">');
      expect(fake.notes).toContainEqual({
        message: "ViBoard: plan review waiting on thread t1; run /viboard to decide.",
        type: "info",
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a plan too large for one review is refused and nothing is appended", async () => {
    const dir = await mkdtemp(join(tmpdir(), "viboard-plan-"));
    try {
      await mkdir(join(dir, "local"), { recursive: true });
      await writeFile(join(dir, "local", "Auth-refresh-plan.md"), "x".repeat(MAX_MESSAGE + 1));
      const { pi, tool, fake } = setup({ artifactsDir: dir });
      await tool.execute("1", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
      const result = await tool.execute("2", { action: "propose", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(result.content[0]!.text).toBe(planTooLargeError(MAX_MESSAGE + 1));
      expect(result.details).toMatchObject({ action: "propose", id: "t1", error: "plan too large" });
      expect(pi.entries).toHaveLength(1);
      const thread = rebuildBoard(fake.ctx.sessionManager.getBranch()).threads.get("t1")!;
      expect(thread.planStage).toBe("drafting");
      expect(thread.messages.map(message => message.text)).toEqual(["plan it"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a plan just under the review cap is proposed and replayed whole", async () => {
    const dir = await mkdtemp(join(tmpdir(), "viboard-plan-"));
    try {
      await mkdir(join(dir, "local"), { recursive: true });
      const header = `Plan: ${PLAN_PATH}\n\n`;
      const last = "LAST LINE OF THE PLAN";
      const room = MAX_MESSAGE - header.length;
      const body = `# Plan\n\n${"step\n\n".repeat(Math.floor((room - 8 - last.length) / 6))}${last}`;
      expect(body.length).toBeLessThanOrEqual(room);
      await writeFile(join(dir, "local", "Auth-refresh-plan.md"), body);
      const { pi, tool, fake } = setup({ artifactsDir: dir });
      await tool.execute("1", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
      const result = await tool.execute("2", { action: "propose", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(result.content[0]!.text).toContain("is in review");
      const propose = stored(pi, 1);
      expect(propose.text?.endsWith(last)).toBe(true);
      expect(propose.text).not.toContain("plan truncated");
      const thread = rebuildBoard(fake.ctx.sessionManager.getBranch()).threads.get("t1")!;
      expect(thread.messages.at(-1)!.text.endsWith(last)).toBe(true);
      const rows = conversationLines(thread, 80, identityTheme.fg, text => text.split("\n"), Date.now(), identityTheme);
      expect(rows.join("\n")).toContain(last);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("an inline plan too large for one review gets the plan error and writes nothing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "viboard-plan-"));
    try {
      const { pi, tool, fake } = setup({ artifactsDir: dir });
      await tool.execute("1", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
      const result = await tool.execute(
        "2",
        { action: "propose", thread: "t1", text: "x".repeat(MAX_MESSAGE + 1) },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(result.content[0]!.text).toBe(planTooLargeError(MAX_MESSAGE + 1));
      expect(result.content[0]!.text).not.toContain("message is too long");
      expect(await Bun.file(join(dir, "local", "Auth-refresh-plan.md")).exists()).toBe(false);
      expect(pi.entries).toHaveLength(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a post over the message cap keeps the generic message error", async () => {
    const { pi, tool, fake } = setup();
    await tool.execute("1", { action: "open", title: "Storage", text: "first" }, undefined, undefined, fake.ctx);
    const result = await tool.execute(
      "2",
      { action: "post", thread: "t1", text: "x".repeat(MAX_MESSAGE + 1) },
      undefined,
      undefined,
      fake.ctx,
    );
    expect(result.content[0]!.text).toBe("ViBoard: message is too long (20001 > 20000 characters).");
    expect(pi.entries).toHaveLength(1);
  });

  test("refine returns the thread to drafting and a second propose reviews the rewritten plan", async () => {
    const dir = await mkdtemp(join(tmpdir(), "viboard-plan-"));
    try {
      await mkdir(join(dir, "local"), { recursive: true });
      const file = join(dir, "local", "Auth-refresh-plan.md");
      await writeFile(file, "# Plan\n\nstep one\n");
      const { pi, tool, fake, command } = setup({ artifactsDir: dir });
      await tool.execute("1", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
      await tool.execute("2", { action: "propose", thread: "t1" }, undefined, undefined, fake.ctx);
      fake.actions.push(async ({ view }) => {
        view.reveal("t1", "threads");
        await focusPlanForm(view, "Execute the plan now");
        view.handleInput("\x1b[B"); // Execute -> Refine
        view.handleInput("\r"); // choose refine, move to feedback
        for (const char of "Add a rollback step.") view.handleInput(char);
        view.handleInput("\t"); // feedback -> submit
        view.handleInput("\r");
        for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
        return undefined;
      });
      await command.handler("", fake.ctx);
      expect(stored(pi, 4)).toMatchObject({ kind: "reply", data: { decision: "refine", feedback: "Add a rollback step." } });
      let read = await tool.execute("3", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(read.content[0]!.text).toContain("· drafting");

      await writeFile(file, "# Plan\n\n1. Add refresh.\n2. Roll back.\n");
      const second = await tool.execute("4", { action: "propose", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(second.content[0]!.text).toContain("is in review");
      expect(stored(pi, 5)).toMatchObject({ kind: "propose", id: "t1", path: PLAN_PATH });
      expect(stored(pi, 5).text).toContain("2. Roll back.");
      read = await tool.execute("5", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(read.content[0]!.text).toContain("· review");

      fake.actions.push(async ({ view }) => {
        view.reveal("t1", "threads");
        expect(view.render(120).join("\n")).toContain("● plan review");
        return undefined;
      });
      await command.handler("", fake.ctx);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a proposal landing after a refine submit takes focus and its Enter decides", async () => {
    const dir = await mkdtemp(join(tmpdir(), "viboard-plan-"));
    try {
      await mkdir(join(dir, "local"), { recursive: true });
      const file = join(dir, "local", "Auth-refresh-plan.md");
      await writeFile(file, "# Plan\n\nstep one\n");
      const { pi, tool, fake, command } = setup({ artifactsDir: dir });
      await tool.execute("1", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
      await tool.execute("2", { action: "propose", thread: "t1" }, undefined, undefined, fake.ctx);
      fake.actions.push(async ({ view }) => {
        view.reveal("t1", "threads");
        await focusPlanForm(view, "Execute the plan now");
        view.handleInput("\x1b[B"); // Execute -> Refine
        view.handleInput("\r"); // choose refine, move to the feedback field
        for (const char of "Add a rollback step.") view.handleInput(char);
        view.handleInput("\t");
        view.handleInput("\r");
        for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
        expect(view.focus).toBe("input");
        // The director rewrites the plan and proposes again while the board stays mounted.
        await writeFile(file, "# Plan\n\n1. Add refresh.\n2. Roll back.\n");
        await tool.execute("3", { action: "propose", thread: "t1" }, undefined, undefined, fake.ctx);
        view.render(120);
        expect(view.focus).toBe("form");
        view.handleInput("\r"); // execute is preselected: choose it, move on
        view.handleInput("\t");
        view.handleInput("\r");
        for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
        return undefined;
      });
      await command.handler("", fake.ctx);
      expect(stored(pi, pi.entries.length - 1)).toMatchObject({ kind: "reply", data: { decision: "execute" } });
      expect(pi.sent.at(-1)).toEqual({
        text: formatReplyMessage(
          { id: "t1", title: "Auth refresh" } as Thread,
          formatDecisionReply("t1", PLAN_PATH, "execute", ""),
        ),
      });
      expect(pi.sent.at(-1)!.options).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("the board decision executes the plan", async () => {
    const { pi, tool, fake, command } = setup();
    await seed(pi, fake, planEvents(planChoiceHtml()));
    fake.actions.push(async ({ view }) => {
      await focusPlanForm(view, "Execute the plan now");
      view.handleInput("\t");
      view.handleInput("\t");
      view.handleInput("\r");
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      return undefined;
    });
    await command.handler("", fake.ctx);
    const thread = { id: "t1", title: "Auth refresh" } as Thread;
    expect(pi.sent).toEqual([
      { text: formatReplyMessage(thread, formatDecisionReply("t1", PLAN_PATH, "execute", "")) },
    ]);
    expect(pi.sent[0]!.options).toBeUndefined();
    expect(stored(pi, 4)).toMatchObject({ kind: "reply", id: "t1", data: { decision: "execute" } });
    const read = await tool.execute("9", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(read.content[0]!.text).toContain("· approved");
  });

  test("refine without feedback is rejected and stores nothing", async () => {
    const { pi, fake, command } = setup();
    await seed(
      pi,
      fake,
      planEvents('<form><label><input type="radio" name="decision" value="refine" checked> Refine</label></form>'),
    );
    fake.actions.push(async ({ view }) => {
      await focusPlanForm(view, "Refine");
      view.handleInput("\t");
      view.handleInput("\r");
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      return undefined;
    });
    await command.handler("", fake.ctx);
    expect(pi.sent).toHaveLength(0);
    expect(pi.entries).toHaveLength(4);
    const read = await (viboardTool(pi).execute("9", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx));
    expect(read.content[0]!.text).toContain("· review");
  });

  test("save stores the decision and closes the thread", async () => {
    const { pi, fake, command } = setup();
    await seed(pi, fake, planEvents('<form><label><input type="radio" name="decision" value="save" checked> Save</label></form>'));
    fake.actions.push(async ({ view }) => {
      await focusPlanForm(view, "Save");
      view.handleInput("\t");
      view.handleInput("\r");
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      return undefined;
    });
    await command.handler("", fake.ctx);
    expect(stored(pi, 4)).toMatchObject({ kind: "reply", data: { decision: "save" } });
    expect(stored(pi, 5)).toMatchObject({ kind: "close", id: "t1" });
    const list = await viboardTool(pi).execute("9", { action: "list" }, undefined, undefined, fake.ctx);
    expect(list.content[0]!.text).toBe(
      'Open ViBoard threads (2):\n- t2 [oversight] "General" · 1 message · last: Operator · "General"\n- t0 [todo 0/0] "TODO" · 1 message · last: Operator · "TODO"',
    );
  });

  test("an execute decision sets a one-shot ack naming the close", async () => {
    const { pi, fake, command } = setup();
    await seed(pi, fake, planEvents(planChoiceHtml()));
    fake.actions.push(async ({ view }) => {
      await focusPlanForm(view, "Execute the plan now");
      view.handleInput("\t");
      view.handleInput("\t");
      view.handleInput("\r");
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      return undefined;
    });
    await command.handler("", fake.ctx);
    const handler = pi.handlers.get("before_agent_start")!;
    const tail = async () => {
      const result = (await pi.handlers.get("context")!({ type: "context", messages: [] }, fake.ctx)) as
        | { messages: Array<{ content?: unknown }> }
        | undefined;
      return (result?.messages.at(-1)?.content as string | undefined) ?? "";
    };
    await handler({ prompt: "next", systemPrompt: [] }, fake.ctx);
    const ack = (await tail()).split("\n\n").filter(block => block.includes(VIBOARD_ACK_PROMPT_MARKER));
    expect(ack).toHaveLength(1);
    expect(ack[0]).toContain("plan t1 was approved");
    expect(ack[0]).toContain("call `viboard_close`");
    expect(ack[0]).toContain("after the operator's ctrl-r review it closes directly, otherwise they confirm");
    // One shot: the next turn carries no acknowledgment.
    await handler({ prompt: "next", systemPrompt: [] }, fake.ctx);
    expect((await tail()).split("\n\n").filter(block => block.includes(VIBOARD_ACK_PROMPT_MARKER))).toHaveLength(0);
  });

  test("a refine decision acks the next propose instead of the close", async () => {
    const { pi, fake, command } = setup();
    await seed(pi, fake, planEvents(planChoiceHtml()));
    fake.actions.push(async ({ view }) => {
      await focusPlanForm(view, "Refine the plan");
      view.handleInput("\x1b[B"); // Execute -> Refine
      view.handleInput("\r");
      for (const char of "Add a rollback step.") view.handleInput(char);
      // Tab reaches Submit; a second Tab would wrap back to the decision field.
      view.handleInput("\t");
      view.handleInput("\r");
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      return undefined;
    });
    await command.handler("", fake.ctx);
    await pi.handlers.get("before_agent_start")!({ prompt: "next", systemPrompt: [] }, fake.ctx);
    const result = (await pi.handlers.get("context")!({ type: "context", messages: [] }, fake.ctx)) as {
      messages: Array<{ content?: unknown }>;
    };
    const content = (result.messages.at(-1)?.content as string | undefined) ?? "";
    const ack = content.split("\n\n").filter(block => block.includes(VIBOARD_ACK_PROMPT_MARKER));
    expect(ack).toHaveLength(1);
    expect(ack[0]).toContain("the operator wants a refinement");
    expect(ack[0]).toContain("`viboard_propose` on t1 again");
    expect(ack[0]).not.toContain("was approved");
  });

  test("a plan decision sends no acknowledgment reminder", async () => {
    const { pi, fake, command } = setup();
    await seed(pi, fake, planEvents('<form><label><input type="radio" name="decision" value="save" checked> Save</label></form>'));
    fake.actions.push(async ({ view }) => {
      await focusPlanForm(view, "Save");
      view.handleInput("\t");
      view.handleInput("\r");
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      return undefined;
    });
    await command.handler("", fake.ctx);
    const prompt = await pi.handlers.get("before_agent_start")!({ prompt: "next", systemPrompt: [] }, fake.ctx);
    expect(JSON.stringify(prompt ?? [])).not.toContain(VIBOARD_ACK_PROMPT_MARKER);
  });

  test("subagent plan marker injects the research contract", async () => {
    const { pi } = setup();
    const handler = pi.handlers.get("before_agent_start")!;
    const sub = fakeCtx(pi, { kind: "sub" });
    const marked = await handler({ prompt: "do it [ViBoard plan t3 auth-refresh] now", systemPrompt: ["base"] }, sub.ctx);
    expect(JSON.stringify(marked)).toContain("local://auth-refresh-plan.md");
    expect(JSON.stringify(marked)).toContain("research only");
    // Both blocks are one-shot, and a plan worker never latches the worker note on later turns.
    const plain = (await handler({ prompt: "plain work", systemPrompt: ["base"] }, sub.ctx)) as {
      systemPrompt: string[];
    } | undefined;
    expect(JSON.stringify(plain ?? [])).not.toContain("Plan task:");
    expect(JSON.stringify(plain ?? [])).not.toContain(VIBE_WORKER_NOTE_MARKER);
  });

  test("a plan-scouter marker prompt skips the drafting contract while plan-drafter gets it", async () => {
    const { pi } = setup();
    const handler = pi.handlers.get("before_agent_start")!;
    const scouter = fakeCtx(pi, { kind: "sub", agentName: "plan-scouter" });
    const scouted = (await handler(
      { prompt: "survey auth [ViBoard plan t3 auth-refresh]", systemPrompt: ["base"] },
      scouter.ctx,
    )) as { systemPrompt?: string[] } | undefined;
    const scoutedText = (scouted?.systemPrompt ?? []).join("\n");
    expect(scoutedText).not.toContain("Plan task:");
    expect(scoutedText).not.toContain("Write the plan to");

    const drafter = fakeCtx(pi, { kind: "sub", agentName: "plan-drafter" });
    const drafted = (await handler(
      { prompt: "draft auth [ViBoard plan t3 auth-refresh]", systemPrompt: ["base"] },
      drafter.ctx,
    )) as { systemPrompt?: string[] } | undefined;
    const draftedText = (drafted?.systemPrompt ?? []).join("\n");
    expect(draftedText).toContain("Plan task:");
    expect(draftedText).toContain("Write the plan to local://auth-refresh-plan.md");
  });

  test("the plan protocol scopes read-only to the plan worker and stops once approved", async () => {
    const { pi, fake, deps, close } = await openBoard({
      agents: ["scout", "my-agent"],
      seed: (pi, fake) =>
        seed(pi, fake, [
          { v: 1, kind: "open", id: "t1", title: "Auth refresh", text: "plan it", at: 10, plan: { path: PLAN_PATH } },
        ]),
    });
    try {
      const handler = pi.handlers.get("before_agent_start")!;
      const tail = async () => {
        const result = (await pi.handlers.get("context")!({ type: "context", messages: [] }, fake.ctx)) as
          | { messages: Array<{ content?: unknown }> }
          | undefined;
        return (result?.messages.at(-1)?.content as string | undefined) ?? "";
      };
      await handler({ prompt: "work", systemPrompt: ["base"] }, fake.ctx);
      const text = await tail();
      expect(text).toContain("ViBoard plan thread");
      expect(text).toContain("read-only and answers only about the plan");
      expect(text).toContain("other threads, workers, and changes continue normally");
      expect(text).toContain("Never steer it into unrelated work");
      expect(text).toContain("Never implement before the operator approves");
      // The scoped rule replaces the old session-wide freeze.
      expect(text).not.toContain("keep the repo read-only");
      // No `task` tool in vibe, so no agent roster or plan marker recipe either.
      expect(text).not.toContain("scout, my-agent");
      // Approval is what settles the protocol; the thread survives until then and closes after agreement.
      await seed(pi, fake, [
        { v: 1, kind: "propose", id: "t1", path: PLAN_PATH, text: "Plan: body", html: planChoiceHtml(), at: 20 },
        { v: 1, kind: "reply", id: "t1", text: "answer", data: { decision: "execute" }, at: 30 },
      ]);
      await handler({ prompt: "work", systemPrompt: [] }, fake.ctx);
      expect(await tail()).not.toContain(PLAN_PROMPT_MARKER);
      const requested = await viboardTool(pi).execute(
        "9",
        { action: "close", thread: "t1" },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(requested.details).toMatchObject({ action: "close", id: "t1" });
      expect(requested.content[0]!.text).not.toContain("has not been decided");
      expect(await deps.sendForm("t1", { close_request: "close" })).toEqual({ ok: true });
      expect(deps.board().threads.get("t1")!.status).toBe("closed");
    } finally {
      await close();
    }
  });

  test("/viboard plan opens a plan thread with the whole brief", async () => {
    const brief = 'Plan the auth token refresh.\nKeep "quoted", `ticked` and → text in the opening message.';
    const { pi, fake, command } = setup({ actions: [{ kind: "close" }] });
    await command.handler(`plan ${brief}`, fake.ctx);
    expect(stored(pi, 0)).toMatchObject({
      kind: "open",
      title: "Plan the auth token refresh.",
      text: brief,
      plan: { path: "local://Plan-the-auth-token-refresh-plan.md" },
    });
    expect(fake.customCalls).toBe(1);
  });

  test("/viboard plan without a topic warns and creates nothing", async () => {
    const { pi, fake, command } = setup();
    await command.handler("plan", fake.ctx);
    expect(fake.notes).toContainEqual({
      message: "ViBoard: give the plan a topic, e.g. /viboard plan auth token refresh.",
      type: "warning",
    });
    expect(pi.entries).toHaveLength(0);
  });

  test("createPlanThread opens a brief-first plan thread with a free plan path", async () => {
    const { pi, deps, close } = await openBoard();
    const created = deps.createPlanThread?.("auth refresh");
    expect(created).toEqual({ ok: true, id: "t2" });
    expect(stored(pi, pi.entries.length - 1)).toMatchObject({
      kind: "open",
      title: "auth refresh",
      text: "auth refresh",
      plan: { path: "local://auth-refresh-plan.md" },
    });
    expect(deps.board().threads.get("t2")).toMatchObject({
      kind: "plan",
      planPath: "local://auth-refresh-plan.md",
    });
    await close();
  });

  test("createPlanThread refuses an empty title without appending", async () => {
    const { pi, deps, close } = await openBoard();
    const before = pi.entries.length;
    expect(deps.createPlanThread?.("")).toEqual({
      ok: false,
      error: "ViBoard: title is required (max 120 characters).",
    });
    expect(pi.entries).toHaveLength(before);
    await close();
  });

  test("the board's C-n Plan flow opens brief-first plan threads and suffixes duplicate paths", async () => {
    const { pi, deps, view, close } = await openBoard();
    const createPlan = (title: string): StoredEvent => {
      view.render(160);
      view.handleInput("\x0e");
      view.handleInput("j");
      view.handleInput("\r");
      for (const char of title) view.handleInput(char);
      view.handleInput("\r");
      return stored(pi, pi.entries.length - 1);
    };
    const first = createPlan("Auth refresh");
    expect(first).toMatchObject({
      kind: "open",
      title: "Auth refresh",
      text: "Auth refresh",
      plan: { path: "local://Auth-refresh-plan.md" },
    });
    expect(deps.board().threads.get(first.id!)).toMatchObject({
      kind: "plan",
      planPath: "local://Auth-refresh-plan.md",
      planStage: "drafting",
      status: "open",
    });
    const second = createPlan("Auth refresh");
    expect(second).toMatchObject({
      kind: "open",
      title: "Auth refresh",
      text: "Auth refresh",
      plan: { path: "local://Auth-refresh-2-plan.md" },
    });
    expect(deps.board().threads.get(second.id!)).toMatchObject({
      kind: "plan",
      planPath: "local://Auth-refresh-2-plan.md",
      planStage: "drafting",
      status: "open",
    });
    await close();
  });
});

/** Ten conversational rows with four operator replies: exactly the offer heuristic's band. */
function longTopic(): unknown[] {
  const events: unknown[] = [{ v: 1, kind: "open", id: "t1", title: "Auth refresh", text: "first", at: 10 }];
  let at = 20;
  for (let index = 0; index < 5; index += 1) {
    events.push({ v: 1, kind: "post", id: "t1", text: `step ${index}`, at: at++ });
    if (index < 4) events.push({ v: 1, kind: "reply", id: "t1", text: `answer ${index}`, at: at++ });
  }
  return events;
}

function offerPosts(pi: FakePi): StoredEvent[] {
  return pi.entries
    .map(entry => entry.data)
    .filter(
      (data): data is StoredEvent =>
        typeof data === "object" &&
        data !== null &&
        (data as StoredEvent).kind === "post" &&
        isPlanOfferForm((data as StoredEvent).html),
    );
}

/** The offer's judge and append run after `agent_end` returns; a few microtasks settle them. */
async function drainOffer(): Promise<void> {
  for (let step = 0; step < 20; step += 1) await Promise.resolve();
}

async function boardWith(events: unknown[], options: FakeCtxOptions = {}) {
  return await openBoard({
    ...options,
    seed: async (pi, fake) => {
      await seed(pi, fake, events);
    },
  });
}

describe("plan offer", () => {
  test("agent_end posts one plan offer on a thread past the band", async () => {
    const { pi, fake, deps, close } = await boardWith(longTopic(), { planCandidateJudge: async () => judgeVote(true, 71) });
    try {
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drainOffer();
      const posted = offerPosts(pi);
      expect(posted).toHaveLength(1);
      expect(posted[0]).toMatchObject({ kind: "post", id: "t1", text: PLAN_OFFER_TEXT, html: planOfferHtml() });
      const thread = deps.board().threads.get("t1")!;
      expect(thread.kind).toBe("topic");
      expect(activeFormMessage(thread)?.text).toBe(PLAN_OFFER_TEXT);
      expect(decisionEvents(pi)).toEqual([
        expect.objectContaining({
          kind: "decision",
          id: "t1",
          call: "plan-offer",
          text: "Should this conversation become a plan (60%)? Yes (71%)",
        }),
      ]);
      // The offer is the active form, so a second end adds nothing.
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drainOffer();
      expect(offerPosts(pi)).toHaveLength(1);
      expect(decisionEvents(pi)).toHaveLength(1);
    } finally {
      await close();
    }
  });

  test("an offer form holds the thread's replies and its countdown", async () => {
    const { pi, fake, deps, close } = await boardWith(longTopic(), { planCandidateJudge: async () => judgeVote(true) });
    try {
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drainOffer();
      expect(offerPosts(pi)).toHaveLength(1);
      // A turn is open, so the operator's next reply is held; the offer's form keeps it held.
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      expect(await deps.sendReply("t1", "held while the offer is open")).toEqual({ ok: true });
      expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
      expect(deps.updateCountdown!("t1")).toBeUndefined();
      expect(pi.sent.some(entry => entry.text.includes("held while the offer is open"))).toBe(false);
      // Answering keeps it a topic; the next turn boundary ships the held reply.
      expect(await deps.sendForm("t1", { plan_offer: "keep" })).toEqual({ ok: true });
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drainOffer();
      expect(pi.sent.some(entry => entry.text.includes("held while the offer is open"))).toBe(true);
    } finally {
      await close();
    }
  });

  test("no offer below ten messages or four operator messages", async () => {
    const events = [
      { v: 1, kind: "open", id: "t1", title: "Short", text: "first", at: 10 },
      ...Array.from({ length: 5 }, (_, index) => ({ v: 1, kind: "post", id: "t1", text: `d${index}`, at: 20 + index })),
      ...Array.from({ length: 3 }, (_, index) => ({ v: 1, kind: "reply", id: "t1", text: `o${index}`, at: 30 + index })),
      { v: 1, kind: "open", id: "t2", title: "Few operators", text: "first", at: 40 },
      ...Array.from({ length: 7 }, (_, index) => ({ v: 1, kind: "post", id: "t2", text: `d${index}`, at: 50 + index })),
      ...Array.from({ length: 2 }, (_, index) => ({ v: 1, kind: "reply", id: "t2", text: `o${index}`, at: 60 + index })),
    ];
    const { pi, fake, close } = await boardWith(events, { planCandidateJudge: async () => judgeVote(true) });
    try {
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drainOffer();
      expect(offerPosts(pi)).toHaveLength(0);
    } finally {
      await close();
    }
  });

  test("no second offer until the thread has grown six messages", async () => {
    const { pi, fake, deps, close } = await boardWith(longTopic(), { planCandidateJudge: async () => judgeVote(true) });
    try {
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drainOffer();
      expect(offerPosts(pi)).toHaveLength(1);
      // The answer row deactivates the form and counts as growth one.
      expect(await deps.sendForm("t1", { plan_offer: "keep" })).toEqual({ ok: true });
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drainOffer();
      expect(offerPosts(pi)).toHaveLength(1);
      for (let index = 0; index < 4; index += 1) {
        expect(await deps.sendReply("t1", `more ${index}`)).toEqual({ ok: true });
      }
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drainOffer();
      expect(offerPosts(pi)).toHaveLength(1);
      expect(await deps.sendReply("t1", "sixth")).toEqual({ ok: true });
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drainOffer();
      expect(offerPosts(pi)).toHaveLength(2);
    } finally {
      await close();
    }
  });

  test("an active form or a closed board skips the offer", async () => {
    const withForm = [
      ...longTopic(),
      { v: 1, kind: "post", id: "t1", text: "Pick one", html: '<form><input name="pick"></form>', at: 100 },
    ];
    const open = await boardWith(withForm, { planCandidateJudge: async () => judgeVote(true) });
    try {
      await open.pi.handlers.get("agent_end")!({}, open.fake.ctx);
      await drainOffer();
      expect(offerPosts(open.pi)).toHaveLength(0);
    } finally {
      await open.close();
    }
    // No board overlay: the offer is a board interaction, so nothing is posted.
    const { pi, fake } = setup({ planCandidateJudge: async () => judgeVote(true) });
    await seed(pi, fake, longTopic());
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    await drainOffer();
    expect(offerPosts(pi)).toHaveLength(0);
  });

  test("without a judge role the heuristic alone offers", async () => {
    const { pi, fake, close } = await boardWith(longTopic(), { planCandidateJudge: async () => undefined });
    try {
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drainOffer();
      expect(offerPosts(pi)).toHaveLength(1);
      expect(decisionEvents(pi)).toHaveLength(0);
    } finally {
      await close();
    }
  });

  test("a judge veto records a no-offer row and a failure falls back to the heuristic", async () => {
    const seen: Array<[string, string]> = [];
    const vetoed = await boardWith(longTopic(), {
      planCandidateJudge: async (title, transcript) => {
        seen.push([title, transcript]);
        return judgeVote(false, 38);
      },
    });
    try {
      await vetoed.pi.handlers.get("agent_end")!({}, vetoed.fake.ctx);
      await drainOffer();
      expect(offerPosts(vetoed.pi)).toHaveLength(0);
      const decision = vetoed.deps.board().threads.get("t1")!.messages.at(-1);
      expect(decision).toMatchObject({
        author: "decision",
        call: "plan-offer",
        text: "Should this conversation become a plan (60%)? No (38%)",
      });
      expect(decisionEvents(vetoed.pi)).toEqual([
        expect.objectContaining({
          kind: "decision",
          id: "t1",
          call: "plan-offer",
          text: "Should this conversation become a plan (60%)? No (38%)",
        }),
      ]);
      // The veto row is a durable marker: a second end neither re-judges nor duplicates it.
      const before = vetoed.deps.board().threads.get("t1")!.messages.length;
      await vetoed.pi.handlers.get("agent_end")!({}, vetoed.fake.ctx);
      await drainOffer();
      expect(offerPosts(vetoed.pi)).toHaveLength(0);
      expect(decisionEvents(vetoed.pi)).toHaveLength(1);
      expect(vetoed.deps.board().threads.get("t1")!.messages).toHaveLength(before);
    } finally {
      await vetoed.close();
    }
    // The seam receives the title and a bounded transcript of the conversation's own rows.
    expect(seen).toHaveLength(1);
    expect(seen[0]![0]).toBe("Auth refresh");
    expect(seen[0]![1]).toContain("Operator: answer 3");
    expect(seen[0]![1].length).toBeLessThanOrEqual(8_000);
    const failed = await boardWith(longTopic(), {
      planCandidateJudge: async () => {
        throw new Error("judge down");
      },
    });
    try {
      await failed.pi.handlers.get("agent_end")!({}, failed.fake.ctx);
      await drainOffer();
      expect(offerPosts(failed.pi)).toHaveLength(1);
      expect(decisionEvents(failed.pi)).toHaveLength(0);
    } finally {
      await failed.close();
    }
  });

  test("a stale judge answer past a new message appends nothing", async () => {
    const gate = Promise.withResolvers<JudgeVote | undefined>();
    const { pi, fake, deps, close } = await boardWith(longTopic(), { planCandidateJudge: async () => gate.promise });
    try {
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      // New conversation arrives before the vote: the snapshot no longer matches.
      expect(await deps.sendReply("t1", "late message")).toEqual({ ok: true });
      gate.resolve(judgeVote(true));
      await drainOffer();
      expect(offerPosts(pi)).toHaveLength(0);
      expect(decisionEvents(pi)).toHaveLength(0);
    } finally {
      await close();
    }
  });

  test("a stale false verdict records no Decision row and leaves the topic eligible", async () => {
    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<JudgeVote | undefined>();
    let calls = 0;
    const { pi, fake, deps, close } = await boardWith(longTopic(), {
      planCandidateJudge: async () => {
        calls += 1;
        if (calls === 1) {
          entered.resolve();
          return gate.promise;
        }
        return judgeVote(true, 71);
      },
    });
    try {
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await entered.promise;
      expect(await deps.sendReply("t1", "late message")).toEqual({ ok: true });
      gate.resolve(judgeVote(false, 38));
      await drainOffer();
      expect(offerPosts(pi)).toHaveLength(0);
      expect(decisionEvents(pi)).toHaveLength(0);
      expect(deps.board().threads.get("t1")!.messages.some(message => message.author === "decision")).toBe(false);
      const general = [...deps.board().threads.values()].find(thread => thread.kind === "oversight")!;
      expect(general.messages.some(message => message.author === "decision")).toBe(false);
      // No marker was written, so the next pass judges and offers normally.
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drainOffer();
      expect(calls).toBe(2);
      expect(offerPosts(pi)).toHaveLength(1);
      expect(decisionEvents(pi)).toEqual([
        expect.objectContaining({
          kind: "decision",
          id: "t1",
          call: "plan-offer",
          text: "Should this conversation become a plan (60%)? Yes (71%)",
        }),
      ]);
    } finally {
      await close();
    }
  });

  test("a false verdict for a thread closed during the await records nothing anywhere", async () => {
    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<JudgeVote | undefined>();
    const { pi, fake, deps, close } = await boardWith(longTopic(), {
      planCandidateJudge: async () => {
        entered.resolve();
        return gate.promise;
      },
    });
    try {
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await entered.promise;
      const closeEvent = buildCloseEvent("t1", Date.now());
      pi.entries.push({ customType: EVENT_TYPE, data: closeEvent });
      applyEvent(deps.board(), closeEvent);
      gate.resolve(judgeVote(false, 38));
      await drainOffer();
      expect(offerPosts(pi)).toHaveLength(0);
      expect(decisionEvents(pi)).toHaveLength(0);
      expect(deps.board().threads.get("t1")!.messages.some(message => message.author === "decision")).toBe(false);
      const general = [...deps.board().threads.values()].find(thread => thread.kind === "oversight")!;
      expect(general.messages.some(message => message.author === "decision")).toBe(false);
    } finally {
      await close();
    }
  });

  test("a failed offer append records no marker and the topic is re-judged next pass", async () => {
    let calls = 0;
    const { pi, fake, deps, close } = await boardWith(longTopic(), {
      planCandidateJudge: async () => {
        calls += 1;
        return judgeVote(true, 71);
      },
    });
    try {
      pi.appendError = new Error("disk full");
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drainOffer();
      expect(calls).toBe(1);
      expect(offerPosts(pi)).toHaveLength(0);
      expect(decisionEvents(pi)).toHaveLength(0);
      expect(deps.board().threads.get("t1")!.messages.some(message => message.author === "decision")).toBe(false);
      expect(pi.logger.warn.filter(line => line.includes("could not post the plan offer"))).toHaveLength(1);
      pi.appendError = undefined;
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drainOffer();
      expect(calls).toBe(2);
      expect(offerPosts(pi)).toHaveLength(1);
      expect(decisionEvents(pi)).toEqual([
        expect.objectContaining({
          kind: "decision",
          id: "t1",
          call: "plan-offer",
          text: "Should this conversation become a plan (60%)? Yes (71%)",
        }),
      ]);
    } finally {
      await close();
    }
  });

  test("accepting the offer promotes the thread and delivers the draft directive", async () => {
    const { pi, fake, deps, close } = await boardWith(longTopic(), { planCandidateJudge: async () => judgeVote(true) });
    try {
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drainOffer();
      expect(offerPosts(pi)).toHaveLength(1);
      const before = deps.board().threads.get("t1")!.messages.length;
      expect(await deps.sendForm("t1", { plan_offer: "move" })).toEqual({ ok: true });
      const thread = deps.board().threads.get("t1")!;
      expect(thread.kind).toBe("plan");
      expect(thread.planPath).toBe(PLAN_PATH);
      expect(thread.planStage).toBe("drafting");
      expect(thread.messages).toHaveLength(before + 1);
      expect(activeFormMessage(thread)).toBeUndefined();
      const stored = pi.entries.map(entry => entry.data) as StoredEvent[];
      expect(stored.find(data => data.kind === "promote")).toMatchObject({
        kind: "promote",
        id: "t1",
        plan: { path: PLAN_PATH },
      });
      expect(stored.at(-1)).toMatchObject({
        kind: "reply",
        id: "t1",
        text: formatPromoteReply("t1", PLAN_PATH),
        data: { plan_offer: "move" },
      });
      // The directive is the delivered message; the plan prompt/gate take over on the next turn.
      expect(pi.sent.at(-1)!.text).toContain("[ViBoard thread t1]");
      expect(pi.sent.at(-1)!.text).toContain(PLAN_PATH);
      expect(pi.sent.at(-1)!.text).toContain("propose");
      expect(stored.some(data => data.kind === "close")).toBe(false);
    } finally {
      await close();
    }
  });

  test("keep leaves the thread a topic and stores an ordinary reply", async () => {
    const { pi, fake, deps, close } = await boardWith(longTopic(), { planCandidateJudge: async () => judgeVote(true) });
    try {
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drainOffer();
      expect(await deps.sendForm("t1", { plan_offer: "keep" })).toEqual({ ok: true });
      const thread = deps.board().threads.get("t1")!;
      expect(thread.kind).toBe("topic");
      expect(thread.planPath).toBeUndefined();
      expect(thread.planStage).toBeUndefined();
      const stored = pi.entries.map(entry => entry.data) as StoredEvent[];
      expect(stored.some(data => data.kind === "promote")).toBe(false);
      expect(stored.at(-1)).toMatchObject({ kind: "reply", id: "t1", data: { plan_offer: "keep" } });
      expect(stored.at(-1)!.text?.startsWith("User answers:")).toBe(true);
      expect(pi.sent.at(-1)!.text).toContain("User answers:");
    } finally {
      await close();
    }
  });

  test("an unknown offer answer errors without appending or promoting", async () => {
    const { pi, fake, deps, close } = await boardWith(longTopic(), { planCandidateJudge: async () => judgeVote(true) });
    try {
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drainOffer();
      const before = pi.entries.length;
      expect(await deps.sendForm("t1", { plan_offer: "maybe" })).toEqual({
        ok: false,
        error: "ViBoard: pick move or keep.",
      });
      expect(pi.entries).toHaveLength(before);
      const thread = deps.board().threads.get("t1")!;
      expect(thread.kind).toBe("topic");
      expect(activeFormMessage(thread)?.text).toBe(PLAN_OFFER_TEXT);
    } finally {
      await close();
    }
  });

  test("a plan slug collision gains a suffix and the promotion lands", async () => {
    const events = [
      ...longTopic(),
      {
        v: 1,
        kind: "open",
        id: "t2",
        title: "Existing plan",
        text: "plan it",
        at: 200,
        plan: { path: PLAN_PATH },
      },
    ];
    const { pi, fake, deps, close } = await boardWith(events, { planCandidateJudge: async () => judgeVote(true) });
    try {
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drainOffer();
      expect(offerPosts(pi)).toHaveLength(1);
      expect(await deps.sendForm("t1", { plan_offer: "move" })).toEqual({ ok: true });
      expect(deps.board().threads.get("t1")!.planPath).toBe("local://Auth-refresh-2-plan.md");
    } finally {
      await close();
    }
  });
});

const DRAFTING_PLAN = [
  { v: 1, kind: "open", id: "t1", title: "Auth refresh", text: "plan it", at: 10, plan: { path: PLAN_PATH } },
];
function gateBlocks(result: unknown): string[] {
  const prompt = (result as { systemPrompt?: string[] } | undefined)?.systemPrompt ?? [];
  return prompt.filter(block => block.includes(PLAN_GATE_MARKER));
}

describe("plan gate", () => {
  /** The gate rides the per-request tail, so the cached system prompt never carries it. */
  async function gateBlocks(pi: FakePi, ctx: ExtensionContext): Promise<string[]> {
    const result = (await pi.handlers.get("context")!({ type: "context", messages: [] }, ctx)) as
      | { messages: Array<{ content?: unknown }> }
      | undefined;
    const content = (result?.messages.at(-1)?.content as string | undefined) ?? "";
    return content.split("\n\n").filter(block => block.includes(PLAN_GATE_MARKER));
  }

  test("a drafting plan thread gates the turn before it is proposed", async () => {
    const { pi, fake } = setup();
    await seed(pi, fake, DRAFTING_PLAN);
    const blocks = await gateBlocks(pi, fake.ctx);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toContain(`t1 ("Auth refresh", ${PLAN_PATH})`);
    expect(blocks[0]).toContain("drafting: not proposed yet");
    expect(blocks[0]).toContain("do not implement the plan");
    expect(blocks[0]).toContain("do not schedule its implementation");
    expect(blocks[0]).toContain("viboard_propose");
    expect(blocks[0]).toContain("the operator decides from the review form");
    expect(blocks[0]).toContain("do not propose or implement it until it is answered");
    expect(blocks[0]).toContain("Other threads and unrelated work continue normally");
  });

  test("the gate follows the stage: drafting, in review, then refined back to drafting", async () => {
    const { pi, fake } = setup();
    await seed(pi, fake, DRAFTING_PLAN);
    expect((await gateBlocks(pi, fake.ctx))[0]).toContain("drafting:");
    await seed(pi, fake, planEvents(planChoiceHtml()).slice(1));
    const review = await gateBlocks(pi, fake.ctx);
    expect(review).toHaveLength(1);
    expect(review[0]).toContain("review: waiting on the operator's decision");
    await seed(pi, fake, [
      { v: 1, kind: "reply", id: "t1", text: "tighten", data: { decision: "refine", feedback: "tighten" }, at: 30 },
    ]);
    expect((await gateBlocks(pi, fake.ctx))[0]).toContain("drafting:");
  });

  test("emits one gate block per request, never a second copy", async () => {
    const { pi, fake } = setup();
    await seed(pi, fake, DRAFTING_PLAN);
    expect(await gateBlocks(pi, fake.ctx)).toHaveLength(1);
    expect(await gateBlocks(pi, fake.ctx)).toHaveLength(1);
  });

  test("one gate block names every open plan thread and states each stage once", async () => {
    const { pi, fake } = setup();
    await seed(pi, fake, [
      ...DRAFTING_PLAN,
      { v: 1, kind: "open", id: "t2", title: "Billing", text: "plan it", at: 11, plan: { path: "local://Billing-plan.md" } },
    ]);
    const blocks = await gateBlocks(pi, fake.ctx);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toContain("t1 (");
    expect(blocks[0]).toContain("t2 (");
    expect(blocks[0]!.split("drafting: not proposed yet")).toHaveLength(2);
    expect(blocks[0]!.split("do not implement the plan")).toHaveLength(2);
  });

  test("no plan thread means no gate bytes", async () => {
    const { pi, fake } = setup();
    expect(await gateBlocks(pi, fake.ctx)).toHaveLength(0);
    await seed(pi, fake, [{ v: 1, kind: "open", id: "t1", title: "Coffee", text: "tea", at: 10 }]);
    expect(await gateBlocks(pi, fake.ctx)).toHaveLength(0);
  });

  test("an approved plan keeps the close duty in the gate and drops the plan protocol", async () => {
    const { pi, fake } = setup();
    await seed(pi, fake, [
      ...DRAFTING_PLAN,
      ...planEvents(planChoiceHtml()).slice(1),
      { v: 1, kind: "reply", id: "t1", text: "go", data: { decision: "execute" }, at: 40 },
    ]);
    const blocks = await gateBlocks(pi, fake.ctx);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toContain(`t1 ("Auth refresh", ${PLAN_PATH})`);
    expect(blocks[0]).toContain("approved: implement it, then call viboard_close when the work lands; ctrl-r closes directly");
    expect(JSON.stringify(blocks)).not.toContain(PLAN_PROMPT_MARKER);
  });
});

describe("plan gate record", () => {
  function gateSession(): { session: IrcSession; send: (event: unknown) => void; listeners: () => number } {
    const listeners = new Set<(event: AgentSessionEvent) => void>();
    return {
      session: {
        subscribe: listener => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      send: event => {
        for (const listener of [...listeners]) listener(event as AgentSessionEvent);
      },
      listeners: () => listeners.size,
    };
  }

  const toolStart = (toolName: string, callId = "tool-1", args: unknown = {}): unknown => ({
    type: "tool_execution_start",
    toolName,
    toolCallId: callId,
    args,
  });

  /** Drive one spawn through both hooks, the way the director's turn does. */
  function spawnMarked(pi: FakePi, fake: FakeCtx, runId: string, brief: string): void {
    pi.handlers.get("tool_execution_start")!(
      { type: "tool_execution_start", toolCallId: "spawn-1", toolName: "vibe_spawn", args: { prompt: brief } },
      fake.ctx,
    );
    pi.handlers.get("tool_execution_end")!(
      {
        type: "tool_execution_end",
        toolCallId: "spawn-1",
        toolName: "vibe_spawn",
        result: { details: { spawned: { id: runId } } },
        isError: false,
      },
      fake.ctx,
    );
  }

  const gateRows = (pi: FakePi): Array<{ id?: string; text?: string; notice?: string }> =>
    pi.entries
      .map(entry => entry.data as { kind?: string; id?: string; text?: string; notice?: string })
      .filter(data => data.kind === "reply" && data.notice === "gate");

  const MARKED = "[ViBoard plan t1 auth-refresh] research";

  test("a marked run's first edit while the plan is drafting appends one row", async () => {
    const run = gateSession();
    const { pi, fake } = setup({ ircSession: () => run.session });
    await seed(pi, fake, DRAFTING_PLAN);
    spawnMarked(pi, fake, "0-Plan", MARKED);
    expect(run.listeners()).toBe(1);
    run.send(toolStart("edit"));
    const rows = gateRows(pi);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "t1", text: "worker 0-Plan made changes before the plan decision" });
    // A second write is the same run, not a second row.
    run.send(toolStart("write", "tool-2"));
    expect(gateRows(pi)).toHaveLength(1);
  });

  test("the same write while the plan is in review appends one row", async () => {
    const run = gateSession();
    const { pi, fake } = setup({ ircSession: () => run.session });
    await seed(pi, fake, planEvents(planChoiceHtml()));
    spawnMarked(pi, fake, "0-Review", MARKED);
    run.send(toolStart("write"));
    expect(gateRows(pi).map(row => row.text)).toEqual([
      "worker 0-Review made changes before the plan decision",
    ]);
  });

  test("read-only work is never recorded, and an edit after it still is", async () => {
    const run = gateSession();
    const { pi, fake } = setup({ ircSession: () => run.session });
    await seed(pi, fake, DRAFTING_PLAN);
    spawnMarked(pi, fake, "0-Research", MARKED);
    for (const toolName of ["read", "grep", "glob"]) run.send(toolStart(toolName));
    expect(gateRows(pi)).toHaveLength(0);
    run.send(toolStart("edit"));
    expect(gateRows(pi)).toHaveLength(1);
  });

  test("a command tool before approval is recorded once", async () => {
    const run = gateSession();
    const { pi, fake } = setup({ ircSession: () => run.session });
    await seed(pi, fake, DRAFTING_PLAN);
    spawnMarked(pi, fake, "0-Shell", MARKED);
    for (const toolName of ["bash", "eval", "python"]) {
      run.send(toolStart(toolName, `tool-${toolName}`));
      expect(gateRows(pi)).toHaveLength(1);
    }
    run.send(toolStart("bash", "tool-repeat"));
    expect(gateRows(pi).map(row => row.text)).toEqual(["worker 0-Shell made changes before the plan decision"]);
  });

  test("with planGateShellTools off a command adds no row, and a later edit still does", async () => {
    const run = gateSession();
    const { pi, fake } = setup({
      ircSession: () => run.session,
      settings: async () => ({ planGateShellTools: false }),
    });
    await seed(pi, fake, DRAFTING_PLAN);
    spawnMarked(pi, fake, "0-Shell", MARKED);
    run.send(toolStart("bash", "tool-1"));
    run.send(toolStart("eval", "tool-2"));
    expect(gateRows(pi)).toHaveLength(0);
    run.send(toolStart("edit", "tool-3", { path: "src/auth.ts" }));
    expect(gateRows(pi).map(row => row.text)).toEqual(["worker 0-Shell made changes before the plan decision"]);
  });

  test("an approved plan and an unmarked brief are never recorded", async () => {
    const approved = gateSession();
    const first = setup({ ircSession: () => approved.session });
    await seed(first.pi, first.fake, [
      ...DRAFTING_PLAN,
      ...planEvents(planChoiceHtml()).slice(1),
      { v: 1, kind: "reply", id: "t1", text: "go", data: { decision: "execute" }, at: 40 },
    ]);
    spawnMarked(first.pi, first.fake, "0-Approved", MARKED);
    expect(approved.listeners()).toBe(0);
    approved.send(toolStart("edit"));
    expect(gateRows(first.pi)).toHaveLength(0);

    const bare = gateSession();
    const second = setup({ ircSession: () => bare.session });
    await seed(second.pi, second.fake, DRAFTING_PLAN);
    spawnMarked(second.pi, second.fake, "0-Bare", "no marker here");
    expect(bare.listeners()).toBe(0);
    bare.send(toolStart("edit"));
    expect(gateRows(second.pi)).toHaveLength(0);
  });

  test("the row survives replay, reads as a notice, and the watcher dies on reload", async () => {
    const run = gateSession();
    const { pi, fake, tool } = setup({ ircSession: () => run.session });
    await seed(pi, fake, DRAFTING_PLAN);
    spawnMarked(pi, fake, "0-Plan", MARKED);
    run.send(toolStart("edit"));
    expect(gateRows(pi)).toHaveLength(1);
    // A reload rebuilds the board from the stored events and drops the old run's watcher.
    await seed(pi, fake, []);
    expect(run.listeners()).toBe(0);
    const read = await tool.execute("2", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(read.content[0]!.text).toContain("Notice: worker 0-Plan made changes before the plan decision");
    let shown = "";
    fake.actions.push(async ({ view }) => {
      view.reveal("t1", "conversation");
      shown = view.render(120).join("\n");
      return undefined;
    });
    await pi.commands.get("viboard")!.handler("", fake.ctx);
    expect(shown).toContain("worker 0-Plan made changes before the plan decision");
    expect(shown).not.toContain("Operator ·");
  });

  test("the registry's removal drops the run's watcher", async () => {
    const registry = AgentRegistry.global();
    registry.register({ id: "0-Gate-Gone", displayName: "0-Gate-Gone", kind: "sub", session: null });
    try {
      const run = gateSession();
      const { pi, fake } = setup({ ircSession: () => run.session });
      await seed(pi, fake, DRAFTING_PLAN);
      spawnMarked(pi, fake, "0-Gate-Gone", MARKED);
      expect(run.listeners()).toBe(1);
      registry.unregister("0-Gate-Gone");
      expect(run.listeners()).toBe(0);
    } finally {
      registry.unregister("0-Gate-Gone");
    }
  });

  test("a local:// plan-file write is drafting, not a gate row", async () => {
    const run = gateSession();
    const { pi, fake } = setup({ ircSession: () => run.session, artifactsDir: "/tmp/viboard-artifacts" });
    await seed(pi, fake, DRAFTING_PLAN);
    spawnMarked(pi, fake, "0-Plan", MARKED);
    run.send(toolStart("write", "tool-1", { path: "local://auth-refresh-plan.md", content: "# Plan" }));
    expect(gateRows(pi)).toHaveLength(0);
    run.send(toolStart("edit", "tool-2", { path: "src/auth.ts" }));
    expect(gateRows(pi)).toHaveLength(1);
  });

  test("a write to an agent:// peer is a message, not a gate row", async () => {
    const run = gateSession();
    const { pi, fake } = setup({ ircSession: () => run.session, artifactsDir: "/tmp/viboard-artifacts" });
    await seed(pi, fake, DRAFTING_PLAN);
    spawnMarked(pi, fake, "0-Peer", MARKED);
    run.send(toolStart("write", "tool-1", { path: "agent://0-Sibling", content: "hi" }));
    expect(gateRows(pi)).toHaveLength(0);
    run.send(toolStart("edit", "tool-2", { path: "src/auth.ts" }));
    expect(gateRows(pi).map(row => row.text)).toEqual([
      "worker 0-Peer made changes before the plan decision",
    ]);
  });

  test("ast_edit is a writable tool for the gate", async () => {
    const run = gateSession();
    const { pi, fake } = setup({ ircSession: () => run.session, artifactsDir: "/tmp/viboard-artifacts" });
    await seed(pi, fake, DRAFTING_PLAN);
    spawnMarked(pi, fake, "0-Ast", MARKED);
    run.send(toolStart("ast_edit", "tool-1", { paths: ["src/auth.ts"] }));
    expect(gateRows(pi).map(row => row.text)).toEqual(["worker 0-Ast made changes before the plan decision"]);
  });

  test("a thread marker arms the watcher as well as a plan marker", async () => {
    const run = gateSession();
    const { pi, fake } = setup({ ircSession: () => run.session, artifactsDir: "/tmp/viboard-artifacts" });
    await seed(pi, fake, DRAFTING_PLAN);
    spawnMarked(pi, fake, "0-Thread", "[ViBoard thread t1] research");
    expect(run.listeners()).toBe(1);
    run.send(toolStart("edit", "tool-1", { path: "src/auth.ts" }));
    expect(gateRows(pi)).toHaveLength(1);
  });

  test("a plan-bound send arms the target's watcher", async () => {
    const run = gateSession();
    const { pi, fake } = setup({ ircSession: () => run.session, artifactsDir: "/tmp/viboard-artifacts" });
    await seed(pi, fake, DRAFTING_PLAN);
    pi.handlers.get("tool_execution_start")!(
      {
        type: "tool_execution_start",
        toolCallId: "send",
        toolName: "vibe_send",
        args: { session: "0-Hot", message: PLAN_PATH },
      },
      fake.ctx,
    );
    expect(run.listeners()).toBe(1);
    pi.handlers.get("tool_execution_end")!(
      { type: "tool_execution_end", toolCallId: "send", toolName: "vibe_send", result: {}, isError: false },
      fake.ctx,
    );
  });

  test("layer 1 and layer 2 share one notice row per run", async () => {
    const run = gateSession();
    const { pi, fake } = setup({ ircSession: () => run.session, artifactsDir: "/tmp/viboard-artifacts" });
    await seed(pi, fake, DRAFTING_PLAN);
    spawnMarked(pi, fake, "0-Plan", MARKED);
    pi.emit("omp-viboard:gate-block", { runId: "0-Plan", threadId: "t1" });
    run.send(toolStart("edit", "tool-2", { path: "src/auth.ts" }));
    expect(gateRows(pi)).toHaveLength(1);
  });
});

describe("plan workspace isolation", () => {
  const artifacts = "/tmp/viboard-t40-artifacts";
  const snapshots = (): Map<string, PlanGateSnapshot> => {
    const map = Reflect.get(globalThis, PLAN_GATE_GLOBAL_KEY);
    return map instanceof Map ? (map as Map<string, PlanGateSnapshot>) : new Map();
  };
  const snapshotRuns = (): string[] =>
    [...snapshots().values()].flatMap(snapshot => snapshot.runs.map(run => run.runId));

  beforeEach(() => snapshots().clear());
  afterEach(() => snapshots().clear());

  const spawn = (
    pi: FakePi,
    fake: FakeCtx,
    toolName: string,
    args: unknown,
    result: unknown,
  ): void => {
    pi.handlers.get("tool_execution_start")!(
      { type: "tool_execution_start", toolCallId: "spawn", toolName, args },
      fake.ctx,
    );
    pi.handlers.get("tool_execution_end")!(
      { type: "tool_execution_end", toolCallId: "spawn", toolName, result, isError: false },
      fake.ctx,
    );
  };

  const callTool = async (
    worker: { pi: FakePi; fake: FakeCtx },
    toolName: string,
    input: unknown,
  ): Promise<{ block?: boolean; reason?: string } | undefined> =>
    (await worker.pi.handlers.get("tool_call")!({ type: "tool_call", toolName, input }, worker.fake.ctx)) as
      | { block?: boolean; reason?: string }
      | undefined;

  test("a marker-bound worker may write its plan file but not the working tree", async () => {
    const worker = setup({ kind: "sub", agentId: "0-Plan", parentId: "Main", artifactsDir: artifacts });
    await worker.pi.handlers.get("before_agent_start")!(
      { ...startEvent, prompt: "[ViBoard plan t1 auth-refresh] research" },
      worker.fake.ctx,
    );
    const blocked = await callTool(worker, "write", { path: "src/auth.ts", content: "" });
    expect(blocked).toMatchObject({
      block: true,
      reason: expect.stringContaining("ViBoard: plan t1 (auth-refresh) is not approved yet"),
    });
    expect(await callTool(worker, "write", { path: "local://auth-refresh-plan.md", content: "# Plan" })).toBeUndefined();
    expect(await callTool(worker, "write", { path: "local://notes.md", content: "# Notes" })).toBeUndefined();
    expect(await callTool(worker, "write", { path: "agent://0-Sibling", content: "design note" })).toBeUndefined();
    expect(await callTool(worker, "write", { path: "agent://0-Sibling/model", content: "gpt" })).toMatchObject({
      block: true,
      reason: expect.stringContaining("plan t1 (auth-refresh)"),
    });
    expect(
      await callTool(worker, "edit", { path: "agent://0-Sibling", edits: [{ old_string: "a", new_string: "b" }] }),
    ).toMatchObject({ block: true, reason: expect.stringContaining("plan t1 (auth-refresh)") });
    expect(
      await callTool(worker, "edit", { path: "local://notes.md", edits: [{ old_string: "a", new_string: "b" }] }),
    ).toBeUndefined();
    expect(
      await callTool(worker, "write", { path: `${artifacts}/local/draft.md`, content: "# Draft" }),
    ).toBeUndefined();
    expect(await callTool(worker, "write", { path: "local://../src/auth.ts", content: "" })).toMatchObject({
      block: true,
    });
    expect(
      await callTool(worker, "edit", { path: "local://auth-refresh-plan.md", move: "/tmp/elsewhere.md" }),
    ).toMatchObject({ block: true });
    expect(await callTool(worker, "ast_edit", { ops: [{ pat: "a", out: "b" }] })).toMatchObject({ block: true });
    expect(
      await callTool(worker, "ast_edit", { ops: [{ pat: "a", out: "b" }], paths: ["src/auth.ts"] }),
    ).toMatchObject({ block: true });
    expect(
      await callTool(worker, "ast_edit", { ops: [{ pat: "a", out: "b" }], paths: ["local://notes.md"] }),
    ).toBeUndefined();
  });

  test("an unbound plan-drafter worker writes only inside local://", async () => {
    const worker = setup({
      kind: "sub",
      agentId: "0-Draft",
      agentName: "plan-drafter",
      parentId: "Main",
      artifactsDir: artifacts,
    });
    for (const [toolName, input] of [
      ["write", { path: "src/auth.ts", content: "" }],
      ["edit", { path: "src/auth.ts", edits: [{ old_string: "a", new_string: "b" }] }],
      ["ast_edit", { ops: [{ pat: "a", out: "b" }], paths: ["src/auth.ts"] }],
      ["write", { path: "local://../src/auth.ts", content: "" }],
    ] as const) {
      expect(await callTool(worker, toolName, input)).toMatchObject({
        block: true,
        reason: expect.stringContaining("plan-drafter worker may write only inside the session local:// root"),
      });
    }
    expect(await callTool(worker, "write", { path: "local://plan.md", content: "# Plan" })).toBeUndefined();
    expect(
      await callTool(worker, "edit", { path: "local://notes.md", edits: [{ old_string: "a", new_string: "b" }] }),
    ).toBeUndefined();
    expect(await callTool(worker, "write", { path: "agent://0-Sibling", content: "design note" })).toBeUndefined();

    // An ordinary unbound task or sonic worker is unaffected.
    for (const agentName of ["task", "sonic"]) {
      const ordinary = setup({
        kind: "sub",
        agentId: `0-${agentName}`,
        agentName,
        parentId: "Main",
        artifactsDir: artifacts,
      });
      expect(await callTool(ordinary, "write", { path: "src/auth.ts", content: "" })).toBeUndefined();
    }

    // A marker-bound plan-drafter keeps the plan-bound gate and its wording.
    const bound = setup({
      kind: "sub",
      agentId: "0-Bound",
      agentName: "plan-drafter",
      parentId: "Main",
      artifactsDir: artifacts,
    });
    await bound.pi.handlers.get("before_agent_start")!(
      { ...startEvent, prompt: "[ViBoard plan t1 auth-refresh] research" },
      bound.fake.ctx,
    );
    expect(await callTool(bound, "write", { path: "src/auth.ts", content: "" })).toMatchObject({
      block: true,
      reason: expect.stringContaining("ViBoard: plan t1 (auth-refresh) is not approved yet"),
    });
    expect(
      await callTool(bound, "write", { path: "local://auth-refresh-plan.md", content: "# Plan" }),
    ).toBeUndefined();
  });

  test("a marker-bound worker cannot run command tools before approval", async () => {
    const worker = setup({ kind: "sub", agentId: "0-Plan", parentId: "Main", artifactsDir: artifacts });
    await worker.pi.handlers.get("before_agent_start")!(
      { ...startEvent, prompt: "[ViBoard plan t1 auth-refresh] research" },
      worker.fake.ctx,
    );
    for (const toolName of ["bash", "eval", "python"]) {
      expect(await callTool(worker, toolName, { command: "touch src/auth.ts" })).toMatchObject({
        block: true,
        reason: expect.stringContaining("ViBoard: plan t1 (auth-refresh) is not approved yet"),
      });
    }
    expect(await callTool(worker, "bash", { command: "git status" })).toMatchObject({
      block: true,
      reason: expect.stringContaining("run command tools (bash, eval, python)"),
    });
    expect(await callTool(worker, "read", { path: "src/auth.ts" })).toBeUndefined();
    expect(await callTool(worker, "grep", { pattern: "auth" })).toBeUndefined();
    expect(await callTool(worker, "viboard_list", {})).toBeUndefined();
    expect(await callTool(worker, "task", { prompt: "research" })).toBeUndefined();
  });

  test("with planGateShellTools off commands run while edits stay refused", async () => {
    const worker = setup({
      kind: "sub",
      agentId: "0-Plan",
      parentId: "Main",
      artifactsDir: artifacts,
      settings: async () => ({ planGateShellTools: false }),
    });
    await worker.pi.handlers.get("before_agent_start")!(
      { ...startEvent, prompt: "[ViBoard plan t1 auth-refresh] research" },
      worker.fake.ctx,
    );
    for (const toolName of ["bash", "eval", "python"]) {
      expect(await callTool(worker, toolName, { command: "touch src/auth.ts" })).toBeUndefined();
    }
    const blocked = await callTool(worker, "write", { path: "src/auth.ts", content: "" });
    expect(blocked).toMatchObject({
      block: true,
      reason: expect.stringContaining("Do not edit working-tree files; report back"),
    });
    expect(await callTool(worker, "write", { path: "local://notes.md", content: "# Notes" })).toBeUndefined();
  });

  test("a plan-file read binds a worker that had no snapshot yet", async () => {
    const worker = setup({ kind: "sub", agentId: "0-Reader", parentId: "Main", artifactsDir: artifacts });
    expect(await callTool(worker, "read", { path: "local://Auth-refresh-plan.md" })).toBeUndefined();
    expect(await callTool(worker, "write", { path: "src/auth.ts", content: "" })).toMatchObject({ block: true });
  });

  test("a worker-thread snapshot on the event bus enforces the same block", async () => {
    const worker = setup({ kind: "sub", agentId: "0-Worker", parentId: "Main", artifactsDir: artifacts });
    worker.pi.emit("omp-viboard:plan-gate", {
      plans: [
        {
          id: "t1",
          slug: "Auth-refresh",
          title: "Auth refresh",
          planPath: PLAN_PATH,
          resolvedPlanPath: `${artifacts}/local/Auth-refresh-plan.md`,
        },
      ],
      localRoot: `${artifacts}/local`,
      runs: [{ runId: "0-Worker", threadId: "t1" }],
    });
    expect(await callTool(worker, "write", { path: "src/auth.ts", content: "" })).toMatchObject({ block: true });
    expect(await callTool(worker, "write", { path: "local://notes.md", content: "" })).toBeUndefined();
  });

  test("a bound worker cannot write through an escaping symlink with ..", async () => {
    const root = await mkdtemp(join(tmpdir(), "viboard-gate-"));
    try {
      const local = join(root, "local");
      const outside = join(root, "outside");
      await mkdir(local);
      await mkdir(outside);
      await symlink(outside, join(local, "escape"));
      const worker = setup({ kind: "sub", agentId: "0-Esc", parentId: "Main", artifactsDir: root });
      worker.pi.emit("omp-viboard:plan-gate", {
        plans: [
          {
            id: "t1",
            slug: "Auth-refresh",
            title: "Auth refresh",
            planPath: PLAN_PATH,
            resolvedPlanPath: join(local, "Auth-refresh-plan.md"),
          },
        ],
        localRoot: local,
        runs: [{ runId: "0-Esc", threadId: "t1" }],
      });
      const refused = await callTool(worker, "write", {
        path: `${local}${sep}escape${sep}..${sep}victim.md`,
        content: "",
      });
      expect(refused).toMatchObject({ block: true, reason: expect.stringContaining("plan t1") });
      expect(await callTool(worker, "write", { path: "local://notes.md", content: "" })).toBeUndefined();
      expect(await callTool(worker, "write", { path: join(local, "notes.md"), content: "" })).toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a throwing path getter fails open", async () => {
    const worker = setup({ kind: "sub", agentId: "0-Throw", parentId: "Main", artifactsDir: artifacts });
    await worker.pi.handlers.get("before_agent_start")!(
      { ...startEvent, prompt: "[ViBoard plan t1 auth-refresh] research" },
      worker.fake.ctx,
    );
    const input = {
      get path(): string {
        throw new Error("boom");
      },
      content: "",
    };
    expect(await callTool(worker, "write", input)).toBeUndefined();
  });

  test("every local binding is checked, not just the first", async () => {
    const second = {
      v: 1,
      kind: "open",
      id: "t2",
      title: "Billing",
      text: "plan billing",
      at: 11,
      plan: { path: "local://Billing-plan.md" },
    };
    const main = setup({ artifactsDir: artifacts });
    await seed(main.pi, main.fake, [...DRAFTING_PLAN, second]);
    const worker = setup({ kind: "sub", agentId: "0-Two", parentId: "Main", artifactsDir: artifacts });
    await callTool(worker, "read", { path: PLAN_PATH });
    await callTool(worker, "read", { path: "local://Billing-plan.md" });
    await seed(main.pi, main.fake, [
      ...DRAFTING_PLAN,
      second,
      ...planEvents(planChoiceHtml()).slice(1),
      { v: 1, kind: "reply", id: "t1", text: "go", data: { decision: "execute" }, at: 40 },
    ]);
    expect(await callTool(worker, "write", { path: "src/auth.ts", content: "" })).toMatchObject({
      block: true,
      reason: expect.stringContaining("plan t2 (Billing)"),
    });
  });

  test("a worker-thread ancestor chain advances through snapshot parents", async () => {
    const worker = setup({ kind: "sub", agentId: "0-Grand", parentId: "0-Mid", artifactsDir: artifacts });
    worker.pi.emit("omp-viboard:plan-gate", {
      plans: [
        {
          id: "t1",
          slug: "Auth-refresh",
          title: "Auth refresh",
          planPath: PLAN_PATH,
          resolvedPlanPath: `${artifacts}/local/Auth-refresh-plan.md`,
        },
      ],
      localRoot: `${artifacts}/local`,
      runs: [
        { runId: "0-Top", threadId: "t1" },
        { runId: "0-Mid", threadId: "t2", parentRunId: "0-Top" },
      ],
    });
    expect(await callTool(worker, "write", { path: "src/auth.ts", content: "" })).toMatchObject({
      block: true,
      reason: expect.stringContaining("plan t1 (Auth-refresh)"),
    });
    expect(await callTool(worker, "bash", { command: "rm -rf src" })).toMatchObject({
      block: true,
      reason: expect.stringContaining("plan t1 (Auth-refresh)"),
    });
  });

  test("an approved plan never binds a marker prompt or a plan-file read", async () => {
    const main = setup({ artifactsDir: artifacts });
    await seed(main.pi, main.fake, [
      ...DRAFTING_PLAN,
      ...planEvents(planChoiceHtml()).slice(1),
      { v: 1, kind: "reply", id: "t1", text: "go", data: { decision: "execute" }, at: 40 },
    ]);
    const worker = setup({ kind: "sub", agentId: "0-Approved", parentId: "Main", artifactsDir: artifacts });
    let binds = 0;
    worker.pi.events.on("omp-viboard:bind", () => {
      binds += 1;
    });
    await worker.pi.handlers.get("before_agent_start")!(
      { ...startEvent, prompt: "[ViBoard plan t1 auth-refresh] implement" },
      worker.fake.ctx,
    );
    await callTool(worker, "read", { path: PLAN_PATH });
    expect(binds).toBe(0);
    expect(await callTool(worker, "write", { path: "src/auth.ts", content: "" })).toBeUndefined();
  });

  test("an unbound worker is left alone while another plan drafts", async () => {
    const main = setup({ artifactsDir: artifacts });
    await seed(main.pi, main.fake, DRAFTING_PLAN);
    const worker = setup({ kind: "sub", agentId: "0-Free", parentId: "Main", artifactsDir: artifacts });
    expect(await callTool(worker, "write", { path: "src/auth.ts", content: "" })).toBeUndefined();
    expect(await callTool(worker, "write", { path: "agent://0-Peer", content: "hi" })).toBeUndefined();
    expect(await callTool(worker, "bash", { command: "touch src/auth.ts" })).toBeUndefined();
  });

  test("a spawn brief without a marker binds by the plan slug and publishes the run", async () => {
    const main = setup({ artifactsDir: artifacts });
    await seed(main.pi, main.fake, DRAFTING_PLAN);
    spawn(main.pi, main.fake, "vibe_spawn", { prompt: "research Auth-refresh" }, {
      details: { spawned: { id: "0-Plan" } },
    });
    expect(snapshotRuns()).toEqual(["0-Plan"]);
    const child = setup({ kind: "sub", agentId: "0-Child", parentId: "0-Plan", artifactsDir: artifacts });
    expect(await callTool(child, "write", { path: "src/auth.ts", content: "" })).toMatchObject({ block: true });
  });

  test("a task batch pairs every brief with its own run", async () => {
    const main = setup({ artifactsDir: artifacts });
    await seed(main.pi, main.fake, DRAFTING_PLAN);
    spawn(
      main.pi,
      main.fake,
      "task",
      { tasks: [{ task: "unrelated chore" }, { task: "Auth-refresh" }] },
      { details: { results: [{ id: "0-A" }, { id: "0-B" }] } },
    );
    expect(snapshotRuns()).toEqual(["0-B"]);
  });

  test("a vibe_send naming the plan binds its target", async () => {
    const main = setup({ artifactsDir: artifacts });
    await seed(main.pi, main.fake, DRAFTING_PLAN);
    main.pi.handlers.get("tool_execution_start")!(
      {
        type: "tool_execution_start",
        toolCallId: "send",
        toolName: "vibe_send",
        args: { session: "0-Steer", message: `continue ${PLAN_PATH}` },
      },
      main.fake.ctx,
    );
    main.pi.handlers.get("tool_execution_end")!(
      { type: "tool_execution_end", toolCallId: "send", toolName: "vibe_send", result: {}, isError: false },
      main.fake.ctx,
    );
    expect(snapshotRuns()).toEqual(["0-Steer"]);
  });

  test("a vibe_send binds by the target transcript even when the message is vague", async () => {
    const registry = AgentRegistry.global();
    registry.register({
      id: "0-Hot",
      displayName: "0-Hot",
      kind: "sub",
      status: "running",
      session: { messages: [{ role: "user", content: `work ${PLAN_PATH}` }] } as never,
    });
    try {
      const main = setup({ artifactsDir: artifacts });
      await seed(main.pi, main.fake, DRAFTING_PLAN);
      main.pi.handlers.get("tool_execution_start")!(
        {
          type: "tool_execution_start",
          toolCallId: "send",
          toolName: "vibe_send",
          args: { session: "0-Hot", message: "continue" },
        },
        main.fake.ctx,
      );
      main.pi.handlers.get("tool_execution_end")!(
        { type: "tool_execution_end", toolCallId: "send", toolName: "vibe_send", result: {}, isError: false },
        main.fake.ctx,
      );
      expect(snapshotRuns()).toEqual(["0-Hot"]);
    } finally {
      registry.unregister("0-Hot");
    }
  });

  test("a viboard_spawn task brief without a marker binds by the plan slug and publishes its worker", async () => {
    const main = setup({ artifactsDir: artifacts });
    await seed(main.pi, main.fake, DRAFTING_PLAN);
    spawn(
      main.pi,
      main.fake,
      "viboard_spawn",
      { task: "research Auth-refresh" },
      {
        details: {
          action: "spawn",
          id: "0-Plan",
          worker: { id: "0-Plan", agent: "task", jobId: "0-Plan-t1", state: "running" },
        },
      },
    );
    expect(snapshotRuns()).toEqual(["0-Plan"]);
  });

  test("a viboard_send naming the plan binds its worker", async () => {
    const main = setup({ artifactsDir: artifacts });
    await seed(main.pi, main.fake, DRAFTING_PLAN);
    main.pi.handlers.get("tool_execution_start")!(
      {
        type: "tool_execution_start",
        toolCallId: "send",
        toolName: "viboard_send",
        args: { worker: "0-Steer", message: `continue ${PLAN_PATH}` },
      },
      main.fake.ctx,
    );
    main.pi.handlers.get("tool_execution_end")!(
      {
        type: "tool_execution_end",
        toolCallId: "send",
        toolName: "viboard_send",
        result: { details: { action: "send", id: "0-Steer" } },
        isError: false,
      },
      main.fake.ctx,
    );
    expect(snapshotRuns()).toEqual(["0-Steer"]);
  });

  test("a viboard_send binds by the worker transcript even when the message is vague", async () => {
    const registry = AgentRegistry.global();
    registry.register({
      id: "0-Hot",
      displayName: "0-Hot",
      kind: "sub",
      status: "running",
      session: { messages: [{ role: "user", content: `work ${PLAN_PATH}` }] } as never,
    });
    try {
      const main = setup({ artifactsDir: artifacts });
      await seed(main.pi, main.fake, DRAFTING_PLAN);
      main.pi.handlers.get("tool_execution_start")!(
        {
          type: "tool_execution_start",
          toolCallId: "send",
          toolName: "viboard_send",
          args: { worker: "0-Hot", message: "continue" },
        },
        main.fake.ctx,
      );
      main.pi.handlers.get("tool_execution_end")!(
        {
          type: "tool_execution_end",
          toolCallId: "send",
          toolName: "viboard_send",
          result: { details: { action: "send", id: "0-Hot" } },
          isError: false,
        },
        main.fake.ctx,
      );
      expect(snapshotRuns()).toEqual(["0-Hot"]);
    } finally {
      registry.unregister("0-Hot");
    }
  });

  test("approving the plan unpublishes its bound runs and releases the worker", async () => {
    const main = setup({ artifactsDir: artifacts });
    await seed(main.pi, main.fake, DRAFTING_PLAN);
    spawn(main.pi, main.fake, "vibe_spawn", { prompt: "Auth-refresh" }, {
      details: { spawned: { id: "0-Plan" } },
    });
    expect(snapshotRuns()).toEqual(["0-Plan"]);
    const worker = setup({ kind: "sub", agentId: "0-Plan", parentId: "Main", artifactsDir: artifacts });
    await worker.pi.handlers.get("before_agent_start")!(
      { ...startEvent, prompt: "[ViBoard plan t1 auth-refresh] research" },
      worker.fake.ctx,
    );
    expect(await callTool(worker, "write", { path: "src/auth.ts", content: "" })).toMatchObject({ block: true });
    expect(await callTool(worker, "bash", { command: "rm -rf src" })).toMatchObject({ block: true });
    await seed(main.pi, main.fake, [
      ...DRAFTING_PLAN,
      ...planEvents(planChoiceHtml()).slice(1),
      { v: 1, kind: "reply", id: "t1", text: "go", data: { decision: "execute" }, at: 40 },
    ]);
    expect(snapshotRuns()).toEqual([]);
    expect(await callTool(worker, "write", { path: "src/auth.ts", content: "" })).toBeUndefined();
    expect(await callTool(worker, "bash", { command: "rm -rf src" })).toBeUndefined();
  });
});

describe("host vibe context", () => {
  const hostDirective = [
    "<vibe-mode>",
    "Vibe mode ON. You are DIRECTOR: drive two worker CLIs, full coding agents with every normal tool; NEVER edit, run, grep, or build yourself. Verify work by reading files.",
    "",
    "Toolset: `read`, `todo`, `vibe_spawn`, `vibe_send`, `vibe_wait`, `vibe_kill`, `vibe_list`.",
    "",
    "# Workers",
    "</vibe-mode>",
  ].join("\n");
  const vibeMessage = { role: "custom", customType: VIBE_CONTEXT_MESSAGE_TYPE, content: hostDirective, display: false };

  test("rewrites the stale toolset sentence in the request copy only", async () => {
    const { pi } = setup();
    const messages = [{ role: "user", content: "hi" }, vibeMessage];
    const result = (await pi.handlers.get("context")!(
      { type: "context", messages },
      fakeCtx(pi).ctx,
    )) as { messages: Array<{ content: unknown }> };
    expect(result.messages).toHaveLength(2);
    expect(result.messages[0]).toBe(messages[0]);
    const content = result.messages[1]!.content as string;
    const toolsetLines = content.split("\n").filter(line => line.startsWith("Toolset: "));
    expect(toolsetLines).toEqual([
      "Toolset: `viboard_open`, `viboard_post`, `viboard_threads`, `viboard_read`, `viboard_close`, `viboard_plan`, `viboard_propose`, `viboard_budget`, `read`, `todo`, `viboard_spawn`, `viboard_send`, `viboard_kill`, `viboard_list`, `wait`. That list is authoritative; do not reason about whether a tool exists.",
    ]);
    expect(content).toContain("# Workers");
    // The message the host stored is untouched, and a second request rewrites to the same bytes.
    expect(vibeMessage.content).toBe(hostDirective);
    const again = (await pi.handlers.get("context")!(
      { type: "context", messages },
      fakeCtx(pi).ctx,
    )) as { messages: Array<{ content: unknown }> };
    expect(again.messages[1]!.content).toBe(content);
  });

  test("leaves a directive with no toolset sentence and every other message alone", async () => {
    const { pi } = setup();
    const clean = {
      role: "custom",
      customType: VIBE_CONTEXT_MESSAGE_TYPE,
      content: "<vibe-mode>No list here.</vibe-mode>",
      display: false,
    };
    const result = await pi.handlers.get("context")!(
      { type: "context", messages: [{ role: "user", content: "hi" }, clean] },
      fakeCtx(pi).ctx,
    );
    expect(result).toBeUndefined();
  });

  test("rewriteVibeToolset names the fixed list without a host enumerator", () => {
    const rewritten = rewriteVibeToolset(hostDirective)!;
    for (const name of [
      "viboard_open",
      "viboard_post",
      "viboard_threads",
      "viboard_read",
      "viboard_close",
      "viboard_plan",
      "viboard_propose",
      "read",
      "todo",
      "viboard_spawn",
      "viboard_send",
      "viboard_kill",
      "viboard_list",
      "wait",
    ]) {
      expect(rewritten).toContain(`\`${name}\``);
    }
  });
});

describe("context control", () => {
  const snapshot = (): ContextViewSnapshot =>
    ({
      breakdown: {
        usedTokens: 100_000,
        contextWindow: 200_000,
        freeTokens: 100_000,
        thresholdTokens: 160_000,
        categories: [{ label: "Messages", tokens: 90_000 }],
      },
      view: {
        breakdown: {
          usedTokens: 100_000,
          contextWindow: 200_000,
          freeTokens: 100_000,
          categories: [],
        },
        categories: [
          {
            id: "tool-output",
            label: "Tool output",
            tokens: 30_000,
            entries: [
              { id: "e1", label: "bash", tokens: 20_000, callId: "call_1", timestamp: 10, text: "output" },
              { id: "e2", label: "user", tokens: 5_000, timestamp: 20, text: "hello" },
            ],
          },
        ],
      },
    }) as unknown as ContextViewSnapshot;

  const contextTool = (pi: FakePi) => pi.tools.find(candidate => candidate.name === "viboard_context")!;
  const run = (pi: FakePi, fake: FakeCtx, params: ViboardParams) =>
    contextTool(pi).execute("ctx", params, undefined, undefined, fake.ctx);
  const prompt = (pi: FakePi, fake: FakeCtx, systemPrompt: string[] = []) =>
    pi.handlers.get("before_agent_start")!({ ...startEvent, systemPrompt }, fake.ctx) as Promise<{
      systemPrompt: string[];
    }>;
  const turnStart = async (pi: FakePi, fake: FakeCtx): Promise<void> => {
    await pi.handlers.get("agent_start")!({}, fake.ctx);
  };
  const turnEnd = async (pi: FakePi, fake: FakeCtx): Promise<void> => {
    await pi.handlers.get("agent_end")!({}, fake.ctx);
  };
  const drain = async (): Promise<void> => {
    for (let step = 0; step < 10; step += 1) await Promise.resolve();
  };
  const seedThreads = async (pi: FakePi, fake: FakeCtx): Promise<void> => {
    pi.entries.push({
      customType: EVENT_TYPE,
      data: { v: 1, kind: "create", id: "t1", title: "Oversight", at: 1, oversight: true },
    });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    await viboardTool(pi).execute("2", { action: "open", title: "Topic", text: "t" }, undefined, undefined, fake.ctx);
  };
  const disciplineEntries = (pi: FakePi) =>
    pi.entries.filter(entry => entry.customType === CONTEXT_DISCIPLINE_TYPE);
  // Entries carry `unknown` data by design; one named narrowing keeps the casts out of assertions.
  const dataOf = (entry: { data: unknown }): StoredEvent =>
    typeof entry.data === "object" && entry.data !== null ? (entry.data as StoredEvent) : {};
  const markCount = (value: unknown): number => {
    if (typeof value !== "object" || value === null || !("marks" in value)) return -1;
    const { marks } = value;
    return Array.isArray(marks) ? marks.length : -1;
  };
  const offence = async (pi: FakePi, fake: FakeCtx): Promise<void> => {
    await turnStart(pi, fake);
    await run(pi, fake, { action: "elide", text: "", items: ["call:call_1"] });
    await run(pi, fake, { action: "restore", text: "", items: ["call:call_1"] });
    await turnEnd(pi, fake);
  };

  test("status reads the window and the anchors and paints nothing", async () => {
    const { pi, fake } = setup({ contextView: async () => snapshot() });
    await seedThreads(pi, fake);
    const before = pi.entries.length;
    const result = await run(pi, fake, { action: "status", text: "" });
    expect(result.details.error).toBeUndefined();
    expect(result.content[0]!.text).toContain("context 50%");
    expect(result.content[0]!.text).toContain("call:call_1 ~20k");
    expect(result.content[0]!.text).toContain("msg:20 ~5k");
    expect(pi.entries.length).toBe(before);
  });

  test("elide marks the request, persists the mark and paints one row per open thread", async () => {
    const { pi, fake } = setup({ contextView: async () => snapshot() });
    await seedThreads(pi, fake);
    await turnStart(pi, fake);
    const result = await run(pi, fake, { action: "elide", text: "", items: ["call:call_1"] });
    expect(result.details.error).toBeUndefined();
    const marks = pi.entries.find(entry => entry.customType === CONTEXT_ENTRY_TYPE)!;
    expect(markCount(marks.data)).toBe(1);
    const rows = pi.entries.filter(entry => dataOf(entry).label === "Context");
    expect(rows).toHaveLength(3);
    expect(dataOf(rows[0]!).text).toContain("elided 1 result");
    const messages = [
      {
        role: "toolResult",
        toolCallId: "call_1",
        toolName: "bash",
        content: [{ type: "text", text: "big" }],
        isError: false,
        timestamp: 5,
      },
    ];
    const rewritten = (await pi.handlers.get("context")!({ messages }, fake.ctx)) as {
      messages: Array<{ content: Array<{ text: string }> }>;
    };
    expect(rewritten.messages[0]!.content[0]!.text).toContain("[elided");
  });

  test("the knob off answers disabled and hides the skill; the prompt says unavailable", async () => {
    const { pi, fake } = setup({ settings: async () => ({ contextTool: false }) });
    const result = await prompt(pi, fake);
    expect(result.systemPrompt.some(block => block.includes(contextAvailabilityNote("off")))).toBe(true);
    expect(result.systemPrompt.some(block => block.includes(CONTEXT_PROMPT_MARKER))).toBe(true);
    const refused = await run(pi, fake, { action: "status", text: "" });
    expect(refused.details.error).toBe("disabled");
    expect(fake.hiddenSkills).toContain("context-control");
  });

  /** The per-request tail the volatile reminders ride. */
  const tail = async (pi: FakePi, fake: FakeCtx) => {
    const result = (await pi.handlers.get("context")!({ type: "context", messages: [] }, fake.ctx)) as
      | { messages: Array<{ content?: unknown }> }
      | undefined;
    return (result?.messages.at(-1)?.content as string | undefined) ?? "";
  };

  test("a first offence warns the model and posts one Oversight row", async () => {
    const { pi, fake } = setup({ contextView: async () => snapshot() });
    await seedThreads(pi, fake);
    await offence(pi, fake);
    await prompt(pi, fake);
    const warning = await tail(pi, fake);
    expect(warning).toContain(CONTEXT_WARNING_MARKER);
    expect(warning).toContain("1 of 3");
    expect(warning).toContain("restored a result that was elided in the same turn");
    expect(warning).toContain("Stopping rules");
    expect(disciplineEntries(pi).at(-1)!.data).toMatchObject({ strikes: 1 });
    const oversightRows = pi.entries.filter(entry => {
      const data = dataOf(entry);
      return data.label === "Context" && (data.text ?? "").startsWith("context control · 1/3");
    });
    expect(oversightRows).toHaveLength(1);
    // One shot: the next turn carries no second warning.
    await prompt(pi, fake);
    expect(await tail(pi, fake)).not.toContain(CONTEXT_WARNING_MARKER);
  });

  test("the third offence revokes for the session, survives a reload, and a new session restores it", async () => {
    const { pi, fake } = setup({ contextView: async () => snapshot() });
    await seedThreads(pi, fake);
    for (let strike = 0; strike < 3; strike += 1) await offence(pi, fake);
    expect(disciplineEntries(pi).at(-1)!.data).toMatchObject({ strikes: 3 });
    // The active-set drop lands with the revocation, not at the next turn: the rest of this turn's
    // tool-loop requests must not still offer the revoked tool.
    await drain();
    expect(pi.active).not.toContain("viboard_context");
    expect(pi.active).toContain("viboard_open");
    const refused = await run(pi, fake, { action: "status", text: "" });
    expect(refused.details.error).toBe("revoked");
    expect(fake.hiddenSkills).toContain("context-control");
    const warned = await prompt(pi, fake);
    expect(warned.systemPrompt.some(block => block.includes(contextAvailabilityNote("revoked", "restored a result that was elided in the same turn")))).toBe(true);
    // Reload reads the persisted record: the revocation is not a runtime accident.
    await pi.handlers.get("session_start")!({}, fake.ctx);
    expect((await run(pi, fake, { action: "status", text: "" })).details.error).toBe("revoked");
    // A fresh session starts with no record.
    const fresh = setup({ contextView: async () => snapshot() });
    const allowed = await run(fresh.pi, fresh.fake, { action: "status", text: "" });
    expect(allowed.details.error).toBeUndefined();
  });

  test("compact queues until the terminal agent_end and passes the focus", async () => {
    const { pi, fake } = setup({
      compactMap: () => ({ window: 200_000, used: 100_000, free: 100_000, buffer: 0, segments: [] }),
    });
    await turnStart(pi, fake);
    const result = await run(pi, fake, { action: "compact", text: "", focus: "keep the plan" });
    expect(result.details.error).toBeUndefined();
    expect(fake.compactCalls).toBe(0);
    await turnEnd(pi, fake);
    await drain();
    expect(fake.compactCalls).toBe(1);
    expect(fake.compactRequests[0]).toMatchObject({
      customInstructions: "keep the plan",
      suppressContinuation: true,
    });
  });

  test("pins ride the compacting hook only while the tools are available", async () => {
    const on = setup();
    const pinned = await run(on.pi, on.fake, { action: "pin", text: "keep the decision" });
    expect(pinned.details.error).toBeUndefined();
    expect(await on.pi.handlers.get("session.compacting")!({ messages: [] }, on.fake.ctx)).toEqual({
      context: ["keep the decision"],
    });

    const off = setup({ settings: async () => ({ contextTool: false }) });
    off.pi.entries.push({
      customType: CONTEXT_ENTRY_TYPE,
      data: { v: 1, marks: [{ kind: "pin", text: "keep the decision", at: 1 }] },
    });
    await off.pi.handlers.get("session_start")!({}, off.fake.ctx);
    expect(await off.pi.handlers.get("session.compacting")!({ messages: [] }, off.fake.ctx)).toBeUndefined();
  });
});

describe("prompt cache stability", () => {
  const STATIC_PROMPT = [VIBOARD_RULES, VIBE_TOOLSET_NOTE, VIBE_DELEGATE_NOTE, contextAvailabilityNote("on")];
  // Compact mode's static prompt is the one compact block plus the same availability note.
  const COMPACT_PROMPT = [VIBOARD_COMPACT_RULES, contextAvailabilityNote("on")];

  /** Run the per-request context hook and return the one reminder it appended, if any. */
  const tail = async (pi: FakePi, ctx: ExtensionContext) => {
    const result = (await pi.handlers.get("context")!({ type: "context", messages: [] }, ctx)) as
      | { messages: Array<{ role?: string; customType?: string; content?: unknown }> }
      | undefined;
    return result?.messages.at(-1) as
      | { role?: string; customType?: string; content?: unknown }
      | undefined;
  };

  /** The extension's real zod, so the wire-schema tests exercise the shipped schemas. */
  const registerWithRealZod = (): FakePi => {
    const pi = fakePi();
    (pi.api as unknown as { zod: unknown }).zod = realZod;
    viboardExtension(pi.api, {
      settings: async () => ({}),
      composer: async () => DEFAULT_COMPOSER_SETTINGS,
      statusSettings: async () => DEFAULT_STATUS_SETTINGS,
      style: async () => DEFAULT_STYLE_SETTINGS,
      agents: async () => [],
      shimmer: async () => "classic",
    });
    return pi;
  };

  test("keeps the system prompt byte-identical while every reminder rides the context tail", async () => {
    const { pi, tool, fake, command } = setup({
      settings: async () => ({ promptNudgeGap: 0 }),
      actions: [
        async ({ view }) => {
          view.reveal("t1", "input");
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
    // A plan thread is another volatile transition: the plan protocol and gate belong to the tail.
    await tool.execute("1", { action: "plan", title: "Plan", text: "brief" }, undefined, undefined, fake.ctx);

    const first = (await pi.handlers.get("before_agent_start")!(
      { ...startEvent, systemPrompt: [] },
      fake.ctx,
    )) as { systemPrompt: string[] };
    expect(first.systemPrompt).toEqual(STATIC_PROMPT);
    const bytes = first.systemPrompt.join("\u0000");

    const reminder = await tail(pi, fake.ctx);
    expect(reminder?.customType).toBe(VIBOARD_REMINDER_TYPE);
    expect(reminder?.content).toContain(VIBOARD_ACK_PROMPT_MARKER);
    expect(reminder?.content).toContain("t1");
    expect(reminder?.content).toContain(VIBOARD_NUDGE);
    expect(reminder?.content).toContain("ViBoard plan thread");
    expect(reminder?.content).toContain(PLAN_GATE_MARKER);

    // The next turn rebuilds the same static blocks; only the ephemeral tail may differ.
    const second = (await pi.handlers.get("before_agent_start")!(
      { ...startEvent, systemPrompt: [] },
      fake.ctx,
    )) as { systemPrompt: string[] };
    expect(second.systemPrompt.join("\u0000")).toBe(bytes);
  });

  test("keeps the turn's one-shots in the tail across tool-loop iterations", async () => {
    const { pi, tool, fake } = setup({ settings: async () => ({ promptNudgeGap: 0 }) });
    await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    expect(await tail(pi, fake.ctx)).toBeUndefined();
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    expect(await tail(pi, fake.ctx)).toBeUndefined();
    await pi.handlers.get("message_end")!(
      { message: { role: "assistant", content: [{ type: "text", text: "Should I take A?" }], usage: { input: 1, output: 1, cacheWrite: 0, cacheRead: 0, cost: { total: 0 }, reasoningTokens: 0 }, stopReason: "stop" } },
      fake.ctx,
    );
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    await pi.handlers.get("before_agent_start")!({ ...startEvent, systemPrompt: [] }, fake.ctx);
    // Two requests in the same turn both see the latched notes; agent_end clears them.
    expect((await tail(pi, fake.ctx))?.content).toContain(VIBOARD_AWAIT_NOTE_MARKER);
    expect((await tail(pi, fake.ctx))?.content).toContain(VIBOARD_AWAIT_NOTE_MARKER);
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    expect(await tail(pi, fake.ctx)).toBeUndefined();
  });

  test("keeps the compact system prompt byte-identical across turns and suppresses the nudge", async () => {
    const { pi, fake } = setup({
      model: { name: "small", contextWindow: 32_000 },
      settings: async () => ({ promptNudgeGap: 0 }),
    });
    const run = async () =>
      (await pi.handlers.get("before_agent_start")!({ ...startEvent, systemPrompt: [] }, fake.ctx)) as {
        systemPrompt: string[];
      };
    const first = await run();
    expect(first.systemPrompt).toEqual(COMPACT_PROMPT);
    const bytes = first.systemPrompt.join("\u0000");
    const reminder = await tail(pi, fake.ctx);
    expect(reminder?.content ?? "").not.toContain(VIBOARD_NUDGE);
    expect((await run()).systemPrompt.join("\u0000")).toBe(bytes);
  });

  test("never tails a subagent or one of the plugin's own side turns", async () => {
    const seen: unknown[] = [];
    const { pi, fake } = setup({
      settings: async () => ({ promptNudgeGap: 0 }),
      awaitJudge: async (ctx: ExtensionContext) => {
        seen.push(await tail(pi, ctx));
        return 0;
      },
    });
    await pi.handlers.get("before_agent_start")!({ ...startEvent, systemPrompt: [] }, fake.ctx);
    // A subagent request never carries the director's tail.
    expect(await tail(pi, fakeCtx(pi, { kind: "sub" }).ctx)).toBeUndefined();
    // The await judge runs inside one ephemeral side turn, so its own request sees no tail.
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("message_end")!(
      { message: { role: "assistant", content: [{ type: "text", text: "Should I take A?" }], usage: { input: 1, output: 1, cacheWrite: 0, cacheRead: 0, cost: { total: 0 }, reasoningTokens: 0 }, stopReason: "stop" } },
      fake.ctx,
    );
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    for (let step = 0; step < 10; step += 1) await Promise.resolve();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBeUndefined();
  });

  test("keeps every documented call shape valid on base and strict wire schemas", () => {
    const pi = registerWithRealZod();
    const wire = (name: string, strict: boolean) => {
      const registered = pi.tools.find(candidate => candidate.name === name)!;
      const base = toolWireSchema(registered as never);
      return strict ? adaptSchemaForStrict(base, true).schema : base;
    };
    /** Strict mode makes every property required and nullable, as OpenAI's function tools demand. */
    const acceptsBase = (name: string, value: unknown) =>
      expect({ name, ok: isJsonSchemaValueValid(wire(name, false), value) }).toEqual({ name, ok: true });
    const acceptsStrict = (name: string, value: unknown) =>
      expect({ name, ok: isJsonSchemaValueValid(wire(name, true), value) }).toEqual({ name, ok: true });
    const refuses = (name: string, strict: boolean, value: unknown) =>
      expect({ name, strict, ok: isJsonSchemaValueValid(wire(name, strict), value) }).toEqual({
        name,
        strict,
        ok: false,
      });

    acceptsBase("viboard_threads", {});
    acceptsStrict("viboard_threads", {});
    acceptsBase("viboard_close", { thread: "t1" });
    acceptsBase("viboard_close", { thread: "t1", answer: "SQLite" });
    acceptsStrict("viboard_close", { thread: "t1", answer: null });
    refuses("viboard_close", false, {});
    acceptsBase("viboard_propose", { thread: "t1" });
    acceptsBase("viboard_propose", { thread: "t1", query: ["Which store?"] });
    acceptsStrict("viboard_propose", { thread: "t1", query: null, text: null });
    refuses("viboard_propose", false, {});
    acceptsBase("viboard_context", { action: "status" });
    acceptsBase("viboard_context", { action: "pin", text: "keep this" });
    acceptsStrict("viboard_context", {
      action: "status",
      text: null,
      items: null,
      reason: null,
      mode: null,
      focus: null,
    });
    refuses("viboard_context", false, {});
    refuses("viboard_context", false, { action: "bogus" });
    acceptsBase("viboard_open", { title: "One", text: "first" });
    acceptsBase("viboard_open", { title: "One", text: "", html: "<form></form>" });
    acceptsBase("viboard_post", { text: "", html: "<form></form>" });
    acceptsStrict("viboard_open", { title: "One", text: "first", html: null });
    refuses("viboard_open", false, { title: "One" });
    acceptsBase("viboard_post", { text: "follow-up" });
    acceptsStrict("viboard_post", { text: "follow-up", thread: null, html: null });
    acceptsBase("viboard_read", {});
    acceptsStrict("viboard_read", { thread: null });
    acceptsBase("viboard_budget", { thread: "t1" });
    acceptsBase("viboard_budget", { thread: "t1", tokens: 200000, cost: 5, seconds: 600 });
    acceptsStrict("viboard_budget", { thread: "t1", tokens: null, cost: null, seconds: null });
    refuses("viboard_budget", false, {});
    acceptsBase("viboard_spawn", { task: "do it" });
    acceptsStrict("viboard_spawn", { task: "do it", agent: null, name: null });
    refuses("viboard_spawn", false, {});
    acceptsBase("viboard_send", { worker: "run-1", message: "hi" });
    acceptsStrict("viboard_send", { worker: "run-1", message: "hi" });
    refuses("viboard_send", false, { worker: "run-1" });
    acceptsBase("viboard_kill", { worker: "run-1" });
    acceptsStrict("viboard_kill", { worker: "run-1" });
    refuses("viboard_kill", false, {});
    acceptsBase("viboard_list", {});
    acceptsStrict("viboard_list", {});
  });

  test("keeps the thirteen ViBoard tools strict while opting them into lenient argument validation", () => {
    const pi = registerWithRealZod();
    expect(pi.tools.map(candidate => candidate.name)).toEqual([
      "viboard_open",
      "viboard_post",
      "viboard_threads",
      "viboard_read",
      "viboard_close",
      "viboard_plan",
      "viboard_propose",
      "viboard_budget",
      "viboard_context",
      "viboard_spawn",
      "viboard_send",
      "viboard_kill",
      "viboard_list",
    ]);
    for (const candidate of pi.tools) {
      expect(candidate.strict).toBe(true);
      expect(candidate.lenientArgValidation).toBe(true);
    }
  });

  test("keeps the static surfaces inside their token budgets", () => {
    const pi = registerWithRealZod();
    const tokens = (text: string) => countTokens(text, Encoding.O200kBase);
    const viboard: string[] = [];
    let context = "";
    for (const registered of pi.tools) {
      const base = toolWireSchema(registered as never);
      const strict = adaptSchemaForStrict(base, true).schema;
      const serialized = JSON.stringify({ name: registered.name, description: registered.description, parameters: strict });
      if (registered.name === "viboard_context") context = serialized;
      else viboard.push(serialized);
    }
    // Measured at this content: thirteen tools 1643 strict — board 889, workers 282
    // (viboard_spawn 114, viboard_send 80, viboard_kill 48, viboard_list 40) — viboard_context 472
    // strict; rules 537, toolset 38, delegation 149, availability 51, static prompt 775, compact
    // rules 177, worker note 164, compact worker note 102, compact static prompt 228. The host wait
    // tool (~358, host-side) brings the active surface to ~2001.
    // (The plan's 520/530 prototypes counted parameters alone, without name+description.)
    expect(tokens(viboard.join("\n"))).toBeLessThanOrEqual(1171);
    expect(tokens(context)).toBeLessThanOrEqual(530);
    expect(tokens(VIBOARD_RULES)).toBeLessThanOrEqual(540);
    expect(tokens(VIBE_WORKER_NOTE)).toBeLessThanOrEqual(170);
    expect(tokens(VIBOARD_COMPACT_RULES)).toBeLessThanOrEqual(180);
    expect(tokens(VIBE_WORKER_COMPACT_NOTE)).toBeLessThanOrEqual(115);
    const staticPrompt = [VIBOARD_RULES, VIBE_TOOLSET_NOTE, VIBE_DELEGATE_NOTE, contextAvailabilityNote("on")];
    expect(tokens(staticPrompt.join("\n"))).toBeLessThanOrEqual(780);
    const compactPrompt = [VIBOARD_COMPACT_RULES, contextAvailabilityNote("on")];
    expect(tokens(compactPrompt.join("\n"))).toBeLessThanOrEqual(235);
  });
});

describe("closing by agreement", () => {
  const oneTopic = (): unknown[] => [
    { v: 1, kind: "open", id: "t1", title: "Storage", text: "first", at: 10 },
  ];
  const eventsOf = (pi: FakePi): StoredEvent[] => pi.entries.map(entry => entry.data as StoredEvent);
  const closeEvents = (pi: FakePi): StoredEvent[] =>
    eventsOf(pi).filter(data => data.kind === "close");
  const requestReview = async (deps: BoardViewDeps, threadId: string): Promise<void> => {
    expect(await deps.sendReply(threadId, REVIEW_REQUEST)).toEqual({ ok: true });
  };

  test("viboard_close posts a close request and leaves the thread open", async () => {
    const { pi, tool, fake } = setup();
    await tool.execute("1", { action: "open", title: "Storage", text: "first" }, undefined, undefined, fake.ctx);
    const requested = await tool.execute("2", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(requested.details).toMatchObject({ action: "close", id: "t1" });
    expect(requested.details.error).toBeUndefined();
    expect(requested.content[0]!.text).toBe(formatCloseRequestResult("t1"));
    expect(pi.entries).toHaveLength(2);
    expect(stored(pi, 1)).toMatchObject({
      kind: "post",
      id: "t1",
      text: CLOSE_REQUEST_TEXT,
      html: closeRequestHtml(),
      closeRequest: true,
    });
    expect(closeEvents(pi)).toHaveLength(0);
    const read = await tool.execute("3", { action: "read", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(read.content[0]!.text).toContain("(open, 2 messages)");
    expect(read.content[0]!.text).toContain("[form]");
  });

  test("operator agreement records the answer row then closes and reaches the director", async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: (pi, fake) => seed(pi, fake, oneTopic()),
    });
    try {
      await viboardTool(pi).execute("c", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(await deps.sendForm("t1", { close_request: "close" })).toEqual({ ok: true });
      const thread = deps.board().threads.get("t1")!;
      expect(thread.status).toBe("closed");
      const answerText = formatFormAnswer({ close_request: "close" });
      const events = eventsOf(pi).filter(data => data.id === "t1");
      expect(events.slice(-2)).toMatchObject([
        { kind: "reply", id: "t1", data: { close_request: "close" } },
        { kind: "close", id: "t1" },
      ]);
      expect(events.at(-2)!.text).toBe(answerText);
      expect(thread.messages.at(-1)).toMatchObject({ author: "operator", data: { close_request: "close" } });
      expect(thread.messages.at(-1)!.text).toBe(answerText);
      expect(pi.sent.at(-1)!.text).toBe(formatReplyMessage(thread, answerText));
      const rebuilt = rebuildBoard(fake.ctx.sessionManager.getBranch());
      expect(rebuilt.threads.get("t1")!.status).toBe("closed");
      expect(rebuilt.threads.get("t1")!.messages.at(-1)!.data).toEqual({ close_request: "close" });
    } finally {
      await close();
    }
  });

  test("keep open leaves the thread open and a later close asks again", async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: (pi, fake) => seed(pi, fake, oneTopic()),
    });
    try {
      await viboardTool(pi).execute("c1", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(await deps.sendForm("t1", { close_request: "keep" })).toEqual({ ok: true });
      const thread = deps.board().threads.get("t1")!;
      expect(thread.status).toBe("open");
      expect(activeFormMessage(thread)).toBeUndefined();
      expect(thread.messages.at(-1)).toMatchObject({ author: "operator", data: { close_request: "keep" } });
      expect(closeEvents(pi)).toHaveLength(0);
      expect(pi.sent.at(-1)!.text).toBe(
        formatReplyMessage(thread, formatFormAnswer({ close_request: "keep" })),
      );
      const again = await viboardTool(pi).execute("c2", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(again.details.error).toBeUndefined();
      expect(again.content[0]!.text).toBe(formatCloseRequestResult("t1"));
      expect(activeFormMessage(deps.board().threads.get("t1")!)?.closeRequest).toBe(true);
      expect(
        eventsOf(pi).filter(data => data.kind === "post" && data.closeRequest === true),
      ).toHaveLength(2);
    } finally {
      await close();
    }
  });

  test("close refuses an open form, a pending request, permanent Oversight, and undecided plans", async () => {
    const { pi, tool, fake, command } = setup({ actions: [{ kind: "close" }] });
    await command.handler("", fake.ctx);
    const permanent = await tool.execute("1", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(permanent.details).toMatchObject({ action: "close", id: "t1", error: "permanent" });
    await tool.execute(
      "2",
      {
        action: "open",
        title: "Ask",
        text: "Which?",
        html: '<form><input name="store" value="redis"></form>',
      },
      undefined,
      undefined,
      fake.ctx,
    );
    const beforeForm = pi.entries.length;
    const formOpen = await tool.execute("3", { action: "close", thread: "t2" }, undefined, undefined, fake.ctx);
    expect(formOpen.details).toMatchObject({ action: "close", id: "t2", error: "form open" });
    expect(pi.entries).toHaveLength(beforeForm);
    await tool.execute("4", { action: "open", title: "Settled", text: "done" }, undefined, undefined, fake.ctx);
    const first = await tool.execute("5", { action: "close", thread: "t3" }, undefined, undefined, fake.ctx);
    expect(first.details).toMatchObject({ action: "close", id: "t3" });
    expect(first.details.error).toBeUndefined();
    const beforePending = pi.entries.length;
    const pending = await tool.execute("6", { action: "close", thread: "t3" }, undefined, undefined, fake.ctx);
    expect(pending.details).toMatchObject({ action: "close", id: "t3", error: "pending" });
    expect(pi.entries).toHaveLength(beforePending);
    await tool.execute("7", { action: "plan", title: "Plan it", text: "plan" }, undefined, undefined, fake.ctx);
    const undecided = await tool.execute("8", { action: "close", thread: "t4" }, undefined, undefined, fake.ctx);
    expect(undecided.details).toMatchObject({ action: "close", id: "t4", error: "undecided" });
    expect(eventsOf(pi).filter(data => data.kind === "post" && data.closeRequest === true)).toHaveLength(1);
  });

  test("only a board-authored close request can close; a spoofed form answer cannot", async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: (pi, fake) => seed(pi, fake, oneTopic()),
    });
    try {
      const tool = viboardTool(pi);
      await tool.execute(
        "p",
        {
          action: "post",
          thread: "t1",
          text: "Pick",
          html: '<form><input type="radio" name="close_request" value="close" checked></form>',
        },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(activeFormMessage(deps.board().threads.get("t1")!)?.closeRequest).toBeUndefined();
      expect(await deps.sendForm("t1", { close_request: "close" })).toEqual({ ok: true });
      const thread = deps.board().threads.get("t1")!;
      expect(thread.status).toBe("open");
      expect(closeEvents(pi)).toHaveLength(0);
      expect(thread.messages.at(-1)).toMatchObject({ author: "operator", data: { close_request: "close" } });
      // An invalid answer on a real close request changes nothing.
      await tool.execute("p2", { action: "post", thread: "t1", text: "Quiet." }, undefined, undefined, fake.ctx);
      const requested = await tool.execute("c", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(requested.details.error).toBeUndefined();
      expect(await deps.sendForm("t1", { close_request: "maybe" })).toEqual({
        ok: false,
        error: "ViBoard: pick close or keep.",
      });
      expect(deps.board().threads.get("t1")!.status).toBe("open");
      expect(activeFormMessage(deps.board().threads.get("t1")!)?.closeRequest).toBe(true);
    } finally {
      await close();
    }
  });

  test("an approved plan posts a close request and closes only on agreement", async () => {
    const events = [
      { v: 1, kind: "open", id: "t1", title: "Auth refresh", text: "plan it", at: 10, plan: { path: PLAN_PATH } },
      { v: 1, kind: "propose", id: "t1", path: PLAN_PATH, text: "Plan: body", html: planChoiceHtml(), at: 20 },
      { v: 1, kind: "reply", id: "t1", text: "go", data: { decision: "execute" }, at: 30 },
    ];
    const { pi, fake, deps, close } = await openBoard({
      seed: (pi, fake) => seed(pi, fake, events),
    });
    try {
      const requested = await viboardTool(pi).execute("c", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(requested.details).toMatchObject({ action: "close", id: "t1" });
      expect(requested.details.error).toBeUndefined();
      expect(requested.content[0]!.text).toBe(formatCloseRequestResult("t1"));
      expect(deps.board().threads.get("t1")!.status).toBe("open");
      expect(await deps.sendForm("t1", { close_request: "close" })).toEqual({ ok: true });
      expect(deps.board().threads.get("t1")!.status).toBe("closed");
      const settled = eventsOf(pi).filter(data => data.id === "t1");
      expect(settled.slice(-3).map(data => data.kind)).toEqual(["post", "reply", "close"]);
    } finally {
      await close();
    }
  });

  test("a pending close request replays active and answerable after a reload", async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: (pi, fake) => seed(pi, fake, oneTopic()),
    });
    try {
      await viboardTool(pi).execute("c", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
      await pi.handlers.get("session_start")!({}, fake.ctx);
      const rebuilt = rebuildBoard(fake.ctx.sessionManager.getBranch());
      const thread = rebuilt.threads.get("t1")!;
      expect(thread.status).toBe("open");
      expect(activeFormMessage(thread)?.closeRequest).toBe(true);
      expect(activeFormMessage(thread)?.text).toBe(CLOSE_REQUEST_TEXT);
      expect(await deps.sendForm("t1", { close_request: "close" })).toEqual({ ok: true });
      expect(deps.board().threads.get("t1")!.status).toBe("closed");
    } finally {
      await close();
    }
  });

  test("a queued agreement closes at delivery, reaches the director, and refuses a held reply", async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: (pi, fake) => seed(pi, fake, oneTopic()),
    });
    try {
      const tool = viboardTool(pi);
      await tool.execute("c", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      expect(await deps.sendReply("t1", "held reply")).toEqual({ ok: true });
      expect(await deps.sendForm("t1", { close_request: "close" })).toEqual({ ok: true });
      expect(deps.board().threads.get("t1")!.status).toBe("open");
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      const thread = deps.board().threads.get("t1")!;
      expect(thread.status).toBe("closed");
      const events = eventsOf(pi).filter(data => data.id === "t1");
      expect(events.slice(-2)).toMatchObject([
        { kind: "reply", data: { close_request: "close" } },
        { kind: "close" },
      ]);
      expect(pi.sent).toHaveLength(1);
      expect(pi.sent[0]!.text).toContain('"close_request": "close"');
      expect(pi.sent.some(entry => entry.text.includes("held reply"))).toBe(false);
      expect(fake.notes).toContainEqual({
        message: "ViBoard: thread t1 is closed; the reply was not sent.",
        type: "error",
      });
      expect(thread.messages.some(message => message.text.includes("held reply"))).toBe(false);
    } finally {
      await close();
    }
  });

  test("a second close while the operator's answer is queued refuses and keeps the answer", async () => {
    for (const choice of ["close", "keep"] as const) {
      const { pi, fake, deps, close } = await openBoard({
        seed: (pi, fake) => seed(pi, fake, oneTopic()),
      });
      try {
        const tool = viboardTool(pi);
        await tool.execute("c1", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
        await pi.handlers.get("agent_start")!({}, fake.ctx);
        expect(await deps.sendForm("t1", { close_request: choice })).toEqual({ ok: true });
        // The answered form is hidden, so the handler must see the queued answer itself.
        expect(activeFormMessage(deps.board().threads.get("t1")!)).toBeUndefined();
        const before = pi.entries.length;
        const duplicate = await tool.execute("c2", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
        expect(duplicate.details).toMatchObject({ action: "close", id: "t1", error: "pending" });
        expect(duplicate.content[0]!.text).toContain("queued");
        expect(pi.entries).toHaveLength(before);
        expect(eventsOf(pi).filter(data => data.kind === "post" && data.closeRequest === true)).toHaveLength(1);
        await pi.handlers.get("agent_end")!({}, fake.ctx);
        for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
        const thread = deps.board().threads.get("t1")!;
        expect(thread.status).toBe(choice === "close" ? "closed" : "open");
        const kinds = eventsOf(pi).filter(data => data.id === "t1").map(data => data.kind);
        if (choice === "close") {
          expect(kinds.slice(-2)).toEqual(["reply", "close"]);
        } else {
          expect(kinds.at(-1)).toBe("reply");
          expect(kinds).not.toContain("close");
        }
        const answer = formatFormAnswer({ close_request: choice });
        expect(thread.messages.at(-1)).toMatchObject({ author: "operator", data: { close_request: choice } });
        expect(thread.messages.at(-1)!.text).toBe(answer);
        expect(pi.sent).toHaveLength(1);
        expect(pi.sent[0]!.text).toContain(`"close_request": "${choice}"`);
      } finally {
        await close();
      }
    }
  });

  test("a delivered ctrl-r request closes directly and clears reminders and ack", async () => {
    const events = [
      { v: 1, kind: "open", id: "t1", title: "Storage", text: "first", at: 10 },
      { v: 1, kind: "reply", id: "t1", text: "operator reply", at: 20 },
    ];
    const { pi, fake, deps, close } = await openBoard({
      seed: (pi, fake) => seed(pi, fake, events),
    });
    try {
      expect(deps.updateCountdown!("t1")).toBeDefined();
      await requestReview(deps, "t1");
      expect(stored(pi, pi.entries.length - 1)).toMatchObject({
        kind: "reply",
        id: "t1",
        text: REVIEW_ROW,
        notice: "review",
      });
      expect(operatorRequestedClose(deps.board().threads.get("t1")!)).toBe(true);
      expect(deps.board().threads.get("t1")!.status).toBe("open");
      expect(closeEvents(pi)).toHaveLength(0);
      const tail = async (): Promise<string> => {
        const result = (await pi.handlers.get("context")!({ type: "context", messages: [] }, fake.ctx)) as
          | { messages: Array<{ content?: unknown }> }
          | undefined;
        return (result?.messages.at(-1)?.content as string | undefined) ?? "";
      };
      await pi.handlers.get("before_agent_start")!({ ...startEvent, systemPrompt: [] }, fake.ctx);
      expect(await tail()).toContain(VIBOARD_ACK_PROMPT_MARKER);
      const result = await viboardTool(pi).execute(
        "c",
        { action: "close", thread: "t1" },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(result.details).toMatchObject({ action: "close", id: "t1" });
      expect(result.details.error).toBeUndefined();
      expect(result.content[0]!.text).toBe(formatCloseByOperatorRequestResult("t1"));
      expect(eventsOf(pi).filter(data => data.kind === "post" && data.closeRequest === true)).toHaveLength(0);
      expect(closeEvents(pi)).toHaveLength(1);
      expect(deps.board().threads.get("t1")!.status).toBe("closed");
      expect(deps.updateCountdown!("t1")).toBeUndefined();
      expect(await tail()).not.toContain(VIBOARD_ACK_PROMPT_MARKER);
      const rebuilt = rebuildBoard(fake.ctx.sessionManager.getBranch());
      expect(rebuilt.threads.get("t1")!.status).toBe("closed");
    } finally {
      await close();
    }
  });

  test("director rows after ctrl-r do not cancel the pending close request", async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: (pi, fake) => seed(pi, fake, oneTopic()),
    });
    try {
      await requestReview(deps, "t1");
      await viboardTool(pi).execute(
        "p",
        { action: "post", thread: "t1", text: "Still checking the edge case." },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(operatorRequestedClose(deps.board().threads.get("t1")!)).toBe(true);
      const result = await viboardTool(pi).execute(
        "c",
        { action: "close", thread: "t1" },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(result.content[0]!.text).toBe(formatCloseByOperatorRequestResult("t1"));
      expect(deps.board().threads.get("t1")!.status).toBe("closed");
      expect(eventsOf(pi).filter(data => data.kind === "post" && data.closeRequest === true)).toHaveLength(0);
    } finally {
      await close();
    }
  });

  test("a later operator reply supersedes ctrl-r and viboard_close asks again", async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: (pi, fake) => seed(pi, fake, oneTopic()),
    });
    try {
      await requestReview(deps, "t1");
      expect(await deps.sendReply("t1", "Wait, one more question.")).toEqual({ ok: true });
      expect(operatorRequestedClose(deps.board().threads.get("t1")!)).toBe(false);
      const result = await viboardTool(pi).execute(
        "c",
        { action: "close", thread: "t1" },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(result.content[0]!.text).toBe(formatCloseRequestResult("t1"));
      expect(deps.board().threads.get("t1")!.status).toBe("open");
      expect(closeEvents(pi)).toHaveLength(0);
      expect(eventsOf(pi).filter(data => data.kind === "post" && data.closeRequest === true)).toHaveLength(1);
      expect(activeFormMessage(deps.board().threads.get("t1")!)?.closeRequest).toBe(true);
    } finally {
      await close();
    }
  });

  test("a later form answer supersedes ctrl-r and viboard_close asks again", async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: (pi, fake) => seed(pi, fake, oneTopic()),
    });
    try {
      await requestReview(deps, "t1");
      const tool = viboardTool(pi);
      await tool.execute(
        "p",
        {
          action: "post",
          thread: "t1",
          text: "Which?",
          html: '<form><input name="store" value="redis"></form>',
        },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(await deps.sendForm("t1", { store: "redis" })).toEqual({ ok: true });
      expect(operatorRequestedClose(deps.board().threads.get("t1")!)).toBe(false);
      const result = await tool.execute("c", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(result.content[0]!.text).toBe(formatCloseRequestResult("t1"));
      expect(deps.board().threads.get("t1")!.status).toBe("open");
      expect(closeEvents(pi)).toHaveLength(0);
      expect(eventsOf(pi).filter(data => data.kind === "post" && data.closeRequest === true)).toHaveLength(1);
      expect(activeFormMessage(deps.board().threads.get("t1")!)?.closeRequest).toBe(true);
    } finally {
      await close();
    }
  });

  test("a queued ctrl-r request does not direct-close before its row commits", async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: (pi, fake) => seed(pi, fake, oneTopic()),
    });
    try {
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      expect(await deps.sendReply("t1", REVIEW_REQUEST)).toEqual({ ok: true });
      expect(pi.sent).toHaveLength(0);
      expect(deps.board().threads.get("t1")!.messages.map(message => message.notice)).not.toContain("review");
      expect(operatorRequestedClose(deps.board().threads.get("t1")!)).toBe(false);
      const result = await viboardTool(pi).execute(
        "c",
        { action: "close", thread: "t1" },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(result.content[0]!.text).toBe(formatCloseRequestResult("t1"));
      expect(deps.board().threads.get("t1")!.status).toBe("open");
      expect(closeEvents(pi)).toHaveLength(0);
      expect(eventsOf(pi).filter(data => data.kind === "post" && data.closeRequest === true)).toHaveLength(1);
    } finally {
      await close();
    }
  });

  test("ctrl-r on an approved plan closes directly", async () => {
    const events = [
      { v: 1, kind: "open", id: "t1", title: "Auth refresh", text: "plan it", at: 10, plan: { path: PLAN_PATH } },
      { v: 1, kind: "propose", id: "t1", path: PLAN_PATH, text: "Plan: body", html: planChoiceHtml(), at: 20 },
      { v: 1, kind: "reply", id: "t1", text: "go", data: { decision: "execute" }, at: 30 },
    ];
    const { pi, fake, deps, close } = await openBoard({
      seed: (pi, fake) => seed(pi, fake, events),
    });
    try {
      await requestReview(deps, "t1");
      expect(operatorRequestedClose(deps.board().threads.get("t1")!)).toBe(true);
      const result = await viboardTool(pi).execute(
        "c",
        { action: "close", thread: "t1" },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(result.content[0]!.text).toBe(formatCloseByOperatorRequestResult("t1"));
      expect(deps.board().threads.get("t1")!.status).toBe("closed");
      expect(eventsOf(pi).filter(data => data.kind === "post" && data.closeRequest === true)).toHaveLength(0);
    } finally {
      await close();
    }
  });

  test("ctrl-r does not bypass the undecided-plan gate", async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: (pi, fake) =>
        seed(pi, fake, [
          { v: 1, kind: "open", id: "t1", title: "Auth refresh", text: "plan it", at: 10, plan: { path: PLAN_PATH } },
        ]),
    });
    try {
      await requestReview(deps, "t1");
      expect(operatorRequestedClose(deps.board().threads.get("t1")!)).toBe(true);
      const result = await viboardTool(pi).execute(
        "c",
        { action: "close", thread: "t1" },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(result.details).toMatchObject({ action: "close", id: "t1", error: "undecided" });
      expect(deps.board().threads.get("t1")!.status).toBe("open");
      expect(closeEvents(pi)).toHaveLength(0);
      expect(eventsOf(pi).filter(data => data.kind === "post" && data.closeRequest === true)).toHaveLength(0);
    } finally {
      await close();
    }
  });

  test("ctrl-r does not bypass the permanent Oversight gate", async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: (pi, fake) =>
        seed(pi, fake, [{ v: 1, kind: "create", id: "t1", title: "General", oversight: true, at: 10 }]),
    });
    try {
      await requestReview(deps, "t1");
      expect(operatorRequestedClose(deps.board().threads.get("t1")!)).toBe(true);
      const result = await viboardTool(pi).execute(
        "c",
        { action: "close", thread: "t1" },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(result.details).toMatchObject({ action: "close", id: "t1", error: "permanent" });
      expect(deps.board().threads.get("t1")!.status).toBe("open");
      expect(closeEvents(pi)).toHaveLength(0);
    } finally {
      await close();
    }
  });

  test("ctrl-r closes directly even while another form is open", async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: (pi, fake) => seed(pi, fake, oneTopic()),
    });
    try {
      const tool = viboardTool(pi);
      await tool.execute(
        "p",
        {
          action: "post",
          thread: "t1",
          text: "Which?",
          html: '<form><input name="store" value="redis"></form>',
        },
        undefined,
        undefined,
        fake.ctx,
      );
      await requestReview(deps, "t1");
      expect(activeFormMessage(deps.board().threads.get("t1")!)?.closeRequest).toBeUndefined();
      expect(activeFormMessage(deps.board().threads.get("t1")!)).toBeDefined();
      expect(operatorRequestedClose(deps.board().threads.get("t1")!)).toBe(true);
      const result = await tool.execute("c", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(result.content[0]!.text).toBe(formatCloseByOperatorRequestResult("t1"));
      expect(deps.board().threads.get("t1")!.status).toBe("closed");
      expect(eventsOf(pi).filter(data => data.kind === "post" && data.closeRequest === true)).toHaveLength(0);
      expect(closeEvents(pi)).toHaveLength(1);
    } finally {
      await close();
    }
  });

  test("ctrl-r closes directly even while a close request is pending", async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: (pi, fake) => seed(pi, fake, oneTopic()),
    });
    try {
      const tool = viboardTool(pi);
      const first = await tool.execute("c1", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(first.content[0]!.text).toBe(formatCloseRequestResult("t1"));
      await requestReview(deps, "t1");
      expect(activeFormMessage(deps.board().threads.get("t1")!)?.closeRequest).toBe(true);
      expect(operatorRequestedClose(deps.board().threads.get("t1")!)).toBe(true);
      const result = await tool.execute("c2", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(result.content[0]!.text).toBe(formatCloseByOperatorRequestResult("t1"));
      expect(deps.board().threads.get("t1")!.status).toBe("closed");
      expect(eventsOf(pi).filter(data => data.kind === "post" && data.closeRequest === true)).toHaveLength(1);
      expect(closeEvents(pi)).toHaveLength(1);
    } finally {
      await close();
    }
  });

  test("a ctrl-r request alone leaves the thread open", async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: (pi, fake) => seed(pi, fake, oneTopic()),
    });
    try {
      await requestReview(deps, "t1");
      await viboardTool(pi).execute(
        "p",
        { action: "post", thread: "t1", text: "One question remains." },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(deps.board().threads.get("t1")!.status).toBe("open");
      expect(closeEvents(pi)).toHaveLength(0);
      expect(eventsOf(pi).filter(data => data.kind === "post" && data.closeRequest === true)).toHaveLength(0);
    } finally {
      await close();
    }
  });

  test("a queued keep answer blocks a ctrl-r direct close until it commits", async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: (pi, fake) => seed(pi, fake, oneTopic()),
    });
    try {
      const tool = viboardTool(pi);
      const requested = await tool.execute("c1", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(requested.content[0]!.text).toBe(formatCloseRequestResult("t1"));
      await requestReview(deps, "t1");
      expect(operatorRequestedClose(deps.board().threads.get("t1")!)).toBe(true);
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      expect(await deps.sendForm("t1", { close_request: "keep" })).toEqual({ ok: true });
      const thread = deps.board().threads.get("t1")!;
      expect(activeFormMessage(thread)).toBeUndefined();
      expect(thread.messages.some(message => message.data !== undefined)).toBe(false);
      const before = pi.entries.length;
      const refused = await tool.execute("c2", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(refused.details).toMatchObject({ action: "close", id: "t1", error: "pending" });
      expect(refused.content[0]!.text).toContain("queued");
      expect(pi.entries).toHaveLength(before);
      expect(closeEvents(pi)).toHaveLength(0);
      expect(eventsOf(pi).filter(data => data.kind === "post" && data.closeRequest === true)).toHaveLength(1);
      expect(thread.status).toBe("open");
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      const settled = deps.board().threads.get("t1")!;
      expect(settled.status).toBe("open");
      expect(settled.messages.at(-1)).toMatchObject({ author: "operator", data: { close_request: "keep" } });
      expect(pi.sent.at(-1)!.text).toContain('"close_request": "keep"');
      expect(closeEvents(pi)).toHaveLength(0);
    } finally {
      await close();
    }
  });

  test("a queued close answer blocks a ctrl-r direct close, then commits and closes at yield", async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: (pi, fake) => seed(pi, fake, oneTopic()),
    });
    try {
      const tool = viboardTool(pi);
      await tool.execute("c1", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
      await requestReview(deps, "t1");
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      expect(await deps.sendForm("t1", { close_request: "close" })).toEqual({ ok: true });
      const thread = deps.board().threads.get("t1")!;
      expect(activeFormMessage(thread)).toBeUndefined();
      const before = pi.entries.length;
      const refused = await tool.execute("c2", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(refused.details).toMatchObject({ action: "close", id: "t1", error: "pending" });
      expect(refused.content[0]!.text).toContain("queued");
      expect(pi.entries).toHaveLength(before);
      expect(closeEvents(pi)).toHaveLength(0);
      expect(thread.status).toBe("open");
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      const settled = deps.board().threads.get("t1")!;
      expect(settled.status).toBe("closed");
      const events = eventsOf(pi).filter(data => data.id === "t1");
      expect(events.slice(-2)).toMatchObject([
        { kind: "reply", data: { close_request: "close" } },
        { kind: "close" },
      ]);
      expect(pi.sent.at(-1)!.text).toContain('"close_request": "close"');
      expect(eventsOf(pi).filter(data => data.kind === "post" && data.closeRequest === true)).toHaveLength(1);
      expect(closeEvents(pi)).toHaveLength(1);
    } finally {
      await close();
    }
  });

  test("queued ordinary operator input blocks ctrl-r direct close until it commits", async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: (pi, fake) => seed(pi, fake, oneTopic()),
    });
    try {
      const tool = viboardTool(pi);
      await requestReview(deps, "t1");
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      expect(await deps.sendReply("t1", "one more thing")).toEqual({ ok: true });
      const before = pi.entries.length;
      const refused = await tool.execute("c1", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(refused.details).toMatchObject({ action: "close", id: "t1", error: "pending" });
      expect(refused.content[0]!.text).toContain("queued input");
      expect(pi.entries).toHaveLength(before);
      expect(deps.board().threads.get("t1")!.status).toBe("open");
      expect(closeEvents(pi)).toHaveLength(0);
      expect(eventsOf(pi).filter(data => data.kind === "post" && data.closeRequest === true)).toHaveLength(0);
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      const settled = deps.board().threads.get("t1")!;
      expect(settled.status).toBe("open");
      expect(settled.messages.map(message => message.text)).toContain("one more thing");
      expect(operatorRequestedClose(settled)).toBe(false);
      const requested = await tool.execute("c2", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(requested.content[0]!.text).toBe(formatCloseRequestResult("t1"));
      expect(deps.board().threads.get("t1")!.status).toBe("open");
      expect(eventsOf(pi).filter(data => data.kind === "post" && data.closeRequest === true)).toHaveLength(1);
      expect(activeFormMessage(deps.board().threads.get("t1")!)?.closeRequest).toBe(true);
      expect(closeEvents(pi)).toHaveLength(0);
    } finally {
      await close();
    }
  });

  test("a pending close request on a thread that later closed refuses an answer without re-closing", async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: (pi, fake) => seed(pi, fake, oneTopic()),
    });
    try {
      await viboardTool(pi).execute("c", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
      // A raw legacy close event still closes the thread.
      pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "close", id: "t1", at: Date.now() + 1 } });
      await pi.handlers.get("session_start")!({}, fake.ctx);
      expect(deps.board().threads.get("t1")!.status).toBe("closed");
      const before = pi.entries.length;
      expect(await deps.sendForm("t1", { close_request: "close" })).toEqual({
        ok: false,
        error: "ViBoard: thread t1 is closed.",
      });
      expect(pi.entries).toHaveLength(before);
      expect(deps.board().threads.get("t1")!.status).toBe("closed");
      expect(closeEvents(pi)).toHaveLength(1);
    } finally {
      await close();
    }
  });
});

describe("per-thread budgets", () => {
  const eventsOf = (pi: FakePi, kind: string) =>
    pi.entries
      .map(entry => entry.data as Record<string, unknown>)
      .filter(data => data.kind === kind);

  const usageMessage = (
    calls: Array<{ id: string; name: string; arguments: Record<string, unknown> }>,
    tokens: number,
    cost: number,
  ) => ({
    message: {
      role: "assistant",
      content: [
        ...calls.map(call => ({ type: "toolCall", ...call })),
        ...(calls.length === 0 ? [{ type: "text", text: "done" }] : []),
      ],
      usage: { input: tokens, output: 0, cacheWrite: 0, cacheRead: 0, cost: { total: cost }, reasoningTokens: 0 },
      stopReason: "stop",
    },
  });

  const snapshotEntry = (id: string): Record<string, unknown> | undefined => {
    const store = Reflect.get(globalThis, BUDGET_GLOBAL_KEY);
    if (!(store instanceof Map)) return undefined;
    const snapshot = store.get("Main") as Record<string, Record<string, unknown>> | undefined;
    return snapshot?.[id];
  };

  const tail = async (pi: FakePi, ctx: ExtensionContext) => {
    const result = (await pi.handlers.get("context")!({ type: "context", messages: [] }, ctx)) as
      | { messages: Array<{ role?: string; customType?: string; content?: unknown }> }
      | undefined;
    return result?.messages.at(-1) as { content?: unknown } | undefined;
  };

  afterEach(() => {
    const store = Reflect.get(globalThis, BUDGET_GLOBAL_KEY);
    if (store instanceof Map) store.clear();
  });

  test("viboard_budget sets, edits preserving elapsed, clears, and refuses bad calls", async () => {
    const { pi, fake, tool } = setup({ idle: true });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    await tool.execute("1", { action: "open", title: "Work", text: "do it" }, undefined, undefined, fake.ctx);
    let result = await tool.execute(
      "2",
      { action: "budget", thread: "t1", tokens: 200_000, cost: 5, seconds: 600 },
      undefined,
      undefined,
      fake.ctx,
    );
    expect(result.details.error).toBeUndefined();
    expect(eventsOf(pi, "budget").at(-1)).toMatchObject({ id: "t1", tokens: 200_000, cost: 5, seconds: 600 });
    expect(snapshotEntry("t1")).toMatchObject({ budget: { tokens: 200_000, cost: 5, seconds: 600 } });
    // An edit replaces caps and preserves elapsed; a clear removes the budget.
    result = await tool.execute("3", { action: "budget", thread: "t1", tokens: 100_000 }, undefined, undefined, fake.ctx);
    expect(result.details.error).toBeUndefined();
    expect(eventsOf(pi, "budget").at(-1)).toMatchObject({ id: "t1", tokens: 100_000, cost: null, seconds: null });
    result = await tool.execute("4", { action: "budget", thread: "t1" }, undefined, undefined, fake.ctx);
    expect(result.details.error).toBeUndefined();
    expect(eventsOf(pi, "budget").at(-1)).toMatchObject({ id: "t1", tokens: null, cost: null, seconds: null });
    // Refusals: unknown thread, bad values, and capped magnitude.
    expect((await tool.execute("5", { action: "budget", thread: "t9", tokens: 1 }, undefined, undefined, fake.ctx)).details.error).toBe("unknown thread");
    expect((await tool.execute("6", { action: "budget", thread: "t1", tokens: -1 }, undefined, undefined, fake.ctx)).details.error).toBe("invalid budget");
    expect((await tool.execute("7", { action: "budget", thread: "t1", tokens: 1.5 }, undefined, undefined, fake.ctx)).details.error).toBe("invalid budget");
    expect((await tool.execute("8", { action: "budget", thread: "t1", seconds: 604_801 }, undefined, undefined, fake.ctx)).details.error).toBe("invalid budget");
    await tool.execute("9", { action: "open", title: "Gone", text: "bye" }, undefined, undefined, fake.ctx);
    // A raw legacy close event still closes the thread on replay.
    pi.entries.push({ customType: EVENT_TYPE, data: { v: 1, kind: "close", id: "t2", at: Date.now() } });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    expect((await tool.execute("11", { action: "budget", thread: "t2", tokens: 1 }, undefined, undefined, fake.ctx)).details.error).toBe("closed thread");
  });

  test("an Oversight budget is allowed and the bar command edits the selected thread", async () => {
    const { pi, fake, deps, view, close } = await openBoard({ idle: true });
    const threadId = view.selectedThreadId!;
    // The anonymous open seeds General (Oversight); budget it and edit through /budget.
    await deps.viBoardCommand!("/budget 200k", threadId);
    expect(eventsOf(pi, "budget").at(-1)).toMatchObject({ id: threadId, tokens: 200_000 });
    await deps.viBoardCommand!("/budget off", threadId);
    expect(eventsOf(pi, "budget").at(-1)).toMatchObject({ id: threadId, tokens: null, cost: null, seconds: null });
    await close();
  });

  test("director calls split across slots and bill plan adjacency to the plan alone", async () => {
    const { pi, fake, tool } = setup({ idle: true });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    await tool.execute("1", { action: "open", title: "Topic", text: "hello" }, undefined, undefined, fake.ctx);
    await tool.execute("2", { action: "plan", title: "Auth plan", text: "brief" }, undefined, undefined, fake.ctx);
    const planPath = rebuildBoard(fake.ctx.sessionManager.getBranch()).threads.get("t3")!.planPath!;
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("message_end")!(usageMessage([{ id: "a", name: "viboard_read", arguments: { thread: "t2" } }], 1, 0.1), fake.ctx);
    await pi.handlers.get("message_end")!(usageMessage([{ id: "b", name: "read", arguments: { path: planPath } }], 2, 0.2), fake.ctx);
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    const director = eventsOf(pi, "cost").filter(entry => entry.source === "director");
    expect(director).toHaveLength(2);
    expect(director.find(entry => entry.id === "t2")).toMatchObject({ tokens: 1, cost: 0.1 });
    expect(director.find(entry => entry.id === "t3")).toMatchObject({ tokens: 2, cost: 0.2 });

    // Subdivision: two t2 slots and one t3 slot bill 2/3 to t2 and 1/3 to t3.
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("message_end")!(
      usageMessage(
        [
          { id: "c", name: "viboard_read", arguments: { thread: "t2" } },
          { id: "d", name: "viboard_read", arguments: { thread: "t2" } },
          { id: "e", name: "viboard_read", arguments: { thread: "t3" } },
        ],
        3,
        0.3,
      ),
      fake.ctx,
    );
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    const split = eventsOf(pi, "cost").filter(entry => entry.source === "director").slice(2);
    expect(split.find(entry => entry.id === "t2")).toMatchObject({ tokens: 2 });
    expect(split.find(entry => entry.id === "t3")).toMatchObject({ tokens: 1 });
    expect(split.find(entry => entry.id === "t2")!.cost).toBeCloseTo(0.2, 10);
    expect(split.find(entry => entry.id === "t3")!.cost).toBeCloseTo(0.1, 10);

    // Fallback: a no-tool call splits equally across the threads the turn touched.
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("message_end")!(
      usageMessage(
        [
          { id: "f", name: "viboard_read", arguments: { thread: "t2" } },
          { id: "g", name: "viboard_read", arguments: { thread: "t3" } },
        ],
        0,
        0,
      ),
      fake.ctx,
    );
    await pi.handlers.get("message_end")!(usageMessage([], 3, 0.3), fake.ctx);
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    const fallback = eventsOf(pi, "cost").filter(entry => entry.source === "director").slice(4);
    expect(fallback.find(entry => entry.id === "t2")).toMatchObject({ tokens: 2, cost: 0.15 });
    expect(fallback.find(entry => entry.id === "t3")).toMatchObject({ tokens: 1, cost: 0.15 });

    // A turn touching no thread writes no cost event.
    const before = eventsOf(pi, "cost").length;
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("message_end")!(usageMessage([], 5, 0.5), fake.ctx);
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    expect(eventsOf(pi, "cost")).toHaveLength(before);
  });

  test("warn and exhausted append one notice each, feed the prompt, and pause the plan", async () => {
    const { pi, fake, tool } = setup({ idle: true });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    await tool.execute("1", { action: "plan", title: "Auth", text: "brief" }, undefined, undefined, fake.ctx);
    await tool.execute("2", { action: "budget", thread: "t2", tokens: 10 }, undefined, undefined, fake.ctx);
    const planPath = rebuildBoard(fake.ctx.sessionManager.getBranch()).threads.get("t2")!.planPath!;
    const slug = planSlug(planPath)!;
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("message_end")!(
      usageMessage([{ id: "a", name: "viboard_read", arguments: { thread: "t2" } }], 9, 0.01),
      fake.ctx,
    );
    const notices = () =>
      pi.entries
        .map(entry => entry.data as { kind?: string; id?: string; notice?: string; label?: string; text?: string })
        .filter(data => data.notice === "budget");
    expect(notices()).toHaveLength(1);
    expect(notices()[0]).toMatchObject({ label: "Budget", notice: "budget" });
    expect(notices()[0]!.text).toContain("budget warning · 90% · 9/10 tokens");
    expect((await tail(pi, fake.ctx))?.content).toContain(VIBOARD_BUDGET_MARKER);
    await pi.handlers.get("message_end")!(
      usageMessage([{ id: "b", name: "viboard_read", arguments: { thread: "t2" } }], 2, 0.01),
      fake.ctx,
    );
    expect(notices()).toHaveLength(2);
    expect(notices()[1]!.text).toBe("budget exhausted · 11/10 tokens · work paused until raised");
    const prompt = (await tail(pi, fake.ctx))?.content as string;
    expect(prompt).toContain("exhausted");
    expect(prompt).toContain("wrap up");
    // Spawning or steering a worker for the exhausted plan is refused; propose stays allowed.
    const refusal = await pi.handlers.get("tool_call")!(
      { toolName: "vibe_spawn", input: { prompt: `[ViBoard plan t2 ${slug}] work` } },
      fake.ctx,
    );
    expect(refusal).toMatchObject({ block: true });
    // The exhausted-plan refusal runs before argument normalization and wins over a malformed shape.
    expect(
      await pi.handlers.get("tool_call")!(
        { toolName: "task", input: { task: `[ViBoard plan t2 ${slug}] work`, tasks: "not-an-array" } },
        fake.ctx,
      ),
    ).toEqual(refusal);
    expect((await pi.handlers.get("tool_call")!({ toolName: "viboard_propose", input: { thread: "t2" } }, fake.ctx))).toBeUndefined();
    // Raising the cap clears the exhausted state without writing another notice.
    await tool.execute("3", { action: "budget", thread: "t2", tokens: 1_000 }, undefined, undefined, fake.ctx);
    expect(notices()).toHaveLength(2);
    await pi.handlers.get("agent_end")!({}, fake.ctx);
  });

  test("fake-clock wallclock accrues closed, pauses on idle and away, flushes, and resumes without a gap", async () => {
    vi.useFakeTimers();
    try {
      const { pi, fake, tool } = setup({ idle: true });
      await pi.handlers.get("session_start")!({}, fake.ctx);
      await tool.execute("1", { action: "open", title: "Clock", text: "run" }, undefined, undefined, fake.ctx);
      await tool.execute("2", { action: "budget", thread: "t1", seconds: 1_000 }, undefined, undefined, fake.ctx);
      vi.advanceTimersByTime(5_000);
      // Board closed still accrues.
      expect(snapshotEntry("t1")).toMatchObject({ remaining: { seconds: 995 } });
      expect(eventsOf(pi, "budget-time")).toHaveLength(0);
      // Ten idle minutes with the operator away pauses and flushes one checkpoint.
      vi.advanceTimersByTime(595_000);
      expect(eventsOf(pi, "budget-time").at(-1)).toMatchObject({ id: "t1" });
      const elapsed = (eventsOf(pi, "budget-time").at(-1)!.elapsedMs as number);
      expect(elapsed).toBeGreaterThanOrEqual(599_000);
      // Time spent paused is not credited; focus-in resumes from the checked-in clock.
      vi.advanceTimersByTime(100_000);
      fake.terminalInput?.("\x1b[I");
      vi.advanceTimersByTime(10_000);
      await tool.execute("3", { action: "budget", thread: "t1", seconds: 1_000 }, undefined, undefined, fake.ctx);
      const resumed = eventsOf(pi, "budget-time").at(-1)!.elapsedMs as number;
      expect(resumed - elapsed).toBeLessThan(20_000);
      expect(resumed - elapsed).toBeGreaterThanOrEqual(9_000);
    } finally {
      vi.useRealTimers();
    }
  });

  test("wallclock freezes at its seconds cap and raising resumes from the frozen elapsed", async () => {
    vi.useFakeTimers();
    try {
      const { pi, fake, tool } = setup({ idle: true });
      await pi.handlers.get("session_start")!({}, fake.ctx);
      await tool.execute("1", { action: "open", title: "Capped", text: "run" }, undefined, undefined, fake.ctx);
      await tool.execute("2", { action: "budget", thread: "t1", seconds: 30 }, undefined, undefined, fake.ctx);
      vi.advanceTimersByTime(30_000);
      expect(snapshotEntry("t1")).toMatchObject({ remaining: { seconds: 0 }, budget: { elapsedMs: 30_000 } });
      expect(eventsOf(pi, "budget-time").at(-1)).toMatchObject({ id: "t1", elapsedMs: 30_000 });
      const checkpoints = eventsOf(pi, "budget-time").length;
      // Hours past the cap neither accrue nor write overage checkpoints.
      vi.advanceTimersByTime(3_600_000);
      expect(snapshotEntry("t1")).toMatchObject({ remaining: { seconds: 0 }, budget: { elapsedMs: 30_000 } });
      expect(eventsOf(pi, "budget-time")).toHaveLength(checkpoints);
      // An edit that leaves no headroom keeps the clock frozen.
      await tool.execute("3", { action: "budget", thread: "t1", tokens: 100_000, seconds: 30 }, undefined, undefined, fake.ctx);
      vi.advanceTimersByTime(10_000);
      expect(snapshotEntry("t1")).toMatchObject({ remaining: { seconds: 0 }, budget: { elapsedMs: 30_000 } });
      // Raising past the frozen elapsed resumes ticking from 30s, not from zero or overage. The idle
      // hour paused accrual, so operator activity restarts the clock from the frozen value.
      await tool.execute("4", { action: "budget", thread: "t1", seconds: 60 }, undefined, undefined, fake.ctx);
      expect(eventsOf(pi, "budget").at(-1)).toMatchObject({ seconds: 60, elapsedMs: 30_000 });
      fake.terminalInput?.("\x1b[I");
      vi.advanceTimersByTime(5_000);
      expect(snapshotEntry("t1")).toMatchObject({ remaining: { seconds: 25 }, budget: { elapsedMs: 35_000 } });
      vi.advanceTimersByTime(30_000);
      expect(snapshotEntry("t1")).toMatchObject({ remaining: { seconds: 0 }, budget: { elapsedMs: 60_000 } });
      expect(eventsOf(pi, "budget-time").at(-1)).toMatchObject({ elapsedMs: 60_000 });
    } finally {
      vi.useRealTimers();
    }
  });

  test("focus-out counts as away while the operator was present, and activity blocks pause", async () => {
    vi.useFakeTimers();
    try {
      const { pi, fake, tool } = setup({ idle: true });
      await pi.handlers.get("session_start")!({}, fake.ctx);
      await tool.execute("1", { action: "open", title: "Clock", text: "run" }, undefined, undefined, fake.ctx);
      await tool.execute("2", { action: "budget", thread: "t1", seconds: 1_000 }, undefined, undefined, fake.ctx);
      vi.advanceTimersByTime(9 * 60_000);
      // Operator interaction keeps away false even as agent-idle time passes.
      await pi.handlers.get("input")!({ source: "interactive", text: "hi" }, fake.ctx);
      vi.advanceTimersByTime(60_000);
      expect(eventsOf(pi, "budget-time")).toHaveLength(0);
      fake.terminalInput?.("\x1b[O");
      expect(eventsOf(pi, "budget-time").length).toBeGreaterThan(0);
      // An active turn blocks the pause even with focus away.
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      vi.advanceTimersByTime(300_000);
      const flushed = eventsOf(pi, "budget-time").length;
      expect(flushed).toBeGreaterThan(0);
      await pi.handlers.get("agent_end")!({}, fake.ctx);
    } finally {
      vi.useRealTimers();
    }
  });

  test("Oversight counts S plus spawn, caps legacy, and excludes director/task", async () => {
    const { pi, fake } = setup({
      idle: true,
      usage: { ...ZERO_USAGE, input: 100, output: 0, cacheWrite: 0, cost: 1, subagentCost: 0.5 },
    });
    pi.entries.push(
      { customType: EVENT_TYPE, data: { v: 1, kind: "create", id: "t1", title: "General", oversight: true, at: 1 } },
      { customType: EVENT_TYPE, data: { v: 1, kind: "open", id: "t2", title: "Work", text: "go", at: 2 } },
      { customType: EVENT_TYPE, data: { v: 1, kind: "cost", id: "t2", runId: "old", cost: 0.8, tokens: 50, at: 3 } },
      { customType: EVENT_TYPE, data: { v: 1, kind: "cost", id: "t2", runId: "spawned", cost: 0.5, tokens: 20, source: "spawn", at: 4 } },
      { customType: EVENT_TYPE, data: { v: 1, kind: "cost", id: "t2", runId: "director:1:t2", cost: 9, tokens: 999, source: "director", at: 5 } },
      { customType: EVENT_TYPE, data: { v: 1, kind: "cost", id: "t2", runId: "tasked", cost: 7, tokens: 700, source: "task", at: 6 } },
    );
    await pi.handlers.get("session_start")!({}, fake.ctx);
    const oversight = snapshotEntry("t1")!;
    expect(oversight.spend).toEqual({ tokens: 100 + 20 + 50, cost: 1 + 0.5 + (0.8 - 0.5) });
  });

  test("budget snapshot answers queries and clears on shutdown", async () => {
    const { pi, fake, tool } = setup({ idle: true });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    await tool.execute("1", { action: "open", title: "Snap", text: "go" }, undefined, undefined, fake.ctx);
    await tool.execute("2", { action: "budget", thread: "t1", tokens: 50 }, undefined, undefined, fake.ctx);
    expect(snapshotEntry("t1")).toMatchObject({ level: "ok", exhausted: false });
    let seen: unknown;
    pi.events.on(BUDGET_CHANNEL, value => {
      seen = value;
    });
    pi.emit(BUDGET_QUERY, { rootId: "Main" });
    expect(seen).toMatchObject({ t1: { level: "ok" } });
    pi.handlers.get("session_shutdown")!({}, fake.ctx);
    expect(snapshotEntry("t1")).toBeUndefined();
  });

  test("spawn, task, and vibe_send slots bill their marked or served thread over touched fallbacks", async () => {
    const { pi, fake, tool } = setup({ idle: true });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    await tool.execute("o1", { action: "open", title: "First", text: "one" }, undefined, undefined, fake.ctx);
    await tool.execute("o2", { action: "open", title: "Second", text: "two" }, undefined, undefined, fake.ctx);
    await tool.execute("p3", { action: "plan", title: "Auth plan", text: "brief" }, undefined, undefined, fake.ctx);
    const planPath = rebuildBoard(fake.ctx.sessionManager.getBranch()).threads.get("t3")!.planPath!;
    const slug = planSlug(planPath)!;
    const directorCost = () => eventsOf(pi, "cost").filter(entry => entry.source === "director");
    const touch = async (...ids: string[]) => {
      for (const id of ids) {
        await pi.handlers.get("message_end")!(
          usageMessage([{ id: `touch-${id}`, name: "viboard_read", arguments: { thread: id } }], 0, 0),
          fake.ctx,
        );
      }
    };

    // A vibe_spawn brief marker wins over the other touched thread and an equal split.
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await touch("t1", "t2");
    await pi.handlers.get("message_end")!(
      usageMessage([{ id: "sp-a", name: "vibe_spawn", arguments: { prompt: "[ViBoard thread t2] work" } }], 10, 1),
      fake.ctx,
    );
    pi.handlers.get("tool_execution_start")!(
      { type: "tool_execution_start", toolCallId: "sp-a", toolName: "vibe_spawn", args: { prompt: "[ViBoard thread t2] work" } },
      fake.ctx,
    );
    pi.handlers.get("tool_execution_end")!(
      {
        type: "tool_execution_end",
        toolCallId: "sp-a",
        toolName: "vibe_spawn",
        result: { details: { spawned: { id: "run-2" } } },
        isError: false,
      },
      fake.ctx,
    );
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    let turn = directorCost();
    expect(turn).toHaveLength(1);
    expect(turn[0]).toMatchObject({ id: "t2", tokens: 10, cost: 1 });

    // A task brief's plan marker bills the plan alone, not the topic touched alongside it.
    const beforeTask = directorCost().length;
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await touch("t1", "t3");
    await pi.handlers.get("message_end")!(
      usageMessage(
        [{ id: "task-a", name: "task", arguments: { tasks: [{ task: `[ViBoard plan t3 ${slug}] research` }] } }],
        5,
        0.5,
      ),
      fake.ctx,
    );
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    turn = directorCost().slice(beforeTask);
    expect(turn).toHaveLength(1);
    expect(turn[0]).toMatchObject({ id: "t3", tokens: 5, cost: 0.5 });

    // A vibe_send slot resolves the run id from the spawn result to its served thread.
    const beforeSend = directorCost().length;
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await touch("t1", "t2");
    await pi.handlers.get("message_end")!(
      usageMessage([{ id: "send-a", name: "vibe_send", arguments: { session: "run-2", message: "status?" } }], 6, 0.6),
      fake.ctx,
    );
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    turn = directorCost().slice(beforeSend);
    expect(turn).toHaveLength(1);
    expect(turn[0]).toMatchObject({ id: "t2", tokens: 6, cost: 0.6 });
    expect(directorCost().some(entry => entry.id === "t1")).toBe(false);
  });

  test("a queued reply seeds the next turn so a no-tool call bills that thread", async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: async (pi, fake) => {
        pi.entries.push({
          customType: EVENT_TYPE,
          data: { v: 1, kind: "create", id: "t1", title: "Storage choice", at: 1 },
        });
        await pi.handlers.get("session_start")!({}, fake.ctx);
      },
    });
    const drain = async () => {
      for (let step = 0; step < 10; step += 1) await Promise.resolve();
    };
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    expect(await deps.sendReply("t1", "hello")).toEqual({ ok: true });
    expect(deps.queueCounts!()).toEqual({ oversight: 0, queued: 1 });
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    await drain();
    expect(pi.sent.map(entry => entry.text)).toEqual(["[ViBoard thread t1] Storage choice\n\nhello"]);
    // The delivered reply seeds the next turn; a no-tool assistant call falls back to it.
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("message_end")!(usageMessage([], 4, 0.4), fake.ctx);
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    const director = eventsOf(pi, "cost").filter(entry => entry.source === "director");
    expect(director).toHaveLength(1);
    expect(director[0]).toMatchObject({ id: "t1", tokens: 4 });
    expect(director[0]!.cost).toBeCloseTo(0.4, 10);
    await close();
  });

  test("viboard_spawn and viboard_send slots bill the thread their brief or worker serves", async () => {
    const { pi, fake, tool } = setup({ idle: true });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    await tool.execute("o1", { action: "open", title: "First", text: "one" }, undefined, undefined, fake.ctx);
    await tool.execute("o2", { action: "open", title: "Second", text: "two" }, undefined, undefined, fake.ctx);
    const directorCost = () => eventsOf(pi, "cost").filter(entry => entry.source === "director");
    const touch = async (...ids: string[]) => {
      for (const id of ids) {
        await pi.handlers.get("message_end")!(
          usageMessage([{ id: `touch-${id}`, name: "viboard_read", arguments: { thread: id } }], 0, 0),
          fake.ctx,
        );
      }
    };

    // A viboard_spawn brief marker bills its thread over the touched ones and pairs its worker.
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await touch("t1", "t2");
    await pi.handlers.get("message_end")!(
      usageMessage(
        [{ id: "vsp-a", name: "viboard_spawn", arguments: { task: "[ViBoard thread t2] work", name: "Alpha" } }],
        10,
        1,
      ),
      fake.ctx,
    );
    pi.handlers.get("tool_execution_start")!(
      {
        type: "tool_execution_start",
        toolCallId: "vsp-a",
        toolName: "viboard_spawn",
        args: { task: "[ViBoard thread t2] work", name: "Alpha" },
      },
      fake.ctx,
    );
    pi.handlers.get("tool_execution_end")!(
      {
        type: "tool_execution_end",
        toolCallId: "vsp-a",
        toolName: "viboard_spawn",
        result: {
          details: {
            action: "spawn",
            id: "run-2",
            worker: { id: "run-2", agent: "task", jobId: "run-2-t2", state: "running" },
          },
        },
        isError: false,
      },
      fake.ctx,
    );
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    let turn = directorCost();
    expect(turn).toHaveLength(1);
    expect(turn[0]).toMatchObject({ id: "t2", tokens: 10, cost: 1 });

    // A viboard_send start records the worker target; its slot bills the run's served thread.
    const beforeSend = directorCost().length;
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await touch("t1", "t2");
    pi.handlers.get("tool_execution_start")!(
      {
        type: "tool_execution_start",
        toolCallId: "send-a",
        toolName: "viboard_send",
        args: { worker: "run-2", message: "status?" },
      },
      fake.ctx,
    );
    await pi.handlers.get("message_end")!(
      usageMessage([{ id: "send-a", name: "viboard_send", arguments: { worker: "run-2", message: "status?" } }], 6, 0.6),
      fake.ctx,
    );
    pi.handlers.get("tool_execution_end")!(
      {
        type: "tool_execution_end",
        toolCallId: "send-a",
        toolName: "viboard_send",
        result: { details: { action: "send", id: "run-2" } },
        isError: false,
      },
      fake.ctx,
    );
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    turn = directorCost().slice(beforeSend);
    expect(turn).toHaveLength(1);
    expect(turn[0]).toMatchObject({ id: "t2", tokens: 6, cost: 0.6 });
    expect(directorCost().some(entry => entry.id === "t1")).toBe(false);
  });

  test("vibe_send to a worker on an exhausted plan is refused until the budget is raised or cleared", async () => {
    const { pi, fake, tool } = setup({ idle: true });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    await tool.execute("p1", { action: "plan", title: "Auth", text: "brief" }, undefined, undefined, fake.ctx);
    await tool.execute("o2", { action: "open", title: "Topic", text: "hello" }, undefined, undefined, fake.ctx);
    const planPath = rebuildBoard(fake.ctx.sessionManager.getBranch()).threads.get("t2")!.planPath!;
    const slug = planSlug(planPath)!;
    // Pair one worker with the plan and one with the topic from their spawn results.
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    pi.handlers.get("tool_execution_start")!(
      {
        type: "tool_execution_start",
        toolCallId: "sp-plan",
        toolName: "vibe_spawn",
        args: { prompt: `[ViBoard plan t2 ${slug}] work` },
      },
      fake.ctx,
    );
    pi.handlers.get("tool_execution_end")!(
      {
        type: "tool_execution_end",
        toolCallId: "sp-plan",
        toolName: "vibe_spawn",
        result: { details: { spawned: { id: "run-plan" } } },
        isError: false,
      },
      fake.ctx,
    );
    pi.handlers.get("tool_execution_start")!(
      {
        type: "tool_execution_start",
        toolCallId: "sp-topic",
        toolName: "vibe_spawn",
        args: { prompt: "[ViBoard thread t3] work" },
      },
      fake.ctx,
    );
    pi.handlers.get("tool_execution_end")!(
      {
        type: "tool_execution_end",
        toolCallId: "sp-topic",
        toolName: "vibe_spawn",
        result: { details: { spawned: { id: "run-topic" } } },
        isError: false,
      },
      fake.ctx,
    );
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    await tool.execute("b0", { action: "budget", thread: "t2", tokens: 10 }, undefined, undefined, fake.ctx);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("message_end")!(
      usageMessage([{ id: "read-plan", name: "viboard_read", arguments: { thread: "t2" } }], 11, 0.01),
      fake.ctx,
    );
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    const refusal = await pi.handlers.get("tool_call")!(
      { toolName: "vibe_send", input: { session: "run-plan", message: "status?" } },
      fake.ctx,
    );
    expect(refusal).toMatchObject({ block: true });
    expect(typeof refusal === "object" && refusal !== null && "reason" in refusal ? refusal.reason : "").toContain(
      "plan thread t2 is over its budget",
    );
    expect(
      await pi.handlers.get("tool_call")!(
        { toolName: "vibe_send", input: { session: "run-topic", message: "status?" } },
        fake.ctx,
      ),
    ).toBeUndefined();
    // Raising the cap lifts the block; re-exhausting reinstates it, and clearing lifts it too.
    await tool.execute("b1", { action: "budget", thread: "t2", tokens: 1_000 }, undefined, undefined, fake.ctx);
    expect(
      await pi.handlers.get("tool_call")!(
        { toolName: "vibe_send", input: { session: "run-plan", message: "go" } },
        fake.ctx,
      ),
    ).toBeUndefined();
    await tool.execute("b2", { action: "budget", thread: "t2", tokens: 10 }, undefined, undefined, fake.ctx);
    expect(
      await pi.handlers.get("tool_call")!(
        { toolName: "vibe_send", input: { session: "run-plan", message: "go" } },
        fake.ctx,
      ),
    ).toMatchObject({ block: true });
    await tool.execute("b3", { action: "budget", thread: "t2" }, undefined, undefined, fake.ctx);
    expect(
      await pi.handlers.get("tool_call")!(
        { toolName: "vibe_send", input: { session: "run-plan", message: "go" } },
        fake.ctx,
      ),
    ).toBeUndefined();
  });

  test("viboard_spawn and viboard_send toward an exhausted plan are refused until the budget is raised or cleared", async () => {
    const { pi, fake, tool } = setup({ idle: true });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    await tool.execute("p1", { action: "plan", title: "Auth", text: "brief" }, undefined, undefined, fake.ctx);
    await tool.execute("o2", { action: "open", title: "Topic", text: "hello" }, undefined, undefined, fake.ctx);
    const planPath = rebuildBoard(fake.ctx.sessionManager.getBranch()).threads.get("t2")!.planPath!;
    const slug = planSlug(planPath)!;
    // Pair one worker with the plan and one with the topic from their spawn results.
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    const spawnWorker = (callId: string, task: string, id: string) => {
      pi.handlers.get("tool_execution_start")!(
        { type: "tool_execution_start", toolCallId: callId, toolName: "viboard_spawn", args: { task } },
        fake.ctx,
      );
      pi.handlers.get("tool_execution_end")!(
        {
          type: "tool_execution_end",
          toolCallId: callId,
          toolName: "viboard_spawn",
          result: {
            details: {
              action: "spawn",
              id,
              worker: { id, agent: "task", jobId: `${id}-t1`, state: "running" },
            },
          },
          isError: false,
        },
        fake.ctx,
      );
    };
    spawnWorker("sp-plan", `[ViBoard plan t2 ${slug}] work`, "run-plan");
    spawnWorker("sp-topic", "[ViBoard thread t3] work", "run-topic");
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    await tool.execute("b0", { action: "budget", thread: "t2", tokens: 10 }, undefined, undefined, fake.ctx);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("message_end")!(
      usageMessage([{ id: "read-plan", name: "viboard_read", arguments: { thread: "t2" } }], 11, 0.01),
      fake.ctx,
    );
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    const spawnRefusal = await pi.handlers.get("tool_call")!(
      { toolName: "viboard_spawn", input: { task: `[ViBoard plan t2 ${slug}] more` } },
      fake.ctx,
    );
    expect(spawnRefusal).toMatchObject({ block: true });
    expect(
      typeof spawnRefusal === "object" && spawnRefusal !== null && "reason" in spawnRefusal ? spawnRefusal.reason : "",
    ).toContain("plan thread t2 is over its budget");
    const sendRefusal = await pi.handlers.get("tool_call")!(
      { toolName: "viboard_send", input: { worker: "run-plan", message: "status?" } },
      fake.ctx,
    );
    expect(sendRefusal).toMatchObject({ block: true });
    expect(
      await pi.handlers.get("tool_call")!(
        { toolName: "viboard_send", input: { worker: "run-topic", message: "status?" } },
        fake.ctx,
      ),
    ).toBeUndefined();
    // Raising the cap lifts the block; re-exhausting reinstates it, and clearing lifts it too.
    await tool.execute("b1", { action: "budget", thread: "t2", tokens: 1_000 }, undefined, undefined, fake.ctx);
    expect(
      await pi.handlers.get("tool_call")!(
        { toolName: "viboard_spawn", input: { task: `[ViBoard plan t2 ${slug}] more` } },
        fake.ctx,
      ),
    ).toBeUndefined();
    expect(
      await pi.handlers.get("tool_call")!(
        { toolName: "viboard_send", input: { worker: "run-plan", message: "go" } },
        fake.ctx,
      ),
    ).toBeUndefined();
    await tool.execute("b2", { action: "budget", thread: "t2", tokens: 10 }, undefined, undefined, fake.ctx);
    expect(
      await pi.handlers.get("tool_call")!(
        { toolName: "viboard_spawn", input: { task: `[ViBoard plan t2 ${slug}] more` } },
        fake.ctx,
      ),
    ).toMatchObject({ block: true });
    expect(
      await pi.handlers.get("tool_call")!(
        { toolName: "viboard_send", input: { worker: "run-plan", message: "go" } },
        fake.ctx,
      ),
    ).toMatchObject({ block: true });
    await tool.execute("b3", { action: "budget", thread: "t2" }, undefined, undefined, fake.ctx);
    expect(
      await pi.handlers.get("tool_call")!(
        { toolName: "viboard_spawn", input: { task: `[ViBoard plan t2 ${slug}] more` } },
        fake.ctx,
      ),
    ).toBeUndefined();
    expect(
      await pi.handlers.get("tool_call")!(
        { toolName: "viboard_send", input: { worker: "run-plan", message: "go" } },
        fake.ctx,
      ),
    ).toBeUndefined();
  });

  test("exhausted threads skip deadline waits and re-arm when the budget is raised", async () => {
    vi.useFakeTimers();
    try {
      const { pi, fake, deps, close } = await openBoard({
        settings: async () => ({
          initialReplyDeadlineMode: "turn",
          successiveReplyDeadlineMode: "nudge",
        }),
        seed: async (pi, fake) => {
          pi.entries.push({
            customType: EVENT_TYPE,
            data: { v: 1, kind: "create", id: "t1", title: "Storage choice", at: Date.now() },
          });
          pi.entries.push({
            customType: EVENT_TYPE,
            data: { v: 1, kind: "reply", id: "t1", text: "Which one?", at: Date.now() },
          });
          pi.entries.push({
            customType: EVENT_TYPE,
            data: { v: 1, kind: "cost", id: "t1", runId: "seed", cost: 0.5, tokens: 100, at: Date.now() },
          });
          await pi.handlers.get("session_start")!({}, fake.ctx);
        },
      });
      const drain = async () => {
        for (let step = 0; step < 10; step += 1) await Promise.resolve();
      };
      const tick = async (ms: number) => {
        vi.advanceTimersByTime(ms);
        await drain();
      };
      const nudges = () => pi.sent.filter(entry => entry.text.includes(VIBE_DEADLINE_MARKER));
      const deadlineBlocks = async (): Promise<string[]> => {
        await pi.handlers.get("before_agent_start")!({ ...startEvent, systemPrompt: [] }, fake.ctx);
        const result = (await pi.handlers.get("context")!({ type: "context", messages: [] }, fake.ctx)) as
          | { messages: Array<{ content?: unknown }> }
          | undefined;
        const content = (result?.messages.at(-1)?.content as string | undefined) ?? "";
        return content.split("\n\n").filter(block => block.includes(VIBE_DEADLINE_MARKER));
      };
      const tool = viboardTool(pi);
      const set = await tool.execute("b1", { action: "budget", thread: "t1", tokens: 10 }, undefined, undefined, fake.ctx);
      expect(set.details.error).toBeUndefined();
      await drain();
      expect(snapshotEntry("t1")).toMatchObject({ exhausted: true });
      expect(deps.updateCountdown?.("t1")).toBeUndefined();
      // A reply on the exhausted thread still queues and delivers, but arms nothing.
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      expect(await deps.sendReply("t1", "more")).toEqual({ ok: true });
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drain();
      expect(pi.sent.map(entry => entry.text).join("\n")).toContain("more");
      expect(deps.updateCountdown?.("t1")).toBeUndefined();
      await tick(30_000);
      expect(nudges()).toHaveLength(0);
      expect(await deadlineBlocks()).toHaveLength(0);
      await tick(600_000);
      expect(nudges()).toHaveLength(0);
      expect(deps.updateCountdown?.("t1")).toBeUndefined();
      // Raising the cap re-arms the initial turn block, then the hard and successive nudges.
      await tool.execute("b2", { action: "budget", thread: "t1", tokens: 1_000 }, undefined, undefined, fake.ctx);
      await drain();
      expect(deps.updateCountdown?.("t1")).toBeDefined();
      const rearmed = await deadlineBlocks();
      expect(rearmed).toHaveLength(1);
      expect(rearmed[0]).toContain('t1 "Storage choice"');
      await tick(600_000);
      expect(nudges()).toHaveLength(1);
      await tick(5 * 60_000);
      expect(nudges()).toHaveLength(2);
      await close();
    } finally {
      vi.useRealTimers();
    }
  });

});

/** Conversation pane rows of a rendered board frame. */
function rightPaneRows(lines: readonly string[]): string[] {
  const top = plain(lines[0]!);
  const div = top.indexOf("┬");
  return lines.slice(1, -1).map(line => plain(line).slice(div + 1, -1));
}

describe("plan review anchoring", () => {
  const longPlan = (tag: string): string =>
    `# Plan ${tag}\n\n${Array.from({ length: 60 }, (_, i) => `${tag} step ${i}: change the thing`).join("\n\n")}`;

  test("a review landing on another selected thread opens at its first row when the plan thread is shown", async () => {
    const dir = await mkdtemp(join(tmpdir(), "viboard-plan-"));
    try {
      await mkdir(join(dir, "local"), { recursive: true });
      await writeFile(join(dir, "local", "Auth-refresh-plan.md"), longPlan("FIRST"));
      let tool!: FakeTool;
      const { pi, fake, command } = setup({
        artifactsDir: dir,
        actions: [
          async ({ view }) => {
            view.render(120);
            await tool.execute("2", { action: "propose", thread: "t1" }, undefined, undefined, fake.ctx);
            expect(view.selectedThreadId).not.toBe("t1");
            expect(rightPaneRows(view.render(120))[0]).toContain("Operator");
            // Showing the unseen review opens Conversation at the plan's first row.
            view.reveal("t1", "input");
            let rows = rightPaneRows(view.render(120));
            expect(rows[0]).toContain("Director");
            expect(rows[1]).toContain("Plan: local://Auth-refresh-plan.md");
            expect(rows.join("\n")).not.toContain("[form]");
            // Once shown, switching away and back baselines at the newest row.
            view.reveal("t2", "input");
            view.render(120);
            view.reveal("t1", "input");
            rows = rightPaneRows(view.render(120));
            expect(rows[0]).not.toContain("Director");
            expect(rows.join("\n")).toContain("[form]");
            return { kind: "close" };
          },
        ],
      });
      tool = viboardTool(pi);
      await tool.execute("1", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
      await command.handler("Topic", fake.ctx);
      expect(fake.actionErrors).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a review landing while the board is closed opens at its first row on reopen", async () => {
    const dir = await mkdtemp(join(tmpdir(), "viboard-plan-"));
    try {
      await mkdir(join(dir, "local"), { recursive: true });
      await writeFile(join(dir, "local", "Auth-refresh-plan.md"), longPlan("FIRST"));
      let tool!: FakeTool;
      const { pi, fake, command } = setup({
        artifactsDir: dir,
        actions: [
          async ({ view }) => {
            view.render(120);
            expect(view.selectedThreadId).toBe("t2");
            view.reveal("t1", "input");
            const rows = rightPaneRows(view.render(120));
            expect(rows[0]).toContain("Director");
            expect(rows[1]).toContain("Plan: local://Auth-refresh-plan.md");
            expect(rows.join("\n")).not.toContain("[form]");
            return { kind: "close" };
          },
        ],
      });
      tool = viboardTool(pi);
      await tool.execute("1", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
      await tool.execute("2", { action: "propose", thread: "t1" }, undefined, undefined, fake.ctx);
      await command.handler("", fake.ctx);
      expect(fake.actionErrors).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a revised plan after a real form-UI refine opens at the new plan's first row", async () => {
    const dir = await mkdtemp(join(tmpdir(), "viboard-plan-"));
    try {
      await mkdir(join(dir, "local"), { recursive: true });
      const file = join(dir, "local", "Auth-refresh-plan.md");
      await writeFile(file, longPlan("FIRST"));
      const { pi, tool, fake, command } = setup({ artifactsDir: dir });
      await tool.execute("1", { action: "plan", title: "Auth refresh", text: "plan it" }, undefined, undefined, fake.ctx);
      await tool.execute("2", { action: "propose", thread: "t1" }, undefined, undefined, fake.ctx);
      fake.actions.push(async ({ view }) => {
        await focusPlanForm(view, "Execute the plan now");
        view.handleInput("\x1b[B");
        view.handleInput("\r");
        for (const char of "Add a rollback step.") view.handleInput(char);
        view.handleInput("\t");
        view.handleInput("\r");
        for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
        await writeFile(file, longPlan("SECOND"));
        await tool.execute("3", { action: "propose", thread: "t1" }, undefined, undefined, fake.ctx);
        const rows = rightPaneRows(view.render(120));
        expect(rows[0]).toContain("Director");
        expect(rows[1]).toContain("Plan: local://Auth-refresh-plan.md");
        expect(rows.join("\n")).not.toContain("[form]");
        expect(view.focus).toBe("form");
        return { kind: "close" };
      });
      await command.handler("", fake.ctx);
      expect(fake.actionErrors).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("argument tolerance", () => {
  const hookOf = (pi: FakePi) => pi.handlers.get("tool_call")!;

  test("tool_call normalizes ViBoard aliases, blocks missing args, and leaves canonical calls alone", async () => {
    const { pi, fake } = setup();
    const hook = hookOf(pi);
    expect(await hook({ type: "tool_call", toolName: "viboard_post", input: { message: "Hi", thread_id: "t1" } }, fake.ctx)).toEqual({
      input: { text: "Hi", thread: "t1" },
    });
    expect(await hook({ type: "tool_call", toolName: "viboard_context", input: { op: "status" } }, fake.ctx)).toEqual({
      input: { action: "status" },
    });
    expect(await hook({ type: "tool_call", toolName: "viboard_post", input: { thread: "t1", text: "Hi" } }, fake.ctx)).toBeUndefined();
    expect(await hook({ type: "tool_call", toolName: "viboard_open", input: { title: "T", text: "B" } }, fake.ctx)).toBeUndefined();
    expect(await hook({ type: "tool_call", toolName: "viboard_post", input: { channel: "x" } }, fake.ctx)).toEqual({
      block: true,
      reason:
        'viboard_post: missing required argument "text". Unknown argument "channel". viboard_post takes: text (string, required), thread (string, optional), html (string, optional).',
    });
  });

  test("tool_call normalizes built-in aliases from the live declared keys", async () => {
    const { pi, fake } = setup();
    const hook = hookOf(pi);
    expect(await hook({ type: "tool_call", toolName: "read", input: { file_path: "src/app.ts" } }, fake.ctx)).toEqual({
      input: { path: "src/app.ts" },
    });
    expect(await hook({ type: "tool_call", toolName: "read", input: { path: "src/app.ts" } }, fake.ctx)).toBeUndefined();
    expect(
      await hook({ type: "tool_call", toolName: "bash", input: { cmd: "ls", timeoutSeconds: "5" } }, fake.ctx),
    ).toEqual({ input: { command: "ls", timeout: 5 } });
    expect(
      await hook({ type: "tool_call", toolName: "write", input: { file_path: "src/a.ts", text: "body" } }, fake.ctx),
    ).toEqual({ input: { path: "src/a.ts", content: "body" } });
    expect(
      await hook(
        { type: "tool_call", toolName: "edit", input: { file_path: "src/a.ts", edits: [{ diff: "@@ -1 +1 @@" }] } },
        fake.ctx,
      ),
    ).toEqual({ input: { path: "src/a.ts", edits: [{ diff: "@@ -1 +1 @@" }] } });
    expect(await hook({ type: "tool_call", toolName: "write", input: { file_path: "src/a.ts" } }, fake.ctx)).toEqual({
      block: true,
      reason:
        'write: missing required argument "content". write takes: path (string, required), content (string, required).',
    });
    expect(await hook({ type: "tool_call", toolName: "read", input: {} }, fake.ctx)).toEqual({
      block: true,
      reason: 'read: missing required argument "path". read takes: path (string, required).',
    });
  });

  test("a missing host seam warns once, installs no proxies, and keeps hook-only optional aliases", async () => {
    const { pi, fake } = setup({ builtinHost: () => undefined });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    await pi.handlers.get("session_start")!({}, fake.ctx);
    expect(pi.logger.warn.filter(line => line.includes("built-in argument proxies unavailable"))).toHaveLength(1);
    expect(pi.tools.some(tool => ["read", "bash", "write", "edit"].includes(tool.name))).toBe(false);
    const hook = hookOf(pi);
    expect(
      await hook({ type: "tool_call", toolName: "bash", input: { command: "ls", timeout_seconds: "5" } }, fake.ctx),
    ).toEqual({ input: { command: "ls", timeout: 5 } });
    expect(
      await hook({ type: "tool_call", toolName: "read", input: { path: "src/a.ts", line: 10, max_lines: 2 } }, fake.ctx),
    ).toEqual({ input: { path: "src/a.ts", offset: 10, limit: 2 } });
    // Required aliases fall back to host validation: the hook leaves the call unchanged.
    expect(
      await hook({ type: "tool_call", toolName: "write", input: { file_path: "src/a.ts", content: "x" } }, fake.ctx),
    ).toBeUndefined();
    expect(await hook({ type: "tool_call", toolName: "viboard_close", input: { id: "t1" } }, fake.ctx)).toEqual({
      input: { thread: "t1" },
    });
  });

  test("tool_call fails open on a throwing argument getter", async () => {
    const { pi, fake } = setup();
    const input = {
      get path(): string {
        throw new Error("arg boom");
      },
      content: "",
    };
    expect(await hookOf(pi)({ type: "tool_call", toolName: "write", input }, fake.ctx)).toBeUndefined();
    expect(pi.logger.warn.at(-1)).toBe("ViBoard: plan workspace gate failed open: arg boom");
  });

  test("plan gate blocks a subagent write through file_path aliases and sees hashline derived paths", async () => {
    const artifacts = "/tmp/viboard-t28-artifacts";
    const editNative = fakeBuiltinNative("edit", {
      type: "object",
      properties: { input: { type: "string" } },
      required: ["input"],
    });
    Object.assign(editNative, { mode: "hashline" });
    const customHost = fakeBuiltinHost({ edit: editNative });
    const worker = setup({
      kind: "sub",
      agentId: "0-Plan",
      parentId: "Main",
      artifactsDir: artifacts,
      builtinHost: () => customHost.host,
    });
    await worker.pi.handlers.get("before_agent_start")!(
      { ...startEvent, prompt: "[ViBoard plan t1 auth-refresh] research" },
      worker.fake.ctx,
    );
    const handle = hookOf(worker.pi);
    expect(
      await handle(
        { type: "tool_call", toolName: "write", input: { file_path: "src/auth.ts", contents: "hack" } },
        worker.fake.ctx,
      ),
    ).toMatchObject({
      block: true,
      reason: expect.stringContaining("ViBoard: plan t1 (auth-refresh) is not approved yet"),
    });
    expect(
      await handle(
        { type: "tool_call", toolName: "write", input: { file_path: "local://notes.md", contents: "ok" } },
        worker.fake.ctx,
      ),
    ).toEqual({ input: { path: "local://notes.md", content: "ok" } });
    const hashline = { input: "[src/auth.ts#abcd]\n+evil", path: "src/auth.ts", paths: ["src/auth.ts"] };
    expect(
      await handle({ type: "tool_call", toolName: "edit", input: hashline }, worker.fake.ctx),
    ).toMatchObject({
      block: true,
      reason: expect.stringContaining("ViBoard: plan t1 (auth-refresh) is not approved yet"),
    });

    // Main keeps the gate view but executes the input-only edit with synthetic paths stripped.
    const main = setup({ builtinHost: () => customHost.host });
    expect(
      await hookOf(main.pi)({ type: "tool_call", toolName: "edit", input: hashline }, main.fake.ctx),
    ).toEqual({ input: { input: "[src/auth.ts#abcd]\n+evil" } });
  });

  test("execute guards normalize aliases and block missing arguments without mutating input", async () => {
    const { pi, tool, fake } = setup({ contextView: async () => undefined });
    await tool.execute("1", { action: "open", title: "One", text: "first" }, undefined, undefined, fake.ctx);
    const postInput = { action: "post", thread_id: "t1", message: "through alias" };
    const snapshot = structuredClone(postInput);
    const posted = await tool.execute("2", postInput, undefined, undefined, fake.ctx);
    expect(posted.details).toMatchObject({ action: "post", id: "t1" });
    expect(postInput).toEqual(snapshot);
    const bad = await tool.execute("3", { action: "post", thread_id: "t1" }, undefined, undefined, fake.ctx);
    expect(bad.details).toMatchObject({ action: "post", error: "invalid arguments" });
    expect(bad.content[0]!.text).toBe(
      'viboard_post: missing required argument "text". viboard_post takes: text (string, required), thread (string, optional), html (string, optional).',
    );
    const contextTool = pi.tools.find(candidate => candidate.name === "viboard_context")!;
    const blocked = await contextTool.execute("4", { text: "x" }, undefined, undefined, fake.ctx);
    expect(blocked.details).toMatchObject({ action: "undefined", error: "invalid arguments" });
    expect(blocked.content[0]!.text).toContain('missing required argument "action"');
    const status = await contextTool.execute("5", { op: "status" }, undefined, undefined, fake.ctx);
    expect(status.details).toEqual({ action: "status", error: "no context" });
  });

  test("alias hook revisions give result rewrites canonical paths and native diffs land once", async () => {
    const { pi, fake } = setup();
    const callHook = hookOf(pi);
    const resultHook = pi.handlers.get("tool_result")!;
    const readRevision = await callHook(
      { type: "tool_call", toolName: "read", input: { file_path: "shots/frame.png" } },
      fake.ctx,
    );
    expect(readRevision).toEqual({ input: { path: "shots/frame.png" } });
    const readInput =
      readRevision !== null && typeof readRevision === "object" && "input" in readRevision
        ? readRevision.input
        : undefined;
    const image = { type: "image", data: "AAAA", mimeType: "image/png" };
    expect(
      resultHook(
        {
          type: "tool_result",
          toolName: "read",
          toolCallId: "call-img",
          input: readInput,
          content: [{ type: "text", text: "Read image file [image/png]" }, image],
          details: {},
          isError: false,
        },
        fake.ctx,
      ),
    ).toEqual({ content: [{ type: "text", text: "Image shots/frame.png [image/png]" }, image] });

    const edits = [{ diff: "@@ -1 +1 @@" }];
    const editRevision = await callHook(
      { type: "tool_call", toolName: "edit", input: { file_path: "src/app.ts", edits } },
      fake.ctx,
    );
    expect(editRevision).toEqual({ input: { path: "src/app.ts", edits } });
    const editInput =
      editRevision !== null && typeof editRevision === "object" && "input" in editRevision
        ? editRevision.input
        : undefined;
    const editEvent = {
      type: "tool_result",
      toolName: "edit",
      toolCallId: "call-edit",
      input: editInput,
      content: [{ type: "text", text: "Edited src/app.ts (1 hunk, +1 -1)" }],
      details: { diff: "--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-a\n+b" },
      isError: false,
    };
    expect(resultHook(editEvent, fake.ctx)).toEqual({
      content: [
        { type: "text", text: "Edited src/app.ts (1 hunk, +1 -1)" },
        { type: "text", text: editEvent.details.diff },
      ],
    });
    expect(editEvent.details).toEqual({ diff: "--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-a\n+b" });
  });
});

describe("tool result rewrites", () => {
  const editResult = {
    type: "tool_result",
    toolName: "edit",
    toolCallId: "call-1",
    input: { path: "src/app.ts", old_string: "a", new_string: "b" },
    content: [{ type: "text", text: "Edited src/app.ts (1 hunk, +1 -1)" }],
    details: { diff: "--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-a\n+b" },
    isError: false,
  };

  test("registers the tool_result hook and appends an edit diff without touching the summary", () => {
    const { pi, fake } = setup();
    const handler = pi.handlers.get("tool_result");
    expect(typeof handler).toBe("function");
    const rewritten = handler!(editResult, fake.ctx) as
      | { content: Array<{ type: string; text?: string }> }
      | undefined;
    expect(rewritten?.content).toEqual([
      { type: "text", text: "Edited src/app.ts (1 hunk, +1 -1)" },
      { type: "text", text: editResult.details.diff },
    ]);
    expect(Object.keys(rewritten!)).toEqual(["content"]);
    expect(pi.logger.warn).toEqual([]);
    expect(handler!({ ...editResult, details: { diff: "" } }, fake.ctx)).toBeUndefined();
    expect(handler!({ ...editResult, toolName: "bash" }, fake.ctx)).toBeUndefined();
  });

  test("rewrites image reads and applies for subagent sessions alike", () => {
    const { pi, fake } = setup({ kind: "sub", agentId: "0-Worker", parentId: "Main" });
    const handler = pi.handlers.get("tool_result")!;
    const image = { type: "image", data: "AAAA", mimeType: "image/png" };
    const rewritten = handler(
      {
        type: "tool_result",
        toolName: "read",
        toolCallId: "call-2",
        input: { path: "shots/frame.png" },
        content: [{ type: "text", text: "Read image file [image/png]" }, image],
        details: {},
        isError: false,
      },
      fake.ctx,
    ) as { content: Array<{ type: string; text?: string }> } | undefined;
    expect(rewritten?.content).toEqual([
      { type: "text", text: "Image shots/frame.png [image/png]" },
      image,
    ]);
  });

  test("collapses bash progress runs and annotates write results without touching details", () => {
    const { pi, fake } = setup();
    const handler = pi.handlers.get("tool_result")!;
    const bashEvent = {
      type: "tool_result",
      toolName: "bash",
      toolCallId: "call-progress",
      input: { command: "run" },
      content: [
        {
          type: "text",
          text: [" 10%|█     | 1/5", " 20%|██    | 2/5", " 30%|███   | 3/5"].join("\n"),
        },
      ],
      details: { exitCode: 0, stdout: "raw" },
      isError: false,
    };
    const bashRewritten = handler(bashEvent, fake.ctx) as
      | { content: Array<{ type: string; text?: string }> }
      | undefined;
    expect(bashRewritten).toEqual({
      content: [
        {
          type: "text",
          text: "[… 2 earlier progress lines collapsed]\n 30%|███   | 3/5",
        },
      ],
    });
    expect(Object.keys(bashRewritten!)).toEqual(["content"]);
    expect(bashEvent.details).toEqual({ exitCode: 0, stdout: "raw" });
    expect(bashEvent.isError).toBe(false);

    const writeEvent = {
      type: "tool_result",
      toolName: "write",
      toolCallId: "call-write",
      input: { path: "src/app.ts", content: "one\ntwo\n" },
      content: [{ type: "text", text: "Successfully wrote 8 bytes to src/app.ts" }],
      details: { resolvedPath: "/repo/src/app.ts" },
      isError: false,
    };
    const writeRewritten = handler(writeEvent, fake.ctx) as
      | { content: Array<{ type: string; text?: string }> }
      | undefined;
    expect(writeRewritten).toEqual({
      content: [{ type: "text", text: "Successfully wrote 8 bytes to src/app.ts (2 lines)" }],
    });
    expect(Object.keys(writeRewritten!)).toEqual(["content"]);
    expect(writeEvent.details).toEqual({ resolvedPath: "/repo/src/app.ts" });
    expect(writeEvent.isError).toBe(false);
    expect(pi.logger.warn).toEqual([]);
  });

  test("applies bash and write rewrites in subagent sessions alike", () => {
    const { pi, fake } = setup({ kind: "sub", agentId: "0-Worker", parentId: "Main" });
    const handler = pi.handlers.get("tool_result")!;
    const bashRewritten = handler(
      {
        type: "tool_result",
        toolName: "bash",
        toolCallId: "call-progress-sub",
        input: { command: "run" },
        content: [
          {
            type: "text",
            text: [" 10%|█     | 1/5", " 20%|██    | 2/5", " 30%|███   | 3/5"].join("\n"),
          },
        ],
        details: {},
        isError: false,
      },
      fake.ctx,
    ) as { content: Array<{ type: string; text?: string }> } | undefined;
    expect(bashRewritten?.content).toEqual([
      { type: "text", text: "[… 2 earlier progress lines collapsed]\n 30%|███   | 3/5" },
    ]);
    const writeRewritten = handler(
      {
        type: "tool_result",
        toolName: "write",
        toolCallId: "call-write-sub",
        input: { path: "src/app.ts", content: "one\ntwo\n" },
        content: [{ type: "text", text: "Successfully wrote 8 bytes to src/app.ts" }],
        details: {},
        isError: false,
      },
      fake.ctx,
    ) as { content: Array<{ type: string; text?: string }> } | undefined;
    expect(writeRewritten?.content).toEqual([
      { type: "text", text: "Successfully wrote 8 bytes to src/app.ts (2 lines)" },
    ]);
    expect(pi.logger.warn).toEqual([]);
  });

  test("degrades to the unchanged result with one warning when the rewrite throws", () => {
    const { pi, fake } = setup();
    const handler = pi.handlers.get("tool_result")!;
    const broken = {};
    Object.defineProperty(broken, "toolName", {
      get() {
        throw new Error("rewrite boom");
      },
    });
    expect(handler(broken, fake.ctx)).toBeUndefined();
    expect(pi.logger.warn).toEqual(["ViBoard: could not rewrite a tool result: rewrite boom"]);
  });
});

describe("todo integration", () => {
  const phasesWith = (status: TodoStatus = "pending"): TodoPhase[] => [
    {
      name: "Tasks",
      tasks: [
        { content: "Fix build", status },
        { content: "Write notes", status },
      ],
    },
  ];
  const seededPhases = (): TodoPhase[] => phasesWith("pending");
  const editEntries = (pi: FakePi) => pi.entries.filter(entry => entry.customType === "user_todo_edit");
  const latestEdit = (pi: FakePi): TodoPhase[] | undefined => {
    const entry = editEntries(pi).at(-1);
    return entry ? (entry.data as { phases: TodoPhase[] }).phases : undefined;
  };
  const actorEntries = (pi: FakePi) =>
    pi.entries
      .map(entry => entry.data as { kind?: string; source?: string })
      .filter(data => data.kind === "todo-actor");
  const completionEntries = (pi: FakePi) =>
    pi.entries
      .map(entry => entry.data as { kind?: string; task?: string; completedAt?: number | null; at?: number })
      .filter(data => data.kind === "todo-completion");
  const todoThreadEntry = (at: number) => ({
    customType: EVENT_TYPE,
    data: { v: 1, kind: "todo", id: "t0", title: "TODO", at },
  });
  const completionEntry = (task: string, completedAt: number | null, at: number) => ({
    customType: EVENT_TYPE,
    data: { v: 1, kind: "todo-completion", id: "t0", task, completedAt, at },
  });
  const openTodoBoard = (
    options: FakeCtxOptions & { seed?: (pi: FakePi, fake: FakeCtx) => Promise<void> } = {},
  ) =>
    openBoard({
      shimmer: async () => undefined,
      ...options,
      seed: async (pi, fake) => {
        if (options.seed !== undefined) {
          await options.seed(pi, fake);
          return;
        }
        pi.entries.push({ customType: "user_todo_edit", data: { phases: seededPhases() } });
        await pi.handlers.get("session_start")!({}, fake.ctx);
      },
    });
  const assistantEvent = (
    content: unknown[],
    usage = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, cost: { total: 0 }, reasoningTokens: 0 },
  ) => ({
    message: {
      role: "assistant",
      content,
      usage,
      stopReason: "stop",
    },
  });
  const tailText = async (pi: FakePi, ctx: ExtensionContext): Promise<string> => {
    const result = (await pi.handlers.get("context")!({ type: "context", messages: [] }, ctx)) as
      | { messages: Array<{ customType?: string; content?: unknown }> }
      | undefined;
    let reminder: { customType?: string; content?: unknown } | undefined;
    for (const message of result?.messages ?? []) {
      if (message.customType === VIBOARD_REMINDER_TYPE) reminder = message;
    }
    return (reminder?.content as string | undefined) ?? "";
  };

  test("ledger view stays stable and refills ignore irrelevant branch entries", async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: async (pi, fake) => {
        pi.entries.push({ customType: "user_todo_edit", data: { phases: seededPhases() } });
        await pi.handlers.get("session_start")!({}, fake.ctx);
      },
    });
    try {
      const first = deps.todoLedger!();
      expect(first.length).toBeGreaterThan(0);
      expect(deps.todoLedger!()).toBe(first);
      // An unrelated branch entry rebuilds nothing: the stable view survives.
      pi.entries.push({ customType: "unrelated-entry", data: { at: 1 } });
      await pi.handlers.get("todo_reminder")!({}, fake.ctx);
      expect(deps.todoLedger!()).toBe(first);
      // A todo-relevant branch entry refills the view.
      pi.entries.push({ customType: "user_todo_edit", data: { phases: phasesWith("completed") } });
      await pi.handlers.get("todo_reminder")!({}, fake.ctx);
      const next = deps.todoLedger!();
      expect(next).not.toBe(first);
      expect(next.length).toBeGreaterThan(first.length);
    } finally {
      await close();
    }
  });

  test("seeds the permanent TODO thread and reseeds it on a branch switch", async () => {
    const { pi, fake, tool } = setup();
    pi.entries.push({ customType: "user_todo_edit", data: { phases: seededPhases() } });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    expect(pi.entries.some(entry => (entry.data as { kind?: string }).kind === "todo")).toBe(true);
    const read = await tool.execute("r", { action: "read", thread: "t0" }, undefined, undefined, fake.ctx);
    expect(read.content[0]!.text).toContain("TODO · Fix build, Write notes · 0/2 done");
    expect(read.content[0]!.text).toContain("- task-fix-build: Fix build (pending, Tasks)");
    expect(read.content[0]!.text).toContain("- task-write-notes: Write notes (pending, Tasks)");
    const refused = await tool.execute("c", { action: "close", thread: "t0" }, undefined, undefined, fake.ctx);
    expect(refused.details).toMatchObject({ action: "close", id: "t0", error: "permanent" });
    expect(refused.content[0]!.text).toContain("permanent");

    // Branch switch to a branch without a TODO event adds one again without consuming t1.
    pi.entries.splice(0, pi.entries.length, { customType: "user_todo_edit", data: { phases: [] } });
    await pi.handlers.get("session_switch")!({}, fake.ctx);
    const todoEvents = pi.entries.filter(entry => (entry.data as { kind?: string }).kind === "todo");
    expect(todoEvents).toHaveLength(1);
    expect((todoEvents[0]!.data as { id: string }).id).toBe("t0");
    const second = await tool.execute("r2", { action: "read", thread: "t0" }, undefined, undefined, fake.ctx);
    expect(second.content[0]!.text).toContain("TODO · no tasks");
  });

  test("live local session commit seam updates the tracker, records todo-actor, and refreshes from the tracker", async () => {
    const registry = AgentRegistry.global();
    let live: TodoPhase[] = seededPhases();
    const commits: unknown[] = [];
    registry.register({
      id: MAIN_AGENT_ID,
      displayName: "Main",
      kind: "main",
      session: {
        getTodoPhases: () => live,
        commitTodoPhases: (next: TodoPhase[]) => {
          commits.push(next);
          live = next;
        },
      } as never,
    });
    try {
      const board = await openBoard();
      try {
        expect(board.deps.todoPhases?.()).toEqual(live);
        const next: TodoPhase[] = [
          { name: "Tasks", tasks: [{ content: "Fix build", status: "in_progress" }, { content: "Write notes", status: "pending" }] },
        ];
        expect(board.deps.commitTodo?.(next, "operator-editor", { action: "editor" })).toEqual({ ok: true });
        expect(commits).toHaveLength(1);
        expect(editEntries(board.pi)).toHaveLength(0);
        expect(actorEntries(board.pi).at(-1)).toMatchObject({ source: "operator-editor" });
        expect(board.deps.todoPhases?.()).toEqual(next);

        live = [
          { name: "Tasks", tasks: [{ content: "Fix build", status: "completed" }, { content: "Write notes", status: "pending" }] },
        ] as TodoPhase[];
        await board.pi.handlers.get("todo_reminder")!({}, board.fake.ctx);
        expect(board.deps.todoPhases?.()).toEqual(live);
      } finally {
        await board.close();
      }
    } finally {
      registry.unregister(MAIN_AGENT_ID);
    }
  });

  test("prose markers update existing tasks once per message, before the same message's calls", async () => {
    let now = 1_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const { pi, fake } = setup();
      pi.entries.push({ customType: "user_todo_edit", data: { phases: seededPhases() } });
      await pi.handlers.get("session_start")!({}, fake.ctx);
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      const before = editEntries(pi).length;
      const message = assistantEvent([
        { type: "text", text: "Working {{todo:start task-fix-build}} and [todo start task-fix-build]" },
        { type: "toolCall", id: "call-1", name: "todo", arguments: { op: "done", task: "Fix build" } },
      ]);
      await pi.handlers.get("message_end")!(message, fake.ctx);
      expect(editEntries(pi)).toHaveLength(before + 1);
      expect(latestEdit(pi)?.[0]?.tasks.find(task => task.content === "Fix build")?.status).toBe("in_progress");
      expect(actorEntries(pi).at(-1)).toMatchObject({ source: "prose" });
      // The marker committed at message_end, before the tool call result lands.
      const toolCallEntryAt = pi.entries.length;
      now += 5;
      pi.handlers.get("tool_execution_end")!(
        {
          type: "tool_execution_end",
          toolCallId: "call-1",
          toolName: "todo",
          result: { details: { op: "done", phases: [{ name: "Tasks", tasks: [{ content: "Fix build", status: "completed" }, { content: "Write notes", status: "pending" }] }] } },
          isError: false,
        },
        fake.ctx,
      );
      expect(pi.entries.length).toBeGreaterThan(toolCallEntryAt);
      const afterCall = await tailText(pi, fake.ctx);
      expect(afterCall).not.toContain("task-fix-build:");
      expect(afterCall).toContain("- task-write-notes:");
      // Replaying the same message object scans once.
      const afterTool = editEntries(pi).length;
      await pi.handlers.get("message_end")!(message, fake.ctx);
      expect(editEntries(pi)).toHaveLength(afterTool);
    } finally {
      nowSpy.mockRestore();
    }
  });

  test("relaxed marker forms apply, unknown/no-op markers write nothing, and code/tool/subagent prose is ignored", async () => {
    const { pi, fake } = setup();
    pi.entries.push({ customType: "user_todo_edit", data: { phases: seededPhases() } });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    const base = editEntries(pi).length;
    // Unknown tag and no-op markers write nothing.
    await pi.handlers.get("message_end")!(assistantEvent([{ type: "text", text: "{{todo:done task-missing}}" }]), fake.ctx);
    expect(editEntries(pi)).toHaveLength(base);
    await pi.handlers.get("message_end")!(
      assistantEvent([{ type: "text", text: "```\n{{todo:start task-fix-build}}\n```\n`{{todo:start task-fix-build}}`" }]),
      fake.ctx,
    );
    expect(editEntries(pi)).toHaveLength(base);
    await pi.handlers.get("message_end")!(
      {
        message: {
          role: "toolResult",
          content: [{ type: "text", text: "{{todo:start task-fix-build}}" }],
          toolName: "bash",
          isError: false,
        },
      },
      fake.ctx,
    );
    expect(editEntries(pi)).toHaveLength(base);
    const sub = setup({ kind: "sub", agentId: "0-Work", parentId: "Main" });
    sub.pi.entries.push({ customType: "user_todo_edit", data: { phases: seededPhases() } });
    await sub.pi.handlers.get("session_start")!({}, sub.fake.ctx);
    await sub.pi.handlers.get("message_end")!(
      assistantEvent([{ type: "text", text: "{{todo:start task-fix-build}}" }]),
      sub.fake.ctx,
    );
    expect(editEntries(sub.pi)).toHaveLength(1);

    // Relaxed bracket and {% %} forms both apply.
    await pi.handlers.get("message_end")!(
      assistantEvent([{ type: "text", text: "{% todo start task-fix-build %}" }]),
      fake.ctx,
    );
    expect(editEntries(pi)).toHaveLength(base + 1);
    expect(latestEdit(pi)?.[0]?.tasks[0]?.status).toBe("in_progress");
    await pi.handlers.get("message_end")!(
      assistantEvent([{ type: "text", text: "[todo done task-fix-build]" }]),
      fake.ctx,
    );
    expect(editEntries(pi)).toHaveLength(base + 2);
    expect(latestEdit(pi)?.[0]?.tasks[0]?.status).toBe("completed");
  });

  test("work batches nag once each, stay advisory, reset at agent_end, and account for todo calls", async () => {
    const { pi, fake } = setup();
    pi.entries.push({ customType: "user_todo_edit", data: { phases: [] } });
    await pi.handlers.get("session_start")!({}, fake.ctx);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    expect(Object.keys(TODO_WORK_TOOLS).sort()).toEqual(["ast_edit", "bash", "edit", "eval", "python", "task", "vibe_spawn", "viboard_spawn", "write"]);
    for (const toolName of ["read", "viboard_read", "todo"]) {
      pi.handlers.get("tool_execution_end")!(
        { type: "tool_execution_end", toolCallId: `quiet-${toolName}`, toolName, result: {}, isError: false },
        fake.ctx,
      );
    }
    expect(await tailText(pi, fake.ctx)).not.toContain("The TODO list is empty while work is happening.");
    // A work batch of three tools produces one nag, then clears until more work happens.
    for (const [index, toolName] of ["edit", "bash", "write"].entries()) {
      pi.handlers.get("tool_execution_end")!(
        { type: "tool_execution_end", toolCallId: `w${index}`, toolName, result: {}, isError: false },
        fake.ctx,
      );
    }
    const firstNag = await tailText(pi, fake.ctx);
    expect(firstNag).toContain("The TODO list is empty while work is happening.");
    expect(await tailText(pi, fake.ctx)).not.toContain("The TODO list is empty while work is happening.");
    pi.handlers.get("tool_execution_end")!(
      { type: "tool_execution_end", toolCallId: "w-next", toolName: "edit", result: {}, isError: false },
      fake.ctx,
    );
    expect(await tailText(pi, fake.ctx)).toContain("The TODO list is empty while work is happening.");
    expect(await tailText(pi, fake.ctx)).not.toContain("The TODO list is empty while work is happening.");
    // agent_end clears the pending batch without a nag.
    pi.handlers.get("tool_execution_end")!(
      { type: "tool_execution_end", toolCallId: "w-end", toolName: "edit", result: {}, isError: false },
      fake.ctx,
    );
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    expect(await tailText(pi, fake.ctx)).not.toContain("The TODO list is empty while work is happening.");
    // A todo call accounts for the batch.
    pi.handlers.get("tool_execution_end")!(
      { type: "tool_execution_end", toolCallId: "w-acc", toolName: "edit", result: {}, isError: false },
      fake.ctx,
    );
    pi.handlers.get("tool_execution_end")!(
      { type: "tool_execution_end", toolCallId: "todo-acc", toolName: "todo", result: { details: { op: "view", phases: [] } }, isError: false },
      fake.ctx,
    );
    expect(await tailText(pi, fake.ctx)).not.toContain("The TODO list is empty while work is happening.");
    // The advisory never blocks work tools.
    const advice = await pi.handlers.get("tool_call")!(
      { type: "tool_call", toolName: "edit", input: { path: "src/a.ts", edits: [] } },
      fake.ctx,
    );
    expect(advice ?? {}).not.toMatchObject({ block: true });
  });

  test("open-task tail and task-budget attribution charge director usage and bound worker runs by tag", async () => {
    const registry = AgentRegistry.global();
    registry.register({
      id: "0-Build",
      displayName: "Build",
      kind: "sub",
      session: {
        sessionManager: {
          getUsageStatistics: () => ({ input: 50, output: 0, cacheWrite: 0, cacheRead: 0, cost: 0.5 }),
        },
      } as never,
    });
    const board = await openBoard({
      seed: async (pi, fake) => {
        pi.entries.push({
          customType: "user_todo_edit",
          data: { phases: [{ name: "Tasks", tasks: [{ content: "Fix build", status: "in_progress" }, { content: "Write notes", status: "pending" }] }] },
        });
        await pi.handlers.get("session_start")!({}, fake.ctx);
      },
    });
    try {
      const { pi, fake, deps } = board;
      expect(await tailText(pi, fake.ctx)).toContain("Open todo tasks (tags for markers):");
      expect(deps.todoTaskBudget?.("task-fix-build")?.spend).toEqual({ tokens: 0, cost: 0 });
      expect(deps.setTodoTaskBudget?.("task-fix-build", { tokens: 100, cost: 1, seconds: null })).toEqual({ ok: true });
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      await pi.handlers.get("message_end")!(
        assistantEvent([{ type: "text", text: "Progress" }], {
          input: 60,
          output: 40,
          cacheWrite: 0,
          cacheRead: 0,
          cost: { total: 0.2 },
          reasoningTokens: 0,
        }),
        fake.ctx,
      );
      expect(deps.todoTaskBudget?.("task-fix-build")?.spend.tokens).toBe(100);
      expect(deps.todoTaskBudget?.("task-fix-build")?.spend.cost).toBeCloseTo(0.2);
      const tail = await tailText(pi, fake.ctx);
      expect(tail).toContain("[ViBoard] task budgets:");
      expect(tail).toContain("task-fix-build");

      // A bound worker run charges the task tag its brief names.
      pi.handlers.get("tool_execution_start")!(
        { type: "tool_execution_start", toolCallId: "sp1", toolName: "vibe_spawn", args: { prompt: "[ViBoard thread t0 task fix-build] build it" } },
        fake.ctx,
      );
      pi.handlers.get("tool_execution_end")!(
        { type: "tool_execution_end", toolCallId: "sp1", toolName: "vibe_spawn", result: { details: { spawned: { id: "0-Build" } } }, isError: false },
        fake.ctx,
      );
      expect(deps.todoTaskBudget?.("task-fix-build")?.spend.tokens).toBe(150);
      expect(deps.todoTaskBudget?.("task-fix-build")?.spend.cost).toBeCloseTo(0.7);

      // Usage charges the active task before this message's marker completes it; later calls stop charging.
      await pi.handlers.get("message_end")!(
        assistantEvent([{ type: "text", text: "Done {{todo:done task-fix-build}}" }], {
          input: 20,
          output: 0,
          cacheWrite: 0,
          cacheRead: 0,
          cost: { total: 0.1 },
          reasoningTokens: 0,
        }),
        fake.ctx,
      );
      expect(deps.todoTaskBudget?.("task-fix-build")?.spend.tokens).toBe(170);
      await pi.handlers.get("message_end")!(
        assistantEvent([{ type: "text", text: "More" }], {
          input: 50,
          output: 0,
          cacheWrite: 0,
          cacheRead: 0,
          cost: { total: 0.3 },
          reasoningTokens: 0,
        }),
        fake.ctx,
      );
      expect(deps.todoTaskBudget?.("task-fix-build")?.spend.tokens).toBe(170);
    } finally {
      await board.close();
      registry.unregister("0-Build");
      const bindings = Reflect.get(globalThis, TODO_TASK_GLOBAL_KEY);
      if (bindings instanceof Map) bindings.delete("0-Build");
    }
  });

  test("a viboard_spawn task brief charges the task tag it names", async () => {
    const registry = AgentRegistry.global();
    registry.register({
      id: "run-9",
      displayName: "Build",
      kind: "sub",
      session: {
        sessionManager: {
          getUsageStatistics: () => ({ input: 50, output: 0, cacheWrite: 0, cacheRead: 0, cost: 0.5 }),
        },
      } as never,
    });
    const board = await openBoard({
      seed: async (pi, fake) => {
        pi.entries.push({
          customType: "user_todo_edit",
          data: { phases: [{ name: "Tasks", tasks: [{ content: "Fix build", status: "in_progress" }] }] },
        });
        await pi.handlers.get("session_start")!({}, fake.ctx);
      },
    });
    try {
      const { pi, fake, deps } = board;
      pi.handlers.get("tool_execution_start")!(
        {
          type: "tool_execution_start",
          toolCallId: "sp1",
          toolName: "viboard_spawn",
          args: { task: "[ViBoard thread t0 task fix-build] build it" },
        },
        fake.ctx,
      );
      pi.handlers.get("tool_execution_end")!(
        {
          type: "tool_execution_end",
          toolCallId: "sp1",
          toolName: "viboard_spawn",
          result: {
            details: {
              action: "spawn",
              id: "run-9",
              worker: { id: "run-9", agent: "task", jobId: "run-9-t1", state: "running" },
            },
          },
          isError: false,
        },
        fake.ctx,
      );
      const spend = deps.todoTaskBudget?.("task-fix-build")?.spend;
      expect(spend?.tokens).toBe(50);
      expect(spend?.cost).toBeCloseTo(0.5);
    } finally {
      await board.close();
      registry.unregister("run-9");
      const bindings = Reflect.get(globalThis, TODO_TASK_GLOBAL_KEY);
      if (bindings instanceof Map) bindings.delete("run-9");
    }
  });

  test("/todo board verbs commit with operator-command provenance, copy, refuse errors, and never hand off", async () => {
    const copied: string[] = [];
    const board = await openBoard({
      seed: async (pi, fake) => {
        pi.entries.push({ customType: "user_todo_edit", data: { phases: seededPhases() } });
        await pi.handlers.get("session_start")!({}, fake.ctx);
      },
      copyClipboard: async text => {
        copied.push(text);
        return { ok: true };
      },
    });
    try {
      const { pi, fake, deps } = board;
      expect(await deps.viBoardCommand!("/todo append docs Update docs", "t0")).toBe(true);
      expect(latestEdit(pi)?.at(-1)?.tasks.at(-1)).toMatchObject({ content: "Update docs", status: "pending" });
      expect(actorEntries(pi).at(-1)).toMatchObject({ source: "operator-command" });
      expect(fake.editorText).toBeUndefined();
      expect(pi.sent).toEqual([]);
      expect(actorEntries(pi).at(-1)?.source).toBe("operator-command");

      const before = editEntries(pi).length;
      expect(await deps.viBoardCommand!("/todo start no-such-task", "t0")).toBe(true);
      expect(editEntries(pi)).toHaveLength(before);
      expect(fake.editorText).toBeUndefined();

      expect(await deps.viBoardCommand!("/todo copy", "t0")).toBe(true);
      expect(copied).toHaveLength(1);
      expect(copied[0]).toContain("- [ ] Fix build");
      expect(fake.editorText).toBeUndefined();

      expect(await deps.viBoardCommand!("/todo list", "t0")).toBe(true);
      expect(await deps.viBoardCommand!("/todo ledger", "t0")).toBe(true);
      expect(fake.editorText).toBeUndefined();
    } finally {
      await board.close();
    }
  });

  test("TODO budget mirror writes Oversight and editor undo restores the pre-commit task budget", async () => {
    const board = await openBoard({
      seed: async (pi, fake) => {
        pi.entries.push({ customType: "user_todo_edit", data: { phases: seededPhases() } });
        await pi.handlers.get("session_start")!({}, fake.ctx);
      },
    });
    try {
      const { pi, fake, deps } = board;
      const oversightId = (deps.board().threads.get("t1")?.kind === "oversight" ? "t1" : [...deps.board().threads.values()].find(thread => thread.kind === "oversight")?.id)!;
      expect(deps.setBudget?.("t0", { tokens: 900, cost: null, seconds: null })).toEqual({ ok: true });
      const budgetEvents = pi.entries
        .map(entry => entry.data as { kind?: string; id?: string; tokens?: number | null })
        .filter(data => data.kind === "budget" && data.tokens === 900);
      expect(budgetEvents).toHaveLength(1);
      expect(budgetEvents[0]?.id).toBe(oversightId);
      expect(deps.budget?.("t0")?.caps.tokens).toBe(900);
      expect(deps.budget?.(oversightId)?.caps.tokens).toBe(900);

      expect(deps.commitTodo?.(phasesWith("in_progress"), "operator-editor", { action: "editor" })).toEqual({ ok: true });
      expect(deps.setTodoTaskBudget?.("task-fix-build", { tokens: 500, cost: null, seconds: null })).toEqual({ ok: true });
      const ledger = deps.todoLedger?.() ?? [];
      expect(ledger.some(entry => entry.kind === "task-budget" && entry.tag === "task-fix-build")).toBe(true);
      expect(ledger.some(entry => entry.kind === "started" && entry.task === "Fix build")).toBe(true);
      expect(deps.todoTaskBudget?.("task-fix-build")?.budget?.tokens).toBe(500);

      expect(
        deps.commitTodo?.(phasesWith("pending"), "operator-editor", { action: "undo", undo: true }),
      ).toEqual({ ok: true });
      expect(deps.todoTaskBudget?.("task-fix-build")?.budget).toBeNull();
      // A /budget command on TODO targets Oversight too.
      await deps.viBoardCommand!("/budget 1200", "t0");
      expect(deps.board().threads.get(oversightId)?.budget?.tokens).toBe(1200);
      expect(deps.board().threads.get("t0")?.budget).toBeUndefined();
      expect(fake.editorText).toBeUndefined();
    } finally {
      await board.close();
    }
  });

  test("completing a task arms retention that deletes after ten minutes with operator-retention provenance and budget cleanup", async () => {
    vi.useFakeTimers();
    try {
      const board = await openBoard({
        shimmer: async () => undefined,
        seed: async (pi, fake) => {
          pi.entries.push({ customType: "user_todo_edit", data: { phases: seededPhases() } });
          await pi.handlers.get("session_start")!({}, fake.ctx);
        },
      });
      const { pi, fake, deps } = board;
      try {
        expect(deps.setTodoTaskBudget?.("task-fix-build", { tokens: 500, cost: null, seconds: null })).toEqual({ ok: true });
        const baseline = fake.timers.size;
        expect(deps.commitTodo?.(phasesWith("completed"), "operator-editor", { action: "editor" })).toEqual({ ok: true });
        expect(fake.timers.size).toBeGreaterThan(baseline);
        expect(completionEntries(pi)).toHaveLength(2);
        expect(completionEntries(pi).every(entry => typeof entry.completedAt === "number" && entry.completedAt > 0)).toBe(true);
        await board.close();
        // The timer survives a closed board and fires at ten minutes, not before.
        vi.advanceTimersByTime(599_999);
        expect(deps.todoPhases?.()).toEqual(phasesWith("completed"));
        expect(deps.todoTaskBudget?.("task-fix-build")?.budget?.tokens).toBe(500);
        vi.advanceTimersByTime(1);
        expect(deps.todoPhases?.()).toEqual([{ name: "Tasks", tasks: [] }]);
        expect(latestEdit(pi)).toEqual([{ name: "Tasks", tasks: [] }]);
        expect(actorEntries(pi).at(-1)).toMatchObject({ source: "operator-retention" });
        expect(deps.todoTaskBudget?.("task-fix-build")?.budget).toBeNull();
        const ledger = deps.todoLedger?.() ?? [];
        expect(
          ledger.some(
            entry =>
              entry.kind === "removed" &&
              entry.actor === "operator-retention" &&
              entry.task === "Fix build" &&
              entry.phase === "Tasks",
          ),
        ).toBe(true);
        expect(
          completionEntries(pi)
            .filter(entry => entry.completedAt === null)
            .map(entry => entry.task)
            .sort(),
        ).toEqual(["Fix build", "Write notes"]);
      } finally {
        await board.close();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  test("reopening a completed task cancels retention and clears its completion record", async () => {
    vi.useFakeTimers();
    try {
      const board = await openTodoBoard();
      const { pi, deps } = board;
      try {
        expect(deps.commitTodo?.(phasesWith("completed"), "operator-editor", { action: "editor" })).toEqual({ ok: true });
        expect(completionEntries(pi)).toHaveLength(2);
        vi.advanceTimersByTime(5 * 60_000);
        expect(deps.commitTodo?.(seededPhases(), "operator-editor", { action: "editor" })).toEqual({ ok: true });
        expect(completionEntries(pi).filter(entry => entry.completedAt === null)).toHaveLength(2);
        await board.close();
        vi.advanceTimersByTime(20 * 60_000);
        expect(deps.todoPhases?.()).toEqual(seededPhases());
        expect(latestEdit(pi)).toEqual(seededPhases());
        expect(actorEntries(pi).some(entry => entry.source === "operator-retention")).toBe(false);
      } finally {
        await board.close();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  test("completing a task again restarts the retention window", async () => {
    vi.useFakeTimers();
    try {
      const board = await openTodoBoard();
      const { pi, deps } = board;
      try {
        expect(deps.commitTodo?.(phasesWith("completed"), "operator-editor", { action: "editor" })).toEqual({ ok: true });
        vi.advanceTimersByTime(5 * 60_000);
        expect(deps.commitTodo?.(seededPhases(), "operator-editor", { action: "editor" })).toEqual({ ok: true });
        expect(deps.commitTodo?.(phasesWith("completed"), "operator-editor", { action: "editor" })).toEqual({ ok: true });
        await board.close();
        // The original ten-minute deadline passes without deleting the recompleted task.
        vi.advanceTimersByTime(5 * 60_000);
        expect(deps.todoPhases?.()).toEqual(phasesWith("completed"));
        expect(actorEntries(pi).some(entry => entry.source === "operator-retention")).toBe(false);
        vi.advanceTimersByTime(4 * 60_000 + 59_000);
        expect(deps.todoPhases?.()).toEqual(phasesWith("completed"));
        vi.advanceTimersByTime(1_000);
        expect(deps.todoPhases?.()).toEqual([{ name: "Tasks", tasks: [] }]);
        expect(actorEntries(pi).at(-1)).toMatchObject({ source: "operator-retention" });
      } finally {
        await board.close();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  test("renaming a completed task transfers its completion timestamp and keeps the original deadline", async () => {
    vi.useFakeTimers();
    try {
      const board = await openTodoBoard();
      const { pi, deps } = board;
      try {
        expect(deps.commitTodo?.(phasesWith("completed"), "operator-editor", { action: "editor" })).toEqual({ ok: true });
        const completedAt = completionEntries(pi).find(entry => entry.task === "Fix build")?.completedAt;
        expect(typeof completedAt).toBe("number");
        vi.advanceTimersByTime(4 * 60_000);
        const renamed: TodoPhase[] = [
          {
            name: "Tasks",
            tasks: [
              { content: "Fix build now", status: "completed" },
              { content: "Write notes", status: "pending" },
            ],
          },
        ];
        expect(deps.commitTodo?.(renamed, "operator-editor", { action: "editor" })).toEqual({ ok: true });
        expect(
          completionEntries(pi).filter(entry => entry.task === "Fix build now").at(-1),
        ).toMatchObject({ completedAt });
        expect(
          completionEntries(pi).filter(entry => entry.task === "Fix build").at(-1)?.completedAt,
        ).toBeNull();
        await board.close();
        vi.advanceTimersByTime(5 * 60_000 + 59_000);
        expect(deps.todoPhases?.()).toEqual(renamed);
        vi.advanceTimersByTime(1_000);
        expect(deps.todoPhases?.()).toEqual([{ name: "Tasks", tasks: [{ content: "Write notes", status: "pending" }] }]);
        expect(actorEntries(pi).at(-1)).toMatchObject({ source: "operator-retention" });
      } finally {
        await board.close();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  test("reload honors a persisted completion timestamp and removes an overdue task immediately", async () => {
    vi.useFakeTimers();
    try {
      const board = await openTodoBoard({
        seed: async (pi, fake) => {
          const now = Date.now();
          pi.entries.push(
            todoThreadEntry(now - 15 * 60_000),
            { customType: "user_todo_edit", data: { phases: phasesWith("completed") } },
            completionEntry("Fix build", now - 9 * 60_000, now - 9 * 60_000),
            completionEntry("Write notes", now - 11 * 60_000, now - 11 * 60_000),
          );
          await pi.handlers.get("session_start")!({}, fake.ctx);
        },
      });
      const { pi, deps } = board;
      try {
        await board.close();
        vi.advanceTimersByTime(1);
        expect(deps.todoPhases?.()).toEqual([
          { name: "Tasks", tasks: [{ content: "Fix build", status: "completed" }] },
        ]);
        expect(actorEntries(pi).at(-1)).toMatchObject({ source: "operator-retention" });
        vi.advanceTimersByTime(59_999);
        expect(deps.todoPhases?.()).toEqual([{ name: "Tasks", tasks: [] }]);
        expect(latestEdit(pi)).toEqual([{ name: "Tasks", tasks: [] }]);
      } finally {
        await board.close();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  test("reload seeds a fresh completion timestamp when the persisted record is missing", async () => {
    vi.useFakeTimers();
    try {
      const board = await openTodoBoard({
        seed: async (pi, fake) => {
          pi.entries.push(
            todoThreadEntry(Date.now() - 5 * 60_000),
            { customType: "user_todo_edit", data: { phases: phasesWith("completed") } },
          );
          await pi.handlers.get("session_start")!({}, fake.ctx);
        },
      });
      const { pi, deps } = board;
      try {
        const seeded = completionEntries(pi);
        expect(seeded).toHaveLength(2);
        expect(seeded.every(entry => typeof entry.completedAt === "number" && entry.completedAt > 0)).toBe(true);
        await board.close();
        vi.advanceTimersByTime(599_999);
        expect(deps.todoPhases?.()).toEqual(phasesWith("completed"));
        vi.advanceTimersByTime(1);
        expect(deps.todoPhases?.()).toEqual([{ name: "Tasks", tasks: [] }]);
        expect(actorEntries(pi).at(-1)).toMatchObject({ source: "operator-retention" });
      } finally {
        await board.close();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  test("setting todoCompletedRetentionSeconds to 0 disables completion writes and deletion", async () => {
    vi.useFakeTimers();
    try {
      const board = await openTodoBoard({ settings: async () => ({ todoCompletedRetentionSeconds: 0 }) });
      const { pi, deps } = board;
      try {
        expect(deps.commitTodo?.(phasesWith("completed"), "operator-editor", { action: "editor" })).toEqual({ ok: true });
        expect(completionEntries(pi)).toEqual([]);
        await board.close();
        vi.advanceTimersByTime(20 * 60_000);
        expect(deps.todoPhases?.()).toEqual(phasesWith("completed"));
        expect(latestEdit(pi)).toEqual(phasesWith("completed"));
        expect(actorEntries(pi).some(entry => entry.source === "operator-retention")).toBe(false);
      } finally {
        await board.close();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  test("session shutdown clears the retention timer", async () => {
    vi.useFakeTimers();
    try {
      const board = await openTodoBoard();
      const { pi, fake, deps } = board;
      try {
        expect(deps.commitTodo?.(phasesWith("completed"), "operator-editor", { action: "editor" })).toEqual({ ok: true });
        expect(completionEntries(pi)).toHaveLength(2);
        pi.handlers.get("session_shutdown")!({}, fake.ctx);
        await board.close();
        const edits = editEntries(pi).length;
        vi.advanceTimersByTime(20 * 60_000);
        expect(editEntries(pi)).toHaveLength(edits);
        expect(deps.todoPhases?.()).toEqual(phasesWith("completed"));
        expect(actorEntries(pi).some(entry => entry.source === "operator-retention")).toBe(false);
      } finally {
        await board.close();
      }
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("context meter extras (extension)", () => {
  function busSession(): { session: IrcSession } {
    const entries = new Set<(event: AgentSessionEvent) => void>();
    return {
      session: {
        subscribe: listener => {
          entries.add(listener);
          return () => entries.delete(listener);
        },
      },
    };
  }

  function lifecycle(status: string, id = "0-Explore", agent = "Explore"): unknown {
    return { id, agent, agentSource: "user", status, index: 0 };
  }

  function settingsScope(): Settings {
    return {
      revision: 0,
      valueCache: [],
      warnState: { invalid: new Map() },
      rawValue: () => undefined,
    } as unknown as Settings;
  }

  function registerMain(handle: unknown): () => void {
    const registry = AgentRegistry.global();
    registry.unregister(MAIN_AGENT_ID);
    registry.register({ id: MAIN_AGENT_ID, displayName: "Main", kind: "main", session: handle as never });
    return () => registry.unregister(MAIN_AGENT_ID);
  }

  function makeWorker(bus: { session: IrcSession }, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    const worker: Record<string, unknown> = {
      subscribe: bus.session.subscribe,
      model: { name: "worker/model", thinking: true, provider: "test", id: "worker/model", input: ["text"] },
      thinkingLevel: "low",
      getContextUsage: () => ({ percent: 12.5, tokens: 25_000, contextWindow: 200_000 }),
      sessionManager: { getCompactionCount: () => 2 },
      compactionSpeculation: "running",
      getPendingColdCompaction: () => ({ method: "snapcompact", reason: "model-switch", targetTokens: 64_000 }),
      settings: settingsScope(),
    };
    // Keep accessor descriptors from overrides (a spread would snapshot getters like speculation).
    Object.defineProperties(worker, Object.getOwnPropertyDescriptors(overrides));
    return worker;
  }

  async function seedThread(pi: FakePi, fake: FakeCtx, options: { two?: boolean } = {}): Promise<void> {
    pi.entries.push({
      customType: EVENT_TYPE,
      data: { v: 1, kind: "create", id: "t1", title: "Storage choice", at: Date.now() },
    });
    if (options.two === true) {
      pi.entries.push({
        customType: EVENT_TYPE,
        data: { v: 1, kind: "create", id: "t2", title: "Second topic", at: Date.now() + 1 },
      });
    }
    await pi.handlers.get("session_start")!({}, fake.ctx);
  }

  function toolEnd(pi: FakePi, fake: FakeCtx): void {
    pi.handlers.get("tool_execution_end")!(
      {
        type: "tool_execution_end",
        toolCallId: "call-read",
        toolName: "read",
        result: { content: [{ type: "text", text: "ok" }] },
        isError: false,
      },
      fake.ctx,
    );
  }

  async function flush(): Promise<void> {
    for (let step = 0; step < 14; step += 1) await Promise.resolve();
  }

  function typeThenEnter(view: BoardView, line: string): void {
    view.render(120);
    view.handleInput(line);
    view.handleInput("\r");
  }

  function detailSnapshot(): ContextViewSnapshot {
    const breakdown = {
      model: undefined,
      contextWindow: 200_000,
      categories: [],
      usedTokens: 84_000,
      autoCompactBufferTokens: 16_000,
      freeTokens: 100_000,
      thresholdTokens: 170_000,
    };
    return {
      breakdown,
      view: {
        breakdown,
        categories: [
          {
            id: "system-prompt",
            label: "System Prompt",
            tokens: 10_000,
            entries: [{ id: "sys", label: "System Prompt", text: "Base instructions", tokens: 10_000 }],
          },
        ],
        notices: ["Notice line"],
      },
    } as unknown as ContextViewSnapshot;
  }

  test("readAgentMeter guards each surface, falls back to the branch, and validates fields", () => {
    expect(readAgentMeter(undefined)).toEqual({ compactionCount: 0, speculationState: "idle" });
    expect(readAgentMeter(null, [{ type: "compaction" }, { type: "message" }, { type: "compaction" }])).toEqual({
      compactionCount: 2,
      speculationState: "idle",
    });
    expect(
      readAgentMeter(
        { getCompactionCount: () => 3, sessionManager: { getCompactionCount: () => 8 }, compactionSpeculation: "armed" },
        [{ type: "compaction" }],
      ),
    ).toEqual({ compactionCount: 3, speculationState: "armed" });
    expect(readAgentMeter({}, () => [{ type: "compaction" }])).toEqual({
      compactionCount: 1,
      speculationState: "idle",
    });
    expect(
      readAgentMeter({
        getCompactionCount: () => {
          throw new Error("count failed");
        },
        compactionSpeculation: "running",
      }),
    ).toEqual({ compactionCount: 0, speculationState: "running" });
    expect(
      readAgentMeter({
        get compactionSpeculation(): string {
          throw new Error("spec failed");
        },
        getCompactionCount: () => 2,
      }),
    ).toEqual({ compactionCount: 2, speculationState: "idle" });
    expect(readAgentMeter({ compactionSpeculation: "weird" })).toEqual({
      compactionCount: 0,
      speculationState: "idle",
    });
    expect(
      readAgentMeter({ getPendingColdCompaction: () => ({ method: "handoff", reason: "model-switch", targetTokens: 64_000 }) }),
    ).toEqual({
      compactionCount: 0,
      speculationState: "idle",
      pendingCompaction: { method: "handoff", reason: "model-switch", targetTokens: 64_000 },
    });
    expect(
      readAgentMeter({ getPendingColdCompaction: () => ({ method: "handoff", reason: "", targetTokens: Number.NaN }) }),
    ).toEqual({
      compactionCount: 0,
      speculationState: "idle",
      pendingCompaction: { method: "handoff" },
    });
    expect(readAgentMeter({ getPendingColdCompaction: () => ({ reason: "x" }) })).toEqual({
      compactionCount: 0,
      speculationState: "idle",
    });
    expect(
      readAgentMeter({
        getPendingColdCompaction: () => {
          throw new Error("pending failed");
        },
        getCompactionCount: () => 1,
        compactionSpeculation: "armed",
      }),
    ).toEqual({ compactionCount: 1, speculationState: "armed" });
    expect(
      readAgentMeter({}, () => {
        throw new Error("branch failed");
      }),
    ).toEqual({ compactionCount: 0, speculationState: "idle" });
  });

  test("mirrorFacts uses the worker's own values and boundaries, never main extras", async () => {
    const mainHandle = {
      getCompactionCount: () => 9,
      get compactionSpeculation(): string {
        return "armed";
      },
      getPendingColdCompaction: () => ({ method: "remote", targetTokens: 32_000 }),
    };
    const unregister = registerMain(mainHandle);
    const bus = busSession();
    const worker = makeWorker(bus);
    try {
      const { pi, fake, deps, close } = await openBoard({
        ircSession: () => worker as unknown as IrcSession,
        sessionName: "Main session",
        contextUsage: { percent: 42, tokens: 84_000, contextWindow: 200_000 },
        model: { name: "main-model", thinking: true },
        seed: (pi, fake) => seedThread(pi, fake),
      });
      try {
        pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
        const facts = deps.factsForThread!("t3");
        expect(facts?.model).toBe("worker/model");
        expect(facts?.thinkingLevel).toBe("low");
        expect(facts?.contextPercent).toBe(12.5);
        expect(facts?.contextTokens).toBe(25_000);
        expect(facts?.contextWindow).toBe(200_000);
        expect(facts?.compactionCount).toBe(2);
        expect(facts?.pendingCompaction).toEqual({
          method: "snapcompact",
          reason: "model-switch",
          targetTokens: 64_000,
        });
        expect(facts?.speculationState).toBe("running");
        // Boundaries come from the worker handle's own settings/model.
        expect(facts?.compactionPercent).toBeCloseTo(85, 6);
        expect(facts?.speculationPercent).toBeCloseTo(74.375, 6);
        expect(facts?.sessionName).toBe("Main session");

        const main = deps.status!();
        expect(main.contextPercent).toBe(42);
        expect(main.contextTokens).toBe(84_000);
        expect(main.contextWindow).toBe(200_000);
        expect(main.compactionCount).toBe(9);
        expect(main.pendingCompaction).toEqual({ method: "remote", targetTokens: 32_000 });
        expect(main.speculationState).toBe("armed");

        // Removing the worker's pending surface clears it and never borrows main's pending.
        delete (worker as { getPendingColdCompaction?: unknown }).getPendingColdCompaction;
        toolEnd(pi, fake);
        const after = deps.factsForThread!("t3");
        expect(after?.pendingCompaction).toBeUndefined();
        expect(after?.compactionCount).toBe(2);
        expect(after?.speculationState).toBe("running");
        expect(deps.status!().pendingCompaction).toEqual({ method: "remote", targetTokens: 32_000 });
      } finally {
        await close();
      }
    } finally {
      unregister();
    }
  });

  test("main meter refreshes on hooks, selection and session reload", async () => {
    let spec = "idle";
    const handle = {
      getCompactionCount: () => 0,
      get compactionSpeculation(): string {
        return spec;
      },
      getPendingColdCompaction: () => undefined,
    };
    const unregister = registerMain(handle);
    try {
      const { pi, fake, deps, view, close } = await openBoard({
        contextUsage: { percent: 42, tokens: 84_000, contextWindow: 200_000 },
        model: { name: "main-model", thinking: true },
        seed: (pi, fake) => seedThread(pi, fake, { two: true }),
      });
      try {
        expect(deps.status!().speculationState).toBeUndefined();
        spec = "armed";
        toolEnd(pi, fake);
        expect(deps.status!().speculationState).toBe("armed");
        spec = "running";
        pi.handlers.get("message_end")!(
          { type: "message_end", message: { role: "user", content: [], timestamp: Date.now() } },
          fake.ctx,
        );
        expect(deps.status!().speculationState).toBe("running");
        spec = "armed";
        pi.handlers.get("turn_end")!({ type: "turn_end", message: { role: "user" } }, fake.ctx);
        expect(deps.status!().speculationState).toBe("armed");
        spec = "running";
        pi.handlers.get("agent_end")!({ type: "agent_end", yielded: false }, fake.ctx);
        expect(deps.status!().speculationState).toBe("running");
        spec = "armed";
        pi.handlers.get("session_compact")!(
          { type: "session_compact", compactionEntry: { tokensBefore: 100, tokensAfter: 50 } },
          fake.ctx,
        );
        expect(deps.status!().speculationState).toBe("armed");
        spec = "running";
        pi.handlers.get("auto_compaction_start")!({ type: "auto_compaction_start" }, fake.ctx);
        expect(deps.status!().speculationState).toBe("running");
        spec = "armed";
        pi.handlers.get("auto_compaction_end")!({ type: "auto_compaction_end" }, fake.ctx);
        expect(deps.status!().speculationState).toBe("armed");
        spec = "running";
        await pi.handlers.get("mode_changed")!({ type: "mode_changed" }, fake.ctx);
        expect(deps.status!().speculationState).toBe("running");
        // Selecting another thread refreshes the meter cache immediately.
        spec = "armed";
        view.reveal("t2", "input");
        expect(deps.status!().speculationState).toBe("armed");
        // Session reload refreshes main meter too.
        spec = "running";
        await pi.handlers.get("session_start")!({}, fake.ctx);
        expect(deps.status!().speculationState).toBe("running");
      } finally {
        await close();
      }
    } finally {
      unregister();
    }
  });

  test("the board-open 1s timer refreshes main and live mirrors", async () => {
    vi.useFakeTimers();
    let mainSpec = "idle";
    let workerSpec = "idle";
    const unregister = registerMain({
      getCompactionCount: () => 0,
      get compactionSpeculation(): string {
        return mainSpec;
      },
      getPendingColdCompaction: () => undefined,
    });
    const bus = busSession();
    const worker = makeWorker(bus, {
      get compactionSpeculation(): string {
        return workerSpec;
      },
      getPendingColdCompaction: () => undefined,
    });
    try {
      const { pi, fake, deps, view, close } = await openBoard({
        ircSession: () => worker as unknown as IrcSession,
        seed: (pi, fake) => seedThread(pi, fake),
      });
      try {
        pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
        expect(deps.status!().speculationState).toBeUndefined();
        expect(deps.factsForThread!("t3")?.speculationState).toBeUndefined();
        // Selection refresh picks up the worker's meter immediately.
        workerSpec = "armed";
        view.reveal("t3", "input");
        expect(deps.factsForThread!("t3")?.speculationState).toBe("armed");
        // The 1s board-open timer picks up changes with no hook.
        mainSpec = "running";
        workerSpec = "running";
        expect(deps.status!().speculationState).toBeUndefined();
        expect(deps.factsForThread!("t3")?.speculationState).toBe("armed");
        const renders = fake.renders;
        vi.advanceTimersByTime(1_000);
        expect(deps.status!().speculationState).toBe("running");
        expect(deps.factsForThread!("t3")?.speculationState).toBe("running");
        expect(fake.renders).toBeGreaterThan(renders);
      } finally {
        await close();
      }
    } finally {
      unregister();
      vi.useRealTimers();
    }
  });

  test("cancelPendingCompaction targets main or worker, clears the pending fact, and degrades safely", async () => {
    let mainPending: { method: string; targetTokens?: number } | undefined = {
      method: "remote",
      targetTokens: 64_000,
    };
    let mainCalls = 0;
    const mainHandle: Record<string, unknown> = {
      getCompactionCount: () => 0,
      get compactionSpeculation(): string {
        return "idle";
      },
      getPendingColdCompaction: () => mainPending,
      cancelPendingColdCompaction: () => {
        mainCalls += 1;
        mainPending = undefined;
        return true;
      },
    };
    const unregister = registerMain(mainHandle);
    const bus = busSession();
    let workerPending: { method: string; targetTokens?: number } | undefined = {
      method: "snapcompact",
      targetTokens: 64_000,
    };
    let workerCalls = 0;
    const worker = makeWorker(bus, {
      getPendingColdCompaction: () => workerPending,
      cancelPendingColdCompaction: () => {
        workerCalls += 1;
        workerPending = undefined;
        return true;
      },
    });
    try {
      const { pi, fake, deps, close } = await openBoard({
        ircSession: () => worker as unknown as IrcSession,
        seed: (pi, fake) => seedThread(pi, fake),
      });
      try {
        pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
        expect(deps.status!().pendingCompaction).toBeDefined();
        deps.cancelPendingCompaction!("t1");
        expect(mainCalls).toBe(1);
        expect(deps.status!().pendingCompaction).toBeUndefined();

        // False result refreshes but leaves a pending handle fact in place.
        mainPending = { method: "remote" };
        mainHandle.cancelPendingColdCompaction = () => {
          mainCalls += 1;
          return false;
        };
        deps.cancelPendingCompaction!("t1");
        expect(mainCalls).toBe(2);
        expect(deps.status!().pendingCompaction).toEqual({ method: "remote" });

        // Absent cancel method is a no-op.
        delete mainHandle.cancelPendingColdCompaction;
        mainPending = { method: "soft" };
        expect(() => deps.cancelPendingCompaction!("t1")).not.toThrow();
        expect(mainCalls).toBe(2);

        // Worker handle is targeted by its mirror id and never calls main's cancel.
        expect(deps.factsForThread!("t3")?.pendingCompaction).toBeDefined();
        deps.cancelPendingCompaction!("t3");
        expect(workerCalls).toBe(1);
        expect(mainCalls).toBe(2);
        expect(deps.factsForThread!("t3")?.pendingCompaction).toBeUndefined();

        // Worker without the cancel method is a no-op; the bound meter cache stays intact.
        workerPending = { method: "soft" };
        toolEnd(pi, fake);
        expect(deps.factsForThread!("t3")?.pendingCompaction).toEqual({ method: "soft" });
        delete (worker as { cancelPendingColdCompaction?: unknown }).cancelPendingColdCompaction;
        expect(workerCalls).toBe(1);
        expect(() => deps.cancelPendingCompaction!("t3")).not.toThrow();
        expect(workerCalls).toBe(1);
        expect(deps.factsForThread!("t3")?.pendingCompaction).toEqual({ method: "soft" });

        // A throwing cancel logs once and does not throw to the board.
        mainPending = { method: "remote" };
        mainHandle.cancelPendingColdCompaction = () => {
          mainCalls += 1;
          throw new Error("refused");
        };
        expect(() => deps.cancelPendingCompaction!("t1")).not.toThrow();
        expect(() => deps.cancelPendingCompaction!("t1")).not.toThrow();
        expect(mainCalls).toBe(4);
        expect(
          pi.logger.warn.filter(message => message.includes("could not cancel the queued compaction")),
        ).toHaveLength(1);
      } finally {
        await close();
      }
    } finally {
      unregister();
    }
  });

  test("a running viewed speculation pulses the 66 ms shimmer clock for main and worker", async () => {
    vi.useFakeTimers();
    let spec = "running";
    const unregister = registerMain({
      getCompactionCount: () => 0,
      get compactionSpeculation(): string {
        return spec;
      },
      getPendingColdCompaction: () => undefined,
    });
    try {
      const { fake, close } = await openBoard({
        seed: (pi, fake) => seedThread(pi, fake),
      });
      try {
        const before = fake.renders;
        vi.advanceTimersByTime(66);
        expect(fake.renders).toBeGreaterThan(before);
        spec = "idle";
      } finally {
        await close();
      }
    } finally {
      unregister();
      vi.useRealTimers();
    }

    vi.useFakeTimers();
    let workerSpec = "idle";
    const bus = busSession();
    const worker = makeWorker(bus, {
      get compactionSpeculation(): string {
        return workerSpec;
      },
      getPendingColdCompaction: () => undefined,
    });
    try {
      const { pi, fake, view, close } = await openBoard({
        ircSession: () => worker as unknown as IrcSession,
        seed: (pi, fake) => seedThread(pi, fake),
      });
      try {
        pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
        view.reveal("t3", "input");
        workerSpec = "running";
        toolEnd(pi, fake);
        const before = fake.renders;
        vi.advanceTimersByTime(66);
        expect(fake.renders).toBeGreaterThan(before);
      } finally {
        await close();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  test("reduced motion keeps a running speculation static with no 66 ms repaint", async () => {
    vi.useFakeTimers();
    const unregister = registerMain({
      getCompactionCount: () => 0,
      get compactionSpeculation(): string {
        return "running";
      },
      getPendingColdCompaction: () => undefined,
      settings: settingsScope(),
      model: { name: "main-model", thinking: true, provider: "test", id: "main-model", input: ["text"] },
      activeToolExecutionUpdates: () => [],
    });
    try {
      const { fake, view, close } = await openBoard({
        shimmer: async () => undefined,
        contextUsage: { percent: 42, tokens: 84_000, contextWindow: 200_000 },
        model: { name: "main-model", thinking: true },
        seed: (pi, fake) => seedThread(pi, fake),
      });
      try {
        const renders = fake.renders;
        vi.advanceTimersByTime(200);
        expect(fake.renders).toBe(renders);
        expect(plain(view.render(120).join("\n"))).toContain(
          identityTheme.symbols.symbol("context.speculation"),
        );
      } finally {
        await close();
      }
    } finally {
      unregister();
      vi.useRealTimers();
    }
  });

  test("options.contextDetail loads once per director open and never for a worker", async () => {
    let loads = 0;
    const bus = busSession();
    const worker = makeWorker(bus);
    const { pi, fake, deps, view, close } = await openBoard({
      ircSession: () => worker as unknown as IrcSession,
      contextUsage: { percent: 42, tokens: 84_000, contextWindow: 200_000 },
      model: { name: "main-model", thinking: true },
      contextDetail: async () => {
        loads += 1;
        return detailSnapshot();
      },
      seed: (pi, fake) => seedThread(pi, fake),
    });
    try {
      pi.emit(TASK_SUBAGENT_LIFECYCLE_CHANNEL, lifecycle("started"));
      expect(deps.factsForThread!("t3")).toBeDefined();
      view.reveal("t1", "input");
      view.openContextDetail();
      await flush();
      expect(loads).toBe(1);
      expect(plain(view.render(120).join("\n"))).toContain("Context · 42% used · 84K of 200K");
      // Re-render and navigation do not re-read the snapshot.
      view.handleInput("\x1b[B");
      view.render(120);
      expect(loads).toBe(1);
      view.handleInput("\x1b");
      expect(plain(view.render(120).join("\n"))).not.toContain("↑↓ browse · enter open · esc close");
      view.openContextDetail();
      await flush();
      expect(loads).toBe(2);
      view.handleInput("\x1b");
      // Worker overlay is meter-only and never calls the snapshot loader.
      view.reveal("t3", "input");
      view.openContextDetail();
      await flush();
      expect(loads).toBe(2);
      const workerText = plain(view.render(120).join("\n"));
      expect(workerText).toContain("Category breakdown unavailable for worker sessions on this host.");
      expect(workerText).toContain("13% used · 25K of 200K");
      expect(workerText).not.toContain("Snapcompact (estimated wire savings)");
      expect(workerText).not.toContain("Auto-Compact Buffer");
      view.handleInput("\x1b");
      expect(fake.editorText).toBeUndefined();
    } finally {
      await close();
    }
  });

  test("/context opens the panel in place and hands arguments off to the host", async () => {
    const { pi, fake, deps, view, close } = await openBoard({
      contextDetail: async () => detailSnapshot(),
      seed: async (pi, fake) => {
        await seedThread(pi, fake);
        pi.hostCommands.push("context");
      },
    });
    view.reveal("t1", "input");
    typeThenEnter(view, "/context");
    await flush();
    expect(fake.editorText).toBeUndefined();
    expect(pi.sent).toEqual([]);
    let rendered = plain(view.render(120).join("\n"));
    expect(rendered).toContain("↑↓ browse · enter open · esc close");
    // Esc closes the panel only, leaving the board mounted.
    view.handleInput("\x1b");
    rendered = plain(view.render(120).join("\n"));
    expect(rendered).not.toContain("↑↓ browse · enter open · esc close");
    // Arguments return false from the shadow and hand off to the host composer.
    typeThenEnter(view, "/context some argument");
    await flush();
    expect(fake.editorText).toBe("/context some argument");
    expect(pi.sent).toEqual([]);
    expect(fake.notes.some(note => note.message.includes("runs in the host composer"))).toBe(true);
    await close();
    // Once the board is closed the shadow is inert.
    expect(await deps.viBoardCommand!("/context", "t1")).toBe(false);
  });

  test("session_shutdown clears the board-open meter timer", async () => {
    const { pi, fake, close } = await openBoard({
      seed: (pi, fake) => seedThread(pi, fake),
    });
    try {
      expect(fake.timers.size).toBe(1);
      pi.handlers.get("session_shutdown")!({}, fake.ctx);
      expect(fake.timers.size).toBe(0);
    } finally {
      await close();
    }
  });
});

describe("thread retention", () => {
  const DISABLED = {
    closedThreadRetentionSeconds: 0,
    closedThreadRetentionMax: 0,
    threadMessageRetention: 0,
  };
  const PLAN_PATH = "local://retention-plan.md";
  const FORM_HTML = `<form><input name="a"></form>`;

  interface RetentionStored {
    kind?: string;
    id?: string;
    threads?: string[];
    drop?: number;
    seq?: number;
  }

  const retentionEvents = (pi: FakePi, kind?: "prune" | "trim"): RetentionStored[] =>
    pi.entries
      .map(entry => entry.data as RetentionStored)
      .filter(data => (data.kind === "prune" || data.kind === "trim") && (kind === undefined || data.kind === kind));

  const openEvent = (id: string, title: string, at: number, plan?: string) => ({
    v: 1,
    kind: "open",
    id,
    title,
    text: "first",
    at,
    ...(plan === undefined ? {} : { plan: { path: plan } }),
  });

  const postEvent = (id: string, text: string, at: number, extra: Record<string, unknown> = {}) => ({
    v: 1,
    kind: "post",
    id,
    text,
    at,
    ...extra,
  });

  const closeEvent = (id: string, at: number) => ({ v: 1, kind: "close", id, at });

  const closedTopicEvents = (id: string, title: string, closedAt: number) => [
    openEvent(id, title, closedAt - 1_000),
    closeEvent(id, closedAt),
  ];

  /** One open topic with `count` messages; post N carries `row NNN` so trims are easy to spot. */
  const longThreadEvents = (id: string, count: number, at: number) => {
    const events: Array<Record<string, unknown>> = [openEvent(id, `Long ${id}`, at)];
    for (let index = 1; index < count; index += 1) {
      events.push(postEvent(id, `row ${String(index).padStart(3, "0")}`, at + index));
    }
    return events;
  };

  const seedEvents = async (pi: FakePi, fake: FakeCtx, events: Array<Record<string, unknown>>): Promise<void> => {
    for (const data of events) pi.entries.push({ customType: EVENT_TYPE, data });
    await pi.handlers.get("session_start")!({}, fake.ctx);
  };

  /** Render the board and collapse wrapped notice lines back into one searchable string. */
  const frameText = (view: BoardView): string => plain(view.render(120).join(" ")).replace(/\s+/g, " ");

  test("defaults prune closed threads past 15 minutes and trim open threads past 100 messages", async () => {
    const now = Date.now();
    const { pi, fake } = setup();
    await seedEvents(pi, fake, [
      ...longThreadEvents("t1", 101, now - 5_000),
      ...longThreadEvents("t2", 100, now - 5_000),
      ...closedTopicEvents("t3", "Old", now - 901_000),
      ...closedTopicEvents("t4", "Recent", now - 800_000),
    ]);
    expect(retentionEvents(pi, "prune")).toEqual([
      expect.objectContaining({ threads: ["t3"], seq: 5 }),
    ]);
    expect(retentionEvents(pi, "trim")).toEqual([expect.objectContaining({ id: "t1", drop: 21 })]);
    const rebuilt = rebuildBoard(fake.ctx.sessionManager.getBranch());
    expect(rebuilt.threads.get("t1")!.messages).toHaveLength(80);
    expect(rebuilt.threads.get("t2")!.messages).toHaveLength(100);
    expect(rebuilt.threads.has("t3")).toBe(false);
    expect(rebuilt.threads.get("t4")!.status).toBe("closed");
  });

  test("an old branch without retention settings appends nothing until a threshold is crossed", async () => {
    const now = Date.now();
    const { pi, fake } = setup();
    await seedEvents(pi, fake, [
      ...longThreadEvents("t1", 100, now - 5_000),
      ...closedTopicEvents("t2", "Recent", now - 800_000),
    ]);
    expect(retentionEvents(pi)).toHaveLength(0);
    pi.entries.push(
      { customType: EVENT_TYPE, data: postEvent("t1", "row 100", now) },
      ...closedTopicEvents("t4", "Old", now - 901_000).map(data => ({ customType: EVENT_TYPE, data })),
    );
    await pi.handlers.get("session_switch")!({}, fake.ctx);
    expect(retentionEvents(pi, "prune")).toEqual([expect.objectContaining({ threads: ["t4"] })]);
    expect(retentionEvents(pi, "trim")).toEqual([expect.objectContaining({ id: "t1", drop: 21 })]);
    const rebuilt = rebuildBoard(fake.ctx.sessionManager.getBranch());
    expect(rebuilt.threads.has("t2")).toBe(true);
    expect(rebuilt.threads.get("t1")!.messages).toHaveLength(80);
  });

  test("closedThreadRetentionMax keeps only the newest closed threads when the age trigger is off", async () => {
    const now = Date.now();
    const { pi, fake } = setup({
      settings: async () => ({ closedThreadRetentionSeconds: 0, closedThreadRetentionMax: 2 }),
    });
    const events = [1, 2, 3, 4].flatMap(index =>
      closedTopicEvents(`t${index}`, `Closed ${index}`, now - 10_000 + index * 1_000),
    );
    await seedEvents(pi, fake, events);
    expect(retentionEvents(pi, "prune")).toEqual([
      expect.objectContaining({ threads: ["t1", "t2"], seq: 5 }),
    ]);
    const rebuilt = rebuildBoard(fake.ctx.sessionManager.getBranch());
    expect(rebuilt.threads.has("t1")).toBe(false);
    expect(rebuilt.threads.has("t2")).toBe(false);
    expect(rebuilt.threads.get("t3")!.status).toBe("closed");
    expect(rebuilt.threads.get("t4")!.status).toBe("closed");
  });

  test("trim hysteresis drops to 80% and waits until the limit is crossed again", async () => {
    let settings: Record<string, unknown> = { ...DISABLED };
    const now = Date.now();
    const board = await openBoard({
      settings: async () => settings,
      seed: (pi, fake) => seedEvents(pi, fake, longThreadEvents("t1", 101, now - 5_000)),
    });
    try {
      const { pi, fake, deps } = board;
      expect(deps.board().threads.get("t1")!.messages).toHaveLength(101);
      settings = { ...DISABLED, threadMessageRetention: 50 };
      expect(await deps.viBoardCommand!("/viboard prune messages", "t1")).toBe(true);
      expect(deps.board().threads.get("t1")!.messages).toHaveLength(40);
      expect(retentionEvents(pi, "trim")).toEqual([expect.objectContaining({ id: "t1", drop: 61 })]);
      for (let index = 0; index < 10; index += 1) {
        pi.entries.push({ customType: EVENT_TYPE, data: postEvent("t1", `added ${index}`, now + index) });
      }
      await pi.handlers.get("session_switch")!({}, fake.ctx);
      expect(deps.board().threads.get("t1")!.messages).toHaveLength(50);
      expect(retentionEvents(pi, "trim")).toHaveLength(1);
      pi.entries.push({ customType: EVENT_TYPE, data: postEvent("t1", "crossed", now + 20) });
      await pi.handlers.get("session_switch")!({}, fake.ctx);
      expect(retentionEvents(pi, "trim")).toHaveLength(2);
      expect(retentionEvents(pi, "trim")[1]).toMatchObject({ id: "t1", drop: 11 });
      expect(deps.board().threads.get("t1")!.messages).toHaveLength(40);
    } finally {
      await board.close();
    }
  });

  test("trims wait on active forms, reviews, close requests, and queued input", async () => {
    let settings: Record<string, unknown> = { ...DISABLED };
    const now = Date.now();
    const base = now - 10_000;
    const events: Array<Record<string, unknown>> = [
      ...longThreadEvents("t1", 100, base),
      postEvent("t1", "Pick one", base + 500, { html: FORM_HTML }),
      openEvent("t2", "Review", base, PLAN_PATH),
      ...Array.from({ length: 100 }, (_, index) => postEvent("t2", `plan row ${index}`, base + 1 + index)),
      { v: 1, kind: "propose", id: "t2", path: PLAN_PATH, text: "Plan body", html: FORM_HTML, at: base + 600 },
      ...longThreadEvents("t3", 100, base),
      {
        v: 1,
        kind: "post",
        id: "t3",
        text: CLOSE_REQUEST_TEXT,
        html: closeRequestHtml(),
        closeRequest: true,
        at: base + 700,
      },
      ...longThreadEvents("t4", 101, base),
    ];
    const board = await openBoard({
      settings: async () => settings,
      seed: (pi, fake) => seedEvents(pi, fake, events),
    });
    try {
      const { pi, fake, deps } = board;
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      expect(await deps.sendReply!("t4", "queued while working")).toEqual({ ok: true });
      settings = { ...DISABLED, threadMessageRetention: 50 };
      await deps.viBoardCommand!("/viboard prune messages", "t4");
      expect(retentionEvents(pi, "trim")).toHaveLength(0);
      expect(deps.board().threads.get("t1")!.messages).toHaveLength(101);
      expect(deps.board().threads.get("t2")!.messages).toHaveLength(102);
      expect(deps.board().threads.get("t3")!.messages).toHaveLength(101);
      expect(deps.board().threads.get("t4")!.messages).toHaveLength(101);
      settings = { ...DISABLED };
      await pi.handlers.get("agent_end")!({}, fake.ctx);
    } finally {
      await board.close();
    }
  });

  test("trims keep the newest row, newest operator row, and latest proposal or form", async () => {
    let settings: Record<string, unknown> = { ...DISABLED };
    const now = Date.now();
    const base = now - 10_000;
    const topic = longThreadEvents("t1", 10, base);
    topic.push({ v: 1, kind: "reply", id: "t1", text: "operator says", at: base + 50 });
    for (let index = 0; index < 100; index += 1) {
      topic.push(postEvent("t1", `after ${index}`, base + 60 + index));
    }
    const plan: Array<Record<string, unknown>> = [
      openEvent("t2", "Plan", base, PLAN_PATH),
      { v: 1, kind: "propose", id: "t2", path: PLAN_PATH, text: "Plan body", html: FORM_HTML, at: base + 1 },
      { v: 1, kind: "reply", id: "t2", text: "go", at: base + 2, data: { decision: "execute" } },
    ];
    for (let index = 0; index < 100; index += 1) {
      plan.push(postEvent("t2", `plan after ${index}`, base + 10 + index));
    }
    const board = await openBoard({
      settings: async () => settings,
      seed: (pi, fake) => seedEvents(pi, fake, [...topic, ...plan]),
    });
    try {
      const { pi, deps } = board;
      settings = { ...DISABLED, threadMessageRetention: 50 };
      await deps.viBoardCommand!("/viboard prune messages", "t1");
      const trims = retentionEvents(pi, "trim");
      expect(trims).toEqual([
        expect.objectContaining({ id: "t1", drop: 10 }),
        expect.objectContaining({ id: "t2", drop: 1 }),
      ]);
      const t1 = deps.board().threads.get("t1")!;
      expect(t1.messages).toHaveLength(101);
      expect(t1.messages[0]!.text).toBe("operator says");
      expect(t1.messages.at(-1)!.text).toBe("after 99");
      const t2 = deps.board().threads.get("t2")!;
      expect(t2.messages).toHaveLength(102);
      expect(t2.messages[0]!.text).toBe("Plan body");
      expect(t2.messages[1]!.text).toBe("go");
      expect(t2.messages.at(-1)!.text).toBe("plan after 99");
    } finally {
      await board.close();
    }
  });

  test("prune cleanup removes drafts, seen, plan-reveal, and keeps the surviving selection", async () => {
    let settings: Record<string, unknown> = { ...DISABLED };
    const now = Date.now();
    const board = await openBoard({
      settings: async () => settings,
      seed: (pi, fake) =>
        seedEvents(pi, fake, [
          ...closedTopicEvents("t1", "Old", now - 901_000),
          openEvent("t2", "Live", now - 5_000),
        ]),
    });
    try {
      const { pi, deps, view } = board;
      view.reveal("t2", "conversation");
      deps.saveDraft("t1", "old draft");
      deps.saveDraft("t2", "live draft");
      deps.markSeen?.("t1", 2);
      deps.markSeen?.("t2", 1);
      deps.markPlanRevealed?.("t1", 0);
      deps.markPlanRevealed?.("t2", 0);
      settings = { ...DISABLED, closedThreadRetentionSeconds: 1, closedThreadRetentionMax: 1 };
      await deps.viBoardCommand!("/viboard prune closed", "t2");
      expect(deps.board().threads.has("t1")).toBe(false);
      expect(deps.drafts!().has("t1")).toBe(false);
      expect(deps.drafts!().get("t2")).toBe("live draft");
      expect(deps.seenCounts!().has("t1")).toBe(false);
      expect(deps.seenCounts!().has("t2")).toBe(true);
      expect(deps.planRevealed!().has("t1")).toBe(false);
      expect(deps.planRevealed!().has("t2")).toBe(true);
      expect(view.selectedThreadId).toBe("t2");
      expect(retentionEvents(pi, "prune")).toHaveLength(1);
    } finally {
      await board.close();
    }
  });

  test("reload drops drafts for missing and pruned thread ids", async () => {
    const now = Date.now();
    const board = await openBoard({
      seed: async (pi, fake) => {
        pi.entries.push(
          ...closedTopicEvents("t1", "Old", now - 901_000).map(data => ({ customType: EVENT_TYPE, data })),
          { customType: EVENT_TYPE, data: openEvent("t2", "Live", now - 5_000) },
          { customType: DRAFT_TYPE, data: { v: 1, id: "t1", text: "old draft", at: now } },
          { customType: DRAFT_TYPE, data: { v: 1, id: "t2", text: "live draft", at: now } },
          { customType: DRAFT_TYPE, data: { v: 1, id: "t99", text: "gone draft", at: now } },
        );
        await pi.handlers.get("session_start")!({}, fake.ctx);
      },
    });
    try {
      const { pi, deps } = board;
      expect(deps.drafts!().get("t2")).toBe("live draft");
      expect(deps.drafts!().has("t1")).toBe(false);
      expect(deps.drafts!().has("t99")).toBe(false);
      expect(retentionEvents(pi, "prune")).toHaveLength(1);
    } finally {
      await board.close();
    }
  });

  test("append failure leaves the live board untouched and logs once until recovery", async () => {
    let settings: Record<string, unknown> = { ...DISABLED };
    const now = Date.now();
    const board = await openBoard({
      settings: async () => settings,
      seed: (pi, fake) =>
        seedEvents(pi, fake, [
          ...closedTopicEvents("t1", "Old", now - 901_000),
          ...longThreadEvents("t2", 101, now - 5_000),
        ]),
    });
    try {
      const { pi, deps } = board;
      settings = { ...DISABLED, closedThreadRetentionSeconds: 1, threadMessageRetention: 100 };
      pi.appendError = new Error("disk full");
      await deps.viBoardCommand!("/viboard prune all", "t2");
      expect(retentionEvents(pi)).toHaveLength(0);
      expect(deps.board().threads.has("t1")).toBe(true);
      expect(deps.board().threads.get("t2")!.messages).toHaveLength(101);
      expect(pi.logger.warn.filter(line => line.includes("retention"))).toHaveLength(1);
      await deps.viBoardCommand!("/viboard prune all", "t2");
      expect(pi.logger.warn.filter(line => line.includes("retention"))).toHaveLength(1);
      pi.appendError = undefined;
      settings = { ...DISABLED, closedThreadRetentionSeconds: 1, threadMessageRetention: 100 };
      await deps.viBoardCommand!("/viboard prune all", "t2");
      expect(retentionEvents(pi, "prune")).toHaveLength(1);
      expect(retentionEvents(pi, "trim")).toHaveLength(1);
      expect(deps.board().threads.has("t1")).toBe(false);
      expect(deps.board().threads.get("t2")!.messages).toHaveLength(80);
    } finally {
      await board.close();
    }
  });

  test("showBoard runs retention when the board opens", async () => {
    let settings: Record<string, unknown> = { ...DISABLED };
    const now = Date.now();
    const { pi, fake, command } = setup({
      settings: async () => settings,
      actions: [{ kind: "close" }],
    });
    pi.entries.push(
      ...closedTopicEvents("t1", "Old", now - 901_000).map(data => ({ customType: EVENT_TYPE, data })),
      ...longThreadEvents("t2", 101, now - 5_000).map(data => ({ customType: EVENT_TYPE, data })),
    );
    await pi.handlers.get("session_start")!({}, fake.ctx);
    expect(retentionEvents(pi)).toHaveLength(0);
    settings = { ...DISABLED, closedThreadRetentionSeconds: 1, threadMessageRetention: 100 };
    await command.handler("", fake.ctx);
    expect(retentionEvents(pi, "prune")).toHaveLength(1);
    expect(retentionEvents(pi, "trim")).toEqual([expect.objectContaining({ id: "t2", drop: 21 })]);
  });

  test("agent_end runs retention only for the main session when idle", async () => {
    let settings: Record<string, unknown> = { ...DISABLED };
    const now = Date.now();
    const { pi, fake } = setup({ settings: async () => settings });
    pi.entries.push(
      ...closedTopicEvents("t1", "Old", now - 901_000).map(data => ({ customType: EVENT_TYPE, data })),
      ...longThreadEvents("t2", 101, now - 5_000).map(data => ({ customType: EVENT_TYPE, data })),
    );
    await pi.handlers.get("session_start")!({}, fake.ctx);
    settings = { ...DISABLED, closedThreadRetentionSeconds: 1, threadMessageRetention: 100 };
    const sub = fakeCtx(pi, { kind: "sub", idle: true });
    await pi.handlers.get("agent_end")!({}, sub.ctx);
    expect(retentionEvents(pi)).toHaveLength(0);
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    expect(retentionEvents(pi)).toHaveLength(0);
    fake.idle = true;
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    expect(retentionEvents(pi, "prune")).toHaveLength(1);
    expect(retentionEvents(pi, "trim")).toEqual([expect.objectContaining({ id: "t2", drop: 21 })]);
  });

  test("agent_end skips retention while a compaction is pending", async () => {
    let settings: Record<string, unknown> = { ...DISABLED };
    const now = Date.now();
    const { pi, fake } = setup({
      settings: async () => settings,
      idle: true,
      compactMap: () => undefined,
    });
    pi.entries.push(
      ...closedTopicEvents("t1", "Old", now - 901_000).map(data => ({ customType: EVENT_TYPE, data })),
    );
    await pi.handlers.get("session_start")!({}, fake.ctx);
    settings = { ...DISABLED, closedThreadRetentionSeconds: 1 };
    const context = pi.tools.find(candidate => candidate.name === "viboard_context")!;
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await context.execute("c1", { action: "compact" }, undefined, undefined, fake.ctx);
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    for (let step = 0; step < 20; step += 1) await Promise.resolve();
    expect(retentionEvents(pi)).toHaveLength(0);
  });

  test("retention never runs inside a side turn", async () => {
    let settings: Record<string, unknown> = { ...DISABLED };
    const now = Date.now();
    const sideDone = Promise.withResolvers<void>();
    const { pi, fake } = setup({
      settings: async () => settings,
      awaitJudge: async () => {
        settings = { ...DISABLED, closedThreadRetentionSeconds: 1 };
        await pi.handlers.get("session_start")!({}, fake.ctx);
        sideDone.resolve();
        return undefined;
      },
    });
    pi.entries.push(
      ...closedTopicEvents("t1", "Old", now - 901_000).map(data => ({ customType: EVENT_TYPE, data })),
    );
    await pi.handlers.get("session_start")!({}, fake.ctx);
    await pi.handlers.get("agent_start")!({}, fake.ctx);
    await pi.handlers.get("message_end")!(
      {
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Should I?" }],
          usage: { input: 10, output: 20, cacheWrite: 0, cacheRead: 0, cost: { total: 0 }, reasoningTokens: 0 },
          stopReason: "stop",
        },
      },
      fake.ctx,
    );
    await pi.handlers.get("agent_end")!({}, fake.ctx);
    await sideDone.promise;
    for (let step = 0; step < 20; step += 1) await Promise.resolve();
    expect(retentionEvents(pi)).toHaveLength(0);
  });

  test("/viboard prune reports usage and modes, trimming refreshes the conversation", async () => {
    let settings: Record<string, unknown> = { ...DISABLED };
    const now = Date.now();
    const board = await openBoard({
      settings: async () => settings,
      seed: (pi, fake) =>
        seedEvents(pi, fake, [
          ...closedTopicEvents("t1", "Old", now - 901_000),
          ...longThreadEvents("t2", 101, now - 5_000),
        ]),
    });
    try {
      const { pi, deps, view } = board;
      view.reveal("t2", "conversation");
      settings = { ...DISABLED, closedThreadRetentionSeconds: 1, threadMessageRetention: 100 };
      await deps.viBoardCommand!("/viboard prune bogus", "t2");
      let frame = frameText(view);
      expect(frame).toContain("usage: /viboard prune [closed|messages|all].");
      expect(retentionEvents(pi)).toHaveLength(0);

      await deps.viBoardCommand!("/viboard prune closed", "t2");
      expect(retentionEvents(pi, "prune")).toHaveLength(1);
      expect(retentionEvents(pi, "trim")).toHaveLength(0);
      expect(deps.board().threads.has("t1")).toBe(false);
      expect(deps.board().threads.get("t2")!.messages).toHaveLength(101);
      frame = frameText(view);
      expect(frame).toContain("pruned 1 closed thread; trimmed 0 rows (0 threads)");

      expect(await deps.viBoardCommand!("/prune messages", "t2")).toBe(true);
      expect(deps.board().threads.get("t2")!.messages).toHaveLength(80);
      frame = frameText(view);
      expect(frame).toContain("pruned 0 closed threads; trimmed 21 rows (1 thread)");
      expect(frame).toContain("row 100");
      expect(frame).not.toContain("row 001");
    } finally {
      await board.close();
    }
  });

  test("/viboard prune with no argument runs both prunes and trims", async () => {
    let settings: Record<string, unknown> = { ...DISABLED };
    const now = Date.now();
    const board = await openBoard({
      settings: async () => settings,
      seed: (pi, fake) =>
        seedEvents(pi, fake, [
          ...closedTopicEvents("t1", "Old", now - 901_000),
          ...longThreadEvents("t2", 101, now - 5_000),
        ]),
    });
    try {
      const { pi, deps, view } = board;
      view.reveal("t2", "conversation");
      settings = { ...DISABLED, closedThreadRetentionSeconds: 1, threadMessageRetention: 100 };
      await deps.viBoardCommand!("/viboard prune", "t2");
      expect(retentionEvents(pi, "prune")).toHaveLength(1);
      expect(retentionEvents(pi, "trim")).toHaveLength(1);
      const frame = frameText(view);
      expect(frame).toContain("pruned 1 closed thread; trimmed 21 rows (1 thread)");
      // Explicit `all` and a repeated pass are idempotent: nothing new qualifies.
      const before = retentionEvents(pi).length;
      await deps.viBoardCommand!("/viboard prune all", "t2");
      expect(retentionEvents(pi)).toHaveLength(before);
      expect(frameText(view)).toContain("pruned 0 closed threads; trimmed 0 rows (0 threads)");
    } finally {
      await board.close();
    }
  });

  test("host /viboard prune prunes with the board closed and notifies usage", async () => {
    let settings: Record<string, unknown> = { ...DISABLED };
    const now = Date.now();
    const { pi, fake, command } = setup({ settings: async () => settings });
    pi.entries.push(
      ...closedTopicEvents("t1", "Old", now - 901_000).map(data => ({ customType: EVENT_TYPE, data })),
      ...longThreadEvents("t2", 101, now - 5_000).map(data => ({ customType: EVENT_TYPE, data })),
    );
    await pi.handlers.get("session_start")!({}, fake.ctx);
    settings = { ...DISABLED, closedThreadRetentionSeconds: 1, threadMessageRetention: 100 };
    await command.handler("prune closed", fake.ctx);
    expect(fake.notes.some(note => note.message.includes("pruned 1 closed thread"))).toBe(true);
    expect(retentionEvents(pi, "prune")).toHaveLength(1);
    expect(retentionEvents(pi, "trim")).toHaveLength(0);
    const before = retentionEvents(pi).length;
    await command.handler("prune weird", fake.ctx);
    expect(fake.notes.some(note => note.message.includes("usage: /viboard prune"))).toBe(true);
    expect(retentionEvents(pi)).toHaveLength(before);
  });

  test("host /viboard prune runs without TUI or vibe mode", async () => {
    const cases = [
      { args: "prune", hasUI: false, mode: "rpc" as const, pruned: 1, trimmed: 1 },
      { args: "prune closed", hasUI: false, mode: "rpc" as const, pruned: 1, trimmed: 0 },
      { args: "prune messages", hasUI: false, mode: "rpc" as const, pruned: 0, trimmed: 1 },
      { args: "prune closed", hasUI: true, mode: "tui" as const, pruned: 1, trimmed: 0 },
    ];
    for (const { args, hasUI, mode, pruned, trimmed } of cases) {
      let settings: Record<string, unknown> = { ...DISABLED };
      const now = Date.now();
      const { pi, fake, command } = setup({
        settings: async () => settings,
        hasUI,
        mode,
        vibe: false,
      });
      await seedEvents(pi, fake, [
        ...closedTopicEvents("t1", "Old", now - 901_000),
        ...longThreadEvents("t2", 101, now - 5_000),
      ]);
      settings = { ...DISABLED, closedThreadRetentionSeconds: 1, threadMessageRetention: 100 };
      await command.handler(args, fake.ctx);
      expect(retentionEvents(pi, "prune")).toHaveLength(pruned);
      expect(retentionEvents(pi, "trim")).toHaveLength(trimmed);
      expect(
        fake.modeSetCalls.filter(call => call.mode === "vibe" && call.action === "enter"),
      ).toHaveLength(0);
      expect(fake.notes.some(note => note.message.includes("interactive TUI"))).toBe(false);
      const rebuilt = rebuildBoard(fake.ctx.sessionManager.getBranch());
      expect(rebuilt.threads.has("t1")).toBe(pruned === 0);
      expect(rebuilt.threads.get("t2")!.messages).toHaveLength(trimmed === 1 ? 80 : 101);
    }
  });

  test("host /viboard prune keeps the main-session refusal for subagents", async () => {
    let settings: Record<string, unknown> = { ...DISABLED };
    const now = Date.now();
    const { pi, fake } = setup({ settings: async () => settings });
    await seedEvents(pi, fake, closedTopicEvents("t1", "Old", now - 901_000));
    settings = { ...DISABLED, closedThreadRetentionSeconds: 1 };
    const sub = fakeCtx(pi, { kind: "sub", hasUI: false, mode: "rpc", vibe: false });
    await pi.commands.get("viboard")!.handler("prune", sub.ctx);
    expect(sub.notes).toEqual([
      { message: "ViBoard: the board belongs to the top-level session.", type: "warning" },
    ]);
    expect(retentionEvents(pi)).toHaveLength(0);
    expect(sub.modeSetCalls).toHaveLength(0);
  });
});

describe("pane shapes (extension)", () => {
  const press = (view: BoardView, row: number, col: number, button = 0): void => {
    view.handleInput(`\x1b[<${button};${col + 1};${row + 1}M`);
  };
  const release = (view: BoardView, row: number, col: number, button = 0): void => {
    view.handleInput(`\x1b[<${button};${col + 1};${row + 1}m`);
  };
  const dividerCol = (view: BoardView, width = 120): number => plain(view.render(width)[0]!).indexOf("┬");
  const shapeEntries = (pi: FakePi) =>
    pi.entries
      .filter(entry => entry.customType === PANE_SHAPE_TYPE)
      .map(entry => entry.data as { v: number; id: string; shape: PaneShape | null; at: number });
  const seedTwoTopics = async (pi: FakePi, fake: FakeCtx): Promise<void> => {
    pi.entries.push(
      { customType: EVENT_TYPE, data: { v: 1, kind: "open", id: "t1", title: "One", text: "first", at: 10 } },
      { customType: EVENT_TYPE, data: { v: 1, kind: "open", id: "t2", title: "Two", text: "second", at: 20 } },
    );
    await pi.handlers.get("session_start")!({}, fake.ctx);
  };

  test("a divider drag appends one pane shape entry, writes no board event, and a reopen restores it", async () => {
    const first = await openBoard({ seed: seedTwoTopics });
    let stored: Array<{ customType: string; data: unknown }>;
    try {
      const { pi, deps, view } = first;
      view.reveal("t1", "threads");
      const boardEvents = pi.entries.filter(entry => entry.customType === EVENT_TYPE).length;
      expect(dividerCol(view)).toBe(41);
      press(view, 2, 41);
      view.handleInput("\x1b[<32;72;3M");
      release(view, 2, 71);
      const entries = shapeEntries(pi);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        v: 1,
        id: "t1",
        shape: { leftColumnPercent: 59.75, threadsPercent: 67, conversationPercent: 67 },
      });
      expect(deps.paneShapes!().get("t1")).toEqual({
        leftColumnPercent: 59.75,
        threadsPercent: 67,
        conversationPercent: 67,
      });
      expect(pi.entries.filter(entry => entry.customType === EVENT_TYPE)).toHaveLength(boardEvents);
      stored = pi.entries.map(entry => ({ customType: entry.customType, data: entry.data }));
    } finally {
      await first.close();
    }
    const reopened = await openBoard({
      seed: async (pi, fake) => {
        pi.entries.push(...stored);
        await pi.handlers.get("session_start")!({}, fake.ctx);
      },
    });
    try {
      reopened.view.reveal("t1", "threads");
      expect(dividerCol(reopened.view)).toBe(71);
    } finally {
      await reopened.close();
    }
  });

  test("switching threads persists and restores each thread's shape", async () => {
    const { pi, view, close } = await openBoard({ seed: seedTwoTopics });
    try {
      view.reveal("t1", "threads");
      view.render(120);
      press(view, 2, 41);
      view.handleInput("\x1b[<32;72;3M");
      release(view, 2, 71);
      view.reveal("t2", "threads");
      expect(dividerCol(view)).toBe(41);
      press(view, 2, 41);
      view.handleInput("\x1b[<32;52;3M");
      release(view, 2, 51);
      expect(shapeEntries(pi)).toHaveLength(2);
      expect(shapeEntries(pi)[1]!.shape).toEqual({
        leftColumnPercent: 42.8,
        threadsPercent: 67,
        conversationPercent: 67,
      });
      view.reveal("t1", "threads");
      expect(dividerCol(view)).toBe(71);
      view.reveal("t2", "threads");
      expect(dividerCol(view)).toBe(51);
    } finally {
      await close();
    }
  });

  test("frame double-click reset appends a null shape and preserves other threads", async () => {
    const { pi, deps, view, close } = await openBoard({
      seed: async (pi, fake) => {
        pi.entries.push(
          { customType: EVENT_TYPE, data: { v: 1, kind: "open", id: "t1", title: "One", text: "first", at: 10 } },
          { customType: EVENT_TYPE, data: { v: 1, kind: "open", id: "t2", title: "Two", text: "second", at: 20 } },
          {
            customType: PANE_SHAPE_TYPE,
            data: { v: 1, id: "t1", shape: { leftColumnPercent: 55, threadsPercent: 50, conversationPercent: 50 }, at: 30 },
          },
          {
            customType: PANE_SHAPE_TYPE,
            data: { v: 1, id: "t2", shape: { leftColumnPercent: 45, threadsPercent: 50, conversationPercent: 50 }, at: 31 },
          },
        );
        await pi.handlers.get("session_start")!({}, fake.ctx);
      },
    });
    try {
      view.reveal("t1", "threads");
      expect(dividerCol(view)).toBe(65);
      press(view, 2, 65);
      release(view, 2, 65);
      press(view, 2, 65);
      release(view, 2, 65);
      const entries = shapeEntries(pi);
      expect(entries.at(-1)).toMatchObject({ v: 1, id: "t1", shape: null });
      expect(deps.paneShapes!().has("t1")).toBe(false);
      expect(deps.paneShapes!().get("t2")).toEqual({
        leftColumnPercent: 45,
        threadsPercent: 50,
        conversationPercent: 50,
      });
      expect(dividerCol(view)).toBe(41);
      expect(view.selectedThreadId).toBe("t1");
      // Resetting an already-unsaved, baseline thread writes nothing more.
      const written = shapeEntries(pi).length;
      press(view, 2, 41);
      release(view, 2, 41);
      press(view, 2, 41);
      release(view, 2, 41);
      expect(shapeEntries(pi)).toHaveLength(written);
    } finally {
      await close();
    }
  });

  test("reload rebuilds shapes from the branch, drops missing ids, keeps the mirror sentinel, and ignores malformed entries", async () => {
    const shape = (left: number): PaneShape => ({ leftColumnPercent: left, threadsPercent: 50, conversationPercent: 50 });
    const { deps, close } = await openBoard({
      seed: async (pi, fake) => {
        pi.entries.push(
          { customType: EVENT_TYPE, data: { v: 1, kind: "open", id: "t1", title: "One", text: "first", at: 10 } },
          { customType: EVENT_TYPE, data: { v: 1, kind: "open", id: "t2", title: "Two", text: "second", at: 20 } },
          { customType: PANE_SHAPE_TYPE, data: { v: 1, id: "t1", shape: shape(55), at: 30 } },
          { customType: PANE_SHAPE_TYPE, data: { v: 1, id: "t99", shape: shape(45), at: 31 } },
          { customType: PANE_SHAPE_TYPE, data: { v: 1, id: PANE_SHAPE_MIRROR_KEY, shape: shape(60), at: 32 } },
          { customType: PANE_SHAPE_TYPE, data: { v: 1, id: "bad", shape: shape(40), at: 33 } },
          {
            customType: PANE_SHAPE_TYPE,
            data: { v: 1, id: "t2", shape: { leftColumnPercent: 95, threadsPercent: 50, conversationPercent: 50 }, at: 34 },
          },
        );
        await pi.handlers.get("session_start")!({}, fake.ctx);
      },
    });
    try {
      expect(deps.paneShapes!().get("t1")).toEqual(shape(55));
      expect(deps.paneShapes!().get(PANE_SHAPE_MIRROR_KEY)).toEqual(shape(60));
      expect(deps.paneShapes!().has("t99")).toBe(false);
      expect(deps.paneShapes!().has("bad")).toBe(false);
      expect(deps.paneShapes!().has("t2")).toBe(false);
    } finally {
      await close();
    }
  });

  test("prune cleanup drops pruned thread shapes but never the mirror sentinel", async () => {
    const now = Date.now();
    let settings: Record<string, unknown> = {
      closedThreadRetentionSeconds: 0,
      closedThreadRetentionMax: 0,
      threadMessageRetention: 0,
    };
    const shape = (left: number): PaneShape => ({ leftColumnPercent: left, threadsPercent: 50, conversationPercent: 50 });
    const board = await openBoard({
      settings: async () => settings,
      seed: async (pi, fake) => {
        pi.entries.push(
          { customType: EVENT_TYPE, data: { v: 1, kind: "open", id: "t1", title: "Old", text: "first", at: now - 902_000 } },
          { customType: EVENT_TYPE, data: { v: 1, kind: "close", id: "t1", at: now - 901_000 } },
          { customType: EVENT_TYPE, data: { v: 1, kind: "open", id: "t2", title: "Live", text: "second", at: now - 5_000 } },
          { customType: PANE_SHAPE_TYPE, data: { v: 1, id: "t1", shape: shape(55), at: now - 900_000 } },
          { customType: PANE_SHAPE_TYPE, data: { v: 1, id: "t2", shape: shape(45), at: now - 4_000 } },
          { customType: PANE_SHAPE_TYPE, data: { v: 1, id: PANE_SHAPE_MIRROR_KEY, shape: shape(60), at: now - 3_000 } },
        );
        await pi.handlers.get("session_start")!({}, fake.ctx);
      },
    });
    try {
      const { deps, view } = board;
      expect(deps.paneShapes!().has("t1")).toBe(true);
      view.reveal("t2", "threads");
      settings = { ...settings, closedThreadRetentionSeconds: 1, closedThreadRetentionMax: 1 };
      await deps.viBoardCommand!("/viboard prune closed", "t2");
      expect(deps.board().threads.has("t1")).toBe(false);
      expect(deps.paneShapes!().has("t1")).toBe(false);
      expect(deps.paneShapes!().get("t2")).toEqual(shape(45));
      expect(deps.paneShapes!().get(PANE_SHAPE_MIRROR_KEY)).toEqual(shape(60));
    } finally {
      await board.close();
    }
  });

  test("a reload refreshes an open board's ratios and flushes the outgoing dirty shape first", async () => {
    const board = await openBoard({
      seed: async (pi, fake) => {
        pi.entries.push(
          { customType: EVENT_TYPE, data: { v: 1, kind: "open", id: "t1", title: "One", text: "first", at: 10 } },
          {
            customType: PANE_SHAPE_TYPE,
            data: { v: 1, id: "t1", shape: { leftColumnPercent: 50, threadsPercent: 50, conversationPercent: 50 }, at: 20 },
          },
        );
        await pi.handlers.get("session_start")!({}, fake.ctx);
      },
    });
    try {
      const { pi, deps, view, fake } = board;
      view.reveal("t1", "threads");
      expect(dividerCol(view)).toBe(60);
      press(view, 2, 60);
      view.handleInput("\x1b[<32;72;3M");
      pi.entries.push({
        customType: PANE_SHAPE_TYPE,
        data: { v: 1, id: "t1", shape: { leftColumnPercent: 45, threadsPercent: 55, conversationPercent: 60 }, at: 30 },
      });
      const before = pi.entries.length;
      await pi.handlers.get("session_branch")!({}, fake.ctx);
      const appended = pi.entries.slice(before).map(entry => entry.data as { id?: string; shape?: PaneShape | null });
      expect(appended.some(data => data.id === "t1" && data.shape?.leftColumnPercent === 59.75)).toBe(true);
      expect(deps.paneShapes!().get("t1")).toEqual({
        leftColumnPercent: 45,
        threadsPercent: 55,
        conversationPercent: 60,
      });
      expect(dividerCol(view)).toBe(54);
    } finally {
      await board.close();
    }
  });

  test("an append failure logs a warning and keeps the live shape map", async () => {
    const { pi, deps, view, close } = await openBoard({ seed: seedTwoTopics });
    try {
      view.reveal("t1", "threads");
      view.render(120);
      pi.appendError = new Error("disk full");
      press(view, 2, 41);
      view.handleInput("\x1b[<32;72;3M");
      release(view, 2, 71);
      expect(pi.logger.warn.some(line => line.includes("could not save the pane shape"))).toBe(true);
      expect(deps.paneShapes!().get("t1")).toEqual({
        leftColumnPercent: 59.75,
        threadsPercent: 67,
        conversationPercent: 67,
      });
      expect(shapeEntries(pi)).toHaveLength(0);
    } finally {
      pi.appendError = undefined;
      await close();
    }
  });
});

describe("QUESTION threads", () => {
  const QUESTION_FORM = [
    "<form>",
    "<p>Which database?</p>",
    '<label><input type="radio" name="db" value="sqlite"> SQLite</label>',
    '<label><input type="radio" name="db" value="postgres"> Postgres</label>',
    "</form>",
  ].join("");
  const eventsOf = (pi: FakePi): StoredEvent[] => pi.entries.map(entry => entry.data as StoredEvent);
  const drain = async (): Promise<void> => {
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
  };
  const openQuestionBoard = async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: async (pi, fake) => {
        await viboardTool(pi).execute(
          "open",
          { action: "open", title: "Storage", text: "Which?", html: QUESTION_FORM },
          undefined,
          undefined,
          fake.ctx,
        );
      },
    });
    const tool = viboardTool(pi);
    const opened = deps.openQuestion!({
      parentId: "t1",
      field: "db",
      label: "Which database?",
      text: "why",
      entered: true,
    });
    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error(opened.error);
    return { pi, fake, deps, tool, close, questionId: opened.id };
  };
  const postCloseRequest = async (
    tool: FakeTool,
    fake: FakeCtx,
    id: string,
    answer = "postgres",
  ): Promise<void> => {
    const result = await tool.execute("close", { action: "close", thread: id, answer }, undefined, undefined, fake.ctx);
    expect(result.details.error).toBeUndefined();
    expect(result.content[0]!.text).toBe(formatQuestionCloseRequestResult(id));
  };

  test("empty-field discuss queues an automated Operator prompt the Director answers", async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: async (pi, fake) => {
        await viboardTool(pi).execute(
          "open",
          { action: "open", title: "Storage", text: "Which?", html: QUESTION_FORM },
          undefined,
          undefined,
          fake.ctx,
        );
      },
    });
    const tool = viboardTool(pi);
    try {
      // A plain Director run holds the queued prompt until its next yield.
      await pi.handlers.get("agent_start")!({}, fake.ctx);
      const opened = deps.openQuestion!({
        parentId: "t1",
        field: "db",
        label: "Which database?",
        text: "",
        entered: false,
      });
      expect(opened.ok).toBe(true);
      if (!opened.ok) throw new Error(opened.error);
      const thread = deps.board().threads.get(opened.id)!;
      expect(thread.messages).toEqual([{ author: "director", text: "Which database?", at: expect.any(Number) }]);
      expect(awaitingOperator(thread)).toBe(true);
      // The prompt is queued, not committed: recall/ship skip it and close waits.
      expect(deps.queueHint!(opened.id)).toBeUndefined();
      expect(deps.recallQueued!(opened.id)).toBeUndefined();
      expect(await deps.shipQueued!(opened.id)).toBeUndefined();
      const refused = await tool.execute(
        "c1",
        { action: "close", thread: opened.id, answer: "postgres" },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(refused.details).toMatchObject({ action: "close", id: opened.id, error: "pending" });
      expect(refused.content[0]!.text).toContain("queued input");
      // A second discuss on the same field still refuses as already open without another prompt.
      const duplicate = deps.openQuestion!({
        parentId: "t1",
        field: "db",
        label: "Which database?",
        text: "",
        entered: false,
      });
      expect(duplicate.ok).toBe(false);
      if (!duplicate.ok) expect(duplicate.error).toContain("already open");
      expect(pi.sent.filter(entry => entry.text.includes(QUESTION_EMPTY_PROMPT_TEXT))).toEqual([]);
      await pi.handlers.get("agent_end")!({}, fake.ctx);
      await drain();
      expect(thread.messages).toHaveLength(2);
      const prompt = thread.messages[1]!;
      expect(prompt).toMatchObject({
        author: "operator",
        text: QUESTION_EMPTY_PROMPT_TEXT,
        automated: true,
      });
      expect(prompt.data).toBeUndefined();
      expect(prompt.notice).toBeUndefined();
      expect(awaitingOperator(thread)).toBe(false);
      expect(lastReplyMessage(thread)).toBe(prompt);
      expect(pi.sent.filter(entry => entry.text.includes(QUESTION_EMPTY_PROMPT_TEXT))).toEqual([
        expect.objectContaining({ text: formatReplyMessage(thread, QUESTION_EMPTY_PROMPT_TEXT) }),
      ]);
      expect(pi.sent.at(-1)!.text).toContain(`[ViBoard thread ${opened.id}]`);
      expect(pi.entries.filter(entry => entry.customType === DRAFT_TYPE)).toEqual([]);
      expect(eventsOf(pi).at(-1)).toMatchObject({
        kind: "reply",
        id: opened.id,
        text: QUESTION_EMPTY_PROMPT_TEXT,
        automated: true,
      });
      expect(eventsOf(pi).at(-1)).not.toHaveProperty("data");
      expect(eventsOf(pi).at(-1)).not.toHaveProperty("notice");
      const rebuilt = rebuildBoard(fake.ctx.sessionManager.getBranch());
      expect(rebuilt.threads.get(opened.id)!.messages[1]).toMatchObject({
        author: "operator",
        text: QUESTION_EMPTY_PROMPT_TEXT,
        automated: true,
      });
      // The automated row arms no operator acknowledgment prompt.
      await pi.handlers.get("before_agent_start")!({ ...startEvent, systemPrompt: [] }, fake.ctx);
      const tail = (await pi.handlers.get("context")!({ type: "context", messages: [] }, fake.ctx)) as
        | { messages: Array<{ content?: unknown }> }
        | undefined;
      expect((tail?.messages.at(-1)?.content as string | undefined) ?? "").not.toContain(VIBOARD_ACK_PROMPT_MARKER);
      // Once delivered, the director can post its close request.
      const posted = await tool.execute(
        "c2",
        { action: "close", thread: opened.id, answer: "postgres" },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(posted.details.error).toBeUndefined();
      expect(posted.content[0]!.text).toBe(formatQuestionCloseRequestResult(opened.id));
    } finally {
      await close();
    }
  });

  test("prefilled field text still prompts when the operator entered nothing and keeps the draft", async () => {
    const form = [
      "<form><p>Notes</p>",
      '<label>Notes <input type="text" name="notes" value="prefilled"></label>',
      "</form>",
    ].join("");
    const { pi, fake, deps, close } = await openBoard({
      seed: async (pi, fake) => {
        await viboardTool(pi).execute(
          "open",
          { action: "open", title: "Notes", text: "Which?", html: form },
          undefined,
          undefined,
          fake.ctx,
        );
      },
    });
    try {
      const opened = deps.openQuestion!({
        parentId: "t1",
        field: "notes",
        label: "Notes",
        text: "prefilled",
        entered: false,
      });
      expect(opened.ok).toBe(true);
      if (!opened.ok) throw new Error(opened.error);
      await drain();
      const thread = deps.board().threads.get(opened.id)!;
      expect(thread.messages).toMatchObject([
        { author: "director", text: "Notes" },
        { author: "operator", text: QUESTION_EMPTY_PROMPT_TEXT, automated: true },
      ]);
      expect(thread.messages).toHaveLength(2);
      expect(pi.entries.filter(entry => entry.customType === DRAFT_TYPE).map(entry => entry.data)).toContainEqual(
        expect.objectContaining({ id: opened.id, text: "prefilled" }),
      );
      expect(pi.sent.some(entry => entry.text === formatReplyMessage(thread, QUESTION_EMPTY_PROMPT_TEXT))).toBe(
        true,
      );
    } finally {
      await close();
    }
  });

  test("viboard_close on a QUESTION needs a proposed answer and posts a close request, never a close", async () => {
    const { pi, fake, deps, tool, close, questionId } = await openQuestionBoard();
    try {
      expect(deps.board().threads.get(questionId)!.kind).toBe("question");
      const before = pi.entries.length;
      const missing = await tool.execute(
        "c0",
        { action: "close", thread: questionId },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(missing.details).toMatchObject({ action: "close", id: questionId, error: "answer required" });
      expect(missing.content[0]!.text).toBe(
        "ViBoard: a QUESTION thread close request needs answer: the proposed answer for the linked field.",
      );
      const blank = await tool.execute(
        "c1",
        { action: "close", thread: questionId, answer: "   " },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(blank.details).toMatchObject({ error: "answer required" });
      const oversize = await tool.execute(
        "c2",
        { action: "close", thread: questionId, answer: "x".repeat(MAX_PROPOSED_ANSWER + 1) },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(oversize.details).toMatchObject({ error: "answer required" });
      expect(pi.entries).toHaveLength(before);

      const posted = await tool.execute(
        "c3",
        { action: "close", thread: questionId, answer: '  <postgres & "yes">  ' },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(posted.details.error).toBeUndefined();
      expect(posted.details).toMatchObject({ action: "close", id: questionId });
      expect(posted.content[0]!.text).toBe(formatQuestionCloseRequestResult(questionId));
      const thread = deps.board().threads.get(questionId)!;
      expect(thread.status).toBe("open");
      expect(activeFormMessage(thread)?.proposedAnswer).toBe('<postgres & "yes">');
      expect(eventsOf(pi).filter(event => event.kind === "close")).toEqual([]);
      const stored = eventsOf(pi).at(-1)!;
      expect(stored).toMatchObject({
        kind: "post",
        id: questionId,
        text: QUESTION_CLOSE_REQUEST_TEXT,
        closeRequest: true,
        proposedAnswer: '<postgres & "yes">',
      });
      expect(stored.html).toContain("&lt;postgres &amp; &quot;yes&quot;&gt;");
      // A second request while the first is pending is refused.
      const pending = await tool.execute(
        "c4",
        { action: "close", thread: questionId, answer: "other" },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(pending.details).toMatchObject({ action: "close", id: questionId, error: "pending" });
      expect(pending.content[0]!.text).toContain("already has a pending close request");

      // Non-QUESTION close stays unchanged even when answer is supplied.
      const opened = await tool.execute(
        "o2",
        { action: "open", title: "Settled", text: "done" },
        undefined,
        undefined,
        fake.ctx,
      );
      const normalId = opened.details.id!;
      expect(normalId).not.toBe(questionId);
      const normal = await tool.execute(
        "c5",
        { action: "close", thread: normalId, answer: "ignored" },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(normal.content[0]!.text).toBe(formatCloseRequestResult(normalId));
      const normalEvent = eventsOf(pi).at(-1)!;
      expect(normalEvent).toMatchObject({ kind: "post", id: normalId, text: CLOSE_REQUEST_TEXT, closeRequest: true });
      expect(normalEvent.proposedAnswer).toBeUndefined();
    } finally {
      await close();
    }
  });

  test("Ctrl-r never direct-closes a QUESTION and queued input holds a close request", async () => {
    const { pi, fake, deps, tool, close, questionId } = await openQuestionBoard();
    try {
      expect(await deps.sendReply(questionId, REVIEW_REQUEST)).toEqual({ ok: true });
      await drain();
      expect(operatorRequestedClose(deps.board().threads.get(questionId)!)).toBe(true);
      const requested = await tool.execute(
        "c1",
        { action: "close", thread: questionId, answer: "postgres" },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(requested.details.error).toBeUndefined();
      expect(requested.content[0]!.text).toBe(formatQuestionCloseRequestResult(questionId));
      expect(deps.board().threads.get(questionId)!.status).toBe("open");
      expect(eventsOf(pi).filter(event => event.kind === "close")).toEqual([]);
    } finally {
      await close();
    }

    // Queued operator input waits before a QUESTION close request can post.
    const queued = await openQuestionBoard();
    try {
      await queued.pi.handlers.get("agent_start")!({}, queued.fake.ctx);
      expect(await queued.deps.sendReply(queued.questionId, "held input")).toEqual({ ok: true });
      const before = queued.pi.entries.length;
      const refused = await queued.tool.execute(
        "c1",
        { action: "close", thread: queued.questionId, answer: "postgres" },
        undefined,
        undefined,
        queued.fake.ctx,
      );
      expect(refused.details).toMatchObject({ action: "close", id: queued.questionId, error: "pending" });
      expect(refused.content[0]!.text).toContain("queued input");
      expect(queued.pi.entries).toHaveLength(before);
      await queued.pi.handlers.get("agent_end")!({}, queued.fake.ctx);
      await drain();
    } finally {
      await queued.close();
    }
  });

  test("accept stores the reply, closes with closeAnswer, and backfills the parent link", async () => {
    const { pi, fake, deps, tool, close, questionId } = await openQuestionBoard();
    try {
      await postCloseRequest(tool, fake, questionId);
      expect(await deps.sendForm(questionId, { close_request: "close", clarification: "" })).toEqual({ ok: true });
      await drain();
      const thread = deps.board().threads.get(questionId)!;
      expect(thread.status).toBe("closed");
      expect(thread.closeAnswer).toBe("postgres");
      const events = eventsOf(pi).filter(event => event.id === questionId);
      expect(events.slice(-2)).toMatchObject([
        { kind: "reply", text: "Accepted the proposed answer.", data: { close_request: "close", clarification: "" } },
        { kind: "close", closeAnswer: "postgres" },
      ]);
      expect(pi.sent.at(-1)!.text).toContain("Accepted the proposed answer.");
      expect(questionLinksFor(deps.board(), "t1")[0]).toMatchObject({ id: questionId, answer: "postgres" });
      const rebuilt = rebuildBoard(fake.ctx.sessionManager.getBranch());
      expect(rebuilt.threads.get(questionId)).toMatchObject({ status: "closed", closeAnswer: "postgres" });
      expect(questionLinksFor(rebuilt, "t1")[0]!.answer).toBe("postgres");
    } finally {
      await close();
    }
  });

  test("keep requires clarification, stays open, delivers it, and a second proposal can be accepted", async () => {
    const { pi, fake, deps, tool, close, questionId } = await openQuestionBoard();
    try {
      await postCloseRequest(tool, fake, questionId);
      const blankKeep = await deps.sendForm(questionId, { close_request: "keep" });
      expect(blankKeep.ok).toBe(false);
      if (!blankKeep.ok) expect(blankKeep.error).toContain("clarification");
      const tooLong = await deps.sendForm(questionId, {
        close_request: "keep",
        clarification: "x".repeat(4_001),
      });
      expect(tooLong.ok).toBe(false);
      const keep = await deps.sendForm(questionId, {
        close_request: "keep",
        clarification: "still unsure",
      });
      expect(keep).toEqual({ ok: true });
      await drain();
      let thread = deps.board().threads.get(questionId)!;
      expect(thread.status).toBe("open");
      expect(thread.closeAnswer).toBeUndefined();
      expect(activeFormMessage(thread)).toBeUndefined();
      expect(eventsOf(pi).filter(event => event.kind === "close" && event.id === questionId)).toEqual([]);
      expect(pi.sent.at(-1)!.text).toContain("Rejected the proposed answer: still unsure");
      expect(questionLinksFor(deps.board(), "t1")[0]!.answer).toBeUndefined();
      // The director can propose again; accepting the second proposal closes with that answer.
      await postCloseRequest(tool, fake, questionId, "sqlite");
      expect(await deps.sendForm(questionId, { close_request: "close", clarification: "" })).toEqual({ ok: true });
      await drain();
      thread = deps.board().threads.get(questionId)!;
      expect(thread.status).toBe("closed");
      expect(thread.closeAnswer).toBe("sqlite");
    } finally {
      await close();
    }
  });

  test("a QUESTION accepts a director form, opens nested QUESTIONs, blocks Submit until they close, and refuses prose questions", async () => {
    const { pi, fake, deps, tool, close, questionId } = await openQuestionBoard();
    try {
      const formHtml = '<form><p>Notes</p><label><input type="text" name="notes"></label></form>';
      const posted = await tool.execute(
        "p1",
        { action: "post", thread: questionId, text: "Next?", html: formHtml },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(posted.details.error).toBeUndefined();
      expect(activeFormMessage(deps.board().threads.get(questionId)!)).toBeDefined();
      const beforeProse = pi.entries.length;
      const prose = await tool.execute(
        "p2",
        { action: "post", thread: questionId, text: "Still unsure?" },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(prose.details).toMatchObject({ action: "post", id: questionId, error: "form required" });
      expect(pi.entries).toHaveLength(beforeProse);

      const nested = deps.openQuestion!({
        parentId: questionId,
        field: "notes",
        label: "Notes",
        text: "detail",
        entered: true,
      });
      expect(nested.ok).toBe(true);
      if (!nested.ok) throw new Error(nested.error);
      const duplicate = deps.openQuestion!({
        parentId: questionId,
        field: "notes",
        label: "Notes",
        text: "",
        entered: false,
      });
      expect(duplicate.ok).toBe(false);
      if (!duplicate.ok) expect(duplicate.error).toContain("already open");

      const blocked = await deps.sendForm(questionId, { notes: "done" });
      expect(blocked).toEqual({
        ok: false,
        error: `ViBoard: wait for [${nested.id}] QUESTION to close before submitting this form.`,
      });
      await postCloseRequest(tool, fake, nested.id, "resolved");
      expect(await deps.sendForm(nested.id, { close_request: "close", clarification: "" })).toEqual({ ok: true });
      await drain();
      expect(deps.board().threads.get(nested.id)!.status).toBe("closed");
      expect(await deps.sendForm(questionId, { notes: "done" })).toEqual({ ok: true });
      await drain();
      expect(deps.board().threads.get(questionId)!.messages.at(-1)).toMatchObject({
        author: "operator",
        data: { notes: "done" },
      });
    } finally {
      await close();
    }
  });

  test("openQuestion validates the parent, active form, duplicate field and draft persistence", async () => {
    const { pi, fake, deps, tool, close, questionId } = await openQuestionBoard();
    try {
      expect(questionId).not.toBe("t1");
      expect(pi.entries.some(entry => entry.customType === DRAFT_TYPE)).toBe(true);
      const duplicate = deps.openQuestion!({
        parentId: "t1",
        field: "db",
        label: "Which database?",
        text: "",
        entered: false,
      });
      expect(duplicate.ok).toBe(false);
      if (!duplicate.ok) expect(duplicate.error).toContain("already open");
      // A closed parent refuses a question, and a plain thread without a form refuses too.
      const opened = await tool.execute(
        "o2",
        { action: "open", title: "NoForm", text: "plain" },
        undefined,
        undefined,
        fake.ctx,
      );
      const noForm = deps.openQuestion!({
        parentId: opened.details.id!,
        field: "x",
        label: "X",
        text: "",
        entered: false,
      });
      expect(noForm.ok).toBe(false);
      if (!noForm.ok) expect(noForm.error).toContain("no active form");
      const badField = deps.openQuestion!({
        parentId: "t1",
        field: "",
        label: "X",
        text: "",
        entered: false,
      });
      expect(badField.ok).toBe(false);
      const emptyLabel = deps.openQuestion!({
        parentId: "t1",
        field: "other",
        label: "   ",
        text: "",
        entered: false,
      });
      expect(emptyLabel.ok).toBe(false);
      if (!emptyLabel.ok) expect(emptyLabel.error).toContain(`1-${MAX_QUESTION_LABEL}`);
      const longLabel = deps.openQuestion!({
        parentId: "t1",
        field: "other",
        label: "x".repeat(MAX_QUESTION_LABEL + 1),
        text: "",
        entered: false,
      });
      expect(longLabel.ok).toBe(false);
      if (!longLabel.ok) expect(longLabel.error).toContain(`1-${MAX_QUESTION_LABEL}`);
    } finally {
      await close();
    }
  });

  test("openQuestion seeds the complete field question as the Director row and keeps typed text only as the draft", async () => {
    const { pi, fake, deps, close, questionId } = await openQuestionBoard();
    try {
      const thread = deps.board().threads.get(questionId)!;
      expect(thread.messages).toHaveLength(1);
      expect(thread.messages[0]).toMatchObject({ author: "director", text: "Which database?" });
      const drafts = pi.entries.filter(entry => entry.customType === DRAFT_TYPE).map(entry => entry.data);
      expect(drafts).toContainEqual(expect.objectContaining({ id: questionId, text: "why" }));
      expect(thread.messages.some(message => message.text === "why")).toBe(false);
      const label = `Which database should the shared staging cluster use for the migration? ${"x".repeat(160)}`;
      const long = deps.openQuestion!({
        parentId: "t1",
        field: "other",
        label,
        text: "",
        entered: false,
      });
      expect(long.ok).toBe(true);
      if (!long.ok) throw new Error(long.error);
      await drain();
      const longThread = deps.board().threads.get(long.id)!;
      expect(longThread.title.length).toBe(MAX_TITLE);
      expect(longThread.messages).toMatchObject([
        { author: "director", text: label, at: expect.any(Number) },
        { author: "operator", text: QUESTION_EMPTY_PROMPT_TEXT, automated: true, at: expect.any(Number) },
      ]);
      expect(longThread.messages).toHaveLength(2);
      // A stored question event still parses without the removed fieldKind.
      expect(pi.entries.some(entry => entry.data && (entry.data as StoredEvent).kind === "question")).toBe(true);
      void fake;
    } finally {
      await close();
    }
  });

  test("viboard_close refuses a parent with open QUESTION children and succeeds after they close", async () => {
    const { pi, fake, deps, tool, close, questionId } = await openQuestionBoard();
    try {
      expect(await deps.sendReply("t1", REVIEW_REQUEST)).toEqual({ ok: true });
      await drain();
      const before = pi.entries.length;
      const refused = await tool.execute("c1", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(refused.details).toMatchObject({ action: "close", id: "t1", error: "open children" });
      expect(refused.content[0]!.text).toContain(`[${questionId}]`);
      expect(pi.entries).toHaveLength(before);
      // Even a ctrl-r review request does not bypass the open-child guard.
      const stillRefused = await tool.execute("c2", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(stillRefused.details).toMatchObject({ action: "close", id: "t1", error: "open children" });
      expect(pi.entries).toHaveLength(before);
      await postCloseRequest(tool, fake, questionId);
      expect(await deps.sendForm(questionId, { close_request: "close", clarification: "" })).toEqual({ ok: true });
      await drain();
      expect(deps.board().threads.get(questionId)!.status).toBe("closed");
      const closed = await tool.execute("c3", { action: "close", thread: "t1" }, undefined, undefined, fake.ctx);
      expect(closed.details.error).toBeUndefined();
      expect(deps.board().threads.get("t1")!.status).toBe("closed");
    } finally {
      await close();
    }
  });

  test("a parent close-request answer is refused while a QUESTION child is open, then succeeds", async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: async (pi, fake) => {
        await viboardTool(pi).execute(
          "s1",
          { action: "open", title: "Settled", text: "done" },
          undefined,
          undefined,
          fake.ctx,
        );
        const closeReq = await viboardTool(pi).execute(
          "s2",
          { action: "close", thread: "t1" },
          undefined,
          undefined,
          fake.ctx,
        );
        expect(closeReq.details.error).toBeUndefined();
      },
    });
    const tool = viboardTool(pi);
    try {
      expect(activeFormMessage(deps.board().threads.get("t1")!)?.closeRequest).toBe(true);
      const child = deps.openQuestion!({
        parentId: "t1",
        field: "close_request",
        label: "Close this thread?",
        text: "",
        entered: false,
      });
      expect(child.ok).toBe(true);
      if (!child.ok) throw new Error(child.error);
      await drain();
      const refused = await deps.sendForm("t1", { close_request: "close" });
      expect(refused).toEqual({
        ok: false,
        error: `ViBoard: wait for [${child.id}] QUESTION to close before submitting this form.`,
      });
      const parent = deps.board().threads.get("t1")!;
      expect(parent.status).toBe("open");
      expect(activeFormMessage(parent)?.closeRequest).toBe(true);
      await postCloseRequest(tool, fake, child.id, "close");
      expect(await deps.sendForm(child.id, { close_request: "close", clarification: "" })).toEqual({ ok: true });
      await drain();
      expect(await deps.sendForm("t1", { close_request: "close" })).toEqual({ ok: true });
      await drain();
      expect(deps.board().threads.get("t1")!.status).toBe("closed");
    } finally {
      await close();
    }
  });

  test("a plan save is refused while a QUESTION child is open, then closes after it closes", async () => {
    const { pi, fake, deps, close } = await openBoard({
      seed: async (pi, fake) => seed(pi, fake, planEvents(planChoiceHtml())),
    });
    const tool = viboardTool(pi);
    try {
      expect(deps.board().threads.get("t1")!.kind).toBe("plan");
      expect(activeFormMessage(deps.board().threads.get("t1")!)?.choice).toBe("plan");
      const child = deps.openQuestion!({
        parentId: "t1",
        field: "decision",
        label: "Plan decision",
        text: "",
        entered: false,
      });
      expect(child.ok).toBe(true);
      if (!child.ok) throw new Error(child.error);
      await drain();
      const refused = await deps.sendForm("t1", { decision: "save" });
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.error).toContain(`[${child.id}]`);
      expect(deps.board().threads.get("t1")!.status).toBe("open");
      expect(activeFormMessage(deps.board().threads.get("t1")!)).toBeDefined();
      await postCloseRequest(tool, fake, child.id, "save");
      expect(await deps.sendForm(child.id, { close_request: "close", clarification: "" })).toEqual({ ok: true });
      await drain();
      expect(await deps.sendForm("t1", { decision: "save" })).toEqual({ ok: true });
      await drain();
      expect(deps.board().threads.get("t1")!.status).toBe("closed");
    } finally {
      await close();
    }
  });

  test("a nested QUESTION close request refuses while its child is open and accepts after", async () => {
    const { fake, deps, tool, close, questionId } = await openQuestionBoard();
    try {
      await postCloseRequest(tool, fake, questionId, "postgres");
      const child = deps.openQuestion!({
        parentId: questionId,
        field: "close_request",
        label: "Close with this answer or keep it open.",
        text: "",
        entered: false,
      });
      expect(child.ok).toBe(true);
      if (!child.ok) throw new Error(child.error);
      await drain();
      const refused = await deps.sendForm(questionId, { close_request: "close", clarification: "" });
      expect(refused).toEqual({
        ok: false,
        error: `ViBoard: wait for [${child.id}] QUESTION to close before submitting this form.`,
      });
      expect(deps.board().threads.get(questionId)!.status).toBe("open");
      expect(activeFormMessage(deps.board().threads.get(questionId)!)).toBeDefined();
      await postCloseRequest(tool, fake, child.id, "close");
      expect(await deps.sendForm(child.id, { close_request: "close", clarification: "" })).toEqual({ ok: true });
      await drain();
      expect(await deps.sendForm(questionId, { close_request: "close", clarification: "" })).toEqual({ ok: true });
      await drain();
      const thread = deps.board().threads.get(questionId)!;
      expect(thread.status).toBe("closed");
      expect(thread.closeAnswer).toBe("postgres");
    } finally {
      await close();
    }
  });

  test("multi-child wait and close refusals list every open child id", async () => {
    const { fake, deps, tool, close, questionId } = await openQuestionBoard();
    try {
      const second = deps.openQuestion!({
        parentId: "t1",
        field: "other",
        label: "Other",
        text: "",
        entered: false,
      });
      expect(second.ok).toBe(true);
      if (!second.ok) throw new Error(second.error);
      const refused = await deps.sendForm("t1", { db: "sqlite" });
      expect(refused).toEqual({
        ok: false,
        error: `ViBoard: wait for [${questionId}], [${second.id}] QUESTION threads to close before submitting this form.`,
      });
      const closeRefused = await tool.execute(
        "c1",
        { action: "close", thread: "t1" },
        undefined,
        undefined,
        fake.ctx,
      );
      expect(closeRefused.details).toMatchObject({ action: "close", id: "t1", error: "open children" });
      expect(closeRefused.content[0]!.text).toContain(`[${questionId}]`);
      expect(closeRefused.content[0]!.text).toContain(`[${second.id}]`);
    } finally {
      await close();
    }
  });
});

