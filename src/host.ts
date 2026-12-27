import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { resolveJudge } from "@oh-my-pi/pi-coding-agent/judgment";
import type {
  computeSessionContextBreakdown as computeContextBreakdownType,
  computeSessionContextBreakdownWithSavings as computeSavingsBreakdownType,
} from "@oh-my-pi/pi-coding-agent/session/context-usage-runtime";
import type { ContextBreakdown } from "@oh-my-pi/pi-coding-agent/session/context-usage";
import type { buildSessionContextView as buildContextViewType } from "@oh-my-pi/pi-coding-agent/session/context-view";
import type { ContextViewData } from "@oh-my-pi/pi-coding-agent/session/context-view-model";
import { AgentRegistry, MAIN_AGENT_ID } from "@oh-my-pi/pi-coding-agent/registry/agent-registry";
import { isAgentViewSession, isLocalAgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session-handle";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import type { ToolSession } from "@oh-my-pi/pi-coding-agent/tools/registry";
import { findScopedSettings, Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { cfgTuiMouse } from "@oh-my-pi/pi-coding-agent/modes/settings";
import { discoverAgents, getAgent } from "@oh-my-pi/pi-coding-agent/task/discovery";
import type { AgentDefinition } from "@oh-my-pi/pi-coding-agent/task/types";
import {
  reserveStructuredSubagentId,
  runStructuredSubagent,
} from "@oh-my-pi/pi-coding-agent/task/structured-subagent";
import { runSubagentFollowUpTurn } from "@oh-my-pi/pi-coding-agent/task/executor";
import { AgentLifecycleManager } from "@oh-my-pi/pi-coding-agent/registry/agent-lifecycle";
import { AsyncJobManager, type AsyncJobManagerApi } from "@oh-my-pi/pi-coding-agent/async/job-manager";
import type { WorkerDefinition, WorkerEvent, WorkerHost } from "./worker-runtime";
import { logger } from "@oh-my-pi/pi-utils";
import { billableTokens, hungerScore } from "./state";
import { compactMapFromView, type CompactMap } from "./compaction";
import { cloneTodoPhases, normalizeTodoPhases, scanTodoPhases, type TodoPhase } from "./todo";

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

const TELEGRAPHIC_JUDGE_TIMEOUT_MS = 4_000;

const TELEGRAPHIC_CRITERIA = {
  telegraphic:
    "Written as compressed notes near a character cap: dense file:line pointers, label: shorthand, arrow chains, packed lines and clipped fragments with almost no connecting prose. Known positive: a plan opening stringing file:line pointers, label: shorthand and arrow chains together.",
  clear:
    "Clear prose a non-expert can read: full sentences with normal function words. Known negatives: error triage reports, code-review bullets, crisp enumerations, tool-output summaries.",
} as const;

/** Whether a posted message reads as compressed notes; undefined without a judge or on failure. */
export async function askTelegraphicJudge(ctx: ExtensionContext, excerpt: string): Promise<boolean | undefined> {
  try {
    const settings = findScopedSettings(ctx.cwd) ?? (await Settings.loadReadOnly({ cwd: ctx.cwd }));
    if (!judgeConfigured(settings)) return undefined;
    const judge = judgeFor(ctx, settings, "viboard-telegraphic");
    const questions = {
      verdict: {
        type: "choice",
        instructions:
          "Decide whether this message is written as compressed notes packed near a character cap, or as clear prose a non-expert operator can read; judge the writing style, not the technical content.",
        criteria: TELEGRAPHIC_CRITERIA,
      },
    } as const;
    const { answers } = await judge.judge(
      { state: { message: excerpt }, questions },
      { signal: AbortSignal.timeout(TELEGRAPHIC_JUDGE_TIMEOUT_MS) },
    );
    return answers.verdict.choice === "telegraphic" && answers.verdict.confidence >= 0.6;
  } catch {
    return undefined;
  }
}

const PLAN_CANDIDATE_TIMEOUT_MS = 6_000;

/** The bar for moving a conversation: workstreams worth a plan the operator approves first. */
const PLAN_CANDIDATE_CRITERIA = {
  true: "The conversation has become multi-step or design-heavy work that is worth planning and approving before anything is implemented.",
  false: "The conversation is ordinary discussion, a single question, or work small enough to do without a plan.",
} as const;

/** Whether a conversation has outgrown a topic; undefined without a judge or on any failure. */
export async function askPlanCandidate(
  ctx: ExtensionContext,
  title: string,
  transcript: string,
): Promise<boolean | undefined> {
  try {
    const settings = findScopedSettings(ctx.cwd) ?? (await Settings.loadReadOnly({ cwd: ctx.cwd }));
    if (!judgeConfigured(settings)) return undefined;
    const judge = judgeFor(ctx, settings, "viboard-plan-candidate");
    const questions = {
      verdict: {
        type: "noul",
        instructions:
          "Would this conversation be better served by a plan the operator approves before implementation?",
        criteria: PLAN_CANDIDATE_CRITERIA,
      },
    } as const;
    const { answers } = await judge.judge(
      { state: { title, transcript: transcript.slice(0, 8_000) }, questions },
      { signal: AbortSignal.timeout(PLAN_CANDIDATE_TIMEOUT_MS) },
    );
    return answers.verdict.noul >= 0.6;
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
 * Host-private, checked against @oh-my-pi/pi-coding-agent 19.4.1: `Setting.override` writes only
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
  computeSessionContextBreakdownWithSavings?: typeof computeSavingsBreakdownType;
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
      ...(typeof runtime.computeSessionContextBreakdownWithSavings === "function"
        ? { computeSessionContextBreakdownWithSavings: runtime.computeSessionContextBreakdownWithSavings }
        : {}),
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

export interface ContextViewSnapshot {
  breakdown: ContextBreakdown;
  view: ContextViewData;
}

let workerHostWarned = false;

function warnWorkerHostOnce(message: string): void {
  if (workerHostWarned) return;
  workerHostWarned = true;
  logger.warn(`ViBoard: worker tool session unavailable (${message}).`);
}

/**
 * Minimal guarded adapter from a live host session to the tool registry's `ToolSession` contract.
 * Only the required fields plus `taskDepth` and the shared event bus are populated; a missing or
 * drifting host seam returns undefined so worker setup can decline instead of throwing.
 */
export function createWorkerToolSession(
  session: unknown,
  ctx: { hasUI?: boolean } | undefined,
  events?: unknown,
): ToolSession | undefined {
  try {
    if (typeof session !== "object" || session === null) {
      warnWorkerHostOnce("session missing");
      return undefined;
    }
    const manager = Reflect.get(session, "sessionManager");
    if (typeof manager !== "object" || manager === null) {
      warnWorkerHostOnce("sessionManager missing");
      return undefined;
    }
    const getCwd = Reflect.get(manager, "getCwd");
    const getSessionFile = Reflect.get(manager, "getSessionFile");
    if (typeof getCwd !== "function" || typeof getSessionFile !== "function") {
      warnWorkerHostOnce("sessionManager methods missing");
      return undefined;
    }
    const settings = Reflect.get(session, "settings");
    if (settings === undefined || settings === null) {
      warnWorkerHostOnce("settings missing");
      return undefined;
    }
    const cwd = Reflect.apply(getCwd, manager, []);
    if (typeof cwd !== "string") {
      warnWorkerHostOnce("cwd missing");
      return undefined;
    }
    const extras: Partial<ToolSession> = {};
    const readField = (target: unknown, key: string): unknown => {
      try {
        return Reflect.get(target as object, key);
      } catch {
        return undefined;
      }
    };
    const callMethod = (target: unknown, key: string, ...args: unknown[]): unknown => {
      const fn = readField(target, key);
      if (typeof fn !== "function") return undefined;
      try {
        return Reflect.apply(fn, target as object, args);
      } catch {
        return undefined;
      }
    };
    const bindMethod = (target: unknown, key: string): unknown => {
      const fn = readField(target, key);
      if (typeof fn !== "function") return undefined;
      return (...args: unknown[]) => callMethod(target, key, ...args);
    };
    extras.sessionManager = manager as ToolSession["sessionManager"];
    if (typeof readField(manager, "getSessionId") === "function") {
      extras.getSessionId = () => {
        const value = callMethod(manager, "getSessionId");
        return typeof value === "string" ? value : null;
      };
    }
    if (typeof readField(manager, "getArtifactsDir") === "function") {
      extras.getArtifactsDir = () => {
        const value = callMethod(manager, "getArtifactsDir");
        return typeof value === "string" ? value : null;
      };
    }
    const additionalDirectories = callMethod(manager, "getAdditionalDirectories");
    if (Array.isArray(additionalDirectories)) {
      extras.additionalDirectories = additionalDirectories.filter(
        (entry): entry is string => typeof entry === "string",
      );
    }
    const agentRegistry = readField(session, "agentRegistry");
    if (typeof agentRegistry === "object" && agentRegistry !== null) {
      extras.agentRegistry = agentRegistry as ToolSession["agentRegistry"];
    }
    const asyncJobManager = readField(session, "asyncJobManager");
    if (typeof asyncJobManager === "object" && asyncJobManager !== null) {
      extras.asyncJobManager = asyncJobManager as ToolSession["asyncJobManager"];
    }
    if (typeof readField(session, "getAgentId") === "function") {
      extras.getAgentId = () => {
        const value = callMethod(session, "getAgentId");
        return typeof value === "string" ? value : null;
      };
    }
    if (typeof readField(session, "getSessionAgents") === "function") {
      extras.getSessionAgents = () => {
        const value = callMethod(session, "getSessionAgents");
        return Array.isArray(value) ? (value as readonly AgentDefinition[]) : [];
      };
    }
    if (typeof readField(session, "getActiveModel") === "function") {
      extras.getActiveModel = bindMethod(session, "getActiveModel") as ToolSession["getActiveModel"];
    }
    if (typeof readField(session, "getActiveModelString") === "function") {
      extras.getActiveModelString = () => {
        const value = callMethod(session, "getActiveModelString");
        return typeof value === "string" ? value : undefined;
      };
    }
    const thinkingLevel = readField(session, "thinkingLevel");
    if (typeof thinkingLevel === "string") {
      extras.getThinkingLevel = (() =>
        readField(session, "thinkingLevel")) as ToolSession["getThinkingLevel"];
    }
    const serviceTierByFamily = readField(session, "serviceTierByFamily");
    if (typeof serviceTierByFamily === "object" && serviceTierByFamily !== null) {
      extras.getServiceTierByFamily = (() =>
        readField(session, "serviceTierByFamily")) as ToolSession["getServiceTierByFamily"];
    }
    const costGate = readField(session, "costGate");
    if (typeof costGate === "object" && costGate !== null) {
      extras.costGate = costGate as ToolSession["costGate"];
    }
    const backgroundLifecycle = readField(session, "backgroundLifecycle");
    if (backgroundLifecycle === "interactive" || backgroundLifecycle === "externalHost") {
      Object.assign(extras, { backgroundLifecycle });
    }
    const timedPromotion = readField(session, "timedPromotion");
    if (typeof timedPromotion === "boolean") extras.timedPromotion = timedPromotion;
    const enableLsp = readField(session, "enableLsp");
    if (typeof enableLsp === "boolean") extras.enableLsp = enableLsp;
    if (typeof readField(session, "getToolByName") === "function") {
      extras.getToolByName = bindMethod(session, "getToolByName") as ToolSession["getToolByName"];
    }
    if (typeof readField(session, "getRootSessionId") === "function") {
      extras.getRootSessionId = () => {
        const value = callMethod(session, "getRootSessionId");
        return typeof value === "string" ? value : undefined;
      };
    }
    if (typeof readField(session, "emitBeforeSubagentSpawn") === "function") {
      extras.emitBeforeSubagentSpawn = bindMethod(
        session,
        "emitBeforeSubagentSpawn",
      ) as ToolSession["emitBeforeSubagentSpawn"];
    }
    if (typeof readField(session, "effectiveExtensionRoots") === "function") {
      extras.effectiveExtensionRoots = bindMethod(
        session,
        "effectiveExtensionRoots",
      ) as ToolSession["effectiveExtensionRoots"];
    }
    const agentOutputManager = readField(session, "agentOutputManager");
    if (typeof agentOutputManager === "object" && agentOutputManager !== null) {
      extras.agentOutputManager = agentOutputManager as ToolSession["agentOutputManager"];
    }
    const rawLocalProtocol = readField(session, "localProtocolOptions");
    const localProtocol =
      typeof rawLocalProtocol === "function"
        ? callMethod(session, "localProtocolOptions")
        : (rawLocalProtocol ?? readField(ctx, "localProtocolOptions"));
    if (typeof localProtocol === "object" && localProtocol !== null) {
      extras.localProtocolOptions = localProtocol as ToolSession["localProtocolOptions"];
    }
    const toolSession: ToolSession = {
      cwd,
      hasUI: ctx?.hasUI === true,
      getSessionFile: () => {
        try {
          return Reflect.apply(getSessionFile, manager, []) || null;
        } catch {
          return null;
        }
      },
      getSessionSpawns: () => "*",
      settings: settings as ToolSession["settings"],
      taskDepth: 0,
      ...extras,
      ...(events !== undefined
        ? {
            eventBus: events as ToolSession["eventBus"],
            subagentEventBus: events as ToolSession["subagentEventBus"],
          }
        : {}),
    };
    return toolSession;
  } catch (error) {
    warnWorkerHostOnce(error instanceof Error ? error.message : String(error));
    return undefined;
  }
}

/** True when the session exposes every seam the worker tool session adapter and `wait` tool need. */
export function workerHostAvailable(session: unknown, ctx: { hasUI?: boolean } | undefined): boolean {
  try {
    if (typeof session !== "object" || session === null) return false;
    if (typeof ctx !== "object" || ctx === null) return false;
    const manager = Reflect.get(session, "sessionManager");
    if (typeof manager !== "object" || manager === null) return false;
    if (typeof Reflect.get(manager, "getCwd") !== "function") return false;
    if (typeof Reflect.get(manager, "getSessionFile") !== "function") return false;
    const settings = Reflect.get(session, "settings");
    if (settings === undefined || settings === null) return false;
    if (typeof ctx.hasUI !== "boolean") return false;
    const getToolByName = Reflect.get(session, "getToolByName");
    if (typeof getToolByName !== "function") return false;
    const waitTool = Reflect.apply(getToolByName, session, ["wait"]);
    return waitTool !== undefined && waitTool !== null && waitTool !== false;
  } catch {
    return false;
  }
}

function workerErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message !== "") return error.message;
  if (typeof error === "string" && error !== "") return error;
  return fallback;
}

/**
 * Real `WorkerHost` over the local main session: spawns keep-alive subagents as async jobs, steers
 * live sessions, and surfaces job lifecycle changes. Returns undefined when the local host session
 * or its tool seams are unavailable, so the extension can decline worker tooling cleanly.
 *
 * shortcut: `definitions()` is synchronous (the `WorkerHost` contract), so it returns the latest
 * background discovery cache and triggers a refresh at construction, on spawn, and when empty.
 */
export function createWorkerHost(pi: ExtensionAPI, ctx: ExtensionContext): WorkerHost | undefined {
  const session = localMainSession(ctx.agent.id);
  if (session === undefined || !workerHostAvailable(session, ctx)) return undefined;
  const toolSession = createWorkerToolSession(session, ctx, pi.events);
  if (toolSession === undefined) return undefined;

  const agentById = new Map<string, AgentDefinition>();
  const jobIdById = new Map<string, string>();
  const managerById = new Map<string, AsyncJobManagerApi>();
  const turnById = new Map<string, number>();
  const tracked = new Map<string, WorkerEvent["state"]>();
  const workerIdByJobId = new Map<string, string>();
  const usageBaselineByJobId = new Map<string, { tokens: number; cost: number }>();
  const retainedArtifactCleanups = new Map<string, () => Promise<void>>();
  const listeners = new Set<(event: WorkerEvent) => void>();
  let managerUnsubscribe: (() => void) | undefined;
  let definitionsCache: WorkerDefinition[] = [];
  let refreshingDefinitions = false;

  let ownerId: string;
  try {
    ownerId = session.getAgentId?.() ?? MAIN_AGENT_ID;
  } catch {
    ownerId = MAIN_AGENT_ID;
  }

  const manager = (): AsyncJobManagerApi | undefined => {
    try {
      const fromSession = session.asyncJobManager;
      if (fromSession !== undefined) return fromSession;
    } catch {
      // fall through to the process-global manager
    }
    return AsyncJobManager.instance();
  };

  const discoverDefinitions = async (): Promise<AgentDefinition[]> => {
    const discovered = (await discoverAgents(session.sessionManager.getCwd())).agents;
    let sessionAgents: readonly AgentDefinition[] = [];
    try {
      sessionAgents = session.getSessionAgents?.() ?? [];
    } catch {
      sessionAgents = [];
    }
    const byName = new Map<string, AgentDefinition>();
    for (const def of [...discovered, ...sessionAgents]) {
      if (!byName.has(def.name)) byName.set(def.name, def);
    }
    return [...byName.values()];
  };

  const refreshDefinitions = (): void => {
    if (refreshingDefinitions) return;
    refreshingDefinitions = true;
    void discoverDefinitions()
      .then(agents => {
        definitionsCache = agents.map(agent => ({
          name: agent.name,
          description: agent.description,
        }));
      })
      .catch(() => {
        // keep the previous cache; spawn surfaces discovery failures with context
      })
      .finally(() => {
        refreshingDefinitions = false;
      });
  };
  refreshDefinitions();

  const readWorkerUsage = (workerId: string): { tokens: number; cost: number } | undefined => {
    try {
      const usage = AgentRegistry.global().get(workerId)?.session?.sessionManager.getUsageStatistics();
      if (usage === undefined || usage === null || typeof usage !== "object") return undefined;
      const rawCost = Reflect.get(usage, "cost");
      const cost = typeof rawCost === "number" && Number.isFinite(rawCost) && rawCost >= 0 ? rawCost : 0;
      return { tokens: billableTokens(usage), cost };
    } catch {
      return undefined;
    }
  };

  // Session usage is cumulative across a worker's turns; report each job's delta from its registration baseline.
  const jobUsage = (jobId: string): { tokens: number; cost: number } | undefined => {
    const workerId = workerIdByJobId.get(jobId);
    if (workerId === undefined) return undefined;
    const current = readWorkerUsage(workerId);
    if (current === undefined) return undefined;
    const baseline = usageBaselineByJobId.get(jobId) ?? { tokens: 0, cost: 0 };
    return {
      tokens: Math.max(0, current.tokens - baseline.tokens),
      cost: Math.max(0, current.cost - baseline.cost),
    };
  };

  const retainedCleanup = (workerId: string, cleanup: () => Promise<void>): (() => Promise<void>) => {
    let pending: Promise<void> | undefined;
    return () => {
      retainedArtifactCleanups.delete(workerId);
      pending ??= Promise.resolve()
        .then(cleanup)
        .catch(error => {
          logger.warn(
            `ViBoard: worker ${workerId} artifact cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        });
      return pending;
    };
  };

  const emitJobChanges = (): void => {
    for (const [jobId, lastState] of [...tracked]) {
      const workerId = workerIdByJobId.get(jobId);
      const active = (workerId === undefined ? undefined : managerById.get(workerId)) ?? manager();
      if (active === undefined) continue;
      const job = active.getJob(jobId);
      if (job === undefined) {
        const usage = jobUsage(jobId);
        const evicted = active.getEvictedJob(jobId);
        tracked.delete(jobId);
        workerIdByJobId.delete(jobId);
        usageBaselineByJobId.delete(jobId);
        if (lastState !== "running") continue;
        const recorded = evicted?.status;
        const state: WorkerEvent["state"] =
          recorded === "completed" || recorded === "failed" || recorded === "cancelled"
            ? recorded
            : "failed";
        for (const listener of [...listeners]) {
          listener({ jobId, state, ...(usage === undefined ? {} : { usage }) });
        }
        continue;
      }
      if (job.status === lastState) continue;
      tracked.set(jobId, job.status);
      const usage = jobUsage(jobId);
      for (const listener of [...listeners]) {
        listener({ jobId, state: job.status, ...(usage === undefined ? {} : { usage }) });
      }
      if (job.status !== "running") {
        workerIdByJobId.delete(jobId);
        usageBaselineByJobId.delete(jobId);
      }
    }
  };

  const registerJob = (
    active: AsyncJobManagerApi,
    workerId: string,
    def: AgentDefinition,
    label: string,
    jobId: string,
    run: (signal: AbortSignal) => Promise<string>,
  ): string => {
    const id = active.register(
      "task",
      label,
      async ({ signal }) => {
        const output = await run(signal);
        return output;
      },
      { id: jobId, agentId: workerId, ownerId },
    );
    agentById.set(workerId, def);
    jobIdById.set(workerId, id);
    managerById.set(workerId, active);
    workerIdByJobId.set(id, workerId);
    usageBaselineByJobId.set(id, readWorkerUsage(workerId) ?? { tokens: 0, cost: 0 });
    tracked.set(id, "running");
    return id;
  };

  return {
    async spawn({ agent, task, name, toolCallId }) {
      try {
        const definitions = await discoverDefinitions();
        const def = getAgent(definitions, agent);
        if (def === undefined) {
          const available = definitions.map(entry => entry.name).join(", ");
          return {
            ok: false,
            error: `Unknown worker agent "${agent}". Available: ${available}`,
          };
        }
        const id = await reserveStructuredSubagentId(
          toolSession,
          name === undefined ? undefined : { label: name },
        );
        const active = manager();
        if (active === undefined) return { ok: false, error: "Async job manager unavailable" };
        const identity = { id, ...(name === undefined ? {} : { label: name }) };
        let registeredJobId: string | undefined;
        const jobId = registerJob(
          active,
          id,
          def,
          `worker ${agent} ${id}: ${task.slice(0, 60)}`,
          `${id}-t1`,
          async signal => {
            const outcome = await runStructuredSubagent({
              session: toolSession,
              invocationKind: "task",
              assignment: task,
              agent: def.name,
              detached: true,
              keepAlive: true,
              retainArtifacts: true,
              ...(toolCallId === undefined || toolCallId === "" ? {} : { parentToolCallId: toolCallId }),
              signal,
              identity,
              onArtifactsRetained: cleanup => {
                const release = retainedCleanup(id, cleanup);
                retainedArtifactCleanups.set(id, release);
                const job = registeredJobId === undefined ? undefined : active.getJob(registeredJobId);
                if (job !== undefined) job.retainedArtifactsCleanup = release;
                else void release();
              },
            });
            const single = outcome.result;
            if (single.error) throw new Error(single.error);
            return single.output;
          },
        );
        registeredJobId = jobId;
        turnById.set(id, 1);
        refreshDefinitions();
        return { ok: true, id, jobId };
      } catch (error) {
        return { ok: false, error: workerErrorMessage(error, "Worker spawn failed") };
      }
    },

    async steer(id, message) {
      try {
        const live = AgentRegistry.global().get(id)?.session;
        if (live === undefined || live === null) {
          return { ok: false, error: `Worker is not live: ${id}` };
        }
        await live.steer(message, undefined, { attribution: "agent" });
        return { ok: true };
      } catch (error) {
        return { ok: false, error: workerErrorMessage(error, "Steer failed") };
      }
    },

    async followUpTurn(id, message, toolCallId) {
      try {
        let def = agentById.get(id);
        if (def === undefined) {
          const agentName = AgentRegistry.global().get(id)?.history?.agent;
          if (agentName !== undefined) {
            def = getAgent(await discoverDefinitions(), agentName);
          }
        }
        if (def === undefined) {
          return { ok: false, error: `Unknown worker agent for "${id}"` };
        }
        const definition = def;
        const active = managerById.get(id) ?? manager();
        if (active === undefined) return { ok: false, error: "Async job manager unavailable" };
        const turn = (turnById.get(id) ?? 0) + 1;
        turnById.set(id, turn);
        const jobId = registerJob(
          active,
          id,
          definition,
          `worker ${definition.name} ${id}: follow-up ${turn}`,
          `${id}-t${turn}`,
          async signal => {
            const single = await runSubagentFollowUpTurn({
              id,
              agent: definition,
              message,
              signal,
              eventBus: pi.events,
              subagentEventBus: pi.events,
              artifactsDir: session.sessionManager.getArtifactsDir?.() ?? undefined,
              ...(toolCallId === undefined || toolCallId === "" ? {} : { parentToolCallId: toolCallId }),
            });
            if (single.error) throw new Error(single.error);
            return single.output;
          },
        );
        return { ok: true, jobId };
      } catch (error) {
        return { ok: false, error: workerErrorMessage(error, "Follow-up turn failed") };
      }
    },

    async ensureLive(id) {
      try {
        await AgentLifecycleManager.global().ensureLive(id);
        return true;
      } catch {
        return false;
      }
    },

    async kill(id) {
      const jobId = jobIdById.get(id);
      if (jobId !== undefined) {
        try {
          (managerById.get(id) ?? manager())?.cancel(jobId, { ownerId });
        } catch {
          // cancellation is best effort; release below still tears the session down
        }
      }
      const cleanup = retainedArtifactCleanups.get(id);
      if (cleanup !== undefined) {
        retainedArtifactCleanups.delete(id);
        await cleanup();
      }
      jobIdById.delete(id);
      managerById.delete(id);
      turnById.delete(id);
      if (jobId !== undefined) {
        workerIdByJobId.delete(jobId);
        usageBaselineByJobId.delete(jobId);
      }
      try {
        const released = await AgentLifecycleManager.global().release(id, undefined, {
          tombstone: true,
        });
        if (!released) return { ok: false, error: `Worker release failed: ${id}` };
        return { ok: true };
      } catch (error) {
        return { ok: false, error: workerErrorMessage(error, `Worker release failed: ${id}`) };
      }
    },

    definitions() {
      if (definitionsCache.length === 0) refreshDefinitions();
      return definitionsCache;
    },

    persisted() {
      try {
        return AgentRegistry.global()
          .list()
          .filter(
            ref =>
              ref.kind === "sub" && (ref.status === "parked" || ref.status === "aborted"),
          )
          .map(ref => ({
            id: ref.id,
            agent: ref.history?.agent ?? "task",
            ...(ref.displayName === "" ? {} : { name: ref.displayName }),
          }));
      } catch {
        return [];
      }
    },

    isDeliveryPending(jobId) {
      try {
        return manager()?.isDeliveryPending(jobId) ?? false;
      } catch {
        return false;
      }
    },

    pendingDeliveryJobIds() {
      try {
        return manager()?.getDeliveryState({ ownerId }).pendingJobIds ?? [];
      } catch {
        return [];
      }
    },

    subscribe(listener) {
      listeners.add(listener);
      if (managerUnsubscribe === undefined) {
        const active = manager();
        if (active !== undefined) managerUnsubscribe = active.onJobsChanged(emitJobChanges);
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && managerUnsubscribe !== undefined) {
          managerUnsubscribe();
          managerUnsubscribe = undefined;
        }
      };
    },

    warn(message) {
      logger.warn(`ViBoard: ${message}`);
    },
  };
}

/**
 * The main session when it is homed on this thread; undefined otherwise. A registry handle is not
 * an extension contract, so callers use this for read-only host data and fall back when absent.
 */
export function localMainSession(agentId: string = MAIN_AGENT_ID): AgentSession | undefined {
  const handle = AgentRegistry.global().get(agentId)?.session;
  return handle && isLocalAgentSession(handle) ? handle : undefined;
}

/** Feature-detected slice of the local AgentSession used by built-in argument proxies and hooks. */
export interface BuiltinHostSession {
  getToolByName?(name: string): unknown;
  setToolBuiltIn?(name: string, builtIn: boolean): void;
  proposeHeadRefresh?(commitIf?: () => boolean): Promise<void>;
}

/**
 * shortcut: local AgentSession through AgentRegistry for the built-in alias proxies; every method is
 * feature-detected by callers, so an older host degrades to ViBoard-only normalization.
 */
export function localBuiltinHost(agentId: string): BuiltinHostSession | undefined {
  const session = localMainSession(agentId);
  if (session === undefined) return undefined;
  const host: BuiltinHostSession = {};
  if (typeof session.getToolByName === "function") {
    host.getToolByName = name => session.getToolByName(name);
  }
  if (typeof session.setToolBuiltIn === "function") {
    host.setToolBuiltIn = (name, builtIn) => session.setToolBuiltIn(name, builtIn);
  }
  if (typeof session.proposeHeadRefresh === "function") {
    host.proposeHeadRefresh = commitIf => session.proposeHeadRefresh(commitIf);
  }
  return host;
}

/** One captured view of the main agent's message queues, for object-identity handoff ownership. */
export interface MainFollowUpSnapshot {
  readonly followUp: readonly unknown[];
  readonly delivering: readonly unknown[];
  readonly steering: readonly unknown[];
  readonly liveSteered: readonly unknown[];
  readonly messageCount: number;
  /** False when two fresh `peekFollowUpQueue()` reads returned different arrays (a claim is active). */
  readonly unclaimed?: boolean;
}

export type MainFollowUpPromoteResult = "promoted" | "absent" | "unsafe";

/**
 * Guarded overlay on the local main `AgentSession`'s follow-up queue. Ownership is by object
 * identity, never text: snapshots copy the live queues, `claim` accepts only an exact
 * prefix-plus-one follow-up addition, and `promote` moves one claimed object to steering only
 * while no follow-up delivery or preparation claim is active.
 */
export interface MainFollowUpBridge {
  available(): boolean;
  snapshot(): MainFollowUpSnapshot | undefined;
  claim(before: MainFollowUpSnapshot, after: MainFollowUpSnapshot): object | undefined;
  canPromote(): boolean;
  promote(handle: object): MainFollowUpPromoteResult;
}

interface MainFollowUpAgent {
  peekFollowUpQueue(): readonly unknown[];
  peekDeliveringMessages(queue: "followUp"): readonly unknown[];
  peekSteeringQueue(): readonly unknown[];
  peekLiveSteeredMessages(): readonly unknown[];
  moveFollowUpsToSteering(followUp: readonly unknown[], promoted: readonly unknown[]): void;
  state?: unknown;
}

function asHostRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
}

function sameHostObjects(left: readonly unknown[], right: readonly unknown[]): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) if (left[index] !== right[index]) return false;
  return true;
}

/**
 * Build the follow-up bridge over an injected session (tests pass a fake; production passes the
 * local main `AgentSession`). Every seam is feature-detected and guarded: a missing or throwing
 * host surface reads as unavailable, never as a throw.
 *
 * shortcut: public `AgentSession.agent` queue peeks and `moveFollowUpsToSteering` through the local
 * handle; upgrade when the extension API exposes follow-up ownership directly.
 */
export function mainFollowUpBridge(session: unknown): MainFollowUpBridge {
  const agentOf = (): MainFollowUpAgent | undefined => {
    const record = asHostRecord(session);
    if (record === undefined) return undefined;
    const agent = asHostRecord(record.agent);
    return agent as unknown as MainFollowUpAgent | undefined;
  };
  const available = (): boolean => {
    try {
      const record = asHostRecord(session);
      if (record === undefined || typeof record.sendUserMessage !== "function") return false;
      const agent = asHostRecord(record.agent);
      if (agent === undefined) return false;
      return (
        typeof agent.peekFollowUpQueue === "function" &&
        typeof agent.peekDeliveringMessages === "function" &&
        typeof agent.peekSteeringQueue === "function" &&
        typeof agent.peekLiveSteeredMessages === "function" &&
        typeof agent.moveFollowUpsToSteering === "function"
      );
    } catch {
      return false;
    }
  };
  const snapshot = (): MainFollowUpSnapshot | undefined => {
    try {
      if (!available()) return undefined;
      const agent = agentOf();
      if (agent === undefined) return undefined;
      const followUp = Array.from(agent.peekFollowUpQueue());
      const delivering = Array.from(agent.peekDeliveringMessages("followUp"));
      const steering = Array.from(agent.peekSteeringQueue());
      const liveSteered = Array.from(agent.peekLiveSteeredMessages());
      const state = asHostRecord(agent.state);
      const messages = state === undefined ? undefined : state.messages;
      if (!Array.isArray(messages)) return undefined;
      // Separate from the copies: the host returns its live queue array while unclaimed and a
      // fresh copy while a claim is active, so two fresh reads agree only when no claim is live.
      const unclaimed = agent.peekFollowUpQueue() === agent.peekFollowUpQueue();
      return { followUp, delivering, steering, liveSteered, messageCount: messages.length, unclaimed };
    } catch {
      return undefined;
    }
  };
  const claim = (before: MainFollowUpSnapshot, after: MainFollowUpSnapshot): object | undefined => {
    try {
      if (before.unclaimed === false || after.unclaimed === false) return undefined;
      if (before.delivering.length !== 0 || after.delivering.length !== 0) return undefined;
      if (before.messageCount !== after.messageCount) return undefined;
      if (!sameHostObjects(before.steering, after.steering)) return undefined;
      if (!sameHostObjects(before.liveSteered, after.liveSteered)) return undefined;
      if (after.followUp.length !== before.followUp.length + 1) return undefined;
      for (let index = 0; index < before.followUp.length; index += 1) {
        if (after.followUp[index] !== before.followUp[index]) return undefined;
      }
      const handle = after.followUp[before.followUp.length];
      if (typeof handle !== "object" || handle === null) return undefined;
      if (before.followUp.includes(handle)) return undefined;
      return handle;
    } catch {
      return undefined;
    }
  };
  const canPromote = (): boolean => {
    try {
      if (!available()) return false;
      const agent = agentOf();
      if (agent === undefined) return false;
      const delivering = agent.peekDeliveringMessages("followUp");
      if (!Array.isArray(delivering) || delivering.length !== 0) return false;
      const first = agent.peekFollowUpQueue();
      const second = agent.peekFollowUpQueue();
      return Array.isArray(first) && first === second;
    } catch {
      return false;
    }
  };
  const promote = (handle: object): MainFollowUpPromoteResult => {
    try {
      if (typeof handle !== "object" || handle === null) return "unsafe";
      if (!canPromote()) return "unsafe";
      const agent = agentOf();
      if (agent === undefined) return "unsafe";
      const queue = Array.from(agent.peekFollowUpQueue());
      let matches = 0;
      for (const item of queue) if (item === handle) matches += 1;
      if (matches === 0) return "absent";
      if (matches > 1) return "unsafe";
      const remaining = queue.filter(item => item !== handle);
      agent.moveFollowUpsToSteering(remaining, [handle]);
      return "promoted";
    } catch {
      return "unsafe";
    }
  };
  return { available, snapshot, claim, canPromote, promote };
}

/** The guarded follow-up bridge over the local main session, or undefined outside it. */
export function localMainFollowUpBridge(agentId: string = MAIN_AGENT_ID): MainFollowUpBridge | undefined {
  try {
    const session = localMainSession(agentId);
    return session === undefined ? undefined : mainFollowUpBridge(session);
  } catch {
    return undefined;
  }
}

/**
 * The live `/context` snapshot for one agent: the same guarded modules and local-handle check as the
 * compaction map, plus the per-entry view the `viboard_context` tool names anchors from. Undefined on a
 * failed load, a missing or non-local handle, an unknown window, or any throw.
 *
 * shortcut: reading it tokenizes the whole history; the `viboard_context` tool calls it only on `status`
 * and `elide`, never per request — upgrade when the host exposes a cheap incremental view.
 */
export async function readContextView(
  agentId: string,
  load: () => Promise<ContextViewModules | undefined> = loadContextView,
): Promise<ContextViewSnapshot | undefined> {
  try {
    const modules = await load();
    if (!modules) return undefined;
    const session = localMainSession(agentId);
    if (!session) return undefined;
    const breakdown = modules.computeSessionContextBreakdown(session);
    if (!(breakdown.contextWindow > 0) || !Number.isFinite(breakdown.contextWindow)) return undefined;
    return { breakdown, view: modules.buildSessionContextView(session, breakdown) };
  } catch {
    return undefined;
  }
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
  const snapshot = await readContextView(agentId, load);
  if (snapshot === undefined) return undefined;
  return compactMapFromView(snapshot.view.breakdown, snapshot.view.categories);
}

/** Savings planning can resolve native fonts; the detail overlay falls back to the plain breakdown. */
const CONTEXT_DETAIL_TIMEOUT_MS = 1_500;

function contextWindowValid(breakdown: ContextBreakdown | undefined): breakdown is ContextBreakdown {
  return breakdown !== undefined && breakdown.contextWindow > 0 && Number.isFinite(breakdown.contextWindow);
}

/**
 * The full `/context` snapshot for the detail overlay: the savings-capable breakdown raced against a
 * bounded timeout, then the plain breakdown fallback, plus the entry view. Undefined on a failed
 * load, a missing or non-local handle, an unknown window, or any throw.
 *
 * shortcut: `computeSessionContextBreakdownWithSavings` plans snapcompact inline images and can
 * stall on native font work; the race caps it and the caller shows the plain breakdown instead.
 */
export async function readContextDetail(
  agentId: string,
  load: () => Promise<ContextViewModules | undefined> = loadContextView,
  timeoutMs = CONTEXT_DETAIL_TIMEOUT_MS,
): Promise<ContextViewSnapshot | undefined> {
  try {
    const modules = await load();
    if (!modules) return undefined;
    const session = localMainSession(agentId);
    if (!session) return undefined;
    let breakdown: ContextBreakdown | undefined;
    const withSavings = modules.computeSessionContextBreakdownWithSavings;
    if (typeof withSavings === "function") {
      const budget = Number.isFinite(timeoutMs) && timeoutMs >= 0 ? timeoutMs : CONTEXT_DETAIL_TIMEOUT_MS;
      const { promise: timeout, resolve: resolveTimeout } = Promise.withResolvers<undefined>();
      const timer = setTimeout(() => resolveTimeout(undefined), budget);
      timer.unref?.();
      try {
        const pending = Promise.resolve()
          .then(() => withSavings(session))
          .catch(() => undefined);
        const result = await Promise.race([pending, timeout]);
        if (contextWindowValid(result)) breakdown = result;
      } catch {
        breakdown = undefined;
      } finally {
        clearTimeout(timer);
      }
    }
    if (!contextWindowValid(breakdown)) {
      const plain = modules.computeSessionContextBreakdown(session);
      if (!contextWindowValid(plain)) return undefined;
      breakdown = plain;
    }
    return { breakdown, view: modules.buildSessionContextView(session, breakdown) };
  } catch {
    return undefined;
  }
}

/** The per-agent meter fields the Input strip, Stream total, and Context detail read. */
export interface HostPendingCompaction {
  method: string;
  reason?: string;
  targetTokens?: number;
}

export interface HostMeterExtras {
  compactionCount: number;
  pendingCompaction?: HostPendingCompaction;
  speculationState: "idle" | "running" | "armed";
}

type BranchSource = readonly unknown[] | (() => readonly unknown[] | undefined) | undefined;

function compactionEntriesOf(branch: BranchSource): readonly unknown[] | undefined {
  try {
    const entries = typeof branch === "function" ? branch() : branch;
    return Array.isArray(entries) ? entries : undefined;
  } catch {
    return undefined;
  }
}

function mapPendingColdCompaction(value: unknown): HostPendingCompaction | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const method = Reflect.get(value, "method");
  if (typeof method !== "string" || method === "") return undefined;
  const reason = Reflect.get(value, "reason");
  const targetTokens = Reflect.get(value, "targetTokens");
  return {
    method,
    ...(typeof reason === "string" && reason !== "" ? { reason } : {}),
    ...(typeof targetTokens === "number" && Number.isFinite(targetTokens) ? { targetTokens } : {}),
  };
}

/**
 * Read a session handle's meter extras: branch compaction count (host count first, then the branch
 * entries fallback), live speculation state, and any pending cold-resume/model-switch compaction.
 * Every surface is feature-detected and guarded independently, so a missing or throwing one clears
 * only its own field and an older host or a worker handle yields neutral values.
 *
 * shortcut: `compactionSpeculation`, `getPendingColdCompaction`, and `sessionManager.getCompactionCount`
 * are registry-handle members, not extension contracts; upgrade when the host exposes them on ctx.
 */
export function readAgentMeter(handle: unknown, fallbackBranch?: BranchSource): HostMeterExtras {
  let compactionCount = 0;
  let speculationState: HostMeterExtras["speculationState"] = "idle";
  let pendingCompaction: HostPendingCompaction | undefined;

  let readCount: (() => unknown) | undefined;
  try {
    if (typeof handle === "object" && handle !== null) {
      const direct = Reflect.get(handle, "getCompactionCount");
      if (typeof direct === "function") {
        readCount = () => Reflect.apply(direct, handle, []);
      } else {
        const manager = Reflect.get(handle, "sessionManager");
        const fromManager =
          typeof manager === "object" && manager !== null ? Reflect.get(manager, "getCompactionCount") : undefined;
        if (typeof fromManager === "function") readCount = () => Reflect.apply(fromManager, manager, []);
      }
    }
  } catch {
    readCount = undefined;
  }
  if (readCount !== undefined) {
    try {
      const value = readCount();
      if (typeof value === "number" && Number.isFinite(value) && value >= 0) compactionCount = Math.floor(value);
    } catch {
      compactionCount = 0;
    }
  } else {
    const entries = compactionEntriesOf(fallbackBranch);
    if (entries !== undefined) {
      for (const entry of entries) {
        if (typeof entry === "object" && entry !== null && Reflect.get(entry, "type") === "compaction") {
          compactionCount += 1;
        }
      }
    }
  }

  try {
    if (typeof handle === "object" && handle !== null) {
      const state = Reflect.get(handle, "compactionSpeculation");
      if (state === "idle" || state === "running" || state === "armed") speculationState = state;
    }
  } catch {
    speculationState = "idle";
  }

  try {
    if (typeof handle === "object" && handle !== null) {
      const read = Reflect.get(handle, "getPendingColdCompaction");
      if (typeof read === "function") pendingCompaction = mapPendingColdCompaction(Reflect.apply(read, handle, []));
    }
  } catch {
    pendingCompaction = undefined;
  }

  return {
    compactionCount,
    speculationState,
    ...(pendingCompaction === undefined ? {} : { pendingCompaction }),
  };
}

/**
 * Cancel a handle's queued cold-resume/model-switch compaction; undefined when the handle exposes
 * no cancel method. Method throws propagate to the caller's once-logged guard.
 *
 * shortcut: `cancelPendingColdCompaction` is a local AgentSession method, absent on worker mirrors.
 */
export function cancelPendingColdCompaction(handle: unknown): boolean | undefined {
  if (typeof handle !== "object" || handle === null) return undefined;
  let cancel: unknown;
  try {
    cancel = Reflect.get(handle, "cancelPendingColdCompaction");
  } catch {
    return undefined;
  }
  if (typeof cancel !== "function") return undefined;
  return Reflect.apply(cancel, handle, []) === true;
}

/**
 * The session branch as the host exposes it, or undefined when the getter throws or is absent.
 *
 * shortcut: `ExtensionContext.sessionManager.getBranch` is the host's own branch reader; guard it
 * so replay, ledger, and meter scans degrade to "no branch" instead of breaking a hook.
 */
export function getBranchView(ctx: ExtensionContext): readonly unknown[] | undefined {
  try {
    const branch = ctx.sessionManager?.getBranch?.();
    return Array.isArray(branch) ? branch : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Read the canonical todo list for a session: the live tracker on the local main AgentSession when
 * available, else the newest canonical snapshot on the session branch.
 *
 * shortcut: getTodoPhases is a registry-handle method, not an extension contract; it is
 * feature-detected and falls back to the branch scan. Upgrade when ExtensionContext exposes todos.
 */
export function readTodoPhases(ctx: ExtensionContext): TodoPhase[] {
  try {
    const session = localMainSession(ctx.agent.id);
    if (session !== undefined) {
      const read = Reflect.get(session, "getTodoPhases");
      if (typeof read === "function") {
        const phases: unknown = Reflect.apply(read, session, []);
        return normalizeTodoPhases(phases);
      }
    }
  } catch (error) {
    logger.warn(`ViBoard: could not read the live todo list (${error instanceof Error ? error.message : String(error)}).`);
  }
  try {
    return scanTodoPhases(ctx.sessionManager.getBranch());
  } catch (error) {
    logger.warn(
      `ViBoard: could not scan the session branch for todos (${error instanceof Error ? error.message : String(error)}).`,
    );
    return [];
  }
}

export type TodoCommitResult = { ok: true } | { ok: false; error: string };

/**
 * Commit a todo list through the host's own seam: the live AgentSession's `commitTodoPhases`
 * (updates the tracker + appends the canonical `user_todo_edit`), else a raw
 * `pi.appendEntry("user_todo_edit", { phases })` for branch truth. The caller validates phases and
 * appends the `todo-actor` annotation after a successful call.
 *
 * shortcut: commitTodoPhases is a local AgentSession method; the fallback entry keeps the branch
 * authoritative on hosts without it (the tracker cache syncs on the next branch reload).
 */
export function commitTodoPhases(
  ctx: ExtensionContext,
  phases: readonly TodoPhase[],
  appendEntry?: (customType: string, data: unknown) => void,
  warn?: (message: string) => void,
): TodoCommitResult {
  const copy = cloneTodoPhases(phases);
  try {
    const session = localMainSession(ctx.agent.id);
    if (session !== undefined) {
      const commit = Reflect.get(session, "commitTodoPhases");
      if (typeof commit === "function") {
        Reflect.apply(commit, session, [copy]);
        return { ok: true };
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (warn !== undefined) warn(`ViBoard: live todo commit failed, using the branch fallback (${message}).`);
    else logger.warn(`ViBoard: live todo commit failed (${message}).`);
  }
  if (appendEntry !== undefined) {
    try {
      appendEntry("user_todo_edit", { phases: copy });
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: `ViBoard: could not save the todo list (${error instanceof Error ? error.message : String(error)}).`,
      };
    }
  }
  return { ok: false, error: "ViBoard: this host cannot save the todo list." };
}

