import { describe, expect, test } from "bun:test";
import type { ResolvedRoleModel } from "@oh-my-pi/pi-coding-agent/session/agent-session-types";
import {
  PLAN_CHOICES,
  PLAN_FORM_SENTENCE,
  PLAN_GATE_MARKER,
  PLAN_GATE_SENTENCE,
  PLAN_GATE_WORKER_SENTENCE,
  PLAN_PROMPT_MARKER,
  formatDecisionReply,
  formatPlanPrompt,
  formatSplitResult,
  matchPlanMarker,
  parsePlanParts,
  planChoiceHtml,
  planGate,
  planSlug,
  planSplitPrompt,
  planStageNote,
  planSubagentPrompt,
} from "../src/plan";
import { MAX_HTML, MAX_PLAN_PARTS, MAX_TITLE, normalizeHtml, PLAN_DECISIONS, type SplitPart, type Thread } from "../src/state";

function role(name: string, modelName: string): ResolvedRoleModel {
  return { role: name, model: { name: modelName, id: `x/${name}` }, explicitThinkingLevel: false } as unknown as ResolvedRoleModel;
}

const roles = [role("default", "Claude Opus 4.8"), role("slow", "GPT-5.5")];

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

describe("plan form", () => {
  test("builds the four decisions and a feedback box", () => {
    expect(planChoiceHtml()).toBe(`<form>
  <label><input type="radio" name="decision" value="execute" checked> Execute the plan now</label>
  <label><input type="radio" name="decision" value="compact"> Compact context, then execute</label>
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

  test("renders the role cycle as a select with default preselected", () => {
    const html = planChoiceHtml(roles);
    expect(html).toBe(`<form>
  <label><input type="radio" name="decision" value="execute" checked> Execute the plan now</label>
  <label><input type="radio" name="decision" value="compact"> Compact context, then execute</label>
  <label><input type="radio" name="decision" value="refine"> Refine the plan</label>
  <label><input type="radio" name="decision" value="save"> Save the plan and stop</label>
  <label>Feedback for refine <textarea name="feedback"></textarea></label>
  <label>Continue with <select name="role"><option value="default" selected>default — Claude Opus 4.8</option><option value="slow">slow — GPT-5.5</option></select></label>
</form>`);
    expect(normalizeHtml(html).ok).toBe(true);
  });

  test("preselects the first role when default is absent and escapes markup", () => {
    const html = planChoiceHtml([role("tiny<&>", 'M"odel')]);
    expect(html).toContain(
      `<option value="tiny&lt;&amp;&gt;" selected>tiny&lt;&amp;&gt; — M&quot;odel</option>`,
    );
    expect(PLAN_CHOICES).toHaveLength(4);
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
      "call viboard propose again on thread t3",
    );
    expect(formatDecisionReply("t3", "local://x-plan.md", "refine", "tighten step 2")).toContain("Do not implement yet.");
    expect(formatDecisionReply("t3", "local://x-plan.md", "save", "")).toContain("Do not implement it now.");
  });

  test("an approved decision names the thread to close, and save stays silent about it", () => {
    for (const decision of ["execute", "compact"] as const) {
      const text = formatDecisionReply("t3", "local://x-plan.md", decision, "");
      expect(text).toContain("close thread t3 with `viboard` `close`");
      expect(text).toContain("it stays open until you do");
    }
    expect(formatDecisionReply("t3", "local://x-plan.md", "execute", "")).toContain("Do not re-plan.");
    expect(formatDecisionReply("t3", "local://x-plan.md", "save", "")).not.toContain("close thread t3");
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
    expect(prompt).toContain("local://auth-refresh-plan.md");
    expect(prompt).toContain("### Critical Files for Implementation");
    expect(prompt).toContain("If a message steers you into unrelated work, say you are on a plan task");
    expect(prompt).toContain("returns changes nobody approved");
  });

  test("plan prompt names every thread and scopes read-only to the plan worker", () => {
    const prompt = formatPlanPrompt([planThread("t1", "drafting"), planThread("t2", "review")]);
    expect(prompt.startsWith("<system-reminder>\nViBoard plan thread(s): ")).toBe(true);
    expect(prompt).toContain(PLAN_PROMPT_MARKER);
    expect(prompt).toContain("t1 (local://auth-refresh-plan.md, drafting)");
    expect(prompt).toContain("t2 (local://auth-refresh-plan.md, review)");
    expect(prompt).toContain("only the worker holding the plan task is read-only");
    expect(prompt).toContain("other threads, workers, and changes continue normally");
    expect(prompt).toContain("Never steer that worker into unrelated work");
    expect(prompt).toContain("returns changes nobody approved");
    expect(prompt).toContain("do not implement the plan before the operator approves it");
    expect(prompt).toContain("a pending review is never approval");
    expect(prompt).toContain("brief a `good` vibe worker to draft the plan");
    expect(prompt).toContain("propose with the returned plan markdown in `text`");
    expect(prompt).toContain("A propose may come back split into child plan threads");
    expect(prompt).toContain("may exchange design notes over omp's IRC bus");
    expect(prompt).toContain("Never implement a child before its own approval");
    expect(prompt).toContain(`- ${PLAN_FORM_SENTENCE}`);
    expect(prompt).toContain("update the worker's brief and propose the revised markdown");
    // The spend marker is how a worker's cost reaches its card.
    expect(prompt).toContain("`[ViBoard plan <id> <slug>]`");
    expect(prompt).toContain("an unmarked brief is counted only in the Oversight total");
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
      `<system-reminder>\n${PLAN_GATE_MARKER} t1 ("Auth refresh", local://auth-refresh-plan.md) — drafting: not proposed yet; ${PLAN_GATE_WORKER_SENTENCE}; ${PLAN_GATE_SENTENCE}. ${PLAN_FORM_SENTENCE} Other threads and unrelated work continue normally.\n</system-reminder>`,
    );
    expect(gate).toContain("do not implement the plan");
    expect(gate).toContain("do not schedule its implementation");
    expect(gate).toContain("waiting on the operator's answer");
    expect(gate).toContain("do not propose or implement it until it is answered");
    expect(gate).toContain("call `viboard` `propose` with the markdown");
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
    expect(gate).toContain("approved: implement it, then close it with `viboard` `close`");
    // Drafting and review carry the spawn/steer sentence; the approved thread does not.
    expect(gate.match(/do not spawn or steer implementation workers/g)).toHaveLength(2);
    // A title cannot smuggle terminal escapes into the prompt.
    const dirty = { ...planThread("t3", "drafting"), title: "auth\x1b[31m refresh" };
    expect(planGate([dirty])).not.toContain("\x1b[31m");
  });

  test("the stage note tells drafting, review, and approved apart", () => {
    expect(planStageNote(planThread("t1", "drafting"))).toBe(
      `Plan stage: drafting — not proposed yet; ${PLAN_GATE_SENTENCE}.`,
    );
    expect(planStageNote(planThread("t1", "review"))).toContain("Plan stage: review");
    expect(planStageNote(planThread("t1", "review"))).toContain("do not implement it yet");
    expect(planStageNote(planThread("t1", "approved"))).toBe(
      "Plan stage: approved — implement it, then close thread t1 with `viboard` `close` when the work lands.",
    );
    // A legacy plan event without a stage is drafting; any other kind carries no stage.
    const { planStage: _stage, ...legacy } = planThread("t1", "drafting");
    expect(planStageNote(legacy as Thread)).toContain("Plan stage: drafting");
    expect(planStageNote({ ...planThread("t1", "drafting"), kind: "topic" })).toBeUndefined();
    expect(planStageNote(undefined)).toBeUndefined();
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
      `Plan t1 was decomposed into 2 child plan threads: t2 "Token store" (local://token-store-plan.md); t3 "Refresh API" (local://refresh-api-plan.md). t1 is closed as decomposed; do not post or implement it. Brief one \`good\` worker per child with the holistic goal, that child's scope, its plan file and the sibling ids. The sibling drafting workers may coordinate over omp's IRC bus (\`write\` to \`agent://<id>\`) about the shared design; decide any disagreement yourself. Propose and review each child separately; never implement a child before its own approval.`,
    );
    expect(formatSplitResult("t1", children, { width: 90, height: 20 })).toContain(
      "Conversation size: 90 character columns × 20 visible rows",
    );
  });
});
