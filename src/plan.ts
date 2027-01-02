import * as fs from "node:fs";
import * as path from "node:path";
import {
  MAX_MESSAGE,
  MAX_PLAN_PARTS,
  MAX_PLAN_QUERIES,
  MAX_QUERY_ANSWER,
  MAX_QUERY_FEEDBACK,
  MAX_QUERY_LENGTH,
  MAX_SLUG,
  MAX_TITLE,
  activeFormMessage,
  authorLabel,
  conversationHint,
  formHtml,
  isActorNote,
  messageText,
  proseOnly,
  sanitizeText,
  type ConversationSize,
  type PlanDecision,
  type PlanStage,
  type SplitPart,
  type Thread,
} from "./state";

export { sanitizeText };

export const PLAN_PROMPT_MARKER = "ViBoard plan thread";

export const PLAN_GATE_MARKER = "ViBoard plan gate:";

/** One sentence the prompt gate and the tool result share, so both say the same thing. */
export const PLAN_GATE_SENTENCE =
  "do not implement the plan and do not schedule its implementation — draft the plan and call viboard_propose with the thread; the operator decides from the review form";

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
  { id: "refine", label: "Refine the plan" },
  { id: "save", label: "Save the plan and stop" },
];

const SLUG = new RegExp(`^local://([A-Za-z0-9_-]{1,${MAX_SLUG}})-plan\\.md$`);
const MARKER = /\[ViBoard plan (t\d+) ([A-Za-z0-9_-]{1,64})\]/;

/** The first sentence of a brief, whitespace-collapsed and capped at MAX_TITLE: a plan thread's subject. */
export function planSubject(brief: string): string {
  const text = sanitizeText(brief.replace(/\r\n?/g, "\n")).replace(/\s+/g, " ").trim();
  if (text === "") return "";
  const sentence = /^[\s\S]*?[.!?](?=\s|$)/.exec(text)?.[0] ?? text;
  if (sentence.length <= MAX_TITLE) return sentence;
  const boundary = sentence.slice(0, MAX_TITLE + 1).lastIndexOf(" ");
  return (boundary > 0 ? sentence.slice(0, boundary) : sentence.slice(0, MAX_TITLE)).trim();
}

/** Plan-review form: the three decisions and the refine feedback box. */
export function planChoiceHtml(): string {
  const lines = ["<form>"];
  PLAN_CHOICES.forEach((choice, index) => {
    lines.push(
      `  <label><input type="radio" name="decision" value="${choice.id}"${index === 0 ? " checked" : ""}> ${choice.label}</label>`,
    );
  });
  lines.push(`  <label>Feedback for refine <textarea name="feedback"></textarea></label>`);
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
  const close = `When the work lands, call \`viboard_close\` on thread ${threadId}; a ctrl-r review request closes directly, otherwise the operator confirms.`;
  switch (decision) {
    case "execute":
      return `${header}The operator approved the plan. Execute it now: implement every step in the plan file, adapting only where the code contradicts it, and verify the result. Do not re-plan. ${close}`;
    case "refine":
      return `${header}The operator wants the plan refined, not executed.\n\nFeedback: ${feedback}\n\nUpdate the plan file, then call viboard_propose again on thread ${threadId}. Do not implement yet.`;
    case "save":
      return `${header}The operator saved the plan for later and stopped this round. Do not implement it now.`;
  }
}

export function planSlug(path: string): string | undefined {
  return SLUG.exec(path)?.[1];
}

/** HTML-escaped prose for a generated form, so a question can never inject markup. */
function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * The question form a propose shows when it carries open questions: one block per question, a
 * refine feedback box, and a hidden `decision` so submitting it is a refine even when every
 * answer is blank. An empty query never reaches this builder.
 */
export function planQuestionFormHtml(queries: readonly string[]): string {
  const lines = ["<form>", '  <input type="hidden" name="decision" value="refine">'];
  queries.forEach((question, index) => {
    lines.push(
      `  <label>${escapeHtml(question)}<textarea name="q${index + 1}" maxlength="${MAX_QUERY_ANSWER}"></textarea></label>`,
    );
  });
  lines.push(
    `  <label>Feedback for refine (optional) <textarea name="feedback" maxlength="${MAX_QUERY_FEEDBACK}"></textarea></label>`,
  );
  lines.push("</form>");
  return lines.join("\n");
}

