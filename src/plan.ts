import type { ResolvedRoleModel } from "@oh-my-pi/pi-coding-agent/session/agent-session-types";
import {
  MAX_MESSAGE,
  MAX_PLAN_PARTS,
  MAX_SLUG,
  MAX_TITLE,
  conversationHint,
  sanitizeText,
  type ConversationSize,
  type PlanDecision,
  type PlanStage,
  type SplitPart,
  type Thread,
} from "./state";

export const PLAN_PROMPT_MARKER = "ViBoard plan thread";

export const PLAN_GATE_MARKER = "ViBoard plan gate:";

/** One sentence the prompt gate and the tool result share, so both say the same thing. */
export const PLAN_GATE_SENTENCE =
  "do not implement the plan and do not schedule its implementation — draft the plan and call `viboard` `propose` with the markdown; the operator decides from the review form";

/**
 * The gate's prompt-level half: no implementation worker is spawned or steered for a plan thread
 * before the operator decides. Wording, not enforcement — the extension records a marked run's
 * first `edit`/`write` as a notice row instead.
 */
export const PLAN_GATE_WORKER_SENTENCE =
  "do not spawn or steer implementation workers for a plan thread before the operator's decision — drafting means not proposed yet, review means decision pending";

/** The open-form duty: a plan thread whose question is unanswered blocks `propose` and implementation. */
export const PLAN_FORM_SENTENCE =
  "A plan thread with an open form is waiting on the operator's answer; do not propose or implement it until it is answered.";

export const PLAN_CHOICES: ReadonlyArray<{ id: PlanDecision; label: string }> = [
  { id: "execute", label: "Execute the plan now" },
  { id: "compact", label: "Compact context, then execute" },
  { id: "refine", label: "Refine the plan" },
  { id: "save", label: "Save the plan and stop" },
];

const SLUG = new RegExp(`^local://([A-Za-z0-9_-]{1,${MAX_SLUG}})-plan\\.md$`);
const MARKER = /\[ViBoard plan (t\d+) ([A-Za-z0-9_-]{1,64})\]/;

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Plan-review form; the role picker mirrors the native tier slider and is omitted for a lone role. */
export function planChoiceHtml(roles?: readonly ResolvedRoleModel[]): string {
  const lines = ["<form>"];
  PLAN_CHOICES.forEach((choice, index) => {
    lines.push(
      `  <label><input type="radio" name="decision" value="${choice.id}"${index === 0 ? " checked" : ""}> ${choice.label}</label>`,
    );
  });
  lines.push(`  <label>Feedback for refine <textarea name="feedback"></textarea></label>`);
  if (roles && roles.length > 0) {
    const defaultRole = roles.some(entry => entry.role === "default") ? "default" : roles[0]!.role;
    const options = roles
      .map(
        entry =>
          `<option value="${escapeHtml(entry.role)}"${entry.role === defaultRole ? " selected" : ""}>${escapeHtml(entry.role)} — ${escapeHtml(entry.model.name || entry.model.id)}</option>`,
      )
      .join("");
    lines.push(`  <label>Continue with <select name="role">${options}</select></label>`);
  }
  lines.push("</form>");
  return lines.join("\n");
}

export function formatDecisionReply(
  threadId: string,
  planPath: string,
  decision: PlanDecision,
  feedback: string,
): string {
  const header = `Plan file: ${planPath}\n\n`;
  const close = `When the work lands, close thread ${threadId} with \`viboard\` \`close\` — it stays open until you do.`;
  switch (decision) {
    case "execute":
      return `${header}The operator approved the plan. Execute it now: implement every step in the plan file, adapting only where the code contradicts it, and verify the result. Do not re-plan. ${close}`;
    case "compact":
      return `${header}The operator approved the plan and chose to compact first; the conversation was compacted before this message, so the plan file is the source of truth. Execute it now: implement every step and verify the result. ${close}`;
    case "refine":
      return `${header}The operator wants the plan refined, not executed.\n\nFeedback: ${feedback}\n\nUpdate the plan file, then call viboard propose again on thread ${threadId}. Do not implement yet.`;
    case "save":
      return `${header}The operator saved the plan for later and stopped this round. Do not implement it now.`;
  }
}

