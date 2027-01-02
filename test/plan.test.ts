import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  PLAN_CHOICES,
  PLAN_FORM_SENTENCE,
  PLAN_GATE_MARKER,
  PLAN_GATE_SENTENCE,
  PLAN_GATE_WORKER_SENTENCE,
  PLAN_OFFER_MIN_MESSAGES,
  PLAN_OFFER_MIN_OPERATOR,
  PLAN_OFFER_REGROWTH,
  PLAN_OFFER_TEXT,
  PLAN_OFFER_TRANSCRIPT_MAX,
  PLAN_PROMPT_MARKER,
  PLAN_SOFT_TARGET,
  formatDecisionReply,
  formatPlanPrompt,
  formatPromoteReply,
  formatQueryRefineReply,
  formatSplitResult,
  isPlanOfferForm,
  MIN_QUERY_LENGTH,
  matchPlanAdjacency,
  matchPlanMarker,
  matchThreadMarker,
  normalizePlanQuery,
  parsePlanParts,
  planAsksQuestion,
  planChoiceHtml,
  pathInsideLocalRoot,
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
} from "../src/plan";
import {
  MAX_HTML,
  MAX_PLAN_PARTS,
  MAX_PLAN_QUERIES,
  MAX_QUERY_LENGTH,
  MAX_TITLE,
  normalizeHtml,
  PLAN_DECISIONS,
  type Message,
  type SplitPart,
  type Thread,
} from "../src/state";

function planThread(id: string, stage: "drafting" | "review" | "approved"): Thread {
  return {
    id,
    title: "Auth refresh",
    status: "open",
    createdAt: 1,
    messages: [],
    kind: "plan",
    planPath: "local://auth-refresh-plan.md",
    planStage: stage,
  };
}

describe("plan subject", () => {
  test("takes the first sentence and keeps its terminator", () => {
    expect(planSubject("First sentence! Second sentence? Third.")).toBe("First sentence!");
    expect(planSubject("end with a question?")).toBe("end with a question?");
  });

  test("a terminator inside a word is not a sentence end", () => {
    expect(planSubject("3.5 seconds then. Next.")).toBe("3.5 seconds then.");
  });

  test("a brief with no terminator keeps its whole text", () => {
    expect(planSubject("one line without any terminator at all")).toBe("one line without any terminator at all");
  });

  test("collapses newlines, tabs, CRLF, and runs of spaces", () => {
    expect(planSubject("tabs\tand   spaces\r\n\r\nnewline")).toBe("tabs and spaces newline");
    expect(planSubject("first line\nsecond line")).toBe("first line second line");
  });

  test("empty and whitespace-only briefs have no subject", () => {
    expect(planSubject("")).toBe("");
    expect(planSubject(" \n\t\r\n ")).toBe("");
  });

  test("preserves special characters", () => {
    expect(planSubject('Fix "quoted" `input` → parse. Then more.')).toBe('Fix "quoted" `input` → parse.');
  });

  test("caps a long subject at a word boundary and never over MAX_TITLE", () => {
    const subject = planSubject(`${"word ".repeat(40)}tail.`);
    expect(subject.length).toBeLessThanOrEqual(MAX_TITLE);
    expect(subject.endsWith("word")).toBe(true);
    expect(subject.startsWith("word word")).toBe(true);
  });

  test("hard-cuts a long unbroken run at MAX_TITLE", () => {
    const subject = planSubject("a".repeat(MAX_TITLE * 2));
    expect(subject).toBe("a".repeat(MAX_TITLE));
  });
});

describe("plan form", () => {
  test("builds the three decisions and a feedback box", () => {
    expect(planChoiceHtml()).toBe(`<form>
  <label><input type="radio" name="decision" value="execute" checked> Execute the plan now</label>
  <label><input type="radio" name="decision" value="refine"> Refine the plan</label>
  <label><input type="radio" name="decision" value="save"> Save the plan and stop</label>
  <label>Feedback for refine <textarea name="feedback"></textarea></label>
</form>`);
    expect(normalizeHtml(planChoiceHtml()).ok).toBe(true);
  });

  test("lists every decision exactly once", () => {
    const html = planChoiceHtml();
    for (const decision of PLAN_DECISIONS) expect(html.split(`value="${decision}"`)).toHaveLength(2);
    expect(html.length).toBeLessThan(MAX_HTML);
  });
});

describe("decision replies", () => {
  test("each decision starts with the plan file and carries its instruction", () => {
    for (const decision of PLAN_DECISIONS) {
      const text = formatDecisionReply("t3", "local://x-plan.md", decision, "tighten step 2");
      expect(text.startsWith("Plan file: local://x-plan.md\n\n")).toBe(true);
      expect(text).not.toContain("undefined");
    }
    expect(formatDecisionReply("t3", "local://x-plan.md", "refine", "tighten step 2")).toContain(
      "Feedback: tighten step 2",
    );
    expect(formatDecisionReply("t3", "local://x-plan.md", "refine", "tighten step 2")).toContain(
      "call viboard_propose again on thread t3",
    );
    expect(formatDecisionReply("t3", "local://x-plan.md", "refine", "tighten step 2")).toContain("Do not implement yet.");
    expect(formatDecisionReply("t3", "local://x-plan.md", "save", "")).toContain("Do not implement it now.");
  });

  test("an approved decision names the thread to close, and save stays silent about it", () => {
    const text = formatDecisionReply("t3", "local://x-plan.md", "execute", "");
    expect(text).toContain("call `viboard_close` on thread t3");
    expect(text).toContain("a ctrl-r review request closes directly, otherwise the operator confirms");
    expect(formatDecisionReply("t3", "local://x-plan.md", "execute", "")).toContain("Do not re-plan.");
    expect(formatDecisionReply("t3", "local://x-plan.md", "save", "")).not.toContain("close` on thread t3");
  });
});

