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

/** One scope of the host mention palette's bar. */
export interface MentionScopeView {
  readonly id: string;
  readonly label: string;
  readonly icon?: string;
  readonly count?: number;
}

/** The host palette payload: its scopes, the active scope and the typed query. */
export interface MentionPaletteView {
  readonly scopes: readonly MentionScopeView[];
  readonly scope?: string;
  readonly typed: string;
  readonly trigger: "@" | "^" | "#";
  readonly loading?: boolean;
}

/** A unified-mention frame: the rows, the replaced prefix and the palette state. */
export interface MentionSnapshot {
  readonly items: readonly AutocompleteItem[];
  readonly prefix: string;
  readonly mention: MentionPaletteView;
  readonly hasAsyncPending?: boolean;
}

/** A mention row, beyond the plain autocomplete item. */
export interface MentionItemView extends AutocompleteItem {
  readonly insertText?: string;
  readonly appendSpace?: boolean;
  readonly isDirectory?: boolean;
  readonly isNamespaceShortcut?: boolean;
}

/** The board needs suggestions and, when present, the provider's own apply and mention paths. */
export type ComposerAutocomplete = Pick<AutocompleteProvider, "getSuggestions"> &
  Partial<
    Pick<
      AutocompleteProvider,
      "applyCompletion" | "getForceFileSuggestions" | "shouldTriggerFileCompletion"
    >
  > & {
    trySyncMentionCompletion?(
      lines: string[],
      cursorLine: number,
      cursorCol: number,
      lock?: string,
    ): MentionSnapshot | null;
    getMentionSuggestions?(
      lines: string[],
      cursorLine: number,
      cursorCol: number,
      signal?: AbortSignal,
      onPartial?: (snapshot: MentionSnapshot) => void,
      lock?: string,
    ): Promise<MentionSnapshot | null>;
    applyMentionCompletion?(
      lines: string[],
      cursorLine: number,
      cursorCol: number,
      item: AutocompleteItem,
      prefix: string,
    ): { lines: string[]; cursorLine: number; cursorCol: number };
    trySyncInlineReplace?(textBeforeCursor: string): { replaceLen: number; insert: string } | null;
  };

export interface EditorOptions {
  onSubmit: (text: string) => void;
  placeholder?: string;
  /** Called after every user edit (draft saving, repaint). */
  onChange?: () => void;
  /** Host autocomplete provider; a broken provider is dropped, never allowed to block typing. */
  autocomplete?: ComposerAutocomplete;
  /** Rows the popup shows; the host composer setting. */
  maxSuggestions?: number;
}

