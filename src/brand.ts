import type { Theme } from "@oh-my-pi/pi-tui";
import type { ColorMode, ThemeColor } from "@oh-my-pi/pi-tui/theme/schema";
import { colorToAnsi, FG_RESET } from "@oh-my-pi/pi-tui/theme/color";
import { getSessionAccentAnsi, getSessionAccentHex } from "@oh-my-pi/pi-tui/theme/session-color";

/** Gradient start: saturated magenta. End is the theme's borderMuted. */
const BRAND_FROM = "#ff2fd6";
/** Uppercase letters lift this far toward white so they read brightest. */
const CAP_BOOST = 0.35;

type Rgb = readonly [number, number, number];

function parseHex(hex: string): Rgb | undefined {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return undefined;
  const value = Number.parseInt(match[1]!, 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

function toHex(rgb: Rgb): string {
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

/** Per-letter truecolor across `from` → `to`; plain letters where a color will not blend. */
function paintGradient(word: string, from: string, to: string, mode: ColorMode, capBoost: number): string {
  const letters = [...word];
  return letters
    .map((letter, index) => {
      let hex = blendHex(from, to, letters.length === 1 ? 0 : index / (letters.length - 1));
      if (hex === undefined) return letter;
      if (letter !== letter.toLowerCase()) hex = blendHex(hex, "#ffffff", capBoost) ?? hex;
      return `${colorToAnsi(hex, mode)}${letter}${FG_RESET}`;
    })
    .join("");
}

/** Theme-colored gradient word; plain text when the theme cannot resolve colors. */
export function brandWord(
  theme: Theme | undefined,
  word = "ViBoard",
  brand?: { from: string; capBoost: number },
  end?: string,
): string {
  if (!theme || typeof theme.getColorHex !== "function" || typeof theme.getColorMode !== "function") return word;
  let far: string;
  let mode: ColorMode;
  try {
    far = end ?? theme.getColorHex("borderMuted");
    mode = theme.getColorMode();
  } catch {
    return word;
  }
  return paintGradient(word, brand?.from ?? BRAND_FROM, far, mode, brand?.capBoost ?? CAP_BOOST);
}

/** Accent and its 55% settle toward the frame rule; both `#rrggbb`. */
export interface SessionAccentStops {
  accent: string;
  quiet: string;
}

/** Session name's live accent stops; undefined when coloring is off, unnamed, or unresolved. */
export function sessionAccentStops(
  theme: Theme | undefined,
  name: string | undefined,
  enabled: boolean,
): SessionAccentStops | undefined {
  if (!enabled || !name || !theme || typeof theme.getColorHex !== "function") return undefined;
  try {
    const accent = getSessionAccentHex(name, theme.sessionAccentInputs);
    if (getSessionAccentAnsi(accent) === undefined) return undefined;
    return { accent, quiet: blendHex(accent, theme.getColorHex("borderMuted"), 0.55) ?? accent };
  } catch {
    return undefined;
  }
}

/** Per-letter gradient between two theme tokens; undefined when either is not a real hex color. */
export function gradientWord(
  theme: Theme | undefined,
  word: string,
  from: ThemeColor,
  to: ThemeColor,
): string | undefined {
  if (!theme || typeof theme.getColorHex !== "function" || typeof theme.getColorMode !== "function") return undefined;
  let start: string;
  let end: string;
  let mode: ColorMode;
  try {
    start = theme.getColorHex(from);
    end = theme.getColorHex(to);
    mode = theme.getColorMode();
  } catch {
    return undefined;
  }
  if (!parseHex(start) || !parseHex(end)) return undefined;
  return paintGradient(word, start, end, mode, 0);
}