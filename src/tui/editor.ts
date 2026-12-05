/**
 * The board's editable field: a host `<editor>` node painted by the host's own
 * painter, edited by the host's field widget. The model keeps the text, caret
 * and undo stack and hands the widget's edit events back into the node.
 */
import {
  isUiNode,
  jsx,
  type KeyEvent,
  type PasteEvent,
  type Signal,
  signal,
  type UiEvent,
  type UiNode,
} from "@oh-my-pi/pi-tui";
import { renderBlock } from "@oh-my-pi/pi-tui/term/render";
import { layoutText, rowOf } from "@oh-my-pi/pi-tui/term/painters/editor";
import type { Block, PaintEnvironment } from "@oh-my-pi/pi-tui/term/paint";
import { type WidgetContext, widgetFor } from "@oh-my-pi/pi-tui/term/widgets";
import type {
  AutocompleteItem,
  AutocompleteProvider,
} from "@oh-my-pi/pi-coding-agent/autocomplete/autocomplete";

/** The board needs suggestions and, when present, the provider's own apply path. */
export type ComposerAutocomplete = Pick<AutocompleteProvider, "getSuggestions"> &
  Partial<Pick<AutocompleteProvider, "applyCompletion">>;

export interface EditorOptions {
  onSubmit: (text: string) => void;
  placeholder?: string;
  /** Called after every user edit (draft saving, repaint). */
  onChange?: () => void;
  /** Host autocomplete provider; a broken provider is dropped, never allowed to block typing. */
  autocomplete?: ComposerAutocomplete;
}

/** The popup's window: the visible items, the absolute selection and its first index. */
export interface AutocompleteView {
  readonly items: readonly AutocompleteItem[];
  readonly selected: number;
  readonly offset: number;
}

/** Undo snapshots kept; a kill or a paste is one entry. */
const UNDO_LIMIT = 100;
/** Submitted drafts kept for up/down recall. */
const HISTORY_LIMIT = 50;
/** A paste larger than either bound draws as one chip row until the text changes. */
export const PASTE_CHIP_MIN_CHARS = 1000;
export const PASTE_CHIP_MIN_LINES = 10;

/** The chip label for a pasted block, or undefined when it is small enough to draw as text. */
function pasteChip(text: string): string | undefined {
  const normalized = text.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n").length;
  if (normalized.length <= PASTE_CHIP_MIN_CHARS && lines <= PASTE_CHIP_MIN_LINES) return undefined;
  const kb = (new TextEncoder().encode(normalized).length / 1024).toFixed(1);
  return `pasted ${lines} ${lines === 1 ? "line" : "lines"} · ${kb} KB`;
}

export class EditorModel {
  readonly node: UiNode;
  readonly #options: EditorOptions;
  readonly #text = signal("");
  readonly #cursor = signal(0);
  readonly #placeholder = signal<string | undefined>(undefined);
  readonly #maxLines = signal<number | undefined>(undefined);
  /** Whether the field paints its caret; an unfocused pane shows none. */
  readonly #caretVisible = signal(true);
  readonly #state = new Map<string, Signal<unknown>>();
  #undo: { text: string; cursor: number }[] = [];
  /** Submitted texts, newest first; `#historyIndex` -1 is the live composer. */
  #history: string[] = [];
  #historyIndex = -1;
  #pageRows = 10;
  readonly #suggestions = signal<readonly AutocompleteItem[]>([]);
  readonly #selectedSuggestion = signal(0);
  readonly #maxSuggestions = 5;
  #provider: ComposerAutocomplete | undefined;
  #suggestionPrefix = "";
  #suggestionRequest = 0;
  #suggestionAbort: AbortController | undefined;
  /** The text+cursor a provider call was made for; an unchanged query is not re-run. */
  #suggestionQuery: string | undefined;
  /** The label of a large paste still drawn as a chip; any edit drops it. */
  #chip: string | undefined;
  #disposed = false;

