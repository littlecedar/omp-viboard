/**
 * Board-side formatting: context usage, billing, thinking-level tokens, status
 * separators and the turn summary line. The usage and billing helpers are
 * vendored from `@oh-my-pi/pi-coding-agent/src/ui/status/format.ts` (19.4.1),
 * whose module an extension cannot resolve; `thinkingToken` and
 * `separatorGlyphs` mirror `ui/status/segments.ts` and `ui/styles/status/top.ts`.
 * Re-check them on a host refresh.
 */
import type { SymbolSet, Theme } from "@oh-my-pi/pi-tui/theme/contract";
import { formatDuration, formatNumber, normalizePremiumRequests } from "@oh-my-pi/pi-utils";
import type { StatusLinePreset, StatusLineSeparatorStyle } from "@oh-my-pi/pi-coding-agent/config/status-line-schema";
import { STATUS_LINE_PRESETS } from "@oh-my-pi/pi-coding-agent/modes/view-model/status-line/presets";
import type { TurnUsageSummary } from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/usage-row";

/** How full the context window reads. */
export type ContextLevel = "normal" | "warning" | "purple" | "error";

/** Level thresholds: a level starts at its percent or its token count, whichever comes first. */
const CONTEXT_LEVELS: readonly { level: ContextLevel; percent: number; tokens: number }[] = [
  { level: "error", percent: 90, tokens: 500_000 },
  { level: "purple", percent: 70, tokens: 270_000 },
  { level: "warning", percent: 50, tokens: 150_000 },
];

export function contextLevel(percent: number, window: number): ContextLevel {
  if (!Number.isFinite(percent) || percent <= 0) return "normal";
  for (const { level, percent: atPercent, tokens } of CONTEXT_LEVELS) {
    const start = Number.isFinite(window) && window > 0 ? Math.min(atPercent, (tokens / window) * 100) : atPercent;
    if (percent >= start) return level;
  }
  return "normal";
}

/** `182.4k` token count: lowercase suffix, one decimal below a million. */
export function formatTokenCount(n: number): string {
  if (n < 1_000) return String(Math.round(n));
  const unit = n < 1_000_000 ? 1_000 : 1_000_000;
  const fixed = (n / unit).toFixed(1);
  return `${fixed.endsWith(".0") ? fixed.slice(0, -2) : fixed}${unit === 1_000 ? "k" : "m"}`;
}

/** Theme color of a context level. */
export function contextColor(level: ContextLevel): string {
  switch (level) {
    case "error":
      return "error";
    case "purple":
      return "thinkingHigh";
    case "warning":
      return "warning";
    default:
      return "statusLineContext";
  }
}

/** `25.0%/200K`; `<tokens>/?` when the window is unknown (`?` percent while usage is unknown). */
export function formatContextUsage(percent: number | null, window: number, tokens: number): string {
  if (!Number.isFinite(window) || window <= 0) return `${formatNumber(tokens)}/?`;
  return `${percent === null ? "?" : `${percent.toFixed(1)}%`}/${formatNumber(window)}`;
}

/** What a billing summary covers. */
export interface Billing {
  readonly cost: number;
  readonly usingSubscription: boolean;
  readonly premiumRequests: number;
  /** Decimals of the amounts (status line 2, footer 3). */
  readonly digits: number;
  readonly pricingPeriod?: "peak" | "off-peak";
  /** Subagent-tree spend, shown `(+…)` after the session's own. */
  readonly subagentCost?: number;
  /** Server-reported AI credits; `unknownCalls` makes the figure a lower bound (`+`). */
  readonly aiu?: { readonly nano: number; readonly unknownCalls: number };
  readonly advisor?: { readonly cost: number; readonly usingSubscription: boolean };
}

const NANO_AIU_PER_CREDIT = 1e9;

/** AI credits at `digits` decimals; a trailing `+` marks a lower bound (calls without a billing frame). */
function formatAiuCredits(aiu: { readonly nano: number; readonly unknownCalls: number }, digits: number): string {
  return `${(aiu.nano / NANO_AIU_PER_CREDIT).toFixed(digits)}${aiu.unknownCalls > 0 ? "+" : ""}`;
}

/**
 * `$0.42`, `$1.234 ★ 3`, `S1.20 (+0.30) 4.56+ cr`, `(sub)`…: the session's spend
 * with its unit printed once, subagent spend, the pricing period, premium
 * requests, AI credits and advisor spend. Undefined when there is nothing to bill.
 */
