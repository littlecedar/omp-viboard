import { describe, expect, test } from "bun:test";
import type { Theme } from "@oh-my-pi/pi-tui";
import { blendHex, brandWord } from "../src/brand";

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
});