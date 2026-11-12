import { describe, expect, test } from "bun:test";
import {
  DRAFT_TYPE,
  EVENT_TYPE,
  MAX_HTML,
  MAX_MESSAGE,
  MAX_TITLE,
  activeFormMessage,
  applyEvent,
  buildCloseEvent,
  buildCreateEvent,
  buildDraftEvent,
  buildOpenEvent,
  buildPostEvent,
  buildReplyEvent,
  createBoard,
  formatCloseResult,
  formatFormAnswer,
  formatFormInput,
  formatList,
  formatOpenResult,
  formatPostResult,
  formatReadThread,
  formatReplyMessage,
  formatWidgetLines,
  formHtml,
  hasForm,
  lastAuthor,
  lastMessage,
  latestFormMessage,
  messageText,
  normalizeHtml,
  normalizeMessage,
  normalizeTitle,
  openThreads,
  orderedOpenThreads,
  parseDraftEvent,
  parseEvent,
  rebuildBoard,
  rebuildDrafts,
  REVIEW_REQUEST,
  sanitizeFormData,
  sanitizeText,
  type BoardState,
} from "../src/state";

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
    expect(formatReadThread(thread)).toBe('Thread t1 "One" (open, 1 message):\n[1] director: Please pick: [form]');
    applyEvent(state, buildPostEvent("t1", html, undefined, 20));
    expect(messageText(lastMessage(thread))).toBe("");
    expect(formatReadThread(thread)).toContain("[2] director: [form]");
    expect(formatList(state)).toContain('last: director · "[form]"');
    expect(formatWidgetLines(state)).toContain(" t1 * [form] One");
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

  test("invalid embedded forms stay visible as text", () => {
    const state = createBoard();
    open(state, "One", "Before <form><input></form> after", 10);
    const message = state.threads.get("t1")!.messages[0]!;
    expect(formHtml(message)).toBeUndefined();
    expect(messageText(message)).toBe("Before <form><input></form> after");
  });

  test("form input helper and review request are exact enough", () => {
    const body = formatFormInput("use sqlite");
    expect(body).toContain("use sqlite");
    expect(body).toContain("update the form");
    expect(body).toContain("`viboard` `post`");
    expect(REVIEW_REQUEST).toContain("close it if you agree it can be closed");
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
  test("orderedOpenThreads sorts by last message time, then id", () => {
    const state = createBoard();
    open(state, "One", "first", 100);
    open(state, "Two", "second", 200);
    expect(orderedOpenThreads(state).map(thread => thread.id)).toEqual(["t2", "t1"]);
    applyEvent(state, buildPostEvent("t1", "newest", undefined, 300));
    expect(orderedOpenThreads(state).map(thread => thread.id)).toEqual(["t1", "t2"]);
  });

  test("created threads sort by their turn and list it as the operator's message", () => {
    const state = createBoard();
    applyEvent(state, buildCreateEvent(state, "Fresh", 50));
    open(state, "One", "first", 40);
    expect(orderedOpenThreads(state).map(thread => thread.id)).toEqual(["t1", "t2"]);
    const fresh = state.threads.get("t1")!;
    expect(lastAuthor(fresh)).toBe("operator");
    expect(formatList(state)).toBe(
      'Open viboard threads (2):\n- t1 "Fresh" · 1 message · last: operator · "Fresh"\n- t2 "One" · 1 message · last: director · "first"',
    );
    expect(formatReadThread(fresh)).toBe('Thread t1 "Fresh" (open, 1 message):\n[1] operator: Fresh');
    expect(formatWidgetLines(state)).toEqual(["viboard · 2 threads · /viboard to open", " t1   Fresh", " t2 * One"]);
    applyEvent(state, buildPostEvent("t2", "later", undefined, 60));
    expect(orderedOpenThreads(state).map(thread => thread.id)).toEqual(["t2", "t1"]);
  });

  test("widget with no threads is undefined", () => {
    expect(formatWidgetLines(createBoard())).toBeUndefined();
  });

  test("widget marks director-last threads and truncates", () => {
    const state = createBoard();
    for (let i = 1; i <= 6; i += 1) open(state, `Title ${i}`, "first", i * 10);
    applyEvent(state, buildReplyEvent("t6", "answer", 1000));
    const lines = formatWidgetLines(state)!;
    expect(lines).toEqual([
      "viboard · 6 threads · /viboard to open",
      " t6   Title 6",
      " t5 * Title 5",
      " t4 * Title 4",
      " t3 * Title 3",
      " +2 more · /viboard",
    ]);
  });

  test("widget handles one thread", () => {
    const state = createBoard();
    open(state, "Only", "first", 10);
    expect(formatWidgetLines(state)).toEqual(["viboard · 1 thread · /viboard to open", " t1 * Only"]);
  });

  test("formatList handles empty and non-empty boards", () => {
    expect(formatList(createBoard())).toBe("No open viboard threads.");
    const state = createBoard();
    open(state, "One", "line one\nline two", 10);
    applyEvent(state, buildReplyEvent("t1", "answer", 20));
    expect(formatList(state)).toBe('Open viboard threads (1):\n- t1 "One" · 2 messages · last: operator · "answer"');
    open(state, "Two", "x".repeat(200), 30);
    expect(formatList(state)).toContain("...");
  });

  test("formatReadThread shows status and form markers", () => {
    const state = createBoard();
    open(state, "One", "first", 10, "<form><input name=a></form>");
    applyEvent(state, buildReplyEvent("t1", "User answers:\n{}", 20, {}));
    const thread = state.threads.get("t1")!;
    expect(formatReadThread(thread)).toBe(
      'Thread t1 "One" (open, 2 messages):\n[1] director: first [form]\n[2] operator: User answers:\n{}',
    );
    applyEvent(state, buildCloseEvent("t1", 30));
    expect(formatReadThread(thread)).toContain('(closed, 2 messages)');
  });

  test("formatReplyMessage is exact", () => {
    const state = createBoard();
    open(state, "Migration storage", "first", 10);
    expect(formatReplyMessage(state.threads.get("t1")!, "Redis for prod.")).toBe(
      "[viboard thread t1] Migration storage\n\nRedis for prod.",
    );
  });

  test("formatFormAnswer is exact JSON", () => {
    expect(formatFormAnswer({ store: "redis", keep: true })).toBe(
      'User answers:\n{\n  "store": "redis",\n  "keep": true\n}',
    );
  });

  test("result strings are exact", () => {
    expect(formatOpenResult("t1", 1)).toBe(
      "Opened viboard thread t1 (1 thread open). Keep working; operator replies arrive as user messages. Do not poll; use post to continue this thread.",
    );
    expect(formatOpenResult("t2", 2)).toContain("(2 threads open)");
    expect(formatPostResult("t1")).toBe(
      "Posted to viboard thread t1. Keep working; operator replies arrive as user messages.",
    );
    expect(formatCloseResult("t1")).toBe("Closed viboard thread t1.");
    const size = { width: 68, height: 26 };
    const hint =
      " Conversation size: 68 character columns × 26 visible rows (terminal cells). Avoid tables wider than 68 columns; prefer lists.";
    expect(formatOpenResult("t1", 1, size)).toBe(
      `Opened viboard thread t1 (1 thread open). Keep working; operator replies arrive as user messages. Do not poll; use post to continue this thread.${hint}`,
    );
    expect(formatPostResult("t1", size)).toBe(
      `Posted to viboard thread t1. Keep working; operator replies arrive as user messages.${hint}`,
    );
  });
});

