import { describe, expect, test } from "bun:test";
import { getAgentDir } from "@oh-my-pi/pi-utils/dirs";
import { DEFAULT_STYLE_SETTINGS, parseStyleYaml, styleFilePaths, styleFrom } from "../src/style";

describe("style settings", () => {
  test("defaults are the built-in magenta brand and six glow cells", () => {
    expect(DEFAULT_STYLE_SETTINGS).toEqual({
      brand: { from: "#ff2fd6", capBoost: 0.35 },
      glow: { cells: 6, enabled: true },
    });
    expect(styleFrom({})).toEqual(DEFAULT_STYLE_SETTINGS);
  });

  test("parses the two-level YAML subset with comments and quoted or bare values", () => {
    const text = [
      "# board look",
      "brand:",
      '  from: "#00ff00"   # gradient start',
      "  capBoost: 0.5",
      "",
      "glow:",
      "  cells: 3",
      "  enabled: false",
      "  note: plain",
      "  wrong line without colon",
      "   bad: indent",
    ].join("\n");
    expect(parseStyleYaml(text)).toEqual({
      brand: { from: "#00ff00", capBoost: 0.5 },
      glow: { cells: 3, enabled: false, note: "plain", bad: "indent" },
    });
    expect(styleFrom(parseStyleYaml(text))).toEqual({
      brand: { from: "#00ff00", capBoost: 0.5 },
      glow: { cells: 3, enabled: false },
    });
  });

  test("parses single quotes, booleans, and negative numbers", () => {
    expect(parseStyleYaml("glow:\n  cells: '2'\n  enabled: true\n  capBoost: -1.5")).toEqual({
      glow: { cells: "2", enabled: true, capBoost: -1.5 },
    });
  });

  test("invalid hex and wrong types fall back to defaults", () => {
    expect(
      styleFrom({
        brand: { from: "magenta", capBoost: "loud" },
        glow: { cells: "six", enabled: "yes" },
      }),
    ).toEqual(DEFAULT_STYLE_SETTINGS);
    expect(styleFrom({ brand: "#00ff00", glow: ["cells"] })).toEqual(DEFAULT_STYLE_SETTINGS);
    expect(styleFrom(parseStyleYaml("brand:\n  from: not-a-color"))).toEqual(DEFAULT_STYLE_SETTINGS);
  });

  test("clamps capBoost and cells", () => {
    expect(styleFrom({ brand: { capBoost: 2 }, glow: { cells: 99 } })).toEqual({
      brand: { from: "#ff2fd6", capBoost: 1 },
      glow: { cells: 12, enabled: true },
    });
    expect(styleFrom({ brand: { capBoost: -1 }, glow: { cells: -3 } })).toEqual({
      brand: { from: "#ff2fd6", capBoost: 0 },
      glow: { cells: 0, enabled: true },
    });
    expect(styleFrom({ glow: { cells: 4.6 } }).glow.cells).toBe(5);
  });

  test("unknown keys are ignored and hex case is normalized", () => {
    expect(
      styleFrom({ brand: { from: "#ABCDEF", zap: 1 }, glow: { cells: 2, halo: true }, extra: "x" }),
    ).toEqual({
      brand: { from: "#abcdef", capBoost: 0.35 },
      glow: { cells: 2, enabled: true },
    });
  });

  test("parses the documented README example", () => {
    const example = [
      "brand:",
      '  from: "#ff2fd6"   # gradient start; end stays the theme\'s borderMuted',
      "  capBoost: 0.35    # 0..1, how far capitals lift toward white",
      "glow:",
      "  cells: 6          # 0..12 border cells fading accent into muted each side of a junction",
      "  enabled: true",
    ].join("\n");
    expect(styleFrom(parseStyleYaml(example))).toEqual(DEFAULT_STYLE_SETTINGS);
  });

  test("style files resolve project first, then user", () => {
    const paths = styleFilePaths("/tmp/viboard");
    expect(paths.project).toBe("/tmp/viboard/.omp/omp-viboard/style.yaml");
    expect(paths.user).toBe(`${getAgentDir()}/omp-viboard/style.yaml`);
    expect(Object.values(paths)).toEqual([paths.project, paths.user]);
  });
});