  constructor(options: EditorOptions) {
    this.#options = options;
    this.#provider = options.autocomplete;
    this.#placeholder.set(options.placeholder);
    const node = jsx("editor", {
      text: () => this.#text(),
      cursor: () => this.#cursor(),
      placeholder: () => this.#placeholder(),
      maxLines: () => this.#maxLines(),
      term: () => ({
        caret: this.#caretVisible() ? ("block" as const) : ("none" as const),
        caretEnd: this.#caretVisible() ? ("bar" as const) : ("none" as const),
      }),
      onKey: (key: KeyEvent) => this.handleKey(key),
      onPaste: (paste: PasteEvent) => this.handlePaste(paste),
    });
    if (!isUiNode(node)) throw new TypeError("ViBoard: the editor factory did not build a node");
    this.node = node;
  }

  text(): string {
    return this.#text();
  }

  setText(text: string): void {
    this.clearChip();
    this.#text.set(text);
    this.#cursor.set(text.length);
  }

  /** The label of a large paste the pane should draw in place of its text. */
  chip(): string | undefined {
    return this.#chip;
  }

  /** Drop the chip; the real text is drawn again on the next frame. */
  clearChip(): void {
    this.#chip = undefined;
  }

  /** Drop the draft and its undo history. */
  clearDraft(): void {
    this.#undo = [];
    this.setText("");
  }

  setPlaceholder(text: string | undefined): void {
    this.#placeholder.set(text);
  }

  setMaxLines(lines: number): void {
    this.#maxLines.set(Math.max(1, Math.floor(lines)));
  }

  setPageRows(rows: number): void {
    this.#pageRows = Math.max(1, Math.floor(rows));
  }

  /** Whether the field paints its caret (the pane holding it has focus). */
  setCaret(visible: boolean): void {
    this.#caretVisible.set(visible);
  }

