import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";
import { fgSgr } from "@oh-my-pi/pi-tui/theme/color";
import { presetSymbols } from "@oh-my-pi/pi-tui/theme/symbols";
import { shimmerText, type ShimmerMode } from "@oh-my-pi/pi-tui/text/shimmer";
import { adjustHsv } from "@oh-my-pi/pi-utils/color";
import { formatDuration, formatNumber } from "@oh-my-pi/pi-utils";
import { shortenPath } from "@oh-my-pi/pi-coding-agent/utils/render-utils";
import type {
  ContextLineMode,
  StatusLineSegmentId,
  StatusLineSeparatorStyle,
} from "@oh-my-pi/pi-coding-agent/config/status-line-schema";
import { findScopedSettings, Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import {
  billingSummary,
  contextColor,
  contextLevel,
  formatContextUsage,
  getPreset,
  separatorGlyphs,
  thinkingToken,
} from "./tui/format";
import { Ellipsis, truncateToWidth, visibleWidth } from "./tui/text";
import { blendHex, shimmerTiers, type StyleFn } from "./tui/theme";
import type { SessionAccentStops } from "./tui/accent";
import {
  cfgGitEnabled,
  cfgStatusLineCompactThinkingLevel,
  cfgStatusLineContextLine,
  cfgStatusLineLeftSegments,
  cfgStatusLinePreset,
  cfgStatusLineRightSegments,
  cfgStatusLineSegmentOptions,
  cfgStatusLineSeparator,
  cfgStatusLineSessionAccent,
} from "@oh-my-pi/pi-coding-agent/modes/settings";

export type { StyleFn };

export type StripSegmentId =
  | "form"
  | "working"
  | "model"
  | "context_pct"
  | "context_total"
  | "token_in"
  | "token_out"
  | "token_total"
  | "cache_read"
  | "cache_write"
  | "time_spent"
  | "cost"
  | "path"
  | "git"
  | "session_name";

export interface BoardUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  orchestrationInput: number;
  orchestrationOutput: number;
  orchestrationCacheRead: number;
  premiumRequests: number;
  cost: number;
  subagentCost: number;
}

export interface BoardGit {
  branch: string | null;
  staged: number;
  unstaged: number;
  untracked: number;
}

/** Live speculative-compaction state of the viewed agent's session. */
export type SpeculationState = "idle" | "running" | "armed";

/** Compaction queued for the next send: the gauge marks its target and cut share. */
export interface PendingCompactionFact {
  method: string;
  reason?: string;
  targetTokens?: number;
}

export interface BoardStatusFacts {
  cwd: string;
  model?: string;
  /** Session's live thinking level; absent or unknown levels add no glyph. */
  thinkingLevel?: string;
  /** Whether advisors are configured for the session; drives the model-segment icon only. */
  advisor?: boolean;
  /** Host working-message text while a main run is in flight; absent reads `idle`. */
  working?: string;
  contextPercent?: number;
  contextTokens?: number;
  contextWindow?: number;
  /** Host auto-compaction boundary as a window percentage; absent hides its marker. */
  compactionPercent?: number;
  /** Where background speculative compaction starts; absent hides the soft marker. */
  speculationPercent?: number;
  /** Active-branch compaction count; absent or 0 hides the ` ×N` mark. */
  compactionCount?: number;
  /** Compaction queued for the next send; absent hides the cut mark and cancel target. */
  pendingCompaction?: PendingCompactionFact;
  /** Live speculative-compaction state; absent reads idle. */
  speculationState?: SpeculationState;
  usage?: BoardUsage;
  activeMs?: number;
  sessionName?: string;
  git?: BoardGit | null;
  subscription?: boolean;
  /** Running subagents; 0 or undefined hides the frame badge. */
  subagents?: number;
}

export interface StatusSettings {
  stream: readonly StripSegmentId[];
  input: readonly StripSegmentId[];
  /** Status-line separator style shared by strips, frame status, and key hints. */
  separator: StatusLineSeparatorStyle;
  /** Host `statusLine.contextLine`: how the Input pane's inline context reading narrows. */
  contextLine: ContextLineMode;
  /** Host segment option `model.showThinkingLevel` (preset default): whether the strip names the level. */
  showThinkingLevel: boolean;
  /** Host `statusLine.sessionAccent`: paint the board from the name's contrast-clamped accent. */
  sessionAccent: boolean;
  /** Host `statusLine.compactThinkingLevel`: effort one leading glyph instead ` · label` tail. */
  compactThinkingLevel: boolean;
  path: { abbreviate: boolean; maxLength: number };
  git: {
    enabled: boolean;
    showBranch: boolean;
    showStaged: boolean;
    showUnstaged: boolean;
    showUntracked: boolean;
  };
}