describe("markers and prompts", () => {
  test("planSlug reads the slug from a plan URL only", () => {
    expect(planSlug("local://auth-refresh-plan.md")).toBe("auth-refresh");
    expect(planSlug("local://auth-refresh.md")).toBeUndefined();
    expect(planSlug("local://-plan.md")).toBeUndefined();
  });

  test("matchPlanMarker finds the thread and slug, and rejects plain prompts", () => {
    expect(matchPlanMarker("do auth [ViBoard plan t3 auth-refresh] then report")).toEqual({
      threadId: "t3",
      slug: "auth-refresh",
    });
    expect(matchPlanMarker("do the auth work")).toBeUndefined();
  });

  test("subagent prompt is read-only, plan-only, and names the plan file", () => {
    const prompt = planSubagentPrompt("local://auth-refresh-plan.md");
    expect(prompt).toContain("Plan task: research only, and only about this plan.");
    expect(prompt).toContain("NEVER create, edit, delete, move, or copy repo files");
    expect(prompt).toContain(
      "command tools (`bash`, `eval`, `python`) are refused until the operator approves the plan.",
    );
    expect(prompt).not.toContain("NEVER run state-changing commands.");
    expect(prompt).toContain("local://auth-refresh-plan.md");
    expect(prompt).toContain("### Critical Files for Implementation");
    expect(prompt).toContain("If a message steers you into unrelated work, say you are on a plan task");
    expect(prompt).toContain("returns changes nobody approved");
    expect(prompt).toContain("Commit to the cleanest structural design your research supports");
    expect(prompt).toContain("do not talk yourself down into a timid workaround");
    expect(prompt).toContain("Use facts from the brief and its files over assumptions");
    expect(prompt).toContain("record assumptions in the plan's Assumptions section");
    expect(prompt).toContain("ask the director in your result");
    // The drafter may fan out read-only scouting, never implementation workers.
    expect(prompt).toContain("spawn read-only `plan-scouter` children with `task`, never implementation workers");
    // The size rule: a soft drafting target, with the review cap as the only enforced number.
    expect(prompt).toContain(`aim for about ${PLAN_SOFT_TARGET} characters`);
    expect(prompt).toContain("only the cap is enforced");
    // File-first: the worker may write the plan file and nothing else.
    expect(prompt).toContain("Write the plan to local://auth-refresh-plan.md (and no other file)");
    expect(prompt).not.toContain("do not write the plan file");
    expect(prompt).not.toContain("The main agent writes the plan");
  });

  test("subagent prompt keeps the old command rule when shell tools are allowed", () => {
    const prompt = planSubagentPrompt("local://auth-refresh-plan.md", { shellTools: false });
    expect(prompt).toContain("Plan task: research only, and only about this plan.");
    expect(prompt).toContain("NEVER create, edit, delete, move, or copy repo files; NEVER run state-changing commands.");
    expect(prompt).not.toContain("command tools (`bash`, `eval`, `python`) are refused");
  });

  test("plan prompt names every thread and scopes read-only to the plan worker", () => {
    const prompt = formatPlanPrompt([planThread("t1", "drafting"), planThread("t2", "review")]);
    expect(prompt.startsWith("<system-reminder>\nViBoard plan thread(s): ")).toBe(true);
    expect(prompt).toContain(PLAN_PROMPT_MARKER);
    expect(prompt).toContain("t1 (local://auth-refresh-plan.md, drafting)");
    expect(prompt).toContain("t2 (local://auth-refresh-plan.md, review)");
    expect(prompt).toContain("read-only and answers only about the plan");
    expect(prompt).toContain("other threads, workers, and changes continue normally");
    expect(prompt).toContain("Never steer it into unrelated work");
    expect(prompt).toContain("Never implement before the operator approves");
    expect(prompt).toContain("a pending review is never approval");
    expect(prompt).toContain("Brief a `plan-drafter` worker with `viboard_spawn`");
    expect(prompt).toContain("read-only `plan-scouter` workers");
    expect(prompt).not.toContain("vibe_spawn");
    expect(prompt).not.toContain("vibe worker");
    expect(prompt).not.toContain("vb_");
    expect(prompt).toContain("call viboard_propose with the thread");
    expect(prompt).toContain("A propose may come back split into child plan threads");
    expect(prompt).toContain(`- ${PLAN_FORM_SENTENCE}`);
    expect(prompt).toContain("update the brief and re-propose");
    // The spend marker is how a worker's cost reaches its card.
    expect(prompt).toContain("`[ViBoard plan <id> <slug>]`");
    // The plan gate is scoped to the plan worker, never a session-wide freeze.
    expect(prompt).not.toContain("keep the repo read-only");
    expect(prompt).not.toContain("keep the repository read-only");
    // No `task` tool in vibe: neither the marker recipe nor an agent roster belongs in the prompt.
    expect(prompt).not.toContain("[ViBoard plan t1");
    expect(prompt).not.toContain("Available agents for research");
    expect(prompt.endsWith("</system-reminder>")).toBe(true);
  });

  test("the gate names the drafting thread, its stage, and the propose step", () => {
    const gate = planGate([planThread("t1", "drafting")]);
    expect(gate).toBe(
      `<system-reminder>\n${PLAN_GATE_MARKER} drafting: t1 ("Auth refresh", local://auth-refresh-plan.md) — drafting: not proposed yet; ${PLAN_GATE_WORKER_SENTENCE}; ${PLAN_GATE_SENTENCE}. ${PLAN_FORM_SENTENCE} Other threads and unrelated work continue normally.\n</system-reminder>`,
    );
    expect(gate).toContain("do not implement the plan");
    expect(gate).toContain("do not schedule its implementation");
    expect(gate).toContain("waiting on the operator's answer");
    expect(gate).toContain("do not propose or implement it until it is answered");
    expect(gate).toContain("call viboard_propose with the thread");
    expect(gate).toContain("the operator decides from the review form");
    // The explicit spawn/steer sentence covers both unapproved stages.
    expect(gate).toContain("do not spawn or steer implementation workers");
    expect(gate).toContain("drafting means not proposed yet, review means decision pending");
    expect(gate).toContain("Other threads and unrelated work continue normally");
  });

  test("the gate names each stage's duty and costs nothing without a plan thread", () => {
    expect(planGate([])).toBeUndefined();
    const gate = planGate([
      planThread("t1", "drafting"),
      planThread("t2", "review"),
      planThread("t3", "approved"),
    ])!;
    expect(gate.match(/^<system-reminder>$/gm)).toHaveLength(1);
    expect(gate).toContain("t1 (");
    expect(gate).toContain("drafting: not proposed yet");
    expect(gate).toContain("t2 (");
    expect(gate).toContain(`review: waiting on the operator's decision; ${PLAN_GATE_WORKER_SENTENCE}`);
    expect(gate).toContain("t3 (");
    expect(gate).toContain("approved: implement it, then call viboard_close when the work lands; ctrl-r closes directly");
    // Drafting and review carry the spawn/steer sentence; the approved thread does not.
    expect(gate.match(/do not spawn or steer implementation workers/g)).toHaveLength(2);
    // A title cannot smuggle terminal escapes into the prompt.
    const dirty = { ...planThread("t3", "drafting"), title: "auth\x1b[31m refresh" };
    expect(planGate([dirty])).not.toContain("\x1b[31m");
  });

  test("the stage note tells drafting, review, and approved apart", () => {
    expect(planStageNote(planThread("t1", "drafting"))).toBe(
      "Plan stage: drafting — not proposed yet; keep working and propose when ready.",
    );
    expect(planStageNote(planThread("t1", "review"))).toContain("Plan stage: review");
    expect(planStageNote(planThread("t1", "review"))).toContain("do not implement");
    expect(planStageNote(planThread("t1", "approved"))).toBe(
      "Plan stage: approved — implement it, then call `viboard_close` on thread t1 (direct after ctrl-r, otherwise the operator confirms).",
    );
    // A legacy plan event without a stage is drafting; any other kind carries no stage.
    const { planStage: _stage, ...legacy } = planThread("t1", "drafting");
    expect(planStageNote(legacy as Thread)).toContain("Plan stage: drafting");
    expect(planStageNote({ ...planThread("t1", "drafting"), kind: "topic" })).toBeUndefined();
    expect(planStageNote(undefined)).toBeUndefined();
  });
});

