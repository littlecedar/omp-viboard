/**
 * The `viboard_context` tool's status body: the host `/context` breakdown and view reduced to the numbers a
 * model can act on, with one copyable anchor per elidable entry. Host-free; the extension feeds it
 * what `readContextView` read. Every token figure is the host's own estimate, shown with `~`.
 */
import {
  anchorKey,
  parseAnchorKey,
  type ContextAnchor,
  type ContextMark,
  type ElideMark,
} from "./context-control";
import { formatTokenCount } from "./tui/format";

const TOP_ENTRIES = 12;
const LABEL_LIMIT = 64;
const PREVIEW_LIMIT = 48;

export interface SnapshotEntry {
  readonly label: string;
  readonly tokens: number;
  readonly callId?: string;
  readonly timestamp?: number;
  readonly path?: string;
  readonly text?: string;
}

export interface SnapshotCategory {
  readonly label: string;
  readonly entries: readonly SnapshotEntry[];
}

export interface SnapshotBreakdown {
  readonly usedTokens: number;
  readonly contextWindow: number;
  readonly freeTokens: number;
  readonly thresholdTokens?: number;
  readonly categories: readonly { readonly label: string; readonly tokens: number }[];
}

export interface SnapshotView {
  readonly categories: readonly SnapshotCategory[];
}

export interface SnapshotInput {
  breakdown: SnapshotBreakdown;
  view: SnapshotView;
  marks: readonly ContextMark[];
}

/** `call:<id>` for tool output, `msg:<timestamp>` for a message; other entries cannot be elided. */
export function anchorOf(entry: SnapshotEntry): ContextAnchor | undefined {
  if (typeof entry.callId === "string" && entry.callId !== "") return { callId: entry.callId };
  if (typeof entry.timestamp === "number" && Number.isFinite(entry.timestamp) && entry.timestamp >= 0) {
    return { timestamp: entry.timestamp };
  }
  return undefined;
}

/** Every anchorable entry by its status key; a block shared across categories keeps its first occurrence. */
export function entriesByAnchor(view: SnapshotView): Map<string, SnapshotEntry> {
  const byAnchor = new Map<string, SnapshotEntry>();
  for (const category of view.categories) {
    for (const entry of category.entries) {
      const anchor = anchorOf(entry);
      if (anchor === undefined) continue;
      const key = anchorKey(anchor);
      if (!byAnchor.has(key)) byAnchor.set(key, entry);
    }
  }
  return byAnchor;
}

function oneLine(text: string, limit: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 1)}…`;
}

function entryLine(entry: SnapshotEntry, anchor: ContextAnchor): string {
  const label = oneLine(entry.label === "" ? "entry" : entry.label, LABEL_LIMIT);
  const preview = entry.path ?? (typeof entry.text === "string" ? entry.text : "");
  const tail = preview === "" ? label : `${label} · ${oneLine(preview, PREVIEW_LIMIT)}`;
  return `  ${anchorKey(anchor)} ~${formatTokenCount(entry.tokens)} · ${tail}`;
}

function topEntries(view: SnapshotView): string[] {
  const byAnchor = entriesByAnchor(view);
  return [...byAnchor.entries()]
    .sort((left, right) => right[1].tokens - left[1].tokens || (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0))
    .slice(0, TOP_ENTRIES)
    .flatMap(([key, entry]) => {
      const anchor = parseAnchorKey(key);
      return anchor === undefined ? [] : [entryLine(entry, anchor)];
    });
}

function percent(tokens: number, window: number): number {
  if (!(window > 0) || !Number.isFinite(tokens)) return 0;
  return Math.min(100, Math.max(0, Math.round((100 * tokens) / window)));
}

function marksLine(marks: readonly ContextMark[]): string {
  const elides = marks.filter((mark): mark is ElideMark => mark.kind === "elide");
  const pins = marks.length - elides.length;
  if (elides.length === 0 && pins === 0) return "marks: none";
  const parts: string[] = [];
  if (elides.length > 0) {
    const tokens = elides.reduce((sum, mark) => sum + mark.tokens, 0);
    parts.push(`${elides.length} elided (~${formatTokenCount(tokens)} tokens)`);
  }
  if (pins > 0) parts.push(`${pins} pinned`);
  return `marks: ${parts.join(" · ")}`;
}

/**
 * The status body. `used` is the host's request estimate, the free figure its subtraction, and the
 * threshold the host's auto-compaction point; nothing here is billed or provider-reported.
 */
export function snapshotText({ breakdown, view, marks }: SnapshotInput): string {
  const window = breakdown.contextWindow;
  const lines = [
    `context ${percent(breakdown.usedTokens, window)}% · ${formatTokenCount(breakdown.usedTokens)} of ${formatTokenCount(window)} used · ${formatTokenCount(breakdown.freeTokens)} free`,
  ];
  if (breakdown.thresholdTokens !== undefined && breakdown.thresholdTokens > 0) {
    lines.push(
      `compacts at ${percent(breakdown.thresholdTokens, window)}% · ${formatTokenCount(breakdown.thresholdTokens)} tokens`,
    );
  }
  const categories = breakdown.categories
    .filter(category => category.tokens > 0)
    .map(category => `${oneLine(category.label, 24)} ${formatTokenCount(category.tokens)}`);
  lines.push(`categories: ${categories.length === 0 ? "none" : categories.join(" · ")}`);
  const top = topEntries(view);
  lines.push(`elidable entries (top ${TOP_ENTRIES} by ~tokens; pass an anchor in items):`);
  lines.push(...(top.length === 0 ? ["  none"] : top));
  lines.push(marksLine(marks));
  return lines.join("\n");
}

/** `elided 3 results (~24.1k tokens)` / `restored 2 results (~8.0k tokens)` / `pinned 2 facts`. */
export function moveDetail(kind: "elide" | "restore" | "pin", count: number, tokens: number): string {
  if (kind === "pin") return `pinned ${count} ${count === 1 ? "fact" : "facts"}`;
  return `${kind === "elide" ? "elided" : "restored"} ${count} ${count === 1 ? "result" : "results"} (~${formatTokenCount(tokens)} tokens)`;
}
