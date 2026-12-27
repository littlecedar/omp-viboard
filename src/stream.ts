import { TokenRateMeter } from "@oh-my-pi/pi-coding-agent/utils/token-rate";

export const MAX_STREAM_BLOCKS = 24;
export const MAX_STREAM_BLOCK_CHARS = 8_000;
export const MAX_STREAM_CHARS = 24_000;

export type StreamKind = "thinking" | "text" | "tool";

export interface StreamBlock {
  id: number;
  kind: StreamKind;
  text: string;
}

export interface StreamSnapshot {
  blocks: readonly StreamBlock[];
  active: boolean;
  updatedAt: number | undefined;
  /** Last live tok/s reading; undefined until the meter has enough evidence. */
  rate?: number;
  /** Finished turn line, cleared when the next turn begins. */
  turn?: string;
  /** Monotonic content version: changes whenever blocks, active, updatedAt, or turn change. */
  version?: number;
}

const ELLIPSIS = "…";
const MAX_TOOL_DETAIL = 60;
const TOOL_TARGET_KEYS = ["path", "file_path", "command", "query", "pattern", "url"] as const;

/** First meaningful tool argument as one condensed line; empty when the call has no target. */
export function toolDetail(args: unknown): string {
  if (typeof args !== "object" || args === null) return "";
  const record = args as Record<string, unknown>;
  for (const key of TOOL_TARGET_KEYS) {
    const value = record[key];
    if (typeof value !== "string") continue;
    const text = value.replace(/\s+/g, " ").trim();
    if (text === "") continue;
    return text.length > MAX_TOOL_DETAIL ? `${text.slice(0, MAX_TOOL_DETAIL - 1)}${ELLIPSIS}` : text;
  }
  return "";
}
/** One tool row stays a single condensed line; results truncate at this cap. */
const MAX_TOOL_ROW = 60;
const MAX_TOOL_SUMMARY = 40;

/** First string text part of a tool result payload; the host sends content blocks. */
export function resultText(result: unknown): string {
  if (typeof result === "string") return result;
  if (typeof result !== "object" || result === null || !("content" in result)) return "";
  const content = result.content;
  if (!Array.isArray(content)) return "";
  for (const part of content) {
    if (typeof part !== "object" || part === null || !("text" in part)) continue;
    if (typeof part.text === "string") return part.text;
  }
  return "";
}

/** Tail for a finished tool row: the error's first line, else a line or char count of the text part. */
export function toolSummary(result: unknown, isError: boolean): string {
  const text = resultText(result);
  if (isError) {
    const line = text.trim().split("\n")[0] ?? "";
    return line.length > MAX_TOOL_SUMMARY ? `${line.slice(0, MAX_TOOL_SUMMARY - 1)}${ELLIPSIS}` : line;
  }
  const trimmed = text.trimEnd();
  if (trimmed === "") return "";
  if (!text.includes("\n")) return `${trimmed.length} chars`;
  const lines = trimmed.split("\n").length;
  return `${lines} line${lines === 1 ? "" : "s"}`;
}

/** Keep the newest text when a block outgrows its cap. */
function clipTail(text: string): string {
  if (text.length <= MAX_STREAM_BLOCK_CHARS) return text;
  return ELLIPSIS + text.slice(-(MAX_STREAM_BLOCK_CHARS - ELLIPSIS.length));
}

export class StreamFeed {
  readonly #meter: TokenRateMeter;
  #turn: string | undefined;
  #blocks: StreamBlock[] = [];
  #nextId = 1;
  #active = false;
  #updatedAt: number | undefined;
  /** Bumped on every change to blocks/active/updatedAt/turn; the board keys its Stream pane on it. */
  #version = 0;
  /** Per-block revision; unchanged blocks keep the same snapshot object across versions. */
  #blockRev = new Map<number, number>();
  /** Cached snapshot block copies keyed by internal block id and revision. */
  #snapByBlock = new Map<number, { rev: number; snap: StreamBlock }>();
  #snapshotBlocks: readonly StreamBlock[] | undefined;

  // shortcut: approximate live count (4 chars/token); the turn summary uses provider usage.
  constructor(countTokens: (text: string) => number = text => Math.ceil(text.length / 4)) {
    this.#meter = new TokenRateMeter(countTokens);
  }

  generationBegin(at: number = Date.now()): void {
    this.#meter.begin(at);
  }

  generationDelta(text: string, at: number = Date.now(), kind: StreamKind = "text"): boolean {
    if (text === "") return false;
    this.#meter.push(text, kind === "thinking" ? "thinking_delta" : kind === "tool" ? "toolcall_delta" : "text_delta", at);
    return true;
  }

  generationEnd(at: number = Date.now(), outputTokens?: number): void {
    this.#meter.end(outputTokens, at);
  }

  /** Whether a turn is streaming, without copying blocks like `snapshot()`. */
  get active(): boolean {
    return this.#active;
  }

  /** Monotonic content version of the snapshot body (blocks, active, updatedAt, turn). */
  get version(): number {
    return this.#version;
  }

