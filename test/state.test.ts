import { describe, expect, test } from "bun:test";
import {
  DRAFT_TYPE,
  EVENT_TYPE,
  KIND_RANK,
  MAX_DECISION_TEXT,
  MAX_HTML,
  MAX_MESSAGE,
  MAX_PROPOSED_ANSWER,
  MAX_QUESTION_ANSWER,
  MAX_QUESTION_FIELD,
  MAX_QUESTION_LABEL,
  MAX_READ_CHARS,
  MAX_PLAN_PARTS,
  MAX_QUERY_LENGTH,
  MAX_RUN_ID,
  MAX_SLUG,
  MAX_TITLE,
  PANE_PERCENT_MAX,
  PANE_PERCENT_MIN,
  PANE_SHAPE_MIRROR_KEY,
  PANE_SHAPE_TYPE,
  PLAN_URL,
  ADVISOR_LABEL,
  COMPACTION_LABEL,
  DECISION_LABEL,
  activeFormMessage,
  allocateThreadId,
  advisorNotesOf,
  applyEvent,
  askPhrase,
  billableTokens,
  budgetState,
  budgetWallclockMs,
  buildBudgetEvent,
  buildBudgetTimeEvent,
  formatBudgetClock,
  formatBudgetTokens,
  parseBudgetArgs,
  parseBudgetField,
  splitThreadSpend,
  asksQuestion,
  authorLabel,
  awaitingInput,
  awaitingOperator,
  awaitsOperator,
  buildAdvisorEvent,
  buildAutomatedOperatorEvent,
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
  buildPruneEvent,
  buildProposeEvent,
  buildPromoteEvent,
  buildQuestionCloseRequestEvent,
  buildQuestionEvent,
  buildRecallEvent,
  buildReplyEvent,
  buildSplitEvent,
  buildTrimEvent,
  buildTodoActorEvent,
  buildTodoCompletionEvent,
  buildTodoTaskBudgetEvent,
  buildTodoTaskTimeEvent,
  buildTodoThreadEvent,
  orderedOpenThreads,
  orderedThreads,
  CLOSE_REQUEST_FIELD,
  CLOSE_REQUEST_TEXT,
  closeRequestChoice,
  closeRequestHtml,
  compareText,
  createBoard,
  enqueueQueued,
  formatAdvisorNotes,
  formatCloseByOperatorRequestResult,
  formatCloseRequestResult,
  formatFormAnswer,
  formatFormInput,
  formatList,
  formatOpenResult,
  formatPlanOpenResult,
  formatPostResult,
  formatProposeResult,
  formatQuestionCloseRequestResult,
  openQuestionChildIds,
  openQuestionThreadsFor,
  questionCloseHtml,
  questionLinksFor,
  questionLockText,
  questionTitle,
  QUESTION_CLOSE_REQUEST_TEXT,
  QUESTION_EMPTY_PROMPT_TEXT,

  formatReadThread,
  formatReplyMessage,
  formatWidgetLines,
  formHtml,
  FORM_INPUT_NOTE,
  hasForm,
  hasFormNote,
  hasQueueMarker,
  hungerScore,
  isActorNote,
  isPlanDecision,
  lastAuthor,
  lastMessage,
  lastReplyMessage,
  latestFormMessage,
  messageBody,
  messageText,
  nearDuplicate,
  normalizeHtml,
  normalizeMessage,
  normalizeTitle,
  openThreads,
  operatorRequestedClose,
  parseDraftEvent,
  parseEvent,
  parsePaneShapeEvent,
  parseQueueMarker,
  planClosedThreadPrune,
  planThreadTrim,
  proseOnly,
  queueCounts,
  rebuildBoard,
  rebuildDrafts,
  rebuildPaneShapes,
  REVIEW_REQUEST,
  REVIEW_ROW,
  sanitizeFormData,
  sanitizeText,
  speakerWord,
  splitComposer,
  takeQueued,
  textSimilarity,
  type BoardEvent,
  type BoardState,
  type Message,
  type Thread,
  type OpenEvent,
  type QueuedInput,
} from "../src/state";
import { threadStatus } from "../src/board-view";
import { parseHtmlForm } from "@oh-my-pi/pi-coding-agent/tools/html-form/parse";
import { fieldQuestions } from "@oh-my-pi/pi-coding-agent/tools/html-form/data";
import { decodeFormEntities } from "../src/tui/entities";

function entry(data: unknown): unknown {
  return { type: "custom", customType: EVENT_TYPE, data };
}

function open(state: BoardState, title: string, text: string, at: number, html?: string) {
  const event = buildOpenEvent(state, title, text, html, at);
  applyEvent(state, event);
  return event;
}

describe("events", () => {
  test("open assigns t1 then t2", () => {
    const state = createBoard();
    expect(open(state, "One", "first", 10).id).toBe("t1");
    expect(open(state, "Two", "second", 11).id).toBe("t2");
    expect(state.seq).toBe(2);
  });

  test("post/reply append with the right authors, close closes", () => {
    const state = createBoard();
    open(state, "One", "first", 10);
    expect(applyEvent(state, buildPostEvent("t1", "second", undefined, 20))).toBe(true);
    expect(applyEvent(state, buildReplyEvent("t1", "third", 30))).toBe(true);
    const thread = state.threads.get("t1")!;
    expect(thread.messages.map(message => [message.author, message.text])).toEqual([
      ["director", "first"],
      ["director", "second"],
      ["operator", "third"],
    ]);
    expect(lastAuthor(thread)).toBe("operator");
    expect(lastMessage(thread)!.text).toBe("third");
    expect(applyEvent(state, buildCloseEvent("t1", 40))).toBe(true);
    expect(thread.status).toBe("closed");
    expect(openThreads(state)).toEqual([]);
  });

  test("post/reply/close on unknown or closed threads are ignored", () => {
    const state = createBoard();
    expect(applyEvent(state, buildPostEvent("t1", "x", undefined, 1))).toBe(false);
    expect(applyEvent(state, buildReplyEvent("t1", "x", 1))).toBe(false);
    expect(applyEvent(state, buildCloseEvent("t1", 1))).toBe(false);
    open(state, "One", "first", 10);
    applyEvent(state, buildCloseEvent("t1", 20));
    expect(applyEvent(state, buildPostEvent("t1", "x", undefined, 30))).toBe(false);
    expect(applyEvent(state, buildReplyEvent("t1", "x", 30))).toBe(false);
    expect(applyEvent(state, buildCloseEvent("t1", 30))).toBe(false);
    expect(state.threads.get("t1")!.messages).toHaveLength(1);
  });

  test("duplicate open ids are ignored", () => {
    const state = createBoard();
    open(state, "One", "first", 10);
    const duplicate = { ...buildOpenEvent(state, "Again", "again", undefined, 11), id: "t1" };
    expect(applyEvent(state, duplicate)).toBe(false);
    expect(state.threads.get("t1")!.title).toBe("One");
    expect(state.seq).toBe(1);
  });

  test("create records the user turn and advances the sequence", () => {
    const state = createBoard();
    const event = buildCreateEvent(state, "Fresh", 5);
    expect(event).toEqual({ v: 1, kind: "create", id: "t1", title: "Fresh", at: 5 });
    expect(applyEvent(state, event)).toBe(true);
    const thread = state.threads.get("t1")!;
    expect(thread.status).toBe("open");
    expect(thread.createdAt).toBe(5);
    expect(thread.messages).toEqual([{ author: "operator", text: "Fresh", at: 5 }]);
    expect(buildCreateEvent(state, "Next", 6).id).toBe("t2");
  });

  test("create parses and replays", () => {
    const valid = { v: 1, kind: "create", id: "t3", title: "Fresh", at: 1 };
    expect(parseEvent(valid)).toEqual({ v: 1, kind: "create", id: "t3", title: "Fresh", at: 1 });
    const created = { v: 1, kind: "create", id: "t1", title: "Fresh", at: 1 };
    const rebuilt = rebuildBoard([
      entry(created),
      entry(created),
      entry({ ...created, title: "x".repeat(MAX_TITLE + 1) }),
    ]);
    expect(rebuilt.seq).toBe(1);
    expect(rebuilt.threads.size).toBe(1);
    expect(rebuilt.threads.get("t1")!.messages).toEqual([{ author: "operator", text: "Fresh", at: 1 }]);
  });

  test("html and data are stored on messages", () => {
    const state = createBoard();
    open(state, "One", "first", 10, "<form><input name=a></form>");
    expect(state.threads.get("t1")!.messages[0].html).toBe("<form><input name=a></form>");
    applyEvent(state, buildReplyEvent("t1", "answer", 20, { a: 1 }));
    expect(state.threads.get("t1")!.messages[1].data).toEqual({ a: 1 });
    applyEvent(state, buildPostEvent("t1", "second", "<form><input name=b></form>", 30));
    expect(state.threads.get("t1")!.messages[2].html).toBe("<form><input name=b></form>");
  });

  test("notice kinds parse and replay, and anything else reads as absent", () => {
    const reply = { v: 1 as const, kind: "reply" as const, id: "t1", text: REVIEW_ROW, at: 20, notice: "review" as const };
    expect(parseEvent(reply)).toEqual(reply);
    const post = {
      v: 1 as const,
      kind: "post" as const,
      id: "t1",
      text: "compacted · 100k → 20k tokens",
      at: 30,
      notice: "compaction" as const,
    };
    expect(parseEvent(post)).toEqual(post);
    expect(parseEvent({ ...reply, notice: "junk" })).toEqual({
      v: 1,
      kind: "reply",
      id: "t1",
      text: REVIEW_ROW,
      at: 20,
    });
    expect(buildReplyEvent("t1", "status update requested", 20, undefined, "update").notice).toBe("update");
    expect(buildPostEvent("t1", "compacted", undefined, 30, COMPACTION_LABEL, "compaction").notice).toBe("compaction");
    const gate = buildReplyEvent("t1", "worker 0-Fix made changes before the plan decision", 25, undefined, "gate");
    expect(parseEvent(gate)).toEqual(gate);
    const rebuilt = rebuildBoard([
      entry({ v: 1, kind: "open", id: "t1", title: "One", text: "first", at: 1 }),
      entry(reply),
      entry(gate),
      entry(post),
    ]);
    expect(rebuilt.threads.get("t1")!.messages.map(message => message.notice)).toEqual([
      undefined,
      "review",
      "gate",
      "compaction",
    ]);
  });

  test("lastReplyMessage skips a kind-only compaction notice but keeps update and review rows", () => {
    const state = createBoard();
    open(state, "One", "Which?", 10);
    applyEvent(state, buildReplyEvent("t1", "SATA", 20));
    applyEvent(state, buildPostEvent("t1", "compacted · 100k → 20k tokens", undefined, 30, COMPACTION_LABEL, "compaction"));
    expect(lastReplyMessage(state.threads.get("t1")!).text).toBe("SATA");
    applyEvent(state, buildReplyEvent("t1", "status update requested", 40, undefined, "update"));
    const requested = lastReplyMessage(state.threads.get("t1")!);
    expect(requested.notice).toBe("update");
    expect(requested.author).toBe("operator");
    // A gate row is a session record, not the operator's reply.
    applyEvent(state, buildReplyEvent("t1", "worker 0-Fix made changes before the plan decision", 50, undefined, "gate"));
    expect(lastReplyMessage(state.threads.get("t1")!).text).toBe("status update requested");
    // A failed request replays as an error notice and speaks for neither side.
    const failed = {
      v: 1 as const,
      kind: "post" as const,
      id: "t1",
      text: "429 rate limit from provider",
      at: 60,
      label: "Error",
      notice: "error" as const,
    };
    expect(parseEvent(failed)).toEqual(failed);
    applyEvent(state, parseEvent(failed)!);
    expect(lastReplyMessage(state.threads.get("t1")!).text).toBe("status update requested");
    // A Budget warning is a session record too, not the director's reply.
    applyEvent(state, buildPostEvent("t1", "budget warning · 90% · 9/10 tokens", undefined, 70, "Budget", "budget"));
    expect(lastReplyMessage(state.threads.get("t1")!).text).toBe("status update requested");
    // An automated Operator prompt on a QUESTION is the newest reply, not a session notice.
    const question = createBoard();
    open(question, "Which?", "first", 10, '<form><input name="db"></form>');
    applyEvent(question, buildQuestionEvent(question, "t1", "db", "Which database?", 20));
    applyEvent(question, buildAutomatedOperatorEvent("t2", QUESTION_EMPTY_PROMPT_TEXT, 30));
    const prompt = lastReplyMessage(question.threads.get("t2")!);
    expect(prompt).toMatchObject({ author: "operator", automated: true, text: QUESTION_EMPTY_PROMPT_TEXT });
  });

  test("tool text labels a notice Notice, never a side", () => {
    const state = createBoard();
    open(state, "One", "first", 10);
    applyEvent(state, buildPostEvent("t1", "compacted · 100k → 20k tokens", undefined, 20, COMPACTION_LABEL, "compaction"));
    expect(formatList(state)).toContain("last: Notice");
    expect(formatReadThread(state.threads.get("t1")!)).toContain("[2] Notice: compacted · 100k → 20k tokens");
    applyEvent(state, buildReplyEvent("t1", REVIEW_ROW, 30, undefined, "review"));
    expect(formatList(state)).toContain('last: Notice · "review requested"');
    expect(formatReadThread(state.threads.get("t1")!)).toContain("[3] Notice: review requested");
    applyEvent(state, buildReplyEvent("t1", "worker 0-Fix made changes before the plan decision", 40, undefined, "gate"));
    expect(formatReadThread(state.threads.get("t1")!)).toContain(
      "[4] Notice: worker 0-Fix made changes before the plan decision",
    );
  });

  test("advisor events round-trip, replay, and are ignored on a closed thread", () => {
    const state = createBoard();
    open(state, "One", "first", 10);
    const event = buildAdvisorEvent("t1", "**Concern** · Guard the retry path", 20);
    expect(parseEvent(event)).toEqual(event);
    expect(applyEvent(state, event)).toBe(true);
    const thread = state.threads.get("t1")!;
    expect(thread.messages[1]).toEqual({
      author: "advisor",
      text: "**Concern** · Guard the retry path",
      at: 20,
      label: "Advisor",
    });
    expect(ADVISOR_LABEL).toBe("Advisor");
    const rebuilt = rebuildBoard([
      entry({ v: 1, kind: "open", id: "t1", title: "One", text: "first", at: 10 }),
      entry(event),
    ]);
    expect(rebuilt.threads.get("t1")!.messages).toEqual(thread.messages);
    expect(parseEvent({ ...event, text: 7 })).toBeUndefined();
    expect(parseEvent({ ...event, text: "x".repeat(MAX_MESSAGE + 1) })).toBeUndefined();
    applyEvent(state, buildCloseEvent("t1", 30));
    expect(applyEvent(state, buildAdvisorEvent("t1", "late", 40))).toBe(false);
    expect(thread.messages).toHaveLength(2);
  });

  test("an advisor row never speaks for a side", () => {
    const state = createBoard();
    open(state, "One", "Which?", 10);
    applyEvent(state, buildReplyEvent("t1", "SATA", 20));
    applyEvent(state, buildPostEvent("t1", "On it.", undefined, 25));
    applyEvent(state, buildAdvisorEvent("t1", "**Nit** · Name it", 30));
    const thread = state.threads.get("t1")!;
    expect(lastMessage(thread)!.author).toBe("advisor");
    expect(authorLabel(lastMessage(thread)!.author)).toBe("Advisor");
    // The director's post asks nothing, so the advisor row leaves the thread waiting on the agent.
    expect(lastReplyMessage(thread).text).toBe("On it.");
    expect(threadStatus(thread, undefined).text).toBe("waiting for agent");
    expect(formatReadThread(thread)).toContain("[4] Advisor: **Nit** · Name it");
  });

  test("an advisor row never carries a form", () => {
    const state = createBoard();
    open(state, "One", "first", 10);
    applyEvent(state, buildAdvisorEvent("t1", '<form><input name=a></form>', 20));
    const thread = state.threads.get("t1")!;
    expect(formHtml(thread.messages[1]!)).toBeUndefined();
    expect(latestFormMessage(thread)).toBeUndefined();
    expect(activeFormMessage(thread)).toBeUndefined();
    expect(hasForm(thread)).toBe(false);
  });

  test("decision events round-trip, replay, and reject unknown calls or bad text", () => {
    const state = createBoard();
    open(state, "One", "first", 10);
    const event = buildDecisionEvent("t1", "plan-offer", "Should this conversation become a plan (60%)? No (38%)", 20);
    expect(parseEvent(event)).toEqual(event);
    expect(applyEvent(state, event)).toBe(true);
    const thread = state.threads.get("t1")!;
    expect(thread.messages[1]).toEqual({
      author: "decision",
      text: "Should this conversation become a plan (60%)? No (38%)",
      at: 20,
      call: "plan-offer",
    });
    expect(DECISION_LABEL).toBe("Decision");
    expect(MAX_DECISION_TEXT).toBe(400);
    const rebuilt = rebuildBoard([
      entry({ v: 1, kind: "open", id: "t1", title: "One", text: "first", at: 10 }),
      entry(event),
    ]);
    expect(rebuilt.threads.get("t1")!.messages).toEqual(thread.messages);
    for (const call of ["bogus", "", undefined, 7]) {
      expect(parseEvent({ ...event, call })).toBeUndefined();
    }
    for (const text of ["", "x".repeat(MAX_DECISION_TEXT + 1), 7, undefined]) {
      expect(parseEvent({ ...event, text })).toBeUndefined();
    }
    expect(parseEvent({ ...event, text: "x".repeat(MAX_DECISION_TEXT) })).toEqual({
      ...event,
      text: "x".repeat(MAX_DECISION_TEXT),
    });
    expect(parseEvent({ ...event, call: "await" })).toEqual({ ...event, call: "await" });
    applyEvent(state, buildCloseEvent("t1", 30));
    expect(applyEvent(state, buildDecisionEvent("t1", "await", "late", 40))).toBe(false);
    expect(thread.messages).toHaveLength(2);
  });

  test("a decision row never speaks for a side or becomes the close request", () => {
    const state = createBoard();
    open(state, "One", "Which?", 10);
    applyEvent(state, buildReplyEvent("t1", "SATA", 20));
    applyEvent(state, buildPostEvent("t1", "On it.", undefined, 25));
    applyEvent(state, buildDecisionEvent("t1", "telegraphic", "Does this message read as compressed notes (60%)? No (38%)", 30));
    const thread = state.threads.get("t1")!;
    const decision = lastMessage(thread)!;
    expect(decision.author).toBe("decision");
    expect(decision.call).toBe("telegraphic");
    expect(authorLabel(decision.author)).toBe("Decision");
    expect(speakerWord(decision)).toBe("Decision");
    expect(isActorNote(decision)).toBe(true);
    expect(isActorNote({ author: "advisor", text: "x", at: 1 })).toBe(true);
    expect(isActorNote(thread.messages[0]!)).toBe(false);
    expect(isActorNote({ author: "operator", text: "x", at: 1 })).toBe(false);
    expect(formatReadThread(thread)).toContain("[4] Decision: Does this message read as compressed notes (60%)? No (38%)");
    expect(formatList(state)).toContain('last: Decision · "Does this message read as compressed notes (60%)? No (38%)"');
    // The director's post asks nothing, so the decision row leaves the thread waiting on the agent.
    expect(lastReplyMessage(thread).text).toBe("On it.");
    expect(threadStatus(thread, undefined).text).toBe("waiting for agent");
    applyEvent(state, buildReplyEvent("t1", REVIEW_ROW, 40, undefined, "review"));
    applyEvent(state, buildDecisionEvent("t1", "await", "Does this reply stop for Operator input (70%)? Yes (70%)", 50));
    expect(operatorRequestedClose(thread)).toBe(true);
  });

  test("formatAdvisorNotes pins the rank words, source, age, and empty result", () => {
    expect(
      formatAdvisorNotes([
        { note: "  Guard\n the retry path ", severity: "concern", advisor: "reviewer", turnsAgo: 2 },
        { note: "Drop the dead flag", severity: "nit" },
        { note: "Unhandled abort", severity: "blocker", advisor: "default" },
        { note: "Plain thought" },
        { note: " \n " },
      ]),
    ).toBe(
      [
        "**Concern** · Guard the retry path — reviewer (T-2)",
        "**Nit** · Drop the dead flag",
        "**Blocker** · Unhandled abort",
        "**Note** · Plain thought",
      ].join("\n"),
    );
    expect(formatAdvisorNotes([])).toBe("");
    expect(formatAdvisorNotes([{ note: "  " }])).toBe("");
  });

  test("advisorNotesOf reads host details defensively", () => {
    const message = {
      details: {
        notes: [
          { note: "a", severity: "concern", advisor: "rev", turnsAgo: 1, turn: 9 },
          { note: 7 },
          null,
          { note: "b", severity: 3, advisor: false, turnsAgo: Number.NaN },
        ],
      },
    };
    expect(advisorNotesOf(message)).toEqual([
      { note: "a", severity: "concern", advisor: "rev", turnsAgo: 1 },
      { note: "b" },
    ]);
    expect(advisorNotesOf(null)).toEqual([]);
    expect(advisorNotesOf({})).toEqual([]);
    expect(advisorNotesOf({ details: { notes: "nope" } })).toEqual([]);
  });

  test("latestFormMessage and hasForm find the last director form", () => {
    const state = createBoard();
    open(state, "One", "first", 10);
    const thread = state.threads.get("t1")!;
    expect(latestFormMessage(thread)).toBeUndefined();
    expect(hasForm(thread)).toBe(false);
    applyEvent(state, buildPostEvent("t1", "second", "<form><input name=a></form>", 20));
    expect(latestFormMessage(thread)!.at).toBe(20);
    expect(hasForm(thread)).toBe(true);
    applyEvent(state, buildReplyEvent("t1", "answer", 30, { a: 1 }));
    expect(latestFormMessage(thread)!.at).toBe(20);
    applyEvent(state, buildPostEvent("t1", "third", "<form><input name=b></form>", 40));
    expect(latestFormMessage(thread)!.at).toBe(40);
  });

  test("text-embedded forms are discovered and stripped", () => {
    const state = createBoard();
    const html = '<form><p>Pick</p><label><input type="radio" name="db" value="sqlite"> SQLite</label></form>';
    open(state, "One", `Please pick:\n\n${html}`, 10);
    const thread = state.threads.get("t1")!;
    expect(latestFormMessage(thread)!.at).toBe(10);
    expect(activeFormMessage(thread)!.at).toBe(10);
    expect(formHtml(thread.messages[0]!)).toBe(html);
    expect(messageText(thread.messages[0]!)).toBe("Please pick:");
    expect(formatReadThread(thread)).toBe('Thread t1 "One" (open, 1 message):\n[1] Director: Please pick: [form]');
    applyEvent(state, buildPostEvent("t1", html, undefined, 20));
    expect(messageText(lastMessage(thread))).toBe("");
    expect(formatReadThread(thread)).toContain("[2] Director: [form]");
    expect(formatList(state)).toContain('last: Director · "[form]"');
    expect(formatWidgetLines(state)).toEqual(["ViBoard · 1 thread · 0 plans · 1 waiting · /viboard to open"]);
  });

  test("a form answer deactivates the form", () => {
    const state = createBoard();
    const html = '<form><input type="radio" name="db" value="sqlite"></form>';
    open(state, "One", "Which?", 10, html);
    const thread = state.threads.get("t1")!;
    applyEvent(state, buildReplyEvent("t1", "answered", 20, { db: "sqlite" }));
    expect(latestFormMessage(thread)!.at).toBe(10);
    expect(activeFormMessage(thread)).toBeUndefined();
    applyEvent(state, buildPostEvent("t1", "replacement", html, 30));
    expect(activeFormMessage(thread)!.at).toBe(30);
    applyEvent(state, buildReplyEvent("t1", "comment", 40));
    expect(activeFormMessage(thread)!.at).toBe(30);
  });

  test("invalid embedded forms do not paint markup as text", () => {
    const state = createBoard();
    open(state, "One", "Before <form><input></form> after", 10);
    const message = state.threads.get("t1")!.messages[0]!;
    expect(formHtml(message)).toBeUndefined();
    expect(messageText(message)).toBe("Before  after");
  });

  test("formHtml requires a named control instead of data-name metadata", () => {
    const dataNameOnly = '<form><p>Pick one</p><div data-name="x"></div></form>';
    const named = '<form><input name="x"></form>';
    const state = createBoard();
    open(state, "One", "Pick", 10, dataNameOnly);
    expect(formHtml(state.threads.get("t1")!.messages[0]!)).toBeUndefined();
    open(state, "Two", "Pick", 20, named);
    expect(formHtml(state.threads.get("t2")!.messages[0]!)).toBe(named);
  });

  test("tag-only lines are dropped outside fences and kept inside them", () => {
    const state = createBoard();
    const text = [
      "<system-reminder>",
      "Keep working.",
      "</system-reminder>",
      "",
      "",
      "",
      "```html",
      "<system-reminder>",
      "```",
      "Inline <b>tags</b> stay.",
    ].join("\n");
    open(state, "One", text, 10);
    expect(messageText(state.threads.get("t1")!.messages[0]!)).toBe(
      "Keep working.\n\n```html\n<system-reminder>\n```\nInline <b>tags</b> stay.",
    );
  });

  test("form input helper and review request are exact enough", () => {
    const body = formatFormInput("use sqlite");
    expect(body).toContain("use sqlite");
    expect(body).toContain("update the form");
    expect(body).toContain("viboard_post");
    expect(REVIEW_REQUEST).toContain("close it if you agree it can be closed");
  });

  test("messageBody drops the trailing form note and hasFormNote spots it", () => {
    const state = createBoard();
    open(state, "One", "first", 10);
    const thread = state.threads.get("t1")!;
    applyEvent(state, buildReplyEvent("t1", formatFormInput("use sqlite"), 20));
    const noted = lastMessage(thread);
    expect(hasFormNote(noted)).toBe(true);
    expect(messageBody(noted)).toBe("use sqlite");
    expect(messageText(noted)).toContain(FORM_INPUT_NOTE);
    applyEvent(state, buildReplyEvent("t1", "plain reply", 30));
    expect(hasFormNote(lastMessage(thread))).toBe(false);
    expect(messageBody(lastMessage(thread))).toBe("plain reply");
    expect(messageBody(thread.messages[0]!)).toBe("first");
  });

  test("cost events fold into their thread's sum and replay", () => {
    const state = createBoard();
    open(state, "One", "first", 10);
    open(state, "Two", "second", 11);
    applyEvent(state, buildCostEvent("t1", "pane-spacer", 0.42, 20));
    applyEvent(state, buildCostEvent("t1", "pane-spacer", 0.03, 21));
    applyEvent(state, buildCostEvent("t2", "sonic", 1.5, 22));
    // Spend outlives the card: a closed thread keeps what its workers already cost.
    applyEvent(state, buildCloseEvent("t2", 30));
    applyEvent(state, buildCostEvent("t2", "sonic", 0.25, 31));
    expect(state.spend.get("t1")!.cost).toBeCloseTo(0.45, 10);
    expect(state.spend.get("t2")!.cost).toBeCloseTo(1.75, 10);
    expect(state.spend.get("t3")).toBeUndefined();

    const rebuilt = rebuildBoard([
      entry({ v: 1, kind: "open", id: "t1", title: "One", text: "first", at: 10 }),
      entry({ v: 1, kind: "cost", id: "t1", runId: "pane-spacer", cost: 0.4, at: 20 }),
      entry({ v: 1, kind: "cost", id: "t1", runId: "pane-spacer", cost: 0.05, at: 21 }),
      entry({ v: 1, kind: "cost", id: "t9", runId: "ghost", cost: 0.1, at: 22 }),
    ]);
    expect(rebuilt.spend.get("t1")!.cost).toBeCloseTo(0.45, 10);
    // A cost naming no known thread folds nothing into the board's cards.
    expect(rebuilt.threads.has("t9")).toBe(false);
  });

  test("cost events validate their fields like the rest of the board", () => {
    expect(parseEvent({ v: 1, kind: "cost", id: "t1", runId: "r", cost: 0.5, at: 1 })).toEqual({
      v: 1,
      kind: "cost",
      id: "t1",
      runId: "r",
      cost: 0.5,
      at: 1,
    });
    for (const bad of [
      { runId: "", cost: 1 },
      { runId: "x".repeat(MAX_RUN_ID + 1), cost: 1 },
      { runId: 7, cost: 1 },
      { runId: "r", cost: -1 },
      { runId: "r", cost: Number.NaN },
      { runId: "r", cost: Number.POSITIVE_INFINITY },
      { runId: "r", cost: "1" },
      { runId: "r", cost: 1, at: Number.NaN },
    ])
      expect(parseEvent({ v: 1, kind: "cost", id: "t1", at: 1, ...bad })).toBeUndefined();
  });

  test("replay of open, post, reply, close reconstructs state", () => {
    const state = createBoard();
    open(state, "One", "first", 10, "<form><input name=a></form>");
    applyEvent(state, buildPostEvent("t1", "second", undefined, 20));
    applyEvent(state, buildReplyEvent("t1", "third", 30, { a: "x" }));
    applyEvent(state, buildCloseEvent("t1", 40));
    const rebuilt = rebuildBoard([
      entry({ v: 1, kind: "open", id: "t1", title: "One", text: "first", html: "<form><input name=a></form>", at: 10 }),
      entry({ v: 1, kind: "post", id: "t1", text: "second", at: 20 }),
      entry({ v: 1, kind: "reply", id: "t1", text: "third", data: { a: "x" }, at: 30 }),
      entry({ v: 1, kind: "close", id: "t1", at: 40 }),
    ]);
    expect(rebuilt.seq).toBe(1);
    const thread = rebuilt.threads.get("t1")!;
    expect(thread.status).toBe("closed");
    expect(thread.messages).toEqual([
      { author: "director", text: "first", at: 10, html: "<form><input name=a></form>" },
      { author: "director", text: "second", at: 20 },
      { author: "operator", text: "third", at: 30, data: { a: "x" } },
    ]);
  });

  test("malformed persisted entries are ignored", () => {
    const rebuilt = rebuildBoard([
      null,
      "junk",
      {},
      { type: "message", data: {} },
      entry(undefined),
      entry(null),
      entry({ v: 2, kind: "open", id: "t1", title: "x", text: "y", at: 1 }),
      entry({ v: 1, kind: "nope", id: "t1", at: 1 }),
      entry({ v: 1, kind: "open", id: "x1", title: "x", text: "y", at: 1 }),
      entry({ v: 1, kind: "open", id: "t1", title: "x", text: "y", at: Number.NaN }),
      entry({ v: 1, kind: "open", id: "t1", title: "x".repeat(MAX_TITLE + 1), text: "y", at: 1 }),
      entry({ v: 1, kind: "open", id: "t1", title: "x", text: "y".repeat(MAX_MESSAGE + 1), at: 1 }),
      entry({ v: 1, kind: "open", id: "t1", title: "x", text: "y", html: "z".repeat(MAX_HTML + 1), at: 1 }),
      entry({ v: 1, kind: "reply", id: "t1", text: "y", data: [], at: 1 }),
      entry({ v: 1, kind: "open", id: "t1", title: "ok", text: "y", at: 1 }),
    ]);
    expect(rebuilt.threads.size).toBe(1);
    expect(rebuilt.threads.get("t1")!.title).toBe("ok");
  });

  test("parseEvent accepts valid events and rejects junk without throwing", () => {
    expect(parseEvent({ v: 1, kind: "open", id: "t1", title: "x", text: "y", at: 1 })).toEqual({
      v: 1,
      kind: "open",
      id: "t1",
      title: "x",
      text: "y",
      at: 1,
    });
    expect(parseEvent({ v: 1, kind: "close", id: "t2", at: 1 })).toEqual({ v: 1, kind: "close", id: "t2", at: 1 });
    for (const value of [undefined, null, 1, "x", [], new Date(), { v: 1 }]) {
      expect(parseEvent(value)).toBeUndefined();
    }
  });
});

