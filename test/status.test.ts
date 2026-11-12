import { describe, expect, test } from "bun:test";
import { visibleWidth, type Theme } from "@oh-my-pi/pi-tui";
import type { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import {
  DEFAULT_STATUS_SETTINGS,
  inputStatusText,
  statusSettingsFrom,
  statusStripLine,
  streamStatusText,
  type BoardStatusFacts,
  type BoardUsage,
} from "../src/status";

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

const ICONS = {
  model: "⬢",
  folder: "📁",
  branch: "⑂",
  context: "◫",
  tokens: "🪙",
  throughput: "⚡",
  cost: "💲",
  time: "⏱",
  input: "⤵",
  output: "⤴",
  cache: "cache",
  git: "git",
};

const theme = {
  fg: (_color: string, text: string) => text,
  icon: ICONS,
  getSymbolPreset: () => "unicode",
} as unknown as Theme;

const style = (_color: string, text: string) => text;

function usage(overrides: Partial<BoardUsage> = {}): BoardUsage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    orchestrationInput: 0,
    orchestrationOutput: 0,
    orchestrationCacheRead: 0,
    premiumRequests: 0,
    cost: 0,
    subagentCost: 0,
    ...overrides,
  };
}

function streamText(facts: Partial<BoardStatusFacts>, extra: { streaming?: boolean; form?: boolean } = {}) {
  return streamStatusText({
    facts: { cwd: "/tmp/viboard", ...facts },
    settings: DEFAULT_STATUS_SETTINGS,
    streaming: extra.streaming ?? false,
    form: extra.form ?? false,
    theme,
    style,
  });
}

describe("status settings", () => {
  test("default preset adds session name to the input strip", () => {
    const settings = statusSettingsFrom(fakeSettings({}));
    expect(settings.stream).toEqual([]);
    expect(settings.input).toEqual(["session_name"]);
    expect(settings.path).toEqual({ abbreviate: true, maxLength: 40 });
    expect(settings.git).toEqual({
      enabled: true,
      showBranch: true,
      showStaged: true,
      showUnstaged: true,
      showUntracked: true,
    });
  });

  test("custom preset keeps supported extras in configured order", () => {
    const settings = statusSettingsFrom(
      fakeSettings({
        "statusLine.preset": "custom",
        "statusLine.leftSegments": ["token_in", "model", "pr"],
        "statusLine.rightSegments": ["cost", "time"],
      }),
    );
    expect(settings.stream).toEqual(["token_in"]);
    expect(settings.input).toEqual([]);
  });

  test("explicit empty segments do not fall back to the preset", () => {
    const settings = statusSettingsFrom(
      fakeSettings({
        "statusLine.preset": "custom",
        "statusLine.leftSegments": [],
        "statusLine.rightSegments": [],
      }),
    );
    expect(settings.stream).toEqual([]);
    expect(settings.input).toEqual([]);
  });

  test("git and path options pass through", () => {
    const settings = statusSettingsFrom(
      fakeSettings({
        "git.enabled": false,
        "statusLine.segmentOptions": {
          path: { maxLength: 12, abbreviate: false },
          git: { showUntracked: false },
        },
      }),
    );
    expect(settings.git.enabled).toBe(false);
    expect(settings.git.showUntracked).toBe(false);
    expect(settings.path).toEqual({ abbreviate: false, maxLength: 12 });
  });

  test("segment options merge over the preset defaults", () => {
    const settings = statusSettingsFrom(
      fakeSettings({
        "statusLine.preset": "minimal",
        "statusLine.segmentOptions": { git: { showUntracked: false } },
      }),
    );
    expect(settings.path).toEqual({ abbreviate: true, maxLength: 30 });
    expect(settings.git).toMatchObject({
      showBranch: true,
      showStaged: false,
      showUnstaged: false,
      showUntracked: false,
    });
  });
});

describe("status strips", () => {
  test("stream strip shows state, model, and context", () => {
    const text = streamText({
      model: "demo-model",
      contextPercent: 42,
      contextTokens: 84_000,
      contextWindow: 200_000,
    });
    expect(text).toBe("○ idle · ⬢ demo-model · ◫ 42.0%/200K");
  });

  test("stream state reflects streaming and the ask form", () => {
    expect(streamText({}, { streaming: true }).startsWith("● streaming")).toBe(true);
    expect(streamText({}, { form: true }).startsWith("● ask form")).toBe(true);
  });

test("unknown context is omitted", () => {
    expect(streamText({})).toBe("○ idle");
  });

  test("input strip shows path, git, and cost", () => {
    const text = inputStatusText({
      facts: {
        cwd: "/tmp/viboard",
        git: { branch: "main", staged: 0, unstaged: 2, untracked: 0 },
        usage: usage({ cost: 0.42 }),
      },
      settings: DEFAULT_STATUS_SETTINGS,
      streaming: false,
      form: false,
      theme,
      style,
    });
    expect(text).toBe("📁 /tmp/viboard · ⑂ main *2 · $0.42");
  });

  test("extra tokens and time render from settings", () => {
    const text = streamStatusText({
      facts: {
        cwd: "/tmp/viboard",
        usage: usage({ input: 1_200 }),
        activeMs: 150_000,
      },
      settings: { ...DEFAULT_STATUS_SETTINGS, stream: ["token_total", "time_spent"] },
      streaming: false,
      form: false,
      theme,
      style,
    });
    expect(text).toContain("🪙 1.2K");
    expect(text).toContain("⏱ 2m30s");
  });

  test("strip line fills exactly the requested width", () => {
    const line = statusStripLine("abc", 20, style, "─");
    expect(visibleWidth(line)).toBe(20);
    expect(line.startsWith("─ ")).toBe(true);
    expect(line.endsWith("─")).toBe(true);
  });
});
