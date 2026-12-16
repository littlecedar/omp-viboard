import { describe, expect, test } from "bun:test";
import {
  COMPACT_CLEAR_DELAY_MS,
  COMPACT_CLEAR_MS,
  COMPACT_CLEAR_STEP_MS,
  COMPACT_DELETE_MS,
  COMPACT_LANDING_MS,
  COMPACT_MARQUEE_STEP_MS,
  COMPACT_MARQUEE_TEXT,
  COMPACT_PRESENTATION,
  COMPACT_REVEAL_MS,
  COMPACT_SHORT_LABEL,
  allocateCompactSegments,
  compactClearedMap,
  compactClearedTokens,
  compactClearSteps,
  compactDeleteActive,
  compactDeleteCells,
  compactDeleteProgress,
  compactDeleteState,
  compactDisplayUsed,
  compactDismissAt,
  compactLandedMap,
  compactMapCells,
  compactMapFromView,
  compactMapGeometry,
  compactMarqueeText,
  compactRunBusy,
  compactRunPainted,
  compactRunVisible,
  compactScanCell,
  compactScanGlow,
  compactStage,
  compactSummarizeCategories,
  compactSweepUsed,
  compactSweptMap,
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
    // Free and buffer never own cells: the tail is padding only, enough to complete the grid.
    expect(row[9]).toEqual({ id: "free", full: true });
    expect(row.some(cell => cell.id === "buffer")).toBe(false);
  });

  test("padding is sized by the rectangle, not by the free or buffer tokens", () => {
    const tight = { ...map, free: 1, buffer: 99 };
    const loose = { ...map, free: 99, buffer: 1 };
    expect(compactMapCells(tight, 10, 1)).toEqual(compactMapCells(loose, 10, 1));
    // 46 used of 100 over 10 cells: five category cells, five padding cells.
    expect(compactMapCells(map, 10, 1).filter(cell => cell.id === "free")).toHaveLength(5);
    // A map that fills the window has no padding at all.
    const full = { ...map, used: 100, free: 0, buffer: 0, segments: [{ id: "a", label: "A", tokens: 100 }] };
    expect(compactMapCells(full, 10, 1).every(cell => cell.id === "a")).toBe(true);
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
  test("the grid spreads across the pane instead of capping at 16 columns", () => {
    expect(compactMapGeometry(120, 20)).toEqual({ columns: 60, rows: 20, gap: " " });
    expect(compactMapGeometry(85, 20)).toEqual({ columns: 43, rows: 20, gap: " " });
    expect(compactMapGeometry(72, 20)).toEqual({ columns: 36, rows: 20, gap: " " });
  });

  test("a narrow pane takes one column per cell and no gap", () => {
    expect(compactMapGeometry(71, 5)).toEqual({ columns: 71, rows: 5, gap: "" });
    expect(compactMapGeometry(30, 5)).toEqual({ columns: 30, rows: 5, gap: "" });
    expect(compactMapGeometry(19, 5)).toBeUndefined();
  });

  test("the painted row spans the pane at every width, off by at most the parity cell", () => {
    for (let width = 20; width <= 200; width += 1) {
      const geometry = compactMapGeometry(width, 8)!;
      const painted = geometry.columns + (geometry.columns - 1) * geometry.gap.length;
      expect(painted).toBeGreaterThanOrEqual(width - 1);
      expect(painted).toBeLessThanOrEqual(width);
    }
  });

  test("rows fill the available height", () => {
    expect(compactMapGeometry(80, 1)?.rows).toBe(1);
    expect(compactMapGeometry(80, 99)?.rows).toBe(99);
  });
});

