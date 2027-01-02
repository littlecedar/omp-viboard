import { getPluginSettings } from "@oh-my-pi/pi-coding-agent/extensibility/plugins/loader";
import { PANE_PERCENT_MAX, PANE_PERCENT_MIN, type ThreadSort } from "./state";

export const PLUGIN_NAME = "omp-viboard";

export interface PaneLayout {
  leftColumnPercent: number;
  threadsPercent: number;
  conversationPercent: number;
}

export const DEFAULT_PANE_LAYOUT: PaneLayout = {
  leftColumnPercent: 34,
  threadsPercent: 67,
  conversationPercent: 67,
};

/** How a reply deadline reaches the director: mid-turn aside, or the next turn's prompt. */
export type DeadlineMode = "nudge" | "turn";
/** Whether small-context compact mode is automatic, forced on, or forced off. */
export type CompactPrompt = "auto" | "on" | "off";
export interface ViboardKnobs extends PaneLayout {
  /** Deprecated: `draftSaveDelaySeconds` is still parsed so old configs load, but nothing reads it. */
  draftSaveDelayMs: number;
  promptNudgeGap: number;
  sessionRenameSeconds: number;
  ircMirrorIdleSeconds: number;
  /** Let the `widget` model refine a WORKER card name from its spawn brief; off derives it deterministically and calls no model. */
  workerCardModelName: boolean;
  /** Seconds after an explicit close before its thread prunes; `0` disables the age trigger. */
  closedThreadRetentionSeconds: number;
  /** Newest closed threads to keep; `0` disables the count cap. */
  closedThreadRetentionMax: number;
  /** Messages kept per open thread; over it, the oldest rows trim to 80%; `0` disables. */
  threadMessageRetention: number;
  /** Seconds a completed TODO task stays before ViBoard removes it; `0` disables. */
  todoCompletedRetentionSeconds: number;
  initialReplyDeadlineSeconds: number;
  successiveReplyDeadlineSeconds: number;
  hardUpdateDeadlineSeconds: number;
  initialReplyDeadlineMode: DeadlineMode;
  successiveReplyDeadlineMode: DeadlineMode;
  threadSort: ThreadSort;
  /** One-shot reminder when the last turn asked the operator in prose without a board call. */
  awaitNudge: boolean;
  /** Telegraphic nudge: after a long message or plan near the length cap reads as compressed notes, prompt once to explain it in plain prose. */
  telegraphicNudge: boolean;
  /** JUDGE-role hunger score (0-100) at or above which the await note fires. */
  awaitJudgeThreshold: number;
  /** The `viboard_context` tool, its skill and its marks; off registers the tool but refuses every action. */
  contextTool: boolean;
  /** Refuse command tools (bash, eval, python) for workers bound to an unapproved plan; off allows them while edits stay refused. */
  planGateShellTools: boolean;
  /** Small-context compact prompt: auto trims blocks, nudges and reads at <=64k; on forces; off disables. */
  compactPrompt: CompactPrompt;
}

export const DEFAULT_KNOBS: ViboardKnobs = {
  ...DEFAULT_PANE_LAYOUT,
  draftSaveDelayMs: 800,
  promptNudgeGap: 0,
  sessionRenameSeconds: 300,
  ircMirrorIdleSeconds: 300,
  workerCardModelName: false,
  closedThreadRetentionSeconds: 900,
  closedThreadRetentionMax: 100,
  threadMessageRetention: 100,
  todoCompletedRetentionSeconds: 600,
  initialReplyDeadlineSeconds: 30,
  successiveReplyDeadlineSeconds: 300,
  hardUpdateDeadlineSeconds: 600,
  initialReplyDeadlineMode: "nudge",
  successiveReplyDeadlineMode: "turn",
  threadSort: "activity",
  awaitNudge: true,
  telegraphicNudge: true,
  awaitJudgeThreshold: 70,
  contextTool: true,
  planGateShellTools: true,
  compactPrompt: "auto",
};

/** Raw merged plugin settings (global + project overrides). */
export function loadRawSettings(cwd: string): Promise<Record<string, unknown>> {
  return getPluginSettings(PLUGIN_NAME, cwd);
}

