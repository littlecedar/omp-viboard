import { describe, expect, test } from "bun:test";
import type { AgentSessionEvent } from "@oh-my-pi/pi-coding-agent/session/agent-session-events";
import { runIdSuffix } from "../src/card-name";
import { IrcThreads, MAX_IRC_CHARS, MAX_IRC_MESSAGES, type IrcSession } from "../src/irc";
import { allocateThreadId, buildOpenEvent, createBoard } from "../src/state";

function fakeSession(): { session: IrcSession; send: (event: unknown) => void; listeners: () => number } {
  const entries = new Set<(event: AgentSessionEvent) => void>();
  return {
    session: {
      subscribe: listener => {
        entries.add(listener);
        return () => entries.delete(listener);
      },
    },
    send: event => {
      for (const listener of [...entries]) listener(event as AgentSessionEvent);
    },
    listeners: () => entries.size,
  };
}

function assistant(text: string): unknown {
  return { type: "message_end", message: { role: "assistant", content: [{ type: "text", text }] } };
}

function main(text: string): unknown {
  return { type: "message_end", message: { role: "user", content: [{ type: "text", text }] } };
}

/** The worker's yield: session's `agent_end` settle frame tagged as a finished turn. */
function yielded(isYielded = true): unknown {
  return { type: "agent_end", yielded: isYielded };
}

/** One assistant stream delta as the session reports it. */
function update(assistantMessageEvent: Record<string, unknown>): unknown {
  return { type: "message_update", assistantMessageEvent };
}