/** The refine instruction a query form's answers become; unanswered questions are named, not dropped. */
export function formatQueryRefineReply(
  threadId: string,
  planPath: string,
  queries: readonly string[],
  answers: readonly string[],
  feedback: string,
): string {
  const pairs = queries.map((question, index) => {
    const answer = (answers[index] ?? "").trim();
    return `Q: ${question}\nA: ${answer === "" ? "(unanswered)" : answer}`;
  });
  const note = feedback.trim() || "(none)";
  return `Plan file: ${planPath}\n\nrefine\n\n${pairs.join("\n\n")}\n\nFeedback: ${note}\n\nUpdate the plan file, answer or incorporate every Q/A above, then call viboard_propose again on thread ${threadId}. Do not implement yet.`;
}

/** The shortest entry that can carry a context sentence and the question; below it the operator answers blind. */
export const MIN_QUERY_LENGTH = 20;

type PlanQueryFailure = { ok: false; error: string; code: string };

/**
 * Normalize `propose.query` before anything is written; empty or absent reads as no questions.
 * `code` is the tool result's `error` token, so a terse entry is refused with its own reason.
 */
export function normalizePlanQuery(value: unknown): { ok: true; query: string[] } | PlanQueryFailure {
  const bad = (error: string): PlanQueryFailure => ({ ok: false, error, code: "bad query" });
  if (value === undefined) return { ok: true, query: [] };
  if (!Array.isArray(value)) return bad("ViBoard: query must be a list of questions.");
  if (value.length > MAX_PLAN_QUERIES) {
    return bad(`ViBoard: query has too many questions (${value.length} > ${MAX_PLAN_QUERIES}).`);
  }
  const query: string[] = [];
  for (const [index, entry] of value.entries()) {
    if (typeof entry !== "string") {
      return bad(`ViBoard: query question ${index + 1} must be text.`);
    }
    const text = sanitizeText(entry).replace(/\s+/g, " ").trim();
    if (text === "") return bad(`ViBoard: query question ${index + 1} is empty.`);
    if (text.length > MAX_QUERY_LENGTH) {
      return bad(`ViBoard: query question ${index + 1} is too long (${text.length} > ${MAX_QUERY_LENGTH} characters).`);
    }
    if (text.length < MIN_QUERY_LENGTH) {
      return {
        ok: false,
        error: `ViBoard: query question ${index + 1} is too terse to stand alone; each question needs a context sentence plus the question itself. Nothing was written.`,
        code: "query too terse",
      };
    }
    query.push(text);
  }
  return { ok: true, query };
}

const PLAN_QUESTION_MARK = /\?(\s|$)/;
const OPEN_QUESTIONS_HEADING = /^#{1,6}\s.*\bopen questions?\b/i;
const NO_QUESTIONS = /^(none|n\/?a)\b/i;

/**
 * Whether a plan's prose asks the operator something. Broader than the message heuristic: a plan
 * wraps questions across lines and collects them under an "open questions" heading, so any question
 * mark in prose, or a non-empty open-questions section, counts.
 */
export function planAsksQuestion(text: string): boolean {
  let openLevel = 0;
  for (const line of proseOnly(text).split("\n")) {
    const heading = /^(#{1,6})\s/.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      if (openLevel !== 0 && level <= openLevel) openLevel = 0;
      if (OPEN_QUESTIONS_HEADING.test(line)) openLevel = level;
      continue;
    }
    if (PLAN_QUESTION_MARK.test(line)) return true;
    if (openLevel !== 0 && line.trim() !== "" && !NO_QUESTIONS.test(line.trim())) return true;
  }
  return false;
}

export function matchPlanMarker(prompt: string): { threadId: string; slug: string } | undefined {
  const match = MARKER.exec(prompt);
  if (!match) return undefined;
  return { threadId: match[1]!, slug: match[2]! };
}

