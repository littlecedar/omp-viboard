/**
 * The ask card's terminal look, vendored from the host's `paintHtmlForm`
 * (`@oh-my-pi/pi-coding-agent/ui/styles/forms/html-form`, 19.4.6): a boxed
 * `Ask · N of M answered` (or `Plan review`) card with the open question's
 * controls and the rest folded, plus the row hit map the host painter does not
 * export. The host's model, layout, and style helpers are reused; this file
 * only re-derives the rows so ViBoard can turn them into mouse targets.
 *
 * Re-check on every host refresh: `test/form.test.ts` paints the host's
 * `HtmlFormDialog` and asserts these rows match it.
 */
import type { PaintEnvironment } from "@oh-my-pi/pi-tui/term/paint";
import type { PaintContext } from "@oh-my-pi/pi-tui/term/paint";
import { columnOf, type EditorRow, layoutText, rowOf } from "@oh-my-pi/pi-tui/term/painters/editor";
import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";
import { segmentGraphemes } from "@oh-my-pi/pi-utils/graphemes";
import { flattenLine } from "@oh-my-pi/pi-tui/text/sanitize";
import { padTo, sliceCells, spaces, truncate, visibleWidth, wrap } from "@oh-my-pi/pi-tui/text/width";
import type { ChoiceField, FormField } from "@oh-my-pi/pi-coding-agent/tools/html-form/parse";
import { spansText } from "@oh-my-pi/pi-coding-agent/tools/html-form/parse";
import { type FormPart, isFoldCaption } from "@oh-my-pi/pi-coding-agent/ui/forms/html-form/layout";
import { pictureRowLimit } from "@oh-my-pi/pi-coding-agent/ui/forms/html-form/media";
import {
  type Active,
  type HtmlFormModel,
  isDropdown,
  OTHER_ROW,
} from "@oh-my-pi/pi-coding-agent/ui/forms/html-form/model";
import type { LineState } from "@oh-my-pi/pi-coding-agent/ui/overlays/settings/line-edit";
import {
  blockLines,
  hiddenAskRow,
  noteEditHint,
  styled,
} from "@oh-my-pi/pi-coding-agent/ui/styles/forms/html-form";
import { boxRows } from "@oh-my-pi/pi-coding-agent/ui/styles/panels/common";
import { pillChipsLine } from "@oh-my-pi/pi-coding-agent/ui/styles/panels/ask-dialog";

/** One clickable row of the card. */
export type AskHit =
  | { readonly kind: "fold"; readonly field: number }
  | { readonly kind: "text"; readonly field: number }
  | { readonly kind: "select"; readonly field: number }
  | { readonly kind: "other"; readonly field: number }
  | { readonly kind: "option"; readonly field: number; readonly option: number }
  | { readonly kind: "note"; readonly field: number; readonly option: number }
  | { readonly kind: "submit" }
  | { readonly kind: "show" };

/** The card's rows and, by row, what a click does there. */
export interface AskCardPaint {
  readonly rows: readonly string[];
  readonly hits: ReadonlyMap<number, AskHit>;
}

export interface AskCardOptions {
  /** Box title in place of `Ask` (`Plan review`). */
  readonly title?: string;
  readonly width: number;
  readonly height: number;
  readonly env: PaintEnvironment;
}

/** Cells between table columns. */
const DROPDOWN_RIGHT_MARGIN = 2;
/** Fewer cells than this after `Other: ` puts the answer on rows of its own under it. */
const OTHER_INLINE_MIN = 8;
/** A text block of at most this many rows right before a field is its caption: no blank row parts them. */
const CAPTION_MAX_ROWS = 4;

const NOTE_LAYOUT_LIMIT = 2048;
type NoteDisplayLine = LineState & { readonly omittedBefore: boolean; readonly omittedAfter: boolean };

/** What the column shows: which field is open and where its highlight is. */
interface View {
  readonly active: Active;
  readonly row: number;
  readonly dropdown: number | undefined;
  readonly note: (NoteDisplayLine & { readonly field: number; readonly option: number }) | undefined;
  readonly focused: boolean;
}

/** A column of rows, the rows worth a hit, and overlays to draw over it. */
interface Column {
  readonly lines: string[];
  readonly hits: Map<number, AskHit>;
  /** Each field's row range, for the scroll gap before the neighbouring fields. */
  readonly fields: Map<number, { start: number; end: number }>;
  /** First row of the open group. */
  groupStart: number;
  /** Row after the open group's last part. */
  groupEnd: number;
  focusStart: number;
  focusEnd: number;
  overlay?: {
    readonly at: number;
    readonly rows: string[];
    /** Hits by overlay-relative row. */
    hits?: ReadonlyMap<number, AskHit>;
  };
  /** The open editor's caret row: the card scrolls to keep it visible. */
  caret?: number;
}

