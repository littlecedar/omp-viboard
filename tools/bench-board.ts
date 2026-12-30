/**
 * Headless per-keystroke board latency bench.
 *
 * Measures plugin CPU for `handleInput("a") + render(160)` at 160x50 across the fixture matrix.
 * The deps simulate the extension's per-frame seams (deadline pass, mirror facts, spend reads,
 * queue scan, shimmer re-arm) so the bench tracks the composer key path rather than a bare view.
 * Not part of the test gate; run with `bun tools/bench-board.ts [--json]`.
 */
import { performance } from "node:perf_hooks";
import { fakeTheme, hostMarkdown } from "../test/helpers/tui";
import { BoardView, type BoardViewDeps, type PendingReply } from "../src/board-view";
import type { BoardStatusFacts } from "../src/status";
import { DEFAULT_COMPOSER_SETTINGS } from "../src/composer";
import {
  activeFormMessage,
  applyEvent,
  budgetState,
  buildCreateEvent,
  buildOpenEvent,
  buildPostEvent,
  buildReplyEvent,
  buildTodoThreadEvent,
  createBoard,
  lastReplyMessage,
  openThreads,
  type BoardState,
  type Thread,
} from "../src/state";
import { StreamFeed } from "../src/stream";
import type { ThreadBudgetView } from "../src/board-view";

export interface BenchFixture {
  threads: number;
  mirrors: number;
  messages: number;
  streamChars: number;
  toolSlots: number;
  pending: number;
  active: boolean;
  shimmer: boolean;
}

export const BASE_FIXTURE: BenchFixture = {
  threads: 20,
  mirrors: 8,
  messages: 300,
  streamChars: 8_000,
  toolSlots: 24,
  pending: 4,
  active: true,
  shimmer: true,
};

interface FixtureWorld {
  board: BoardState;
  mirrors: Thread[];
  selected: string;
  feeds: StreamFeed[];
  feed: StreamFeed;
  pending: PendingReply[];
  threadSpend: Map<string, { tokens: number; cost: number }>;
  runUsage: Map<string, { tokens: number; cost: number }>;
  deadlineState: Map<string, { anchorAt: number; nextAt: number; hardAt: number; reminded: boolean }>;
  turnCalls: Array<{ tokens: number; cost: number; slots: Array<{ threadId?: string | null }> }>;
  turnTouched: Set<string>;
  runByThread: Map<string, string[]>;
  ledgerVersion: number;
  ledgerCache: { version: number; allocations: Map<string, { tokens: number; cost: number }> } | undefined;
  usageEpoch: number;
  usageCache: Map<string, { epoch: number; spend: { tokens: number; cost: number } }>;
  timers: Set<number>;
  timerClearChurn: number;
}

