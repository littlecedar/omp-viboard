import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";
import { type ColorDepth, FG_DEFAULT, fgSgr } from "@oh-my-pi/pi-tui/theme/color";
import { neutralGray } from "./tui/accent";
import { blendHex, parseHex, themeHex, type ThemeColor } from "./tui/theme";

/** Gradient start: saturated magenta. End is the theme's borderMuted. */
const BRAND_FROM = "#ff2fd6";
/** Uppercase letters lift this far toward white so they read brightest. */
const CAP_BOOST = 0.35;

/** Per-letter color across `from` → `to`; plain letters where a color will not blend. */
function paintGradient(word: string, from: string, to: string, depth: ColorDepth, capBoost: number): string {
  const letters = [...word];
  return letters
    .map((letter, index) => {
      let hex = blendHex(from, to, letters.length === 1 ? 0 : index / (letters.length - 1));
      if (hex === undefined) return letter;
      if (letter !== letter.toLowerCase()) hex = blendHex(hex, "#ffffff", capBoost) ?? hex;
      return `${fgSgr(hex, depth)}${letter}${FG_DEFAULT}`;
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
  if (!theme) return word;
  try {
    return paintGradient(
      word,
      brand?.from ?? BRAND_FROM,
      end ?? theme.hex("borderMuted"),
      theme.depth,
      brand?.capBoost ?? CAP_BOOST,
    );
  } catch {
    return word;
  }
}

/**
 * Per-letter gradient between two theme tokens; undefined when either is not a real hex color.
 * A `palette` paints fixed stops instead, with the tokens only gating that fallback.
 */
export function gradientWord(
  theme: Theme | undefined,
  word: string,
  from: ThemeColor,
  to: ThemeColor,
  palette?: { from: string; to: string },
): string | undefined {
  if (!theme) return undefined;
  try {
    const start = theme.hex(from);
    const end = theme.hex(to);
    if (!parseHex(start) || !parseHex(end)) return undefined;
    return paintGradient(word, palette?.from ?? start, palette?.to ?? end, theme.depth, 0);
  } catch {
    return undefined;
  }
}

/**
 * Scrollbar glyph paints for a dark theme: the thumb is a neutral gray at the theme's rule
 * brightness and the track 35% darker; undefined keeps the host look.
 */
export function scrollbarPaints(
  theme: Theme | undefined,
): { track: (text: string) => string; thumb: (text: string) => string } | undefined {
  if (!theme || theme.dark !== true) return undefined;
  try {
    const thumb = themeHex(theme, "borderMuted");
    if (thumb === undefined) return undefined;
    const gray = neutralGray(thumb);
    if (gray === undefined) return undefined;
    const track = blendHex(gray, "#000000", 0.35)!;
    const wrap = (hex: string) => (text: string): string => `${fgSgr(hex, theme.depth)}${text}${FG_DEFAULT}`;
    return { track: wrap(track), thumb: wrap(gray) };
  } catch {
    return undefined;
  }
}
