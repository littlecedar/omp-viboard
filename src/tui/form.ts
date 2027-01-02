/**
 * The board's HTML form: the host's parsed form AST drawn as rows in the Input
 * pane, with a row cursor, per-field editors and a submit row. The host's
 * dialog model is not exported, so the board drives the AST itself.
 */
import type { KeyEvent, PasteEvent, UiNode } from "@oh-my-pi/pi-tui";
import type { PaintEnvironment } from "@oh-my-pi/pi-tui/term/paint";
import { type ColorDepth, FG_DEFAULT, fgSgr } from "@oh-my-pi/pi-tui/theme/color";
import { padTo, spaces } from "@oh-my-pi/pi-tui/text/width";
import {
  choiceValue,
  defaultFormData,
  fieldQuestions,
  type HtmlFormData,
  textValue,
} from "@oh-my-pi/pi-coding-agent/tools/html-form/data";
import {
  type ChoiceField,
  type FormField,
  type HtmlForm,
  spansText,
} from "@oh-my-pi/pi-coding-agent/tools/html-form/parse";
import { Ellipsis, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "./text";
import { enterHintKey, hintKey, layoutHints, type HintRect, type HintSpec } from "./hints";
import { EditorModel } from "./editor";
import { hexToOklch, hueDistance, oklchToHex } from "@oh-my-pi/pi-utils";
import { blendHex, parseHex, type BoardTheme, type Rgb, themeHex } from "./theme";
import { neutralGray, type SessionAccentStops } from "./accent";

/** Faint blocks start this far off the ramp's quiet end, toward the shine. */
const DIM_SHINE = 0.3;
/** A faint start may climb this far before it stops reading as faint. */
const DIM_SHINE_MAX = 0.5;
/** Channel gap below which a faint start would sink into the block rule. */
const QUESTION_MIN_GAP = 24;
/**
 * Complementary hue offsets, scanned in order before the frame hue itself is kept.
 * The complement of a warm frame is warm too, so the cool half of the arc goes first.
 */
const COMPLEMENT_OFFSETS = [-120, -135, -150, -165, 180, 165, 150, 135, 120];
/** The chrome hue must stay this far from the theme accent's hue (gold must never return). */
const ACCENT_HUE_GAP = 45;
/** ...and this far from the theme's label hue. */
const LABEL_HUE_GAP = 30;
/** Chrome, not a highlighter: the chrome keeps three quarters of the frame accent's chroma. */
const CHROME_CHROMA_SCALE = 0.75;
/** A ceiling for bright frame accents whose chroma would still glare at three quarters. */
const CHROME_CHROMA_MAX = 0.16;
/** Chrome stays inside this lightness band so it never outshines the frame accent. */
const CHROME_LIGHTNESS = { min: 0.55, max: 0.85 };
/** 33% of the wheel: the operator's marker rotation, spun off the chrome hue. */
const MARKER_HUE_ROTATION = 0.33;
/** Question titles: the accent hue at this share of its chroma, one band below body. */
const QUESTION_CHROMA = 0.3;
/** How far below body the question title sits, so its cast never outshines body text. */
const QUESTION_BAND = 0.12;
/** Body text: near-neutral, one tenth of the frame accent's chroma at high lightness. */
const BODY_TEXT = { lightness: 0.92, chroma: 0.1 };
/** Secondary text (placeholders, disabled labels, hints) sits one step darker than body text. */
const SECONDARY_TEXT = { lightness: 0.78, chroma: 0.06 };
/** A light theme inverts the band: dark ink with the same faint frame cast. */
const LIGHT_BODY_TEXT = { lightness: 0.35, chroma: 0.1 };
const LIGHT_SECONDARY_TEXT = { lightness: 0.5, chroma: 0.06 };

function channelGap(a: Rgb, b: Rgb): number {
  return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
}

/** The chrome hue spun 33% of the wheel; undefined when the hex will not convert. */
function markerHex(chrome: string | undefined): string | undefined {
  if (chrome === undefined) return undefined;
  try {
    const lch = hexToOklch(chrome);
    if (![lch.l, lch.c, lch.h].every(Number.isFinite)) return undefined;
    return oklchToHex({ l: lch.l, c: lch.c, h: (lch.h + MARKER_HUE_ROTATION * 360) % 360 });
  } catch {
    return undefined;
  }
}

/** A faint block's shine end, lifted toward `shine` until it clears the block rule. */
function dimShine(shine: string, quiet: string, rule: string | undefined): string | undefined {
  const ruleRgb = rule === undefined ? undefined : parseHex(rule);
  for (let start = DIM_SHINE; start <= DIM_SHINE_MAX; start += 0.05) {
    const hex = blendHex(quiet, shine, start);
    const rgb = hex === undefined ? undefined : parseHex(hex);
    if (hex === undefined || rgb === undefined) return undefined;
    if (ruleRgb === undefined || channelGap(rgb, ruleRgb) >= QUESTION_MIN_GAP) return hex;
  }
  return undefined;
}

export interface FormTextPalette {
  body: string;
  secondary: string;
  question: string;
}

/** The form's text palette off a frame ramp: body, one step darker, and body one band below with the accent's cast. */
export function formTextPalette(stops: SessionAccentStops | undefined): FormTextPalette | undefined {
  if (stops === undefined) return undefined;
  try {
    const lch = hexToOklch(stops.accent);
    if (![lch.l, lch.c, lch.h].every(Number.isFinite)) return undefined;
    const mix = (l: number, share: number): string => oklchToHex({ l, c: lch.c * share, h: lch.h });
    const [bodyBand, secondaryBand] = stops.dark
      ? [BODY_TEXT, SECONDARY_TEXT]
      : [LIGHT_BODY_TEXT, LIGHT_SECONDARY_TEXT];
    const body = mix(bodyBand.lightness, bodyBand.chroma);
    // The question title keeps the accent's own hue, one band below body, pairing with the chrome's complement.
    const question = mix(bodyBand.lightness - QUESTION_BAND, QUESTION_CHROMA);
    return { body, secondary: mix(secondaryBand.lightness, secondaryBand.chroma), question };
  } catch {
    return undefined;
  }
}

/** A run painted cell by cell from `from` to `to`; `at` places a cell on the ramp. */
function rampPaint(
  text: string,
  from: string,
  to: string,
  depth: ColorDepth,
  at?: (offset: number) => number,
): string | undefined {
  const cells = visibleWidth(text);
  if (cells === 0) return "";
  const out: string[] = [];
  let offset = 0;
  for (const char of text) {
    const t = at === undefined ? (cells <= 1 ? 0 : offset / (cells - 1)) : at(offset);
    const hex = blendHex(from, to, t);
    if (hex === undefined) return undefined;
    out.push(`${fgSgr(hex, depth)}${char}${FG_DEFAULT}`);
    offset += visibleWidth(char);
  }
  return out.join("");
}

/**
 * `content` wrapped beside `prefix`: the first row starts with `prefix`, the
 * others with `continuation` (default: blank cells as wide as `prefix`).
 *
 * Vendored from `@oh-my-pi/pi-tui/src/text/width.ts` (19.4.1): 19.4.2 dropped
 * the export from the package and from the bundled surface the running host
 * serves, so importing it fails at load. Re-check it on every host refresh
 * (`bun run refresh-host`).
 */
function wrapBeside(prefix: string, content: string, width: number, continuation?: string): string[] {
  const prefixWidth = visibleWidth(prefix);
  const next = continuation ?? spaces(prefixWidth);
  const rows = wrapTextWithAnsi(content, Math.max(1, width - Math.max(prefixWidth, visibleWidth(next))));
  if (rows.length === 0) return [prefix];
  return rows.map((row, index) => `${index === 0 ? prefix : next}${row}`);
}

/** One named field's operator input; safe to keep after the form it came from is disposed. */
export interface FormAnswers {
  kind: "choice" | "text";
  /** Checked option values: a rebuilt form matches them by value, not by index. */
  values: readonly string[];
  /** The free-text Other answer. */
  other: string;
  /** A text field's text. */
  text?: string;
}

/** What Ctrl-D or a top-edge discuss click hands to the board for one active field. */
export interface AskInfo {
  field: string;
  label: string;
  /** The typed editor text, or the Other text for a choice group; closed-set choices start empty. */
  text: string;
  /** Whether the operator entered non-whitespace text in this field (picks alone do not count). */
  entered: boolean;
}

/** One direct child QUESTION thread's effect on a parent form field. */
export interface FormQuestionLink {
  id: string;
  field: string;
  label: string;
  /** The exact lock placeholder painted while this QUESTION is open. */
  placeholder: string;
  /** A closed QUESTION's accepted answer, clipped to the backfill cap; absent until an answer closes it. */
  answer: string | undefined;
  clipped: boolean;
  status: "open" | "closed";
}

export interface BoardFormOptions {
  onSubmit: (data: HtmlFormData) => void;
  onCancel: () => void;
  /** Called after any edit in a field editor, so the board repaints what the form now shows. */
  onChange?: () => void;
  /** A discuss button click or Ctrl-D opens this field as a QUESTION thread. */
  onAsk?: (info: AskInfo) => void;
  /** A click on an open link's placeholder reveals that QUESTION thread. */
  onOpenQuestion?: (questionId: string) => void;
  /** Submit was pressed while these linked QUESTION threads are still open. */
  onBlockedSubmit?: (openIds: readonly string[]) => void;
  /** Whether fields offer the discuss button and Ctrl-D (default true); close requests omit it. */
  showAsk?: boolean;
  theme: BoardTheme;
  /** The frame's session accent ramp for this render; undefined keeps the flat tokens. */
  accent?: () => SessionAccentStops | undefined;
  /** Heading word: `Form` for an ask form, `Plan review` for a plan decision. */
  title?: string;
  /**
   * Whether a choice group offers the automatic free-text `Other` row (default true). Plan-authored
   * forms pass false: their decisions are a closed set, so a typed answer could never be read.
   */
  otherRow?: boolean;
  /** Answers a rebuilt form keeps, by field name; a mismatched kind is dropped. */
  answers?: Readonly<Record<string, FormAnswers>>;
}

/** One clickable row: the field and option it belongs to, or the submit row. */
export interface FormRowHit {
  row: number;
  col: number;
  width: number;
  field: number;
  option?: number;
  submit?: true;
  /** A top-edge discuss button or a locked placeholder row consumes the click as an action. */
  action?: "ask" | "open-question";
  /** The linked QUESTION thread a placeholder row belongs to. */
  questionId?: string;
}

/** A click on the painted hint line: the board dispatches it through its key path. */
export interface FormHintHit {
  row: number;
  col: number;
  width: number;
  hint: { specId: string; keyIndex: number };
}

export type FormHit = FormRowHit | FormHintHit;

interface FieldState {
  checked: Set<number>;
  /** The automatic free-text Other answer. */
  other: EditorModel;
  /** A text field's value. */
  text?: EditorModel;
}

/** A drawn row; interactive rows name the field and option the cursor and pointer act on. */
interface Row {
  text: string;
  field?: number;
  option?: number;
  /** The Submit row: a click submits, it never selects a field. */
  submit?: true;
  /** The Submit row is disabled while linked QUESTION threads stay open. */
  disabled?: true;
  /** The active editor's caret row: the one the pane scrolls to keep visible. */
  caret?: boolean;
  /** A locked field's placeholder row opens its QUESTION thread on click. */
  action?: "open-question";
  questionId?: string;
  /** The top-edge discuss button's body-local span on this row. */
  ask?: { start: number; width: number };
  /** Hint targets laid out on this row, in body-local cells. */
  hints?: HintRect[];
}

/** The box glyphs the form's field blocks draw with. */
interface BoxGlyphs {
  topLeft: string;
  topRight: string;
  bottomLeft: string;
  bottomRight: string;
  horizontal: string;
  vertical: string;
}

/** A block's chrome: the flat chrome paint and, when the hexes resolve, its rule ramp. */
interface BlockChrome {
  paint: (text: string) => string;
  ramp?: { from: string; to: string; depth: ColorDepth };
}

export class BoardForm {
  readonly #form: HtmlForm;
  readonly #options: BoardFormOptions;
  readonly #questions: Map<FormField, string>;
  /** The dim hint a field's empty editor draws, by field index. */
  readonly #placeholders = new Map<number, string>();
  readonly #state: FieldState[] = [];
  /** Fields locked by an open child QUESTION thread, with the placeholder and thread id to show. */
  readonly #locked = new Map<number, { placeholder: string; questionId: string }>();
  /** Every open child QUESTION id from the latest link sync, even when its field is missing. */
  readonly #openQuestions = new Set<string>();
  /** Closed QUESTION ids whose answer was already applied to this form, so edits are kept. */
  readonly #appliedQuestions = new Set<string>();
  /** Fields the operator has edited (or restored from saved answers); closed answers never clobber them. */
  readonly #fieldDirty = new Set<number>();
  /** The field the cursor is in, the row within it, and whether it sits on the submit row. */
  #field = 0;
  #row = 0;
  #onSubmitRow = false;
  #scroll = 0;
  /** Whether the next render re-anchors the body on the cursor; a wheel or page key turns it off. */
  #follow = true;
  /** The last render's body size, so a wheel clamps against what was drawn. */
  #bodyRows = 0;
  #bodyHeight = 1;
  #height = 1;
  #width = 1;
  #hits: FormHit[] = [];

  constructor(form: HtmlForm, options: BoardFormOptions) {
    this.#form = form;
    this.#options = options;
    // The row is the parser's, not the HTML's: clearing it here keeps rendering, answers and
    // `choiceValue` in step for a closed-set form.
    if (options.otherRow === false)
      for (const field of form.fields) if (field.kind === "choice") field.other = false;
    this.#questions = fieldQuestions(form);
    for (const [index, field] of form.fields.entries()) {
      const checked = new Set<number>();
      if (field.kind === "choice") {
        field.options.forEach((option, at) => {
          if (option.checked) checked.add(at);
        });
      }
      const text =
        field.kind === "text"
          ? new EditorModel({
              onSubmit: () => {},
              onChange: () => {
                this.#fieldDirty.add(index);
                this.#options.onChange?.();
              },
            })
          : undefined;
      if (field.kind === "text") text?.setText(field.value);
      this.#state.push({
        checked,
        other: new EditorModel({
          onSubmit: () => {},
          onChange: () => {
            this.#fieldDirty.add(index);
            this.#syncOther(index);
            this.#options.onChange?.();
          },
        }),
        text,
      });
      if (field.kind === "text") this.#placeholders.set(index, field.placeholder || "Type an answer…");
      else if (field.other) this.#placeholders.set(index, "Other…");
    }
    // Saved answers win over the HTML prefill: the operator's input outranks a default.
    for (const [index, field] of form.fields.entries()) {
      const saved = field.name ? options.answers?.[field.name] : undefined;
      if (!saved || saved.kind !== field.kind) continue;
      this.#fieldDirty.add(index);
      const state = this.#state[index]!;
      if (field.kind === "text") {
        state.text?.setText(saved.text ?? "");
        continue;
      }
      state.checked = new Set(
        saved.values
          .map(value => field.options.findIndex(option => option.value === value))
          .filter(at => at >= 0),
      );
      state.other.setText(saved.other);
      this.#syncOther(index);
    }
  }

  /** Rows at `width` within `height` cells, scrolled to keep the cursor visible. */
  render(width: number, height: number, env: PaintEnvironment): readonly string[] {
    this.#width = Math.max(1, Math.floor(width));
    this.#height = Math.max(1, Math.floor(height));
    const rows = this.#rows(env);
    const active = this.#cursorRow(rows);
    if (this.#follow) {
      if (active < this.#scroll) this.#scroll = active;
      else if (active >= this.#scroll + this.#height) this.#scroll = active - this.#height + 1;
      // Once the body has scrolled, keep one row of content below the cursor while more follows,
      // so the overflow marker never covers the row the cursor is on. The opening window keeps the
      // header: a long form's first frame shows its title before any scrolling.
      else if (this.#scroll > 0 && active >= this.#scroll + this.#height - 1)
        this.#scroll = Math.max(0, active - this.#height + 2);
    }
    this.#bodyRows = rows.length;
    this.#bodyHeight = this.#height;
    this.#scroll = Math.max(0, Math.min(this.#scroll, Math.max(0, rows.length - this.#height)));
    const visible = rows.slice(this.#scroll, this.#scroll + this.#height);
    // The marker replaces the last body row, so that row is no longer a click target — and it never
    // replaces the row the cursor is on.
    const below = rows.length - (this.#scroll + visible.length);
    const coversCursor = active === this.#scroll + visible.length - 1;
    const marker = below > 0 && this.#height >= 2 && !coversCursor ? below : 0;
    this.#hits = [];
    for (const [index, row] of (marker > 0 ? visible.slice(0, -1) : visible).entries()) {
      if (row.hints !== undefined) {
        for (const hint of row.hints) {
          this.#hits.push({
            row: index,
            col: hint.start,
            width: hint.end - hint.start,
            hint: { specId: hint.id, keyIndex: hint.keyIndex ?? 0 },
          });
        }
      }
      if (row.ask !== undefined && row.field !== undefined) {
        this.#hits.push({
          row: index,
          col: row.ask.start,
          width: row.ask.width,
          field: row.field,
          action: "ask",
        });
      }
      if (row.field === undefined) continue;
      this.#hits.push({
        row: index,
        col: 0,
        width: this.#width,
        field: row.field,
        option: row.option,
        ...(row.submit === true ? { submit: true as const } : {}),
        ...(row.action === undefined ? {} : { action: row.action }),
        ...(row.questionId === undefined ? {} : { questionId: row.questionId }),
      });
    }
    const text = visible.map(row => row.text);
    if (marker > 0) text[text.length - 1] = this.#overflowRow(marker);
    return text;
  }

  /** Scroll the body by wheel notches without moving the cursor; false when it all fits. */
  wheel(delta: number): boolean {
    const max = Math.max(0, this.#bodyRows - this.#bodyHeight);
    if (max === 0) return false;
    // Three rows a notch, the step the conversation pane scrolls by.
    this.#scroll = Math.max(0, Math.min(this.#scroll + delta * 3, max));
    this.#follow = false;
    return true;
  }

  /** The editor the cursor is on: the paint environment focuses it so the caret shows. */
  activeEditor(): UiNode | undefined {
    const field = this.#form.fields[this.#field];
    return field === undefined ? undefined : this.#editorOf(field)?.node;
  }

  /** Whether the cursor sits on a multiline text field, where Enter inserts a newline. */
  activeMultiline(): boolean {
    const field = this.#form.fields[this.#field];
    return field?.kind === "text" && field.multiline === true;
  }

  /** The painted hint line's descriptors. */
  hintSpecs(): HintSpec[] {
    const specs: HintSpec[] = [
      { id: "enter", keys: [enterHintKey(this.activeMultiline())], label: "choose/advance", enabled: true },
      { id: "tab", keys: [hintKey("tab", "tab")], label: "next", enabled: true },
    ];
    if (this.#options.showAsk !== false) {
      specs.push({
        id: "discuss",
        keys: [hintKey("C-d", "ctrl+d")],
        label: "discuss",
        enabled: this.askInfo() !== undefined,
      });
    }
    specs.push(
      {
        id: "submit",
        keys: [hintKey("C+enter", "ctrl+enter")],
        label: "submit",
        enabled: !this.#submitDisabled(),
      },
      { id: "escape", keys: [hintKey("esc", "escape")], label: "cancel", enabled: true },
    );
    return specs;
  }

  /** The click target drawn at `row` of the last render; hint spans win, then action spans, then rows. */
  hitAt(row: number, col: number): FormHit | undefined {
    const hits = this.#hits.filter(hit => hit.row === row);
    const hint = hits.find(
      (hit): hit is FormHintHit => "hint" in hit && col >= hit.col && col < hit.col + hit.width,
    );
    if (hint !== undefined) return hint;
    const rows = hits.filter((hit): hit is FormRowHit => !("hint" in hit));
    const action = rows.find(hit => hit.action !== undefined && col >= hit.col && col < hit.col + hit.width);
    if (action !== undefined) return action;
    return rows.find(hit => hit.action === undefined);
  }

  handleMouse(hit: FormRowHit): void {
    if (hit.action === "ask") {
      const info = this.#askInfoForField(hit.field);
      if (info !== undefined) this.#options.onAsk?.(info);
      return;
    }
    if (hit.action === "open-question") {
      if (hit.questionId !== undefined) this.#options.onOpenQuestion?.(hit.questionId);
      return;
    }
    if (hit.submit === true && this.#submitDisabled()) return;
    if (this.#locked.has(hit.field)) return;
    const field = this.#form.fields[Math.min(hit.field, Math.max(0, this.#form.fields.length - 1))];
    // A disabled option is no cursor target: a click on it changes nothing.
    if (field !== undefined && hit.option !== undefined && this.#disabled(field, hit.option)) return;
    this.#follow = true;
    this.#field = Math.min(hit.field, Math.max(0, this.#form.fields.length - 1));
    this.#onSubmitRow = hit.submit === true;
    this.#row = hit.option ?? 0;
    if (hit.submit === true) {
      this.#submit();
      return;
    }
    // A click on an answer picks it; a click on the Other row moves into its editor (its text is the
    // answer), and a click on any other editor or legend row only moves the cursor there.
    if (field?.kind === "choice" && !(field.select && !field.multi) && hit.option !== undefined) {
      this.#activate(false);
    }
  }

  handleKey(key: KeyEvent): boolean {
    // Any key but the page pair re-anchors the body on the cursor; a page scroll holds its place.
    this.#follow = true;
    if (key.id === "escape") {
      this.#options.onCancel();
      return true;
    }
    if (key.id === "ctrl+enter") {
      if (!this.#submitDisabled()) this.#submit();
      return true;
    }
    const field = this.#form.fields[this.#field];
    const editor = field === undefined ? undefined : this.#editorOf(field);
    const locked = this.#locked.has(this.#field);
    if (editor && !locked && !this.#onSubmitRow && this.#row === this.#editorRow(field!)) {
      // Enter advances to the next field; Ctrl+Enter is the submit. A textarea keeps Enter as its
      // own newline key.
      if (key.id === "enter" && !(field!.kind === "text" && field!.multiline)) {
        this.#stepField(1);
        return true;
      }
      if (key.id === "tab" || key.id === "shift+tab") return this.#stepField(key.id === "tab" ? 1 : -1);
      // Up/down leave the editor from its first/last line; elsewhere they move the caret.
      const width = this.#editorWidth(field!);
      if (key.id === "up" && editor.caretRow(width) === 0) {
        this.#stepRow(-1);
        return true;
      }
      if (key.id === "down" && editor.caretRow(width) === editor.rows(width) - 1) {
        this.#stepRow(1);
        return true;
      }
      return editor.handleKey(key);
    }
    switch (key.id) {
      case "up":
        this.#stepRow(-1);
        return true;
      case "down":
        this.#stepRow(1);
        return true;
      case "tab":
        return this.#stepField(1);
      case "shift+tab":
        return this.#stepField(-1);
      case "pageUp":
        this.#scroll = Math.max(0, this.#scroll - this.#height);
        this.#follow = false;
        return true;
      case "pageDown":
        this.#scroll += this.#height;
        this.#follow = false;
        return true;
      case "space":
      case "enter":
        this.#activate(key.id === "enter");
        return true;
      case "left":
      case "right": {
        if (locked) return true;
        // A select's one line steps through its options with the horizontal arrows, never landing
        // on a disabled one.
        const select = this.#form.fields[this.#field];
        if (select?.kind !== "choice" || !select.select || select.multi) return true;
        const count = Math.max(1, select.options.length);
        const state = this.#state[this.#field]!;
        const current = Math.max(0, select.options.findIndex((_option, at) => state.checked.has(at)));
        const step = key.id === "right" ? 1 : -1;
        for (let hop = 1; hop <= count; hop += 1) {
          const at = (((current + step * hop) % count) + count) % count;
          if (select.options[at]!.disabled === true) continue;
          state.checked = new Set([at]);
          this.#fieldDirty.add(this.#field);
          break;
        }
        return true;
      }
      default:
        // A printable key on a choice row is swallowed: the row holds no text of its own.
        return key.text !== undefined && key.text !== "";
    }
  }

  handlePaste(paste: PasteEvent): boolean {
    const field = this.#form.fields[this.#field];
    if (field === undefined || this.#locked.has(this.#field)) return false;
    return this.#editorOf(field)?.handlePaste(paste) ?? false;
  }

  /** Every named field's operator input, so a rebuilt form can keep what it still asks. */
  answers(): Readonly<Record<string, FormAnswers>> {
    const answers: Record<string, FormAnswers> = {};
    this.#form.fields.forEach((field, index) => {
      if (!field.name || this.#locked.has(index)) return;
      const state = this.#state[index]!;
      if (field.kind === "text") {
        answers[field.name] = { kind: "text", values: [], other: "", text: state.text?.text() ?? "" };
        return;
      }
      const values = field.options.filter((_option, at) => state.checked.has(at)).map(option => option.value);
      answers[field.name] = { kind: "choice", values, other: state.other.text() };
    });
    return answers;
  }

  /** Hidden inputs, preselected options and prefilled text, then what the operator answered. */
  data(): HtmlFormData {
    const data = defaultFormData(this.#form);
    this.#form.fields.forEach((field, index) => {
      if (!field.name) return;
      if (this.#locked.has(index)) {
        delete data[field.name];
        return;
      }
      const state = this.#state[index]!;
      if (field.kind === "text") {
        data[field.name] = textValue(field, state.text?.text() ?? "");
        return;
      }
      const value = choiceValue(field, state.checked, state.other.text());
      if (value === undefined) delete data[field.name];
      else data[field.name] = value;
    });
    return data;
  }

  /** Whether the form's fields paint their carets (the Input pane has focus). */
  setCaret(visible: boolean): void {
    for (const state of this.#state) {
      state.other.setCaret(visible);
      state.text?.setCaret(visible);
    }
  }

  dispose(): void {
    for (const state of this.#state) {
      state.other.dispose();
      state.text?.dispose();
    }
  }

  #editorOf(field: FormField): EditorModel | undefined {
    const state = this.#state[this.#form.fields.indexOf(field)]!;
    if (field.kind === "text") return state.text;
    return field.other ? state.other : undefined;
  }

  /** The last row index of the field's own rows (its options, or its one select line). */
  #optionRows(field: FormField): number {
    if (field.kind === "text") return 0;
    if (field.select && !field.multi) return 0;
    return Math.max(0, field.options.length - 1 + (field.other ? 1 : 0));
  }

  /** Whether the row is a choice option the host disabled; the Other row and editors never are. */
  #disabled(field: FormField, row: number): boolean {
    return field.kind === "choice" && row < field.options.length && field.options[row]!.disabled === true;
  }

  /** The first row of a field the cursor may land on: disabled options are skipped. */
  #firstEnabled(index: number): number {
    const field = this.#form.fields[index];
    if (field === undefined) return 0;
    for (let row = 0; row <= this.#optionRows(field); row += 1) if (!this.#disabled(field, row)) return row;
    return 0;
  }

  /**
   * A group's Other answer is chosen by its text: non-empty text checks its row and
   * blank text unchecks it. A radio group's checked set becomes exactly that row, so
   * an emptied field leaves the group unanswered rather than reviving a prior option.
   */
  #syncOther(index: number): void {
    const field = this.#form.fields[index];
    if (field?.kind !== "choice" || !field.other) return;
    const state = this.#state[index]!;
    const at = field.options.length;
    const typed = state.other.text().trim() !== "";
    if (typed) {
      if (field.multi) state.checked.add(at);
      else state.checked = new Set([at]);
    } else {
      state.checked.delete(at);
    }
  }

  /** The row holding the field's editor, or -1 when the field has none. */
  #editorRow(field: FormField): number {
    if (field.kind === "text") return 0;
    if (field.select && !field.multi) return -1;
    return field.other ? field.options.length : -1;
  }

  #paint(color: string, text: string): string {
    return this.#options.theme.fg(color, text);
  }

  /** A resolved hex paint, or undefined when the theme cannot emit 24-bit colour. */
  #hexPaint(hex: string | undefined, text: string): string | undefined {
    if (hex === undefined) return undefined;
    try {
      return `${fgSgr(hex, this.#options.theme.depth)}${text}${FG_DEFAULT}`;
    } catch {
      return undefined;
    }
  }

  /** The form's text palette for this paint pass, resolved from the live ramp. */
  #textTones(): FormTextPalette | undefined {
    return formTextPalette(this.#options.accent?.());
  }

  /** Body text: the ramp's near-neutral mix, or the theme's `text` token without a ramp. */
  #bodyPaint(text: string): string {
    return this.#hexPaint(this.#textTones()?.body, text) ?? this.#paint("text", text);
  }

  /** Secondary text: one step darker on the ramp, or the theme's `dim` token without one. */
  #secondaryPaint(text: string): string {
    return this.#hexPaint(this.#textTones()?.secondary, text) ?? this.#paint("dim", text);
  }

  /**
   * A block's question: body text dimmed toward the quiet end, else the token ladder (muted,
   * faint, plain) — the host guesses a hex for an unset colour.
   */
  #questionPaint(text: string, active: boolean): string {
    const theme = this.#options.theme;
    const hexed = this.#hexPaint(this.#textTones()?.question, text);
    if (hexed !== undefined) return active ? theme.style("strong", hexed) : hexed;
    const terminalDefault = ((): boolean => {
      try {
        return theme.fgSgr("text") === FG_DEFAULT;
      } catch {
        return false;
      }
    })();
    try {
      // An unset text colour cannot blend: the muted token is the intended dimmer look.
      if (theme.has("muted")) {
        const painted = theme.fg("muted", text);
        return active ? theme.style("strong", painted) : painted;
      }
      if (terminalDefault) {
        const painted = `\x1b[2m${text}\x1b[22m`;
        return active ? theme.style("strong", painted) : painted;
      }
    } catch {
      // The plain token is the last rung.
    }
    const painted = this.#paint("text", text);
    return active ? theme.style("strong", painted) : painted;
  }

  /**
   * The form's chrome hex: the frame's session accent rotated to a complementary hue. The
   * candidates are scanned in order and the first that clears the theme accent, the theme's
   * label hue and the rule's channel gap wins; the frame hue itself is the last resort.
   */
  #chromeHex(active: boolean): string | undefined {
    const theme = this.#options.theme;
    const stops = this.#options.accent?.();
    if (stops === undefined) return undefined;
    try {
      const base = hexToOklch(stops.accent);
      if (![base.l, base.c, base.h].every(Number.isFinite)) return undefined;
      const accentHex = themeHex(theme, "accent");
      const accent = accentHex === undefined ? undefined : hexToOklch(accentHex);
      const labelHex = themeHex(theme, "customMessageLabel");
      const label = labelHex === undefined ? undefined : hexToOklch(labelHex);
      const rule = themeHex(theme, "borderMuted");
      const ruleRgb = rule === undefined ? undefined : parseHex(rule);
      const quietRgb = parseHex(stops.quiet);
      // The frame accent's own lightness holds; the cursor block lifts a touch. Chroma is held
      // back so rule chrome reads as chrome, never as a highlighter.
      const l = Math.max(CHROME_LIGHTNESS.min, Math.min(CHROME_LIGHTNESS.max, base.l + (active ? 0.06 : 0)));
      const c = Math.min(CHROME_CHROMA_MAX, base.c * CHROME_CHROMA_SCALE);
      const clear = (h: number, rgb: Rgb): boolean => {
        if (accent !== undefined && Number.isFinite(accent.h) && hueDistance(h, accent.h) < ACCENT_HUE_GAP) return false;
        if (label !== undefined && Number.isFinite(label.h) && hueDistance(h, label.h) < LABEL_HUE_GAP) return false;
        if (ruleRgb !== undefined && channelGap(rgb, ruleRgb) < QUESTION_MIN_GAP) return false;
        return quietRgb === undefined || channelGap(rgb, quietRgb) >= QUESTION_MIN_GAP;
      };
      for (const offset of COMPLEMENT_OFFSETS) {
        const h = (base.h + offset + 360) % 360;
        const hex = oklchToHex({ l, c, h });
        const rgb = parseHex(hex);
        if (rgb !== undefined && clear(h, rgb)) return hex;
      }
      // Nothing clears the guards: keep the frame's own hue rather than invent one.
      return oklchToHex({ l, c, h: base.h });
    } catch {
      return undefined;
    }
  }

  /** Flat chrome paint: the derived hex, or the host's borderAccent/borderMuted token without one. */
  #chromePaint(text: string, hex: string | undefined): string {
    const theme = this.#options.theme;
    return this.#hexPaint(hex, text) ?? this.#paint(theme.has("borderAccent") ? "borderAccent" : "borderMuted", text);
  }

  /**
   * A block's chrome: the complementary hue fading to the frame's quiet end. A theme whose
   * hexes will not resolve keeps the flat token paint.
   */
  #blockChrome(active: boolean): BlockChrome {
    const theme = this.#options.theme;
    const hex = this.#chromeHex(active);
    const paint = (text: string): string => this.#chromePaint(text, hex);
    try {
      const rule = themeHex(theme, "borderMuted");
      const quiet = this.#options.accent?.()?.quiet ?? (rule === undefined ? undefined : neutralGray(rule));
      if (hex !== undefined && quiet !== undefined) {
        const from = active ? hex : dimShine(hex, quiet, rule);
        if (from !== undefined) return { paint, ramp: { from, to: quiet, depth: theme.depth } };
      }
    } catch {
      // The flat chrome paint stands alone.
    }
    return { paint };
  }

  /** One rule run on the block's ramp, or the flat block paint when it cannot blend. */
  #rulePaint(
    text: string,
    chrome: BlockChrome,
    fallback: string | undefined,
    at?: (offset: number) => number,
  ): string {
    if (chrome.ramp !== undefined) {
      const painted = rampPaint(text, chrome.ramp.from, chrome.ramp.to, chrome.ramp.depth, at);
      if (painted !== undefined) return painted;
    }
    return fallback === undefined ? chrome.paint(text) : this.#paint(fallback, text);
  }

  #marker(field: ChoiceField, checked: boolean): string {
    const key = field.multi
      ? checked
        ? "checkbox.checked"
        : "checkbox.unchecked"
      : checked
        ? "radio.selected"
        : "radio.unselected";
    return this.#options.theme.symbols.symbol(key);
  }

  /** The cells a field's editor draws in: its block's inside, less the editor's indent. */
  #editorWidth(field: FormField): number {
    const content = Math.max(1, this.#width - 4);
    return Math.max(1, content - (field.kind === "text" ? 2 : 4));
  }

  /** The theme's box glyphs: every field block draws with the board's frame set. */
  #box(): BoxGlyphs {
    const box = this.#options.theme.symbols.box;
    return {
      topLeft: box.topLeft,
      topRight: box.topRight,
      bottomLeft: box.bottomLeft,
      bottomRight: box.bottomRight,
      horizontal: box.horizontal,
      vertical: box.vertical,
    };
  }

  /** A block's bottom edge: its rule cells ramp, its corners keep the label hue. */
  #bottomEdge(chrome: BlockChrome, tone: string | undefined, width: number): string {
    const glyphs = this.#box();
    const room = Math.max(0, width - 2);
    const corner = chrome.paint;
    return `${corner(glyphs.bottomLeft)}${this.#rulePaint(glyphs.horizontal.repeat(room), chrome, tone)}${corner(glyphs.bottomRight)}`;
  }

  /** The discuss button's tier for a block width, after a small leading rule run. */
  #buttonSpec(width: number, askable: boolean): { text: string; width: number; lead: number } | undefined {
    if (!askable) return undefined;
    const room = Math.max(0, width - 2);
    const text = width >= 24 ? "┤ discuss ├" : width >= 14 ? "┤ disc ├" : "┤d├";
    const buttonWidth = visibleWidth(text);
    if (room < buttonWidth + 1) return undefined;
    return { text, width: buttonWidth, lead: Math.min(2, room - buttonWidth) };
  }

  /** A block's top edge: its discuss button, question and counter share one ramped rule run. */
  #topEdge(
    legend: string,
    chrome: BlockChrome,
    tone: string | undefined,
    paintQuestion: (text: string) => string,
    width: number,
    counter: string,
    askable: boolean,
  ): { text: string; button?: { start: number; width: number } } {
    const glyphs = this.#box();
    const room = Math.max(0, width - 2);
    // The counter is never cut; the question yields to it, and to the corners on a tiny block.
    const mark = visibleWidth(counter) + 2 <= room ? counter : "";
    const tail = mark === "" ? "" : ` ${mark} `;
    const tailWidth = visibleWidth(tail);
    const corner = chrome.paint;
    const cornerText = (glyph: string): string => corner(glyph);
    const spec = this.#buttonSpec(width, askable);
    const button = spec !== undefined && spec.width + tailWidth <= room ? spec : undefined;
    if (button === undefined) {
      const label =
        legend === ""
          ? ""
          : truncateToWidth(legend, Math.max(0, room - 5 - visibleWidth(mark)), Ellipsis.Omit);
      const fill = Math.max(0, room - 1 - (label === "" ? 0 : visibleWidth(label) + 2) - tailWidth);
      // The rule cells ramp as one run: the lead before the question, then the fill after it.
      const cells = label === "" ? fill + 1 : fill + 3;
      let seen = 0;
      const rule = (text: string): string => {
        const start = seen;
        seen += visibleWidth(text);
        return this.#rulePaint(text, chrome, tone, offset => (cells <= 1 ? 0 : (start + offset) / (cells - 1)));
      };
      const head =
        label === ""
          ? `${cornerText(glyphs.topLeft)}${rule(glyphs.horizontal.repeat(fill + 1))}`
          : `${cornerText(glyphs.topLeft)}${rule(`${glyphs.horizontal} `)}${paintQuestion(label)}${rule(` ${glyphs.horizontal.repeat(fill)}`)}`;
      const tailText = tail === "" ? "" : corner(tail);
      return { text: `${head}${tailText}${cornerText(glyphs.topRight)}` };
    }
    const lead = Math.min(button.lead, Math.max(0, room - button.width - tailWidth));
    const labelRoom = Math.max(0, room - lead - button.width - 3 - tailWidth);
    const label = legend === "" ? "" : truncateToWidth(legend, labelRoom, Ellipsis.Omit);
    const withLabel = label !== "";
    const fill = Math.max(0, room - lead - button.width - (withLabel ? 3 + visibleWidth(label) : 0) - tailWidth);
    const cells = lead + fill + (withLabel ? 1 : 0);
    let seen = 0;
    const rule = (text: string): string => {
      const start = seen;
      seen += visibleWidth(text);
      return this.#rulePaint(text, chrome, tone, offset => (cells <= 1 ? 0 : (start + offset) / (cells - 1)));
    };
    const buttonPaint = (text: string): string => this.#hexPaint(chrome.ramp?.from, text) ?? chrome.paint(text);
    const leadRule = rule(glyphs.horizontal.repeat(lead));
    const buttonText = buttonPaint(button.text);
    const head = withLabel
      ? `${cornerText(glyphs.topLeft)}${leadRule}${buttonText}${rule(glyphs.horizontal)} ${paintQuestion(label)}${rule(` ${glyphs.horizontal.repeat(fill)}`)}`
      : `${cornerText(glyphs.topLeft)}${leadRule}${buttonText}${rule(glyphs.horizontal.repeat(fill))}`;
    const tailText = tail === "" ? "" : corner(tail);
    return {
      text: `${head}${tailText}${cornerText(glyphs.topRight)}`,
      button: { start: 1 + lead, width: button.width },
    };
  }

  /** The dim `▾ N more` overflow marker, right-aligned in the pane's body. */
  #overflowRow(more: number): string {
    const glyph = this.#options.theme.symbols.symbol("nav.collapse") || "↓";
    const text = this.#secondaryPaint(`${glyph} ${more} more`);
    return `${" ".repeat(Math.max(0, this.#width - visibleWidth(text)))}${text}`;
  }

  /** A dim placeholder after an empty editor's caret, cut to the cells the row has left. */
  #placeholderTail(text: string, room: number, hint: string): string {
    const left = room - visibleWidth(text) - 1;
    if (left < 4) return "";
    return ` ${this.#secondaryPaint(truncateToWidth(hint, left, Ellipsis.Omit))}`;
  }

  /** One field as a framed block: its question on the top edge, its controls inside. */
  #fieldBlock(field: FormField, index: number, env: PaintEnvironment): Row[] {
    const state = this.#state[index]!;
    const active = !this.#onSubmitRow && this.#field === index;
    const locked = this.#locked.get(index);
    const chrome = this.#blockChrome(active);
    const tone = active ? undefined : "borderMuted";
    const bodyText = (text: string): string => this.#bodyPaint(text);
    const secondaryText = (text: string): string => this.#secondaryPaint(text);
    const paintQuestion = (text: string): string => this.#questionPaint(text, active);
    const width = Math.max(6, this.#width);
    const contentWidth = Math.max(1, width - 4);
    const rows: Row[] = [];
    const body: { content: string; extra: Partial<Row> }[] = [];
    const question = this.#questions.get(field) ?? field.name;
    const counter = `${index + 1}/${this.#form.fields.length}`;
    // A group whose question is just its lone option's label draws the label once, as the option.
    const repeatsOption = field.kind === "choice" && field.options.some(option => spansText(option.label) === question);
    const askable = this.#options.showAsk !== false && field.name !== "" && locked === undefined;
    const button = this.#buttonSpec(width, askable);
    const buttonRoom = button === undefined ? 0 : button.width + button.lead;
    // A question the edge would cut moves inside the block, so every word stays readable.
    const onEdge = repeatsOption || visibleWidth(question) <= width - 7 - visibleWidth(counter) - buttonRoom;
    const edge = this.#topEdge(
      onEdge && !repeatsOption ? question : "",
      chrome,
      tone,
      paintQuestion,
      width,
      counter,
      askable,
    );
    rows.push({
      text: edge.text,
      field: index,
      ...(edge.button === undefined ? {} : { ask: edge.button }),
    });
    const line = (text: string, extra: Partial<Row> = {}): void => {
      body.push({ content: text, extra });
    };
    if (!onEdge) {
      for (const row of wrapTextWithAnsi(question, contentWidth)) line(paintQuestion(row), { field: index });
      // One blank row parts an in-body question from its options.
      line("");
    }
    const editorRows = (editor: EditorModel, option: number, indent: string): void => {
      const room = this.#editorWidth(field);
      const caret = active && this.#row === option ? editor.caretRow(room) : -1;
      const hint = editor.text() === "" ? (this.#placeholders.get(index) ?? "") : "";
      for (const [at, text] of editor.render(room, env).entries()) {
        const tail = hint === "" ? "" : this.#placeholderTail(text, room, hint);
        line(`${indent}${text}${tail}`, { field: index, option, ...(at === caret ? { caret: true } : {}) });
      }
    };
    if (locked !== undefined) {
      const placeholder =
        locked.placeholder || `[${locked.questionId}] QUESTION opened to generate an answer. Discuss there.`;
      for (const row of wrapTextWithAnsi(placeholder, contentWidth)) {
        line(secondaryText(row), {
          field: index,
          action: "open-question",
          questionId: locked.questionId,
        });
      }
    } else if (field.kind === "text") {
      editorRows(state.text!, 0, "  ");
    } else if (field.select && !field.multi) {
      const chosen = field.options.findIndex((_option, at) => state.checked.has(at));
      const label = chosen < 0 ? "Select…" : spansText(field.options[chosen]!.label);
      const prefix = `${this.#options.theme.symbols.symbol("nav.expand")} `;
      for (const text of wrapBeside(prefix, label, contentWidth)) {
        line(bodyText(text), { field: index, option: 0 });
      }
    } else {
      // The cursor marker is the chrome hue spun 33% of the wheel; everything else stays neutral.
      const cursorMarker = markerHex(chrome.ramp?.from);
      const paintGlyph = (glyph: string, paint: (text: string) => string, cursorRow: boolean): string => {
        if (!cursorRow) return paint(glyph);
        if (cursorMarker === undefined) return chrome.paint(glyph);
        return `${fgSgr(cursorMarker, this.#options.theme.depth)}${glyph}${FG_DEFAULT}`;
      };
      field.options.forEach((option, at) => {
        const cursorRow = active && this.#row === at;
        const glyph = this.#marker(field, state.checked.has(at));
        const paint = option.disabled ? secondaryText : bodyText;
        const marker = `${paintGlyph(glyph, paint, cursorRow)} `;
        for (const text of wrapBeside(marker, paint(spansText(option.label)), contentWidth)) {
          line(text, { field: index, option: at });
        }
      });
      if (field.other) {
        const at = field.options.length;
        const cursorRow = active && this.#row === at;
        const glyph = this.#marker(field, state.checked.has(at));
        const marker = `${paintGlyph(glyph, bodyText, cursorRow)} `;
        for (const text of wrapBeside(marker, bodyText("Other"), contentWidth)) {
          line(text, { field: index, option: at });
        }
        editorRows(state.other, at, "    ");
      }
    }
    // The sides ramp down the block once its height is known.
    const glyphs = this.#box();
    for (const [at, row] of body.entries()) {
      const t = body.length <= 1 ? 0 : at / (body.length - 1);
      const side = this.#rulePaint(glyphs.vertical, chrome, tone, () => t);
      rows.push({ ...row.extra, text: `${side} ${padTo(row.content, Math.max(0, width - 4))} ${side}` });
    }
    rows.push({ text: this.#bottomEdge(chrome, tone, width) });
    return rows;
  }

  #rows(env: PaintEnvironment): Row[] {
    const content: Row[] = [];
    const total = this.#form.fields.length;
    const answers = this.data();
    // A blank text field keeps its payload key, so its presence alone is not an answer.
    const answered = this.#form.fields.filter(field => {
      if (field.name === "") return false;
      const value = answers[field.name];
      if (value === undefined) return false;
      return field.kind !== "text" || typeof value !== "string" || value.trim() !== "";
    }).length;
    // A block that only repeats a field's question draws once, as the question.
    const questions = new Set(this.#questions.values());
    const blank = (): void => {
      content.push({ text: "" });
    };
    const text = (rows: readonly string[]): void => {
      for (const row of rows) content.push({ text: row });
    };
    const inner = Math.max(1, this.#width);
    const glyphs = this.#box();
    const chrome = (text: string): string => this.#chromePaint(text, this.#chromeHex(false));
    const cursorChrome = (text: string): string => this.#chromePaint(text, this.#chromeHex(true));
    const bodyText = (text: string): string => this.#bodyPaint(text);
    const secondaryText = (text: string): string => this.#secondaryPaint(text);
    const heading = this.#options.title ?? "Form";
    const tally = ` · ${answered} of ${total} answered`;
    content.push({
      text: `${this.#options.theme.style("strong", bodyText(heading))}${secondaryText(tally)}`,
    });
    // A thin chrome rule parts the header from the content.
    content.push({ text: chrome(glyphs.horizontal.repeat(inner)) });
    for (const section of this.#form.sections) {
      const title = spansText(section.title);
      if (title !== "") {
        blank();
        const marker = this.#options.theme.symbols.symbol("nav.expand");
        text(
          wrapTextWithAnsi(`${chrome(`${marker} `)}${this.#options.theme.style("strong", bodyText(title))}`, inner),
        );
      }
      for (const block of section.blocks) {
        if (block.kind !== "field") {
          const prose =
            block.kind === "text"
              ? spansText(block.spans)
              : block.kind === "pre"
                ? block.text
                : block.kind === "list"
                  ? block.items.map(item => `• ${spansText(item)}`).join("\n")
                  : "";
          if (prose !== "" && !questions.has(prose)) {
            blank();
            text(wrapTextWithAnsi(prose, inner).map(row => bodyText(row)));
          }
          continue;
        }
        const index = this.#form.fields.indexOf(block.field);
        if (index < 0) continue;
        blank();
        content.push(...this.#fieldBlock(block.field, index, env));
      }
    }
    blank();
    const submitDisabled = this.#submitDisabled();
    content.push({
      text:
        submitDisabled || !this.#onSubmitRow
          ? secondaryText("  Submit")
          : this.#options.theme.style("strong", cursorChrome("❯ Submit")),
      submit: true,
      field: Math.max(0, this.#field),
      ...(submitDisabled ? { disabled: true as const } : {}),
    });
    const hintLayout = layoutHints(
      this.hintSpecs(),
      inner,
      "wrap",
      secondaryText(" · "),
      text => secondaryText(text),
    );
    for (let line = 0; line < hintLayout.rows.length; line += 1) {
      const hints = hintLayout.rects.filter(rect => rect.line === line);
      content.push({ text: hintLayout.rows[line]!, ...(hints.length === 0 ? {} : { hints }) });
    }
    return content;
  }

  /** The row the cursor is on, for scrolling it into view. */
  #cursorRow(rows: readonly Row[]): number {
    if (this.#onSubmitRow) {
      const submit = rows.findIndex(row => row.submit === true);
      if (submit >= 0) return submit;
    }
    const caret = rows.findIndex(row => row.caret === true);
    if (caret >= 0) return caret;
    for (const [index, row] of rows.entries()) {
      if (row.field === this.#field && row.option === this.#row) return index;
    }
    return 0;
  }

  #activate(confirm: boolean): void {
    if (this.#onSubmitRow) {
      if (!this.#submitDisabled()) this.#submit();
      return;
    }
    const field = this.#form.fields[this.#field];
    if (field === undefined || this.#locked.has(this.#field)) return;
    // A disabled option is no cursor target, so it decides nothing.
    if (this.#disabled(field, this.#row)) return;
    if (field.kind === "text") {
      if (confirm) this.#stepField(1);
      return;
    }
    if (field.select && !field.multi) {
      // Left/right pick the value; enter and space keep it and move on.
      this.#stepField(1);
      return;
    }
    const state = this.#state[this.#field]!;
    // The Other row: its text is the answer, so choosing it only moves into its editor.
    // Its marker follows the typed text (`#syncOther`), never the cursor.
    if (this.#row >= field.options.length) return;
    if (field.multi) {
      if (state.checked.has(this.#row)) state.checked.delete(this.#row);
      else state.checked.add(this.#row);
    } else {
      state.checked = new Set([this.#row]);
      // `choiceValue` prefers any Other text over the picked option, so a stale answer must not win.
      state.other.setText("");
    }
    this.#fieldDirty.add(this.#field);
    // Enter on an answer moves on to the next field, or to Submit after the last one.
    if (confirm) this.#stepField(1);
  }

  #stepRow(delta: number): void {
    if (this.#onSubmitRow) {
      if (delta < 0) this.#onSubmitRow = false;
      return;
    }
    const next = this.#walk(this.#field, this.#row, delta);
    this.#onSubmitRow = next.submit;
    this.#field = next.field;
    this.#row = next.row;
  }

  /** The cursor `delta` rows on, hopping disabled options and fields that hold only those. */
  #walk(field: number, row: number, delta: number): { field: number; row: number; submit: boolean } {
    let at = field;
    let next = row + delta;
    for (;;) {
      const current = this.#form.fields[at];
      if (current === undefined) return { field: at, row: 0, submit: true };
      if (this.#locked.has(at)) {
        if (delta < 0) {
          if (at === 0) return { field: 0, row: 0, submit: false };
          at -= 1;
          next = this.#optionRows(this.#form.fields[at]!);
          continue;
        }
        if (at >= this.#form.fields.length - 1) return { field: at, row: 0, submit: true };
        at += 1;
        next = 0;
        continue;
      }
      if (next < 0) {
        if (at === 0) return { field: 0, row: 0, submit: false };
        at -= 1;
        next = this.#optionRows(this.#form.fields[at]!);
        continue;
      }
      if (next > this.#optionRows(current)) {
        if (at >= this.#form.fields.length - 1) return { field: at, row: this.#optionRows(current), submit: true };
        at += 1;
        next = 0;
        continue;
      }
      if (this.#disabled(current, next)) {
        next += delta;
        continue;
      }
      return { field: at, row: next, submit: false };
    }
  }

  #stepField(delta: number): boolean {
    const count = this.#form.fields.length;
    if (count === 0) {
      this.#onSubmitRow = true;
      return true;
    }
    // Submit sits after the last field, so Tab wraps through it and Shift+Tab wraps back to it;
    // locked fields are never cursor stops.
    let here = this.#onSubmitRow ? count : this.#field;
    for (let hop = 0; hop < count + 1; hop += 1) {
      here = (here + delta + count + 1) % (count + 1);
      if (here === count || !this.#locked.has(here)) {
        this.#onSubmitRow = here === count;
        this.#field = Math.min(here, count - 1);
        this.#row = this.#firstEnabled(this.#field);
        return true;
      }
    }
    return true;
  }

  /** The active cursor field's ask information, or undefined on Submit / locked / unnamed fields. */
  askInfo(): AskInfo | undefined {
    if (this.#onSubmitRow) return undefined;
    return this.#askInfoForField(this.#field);
  }

  #askInfoForField(index: number): AskInfo | undefined {
    if (this.#options.showAsk === false) return undefined;
    const field = this.#form.fields[index];
    if (field === undefined || field.name === "" || this.#locked.has(index)) return undefined;
    const state = this.#state[index]!;
    const text = field.kind === "text" ? (state.text?.text() ?? "") : field.other ? state.other.text() : "";
    return {
      field: field.name,
      label: this.#labelForField(field),
      text,
      entered: this.#fieldDirty.has(index) && text.trim() !== "",
    };
  }

  #labelForField(field: FormField): string {
    const collapse = (text: string): string => text.replace(/\s+/g, " ").trim();
    const question = collapse(this.#questions.get(field) ?? "");
    const name = collapse(field.name);
    if (question !== "" && question !== name) return question;
    if (field.kind === "choice") {
      const labels = field.options.map(option => collapse(spansText(option.label))).filter(label => label !== "");
      if (labels.length > 0) return labels.join(" / ");
    }
    return name;
  }

  #clearField(index: number): void {
    const field = this.#form.fields[index];
    const state = this.#state[index]!;
    state.checked = new Set();
    state.other.setText("");
    if (field?.kind === "text") state.text?.setText("");
  }

  #clampCursor(): void {
    if (this.#onSubmitRow) return;
    const count = this.#form.fields.length;
    if (count === 0) {
      this.#onSubmitRow = true;
      return;
    }
    if (!this.#locked.has(this.#field)) return;
    for (let hop = 1; hop <= count; hop += 1) {
      const at = (this.#field + hop) % count;
      if (!this.#locked.has(at)) {
        this.#field = at;
        this.#row = this.#firstEnabled(at);
        return;
      }
    }
    this.#onSubmitRow = true;
    this.#row = 0;
  }

  /**
   * Apply direct child QUESTION links: exact field name else a unique normalized label match.
   * Open links lock their field to the placeholder and block Submit; a closed accepted answer
   * fills the field once, adapting to its current kind, and never clobbers a user edit.
   * Returns the first notice for the board to show, or undefined when everything applied.
   */
  applyQuestionLinks(links: readonly FormQuestionLink[]): string | undefined {
    const normalize = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase();
    this.#openQuestions.clear();
    let notice: string | undefined;
    const fail = (text: string): void => {
      if (notice === undefined) notice = text;
    };
    const fields = this.#form.fields.map((field, index) => ({ field, index }));
    const resolved: Array<{ link: FormQuestionLink; index: number }> = [];
    const desiredOpen = new Map<number, FormQuestionLink>();
    for (const link of links) {
      if (link.status === "open") this.#openQuestions.add(link.id);
      const named = fields.find(entry => entry.field.name !== "" && entry.field.name === link.field);
      let index = named?.index;
      if (index === undefined) {
        const target = normalize(link.label);
        const matches =
          target === ""
            ? []
            : fields.filter(
                entry => entry.field.name !== "" && normalize(this.#labelForField(entry.field)) === target,
              );
        const hint =
          link.status === "open" ? "close it before submitting this form" : "answer it directly";
        if (matches.length === 1 && matches[0] !== undefined) {
          index = matches[0].index;
        } else if (matches.length > 1) {
          fail(
            `ViBoard: [${link.id}] QUESTION field "${link.field}" matches more than one field on this form; ${hint}.`,
          );
          continue;
        } else {
          fail(
            `ViBoard: [${link.id}] QUESTION field "${link.field}" is no longer on this form; ${hint}.`,
          );
          continue;
        }
      }
      if (link.status === "open") desiredOpen.set(index, link);
      else resolved.push({ link, index });
    }
    // A field whose open link vanished unlocks before a closed answer can fill it.
    for (const index of [...this.#locked.keys()]) if (!desiredOpen.has(index)) this.#locked.delete(index);
    // Closed answers apply oldest-first, so a newer answer for the same field wins.
    for (const { link, index } of resolved) {
      if (desiredOpen.has(index) || this.#appliedQuestions.has(link.id)) continue;
      this.#appliedQuestions.add(link.id);
      if (this.#fieldDirty.has(index)) {
        if (link.clipped) {
          fail(`ViBoard: [${link.id}] QUESTION answer for "${link.field}" was clipped; edit it before submitting.`);
        }
        continue;
      }
      if (link.answer === undefined) {
        this.#clearField(index);
        fail(
          `ViBoard: [${link.id}] QUESTION closed without a recorded answer for field "${link.field}"; answer it directly.`,
        );
        continue;
      }
      const field = this.#form.fields[index];
      if (field === undefined) continue;
      const failure = this.#fillAnswer(field, index, link.answer, link.id);
      if (failure !== undefined) fail(failure);
      if (link.clipped) {
        fail(`ViBoard: [${link.id}] QUESTION answer for "${link.field}" was clipped; edit it before submitting.`);
      }
    }
    for (const [index, link] of desiredOpen) {
      this.#locked.set(index, {
        placeholder: link.placeholder || `[${link.id}] QUESTION opened to generate an answer. Discuss there.`,
        questionId: link.id,
      });
      this.#clearField(index);
      this.#fieldDirty.delete(index);
    }
    this.#clampCursor();
    return notice;
  }

  #fillAnswer(field: FormField, index: number, answer: string, questionId: string): string | undefined {
    const state = this.#state[index]!;
    if (field.kind === "text") {
      state.other.setText("");
      state.checked = new Set();
      state.text?.setText(answer);
      this.#fieldDirty.delete(index);
      return undefined;
    }
    const normalize = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase();
    const target = normalize(answer);
    const matchesFor = (token: string): number[] => {
      const at: number[] = [];
      field.options.forEach((option, optionIndex) => {
        if (option.disabled) return;
        if (normalize(option.value) === token || normalize(spansText(option.label)) === token) at.push(optionIndex);
      });
      return at;
    };
    let matched = target === "" ? [] : matchesFor(target);
    if (field.multi && matched.length === 0 && target !== "") {
      const parts = answer.split(/[,\n]/).map(normalize).filter(part => part !== "");
      if (parts.length > 1) {
        const union = new Set<number>();
        let all = true;
        for (const part of parts) {
          const at = matchesFor(part);
          if (at.length === 0) {
            all = false;
            break;
          }
          for (const optionIndex of at) union.add(optionIndex);
        }
        if (all) matched = [...union];
      }
    }
    if (matched.length > 0 && (field.multi || matched.length === 1)) {
      state.checked = new Set(matched);
      state.other.setText("");
      this.#fieldDirty.delete(index);
      return undefined;
    }
    if (matched.length > 1) {
      return `ViBoard: [${questionId}] QUESTION answer for "${field.name}" matches more than one option; pick one directly.`;
    }
    if (field.other) {
      state.checked = new Set();
      state.other.setText(answer);
      this.#syncOther(index);
      this.#fieldDirty.delete(index);
      return undefined;
    }
    return `ViBoard: [${questionId}] QUESTION answer for "${field.name}" does not match any option on this form; answer it directly.`;
  }

  /** Submit stays disabled while any linked QUESTION thread is still open. */
  #submitDisabled(): boolean {
    return this.#openQuestions.size > 0;
  }

  #submit(): void {
    if (this.#submitDisabled()) {
      this.#options.onBlockedSubmit?.([...this.#openQuestions]);
      return;
    }
    this.#options.onSubmit(this.data());
  }
}
