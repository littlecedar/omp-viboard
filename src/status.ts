import type { Theme, ThemeColor } from "@oh-my-pi/pi-tui/theme";
import {
  formatContextUsage,
  getContextUsageLevel,
  getContextUsageThemeColor,
} from "@oh-my-pi/pi-tui/chrome/context-thresholds";
import { formatBillingSummary, getPreset } from "@oh-my-pi/pi-tui/status-line";
import { formatDuration, formatNumber, shortenPath } from "@oh-my-pi/pi-tui/render/render-utils";
import { truncateToWidth, visibleWidth } from "@oh-my-pi/pi-tui";
import type { StatusLineSegmentId } from "@oh-my-pi/pi-tui/status-line";
import { findScopedSettings, Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import {
  cfgGitEnabled,
  cfgStatusLineLeftSegments,
  cfgStatusLinePreset,
  cfgStatusLineRightSegments,
  cfgStatusLineSegmentOptions,
} from "@oh-my-pi/pi-coding-agent/modes/settings";

export type StyleFn = (color: ThemeColor, text: string) => string;

export type StripSegmentId =
  | "status"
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

export interface BoardStatusFacts {
  cwd: string;
  model?: string;
  contextPercent?: number;
  contextTokens?: number;
  contextWindow?: number;
  usage?: BoardUsage;
  activeMs?: number;
  sessionName?: string;
  git?: BoardGit | null;
  subscription?: boolean;
}

export interface StatusSettings {
  stream: readonly StripSegmentId[];
  input: readonly StripSegmentId[];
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
  path: { abbreviate: true, maxLength: 40 },
  git: { enabled: true, showBranch: true, showStaged: true, showUnstaged: true, showUntracked: true },
};

const STREAM_BASE: readonly StripSegmentId[] = ["status", "model", "context_pct"];
const INPUT_BASE: readonly StripSegmentId[] = ["path", "git", "cost"];
const STREAM_EXTRAS: Partial<Record<StripSegmentId, true>> = {
  context_total: true,
  token_in: true,
  token_out: true,
  token_total: true,
  cache_read: true,
  cache_write: true,
  time_spent: true,
};
const INPUT_EXTRAS: Partial<Record<StripSegmentId, true>> = { session_name: true };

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
  const git = (raw.git ?? {}) as { showBranch?: unknown; showStaged?: unknown; showUnstaged?: unknown; showUntracked?: unknown };
  return {
    stream: extrasFrom(configured, STREAM_EXTRAS, STREAM_BASE),
    input: extrasFrom(configured, INPUT_EXTRAS, INPUT_BASE),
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
  streaming: boolean;
  form: boolean;
  theme: Theme;
  style: StyleFn;
}

function withIcon(icon: string, text: string): string {
  return icon ? `${icon} ${text}` : text;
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
  let content = settings.git.showBranch && git.branch ? withIcon(input.theme.icon.branch, git.branch) : "";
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
    content = content ? `${content} ${indicatorText}` : withIcon(input.theme.icon.git, indicatorText);
  }
  if (!content) return undefined;
  return input.style(dirty ? "statusLineGitDirty" : "statusLineGitClean", content);
}

function segment(id: StripSegmentId, input: StatusTextInput): string | undefined {
  const { facts, settings, theme, style } = input;
  const usage = facts.usage;
  switch (id) {
    case "status": {
      const label = input.form ? "● ask form" : input.streaming ? "● streaming" : "○ idle";
      return style(input.form || input.streaming ? "accent" : "muted", label);
    }
    case "model":
      return facts.model ? style("statusLineModel", withIcon(theme.icon.model, facts.model)) : undefined;
    case "context_pct": {
      if (!facts.contextWindow) return undefined;
      const level = getContextUsageLevel(facts.contextPercent ?? 0, facts.contextWindow);
      return style(
        getContextUsageThemeColor(level),
        withIcon(
          theme.icon.context,
          formatContextUsage(facts.contextPercent, facts.contextWindow, facts.contextTokens),
        ),
      );
    }
    case "context_total":
      return facts.contextWindow
        ? style("statusLineContext", withIcon(theme.icon.context, formatNumber(facts.contextWindow)))
        : undefined;
    case "token_in":
      return usage ? style("statusLineSpend", withIcon(theme.icon.input, formatNumber(usage.input))) : undefined;
    case "token_out":
      return usage ? style("statusLineOutput", withIcon(theme.icon.output, formatNumber(usage.output))) : undefined;
    case "token_total": {
      if (!usage) return undefined;
      const total =
        usage.input +
        usage.output +
        usage.cacheWrite +
        usage.orchestrationInput +
        usage.orchestrationOutput;
      return total > 0 ? style("statusLineSpend", withIcon(theme.icon.tokens, formatNumber(total))) : undefined;
    }
    case "cache_read":
      return usage && usage.cacheRead > 0
        ? style("statusLineSpend", withIcon(theme.icon.cache, formatNumber(usage.cacheRead)))
        : undefined;
    case "cache_write":
      return usage && usage.cacheWrite > 0
        ? style("statusLineOutput", withIcon(theme.icon.cache, formatNumber(usage.cacheWrite)))
        : undefined;
    case "time_spent":
      return facts.activeMs !== undefined && facts.activeMs >= 1_000
        ? style("text", withIcon(theme.icon.time, formatDuration(facts.activeMs)))
        : undefined;
    case "cost":
      return usage
        ? style(
            "statusLineCost",
            formatBillingSummary(
              {
                cost: Math.max(0, usage.cost - usage.subagentCost),
                subagentCost: usage.subagentCost,
                usingSubscription: facts.subscription === true,
                premiumRequests: usage.premiumRequests,
                fractionDigits: 2,
              },
              theme,
            ) ?? `$${usage.cost.toFixed(2)}`,
          )
        : undefined;
    case "path": {
      const display = settings.path.abbreviate ? shortenPath(facts.cwd) : facts.cwd;
      return style("statusLinePath", withIcon(theme.icon.folder, clampPathLength(display, settings.path.maxLength)));
    }
    case "git":
      return gitText(facts, settings, input);
    case "session_name":
      return facts.sessionName ? style("accent", facts.sessionName) : undefined;
  }
}

function renderSegments(ids: readonly StripSegmentId[], input: StatusTextInput): string {
  const parts: string[] = [];
  for (const id of ids) {
    const text = segment(id, input);
    if (text) parts.push(text);
  }
  return parts.join(` ${input.style("statusLineSep", "·")} `);
}

export function streamStatusText(input: StatusTextInput): string {
  return renderSegments([...STREAM_BASE, ...input.settings.stream], input);
}

export function inputStatusText(input: StatusTextInput): string {
  return renderSegments([...INPUT_BASE, ...input.settings.input], input);
}

export function statusStripLine(text: string, width: number, style: StyleFn, horizontal: string): string {
  const safeWidth = Math.max(0, Math.floor(width));
  if (safeWidth < 4) return truncateToWidth(horizontal.repeat(safeWidth), safeWidth);
  const body = truncateToWidth(text, safeWidth - 3);
  const fill = Math.max(0, safeWidth - 3 - visibleWidth(body));
  return `${style("borderMuted", `${horizontal} `)}${body} ${style("borderMuted", horizontal.repeat(fill))}`;
}