describe("normalization", () => {
  test("normalizeTitle collapses whitespace and strips escapes", () => {
    expect(normalizeTitle("  a \n b  ")).toEqual({ ok: true, text: "a b" });
    expect(normalizeTitle("\x1b[31mred\x1b[0m")).toEqual({ ok: true, text: "red" });
    expect(normalizeTitle("\x00x\x7f")).toEqual({ ok: true, text: "x" });
    expect(normalizeTitle("")).toEqual({ ok: false, error: "viboard: title is required (max 120 characters)." });
    const long = normalizeTitle("x".repeat(MAX_TITLE + 1));
    expect(long).toEqual({ ok: false, error: "viboard: title is too long (121 > 120 characters)." });
  });

  test("normalizeMessage preserves newlines and tabs, strips escapes", () => {
    expect(normalizeMessage("  a\n\nb\tc  ")).toEqual({ ok: true, text: "a\n\nb\tc" });
    expect(normalizeMessage("\x1b[31mred\x1b[0m")).toEqual({ ok: true, text: "red" });
    expect(normalizeMessage("\x00a\x01b\x7f")).toEqual({ ok: true, text: "ab" });
    expect(normalizeMessage("")).toEqual({ ok: false, error: "viboard: message is required (max 20000 characters)." });
    expect(normalizeMessage("x".repeat(MAX_MESSAGE + 1))).toEqual({
      ok: false,
      error: "viboard: message is too long (20001 > 20000 characters).",
    });
  });

  test("normalizeHtml checks length, form, and named control", () => {
    expect(normalizeHtml("")).toEqual({ ok: true, html: undefined });
    expect(normalizeHtml("<form><input name=a></form>")).toEqual({ ok: true, html: "<form><input name=a></form>" });
    expect(normalizeHtml("x".repeat(MAX_HTML + 1))).toEqual({
      ok: false,
      error: "viboard: form is too long (20001 > 20000 characters).",
    });
    expect(normalizeHtml("<div>x</div>")).toEqual({ ok: false, error: "viboard: form must contain one <form>." });
    expect(normalizeHtml("<form><input></form>")).toEqual({
      ok: false,
      error: "viboard: the form needs at least one control with a name.",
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
