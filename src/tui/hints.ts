/**
 * Keybind hint descriptors: one spec paints its label and lays out clickable
 * rectangles in the same pass, so what is drawn and what a pointer hits cannot
 * drift. Single-key hints target the whole painted item; multi-key alternatives
 * target each key token and leave the shared description inert.
 */
import type { KeyEvent } from "@oh-my-pi/pi-tui";
import { visibleWidth, wrapTextWithAnsi } from "./text";

/** One painted key token and the key event its click dispatches. */
export interface HintKey {
  /** Glyph shown in the run, e.g. `C-r`, `↑`, `space`. */
  id: string;
  press: KeyEvent;
}

/** One painted hint: its key alternatives and description, plus whether it acts. */
export interface HintSpec {
  id: string;
  keys: readonly HintKey[];
  label: string;
  /** Join between multiple key glyphs; defaults to `/`, `""` for `↑↓` runs. */
  keySeparator?: string;
  /** Disabled hints paint but register no rectangle and dispatch nothing. */
  enabled: boolean;
}

/** One clickable span in laid-out coordinates: row index and 0-based cell columns. */
export interface HintRect {
  id: string;
  /** Omitted on a single-key hint, whose whole painted item is the target. */
  keyIndex?: number;
  line: number;
  start: number;
  end: number;
}

/** Build a hint key from its painted glyph and canonical key id, matching decodeInput's KeyEvent. */
export function hintKey(id: string, press: string): HintKey {
  const text =
    press === "space" ? " " : press.length === 1 && press >= " " && press <= "~" ? press : undefined;
  return {
    id,
    press: text === undefined ? { id: press, kind: "press", raw: "" } : { id: press, text, kind: "press", raw: "" },
  };
}

/** Enter hint key: a bare LF inserts a newline in a multiline field; an empty raw advances or submits. */
export function enterHintKey(newline: boolean): HintKey {
  return {
    id: "enter",
    press: newline ? { id: "enter", kind: "press", raw: "\n" } : { id: "enter", kind: "press", raw: "" },
  };
}

/** The exact painted copy for one hint. */
export function formatHint(spec: HintSpec): string {
  return `${spec.keys.map(k => k.id).join(spec.keySeparator ?? "/")} ${spec.label}`.trim();
}

/** Character spans of the key tokens inside one formatted hint. */
function keyTokenSpans(spec: HintSpec): Array<{ keyIndex: number; start: number; end: number }> {
  const separator = spec.keySeparator ?? "/";
  const spans: Array<{ keyIndex: number; start: number; end: number }> = [];
  let at = 0;
  for (let index = 0; index < spec.keys.length; index += 1) {
    const token = spec.keys[index]!.id;
    spans.push({ keyIndex: index, start: at, end: at + token.length });
    at += token.length;
    if (index < spec.keys.length - 1) at += separator.length;
  }
  return spans;
}

interface Target {
  id: string;
  keyIndex?: number;
  start: number;
  end: number;
}

function targetSpans(specs: readonly HintSpec[], texts: readonly string[], separatorLength: number): Target[] {
  const targets: Target[] = [];
  let cursor = 0;
  for (let index = 0; index < specs.length; index += 1) {
    const spec = specs[index]!;
    const text = texts[index]!;
    if (spec.enabled && spec.keys.length > 0) {
      if (spec.keys.length === 1) {
        targets.push({ id: spec.id, start: cursor, end: cursor + text.length });
      } else {
        for (const token of keyTokenSpans(spec)) {
          targets.push({
            id: spec.id,
            keyIndex: token.keyIndex,
            start: cursor + token.start,
            end: cursor + token.end,
          });
        }
      }
    }
    cursor += text.length;
    if (index < specs.length - 1) cursor += separatorLength;
  }
  return targets;
}

/**
 * Lay out hint specs to `width` cells.
 *
 * `fit` keeps the leading whole hints that fit and drops the tail, like the
 * footer; `wrap` wraps the joined run by words and records an item's span on
 * every line it occupies. `paint` wraps each hint's text; the separator is
 * passed through verbatim, so callers own its styling.
 */
export function layoutHints(
  specs: readonly HintSpec[],
  width: number,
  mode: "fit" | "wrap",
  separator: string,
  paint: (text: string) => string,
): { rows: string[]; rects: HintRect[] } {
  const cells = Math.max(1, Math.floor(width));
  const texts = specs.map(formatHint);
  const plainSep = separator.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
  if (mode === "fit") {
    const kept: Array<{ spec: HintSpec; text: string }> = [];
    let used = 0;
    for (let index = 0; index < specs.length; index += 1) {
      const text = texts[index]!;
      const join = kept.length === 0 ? 0 : visibleWidth(separator);
      if (used + join + visibleWidth(text) > cells) break;
      kept.push({ spec: specs[index]!, text });
      used += join + visibleWidth(text);
    }
    const rects: HintRect[] = [];
    let cursor = 0;
    for (let index = 0; index < kept.length; index += 1) {
      const { spec, text } = kept[index]!;
      if (spec.enabled && spec.keys.length > 0) {
        if (spec.keys.length === 1) {
          rects.push({ id: spec.id, line: 0, start: cursor, end: cursor + visibleWidth(text) });
        } else {
          for (const token of keyTokenSpans(spec)) {
            const start = visibleWidth(text.slice(0, token.start));
            const end = visibleWidth(text.slice(0, token.end));
            rects.push({ id: spec.id, keyIndex: token.keyIndex, line: 0, start: cursor + start, end: cursor + end });
          }
        }
      }
      cursor += visibleWidth(text) + (index < kept.length - 1 ? visibleWidth(separator) : 0);
    }
    return { rows: [kept.map(item => paint(item.text)).join(separator)], rects };
  }
  const joined = texts.join(plainSep);
  const plainRows = wrapTextWithAnsi(joined, cells);
  const styledJoined = specs.map((spec, index) => paint(texts[index]!)).join(separator);
  const rows = wrapTextWithAnsi(styledJoined, cells);
  const targets = targetSpans(specs, texts, plainSep.length);
  const rects: HintRect[] = [];
  let searchFrom = 0;
  for (let line = 0; line < plainRows.length; line += 1) {
    const row = plainRows[line]!;
    if (row === "") continue;
    const start = joined.indexOf(row, searchFrom);
    if (start < 0) continue;
    const end = start + row.length;
    searchFrom = end;
    for (const target of targets) {
      if (target.end <= start || target.start >= end) continue;
      const localStart = Math.max(target.start, start) - start;
      const localEnd = Math.min(target.end, end) - start;
      const colStart = visibleWidth(row.slice(0, localStart));
      const colEnd = visibleWidth(row.slice(0, localEnd));
      if (colEnd <= colStart) continue;
      rects.push({
        id: target.id,
        ...(target.keyIndex === undefined ? {} : { keyIndex: target.keyIndex }),
        line,
        start: colStart,
        end: colEnd,
      });
    }
  }
  return { rows, rects };
}

/** The hint under a laid-out cell, or undefined for blanks, separators and inert labels. */
export function hintAt(
  rects: readonly HintRect[],
  line: number,
  col: number,
): { specId: string; keyIndex: number } | undefined {
  for (const rect of rects) {
    if (rect.line === line && col >= rect.start && col < rect.end) {
      return { specId: rect.id, keyIndex: rect.keyIndex ?? 0 };
    }
  }
  return undefined;
}
