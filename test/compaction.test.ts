import { describe, expect, test } from "bun:test";
import {
  COMPACT_DELETE_MS,
  COMPACT_REVEAL_MS,
  allocateCompactSegments,
  compactDeleteActive,
  compactDeleteCells,
  compactDeleteProgress,
  compactDeleteState,
  compactMapCells,
  compactMapFromView,
  compactMapGeometry,
  compactRunBusy,
  compactRunCovering,
  compactRunVisible,
  compactScanCell,
  compactSummarizeCategories,
  formatCompactResult,
  type CompactMap,
  type CompactRun,
} from "../src/compaction";

function run(overrides: Partial<CompactRun> = {}): CompactRun {
  return { initiator: "board", phase: "running", startedAt: 1_000, ...overrides };
}

describe("compact segments", () => {
  test("splits used by largest remainder and drops zero weights", () => {
    const segments = allocateCompactSegments(
      [
        { id: "a", label: "A", tokens: 1 },
        { id: "b", label: "B", tokens: 3 },
        { id: "zero", label: "Zero", tokens: 0 },
      ],
      9,
    );
    expect(segments.map(segment => segment.id)).toEqual(["a", "b"]);
    expect(segments.map(segment => segment.tokens)).toEqual([2, 7]);
    expect(segments.reduce((total, segment) => total + segment.tokens, 0)).toBe(9);
  });

  test("an unknown or empty usage allocates nothing", () => {
    expect(allocateCompactSegments([{ id: "a", label: "A", tokens: 1 }], 0)).toEqual([]);
    expect(allocateCompactSegments([{ id: "a", label: "A", tokens: 0 }], 10)).toEqual([]);
    expect(allocateCompactSegments([{ id: "a", label: "A", tokens: Number.NaN }], 10)).toEqual([]);
  });
});

describe("compact map", () => {
  const map: CompactMap = {
    window: 100,
    used: 46,
    free: 34,
    buffer: 20,
    segments: [{ id: "system-prompt", label: "System Prompt", tokens: 46 }],
  };

  test("maps the host breakdown and allocates the categories onto used", () => {
    const compact = compactMapFromView(
      { contextWindow: 1_000, usedTokens: 500, freeTokens: 400, autoCompactBufferTokens: 100 },
      [
        { id: "system-prompt", label: "System Prompt", tokens: 1 },
        { id: "assistant-messages", label: "Assistant Messages", tokens: 3 },
      ],
    );
    expect(compact.window).toBe(1_000);
    expect(compact.segments.reduce((total, segment) => total + segment.tokens, 0)).toBe(500);
    expect(compact.free).toBe(400);
    expect(compact.buffer).toBe(100);
  });

  test("every row yields columns cells and a sub-cell segment takes the cell it overlaps most", () => {
    const cells = compactMapCells(map, 10, 2);
    expect(cells).toHaveLength(20);
    for (let row = 0; row < 2; row += 1) expect(cells.slice(row * 10, (row + 1) * 10)).toHaveLength(10);
    // One row: each cell is 10 units, so cell 4 covers 40..50 and only 6 units are the category.
    const row = compactMapCells(map, 10, 1);
    expect(row[4]).toEqual({ id: "system-prompt", full: false });
    expect(row[5]).toEqual({ id: "free", full: true });
    expect(row[9]).toEqual({ id: "buffer", full: true });
  });

  test("full flips at 70%", () => {
    const seven = compactMapCells(
      { ...map, used: 47, free: 33, segments: [{ id: "a", label: "A", tokens: 47 }] },
      10,
      1,
    );
    expect(seven[4]).toEqual({ id: "a", full: true });
  });

  test("an unknown window keeps every cell aligned", () => {
    const cells = compactMapCells({ ...map, window: 0 }, 8, 1);
    expect(cells).toHaveLength(8);
    expect(cells.every(cell => cell.id === "free")).toBe(true);
  });
});

describe("map geometry", () => {
  test("120 and 85 cells both take the 16-column cap", () => {
    expect(compactMapGeometry(120, 20)).toEqual({ columns: 16, rows: 16, gap: " " });
    expect(compactMapGeometry(85, 20)).toEqual({ columns: 16, rows: 16, gap: " " });
  });

  test("a narrow pane takes fewer columns and no gap", () => {
    expect(compactMapGeometry(30, 5)).toEqual({ columns: 15, rows: 5, gap: "" });
    expect(compactMapGeometry(19, 5)).toBeUndefined();
  });

  test("rows clamp to the available height", () => {
    expect(compactMapGeometry(80, 1)?.rows).toBe(1);
    expect(compactMapGeometry(80, 99)?.rows).toBe(16);
  });
});