describe("ordering and formats", () => {
  test("orderedThreads sorts by last activity, then id, and keeps empty threads last", () => {
    const topic: Thread = {
      id: "t1",
      title: "Topic",
      status: "open",
      createdAt: 300,
      messages: [{ author: "director", text: "first", at: 400 }],
      kind: "topic",
    };
    const irc: Thread = {
      id: "0-Explore",
      title: "Explore #1",
      status: "open",
      createdAt: 500,
      messages: [],
      kind: "irc",
      agentId: "0-Explore",
    };
    const plan: Thread = {
      id: "t2",
      title: "Plan",
      status: "open",
      createdAt: 100,
      messages: [{ author: "director", text: "plan it", at: 200 }],
      kind: "plan",
    };
    // Kind groups are fixed: topic before plan before Worker, whatever the inner sort.
    expect(orderedThreads([irc, plan, topic], "created").map(thread => thread.id)).toEqual(["t1", "t2", "0-Explore"]);
    expect(orderedThreads([irc, plan, topic], "activity").map(thread => thread.id)).toEqual(["t1", "t2", "0-Explore"]);
    // Activity mode sorts each group newest first; an empty Worker thread's activity is its creation.
    expect(orderedThreads([{ ...topic, messages: [{ author: "director", text: "x", at: 900 }] }, irc], "activity").map(thread => thread.id)).toEqual(["t1", "0-Explore"]);
  });

  test("created mode orders each kind group oldest first with an id tiebreak", () => {
    const thread = (id: string, kind: Thread["kind"], createdAt: number, at = createdAt): Thread => ({
      id,
      title: id,
      status: "open",
      createdAt,
      messages: [{ author: "operator", text: id, at }],
      kind,
      ...(kind === "irc" ? { agentId: id } : {}),
    });
    const oversight = thread("t4", "oversight", 400);
    const plan = thread("t3", "plan", 300);
    const topicNew = thread("t2", "topic", 200);
    const topicOld = thread("t1", "topic", 100);
    const irc = thread("0-Explore", "irc", 50);
    expect(orderedThreads([topicNew, irc, plan, topicOld, oversight], "created").map(item => item.id)).toEqual([
      "t4",
      "t1",
      "t2",
      "t3",
      "0-Explore",
    ]);
    // Same creation time falls back to the id.
    const tie = thread("t6", "topic", 100, 900);
    expect(orderedThreads([topicOld, tie], "created").map(item => item.id)).toEqual(["t1", "t6"]);
    // Activity mode would put the newer topic first inside its group.
    expect(orderedThreads([topicOld, topicNew], "activity").map(item => item.id)).toEqual(["t2", "t1"]);
  });

  test("session entries never yield a Worker thread", () => {
    const state = createBoard();
    open(state, "One", "first", 10);
    applyEvent(state, buildPostEvent("t1", "more", undefined, 20));
    // A hand-made Worker-shaped entry is rejected: ids are agent ids, not t<N>.
    expect(parseEvent({ v: 1, kind: "open", id: "0-Explore", title: "x", text: "y", at: 30 })).toBeUndefined();
    const rebuilt = rebuildBoard([entry({ v: 1, kind: "open", id: "0-Explore", title: "x", text: "y", at: 30 })]);
    expect(rebuilt.threads.size).toBe(0);
    expect([...state.threads.values()].every(thread => thread.kind !== "irc")).toBe(true);
  });

  test("orderedOpenThreads sorts by last message time, then id", () => {
    const state = createBoard();
    open(state, "One", "first", 100);
    open(state, "Two", "second", 200);
    expect(orderedOpenThreads(state).map(thread => thread.id)).toEqual(["t2", "t1"]);
    applyEvent(state, buildPostEvent("t1", "newest", undefined, 300));
    expect(orderedOpenThreads(state).map(thread => thread.id)).toEqual(["t1", "t2"]);
  });

  test("a created thread stays off the agent's list until the operator writes in it", () => {
    const state = createBoard();
    applyEvent(state, buildCreateEvent(state, "Fresh", 50));
    open(state, "One", "first", 40);
    expect(orderedOpenThreads(state).map(thread => thread.id)).toEqual(["t1", "t2"]);
    const fresh = state.threads.get("t1")!;
    expect(lastAuthor(fresh)).toBe("operator");
    // The board still counts it and an explicit read still shows it; the agent's list does not.
    expect(formatList(state)).toBe(
      'Open ViBoard threads (1; 1 thread awaiting the operator\'s first message):\n- t2 "One" · 1 message · last: Director · "first"',
    );
    expect(formatReadThread(fresh)).toBe('Thread t1 "Fresh" (open, 1 message):\n[1] Operator: Fresh');
    expect(formatWidgetLines(state)).toEqual(["ViBoard · 2 threads · 0 plans · 0 waiting · /viboard to open"]);
    applyEvent(state, buildReplyEvent("t1", "the brief", 55));
    expect(formatList(state)).toBe(
      'Open ViBoard threads (2):\n- t2 "One" · 1 message · last: Director · "first"\n- t1 "Fresh" · 2 messages · last: Operator · "the brief"',
    );
    applyEvent(state, buildPostEvent("t2", "later", undefined, 60));
    expect(orderedOpenThreads(state).map(thread => thread.id)).toEqual(["t2", "t1"]);
  });

  test("a board of only drafts says so, and the oversight pin is never hidden", () => {
    const state = createBoard();
    applyEvent(state, buildCreateEvent(state, "Fresh", 10));
    expect(formatList(state)).toBe(
      "No open ViBoard threads you can answer yet (1 thread awaiting the operator's first message).",
    );
    applyEvent(state, buildCreateEvent(state, "Oversight", 20, undefined, true));
    expect(formatList(state)).toContain('[oversight] "Oversight"');
    // A director-created thread carries its opening message, so it is visible at once.
    open(state, "One", "first", 30);
    expect(formatList(state)).toContain('- t3 "One" · 1 message · last: Director · "first"');
  });

  test("widget with no threads is undefined", () => {
    expect(formatWidgetLines(createBoard())).toBeUndefined();
  });

  test("widget counts threads, plans, and waiting without any titles or unread segment", () => {
    const state = createBoard();
    open(state, "Ask one", "first", 10);
    applyEvent(state, buildOpenEvent(state, "Plan one", "plan it", undefined, 20, { path: "local://plan-one-plan.md" }));
    applyEvent(state, buildReplyEvent("t1", "answered", 30));
    applyEvent(state, buildCreateEvent(state, "Fresh", 40));
    // Plan one's formless director post counts nothing; only an open form is waiting.
    expect(formatWidgetLines(state)).toEqual(["ViBoard · 3 threads · 1 plan · 0 waiting · /viboard to open"]);
    for (const title of ["Ask one", "Plan one", "Fresh"]) {
      expect(formatWidgetLines(state)!.join("\n")).not.toContain(title);
    }
    expect(formatWidgetLines(state)!.join("\n")).not.toContain("unread");
    applyEvent(state, buildPostEvent("t1", "which one?", '<form><input name="a"></form>', 45));
    // An open form is waiting.
    expect(formatWidgetLines(state)).toEqual(["ViBoard · 3 threads · 1 plan · 1 waiting · /viboard to open"]);
    applyEvent(state, buildOpenEvent(state, "Plan two", "plan it", undefined, 50, { path: "local://plan-two-plan.md" }));
    expect(formatWidgetLines(state)).toEqual(["ViBoard · 4 threads · 2 plans · 1 waiting · /viboard to open"]);
  });

  test("widget handles one thread", () => {
    const state = createBoard();
    open(state, "Only", "first", 10);
    expect(formatWidgetLines(state)).toEqual(["ViBoard · 1 thread · 0 plans · 0 waiting · /viboard to open"]);
  });

  test("formatList handles empty and non-empty boards", () => {
    expect(formatList(createBoard())).toBe("No open ViBoard threads.");
    const state = createBoard();
    open(state, "One", "line one\nline two", 10);
    applyEvent(state, buildReplyEvent("t1", "answer", 20));
    expect(formatList(state)).toBe('Open ViBoard threads (1):\n- t1 "One" · 2 messages · last: Operator · "answer"');
    open(state, "Two", "x".repeat(200), 30);
    expect(formatList(state)).toContain("...");
  });

  test("formatReadThread shows status and form markers", () => {
    const state = createBoard();
    open(state, "One", "first", 10, "<form><input name=a></form>");
    applyEvent(state, buildReplyEvent("t1", "User answers:\n{}", 20, {}));
    const thread = state.threads.get("t1")!;
    expect(formatReadThread(thread)).toBe(
      'Thread t1 "One" (open, 2 messages):\n[1] Director: first [form]\n[2] Operator: User answers:\n{}',
    );
    applyEvent(state, buildCloseEvent("t1", 30));
    expect(formatReadThread(thread)).toContain('(closed, 2 messages)');
  });

  test("formatReadThread keeps under-ceiling output exact even with a spill URL", () => {
    const state = createBoard();
    open(state, "One", "first", 10);
    const thread = state.threads.get("t1")!;
    const expected = 'Thread t1 "One" (open, 1 message):\n[1] Director: first';
    expect(formatReadThread(thread, { fullUrl: "local://7.log" })).toBe(expected);
    expect(formatReadThread(thread, { fullUrl: "local://7.log" })).not.toContain("local://");
  });

  test("formatReadThread bounds long threads with head/tail messages and an omission marker", () => {
    const state = createBoard();
    const body = (label: string) => `${label} ${"x".repeat(800 - label.length - 1)}`;
    open(state, "Bounded", body("OPENING"), 1);
    for (let n = 2; n <= 41; n += 1) {
      applyEvent(state, buildPostEvent("t1", body(`MIDDLE-${n}`), undefined, n));
    }
    applyEvent(state, buildPostEvent("t1", body("NEWEST"), undefined, 42));
    const thread = state.threads.get("t1")!;
    const text = formatReadThread(thread, { fullUrl: "local://7.log" });
    expect(text.length).toBeLessThanOrEqual(MAX_READ_CHARS);
    expect(text).toContain('Thread t1 "Bounded" (open, 42 messages):');
    expect(text).toContain("OPENING");
    expect(text).toContain("NEWEST");
    expect(text).not.toContain("MIDDLE-20");
    const omittedLines = Array.from({ length: 29 }, (_, k) => {
      const n = 5 + k;
      return `[${n}] Director: ${body(`MIDDLE-${n}`)}`;
    });
    const omittedChars = omittedLines.reduce((sum, line) => sum + line.length, 0).toLocaleString("en-US");
    expect(text).toContain(
      `[... messages 5-33 omitted (29 messages, ${omittedChars} chars). Full transcript: local://7.log — read it with line selectors, e.g. read local://7.log:1-200. ...]`,
    );
  });

  test("formatReadThread elides the middle of one oversized message inline", () => {
    const state = createBoard();
    const message = `START-${"x".repeat(MAX_MESSAGE - 8)}END`;
    open(state, "Huge", message, 10);
    const thread = state.threads.get("t1")!;
    const text = formatReadThread(thread, { fullUrl: "local://7.log" });
    expect(text.length).toBeLessThanOrEqual(MAX_READ_CHARS);
    expect(text).toContain("START-");
    expect(text).toContain("END");
    expect(text).toMatch(/\[\.\.\. [\d,]+ chars of message 1 omitted\. Full transcript: local:\/\/7\.log \.\.\.\]/);
    expect(text.split("\n").length).toBeGreaterThan(2);
  });

  test("formatReadThread omits the link clause when no transcript URL is available", () => {
    const state = createBoard();
    const body = (label: string) => `${label} ${"x".repeat(800 - label.length - 1)}`;
    open(state, "Bounded", body("OPENING"), 1);
    for (let n = 2; n <= 41; n += 1) {
      applyEvent(state, buildPostEvent("t1", body(`MIDDLE-${n}`), undefined, n));
    }
    applyEvent(state, buildPostEvent("t1", body("NEWEST"), undefined, 42));
    const text = formatReadThread(state.threads.get("t1")!);
    expect(text.length).toBeLessThanOrEqual(MAX_READ_CHARS);
    expect(text).toContain("messages 5-33 omitted (29 messages,");
    expect(text).toContain("; the full transcript was not saved. ...]");
    expect(text).not.toContain("local://");
    expect(text).not.toContain("undefined");
  });

  test("formatReadThread leaves text exactly at the ceiling unchanged", () => {
    const probe = createBoard();
    open(probe, "Boundary", "x", 10);
    const baseLength = formatReadThread(probe.threads.get("t1")!).length;
    const body = "x".repeat(1 + (MAX_READ_CHARS - baseLength));
    const state = createBoard();
    open(state, "Boundary", body, 10);
    const thread = state.threads.get("t1")!;
    const exact = `Thread t1 "Boundary" (open, 1 message):\n[1] Director: ${body}`;
    expect(exact.length).toBe(MAX_READ_CHARS);
    expect(formatReadThread(thread)).toBe(exact);
    expect(formatReadThread(thread, { fullUrl: "local://7.log" })).toBe(exact);
  });

  test("formatReadThread with an infinite limit returns the complete old-format transcript", () => {
    const state = createBoard();
    const body = (label: string) => `${label} ${"x".repeat(800 - label.length - 1)}`;
    open(state, "Bounded", body("OPENING"), 1);
    for (let n = 2; n <= 41; n += 1) {
      applyEvent(state, buildPostEvent("t1", body(`MIDDLE-${n}`), undefined, n));
    }
    applyEvent(state, buildPostEvent("t1", body("NEWEST"), undefined, 42));
    const thread = state.threads.get("t1")!;
    const full = formatReadThread(thread, { limit: Infinity });
    expect(full.length).toBeGreaterThan(MAX_READ_CHARS);
    expect(full).toContain('Thread t1 "Bounded" (open, 42 messages):\n[1] Director: OPENING');
    expect(full).toContain(`[20] Director: ${body("MIDDLE-20")}`);
    expect(full).toContain(`[42] Director: ${body("NEWEST")}`);
    expect(full).not.toContain("omitted");
  });

  test("formatList still names every open thread with bounded snippets", () => {
    const state = createBoard();
    for (let n = 1; n <= 50; n += 1) open(state, `Thread ${n}`, `${"x".repeat(300)}`, n);
    const lines = formatList(state).split("\n");
    expect(lines[0]).toBe("Open ViBoard threads (50):");
    expect(lines).toHaveLength(51);
    for (let n = 1; n <= 50; n += 1) {
      const row = lines[n]!;
      expect(row).toContain(`- t${n} "Thread ${n}"`);
      expect(row).not.toContain("omitted");
      const snippet = /"([^"]*)"$/.exec(row);
      expect(snippet).toBeTruthy();
      expect(snippet![1]!.length).toBeLessThanOrEqual(160);
    }
  });

  test("formatReplyMessage is exact", () => {
    const state = createBoard();
    open(state, "Migration storage", "first", 10);
    expect(formatReplyMessage(state.threads.get("t1")!, "Redis for prod.")).toBe(
      "[ViBoard thread t1] Migration storage\n\nRedis for prod.",
    );
  });

  test("formatFormAnswer is exact JSON", () => {
    expect(formatFormAnswer({ store: "redis", keep: true })).toBe(
      'User answers:\n{\n  "store": "redis",\n  "keep": true\n}',
    );
  });

  test("result strings are exact", () => {
    expect(formatOpenResult("t1", 1)).toBe(
      "Opened ViBoard thread t1 (1 thread open). Post follow-ups with viboard_post; do not poll.",
    );
    expect(formatOpenResult("t2", 2)).toContain("(2 threads open)");
    expect(formatPostResult("t1")).toBe("Posted to ViBoard thread t1.");
    expect(formatCloseRequestResult("t1")).toBe(
      "Close request posted on ViBoard thread t1; pending the operator's answer — it stays open until they agree.",
    );
    expect(formatCloseByOperatorRequestResult("t1")).toBe(
      "Closed ViBoard thread t1; the operator's ctrl-r review request supplied their agreement.",
    );
    const size = { width: 68, height: 26 };
    const hint =
      " Conversation size: 68 character columns × 26 visible rows (terminal cells). Avoid tables wider than 68 columns; prefer lists.";
    expect(formatOpenResult("t1", 1, size)).toBe(
      `Opened ViBoard thread t1 (1 thread open). Post follow-ups with viboard_post; do not poll.${hint}`,
    );
    expect(formatPostResult("t1", size)).toBe(`Posted to ViBoard thread t1.${hint}`);
  });
});

