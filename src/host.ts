import type { ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { resolveJudge } from "@oh-my-pi/pi-coding-agent/judgment";
import type { ResolvedRoleModel } from "@oh-my-pi/pi-coding-agent/session/agent-session-types";
import { AgentRegistry } from "@oh-my-pi/pi-coding-agent/registry/agent-registry";
import { isAgentViewSession } from "@oh-my-pi/pi-coding-agent/session/agent-session-handle";
import { findScopedSettings, Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { cfgCycleOrder } from "@oh-my-pi/pi-coding-agent/config/model-settings";
import { getKnownRoleIds, getRoleInfo } from "@oh-my-pi/pi-coding-agent/config/model-roles";
import { discoverAgents } from "@oh-my-pi/pi-coding-agent/task/discovery";
import { hungerScore } from "./state";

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
  const judge = resolveJudge({
    settings,
    registry: ctx.modelRegistry,
    sessionModel: ctx.model,
    sessionId: ctx.sessionManager.getSessionId(),
    purpose: "viboard-await",
  });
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