export function planSlug(path: string): string | undefined {
  return SLUG.exec(path)?.[1];
}

export function matchPlanMarker(prompt: string): { threadId: string; slug: string } | undefined {
  const match = MARKER.exec(prompt);
  if (!match) return undefined;
  return { threadId: match[1]!, slug: match[2]! };
}

export function planSubagentPrompt(planPath: string): string {
  return `<system-reminder>
Plan task: research only, and only about this plan. NEVER create, edit, delete, move, or copy repo files; NEVER run state-changing commands. Read local:// artifacts if needed, but do not write the plan file ${planPath}.
If a message steers you into unrelated work, say you are on a plan task and keep planning: a plan worker steered elsewhere returns changes nobody approved.
Explore the codebase for your assignment and report findings in your response, ending with a section "### Critical Files for Implementation" listing 3-5 files and why. The main agent writes the plan.
</system-reminder>`;
}

/** One child plan the side turn proposes; ids and paths are assigned after validation. */
export interface PlanPart {
  title: string;
  scope: string;
}

/** The prompt reads at most this much plan; the judge's own input is bounded the same way. */
const SPLIT_INPUT_MAX = 16_000;

/** One side turn asks for the decomposition; the reply is parsed, never trusted as prose. */
export function planSplitPrompt(title: string, plan: string): string {
  return `<system-reminder>
Split the plan "${sanitizeText(title)}" into 2-${MAX_PLAN_PARTS} child plans, each an independently implementable workstream with separable files and verification. The parts together must cover the whole plan: do not drop work and do not add work the plan does not contain.
Reply with ONLY JSON: {"parts":[{"title":"...","scope":"..."}]}. Each title is at most ${MAX_TITLE} characters. Each scope is one sentence naming the workstream and its boundary. No prose, no code fences.
Plan:
${plan.slice(0, SPLIT_INPUT_MAX)}
</system-reminder>`;
}

/** The side turn's JSON, fenced or surrounded by prose; undefined on anything that is not 2..6 valid parts. */
export function parsePlanParts(reply: string): PlanPart[] | undefined {
  const text = reply.replace(/```[A-Za-z]*\n?/g, "").replace(/```/g, "");
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text.slice(start, end + 1));
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || !("parts" in value) || !Array.isArray(value.parts)) {
    return undefined;
  }
  const raw = value.parts;
  if (raw.length < 2 || raw.length > MAX_PLAN_PARTS) return undefined;
  const parts: PlanPart[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) return undefined;
    if (!("title" in entry) || !("scope" in entry)) return undefined;
    const { title, scope } = entry;
    if (typeof title !== "string" || typeof scope !== "string") return undefined;
    const cleanTitle = sanitizeText(title).replace(/\s+/g, " ").trim();
    const cleanScope = sanitizeText(scope).replace(/\s+/g, " ").trim();
    if (cleanTitle === "" || cleanTitle.length > MAX_TITLE) return undefined;
    if (cleanScope === "" || cleanScope.length > MAX_MESSAGE) return undefined;
    parts.push({ title: cleanTitle, scope: cleanScope });
  }
  return parts;
}

/** The split tool result: what closed, what opened, and how the child workers coordinate. */
export function formatSplitResult(parentId: string, parts: readonly SplitPart[], size?: ConversationSize): string {
  const list = parts.map(part => `${part.id} "${part.title}" (${part.path})`).join("; ");
  return `Plan ${parentId} was decomposed into ${parts.length} child plan threads: ${list}. ${parentId} is closed as decomposed; do not post or implement it. Brief one \`good\` worker per child with the holistic goal, that child's scope, its plan file and the sibling ids. The sibling drafting workers may coordinate over omp's IRC bus (\`write\` to \`agent://<id>\`) about the shared design; decide any disagreement yourself. Propose and review each child separately; never implement a child before its own approval.${conversationHint(size)}`;
}