/** `row` cut to `width` cells, its ellipsis in the style the cut text had. */
function clip(row: string, width: number): string {
  if (visibleWidth(row) <= width) return row;
  const head = sliceCells(row, 0, Math.max(0, width - 1)).text;
  // The ellipsis takes the cell it replaces: that cell's styles around it.
  const cell = sliceCells(row, Math.max(0, width - 1), 1).text;
  return `${head}${cell.replace(/(^|m)[^\x1b]+/, "$1…")}`;
}

/**
 * A one-line answer wrapped to `width` cells, one kept for the caret at a row's end: the text with its caret (an
 * inverted cell, when `draw`), or a Vim Visual `selection` inverted instead. A line break Vim put in the box (`o`, a
 * linewise put) or a raw CR or tab shows as a space. Returns the rows and the caret's row and cell.
 */
function caretRows(
  theme: Theme,
  layouts: TextareaLayouts,
  text: string,
  cursor: number,
  width: number,
  draw: boolean,
  placeholder?: string,
  selection?: { readonly from: number; readonly to: number } | null,
): { rows: string[]; caret: { row: number; col: number } } {
  const flat = text.replace(/[\n\r\t]/g, " ");
  if (!flat) {
    const hint = placeholder ? theme.fg("dim", truncate(placeholder, Math.max(0, width - 1), "…")) : "";
    return { rows: [`${draw ? theme.style("inverse", " ") : " "}${hint}`], caret: { row: 0, col: 0 } };
  }
  const at = Math.max(0, Math.min(cursor, flat.length));
  const layout = textareaRows(layouts, flat, editorWrapWidth(width, 0));
  const caretRow = rowOf(layout, at);
  // Past the row's text (its end, or a space a soft break swallowed) the caret is a blank cell; inside a grapheme
  // (a ZWJ sequence, a combining mark), it is on the grapheme's start.
  const grapheme = at < layout[caretRow]!.textEnd ? segmentGraphemes(flat).containing(at) : undefined;
  const start = grapheme?.index ?? at;
  const marked = selection && selection.to > selection.from ? selection : undefined;
  const rows = layout.map((row, r) => {
    const part = (from: number, to: number) => flat.slice(Math.max(from, row.start), Math.min(to, row.textEnd));
    if (marked) {
      const inside = part(marked.from, marked.to);
      return `${part(row.start, marked.from)}${inside && theme.style("inverse", inside)}${part(marked.to, row.textEnd)}`;
    }
    if (r !== caretRow || !draw) return part(row.start, row.textEnd);
    const ch = grapheme?.segment ?? " ";
    return `${part(row.start, start)}${theme.style("inverse", ch)}${grapheme ? part(start + ch.length, row.textEnd) : ""}`;
  });
  return { rows, caret: { row: caretRow, col: caretColumn(flat, layout[caretRow]!, at) } };
}

/** Cells before the caret cell: a caret inside a grapheme (a ZWJ sequence, a combining mark) is drawn on its start. */
function caretColumn(text: string, row: EditorRow, caret: number): number {
  if (caret >= row.textEnd) return columnOf(text, row, caret);
  return columnOf(
    text,
    row,
    row.start + segmentGraphemes(text.slice(row.start, row.textEnd)).containing(caret - row.start)!.index,
  );
}

/** Paint the caret after wrapping so moving it cannot change word breaks. */
function paintEditorRow(theme: Theme, text: string, row: EditorRow, caret: number | undefined): string {
  const part = text.slice(row.start, row.textEnd);
  if (caret === undefined) return theme.fgResolved("text", part);
  if (caret >= row.textEnd) return theme.fgResolved("text", `${part}▏`);
  const { index, segment } = segmentGraphemes(part).containing(caret - row.start)!;
  return theme.fgResolved(
    "text",
    `${part.slice(0, index)}${theme.style("inverse", segment)}${part.slice(index + segment.length)}`,
  );
}

/**
 * Add an editor, its caret drawn when `draw`; returns the row after its caret for viewport anchoring and the caret's
 * row and cell in `lines`.
 */
function appendWrappedEditorRows(
  lines: string[],
  theme: Theme,
  line: LineState,
  width: number,
  layouts: TextareaLayouts,
  draw: boolean,
): { end: number; caret: { line: number; col: number } } {
  const { text, cursor } = line;
  const indent = Math.min(4, Math.max(0, width - 3));
  const gutter = spaces(indent);
  const rows = textareaRows(layouts, text, editorWrapWidth(width, indent));
  const caretRow = rowOf(rows, cursor);
  const caret = { line: lines.length + caretRow, col: indent + caretColumn(text, rows[caretRow]!, cursor) };
  for (let i = 0; i < rows.length; i++) {
    lines.push(gutter + paintEditorRow(theme, text, rows[i]!, i === caretRow && draw ? cursor : undefined));
  }
  return { end: caret.line + 1, caret };
}

