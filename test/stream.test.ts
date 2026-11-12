import { describe, expect, test } from "bun:test";
import {
  MAX_STREAM_BLOCKS,
  MAX_STREAM_BLOCK_CHARS,
  MAX_STREAM_CHARS,
  StreamFeed,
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
});