export const DEFAULT_STATUS_SETTINGS: StatusSettings = {
  stream: [],
  input: [],
  separator: "powerline-thin",
  contextLine: "embedded",
  showThinkingLevel: true,
  sessionAccent: true,
  compactThinkingLevel: true,
  path: { abbreviate: true, maxLength: 40 },
  git: { enabled: true, showBranch: true, showStaged: true, showUnstaged: true, showUntracked: true },
};

const STREAM_BASE: readonly StripSegmentId[] = ["form", "working", "model"];
const STREAM_EXTRAS: Partial<Record<StripSegmentId, true>> = {
  context_total: true,
  token_in: true,
  token_out: true,
  token_total: true,
  cache_read: true,
  cache_write: true,
  time_spent: true,
};
function extrasFrom(
  configured: readonly StatusLineSegmentId[],
  supported: Partial<Record<StripSegmentId, true>>,
  base: readonly StripSegmentId[],
): StripSegmentId[] {
  const seen = new Set<StripSegmentId>();
  const extras: StripSegmentId[] = [];
  for (const id of configured) {
    const segment = id as StripSegmentId;
    if (supported[segment] !== true || base.includes(segment) || seen.has(segment)) continue;
    seen.add(segment);
    extras.push(segment);
  }
  return extras;
}

export function statusSettingsFrom(settings: Settings): StatusSettings {
  const preset = cfgStatusLinePreset.get(settings) ?? "default";
  const def = getPreset(preset);
  const custom = preset === "custom";
  const configured = [
    ...(custom ? (cfgStatusLineLeftSegments.get(settings) ?? def.leftSegments) : def.leftSegments),
    ...(custom ? (cfgStatusLineRightSegments.get(settings) ?? def.rightSegments) : def.rightSegments),
  ];
  const raw: Record<string, unknown> = {};
  for (const [segment, options] of Object.entries(def.segmentOptions ?? {})) {
    raw[segment] = { ...(options as Record<string, unknown>) };
  }
  for (const [segment, options] of Object.entries(cfgStatusLineSegmentOptions.get(settings) ?? {})) {
    raw[segment] = {
      ...(raw[segment] as Record<string, unknown> | undefined),
      ...(options as Record<string, unknown>),
    };
  }
  const path = (raw.path ?? {}) as { abbreviate?: unknown; maxLength?: unknown };
  const git = (raw.git ?? {}) as {
    showBranch?: unknown;
    showStaged?: unknown;
    showUnstaged?: unknown;
    showUntracked?: unknown;
  };
  const model = (raw.model ?? {}) as { showThinkingLevel?: unknown };
  return {
    stream: extrasFrom(configured, STREAM_EXTRAS, STREAM_BASE),
    input: [],
    separator: cfgStatusLineSeparator.get(settings) ?? "powerline-thin",
    contextLine: cfgStatusLineContextLine.get(settings) ?? "embedded",
    showThinkingLevel: model.showThinkingLevel !== false,
    sessionAccent: cfgStatusLineSessionAccent.get(settings) !== false,
    compactThinkingLevel: cfgStatusLineCompactThinkingLevel.get(settings) !== false,
    path: {
      abbreviate: path.abbreviate !== false,
      maxLength:
        typeof path.maxLength === "number" && Number.isFinite(path.maxLength)
          ? Math.max(0, Math.floor(path.maxLength))
          : 40,
    },
    git: {
      enabled: cfgGitEnabled.get(settings) !== false,
      showBranch: git.showBranch !== false,
      showStaged: git.showStaged !== false,
      showUnstaged: git.showUnstaged !== false,
      showUntracked: git.showUntracked !== false,
    },
  };
}

export async function readStatusSettings(cwd: string): Promise<StatusSettings> {
  const settings = findScopedSettings(cwd) ?? (await Settings.loadReadOnly({ cwd }));
  return statusSettingsFrom(settings);
}

export interface StatusTextInput {
  facts: BoardStatusFacts;
  settings: StatusSettings;
  form: boolean;
  /** Active form flavor; ask when omitted. */
  formKind?: "ask" | "plan";
  /** Render's session accent stops; absent keeps today's flat tokens. */
  accent?: SessionAccentStops;
  /** Live clock and shimmer mode for animated marks; absent renders static tones. */
  animation?: { now: number; mode: ShimmerMode };
  theme: Theme;
  style: StyleFn;
}

