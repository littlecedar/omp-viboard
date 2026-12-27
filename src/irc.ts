import type { AgentSessionEvent } from "@oh-my-pi/pi-coding-agent/session/agent-session-events";
import { ADVISOR_LABEL, advisorNotesOf, formatAdvisorNotes, orderedThreads, type Message, type Thread } from "./state";
import { StreamFeed, toolDetail, toolSummary, type StreamSnapshot } from "./stream";

/** Older rows drop first so a long worker run keeps the recent conversation. */
export const MAX_IRC_MESSAGES = 200;
export const MAX_IRC_CHARS = 40_000;
export const MAX_IRC_TITLE = 120;

/** The slice of a live `AgentSessionHandle` an IRC thread needs. */
export interface IrcSession {
  subscribe(listener: (event: AgentSessionEvent) => void): () => void;
}

export interface IrcRun {
  id: string;
  /** The run's session name, which is the run id itself (e.g. `card-activity-rows`); defaults to `id`. */
  name?: string;
  /** True when `name` is a host-generated default (no director-supplied name); the card falls back to `agent`. */
  generated?: boolean;
  /** The agent definition label the run spawned as, e.g. `task` or `sonic`. */
  agent: string;
}

/**
 * One field of a session event we receive as `unknown`; the host owns the shape, so the reader
 * validates the object first and returns `unknown` for the caller to narrow.
 */
function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
}

/** That field's string value; empty when it is missing or not a string. */
function stringField(value: unknown, key: string): string {
  const item = field(value, key);
  return typeof item === "string" ? item : "";
}

/** Plain text of a session message's content parts; empty for tool-only or non-text messages. */
function messageText(message: unknown): string {
  const content = field(message, "content");
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const part of content) {
    if (field(part, "type") !== "text") continue;
    const text = field(part, "text");
    if (typeof text === "string") parts.push(text);
  }
  return parts.join("\n");
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
/** A successful `yield`'s answer text: a string as-is, else task result's pretty JSON in a fenced block; empty when absent. */
function yieldText(result: unknown): string {
  const data = field(field(result, "details"), "data");
  if (typeof data === "string") return data.trim();
  if (data === undefined || data === null) return "";
  try {
    const body = (JSON.stringify(data, null, 2) ?? "").trim();
    return body === "" ? "" : `\`\`\`json\n${body}\n\`\`\``;
  } catch {
    return "";
  }
}

export interface IrcThreadsOptions {
  /** Next board id; absent keeps the run id, which the standalone tests use. */
  nextId?: () => string;
  /** One model-generated name attempt per run; undefined keeps the briefing's first line. */
  name?: (thread: Thread, briefing: string) => Promise<string | undefined>;
  /** Repaint after an async name lands. */
  changed?: () => void;
}

/** Runtime-only mirror of each running subagent's director↔worker conversation; never a session entry. */
export class IrcThreads {
  readonly #threads = new Map<string, Thread>();
  /** Board-visible thread id → run id, so steering/stream callers can use the card id. */
  readonly #runByThread = new Map<string, string>();
  readonly #options: IrcThreadsOptions;
  readonly #subscriptions = new Map<string, () => void>();
  readonly #sessions = new Map<string, IrcSession>();
  readonly #retitled = new Set<string>();
  /** Run id → ms its session yielded; only a parked mirror's card can expire. */
  readonly #parked = new Map<string, number>();
  /** Run id → that worker's own live stream, fed from its session; dropped with the mirror. */
  readonly #feeds = new Map<string, StreamFeed>();
  /** Run id → (tool call id → stream block id) so a call's result attaches to its own row. */
  readonly #toolBlocks = new Map<string, Map<string, number>>();

  constructor(options: IrcThreadsOptions = {}) {
    this.#options = options;
  }

  /** Open one thread per run; a later turn's start keeps the history and follows its new session. */
  start(run: IrcRun, session: IrcSession | null): boolean {
    this.#parked.delete(run.id);
    // Session name is the run id; a host-generated default never names the card, and the agent label
    // is the last resort for a corrupt empty id.
    const sessionName =
      run.generated === true
        ? oneLine(run.agent) || oneLine(run.id) || undefined
        : oneLine(run.name ?? run.id) || oneLine(run.agent) || undefined;
    const agentType = oneLine(run.agent) || undefined;
    const existing = this.#threads.get(run.id);
    if (existing) {
      // Both are final at `started`; setting them again heals a card opened under the old label.
      existing.agentName = sessionName;
      existing.agentType = agentType;
      if (session === null || this.#sessions.get(run.id) === session) return false;
      this.#subscriptions.get(run.id)?.();
      this.#subscribe(run.id, session);
      return true;
    }
    const thread: Thread = {
      id: this.#options.nextId?.() ?? run.id,
      title: "starting…",
      status: "open",
      createdAt: Date.now(),
      messages: [],
      kind: "irc",
      agentId: run.id,
      ...(sessionName === undefined ? {} : { agentName: sessionName }),
      ...(agentType === undefined ? {} : { agentType }),
    };
    this.#threads.set(run.id, thread);
    this.#runByThread.set(thread.id, run.id);
    this.#feeds.set(run.id, new StreamFeed());
    if (session) this.#subscribe(run.id, session);
    return true;
  }

  /** Set the card name: an explicit non-empty name wins; blank or undefined falls back to the agent label. */
  setSessionName(runId: string, name: string | undefined): boolean {
    const thread = this.#threads.get(runId);
    if (thread === undefined) return false;
    const next = oneLine(name ?? "") || oneLine(thread.agentType ?? "") || undefined;
    if (thread.agentName === next) return false;
    if (next === undefined) delete thread.agentName;
    else thread.agentName = next;
    return true;
  }

  /** Mirror this run's session events; a later start replaces the previous subscription. */
  #subscribe(runId: string, session: IrcSession): void {
    this.#sessions.set(runId, session);
    this.#subscriptions.set(
      runId,
      session.subscribe(event => {
        const wasParked = this.#parked.has(runId);
        // A yield starts or stops the card's countdown, so it repaints even without a new row.
        if (this.event(runId, event) || this.#parked.has(runId) !== wasParked) this.#options.changed?.();
      }),
    );
  }