/** A topic built straight from message fixtures: the offer heuristic is pure over this shape. */
function topicThread(messages: Message[]): Thread {
  return { id: "t1", title: "Auth refresh", status: "open", createdAt: 1, messages, kind: "topic" };
}

function said(author: "director" | "operator", text: string, at: number): Message {
  return { author, text, at };
}

function decided(text: string, at: number, call: Message["call"] = "await"): Message {
  return { author: "decision", text, at, call };
}

describe("plan offer", () => {
  test("the offer form is one plan_offer radio group with keep preselected and validates", () => {
    const html = planOfferHtml();
    expect(html).toBe(`<form>
  <p>Move this conversation into a plan thread?</p>
  <label><input type="radio" name="plan_offer" value="move"> Move it into a plan thread</label>
  <label><input type="radio" name="plan_offer" value="keep" checked> Keep talking here</label>
</form>`);
    expect(normalizeHtml(html).ok).toBe(true);
    expect(html.length).toBeLessThan(MAX_HTML);
    expect(isPlanOfferForm(html)).toBe(true);
    expect(isPlanOfferForm(planChoiceHtml())).toBe(false);
    expect(isPlanOfferForm(undefined)).toBe(false);
    expect(planOfferChoice({ plan_offer: "move" })).toBe("move");
    expect(planOfferChoice({ plan_offer: "keep" })).toBe("keep");
    for (const value of ["", "yes", 3, undefined]) expect(planOfferChoice({ plan_offer: value })).toBeUndefined();
    expect(PLAN_OFFER_TEXT).toContain("Move it into a plan thread?");
    expect(PLAN_OFFER_TEXT).toContain("before anything is implemented");
  });

  test("the offer heuristic starts at ten messages and four operator messages", () => {
    const rows = (...authors: Array<"d" | "o">): Thread =>
      topicThread(authors.map((author, at) => said(author === "o" ? "operator" : "director", `row ${at}`, at)));
    // 5 operator rows over 9 conversational rows: the total is one short.
    expect(planOfferCandidate(rows("d", "o", "d", "o", "d", "o", "d", "o", "d"))).toBe(false);
    expect(planOfferCandidate(rows("d", "o", "d", "o", "d", "o", "d", "o", "d", "o"))).toBe(true);
    // 10 rows but only 3 operator messages: one operator short.
    expect(planOfferCandidate(rows("d", "o", "d", "d", "o", "d", "d", "o", "d", "d"))).toBe(false);
    expect(planOfferCandidate(rows("d", "o", "d", "d", "o", "d", "d", "o", "d", "o"))).toBe(true);
    // Only topics are offered, and only while open.
    expect(planOfferCandidate(planThread("t1", "drafting"))).toBe(false);
    expect(planOfferCandidate({ ...rows("d", "o", "d", "o", "d", "o", "d", "o", "d", "o"), status: "closed" })).toBe(false);
  });

  test("notice rows and the opening title do not count as operator messages", () => {
    const title = said("operator", "Auth refresh", 0);
    const notices: Message[] = [
      { author: "operator", text: "status update requested", at: 11, notice: "update" },
      { author: "director", text: "compacted", at: 12, notice: "compaction" },
    ];
    const threeOperators = topicThread([
      title,
      said("operator", "a", 1),
      said("operator", "b", 2),
      said("operator", "c", 3),
      ...Array.from({ length: 6 }, (_, at) => said("director", `d${at}`, 4 + at)),
      ...notices,
    ]);
    // 10 conversational rows, but only three operator rows beyond the opening title.
    expect(planOfferCandidate(threeOperators)).toBe(false);
    const fourOperators = topicThread([
      title,
      said("operator", "a", 1),
      said("operator", "b", 2),
      said("operator", "c", 3),
      said("operator", "d", 4),
      ...Array.from({ length: 5 }, (_, at) => said("director", `d${at}`, 5 + at)),
      ...notices,
    ]);
    expect(planOfferCandidate(fourOperators)).toBe(true);
  });

  test("an active form suppresses the offer and the thread regrows six messages after the last offer", () => {
    const offer: Message = { author: "director", text: PLAN_OFFER_TEXT, at: 100, html: planOfferHtml() };
    const answer: Message = { author: "operator", text: "User answers:\n{}", at: 101, data: { plan_offer: "keep" } };
    const rows = (count: number): Message[] =>
      Array.from({ length: count }, (_, at) =>
        said(at % 3 === 0 ? "operator" : "director", `row ${at}`, 200 + at),
      );
    // An answer after the form deactivates it; without one the thread waits on the operator.
    expect(planOfferCandidate(topicThread([...rows(10), offer]))).toBe(false);
    // Five messages after the offer (the answer plus four) are still inside the window.
    expect(planOfferCandidate(topicThread([...rows(10), offer, answer, ...rows(PLAN_OFFER_REGROWTH - 2)]))).toBe(
      false,
    );
    expect(planOfferCandidate(topicThread([...rows(10), offer, answer, ...rows(PLAN_OFFER_REGROWTH - 1)]))).toBe(true);
    expect(PLAN_OFFER_MIN_MESSAGES).toBe(10);
    expect(PLAN_OFFER_MIN_OPERATOR).toBe(4);
  });

  test("Decision rows never count as conversation or operator rows", () => {
    const conversation = (count: number): Message[] =>
      Array.from({ length: count }, (_, index) =>
        said(index < 4 ? "director" : "operator", `row ${index}`, index),
      );
    const decisions = Array.from({ length: 12 }, (_, index) =>
      decided(`decision ${index}`, 100 + index, index % 2 === 0 ? "await" : "plan-offer"),
    );
    expect(planOfferCandidate(topicThread([...conversation(9), ...decisions]))).toBe(false);
    expect(planOfferCandidate(topicThread([decided("await", 1, "await"), ...conversation(10)]))).toBe(true);
  });

  test("a quiet plan-offer veto holds until six non-decision rows arrive", () => {
    const base: Message[] = Array.from({ length: 10 }, (_, index) =>
      said(index < 4 ? "director" : "operator", `row ${index}`, index),
    );
    const veto = decided("Should this conversation become a plan (60%)? No (38%)", 100, "plan-offer");
    expect(planOfferCandidate(topicThread([...base, veto]))).toBe(false);
    // Other Decision rows never become markers or count as regrowth.
    expect(
      planOfferCandidate(
        topicThread([...base, decided("Does this reply stop for Operator input (70%)? Yes (70%)", 100, "await")]),
      ),
    ).toBe(true);
    const rows: Message[] = [...base, veto];
    for (let index = 0; index < 5; index += 1) rows.push(said("director", `grow ${index}`, 110 + index));
    for (let index = 0; index < 10; index += 1) rows.push(decided(`await ${index}`, 200 + index, "await"));
    expect(planOfferCandidate(topicThread(rows))).toBe(false);
    rows.push(said("operator", "sixth", 300));
    expect(planOfferCandidate(topicThread(rows))).toBe(true);
  });

  test("the offer transcript is bounded, newest first, and labels form rows", () => {
    const thread = topicThread([
      said("director", "first", 1),
      said("operator", "x".repeat(2_000), 2),
      { author: "director", text: "compacted", at: 3, notice: "compaction" },
      { author: "advisor", text: "advice", at: 4 },
      decided("Should this conversation become a plan (60%)? No (38%)", 5, "plan-offer"),
      { author: "director", text: PLAN_OFFER_TEXT, at: 6, html: planOfferHtml() },
      said("operator", "newest", 7),
    ]);
    const transcript = planOfferTranscript(thread);
    expect(transcript.endsWith("Operator: newest")).toBe(true);
    expect(transcript).toContain("[form]");
    expect(transcript).not.toContain("compacted");
    expect(transcript).not.toContain("advice");
    expect(transcript).not.toContain("Should this conversation become a plan");
    for (const row of transcript.split("\n")) expect(row.length).toBeLessThanOrEqual(701);
    // A long history keeps only the newest slice inside the budget.
    const many = Array.from({ length: 400 }, (_, at) => said("director", `row ${at} ${"y".repeat(200)}`, at));
    const bounded = planOfferTranscript(topicThread(many));
    expect(bounded.length).toBeLessThanOrEqual(PLAN_OFFER_TRANSCRIPT_MAX);
    expect(bounded).toContain("row 399");
    expect(bounded).not.toContain("row 0 y");
  });

  test("the promote directive names the file, propose, and the approval bar", () => {
    const text = formatPromoteReply("t1", "local://auth-refresh-plan.md");
    expect(text.startsWith("Plan file: local://auth-refresh-plan.md\n\n")).toBe(true);
    expect(text).toContain("moved this conversation into a plan thread");
    expect(text).toContain("`viboard_read` on thread t1");
    expect(text).toContain("have a `plan-drafter` worker write the plan to its file");
    expect(text).toContain("`viboard_propose`");
    expect(text).toContain("a pending review is never approval");
  });
});