function numeric(value: unknown): number | undefined {
  const parsed =
    typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function readKnobs(raw: Record<string, unknown>): ViboardKnobs {
  const knobs = { ...DEFAULT_KNOBS };
  /** A bounded whole-number knob (seconds or a count): floored, clamped to `0..max`, absent when not a number. */
  const secondsOf = (value: unknown, max: number): number | undefined => {
    const parsed = numeric(value);
    return parsed === undefined ? undefined : Math.max(0, Math.min(max, Math.floor(parsed)));
  };
  // The manifest setting is seconds; the board's own debounce field stays milliseconds. Settings
  // stored before that rename were milliseconds, so they keep their exact timing.
  const delaySeconds = numeric(raw.draftSaveDelaySeconds);
  const legacyDelayMs = numeric(raw.draftSaveDelayMs);
  const draftSeconds =
    delaySeconds ?? (legacyDelayMs === undefined ? undefined : legacyDelayMs / 1_000);
  if (draftSeconds !== undefined) {
    knobs.draftSaveDelayMs = Math.round(Math.max(0, Math.min(10, draftSeconds)) * 1_000);
  }
  const gap = secondsOf(raw.promptNudgeGap, 50);
  if (gap !== undefined) knobs.promptNudgeGap = gap;
  const renameSeconds = secondsOf(raw.sessionRenameSeconds, 86_400);
  if (renameSeconds !== undefined) knobs.sessionRenameSeconds = renameSeconds;
  const mirrorIdle = secondsOf(raw.ircMirrorIdleSeconds, 86_400);
  if (mirrorIdle !== undefined) knobs.ircMirrorIdleSeconds = mirrorIdle;
  const closedRetention = secondsOf(raw.closedThreadRetentionSeconds, 31_536_000);
  if (closedRetention !== undefined) knobs.closedThreadRetentionSeconds = closedRetention;
  const closedMax = secondsOf(raw.closedThreadRetentionMax, 10_000);
  if (closedMax !== undefined) knobs.closedThreadRetentionMax = closedMax;
  const messageRetention = secondsOf(raw.threadMessageRetention, 5_000);
  if (messageRetention !== undefined) knobs.threadMessageRetention = messageRetention;
  const todoRetention = secondsOf(raw.todoCompletedRetentionSeconds, 31_536_000);
  if (todoRetention !== undefined) knobs.todoCompletedRetentionSeconds = todoRetention;
  const initialSeconds = secondsOf(raw.initialReplyDeadlineSeconds, 3_600);
  if (initialSeconds !== undefined) knobs.initialReplyDeadlineSeconds = initialSeconds;
  // Settings stored before the minutes-to-seconds rename still time the same way: their value was minutes.
  const seconds = numeric(raw.successiveReplyDeadlineSeconds);
  const legacyMinutes = numeric(raw.successiveReplyDeadlineMinutes) ?? numeric(raw.responseDeadlineMinutes);
  const successive = secondsOf(seconds ?? (legacyMinutes === undefined ? undefined : legacyMinutes * 60), 86_400);
  if (successive !== undefined) knobs.successiveReplyDeadlineSeconds = successive;
  const hardSeconds = secondsOf(raw.hardUpdateDeadlineSeconds, 86_400);
  if (hardSeconds !== undefined) knobs.hardUpdateDeadlineSeconds = hardSeconds;
  const mode = (value: unknown, fallback: DeadlineMode): DeadlineMode => {
    if (value === "nudge" || value === "turn") return value;
    return value === undefined ? fallback : "nudge";
  };
  knobs.initialReplyDeadlineMode = mode(raw.initialReplyDeadlineMode, knobs.initialReplyDeadlineMode);
  knobs.successiveReplyDeadlineMode = mode(raw.successiveReplyDeadlineMode, knobs.successiveReplyDeadlineMode);
  knobs.threadSort =
    raw.threadSort === "created" || raw.threadSort === "activity" ? raw.threadSort : knobs.threadSort;
  if (typeof raw.workerCardModelName === "boolean") knobs.workerCardModelName = raw.workerCardModelName;
  else if (raw.workerCardModelName === "true" || raw.workerCardModelName === "false")
    knobs.workerCardModelName = raw.workerCardModelName === "true";
  if (typeof raw.awaitNudge === "boolean") knobs.awaitNudge = raw.awaitNudge;
  else if (raw.awaitNudge === "true" || raw.awaitNudge === "false") knobs.awaitNudge = raw.awaitNudge === "true";
  if (typeof raw.telegraphicNudge === "boolean") knobs.telegraphicNudge = raw.telegraphicNudge;
  else if (raw.telegraphicNudge === "true" || raw.telegraphicNudge === "false") knobs.telegraphicNudge = raw.telegraphicNudge === "true";
  if (typeof raw.contextTool === "boolean") knobs.contextTool = raw.contextTool;
  else if (raw.contextTool === "true" || raw.contextTool === "false") knobs.contextTool = raw.contextTool === "true";
  if (typeof raw.planGateShellTools === "boolean") knobs.planGateShellTools = raw.planGateShellTools;
  else if (raw.planGateShellTools === "true" || raw.planGateShellTools === "false")
    knobs.planGateShellTools = raw.planGateShellTools === "true";
  if (raw.compactPrompt === "auto" || raw.compactPrompt === "on" || raw.compactPrompt === "off") {
    knobs.compactPrompt = raw.compactPrompt;
  }
  const percent = (value: unknown, fallback: number): number => {
    const parsed = numeric(value);
    return parsed === undefined ? fallback : Math.max(PANE_PERCENT_MIN, Math.min(PANE_PERCENT_MAX, Math.floor(parsed)));
  };
  knobs.leftColumnPercent = percent(raw.leftColumnPercent, DEFAULT_PANE_LAYOUT.leftColumnPercent);
  knobs.threadsPercent = percent(raw.threadsPercent, DEFAULT_PANE_LAYOUT.threadsPercent);
  knobs.conversationPercent = percent(raw.conversationPercent, DEFAULT_PANE_LAYOUT.conversationPercent);
  const threshold = numeric(raw.awaitJudgeThreshold);
  knobs.awaitJudgeThreshold =
    threshold === undefined ? DEFAULT_KNOBS.awaitJudgeThreshold : Math.max(0, Math.min(100, Math.floor(threshold)));
  return knobs;
}
