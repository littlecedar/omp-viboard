import { describe, expect, test } from "bun:test";
import { formatHint, hintAt, hintKey, layoutHints, type HintSpec } from "../src/tui/hints";

const spec = (id: string, keys: Array<[string, string]>, label: string, overrides: Partial<HintSpec> = {}): HintSpec => ({
  id,
  keys: keys.map(([glyph, press]) => hintKey(glyph, press)),
  label,
  enabled: true,
  ...overrides,
});

describe("hints", () => {
  test("hintKey mirrors decoded key events and formatHint keeps the painted copy", () => {
    expect(hintKey("c", "c").press).toEqual({ id: "c", text: "c", kind: "press", raw: "" });
    expect(hintKey("space", "space").press).toEqual({ id: "space", text: " ", kind: "press", raw: "" });
    expect(hintKey("C-r", "ctrl+r").press).toEqual({ id: "ctrl+r", kind: "press", raw: "" });
    expect(formatHint(spec("review", [["C-r", "ctrl+r"]], "review & close"))).toBe("C-r review & close");
    expect(formatHint(spec("move", [["↑", "up"], ["↓", "down"]], "move", { keySeparator: "" }))).toBe("↑↓ move");
    expect(formatHint(spec("select", [["↑", "up"], ["↓", "down"]], "select"))).toBe("↑/↓ select");
    expect(formatHint(spec("reorder", [["C+shift+↑", "ctrl+shift+up"], ["↓", "ctrl+shift+down"]], ""))).toBe(
      "C+shift+↑/↓",
    );
    expect(formatHint(spec("drag", [], "drag task", { enabled: false }))).toBe("drag task");
  });

  test("fit keeps whole leading hints and drops the tail without rects", () => {
    const specs = [
      spec("a", [["a", "a"]], "one"),
      spec("b", [["b", "b"]], "two"),
      spec("c", [["c", "c"]], "three"),
    ];
    const layout = layoutHints(specs, 17, "fit", " · ", text => text);
    expect(layout.rows).toEqual(["a one · b two"]);
    expect(layout.rects).toEqual([
      { id: "a", line: 0, start: 0, end: 5 },
      { id: "b", line: 0, start: 8, end: 13 },
    ]);
    expect(hintAt(layout.rects, 0, 0)).toEqual({ specId: "a", keyIndex: 0 });
    expect(hintAt(layout.rects, 0, 5)).toBeUndefined();
    expect(hintAt(layout.rects, 0, 6)).toBeUndefined();
    const narrow = layoutHints(specs, 10, "fit", " · ", text => text);
    expect(narrow.rows).toEqual(["a one"]);
    expect(narrow.rects).toEqual([{ id: "a", line: 0, start: 0, end: 5 }]);
  });

  test("multi-key alternatives register one rect per key token and leave the label inert", () => {
    const specs = [
      spec("move", [["↑", "up"], ["↓", "down"]], "move", { keySeparator: "" }),
      spec("select", [["↑", "up"], ["↓", "down"]], "select"),
    ];
    const arrows = layoutHints([specs[0]!], 20, "fit", " · ", text => text);
    expect(arrows.rows).toEqual(["↑↓ move"]);
    expect(arrows.rects).toEqual([
      { id: "move", keyIndex: 0, line: 0, start: 0, end: 1 },
      { id: "move", keyIndex: 1, line: 0, start: 1, end: 2 },
    ]);
    expect(hintAt(arrows.rects, 0, 1)).toEqual({ specId: "move", keyIndex: 1 });
    expect(hintAt(arrows.rects, 0, 3)).toBeUndefined();
    const select = layoutHints([specs[1]!], 20, "fit", " · ", text => text);
    expect(select.rows).toEqual(["↑/↓ select"]);
    expect(select.rects).toEqual([
      { id: "select", keyIndex: 0, line: 0, start: 0, end: 1 },
      { id: "select", keyIndex: 1, line: 0, start: 2, end: 3 },
    ]);
    expect(hintAt(select.rects, 0, 1)).toBeUndefined();
    expect(hintAt(select.rects, 0, 2)).toEqual({ specId: "select", keyIndex: 1 });
  });

  test("single-key hints target the whole item and keys: [] never becomes a target", () => {
    const specs = [
      spec("review", [["C-r", "ctrl+r"]], "review & close"),
      spec("drag", [], "drag task", { enabled: false }),
    ];
    const layout = layoutHints(specs, 60, "fit", " · ", text => text);
    expect(layout.rows).toEqual(["C-r review & close · drag task"]);
    expect(layout.rects).toEqual([{ id: "review", line: 0, start: 0, end: 18 }]);
    expect(hintAt(layout.rects, 0, 18)).toBeUndefined();
    expect(hintAt(layout.rects, 0, 22)).toBeUndefined();
  });

  test("disabled hints paint but register no rectangles", () => {
    const specs = [
      spec("done", [["space", "space"]], "done", { enabled: false }),
      spec("start", [["s", "s"]], "start"),
    ];
    const layout = layoutHints(specs, 40, "wrap", " · ", text => text);
    expect(layout.rows).toEqual(["space done · s start"]);
    expect(layout.rects).toEqual([{ id: "start", line: 0, start: 13, end: 20 }]);
    expect(hintAt(layout.rects, 0, 2)).toBeUndefined();
  });

  test("wrap records spans on wrapped lines and keeps separators inert", () => {
    const specs = [
      spec("view", [["l", "l"]], "ledger"),
      spec("messages", [["c", "c"]], "messages"),
      spec("move", [["↑", "up"], ["↓", "down"]], "move", { keySeparator: "" }),
      spec("done", [["space", "space"]], "done"),
    ];
    const layout = layoutHints(specs, 20, "wrap", " · ", text => text);
    expect(layout.rows).toEqual(["l ledger · c", "messages · ↑↓ move ·", "space done"]);
    // A token wrapped onto a second line still hits; separator and blank cells do not.
    expect(hintAt(layout.rects, 1, 0)).toEqual({ specId: "messages", keyIndex: 0 });
    expect(hintAt(layout.rects, 1, 11)).toEqual({ specId: "move", keyIndex: 0 });
    expect(hintAt(layout.rects, 1, 12)).toEqual({ specId: "move", keyIndex: 1 });
    expect(hintAt(layout.rects, 1, 9)).toBeUndefined();
    expect(hintAt(layout.rects, 2, 0)).toEqual({ specId: "done", keyIndex: 0 });
    expect(hintAt(layout.rects, 2, 9)).toEqual({ specId: "done", keyIndex: 0 });
    expect(hintAt(layout.rects, 2, 10)).toBeUndefined();
    expect(hintAt(layout.rects, 0, 99)).toBeUndefined();
  });
});