describe("plan split", () => {
  const parts = [
    { title: "Token store", scope: "Move token storage behind the vault boundary." },
    { title: "Refresh API", scope: "Add the refresh endpoint on top of the store." },
  ];
  const json = JSON.stringify({ parts });

  test("parsePlanParts reads bare JSON, fenced JSON, and JSON around prose", () => {
    expect(parsePlanParts(json)).toEqual(parts);
    expect(parsePlanParts("```json\n" + json + "\n```")).toEqual(parts);
    expect(parsePlanParts(`Here are the parts:\n${json}\nDone.`)).toEqual(parts);
    // Sanitized and whitespace-collapsed before the parts leave the parser.
    expect(
      parsePlanParts(JSON.stringify({ parts: [{ title: "  Token\n store ", scope: " x " }, parts[1]] })),
    ).toEqual([{ title: "Token store", scope: "x" }, parts[1]!]);
  });

  test("parsePlanParts rejects counts, bad fields, and non-JSON", () => {
    const part = parts[0]!;
    const seven = Array.from({ length: MAX_PLAN_PARTS + 1 }, (_, index) => ({ ...part, title: `Part ${index}` }));
    const bad = [
      JSON.stringify({ parts: [part] }),
      JSON.stringify({ parts: seven }),
      JSON.stringify({ parts: [{ ...part, title: "" }, parts[1]] }),
      JSON.stringify({ parts: [{ ...part, title: "x".repeat(MAX_TITLE + 1) }, parts[1]] }),
      JSON.stringify({ parts: [{ ...part, scope: "" }, parts[1]] }),
      JSON.stringify({ parts: [{ title: 3, scope: "x" }, parts[1]] }),
      JSON.stringify([part, parts[1]]),
      "not json",
      "[]",
    ];
    for (const reply of bad) expect(parsePlanParts(reply)).toBeUndefined();
  });

  test("planSplitPrompt asks for only JSON and bounds the plan it reads", () => {
    const prompt = planSplitPrompt("Auth refresh", "PLAN BODY");
    expect(prompt.startsWith("<system-reminder>")).toBe(true);
    expect(prompt).toContain("Auth refresh");
    expect(prompt).toContain('Reply with ONLY JSON: {"parts":[{"title":"...","scope":"..."}]}');
    expect(prompt).toContain(`into 2-${MAX_PLAN_PARTS} child plans`);
    expect(prompt).toContain(`at most ${MAX_TITLE} characters`);
    expect(prompt).toContain("PLAN BODY");
    expect(prompt.endsWith("</system-reminder>")).toBe(true);
    expect(planSplitPrompt("x", "y".repeat(30_000))).not.toContain("y".repeat(17_000));
  });

  test("formatSplitResult names every child and the coordination duty", () => {
    const children: SplitPart[] = [
      { id: "t2", title: "Token store", path: "local://token-store-plan.md", scope: "store" },
      { id: "t3", title: "Refresh API", path: "local://refresh-api-plan.md", scope: "api" },
    ];
    expect(formatSplitResult("t1", children)).toBe(
      `Plan t1 was decomposed into 2 child plan threads: t2 "Token store" (local://token-store-plan.md); t3 "Refresh API" (local://refresh-api-plan.md). t1 is closed as decomposed; do not post or implement it. Brief one \`plan-drafter\` worker per child with \`viboard_spawn\` (\`agent\` "plan-drafter"), giving the holistic goal, that child's scope, its plan file and the sibling ids. The sibling drafting workers may coordinate over omp's IRC bus (\`write\` to \`agent://<id>\`) about the shared design; decide any disagreement yourself. Propose and review each child separately; never implement a child before its own approval.`,
    );
    expect(formatSplitResult("t1", children)).not.toContain("vibe_");
    expect(formatSplitResult("t1", children, { width: 90, height: 20 })).toContain(
      "Conversation size: 90 character columns × 20 visible rows",
    );
  });
});

