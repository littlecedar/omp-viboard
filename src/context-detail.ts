/**
 * The Context detail overlay's model: the host `/context` snapshot reduced to plain overview rows,
 * meter cells, entry previews and navigation, plus the viewed agent's meter-only facts. Host-free
 * by design — the extension reads the snapshot (`src/host.ts`) and the board paints this model.
 */
import { homedir } from "node:os";
import { wrap } from "@oh-my-pi/pi-tui/text/width";
import { formatNumber } from "@oh-my-pi/pi-utils";
import { allocateCompactSegments, COMPACT_PRESENTATION, dominantCellRanges } from "./compaction";
import { formatHint, hintKey, type HintSpec } from "./tui/hints";

export interface ContextDetailSourceMarker {
  readonly start: number;
  readonly end: number;
  readonly category: string;
}

export interface ContextDetailThinkingGroup {
  readonly id: string;
  readonly label: string;
  readonly tokens: number;
  readonly interrupted?: boolean;
}

export interface ContextDetailEntry {
  readonly id: string;
  readonly label: string;
  readonly text: string;
  readonly tokens: number;
  readonly interrupted?: boolean;
  readonly thinkingGroup?: ContextDetailThinkingGroup;
  readonly path?: string;
  readonly info?: string;
  readonly timestamp?: number;
  readonly callId?: string;
  readonly sourceMarkers?: readonly ContextDetailSourceMarker[];
}

export interface ContextDetailCategory {
  readonly id: string;
  readonly key?: string;
  readonly label: string;
  readonly tokens: number;
  readonly entries: readonly ContextDetailEntry[];
  readonly children?: readonly ContextDetailCategory[];
}

export interface ContextDetailSavings {
  readonly visionCapable: boolean;
  readonly systemPrompt?: {
    readonly applied: boolean;
    readonly reason?: "empty" | "margin" | "budget";
    readonly textTokens: number;
    readonly frames: number;
    readonly imageTokens: number;
    readonly savedTokens: number;
    readonly scope: "agents-md" | "all";
  };
  readonly toolResults?: {
    readonly total: number;
    readonly swapped: number;
    readonly textTokens: number;
    readonly frames: number;
    readonly imageTokens: number;
    readonly savedTokens: number;
  };
  readonly savedTokens: number;
}

export interface ContextDetailBreakdown {
  readonly contextWindow: number;
  readonly usedTokens: number;
  readonly autoCompactBufferTokens: number;
  readonly freeTokens: number;
  readonly thresholdTokens?: number;
  readonly snapcompact?: ContextDetailSavings;
}

export interface ContextDetailData {
  readonly breakdown: ContextDetailBreakdown;
  readonly categories: readonly ContextDetailCategory[];
  readonly notices?: readonly string[];
}

/** What a director thread's detail loader returns: the snapshot with savings plus the entry view. */
export interface ContextDetailSnapshot {
  readonly breakdown: ContextDetailBreakdown;
  readonly view: {
    readonly categories: readonly ContextDetailCategory[];
    readonly notices?: readonly string[];
  };
}

export interface PendingCompactionFactLike {
  readonly method: string;
  readonly reason?: string;
  readonly targetTokens?: number;
}

export type ContextSpeculationState = "idle" | "running" | "armed";

/** The viewed agent's live meter facts, shared by every overview mode. */
export interface ContextDetailFacts {
  readonly contextPercent?: number;
  readonly contextTokens?: number;
  readonly contextWindow?: number;
  readonly compactionPercent?: number;
  readonly compactionCount?: number;
  readonly pendingCompaction?: PendingCompactionFactLike;
  readonly speculationState?: ContextSpeculationState;
}

export const WORKER_BREAKDOWN_UNAVAILABLE = "Category breakdown unavailable for worker sessions on this host.";
export const WORKER_CONTEXT_UNAVAILABLE = "Context unavailable for this worker session.";
export const FULL_BREAKDOWN_UNAVAILABLE = "Full breakdown unavailable on this host.";
export const CONTEXT_LOADING_SUFFIX = "loading…";

