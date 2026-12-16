import { describe, expect, test } from "bun:test";
import {
  CONTEXT_DISCIPLINE_TYPE,
  CONTEXT_ENTRY_TYPE,
  INITIAL_DISCIPLINE,
  MAX_MARKS,
  WARNINGS_BEFORE_REVOKE,
  anchorKey,
  applyMarks,
  contextAvailabilityNote,
  contextLedger,
  contextNoticeText,
  contextWarningNote,
  elidedAnchorText,
  noteCompact,
  noteElide,
  notePin,
  noteRestore,
  noteStatus,
  parseAnchorKey,
  rebuildDiscipline,
  rebuildMarks,
  tripPhrase,
  type ElideMark,
} from "../src/context-control";
import { anchorOf, entriesByAnchor, moveDetail, snapshotText } from "../src/context-snapshot";
import { formatContextMove } from "../src/compaction";

const elide = (callId: string, tokens: number, at = 10): ElideMark => ({
  kind: "elide",
  anchor: { callId },
  tokens,
  at,
});

const toolResult = (callId: string, text = "big output") => ({
  role: "toolResult",
  toolCallId: callId,
  toolName: "bash",
  content: [{ type: "text", text }],
  isError: false,
  timestamp: 5,
});

describe("context marks", () => {
  test("anchor keys round-trip and reject junk", () => {
    expect(anchorKey({ callId: "call_1" })).toBe("call:call_1");
    expect(anchorKey({ timestamp: 42 })).toBe("msg:42");
    expect(parseAnchorKey("call:call_1")).toEqual({ callId: "call_1" });
    expect(parseAnchorKey("msg:42")).toEqual({ timestamp: 42 });
    for (const junk of ["", "call:", "msg:x", "call", "tool:1", "msg:-1"]) {
      expect(parseAnchorKey(junk)).toBeUndefined();
    }
  });

  test("an elided tool result keeps its call id, tool name and error flag", () => {
    const mark = elide("call_1", 1_200);
    const marked = applyMarks([toolResult("call_1")], [mark]) as Record<string, unknown>[];
    expect(marked).toHaveLength(1);
    const result = marked[0]!;
    expect(result.toolCallId).toBe("call_1");
    expect(result.toolName).toBe("bash");
    expect(result.isError).toBe(false);
    expect(result.content).toEqual([{ type: "text", text: elidedAnchorText(mark) }]);
    // Idempotent: the same mark on its own output changes nothing.
    expect(applyMarks(marked, [mark])).toEqual(marked);
  });

  test("no marks returns the original array untouched", () => {
    const messages = [toolResult("call_1")];
    expect(applyMarks(messages, [])).toBe(messages);
    expect(applyMarks(messages, [elide("other", 1)])).toBe(messages);
  });

  test("a message anchor replaces the message and drops its structured prompt", () => {
    const message = { role: "user", content: [{ type: "text", text: "hello" }], richText: [], timestamp: 77 };
    const marked = applyMarks([message], [{ kind: "elide", anchor: { timestamp: 77 }, tokens: 40, at: 1 }]) as Record<
      string,
      unknown
    >[];
    expect(marked[0]!.content).toEqual([{ type: "text", text: elidedAnchorText({ kind: "elide", anchor: { timestamp: 77 }, tokens: 40, at: 1 }) }]);
    expect("richText" in marked[0]!).toBe(false);
  });

  test("an assistant message with a tool call keeps its pair; a pruned result is left alone", () => {
    const assistant = {
      role: "assistant",
      content: [{ type: "toolCall", id: "call_1", name: "bash", arguments: {} }],
      timestamp: 9,
    };
    expect(applyMarks([assistant], [{ kind: "elide", anchor: { timestamp: 9 }, tokens: 1, at: 1 }])).toEqual([assistant]);
    const pruned = { ...toolResult("call_1"), prunedAt: 4 };
    expect(applyMarks([pruned], [elide("call_1", 1)])).toEqual([pruned]);
  });

  test("the last marks entry wins and malformed entries are ignored", () => {
    const entries = [
      { type: "custom", customType: CONTEXT_ENTRY_TYPE, data: { v: 1, marks: [elide("call_1", 10)] } },
      { type: "custom", customType: CONTEXT_ENTRY_TYPE, data: { v: 1, marks: [elide("call_2", 20), { kind: "junk" }] } },
      { type: "custom", customType: CONTEXT_ENTRY_TYPE, data: { v: 2, marks: [] } },
      { type: "custom", customType: "other", data: { v: 1, marks: [] } },
    ];
    const marks = rebuildMarks(entries);
    expect(marks).toHaveLength(1);
    expect(marks[0]).toMatchObject({ kind: "elide", tokens: 20 });
    expect(rebuildMarks([])).toEqual([]);
  });

  test("discipline rebuild keeps the last valid record", () => {
    const entries = [
      { type: "custom", customType: CONTEXT_DISCIPLINE_TYPE, data: { v: 1, strikes: 1 } },
      { type: "custom", customType: CONTEXT_DISCIPLINE_TYPE, data: { v: 1, strikes: 2, revokedAt: 5, reason: "x" } },
      { type: "custom", customType: CONTEXT_DISCIPLINE_TYPE, data: { v: 1, strikes: 99 } },
    ];
    expect(rebuildDiscipline(entries)).toEqual({ strikes: 2, revokedAt: 5, reason: "x" });
    expect(rebuildDiscipline([])).toBe(INITIAL_DISCIPLINE);
  });
});