describe("plan query", () => {
  test("the question form hides a refine decision and labels one textarea per question", () => {
    const html = planQuestionFormHtml(["Which border tone?", 'Keep "tables" & <mermaid>?']);
    expect(html).toBe(`<form>
  <input type="hidden" name="decision" value="refine">
  <label>Which border tone?<textarea name="q1" maxlength="1000"></textarea></label>
  <label>Keep &quot;tables&quot; &amp; &lt;mermaid&gt;?<textarea name="q2" maxlength="1000"></textarea></label>
  <label>Feedback for refine (optional) <textarea name="feedback" maxlength="4000"></textarea></label>
</form>`);
  });

  test("the refine reply pairs every question with its answer and names a blank one", () => {
    expect(
      formatQueryRefineReply(
        "t1",
        "local://auth-refresh-plan.md",
        ["Which border tone?", "Ship tables?"],
        ["Match the board.", ""],
        "Keep it small.",
      ),
    ).toBe(
      `Plan file: local://auth-refresh-plan.md

refine

Q: Which border tone?
A: Match the board.

Q: Ship tables?
A: (unanswered)

Feedback: Keep it small.

Update the plan file, answer or incorporate every Q/A above, then call viboard_propose again on thread t1. Do not implement yet.`,
    );
  });

  test("a blank feedback box renders as (none) in the refine reply", () => {
    expect(
      formatQueryRefineReply("t1", "local://auth-refresh-plan.md", ["Which border tone?"], ["Match the board."], ""),
    ).toBe(
      `Plan file: local://auth-refresh-plan.md

refine

Q: Which border tone?
A: Match the board.

Feedback: (none)

Update the plan file, answer or incorporate every Q/A above, then call viboard_propose again on thread t1. Do not implement yet.`,
    );
  });

  test("normalizePlanQuery trims, collapses, and enforces the caps", () => {
    expect(normalizePlanQuery(undefined)).toEqual({ ok: true, query: [] });
    expect(normalizePlanQuery([])).toEqual({ ok: true, query: [] });
    expect(normalizePlanQuery(["  Which \n tone should the form use?  "])).toEqual({
      ok: true,
      query: ["Which tone should the form use?"],
    });
    const six = Array.from({ length: MAX_PLAN_QUERIES }, (_, index) => `Question ${index + 1}: which tone?`);
    expect(normalizePlanQuery(six)).toEqual({ ok: true, query: six });
    const bad = [
      [...six, "One more question for the operator?"],
      [""],
      ["x".repeat(MAX_QUERY_LENGTH + 1)],
      [7],
      "not a list",
    ];
    for (const value of bad) expect(normalizePlanQuery(value).ok).toBe(false);
  });

  test("normalizePlanQuery refuses an entry too terse to stand alone", () => {
    expect(normalizePlanQuery(["creds"])).toEqual({
      ok: false,
      error: "ViBoard: query question 1 is too terse to stand alone; each question needs a context sentence plus the question itself. Nothing was written.",
      code: "query too terse",
    });
    expect(normalizePlanQuery(["x".repeat(MIN_QUERY_LENGTH - 1)]).ok).toBe(false);
    expect(normalizePlanQuery(["x".repeat(MIN_QUERY_LENGTH)])).toEqual({
      ok: true,
      query: ["x".repeat(MIN_QUERY_LENGTH)],
    });
    // A terse entry after a good one still refuses the whole list.
    const refused = normalizePlanQuery(["Which tone should the form use?", "creds"]);
    expect(refused).toMatchObject({ ok: false, code: "query too terse" });
  });

  test("planAsksQuestion catches wrapped questions and open-question sections", () => {
    expect(planAsksQuestion("# Plan\n\nShould the cache be invalidated?")).toBe(true);
    expect(planAsksQuestion("# Plan\n\n- Q1: keep the teaser, or drop it to a caption? (recommended: teaser)")).toBe(
      true,
    );
    expect(planAsksQuestion("# Plan\n\n## Assumptions and open questions\n\n1. Keep the border tone.\n")).toBe(true);
    expect(planAsksQuestion("# Plan\n\n```sh\ncurl 'http://x?y=1'\n```\n")).toBe(false);
    expect(planAsksQuestion("# Plan\n\n## Open questions\n\nNone.\n\n## Steps\n\n- Add refresh.\n")).toBe(false);
    expect(planAsksQuestion("# Plan\n\n## Steps\n\n1. Add refresh.\n")).toBe(false);
  });
});

