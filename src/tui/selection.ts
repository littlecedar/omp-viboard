// Deep host seam: transcript grapheme cells and SGR-preserving cell styling.
// Provenance: @oh-my-pi/pi-tui/src/term/transcript-cells.ts (transcriptLine, styleTranscriptCells).
// A test pins both exports so a host-pin bump fails loudly.
import { plainTranscriptText, styleTranscriptCells, transcriptLine } from "@oh-my-pi/pi-tui/term/transcript-cells";

/** The pane whose content owns a selection. */
export type SelectionPane = "threads" | "stream" | "conversation";

/** One selection end: absolute content line, cell column, and the line's plain text when placed. */
export interface SelectionEnd {
  readonly line: number;
  readonly col: number;
  readonly text: string;
}

/** A selection's pane, anchor, and focus. */
export interface Selection {
  readonly pane: SelectionPane;
  readonly anchor: SelectionEnd;
  readonly focus: SelectionEnd;
}

/** The pane content the selection math runs against. */
export interface SelectionSource {
  readonly lines: readonly string[];
  readonly offset: number;
  readonly height: number;
  readonly width: number;
}

/** One visible body row's highlighted cell range: [start, end) in cell columns. */
export interface SelectionRange {
  readonly row: number;
  readonly start: number;
  readonly end: number;
}

function endAt(source: SelectionSource, line: number, col: number): SelectionEnd {
  let nextLine = 0;
  if (source.lines.length > 0) {
    const last = source.lines.length - 1;
    const min = Math.max(0, Math.min(last, source.offset));
    const max = Math.max(min, Math.min(last, source.offset + source.height - 1));
    nextLine = Math.trunc(Math.max(min, Math.min(max, line)));
  }
  const nextCol = Math.trunc(Math.max(0, Math.min(source.width, col)));
  return { line: nextLine, col: nextCol, text: plainTranscriptText(source.lines[nextLine] ?? "") };
}

/** Start a selection with its anchor and focus at the same content position. */
export function begin(pane: SelectionPane, source: SelectionSource, line: number, col: number): Selection {
  const end = endAt(source, line, col);
  return { pane, anchor: end, focus: end };
}

/** Move a selection's focus while retaining its pane and anchor. */
export function extend(selection: Selection, source: SelectionSource, line: number, col: number): Selection {
  return { pane: selection.pane, anchor: selection.anchor, focus: endAt(source, line, col) };
}

/** Resolve a selection into ordered ends, rejecting content that no longer matches either end. */
export function resolve(
  selection: Selection,
  source: SelectionSource,
): { start: SelectionEnd; end: SelectionEnd } | undefined {
  const anchorLine = source.lines[selection.anchor.line];
  const focusLine = source.lines[selection.focus.line];
  if (
    anchorLine === undefined ||
    focusLine === undefined ||
    !plainTranscriptText(anchorLine).startsWith(selection.anchor.text) ||
    !plainTranscriptText(focusLine).startsWith(selection.focus.text)
  ) {
    return undefined;
  }
  const forward =
    selection.anchor.line < selection.focus.line ||
    (selection.anchor.line === selection.focus.line && selection.anchor.col <= selection.focus.col);
  return forward
    ? { start: selection.anchor, end: selection.focus }
    : { start: selection.focus, end: selection.anchor };
}

/** Highlight the visible row ranges covered by a selection. */
export function ranges(selection: Selection, source: SelectionSource): SelectionRange[] {
  const resolved = resolve(selection, source);
  if (!resolved) return [];
  const { start, end } = resolved;
  if (start.line === end.line && start.col === end.col) return [];

  const firstLine = Math.max(start.line, source.offset, 0);
  const lastLine = Math.min(end.line, source.offset + source.height - 1, source.lines.length - 1);
  const result: SelectionRange[] = [];
  for (let line = firstLine; line <= lastLine; line++) {
    let from: number;
    let to: number;
    if (start.line === end.line) {
      from = start.col;
      to = end.col;
    } else if (line === start.line) {
      from = start.col;
      to = source.width;
    } else if (line === end.line) {
      from = 0;
      to = end.col;
    } else {
      from = 0;
      to = source.width;
    }
    if (to > from) result.push({ row: line - source.offset, start: from, end: to });
  }
  return result;
}

function sliceCells(row: string, from: number, to: number): string {
  if (to <= from) return "";
  const line = transcriptLine(row);
  let result = "";
  for (const cell of line.cells) {
    if (cell.col + cell.width <= from) continue;
    if (cell.col >= to) break;
    result += line.text.slice(cell.start, cell.end);
  }
  return result;
}

/** Copy the selected absolute lines, trimming trailing whitespace without dropping interior blank lines. */
export function text(selection: Selection, source: SelectionSource): string {
  const resolved = resolve(selection, source);
  if (!resolved) return "";
  const { start, end } = resolved;
  const lines: string[] = [];
  for (let line = start.line; line <= end.line; line++) {
    const row = source.lines[line] ?? "";
    let value: string;
    if (start.line === end.line) value = sliceCells(row, start.col, end.col);
    else if (line === start.line) value = sliceCells(row, start.col, Number.POSITIVE_INFINITY);
    else if (line === end.line) value = sliceCells(row, 0, end.col);
    else value = plainTranscriptText(row);
    lines.push(value.trimEnd());
  }
  return lines.join("\n").trimEnd();
}

/** Plain text in the visible rows, with outer blank space removed. */
export function visibleText(source: SelectionSource): string {
  const rows: string[] = [];
  const last = Math.min(source.lines.length - 1, source.offset + source.height - 1);
  for (let line = Math.max(0, source.offset); line <= last; line++) {
    rows.push(plainTranscriptText(source.lines[line] ?? "").trimEnd());
  }
  return rows.join("\n").replace(/^(?:[ \t]*\n)+/, "").replace(/\s+$/, "");
}

const INVERSE = (chunk: string) => `\x1b[7m${chunk}\x1b[27m`;

/** Invert exactly the selected terminal cells while preserving the row's existing SGR state. */
export function inverseRow(row: string, startCol: number, endCol: number): string {
  return styleTranscriptCells(row, startCol, endCol, INVERSE);
}
