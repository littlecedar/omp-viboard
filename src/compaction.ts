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
  /** When the committed before → after pair landed; starts the delete sweep. */
  deleteStartedAt?: number;
  /** Categories the host's real summarize set maps to, set from `session.compacting`; cleared at commit. */
  summarizing?: readonly string[];
  /** When the summarize set arrived; the clear schedule starts no earlier than this. */
  summarizingAt?: number;
  /** Tokens the running clear sweep had removed when the commit landed; the settled sweep starts there. */
  clearedTokens?: number;
  /** When the snapshot landed on the run (a host run loads it async); the clear schedule waits for it. */
  mapAt?: number;
  map?: CompactMap;
  beforeTokens?: number;
  afterTokens?: number;
  error?: string;
}

/** A slow run starts painting only after this long; a fast one never flashes a panel. */
export const COMPACT_REVEAL_MS = 150;
/** A failed run keeps its error line this long before the run retires. */
export const COMPACT_FAILED_HOLD_MS = 2_500;
/** The scan highlight is modelled time only: a 3-cell band stepping every 120 ms. */
export const COMPACT_SCAN_STEP_MS = 120;
export const COMPACT_SCAN_CELLS = 3;
/** Glow cells trailing the scan band, fading out behind it. */
export const COMPACT_SCAN_TAIL = 6;
/** The dropped-cell sweep is modelled time only: the committed removal erases over this long. */
export const COMPACT_DELETE_MS = 3_000;
/** Each category's cells appear one step apart when a running map has no summary window yet. */
export const COMPACT_CASCADE_STEP_MS = 36;
/**
 * The running clear sweep: each category the summarizer rewrites starts clearing one step after the
 * previous one (the first waits out the cascade) and its cells clear over COMPACT_CLEAR_MS. The host
 * exposes no per-item progress, so the delays are the model; every step is cut at commit.
 */
export const COMPACT_CLEAR_DELAY_MS = 360;
export const COMPACT_CLEAR_STEP_MS = 220;
export const COMPACT_CLEAR_MS = 480;
/** How long the final map holds after the delete sweep lands, then the overlay is gone. */
export const COMPACT_LANDING_MS = 1_000;
/** The bottom marquee's repeating run and its one-cell-per-tick travel. */
export const COMPACT_MARQUEE_TEXT = " · Compacting...";
export const COMPACT_MARQUEE_STEP_MS = 66;

