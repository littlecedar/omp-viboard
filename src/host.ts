import type { ResolvedRoleModel } from "@oh-my-pi/pi-coding-agent/session/agent-session-types";
import { AgentRegistry } from "@oh-my-pi/pi-coding-agent/registry/agent-registry";
import { isAgentViewSession } from "@oh-my-pi/pi-coding-agent/session/agent-session-handle";
import { findScopedSettings, Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { cfgCycleOrder } from "@oh-my-pi/pi-coding-agent/config/model-settings";
import { getKnownRoleIds, getRoleInfo } from "@oh-my-pi/pi-coding-agent/config/model-roles";
import { discoverAgents } from "@oh-my-pi/pi-coding-agent/task/discovery";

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