describe("run visibility", () => {
  test("a running run waits out the reveal; settled phases paint at once", () => {
    expect(compactRunVisible(run(), 1_000 + COMPACT_REVEAL_MS - 1)).toBe(false);
    expect(compactRunVisible(run(), 1_000 + COMPACT_REVEAL_MS)).toBe(true);
    // A host auto-compaction paints on the same clock: only the reveal gates the panel.
    expect(compactRunVisible(run({ initiator: "host" }), 1_000 + COMPACT_REVEAL_MS)).toBe(true);
    for (const phase of ["settling", "done", "failed"] as const) {
      expect(compactRunVisible(run({ phase }), 1_000)).toBe(true);
    }
    expect(compactRunVisible(undefined, 1_000)).toBe(false);
  });

  test("only running or settling is busy", () => {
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

describe("scan glow", () => {
  test("trails the band, wraps, and dims with the phase", () => {
    // Head 20: the band is 20..22, so the tail starts at 19 and never lights ahead of it.
    expect(compactScanGlow(19, 20, 64, 0)).toBeCloseTo(1);
    const beam = compactScanGlow(18, 20, 64, 0);
    expect(beam).toBeGreaterThan(0);
    expect(beam).toBeLessThan(1);
    expect(compactScanGlow(22, 20, 64, 0)).toBe(0);
    expect(compactScanGlow(21, 20, 64, 0)).toBe(0);
    expect(compactScanGlow(23, 20, 64, 0)).toBe(0);
    // Wrapping: head 1 (lead 3), index 0 is 3 behind the lead; 62 is five behind.
    expect(compactScanGlow(0, 1, 64, 0)).toBeCloseTo(1);
    expect(compactScanGlow(62, 1, 64, 0)).toBeGreaterThan(0);
    // The half-count guard keeps ahead cells from wrapping into a tail on the 10-cell grid.
    expect(compactScanGlow(7, 4, 10, 0)).toBe(0);
    expect(compactScanGlow(3, 4, 10, 0)).toBeCloseTo(1);
    // The phase slides the tail between steps: the same cell dims by one step later.
    expect(compactScanGlow(19, 20, 64, 1)).toBeLessThan(compactScanGlow(19, 20, 64, 0));
    // The tail ends six cells behind the band.
    expect(compactScanGlow(13, 20, 64, 0)).toBe(0);
    expect(compactScanGlow(12, 20, 64, 0)).toBe(0);
    expect(compactScanGlow(0, 0, 0, 0)).toBe(0);
  });
});

describe("short labels", () => {
  test("covers every presentation id", () => {
    expect(Object.keys(COMPACT_SHORT_LABEL).sort()).toEqual(Object.keys(COMPACT_PRESENTATION).sort());
    for (const label of Object.values(COMPACT_SHORT_LABEL)) {
      expect(typeof label).toBe("string");
      expect(label.length).toBeGreaterThan(0);
    }
  });
});

describe("compaction stage", () => {
  const map: CompactMap = {
    window: 10_000,
    used: 5_000,
    free: 4_000,
    buffer: 1_000,
    segments: [{ id: "system-prompt", label: "System Prompt", tokens: 5_000 }],
  };

  test("follows the run from scan through summarize, commit, sweep, and landing", () => {
    expect(compactStage(undefined, 0)).toBeUndefined();
    expect(compactStage(run({ phase: "failed" }), 0)).toBeUndefined();
    expect(compactStage(run(), 0)).toBe("scanning");
    expect(compactStage(run({ summarizing: ["user-messages"] }), 0)).toBe("summarizing");
    expect(compactStage(run({ summarizing: ["user-messages"], afterTokens: 2_000 }), 0)).toBe("committing");
    const settled = run({
      phase: "done",
      map,
      beforeTokens: 5_000,
      afterTokens: 2_000,
      finishedAt: 0,
      deleteStartedAt: 0,
    });
    expect(compactStage(settled, 10)).toBe("clearing");
    expect(compactStage(settled, COMPACT_DELETE_MS + 1)).toBe("landing");
    // A settled run with no committed sweep lands at once.
    expect(compactStage(run({ phase: "settling", finishedAt: 0 }), 0)).toBe("landing");
  });
});

describe("compaction marquee", () => {
  test("repeats the notice and travels left one cell per tick", () => {
    const width = 40;
    const first = compactMarqueeText(width, 1_000, 1_000);
    expect(first).toContain(COMPACT_MARQUEE_TEXT);
    expect(first).toContain(`${COMPACT_MARQUEE_TEXT}${COMPACT_MARQUEE_TEXT}`);
    expect(first).toHaveLength(width);
    const next = compactMarqueeText(width, 1_000 + COMPACT_MARQUEE_STEP_MS, 1_000);
    expect(next.slice(0, width - 1)).toBe(first.slice(1));
    expect(next).not.toBe(first);
    // A full text-length of ticks wraps back to the same window.
    const wrapped = compactMarqueeText(
      width,
      1_000 + COMPACT_MARQUEE_STEP_MS * COMPACT_MARQUEE_TEXT.length,
      1_000,
    );
    expect(wrapped).toBe(first);
    expect(compactMarqueeText(0, 1_000)).toBe("");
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

  test("retires when the landing ends", () => {
    const landed = COMPACT_DELETE_MS + COMPACT_LANDING_MS;
    expect(compactDismissAt(settled())).toBe(landed);
    // The commit starts the sweep even when the run finished later.
    expect(compactDismissAt(settled({ finishedAt: 400 }))).toBe(landed);
    // No map or no committed pair: nothing sweeps, so the frame ends at the finish, with no hold.
    expect(compactDismissAt(settled({ map: undefined, finishedAt: 400 }))).toBe(400);
    expect(compactDismissAt(settled({ afterTokens: undefined, finishedAt: 400 }))).toBe(400);
    expect(compactDismissAt(settled({ phase: "failed", finishedAt: 400 }))).toBe(400);
  });

  test("a settled run paints nothing past its dismissal", () => {
    const end = COMPACT_DELETE_MS + COMPACT_LANDING_MS;
    expect(compactRunPainted(settled(), end - 1)).toBe(true);
    expect(compactRunPainted(settled(), end)).toBe(false);
    // Without a sweep the frame ends at the finish: no held card, the thread row carries the result.
    expect(compactRunPainted(settled({ map: undefined, finishedAt: 400 }), 400)).toBe(false);
    // A failed run paints until the extension's own failed hold clears it.
    expect(compactRunPainted(settled({ phase: "failed", finishedAt: 400 }), 400)).toBe(true);
    // The reveal still gates a running run.
    expect(compactRunPainted(run(), 1_000 + COMPACT_REVEAL_MS - 1)).toBe(false);
    expect(compactRunPainted(undefined, 0)).toBe(false);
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

  test("the landed map is clipped to the committed after", () => {
    expect(compactLandedMap(settled())).toEqual({
      window: 10_000,
      used: 2_000,
      free: 7_000,
      buffer: 1_000,
      segments: [{ id: "system-prompt", label: "System Prompt", tokens: 2_000 }],
    });
    // The clears the run reached change the sweep's start, never the landed arrangement.
    expect(compactLandedMap(settled({ clearedTokens: 3_500 }))?.used).toBe(2_000);
    expect(compactLandedMap(settled({ map: undefined }))).toBeUndefined();
    expect(compactLandedMap(settled({ afterTokens: undefined }))).toBeUndefined();
    // Already at or under the committed after: nothing to clip.
    const tiny = { ...map, used: 1_000, free: 8_000 };
    expect(compactLandedMap(settled({ map: tiny }))).toEqual(tiny);
  });
});

describe("display count", () => {
  const map: CompactMap = {
    window: 10_000,
    used: 5_000,
    free: 4_000,
    buffer: 1_000,
    segments: [
      { id: "system-prompt", label: "System Prompt", tokens: 2_000 },
      { id: "user-messages", label: "User", tokens: 1_500 },
      { id: "tool-output", label: "Output", tokens: 1_500 },
    ],
  };

  test("follows the running clear schedule before the commit", () => {
    const clearing = run({ map, summarizing: ["user-messages"], mapAt: 1_000, summarizingAt: 1_000 });
    expect(compactDisplayUsed(clearing, 1_000 + COMPACT_CLEAR_DELAY_MS - 1)).toBe(5_000);
    expect(compactDisplayUsed(clearing, 1_000 + COMPACT_CLEAR_DELAY_MS + COMPACT_CLEAR_MS / 2)).toBe(4_250);
    expect(compactDisplayUsed(clearing, 1_000 + COMPACT_CLEAR_DELAY_MS + COMPACT_CLEAR_MS)).toBe(3_500);
    // No summarize set: the snapshot count, unmoved.
    expect(compactDisplayUsed(run({ map }), 9_999)).toBe(5_000);
  });

  test("walks from the arrangement the grid reached down to the committed after", () => {
    const committed = run({
      phase: "settling",
      map,
      beforeTokens: 5_000,
      afterTokens: 2_000,
      clearedTokens: 1_500,
      deleteStartedAt: 0,
      finishedAt: 0,
    });
    // The partial clear the commit froze, not the raw host before.
    expect(compactDisplayUsed(committed, 0)).toBe(3_500);
    expect(compactDisplayUsed(committed, COMPACT_DELETE_MS / 2)).toBe(2_750);
    expect(compactDisplayUsed(committed, COMPACT_DELETE_MS)).toBe(2_000);
    // A settled run with no committed pair keeps the map's own count.
    expect(compactDisplayUsed(run({ phase: "done", map }), 0)).toBe(5_000);
    expect(compactDisplayUsed(run(), 0)).toBeUndefined();
    expect(compactDisplayUsed(undefined, 0)).toBeUndefined();
  });
});

describe("running clear sweep", () => {
  const map: CompactMap = {
    window: 10_000,
    used: 5_000,
    free: 4_000,
    buffer: 1_000,
    segments: [
      { id: "system-prompt", label: "System Prompt", tokens: 2_000 },
      { id: "user-messages", label: "User", tokens: 1_500 },
      { id: "tool-output", label: "Output", tokens: 1_500 },
    ],
  };
  const sweeping = (overrides: Partial<CompactRun> = {}): CompactRun =>
    run({ map, summarizing: ["user-messages", "tool-output"], ...overrides });

  test("one step per summarized category, in set order, after the cascade delay", () => {
    const steps = compactClearSteps(sweeping());
    expect(steps.map(step => step.id)).toEqual(["user-messages", "tool-output"]);
    expect(steps[0]).toEqual({
      id: "user-messages",
      start: COMPACT_CLEAR_DELAY_MS,
      end: COMPACT_CLEAR_DELAY_MS + COMPACT_CLEAR_MS,
    });
    expect(steps[1]!.start).toBe(COMPACT_CLEAR_DELAY_MS + COMPACT_CLEAR_STEP_MS);
    // A duplicate id is one item; no summarize set or no snapshot means no schedule.
    expect(compactClearSteps(sweeping({ summarizing: ["tool-output", "tool-output"] }))).toHaveLength(1);
    expect(compactClearSteps(sweeping({ summarizing: [] }))).toEqual([]);
    expect(compactClearSteps(run({ map }))).toEqual([]);
    expect(compactClearSteps(undefined)).toEqual([]);
  });

  test("the commit cuts every pending step", () => {
    const mid = 1_000 + COMPACT_CLEAR_DELAY_MS + COMPACT_CLEAR_MS * 3;
    expect(compactClearSteps(sweeping({ phase: "settling" }))).toEqual([]);
    expect(compactClearSteps(sweeping({ phase: "done" }))).toEqual([]);
    expect(compactClearSteps(sweeping({ phase: "failed" }))).toEqual([]);
    expect(compactClearedMap(sweeping(), mid)?.used).toBe(2_000);
    // Settled runs paint their snapshot: nothing synthetic survives the process.
    expect(compactClearedMap(sweeping({ phase: "settling" }), mid)).toEqual(map);
    expect(compactClearedMap(sweeping({ phase: "done" }), mid)).toEqual(map);
  });

  test("a late summarize set starts the schedule from its arrival", () => {
    const late = sweeping({ mapAt: 1_100, summarizingAt: 6_000 });
    // The set landed long after the base: no step is overdue on arrival.
    expect(compactClearedMap(late, 6_000)).toEqual(map);
    expect(compactClearedMap(late, 6_000 + COMPACT_CLEAR_DELAY_MS - 1)).toEqual(map);
    const half = compactClearedMap(late, 6_000 + COMPACT_CLEAR_DELAY_MS + 100)!;
    expect(half.segments.find(segment => segment.id === "user-messages")!.tokens).toBe(1_187.5);
  });

  test("a map arriving after the set gates the schedule on the map", () => {
    const late = sweeping({ summarizingAt: 1_100, mapAt: 2_000 });
    expect(compactClearedMap(late, 2_000 + COMPACT_CLEAR_DELAY_MS - 1)).toEqual(map);
    const half = compactClearedMap(late, 2_000 + COMPACT_CLEAR_DELAY_MS + 100)!;
    expect(half.segments.find(segment => segment.id === "user-messages")!.tokens).toBe(1_187.5);
  });

  test("clears items in order and hands their tokens to free", () => {
    const at = (elapsed: number): CompactMap => compactClearedMap(sweeping(), 1_000 + elapsed)!;
    // Before the first window nothing has moved.
    expect(at(COMPACT_CLEAR_DELAY_MS - 1)).toEqual(map);
    // Partway through the first item: it shrinks while the second has not started.
    const half = at(COMPACT_CLEAR_DELAY_MS + 100);
    expect(half.segments.find(segment => segment.id === "user-messages")!.tokens).toBe(1_187.5);
    expect(half.segments.find(segment => segment.id === "tool-output")!.tokens).toBe(1_500);
    expect(half.segments.find(segment => segment.id === "system-prompt")!.tokens).toBe(2_000);
    expect(half.used).toBe(4_687.5);
    expect(half.free).toBe(4_312.5);
    // Both items done: only the untouched category is left and free owns the rest.
    const done = at(COMPACT_CLEAR_DELAY_MS + COMPACT_CLEAR_STEP_MS + COMPACT_CLEAR_MS);
    expect(done.segments.map(segment => segment.id)).toEqual(["system-prompt"]);
    expect(done.used).toBe(2_000);
    expect(done.free).toBe(7_000);
    expect(done.buffer).toBe(1_000);
  });

  test("a short run snapshots the partial clear its measured duration allowed", () => {
    // The commit can land before the schedule finishes: the snapshot is the partial arrangement.
    const early = compactClearedTokens(sweeping(), 1_000 + COMPACT_CLEAR_DELAY_MS + COMPACT_CLEAR_MS / 4);
    expect(early).toBeGreaterThan(0);
    expect(early).toBeLessThan(1_500);
    // At the first item's end the second is partway in.
    const mixed = compactClearedTokens(sweeping(), 1_000 + COMPACT_CLEAR_DELAY_MS + COMPACT_CLEAR_MS);
    expect(mixed).toBeCloseTo(1_500 + (1_500 * (COMPACT_CLEAR_MS - COMPACT_CLEAR_STEP_MS)) / COMPACT_CLEAR_MS, 5);
    // The snapshot is phase-free: it is taken at the commit, whatever phase the run already holds.
    expect(compactClearedTokens(sweeping({ phase: "settling" }), 1_000 + COMPACT_CLEAR_DELAY_MS + COMPACT_CLEAR_MS)).toBeCloseTo(mixed, 5);
    expect(compactClearedTokens(sweeping({ summarizing: [] }), 9_999)).toBe(0);
    expect(compactClearedTokens(undefined, 9_999)).toBe(0);
  });

  test("a running run that already carries the commit paints the frozen arrangement", () => {
    // noteCompactCommit clears the summarize set while the phase is still running: no frame in that
    // window may repaint the unswept snapshot.
    const committed = sweeping({ beforeTokens: 5_000, afterTokens: 2_000, clearedTokens: 2_000 });
    const mid = 1_000 + COMPACT_CLEAR_DELAY_MS + 100;
    const frozen = compactClearedMap(committed, mid)!;
    expect(frozen.used).toBe(3_000);
    expect(frozen.free).toBe(6_000);
    expect(frozen.segments.map(segment => segment.id)).toEqual(["system-prompt", "user-messages"]);
    expect(frozen).toEqual(compactSweptMap(committed)!);
    // Floored at the committed after when the clears over-shrank.
    expect(compactClearedMap({ ...committed, clearedTokens: 3_500 }, mid)!.used).toBe(2_000);
    // Before the commit the same run still clears live, on the schedule.
    expect(compactClearedMap(sweeping(), mid)!.used).toBe(4_687.5);
  });

  test("the settled sweep starts from the compacted arrangement", () => {
    const committed = sweeping({
      phase: "settling",
      beforeTokens: 5_000,
      afterTokens: 2_000,
      clearedTokens: 2_000,
    });
    expect(compactSweepUsed(committed)).toBe(3_000);
    const swept = compactSweptMap(committed)!;
    expect(swept.used).toBe(3_000);
    expect(swept.free).toBe(6_000);
    expect(swept.segments.map(segment => segment.id)).toEqual(["system-prompt", "user-messages"]);
    // The span is the removal the commit still drops, not the cells the run already cleared.
    expect(compactDeleteCells(committed, 10)).toEqual({ from: 2, to: 2 });
    expect(compactDeleteCells(committed, 10)).not.toEqual(compactDeleteCells(sweeping({ phase: "settling", beforeTokens: 5_000, afterTokens: 2_000 }), 10));
    // An over-cleared run lands on the committed after: no sweep remains.
    const over = { ...committed, clearedTokens: 3_500 };
    expect(compactSweepUsed(over)).toBe(2_000);
    expect(compactDeleteCells(over, 10)).toBeUndefined();
    // No pair: the sweep's start is unknown and the map is the plain snapshot.
    expect(compactSweepUsed(run({ map, clearedTokens: 2_000 }))).toBeUndefined();
    expect(compactSweptMap(run({ map }))).toEqual(map);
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
