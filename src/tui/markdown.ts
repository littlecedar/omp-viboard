/** Markdown rows through the host's own renderer, themed by the board's theme. */
import { renderMarkdown } from "@oh-my-pi/pi-tui/text/markdown/render";
import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";

/** `text` as rows at `width`, following the host's Markdown look (colorful, mermaid); `textStyle` draws every prose run. */
export function markdownRows(text: string, width: number, theme: Theme, textStyle?: string): readonly string[] {
  return renderMarkdown(text, width, { theme, paddingX: 0, paddingY: 0, ...(textStyle === undefined ? {} : { textStyle }) });
}