// ─── Folded fields ──────────────────────────────────────────────────────────

function foldLines(theme: Theme, model: HtmlFormModel, index: number, width: number): string[] {
  const field = model.field(index);
  const error = model.error(index);
  const mark = error
    ? theme.fg("error", "!")
    : model.answered(index)
      ? theme.fg("success", "✓")
      : theme.fg("dim", "○");
  const inner = Math.max(1, width - 2);
  const lines = wrap(theme.fg("text", model.question(index)), inner).map(
    (line, i) => `${i === 0 ? `${mark} ` : "  "}${line}`,
  );
  const answer = model.answer(index);
  if (field.kind === "text") {
    const text = field.type === "password" ? "•".repeat([...answer.text.text].length) : flattenLine(answer.text.text);
    const shown = text ? theme.fg("muted", text) : theme.fg("dim", field.placeholder || "type your answer");
    lines.push(`  ${truncate(shown, inner, "…")}`);
  } else {
    const { pills, note } = model.foldChoice(index);
    lines.push(`  ${truncate(pillChipsLine(theme, pills, note), inner, "…")}`);
  }
  if (error) for (const row of wrap(theme.fg("error", error), inner)) lines.push(`  ${row}`);
  return lines;
}

// ─── The open field ─────────────────────────────────────────────────────────

/** The open field's label, wrapped under the focus pointer so a long question stays readable in full. */
function labelLines(theme: Theme, field: FormField, view: View, width: number): string[] {
  const pointer = view.focused ? theme.fg("accent", "❯ ") : "  ";
  let label = styled(theme, field.label, view.focused ? "accent" : "text");
  if (field.required) label += theme.fg("error", " *");
  if (field.kind === "text" && field.type === "number" && (field.min !== undefined || field.max !== undefined)) {
    const range =
      field.min !== undefined && field.max !== undefined
        ? `${field.min}–${field.max}`
        : field.min !== undefined
          ? `≥ ${field.min}`
          : `≤ ${field.max}`;
    label += theme.fg("dim", `  ${range}`);
  }
  const rows = wrap(label, Math.max(1, width - 2));
  if (rows.length === 0) return [clip(pointer, width)];
  return rows.map((row, i) => clip(`${i === 0 ? pointer : "  "}${row}`, width));
}

