import type { ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { resolveJudge } from "@oh-my-pi/pi-coding-agent/judgment";
import type { ResolvedRoleModel } from "@oh-my-pi/pi-coding-agent/session/agent-session-types";
import type { computeSessionContextBreakdown as computeContextBreakdownType } from "@oh-my-pi/pi-coding-agent/session/context-usage-runtime";
import type { buildSessionContextView as buildContextViewType } from "@oh-my-pi/pi-coding-agent/session/context-view";
import { AgentRegistry } from "@oh-my-pi/pi-coding-agent/registry/agent-registry";
import { isAgentViewSession, isLocalAgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session-handle";
import { findScopedSettings, Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { cfgCycleOrder } from "@oh-my-pi/pi-coding-agent/config/model-settings";
import { getKnownRoleIds, getRoleInfo } from "@oh-my-pi/pi-coding-agent/config/model-roles";
import { cfgTuiMouse } from "@oh-my-pi/pi-coding-agent/modes/settings";
import { discoverAgents } from "@oh-my-pi/pi-coding-agent/task/discovery";
import { logger } from "@oh-my-pi/pi-utils";
import { hungerScore } from "./state";
import { compactMapFromView, type CompactMap } from "./compaction";

/**
 * Selectable plan-execution roles: the native cycle order first, then every other configured
 * chat role. Undefined when fewer than two roles resolve.
 */
export async function readPlanRoles(cwd: string, agentId: string): Promise<ResolvedRoleModel[] | undefined> {
  const handle = AgentRegistry.global().get(agentId)?.session;
  if (!handle || !isAgentViewSession(handle)) return undefined;
  const settings = findScopedSettings(cwd) ?? (await Settings.loadReadOnly({ cwd }));
  const order = [...new Set([...cfgCycleOrder.get(settings), ...getKnownRoleIds(settings)])];
  const cycle = handle.getRoleModelCycle(order);
  const roles = (cycle?.models ?? []).filter(entry => getRoleInfo(entry.role, settings).accepts(entry.model));
  return roles.length > 1 ? roles : undefined;
}

/** Apply a role from the list exactly like native plan approval; false when it no longer resolves. */
export async function applyPlanRole(cwd: string, agentId: string, role: string): Promise<boolean> {
  const entry = (await readPlanRoles(cwd, agentId))?.find(item => item.role === role);
  const handle = AgentRegistry.global().get(agentId)?.session;
  if (!entry || !handle || !isAgentViewSession(handle)) return false;
  await handle.applyRoleModel(entry);
  return true;
}

/** Every agent a `task` spawn can name: session-tagged plus discovered bundled/user/project/plugin. */
export async function readAgentNames(cwd: string, agentId: string): Promise<string[]> {
  const handle = AgentRegistry.global().get(agentId)?.session;
  const session = handle && isAgentViewSession(handle) ? handle.getSessionAgents() : [];
  const discovered = (await discoverAgents(cwd)).agents;
  return [...new Set([...session, ...discovered].map(agent => agent.name))].sort();
}

/** Whether the operator assigned the JUDGE role; the built-in chain resolves without one. */
export function judgeConfigured(settings: Pick<Settings, "getModelRole">): boolean {
  return settings.getModelRole("judge") !== undefined;
}

const AWAIT_JUDGE_TIMEOUT_MS = 4_000;

/** The session's `judge` role chain for one purpose; the caller checks {@link judgeConfigured} first. */
function judgeFor(ctx: ExtensionContext, settings: Settings, purpose: string) {
  return resolveJudge({
    settings,
    registry: ctx.modelRegistry,
    sessionModel: ctx.model,
    sessionId: ctx.sessionManager.getSessionId(),
    purpose,
  });
}

const AWAIT_HUNGER_LEVELS = [
  "Finished; nothing is asked and nothing waits.",
  'A passing aside the work does not wait on ("let me know if you want changes").',
  "A real question, but the turn still has work it can do without the answer.",
  "Stopped: the next step needs the operator's answer or decision.",
] as const;

/** 0..100 hunger score from the JUDGE role; undefined when no judge role is configured. */
export async function askAwaitJudge(ctx: ExtensionContext, prose: string): Promise<number | undefined> {
  const settings = findScopedSettings(ctx.cwd) ?? (await Settings.loadReadOnly({ cwd: ctx.cwd }));
  if (!judgeConfigured(settings)) return undefined;
  const judge = judgeFor(ctx, settings, "viboard-await");
  const questions = {
    hunger: {
      type: "score",
      instructions:
        "How much does this assistant turn stop and wait for the operator? Judge the turn's own ending: a question it then answers itself, or a summary, is not waiting.",
      criteria: AWAIT_HUNGER_LEVELS,
    },
  } as const;
  const { answers } = await judge.judge(
    { state: { turn: prose.slice(0, 4_000) }, questions },
    { signal: AbortSignal.timeout(AWAIT_JUDGE_TIMEOUT_MS) },
  );
  return hungerScore(answers.hunger.score, AWAIT_HUNGER_LEVELS.length);
}

const PLAN_SPLIT_TIMEOUT_MS = 8_000;

/** The conservative rubric: a split needs workstreams that can be implemented and verified apart. */
const PLAN_SPLIT_CRITERIA = {
  single: "One workstream, or several that must land together; when in doubt, single.",
  split: "Two or more independently implementable workstreams with separable files and verification.",
} as const;

/** Whether a plan is complex enough to decompose; undefined without a judge or on any failure. */
export async function askPlanSplit(ctx: ExtensionContext, plan: string, title: string): Promise<boolean | undefined> {
  try {
    const settings = findScopedSettings(ctx.cwd) ?? (await Settings.loadReadOnly({ cwd: ctx.cwd }));
    if (!judgeConfigured(settings)) return undefined;
    const judge = judgeFor(ctx, settings, "viboard-plan-split");
    const questions = {
      verdict: {
        type: "choice",
        instructions:
          "Should this plan be split into child plans that are each reviewed and implemented separately, or proposed as one plan?",
        criteria: PLAN_SPLIT_CRITERIA,
      },
    } as const;
    const { answers } = await judge.judge(
      { state: { title, plan: plan.slice(0, 16_000) }, questions },
      { signal: AbortSignal.timeout(PLAN_SPLIT_TIMEOUT_MS) },
    );
    return answers.verdict.choice === "split" && answers.verdict.confidence >= 0.6;
  } catch {
    return undefined;
  }
}

/** The `tui.mouse` handle's surface; production always passes the host's own `cfgTuiMouse`. */
export interface MouseCaptureSetting {
  get(settings: Settings): boolean;
  override(settings: Settings, value: boolean): void;
  clearOverride(settings: Settings): void;
}

/**
 * Turn the terminal's mouse capture on until the returned release runs, once.
 *
 * Host-private, checked against @oh-my-pi/pi-coding-agent 19.2.1: `Setting.override` writes only
 * the runtime-override layer (never config.yml), and `modes/interactive-mode.ts` listens on the
 * session's own instance — `cfgTuiMouse.listen(this.settings, on => this.shell.setInlineMouse(on
 * ? "any" : "off"))` — so the override enables capture live and `clearOverride` restores the
 * persisted value.
 *
 * shortcut: restoring clears the override, so a runtime `tui.mouse` override set by an SDK/CLI
 * embedder is dropped too; upgrade when the host exposes its override layer.
 */
export function borrowMouseCapture(settings: Settings, handle: MouseCaptureSetting = cfgTuiMouse): () => void {
  try {
    if (handle.get(settings)) return () => {};
    handle.override(settings, true);
  } catch (error) {
    logger.warn(`ViBoard: could not borrow mouse capture: ${error instanceof Error ? error.message : String(error)}`);
    return () => {};
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    try {
      handle.clearOverride(settings);
    } catch (error) {
      logger.warn(
        `ViBoard: could not restore the mouse setting: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };
}

/** Borrow mouse capture for the board opened in `cwd`; a no-op release when no live instance resolves. */
export function borrowMouseCaptureFor(cwd: string): () => void {
  const settings = findScopedSettings(cwd);
  return settings ? borrowMouseCapture(settings) : () => {};
}

interface ContextViewModules {
  computeSessionContextBreakdown: typeof computeContextBreakdownType;
  buildSessionContextView: typeof buildContextViewType;
}

/**
 * The `/context` modules, loaded once through a guarded dynamic import. A static import that fails
 * under the omp extension loader would take the plugin down for a display feature: `context-view`
 * reaches runtime edges this extension has never loaded (`./messages`,
 * `@oh-my-pi/pi-ai/providers/transform-messages`). A failed load is one warning and no map; the
 * overlay falls back to the status bands.
 *
 * shortcut: one load attempt per process, so a transient failure keeps the fallback until restart;
 * upgrade when the host exposes a stable context API.
 */
let contextViewLoad: Promise<ContextViewModules | undefined> | undefined;
function loadContextView(): Promise<ContextViewModules | undefined> {
  contextViewLoad ??= Promise.all([
    import("@oh-my-pi/pi-coding-agent/session/context-usage-runtime"),
    import("@oh-my-pi/pi-coding-agent/session/context-view"),
  ])
    .then(([runtime, view]) => ({
      computeSessionContextBreakdown: runtime.computeSessionContextBreakdown,
      buildSessionContextView: view.buildSessionContextView,
    }))
    .catch(error => {
      logger.warn(
        `ViBoard: /context modules unavailable (${error instanceof Error ? error.message : String(error)}); the compaction overlay will use the status bands.`,
      );
      return undefined;
    });
  return contextViewLoad;
}

/**
 * The host `/context` map for one agent, taken once at compaction start. Mirrors
 * `command-controller.ts:1023-1056`: `computeSessionContextBreakdown` then
 * `buildSessionContextView(session, breakdown)`, whose default argument would run the snapcompact
 * wire-savings planner over the whole history — skipped here (cost, and storage-level numbers are
 * what compaction rewrites). A failed load, a missing or non-local handle, an unknown window, or any
 * throw yields `undefined`; the overlay then paints the status-facts bands.
 *
 * shortcut: the snapshot tokenizes the whole history once per compaction run, and a very large
 * history can delay the first overlay frame; upgrade when the host exposes a progress API.
 */
export async function readCompactionMap(
  agentId: string,
  load: () => Promise<ContextViewModules | undefined> = loadContextView,
): Promise<CompactMap | undefined> {
  try {
    const modules = await load();
    if (!modules) return undefined;
    const handle = AgentRegistry.global().get(agentId)?.session;
    if (!handle || !isLocalAgentSession(handle)) return undefined;
    const breakdown = modules.computeSessionContextBreakdown(handle);
    if (!(breakdown.contextWindow > 0) || !Number.isFinite(breakdown.contextWindow)) return undefined;
    const view = modules.buildSessionContextView(handle, breakdown);
    return compactMapFromView(view.breakdown, view.categories);
  } catch {
    return undefined;
  }
}