  /** Rows the popup shows: up to five, windowed around the selection. */
  autocompleteView(): AutocompleteView {
    const items = this.#suggestions();
    if (items.length === 0) return { items, selected: 0, offset: 0 };
    const max = this.#maxSuggestions;
    const selected = Math.min(this.#selectedSuggestion(), items.length - 1);
    const offset = Math.min(Math.max(0, selected - max + 1), Math.max(0, items.length - max));
    return { items: items.slice(offset, offset + max), selected, offset };
  }

  /** Keys the open popup owns; false hands the key to the field. */
  autocompleteKey(key: KeyEvent): boolean {
    if (key.kind === "release" || this.#suggestions().length === 0) return false;
    if (key.id === "escape") {
      this.#dismissSuggestions();
      return true;
    }
    if (key.id === "up" || key.id === "down") {
      const last = this.#suggestions().length - 1;
      const next = this.#selectedSuggestion() + (key.id === "up" ? -1 : 1);
      this.#selectedSuggestion.set(Math.max(0, Math.min(last, next)));
      return true;
    }
    // Enter accepts instead of submitting; a bare LF stays the field's newline key.
    if (key.id === "tab" || (key.id === "enter" && key.raw !== "\n")) {
      this.#acceptSuggestion();
      return true;
    }
    return false;
  }

  /** Accept the suggestion at an absolute index (a click on its row). */
  autocompleteAccept(index: number): void {
    if (index < 0 || index >= this.#suggestions().length) return;
    this.#selectedSuggestion.set(index);
    this.#acceptSuggestion();
  }

  /** The host widget's key state machine: motions, kills, yank, undo, typing, paste. */
  handleKey(key: KeyEvent): boolean {
    if (key.kind === "release") return false;
    // The host binds undo to ctrl+- / ctrl+_ only; ctrl+z is the same action for this field.
    if (key.id === "ctrl+z") {
      const handled = widgetFor(this.node)?.key?.(this.node, { ...key, id: "ctrl+-" }, this.#context()) ?? false;
      if (handled) this.#requestSuggestions();
      return handled;
    }
    // A bare LF is the host field's newline key; only a CR (or a kitty enter) submits.
    if (key.id === "enter" && key.raw !== "\n") {
      const text = this.#text();
      if (text.trim() !== "") {
        this.#history.unshift(text);
        if (this.#history.length > HISTORY_LIMIT) this.#history.pop();
      }
      this.#historyIndex = -1;
      this.#options.onSubmit(text);
      this.#dismissSuggestions();
      return true;
    }
    // History recall starts only from an empty composer; once walking, up/down keep walking.
    if (
      key.id === "up" &&
      this.#historyIndex + 1 < this.#history.length &&
      (this.#historyIndex >= 0 || this.#text() === "")
    ) {
      this.#historyIndex += 1;
      this.#recall(this.#history[this.#historyIndex]!);
      return true;
    }
    if (key.id === "down" && this.#historyIndex >= 0) {
      this.#historyIndex -= 1;
      this.#recall(this.#historyIndex < 0 ? "" : this.#history[this.#historyIndex]!);
      return true;
    }
    const handled = widgetFor(this.node)?.key?.(this.node, key, this.#context()) ?? false;
    // A caret move or edit after a keystroke re-filters the popup; the query key dedupes no-ops.
    if (handled) this.#requestSuggestions();
    return handled;
  }

  handlePaste(paste: PasteEvent): boolean {
    const handled = widgetFor(this.node)?.paste?.(this.node, paste, this.#context()) ?? false;
    if (handled) {
      this.#chip = pasteChip(paste.text);
      this.#requestSuggestions();
    }
    return handled;
  }

  /** Rows and caret at `width`; `env`'s focus decides whether the caret is drawn. */
  paint(width: number, env: PaintEnvironment): Pick<Block, "rows" | "cursor"> {
    return renderBlock(this.node, Math.max(1, width), { env });
  }

  /** Rows at `width`; `env`'s focus decides whether the caret is drawn. */
  render(width: number, env: PaintEnvironment): readonly string[] {
    return this.paint(width, env).rows;
  }

  /** The visual row holding the caret at `width`, for keeping it on screen. */
  caretRow(width: number): number {
    return rowOf(layoutText(this.#text(), Math.max(1, width)), this.#cursor());
  }

  /** Visual rows the text takes at `width`. */
  rows(width: number): number {
    return layoutText(this.#text(), Math.max(1, width)).length;
  }

  dispose(): void {
    this.#disposed = true;
    this.#suggestionRequest += 1;
    this.#suggestionAbort?.abort();
    this.#suggestionAbort = undefined;
    this.node.dispose();
  }

  #context(): WidgetContext {
    return {
      emit: event => this.#emit(event),
      state: <T>(name: string, init: () => T): Signal<T> => {
        let stored = this.#state.get(name) as Signal<T> | undefined;
        if (!stored) {
          stored = signal(init());
          this.#state.set(name, stored as Signal<unknown>);
        }
        return stored;
      },
      keypath: "viboard.editor",
      focus: () => {},
      pageRows: this.#pageRows,
    };
  }

  #emit(event: UiEvent): void {
    if (event.type === "edit") {
      this.#chip = undefined;
      const current = this.#text();
      // A stale edit names a text this model no longer holds: the widget saw another revision.
      if (event.len !== current.length) return;
      this.#undo.push({ text: current, cursor: this.#cursor() });
      if (this.#undo.length > UNDO_LIMIT) this.#undo.shift();
      this.#text.set(`${current.slice(0, event.from)}${event.text}${current.slice(event.to)}`);
      this.#cursor.set(Math.max(0, Math.min(this.#text().length, event.cursor)));
      this.#historyIndex = -1;
      this.#options.onChange?.();
      this.#requestSuggestions();
      return;
    }
    if (event.type === "undo") {
      this.#chip = undefined;
      const previous = this.#undo.pop();
      if (!previous) return;
      this.#text.set(previous.text);
      this.#cursor.set(previous.cursor);
      this.#options.onChange?.();
      this.#requestSuggestions();
    }
  }

  /** Put `text` in the field as a fresh draft, caret at its end, through `onChange`. */
  replaceDraft(text: string): void {
    this.#historyIndex = -1;
    this.#recall(text);
  }

  /** Put recalled text in the field with the caret at its end. */
  #recall(text: string): void {
    this.#chip = undefined;
    this.#text.set(text);
    this.#cursor.set(text.length);
    this.#options.onChange?.();
    this.#requestSuggestions();
  }

  /** Apply the selected suggestion, then close; a directory reopens on its contents. */
  #acceptSuggestion(): void {
    const items = this.#suggestions();
    const item = items[Math.min(this.#selectedSuggestion(), items.length - 1)];
    if (!item) return;
    const text = this.#text();
    const { line, col } = this.#caret();
    const lines = text.split("\n");
    let next: { lines: string[]; cursorLine: number; cursorCol: number; onApplied?: () => void };
    try {
      next = this.#provider?.applyCompletion
        ? this.#provider.applyCompletion(lines, line, col, item, this.#suggestionPrefix)
        : this.#replacePrefix(lines, line, col, item);
    } catch {
      this.#dismissSuggestions();
      return;
    }
    this.#undo.push({ text, cursor: this.#cursor() });
    if (this.#undo.length > UNDO_LIMIT) this.#undo.shift();
    this.#chip = undefined;
    const nextText = next.lines.join("\n");
    let cursor = next.cursorCol;
    for (let index = 0; index < next.cursorLine; index += 1) cursor += (next.lines[index]?.length ?? 0) + 1;
    this.#text.set(nextText);
    this.#cursor.set(Math.max(0, Math.min(nextText.length, cursor)));
    this.#historyIndex = -1;
    this.#options.onChange?.();
    this.#dismissSuggestions();
    next.onApplied?.();
    // The host composer keeps the popup open on a directory's contents.
    if (/[\\/]["']?$/.test(item.value)) this.#requestSuggestions(true);
  }

  /** Replace the matched prefix with the item's value; a provider apply path wins over this. */
  #replacePrefix(
    lines: string[],
    line: number,
    col: number,
    item: AutocompleteItem,
  ): { lines: string[]; cursorLine: number; cursorCol: number } {
    const current = lines[line] ?? "";
    const start = Math.max(0, col - this.#suggestionPrefix.length);
    const next = [...lines];
    next[line] = `${current.slice(0, start)}${item.value}${current.slice(col)}`;
    return { lines: next, cursorLine: line, cursorCol: start + item.value.length };
  }

  /** Ask the provider for the current text and caret; a stale reply never lands. */
  #requestSuggestions(force = false): void {
    const provider = this.#provider;
    if (!provider || this.#disposed) return;
    const text = this.#text();
    const query = `${this.#cursor()}\u0000${text}`;
    if (!force && query === this.#suggestionQuery) return;
    this.#suggestionQuery = query;
    const request = ++this.#suggestionRequest;
    this.#suggestionAbort?.abort();
    const controller = new AbortController();
    this.#suggestionAbort = controller;
    const { line, col } = this.#caret();
    const lines = text.split("\n");
    void (async () => {
      try {
        const result = await provider.getSuggestions(lines, line, col, controller.signal);
        if (request !== this.#suggestionRequest || this.#disposed) return;
        if (!result || result.items.length === 0) {
          this.#clearSuggestions();
          return;
        }
        this.#suggestionPrefix = result.prefix;
        this.#suggestions.set(result.items);
        this.#selectedSuggestion.set(0);
      } catch {
        if (request !== this.#suggestionRequest || this.#disposed) return;
        // A broken provider must never take typing down with it.
        this.#provider = undefined;
        this.#clearSuggestions();
      }
    })();
  }

  #clearSuggestions(): void {
    this.#suggestions.set([]);
    this.#selectedSuggestion.set(0);
    this.#suggestionPrefix = "";
  }

  #dismissSuggestions(): void {
    this.#suggestionRequest += 1;
    this.#suggestionAbort?.abort();
    this.#suggestionAbort = undefined;
    this.#clearSuggestions();
    this.#suggestionQuery = `${this.#cursor()}\u0000${this.#text()}`;
  }

  /** Line and column of the caret, both 0-based. */
  #caret(): { line: number; col: number } {
    const text = this.#text();
    const at = Math.min(this.#cursor(), text.length);
    const before = text.slice(0, at);
    const line = before.split("\n").length - 1;
    return { line, col: at - (before.lastIndexOf("\n") + 1) };
  }
}