function optionRows(
  theme: Theme,
  model: HtmlFormModel,
  index: number,
  field: ChoiceField,
  view: View,
  width: number,
  column: Column,
  layouts: TextareaLayouts,
): void {
  const answer = model.answer(index);
  const rows = model.rows(index);
  const lines = column.lines;
  for (const row of rows) {
    const selected = view.focused && view.row === row;
    if (selected) column.focusStart = lines.length;
    /** The row after the Other box's caret, kept in view while it is edited. */
    let caretEnd: number | undefined;
    const cursor = selected ? theme.fg("accent", "❯ ") : "  ";
    const rowStart = lines.length;
    if (row === OTHER_ROW) {
      const checked = answer.otherChosen;
      const editing = view.row === OTHER_ROW && view.active === index;
      // Chosen only counts once something is typed.
      const on = checked && answer.other.text.trim() !== "";
      const glyph = field.multi ? (on ? "☑" : "☐") : on ? "◉" : "○";
      const label = theme.fg(selected ? "accent" : on ? "muted" : "text", "Other: ");
      const head = `${cursor}${theme.fg(on ? "success" : "dim", glyph)} ${label}`;
      if (editing) {
        // Too narrow after the label: the answer goes under it, indented like a note.
        const below = width - visibleWidth(head) < OTHER_INLINE_MIN;
        if (below) lines.push(clip(head, width));
        const indent = below ? Math.min(4, Math.max(0, width - 3)) : visibleWidth(head);
        const other = caretRows(
          theme,
          layouts,
          answer.other.text,
          answer.other.cursor,
          width - indent,
          view.focused,
          "type your own",
          model.vim({ kind: "other", field: index })?.selection(),
        );
        column.caret = lines.length + other.caret.row;
        caretEnd = lines.length + other.caret.row + 1;
        other.rows.forEach((text, i) => lines.push(`${i === 0 && !below ? head : spaces(indent)}${text}`));
      } else {
        const text = answer.other.text
          ? theme.fg(on ? "muted" : "text", answer.other.text.replaceAll("\n", " "))
          : theme.fg("dim", "type your own");
        lines.push(truncate(head + text, width, "…"));
      }
      // Everything the Other row and its editor drew opens the editor.
      for (let at = rowStart; at < lines.length; at++) column.hits.set(at, { kind: "other", field: index });
    } else {
      const option = field.options[row]!;
      const checked = answer.checked.has(row);
      const glyph = field.multi ? (checked ? "☑" : "☐") : checked ? "◉" : "○";
      // A submitted note, or a draft on an unchosen option.
      const marker = !answer.notes.has(row)
        ? ""
        : checked
          ? theme.fg("success", "  ✎ note")
          : theme.fg("dim", "  ✎ draft");
      // Long labels wrap under themselves.
      const color = selected ? "accent" : checked ? "muted" : "text";
      const flat = option.label.map(span => ({ text: span.text.replaceAll("\n", " "), style: span.style }));
      const wrapped = wrap(styled(theme, flat, color), Math.max(1, width - 4 - visibleWidth(marker)));
      wrapped.forEach((part, i) => {
        const head = i === 0 ? `${cursor}${theme.fg(checked ? "success" : "dim", glyph)} ` : "    ";
        lines.push(truncate(`${head}${part}${i === wrapped.length - 1 ? marker : ""}`, width, "…"));
      });
      // The option's own rows pick it; the note rows under it (below) open the note instead.
      for (let at = rowStart; at < lines.length; at++) column.hits.set(at, { kind: "option", field: index, option: row });
    }
    if (selected) column.focusEnd = caretEnd ?? lines.length;
    if (view.note && view.note.field === index && view.note.option === row) {
      const noteStart = lines.length;
      const label = flattenLine(spansText(field.options[row]!.label));
      lines.push(clip(`    ${theme.fg("muted", `Note for ${label} · ${noteEditHint(model)}`)}`, width));
      const note = appendWrappedEditorRows(lines, theme, view.note, width, layouts, view.focused);
      column.focusEnd = note.end;
      column.caret = note.caret.line;
      for (let at = noteStart; at < lines.length; at++) column.hits.set(at, { kind: "note", field: index, option: row });
    }
  }
}

/** The picker's rows and the option each interior row shows (top and bottom edges have none). */
function dropdownRows(
  theme: Theme,
  model: HtmlFormModel,
  index: number,
  field: ChoiceField,
  view: View,
  width: number,
  space: number,
): { rows: string[]; start: number; visible: number } {
  const chosen = [...model.answer(index).checked][0];
  const answer = model.answer(index);
  const labelOf = (i: number): string => flattenLine(spansText(field.options[i]!.label));
  const markerOf = (i: number): string =>
    answer.notes.has(i) ? (answer.checked.has(i) ? "  ✎ note" : "  ✎ draft") : "";
  const natural = Math.max(...field.options.map((_, i) => visibleWidth(labelOf(i)) + visibleWidth(markerOf(i))));
  const boxWidth = Math.min(natural + 8, Math.max(8, width - 2 - DROPDOWN_RIGHT_MARGIN));
  const inside = boxWidth - 4;
  const count = field.options.length;
  const visible = Math.max(1, Math.min(count, space - 2));
  const highlight = view.dropdown ?? 0;
  let start = Math.max(0, Math.min(highlight - visible + 1, count - visible));
  if (highlight < start) start = highlight;
  const up = start > 0;
  const down = start + visible < count;
  const edge = (left: string, arrow: string, right: string): string =>
    theme.fg(
      "accent",
      `${left}${arrow ? `─${arrow}${"─".repeat(Math.max(0, boxWidth - 4))}` : "─".repeat(Math.max(0, boxWidth - 2))}${right}`,
    );
  const out = [`  ${edge("╭", up ? "↑" : "", "╮")}`];
  for (let i = start; i < start + visible; i++) {
    const selected = i === highlight;
    const pointer = selected ? "❯ " : "  ";
    const tick = i === chosen ? theme.fg("success", "✓") : " ";
    const room = Math.max(1, inside - 4);
    const marker = markerOf(i);
    const text = truncate(labelOf(i), Math.max(1, room - visibleWidth(marker)), "…");
    const body = `${theme.fg(selected ? "accent" : field.options[i]!.disabled ? "dim" : "text", `${pointer}${text}`)}${theme.fg(answer.checked.has(i) ? "success" : "dim", marker)}${" ".repeat(Math.max(0, room - visibleWidth(text) - visibleWidth(marker)))}`;
    out.push(`  ${theme.fg("accent", "│ ")}${body} ${tick}${theme.fg("accent", " │")}`);
  }
  out.push(`  ${edge("╰", down ? "↓" : "", "╯")}`);
  return { rows: out, start, visible };
}