/** Host pending-compaction method names (`session/compaction/labels.ts`). */
export const PENDING_METHOD_LABEL: Record<string, string> = {
  remote: "Server compaction",
  snapcompact: "Snapcompact",
  handoff: "Handoff",
  soft: "Soft compaction",
  spotlight: "Spotlight",
  shake: "Shake",
  smolscan: "Smolscan",
};

const TAB_SPACES = "   ";
const ANSI_OSC = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const ANSI_CSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;
const TIMESTAMP_FORMAT = {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
} as const;

/** Newlines normalized, ANSI/control stripped, tabs expanded to the host tab width. */
function safeContent(value: string): string {
  const normalized = value.replace(/\r\n?/g, "\n");
  const stripped = normalized.replace(ANSI_OSC, "").replace(ANSI_CSI, "").replace(CONTROL, "");
  return stripped.replaceAll("\t", TAB_SPACES);
}

function shortenHomeInText(value: string): string {
  let home = "";
  try {
    home = homedir().replace(/\/+$/, "");
  } catch {
    return value;
  }
  if (home.length <= 1 || !value.includes(home)) return value;
  const escaped = home.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(^|[\\s"'(\\[=])${escaped}(?=$|[\\\\/])`, "g");
  return value.replace(pattern, (_match, lead: string) => `${lead}~`);
}

function shortenPath(filePath: string): string {
  let home = "";
  try {
    home = homedir().replace(/\/+$/, "");
  } catch {
    return filePath;
  }
  if (home.length <= 1) return filePath;
  if (filePath === home) return "~";
  return filePath.startsWith(`${home}/`) ? `~${filePath.slice(home.length)}` : filePath;
}

function safeText(value: string): string {
  return shortenHomeInText(safeContent(value));
}

function safeLine(value: string): string {
  return safeText(value).replace(/\n/g, " ");
}

/** `[label] N tokens` text with the host's `—` and interrupted spellings. */
export function tokenEstimate(item: ContextDetailEntry | ContextDetailThinkingGroup): string {
  if ("thinkingGroup" in item && item.thinkingGroup) return "—";
  if (item.interrupted) return "N/A · Interrupted";
  const tokens = Number.isFinite(item.tokens) ? item.tokens : 0;
  return `${tokens.toLocaleString("en-US")} ${tokens === 1 ? "token" : "tokens"}`;
}

export function entryHeaderText(entry: ContextDetailEntry): string {
  return `[${safeLine(entry.label)}] ${tokenEstimate(entry)}`;
}

export function groupHeaderText(group: ContextDetailThinkingGroup): string {
  return `${safeLine(group.label)} · ${tokenEstimate(group)}`;
}

export function categoryColor(id: string): string {
  return COMPACT_PRESENTATION[id]?.color ?? "text";
}

/** `12.5%`, `<0.1%` under half a tenth, or `—` with no window. */
function formatShare(tokens: number, window: number): string {
  if (!(window > 0) || !Number.isFinite(window)) return "—";
  const percent = (tokens / window) * 100;
  return percent > 0 && percent < 0.05 ? "<0.1%" : `${percent.toFixed(1)}%`;
}

function percentString(part: number, whole: number, digits = 1): string {
  if (!(whole > 0)) return "0%";
  const percent = (part / whole) * 100;
  if (percent > 0 && percent < 0.05) return "<0.1%";
  return `${percent.toFixed(digits)}%`;
}

/** `Compacted once` / `Compacted 2 times`; undefined at 0 or without a count. */
export function compactionCountLine(count: number | undefined): string | undefined {
  if (count === undefined || !Number.isFinite(count) || count <= 0) return undefined;
  const value = Math.floor(count);
  return `Compacted ${value === 1 ? "once" : `${value} times`}`;
}

/** `Server compaction to <64k tokens on send (model switch) · click ⇲ to cancel`. */
export function pendingCompactionLine(pending: PendingCompactionFactLike | undefined): string | undefined {
  if (pending === undefined) return undefined;
  const label = PENDING_METHOD_LABEL[pending.method] ?? "Compaction";
  const target =
    pending.targetTokens !== undefined && Number.isFinite(pending.targetTokens)
      ? ` to <${formatNumber(pending.targetTokens).toLowerCase()} tokens`
      : "";
  const reason =
    pending.reason === "model-switch"
      ? " (model switch)"
      : pending.reason !== undefined && pending.reason !== ""
        ? " (cold resume)"
        : "";
  return `${label}${target} on send${reason} · click ⇲ to cancel`;
}

/** `Compaction summary in progress` / `ready`; undefined while idle. */
export function speculationLine(state: ContextSpeculationState | undefined): string | undefined {
  if (state === "running") return "Compaction summary in progress";
  if (state === "armed") return "Compaction summary ready";
  return undefined;
}

/** Room left before auto-compaction, past it, or free space without a threshold. */
export function roomLine(
  breakdown: Pick<ContextDetailBreakdown, "contextWindow" | "usedTokens" | "freeTokens" | "thresholdTokens">,
): string {
  const { contextWindow: window, usedTokens, freeTokens, thresholdTokens } = breakdown;
  if (thresholdTokens === undefined) return `${formatNumber(freeTokens)} free`;
  if (usedTokens >= thresholdTokens) return `Past auto-compaction at ${percentString(thresholdTokens, window, 0)}`;
  return `${formatNumber(thresholdTokens - usedTokens)} left before auto-compaction at ${percentString(thresholdTokens, window, 0)}`;
}

/** The host `/context` snapcompact savings lines (empty without the estimate). */
export function snapcompactLines(
  breakdown: Pick<ContextDetailBreakdown, "usedTokens" | "snapcompact">,
): string[] {
  const snap = breakdown.snapcompact;
  if (snap === undefined) return [];
  if (!snap.visionCapable) return ["Snapcompact: inactive (model has no image input)"];
  const lines = ["Snapcompact (estimated wire savings)"];
  const systemPrompt = snap.systemPrompt;
  if (systemPrompt !== undefined) {
    const scope = systemPrompt.scope === "agents-md" ? "AGENTS.md" : "all";
    if (systemPrompt.applied) {
      const frames = `${systemPrompt.frames} frame${systemPrompt.frames === 1 ? "" : "s"}`;
      lines.push(
        `  System prompt (${scope}): saves ~${formatNumber(systemPrompt.savedTokens)} (${formatNumber(systemPrompt.textTokens)} text → ${frames} ≈ ${formatNumber(systemPrompt.imageTokens)})`,
      );
    } else {
      const reason =
        systemPrompt.reason === "budget"
          ? "image budget exhausted"
          : systemPrompt.reason === "empty"
            ? "nothing to image"
            : "frames would not save tokens";
      lines.push(`  System prompt (${scope}): stays text (${reason})`);
    }
  }
  const toolResults = snap.toolResults;
  if (toolResults !== undefined) {
    lines.push(
      toolResults.swapped > 0
        ? `  Tool results: saves ~${formatNumber(toolResults.savedTokens)} (${toolResults.swapped}/${toolResults.total} imaged, ${formatNumber(toolResults.textTokens)} text → ${toolResults.frames} frames ≈ ${formatNumber(toolResults.imageTokens)})`
        : `  Tool results: none imaged (${toolResults.total} in history)`,
    );
  }
  if (snap.savedTokens > 0) {
    lines.push(
      `  Next request: ~${formatNumber(Math.max(0, breakdown.usedTokens - snap.savedTokens))} tokens on the wire`,
    );
  }
  return lines;
}

/** Host-wording lines from the viewed agent's meter facts. */
export function overviewFactsLines(facts: ContextDetailFacts): string[] {
  const lines: string[] = [];
  const window = facts.contextWindow;
  if (window !== undefined && Number.isFinite(window) && window > 0) {
    lines.push(`${formatNumber(facts.contextTokens ?? 0)} of ${formatNumber(window)} tokens`);
  }
  const compacted = compactionCountLine(facts.compactionCount);
  if (compacted !== undefined) lines.push(compacted);
  if (facts.compactionPercent !== undefined && Number.isFinite(facts.compactionPercent)) {
    lines.push(`Auto-compact at ${Math.round(facts.compactionPercent)}%`);
  }
  const speculation = speculationLine(facts.speculationState);
  if (speculation !== undefined) lines.push(speculation);
  const pending = pendingCompactionLine(facts.pendingCompaction);
  if (pending !== undefined) lines.push(pending);
  return lines;
}

/** The overview header's dim detail: `42% used · 84K of 200K`; undefined without a reading. */
export function overviewHeaderDetail(facts: ContextDetailFacts): string | undefined {
  const window = facts.contextWindow;
  const tokens = facts.contextTokens;
  if (window === undefined || !(window > 0) || tokens === undefined) return undefined;
  const percent = facts.contextPercent ?? (tokens / window) * 100;
  if (!Number.isFinite(percent)) return undefined;
  return `${Math.round(percent)}% used · ${formatNumber(tokens)} of ${formatNumber(window)}`;
}

export interface ContextOverviewRow {
  readonly key: string;
  readonly id: string;
  readonly label: string;
  readonly tokens: number | undefined;
  readonly category?: ContextDetailCategory;
  readonly child?: boolean;
  readonly tokenColumn: string;
  readonly shareColumn: string;
  readonly symbol: string;
  readonly color: string;
}

function allocateTokens(weights: readonly number[], total: number): number[] | undefined {
  const sum = weights.reduce((value, weight) => value + weight, 0);
  if (!(sum > 0) || !Number.isFinite(sum)) return undefined;
  const shares = weights.map((weight, index) => {
    const exact = (total * weight) / sum;
    return { index, tokens: Math.floor(exact), remainder: exact - Math.floor(exact) };
  });
  const remaining = total - shares.reduce((value, share) => value + share.tokens, 0);
  const ranked = [...shares].sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (let index = 0; index < remaining; index += 1) ranked[index]!.tokens += 1;
  return shares.map(share => share.tokens);
}

function allocateUsage(
  categories: readonly ContextDetailCategory[],
  usage: number,
): Map<ContextDetailCategory, number> | undefined {
  const allocation = new Map<ContextDetailCategory, number>();
  const allocate = (siblings: readonly ContextDetailCategory[], total: number): boolean => {
    const shares = allocateTokens(
      siblings.map(category => category.tokens),
      total,
    );
    if (shares === undefined) return false;
    siblings.forEach((category, index) => {
      const tokens = shares[index]!;
      allocation.set(category, tokens);
      if (category.children !== undefined) allocate(category.children, tokens);
    });
    return true;
  };
  return allocate(categories, usage) ? allocation : undefined;
}

/** Overview legend rows: ten categories (children indented), then buffer and free space. */
export function overviewRows(data: ContextDetailData): ContextOverviewRow[] {
  const allocation = allocateUsage(data.categories, data.breakdown.usedTokens);
  const presentation = (id: string): { color: string; symbol: string } =>
    COMPACT_PRESENTATION[id] ?? { color: "text", symbol: "context.content" };
  const rows: Array<{
    key: string;
    id: string;
    label: string;
    tokens: number | undefined;
    category?: ContextDetailCategory;
    child?: boolean;
    symbol: string;
    color: string;
  }> = [];
  for (const category of data.categories) {
    const look = presentation(category.id);
    rows.push({
      key: category.id,
      id: category.id,
      label: category.label,
      tokens: allocation?.get(category),
      ...(category.entries.length > 0 ? { category } : {}),
      symbol: look.symbol,
      color: look.color,
    });
    (category.children ?? []).forEach((child, index) => {
      rows.push({
        key: child.key ?? `${category.id}:${index}`,
        id: category.id,
        label: child.label,
        tokens: allocation?.get(child),
        category: child,
        child: true,
        symbol: look.symbol,
        color: look.color,
      });
    });
  }
  rows.push({
    key: "buffer",
    id: "buffer",
    label: "Auto-Compact Buffer",
    tokens: data.breakdown.autoCompactBufferTokens,
    symbol: "context.buffer",
    color: "warning",
  });
  rows.push({
    key: "free",
    id: "free",
    label: "Free Space",
    tokens: data.breakdown.freeTokens,
    symbol: "context.free",
    color: "dim",
  });
  const window = data.breakdown.contextWindow;
  const tokenWidth = Math.max(
    ...rows.map(row =>
      row.tokens === undefined || !Number.isFinite(row.tokens) ? 1 : formatNumber(row.tokens).length,
    ),
  );
  const shareWidth = Math.max(
    ...rows.map(row =>
      row.tokens === undefined || !Number.isFinite(row.tokens) ? 1 : formatShare(row.tokens, window).length,
    ),
  );
  return rows.map(row => {
    if (row.tokens === undefined || !Number.isFinite(row.tokens)) {
      return { ...row, tokenColumn: "—", shareColumn: "" };
    }
    return {
      ...row,
      tokenColumn: formatNumber(row.tokens).padStart(tokenWidth),
      shareColumn: `  ${formatShare(row.tokens, window).padStart(shareWidth)}`,
    };
  });
}

export interface DetailMeterCell {
  readonly id: string;
  readonly symbol: string;
  readonly color: string;
}

/**
 * Stacked meter cells over the window: categories allocated onto used by largest remainder, then
 * buffer, then free, with the auto-compaction threshold glyph overlaid at its window position.
 */
export function detailMeterCells(
  breakdown: Pick<
    ContextDetailBreakdown,
    "contextWindow" | "usedTokens" | "freeTokens" | "autoCompactBufferTokens" | "thresholdTokens"
  >,
  categories: readonly ContextDetailCategory[],
  columns: number,
  rows = 1,
): DetailMeterCell[] {
  const count = Math.max(0, Math.floor(columns) * Math.floor(rows));
  if (count === 0) return [];
  const window = breakdown.contextWindow;
  if (!(window > 0) || !Number.isFinite(window)) {
    return Array.from({ length: count }, () => ({ id: "free", symbol: "context.free", color: "dim" }));
  }
  const allocated = allocateCompactSegments(
    categories.map(category => ({ id: category.id, label: category.label, tokens: category.tokens })),
    breakdown.usedTokens,
  );
  const segments: Array<{ id: string; tokens: number }> = allocated.map(segment => ({
    id: segment.id,
    tokens: segment.tokens,
  }));
  if (breakdown.autoCompactBufferTokens > 0) {
    segments.push({ id: "buffer", tokens: breakdown.autoCompactBufferTokens });
  }
  if (breakdown.freeTokens > 0) segments.push({ id: "free", tokens: breakdown.freeTokens });
  const ids = dominantCellRanges(segments, window, count).map(cell => cell?.id ?? "free");
  const threshold = breakdown.thresholdTokens;
  if (threshold !== undefined && Number.isFinite(threshold) && threshold > 0) {
    const index = Math.min(count - 1, Math.max(0, Math.round((threshold / window) * count)));
    ids[index] = "threshold";
  }
  return ids.map(id => {
    if (id === "threshold") return { id, symbol: "context.compaction", color: "warning" };
    const look = COMPACT_PRESENTATION[id];
    if (look !== undefined) return { id, symbol: look.symbol, color: look.color };
    return { id, symbol: "context.content", color: "text" };
  });
}

/** Dim metadata rows: info and shortened path, call id, timestamp (and optionally the group). */
export function entryMetaLines(
  entry: ContextDetailEntry,
  options: { withGroup?: boolean; hour12?: boolean } = {},
): string[] {
  const lines: string[] = [];
  const group = entry.thinkingGroup;
  if (group !== undefined && options.withGroup === true) {
    lines.push(`${safeLine(group.label)} · ${tokenEstimate(group)}`);
  }
  const path = entry.path === undefined || entry.path === "" ? undefined : shortenPath(entry.path);
  const info = safeText([entry.info, path].filter((part): part is string => part !== undefined && part !== "").join(" · "));
  if (info !== "") lines.push(info);
  if (entry.callId !== undefined) {
    const callId = safeText(entry.callId);
    if (callId !== "") lines.push(callId);
  }
  if (entry.timestamp !== undefined) {
    lines.push(new Date(entry.timestamp).toLocaleString([], { ...TIMESTAMP_FORMAT, hour12: options.hour12 }));
  }
  return lines;
}

/** Full sanitized wrapped entry body, tabs expanded and clipped to `width`. */
export function entryBodyLines(entry: ContextDetailEntry, width: number): string[] {
  const widthSafe = Math.max(1, Math.floor(width));
  const body = safeContent(entry.text).trimEnd();
  if (body === "") return [];
  const lines: string[] = [];
  for (const raw of body.split("\n")) {
    if (raw === "") {
      lines.push("");
      continue;
    }
    lines.push(...wrap(raw, widthSafe));
  }
  return lines;
}

export interface ContextEntryPreview {
  readonly meta: readonly string[];
  /** Body rows, each indented two cells. */
  readonly body: readonly string[];
  readonly complete: boolean;
}

/** Selected-entry preview: wrapped dim metadata, then the body indented two cells, cut to `rows`. */
export function entryPreviewLines(
  entry: ContextDetailEntry,
  options: { width: number; rows?: number; hour12?: boolean },
): ContextEntryPreview {
  const width = Math.max(1, Math.floor(options.width));
  let meta = entryMetaLines(entry, { withGroup: false, hour12: options.hour12 }).flatMap(line =>
    wrap(line, width),
  );
  const bodyWidth = Math.max(1, width - 2);
  let body = entryBodyLines(entry, bodyWidth).map(line => (line === "" ? "" : `  ${line}`));
  let complete = true;
  if (options.rows !== undefined) {
    const maxRows = Math.max(0, Math.floor(options.rows));
    if (meta.length + body.length > maxRows) {
      complete = false;
      const metaKeep = Math.min(meta.length, maxRows);
      meta = meta.slice(0, metaKeep);
      body = body.slice(0, Math.max(0, maxRows - metaKeep));
    }
  }
  return { meta, body, complete };
}

export type ContextDetailState = "overview" | "category" | "entry";

export interface ContextDetailModelOptions {
  facts?: ContextDetailFacts;
  data?: ContextDetailData;
  worker?: boolean;
  loading?: boolean;
  unavailable?: boolean;
  gone?: boolean;
}

/** Navigation over one Context detail view: overview rows, a category's entries, one entry's body. */
export class ContextDetailModel {
  facts: ContextDetailFacts;
  data: ContextDetailData | undefined;
  rows: ContextOverviewRow[] = [];
  worker: boolean;
  loading: boolean;
  unavailable: boolean;
  gone: boolean;
  state: ContextDetailState = "overview";
  overviewKey: string | undefined;
  category: ContextDetailCategory | undefined;
  entryId: string | undefined;
  entry: ContextDetailEntry | undefined;
  entryParent: "overview" | "category" = "overview";
  overviewOffset = 0;
  categoryOffset = 0;
  entryOffset = 0;
  overviewMax = 0;
  categoryMax = 0;
  entryMax = 0;

  constructor(options: ContextDetailModelOptions = {}) {
    this.facts = options.facts ?? {};
    this.worker = options.worker === true;
    this.loading = options.loading === true;
    this.unavailable = options.unavailable === true;
    this.gone = options.gone === true;
    if (options.data !== undefined) this.setData(options.data);
  }

  /** Attach a loaded snapshot and seed overview selection; resets loading/unavailable. */
  setData(data: ContextDetailData): void {
    this.data = data;
    this.rows = overviewRows(data);
    if (this.category !== undefined) {
      const key = this.category.key ?? this.category.id;
      this.category = this.rows.find(row => row.key === key)?.category;
    }
    if (this.overviewKey === undefined || !this.rows.some(row => row.key === this.overviewKey)) {
      this.overviewKey = this.rows.find(row => row.category !== undefined)?.key;
    }
    this.loading = false;
    this.unavailable = false;
  }

  /** Whether the full stacked meter and legend can paint. */
  hasFull(): boolean {
    return this.data !== undefined && !this.worker && !this.loading && !this.unavailable && !this.gone;
  }

  selectedEntry(): ContextDetailEntry | undefined {
    return this.category?.entries.find(entry => entry.id === this.entryId);
  }

  selectOverviewRow(key: string): boolean {
    const row = this.rows.find(candidate => candidate.key === key);
    if (row?.category === undefined) return false;
    this.overviewKey = key;
    return true;
  }

  selectEntry(id: string): boolean {
    const entry = this.category?.entries.find(candidate => candidate.id === id);
    if (entry === undefined) return false;
    this.entryId = id;
    return true;
  }

  /** Open the selected overview row's category, or the selected category entry (single entries skip). */
  activate(): void {
    if (!this.hasFull()) return;
    if (this.state === "overview") {
      const row = this.rows.find(candidate => candidate.key === this.overviewKey);
      if (row?.category === undefined) return;
      this.category = row.category;
      this.entryId = row.category.entries[0]?.id;
      this.categoryOffset = 0;
      const only = row.category.entries.length === 1 ? row.category.entries[0] : undefined;
      if (only !== undefined) {
        this.entry = only;
        this.entryParent = "overview";
        this.entryOffset = 0;
        this.state = "entry";
      } else {
        this.state = "category";
      }
      return;
    }
    if (this.state === "category") {
      const entry = this.selectedEntry();
      if (entry === undefined) return;
      this.entry = entry;
      this.entryParent = "category";
      this.entryOffset = 0;
      this.state = "entry";
    }
  }

  /** Step back one view; true when the overview was left, so the panel closes. */
  back(): boolean {
    if (this.state === "entry") {
      this.state = this.entryParent;
      this.entry = undefined;
      if (this.entryParent === "overview") {
        this.category = undefined;
        this.entryId = undefined;
      }
      return false;
    }
    if (this.state === "category") {
      this.state = "overview";
      this.category = undefined;
      this.entryId = undefined;
      return false;
    }
    return true;
  }

  /** Move the overview/category selection or scroll the entry body. */
  move(delta: -1 | 1): void {
    if (this.state === "overview") {
      const selectable = this.rows.filter(row => row.category !== undefined);
      if (selectable.length === 0) return;
      const at = selectable.findIndex(row => row.key === this.overviewKey);
      const next = selectable[Math.min(selectable.length - 1, Math.max(0, at < 0 ? 0 : at + delta))];
      if (next !== undefined) this.overviewKey = next.key;
      return;
    }
    if (this.state === "category") {
      const entries = this.category?.entries ?? [];
      if (entries.length === 0) return;
      const at = entries.findIndex(entry => entry.id === this.entryId);
      const next = entries[Math.min(entries.length - 1, Math.max(0, at < 0 ? 0 : at + delta))];
      if (next !== undefined) this.entryId = next.id;
      return;
    }
    this.entryOffset = Math.max(0, this.entryOffset + delta);
  }

  /** Scroll the current view's body by `delta` rows (wheel notches pass a multiple). */
  scroll(delta: number): void {
    if (this.state === "overview") this.overviewOffset = Math.max(0, this.overviewOffset + delta);
    else if (this.state === "category") this.categoryOffset = Math.max(0, this.categoryOffset + delta);
    else this.entryOffset = Math.max(0, this.entryOffset + delta);
  }

  /** Scroll the current view's body one page up or down. */
  page(direction: -1 | 1, pageRows: number): void {
    this.scroll(direction * Math.max(1, Math.floor(pageRows)));
  }

  /** Jump the current view's body to its top. */
  home(): void {
    if (this.state === "overview") this.overviewOffset = 0;
    else if (this.state === "category") this.categoryOffset = 0;
    else this.entryOffset = 0;
  }

  /** Jump the current view's body to its measured bottom. */
  end(): void {
    if (this.state === "overview") this.overviewOffset = Math.max(0, this.overviewMax);
    else if (this.state === "category") this.categoryOffset = Math.max(0, this.categoryMax);
    else this.entryOffset = Math.max(0, this.entryMax);
  }

  /** Clamp every scroll offset to the maxima the last render measured. */
  clampOffsets(): void {
    this.overviewOffset = Math.min(Math.max(0, this.overviewOffset), Math.max(0, this.overviewMax));
    this.categoryOffset = Math.min(Math.max(0, this.categoryOffset), Math.max(0, this.categoryMax));
    this.entryOffset = Math.min(Math.max(0, this.entryOffset), Math.max(0, this.entryMax));
  }

  /** Plain header title for the current view; the board paints `Context` in the accent. */
  title(): string {
    if (this.state === "category" && this.category !== undefined) {
      const window = this.data?.breakdown.contextWindow ?? 0;
      return `Context · ${safeLine(this.category.label)} · ${formatNumber(this.category.tokens)} tokens · ${formatShare(this.category.tokens, window)}`;
    }
    if (this.state === "entry" && this.category !== undefined && this.entry !== undefined) {
      return `Context · ${safeLine(this.category.label)} · ${safeLine(this.entry.label)}`;
    }
    if (this.loading) return `Context · ${CONTEXT_LOADING_SUFFIX}`;
    const detail = overviewHeaderDetail(this.facts);
    return detail === undefined ? "Context" : `Context · ${detail}`;
  }

  /** The clickable key hints for the current view. */
  hints(): HintSpec[] {
    if (this.state === "entry") {
      return [
        {
          id: "scroll",
          keys: [hintKey("↑", "up"), hintKey("↓", "down")],
          label: "scroll",
          keySeparator: "",
          enabled: true,
        },
        { id: "back", keys: [hintKey("esc", "escape")], label: "back", enabled: true },
      ];
    }
    if (this.state === "category") {
      return [
        {
          id: "select",
          keys: [hintKey("↑", "up"), hintKey("↓", "down")],
          label: "select",
          keySeparator: "",
          enabled: true,
        },
        { id: "view", keys: [hintKey("enter", "enter")], label: "view", enabled: true },
        { id: "back", keys: [hintKey("esc", "escape")], label: "back", enabled: true },
      ];
    }
    return [
      {
        id: "browse",
        keys: [hintKey("↑", "up"), hintKey("↓", "down")],
        label: "browse",
        keySeparator: "",
        enabled: true,
      },
      { id: "open", keys: [hintKey("enter", "enter")], label: "open", enabled: true },
      { id: "close", keys: [hintKey("esc", "escape")], label: "close", enabled: true },
    ];
  }

  /** The dim key hints for the current view. */
  hint(): string {
    return this.hints().map(formatHint).join(" · ");
  }

  /** Host-wording lines from the viewed agent's facts, plus the room line on a full director view. */
  factLines(): string[] {
    const lines = overviewFactsLines(this.facts);
    if (this.hasFull() && this.data !== undefined) lines.push(roomLine(this.data.breakdown));
    return lines;
  }

  /** Dim unavailable notices for loading/fallback/worker/gone states. */
  noticeLines(): string[] {
    if (this.gone) return [WORKER_CONTEXT_UNAVAILABLE];
    if (this.worker) return [WORKER_BREAKDOWN_UNAVAILABLE];
    if (this.loading) return [];
    if (!this.hasFull()) return [FULL_BREAKDOWN_UNAVAILABLE];
    return [];
  }

  /** Dim snapcompact savings and snapshot notices painted below the director legend. */
  tailLines(): string[] {
    if (!this.hasFull() || this.data === undefined) return [];
    return [...snapcompactLines(this.data.breakdown), ...(this.data.notices ?? [])];
  }
}
