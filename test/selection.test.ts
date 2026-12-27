import { describe, expect, test } from "bun:test";
import { styleTranscriptCells, transcriptLine } from "@oh-my-pi/pi-tui/term/transcript-cells";
import {
  begin,
  extend,
  inverseRow,
  ranges,
  resolve,
  text,
  visibleText,
  type SelectionSource,
} from "../src/tui/selection";

function makeSource(lines: readonly string[], offset = 0, height = lines.length, width = 40): SelectionSource {
  return { lines, offset, height, width };
}

describe("pane selection", () => {
  test("slices an ASCII single-line selection by cells", () => {
    const source = makeSource(["hello world"]);
    const selection = extend(begin("conversation", source, 0, 2), source, 0, 5);

    expect(text(selection, source)).toBe("llo");
    expect(ranges(selection, source)).toEqual([{ row: 0, start: 2, end: 5 }]);
  });

  test("keeps wide glyphs whole at cell boundaries", () => {
    const source = makeSource(["a中b"], 0, 1, 4);
    const select = (from: number, to: number) => extend(begin("conversation", source, 0, from), source, 0, to);

    expect(text(select(1, 3), source)).toBe("中");
    expect(text(select(2, 3), source)).toBe("中");
    expect(text(select(0, 3), source)).toBe("a中");
  });

  test("joins lines and preserves interior blank lines while trimming each line", () => {
    const source = makeSource(["one two  ", "three   ", "", "four"], 0, 4, 20);
    const selection = extend(begin("conversation", source, 0, 4), source, 3, 2);

    expect(text(selection, source)).toBe("two\nthree\n\nfo");
  });

  test("handles collapsed selections and trims visible outer whitespace", () => {
    const source = makeSource(["  ", "one  ", "", "two\t", "  "], 0, 5, 20);
    const collapsed = begin("threads", source, 1, 3);

    expect(text(collapsed, source)).toBe("");
    expect(ranges(collapsed, source)).toEqual([]);
    expect(text(extend(collapsed, source, 1, 5), source)).toBe("");
    expect(text(extend(begin("threads", source, 1, 0), source, 1, 5), source)).toBe("one");
    expect(visibleText(source)).toBe("one\n\ntwo");
  });

  test("rejects anchor and focus drift after a row rewrite", () => {
    const original = makeSource(["hello world", "second line"]);
    const anchorSelection = extend(begin("conversation", original, 0, 2), original, 0, 5);
    const changedAnchor = makeSource(["rewritten world", "second line"]);

    expect(resolve(anchorSelection, changedAnchor)).toBeUndefined();
    expect(text(anchorSelection, changedAnchor)).toBe("");
    expect(ranges(anchorSelection, changedAnchor)).toEqual([]);

    const focusSelection = extend(begin("conversation", original, 0, 0), original, 1, 4);
    const changedFocus = makeSource(["hello world", "rewritten"]);
    expect(resolve(focusSelection, changedFocus)).toBeUndefined();
    expect(text(focusSelection, changedFocus)).toBe("");
    expect(ranges(focusSelection, changedFocus)).toEqual([]);
  });

  test("keeps absolute anchors when the visible offset changes", () => {
    const lines = ["l0", "l1", "l2", "l3", "l4"];
    const all = makeSource(lines, 0, lines.length, 4);
    const selection = extend(begin("stream", all, 1, 0), all, 3, 1);
    const scrolled = makeSource(lines, 2, 2, 4);

    expect(ranges(selection, scrolled)).toEqual([
      { row: 0, start: 0, end: 4 },
      { row: 1, start: 0, end: 1 },
    ]);
    expect(text(selection, scrolled)).toBe("l1\nl2\nl");

    const top = makeSource(lines, 0, 4, 4);
    expect(ranges(selection, top)).toEqual([
      { row: 1, start: 0, end: 4 },
      { row: 2, start: 0, end: 4 },
      { row: 3, start: 0, end: 1 },
    ]);
  });

  test("clamps placement to the visible lines and cell width", () => {
    const source = makeSource(["zero", "one", "two", "three"], 1, 2, 5);
    const selection = begin("stream", source, 99, 99);

    expect(selection.anchor).toEqual({ line: 2, col: 5, text: "two" });
    expect(extend(selection, source, -99, -99).focus).toEqual({ line: 1, col: 0, text: "one" });
    expect(extend(selection, source, 1.9, 3.8).focus).toEqual({ line: 1, col: 3, text: "one" });
  });

  test("inverts selected cells and restores the prior SGR", () => {
    const row = "\x1b[32mhello\x1b[0m";
    const inverted = inverseRow(row, 1, 4);

    expect(inverted).toBe("\x1b[32mh\x1b[7mell\x1b[27m\x1b[32mo\x1b[0m");
    expect(transcriptLine(inverted).text).toBe("hello");
  });

  test("pins the host transcript cell exports and wide-glyph cell map", () => {
    expect(typeof transcriptLine).toBe("function");
    expect(typeof styleTranscriptCells).toBe("function");
    expect(transcriptLine("a中b").cells.map((cell) => ({ col: cell.col, width: cell.width }))).toEqual([
      { col: 0, width: 1 },
      { col: 1, width: 2 },
      { col: 3, width: 1 },
    ]);
  });
});
