/**
 * The ask card: the host seam ViBoard builds on, the row-equality oracle
 * against the host's own card, the painter's hit map, and the host's key
 * grammar as the board drives it.
 */
import { describe, expect, test } from "bun:test";
import type { KeyEvent, UiNode } from "@oh-my-pi/pi-tui";
import { renderBlock } from "@oh-my-pi/pi-tui/term/render";
import { staticEnvironment } from "@oh-my-pi/pi-tui/term/paint";
import { loadThemeSync } from "@oh-my-pi/pi-tui/theme/loader";
import { parseHtmlForm, type HtmlForm } from "@oh-my-pi/pi-coding-agent/tools/html-form/parse";
import {
  CANCEL_ENTRY,
  HtmlFormDialog,
  HtmlFormModel,
  isDropdown,
  OTHER_ROW,
} from "@oh-my-pi/pi-coding-agent/ui/forms/html-form/index";
import { formLayout, isFoldCaption } from "@oh-my-pi/pi-coding-agent/ui/forms/html-form/layout";
import {
  blockLines,
  hiddenAskRow,
  htmlFormKeyHints,
  noteEditHint,
  styled,
} from "@oh-my-pi/pi-coding-agent/ui/styles/forms/html-form";
import { boxRows } from "@oh-my-pi/pi-coding-agent/ui/styles/panels/common";
import { pillChipsLine } from "@oh-my-pi/pi-coding-agent/ui/styles/panels/ask-dialog";
import { renderAskCard } from "../src/tui/ask-card";

const env = staticEnvironment(loadThemeSync("dark"));

function key(id: string, text?: string): KeyEvent {
  return { id, kind: "press", raw: id, ...(text === undefined ? {} : { text }) };
}

