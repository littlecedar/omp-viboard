import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AutocompleteProvider } from "@oh-my-pi/pi-coding-agent/autocomplete/autocomplete";
import type { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import {
  composerAutocomplete,
  composerSettingsFrom,
  DEFAULT_COMPOSER_SETTINGS,
} from "../src/composer";

function fakeSettings(values: Record<string, unknown>): Settings {
  return {
    revision: 0,
    valueCache: [],
    warnState: { invalid: new Map() },
    rawValue(setting: { segments: readonly string[] }) {
      return values[setting.segments.join(".")];
    },
  } as unknown as Settings;
}

describe("composer settings", () => {
  test("maps host composer settings and filters magic keywords", () => {
    const settings = composerSettingsFrom(
      fakeSettings({
        autocompleteMaxVisible: 7,
        "tui.vimMode": true,
        "tui.vimModeDisplay": "icon",
        "spelling.typoDetection": false,
        "spelling.autocorrect": true,
        "spelling.autocomplete": "off",
        "tui.imeSafeCursor": true,
        "magicKeywords.orchestrate": false,
      }),
    );
    expect(settings).toMatchObject({
      autocompleteMaxVisible: 7,
      vimMode: true,
      vimModeDisplay: "icon",
      spelling: { typoDetection: false, autocorrect: true, autocomplete: "off" },
      imeSafeCursor: true,
    });
    expect(settings.magicKeywords).toContain("ultrathink");
    expect(settings.magicKeywords).toContain("chillax");
    expect(settings.magicKeywords).not.toContain("orchestrate");
  });

  test("disabled magic keywords are empty", () => {
    const settings = composerSettingsFrom(fakeSettings({ "magicKeywords.enabled": false }));
    expect(settings.magicKeywords).toEqual([]);
  });

  test("defaults mirror the host composer", () => {
    expect(DEFAULT_COMPOSER_SETTINGS).toMatchObject({
      autocompleteMaxVisible: 10,
      vimMode: false,
      vimModeDisplay: "text",
      spelling: { typoDetection: true, autocorrect: false, autocomplete: "auto" },
      imeSafeCursor: false,
    });
    expect(DEFAULT_COMPOSER_SETTINGS.magicKeywords).toContain("orchestrate");
  });
});

describe("composer autocomplete", () => {
  test("offers and applies magic keyword completions on Tab", async () => {
    const provider: AutocompleteProvider = composerAutocomplete(DEFAULT_COMPOSER_SETTINGS, process.cwd());
    const found = await provider.getForceFileSuggestions!(["say orch"], 0, 8);
    expect(found).toMatchObject({
      prefix: "orch",
      items: [expect.objectContaining({ value: "orchestrate", description: "magic keyword" })],
    });
    const applied = provider.applyCompletion(
      ["say orch"],
      0,
      8,
      { value: "orchestrate", label: "orchestrate", description: "magic keyword" },
      "orch",
    );
    expect(applied.lines).toEqual(["say orchestrate"]);
    expect(applied.cursorCol).toBe(15);
  });

  test("keeps @file completion through the base provider", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "viboard-composer-"));
    try {
      await writeFile(join(cwd, "alpha.txt"), "x");
      const provider = composerAutocomplete(DEFAULT_COMPOSER_SETTINGS, cwd);
      const found = await provider.getSuggestions(["@alpha"], 0, 6);
      expect(found?.items.some(item => item.value.includes("alpha.txt"))).toBe(true);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  test("never offers a hotword when magic keywords are disabled", async () => {
    const provider = composerAutocomplete({ ...DEFAULT_COMPOSER_SETTINGS, magicKeywords: [] }, process.cwd());
    const found = await provider.getForceFileSuggestions!(["say orch"], 0, 8);
    expect(found === null || !found.items.some(item => item.description === "magic keyword")).toBe(true);
  });

  test("lists a directory, applies files with a space and directories without, and matches commands", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "viboard-composer-"));
    try {
      await mkdir(join(cwd, "src"));
      await writeFile(join(cwd, "src", "alpha.ts"), "");
      const settings = { ...DEFAULT_COMPOSER_SETTINGS, magicKeywords: [] };
      const provider = composerAutocomplete(settings, cwd, [{ name: "model", description: "Pick model" }]);
      const directory = await provider.getSuggestions(["@src/"], 0, 5);
      expect(directory).toMatchObject({
        prefix: "@src/",
        items: [expect.objectContaining({ value: "@src/alpha.ts" })],
      });
      expect(provider.applyCompletion(["@src/"], 0, 5, { value: "@src/alpha.ts", label: "alpha.ts" }, "@src/").lines).toEqual([
        "@src/alpha.ts ",
      ]);
      expect(provider.applyCompletion(["@s"], 0, 2, { value: "@src/", label: "src/" }, "@s").lines).toEqual(["@src/"]);
      expect(await provider.getSuggestions(["/mod"], 0, 4)).toMatchObject({
        prefix: "/mod",
        items: [expect.objectContaining({ value: "/model" })],
      });
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
});