describe("turn ledger", () => {
  test("the same anchor in two elide calls trips; one call repeating it does not", () => {
    const ledger = contextLedger(100);
    expect(noteElide(ledger, ["call:1", "call:2"])).toBeUndefined();
    expect(noteElide(ledger, ["call:2"])).toBe("same-anchor");
    expect(ledger.elideCalls).toBe(2);
    expect(ledger.mutations).toBe(2);
  });

  test("restore trips only for a mark made this turn", () => {
    const ledger = contextLedger(100);
    expect(noteRestore(ledger, [50])).toBeUndefined();
    expect(noteRestore(ledger, [100])).toBe("restore-same-turn");
    expect(noteRestore(contextLedger(0), [5])).toBeUndefined();
  });

  test("status-spin needs more than three reads and no mutation", () => {
    const still = contextLedger(1);
    const trips = [noteStatus(still, { usedTokens: 1 }), noteStatus(still, { usedTokens: 1 }), noteStatus(still, { usedTokens: 1 })];
    expect(trips.flat()).toEqual([]);
    expect(noteStatus(still, { usedTokens: 1 })).toContain("status-spin");
    const moving = contextLedger(1);
    for (let step = 0; step < 4; step += 1) noteStatus(moving, { usedTokens: 1 });
    notePin(moving);
    expect(noteStatus(moving, { usedTokens: 1 })).not.toContain("status-spin");
  });

  test("a second threshold crossing trips until a compact resets it", () => {
    const ledger = contextLedger(1);
    expect(noteStatus(ledger, { usedTokens: 170, thresholdTokens: 160 })).toEqual([]);
    expect(noteStatus(ledger, { usedTokens: 150, thresholdTokens: 160 })).toEqual([]);
    expect(noteStatus(ledger, { usedTokens: 170, thresholdTokens: 160 })).toContain("threshold-repeat");
    noteCompact(ledger);
    expect(noteStatus(ledger, { usedTokens: 150, thresholdTokens: 160 })).toEqual([]);
    expect(noteStatus(ledger, { usedTokens: 170, thresholdTokens: 160 })).toEqual([]);
  });

  test("trip phrases read as sentences", () => {
    expect(tripPhrase(["same-anchor", "status-spin"])).toBe(
      "elided the same anchor twice in one turn; called status more than three times in one turn without changing anything",
    );
  });
});

describe("context prompt blocks", () => {
  test("availability names the actions, the off state, and the revocation with its reason", () => {
    expect(contextAvailabilityNote("on")).toContain("`viboard_context` is available this turn");
    expect(contextAvailabilityNote("on")).toContain("`compact`");
    expect(contextAvailabilityNote("off")).toContain("unavailable this session");
    const revoked = contextAvailabilityNote("revoked", "elided the same anchor twice in one turn");
    expect(revoked).toContain("revoked for this session");
    expect(revoked).toContain("elided the same anchor twice in one turn");
  });

  test("the warning names the misuse, the rules and the count", () => {
    const warning = contextWarningNote(2, ["batch-ignored"]);
    expect(warning).toContain("Context control warning: 2 of 3");
    expect(warning).toContain("three or more elide calls");
    expect(warning).toContain("Stopping rules");
    expect(contextNoticeText(3, ["same-anchor"])).toContain(`revoked · ${WARNINGS_BEFORE_REVOKE}/${WARNINGS_BEFORE_REVOKE}`);
  });
});

describe("context snapshot", () => {
  const breakdown = {
    usedTokens: 100_000,
    contextWindow: 200_000,
    freeTokens: 100_000,
    thresholdTokens: 160_000,
    categories: [
      { label: "Messages", tokens: 90_000 },
      { label: "Empty", tokens: 0 },
    ],
  };
  const view = {
    categories: [
      {
        label: "Tool output",
        entries: [
          { label: "bash", tokens: 20_000, callId: "call_1", text: "line one\nline two" },
          { label: "user", tokens: 5_000, timestamp: 20, text: "hello" },
          { label: "same", tokens: 1, callId: "call_1" },
          { label: "system", tokens: 9_000 },
        ],
      },
    ],
  };

  test("anchors prefer the call id and skip entries without one", () => {
    expect(anchorOf({ label: "a", tokens: 1, callId: "c", timestamp: 2 })).toEqual({ callId: "c" });
    expect(anchorOf({ label: "a", tokens: 1, timestamp: 2 })).toEqual({ timestamp: 2 });
    expect(anchorOf({ label: "a", tokens: 1 })).toBeUndefined();
    expect([...entriesByAnchor(view).keys()].sort()).toEqual(["call:call_1", "msg:20"]);
  });

  test("the status body carries the window, the threshold, the anchors and the marks", () => {
    const text = snapshotText({ breakdown, view, marks: [elide("call_1", 20_000), { kind: "pin", text: "x", at: 1 }] });
    expect(text).toContain("context 50%");
    expect(text).toContain("compacts at 80%");
    expect(text).toContain("call:call_1 ~20k");
    expect(text).toContain("msg:20 ~5k");
    expect(text).toContain("marks: 1 elided (~20k tokens) · 1 pinned");
    expect(text).not.toContain("~0 tokens");
  });

  test("move details read in the transcript's words", () => {
    expect(moveDetail("elide", 3, 24_100)).toBe("elided 3 results (~24.1k tokens)");
    expect(moveDetail("restore", 1, 8_000)).toBe("restored 1 result (~8k tokens)");
    expect(moveDetail("pin", 2, 0)).toBe("pinned 2 facts");
    expect(formatContextMove(124_000, 82_000, 200_000, "elided 1 result (~20.0k tokens)")).toBe(
      "context 62% → 41% · elided 1 result (~20.0k tokens)",
    );
    expect(formatContextMove(124_000, undefined, 200_000, "compaction requested")).toBe(
      "context 62% → — · compaction requested",
    );
  });

  test("the mark cap is exported for the tool's guard", () => {
    expect(MAX_MARKS).toBe(50);
  });
});
