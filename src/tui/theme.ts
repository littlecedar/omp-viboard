/** What the board needs from a theme: colors, hex stops and the resolved symbol set. */
import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";
import type { ShimmerTiers } from "@oh-my-pi/pi-tui/text/shimmer";

export type BoardTheme = Theme;
export type ThemeColor = string;
export type StyleFn = (color: ThemeColor, text: string) => string;

/** The hex a color key stands for, or undefined when the theme does not paint it. */
export function themeHex(theme: Theme, key: string): string | undefined {
  return theme.has(key) ? theme.hex(key) : undefined;
}

/** The board's three shimmer stops, in the theme's own tokens. */
export function shimmerTiers(theme: Theme): ShimmerTiers {
  return {
    low: text => theme.style("muted", text),
    mid: text => theme.style("text", text),
    high: text => theme.style("accent", text),
  };
}