/** Text columns past the editor gutter, leaving one cell for the caret at row end. */
function editorWrapWidth(width: number, indent = 4): number {
  return Math.max(1, width - indent - 1);
}

/** One paint's textarea layouts by wrap width, then text: a paint builds the column several times. */
type TextareaLayouts = Map<number, Map<string, EditorRow[]>>;

function textareaRows(layouts: TextareaLayouts, text: string, wrap: number): EditorRow[] {
  let byText = layouts.get(wrap);
  if (!byText) layouts.set(wrap, (byText = new Map()));
  let rows = byText.get(text);
  if (!rows) byText.set(text, (rows = layoutText(text, wrap)));
  return rows;
}

function openFieldLines(
  theme: Theme,
  model: HtmlFormModel,
  index: number,
  view: View,
  width: number,
  column: Column,
  layouts: TextareaLayouts,
): void {
  const field = model.field(index);
  const lines = column.lines;
  const error = model.error(index);
  column.focusStart = lines.length;
  if (field.kind === "choice" && !isDropdown(field)) {
    if (field.label.length > 0) {
      const at = lines.length;
      lines.push(...labelLines(theme, field, view, width));
      for (let row = at; row < lines.length; row++) column.hits.set(row, { kind: "text", field: index });
    }
    optionRows(theme, model, index, field, view, width, column, layouts);
  } else if (field.kind === "choice") {
    const at = lines.length;
    lines.push(...labelLines(theme, field, view, width));
    for (let row = at; row < lines.length; row++) column.hits.set(row, { kind: "text", field: index });
    const valueAt = lines.length;
    const chosen = [...model.answer(index).checked][0] ?? 0;
    const bar = view.focused ? theme.fg("accent", "│") : theme.fg("dim", "│");
    const counter = `  ${chosen + 1}/${field.options.length}`;
    const room = Math.max(1, width - 4 - 4 - counter.length);
    const shown = truncate(flattenLine(spansText(field.options[chosen]!.label)), room, "…");
    const value = `${theme.fg("accent", "‹ ")}${theme.fg("accent", shown)}${theme.fg("accent", " ›")}${theme.fg("dim", counter)}`;
    lines.push(truncate(`  ${bar} ${value}`, width, "…"));
    column.hits.set(valueAt, { kind: "select", field: index });
    column.focusEnd = lines.length;
    if (view.note && view.note.field === index) {
      const label = flattenLine(spansText(field.options[view.note.option]!.label));
      const rows = [clip(`    ${theme.fg("muted", `Note for ${label} · ${noteEditHint(model)}`)}`, width)];
      const note = appendWrappedEditorRows(rows, theme, view.note, width, layouts, view.focused);
      column.focusEnd = lines.length + note.end;
      column.caret = lines.length + note.caret.line;
      const hits = new Map<number, AskHit>();
      for (let row = 0; row < rows.length; row++) hits.set(row, { kind: "note", field: index, option: view.note.option });
      column.overlay = { at: lines.length, rows, hits };
    } else if (view.dropdown !== undefined) column.overlay = { at: lines.length, rows: [] };
  } else {
    lines.push(...labelLines(theme, field, view, width));
    for (let row = column.focusStart; row < lines.length; row++) column.hits.set(row, { kind: "text", field: index });
    const answer = model.answer(index);
    const bar = view.focused ? theme.fg("accent", "│") : theme.fg("dim", "│");
    if (field.multiline) {
      const text = answer.text.text;
      const cursor = answer.text.cursor;
      const room = Math.max(1, width - 4);
      const rows = textareaRows(layouts, text, editorWrapWidth(width));
      const caretRow = rowOf(rows, cursor);
      const shown = Math.max(4, rows.length);
      for (let r = 0; r < shown; r++) {
        const row = rows[r];
        const onCaret = r === caretRow;
        let content = row
          ? paintEditorRow(theme, text, row, onCaret && view.focused ? cursor : undefined)
          : theme.fgResolved("text", "");
        if (onCaret) column.caret = lines.length;
        if (r === 0 && text === "") {
          // The placeholder sits at the right edge, a cell in from it; it goes when it does not fit.
          const placeholder = field.placeholder ?? "";
          const gap = room - 1 - visibleWidth(placeholder);
          content = theme.fgResolved("text", `▏${gap >= 1 ? `${" ".repeat(gap)}${placeholder}` : ""}`);
        }
        lines.push(truncate(`  ${bar} ${content}`, width, "…"));
        // A textarea taller than the box scrolls to the caret's row.
        if (r === caretRow) column.focusEnd = lines.length;
      }
    } else {
      // Too narrow to leave 3 cells (a wide character and the end caret), the bar gives up its indent.
      const head = `${width < 7 ? "" : "  "}${bar} `;
      const indent = visibleWidth(head);
      const room = width - indent;
      if (room <= 0) lines.push(clip(head, width));
      else {
        let { text, cursor } = answer.text;
        let selection = model.vim({ kind: "text", field: index })?.selection();
        if (field.type === "password") {
          // One bullet per code point: map UTF-16 offsets onto the mask.
          const masked = (offset: number) => Array.from(text.slice(0, offset)).length;
          cursor = masked(cursor);
          if (selection) selection = { from: masked(selection.from), to: masked(selection.to) };
          text = "•".repeat(Array.from(text).length);
        }
        const placeholder = field.placeholder || undefined;
        const box = caretRows(theme, layouts, text, cursor, room, view.focused, placeholder, selection);
        column.caret = lines.length + box.caret.row;
        for (const row of box.rows) lines.push(head + row);
      }
    }
    for (let row = column.focusStart; row < lines.length; row++) {
      if (!column.hits.has(row)) column.hits.set(row, { kind: "text", field: index });
    }
    if (error) lines.push(clip(`    ${theme.fg("error", error)}`, width));
  }
  if (field.kind === "choice" && error)
    for (const row of wrap(theme.fg("error", error), Math.max(1, width - 4))) lines.push(`    ${row}`);
  column.focusEnd = Math.max(column.focusEnd, column.focusStart + 1);
}

