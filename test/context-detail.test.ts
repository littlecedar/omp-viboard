import { describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import {
  ContextDetailModel,
  FULL_BREAKDOWN_UNAVAILABLE,
  PENDING_METHOD_LABEL,
  WORKER_BREAKDOWN_UNAVAILABLE,
  WORKER_CONTEXT_UNAVAILABLE,
  categoryColor,
  compactionCountLine,
  detailMeterCells,
  entryBodyLines,
  entryHeaderText,
  entryMetaLines,
  entryPreviewLines,
  groupHeaderText,
  overviewFactsLines,
  overviewHeaderDetail,
  overviewRows,
  pendingCompactionLine,
  roomLine,
  snapcompactLines,
  speculationLine,
  tokenEstimate,
  type ContextDetailCategory,
  type ContextDetailData,
  type ContextDetailEntry,
} from "../src/context-detail";

function category(id: string, label: string, tokens: number, entries: ContextDetailEntry[] = []): ContextDetailCategory {
  return { id, label, tokens, entries };
}

function entry(overrides: Partial<ContextDetailEntry> & { id: string; label: string; text: string; tokens: number }): ContextDetailEntry {
  return { ...overrides };
}

const SYSTEM_ENTRY = entry({
  id: "sys-1",
  label: "System Prompt",
  text: "Base system instructions.",
  tokens: 10_000,
});

const LONG_BODY = Array.from({ length: 24 }, (_, index) => `Body line ${index + 1}`).join("\n");

function detailData(): ContextDetailData {
  return {
    breakdown: {
      contextWindow: 200_000,
      usedTokens: 84_000,
      autoCompactBufferTokens: 16_000,
      freeTokens: 100_000,
      thresholdTokens: 170_000,
      snapcompact: {
        visionCapable: true,
        systemPrompt: {
          applied: true,
          textTokens: 20_000,
          frames: 2,
          imageTokens: 8_000,
          savedTokens: 12_000,
          scope: "agents-md",
        },
        toolResults: {
          total: 3,
          swapped: 2,
          textTokens: 15_000,
          frames: 2,
          imageTokens: 7_000,
          savedTokens: 7_000,
        },
        savedTokens: 19_000,
      },
    },
    categories: [
      category("system-prompt", "System Prompt", 10_000, [SYSTEM_ENTRY]),
      category("assistant-messages", "Assistant Messages", 60_000, [
        entry({
          id: "a-1",
          label: "Assistant reply",
          text: LONG_BODY,
          tokens: 45_000,
          info: "assistant",
          path: `${homedir()}/project/src/file.ts`,
          callId: "call_1",
          timestamp: Date.UTC(2026, 0, 2, 3, 4, 5),
        }),
        entry({
          id: "a-2",
          label: "Grouped reasoning",
          text: "Reasoning detail.",
          tokens: 9_000,
          thinkingGroup: { id: "g1", label: "Thinking block", tokens: 9_000 },
        }),
      ]),
      category("user-messages", "User / Developer Messages", 20_000, [
        entry({ id: "u-1", label: "User request", text: "Please audit.", tokens: 8_000 }),
        entry({ id: "u-2", label: "Interrupted tool", text: "Cut off.", tokens: 0, interrupted: true }),
      ]),
    ],
    notices: ["History truncated at 100 entries"],
  };
}

describe("context detail helpers", () => {
  test("overview rows allocate used by largest remainder, then buffer and free, with child rows", () => {
    const data = detailData();
    const rows = overviewRows(data);
    expect(rows.map(row => row.key)).toEqual([
      "system-prompt",
      "assistant-messages",
      "user-messages",
      "buffer",
      "free",
    ]);
    // 84,000 used across 10k/60k/20k weights: 9333.33, 56000, 18666.67 -> remainder to user.
    expect(rows[0]).toMatchObject({ label: "System Prompt", tokens: 9_333, tokenColumn: "9.3K" });
    expect(rows[1]).toMatchObject({ tokens: 56_000, tokenColumn: " 56K" });
    expect(rows[2]).toMatchObject({ tokens: 18_667, tokenColumn: " 19K" });
    expect(rows[3]).toMatchObject({ label: "Auto-Compact Buffer", tokens: 16_000, tokenColumn: " 16K" });
    expect(rows[4]).toMatchObject({ label: "Free Space", tokens: 100_000, tokenColumn: "100K" });
    expect(rows[0]!.shareColumn.trim()).toBe("4.7%");
    expect(rows[1]!.shareColumn.trim()).toBe("28.0%");
    expect(rows[2]!.shareColumn.trim()).toBe("9.3%");
    expect(rows[3]!.shareColumn.trim()).toBe("8.0%");
    expect(rows[4]!.shareColumn.trim()).toBe("50.0%");
    // Categories with entries are openable; buffer and free are not.
    expect(rows[0]!.category).toBeDefined();
    expect(rows[3]!.category).toBeUndefined();
    expect(rows[4]!.category).toBeUndefined();

    const withChild: ContextDetailData = {
      ...data,
      breakdown: { ...data.breakdown, usedTokens: 5_000 },
      categories: [
        {
          id: "skills",
          label: "Skills",
          tokens: 5_000,
          entries: [],
          children: [{ key: "skill-child", id: "skills", label: "Child skill", tokens: 5_000, entries: [] }],
        },
      ],
    };
    const childRows = overviewRows(withChild);
    expect(childRows[1]).toMatchObject({ key: "skill-child", child: true, label: "Child skill", tokens: 5_000 });
    expect(categoryColor("system-prompt")).toBe("accent");
    expect(categoryColor("buffer")).toBe("warning");
    expect(categoryColor("unknown")).toBe("text");
  });

  test("detail meter cells stack categories, buffer, free and the threshold overlay", () => {
    const breakdown = {
      contextWindow: 100,
      usedTokens: 50,
      autoCompactBufferTokens: 10,
      freeTokens: 40,
      thresholdTokens: 80,
    };
    const categories = [
      category("system-prompt", "System Prompt", 10),
      category("assistant-messages", "Assistant Messages", 40),
    ];
    const cells = detailMeterCells(breakdown, categories, 25, 1);
    expect(cells).toHaveLength(25);
    expect(cells.slice(0, 3).map(cell => cell.id)).toEqual(["system-prompt", "system-prompt", "system-prompt"]);
    expect(cells.slice(3, 13).map(cell => cell.id)).toEqual(Array(10).fill("assistant-messages"));
    expect(cells.slice(13, 15).map(cell => cell.id)).toEqual(["buffer", "buffer"]);
    expect(cells.slice(15, 20).map(cell => cell.id)).toEqual(Array(5).fill("free"));
    expect(cells[20]).toEqual({ id: "threshold", symbol: "context.compaction", color: "warning" });
    expect(cells.slice(21).every(cell => cell.id === "free")).toBe(true);
    expect(cells[13]!.symbol).toBe("context.buffer");
    expect(cells[13]!.color).toBe("warning");
    expect(cells[15]!.color).toBe("dim");

    const stacked = detailMeterCells(breakdown, categories, 10, 2);
    expect(stacked).toHaveLength(20);
    expect(stacked[16]!.id).toBe("threshold");
    // Unknown windows paint free cells only.
    const unknown = detailMeterCells({ ...breakdown, contextWindow: 0 }, categories, 5);
    expect(unknown.every(cell => cell.id === "free")).toBe(true);
  });

  test("usage, room and count lines use host wording", () => {
    expect(overviewHeaderDetail({ contextPercent: 42, contextTokens: 84_000, contextWindow: 200_000 })).toBe(
      "42% used · 84K of 200K",
    );
    expect(overviewHeaderDetail({ contextTokens: 84_000, contextWindow: 200_000 })).toBe("42% used · 84K of 200K");
    expect(overviewHeaderDetail({ contextWindow: 200_000 })).toBeUndefined();
    expect(overviewHeaderDetail({ contextTokens: 1, contextWindow: 0 })).toBeUndefined();

    expect(compactionCountLine(0)).toBeUndefined();
    expect(compactionCountLine(undefined)).toBeUndefined();
    expect(compactionCountLine(1)).toBe("Compacted once");
    expect(compactionCountLine(2)).toBe("Compacted 2 times");

    expect(
      overviewFactsLines({
        contextPercent: 42,
        contextTokens: 84_000,
        contextWindow: 200_000,
        compactionPercent: 85,
        compactionCount: 2,
        speculationState: "running",
        pendingCompaction: { method: "remote", reason: "model-switch", targetTokens: 64_000 },
      }),
    ).toEqual([
      "84K of 200K tokens",
      "Compacted 2 times",
      "Auto-compact at 85%",
      "Compaction summary in progress",
      "Server compaction to <64k tokens on send (model switch) · click ⇲ to cancel",
    ]);

    expect(roomLine({ contextWindow: 200_000, usedTokens: 84_000, freeTokens: 100_000, thresholdTokens: 170_000 })).toBe(
      "86K left before auto-compaction at 85%",
    );
    expect(roomLine({ contextWindow: 200_000, usedTokens: 180_000, freeTokens: 20_000, thresholdTokens: 170_000 })).toBe(
      "Past auto-compaction at 85%",
    );
    expect(roomLine({ contextWindow: 200_000, usedTokens: 84_000, freeTokens: 100_000 })).toBe("100K free");
  });

  test("speculation and pending-compaction lines cover labels, budgets and reasons", () => {
    expect(speculationLine("idle")).toBeUndefined();
    expect(speculationLine(undefined)).toBeUndefined();
    expect(speculationLine("running")).toBe("Compaction summary in progress");
    expect(speculationLine("armed")).toBe("Compaction summary ready");

    expect(Object.keys(PENDING_METHOD_LABEL)).toEqual([
      "remote",
      "snapcompact",
      "handoff",
      "soft",
      "spotlight",
      "shake",
      "smolscan",
    ]);
    expect(pendingCompactionLine({ method: "snapcompact", targetTokens: 120_000 })).toBe(
      "Snapcompact to <120k tokens on send · click ⇲ to cancel",
    );
    expect(pendingCompactionLine({ method: "handoff", reason: "cold-resume" })).toBe(
      "Handoff on send (cold resume) · click ⇲ to cancel",
    );
    expect(pendingCompactionLine({ method: "soft" })).toBe("Soft compaction on send · click ⇲ to cancel");
    expect(pendingCompactionLine({ method: "unknown" })).toBe("Compaction on send · click ⇲ to cancel");
    expect(pendingCompactionLine(undefined)).toBeUndefined();
  });

  test("snapcompact lines cover inactive, applied, stays-text and tool-result summaries", () => {
    expect(
      snapcompactLines({ usedTokens: 84_000, snapcompact: { visionCapable: false, savedTokens: 0 } }),
    ).toEqual(["Snapcompact: inactive (model has no image input)"]);
    const lines = snapcompactLines(detailData().breakdown);
    expect(lines).toEqual([
      "Snapcompact (estimated wire savings)",
      "  System prompt (AGENTS.md): saves ~12K (20K text → 2 frames ≈ 8K)",
      "  Tool results: saves ~7K (2/3 imaged, 15K text → 2 frames ≈ 7K)",
      "  Next request: ~65K tokens on the wire",
    ]);
    expect(
      snapcompactLines({
        usedTokens: 50_000,
        snapcompact: {
          visionCapable: true,
          systemPrompt: {
            applied: false,
            reason: "budget",
            textTokens: 10_000,
            frames: 1,
            imageTokens: 2_000,
            savedTokens: 0,
            scope: "all",
          },
          toolResults: { total: 3, swapped: 0, textTokens: 4_000, frames: 0, imageTokens: 0, savedTokens: 0 },
          savedTokens: 0,
        },
      }),
    ).toEqual([
      "Snapcompact (estimated wire savings)",
      "  System prompt (all): stays text (image budget exhausted)",
      "  Tool results: none imaged (3 in history)",
    ]);
    expect(
      snapcompactLines({
        usedTokens: 50_000,
        snapcompact: {
          visionCapable: true,
          systemPrompt: {
            applied: false,
            reason: "empty",
            textTokens: 0,
            frames: 0,
            imageTokens: 0,
            savedTokens: 0,
            scope: "agents-md",
          },
          savedTokens: 0,
        },
      })[1],
    ).toBe("  System prompt (AGENTS.md): stays text (nothing to image)");
  });

  test("entry metadata, headers and previews sanitize and shorten content", () => {
    const normal = entry({
      id: "e1",
      label: "Read tool",
      text: "line one\tindented\x1b[31mred\x1b[0m\n\nlast line",
      tokens: 1_200,
      info: "read",
      path: `${homedir()}/project/file.ts`,
      callId: "call_9",
      timestamp: Date.UTC(2026, 0, 2, 3, 4, 5),
    });
    expect(entryHeaderText(normal)).toBe("[Read tool] 1,200 tokens");
    expect(tokenEstimate({ ...normal, tokens: 1 })).toBe("1 token");
    expect(entryHeaderText({ ...normal, interrupted: true })).toBe("[Read tool] N/A · Interrupted");
    expect(tokenEstimate({ id: "g", label: "Thinking", tokens: 9_000 })).toBe("9,000 tokens");
    const grouped = entry({
      id: "e2",
      label: "Reasoning",
      text: "x",
      tokens: 9_000,
      thinkingGroup: { id: "g1", label: "Thinking block", tokens: 9_000 },
    });
    expect(entryHeaderText(grouped)).toBe("[Reasoning] —");
    expect(groupHeaderText({ id: "g1", label: "Thinking block", tokens: 9_000 })).toBe("Thinking block · 9,000 tokens");

    const meta = entryMetaLines(normal);
    expect(meta[0]).toBe("read · ~/project/file.ts");
    expect(meta[1]).toBe("call_9");
    expect(meta[2]).toMatch(/\d/);
    expect(entryMetaLines(normal, { withGroup: true })[0]).toBe("read · ~/project/file.ts");
    expect(entryMetaLines(grouped, { withGroup: true })).toEqual(["Thinking block · 9,000 tokens"]);

    const body = entryBodyLines(normal, 40);
    expect(body.join("\n")).not.toContain("\x1b");
    expect(body.some(line => line.includes("red"))).toBe(true);
    expect(body).toContain("");
    expect(body.join("\n")).toContain("   ");
    expect(entryBodyLines({ ...normal, text: "abcdefghij" }, 4)).toEqual(["abcd", "efgh", "ij"]);

    const preview = entryPreviewLines(normal, { width: 30, rows: 4 });
    expect(preview.complete).toBe(false);
    expect(preview.meta.length + preview.body.length).toBe(4);
    expect(preview.body.every(line => line === "" || line.startsWith("  "))).toBe(true);
    const complete = entryPreviewLines(normal, { width: 80, rows: 20 });
    expect(complete.complete).toBe(true);
    expect(complete.body.every(line => line === "" || line.startsWith("  "))).toBe(true);
    expect(complete.body.some(line => line.includes("   "))).toBe(true);
  });

  test("model navigation moves through overview, categories, entries and scroll clamps", () => {
    const data = detailData();
    const model = new ContextDetailModel({
      facts: { contextPercent: 42, contextTokens: 84_000, contextWindow: 200_000 },
      data,
    });
    expect(model.hasFull()).toBe(true);
    expect(model.rows.map(row => row.key)).toContain("assistant-messages");
    expect(model.overviewKey).toBe("system-prompt");
    expect(model.title()).toBe("Context · 42% used · 84K of 200K");
    expect(model.hint()).toBe("↑↓ browse · enter open · esc close");
    expect(model.factLines()).toContain("86K left before auto-compaction at 85%");
    expect(model.tailLines()).toContain("  Next request: ~65K tokens on the wire");
    expect(model.tailLines()).toContain("History truncated at 100 entries");
    expect(model.noticeLines()).toEqual([]);

    // Buffer/free rows are not openable and cannot be selected.
    expect(model.selectOverviewRow("buffer")).toBe(false);
    expect(model.selectOverviewRow("free")).toBe(false);
    expect(model.overviewKey).toBe("system-prompt");
    expect(model.state).toBe("overview");

    // Overview selection skips buffer/free and clamps at the ends.
    model.move(-1);
    expect(model.overviewKey).toBe("system-prompt");
    model.move(1);
    expect(model.overviewKey).toBe("assistant-messages");
    model.move(1);
    expect(model.overviewKey).toBe("user-messages");
    model.move(1);
    expect(model.overviewKey).toBe("user-messages");

    // The single-entry system category skips straight to the entry view.
    model.selectOverviewRow("system-prompt");
    model.activate();
    expect(model.state).toBe("entry");
    expect(model.entry?.id).toBe("sys-1");
    expect(model.title()).toBe("Context · System Prompt · System Prompt");
    expect(model.hint()).toBe("↑↓ scroll · esc back");
    expect(model.back()).toBe(false);
    expect(model.state).toBe("overview");
    expect(model.entry).toBeUndefined();

    // Multi-entry category: move, select, activate, back.
    model.selectOverviewRow("assistant-messages");
    model.activate();
    expect(model.state).toBe("category");
    expect(model.category?.id).toBe("assistant-messages");
    expect(model.entryId).toBe("a-1");
    expect(model.title()).toBe("Context · Assistant Messages · 60K tokens · 30.0%");
    expect(model.hint()).toBe("↑↓ select · enter view · esc back");
    model.move(1);
    expect(model.entryId).toBe("a-2");
    model.move(1);
    expect(model.entryId).toBe("a-2");
    model.selectEntry("a-1");
    expect(model.entryId).toBe("a-1");
    model.activate();
    expect(model.state).toBe("entry");
    expect(model.title()).toBe("Context · Assistant Messages · Assistant reply");
    expect(model.entryParent).toBe("category");
    expect(model.back()).toBe(false);
    expect(model.state).toBe("category");
    expect(model.back()).toBe(false);
    expect(model.state).toBe("overview");
    expect(model.back()).toBe(true);

    // Scroll operations clamp to measured maxima.
    model.overviewMax = 12;
    model.scroll(4);
    expect(model.overviewOffset).toBe(4);
    model.page(-1, 3);
    expect(model.overviewOffset).toBe(1);
    model.page(1, 5);
    expect(model.overviewOffset).toBe(6);
    model.end();
    expect(model.overviewOffset).toBe(12);
    model.home();
    expect(model.overviewOffset).toBe(0);
    model.scroll(-5);
    model.scroll(20);
    expect(model.overviewOffset).toBe(20);
    model.clampOffsets();
    expect(model.overviewOffset).toBe(12);

    model.selectOverviewRow("assistant-messages");
    model.activate();
    model.categoryMax = 5;
    model.end();
    expect(model.categoryOffset).toBe(5);
    model.clampOffsets();
    model.home();
    expect(model.categoryOffset).toBe(0);
    model.activate();
    model.entryMax = 7;
    model.move(1);
    expect(model.entryOffset).toBe(1);
    model.end();
    expect(model.entryOffset).toBe(7);
    model.clampOffsets();
    model.page(-1, 3);
    expect(model.entryOffset).toBe(4);
    model.home();
    expect(model.entryOffset).toBe(0);
  });

  test("loading, unavailable, worker and gone modes degrade without borrowing full data", () => {
    const loading = new ContextDetailModel({
      facts: { contextTokens: 84_000, contextWindow: 200_000 },
      loading: true,
    });
    expect(loading.hasFull()).toBe(false);
    expect(loading.title()).toBe("Context · loading…");
    expect(loading.noticeLines()).toEqual([]);
    expect(loading.factLines()).toEqual(["84K of 200K tokens"]);

    const unavailable = new ContextDetailModel({
      facts: { contextTokens: 84_000, contextWindow: 200_000 },
      unavailable: true,
    });
    expect(unavailable.noticeLines()).toEqual([FULL_BREAKDOWN_UNAVAILABLE]);
    expect(unavailable.hasFull()).toBe(false);

    const worker = new ContextDetailModel({
      facts: {
        contextPercent: 12.5,
        contextTokens: 25_000,
        contextWindow: 200_000,
        compactionCount: 1,
        speculationState: "armed",
      },
      worker: true,
    });
    worker.setData(detailData());
    expect(worker.hasFull()).toBe(false);
    expect(worker.title()).toBe("Context · 13% used · 25K of 200K");
    expect(worker.factLines()).toEqual(["25K of 200K tokens", "Compacted once", "Compaction summary ready"]);
    expect(worker.noticeLines()).toEqual([WORKER_BREAKDOWN_UNAVAILABLE]);
    expect(worker.tailLines()).toEqual([]);
    worker.activate();
    expect(worker.state).toBe("overview");

    const gone = new ContextDetailModel({ worker: true, gone: true });
    expect(gone.noticeLines()).toEqual([WORKER_CONTEXT_UNAVAILABLE]);
    expect(gone.factLines()).toEqual([]);

    // Facts-only overview still works with no snapshot, and category/entry titles fall back safely.
    const factsOnly = new ContextDetailModel({ facts: { contextWindow: 100_000, contextTokens: 10_000 } });
    expect(factsOnly.title()).toBe("Context · 10% used · 10K of 100K");
    expect(factsOnly.noticeLines()).toEqual([FULL_BREAKDOWN_UNAVAILABLE]);
    factsOnly.activate();
    expect(factsOnly.state).toBe("overview");
    expect(factsOnly.back()).toBe(true);
  });
});