function buildWorld(fixture: BenchFixture): FixtureWorld {
  const board = createBoard();
  applyEvent(board, buildCreateEvent(board, "General", 1, undefined, true));
  applyEvent(board, buildTodoThreadEvent(board, 2, "t0"));
  const ids: string[] = [];
  for (let index = 0; index < fixture.threads; index += 1) {
    const at = 100 + index;
    const id = `t${index + 1}`;
    const event = buildOpenEvent(board, `Thread ${index + 1}`, `opening ${index + 1}`, undefined, at);
    applyEvent(board, event);
    ids.push(event.id);
    const messages = index === fixture.threads - 1 ? fixture.messages : 8;
    for (let row = 1; row < messages; row += 1) {
      const threadId = event.id;
      const messageAt = at + row * 10;
      if (row % 2 === 1) {
        applyEvent(board, buildReplyEvent(threadId, `reply ${row} from operator`, messageAt));
      } else {
        applyEvent(board, buildPostEvent(threadId, `director prose ${row} `.repeat(4), undefined, messageAt));
      }
    }
  }
  const selected = ids.at(-1) ?? "t1";
  // Give the selected thread a late first operator reply so the deadline predicate walks history.
  if (fixture.messages >= 4) {
    const thread = board.threads.get(selected)!;
    thread.messages = thread.messages.map((message, index) =>
      index > 0 && index < fixture.messages - 2 ? { ...message, author: "director" as const, label: "Director" } : message,
    );
    const last = thread.messages.at(-1)!;
    thread.messages[thread.messages.length - 1] = { ...last, author: "operator", label: undefined };
  }

  const mirrors: Thread[] = [];
  const feeds: StreamFeed[] = [];
  for (let index = 0; index < fixture.mirrors; index += 1) {
    const runId = `run-${index}`;
    const messages = [];
    for (let row = 0; row < 10; row += 1) {
      messages.push({
        author: (row % 2 === 0 ? "operator" : "director") as "operator" | "director",
        text: `worker message ${row} ${"x".repeat(60)}`,
        at: 500 + row,
      });
    }
    mirrors.push({
      id: runId,
      title: `Worker ${index}`,
      status: "open",
      createdAt: 400 + index,
      messages,
      kind: "irc",
      agentId: runId,
      agentName: runId,
      agentType: "task",
    });
    const feed = new StreamFeed();
    feed.begin(900);
    feed.startBlock("text");
    feed.delta("text", `worker stream ${index} `.repeat(20));
    feeds.push(feed);
  }

  const feed = new StreamFeed();
  feed.begin(1000);
  if (fixture.streamChars > 0) {
    feed.startBlock("text");
    feed.delta("text", "stream body ".repeat(Math.ceil(fixture.streamChars / 12)).slice(0, fixture.streamChars));
  }
  if (!fixture.active) feed.end(1000);

  const pending: PendingReply[] = [];
  for (let index = 0; index < fixture.pending; index += 1) {
    pending.push({ threadId: selected, text: `queued prompt ${index}`, queuedAt: 1000 - index * 1000 });
  }

  const threadSpend = new Map<string, { tokens: number; cost: number }>();
  for (const id of ids) threadSpend.set(id, { tokens: 10_000 + ids.indexOf(id) * 100, cost: 0.05 + ids.indexOf(id) * 0.01 });
  const runUsage = new Map<string, { tokens: number; cost: number }>();
  for (let index = 0; index < fixture.mirrors; index += 1) {
    runUsage.set(`run-${index}`, { tokens: 2_000 + index * 100, cost: 0.2 + index * 0.01 });
  }
  const runByThread = new Map<string, string[]>();
  for (let index = 0; index < fixture.mirrors; index += 1) {
    const threadId = ids[index % ids.length]!;
    const list = runByThread.get(threadId) ?? [];
    list.push(`run-${index}`);
    runByThread.set(threadId, list);
  }
  const turnTouched = new Set(ids);
  const turnCalls = [];
  for (let call = 0; call < Math.max(1, Math.ceil(fixture.toolSlots / 4)); call += 1) {
    const slots = [];
    for (let slot = 0; slot < 4; slot += 1) {
      slots.push({ threadId: ids[(call * 4 + slot) % ids.length] });
    }
    turnCalls.push({ tokens: 500, cost: 0.01, slots });
  }

  return {
    board,
    mirrors,
    selected,
    feeds,
    feed,
    pending,
    threadSpend,
    runUsage,
    deadlineState: new Map(),
    turnCalls,
    turnTouched,
    runByThread,
    ledgerVersion: 1,
    ledgerCache: undefined,
    usageEpoch: 1,
    usageCache: new Map(),
    timers: new Set(),
    timerClearChurn: 0,
  };
}

