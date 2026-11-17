import { describe, expect, test } from "bun:test";
import {
  MAX_STREAM_BLOCKS,
  MAX_STREAM_BLOCK_CHARS,
  MAX_STREAM_CHARS,
  StreamFeed,
  resultText,
  toolSummary,
} from "../src/stream";

describe("stream feed", () => {
  test("start, delta, finish keep block order and kinds", () => {
    const feed = new StreamFeed();
    feed.begin(10);
    expect(feed.startBlock("text")).toBe(true);
    expect(feed.delta("text", "Hello ")).toBe(true);
    expect(feed.delta("text", "world")).toBe(true);
    expect(feed.delta("thinking", "")).toBe(false);
    expect(feed.delta("thinking", "hm")).toBe(true);
    expect(feed.finishBlock("thinking", "hmm")).toBe(true);
    expect(feed.finishBlock("text", "Hello world")).toBe(true);
    const snapshot = feed.snapshot();
    expect(snapshot.active).toBe(true);
    expect(snapshot.updatedAt).toBe(10);
    expect(snapshot.blocks.map(block => [block.kind, block.text])).toEqual([
      ["text", "Hello world"],
      ["thinking", "hmm"],
    ]);
  });

  test("a delta of another kind opens a new block; finishBlock updates its kind", () => {
    const feed = new StreamFeed();
    feed.begin(1);
    feed.delta("text", "a");
    feed.delta("thinking", "b");
    expect(feed.snapshot().blocks.map(block => block.kind)).toEqual(["text", "thinking"]);
    expect(feed.finishBlock("text", "c")).toBe(true);
    expect(feed.snapshot().blocks.map(block => [block.kind, block.text])).toEqual([
      ["text", "c"],
      ["thinking", "b"],
    ]);
    expect(feed.finishBlock("thinking", "")).toBe(true);
    expect(feed.snapshot().blocks.at(-1)!.text).toBe("");
    const appended = new StreamFeed();
    appended.begin(2);
    expect(appended.finishBlock("thinking", "first")).toBe(true);
    expect(appended.snapshot().blocks.map(block => [block.kind, block.text])).toEqual([["thinking", "first"]]);
  });

  test("finishBlock is authoritative for a deltas-only block", () => {
    const feed = new StreamFeed();
    feed.begin(1);
    feed.delta("text", "partial");
    feed.finishBlock("text", "complete answer");
    expect(feed.snapshot().blocks[0]!.text).toBe("complete answer");
  });

  test("tool pushes one finished block and counts toward the tail", () => {
    const feed = new StreamFeed();
    feed.begin(1);
    feed.startBlock("text");
    feed.delta("text", "answer");
    expect(feed.tool("read", "src/state.ts", 5)).toBe(2);
    expect(feed.tool("bash", "", 6)).toBe(3);
    expect(feed.tool("", "", 7)).toBeUndefined();
    const snapshot = feed.snapshot();
    expect(snapshot.blocks.map(block => [block.kind, block.text])).toEqual([
      ["text", "answer"],
      ["tool", "read src/state.ts"],
      ["tool", "bash"],
    ]);
    expect(snapshot.blocks.at(-1)!.id).toBe(3);
    // Snapshot copies: mutating a returned block changes nothing.
    snapshot.blocks[1]!.text = "mutated";
    expect(feed.snapshot().blocks[1]!.text).toBe("read src/state.ts");
  });

  test("toolResult appends output to its row within the 60-char cap", () => {
    const feed = new StreamFeed();
    feed.begin(1);
    const call = feed.tool("read", "src/state.ts", 5)!;
    expect(feed.toolResult(call, "3 lines", false)).toBe(true);
    expect(feed.snapshot().blocks).toEqual([{ id: call, kind: "tool", text: "read src/state.ts · 3 lines" }]);
    expect(feed.toolResult(call, "exit 1", true)).toBe(true);
    expect(feed.snapshot().blocks[0]!.text).toBe("read src/state.ts · 3 lines · ✗ exit 1");

    const long = new StreamFeed();
    long.begin(1);
    const longCall = long.tool("read", "src/state.ts", 5)!;
    long.toolResult(longCall, "z".repeat(80), false);
    const text = long.snapshot().blocks[0]!.text;
    expect(text).toHaveLength(60);
    expect(text.endsWith("…")).toBe(true);
    expect(long.snapshot().updatedAt).toBeGreaterThan(5);
  });

  test("toolResult ignores an unknown block or an empty summary", () => {
    const feed = new StreamFeed();
    feed.begin(1);
    const call = feed.tool("read", "src/state.ts", 5)!;
    expect(feed.toolResult(call + 99, "3 lines", false)).toBe(false);
    expect(feed.toolResult(call, "", false)).toBe(false);
    expect(feed.snapshot().blocks[0]!.text).toBe("read src/state.ts");
  });

  test("tool blocks trim with the same block and char budgets", () => {
    const feed = new StreamFeed();
    feed.begin(1);
    for (let index = 0; index < MAX_STREAM_BLOCKS + 2; index++) feed.tool("read", `file-${index}`);
    const blocks = feed.snapshot().blocks;
    expect(blocks).toHaveLength(MAX_STREAM_BLOCKS);
    expect(blocks[0]!.text).toBe("read file-2");
    expect(blocks.at(-1)!.text).toBe(`read file-${MAX_STREAM_BLOCKS + 1}`);

    const chars = new StreamFeed();
    chars.begin(1);
    for (let index = 0; index < 8; index++) chars.tool("bash", "z".repeat(4000));
    expect(chars.snapshot().blocks.length).toBeLessThan(8);
    expect(chars.snapshot().blocks.reduce((sum, block) => sum + block.text.length, 0)).toBeLessThanOrEqual(
      MAX_STREAM_CHARS,
    );
  });

  test("finishBlock with empty text and no trailing block is a no-op", () => {
    const feed = new StreamFeed();
    expect(feed.finishBlock("text", "")).toBe(false);
    expect(feed.snapshot().blocks).toHaveLength(0);
  });

  test("block text keeps the newest characters at the cap", () => {
    const feed = new StreamFeed();
    feed.begin(1);
    feed.delta("text", "x".repeat(MAX_STREAM_BLOCK_CHARS + 1000));
    const text = feed.snapshot().blocks[0]!.text;
    expect(text).toHaveLength(MAX_STREAM_BLOCK_CHARS);
    expect(text.startsWith("…")).toBe(true);
    expect(text.endsWith("x".repeat(50))).toBe(true);
  });

  test("oldest blocks drop past the block cap", () => {
    const feed = new StreamFeed();
    feed.begin(1);
    for (let index = 0; index < MAX_STREAM_BLOCKS + 6; index++) feed.startBlock("text");
    const snapshot = feed.snapshot();
    expect(snapshot.blocks).toHaveLength(MAX_STREAM_BLOCKS);
    expect(snapshot.blocks[0]!.id).toBe(7);
    expect(snapshot.blocks.at(-1)!.id).toBe(MAX_STREAM_BLOCKS + 6);
  });

  test("oldest blocks drop past the char cap", () => {
    const feed = new StreamFeed();
    feed.begin(1);
    for (let index = 0; index < 8; index++) feed.delta("text", "y".repeat(4000));
    // Each delta of the same kind appends, so alternate blocks via finish.
    for (let index = 0; index < 7; index++) feed.finishBlock("thinking", "");
    const snapshot = feed.snapshot();
    const total = snapshot.blocks.reduce((sum, block) => sum + block.text.length, 0);
    expect(total).toBeLessThanOrEqual(MAX_STREAM_CHARS);
    expect(snapshot.blocks.length).toBeLessThan(MAX_STREAM_BLOCKS);
  });

  test("snapshot copies blocks and survives begin/clear", () => {
    const feed = new StreamFeed();
    feed.begin(5);
    feed.delta("text", "one");
    const snapshot = feed.snapshot();
    // The copy is test-owned; mutating it must not reach the feed.
    const mutable = snapshot.blocks[0] as { text: string };
    mutable.text = "mutated";
    expect(feed.snapshot().blocks[0]!.text).toBe("one");
    feed.begin(6);
    expect(feed.snapshot().blocks).toHaveLength(0);
    feed.delta("text", "two");
    expect(feed.snapshot().blocks[0]!.id).toBeGreaterThan(snapshot.blocks[0]!.id);
    feed.clear();
    const cleared = feed.snapshot();
    expect(cleared.blocks).toHaveLength(0);
    expect(cleared.active).toBe(false);
    expect(cleared.updatedAt).toBeUndefined();
  });

  test("rate meter emits only after enough evidence and resets", () => {
    const feed = new StreamFeed(text => text.length);
    feed.begin(0);
    feed.delta("text", "x".repeat(400), 5_000);
    expect(feed.snapshot(6_000).rate).toBeGreaterThan(0);
    feed.clear();
    expect(feed.snapshot(6_000).rate).toBeUndefined();
  });

  test("turn summary survives snapshots and clears on begin", () => {
    const feed = new StreamFeed();
    feed.setTurnSummary("1.0s · 30 tok this turn");
    expect(feed.snapshot().turn).toBe("1.0s · 30 tok this turn");
    feed.begin(10);
    expect(feed.snapshot(10).turn).toBeUndefined();
  });

  test("turnBegin keeps the earlier turns and only resets the turn summary", () => {
    const feed = new StreamFeed(text => text.length);
    feed.begin(1);
    feed.startBlock("text");
    feed.delta("text", "first answer", 2_000);
    feed.setTurnSummary("1.0s · 30 tok this turn");
    feed.end(3);
    feed.turnBegin(4);
    const snapshot = feed.snapshot();
    expect(snapshot.blocks.map(block => block.text)).toEqual(["first answer"]);
    expect(snapshot.turn).toBeUndefined();
    expect(snapshot.active).toBe(true);
    expect(snapshot.updatedAt).toBe(4);
    // A new assistant message opens its own block instead of merging into the old one.
    feed.startBlock("text");
    feed.delta("text", "second answer");
    expect(feed.snapshot().blocks.map(block => block.text)).toEqual(["first answer", "second answer"]);
  });

  test("end stops the feed without clearing blocks", () => {
    const feed = new StreamFeed();
    feed.begin(5);
    feed.delta("text", "x");
    feed.end(9);
    const snapshot = feed.snapshot();
    expect(snapshot.active).toBe(false);
    expect(snapshot.updatedAt).toBe(9);
    expect(snapshot.blocks).toHaveLength(1);
  });

  test("resultText reads the first text part of either payload shape", () => {
    expect(resultText("plain")).toBe("plain");
    expect(resultText({ content: [{ type: "image", data: "x" }, { type: "text", text: "found it" }] })).toBe(
      "found it",
    );
    expect(resultText({ content: "not an array" })).toBe("");
    expect(resultText({ content: [{ type: "text", text: 7 }] })).toBe("");
    expect(resultText(null)).toBe("");
    expect(resultText(42)).toBe("");
  });

  test("toolSummary counts lines or characters and keeps an error's first line", () => {
    expect(toolSummary({ content: [{ type: "text", text: "one\ntwo\nthree\n" }] }, false)).toBe("3 lines");
    expect(toolSummary({ content: [{ type: "text", text: "just one line" }] }, false)).toBe("13 chars");
    expect(toolSummary({ content: [{ type: "text", text: "only\n" }] }, false)).toBe("1 line");
    expect(toolSummary({ content: [{ type: "text", text: "   \n\n" }] }, false)).toBe("");
    // An error keeps its first line, capped at 40 characters.
    expect(toolSummary({ content: [{ type: "text", text: "exit 1\nstack" }] }, true)).toBe("exit 1");
    const long = "x".repeat(80);
    expect(toolSummary({ content: [{ type: "text", text: `${long}\nmore` }] }, true)).toBe(`${"x".repeat(39)}…`);
    expect(toolSummary(undefined, true)).toBe("");
  });
});
