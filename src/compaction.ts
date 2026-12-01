/**
 * The compaction overlay's model: the host `/context` map reduced to a small snapshot, the run
 * phases and holds, and the pure cell/timing helpers the board paints. Host-free by design — the
 * extension builds the map (`src/host.ts`) and the board never reads the host.
 */
import { formatTokenCount } from "./tui/format";

export type CompactPhase = "running" | "settling" | "done" | "failed";
export type CompactInitiator = "board" | "host";

export interface CompactSegment {
  readonly id: string;
  readonly label: string;
  readonly tokens: number;
}

/** The window map at compaction start: categories already allocated onto `used`. */
export interface CompactMap {
  readonly window: number;
  readonly used: number;
  readonly free: number;
  readonly buffer: number;
  readonly thresholdTokens?: number;
  /** Ten host categories in `CONTEXT_CATEGORIES` order, allocated onto `used`. */
  readonly segments: readonly CompactSegment[];
}

export interface CompactRun {
  initiator: CompactInitiator;
  phase: CompactPhase;
  startedAt: number;
  finishedAt?: number;
  map?: CompactMap;
  beforeTokens?: number;
  afterTokens?: number;
  error?: string;
}

/** A slow run starts painting only after this long; a fast one never flashes a panel. */
export const COMPACT_REVEAL_MS = 150;
export const COMPACT_DONE_HOLD_MS = 1_500;
export const COMPACT_FAILED_HOLD_MS = 2_500;
/** The scan highlight is modelled time only: a 3-cell band stepping every 120 ms. */
export const COMPACT_SCAN_STEP_MS = 120;
export const COMPACT_SCAN_CELLS = 3;

/**
 * Category colors and map glyph keys, copied from the host `/context` viewer
 * (`ui/overlays/panels/context-viewer.tsx` 19.2.1); ids from `session/context-view-model.ts`.
 * Only ids, theme keys and symbol keys are copied; the glyphs come from the resolved theme.
 */
export const COMPACT_PRESENTATION: Record<string, { color: string; symbol: string }> = {
  "system-prompt": { color: "accent", symbol: "context.content" },
  "instruction-files": { color: "muted", symbol: "context.content" },
  skills: { color: "success", symbol: "context.content" },
  "built-in-tools": { color: "warning", symbol: "context.content" },
  "custom-tools": { color: "customMessageLabel", symbol: "context.content" },
  "user-messages": { color: "accent", symbol: "context.messages" },
  "assistant-messages": { color: "userMessageText", symbol: "context.messages" },
  "assistant-thinking": { color: "customMessageLabel", symbol: "context.content" },
  "tool-calls": { color: "warning", symbol: "context.content" },
  "tool-output": { color: "muted", symbol: "context.messages" },
  buffer: { color: "warning", symbol: "context.buffer" },
  free: { color: "dim", symbol: "context.free" },
};

/** Largest-remainder split of `used` by category weights; zero weights are dropped. */
export function allocateCompactSegments(weights: readonly CompactSegment[], used: number): CompactSegment[] {
  const positive = weights.filter(weight => Number.isFinite(weight.tokens) && weight.tokens > 0);
  if (positive.length === 0 || !Number.isFinite(used) || used <= 0) return [];
  const sum = positive.reduce((total, weight) => total + weight.tokens, 0);
  const shares = positive.map((weight, index) => {
    const exact = (used * weight.tokens) / sum;
    return { index, tokens: Math.floor(exact), remainder: exact - Math.floor(exact) };
  });
  const remaining = used - shares.reduce((total, share) => total + share.tokens, 0);
  const ranked = [...shares].sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (let index = 0; index < remaining; index += 1) ranked[index % ranked.length]!.tokens += 1;
  return positive
    .map((weight, index) => ({ ...weight, tokens: shares[index]!.tokens }))
    .filter(segment => segment.tokens > 0);
}

/**
 * The map's grid: 16 columns need 32 pane cells (one glyph plus one breathing cell each); the
 * wide layout also separates cells with a space. Undefined below 20 cells, where the bands stand in.
 */
export function compactMapGeometry(
  width: number,
  height: number,
): { columns: number; rows: number; gap: string } | undefined {
  if (width < 20 || height < 1) return undefined;
  return {
    columns: Math.max(1, Math.min(16, Math.floor(width / 2))),
    rows: Math.max(1, Math.min(16, Math.floor(height))),
    gap: width >= 72 ? " " : "",
  };
}