function allocateTurnCalls(world: FixtureWorld): Map<string, { tokens: number; cost: number }> {
  if (world.ledgerCache?.version === world.ledgerVersion) return world.ledgerCache.allocations;
  const totals = new Map<string, { tokens: number; cost: number }>();
  const fallback = [...world.turnTouched].filter(id => world.board.threads.has(id));
  const add = (id: string, tokens: number, cost: number) => {
    const prior = totals.get(id) ?? { tokens: 0, cost: 0 };
    totals.set(id, { tokens: prior.tokens + tokens, cost: prior.cost + cost });
  };
  for (const call of world.turnCalls) {
    const shareTokens = call.tokens / Math.max(1, call.slots.length);
    const shareCost = call.cost / Math.max(1, call.slots.length);
    for (const slot of call.slots) {
      const explicit = slot.threadId;
      if (typeof explicit === "string" && world.board.threads.has(explicit)) add(explicit, shareTokens, shareCost);
      else for (const id of fallback) add(id, shareTokens / Math.max(1, fallback.length), shareCost / Math.max(1, fallback.length));
    }
  }
  world.ledgerCache = { version: world.ledgerVersion, allocations: totals };
  return totals;
}

function readRunUsage(world: FixtureWorld, id: string): { tokens: number; cost: number } | undefined {
  const cached = world.usageCache.get(id);
  if (cached?.epoch === world.usageEpoch) return cached.spend;
  const usage = world.runUsage.get(id);
  if (usage !== undefined) world.usageCache.set(id, { epoch: world.usageEpoch, spend: usage });
  return usage;
}

function threadSpend(world: FixtureWorld, id: string): { tokens: number; cost: number } {
  const mirror = world.mirrors.find(thread => thread.id === id);
  if (mirror !== undefined) return readRunUsage(world, mirror.agentId!) ?? { tokens: 0, cost: 0 };
  const settled = world.threadSpend.get(id) ?? { tokens: 0, cost: 0 };
  let tokens = settled.tokens;
  let cost = settled.cost;
  for (const runId of world.runByThread.get(id) ?? []) {
    const live = readRunUsage(world, runId);
    if (live !== undefined) {
      tokens += live.tokens;
      cost += live.cost;
    }
  }
  const provisional = allocateTurnCalls(world).get(id);
  if (provisional !== undefined) {
    tokens += provisional.tokens;
    cost += provisional.cost;
  }
  return { tokens, cost };
}

function deadlineWaits(world: FixtureWorld): Map<string, { nextAt: number; hardAt: number }> {
  const waits = new Map<string, { nextAt: number; hardAt: number }>();
  for (const thread of openThreads(world.board)) {
    if (thread.kind === "irc" || thread.deadlineMuted === true || activeFormMessage(thread) !== undefined) continue;
    if (
      !thread.messages.some(
        (message, index) => index > 0 && message.author === "operator" && message.notice !== "gate",
      )
    ) {
      continue;
    }
    const last = lastReplyMessage(thread);
    let state = world.deadlineState.get(thread.id);
    if (state?.anchorAt !== last.at) {
      state = { anchorAt: last.at, nextAt: last.at + 300_000, hardAt: last.at + 600_000, reminded: false };
      world.deadlineState.set(thread.id, state);
    }
    waits.set(thread.id, state);
  }
  return waits;
}

/** Baseline-shaped shimmer simulation: scans working mirrors and re-arms its timer per key. */
function shimmerScan(world: FixtureWorld, shimmerOn: boolean): boolean {
  if (!shimmerOn) return false;
  if (world.feed.active) return true;
  return world.mirrors.some(thread => thread.id.startsWith("run-"));
}

