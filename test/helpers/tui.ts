/** Shared host fakes: a plain theme, the test Markdown seam, a terminal host, keys and pastes. */
import type { KeyEvent, PasteEvent } from "@oh-my-pi/pi-tui";
import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";
import { ThemeSymbols } from "@oh-my-pi/pi-tui/theme/symbols";
import { type StaticEnvironment, staticEnvironment } from "@oh-my-pi/pi-tui/term/paint";
import { renderMarkdown } from "@oh-my-pi/pi-tui/text/markdown/render";
import { wrap } from "@oh-my-pi/pi-tui/text/width";

/** A theme that paints no colors: every token is the bare text, and no hex resolves. */
export function fakeTheme(overrides: Partial<Theme> = {}): Theme {
  const theme: Theme = {
    name: "test",
    dark: true,
    depth: "truecolor",
    style: (_tokens, text) => text,
    fg: (_color, text) => text,
    fgResolved: (_color, text) => text,
    bg: (_color, text) => text,
    palette: (_slot, text) => text,
    has: () => false,
    fgSgr: () => "",
    hex: color => {
      throw new Error(`Unknown theme color: ${color}`);
    },
    symbols: new ThemeSymbols({ preset: "unicode" }),
    ...overrides,
  };
  return theme;
}

/** Markdown as plain wrapped rows: the board's `markdown` seam in tests. */
export function plainMarkdown(text: string, width: number): readonly string[] {
  const rows: string[] = [];
  for (const line of text.split("\n")) rows.push(...wrap(line, Math.max(1, width)));
  return rows;
}

/** The host's own Markdown renderer over the test theme: syntax is processed, colors stay plain. */
export function hostMarkdown(text: string, width: number, theme: Theme, textStyle?: string): readonly string[] {
  return renderMarkdown(text, Math.max(1, width), { theme, paddingX: 0, paddingY: 0, textStyle });
}

export interface FakeHost {
  terminal: { rows: number; columns: number };
  requestRender: () => void;
}

export function fakeHost(rows = 40, columns = 120): FakeHost {
  return { terminal: { rows, columns }, requestRender: () => {} };
}

/** A paint environment over `theme` with nothing focused; `setFocus(node)` draws an editor's caret. */
export function paintEnv(theme: Theme): StaticEnvironment {
  return staticEnvironment(theme, { focus: null });
}

export function key(id: string, text?: string): KeyEvent {
  return { id, text, kind: "press", raw: "" };
}

export function paste(text: string): PasteEvent {
  return { text };
}