/** The popup's window: the visible items, the absolute selection and its first index. */
export interface AutocompleteView {
  readonly items: readonly AutocompleteItem[];
  readonly selected: number;
  readonly offset: number;
  /** Present while the host mention palette is open (scope strip). */
  readonly mention?: MentionPaletteView;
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

/** Scope id → the token namespace its rows write; Files has none. */
const SCOPE_NAMESPACES: Readonly<Record<string, string | undefined>> = {
  files: undefined,
  models: "m",
  chat: "chat",
  git: "git",
  mcp: "mcp",
  ssh: "ssh",
  secrets: "s",
};

function scopeToken(scope: string, typed: string): string {
  const namespace = SCOPE_NAMESPACES[scope];
  return namespace ? `@${namespace}:${typed}` : `@${typed}`;
}

/** A unified-mention row carries the canonical token it inserts. */
function isMentionItem(item: AutocompleteItem): item is MentionItemView {
  return "insertText" in item && typeof item.insertText === "string";
}

/** Host prompt actions execute against the main composer, so the board never renders them. */
function isActionItem(item: AutocompleteItem): boolean {
  return "actionId" in item && typeof item.actionId === "string";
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
  #maxSuggestions = 5;
  #mention: MentionPaletteView | undefined;
  /** Files has no token, so walking into it pins the query; any edit drops the pin. */
  #mentionLock: string | undefined;
  #lockText: string | undefined;
  /** A row was picked by hand: Tab accepts it instead of walking scopes. */
  #chosen = false;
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
    this.#maxSuggestions = Math.max(1, Math.floor(options.maxSuggestions ?? 5));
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

  /** Rows the popup shows: up to the window, around the selection, plus the scope strip. */
  autocompleteView(): AutocompleteView {
    const items = this.#suggestions();
    const mention = this.#mention;
    if (items.length === 0 && !this.#scopeEntry()) return { items, selected: 0, offset: 0 };
    const max = this.#maxSuggestions;
    const selected = Math.min(this.#selectedSuggestion(), Math.max(0, items.length - 1));
    const offset = Math.min(Math.max(0, selected - max + 1), Math.max(0, items.length - max));
    return { items: items.slice(offset, offset + max), selected, offset, ...(mention ? { mention } : {}) };
  }

  /** Keys the open popup owns; false hands the key to the field. */
  autocompleteKey(key: KeyEvent): boolean {
    if (key.kind === "release") return false;
    const items = this.#suggestions();
    const scopeEntry = this.#scopeEntry();
    if (items.length === 0 && !scopeEntry) return false;
    if (key.id === "escape") {
      this.#dismissSuggestions();
      return true;
    }
    // Nothing typed after a mention's `@` or scope token: Tab and Shift+Tab walk its scopes.
    if ((key.id === "tab" || key.id === "shift+tab") && scopeEntry && !this.#chosen) {
      return this.#cycleScope(key.id === "tab" ? 1 : -1);
    }
    if (key.id === "up" || key.id === "down") {
      if (items.length === 0) return false;
      const last = items.length - 1;
      const next = this.#selectedSuggestion() + (key.id === "up" ? -1 : 1);
      this.#selectedSuggestion.set(Math.max(0, Math.min(last, next)));
      this.#chosen = true;
      return true;
    }
    if (key.id === "tab" && items.length === 0) {
      void this.#requestSuggestions(true);
      return true;
    }
    // Enter accepts instead of submitting; a bare LF stays the field's newline key.
    if (key.id === "tab" || (key.id === "enter" && key.raw !== "\n")) {
      const item = items[Math.min(this.#selectedSuggestion(), items.length - 1)];
      if (!item) return false;
      // A description-only slash row is a browse hit: Enter submits the typed text.
      if (key.id === "enter" && !this.#chosen && item.descriptionMatch) {
        this.#submit();
        return true;
      }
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
      this.#submit();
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
      // The host composer expands `:name:` right after the closing colon; one undo step keeps
      // the typed character and its replacement together.
      if (event.text.length === 1 && this.#provider?.trySyncInlineReplace) {
        const at = this.#cursor();
        try {
          const replacement = this.#provider.trySyncInlineReplace(this.#text().slice(0, at));
          if (replacement && replacement.replaceLen > 0) {
            const text = this.#text();
            this.#text.set(`${text.slice(0, at - replacement.replaceLen)}${replacement.insert}${text.slice(at)}`);
            this.#cursor.set(at - replacement.replaceLen + replacement.insert.length);
          }
        } catch {
          // A broken provider must never take typing down with it.
        }
      }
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
    const mentionItem = this.#mention !== undefined && isMentionItem(item) ? item : undefined;
    const provider = this.#provider;
    let next: { lines: string[]; cursorLine: number; cursorCol: number; onApplied?: () => void };
    try {
      if (mentionItem && provider?.applyMentionCompletion) {
        next = provider.applyMentionCompletion(lines, line, col, mentionItem, this.#suggestionPrefix);
      } else if (provider?.applyCompletion) {
        next = provider.applyCompletion(lines, line, col, item, this.#suggestionPrefix);
      } else {
        next = this.#replacePrefix(lines, line, col, item);
      }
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
    // The host composer keeps the popup open on a directory's contents or a scope jump row.
    const reopen = mentionItem
      ? mentionItem.isDirectory === true || mentionItem.isNamespaceShortcut === true
      : /[\\/]["']?$/.test(item.value);
    if (reopen) this.#requestSuggestions(true);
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
  #requestSuggestions(force = false, requery = false): void {
    const provider = this.#provider;
    if (!provider || this.#disposed) return;
    const text = this.#text();
    const query = `${this.#cursor()}\u0000${text}`;
    if (!force && !requery && query === this.#suggestionQuery) return;
    this.#suggestionQuery = query;
    const request = ++this.#suggestionRequest;
    this.#suggestionAbort?.abort();
    const controller = new AbortController();
    this.#suggestionAbort = controller;
    const { line, col } = this.#caret();
    const lines = text.split("\n");
    const lock = this.#mentionLock !== undefined && text === this.#lockText ? this.#mentionLock : undefined;
    if (lock === undefined) {
      this.#mentionLock = undefined;
      this.#lockText = undefined;
    }
    const current = () =>
      request === this.#suggestionRequest && !this.#disposed && !controller.signal.aborted;
    void (async () => {
      try {
        // The host's unified mention palette: a synchronous frame first, then its async pass.
        if (!force && provider.trySyncMentionCompletion) {
          const sync = provider.trySyncMentionCompletion(lines, line, col, lock);
          if (sync) {
            if (!current()) return;
            this.#showMention(sync, !sync.hasAsyncPending || !provider.getMentionSuggestions);
            if (!sync.hasAsyncPending || !provider.getMentionSuggestions) return;
            const final = await provider.getMentionSuggestions(
              lines,
              line,
              col,
              controller.signal,
              partial => {
                if (current()) this.#showMention(partial, false);
              },
              lock,
            );
            if (!current()) return;
            this.#showMention(final, true);
            return;
          }
        }
        // Tab with no row to accept: the provider's forced listing (files, or the keyword wrapper's).
        if (force && provider.getForceFileSuggestions) {
          if (provider.shouldTriggerFileCompletion?.(lines, line, col) !== false) {
            const files = await provider.getForceFileSuggestions(lines, line, col, controller.signal);
            if (!current()) return;
            if (files) this.#show(files.items, files.prefix);
            else this.#clearSuggestions();
            return;
          }
        }
        const result = await provider.getSuggestions(lines, line, col, controller.signal);
        if (!current()) return;
        if (result) this.#show(result.items, result.prefix);
        else this.#clearSuggestions();
      } catch {
        if (!current()) return;
        // A broken provider must never take typing down with it.
        this.#provider = undefined;
        this.#clearSuggestions();
      }
    })();
  }

  /** Show a provider frame, keeping the selected row when the query is unchanged. */
  #show(items: readonly AutocompleteItem[], prefix: string, mention?: MentionPaletteView): void {
    const visible = items.filter(item => !isActionItem(item));
    const previous =
      prefix === this.#suggestionPrefix ? this.#suggestions()[this.#selectedSuggestion()]?.value : undefined;
    const kept = previous === undefined ? -1 : visible.findIndex(item => item.value === previous);
    if (prefix !== this.#suggestionPrefix) this.#chosen = false;
    this.#suggestionPrefix = prefix;
    this.#mention = mention;
    if (visible.length === 0 && mention === undefined) {
      this.#clearSuggestions();
      return;
    }
    this.#suggestions.set(visible);
    this.#selectedSuggestion.set(Math.max(0, kept));
  }

  /** Show one unified-mention frame; a scope entry stays open while it lists nothing. */
  #showMention(snapshot: MentionSnapshot | null, final: boolean): void {
    if (!snapshot) {
      this.#clearSuggestions();
      return;
    }
    const mention = snapshot.mention;
    const scopeEntry = mention.trigger === "@" && mention.typed === "" && mention.scopes.length > 0;
    if (snapshot.items.length === 0 && !scopeEntry && !mention.loading && final) {
      this.#clearSuggestions();
      return;
    }
    this.#show(snapshot.items, snapshot.prefix, mention);
  }

  /** A mention with nothing typed after its `@`: Tab walks its scopes. */
  #scopeEntry(): boolean {
    const mention = this.#mention;
    return mention !== undefined && mention.trigger === "@" && mention.typed === "" && mention.scopes.length > 0;
  }

  /** Rewrite the mention token in the next scope, keeping what is typed after it. */
  #cycleScope(step: 1 | -1): boolean {
    const mention = this.#mention;
    if (!mention || mention.scopes.length === 0) return false;
    const at = mention.scope === undefined ? -1 : mention.scopes.findIndex(scope => scope.id === mention.scope);
    const count = mention.scopes.length;
    const next = at === -1 ? (step === 1 ? 0 : count - 1) : (at + step + count) % count;
    const scope = mention.scopes[next]!.id;
    const token = scopeToken(scope, mention.typed);
    const cursor = this.#cursor();
    const from = cursor - this.#suggestionPrefix.length;
    const text = this.#text();
    if (from < 0 || text.slice(from, cursor) !== this.#suggestionPrefix) return false;
    this.#mentionLock = scope === "files" ? "files" : undefined;
    this.#lockText = this.#mentionLock === undefined ? undefined : `${text.slice(0, from)}${token}${text.slice(cursor)}`;
    this.#replaceRange(from, cursor, token, false, true);
    return true;
  }

  /** Replace one range in the draft as a single undo step, then re-query. */
  #replaceRange(from: number, to: number, insert: string, force = false, requery = false): void {
    const current = this.#text();
    this.#undo.push({ text: current, cursor: this.#cursor() });
    if (this.#undo.length > UNDO_LIMIT) this.#undo.shift();
    this.#chip = undefined;
    this.#text.set(`${current.slice(0, from)}${insert}${current.slice(to)}`);
    this.#cursor.set(from + insert.length);
    this.#historyIndex = -1;
    this.#options.onChange?.();
    this.#requestSuggestions(force, requery);
  }

  /** Submit the draft; Enter on a description-only row uses the same path. */
  #submit(): void {
    const text = this.#text();
    if (text.trim() !== "") {
      this.#history.unshift(text);
      if (this.#history.length > HISTORY_LIMIT) this.#history.pop();
    }
    this.#historyIndex = -1;
    this.#options.onSubmit(text);
    this.#dismissSuggestions();
  }

  #clearSuggestions(): void {
    this.#suggestions.set([]);
    this.#selectedSuggestion.set(0);
    this.#suggestionPrefix = "";
    this.#mention = undefined;
    this.#mentionLock = undefined;
    this.#lockText = undefined;
    this.#chosen = false;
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