function createDeps(world: FixtureWorld, fixture: BenchFixture): BoardViewDeps {
  const theme = fakeTheme();
  const statusFacts = (): BoardStatusFacts => ({
    cwd: "/tmp/viboard",
    model: "bench-model",
    thinkingLevel: "high",
    contextPercent: 42.5,
    contextTokens: 42_500,
    contextWindow: 100_000,
    usage: { input: 1000, output: 1000, cacheWrite: 0, cacheRead: 0, cost: 0.1, subagentCost: 0 },
    sessionName: "bench",
    git: { branch: "main", staged: 0, unstaged: 0, untracked: 0 },
    subagents: fixture.mirrors,
    advisor: false,
    working: world.feed.active ? "Streaming…" : undefined,
  });
  let timer: number | undefined;
  const setWorkTimer = (): void => {
    if (timer !== undefined) world.timerClearChurn += 1;
    timer = 1;
    world.timers.add(timer);
  };
  return {
    host: { terminal: { rows: 50, columns: 160 }, requestRender: () => {} },
    theme,
    shimmer: () => (fixture.shimmer ? "classic" : undefined),
    board: () => world.board,
    seenCounts: () => new Map<string, number>(),
    markSeen: () => {},
    drafts: () => new Map<string, string>(),
    stream: () => world.feed.cachedSnapshot(),
    ircThreads: () => world.mirrors,
    ircStream: id => {
      const mirror = world.mirrors.find(thread => thread.id === id);
      if (mirror === undefined) return undefined;
      const index = world.mirrors.indexOf(mirror);
      return world.feeds[index]!.cachedSnapshot();
    },
    updateCountdown: id => {
      const waits = deadlineWaits(world);
      const wait = waits.get(id);
      if (wait === undefined) return undefined;
      return Math.max(0, Math.min(wait.nextAt, wait.hardAt) - Date.now());
    },
    countdownMap: () => {
      const now = Date.now();
      const waits = deadlineWaits(world);
      const delays = new Map<string, number | undefined>();
      for (const thread of openThreads(world.board)) {
        const wait = waits.get(thread.id);
        if (wait === undefined) continue;
        delays.set(thread.id, Math.max(0, Math.min(wait.nextAt, wait.hardAt) - now));
      }
      return delays;
    },
    threadActivity: id => (world.mirrors.some(thread => thread.id === id) ? "running read" : undefined),
    queuedRepliesByThread: () => {
      const counts = new Map<string, number>();
      for (const row of world.pending) counts.set(row.threadId, (counts.get(row.threadId) ?? 0) + 1);
      return counts;
    },
    budgetEpoch: () => 0,
    factsForThread: id => {
      if (!world.mirrors.some(thread => thread.id === id)) return undefined;
      const base = statusFacts();
      const mirror = world.mirrors.find(thread => thread.id === id)!;
      const reading = world.runUsage.get(mirror.agentId!);
      return {
        ...base,
        model: "worker-model",
        thinkingLevel: "low",
        contextPercent: 12,
        contextTokens: 12_000,
        contextWindow: 100_000,
        compactionCount: 0,
        working: "running read",
        ...(reading === undefined ? {} : {}),
      };
    },
    threadCost: id => {
      const spend = threadSpend(world, id);
      return spend.cost > 0 ? spend.cost : undefined;
    },
    budget: id => {
      const thread = world.board.threads.get(id) ?? world.mirrors.find(entry => entry.id === id);
      if (thread === undefined) return undefined;
      const spend = threadSpend(world, id);
      const wallclockMs = 15_000;
      const caps = { tokens: null, cost: null, seconds: null };
      return {
        caps,
        spend,
        wallclockMs,
        state: budgetState(null, spend, wallclockMs),
      } satisfies ThreadBudgetView;
    },
    queuedReplies: id => world.pending.filter(row => row.threadId === id).length,
    pendingReplies: () => world.pending,
    onActivity: () => {},
    onComposerChange: () => {
      if (shimmerScan(world, fixture.shimmer)) setWorkTimer();
    },
    status: statusFacts,
    markdown: hostMarkdown,
    paneShapes: () => new Map(),
    savePaneShape: () => {},
    initialThreadId: world.selected,
    initialFocus: "input",
    composer: DEFAULT_COMPOSER_SETTINGS,
    done: () => {},
  };
}

function percentile(sorted: number[], p: number): number {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index]!;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

