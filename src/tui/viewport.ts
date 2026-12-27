/**
 * A scrolling window over pre-rendered rows: the board's panes scroll their own
 * row lists, so this only clips, pads and draws the scrollbar column.
 */
import { Ellipsis, replaceTabs, truncateToWidth, visibleWidth } from "./text";

export type ViewportAlignment = "nearest" | "start" | "end";
export type ScrollbarMode = "auto" | "always" | "never";

/** Glyph paints for the scrollbar column; the theme decides them. */
export interface ViewportTheme {
  track: (text: string) => string;
  thumb: (text: string) => string;
}

export interface ViewportOptions {
  height: number;
  scrollbar?: ScrollbarMode;
  /** Follow newly appended rows while the viewport was already at its tail. */
  followTail?: boolean;
  /** Keep the leading row, or the distance from the tail, across content/height changes. */
  anchor?: "start" | "end";
  theme: ViewportTheme;
  /** Indicator on a row cut at `width`; `Omit` when the caller wrapped the rows itself. */
  ellipsis?: Ellipsis;
}

/** A logical row range to reveal once. */
export interface ViewportRange {
  id: string;
  start: number;
  end: number;
  /** Rows kept visible past each edge (default 1). */
  margin?: number;
  mode?: "selection" | "once";
}

interface RangeSnapshot {
  id: string;
  start: number;
  end: number;
  mode: "selection" | "once";
  width: number;
  height: number;
  totalRows: number;
}

const DEFAULT_TRACK = "│";
const DEFAULT_THUMB = "█";