export function planSubagentPrompt(planPath: string, options: { shellTools?: boolean } = {}): string {
  const shellRule =
    options.shellTools === false
      ? "NEVER run state-changing commands."
      : "command tools (`bash`, `eval`, `python`) are refused until the operator approves the plan.";
  return `<system-reminder>
Plan task: research only, and only about this plan. NEVER create, edit, delete, move, or copy repo files; ${shellRule} You may spawn read-only \`plan-scouter\` children with \`task\`, never implementation workers. Read local:// artifacts if needed. Write the plan to ${planPath} (and no other file), ending with "### Critical Files for Implementation" listing 3-5 files and why.
Keep the plan well under the ${MAX_MESSAGE}-character review cap: aim for about ${PLAN_SOFT_TARGET} characters, and if the work needs more scope, say it must be split into child plans rather than write one long plan. The target is guidance; only the cap is enforced.
If a message steers you into unrelated work, say you are on a plan task and keep planning: a plan worker steered elsewhere returns changes nobody approved.
Commit to the cleanest structural design your research supports — do not talk yourself down into a timid workaround unless a concrete host or repo blocker forces it.
Use facts from the brief and its files over assumptions; record assumptions in the plan's Assumptions section. If blocked on a question, ask the director in your result.
</system-reminder>`;
}

/** One child plan the side turn proposes; ids and paths are assigned after validation. */
export interface PlanPart {
  title: string;
  scope: string;
}

/** The drafting target, three quarters of the review cap; guidance only, `MAX_MESSAGE` is enforced. */
export const PLAN_SOFT_TARGET = 15_000;

/** The prompt reads at most this much plan; the judge's own input is bounded the same way. */
export const SPLIT_INPUT_MAX = 16_000;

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
  return `Plan ${parentId} was decomposed into ${parts.length} child plan threads: ${list}. ${parentId} is closed as decomposed; do not post or implement it. Brief one \`plan-drafter\` worker per child with \`viboard_spawn\` (\`agent\` "plan-drafter"), giving the holistic goal, that child's scope, its plan file and the sibling ids. The sibling drafting workers may coordinate over omp's IRC bus (\`write\` to \`agent://<id>\`) about the shared design; decide any disagreement yourself. Propose and review each child separately; never implement a child before its own approval.${conversationHint(size)}`;
}

/**
 * The plan-thread contract. Vibe's toolset has no `task`, so exploration goes to `viboard_spawn`
 * workers; the marker plumbing stays for a host that exposes `task` again.
 */