export interface BenchRow {
  name: string;
  fixture: BenchFixture;
  handleMs: number;
  renderMs: number;
  sumMs: number;
  p95Ms: number;
  medianMs: number;
  keySampleMs?: { handle: number; render: number; sum: number };
  p95: { handle: number; render: number; sum: number };
}

export function benchFixture(name: string, fixture: BenchFixture, iterations = 60, warmup = 10): BenchRow {
  const world = buildWorld(fixture);
  const deps = createDeps(world, fixture);
  const view = new BoardView(deps);
  view.focused = true;
  // Prime the board and feed caches.
  view.render(160);
  const handleSamples: number[] = [];
  const renderSamples: number[] = [];
  const sumSamples: number[] = [];
  for (let index = 0; index < warmup; index += 1) {
    view.handleInput("a");
    view.render(160);
    view.handleInput("\x7f");
  }
  for (let index = 0; index < iterations; index += 1) {
    const t0 = performance.now();
    view.handleInput("a");
    const t1 = performance.now();
    view.render(160);
    const t2 = performance.now();
    handleSamples.push(t1 - t0);
    renderSamples.push(t2 - t1);
    sumSamples.push(t2 - t0);
    // Keep the composer at a stable length between measured keys.
    view.handleInput("\x7f");
  }
  const sorted = [...sumSamples].sort((a, b) => a - b);
  return {
    name,
    fixture,
    handleMs: median(handleSamples),
    renderMs: median(renderSamples),
    sumMs: median(sumSamples),
    medianMs: median(sumSamples),
    p95Ms: percentile(sorted, 95),
    p95: {
      handle: percentile([...handleSamples].sort((a, b) => a - b), 95),
      render: percentile([...renderSamples].sort((a, b) => a - b), 95),
      sum: percentile(sorted, 95),
    },
  };
}

export function runMatrix(): BenchRow[] {
  const rows: BenchRow[] = [];
  rows.push(benchFixture("base 20/8/300", BASE_FIXTURE));
  for (const threads of [1, 10, 30, 100]) {
    rows.push(benchFixture(`threads=${threads}`, { ...BASE_FIXTURE, threads }));
  }
  for (const mirrors of [0, 4, 8, 16]) {
    rows.push(benchFixture(`mirrors=${mirrors}`, { ...BASE_FIXTURE, mirrors }));
  }
  for (const messages of [10, 100, 500]) {
    rows.push(benchFixture(`messages=${messages}`, { ...BASE_FIXTURE, messages }));
  }
  rows.push(benchFixture("stream idle", { ...BASE_FIXTURE, streamChars: 0, active: false, shimmer: false }));
  rows.push(benchFixture("stream 8k active", { ...BASE_FIXTURE, streamChars: 8_000, active: true, shimmer: true }));
  rows.push(benchFixture("tool slots=24", { ...BASE_FIXTURE, toolSlots: 24 }));
  rows.push(benchFixture("pending=0", { ...BASE_FIXTURE, pending: 0 }));
  rows.push(benchFixture("pending=4", { ...BASE_FIXTURE, pending: 4 }));
  rows.push(benchFixture("shimmer off", { ...BASE_FIXTURE, shimmer: false }));
  return rows;
}

if (import.meta.main) {
  const json = process.argv.includes("--json");
  const rows = runMatrix();
  if (json) {
    console.log(JSON.stringify(rows, null, 2));
    process.exit(0);
  }
  console.log("fixture              handle  render   sum  p95sum  p95handle  p95render");
  for (const row of rows) {
    console.log(
      `${row.name.padEnd(20)} ${row.handleMs.toFixed(3).padStart(6)}  ${row.renderMs.toFixed(3).padStart(6)} ${row.sumMs.toFixed(3).padStart(6)} ${row.p95Ms.toFixed(3).padStart(7)} ${row.p95.handle.toFixed(3).padStart(10)} ${row.p95.render.toFixed(3).padStart(10)}`,
    );
  }
}
