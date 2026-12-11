import { describe, expect, test } from "bun:test";
import type {
  AutocompleteItem,
  AutocompleteProvider,
} from "@oh-my-pi/pi-coding-agent/autocomplete/autocomplete";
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

function fakeBase(overrides: Partial<AutocompleteProvider> = {}): AutocompleteProvider {
  return {
    getSuggestions: async () => null,
    applyCompletion: (lines, cursorLine, cursorCol, item, prefix) => {
      const current = lines[cursorLine] ?? "";
      const before = current.slice(0, cursorCol - prefix.length);
      return {
        lines: lines.map((line, index) => (index === cursorLine ? `${before}${item.value}${current.slice(cursorCol)}` : line)),
        cursorLine,
        cursorCol: before.length + item.value.length,
      };
    },
    ...overrides,
  };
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
    const provider = composerAutocomplete(DEFAULT_COMPOSER_SETTINGS, fakeBase());
    const found = await provider.getForceFileSuggestions!(["say orch"], 0, 8);
    expect(found).toMatchObject({
      prefix: "orch",
      items: [expect.objectContaining({ value: "orchestrate", description: "magic keyword" })],
    });
    const applied = provider.applyCompletion!(
      ["say orch"],
      0,
      8,
      { value: "orchestrate", label: "orchestrate", description: "magic keyword" },
      "orch",
    );
    expect(applied.lines).toEqual(["say orchestrate"]);
    expect(applied.cursorCol).toBe(15);
  });

  test("delegates plain suggestions and applies to the host provider", async () => {
    const calls: string[] = [];
    const base = fakeBase({
      getSuggestions: async () => {
        calls.push("suggest");
        return { items: [{ value: "@alpha", label: "alpha" }], prefix: "@" };
      },
    });
    const provider = composerAutocomplete(DEFAULT_COMPOSER_SETTINGS, base);
    expect(await provider.getSuggestions(["@"], 0, 1)).toMatchObject({ prefix: "@" });
    expect(calls).toEqual(["suggest"]);
    const item: AutocompleteItem = { value: "@alpha", label: "alpha" };
    expect(provider.applyCompletion!(["@"], 0, 1, item, "@").lines).toEqual(["@alpha"]);
  });

  test("forwards the host mention and inline-replacement paths", () => {
    const snapshot = {
      items: [],
      prefix: "@",
      mention: { scopes: [], typed: "", trigger: "@" as const },
    };
    const inline = { replaceLen: 1, insert: "x" };
    const base = Object.assign(fakeBase(), {
      trySyncMentionCompletion: () => snapshot,
      getMentionSuggestions: async () => snapshot,
      applyMentionCompletion: () => ({ lines: ["@m:"], cursorLine: 0, cursorCol: 3 }),
      trySyncInlineReplace: () => inline,
    });
    const provider = composerAutocomplete(DEFAULT_COMPOSER_SETTINGS, base);
    expect(provider.trySyncMentionCompletion?.(["@"], 0, 1)).toBe(snapshot);
    expect(provider.trySyncInlineReplace?.(":smile:")).toBe(inline);
    expect(provider.applyMentionCompletion?.(["@"], 0, 1, { value: "@m:", label: "m" }, "@")).toMatchObject({
      cursorCol: 3,
    });
  });

  test("never offers a hotword when magic keywords are disabled", async () => {
    const provider = composerAutocomplete({ ...DEFAULT_COMPOSER_SETTINGS, magicKeywords: [] }, fakeBase());
    const found = await provider.getForceFileSuggestions!(["say orch"], 0, 8);
    expect(found === null || !found.items.some(item => item.description === "magic keyword")).toBe(true);
  });

  test("falls back to the host's forced file listing when no keyword matches", async () => {
    const base = fakeBase({
      getForceFileSuggestions: async () => ({ items: [{ value: "@alpha", label: "alpha" }], prefix: "@a" }),
    });
    const provider = composerAutocomplete(DEFAULT_COMPOSER_SETTINGS, base);
    expect(await provider.getForceFileSuggestions!(["@a"], 0, 2)).toMatchObject({ prefix: "@a" });
  });
});