export function formatPlanPrompt(threads: readonly Thread[]): string {
  const lines = [
    "<system-reminder>",
    `ViBoard plan thread(s): ${threads.map(thread => `${thread.id} (${thread.planPath}, ${thread.planStage ?? "drafting"})`).join("; ")}.`,
    "- The plan's drafting worker is read-only and answers only about the plan; other threads, workers, and changes continue normally. Never steer it into unrelated work.",
    `- ${PLAN_FORM_SENTENCE}`,
    "- Brief a `plan-drafter` worker with `viboard_spawn` (`agent` \"plan-drafter\") and `[ViBoard plan <id> <slug>]` to write local://<slug>-plan.md (research, exact files and symbols, ordered steps, Verification, Assumptions, no repo edits); it may spawn read-only `plan-scouter` workers for multi-subsystem survey. Verify its critical claims, then call viboard_propose with the thread — it reads the file as it stands.",
    "- Pass the plan's open questions to propose as `query`; their answers arrive as a refine pass, so update the brief and re-propose. Never implement before the operator approves; a pending review is never approval.",
    "- A propose may come back split into child plan threads: draft and propose each child separately.",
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
      return "approved: implement it, then call viboard_close when the work lands; ctrl-r closes directly, otherwise the operator confirms";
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
  const byStage = new Map<string, string[]>();
  for (const thread of threads) {
    const stage = thread.planStage ?? "drafting";
    const label = `${thread.id} ("${sanitizeText(thread.title)}", ${thread.planPath ?? "no plan file"})`;
    byStage.set(stage, [...(byStage.get(stage) ?? []), label]);
  }
  const list = [...byStage]
    .map(([stage, labels]) => `${stage}: ${labels.join(", ")} — ${planDuty(stage as PlanStage)}`)
    .join("; ");
  return `<system-reminder>\n${PLAN_GATE_MARKER} ${list}. ${PLAN_FORM_SENTENCE} Other threads and unrelated work continue normally.\n</system-reminder>`;
}

/** Stage in a tool result, so a stale "still drafting" or "in review" assumption is visible. */
export function planStageNote(thread: Thread | undefined): string | undefined {
  if (!thread || thread.kind !== "plan") return undefined;
  switch (thread.planStage ?? "drafting") {
    case "review":
      return "Plan stage: review — waiting on the operator; do not implement.";
    case "approved":
      return `Plan stage: approved — implement it, then call \`viboard_close\` on thread ${thread.id} (direct after ctrl-r, otherwise the operator confirms).`;
    default:
      return "Plan stage: drafting — not proposed yet; keep working and propose when ready.";
  }
}

/**
 * The board's own plan offer: a topic that has grown into planning-sized work is offered a plan
 * thread. The plugin posts this form, not the director, so the offer costs no turn; the offer and
 * its answer rows are the only durable record either way.
 */
export const PLAN_OFFER_MIN_MESSAGES = 10;
export const PLAN_OFFER_MIN_OPERATOR = 4;
/** Messages that must arrive after an offer before the same thread may be offered again. */
export const PLAN_OFFER_REGROWTH = 6;
export const PLAN_OFFER_TRANSCRIPT_MAX = 8_000;
/** The form control whose presence marks an offer, for the answer path and for re-offer detection. */
export const PLAN_OFFER_FIELD = "plan_offer";
const PLAN_OFFER_TRANSCRIPT_ROW_MAX = 700;

export const PLAN_OFFER_TEXT =
  "This conversation has grown into a planning job. Move it into a plan thread? The history comes with it, and the plan needs your decision before anything is implemented.";

export type PlanOfferChoice = "move" | "keep";

/** One radio group; `keep` is preselected so Enter on the form never moves a conversation by accident. */
export function planOfferHtml(): string {
  return `<form>
  <p>Move this conversation into a plan thread?</p>
  <label><input type="radio" name="${PLAN_OFFER_FIELD}" value="move"> Move it into a plan thread</label>
  <label><input type="radio" name="${PLAN_OFFER_FIELD}" value="keep" checked> Keep talking here</label>
</form>`;
}

/** Whether this form HTML is a plan offer, i.e. it names the offer field. */
export function isPlanOfferForm(html: string | undefined): boolean {
  return html !== undefined && new RegExp(`\\bname\\s*=\\s*["']?${PLAN_OFFER_FIELD}\\b`, "i").test(html);
}

/** The answer this form accepts; anything else is a refusal the caller reports without state change. */
export function planOfferChoice(data: Record<string, unknown>): PlanOfferChoice | undefined {
  const value = data[PLAN_OFFER_FIELD];
  return value === "move" || value === "keep" ? value : undefined;
}

/** Index of the newest offer form row or quiet-veto Decision row, or -1 when never offered. */
function lastPlanOfferMarker(thread: Thread): number {
  for (let index = thread.messages.length - 1; index >= 0; index -= 1) {
    const message = thread.messages[index]!;
    if (isPlanOfferForm(formHtml(message))) return index;
    if (message.author === "decision" && message.call === "plan-offer") return index;
  }
  return -1;
}

/**
 * Whether a thread is worth offering a plan: an open topic with no active form, enough conversation
 * rows and operator messages, and either never offered or grown past the regrowth window. Pure, so
 * the heuristic stays testable and costs nothing when no candidate exists.
 */
export function planOfferCandidate(thread: Thread): boolean {
  if (thread.status !== "open" || thread.kind !== "topic") return false;
  if (activeFormMessage(thread) !== undefined) return false;
  const conversation = thread.messages.filter(message => message.author !== "decision");
  const conversational = conversation.filter(message => message.notice === undefined);
  if (conversational.length < PLAN_OFFER_MIN_MESSAGES) return false;
  // A `create` topic opens on its title row: a label, not something the operator said.
  const openingIsTitle = conversation[0]?.author === "operator";
  let operators = 0;
  conversation.forEach((message, index) => {
    if (message.author !== "operator" || message.notice !== undefined) return;
    if (index === 0 && openingIsTitle) return;
    operators += 1;
  });
  if (operators < PLAN_OFFER_MIN_OPERATOR) return false;
  const offered = lastPlanOfferMarker(thread);
  if (offered < 0) return true;
  let regrowth = 0;
  for (let index = offered + 1; index < thread.messages.length; index += 1) {
    if (thread.messages[index]!.author !== "decision") regrowth += 1;
  }
  return regrowth >= PLAN_OFFER_REGROWTH;
}

/** A bounded newest-first slice of the conversation for the judge, oldest first in the reply. */
export function planOfferTranscript(thread: Thread): string {
  const rows: string[] = [];
  let budget = PLAN_OFFER_TRANSCRIPT_MAX;
  for (let index = thread.messages.length - 1; index >= 0 && budget > 0; index -= 1) {
    const message = thread.messages[index]!;
    if (message.notice !== undefined || isActorNote(message)) continue;
    const body = messageText(message).replace(/\s+/g, " ").trim();
    const form = formHtml(message) === undefined ? "" : " [form]";
    const row = `${authorLabel(message.author)}:${body === "" ? "" : ` ${body}`}${form}`;
    if (rows.length > 0) {
      budget -= 1; // the joined newline is part of the bound
      if (budget <= 0) break;
    }
    const capped =
      row.length > PLAN_OFFER_TRANSCRIPT_ROW_MAX ? `${row.slice(0, PLAN_OFFER_TRANSCRIPT_ROW_MAX)}…` : row;
    const kept = capped.length > budget ? `${capped.slice(0, Math.max(0, budget - 1))}…` : capped;
    budget -= kept.length;
    rows.push(kept);
  }
  return rows.reverse().join("\n");
}

/** The delivered directive after an accepted offer; the row the operator's answer stores is this text. */
export function formatPromoteReply(threadId: string, planPath: string): string {
  return `Plan file: ${planPath}\n\nThe operator moved this conversation into a plan thread. Draft the plan from this conversation — use \`viboard_read\` on thread ${threadId} if you need the transcript. Ask remaining preference questions as forms in this thread, then have a \`plan-drafter\` worker write the plan to its file and call \`viboard_propose\` with the thread. Do not implement the plan before the operator approves it; a pending review is never approval.`;
}

// ── Workspace isolation ────────────────────────────────────────────────────
// A plan's workers may research and write local:// plan files, but the working
// tree stays closed until the operator approves. These helpers are pure so the
// matcher and path guard can be tested without a host or a board.

export interface PlanGatePlan {
  id: string;
  slug: string;
  title: string;
  planPath: string;
  resolvedPlanPath?: string;
}

export interface PlanGateRun {
  runId: string;
  threadId: string;
  parentRunId?: string;
}

export interface PlanGateSnapshot {
  plans: PlanGatePlan[];
  localRoot: string;
  runs: PlanGateRun[];
  /** Main's vibe-mode state at publish; a worker latches it on turn 1 to pick its prompt. */
  vibe?: boolean;
}

export const PLAN_GATE_GLOBAL_KEY = Symbol.for("omp-viboard.plan-gate");
export const PLAN_GATE_CHANNEL = "omp-viboard:plan-gate";
export const PLAN_GATE_QUERY = "omp-viboard:plan-gate-query";
export const PLAN_GATE_BIND = "omp-viboard:bind";
export const PLAN_GATE_BLOCK = "omp-viboard:gate-block";

const THREAD_MARKER = /\[ViBoard thread (t\d+)(?: task ([A-Za-z0-9_-]+))?\]/;

/** The board thread a brief names with `[ViBoard thread tN]` (an optional `task <tag>` rides along). */
export function matchThreadMarker(text: string): string | undefined {
  return THREAD_MARKER.exec(text)?.[1];
}

/** The task tag a brief binds with `[ViBoard thread tN task <tag>]`, normalized to `task-<slug>`. */
export function matchTaskMarker(text: string): string | undefined {
  const raw = THREAD_MARKER.exec(text)?.[2];
  if (raw === undefined) return undefined;
  const slug = raw
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slug === "" || slug === "task") return undefined;
  return slug.startsWith("task-") ? slug : `task-${slug}`;
}