function withIcon(icon: string, text: string): string {
  return icon ? `${icon} ${text}` : text;
}

/** Thinking levels the theme paints a label for (`max` shares the highest token). */
const THINKING_LEVELS: Readonly<Record<string, true>> = {
  minimal: true,
  low: true,
  medium: true,
  high: true,
  xhigh: true,
  max: true,
};

function contextIcon(theme: Theme): string {
  // Operator-chosen overrides: bucket for unicode, Nerd Font glyph for nerd.
  const glyph = theme.symbols.icon("context");
  if (glyph === presetSymbols("unicode")["icon.context"]) return "🪣";
  return glyph === presetSymbols("nerd")["icon.context"] ? "󰨾" : glyph;
}

function clampPathLength(pwd: string, maxLen: number): string {
  if (pwd.length <= maxLen) return pwd;
  const ellipsis = "…";
  return `${ellipsis}${pwd.slice(-Math.max(0, maxLen - ellipsis.length))}`;
}

function gitText(facts: BoardStatusFacts, settings: StatusSettings, input: StatusTextInput): string | undefined {
  const git = facts.git;
  if (!settings.git.enabled || !git) return undefined;
  const dirty = git.staged > 0 || git.unstaged > 0 || git.untracked > 0;
  let content =
    settings.git.showBranch && git.branch ? withIcon(input.theme.symbols.icon("branch"), git.branch) : "";
  const indicators: string[] = [];
  if (settings.git.showUnstaged && git.unstaged > 0) {
    indicators.push(input.style("statusLineDirty", `*${git.unstaged}`));
  }
  if (settings.git.showStaged && git.staged > 0) {
    indicators.push(input.style("statusLineStaged", `+${git.staged}`));
  }
  if (settings.git.showUntracked && git.untracked > 0) {
    indicators.push(input.style("statusLineUntracked", `?${git.untracked}`));
  }
  if (indicators.length > 0) {
    const indicatorText = indicators.join(" ");
    content = content ? `${content} ${indicatorText}` : withIcon(input.theme.symbols.icon("git"), indicatorText);
  }
  if (!content) return undefined;
  return input.style(dirty ? "statusLineGitDirty" : "statusLineGitClean", content);
}

