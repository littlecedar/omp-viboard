import { describe, expect, test } from "bun:test";
import {
  DRAFT_TYPE,
  EVENT_TYPE,
  MAX_HTML,
  MAX_MESSAGE,
  MAX_PLAN_PARTS,
  MAX_QUERY_LENGTH,
  MAX_RUN_ID,
  MAX_SLUG,
  MAX_TITLE,
  PLAN_URL,
  ADVISOR_LABEL,
  COMPACTION_LABEL,
  activeFormMessage,
  advisorNotesOf,
  applyEvent,
  askPhrase,
  asksQuestion,
  authorLabel,
  awaitingInput,
  awaitsOperator,
  buildAdvisorEvent,
  buildCloseEvent,
  buildCostEvent,
  buildCreateEvent,
  buildDraftEvent,
  buildOpenEvent,
  buildPostEvent,
  buildProposeEvent,
  buildPromoteEvent,
  buildRecallEvent,
  buildReplyEvent,
  buildSplitEvent,
  compareText,
  createBoard,
  enqueueQueued,
  formatAdvisorNotes,
  formatCloseResult,
  formatFormAnswer,
  formatFormInput,
  formatList,
  formatOpenResult,
  formatPlanOpenResult,
  formatPostResult,
  formatProposeResult,
  formatReadThread,
  formatReplyMessage,
  formatWidgetLines,
  formHtml,
  FORM_INPUT_NOTE,
  hasForm,
  hasFormNote,
  hasQueueMarker,
  hungerScore,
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
  orderedOpenThreads,
  orderedThreads,
  parseDraftEvent,
  parseEvent,
  parseQueueMarker,
  proseOnly,
  queueCounts,
  rebuildBoard,
  rebuildDrafts,
  REVIEW_REQUEST,
  REVIEW_ROW,
  sanitizeFormData,
  sanitizeText,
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
    expect(state.costs.get("t1")).toBeCloseTo(0.45, 10);
    expect(state.costs.get("t2")).toBeCloseTo(1.75, 10);
    expect(state.costs.get("t3")).toBeUndefined();

    const rebuilt = rebuildBoard([
      entry({ v: 1, kind: "open", id: "t1", title: "One", text: "first", at: 10 }),
      entry({ v: 1, kind: "cost", id: "t1", runId: "pane-spacer", cost: 0.4, at: 20 }),
      entry({ v: 1, kind: "cost", id: "t1", runId: "pane-spacer", cost: 0.05, at: 21 }),
      entry({ v: 1, kind: "cost", id: "t9", runId: "ghost", cost: 0.1, at: 22 }),
    ]);
    expect(rebuilt.costs.get("t1")).toBeCloseTo(0.45, 10);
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
    // Kind groups are fixed: plan before topic before IRC, whatever the inner sort.
    expect(orderedThreads([irc, plan, topic], "created").map(thread => thread.id)).toEqual(["t2", "t1", "0-Explore"]);
    expect(orderedThreads([irc, plan, topic], "activity").map(thread => thread.id)).toEqual(["t2", "t1", "0-Explore"]);
    // Activity mode sorts each group newest first; an empty IRC thread's activity is its creation.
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
      "t3",
      "t1",
      "t2",
      "0-Explore",
    ]);
    // Same creation time falls back to the id.
    const tie = thread("t6", "topic", 100, 900);
    expect(orderedThreads([topicOld, tie], "created").map(item => item.id)).toEqual(["t1", "t6"]);
    // Activity mode would put the newer topic first inside its group.
    expect(orderedThreads([topicOld, topicNew], "activity").map(item => item.id)).toEqual(["t2", "t1"]);
  });

  test("session entries never yield an IRC thread", () => {
    const state = createBoard();
    open(state, "One", "first", 10);
    applyEvent(state, buildPostEvent("t1", "more", undefined, 20));
    // A hand-made IRC-shaped entry is rejected: ids are agent ids, not t<N>.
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
    expect(formatCloseResult("t1")).toBe("Closed ViBoard thread t1.");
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

describe("oversight thread", () => {
  function oversight(state: BoardState, at = 10): void {
    applyEvent(state, buildCreateEvent(state, "Oversight", at, undefined, true));
  }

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
        costs: [...replayed.costs.entries()].sort(),
      }),
    ).toBe(
      JSON.stringify({
        seq: live.seq,
        threads: [...live.threads.values()],
        costs: [...live.costs.entries()].sort(),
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
