/**
 * The board's HTML form: the host's dialog model (`HtmlFormModel`) drawn by
 * the vendored ask card in the Input pane, with ViBoard's row hitboxes. The
 * host's own card exports no hit map, so `ask-card.ts` re-derives its rows.
 */
import type { KeyEvent, PasteEvent } from "@oh-my-pi/pi-tui";
import type { PaintEnvironment } from "@oh-my-pi/pi-tui/term/paint";
import type { HtmlFormData } from "@oh-my-pi/pi-coding-agent/tools/html-form/data";
import type { HtmlForm } from "@oh-my-pi/pi-coding-agent/tools/html-form/parse";
import { HtmlFormModel, OTHER_ROW } from "@oh-my-pi/pi-coding-agent/ui/forms/html-form/model";
import { htmlFormKeyHints } from "@oh-my-pi/pi-coding-agent/ui/styles/forms/html-form";
import { type AskHit, renderAskCard } from "./ask-card";
import { Ellipsis, truncateToWidth } from "./text";
import type { BoardTheme } from "./theme";

/** One note the operator left on a chosen option. */
export interface AskNote {
  readonly question: string;
  readonly option: string;
  readonly text: string;
}

export interface BoardFormOptions {
  onSubmit: (data: HtmlFormData, notes: readonly AskNote[]) => void;
  onCancel: () => void;
  /** The host gives the keys back (Tab on Submit): the board leaves the form. */
  onReleaseKeys?: () => void;
  /** A pointer event in the card takes the keys back. */
  onClaimKeys?: () => void;
  theme: BoardTheme;
  /** Heading word: undefined for `Ask`, `Plan review` for a plan decision. */
  title?: string;
}

export type { AskHit } from "./ask-card";

export class BoardForm {
  readonly #form: HtmlForm;
  readonly #options: BoardFormOptions;
  #model: HtmlFormModel;
  #hits: ReadonlyMap<number, AskHit> = new Map();

  constructor(form: HtmlForm, options: BoardFormOptions) {
    this.#form = form;
    this.#options = options;
    this.#model = this.#create();
  }

  #create(): HtmlFormModel {
    return new HtmlFormModel(this.#form, {
      onSubmit: (data, notes) =>
        this.#options.onSubmit(
          data,
          notes.map(note => ({ question: note.question, option: note.option, text: note.text })),
        ),
      onCancel: () => this.#options.onCancel(),
      releaseKeys: () => this.#options.onReleaseKeys?.(),
      claimKeys: () => this.#options.onClaimKeys?.(),
    });
  }

  render(width: number, height: number, env: PaintEnvironment): readonly string[] {
    const paint = renderAskCard(this.#model, {
      ...(this.#options.title === undefined ? {} : { title: this.#options.title }),
      width,
      height,
      env,
    });
    this.#hits = paint.hits;
    const rows = [...paint.rows];
    // The host shows the keys under the card; the Input pane draws them when they fit.
    if (rows.length < height) {
      const hint = htmlFormKeyHints(this.#model);
      if (hint !== "") {
        rows.push(this.#options.theme.fg("dim", truncateToWidth(hint, Math.max(1, Math.floor(width)), Ellipsis.Omit)));
      }
    }
    return rows;
  }

  /** Scroll the body by wheel notches; false when it all fits. */
  wheel(delta: number): boolean {
    const painted = this.#model.painted;
    const min = -Math.max(0, painted?.below ?? 0);
    const max = Math.max(0, painted?.above ?? 0);
    const before = this.#model.scroll();
    // Positive scroll shows earlier rows (the painter subtracts it), so a wheel-down notch lowers it.
    const next = Math.max(min, Math.min(before - delta * 3, max));
    if (next === before) return false;
    this.#model.scroll.set(next);
    return true;
  }

  /** The click target drawn at `row` of the last render. */
  hitAt(row: number): AskHit | undefined {
    return this.#hits.get(row);
  }

  handleMouse(hit: AskHit): void {
    this.#options.onClaimKeys?.();
    if (this.#model.note() !== undefined && hit.kind !== "note") this.#model.keepNote();
    switch (hit.kind) {
      case "fold":
      case "text":
        this.#model.open(hit.field);
        this.#model.scroll.set(0);
        return;
      case "option": {
        const field = this.#model.field(hit.field);
        // The host leaves a disabled option unpicked and the picker open.
        if (field.kind === "choice" && field.options[hit.option]?.disabled) return;
        this.#model.open(hit.field);
        this.#model.pick(hit.field, hit.option);
        this.#model.dropdown.set(undefined);
        return;
      }
      case "other":
        this.#model.open(hit.field);
        // Typing into the Other box sets `otherChosen`.
        this.#model.row.set(OTHER_ROW);
        return;
      case "select": {
        this.#model.open(hit.field);
        const chosen = [...this.#model.answer(hit.field).checked][0] ?? this.#model.rows(hit.field)[0] ?? 0;
        // The highlight is an option index, not the field index.
        this.#model.dropdown.set(chosen);
        return;
      }
      case "note":
        this.#model.open(hit.field);
        this.#model.startNote(hit.option);
        return;
      case "submit":
        this.#model.submit();
        return;
      case "show":
        this.#model.hidden.set(false);
        return;
    }
  }

  /** Ctrl+Enter: submit the answers as entered. */
  submit(): void {
    this.#model.submit();
  }

  handleKey(key: KeyEvent): boolean {
    if (key.id === "ctrl+enter") {
      this.#model.submit();
      return true;
    }
    // Escape leaves the form (model alive) unless a note or the picker is open: those close first.
    if (key.id === "escape" && this.#model.note() === undefined && this.#model.dropdown() === undefined) {
      this.#options.onCancel();
      return true;
    }
    return this.#model.key(key);
  }

  handlePaste(paste: PasteEvent): boolean {
    this.#model.paste(paste.text);
    return true;
  }

  /** Hidden inputs, preselected options and prefilled text, then what the operator answered. */
  data(): HtmlFormData {
    return this.#model.data();
  }

  /** Whether the card draws the caret and the focus pointer (the Input pane has focus). */
  setCaret(visible: boolean): void {
    this.#model.focused.set(visible);
  }

  /** Submit or cancel ended the model; a refused submit rebuilds it with the same answers. */
  restore(): void {
    const answers = this.#model.answers();
    const active = this.#model.active();
    const row = this.#model.row();
    const scroll = this.#model.scroll();
    const hidden = this.#model.hidden();
    this.#model = this.#create();
    this.#model.answers.set(answers);
    this.#model.active.set(active);
    this.#model.row.set(row);
    this.#model.scroll.set(scroll);
    this.#model.hidden.set(hidden);
    this.#hits = new Map();
  }

  /** The model holds no host nodes; nothing to release. */
  dispose(): void {}
}