/**
 * One cell per slice of the window, in window order (categories, free, buffer); a cell takes the
 * segment covering most of it and is `full` at 70%. Every cell is returned so rows stay aligned.
 */
export function compactMapCells(
  map: CompactMap,
  columns: number,
  rows: number,
): { id: string; full: boolean }[] {
  const count = Math.max(0, Math.floor(columns) * Math.floor(rows));
  const cells: { id: string; full: boolean }[] = [];
  if (count === 0) return cells;
  if (!(map.window > 0) || !Number.isFinite(map.window)) {
    for (let index = 0; index < count; index += 1) cells.push({ id: "free", full: false });
    return cells;
  }
  const segments = [...map.segments, { id: "free", tokens: map.free }, { id: "buffer", tokens: map.buffer }];
  const perCell = map.window / count;
  const ranges: { id: string; start: number; end: number }[] = [];
  let cursor = 0;
  for (const segment of segments) {
    if (!Number.isFinite(segment.tokens) || segment.tokens <= 0) continue;
    const end = Math.min(map.window, cursor + segment.tokens);
    if (end > cursor) ranges.push({ id: segment.id, start: cursor, end });
    cursor = end;
    if (cursor >= map.window) break;
  }
  let first = 0;
  for (let index = 0; index < count; index += 1) {
    const start = index * perCell;
    const end = (index + 1) * perCell;
    while (first < ranges.length && ranges[first]!.end <= start) first += 1;
    let winner: string | undefined;
    let overlap = 0;
    for (let part = first; part < ranges.length && ranges[part]!.start < end; part += 1) {
      const range = ranges[part]!;
      const covered = Math.min(end, range.end) - Math.max(start, range.start);
      if (covered > overlap) {
        overlap = covered;
        winner = range.id;
      }
    }
    cells.push(winner === undefined ? { id: "free", full: false } : { id: winner, full: overlap / perCell >= 0.7 });
  }
  return cells;
}

/** Map the host's breakdown and top-level category weights onto the compact snapshot. */
export function compactMapFromView(
  breakdown: {
    contextWindow: number;
    usedTokens: number;
    freeTokens: number;
    autoCompactBufferTokens: number;
    thresholdTokens?: number;
  },
  categories: readonly { id: string; label: string; tokens: number }[],
): CompactMap {
  return {
    window: breakdown.contextWindow,
    used: breakdown.usedTokens,
    free: breakdown.freeTokens,
    buffer: breakdown.autoCompactBufferTokens,
    ...(breakdown.thresholdTokens === undefined ? {} : { thresholdTokens: breakdown.thresholdTokens }),
    segments: allocateCompactSegments(categories, breakdown.usedTokens),
  };
}

/** Whether the run paints the panel: a running run waits out the reveal, settled phases always show. */
export function compactRunVisible(run: CompactRun | undefined, now: number): boolean {
  if (run === undefined) return false;
  return run.phase !== "running" || now - run.startedAt >= COMPACT_REVEAL_MS;
}

/** Whether the run is still holding the footer marker. */
export function compactRunBusy(run: CompactRun | undefined): boolean {
  return run?.phase === "running" || run?.phase === "settling";
}

/** Only a board-initiated run covers Input; a host auto-compaction keeps the composer. */
export function compactRunCovering(run: CompactRun | undefined, now: number): boolean {
  return run?.initiator === "board" && compactRunVisible(run, now);
}

/** Flat index of the scan band's first cell at `now`; time only, never telemetry. */
export function compactScanCell(now: number, startedAt: number, count: number): number {
  if (count <= 0) return 0;
  return Math.max(0, Math.floor((now - startedAt) / COMPACT_SCAN_STEP_MS)) % count;
}

/** `compacted · 182.4k → 41.2k tokens`; the committed entry's short form when `after` is absent. */
export function formatCompactResult(
  run: Pick<CompactRun, "beforeTokens" | "afterTokens">,
): string {
  const before = run.beforeTokens;
  if (before === undefined || !Number.isFinite(before) || before <= 0) return "compacted";
  if (run.afterTokens !== undefined && Number.isFinite(run.afterTokens)) {
    return `compacted · ${formatTokenCount(before)} → ${formatTokenCount(run.afterTokens)} tokens`;
  }
  return `compacted · ${formatTokenCount(before)} tokens before`;
}