  /** Resolve a board-visible thread id (or the run id, for older callers) to its live mirror. */
  #lookup(id: string): { runId: string; thread: Thread } | undefined {
    const runId = this.#runByThread.get(id) ?? (this.#threads.has(id) ? id : undefined);
    if (runId === undefined) return undefined;
    const thread = this.#threads.get(runId);
    return thread === undefined ? undefined : { runId, thread };
  }

  /** Append the operator's steer note to a live mirror; false once the run is gone. */
  steer(id: string, text: string): boolean {
    const entry = this.#lookup(id);
    if (!entry) return false;
    this.#append(entry.thread, { author: "operator", text, at: Date.now(), label: "Operator" });
    return true;
  }

  /** Whether a live mirror exists for the board id or run id. */
  has(id: string): boolean {
    return this.#lookup(id) !== undefined;
  }

  /** The live run behind a board thread id, for notes that name the worker session. */
  runId(id: string): string | undefined {
    return this.#lookup(id)?.runId;
  }

  /** When this mirror's worker yielded, in ms; undefined while it runs or once it is gone. */
  parkedAt(id: string): number | undefined {
    const entry = this.#lookup(id);
    return entry === undefined ? undefined : this.#parked.get(entry.runId);
  }

  /** That worker's live stream for the Stream pane; undefined once the mirror is gone. */
  stream(id: string, now: number = Date.now()): StreamSnapshot | undefined {
    const entry = this.#lookup(id);
    return entry === undefined ? undefined : this.#feeds.get(entry.runId)?.cachedSnapshot(now);
  }

  /**
   * Drop every mirror parked (`agent_end` with `yielded: true`) for at least `idleMs`;
   * a later `start` for the run then opens a fresh thread. `idleMs <= 0` disables expiry,
   * and `keep` lets the caller protect a run it knows is still live.
   */
  prune(now: number, idleMs: number, keep?: (id: string) => boolean): boolean {
    if (idleMs <= 0) return false;
    let removed = false;
    for (const [id, parkedAt] of this.#parked) {
      if (now - parkedAt < idleMs || keep?.(id) === true) continue;
      this.finish(id);
      removed = true;
    }
    return removed;
  }

  /** Drop a finished run's thread and stop mirroring it. */
  finish(id: string): boolean {
    this.#subscriptions.get(id)?.();
    this.#subscriptions.delete(id);
    this.#sessions.delete(id);
    this.#retitled.delete(id);
    this.#parked.delete(id);
    this.#feeds.delete(id);
    this.#toolBlocks.delete(id);
    const thread = this.#threads.get(id);
    if (thread !== undefined) this.#runByThread.delete(thread.id);
    return this.#threads.delete(id);
  }

  /**
   * Mirror one session event; anything but a finished message or a tool start is ignored.
   * `agent_end` with `yielded: true` is the worker's yield: it starts the expiry clock,
   * and any later event (next turn's `agent_start`, a row) unpark it.
   */
  event(id: string, event: unknown): boolean {
    const thread = this.#threads.get(id);
    if (!thread) return false;
    const feed = this.#feeds.get(id);
    const kind = field(event, "type");
    if (kind === "agent_end") {
      if (field(event, "yielded") === true) this.#parked.set(id, Date.now());
      else this.#parked.delete(id);
      feed?.end(Date.now());
      return false;
    }
    this.#parked.delete(id);
    const workerName = thread.agentName ?? "Worker";
    // Blocks follow the director feed's own sequence: begin, deltas, tool row, end.
    // `clear` + `turnBegin` rather than `begin`: the run starts with no meter window open,
    // so an idle worker never accrues the modelled hidden-token rate.
    if (kind === "agent_start") {
      feed?.clear();
      feed?.turnBegin(Date.now());
      return false;
    }
    if (kind === "message_start") {
      const message = field(event, "message");
      if (field(message, "role") === "assistant") {
        const timestamp = field(message, "timestamp");
        feed?.generationBegin(typeof timestamp === "number" ? timestamp : Date.now());
      }
      return false;
    }
    if (kind === "message_update") {
      const update = field(event, "assistantMessageEvent");
      switch (field(update, "type")) {
        case "text_start":
          feed?.startBlock("text");
          break;
        case "thinking_start":
          feed?.startBlock("thinking");
          break;
        case "text_delta":
          feed?.delta("text", stringField(update, "delta"));
          break;
        case "thinking_delta":
          feed?.delta("thinking", stringField(update, "delta"));
          break;
        case "text_end":
          feed?.finishBlock("text", stringField(update, "content"));
          break;
        case "thinking_end":
          feed?.finishBlock("thinking", stringField(update, "content"));
          break;
        case "toolcall_delta":
          feed?.generationDelta(stringField(update, "delta"));
          break;
      }
      return false;
    }
    if (kind === "message_end") {
      const message = field(event, "message");
      const role = field(message, "role");
      // The host's own transcript skips these; a hidden reminder is not conversation and must not retitle.
      if (role === "custom" && field(message, "display") === false) return false;
      // The host's advisor notes land as their own speaker row: not the Director's words, no retitle.
      if (role === "custom" && field(message, "customType") === "advisor") {
        const text = formatAdvisorNotes(advisorNotesOf(message));
        if (text === "") return false;
        this.#append(thread, { author: "advisor", text, at: Date.now(), label: ADVISOR_LABEL });
        return true;
      }
      const text = messageText(message).trim();
      const label = role === "assistant" ? workerName : role === "user" || role === "custom" ? "Director" : undefined;
      if (role === "assistant") {
        const output = field(field(message, "usage"), "output");
        const timestamp = field(message, "timestamp");
        const duration = field(message, "duration");
        // The message's own request span, exactly as the board's feed measures it.
        const at =
          typeof duration === "number" && typeof timestamp === "number" ? timestamp + duration : Date.now();
        feed?.generationEnd(at, typeof output === "number" ? output : undefined);
      }
      if (text === "" || label === undefined) return false;
      if (label === "Director" && !this.#retitled.has(id)) {
        this.#retitled.add(id);
        const line = oneLine(text);
        if (line !== "") {
          thread.title = line.slice(0, MAX_IRC_TITLE);
          const name = this.#options.name;
          if (name !== undefined) {
            void Promise.resolve()
              .then(() => name(thread, text))
              .then(title => {
                if (title === undefined || this.#threads.get(id) !== thread) return;
                thread.title = title.slice(0, MAX_IRC_TITLE);
                this.#options.changed?.();
              })
              .catch(() => {
                // The namer owns logging; a failed side turn leaves the interim title.
              });
          }
        }
      }
      this.#append(thread, { author: "operator", text, at: Date.now(), label });
      return true;
    }
    if (kind === "tool_execution_start") {
      const name = field(event, "toolName");
      if (typeof name !== "string") return false;
      // Tool calls live in the run's stream only; the conversation pane mirrors messages.
      const blockId = feed?.tool(name, toolDetail(field(event, "args")));
      const callId = stringField(event, "toolCallId");
      if (blockId !== undefined && callId !== "") {
        let blocks = this.#toolBlocks.get(id);
        if (blocks === undefined) {
          blocks = new Map();
          this.#toolBlocks.set(id, blocks);
        }
        blocks.set(callId, blockId);
      }
      return blockId !== undefined;
    }
    if (kind === "tool_execution_end") {
      const callId = stringField(event, "toolCallId");
      const blocks = this.#toolBlocks.get(id);
      const blockId = blocks?.get(callId);
      if (blockId === undefined) return false;
      blocks!.delete(callId);
      const isError = field(event, "isError") === true;
      const result = field(event, "result");
      const tail = feed?.toolResult(blockId, toolSummary(result, isError), isError) ?? false;
      // A yield carries the worker's answer, so it is the one tool call that also lands in the conversation.
      if (field(event, "toolName") !== "yield" || isError) return tail;
      const text = yieldText(result);
      if (text === "" || thread.messages.at(-1)?.text.trim() === text) return tail;
      this.#append(thread, { author: "operator", text, at: Date.now(), label: workerName });
      return true;
    }
    return false;
  }

  /** Live threads, newest activity first. */
  threads(): Thread[] {
    return orderedThreads([...this.#threads.values()]);
  }

  clear(): void {
    for (const unsubscribe of this.#subscriptions.values()) unsubscribe();
    this.#subscriptions.clear();
    this.#sessions.clear();
    this.#threads.clear();
    this.#runByThread.clear();
    this.#retitled.clear();
    this.#parked.clear();
    this.#feeds.clear();
    this.#toolBlocks.clear();
  }

  #append(thread: Thread, message: Message): void {
    thread.messages.push(message);
    let chars = thread.messages.reduce((total, entry) => total + entry.text.length, 0);
    while (thread.messages.length > MAX_IRC_MESSAGES || chars > MAX_IRC_CHARS) {
      const dropped = thread.messages.shift();
      if (dropped === undefined) break;
      chars -= dropped.text.length;
    }
  }
}