// ─── The column ─────────────────────────────────────────────────────────────

function buildColumn(
  cx: PaintContext,
  model: HtmlFormModel,
  view: View,
  width: number,
  layouts: TextareaLayouts,
): Column {
  const theme = cx.theme;
  const { intro, groups } = model.layout;
  const column: Column = {
    lines: [],
    hits: new Map(),
    fields: new Map(),
    groupStart: 0,
    groupEnd: 0,
    focusStart: 0,
    focusEnd: 0,
  };
  const lines = column.lines;
  const focused = typeof view.active === "number" ? model.field(view.active) : undefined;
  /** A blank row under the rows before the next ones (none when `tight`). */
  const part = (tight = false): void => {
    if (lines.length > 0 && !tight) lines.push("");
  };
  const pushFold = (index: number): void => {
    const at = lines.length;
    lines.push(...foldLines(theme, model, index, width));
    for (let row = at; row < lines.length; row++) column.hits.set(row, { kind: "fold", field: index });
  };
  const emitParts = (parts: readonly FormPart[]): void => {
    for (const { section: s, start, end } of parts) {
      const section = model.form.sections[s]!;
      // A title keeps the block after it under it; a short text block right before a field, that field.
      let keep: "title" | "caption" | undefined;
      if (start === 0 && section.title.length > 0) {
        part();
        lines.push(...wrap(theme.style("strong", styled(theme, section.title, "text")), width));
        keep = "title";
      }
      for (let at = start; at < end; at++) {
        const block = section.blocks[at]!;
        if (block.kind !== "field") {
          if (isFoldCaption(section.blocks, at, focused, field => model.questions.get(field))) continue;
          const rows = blockLines(cx, block, width, undefined, pictureRowLimit(40));
          part(keep === "title");
          lines.push(...rows);
          keep = block.kind === "text" && rows.length <= CAPTION_MAX_ROWS ? "caption" : undefined;
          continue;
        }
        part(keep !== undefined);
        keep = undefined;
        const index = model.form.fields.indexOf(block.field);
        const fieldStart = lines.length;
        if (block.field === focused) openFieldLines(theme, model, index, view, width, column, layouts);
        else pushFold(index);
        column.fields.set(index, { start: fieldStart, end: lines.length });
      }
    }
  };
  emitParts(intro);
  for (const group of groups) {
    if (typeof view.active !== "number" || !group.fields.includes(view.active)) {
      for (const index of group.fields) {
        part();
        pushFold(index);
      }
      continue;
    }
    const before = lines.length;
    emitParts(group.parts);
    column.groupEnd = lines.length;
    // The first group's head is the intro's too.
    column.groupStart = group.index === 0 || before === 0 ? 0 : before + 1;
  }
  lines.push("");
  const errors = model.errorCount();
  if (view.active === "submit") column.groupStart = column.focusStart = lines.length;
  const fix = errors > 0 ? theme.fg("error", `  ${errors} flagged`) : "";
  // ViBoard passes no actions, so the row is the one Submit button; focused, it wears the host cue.
  const submitAt = lines.length;
  const submitFocused = view.active === "submit" && view.focused;
  const submit = submitFocused
    ? theme.style("strong", theme.fg("accent", "❯ Submit"))
    : theme.fg("muted", "  Submit");
  lines.push(truncate(`${submit}${fix}`, width, "…"));
  column.hits.set(submitAt, { kind: "submit" });
  if (view.active === "submit") column.groupEnd = column.focusEnd = lines.length;
  // Apply the note at its overlay position before counting rows. The picker itself needs the viewport height.
  if (column.overlay) {
    const { at, rows } = column.overlay;
    for (let i = 0; i < rows.length; i++) lines[at + i] = rows[i]!;
  }
  return column;
}

