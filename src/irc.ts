import type { AgentSessionEvent } from "@oh-my-pi/pi-coding-agent/session/agent-session-events";
import { WORKER_NAME_MAX, runIdSuffix, workerNameFallback, workerNameFromBrief } from "./card-name";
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

/** Where a mirror card's current `agentName` came from; director names outrank every automatic one. */
export type CardNameOrigin = "director" | "derived" | "model" | "label";

export interface IrcRun {
  id: string;
  /** The run's session name, which is the run id itself (e.g. `card-activity-rows`); defaults to `id`. */
  name?: string;
  /** True when `name` is a host-generated default (no director-supplied name); the card uses an automatic name. */
  generated?: boolean;
  /** The agent definition label the run spawned as, e.g. `task` or `sonic`. */
  agent: string;
  /** Automatic card name computed before or after `started`; ignored for director-supplied names. */
  auto?: { name?: string; origin: "derived" | "model" };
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
  /** Called once when a nested run's first Director message supplies its briefing. */
  onBrief?: (runId: string, brief: string) => void;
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
  /** Run id → where the mirror's current `agentName` came from. */
  readonly #origins = new Map<string, CardNameOrigin>();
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
    const agentType = oneLine(run.agent) || undefined;
    // A non-generated run names itself from its session name (the run id); generated ids never name
    // the card, so an automatic or agent-label name takes over.
    const directorName = run.generated === true ? "" : oneLine(run.name ?? run.id);
    const autoName = oneLine(run.auto?.name ?? "");
    const autoOrigin = run.auto?.origin;
    const labelName = (agentType ?? oneLine(run.id)) || undefined;
    const existing = this.#threads.get(run.id);
    if (existing) {
      existing.agentType = agentType;
      const current = this.#origins.get(run.id) ?? "label";
      if (directorName !== "") {
        existing.agentName = directorName;
        this.#origins.set(run.id, "director");
      } else if (autoName !== "" && autoOrigin === "model" && current !== "director" && current !== "model") {
        existing.agentName = this.#claimName(run.id, autoName);
        this.#origins.set(run.id, "model");
      } else if (autoName !== "" && autoOrigin === "derived" && current === "label") {
        existing.agentName = this.#claimName(run.id, autoName);
        this.#origins.set(run.id, "derived");
      } else if (current === "label" && autoName === "") {
        if (labelName === undefined) delete existing.agentName;
        else existing.agentName = this.#claimName(run.id, labelName);
      }
      if (session === null || this.#sessions.get(run.id) === session) return false;
      this.#subscriptions.get(run.id)?.();
      this.#subscribe(run.id, session);
      return true;
    }
    let sessionName: string | undefined;
    let origin: CardNameOrigin;
    if (directorName !== "") {
      sessionName = directorName;
      origin = "director";
    } else if (autoName !== "" && autoOrigin !== undefined) {
      sessionName = this.#claimName(run.id, autoName);
      origin = autoOrigin;
    } else {
      sessionName = labelName === undefined ? undefined : this.#claimName(run.id, labelName);
      origin = "label";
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
    this.#origins.set(run.id, origin);
    if (session) this.#subscribe(run.id, session);
    return true;
  }

  /** Set the card name: an explicit non-empty name wins; blank or undefined falls back to the agent label. */
  setSessionName(runId: string, name: string | undefined): boolean {
    const thread = this.#threads.get(runId);
    if (thread === undefined) return false;
    const explicit = oneLine(name ?? "");
    const next = explicit || oneLine(thread.agentType ?? "") || undefined;
    this.#origins.set(runId, explicit ? "director" : "label");
    if (thread.agentName === next) return false;
    if (next === undefined) delete thread.agentName;
    else thread.agentName = next;
    return true;
  }

  /**
   * Apply an automatic card name: `derived` applies over label/derived and substitutes the run-id
   * fallback when blank; `model` applies only over label/derived and ignores a blank name. A
   * director-supplied name is never overwritten. True only when `agentName` changed.
   */
  setAutoName(runId: string, name: string | undefined, origin: "derived" | "model"): boolean {
    const thread = this.#threads.get(runId);
    if (thread === undefined) return false;
    const current = this.#origins.get(runId) ?? "label";
    if (current === "director") return false;
    if (origin === "model") {
      if (current !== "label" && current !== "derived") return false;
      const base = oneLine(name ?? "");
      if (base === "") return false;
      const next = this.#claimName(runId, base);
      this.#origins.set(runId, "model");
      if (thread.agentName === next) return false;
      thread.agentName = next;
      return true;
    }
    if (current !== "label" && current !== "derived") return false;
    const base = oneLine(name ?? "") || workerNameFallback(thread.agentType ?? "", runId);
    const next = this.#claimName(runId, base);
    this.#origins.set(runId, "derived");
    if (thread.agentName === next) return false;
    thread.agentName = next;
    return true;
  }

  /** Whether another live mirror already shows `candidate` (case-insensitive). */
  #nameTaken(runId: string, candidate: string): boolean {
    const key = candidate.toLowerCase();
    for (const [id, mirror] of this.#threads) {
      if (id !== runId && mirror.agentName !== undefined && mirror.agentName.toLowerCase() === key) return true;
    }
    return false;
  }

  /**
   * Disambiguate an automatic name against live mirrors: keep it bare when free, else append the
   * run-id hash, then `-2`, `-3`, … until free. Director names never pass through here.
   */
  #claimName(runId: string, base: string): string {
    const clean = oneLine(base);
    if (clean === "" || !this.#nameTaken(runId, clean)) return clean;
    const make = (tail: string): string => {
      const room = Math.max(0, WORKER_NAME_MAX - tail.length);
      const stem = clean.slice(0, room).replace(/[-.\s]+$/, "").trimEnd() || "worker";
      return `${stem}${tail}`;
    };
    const hashed = make(`-${runIdSuffix(runId)}`);
    if (!this.#nameTaken(runId, hashed)) return hashed;
    for (let count = 2; ; count += 1) {
      const candidate = make(`-${count}`);
      if (!this.#nameTaken(runId, candidate)) return candidate;
    }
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
    this.#origins.delete(id);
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
          const origin = this.#origins.get(id) ?? "label";
          const derived = workerNameFromBrief(text);
          if (derived !== undefined) this.setAutoName(id, derived, "derived");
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
          if (origin === "label" || origin === "derived") {
            try {
              this.#options.onBrief?.(id, text);
            } catch {
              // The callback owns its failures; a broken hook never blocks the mirrored row.
            }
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
    this.#origins.clear();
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