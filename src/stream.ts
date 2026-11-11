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
}

const ELLIPSIS = "…";

/** Keep the newest text when a block outgrows its cap. */
function clipTail(text: string): string {
  if (text.length <= MAX_STREAM_BLOCK_CHARS) return text;
  return ELLIPSIS + text.slice(-(MAX_STREAM_BLOCK_CHARS - ELLIPSIS.length));
}

export class StreamFeed {
  #blocks: StreamBlock[] = [];
  #nextId = 1;
  #active = false;
  #updatedAt: number | undefined;

  begin(at: number): void {
    this.#blocks = [];
    this.#active = true;
    this.#updatedAt = at;
  }

  startBlock(kind: StreamKind): boolean {
    this.#blocks.push({ id: this.#nextId, kind, text: "" });
    this.#nextId += 1;
    this.#trim();
    return true;
  }

  delta(kind: StreamKind, text: string): boolean {
    if (text === "") return false;
    const trailing = this.#blocks.at(-1);
    if (trailing && trailing.kind === kind) trailing.text = clipTail(trailing.text + text);
    else this.#blocks.push({ id: this.#nextId++, kind, text: clipTail(text) });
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

  end(at: number): void {
    this.#active = false;
    this.#updatedAt = at;
  }

  clear(): void {
    this.#blocks = [];
    this.#active = false;
    this.#updatedAt = undefined;
  }

  snapshot(): StreamSnapshot {
    return {
      blocks: this.#blocks.map(block => ({ ...block })),
      active: this.#active,
      updatedAt: this.#updatedAt,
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
