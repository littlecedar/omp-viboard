/** What the board needs from a theme: colors, hex stops and the resolved symbol set. */
import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";
import { FG_DEFAULT, fgSgr } from "@oh-my-pi/pi-tui/theme/color";
import type { ShimmerTiers } from "@oh-my-pi/pi-tui/text/shimmer";

export type BoardTheme = Theme;
export type ThemeColor = string;
export type StyleFn = (color: ThemeColor, text: string) => string;

/** The hex a color key stands for, or undefined when the theme does not paint it. */
export function themeHex(theme: Theme, key: string): string | undefined {
  return theme.has(key) ? theme.hex(key) : undefined;
}

export type Rgb = readonly [number, number, number];

export function parseHex(hex: string): Rgb | undefined {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return undefined;
  const value = Number.parseInt(match[1]!, 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

export function toHex(rgb: Rgb): string {
  const [r, g, b] = rgb;
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

/** Interpolate two `#rrggbb` colors; undefined when either is not a hex color. */
export function blendHex(from: string, to: string, t: number): string | undefined {
  const a = parseHex(from);
  const b = parseHex(to);
  if (!a || !b) return undefined;
  const at = Math.max(0, Math.min(1, t));
  return toHex([
    Math.round(a[0] + (b[0] - a[0]) * at),
    Math.round(a[1] + (b[1] - a[1]) * at),
    Math.round(a[2] + (b[2] - a[2]) * at),
  ]);
}

/** The board's three shimmer stops, in the theme's own tokens. */
export function shimmerTiers(theme: Theme): ShimmerTiers {
  return {
    low: text => theme.style("muted", text),
    mid: text => theme.style("text", text),
    high: text => theme.style("accent", text),
  };
}

/** Shimmer stops tinted from one theme token: the base colour, then two blends toward the theme's text colour. */
export function tintedShimmerTiers(theme: Theme, token: string): ShimmerTiers {
  const solid = (text: string) => theme.style(token, text);
  let base: string | undefined;
  let toward: string | undefined;
  try {
    base = themeHex(theme, token);
    toward = themeHex(theme, "text");
  } catch {
    base = undefined;
  }
  if (base === undefined || parseHex(base) === undefined) {
    return { low: solid, mid: solid, high: solid };
  }
  toward = toward ?? (theme.dark ? "#ffffff" : "#000000");
  const paint = (hex: string) => (text: string) => `${fgSgr(hex, theme.depth)}${text}${FG_DEFAULT}`;
  return {
    low: paint(base),
    mid: paint(blendHex(base, toward, 0.35) ?? base),
    high: paint(blendHex(base, toward, 0.7) ?? base),
  };
}