/** Remove ViBoard plan and thread markers from a spawn brief, leaving the prose around them. */
export function stripBriefMarkers(brief: string): string {
  return brief
    .replace(new RegExp(MARKER.source, "g"), " ")
    .replace(new RegExp(THREAD_MARKER.source, "g"), " ");
}

/** `token` appears with no identifier character touching either end. */
function containsBoundedToken(text: string, token: string): boolean {
  const identifier = /^[A-Za-z0-9_-]$/;
  let from = 0;
  for (;;) {
    const at = text.indexOf(token, from);
    if (at < 0) return false;
    const before = at === 0 ? "" : (text[at - 1] ?? "");
    const after = text[at + token.length] ?? "";
    if (!identifier.test(before) && !identifier.test(after)) return true;
    from = at + 1;
  }
}

/**
 * Which unapproved plan a piece of text is working on: an explicit thread marker wins, then the
 * plan file path, a slug of at least four characters at a token boundary, or the exact title.
 */
export function matchPlanAdjacency(text: string, plans: readonly PlanGatePlan[]): PlanGatePlan | undefined {
  const marked = matchPlanMarker(text)?.threadId ?? matchThreadMarker(text);
  if (marked !== undefined) {
    const plan = plans.find(candidate => candidate.id === marked);
    if (plan !== undefined) return plan;
  }
  for (const plan of plans) {
    if (plan.planPath !== "" && text.includes(plan.planPath)) return plan;
    if (plan.resolvedPlanPath !== undefined && text.includes(plan.resolvedPlanPath)) return plan;
    if (plan.slug.length >= 4 && containsBoundedToken(text, plan.slug)) return plan;
    const title = plan.title.trim();
    if (title.length >= 4 && containsBoundedToken(text.toLowerCase(), title.toLowerCase())) return plan;
  }
  return undefined;
}