export function billingSummary(billing: Billing, symbols: SymbolSet): string | undefined {
  const premium = normalizePremiumRequests(billing.premiumRequests);
  const advisorCost = billing.advisor?.cost ?? 0;
  const subagentCost = billing.subagentCost ?? 0;
  if (
    !billing.cost &&
    !subagentCost &&
    !advisorCost &&
    !billing.usingSubscription &&
    !premium &&
    !billing.aiu &&
    !billing.pricingPeriod
  ) {
    return undefined;
  }
  const parts: string[] = [];
  const subscription = symbols.icon("subscription");
  const subscriptionUnit = symbols.preset === "nerd" && subscription ? `${subscription} ` : "S";
  let shown: boolean | undefined;
  if (billing.cost || billing.pricingPeriod || subagentCost) {
    const unit = billing.usingSubscription ? subscriptionUnit : "$";
    parts.push(`${unit}${billing.cost.toFixed(billing.digits)}`);
    shown = billing.usingSubscription;
  } else if (billing.usingSubscription) {
    parts.push(subscription || "(sub)");
    shown = true;
  }
  if (subagentCost) parts.push(`(+${subagentCost.toFixed(billing.digits)})`);
  if (billing.pricingPeriod) parts.push(billing.pricingPeriod === "peak" ? "↑" : "↓");
  if (premium) parts.push(`★ ${formatNumber(premium)}`);
  if (billing.aiu) parts.push(`${formatAiuCredits(billing.aiu, billing.digits)} cr`);
  if (advisorCost && billing.advisor) {
    const usingSubscription = billing.advisor.usingSubscription;
    const unit = shown === usingSubscription ? "" : usingSubscription ? subscriptionUnit : "$";
    const amount = `${unit}${advisorCost.toFixed(billing.digits)}`;
    const advisor = symbols.icon("advisor") || "(adv)";
    const labelled = advisor === "(adv)" ? `${amount} ${advisor}` : `${advisor} ${amount}`;
    parts.push(parts.length > 0 ? `+ ${labelled}` : labelled);
  }
  return parts.length > 0 ? parts.join(" ") : undefined;
}

/** The theme color a thinking level's label wears; `max` shares the highest token the theme has. */
export function thinkingToken(level: string): string {
  switch (level) {
    case "minimal":
      return "thinkingMinimal";
    case "low":
      return "thinkingLow";
    case "medium":
      return "thinkingMedium";
    case "high":
      return "thinkingHigh";
    case "xhigh":
    case "max":
      return "thinkingXhigh";
    default:
      return "thinkingOff";
  }
}

/** A status-line preset's segments and separator; unknown names read as `default`. */
export function getPreset(name: string): (typeof STATUS_LINE_PRESETS)[StatusLinePreset] {
  return STATUS_LINE_PRESETS[name as StatusLinePreset] ?? STATUS_LINE_PRESETS.default;
}

/** The left/right join glyphs of a separator style, resolved from the theme's symbol preset. */
export function separatorGlyphs(style: StatusLineSeparatorStyle, theme: Theme): { left: string; right: string } {
  const symbol = (key: string): string => theme.symbols.symbol(key);
  switch (style) {
    case "powerline":
      return { left: symbol("sep.powerlineLeft"), right: symbol("sep.powerlineRight") };
    case "slash":
      return { left: symbol("sep.slash").trim(), right: symbol("sep.slash").trim() };
    case "pipe":
      return { left: symbol("sep.pipe").trim(), right: symbol("sep.pipe").trim() };
    case "block":
      return { left: symbol("sep.block"), right: symbol("sep.block") };
    case "none":
      return { left: symbol("sep.space"), right: symbol("sep.space") };
    case "ascii":
      return { left: symbol("sep.asciiLeft"), right: symbol("sep.asciiRight") };
    default:
      return { left: symbol("sep.powerlineThinLeft"), right: symbol("sep.powerlineThinRight") };
  }
}

/**
 * The turn line under the stream: `12.4s · 19K tok · $0.02 this turn` (the
 * time drops out when unknown, the cost when nothing was billed).
 */
export function formatTurnUsage(summary: TurnUsageSummary): { text: string; title: string } {
  const tokens = summary.input + summary.output;
  const cost = summary.cost > 0 ? (summary.cost < 0.005 ? "<$0.01" : `$${summary.cost.toFixed(2)}`) : undefined;
  const time = summary.elapsedMs === undefined ? undefined : formatDuration(summary.elapsedMs);
  const text = [time, `${formatNumber(tokens)} tok`, cost].filter(part => part !== undefined).join(" · ");
  const exact = `${tokens.toLocaleString("en-US")} tokens (${summary.input.toLocaleString("en-US")} in · ${summary.output.toLocaleString("en-US")} out)`;
  const title = [time, exact, cost].filter(part => part !== undefined).join(" · ");
  return { text: `${text} this turn`, title: `This turn: ${title}` };
}
