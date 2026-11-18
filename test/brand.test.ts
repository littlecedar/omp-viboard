import { describe, expect, test } from "bun:test";
import type { Theme } from "@oh-my-pi/pi-tui";
import { getSessionAccentHex } from "@oh-my-pi/pi-tui/theme/session-color";
import { blendHex, brandWord, sessionAccentStops } from "../src/brand";

const theme = {
  getColorHex: (color: string) => (color === "borderMuted" ? "#303030" : "#e5e5e7"),
  getColorMode: () => "truecolor",
} as unknown as Theme;

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

/** Per-letter luma from the truecolor SGR that wraps each grapheme. */
function letters(word: string): Array<{ letter: string; luma: number }> {
  const out: Array<{ letter: string; luma: number }> = [];
  for (const match of word.matchAll(/\x1b\[38;2;(\d+);(\d+);(\d+)m(.)\x1b\[39m/g)) {
    const [, r, g, b, letter] = match;
    out.push({
      letter: letter!,
      luma: 0.2126 * Number(r) + 0.7152 * Number(g) + 0.0722 * Number(b),
    });
  }
  return out;
}

describe("brand word", () => {
  test("colors ViBoard letter by letter as a left-to-right gradient", () => {
    const out = brandWord(theme);
    expect(out.replace(ANSI, "")).toBe("ViBoard");
    expect(out.startsWith("\x1b[38;2;")).toBe(true);
    expect(letters(out)).toHaveLength(7);
  });

  test("uppercase letters are brighter and the fade is monotone", () => {
    const byLetter = new Map(letters(brandWord(theme)).map(({ letter, luma }) => [letter, luma]));
    const [v, i, b, o, a, r, d] = ["V", "i", "B", "o", "a", "r", "d"].map(letter => byLetter.get(letter)!);
    expect(v).toBeGreaterThan(i!);
    expect(b).toBeGreaterThan(i!);
    expect(b).toBeGreaterThan(o!);
    expect(i!).toBeGreaterThan(o!);
    expect(o!).toBeGreaterThan(a!);
    expect(a!).toBeGreaterThan(r!);
    expect(r!).toBeGreaterThan(d!);
  });

  test("falls back to plain text without theme color support", () => {
    expect(brandWord(undefined)).toBe("ViBoard");
    expect(brandWord({} as Theme)).toBe("ViBoard");
    expect(
      brandWord({
        getColorHex: () => {
          throw new Error("no theme");
        },
        getColorMode: () => "truecolor",
      } as unknown as Theme),
    ).toBe("ViBoard");
  });

  test("no style argument keeps the built-in magenta gradient", () => {
    expect(brandWord(theme, "ViBoard", undefined)).toBe(brandWord(theme));
    const missing = letters(brandWord(theme)).map(entry => entry.luma);
    const explicit = letters(brandWord(theme, "ViBoard", { from: "#ff2fd6", capBoost: 0.35 })).map(e => e.luma);
    expect(explicit).toEqual(missing);
  });

  test("custom from and capBoost set the gradient start and capital lift", () => {
    const green = letters(brandWord(theme, "ViBoard", { from: "#00ff00", capBoost: 0 })).map(entry => entry.luma);
    // "V" keeps the raw start color when no capital lift is applied; lowercase still fades toward borderMuted.
    expect(green[0]).toBeCloseTo(0.7152 * 255, 5);
    expect(green[1]).toBeLessThan(green[0]!);
    const white = letters(brandWord(theme, "ViBoard", { from: "#00ff00", capBoost: 1 })).map(entry => entry.luma);
    expect(white[0]).toBeCloseTo(255, 5);
    expect(brandWord(theme, "ViBoard", { from: "not-a-color", capBoost: 0.35 })).toBe("ViBoard");
  });

  test("blendHex interpolates and rejects non-hex input", () => {
    expect(blendHex("#000000", "#ffffff", 0.5)).toBe("#808080");
    expect(blendHex("#ff0000", "#0000ff", 0)).toBe("#ff0000");
    expect(blendHex("red", "#ffffff", 0.5)).toBeUndefined();
  });

  test("session accent stops derive the host accent and settle it toward the rule", () => {
    const inputs = { accentHex: "#3b82f6", colorHexes: ["#ff2fd6", "#3b82f6"], surfaceLuminance: undefined };
    const accentTheme = { ...theme, sessionAccentInputs: inputs } as unknown as Theme;
    const stops = sessionAccentStops(accentTheme, "Fix context rows", true);
    const accent = getSessionAccentHex("Fix context rows", inputs);
    expect(stops).toEqual({ accent, quiet: blendHex(accent, "#303030", 0.55)! });
    // A theme that cannot resolve borderMuted keeps the accent flat.
    const flat = sessionAccentStops(
      { ...accentTheme, getColorHex: () => "" } as unknown as Theme,
      "Fix context rows",
      true,
    );
    expect(flat).toEqual({ accent, quiet: accent });
  });

  test("dark theme stops end neutral while light keeps the tinted blend", () => {
    const inputs = { accentHex: "#3b82f6", colorHexes: ["#ff2fd6", "#3b82f6"], surfaceLuminance: undefined };
    const accent = getSessionAccentHex("Fix context rows", inputs);
    const dark = {
      ...theme,
      isLight: false,
      getColorHex: (color: string) => (color === "borderMuted" ? "#2b3440" : "#e5e5e7"),
      sessionAccentInputs: inputs,
    } as unknown as Theme;
    const stops = sessionAccentStops(dark, "Fix context rows", true)!;
    // Rec.709 luma of #2b3440 is 51: same quiet brightness, no tint.
    expect(stops).toEqual({ accent, quiet: "#333333" });
    const [r, g, b] = [stops.quiet.slice(1, 3), stops.quiet.slice(3, 5), stops.quiet.slice(5, 7)];
    expect(new Set([r, g, b]).size).toBe(1);
    const luma = (hex: string): number => {
      const value = Number.parseInt(hex.slice(1), 16);
      return 0.2126 * ((value >> 16) & 0xff) + 0.7152 * ((value >> 8) & 0xff) + 0.0722 * (value & 0xff);
    };
    expect(luma(stops.quiet)).toBeLessThan(luma(accent));
    // Light mode keeps today's blend byte for byte.
    const light = { ...dark, isLight: true } as unknown as Theme;
    expect(sessionAccentStops(light, "Fix context rows", true)).toEqual({
      accent,
      quiet: blendHex(accent, "#2b3440", 0.55)!,
    });
    // A dark theme without a resolvable borderMuted ends on the constant neutral.
    const bare = { ...dark, getColorHex: () => "" } as unknown as Theme;
    expect(sessionAccentStops(bare, "Fix context rows", true)).toEqual({ accent, quiet: "#3a3a3a" });
  });

  test("session accent stops stay undefined when off, unnamed, or unresolvable", () => {
    const inputs = { accentHex: "#3b82f6", colorHexes: [], surfaceLuminance: undefined };
    const accentTheme = { ...theme, sessionAccentInputs: inputs } as unknown as Theme;
    expect(sessionAccentStops(accentTheme, "Fix context rows", false)).toBeUndefined();
    expect(sessionAccentStops(accentTheme, undefined, true)).toBeUndefined();
    expect(sessionAccentStops(accentTheme, "", true)).toBeUndefined();
    expect(sessionAccentStops(theme, "Fix context rows", true)).toBeUndefined();
    expect(sessionAccentStops(undefined, "Fix context rows", true)).toBeUndefined();
    const throwing = {
      ...theme,
      get sessionAccentInputs(): never {
        throw new Error("theme unavailable");
      },
    } as unknown as Theme;
    expect(sessionAccentStops(throwing, "Fix context rows", true)).toBeUndefined();
    expect(
      sessionAccentStops(
        {
          ...accentTheme,
          getColorHex: () => {
            throw new Error("no theme");
          },
        } as unknown as Theme,
        "Fix context rows",
        true,
      ),
    ).toBeUndefined();
  });

  test("brandWord end argument moves only the tail", () => {
    const base = letters(brandWord(theme)).map(entry => entry.luma);
    const red = letters(brandWord(theme, "ViBoard", undefined, "#ff0000")).map(entry => entry.luma);
    expect(red[0]).toBe(base[0]!);
    expect(red.at(-1)).not.toBe(base.at(-1));
    expect(red.at(-1)!).toBeCloseTo(0.2126 * 255, 5);
    // The three-argument call stays byte-identical to the two-argument one.
    expect(brandWord(theme, "ViBoard", undefined)).toBe(brandWord(theme));
  });
});