describe("normalization", () => {
  test("normalizeTitle collapses whitespace and strips escapes", () => {
    expect(normalizeTitle("  a \n b  ")).toEqual({ ok: true, text: "a b" });
    expect(normalizeTitle("\x1b[31mred\x1b[0m")).toEqual({ ok: true, text: "red" });
    expect(normalizeTitle("\x00x\x7f")).toEqual({ ok: true, text: "x" });
    expect(normalizeTitle("")).toEqual({ ok: false, error: "ViBoard: title is required (max 120 characters)." });
    const long = normalizeTitle("x".repeat(MAX_TITLE + 1));
    expect(long).toEqual({ ok: false, error: "ViBoard: title is too long (121 > 120 characters)." });
  });

  test("normalizeMessage preserves newlines and tabs, strips escapes", () => {
    expect(normalizeMessage("  a\n\nb\tc  ")).toEqual({ ok: true, text: "a\n\nb\tc" });
    expect(normalizeMessage("\x1b[31mred\x1b[0m")).toEqual({ ok: true, text: "red" });
    expect(normalizeMessage("\x00a\x01b\x7f")).toEqual({ ok: true, text: "ab" });
    expect(normalizeMessage("")).toEqual({ ok: false, error: "ViBoard: message is required (max 20000 characters)." });
    expect(normalizeMessage("x".repeat(MAX_MESSAGE + 1))).toEqual({
      ok: false,
      error: "ViBoard: message is too long (20001 > 20000 characters).",
    });
  });

  test("normalizeHtml checks length, form, and named control", () => {
    expect(normalizeHtml("")).toEqual({ ok: true, html: undefined });
    expect(normalizeHtml("<form><input name=a></form>")).toEqual({ ok: true, html: "<form><input name=a></form>" });
    expect(normalizeHtml("x".repeat(MAX_HTML + 1))).toEqual({
      ok: false,
      error: "ViBoard: form is too long (20001 > 20000 characters).",
    });
    expect(normalizeHtml("<div>x</div>")).toEqual({ ok: false, error: "ViBoard: form must contain one <form>." });
    expect(normalizeHtml("<form><input></form>")).toEqual({
      ok: false,
      error: "ViBoard: the form needs at least one control with a name.",
    });
  });

  test("normalizeHtml rejects data-name metadata without a named control", () => {
    const html = '<form><p>Pick one</p><div data-name="x"></div></form>';
    expect(normalizeHtml(html)).toEqual({
      ok: false,
      error: "ViBoard: the form needs at least one control with a name.",
    });
  });

  test("normalizeHtml accepts named input, select, and textarea controls", () => {
    for (const control of ['<input name="x">', '<select name="x"></select>', '<textarea name="x"></textarea>']) {
      const html = `<form>${control}</form>`;
      expect(normalizeHtml(html)).toEqual({ ok: true, html });
    }
  });

  test("sanitizeText strips escapes and controls but keeps newline and tab", () => {
    expect(sanitizeText("\x1b[31mred\x1b[0m")).toBe("red");
    expect(sanitizeText("\x00a\x01b\x7f")).toBe("ab");
    expect(sanitizeText("a\n\tb")).toBe("a\n\tb");
  });

  test("sanitizeFormData sanitizes nested values without mutating input", () => {
    const input = { a: "\x1b[31mx\x1b[0m", b: ["\x00y", 1, true], c: { d: "\x1b[32mz" } };
    expect(sanitizeFormData(input)).toEqual({ a: "x", b: ["y", 1, true], c: { d: "z" } });
    expect(input.a).toBe("\x1b[31mx\x1b[0m");
  });
});

describe("drafts", () => {
  test("build and parse round-trip a draft", () => {
    expect(buildDraftEvent("t1", "half", 5)).toEqual({ v: 1, id: "t1", text: "half", at: 5 });
    expect(parseDraftEvent({ v: 1, id: "t1", text: "half", at: 5 })).toEqual({
      v: 1,
      id: "t1",
      text: "half",
      at: 5,
    });
  });

  test("parseDraftEvent rejects malformed drafts", () => {
    for (const value of [
      undefined,
      null,
      [],
      { v: 2, id: "t1", text: "x", at: 1 },
      { v: 1, id: "x1", text: "x", at: 1 },
      { v: 1, id: "t1", text: 1, at: 1 },
      { v: 1, id: "t1", text: "x".repeat(MAX_MESSAGE + 1), at: 1 },
      { v: 1, id: "t1", text: "x", at: Number.NaN },
    ]) {
      expect(parseDraftEvent(value)).toBeUndefined();
    }
  });

  test("rebuildDrafts keeps the last entry and treats empty text as a clear", () => {
    const drafts = rebuildDrafts([
      { type: "custom", customType: DRAFT_TYPE, data: { v: 1, id: "t1", text: "first", at: 1 } },
      { type: "custom", customType: DRAFT_TYPE, data: { v: 1, id: "t1", text: "second", at: 2 } },
      { type: "custom", customType: DRAFT_TYPE, data: { v: 1, id: "t2", text: "kept", at: 3 } },
      { type: "custom", customType: DRAFT_TYPE, data: { v: 1, id: "t2", text: "", at: 4 } },
      { type: "custom", customType: EVENT_TYPE, data: { v: 1, kind: "open", id: "t3", title: "x", text: "y", at: 5 } },
      { type: "custom", customType: DRAFT_TYPE, data: { v: 1, id: "t4", text: "x".repeat(MAX_MESSAGE + 1), at: 6 } },
      null,
      "junk",
    ]);
    expect([...drafts.entries()]).toEqual([["t1", "second"]]);
  });
});

describe("pane shapes", () => {
  const shape = { leftColumnPercent: 40, threadsPercent: 55.556, conversationPercent: 70 };

  test("build and parse round-trip a pane shape with two-decimal rounding", () => {
    const built = buildPaneShapeEvent("t1", shape, 5);
    expect(built).toEqual({
      v: 1,
      id: "t1",
      shape: { leftColumnPercent: 40, threadsPercent: 55.56, conversationPercent: 70 },
      at: 5,
    });
    expect(parsePaneShapeEvent(built)).toEqual(built);
  });

  test("build clamps percentages to the supported 20..80 band", () => {
    expect([PANE_PERCENT_MIN, PANE_PERCENT_MAX]).toEqual([20, 80]);
    expect(
      buildPaneShapeEvent("t1", { leftColumnPercent: 5, threadsPercent: 95, conversationPercent: 33.333 }, 5).shape,
    ).toEqual({ leftColumnPercent: 20, threadsPercent: 80, conversationPercent: 33.33 });
  });

  test("build and parse accept the shared mirror sentinel and a null clear", () => {
    const cleared = buildPaneShapeEvent(PANE_SHAPE_MIRROR_KEY, null, 9);
    expect(cleared).toEqual({ v: 1, id: "__worker__", shape: null, at: 9 });
    expect(parsePaneShapeEvent(cleared)).toEqual(cleared);
    expect(parsePaneShapeEvent(buildPaneShapeEvent(PANE_SHAPE_MIRROR_KEY, shape, 9))).toEqual(
      buildPaneShapeEvent(PANE_SHAPE_MIRROR_KEY, shape, 9),
    );
  });

  test("parsePaneShapeEvent rejects malformed or foreign ids and shapes", () => {
    for (const id of ["", "x1", "t", "t1x", "__workers__", 7, null]) {
      expect(parsePaneShapeEvent({ v: 1, id, shape, at: 1 })).toBeUndefined();
    }
    for (const value of [
      undefined,
      null,
      [],
      "junk",
      { v: 2, id: "t1", shape, at: 1 },
      { v: 1, id: "t1", shape, at: Number.NaN },
      { v: 1, id: "t1", shape, at: "5" },
      { v: 1, id: "t1", shape: "wide", at: 1 },
      { v: 1, id: "t1", shape: [40, 50, 60], at: 1 },
      { v: 1, id: "t1", shape: { leftColumnPercent: 40, threadsPercent: 50 }, at: 1 },
      { v: 1, id: "t1", shape: { leftColumnPercent: 19.99, threadsPercent: 50, conversationPercent: 60 }, at: 1 },
      { v: 1, id: "t1", shape: { leftColumnPercent: 40, threadsPercent: 80.01, conversationPercent: 60 }, at: 1 },
      { v: 1, id: "t1", shape: { leftColumnPercent: Number.NaN, threadsPercent: 50, conversationPercent: 60 }, at: 1 },
      { v: 1, id: "t1", shape: { leftColumnPercent: "40", threadsPercent: 50, conversationPercent: 60 }, at: 1 },
    ]) {
      expect(parsePaneShapeEvent(value)).toBeUndefined();
    }
  });

  test("rebuildPaneShapes keeps the last entry, clears on null, and ignores other entries", () => {
    const shapes = rebuildPaneShapes([
      { type: "custom", customType: PANE_SHAPE_TYPE, data: { v: 1, id: "t1", shape, at: 1 } },
      {
        type: "custom",
        customType: PANE_SHAPE_TYPE,
        data: { v: 1, id: "t1", shape: { leftColumnPercent: 45, threadsPercent: 50, conversationPercent: 60 }, at: 2 },
      },
      { type: "custom", customType: PANE_SHAPE_TYPE, data: { v: 1, id: "t2", shape, at: 3 } },
      { type: "custom", customType: PANE_SHAPE_TYPE, data: { v: 1, id: "t2", shape: null, at: 4 } },
      {
        type: "custom",
        customType: PANE_SHAPE_TYPE,
        data: {
          v: 1,
          id: PANE_SHAPE_MIRROR_KEY,
          shape: { leftColumnPercent: 30, threadsPercent: 60, conversationPercent: 70 },
          at: 5,
        },
      },
      { type: "custom", customType: PANE_SHAPE_TYPE, data: { v: 1, id: "bad", shape, at: 6 } },
      { type: "custom", customType: DRAFT_TYPE, data: { v: 1, id: "t1", text: "half", at: 7 } },
      {
        type: "custom",
        customType: EVENT_TYPE,
        data: { v: 1, kind: "open", id: "t3", title: "x", text: "y", at: 8 },
      },
      { type: "message", message: { role: "user", content: [] } },
      null,
      "junk",
    ]);
    expect([...shapes.entries()]).toEqual([
      ["t1", { leftColumnPercent: 45, threadsPercent: 50, conversationPercent: 60 }],
      [PANE_SHAPE_MIRROR_KEY, { leftColumnPercent: 30, threadsPercent: 60, conversationPercent: 70 }],
    ]);
  });
});

describe("oversight thread", () => {
  function oversight(state: BoardState, at = 10): void {
    applyEvent(state, buildCreateEvent(state, "Oversight", at, undefined, true));
  }

  test("buildOversightThreadEvent seeds a flagged General thread at the next id", () => {
    const state = createBoard();
    open(state, "Topic", "first", 5);
    const event = buildOversightThreadEvent(state, 10);
    expect(event).toEqual({ v: 1, kind: "create", id: "t2", title: "General", at: 10, oversight: true });
    expect(applyEvent(state, event)).toBe(true);
    expect(state.threads.get("t2")).toMatchObject({
      id: "t2",
      title: "General",
      status: "open",
      kind: "oversight",
      messages: [{ author: "operator", text: "General", at: 10 }],
    });
    expect(state.seq).toBe(2);
    expect(buildCreateEvent(state, "Next", 20).id).toBe("t3");
  });

  test("replay reseeds a missing Oversight once and is idempotent", () => {
    const entries = [
      entry(buildTodoThreadEvent(createBoard(), 5, "t0")),
      entry({ v: 1, kind: "create", id: "t1", title: "close", at: 10 }),
    ];
    const before = rebuildBoard(entries);
    expect([...before.threads.values()].filter(thread => thread.kind === "oversight")).toHaveLength(0);
    const seed = buildOversightThreadEvent(before, 20);
    const seededEntries = [...entries, entry(seed)];
    const once = rebuildBoard(seededEntries);
    const twice = rebuildBoard(seededEntries);
    const oversightThreads = [...once.threads.values()].filter(thread => thread.kind === "oversight");
    expect(oversightThreads).toHaveLength(1);
    expect(oversightThreads[0]).toMatchObject({ id: "t2", title: "General", status: "open" });
    expect(orderedOpenThreads(once)[0]).toMatchObject({ id: "t2", kind: "oversight" });
    expect(twice).toEqual(once);
  });

  test("the seeded Oversight rejects duplicates and closes, while legacy promotion stays singular", () => {
    const state = createBoard();
    applyEvent(state, buildCreateEvent(state, "Topic", 5));
    const seeded = buildOversightThreadEvent(state, 10);
    expect(applyEvent(state, seeded)).toBe(true);
    expect(applyEvent(state, { ...seeded, id: "t3", title: "Other", at: 11 })).toBe(false);
    expect(applyEvent(state, buildCloseEvent("t2", 20))).toBe(false);
    expect(state.threads.get("t2")!.status).toBe("open");
    expect([...state.threads.values()].filter(thread => thread.kind === "oversight")).toHaveLength(1);

    const legacy = rebuildBoard([
      entry({ v: 1, kind: "create", id: "t1", title: "Oversight", at: 10 }),
    ]);
    const promoted = [...legacy.threads.values()].filter(thread => thread.kind === "oversight");
    expect(promoted).toHaveLength(1);
    expect(promoted[0]).toMatchObject({ id: "t1", title: "General", status: "open" });
  });

  test("create round-trips the flag and rebuilds the kind", () => {
    const state = createBoard();
    const event = buildCreateEvent(state, "Oversight", 5, undefined, true);
    expect(event).toEqual({ v: 1, kind: "create", id: "t1", title: "Oversight", at: 5, oversight: true });
    expect(parseEvent(event)).toEqual(event);
    oversight(state);
    expect(state.threads.get("t1")!.kind).toBe("oversight");
    const rebuilt = rebuildBoard([entry(event)]);
    expect(rebuilt.threads.get("t1")!.kind).toBe("oversight");
    // Only exactly `true` is accepted; anything else rejects the whole event.
    for (const bad of [false, 1, "true", null, {}]) {
      expect(parseEvent({ ...event, oversight: bad })).toBeUndefined();
    }
    // The flag alone marks oversight at apply time; a title only promotes after a full replay.
    const plain = createBoard();
    applyEvent(plain, { v: 1, kind: "create", id: "t1", title: "Oversight", at: 5 });
    expect(plain.threads.get("t1")!.kind).toBe("topic");
    // A second flagged create is refused, so a forged transcript cannot add another permanent thread.
    expect(applyEvent(state, { v: 1, kind: "create", id: "t2", title: "Other", at: 6, oversight: true })).toBe(false);
  });

  test("replay promotes the newest still-open Oversight and keeps the closed one closed", () => {
    // The t1 create/close then later t6 create sequence that broke the live session.
    const rebuilt = rebuildBoard([
      entry({ v: 1, kind: "create", id: "t1", title: "Oversight", at: 10 }),
      entry({ v: 1, kind: "close", id: "t1", at: 20 }),
      entry({ v: 1, kind: "create", id: "t6", title: "Oversight", at: 30 }),
      entry({ v: 1, kind: "post", id: "t6", text: "status", at: 31 }),
    ]);
    expect(rebuilt.threads.get("t1")!.status).toBe("closed");
    expect(rebuilt.threads.get("t1")!.kind).toBe("topic");
    expect(rebuilt.threads.get("t6")!.kind).toBe("oversight");
    expect(rebuilt.threads.get("t6")!.messages).toHaveLength(2);
    expect(orderedOpenThreads(rebuilt).map(thread => thread.id)).toEqual(["t6"]);
  });

  test("two open historical Oversight threads promote only the newest", () => {
    const rebuilt = rebuildBoard([
      entry({ v: 1, kind: "create", id: "t1", title: "Oversight", at: 10 }),
      entry({ v: 1, kind: "create", id: "t2", title: "Oversight", at: 20 }),
    ]);
    expect(rebuilt.threads.get("t1")!.kind).toBe("topic");
    expect(rebuilt.threads.get("t2")!.kind).toBe("oversight");
  });

  test("an explicitly flagged oversight wins and an Oversight-titled plan is never promoted", () => {
    const planPath = "local://oversight-plan.md";
    const flagged = rebuildBoard([
      entry({ v: 1, kind: "create", id: "t1", title: "Oversight", at: 10 }),
      entry({ v: 1, kind: "create", id: "t2", title: "Other", at: 20, oversight: true }),
    ]);
    expect(flagged.threads.get("t1")!.kind).toBe("topic");
    expect(flagged.threads.get("t2")!.kind).toBe("oversight");
    const planned = rebuildBoard([
      entry({ v: 1, kind: "create", id: "t1", title: "Oversight", at: 10, plan: { path: planPath } }),
    ]);
    expect(planned.threads.get("t1")!.kind).toBe("plan");
  });

  test("titles that only resemble Oversight stay topic", () => {
    const rebuilt = rebuildBoard([
      entry({ v: 1, kind: "create", id: "t1", title: "oversight", at: 10 }),
      entry({ v: 1, kind: "create", id: "t2", title: "Oversight thread", at: 20 }),
    ]);
    expect(rebuilt.threads.get("t1")!.kind).toBe("topic");
    expect(rebuilt.threads.get("t2")!.kind).toBe("topic");
  });

  test("replay retitles a legacy pinned Oversight thread to General", () => {
    const promoted = rebuildBoard([entry({ v: 1, kind: "create", id: "t1", title: "Oversight", at: 10 })]);
    expect(promoted.threads.get("t1")!.kind).toBe("oversight");
    expect(promoted.threads.get("t1")!.status).toBe("open");
    expect(promoted.threads.get("t1")!.title).toBe("General");
    // Only the title moves; the seeded first message keeps its old text.
    expect(promoted.threads.get("t1")!.messages[0]!.text).toBe("Oversight");
    const flagged = rebuildBoard([
      entry({ v: 1, kind: "create", id: "t1", title: "Oversight", at: 10, oversight: true }),
    ]);
    expect(flagged.threads.get("t1")!.title).toBe("General");
  });

  test("replay leaves an already-General oversight thread titled General", () => {
    const events = [
      entry({ v: 1, kind: "create", id: "t1", title: "Oversight", at: 10 }),
      entry({ v: 1, kind: "post", id: "t1", text: "status", at: 20 }),
    ];
    const once = rebuildBoard(events);
    const twice = rebuildBoard(events);
    expect(once.threads.get("t1")!.title).toBe("General");
    expect(twice.threads.get("t1")!.title).toBe("General");
    const already = rebuildBoard([
      entry({ v: 1, kind: "create", id: "t1", title: "General", at: 10, oversight: true }),
    ]);
    expect(already.threads.get("t1")!.kind).toBe("oversight");
    expect(already.threads.get("t1")!.title).toBe("General");
  });

  test("a live-applied board equals a replay of the same entries", () => {
    const planner = createBoard();
    const events: BoardEvent[] = [];
    const add = (event: BoardEvent): void => {
      events.push(event);
      applyEvent(planner, event);
    };
    add(buildCreateEvent(planner, "General", 10, undefined, true));
    add(buildOpenEvent(planner, "Storage", "first", undefined, 20));
    add(buildPostEvent("t2", "second", undefined, 30));
    add(buildReplyEvent("t2", "third", 40));
    add(buildAdvisorEvent("t2", "watch this", 50));
    add(buildOpenEvent(planner, "Plan", "draft", undefined, 60, { path: "local://demo-plan.md" }));
    add(
      buildProposeEvent(
        "t3",
        "local://demo-plan.md",
        "Plan: local://demo-plan.md\n\nbody",
        '<form><button name="decision" value="execute">Execute</button></form>',
        70,
      ),
    );
    add(buildCostEvent("t2", "run-1", 0.25, 80));
    add(buildCloseEvent("t2", 90));
    const live = createBoard();
    for (const event of events) applyEvent(live, event);
    const replayed = rebuildBoard(events.map(event => entry(event)));
    expect(
      JSON.stringify({
        seq: replayed.seq,
        threads: [...replayed.threads.values()],
        spend: [...replayed.spend.entries()].sort(),
        runs: [...replayed.runs.entries()].sort(),
      }),
    ).toBe(
      JSON.stringify({
        seq: live.seq,
        threads: [...live.threads.values()],
        spend: [...live.spend.entries()].sort(),
        runs: [...live.runs.entries()].sort(),
      }),
    );
  });

  test("an Oversight-titled topic thread that is not pinned keeps its title", () => {
    const rebuilt = rebuildBoard([
      entry({ v: 1, kind: "create", id: "t1", title: "Oversight", at: 10 }),
      entry({ v: 1, kind: "close", id: "t1", at: 20 }),
      entry({ v: 1, kind: "create", id: "t2", title: "Other", at: 30, oversight: true }),
    ]);
    expect(rebuilt.threads.get("t1")!.kind).toBe("topic");
    expect(rebuilt.threads.get("t1")!.title).toBe("Oversight");
    // The older still-open one loses promotion to the newer one and keeps its title as well.
    const twoOpen = rebuildBoard([
      entry({ v: 1, kind: "create", id: "t1", title: "Oversight", at: 10 }),
      entry({ v: 1, kind: "create", id: "t2", title: "Oversight", at: 20 }),
    ]);
    expect(twoOpen.threads.get("t1")!.title).toBe("Oversight");
    expect(twoOpen.threads.get("t2")!.title).toBe("General");
  });

  test("a close event is refused and the thread stays open", () => {
    const state = createBoard();
    oversight(state);
    const thread = state.threads.get("t1")!;
    expect(applyEvent(state, buildCloseEvent("t1", 20))).toBe(false);
    expect(thread.status).toBe("open");
    // A replayed transcript carrying a forged close still rebuilds it open.
    const fresh = createBoard();
    const rebuilt = rebuildBoard([
      entry(buildCreateEvent(fresh, "Oversight", 5, undefined, true)),
      entry({ v: 1, kind: "close", id: "t1", at: 6 }),
    ]);
    expect(rebuilt.threads.get("t1")!.status).toBe("open");
  });

  test("ordering pins it above newer threads and formats tag it", () => {
    const state = createBoard();
    oversight(state, 10);
    open(state, "One", "first", 100);
    expect(orderedOpenThreads(state).map(thread => thread.id)).toEqual(["t1", "t2"]);
    // A newer activity never outranks the pin.
    applyEvent(state, buildPostEvent("t2", "later", undefined, 200));
    expect(orderedOpenThreads(state).map(thread => thread.id)).toEqual(["t1", "t2"]);
    expect(formatList(state)).toBe(
      'Open ViBoard threads (2):\n- t1 [oversight] "Oversight" · 1 message · last: Operator · "Oversight"\n- t2 "One" · 2 messages · last: Director · "later"',
    );
    expect(formatReadThread(state.threads.get("t1")!)).toBe(
      'Thread t1 "Oversight" (open, oversight, 1 message):\n[1] Operator: Oversight',
    );
    expect(formatWidgetLines(state)).toEqual(["ViBoard · 2 threads · 0 plans · 0 waiting · /viboard to open"]);
  });
});