/**
 * Category colors and map glyph keys, copied from the host `/context` viewer
 * (`ui/overlays/panels/context-viewer.tsx` 19.4.1); ids from `session/context-view-model.ts`.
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

/** Key-sized labels for the wrapped legend; unknown ids fall back to the map's own label. */
export const COMPACT_SHORT_LABEL: Record<string, string> = {
  "system-prompt": "System",
  "instruction-files": "Instruction",
  skills: "Skills",
  "built-in-tools": "Tools",
  "custom-tools": "Custom",
  "user-messages": "User",
  "assistant-messages": "Assistant",
  "assistant-thinking": "Thinking",
  "tool-calls": "Calls",
  "tool-output": "Output",
  buffer: "Buffer",
  free: "Free",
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
 * The map's grid fills the pane it is painted into: the wide layout separates cells with a space, so
 * `n` cells take `2n - 1` pane cells and `columns = floor((width + 1) / 2)`; the narrow layout drops
 * the gap and takes one column per pane cell. Undefined below 20 cells, where the bands stand in.
 */
export function compactMapGeometry(
  width: number,
  height: number,
): { columns: number; rows: number; gap: string } | undefined {
  if (width < 20 || height < 1) return undefined;
  const wide = width >= 72;
  return {
    columns: Math.max(1, wide ? Math.floor((width + 1) / 2) : Math.floor(width)),
    rows: Math.max(1, Math.floor(height)),
    gap: wide ? " " : "",
  };
}

/**
 * One winner per equal slice of `window` over `count` cells: the range covering most of the cell,
 * with its overlap in window units; undefined when no range reaches it. Every cell is returned so
 * rows stay aligned.
 */
export function dominantCellRanges(
  segments: readonly { id: string; tokens: number }[],
  window: number,
  count: number,
): Array<{ id: string; overlap: number } | undefined> {
  const perCell = window / count;
  const ranges: { id: string; start: number; end: number }[] = [];
  let cursor = 0;
  for (const segment of segments) {
    if (!Number.isFinite(segment.tokens) || segment.tokens <= 0) continue;
    const end = Math.min(window, cursor + segment.tokens);
    if (end > cursor) ranges.push({ id: segment.id, start: cursor, end });
    cursor = end;
    if (cursor >= window) break;
  }
  let first = 0;
  const cells: Array<{ id: string; overlap: number } | undefined> = [];
  for (let index = 0; index < count; index += 1) {
    const start = index * perCell;
    const end = (index + 1) * perCell;
    while (first < ranges.length && ranges[first]!.end <= start) first += 1;
    let winner: { id: string; overlap: number } | undefined;
    for (let part = first; part < ranges.length && ranges[part]!.start < end; part += 1) {
      const range = ranges[part]!;
      const covered = Math.min(end, range.end) - Math.max(start, range.start);
      if (covered > (winner?.overlap ?? 0)) winner = { id: range.id, overlap: covered };
    }
    cells.push(winner);
  }
  return cells;
}

/**
 * One cell per slice of the window, in window order (categories, then one padding run to the
 * rectangle); a cell takes the range covering most of it and is `full` at 70%. Free and buffer
 * tokens never own cells: the padding is only what completes the grid. Every cell is returned so
 * rows stay aligned.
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
  const used = map.segments.reduce(
    (total, segment) => total + (Number.isFinite(segment.tokens) && segment.tokens > 0 ? segment.tokens : 0),
    0,
  );
  const segments = [...map.segments, { id: "free", tokens: Math.max(0, map.window - used) }];
  const perCell = map.window / count;
  return dominantCellRanges(segments, map.window, count).map(cell =>
    cell === undefined ? { id: "free", full: false } : { id: cell.id, full: cell.overlap / perCell >= 0.7 },
  );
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

/** One summarized category's clear window, measured from the run's snapshot arrival. */
export interface CompactClearStep {
  readonly id: string;
  readonly start: number;
  readonly end: number;
}

/**
 * The clear schedule over the summarize set: one step per category, in the set's order, each window
 * COMPACT_CLEAR_STEP_MS after the previous one. Phase-free so the commit can snapshot it; the painted
 * schedule (below) is running-only, which is what cuts every pending step at the commit.
 */
function clearSteps(run: CompactRun | undefined): CompactClearStep[] {
  const steps: CompactClearStep[] = [];
  const seen = new Set<string>();
  for (const id of run?.summarizing ?? []) {
    if (seen.has(id)) continue;
    seen.add(id);
    const start = COMPACT_CLEAR_DELAY_MS + steps.length * COMPACT_CLEAR_STEP_MS;
    steps.push({ id, start, end: start + COMPACT_CLEAR_MS });
  }
  return steps;
}

/** The schedule the running overlay paints; a settled or failed run has none. */
export function compactClearSteps(run: CompactRun | undefined): readonly CompactClearStep[] {
  return run?.phase === "running" ? clearSteps(run) : [];
}

/** Cleared share 0..1 of one step at `now`: 0 before its window, 1 after it. */
function clearProgress(step: CompactClearStep, startedAt: number, now: number): number {
  const elapsed = now - startedAt - step.start;
  if (!(elapsed > 0)) return 0;
  return Math.min(1, elapsed / Math.max(1, step.end - step.start));
}

/** The map clipped to `used` tokens: segments cut from the tail, free taking the difference. */
function clipMap(map: CompactMap, used: number): CompactMap {
  const target = Math.max(0, Math.min(map.used, used));
  if (!(target < map.used)) return map;
  const segments: CompactSegment[] = [];
  let left = target;
  for (const segment of map.segments) {
    if (!(left > 0)) break;
    const tokens = Math.min(Math.max(0, segment.tokens), left);
    if (tokens > 0) segments.push(tokens === segment.tokens ? segment : { ...segment, tokens });
    left -= tokens;
  }
  return { ...map, segments, used: target, free: map.free + (map.used - target) };
}

/** The map with the schedule's clears taken out at `now`; the map itself when nothing is due. */
function clearedMap(map: CompactMap, run: CompactRun, now: number): CompactMap {
  const steps = clearSteps(run);
  if (steps.length === 0) return map;
  // The schedule starts once both the snapshot and the summarize set are in hand.
  const base = Math.max(run.mapAt ?? run.startedAt, run.summarizingAt ?? 0);
  const byId = new Map(steps.map(step => [step.id, step]));
  let removed = 0;
  const segments: CompactSegment[] = [];
  for (const segment of map.segments) {
    const step = byId.get(segment.id);
    const cleared = step === undefined ? 0 : segment.tokens * clearProgress(step, base, now);
    if (cleared > 0) removed += cleared;
    const tokens = segment.tokens - cleared;
    if (tokens > 0) segments.push(tokens === segment.tokens ? segment : { ...segment, tokens });
  }
  if (!(removed > 0)) return map;
  return { ...map, segments, used: Math.max(0, map.used - removed), free: map.free + removed };
}

/**
 * The running map at `now`: each summarized category loses its tokens as its step clears and the
 * free window takes them up, so the used run shrinks and the remaining cells re-flow left. The
 * summarize set and the map are real; the pace is the model. A run that already carries the commit
 * (the pair lands before the phase flips) paints the arrangement the clears reached.
 */
export function compactClearedMap(run: CompactRun | undefined, now: number): CompactMap | undefined {
  const map = run?.map;
  if (run === undefined || map === undefined) return undefined;
  if (run.phase !== "running") return map;
  // The commit clears the summarize set before the phase flips: a running run that already carries
  // the pair paints the frozen arrangement, so no frame pops the cleared cells back.
  if (run.clearedTokens !== undefined && run.beforeTokens !== undefined && run.afterTokens !== undefined) {
    return compactSweptMap(run) ?? map;
  }
  return clearedMap(map, run, now);
}

/**
 * Tokens the schedule had removed by `at`, whatever the phase: the commit snapshots this so the
 * settled sweep starts from the arrangement the run reached instead of re-erasing cleared cells.
 */
export function compactClearedTokens(run: CompactRun | undefined, at: number): number {
  const map = run?.map;
  if (run === undefined || map === undefined) return 0;
  return Math.max(0, Math.min(map.used, map.used - clearedMap(map, run, at).used));
}

/** The used tokens the settled sweep starts from: `before` minus the clears the run reached. */
export function compactSweepUsed(run: CompactRun | undefined): number | undefined {
  const before = run?.beforeTokens;
  const after = run?.afterTokens;
  if (run?.map === undefined || before === undefined || after === undefined) return undefined;
  if (!(before > 0) || !Number.isFinite(before) || !Number.isFinite(after)) return undefined;
  const cleared = Math.max(0, Math.min(before, run.clearedTokens ?? 0));
  return Math.max(after, before - cleared);
}

/** The settled map: clipped to the sweep's start, so the sweep finishes the real removal. */
export function compactSweptMap(run: CompactRun | undefined): CompactMap | undefined {
  const map = run?.map;
  if (map === undefined) return undefined;
  const start = compactSweepUsed(run);
  return start === undefined ? map : clipMap(map, start);
}

/** The settled map once the sweep lands: clipped to the committed `after`, so no removed cell pops back. */
export function compactLandedMap(run: CompactRun | undefined): CompactMap | undefined {
  const map = run?.map;
  const after = run?.afterTokens;
  if (map === undefined || after === undefined || !Number.isFinite(after) || after < 0) return undefined;
  return clipMap(map, after);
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

/**
 * Whether the run still paints: visible, and a settled run stops at its own dismissal, so no settled
 * frame outlives the landing (the thread notice carries the result). A failed run paints until the
 * extension's failed hold clears it.
 */
export function compactRunPainted(run: CompactRun | undefined, now: number): boolean {
  if (run === undefined || !compactRunVisible(run, now)) return false;
  if (run.phase !== "settling" && run.phase !== "done") return true;
  return now < compactDismissAt(run);
}

/** Flat index of the scan band's first cell at `now`; time only, never telemetry. */
export function compactScanCell(now: number, startedAt: number, count: number): number {
  if (count <= 0) return 0;
  return Math.max(0, Math.floor((now - startedAt) / COMPACT_SCAN_STEP_MS)) % count;
}

/** Glow 0..1 trailing the 3-cell scan band; `head` is its first cell, `phase` 0..1 slides the tail between steps. */
export function compactScanGlow(index: number, head: number, count: number, phase: number): number {
  if (count <= 0) return 0;
  const lead = head + COMPACT_SCAN_CELLS - 1;
  const dBack = (((lead - index) % count) + count) % count;
  if (dBack < COMPACT_SCAN_CELLS || dBack > count / 2) return 0; // band, or actually ahead
  const behind = dBack - COMPACT_SCAN_CELLS + phase;
  return behind >= COMPACT_SCAN_TAIL ? 0 : 0.5 * (1 + Math.cos((Math.PI * behind) / COMPACT_SCAN_TAIL));
}

/** When the settled delete sweep starts: the commit, else the finish, else the run's start. */
function sweepStart(run: CompactRun): number {
  return run.deleteStartedAt ?? run.finishedAt ?? run.startedAt;
}

/**
 * Delete-sweep progress 0..1 for a settled run with a committed `before → after` pair and a map;
 * undefined while the pair is absent or the run is not settling/done. Time only.
 */
export function compactDeleteProgress(run: CompactRun | undefined, now: number): number | undefined {
  if (run === undefined || run.map === undefined) return undefined;
  if (run.phase !== "settling" && run.phase !== "done") return undefined;
  const before = run.beforeTokens;
  const after = run.afterTokens;
  if (before === undefined || after === undefined) return undefined;
  if (!Number.isFinite(before) || !Number.isFinite(after) || before <= 0 || after < 0 || before <= after) {
    return undefined;
  }
  const started = sweepStart(run);
  return Math.min(1, Math.max(0, (now - started) / COMPACT_DELETE_MS));
}

/** Whether the delete sweep is still painting (it ends when the final map takes over). */
export function compactDeleteActive(run: CompactRun | undefined, now: number): boolean {
  const progress = compactDeleteProgress(run, now);
  return progress !== undefined && progress < 1;
}

/** The compaction step the overlay is in, for the Input strip's phase label. */
export type CompactStage = "scanning" | "summarizing" | "committing" | "clearing" | "landing";

/** The stage a painted run shows: the map scan/cascade, summarize clears, commit, or delete sweep. */
export function compactStage(run: CompactRun | undefined, now: number): CompactStage | undefined {
  if (run === undefined || run.phase === "failed") return undefined;
  if (run.phase === "running") {
    if (run.afterTokens !== undefined) return "committing";
    if (run.summarizing !== undefined) return "summarizing";
    return "scanning";
  }
  return compactDeleteActive(run, now) ? "clearing" : "landing";
}

/** A width-cell window of the repeating marquee, travelling one cell left per tick from `startedAt`. */
export function compactMarqueeText(width: number, now: number, startedAt = 0): string {
  const cells = Math.max(0, Math.floor(width));
  if (cells === 0) return "";
  const text = COMPACT_MARQUEE_TEXT;
  const offset =
    ((Math.floor((now - startedAt) / COMPACT_MARQUEE_STEP_MS) % text.length) + text.length) % text.length;
  const repeated = text.repeat(Math.ceil((cells + offset) / text.length) + 1);
  return repeated.slice(offset, offset + cells);
}

/**
 * The `used` count the header paints: the map's own count, following the running clear schedule,
 * then the committed walk from the arrangement the grid reached (`compactSweepUsed`) down to
 * `after`. Undefined without a snapshot.
 */
export function compactDisplayUsed(run: CompactRun | undefined, now: number): number | undefined {
  const map = run?.map;
  if (run === undefined || map === undefined) return undefined;
  const progress = compactDeleteProgress(run, now);
  const start = compactSweepUsed(run);
  const after = run.afterTokens;
  if (progress !== undefined && start !== undefined && after !== undefined) {
    return Math.round(start + (after - start) * progress);
  }
  return (compactClearedMap(run, now) ?? map).used;
}

/**
 * When a settled run's frame retires: the delete sweep and the final map's hold play out first, and
 * nothing paints past the landing (the committed row already sits in the thread). A run with no
 * committed sweep lands at its own finish. Time only.
 */
export function compactDismissAt(run: CompactRun): number {
  const start = sweepStart(run);
  return compactDeleteProgress(run, start) === undefined
    ? (run.finishedAt ?? run.startedAt)
    : start + COMPACT_DELETE_MS + COMPACT_LANDING_MS;
}

/**
 * The map cells the committed removal covers: the `after..before` tail of the used run, clamped to
 * the map's own used count. MODELLED: the map is a category window in display order, while the host
 * summarizes the oldest message history and keeps a recent suffix; the committed counts are real,
 * this span's place in the map is the board's linear-window model.
 */
export function compactDeleteCells(
  run: CompactRun,
  count: number,
): { from: number; to: number } | undefined {
  const map = run.map;
  const before = run.beforeTokens;
  const after = run.afterTokens;
  if (map === undefined || before === undefined || after === undefined || count <= 0) return undefined;
  if (!(map.window > 0) || !Number.isFinite(map.window)) return undefined;
  const used = Math.max(0, Math.min(map.window, map.used));
  const start = Math.max(0, Math.min(used, after));
  // The running clears already removed cells: the sweep covers only what the commit still drops.
  const end = Math.max(start, Math.min(used, compactSweepUsed(run) ?? before));
  if (end <= start) return undefined;
  const perCell = map.window / count;
  const from = Math.min(count - 1, Math.floor(start / perCell));
  const to = Math.min(count - 1, Math.max(from, Math.ceil(end / perCell) - 1));
  return { from, to };
}

/** The erase sweep's state: the removed cell range, how many tail cells are gone, and the leading cell. */
export function compactDeleteState(
  run: CompactRun,
  count: number,
  now: number,
): { from: number; to: number; span: number; gone: number; leading: number } | undefined {
  const progress = compactDeleteProgress(run, now);
  const cells = compactDeleteCells(run, count);
  if (progress === undefined || cells === undefined) return undefined;
  const span = cells.to - cells.from + 1;
  const gone = Math.min(span, Math.floor(progress * span));
  return { ...cells, span, gone, leading: cells.to - gone };
}

/** The message-bearing categories the host summarizer can rewrite, in display order. */
export const COMPACT_SUMMARIZE_CATEGORIES = [
  "user-messages",
  "assistant-messages",
  "assistant-thinking",
  "tool-calls",
  "tool-output",
] as const;

/**
 * Categories the real summarize set covers, from the messages' own shapes. The host hands
 * `session.compacting` the exact `messagesToSummarize + turnPrefixMessages`; this maps them the way
 * the `/context` viewer allocates messages, never guessing at system-prompt or tool-schema categories.
 */
export function compactSummarizeCategories(
  messages: readonly { readonly role?: string; readonly content?: unknown }[],
): string[] {
  const seen = new Set<string>();
  for (const message of messages) {
    const role = typeof message?.role === "string" ? message.role : "";
    if (role === "assistant") {
      const content = message.content;
      if (typeof content === "string") {
        seen.add("assistant-messages");
        continue;
      }
      if (!Array.isArray(content)) continue;
      for (const block of content) {
        if (block === null || typeof block !== "object") continue;
        const type: unknown = "type" in block ? block.type : undefined;
        if (type === "thinking" || type === "redactedThinking") seen.add("assistant-thinking");
        else if (type === "toolCall") seen.add("tool-calls");
        else if (type === "text" || type === "fallback") seen.add("assistant-messages");
        else if (type === "anthropicServerTool") {
          const inner: unknown = "block" in block ? block.block : undefined;
          const innerType: unknown =
            inner !== null && typeof inner === "object" && "type" in inner ? inner.type : undefined;
          seen.add(innerType === "server_tool_use" ? "tool-calls" : "tool-output");
        }
      }
    } else if (role === "toolResult" || role === "bashExecution" || role === "pythonExecution") {
      seen.add("tool-output");
    } else if (role !== "") {
      seen.add("user-messages");
    }
  }
  return COMPACT_SUMMARIZE_CATEGORIES.filter(id => seen.has(id));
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

/** `context 62% → 41% · elided 3 results (~24.1k tokens)`; `—` while the result is pending. */
export function formatContextMove(
  beforeTokens: number,
  afterTokens: number | undefined,
  windowTokens: number,
  detail: string,
): string {
  const before = `${Math.round((100 * beforeTokens) / windowTokens)}%`;
  const after = afterTokens === undefined ? "—" : `${Math.round((100 * afterTokens) / windowTokens)}%`;
  return `context ${before} → ${after} · ${detail}`;
}
