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
/** Glow cells trailing the scan band, fading out behind it. */
export const COMPACT_SCAN_TAIL = 6;
/** The dropped-cell sweep is modelled time only: the committed removal erases over this long. */
export const COMPACT_DELETE_MS = 700;
/** Each category's cells appear one step apart when a running map has no summary window yet. */
export const COMPACT_CASCADE_STEP_MS = 36;
/** The result title shimmers this long after the delete sweep lands. */
export const COMPACT_LANDING_MS = 350;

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
    rows: Math.max(1, Math.min(16, Math.floor(height))),
    gap: wide ? " " : "",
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
  const started = run.deleteStartedAt ?? run.finishedAt ?? run.startedAt;
  return Math.min(1, Math.max(0, (now - started) / COMPACT_DELETE_MS));
}

/** Whether the delete sweep is still painting (it ends when the committed result line takes over). */
export function compactDeleteActive(run: CompactRun | undefined, now: number): boolean {
  const progress = compactDeleteProgress(run, now);
  return progress !== undefined && progress < 1;
}

/**
 * Whether a settled run's result title is still celebrating the landing: a settling/done run with a
 * committed pair and map, inside COMPACT_LANDING_MS of the delete sweep's end. Time only.
 */
export function compactLandingPulse(run: CompactRun | undefined, now: number): boolean {
  if (run === undefined || run.map === undefined) return false;
  if (run.phase !== "settling" && run.phase !== "done") return false;
  const before = run.beforeTokens;
  const after = run.afterTokens;
  if (before === undefined || after === undefined) return false;
  if (!Number.isFinite(before) || !Number.isFinite(after) || before <= 0 || after < 0 || before <= after) {
    return false;
  }
  const landed = (run.deleteStartedAt ?? run.finishedAt ?? run.startedAt) + COMPACT_DELETE_MS;
  const at = now - landed;
  return at >= 0 && at < COMPACT_LANDING_MS;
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
  const end = Math.max(start, Math.min(used, before));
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