describe("plan threads", () => {
  const planPath = "local://auth-refresh-plan.md";

  test("plan open sets kind, path, and drafting stage", () => {
    const state = createBoard();
    const event = buildOpenEvent(state, "Auth refresh", "plan it", undefined, 10, { path: planPath });
    expect(event.plan).toEqual({ path: planPath });
    expect(applyEvent(state, event)).toBe(true);
    const thread = state.threads.get("t1")!;
    expect(thread.kind).toBe("plan");
    expect(thread.planPath).toBe(planPath);
    expect(thread.planStage).toBe("drafting");
  });

  test("legacy create and open replay as topic threads", () => {
    const state = createBoard();
    applyEvent(state, buildCreateEvent(state, "Fresh", 5));
    open(state, "One", "first", 10);
    expect(state.threads.get("t1")!.kind).toBe("topic");
    expect(state.threads.get("t2")!.kind).toBe("topic");
    expect(state.threads.get("t2")!.planPath).toBeUndefined();
  });

  test("propose moves the thread to review with a plan choice form", () => {
    const state = createBoard();
    applyEvent(state, buildOpenEvent(state, "Auth refresh", "plan it", undefined, 10, { path: planPath }));
    const propose = buildProposeEvent("t1", planPath, "Plan: body", `<form><input name="a"></form>`, 20);
    expect(applyEvent(state, propose)).toBe(true);
    const thread = state.threads.get("t1")!;
    expect(thread.planStage).toBe("review");
    expect(thread.messages).toHaveLength(2);
    expect(thread.messages[1]!.choice).toBe("plan");
    expect(activeFormMessage(thread)).toBe(thread.messages[1]!);
  });

  test("a propose query persists on the event and the message", () => {
    const state = createBoard();
    applyEvent(state, buildOpenEvent(state, "Auth refresh", "plan it", undefined, 10, { path: planPath }));
    const propose = buildProposeEvent("t1", planPath, "Plan: body", `<form><input name="a"></form>`, 20, [
      "Which border tone?",
      "Ship tables?",
    ]);
    expect(parseEvent(propose)).toEqual(propose);
    applyEvent(state, propose);
    expect(state.threads.get("t1")!.messages[1]!.query).toEqual(["Which border tone?", "Ship tables?"]);
    // No query means no key at all, so the standard event stays byte-identical.
    const plain = buildProposeEvent("t1", planPath, "Plan", `<form><input name="a"></form>`, 30);
    expect("query" in plain).toBe(false);
    expect(parseEvent(plain)).toEqual(plain);
  });

  test("a malformed propose query rejects the event", () => {
    const base = {
      v: 1,
      kind: "propose",
      id: "t1",
      path: planPath,
      text: "Plan",
      html: `<form><input name="a"></form>`,
      at: 20,
    };
    expect(parseEvent({ ...base, query: ["ok"] })).toMatchObject({ query: ["ok"] });
    const bad = [
      ["a", "b", "c", "d", "e", "f", "g"],
      [""],
      ["x".repeat(MAX_QUERY_LENGTH + 1)],
      [7],
      "not a list",
    ];
    for (const query of bad) expect(parseEvent({ ...base, query })).toBeUndefined();
  });

  test("a refine reply on a query propose returns the plan to drafting", () => {
    const state = createBoard();
    applyEvent(state, buildOpenEvent(state, "Auth refresh", "plan it", undefined, 10, { path: planPath }));
    applyEvent(
      state,
      buildProposeEvent("t1", planPath, "Plan", `<form><input type="hidden" name="decision" value="refine"></form>`, 20, [
        "Which?",
      ]),
    );
    applyEvent(state, buildReplyEvent("t1", "refine", 30, { decision: "refine", q1: "this" }));
    expect(state.threads.get("t1")!.planStage).toBe("drafting");
  });

  test("decision replies set the plan stage", () => {
    const make = () => {
      const state = createBoard();
      applyEvent(state, buildOpenEvent(state, "Auth refresh", "plan it", undefined, 10, { path: planPath }));
      applyEvent(state, buildProposeEvent("t1", planPath, "Plan: body", `<form><input name="a"></form>`, 20));
      return state;
    };
    const approved = make();
    applyEvent(approved, buildReplyEvent("t1", "answer", 30, { decision: "execute" }));
    expect(approved.threads.get("t1")!.planStage).toBe("approved");

    const refined = make();
    applyEvent(refined, buildReplyEvent("t1", "answer", 30, { decision: "refine" }));
    expect(refined.threads.get("t1")!.planStage).toBe("drafting");

    const unknown = make();
    applyEvent(unknown, buildReplyEvent("t1", "answer", 30, { decision: "whatever" }));
    expect(unknown.threads.get("t1")!.planStage).toBe("review");
  });

  test("a compact decision stored by an older build replays to approved", () => {
    const state = rebuildBoard([
      entry({ v: 1, kind: "open", id: "t1", title: "Auth refresh", text: "plan it", at: 10, plan: { path: planPath } }),
      entry({ v: 1, kind: "propose", id: "t1", path: planPath, text: "Plan: body", html: `<form><input name="a"></form>`, at: 20 }),
      entry({ v: 1, kind: "reply", id: "t1", text: "answer", at: 30, data: { decision: "compact" } }),
    ]);
    expect(state.threads.get("t1")!.planStage).toBe("approved");
  });

  test("replay requires a named proposal form for the decision and close path", () => {
    const state = rebuildBoard([
      entry({ v: 1, kind: "open", id: "t1", title: "Auth refresh", text: "plan it", at: 10, plan: { path: planPath } }),
      entry({ v: 1, kind: "open", id: "t2", title: "Other refresh", text: "plan it", at: 11, plan: { path: planPath } }),
      entry({
        v: 1,
        kind: "propose",
        id: "t1",
        path: planPath,
        text: "Plan: body",
        html: '<form><input name="decision" value="execute"></form>',
        at: 20,
      }),
      entry({
        v: 1,
        kind: "propose",
        id: "t2",
        path: planPath,
        text: "Plan: body",
        html: '<form><p>Pick one</p><div data-name="x"></div></form>',
        at: 21,
      }),
      entry({ v: 1, kind: "reply", id: "t1", text: "answer", at: 30, data: { decision: "execute" } }),
      entry({ v: 1, kind: "reply", id: "t2", text: "answer", at: 31, data: { decision: "execute" } }),
      entry({ v: 1, kind: "close", id: "t1", at: 40 }),
      entry({ v: 1, kind: "close", id: "t2", at: 41 }),
      entry({ v: 1, kind: "prune", threads: ["t1", "t2"], seq: 2, at: 50 }),
    ]);
    // Pruning makes the replay pre-scan visible: the named proposal is decided, closed, and removed;
    // the data-name-only proposal cannot answer its decision, so its close and prune do not apply.
    expect(state.threads.has("t1")).toBe(false);
    expect(state.threads.get("t2")?.status).toBe("open");
    expect(state.threads.get("t2")?.planStage).toBe("review");
  });

  test("a close before the decision is refused and after approval it applies", () => {
    const state = createBoard();
    applyEvent(state, buildOpenEvent(state, "Auth refresh", "plan it", undefined, 10, { path: planPath }));
    expect(applyEvent(state, buildCloseEvent("t1", 20))).toBe(false);
    expect(state.threads.get("t1")!.status).toBe("open");
    applyEvent(state, buildProposeEvent("t1", planPath, "Plan: body", `<form><input name="a"></form>`, 30));
    expect(applyEvent(state, buildCloseEvent("t1", 40))).toBe(false);
    expect(state.threads.get("t1")!.status).toBe("open");
    applyEvent(state, buildReplyEvent("t1", "answer", 50, { decision: "save" }));
    expect(applyEvent(state, buildCloseEvent("t1", 60))).toBe(true);
    expect(state.threads.get("t1")!.status).toBe("closed");
    // A replayed close without the decision cannot drop the thread either.
    const replayed = rebuildBoard([
      entry({ v: 1, kind: "open", id: "t1", title: "Auth refresh", text: "plan it", at: 10, plan: { path: planPath } }),
      entry({ v: 1, kind: "close", id: "t1", at: 20 }),
    ]);
    expect(replayed.threads.get("t1")!.status).toBe("open");
  });

  test("a refine decision then a second propose makes only the new form active", () => {
    const state = createBoard();
    applyEvent(state, buildOpenEvent(state, "Auth refresh", "plan it", undefined, 10, { path: planPath }));
    const thread = state.threads.get("t1")!;
    const stages = [thread.planStage];

    const first = buildProposeEvent("t1", planPath, "Plan: first", `<form><input name="a"></form>`, 20);
    applyEvent(state, first);
    stages.push(thread.planStage);
    const firstForm = activeFormMessage(thread);
    expect([firstForm?.at, messageText(firstForm!)]).toEqual([20, "Plan: first"]);

    applyEvent(state, buildReplyEvent("t1", "answer", 30, { decision: "refine" }));
    stages.push(thread.planStage);
    expect(activeFormMessage(thread)).toBeUndefined();

    const second = buildProposeEvent("t1", planPath, "Plan: second", `<form><input name="b"></form>`, 40);
    applyEvent(state, second);
    stages.push(thread.planStage);

    expect(stages).toEqual(["drafting", "review", "drafting", "review"]);
    const active = activeFormMessage(thread);
    expect(active).toBe(thread.messages.at(-1)!);
    expect(active).not.toBe(firstForm);
    expect(active?.choice).toBe("plan");
    expect([active?.at, messageText(active!)]).toEqual([40, "Plan: second"]);
    expect(latestFormMessage(thread)).toBe(active);
  });

  test("propose on a topic thread is ignored", () => {
    const state = createBoard();
    open(state, "One", "first", 10);
    expect(applyEvent(state, buildProposeEvent("t1", planPath, "Plan", `<form><input name="a"></form>`, 20))).toBe(false);
    expect(state.threads.get("t1")!.planStage).toBeUndefined();
  });

  test("a close request post round-trips its marker and replays as the active form", () => {
    const state = createBoard();
    open(state, "One", "first", 10);
    const event = buildCloseRequestEvent("t1", 20);
    expect(event).toMatchObject({
      kind: "post",
      id: "t1",
      text: CLOSE_REQUEST_TEXT,
      html: closeRequestHtml(),
      closeRequest: true,
    });
    expect(parseEvent(event)).toEqual(event);
    expect(parseEvent({ ...event, closeRequest: "true" })).toBeUndefined();
    expect(parseEvent({ ...event, html: undefined })).toBeUndefined();
    expect(applyEvent(state, event)).toBe(true);
    const thread = state.threads.get("t1")!;
    const form = thread.messages[1]!;
    expect(form.closeRequest).toBe(true);
    expect(activeFormMessage(thread)).toBe(form);
    expect(formHtml(form)).toContain(`name="${CLOSE_REQUEST_FIELD}"`);
    expect(closeRequestChoice({ [CLOSE_REQUEST_FIELD]: "close" })).toBe("close");
    expect(closeRequestChoice({ [CLOSE_REQUEST_FIELD]: "keep" })).toBe("keep");
    expect(closeRequestChoice({ [CLOSE_REQUEST_FIELD]: "maybe" })).toBeUndefined();
    const rebuilt = rebuildBoard([
      entry({ v: 1, kind: "open", id: "t1", title: "One", text: "first", at: 10 }),
      entry(event),
    ]);
    const replayed = rebuilt.threads.get("t1")!.messages[1]!;
    expect(replayed.closeRequest).toBe(true);
    expect(activeFormMessage(rebuilt.threads.get("t1")!)).toBe(replayed);
  });

  test("operatorRequestedClose reads the newest durable operator row", () => {
    const state = createBoard();
    open(state, "One", "first", 10);
    const thread = state.threads.get("t1")!;
    expect(operatorRequestedClose(thread)).toBe(false);
    // The ctrl-r row the board stores: a short operator notice row with notice `review`.
    applyEvent(state, buildReplyEvent("t1", REVIEW_ROW, 20, undefined, "review"));
    expect(operatorRequestedClose(thread)).toBe(true);
    // Director posts, session notices, and advisor notes after the request do not cancel it.
    applyEvent(state, buildPostEvent("t1", "director follow-up", undefined, 25));
    applyEvent(state, buildReplyEvent("t1", "worker 0-X made changes before the plan decision", 26, undefined, "gate"));
    applyEvent(state, buildPostEvent("t1", "compacted", undefined, 27, COMPACTION_LABEL, "compaction"));
    applyEvent(state, buildAdvisorEvent("t1", "note", 28));
    expect(operatorRequestedClose(thread)).toBe(true);
    // A later ordinary operator reply, form answer, or ctrl-u update row supersedes it.
    applyEvent(state, buildReplyEvent("t1", "one more thing", 30));
    expect(operatorRequestedClose(thread)).toBe(false);
    applyEvent(state, buildReplyEvent("t1", REVIEW_ROW, 40, undefined, "review"));
    applyEvent(state, buildReplyEvent("t1", "User answers:\n{}", 50, { store: "redis" }));
    expect(operatorRequestedClose(thread)).toBe(false);
    applyEvent(state, buildReplyEvent("t1", REVIEW_ROW, 60, undefined, "review"));
    expect(operatorRequestedClose(thread)).toBe(true);
    applyEvent(state, buildReplyEvent("t1", "status update requested", 70, undefined, "update"));
    expect(operatorRequestedClose(thread)).toBe(false);
    // The predicate is replayed from durable messages, not runtime state.
    const rebuilt = rebuildBoard([
      entry({ v: 1, kind: "open", id: "t1", title: "One", text: "first", at: 10 }),
      entry(buildReplyEvent("t1", REVIEW_ROW, 20, undefined, "review")),
      entry(buildPostEvent("t1", "director follow-up", undefined, 25)),
    ]);
    expect(operatorRequestedClose(rebuilt.threads.get("t1")!)).toBe(true);
    // An automated Operator prompt never speaks for close consent; an earlier review row stays.
    const question = createBoard();
    open(question, "Which?", "first", 10, '<form><input name="db"></form>');
    applyEvent(question, buildQuestionEvent(question, "t1", "db", "Which database?", 20));
    const qthread = question.threads.get("t2")!;
    applyEvent(question, buildReplyEvent("t2", REVIEW_ROW, 30, undefined, "review"));
    expect(operatorRequestedClose(qthread)).toBe(true);
    applyEvent(question, buildAutomatedOperatorEvent("t2", QUESTION_EMPTY_PROMPT_TEXT, 40));
    expect(operatorRequestedClose(qthread)).toBe(true);
  });

  test("an agreeing reply leaves the close to the close event, and a closed thread ignores late events", () => {
    const state = createBoard();
    open(state, "One", "first", 10);
    applyEvent(state, buildCloseRequestEvent("t1", 20));
    applyEvent(state, buildReplyEvent("t1", 'User answers:\n{\n  "close_request": "close"\n}', 30, { close_request: "close" }));
    expect(state.threads.get("t1")!.status).toBe("open");
    expect(applyEvent(state, buildCloseEvent("t1", 40))).toBe(true);
    expect(state.threads.get("t1")!.status).toBe("closed");
    // A pending close-request form on a thread that later closed must not re-close or crash.
    expect(applyEvent(state, buildReplyEvent("t1", "late", 50, { close_request: "close" }))).toBe(false);
    expect(applyEvent(state, buildCloseEvent("t1", 60))).toBe(false);
    expect(state.threads.get("t1")!.status).toBe("closed");
  });

  test("promote parses a valid plan path and rejects malformed ones", () => {
    const valid: BoardEvent = { v: 1, kind: "promote", id: "t1", plan: { path: planPath }, at: 5 };
    expect(parseEvent(valid)).toEqual(valid);
    const bad = [
      { ...valid, plan: undefined },
      { ...valid, plan: {} },
      { ...valid, plan: { path: "local://auth.md" } },
      { ...valid, plan: { path: `local://${"x".repeat(MAX_SLUG + 1)}-plan.md` } },
      { ...valid, plan: { path: 7 } },
      { ...valid, id: "x1" },
      { ...valid, at: Number.NaN },
      { ...valid, v: 2 },
    ];
    for (const value of bad) expect(parseEvent(value)).toBeUndefined();
  });

  test("deadline toggle mutes an open thread, replays, and re-arms it", () => {
    const state = createBoard();
    open(state, "One", "first", 10);
    const mute = buildDeadlineEvent("t1", true, 20);
    expect(mute).toEqual({ v: 1, kind: "deadline", id: "t1", muted: true, at: 20 });
    expect(parseEvent(mute)).toEqual(mute);
    expect(applyEvent(state, mute)).toBe(true);
    expect(state.threads.get("t1")!.deadlineMuted).toBe(true);
    expect(
      rebuildBoard([
        entry({ v: 1, kind: "open", id: "t1", title: "One", text: "first", at: 10 }),
        entry(mute),
      ]).threads.get("t1")!.deadlineMuted,
    ).toBe(true);
    for (const bad of [{ ...mute, muted: "yes" }, { ...mute, muted: undefined }, { ...mute, v: 2 }, { ...mute, id: "x1" }]) {
      expect(parseEvent(bad)).toBeUndefined();
    }
    expect(applyEvent(state, buildDeadlineEvent("t1", false, 25))).toBe(true);
    expect(state.threads.get("t1")!.deadlineMuted).toBeUndefined();
    applyEvent(state, buildCloseEvent("t1", 30));
    expect(applyEvent(state, buildDeadlineEvent("t1", true, 40))).toBe(false);
  });

  test("an unmute marker survives notices, director posts and proposals, and clears on mute", () => {
    const state = createBoard();
    open(state, "One", "first", 10);
    expect(applyEvent(state, buildDeadlineEvent("t1", false, 20))).toBe(true);
    expect(state.threads.get("t1")!.deadlineUnmutedAt).toBe(20);
    // Replay derives the marker from the persisted unmute event.
    const rebuilt = rebuildBoard([
      entry({ v: 1, kind: "open", id: "t1", title: "One", text: "first", at: 10 }),
      entry(buildDeadlineEvent("t1", false, 20)),
    ]);
    expect(rebuilt.threads.get("t1")!.deadlineUnmutedAt).toBe(20);
    // Session notices, advisor notes, director prose and a proposed plan all keep the explicit request.
    applyEvent(state, buildPostEvent("t1", "budget warning", undefined, 25, "Budget", "budget"));
    applyEvent(state, buildAdvisorEvent("t1", "note", 28));
    applyEvent(state, buildPostEvent("t1", "On it.", undefined, 30));
    expect(state.threads.get("t1")!.deadlineUnmutedAt).toBe(20);
    applyEvent(state, buildPromoteEvent("t1", planPath, 32));
    applyEvent(state, buildProposeEvent("t1", planPath, "Plan", `<form><input name="a"></form>`, 35));
    expect(state.threads.get("t1")!.deadlineUnmutedAt).toBe(20);
    // Only an explicit mute clears it; a later unmute records a fresh gesture.
    applyEvent(state, buildDeadlineEvent("t1", true, 50));
    expect(state.threads.get("t1")!.deadlineUnmutedAt).toBeUndefined();
    expect(state.threads.get("t1")!.deadlineMuted).toBe(true);
    applyEvent(state, buildDeadlineEvent("t1", false, 60));
    expect(state.threads.get("t1")!.deadlineUnmutedAt).toBe(60);
  });

  test("promote turns an open topic into a drafting plan with the same messages", () => {
    const state = createBoard();
    open(state, "Auth refresh", "plan it", 10);
    applyEvent(state, buildPostEvent("t1", "second", undefined, 20));
    applyEvent(state, buildReplyEvent("t1", "third", 30, { a: "x" }));
    const before = state.threads.get("t1")!.messages.map(message => ({ ...message }));
    const event = buildPromoteEvent("t1", planPath, 40);
    expect(event).toEqual({ v: 1, kind: "promote", id: "t1", plan: { path: planPath }, at: 40 });
    expect(applyEvent(state, event)).toBe(true);
    const thread = state.threads.get("t1")!;
    expect(thread.kind).toBe("plan");
    expect(thread.planPath).toBe(planPath);
    expect(thread.planStage).toBe("drafting");
    expect(thread.status).toBe("open");
    expect(thread.createdAt).toBe(10);
    expect(thread.messages).toEqual(before);
    expect(state.seq).toBe(1);
  });

  test("promote refuses a plan, an oversight thread, a closed thread, and one already carrying a plan path", () => {
    const plan = createBoard();
    applyEvent(plan, buildOpenEvent(plan, "Auth refresh", "plan it", undefined, 10, { path: planPath }));
    expect(applyEvent(plan, buildPromoteEvent("t1", "local://other-plan.md", 20))).toBe(false);
    expect(plan.threads.get("t1")!.planPath).toBe(planPath);

    const pinned = createBoard();
    applyEvent(pinned, buildCreateEvent(pinned, "General", 10, undefined, true));
    expect(applyEvent(pinned, buildPromoteEvent("t1", planPath, 20))).toBe(false);

    const closed = createBoard();
    open(closed, "One", "first", 10);
    applyEvent(closed, buildCloseEvent("t1", 20));
    expect(applyEvent(closed, buildPromoteEvent("t1", planPath, 30))).toBe(false);
    expect(closed.threads.get("t1")!.status).toBe("closed");
  });

  test("promote refuses a path another thread already uses and allocates no new id", () => {
    const state = createBoard();
    applyEvent(state, buildOpenEvent(state, "Auth refresh", "plan it", undefined, 10, { path: planPath }));
    open(state, "Topic", "first", 11);
    expect(applyEvent(state, buildPromoteEvent("t2", planPath, 20))).toBe(false);
    expect(state.threads.get("t2")!.kind).toBe("topic");
    expect(state.seq).toBe(2);
    // A free path lands on the same topic with its id unchanged.
    expect(applyEvent(state, buildPromoteEvent("t2", "local://topic-plan.md", 30))).toBe(true);
    expect(state.threads.get("t2")!.id).toBe("t2");
    expect(state.seq).toBe(2);
  });

  test("a replayed promote applies once and a second copy is ignored", () => {
    const rebuilt = rebuildBoard([
      entry({ v: 1, kind: "open", id: "t1", title: "One", text: "first", at: 10 }),
      entry({ v: 1, kind: "reply", id: "t1", text: "second", at: 20 }),
      entry({ v: 1, kind: "promote", id: "t1", plan: { path: planPath }, at: 30 }),
      entry({ v: 1, kind: "promote", id: "t1", plan: { path: planPath }, at: 40 }),
    ]);
    const thread = rebuilt.threads.get("t1")!;
    expect(thread.kind).toBe("plan");
    expect(thread.planPath).toBe(planPath);
    expect(thread.planStage).toBe("drafting");
    expect(thread.messages.map(message => message.text)).toEqual(["first", "second"]);
  });

  test("a split closes the parent and opens one drafting plan child per part", () => {
    const state = createBoard();
    const parent = buildOpenEvent(state, "Auth refresh", "plan it", undefined, 10, { path: planPath });
    applyEvent(state, parent);
    const parts = [
      { id: "t2", title: "Token store", path: "local://token-store-plan.md", scope: "Move tokens to the vault." },
      { id: "t3", title: "Refresh API", path: "local://refresh-api-plan.md", scope: "Add the refresh endpoint." },
    ];
    const split = buildSplitEvent("t1", parts, 20);
    expect(split).toEqual({ v: 1, kind: "split", id: "t1", parts, at: 20 });
    expect(parseEvent(split)).toEqual(split);
    expect(applyEvent(state, split)).toBe(true);
    expect(state.threads.get("t1")).toMatchObject({ status: "closed", planStage: "drafting" });
    expect(state.threads.get("t2")).toEqual({
      id: "t2",
      title: "Token store",
      status: "open",
      createdAt: 20,
      messages: [{ author: "director", text: "Move tokens to the vault.", at: 20 }],
      kind: "plan",
      planPath: "local://token-store-plan.md",
      planStage: "drafting",
    });
    expect(state.seq).toBe(3);
    // A replay is a no-op: the parent is already closed and the children exist.
    expect(applyEvent(state, split)).toBe(false);
    const replayed = rebuildBoard([entry(parent), entry(split), entry(split)]);
    expect(replayed.seq).toBe(3);
    expect(replayed.threads.get("t1")!.status).toBe("closed");
    expect(replayed.threads.get("t3")!.planStage).toBe("drafting");
  });

  test("parseEvent rejects a whole split when any part is bad", () => {
    const parts = [
      { id: "t2", title: "Token store", path: "local://token-store-plan.md", scope: "Move tokens." },
      { id: "t3", title: "Refresh API", path: "local://refresh-api-plan.md", scope: "Add refresh." },
    ];
    const base = { v: 1 as const, kind: "split" as const, id: "t1", at: 5, parts };
    expect(parseEvent(base)).toEqual(base);
    const seven = Array.from({ length: MAX_PLAN_PARTS + 1 }, (_, index) => ({
      ...parts[0]!,
      id: `t${index + 2}`,
      path: `local://part-${index}-plan.md`,
    }));
    const bad = [
      { ...base, parts: parts.slice(0, 1) },
      { ...base, parts: seven },
      { ...base, parts: [{ ...parts[0]!, title: "  " }, parts[1]!] },
      { ...base, parts: [{ ...parts[0]!, title: "x".repeat(MAX_TITLE + 1) }, parts[1]!] },
      { ...base, parts: [{ ...parts[0]!, path: "local://token-store.md" }, parts[1]!] },
      { ...base, parts: [{ ...parts[0]!, scope: "" }, parts[1]!] },
      { ...base, parts: [parts[0]!, { ...parts[1]!, id: parts[0]!.id }] },
      { ...base, parts: [{ ...parts[0]!, id: "t1" }, parts[1]!] },
      { ...base, parts: "nope" },
    ];
    for (const value of bad) expect(parseEvent(value)).toBeUndefined();
  });

  test("a split on a topic thread or onto an existing thread is ignored", () => {
    const parts = [
      { id: "t2", title: "Token store", path: "local://token-store-plan.md", scope: "Move tokens." },
      { id: "t3", title: "Refresh API", path: "local://refresh-api-plan.md", scope: "Add refresh." },
    ];
    const topic = createBoard();
    open(topic, "One", "first", 10);
    expect(applyEvent(topic, buildSplitEvent("t1", parts, 20))).toBe(false);
    expect(topic.threads.get("t1")!.status).toBe("open");
    const state = createBoard();
    applyEvent(state, buildOpenEvent(state, "Auth refresh", "plan it", undefined, 10, { path: planPath }));
    open(state, "Existing", "first", 11);
    expect(applyEvent(state, buildSplitEvent("t1", parts, 20))).toBe(false);
    expect(state.threads.get("t2")!.kind).toBe("topic");
    expect(state.threads.get("t1")!.status).toBe("open");
    expect(state.threads.has("t3")).toBe(false);
  });

  test("parseEvent accepts a valid propose and rejects malformed ones", () => {
    const valid: BoardEvent = {
      v: 1,
      kind: "propose",
      id: "t1",
      path: planPath,
      text: "Plan",
      html: `<form><input name="a"></form>`,
      at: 5,
    };
    expect(parseEvent(valid)).toEqual(valid);
    const bad = [
      { ...valid, path: "local://auth.md" },
      { ...valid, path: `local://${"x".repeat(MAX_SLUG + 1)}-plan.md` },
      { ...valid, text: "" },
      { ...valid, text: "x".repeat(MAX_MESSAGE + 1) },
      { ...valid, html: "" },
      { ...valid, html: "<div>no form</div>" },
      { ...valid, html: "x".repeat(MAX_HTML + 1) },
    ];
    expect(PLAN_URL.test(planPath)).toBe(true);
    for (const value of bad) expect(parseEvent(value)).toBeUndefined();
  });

  test("parseEvent rejects plan metadata off the plan URL", () => {
    const base: OpenEvent = { v: 1, kind: "open", id: "t1", title: "x", text: "y", at: 1 };
    expect(parseEvent({ ...base, plan: { path: "local://x.md" } })).toBeUndefined();
    expect(parseEvent({ ...base, plan: { path: 7 } })).toBeUndefined();
    expect(parseEvent({ ...base, plan: { path: planPath } })).toEqual({ ...base, plan: { path: planPath } });
    expect(parseEvent({ v: 1, kind: "create", id: "t1", title: "x", at: 1, plan: { path: planPath } })).toEqual({
      v: 1,
      kind: "create",
      id: "t1",
      title: "x",
      at: 1,
      plan: { path: planPath },
    });
  });

  test("plan threads are listed and read with their plan tag", () => {
    const state = createBoard();
    applyEvent(state, buildOpenEvent(state, "Auth refresh", "plan it", undefined, 10, { path: planPath }));
    expect(formatList(state)).toBe(
      `Open ViBoard threads (1):\n- t1 [plan drafting] "Auth refresh" · 1 message · last: Director · "plan it"`,
    );
    expect(formatReadThread(state.threads.get("t1")!)).toBe(
      `Thread t1 "Auth refresh" (open, plan ${planPath} · drafting, 1 message):\n[1] Director: plan it`,
    );
  });

  test("plan result strings name the worker briefing and the decision wait", () => {
    expect(formatPlanOpenResult("t1", planPath, 1)).toBe(
      `Opened ViBoard plan thread t1 (1 thread); plan file ${planPath}; stage drafting — a worker writes it, then viboard_propose posts it for the operator's decision.`,
    );
    expect(formatProposeResult("t1", planPath)).toBe(
      `Plan t1 is in review on the board (${planPath}) from the plan file. Wait for the operator's decision; do not implement or close the thread until it arrives.`,
    );
  });

  test("isPlanDecision accepts exactly the three decisions", () => {
    for (const decision of ["execute", "refine", "save"]) expect(isPlanDecision(decision)).toBe(true);
    for (const value of ["", "compact", "keep", null, 3, undefined]) expect(isPlanDecision(value)).toBe(false);
  });
});

