import { TokenRateMeter } from "@oh-my-pi/pi-coding-agent/utils/token-rate";

export const MAX_STREAM_BLOCKS = 24;
export const MAX_STREAM_BLOCK_CHARS = 8_000;
export const MAX_STREAM_CHARS = 24_000;

export type StreamKind = "thinking" | "text";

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
}

const ELLIPSIS = "…";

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

  // shortcut: approximate live count (4 chars/token); the turn summary uses provider usage.
  constructor(countTokens: (text: string) => number = text => Math.ceil(text.length / 4)) {
    this.#meter = new TokenRateMeter(countTokens);
  }

  generationBegin(at: number = Date.now()): void {
    this.#meter.begin(at);
  }

  generationDelta(text: string, at: number = Date.now()): boolean {
    if (text === "") return false;
    this.#meter.push(text, at);
    return true;
  }

  generationEnd(at: number = Date.now(), outputTokens?: number): void {
    this.#meter.end(outputTokens, at);
  }

  begin(at: number = Date.now()): void {
    this.#blocks = [];
    this.#active = true;
    this.#updatedAt = at;
    this.generationBegin(at);
    this.#turn = undefined;
  }

  startBlock(kind: StreamKind): boolean {
    this.#blocks.push({ id: this.#nextId, kind, text: "" });
    this.#nextId += 1;
    this.#trim();
    return true;
  }

  delta(kind: StreamKind, text: string, at: number = Date.now()): boolean {
    if (text === "") return false;
    const trailing = this.#blocks.at(-1);
    if (trailing && trailing.kind === kind) trailing.text = clipTail(trailing.text + text);
    else this.#blocks.push({ id: this.#nextId++, kind, text: clipTail(text) });
    this.generationDelta(text, at);
    this.#trim();
    return true;
  }

  finishBlock(kind: StreamKind, text: string): boolean {
    for (let index = this.#blocks.length - 1; index >= 0; index--) {
      const block = this.#blocks[index]!;
      if (block.kind !== kind) continue;
      block.text = clipTail(text);
      this.#trim();
      return true;
    }
    if (text === "") return false;
    this.#blocks.push({ id: this.#nextId++, kind, text: clipTail(text) });
    this.#trim();
    return true;
  }

  end(at: number = Date.now(), outputTokens?: number): void {
    this.#active = false;
    this.#updatedAt = at;
    this.generationEnd(at, outputTokens);
  }

  setTurnSummary(text: string): void {
    this.#turn = text;
  }

  clear(): void {
    this.#blocks = [];
    this.#active = false;
    this.#updatedAt = undefined;
    this.#meter.reset();
    this.#turn = undefined;
  }

  snapshot(now: number = Date.now()): StreamSnapshot {
    return {
      blocks: this.#blocks.map(block => ({ ...block })),
      active: this.#active,
      updatedAt: this.#updatedAt,
      rate: this.#meter.rate(now) ?? undefined,
      turn: this.#turn,
    };
  }

  #trim(): void {
    while (this.#blocks.length > MAX_STREAM_BLOCKS) this.#blocks.shift();
    let total = this.#blocks.reduce((sum, block) => sum + block.text.length, 0);
    while (total > MAX_STREAM_CHARS && this.#blocks.length > 1) {
      total -= this.#blocks.shift()!.text.length;
    }
  }
}
