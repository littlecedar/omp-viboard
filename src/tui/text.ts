/**
 * Cell-model text helpers over the host's width engine: the board's own text
 * primitives, so no board row measures or cuts cells by hand.
 */
import { replaceTabs, sliceCells, truncate, visibleWidth, widthEpoch, wrap } from "@oh-my-pi/pi-tui/text/width";

export { replaceTabs, visibleWidth, widthEpoch };
export const wrapTextWithAnsi = wrap;

/** What a cut row ends in; `Omit` cuts without an indicator. */
export const Ellipsis = { Unicode: "…", Ascii: "...", Omit: "" } as const;
export type Ellipsis = (typeof Ellipsis)[keyof typeof Ellipsis];

/** `text` cut to at most `width` cells, ending in `ellipsis` when cut. */
export function truncateToWidth(text: string, width: number, ellipsis: Ellipsis | string = Ellipsis.Unicode): string {
  return truncate(text, width, ellipsis);
}

/** `length` cells of `text` from column `start`, keeping the escape sequences in effect there. */
export function sliceWithWidth(text: string, start: number, length: number, strict = true): string {
  return sliceCells(text, start, length, strict).text;
}

/**
 * The cells before `start` and from `end` on, each keeping the styles in effect there. The left
 * segment stays open (no trailing reset): `replaceCells` inserts its own reset before the tail.
 */
function extractSegments(
  text: string,
  start: number,
  end: number,
  _tailWidth: number,
  _strict = true,
): { before: string; after: string } {
  return {
    before: sliceCells(text, 0, start).text,
    after: sliceCells(text, end, Math.max(0, visibleWidth(text) - end)).text,
  };
}

/** Replace `texts.length` cells at once: one segment extraction instead of one per cell. */
export function replaceCells(line: string, start: number, texts: readonly string[]): string {
  const count = texts.length;
  if (count === 0) return line;
  const width = visibleWidth(line);
  if (start < 0 || start >= width) return line;
  const end = Math.min(width, start + count);
  const { before, after } = extractSegments(line, start, end, width - end, true);
  const body = texts.join("");
  // A full reset stops the replaced cell's style from tinting the rest of the row.
  return after === "" ? `${before}${body}` : `${before}${body}\x1b[0m${after}`;
}

/** Replace one cell. */
export function replaceCell(line: string, col: number, text: string): string {
  return replaceCells(line, col, [text]);
}