/** Prepare a caret-relative excerpt once per paint, without changing the draft or its offsets. */
function noteDisplayLine({ text, cursor }: LineState): NoteDisplayLine {
  if (text.length <= NOTE_LAYOUT_LIMIT)
    return { text: text.replace(NOTE_CONTROL, " "), cursor, omittedBefore: false, omittedAfter: false };

  // Keep the excerpt fixed as the caret moves within a page.
  const stride = NOTE_LAYOUT_LIMIT / 2;
  const start = Math.max(0, Math.floor(cursor / stride) * stride - stride / 2);
  const end = Math.min(text.length, start + NOTE_LAYOUT_LIMIT);
  const omittedBefore = start > 0;
  const omittedAfter = end < text.length;
  const sample = text.slice(start, end);
  const at = cursor - start;
  const segments = segmentGraphemes(sample);
  // Drop possibly clipped graphemes; if that would lose the caret, give it a visible cell.
  const from = omittedBefore ? segments.containing(0)!.segment.length : 0;
  const to = omittedAfter ? segments.containing(sample.length - 1)!.index : sample.length;
  if (from >= to || at < from || (omittedAfter && at >= to))
    return { text: "…", cursor: 0, omittedBefore, omittedAfter };

  return { text: sample.slice(from, to).replace(NOTE_CONTROL, " "), cursor: at - from, omittedBefore, omittedAfter };
}

/** A raw CR is stripped by the terminal writer and a tab jumps to the next stop; a space keeps each one's caret cell. */
const NOTE_CONTROL = /[\r\t]/g;

function currentView(model: HtmlFormModel): View {
  const note = model.note();
  return {
    active: model.active(),
    row: model.row(),
    dropdown: model.dropdown(),
    note: note ? { field: note.field, option: note.option, ...noteDisplayLine(note.line) } : undefined,
    focused: model.focused(),
  };
}

/** The tallest column any field could open (each opened as it would be now). */
function tallest(cx: PaintContext, model: HtmlFormModel, width: number, current: View): number {
  const layouts: TextareaLayouts = new Map();
  let max = buildColumn(cx, model, current, width, layouts).lines.length;
  const views: View[] = [{ ...current, active: "submit", dropdown: undefined, note: undefined }];
  model.fields.forEach((_, index) => {
    const rows = model.rows(index);
    // An Other answer wraps only while it is edited, so measure the field with it open.
    const row = rows.includes(OTHER_ROW) ? OTHER_ROW : (rows[0] ?? 0);
    views.push({ ...current, active: index, row, dropdown: undefined, note: undefined });
  });
  for (const view of views) max = Math.max(max, buildColumn(cx, model, view, width, layouts).lines.length);
  return max;
}

function cardTitle(model: HtmlFormModel, override: string | undefined): string {
  const progress = model.progress();
  return `${override ?? "Ask"}${progress ? ` · ${progress}` : ""}`;
}