function plain(rows: readonly string[]): string[] {
  return rows.map(row => row.replace(/\x1b\[[0-9;]*m/g, ""));
}

function make(form: HtmlForm, callbacks: Partial<ConstructorParameters<typeof HtmlFormModel>[1]> = {}): HtmlFormModel {
  return new HtmlFormModel(form, { onSubmit: () => {}, onCancel: () => {}, ...callbacks });
}

/** The host's own card, painted through the terminal renderer with the same pane height. */
function hostRows(form: HtmlForm, width: number, height: number): readonly string[] {
  const model = make(form, {});
  // HtmlFormDialog returns the JSX node tree the controller mounts; renderBlock takes it directly.
  const node = HtmlFormDialog({ model, terminalRows: () => Math.ceil(height / 0.7) + 1 }) as unknown as UiNode;
  return renderBlock(node, width, { env, height }).rows;
}

function cardRows(form: HtmlForm, width: number, height: number): readonly string[] {
  return renderAskCard(make(form, {}), { width, height, env }).rows;
}

const RADIO = parseHtmlForm(
  [
    "<form><fieldset><legend>Deployment</legend>",
    "<p>Which database?</p>",
    '<label><input type="radio" name="db" value="sqlite"> SQLite</label>',
    '<label><input type="radio" name="db" value="postgres"> Postgres</label>',
    "</fieldset></form>",
  ].join(""),
);

const CHECKBOX = parseHtmlForm(
  [
    "<form><p>Which extras?</p>",
    '<label><input type="checkbox" name="extras" value="logs"> Logs</label>',
    '<label><input type="checkbox" name="extras" value="metrics"> Metrics</label>',
    "</form>",
  ].join(""),
);

const SELECT = parseHtmlForm(
  [
    "<form>",
    '<label>Pick <select name="choice"><option value="alpha">alpha</option>',
    '<option value="beta" selected>beta</option><option value="gamma">gamma</option></select></label>',
    '<label>Notes <input type="text" name="notes"></label>',
    "</form>",
  ].join(""),
);

const TEXT = parseHtmlForm(
  ["<form><p>Your answer</p>", '<label>Notes <input type="text" name="notes"></label>', "</form>"].join(""),
);

const REQUIRED = parseHtmlForm('<form><label>Name <input type="text" name="name" required></label></form>');

const TEXTAREA = parseHtmlForm(
  ["<form>", '<label>Body <textarea name="body">line one\nline two</textarea></label>', "</form>"].join(""),
);

const TALL = parseHtmlForm(
  ["<form>"]
    .concat(Array.from({ length: 10 }, (_, at) => `<label>Field ${at + 1} <input type="text" name="f${at + 1}"></label>`))
    .concat("</form>")
    .join(""),
);

const TWO_GROUPS = parseHtmlForm(
  [
    '<form><fieldset><legend>First</legend><label><input type="radio" name="a" value="one"> One</label></fieldset>',
    '<fieldset><legend>Second</legend><label><input type="radio" name="b" value="two"> Two</label></fieldset>',
    "</form>",
  ].join(""),
);

describe("host ask-card seam", () => {
  test("the model, layout, and style helpers are public", () => {
    expect(typeof HtmlFormModel).toBe("function");
    expect(typeof isDropdown).toBe("function");
    expect(OTHER_ROW).toBe(-1);
    expect(CANCEL_ENTRY.id).toBe("cancel");
    for (const fn of [formLayout, isFoldCaption, blockLines, hiddenAskRow, htmlFormKeyHints, noteEditHint, styled, boxRows, pillChipsLine]) {
      expect(typeof fn).toBe("function");
    }
  });
});

describe("ask card rows", () => {
  const forms: Array<[string, HtmlForm]> = [
    ["radio", RADIO],
    ["checkbox", CHECKBOX],
    ["select", SELECT],
    ["text", TEXT],
    ["required", REQUIRED],
    ["textarea", TEXTAREA],
    ["tall folds", TALL],
  ];
  for (const [name, form] of forms) {
    for (const width of [40, 60, 90]) {
      for (const height of [8, 16, 30]) {
        test(`${name} matches the host card at ${width}x${height}`, () => {
          expect(cardRows(form, width, height)).toEqual(hostRows(form, width, height));
        });
      }
    }
  }

  test("a card taller than its height clips and re-anchors exactly like the host", () => {
    const width = 60;
    const height = 16;
    const host = make(TALL);
    const ours = make(TALL);
    const paintHost = (): readonly string[] =>
      renderBlock(
        HtmlFormDialog({ model: host, terminalRows: () => Math.ceil(height / 0.7) + 1 }) as unknown as UiNode,
        width,
        { env, height },
      ).rows;
    const paintOurs = (): readonly string[] => renderAskCard(ours, { width, height, env }).rows;
    // The host clips the column to the pane height: the bottom folds and Submit are off-screen,
    // and there is no scroll room around the open field (the scroll bar is the only cue).
    const first = plain(paintHost());
    expect(first.length).toBe(height);
    expect(host.painted?.above).toBe(0);
    expect(host.painted?.below).toBe(0);
    expect(first.join("\n")).toContain("❯ Field 1");
    expect(first.join("\n")).not.toContain("Field 10");
    expect(first.join("\n")).not.toContain("Submit");
    // Keys re-anchor the card on the open field/group; both painters follow the same viewport.
    for (const id of ["down", "down", "down", "pageDown", "pageDown", "up"]) {
      host.key(key(id));
      ours.key(key(id));
      expect(plain(paintOurs())).toEqual(plain(paintHost()));
      expect(ours.painted).toEqual(host.painted);
    }
  });

  test("a picker's frame rows carry no hit; only its option rows do", () => {
    const model = make(SELECT);
    model.key(key("space"));
    const paint = renderAskCard(model, { width: 60, height: 20, env });
    const rows = plain(paint.rows);
    const value = rows.findIndex(row => row.includes("‹ beta ›"));
    expect(value).toBeGreaterThan(0);
    expect(paint.hits.get(value)).toMatchObject({ kind: "select", field: 0 });
    // The picker draws over the rows under the value row: top edge, options, bottom edge.
    expect(rows[value + 1]).toContain("╭");
    expect(paint.hits.get(value + 1)).toBeUndefined();
    expect(paint.hits.get(value + 2)).toMatchObject({ kind: "option", field: 0, option: 0 });
    expect(rows[value + 5]).toContain("╰");
    expect(paint.hits.get(value + 5)).toBeUndefined();
  });

  test("Submit wears the host's focus cue when the highlight reaches it", () => {
    const width = 60;
    const height = 16;
    const host = make(REQUIRED);
    const ours = make(REQUIRED);
    const paintHost = (): readonly string[] =>
      renderBlock(
        HtmlFormDialog({ model: host, terminalRows: () => Math.ceil(height / 0.7) + 1 }) as unknown as UiNode,
        width,
        { env, height },
      ).rows;
    const paintOurs = (): readonly string[] => renderAskCard(ours, { width, height, env }).rows;
    host.next();
    ours.next();
    expect(plain(paintHost()).join("\n")).toContain("❯ Submit");
    expect(paintOurs()).toEqual(paintHost());
    // Unfocused, the host drops the cue; so does the card.
    host.focused.set(false);
    ours.focused.set(false);
    expect(plain(paintHost()).join("\n")).toContain("  Submit");
    expect(paintOurs()).toEqual(paintHost());
  });

  test("the title, glyphs, folds, Submit, and flagged count are the host card's", () => {
    const rows = plain(cardRows(REQUIRED, 60, 16));
    expect(rows[0]).toContain("Ask");
    expect(rows.join("\n")).toContain("❯");
    expect(rows.join("\n")).toContain("Submit");
    expect(rows.join("\n")).toContain(" *");
    const folded = plain(cardRows(TALL, 60, 16)).join("\n");
    expect(folded).toContain("○ Field 2");
    const radio = plain(cardRows(RADIO, 60, 16)).join("\n");
    expect(radio).toContain("❯ ○ SQLite");
    expect(radio).toContain("○ Postgres");
    expect(radio).toContain("Other: type your own");
    // Two named fields, one answer.
    const select = plain(cardRows(SELECT, 60, 16)).join("\n");
    expect(select).toContain("Ask · 1 of 2 answered");
    expect(select).toContain("‹ beta ›  2/3");
  });

  test("a required answer flags only after the highlight moves past it", () => {
    const model = make(REQUIRED);
    expect(plain(renderAskCard(model, { width: 60, height: 16, env }).rows).join("\n")).not.toContain("flagged");
    model.next();
    expect(plain(renderAskCard(model, { width: 60, height: 16, env }).rows).join("\n")).toContain("1 flagged");
  });

  test("the hidden card is one row", () => {
    const model = make(RADIO);
    model.hidden.set(true);
    const paint = renderAskCard(model, { width: 60, height: 16, env });
    expect(paint.rows).toHaveLength(1);
    expect(plain(paint.rows)[0]).toContain("Ask hidden:");
    expect(plain(paint.rows)[0]).toContain("show");
  });
});

describe("ask card hits", () => {
  function painted(form: HtmlForm, width = 60, height = 20) {
    const model = make(form);
    return { model, paint: renderAskCard(model, { width, height, env }) };
  }
  function rowWith(rows: readonly string[], needle: string): number {
    const at = plain(rows).findIndex(row => row.includes(needle));
    expect(at).toBeGreaterThanOrEqual(0);
    return at;
  }

  test("options, Other, and Submit map to their rows", () => {
    const { paint } = painted(RADIO);
    expect(paint.hits.get(rowWith(paint.rows, "SQLite"))).toEqual({ kind: "option", field: 0, option: 0 });
    expect(paint.hits.get(rowWith(paint.rows, "Postgres"))).toEqual({ kind: "option", field: 0, option: 1 });
    expect(paint.hits.get(rowWith(paint.rows, "Other:"))).toEqual({ kind: "other", field: 0 });
    expect(paint.hits.get(rowWith(paint.rows, "Submit"))).toEqual({ kind: "submit" });
  });

  test("folded fields map to their fold rows", () => {
    const { paint } = painted(SELECT);
    expect(paint.hits.get(rowWith(paint.rows, "Notes"))).toEqual({ kind: "fold", field: 1 });
  });

  test("the open text field maps its label and editor rows", () => {
    const { paint } = painted(TEXT);
    const label = rowWith(paint.rows, "Notes");
    expect(paint.hits.get(label)).toEqual({ kind: "text", field: 0 });
    expect(paint.hits.get(label + 1)).toEqual({ kind: "text", field: 0 });
  });

  test("a select value row opens its picker and picker rows pick options", () => {
    const model = make(SELECT);
    const select = renderAskCard(model, { width: 60, height: 20, env });
    expect(select.hits.get(rowWith(select.rows, "‹ beta ›"))).toEqual({ kind: "select", field: 0 });
    model.key(key("space"));
    const open = renderAskCard(model, { width: 60, height: 20, env });
    const rows = plain(open.rows);
    const top = rows.findIndex(row => row.includes("╭──"));
    expect(top).toBeGreaterThan(0);
    expect(open.hits.get(top)).toBeUndefined();
    expect(open.hits.get(rowWith(open.rows, "alpha"))).toEqual({ kind: "option", field: 0, option: 0 });
    expect(open.hits.get(rowWith(open.rows, "gamma"))).toEqual({ kind: "option", field: 0, option: 2 });
  });

  test("a note's label and editor rows map to the note", () => {
    const model = make(RADIO);
    model.open(0);
    model.startNote(0);
    const paint = renderAskCard(model, { width: 60, height: 20, env });
    expect(paint.hits.get(rowWith(paint.rows, "Note for SQLite"))).toEqual({ kind: "note", field: 0, option: 0 });
  });

  test("the hidden card row shows it", () => {
    const model = make(RADIO);
    model.hidden.set(true);
    const paint = renderAskCard(model, { width: 60, height: 20, env });
    expect(paint.hits.get(0)).toEqual({ kind: "show" });
  });

  test("hits stay inside the drawn card when the body scrolls", () => {
    const { paint } = painted(TALL, 60, 10);
    for (const row of paint.hits.keys()) {
      expect(row).toBeGreaterThan(0);
      expect(row).toBeLessThan(paint.rows.length - 1);
    }
  });
});

describe("ask card keys", () => {
  test("space toggles the highlighted option, down moves the highlight", () => {
    const model = make(RADIO);
    expect(model.row()).toBe(0);
    expect(model.key(key("space"))).toBe(true);
    expect([...model.answer(0).checked]).toEqual([0]);
    model.key(key("down"));
    expect(model.row()).toBe(1);
    model.key(key("space"));
    expect([...model.answer(0).checked]).toEqual([1]);
  });

  test("tab and shift+tab move between questions, enter advances", () => {
    const model = make(SELECT);
    expect(model.active()).toBe(0);
    model.key(key("tab"));
    expect(model.active()).toBe(1);
    model.key(key("shift+tab"));
    expect(model.active()).toBe(0);
    model.key(key("enter"));
    expect(model.active()).toBe(1);
  });

  test("left and right jump between question groups", () => {
    const model = make(TWO_GROUPS);
    expect(model.active()).toBe(0);
    model.key(key("right"));
    expect(model.active()).toBe(1);
    model.key(key("left"));
    expect(model.active()).toBe(0);
  });

  test("n opens a note and notes() reports it for a chosen option", () => {
    const model = make(RADIO);
    model.key(key("space"));
    expect(model.key(key("n"))).toBe(true);
    expect(model.note()?.option).toBe(0);
    for (const char of "why") model.key(key(char, char));
    model.key(key("enter"));
    expect(model.note()).toBeUndefined();
    expect(model.notes()).toHaveLength(1);
    expect(model.notes()[0]).toMatchObject({ name: "db", option: "SQLite", value: "sqlite", text: "why" });
  });

  test("escape releases the keys and cancels nothing on the model", () => {
    let cancelled = 0;
    let released = 0;
    const model = make(RADIO, { onCancel: () => cancelled++, releaseKeys: () => released++ });
    expect(model.key(key("escape"))).toBe(true);
    expect(cancelled).toBe(0);
    expect(released).toBe(1);
  });
});