function segment(id: StripSegmentId, input: StatusTextInput, contextLine: ContextLineMode): string | undefined {
  const { facts, settings, theme, style } = input;
  const usage = facts.usage;
  switch (id) {
    case "form": {
      if (!input.form) return undefined;
      return style("accent", input.formKind === "plan" ? "● plan review" : "● ask form");
    }
    case "working": {
      const text = (facts.working ?? "")
        .replace(/\x1b\[[0-9;]*[A-Za-z]/g, "")
        .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
        .replace(/\s+/g, " ")
        .trim();
      return text === "" ? style("muted", "idle") : style("accent", text);
    }
    case "model": {
      if (!facts.model) return undefined;
      // Host advisor icon: presence only, in the model's own token, with no status colour.
      const advisorGlyph = theme.symbols.icon("advisor");
      const advisor = facts.advisor && advisorGlyph ? ` ${style("statusLineModel", advisorGlyph)}` : "";
      // Labels come from the resolved theme's symbol map, like the host's own model segment, so the
      // user's symbol preset (unicode/nerd/ascii) shows through. Auto has no resolved level yet
      // through the extension API, so it keeps the host's pending glyph + `auto` form.
      const level = settings.showThinkingLevel ? facts.thinkingLevel : undefined;
      const known = level === "off" || level === "auto" || (level !== undefined && THINKING_LEVELS[level] === true);
      if (level === undefined || !known) return `${style("statusLineModel", facts.model)}${advisor}`;
      const label =
        level === "auto"
          ? `${theme.symbols.symbol("thinking.autoPending")} auto`
          : level === "off"
            ? `${theme.symbols.symbol("status.disabled")} off`
            : theme.symbols.symbol(`thinking.${level}`);
      // Host compact form: the level's leading glyph replaces the model icon and the tail disappears.
      if (settings.compactThinkingLevel) {
        const space = label.indexOf(" ");
        const glyph = space === -1 ? label : label.slice(0, space);
        return `${style("statusLineModel", `${glyph} ${facts.model}`)}${advisor}`;
      }
      return `${style("statusLineModel", facts.model)}${advisor}${style("dim", " · ")}${style(
        thinkingToken(level),
        label,
      )}`;
    }
    case "context_pct": {
      if (!facts.contextWindow || contextLine === "off") return undefined;
      const usage = formatContextUsage(
        facts.contextPercent ?? null,
        facts.contextWindow,
        facts.contextTokens ?? 0,
      );
      // `percentage` is the host formatter's own percent head (`<percent>%/<window>`), not a second formatter.
      const cut = usage.indexOf("/");
      const text =
        contextLine === "percentage"
          ? cut < 0
            ? usage
            : usage.slice(0, cut)
          : contextLine === "embedded"
            ? withIcon(contextIcon(theme), usage)
            : usage;
      return style(contextColor(contextLevel(facts.contextPercent ?? 0, facts.contextWindow)), text);
    }
    case "context_total": {
      if (!facts.contextWindow) return undefined;
      const base = style("statusLineContext", withIcon(contextIcon(theme), formatNumber(facts.contextWindow)));
      const mark = compactionMark(facts);
      return mark === "" ? base : `${base}${style("dim", mark)}`;
    }
    case "token_in":
      return usage
        ? style("statusLineSpend", withIcon(theme.symbols.icon("input"), formatNumber(usage.input)))
        : undefined;
    case "token_out":
      return usage
        ? style("statusLineOutput", withIcon(theme.symbols.icon("output"), formatNumber(usage.output)))
        : undefined;
    case "token_total": {
      if (!usage) return undefined;
      const total =
        usage.input +
        usage.output +
        usage.cacheWrite +
        usage.orchestrationInput +
        usage.orchestrationOutput;
      return total > 0
        ? style("statusLineSpend", withIcon(theme.symbols.icon("tokens"), formatNumber(total)))
        : undefined;
    }
    case "cache_read":
      return usage && usage.cacheRead > 0
        ? style("statusLineSpend", withIcon(theme.symbols.icon("cache"), formatNumber(usage.cacheRead)))
        : undefined;
    case "cache_write":
      return usage && usage.cacheWrite > 0
        ? style("statusLineOutput", withIcon(theme.symbols.icon("cache"), formatNumber(usage.cacheWrite)))
        : undefined;
    case "time_spent":
      return facts.activeMs !== undefined && facts.activeMs >= 1_000
        ? style("text", withIcon(theme.symbols.icon("time"), formatDuration(facts.activeMs)))
        : undefined;
    case "cost":
      return usage
        ? style(
            "statusLineCost",
            billingSummary(
              {
                cost: Math.max(0, usage.cost - usage.subagentCost),
                subagentCost: usage.subagentCost,
                usingSubscription: facts.subscription === true,
                premiumRequests: usage.premiumRequests,
                digits: 2,
              },
              theme.symbols,
            ) ?? `$${usage.cost.toFixed(2)}`,
          )
        : undefined;
    case "path": {
      const display = settings.path.abbreviate ? shortenPath(facts.cwd) : facts.cwd;
      return style(
        "statusLinePath",
        withIcon(theme.symbols.icon("folder"), clampPathLength(display, settings.path.maxLength)),
      );
    }
    case "git":
      return gitText(facts, settings, input);
    case "session_name": {
      if (!facts.sessionName) return undefined;
      if (!input.accent) return style("accent", facts.sessionName);
      try {
        return `${fgSgr(input.accent.accent, theme.depth)}${facts.sessionName}\x1b[39m`;
      } catch {
        return style("accent", facts.sessionName);
      }
    }
  }
}

/** Styled join string for status segments: ` glyph `, or a single space when the glyph trims empty. */
export function statusSeparator(settings: StatusSettings, theme: Theme, style: StyleFn): string {
  let glyph = "";
  try {
    glyph = separatorGlyphs(settings.separator, theme).left.trim();
  } catch {
    // A theme without symbol glyphs still renders: segments join with a space.
  }
  return glyph === "" ? " " : ` ${style("statusLineSep", glyph)} `;
}

function renderSegments(
  ids: readonly StripSegmentId[],
  input: StatusTextInput,
  contextLine: ContextLineMode,
): string {
  const parts: string[] = [];
  for (const id of ids) {
    const text = segment(id, input, contextLine);
    if (text) parts.push(text);
  }
  return parts.join(statusSeparator(input.settings, input.theme, input.style));
}

/** A model name shorter than this is dropped rather than squeezed when the rate needs the room. */
const MODEL_MIN_CELLS = 12;

/**
 * Stream strip text. With a `room` budget (the rate segment takes the rest), the preset's extras
 * go first, then the form marker, then the model is truncated or dropped; the rate always wins.
 */
export function streamStatusText(input: StatusTextInput, room?: number): string {
  const contextLine = input.settings.contextLine;
  if (room === undefined) {
    return renderSegments([...STREAM_BASE, ...input.settings.stream], input, contextLine);
  }
  const sep = statusSeparator(input.settings, input.theme, input.style);
  const join = (parts: readonly (string | undefined)[]): string =>
    parts.filter((text): text is string => text !== undefined && text !== "").join(sep);
  const fits = (text: string): boolean => visibleWidth(text) <= room;
  let form = segment("form", input, contextLine);
  let working = segment("working", input, contextLine);
  let model = segment("model", input, contextLine);
  const extras = input.settings.stream
    .map(id => segment(id, input, contextLine))
    .filter((text): text is string => text !== undefined && text !== "");
  while (extras.length > 0 && !fits(join([form, working, model, ...extras]))) extras.pop();
  if (!fits(join([form, working, model, ...extras]))) form = undefined;
  if (!fits(join([form, working, model, ...extras]))) {
    const withoutModel = join([form, working, ...extras]);
    const modelRoom = room - visibleWidth(withoutModel) - (withoutModel === "" ? 0 : visibleWidth(sep));
    model = model !== undefined && modelRoom >= MODEL_MIN_CELLS ? truncateToWidth(model, modelRoom, Ellipsis.Omit) : undefined;
  }
  // The Director's state is global chrome: clip it last rather than dropping it off the strip.
  if (working !== undefined && !fits(join([form, working, model, ...extras]))) {
    working = truncateToWidth(working, room, Ellipsis.Omit);
  }
  return join([form, working, model, ...extras]);
}

/** Prefix cells for the host-style gauge; the old reading used the same footprint and text keeps the rest. */
const CONTEXT_GAUGE_CELLS = 40;
/** Host marker guard (`component.ts` ≈3440): no boundary ticks below eight cells. */
const CONTEXT_GAUGE_MIN_CELLS = 8;
/** The strip has no editor to starve: once the reading has this much room, draw the gauge. */
const CONTEXT_STRIP_GAUGE_MIN_CELLS = 15;

/** ` ×N` after the context window (`200K ×2`); empty before the first compaction. */
function compactionMark(facts: BoardStatusFacts): string {
  const count = facts.compactionCount;
  return count !== undefined && Number.isFinite(count) && count > 0 ? ` ×${Math.floor(count)}` : "";
}

function embeddedContextPercent(percent: number): string {
  return `${percent > 0 && percent < 1 ? percent.toFixed(1) : Math.round(percent)}%`;
}

function contextGaugeMinWidth(percent: number | undefined, contextWindow: number, compactionCount?: number): number {
  const percentWidth = percent === undefined ? 0 : embeddedContextPercent(percent).length + 2;
  const mark =
    compactionCount !== undefined && Number.isFinite(compactionCount) && compactionCount > 0
      ? ` ×${Math.floor(compactionCount)}`
      : "";
  return percentWidth + formatNumber(contextWindow).length + mark.length + 2;
}

/** Plain fallback when the pane is too narrow for a gauge: percent/window, then percent, then nothing. */
function plainContextText(facts: BoardStatusFacts, width: number): string {
  const maxWidth = Math.max(0, Math.floor(width));
  if (!facts.contextWindow || facts.contextWindow <= 0) return "";
  const reading = formatContextUsage(
    facts.contextPercent ?? null,
    facts.contextWindow,
    facts.contextTokens ?? 0,
  );
  if (visibleWidth(reading) <= maxWidth) return reading;
  if (facts.contextPercent === undefined) return "";
  const percent = `${facts.contextPercent.toFixed(1)}%`;
  return visibleWidth(percent) <= maxWidth ? percent : "";
}

/** Used-run accent bands (bright first) and the label stop; undefined when a color will not resolve. */
function gaugeAccentRamp(
  accent: SessionAccentStops,
  theme: Theme,
  bands: number,
): { bands: string[]; bright: string } | undefined {
  const hexes = Array.from({ length: bands }, (_, band) => blendHex(accent.accent, accent.quiet, (band + 1) / bands));
  if (hexes.some(hex => hex === undefined)) return undefined;
  try {
    return { bands: hexes.map(hex => fgSgr(hex!, theme.depth)), bright: fgSgr(accent.accent, theme.depth) };
  } catch {
    return undefined;
  }
}

export interface InlineContextGauge {
  readonly text: string;
  /** Cells the gauge occupies from the strip's first cell; 0 for the plain fallback. */
  readonly gaugeWidth: number;
  /** Cell column of the pending shrink mark inside the gauge; -1 when not painted. */
  readonly shrinkCol: number;
}

/**
 * Styled inline context gauge for the Input strip; empty at `off` or with no window. Mirrors pi-tui
 * `status-line/component.ts` `#buildContextGaugeFill` (≈3378–3525): embedded labels (`×N`
 * included), used/unused runs, the queued-compaction cut, and speculation/threshold ticks at the
 * host's own percentages.
 */
export function inlineContextGauge(input: StatusTextInput, width: number): InlineContextGauge {
  const { facts, theme, style } = input;
  const mode = input.settings.contextLine;
  const plain = (): InlineContextGauge => ({
    text: plainContextText(facts, Math.max(0, Math.floor(width))),
    gaugeWidth: 0,
    shrinkCol: -1,
  });
  if (mode === "off" || !facts.contextWindow || facts.contextWindow <= 0) {
    return { text: "", gaugeWidth: 0, shrinkCol: -1 };
  }
  const maxWidth = Math.max(0, Math.floor(width));
  if (maxWidth < CONTEXT_STRIP_GAUGE_MIN_CELLS) return plain();
  const gaugeWidth = Math.min(maxWidth, CONTEXT_GAUGE_CELLS);
  if (gaugeWidth < CONTEXT_GAUGE_MIN_CELLS) return plain();

  const horizontal = theme.symbols.box.horizontal;
  if (horizontal === "") return plain();

  const usedPaint = (text: string): string => style("borderAccent", text);
  const unusedPaint = (text: string): string => style("border", text);
  const overflowPaint = (text: string): string => style("error", text);
  const bands = 8;
  const ramp = input.accent ? gaugeAccentRamp(input.accent, theme, bands) : undefined;
  const brightAccentPaint = (text: string): string =>
    ramp ? `${ramp.bright}${text}\x1b[39m` : style("accent", text);
  const thresholdPaint = (text: string): string => {
    try {
      const hex = theme.has("borderAccent") ? theme.hex("borderAccent") : undefined;
      if (hex !== undefined) return `${fgSgr(adjustHsv(hex, { s: 0.7, v: 0.75 }), theme.depth)}${text}\x1b[39m`;
    } catch {
      // A theme without hex/ANSI helpers still draws the gauge in borderAccent.
    }
    return style("borderAccent", text);
  };
  const shrinkPaint = (text: string): string => style("accent", text);
  const specState: SpeculationState = facts.speculationState ?? "idle";
  const speculationPaint = (text: string): string => {
    if (specState === "running") {
      const animation = input.animation;
      return animation === undefined
        ? style("accent", text)
        : shimmerText(text, animation.now, animation.mode, shimmerTiers(theme));
    }
    return specState === "armed" ? style("accent", text) : style("muted", text);
  };
  const dotted = theme.symbols.symbol("boxDotted.horizontal") || horizontal;

  const contextWindow = facts.contextWindow;
  const percent = facts.contextPercent;
  const clampedPct = percent === undefined ? 0 : Math.min(100, Math.max(0, percent));
  const percentOverflow = percent !== undefined && percent > 100;
  const windowText = formatNumber(contextWindow);
  const windowLabel = `${windowText}${compactionMark(facts)}`;
  const windowTextEndOffset = windowText.length;
  let percentLabel = "";
  let percentStart = -1;
  let windowStart = -1;
  let scaleWidth = gaugeWidth;

  if (mode === "embedded") {
    const candidatePercent = percent === undefined ? "" : embeddedContextPercent(percentOverflow ? percent : clampedPct);
    if (gaugeWidth >= contextGaugeMinWidth(percent, contextWindow, facts.compactionCount)) {
      percentLabel = candidatePercent;
      if (percentOverflow) {
        percentStart = gaugeWidth - percentLabel.length;
        windowStart = percentStart - 1 - windowLabel.length;
      } else {
        windowStart = gaugeWidth - windowLabel.length - 1;
      }
      scaleWidth = windowStart;
    }
  }

  const usedCount = Math.min(scaleWidth, Math.max(1, Math.round((clampedPct / 100) * scaleWidth)));
  const bandCells = Math.max(1, Math.ceil(usedCount / bands));
  const thresholdPercent = facts.compactionPercent;
  const marked = (mode === "annotated" || mode === "embedded") && gaugeWidth >= CONTEXT_GAUGE_MIN_CELLS;
  const cellFor = (value: number): number =>
    Math.min(scaleWidth - 1, Math.max(0, Math.round((value / 100) * scaleWidth)));
  let speculationIdx = -1;
  let thresholdIdx = -1;
  let shrinkIdx = -1;
  if (marked && thresholdPercent !== undefined) {
    thresholdIdx = cellFor(thresholdPercent);
    if (facts.speculationPercent !== undefined) speculationIdx = cellFor(facts.speculationPercent);
    if (speculationIdx === thresholdIdx) speculationIdx = -1;
  }
  if (marked && facts.pendingCompaction !== undefined) {
    const target = facts.pendingCompaction.targetTokens;
    shrinkIdx =
      target !== undefined && target > 0 && contextWindow > 0
        ? cellFor((target / contextWindow) * 100)
        : usedCount - 1;
    shrinkIdx = Math.min(scaleWidth - 1, Math.max(0, shrinkIdx));
    if (thresholdIdx === shrinkIdx) thresholdIdx = -1;
    if (speculationIdx === shrinkIdx) speculationIdx = -1;
  }

  const windowTextEnd = windowStart >= 0 ? windowStart + windowTextEndOffset : -1;
  const windowEnd = windowStart >= 0 ? windowStart + windowLabel.length : -1;

  if (percentLabel && percentStart < 0) {
    const maxStart = scaleWidth - percentLabel.length - 1;
    const preferredStart = Math.min(maxStart, Math.max(1, usedCount));
    const marks = [speculationIdx, thresholdIdx, shrinkIdx];
    const overlapsBoundary = (start: number): boolean => {
      const end = start + percentLabel.length;
      return marks.some(mark => mark >= start && mark < end);
    };
    for (let distance = 0; distance <= maxStart; distance++) {
      const left = preferredStart - distance;
      if (left >= 1 && !overlapsBoundary(left)) {
        percentStart = left;
        break;
      }
      const right = preferredStart + distance;
      if (right <= maxStart && !overlapsBoundary(right)) {
        percentStart = right;
        break;
      }
    }
  }

  const speculationGlyph = theme.symbols.symbol("context.speculation");
  const thresholdGlyph = theme.symbols.symbol("context.compaction");
  const shrinkGlyph = theme.symbols.symbol("context.shrink");
  const percentEnd = percentStart >= 0 ? percentStart + percentLabel.length : -1;
  const specAccentActive = (specState === "armed" || specState === "running") && speculationIdx >= 0;
  let shrinkPainted = false;
  let out = "";
  let i = 0;
  while (i < gaugeWidth) {
    let paint: (text: string) => string;
    let text: string;
    if (i >= percentStart && i < percentEnd) {
      const end = Math.min(percentEnd, gaugeWidth);
      paint = percentOverflow ? overflowPaint : ramp ? brightAccentPaint : usedPaint;
      text = percentLabel.slice(i - percentStart, end - percentStart);
      i = end;
    } else if (i === shrinkIdx) {
      shrinkPainted = true;
      paint = shrinkPaint;
      text = shrinkGlyph;
      i++;
    } else if (i === thresholdIdx) {
      paint = thresholdPaint;
      text = thresholdGlyph;
      i++;
    } else if (i === speculationIdx) {
      paint = speculationPaint;
      text = speculationGlyph;
      i++;
    } else {
      const inWindow = i >= windowStart && i < windowEnd;
      let end = Math.min(inWindow ? windowEnd : i < usedCount ? usedCount : gaugeWidth, gaugeWidth);
      if (percentStart > i && percentStart < end) end = percentStart;
      if (shrinkIdx > i && shrinkIdx < end) end = shrinkIdx;
      if (thresholdIdx > i && thresholdIdx < end) end = thresholdIdx;
      if (speculationIdx > i && speculationIdx < end) end = speculationIdx;
      if (!inWindow && windowStart > i && windowStart < end) end = windowStart;
      if (inWindow) {
        // The window number keeps the dimmed threshold paint; its ` ×N` suffix is dim.
        if (i < windowTextEnd && windowTextEnd < end) end = windowTextEnd;
        if (i >= windowTextEnd) {
          paint = (segment: string): string => style("dim", segment);
          text = windowLabel.slice(i - windowStart, end - windowStart);
        } else {
          paint = thresholdPaint;
          text = windowText.slice(i - windowStart, end - windowStart);
        }
      } else {
        const pastShrink = shrinkIdx >= 0 && i > shrinkIdx && i < usedCount;
        const accentShare = specAccentActive && i >= speculationIdx && i < usedCount && !pastShrink;
        // One SGR per band keeps a full used run to a handful of escapes.
        const band = ramp && i < usedCount && !accentShare ? Math.min(bands - 1, Math.floor(i / bandCells)) : -1;
        if (band >= 0) end = Math.min(end, usedCount, (band + 1) * bandCells);
        // The shrink cell splits the run, so one character covers this whole segment.
        const char = pastShrink ? dotted : horizontal;
        text = char.repeat(end - i);
        paint = accentShare
          ? brightAccentPaint
          : band >= 0
            ? segment => `${ramp!.bands[band]!}${segment}\x1b[39m`
            : i < usedCount
              ? usedPaint
              : unusedPaint;
      }
      i = end;
    }
    out += paint(text);
  }
  return { text: out, gaugeWidth, shrinkCol: shrinkPainted ? shrinkIdx : -1 };
}

/** The Input strip's context gauge text; see {@link inlineContextGauge} for hit columns. */
export function inlineContextText(input: StatusTextInput, width: number): string {
  return inlineContextGauge(input, width).text;
}

/** The Input strip's own path and git segments, reused verbatim by the top border. */
export function statusPathText(input: StatusTextInput): string | undefined {
  return segment("path", input, "embedded");
}

export function statusGitText(input: StatusTextInput): string | undefined {
  return segment("git", input, "embedded");
}

/** The session name as the top border's last right part, styled like the host's own name segment. */
export function statusSessionNameText(input: StatusTextInput): string | undefined {
  return segment("session_name", input, "embedded");
}

/** Cells a strip body gets beside an optional right-aligned segment. */
export function stripBodyRoom(width: number, right = "", flush = false): number {
  const safeWidth = Math.max(0, Math.floor(width));
  if (right === "") return flush ? Math.max(0, safeWidth - 1) : Math.max(0, safeWidth - 3);
  const lead = flush ? 0 : 2;
  // A non-flush body keeps one blank cell before the rule fill.
  const gap = flush ? 0 : 1;
  return Math.max(0, safeWidth - lead - visibleWidth(right) - 1 - gap);
}

export function statusStripLine(
  text: string,
  width: number,
  style: StyleFn,
  horizontal: string,
  flush = false,
  right = "",
): string {
  const safeWidth = Math.max(0, Math.floor(width));
  if (safeWidth < 4) return truncateToWidth(horizontal.repeat(safeWidth), safeWidth);
  if (right !== "") {
    // The right segment ends flush at the last cell; one rule cell always sits before it.
    const lead = flush ? 0 : 2;
    const body = truncateToWidth(text, stripBodyRoom(safeWidth, right, flush), Ellipsis.Omit);
    // A blank before the rule keeps the body from touching the fill; a blank inside a rule run is forbidden.
    const gap = flush || body === "" ? "" : " ";
    const fill = Math.max(0, safeWidth - lead - visibleWidth(right) - visibleWidth(body) - gap.length);
    const prefix = flush ? "" : style("borderMuted", `${horizontal} `);
    return `${prefix}${body}${gap}${style("borderMuted", horizontal.repeat(fill))}${right}`;
  }
  if (flush) {
    // The Input strip starts on its gauge cell, flush against the frame edge.
    const body = truncateToWidth(text, Math.max(0, safeWidth - 1), Ellipsis.Omit);
    if (body === "") return style("borderMuted", horizontal.repeat(safeWidth));
    // continuation is rule: a blank cell would notch the run or break it at the frame
    const fill = Math.max(0, safeWidth - visibleWidth(body));
    return `${body}${style("borderMuted", horizontal.repeat(fill))}`;
  }
  const body = truncateToWidth(text, safeWidth - 3, Ellipsis.Omit);
  // An absent body leaves no separator and no trailing space: the fill runs on from the leading rule.
  const gap = body === "" ? "" : " ";
  const fill = Math.max(0, safeWidth - 2 - visibleWidth(body) - gap.length);
  return `${style("borderMuted", `${horizontal} `)}${body}${gap}${style("borderMuted", horizontal.repeat(fill))}`;
}
