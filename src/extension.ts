import { AsyncLocalStorage } from "node:async_hooks";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { type ExtensionAPI, type ExtensionContext, type ExtensionTheme, onThemeChange } from "@oh-my-pi/pi-coding-agent";
import type { AutocompleteProvider } from "@oh-my-pi/pi-coding-agent/autocomplete/autocomplete";
import { BUILTIN_SLASH_COMMAND_RESERVED_NAMES } from "@oh-my-pi/pi-coding-agent/slash-commands/builtin-registry";
import { parseLoopArgs } from "@oh-my-pi/pi-coding-agent/modes/loop-limit";
import { AgentRegistry, MAIN_AGENT_ID } from "@oh-my-pi/pi-coding-agent/registry/agent-registry";
import { isAgentViewSession } from "@oh-my-pi/pi-coding-agent/session/agent-session-handle";
import { getSessionCompactionBoundaries } from "@oh-my-pi/pi-coding-agent/session/context-usage-runtime";
import { getRunningSubagentBadgeAgentIds } from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/running-subagent-badge";
import {
  TASK_SUBAGENT_LIFECYCLE_CHANNEL,
  type SubagentLifecyclePayload,
} from "@oh-my-pi/pi-coding-agent/task/session-observer-registry";
import {
  TurnUsageTally,
  turnElapsedMs,
} from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/usage-row";
import {
  formatShakeSummary,
  type CompactMode,
  type ShakeMode,
  type ShakeResult,
} from "@oh-my-pi/pi-coding-agent/session/compaction";
import { localHandoff } from "@oh-my-pi/pi-coding-agent/session/compaction/local-handoff";
import { spillUrl } from "@oh-my-pi/pi-utils";
import { currentTheme } from "@oh-my-pi/pi-tui/theme/runtime";
import type { ShimmerMode } from "@oh-my-pi/pi-tui/text/shimmer";
import { signal } from "@oh-my-pi/pi-tui";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { cfgDisplayShimmer, cfgTuiMotion } from "@oh-my-pi/pi-coding-agent/modes/settings";
import { normalizePlanTitle, planFileUrlForSlug } from "@oh-my-pi/pi-coding-agent/plan-mode/approved-plan";
import { readPlanFile } from "@oh-my-pi/pi-coding-agent/plan-mode/plan-files";
import {
  resolveLocalRoot,
  resolveLocalUrlToPath,
} from "@oh-my-pi/pi-coding-agent/internal-urls/local-protocol";
import { invalidate, readFile } from "@oh-my-pi/pi-coding-agent/capability/fs";
import {
  askAwaitJudge,
  askPlanCandidate,
  askPlanSplit,
  askTelegraphicJudge,
  askWorkerLabel,
  borrowMouseCaptureFor,
  cancelPendingColdCompaction,
  commitTodoPhases as commitTodoSeam,
  createWorkerHost,
  getBranchView,
  copyTextToClipboard,
  localBuiltinHost,
  localMainFollowUpBridge,
  localMainSession,
  readAgentMeter,
  readAgentNames,
  readCompactionMap,
  readContextDetail as readContextDetailSnapshot,
  readContextView,
  readTodoPhases as readTodoSeam,
  workerHostAvailable,
  type BuiltinHostSession,
  type ClipboardCopyResult,
  type ContextViewSnapshot,
  type HostMeterExtras,
  type HostPendingCompaction,
  type JudgeVote,
  type MainFollowUpBridge,
} from "./host";
import { TelegraphicGuard, detectTelegraphic, telegraphicExcerpt, telegraphicNote } from "./telegraphic";

import { rewriteToolResult } from "./tool-results";
import { BUILTIN_PROXY_TOOL_NAMES, installBuiltinProxies } from "./builtin-proxy";
import {
  VIBOARD_ARG_SPECS,
  aliasArgs,
  coerceNumericStrings,
  declaredToolKeys,
  editModeLabel,
  isArgsRecord,
  normalizeBuiltinArgs,
  normalizeViboardArgs,
  stripDerivedEditKeys,
} from "./tool-args";
import { WorkerRuntime, type WorkerHost, type WorkerState } from "./worker-runtime";
import {
  PLAN_GATE_BIND,
  PLAN_GATE_BLOCK,
  PLAN_GATE_CHANNEL,
  PLAN_GATE_GLOBAL_KEY,
  PLAN_GATE_QUERY,
  PLAN_OFFER_TEXT,
  formatDecisionReply,
  SPLIT_INPUT_MAX,
  formatPlanPrompt,
  formatPromoteReply,
  formatQueryRefineReply,
  formatSplitResult,
  isPlanGateSnapshot,
  isPlanOfferForm,
  matchPlanAdjacency,
  matchPlanMarker,
  matchTaskMarker,
  matchThreadMarker,
  normalizePlanQuery,
  parsePlanParts,
  pathInsideLocalRoot,
  planAsksQuestion,
  planChoiceHtml,
  planGate,
  planGateMessageWrite,
  planGateRefusal,
  planGateToolKind,
  planGateWrites,
  planOfferCandidate,
  planOfferChoice,
  planOfferHtml,
  planOfferTranscript,
  planQuestionFormHtml,
  planSlug,
  planSplitPrompt,
  planStageNote,
  planSubject,
  planSubagentPrompt,
  type PlanGatePlan,
  type PlanGateSnapshot,
  type PlanGateWrite,
  type PlanPart,
} from "./plan";

/** Plan stage rides every thread result, so a stale drafting or review assumption is visible. */
function withPlanStage(thread: Thread | undefined, text: string): string {
  const note = planStageNote(thread);
  return note === undefined ? text : `${text} ${note}`;
}

function toolCallSummary(action: string, args: { title?: string; thread?: string; html?: string }): string {
  const target = args.thread ?? args.title;
  const summary = [action, target ? sanitizeText(target).replace(/\s+/g, " ").trim() : undefined]
    .filter(Boolean)
    .join(" ");
  return `${summary}${args.html === undefined ? "" : " [form]"}`;
}

import { BoardView, type BoardViewDeps, type BoardViewResult, type PaneFocus, type PendingReply } from "./board-view";
import { composerAutocomplete, DEFAULT_COMPOSER_SETTINGS, readComposerSettings, type ComposerSettings } from "./composer";
import {
  DEFAULT_STATUS_SETTINGS,
  readStatusSettings,
  WORKER_PENDING_LABEL,
  WORKER_RUNNING_LABEL,
  type BoardGit,
  type BoardStatusFacts,
  type StatusSettings,
} from "./status";
import { DEFAULT_KNOBS, loadRawSettings, readKnobs, type DeadlineMode, type ViboardKnobs } from "./settings";
import { DEFAULT_STYLE_SETTINGS, parseStyleYaml, styleFilePaths, styleFrom, type StyleSettings } from "./style";
import {
  BUDGET_CHANNEL,
  BUDGET_GLOBAL_KEY,
  BUDGET_LABEL,
  BUDGET_QUERY,
  TODO_TASK_GLOBAL_KEY,
  COMPACTION_LABEL,
  COMPACT_READ_CHARS,
  CONTEXT_LABEL,
  DRAFT_TYPE,
  EVENT_TYPE,
  MAX_BUDGET_COST,
  MAX_BUDGET_SECONDS,
  MAX_BUDGET_TOKENS,
  MAX_DECISION_TEXT,
  MAX_MESSAGE,
  MAX_CLARIFY,
  MAX_PROPOSED_ANSWER,
  MAX_QUESTION_FIELD,
  MAX_QUESTION_LABEL,
  MAX_QUERY_ANSWER,
  MAX_QUERY_FEEDBACK,
  MAX_READ_CHARS,
  MAX_SLUG,
  PANE_SHAPE_MIRROR_KEY,
  PANE_SHAPE_TYPE,
  activeFormMessage,
  advisorNotesOf,
  applyEvent,
  askPhrase,
  asksQuestion,
  awaitingInput,
  billableTokens,
  budgetState,
  budgetWallclockMs,
  buildAdvisorEvent,
  buildAutomatedOperatorEvent,
  buildBudgetEvent,
  buildBudgetTimeEvent,
  buildCloseEvent,
  buildCloseRequestEvent,
  buildCostEvent,
  buildCreateEvent,
  buildDeadlineEvent,
  buildDecisionEvent,
  buildDraftEvent,
  buildOpenEvent,
  buildOversightThreadEvent,
  buildPaneShapeEvent,
  buildPostEvent,
  buildProposeEvent,
  buildPromoteEvent,
  buildQuestionCloseRequestEvent,
  buildQuestionEvent,
  buildReplyEvent,
  buildSplitEvent,
  buildTodoActorEvent,
  buildTodoCompletionEvent,
  buildTodoTaskBudgetEvent,
  buildTodoTaskTimeEvent,
  buildTodoThreadEvent,
  createBoard,
  allocateThreadId,
  awaitingOperator,
  enqueueQueued,
  formatAdvisorNotes,
  closeRequestChoice,
  formatBudgetClock,
  formatBudgetTokens,
  formatCloseByOperatorRequestResult,
  formatCloseRequestResult,
  formatFormAnswer,
  formatList,
  formatOpenResult,
  formatPlanOpenResult,
  formatPostResult,
  formatProposeResult,
  formatQuestionCloseRequestResult,
  formatReadThread,
  formatReplyMessage,
  formatWidgetLines,
  formHtml,
  isPlanDecision,
  lastReplyMessage,
  markFormAnswered,
  nearDuplicate,
  parseBudgetArgs,
  planClosedThreadPrune,
  planThreadTrim,
  QUESTION_EMPTY_PROMPT_TEXT,
  REVIEW_REQUEST,
  REVIEW_ROW,
  sanitizeText,
  normalizeHtml,
  normalizeMessage,
  normalizePlanText,
  normalizeTitle,
  openQuestionChildIds,
  openQuestionThreadsFor,
  openThreads,
  operatorRequestedClose,
  orderedOpenThreads,
  queueCounts,
  rebuildBoard,
  rebuildDrafts,
  rebuildPaneShapes,
  sanitizeFormData,
  splitThreadSpend,
  takeQueued,
  type BoardEvent,
  type BoardState,
  type BudgetCaps,
  type BudgetLevel,
  type BudgetSnapshot,
  type BudgetState,
  type CloseEvent,
  type CostSource,
  type DecisionCall,
  type PaneShape,
  type PlanDecision,
  type PlanMeta,
  type PlanStage,
  type QueuedInput,
  type SplitPart,
  type Thread,
  type ThreadBudget,
  type ThreadKind,
  type ThreadSpend,
  type TodoActorSource,
  type Validation,
} from "./state";
import {
  MAX_TODO_LEDGER_ROWS,
  applyTodoMarkers,
  buildTodoLedger,
  cloneTodoPhases,
  committedTodoPhasesFromResult,
  deriveTodoTaskTags,
  diffTodoPhases,
  migrateTaskBudgets,
  parseTodoMarkers,
  pruneCompletedTodoTasks,
  runTodoVerb,
  scanTodoPhases,
  stripTodoMarkers,
  taskBudgetNote,
  taskBudgetState,
  todoCounts,
  todoHeaderText,
  todoSubject,
  todoToolNote,
  todoTaskBudgetView,
  todoPhasesFingerprint,
  validateTodoPhases,
  type TaskBudgetView,
  type TodoLedgerEntry,
  type TodoPhase,
} from "./todo";
import { StreamFeed, toolDetail, toolSummary } from "./stream";
import { IrcThreads, MAX_IRC_TITLE, type IrcSession } from "./irc";
import { workerNameFromBrief, workerNameFromModelReply } from "./card-name";
import { brandWord } from "./brand";
import { formatTokenCount, formatTurnUsage } from "./tui/format";
import {
  COMPACT_FAILED_HOLD_MS,
  COMPACT_REVEAL_MS,
  compactClearedTokens,
  compactDeleteActive,
  compactDismissAt,
  compactStage,
  compactSummarizeCategories,
  formatCompactResult,
  formatContextMove,
  type CompactMap,
  type CompactPhase,
  type CompactRun,
} from "./compaction";
import {
  CONTEXT_DISCIPLINE_TYPE,
  CONTEXT_ENTRY_TYPE,
  CONTEXT_SKILL,
  INITIAL_DISCIPLINE,
  MAX_MARKS,
  MAX_PIN_TEXT,
  MAX_PINS,
  WARNINGS_BEFORE_REVOKE,
  anchorKey,
  applyMarks,
  contextAvailabilityNote,
  contextLedger,
  contextNoticeText,
  contextWarningNote,
  noteCompact,
  noteElide,
  notePin,
  noteRestore,
  noteStatus,
  parseAnchorKey,
  rebuildDiscipline,
  rebuildMarks,
  tripPhrase,
  type ContextAnchor,
  type ContextMark,
  type ContextTrip,
  type DisciplineState,
  type ElideMark,
  type PinMark,
  type TurnLedger,
} from "./context-control";
import {
  entriesByAnchor,
  moveDetail,
  snapshotText,
  type SnapshotView,
} from "./context-snapshot";

/** One tool per action, so each call shape is exact and small models cannot cross-wire parameters. */
export const VIBOARD_TOOL_NAMES = {
  open: "viboard_open",
  post: "viboard_post",
  list: "viboard_threads",
  read: "viboard_read",
  close: "viboard_close",
  plan: "viboard_plan",
  propose: "viboard_propose",
  budget: "viboard_budget",
} as const;
export type ViboardAction = keyof typeof VIBOARD_TOOL_NAMES;
const VIBOARD_TOOLS: readonly string[] = Object.values(VIBOARD_TOOL_NAMES);
/** One tool per worker action, same exact-shape discipline as the board tools. */
export const VIBOARD_WORKER_TOOL_NAMES = {
  spawn: "viboard_spawn",
  send: "viboard_send",
  kill: "viboard_kill",
  list: "viboard_list",
} as const;
export type ViboardWorkerAction = keyof typeof VIBOARD_WORKER_TOOL_NAMES;
const VIBOARD_WORKER_TOOLS: readonly string[] = Object.values(VIBOARD_WORKER_TOOL_NAMES);
/** Host `vibe_*` tools masked while vibe is active on a worker-capable host. */
const MASKED_VIBE_TOOLS: readonly string[] = ["vibe_spawn", "vibe_send", "vibe_wait", "vibe_kill", "vibe_list"];
/** The host wait tool, offered alongside the worker tools whenever they are. */
const WAIT_TOOL_NAME = "wait";
/** Refusal when a `viboard_spawn` plan-drafter brief carries no plan marker. */
const PLAN_DRAFTER_MARKER_REQUIRED =
  "plan-drafter requires a [ViBoard plan <id> <slug>] marker in the brief so the plan gate binds it.";
/** Refusal for an unbound plan-drafter worker writing outside the session `local://` root. */
const PLAN_DRAFTER_LOCAL_ONLY =
  "ViBoard: a plan-drafter worker may write only inside the session local:// root; working-tree edits are refused until an approved plan binds it. Report back to the director to propose the plan and wait for operator approval.";
const CONTEXT_TOOL_NAME = "viboard_context";
const WIDGET_KEY = "omp-viboard";

/** The per-turn block naming whether the context tools exist; the warning block is one-shot. */
export const CONTEXT_PROMPT_MARKER = "Context control note:";
export const CONTEXT_WARNING_MARKER = "Context control warning:";
/** Custom message type carrying the volatile reminders on the per-request tail. */
export const VIBOARD_REMINDER_TYPE = "viboard-reminder";

/** One-off compaction methods `/compact` accepts; the tool passes one through untouched. */
const COMPACT_MODES = ["remote", "snapcompact", "handoff", "soft", "spotlight", "shake", "smolscan"] as const;

export const VIBOARD_RULES_MARKER = "ViBoard rules:";

/** Byte-stable rules for vibe mode. Never embed turn state or terminal dimensions here. */
export const VIBOARD_RULES = `<system-reminder>
${VIBOARD_RULES_MARKER} threaded conversations with the operator. Each thread is one topic; open one per topic, never bundle unrelated questions, and keep working — replies arrive as user messages, so never wait or poll. Put status and questions in the thread that owns the topic; when a thread is settled call viboard_close — ctrl-r closes directly, else operator agrees; QUESTION needs a proposed answer and never direct-closes; when asked to review a thread, ask to close it if settled, otherwise post the remaining question. Use viboard_threads/read to reorient. Write plainly for a non-expert: short sentences, no jargon, file paths, or tool chatter; state the question, options, and next step. Free prose belongs only in your final assistant message (General); a turn that posts to General (a form or a status) is not mirrored.

Forms: one <form> per message: named radio/checkbox groups, <select>, text inputs, <textarea>; checked/selected preselect; no button/script/style; choice groups get a free-text "Other" row. The latest form renders in the Input pane; keep it short. If the operator replies while a form is open, update it with viboard_post plus html when the answer changes a question.

Plans: a \`plan-drafter\` worker is read-only and answers only about the plan; nothing is implemented before the operator approves. It writes local://<slug>-plan.md; verify with read, then call viboard_propose with the thread (query for open questions, at most 6 of 500 characters). A plan whose markdown asks a question is refused without query. The thread cannot close before the decision; Save closes it unexecuted.

Workers: \`viboard_spawn\` (optional \`agent\`), \`viboard_send\`, \`viboard_kill\`, \`viboard_list\`, host \`wait\` (results also self-deliver). Start every worker brief with \`[ViBoard thread <id>]\` (plan research may use \`[ViBoard plan <id> <slug>]\`) so spend lands on the card.

Todo: keep one active task and mark progress on existing tasks with {{todo:start <tag>}}, {{todo:done <tag>}}, or {{todo:drop <tag>}} markers; create tasks with the todo tool.

Budgets: viboard_budget sets tokens, cost, or seconds caps on a thread; when one warns, keep posts brief, and when exhausted wrap up, post what remains, and ask the operator for a raise.

Keep tables narrow; prefer lists.
</system-reminder>`;

/** Context-window ceiling for automatic compact mode; unknown or larger windows keep the full prompt. */
export const COMPACT_CONTEXT_WINDOW = 64_000;

export const VIBOARD_COMPACT_RULES_MARKER = "ViBoard compact rules:";

/** Small-context replacement for the four director blocks: one compact block plus the availability note. */
export const VIBOARD_COMPACT_RULES = `<system-reminder>
${VIBOARD_COMPACT_RULES_MARKER} keep each topic in its own thread; never wait or poll — replies arrive as messages. Put questions in the owning thread with a <form>; free prose only in the final message (General). Plans are read-only until approved: brief a \`plan-drafter\` worker to write the plan file, verify it, then viboard_propose (query for open questions). Start briefs with [ViBoard thread <id>], and plan-worker briefs with [ViBoard plan <id> <slug>]. Answer worker questions with viboard_send; otherwise ask the operator in the owning thread and relay the answer. Pack briefs with files, constraints, stop lines, facts, and evidence. Reading is your only work tool; delegate work to viboard_spawn and read only to verify claims or audit diffs.
</system-reminder>`;

/**
 * Whether a session runs in compact mode: `off` disables, `on` forces, and `auto` turns on only for
 * a known finite context window in `(0, COMPACT_CONTEXT_WINDOW]`; an unknown window stays full.
 */
export function compactPromptFor(
  knobs: Pick<ViboardKnobs, "compactPrompt">,
  ctx: Pick<ExtensionContext, "model" | "getContextUsage">,
): boolean {
  if (knobs.compactPrompt === "off") return false;
  if (knobs.compactPrompt === "on") return true;
  const contextWindow = ctx.model?.contextWindow ?? ctx.getContextUsage?.()?.contextWindow;
  return (
    typeof contextWindow === "number" &&
    Number.isFinite(contextWindow) &&
    contextWindow > 0 &&
    contextWindow <= COMPACT_CONTEXT_WINDOW
  );
}

/** A short periodic nudge on the ephemeral context tail; never part of the cached system prompt. */
export const VIBOARD_NUDGE = `<system-reminder>\nViBoard reminder: keep each topic in its own thread, check open threads with viboard_threads before posting, and ask to close settled threads.\n</system-reminder>`;

export const VIBOARD_ACK_PROMPT_MARKER = "The operator messaged ViBoard";

/** The host's vibe-mode prompt enumerates a closed toolset, so the director otherwise reasons about what exists. */
export const VIBE_TOOLSET_NOTE_MARKER = "Vibe toolset note:";

/**
 * The tools that exist in vibe mode. Fixed rather than enumerated so the context rewrite and the note are
 * byte-identical on every request and keep the provider prompt cache valid; a host that changes its vibe
 * toolset needs this list updated.
 */
export const VIBE_TOOLSET_TOOLS = [
  "viboard_open",
  "viboard_post",
  "viboard_threads",
  "viboard_read",
  "viboard_close",
  "viboard_plan",
  "viboard_propose",
  "viboard_budget",
  "read",
  "todo",
  "viboard_spawn",
  "viboard_send",
  "viboard_kill",
  "viboard_list",
  "wait",
] as const;

/** The host's rewritten Toolset line and tool inventory carry the list; the note only names its authority. */
export const VIBE_TOOLSET_NOTE = `<system-reminder>\n${VIBE_TOOLSET_NOTE_MARKER} the vibe-mode message's \`Toolset:\` line is authoritative; do not reason about whether a tool exists.\n</system-reminder>`;

/** Tool names that park the director at a yield point, where held operator input is delivered. */
export const QUEUE_YIELD_TOOLS: Readonly<Record<string, true>> = { vibe_wait: true, wait: true };

/** Work tools whose batches need an active todo task (reads, todo, and board traffic do not count). */
export const TODO_WORK_TOOLS: Readonly<Record<string, true>> = {
  edit: true,
  write: true,
  ast_edit: true,
  bash: true,
  eval: true,
  python: true,
  vibe_spawn: true,
  viboard_spawn: true,
  task: true,
};

/** The host's own vibe directive (`vibe-mode-active.md`); its toolset sentence predates this tool. */
export const VIBE_CONTEXT_MESSAGE_TYPE = "vibe-mode-context";

/** Replace the host's stale toolset sentence with the fixed vibe list, so the bytes never vary. */
export function rewriteVibeToolset(content: string): string | undefined {
  const sentence = /^Toolset: [^\n]*$/m;
  if (!sentence.test(content)) return undefined;
  const list = VIBE_TOOLSET_TOOLS.map(name => `\`${name}\``).join(", ");
  return content.replace(
    sentence,
    `Toolset: ${list}. That list is authoritative; do not reason about whether a tool exists.`,
  );
}

export const VIBE_DELEGATE_NOTE_MARKER = "Vibe delegation:";

/** Vibe's toolset has no `task`, so the director's only work tool is `read`; point work at workers. */
export const VIBE_DELEGATE_NOTE = `<system-reminder>
${VIBE_DELEGATE_NOTE_MARKER} reading is your only work tool. Delegate investigation and implementation to \`viboard_spawn\`. Pack each brief with exact files, constraints, stop lines, the facts it must use, and what evidence to report; the worker finishes in one turn. Answer worker questions: reply with \`viboard_send\` when you know. Otherwise ask the operator in the owning thread and relay the answer. Keep the engineering judgment: check the real bottleneck and layer before planning. Commit to the root-cause design, not a timid patch. Audit a worker's diff across producer/consumer seams before landing. Read only to verify claims, audit diffs, or check a narrow fact.
</system-reminder>`;

export const VIBE_WORKER_NOTE_MARKER = "Vibe worker:";

/** Appended once to a vibe worker's prompt: facts over assumptions, verify before acting, audit the seams. */
export const VIBE_WORKER_NOTE = `<system-reminder>
${VIBE_WORKER_NOTE_MARKER} facts from the brief and its files (dates, versions, paths, data) beat assumptions; state any assumption you make. If a question blocks you, report it in your result; the director answers or asks the operator. Never wait mid-turn for an answer. Verify real callers, schemas, and host code before acting; never guess from mocks or comments. Commit to the root-cause design, not a timid patch, shim, or partial fix. Carry fixes across callers, tests, and docs. Narrow scope or stop only for a concrete, named blocker. Before reporting done, audit what tests do not pin: producer/consumer pairs, multi-item inputs, stale names/errors, and teardown paths. Report findings, verification run, and limits.
</system-reminder>`;

export const VIBE_WORKER_COMPACT_NOTE_MARKER = "Vibe worker compact:";

/** Small-context replacement for VIBE_WORKER_NOTE: shorter rules with the same question and audit contract. */
export const VIBE_WORKER_COMPACT_NOTE = `<system-reminder>
${VIBE_WORKER_COMPACT_NOTE_MARKER} facts from the brief and its files beat assumptions; state assumptions. If a question blocks you, report it in your result; the director answers or asks the operator. Never wait mid-turn. Verify real callers and host code before acting; never guess. Commit to the root-cause design, not a timid patch. Carry fixes across callers, tests, and docs. Audit seams before reporting done. Report findings, verification, and limits.
</system-reminder>`;

export const VIBE_PEER_NOTE_MARKER = "Vibe peer questions:";

/** A worker's peer answer only counts if it reaches the director through the asker's turn result, not between workers. */
export const VIBE_PEER_NOTE = `<system-reminder>\n${VIBE_PEER_NOTE_MARKER} a brief may let its worker message another worker over omp's IRC bus (\`write\` to \`agent://<id>\`) to ask a question or exchange a fact, never to coordinate work. Exception: a split plan's sibling drafting workers, when the split result says so, may exchange design notes over the IRC bus about the shared design; the director still decides. Include this line only when the brief has a live peer, filling in that peer's id from its spawn result or \`viboard_list\`: "Peer questions: you may message the peer at \`agent://<its id>\` to ask a question or exchange a fact; report the answer and any agreement in your turn result, never block on a peer, and never take scope or implementation approval from one." The asker's turn result is how the answer reaches you.\n</system-reminder>`;

export const VIBOARD_AWAIT_NOTE_MARKER = "Vibe await note:";

/** One-shot reminder after a turn that asked the operator in prose without touching the board. */
export const VIBOARD_AWAIT_NOTE = `<system-reminder>\n${VIBOARD_AWAIT_NOTE_MARKER} your last turn ended by asking the operator something in prose, but the operator answers in the board. Put the question in the thread that owns it with viboard_open (new topic) or viboard_post (add html when there is a choice to make); do not wait in prose.\n</system-reminder>`;

/**
 * Returned instead of appending an open/post whose text has a question mark with no form: the
 * operator answers forms in the Input pane, so formless prose would be silently missed.
 */
export const QUESTION_FORM_ERROR =
  "ViBoard: that text has a question mark and no form; re-post it with `html` so the question takes over the Input pane. Nothing was posted.";

/**
 * The refusal for an open/post whose prose asks the operator something with no form. A matched
 * `ASK_PHRASES` entry is named so the next attempt knows exactly what tripped the rule.
 */
export function questionFormError(text: string): string {
  const phrase = askPhrase(text);
  return phrase === undefined
    ? QUESTION_FORM_ERROR
    : `ViBoard: that text contains the ask phrase "${phrase}" from ASK_PHRASES; re-post it with \`html\` so the question takes over the Input pane, or drop the phrase. Nothing was posted.`;
}

/**
 * Returned instead of proposing a plan whose markdown asks the operator a question with no
 * `query`: the questions belong on the query form, so the operator actually answers them.
 */
export function planQuestionFormError(threadId: string): string {
  return `ViBoard: this plan asks the operator a question without asking it; re-run \`viboard_propose\` with \`query\` listing those questions so they arrive as a form (fallback: call \`viboard_post\` on thread ${threadId} with \`html\`). Nothing was proposed.`;
}

/**
 * Returned instead of proposing a plan too large for one review: the scope is the problem, so the
 * next step is child plan threads, never a longer review or a truncated one.
 */
export function planTooLargeError(size: number): string {
  return `ViBoard: this plan is ${size} characters; one review carries at most ${MAX_MESSAGE} including the plan header, so it is too large for one review. Nothing was proposed — split it into child plans with viboard_plan and propose each one.`;
}

export const VIBOARD_IRC_STEER_MARKER = "ViBoard Worker steer:";
/** A steer note goes to the director only; the worker sees the director's relay. */
export function ircSteerPrompt(threadId: string, runId: string, text: string): string {
  return `<system-reminder>\n${VIBOARD_IRC_STEER_MARKER} the operator wrote in Worker thread ${sanitizeText(threadId)} (worker session ${sanitizeText(runId)}) — "${sanitizeText(text)}". Relay it to that worker with viboard_send unless it conflicts with the brief or the run is over; the worker sees your relay, not this note.\n</system-reminder>`;
}

export const VIBE_DEADLINE_MARKER = "Vibe deadline:";

export interface DeadlineItem {
  id: string;
  title: string;
  waitingMs: number;
  /** Set for a plan thread, so the reminder names what the thread is waiting on. */
  planStage?: PlanStage;
}
/** `30s` under a minute, whole minutes above it. */
export function deadlineClock(ms: number): string {
  return ms < 60_000 ? `${Math.floor(ms / 1000)}s` : `${Math.floor(ms / 60_000)}m`;
}
/** One reminder naming every thread the agent has left waiting. */
export function deadlinePrompt(overdue: readonly DeadlineItem[]): string {
  const list = overdue
    .map(
      thread =>
        `${thread.id} "${sanitizeText(thread.title)}" (${thread.planStage === undefined ? "" : `plan ${thread.planStage}, `}waiting ${deadlineClock(thread.waitingMs)})`,
    )
    .join(", ");
  const one = overdue.length === 1;
  const call = one
    ? `\`viboard_post\` with \`thread\` set to "${overdue[0]!.id}"`
    : "`viboard_post` for each thread with `thread` set to its id";
  return `<system-reminder>\n${VIBE_DEADLINE_MARKER} send a brief status update now for ${list}. Call ${call} and write 1-3 sentences on what you are doing, what you found, and what happens next (or the blocker). Call \`viboard_close\` instead if ${one ? "the thread is" : "a thread is"} settled. This reminder repeats every few minutes, and each update re-arms it, until ${one ? "the thread is" : "each thread is"} settled.\n</system-reminder>`;
}
export const VIBOARD_BUDGET_MARKER = "ViBoard budget:";

export interface BudgetPromptView {
  id: string;
  title: string;
  level: BudgetLevel;
  tightest: "tokens" | "cost" | "seconds" | null;
  used: number;
  limit: number | null;
  remaining: number | null;
  ratio: number;
}

function budgetMeasureText(view: BudgetPromptView): string {
  if (view.tightest === "cost") {
    const used = `$${view.used.toFixed(2)}`;
    const limit = view.limit === null ? "" : `$${view.limit < 100 ? view.limit.toFixed(2) : Math.round(view.limit)}`;
    const left = view.remaining === null ? "" : `, $${view.remaining.toFixed(2)} left`;
    return `cost ${used}/${limit} used (${Math.floor(view.ratio * 100)}%${left})`;
  }
  if (view.tightest === "seconds") {
    const limitMs = view.limit === null ? null : view.limit * 1_000;
    const leftMs = view.remaining === null ? null : view.remaining * 1_000;
    return `time ${formatBudgetClock(view.used * 1_000)}/${limitMs === null ? "" : formatBudgetClock(limitMs)} used (${Math.floor(view.ratio * 100)}%${leftMs === null ? "" : `, ${formatBudgetClock(leftMs)} left`})`;
  }
  const limit = view.limit === null ? "" : formatBudgetTokens(view.limit);
  const left = view.remaining === null ? "" : `, ${formatBudgetTokens(view.remaining)} left`;
  return `tokens ${formatBudgetTokens(view.used)}/${limit} used (${Math.floor(view.ratio * 100)}%${left})`;
}

/** Volatile director block listing every warned/exhausted budgeted thread. */
export function formatBudgetPrompt(views: readonly BudgetPromptView[]): string {
  const active = views.filter(view => view.level === "warn" || view.level === "exhausted");
  if (active.length === 0) return "";
  const lines = active.map(view => {
    const label = view.level === "exhausted" ? "exhausted — work paused until raised" : "warning";
    return `${view.id} "${sanitizeText(view.title)}" — ${budgetMeasureText(view)}, ${label}`;
  });
  return `<system-reminder>\n${VIBOARD_BUDGET_MARKER} ${lines.join("; ")}. At warning keep posts brief; at exhausted wrap up what you can, post what remains, and ask the operator for a raise.\n</system-reminder>`;
}

/** Two deadlines per operator message, each with its own delivery mode, plus a hard backstop. */
export interface DeadlineConfig {
  initialMs: number;
  successiveMs: number;
  hardMs: number;
  initialMode: DeadlineMode;
  successiveMode: DeadlineMode;
}
export function deadlineConfigFor(knobs: ViboardKnobs): DeadlineConfig {
  return {
    initialMs: knobs.initialReplyDeadlineSeconds * 1_000,
    successiveMs: knobs.successiveReplyDeadlineSeconds * 1_000,
    hardMs: knobs.hardUpdateDeadlineSeconds * 1_000,
    initialMode: knobs.initialReplyDeadlineMode,
    successiveMode: knobs.successiveReplyDeadlineMode,
  };
}

export const VIBOARD_UPDATE_MARKER = "ViBoard update request:";

/** The operator-visible row a `ctrl-u` request leaves in the thread, exactly like a review request. */
export const UPDATE_REQUEST_ROW = "status update requested";

/** `ctrl-u`: one aside asking the director for a short status update on a thread the operator watches. */
export function updateRequestPrompt(thread: { id: string; title: string }): string {
  return `<system-reminder>\n${VIBOARD_UPDATE_MARKER} send a brief status update now for thread ${sanitizeText(thread.id)} "${sanitizeText(thread.title)}". Call \`viboard_post\` with \`thread\` set to "${sanitizeText(thread.id)}" and write 1-3 sentences on what you are doing, what you found, and what happens next (or the blocker). Call \`viboard_close\` instead if the thread is settled.\n</system-reminder>`;
}

function threadAckPrompt(threadId: string): string {
  return `<system-reminder>\n${VIBOARD_ACK_PROMPT_MARKER} thread ${threadId}. Answer that thread by posting with \`viboard_post\`: the operator reads threads, not your stream.\n</system-reminder>`;
}

/** A plan decision is a choice, so it carries its own one-shot reminder; Save closes, so it has none. */
function planAckPrompt(threadId: string, decision: PlanDecision): string | undefined {
  switch (decision) {
    case "execute":
      return `<system-reminder>\n${VIBOARD_ACK_PROMPT_MARKER} plan ${threadId} was approved — implement it, then call \`viboard_close\`; after the operator's ctrl-r review it closes directly, otherwise they confirm.\n</system-reminder>`;
    case "refine":
      return `<system-reminder>\n${VIBOARD_ACK_PROMPT_MARKER} the operator wants a refinement — update the plan and call \`viboard_propose\` on ${threadId} again.\n</system-reminder>`;
    default:
      return undefined;
  }
}

/** Side-turn ask: the host keeps its title generator private, so the session names itself from its own history. */
export const SESSION_TITLE_PROMPT =
  "Reply with a title of 3-6 words naming what the latest work in this session has been about, different from every earlier name this session carried. Reply with the title alone, no quotes and no trailing period.";

/** The newest messages the title ask reads, and their character caps; roughly a thousand tokens. */
const RENAME_WINDOW_MESSAGES = 10;
const RENAME_WINDOW_MESSAGE_CHARS = 700;
const RENAME_WINDOW_CHARS = 4_000;
/** After an echo the ask widens: twice the messages, so newer work that never got a title shows up. */
const RENAME_WINDOW_WIDE_MESSAGES = 20;
const RENAME_WINDOW_WIDE_MESSAGE_CHARS = 900;
const RENAME_WINDOW_WIDE_CHARS = 8_000;
/** Names the ask lists as already used; newest kept, so the model stops re-deriving the same phrases. */
const RENAME_AVOID_LIMIT = 8;

/** One transcript row from a session entry: user text as `Operator`, assistant text as `Director`. */
function renameRow(entry: unknown): string | undefined {
  if (typeof entry !== "object" || entry === null || Reflect.get(entry, "type") !== "message") return undefined;
  const message = Reflect.get(entry, "message");
  if (typeof message !== "object" || message === null) return undefined;
  const role = Reflect.get(message, "role");
  const speaker = role === "user" ? "Operator" : role === "assistant" ? "Director" : undefined;
  if (speaker === undefined) return undefined;
  const content = Reflect.get(message, "content");
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .filter(part => typeof part === "object" && part !== null && Reflect.get(part, "type") === "text")
            .map(part => String(Reflect.get(part as object, "text")))
            .join(" ")
        : "";
  const line = text.replace(/\s+/g, " ").trim();
  return line === "" ? undefined : `${speaker}: ${line}`;
}

/**
 * The newest messages as a bounded transcript, oldest first. The title ask is anchored on this slice
 * rather than on the whole history, so a long session cannot drown the recent work it must name.
 * The current title is deliberately absent: a model handed its own old title copies it back.
 */
export function recentSessionWindow(entries: readonly unknown[], wide = false): string {
  const messages = wide ? RENAME_WINDOW_WIDE_MESSAGES : RENAME_WINDOW_MESSAGES;
  const perMessage = wide ? RENAME_WINDOW_WIDE_MESSAGE_CHARS : RENAME_WINDOW_MESSAGE_CHARS;
  const rows: string[] = [];
  let budget = wide ? RENAME_WINDOW_WIDE_CHARS : RENAME_WINDOW_CHARS;
  for (let index = entries.length - 1; index >= 0 && rows.length < messages && budget > 0; index -= 1) {
    const row = renameRow(entries[index]);
    if (row === undefined) continue;
    const capped = row.length > perMessage ? `${row.slice(0, perMessage)}…` : row;
    const kept = capped.length > budget ? `${capped.slice(0, Math.max(0, budget - 1))}…` : capped;
    budget -= kept.length;
    rows.unshift(kept);
  }
  return rows.join("\n");
}

/**
 * The full ask: the bounded slice, the names already used as a list to avoid, then what to reply
 * with. The used list is never a candidate list — it exists so the model stops re-deriving the same
 * phrasing — and the current title is still never shown as a title to keep.
 */
export function sessionTitlePrompt(recent: string, avoid: readonly string[] = []): string {
  const window = recent === "" ? "" : `Recent conversation (oldest first):\n${recent}\n\n`;
  const used =
    avoid.length === 0
      ? ""
      : `Titles this session already used — do not repeat them or lightly reword them:\n${avoid.map(title => `- ${title}`).join("\n")}\n\n`;
  return `Rename this session from its latest work.\n\n${window}${used}${SESSION_TITLE_PROMPT}`;
}

/** Titles compare case- and spacing-insensitively, so an echo in another case is still an echo. */
function titleKey(title: string): string {
  return title.replace(/\s+/g, " ").trim().toLowerCase();
}

/** The name rides the status line, so the first reply line is trimmed to this many characters. */
const MAX_SESSION_TITLE = 80;

/** The host's own working-message fallback, shared by the session and mirror activity lines. */
const WORKING_LABEL = "Working…";
/** Pending-indicator probe cadence: a state probe, not a repaint animation clock. */
const PENDING_PROBE_MS = 250;

/**
 * First non-empty reply line with everything before its first letter or digit dropped, then trailing
 * quotes, markdown markers, and a period trimmed. A name starts with a word: the model leads its
 * reply with card glyphs (Nerd Font Private Use Area), emoji, quotes, or markdown, and none of those
 * are part of a title.
 */
function sessionTitleFrom(reply: string): string | undefined {
  const line = reply.split("\n").map(entry => entry.trim()).find(entry => entry !== "") ?? "";
  const body = line.replace(/^[^\p{L}\p{N}]+/u, "");
  const title = body.replace(/["'`*.\s]+$/, "").replace(/\s+/g, " ");
  return title === "" ? undefined : title.slice(0, MAX_SESSION_TITLE).trim();
}

/** The host's status-card prefix the model imitates: one ALL-CAPS label (up to 15 chars) plus a colon. */
const CARD_TITLE_LABEL = /^[A-Z][A-Z0-9 _-]{1,14}:(\s|$)/;

/** One side-turn ask per IRC mirror names the worker's thread from its first briefing. */
export function ircTitlePrompt(briefing: string): string {
  return `Name this subagent thread: reply with a title of 3-6 words naming what the worker's briefing is about. Reply with the title alone, no quotes and no trailing period.\n\nBriefing:\n${briefing}`;
}

function ircTitleFrom(reply: string): string | undefined {
  const line = reply.split("\n").map(entry => entry.trim()).find(entry => entry !== "") ?? "";
  const title = line.replace(/^["'`#*\s]+/, "").replace(/["'`*.\s]+$/, "").replace(/\s+/g, " ");
  return title === "" ? undefined : title.slice(0, MAX_IRC_TITLE).trim();
}

/**
 * Whether the main session reports an advisor configured. The registry handle is not an extension
 * contract, so a missing ref, a parked session, a handle without the method, or a throw all mean
 * "no icon" — silently, because this runs on every strip render.
 */
export function advisorConfigured(
  getRef: (id: string) => {
    session: { getAdvisorStatusOverview?: () => { configured: boolean } | undefined } | null;
  } | undefined = id => AgentRegistry.global().get(id),
): boolean {
  try {
    return getRef(MAIN_AGENT_ID)?.session?.getAdvisorStatusOverview?.()?.configured === true;
  } catch {
    return false;
  }
}

type CompactionFacts = Pick<BoardStatusFacts, "compactionPercent" | "speculationPercent">;
type BoundarySession = {
  readonly settings: Parameters<typeof getSessionCompactionBoundaries>[0];
  readonly model: Parameters<typeof getSessionCompactionBoundaries>[2];
};

/**
 * Host auto-compaction boundaries for the Input reading. This is the host's own chain
 * (`resolveModelCompactionSettings` → threshold → speculation lead → `computeCompactionBoundaries`)
 * over the live main session, so a settings edit shows up on the next render. The registry handle
 * is not an extension contract: a missing ref, a session without compaction, or a throw all mean
 * no markers, silently, because this runs on every Input render.
 */
export function compactionBoundaryFacts(
  contextWindow: number | undefined,
  source?:
    | ((id: string) => { session: BoundarySession | null } | undefined)
    | BoundarySession
    | null,
): CompactionFacts {
  if (contextWindow === undefined || contextWindow <= 0) return {};
  try {
    let session: BoundarySession | null | undefined;
    if (typeof source === "function") {
      session = source(MAIN_AGENT_ID)?.session;
    } else if (source !== undefined) {
      session = source;
    } else {
      const handle = AgentRegistry.global().get(MAIN_AGENT_ID)?.session;
      session = handle && isAgentViewSession(handle) ? handle : undefined;
    }
    if (!session) return {};
    const boundaries = getSessionCompactionBoundaries(session.settings, contextWindow, session.model);
    if (!boundaries) return {};
    return boundaries.speculationPercent === null
      ? { compactionPercent: boundaries.thresholdPercent }
      : {
          compactionPercent: boundaries.thresholdPercent,
          speculationPercent: boundaries.speculationPercent,
        };
  } catch {
    return {};
  }
}

/** The host's streamed tool intent, normalized exactly as its working row does (`normalizeIntent`). */
function activityFromIntent(intent: unknown): string | undefined {
  if (typeof intent !== "string") return undefined;
  const text = intent
    .trim()
    .replace(/\s*\.+$/, "")
    .trim();
  return text === "" ? undefined : text;
}

/** Text parts of one assistant message in order, trimmed and non-empty; thinking and tool calls never qualify. */
function assistantProse(message: unknown): string[] {
  if (typeof message !== "object" || message === null || !("content" in message)) return [];
  const { content } = message;
  if (!Array.isArray(content)) return [];
  const parts: string[] = [];
  for (const part of content) {
    if (typeof part !== "object" || part === null || !("type" in part) || !("text" in part)) continue;
    if (part.type !== "text" || typeof part.text !== "string") continue;
    const prose = part.text.trim();
    if (prose !== "") parts.push(prose);
  }
  return parts;
}

/** One queued `viboard_context` compaction: the host options the tool lets the model choose. */
export interface ContextCompactRequest {
  mode?: CompactMode;
  focus?: string;
}

export interface ViboardExtensionOptions {
  settings?: (cwd: string) => Promise<Record<string, unknown>>;
  composer?: (cwd: string) => Promise<ComposerSettings>;
  statusSettings?: (cwd: string) => Promise<StatusSettings>;
  style?: (ctx: ExtensionContext) => Promise<StyleSettings>;
  subagents?: () => number;
  /** Whether advisors are configured; default probes the main session's registry handle. */
  advisor?: () => boolean;
  /** The host's own activity label, shown when a working agent has no intent to name. */
  activity?: () => string | undefined;
  agents?: (ctx: ExtensionContext) => Promise<string[]>;
  /** JUDGE-role hunger vote for a turn's prose; default resolves the judge role. */
  awaitJudge?: (ctx: ExtensionContext, prose: string) => Promise<number | undefined>;
  /** JUDGE-role vote on whether a proposed plan is decomposed; default calls `askPlanSplit`. */
  planJudge?: (plan: string, title: string) => Promise<JudgeVote | undefined>;
  /** JUDGE-role vote on whether a topic has outgrown a topic thread; default calls `askPlanCandidate`. */
  planCandidateJudge?: (title: string, transcript: string) => Promise<JudgeVote | undefined>;
  /** JUDGE-role vote on whether a posted message reads as compressed notes; default calls `askTelegraphicJudge`. */
  telegraphicJudge?: (ctx: ExtensionContext, excerpt: string) => Promise<JudgeVote | undefined>;
  /** Opt-in `widget`-role worker card name; default calls `askWorkerLabel`. */
  workerLabel?: (ctx: ExtensionContext, brief: string) => Promise<string | undefined>;
  /** Live subagent session for an IRC thread; default resolves the registry handle. */
  ircSession?: (id: string) => IrcSession | null;
  /** Observes the dependency object handed to the board view (a test seam, like `settings`). */
  boardDeps?: (deps: BoardViewDeps) => void;
  /** Observes the built board view (a test seam, like `boardDeps`). */
  boardView?: (view: BoardView) => void;
  /** Observes one full turn-allocation pass (test seam). */
  onTurnAllocation?: () => void;
  /** The host's shimmer style for this board open; default reads `display.shimmer` and `tui.motion`. */
  shimmer?: (ctx: ExtensionContext) => Promise<ShimmerMode | undefined>;
  /** Built-in alias host seam; default reads the local AgentSession through the registry. */
  builtinHost?: (agentId: string) => BuiltinHostSession | undefined;
  /** Follow-up queue seam for advisor handoff and wait promotion; default reads local main. */
  followUpBridge?: () => MainFollowUpBridge | undefined;
  compact?: (ctx: ExtensionContext, request?: ContextCompactRequest) => Promise<void>;
  /** One `/shake` run; default resolves the local main session and calls its `shake`. */
  shake?: (ctx: ExtensionContext, mode: ShakeMode) => Promise<ShakeResult>;
  /** The `/context` snapshot a board compaction paints; default reads the main session once. */
  compactMap?: () => CompactMap | undefined | Promise<CompactMap | undefined>;
  /** The `/context` snapshot the `viboard_context` tool reads; default reads the main session. */
  contextView?: () => Promise<ContextViewSnapshot | undefined>;
  /** The `/context` snapshot the Context detail overlay reads; default reads main with savings. */
  contextDetail?: () => Promise<ContextViewSnapshot | undefined>;
  /** Clipboard test seam for `/todo copy`; carries optional partial/tmuxBuffer/via extras. */
  copyClipboard?: (
    text: string,
  ) => Promise<ClipboardCopyResult | { ok: true } | { ok: false; error: string }>;
  /** Worker host seam for the worker tools; absent means worker tools are unavailable. */
  workerHost?: (ctx: ExtensionContext) => WorkerHost | undefined;
}

interface ViboardDetails {
  action: string;
  id?: string;
  open?: number;
  error?: string;
  worker?: { id: string; agent: string; jobId: string; state?: WorkerState };
}

type PlanGateGlobal = Map<string, PlanGateSnapshot>;
type BudgetGlobal = Map<string, BudgetSnapshot>;

/** The cross-factory snapshot store a main session publishes and its workers read. */
function planGateMap(): PlanGateGlobal {
  const current = Reflect.get(globalThis, PLAN_GATE_GLOBAL_KEY);
  if (current instanceof Map) return current as PlanGateGlobal;
  const created: PlanGateGlobal = new Map();
  Reflect.set(globalThis, PLAN_GATE_GLOBAL_KEY, created);
  return created;
}

function budgetSnapshotMap(): BudgetGlobal {
  const current = Reflect.get(globalThis, BUDGET_GLOBAL_KEY);
  if (current instanceof Map) return current as BudgetGlobal;
  const created: BudgetGlobal = new Map();
  Reflect.set(globalThis, BUDGET_GLOBAL_KEY, created);
  return created;
}

/** Cross-factory run id → task tag attribution map, shared through a global symbol. */
function todoTaskBindingMap(): Map<string, string> {
  const current = Reflect.get(globalThis, TODO_TASK_GLOBAL_KEY);
  if (current instanceof Map) return current as Map<string, string>;
  const created = new Map<string, string>();
  Reflect.set(globalThis, TODO_TASK_GLOBAL_KEY, created);
  return created;
}

export default function viboardExtension(pi: ExtensionAPI, options: ViboardExtensionOptions = {}): void {
  pi.setLabel("ViBoard");
  let board: BoardState = createBoard();
  let drafts = new Map<string, string>();
  let paneShapes = new Map<string, PaneShape>();
  /** Canonical todo cache: live tracker with a local handle, branch snapshot on reload. */
  let todoPhases: TodoPhase[] = [];
  /** Deterministic ledger rebuilt from branch entries alongside the cache. */
  let todoLedgerEntries: TodoLedgerEntry[] = [];
  /** Bumped whenever the ledger changes; the board keeps one stable view per version. */
  let todoLedgerVersion = 0;
  let todoLedgerViewCache: { version: number; view: TodoLedgerEntry[] } | undefined;
  /** Branch cursor of the last ledger scan, so refills inspect only new entries. */
  let todoLedgerScan: { length: number; last: unknown } | undefined;
  const touchTodoLedger = (): void => {
    todoLedgerVersion += 1;
  };
  /** Append one ledger row per transition; a non-empty batch bumps the stable board view. */
  const appendTodoTransitions = (
    transitions: ReturnType<typeof diffTodoPhases>,
    at: number,
    actor: TodoLedgerEntry["actor"],
    op: string | undefined,
  ): void => {
    for (const transition of transitions) {
      todoLedgerEntries.push({
        at,
        kind: transition.kind,
        actor,
        ...(transition.task === undefined ? {} : { task: transition.task }),
        ...(transition.previous === undefined ? {} : { previous: transition.previous }),
        ...(transition.phase === undefined ? {} : { phase: transition.phase }),
        ...(transition.fromPhase === undefined ? {} : { fromPhase: transition.fromPhase }),
        ...(transition.tag === undefined ? {} : { tag: transition.tag }),
        ...(op === undefined ? {} : { op }),
      });
    }
    if (transitions.length > 0) touchTodoLedger();
  };
  /** Runtime tags: in-progress task anchor start times and directional spend attribution. */
  const todoTaskAnchors = new Map<string, number>();
  const todoTaskSpend = new Map<string, ThreadSpend>();
  /** Run id -> task tag binding from `[ViBoard thread tN task <tag>]` briefs. */
  const runTaskTag = new Map<string, string>();
  const TODO_RETENTION_RETRY_MS = 60_000;
  const MAX_TIMER_DELAY_MS = 2_147_483_647;
  /** Completed-task retention: one host timer for the earliest completed task, plus the context that armed it. */
  let todoRetentionTimer: { timer: Timer; ctx: ExtensionContext } | undefined;
  let todoRetentionCtx: ExtensionContext | undefined;
  /** Completed-task retention window in ms; `0` disables automatic pruning. */
  let todoCompletedRetentionMs = DEFAULT_KNOBS.todoCompletedRetentionSeconds * 1_000;
  /** Bumped on every arm, so a timer that still fires after being superseded is inert. */
  let todoRetentionGeneration = 0;
  let todoRetentionRetryAt: number | undefined;
  let todoRetentionFailureLogged = false;
  /** One-level editor commit snapshot for undo (task budgets/times/spend/anchors/completions). */
  let todoUndoState:
    | {
        phases: TodoPhase[];
        budgets: Map<string, ThreadBudget>;
        times: Map<string, number>;
        spend: Map<string, ThreadSpend>;
        anchors: Map<string, number>;
        taskCompletedAt: Map<string, number>;
      }
    | undefined;
  /** Advisory batch flags: work happened, and a todo call/list change accounted for it. */
  let todoBatchWork = false;
  let todoBatchAccounted = false;
  /** Messages already scanned for prose markers (a replayed/detached message scans once). */
  const todoMarkerSeen = new WeakSet<object>();
  let todoLedgerWarned = false;
  /** Operator input held while the director works; runtime only, cleared by a reload. */
  const queued: QueuedInput[] = [];
  /** True while a `vibe_wait` runs: the director is already at a yield point, so input goes at once. */
  let waitInFlight = false;
  /** True after a live main advisor note until start/end/reload/shutdown. */
  let advisorFollowUpArmed = false;
  /** Host follow-up objects ViBoard sent during advisor handoff and claimed by identity. */
  const pendingHostFollowUps: object[] = [];
  /** Serializes queue sends and wait promotion so handoffs finish before promotion and flush. */
  let flushTail: Promise<void> | undefined;
  const serializeFlush = <T>(task: () => Promise<T>): Promise<T> => {
    const tail = flushTail;
    const run = tail === undefined ? task() : tail.then(task, task);
    const tracked: Promise<void> = run.then(
      () => undefined,
      () => undefined,
    );
    flushTail = tracked;
    void tracked.then(() => {
      if (flushTail === tracked) flushTail = undefined;
    });
    return run;
  };
  let feed = new StreamFeed();
  const toolBlocks = new Map<string, number>();
  let openView: BoardView | undefined;
  /** Runtime-only read state: each board thread's message count at the operator's last look. */
  const seen = new Map<string, number>();
  /** Runtime-only plan-review reveal record: each thread's latest shown plan-message index. */
  const planRevealed = new Map<string, number>();
  let lastConversationSize: { width: number; height: number } | undefined;
  let lastSelectedId: string | undefined;
  let lastFocus: PaneFocus = "threads";
  let turnCount = 0;
  /** Main's compact-mode decision, latched on the first vibe turn so cached prompt bytes never move. */
  let compactPromptLatched: boolean | undefined;
  let lastRenamedAt = Date.now();
  let renameFailureLogged = false;
  let renameInFlight = false;
  /** Every name this session has carried while ViBoard was loaded; a repeat is an echo, not a refresh. */
  const usedTitles: string[] = [];
  /** Consecutive echo rejections: the second one widens the window so newer work can surface. */
  let renameRejections = 0;
  const rememberTitle = (title: string): void => {
    if (usedTitles.some(existing => titleKey(existing) === titleKey(title))) return;
    usedTitles.push(title);
    if (usedTitles.length > 40) usedTitles.shift();
  };
  let pendingAckThreadId: string | undefined;
  /** A plan decision's own one-shot reminder; decisions are choices, so the reply ack never fires. */
  let pendingPlanAck: string | undefined;
  /** The last main turn's ending prose and whether it touched the board; consumed at the next prompt. */
  let endedTurn: { prose: string; usedBoard: boolean; score?: number } | undefined;
  let turnUsedBoard = false;
  /** This turn already appended a row to Oversight, so its prose must not be mirrored there again. */
  let turnPostedOversight = false;
  /** One warn per judge failure streak; reset by the next call that resolves. */
  let judgeFailureLogged = false;
  /** Telegraphic-nudge rate limiter: hashes, thread cooldowns, session cap and turn latch. */
  const telegraphicGuard = new TelegraphicGuard();
  /** One-shot telegraphic note waiting for the next main `context` tail. */
  let pendingTelegraphicNote: { threadId: string; note: string } | undefined;
  /** One warn per telegraphic judge failure streak; reset by the next call that resolves. */
  let telegraphicJudgeFailureLogged = false;
  /** One plan-offer judgement at a time; at most one offer per `agent_end`. */
  let planOfferInFlight = false;
  // The agents option seam stays (a future host may expose `task` again); no prompt names them.
  let planAgents: string[] = [];
  let lastVibe: boolean | undefined;
  const turnTally = new TurnUsageTally();
  let turnStartedAt: number | undefined;
  let turnOutputTokens: number | undefined;
  /** This turn's assistant prose, in message order; Oversight mirrors it at `agent_end`. */
  let turnProse: string[] = [];
  /** Prose the mirror already appended this turn; posting that same text to Oversight would repeat it. */
  const mirroredProse = new Set<string>();
  /** Error text already mirrored this turn; a retried request can fail with the same words twice. */
  const mirroredErrors = new Set<string>();
  /** Exact or near match among this turn's mirrored bodies; one reply can differ by markdown and a word. */
  const alreadyMirrored = (text: string): boolean => {
    if (mirroredProse.has(text)) return true;
    for (const mirrored of mirroredProse) if (nearDuplicate(mirrored, text)) return true;
    return false;
  };
  let statusSettings: StatusSettings = DEFAULT_STATUS_SETTINGS;
  let styleSettings: StyleSettings = DEFAULT_STYLE_SETTINGS;
  /** Bumped when spend, budgets, or live run usage change; cards key their cached rows on it. */
  let cardEpoch = 0;
  const bumpCardEpoch = (): void => {
    cardEpoch += 1;
  };
  /** Per-agent meter extras: `main` and each live worker run id, refreshed on hooks and a 1s board timer. */
  const MAIN_METER_KEY = "main";
  const meterByAgent = new Map<string, HostMeterExtras>();
  let activeMs = 0;
  let activeSince: number | undefined;
  let gitFacts: BoardGit | null = null;
  let gitInFlight = false;
  let gitPending = false;
  let gitGeneration = 0;
  // Context control: marks persist per session entry; discipline persists only when it changes.
  let contextMarks: ContextMark[] = [];
  let discipline: DisciplineState = INITIAL_DISCIPLINE;
  /** The effective knob, refreshed wherever settings are read; the `context` hook reads it per request. */
  let contextKnob = true;
  /** Cached mirror of `planGateShellTools` for the synchronous gate notice watcher. */
  let planGateShellKnob = DEFAULT_KNOBS.planGateShellTools;
  let ledger: TurnLedger = contextLedger(0);
  let ledgerTurn: number | undefined;
  /** One-shot warning paragraph for the next prompt; revocation rides the availability block. */
  let pendingContextWarning: string | undefined;
  /** A compaction the tool queued for the terminal `agent_end` of this turn. */
  let pendingContextCompact: ContextCompactRequest | undefined;
  /** The volatile context tail's blocks, latched for the current turn and cleared at its end. */
  let turnReminders: string[] = [];
  /** The threads named by this turn's deadline block, so a close can rebuild it without them. */
  let turnDeadlines: DeadlineItem[] = [];
  /** Set while an ephemeral side turn runs; those requests must not carry the tail. */
  const sideTurnScope = new AsyncLocalStorage<true>();
  let activeSideTurns = 0;
  /** Board conversation size last reported to the model; a repeat size stays silent. */
  let lastReportedSize: { width: number; height: number } | undefined;
  /** Run one ephemeral side turn with the main-turn context tail suppressed. */
  const runSideTurn = <T>(run: () => Promise<T>): Promise<T> => {
    activeSideTurns += 1;
    return sideTurnScope.run(true, run).finally(() => {
      activeSideTurns -= 1;
    });
  };
  /** The open linked thread, else the open Oversight thread, else none. */
  const decisionThreadFor = (preferred: string | undefined): Thread | undefined => {
    if (preferred !== undefined) {
      const linked = board.threads.get(preferred);
      if (linked !== undefined && linked.status === "open") return linked;
    }
    return openThreads(board).find(thread => thread.kind === "oversight");
  };
  /** Operator-facing judge row: `<Question> (<threshold>%)? <Yes|No> (<score>%)`. */
  const judgeDecisionText = (question: string, verdict: boolean, score: number, threshold: number): string =>
    `${question} (${threshold}%)? ${verdict ? "Yes" : "No"} (${score}%)`;
  /**
   * Record one decision model call as a `Decision` row in its thread or Oversight: record only,
   * so no deadline, spend, ledger, or prompt follows; one warning when the append fails.
   */
  const recordDecision = (
    ctx: ExtensionContext,
    preferred: string | undefined,
    call: DecisionCall,
    text: string,
  ): void => {
    const thread = decisionThreadFor(preferred);
    if (thread === undefined) return;
    const body = sanitizeText(text).replace(/\s+/g, " ").trim().slice(0, MAX_DECISION_TEXT);
    if (body === "") return;
    const event = buildDecisionEvent(thread.id, call, body, Date.now());
    try {
      pi.appendEntry(EVENT_TYPE, event);
    } catch (error) {
      pi.logger.warn(`ViBoard: could not record a Decision row (${messageOf(error)}); row skipped.`);
      return;
    }
    applyEvent(board, event);
    refreshWidget(ctx);
    bump();
  };
  /** Whether the skill is currently hidden, so a steady state never re-announces it. */
  let contextSkillHidden: boolean | undefined;
  /** One transcript row per thread, turn and action. */
  const contextNotices = new Map<string, true>();
  const z = pi.zod;

  const rawSettings = options.settings ?? loadRawSettings;
  const knobsFor = async (ctx: ExtensionContext): Promise<ViboardKnobs> => {
    try {
      const knobs = readKnobs(await rawSettings(ctx.cwd));
      contextKnob = knobs.contextTool;
      planGateShellKnob = knobs.planGateShellTools;
      return knobs;
    } catch (error) {
      pi.logger.warn(`ViBoard: could not read plugin settings: ${messageOf(error)}`);
      return DEFAULT_KNOBS;
    }
  };
  const awaitJudgeFor = options.awaitJudge ?? askAwaitJudge;
  const telegraphicJudgeFor = options.telegraphicJudge ?? askTelegraphicJudge;
  const workerLabelFor = options.workerLabel ?? askWorkerLabel;
  /**
   * Fire-and-forget hunger vote for the turn that just ended; a judge failure falls back to the
   * heuristic with one warn per streak, and a late answer is dropped with its turn.
   */
  const scoreAwait = async (
    ctx: ExtensionContext,
    turn: { prose: string; usedBoard: boolean; score?: number },
  ): Promise<void> => {
    try {
      const { awaitNudge, awaitJudgeThreshold } = await knobsFor(ctx);
      if (!awaitNudge) return;
      const score = await runSideTurn(() => awaitJudgeFor(ctx, turn.prose));
      judgeFailureLogged = false;
      if (endedTurn === turn) {
        turn.score = score;
        if (score !== undefined && !turn.usedBoard) {
          recordDecision(
            ctx,
            undefined,
            "await",
            judgeDecisionText(
              "Does this reply stop for Operator input",
              score >= awaitJudgeThreshold,
              score,
              awaitJudgeThreshold,
            ),
          );
        }
      }
    } catch (error) {
      if (!judgeFailureLogged) {
        judgeFailureLogged = true;
        pi.logger.warn(`ViBoard: could not score the turn's await: ${messageOf(error)}`);
      }
    }
  };
  /**
   * Fire-and-forget telegraphic-nudge check for a committed body: detector gate, judge vote,
   * guard rate limit, and one pending tail note. Never blocks or alters the tool result.
   */
  const considerTelegraphic = (
    ctx: ExtensionContext,
    request: { threadId: string; text: string; cap?: number },
  ): void => {
    void (async () => {
      try {
        if (ctx.agent.kind !== "main" || sideTurnScope.getStore() === true) return;
        const assessment = detectTelegraphic(request.text, { cap: request.cap });
        if (!assessment.suspected) return;
        const { telegraphicNudge } = await knobsFor(ctx);
        if (!telegraphicNudge) return;
        if (!telegraphicGuard.allows(request.threadId, assessment.hash, Date.now())) return;
        let vote: JudgeVote | undefined;
        try {
          vote = await runSideTurn(() => telegraphicJudgeFor(ctx, telegraphicExcerpt(request.text)));
          telegraphicJudgeFailureLogged = false;
        } catch (error) {
          if (!telegraphicJudgeFailureLogged) {
            telegraphicJudgeFailureLogged = true;
            pi.logger.warn(`ViBoard: telegraphic judge failed: ${messageOf(error)}`);
          }
          return;
        }
        if (vote !== undefined) {
          recordDecision(
            ctx,
            request.threadId,
            "telegraphic",
            judgeDecisionText(
              "Does this message read as compressed notes",
              vote.verdict,
              vote.score,
              vote.threshold,
            ),
          );
        }
        if (vote?.verdict !== true) return;
        if (ctx.agent.kind !== "main" || !vibeActive(ctx)) return;
        const now = Date.now();
        if (!telegraphicGuard.allows(request.threadId, assessment.hash, now)) return;
        telegraphicGuard.commit(request.threadId, assessment.hash, now);
        pendingTelegraphicNote = { threadId: request.threadId, note: telegraphicNote(request.threadId) };
      } catch (error) {
        pi.logger.warn(`ViBoard: telegraphic check failed: ${messageOf(error)}`);
      }
    })();
  };

  const composerFor = async (ctx: ExtensionContext): Promise<ComposerSettings> => {
    try {
      return await (options.composer ?? readComposerSettings)(ctx.cwd);
    } catch (error) {
      pi.logger.warn(`ViBoard: could not read composer settings: ${messageOf(error)}`);
      return DEFAULT_COMPOSER_SETTINGS;
    }
  };
  const readGitSummary = async (cwd: string): Promise<BoardGit | null> => {
    try {
      const [head, status] = await Promise.all([
        pi.exec("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd, timeout: 2_000 }),
        pi.exec("git", ["status", "--porcelain"], { cwd, timeout: 2_000 }),
      ]);
      if (head.code !== 0 || status.code !== 0) return null;
      let staged = 0;
      let unstaged = 0;
      let untracked = 0;
      for (const line of status.stdout.split("\n")) {
        if (line.length < 2) continue;
        const x = line[0]!;
        const y = line[1]!;
        if (x === "?" && y === "?") {
          untracked += 1;
          continue;
        }
        if (x !== " ") staged += 1;
        if (y !== " ") unstaged += 1;
      }
      const branch = head.stdout.trim();
      return { branch: branch === "" || branch === "HEAD" ? null : branch, staged, unstaged, untracked };
    } catch {
      return null;
    }
  };
  const statusSettingsFor = async (ctx: ExtensionContext): Promise<StatusSettings> => {
    try {
      return await (options.statusSettings ?? readStatusSettings)(ctx.cwd);
    } catch (error) {
      pi.logger.warn(`ViBoard: could not read status settings: ${messageOf(error)}`);
      return DEFAULT_STATUS_SETTINGS;
    }
  };
  /** The host's own shimmer switch: off under reduced/no motion or a disabled style. */
  const shimmerModeFor = async (ctx: ExtensionContext): Promise<ShimmerMode | undefined> => {
    try {
      const settings = await Settings.loadReadOnly({ cwd: ctx.cwd });
      const mode = cfgDisplayShimmer.get(settings);
      return cfgTuiMotion.get(settings) === "full" && mode !== "disabled" ? mode : undefined;
    } catch {
      return "classic";
    }
  };
  const readStyleSettings = async (ctx: ExtensionContext): Promise<StyleSettings> => {
    const paths = styleFilePaths(ctx.cwd);
    try {
      for (const path of [paths.project, paths.user]) {
        invalidate(path);
        const text = await readFile(path);
        if (text !== null) return styleFrom(parseStyleYaml(text));
      }
    } catch (error) {
      pi.logger.warn(`ViBoard: could not read style settings: ${messageOf(error)}`);
    }
    return DEFAULT_STYLE_SETTINGS;
  };
  const styleFor = async (ctx: ExtensionContext): Promise<StyleSettings> => {
    try {
      return await (options.style ?? readStyleSettings)(ctx);
    } catch (error) {
      pi.logger.warn(`ViBoard: could not read style settings: ${messageOf(error)}`);
      return DEFAULT_STYLE_SETTINGS;
    }
  };
  const refreshGit = async (ctx: ExtensionContext): Promise<void> => {
    if (ctx.agent.kind !== "main" || !statusSettings.git.enabled) {
      gitFacts = null;
      return;
    }
    if (gitInFlight) {
      gitPending = true;
      return;
    }
    gitInFlight = true;
    const generation = ++gitGeneration;
    try {
      const summary = await readGitSummary(ctx.cwd);
      if (generation === gitGeneration) {
        gitFacts = summary;
        openView?.invalidate();
      }
    } finally {
      gitInFlight = false;
      if (gitPending) {
        gitPending = false;
        void refreshGit(ctx);
      }
    }
  };
  const advisorFor = options.advisor ?? ((): boolean => advisorConfigured());
  const activityFor = options.activity ?? ((): string | undefined => workingIntent);
  /** A throwing or blank source must never break a render: both mean "no sentence". */
  const activityNow = (): string | undefined => {
    try {
      const text = activityFor()?.trim();
      return text === undefined || text === "" ? undefined : text;
    } catch {
      return undefined;
    }
  };
  /**
   * Host's own idle oracle, capability guarded: a host that can miss a run's `agent_end`
   * still says when no turn is in flight, and that word outranks our stale run flags.
   */
  const idleHost = (ctx: ExtensionContext | undefined): boolean => {
    if (typeof ctx?.isIdle !== "function") return false;
    try {
      return ctx.isIdle();
    } catch {
      return false;
    }
  };
  /** The strip's thinking-level adapter shape, reused for a mirror's own handle. */
  type StripSession = {
    state: { model?: { thinking?: unknown; name?: string; id?: string } | undefined; messages: [] };
  };
  /**
   * The host's own thinking-effort word for a model and level. The extension API exposes the session's
   * concrete level only — no `isAutoThinking` or resolver — so auto mode reads as that level here; the
   * status strip still renders the host `⟳ auto` form if facts ever carry `auto`.
   */
  const thinkingWord = (model: StripSession["state"]["model"], level: unknown): string | undefined => {
    if (model?.thinking === undefined) return undefined;
    return typeof level === "string" && level !== "" ? level : "off";
  };
  const meterFactFields = (
    meter: HostMeterExtras | undefined,
  ): Pick<BoardStatusFacts, "compactionCount" | "pendingCompaction" | "speculationState"> => ({
    ...(meter !== undefined && meter.compactionCount > 0 ? { compactionCount: meter.compactionCount } : {}),
    ...(meter?.pendingCompaction === undefined ? {} : { pendingCompaction: meter.pendingCompaction }),
    ...(meter !== undefined && meter.speculationState !== "idle" ? { speculationState: meter.speculationState } : {}),
  });
  const statusFacts = (ctx: ExtensionContext): BoardStatusFacts => {
    const usage = ctx.sessionManager.getUsageStatistics();
    const context = ctx.getContextUsage?.();
    const model = ctx.model;
    const thinkingLevel = thinkingWord(model, pi.getThinkingLevel?.());
    return {
      cwd: ctx.cwd,
      model: model?.name ?? model?.id,
      thinkingLevel,
      contextPercent: context?.percent,
      contextTokens: context?.tokens,
      contextWindow: context?.contextWindow,
      ...compactionBoundaryFacts(context?.contextWindow),
      ...meterFactFields(meterByAgent.get(MAIN_METER_KEY)),
      usage,
      activeMs: activeMs + (activeSince === undefined ? 0 : Date.now() - activeSince),
      sessionName: ctx.sessionManager.getSessionName(),
      git: gitFacts,
      subscription: model ? ctx.modelRegistry.isUsingSubscription(model) : false,
      subagents: subagentCount(),
      advisor: advisorFor(),
      // The host's live intent sentence while a turn streams; its default label when there is none.
      // Its idle oracle wins over a stale run flag: the host can miss a run's `agent_end`.
      // Otherwise a tracked worker or a pending result delivery keeps the activity row out of bare idle.
      working: !idleHost(ctx) && feed.active ? (activityNow() ?? WORKING_LABEL) : workerPendingLabel(),
    };
  };
  const bump = (): void => {
    openView?.invalidate();
    // Re-evaluate the shimmer only when no tick is pending: an active clock re-checks itself.
    if (shimmerMode !== undefined && shimmerTimer === undefined && shimmerCtx !== undefined) armShimmer(shimmerCtx);
  };
  // Reply deadlines: one host timer for the earliest nudge, one anchor per thread. The timer is
  // bound to the context that armed it, because a later event's context cannot clear it.
  let deadlineTimer: { timer: Timer; ctx: ExtensionContext } | undefined;
  let deadlineCtx: ExtensionContext | undefined;
  /** Bumped on every arm, so a timer that still fires after being superseded is inert. */
  let deadlineGeneration = 0;
  /** The host's last streamed tool intent, i.e. the sentence its own working row shows. */
  let workingIntent: string | undefined;
  let deadlineConfig = deadlineConfigFor(DEFAULT_KNOBS);
  /** One anchor per thread; `nextAt` is the normal reminder, `hardAt` the no-delivery backstop. */
  interface DeadlineState {
    anchorAt: number;
    nextAt: number;
    hardAt: number;
    reminded: boolean;
  }
  const deadlineState = new Map<string, DeadlineState>();
  interface DeadlineWait {
    thread: Thread;
    state: DeadlineState;
    mode: DeadlineMode;
  }
  /** Both clocks restart from a reminder that reached the director: normal cadence and hard backstop. */
  const restartDeadlines = (state: DeadlineState, now: number): void => {
    state.reminded = true;
    state.nextAt =
      deadlineConfig.successiveMs > 0 ? now + deadlineConfig.successiveMs : Number.POSITIVE_INFINITY;
    state.hardAt = deadlineConfig.hardMs > 0 ? now + deadlineConfig.hardMs : Number.POSITIVE_INFINITY;
  };
  /** Open ask/plan threads the director owes an update, with anchors refreshed from the board. */
  const deadlineWaits = (config: DeadlineConfig): DeadlineWait[] => {
    const waits: DeadlineWait[] = [];
    const seen = new Set<string>();
    for (const thread of orderedOpenThreads(board)) {
      if (thread.kind === "irc" || thread.deadlineMuted === true || activeFormMessage(thread) !== undefined) continue;
      if (thread.budget !== undefined && budgetExhaustedNow(thread.id)) continue;
      // The opening message is the thread's own (title for `create`, director's question for `open`);
      // only a later operator reply means someone waits on the agent — a gate row is a record, not one.
      if (
        !thread.messages.some(
          (message, index) => index > 0 && message.author === "operator" && message.notice !== "gate",
        )
      ) {
        continue;
      }
      const last = lastReplyMessage(thread);
      // A director post speaks only for the turn that made it: once that turn ends, or any later turn
      // starts, the thread is settled and its backstop must not be re-anchored on the old post. The
      // host's idle oracle settles it even when a missed `agent_end` left `turnStartedAt` stale.
      // An explicit ctrl+t unmute keeps that settled wait on until muted or closed: it starts a
      // fresh initial wait when the unmute followed the post, and otherwise (or after a later
      // director post) re-anchors on the newer post at successive cadence. A settled thread has no
      // turn boundary, so its wait always delivers as a nudge, never a turn block.
      let anchorAt = last.at;
      let initialWait = last.author === "operator";
      let settledUnmute = false;
      if (last.author === "director") {
        const settled =
          (typeof deadlineCtx?.isIdle === "function" && deadlineCtx.isIdle()) ||
          !(turnStartedAt !== undefined && last.at >= turnStartedAt);
        if (settled) {
          const unmutedAt = thread.deadlineUnmutedAt;
          if (unmutedAt === undefined) continue;
          anchorAt = Math.max(unmutedAt, last.at);
          initialWait = last.at <= unmutedAt;
          settledUnmute = true;
        }
      }
      let state = deadlineState.get(thread.id);
      if (state?.anchorAt !== anchorAt) {
        const ms = initialWait && config.initialMs > 0 ? config.initialMs : config.successiveMs;
        state = {
          anchorAt,
          nextAt: ms > 0 ? anchorAt + ms : Number.POSITIVE_INFINITY,
          // The backstop counts from the anchor, like the normal deadline.
          hardAt: config.hardMs > 0 ? anchorAt + config.hardMs : Number.POSITIVE_INFINITY,
          reminded: false,
        };
        deadlineState.set(thread.id, state);
      }
      seen.add(thread.id);
      const initial = initialWait && config.initialMs > 0 && !state.reminded;
      waits.push({
        thread,
        state,
        mode: initial ? config.initialMode : settledUnmute ? "nudge" : config.successiveMode,
      });
    }
    for (const id of deadlineState.keys()) if (!seen.has(id)) deadlineState.delete(id);
    return waits;
  };
  /** One reminder row; a plan thread carries its stage so the nudge says what it waits on. */
  const deadlineItem = (thread: Thread, waitingMs: number): DeadlineItem => ({
    id: thread.id,
    title: thread.title,
    waitingMs,
    planStage: thread.kind === "plan" ? (thread.planStage ?? "drafting") : undefined,
  });
  /** Clear the armed timer through the exact context that armed it, and retire its generation. */
  const dropDeadlineTimer = (): void => {
    if (deadlineTimer !== undefined) deadlineTimer.ctx.clearTimer(deadlineTimer.timer);
    deadlineTimer = undefined;
    deadlineGeneration += 1;
  };
  const fireDeadlines = (generation: number): void => {
    // A superseded timer must not send a second aside or re-arm over the live schedule.
    if (generation !== deadlineGeneration) return;
    deadlineTimer = undefined;
    const now = Date.now();
    // One list for both kinds: a thread due on its own nudge and on the hard backstop gets one reminder.
    const due = deadlineWaits(deadlineConfig).filter(
      wait => (wait.mode === "nudge" && wait.state.nextAt <= now) || wait.state.hardAt <= now,
    );
    if (due.length === 0) {
      armDeadlines();
      return;
    }
    const items = due.map(({ thread, state }) => deadlineItem(thread, now - state.anchorAt));
    for (const { state } of due) restartDeadlines(state, now);
    void pi.sendUserMessage(deadlinePrompt(items), { deliverAs: "aside" }).catch((error: unknown) => {
      pi.logger.warn(`ViBoard: could not send the deadline reminder: ${messageOf(error)}`);
    });
    armDeadlines();
  };
  /** Recompute anchors and schedule the earliest reminder a nudge can deliver (turn-mode deadlines
   * need no timer of their own, but the hard backstop still does). */
  const armDeadlines = (config?: DeadlineConfig): void => {
    if (config) deadlineConfig = config;
    dropDeadlineTimer();
    const generation = deadlineGeneration;
    // The countdown tick rides the same deadline state, so this one hook covers every caller's change.
    armClock();
    const ctx = deadlineCtx;
    if (ctx === undefined) return;
    const now = Date.now();
    let next: number | undefined;
    for (const wait of deadlineWaits(deadlineConfig)) {
      // A turn-mode successive deadline speaks at the boundary; only the hard backstop arms a timer.
      const at = Math.min(wait.mode === "nudge" ? wait.state.nextAt : Number.POSITIVE_INFINITY, wait.state.hardAt);
      if (!Number.isFinite(at)) continue;
      if (next === undefined || at < next) next = at;
    }
    if (next === undefined) return;
    deadlineTimer = {
      timer: ctx.setTimeout(() => fireDeadlines(generation), Math.max(0, next - now)),
      ctx,
    };
  };
  /** Remove a thread from the latched turn deadline block, rebuilding it from the survivors. */
  const dropTurnDeadline = (threadId: string): void => {
    if (!turnDeadlines.some(item => item.id === threadId)) return;
    turnDeadlines = turnDeadlines.filter(item => item.id !== threadId);
    turnReminders = turnReminders.filter(
      reminder => !reminder.startsWith(`<system-reminder>\n${VIBE_DEADLINE_MARKER}`),
    );
    if (turnDeadlines.length > 0) turnReminders.push(deadlinePrompt(turnDeadlines));
  };
  /**
   * Drop a thread's latched reminders and its pending one-shots once the reason for them is gone
   * (a director row answers the reply, a close settles it), so the tail's next tool-loop request
   * stops repeating them.
   */
  const dropThreadReminders = (threadId: string, blocks: readonly (string | undefined)[]): void => {
    const stale = new Set(blocks);
    if (pendingAckThreadId === threadId) pendingAckThreadId = undefined;
    if (pendingPlanAck !== undefined && stale.has(pendingPlanAck)) pendingPlanAck = undefined;
    turnReminders = turnReminders.filter(reminder => !stale.has(reminder));
    dropTurnDeadline(threadId);
  };

  /**
   * A closed thread owes nothing: drop its one-shot ack, a plan ack already materialized for it, and
   * its deadline anchor. The caller's reload re-arms the timer.
   */
  const forgetClosedThread = (threadId: string): void => {
    dropThreadReminders(threadId, [
      threadAckPrompt(threadId),
      planAckPrompt(threadId, "execute"),
      planAckPrompt(threadId, "refine"),
    ]);
    deadlineState.delete(threadId);
    budgetNoticed.delete(threadId);
    telegraphicGuard.forgetThread(threadId);
    if (pendingTelegraphicNote?.threadId === threadId) pendingTelegraphicNote = undefined;
  };

  /** Read the knobs, then recompute; every board or turn change goes through here. */
  const reloadDeadlines = async (ctx: ExtensionContext): Promise<void> => {
    if (ctx.agent.kind !== "main") return;
    const knobs = await knobsFor(ctx);
    deadlineCtx = ctx;
    ircCtx = ctx;
    ircIdleMs = knobs.ircMirrorIdleSeconds * 1_000;
    // Re-arms the countdown tick too; an unchanged cadence keeps its running timer.
    armDeadlines(deadlineConfigFor(knobs));
  };
  let ircNameFailureLogged = false;
  const nameIrcThread = async (thread: Thread, briefing: string): Promise<string | undefined> => {
    const sideTurn = ircCtx?.runEphemeralTurn;
    if (!sideTurn) return undefined;
    try {
      const { replyText } = await runSideTurn(() => sideTurn({ promptText: ircTitlePrompt(briefing) }));
      const title = ircTitleFrom(replyText);
      if (title !== undefined) ircNameFailureLogged = false;
      return title;
    } catch (error) {
      if (!ircNameFailureLogged) {
        ircNameFailureLogged = true;
        pi.logger.warn(
          `ViBoard: could not name Worker thread ${thread.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return undefined;
    }
  };
  const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
  let ircLabelFailureLogged = false;
  /** Record an automatic name and apply it when the mirror is already open. */
  const applyAutoName = (runId: string, name: string | undefined, origin: "derived" | "model"): void => {
    autoNames.set(runId, { name, origin });
    if (irc.setAutoName(runId, name, origin)) bump();
  };
  /** Opt-in widget-model refinement of a WORKER card name; off calls no model at all. */
  const labelWorkerCard = async (ctx: ExtensionContext, runId: string, brief: string): Promise<void> => {
    try {
      const knobs = await knobsFor(ctx);
      if (!knobs.workerCardModelName) return;
      if (workerLabelsRequested.has(runId)) return;
      workerLabelsRequested.add(runId);
      const reply = await workerLabelFor(ctx, brief);
      const name = reply === undefined ? undefined : workerNameFromModelReply(reply);
      if (name === undefined) return;
      ircLabelFailureLogged = false;
      applyAutoName(runId, name, "model");
    } catch (error) {
      if (!ircLabelFailureLogged) {
        ircLabelFailureLogged = true;
        pi.logger.warn(`ViBoard: could not name Worker card ${runId}: ${messageOf(error)}`);
      }
    }
  };

  const irc = new IrcThreads({
    nextId: () => allocateThreadId(board),
    name: nameIrcThread,
    onBrief: (runId, brief) => {
      const ctx = ircCtx;
      if (ctx !== undefined) void labelWorkerCard(ctx, runId, brief);
    },
    changed: () => {
      runUsageReads.clear();
      bumpCardEpoch();
      bump();
      // A yield (or the event that unparks it) changes the sweep's cadence; nothing else does.
      if (countdownVisible() !== clockTicking) armClock();
    },
  });
  /**
   * Countdowns for every rendered thread in one deadline pass: board waits plus parked mirror
   * expiry. The board asks once per frame instead of running `deadlineWaits` per card.
   */
  const countdownMapFor = (): ReadonlyMap<string, number | undefined> => {
    const now = Date.now();
    const delays = new Map<string, number | undefined>();
    const waits = new Map<string, DeadlineWait>();
    for (const wait of deadlineWaits(deadlineConfig)) waits.set(wait.thread.id, wait);
    for (const thread of openThreads(board)) {
      const wait = waits.get(thread.id);
      if (wait === undefined) continue;
      const next = Math.min(wait.state.nextAt, wait.state.hardAt);
      delays.set(thread.id, Number.isFinite(next) ? Math.max(0, next - now) : undefined);
    }
    try {
      for (const thread of irc.threads()) {
        const parkedAt = irc.parkedAt(thread.id);
        if (parkedAt !== undefined && ircIdleMs > 0) {
          delays.set(thread.id, Math.max(0, parkedAt + ircIdleMs - now));
        }
      }
    } catch {
      // A missing registry read leaves mirror countdowns absent.
    }
    return delays;
  };
  /** Milliseconds until this thread's next reminder, normal or hard whichever is sooner; absent without one. */
  const updateCountdown = (threadId: string): number | undefined => countdownMapFor().get(threadId);
  /**
   * `ctrl+t`: mute or re-arm a board thread's automatic update countdown. The flag is an event, so
   * a reload keeps it; muting also drops its anchor and any latched turn deadline block naming it.
   */
  const toggleDeadlines = (threadId: string): boolean | undefined => {
    const thread = orderedOpenThreads(board).find(entry => entry.id === threadId && entry.kind !== "irc");
    if (thread === undefined) return undefined;
    const muted = thread.deadlineMuted !== true;
    const event = buildDeadlineEvent(thread.id, muted, Date.now());
    try {
      pi.appendEntry(EVENT_TYPE, event);
    } catch (error) {
      pi.logger.warn(
        `ViBoard: deadline toggle could not be saved (${messageOf(error)}); it may be missing after resume.`,
      );
    }
    applyEvent(board, event);
    if (muted) {
      dropTurnDeadline(thread.id);
      deadlineState.delete(thread.id);
    }
    armDeadlines();
    bump();
    return muted;
  };
  /**
   * `ctrl-u`: the same operator row and aside a review request gets, asking for a short update. The
   * stage stays put and nothing else is written to the thread; both deadline clocks restart as after
   * a nudge, anchored on the new row so the next reminder is the successive one, not a fresh initial.
   */
  const requestUpdate = (threadId: string): void => {
    const thread = orderedOpenThreads(board).find(entry => entry.id === threadId && entry.kind !== "irc");
    if (thread === undefined) return;
    const at = Date.now();
    const event = buildReplyEvent(thread.id, UPDATE_REQUEST_ROW, at, undefined, "update");
    try {
      pi.appendEntry(EVENT_TYPE, event);
    } catch (error) {
      pi.logger.warn(
        `ViBoard: update request could not be saved (${messageOf(error)}); it may be missing after resume.`,
      );
    }
    applyEvent(board, event);
    void pi.sendUserMessage(updateRequestPrompt(thread), { deliverAs: "aside" }).catch((error: unknown) => {
      pi.logger.warn(`ViBoard: could not ask for an update: ${messageOf(error)}`);
    });
    const state = deadlineState.get(thread.id) ?? {
      anchorAt: at,
      nextAt: Number.POSITIVE_INFINITY,
      hardAt: Number.POSITIVE_INFINITY,
      reminded: false,
    };
    // The appended row is the new anchor; without this the next read sees a fresh operator message
    // and arms the initial deadline again.
    state.anchorAt = at;
    restartDeadlines(state, at);
    deadlineState.set(thread.id, state);
    armDeadlines();
    bump();
  };
  const ircSessionFor =
    options.ircSession ??
    ((id: string): IrcSession | null => AgentRegistry.global().get(id)?.session ?? null);

  /** What a mirror's own handle can answer about its model, level, context and meter; every read guarded. */
  interface MirrorReading extends HostMeterExtras {
    model?: string;
    thinkingLevel?: string;
    percent?: number;
    tokens?: number;
    contextWindow?: number;
  }
  const EMPTY_METER: HostMeterExtras = { compactionCount: 0, speculationState: "idle" };
  const finite = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isFinite(value) ? value : undefined;
  const branchSourceFor = (handle: unknown): (() => readonly unknown[] | undefined) | undefined => {
    try {
      if (typeof handle !== "object" || handle === null) return undefined;
      const manager = Reflect.get(handle, "sessionManager");
      if (typeof manager !== "object" || manager === null) return undefined;
      const read = Reflect.get(manager, "getBranch");
      if (typeof read !== "function") return undefined;
      return () => Reflect.apply(read, manager, []) as readonly unknown[];
    } catch {
      return undefined;
    }
  };
  const readMirror = (handle: unknown, meter: HostMeterExtras = EMPTY_METER): MirrorReading => {
    try {
      if (typeof handle !== "object" || handle === null) return { ...EMPTY_METER };
      const model = Reflect.get(handle, "model") as StripSession["state"]["model"];
      const named = model?.name ?? model?.id;
      // The host's own word, same adapter as `statusFacts`: capability gate, `off` default.
      const thinkingLevel = thinkingWord(model, Reflect.get(handle, "thinkingLevel"));
      let context: { percent?: unknown; tokens?: unknown; contextWindow?: unknown } | undefined;
      const read = Reflect.get(handle, "getContextUsage");
      if (typeof read === "function") context = Reflect.apply(read, handle, []) as typeof context;
      return {
        ...meter,
        model: typeof named === "string" && named !== "" ? named : undefined,
        thinkingLevel,
        percent: finite(context?.percent),
        tokens: finite(context?.tokens),
        contextWindow: finite(context?.contextWindow),
      };
    } catch {
      // A parked or replaced worker's handle throws on every read; the caller falls back to nothing.
      return { ...EMPTY_METER };
    }
  };
  /**
   * The selected mirror's own model, level, context, meter and activity reading over the session's
   * other facts. Name, git, spend, and the rest stay the session's own; no director context or meter
   * field leaks through when the worker lacks a reading.
   * A non-mirror thread, a pruned mirror, or a handle that throws all read as `undefined`.
   */
  const mirrorFacts = (threadId: string, ctx: ExtensionContext): BoardStatusFacts | undefined => {
    if (!irc.has(threadId)) return undefined;
    const runId = irc.runId(threadId);
    if (runId === undefined) return undefined;
    let handle: unknown;
    try {
      handle = ircSessionFor(runId);
    } catch {
      return undefined;
    }
    if (handle === null || handle === undefined) return undefined;
    // The render path reads the warmed meter cache; only a cold entry reads the handle's meter once.
    let meter = meterByAgent.get(runId);
    if (meter === undefined) {
      meter = readAgentMeter(handle, branchSourceFor(handle));
      meterByAgent.set(runId, meter);
    }
    const reading = readMirror(handle, meter);
    const base = statusFacts(ctx);
    const {
      model: _model,
      thinkingLevel: _thinkingLevel,
      contextPercent: _contextPercent,
      contextTokens: _contextTokens,
      contextWindow: _contextWindow,
      compactionPercent: _compactionPercent,
      speculationPercent: _speculationPercent,
      compactionCount: _compactionCount,
      pendingCompaction: _pendingCompaction,
      speculationState: _speculationState,
      working: _working,
      ...rest
    } = base;
    return {
      ...rest,
      model: reading.model,
      thinkingLevel: reading.thinkingLevel,
      contextPercent: reading.percent,
      contextTokens: reading.tokens,
      contextWindow: reading.contextWindow,
      ...compactionBoundaryFacts(reading.contextWindow, handle as BoundarySession),
      ...meterFactFields(meter),
      working: runActivity(runId),
    };
  };

  const samePendingCompaction = (left: HostPendingCompaction | undefined, right: HostPendingCompaction | undefined): boolean =>
    left === right ||
    (left !== undefined &&
      right !== undefined &&
      left.method === right.method &&
      left.reason === right.reason &&
      left.targetTokens === right.targetTokens);
  const sameMeter = (left: HostMeterExtras | undefined, right: HostMeterExtras): boolean => {
    if (left === undefined) {
      return (
        right.compactionCount === 0 &&
        right.speculationState === "idle" &&
        right.pendingCompaction === undefined
      );
    }
    return (
      left.compactionCount === right.compactionCount &&
      left.speculationState === right.speculationState &&
      samePendingCompaction(left.pendingCompaction, right.pendingCompaction)
    );
  };

  /**
   * Refresh the main and live-mirror meter entries; bump the board only when a field changed.
   * Missing or throwing handles write neutral entries so a gone worker never borrows the director.
   */
  const refreshMeterExtras = (ctx: ExtensionContext): void => {
    if (ctx.agent.kind !== "main" || openView === undefined) return;
    let changed = false;
    const apply = (key: string, meter: HostMeterExtras): void => {
      const previous = meterByAgent.get(key);
      if (sameMeter(previous, meter)) return;
      changed = true;
      meterByAgent.set(key, meter);
    };
    let mainHandle: unknown;
    try {
      mainHandle = localMainSession();
    } catch {
      mainHandle = undefined;
    }
    const mainBranch = () => getBranchView(ctx);
    apply(MAIN_METER_KEY, readAgentMeter(mainHandle, mainBranch));
    const live = new Set<string>();
    let threads: Thread[] = [];
    try {
      threads = irc.threads();
    } catch {
      threads = [];
    }
    for (const thread of threads) {
      const runId = irc.runId(thread.id);
      if (runId === undefined) continue;
      live.add(runId);
      let handle: unknown;
      try {
        handle = ircSessionFor(runId);
      } catch {
        handle = undefined;
      }
      apply(runId, readAgentMeter(handle, branchSourceFor(handle)));
    }
    for (const key of [...meterByAgent.keys()]) {
      if (key === MAIN_METER_KEY || live.has(key)) continue;
      meterByAgent.delete(key);
      changed = true;
    }
    if (changed) bump();
  };

  const viewedMeter = (): HostMeterExtras | undefined => {
    if (openView === undefined) return undefined;
    const selected = openView.selectedThreadId;
    if (selected !== undefined) {
      const runId = irc.runId(selected);
      if (runId !== undefined) return meterByAgent.get(runId);
      if (irc.has(selected)) return undefined;
    }
    return meterByAgent.get(MAIN_METER_KEY);
  };

  let cancelCompactionWarned = false;
  /** Cancel the viewed handle's queued cold compaction, refresh its meter entry, and repaint. */
  const cancelPendingCompactionFor = (ctx: ExtensionContext, threadId: string): void => {
    let handle: unknown;
    try {
      if (irc.has(threadId)) {
        const runId = irc.runId(threadId);
        handle = runId === undefined ? undefined : ircSessionFor(runId);
      } else {
        handle = localMainSession();
      }
    } catch {
      handle = undefined;
    }
    if (handle === null || handle === undefined) return;
    let cancelled: boolean | undefined;
    try {
      cancelled = cancelPendingColdCompaction(handle);
    } catch (error) {
      if (!cancelCompactionWarned) {
        cancelCompactionWarned = true;
        pi.logger.warn(`ViBoard: could not cancel the queued compaction (${messageOf(error)}).`);
      }
      return;
    }
    if (cancelled === undefined) return;
    refreshMeterExtras(ctx);
    if (cancelled) bump();
  };

  /**
   * Card spend. No host payload carries cost: the lifecycle frames have no usage at any status and
   * a `vibe_spawn` leaves no `task` result behind, so a run's number is read from its own session's
   * usage index through the registry handle. That handle is not an extension contract, so every
   * read is guarded and a missing, parked, or throwing handle simply reads as no number.
   */
  /** Run id → the board thread its brief named; `null` when the brief named none, or the branch switched since. */
  const runThread = new Map<string, string | null>();
  /** Inverse of `runThread`: board thread id → the live run ids bound to it (O(1) per-thread spend scans). */
  const runsByThread = new Map<string, Set<string>>();
  const setRunThread = (runId: string, threadId: string | null): void => {
    const prior = runThread.get(runId);
    if (prior !== undefined && prior !== null) {
      const bound = runsByThread.get(prior);
      if (bound !== undefined) {
        bound.delete(runId);
        if (bound.size === 0) runsByThread.delete(prior);
      }
    }
    runThread.set(runId, threadId);
    if (threadId === null) return;
    const bound = runsByThread.get(threadId);
    if (bound !== undefined) bound.add(runId);
    else runsByThread.set(threadId, new Set([runId]));
  };
  /** Synchronous-frame run usage reads, so one card frame reads each run's registry handle once. */
  const runUsageReads = new Map<string, ThreadSpend | undefined>();
  let runUsageReadsScheduled = false;
  /** Run id → which spawn tool produced it, so Oversight counts only detached `spawn` runs. */
  const runSource = new Map<string, "task" | "spawn">();
  /** Run id → spend already folded into `board.spend`, so a later turn of that run adds only its delta. */
  const foldedSpend = new Map<string, ThreadSpend>();
  /** Run id → last full spend read for it; keeps the total once the registry drops the run. */
  const runUsage = new Map<string, ThreadSpend>();
  /** Tool call id → the briefs that spawned it, paired by index with the result's run ids. */
  const spawnBriefs = new Map<string, string[]>();
  /** Tool call id → the director-supplied names, paired like the briefs; absent means a generated id. */
  const spawnNames = new Map<string, Array<string | undefined>>();
  /** Run ids the director did not name, so their host-generated default never becomes the card name. */
  const generatedRuns = new Set<string>();
  /** Run ids whose director-supplied name was positively observed in a spawn call. */
  const namedRuns = new Set<string>();
  /** Run id → the automatic card name already computed for it (brief-derived or widget-model). */
  const autoNames = new Map<string, { name?: string; origin: "derived" | "model" }>();
  /** Run ids whose opt-in widget-model naming was already requested, so a brief never asks twice. */
  const workerLabelsRequested = new Set<string>();
  /** Run id → the unapproved plan thread its marked brief named; that run's own session is watched. */
  const gateRuns = new Map<string, string>();
  /** Runs already recorded for writable activity before the plan decision; one row per run. */
  const gateFlagged = new Set<string>();
  /** Run id → the gate watcher's unsubscribe, dropped on reload or the registry's removal. */
  const gateSubscriptions = new Map<string, () => void>();
  /** Run id → its spawning run, so a grandchild inherits its ancestor's plan. */
  const gateParents = new Map<string, string | undefined>();
  /** Drop every plan-gate binding for one run: unsubscribe its watcher and forget its state. */
  const dropGateRun = (runId: string): void => {
    gateSubscriptions.get(runId)?.();
    gateSubscriptions.delete(runId);
    gateRuns.delete(runId);
    gateParents.delete(runId);
    gateFlagged.delete(runId);
  };
  /** Plan bindings a subagent learned locally, before main's snapshot catches up. */
  const localPlanBindings = new Map<string, string>();
  /** Plan slugs a worker read before it knew the thread id; the snapshot resolves them. */
  const localPlanSlugs = new Set<string>();
  /** `vibe_send` target by tool call id, so its end event can inspect the target transcript. */
  const sendTargets = new Map<string, string>();
  /** The main extension owns the published snapshot; worker factories only read it. */
  let planGateIsMain = false;
  let planGateRootId: string = MAIN_AGENT_ID;
  let planGateLocalRoot: string | undefined;
  let planGateCwd: string | undefined;
  let planGateSignature = "";
  /** Main's vibe state at the last publish, so a worker can tell whether it is a vibe worker. */
  let planGateVibe = false;
  let planGateEventSnapshot: PlanGateSnapshot | undefined;
  let planGateQueried = false;
  /** Turn-1 latch of whether this subagent is a vibe worker; keeps its prompt bytes stable. */
  let subagentVibeWorker: boolean | undefined;
  /** Turn-1 latch of compact mode for this subagent, resolved with the worker latch. */
  let subagentCompact: boolean | undefined;
  const planGateBusUnsubs: Array<() => void> = [];

  const localRootFor = (ctx: ExtensionContext): string => resolveLocalRoot(ctx.localProtocolOptions ?? {});

  const textField = (value: unknown, key: string): string | undefined => {
    if (typeof value !== "object" || value === null) return undefined;
    const text = Reflect.get(value, key);
    return typeof text === "string" && text !== "" ? text : undefined;
  };

  /**
   * A run's own activity line for its mirror: the registry's last intent, the same `Working…`
   * fallback the session path uses, and nothing once it stops — a parked, missing, or throwing
   * handle means no line, never the session's.
   */
  const runActivity = (runId: string): string | undefined => {
    try {
      const ref = AgentRegistry.global().get(runId);
      if (ref?.status !== "running") return undefined;
      const activity = typeof ref.activity === "string" ? ref.activity.trim() : "";
      return activity === "" ? WORKING_LABEL : activity;
    } catch {
      return undefined;
    }
  };

  const readRunUsage = (id: string): ThreadSpend | undefined => {
    if (runUsageReads.has(id)) return runUsageReads.get(id);
    let spend: ThreadSpend | undefined;
    try {
      const usage = AgentRegistry.global().get(id)?.session?.sessionManager.getUsageStatistics();
      if (usage !== undefined && usage !== null) {
        const cost = usage.cost;
        if (typeof cost === "number" && Number.isFinite(cost) && cost >= 0) {
          spend = { tokens: billableTokens(usage), cost };
          runUsage.set(id, spend);
        } else spend = runUsage.get(id);
      } else spend = runUsage.get(id);
    } catch {
      spend = runUsage.get(id);
    }
    runUsageReads.set(id, spend);
    if (!runUsageReadsScheduled) {
      runUsageReadsScheduled = true;
      queueMicrotask(() => {
        runUsageReadsScheduled = false;
        runUsageReads.clear();
      });
    }
    return spend;
  };

  /** The thread a brief serves: its own marker, else the plan marker the plan hook already parses. */
  const briefThread = (brief: string): string | null => {
    const id = matchPlanMarker(brief)?.threadId ?? matchThreadMarker(brief);
    return id !== undefined && board.threads.has(id) ? id : null;
  };

  /** Every brief a spawn call carries, in the order its results name the runs. */
  const spawnBriefList = (toolName: string, args: unknown): string[] => {
    if (toolName === "vibe_spawn") {
      const prompt = textField(args, "prompt");
      return prompt === undefined ? [] : [prompt];
    }
    if (toolName === "viboard_spawn") {
      const task = textField(args, "task");
      return task === undefined ? [] : [task];
    }
    if (toolName !== "task") return [];
    const tasks = typeof args === "object" && args !== null ? Reflect.get(args, "tasks") : undefined;
    if (Array.isArray(tasks)) {
      return tasks.flatMap(item => {
        const task = textField(item, "task");
        return task === undefined ? [] : [task];
      });
    }
    const single = textField(args, "task");
    return single === undefined ? [] : [single];
  };

  /** The director-supplied names of a spawn call, paired by index with {@link spawnBriefList}. */
  const spawnNameList = (toolName: string, args: unknown): Array<string | undefined> => {
    if (toolName === "vibe_spawn") return [textField(args, "name")];
    if (toolName === "viboard_spawn") return [textField(args, "name")];
    if (toolName !== "task") return [];
    const tasks = typeof args === "object" && args !== null ? Reflect.get(args, "tasks") : undefined;
    if (Array.isArray(tasks)) {
      return tasks.flatMap(item => (textField(item, "task") === undefined ? [] : [textField(item, "name")]));
    }
    return textField(args, "task") === undefined ? [] : [textField(args, "name")];
  };

  /** Every run a spawn result names: `vibe_spawn` reports `details.spawned.id`, `task` its results. */
  const spawnRunIds = (result: unknown): string[] => {
    if (typeof result !== "object" || result === null) return [];
    const details = Reflect.get(result, "details");
    if (typeof details !== "object" || details === null) return [];
    const spawned = textField(Reflect.get(details, "spawned"), "id");
    if (spawned !== undefined) return [spawned];
    const worker = textField(Reflect.get(details, "worker"), "id");
    if (worker !== undefined) return [worker];
    const results = Reflect.get(details, "results");
    if (!Array.isArray(results)) return [];
    return results.flatMap(item => {
      const id = textField(item, "id");
      return id === undefined ? [] : [id];
    });
  };

  /** An unapproved, open plan thread on this board, or undefined so nothing is watched. */
  const unapprovedPlan = (threadId: string): Thread | undefined => {
    const thread = board.threads.get(threadId);
    return thread?.kind === "plan" && thread.status === "open" && thread.planStage !== "approved" ? thread : undefined;
  };

  /** The unapproved plan threads a worker can be matched against. */
  const planGatePlans = (): PlanGatePlan[] => {
    if (!planGateIsMain) return [];
    const plans: PlanGatePlan[] = [];
    for (const thread of orderedOpenThreads(board)) {
      if (thread.kind !== "plan" || thread.status !== "open" || thread.planStage === "approved") continue;
      const planPath = thread.planPath ?? "";
      const resolved =
        planPath.startsWith("local://") && planGateLocalRoot !== undefined
          ? path.resolve(planGateLocalRoot, planPath.slice("local://".length))
          : undefined;
      plans.push({
        id: thread.id,
        slug: planSlug(planPath) ?? "",
        title: thread.title,
        planPath,
        ...(resolved !== undefined && planGateLocalRoot !== undefined && pathInsideLocalRoot(resolved, planGateLocalRoot)
          ? { resolvedPlanPath: resolved }
          : {}),
      });
    }
    return plans;
  };

  /** Publish the snapshot workers read: plans, their sandbox root, and every bound run. */
  const publishPlanGate = (ctx?: ExtensionContext, force = false): void => {
    if (!planGateIsMain) return;
    if (ctx !== undefined) {
      planGateRootId = ctx.agent.id;
      planGateCwd = ctx.cwd;
      planGateLocalRoot = localRootFor(ctx);
      planGateVibe = vibeActive(ctx);
    }
    if (planGateLocalRoot === undefined) return;
    const snapshot: PlanGateSnapshot = {
      plans: planGatePlans(),
      localRoot: planGateLocalRoot,
      runs: [...gateRuns].map(([runId, threadId]) => {
        const parentRunId = gateParents.get(runId);
        return { runId, threadId, ...(parentRunId === undefined ? {} : { parentRunId }) };
      }),
      vibe: planGateVibe,
    };
    const signature = JSON.stringify(snapshot);
    if (!force && signature === planGateSignature) return;
    planGateSignature = signature;
    planGateMap().set(planGateRootId, snapshot);
    try {
      pi.events.emit(PLAN_GATE_CHANNEL, snapshot);
    } catch (error) {
      pi.logger.warn(`ViBoard: could not publish the plan gate snapshot: ${messageOf(error)}`);
    }
  };

  /** Drop bindings whose plan was approved or closed, then publish the new snapshot. */
  const syncPlanGate = (ctx?: ExtensionContext): void => {
    if (!planGateIsMain) return;
    for (const [runId, threadId] of [...gateRuns]) {
      if (unapprovedPlan(threadId) !== undefined) continue;
      dropGateRun(runId);
    }
    publishPlanGate(ctx);
  };

  /** One notice row per run, whichever layer saw the write first. */
  const noteGate = (runId: string, threadId: string): void => {
    if (gateFlagged.has(runId)) return;
    if (unapprovedPlan(threadId) === undefined) return;
    gateFlagged.add(runId);
    const who = sanitizeText(runId).replace(/\s+/g, " ").trim() || "a worker";
    const event = buildReplyEvent(threadId, `worker ${who} made changes before the plan decision`, Date.now(), undefined, "gate");
    try {
      pi.appendEntry(EVENT_TYPE, event);
    } catch (error) {
      pi.logger.warn(`ViBoard: could not record the plan gate row for run ${runId}: ${messageOf(error)}`);
    }
    applyEvent(board, event);
    bump();
  };

  /** Anchor a raw tool path to `base` without lexical normalization, so the guard expands symlinks first. */
  function gateTargetPath(base: string, raw: string): string {
    if (path.isAbsolute(raw)) return raw;
    return `${base}${path.sep}${raw}`;
  }

  /** Resolve a write target against the published root; undefined means it could not be proved inside. */
  const planGateTarget = (raw: string): string | undefined => {
    if (planGateLocalRoot === undefined || planGateCwd === undefined) return undefined;
    if (raw.startsWith("local://")) {
      const target = path.resolve(planGateLocalRoot, raw.slice("local://".length));
      return pathInsideLocalRoot(target, planGateLocalRoot) ? target : undefined;
    }
    if (raw.startsWith("file://")) {
      try {
        return fileURLToPath(raw);
      } catch {
        return undefined;
      }
    }
    return gateTargetPath(planGateCwd, raw);
  };

  const writesOnlyLocal = (writes: readonly PlanGateWrite[]): boolean =>
    writes.length > 0 &&
    writes.every(write => {
      const target = planGateTarget(write.path);
      return target !== undefined && planGateLocalRoot !== undefined && pathInsideLocalRoot(target, planGateLocalRoot);
    });

  /**
   * The gate's notice half: the first working-tree write from a bound run, or the first command
   * run while command tools are gated, becomes one row. A plan-file write inside `local://` is
   * drafting, not implementation, so it never counts.
   */
  const noteGateWrite = (runId: string, toolName: string, args?: unknown): void => {
    const kind = planGateToolKind(toolName);
    if (kind === undefined) return;
    const threadId = gateRuns.get(runId);
    if (threadId === undefined) return;
    if (kind === "command") {
      if (!planGateShellKnob) return;
      noteGate(runId, threadId);
      return;
    }
    if (args !== undefined) {
      const writes = planGateWrites(toolName, args);
      if (writes !== undefined && (writesOnlyLocal(writes) || planGateMessageWrite(toolName, writes))) return;
    }
    noteGate(runId, threadId);
  };

  /** Watch a bound run's own session; a missing, parked, or throwing handle just means no watch. */
  const watchGateRun = (runId: string, threadId: string): void => {
    if (gateRuns.has(runId)) return;
    gateRuns.set(runId, threadId);
    try {
      const session = ircSessionFor(runId);
      if (session === null || session === undefined) return;
      const unsubscribe = session.subscribe(event => {
        try {
          if (typeof event !== "object" || event === null) return;
          if (Reflect.get(event, "type") !== "tool_execution_start") return;
          const toolName = Reflect.get(event, "toolName");
          if (typeof toolName === "string") noteGateWrite(runId, toolName, Reflect.get(event, "args"));
        } catch (error) {
          pi.logger.warn(`ViBoard: could not check run ${runId} against the plan gate: ${messageOf(error)}`);
        }
      });
      if (typeof unsubscribe === "function") gateSubscriptions.set(runId, unsubscribe);
    } catch (error) {
      pi.logger.warn(`ViBoard: could not watch run ${runId} for the plan gate: ${messageOf(error)}`);
    }
  };

  /** Bind a run to an unapproved plan; a rebind drops the old watcher first. */
  const bindPlanRun = (runId: string, threadId: string, parentRunId?: string): void => {
    if (unapprovedPlan(threadId) === undefined) return;
    const existing = gateRuns.get(runId);
    if (existing !== undefined && existing !== threadId) dropGateRun(runId);
    watchGateRun(runId, threadId);
    if (parentRunId === undefined) gateParents.delete(runId);
    else gateParents.set(runId, parentRunId);
    publishPlanGate();
  };

  /** A steered run whose transcript names an unapproved plan is bound even when the send text was vague. */
  const bindPlanFromSession = (runId: string): void => {
    const session = AgentRegistry.global().get(runId)?.session;
    if (session === null || session === undefined) return;
    const messages = Reflect.get(session, "messages");
    if (messages === undefined) return;
    let text: string | undefined;
    try {
      text = JSON.stringify(messages);
    } catch {
      return;
    }
    if (text === undefined) return;
    for (const plan of planGatePlans()) {
      if (
        (plan.planPath !== "" && text.includes(plan.planPath)) ||
        (plan.resolvedPlanPath !== undefined && text.includes(plan.resolvedPlanPath))
      ) {
        bindPlanRun(runId, plan.id);
        return;
      }
    }
  };

  /** The root agent id a subagent's snapshot is published under. */
  const gateRootId = (ctx: ExtensionContext): string => {
    let id = ctx.agent.id;
    const seen = new Set<string>();
    for (;;) {
      if (seen.has(id)) return id;
      seen.add(id);
      const parent = AgentRegistry.global().get(id)?.parentId;
      if (parent === undefined) return id;
      id = parent;
    }
  };

  /**
   * The snapshot a worker uses: main's global entry, a snapshot naming it or an ancestor, or the
   * last frame from the event bus. A worker thread asks once when none is visible.
   */
  const currentPlanGateSnapshot = (ctx: ExtensionContext): PlanGateSnapshot | undefined => {
    const rootId = gateRootId(ctx);
    const global = planGateMap();
    const direct = global.get(rootId);
    if (direct !== undefined) return direct;
    let ancestor = ctx.agent.parentId;
    const seenAncestors = new Set<string>();
    while (ancestor !== undefined && !seenAncestors.has(ancestor)) {
      seenAncestors.add(ancestor);
      const snapshot = global.get(ancestor);
      if (snapshot !== undefined) return snapshot;
      ancestor = AgentRegistry.global().get(ancestor)?.parentId;
    }
    const runIds = new Set([ctx.agent.id, ctx.agent.parentId].filter((id): id is string => id !== undefined));
    for (const snapshot of global.values()) {
      if (
        snapshot.runs.some(run => runIds.has(run.runId)) ||
        snapshot.localRoot === localRootFor(ctx)
      ) {
        return snapshot;
      }
    }
    const eventSnapshot = planGateEventSnapshot;
    if (
      eventSnapshot !== undefined &&
      (eventSnapshot.runs.some(run => runIds.has(run.runId)) || eventSnapshot.localRoot === localRootFor(ctx))
    ) {
      return eventSnapshot;
    }
    if (!planGateQueried) {
      planGateQueried = true;
      try {
        pi.events.emit(PLAN_GATE_QUERY, { rootId });
      } catch {
        // A closed bus is not a gate failure; the worker simply keeps its local binding.
      }
    }
    return planGateEventSnapshot;
  };

  /** Record a binding the worker found itself and tell main, so the watcher and notice exist. */
  const bindLocalPlan = (ctx: ExtensionContext, plan: { id: string; slug?: string }): void => {
    if (ctx.agent.kind !== "sub" || localPlanBindings.has(plan.id)) return;
    localPlanBindings.set(plan.id, plan.slug ?? "");
    try {
      pi.events.emit(PLAN_GATE_BIND, {
        runId: ctx.agent.id,
        threadId: plan.id,
        ...(ctx.agent.parentId === undefined ? {} : { parentRunId: ctx.agent.parentId }),
      });
    } catch {
      // The local binding still blocks this worker; main may catch up from its own spawn hook.
    }
  };

  const bindPlanFromText = (ctx: ExtensionContext, text: string): void => {
    if (ctx.agent.kind !== "sub") return;
    const snapshot = currentPlanGateSnapshot(ctx);
    if (snapshot !== undefined) {
      const plan = matchPlanAdjacency(text, snapshot.plans);
      if (plan !== undefined) bindLocalPlan(ctx, plan);
      return;
    }
    const marker = matchPlanMarker(text);
    if (marker !== undefined) bindLocalPlan(ctx, { id: marker.threadId, slug: marker.slug });
  };

  /** The plan file a read names, by its local URL, resolved path, or a marker-bound slug. */
  const planFileMatches = (ctx: ExtensionContext, target: string, plan: PlanGatePlan): boolean => {
    for (const candidate of [plan.planPath, plan.resolvedPlanPath]) {
      if (candidate === undefined || candidate === "") continue;
      if (target === candidate || target.startsWith(`${candidate}:`) || target.startsWith(`${candidate}#`)) return true;
    }
    if (plan.resolvedPlanPath !== undefined) {
      let resolved: string | undefined;
      if (target.startsWith("local://") && ctx.localProtocolOptions !== undefined) {
        try {
          resolved = resolveLocalUrlToPath(target, ctx.localProtocolOptions);
        } catch {
          resolved = undefined;
        }
      } else resolved = path.resolve(ctx.cwd, target);
      if (resolved === plan.resolvedPlanPath) return true;
    }
    return false;
  };

  const planSlugFromTarget = (target: string): string | undefined =>
    /^local:\/\/([A-Za-z0-9_-]{1,64})-plan\.md(?:[:#].*)?$/.exec(target)?.[1];

  const bindPlanFromRead = (ctx: ExtensionContext, input: unknown): void => {
    if (ctx.agent.kind !== "sub") return;
    const target = textField(input, "path");
    if (target === undefined) return;
    const snapshot = currentPlanGateSnapshot(ctx);
    if (snapshot !== undefined) {
      const plan = snapshot.plans.find(candidate => planFileMatches(ctx, target, candidate));
      if (plan !== undefined) bindLocalPlan(ctx, plan);
      return;
    }
    const slug = planSlugFromTarget(target);
    if (slug === undefined) return;
    localPlanSlugs.add(slug);
    try {
      pi.events.emit(PLAN_GATE_BIND, {
        runId: ctx.agent.id,
        slug,
        ...(ctx.agent.parentId === undefined ? {} : { parentRunId: ctx.agent.parentId }),
      });
    } catch {
      // The slug stays local; the next snapshot or edit resolves it.
    }
  };

  /** The plan this worker is bound to: its own find, a bound run, or a bound ancestor. */
  const boundPlan = (ctx: ExtensionContext): { id: string; slug?: string } | undefined => {
    if (localPlanSlugs.size > 0) {
      const snapshot = currentPlanGateSnapshot(ctx);
      for (const slug of [...localPlanSlugs]) {
        const plan = snapshot?.plans.find(candidate => candidate.slug === slug);
        if (plan !== undefined) {
          localPlanBindings.set(plan.id, plan.slug);
          localPlanSlugs.delete(slug);
          return plan;
        }
        if (snapshot !== undefined) localPlanSlugs.delete(slug);
        else return { id: "?", slug };
      }
    }
    const localSnapshot = currentPlanGateSnapshot(ctx);
    for (const [id, slug] of [...localPlanBindings]) {
      if (localSnapshot !== undefined) {
        const plan = localSnapshot.plans.find(candidate => candidate.id === id);
        if (plan !== undefined) return plan;
        localPlanBindings.delete(id);
      } else return { id, ...(slug === "" ? {} : { slug }) };
    }
    const snapshot = localSnapshot ?? currentPlanGateSnapshot(ctx);
    if (snapshot === undefined) return undefined;
    const runIds = [ctx.agent.id, ctx.agent.parentId].filter((id): id is string => id !== undefined);
    for (const runId of runIds) {
      const run = snapshot.runs.find(candidate => candidate.runId === runId);
      if (run === undefined) continue;
      const plan = snapshot.plans.find(candidate => candidate.id === run.threadId);
      if (plan !== undefined) return plan;
    }
    let parent = ctx.agent.parentId;
    const seen = new Set<string>();
    while (parent !== undefined && !seen.has(parent)) {
      seen.add(parent);
      const run = snapshot.runs.find(candidate => candidate.runId === parent);
      if (run !== undefined) {
        const plan = snapshot.plans.find(candidate => candidate.id === run.threadId);
        if (plan !== undefined) return plan;
      }
      parent = run?.parentRunId ?? AgentRegistry.global().get(parent)?.parentId;
    }
    return undefined;
  };

  const resolveGateTarget = (ctx: ExtensionContext, raw: string): string | undefined => {
    if (raw.startsWith("local://")) {
      try {
        return resolveLocalUrlToPath(raw, ctx.localProtocolOptions ?? {});
      } catch {
        return undefined;
      }
    }
    if (raw.startsWith("file://")) {
      try {
        return fileURLToPath(raw);
      } catch {
        return undefined;
      }
    }
    return gateTargetPath(ctx.cwd, raw);
  };

  const writesInsideLocal = (ctx: ExtensionContext, writes: readonly PlanGateWrite[]): boolean => {
    const root = localRootFor(ctx);
    return (
      writes.length > 0 &&
      writes.every(write => {
        const target = resolveGateTarget(ctx, write.path);
        return target !== undefined && pathInsideLocalRoot(target, root);
      })
    );
  };

  // The event bus is the transport between a main session and a worker thread that does not share
  // its globalThis; the global map above is the same-thread fast path.
  planGateBusUnsubs.push(
    pi.events.on(PLAN_GATE_CHANNEL, data => {
      if (isPlanGateSnapshot(data)) planGateEventSnapshot = data;
    }),
    pi.events.on(PLAN_GATE_QUERY, data => {
      if (!planGateIsMain) return;
      const rootId = textField(data, "rootId");
      if (rootId !== undefined && rootId !== planGateRootId) return;
      publishPlanGate(undefined, true);
    }),
    pi.events.on(PLAN_GATE_BIND, data => {
      if (!planGateIsMain) return;
      const runId = textField(data, "runId");
      const slug = textField(data, "slug");
      const threadId =
        textField(data, "threadId") ??
        (slug === undefined ? undefined : planGatePlans().find(plan => plan.slug === slug)?.id);
      if (runId === undefined || threadId === undefined) return;
      bindPlanRun(runId, threadId, textField(data, "parentRunId"));
    }),
    pi.events.on(PLAN_GATE_BLOCK, data => {
      if (!planGateIsMain) return;
      const runId = textField(data, "runId");
      const threadId = textField(data, "threadId");
      if (runId === undefined || threadId === undefined || unapprovedPlan(threadId) === undefined) return;
      watchGateRun(runId, threadId);
      const parentRunId = textField(data, "parentRunId");
      if (parentRunId !== undefined) gateParents.set(runId, parentRunId);
      noteGate(runId, threadId);
      publishPlanGate();
    }),
  );

  /** One resolved-or-not tool call slot inside an assistant call, for per-thread attribution. */
  interface TurnToolSlot {
    toolCallId?: string;
    toolName: string;
    args?: unknown;
    threadId?: string | null;
  }
  interface TurnAssistantCall {
    tokens: number;
    cost: number;
    slots: TurnToolSlot[];
  }
  // shortcut: in-flight tail memory-only, upgrade if crash-loss needs recovery
  let turnCalls: TurnAssistantCall[] = [];
  let turnTouched = new Set<string>();
  /** Bumped on every turn-ledger mutation so `allocateTurnCalls()` runs once per version, not per card. */
  let turnLedgerVersion = 0;
  let turnLedgerCache:
    | { version: number; allocations: Map<string, ThreadSpend> }
    | undefined;
  const touchTurnLedger = (): void => {
    turnLedgerVersion += 1;
  };
  /** Replies delivered right before a turn starts seed that turn once it opens. */
  const turnSeed = new Set<string>();
  const orphanToolSlots: TurnToolSlot[] = [];
  const toolSlotById = new Map<string, TurnToolSlot>();
  /** Direct runTool results by tool call id, so a tool that executes without hook events still resolves. */
  const toolResolvedThreads = new Map<string, string>();

  const assistantCallCost = (usage: unknown): number => {
    if (typeof usage !== "object" || usage === null) return 0;
    const cost = Reflect.get(usage, "cost");
    if (typeof cost === "number" && Number.isFinite(cost) && cost >= 0) return cost;
    if (typeof cost === "object" && cost !== null) {
      const total = Reflect.get(cost, "total");
      if (typeof total === "number" && Number.isFinite(total) && total >= 0) return total;
    }
    return 0;
  };

  const budgetPlanRefs = (): PlanGatePlan[] => {
    const plans: PlanGatePlan[] = [];
    for (const thread of orderedOpenThreads(board)) {
      if (thread.kind !== "plan" || thread.planPath === undefined) continue;
      const planPath = thread.planPath;
      const resolved =
        planPath.startsWith("local://") && planGateLocalRoot !== undefined
          ? path.resolve(planGateLocalRoot, planPath.slice("local://".length))
          : undefined;
      plans.push({
        id: thread.id,
        slug: planSlug(planPath) ?? "",
        title: thread.title,
        planPath,
        ...(resolved === undefined ? {} : { resolvedPlanPath: resolved }),
      });
    }
    return plans;
  };

  /** Precedence for one director tool call: viboard_*, spawn brief, vibe_send target, plan adjacency. */
  const resolveToolSlot = (
    toolName: string,
    args: unknown,
    result?: unknown,
    direct?: string,
  ): string | null => {
    if (toolName.startsWith("viboard_") && toolName !== "viboard_spawn" && toolName !== "viboard_send") {
      if (direct !== undefined && board.threads.has(direct)) return direct;
      const details = typeof result === "object" && result !== null ? Reflect.get(result, "details") : undefined;
      const resultId = textField(details, "id");
      if (resultId !== undefined && board.threads.has(resultId)) return resultId;
      const argThread = textField(args, "thread");
      if (argThread !== undefined && board.threads.has(argThread)) return argThread;
      if (toolName === VIBOARD_TOOL_NAMES.list) return null;
      const fallback = lastOperatorThread();
      return fallback !== "" && board.threads.has(fallback) ? fallback : null;
    }
    if (toolName === "vibe_spawn" || toolName === "viboard_spawn" || toolName === "task") {
      for (const brief of spawnBriefList(toolName, args)) {
        const marker = matchPlanMarker(brief)?.threadId ?? matchThreadMarker(brief);
        if (marker !== undefined && board.threads.has(marker)) return marker;
        const plan = matchPlanAdjacency(brief, budgetPlanRefs());
        if (plan !== undefined) return plan.id;
      }
      return null;
    }
    if (toolName === "vibe_send" || toolName === "viboard_send") {
      const target = textField(args, "session") ?? textField(args, "worker");
      const threadId = target === undefined ? undefined : runThread.get(target);
      return threadId !== undefined && threadId !== null && board.threads.has(threadId) ? threadId : null;
    }
    let text = typeof args === "string" ? args : "";
    if (text === "" && args !== undefined) {
      try {
        text = JSON.stringify(args);
      } catch {
        text = "";
      }
    }
    return matchPlanAdjacency(text, budgetPlanRefs())?.id ?? null;
  };

  const assistantToolBlocks = (
    message: unknown,
  ): Array<{ id?: string; name?: string; args?: unknown }> => {
    if (typeof message !== "object" || message === null) return [];
    const content = Reflect.get(message, "content");
    if (!Array.isArray(content)) return [];
    const calls: Array<{ id?: string; name?: string; args?: unknown }> = [];
    for (const block of content) {
      if (typeof block !== "object" || block === null) continue;
      const type = Reflect.get(block, "type");
      if (type !== "toolCall" && type !== "tool_use" && type !== "tool_call") continue;
      const id = textField(block, "id") ?? textField(block, "toolCallId");
      const name = textField(block, "name") ?? textField(block, "toolName");
      const args = Reflect.get(block, "arguments") ?? Reflect.get(block, "args") ?? Reflect.get(block, "input");
      calls.push({ ...(id === undefined ? {} : { id }), ...(name === undefined ? {} : { name }), args });
    }
    return calls;
  };

  const recordAssistantCall = (message: unknown, usage: unknown): void => {
    const slots: TurnToolSlot[] = assistantToolBlocks(message).map(block => ({
      ...(block.id === undefined ? {} : { toolCallId: block.id }),
      toolName: block.name ?? "unknown",
      args: block.args,
    }));
    for (const slot of slots) {
      if (slot.toolCallId === undefined) continue;
      const resolved = toolResolvedThreads.get(slot.toolCallId);
      if (resolved !== undefined) slot.threadId = resolved;
      else slot.threadId = resolveToolSlot(slot.toolName, slot.args);
      toolSlotById.set(slot.toolCallId, slot);
      if (typeof slot.threadId === "string" && board.threads.has(slot.threadId)) turnTouched.add(slot.threadId);
    }
    const call: TurnAssistantCall = {
      tokens: billableTokens(usage as { input?: unknown; cacheWrite?: unknown; output?: unknown }),
      cost: assistantCallCost(usage),
      slots,
    };
    if (orphanToolSlots.length > 0) {
      for (const slot of orphanToolSlots.splice(0)) {
        call.slots.push(slot);
        if (slot.toolCallId !== undefined) toolSlotById.set(slot.toolCallId, slot);
      }
    }
    turnCalls.push(call);
    touchTurnLedger();
  };

  const noteToolStart = (toolCallId: string, toolName: string, args: unknown): void => {
    touchTurnLedger();
    let slot = toolSlotById.get(toolCallId);
    if (slot === undefined) {
      slot = { toolCallId, toolName, args };
      slot.threadId = resolveToolSlot(toolName, args, undefined, toolResolvedThreads.get(toolCallId));
      toolSlotById.set(toolCallId, slot);
      const call = turnCalls.at(-1);
      if (call === undefined) orphanToolSlots.push(slot);
      else if (!call.slots.includes(slot)) call.slots.push(slot);
    } else {
      slot.toolName = toolName;
      slot.args = args;
      if (slot.threadId === undefined || slot.threadId === null) {
        slot.threadId = resolveToolSlot(toolName, args, undefined, toolResolvedThreads.get(toolCallId));
      }
    }
    if (typeof slot.threadId === "string" && board.threads.has(slot.threadId)) turnTouched.add(slot.threadId);
  };

  const noteToolEnd = (toolCallId: string, toolName: string, result: unknown): void => {
    touchTurnLedger();
    let slot = toolSlotById.get(toolCallId);
    if (slot === undefined) {
      slot = { toolCallId, toolName };
      toolSlotById.set(toolCallId, slot);
      const call = turnCalls.at(-1);
      if (call === undefined) orphanToolSlots.push(slot);
      else call.slots.push(slot);
    }
    const resolved = resolveToolSlot(toolName, slot.args, result, toolResolvedThreads.get(toolCallId));
    slot.threadId = resolved;
    if (resolved !== null && board.threads.has(resolved)) turnTouched.add(resolved);
  };

  const noteResolvedToolCall = (toolCallId: string, threadId: string): void => {
    touchTurnLedger();
    toolResolvedThreads.set(toolCallId, threadId);
    const slot = toolSlotById.get(toolCallId);
    if (slot !== undefined) {
      slot.threadId = threadId;
      if (board.threads.has(threadId)) turnTouched.add(threadId);
      return;
    }
    // The tool executed through the registered wrapper without its execution hook: if the last
    // assistant call already named this id, its slot is the one to bind.
    const call = turnCalls.at(-1);
    if (call !== undefined) {
      const found = call.slots.find(entry => entry.toolCallId === toolCallId);
      if (found !== undefined) {
        found.threadId = threadId;
        if (board.threads.has(threadId)) turnTouched.add(threadId);
      }
    }
  };

  const seedTurnThread = (threadId: string | undefined): void => {
    if (threadId === undefined) return;
    if (turnStartedAt !== undefined) {
      turnTouched.add(threadId);
      touchTurnLedger();
    } else turnSeed.add(threadId);
  };

  const addSpend = (totals: Map<string, ThreadSpend>, id: string, share: ThreadSpend): void => {
    const prior = totals.get(id) ?? { tokens: 0, cost: 0 };
    totals.set(id, { tokens: prior.tokens + share.tokens, cost: prior.cost + share.cost });
  };

  /** Per-call subdivision: explicit thread per slot, unresolved slots fall back to turnTouched. */
  const allocateTurnCalls = (): Map<string, ThreadSpend> => {
    if (turnLedgerCache?.version === turnLedgerVersion) return turnLedgerCache.allocations;
    options.onTurnAllocation?.();
    const totals = new Map<string, ThreadSpend>();
    const fallback = [...turnTouched].filter(id => board.threads.has(id));
    for (const call of turnCalls) {
      const spend: ThreadSpend = { tokens: call.tokens, cost: call.cost };
      if (call.slots.length === 0) {
        for (const [id, share] of splitThreadSpend(spend, fallback)) addSpend(totals, id, share);
        continue;
      }
      const slotKeys = call.slots.map((_, index) => `t${index + 1}`);
      const shares = splitThreadSpend(spend, slotKeys);
      call.slots.forEach((slot, index) => {
        const share = shares.get(`t${index + 1}`) ?? { tokens: 0, cost: 0 };
        const explicit = slot.threadId;
        if (explicit !== undefined && explicit !== null && board.threads.has(explicit)) {
          addSpend(totals, explicit, share);
          return;
        }
        for (const [id, part] of splitThreadSpend(share, fallback)) addSpend(totals, id, part);
      });
    }
    turnLedgerCache = { version: turnLedgerVersion, allocations: totals };
    return totals;
  };

  /** Fold the director turn's per-thread allocations as one cost event each, then clear the ledger. */
  const foldDirectorTurn = (ctx: ExtensionContext, turnStart: number | undefined): void => {
    if (ctx.agent.kind !== "main" || turnStart === undefined) return;
    const allocations = allocateTurnCalls();
    const now = Date.now();
    for (const [threadId, spend] of allocations) {
      if (!(spend.tokens > 0 || spend.cost > 0)) continue;
      const event = buildCostEvent(
        threadId,
        `director:${turnStart}:${threadId}`,
        spend.cost,
        now,
        spend.tokens,
        "director",
      );
      try {
        pi.appendEntry(EVENT_TYPE, event);
        applyEvent(board, event);
      } catch (error) {
        pi.logger.warn(`ViBoard: could not save director spend for ${threadId}: ${messageOf(error)}`);
      }
    }
    bumpCardEpoch();
  };

  const resetTurnLedger = (): void => {
    turnCalls = [];
    turnTouched = new Set<string>();
    orphanToolSlots.length = 0;
    toolSlotById.clear();
    toolResolvedThreads.clear();
    touchTurnLedger();
  };

  /** Oversight's session-wide cap: S already holds director/task spend; add spawn and capped legacy. */
  const oversightSpend = (ctx: ExtensionContext | undefined): ThreadSpend => {
    let usage: { cost?: unknown; subagentCost?: unknown; input?: unknown; cacheWrite?: unknown; output?: unknown } | undefined;
    try {
      usage = ctx?.sessionManager?.getUsageStatistics?.();
    } catch {
      usage = undefined;
    }
    const baseCost =
      typeof usage?.cost === "number" && Number.isFinite(usage.cost) && usage.cost > 0 ? usage.cost : 0;
    const subagentCost =
      typeof usage?.subagentCost === "number" && Number.isFinite(usage.subagentCost) && usage.subagentCost > 0
        ? usage.subagentCost
        : 0;
    let tokens = billableTokens(usage);
    let cost = baseCost;
    let spawnTokens = 0;
    let spawnCost = 0;
    let legacyTokens = 0;
    let legacyCost = 0;
    const settledSpawn = new Map<string, ThreadSpend>();
    for (const [runId, run] of board.runs) {
      if (run.source === "spawn") {
        spawnTokens += run.tokens;
        spawnCost += run.cost;
        settledSpawn.set(runId, { tokens: run.tokens, cost: run.cost });
      } else if (run.source === "legacy") {
        legacyTokens += run.tokens;
        legacyCost += run.cost;
      }
    }
    for (const [runId, source] of runSource) {
      if (source !== "spawn") continue;
      const live = readRunUsage(runId);
      if (live === undefined) continue;
      const settled = settledSpawn.get(runId) ?? { tokens: 0, cost: 0 };
      spawnTokens += Math.max(0, live.tokens - settled.tokens);
      spawnCost += Math.max(0, live.cost - settled.cost);
    }
    const legacyResidual = Math.max(0, legacyCost - subagentCost);
    tokens += spawnTokens + (legacyResidual > 0 ? legacyTokens : 0);
    cost += spawnCost + legacyResidual;
    return { tokens, cost };
  };

  /** Sole spend accounting surface; `cardCost` delegates. Settled + live tails + provisional turn share. */
  const threadSpend = (id: string, ctx?: ExtensionContext): ThreadSpend => {
    const mirror = irc.runId(id);
    if (mirror !== undefined) return readRunUsage(mirror) ?? { tokens: 0, cost: 0 };
    const thread = board.threads.get(id);
    if (thread?.kind === "oversight") return oversightSpend(ctx);
    if (thread?.kind === "todo") {
      const oversight = openThreads(board).find(entry => entry.kind === "oversight");
      return oversight === undefined ? { tokens: 0, cost: 0 } : oversightSpend(ctx);
    }
    const settled = board.spend.get(id) ?? { tokens: 0, cost: 0 };
    let tokens = settled.tokens;
    let cost = settled.cost;
    for (const runId of runsByThread.get(id) ?? []) {
      const live = readRunUsage(runId);
      if (live === undefined) continue;
      const folded = foldedSpend.get(runId) ?? { tokens: 0, cost: 0 };
      tokens += Math.max(0, live.tokens - folded.tokens);
      cost += Math.max(0, live.cost - folded.cost);
    }
    const provisional = turnStartedAt === undefined ? undefined : allocateTurnCalls().get(id);
    if (provisional !== undefined) {
      tokens += provisional.tokens;
      cost += provisional.cost;
    }
    return { tokens, cost };
  };

  /**
   * Fold a run's spend delta into its card or Oversight's detached ledger. Task children are
   * already inside S, so only a detached `spawn` run persists an Oversight-only event.
   */
  const foldRun = (id: string): void => {
    runUsageReads.delete(id);
    bumpCardEpoch();
    const live = readRunUsage(id);
    if (live === undefined) return;
    const folded = foldedSpend.get(id) ?? { tokens: 0, cost: 0 };
    const delta: ThreadSpend = {
      tokens: Math.max(0, live.tokens - folded.tokens),
      cost: Math.max(0, live.cost - folded.cost),
    };
    if (!(delta.cost > 0 || delta.tokens > 0)) return;
    chargeRunTaskSpend(id, delta);
    const source = runSource.get(id);
    const threadId = runThread.get(id);
    let targetId: string | null = null;
    if (threadId !== undefined && threadId !== null && board.threads.has(threadId)) targetId = threadId;
    else if (source === "spawn") {
      targetId = openThreads(board).find(thread => thread.kind === "oversight")?.id ?? null;
    }
    if (targetId === null) return;
    const event = buildCostEvent(targetId, id, delta.cost, Date.now(), delta.tokens, source);
    try {
      pi.appendEntry(EVENT_TYPE, event);
      foldedSpend.set(id, live);
      applyEvent(board, event);
      bumpCardEpoch();
    } catch (error) {
      pi.logger.warn(`ViBoard: could not save the spend of run ${id}: ${messageOf(error)}`);
    }
  };

  const cardCost = (id: string, ctx: ExtensionContext): number | undefined => {
    const thread = board.threads.get(id);
    const targetId =
      thread?.kind === "todo"
        ? (openThreads(board).find(entry => entry.kind === "oversight")?.id ?? id)
        : id;
    const spend = threadSpend(targetId, ctx);
    return spend.cost > 0 ? spend.cost : undefined;
  };

  // Budgets: active wallclock, idle/away pause, latch, snapshot, and enforcement.
  const BUDGET_TICK_MS = 1_000;
  const BUDGET_IDLE_MS = 10 * 60_000;
  const BUDGET_AWAY_MS = 10 * 60_000;
  const BUDGET_CHECKPOINT_MS = 30_000;
  const budgetNoticed = new Map<string, BudgetLevel>();
  let budgetTimer: { timer: Timer; ctx: ExtensionContext } | undefined;
  let budgetCtx: ExtensionContext | undefined;
  let sessionActiveSince: number | undefined;
  let budgetPaused = false;
  let focusAway = false;
  let lastActivityAt = Date.now();
  let lastInteractionAt = Date.now();
  let lastBudgetFlushAt = 0;
  let activeToolCalls = 0;
  let budgetRootId: string | undefined;
  let budgetSignature = "";
  let terminalInputUnsub: (() => void) | undefined;
  const budgetBusUnsubs: Array<() => void> = [];

  /** True once the wallclock has reached its seconds cap; the clock is frozen from then on. */
  const budgetAtCap = (budget: ThreadBudget, now: number): boolean =>
    budget.seconds !== null && budget.seconds > 0 && budgetWallclockMs(budget, now) >= budget.seconds * 1_000;

  const budgetViewFor = (id: string, ctx?: ExtensionContext) => {
    const thread = board.threads.get(id);
    if (thread === undefined) return undefined;
    const now = Date.now();
    const spend = threadSpend(id, ctx);
    const wallclockMs = budgetWallclockMs(thread.budget, now);
    const state = budgetState(thread.budget ?? null, spend, wallclockMs);
    return {
      caps: {
        tokens: thread.budget?.tokens ?? null,
        cost: thread.budget?.cost ?? null,
        seconds: thread.budget?.seconds ?? null,
      },
      spend,
      wallclockMs,
      state,
    };
  };

  const budgetViews = (ctx: ExtensionContext): BudgetPromptView[] => {
    const views: BudgetPromptView[] = [];
    for (const thread of orderedOpenThreads(board)) {
      if (thread.budget === undefined) continue;
      const view = budgetViewFor(thread.id, ctx);
      if (view === undefined || view.state.tightest === null) continue;
      const measure = view.state.tightest;
      views.push({
        id: thread.id,
        title: thread.title,
        level: view.state.level,
        tightest: measure,
        used: view.state.used[measure],
        limit: view.caps[measure],
        remaining: view.state.remaining[measure],
        ratio: view.state.ratio,
      });
    }
    return views;
  };

  const budgetNoticeText = (state: BudgetState, level: BudgetLevel, budget: ThreadBudget): string => {
    const measure = state.tightest ?? "tokens";
    let pair: string;
    if (measure === "cost") {
      const limit = budget.cost ?? 0;
      pair = `$${state.used.cost.toFixed(2)}/$${limit.toFixed(2)} cost`;
    } else if (measure === "seconds") {
      const limit = budget.seconds ?? 0;
      pair = `${formatBudgetClock(state.used.seconds * 1_000)}/${formatBudgetClock(limit * 1_000)} clock`;
    } else {
      const limit = budget.tokens ?? 0;
      pair = `${formatBudgetTokens(state.used.tokens)}/${formatBudgetTokens(limit)} tokens`;
    }
    if (level === "exhausted") return `budget exhausted · ${pair} · work paused until raised`;
    const percent = measure === "seconds" ? "" : `${Math.round(state.ratio * 100)}% · `;
    return `budget warning · ${percent}${pair}`;
  };

  const budgetSnapshotFor = (ctx: ExtensionContext): BudgetSnapshot => {
    const snapshot: BudgetSnapshot = {};
    const now = Date.now();
    for (const thread of orderedOpenThreads(board)) {
      const spend = threadSpend(thread.id, ctx);
      const wallclockMs = budgetWallclockMs(thread.budget, now);
      const state = budgetState(thread.budget ?? null, spend, wallclockMs);
      snapshot[thread.id] = {
        budget:
          thread.budget === undefined
            ? null
            : {
                tokens: thread.budget.tokens,
                cost: thread.budget.cost,
                seconds: thread.budget.seconds,
                elapsedMs: wallclockMs,
              },
        spend,
        level: state.level,
        exhausted: state.exhausted,
        remaining: state.remaining,
        at: now,
      };
    }
    return snapshot;
  };

  const publishBudgetSnapshot = (ctx: ExtensionContext, force = false): void => {
    if (ctx.agent.kind !== "main") return;
    const rootId = ctx.agent.id;
    if (budgetRootId !== undefined && budgetRootId !== rootId) budgetSnapshotMap().delete(budgetRootId);
    budgetRootId = rootId;
    const snapshot = budgetSnapshotFor(ctx);
    const signature = JSON.stringify(snapshot);
    if (!force && signature === budgetSignature) return;
    budgetSignature = signature;
    budgetSnapshotMap().set(rootId, snapshot);
    try {
      pi.events.emit(BUDGET_CHANNEL, snapshot);
    } catch (error) {
      pi.logger.warn(`ViBoard: could not publish the budget snapshot: ${messageOf(error)}`);
    }
  };

  budgetBusUnsubs.push(
    pi.events.on(BUDGET_QUERY, data => {
      const rootId = textField(data, "rootId");
      if (budgetCtx === undefined || budgetCtx.agent.kind !== "main") return;
      if (rootId !== undefined && rootId !== budgetRootId) return;
      publishBudgetSnapshot(budgetCtx, true);
    }),
  );

  const noteActivity = (now = Date.now()): void => {
    lastActivityAt = now;
    if (budgetPaused && budgetCtx !== undefined) resumeBudgets(budgetCtx, now);
  };

  const noteOperatorActivity = (now = Date.now()): void => {
    lastInteractionAt = now;
    focusAway = false;
    if (budgetPaused && budgetCtx !== undefined) resumeBudgets(budgetCtx, now);
  };

  const flushBudgetThread = (id: string, now: number): void => {
    const budget = board.threads.get(id)?.budget;
    if (budget === undefined || budget.anchorAt === undefined) return;
    const elapsedMs = budgetWallclockMs(budget, now);
    const legacyOverCap =
      budget.seconds !== null && budget.seconds > 0 && budget.elapsedMs > budget.seconds * 1_000;
    if (elapsedMs > budget.elapsedMs || legacyOverCap) {
      const event = buildBudgetTimeEvent(id, elapsedMs, now);
      try {
        pi.appendEntry(EVENT_TYPE, event);
        applyEvent(board, event);
      } catch (error) {
        pi.logger.warn(`ViBoard: could not checkpoint the budget clock for ${id}: ${messageOf(error)}`);
        return;
      }
    }
    // At the cap the frozen elapsed is the whole truth: drop the anchor so nothing accrues past it.
    if (budgetAtCap(budget, now)) delete budget.anchorAt;
    else budget.anchorAt = now;
    bumpCardEpoch();
  };

  const flushAllBudgets = (now = Date.now()): void => {
    for (const thread of openThreads(board)) {
      if (thread.budget !== undefined) flushBudgetThread(thread.id, now);
    }
    lastBudgetFlushAt = now;
  };

  const budgetActiveWork = (ctx: ExtensionContext | undefined): boolean => {
    if (turnStartedAt !== undefined || activeSideTurns > 0 || renameInFlight || planOfferInFlight) return true;
    if (activeToolCalls > 0 || waitInFlight) return true;
    if (feed.active) return true;
    if (compactRun !== undefined || compactStarting) return true;
    if (queued.length > 0) return true;
    if (deadlineTimer !== undefined) return true;
    try {
      if (subagentCount() > 0) return true;
    } catch {
      // Missing registry reads never block idle detection.
    }
    try {
      if (ctx?.hasPendingMessages?.() === true) return true;
    } catch {
      // Capability guard.
    }
    try {
      const snapshot = ctx?.getAsyncJobSnapshot?.();
      const running = snapshot !== null && snapshot !== undefined ? Reflect.get(snapshot, "running") : undefined;
      if (Array.isArray(running) && running.length > 0) return true;
    } catch {
      // Capability guard.
    }
    try {
      if (typeof ctx?.isIdle === "function" && ctx.isIdle() === false) return true;
    } catch {
      // Capability guard.
    }
    return false;
  };

  const shouldPauseBudgets = (ctx: ExtensionContext, now: number): boolean => {
    const idle = !budgetActiveWork(ctx) && now - lastActivityAt >= BUDGET_IDLE_MS;
    const away = focusAway || now - lastInteractionAt >= BUDGET_AWAY_MS;
    return idle && away;
  };

  const pauseBudgets = (ctx: ExtensionContext, now = Date.now()): void => {
    if (budgetPaused) return;
    flushAllBudgets(now);
    budgetPaused = true;
    for (const thread of openThreads(board)) {
      if (thread.budget !== undefined) delete thread.budget.anchorAt;
    }
    armBudgetTimer(ctx);
    publishBudgetSnapshot(ctx);
    bump();
  };

  function resumeBudgets(ctx: ExtensionContext, now = Date.now()): void {
    if (!budgetPaused) return;
    budgetPaused = false;
    if (sessionActiveSince === undefined) sessionActiveSince = now;
    for (const thread of openThreads(board)) {
      const budget = thread.budget;
      if (budget === undefined) continue;
      if (budgetAtCap(budget, now)) delete budget.anchorAt;
      else budget.anchorAt = now;
    }
    lastActivityAt = now;
    lastBudgetFlushAt = now;
    evaluateBudgets(ctx);
    armBudgetTimer(ctx);
    bump();
  }

  const evaluateBudgets = (ctx: ExtensionContext, announce = true): void => {
    if (ctx.agent.kind !== "main") return;
    budgetCtx = ctx;
    const now = Date.now();
    const live = new Set<string>();
    let changed = false;
    for (const thread of openThreads(board)) {
      const budget = thread.budget;
      if (budget === undefined) continue;
      live.add(thread.id);
      if (budget.anchorAt !== undefined && budgetAtCap(budget, now)) flushBudgetThread(thread.id, now);
      const spend = threadSpend(thread.id, ctx);
      const state = budgetState(budget, spend, budgetWallclockMs(budget, now));
      const prior = budgetNoticed.get(thread.id) ?? "ok";
      if (state.level !== prior) {
        const rank = (level: BudgetLevel): number => (level === "ok" ? 0 : level === "warn" ? 1 : 2);
        if (announce && rank(state.level) > rank(prior)) {
          const event = buildPostEvent(
            thread.id,
            budgetNoticeText(state, state.level, budget),
            undefined,
            now,
            BUDGET_LABEL,
            "budget",
          );
          try {
            pi.appendEntry(EVENT_TYPE, event);
            applyEvent(board, event);
            changed = true;
          } catch (error) {
            pi.logger.warn(`ViBoard: could not record the budget notice for ${thread.id}: ${messageOf(error)}`);
          }
        }
        if (state.level === "ok") budgetNoticed.delete(thread.id);
        else budgetNoticed.set(thread.id, state.level);
      }
    }
    for (const id of [...budgetNoticed.keys()]) {
      if (!live.has(id)) budgetNoticed.delete(id);
    }
    publishBudgetSnapshot(ctx);
    if (changed) bump();
  };

  function armBudgetTimer(ctx: ExtensionContext): void {
    budgetCtx = ctx;
    if (budgetTimer !== undefined) {
      budgetTimer.ctx.clearTimer(budgetTimer.timer);
      budgetTimer = undefined;
    }
    if (ctx.agent.kind !== "main" || sessionActiveSince === undefined || budgetPaused) return;
    const openBudgeted = openThreads(board).some(thread => thread.budget !== undefined);
    if (!openBudgeted) return;
    let delay = BUDGET_TICK_MS;
    const now = Date.now();
    for (const thread of openThreads(board)) {
      const budget = thread.budget;
      if (budget === undefined || budget.seconds === null || budget.anchorAt === undefined) continue;
      const remainingMs = budget.seconds * 1_000 - budgetWallclockMs(budget, now);
      if (remainingMs > 0) delay = Math.min(delay, remainingMs);
    }
    const timer = ctx.setTimeout(() => {
      budgetTimer = undefined;
      const tickNow = Date.now();
      if (budgetPaused || sessionActiveSince === undefined) return;
      if (budgetActiveWork(ctx)) lastActivityAt = tickNow;
      if (shouldPauseBudgets(ctx, tickNow)) {
        pauseBudgets(ctx, tickNow);
        return;
      }
      if (openView !== undefined && tickNow - lastBudgetFlushAt >= BUDGET_CHECKPOINT_MS) {
        flushAllBudgets(tickNow);
      }
      evaluateBudgets(ctx);
      if (openThreads(board).some(thread => thread.budget !== undefined)) bump();
      armBudgetTimer(ctx);
    }, Math.max(0, delay));
    budgetTimer = { timer, ctx };
  }

  /** Write one budget event (caps or clear) through the same path for tool, command and bar. */
  const applyBudgetCaps = (
    ctx: ExtensionContext,
    threadId: string,
    caps: BudgetCaps | null,
  ): { ok: true } | { ok: false; error: string } => {
    const thread = board.threads.get(threadId);
    if (thread === undefined) return { ok: false, error: `ViBoard: no thread ${threadId}.` };
    if (thread.status !== "open") return { ok: false, error: `ViBoard: thread ${threadId} is closed; its budget is read-only.` };
    const now = Date.now();
    if (sessionActiveSince === undefined) sessionActiveSince = now;
    const allUnset = caps === null || (caps.tokens === null && caps.cost === null && caps.seconds === null);
    if (thread.budget !== undefined) flushBudgetThread(threadId, now);
    const prior = thread.budget;
    const elapsedMs = prior === undefined ? 0 : budgetWallclockMs(prior, now);
    const event = buildBudgetEvent(threadId, allUnset ? null : caps, now, allUnset ? 0 : elapsedMs);
    try {
      pi.appendEntry(EVENT_TYPE, event);
    } catch (error) {
      return { ok: false, error: `ViBoard: could not save the budget (${messageOf(error)}).` };
    }
    if (!applyEvent(board, event)) return { ok: false, error: "ViBoard: the budget could not be applied." };
    if (allUnset) {
      delete thread.budget;
      budgetNoticed.delete(threadId);
    } else if (thread.budget !== undefined) {
      if (!budgetPaused && sessionActiveSince !== undefined && !budgetAtCap(thread.budget, now)) {
        thread.budget.anchorAt = now;
      } else delete thread.budget.anchorAt;
    }
    evaluateBudgets(ctx);
    armBudgetTimer(ctx);
    void reloadDeadlines(ctx);
    refreshWidget(ctx);
    bumpCardEpoch();
    bump();
    return { ok: true };
  };

  const oversightThreadForBudget = (): Thread | undefined =>
    openThreads(board).find(thread => thread.kind === "oversight");

  /** Board bar/meter view: the TODO thread mirrors Oversight's session-wide budget and spend. */
  const boardBudgetViewFor = (id: string, ctx?: ExtensionContext) => {
    const thread = board.threads.get(id);
    if (thread?.kind === "todo") {
      const oversight = oversightThreadForBudget();
      return oversight === undefined ? undefined : budgetViewFor(oversight.id, ctx);
    }
    return budgetViewFor(id, ctx);
  };

  /** Board bar edits: a TODO edit writes the Oversight budget event (notices stay on Oversight). */
  const boardSetBudget = (
    ctx: ExtensionContext,
    id: string,
    caps: BudgetCaps | null,
  ): { ok: true } | { ok: false; error: string } => {
    const thread = board.threads.get(id);
    if (thread?.kind === "todo") {
      const oversight = oversightThreadForBudget();
      if (oversight === undefined) return { ok: false, error: "ViBoard: the Oversight thread is unavailable." };
      return applyBudgetCaps(ctx, oversight.id, caps);
    }
    return applyBudgetCaps(ctx, id, caps);
  };

  const budgetExhaustedNow = (threadId: string): boolean => {
    const thread = board.threads.get(threadId);
    if (thread?.budget === undefined) return false;
    const ctx = budgetCtx ?? deadlineCtx;
    const spend = threadSpend(threadId, ctx);
    return budgetState(thread.budget, spend, budgetWallclockMs(thread.budget, Date.now())).exhausted;
  };

  const budgetDescription = (id: string, ctx: ExtensionContext): string => {
    const view = budgetViewFor(id, ctx);
    if (view === undefined) return `ViBoard: thread ${id} has no budget view.`;
    const { caps, spend, wallclockMs, state } = view;
    const tokenCap = caps.tokens === null ? "none" : formatBudgetTokens(caps.tokens);
    const costCap = caps.cost === null ? "none" : `$${caps.cost.toFixed(2)}`;
    const timeCap = caps.seconds === null ? "none" : formatBudgetClock(caps.seconds * 1_000);
    return `ViBoard: budget for ${id} — tokens ${formatBudgetTokens(spend.tokens)}/${tokenCap}, cost $${spend.cost.toFixed(2)}/${costCap}, time ${formatBudgetClock(wallclockMs)}/${timeCap} (${state.level}).`;
  };

  const exhaustedPlanRefusal = (toolName: string, input: unknown): string | undefined => {
    const refusal = (threadId: string): string =>
      `ViBoard: plan thread ${threadId} is over its budget; no worker or side turn may open or be steered until the operator raises it (viboard_propose is still allowed).`;
    if (toolName === "vibe_spawn" || toolName === "viboard_spawn" || toolName === "task") {
      for (const brief of spawnBriefList(toolName, input)) {
        const marker = matchPlanMarker(brief)?.threadId ?? matchThreadMarker(brief);
        const threadId = marker ?? matchPlanAdjacency(brief, budgetPlanRefs())?.id;
        if (threadId === undefined) continue;
        const thread = board.threads.get(threadId);
        if (thread?.kind === "plan" && budgetExhaustedNow(threadId)) return refusal(threadId);
      }
      return undefined;
    }
    if (toolName === "vibe_send" || toolName === "viboard_send") {
      const target = textField(input, "session") ?? textField(input, "worker");
      const threadId = target === undefined ? undefined : runThread.get(target);
      if (threadId === undefined || threadId === null) return undefined;
      const thread = board.threads.get(threadId);
      if (thread?.kind === "plan" && budgetExhaustedNow(threadId)) return refusal(threadId);
    }
    return undefined;
  };

  // Lifecycle only: the per-token channel would mirror the whole stream into a card.
  pi.events.on(TASK_SUBAGENT_LIFECYCLE_CHANNEL, data => {
    // Host bus payload for this channel; the registry types it for its own listeners.
    const payload = data as SubagentLifecyclePayload;
    if (typeof payload?.id !== "string") return;
    // Every turn of one run settles, so a settle frame is not the worker's end; removal from the
    // registry (release or kill) is. The mirror keeps its history across turns.
    if (payload.status !== "started") {
      noteActivity();
      // The settle frame is emitted before the host parks or disposes the session, so its usage
      // index is still complete here; that is the last moment this run's spend is readable.
      foldRun(payload.id);
      if (budgetCtx !== undefined) {
        evaluateBudgets(budgetCtx);
        armBudgetTimer(budgetCtx);
      }
      bump();
      return;
    }
    noteActivity();
    // A nested task inherits its parent's boundary even before its own prompt is matched.
    if (planGateIsMain) {
      const parentId = AgentRegistry.global().get(payload.id)?.parentId;
      const threadId = parentId === undefined ? undefined : gateRuns.get(parentId);
      if (parentId !== undefined && threadId !== undefined) bindPlanRun(payload.id, threadId, parentId);
    }
    // The run id is the subagent's session name (the `vibe_spawn` name, final before this frame);
    // `payload.agent` is only the definition label (`task`, `sonic`) and rides beside it. A run is
    // named only when a director-supplied name was positively observed; unnamed runs and unknown
    // provenance (e.g. a nested `task` spawned inside a worker) fall back to the agent label.
    const spawnNamesForCall =
      payload.parentToolCallId === undefined ? undefined : spawnNames.get(payload.parentToolCallId);
    const requestedName = spawnNamesForCall?.[payload.index];
    const knownName =
      namedRuns.has(payload.id) ||
      (typeof requestedName === "string" && requestedName.trim() !== "");
    const generated = generatedRuns.has(payload.id) || !knownName;
    const brief =
      payload.parentToolCallId === undefined
        ? undefined
        : spawnBriefs.get(payload.parentToolCallId)?.[payload.index];
    const auto =
      autoNames.get(payload.id) ??
      (brief ? { name: workerNameFromBrief(brief), origin: "derived" as const } : undefined);
    if (
      irc.start(
        { id: payload.id, agent: payload.agent, name: payload.id, generated, auto },
        ircSessionFor(payload.id),
      )
    ) {
      armClock();
      bump();
    }
  });

  const subagentCount =
    options.subagents ?? (() => getRunningSubagentBadgeAgentIds(AgentRegistry.global()).length);
  AgentRegistry.global().onChange(event => {
    noteActivity();
    if (event.type === "removed") {
      // A killed run may never emit a settle frame; this is its last readable moment.
      foldRun(event.ref.id);
      if (budgetCtx !== undefined) {
        evaluateBudgets(budgetCtx);
        armBudgetTimer(budgetCtx);
      }
      dropGateRun(event.ref.id);
      publishPlanGate();
      irc.finish(event.ref.id);
      // The last mirror gone leaves nothing to expire.
      armClock();
    }
    bump();
  });

  /** Vibe's director has no write tool, so `propose` stores the plan it composed in `text`. */
  const writePlanFile = async (
    ctx: ExtensionContext,
    url: string,
    body: string,
  ): Promise<{ ok: true } | { ok: false; error: string }> => {
    if (!ctx.localProtocolOptions) {
      return { ok: false, error: "ViBoard: this host cannot store plan files; the plan was not saved." };
    }
    let target: string;
    try {
      target = resolveLocalUrlToPath(url, ctx.localProtocolOptions);
    } catch (error) {
      return { ok: false, error: `ViBoard: could not resolve ${url} (${messageOf(error)}); not proposed.` };
    }
    // Positional args keep the composed markdown out of the shell program.
    const script = 'mkdir -p -- "$(dirname -- "$1")" && printf %s "$2" > "$1"';
    try {
      const result = await pi.exec("bash", ["-c", script, "_", target, body], { cwd: ctx.cwd, timeout: 5_000 });
      if (result.code !== 0) {
        return { ok: false, error: `ViBoard: could not write the plan file (${result.stderr.trim() || `exit ${result.code}`}); not proposed.` };
      }
    } catch (error) {
      return { ok: false, error: `ViBoard: could not write the plan file (${messageOf(error)}); not proposed.` };
    }
    return { ok: true };
  };

  /** One side turn decomposes the plan; undefined on an absent seam, a throw, a timeout, or bad JSON. */
  const splitParts = async (ctx: ExtensionContext, title: string, plan: string): Promise<PlanPart[] | undefined> => {
    const sideTurn = ctx.runEphemeralTurn;
    if (!sideTurn) return undefined;
    try {
      const { replyText } = await runSideTurn(() =>
        sideTurn({
          promptText: planSplitPrompt(title, plan),
          tools: false,
          purpose: "viboard-plan-split",
          signal: AbortSignal.timeout(20_000),
        }),
      );
      return parsePlanParts(replyText);
    } catch (error) {
      pi.logger.warn(`ViBoard: could not split the plan into parts: ${messageOf(error)}`);
      return undefined;
    }
  };

  const agentsFor = options.agents ?? ((ctx: ExtensionContext) => readAgentNames(ctx.cwd, ctx.agent.id));
  /** The roster seam: a failed read keeps the previous list and never fails the caller. */
  const refreshAgents = async (ctx: ExtensionContext): Promise<void> => {
    try {
      planAgents = await agentsFor(ctx);
    } catch (error) {
      pi.logger.warn(`ViBoard: could not read the agent roster: ${messageOf(error)}`);
    }
  };
  const compactFor =
    options.compact ??
    (async (ctx: ExtensionContext, request?: ContextCompactRequest) => {
      await ctx.compact(
        request === undefined
          ? {}
          : {
              ...(request.mode === undefined ? {} : { mode: request.mode }),
              ...(request.focus === undefined || request.focus === "" ? {} : { customInstructions: request.focus }),
              // The queued drain runs after its own turn ended; nothing should resume it.
              suppressContinuation: true,
            },
      );
    });

  const shakeFor =
    options.shake ??
    (async (_ctx: ExtensionContext, mode: ShakeMode): Promise<ShakeResult> => {
      const session = localMainSession();
      if (session === undefined) throw new Error("the main session is not local to this thread");
      return await session.shake(mode);
    });

  const planSlugFor = (raw: string): Validation => {
    try {
      const title = normalizePlanTitle(raw).title;
      // Same contract as /plan: a trailing "-plan" never doubles into "-plan-plan".
      const slug = title.replace(/-plan$/i, "") || title;
      if (slug.length > MAX_SLUG) return { ok: false, error: "ViBoard: plan slug is too long (64 characters max)." };
      return { ok: true, text: slug };
    } catch (error) {
      return { ok: false, error: `ViBoard: ${messageOf(error)}` };
    }
  };

  /** A slug stem cut to MAX_SLUG at a hyphen boundary, trailing hyphens stripped. */
  const truncateSlug = (raw: string): string => {
    if (raw.length <= MAX_SLUG) return raw.replace(/-+$/, "");
    const boundary = raw.slice(0, MAX_SLUG + 1).lastIndexOf("-");
    return (boundary > 0 ? raw.slice(0, boundary) : raw.slice(0, MAX_SLUG)).replace(/-+$/, "");
  };

  /**
   * A free plan file for any title: the title's own slug, then a numeric suffix until no thread
   * carries the URL. A separator or an over-long name is sanitized, never refused.
   */
  const freePlanPath = (title: string): string => {
    let base: string;
    try {
      base = normalizePlanTitle(title).title.replace(/-plan$/i, "");
    } catch {
      base = "";
    }
    if (base === "") {
      base = title
        .replace(/[^A-Za-z0-9_-]/g, "")
        .replace(/-{2,}/g, "-")
        .replace(/^[-_]+|[-_]+$/g, "");
    }
    base = truncateSlug(base) || "plan";
    const used = new Set<string>();
    for (const item of board.threads.values()) if (item.planPath !== undefined) used.add(item.planPath);
    // The suffix never outgrows MAX_SLUG on any real board, so the stems stay distinct and it ends.
    for (let attempt = 1; ; attempt += 1) {
      const suffix = attempt === 1 ? "" : `-${attempt}`;
      const stem = truncateSlug(base.slice(0, MAX_SLUG - suffix.length)) || "plan";
      const path = planFileUrlForSlug(`${stem}${suffix}`);
      if (!used.has(path)) return path;
    }
  };

  const usableSize = (size: { width: number; height: number } | undefined) =>
    size && Number.isFinite(size.width) && Number.isFinite(size.height) && size.width >= 1 && size.height >= 1
      ? size
      : undefined;

  /** Live pane measurement while mounted; otherwise the last size the board actually rendered. */
  const conversationSize = (): { width: number; height: number } | undefined => {
    if (openView) {
      const live = usableSize(openView.conversationSize);
      if (live) return live;
    }
    return usableSize(lastConversationSize);
  };

  /** The size hint only when the board's reported geometry changed; a repeat costs tokens for nothing. */
  const sizeHint = (): { width: number; height: number } | undefined => {
    const size = conversationSize();
    if (!size) return undefined;
    if (lastReportedSize?.width === size.width && lastReportedSize.height === size.height) return undefined;
    lastReportedSize = size;
    return size;
  };

  const textResult = (text: string, details: ViboardDetails) => ({
    content: [{ type: "text" as const, text }],
    details,
  });

  const refreshWidget = (ctx: ExtensionContext): void => {
    if (ctx.agent.kind !== "main" || !ctx.hasUI) return;
    try {
      const lines = formatWidgetLines(board);
      if (lines) {
        lines[0] = `${brandWord(ctx.ui.theme, "ViBoard", styleSettings.brand)}${lines[0]!.slice("ViBoard".length)}`;
      }
      ctx.ui.setWidget(WIDGET_KEY, lines, { placement: "aboveEditor" });
    } catch (error) {
      pi.logger.warn(`ViBoard: widget update failed: ${messageOf(error)}`);
    }
  };

  /**
   * The three refreshes a tool action owes after it applies a board event: re-arm the deadline clocks,
   * repaint the widget, and invalidate the open board. Sites with extra bookkeeping around these calls
   * keep their own order.
   */
  const afterBoardChange = (ctx: ExtensionContext): void => {
    void reloadDeadlines(ctx);
    refreshWidget(ctx);
    bumpCardEpoch();
    touchTurnLedger();
    bump();
  };

  // TODO thread: the permanent board thread bound to the host todo list. The host list is
  // authoritative; this cache mirrors it, rebuilds the ledger, and attributes task budgets.
  const todoThreadId = (): string | undefined =>
    [...board.threads.values()].find(thread => thread.kind === "todo")?.id;

  /** Ensure the permanent TODO thread exists, persisting one `todo` event when the board lacks it. */
  const ensureTodoThread = (ctx: ExtensionContext): string | undefined => {
    const existing = todoThreadId();
    if (existing !== undefined) return existing;
    if (ctx.agent.kind !== "main") return undefined;
    // Reserved low id: the permanent TODO thread never consumes the next operator thread number.
    const event = buildTodoThreadEvent(board, Date.now(), "t0");
    try {
      pi.appendEntry(EVENT_TYPE, event);
    } catch (error) {
      pi.logger.warn(`ViBoard: could not save the TODO thread (${messageOf(error)}); board unchanged.`);
      return undefined;
    }
    if (!applyEvent(board, event)) return undefined;
    return event.id;
  };

  // Oversight thread: the permanent session-wide card, seeded for branches that predate it.
  const oversightThreadId = (): string | undefined =>
    [...board.threads.values()].find(thread => thread.kind === "oversight")?.id;

  /** Ensure the permanent Oversight thread exists, persisting one flagged `create` when needed. */
  const ensureOversightThread = (ctx: ExtensionContext): string | undefined => {
    const existing = oversightThreadId();
    if (existing !== undefined) return existing;
    if (ctx.agent.kind !== "main") return undefined;
    const event = buildOversightThreadEvent(board, Date.now());
    try {
      pi.appendEntry(EVENT_TYPE, event);
    } catch (error) {
      pi.logger.warn(`ViBoard: could not save the Oversight thread (${messageOf(error)}); board unchanged.`);
      return undefined;
    }
    if (!applyEvent(board, event)) return undefined;
    return event.id;
  };

  const addTaskSpend = (tag: string, tokens: number, cost: number): void => {
    if (!(tokens > 0 || cost > 0)) return;
    const prior = todoTaskSpend.get(tag) ?? { tokens: 0, cost: 0 };
    todoTaskSpend.set(tag, { tokens: prior.tokens + tokens, cost: prior.cost + cost });
  };

  const inProgressTags = (phases: readonly TodoPhase[]): string[] => {
    const tags = deriveTodoTaskTags(phases);
    const out: string[] = [];
    for (const phase of phases) {
      for (const task of phase.tasks) {
        if (task.status !== "in_progress") continue;
        const tag = tags.get(task.content);
        if (tag !== undefined) out.push(tag);
      }
    }
    return out;
  };

  const activeTaskTag = (phases: readonly TodoPhase[]): string | undefined => inProgressTags(phases)[0];

  const todoTaskWallclockMs = (tag: string, now: number): number => {
    const budget = board.taskBudgets.get(tag);
    const base = Math.max(board.taskTime.get(tag) ?? 0, budget?.elapsedMs ?? 0);
    const anchor = todoTaskAnchors.get(tag);
    const raw = base + (anchor === undefined ? 0 : Math.max(0, now - anchor));
    const cap = budget?.seconds ?? null;
    return cap !== null && cap > 0 ? Math.min(raw, cap * 1_000) : raw;
  };

  /** Checkpoint one in-progress tag's elapsed wallclock to `todo-task-time`; keeps/resets its anchor. */
  const checkpointTodoAnchor = (id: string | undefined, tag: string, now: number, keepAnchor: boolean): void => {
    const anchor = todoTaskAnchors.get(tag);
    if (anchor === undefined) return;
    const base = Math.max(board.taskTime.get(tag) ?? 0, board.taskBudgets.get(tag)?.elapsedMs ?? 0);
    const elapsed = Math.max(0, Math.floor(base + Math.max(0, now - anchor)));
    if (id !== undefined) {
      const prior = board.taskTime.get(tag) ?? 0;
      const budgetElapsed = board.taskBudgets.get(tag)?.elapsedMs ?? 0;
      if (elapsed > prior || elapsed > budgetElapsed) {
        const event = buildTodoTaskTimeEvent(id, tag, elapsed, now);
        try {
          pi.appendEntry(EVENT_TYPE, event);
          applyEvent(board, event);
        } catch (error) {
          pi.logger.warn(`ViBoard: could not checkpoint todo task time for ${tag}: ${messageOf(error)}`);
        }
      }
    }
    if (keepAnchor) todoTaskAnchors.set(tag, now);
    else todoTaskAnchors.delete(tag);
  };

  const flushTodoTaskAnchors = (now: number, phases: readonly TodoPhase[], keepActive: boolean): void => {
    const id = todoThreadId();
    const active = new Set(inProgressTags(phases));
    for (const tag of active) checkpointTodoAnchor(id, tag, now, keepActive);
    if (!keepActive) {
      for (const tag of [...todoTaskAnchors.keys()]) if (!active.has(tag)) todoTaskAnchors.delete(tag);
    }
  };

  /** Start/stop task-time anchors across a phase snapshot change; leaving tags flush a checkpoint. */
  const syncTodoTaskAnchors = (now: number, prev: readonly TodoPhase[], next: readonly TodoPhase[]): void => {
    const id = todoThreadId();
    const prevActive = new Set(inProgressTags(prev));
    const nextActive = new Set(inProgressTags(next));
    for (const tag of prevActive) {
      if (!nextActive.has(tag)) checkpointTodoAnchor(id, tag, now, false);
    }
    for (const tag of nextActive) {
      if (!todoTaskAnchors.has(tag)) todoTaskAnchors.set(tag, now);
    }
    for (const tag of [...todoTaskAnchors.keys()]) {
      if (!nextActive.has(tag)) todoTaskAnchors.delete(tag);
    }
  };

  const todoTaskBudgetViewFor = (tag: string): TaskBudgetView => {
    const now = Date.now();
    const budget = board.taskBudgets.get(tag) ?? null;
    const spend = todoTaskSpend.get(tag) ?? { tokens: 0, cost: 0 };
    return todoTaskBudgetView(budget, spend, todoTaskWallclockMs(tag, now));
  };

  /** Context-tail lines for warned/exhausted task budgets. */
  const todoTaskBudgetAlerts = (now: number): string[] => {
    const lines: string[] = [];
    for (const [tag, budget] of board.taskBudgets) {
      const spend = todoTaskSpend.get(tag) ?? { tokens: 0, cost: 0 };
      const state = taskBudgetState(budget, spend, todoTaskWallclockMs(tag, now));
      const note = taskBudgetNote(tag, budget, state);
      if (note !== undefined) lines.push(note);
    }
    return lines;
  };

  const cloneBudgetMap = (source: ReadonlyMap<string, ThreadBudget>): Map<string, ThreadBudget> => {
    const out = new Map<string, ThreadBudget>();
    for (const [tag, budget] of source) {
      out.set(tag, {
        tokens: budget.tokens,
        cost: budget.cost,
        seconds: budget.seconds,
        elapsedMs: budget.elapsedMs,
      });
    }
    return out;
  };

  const captureTodoUndoState = (phases: readonly TodoPhase[]) => ({
    phases: cloneTodoPhases(phases),
    budgets: cloneBudgetMap(board.taskBudgets),
    times: new Map(board.taskTime),
    spend: new Map([...todoTaskSpend].map(([tag, spend]) => [tag, { ...spend }] as const)),
    anchors: new Map(todoTaskAnchors),
    taskCompletedAt: new Map(board.taskCompletedAt),
  });

  const todoLedgerWarn = (error: unknown): void => {
    if (todoLedgerWarned) return;
    todoLedgerWarned = true;
    pi.logger.warn(`ViBoard: could not rebuild the todo ledger: ${messageOf(error)}`);
  };

  /** Whether one branch entry can contribute ledger rows. */
  const todoLedgerRelevant = (entry: unknown): boolean => {
    if (typeof entry !== "object" || entry === null) return false;
    const type = Reflect.get(entry, "type");
    if (type === "custom") {
      const customType = Reflect.get(entry, "customType");
      if (customType === "user_todo_edit") return true;
      if (customType !== "omp-viboard") return false;
      const data = Reflect.get(entry, "data");
      if (typeof data !== "object" || data === null) return false;
      const kind = Reflect.get(data, "kind");
      return kind === "todo-actor" || kind === "todo-task-budget";
    }
    if (type !== "message") return false;
    const message = Reflect.get(entry, "message");
    return (
      typeof message === "object" &&
      message !== null &&
      Reflect.get(message, "role") === "toolResult" &&
      Reflect.get(message, "toolName") === "todo"
    );
  };

  /** Rebuild the ledger from the branch; only a new todo-relevant branch suffix pays a full scan. */
  const rebuildTodoLedger = (ctx: ExtensionContext, mode: "replace" | "merge"): void => {
    try {
      const branch = getBranchView(ctx);
      if (branch === undefined) return;
      const scan = todoLedgerScan;
      if (mode === "merge" && scan !== undefined && branch.length >= scan.length) {
        if (branch.length === scan.length) return;
        let relevant = false;
        for (let index = scan.length; index < branch.length; index += 1) {
          if (todoLedgerRelevant(branch[index])) {
            relevant = true;
            break;
          }
        }
        todoLedgerScan = { length: branch.length, last: branch[branch.length - 1] };
        if (!relevant) return;
      } else {
        todoLedgerScan = { length: branch.length, last: branch[branch.length - 1] };
      }
      const built = buildTodoLedger(branch);
      if (mode === "replace" || built.length >= todoLedgerEntries.length) {
        todoLedgerEntries = built;
        touchTodoLedger();
      }
    } catch (error) {
      todoLedgerWarn(error);
    }
  };

  const appendTodoBudgetEvents = (
    id: string,
    budgets: ReadonlyArray<{ tag: string; budget: ThreadBudget | null }>,
    now: number,
  ): void => {
    for (const entry of budgets) {
      const event = buildTodoTaskBudgetEvent(
        id,
        entry.tag,
        entry.budget === null
          ? null
          : { tokens: entry.budget.tokens, cost: entry.budget.cost, seconds: entry.budget.seconds },
        now,
        entry.budget?.elapsedMs ?? 0,
      );
      try {
        pi.appendEntry(EVENT_TYPE, event);
        applyEvent(board, event);
      } catch (error) {
        pi.logger.warn(`ViBoard: could not save the task budget for ${entry.tag}: ${messageOf(error)}`);
      }
    }
  };

  const appendTodoTimeEvents = (
    id: string,
    times: ReadonlyArray<{ tag: string; elapsedMs: number }>,
    now: number,
  ): void => {
    for (const entry of times) {
      if (!(entry.elapsedMs > 0)) continue;
      const event = buildTodoTaskTimeEvent(id, entry.tag, entry.elapsedMs, now);
      try {
        pi.appendEntry(EVENT_TYPE, event);
        applyEvent(board, event);
      } catch (error) {
        pi.logger.warn(`ViBoard: could not save the task time for ${entry.tag}: ${messageOf(error)}`);
      }
    }
  };

  /** Migrate/clear tag-keyed budgets and runtime attribution across a phases change. */
  const reconcileTodoTaskBudgets = (
    id: string,
    prev: readonly TodoPhase[],
    next: readonly TodoPhase[],
    now: number,
  ): void => {
    if (todoPhasesFingerprint(prev) === todoPhasesFingerprint(next)) return;
    const migration = migrateTaskBudgets(prev, next, board.taskBudgets, board.taskTime);
    appendTodoBudgetEvents(id, migration.budgets, now);
    appendTodoTimeEvents(id, migration.times, now);
    for (const [oldTag, newTag] of migration.rebind) {
      const spend = todoTaskSpend.get(oldTag);
      if (spend !== undefined) {
        todoTaskSpend.delete(oldTag);
        todoTaskSpend.set(newTag, { tokens: (todoTaskSpend.get(newTag)?.tokens ?? 0) + spend.tokens, cost: (todoTaskSpend.get(newTag)?.cost ?? 0) + spend.cost });
      }
      const anchor = todoTaskAnchors.get(oldTag);
      if (anchor !== undefined) {
        todoTaskAnchors.delete(oldTag);
        todoTaskAnchors.set(newTag, anchor);
      }
    }
    const nextTags = new Set(deriveTodoTaskTags(next).values());
    const prevTags = deriveTodoTaskTags(prev);
    for (const transition of diffTodoPhases(prev, next)) {
      if (transition.kind !== "removed" || transition.task === undefined) continue;
      const tag = prevTags.get(transition.task);
      if (tag !== undefined && !nextTags.has(tag) && !migration.rebind.has(tag)) {
        todoTaskSpend.delete(tag);
        todoTaskAnchors.delete(tag);
      }
    }
  };

  /** Restore checkpointed task budgets/times and runtime attribution captured before a commit (undo). */
  const restoreTodoUndoState = (
    id: string,
    snapshot: {
      budgets: Map<string, ThreadBudget>;
      times: Map<string, number>;
      spend: Map<string, ThreadSpend>;
      anchors: Map<string, number>;
      phases: TodoPhase[];
      taskCompletedAt: Map<string, number>;
    },
    now: number,
  ): void => {
    const tags = new Set([...board.taskBudgets.keys(), ...snapshot.budgets.keys()]);
    for (const tag of tags) {
      const current = board.taskBudgets.get(tag);
      const target = snapshot.budgets.get(tag);
      if (target === undefined) {
        if (current !== undefined) {
          const event = buildTodoTaskBudgetEvent(id, tag, null, now, 0);
          try {
            pi.appendEntry(EVENT_TYPE, event);
            applyEvent(board, event);
          } catch (error) {
            pi.logger.warn(`ViBoard: could not clear the task budget for ${tag}: ${messageOf(error)}`);
          }
        }
        continue;
      }
      const caps = { tokens: target.tokens, cost: target.cost, seconds: target.seconds };
      const changed =
        current === undefined ||
        current.tokens !== target.tokens ||
        current.cost !== target.cost ||
        current.seconds !== target.seconds ||
        current.elapsedMs !== target.elapsedMs;
      if (!changed) continue;
      const event = buildTodoTaskBudgetEvent(id, tag, caps, now, target.elapsedMs);
      try {
        pi.appendEntry(EVENT_TYPE, event);
        applyEvent(board, event);
      } catch (error) {
        pi.logger.warn(`ViBoard: could not restore the task budget for ${tag}: ${messageOf(error)}`);
      }
    }
    for (const [tag, elapsedMs] of snapshot.times) {
      if (elapsedMs <= (board.taskTime.get(tag) ?? 0)) continue;
      const event = buildTodoTaskTimeEvent(id, tag, elapsedMs, now);
      try {
        pi.appendEntry(EVENT_TYPE, event);
        applyEvent(board, event);
      } catch (error) {
        pi.logger.warn(`ViBoard: could not restore the task time for ${tag}: ${messageOf(error)}`);
      }
    }
    const completionKeys = new Set([...board.taskCompletedAt.keys(), ...snapshot.taskCompletedAt.keys()]);
    for (const task of completionKeys) {
      const current = board.taskCompletedAt.get(task);
      const target = snapshot.taskCompletedAt.get(task);
      if (current === target) continue;
      const event = buildTodoCompletionEvent(id, task, target ?? null, now);
      try {
        pi.appendEntry(EVENT_TYPE, event);
        applyEvent(board, event);
      } catch (error) {
        pi.logger.warn(`ViBoard: could not restore the task completion for ${task}: ${messageOf(error)}`);
      }
    }
    todoTaskSpend.clear();
    for (const [tag, spend] of snapshot.spend) todoTaskSpend.set(tag, { ...spend });
    todoTaskAnchors.clear();
    const active = new Set(inProgressTags(snapshot.phases));
    for (const tag of active) todoTaskAnchors.set(tag, now);
  };

  const clearTodoRetentionTimer = (): void => {
    todoRetentionGeneration += 1;
    if (todoRetentionTimer !== undefined) {
      todoRetentionTimer.ctx.clearTimer(todoRetentionTimer.timer);
      todoRetentionTimer = undefined;
    }
  };

  const resetTodoRetention = (): void => {
    clearTodoRetentionTimer();
    todoRetentionCtx = undefined;
    todoRetentionRetryAt = undefined;
    todoRetentionFailureLogged = false;
  };

  /**
   * Keep persisted completion timestamps in step with a snapshot: renames carry the old timestamp
   * to the new content, new completions seed at `now`, and removed, reopened, abandoned, or stale
   * records clear. Retention `0` writes nothing and clears the timer.
   */
  const reconcileTodoCompletions = (
    ctx: ExtensionContext,
    now: number,
    prev: readonly TodoPhase[],
    next: readonly TodoPhase[],
  ): void => {
    if (todoCompletedRetentionMs <= 0) {
      clearTodoRetentionTimer();
      return;
    }
    if (ctx.agent.kind !== "main") return;
    const id = todoThreadId();
    if (id === undefined) return;
    const completed = new Set<string>();
    for (const phase of next) {
      for (const task of phase.tasks) {
        if (task.status === "completed") completed.add(task.content);
      }
    }
    const desired = new Map(board.taskCompletedAt);
    for (const transition of diffTodoPhases(prev, next)) {
      if (transition.kind !== "renamed" || transition.previous === undefined || transition.task === undefined) continue;
      const prior = desired.get(transition.previous);
      if (prior === undefined) continue;
      desired.delete(transition.previous);
      if (completed.has(transition.task)) desired.set(transition.task, prior);
    }
    for (const task of completed) {
      if (!desired.has(task)) desired.set(task, now);
    }
    for (const task of [...desired.keys()]) {
      if (!completed.has(task)) desired.delete(task);
    }
    const keys = new Set([...board.taskCompletedAt.keys(), ...desired.keys()]);
    for (const task of keys) {
      const current = board.taskCompletedAt.get(task);
      const target = desired.get(task);
      if (current === target) continue;
      const event = buildTodoCompletionEvent(id, task, target ?? null, now);
      try {
        pi.appendEntry(EVENT_TYPE, event);
        applyEvent(board, event);
      } catch (error) {
        pi.logger.warn(`ViBoard: could not record the task completion for ${task}: ${messageOf(error)}`);
      }
    }
  };

  /** Arm the single host timer for the earliest completed task due to age out. */
  const armTodoRetention = (ctx?: ExtensionContext): void => {
    if (ctx !== undefined && ctx.agent.kind === "main") todoRetentionCtx = ctx;
    clearTodoRetentionTimer();
    if (todoCompletedRetentionMs <= 0) return;
    const armed = todoRetentionCtx;
    if (armed === undefined) return;
    const now = Date.now();
    let dueAt: number | undefined;
    for (const phase of todoPhases) {
      for (const task of phase.tasks) {
        if (task.status !== "completed") continue;
        const completedAt = board.taskCompletedAt.get(task.content);
        if (completedAt === undefined) continue;
        const at = completedAt + todoCompletedRetentionMs;
        if (dueAt === undefined || at < dueAt) dueAt = at;
      }
    }
    if (dueAt === undefined) return;
    if (todoRetentionRetryAt !== undefined && todoRetentionRetryAt > dueAt) dueAt = todoRetentionRetryAt;
    const generation = todoRetentionGeneration;
    const delay = Math.min(MAX_TIMER_DELAY_MS, Math.max(0, dueAt - now));
    todoRetentionTimer = {
      timer: armed.setTimeout(() => fireTodoRetention(generation), delay),
      ctx: armed,
    };
  };

  const fireTodoRetention = (generation: number): void => {
    if (generation !== todoRetentionGeneration) return;
    todoRetentionTimer = undefined;
    const ctx = todoRetentionCtx;
    if (ctx === undefined || ctx.agent.kind !== "main") return;
    if (todoCompletedRetentionMs <= 0) return;
    const now = Date.now();
    const due = new Set<string>();
    for (const phase of todoPhases) {
      for (const task of phase.tasks) {
        if (task.status !== "completed") continue;
        const completedAt = board.taskCompletedAt.get(task.content);
        if (completedAt === undefined) continue;
        if (completedAt + todoCompletedRetentionMs <= now) due.add(task.content);
      }
    }
    if (due.size === 0) {
      armTodoRetention(ctx);
      return;
    }
    const prev = cloneTodoPhases(todoPhases);
    const pruned = pruneCompletedTodoTasks(todoPhases, due);
    if (!pruned.ok) {
      if (!todoRetentionFailureLogged) {
        todoRetentionFailureLogged = true;
        pi.logger.warn(`ViBoard: could not remove aged completed tasks: ${pruned.error}`);
      }
      todoRetentionRetryAt = now + TODO_RETENTION_RETRY_MS;
      armTodoRetention(ctx);
      return;
    }
    if (!pruned.changed) {
      armTodoRetention(ctx);
      return;
    }
    const committed = commitTodoFromBoard(ctx, pruned.phases, "operator-retention", {
      action: "retention",
      retention: true,
    });
    if (committed.ok) {
      todoRetentionFailureLogged = false;
      todoRetentionRetryAt = undefined;
      reconcileTodoCompletions(ctx, now, prev, pruned.phases);
      armTodoRetention(ctx);
      return;
    }
    if (!todoRetentionFailureLogged) {
      todoRetentionFailureLogged = true;
      pi.logger.warn(`ViBoard: could not remove aged completed tasks: ${committed.error}`);
    }
    todoRetentionRetryAt = now + TODO_RETENTION_RETRY_MS;
    armTodoRetention(ctx);
  };

  /**
   * Commit a board-originated todo edit: host commit (live seam or branch fallback), then the
   * `todo-actor` provenance entry, budget/time migration (or undo restore), cache update and ledger.
   */
  const commitTodoFromBoard = (
    ctx: ExtensionContext,
    phases: readonly TodoPhase[],
    actor: TodoActorSource,
    options: { undo?: boolean; action?: string; removed?: boolean; retention?: boolean } = {},
  ): { ok: true } | { ok: false; error: string } => {
    if (ctx.agent.kind !== "main") return { ok: false, error: "ViBoard: the todo list belongs to the top-level session." };
    const checked = validateTodoPhases(phases);
    if (!checked.ok) return { ok: false, error: checked.error };
    const next = checked.phases;
    const id = todoThreadId() ?? ensureTodoThread(ctx);
    if (id === undefined) return { ok: false, error: "ViBoard: the TODO thread is unavailable." };
    const now = Date.now();
    const prev = cloneTodoPhases(todoPhases);
    const beforeSnapshot = captureTodoUndoState(prev);
    flushTodoTaskAnchors(now, prev, true);
    const committed = commitTodoSeam(
      ctx,
      next,
      (customType, data) => pi.appendEntry(customType, data),
      message => pi.logger.warn(message),
    );
    if (!committed.ok) return committed;
    const actorEvent = buildTodoActorEvent(id, actor, now);
    try {
      pi.appendEntry(EVENT_TYPE, actorEvent);
      applyEvent(board, actorEvent);
    } catch (error) {
      pi.logger.warn(`ViBoard: could not annotate the todo edit (${messageOf(error)}).`);
    }
    if (options.retention === true) {
      reconcileTodoTaskBudgets(id, prev, next, now);
    } else if (options.undo === true && todoUndoState !== undefined) {
      const target = todoUndoState;
      todoUndoState = undefined;
      restoreTodoUndoState(id, target, now);
    } else {
      reconcileTodoTaskBudgets(id, prev, next, now);
      todoUndoState = beforeSnapshot;
    }
    todoPhases = cloneTodoPhases(next);
    syncTodoTaskAnchors(now, prev, next);
    reconcileTodoCompletions(ctx, now, prev, next);
    appendTodoTransitions(diffTodoPhases(prev, next), now, actor, options.action);
    rebuildTodoLedger(ctx, "merge");
    if (options.retention !== true) todoBatchAccounted = true;
    armTodoRetention(ctx);
    bumpCardEpoch();
    bump();
    return { ok: true };
  };

  /** Read/commit cache refresh: live tracker with local handle, branch ledger and anchor sync. */
  const refreshTodoState = (
    ctx: ExtensionContext,
    options: { reconcile?: boolean; ledger?: "replace" | "merge" | "none" } = {},
  ): void => {
    if (ctx.agent.kind !== "main") return;
    const prev = todoPhases;
    let next: TodoPhase[];
    try {
      next = readTodoSeam(ctx);
    } catch (error) {
      pi.logger.warn(`ViBoard: could not refresh the todo list: ${messageOf(error)}`);
      next = prev;
    }
    if (todoPhasesFingerprint(prev) !== todoPhasesFingerprint(next)) {
      const now = Date.now();
      const id = todoThreadId();
      syncTodoTaskAnchors(now, prev, next);
      if (options.reconcile !== false && id !== undefined) reconcileTodoTaskBudgets(id, prev, next, now);
      todoPhases = cloneTodoPhases(next);
      reconcileTodoCompletions(ctx, now, prev, next);
      bump();
    }
    const ledgerMode = options.ledger ?? "merge";
    if (ledgerMode !== "none") rebuildTodoLedger(ctx, ledgerMode);
    armTodoRetention(ctx);
  };

  /** Fold a successful `todo` tool result into the cache even when the fake/old branch lags. */
  const applyTodoToolResult = (ctx: ExtensionContext, result: unknown): void => {
    const committed = committedTodoPhasesFromResult(result);
    if (committed === undefined) return;
    const next = committed.phases;
    if (todoPhasesFingerprint(todoPhases) === todoPhasesFingerprint(next)) return;
    const prev = todoPhases;
    const now = Date.now();
    const id = todoThreadId();
    syncTodoTaskAnchors(now, prev, next);
    if (id !== undefined) reconcileTodoTaskBudgets(id, prev, next, now);
    todoPhases = cloneTodoPhases(next);
    reconcileTodoCompletions(ctx, now, prev, next);
    appendTodoTransitions(diffTodoPhases(prev, next), now, "director-tool", committed.op);
    rebuildTodoLedger(ctx, "merge");
    armTodoRetention(ctx);
    bumpCardEpoch();
    bump();
  };

  const setTodoTaskBudget = (
    ctx: ExtensionContext,
    tag: string,
    caps: BudgetCaps | null,
  ): { ok: true } | { ok: false; error: string } => {
    if (ctx.agent.kind !== "main") return { ok: false, error: "ViBoard: task budgets belong to the top-level session." };
    const id = todoThreadId() ?? ensureTodoThread(ctx);
    if (id === undefined) return { ok: false, error: "ViBoard: the TODO thread is unavailable." };
    if (caps !== null) {
      const checks: Array<[string, number | null, number, boolean]> = [
        ["tokens", caps.tokens, MAX_BUDGET_TOKENS, true],
        ["cost", caps.cost, MAX_BUDGET_COST, false],
        ["seconds", caps.seconds, MAX_BUDGET_SECONDS, true],
      ];
      for (const [label, value, max, whole] of checks) {
        if (value === null) continue;
        if (
          typeof value !== "number" ||
          !Number.isFinite(value) ||
          value <= 0 ||
          value > max ||
          (whole && !Number.isInteger(value))
        ) {
          return { ok: false, error: `ViBoard: invalid ${label} task budget.` };
        }
      }
    }
    const now = Date.now();
    checkpointTodoAnchor(id, tag, now, true);
    const allUnset = caps === null || (caps.tokens === null && caps.cost === null && caps.seconds === null);
    const elapsedMs = todoTaskWallclockMs(tag, now);
    const event = buildTodoTaskBudgetEvent(id, tag, allUnset ? null : caps, now, allUnset ? 0 : elapsedMs);
    try {
      pi.appendEntry(EVENT_TYPE, event);
    } catch (error) {
      return { ok: false, error: `ViBoard: could not save the task budget (${messageOf(error)}).` };
    }
    if (!applyEvent(board, event)) return { ok: false, error: "ViBoard: the task budget could not be applied." };
    rebuildTodoLedger(ctx, "merge");
    bumpCardEpoch();
    bump();
    return { ok: true };
  };

  /** Charge one assistant call's billable usage to the task in_progress at generation. */
  const chargeDirectorTaskSpend = (usage: unknown, phases: readonly TodoPhase[]): void => {
    const tag = activeTaskTag(phases);
    if (tag === undefined) return;
    const tokens = billableTokens(usage);
    const cost = assistantCallCost(usage);
    addTaskSpend(tag, tokens, cost);
  };

  const briefTaskTag = (brief: string): string | undefined => matchTaskMarker(brief);

  /** Charge a settled worker-run delta to the task tag its brief binds (a no-op when unbound). */
  const chargeRunTaskSpend = (runId: string, delta: ThreadSpend): void => {
    const tag = runTaskTag.get(runId) ?? todoTaskBindingMap().get(runId);
    if (tag === undefined) return;
    addTaskSpend(tag, delta.tokens, delta.cost);
  };

  /** Prose status markers from main assistant text: existing tasks only, once per message, capped 8. */
  const handleTodoProseMarkers = (ctx: ExtensionContext, message: unknown, prose: string): void => {
    if (ctx.agent.kind !== "main" || sideTurnScope.getStore() === true) return;
    if (typeof message === "object" && message !== null) {
      if (todoMarkerSeen.has(message)) return;
      todoMarkerSeen.add(message);
    }
    const parsed = parseTodoMarkers(prose, todoPhases);
    if (parsed.length === 0) return;
    const applied = applyTodoMarkers(todoPhases, parsed);
    if (!applied.ok) {
      pi.logger.warn(`ViBoard: todo prose markers rejected: ${applied.error}`);
      return;
    }
    if (!applied.changed) return;
    const result = commitTodoFromBoard(ctx, applied.phases, "prose", { action: "marker" });
    if (!result.ok) pi.logger.warn(`ViBoard: todo prose markers could not commit: ${result.error}`);
  };

  /** One advisory line per work batch when no todo task accounts for it; never blocks a tool. */
  const takeTodoBatchNag = (): string | undefined => {
    if (!todoBatchWork) {
      todoBatchAccounted = false;
      return undefined;
    }
    const work = todoBatchWork;
    const accounted = todoBatchAccounted;
    todoBatchWork = false;
    todoBatchAccounted = false;
    if (!work || accounted) return undefined;
    const counts = todoCounts(todoPhases);
    if (counts.total === 0) {
      return "[ViBoard] The TODO list is empty while work is happening. If this has steps, create tasks with the todo tool (init/append) and start one.";
    }
    if (counts.open === 0) {
      return "[ViBoard] Every todo task is done but work continues. Add the next task with the todo tool and start it.";
    }
    if (counts.inProgress === 0) {
      return '[ViBoard] This work is not on an active todo task. Start one with the todo tool (op:"start") or a {{todo:start <tag>}} marker; add unlisted work with todo op:"append".';
    }
    return undefined;
  };

  const todoTaskContextBlock = (now: number): string[] => {
    const blocks: string[] = [];
    if (todoCounts(todoPhases).open > 0) blocks.push(`[ViBoard] ${todoToolNote(todoPhases)}`);
    const alerts = todoTaskBudgetAlerts(now);
    if (alerts.length > 0) blocks.push(`[ViBoard] task budgets: ${alerts.join("; ")}`);
    return blocks;
  };

  /** Board-native `/todo` verbs: mutations commit with `operator-command` provenance; never hand off. */
  const todoBoardCommand = async (ctx: ExtensionContext, args: string): Promise<boolean> => {
    if (ctx.agent.kind !== "main") return true;
    refreshTodoState(ctx, { reconcile: true, ledger: "merge" });
    const id = todoThreadId() ?? ensureTodoThread(ctx);
    if (id === undefined) {
      if (openView !== undefined) openView.showNotice("ViBoard: the TODO thread is unavailable.", id);
      else ctx.ui.notify("ViBoard: the TODO thread is unavailable.", "warning");
      return true;
    }
    const outcome = await runTodoVerb(args, {
      phases: todoPhases,
      cwd: ctx.cwd,
      commit: (phases, action, opts) => commitTodoFromBoard(ctx, phases, "operator-command", { action, ...opts }),
      copy: async text => {
        try {
          return await (options.copyClipboard ?? copyTextToClipboard)(text);
        } catch (error) {
          return { ok: false, error: messageOf(error) };
        }
      },
    });
    if (outcome.selection !== undefined) openView?.revealTodo(id, outcome.selection);
    if (outcome.notice !== undefined) boardNotice(ctx, outcome.notice.text, id);
    else bump();
    return true;
  };

  /** The TODO thread's read header: dynamic subject, counts and open tasks with tags. */
  const todoReadNote = (): string => {
    const counts = todoCounts(todoPhases);
    const header = `TODO · ${todoSubject(todoPhases)} · ${todoHeaderText(todoPhases)} (${counts.total} task${counts.total === 1 ? "" : "s"})`;
    return `${header}\n${todoToolNote(todoPhases)}`;
  };

  /** Ledger rows newest first, capped at 500; one stable array per ledger version. */
  const todoLedgerView = (): TodoLedgerEntry[] => {
    if (todoLedgerViewCache?.version === todoLedgerVersion) return todoLedgerViewCache.view;
    const view = todoLedgerEntries.slice(-MAX_TODO_LEDGER_ROWS).reverse();
    todoLedgerViewCache = { version: todoLedgerVersion, view };
    return view;
  };

  /**
   * The Oversight thread records the director's prose: every assistant text part from the turn that
   * no tool call already posted in the same turn lands there as a director row. Thinking and tool
   * calls stay in the Stream pane only, and the mirror's own rows never join the dedupe set.
   */
  const mirrorTurnProse = (ctx: ExtensionContext, turnStart: number | undefined, prose: readonly string[]): void => {
    if (ctx.agent.kind !== "main" || turnStart === undefined || prose.length === 0) return;
    if (turnPostedOversight) return;
    const oversight = openThreads(board).find(thread => thread.kind === "oversight");
    if (oversight === undefined) return;
    const posted = new Set<string>();
    const oversightPosted: string[] = [];
    for (const thread of openThreads(board)) {
      for (const message of thread.messages) {
        if (message.author === "director" && message.at >= turnStart) {
          posted.add(message.text.trim());
          if (thread.kind === "oversight") oversightPosted.push(message.text);
        }
      }
    }
    let appended = false;
    for (const text of prose) {
      // Board strips prose markers from the mirror; the host keeps the raw assistant message.
      // shortcut: prose over one message row is truncated so the row survives replay validation
      const body = stripTodoMarkers(text).slice(0, MAX_MESSAGE);
      if (body.trim() === "") continue;
      if (posted.has(body)) continue;
      // The same reply posted to Oversight this turn can differ by markdown and a word or two.
      if (oversightPosted.some(existing => nearDuplicate(existing, body))) continue;
      const event = buildPostEvent(oversight.id, body, undefined, Date.now());
      try {
        pi.appendEntry(EVENT_TYPE, event);
      } catch (error) {
        pi.logger.warn(`ViBoard: could not record turn prose (${messageOf(error)}); row skipped.`);
        continue;
      }
      applyEvent(board, event);
      mirroredProse.add(body);
      oversightPosted.push(body);
      appended = true;
    }
    if (!appended) return;
    afterBoardChange(ctx);
  };

  /**
   * The host pins a failed request's error above its editor for any assistant message with
   * `stopReason: "error"` and a non-empty `errorMessage`, whatever the reply did with tools. The
   * board mirrors that pinned line: one labelled `Error` row in the open Oversight thread. It is a
   * notice, never the director's words, so it arms no deadline and moves no waiting word.
   */
  const mirrorTurnError = (ctx: ExtensionContext, message: unknown): void => {
    if (ctx.agent.kind !== "main") return;
    if (typeof message !== "object" || message === null || !("stopReason" in message)) return;
    if (message.stopReason !== "error") return;
    // A retry that recovered renders as a compact note in the host; only the terminal failure mirrors.
    const recovery = "retryRecovery" in message ? message.retryRecovery : undefined;
    const status = typeof recovery === "object" && recovery !== null && "status" in recovery ? recovery.status : undefined;
    if (status === "superseded" || status === "recovered") return;
    const reported = "errorMessage" in message && typeof message.errorMessage === "string" ? message.errorMessage : "";
    // The host's persisted sentinel for an expected internal abort; it never paints a red banner.
    if (reported === "__omp.silent_abort__") return;
    // shortcut: error text over one message row is truncated so the row survives replay validation
    const text = sanitizeText(reported)
      .replace(/\r\n?/g, "\n")
      .trim()
      .slice(0, MAX_MESSAGE);
    if (text === "") return;
    const oversight = openThreads(board).find(thread => thread.kind === "oversight");
    if (oversight === undefined || mirroredErrors.has(text)) return;
    const event = buildPostEvent(oversight.id, text, undefined, Date.now(), "Error", "error");
    try {
      pi.appendEntry(EVENT_TYPE, event);
    } catch (error) {
      pi.logger.warn(`ViBoard: could not record turn error (${messageOf(error)}); row skipped.`);
      return;
    }
    applyEvent(board, event);
    mirroredErrors.add(text);
    afterBoardChange(ctx);
  };

  /**
   * The host's advisor notes review the turn instead of speaking for a side: they land in the open
   * Oversight thread as one `Advisor` row, and neither the waiting word nor a deadline moves.
   */
  const mirrorAdvisorNotes = (ctx: ExtensionContext, message: unknown): void => {
    const text = formatAdvisorNotes(advisorNotesOf(message));
    if (text === "") return;
    const oversight = openThreads(board).find(thread => thread.kind === "oversight");
    if (oversight === undefined) return;
    // shortcut: one row is truncated so it survives replay validation, like mirrored prose
    const event = buildAdvisorEvent(oversight.id, text.slice(0, MAX_MESSAGE), Date.now());
    try {
      pi.appendEntry(EVENT_TYPE, event);
    } catch (error) {
      pi.logger.warn(`ViBoard: could not record advisor notes (${messageOf(error)}); row skipped.`);
      return;
    }
    applyEvent(board, event);
    refreshWidget(ctx);
    bump();
  };

  /** Append one notice row to every open non-IRC thread; a failed append skips that thread. */
  const postNoticeToOpenThreads = (text: string, label: string, warn: string): boolean => {
    let appended = false;
    for (const thread of openThreads(board)) {
      if (thread.kind === "irc") continue;
      const event = buildPostEvent(thread.id, text, undefined, Date.now(), label, "compaction");
      try {
        pi.appendEntry(EVENT_TYPE, event);
      } catch (error) {
        pi.logger.warn(`ViBoard: could not record ${warn} (${messageOf(error)}); row skipped.`);
        continue;
      }
      applyEvent(board, event);
      appended = true;
    }
    return appended;
  };

  /**
   * Compaction notice: one director row labelled `Compaction` in every open non-IRC thread, so the
   * operator reads where the context shrank. IRC mirrors keep only real messages, and a closed
   * thread gains none. Rows are appended before `applyEvent`, and a failed append skips its thread.
   */
  const mirrorCompaction = (ctx: ExtensionContext, before: unknown, after: unknown): void => {
    if (ctx.agent.kind !== "main") return;
    if (typeof before !== "number" || !Number.isFinite(before) || before <= 0) return;
    const tokensAfter = typeof after === "number" && Number.isFinite(after) ? after : undefined;
    const text = formatCompactResult({ beforeTokens: before, afterTokens: tokensAfter });
    if (!postNoticeToOpenThreads(text, COMPACTION_LABEL, "compaction notice")) return;
    afterBoardChange(ctx);
  };

  /**
   * The transcript mark for a context action: one labelled `Context` notice row in every open
   * non-IRC thread, deduped per thread, turn and action, so three elides in a turn paint one row.
   * Failures append nothing and warn; the move itself already happened in the request copy.
   */
  const mirrorContextUse = (
    ctx: ExtensionContext,
    move: { action: string; beforeTokens?: number; windowTokens?: number; afterTokens?: number; detail: string },
  ): void => {
    if (ctx.agent.kind !== "main") return;
    const turn = turnStartedAt ?? 0;
    const pending = openThreads(board).filter(
      thread => thread.kind !== "irc" && !contextNotices.has(`${thread.id}:${turn}:${move.action}`),
    );
    if (pending.length === 0) return;
    const text =
      move.beforeTokens !== undefined && move.windowTokens !== undefined && move.windowTokens > 0
        ? formatContextMove(move.beforeTokens, move.afterTokens, move.windowTokens, move.detail)
        : `context · ${move.detail}`;
    let appended = false;
    for (const thread of pending) {
      const event = buildPostEvent(thread.id, text, undefined, Date.now(), CONTEXT_LABEL, "compaction");
      try {
        pi.appendEntry(EVENT_TYPE, event);
      } catch (error) {
        pi.logger.warn(`ViBoard: could not record context notice (${messageOf(error)}); row skipped.`);
        continue;
      }
      applyEvent(board, event);
      contextNotices.set(`${thread.id}:${turn}:${move.action}`, true);
      appended = true;
    }
    if (!appended) return;
    afterBoardChange(ctx);
  };

  /**
   * One `Context` notice row in every open non-IRC thread, with no per-turn dedupe: a command's own
   * feedback (`/shake`, `/handoff --local`) is not a repeat of a model move, and two runs in one
   * turn each deserve their row.
   */
  const postContextRow = (ctx: ExtensionContext, text: string): void => {
    if (ctx.agent.kind !== "main") return;
    if (!postNoticeToOpenThreads(text, CONTEXT_LABEL, "context notice")) return;
    afterBoardChange(ctx);
  };

  /** The one Oversight row a discipline offence posts; the operator sees what the model was told. */
  const postContextNotice = (ctx: ExtensionContext, text: string): void => {
    const oversight = openThreads(board).find(thread => thread.kind === "oversight");
    if (oversight === undefined) return;
    const event = buildPostEvent(oversight.id, text, undefined, Date.now(), CONTEXT_LABEL, "compaction");
    try {
      pi.appendEntry(EVENT_TYPE, event);
    } catch (error) {
      pi.logger.warn(`ViBoard: could not record context notice (${messageOf(error)}); row skipped.`);
      return;
    }
    applyEvent(board, event);
    afterBoardChange(ctx);
  };

  /** Hide or show the skill only on a change: `unhideSkill` mid-session announces the skill again. */
  const syncContextSkill = (ctx: ExtensionContext, available: boolean): void => {
    if (ctx.agent.kind !== "main") return;
    if (contextSkillHidden === !available) return;
    contextSkillHidden = !available;
    try {
      const pending = available ? ctx.unhideSkill(CONTEXT_SKILL) : ctx.hideSkill(CONTEXT_SKILL);
      void Promise.resolve(pending).catch((error: unknown) => {
        contextSkillHidden = undefined;
        pi.logger.warn(
          `ViBoard: could not ${available ? "show" : "hide"} the ${CONTEXT_SKILL} skill: ${messageOf(error)}`,
        );
      });
    } catch (error) {
      contextSkillHidden = undefined;
      pi.logger.warn(`ViBoard: could not ${available ? "show" : "hide"} the ${CONTEXT_SKILL} skill: ${messageOf(error)}`);
    }
  };

  /** The effective state the tool, the hook, the skill and the prompt line all read. */
  const contextAvailable = (): boolean => contextKnob && discipline.revokedAt === undefined;

  /** The turn ledger, recreated whenever a new turn starts; a call outside a turn gets an empty one. */
  const turnLedger = (): TurnLedger => {
    if (ledgerTurn !== turnStartedAt) {
      ledgerTurn = turnStartedAt;
      ledger = contextLedger(turnStartedAt ?? 0);
    }
    return ledger;
  };

  const persistContextMarks = (): void => {
    try {
      pi.appendEntry(CONTEXT_ENTRY_TYPE, { v: 1, marks: contextMarks });
    } catch (error) {
      pi.logger.warn(`ViBoard: could not save the context marks: ${messageOf(error)}`);
    }
  };

  const persistDiscipline = (): void => {
    try {
      pi.appendEntry(CONTEXT_DISCIPLINE_TYPE, { v: 1, ...discipline });
    } catch (error) {
      pi.logger.warn(`ViBoard: could not save the context discipline: ${messageOf(error)}`);
    }
  };

  /**
   * One offence per turn: the first and second warn in the next prompt and on Oversight; the third
   * revokes the tool and the skill for this session. Judgement runs after the action it judges, so
   * the call that trips the third warning still completes.
   */
  const judgeContextTurn = (ctx: ExtensionContext, trips: readonly ContextTrip[]): void => {
    if (trips.length === 0 || turnStartedAt === undefined) return;
    if (discipline.revokedAt !== undefined || ledger.judged) return;
    ledger.judged = true;
    const strike = Math.min(WARNINGS_BEFORE_REVOKE, discipline.strikes + 1);
    discipline =
      strike >= WARNINGS_BEFORE_REVOKE
        ? { strikes: strike, revokedAt: Date.now(), reason: tripPhrase(trips) }
        : { strikes: strike };
    persistDiscipline();
    postContextNotice(ctx, contextNoticeText(strike, trips));
    if (strike >= WARNINGS_BEFORE_REVOKE) {
      pendingContextWarning = undefined;
      syncContextSkill(ctx, false);
      // The active-set drop must land now, not at the next turn: this turn's remaining tool-loop
      // requests would otherwise still offer a revoked tool.
      void syncTool(ctx);
    } else {
      pendingContextWarning = contextWarningNote(strike, trips);
    }
  };

  const contextViewFor = options.contextView ?? (() => readContextView(MAIN_AGENT_ID));
  const readContextSnapshot = async (): Promise<ContextViewSnapshot | undefined> => {
    try {
      return await contextViewFor();
    } catch (error) {
      pi.logger.warn(`ViBoard: could not read the context snapshot: ${messageOf(error)}`);
      return undefined;
    }
  };

  /** Anchor keys resolved against the current view; an unknown key refuses the whole call. */
  const resolveContextAnchors = (
    view: SnapshotView,
    items: readonly string[],
  ): { known: { key: string; anchor: ContextAnchor; tokens: number }[]; unknown: string[] } => {
    const byAnchor = entriesByAnchor(view);
    const known: { key: string; anchor: ContextAnchor; tokens: number }[] = [];
    const unknown: string[] = [];
    const seen = new Set<string>();
    for (const raw of items) {
      const item = raw.trim();
      const anchor = parseAnchorKey(item);
      const key = anchor === undefined ? undefined : anchorKey(anchor);
      const entry = key === undefined ? undefined : byAnchor.get(key);
      if (anchor === undefined || key === undefined || entry === undefined) {
        unknown.push(item);
        continue;
      }
      if (seen.has(key)) continue;
      seen.add(key);
      known.push({ key, anchor, tokens: entry.tokens });
    }
    return { known, unknown };
  };

  const noContextSnapshot = (action: string) => ({
    text: "ViBoard: the host context snapshot is unavailable here; nothing was changed.",
    details: { action, error: "no context" } as ViboardDetails,
    trips: [] as ContextTrip[],
  });

  /**
   * One `viboard_context` action. Returns the text and details the tool hands back plus this turn's trips;
   * the caller judges them once, after the action persisted. Numbers are host estimates throughout.
   */
  const runContextAction = async (
    ctx: ExtensionContext,
    params: { action: string; text?: string; items?: string[]; reason?: string; mode?: string; focus?: string },
  ): Promise<{ text: string; details: ViboardDetails; trips: ContextTrip[] }> => {
    const current = turnLedger();
    if (params.action === "status") {
      const snapshot = await readContextSnapshot();
      if (snapshot === undefined) return noContextSnapshot("status");
      const trips = noteStatus(current, {
        usedTokens: snapshot.breakdown.usedTokens,
        thresholdTokens: snapshot.breakdown.thresholdTokens,
      });
      return {
        text: snapshotText({ breakdown: snapshot.breakdown, view: snapshot.view, marks: contextMarks }),
        details: { action: "status" },
        trips,
      };
    }
    if (params.action === "elide") {
      const items = params.items ?? [];
      if (items.length === 0) {
        return {
          text: 'ViBoard: elide needs items — pass the anchor lines status printed ("call:…" or "msg:…"). Nothing was elided.',
          details: { action: "elide", error: "items empty" },
          trips: [],
        };
      }
      const snapshot = await readContextSnapshot();
      if (snapshot === undefined) return noContextSnapshot("elide");
      const { known, unknown } = resolveContextAnchors(snapshot.view, items);
      if (unknown.length > 0) {
        return {
          text: `ViBoard: unknown anchor${unknown.length === 1 ? "" : "s"} ${unknown.join(", ")}; call status for the anchors this session can elide. Nothing was elided.`,
          details: { action: "elide", error: "unknown anchor" },
          trips: [],
        };
      }
      const marked = new Set(
        contextMarks.filter((mark): mark is ElideMark => mark.kind === "elide").map(mark => anchorKey(mark.anchor)),
      );
      const fresh = known.filter(item => !marked.has(item.key));
      if (contextMarks.length + fresh.length > MAX_MARKS) {
        return {
          text: `ViBoard: the session holds ${contextMarks.length} context marks, the cap is ${MAX_MARKS}; restore old marks before adding more. Nothing was elided.`,
          details: { action: "elide", error: "mark limit" },
          trips: [],
        };
      }
      const now = Date.now();
      const added: ElideMark[] = fresh.map(item => ({
        kind: "elide",
        anchor: item.anchor,
        tokens: item.tokens,
        at: now,
      }));
      contextMarks = [...contextMarks, ...added].slice(-MAX_MARKS);
      if (added.length > 0) persistContextMarks();
      const tokens = fresh.reduce((sum, item) => sum + item.tokens, 0);
      const before = snapshot.breakdown.usedTokens;
      const detail =
        added.length === 0
          ? "already elided"
          : `${moveDetail("elide", added.length, tokens)}${params.reason === undefined || params.reason.trim() === "" ? "" : ` · ${params.reason.trim()}`}`;
      mirrorContextUse(ctx, {
        action: "elide",
        beforeTokens: before,
        windowTokens: snapshot.breakdown.contextWindow,
        afterTokens: Math.max(0, before - tokens),
        detail,
      });
      const trips: ContextTrip[] = [];
      const repeated = noteElide(current, known.map(item => item.key));
      if (repeated !== undefined) trips.push(repeated);
      if (current.elideCalls >= 3) trips.push("batch-ignored");
      return {
        text:
          added.length === 0
            ? "ViBoard: those anchors are already elided; the next request keeps their stand-ins."
            : `ViBoard: elided ${added.length} ${added.length === 1 ? "entry" : "entries"} (~${formatTokenCount(tokens)} tokens) from the next request; the full text stays in history://current/full and action restore brings it back.`,
        details: { action: "elide" },
        trips,
      };
    }
    if (params.action === "pin") {
      const text = (params.text ?? "").trim();
      if (text === "") {
        return {
          text: "ViBoard: pin needs text — the fact that must survive the next summary. Nothing was pinned.",
          details: { action: "pin", error: "text empty" },
          trips: [],
        };
      }
      if (text.length > MAX_PIN_TEXT) {
        return {
          text: `ViBoard: a pin is at most ${MAX_PIN_TEXT} characters; nothing was pinned.`,
          details: { action: "pin", error: "text too long" },
          trips: [],
        };
      }
      const pins = contextMarks.filter(mark => mark.kind === "pin").length;
      if (pins >= MAX_PINS) {
        return {
          text: `ViBoard: the session already carries ${MAX_PINS} pins; restore with no items to clear them before pinning more. Nothing was pinned.`,
          details: { action: "pin", error: "pin limit" },
          trips: [],
        };
      }
      contextMarks = [...contextMarks, { kind: "pin", text, at: Date.now() }];
      persistContextMarks();
      notePin(current);
      mirrorContextUse(ctx, { action: "pin", detail: moveDetail("pin", 1, 0) });
      return {
        text: "ViBoard: pinned; the next compaction's summary prompt carries it until restore drops it.",
        details: { action: "pin" },
        trips: [],
      };
    }
    if (params.action === "restore") {
      const elides = contextMarks.filter((mark): mark is ElideMark => mark.kind === "elide");
      if (contextMarks.length === 0) {
        return { text: "ViBoard: no context marks to restore.", details: { action: "restore" }, trips: [] };
      }
      const items = (params.items ?? []).map(item => item.trim()).filter(item => item !== "");
      let removed: ContextMark[];
      if (items.length === 0) {
        removed = [...contextMarks];
      } else {
        const wanted = new Set<string>();
        const unknown: string[] = [];
        for (const item of items) {
          const anchor = parseAnchorKey(item);
          if (anchor === undefined) unknown.push(item);
          else wanted.add(anchorKey(anchor));
        }
        const missing = [...wanted].filter(key => !elides.some(mark => anchorKey(mark.anchor) === key));
        if (unknown.length > 0 || missing.length > 0) {
          return {
            text: `ViBoard: no elide mark matches ${[...unknown, ...missing].join(", ")}; call status for the current marks. Nothing was restored.`,
            details: { action: "restore", error: "unknown anchor" },
            trips: [],
          };
        }
        removed = elides.filter(mark => wanted.has(anchorKey(mark.anchor)));
      }
      const removedSet = new Set(removed);
      contextMarks = contextMarks.filter(mark => !removedSet.has(mark));
      persistContextMarks();
      const elided = removed.filter((mark): mark is ElideMark => mark.kind === "elide");
      const clearedPins = removed.length - elided.length;
      const tokens = elided.reduce((sum, mark) => sum + mark.tokens, 0);
      const snapshot = await readContextSnapshot();
      const detail = `${moveDetail("restore", elided.length, tokens)}${clearedPins === 0 ? "" : ` · cleared ${clearedPins} ${clearedPins === 1 ? "pin" : "pins"}`}`;
      if (snapshot === undefined) {
        mirrorContextUse(ctx, { action: "restore", detail });
      } else {
        mirrorContextUse(ctx, {
          action: "restore",
          beforeTokens: snapshot.breakdown.usedTokens,
          windowTokens: snapshot.breakdown.contextWindow,
          afterTokens: Math.min(
            snapshot.breakdown.contextWindow,
            snapshot.breakdown.usedTokens + tokens,
          ),
          detail,
        });
      }
      const trips: ContextTrip[] = [];
      const sameTurn = noteRestore(current, removed.map(mark => mark.at));
      if (sameTurn !== undefined) trips.push(sameTurn);
      return {
        text: `ViBoard: restored ${removed.length} ${removed.length === 1 ? "mark" : "marks"}; their content returns on the next request.`,
        details: { action: "restore" },
        trips,
      };
    }
    // compact
    if (params.action !== "compact") {
      return {
        text: "ViBoard: unknown context action.",
        details: { action: String(params.action), error: "unknown action" },
        trips: [],
      };
    }
    const mode = (params.mode ?? "").trim();
    if (mode !== "" && !(COMPACT_MODES as readonly string[]).includes(mode)) {
      return {
        text: `ViBoard: ${mode} is not a compaction mode; pick one of ${COMPACT_MODES.join(", ")}. Nothing was queued.`,
        details: { action: "compact", error: "unknown mode" },
        trips: [],
      };
    }
    const focus = (params.focus ?? "").trim();
    if (focus.length > MAX_PIN_TEXT) {
      return {
        text: `ViBoard: a compaction focus is at most ${MAX_PIN_TEXT} characters; nothing was queued.`,
        details: { action: "compact", error: "focus too long" },
        trips: [],
      };
    }
    const request: ContextCompactRequest = {
      ...(mode === "" ? {} : { mode: mode as CompactMode }),
      ...(focus === "" ? {} : { focus }),
    };
    if (!queueCompaction(ctx, request)) {
      return {
        text: "ViBoard: a compaction is already queued for the end of this turn; nothing else was queued.",
        details: { action: "compact", error: "already queued" },
        trips: [],
      };
    }
    return {
      text: "ViBoard: compaction queued for the end of this turn; it runs after you stop, so a foreground abort cannot cut the current work.",
      details: { action: "compact" },
      trips: [],
    };
  };

  /**
   * Remember one queued compaction in the one slot the tool and the composer share; false when a
   * request already waits, so neither path silently drops the other's focus.
   */
  const queueCompaction = (ctx: ExtensionContext, request: ContextCompactRequest): boolean => {
    if (pendingContextCompact !== undefined) return false;
    pendingContextCompact = request;
    noteCompact(turnLedger());
    mirrorContextUse(ctx, {
      action: "compact",
      detail: `compaction requested${request.mode === undefined ? "" : ` (${request.mode})`}`,
    });
    return true;
  };

  /** One foreground compaction with the board overlay; false when another run already holds it. */
  const runCompactionNow = async (
    ctx: ExtensionContext,
    request: ContextCompactRequest,
    threadId?: string,
  ): Promise<boolean> => {
    const run = await startBoardCompaction(ctx);
    if (run === undefined) return false;
    try {
      await compactFor(ctx, request);
      finishCompaction(ctx, run, "done");
    } catch (error) {
      finishCompaction(ctx, run, "failed", messageOf(error));
      if (ctx.hasUI) boardNotice(ctx, `ViBoard: compaction failed (${messageOf(error)}).`, threadId);
    }
    return true;
  };

  /**
   * A composer compaction: run it now when the session is idle, else queue it for the turn's end.
   * The host's `/compact` also yields mid-turn; the extension API is foreground and would abort a
   * live turn, so the board never calls it from inside one.
   */
  const queueOrRunCompaction = async (
    ctx: ExtensionContext,
    request: ContextCompactRequest,
    threadId?: string,
  ): Promise<boolean> => {
    if (pendingContextCompact !== undefined) {
      boardNotice(ctx, "ViBoard: a compaction is already queued for the end of this turn; nothing else was queued.", threadId);
      return true;
    }
    if (idleHost(ctx)) {
      if (await runCompactionNow(ctx, request, threadId)) return true;
      boardNotice(ctx, "ViBoard: a compaction is already running; nothing else was started.", threadId);
      return true;
    }
    queueCompaction(ctx, request);
    boardNotice(ctx, "ViBoard: compaction queued for the end of this turn.", threadId);
    return true;
  };

  /** Drain the tool's queued compaction at the terminal `agent_end` of the turn that asked. */
  const drainContextCompact = async (ctx: ExtensionContext): Promise<void> => {
    const request = pendingContextCompact;
    pendingContextCompact = undefined;
    if (request === undefined || ctx.agent.kind !== "main") return;
    await runCompactionNow(ctx, request);
  };

  /**
   * Offer a plan thread to a topic that has outgrown a topic. Runs fire-and-forget from `agent_end`,
   * posts the form itself so the offer costs the director no turn, and treats a judge failure as no
   * vote: the heuristic stands when there is no judge role or the call fails. The offer row plus its
   * answer row are the only record; a stale vote is dropped by the thread identity and message count.
   */
  const considerPlanOffer = async (ctx: ExtensionContext): Promise<void> => {
    if (planOfferInFlight) return;
    if (ctx.agent.kind !== "main" || !ctx.hasUI || ctx.mode !== "tui") return;
    if (!vibeActive(ctx) || openView === undefined) return;
    const candidate = orderedOpenThreads(board).find(thread => planOfferCandidate(thread));
    if (candidate === undefined) return;
    planOfferInFlight = true;
    const target = candidate;
    const snapshot = { id: candidate.id, count: candidate.messages.length };
    try {
      const transcript = planOfferTranscript(candidate);
      const judge = options.planCandidateJudge;
      let vote: JudgeVote | undefined;
      try {
        vote = judge
          ? await judge(candidate.title, transcript)
          : await runSideTurn(() => askPlanCandidate(ctx, candidate.title, transcript));
      } catch (error) {
        // A judge failure is no vote; the heuristic alone decides, like the await nudge.
        pi.logger.warn(`ViBoard: could not judge whether ${snapshot.id} should be offered a plan: ${messageOf(error)}`);
        vote = undefined;
      }
      const thread = board.threads.get(snapshot.id);
      if (thread !== target) return;
      if (thread.status !== "open" || thread.kind !== "topic") return;
      if (thread.messages.length !== snapshot.count) return;
      if (!planOfferCandidate(thread)) return;
      if (vote !== undefined && !vote.verdict) {
        recordDecision(
          ctx,
          thread.id,
          "plan-offer",
          judgeDecisionText(
            "Should this conversation become a plan",
            vote.verdict,
            vote.score,
            vote.threshold,
          ),
        );
        return;
      }
      const event = buildPostEvent(thread.id, PLAN_OFFER_TEXT, planOfferHtml(), Date.now());
      try {
        pi.appendEntry(EVENT_TYPE, event);
      } catch (error) {
        pi.logger.warn(`ViBoard: could not post the plan offer on ${thread.id}: ${messageOf(error)}`);
        return;
      }
      applyEvent(board, event);
      afterBoardChange(ctx);
      if (vote !== undefined) {
        recordDecision(
          ctx,
          thread.id,
          "plan-offer",
          judgeDecisionText(
            "Should this conversation become a plan",
            vote.verdict,
            vote.score,
            vote.threshold,
          ),
        );
      }
    } catch (error) {
      pi.logger.warn(`ViBoard: could not finish the plan offer on ${snapshot.id}: ${messageOf(error)}`);
    } finally {
      planOfferInFlight = false;
    }
  };

  // IRC mirrors expire in the background: a quiet board must still drop a yielded worker's card.
  let ircTimer: Timer | undefined;
  let ircCtx: ExtensionContext | undefined;
  let ircIdleMs = DEFAULT_KNOBS.ircMirrorIdleSeconds * 1_000;

  // The card activity shimmer animates on our own ticks: the board repaints only on host events otherwise.
  // 15 fps cap (host's loader runs 33 ms); every tick is a whole-board render.
  const SHIMMER_REPAINT_MS = 66;
  let shimmerTimer: { timer: Timer; ctx: ExtensionContext } | undefined;
  /**
   * One contained probe timer while the idle main session shows a worker pending state. Worker
   * lifecycle/delivery changes have no extension hook, so the probe refreshes the indicator until
   * the pending state clears, a turn starts, the board closes, or the session shuts down.
   */
  let pendingTimer: { timer: Timer; ctx: ExtensionContext } | undefined;
  let pendingCtx: ExtensionContext | undefined;
  let pendingLabelShown: string | undefined;
  const clearPendingTimer = (): void => {
    if (pendingTimer !== undefined) pendingTimer.ctx.clearTimer(pendingTimer.timer);
    pendingTimer = undefined;
    pendingLabelShown = undefined;
  };
  const pendingWatchActive = (ctx: ExtensionContext): boolean =>
    openView !== undefined &&
    !(!idleHost(ctx) && feed.active) &&
    workerPendingLabel() !== undefined;
  /** Repaint and reschedule only while the pending state is active; a cleared state leaves no timer. */
  const firePendingProbe = (): void => {
    pendingTimer = undefined;
    const ctx = pendingCtx;
    if (ctx === undefined) {
      pendingLabelShown = undefined;
      return;
    }
    const label = pendingWatchActive(ctx) ? workerPendingLabel() : undefined;
    if (label !== pendingLabelShown) {
      pendingLabelShown = label;
      bump();
    }
    armPendingTimer(ctx);
  };
  const armPendingTimer = (ctx: ExtensionContext): void => {
    pendingCtx = ctx;
    const label = pendingWatchActive(ctx) ? workerPendingLabel() : undefined;
    if (label === undefined) {
      clearPendingTimer();
      return;
    }
    pendingLabelShown = label;
    if (pendingTimer !== undefined) return;
    pendingTimer = { timer: ctx.setTimeout(firePendingProbe, PENDING_PROBE_MS), ctx };
  };
  let shimmerCtx: ExtensionContext | undefined;
  /** The board's shimmer style for this open board; undefined paints the rows statically. */
  let shimmerMode: ShimmerMode | undefined;
  /** The one compaction run the board paints (board or host); runtime only. */
  let compactRun: CompactRun | undefined;
  /** True while a board run is taking its host snapshot, before the run slot exists. */
  let compactStarting = false;
  /** The contained timer that clears a settled run after its hold. */
  let compactHold: { timer: Timer; ctx: ExtensionContext } | undefined;
  /** One 1 s host timer while the board is open: refreshes the main and live-mirror meter entries. */
  let meterTimer: { timer: Timer; ctx: ExtensionContext } | undefined;
  /**
   * Whether any card's live activity line is animating: the main session's streaming turn, or a
   * displayed mirror whose run still works — selected or not, since every mirror carries its own row.
   */
  const shimmerWorking = (): boolean => {
    if (openView === undefined) return false;
    // A disabled mode (or reduced motion) paints the rows statically; our timer must not animate them.
    if (shimmerMode === undefined) return false;
    // Deferred prompts in the composer shimmer their markers on the same clock.
    if (openView.composerShimmer()) return true;
    // A plan card still drafting shimmers its `drafting plan` row while the board is open.
    if (openView.draftingPlanVisible()) return true;
    // The viewed agent's running speculative-compaction tick pulses on the same 66 ms clock.
    if (viewedMeter()?.speculationState === "running") return true;
    // The compaction overlay's scan and delete sweep are time-derived: these ticks are their clock.
    if (compactRun?.phase === "running") return true;
    if (compactDeleteActive(compactRun, Date.now())) return true;
    // The Input strip's phase label keeps shimmering through the settled landing hold.
    if (
      compactRun !== undefined &&
      compactRun.phase !== "failed" &&
      compactStage(compactRun, Date.now()) !== undefined
    ) {
      return true;
    }
    // The same oracle `statusFacts` reads, applied to the session's own line only: a missed run-end
    // leaves `feed.active` set while the host reports idle. Mirrors below are unaffected.
    if (feed.active && !idleHost(shimmerCtx)) return true;
    return irc.threads().some(thread => {
      const runId = irc.runId(thread.id);
      return runId !== undefined && runActivity(runId) !== undefined;
    });
  };

  const clearShimmerTimer = (): void => {
    if (shimmerTimer !== undefined) shimmerTimer.ctx.clearTimer(shimmerTimer.timer);
    shimmerTimer = undefined;
  };

  /** One timer while a displayed activity line animates and the board is open; idempotent while it ticks. */
  const armShimmer = (ctx: ExtensionContext): void => {
    shimmerCtx = ctx;
    if (!shimmerWorking()) {
      clearShimmerTimer();
      return;
    }
    if (shimmerTimer !== undefined) return;
    const armCtx = ctx;
    const tick = (): void => {
      shimmerTimer = undefined;
      // Paint before deciding: a gate that went quiet mid-run (missed run-end, ended mirror)
      // still redraws once, so the idle frame replaces the last shimmer frame.
      openView?.invalidate();
      if (shimmerWorking()) armShimmer(armCtx);
    };
    shimmerTimer = { timer: armCtx.setTimeout(tick, SHIMMER_REPAINT_MS), ctx: armCtx };
  };

  const clearMeterTimer = (): void => {
    if (meterTimer !== undefined) meterTimer.ctx.clearTimer(meterTimer.timer);
    meterTimer = undefined;
  };
  /** Refresh meter extras every second while the board is open, so transitions with no hook land. */
  const armMeterTimer = (ctx: ExtensionContext): void => {
    clearMeterTimer();
    if (openView === undefined) return;
    const tick = (): void => {
      meterTimer = undefined;
      if (openView === undefined) return;
      runUsageReads.clear();
      bumpCardEpoch();
      refreshMeterExtras(ctx);
      armMeterTimer(ctx);
    };
    meterTimer = { timer: ctx.setTimeout(tick, 1_000), ctx };
  };

  /** Whether any mirror is parked, i.e. a card is counting down to its expiry. */
  const ircParked = (): boolean => irc.threads().some(thread => irc.parkedAt(thread.id) !== undefined);
  /**
   * Whether a displayed card counts down: a board deadline (the same `min(nextAt, hardAt)` test
   * `updateCountdown` makes) or a parked mirror's expiry. Without an open board a deadline needs no
   * frame; the mirror tick still runs so expiry stays punctual.
   */
  const countdownVisible = (): boolean =>
    (openView !== undefined && queued.length > 0) ||
    (openView !== undefined &&
      deadlineWaits(deadlineConfig).some(wait => Number.isFinite(Math.min(wait.state.nextAt, wait.state.hardAt)))) ||
    (openView !== undefined && compactRun?.phase === "running" && shimmerMode === undefined) ||
    (ircIdleMs > 0 && ircParked());
  /** Whether the armed timer is the 1s countdown tick rather than the idle-window sample. */
  let clockTicking = false;
  /** The cadence the running timer was armed with, so an unchanged one keeps its timer. */
  let clockMs: number | undefined;

  /** Drop expired mirrors, repaint a countdown, then keep ticking while the clock has work. */
  const fireClock = (): void => {
    ircTimer = undefined;
    // A run the registry still reports running keeps its card: a parked stamp alone must not drop it.
    // `0` keeps every mirror, so a countdown tick must not prune when expiry is off.
    const running = ircIdleMs > 0 ? new Set(getRunningSubagentBadgeAgentIds(AgentRegistry.global())) : undefined;
    if (running !== undefined && irc.prune(Date.now(), ircIdleMs, id => running.has(id))) {
      bump();
      if (ircCtx !== undefined) refreshWidget(ircCtx);
    } else if (clockTicking) {
      // Nothing expired, but a card's second tick still needs a frame.
      bump();
    }
    armClock();
  };
  /**
   * A visible countdown ticks each second; otherwise a fifth of the idle window, so a parked card
   * goes within 1.2x of it (floored at 1s, capped at 60s). An unchanged cadence keeps its running
   * timer, so a busy board never postpones the sweep it already has.
   */
  const armClock = (ctx?: ExtensionContext): void => {
    if (ctx !== undefined) ircCtx = ctx;
    if (ircCtx === undefined) return;
    const ticking = countdownVisible();
    const delay = ticking
      ? 1_000
      : ircIdleMs > 0 && irc.threads().length > 0
        ? Math.min(60_000, Math.max(1_000, ircIdleMs / 5))
        : undefined;
    if (ircTimer !== undefined && delay === clockMs && ticking === clockTicking) return;
    if (ircTimer !== undefined) ircCtx.clearTimer(ircTimer);
    ircTimer = undefined;
    clockMs = delay;
    clockTicking = ticking;
    if (delay === undefined) return;
    ircTimer = ircCtx.setTimeout(fireClock, delay);
  };

  /** Drop a settled run's hold timer through the context that armed it. */
  const clearCompactHold = (): void => {
    if (compactHold !== undefined) compactHold.ctx.clearTimer(compactHold.timer);
    compactHold = undefined;
  };

  /** The `/context` snapshot for a compaction run; a missing or throwing loader reads as absent. */
  const readCompactMap = async (): Promise<CompactMap | undefined> => {
    try {
      return await (options.compactMap?.() ?? readCompactionMap(MAIN_AGENT_ID));
    } catch {
      return undefined;
    }
  };

  /**
   * Start one board-initiated compaction run: the `/context` snapshot first (import and tokenization
   * cost must not read as compaction time), then the run slot, then the footer/overlay repaint. A
   * rejected or missing snapshot still starts the run, painting the status bands. Undefined when a
   * board run is already starting or running, so a double press cannot ask the host twice.
   */
  const startBoardCompaction = async (ctx: ExtensionContext): Promise<CompactRun | undefined> => {
    if (compactStarting || compactRun?.initiator === "board") return undefined;
    compactStarting = true;
    const map = await readCompactMap();
    compactStarting = false;
    const active = compactRun;
    // Any run that appeared during the await wins: the host may have announced its own compaction.
    if (active !== undefined) return undefined;
    const run: CompactRun = {
      initiator: "board",
      phase: "running",
      startedAt: Date.now(),
      ...(map === undefined ? {} : { map, beforeTokens: map.used }),
    };
    compactRun = run;
    clearCompactHold();
    bump();
    // Reduced motion repaints the elapsed label from the 1s clock; with shimmer the 66 ms ticks do it.
    armClock(ctx);
    return run;
  };

  /**
   * Settle a run (board or host). A run that finishes in under the reveal never paints the panel
   * (a failure always shows); a settled one holds its result, then clears through its own timer.
   */
  const finishCompaction = (
    ctx: ExtensionContext,
    run: CompactRun | undefined,
    phase: CompactPhase,
    error?: string,
  ): void => {
    if (run === undefined) return;
    run.summarizing = undefined;
    run.phase = phase;
    run.finishedAt = Date.now();
    if (error !== undefined) run.error = error;
    if (phase === "settling") {
      bump();
      return;
    }
    if (phase !== "failed" && run.finishedAt - run.startedAt < COMPACT_REVEAL_MS) {
      if (compactRun === run) compactRun = undefined;
      bump();
      return;
    }
    clearCompactHold();
    // The done hold counts from the animation's landing, not the commit: a settled run keeps its
    // finished frame readable after the sweep and shimmer end.
    const hold = phase === "failed" ? COMPACT_FAILED_HOLD_MS : Math.max(0, compactDismissAt(run) - Date.now());
    compactHold = {
      timer: ctx.setTimeout(() => {
        compactHold = undefined;
        if (compactRun === run) compactRun = undefined;
        bump();
      }, hold),
      ctx,
    };
    bump();
  };

  /** The committed entry's authoritative counts land on the active run (board or host). */
  const noteCompactCommit = (before: unknown, after: unknown): void => {
    const run = compactRun;
    if (run === undefined || run.phase === "done" || run.phase === "failed") return;
    if (typeof before === "number" && Number.isFinite(before) && before > 0) run.beforeTokens = before;
    if (typeof after === "number" && Number.isFinite(after)) {
      run.afterTokens = after;
      // The map's dropped cells sweep out from the moment the committed pair lands.
      run.deleteStartedAt ??= Date.now();
    }
    // The running clears stop where they got: the settled sweep starts from that arrangement.
    run.clearedTokens = compactClearedTokens(run, Date.now());
    // The summarize window ends when the host commits; the delete sweep takes over the map.
    run.summarizing = undefined;
  };

  /**
   * The board's per-frame read. A host run whose handle stopped compacting is stale (a missed
   * `auto_compaction_end`); this clears it without a repaint request, so a render cannot loop.
   */
  const compactRunNow = (): CompactRun | undefined => {
    const run = compactRun;
    if (run?.initiator !== "host" || run.phase !== "running") return run;
    try {
      const handle = AgentRegistry.global().get(MAIN_AGENT_ID)?.session;
      if (handle && isAgentViewSession(handle) && handle.isCompacting === false) compactRun = undefined;
    } catch {
      // A handle that throws keeps the run; the end event owns the normal clear.
    }
    return compactRun;
  };

  /** Worker tooling is available when the test seam is present or the local main session supports it. */
  const workerCapability = (ctx: ExtensionContext): boolean => {
    if (options.workerHost !== undefined) return true;
    const session = localMainSession(ctx.agent.id);
    return session !== undefined && workerHostAvailable(session, ctx);
  };

  const syncTool = async (ctx: ExtensionContext): Promise<void> => {
    if (ctx.agent.kind !== "main") return;
    let vibe = false;
    try {
      vibe = ctx.sessionModes?.getState().vibe.status === "active";
    } catch {
      return;
    }
    // The viboard_context tool rides the same answer the handler and the skill read: knob on and not revoked.
    const knobs = await knobsFor(ctx);
    const capability = workerCapability(ctx);
    const liveWorkers = workerRuntime !== undefined && workerRuntime.workers().some(worker => worker.state !== "dead");
    const wantWorkers = capability && (vibe || liveWorkers);
    const wantedList = vibe
      ? [
          ...VIBOARD_TOOLS,
          ...(knobs.contextTool && discipline.revokedAt === undefined ? [CONTEXT_TOOL_NAME] : []),
          ...(wantWorkers ? VIBOARD_WORKER_TOOLS : []),
          ...(wantWorkers ? [WAIT_TOOL_NAME] : []),
        ]
      : wantWorkers
        ? [...VIBOARD_WORKER_TOOLS.filter(name => name !== VIBOARD_WORKER_TOOL_NAMES.spawn), WAIT_TOOL_NAME]
        : [];
    const wanted = new Set<string>(wantedList);
    const active = pi.getActiveTools();
    const owned = new Set<string>([...VIBOARD_TOOLS, CONTEXT_TOOL_NAME, ...VIBOARD_WORKER_TOOLS]);
    // Mask the host's vibe_* tools and bash task tool while vibe is active on a worker-capable host.
    const masked = vibe && capability ? new Set<string>([...MASKED_VIBE_TOOLS, "task"]) : undefined;
    const rest = active.filter(
      name => !owned.has(name) && !wanted.has(name) && (masked === undefined || !masked.has(name)),
    );
    const next = [...rest, ...wantedList];
    const synced = next.length === active.length && next.every(name => active.includes(name));
    if (!synced) {
      try {
        await pi.setActiveTools(next);
      } catch (error) {
        pi.logger.warn(`ViBoard: could not ${vibe ? "activate" : "deactivate"} tool: ${messageOf(error)}`);
        return;
      }
    }
    if (lastVibe !== vibe) {
      lastVibe = vibe;
      pi.logger.debug(`ViBoard: tool ${vibe ? "active" : "inactive"}`);
    }
  };

  const persistDraft = (threadId: string, text: string): void => {
    if ((drafts.get(threadId) ?? "") === text) return;
    if (text) drafts.set(threadId, text);
    else drafts.delete(threadId);
    try {
      pi.appendEntry(DRAFT_TYPE, buildDraftEvent(threadId, text, Date.now()));
    } catch (error) {
      pi.logger.warn(`ViBoard: could not save the draft: ${messageOf(error)}`);
    }
  };

  const persistPaneShape = (key: string, shape: PaneShape | undefined): void => {
    const current = paneShapes.get(key);
    if (shape === undefined) {
      if (current === undefined) return;
      paneShapes.delete(key);
      try {
        pi.appendEntry(PANE_SHAPE_TYPE, buildPaneShapeEvent(key, null, Date.now()));
      } catch (error) {
        pi.logger.warn(`ViBoard: could not save the pane shape: ${messageOf(error)}`);
      }
      return;
    }
    if (
      current !== undefined &&
      current.leftColumnPercent === shape.leftColumnPercent &&
      current.threadsPercent === shape.threadsPercent &&
      current.conversationPercent === shape.conversationPercent
    ) {
      return;
    }
    paneShapes.set(key, shape);
    try {
      pi.appendEntry(PANE_SHAPE_TYPE, buildPaneShapeEvent(key, shape, Date.now()));
    } catch (error) {
      pi.logger.warn(`ViBoard: could not save the pane shape: ${messageOf(error)}`);
    }
  };

  /** True while the director works: a turn is open and the host does not report itself idle. */
  const inFlight = (ctx: ExtensionContext): boolean =>
    ctx.agent.kind === "main" && turnStartedAt !== undefined && !idleHost(ctx);

  /**
   * Held items that will become a Conversation row. The band is view-only: nothing here is a
   * `Message`, and only the commit turns one into one.
   */
  const pendingReplies = (): readonly PendingReply[] =>
    queued.flatMap(item =>
      item.threadId === undefined || item.queuedAt === undefined || item.rowText === undefined
        ? []
        : [
            {
              threadId: item.threadId,
              queuedAt: item.queuedAt,
              text: item.rowText,
              ...(item.data ? { data: item.data } : {}),
              ...(item.notice ? { notice: item.notice } : {}),
            },
          ],
    );

  /** Close an open thread after its operator row is stored: plan `save` or an agreed close request. */
  const closeCommittedThread = (
    ctx: ExtensionContext,
    threadId: string,
    reason: "save" | "close-request",
    acceptedAnswer?: string,
  ): void => {
    const thread = board.threads.get(threadId);
    if (thread?.status !== "open") return;
    const openChildren = openQuestionChildIds(board, threadId);
    if (openChildren.length > 0) {
      const ids = openChildren.map(id => `[${id}]`).join(", ");
      pi.logger.warn(
        `ViBoard: thread ${threadId} still has open QUESTION children (${openChildren.join(", ")}); not closing.`,
      );
      ctx.ui.notify(
        `ViBoard: thread ${threadId} still has open QUESTION ${
          openChildren.length === 1 ? "child" : "children"
        } (${ids}); not closed.`,
        "warning",
      );
      return;
    }
    const closeAt = Date.now();
    let close: CloseEvent;
    if (thread.kind === "question") {
      const cleaned =
        acceptedAnswer === undefined ? "" : sanitizeText(acceptedAnswer.replace(/\r\n?/g, "\n")).trim();
      if (cleaned === "") {
        pi.logger.warn(`ViBoard: QUESTION ${threadId} cannot close without an accepted answer.`);
        ctx.ui.notify(`ViBoard: QUESTION ${threadId} needs an accepted answer before it can close.`, "warning");
        return;
      }
      close = buildCloseEvent(threadId, closeAt, cleaned);
    } else {
      close = buildCloseEvent(threadId, closeAt);
    }
    if (thread.budget !== undefined) flushBudgetThread(threadId, closeAt);
    try {
      pi.appendEntry(EVENT_TYPE, close);
      if (!applyEvent(board, close)) {
        pi.logger.warn(`ViBoard: close event for thread ${threadId} was refused; thread kept open.`);
        ctx.ui.notify(
          reason === "save"
            ? "ViBoard: the decision was saved but the thread could not be closed."
            : "ViBoard: the answer was saved but the thread could not be closed.",
          "warning",
        );
        return;
      }
      const closedBudget = board.threads.get(threadId)?.budget;
      if (closedBudget !== undefined) delete closedBudget.anchorAt;
      forgetClosedThread(threadId);
      evaluateBudgets(ctx);
      armBudgetTimer(ctx);
    } catch (error) {
      pi.logger.warn(`ViBoard: could not close thread ${threadId}: ${messageOf(error)}`);
      ctx.ui.notify(
        reason === "save"
          ? "ViBoard: the decision was saved but the thread could not be closed."
          : "ViBoard: the answer was saved but the thread could not be closed.",
        "warning",
      );
    }
  };

  /**
   * The one place a held row reaches the transcript, always immediately before its send. The plan
   * stage, its one-shot ack and its `save` close, and an agreed close request's close happen here
   * too: a decision exists only once the director can receive it.
   */
  const commitQueuedRow = (ctx: ExtensionContext, item: QueuedInput): void => {
    if (item.threadId === undefined || item.rowText === undefined) return;
    const thread = board.threads.get(item.threadId);
    if (thread?.status !== "open") return;
    seedTurnThread(item.threadId);
    noteOperatorActivity();
    const event =
      item.automated === true
        ? buildAutomatedOperatorEvent(item.threadId, item.rowText, Date.now())
        : buildReplyEvent(item.threadId, item.rowText, Date.now(), item.data, item.notice);
    try {
      pi.appendEntry(EVENT_TYPE, event);
    } catch {
      ctx.ui.notify("ViBoard: reply could not be saved; it may be missing after resume.", "warning");
    }
    if (!applyEvent(board, event)) return;
    const decision = item.data?.decision;
    if (thread.kind === "plan" && thread.planStage === "review" && isPlanDecision(decision)) {
      // The submitted form is already marked answered, so `applyEvent`'s own form check cannot see
      // it; the stage check above mirrors replay, so one stored decision moves the stage once.
      thread.planStage = decision === "refine" ? "drafting" : "approved";
      pendingPlanAck = planAckPrompt(item.threadId, decision);
      // The reply above set `approved`, so the close guard admits it; a failed close leaves it open.
      if (decision === "save") closeCommittedThread(ctx, item.threadId, "save");
    } else if (item.closeRequest === "close") {
      // The reply above stored the operator's answer first, so the close cannot lose it.
      closeCommittedThread(ctx, item.threadId, "close-request", item.closeAnswer);
    } else if (item.automated !== true) pendingAckThreadId = item.threadId;
    syncPlanGate(ctx);
  };

  /** A row-bearing item whose thread closed before delivery can never be stored, batch or not. */
  const closedQueuedThread = (item: QueuedInput): item is QueuedInput & { threadId: string } =>
    item.threadId !== undefined &&
    item.rowText !== undefined &&
    board.threads.get(item.threadId)?.status !== "open";

  /**
   * Send a plain user message without awaiting its promise: to an idle host that promise settles
   * only when the started run ends, so awaiting it inside `serializeFlush` would hold the queue
   * lock for a whole turn and starve every wait flush, follow-up handoff and later send behind it.
   */
  const sendPlain = (ctx: ExtensionContext, message: string, failure: string): void => {
    void pi.sendUserMessage(message).catch((error: unknown) => {
      ctx.ui.notify(`${failure} (${messageOf(error)}).`, "error");
    });
  };

  /** Deliver now when idle or already at a yield point; otherwise hold until the next one. */
  const enqueueInput = (ctx: ExtensionContext, item: QueuedInput, failure: string): void => {
    // Every item is a queue member from submit: a serialized task that is still waiting on an
    // earlier send must never hide the item from the pending band or from recall. A deferred
    // prompt is the point of the queue: it never ships at once, even when idle.
    enqueueQueued(queued, item);
    item.queuedAt = Date.now();
    bump();
    // One shared clock repaints the pending band's ages while the board shows one.
    armClock(ctx);
    if (item.deferred || (inFlight(ctx) && !waitInFlight)) return;
    void serializeFlush(async () => {
      // A recall or an earlier flush may already have taken the item out of the queue.
      const at = queued.indexOf(item);
      if (at < 0) return;
      // An older sendable item still queued owns the send order: leave this one queued so the
      // earlier item's task or the next batch flush ships the queue in order. A deferred prompt
      // never immediate-ships, so it cannot own this immediate send and must not strand it.
      if (queued.slice(0, at).some(entry => !formHolds(entry) && entry.deferred !== true)) return;
      // A tracked host follow-up still waits ahead of newer sends: leave the item queued in
      // place (visible and recallable) and retry until the handle clears rather than hiding it.
      if (!trackedHostFollowUpsClear()) {
        armQueueRetry(ctx);
        return;
      }
      if (!takeQueued(queued, item)) return;
      // The thread may have closed while this task waited its serialized turn, e.g. behind the
      // close answer that closed it. Refuse it instead of shipping a rowless message.
      const closed = closedQueuedThread(item);
      if (closed) {
        ctx.ui.notify(`ViBoard: thread ${item.threadId} is closed; the reply was not sent.`, "error");
      } else {
        commitQueuedRow(ctx, item);
      }
      bump();
      armClock(ctx);
      void reloadDeadlines(ctx);
      refreshWidget(ctx);
      if (!closed) sendPlain(ctx, item.message, failure);
      dropQueueRetryIfEmpty();
    });
  };

  /** An open form on the item's own thread holds it until the operator answers or the thread closes. */
  const formHolds = (item: QueuedInput): boolean => {
    const thread = item.threadId === undefined ? undefined : board.threads.get(item.threadId);
    return thread !== undefined && thread.status === "open" && activeFormMessage(thread) !== undefined;
  };

  /** Bounded poll cadence while a tracked host follow-up withholds an automatic flush. */
  const QUEUE_RETRY_MS = 100;
  /** The one contained retry timer while tracked host follow-ups withhold a queued flush. */
  let queueRetryTimer: { timer: Timer; ctx: ExtensionContext } | undefined;
  /** Set by a main `turn_end` until the host goes idle and the held queue flushes. */
  let turnEndFlushWait = false;
  /** Bumped on reload/shutdown so a retry that outlived its session stays inert. */
  let queueRetryEpoch = 0;
  const clearQueueRetry = (): void => {
    if (queueRetryTimer !== undefined) queueRetryTimer.ctx.clearTimer(queueRetryTimer.timer);
    queueRetryTimer = undefined;
    turnEndFlushWait = false;
  };
  const queueHasSendable = (): boolean => queued.some(item => !formHolds(item));
  const dropQueueRetryIfEmpty = (): void => {
    if (!queueHasSendable()) clearQueueRetry();
  };
  const resetQueueRetry = (): void => {
    clearQueueRetry();
    queueRetryEpoch += 1;
  };
  /**
   * A retried flush stands in for the automatic lifecycle flush, so it may only send at a yield
   * point: an idle main agent or an active wait. Sending while a plain run is live would deliver
   * the item mid-run as a steer.
   */
  const queueRetryAtYieldPoint = (ctx: ExtensionContext): boolean => {
    if (ctx.agent.kind !== "main" || sideTurnScope.getStore() === true) return false;
    return waitInFlight || !inFlight(ctx);
  };
  /**
   * Retry an automatic flush withheld only by tracked host follow-ups. One bounded timer checks
   * for the handle's clear and never busy-spins; the cleared case hands off to the plain batch
   * flush inside `serializeFlush` so rows commit and queue order stays intact.
   */
  const armQueueRetry = (ctx: ExtensionContext): void => {
    if (queueRetryTimer !== undefined) return;
    if (
      !queueHasSendable() ||
      (!turnEndFlushWait && pendingHostFollowUps.length === 0 && !workerDeliveryPending())
    ) {
      return;
    }
    const epoch = queueRetryEpoch;
    const armCtx = ctx;
    const tick = (): void => {
      if (epoch !== queueRetryEpoch) return;
      queueRetryTimer = undefined;
      if (!queueHasSendable()) {
        clearQueueRetry();
        return;
      }
      void serializeFlush(async () => {
        if (epoch !== queueRetryEpoch) return;
        if (!queueHasSendable()) {
          clearQueueRetry();
          return;
        }
        // A cleared handle does not turn a live run into a yield point: keep the item queued
        // and poll again until the run ends or yields, pruning nothing yet.
        if (!queueRetryAtYieldPoint(armCtx)) {
          armQueueRetry(armCtx);
          return;
        }
        if (!trackedHostFollowUpsClear()) {
          armQueueRetry(armCtx);
          return;
        }
        await flushQueued(armCtx);
        dropQueueRetryIfEmpty();
      });
    };
    queueRetryTimer = { timer: armCtx.setTimeout(tick, QUEUE_RETRY_MS), ctx: armCtx };
  };

  const followUpBridgeFor = (): MainFollowUpBridge | undefined => {
    try {
      return options.followUpBridge !== undefined ? options.followUpBridge() : localMainFollowUpBridge();
    } catch {
      return undefined;
    }
  };

  /**
   * Send held input in order; a form-held item stays queued in place for a later flush. In
   * `followUp` mode the same rows commit first and each send goes through the host's explicit
   * follow-up queue; only an exact snapshot-diff object is tracked for later wait promotion.
   */
  const flushQueued = async (ctx: ExtensionContext, mode: "plain" | "followUp" = "plain"): Promise<void> => {
    if (queued.length === 0) {
      clearQueueRetry();
      return;
    }
    const held: QueuedInput[] = [];
    const items: QueuedInput[] = [];
    for (const item of queued) (formHolds(item) ? held : items).push(item);
    if (items.length === 0) {
      clearQueueRetry();
      return;
    }
    let bridge: MainFollowUpBridge | undefined;
    if (mode === "followUp") {
      if (ctx.agent.kind !== "main" || sideTurnScope.getStore() === true) return;
      bridge = followUpBridgeFor();
      if (bridge === undefined || !bridge.available() || !bridge.canPromote()) return;
      const probe = bridge.snapshot();
      if (probe === undefined || probe.unclaimed === false || probe.delivering.length !== 0) return;
    }
    queued.splice(0, queued.length, ...held);
    // Only form-held items remain: no sendable work needs a follow-up retry.
    clearQueueRetry();
    const sendable: QueuedInput[] = [];
    // Every row exists before its own send, in queue order, so one repaint clears the whole band.
    for (const item of items) {
      // A held row whose thread closed before or earlier in this batch can never be stored, so it
      // must not ship silently without a row.
      if (closedQueuedThread(item)) {
        ctx.ui.notify(`ViBoard: thread ${item.threadId} is closed; the reply was not sent.`, "error");
        continue;
      }
      commitQueuedRow(ctx, item);
      sendable.push(item);
    }
    bump();
    // A splice changes which rows are queued; the clock follows its new work.
    armClock(ctx);
    void reloadDeadlines(ctx);
    refreshWidget(ctx);
    for (const item of sendable) {
      if (mode === "followUp") {
        const before = bridge?.snapshot();
        try {
          await pi.sendUserMessage(item.message, { deliverAs: "followUp" });
        } catch (error) {
          ctx.ui.notify(`ViBoard: reply saved locally but could not be delivered (${messageOf(error)}).`, "error");
          continue;
        }
        if (bridge !== undefined && before !== undefined) {
          const after = bridge.snapshot();
          if (after !== undefined) {
            const handle = bridge.claim(before, after);
            if (handle !== undefined) pendingHostFollowUps.push(handle);
          }
        }
        continue;
      }
      sendPlain(ctx, item.message, "ViBoard: reply saved locally but could not be delivered");
    }
  };

  const scheduleQueuedFlush = (ctx: ExtensionContext): void => {
    if (!queueHasSendable()) {
      clearQueueRetry();
      return;
    }
    void serializeFlush(async () => {
      if (!trackedHostFollowUpsClear()) {
        armQueueRetry(ctx);
        return;
      }
      await flushQueued(ctx);
      dropQueueRetryIfEmpty();
    });
  };

  const advisorHandoff = async (ctx: ExtensionContext): Promise<void> => {
    if (!advisorFollowUpArmed) return;
    if (ctx.agent.kind !== "main" || sideTurnScope.getStore() === true) return;
    if (!inFlight(ctx)) {
      if (!trackedHostFollowUpsClear()) {
        armQueueRetry(ctx);
        return;
      }
      await flushQueued(ctx);
      return;
    }
    await flushQueued(ctx, "followUp");
  };

  const scheduleAdvisorHandoff = (ctx: ExtensionContext): void => {
    if (!advisorFollowUpArmed) return;
    if (ctx.agent.kind !== "main" || sideTurnScope.getStore() === true) return;
    if (!queued.some(item => !formHolds(item))) return;
    void serializeFlush(() => advisorHandoff(ctx));
  };

  /** Promote tracked host follow-ups in order before a wait's plain flush. Promoted and absent
   *  handles drop; unsafe or throwing promotions stay tracked. An unavailable bridge fails open:
   *  tracking drops and plain flush proceeds. Returns true only when an unsafe handle remains. */
  const promoteTrackedFollowUps = (): boolean => {
    if (pendingHostFollowUps.length === 0) return false;
    const handles = pendingHostFollowUps.splice(0, pendingHostFollowUps.length);
    const bridge = followUpBridgeFor();
    if (bridge === undefined) return false;
    try {
      if (!bridge.available()) return false;
    } catch {
      return false;
    }
    const retained: object[] = [];
    for (const handle of handles) {
      try {
        if (bridge.promote(handle) === "unsafe") retained.push(handle);
      } catch (error) {
        retained.push(handle);
        pi.logger.warn(`ViBoard: could not promote queued follow-up (${messageOf(error)}).`);
      }
    }
    pendingHostFollowUps.push(...retained);
    return retained.length > 0;
  };

  /** True when no tracked host follow-up still waits ahead of newer ViBoard sends. A handle
   *  remains pending while present in the host follow-up queue or its follow-up delivering list;
   *  absent handles are pruned by object identity. Unavailable host state fails open. */
  const workerDeliveryPending = (): boolean => workerRuntime !== undefined && workerRuntime.pendingDelivery();

  /** The idle main session's pending worker state, or undefined when no worker is active or awaiting delivery. */
  const workerPendingLabel = (): string | undefined => {
    if (workerRuntime === undefined) return undefined;
    if (workerDeliveryPending()) return WORKER_PENDING_LABEL;
    const workers = workerRuntime.workers();
    return workers.some(worker => worker.state === "running" || worker.state === "settling")
      ? WORKER_RUNNING_LABEL
      : undefined;
  };

  const trackedHostFollowUpsClear = (): boolean => {
    if (workerDeliveryPending()) return false;
    if (pendingHostFollowUps.length === 0) return true;
    const bridge = followUpBridgeFor();
    if (bridge === undefined) {
      pendingHostFollowUps.length = 0;
      return true;
    }
    try {
      if (!bridge.available()) {
        pendingHostFollowUps.length = 0;
        return true;
      }
      const snapshot = bridge.snapshot();
      if (snapshot === undefined || !Array.isArray(snapshot.followUp) || !Array.isArray(snapshot.delivering)) {
        pendingHostFollowUps.length = 0;
        return true;
      }
      const remaining = pendingHostFollowUps.filter(
        handle => snapshot.followUp.includes(handle) || snapshot.delivering.includes(handle),
      );
      pendingHostFollowUps.length = 0;
      pendingHostFollowUps.push(...remaining);
      return remaining.length === 0;
    } catch {
      pendingHostFollowUps.length = 0;
      return true;
    }
  };

  const scheduleWaitFlush = (ctx: ExtensionContext): void => {
    if (workerDeliveryPending()) {
      armQueueRetry(ctx);
      return;
    }
    if (pendingHostFollowUps.length === 0 && !queueHasSendable()) {
      clearQueueRetry();
      return;
    }
    void serializeFlush(async () => {
      if (promoteTrackedFollowUps()) {
        armQueueRetry(ctx);
        return;
      }
      await flushQueued(ctx);
      dropQueueRetryIfEmpty();
    });
  };

  /** Take the thread's newest queued prompt back into the composer. */
  const recallQueued = (ctx: ExtensionContext, threadId: string): string | undefined => {
    const item = queued.filter(item => item.threadId === threadId && item.text !== undefined).at(-1);
    if (item === undefined || item.text === undefined) return undefined;
    takeQueued(queued, item);
    dropQueueRetryIfEmpty();
    bump();
    armClock(ctx);
    return item.text;
  };

  /** Ship the thread's oldest non-deferred queued prompt now; a deferred prompt is not a delivery point. */
  const shipQueued = async (
    ctx: ExtensionContext,
    threadId: string,
  ): Promise<{ ok: true } | { ok: false; error: string } | undefined> => {
    type Shipped = { ok: true; sent: Promise<void> } | { ok: false; error: string };
    const started: Shipped | undefined = await serializeFlush(async (): Promise<Shipped | undefined> => {
      const index = queued.findIndex(
        item => item.threadId === threadId && item.text !== undefined && item.deferred !== true,
      );
      const item = queued[index];
      if (item === undefined) return undefined;
      // Take it out before the await: a second Enter must not pick the same item while it ships.
      queued.splice(index, 1);
      dropQueueRetryIfEmpty();
      if (item.rowText !== undefined && board.threads.get(threadId)?.status !== "open") {
        bump();
        armClock(ctx);
        refreshWidget(ctx);
        return { ok: false, error: `ViBoard: thread ${threadId} is closed; the reply was not sent.` };
      }
      // The row is already recorded at this point, so a failed send drops the item, never re-queues it.
      commitQueuedRow(ctx, item);
      bump();
      armClock(ctx);
      void reloadDeadlines(ctx);
      refreshWidget(ctx);
      // Start the send inside the lock so it keeps queue order; await its settle outside it so a
      // plain send's run lifetime never holds the queue lock.
      try {
        return { ok: true, sent: pi.sendUserMessage(item.message) };
      } catch (error) {
        return { ok: false, error: `ViBoard: queued prompt could not be delivered (${messageOf(error)}).` };
      }
    });
    if (started === undefined) return undefined;
    if (!started.ok) return started;
    try {
      await started.sent;
    } catch (error) {
      return { ok: false, error: `ViBoard: queued prompt could not be delivered (${messageOf(error)}).` };
    }
    return { ok: true };
  };

  /** What the selected thread's queue offers the empty composer: a ship, a recall, or nothing. */
  const queueHint = (threadId: string): "ship" | "recall" | undefined => {
    const items = queued.filter(item => item.threadId === threadId && item.text !== undefined);
    if (items.length === 0) return undefined;
    return items.some(item => item.deferred !== true) ? "ship" : "recall";
  };

  const sendReplyToThread = async (
    ctx: ExtensionContext,
    threadId: string,
    text: string,
    deferred = false,
  ): Promise<{ ok: true } | { ok: false; error: string }> => {
    const thread = board.threads.get(threadId);
    if (!thread || thread.status !== "open") return { ok: false, error: `ViBoard: thread ${threadId} is closed.` };
    noteOperatorActivity();
    const message = formatReplyMessage(thread, text);
    const review = text === REVIEW_REQUEST;
    enqueueInput(
      ctx,
      {
        message,
        oversight: thread.kind === "oversight",
        threadId,
        text,
        ...(deferred ? { deferred: true } : {}),
        rowText: review ? REVIEW_ROW : text,
        ...(review ? { notice: "review" as const } : {}),
      },
      "ViBoard: reply saved locally but could not be delivered",
    );
    bump();
    return { ok: true };
  };

  /** Operator steering on an IRC mirror: append the row, then hand the note to the director alone. */
  const sendIrcSteer = (
    ctx: ExtensionContext,
    threadId: string,
    text: string,
  ): { ok: true } | { ok: false; error: string } => {
    if (!irc.has(threadId)) return { ok: false, error: `ViBoard: Worker thread ${threadId} is gone; nothing was sent.` };
    noteOperatorActivity();
    const normalized = normalizeMessage(text);
    if (!normalized.ok) return { ok: false, error: normalized.error };
    if (!irc.steer(threadId, normalized.text)) {
      return { ok: false, error: `ViBoard: Worker thread ${threadId} is gone; nothing was sent.` };
    }
    bump();
    const workerId = irc.runId(threadId) ?? threadId;
    enqueueInput(
      ctx,
      { message: ircSteerPrompt(threadId, workerId, normalized.text), oversight: false, threadId },
      "ViBoard: steer note shown locally but could not be delivered",
    );
    return { ok: true };
  };

  /**
   * Open a QUESTION thread from a parent form field: validate the parent form and field, append
   * and apply the question event, and keep the typed text as the new thread's draft.
   */
  const openQuestionThread = (
    ctx: ExtensionContext,
    input: { parentId: string; field: string; label: string; text: string; entered: boolean },
  ): { ok: true; id: string } | { ok: false; error: string } => {
    const parent = board.threads.get(input.parentId);
    if (!parent || parent.status !== "open") {
      return { ok: false, error: `ViBoard: thread ${input.parentId} is not open; cannot discuss a field here.` };
    }
    if (parent.kind !== "topic" && parent.kind !== "plan" && parent.kind !== "question") {
      return { ok: false, error: "ViBoard: this thread cannot open a QUESTION thread." };
    }
    if (activeFormMessage(parent) === undefined) {
      return { ok: false, error: `ViBoard: thread ${input.parentId} has no active form to discuss.` };
    }
    const field = sanitizeText(String(input.field ?? "")).trim();
    if (field === "" || field.length > MAX_QUESTION_FIELD) {
      return { ok: false, error: `ViBoard: the field name must be 1-${MAX_QUESTION_FIELD} characters.` };
    }
    const label = sanitizeText(String(input.label ?? "")).trim();
    if (label === "" || label.length > MAX_QUESTION_LABEL) {
      return { ok: false, error: `ViBoard: the field label must be 1-${MAX_QUESTION_LABEL} characters.` };
    }
    const text = typeof input.text === "string" ? input.text.replace(/\r\n?/g, "\n") : "";
    if (text.length > MAX_MESSAGE) {
      return { ok: false, error: `ViBoard: the discussed text is too long (${text.length} > ${MAX_MESSAGE} characters).` };
    }
    const duplicate = openQuestionThreadsFor(board, parent.id).find(child => child.questionLink?.field === field);
    if (duplicate) {
      return { ok: false, error: `ViBoard: [${duplicate.id}] QUESTION is already open for field "${field}"; discuss there.` };
    }
    const event = buildQuestionEvent(board, parent.id, field, label, Date.now());
    try {
      pi.appendEntry(EVENT_TYPE, event);
    } catch (error) {
      return { ok: false, error: `ViBoard: could not open the QUESTION thread (${messageOf(error)}); nothing changed.` };
    }
    if (!applyEvent(board, event)) {
      return { ok: false, error: "ViBoard: could not open the QUESTION thread; nothing changed." };
    }
    if (text !== "") persistDraft(event.id, text);
    if (!input.entered) {
      enqueueInput(
        ctx,
        {
          message: formatReplyMessage(board.threads.get(event.id)!, QUESTION_EMPTY_PROMPT_TEXT),
          oversight: false,
          threadId: event.id,
          rowText: QUESTION_EMPTY_PROMPT_TEXT,
          automated: true,
        },
        "ViBoard: QUESTION prompt saved locally but could not be delivered",
      );
    }
    afterBoardChange(ctx);
    return { ok: true, id: event.id };
  };

  const sendFormToThread = async (
    ctx: ExtensionContext,
    threadId: string,
    incoming: Record<string, unknown>,
  ): Promise<{ ok: true } | { ok: false; error: string }> => {
    const thread = board.threads.get(threadId);
    if (!thread || thread.status !== "open") return { ok: false, error: `ViBoard: thread ${threadId} is closed.` };
    noteOperatorActivity();
    const active = activeFormMessage(thread);
    if (!active) return { ok: false, error: "ViBoard: this thread has no active form." };
    const openChildren = openQuestionThreadsFor(board, threadId);
    if (openChildren.length > 0) {
      const ids = openChildren.map(child => `[${child.id}]`).join(", ");
      const noun = openChildren.length === 1 ? "QUESTION" : "QUESTION threads";
      return { ok: false, error: `ViBoard: wait for ${ids} ${noun} to close before submitting this form.` };
    }
    const data = sanitizeFormData(incoming);
    if (Object.keys(data).length === 0) return { ok: false, error: "ViBoard: form has no named answers; thread kept open." };
    // The board's own plan offer: `move` promotes this thread in place, before the answer is stored.
    const isOffer = isPlanOfferForm(formHtml(active));
    const offer = isOffer ? planOfferChoice(data) : undefined;
    if (isOffer && offer === undefined) return { ok: false, error: "ViBoard: pick move or keep." };
    let promotedPath: string | undefined;
    if (offer === "move") {
      const path = freePlanPath(thread.title);
      const event = buildPromoteEvent(threadId, path, Date.now());
      try {
        pi.appendEntry(EVENT_TYPE, event);
      } catch (error) {
        return {
          ok: false,
          error: `ViBoard: could not promote the thread (${messageOf(error)}); it is still a topic.`,
        };
      }
      if (!applyEvent(board, event)) {
        return { ok: false, error: "ViBoard: could not promote the thread; it is still a topic." };
      }
      promotedPath = path;
    }
    const isChoice = active.choice === "plan";
    const decision = isChoice ? String(data.decision ?? "").trim() : "";
    if (isChoice && !isPlanDecision(decision)) {
      return { ok: false, error: "ViBoard: pick execute, refine, or save." };
    }
    const isCloseRequest = active.closeRequest === true;
    if (isCloseRequest && thread.kind === "question") {
      const choice = closeRequestChoice(data);
      if (choice === undefined) return { ok: false, error: "ViBoard: pick close or keep." };
      const rawClarify = data.clarification;
      const clarification = typeof rawClarify === "string" ? rawClarify.trim() : "";
      if (choice === "keep" && clarification === "") {
        return { ok: false, error: "ViBoard: keep needs a clarification; explain what is still open." };
      }
      if (clarification.length > MAX_CLARIFY) {
        return {
          ok: false,
          error: `ViBoard: clarification is too long (${clarification.length} > ${MAX_CLARIFY} characters); shorten it.`,
        };
      }
      const proposed = active.proposedAnswer ?? "";
      if (choice === "close" && proposed === "") {
        return { ok: false, error: "ViBoard: the close request has no proposed answer to accept." };
      }
      const replyText =
        choice === "close" ? "Accepted the proposed answer." : `Rejected the proposed answer: ${clarification}`;
      const normalized = normalizeMessage(replyText);
      if (!normalized.ok) return { ok: false, error: normalized.error };
      const latest = board.threads.get(threadId);
      if (!latest || latest.status !== "open") return { ok: false, error: `ViBoard: thread ${threadId} is closed.` };
      const message = formatReplyMessage(latest, normalized.text);
      markFormAnswered(latest, active);
      const item: QueuedInput = {
        message,
        oversight: latest.kind === "oversight",
        threadId,
        front: true,
        rowText: normalized.text,
        data,
        closeRequest: choice,
        ...(choice === "close" ? { closeAnswer: proposed } : {}),
      };
      refreshWidget(ctx);
      bump();
      enqueueInput(ctx, item, "ViBoard: form answer saved locally but could not be delivered");
      return { ok: true };
    }
    const closeRequest = isCloseRequest ? closeRequestChoice(data) : undefined;
    if (isCloseRequest && closeRequest === undefined) {
      return { ok: false, error: "ViBoard: pick close or keep." };
    }
    const feedback = typeof data.feedback === "string" ? data.feedback.trim() : "";
    const queries = active.query ?? [];
    const isQueryForm = queries.length > 0;
    const answers = queries.map((_, index) => {
      const answer = data[`q${index + 1}`];
      return typeof answer === "string" ? answer.trim() : "";
    });
    if (isQueryForm) {
      const overlong = answers.findIndex(answer => answer.length > MAX_QUERY_ANSWER);
      if (overlong >= 0) {
        return {
          ok: false,
          error: `ViBoard: answer ${overlong + 1} is too long (${answers[overlong]!.length} > ${MAX_QUERY_ANSWER} characters); shorten it.`,
        };
      }
      if (feedback.length > MAX_QUERY_FEEDBACK) {
        return {
          ok: false,
          error: `ViBoard: feedback is too long (${feedback.length} > ${MAX_QUERY_FEEDBACK} characters); shorten it.`,
        };
      }
      if (answers.every(answer => answer === "") && feedback === "") {
        return {
          ok: false,
          error: "ViBoard: answer at least one question or add a note; nothing was submitted.",
        };
      }
    }
    // A query form's answers are the substance, so only the decision form's refine needs a note.
    if (!isQueryForm && decision === "refine" && feedback === "") {
      return { ok: false, error: "ViBoard: refine needs feedback; add a note or pick another option." };
    }
    const normalized = normalizeMessage(
      isCloseRequest
        ? formatFormAnswer(data)
        : isQueryForm && thread.planPath
          ? formatQueryRefineReply(threadId, thread.planPath, queries, answers, feedback)
          : isChoice && thread.planPath
            ? formatDecisionReply(threadId, thread.planPath, decision as PlanDecision, feedback)
            : promotedPath !== undefined
              ? formatPromoteReply(threadId, promotedPath)
              : formatFormAnswer(data),
    );
    if (!normalized.ok) return { ok: false, error: normalized.error };
    const latest = board.threads.get(threadId);
    if (!latest || latest.status !== "open") return { ok: false, error: `ViBoard: thread ${threadId} is closed.` };
    const message = formatReplyMessage(latest, normalized.text);
    // The form is answered the moment its answer is queued: it must not hold that very answer.
    markFormAnswered(latest, active);
    const item: QueuedInput = {
      message,
      oversight: latest.kind === "oversight",
      threadId,
      front: true,
      rowText: normalized.text,
      data,
      ...(closeRequest === undefined ? {} : { closeRequest }),
    };
    refreshWidget(ctx);
    bump();
    enqueueInput(ctx, item, "ViBoard: form answer saved locally but could not be delivered");
    return { ok: true };
  };

  /** Result text for an id the board does not know, listing what is open. */
  const missingThread = (threadId: string): string =>
    `No ViBoard thread ${threadId || "(missing thread)"}. Pass thread with one of the open ids: ${
      openThreads(board)
        .filter(thread => !awaitingOperator(thread))
        .map(item => item.id)
        .join(", ") || "none"
    }.`;

  /**
   * The thread the operator last wrote in: a post/read/close whose `thread` argument was dropped
   * lands there instead of failing. Gate rows speak for the plan, not the operator, so they are skipped.
   * A draft the operator has not written in yet is skipped too: its only row is the title echo.
   * A title echo (the row a create event opens on) is not operator writing: a real operator message
   * beats the seeded Oversight echo even when the seed is newer, and an echo is only the fallback.
   */
  const lastOperatorThread = (): string => {
    let found: { id: string; at: number; real: boolean } | undefined;
    for (const thread of board.threads.values()) {
      if (thread.status !== "open") continue;
      if (thread.kind === "todo") continue;
      if (awaitingOperator(thread)) continue;
      for (const [index, message] of thread.messages.entries()) {
        if (message.author !== "operator" || message.notice !== undefined) continue;
        if (message.automated === true) continue;
        const real = !(index === 0 && message.text === thread.title);
        if (found === undefined) {
          found = { id: thread.id, at: message.at, real };
        } else if (real && !found.real) {
          found = { id: thread.id, at: message.at, real };
        } else if (real === found.real && message.at > found.at) {
          found = { id: thread.id, at: message.at, real };
        }
      }
    }
    return found?.id ?? "";
  };

  const openParameters = z.object({
    title: z.string().describe("Topic (max 120)"),
    text: z.string().describe("First message (empty with html; max 20000)"),
    html: z.string().optional().describe("One <form> (max 20000)"),
  });
  const postParameters = z.object({
    text: z.string().describe("Follow-up (empty with html; max 20000)"),
    thread: z.string().optional().describe("Thread id; defaults to operator's last or only open"),
    html: z.string().optional().describe("One <form> replacing current (max 20000)"),
  });
  const listParameters = z.object({});
  const readParameters = z.object({
    thread: z.string().optional().describe("Thread id (default: operator's last)"),
  });
  const closeParameters = z.object({
    thread: z.string().describe("Thread id (required)"),
    answer: z.string().optional().describe("QUESTION thread: proposed answer (max 2000 characters)"),
  });
  const planParameters = z.object({
    title: z.string().describe("Topic (max 120)"),
    text: z.string().describe("Plan brief: scope and constraints (max 20000)"),
    slug: z.string().optional().describe("Slug (letters, digits, _ or -; max 64)"),
  });
  const proposeParameters = z.object({
    thread: z.string().describe("Plan thread id"),
    query: z.array(z.string()).optional().describe("Open questions, max 6 of 500 chars, self-contained"),
    text: z.string().optional().describe("Markdown override; omit to post plan file"),
  });
  const budgetParameters = z.object({
    thread: z.string().describe("Thread id to budget"),
    tokens: z.number().optional().describe("Token cap (0 clears)"),
    cost: z.number().optional().describe("USD cost cap (0 clears)"),
    seconds: z.number().optional().describe("Active wallclock seconds cap (0 clears)"),
  });
  const spawnParameters = z.object({
    task: z.string().describe("Worker task brief"),
    agent: z.string().optional().describe("Agent definition (default: task)"),
    name: z.string().optional().describe("Display name (max 48 characters)"),
  });
  const sendParameters = z.object({
    worker: z.string().describe("Worker id"),
    message: z.string().describe("Message to the worker"),
  });
  const killParameters = z.object({
    worker: z.string().describe("Worker id"),
  });
  const workerListParameters = z.object({});

  type ViboardParams = {
    title?: string;
    text?: string;
    thread?: string;
    answer?: string;
    slug?: string;
    html?: string;
    query?: string[];
    tokens?: number | null;
    cost?: number | null;
    seconds?: number | null;
  };

  const runTool = async (action: ViboardAction, params: ViboardParams, ctx: ExtensionContext) => {
      if (ctx.agent.kind !== "main") {
        return textResult("ViBoard is available only to the top-level session.", { action, error: "subagent" });
      }
      if (!ctx.hasUI) {
        return textResult("ViBoard needs the interactive TUI.", { action, error: "no ui" });
      }
      if (!vibeActive(ctx)) {
        return textResult("ViBoard is available only in vibe mode. Put open questions in your final answer instead.", {
          action,
          error: "not vibe",
        });
      }

      if (action === "budget") {
        const threadId = (params.thread ?? "").trim();
        if (irc.has(threadId)) {
          return textResult("ViBoard: Worker mirrors are read-only; their budget cannot be changed.", {
            action: "budget",
            id: threadId,
            error: "worker mirror",
            open: openThreads(board).length,
          });
        }
        const thread = board.threads.get(threadId);
        if (!thread) {
          return textResult(missingThread(threadId), {
            action: "budget",
            error: "unknown thread",
            open: openThreads(board).length,
          });
        }
        if (thread.status !== "open") {
          return textResult(`ViBoard: thread ${threadId} is closed; its budget is read-only.`, {
            action: "budget",
            id: threadId,
            error: "closed thread",
            open: openThreads(board).length,
          });
        }
        if (thread.kind === "todo") {
          return textResult(
            "ViBoard: the TODO thread has no budget of its own; it shows the Oversight thread's session-wide budget. Budget the Oversight thread instead.",
            { action: "budget", id: threadId, error: "todo budget", open: openThreads(board).length },
          );
        }
        const fields: Array<{ field: "tokens" | "cost" | "seconds"; value: number | null | undefined; label: string }> = [
          { field: "tokens", value: params.tokens, label: "token" },
          { field: "cost", value: params.cost, label: "cost" },
          { field: "seconds", value: params.seconds, label: "time" },
        ];
        const caps: BudgetCaps = { tokens: null, cost: null, seconds: null };
        for (const { field, value, label } of fields) {
          if (value === undefined || value === null || value === 0) continue;
          if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
            return textResult(`ViBoard: ${label} budget must be a non-negative number; nothing was changed.`, {
              action: "budget",
              id: threadId,
              error: "invalid budget",
              open: openThreads(board).length,
            });
          }
          if (field === "tokens" && (!Number.isInteger(value) || value > MAX_BUDGET_TOKENS)) {
            return textResult(`ViBoard: token budget must be a whole number up to ${MAX_BUDGET_TOKENS}; nothing was changed.`, {
              action: "budget",
              id: threadId,
              error: "invalid budget",
              open: openThreads(board).length,
            });
          }
          if (field === "cost" && value > MAX_BUDGET_COST) {
            return textResult(`ViBoard: cost budget must be at most $${MAX_BUDGET_COST}; nothing was changed.`, {
              action: "budget",
              id: threadId,
              error: "invalid budget",
              open: openThreads(board).length,
            });
          }
          if (field === "seconds" && (!Number.isInteger(value) || value > MAX_BUDGET_SECONDS)) {
            return textResult(`ViBoard: time budget must be a whole number of seconds up to ${MAX_BUDGET_SECONDS}; nothing was changed.`, {
              action: "budget",
              id: threadId,
              error: "invalid budget",
              open: openThreads(board).length,
            });
          }
          caps[field] = value;
        }
        const applied = applyBudgetCaps(ctx, thread.id, caps.tokens === null && caps.cost === null && caps.seconds === null ? null : caps);
        if (!applied.ok) {
          return textResult(applied.error, {
            action: "budget",
            id: threadId,
            error: "append failed",
            open: openThreads(board).length,
          });
        }
        return textResult(budgetDescription(threadId, ctx), {
          action: "budget",
          id: threadId,
          open: openThreads(board).length,
        });
      }

      if (action === "open") {
        const title = normalizeTitle(params.title);
        if (!title.ok) {
          return textResult(title.error, { action: "open", error: title.error, open: openThreads(board).length });
        }
        const html = normalizeHtml(params.html);
        if (!html.ok) {
          return textResult(html.error, { action: "open", error: html.error, open: openThreads(board).length });
        }
        const text = normalizeMessage(params.text);
        const formOnly = html.html !== undefined && (params.text ?? "").trim() === "";
        if (!text.ok && !formOnly) {
          // The operator's empty-composer notice is wrong guidance for a call: name the fields to send.
          const body =
            (params.text ?? "").trim() === ""
              ? "ViBoard: nothing was posted — text is empty and no html form was sent. " +
                `Call viboard_open with title "${title.text}" and text, an <form> in html, or both.`
              : text.error;
          return textResult(body, { action: "open", error: text.error, open: openThreads(board).length });
        }
        if (html.html === undefined && text.ok && asksQuestion(text.text)) {
          return textResult(questionFormError(text.text), {
            action: "open",
            error: "form required",
            open: openThreads(board).length,
          });
        }
        const event = buildOpenEvent(board, title.text, text.ok ? text.text : "", html.html, Date.now());
        try {
          pi.appendEntry(EVENT_TYPE, event);
        } catch (error) {
          return textResult(`ViBoard: could not save the thread (${messageOf(error)}); not opened.`, {
            action: "open",
            error: "append failed",
            open: openThreads(board).length,
          });
        }
        applyEvent(board, event);
        if (board.threads.get(event.id)?.kind === "oversight") turnPostedOversight = true;
        afterBoardChange(ctx);
        if (text.ok && text.text !== "") {
          considerTelegraphic(ctx, { threadId: event.id, text: text.text, cap: MAX_MESSAGE });
        }
        return textResult(
          withPlanStage(board.threads.get(event.id), formatOpenResult(event.id, openThreads(board).length, sizeHint())),
          {
            action: "open",
            id: event.id,
            open: openThreads(board).length,
          },
        );
      }

      if (action === "post") {
        const requested = (params.thread ?? "").trim();
        const open = openThreads(board);
        // The agent's board view: a draft the operator has not written in is not a candidate,
        // and the permanent TODO reference never becomes an implicit post target.
        const visible = open.filter(thread => !awaitingOperator(thread) && thread.kind !== "todo");
        const threadId = requested || lastOperatorThread() || (visible.length === 1 ? visible[0]!.id : "");
        const thread = board.threads.get(threadId);
        if (!thread) {
          return textResult(missingThread(threadId), { action: "post", error: "unknown thread", open: open.length });
        }
        if (thread.status !== "open") {
          return textResult(`Viboard thread ${threadId} is closed. Open a new thread for a new topic.`, {
            action: "post",
            id: threadId,
            error: "closed thread",
            open: open.length,
          });
        }
        const html = normalizeHtml(params.html);
        if (!html.ok) {
          return textResult(html.error, { action: "post", id: threadId, error: html.error, open: open.length });
        }
        const text = normalizeMessage(params.text);
        const formOnly = html.html !== undefined && (params.text ?? "").trim() === "";
        if (!text.ok && !formOnly) {
          const body =
            (params.text ?? "").trim() === ""
              ? "ViBoard: nothing was posted — text is empty and no html form was sent. " +
                `Call viboard_post with thread "${threadId}" and text, an <form> in html, or both.`
              : text.error;
          return textResult(body, { action: "post", id: threadId, error: text.error, open: open.length });
        }
        if (html.html === undefined && text.ok && asksQuestion(text.text)) {
          return textResult(questionFormError(text.text), {
            action: "post",
            id: threadId,
            error: "form required",
            open: open.length,
          });
        }
        // The mirror already recorded this text in Oversight this turn; posting it again would repeat it there.
        // A post carrying a form always appends: the form is the content, and skipping it would drop it.
        if (thread.kind === "oversight" && html.html === undefined && text.ok && alreadyMirrored(text.text)) {
          return textResult(
            `${formatPostResult(threadId, sizeHint())} Already recorded in Oversight by this turn's prose mirror; not posted again.`,
            { action: "post", id: threadId, open: open.length },
          );
        }
        const event = buildPostEvent(threadId, text.ok ? text.text : "", html.html, Date.now());
        try {
          pi.appendEntry(EVENT_TYPE, event);
        } catch (error) {
          return textResult(`ViBoard: could not save the post (${messageOf(error)}); thread unchanged.`, {
            action: "post",
            id: threadId,
            error: "append failed",
            open: open.length,
          });
        }
        applyEvent(board, event);
        dropThreadReminders(threadId, [threadAckPrompt(threadId)]);
        // Free prose belongs to the final assistant message; this turn's mirror must not repeat this row.
        if (thread.kind === "oversight") turnPostedOversight = true;
        afterBoardChange(ctx);
        if (text.ok && text.text !== "") {
          considerTelegraphic(ctx, { threadId, text: text.text, cap: MAX_MESSAGE });
        }
        return textResult(withPlanStage(thread, formatPostResult(threadId, sizeHint())), {
          action: "post",
          id: threadId,
          open: open.length,
        });
      }

      if (action === "plan") {
        const title = normalizeTitle(params.title);
        if (!title.ok) {
          return textResult(title.error, { action: "plan", error: title.error, open: openThreads(board).length });
        }
        const text = normalizeMessage(params.text);
        if (!text.ok) {
          return textResult("ViBoard: plan needs a brief in text (what to plan).", {
            action: "plan",
            error: "missing brief",
            open: openThreads(board).length,
          });
        }
        const slug = planSlugFor(params.slug?.trim() || title.text);
        if (!slug.ok) {
          return textResult(slug.error, { action: "plan", error: slug.error, open: openThreads(board).length });
        }
        const path = planFileUrlForSlug(slug.text);
        const existing = openThreads(board).find(thread => thread.planPath === path);
        if (existing) {
          return textResult(`ViBoard: plan thread ${existing.id} already uses ${path}; pick a different slug.`, {
            action: "plan",
            id: existing.id,
            error: "duplicate plan",
            open: openThreads(board).length,
          });
        }
        const event = buildOpenEvent(board, title.text, text.text, undefined, Date.now(), { path });
        try {
          pi.appendEntry(EVENT_TYPE, event);
        } catch (error) {
          return textResult(`ViBoard: could not save the plan thread (${messageOf(error)}); not opened.`, {
            action: "plan",
            error: "append failed",
            open: openThreads(board).length,
          });
        }
        applyEvent(board, event);
        afterBoardChange(ctx);
        await refreshAgents(ctx);
        return textResult(withPlanStage(board.threads.get(event.id), formatPlanOpenResult(event.id, path, openThreads(board).length, sizeHint())), {
          action: "plan",
          id: event.id,
          open: openThreads(board).length,
        });
      }

      if (action === "propose") {
        const requested = (params.thread ?? "").trim();
        const open = openThreads(board);
        const candidates = open.filter(thread => thread.kind !== "todo");
        const threadId = requested || (candidates.length === 1 ? candidates[0]!.id : "");
        const thread = board.threads.get(threadId);
        if (!thread) {
          return textResult(
            missingThread(threadId),
            { action: "propose", error: "unknown thread", open: open.length },
          );
        }
        if (thread.status !== "open") {
          return textResult(`Viboard thread ${threadId} is closed. Open a new thread for a new topic.`, {
            action: "propose",
            id: threadId,
            error: "closed thread",
            open: open.length,
          });
        }
        if (thread.kind !== "plan" || !thread.planPath) {
          return textResult(`ViBoard: thread ${thread.id} is not a plan thread; open one with viboard_plan.`, {
            action: "propose",
            id: thread.id,
            error: "not a plan thread",
            open: open.length,
          });
        }
        // A form the operator has not answered is the pending question: proposing would replace it
        // with the review form and lose that answer, so nothing is written or appended.
        if (activeFormMessage(thread) !== undefined) {
          return textResult(
            `ViBoard: thread ${thread.id} has an open form; wait for the operator's answer before proposing.`,
            { action: "propose", id: thread.id, error: "form open", open: open.length },
          );
        }
        // Validated before the plan file is touched: a bad question list must not rewrite the draft.
        const query = normalizePlanQuery(params.query);
        if (!query.ok) {
          return textResult(query.error, { action: "propose", id: thread.id, error: query.code, open: open.length });
        }
        const path = thread.planPath;
        const header = `Plan: ${path}\n\n`;
        const draft = (params.text ?? "").trim() === "" ? undefined : normalizePlanText(params.text);
        if (draft !== undefined && !draft.ok) {
          return textResult(draft.error, { action: "propose", id: thread.id, error: draft.error, open: open.length });
        }
        // Refused before the file is touched: an over-cap draft would only be written and read back to fail.
        if (draft !== undefined && header.length + draft.text.length > MAX_MESSAGE) {
          return textResult(planTooLargeError(draft.text.length), {
            action: "propose",
            id: thread.id,
            error: "plan too large",
            open: open.length,
          });
        }
        if (draft !== undefined) {
          const written = await writePlanFile(ctx, path, draft.text);
          if (!written.ok) {
            return textResult(written.error, { action: "propose", id: thread.id, error: "write failed", open: open.length });
          }
        }
        let content: string | null;
        try {
          content = await readPlanFile(path, { localProtocolOptions: ctx.localProtocolOptions ?? {}, cwd: ctx.cwd });
        } catch (error) {
          return textResult(`ViBoard: could not read ${path} (${messageOf(error)}); not proposed.`, {
            action: "propose",
            id: thread.id,
            error: "read failed",
            open: open.length,
          });
        }
        if (content === null) {
          return textResult(`ViBoard: no plan file at ${path}; write it before proposing.`, {
            action: "propose",
            id: thread.id,
            error: "missing plan file",
            open: open.length,
          });
        }
        const body = content.trim();
        if (body === "") {
          return textResult(`ViBoard: plan file ${path} is empty; write the plan before proposing.`, {
            action: "propose",
            id: thread.id,
            error: "empty plan file",
            open: open.length,
          });
        }
        // Refuse, never truncate: the event text must survive parseEvent on replay.
        if (header.length + body.length > MAX_MESSAGE) {
          return textResult(planTooLargeError(body.length), {
            action: "propose",
            id: thread.id,
            error: "plan too large",
            open: open.length,
          });
        }
        // The plan's questions belong on the query form; a buried question would be silently missed.
        if (query.query.length === 0 && planAsksQuestion(body)) {
          return textResult(planQuestionFormError(thread.id), {
            action: "propose",
            id: thread.id,
            error: "form required",
            open: open.length,
          });
        }
        // A complex plan may be decomposed into child plan threads; any failure below falls back whole.
        // A query form never splits: a split closes the parent and would drop the operator's answers.
        let splitVote: JudgeVote | undefined;
        if (query.query.length === 0) {
          try {
            const judge = options.planJudge;
            splitVote = await runSideTurn(() =>
              judge ? judge(body, thread.title) : askPlanSplit(ctx, body, thread.title),
            );
          } catch (error) {
            pi.logger.warn(`ViBoard: could not judge whether thread ${thread.id} should split: ${messageOf(error)}`);
          }
        }
        if (splitVote !== undefined) {
          recordDecision(
            ctx,
            thread.id,
            "plan-split",
            judgeDecisionText(
              "Should this plan be split into child plans",
              splitVote.verdict,
              splitVote.score,
              splitVote.threshold,
            ),
          );
        }
        const wantsSplit = splitVote?.verdict === true;
        if (wantsSplit) {
          const asked = await splitParts(ctx, thread.title, body);
          if (asked !== undefined) {
            recordDecision(
              ctx,
              thread.id,
              "split",
              `Plan split: ${asked.length} child plans — ${asked.map(part => part.title).join("; ")}`,
            );
            const seqBefore = board.seq;
            const used = new Set<string>();
            for (const item of board.threads.values()) if (item.planPath !== undefined) used.add(item.planPath);
            const children: SplitPart[] = [];
            for (const part of asked) {
              const slug = planSlugFor(part.title);
              const childPath = slug.ok ? planFileUrlForSlug(slug.text) : undefined;
              if (childPath === undefined || used.has(childPath)) break;
              used.add(childPath);
              children.push({ id: allocateThreadId(board), title: part.title, path: childPath, scope: part.scope });
            }
            if (children.length === asked.length) {
              const event = buildSplitEvent(thread.id, children, Date.now());
              try {
                pi.appendEntry(EVENT_TYPE, event);
              } catch (error) {
                board.seq = seqBefore;
                return textResult(`ViBoard: could not save the plan split (${messageOf(error)}); not proposed.`, {
                  action: "propose",
                  id: thread.id,
                  error: "append failed",
                  open: open.length,
                });
              }
              applyEvent(board, event);
              if (board.threads.get(thread.id)?.status === "closed") forgetClosedThread(thread.id);
              afterBoardChange(ctx);
              return textResult(formatSplitResult(thread.id, children, sizeHint()), {
                action: "propose",
                id: thread.id,
                open: openThreads(board).length,
              });
            }
            // An unusable slug or a path collision abandons this attempt's ids; the plan posts whole.
            board.seq = seqBefore;
          }
        }
        const text = header + body;
        const html = query.query.length > 0 ? planQuestionFormHtml(query.query) : planChoiceHtml();
        const checked = normalizeHtml(html);
        if (!checked.ok) {
          return textResult(checked.error, { action: "propose", id: thread.id, error: checked.error, open: open.length });
        }
        const event = buildProposeEvent(thread.id, path, text, html, Date.now(), query.query);
        try {
          pi.appendEntry(EVENT_TYPE, event);
        } catch (error) {
          return textResult(`ViBoard: could not save the plan review (${messageOf(error)}); not proposed.`, {
            action: "propose",
            id: thread.id,
            error: "append failed",
            open: open.length,
          });
        }
        applyEvent(board, event);
        dropThreadReminders(thread.id, [
          threadAckPrompt(thread.id),
          planAckPrompt(thread.id, "refine"),
        ]);
        afterBoardChange(ctx);
        considerTelegraphic(ctx, { threadId: thread.id, text: body, cap: SPLIT_INPUT_MAX });
        if (openView === undefined) {
          ctx.ui.notify(`ViBoard: plan review waiting on thread ${thread.id}; run /viboard to decide.`, "info");
        }
        return textResult(withPlanStage(board.threads.get(thread.id), formatProposeResult(thread.id, path, query.query.length)), {
          action: "propose",
          id: thread.id,
          open: open.length,
        });
      }

      if (action === "list") {
        if (todoThreadId() !== undefined) refreshTodoState(ctx, { reconcile: true, ledger: "merge" });
        const counts = todoThreadId() === undefined ? undefined : todoCounts(todoPhases);
        return textResult(
          formatList(board, (await knobsFor(ctx)).threadSort, counts === undefined ? undefined : { completed: counts.completed, total: counts.total }),
          {
            action: "list",
            open: openThreads(board).length,
          },
        );
      }

      if (action === "read") {
        const threadId = (params.thread ?? "").trim() || lastOperatorThread();
        const thread = board.threads.get(threadId);
        if (!thread) {
          return textResult(
            missingThread(threadId),
            { action: "read", error: "unknown thread", open: openThreads(board).length },
          );
        }
        if (thread.kind === "todo") refreshTodoState(ctx, { reconcile: true, ledger: "merge" });
        const todoNote = thread.kind === "todo" ? todoReadNote() : undefined;
        const limit = compactPromptLatched === true ? COMPACT_READ_CHARS : MAX_READ_CHARS;
        const full = formatReadThread(thread, { limit: Infinity, ...(todoNote === undefined ? {} : { todo: todoNote }) });
        if (full.length <= limit) {
          return textResult(full, {
            action: "read",
            id: thread.id,
            open: openThreads(board).length,
          });
        }
        let fullUrl: string | undefined;
        try {
          const id = await ctx.sessionManager.saveArtifact(full);
          if (id === undefined) {
            pi.logger.warn(
              `ViBoard: could not save the full transcript for thread ${thread.id}: the session returned no artifact id.`,
            );
          } else {
            fullUrl = spillUrl(id);
          }
        } catch (error) {
          pi.logger.warn(`ViBoard: could not save the full transcript for thread ${thread.id}: ${messageOf(error)}`);
        }
        return textResult(
          formatReadThread(thread, { limit, fullUrl, ...(todoNote === undefined ? {} : { todo: todoNote }) }),
          {
            action: "read",
            id: thread.id,
            open: openThreads(board).length,
          },
        );
      }

      if (action === "close") {
        // Closing is destructive, so a dropped argument must not pick a thread: the error names the ids.
        const threadId = (params.thread ?? "").trim();
        const thread = board.threads.get(threadId);
        if (!thread) {
          return textResult(
            missingThread(threadId),
            { action: "close", error: "unknown thread", open: openThreads(board).length },
          );
        }
        if (thread.kind === "oversight" || thread.kind === "todo") {
          const name = thread.kind === "oversight" ? "Oversight" : "TODO";
          return textResult(`ViBoard: the ${name} thread is permanent; post to it instead.`, {
            action: "close",
            id: threadId,
            error: "permanent",
            open: openThreads(board).length,
          });
        }
        if (thread.status !== "open") {
          return textResult(`Viboard thread ${threadId} is already closed.`, {
            action: "close",
            id: threadId,
            error: "already closed",
            open: openThreads(board).length,
          });
        }
        // An unapproved plan would otherwise vanish and the work carry on without a decision.
        if (thread.kind === "plan" && thread.planStage !== "approved") {
          return textResult(
            `ViBoard: plan thread ${threadId} has not been decided. Propose it and let the operator choose Save to close it unexecuted, or ask the operator to abandon the plan; the decision arrives through the form, so do not retry the close.`,
            { action: "close", id: threadId, error: "undecided", open: openThreads(board).length },
          );
        }
        // Open direct QUESTION children hold the thread open: closing it would orphan them and
        // lose their pending answer backfill.
        const childIds = openQuestionChildIds(board, threadId);
        if (childIds.length > 0) {
          const ids = childIds.map(id => `[${id}]`).join(", ");
          const noun = childIds.length === 1 ? "child" : "children";
          return textResult(
            `ViBoard: thread ${threadId} still has open QUESTION ${noun}: ${ids}. Wait for ${
              childIds.length === 1 ? "it" : "them"
            } to close before closing this thread.`,
            { action: "close", id: threadId, error: "open children", open: openThreads(board).length },
          );
        }
        // A pending close request or another unanswered form is the operator's question: asking
        // again would replace or duplicate it, so nothing is posted. An answered close request
        // whose reply is still queued is hidden from `activeFormMessage`, so check the queue first:
        // undelivered operator input is newer than every committed row, including a ctrl-r request.
        const active = activeFormMessage(thread);
        const queuedCloseAnswer = queued.some(
          item => item.threadId === threadId && item.closeRequest !== undefined,
        );
        if (queuedCloseAnswer) {
          return textResult(
            `ViBoard: the operator's answer to the close request on thread ${threadId} is already queued; wait for it to be delivered. Do not post another.`,
            { action: "close", id: threadId, error: "pending", open: openThreads(board).length },
          );
        }
        // A QUESTION thread never direct-closes: ctrl-r is only a review trigger, and the close
        // always goes through a proposed answer the operator accepts or rejects on the form.
        if (thread.kind === "question") {
          if (queued.some(item => item.threadId === threadId)) {
            return textResult(
              `ViBoard: the operator has queued input on thread ${threadId} that has not been delivered yet; wait for queued input to commit before closing.`,
              { action: "close", id: threadId, error: "pending", open: openThreads(board).length },
            );
          }
          if (active?.closeRequest === true) {
            return textResult(
              `ViBoard: thread ${threadId} already has a pending close request; it is waiting on the operator's answer. Do not post another.`,
              { action: "close", id: threadId, error: "pending", open: openThreads(board).length },
            );
          }
          const rawAnswer = typeof params.answer === "string" ? params.answer.replace(/\r\n?/g, "\n") : "";
          const answer = sanitizeText(rawAnswer).trim();
          if (answer === "" || answer.length > MAX_PROPOSED_ANSWER) {
            return textResult(
              "ViBoard: a QUESTION thread close request needs answer: the proposed answer for the linked field.",
              { action: "close", id: threadId, error: "answer required", open: openThreads(board).length },
            );
          }
          if (active !== undefined && !operatorRequestedClose(thread)) {
            return textResult(
              `ViBoard: thread ${threadId} has an open form; wait for the operator's answer before asking to close.`,
              { action: "close", id: threadId, error: "form open", open: openThreads(board).length },
            );
          }
          const questionEvent = buildQuestionCloseRequestEvent(threadId, answer, Date.now());
          try {
            pi.appendEntry(EVENT_TYPE, questionEvent);
          } catch (error) {
            return textResult(`ViBoard: could not post the close request (${messageOf(error)}); thread unchanged.`, {
              action: "close",
              id: threadId,
              error: "append failed",
              open: openThreads(board).length,
            });
          }
          if (!applyEvent(board, questionEvent)) {
            return textResult(`ViBoard: could not post the close request on thread ${threadId}; thread unchanged.`, {
              action: "close",
              id: threadId,
              error: "apply failed",
              open: openThreads(board).length,
            });
          }
          afterBoardChange(ctx);
          return textResult(formatQuestionCloseRequestResult(threadId), {
            action: "close",
            id: threadId,
            open: openThreads(board).length,
          });
        }
        // The operator's ctrl-r review request is their consent to close when the director agrees:
        // close directly even while a form is open or a close request is pending, unless newer
        // operator input for this thread is still queued and has not committed yet.
        if (operatorRequestedClose(thread)) {
          if (queued.some(item => item.threadId === threadId)) {
            return textResult(
              `ViBoard: the operator has queued input on thread ${threadId} that has not been delivered yet; wait for it to commit before closing.`,
              { action: "close", id: threadId, error: "pending", open: openThreads(board).length },
            );
          }
          const closeAt = Date.now();
          if (thread.budget !== undefined) flushBudgetThread(threadId, closeAt);
          const closeEvent = buildCloseEvent(threadId, closeAt);
          try {
            pi.appendEntry(EVENT_TYPE, closeEvent);
          } catch (error) {
            return textResult(`ViBoard: could not close the thread (${messageOf(error)}); thread unchanged.`, {
              action: "close",
              id: threadId,
              error: "append failed",
              open: openThreads(board).length,
            });
          }
          if (!applyEvent(board, closeEvent)) {
            return textResult(`ViBoard: could not close thread ${threadId}; thread unchanged.`, {
              action: "close",
              id: threadId,
              error: "apply failed",
              open: openThreads(board).length,
            });
          }
          const closedBudget = board.threads.get(threadId)?.budget;
          if (closedBudget !== undefined) delete closedBudget.anchorAt;
          forgetClosedThread(threadId);
          evaluateBudgets(ctx);
          armBudgetTimer(ctx);
          syncPlanGate(ctx);
          afterBoardChange(ctx);
          return textResult(formatCloseByOperatorRequestResult(threadId), {
            action: "close",
            id: threadId,
            open: openThreads(board).length,
          });
        }
        if (active?.closeRequest === true) {
          return textResult(
            `ViBoard: thread ${threadId} already has a pending close request; it is waiting on the operator's answer. Do not post another.`,
            { action: "close", id: threadId, error: "pending", open: openThreads(board).length },
          );
        }
        if (active !== undefined) {
          return textResult(
            `ViBoard: thread ${threadId} has an open form; wait for the operator's answer before asking to close.`,
            { action: "close", id: threadId, error: "form open", open: openThreads(board).length },
          );
        }
        const event = buildCloseRequestEvent(threadId, Date.now());
        try {
          pi.appendEntry(EVENT_TYPE, event);
        } catch (error) {
          return textResult(`ViBoard: could not post the close request (${messageOf(error)}); thread unchanged.`, {
            action: "close",
            id: threadId,
            error: "append failed",
            open: openThreads(board).length,
          });
        }
        if (!applyEvent(board, event)) {
          return textResult(`ViBoard: could not post the close request on thread ${threadId}; thread unchanged.`, {
            action: "close",
            id: threadId,
            error: "apply failed",
            open: openThreads(board).length,
          });
        }
        afterBoardChange(ctx);
        return textResult(formatCloseRequestResult(threadId), {
          action: "close",
          id: threadId,
          open: openThreads(board).length,
        });
      }

      return textResult("ViBoard: unknown action.", {
        action,
        open: openThreads(board).length,
        error: "unknown action",
      });
    };

  const runRegisteredTool = async (
    action: ViboardAction,
    toolCallId: string,
    params: ViboardParams,
    ctx: ExtensionContext,
  ) => {
    const normalized = normalizeViboardArgs(VIBOARD_TOOL_NAMES[action], params);
    if (!normalized.ok) return textResult(normalized.reason, { action, error: "invalid arguments" });
    const result = await runTool(action, normalized.args as ViboardParams, ctx);
    const id = result.details.id;
    if (id !== undefined && ctx.agent.kind === "main") noteResolvedToolCall(toolCallId, id);
    return result;
  };

  /** Lazily created worker runtime: one host per extension instance, resolved on first worker call. */
  let workerRuntime: WorkerRuntime | undefined;
  const workerRuntimeFor = (ctx: ExtensionContext): WorkerRuntime | undefined => {
    if (workerRuntime !== undefined) return workerRuntime;
    const host = options.workerHost?.(ctx) ?? createWorkerHost(pi, ctx);
    if (host === undefined) return undefined;
    workerRuntime = new WorkerRuntime(host);
    workerRuntime.hydrate();
    return workerRuntime;
  };

  const resetWorkerRuntime = (): void => {
    if (workerRuntime === undefined) return;
    workerRuntime.shutdown();
    workerRuntime = undefined;
  };

  const runWorkerTool = async (
    action: ViboardWorkerAction,
    toolCallId: string,
    params: unknown,
    ctx: ExtensionContext,
  ) => {
    const normalized = normalizeViboardArgs(VIBOARD_WORKER_TOOL_NAMES[action], params);
    if (!normalized.ok) return textResult(normalized.reason, { action, error: "invalid arguments" });
    if (ctx.agent.kind !== "main") {
      return textResult("ViBoard worker tools are available only to the top-level session.", {
        action,
        error: "subagent",
      });
    }
    if (!ctx.hasUI || ctx.mode !== "tui") {
      return textResult("ViBoard worker tools need the interactive TUI.", { action, error: "no ui" });
    }
    if (action === "spawn" && !vibeActive(ctx)) {
      return textResult("ViBoard: viboard_spawn is available only in vibe mode.", { action, error: "not vibe" });
    }
    if (action !== "spawn" && !vibeActive(ctx) && !(workerRuntime !== undefined && workerRuntime.workers().length > 0)) {
      return textResult("ViBoard: worker tools are available only in vibe mode.", { action, error: "not vibe" });
    }
    const runtime = workerRuntimeFor(ctx);
    if (runtime === undefined) {
      return textResult("ViBoard: worker tools are unavailable on this host.", { action, error: "unavailable" });
    }
    if (action === "spawn") {
      const args = normalized.args as { task: string; agent?: string; name?: string };
      const agent = WorkerRuntime.resolveAgent(args.agent);
      if (agent === "plan-drafter" && matchPlanMarker(args.task) === undefined) {
        return textResult(`ViBoard: ${PLAN_DRAFTER_MARKER_REQUIRED}`, { action, error: PLAN_DRAFTER_MARKER_REQUIRED });
      }
      const result = await runtime.spawn({
        task: args.task,
        ...(args.agent === undefined ? {} : { agent: args.agent }),
        ...(args.name === undefined ? {} : { name: args.name }),
        toolCallId,
      });
      if (!result.ok) return textResult("ViBoard: " + result.error, { action, error: result.error });
      const worker = result.worker;
      return textResult(`ViBoard: worker ${worker.id} (${worker.agent}) started; job ${worker.jobId}.`, {
        action,
        id: worker.id,
        worker: { id: worker.id, agent: worker.agent, jobId: worker.jobId, state: worker.state },
      });
    }
    if (action === "send") {
      const args = normalized.args as { worker: string; message: string };
      const result = await runtime.send(args.worker, args.message, toolCallId);
      if (!result.ok) return textResult("ViBoard: " + result.error, { action, id: args.worker, error: result.error });
      return textResult(`ViBoard: message ${result.mode} -> ${args.worker}.`, { action, id: args.worker });
    }
    if (action === "kill") {
      const args = normalized.args as { worker: string };
      const result = await runtime.kill(args.worker);
      if (!result.ok) return textResult("ViBoard: " + result.error, { action, id: args.worker, error: result.error });
      return textResult(`ViBoard: worker ${args.worker} killed.`, { action, id: args.worker });
    }
    const { workers, definitions } = runtime.list();
    const lines = workers.map(worker =>
      worker.name === undefined
        ? `${worker.id} [${worker.agent}] ${worker.state}`
        : `${worker.id} [${worker.agent}] ${worker.state} ${worker.name}`,
    );
    const body = [
      ...(lines.length > 0 ? lines : ["no workers"]),
      `definitions: ${definitions.map(definition => definition.name).join(", ")}`,
    ];
    return textResult(`ViBoard: ${body.join("\n")}`, { action });
  };

  /** shortcut: host ToolDefinition omits lenientArgValidation; the adapter forwards arbitrary definition properties. */
  const lenientFlag = { lenientArgValidation: true as const };
  const toolFlags = {
    strict: true,
    approval: "read" as const,
    loadMode: "essential" as const,
    defaultInactive: true,
    ...lenientFlag,
  };
  const renderTool = (action: string) =>
    function renderCall(args: { title?: string; thread?: string; html?: string }, _options: unknown, theme: ExtensionTheme) {
      const line = `${theme.fg("toolTitle", theme.bold("ViBoard"))} ${theme.fg("muted", toolCallSummary(action, args))}`;
      return { render: () => [line] };
    };
  const renderWorkerTool = (action: string) =>
    function renderCall(args: { worker?: string; name?: string }, _options: unknown, theme: ExtensionTheme) {
      const line = `${theme.fg("toolTitle", theme.bold("ViBoard"))} ${theme.fg("muted", toolCallSummary(action, { thread: args.worker, title: args.name }))}`;
      return { render: () => [line] };
    };

  pi.registerTool<typeof openParameters, ViboardDetails>({
    name: VIBOARD_TOOL_NAMES.open,
    label: "ViBoard open",
    description: "Open a ViBoard thread: one topic per thread, returns immediately; operator replies as a user message.",
    ...toolFlags,
    renderCall: renderTool("open"),
    parameters: openParameters,
    execute: (toolCallId, params, _signal, _onUpdate, ctx) => runRegisteredTool("open", toolCallId, params, ctx),
  });
  pi.registerTool<typeof postParameters, ViboardDetails>({
    name: VIBOARD_TOOL_NAMES.post,
    label: "ViBoard post",
    description: "Post a follow-up to a ViBoard thread, or replace its form.",
    ...toolFlags,
    renderCall: renderTool("post"),
    parameters: postParameters,
    execute: (toolCallId, params, _signal, _onUpdate, ctx) => runRegisteredTool("post", toolCallId, params, ctx),
  });
  pi.registerTool<typeof listParameters, ViboardDetails>({
    name: VIBOARD_TOOL_NAMES.list,
    label: "ViBoard list",
    description: "List open ViBoard threads: id, title, message count, last message.",
    ...toolFlags,
    renderCall: renderTool("list"),
    parameters: listParameters,
    execute: (toolCallId, params, _signal, _onUpdate, ctx) => runRegisteredTool("list", toolCallId, params, ctx),
  });
  pi.registerTool<typeof readParameters, ViboardDetails>({
    name: VIBOARD_TOOL_NAMES.read,
    label: "ViBoard read",
    description:
      "Read one ViBoard thread's transcript, with [form] markers; long threads keep opening and newest, full text in local://.",
    ...toolFlags,
    renderCall: renderTool("read"),
    parameters: readParameters,
    execute: (toolCallId, params, _signal, _onUpdate, ctx) => runRegisteredTool("read", toolCallId, params, ctx),
  });
  pi.registerTool<typeof closeParameters, ViboardDetails>({
    name: VIBOARD_TOOL_NAMES.close,
    label: "ViBoard close",
    description: "Close a ViBoard thread; QUESTION needs answer (proposed field answer), never direct-closes; else operator confirms.",
    ...toolFlags,
    renderCall: renderTool("close"),
    parameters: closeParameters,
    execute: (toolCallId, params, _signal, _onUpdate, ctx) => runRegisteredTool("close", toolCallId, params, ctx),
  });
  pi.registerTool<typeof planParameters, ViboardDetails>({
    name: VIBOARD_TOOL_NAMES.plan,
    label: "ViBoard plan",
    description: "Start a ViBoard plan thread with local://<slug>-plan.md.",
    ...toolFlags,
    renderCall: renderTool("plan"),
    parameters: planParameters,
    execute: (toolCallId, params, _signal, _onUpdate, ctx) => runRegisteredTool("plan", toolCallId, params, ctx),
  });
  pi.registerTool<typeof proposeParameters, ViboardDetails>({
    name: VIBOARD_TOOL_NAMES.propose,
    label: "ViBoard propose",
    description: "Post a plan for the operator's decision; reads the plan file if text omitted.",
    ...toolFlags,
    renderCall: renderTool("propose"),
    parameters: proposeParameters,
    execute: (toolCallId, params, _signal, _onUpdate, ctx) => runRegisteredTool("propose", toolCallId, params, ctx),
  });
  pi.registerTool<typeof budgetParameters, ViboardDetails>({
    name: VIBOARD_TOOL_NAMES.budget,
    label: "ViBoard budget",
    description: "Set thread token, cost, or active-clock caps; omit/zero clears one, all unset removes.",
    ...toolFlags,
    renderCall: renderTool("budget"),
    parameters: budgetParameters,
    execute: (toolCallId, params, _signal, _onUpdate, ctx) => runRegisteredTool("budget", toolCallId, params, ctx),
  });

  const contextParameters = z.object({
    action: z
      .enum(["status", "elide", "pin", "restore", "compact"])
      .describe("status: window, totals, anchors; elide: one-line stand-ins; pin: keep a fact; restore: drop marks; compact: queue one"),
    text: z.string().optional().describe("pin: the fact to keep (max 2000 characters)"),
    items: z.array(z.string()).optional().describe("elide/restore: anchor lines from status, e.g. call:<id> or msg:<timestamp>"),
    reason: z.string().optional().describe("elide: short note for the transcript mark"),
    mode: z.string().optional().describe("compact: remote, snapcompact, handoff, soft, spotlight, shake, or smolscan"),
    focus: z.string().optional().describe("compact: one or two sentences the summary must keep"),
  });

  pi.registerTool<typeof contextParameters, ViboardDetails>({
    name: CONTEXT_TOOL_NAME,
    label: "Context control",
    description: `Manage your own context window. Every number is the host's estimate; an elide only rewrites the next request, never history or storage.
- status: window, used, free, threshold, category totals, and the twelve largest elidable entries with anchors. Read-only; costs one tokenize.
- elide: items (anchors from status) replace those entries with a one-line stand-in in the next request; restore reverses it.
- pin: text keeps a fact for the next summary until restore; restore with no items also clears pins.
- compact: queue a compaction for the end of the turn; focus says what the summary must keep, mode picks a one-off method.
Rules: never elide one anchor twice in a turn, batch anchors into one elide call, and at most two edits of one mark; a tripping turn gets a warning, and the third revokes the tools for the session. Deeper guidance is in the context-control skill.`,
    parameters: contextParameters,
    strict: true,
    approval: "read",
    loadMode: "essential",
    defaultInactive: true,
    ...lenientFlag,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const normalized = normalizeViboardArgs(CONTEXT_TOOL_NAME, params);
      if (!normalized.ok) {
        return textResult(normalized.reason, { action: String(params.action), error: "invalid arguments" });
      }
      const contextParams = normalized.args as {
        action: string;
        text?: string;
        items?: string[];
        reason?: string;
        mode?: string;
        focus?: string;
      };
      if (ctx.agent.kind !== "main") {
        return textResult("ViBoard: viboard_context is available only to the top-level session.", {
          action: String(contextParams.action),
          error: "subagent",
        });
      }
      if (!ctx.hasUI || ctx.mode !== "tui") {
        return textResult("ViBoard: viboard_context needs the interactive TUI.", {
          action: String(contextParams.action),
          error: "no ui",
        });
      }
      if (!vibeActive(ctx)) {
        return textResult("ViBoard: viboard_context is available only in vibe mode.", {
          action: String(contextParams.action),
          error: "not vibe",
        });
      }
      const knobs = await knobsFor(ctx);
      if (!knobs.contextTool) {
        return textResult("ViBoard: viboard_context is disabled (contextTool is off); nothing was changed.", {
          action: String(contextParams.action),
          error: "disabled",
        });
      }
      if (discipline.revokedAt !== undefined) {
        return textResult(
          `ViBoard: viboard_context is revoked for this session after ${WARNINGS_BEFORE_REVOKE}/${WARNINGS_BEFORE_REVOKE} context-control warnings; nothing was changed.`,
          { action: String(contextParams.action), error: "revoked" },
        );
      }
      const outcome = await runContextAction(ctx, contextParams);
      judgeContextTurn(ctx, outcome.trips);
      return textResult(outcome.text, outcome.details);
    },
  });

  pi.registerTool<typeof spawnParameters, ViboardDetails>({
    name: VIBOARD_WORKER_TOOL_NAMES.spawn,
    label: "ViBoard spawn",
    description: "Spawn a worker subagent for a task; returns its id and job immediately.",
    ...toolFlags,
    approval: "exec",
    renderCall: renderWorkerTool("spawn"),
    parameters: spawnParameters,
    execute: (toolCallId, params, _signal, _onUpdate, ctx) => runWorkerTool("spawn", toolCallId, params, ctx),
  });
  pi.registerTool<typeof sendParameters, ViboardDetails>({
    name: VIBOARD_WORKER_TOOL_NAMES.send,
    label: "ViBoard send",
    description: "Send a message to a worker: steers a running worker, queues while settling, else starts a follow-up turn.",
    ...toolFlags,
    approval: "exec",
    renderCall: renderWorkerTool("send"),
    parameters: sendParameters,
    execute: (toolCallId, params, _signal, _onUpdate, ctx) => runWorkerTool("send", toolCallId, params, ctx),
  });
  pi.registerTool<typeof killParameters, ViboardDetails>({
    name: VIBOARD_WORKER_TOOL_NAMES.kill,
    label: "ViBoard kill",
    description: "Kill a tracked worker by id.",
    ...toolFlags,
    approval: "exec",
    renderCall: renderWorkerTool("kill"),
    parameters: killParameters,
    execute: (toolCallId, params, _signal, _onUpdate, ctx) => runWorkerTool("kill", toolCallId, params, ctx),
  });
  pi.registerTool<typeof workerListParameters, ViboardDetails>({
    name: VIBOARD_WORKER_TOOL_NAMES.list,
    label: "ViBoard list",
    description: "List tracked workers with state, and the available agent definitions.",
    ...toolFlags,
    renderCall: renderWorkerTool("list"),
    parameters: workerListParameters,
    execute: (toolCallId, params, _signal, _onUpdate, ctx) => runWorkerTool("list", toolCallId, params, ctx),
  });

  const vibeActive = (ctx: ExtensionContext): boolean => {
    try {
      return ctx.sessionModes?.getState().vibe.status === "active";
    } catch {
      return false;
    }
  };

  /** Validate, append, and apply one new thread; the caller reports any error. */
  const createThread = (
    ctx: ExtensionContext,
    rawTitle: string,
    kind: ThreadKind = "topic",
  ): { ok: true; id: string } | { ok: false; error: string } => {
    const title = normalizeTitle(rawTitle);
    if (!title.ok) return { ok: false, error: title.error };
    let plan: PlanMeta | undefined;
    if (kind === "plan") {
      const slug = planSlugFor(title.text);
      if (!slug.ok) return { ok: false, error: slug.error };
      const path = planFileUrlForSlug(slug.text);
      const existing = openThreads(board).find(thread => thread.planPath === path);
      if (existing) {
        return { ok: false, error: `ViBoard: plan thread ${existing.id} already uses ${path}; pick a different title.` };
      }
      plan = { path };
    }
    // One permanent thread: the title and the flag both mean oversight, so guard before appending.
    const oversight = kind === "oversight" || (kind !== "plan" && title.text === "Oversight");
    if (oversight) {
      const existing = openThreads(board).find(thread => thread.kind === "oversight");
      if (existing) return { ok: false, error: `ViBoard: the Oversight thread already exists (${existing.id}).` };
    }
    const event = buildCreateEvent(board, title.text, Date.now(), plan, oversight);
    try {
      pi.appendEntry(EVENT_TYPE, event);
    } catch (error) {
      return { ok: false, error: `ViBoard: could not save the thread (${messageOf(error)}); not opened.` };
    }
    applyEvent(board, event);
    void reloadDeadlines(ctx);
    refreshWidget(ctx);
    return { ok: true, id: event.id };
  };

  // The host's live composer provider, captured through the pi-compatible factory. The factory
  // runs on every provider rebuild, so the slot always points at the current instance.
  let hostProvider: AutocompleteProvider | undefined;
  let hostProviderRegistered = false;

  /** A leading-slash invocation, parsed the way the host parses one: name up to whitespace or colon. */
  interface SlashInvocation {
    name: string;
    args: string;
  }

  const parseSlashInvocation = (text: string): SlashInvocation | undefined => {
    const line = text.trim();
    if (!line.startsWith("/") || line.length < 2) return undefined;
    const body = line.slice(1);
    const separator = body.search(/[\s:]/);
    if (separator === -1) return { name: body, args: "" };
    return { name: body.slice(0, separator), args: body.slice(separator + 1).trim() };
  };

  /** Builtin names plus every command the session exposes: extension, custom, skill, prompt and file. */
  const hostCommandNames = (): ReadonlySet<string> => {
    const names = new Set<string>(BUILTIN_SLASH_COMMAND_RESERVED_NAMES);
    try {
      if (typeof pi.getCommands === "function") {
        for (const command of pi.getCommands()) names.add(command.name);
      }
      const session = localMainSession();
      if (session) {
        for (const template of session.promptTemplates) names.add(template.name);
        for (const command of session.slashCommands) names.add(command.name);
      }
    } catch (error) {
      pi.logger.warn(`ViBoard: could not list host commands: ${messageOf(error)}`);
    }
    return names;
  };

  /**
   * Run a host inline command in place over the mounted board: its menu stacks above the board and
   * focus returns when it closes. False when the provider has no inline row for the line.
   */
  const runHostInline = (line: string): boolean => {
    const provider = hostProvider;
    if (!provider?.trySyncMidPromptSlashCompletion) return false;
    try {
      const probe = `x ${line}`;
      const found = provider.trySyncMidPromptSlashCompletion([probe], 0, probe.length);
      const item = found?.items.find(candidate => candidate.inlineAction !== undefined);
      if (item?.inlineAction === undefined) return false;
      item.inlineAction.run();
      return true;
    } catch (error) {
      pi.logger.warn(`ViBoard: inline command failed: ${messageOf(error)}`);
      return false;
    }
  };

  /** A class A command handed to the host composer, waiting for the board's return. */
  interface PendingHandoff {
    ctx: ExtensionContext;
    name: string;
    armed: boolean;
    timer: Timer;
    removeKey?: () => void;
  }
  let pendingHandoff: PendingHandoff | undefined;
  const HANDOFF_RETURN_MS = 10 * 60_000;

  const disarmHandoff = (): void => {
    const pending = pendingHandoff;
    if (pending === undefined) return;
    pendingHandoff = undefined;
    pending.removeKey?.();
    pending.removeKey = undefined;
    try {
      pending.ctx.clearTimer(pending.timer);
    } catch {
      // The session that scheduled it is gone.
    }
  };

  /** The first key that reaches the host composer means the host overlay above it has closed. */
  const armHandoffReturn = (): void => {
    const pending = pendingHandoff;
    if (pending === undefined || pending.armed) return;
    pending.armed = true;
    const composer = pending.ctx.ui.composer;
    if (composer === undefined) return;
    pending.removeKey = composer.addKeyHandler(() => {
      const current = pendingHandoff;
      if (current === undefined || !current.armed) return false;
      return returnAfterHandoff(current.ctx);
    });
  };

  const returnAfterHandoff = (ctx: ExtensionContext): boolean => {
    const pending = pendingHandoff;
    if (pending === undefined || !pending.armed) return false;
    if (openView !== undefined) {
      disarmHandoff();
      return true;
    }
    const threadId = lastSelectedId;
    const focus = lastFocus;
    disarmHandoff();
    void showBoard(ctx, threadId, focus);
    return true;
  };

  /** Prefill the host composer with a known host command; the caller closes the board. */
  const startHandoff = (ctx: ExtensionContext, line: string): boolean => {
    const parsed = parseSlashInvocation(line);
    if (parsed === undefined) return false;
    disarmHandoff();
    try {
      ctx.ui.setEditorText(line);
    } catch {
      return false;
    }
    pendingHandoff = {
      ctx,
      name: parsed.name,
      armed: false,
      timer: ctx.setTimeout(() => disarmHandoff(), HANDOFF_RETURN_MS),
    };
    ctx.ui.notify(`ViBoard: ${line} runs in the host composer; press Enter.`, "info");
    return true;
  };

  /**
   * A plan thread for `/viboard plan`, `/plan` and the board's plan prompt: the brief is the opening
   * message and its first sentence the title. Any brief opens one — the file name is derived, never
   * refused. The caller surfaces the error.
   */
  const createPlanThread = (
    ctx: ExtensionContext,
    brief: string,
  ): { ok: true; id: string } | { ok: false; error: string } => {
    const title = normalizeTitle(planSubject(brief));
    if (!title.ok) return { ok: false, error: title.error };
    const text = normalizeMessage(brief);
    if (!text.ok) return { ok: false, error: text.error };
    const path = freePlanPath(title.text);
    const event = buildOpenEvent(board, title.text, text.text, undefined, Date.now(), { path });
    try {
      pi.appendEntry(EVENT_TYPE, event);
    } catch (error) {
      return { ok: false, error: `ViBoard: could not save the plan thread (${messageOf(error)}); not opened.` };
    }
    applyEvent(board, event);
    afterBoardChange(ctx);
    return { ok: true, id: event.id };
  };

  /** A ViBoard-owned command run from the composer; the set is the extension point for new ones. */
  const openFromBoard = async (ctx: ExtensionContext, args: string): Promise<boolean> => {
    const raw = args.trim();
    if (raw === "") {
      ctx.ui.notify("ViBoard: the board is already open.", "info");
      return true;
    }
    if (/^todo$/i.test(raw)) {
      const id = ensureTodoThread(ctx) ?? todoThreadId();
      if (id === undefined) boardNotice(ctx, "ViBoard: the TODO thread is unavailable.");
      else openView?.revealTodo(id, "editor");
      return true;
    }
    const pruneRequest = /^prune(?:\s+([\s\S]*))?$/i.exec(raw);
    if (pruneRequest) {
      await pruneCommand(ctx, pruneRequest[1] ?? "", openView?.selectedThreadId);
      return true;
    }
    if (/^plan$/i.test(raw)) {
      ctx.ui.notify("ViBoard: give the plan a topic, e.g. /viboard plan auth token refresh.", "warning");
      return true;
    }
    const planRequest = /^plan\s+([\s\S]+)$/i.exec(raw);
    if (planRequest) {
      const created = createPlanThread(ctx, planRequest[1]!.trim());
      if (!created.ok) ctx.ui.notify(created.error, "warning");
      else ctx.ui.notify(`ViBoard: opened thread ${created.id}.`, "info");
      return true;
    }
    const created = createThread(ctx, raw, "topic");
    if (!created.ok) {
      ctx.ui.notify(created.error, "warning");
      return true;
    }
    bump();
    ctx.ui.notify(`ViBoard: opened thread ${created.id}.`, "info");
    return true;
  };

  /** A command outcome shown as the board's runtime notice row, or a toast when it has closed. */
  const boardNotice = (ctx: ExtensionContext, text: string, threadId?: string): void => {
    if (openView !== undefined) openView.showNotice(text, threadId);
    else ctx.ui.notify(text, "warning");
  };

  type RetentionMode = "all" | "closed" | "messages";
  interface RetentionOutcome {
    pruned: number;
    trimmedThreads: number;
    trimmedRows: number;
    failed: boolean;
  }
  /** One warn per failing streak, so a broken branch does not log on every open or turn end. */
  let retentionFailureLogged = false;
  const warnRetentionFailure = (detail: string): void => {
    if (retentionFailureLogged) return;
    retentionFailureLogged = true;
    pi.logger.warn(`ViBoard: retention could not be saved (${detail}); board unchanged.`);
  };
  /** Append then apply one retention event; a failure leaves the live board untouched. */
  const appendRetentionEvent = (event: BoardEvent): boolean => {
    try {
      pi.appendEntry(EVENT_TYPE, event);
    } catch (error) {
      warnRetentionFailure(messageOf(error));
      return false;
    }
    let applied = false;
    try {
      applied = applyEvent(board, event);
    } catch (error) {
      warnRetentionFailure(messageOf(error));
      return false;
    }
    if (!applied) {
      warnRetentionFailure("the event was refused");
      return false;
    }
    retentionFailureLogged = false;
    return true;
  };
  /** Drop every thread-keyed runtime binding for a pruned id; the board entry itself is gone. */
  const forgetPrunedThread = (id: string): void => {
    forgetClosedThread(id);
    drafts.delete(id);
    if (id !== PANE_SHAPE_MIRROR_KEY) paneShapes.delete(id);
    seen.delete(id);
    planRevealed.delete(id);
    turnTouched.delete(id);
    turnSeed.delete(id);
    localPlanBindings.delete(id);
    const prefix = `${id}:`;
    for (const key of [...contextNotices.keys()]) if (key.startsWith(prefix)) contextNotices.delete(key);
    for (const [callId, threadId] of [...toolResolvedThreads]) {
      if (threadId === id) toolResolvedThreads.delete(callId);
    }
    for (const slot of toolSlotById.values()) if (slot.threadId === id) slot.threadId = null;
    for (const slot of orphanToolSlots) if (slot.threadId === id) slot.threadId = null;
    for (const call of turnCalls) {
      for (const slot of call.slots) if (slot.threadId === id) slot.threadId = null;
    }
    const boundRuns = runsByThread.get(id);
    if (boundRuns !== undefined) for (const runId of [...boundRuns]) setRunThread(runId, null);
    runsByThread.delete(id);
    for (const [runId, threadId] of [...gateRuns]) {
      if (threadId === id) dropGateRun(runId);
    }
  };
  /**
   * Apply bounded retention to the live board: prune aged/capped explicitly closed threads, then
   * trim over-limit open threads. Main session only, never a side turn; idempotent, no timer.
   */
  const runRetention = async (
    ctx: ExtensionContext,
    knobs: ViboardKnobs,
    mode: RetentionMode = "all",
  ): Promise<RetentionOutcome> => {
    const outcome: RetentionOutcome = { pruned: 0, trimmedThreads: 0, trimmedRows: 0, failed: false };
    if (ctx.agent.kind !== "main" || sideTurnScope.getStore() === true) return outcome;
    const now = Date.now();
    const queuedThreads = new Set<string>();
    for (const item of queued) if (item.threadId !== undefined) queuedThreads.add(item.threadId);
    if (mode !== "messages") {
      const plan = planClosedThreadPrune(board, {
        now,
        retentionSeconds: knobs.closedThreadRetentionSeconds,
        retentionMax: knobs.closedThreadRetentionMax,
        protectedIds: queuedThreads,
      });
      if (plan.event !== undefined) {
        if (appendRetentionEvent(plan.event)) {
          const removed = plan.ids.filter(id => !board.threads.has(id));
          if (removed.length > 0) {
            // Clear the outgoing composer's dirty buffer before its pruned draft is deleted.
            const selected = openView?.selectedThreadId;
            if (selected !== undefined && removed.includes(selected)) openView?.flushDraft();
            for (const id of removed) forgetPrunedThread(id);
            if (lastSelectedId !== undefined && removed.includes(lastSelectedId)) lastSelectedId = undefined;
            syncPlanGate(ctx);
            outcome.pruned = removed.length;
          }
        } else {
          outcome.failed = true;
        }
      }
    }
    if (mode !== "closed") {
      for (const thread of openThreads(board)) {
        if (thread.kind === "irc") continue;
        const event = planThreadTrim(thread, {
          now,
          limit: knobs.threadMessageRetention,
          protected: queuedThreads.has(thread.id),
        });
        if (event === undefined) continue;
        if (!appendRetentionEvent(event)) {
          outcome.failed = true;
          continue;
        }
        const total = thread.messages.length;
        const seenCount = seen.get(thread.id);
        if (seenCount !== undefined) seen.set(thread.id, Math.max(0, Math.min(total, seenCount - event.drop)));
        const revealed = planRevealed.get(thread.id);
        if (revealed !== undefined && revealed >= 0) {
          planRevealed.set(thread.id, Math.max(0, revealed - event.drop));
        }
        outcome.trimmedThreads += 1;
        outcome.trimmedRows += event.drop;
      }
    }
    if (outcome.pruned > 0 || outcome.trimmedThreads > 0) afterBoardChange(ctx);
    return outcome;
  };

  /** `/viboard prune [closed|messages|all]`: run retention now and report counts in-board. */
  const pruneCommand = async (ctx: ExtensionContext, args: string, threadId?: string): Promise<boolean> => {
    const raw = args.trim().toLowerCase();
    let mode: RetentionMode;
    if (raw === "" || raw === "all") mode = "all";
    else if (raw === "closed") mode = "closed";
    else if (raw === "messages") mode = "messages";
    else {
      boardNotice(ctx, "ViBoard: usage: /viboard prune [closed|messages|all].", threadId);
      return true;
    }
    const outcome = await runRetention(ctx, await knobsFor(ctx), mode);
    if (outcome.failed) {
      boardNotice(ctx, "ViBoard: retention could not save every change; the board shows what applied.", threadId);
      return true;
    }
    const prunedWord = outcome.pruned === 1 ? "thread" : "threads";
    const rowWord = outcome.trimmedRows === 1 ? "row" : "rows";
    const trimmedWord = outcome.trimmedThreads === 1 ? "thread" : "threads";
    boardNotice(
      ctx,
      `ViBoard: pruned ${outcome.pruned} closed ${prunedWord}; trimmed ${outcome.trimmedRows} ${rowWord} (${outcome.trimmedThreads} ${trimmedWord}).`,
      threadId,
    );
    return true;
  };

  /** `/plan <brief>`: the board's plan surface; the host's plan-mode toggle refuses in vibe mode. */
  const planCommand = (ctx: ExtensionContext, args: string, threadId: string): boolean => {
    const brief = args.trim();
    if (brief === "") {
      boardNotice(ctx, "ViBoard: give the plan a topic, e.g. /viboard plan auth token refresh.", threadId);
      return true;
    }
    const created = createPlanThread(ctx, brief);
    if (!created.ok) boardNotice(ctx, created.error, threadId);
    else openView?.reveal(created.id, "input");
    return true;
  };

  /**
   * Split `/compact` args the way the host does: a leading mode token, else the whole string is
   * focus. `snapcompact` and `spotlight` refuse focus text.
   */
  const parseCompactionArgs = (args: string): ContextCompactRequest | { error: string } => {
    const trimmed = args.trim();
    if (trimmed === "") return {};
    const space = trimmed.search(/\s/);
    const first = space === -1 ? trimmed : trimmed.slice(0, space);
    const mode = COMPACT_MODES.find(name => name === first.toLowerCase());
    if (mode === undefined) return { focus: trimmed };
    const focus = space === -1 ? "" : trimmed.slice(space + 1).trim();
    if ((mode === "snapcompact" || mode === "spotlight") && focus !== "") {
      return { error: `/compact ${mode} does not take focus instructions.` };
    }
    return { ...(focus === "" ? {} : { focus }), mode };
  };

  /** `/compact [mode] [focus]`: run now when idle, else queue for the turn's end. */
  const compactCommand = (
    ctx: ExtensionContext,
    args: string,
    threadId: string,
  ): Promise<boolean> | boolean => {
    const parsed = parseCompactionArgs(args);
    if ("error" in parsed) {
      boardNotice(ctx, parsed.error, threadId);
      return true;
    }
    if ((parsed.focus ?? "").length > MAX_PIN_TEXT) {
      boardNotice(ctx, `ViBoard: a compaction focus is at most ${MAX_PIN_TEXT} characters; nothing was queued.`, threadId);
      return true;
    }
    return queueOrRunCompaction(ctx, parsed, threadId);
  };

  /** Parse `/shake`'s subcommand with the host's own sentences. */
  const shakeMode = (args: string): ShakeMode | { error: string } => {
    const verb = args.trim().toLowerCase();
    if (verb === "" || verb === "elide") return "elide";
    if (verb === "images" || verb === "thinking") return verb;
    return { error: `Unknown /shake mode "${verb}". Use elide, images, or thinking.` };
  };

  /** `/shake [elide|images|thinking]`: trim the context, then paint the host's summary. */
  const shakeCommand = async (ctx: ExtensionContext, args: string, threadId: string): Promise<boolean> => {
    const mode = shakeMode(args);
    if (typeof mode !== "string") {
      boardNotice(ctx, mode.error, threadId);
      return true;
    }
    let result: ShakeResult;
    try {
      result = await shakeFor(ctx, mode);
    } catch (error) {
      const cancelled = error instanceof Error && error.name === "CompactionCancelledError";
      boardNotice(
        ctx,
        cancelled
          ? "ViBoard: shake cancelled; the conversation changed during the run."
          : `ViBoard: shake failed (${messageOf(error)}).`,
        threadId,
      );
      return true;
    }
    postContextRow(ctx, `context · ${formatShakeSummary(result)}`);
    return true;
  };

  /** `/handoff --local`: a model-free continuation brief saved as an artifact. */
  const handoffLocal = async (ctx: ExtensionContext, threadId: string): Promise<boolean> => {
    let brief: string | undefined;
    try {
      brief = localHandoff(ctx.sessionManager.getBranch(), ctx.cwd);
    } catch (error) {
      boardNotice(ctx, `ViBoard: could not read the branch for a local handoff (${messageOf(error)}).`, threadId);
      return true;
    }
    if (brief === undefined) {
      boardNotice(ctx, "ViBoard: no recorded task to hand off.", threadId);
      return true;
    }
    try {
      const id = await ctx.sessionManager.saveArtifact(brief);
      const file = id === undefined ? null : await ctx.sessionManager.getArtifactPath(id);
      if (file === null || file === "") throw new Error("the session kept no artifact path");
      postContextRow(
        ctx,
        `context · local handoff: ${file}; use /new in the same workspace and attach it. No model was called; the session is unchanged.`,
      );
    } catch (error) {
      boardNotice(
        ctx,
        `ViBoard: could not save the local handoff (${messageOf(error)}); the session is unchanged.`,
        threadId,
      );
    }
    return true;
  };

  /** `/handoff [--local|focus]`: a handoff compaction, or the model-free local brief. */
  const handoffCommand = (
    ctx: ExtensionContext,
    args: string,
    threadId: string,
  ): Promise<boolean> | boolean => {
    const raw = args.trim();
    if (raw === "--local") return handoffLocal(ctx, threadId);
    return compactCommand(ctx, raw === "" ? "handoff" : `handoff ${raw}`, threadId);
  };

  /** `/plan-review`: the board's own review is the undecided plan-decision form. */
  const planReviewCommand = (ctx: ExtensionContext, threadId: string): boolean => {
    const target = orderedOpenThreads(board).find(
      thread =>
        thread.kind === "plan" &&
        thread.planStage === "review" &&
        activeFormMessage(thread)?.choice === "plan",
    );
    if (target === undefined) {
      boardNotice(ctx, "ViBoard: no plan review is waiting; the newest plan has no undecided proposal.", threadId);
      return true;
    }
    openView?.reveal(target.id, "form");
    return true;
  };

  /** Deliver a mode command's inline prompt as an ordinary board reply. */
  const deliverCommandPrompt = async (
    ctx: ExtensionContext,
    threadId: string,
    prompt: string,
  ): Promise<void> => {
    const thread = board.threads.get(threadId);
    if (thread === undefined || thread.status !== "open") {
      boardNotice(ctx, `ViBoard: thread ${threadId} is not open; the prompt was not sent.`, threadId);
      return;
    }
    if (thread.kind === "irc") {
      boardNotice(ctx, "ViBoard: select a board thread to send this prompt; Worker mirrors steer their worker.", threadId);
      return;
    }
    const result = await sendReplyToThread(ctx, threadId, prompt);
    if (!result.ok) boardNotice(ctx, result.error, threadId);
  };

  const GOAL_USAGE = "ViBoard: usage: /goal [<objective>] | show | pause | resume | drop.";

  const runGoalCommand = async (ctx: ExtensionContext, args: string): Promise<boolean> => {
    const modes = ctx.sessionModes;
    if (modes === undefined) return false;
    const raw = args.trim();
    if (raw === "" || /^show\b/i.test(raw)) {
      const goal = modes.getState().goal;
      boardNotice(
        ctx,
        goal.status === "inactive"
          ? "ViBoard: no goal set. Use /goal <objective>."
          : `ViBoard: goal ${goal.status}: ${goal.objective ?? ""}${
              goal.tokenBudget === undefined ? "" : ` (budget ${goal.tokenBudget} tokens)`
            }`,
      );
      return true;
    }
    const parsed = /^(\S+)(?:\s+([\s\S]*))?$/.exec(raw);
    const first = (parsed?.[1] ?? "").toLowerCase();
    const rest = (parsed?.[2] ?? "").trim();
    if (first === "budget") {
      boardNotice(
        ctx,
        "ViBoard: /goal budget runs in the host composer; the board cannot change an active goal's budget.",
      );
      return true;
    }
    if (first === "pause" || first === "resume" || first === "drop") {
      const result = await modes.set({ mode: "goal", action: first });
      boardNotice(
        ctx,
        result.ok ? `ViBoard: goal ${first}${result.changed ? "" : " (no change)"}.` : `ViBoard: ${result.message}`,
      );
      return true;
    }
    const objective = first === "set" ? rest : raw;
    if (objective === "") {
      boardNotice(ctx, `ViBoard: /goal needs an objective. ${GOAL_USAGE}`);
      return true;
    }
    const result = await modes.set({ mode: "goal", action: "enter", objective });
    boardNotice(
      ctx,
      result.ok
        ? result.changed
          ? `ViBoard: goal set: ${objective}`
          : "ViBoard: that goal is already active."
        : `ViBoard: ${result.message}`,
    );
    return true;
  };

  const runVibeCommand = async (
    ctx: ExtensionContext,
    args: string,
    threadId: string,
  ): Promise<boolean> => {
    const modes = ctx.sessionModes;
    if (modes === undefined) return false;
    const prompt = args.trim();
    if (vibeActive(ctx)) {
      const result = await modes.set({ mode: "vibe", action: "exit" });
      boardNotice(
        ctx,
        result.ok
          ? prompt === ""
            ? "ViBoard: vibe off."
            : "ViBoard: vibe off; the prompt was not sent."
          : `ViBoard: ${result.message}`,
      );
      return true;
    }
    const result = await modes.set({ mode: "vibe", action: "enter" });
    if (!result.ok) {
      boardNotice(ctx, `ViBoard: ${result.message}`);
      return true;
    }
    boardNotice(ctx, "ViBoard: vibe on.");
    if (prompt !== "") await deliverCommandPrompt(ctx, threadId, prompt);
    return true;
  };

  const runLoopCommand = async (
    ctx: ExtensionContext,
    args: string,
    threadId: string,
  ): Promise<boolean> => {
    const modes = ctx.sessionModes;
    if (modes === undefined) return false;
    const parsed = parseLoopArgs(args);
    if (typeof parsed === "string") {
      boardNotice(ctx, `ViBoard: ${parsed}`);
      return true;
    }
    const active = modes.getState().loop.status !== "inactive";
    if (parsed.prompt === undefined) {
      if (!active) {
        boardNotice(ctx, "ViBoard: /loop needs its prompt here, e.g. /loop 5 fix the failing tests.");
        return true;
      }
      const result = await modes.set({ mode: "loop", action: "exit" });
      boardNotice(ctx, result.ok ? "ViBoard: loop off." : `ViBoard: ${result.message}`);
      return true;
    }
    const result = await modes.set({
      mode: "loop",
      action: "enter",
      prompt: parsed.prompt,
      ...(parsed.limit === undefined ? {} : { limit: parsed.limit }),
      ...(parsed.condition === undefined ? {} : { condition: parsed.condition }),
    });
    if (!result.ok) {
      boardNotice(ctx, `ViBoard: ${result.message}`);
      return true;
    }
    boardNotice(ctx, active ? "ViBoard: loop prompt replaced." : "ViBoard: loop on.");
    await deliverCommandPrompt(ctx, threadId, parsed.prompt);
    return true;
  };

  const runRenameCommand = async (ctx: ExtensionContext, args: string): Promise<boolean> => {
    const title = args.trim();
    if (title === "") return false;
    const before = pi.getSessionName();
    try {
      await pi.setSessionName(title);
    } catch (error) {
      boardNotice(ctx, `ViBoard: rename failed (${messageOf(error)}).`);
      return true;
    }
    const after = pi.getSessionName();
    if (after === undefined || after === before) {
      boardNotice(ctx, "ViBoard: the session name did not change.");
      return true;
    }
    boardNotice(ctx, `ViBoard: session renamed to "${after}".`);
    return true;
  };

  const runBtwCommand = (ctx: ExtensionContext, args: string, threadId: string): boolean => {
    const question = args.trim();
    if (question === "") return false;
    const runTurn = ctx.runEphemeralTurn;
    if (runTurn === undefined) return false;
    const thread = board.threads.get(threadId);
    if (thread === undefined || thread.status !== "open" || thread.kind === "irc") {
      boardNotice(ctx, "ViBoard: select an open board thread for the side answer.", threadId);
      return true;
    }
    if (thread.kind === "plan" && budgetExhaustedNow(threadId)) {
      boardNotice(ctx, `ViBoard: plan thread ${threadId} is over its budget; side turns pause until the operator raises it.`, threadId);
      return true;
    }
    boardNotice(ctx, "ViBoard: asking the side question…");
    void runTurn({ promptText: question, tools: false, purpose: "btw" })
      .then(result => {
        const text = result.replyText.trim().slice(0, MAX_MESSAGE);
        if (text === "") {
          boardNotice(ctx, "ViBoard: the side question returned no text.", threadId);
          return;
        }
        const event = buildPostEvent(threadId, text, undefined, Date.now(), "BTW");
        try {
          pi.appendEntry(EVENT_TYPE, event);
        } catch (error) {
          pi.logger.warn(`ViBoard: could not record the side answer (${messageOf(error)}).`);
          boardNotice(ctx, "ViBoard: the side answer could not be saved.", threadId);
          return;
        }
        applyEvent(board, event);
        bump();
        refreshWidget(ctx);
        boardNotice(ctx, "ViBoard: side answer added to the thread.", threadId);
      })
      .catch(error => boardNotice(ctx, `ViBoard: the side question failed (${messageOf(error)}).`, threadId));
    return true;
  };

  const budgetCommand = (ctx: ExtensionContext, args: string, threadId: string): boolean => {
    noteOperatorActivity();
    if (irc.has(threadId)) {
      boardNotice(ctx, "ViBoard: Worker mirrors are read-only; their budget cannot be changed.", threadId);
      return true;
    }
    const thread = board.threads.get(threadId);
    if (thread === undefined) {
      boardNotice(ctx, "ViBoard: select an open board thread for /budget.", threadId);
      return true;
    }
    if (thread.status !== "open") {
      boardNotice(ctx, `ViBoard: thread ${threadId} is closed; its budget is read-only.`, threadId);
      return true;
    }
    // Editing on TODO writes the Oversight session-wide event; notices stay on Oversight.
    const target = thread.kind === "todo" ? oversightThreadForBudget() : thread;
    if (target === undefined) {
      boardNotice(ctx, "ViBoard: the Oversight thread is unavailable.", threadId);
      return true;
    }
    const targetId = target.id;
    const raw = args.trim();
    if (raw === "") {
      boardNotice(ctx, budgetDescription(targetId, ctx), targetId);
      return true;
    }
    const parsed = parseBudgetArgs(raw);
    if (!parsed.ok) {
      boardNotice(ctx, parsed.error, targetId);
      return true;
    }
    const applied = applyBudgetCaps(ctx, targetId, parsed.caps);
    if (!applied.ok) {
      boardNotice(ctx, applied.error, targetId);
      return true;
    }
    boardNotice(ctx, budgetDescription(targetId, ctx), targetId);
    return true;
  };

  const VIBOARD_COMMANDS: Readonly<
    Record<string, (ctx: ExtensionContext, args: string, threadId: string) => Promise<boolean> | boolean>
  > = {
    context: (_ctx, args) => {
      if (openView === undefined || args.trim() !== "") return false;
      openView.openContextDetail();
      return true;
    },
    viboard: (ctx, args) => openFromBoard(ctx, args),
    goal: runGoalCommand,
    vibe: runVibeCommand,
    loop: runLoopCommand,
    rename: runRenameCommand,
    btw: runBtwCommand,
    plan: (ctx, args, threadId) => planCommand(ctx, args, threadId),
    todo: (ctx, args) => todoBoardCommand(ctx, args),
    prune: (ctx, args, threadId) => pruneCommand(ctx, args, threadId),
    budget: (ctx, args, threadId) => budgetCommand(ctx, args, threadId),
    compact: (ctx, args, threadId) => compactCommand(ctx, args, threadId),
    shake: (ctx, args, threadId) => shakeCommand(ctx, args, threadId),
    handoff: (ctx, args, threadId) => handoffCommand(ctx, args, threadId),
    "plan-review": (ctx, _args, threadId) => planReviewCommand(ctx, threadId),
  };

  const runViBoardCommand = async (
    ctx: ExtensionContext,
    line: string,
    threadId: string,
  ): Promise<boolean> => {
    const parsed = parseSlashInvocation(line);
    if (parsed === undefined) return false;
    const handler = VIBOARD_COMMANDS[parsed.name];
    if (handler === undefined) return false;
    try {
      return await handler(ctx, parsed.args, threadId);
    } catch (error) {
      boardNotice(ctx, `ViBoard: command failed (${messageOf(error)}).`);
      return true;
    }
  };

  /**
   * Open the board and resolve when it closes. The command handler creates a thread first and
   * passes it in; the class A return path reopens the last selection with no creation.
   */
  const showBoard = async (
    ctx: ExtensionContext,
    initialThreadId: string | undefined,
    initialFocus: PaneFocus,
    openedId?: string,
  ): Promise<void> => {
    const open = openView;
    if (open !== undefined) return;
    disarmHandoff();
    const knobs = await knobsFor(ctx);
    todoCompletedRetentionMs = knobs.todoCompletedRetentionSeconds * 1_000;
    if (ctx.agent.kind === "main") {
      ensureTodoThread(ctx);
      ensureOversightThread(ctx);
      refreshTodoState(ctx, { reconcile: true, ledger: "replace" });
      reconcileTodoCompletions(ctx, Date.now(), todoPhases, todoPhases);
      armTodoRetention(ctx);
      refreshWidget(ctx);
    }
    await runRetention(ctx, knobs);
      const composer = await composerFor(ctx);
      // Capture the host's own provider once per session; the board gets the live instance.
      let autocomplete: BoardViewDeps["autocomplete"];
      try {
        const register = ctx.ui.addAutocompleteProvider;
        if (typeof register !== "function") throw new Error("this host exposes no autocomplete factory");
        if (!hostProviderRegistered) {
          register(current => {
            hostProvider = current;
            return current;
          });
          hostProviderRegistered = true;
        }
        if (!hostProvider) throw new Error("the autocomplete factory returned no provider");
        autocomplete = composerAutocomplete(composer, hostProvider);
      } catch (error) {
        pi.logger.warn(`ViBoard: composer autocomplete unavailable: ${messageOf(error)}`);
      }
      const hostCommands = hostCommandNames();
      statusSettings = await statusSettingsFor(ctx);
      shimmerMode = await (options.shimmer ?? shimmerModeFor)(ctx);
      // Snapshot for this board session: `statusLine.sessionAccent` (like every strip setting)
      // applies on the next board open; the host emits no settings-change event.
      void refreshGit(ctx);
      // The board paints through the host's node cache: a repaint is a read of this signal.
      const revision = signal(0);
      const requestRender = (): void => revision.set(revision.peek() + 1);
      let themeEpoch = 0;
      let offTheme: (() => void) | undefined;
      // The board's node takes pointer reports; the terminal only sends them while capture is on.
      const releaseMouse = borrowMouseCaptureFor(ctx.cwd);
      try {
        await ctx.ui.custom<BoardViewResult | undefined>(
          (ui, _initialTheme, _keybindings, done) => {
            let view!: BoardView;
            const closeBoard = (outcome: BoardViewResult): void => {
              lastSelectedId = view.selectedThreadId;
              lastFocus = view.focus;
              done(outcome);
            };
            const deps: BoardViewDeps = {
              host: {
                get terminal() {
                  return ui.size();
                },
                requestRender: () => {
                  requestRender();
                  ui.requestRender();
                },
              },
              // The active theme is a live signal: a switch repaints with the new tokens.
              get theme() {
                return currentTheme();
              },
              themeEpoch: () => themeEpoch,
              revision: () => revision(),
              shimmer: () => shimmerMode,
              board: () => board,
              seenCounts: () => seen,
              markSeen: (id, count) => {
                seen.set(id, count);
              },
              planRevealed: () => planRevealed,
              markPlanRevealed: (id, index) => {
                planRevealed.set(id, index);
              },
              threadCost: id => cardCost(id, ctx),
              budgetEpoch: () => cardEpoch,
              budget: id => {
                if (irc.has(id)) {
                  const spend = threadSpend(id, ctx);
                  return {
                    caps: { tokens: null, cost: null, seconds: null },
                    spend,
                    wallclockMs: 0,
                    state: budgetState(null, spend, 0),
                  };
                }
                return boardBudgetViewFor(id, ctx);
              },
              setBudget: (id, caps) => boardSetBudget(ctx, id, caps),
              todoPhases: () => todoPhases,
              todoLedger: () => todoLedgerView(),
              commitTodo: (phases, actor, commitOptions) => commitTodoFromBoard(ctx, phases, actor, commitOptions),
              todoTaskBudget: tag => todoTaskBudgetViewFor(tag),
              setTodoTaskBudget: (tag, caps) => setTodoTaskBudget(ctx, tag, caps),
              onActivity: () => noteOperatorActivity(),
              requestUpdate,
              toggleDeadlines,
              compact: async () => {
                const run = await startBoardCompaction(ctx);
                if (run === undefined) return;
                try {
                  await compactFor(ctx);
                  finishCompaction(ctx, run, "done");
                } catch (error) {
                  finishCompaction(ctx, run, "failed", messageOf(error));
                  ctx.ui.notify(`ViBoard: compaction failed (${messageOf(error)}).`, "warning");
                }
              },
              compactRun: () => compactRunNow(),
              updateCountdown,
              countdownMap: countdownMapFor,
              threadActivity: id => {
                if (!irc.has(id)) return undefined;
                const runId = irc.runId(id);
                return runId === undefined ? undefined : runActivity(runId);
              },
              factsForThread: id => mirrorFacts(id, ctx),
              ircThreads: () => irc.threads(),
              ircStream: id => irc.stream(id),
              readContextDetail: threadId => {
                try {
                  if (irc.has(threadId)) return Promise.resolve(undefined);
                  const thread = board.threads.get(threadId);
                  if (thread?.kind === "irc") return Promise.resolve(undefined);
                  const read = options.contextDetail ?? (() => readContextDetailSnapshot(MAIN_AGENT_ID));
                  return Promise.resolve(read()).catch(() => undefined);
                } catch {
                  return Promise.resolve(undefined);
                }
              },
              cancelPendingCompaction: threadId => cancelPendingCompactionFor(ctx, threadId),
              onThreadSelect: () => {
                refreshMeterExtras(ctx);
                armShimmer(ctx);
              },
              threadSort: knobs.threadSort,
              drafts: () => drafts,
              paneShapes: () => paneShapes,
              stream: () => feed.cachedSnapshot(),
              saveDraft: persistDraft,
              savePaneShape: persistPaneShape,
              copyText: async (text: string) => {
                try {
                  return await (options.copyClipboard ?? copyTextToClipboard)(text);
                } catch (error) {
                  return { ok: false as const, error: messageOf(error) };
                }
              },
              autocomplete,
              viBoardCommand: (text, threadId) => runViBoardCommand(ctx, text, threadId),
              inlineCommand: text => runHostInline(text),
              hostCommands,
              handOffComposer: text => {
                if (!startHandoff(ctx, text)) return false;
                closeBoard({ kind: "close" });
                return true;
              },
              sendReply: (id, text, deferred) => sendReplyToThread(ctx, id, text, deferred),
              sendIrcSteer: (id, text) => sendIrcSteer(ctx, id, text),
              sendForm: (id, data) => sendFormToThread(ctx, id, data),
              openQuestion: info => openQuestionThread(ctx, info),
              queueCounts: () => queueCounts(queued),
              queuedReplies: id => queued.filter(item => item.threadId === id).length,
              queuedRepliesByThread: () => {
                const counts = new Map<string, number>();
                for (const item of queued) {
                  if (item.threadId === undefined) continue;
                  counts.set(item.threadId, (counts.get(item.threadId) ?? 0) + 1);
                }
                return counts;
              },
              pendingReplies,
              recallQueued: id => recallQueued(ctx, id),
              shipQueued: id => shipQueued(ctx, id),
              queueHint,
              onComposerChange: () => armShimmer(ctx),
              createThread: title => createThread(ctx, title),
              createPlanThread: title => createPlanThread(ctx, title),
              cwd: ctx.cwd,
              composer,
              layout: knobs,
              statusSettings,
              style: styleSettings,
              status: () => statusFacts(ctx),
              done: closeBoard,
              initialThreadId,
              initialFocus,
              onConversationSizeChange: size => {
                const valid = usableSize(size);
                if (valid) lastConversationSize = valid;
              },
            };
            options.boardDeps?.(deps);
            view = new BoardView(deps);
            // The host never sets this field; without it the editor paints no caret and gets no focus.
            view.focused = true;
            openView = view;
            options.boardView?.(view);
            offTheme = onThemeChange(() => {
              themeEpoch += 1;
              requestRender();
              ui.requestRender();
            });
            refreshMeterExtras(ctx);
            armShimmer(ctx);
            armMeterTimer(ctx);
            // A card's countdown needs a frame each second; the clock is board-gated for deadlines.
            armClock(ctx);
            armPendingTimer(ctx);
            return view.node;
          },
          { overlay: true, fullscreen: true },
        );
      } catch (error) {
        pi.logger.warn(`ViBoard: board failed to open: ${messageOf(error)}`);
        if (openedId !== undefined) {
          const closed = buildCloseEvent(openedId, Date.now());
          try {
            pi.appendEntry(EVENT_TYPE, closed);
            if (applyEvent(board, closed)) forgetClosedThread(openedId);
            void reloadDeadlines(ctx);
          } catch (closeError) {
            pi.logger.warn(`ViBoard: could not close thread ${openedId} after the board failed to open: ${messageOf(closeError)}`);
          }
          refreshWidget(ctx);
        }
        const suffix = openedId === undefined ? "." : `; closed thread ${openedId}.`;
        ctx.ui.notify(`ViBoard: the board could not open (${messageOf(error)})${suffix}`, "warning");
      } finally {
        releaseMouse();
        offTheme?.();
        if (openView) openView.focused = false;
        openView?.dispose();
        openView = undefined;
        // A deadline no longer needs frames; the mirror sweep (if any) keeps its own cadence.
        armClock();
        clearMeterTimer();
        shimmerMode = undefined;
        clearShimmerTimer();
        shimmerCtx = undefined;
        clearPendingTimer();
        pendingCtx = undefined;
      }
  };

  pi.registerCommand("viboard", {
    description: "Open ViBoard, or start a thread for a topic",
    handler: async (args, ctx) => {
      if (ctx.agent.kind !== "main") {
        ctx.ui.notify("ViBoard: the board belongs to the top-level session.", "warning");
        return;
      }
      const raw = args.trim();
      const pruneRequest = /^prune(?:\s+([\s\S]*))?$/i.exec(raw);
      if (pruneRequest) {
        await pruneCommand(ctx, pruneRequest[1] ?? "");
        return;
      }
      if (!ctx.hasUI || ctx.mode !== "tui") {
        ctx.ui.notify("ViBoard: the thread view needs the interactive TUI.", "warning");
        return;
      }
      if (!vibeActive(ctx)) {
        const modes = ctx.sessionModes;
        if (!modes) {
          ctx.ui.notify("ViBoard: this host cannot enter vibe mode.", "warning");
          return;
        }
        try {
          const outcome = await modes.set({ mode: "vibe", action: "enter" });
          if (!outcome.ok) {
            ctx.ui.notify(`ViBoard: ${outcome.message}`, "warning");
            return;
          }
        } catch (error) {
          ctx.ui.notify(`ViBoard: could not enter vibe mode (${messageOf(error)}).`, "warning");
          return;
        }
      }

      if (/^todo$/i.test(raw)) {
        const todoId = ensureTodoThread(ctx);
        if (todoId === undefined) {
          ctx.ui.notify("ViBoard: the TODO thread is unavailable.", "warning");
          return;
        }
        refreshTodoState(ctx, { reconcile: true, ledger: "replace" });
        await showBoard(ctx, todoId, "conversation");
        return;
      }

      if (/^plan$/i.test(raw)) {
        ctx.ui.notify("ViBoard: give the plan a topic, e.g. /viboard plan auth token refresh.", "warning");
        return;
      }
      const planRequest = /^plan\s+([\s\S]+)$/i.exec(raw);
      if (planRequest) {
        const created = createPlanThread(ctx, planRequest[1]!.trim());
        if (!created.ok) {
          ctx.ui.notify(created.error, "warning");
          return;
        }
        await showBoard(ctx, created.id, "input", created.id);
        return;
      }
      const topic = raw;
      // The no-topic fallback is the permanent Oversight thread.
      const kind: ThreadKind = topic === "" ? "oversight" : "topic";
      // No topic with threads on the board: reopen where the operator left off instead of starting another thread.
      let initialThreadId: string | undefined = topic === "" ? lastSelectedId : undefined;
      let initialFocus: PaneFocus = topic === "" ? lastFocus : "input";
      let openedId: string | undefined;
      if (topic !== "" || orderedOpenThreads(board).filter(thread => thread.kind !== "todo").length === 0) {
        const created = createThread(ctx, topic === "" ? "General" : topic, kind);
        if (!created.ok) {
          ctx.ui.notify(created.error, "warning");
          return;
        }
        initialThreadId = created.id;
        openedId = created.id;
        initialFocus = "input";
      }
      await showBoard(ctx, initialThreadId, initialFocus, openedId);
    },
  });

  /**
   * Name the session from its own history; a host without side turns keeps the current name.
   * Returns whether a rename landed: no assistant text, a failed side turn, or a title this session
   * already carried leaves the interval clock alone, so the next turn retries with newer content.
   */
  const renameSession = async (ctx: ExtensionContext): Promise<boolean> => {
    const sideTurn = ctx.runEphemeralTurn;
    if (!sideTurn) return false;
    try {
      // After one echo the ask widens (twice the messages) and names the used titles to avoid, so a
      // model stuck on the same phrasing gets newer work to look at instead of freezing the name.
      // The current name is filtered out of the avoid list: it is rejected as an echo anyway, and
      // showing a model its own live title is what made it copy that title back.
      const currentTitle = pi.getSessionName();
      const avoid = usedTitles
        .filter(title => currentTitle === undefined || titleKey(title) !== titleKey(currentTitle))
        .slice(-RENAME_AVOID_LIMIT);
      const promptText = sessionTitlePrompt(
        recentSessionWindow(ctx.sessionManager.getBranch(), renameRejections > 0),
        avoid,
      );
      const { replyText } = await runSideTurn(() => sideTurn({ promptText }));
      const title = sessionTitleFrom(replyText);
      if (title === undefined) return false;
      renameFailureLogged = false;
      if (CARD_TITLE_LABEL.test(title)) {
        // `KEY: …` / `COMMIT: …` is the host's status-card shape, not a session name.
        renameRejections += 1;
        pi.logger.debug(
          `ViBoard: session title "${title}" is a card-format label, not a name; not written (${renameRejections} in a row).`,
        );
        return false;
      }
      if (
        (currentTitle !== undefined && titleKey(title) === titleKey(currentTitle)) ||
        usedTitles.some(existing => titleKey(existing) === titleKey(title))
      ) {
        // An echo of a name this session already carried (the model reproduces an older title it read
        // in the context), so nothing is written and the next turn's newer content gets the ask.
        renameRejections += 1;
        pi.logger.debug(
          `ViBoard: session title "${title}" repeats an earlier name; not written (${renameRejections} in a row).`,
        );
        return false;
      }
      await pi.setSessionName(title);
      // ViBoard's write is recorded with source `user`, which permanently mutes the host's own
      // auto-titler for this session. That is intended while the plugin is active, and it is why the
      // interval restarts from our own read-back rather than assuming the write took.
      const landed = pi.getSessionName();
      if (landed === undefined || titleKey(landed) !== titleKey(title)) return false;
      renameRejections = 0;
      rememberTitle(landed);
      // The write lands after the boundary already repainted, so the strip still shows the old name.
      bump();
      return true;
    } catch (error) {
      if (!renameFailureLogged) {
        renameFailureLogged = true;
        pi.logger.warn(`ViBoard: could not rename the session: ${messageOf(error)}`);
      }
      return false;
    }
  };
  /**
   * Rename at the first turn boundary after the interval elapsed. Checked at turn end rather than
   * scheduled: a timer would rewrite the same name while nothing happened, and a turn is when a
   * fresh title can actually differ. Every turn boundary rather than only the loop's end, because a
   * session that keeps working (continuations, queued prompts, long tool loops) can run for hours
   * without ever reaching `agent_end`, and its name would never refresh. The interval restarts only
   * from a rename that landed, so a side turn that yields no title retries at the next turn instead
   * of spending the interval.
   */
  const renameWhenDue = async (ctx: ExtensionContext, meaningful: boolean): Promise<void> => {
    // Claimed before the first await: one turn ends with both `turn_end` and `agent_end`, and two
    // slow settings reads would otherwise each start a side turn.
    if (ctx.agent.kind !== "main" || renameInFlight) return;
    renameInFlight = true;
    try {
      const { sessionRenameSeconds } = await knobsFor(ctx);
      if (!meaningful || sessionRenameSeconds <= 0 || Date.now() - lastRenamedAt < sessionRenameSeconds * 1_000) return;
      if (await renameSession(ctx)) lastRenamedAt = Date.now();
    } finally {
      renameInFlight = false;
    }
  };

  const reload = async (ctx: ExtensionContext): Promise<void> => {
    if (ctx.agent.kind !== "main") return;
    resetTodoRetention();
    telegraphicGuard.reset();
    pendingTelegraphicNote = undefined;
    telegraphicJudgeFailureLogged = false;
    planGateIsMain = true;
    planGateRootId = ctx.agent.id;
    planGateCwd = ctx.cwd;
    planGateLocalRoot = localRootFor(ctx);
    const now = Date.now();
    budgetCtx = ctx;
    if (budgetRootId !== undefined) budgetSnapshotMap().delete(budgetRootId);
    budgetRootId = undefined;
    budgetSignature = "";
    if (budgetTimer !== undefined) {
      budgetTimer.ctx.clearTimer(budgetTimer.timer);
      budgetTimer = undefined;
    }
    budgetNoticed.clear();
    resetTurnLedger();
    turnSeed.clear();
    activeToolCalls = 0;
    sessionActiveSince = now;
    budgetPaused = false;
    focusAway = false;
    lastActivityAt = now;
    lastInteractionAt = now;
    lastBudgetFlushAt = now;
    // Reload is a task-time checkpoint: flush the outgoing branch's active task anchors.
    if (todoThreadId() !== undefined && todoTaskAnchors.size > 0) flushTodoTaskAnchors(now, todoPhases, false);
    const branch = ctx.sessionManager.getBranch();
    // A live board's unsaved pane shape belongs to the outgoing branch: flush it before the rebuild.
    openView?.flushPaneShape();
    board = rebuildBoard(branch);
    // The permanent TODO thread reseeds when an older build/session lacked it; the cache comes
    // from the branch on reload, with active task anchors starting at the reload clock.
    ensureTodoThread(ctx);
    ensureOversightThread(ctx);
    todoPhases = scanTodoPhases(branch);
    todoLedgerEntries = buildTodoLedger(branch);
    todoLedgerScan = { length: branch.length, last: branch[branch.length - 1] };
    todoLedgerVersion += 1;
    todoLedgerWarned = false;
    todoTaskAnchors.clear();
    todoTaskSpend.clear();
    for (const tag of inProgressTags(todoPhases)) todoTaskAnchors.set(tag, now);
    todoUndoState = undefined;
    todoBatchWork = false;
    todoBatchAccounted = false;
    for (const runId of runTaskTag.keys()) todoTaskBindingMap().delete(runId);
    runTaskTag.clear();
    for (const thread of board.threads.values()) {
      const budget = thread.budget;
      if (budget === undefined) continue;
      if (thread.status === "open" && !budgetAtCap(budget, now)) budget.anchorAt = now;
      else delete budget.anchorAt;
    }
    drafts = rebuildDrafts(branch);
    // A pruned thread is gone from the board; its draft must not outlive it on this branch.
    for (const id of [...drafts.keys()]) if (!board.threads.has(id)) drafts.delete(id);
    paneShapes = rebuildPaneShapes(branch);
    // Pruned/missing threads drop their shapes; the shared Worker mirror shape stays.
    for (const key of [...paneShapes.keys()]) {
      if (key === PANE_SHAPE_MIRROR_KEY) continue;
      if (!board.threads.has(key)) paneShapes.delete(key);
    }
    openView?.reloadPaneShapes();
    if (lastSelectedId !== undefined && !board.threads.has(lastSelectedId)) lastSelectedId = undefined;
    // Marks and the warning record live with the session transcript: a reload or resume keeps them.
    contextMarks = rebuildMarks(branch);
    discipline = rebuildDiscipline(branch);
    const reloadKnobs = await knobsFor(ctx);
    contextKnob = reloadKnobs.contextTool;
    todoCompletedRetentionMs = reloadKnobs.todoCompletedRetentionSeconds * 1_000;
    reconcileTodoCompletions(ctx, now, [], todoPhases);
    armTodoRetention(ctx);
    ledger = contextLedger(0);
    ledgerTurn = undefined;
    pendingContextWarning = undefined;
    pendingContextCompact = undefined;
    turnReminders = [];
    turnDeadlines = [];
    lastReportedSize = undefined;
    contextSkillHidden = undefined;
    contextNotices.clear();
    // Read and plan-reveal state belongs to the old branch's threads; the new branch baselines fresh.
    seen.clear();
    planRevealed.clear();
    feed.clear();
    toolBlocks.clear();
    // Worker sessions never survive a resume, so their mirrors go with the old session.
    irc.clear();
    // A branch switch renumbers threads and voids the old branch's sums, so a run still live on the
    // host keeps no thread here: it counts only toward Oversight, never into an unrelated card.
    for (const runId of runThread.keys()) setRunThread(runId, null);
    runsByThread.clear();
    foldedSpend.clear();
    spawnBriefs.clear();
    spawnNames.clear();
    generatedRuns.clear();
    namedRuns.clear();
    autoNames.clear();
    workerLabelsRequested.clear();
    for (const unsubscribe of gateSubscriptions.values()) unsubscribe();
    gateSubscriptions.clear();
    gateRuns.clear();
    gateParents.clear();
    gateFlagged.clear();
    sendTargets.clear();
    localPlanBindings.clear();
    localPlanSlugs.clear();
    planGateSignature = "";
    planGateQueried = false;
    if (ircTimer !== undefined && ircCtx !== undefined) ircCtx.clearTimer(ircTimer);
    ircTimer = undefined;
    dropDeadlineTimer();
    deadlineState.clear();
    compactRun = undefined;
    clearCompactHold();
    // Compact mode is latched per session: the next session derives its own decision.
    compactPromptLatched = undefined;
    subagentCompact = undefined;
    // Held input belongs to the old session: it is never replayed into a branch.
    clearPendingTimer();
    resetWorkerRuntime();
    queued.length = 0;
    resetQueueRetry();
    waitInFlight = false;
    advisorFollowUpArmed = false;
    pendingHostFollowUps.length = 0;
    turnTally.reset();
    turnStartedAt = undefined;
    turnOutputTokens = undefined;
    turnCount = 0;
    lastRenamedAt = Date.now();
    // Whatever name the session carries now counts as already used, so the first tick cannot
    // "refresh" the name back to itself.
    const loadedTitle = ctx.sessionManager.getSessionName();
    if (loadedTitle !== undefined && loadedTitle !== "") rememberTitle(loadedTitle);
    renameRejections = 0;
    renameFailureLogged = false;
    pendingAckThreadId = undefined;
    pendingPlanAck = undefined;
    endedTurn = undefined;
    turnUsedBoard = false;
    turnPostedOversight = false;
    mirroredProse.clear();
    mirroredErrors.clear();
    activeMs = 0;
    activeSince = undefined;
    gitFacts = null;
    planAgents = [];
    terminalInputUnsub?.();
    terminalInputUnsub = undefined;
    try {
      // shortcut: terminal focus only, not desktop idle; raw focus reports when the host enables focus reporting
      if (typeof ctx.ui.onTerminalInput === "function") {
        terminalInputUnsub = ctx.ui.onTerminalInput(data => {
          if (typeof data !== "string") return undefined;
          if (data.includes("\x1b[O")) {
            focusAway = true;
            if (budgetCtx !== undefined && shouldPauseBudgets(budgetCtx, Date.now())) pauseBudgets(budgetCtx);
          } else if (data.includes("\x1b[I")) {
            focusAway = false;
            noteOperatorActivity();
            refreshTodoState(ctx, { reconcile: true, ledger: "merge" });
          }
          return undefined;
        });
      }
    } catch (error) {
      pi.logger.warn(`ViBoard: could not listen for terminal focus: ${messageOf(error)}`);
    }
    styleSettings = await styleFor(ctx);
    await refreshAgents(ctx);
    // Re-create the worker runtime after resetWorkerRuntime() so persisted workers and pending
    // result delivery are visible to syncTool and the final armPendingTimer without a worker call.
    if (workerCapability(ctx)) workerRuntimeFor(ctx);
    refreshWidget(ctx);
    await syncTool(ctx);
    void refreshGit(ctx);
    await reloadDeadlines(ctx);
    refreshMeterExtras(ctx);
    armShimmer(ctx);
    publishPlanGate(ctx, true);
    evaluateBudgets(ctx, false);
    armBudgetTimer(ctx);
    publishBudgetSnapshot(ctx, true);
    // The queue emptied above; no queued age needs frames on the new branch.
    armClock(ctx);
    await runRetention(ctx, reloadKnobs);
    armPendingTimer(ctx);
  };

  const builtinHostFor = (agentId: string): BuiltinHostSession | undefined => {
    try {
      return options.builtinHost !== undefined ? options.builtinHost(agentId) : localBuiltinHost(agentId);
    } catch {
      return undefined;
    }
  };
  let builtinProxyFallbackWarned = false;
  const warnBuiltinProxyFallback = (detail: string): void => {
    if (builtinProxyFallbackWarned) return;
    builtinProxyFallbackWarned = true;
    pi.logger.warn(
      `ViBoard: built-in argument proxies unavailable (${detail}); ViBoard aliases still apply and built-in aliases fall back to host validation.`,
    );
  };

  const installedBuiltinProxies = new Map<string, Record<string, true>>();
  const installBuiltinProxiesForSession = async (ctx: ExtensionContext): Promise<void> => {
    const host = builtinHostFor(ctx.agent.id);
    const installed = installedBuiltinProxies.get(ctx.agent.id) ?? {};
    const next = await installBuiltinProxies({
      api: {
        registerTool: tool => pi.registerTool(tool as unknown as Parameters<ExtensionAPI["registerTool"]>[0]),
        getActiveTools: () => pi.getActiveTools(),
        setActiveTools: names => pi.setActiveTools(names),
      },
      host,
      installed,
      warnFallback: warnBuiltinProxyFallback,
      onError: message => pi.logger.warn(message),
    });
    installedBuiltinProxies.set(ctx.agent.id, next);
  };

  const fallbackNormalizeBuiltin = (toolName: string, input: Record<string, unknown>): Record<string, unknown> => {
    if (toolName === "bash") {
      const aliased = aliasArgs(input, { timeout: ["timeoutSeconds", "timeout_seconds", "timeout_sec"] });
      return coerceNumericStrings(aliased, ["timeout"]);
    }
    if (toolName === "read") return aliasArgs(input, { offset: ["line"], limit: ["max_lines"] });
    return { ...input };
  };

  const liveBuiltinShape = (
    toolName: string,
    ctx: ExtensionContext,
  ): { keys: readonly string[]; editMode?: string } | undefined => {
    if (!(BUILTIN_PROXY_TOOL_NAMES as readonly string[]).includes(toolName)) return undefined;
    const host = builtinHostFor(ctx.agent.id);
    if (host === undefined || typeof host.getToolByName !== "function") return undefined;
    let native: unknown;
    try {
      native = host.getToolByName(toolName);
    } catch {
      return undefined;
    }
    if (native === undefined) return undefined;
    const keys = declaredToolKeys(native);
    if (keys === undefined) return undefined;
    return { keys, editMode: editModeLabel(native, keys) };
  };

  interface HookArgsView {
    gate?: Record<string, unknown>;
    exec?: Record<string, unknown>;
    block?: { block: true; reason: string };
  }

  const normalizeToolCallInput = (toolName: string, input: unknown, ctx: ExtensionContext): HookArgsView => {
    if (Object.hasOwn(VIBOARD_ARG_SPECS, toolName)) {
      const result = normalizeViboardArgs(toolName, input);
      if (!result.ok) {
        return {
          ...(result.args === undefined ? {} : { gate: result.args }),
          block: { block: true, reason: result.reason },
        };
      }
      return { gate: result.args, exec: result.args };
    }
    if (!(BUILTIN_PROXY_TOOL_NAMES as readonly string[]).includes(toolName)) return {};
    const shape = liveBuiltinShape(toolName, ctx);
    if (shape !== undefined) {
      const result = normalizeBuiltinArgs(toolName, input, shape.keys, { editMode: shape.editMode });
      if (!result.ok) {
        return {
          ...(result.args === undefined ? {} : { gate: result.args }),
          block: { block: true, reason: result.reason },
        };
      }
      return { gate: result.args, exec: stripDerivedEditKeys(toolName, result.args, shape.keys) };
    }
    if (!isArgsRecord(input)) return {};
    const aliased = fallbackNormalizeBuiltin(toolName, input);
    return { gate: aliased, exec: aliased };
  };

  const sameHookArgs = (input: unknown, output: Record<string, unknown>): boolean => {
    if (!isArgsRecord(input)) return false;
    const inputKeys = Object.keys(input);
    const outputKeys = Object.keys(output);
    if (inputKeys.length !== outputKeys.length) return false;
    for (const key of inputKeys) {
      if (!Object.hasOwn(output, key)) return false;
      if (!Object.is(input[key], output[key])) return false;
    }
    return true;
  };

  const revisedHookInput = (view: HookArgsView, input: unknown): { input: Record<string, unknown> } | undefined =>
    view.exec !== undefined && !sameHookArgs(input, view.exec) ? { input: view.exec } : undefined;

  pi.on("tool_call", async (event, ctx) => {
    try {
      if (ctx.agent.kind === "main") {
        const refusal = exhaustedPlanRefusal(event.toolName, event.input);
        if (refusal !== undefined) return { block: true, reason: refusal };
        const view = normalizeToolCallInput(event.toolName, event.input, ctx);
        if (view.block !== undefined) return view.block;
        return revisedHookInput(view, event.input);
      }
      if (ctx.agent.kind !== "sub") return undefined;
      const view = normalizeToolCallInput(event.toolName, event.input, ctx);
      if (event.toolName === "read") {
        if (view.block !== undefined) return view.block;
        bindPlanFromRead(ctx, view.gate ?? event.input);
        return revisedHookInput(view, event.input);
      }
      const kind = planGateToolKind(event.toolName);
      if (kind === undefined) {
        if (view.block !== undefined) return view.block;
        return revisedHookInput(view, event.input);
      }
      const binding = boundPlan(ctx);
      if (binding === undefined && kind === "write" && ctx.agent.name === "plan-drafter") {
        const writes = planGateWrites(event.toolName, view.gate ?? event.input);
        const allowed =
          writes !== undefined && (writesInsideLocal(ctx, writes) || planGateMessageWrite(event.toolName, writes));
        if (!allowed) return { block: true, reason: PLAN_DRAFTER_LOCAL_ONLY };
      }
      if (binding !== undefined) {
        const { planGateShellTools: shellTools } = await knobsFor(ctx);
        const allowed =
          kind === "command"
            ? !shellTools
            : (() => {
                const writes = planGateWrites(event.toolName, view.gate ?? event.input);
                return (
                  writes !== undefined &&
                  (writesInsideLocal(ctx, writes) || planGateMessageWrite(event.toolName, writes))
                );
              })();
        if (!allowed) {
          try {
            pi.events.emit(PLAN_GATE_BLOCK, {
              runId: ctx.agent.id,
              threadId: binding.id,
              ...(ctx.agent.parentId === undefined ? {} : { parentRunId: ctx.agent.parentId }),
            });
          } catch {
            // The refusal below still stands; main's watcher can record the same write.
          }
          return { block: true, reason: planGateRefusal(binding, { shellTools }) };
        }
      }
      if (view.block !== undefined) return view.block;
      return revisedHookInput(view, event.input);
    } catch (error) {
      pi.logger.warn(`ViBoard: plan workspace gate failed open: ${messageOf(error)}`);
      return undefined;
    }
  });

  pi.on("tool_result", event => {
    try {
      const content = rewriteToolResult(event);
      return content === undefined ? undefined : { content };
    } catch (error) {
      pi.logger.warn(`ViBoard: could not rewrite a tool result: ${messageOf(error)}`);
      return undefined;
    }
  });

  pi.on("tool_execution_start", (event, ctx) => {
    if (ctx.agent.kind === "main") {
      activeToolCalls += 1;
      noteActivity();
      noteToolStart(event.toolCallId, event.toolName, event.args);
    }
    // A wait is a yield point: the director is blocked, so held operator input goes in now.
    if (ctx.agent.kind === "main" && QUEUE_YIELD_TOOLS[event.toolName] === true) {
      waitInFlight = true;
      scheduleWaitFlush(ctx);
    }
    // The brief is the only place a run says which board thread it serves, and it exists only
    // here and in the child's own first message; park the pairing until its result names the run.
    const briefs = ctx.agent.kind === "main" ? spawnBriefList(event.toolName, event.args) : [];
    if (briefs.length > 0) {
      spawnBriefs.set(event.toolCallId, briefs);
      spawnNames.set(event.toolCallId, spawnNameList(event.toolName, event.args));
    }
    if (ctx.agent.kind === "main" && (event.toolName === "vibe_send" || event.toolName === "viboard_send")) {
      const target = textField(event.args, "session") ?? textField(event.args, "worker");
      const message = textField(event.args, "message");
      if (target !== undefined) {
        sendTargets.set(event.toolCallId, target);
        bindPlanFromSession(target);
      }
      const plan = message === undefined ? undefined : matchPlanAdjacency(message, planGatePlans());
      if (target !== undefined && plan !== undefined) bindPlanRun(target, plan.id);
    }
    // Same string the host's own working row shows; the registry's activity field is subagent-only.
    const intent = activityFromIntent(event.intent);
    if (intent !== undefined) workingIntent = intent;
    if (VIBOARD_TOOLS.includes(event.toolName)) return;
    const id = feed.tool(event.toolName, toolDetail(event.args));
    if (id === undefined) return;
    toolBlocks.set(event.toolCallId, id);
    bump();
  });

  pi.on("tool_execution_end", (event, ctx) => {
    refreshMeterExtras(ctx);
    if (ctx.agent.kind === "main") {
      activeToolCalls = Math.max(0, activeToolCalls - 1);
      noteActivity();
      noteToolEnd(event.toolCallId, event.toolName, event.result);
      if (TODO_WORK_TOOLS[event.toolName] === true) todoBatchWork = true;
      if (event.toolName === "todo") {
        todoBatchAccounted = true;
        refreshTodoState(ctx, { reconcile: true, ledger: "merge" });
        if (!event.isError) applyTodoToolResult(ctx, event.result);
      }
    }
    if (ctx.agent.kind === "main" && QUEUE_YIELD_TOOLS[event.toolName] === true) waitInFlight = false;
    const briefs = spawnBriefs.get(event.toolCallId);
    if (briefs !== undefined) {
      spawnBriefs.delete(event.toolCallId);
      const names = spawnNames.get(event.toolCallId);
      spawnNames.delete(event.toolCallId);
      if (ctx.agent.kind === "main") {
        const runIds = spawnRunIds(event.result);
        const source: CostSource = event.toolName === "task" ? "task" : "spawn";
        briefs.forEach((brief, index) => {
          const runId = runIds[index];
          if (runId === undefined) return;
          const pairedName = names?.[index];
          if (typeof pairedName === "string" && pairedName.trim() !== "") {
            namedRuns.add(runId);
            if (irc.setSessionName(runId, runId)) bump();
          } else {
            generatedRuns.add(runId);
            applyAutoName(runId, workerNameFromBrief(brief), "derived");
            void labelWorkerCard(ctx, runId, brief);
          }
          setRunThread(runId, briefThread(brief));
          runSource.set(runId, source);
          const taskTag = briefTaskTag(brief);
          if (taskTag !== undefined) {
            runTaskTag.set(runId, taskTag);
            todoTaskBindingMap().set(runId, taskTag);
          } else {
            runTaskTag.delete(runId);
            todoTaskBindingMap().delete(runId);
          }
          // A task spawn settles before its own tool result lands, so its attribution only exists
          // now; folding here covers it, and covers the partial spend of a run still in flight.
          foldRun(runId);
          const plan = matchPlanAdjacency(brief, planGatePlans());
          if (plan !== undefined) bindPlanRun(runId, plan.id);
        });
        evaluateBudgets(ctx);
        armBudgetTimer(ctx);
      }
    }
    const sendTarget = sendTargets.get(event.toolCallId);
    if (sendTarget !== undefined) {
      sendTargets.delete(event.toolCallId);
      if (ctx.agent.kind === "main") bindPlanFromSession(sendTarget);
    }
    // A successful board call anywhere in the turn is the turn asking through the board.
    const boardTool = VIBOARD_TOOLS.includes(event.toolName);
    if (boardTool && !event.isError && ctx.agent.kind === "main") {
      turnUsedBoard = true;
      syncPlanGate(ctx);
    }
    if (boardTool) return;
    const id = toolBlocks.get(event.toolCallId);
    if (id === undefined) return;
    toolBlocks.delete(event.toolCallId);
    if (feed.toolResult(id, toolSummary(event.result, event.isError), event.isError)) bump();
  });

  pi.on("turn_start", (_event, ctx) => {
    if (ctx.agent.kind !== "main" || !turnEndFlushWait) return;
    turnEndFlushWait = false;
    if (pendingHostFollowUps.length === 0 && !workerDeliveryPending()) clearQueueRetry();
  });

  pi.on("agent_start", (_event, ctx) => {
    workingIntent = undefined;
    const now = Date.now();
    turnStartedAt = now;
    ledger = contextLedger(now);
    ledgerTurn = now;
    contextNotices.clear();
    if (ctx.agent.kind === "main") {
      resetTurnLedger();
      for (const id of turnSeed) turnTouched.add(id);
      if (turnTouched.size > 0) touchTurnLedger();
      turnSeed.clear();
      noteActivity(now);
      openView?.flushDraft();
      turnProse = [];
      mirroredProse.clear();
      mirroredErrors.clear();
      turnUsedBoard = false;
      turnPostedOversight = false;
      waitInFlight = false;
      turnEndFlushWait = false;
      advisorFollowUpArmed = false;
      scheduleQueuedFlush(ctx);
      evaluateBudgets(ctx);
      armBudgetTimer(ctx);
    }
    void reloadDeadlines(ctx);
    activeSince ??= now;
    turnOutputTokens = undefined;
    turnTally.reset();
    toolBlocks.clear();
    // A reply starts a turn too; earlier turns stay so the pane never blanks under the operator.
    feed.turnBegin(now);
    bump();
    armShimmer(ctx);
    armPendingTimer(ctx);
  });

  pi.on("message_start", event => {
    // The message's own request start, not the first streamed frame: a buffered or non-streamed
    // reply would otherwise divide its whole billed output by the delivery window.
    if (event.message.role === "assistant") feed.generationBegin(event.message.timestamp ?? Date.now());
  });

  pi.on("message_update", event => {
    const update = event.assistantMessageEvent;
    let changed = false;
    switch (update.type) {
      case "text_start":
        changed = feed.startBlock("text");
        break;
      case "thinking_start":
        changed = feed.startBlock("thinking");
        break;
      case "text_delta":
        changed = feed.delta("text", update.delta);
        break;
      case "thinking_delta":
        changed = feed.delta("thinking", update.delta);
        break;
      case "text_end":
        changed = feed.finishBlock("text", update.content);
        break;
      case "thinking_end":
        changed = feed.finishBlock("thinking", update.content);
        break;
      case "toolcall_delta":
        changed = feed.generationDelta(update.delta);
        break;
    }
    if (changed) bump();
  });

  pi.on("message_end", (event, ctx) => {
    refreshMeterExtras(ctx);
    if (event.message.role !== "assistant") {
      if (ctx.agent.kind === "main" && event.message.role === "custom" && event.message.customType === "advisor") {
        noteActivity();
        mirrorAdvisorNotes(ctx, event.message);
        if (
          advisorNotesOf(event.message).length > 0 &&
          sideTurnScope.getStore() !== true &&
          inFlight(ctx)
        ) {
          advisorFollowUpArmed = true;
          scheduleAdvisorHandoff(ctx);
        }
        return;
      }
      // Operator replies and form answers land on the board through the next rebuild.
      if (ctx.agent.kind === "main") {
        if (event.message.role === "user") noteOperatorActivity();
        void reloadDeadlines(ctx);
      }
      return;
    }
    turnOutputTokens = (turnOutputTokens ?? 0) + event.message.usage.output;
    if (ctx.agent.kind === "main") {
      noteActivity();
      if (sideTurnScope.getStore() !== true) {
        refreshTodoState(ctx, { reconcile: true, ledger: "merge" });
        // Usage charges the task in_progress at generation, before this message's prose markers.
        chargeDirectorTaskSpend(event.message.usage, todoPhases);
      }
      recordAssistantCall(event.message, event.message.usage);
      const parts = assistantProse(event.message);
      if (parts.length > 0) handleTodoProseMarkers(ctx, event.message, parts.join("\n"));
      turnProse.push(...parts);
      // A tool loop runs several assistant messages before `agent_end`; the operator reads each one
      // in Oversight as it lands. `agent_end` stays the backstop and its re-flush dedupes to nothing.
      mirrorTurnProse(ctx, turnStartedAt, parts);
      mirrorTurnError(ctx, event.message);
      evaluateBudgets(ctx);
      armBudgetTimer(ctx);
    }
    // 19.7.0's tally owns its clock; the board's turn starts at agent_start, so keep that span.
    const summary = turnTally.add(event.message);
    if (summary) {
      const elapsedMs = turnElapsedMs(turnStartedAt, event.message);
      feed.setTurnSummary(formatTurnUsage({ ...summary, elapsedMs }).text);
    }
    // Same clock the host's own meter uses: request start plus the provider's request duration.
    const { duration, timestamp } = event.message;
    feed.generationEnd(
      duration !== undefined && timestamp !== undefined ? timestamp + duration : Date.now(),
      event.message.usage.output,
    );
    runUsageReads.clear();
    bumpCardEpoch();
    bump();
  });

  pi.on("turn_end", (event, ctx) => {
    refreshMeterExtras(ctx);
    // A working session can run many turns before its loop ever ends, so the interval is also
    // checked here; `renameWhenDue` skips when the same turn's `agent_end` already claimed it.
    void renameWhenDue(ctx, event.message.role === "assistant" && event.message.usage.output > 0);
    if (ctx.agent.kind === "main") {
      noteActivity();
      flushAllBudgets();
      evaluateBudgets(ctx);
      armBudgetTimer(ctx);
      // Keep the Director's working/idle indicator current even with shimmer/motion disabled.
      bump();
      if (advisorFollowUpArmed && sideTurnScope.getStore() !== true) scheduleAdvisorHandoff(ctx);
      // The host withholds `agent_end` while a command prompt (the open board's `/viboard`) is in
      // flight, so a completed run's only signal is `turn_end`. Flush at a yield point now;
      // otherwise arm the bounded retry to flush once the host reports idle.
      if (sideTurnScope.getStore() !== true && queueHasSendable()) {
        if (queueRetryAtYieldPoint(ctx)) {
          scheduleQueuedFlush(ctx);
        } else {
          turnEndFlushWait = true;
          armQueueRetry(ctx);
        }
      }
      returnAfterHandoff(ctx);
    }
  });
  pi.on("input", (event) => {
    if (event.source === "interactive") noteOperatorActivity();
    const pending = pendingHandoff;
    if (pending === undefined || pending.armed) return undefined;
    if (event.source !== "interactive") return undefined;
    const parsed = parseSlashInvocation(event.text);
    if (parsed === undefined || parsed.name !== pending.name) {
      disarmHandoff();
      return undefined;
    }
    armHandoffReturn();
    return undefined;
  });
  pi.on("agent_end", async (event, ctx) => {
    refreshMeterExtras(ctx);
    // Capture this turn's prose before the turn clock clears; the mirror appends after it, so
    // the new rows never read as the turn's own tool posts and arm no deadline.
    const main = ctx.agent.kind === "main";
    const compactionPending = main && pendingContextCompact !== undefined;
    const turnStart = main ? turnStartedAt : undefined;
    const prose = main ? turnProse : [];
    if (main) turnProse = [];
    if (main) foldDirectorTurn(ctx, turnStart);
    turnStartedAt = undefined;
    workingIntent = undefined;
    // The turn is over: a held reply starts the next one instead of waiting for another turn.
    if (main) {
      resetTurnLedger();
      activeToolCalls = 0;
      todoBatchWork = false;
      todoBatchAccounted = false;
      noteActivity();
      refreshTodoState(ctx, { reconcile: true, ledger: "merge" });
      openView?.flushDraft();
      waitInFlight = false;
      turnEndFlushWait = false;
      advisorFollowUpArmed = false;
      scheduleQueuedFlush(ctx);
      flushAllBudgets();
      evaluateBudgets(ctx);
      armBudgetTimer(ctx);
    }
    // Read the turn's own output before the counters reset: an empty turn never renames the session.
    const meaningful = (turnOutputTokens ?? 0) > 0;
    void reloadDeadlines(ctx);
    if (activeSince !== undefined) {
      activeMs += Date.now() - activeSince;
      activeSince = undefined;
    }
    // Per-message spans already fed the meter at each `message_end`; the turn total has no span.
    feed.end();
    turnTally.reset();
    turnOutputTokens = undefined;
    mirrorTurnProse(ctx, turnStart, prose);
    // A topic that has grown into planning-sized work is offered a plan card by the board itself.
    void considerPlanOffer(ctx);
    // The next prompt may remind a turn that asked in prose without touching the board.
    if (main && vibeActive(ctx) && prose.length > 0) {
      const turn = (endedTurn = { prose: prose.at(-1)!, usedBoard: turnUsedBoard });
      void scoreAwait(ctx, turn);
    } else {
      endedTurn = undefined;
    }
    turnUsedBoard = false;
    turnPostedOversight = false;
    // The tail is per-turn: its one-shots die with the turn they were latched for.
    turnReminders = [];
    turnDeadlines = [];
    void renameWhenDue(ctx, meaningful);
    bump();
    armShimmer(ctx);
    armPendingTimer(ctx);
    void refreshGit(ctx);
    // The tool's compaction owns the end of the turn that asked; a continuation keeps it queued.
    if (main && event.willContinue !== true && pendingContextCompact !== undefined) {
      void drainContextCompact(ctx);
    }
    if (main) {
      const idleForRetention =
        event.willContinue !== true &&
        sideTurnScope.getStore() !== true &&
        idleHost(ctx) &&
        !compactionPending &&
        pendingHandoff === undefined &&
        !compactStarting &&
        compactRun?.phase !== "running";
      if (idleForRetention) await runRetention(ctx, await knobsFor(ctx));
      returnAfterHandoff(ctx);
    }
  });

  pi.on("session_start", async (_event, ctx) => {
    await reload(ctx);
    await installBuiltinProxiesForSession(ctx);
  });
  pi.on("session_clear", async (_event, ctx) => {
    await reload(ctx);
    if (ctx.agent.kind === "main") returnAfterHandoff(ctx);
  });
  pi.on("session_switch", async (_event, ctx) => {
    await reload(ctx);
    if (ctx.agent.kind === "main") returnAfterHandoff(ctx);
  });
  pi.on("session_branch", async (_event, ctx) => {
    await reload(ctx);
    if (ctx.agent.kind === "main") returnAfterHandoff(ctx);
  });
  pi.on("session_tree", async (_event, ctx) => {
    await reload(ctx);
    if (ctx.agent.kind === "main") returnAfterHandoff(ctx);
  });
  pi.on("session_compact", (event, ctx) => {
    refreshMeterExtras(ctx);
    // Subagent sessions appends nothing; no UI still writes the entry because the board is event-sourced.
    mirrorCompaction(ctx, event.compactionEntry.tokensBefore, event.compactionEntry.tokensAfter);
    if (ctx.agent.kind === "main") {
      noteCompactCommit(event.compactionEntry.tokensBefore, event.compactionEntry.tokensAfter);
      flushAllBudgets();
      evaluateBudgets(ctx);
      armBudgetTimer(ctx);
      returnAfterHandoff(ctx);
    }
  });
  // The host's real summarize set, before its LLM call: a pure observer. Returning nothing leaves
  // the summary prompt, context, and message selection untouched; this only marks the board's map.
  // A pin is the one thing it adds: one summary-prompt line each, while the tools are available.
  pi.on("session.compacting", (event, ctx) => {
    if (ctx.agent.kind !== "main") return;
    const run = compactRun;
    if (run !== undefined && run.phase === "running") {
      run.summarizing = compactSummarizeCategories(event.messages);
      run.summarizingAt = Date.now();
    }
    if (!contextAvailable()) return;
    const pins = contextMarks
      .filter((mark): mark is PinMark => mark.kind === "pin")
      .slice(0, MAX_PINS)
      .map(mark => mark.text);
    return pins.length === 0 ? undefined : { context: pins };
  });
  // A host auto-compaction covers Input like a board run: the host queues input while it rewrites
  // context. The `/context` map loads off the hook so the host's own compaction is not delayed,
  // and only for an open board: a closed board must not pay a whole-history tokenize it cannot paint.
  pi.on("auto_compaction_start", (_event, ctx) => {
    refreshMeterExtras(ctx);
    // Never skipped while a board start awaits its map: creating the run is what makes that start
    // bail on any-run, because `ctx.compact()` does not consult the host's auto controller.
    if (ctx.agent.kind !== "main" || compactRun?.initiator === "board") return;
    flushAllBudgets();
    clearCompactHold();
    const run: CompactRun = { initiator: "host", phase: "running", startedAt: Date.now() };
    compactRun = run;
    bump();
    armClock(ctx);
    if (openView === undefined) return;
    void (async () => {
      const map = await readCompactMap();
      // A closed board paints nothing; a commit that already landed owns the counts; a settled run
      // owns the pane. Drop the snapshot in any of those cases.
      if (openView === undefined) return;
      if (compactRun !== run || run.phase !== "running" || run.beforeTokens !== undefined) return;
      if (map === undefined) return;
      run.map = map;
      run.mapAt = Date.now();
      run.beforeTokens = map.used;
      bump();
    })();
  });
  pi.on("auto_compaction_end", (event, ctx) => {
    refreshMeterExtras(ctx);
    if (ctx.agent.kind !== "main") return;
    flushAllBudgets();
    evaluateBudgets(ctx);
    armBudgetTimer(ctx);
    const run = compactRun?.initiator === "host" ? compactRun : undefined;
    if (run === undefined) return;
    const error = typeof event.errorMessage === "string" ? event.errorMessage.trim() : "";
    // A message alone is not failure: the host words its aborts, skips, and a late throw after the
    // commit as errors too. Only an uncommitted, unaborted, unskipped end has nothing real to show.
    const failed =
      error !== "" &&
      event.result === undefined &&
      event.aborted !== true &&
      event.skipped !== true &&
      run.afterTokens === undefined;
    if (failed) {
      finishCompaction(ctx, run, "failed", error);
      return;
    }
    // Aborted or skipped with nothing committed: no panel may claim a compaction happened.
    if (event.result === undefined && run.afterTokens === undefined) {
      if (compactRun === run) compactRun = undefined;
      bump();
      return;
    }
    finishCompaction(ctx, run, "done");
  });
  pi.on("mode_changed", async (_event, ctx) => {
    refreshMeterExtras(ctx);
    await syncTool(ctx);
    // A flip changes what a new worker's turn-1 latch reads, so the snapshot must follow it.
    if (ctx.agent.kind === "main" && vibeActive(ctx) !== planGateVibe) publishPlanGate(ctx);
    if (!vibeActive(ctx)) {
      turnCount = 0;
      pendingAckThreadId = undefined;
      pendingPlanAck = undefined;
      pendingTelegraphicNote = undefined;
      endedTurn = undefined;
      turnUsedBoard = false;
      turnReminders = [];
      turnDeadlines = [];
      todoBatchWork = false;
      todoBatchAccounted = false;
      resetTurnLedger();
      turnSeed.clear();
    }
    if (ctx.agent.kind === "main") returnAfterHandoff(ctx);
  });
  pi.on("plan_review_resolved", (_event, ctx) => {
    if (ctx.agent.kind === "main") returnAfterHandoff(ctx);
  });
  // Rewrite only the per-request copy: the host keeps its own stored message, and the array is a deep clone.
  pi.on("context", (event, ctx) => {
    let changed = false;
    let messages = event.messages.map(message => {
      if (message.role !== "custom" || message.customType !== VIBE_CONTEXT_MESSAGE_TYPE) return message;
      if (typeof message.content !== "string") return message;
      const rewritten = rewriteVibeToolset(message.content);
      if (rewritten === undefined) return message;
      changed = true;
      return { ...message, content: rewritten };
    });
    // Volatile reminders ride one ephemeral custom message at the tail: never stored, never in the
    // cached system prompt, and skipped for subagents and the plugin's own side turns.
    if (ctx.agent.kind === "main" && sideTurnScope.getStore() !== true && vibeActive(ctx)) {
      const plans = orderedOpenThreads(board).filter(thread => thread.kind === "plan");
      // The plan protocol is the drafting/review contract; an approved plan is done with it.
      const planThreads = plans.filter(thread => thread.planStage !== "approved");
      const blocks: string[] = [];
      if (planThreads.length > 0) blocks.push(formatPlanPrompt(planThreads));
      const gate = planGate(plans);
      if (gate !== undefined) blocks.push(gate);
      const budgetBlock = formatBudgetPrompt(budgetViews(ctx));
      if (budgetBlock !== "") blocks.push(budgetBlock);
      blocks.push(...todoTaskContextBlock(Date.now()));
      const todoNag = takeTodoBatchNag();
      if (todoNag !== undefined) blocks.push(todoNag);
      blocks.push(...turnReminders);
      if (pendingTelegraphicNote) {
        const held = pendingTelegraphicNote;
        pendingTelegraphicNote = undefined;
        const heldThread = board.threads.get(held.threadId);
        if (heldThread?.status === "open") blocks.push(held.note);
      }
      if (blocks.length > 0) {
        const reminder = {
          role: "custom" as const,
          customType: VIBOARD_REMINDER_TYPE,
          content: blocks.join("\n\n"),
          display: false,
          attribution: "agent" as const,
          timestamp: Date.now(),
        };
        messages = [...messages, reminder] as typeof event.messages;
        changed = true;
      }
    }
    // Marks are a view of this request only: policy off or revoked means no rewrite at all.
    if (ctx.agent.kind !== "main" || !contextAvailable() || contextMarks.length === 0) {
      return changed ? { messages } : undefined;
    }
    const marked = applyMarks(messages, contextMarks) as typeof event.messages;
    return { messages: marked };
  });

  pi.on("before_agent_start", async (event, ctx) => {
    if (ctx.agent.kind === "sub") {
      bindPlanFromText(ctx, event.prompt);
      const marker = matchPlanMarker(event.prompt);
      // Latch once on turn 1: the worker's cached system prefix then never flickers when main
      // later leaves vibe mode, and a non-vibe worker is never touched.
      // A plan worker gets planSubagentPrompt alone: that contract already carries the design
      // commitment, and VIBE_WORKER_NOTE's implementation scope would contradict its research-only brief.
      if (subagentVibeWorker === undefined) {
        const snapshot = currentPlanGateSnapshot(ctx);
        subagentVibeWorker =
          marker === undefined && (snapshot?.vibe === true || matchThreadMarker(event.prompt) !== undefined);
      }
      if (subagentCompact === undefined) {
        const knobs = await knobsFor(ctx);
        subagentCompact = compactPromptFor(knobs, ctx);
      }
      const additions: string[] = [];
      if (subagentVibeWorker) {
        const note = subagentCompact ? VIBE_WORKER_COMPACT_NOTE : VIBE_WORKER_NOTE;
        const noteMarker = subagentCompact ? VIBE_WORKER_COMPACT_NOTE_MARKER : VIBE_WORKER_NOTE_MARKER;
        if (!event.systemPrompt.some(block => block.includes(noteMarker))) additions.push(note);
      }
      if (
        marker !== undefined &&
        ctx.agent.name !== "plan-scouter" &&
        !event.systemPrompt.some(block => block.includes("Plan task:"))
      ) {
        const { planGateShellTools: shellTools } = await knobsFor(ctx);
        additions.push(planSubagentPrompt(planFileUrlForSlug(marker.slug), { shellTools }));
      }
      return additions.length === 0 ? undefined : { systemPrompt: [...event.systemPrompt, ...additions] };
    }
    syncPlanGate(ctx);
    await syncTool(ctx);
    if (!vibeActive(ctx)) return;
    telegraphicGuard.beginTurn();
    const turn = endedTurn;
    endedTurn = undefined;
    const knobs = await knobsFor(ctx);
    if (compactPromptLatched === undefined) compactPromptLatched = compactPromptFor(knobs, ctx);
    // The effective tool state, read where the tool reads it: a revoked session stays unavailable
    // even with the knob on, and the skill follows the same answer.
    const available = knobs.contextTool && discipline.revokedAt === undefined;
    syncContextSkill(ctx, available);
    const availabilityState = available ? "on" : knobs.contextTool ? "revoked" : "off";
    const warning = pendingContextWarning;
    pendingContextWarning = undefined;
    const remind = turnCount % (knobs.promptNudgeGap + 1) === 0;
    turnCount += 1;
    const ackThreadId = pendingAckThreadId;
    const planAck = pendingPlanAck;
    pendingAckThreadId = undefined;
    pendingPlanAck = undefined;
    // Volatile blocks ride one ephemeral tail message, so the cached system prompt never moves.
    turnReminders = [];
    turnDeadlines = [];
    if (remind && compactPromptLatched !== true) turnReminders.push(VIBOARD_NUDGE);
    if (ackThreadId !== undefined) {
      const ackThread = board.threads.get(ackThreadId);
      // The ack stands only while the operator's reply is still the thread's last word.
      if (ackThread?.status === "open" && lastReplyMessage(ackThread).author === "operator") {
        turnReminders.push(threadAckPrompt(ackThreadId));
      }
    }
    if (planAck !== undefined) turnReminders.push(planAck);
    if (getRunningSubagentBadgeAgentIds(AgentRegistry.global()).length > 0) turnReminders.push(VIBE_PEER_NOTE);
    if (warning !== undefined) turnReminders.push(warning);
    if (
      knobs.awaitNudge &&
      turn !== undefined &&
      !turn.usedBoard &&
      (turn.score !== undefined ? turn.score >= knobs.awaitJudgeThreshold : awaitingInput(turn.prose))
    ) {
      turnReminders.push(VIBOARD_AWAIT_NOTE);
    }
    // Turn-mode deadlines only surface at a boundary; the hard backstop still rides its own timer.
    const config = deadlineConfigFor(knobs);
    const now = Date.now();
    const boundaryDue = deadlineWaits(config).filter(wait => wait.mode === "turn" && wait.state.nextAt <= now);
    // A boundary is a delivery opportunity, so it postpones the backstop: the hard nudge exists for
    // the case where no boundary comes at all.
    for (const { state } of boundaryDue) {
      state.hardAt = config.hardMs > 0 ? now + config.hardMs : Number.POSITIVE_INFINITY;
    }
    armDeadlines(config);
    if (boundaryDue.length > 0) {
      turnDeadlines = boundaryDue.map(({ thread, state }) => deadlineItem(thread, now - state.anchorAt));
      turnReminders.push(deadlinePrompt(turnDeadlines));
    }
    // The static blocks are byte-identical every turn: the base prompt is rebuilt per turn, so each
    // is re-appended once and the cached prefix never moves.
    const additions: string[] = [];
    if (compactPromptLatched === true) {
      if (!event.systemPrompt.some(block => block.includes(VIBOARD_COMPACT_RULES_MARKER))) {
        additions.push(VIBOARD_COMPACT_RULES);
      }
      if (!event.systemPrompt.some(block => block.includes(CONTEXT_PROMPT_MARKER))) {
        additions.push(contextAvailabilityNote(availabilityState, discipline.reason));
      }
    } else {
      if (!event.systemPrompt.some(block => block.includes(VIBOARD_RULES_MARKER))) additions.push(VIBOARD_RULES);
      if (!event.systemPrompt.some(block => block.includes(VIBE_TOOLSET_NOTE_MARKER))) additions.push(VIBE_TOOLSET_NOTE);
      if (!event.systemPrompt.some(block => block.includes(VIBE_DELEGATE_NOTE_MARKER))) additions.push(VIBE_DELEGATE_NOTE);
      if (!event.systemPrompt.some(block => block.includes(CONTEXT_PROMPT_MARKER))) {
        additions.push(contextAvailabilityNote(availabilityState, discipline.reason));
      }
    }
    if (additions.length === 0) return;
    return { systemPrompt: [...event.systemPrompt, ...additions] };
  });

  pi.on("todo_reminder", (_event, ctx) => {
    if (ctx.agent.kind === "main") refreshTodoState(ctx, { reconcile: true, ledger: "merge" });
  });

  pi.on("session_shutdown", () => {
    resetWorkerRuntime();
    advisorFollowUpArmed = false;
    telegraphicGuard.reset();
    pendingTelegraphicNote = undefined;
    telegraphicJudgeFailureLogged = false;
    pendingHostFollowUps.length = 0;
    resetQueueRetry();
    disarmHandoff();
    clearMeterTimer();
    clearShimmerTimer();
    clearPendingTimer();
    pendingCtx = undefined;
    shimmerCtx = undefined;
    if (ircTimer !== undefined && ircCtx !== undefined) ircCtx.clearTimer(ircTimer);
    ircTimer = undefined;
    dropDeadlineTimer();
    clearCompactHold();
    meterByAgent.clear();
    cancelCompactionWarned = false;
    if (todoThreadId() !== undefined && todoTaskAnchors.size > 0) {
      flushTodoTaskAnchors(Date.now(), todoPhases, false);
    }
    resetTodoRetention();
    todoTaskAnchors.clear();
    todoTaskSpend.clear();
    todoUndoState = undefined;
    todoBatchWork = false;
    todoBatchAccounted = false;
    for (const runId of runTaskTag.keys()) todoTaskBindingMap().delete(runId);
    runTaskTag.clear();
    subagentVibeWorker = undefined;
    subagentCompact = undefined;
    compactPromptLatched = undefined;
    if (budgetTimer !== undefined) {
      budgetTimer.ctx.clearTimer(budgetTimer.timer);
      budgetTimer = undefined;
    }
    if (sessionActiveSince !== undefined) {
      flushAllBudgets();
    }
    sessionActiveSince = undefined;
    for (const thread of openThreads(board)) {
      if (thread.budget !== undefined) delete thread.budget.anchorAt;
    }
    terminalInputUnsub?.();
    terminalInputUnsub = undefined;
    if (budgetRootId !== undefined) budgetSnapshotMap().delete(budgetRootId);
    budgetRootId = undefined;
    budgetSignature = "";
    for (const unsubscribe of budgetBusUnsubs) unsubscribe();
    budgetBusUnsubs.length = 0;
    for (const unsubscribe of gateSubscriptions.values()) unsubscribe();
    gateSubscriptions.clear();
    for (const unsubscribe of planGateBusUnsubs) unsubscribe();
    planGateBusUnsubs.length = 0;
    if (planGateIsMain) planGateMap().delete(planGateRootId);
  });
}