function bounded(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

/** Maximum legal row offset for a bounded viewport. */
function maxScrollOffset(totalRows: number, viewportRows: number): number {
  return Math.max(0, bounded(totalRows) - bounded(viewportRows));
}

function clampScrollOffset(offset: number, totalRows: number, viewportRows: number): number {
  const safe = Number.isFinite(offset) ? Math.trunc(offset) : 0;
  return Math.max(0, Math.min(safe, maxScrollOffset(totalRows, viewportRows)));
}

/** Logical half-open row range visible at an offset. */
function viewportRange(totalRows: number, viewportRows: number, offset: number): { start: number; end: number } {
  const start = clampScrollOffset(offset, totalRows, viewportRows);
  return { start, end: Math.min(bounded(totalRows), start + bounded(viewportRows)) };
}

/** Offset that keeps `row` visible, aligning it to a viewport edge when asked. */
function scrollOffsetForRow(
  currentOffset: number,
  row: number,
  totalRows: number,
  viewportRows: number,
  alignment: ViewportAlignment,
): number {
  const total = bounded(totalRows);
  const height = bounded(viewportRows);
  if (total === 0 || height === 0) return 0;
  const selected = Math.max(0, Math.min(bounded(row), total - 1));
  const current = clampScrollOffset(currentOffset, total, height);
  let next: number;
  switch (alignment) {
    case "start":
      next = selected;
      break;
    case "end":
      next = selected - height + 1;
      break;
    default:
      if (selected < current) next = selected;
      else if (selected >= current + height) next = selected - height + 1;
      else next = current;
      break;
  }
  return clampScrollOffset(next, total, height);
}

/** Thumb rows: the whole track when everything fits, else the height's share of the content. */
function scrollbarThumbSize(viewportRows: number, totalRows: number): number {
  const height = bounded(viewportRows);
  const total = bounded(totalRows);
  if (total <= height) return height;
  return Math.max(1, Math.min(Math.floor((height * height) / total), height));
}

/** First local row and exclusive end of the scrollbar thumb. */
function scrollbarThumbRange(viewportRows: number, totalRows: number, offset: number): { start: number; end: number } {
  const height = bounded(viewportRows);
  const total = bounded(totalRows);
  if (height === 0) return { start: 0, end: 0 };
  const size = scrollbarThumbSize(height, totalRows);
  const maxOffset = maxScrollOffset(totalRows, height);
  const at = clampScrollOffset(offset, total, height);
  const start = maxOffset === 0 ? 0 : Math.round((at / maxOffset) * (height - size));
  return { start, end: start + size };
}

export class Viewport {
  #lines: readonly string[] = [];
  #height: number;
  #offset = 0;
  #scrollbar: ScrollbarMode;
  #followTail: boolean;
  #anchor: "start" | "end";
  #theme: ViewportTheme;
  #ellipsis: Ellipsis;
  #range: RangeSnapshot | undefined;
  #activeRow: number | undefined;
  #activeAlignment: ViewportAlignment = "nearest";

  constructor(options: ViewportOptions) {
    this.#height = bounded(options.height);
    this.#scrollbar = options.scrollbar ?? "auto";
    this.#followTail = options.followTail ?? false;
    this.#anchor = options.anchor ?? "start";
    this.#theme = options.theme;
    this.#ellipsis = options.ellipsis ?? Ellipsis.Unicode;
  }

  setLines(lines: readonly string[]): void {
    const oldTotal = this.#lines.length;
    const oldHeight = this.#height;
    this.#lines = lines.slice();
    this.#reconcileBounds(oldTotal, oldHeight);
  }

  /** The absolute content rows backing this viewport. */
  getLines(): readonly string[] {
    return this.#lines;
  }

  /** Selectable content width, excluding the scrollbar column when one is drawn. */
  contentWidth(width: number): number {
    return Math.max(0, bounded(width) - (this.#showsScrollbar() ? 1 : 0));
  }

  setHeight(height: number): void {
    const next = bounded(height);
    if (next === this.#height) return;
    const oldTotal = this.#lines.length;
    const oldHeight = this.#height;
    this.#height = next;
    this.#reconcileBounds(oldTotal, oldHeight);
  }

  getScrollOffset(): number {
    return this.#offset;
  }

  setScrollOffset(offset: number): void {
    this.#offset = clampScrollOffset(offset, this.#lines.length, this.#height);
  }

  scroll(delta: number): void {
    this.setScrollOffset(this.#offset + (Number.isFinite(delta) ? Math.trunc(delta) : 0));
  }

  page(direction: number): void {
    this.scroll(Math.max(1, this.#height - 1) * (Number.isFinite(direction) ? Math.trunc(direction) : 0));
  }

  scrollToTop(): void {
    this.setScrollOffset(0);
  }

  scrollToBottom(): void {
    this.setScrollOffset(maxScrollOffset(this.#lines.length, this.#height));
  }

  /** Whether `render(width)` draws the scrollbar column: `always`, or `auto` with content past the fold. */
  #showsScrollbar(): boolean {
    return this.#scrollbar === "never"
      ? false
      : this.#scrollbar === "always"
        ? true
        : this.#lines.length > this.#height;
  }

  /** The drawn thumb at a render width: its local rows and the track height, or undefined when no bar is drawn. */
  scrollbarThumb(width: number): { start: number; end: number; track: number } | undefined {
    if (this.#height === 0 || bounded(width) === 0 || !this.#showsScrollbar()) return undefined;
    return { ...scrollbarThumbRange(this.#height, this.#lines.length, this.#offset), track: this.#height };
  }

  /** What a pointer row on the scrollbar column hits: the thumb, the track around it, or nothing. */
  scrollbarHit(width: number, row: number): "thumb" | "track" | undefined {
    const thumb = this.scrollbarThumb(width);
    if (!thumb || !Number.isFinite(row) || row < 0 || row >= thumb.track) return undefined;
    return row >= thumb.start && row < thumb.end ? "thumb" : "track";
  }

  /**
   * Offset for dragging the thumb: `row` is the pointer's viewport row and `grab` its offset inside
   * the thumb, so the thumb follows the pointer and clamps at both track ends.
   */
  scrollbarOffsetForRow(width: number, row: number, grab: number): number {
    const height = this.#height;
    const total = this.#lines.length;
    if (height === 0 || bounded(width) === 0 || !this.#showsScrollbar()) return this.#offset;
    const size = scrollbarThumbSize(height, total);
    const span = height - size;
    const maxOffset = maxScrollOffset(total, height);
    if (span <= 0 || maxOffset === 0) return 0;
    const held = Math.max(0, Math.min(bounded(grab), size - 1));
    const start = Math.max(0, Math.min(bounded(row) - held, span));
    return clampScrollOffset(Math.round((start / span) * maxOffset), total, height);
  }

  /**
   * Bring a changed selection into view once: an unchanged range (or a repeat of a
   * `once` reveal) leaves a manual scroll where the operator left it.
   */
  revealRange(range: ViewportRange | undefined, width: number): boolean {
    if (!range) {
      this.#range = undefined;
      return false;
    }
    if (!Number.isFinite(range.start) || !Number.isFinite(range.end) || range.start < 0 || range.end <= range.start)
      return false;
    const mode = range.mode ?? "selection";
    const totalRows = this.#lines.length;
    const previous = this.#range;
    if (
      previous?.id === range.id &&
      previous.mode === mode &&
      (mode === "once" ||
        (previous.start === range.start &&
          previous.end === range.end &&
          previous.width === width &&
          previous.height === this.#height &&
          previous.totalRows === totalRows))
    )
      return false;
    const visible = viewportRange(totalRows, this.#height, this.#offset);
    const margin = Math.max(0, Math.trunc(range.margin ?? 1));
    const top = Math.max(0, Math.trunc(range.start) - margin);
    const bottom = Math.min(totalRows, Math.trunc(range.end) + margin);
    if (top < visible.start) this.#activeRow = top;
    else if (bottom > visible.end) this.#activeRow = Math.max(top, bottom - 1);
    if (this.#activeRow !== undefined) {
      this.#activeAlignment = this.#activeRow === top ? "start" : "end";
      this.#reconcileBounds(totalRows, this.#height);
      this.#activeRow = undefined;
    }
    this.#range = { id: range.id, start: range.start, end: range.end, mode, width, height: this.#height, totalRows };
    return true;
  }

  render(width: number): readonly string[] {
    const safeWidth = bounded(width);
    if (this.#height === 0 || safeWidth === 0) return [];
    const total = this.#lines.length;
    const showScrollbar = this.#showsScrollbar();
    this.#offset = clampScrollOffset(this.#offset, total, this.#height);
    const contentWidth = this.contentWidth(width);
    const thumb = showScrollbar ? scrollbarThumbRange(this.#height, total, this.#offset) : undefined;
    const track = this.#theme.track(DEFAULT_TRACK);
    const bar = this.#theme.thumb(DEFAULT_THUMB);
    const rows: string[] = [];
    for (let row = 0; row < this.#height; row += 1) {
      const cut = truncateToWidth(replaceTabs(this.#lines[this.#offset + row] ?? ""), contentWidth, this.#ellipsis);
      if (!showScrollbar) {
        rows.push(cut);
        continue;
      }
      const pad = " ".repeat(Math.max(0, contentWidth - visibleWidth(cut)));
      rows.push(`${cut}${pad}${thumb && row >= thumb.start && row < thumb.end ? bar : track}`);
    }
    return rows;
  }

  #reconcileBounds(oldTotal: number, oldHeight: number): void {
    const newTotal = this.#lines.length;
    if (this.#activeRow !== undefined) {
      this.#offset = scrollOffsetForRow(
        this.#offset,
        this.#activeRow,
        newTotal,
        this.#height,
        this.#activeAlignment,
      );
      return;
    }
    const wasAtTail = this.#offset >= maxScrollOffset(oldTotal, oldHeight);
    if (this.#anchor === "end") {
      const trailing = Math.max(0, oldTotal - (this.#offset + oldHeight));
      this.#offset = clampScrollOffset(newTotal - this.#height - trailing, newTotal, this.#height);
    } else if (this.#followTail && wasAtTail) {
      this.#offset = maxScrollOffset(newTotal, this.#height);
    } else {
      this.#offset = clampScrollOffset(this.#offset, newTotal, this.#height);
    }
  }
}