describe("irc threads", () => {
  test("start opens one thread per run and ignores a second start", () => {
    const irc = new IrcThreads();
    expect(irc.start({ id: "0-Explore", agent: "Explore" }, null)).toBe(true);
    expect(irc.start({ id: "0-Explore", agent: "Explore" }, null)).toBe(false);
    const threads = irc.threads();
    expect(threads).toHaveLength(1);
    expect(threads[0]).toMatchObject({
      id: "0-Explore",
      title: "starting…",
      status: "open",
      kind: "irc",
      agentId: "0-Explore",
      agentName: "0-Explore",
      agentType: "Explore",
    });
    expect(threads[0]!.messages).toEqual([]);
  });

  test("a mirror takes the next board id and the next created thread skips it", () => {
    const board = createBoard();
    const irc = new IrcThreads({ nextId: () => allocateThreadId(board) });
    irc.start({ id: "0-Explore", agent: "Explore" }, null);
    expect(irc.threads()[0]!.id).toBe("t1");
    expect(irc.threads()[0]!.agentId).toBe("0-Explore");
    expect(buildOpenEvent(board, "After mirror", "body", undefined, 1).id).toBe("t2");
  });

  test("steering and streams resolve the allocated thread id back to the run", () => {
    const board = createBoard();
    const irc = new IrcThreads({ nextId: () => allocateThreadId(board) });
    irc.start({ id: "0-Explore", agent: "Explore" }, null);
    const id = irc.threads()[0]!.id;
    expect(irc.has(id)).toBe(true);
    expect(irc.runId(id)).toBe("0-Explore");
    expect(irc.stream(id)).toBeDefined();
    expect(irc.steer(id, "tighten the search")).toBe(true);
    expect(irc.threads()[0]!.messages.at(-1)!.text).toBe("tighten the search");
    irc.event("0-Explore", assistant("hello"));
    expect(irc.threads()[0]!.messages.at(-1)!.text).toBe("hello");
    expect(irc.finish("0-Explore")).toBe(true);
    expect(irc.has(id)).toBe(false);
  });

  test("a mirrored card change asks the board to repaint; a quiet event does not", () => {
    let changed = 0;
    const fake = fakeSession();
    const irc = new IrcThreads({
      changed: () => {
        changed += 1;
      },
    });
    expect(irc.start({ id: "0-Explore", agent: "Explore" }, fake.session)).toBe(true);
    // The assistant's finished message is where its usage lands, so the card's spend can move.
    fake.send(assistant("hello"));
    expect(changed).toBe(1);
    // Stream deltas repaint the mirror's own feed, never the board.
    fake.send(update({ type: "text_delta", delta: "x" }));
    expect(changed).toBe(1);
    fake.send(main("from the director"));
    expect(changed).toBe(2);
    // A yield appends no row, but it starts the card's expiry countdown, so it repaints once.
    fake.send(yielded());
    expect(changed).toBe(3);
    // A repeat yield changes nothing on the card.
    fake.send(yielded());
    expect(changed).toBe(3);
  });

  test("a model namer replaces the interim briefing line exactly once per run", async () => {
    let asked = 0;
    let changed = 0;
    let seenBriefing = "";
    const irc = new IrcThreads({
      name: async (thread, briefing) => {
        asked += 1;
        seenBriefing = briefing;
        expect(thread.title).toBe("Audit the auth flow");
        return "Auth audit";
      },
      changed: () => {
        changed += 1;
      },
    });
    irc.start({ id: "0-Explore", agent: "Explore" }, null);
    irc.event("0-Explore", main("Audit the auth flow"));
    expect(irc.threads()[0]!.title).toBe("Audit the auth flow");
    for (let turn = 0; turn < 4; turn += 1) await Promise.resolve();
    expect(irc.threads()[0]!.title).toBe("Auth audit");
    expect(changed).toBe(1);
    expect(seenBriefing).toBe("Audit the auth flow");
    irc.event("0-Explore", main("A second briefing"));
    for (let turn = 0; turn < 4; turn += 1) await Promise.resolve();
    expect(asked).toBe(1);
    expect(irc.threads()[0]!.title).toBe("Auth audit");
  });

  test("a failed namer leaves the interim title and never retries", async () => {
    let asked = 0;
    const irc = new IrcThreads({
      name: async () => {
        asked += 1;
        throw new Error("side turn failed");
      },
    });
    irc.start({ id: "0-Explore", agent: "Explore" }, null);
    irc.event("0-Explore", main("Audit the auth flow"));
    for (let turn = 0; turn < 4; turn += 1) await Promise.resolve();
    expect(irc.threads()[0]!.title).toBe("Audit the auth flow");
    irc.event("0-Explore", main("Second briefing"));
    for (let turn = 0; turn < 4; turn += 1) await Promise.resolve();
    expect(asked).toBe(1);
  });

  test("a later start keeps the thread and follows the new session", () => {
    const irc = new IrcThreads();
    const first = fakeSession();
    const second = fakeSession();
    irc.start({ id: "0-Explore", agent: "Explore" }, first.session);
    first.send(main("Audit the auth flow"));
    expect(irc.start({ id: "0-Explore", agent: "Explore" }, second.session)).toBe(true);
    expect(first.listeners()).toBe(0);
    expect(second.listeners()).toBe(1);
    expect(irc.threads()[0]!.messages).toHaveLength(1);
    second.send(assistant("Still here."));
    expect(irc.threads()[0]!.messages.at(-1)!.text).toBe("Still here.");
    // The same session again changes nothing.
    expect(irc.start({ id: "0-Explore", agent: "Explore" }, second.session)).toBe(false);
  });

  test("a start without a session then one with a session subscribes", () => {
    const irc = new IrcThreads();
    expect(irc.start({ id: "0-Explore", agent: "Explore" }, null)).toBe(true);
    const bus = fakeSession();
    expect(irc.start({ id: "0-Explore", agent: "Explore" }, bus.session)).toBe(true);
    expect(bus.listeners()).toBe(1);
    bus.send(assistant("hello"));
    expect(irc.threads()[0]!.messages.map(message => message.text)).toEqual(["hello"]);
  });

  test("finish forgets the session, so a restart subscribes again", () => {
    const irc = new IrcThreads();
    const bus = fakeSession();
    irc.start({ id: "0-Explore", agent: "Explore" }, bus.session);
    expect(irc.finish("0-Explore")).toBe(true);
    expect(bus.listeners()).toBe(0);
    expect(irc.start({ id: "0-Explore", agent: "Explore" }, bus.session)).toBe(true);
    expect(bus.listeners()).toBe(1);
  });

  test("steer appends an Operator row, trims the caps, and refuses an unknown run", () => {
    const irc = new IrcThreads();
    irc.start({ id: "0-Explore", agent: "Explore" }, null);
    expect(irc.has("0-Explore")).toBe(true);
    expect(irc.steer("0-Explore", "tighten the search")).toBe(true);
    const rows = irc.threads()[0]!.messages;
    expect(rows.at(-1)).toMatchObject({ author: "operator", text: "tighten the search", label: "Operator" });
    // An unknown run cannot be steered.
    expect(irc.has("nope")).toBe(false);
    expect(irc.steer("nope", "hello")).toBe(false);
    // The existing caps still apply to steer rows.
    for (let index = 0; index < MAX_IRC_MESSAGES + 5; index += 1) irc.steer("0-Explore", `note ${index}`);
    expect(irc.threads()[0]!.messages).toHaveLength(MAX_IRC_MESSAGES);
  });

  test("finish drops the thread and unknown ids are inert", () => {
    const irc = new IrcThreads();
    irc.start({ id: "0-Explore", agent: "Explore" }, null);
    expect(irc.threads()[0]!.title).toBe("starting…");
    expect(irc.finish("nope")).toBe(false);
    expect(irc.event("nope", assistant("hello"))).toBe(false);
    expect(irc.finish("0-Explore")).toBe(true);
    expect(irc.finish("0-Explore")).toBe(false);
    expect(irc.threads()).toEqual([]);
  });

  test("mirrors both directions with labels, and a Director message retitles the thread", () => {
    const irc = new IrcThreads();
    const bus = fakeSession();
    irc.start({ id: "0-Explore", agent: "Explore" }, bus.session);
    bus.send(main("Audit the auth flow\nfor leaked tokens"));
    bus.send(assistant("Read src/auth.ts first."));
    const thread = irc.threads()[0]!;
    expect(thread.title).toBe("Audit the auth flow for leaked tokens");
    expect(thread.messages.map(message => [message.label, message.text])).toEqual([
      ["Director", "Audit the auth flow\nfor leaked tokens"],
      ["0-Explore", "Read src/auth.ts first."],
    ]);
    // Every mirrored row is an operator message, so no form can ever activate on it.
    expect(thread.messages.every(message => message.author === "operator")).toBe(true);
  });

  test("a custom-role message counts as Director and later Director messages keep the title", () => {
    const irc = new IrcThreads();
    irc.start({ id: "0-Explore", agent: "Explore" }, null);
    irc.event("0-Explore", { type: "message_end", message: { role: "custom", content: "go" } });
    irc.event("0-Explore", main("second briefing"));
    const thread = irc.threads()[0]!;
    expect(thread.title).toBe("go");
    expect(thread.messages.map(message => message.label)).toEqual(["Director", "Director"]);
  });

  test("a hidden custom message appends nothing and never retitles the card", () => {
    const irc = new IrcThreads();
    irc.start({ id: "0-Explore", agent: "Explore" }, null);
    irc.event("0-Explore", { type: "message_end", message: { role: "custom", display: false, content: "secret" } });
    const thread = irc.threads()[0]!;
    expect(thread.messages).toHaveLength(0);
    expect(thread.title).toBe("starting…");
    // Absent or true still mirrors as Director.
    irc.event("0-Explore", { type: "message_end", message: { role: "custom", display: true, content: "visible" } });
    expect(thread.messages.map(message => [message.label, message.text])).toEqual([["Director", "visible"]]);
  });

  test("an advisor custom message appends an Advisor row, never a Director row or the raw XML", () => {
    const irc = new IrcThreads();
    irc.start({ id: "0-Explore", agent: "Explore" }, null);
    irc.event("0-Explore", {
      type: "message_end",
      message: {
        role: "custom",
        customType: "advisor",
        display: true,
        details: { notes: [{ note: "Guard the retry path", severity: "concern" }] },
        content: "<advisory severity='concern'>Guard the retry path</advisory>",
      },
    });
    const thread = irc.threads()[0]!;
    expect(thread.title).toBe("starting…");
    expect(thread.messages).toHaveLength(1);
    expect(thread.messages[0]).toMatchObject({ author: "advisor", label: "Advisor" });
    expect(thread.messages[0]!.text).toBe("**Concern** · Guard the retry path");
    expect(thread.messages[0]!.text).not.toContain("<advisory");
    // The note never claimed the card title, so the later real Director message still retitles it.
    irc.event("0-Explore", main("Audit the auth flow"));
    expect(thread.title).toBe("Audit the auth flow");
    expect(thread.messages.map(message => message.label)).toEqual(["Advisor", "Director"]);
  });

  test("a hidden or empty advisor message appends nothing", () => {
    const irc = new IrcThreads();
    irc.start({ id: "0-Explore", agent: "Explore" }, null);
    const advisor = (display: boolean, notes: unknown[]): unknown => ({
      type: "message_end",
      message: { role: "custom", customType: "advisor", display, details: { notes }, content: "x" },
    });
    irc.event("0-Explore", advisor(false, [{ note: "secret" }]));
    irc.event("0-Explore", advisor(true, [{ note: "  " }]));
    const thread = irc.threads()[0]!;
    expect(thread.messages).toHaveLength(0);
    expect(thread.title).toBe("starting…");
  });

  test("a host-generated run id leaves the card name to the agent label", () => {
    const irc = new IrcThreads();
    irc.start({ id: "EasyPuma", name: "EasyPuma", agent: "task", generated: true }, null);
    expect(irc.threads()[0]!).toMatchObject({ agentName: "task", agentType: "task" });
  });

  test("setSessionName names an open card explicitly and falls back to the agent label", () => {
    const irc = new IrcThreads();
    irc.start({ id: "EasyPuma", name: "EasyPuma", agent: "task" }, null);
    expect(irc.threads()[0]!.agentName).toBe("EasyPuma");
    expect(irc.setSessionName("EasyPuma", undefined)).toBe(true);
    expect(irc.threads()[0]!.agentName).toBe("task");
    expect(irc.setSessionName("EasyPuma", "   ")).toBe(false);
    expect(irc.setSessionName("EasyPuma", "named-worker")).toBe(true);
    expect(irc.threads()[0]!.agentName).toBe("named-worker");
    expect(irc.setSessionName("EasyPuma", "named-worker")).toBe(false);
    expect(irc.setSessionName("missing", "x")).toBe(false);
    // With no agent label to fall back to, the fallback deletes the name rather than drawing empty.
    const bare = new IrcThreads();
    bare.start({ id: "0-Explore", agent: "task" }, null);
    bare.threads()[0]!.agentType = undefined;
    expect(bare.setSessionName("0-Explore", "")).toBe(true);
    expect(bare.threads()[0]!.agentName).toBeUndefined();
  });

  test("a card leads with the session name and keeps the agent label beside it", () => {
    const irc = new IrcThreads();
    const bus = fakeSession();
    irc.start({ id: "card-activity-rows", agent: "task" }, bus.session);
    expect(irc.threads()[0]!).toMatchObject({
      title: "starting…",
      agentName: "card-activity-rows",
      agentType: "task",
    });
    bus.send(main("Auditing parser"));
    expect(irc.threads()[0]!.title).toBe("Auditing parser");
    // The session name is the run id, so the card and its worker rows never show `task`.
    bus.send(assistant("Reading rows."));
    expect(irc.threads()[0]!.messages.at(-1)?.label).toBe("card-activity-rows");
    // The 120-character cap trims the subject, never the name.
    const long = new IrcThreads();
    const name = "a".repeat(40);
    long.start({ id: name, agent: "sonic" }, null);
    long.event(name, main("y".repeat(300)));
    const title = long.threads()[0]!.title;
    expect(title).toBe("y".repeat(120));
    expect(long.threads()[0]!.agentName).toBe(name);
    expect(long.threads()[0]!.agentType).toBe("sonic");
  });

  test("a named run keeps its session name and titles only the thread name", () => {
    const irc = new IrcThreads();
    const bus = fakeSession();
    irc.start({ id: "pane-spacer", name: "pane-spacer", agent: "task" }, bus.session);
    expect(irc.threads()[0]!).toMatchObject({
      title: "starting…",
      agentName: "pane-spacer",
      agentType: "task",
    });
    bus.send(main("Fix pane gap"));
    expect(irc.threads()[0]!.title).toBe("Fix pane gap");
    // A later turn's start keeps the session name and the interim title.
    bus.send(main("Second briefing"));
    expect(irc.threads()[0]!.title).toBe("Fix pane gap");
    // Assistant rows carry the session name, not the `task` agent label.
    bus.send(assistant("Patching gap."));
    expect(irc.threads()[0]!.messages.at(-1)?.label).toBe("pane-spacer");
  });

  test("a later turn's start refreshes both names so an old card heals", () => {
    const irc = new IrcThreads();
    irc.start({ id: "card-activity-rows", agent: "task" }, null);
    const card = irc.threads()[0]!;
    // A card opened by the old display-name wiring shows the agent label as its name.
    card.agentName = "task";
    card.agentType = undefined;
    expect(irc.start({ id: "card-activity-rows", name: "card-activity-rows", agent: "task" }, null)).toBe(false);
    expect(card).toMatchObject({ agentName: "card-activity-rows", agentType: "task" });
  });

  test("an unnamed run takes the run id and keeps the agent label separate", () => {
    const irc = new IrcThreads();
    irc.start({ id: "0-Explore", agent: "Explore" }, null);
    expect(irc.threads()[0]!).toMatchObject({ title: "starting…", agentName: "0-Explore", agentType: "Explore" });
    const typed = new IrcThreads();
    typed.start({ id: "0-task", name: "task", agent: "task" }, null);
    // Session name equal to the label is kept once and deduped by the title builder.
    expect(typed.threads()[0]!.agentName).toBe("task");
    expect(typed.threads()[0]!.agentType).toBe("task");
  });

  test("a blank session name degrades to the agent label and never emits `undefined`", () => {
    const bare = new IrcThreads();
    bare.start({ id: "  ", name: "  ", agent: "task" }, null);
    expect(bare.threads()[0]!.title).toBe("starting…");
    expect(bare.threads()[0]!.agentName).toBe("task");
    expect(bare.threads()[0]!.agentType).toBe("task");
  });

  test("two runs of the same agent type stay distinct by worker name", () => {
    const irc = new IrcThreads();
    irc.start({ id: "pane-spacer", name: "pane-spacer", agent: "task" }, null);
    irc.start({ id: "menu-fixer", name: "menu-fixer", agent: "task" }, null);
    expect(irc.threads().map(thread => [thread.title, thread.agentName]).sort()).toEqual([
      ["starting…", "menu-fixer"],
      ["starting…", "pane-spacer"],
    ]);
  });

  test("the 120 cap applies to the thread name", () => {
    const irc = new IrcThreads();
    irc.start({ id: "pane-spacer", name: "pane-spacer", agent: "task" }, null);
    irc.event("pane-spacer", main("y".repeat(300)));
    expect(irc.threads()[0]!.title).toBe("y".repeat(120));
  });

  test("a mirror's live rate spans the message's request, not its delivery window", () => {
    const irc = new IrcThreads();
    irc.start({ id: "0-Explore", agent: "Explore" }, null);
    const startedAt = Date.now() - 8_000;
    // The worker's whole answer bursts in at the end of an eight-second request.
    irc.event("0-Explore", { type: "agent_start" });
    irc.event("0-Explore", { type: "message_start", message: { role: "assistant", timestamp: startedAt } });
    irc.event("0-Explore", update({ type: "text_delta", delta: "short answer" }));
    irc.event("0-Explore", {
      type: "message_end",
      message: { role: "assistant", timestamp: startedAt, duration: 8_000, usage: { output: 2_400 } },
    });
    const rate = irc.stream("0-Explore")!.rate!;
    expect(rate).toBeGreaterThan(150);
    expect(rate).toBeLessThan(450);
  });

  test("a tool call lands in run's stream and adds no conversation row", () => {
    const irc = new IrcThreads();
    irc.start({ id: "0-Explore", agent: "Explore" }, null);
    irc.event("0-Explore", { type: "tool_execution_start", toolName: "read", args: { path: "src/state.ts" } });
    irc.event("0-Explore", { type: "tool_execution_start", toolName: "grep", args: { pattern: "  spaced\npattern " } });
    expect(irc.threads()[0]!.messages).toEqual([]);
    expect(irc.stream("0-Explore")!.blocks.map(block => [block.kind, block.text])).toEqual([
      ["tool", "read src/state.ts"],
      ["tool", "grep spaced pattern"],
    ]);
  });

  test("ignores events it does not mirror", () => {
    const irc = new IrcThreads();
    irc.start({ id: "0-Explore", agent: "Explore" }, null);
    for (const event of [
      { type: "message_update" },
      { type: "agent_start" },
      { type: "message_end", message: { role: "assistant", content: [{ type: "tool_use", id: "x" }] } },
      { type: "tool_execution_start" },
      "junk",
      null,
    ]) {
      expect(irc.event("0-Explore", event)).toBe(false);
    }
    expect(irc.threads()[0]!.messages).toEqual([]);
  });

  test("caps keep the newest rows and the newest characters", () => {
    const irc = new IrcThreads();
    irc.start({ id: "0-Explore", agent: "Explore" }, null);
    for (let index = 0; index < MAX_IRC_MESSAGES + 20; index += 1) irc.event("0-Explore", assistant(`row ${index}`));
    const rows = irc.threads()[0]!.messages;
    expect(rows).toHaveLength(MAX_IRC_MESSAGES);
    expect(rows.at(-1)!.text).toBe(`row ${MAX_IRC_MESSAGES + 19}`);
    const big = new IrcThreads();
    big.start({ id: "0-Explore", agent: "Explore" }, null);
    for (let index = 0; index < 10; index += 1) big.event("0-Explore", assistant(String(index).repeat(9_000)));
    const kept = big.threads()[0]!.messages;
    expect(kept.reduce((total, message) => total + message.text.length, 0)).toBeLessThanOrEqual(MAX_IRC_CHARS);
    expect(kept.at(-1)!.text.startsWith("999")).toBe(true);
  });

  test("clear unsubscribes and forgets every thread", () => {
    const irc = new IrcThreads();
    const bus = fakeSession();
    irc.start({ id: "0-Explore", agent: "Explore" }, bus.session);
    expect(bus.listeners()).toBe(1);
    irc.clear();
    expect(bus.listeners()).toBe(0);
    expect(irc.threads()).toEqual([]);
    expect(bus.send(assistant("late"))).toBeUndefined();
  });

  test("finish stops mirroring the run's session", () => {
    const irc = new IrcThreads();
    const bus = fakeSession();
    irc.start({ id: "0-Explore", agent: "Explore" }, bus.session);
    irc.finish("0-Explore");
    expect(bus.listeners()).toBe(0);
  });

  test("threads sort by last activity, an empty thread by its creation", () => {
    const irc = new IrcThreads();
    irc.start({ id: "0-Old", agent: "Old" }, null);
    irc.event("0-Old", assistant("old"));
    irc.start({ id: "1-New", agent: "New" }, null);
    irc.event("1-New", assistant("new"));
    // Same-millisecond events tie on id, so pin the activity stamps instead.
    const older = irc.threads().find(thread => thread.id === "0-Old")!;
    older.messages[0]!.at = 1_000;
    const newer = irc.threads().find(thread => thread.id === "1-New")!;
    newer.messages[0]!.at = 2_000;
    expect(irc.threads().map(thread => thread.id)).toEqual(["1-New", "0-Old"]);
  });

  test("a yielded mirror expires only once the idle window passes", () => {
    const irc = new IrcThreads();
    const bus = fakeSession();
    irc.start({ id: "0-Explore", agent: "Explore" }, bus.session);
    bus.send(assistant("Reading src/auth.ts."));
    bus.send(yielded());
    const parkedAt = Date.now();
    expect(irc.prune(parkedAt + 299_000, 300_000)).toBe(false);
    expect(irc.has("0-Explore")).toBe(true);
    expect(irc.prune(parkedAt + 300_000, 300_000)).toBe(true);
    expect(irc.has("0-Explore")).toBe(false);
  });

  test("parkedAt exposes the yield clock and clears on unpark", () => {
    const irc = new IrcThreads();
    const bus = fakeSession();
    irc.start({ id: "0-Explore", agent: "Explore" }, bus.session);
    expect(irc.parkedAt("0-Explore")).toBeUndefined();
    const before = Date.now();
    bus.send(yielded());
    const after = Date.now();
    const at = irc.parkedAt("0-Explore")!;
    expect(at).toBeGreaterThanOrEqual(before);
    expect(at).toBeLessThanOrEqual(after);
    // The board id resolves to the same clock as the run id.
    expect(irc.parkedAt(irc.threads()[0]!.id)).toBe(at);
    bus.send(assistant("Woke on the director's steer."));
    expect(irc.parkedAt("0-Explore")).toBeUndefined();
    bus.send(yielded());
    expect(irc.parkedAt("0-Explore")).toBeDefined();
    bus.send(yielded(false));
    expect(irc.parkedAt("0-Explore")).toBeUndefined();
    expect(irc.parkedAt("missing")).toBeUndefined();
  });

  test("a silent turn that has not yielded never expires", () => {
    const irc = new IrcThreads();
    const bus = fakeSession();
    irc.start({ id: "0-Explore", agent: "Explore" }, bus.session);
    bus.send(main("Audit the auth flow"));
    // Long silent step: no yield, so the card stays however far the clock moves.
    expect(irc.prune(Date.now() + 10_000_000, 300_000)).toBe(false);
    expect(irc.has("0-Explore")).toBe(true);
    // Nor does a continuation frame park it: the agent is still doing its own work.
    bus.send(yielded(false));
    expect(irc.prune(Date.now() + 10_000_000, 300_000)).toBe(false);
    expect(irc.has("0-Explore")).toBe(true);
  });

  test("any later event unparks a yielded mirror until it yields again", () => {
    const irc = new IrcThreads();
    const bus = fakeSession();
    irc.start({ id: "0-Explore", agent: "Explore" }, bus.session);
    bus.send(yielded());
    bus.send(assistant("Woke on the director's steer."));
    expect(irc.prune(Date.now() + 10_000_000, 300_000)).toBe(false);
    expect(irc.has("0-Explore")).toBe(true);
    // A fresh yield restarts the countdown from there.
    bus.send(yielded());
    expect(irc.prune(Date.now() + 300_000, 300_000)).toBe(true);
    expect(irc.has("0-Explore")).toBe(false);
  });

  test("prune never removes a mirror when idleMs is zero or negative", () => {
    const irc = new IrcThreads();
    const bus = fakeSession();
    irc.start({ id: "0-Explore", agent: "Explore" }, bus.session);
    bus.send(yielded());
    expect(irc.prune(Date.now() + 10_000_000, 0)).toBe(false);
    expect(irc.prune(Date.now() + 10_000_000, -1)).toBe(false);
    expect(irc.has("0-Explore")).toBe(true);
  });

  test("prune unsubscribes and forgets the run, so a restart opens a fresh thread", () => {
    const irc = new IrcThreads();
    const bus = fakeSession();
    irc.start({ id: "0-Explore", agent: "Explore" }, bus.session);
    bus.send(main("Audit the auth flow"));
    bus.send(assistant("Reading src/auth.ts."));
    bus.send(yielded());
    expect(irc.prune(Date.now() + 300_000, 300_000)).toBe(true);
    expect(bus.listeners()).toBe(0);
    bus.send(assistant("late"));
    expect(irc.threads()).toEqual([]);
    const next = fakeSession();
    expect(irc.start({ id: "0-Explore", agent: "Explore" }, next.session)).toBe(true);
    expect(next.listeners()).toBe(1);
    const thread = irc.threads()[0]!;
    expect(thread.title).toBe("starting…");
    expect(thread.messages).toEqual([]);
    next.send(main("second run"));
    expect(irc.threads()[0]!.title).toBe("second run");
  });

  test("pruning one parked mirror leaves the others alone", () => {
    const irc = new IrcThreads();
    const bus = fakeSession();
    irc.start({ id: "0-Old", agent: "Old" }, bus.session);
    bus.send(yielded());
    irc.start({ id: "1-Working", agent: "Working" }, null);
    expect(irc.prune(Date.now() + 300_000, 300_000)).toBe(true);
    expect(irc.threads().map(thread => thread.id)).toEqual(["1-Working"]);
    expect(irc.has("0-Old")).toBe(false);
    expect(irc.has("1-Working")).toBe(true);
  });

  test("prune keeps a run the predicate calls live until it stops keeping it", () => {
    const irc = new IrcThreads();
    const bus = fakeSession();
    irc.start({ id: "0-Explore", agent: "Explore" }, bus.session);
    bus.send(yielded());
    const now = Date.now() + 300_000;
    expect(irc.prune(now, 300_000, id => id === "0-Explore")).toBe(false);
    expect(irc.has("0-Explore")).toBe(true);
    expect(irc.prune(now, 300_000, () => false)).toBe(true);
    expect(irc.has("0-Explore")).toBe(false);
  });

  test("each run's stream keeps its own blocks", () => {
    const irc = new IrcThreads();
    irc.start({ id: "0-A", agent: "A" }, null);
    irc.start({ id: "1-B", agent: "B" }, null);
    irc.event("0-A", update({ type: "text_delta", delta: "alpha" }));
    irc.event("1-B", update({ type: "text_delta", delta: "beta" }));
    expect(irc.stream("0-A")!.blocks.map(block => [block.kind, block.text])).toEqual([["text", "alpha"]]);
    expect(irc.stream("1-B")!.blocks.map(block => [block.kind, block.text])).toEqual([["text", "beta"]]);
    expect(irc.stream("nope")).toBeUndefined();
  });

  test("thinking, text, and tool calls each land as their own stream kind", () => {
    const irc = new IrcThreads();
    irc.start({ id: "0-Explore", agent: "Explore" }, null);
    irc.event("0-Explore", { type: "agent_start" });
    irc.event("0-Explore", { type: "message_start", message: { role: "assistant" } });
    irc.event("0-Explore", update({ type: "thinking_start" }));
    irc.event("0-Explore", update({ type: "thinking_delta", delta: "weighing" }));
    irc.event("0-Explore", update({ type: "thinking_end", content: "weighing" }));
    irc.event("0-Explore", update({ type: "text_start" }));
    irc.event("0-Explore", update({ type: "text_delta", delta: "reading" }));
    irc.event("0-Explore", update({ type: "text_end", content: "reading" }));
    irc.event("0-Explore", {
      type: "tool_execution_start",
      toolName: "read",
      toolCallId: "c1",
      args: { path: "src/state.ts" },
    });
    const snapshot = irc.stream("0-Explore")!;
    expect(snapshot.active).toBe(true);
    expect(snapshot.blocks.map(block => [block.kind, block.text])).toEqual([
      ["thinking", "weighing"],
      ["text", "reading"],
      ["tool", "read src/state.ts"],
    ]);
  });

  test("a mirror's stream is gone after finish, prune, and clear", () => {
    const irc = new IrcThreads();
    const bus = fakeSession();
    irc.start({ id: "0-Explore", agent: "Explore" }, bus.session);
    bus.send(update({ type: "text_delta", delta: "hello" }));
    expect(irc.stream("0-Explore")!.blocks).toHaveLength(1);
    irc.finish("0-Explore");
    expect(irc.stream("0-Explore")).toBeUndefined();
    const parked = new IrcThreads();
    const parkedBus = fakeSession();
    parked.start({ id: "0-Parked", agent: "Parked" }, parkedBus.session);
    parkedBus.send(update({ type: "text_delta", delta: "quiet" }));
    parkedBus.send(yielded());
    expect(parked.prune(Date.now() + 300_000, 300_000)).toBe(true);
    expect(parked.stream("0-Parked")).toBeUndefined();
    const cleared = new IrcThreads();
    cleared.start({ id: "0-Clear", agent: "Clear" }, null);
    cleared.event("0-Clear", update({ type: "text_delta", delta: "hi" }));
    cleared.clear();
    expect(cleared.stream("0-Clear")).toBeUndefined();
  });

  test("a later turn keeps feeding the same buffer, and a restart after expiry starts clean", () => {
    const irc = new IrcThreads();
    const first = fakeSession();
    const second = fakeSession();
    irc.start({ id: "0-Explore", agent: "Explore" }, first.session);
    first.send(update({ type: "text_delta", delta: "one" }));
    expect(irc.start({ id: "0-Explore", agent: "Explore" }, second.session)).toBe(true);
    second.send(update({ type: "text_delta", delta: " two" }));
    expect(irc.stream("0-Explore")!.blocks.map(block => block.text)).toEqual(["one two"]);
    // The next turn begins the buffer again, exactly as the director feed does.
    second.send({ type: "agent_start" });
    expect(irc.stream("0-Explore")!.blocks).toEqual([]);
    second.send(yielded());
    expect(irc.prune(Date.now() + 300_000, 300_000)).toBe(true);
    expect(irc.stream("0-Explore")).toBeUndefined();
    const third = fakeSession();
    irc.start({ id: "0-Explore", agent: "Explore" }, third.session);
    expect(irc.stream("0-Explore")!.blocks).toEqual([]);
    third.send(update({ type: "text_delta", delta: "fresh" }));
    expect(irc.stream("0-Explore")!.blocks.map(block => block.text)).toEqual(["fresh"]);
  });

  test("a worker tool call gains the result tail in its stream, one line within the row cap", () => {
    const irc = new IrcThreads();
    irc.start({ id: "0-Explore", agent: "Explore" }, null);
    irc.event("0-Explore", {
      type: "tool_execution_start",
      toolName: "read",
      toolCallId: "c1",
      args: { path: "src/state.ts" },
    });
    irc.event("0-Explore", {
      type: "tool_execution_end",
      toolName: "read",
      toolCallId: "c1",
      result: { content: [{ type: "text", text: "one\ntwo\nthree" }] },
    });
    const blocks = irc.stream("0-Explore")!.blocks;
    expect(blocks.map(block => [block.kind, block.text])).toEqual([["tool", "read src/state.ts · 3 lines"]]);
    // Tool calls never become conversation rows; the tail lands in the run's stream.
    expect(irc.threads()[0]!.messages).toEqual([]);
  });

  test("a failed worker tool call gains the error tail", () => {
    const irc = new IrcThreads();
    irc.start({ id: "0-Explore", agent: "Explore" }, null);
    irc.event("0-Explore", {
      type: "tool_execution_start",
      toolName: "bash",
      toolCallId: "c2",
      args: { command: "bun test" },
    });
    irc.event("0-Explore", {
      type: "tool_execution_end",
      toolName: "bash",
      toolCallId: "c2",
      isError: true,
      result: { content: [{ type: "text", text: "exit 1\nboom" }] },
    });
    expect(irc.stream("0-Explore")!.blocks.map(block => block.text)).toEqual([
      "bash bun test · ✗ exit 1",
    ]);
  });

  test("a successful yield appends the worker's answer as a conversation row", () => {
    const irc = new IrcThreads();
    irc.start({ id: "0-Explore", agent: "Explore" }, null);
    irc.event("0-Explore", {
      type: "tool_execution_start",
      toolName: "yield",
      toolCallId: "y1",
      args: { data: "Found the leaked token in src/auth.ts." },
    });
    irc.event("0-Explore", {
      type: "tool_execution_end",
      toolName: "yield",
      toolCallId: "y1",
      result: {
        content: [{ type: "text", text: "Result submitted." }],
        details: { data: "Found the leaked token in src/auth.ts.", status: "success" },
      },
    });
    expect(irc.threads()[0]!.messages).toEqual([
      {
        author: "operator",
        text: "Found the leaked token in src/auth.ts.",
        at: expect.any(Number),
        label: "0-Explore",
      },
    ]);
  });

  test("a structured yield appends one conversation row as a fenced json block", () => {
    const irc = new IrcThreads();
    irc.start({ id: "0-Explore", agent: "Explore" }, null);
    const payload = { findings: ["src/auth.ts"], count: 2 };
    irc.event("0-Explore", {
      type: "tool_execution_start",
      toolName: "yield",
      toolCallId: "y1",
      args: payload,
    });
    irc.event("0-Explore", {
      type: "tool_execution_end",
      toolName: "yield",
      toolCallId: "y1",
      result: {
        content: [{ type: "text", text: "Result submitted." }],
        details: { data: payload, status: "success" },
      },
    });
    const rows = irc.threads()[0]!.messages;
    expect(rows).toHaveLength(1);
    const lines = rows[0]!.text.split("\n");
    expect(lines[0]).toBe("```json");
    expect(lines.at(-1)).toBe("```");
    const body = lines.slice(1, -1).join("\n");
    expect(body).toBe(JSON.stringify(payload, null, 2));
    expect(body).toContain("\n");
    expect(JSON.parse(body)).toEqual(payload);
  });

  test("a yield repeating the assistant's last message appends only one row", () => {
    const irc = new IrcThreads();
    irc.start({ id: "0-Explore", agent: "Explore" }, null);
    irc.event("0-Explore", assistant("Done."));
    irc.event("0-Explore", {
      type: "tool_execution_start",
      toolName: "yield",
      toolCallId: "y1",
      args: { data: "Done." },
    });
    irc.event("0-Explore", {
      type: "tool_execution_end",
      toolName: "yield",
      toolCallId: "y1",
      result: { content: [{ type: "text", text: "Result submitted." }], details: { data: "Done.", status: "success" } },
    });
    expect(irc.threads()[0]!.messages.map(message => message.text)).toEqual(["Done."]);
  });

  test("a failed or empty yield appends nothing while its tool row stays in the stream", () => {
    const irc = new IrcThreads();
    irc.start({ id: "0-Explore", agent: "Explore" }, null);
    irc.event("0-Explore", {
      type: "tool_execution_start",
      toolName: "yield",
      toolCallId: "y1",
      args: { data: "not the right shape" },
    });
    irc.event("0-Explore", {
      type: "tool_execution_end",
      toolName: "yield",
      toolCallId: "y1",
      isError: true,
      result: { content: [{ type: "text", text: "Output does not match schema: bad" }], details: {} },
    });
    irc.event("0-Explore", { type: "tool_execution_start", toolName: "yield", toolCallId: "y2", args: {} });
    irc.event("0-Explore", {
      type: "tool_execution_end",
      toolName: "yield",
      toolCallId: "y2",
      result: { content: [{ type: "text", text: "Result submitted." }], details: { status: "success" } },
    });
    expect(irc.threads()[0]!.messages).toEqual([]);
    expect(irc.stream("0-Explore")!.blocks.map(block => [block.kind, block.text.startsWith("yield")])).toEqual([
      ["tool", true],
      ["tool", true],
    ]);
  });

  test("a tool result for a call the mirror never saw is inert", () => {
    const irc = new IrcThreads();
    irc.start({ id: "0-Explore", agent: "Explore" }, null);
    expect(
      irc.event("0-Explore", {
        type: "tool_execution_end",
        toolName: "read",
        toolCallId: "unknown",
        result: { content: [{ type: "text", text: "one" }] },
      }),
    ).toBe(false);
    expect(irc.stream("0-Explore")!.blocks).toEqual([]);
    expect(irc.threads()[0]!.messages).toEqual([]);
  });

  test("a generated run opens with its automatic name and later turns keep it", () => {
    const irc = new IrcThreads();
    expect(
      irc.start(
        { id: "EasyPuma", agent: "task", generated: true, auto: { name: "Audit auth flow", origin: "derived" } },
        null,
      ),
    ).toBe(true);
    expect(irc.threads()[0]!.agentName).toBe("Audit auth flow");
    // A later turn's started without an automatic name keeps the derived name.
    expect(irc.start({ id: "EasyPuma", agent: "task", generated: true }, null)).toBe(false);
    expect(irc.threads()[0]!.agentName).toBe("Audit auth flow");
    // A model name upgrades a derived one and survives the next start too.
    expect(irc.setAutoName("EasyPuma", "Auth audit", "model")).toBe(true);
    expect(irc.threads()[0]!.agentName).toBe("Auth audit");
    expect(irc.start({ id: "EasyPuma", agent: "task", generated: true }, null)).toBe(false);
    expect(irc.threads()[0]!.agentName).toBe("Auth audit");
  });

  test("automatic names claim a collision suffix while director names stay as given", () => {
    const irc = new IrcThreads();
    irc.start(
      { id: "run-1", agent: "task", generated: true, auto: { name: "Audit auth flow", origin: "derived" } },
      null,
    );
    irc.start(
      { id: "run-2", agent: "task", generated: true, auto: { name: "Audit auth flow", origin: "derived" } },
      null,
    );
    const byId = (id: string) => irc.threads().find(thread => thread.agentId === id)!;
    expect(byId("run-1").agentName).toBe("Audit auth flow");
    expect(byId("run-2").agentName).toBe(`Audit auth flow-${runIdSuffix("run-2")}`);
    // A third run whose hash name is already taken falls through to -2.
    irc.start({ id: "blocker", agent: "task", name: `Audit auth flow-${runIdSuffix("run-3")}` }, null);
    irc.start(
      { id: "run-3", agent: "task", generated: true, auto: { name: "Audit auth flow", origin: "derived" } },
      null,
    );
    expect(byId("run-3").agentName).toBe("Audit auth flow-2");
    // Director-supplied names are never suffixed, even when they collide.
    irc.start({ id: "named-1", agent: "task", name: "Same name" }, null);
    irc.start({ id: "named-2", agent: "task", name: "Same name" }, null);
    expect(byId("named-1").agentName).toBe("Same name");
    expect(byId("named-2").agentName).toBe("Same name");
  });

  test("a director name outranks and is never replaced by automatic names", () => {
    const irc = new IrcThreads();
    irc.start(
      {
        id: "pane-spacer",
        name: "pane-spacer",
        agent: "task",
        auto: { name: "Audit auth flow", origin: "model" },
      },
      null,
    );
    expect(irc.threads()[0]!.agentName).toBe("pane-spacer");
    expect(irc.setAutoName("pane-spacer", "Auth audit", "model")).toBe(false);
    expect(irc.setAutoName("pane-spacer", "Audit auth flow", "derived")).toBe(false);
    expect(irc.threads()[0]!.agentName).toBe("pane-spacer");
    // A later start with a generated name keeps the director name.
    irc.start({ id: "pane-spacer", agent: "task", generated: true, auto: { name: "Other", origin: "model" } }, null);
    expect(irc.threads()[0]!.agentName).toBe("pane-spacer");
  });

  test("derived applies over label and derived only; model applies over label and derived only", () => {
    const irc = new IrcThreads();
    irc.start({ id: "0-Explore", agent: "Explore", generated: true }, null);
    expect(irc.threads()[0]!.agentName).toBe("Explore");
    expect(irc.setAutoName("0-Explore", undefined, "model")).toBe(false);
    expect(irc.threads()[0]!.agentName).toBe("Explore");
    expect(irc.setAutoName("0-Explore", undefined, "derived")).toBe(true);
    expect(irc.threads()[0]!.agentName).toBe(`Explore-${runIdSuffix("0-Explore")}`);
    expect(irc.setAutoName("0-Explore", "Auth audit", "model")).toBe(true);
    expect(irc.threads()[0]!.agentName).toBe("Auth audit");
    // A model name is not downgraded by a derived one, and a second model name is refused.
    expect(irc.setAutoName("0-Explore", "Audit auth flow", "derived")).toBe(false);
    expect(irc.setAutoName("0-Explore", "Other name", "model")).toBe(false);
    expect(irc.threads()[0]!.agentName).toBe("Auth audit");
    // A same-name model upgrade reports false but still records model provenance.
    const same = new IrcThreads();
    same.start({ id: "run-a", agent: "task", generated: true, auto: { name: "Audit", origin: "derived" } }, null);
    expect(same.setAutoName("run-a", "Audit", "model")).toBe(false);
    expect(same.setAutoName("run-a", "Another", "derived")).toBe(false);
    expect(same.threads()[0]!.agentName).toBe("Audit");
  });

  test("a nested run derives its name from the first Director brief once and calls onBrief once", () => {
    const briefs: Array<[string, string]> = [];
    const irc = new IrcThreads({ onBrief: (runId, brief) => briefs.push([runId, brief]) });
    const bus = fakeSession();
    irc.start({ id: "0-Nested", agent: "task", generated: true }, bus.session);
    expect(irc.threads()[0]!.agentName).toBe("task");
    const first = "[ViBoard thread t3] Audit the auth token refresh flow; report bugs.";
    bus.send(main(first));
    expect(irc.threads()[0]!.agentName).toBe("Audit the auth token");
    expect(briefs).toEqual([["0-Nested", first]]);
    bus.send(main("A second briefing"));
    expect(irc.threads()[0]!.agentName).toBe("Audit the auth token");
    expect(briefs).toHaveLength(1);
    // A nested run with a director name keeps it.
    const named = new IrcThreads({ onBrief: () => briefs.push(["named", "ignored"]) });
    const namedBus = fakeSession();
    named.start({ id: "named", name: "named", agent: "task" }, namedBus.session);
    namedBus.send(main("Audit auth flow"));
    expect(named.threads()[0]!.agentName).toBe("named");
  });

  test("setAutoName after finish is refused", () => {
    const irc = new IrcThreads();
    irc.start({ id: "0-Explore", agent: "Explore", generated: true }, null);
    expect(irc.finish("0-Explore")).toBe(true);
    expect(irc.setAutoName("0-Explore", "Auth audit", "model")).toBe(false);
    expect(irc.setAutoName("0-Explore", "Auth audit", "derived")).toBe(false);
  });
});