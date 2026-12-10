import { describe, expect, test } from "bun:test";
import { sessionAccentHex } from "../src/tui/accent";
import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";
import { blendHex } from "../src/tui/theme";
import { sessionAccentStops } from "../src/tui/accent";
import { brandWord } from "../src/brand";
import { fakeTheme } from "./helpers/tui";

const HEX: Record<string, string> = {
  borderMuted: "#303030",
  accent: "#3b82f6",
  border: "#4b5563",
  statusLineBg: "#1f2937",
};
const theme = fakeTheme({ has: () => true, hex: color => HEX[color] ?? "#e5e5e7" });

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
    expect(brandWord(fakeTheme())).toBe("ViBoard");
    expect(
      brandWord(
        fakeTheme({
          hex: () => {
            throw new Error("no theme");
          },
        }),
      ),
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
    const accent = sessionAccentHex(theme, "Fix context rows")!;
    // A dark theme ends on one neutral gray at borderMuted's own brightness.
    expect(sessionAccentStops(theme, "Fix context rows", true)).toEqual({ accent, quiet: "#303030", dark: true });
    // A light theme that cannot resolve borderMuted keeps the accent flat.
    const flatTheme = fakeTheme({
      dark: false,
      has: () => true,
      hex: color => (color === "statusLineBg" ? "#ffffff" : ""),
    });
    const flatAccent = sessionAccentHex(flatTheme, "Fix context rows")!;
    expect(sessionAccentStops(flatTheme, "Fix context rows", true)).toEqual({
      accent: flatAccent,
      quiet: flatAccent,
      dark: false,
    });
  });

  test("dark theme stops end neutral while light keeps the tinted blend", () => {
    const accent = sessionAccentHex(theme, "Fix context rows")!;
    const stops = sessionAccentStops(theme, "Fix context rows", true)!;
    // A dark theme ends on one untinted gray at borderMuted's own brightness.
    const [r, g, b] = [stops.quiet.slice(1, 3), stops.quiet.slice(3, 5), stops.quiet.slice(5, 7)];
    expect(new Set([r, g, b]).size).toBe(1);
    const luma = (hex: string): number => {
      const value = Number.parseInt(hex.slice(1), 16);
      return 0.2126 * ((value >> 16) & 0xff) + 0.7152 * ((value >> 8) & 0xff) + 0.0722 * (value & 0xff);
    };
    expect(luma(stops.quiet)).toBeLessThan(luma(accent));
    // Light mode keeps today's blend byte for byte.
    const light = fakeTheme({
      dark: false,
      has: () => true,
      hex: color => (color === "statusLineBg" ? "#ffffff" : (HEX[color] ?? "#e5e5e7")),
    });
    const lightAccent = sessionAccentHex(light, "Fix context rows")!;
    expect(sessionAccentStops(light, "Fix context rows", true)).toEqual({
      accent: lightAccent,
      quiet: blendHex(lightAccent, "#303030", 0.55)!,
      dark: false,
    });
    // A dark theme without a resolvable borderMuted ends on the constant neutral.
    const bare = fakeTheme({ has: () => false, hex: () => "" });
    expect(sessionAccentStops(bare, "Fix context rows", true)).toEqual({
      accent: sessionAccentHex(bare, "Fix context rows")!,
      quiet: "#3a3a3a",
      dark: true,
    });
  });

  test("session accent stops stay undefined when off, unnamed, or unresolvable", () => {
    expect(sessionAccentStops(theme, "Fix context rows", false)).toBeUndefined();
    expect(sessionAccentStops(theme, undefined, true)).toBeUndefined();
    expect(sessionAccentStops(theme, "", true)).toBeUndefined();
    // A theme with no accent hex cannot name a stop.
    expect(sessionAccentStops(fakeTheme(), "Fix context rows", true)).toBeUndefined();
    expect(sessionAccentStops(undefined, "Fix context rows", true)).toBeUndefined();
    expect(
      sessionAccentStops(
        fakeTheme({
          has: () => true,
          hex: () => {
            throw new Error("no theme");
          },
        }),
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