describe("await heuristics", () => {
  const FORM = `<form><input name="pick" value="a"></form>`;
  const thread = (kind: Thread["kind"], extra: Partial<Thread> = {}): Thread => ({
    id: "t1",
    title: "Auth",
    status: "open",
    createdAt: 10,
    messages: [{ author: "director", text: "Which?", at: 10 }],
    kind,
    ...(kind === "plan" ? { planPath: "local://auth-plan.md", planStage: "review" as const } : {}),
    ...extra,
  });

  test("proseOnly drops fenced code and blanks inline code", () => {
    expect(proseOnly("before\n```\nWhich?\n```\nafter")).toBe("before\n\nafter");
    expect(proseOnly("before\n~~~\nWhich?\n~~~\nafter")).toBe("before\n\nafter");
    expect(proseOnly("Run `why?` to see.")).not.toContain("why?");
    expect(proseOnly("Run `why?` to see.")).toContain("to see.");
    expect(proseOnly("plain prose?")).toBe("plain prose?");
  });

  test("awaitingInput reads only the last non-empty prose line", () => {
    const cases: Array<[string, boolean]> = [
      ["Should I take option A?", true],
      ["Done. Which one?", true],
      ["Your call on the storage layout.", true],
      ["Fixed the parser.", false],
      ["Which is it? I picked the first one.", false],
      ["Done.\n```\nWhich?\n```", false],
      ["Run `why?` to see.", false],
      ["Let me know if you want changes.", false],
      ["", false],
    ];
    for (const [text, expected] of cases) expect(awaitingInput(text)).toBe(expected);
  });

  test("asksQuestion finds a question on any prose line", () => {
    const cases: Array<[string, boolean]> = [
      ["Do you want a new session? Or should I resize the images.", true],
      ["Done. Which one?", true],
      ["Your call on the storage layout.\nNothing else to do.", true],
      ["Fixed the parser.", false],
      ["Let me know if you want changes.", false],
      ["Run `why?` to see.", false],
      ["Done.\n```\nWhich?\n```", false],
      ["", false],
    ];
    for (const [text, expected] of cases) expect(asksQuestion(text)).toBe(expected);
  });

  test("askPhrase names the ASK_PHRASES entry that matched", () => {
    expect(askPhrase("The layout is your decision.")).toBe("your decision");
    expect(askPhrase("Which colour should the header use.")).toBeUndefined();
    expect(askPhrase("Done.\n```\nyour call\n```")).toBeUndefined();
  });

  test("awaitsOperator names the operator's move per kind", () => {
    expect(awaitsOperator(thread("oversight"))).toBe(false);
    expect(awaitsOperator(thread("irc"))).toBe(false);
    expect(awaitsOperator(thread("plan", { planStage: "review" }))).toBe(true);
    expect(awaitsOperator(thread("plan", { planStage: "drafting" }))).toBe(false);
    expect(awaitsOperator(thread("plan", { planStage: "approved" }))).toBe(false);
    expect(awaitsOperator(thread("topic"))).toBe(true);
    // A director closing statement asks nothing, so the agent moves next.
    const closed = thread("topic", { messages: [{ author: "director", text: "Done — auth is wired.", at: 10 }] });
    expect(awaitsOperator(closed)).toBe(false);
    // Only the last prose line decides: a mid-message question followed by more report waits on the agent.
    const report = thread("topic", {
      messages: [{ author: "director", text: "Which database?\nAlso done.", at: 10 }],
    });
    expect(awaitsOperator(report)).toBe(false);
    const answered = thread("topic", {
      messages: [
        { author: "operator", text: "Auth", at: 10 },
        { author: "operator", text: "answer", at: 20 },
      ],
    });
    expect(awaitsOperator(answered)).toBe(false);
  });

  test("a freshly created topic waits on the agent until the director asks", () => {
    const state = createBoard();
    applyEvent(state, buildCreateEvent(state, "Auth", 10));
    const created = state.threads.get("t1")!;
    expect(awaitsOperator(created)).toBe(false);
    applyEvent(state, buildReplyEvent("t1", "answer", 20));
    expect(awaitsOperator(created)).toBe(false);
    applyEvent(state, buildPostEvent("t1", "Which?", undefined, 30));
    expect(awaitsOperator(created)).toBe(true);
    // A compaction notice over the opening leaves the operator's opening row as the last real message.
    const fresh = thread("topic", {
      messages: [
        { author: "operator", text: "Auth", at: 10 },
        { author: "director", text: "compacted", at: 20, label: COMPACTION_LABEL },
      ],
    });
    expect(awaitsOperator(fresh)).toBe(false);
  });

  test("an open form on a topic waits on the operator", () => {
    const state = createBoard();
    const id = open(state, "Ask", "Which?", 10, FORM).id;
    expect(awaitsOperator(state.threads.get(id)!)).toBe(true);
    applyEvent(state, buildReplyEvent(id, "answer", 20, { pick: "a" }));
    expect(awaitsOperator(state.threads.get(id)!)).toBe(false);
    // A form posted after the answer still blocks the director on the operator.
    applyEvent(state, buildPostEvent(id, "One more?", FORM, 30));
    expect(awaitsOperator(state.threads.get(id)!)).toBe(true);
  });

  test("a compaction notice on top never decides the side", () => {
    const notice = (at: number): Message => ({ author: "director", text: "compacted", at, label: COMPACTION_LABEL });
    const answered = thread("topic", {
      messages: [
        { author: "director", text: "Which?", at: 10 },
        { author: "operator", text: "a", at: 20 },
        notice(30),
      ],
    });
    expect(awaitsOperator(answered)).toBe(false);
    const waiting = thread("topic", {
      messages: [
        { author: "operator", text: "a", at: 20 },
        { author: "director", text: "Next?", at: 25 },
        notice(30),
      ],
    });
    expect(awaitsOperator(waiting)).toBe(true);
  });

  test("hungerScore maps a level index to 0..100 and reads junk as 0", () => {
    expect(hungerScore(0, 4)).toBe(0);
    expect(hungerScore(1, 4)).toBe(33);
    expect(hungerScore(2, 4)).toBe(67);
    expect(hungerScore(3, 4)).toBe(100);
    expect(hungerScore(-2, 4)).toBe(0);
    expect(hungerScore(9, 4)).toBe(100);
    for (const junk of ["2", null, undefined, Number.NaN, Number.POSITIVE_INFINITY, {}]) {
      expect(hungerScore(junk, 4)).toBe(0);
    }
    expect(hungerScore(1, 1)).toBe(0);
  });

  test("awaitsOperator agrees with threadStatus's waiting-for-you word", () => {
    const cases = [
      thread("topic"),
      thread("topic", {
        messages: [
          { author: "operator", text: "Auth", at: 10 },
          { author: "operator", text: "a", at: 20 },
        ],
      }),
      thread("plan", { planStage: "review" }),
      thread("plan", { planStage: "drafting" }),
      thread("plan", { planStage: "approved" }),
    ];
    for (const candidate of cases) {
      expect(awaitsOperator(candidate)).toBe(threadStatus(candidate, undefined).text === "waiting for you");
    }
  });
});

describe("queued input", () => {
  const item = (message: string, oversight = false): QueuedInput => ({ message, oversight });

  test("ordinary input is FIFO", () => {
    const queue: QueuedInput[] = [];
    enqueueQueued(queue, item("a"));
    enqueueQueued(queue, item("b"));
    expect(queue.map(entry => entry.message)).toEqual(["a", "b"]);
  });

  test("an oversight message joins the front, behind earlier oversight ones", () => {
    const queue: QueuedInput[] = [];
    enqueueQueued(queue, item("a"));
    enqueueQueued(queue, item("o1", true));
    enqueueQueued(queue, item("b"));
    enqueueQueued(queue, item("o2", true));
    expect(queue.map(entry => entry.message)).toEqual(["o1", "o2", "a", "b"]);
  });

  test("a form answer joins the very front, ahead of oversight items", () => {
    const queue: QueuedInput[] = [];
    enqueueQueued(queue, item("a"));
    enqueueQueued(queue, item("o1", true));
    enqueueQueued(queue, { message: "answer", oversight: false, front: true });
    enqueueQueued(queue, { message: "answer2", oversight: true, front: true });
    expect(queue.map(entry => entry.message)).toEqual(["answer2", "answer", "o1", "a"]);
  });

  test("takeQueued removes one exact item and reports whether it was there", () => {
    const queue = [item("a"), item("b")];
    expect(takeQueued(queue, queue[0]!)).toBe(true);
    expect(queue.map(entry => entry.message)).toEqual(["b"]);
    // A fresh object with the same fields is not the queued item.
    expect(takeQueued(queue, item("b"))).toBe(false);
    expect(queue.map(entry => entry.message)).toEqual(["b"]);
  });

  test("counts are disjoint", () => {
    expect(queueCounts([item("o", true), item("a"), item("b"), item("o2", true)])).toEqual({
      oversight: 2,
      queued: 2,
    });
    expect(queueCounts([])).toEqual({ oversight: 0, queued: 0 });
  });
});

describe("deferred composer markers", () => {
  test("parseQueueMarker strips the marker and one following space", () => {
    expect(parseQueueMarker("-> hello")).toBe("hello");
    expect(parseQueueMarker("->hello")).toBe("hello");
    expect(parseQueueMarker("->  hello")).toBe(" hello");
    expect(parseQueueMarker("-> ")).toBe("");
    expect(parseQueueMarker("->")).toBe("");
    expect(parseQueueMarker(" -> hello")).toBeUndefined();
    expect(parseQueueMarker("hello")).toBeUndefined();
    expect(hasQueueMarker("-> hello")).toBe(true);
    expect(hasQueueMarker(" -> hello")).toBe(false);
  });

  test("splitComposer keeps unmarked lines as one reply and marker lines in order", () => {
    expect(splitComposer("intro\n-> first\nmore\n->second")).toEqual({
      ok: true,
      ordinary: "intro\nmore",
      marked: ["first", "second"],
    });
    expect(splitComposer("\n  intro  \n")).toEqual({ ok: true, ordinary: "intro", marked: [] });
    expect(splitComposer("-> only")).toEqual({ ok: true, ordinary: "", marked: ["only"] });
  });

  test("a bare marker refuses the whole buffer", () => {
    const split = splitComposer("intro\n->\n-> next");
    expect(split.ok).toBe(false);
    if (!split.ok) expect(split.error).toContain("needs a prompt");
    expect(splitComposer("->   ").ok).toBe(false);
  });

  test("a leading-space marker line is ordinary text", () => {
    expect(splitComposer(" -> not deferred")).toEqual({ ok: true, ordinary: "-> not deferred", marked: [] });
  });
});

describe("recall events", () => {
  const withReply = () => {
    const state = createBoard();
    const opened = open(state, "One", "first", 10);
    applyEvent(state, buildReplyEvent(opened.id, "hello", 20));
    return { state, id: opened.id };
  };

  test("round-trips through parseEvent", () => {
    const event = buildRecallEvent("t1", 20, "hello", 30);
    expect(parseEvent(event)).toEqual(event);
    expect(parseEvent({ ...event, rowAt: "20" })).toBeUndefined();
    expect(parseEvent({ ...event, text: "" })).toBeUndefined();
  });

  test("removes the newest operator row with that stamp and text", () => {
    const { state, id } = withReply();
    applyEvent(state, buildReplyEvent(id, "hello", 20));
    expect(applyEvent(state, buildRecallEvent(id, 20, "hello", 30))).toBe(true);
    expect(state.threads.get(id)!.messages.map(message => message.text)).toEqual(["first", "hello"]);
    // The newest duplicate goes first.
    expect(applyEvent(state, buildRecallEvent(id, 20, "hello", 31))).toBe(true);
    expect(state.threads.get(id)!.messages.map(message => message.text)).toEqual(["first"]);
  });

  test("is a no-op for an absent row or a director's words", () => {
    const { state, id } = withReply();
    expect(applyEvent(state, buildRecallEvent(id, 99, "hello", 30))).toBe(false);
    applyEvent(state, buildPostEvent(id, "posted", undefined, 40));
    expect(applyEvent(state, buildRecallEvent(id, 40, "posted", 41))).toBe(false);
  });

  test("removes a row queued before its thread closed", () => {
    const { state, id } = withReply();
    applyEvent(state, buildCloseEvent(id, 25));
    expect(applyEvent(state, buildRecallEvent(id, 20, "hello", 30))).toBe(true);
    expect(state.threads.get(id)!.messages.map(message => message.text)).toEqual(["first"]);
  });

  test("replays to the same conversation, and a repeated recall changes nothing", () => {
    const state = createBoard();
    const opened = buildOpenEvent(state, "One", "first", undefined, 10);
    const reply = buildReplyEvent(opened.id, "hello", 20);
    const recall = buildRecallEvent(opened.id, 20, "hello", 30);
    const entries = [entry(opened), entry(reply), entry(recall)];
    expect(rebuildBoard(entries).threads.get("t1")!.messages.map(message => message.text)).toEqual(["first"]);
    expect(
      rebuildBoard([...entries, entry(recall)]).threads.get("t1")!.messages.map(message => message.text),
    ).toEqual(["first"]);
  });
});

describe("near-duplicate text", () => {
  // The operator-reported pair: one reply posted by the tool, then mirrored as the turn's final prose.
  const POSTED =
    "Good to hear. The checkout is the live plugin through that symlink, so future fixes land the same way — push, and the next omp start serves the new source. Current state: 0.27.2, gate green at 901 pass / 8204 expects, tree clean, roster empty.";
  const MIRRORED =
    "Good to hear. The checkout is the live plugin through that symlink, so future fixes land the same way — push, and the next omp start serves the new source.\n\nCurrent state: **0.27.2** (`ff2be12`), gate green at 901 pass / 0 fail / 8204 expects, tree clean, worker roster empty.";

  test("compareText drops inline markers, collapses whitespace and lowercases", () => {
    expect(compareText("**A**\n\n`b`  _c_")).toBe("a b c");
  });

  test("the reported post/mirror pair is a near duplicate at 0.932", () => {
    expect(textSimilarity(POSTED, MIRRORED)).toBeCloseTo(0.9318, 4);
    expect(nearDuplicate(POSTED, MIRRORED)).toBe(true);
    expect(nearDuplicate(MIRRORED, POSTED)).toBe(true);
  });

  test("a same-turn follow-up that shares an opening is not a near duplicate", () => {
    const followUp =
      "Good to hear. Now the next bug is the footer: at 120 columns the right hint run collides with the junction and drops a cell, so the separator moves left of the divider. I will fix the budget helper and add an 85-column case.";
    const otherBody =
      "Good to hear. Now the next bug is the footer: the plan review form's Save decision closes the thread before the ack lands, so a resumed session shows the card closed with no record of the decision. I will move the ack ahead of the close.";
    expect(textSimilarity(followUp, otherBody)).toBeCloseTo(0.2542, 4);
    expect(nearDuplicate(followUp, otherBody)).toBe(false);
  });

  test("a short pair never collapses by the near rule", () => {
    expect(nearDuplicate("ok", "ok")).toBe(false);
    expect(nearDuplicate("ok", "**ok**")).toBe(false);
  });
});