export type PlanGateWriteKind = "write" | "move" | "delete";

export interface PlanGateWrite {
  path: string;
  kind: PlanGateWriteKind;
}

function stringField(value: unknown, key: string): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const text = Reflect.get(value, key);
  return typeof text === "string" && text !== "" ? text : undefined;
}

function arrayField(value: unknown, key: string): unknown[] {
  if (typeof value !== "object" || value === null) return [];
  const list = Reflect.get(value, key);
  return Array.isArray(list) ? list : [];
}

function stringList(value: unknown, key: string): string[] {
  const list = arrayField(value, key);
  return list.filter((item): item is string => typeof item === "string" && item !== "");
}

/** A `[path#TAG]` (or legacy `¶path#TAG`) hashline header's path, with quotes removed. */
function hashlineHeaderPath(line: string): string | undefined {
  let body: string | undefined;
  const trimmed = line.trimEnd();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    body = trimmed.slice(1, -1);
  } else {
    const legacy = trimmed.trimStart();
    if (legacy.startsWith("¶")) body = legacy.replace(/^¶+/, "");
  }
  if (body === undefined) return undefined;
  const tag = /#[0-9a-fA-F]{4}$/.exec(body);
  if (tag === null) return undefined;
  const raw = body.slice(0, tag.index).trim();
  if (raw.length < 2) return raw.length > 0 ? raw : undefined;
  const first = raw[0];
  const last = raw[raw.length - 1];
  return (first === '"' || first === "'") && first === last ? raw.slice(1, -1) : raw;
}