describe("plan workspace isolation", () => {
  const plan: PlanGatePlan = {
    id: "t1",
    slug: "auth-refresh",
    title: "Auth refresh",
    planPath: "local://auth-refresh-plan.md",
    resolvedPlanPath: "/tmp/artifacts/local/auth-refresh-plan.md",
  };

  test("a marker, thread, plan file, slug, or title names the plan", () => {
    expect(matchThreadMarker("[ViBoard thread t7] work")).toBe("t7");
    expect(matchPlanAdjacency("[ViBoard plan t1 auth-refresh] research", [plan])).toBe(plan);
    expect(matchPlanAdjacency("[ViBoard thread t1] research", [plan])).toBe(plan);
    expect(matchPlanAdjacency("write local://auth-refresh-plan.md", [plan])).toBe(plan);
    expect(matchPlanAdjacency("the auth-refresh work", [plan])).toBe(plan);
    expect(matchPlanAdjacency("the Auth refresh work", [plan])).toBe(plan);
    expect(matchPlanAdjacency("auth-refreshing is not the same plan", [plan])).toBeUndefined();
    expect(matchPlanAdjacency("Auth refreshing is not the same plan", [plan])).toBeUndefined();
    expect(matchPlanAdjacency("t1", [plan])).toBeUndefined();
  });

  test("writes include edit paths, rename destinations, deletes, and every ast_edit path", () => {
    expect(planGateWrites("write", { path: "src/a.ts", content: "" })).toEqual([
      { path: "src/a.ts", kind: "write" },
    ]);
    expect(planGateWrites("write", { content: "" })).toEqual([]);
    expect(
      planGateWrites("edit", {
        path: "src/a.ts",
        edits: [{ old_string: "a", new_string: "b" }, { op: "delete" }],
        move: "src/b.ts",
      }),
    ).toEqual([
      { path: "src/a.ts", kind: "write" },
      { path: "src/b.ts", kind: "move" },
      { path: "src/a.ts", kind: "delete" },
    ]);
    expect(
      planGateWrites("edit", { input: "[src/a.ts#abcd]\nPUT 1\n+hello\nMV src/b.ts\n[src/c.ts#beef]\nREM" }),
    ).toEqual([
      { path: "src/a.ts", kind: "write" },
      { path: "src/b.ts", kind: "move" },
      { path: "src/c.ts", kind: "write" },
      { path: "src/c.ts", kind: "delete" },
    ]);
    expect(planGateWrites("ast_edit", { ops: [{ pat: "a", out: "b" }], paths: ["src/**/*.ts"] })).toEqual([
      { path: "src/**/*.ts", kind: "write" },
    ]);
    expect(planGateWrites("ast_edit", { ops: [{ pat: "a", out: "b" }] })).toEqual([]);
    expect(planGateWrites("read", { path: "src/a.ts" })).toBeUndefined();
  });

  test("only a write to an agent:// target is a peer message", () => {
    const messageWrite = (target: string): boolean =>
      planGateMessageWrite("write", planGateWrites("write", { path: target, content: "hi" })!);
    expect(messageWrite("agent://0-Peer")).toBe(true);
    expect(messageWrite("AGENT://0-Peer")).toBe(true);
    expect(messageWrite("agent://0-Peer?progress")).toBe(true);
    expect(messageWrite("AGENT://0-Peer?progress")).toBe(true);
    expect(messageWrite("agent://0-Peer/model")).toBe(false);
    expect(messageWrite("agent://0-Peer/effort")).toBe(false);
    expect(messageWrite("agent://0-Peer/notes")).toBe(false);
    expect(messageWrite("agent://0-Peer?json")).toBe(false);
    expect(messageWrite("agent://0-Peer?progress=1")).toBe(false);
    expect(messageWrite("agent://0-Peer#frag")).toBe(false);
    expect(messageWrite("agent://")).toBe(false);
    expect(planGateMessageWrite("write", planGateWrites("write", { path: "src/a.ts", content: "" })!)).toBe(false);
    expect(planGateMessageWrite("write", planGateWrites("write", { path: "local://notes.md", content: "" })!)).toBe(
      false,
    );
    expect(planGateMessageWrite("write", planGateWrites("write", { content: "" })!)).toBe(false);
    expect(planGateMessageWrite("edit", planGateWrites("edit", { path: "agent://0-Peer" })!)).toBe(false);
    expect(
      planGateMessageWrite("ast_edit", planGateWrites("ast_edit", { paths: ["agent://0-Peer"] })!),
    ).toBe(false);
  });

  test("the local root rejects traversal and a symlink that points outside it", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "viboard-gate-"));
    try {
      const local = path.join(root, "local");
      const outside = path.join(root, "outside");
      fs.mkdirSync(local);
      fs.mkdirSync(outside);
      fs.symlinkSync(outside, path.join(local, "escape"));
      fs.symlinkSync(path.join(outside, "new.md"), path.join(local, "dangling.md"));
      fs.symlinkSync(path.join(local, "new.md"), path.join(local, "inside-dangling.md"));
      expect(pathInsideLocalRoot(path.join(local, "draft.md"), local)).toBe(true);
      expect(pathInsideLocalRoot(path.join(local, "nested", "draft.md"), local)).toBe(true);
      expect(pathInsideLocalRoot(path.join(local, "..", "outside", "draft.md"), local)).toBe(false);
      expect(pathInsideLocalRoot(path.join(local, "escape", "draft.md"), local)).toBe(false);
      expect(pathInsideLocalRoot(path.join(local, "dangling.md"), local)).toBe(false);
      expect(pathInsideLocalRoot(path.join(local, "inside-dangling.md"), local)).toBe(true);
      expect(pathInsideLocalRoot(path.join(outside, "draft.md"), local)).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("a symlink expands before a following ..", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "viboard-gate-"));
    try {
      const local = path.join(root, "local");
      const outside = path.join(root, "outside");
      fs.mkdirSync(local);
      fs.mkdirSync(outside);
      fs.symlinkSync(outside, path.join(local, "escape"));
      const sep = path.sep;
      expect(pathInsideLocalRoot(`${local}${sep}escape${sep}..${sep}victim.md`, local)).toBe(false);
      expect(pathInsideLocalRoot(`${local}${sep}escape${sep}..${sep}`, local)).toBe(false);
      fs.symlinkSync(path.join(outside, "b"), path.join(local, "a"));
      fs.symlinkSync(path.join(outside, "c"), path.join(outside, "b"));
      expect(pathInsideLocalRoot(`${local}${sep}a${sep}x.md`, local)).toBe(false);
      const relative = path.relative(process.cwd(), local);
      expect(pathInsideLocalRoot(`${relative}${sep}escape${sep}..${sep}victim.md`, local)).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("a missing component keeps the tail lexical after a symlink", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "viboard-gate-"));
    try {
      const local = path.join(root, "local");
      const outside = path.join(root, "outside");
      fs.mkdirSync(local);
      fs.mkdirSync(outside);
      fs.symlinkSync(outside, path.join(local, "escape"));
      const sep = path.sep;
      expect(pathInsideLocalRoot(`${local}${sep}missing${sep}..${sep}draft.md`, local)).toBe(true);
      expect(pathInsideLocalRoot(`${local}${sep}nested${sep}draft.md`, local)).toBe(true);
      expect(pathInsideLocalRoot(`${local}${sep}escape${sep}missing${sep}..${sep}victim.md`, local)).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("a backslash-named symlink is one component on POSIX", () => {
    if (process.platform === "win32") return;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "viboard-gate-"));
    try {
      const local = path.join(root, "local");
      const outside = path.join(root, "outside");
      fs.mkdirSync(local);
      fs.mkdirSync(outside);
      fs.symlinkSync(outside, path.join(local, "we\\ird"));
      const sep = path.sep;
      expect(pathInsideLocalRoot(`${local}${sep}we\\ird${sep}..${sep}victim.md`, local)).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("symlink loops and the hop cap fail closed", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "viboard-gate-"));
    try {
      const local = path.join(root, "local");
      fs.mkdirSync(local);
      fs.symlinkSync(path.join(local, "self"), path.join(local, "self"));
      expect(pathInsideLocalRoot(path.join(local, "self"), local)).toBe(false);
      fs.symlinkSync(path.join(local, "loop-b"), path.join(local, "loop-a"));
      fs.symlinkSync(path.join(local, "loop-a"), path.join(local, "loop-b"));
      expect(pathInsideLocalRoot(path.join(local, "loop-a"), local)).toBe(false);
      const chain = (prefix: string, count: number): string => {
        for (let i = 1; i <= count; i += 1) {
          const target = i === count ? path.join(local, "draft.md") : path.join(local, `${prefix}${i + 1}`);
          fs.symlinkSync(target, path.join(local, `${prefix}${i}`));
        }
        return path.join(local, `${prefix}1`);
      };
      expect(pathInsideLocalRoot(chain("in", 16), local)).toBe(true);
      expect(pathInsideLocalRoot(chain("out", 17), local)).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("distinct links sharing a target resolve inside the root", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "viboard-gate-"));
    try {
      const local = path.join(root, "local");
      const target = path.join(local, "t");
      fs.mkdirSync(local);
      fs.mkdirSync(target);
      fs.symlinkSync(target, path.join(local, "a"));
      fs.symlinkSync(target, path.join(target, "b"));
      expect(pathInsideLocalRoot(path.join(local, "a", "b", "c.md"), local)).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("a missing root is a lexical check and a trailing separator stays inside", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "viboard-gate-"));
    try {
      const local = path.join(root, "local");
      const nope = path.join(root, "nope");
      fs.mkdirSync(local);
      const sep = path.sep;
      expect(pathInsideLocalRoot(`${nope}${sep}draft.md`, nope)).toBe(true);
      expect(pathInsideLocalRoot(`${nope}${sep}..${sep}draft.md`, nope)).toBe(false);
      expect(pathInsideLocalRoot(`${local}${sep}`, local)).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("planGateToolKind separates target-naming writers from command tools", () => {
    for (const toolName of ["edit", "write", "ast_edit"]) expect(planGateToolKind(toolName)).toBe("write");
    for (const toolName of ["bash", "eval", "python"]) expect(planGateToolKind(toolName)).toBe("command");
    for (const toolName of ["read", "grep", "glob", "find", "ast_grep", "lsp", "task", "viboard_list", "viboard_write"]) {
      expect(planGateToolKind(toolName)).toBeUndefined();
    }
  });

  test("the refusal names the plan and keeps the worker on research", () => {
    expect(planGateRefusal(plan)).toBe(
      "ViBoard: plan t1 (auth-refresh) is not approved yet, so this worker is restricted to research and local:// plan files. Do not edit working-tree files or run command tools (bash, eval, python); report back to the director to propose the plan and wait for operator approval.",
    );
    expect(planGateRefusal(plan, { shellTools: false })).toBe(
      "ViBoard: plan t1 (auth-refresh) is not approved yet, so this worker is restricted to research and local:// plan files. Do not edit working-tree files; report back to the director to propose the plan and wait for operator approval.",
    );
    expect(planGateRefusal({ id: "t2" })).toContain("ViBoard: plan t2 is not approved yet");
  });
});