describe("budgets", () => {
  test("budget set/edit/clear validates caps and replays elapsed monotonically", () => {
    const state = createBoard();
    open(state, "Work", "start", 10);
    const set = buildBudgetEvent("t1", { tokens: 200_000, cost: 5, seconds: 600 }, 20, 0);
    expect(parseEvent(set)).toEqual(set);
    expect(applyEvent(state, set)).toBe(true);
    expect(state.threads.get("t1")!.budget).toMatchObject({ tokens: 200_000, cost: 5, seconds: 600, elapsedMs: 0 });
    expect(parseEvent(buildBudgetTimeEvent("t1", 8_000, 30))).toEqual(buildBudgetTimeEvent("t1", 8_000, 30));
    applyEvent(state, buildBudgetTimeEvent("t1", 8_000, 30));
    applyEvent(state, buildBudgetTimeEvent("t1", 5_000, 31));
    expect(state.threads.get("t1")!.budget!.elapsedMs).toBe(8_000);
    // An edit keeps elapsed; clearing removes the budget; a fresh set starts at zero.
    applyEvent(state, buildBudgetEvent("t1", { tokens: 100_000, cost: null, seconds: null }, 40, 8_000));
    expect(state.threads.get("t1")!.budget).toMatchObject({ tokens: 100_000, cost: null, seconds: null, elapsedMs: 8_000 });
    applyEvent(state, buildBudgetEvent("t1", null, 50));
    expect(state.threads.get("t1")!.budget).toBeUndefined();
    applyEvent(state, buildBudgetEvent("t1", { tokens: 50_000, cost: null, seconds: null }, 60));
    expect(state.threads.get("t1")!.budget!.elapsedMs).toBe(0);
    // Oversight is a board thread too.
    const board = createBoard();
    applyEvent(board, buildCreateEvent(board, "General", 10, undefined, true));
    expect(applyEvent(board, buildBudgetEvent("t1", { tokens: 10, cost: null, seconds: null }, 20))).toBe(true);
    const rebuilt = rebuildBoard([
      entry({ v: 1, kind: "open", id: "t1", title: "Work", text: "start", at: 10 }),
      entry(set),
      entry(buildBudgetTimeEvent("t1", 8_000, 30)),
      entry(buildBudgetTimeEvent("t1", 5_000, 31)),
    ]);
    expect(rebuilt.threads.get("t1")!.budget!.elapsedMs).toBe(8_000);
  });

  test("wallclock clamps at its seconds cap, freezes the anchor, and keeps the frozen value on raise", () => {
    expect(budgetWallclockMs({ elapsedMs: 29_000, anchorAt: 1_000, seconds: 30 }, 101_000)).toBe(30_000);
    expect(budgetWallclockMs({ elapsedMs: 100_000, seconds: 30 }, 1_000)).toBe(30_000);
    expect(budgetWallclockMs({ elapsedMs: 100_000, seconds: null }, 1_000)).toBe(100_000);
    const state = createBoard();
    open(state, "Work", "start", 10);
    applyEvent(state, buildBudgetEvent("t1", { tokens: null, cost: null, seconds: 30 }, 20, 0));
    state.threads.get("t1")!.budget!.anchorAt = 20;
    // A checkpoint that would cross the cap clamps and drops the anchor.
    applyEvent(state, buildBudgetTimeEvent("t1", 45_000, 45_020));
    const budget = state.threads.get("t1")!.budget!;
    expect(budget.elapsedMs).toBe(30_000);
    expect(budget.anchorAt).toBeUndefined();
    expect(budgetWallclockMs(budget, 1_000_000)).toBe(30_000);
    // Raising the cap past elapsed keeps the frozen value and leaves the clock unanchored for resume.
    applyEvent(state, buildBudgetEvent("t1", { tokens: null, cost: null, seconds: 60 }, 50_000, 30_000));
    expect(budget.elapsedMs).toBe(30_000);
    expect(budget.anchorAt).toBeUndefined();
    expect(budgetWallclockMs(budget, 1_000_000)).toBe(30_000);
    // Legacy persisted over-cap elapsed clamps to its old cap before a raise.
    const legacy = createBoard();
    open(legacy, "Work", "start", 10);
    applyEvent(legacy, buildBudgetEvent("t1", { tokens: null, cost: null, seconds: 30 }, 20, 100_000));
    expect(legacy.threads.get("t1")!.budget!.elapsedMs).toBe(30_000);
    applyEvent(legacy, buildBudgetEvent("t1", { tokens: null, cost: null, seconds: 60 }, 30, 30_000));
    expect(legacy.threads.get("t1")!.budget).toMatchObject({ elapsedMs: 30_000, seconds: 60 });
  });

  test("budget events reject over-cap, non-integer, negative, and unknown threads", () => {
    const bad = [
      { tokens: 1.5 },
      { tokens: 1_000_000_000_001 },
      { cost: 1_000_001 },
      { seconds: 604_801 },
      { seconds: 1.5 },
      { tokens: -1 },
      { tokens: "10" },
    ];
    for (const caps of bad) {
      expect(parseEvent({ v: 1, kind: "budget", id: "t1", tokens: null, cost: null, seconds: null, elapsedMs: 0, at: 1, ...caps })).toBeUndefined();
    }
    expect(parseEvent({ v: 1, kind: "budget-time", id: "t1", elapsedMs: -1, at: 1 })).toBeUndefined();
    expect(parseEvent({ v: 1, kind: "budget-time", id: "t1", elapsedMs: 1, at: Number.NaN })).toBeUndefined();
    const state = createBoard();
    expect(applyEvent(state, buildBudgetEvent("t1", { tokens: 10, cost: null, seconds: null }, 1))).toBe(false);
  });

  test("cost events carry tokens and source; legacy normalization and tagged wins", () => {
    const state = createBoard();
    open(state, "Work", "start", 10);
    applyEvent(state, buildCostEvent("t1", "legacy-run", 0.4, 20));
    applyEvent(state, buildCostEvent("t1", "legacy-run", 0.1, 21));
    applyEvent(state, buildCostEvent("t1", "spawn-run", 0.3, 22, 120, "spawn"));
    expect(state.spend.get("t1")).toEqual({ tokens: 120, cost: 0.8 });
    expect(state.runs.get("legacy-run")).toEqual({ tokens: 0, cost: 0.5, source: "legacy" });
    expect(state.runs.get("spawn-run")).toEqual({ tokens: 120, cost: 0.3, source: "spawn" });
    // A tagged entry for a run id wins over its legacy residue; legacy after tagged is ignored.
    applyEvent(state, buildCostEvent("t1", "dual", 0.2, 23));
    applyEvent(state, buildCostEvent("t1", "dual", 0.5, 24, 50, "task"));
    applyEvent(state, buildCostEvent("t1", "dual", 0.1, 25));
    expect(state.runs.get("dual")).toEqual({ tokens: 50, cost: 0.5, source: "task" });
    expect(parseEvent({ v: 1, kind: "cost", id: "t1", runId: "r", cost: 1, tokens: 10, source: "director", at: 1 })).toEqual({
      v: 1,
      kind: "cost",
      id: "t1",
      runId: "r",
      cost: 1,
      tokens: 10,
      source: "director",
      at: 1,
    });
    expect(parseEvent({ v: 1, kind: "cost", id: "t1", runId: "r", cost: 1, source: "bogus", at: 1 })).toBeUndefined();
  });

  test("billableTokens, budgetState, splitThreadSpend and parsers", () => {
    expect(billableTokens({ input: 100, cacheWrite: 300, output: 50, cacheRead: 999 })).toBe(450);
    expect(billableTokens(undefined)).toBe(0);
    const budget = { tokens: 200_000, cost: 5, seconds: 600, elapsedMs: 0 };
    const warn = budgetState(budget, { tokens: 164_000, cost: 1 }, 480_000);
    expect(warn.tightest).toBe("tokens");
    expect(warn.level).toBe("warn");
    expect(warn.exhausted).toBe(false);
    expect(budgetState(budget, { tokens: 200_000, cost: 0 }, 0).level).toBe("exhausted");
    expect(budgetState(budget, { tokens: 0, cost: 6 }, 0).tightest).toBe("cost");
    expect(budgetState(budget, { tokens: 0, cost: 0 }, 600_000).tightest).toBe("seconds");
    expect(budgetState({ tokens: null, cost: null, seconds: null }, { tokens: 9, cost: 9 }, 9).level).toBe("ok");
    expect(budgetWallclockMs({ elapsedMs: 1_000, anchorAt: 500 }, 1_500)).toBe(2_000);
    expect(budgetWallclockMs({ elapsedMs: 1_000 }, 1_500)).toBe(1_000);
    const split = splitThreadSpend({ tokens: 10, cost: 1 }, ["t10", "t2", "t12"]);
    expect([...split.entries()]).toEqual([
      ["t2", { tokens: 4, cost: 1 / 3 }],
      ["t10", { tokens: 3, cost: 1 / 3 }],
      ["t12", { tokens: 3, cost: 1 - (1 / 3) * 2 }],
    ]);
    const slots = splitThreadSpend({ tokens: 6, cost: 0.6 }, ["t12", "t12", "t8"]);
    expect(slots.get("t8")!.tokens).toBe(2);
    expect(slots.get("t8")!.cost).toBeCloseTo(0.2, 10);
    expect(slots.get("t12")!.tokens).toBe(4);
    expect(slots.get("t12")!.cost).toBeCloseTo(0.4, 10);
    expect([...splitThreadSpend({ tokens: 10, cost: 2 }, ["t1"])]).toEqual([["t1", { tokens: 10, cost: 2 }]]);
    expect(parseBudgetField("tokens", "200k")).toEqual({ ok: true, value: 200_000 });
    expect(parseBudgetField("tokens", "")).toEqual({ ok: true, value: null });
    expect(parseBudgetField("tokens", "0")).toEqual({ ok: true, value: null });
    expect(parseBudgetField("tokens", "1.5")).toMatchObject({ ok: false });
    expect(parseBudgetField("cost", "$5")).toEqual({ ok: true, value: 5 });
    expect(parseBudgetField("seconds", "10m")).toEqual({ ok: true, value: 600 });
    expect(parseBudgetField("seconds", "01:30")).toEqual({ ok: true, value: 90 });
    expect(parseBudgetArgs("200k $5 90s")).toEqual({ ok: true, caps: { tokens: 200_000, cost: 5, seconds: 90 } });
    expect(parseBudgetArgs("10m")).toEqual({ ok: true, caps: { tokens: 10_000_000, cost: null, seconds: null } });
    expect(parseBudgetArgs("90 bogus")).toMatchObject({ ok: false });
    expect(parseBudgetArgs("off")).toEqual({ ok: true, caps: null });
    expect(parseBudgetArgs("0 0 0")).toEqual({ ok: true, caps: null });
    expect(parseBudgetArgs("bogus")).toMatchObject({ ok: false });
    expect(formatBudgetTokens(164_000)).toBe("164k");
    expect(formatBudgetClock(480_000)).toBe("8m");
  });
});