/** Paint the card and its hit map at `width` within `height` pane rows. */
export function renderAskCard(model: HtmlFormModel, options: AskCardOptions): AskCardPaint {
  const { width, height, env } = options;
  const theme = env.theme();
  const cx: PaintContext = {
    width,
    height,
    theme,
    paint: () => ({ rows: [] }),
    now: env.clock,
    focused: () => false,
    hovered: () => undefined,
    reduceMotion: env.reduceMotion(),
    spinnerInterval: env.spinnerInterval(),
    hyperlinks: false,
    textSizing: false,
    images: undefined,
  };
  if (width < 8) return { rows: [], hits: new Map() };
  if (model.hidden()) {
    const total = model.fields.length;
    const active = model.active();
    const question = active === "submit" ? model.question(0) : model.question(active);
    const row = hiddenAskRow(cx, cardTitle(model, options.title), `${flattenLine(question)}${total > 1 ? ` (+${total - 1} more)` : ""}`);
    return { rows: [row], hits: new Map([[0, { kind: "show" }]]) };
  }
  const inner = width - 4;
  const view = currentView(model);
  const layouts: TextareaLayouts = new Map();
  let column = buildColumn(cx, model, view, inner, layouts);
  // Pane-sized: the card never takes the host's 70% of the terminal.
  const limit = Math.max(1, height - 2);
  const body = Math.min(tallest(cx, model, inner, view), limit);
  let rows = body;
  const overflow = column.lines.length > rows;
  if (overflow) {
    column = buildColumn(cx, model, view, inner - 1, layouts);
    // Narrower, an answer can move under its label and the column get shorter: the card keeps its height.
    rows = Math.max(body, Math.min(tallest(cx, model, inner - 1, view), limit));
  }
  // Up/Down in a textarea step through the rows drawn here.
  model.wrapWidth = editorWrapWidth(overflow ? inner - 1 : inner);
  // The picker waits for the viewport height; a note's rows were already written in buildColumn.
  if (column.overlay && !view.note && view.dropdown !== undefined && typeof view.active === "number") {
    const at = column.overlay.at;
    const space = Math.max(3, rows - at);
    const active = view.active;
    const field = model.field(active);
    if (field.kind === "choice") {
      const picker = dropdownRows(theme, model, active, field, view, inner, space);
      const hits = new Map<number, AskHit>();
      picker.rows.forEach((row, i) => {
        column.lines[at + i] = row;
        // The picker covers body rows; its frame must not keep the body hit under it.
        column.hits.delete(at + i);
        if (i > 0 && i <= picker.visible)
          hits.set(i, { kind: "option", field: active, option: picker.start + i - 1 });
      });
      column.overlay.hits = hits;
    }
  }
  if (column.overlay?.hits) {
    const { at, hits: overlayHits } = column.overlay;
    for (const [i, hit] of overlayHits) column.hits.set(at + i, hit);
  }
  const maxOffset = Math.max(0, column.lines.length - rows);
  // Anchor the open group's top when it fits with the highlight; else the highlight on top
  // (a note under it: the note on the bottom), then scroll toward the neighbouring fields or group edges.
  let offset =
    column.focusEnd - column.groupStart <= rows
      ? column.groupStart
      : column.focusEnd - column.focusStart <= 1
        ? column.focusStart
        : column.focusEnd - rows;
  // The open box's caret row stays in view.
  if (column.caret !== undefined) offset = Math.min(Math.max(offset, column.caret - rows + 1), column.caret);
  offset = Math.max(0, Math.min(offset, maxOffset));
  let boundaryUp = column.groupStart;
  let boundaryDown = column.groupEnd;
  const active = view.active;
  if (typeof active === "number") {
    const group = model.layout.groups.find(g => g.fields.includes(active));
    const activeAt = group?.fields.indexOf(active) ?? -1;
    const previous = group?.fields.filter((index, at) => at < activeAt && model.reachable(index)).at(-1);
    const next = group?.fields.find((index, at) => at > activeAt && model.reachable(index));
    if (previous !== undefined) boundaryUp = column.fields.get(previous)?.end ?? boundaryUp;
    if (next !== undefined) boundaryDown = column.fields.get(next)?.start ?? boundaryDown;
  }
  model.painted = {
    active: view.active,
    row: view.row,
    above: Math.max(0, offset - boundaryUp),
    below: Math.max(0, Math.min(boundaryDown, column.lines.length) - (offset + rows)),
    upReveal: offset + rows - column.focusEnd,
    downReveal: column.focusStart - offset,
  };
  offset -= Math.max(-model.painted.below, Math.min(model.scroll(), model.painted.above));
  const content: string[] = [];
  const scrolls = column.lines.length > rows;
  const thumb = scrolls ? Math.max(1, Math.floor((rows * rows) / column.lines.length)) : 0;
  const thumbAt = scrolls ? Math.round((offset / Math.max(1, maxOffset)) * (rows - thumb)) : 0;
  for (let i = 0; i < rows; i++) {
    const line = column.lines[offset + i] ?? "";
    if (!scrolls) content.push(line);
    else {
      const bar = i >= thumbAt && i < thumbAt + thumb ? theme.fg("accent", "█") : theme.fg("muted", "│");
      content.push(`${padTo(truncate(line, inner - 1, ""), inner - 1)}${bar}`);
    }
  }
  const omissions = `${view.note?.omittedBefore ? "‹" : ""}${view.note?.omittedAfter ? "›" : ""}`;
  const head = cardTitle(model, options.title);
  const hits = new Map<number, AskHit>();
  for (const [line, hit] of column.hits) {
    const at = line - offset;
    if (at >= 0 && at < rows) hits.set(1 + at, hit);
  }
  return { rows: boxRows(theme, omissions ? `${omissions} ${head}` : head, content, width), hits };
}