/** Paths in a freeform edit payload: hashline headers plus file-level REM/MV and apply_patch rows. */
function patchPaths(input: string): PlanGateWrite[] {
  const writes: PlanGateWrite[] = [];
  let current: string | undefined;
  for (const rawLine of input.split("\n")) {
    const line = rawLine.trimEnd();
    const header = hashlineHeaderPath(line);
    if (header !== undefined) {
      current = header;
      writes.push({ path: header, kind: "write" });
      continue;
    }
    const trimmed = line.trim();
    if (current !== undefined) {
      if (trimmed === "REM") writes.push({ path: current, kind: "delete" });
      else if (trimmed.startsWith("MV ")) writes.push({ path: trimmed.slice(3).trim(), kind: "move" });
    }
    const file = /^\*\*\* (?:Update|Add|Delete) File: (.+)$/.exec(trimmed);
    if (file !== null) writes.push({ path: file[1]!.trim(), kind: "write" });
    const move = /^\*\*\* Move to: (.+)$/.exec(trimmed);
    if (move !== null) writes.push({ path: move[1]!.trim(), kind: "move" });
  }
  return writes.filter(write => write.path !== "");
}

/** Command tools: a call names no target the gate can prove inside local://. */
export const PLAN_GATE_SHELL_TOOLS: Readonly<Record<string, true>> = {
  bash: true,
  eval: true,
  python: true, // defensive alias: this host exposes Python through eval's language field
};

export type PlanGateToolKind = "write" | "command";

/** Target-naming writers, or command tools whose writes cannot be proved. */
export function planGateToolKind(toolName: string): PlanGateToolKind | undefined {
  if (toolName === "edit" || toolName === "write" || toolName === "ast_edit") return "write";
  if (PLAN_GATE_SHELL_TOOLS[toolName] === true) return "command";
  return undefined;
}

/**
 * The paths a mutating tool call would touch, including rename destinations and deletes.
 * `undefined` for tools this gate does not police; an empty list means the call named no
 * explicit target (which the gate refuses rather than assuming the working directory).
 */
export function planGateWrites(toolName: string, input: unknown): PlanGateWrite[] | undefined {
  if (toolName === "write") {
    const target = stringField(input, "path");
    return target === undefined ? [] : [{ path: target, kind: "write" }];
  }
  if (toolName === "ast_edit") {
    return stringList(input, "paths").map(target => ({ path: target, kind: "write" as const }));
  }
  if (toolName !== "edit") return undefined;
  const writes: PlanGateWrite[] = [];
  const source = stringField(input, "path");
  if (source !== undefined) writes.push({ path: source, kind: "write" });
  for (const target of stringList(input, "paths")) writes.push({ path: target, kind: "write" });
  const move = stringField(input, "move") ?? stringField(input, "rename");
  if (move !== undefined) writes.push({ path: move, kind: "move" });
  for (const edit of arrayField(input, "edits")) {
    const rename = stringField(edit, "rename") ?? stringField(edit, "move");
    if (rename !== undefined) writes.push({ path: rename, kind: "move" });
    const op = stringField(edit, "op");
    if (op === "delete" || op === "remove") {
      const target = stringField(edit, "path") ?? source;
      if (target !== undefined) writes.push({ path: target, kind: "delete" });
    }
  }
  const raw = stringField(input, "input") ?? stringField(input, "_input");
  if (raw !== undefined) writes.push(...patchPaths(raw));
  return writes;
}

/**
 * A `write` tool call whose only target is a direct `agent://<id>` peer-message URL over omp's
 * IRC bus (`?progress` allowed). The host routes those through its protocol handler before any
 * file write, while `/model` and `/effort` control subpaths and other `/path` or `?query`
 * suffixes stay gated. `edit` refuses the immutable scheme, so only `write` can carry a message;
 * other schemes and tools remain filesystem-gated.
 */
export function planGateMessageWrite(toolName: string, writes: readonly PlanGateWrite[]): boolean {
  return (
    toolName === "write" &&
    writes.length > 0 &&
    writes.every(write => write.kind === "write" && isPeerMessageTarget(write.path))
  );
}

function isPeerMessageTarget(target: string): boolean {
  if (!target.toLowerCase().startsWith("agent://")) return false;
  const rest = target.slice("agent://".length);
  const query = rest.indexOf("?");
  const recipient = query === -1 ? rest : rest.slice(0, query);
  if (recipient === "" || recipient.includes("/") || recipient.includes("#")) return false;
  return query === -1 || rest.slice(query + 1) === "progress";
}