describe("thread retention: prune and trim events", () => {
  const planPath = "local://retention-plan.md";

  function snapshot(state: BoardState) {
    return {
      seq: state.seq,
      threads: [...state.threads.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
      spend: [...state.spend.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      runs: [...state.runs.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      taskBudgets: [...state.taskBudgets.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      taskTime: [...state.taskTime.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    };
  }

  function closeThread(state: BoardState, id: string, at: number) {
    expect(applyEvent(state, buildCloseEvent(id, at))).toBe(true);
  }

  function closedTopic(state: BoardState, title: string, closedAt: number) {
    const opened = buildOpenEvent(state, title, "body", undefined, closedAt - 10);
    applyEvent(state, opened);
    closeThread(state, opened.id, closedAt);
    return opened.id;
  }

  test("prune and trim parse strictly and round-trip", () => {
    const prune = buildPruneEvent(["t1", "t2"], 4, 10);
    expect(prune).toEqual({ v: 1, kind: "prune", threads: ["t1", "t2"], seq: 4, at: 10 });
    expect(parseEvent(prune)).toEqual(prune);
    expect(parseEvent({ ...prune, threads: ["t2", "t1", "t2"] })).toEqual({
      v: 1,
      kind: "prune",
      threads: ["t2", "t1"],
      seq: 4,
      at: 10,
    });
    const trim = buildTrimEvent("t1", 3, 20);
    expect(trim).toEqual({ v: 1, kind: "trim", id: "t1", drop: 3, at: 20 });
    expect(parseEvent(trim)).toEqual(trim);
    for (const bad of [
      { ...prune, threads: [] },
      { ...prune, threads: ["bad"] },
      { ...prune, threads: ["t5"] },
      { ...prune, threads: [1] },
      { ...prune, seq: -1 },
      { ...prune, seq: 1.5 },
      { ...prune, seq: "4" },
      { ...prune, at: "now" },
      { ...prune, v: 2 },
      { ...trim, id: "bad" },
      { ...trim, drop: 0 },
      { ...trim, drop: -2 },
      { ...trim, drop: 1.5 },
      { ...trim, drop: "1" },
      { ...trim, v: 2 },
    ]) {
      expect(parseEvent(bad)).toBeUndefined();
    }
    expect(parseEvent({ ...trim, kind: "bogus" })).toBeUndefined();
  });

  test("prune removes only explicitly closed non-permanent threads, ignores bad ids, and keeps seq", () => {
    const state = createBoard();
    applyEvent(state, buildCreateEvent(state, "General", 5, undefined, true));
    applyEvent(state, buildTodoThreadEvent(state, 6));
    applyEvent(state, buildCreateEvent(state, "Open topic", 10));
    const openId = "t3";
    const closedId = closedTopic(state, "Done", 40);
    const otherClosed = closedTopic(state, "Also done", 50);
    // Manually closed permanent rows still cannot be pruned.
    state.threads.get("t1")!.status = "closed";
    state.threads.get("t2")!.status = "closed";
    const event = buildPruneEvent([closedId, otherClosed, openId, "t1", "t2", "t6"], 10, 60);
    expect(parseEvent(event)).toEqual(event);
    expect(applyEvent(state, event)).toBe(true);
    expect(state.threads.has(closedId)).toBe(false);
    expect(state.threads.has(otherClosed)).toBe(false);
    expect(state.threads.get(openId)!.status).toBe("open");
    expect(state.threads.get("t1")!.kind).toBe("oversight");
    expect(state.threads.get("t2")!.kind).toBe("todo");
    expect(state.seq).toBe(10);
    // Replaying the same prune changes nothing, but keeps the recorded sequence.
    expect(applyEvent(state, event)).toBe(false);
    expect(state.seq).toBe(10);
    expect(allocateThreadId(state)).toBe("t11");
  });

  test("trim drops exactly the oldest rows and rejects protected rows", () => {
    const state = createBoard();
    const opened = buildOpenEvent(state, "Long", "first", undefined, 10);
    applyEvent(state, opened);
    for (let index = 0; index < 4; index += 1) {
      applyEvent(state, buildPostEvent("t1", `post ${index}`, undefined, 20 + index));
    }
    applyEvent(state, buildReplyEvent("t1", "operator says", 30));
    applyEvent(state, buildPostEvent("t1", "last", undefined, 40));
    const thread = state.threads.get("t1")!;
    expect(thread.messages.map(message => message.text)).toEqual([
      "first",
      "post 0",
      "post 1",
      "post 2",
      "post 3",
      "operator says",
      "last",
    ]);
    // drop 6 would remove the newest operator row (index 5); only the newest row and operator row protect it.
    expect(applyEvent(state, buildTrimEvent("t1", 6, 50))).toBe(false);
    expect(applyEvent(state, buildTrimEvent("t1", 7, 50))).toBe(false);
    expect(applyEvent(state, buildTrimEvent("t1", 5, 50))).toBe(true);
    expect(thread.messages.map(message => message.text)).toEqual(["operator says", "last"]);
    // The newest row alone always survives.
    expect(applyEvent(state, buildTrimEvent("t1", 1, 60))).toBe(false);
    // Unknown and closed threads refuse trim.
    closeThread(state, "t1", 70);
    expect(applyEvent(state, buildTrimEvent("t1", 1, 80))).toBe(false);
    expect(applyEvent(state, buildTrimEvent("t9", 1, 80))).toBe(false);
  });

  test("trim rejects removing a live form or the latest proposal", () => {
    const state = createBoard();
    applyEvent(state, buildOpenEvent(state, "Plan", "draft", undefined, 10, { path: planPath }));
    applyEvent(state, buildProposeEvent("t1", planPath, "Plan body", `<form><input name="a"></form>`, 20));
    applyEvent(state, buildPostEvent("t1", "extra director row", undefined, 30));
    const thread = state.threads.get("t1")!;
    expect(thread.messages).toHaveLength(3);
    // Dropping the opening row is allowed; dropping the proposal at index 1 is not.
    expect(applyEvent(state, buildTrimEvent("t1", 2, 40))).toBe(false);
    expect(applyEvent(state, buildTrimEvent("t1", 1, 40))).toBe(true);
    expect(thread.messages.map(message => message.text)).toEqual(["Plan body", "extra director row"]);
    expect(applyEvent(state, buildTrimEvent("t1", 1, 45))).toBe(false);
  });

  test("planning closed-thread prune honors the age trigger, count cap, and protections", () => {
    const state = createBoard();
    applyEvent(state, buildCreateEvent(state, "General", 1, undefined, true));
    applyEvent(state, buildTodoThreadEvent(state, 2));
    applyEvent(state, buildOpenEvent(state, "Open forever", "hi", undefined, 3));
    const oldest = closedTopic(state, "Oldest", 100_000);
    const older = closedTopic(state, "Older", 200_000);
    const newer = closedTopic(state, "Newer", 300_000);
    const newest = closedTopic(state, "Newest", 400_000);
    // 15 minutes: cutoff at 1,000,000 - 900,000 = 100,000 prunes the boundary thread.
    const aged = planClosedThreadPrune(state, { now: 1_000_000, retentionSeconds: 900, retentionMax: 0 });
    expect(aged.ids).toEqual([oldest]);
    expect(aged.event).toEqual(buildPruneEvent([oldest], state.seq, 1_000_000));
    // Count cap keeps the newest two closed threads.
    const capped = planClosedThreadPrune(state, { now: 1_000_000, retentionSeconds: 0, retentionMax: 2 });
    expect(capped.ids).toEqual([oldest, older]);
    // Age and cap combine without duplicates; protected ids are kept.
    const combined = planClosedThreadPrune(state, {
      now: 1_000_000,
      retentionSeconds: 750,
      retentionMax: 2,
      protectedIds: new Set([oldest]),
    });
    expect(combined.ids).toEqual([older]);
    // Disabled triggers plan nothing.
    expect(planClosedThreadPrune(state, { now: 9_000_000, retentionSeconds: 0, retentionMax: 0 })).toEqual({
      ids: [],
    });
    // Applying the plan removes only the planned ids and reports nothing left to do.
    expect(applyEvent(state, capped.event!)).toBe(true);
    expect(state.threads.has(newer)).toBe(true);
    expect(state.threads.has(newest)).toBe(true);
    expect(state.threads.get("t1")!.kind).toBe("oversight");
    expect(state.threads.get("t2")!.kind).toBe("todo");
    expect(planClosedThreadPrune(state, { now: 1_000_000, retentionSeconds: 0, retentionMax: 2 })).toEqual({
      ids: [],
    });
  });

  test("closedAt is recorded on close and split, and legacy closed rows still prune", () => {
    const state = createBoard();
    applyEvent(state, buildOpenEvent(state, "Plan", "draft", undefined, 10, { path: planPath }));
    applyEvent(state, buildProposeEvent("t1", planPath, "Plan body", `<form><input name="a"></form>`, 20));
    applyEvent(state, buildReplyEvent("t1", "go", 30, { decision: "execute" }));
    closeThread(state, "t1", 40);
    expect(state.threads.get("t1")!.closedAt).toBe(40);
    const parent = buildOpenEvent(state, "Split me", "draft", undefined, 50, { path: "local://split-plan.md" });
    applyEvent(state, parent);
    applyEvent(
      state,
      buildSplitEvent(
        parent.id,
        [
          { id: "t4", title: "One", path: planPath, scope: "one" },
          { id: "t5", title: "Two", path: "local://two-plan.md", scope: "two" },
        ],
        60,
      ),
    );
    expect(state.threads.get(parent.id)!.closedAt).toBe(60);
    expect(state.threads.get("t4")!.closedAt).toBeUndefined();
    // A legacy closed row without closedAt falls back to its newest row's stamp.
    const legacy = createBoard();
    applyEvent(legacy, buildOpenEvent(legacy, "Legacy", "body", undefined, 100));
    applyEvent(legacy, buildCloseEvent("t1", 150));
    delete legacy.threads.get("t1")!.closedAt;
    const plan = planClosedThreadPrune(legacy, { now: 1_150_000, retentionSeconds: 1_000, retentionMax: 0 });
    expect(plan.ids).toEqual(["t1"]);
  });

  test("trim planning uses 80% hysteresis and stops on forms, reviews, close requests, or queued input", () => {
    const state = createBoard();
    applyEvent(state, buildOpenEvent(state, "Long", "first", undefined, 10));
    for (let index = 0; index < 100; index += 1) {
      applyEvent(state, buildPostEvent("t1", `row ${index}`, undefined, 20 + index));
    }
    const thread = state.threads.get("t1")!;
    expect(thread.messages).toHaveLength(101);
    expect(planThreadTrim(thread, { now: 500, limit: 100 })).toEqual({
      v: 1,
      kind: "trim",
      id: "t1",
      drop: 21,
      at: 500,
    });
    // After trimming to 80 rows, the next plan is idle until the thread passes the limit again.
    applyEvent(state, planThreadTrim(thread, { now: 500, limit: 100 })!);
    expect(thread.messages).toHaveLength(80);
    expect(planThreadTrim(thread, { now: 600, limit: 100 })).toBeUndefined();
    expect(planThreadTrim(thread, { now: 600, limit: 0 })).toBeUndefined();
    expect(planThreadTrim(thread, { now: 600, limit: 100, protected: true })).toBeUndefined();
    applyEvent(state, buildPostEvent("t1", "over", undefined, 700));
    expect(thread.messages).toHaveLength(81);
    expect(planThreadTrim(thread, { now: 800, limit: 80 })).toEqual({
      v: 1,
      kind: "trim",
      id: "t1",
      drop: 17,
      at: 800,
    });

    // An active form blocks trimming.
    const formed = createBoard();
    applyEvent(formed, buildOpenEvent(formed, "Form", "first", undefined, 10));
    for (let index = 0; index < 6; index += 1) {
      applyEvent(formed, buildPostEvent("t1", `row ${index}`, undefined, 20 + index));
    }
    applyEvent(formed, buildPostEvent("t1", "Choose", `<form><input name="a"></form>`, 30));
    expect(planThreadTrim(formed.threads.get("t1")!, { now: 40, limit: 5 })).toBeUndefined();

    // A pending close request blocks trimming.
    const closeAsked = createBoard();
    applyEvent(closeAsked, buildOpenEvent(closeAsked, "Close?", "first", undefined, 10));
    for (let index = 0; index < 6; index += 1) {
      applyEvent(closeAsked, buildPostEvent("t1", `row ${index}`, undefined, 20 + index));
    }
    applyEvent(closeAsked, buildCloseRequestEvent("t1", 30));
    expect(planThreadTrim(closeAsked.threads.get("t1")!, { now: 40, limit: 5 })).toBeUndefined();

    // An undecided plan review blocks trimming.
    const review = createBoard();
    applyEvent(review, buildOpenEvent(review, "Plan", "draft", undefined, 10, { path: planPath }));
    for (let index = 0; index < 6; index += 1) {
      applyEvent(review, buildPostEvent("t1", `row ${index}`, undefined, 20 + index));
    }
    applyEvent(review, buildProposeEvent("t1", planPath, "Plan body", `<form><input name="a"></form>`, 30));
    expect(planThreadTrim(review.threads.get("t1")!, { now: 40, limit: 5 })).toBeUndefined();
  });

  test("trim planning keeps the newest row, latest proposal, and newest operator row", () => {
    // Newest operator row caps the drop.
    const state = createBoard();
    applyEvent(state, buildOpenEvent(state, "Thread", "first", undefined, 10));
    for (let index = 0; index < 9; index += 1) {
      applyEvent(state, buildPostEvent("t1", `row ${index}`, undefined, 20 + index));
    }
    applyEvent(state, buildReplyEvent("t1", "operator row", 50));
    for (let index = 0; index < 25; index += 1) {
      applyEvent(state, buildPostEvent("t1", `after ${index}`, undefined, 60 + index));
    }
    const thread = state.threads.get("t1")!;
    expect(thread.messages).toHaveLength(36);
    // 36 rows to 16 (80% of 20) would drop 20, but the operator row sits at index 10.
    expect(planThreadTrim(thread, { now: 200, limit: 20 })?.drop).toBe(10);
    applyEvent(state, buildReplyEvent("t1", "newer operator row", 210));
    for (let index = 0; index < 10; index += 1) {
      applyEvent(state, buildPostEvent("t1", `more ${index}`, undefined, 220 + index));
    }
    expect(thread.messages).toHaveLength(47);
    // The newest operator row moved near the end, so the full 80% drop fits.
    expect(planThreadTrim(thread, { now: 300, limit: 20 })?.drop).toBe(31);

    // A plan proposal row caps the drop even after approval.
    const plan = createBoard();
    applyEvent(plan, buildOpenEvent(plan, "Plan", "draft", undefined, 10, { path: planPath }));
    applyEvent(plan, buildProposeEvent("t1", planPath, "Plan body", `<form><input name="a"></form>`, 20));
    applyEvent(plan, buildReplyEvent("t1", "go", 30, { decision: "execute" }));
    for (let index = 0; index < 10; index += 1) {
      applyEvent(plan, buildPostEvent("t1", `after ${index}`, undefined, 40 + index));
    }
    const planThread = plan.threads.get("t1")!;
    expect(planThread.messages).toHaveLength(13);
    // Proposal at index 1 blocks any drop past it.
    expect(planThreadTrim(planThread, { now: 100, limit: 10 })?.drop).toBe(1);
    expect(applyEvent(plan, buildTrimEvent("t1", 2, 100))).toBe(false);
    expect(applyEvent(plan, buildTrimEvent("t1", 1, 100))).toBe(true);
  });

  test("Oversight and TODO threads trim history but are never deleted", () => {
    const state = createBoard();
    applyEvent(state, buildCreateEvent(state, "General", 10, undefined, true));
    applyEvent(state, buildTodoThreadEvent(state, 20));
    for (let index = 0; index < 6; index += 1) {
      applyEvent(state, buildPostEvent("t1", `oversight ${index}`, undefined, 30 + index));
      applyEvent(state, buildPostEvent("t2", `todo ${index}`, undefined, 30 + index));
    }
    const oversightPlan = planThreadTrim(state.threads.get("t1")!, { now: 100, limit: 5 });
    expect(oversightPlan).toEqual({ v: 1, kind: "trim", id: "t1", drop: 3, at: 100 });
    const todoPlan = planThreadTrim(state.threads.get("t2")!, { now: 100, limit: 5 });
    expect(todoPlan).toEqual({ v: 1, kind: "trim", id: "t2", drop: 3, at: 100 });
    applyEvent(state, oversightPlan!);
    applyEvent(state, todoPlan!);
    expect(state.threads.get("t1")!.messages).toHaveLength(4);
    expect(state.threads.get("t2")!.messages).toHaveLength(4);
    expect(state.threads.get("t1")!.kind).toBe("oversight");
    expect(state.threads.get("t2")!.kind).toBe("todo");
    // Neither permanent thread qualifies for closed-thread pruning even if marked closed.
    state.threads.get("t1")!.status = "closed";
    state.threads.get("t2")!.status = "closed";
    const plan = planClosedThreadPrune(state, { now: 1_000_000, retentionSeconds: 1, retentionMax: 0 });
    expect(plan.ids).toEqual([]);
    expect(applyEvent(state, buildPruneEvent(["t1", "t2"], 2, 1_000_000))).toBe(false);
    expect(state.threads.size).toBe(2);
  });

  test("rebuildBoard fast-skip matches sequential replay across split, close, prose, cost, trim, and todo", () => {
    const fakeSeq = (seq: number): BoardState => ({ seq }) as BoardState;
    const events = [
      buildCreateEvent(fakeSeq(0), "General", 10, undefined, true),
      buildTodoThreadEvent(fakeSeq(1), 20),
      buildOpenEvent(fakeSeq(2), "Plan", "draft", undefined, 30, { path: planPath }),
      buildProposeEvent("t3", planPath, "Plan body", `<form><input name="a"></form>`, 40),
      buildReplyEvent("t3", "go", 50, { decision: "execute" }),
      buildOpenEvent(fakeSeq(3), "Closed prose", "first", undefined, 60),
      buildPostEvent("t4", "second", undefined, 70),
      buildPostEvent("t4", "third", undefined, 75),
      buildTrimEvent("t4", 1, 78),
      buildCloseEvent("t4", 80),
      buildCloseEvent("t3", 90),
      buildOpenEvent(fakeSeq(4), "Split parent", "draft", undefined, 100, { path: "local://split-plan.md" }),
      buildSplitEvent(
        "t5",
        [
          { id: "t6", title: "Child one", path: planPath, scope: "one" },
          { id: "t7", title: "Child two", path: "local://two-plan.md", scope: "two" },
        ],
        110,
      ),
      buildPostEvent("t7", "second child row", undefined, 120),
      buildReplyEvent("t7", "operator child row", 130),
      buildTrimEvent("t7", 1, 135),
      buildPostEvent("t7", "after trim", undefined, 140),
      buildProposeEvent("t6", planPath, "Child plan", `<form><input name="a"></form>`, 145),
      buildReplyEvent("t6", "go", 148, { decision: "execute" }),
      buildCloseEvent("t6", 150),
      buildPostEvent("t3", "late on closed", undefined, 160),
      buildCostEvent("t4", "run-1", 1.5, 170, 100, "spawn"),
      buildCostEvent("t1", "run-2", 0.5, 172, 10, "director"),
      buildPruneEvent(["t3", "t4", "t5", "t6", "t1", "t2"], 7, 180),
      buildPostEvent("t4", "after prune", undefined, 190),
      buildCostEvent("t4", "run-3", 0.25, 195, 5, "spawn"),
      buildPostEvent("t7", "final", undefined, 200),
      buildTrimEvent("t7", 1, 210),
    ];
    const rebuilt = rebuildBoard(events.map(entry));
    const sequential = createBoard();
    for (const event of events) applyEvent(sequential, event);
    expect(snapshot(rebuilt)).toEqual(snapshot(sequential));
    expect(rebuilt.threads.has("t4")).toBe(false);
    expect(rebuilt.threads.has("t5")).toBe(false);
    expect(rebuilt.threads.has("t6")).toBe(false);
    expect(rebuilt.threads.has("t3")).toBe(false);
    expect(rebuilt.threads.get("t1")!.kind).toBe("oversight");
    expect(rebuilt.threads.get("t2")!.kind).toBe("todo");
    const child = rebuilt.threads.get("t7")!;
    expect(child.messages.map(message => message.text)).toEqual(["operator child row", "after trim", "final"]);
    expect(child.messages).toHaveLength(3);
  });

  test("rebuildBoard fast-skip keeps a plan whose decision followed a later non-proposal form", () => {
    const events = [
      buildOpenEvent({ seq: 0 } as BoardState, "Plan", "draft", undefined, 10, { path: planPath }),
      buildProposeEvent("t1", planPath, "Plan body", `<form><input name="a"></form>`, 20),
      buildPostEvent("t1", "Another form", `<form><input name="b"></form>`, 30),
      buildReplyEvent("t1", "go", 40, { decision: "execute" }),
      buildCloseEvent("t1", 50),
      buildPruneEvent(["t1"], 1, 60),
    ];
    const rebuilt = rebuildBoard(events.map(entry));
    const sequential = createBoard();
    for (const event of events) applyEvent(sequential, event);
    expect(snapshot(rebuilt)).toEqual(snapshot(sequential));
    expect(rebuilt.threads.get("t1")!.status).toBe("open");
    expect(rebuilt.threads.get("t1")!.planStage).toBe("review");
  });
});

describe("todo thread events, rank and task budgets", () => {
  test("builds, parses and applies the permanent todo singleton and refuses a duplicate/close", () => {
    const state = createBoard();
    const event = buildTodoThreadEvent(state, 10);
    expect(event).toEqual({ v: 1, kind: "todo", id: "t1", title: "TODO", at: 10 });
    expect(parseEvent(event)).toEqual(event);
    expect(applyEvent(state, event)).toBe(true);
    expect(state.threads.get("t1")).toMatchObject({
      id: "t1",
      title: "TODO",
      kind: "todo",
      status: "open",
      messages: [{ author: "operator", text: "TODO", at: 10 }],
    });
    expect(applyEvent(state, { ...event, id: "t2" })).toBe(false);
    expect(applyEvent(state, buildCloseEvent("t1", 20))).toBe(false);
    expect(state.threads.get("t1")!.status).toBe("open");
    // Reserved low id does not consume the next sequential board id.
    const low = createBoard();
    expect(applyEvent(low, buildTodoThreadEvent(low, 10, "t0"))).toBe(true);
    expect(allocateThreadId(low)).toBe("t1");
    expect(parseEvent({ ...event, title: "" })).toBeUndefined();
    expect(parseEvent({ ...event, id: "bad" })).toBeUndefined();
    expect(parseEvent({ ...event, v: 2 })).toBeUndefined();
    expect(parseEvent({ ...event, kind: "todo-actor", source: "bogus" })).toBeUndefined();
    expect(parseEvent(buildTodoActorEvent("t1", "operator-command", 20))).toEqual({
      v: 1,
      kind: "todo-actor",
      id: "t1",
      source: "operator-command",
      at: 20,
    });
    expect(parseEvent(buildTodoActorEvent("t1", "operator-retention", 21))).toEqual({
      v: 1,
      kind: "todo-actor",
      id: "t1",
      source: "operator-retention",
      at: 21,
    });
    expect(applyEvent(state, buildTodoActorEvent("t1", "operator-retention", 21))).toBe(true);
  });

  test("parses, applies, clears and replays todo-completion records", () => {
    const state = createBoard();
    const thread = buildTodoThreadEvent(state, 10);
    expect(applyEvent(state, thread)).toBe(true);
    const event = buildTodoCompletionEvent("t1", "  Fix build  ", 1234, 20);
    expect(event).toEqual({
      v: 1,
      kind: "todo-completion",
      id: "t1",
      task: "Fix build",
      completedAt: 1234,
      at: 20,
    });
    expect(parseEvent(event)).toEqual(event);
    expect(parseEvent({ ...event, completedAt: null })).toEqual({ ...event, completedAt: null });
    expect(parseEvent({ ...event, completedAt: 1 })).toEqual({ ...event, completedAt: 1 });
    expect(parseEvent({ ...event, task: "x".repeat(500) })).toMatchObject({ task: "x".repeat(500) });

    expect(parseEvent({ ...event, id: "bad" })).toBeUndefined();
    expect(parseEvent({ ...event, task: "" })).toBeUndefined();
    expect(parseEvent({ ...event, task: "   " })).toBeUndefined();
    expect(parseEvent({ ...event, task: "x".repeat(501) })).toBeUndefined();
    expect(parseEvent({ ...event, completedAt: 0 })).toBeUndefined();
    expect(parseEvent({ ...event, completedAt: -5 })).toBeUndefined();
    expect(parseEvent({ ...event, completedAt: Number.NaN })).toBeUndefined();
    expect(parseEvent({ ...event, completedAt: Number.POSITIVE_INFINITY })).toBeUndefined();
    expect(parseEvent({ ...event, completedAt: "1234" })).toBeUndefined();
    expect(parseEvent({ ...event, at: Number.NaN })).toBeUndefined();
    expect(parseEvent({ ...event, v: 2 })).toBeUndefined();

    expect(applyEvent(state, event)).toBe(true);
    expect(state.taskCompletedAt.get("Fix build")).toBe(1234);

    // Missing or non-TODO threads reject the record without touching the map.
    expect(applyEvent(createBoard(), event)).toBe(false);
    const topic = createBoard();
    applyEvent(topic, buildOpenEvent(topic, "Topic", "hi", undefined, 10));
    expect(applyEvent(topic, event)).toBe(false);
    expect(topic.taskCompletedAt.size).toBe(0);

    expect(applyEvent(state, buildTodoCompletionEvent("t1", "Fix build", null, 30))).toBe(true);
    expect(state.taskCompletedAt.has("Fix build")).toBe(false);

    const rebuilt = rebuildBoard([
      entry(thread),
      entry(buildTodoCompletionEvent("t1", "Fix build", 1200, 20)),
      entry(buildTodoCompletionEvent("t1", "Add tests", 1300, 21)),
      entry(buildTodoCompletionEvent("t1", "Add tests", null, 22)),
    ]);
    expect(rebuilt.taskCompletedAt.get("Fix build")).toBe(1200);
    expect(rebuilt.taskCompletedAt.has("Add tests")).toBe(false);
  });

  test("ranks TODO directly below Oversight in both sorts and exempts it from awaitingOperator", () => {
    const state = createBoard();
    applyEvent(state, buildTodoThreadEvent(state, 10));
    applyEvent(state, buildOpenEvent(state, "Topic", "hi", undefined, 30));
    applyEvent(state, buildCreateEvent(state, "Plan", 40, { path: "local://p-plan.md" }));
    applyEvent(state, buildCreateEvent(state, "General", 50, undefined, true));
    const idsCreated = orderedThreads([...state.threads.values()], "created").map(thread => thread.kind);
    expect(idsCreated).toEqual(["oversight", "todo", "topic", "plan"]);
    const idsActivity = orderedThreads([...state.threads.values()], "activity").map(thread => thread.kind);
    expect(idsActivity[0]).toBe("oversight");
    expect(idsActivity[1]).toBe("todo");
    expect(orderedOpenThreads(state).map(thread => thread.kind).slice(0, 2)).toEqual(["oversight", "todo"]);
    expect(awaitsOperator(state.threads.values().next().value!)).toBe(false);
    const todo = [...state.threads.values()].find(thread => thread.kind === "todo")!;
    expect(awaitsOperator(todo)).toBe(false);
    expect(todo.title).toBe("TODO");
  });

  test("applies task budget and time events with caps and drops unknown/non-todo targets", () => {
    const state = createBoard();
    applyEvent(state, buildTodoThreadEvent(state, 10));
    const budgetEvent = buildTodoTaskBudgetEvent("t1", "task-fix-build", { tokens: 1000, cost: 2, seconds: 60 }, 20, 500);
    expect(budgetEvent).toEqual({
      v: 1,
      kind: "todo-task-budget",
      id: "t1",
      task: "task-fix-build",
      tokens: 1000,
      cost: 2,
      seconds: 60,
      elapsedMs: 500,
      at: 20,
    });
    expect(parseEvent(budgetEvent)).toEqual(budgetEvent);
    expect(applyEvent(state, budgetEvent)).toBe(true);
    expect(state.taskBudgets.get("task-fix-build")).toEqual({ tokens: 1000, cost: 2, seconds: 60, elapsedMs: 500 });
    const timeEvent = buildTodoTaskTimeEvent("t1", "task-fix-build", 45_000, 30);
    expect(parseEvent(timeEvent)).toEqual(timeEvent);
    expect(applyEvent(state, timeEvent)).toBe(true);
    expect(state.taskTime.get("task-fix-build")).toBe(45_000);
    // Time is capped by the seconds cap and replay keeps the largest checkpoint.
    expect(applyEvent(state, buildTodoTaskTimeEvent("t1", "task-fix-build", 90_000, 40))).toBe(true);
    expect(state.taskTime.get("task-fix-build")).toBe(90_000);
    expect(state.taskBudgets.get("task-fix-build")!.elapsedMs).toBe(60_000);
    // Clearing removes the budget; time survives.
    expect(applyEvent(state, buildTodoTaskBudgetEvent("t1", "task-fix-build", null, 50))).toBe(true);
    expect(state.taskBudgets.has("task-fix-build")).toBe(false);
    expect(state.taskTime.get("task-fix-build")).toBe(90_000);
    // Validation refuses invalid tags, caps and non-todo targets.
    expect(parseEvent({ ...budgetEvent, task: "bad tag" })).toBeUndefined();
    expect(parseEvent({ ...budgetEvent, tokens: -1 })).toBeUndefined();
    expect(parseEvent({ ...budgetEvent, seconds: 604_801 })).toBeUndefined();
    expect(parseEvent({ ...budgetEvent, cost: 1_000_001 })).toBeUndefined();
    expect(parseEvent({ ...timeEvent, elapsedMs: -1 })).toBeUndefined();
    expect(parseEvent({ ...timeEvent, task: "task-TOO" })).toBeUndefined();
    applyEvent(state, buildOpenEvent(state, "Topic", "hi", undefined, 30));
    expect(applyEvent(state, { ...budgetEvent, id: "t2" })).toBe(false);
    expect(applyEvent(state, { ...timeEvent, id: "t2" })).toBe(false);
    expect(applyEvent(state, buildTodoActorEvent("t2", "prose", 30))).toBe(false);
  });

  test("formatList and formatReadThread surface TODO counts and subject suffix", () => {
    const state = createBoard();
    applyEvent(state, buildTodoThreadEvent(state, 10));
    applyEvent(state, buildCreateEvent(state, "Draft", 20));
    expect(formatWidgetLines(state)).toEqual(["ViBoard · 2 threads · 0 plans · 0 waiting · /viboard to open"]);
    expect(formatList(state, "created", { completed: 2, total: 5 })).toContain('[todo 2/5] "TODO"');
    expect(formatList(state, "created")).toContain("t1 [todo]");
    const todo = state.threads.get("t1")!;
    const read = formatReadThread(todo, { todo: "TODO · Fix build · 0/1 done" });
    expect(read).toContain('Thread t1 "TODO" (open, todo, 1 message):');
    expect(read).toContain("TODO · Fix build · 0/1 done");
  });
});

describe("QUESTION threads", () => {
  const FORM = '<form><p>Which database?</p><label><input type="radio" name="db" value="sqlite"> SQLite</label><label><input type="radio" name="db" value="postgres"> Postgres</label></form>';
  const TEXT_FORM = '<form><label>Notes <textarea name="notes"></textarea></label></form>';
  const closeQuestion = (state: BoardState, id: string, answer: string, at: number) => {
    expect(applyEvent(state, buildCloseEvent(id, at, answer))).toBe(true);
  };

  test("builds, parses and applies a question linked to a parent form field", () => {
    const state = createBoard();
    open(state, "Topic", "first", 10, FORM);
    expect(questionTitle("db", "  Which   database? ")).toBe("Which database?");
    expect(questionTitle("db", "   ")).toBe("db");
    expect(questionTitle("db", "x".repeat(MAX_TITLE + 10)).length).toBe(MAX_TITLE);
    expect(questionLockText("t2")).toBe("[t2] QUESTION opened to generate an answer. Discuss there.");
    const event = buildQuestionEvent(state, "t1", "db", "Which database?", 20);
    expect(event).toEqual({
      v: 1,
      kind: "question",
      id: "t2",
      title: "Which database?",
      parentId: "t1",
      field: "db",
      label: "Which database?",
      at: 20,
    });
    expect(parseEvent(event)).toEqual(event);
    expect(applyEvent(state, event)).toBe(true);
    const thread = state.threads.get("t2")!;
    expect(thread).toMatchObject({
      id: "t2",
      title: "Which database?",
      kind: "question",
      status: "open",
      createdAt: 20,
      questionLink: { parentId: "t1", field: "db", label: "Which database?" },
      messages: [{ author: "director", text: "Which database?", at: 20 }],
    });
    expect(state.seq).toBe(2);
    // The seeded Director row stays hidden from the director until the operator writes.
    expect(awaitingOperator(thread)).toBe(true);
    expect(formatList(state)).not.toContain("t2");
    applyEvent(state, buildReplyEvent("t2", "why?", 30));
    expect(awaitingOperator(thread)).toBe(false);
    expect(formatList(state)).toContain("t2 [question]");
    expect(formatReadThread(thread)).toContain('Thread t2 "Which database?" (open, question for t1 field db, 2 messages):');
  });

  test("a long QUESTION label seeds the complete Director opening row while the title stays capped", () => {
    const state = createBoard();
    open(state, "Topic", "first", 10, FORM);
    const label = `Which database should the shared staging cluster use for the migration? ${"x".repeat(160)}`;
    expect(label.length).toBeGreaterThan(MAX_TITLE);
    const event = buildQuestionEvent(state, "t1", "db", label, 20);
    expect(event.title.length).toBe(MAX_TITLE);
    expect(parseEvent(event)).toEqual(event);
    expect(applyEvent(state, event)).toBe(true);
    const thread = state.threads.get("t2")!;
    expect(thread.title.length).toBe(MAX_TITLE);
    expect(thread.messages).toEqual([{ author: "director", text: event.label, at: 20 }]);
    expect(awaitingOperator(thread)).toBe(true);
    expect(formatList(state)).not.toContain("t2");
    applyEvent(state, buildReplyEvent("t2", "use postgres", 30));
    expect(thread.messages.map(message => [message.author, message.at])).toEqual([
      ["director", 20],
      ["operator", 30],
    ]);
    expect(awaitingOperator(thread)).toBe(false);
    expect(formatList(state)).toContain("t2 [question]");
  });

  test("question event parsing and application reject malformed links", () => {
    const base = {
      v: 1 as const,
      kind: "question" as const,
      id: "t2",
      title: "Which?",
      parentId: "t1",
      field: "db",
      label: "Which?",
      at: 20,
    };
    expect(parseEvent(base)).toEqual(base);
    for (const bad of [
      { ...base, title: "" },
      { ...base, title: "x".repeat(MAX_TITLE + 1) },
      { ...base, parentId: "nope" },
      { ...base, parentId: "t2" },
      { ...base, field: "   " },
      { ...base, field: "x".repeat(MAX_QUESTION_FIELD + 1) },
      { ...base, label: 3 },
      { ...base, label: "" },
      { ...base, label: "   " },
      { ...base, label: "x".repeat(MAX_QUESTION_LABEL + 1) },
    ]) {
      expect(parseEvent(bad)).toBeUndefined();
    }
  });

  test("parent eligibility requires an open topic, plan or QUESTION with an active form; IRC and permanent threads refuse", () => {
    const noForm = createBoard();
    open(noForm, "No form", "first", 10);
    expect(applyEvent(noForm, buildQuestionEvent(noForm, "t1", "db", "Which?", 20))).toBe(false);

    const oversight = createBoard();
    applyEvent(oversight, buildOversightThreadEvent(oversight, 10));
    applyEvent(oversight, buildPostEvent("t1", "form", FORM, 20));
    expect(activeFormMessage(oversight.threads.get("t1")!)).toBeDefined();
    expect(
      applyEvent(oversight, {
        ...buildQuestionEvent(oversight, "t1", "db", "Which?", 30),
        id: "t9",
      }),
    ).toBe(false);

    const todo = createBoard();
    applyEvent(todo, buildTodoThreadEvent(todo, 10, "t0"));
    applyEvent(todo, buildPostEvent("t0", "form", FORM, 20));
    expect(activeFormMessage(todo.threads.get("t0")!)).toBeDefined();
    expect(
      applyEvent(todo, {
        ...buildQuestionEvent(todo, "t0", "db", "Which?", 30),
        id: "t9",
      }),
    ).toBe(false);

    const irc = createBoard();
    irc.threads.set("t9", {
      id: "t9",
      title: "Worker",
      status: "open",
      createdAt: 1,
      kind: "irc",
      messages: [{ author: "director", text: "form", html: FORM, at: 2 }],
    });
    expect(
      applyEvent(irc, {
        ...buildQuestionEvent(irc, "t9", "db", "Which?", 30),
        id: "t10",
      }),
    ).toBe(false);

    const plan = createBoard();
    applyEvent(plan, buildCreateEvent(plan, "Plan", 10, { path: "local://x-plan.md" }));
    applyEvent(plan, buildPostEvent("t1", "form", FORM, 20));
    expect(applyEvent(plan, buildQuestionEvent(plan, "t1", "db", "Which?", 30))).toBe(true);
  });

  test("nested QUESTION parents work, duplicate open parent+field refuses, and ids stay acyclic", () => {
    const state = createBoard();
    open(state, "Topic", "first", 10, FORM);
    const q1 = buildQuestionEvent(state, "t1", "db", "Which database?", 20);
    expect(applyEvent(state, q1)).toBe(true);
    expect(applyEvent(state, buildQuestionEvent(state, "t1", "db", "Which database?", 30))).toBe(false);
    // A QUESTION with an active director form is a parent candidate.
    applyEvent(state, buildPostEvent("t2", "form", TEXT_FORM, 30));
    const q2 = buildQuestionEvent(state, "t2", "notes", "Notes", 40);
    expect(q2.id).toBe("t3");
    expect(applyEvent(state, q2)).toBe(true);
    expect(state.threads.get("t3")!.questionLink).toEqual({
      parentId: "t2",
      field: "notes",
      label: "Notes",
    });
    // Children never take an id at or below their parent's, which keeps links acyclic.
    expect(
      applyEvent(state, {
        ...buildQuestionEvent(state, "t1", "other", "Other", 50),
        id: "t1",
      }),
    ).toBe(false);
    expect(
      applyEvent(state, {
        ...buildQuestionEvent(state, "t3", "field", "Field", 50),
        id: "t2",
      }),
    ).toBe(false);
    // A parent with an open direct child refuses to close; closing the child frees both.
    expect(applyEvent(state, buildCloseEvent("t2", 55, "postgres"))).toBe(false);
    closeQuestion(state, "t3", "detail", 58);
    closeQuestion(state, "t2", "postgres", 60);
    expect(applyEvent(state, buildQuestionEvent(state, "t1", "db", "Which database?", 70))).toBe(true);
  });

  test("proposedAnswer and closeAnswer validate, trim, sanitize and stay kind-scoped", () => {
    const validPost = {
      v: 1 as const,
      kind: "post" as const,
      id: "t1",
      text: "propose",
      html: questionCloseHtml("yes"),
      closeRequest: true as const,
      proposedAnswer: "  yes \n ",
      at: 10,
    };
    expect(parseEvent(validPost)).toEqual({ ...validPost, proposedAnswer: "yes" });
    for (const bad of [
      { ...validPost, proposedAnswer: "   " },
      { ...validPost, proposedAnswer: "x".repeat(MAX_PROPOSED_ANSWER + 1) },
      { ...validPost, proposedAnswer: 4 },
      { ...validPost, closeRequest: false },
      { ...validPost, closeRequest: undefined },
    ]) {
      expect(parseEvent(bad)).toBeUndefined();
    }
    const validClose = { v: 1 as const, kind: "close" as const, id: "t2", closeAnswer: "  sqlite \n", at: 20 };
    expect(parseEvent(validClose)).toEqual({ ...validClose, closeAnswer: "sqlite" });
    for (const bad of [
      { ...validClose, closeAnswer: "  " },
      { ...validClose, closeAnswer: "x".repeat(MAX_QUESTION_ANSWER + 1) },
      { ...validClose, closeAnswer: 3 },
    ]) {
      expect(parseEvent(bad)).toBeUndefined();
    }

    const state = createBoard();
    open(state, "Topic", "first", 10, FORM);
    const q = buildQuestionEvent(state, "t1", "db", "Which?", 20);
    applyEvent(state, q);
    // An answerless QUESTION close is refused; only an explicit accepted answer closes it.
    expect(applyEvent(state, buildCloseEvent("t2", 25))).toBe(false);
    expect(state.threads.get("t2")!.status).toBe("open");
    // The close-request radio group maps to its human caption, never the raw field name.
    const closeForm = parseHtmlForm(decodeFormEntities(questionCloseHtml("proposed")));
    const closeField = closeForm.fields.find(field => field.name === CLOSE_REQUEST_FIELD);
    expect(closeField).toBeDefined();
    expect(fieldQuestions(closeForm).get(closeField!)).toBe("Close with this answer or keep it open.");
    const plainForm = parseHtmlForm(decodeFormEntities(closeRequestHtml()));
    const plainField = plainForm.fields.find(field => field.name === CLOSE_REQUEST_FIELD);
    expect(plainField).toBeDefined();
    expect(fieldQuestions(plainForm).get(plainField!)).toBe("Close this thread?");
    // A non-question close-request post rejects a proposedAnswer; a question one requires it.
    expect(
      applyEvent(state, {
        v: 1,
        kind: "post",
        id: "t1",
        text: "close",
        html: questionCloseHtml("x"),
        closeRequest: true,
        proposedAnswer: "x",
        at: 30,
      }),
    ).toBe(false);
    expect(
      applyEvent(state, {
        v: 1,
        kind: "post",
        id: "t2",
        text: "close",
        html: questionCloseHtml("x"),
        closeRequest: true,
        at: 30,
      }),
    ).toBe(false);
    // A closeAnswer on a non-question close refuses; a question close stores it.
    expect(applyEvent(state, buildCloseEvent("t1", 30, "sqlite"))).toBe(false);
    expect(state.threads.get("t1")!.status).toBe("open");
    const request = buildQuestionCloseRequestEvent("t2", "  <sqlite & \"yes\"> 'quoted'  ", 40);
    expect(parseEvent(request)).toEqual(request);
    expect(request).toMatchObject({
      kind: "post",
      id: "t2",
      text: QUESTION_CLOSE_REQUEST_TEXT,
      closeRequest: true,
      proposedAnswer: '<sqlite & "yes"> \'quoted\'',
    });
    expect(request.html!).toContain("&lt;sqlite &amp; &quot;yes&quot;&gt; &#39;quoted&#39;");
    expect(request.html!).toContain("<pre>");
    expect(request.html!).toContain("</pre>\n  <p>Close with this answer or keep it open.</p>\n  <label>");
    expect(request.html!).toContain('name="close_request"');
    expect(request.html!).toContain('value="close" checked');
    expect(request.html!).not.toContain('value="keep" checked');
    expect(closeRequestHtml()).toContain('value="keep" checked');
    expect(closeRequestHtml()).not.toContain('value="close" checked');
    expect(request.html!).toContain('name="clarification"');
    expect(request.html!).not.toContain("<button");
    expect(request.html!).not.toContain("<script");
    expect(request.html!).not.toContain("<style");
    expect(request.html!.length).toBeLessThanOrEqual(MAX_HTML);
    expect(applyEvent(state, request)).toBe(true);
    expect(activeFormMessage(state.threads.get("t2")!)).toMatchObject({
      closeRequest: true,
      proposedAnswer: '<sqlite & "yes"> \'quoted\'',
    });
    closeQuestion(state, "t2", '  <sqlite & "yes"> \'quoted\' ', 50);
    expect(state.threads.get("t2")!.closeAnswer).toBe('<sqlite & "yes"> \'quoted\'');
    expect(formatQuestionCloseRequestResult("t2")).toBe(
      "Close request posted on ViBoard QUESTION thread t2; proposed answer recorded; pending the operator's accept or reject.",
    );
  });

  test("automated Operator prompt rows validate, stay QUESTION-scoped, and replay durably", () => {
    const raw = {
      v: 1 as const,
      kind: "reply" as const,
      id: "t2",
      text: QUESTION_EMPTY_PROMPT_TEXT,
      automated: true as const,
      at: 30,
    };
    expect(parseEvent(raw)).toEqual(raw);
    expect(parseEvent({ ...raw, automated: undefined })).toEqual({
      v: 1,
      kind: "reply",
      id: "t2",
      text: QUESTION_EMPTY_PROMPT_TEXT,
      at: 30,
    });
    for (const bad of [
      { ...raw, automated: false },
      { ...raw, automated: "true" },
      { ...raw, automated: 1 },
      { ...raw, automated: null },
    ]) {
      expect(parseEvent(bad)).toBeUndefined();
    }

    const state = createBoard();
    open(state, "Topic", "Which?", 10, FORM);
    const q = buildQuestionEvent(state, "t1", "db", "Which database?", 20);
    expect(applyEvent(state, q)).toBe(true);
    const thread = state.threads.get("t2")!;
    expect(awaitingOperator(thread)).toBe(true);
    // Rejected off a QUESTION, and with data or notice even on one.
    expect(applyEvent(state, { ...raw, id: "t1" })).toBe(false);
    expect(applyEvent(state, { ...raw, data: { db: "sqlite" } })).toBe(false);
    expect(applyEvent(state, { ...raw, notice: "review" })).toBe(false);
    expect(thread.messages).toHaveLength(1);
    const event = buildAutomatedOperatorEvent("t2", QUESTION_EMPTY_PROMPT_TEXT, 30);
    expect(parseEvent(event)).toEqual(event);
    expect(applyEvent(state, event)).toBe(true);
    const row = thread.messages[1]!;
    expect(row).toMatchObject({ author: "operator", text: QUESTION_EMPTY_PROMPT_TEXT, automated: true, at: 30 });
    expect(row.data).toBeUndefined();
    expect(row.notice).toBeUndefined();
    expect(speakerWord(row)).toBe("Operator");
    expect(awaitingOperator(thread)).toBe(false);
    expect(lastReplyMessage(thread)).toBe(row);
    expect(awaitsOperator(thread)).toBe(false);
    expect(operatorRequestedClose(thread)).toBe(false);
    expect(questionLinksFor(state, "t1")[0]!.answer).toBeUndefined();

    const rebuilt = rebuildBoard([
      entry({ v: 1, kind: "open", id: "t1", title: "Topic", text: "Which?", html: FORM, at: 10 }),
      entry({
        v: 1,
        kind: "question",
        id: "t2",
        title: "Which database?",
        parentId: "t1",
        field: "db",
        label: "Which database?",
        at: 20,
      }),
      entry(event),
      // Invalid automated shapes are refused on replay exactly as in `applyEvent`.
      entry({ ...raw, data: { db: "sqlite" }, at: 40 }),
      entry({ ...raw, notice: "review", at: 50 }),
      entry({ ...raw, id: "t1", at: 60 }),
    ]);
    const replayed = rebuilt.threads.get("t2")!;
    expect(replayed.messages).toMatchObject([
      { author: "director", text: "Which database?" },
      { author: "operator", text: QUESTION_EMPTY_PROMPT_TEXT, automated: true, at: 30 },
    ]);
    expect(replayed.messages).toHaveLength(2);
  });

  test("questionLinksFor and openQuestionThreadsFor walk direct children oldest-first with explicit answers only", () => {
    const state = createBoard();
    open(state, "Topic", "first", 10, FORM);
    const q1 = buildQuestionEvent(state, "t1", "db", "Which database?", 20);
    applyEvent(state, q1);
    const q2 = buildQuestionEvent(state, "t1", "notes", "Notes", 25);
    applyEvent(state, q2);
    // No prose fallback: an open question's messages never become an answer.
    applyEvent(state, buildReplyEvent("t2", "sqlite", 26));
    applyEvent(state, buildPostEvent("t2", "the answer is postgres", undefined, 27));
    // A rejected (kept-open) close request also never becomes an answer.
    applyEvent(state, buildQuestionCloseRequestEvent("t2", "postgres", 28));
    applyEvent(state, buildReplyEvent("t2", "Rejected the proposed answer: still unsure", 29, { close_request: "keep" }));
    let links = questionLinksFor(state, "t1");
    expect(links.map(link => [link.id, link.status, link.answer])).toEqual([
      ["t2", "open", undefined],
      ["t3", "open", undefined],
    ]);
    expect(openQuestionThreadsFor(state, "t1").map(thread => thread.id)).toEqual(["t2", "t3"]);
    expect(openQuestionChildIds(state, "t1")).toEqual(["t2", "t3"]);
    // A QUESTION with an active form is itself a parent; nested links stay direct.
    expect(applyEvent(state, buildQuestionCloseRequestEvent("t2", "postgres", 30))).toBe(true);
    const nested = buildQuestionEvent(state, "t2", "clarification", "clarification", 31);
    expect(applyEvent(state, nested)).toBe(true);
    expect(questionLinksFor(state, "t2").map(link => link.id)).toEqual([nested.id]);
    expect(questionLinksFor(state, "t1").map(link => link.id)).toEqual(["t2", "t3"]);
    expect(openQuestionChildIds(state, "t2")).toEqual([nested.id]);
    // A QUESTION parent with an open nested child refuses to close; an answerless close refuses too.
    expect(applyEvent(state, buildCloseEvent("t2", 32, "postgres"))).toBe(false);
    expect(applyEvent(state, buildCloseEvent("t3", 32))).toBe(false);
    expect(state.threads.get("t2")!.status).toBe("open");
    expect(state.threads.get("t3")!.status).toBe("open");
    closeQuestion(state, nested.id, "clarification", 32);
    closeQuestion(state, "t2", "postgres", 33);
    closeQuestion(state, "t3", "sqlite", 34);
    links = questionLinksFor(state, "t1");
    expect(links.map(link => [link.id, link.status, link.answer, link.clipped])).toEqual([
      ["t2", "closed", "postgres", false],
      ["t3", "closed", "sqlite", false],
    ]);
    expect(openQuestionThreadsFor(state, "t1")).toEqual([]);
    expect(openQuestionThreadsFor(state, "t2")).toEqual([]);
    // A legacy closed row without a closeAnswer still yields no fill answer; long answers clip.
    state.threads.get("t3")!.closeAnswer = undefined;
    links = questionLinksFor(state, "t1");
    expect(links[1]!.answer).toBeUndefined();
    const long = "x".repeat(MAX_QUESTION_ANSWER + 5);
    state.threads.get("t3")!.closeAnswer = long;
    links = questionLinksFor(state, "t1");
    expect(links[1]!.answer).toHaveLength(MAX_QUESTION_ANSWER);
    expect(links[1]!.clipped).toBe(true);
  });

  test("KIND_RANK orders QUESTION between plan and IRC", () => {
    expect(KIND_RANK).toEqual({ oversight: 0, todo: 1, topic: 2, plan: 3, question: 4, irc: 5 });
    const state = createBoard();
    applyEvent(state, buildOversightThreadEvent(state, 1));
    applyEvent(state, buildTodoThreadEvent(state, 2, "t0"));
    open(state, "Topic", "first", 3);
    applyEvent(state, buildCreateEvent(state, "Plan", 4, { path: "local://p-plan.md" }));
    open(state, "Question parent", "form", 5, FORM);
    applyEvent(state, buildQuestionEvent(state, "t4", "db", "Which?", 6));
    state.threads.set("t9", {
      id: "t9",
      title: "Worker",
      status: "open",
      createdAt: 1,
      kind: "irc",
      messages: [{ author: "operator", text: "Worker", at: 1 }],
    });
    expect(orderedThreads([...state.threads.values()], "created").map(thread => thread.id)).toEqual([
      "t1",
      "t0",
      "t2",
      "t4",
      "t3",
      "t5",
      "t9",
    ]);
  });

  test("orderedThreads nests plan-linked QUESTIONs depth-first under their plan", () => {
    const thread = (
      id: string,
      kind: Thread["kind"],
      createdAt: number,
      parentId?: string,
      form = FORM,
    ): Thread => ({
      id,
      title: id,
      status: "open",
      createdAt,
      messages: [{ author: "director", text: "form", html: form, at: createdAt }],
      kind,
      ...(kind === "question" && parentId !== undefined
        ? { questionLink: { parentId, field: id, label: `Question ${id}` } }
        : {}),
    });
    const planA = thread("t1", "plan", 10);
    const planB = thread("t2", "plan", 20);
    const topic = thread("t3", "topic", 30);
    const qPlanA1 = thread("t4", "question", 100, "t1");
    const qNested = thread("t5", "question", 110, "t4");
    const qNested2 = thread("t6", "question", 120, "t5");
    const qPlanA2 = thread("t7", "question", 130, "t1");
    const qPlanB = thread("t8", "question", 140, "t2");
    const qTopic = thread("t9", "question", 150, "t3");
    const qOrphan = thread("t10", "question", 160, "t99");
    const ordered = orderedThreads(
      [qTopic, qPlanA2, qNested2, planB, qNested, qOrphan, planA, qPlanA1, qPlanB, topic],
      "created",
    );
    expect(ordered.map(item => item.id)).toEqual([
      "t3",
      "t1",
      "t4",
      "t5",
      "t6",
      "t7",
      "t2",
      "t8",
      "t9",
      "t10",
    ]);
    // Siblings follow the activity sort when requested; the plan subtree stays contiguous.
    const byActivity = orderedThreads(
      [
        { ...qPlanA1, messages: [{ author: "operator", text: "old", at: 100 }] },
        { ...qPlanA2, messages: [{ author: "operator", text: "new", at: 999 }] },
        planA,
      ],
      "activity",
    );
    expect(byActivity.map(item => item.id)).toEqual(["t1", "t7", "t4"]);
  });

  test("orderedThreads stays safe for cyclic QUESTION links and closed parents", () => {
    const question = (id: string, parent: string, status: Thread["status"] = "open"): Thread => ({
      id,
      title: id,
      status,
      createdAt: 1,
      messages: [{ author: "director", text: "q", at: 1 }],
      kind: "question",
      questionLink: { parentId: parent, field: id, label: id },
    });
    const plan: Thread = {
      id: "t1",
      title: "Plan",
      status: "open",
      createdAt: 1,
      messages: [{ author: "director", text: "p", at: 1 }],
      kind: "plan",
    };
    const closedPlan: Thread = { ...plan, id: "t2", status: "closed" };
    const cyclicA = question("t3", "t4");
    const cyclicB = question("t4", "t3");
    const underClosed = question("t5", "t2");
    const attached = question("t6", "t1");
    expect(orderedThreads([cyclicB, plan, underClosed, attached, cyclicA, closedPlan], "created").map(t => t.id)).toEqual([
      "t1",
      "t6",
      "t2",
      "t3",
      "t4",
      "t5",
    ]);
  });

  test("prune, trim and replay retain a closed QUESTION answer and prune closed questions", () => {
    const state = createBoard();
    const events: BoardEvent[] = [];
    const push = (event: BoardEvent) => {
      events.push(event);
      expect(applyEvent(state, event)).toBe(true);
    };
    push(buildOpenEvent(state, "Topic", "first", FORM, 10));
    push(buildQuestionEvent(state, "t1", "db", "Which database?", 20));
    for (let n = 0; n < 6; n += 1) {
      push(buildPostEvent("t2", `row ${n}`, undefined, 30 + n));
    }
    // Trim drops old rows but never loses the thread's fields.
    push(buildTrimEvent("t2", 2, 40));
    expect(state.threads.get("t2")!.messages).toHaveLength(5);
    push(buildQuestionCloseRequestEvent("t2", "postgres", 50));
    push(buildCloseEvent("t2", 60, "postgres"));
    expect(state.threads.get("t2")!.closeAnswer).toBe("postgres");
    const rebuilt = rebuildBoard(events.map(entry));
    expect(rebuilt.threads.get("t2")).toMatchObject({
      kind: "question",
      status: "closed",
      closeAnswer: "postgres",
      questionLink: { parentId: "t1", field: "db", label: "Which database?" },
    });
    expect(questionLinksFor(rebuilt, "t1")[0]).toMatchObject({
      id: "t2",
      answer: "postgres",
      clipped: false,
    });
    // Retention keeps the pending backfill while the parent form is still active.
    expect(planClosedThreadPrune(state, { now: 2_000, retentionSeconds: 1, retentionMax: 0 }).ids).toEqual([]);
    // Once the parent is answered, the closed question prunes normally and its answer survives until then.
    push(buildReplyEvent("t1", "postgres", 70, { db: "postgres" }));
    expect(activeFormMessage(state.threads.get("t1")!)).toBeUndefined();
    const prune = planClosedThreadPrune(state, { now: 2_000, retentionSeconds: 1, retentionMax: 0 });
    expect(prune.ids).toEqual(["t2"]);
    expect(applyEvent(state, prune.event!)).toBe(true);
    expect(state.threads.has("t2")).toBe(false);
    const prunedRebuild = rebuildBoard([...events, prune.event!].map(entry));
    expect(prunedRebuild.threads.has("t2")).toBe(false);
    expect(prunedRebuild.seq).toBe(2);
  });

  test("prune pre-scan mirrors refused closes, question open-child guards and split guards", () => {
    const state = createBoard();
    const events: BoardEvent[] = [];
    const push = (event: BoardEvent) => {
      events.push(event);
      expect(applyEvent(state, event)).toBe(true);
    };
    push(buildOpenEvent(state, "Topic", "first", FORM, 10));
    push(buildQuestionEvent(state, "t1", "db", "Which?", 20));
    // A forged close on the parent and an answerless close on the child both refuse.
    const forgedParentClose = buildCloseEvent("t1", 30);
    expect(applyEvent(state, forgedParentClose)).toBe(false);
    events.push(forgedParentClose);
    const answerless = buildCloseEvent("t2", 31);
    expect(applyEvent(state, answerless)).toBe(false);
    events.push(answerless);
    // The prune pre-scan must not treat the refused answerless close as closed and skip the child.
    const forgedPrune = buildPruneEvent(["t2"], state.seq, 40);
    events.push(forgedPrune);
    const rebuilt = rebuildBoard(events.map(entry));
    expect(rebuilt.threads.get("t2")).toMatchObject({ kind: "question", status: "open" });
    expect(rebuilt.threads.get("t1")).toMatchObject({ kind: "topic", status: "open" });
    // A plan split refuses while an open QUESTION child hangs off it.
    const splitState = createBoard();
    const splitEvents: BoardEvent[] = [];
    const pushSplit = (event: BoardEvent) => {
      splitEvents.push(event);
      expect(applyEvent(splitState, event)).toBe(true);
    };
    pushSplit(buildCreateEvent(splitState, "Plan", 10, { path: "local://p-plan.md" }));
    pushSplit(buildPostEvent("t1", "form", FORM, 20));
    pushSplit(buildQuestionEvent(splitState, "t1", "db", "Which?", 30));
    const split = buildSplitEvent(
      "t1",
      [
        { id: "t3", title: "Part", scope: "scope", path: "local://a-plan.md" },
        { id: "t4", title: "Part 2", scope: "scope", path: "local://b-plan.md" },
      ],
      40,
    );
    expect(applyEvent(splitState, split)).toBe(false);
    splitEvents.push(split);
    expect(rebuildBoard(splitEvents.map(entry)).threads.get("t1")).toMatchObject({ kind: "plan", status: "open" });
    expect(rebuildBoard(splitEvents.map(entry)).threads.has("t3")).toBe(false);
  });
});