describe("run visibility", () => {
  test("a running run waits out the reveal; settled phases paint at once", () => {
    expect(compactRunVisible(run(), 1_000 + COMPACT_REVEAL_MS - 1)).toBe(false);
    expect(compactRunVisible(run(), 1_000 + COMPACT_REVEAL_MS)).toBe(true);
    for (const phase of ["settling", "done", "failed"] as const) {
      expect(compactRunVisible(run({ phase }), 1_000)).toBe(true);
    }
    expect(compactRunVisible(undefined, 1_000)).toBe(false);
  });

  test("only a board run covers Input, and only running or settling is busy", () => {
    expect(compactRunCovering(run(), 2_000)).toBe(true);
    expect(compactRunCovering(run({ phase: "done" }), 1_000)).toBe(true);
    expect(compactRunCovering(run({ initiator: "host" }), 2_000)).toBe(false);
    expect(compactRunCovering(run({ initiator: "host", phase: "failed" }), 2_000)).toBe(false);
    expect(compactRunBusy(run())).toBe(true);
    expect(compactRunBusy(run({ phase: "settling" }))).toBe(true);
    expect(compactRunBusy(run({ phase: "done" }))).toBe(false);
    expect(compactRunBusy(undefined)).toBe(false);
  });

  test("the scan steps every 120 ms and wraps", () => {
    expect(compactScanCell(0, 0, 10)).toBe(0);
    expect(compactScanCell(119, 0, 10)).toBe(0);
    expect(compactScanCell(120, 0, 10)).toBe(1);
    expect(compactScanCell(1_199, 0, 10)).toBe(9);
    expect(compactScanCell(1_200, 0, 10)).toBe(0);
    expect(compactScanCell(500, 0, 0)).toBe(0);
  });
});

describe("delete sweep", () => {
  const map: CompactMap = {
    window: 10_000,
    used: 5_000,
    free: 4_000,
    buffer: 1_000,
    segments: [{ id: "system-prompt", label: "System Prompt", tokens: 5_000 }],
  };
  const settled = (overrides: Partial<CompactRun> = {}): CompactRun =>
    run({ phase: "done", map, beforeTokens: 5_000, afterTokens: 2_000, finishedAt: 0, deleteStartedAt: 0, ...overrides });

  test("progress runs only for a settled run with a committed pair", () => {
    expect(compactDeleteProgress(settled(), 0)).toBe(0);
    expect(compactDeleteProgress(settled(), COMPACT_DELETE_MS / 2)).toBe(0.5);
    expect(compactDeleteProgress(settled(), COMPACT_DELETE_MS + 50)).toBe(1);
    expect(compactDeleteProgress(run({ phase: "running", map, beforeTokens: 5_000, afterTokens: 2_000 }), 2_000)).toBeUndefined();
    expect(compactDeleteProgress(run({ phase: "done", beforeTokens: 5_000, afterTokens: 2_000 }), 2_000)).toBeUndefined();
    expect(compactDeleteProgress(settled({ afterTokens: 5_000 }), 2_000)).toBeUndefined();
    expect(compactDeleteProgress(settled({ afterTokens: 6_000 }), 2_000)).toBeUndefined();
    expect(compactDeleteProgress(settled({ phase: "failed" }), 2_000)).toBeUndefined();
  });

  test("the removed span is the after..before tail of the used run", () => {
    expect(compactDeleteCells(settled(), 10)).toEqual({ from: 2, to: 4 });
    // Clamped to the map's own used count.
    expect(compactDeleteCells(settled({ beforeTokens: 8_000, afterTokens: 4_000 }), 10)).toEqual({ from: 4, to: 4 });
    expect(compactDeleteCells(settled({ afterTokens: 5_000 }), 10)).toBeUndefined();
  });

  test("the sweep erases the tail cells first and keeps one leading cell", () => {
    const third = compactDeleteState(settled(), 10, COMPACT_DELETE_MS / 3)!;
    expect(third).toEqual({ from: 2, to: 4, span: 3, gone: 1, leading: 3 });
    expect(compactDeleteActive(settled(), COMPACT_DELETE_MS / 2)).toBe(true);
    expect(compactDeleteActive(settled(), COMPACT_DELETE_MS)).toBe(false);
    expect(compactDeleteState(settled(), 10, COMPACT_DELETE_MS)?.gone).toBe(3);
  });
});

describe("summarize categories", () => {
  test("maps the real summarize set's message shapes onto the viewer categories", () => {
    expect(
      compactSummarizeCategories([
        { role: "user", content: "hello" },
        {
          role: "assistant",
          content: [{ type: "thinking" }, { type: "text" }, { type: "toolCall" }],
        },
        { role: "toolResult", content: [] },
        { role: "bashExecution", content: "ls" },
        { role: "custom", content: "note" },
      ]),
    ).toEqual(["user-messages", "assistant-messages", "assistant-thinking", "tool-calls", "tool-output"]);
  });

  test("dedupes, ignores empty assistants, and splits server tool blocks", () => {
    expect(compactSummarizeCategories([])).toEqual([]);
    expect(compactSummarizeCategories([{ role: "assistant", content: [] }])).toEqual([]);
    expect(
      compactSummarizeCategories([
        { role: "assistant", content: [{ type: "anthropicServerTool", block: { type: "server_tool_use" } }] },
        { role: "assistant", content: [{ type: "anthropicServerTool", block: { type: "web_search_tool_result" } }] },
        { role: "assistant", content: [{ type: "text" }] },
        { role: "assistant", content: [{ type: "text" }] },
      ]),
    ).toEqual(["assistant-messages", "tool-calls", "tool-output"]);
    // A missing role contributes nothing.
    expect(compactSummarizeCategories([{}])).toEqual([]);
  });
});

describe("result line", () => {
  test("uses the committed before and after counts", () => {
    expect(formatCompactResult({ beforeTokens: 182_400, afterTokens: 40_000 })).toBe(
      "compacted · 182.4k → 40k tokens",
    );
    expect(formatCompactResult({ beforeTokens: 182_400 })).toBe("compacted · 182.4k tokens before");
    expect(formatCompactResult({})).toBe("compacted");
  });
});
