/**
 * The board's two layouts: rows stacked with fixed and growing heights, and a
 * left/right split joined by one divider column. Children render rows; the
 * board's frame owns the border and passes the inner size down.
 */
import { truncateToWidth, visibleWidth } from "./text";
import type { BoardMouseEvent } from "./keys";

/** What a layout child must offer: an optional row budget, rows, and pointer routing. */
export interface LayoutChild {
  setHeight?(height: number): void;
  render(width: number): readonly string[];
  routeMouse?(event: BoardMouseEvent, row: number, col: number): void;
  dispose?(): void;
}

export interface StackChild {
  content: LayoutChild;
  /** Exact rows, taking precedence over growth. */
  height?: number;
  /** Share of the leftover rows. */
  grow?: number;
  minHeight?: number;
}

/** `row` fitted to exactly `width` cells: cut with an ellipsis, then space-padded. */
function fitRow(row: string, width: number): string {
  const cut = truncateToWidth(row, width);
  return `${cut}${" ".repeat(Math.max(0, width - visibleWidth(cut)))}`;
}

/**
 * Row budgets: fixed children first, then growing children share the rest by
 * weight (at least their minimum, at least one row each); when the minimums do
 * not fit, the last child collapses first.
 */
function allocateRows(children: readonly StackChild[], available: number): number[] {
  const sizes = children.map(child => child.height ?? child.minHeight ?? 0);
  const used = sizes.reduce((sum, size) => sum + size, 0);
  if (used > available) {
    let overflow = used - available;
    for (let index = sizes.length - 1; index >= 0 && overflow > 0; index -= 1) {
      const reduction = Math.min(sizes[index]!, overflow);
      sizes[index] = sizes[index]! - reduction;
      overflow -= reduction;
    }
    return sizes;
  }
  let remaining = available - used;
  const flexible = children
    .map((child, index) => ({ child, index }))
    .filter(({ child }) => child.height === undefined && (child.grow ?? 0) > 0);
  while (remaining > 0 && flexible.length > 0) {
    const weight = flexible.reduce((sum, { child }) => sum + (child.grow ?? 0), 0);
    let granted = 0;
    for (const { child, index } of flexible) {
      const share = Math.min(remaining - granted, Math.max(1, Math.floor((remaining * (child.grow ?? 0)) / weight)));
      if (share <= 0) continue;
      sizes[index] = sizes[index]! + share;
      granted += share;
      if (granted === remaining) break;
    }
    if (granted === 0) break;
    remaining -= granted;
  }
  return sizes;
}

export class RowStack implements LayoutChild {
  #children: readonly StackChild[] = [];
  #height = 0;
  /** Row each child starts on in the last render, for pointer routing. */
  #tops: number[] = [];

  setChildren(children: readonly StackChild[]): void {
    this.#children = children;
  }

  setHeight(height: number): void {
    this.#height = Math.max(0, Math.floor(height));
  }

  /** Where a child sat in the last render, for the frame's junction and drag math. */
  childRect(index: number): { row: number; height: number } | undefined {
    if (index < 0 || index >= this.#children.length) return undefined;
    const sizes = allocateRows(this.#children, this.#height);
    let row = 0;
    for (let at = 0; at < index; at += 1) row += sizes[at]!;
    return { row, height: sizes[index]! };
  }

  render(width: number): readonly string[] {
    const safeWidth = Math.max(0, Math.floor(width));
    const sizes = allocateRows(this.#children, this.#height);
    const rows: string[] = [];
    this.#tops = [];
    for (const [index, child] of this.#children.entries()) {
      const size = sizes[index]!;
      this.#tops.push(rows.length);
      child.content.setHeight?.(size);
      const lines = size > 0 ? child.content.render(safeWidth) : [];
      for (let row = 0; row < size; row += 1) rows.push(fitRow(lines[row] ?? "", safeWidth));
    }
    return rows;
  }

  routeMouse(event: BoardMouseEvent, row: number, col: number): void {
    const sizes = allocateRows(this.#children, this.#height);
    for (const [index, child] of this.#children.entries()) {
      const top = this.#tops[index] ?? 0;
      if (row < top || row >= top + sizes[index]!) continue;
      child.content.routeMouse?.(event, row - top, col);
      return;
    }
  }

  dispose(): void {
    for (const child of this.#children) child.content.dispose?.();
  }
}

export class ColumnSplit implements LayoutChild {
  #leftRatio = 0.5;
  #leftMin = 0;
  #rightMin = 0;
  #height = 0;
  #lastWidth = 0;

  constructor(
    private readonly left: LayoutChild,
    private readonly right: LayoutChild,
    private readonly divider: () => string,
  ) {}

  setLeftSize(size: { ratio: number; min: number }, rightMin: number): void {
    this.#leftRatio = size.ratio;
    this.#leftMin = size.min;
    this.#rightMin = rightMin;
  }

  setHeight(height: number): void {
    this.#height = Math.max(0, Math.floor(height));
    this.left.setHeight?.(this.#height);
    this.right.setHeight?.(this.#height);
  }

  /** Left pane cells for a width: the ratio, kept inside the right pane's minimum, one divider cell between. */
  #leftWidth(width: number): number {
    const room = Math.max(0, width - 1);
    const desired = Math.floor(width * this.#leftRatio);
    return Math.max(0, Math.min(Math.max(0, room - this.#rightMin), Math.max(this.#leftMin, desired)));
  }

  /** Split geometry for a width, without rendering: the divider column and both pane widths. */
  measure(width: number): { dividerCol: number; leftWidth: number; rightWidth: number } {
    const safeWidth = Math.max(0, Math.floor(width));
    const leftWidth = this.#leftWidth(safeWidth);
    return { dividerCol: leftWidth, leftWidth, rightWidth: Math.max(0, safeWidth - leftWidth - 1) };
  }

  render(width: number): readonly string[] {
    const safeWidth = Math.max(0, Math.floor(width));
    this.#lastWidth = safeWidth;
    const leftWidth = this.#leftWidth(safeWidth);
    const rightWidth = Math.max(0, safeWidth - leftWidth - 1);
    const left = this.left.render(leftWidth);
    const right = this.right.render(rightWidth);
    const divider = this.divider();
    const rows: string[] = [];
    for (let row = 0; row < this.#height; row += 1) {
      rows.push(`${fitRow(left[row] ?? "", leftWidth)}${divider}${fitRow(right[row] ?? "", rightWidth)}`);
    }
    return rows;
  }

  routeMouse(event: BoardMouseEvent, row: number, col: number): void {
    const leftWidth = this.#leftWidth(this.#lastWidth);
    if (col < leftWidth) this.left.routeMouse?.(event, row, col);
    else if (col > leftWidth) this.right.routeMouse?.(event, row, col - leftWidth - 1);
  }

  dispose(): void {
    this.left.dispose?.();
    this.right.dispose?.();
  }
}