function isWithin(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

const MAX_SYMLINK_HOPS = 16;

// Backslash separates components only on Windows; on POSIX it is an ordinary name character.
function pathSeparatorPattern(): RegExp {
  if (path.sep === "\\") return /[\\/]/;
  return /\//;
}

const PATH_SEPARATORS = pathSeparatorPattern();

function pathSegments(value: string): string[] {
  return value.split(PATH_SEPARATORS).filter(segment => segment !== "" && segment !== ".");
}

/**
 * The real path of `target`, including a missing leaf, resolved one component at a time so a
 * symlink expands before any `..` that follows it: lexical normalization would let
 * `root/link/../victim` pose as `root/victim`. A dangling symlink follows its own target so a
 * write cannot leave the sandbox through it. Undefined means containment cannot be proved.
 */
function resolvedRealPath(target: string): string | undefined {
  let absolute = target;
  if (!path.isAbsolute(target)) absolute = `${process.cwd()}${path.sep}${target}`;
  const root = path.parse(absolute).root;
  if (root === "") return undefined;
  let queue = pathSegments(absolute.slice(root.length));
  let current = root;
  let hops = 0;
  while (queue.length > 0) {
    const segment = queue.shift()!;
    if (segment === "..") {
      current = path.dirname(current); // clamps at the root
      continue;
    }
    const next = path.join(current, segment);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(next);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return undefined;
      current = next; // missing component: carry the tail lexically
      continue;
    }
    if (!stat.isSymbolicLink()) {
      current = next;
      continue;
    }
    if (hops >= MAX_SYMLINK_HOPS) return undefined;
    hops += 1;
    let link: string;
    try {
      link = fs.readlinkSync(next);
    } catch {
      return undefined;
    }
    let resolved = link;
    if (!path.isAbsolute(link)) {
      if (current === root) resolved = `${root}${link}`;
      else resolved = `${current}${path.sep}${link}`;
    }
    const linkRoot = path.parse(resolved).root;
    if (linkRoot === "") return undefined;
    queue = [...pathSegments(resolved.slice(linkRoot.length)), ...queue];
    current = linkRoot;
  }
  return current;
}

/**
 * Whether `target` is inside `localRoot`, lexically and after expanding symlink components one at
 * a time before any `..` that follows them, so a link pointing out of the sandbox cannot carry a
 * write with it. A missing tail stays lexical, and a path that cannot be resolved (a loop, too
 * many hops, or an unreadable component) fails closed. A relative target resolves against
 * `process.cwd()`. A root that does not exist yet is a pure lexical check, which keeps synthetic
 * unit-test paths cheap.
 */
export function pathInsideLocalRoot(target: string, localRoot: string): boolean {
  const root = path.resolve(localRoot);
  const proposed = path.resolve(target);
  if (!isWithin(proposed, root)) return false;
  try {
    if (!fs.existsSync(root)) return true;
    const realTarget = resolvedRealPath(target);
    return realTarget !== undefined && isWithin(realTarget, fs.realpathSync(root));
  } catch {
    return false;
  }
}

/** The neutral refusal a bound worker sees instead of a working-tree write. */
export function planGateRefusal(plan: { id: string; slug?: string }, options: { shellTools?: boolean } = {}): string {
  const slug = plan.slug === undefined || plan.slug === "" ? "" : ` (${plan.slug})`;
  const name = plan.id === "" || plan.id === "?" ? "this plan" : `plan ${plan.id}${slug}`;
  const commands = options.shellTools === false ? "" : " or run command tools (bash, eval, python)";
  return `ViBoard: ${name} is not approved yet, so this worker is restricted to research and local:// plan files. Do not edit working-tree files${commands}; report back to the director to propose the plan and wait for operator approval.`;
}

export function isPlanGateSnapshot(value: unknown): value is PlanGateSnapshot {
  if (typeof value !== "object" || value === null) return false;
  const plans = Reflect.get(value, "plans");
  const runs = Reflect.get(value, "runs");
  const vibe = Reflect.get(value, "vibe");
  return (
    Array.isArray(plans) &&
    Array.isArray(runs) &&
    typeof Reflect.get(value, "localRoot") === "string" &&
    (vibe === undefined || typeof vibe === "boolean")
  );
}

