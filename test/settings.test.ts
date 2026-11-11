import { describe, expect, test } from "bun:test";
import { DEFAULT_KNOBS, PLUGIN_NAME, readKnobs } from "../src/settings";

const manifest = (await Bun.file(new URL("../package.json", import.meta.url)).json()) as {
  omp: { settings: Record<string, { default: unknown }> };
};

describe("settings", () => {
  test("defaults apply to an empty config", () => {
    expect(readKnobs({})).toEqual(DEFAULT_KNOBS);
    expect(PLUGIN_NAME).toBe("omp-viboard");
  });

  test("manifest defaults match DEFAULT_KNOBS", () => {
    const defaults = Object.fromEntries(
      Object.entries(manifest.omp.settings).map(([key, value]) => [key, value.default]),
    );
    expect(defaults.draftSaveDelayMs).toBe(DEFAULT_KNOBS.draftSaveDelayMs);
    expect(defaults.promptNudgeGap).toBe(DEFAULT_KNOBS.promptNudgeGap);
    expect(defaults.mouse).toBe(DEFAULT_KNOBS.mouse);
  });

  test("draftSaveDelayMs floors, accepts numeric strings, and clamps", () => {
    expect(readKnobs({ draftSaveDelayMs: 50.9 }).draftSaveDelayMs).toBe(50);
    expect(readKnobs({ draftSaveDelayMs: "1200" }).draftSaveDelayMs).toBe(1200);
    expect(readKnobs({ draftSaveDelayMs: -5 }).draftSaveDelayMs).toBe(0);
    expect(readKnobs({ draftSaveDelayMs: 0 }).draftSaveDelayMs).toBe(0);
    expect(readKnobs({ draftSaveDelayMs: 99_999 }).draftSaveDelayMs).toBe(10_000);
    for (const junk of [Number.NaN, "abc", null, undefined, true, {}]) {
      expect(readKnobs({ draftSaveDelayMs: junk }).draftSaveDelayMs).toBe(800);
    }
  });

  test("promptNudgeGap floors, accepts numeric strings, and clamps", () => {
    expect(readKnobs({ promptNudgeGap: 3 }).promptNudgeGap).toBe(3);
    expect(readKnobs({ promptNudgeGap: "2" }).promptNudgeGap).toBe(2);
    expect(readKnobs({ promptNudgeGap: 2.9 }).promptNudgeGap).toBe(2);
    expect(readKnobs({ promptNudgeGap: -1 }).promptNudgeGap).toBe(0);
    expect(readKnobs({ promptNudgeGap: 999 }).promptNudgeGap).toBe(50);
    for (const junk of [Number.NaN, "abc", null, undefined, [], {}]) {
      expect(readKnobs({ promptNudgeGap: junk }).promptNudgeGap).toBe(0);
    }
  });

  test("mouse accepts booleans and boolean strings only", () => {
    expect(readKnobs({ mouse: false }).mouse).toBe(false);
    expect(readKnobs({ mouse: "false" }).mouse).toBe(false);
    expect(readKnobs({ mouse: "true" }).mouse).toBe(true);
    expect(readKnobs({ mouse: 0 }).mouse).toBe(true);
    expect(readKnobs({ mouse: "no" }).mouse).toBe(true);
  });

  test("unknown keys are ignored", () => {
    expect(readKnobs({ nope: 1, draftSaveDelay: 5 })).toEqual(DEFAULT_KNOBS);
  });
});
