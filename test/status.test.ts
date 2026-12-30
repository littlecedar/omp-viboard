import { describe, expect, test } from "bun:test";
import { fgSgr } from "@oh-my-pi/pi-tui/theme/color";
import { presetSymbols, ThemeSymbols } from "@oh-my-pi/pi-tui/theme/symbols";
import { visibleWidth } from "../src/tui/text";
import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";
import type { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import type { ContextLineMode } from "@oh-my-pi/pi-coding-agent/config/status-line-schema";
import { fakeTheme } from "./helpers/tui";
import {
  DEFAULT_STATUS_SETTINGS,
  inlineContextGauge,
  inlineContextText,
  statusSeparator,
  statusSessionNameText,
  statusSettingsFrom,
  statusStripLine,
  streamStatusText,
  stripBodyRoom,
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

const UNICODE = presetSymbols("unicode");
const theme = fakeTheme();
const style = (_color: string, text: string) => text;
/** Colour-capable theme for the accent gauge ramp. */
const accentTheme = fakeTheme({
  has: () => true,
  hex: (color: string) => (color === "borderMuted" ? "#303030" : color === "borderAccent" ? "#3b82f6" : "#e5e5e7"),
});
const ACCENT = { accent: "#22d3ee", quiet: "#2c4952", dark: true };
/** SGR active at a visible cell of a single-line styled string. */
function sgrAt(line: string, col: number): string {
  let sgr = "";
  let at = 0;
  for (const token of line.matchAll(/\x1b\[([0-9;]*)m|([\s\S])/gu)) {
    if (token[1] !== undefined) {
      sgr = token[0]!;
      continue;
    }
    if (at === col) return sgr;
    at += visibleWidth(token[2]!);
  }
  return sgr;
}
function plain(line: string): string {
  return line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
}

/** Theme whose symbols come straight from a host preset family, like a resolved host Theme. */
function presetTheme(preset: "unicode" | "nerd" | "ascii"): Theme {
  return fakeTheme({ symbols: new ThemeSymbols({ preset }) });
}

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

function streamText(
  facts: Partial<BoardStatusFacts>,
  extra: { form?: boolean; formKind?: "ask" | "plan"; settings?: typeof DEFAULT_STATUS_SETTINGS } = {},
) {
  return streamStatusText({
    facts: { cwd: "/tmp/viboard", ...facts },
    settings: extra.settings ?? DEFAULT_STATUS_SETTINGS,
    form: extra.form ?? false,
    formKind: extra.formKind,
    theme,
    style,
  });
}

describe("status settings", () => {
  test("default preset appends no input extra: the top border owns the session name", () => {
    const settings = statusSettingsFrom(fakeSettings({}));
    expect(settings.stream).toEqual([]);
    // `session_name` moved to the top border, so no supported id can become an input extra.
    expect(settings.input).toEqual([]);
    expect(settings.separator).toBe("powerline-thin");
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

  test("separator setting passes through from host settings", () => {
    const settings = statusSettingsFrom(fakeSettings({ "statusLine.separator": "pipe" }));
    expect(settings.separator).toBe("pipe");
  });

  test("sessionAccent defaults on and follows the host off switch", () => {
    expect(statusSettingsFrom(fakeSettings({})).sessionAccent).toBe(true);
    expect(statusSettingsFrom(fakeSettings({ "statusLine.sessionAccent": false })).sessionAccent).toBe(false);
    expect(statusSettingsFrom(fakeSettings({ "statusLine.sessionAccent": true })).sessionAccent).toBe(true);
  });

  test("segment options merge over the preset defaults", () => {
    const settings = statusSettingsFrom(
      fakeSettings({
        "statusLine.preset": "minimal",
        "statusLine.segmentOptions": { git: { showUntracked: false } },
      }),
    );
    expect(settings.path).toEqual({ abbreviate: true, maxLength: 30 });
    expect(settings.showThinkingLevel).toBe(true);
    // Host `compact` preset sets `model.showThinkingLevel: false`; the strip follows it.
    expect(statusSettingsFrom(fakeSettings({ "statusLine.preset": "compact" })).showThinkingLevel).toBe(false);
    expect(settings.git).toMatchObject({
      showBranch: true,
      showStaged: false,
      showUnstaged: false,
      showUntracked: false,
    });
  });
});

describe("status strips", () => {
  test("default stream strip shows model without cost or context", () => {
    const text = streamText({
      model: "demo-model",
      contextPercent: 42,
      contextTokens: 84_000,
      contextWindow: 200_000,
      usage: usage({ cost: 0.42 }),
    });
    expect(text).toBe("idle > demo-model");
    expect(text).not.toContain("$");
    expect(text).not.toContain("42.0%");
  });

  test("the stream strip carries no rate; form marker leads before Director state", () => {
    expect(streamText({ model: "demo-model" })).toBe("idle > demo-model");
    expect(streamText({}, { form: true, formKind: "ask" })).toBe("● ask form > idle");
  });

  test("a form names a plan review and idle is shown statically", () => {
    expect(streamText({}, { form: true, formKind: "plan" })).toBe("● plan review > idle");
    expect(streamText({}, { form: false, formKind: "plan" })).toBe("idle");
    expect(streamText({}, { form: false })).toBe("idle");
  });

  test("the Director state shows the host working text and static idle without shimmer", () => {
    expect(streamText({})).toBe("idle");
    expect(streamText({ working: "Working…" })).toBe("Working…");
    expect(streamText({ model: "m", working: "Backing off" })).toBe("Backing off > m");
    // An empty or blank working fact reads idle, never a blank segment.
    expect(streamText({ working: "   " })).toBe("idle");
    expect(streamText({ model: "m", working: undefined })).toBe("idle > m");
  });

  test("a narrow strip clips the tail and never prints a rate", () => {
    const line = statusStripLine(
      streamText({ model: "a-very-long-model-name", contextPercent: 42, contextTokens: 84_000, contextWindow: 200_000 }),
      30,
      style,
      "─",
    );
    expect(line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "")).not.toContain("tok/s");
    expect(visibleWidth(line)).toBe(30);
  });

  test("unknown context is omitted while the Director state remains", () => {
    expect(streamText({})).toBe("idle");
    expect(streamText({ working: "Working…" })).toBe("Working…");
  });

  test("the model segment leads with the effort glyph and drops the level text", () => {
    // Host compact form: the leading glyph of the level's own display sits left of the model name.
    const levels = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
    for (const level of levels) {
      const glyph = presetSymbols("unicode")[`thinking.${level}`]!.split(" ")[0];
      expect(streamText({ model: "m", thinkingLevel: level })).toBe(`idle > ${glyph} m`);
    }
    expect(streamText({ model: "m", thinkingLevel: "off" })).toBe("idle > ⦸ m");
    expect(streamText({ model: "m", thinkingLevel: "auto" })).toBe("idle > ⟳ m");
    expect(streamText({ model: "m" })).toBe("idle > m");
    expect(streamText({ model: "m", thinkingLevel: "bogus" })).toBe("idle > m");
  });

  test("each host symbol preset drives the effort glyph and the advisor icon", () => {
    for (const preset of ["unicode", "nerd", "ascii"] as const) {
      const symbols = presetSymbols(preset);
      const text = (facts: Partial<BoardStatusFacts>) =>
        streamStatusText({
          facts: { cwd: "/tmp/viboard", ...facts },
          settings: DEFAULT_STATUS_SETTINGS,
          form: false,
          theme: presetTheme(preset),
          style,
        });
      const glyph = (display: string) => display.split(" ")[0];
      const sep = statusSeparator(DEFAULT_STATUS_SETTINGS, presetTheme(preset), style);
      expect(text({ model: "m", thinkingLevel: "high" })).toBe(`idle${sep}${glyph(symbols["thinking.high"])} m`);
      expect(text({ model: "m", thinkingLevel: "off" })).toBe(`idle${sep}${glyph(symbols["status.disabled"])} m`);
      expect(text({ model: "m", thinkingLevel: "auto" })).toBe(`idle${sep}${glyph(symbols["thinking.autoPending"])} m`);
      expect(text({ model: "m", advisor: true })).toBe(`idle${sep}m ${symbols["icon.advisor"]}`);
    }
  });

  test("non-compact settings keep the host tail instead of the leading glyph", () => {
    const settings = { ...DEFAULT_STATUS_SETTINGS, compactThinkingLevel: false };
    expect(streamText({ model: "m", thinkingLevel: "high" }, { settings })).toBe("idle > m · ◒ high");
    expect(streamText({ model: "m", thinkingLevel: "off" }, { settings })).toBe("idle > m · ⦸ off");
    expect(streamText({ model: "m", thinkingLevel: "auto" }, { settings })).toBe("idle > m · ⟳ auto");
  });

  test("the effort glyph is painted in the model's own token", () => {
    const paints: [string, string][] = [];
    const text = streamStatusText({
      facts: { cwd: "/tmp/viboard", model: "m", thinkingLevel: "high" },
      settings: DEFAULT_STATUS_SETTINGS,
      form: false,
      theme,
      style: (color, value) => {
        paints.push([color, value]);
        return value;
      },
    });
    expect(text).toBe("idle > ◒ m");
    expect(paints).toContainEqual(["statusLineModel", "◒ m"]);
    expect(paints[0]).toEqual(["muted", "idle"]);
  });

  test("a live thinking level change reaches the next strip", () => {
    const facts = { model: "m", thinkingLevel: "low" };
    expect(streamText(facts)).toBe("idle > ◔ m");
    expect(streamText({ ...facts, thinkingLevel: "max" })).toBe("idle > ◉ m");
  });

  test("a configured advisor keeps its icon after the model name", () => {
    expect(streamText({ model: "m", advisor: true, thinkingLevel: "high" })).toBe("idle > ◒ m 👁");
    // Presence only: no level keeps the icon alone, after the name.
    expect(streamText({ model: "m", advisor: true })).toBe("idle > m 👁");
  });

  test("no configured advisor reads exactly as before", () => {
    expect(streamText({ model: "m", advisor: false, thinkingLevel: "high" })).toBe("idle > ◒ m");
    expect(streamText({ model: "m", thinkingLevel: "off" })).toBe("idle > ⦸ m");
    expect(streamText({ model: "m" })).toBe("idle > m");
  });

  test("the advisor icon follows the facts between renders", () => {
    const facts = { model: "m", thinkingLevel: "high", advisor: true };
    expect(streamText(facts)).toBe("idle > ◒ m 👁");
    expect(streamText({ ...facts, advisor: false })).toBe("idle > ◒ m");
  });

  test("host model.showThinkingLevel=false hides the effort glyph", () => {
    const settings = { ...DEFAULT_STATUS_SETTINGS, showThinkingLevel: false };
    expect(streamText({ model: "m", thinkingLevel: "high" }, { settings })).toBe("idle > m");
  });

  test("inline context draws the host embedded gauge with preset glyphs", () => {
    const facts = {
      cwd: "/tmp/viboard",
      contextPercent: 42,
      contextTokens: 84_000,
      contextWindow: 200_000,
      compactionPercent: 85,
      speculationPercent: 58,
    };
    const inline = (preset: "unicode" | "nerd" | "ascii", width = 80): string =>
      inlineContextText(
        { facts, settings: DEFAULT_STATUS_SETTINGS, form: false, theme: presetTheme(preset), style },
        width,
      );
    for (const preset of ["unicode", "nerd", "ascii"] as const) {
      const symbols = presetSymbols(preset);
      const gauge = inline(preset);
      expect(visibleWidth(gauge)).toBe(40);
      expect(gauge).toContain(symbols["boxRound.horizontal"]);
      expect(gauge).toContain(symbols["context.speculation"]);
      expect(gauge).toContain(symbols["context.compaction"]);
      expect(gauge).toContain("42%");
      expect(gauge).toContain("200K");
      // Host cells: 42% label at usedCount (15), speculation 58% at 20, compaction 85% at 30, window at 35.
      const cellOf = (text: string): number => visibleWidth(gauge.slice(0, gauge.indexOf(text)));
      expect(cellOf("42%")).toBe(15);
      expect(cellOf(symbols["context.speculation"])).toBe(20);
      expect(cellOf(symbols["context.compaction"])).toBe(30);
      expect(cellOf("200K")).toBe(35);
    }
  });

  test("the gauge follows contextLine modes and falls back when narrow", () => {
    const facts = {
      cwd: "/tmp/viboard",
      contextPercent: 42,
      contextTokens: 84_000,
      contextWindow: 200_000,
      compactionPercent: 85,
      speculationPercent: 58,
    };
    const inline = (width: number, contextLine: ContextLineMode = "embedded"): string =>
      inlineContextText(
        { facts, settings: { ...DEFAULT_STATUS_SETTINGS, contextLine }, form: false, theme, style },
        width,
      );
    const percentage = inline(80, "percentage");
    expect(percentage).toContain(UNICODE["boxRound.horizontal"]);
    expect(percentage).not.toContain("42%");
    expect(percentage).not.toContain("200K");
    expect(percentage).not.toContain(UNICODE["context.speculation"]);
    const annotated = inline(80, "annotated");
    expect(annotated).not.toContain("42%");
    expect(annotated).not.toContain("200K");
    expect(annotated).toContain(UNICODE["context.speculation"]);
    expect(annotated).toContain(UNICODE["context.compaction"]);
expect(inline(80, "off")).toBe("");
    // The strip gauge starts at 15 cells; below that the plain reading stays whole.
    const narrow = inline(14);
    expect(narrow).toContain("42.0%");
    expect(narrow).toContain("200K");
    expect(narrow).not.toContain(UNICODE["boxRound.horizontal"]);
    expect(inline(15)).toContain(UNICODE["boxRound.horizontal"]);
    expect(inline(7)).toBe("42.0%");
    expect(inline(4)).toBe("");
  });

  test("gauge markers disappear when the host reports no boundaries", () => {
    const gauge = inlineContextText(
      {
        facts: { cwd: "/tmp/viboard", contextPercent: 42, contextTokens: 84_000, contextWindow: 200_000 },
        settings: DEFAULT_STATUS_SETTINGS,
        form: false,
        theme,
        style,
      },
      80,
    );
    expect(gauge).toContain("42%");
    expect(gauge).toContain("200K");
    expect(gauge).not.toContain(UNICODE["context.speculation"]);
    expect(gauge).not.toContain(UNICODE["context.compaction"]);
  });

  test("gauge marker cells round mid-window points and keep clamp edges", () => {
    const inline = (compactionPercent: number, speculationPercent: number | undefined): string =>
      inlineContextText(
        {
          facts: {
            cwd: "/tmp/viboard",
            contextPercent: 42,
            contextTokens: 84_000,
            contextWindow: 200_000,
            compactionPercent,
            speculationPercent,
          },
          settings: DEFAULT_STATUS_SETTINGS,
          form: false,
          theme,
          style,
        },
        80,
      );
    const mid = inline(85.4, 58.6);
    expect(mid.indexOf(UNICODE["context.speculation"])).toBe(21);
    expect(mid.indexOf(UNICODE["context.compaction"])).toBe(30);
    const edges = inline(99, 0);
    expect(edges.indexOf(UNICODE["context.speculation"])).toBe(0);
    expect(edges.indexOf(UNICODE["context.compaction"])).toBe(34);
    const hardOnly = inline(85, undefined);
    expect(hardOnly).toContain(UNICODE["context.compaction"]);
    expect(hardOnly).not.toContain(UNICODE["context.speculation"]);
  });

  test("context_total keeps the preset context icons", () => {
    const facts = {
      cwd: "/tmp/viboard",
      contextPercent: 42,
      contextTokens: 84_000,
      contextWindow: 200_000,
    };
    const total = (preset: "unicode" | "nerd" | "ascii"): string =>
      streamStatusText({
        facts,
        settings: { ...DEFAULT_STATUS_SETTINGS, stream: ["context_total"] },
        form: false,
        theme: presetTheme(preset),
        style,
      });
    expect(total("unicode")).toBe(
      `idle${statusSeparator(DEFAULT_STATUS_SETTINGS, presetTheme("unicode"), style)}🪣 200K`,
    );
    expect(total("nerd")).toBe(
      `idle${statusSeparator(DEFAULT_STATUS_SETTINGS, presetTheme("nerd"), style)}󰨾 200K`,
    );
    expect(total("ascii")).toBe(
      `idle${statusSeparator(DEFAULT_STATUS_SETTINGS, presetTheme("ascii"), style)}ctx: 200K`,
    );
  });

  test("inline context is empty without a reading", () => {
    expect(
      inlineContextText(
        { facts: { cwd: "/tmp/viboard" }, settings: DEFAULT_STATUS_SETTINGS, form: false, theme, style },
        60,
      ),
    ).toBe("");
  });

  test("the session name segment carries the name and no path or git", () => {
    const text = statusSessionNameText({
      facts: {
        cwd: "/tmp/viboard",
        sessionName: "Fix context rows",
        git: { branch: "main", staged: 0, unstaged: 2, untracked: 0 },
        usage: usage({ cost: 0.42 }),
      },
      settings: DEFAULT_STATUS_SETTINGS,
      form: false,
      theme,
      style,
    });
    expect(text).toBe("Fix context rows");
  });

  test("the session name paints the derived accent when stops are present", () => {
    const input = {
      facts: { cwd: "/tmp/viboard", sessionName: "Fix context rows" },
      settings: DEFAULT_STATUS_SETTINGS,
      form: false,
      theme: accentTheme,
      style,
    };
    const accent = fgSgr(ACCENT.accent, "truecolor");
    expect(accent).toBeDefined();
    expect(statusSessionNameText({ ...input, accent: ACCENT })).toBe(`${accent}Fix context rows\x1b[39m`);
    // Without stops the name keeps today's themed style; an unnamed session paints nothing.
    expect(statusSessionNameText(input)).toBe("Fix context rows");
    expect(statusSessionNameText({ ...input, accent: ACCENT, facts: { cwd: "/tmp/viboard" } })).toBeUndefined();
  });

  test("the context used run ramps the accent and keeps its label bright", () => {
    const facts = {
      cwd: "/tmp/viboard",
      contextPercent: 42,
      contextTokens: 84_000,
      contextWindow: 200_000,
      compactionPercent: 85,
      speculationPercent: 58,
    };
    const gauge = (accent?: typeof ACCENT): string =>
      inlineContextText({ facts, settings: DEFAULT_STATUS_SETTINGS, form: false, theme: accentTheme, style, accent }, 80);
    const accented = gauge(ACCENT);
    const plainGauge = gauge();
    // Same reading, one extra colour range: text and width are untouched.
    expect(plain(accented)).toBe(plain(plainGauge));
    expect(visibleWidth(accented)).toBe(40);
    // Used run bands run bright to quiet: first and last used cells differ, both truecolor.
    expect(sgrAt(accented, 0)).toMatch(/^\x1b\[38;2;/);
    expect(sgrAt(accented, 0)).not.toBe(sgrAt(accented, 14));
    // The embedded label carries the bright stop.
    expect(sgrAt(accented, 15)).toBe(fgSgr(ACCENT.accent, "truecolor"));
    // Remainder and boundary ticks keep today's paints (a band's reset reads as the default colour).
    const tone = (sgr: string): string => (sgr === "\x1b[39m" || sgr === "\x1b[0m" ? "" : sgr);
    expect(tone(sgrAt(accented, 18))).toBe(tone(sgrAt(plainGauge, 18)));
    expect(tone(sgrAt(accented, 20))).toBe(tone(sgrAt(plainGauge, 20)));
    expect(tone(sgrAt(accented, 30))).toBe(tone(sgrAt(plainGauge, 30)));
    // Stops that will not blend keep the flat borderAccent run.
    const flat = gauge({ accent: "not-a-hex", quiet: "#2c4952", dark: true });
    expect(plain(flat)).toBe(plain(plainGauge));
    expect(tone(sgrAt(flat, 0))).toBe(tone(sgrAt(plainGauge, 0)));
    expect(tone(sgrAt(flat, 14))).toBe(tone(sgrAt(plainGauge, 14)));
  });

  test("extra tokens and time render from settings", () => {
    const text = streamStatusText({
      facts: {
        cwd: "/tmp/viboard",
        usage: usage({ input: 1_200 }),
        activeMs: 150_000,
      },
      settings: { ...DEFAULT_STATUS_SETTINGS, stream: ["token_total", "time_spent"] },
      form: false,
      theme,
      style,
    });
    expect(text).toContain("🪙 1.2K");
    expect(text).toContain("⏱ 2m30s");
  });

  test("separator setting swaps the strip join glyph", () => {
    const settings = { ...DEFAULT_STATUS_SETTINGS, separator: "pipe" as const, stream: ["token_total"] as const };
    const text = streamStatusText({
      facts: {
        cwd: "/tmp/viboard",
        model: "demo-model",
        usage: usage({ input: 1_200 }),
      },
      settings,
      form: false,
      theme,
      style,
    });
    expect(text).toBe("idle │ demo-model │ 🪙 1.2K");
  });

  test("an empty separator glyph joins segments with a single space", () => {
    const settings = { ...DEFAULT_STATUS_SETTINGS, separator: "none" as const };
    const text = streamStatusText({
      facts: { cwd: "/tmp/viboard", model: "demo-model" },
      settings,
      form: false,
      theme,
      style,
    });
    expect(text).toBe("idle demo-model");
  });

  test("strip line fills exactly the requested width", () => {
    const line = statusStripLine("abc", 20, style, "─");
    expect(visibleWidth(line)).toBe(20);
    expect(line.startsWith("─ ")).toBe(true);
    expect(line.endsWith("─")).toBe(true);
  });

  test("a right segment ends flush with one rule cell before it", () => {
    const right = "─┤ 12.3 t/s ├─";
    const plainLine = (line: string): string => line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
    const line = statusStripLine("abc", 30, style, "─", false, right);
    expect(visibleWidth(line)).toBe(30);
    // One blank cell separates the body from the rule fill.
    expect(plainLine(line)).toBe(`─ abc ${"─".repeat(30 - 2 - 3 - 1 - visibleWidth(right))}${right}`);
    expect(plainLine(line).endsWith(right)).toBe(true);
    expect(stripBodyRoom(30, right)).toBe(30 - 2 - visibleWidth(right) - 1 - 1);
    // A body that fills the room still keeps the blank and the one rule cell.
    const full = statusStripLine("x".repeat(50), 30, style, "─", false, right);
    expect(visibleWidth(full)).toBe(30);
    expect(plainLine(full).startsWith("─ x")).toBe(true);
    expect(plainLine(full).endsWith(` ─${right}`)).toBe(true);
    // Flush: the body starts on the first cell, the rule fill runs to the segment.
    const flushLine = statusStripLine("abc", 30, style, "─", true, right);
    expect(visibleWidth(flushLine)).toBe(30);
    expect(plainLine(flushLine).startsWith("abc─")).toBe(true);
    expect(plainLine(flushLine).endsWith(right)).toBe(true);
    // An empty body leaves pure rule up to the segment.
    const empty = statusStripLine("", 30, style, "─", false, right);
    expect(plainLine(empty)).toBe(`─ ${"─".repeat(30 - 2 - visibleWidth(right))}${right}`);
    // No right segment keeps today's bytes exactly.
    expect(statusStripLine("abc", 30, style, "─")).toBe(statusStripLine("abc", 30, style, "─", false, ""));
  });

  test("the stream budget drops extras, then the form, then truncates the model", () => {
    const facts = { cwd: "/tmp/viboard", model: "demo-model", usage: usage({ input: 1_200 }) };
    const settings = { ...DEFAULT_STATUS_SETTINGS, stream: ["token_in"] as const };
    const input = { facts, settings, form: true, theme, style };
    const full = streamStatusText(input);
    expect(full).toBe("● ask form > idle > demo-model > ⤵ 1.2K");
    // Room for form, state and model only: the preset's extra goes first.
    const bare = { ...input, settings: { ...DEFAULT_STATUS_SETTINGS, stream: [] as const } };
    expect(streamStatusText(input, visibleWidth(streamStatusText(bare)))).toBe(streamStatusText(bare));
    // Room for state and model only: the form marker goes next.
    const modelOnly = { ...bare, form: false };
    expect(streamStatusText(input, visibleWidth(streamStatusText(modelOnly)))).toBe(streamStatusText(modelOnly));
  });

  test("a model that cannot fit is truncated at 12 cells, else dropped", () => {
    const facts = { cwd: "/tmp/viboard", model: "a".repeat(40) };
    const input = { facts, settings: DEFAULT_STATUS_SETTINGS, form: false, theme, style };
    const cut = streamStatusText(input, 20);
    expect(visibleWidth(cut)).toBe(20);
    // `idle > ` keeps its seven cells and the model takes the remaining thirteen.
    expect(cut).toBe(`idle > ${"a".repeat(13)}`);
    // Under twelve cells the model goes whole; the Director state alone remains.
    expect(streamStatusText(input, 11)).toBe("idle");
    // When even the Director state cannot fit it clips rather than leaking past the room.
    expect(visibleWidth(streamStatusText(input, 2))).toBeLessThanOrEqual(2);
  });

  test("flush strip continues as rule so the gauge meets the right frame", () => {
    const facts = { cwd: "/tmp/viboard", contextPercent: 42, contextTokens: 84_000, contextWindow: 200_000 };
    const gauge = (width: number): string =>
      inlineContextText({ facts, settings: DEFAULT_STATUS_SETTINGS, form: false, theme, style }, width);
    const rate = "─┤ 1.0 t/s ├─";
    for (const width of [85, 120]) {
      for (const body of [gauge(width - 1), `${rate}${gauge(width - 1 - visibleWidth(rate))}`]) {
        const line = statusStripLine(body, width, style, "─", true);
        const plainLine = line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
        expect(visibleWidth(line)).toBe(width);
        // The fill is rule, so the run reaches the frame instead of stopping on a blank cell.
        expect(plainLine.endsWith("─")).toBe(true);
        expect(plainLine).not.toContain("─ ─");
      }
      // A body that already fills the row still ends on rule, and the empty body stays pure rule.
      expect(statusStripLine("─".repeat(width - 1), width, style, "─", true)).toBe("─".repeat(width));
      expect(statusStripLine("", width, style, "─", true)).toBe("─".repeat(width));
    }
  });

  const sgrCode: Record<string, number> = {
    dim: 244,
    accent: 39,
    muted: 240,
    borderAccent: 33,
    border: 245,
    error: 196,
    warning: 202,
    statusLineContext: 111,
  };
  const tokenStyle = (color: string, text: string): string =>
    `\x1b[38;5;${sgrCode[color] ?? 250}m${text}\x1b[39m`;
  const cellOf = (line: string, col: number): string => {
    let at = 0;
    for (const char of plain(line)) {
      const width = visibleWidth(char);
      if (at === col) return char;
      at += width;
      if (at > col) return char;
    }
    return "";
  };
  const embeddedFacts = (overrides: Partial<BoardStatusFacts> = {}): BoardStatusFacts => ({
    cwd: "/tmp/viboard",
    contextPercent: 80,
    contextTokens: 160_000,
    contextWindow: 200_000,
    compactionPercent: 85,
    speculationPercent: 58,
    ...overrides,
  });

  test("embedded gauge paints ×N after the window inside the 40-cell cap and counts it for min width", () => {
    const facts = {
      cwd: "/tmp/viboard",
      contextPercent: 42,
      contextTokens: 84_000,
      contextWindow: 200_000,
      compactionCount: 2,
    };
    const gauge = inlineContextGauge(
      { facts, settings: DEFAULT_STATUS_SETTINGS, form: false, theme, style: tokenStyle },
      80,
    );
    expect(gauge.gaugeWidth).toBe(40);
    expect(gauge.shrinkCol).toBe(-1);
    expect(visibleWidth(gauge.text)).toBe(40);
    const text = plain(gauge.text);
    expect(text).toContain("42%");
    expect(text).toContain("200K ×2");
    expect(text.indexOf("200K")).toBeGreaterThan(text.indexOf("42%"));
    expect(sgrAt(gauge.text, text.indexOf("×"))).toBe(sgrAt(tokenStyle("dim", "x"), 0));

    const embedded = (count: number | undefined, width = 16): string =>
      inlineContextText(
        {
          facts: {
            cwd: "/tmp/viboard",
            contextPercent: 100,
            contextTokens: 200_000,
            contextWindow: 200_000,
            ...(count === undefined ? {} : { compactionCount: count }),
          },
          settings: DEFAULT_STATUS_SETTINGS,
          form: false,
          theme,
          style,
        },
        width,
      );
    // 100% + 200K + " ×N" + 2 padding: 0 fits, 2 digits exactly fit at 16, 3 digits push the label out.
    expect(embedded(undefined, 15)).toContain("100%");
    expect(embedded(0, 15)).toContain("100%");
    expect(embedded(2, 16)).toContain("100%");
    expect(embedded(12, 16)).toContain("100%");
    expect(embedded(12, 16)).toContain("×12");
    expect(embedded(123, 16)).not.toContain("100%");
    expect(embedded(123, 16)).not.toContain("200K");
  });

  test("Stream context_total appends a dim ×N and stays byte-identical at zero", () => {
    const total = (score: number | undefined, paint = style): string =>
      streamStatusText({
        facts: {
          cwd: "/tmp/viboard",
          contextPercent: 42,
          contextTokens: 84_000,
          contextWindow: 200_000,
          ...(score === undefined ? {} : { compactionCount: score }),
        },
        settings: { ...DEFAULT_STATUS_SETTINGS, stream: ["context_total"] },
        form: false,
        theme: presetTheme("unicode"),
        style: paint,
      });
    expect(plain(total(2))).toBe("idle > 🪣 200K ×2");
    expect(total(0)).toBe(total(undefined));
    const painted = total(2, tokenStyle);
    expect(sgrAt(painted, plain(painted).indexOf("×"))).toBe(sgrAt(tokenStyle("dim", "x"), 0));
  });

  test("pending compaction paints a shrink mark, suppresses collisions, and replaces the used share with dots", () => {
    const gauge = (pending: BoardStatusFacts["pendingCompaction"], overrides: Partial<BoardStatusFacts> = {}) =>
      inlineContextGauge(
        {
          facts: embeddedFacts({ ...(pending === undefined ? {} : { pendingCompaction: pending }), ...overrides }),
          settings: DEFAULT_STATUS_SETTINGS,
          form: false,
          theme: presetTheme("unicode"),
          style,
        },
        80,
      );
    const dotted = UNICODE["boxDotted.horizontal"] || UNICODE["box.horizontal"];
    const target = gauge({ method: "snapcompact", targetTokens: 120_000 });
    expect(target.gaugeWidth).toBe(40);
    expect(target.shrinkCol).toBe(21);
    const targetText = plain(target.text);
    expect(cellOf(targetText, 21)).toBe(UNICODE["context.shrink"]);
    expect(cellOf(targetText, 20)).toBe(UNICODE["context.speculation"]);
    expect(cellOf(targetText, 30)).toBe(UNICODE["context.compaction"]);
    expect(cellOf(targetText, 0)).toBe(UNICODE["boxRound.horizontal"]);
    expect(cellOf(targetText, 22)).toBe(dotted);
    expect(cellOf(targetText, 26)).toBe(dotted);
    expect(targetText).toContain("80%");
    expect(targetText).toContain("200K");

    // A target on the threshold cell suppresses the threshold; one on the speculation cell suppresses it.
    const atThreshold = gauge({ method: "remote", targetTokens: 170_000 });
    expect(atThreshold.shrinkCol).toBe(30);
    expect(plain(atThreshold.text)).not.toContain(UNICODE["context.compaction"]);
    expect(cellOf(plain(atThreshold.text), 30)).toBe(UNICODE["context.shrink"]);
    expect(plain(atThreshold.text)).toContain(UNICODE["context.speculation"]);
    const atSpeculation = gauge({ method: "remote", targetTokens: 116_000 });
    expect(atSpeculation.shrinkCol).toBe(20);
    expect(plain(atSpeculation.text)).not.toContain(UNICODE["context.speculation"]);
    expect(cellOf(plain(atSpeculation.text), 20)).toBe(UNICODE["context.shrink"]);
    expect(plain(atSpeculation.text)).toContain(UNICODE["context.compaction"]);

    // Without a target token count the mark sits at the fill end and no dotted tail is painted.
    const fillEnd = gauge({ method: "soft" });
    expect(fillEnd.shrinkCol).toBe(27);
    expect(cellOf(plain(fillEnd.text), 27)).toBe(UNICODE["context.shrink"]);
    expect(plain(fillEnd.text)).not.toContain(dotted);

    // The embedded percent label relocates rather than overwrite a mark at its preferred cell.
    const relocated = gauge({ method: "handoff", targetTokens: 160_000 });
    expect(relocated.shrinkCol).toBe(28);
    const relocatedText = plain(relocated.text);
    const percentCol = visibleWidth(relocatedText.slice(0, relocatedText.indexOf("80%")));
    expect(percentCol).not.toBe(28);
    expect(cellOf(relocatedText, 28)).toBe(UNICODE["context.shrink"]);

    // Narrow fallback (and anything below the 8-cell marker floor) paints no mark and no hits.
    for (const width of [14, 10]) {
      const plainGauge = inlineContextGauge(
        {
          facts: embeddedFacts({ pendingCompaction: { method: "soft" }, compactionCount: 2 }),
          settings: DEFAULT_STATUS_SETTINGS,
          form: false,
          theme: presetTheme("unicode"),
          style,
        },
        width,
      );
      expect(plainGauge.gaugeWidth).toBe(0);
      expect(plainGauge.shrinkCol).toBe(-1);
      expect(plain(plainGauge.text)).not.toContain(UNICODE["context.shrink"]);
    }
  });

  test("overflow keeps the error-coloured percent at the right edge beside ×N and the mark", () => {
    const gauge = inlineContextGauge(
      {
        facts: embeddedFacts({
          contextPercent: 120,
          contextTokens: 240_000,
          compactionCount: 2,
          pendingCompaction: { method: "snapcompact", targetTokens: 120_000 },
        }),
        settings: DEFAULT_STATUS_SETTINGS,
        form: false,
        theme: presetTheme("unicode"),
        style: tokenStyle,
      },
      80,
    );
    expect(visibleWidth(gauge.text)).toBe(40);
    const text = plain(gauge.text);
    expect(text).toContain("120%");
    expect(text).toContain("200K ×2");
    expect(visibleWidth(text.slice(0, text.indexOf("120%")))).toBe(36);
    expect(sgrAt(gauge.text, 36)).toBe(sgrAt(tokenStyle("error", "x"), 0));
    expect(gauge.shrinkCol).toBeGreaterThanOrEqual(0);
  });

  test("speculation tones, shimmer animation and the accent used share follow the state", () => {
    const specFacts = (state: BoardStatusFacts["speculationState"], overrides: Partial<BoardStatusFacts> = {}) =>
      embeddedFacts({
        contextPercent: 50,
        contextTokens: 100_000,
        compactionPercent: 85,
        speculationPercent: 20,
        speculationState: state,
        ...overrides,
      });
    const shimmerTheme = fakeTheme({
      style: (tokens, text) => tokenStyle(tokens?.split(" ")[0] ?? "text", text),
      symbols: new ThemeSymbols({ preset: "unicode" }),
    });
    const gauge = (
      state: BoardStatusFacts["speculationState"],
      animation?: { now: number; mode: "classic" | "kitt" },
    ): string =>
      inlineContextGauge(
        {
          facts: specFacts(state),
          settings: DEFAULT_STATUS_SETTINGS,
          form: false,
          theme: shimmerTheme,
          style: tokenStyle,
          ...(animation === undefined ? {} : { animation }),
        },
        80,
      ).text;
    const specCol = 7;
    const specGlyph = UNICODE["context.speculation"];
    const idle = gauge("idle");
    const armed = gauge("armed");
    expect(cellOf(idle, specCol)).toBe(specGlyph);
    expect(sgrAt(idle, specCol)).toBe(sgrAt(tokenStyle("muted", specGlyph), 0));
    expect(sgrAt(armed, specCol)).toBe(sgrAt(tokenStyle("accent", specGlyph), 0));
    // Armed and running paint the used share from the speculation tick bright accent.
    expect(sgrAt(idle, specCol + 2)).toBe(sgrAt(tokenStyle("borderAccent", "x"), 0));
    expect(sgrAt(armed, specCol + 2)).toBe(sgrAt(tokenStyle("accent", "x"), 0));
    expect(sgrAt(armed, specCol)).toBe(sgrAt(tokenStyle("accent", specGlyph), 0));
    expect(sgrAt(armed, 17)).toBe(sgrAt(tokenStyle("accent", "x"), 0));

    const runningStatic = gauge("running");
    expect(plain(runningStatic)).toBe(plain(armed));
    expect(sgrAt(runningStatic, specCol)).toBe(sgrAt(tokenStyle("accent", specGlyph), 0));
    expect(sgrAt(runningStatic, specCol + 2)).toBe(sgrAt(tokenStyle("accent", "x"), 0));

    const animated = gauge("running", { now: 0, mode: "classic" });
    expect(plain(animated)).toBe(plain(runningStatic));
    expect(animated).not.toBe(runningStatic);
    expect(gauge("running", { now: 300, mode: "classic" })).not.toBe(animated);

    // With a session accent ramp, the armed/running share takes the bright accent stop.
    const withAccent = (state: BoardStatusFacts["speculationState"]): string =>
      inlineContextGauge(
        {
          facts: specFacts(state),
          settings: DEFAULT_STATUS_SETTINGS,
          form: false,
          theme: accentTheme,
          style: tokenStyle,
          accent: ACCENT,
        },
        80,
      ).text;
    const bright = fgSgr(ACCENT.accent, "truecolor");
    const accentedArmed = withAccent("armed");
    // The tick glyph keeps the plain accent token; the used share after it takes the bright stop.
    expect(sgrAt(accentedArmed, specCol)).toBe(sgrAt(tokenStyle("accent", "x"), 0));
    expect(sgrAt(accentedArmed, specCol + 1)).toBe(bright);
    expect(sgrAt(accentedArmed, specCol + 2)).toBe(bright);
    expect(sgrAt(accentedArmed, 17)).toBe(bright);
    expect(sgrAt(accentedArmed, 0)).not.toBe(bright);
    const accentedIdle = withAccent("idle");
    expect(sgrAt(accentedIdle, specCol + 2)).not.toBe(bright);
  });
});