  #touch(): void {
    this.#version += 1;
    this.#snapshotBlocks = undefined;
  }

  #touchBlock(id: number): void {
    this.#blockRev.set(id, (this.#blockRev.get(id) ?? 0) + 1);
  }

  begin(at: number = Date.now()): void {
    this.#blocks = [];
    this.#blockRev.clear();
    this.#snapByBlock.clear();
    this.#active = true;
    this.#updatedAt = at;
    this.generationBegin(at);
    this.#turn = undefined;
    this.#touch();
  }
  /** Start the next turn of the same stream: earlier turns stay, the live rate and turn summary restart. */
  turnBegin(at: number = Date.now()): void {
    this.#active = true;
    this.#updatedAt = at;
    // No meter window: the host opens one only inside a message, so an idle turn never
    // accrues the modelled hidden-token rate across its tool and subagent waits.
    this.#turn = undefined;
    this.#touch();
  }

  startBlock(kind: StreamKind): boolean {
    const id = this.#nextId++;
    this.#blocks.push({ id, kind, text: "" });
    this.#blockRev.set(id, 0);
    this.#trim();
    this.#touch();
    return true;
  }

  delta(kind: StreamKind, text: string, at: number = Date.now()): boolean {
    if (text === "") return false;
    const trailing = this.#blocks.at(-1);
    if (trailing && trailing.kind === kind) {
      trailing.text = clipTail(trailing.text + text);
      this.#touchBlock(trailing.id);
    } else {
      const id = this.#nextId++;
      this.#blocks.push({ id, kind, text: clipTail(text) });
      this.#blockRev.set(id, 0);
    }
    this.generationDelta(text, at, kind);
    this.#trim();
    this.#touch();
    return true;
  }

  finishBlock(kind: StreamKind, text: string): boolean {
    for (let index = this.#blocks.length - 1; index >= 0; index--) {
      const block = this.#blocks[index]!;
      if (block.kind !== kind) continue;
      block.text = clipTail(text);
      this.#touchBlock(block.id);
      this.#trim();
      this.#touch();
      return true;
    }
    if (text === "") return false;
    const id = this.#nextId++;
    this.#blocks.push({ id, kind, text: clipTail(text) });
    this.#blockRev.set(id, 0);
    this.#trim();
    this.#touch();
    return true;
  }

  /** One finished tool call as a single condensed line block: `name detail`; id lets its result attach later. */
  tool(name: string, detail: string, at: number = Date.now()): number | undefined {
    const call = detail === "" ? name : `${name} ${detail}`;
    if (call === "") return undefined;
    const id = this.#nextId++;
    this.#blocks.push({ id, kind: "tool", text: clipTail(call) });
    this.#blockRev.set(id, 0);
    this.#updatedAt = at;
    this.#trim();
    this.#touch();
    return id;
  }

  /** Append result summary to an earlier tool row, keeping one line within the row cap. */
  toolResult(id: number, summary: string, isError: boolean): boolean {
    if (summary === "") return false;
    const block = this.#blocks.find(item => item.id === id);
    if (!block || block.kind !== "tool") return false;
    const text = `${block.text} · ${isError ? "✗ " : ""}${summary}`;
    block.text = text.length <= MAX_TOOL_ROW ? text : `${text.slice(0, MAX_TOOL_ROW - 1)}${ELLIPSIS}`;
    this.#touchBlock(id);
    this.#updatedAt = Date.now();
    this.#trim();
    this.#touch();
    return true;
  }

  end(at: number = Date.now(), outputTokens?: number): void {
    this.#active = false;
    this.#updatedAt = at;
    this.generationEnd(at, outputTokens);
    this.#touch();
  }

  setTurnSummary(text: string): void {
    this.#turn = text;
    this.#touch();
  }

  clear(): void {
    this.#blocks = [];
    this.#blockRev.clear();
    this.#snapByBlock.clear();
    this.#active = false;
    this.#updatedAt = undefined;
    this.#meter.reset();
    this.#turn = undefined;
    this.#touch();
  }

  /** The current snapshot with block copies. Callers may freely mutate what it returns. */
  snapshot(now: number = Date.now()): StreamSnapshot {
    return {
      blocks: this.#cachedBlocks().map(block => ({ ...block })),
      active: this.#active,
      updatedAt: this.#updatedAt,
      rate: this.#meter.rate(now) ?? undefined,
      turn: this.#turn,
      version: this.#version,
    };
  }

  /**
   * The current snapshot sharing its block objects across calls until the feed changes.
   * Read-only: the board's render paths consume it without copying blocks each frame.
   */
  cachedSnapshot(now: number = Date.now()): StreamSnapshot {
    return {
      blocks: this.#cachedBlocks(),
      active: this.#active,
      updatedAt: this.#updatedAt,
      rate: this.#meter.rate(now) ?? undefined,
      turn: this.#turn,
      version: this.#version,
    };
  }

  /** Snapshot block copies reused per internal block until its revision changes. */
  #cachedBlocks(): readonly StreamBlock[] {
    if (this.#snapshotBlocks !== undefined) return this.#snapshotBlocks;
    const out: StreamBlock[] = [];
    for (const block of this.#blocks) {
      const rev = this.#blockRev.get(block.id) ?? 0;
      const prior = this.#snapByBlock.get(block.id);
      if (prior !== undefined && prior.rev === rev) out.push(prior.snap);
      else {
        const snap = { ...block };
        this.#snapByBlock.set(block.id, { rev, snap });
        out.push(snap);
      }
    }
    this.#snapshotBlocks = out;
    return out;
  }

  #trim(): void {
    let total = this.#blocks.reduce((sum, block) => sum + block.text.length, 0);
    while (this.#blocks.length > MAX_STREAM_BLOCKS || (total > MAX_STREAM_CHARS && this.#blocks.length > 1)) {
      const dropped = this.#blocks.shift()!;
      total -= dropped.text.length;
      this.#blockRev.delete(dropped.id);
      this.#snapByBlock.delete(dropped.id);
    }
  }
}