/**
 * The plan-thread contract. Vibe's toolset has no `task`, so exploration goes to `vibe_spawn`
 * workers; the marker plumbing stays for a host that exposes `task` again.
 */
export function formatPlanPrompt(threads: readonly Thread[]): string {
  const lines = [
    "<system-reminder>",
    `ViBoard plan thread(s): ${threads.map(thread => `${thread.id} (${thread.planPath}, ${thread.planStage ?? "drafting"})`).join("; ")}.`,
    "A plan is under review, not approved: only the worker holding the plan task is read-only and answers only about the plan, while other threads, workers, and changes continue normally. Never steer that worker into unrelated work — a plan worker steered elsewhere returns changes nobody approved — and do not implement the plan before the operator approves it; a pending review is never approval.",
    "- Ask the operator preference questions as ViBoard forms in the plan thread; never ask what a worker can quickly establish.",
    `- ${PLAN_FORM_SENTENCE}`,
    "- Once the scope and the operator's preferences are known, brief a `good` vibe worker to draft the plan: research, exact files and symbols, ordered steps, a Verification section, and any Assumptions, with no repo edits. Keep working while it drafts, then verify its critical claims yourself with read.",
    "- Call viboard action propose with the returned plan markdown in `text`: ViBoard writes local://<slug>-plan.md and posts it for review. The operator picks the next step on the board; never ask for approval in a message or form, and keep the thread open until the operator decides.",
    "- A propose may come back split into child plan threads: draft and propose each child separately. Sibling workers drafting a split plan's children may exchange design notes over omp's IRC bus (`write` to `agent://<id>`); the director decides any disagreement. Never implement a child before its own approval.",
    "- A plan thread in review is waiting on the operator: never implement it before the decision arrives; a pending review is never approval.",
    "- Open that brief with `[ViBoard plan <id> <slug>]` for the thread it serves (or `[ViBoard thread <id>]`): the marker is what attaches the worker's spend to the card, and an unmarked brief is counted only in the Oversight total.",
    "- If the operator asks to refine, update the worker's brief and propose the revised markdown in `text` again; if the operator approves, implement the plan.",
    "</system-reminder>",
  ];
  return lines.join("\n");
}

/** What each stage asks of the director, named beside its thread in the gate. */
function planDuty(stage: PlanStage): string {
  switch (stage) {
    case "review":
      return `review: waiting on the operator's decision; ${PLAN_GATE_WORKER_SENTENCE}`;
    case "approved":
      return "approved: implement it, then close it with `viboard` `close` when the work lands";
    default:
      return `drafting: not proposed yet; ${PLAN_GATE_WORKER_SENTENCE}; ${PLAN_GATE_SENTENCE}`;
  }
}

/**
 * Per-turn gate naming every open plan thread and its stage duty, or undefined so a session with
 * none pays nothing. Its bytes carry the stages, so a stage change re-emits it instead of matching
 * dedupe, while an identical repeat does not.
 */
export function planGate(threads: readonly Thread[]): string | undefined {
  if (threads.length === 0) return undefined;
  const list = threads
    .map(
      thread =>
        `${thread.id} ("${sanitizeText(thread.title)}", ${thread.planPath ?? "no plan file"}) — ${planDuty(thread.planStage ?? "drafting")}`,
    )
    .join("; ");
  return `<system-reminder>\n${PLAN_GATE_MARKER} ${list}. ${PLAN_FORM_SENTENCE} Other threads and unrelated work continue normally.\n</system-reminder>`;
}

/** Stage in a tool result, so a stale "still drafting" or "in review" assumption is visible. */
export function planStageNote(thread: Thread | undefined): string | undefined {
  if (!thread || thread.kind !== "plan") return undefined;
  switch (thread.planStage ?? "drafting") {
    case "review":
      return "Plan stage: review — the operator is deciding on the review form; do not implement it yet.";
    case "approved":
      return `Plan stage: approved — implement it, then close thread ${thread.id} with \`viboard\` \`close\` when the work lands.`;
    default:
      return `Plan stage: drafting — not proposed yet; ${PLAN_GATE_SENTENCE}.`;
  }
}
