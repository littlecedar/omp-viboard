import { describe, expect, test } from "bun:test";
import {
  WorkerRuntime,
  type WorkerDefinition,
  type WorkerEvent,
  type WorkerHost,
} from "../src/worker-runtime";

type Outcome = { ok: true } | { ok: false; error: string };
type SpawnOutcome = { ok: true; id: string; jobId: string } | { ok: false; error: string };
type PersistedEntry = { id: string; agent: string; name?: string; jobId?: string };

class FakeHost implements WorkerHost {
  readonly listeners = new Set<(event: WorkerEvent) => void>();
  readonly warnings: string[] = [];
  readonly spawnCalls: { agent: string; task: string; name?: string; toolCallId?: string }[] = [];
  readonly steerCalls: { id: string; message: string }[] = [];
  readonly followUpCalls: { id: string; message: string; toolCallId?: string }[] = [];
  readonly followUpJobIds: string[] = [];
  readonly ensureLiveCalls: string[] = [];
  readonly killCalls: string[] = [];
  readonly definitionsValue: WorkerDefinition[] = [];
  readonly persistedValue: PersistedEntry[] = [];
  readonly deliveryPending = new Set<string>();
  pendingIds: readonly string[] = [];
  nextSpawnResult: SpawnOutcome | undefined;
  steerResult: Outcome = { ok: true };
  readonly followUpResults: Outcome[] = [];
  liveValue = true;
  killResult: Outcome = { ok: true };
  spawnError: Error | undefined;
  steerError: Error | undefined;
  followUpError: Error | undefined;
  ensureLiveError: Error | undefined;
  killError: Error | undefined;
  definitionsError: Error | undefined;
  persistedError: Error | undefined;
  deliveryPendingError: Error | undefined;
  pendingIdsError: Error | undefined;
  unsubscribeThrows = false;
  unsubscribeCalls = 0;
  #spawns = 0;

  async spawn(input: {
    agent: string;
    task: string;
    name?: string;
    toolCallId?: string;
  }): Promise<SpawnOutcome> {
    this.spawnCalls.push({ ...input });
    if (this.spawnError !== undefined) throw this.spawnError;
    const next = this.nextSpawnResult;
    this.nextSpawnResult = undefined;
    if (next !== undefined) return next;
    this.#spawns += 1;
    return { ok: true, id: `w${this.#spawns}`, jobId: `j${this.#spawns}` };
  }

  async steer(id: string, message: string): Promise<Outcome> {
    this.steerCalls.push({ id, message });
    if (this.steerError !== undefined) throw this.steerError;
    return this.steerResult;
  }

  async followUpTurn(
    id: string,
    message: string,
    toolCallId?: string,
  ): Promise<{ ok: true; jobId?: string } | { ok: false; error: string }> {
    this.followUpCalls.push({ id, message, ...(toolCallId === undefined ? {} : { toolCallId }) });
    if (this.followUpError !== undefined) throw this.followUpError;
    const next = this.followUpResults.shift();
    if (next !== undefined) return next;
    const jobId = this.followUpJobIds.shift();
    return jobId === undefined ? { ok: true } : { ok: true, jobId };
  }

  async ensureLive(id: string): Promise<boolean> {
    this.ensureLiveCalls.push(id);
    if (this.ensureLiveError !== undefined) throw this.ensureLiveError;
    return this.liveValue;
  }

  async kill(id: string): Promise<Outcome> {
    this.killCalls.push(id);
    if (this.killError !== undefined) throw this.killError;
    return this.killResult;
  }

  definitions(): readonly WorkerDefinition[] {
    if (this.definitionsError !== undefined) throw this.definitionsError;
    return this.definitionsValue;
  }

  persisted(): readonly PersistedEntry[] {
    if (this.persistedError !== undefined) throw this.persistedError;
    return this.persistedValue;
  }

  isDeliveryPending(jobId: string): boolean {
    if (this.deliveryPendingError !== undefined) throw this.deliveryPendingError;
    return this.deliveryPending.has(jobId);
  }

  pendingDeliveryJobIds(): readonly string[] {
    if (this.pendingIdsError !== undefined) throw this.pendingIdsError;
    return this.pendingIds;
  }

  subscribe(listener: (event: WorkerEvent) => void): () => void {
    this.listeners.add(listener);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      this.unsubscribeCalls += 1;
      this.listeners.delete(listener);
      if (this.unsubscribeThrows) throw new Error("unsubscribe boom");
    };
  }

  warn(message: string): void {
    this.warnings.push(message);
  }

  emit(event: WorkerEvent): void {
    for (const listener of [...this.listeners]) listener(event);
  }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
}

describe("WorkerRuntime.resolveAgent", () => {
  test("maps aliases and keeps other names", () => {
    expect(WorkerRuntime.resolveAgent()).toBe("task");
    expect(WorkerRuntime.resolveAgent("")).toBe("task");
    expect(WorkerRuntime.resolveAgent("   ")).toBe("task");
    expect(WorkerRuntime.resolveAgent("fast")).toBe("sonic");
    expect(WorkerRuntime.resolveAgent(" good ")).toBe("task");
    expect(WorkerRuntime.resolveAgent("plan-drafter")).toBe("plan-drafter");
    expect(WorkerRuntime.resolveAgent(" plan-scouter ")).toBe("plan-scouter");
    expect(WorkerRuntime.resolveAgent("reviewer")).toBe("reviewer");
    expect(WorkerRuntime.resolveAgent("constructor")).toBe("constructor");
  });
});

describe("WorkerRuntime.spawn", () => {
  test("records a running worker with resolved agent and trimmed name", async () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    const result = await runtime.spawn({
      task: "audit the tree",
      agent: "fast",
      name: "  Scout  ",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    expect(result.worker).toEqual({
      id: "w1",
      name: "Scout",
      agent: "sonic",
      state: "running",
      jobId: "j1",
      queued: [],
      usage: { tokens: 0, cost: 0 },
    });
    expect(host.spawnCalls).toEqual([
      { agent: "sonic", task: "audit the tree", name: "Scout" },
    ]);
    expect(runtime.get("w1")).toBe(result.worker);
  });

  test("forwards the spawning tool call id to the host", async () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    const result = await runtime.spawn({ task: "audit", toolCallId: "call-spawn" });
    expect(result.ok).toBe(true);
    expect(host.spawnCalls).toEqual([{ agent: "task", task: "audit", toolCallId: "call-spawn" }]);
  });

  test("defaults agent to task and omits a blank name", async () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    const result = await runtime.spawn({ task: "second", name: "   " });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    expect(result.worker.agent).toBe("task");
    expect("name" in result.worker).toBe(false);
    expect(host.spawnCalls).toEqual([{ agent: "task", task: "second" }]);
  });

  test("accepts a name of exactly 48 characters after trimming", async () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    const name = "n".repeat(48);
    const result = await runtime.spawn({ task: "x", name: ` ${name} ` });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    expect(result.worker.name).toBe(name);
  });

  test("rejects empty tasks without touching the host", async () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    expect(await runtime.spawn({ task: "   " })).toEqual({
      ok: false,
      error: "Worker task must not be empty",
    });
    expect(host.spawnCalls).toEqual([]);
    expect(runtime.workers()).toEqual([]);
  });

  test("rejects names longer than 48 characters without touching the host", async () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    expect(await runtime.spawn({ task: "x", name: "n".repeat(49) })).toEqual({
      ok: false,
      error: "Worker name must be 48 characters or fewer",
    });
    expect(host.spawnCalls).toEqual([]);
    expect(runtime.workers()).toEqual([]);
  });

  test("surfaces host refusal and caught host errors", async () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    host.nextSpawnResult = { ok: false, error: "no capacity" };
    expect(await runtime.spawn({ task: "x" })).toEqual({ ok: false, error: "no capacity" });
    host.spawnError = new Error("spawn transport down");
    expect(await runtime.spawn({ task: "x" })).toEqual({
      ok: false,
      error: "spawn transport down",
    });
    expect(runtime.workers()).toEqual([]);
  });
});

describe("WorkerRuntime.send", () => {
  test("steers a running worker and surfaces steer failures", async () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    await runtime.spawn({ task: "x" });
    expect(await runtime.send("w1", "hurry")).toEqual({ ok: true, mode: "steer" });
    expect(host.steerCalls).toEqual([{ id: "w1", message: "hurry" }]);
    host.steerResult = { ok: false, error: "steer rejected" };
    expect(await runtime.send("w1", "again")).toEqual({ ok: false, error: "steer rejected" });
    host.steerError = new Error("steer transport down");
    expect(await runtime.send("w1", "again")).toEqual({
      ok: false,
      error: "steer transport down",
    });
  });

  test("queues messages while settling and drains them in order", async () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    await runtime.spawn({ task: "x" });
    host.emit({ jobId: "j1", state: "completed" });
    expect(runtime.get("w1")?.state).toBe("settling");
    const first = runtime.send("w1", "first");
    const second = runtime.send("w1", "second");
    expect(runtime.get("w1")?.queued).toEqual(["first", "second"]);
    expect(host.followUpCalls).toEqual([]);
    expect(await first).toEqual({ ok: true, mode: "queued" });
    expect(await second).toEqual({ ok: true, mode: "queued" });
    await flush();
    expect(host.followUpCalls).toEqual([
      { id: "w1", message: "first" },
      { id: "w1", message: "second" },
    ]);
    expect(runtime.get("w1")?.queued).toEqual([]);
    expect(runtime.get("w1")?.state).toBe("idle");
  });

  test("checks liveness then starts a follow-up turn for idle workers", async () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    await runtime.spawn({ task: "x" });
    host.emit({ jobId: "j1", state: "completed" });
    await flush();
    expect(runtime.get("w1")?.state).toBe("idle");
    expect(await runtime.send("w1", "more")).toEqual({ ok: true, mode: "followUp" });
    expect(host.ensureLiveCalls).toEqual(["w1"]);
    expect(host.followUpCalls).toEqual([{ id: "w1", message: "more" }]);

    host.liveValue = false;
    expect(await runtime.send("w1", "nope")).toEqual({
      ok: false,
      error: "Worker is not live: w1",
    });
    expect(host.followUpCalls).toHaveLength(1);

    host.liveValue = true;
    host.followUpResults.push({ ok: false, error: "turn refused" });
    expect(await runtime.send("w1", "refused")).toEqual({ ok: false, error: "turn refused" });
    host.followUpError = new Error("follow-up transport down");
    expect(await runtime.send("w1", "boom")).toEqual({
      ok: false,
      error: "follow-up transport down",
    });
    host.ensureLiveError = new Error("liveness transport down");
    expect(await runtime.send("w1", "boom")).toEqual({
      ok: false,
      error: "liveness transport down",
    });
  });

  test("rebinds the worker to a follow-up jobId and settles on that job's completion", async () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    await runtime.spawn({ task: "x" });
    host.emit({ jobId: "j1", state: "completed" });
    await flush();
    expect(runtime.get("w1")?.state).toBe("idle");
    host.followUpJobIds.push("j2");
    expect(await runtime.send("w1", "more")).toEqual({ ok: true, mode: "followUp" });
    expect(runtime.get("w1")?.jobId).toBe("j2");
    expect(runtime.get("w1")?.state).toBe("running");
    host.emit({ jobId: "j1", state: "completed" });
    expect(runtime.get("w1")?.state).toBe("running");
    host.emit({ jobId: "j2", state: "completed" });
    expect(runtime.get("w1")?.state).toBe("settling");
    await flush();
    expect(runtime.get("w1")?.state).toBe("idle");
  });

  test("forwards tool call ids through direct and queued follow-up turns", async () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    await runtime.spawn({ task: "x" });
    host.emit({ jobId: "j1", state: "completed" });
    expect(await runtime.send("w1", "held", "call-queued")).toEqual({ ok: true, mode: "queued" });
    await flush();
    expect(host.followUpCalls).toEqual([{ id: "w1", message: "held", toolCallId: "call-queued" }]);
    expect(runtime.get("w1")?.state).toBe("idle");
    expect(await runtime.send("w1", "more", "call-direct")).toEqual({ ok: true, mode: "followUp" });
    expect(host.followUpCalls).toEqual([
      { id: "w1", message: "held", toolCallId: "call-queued" },
      { id: "w1", message: "more", toolCallId: "call-direct" },
    ]);
  });

  test("queued drain follow-up rebinds the worker to its new jobId", async () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    await runtime.spawn({ task: "x" });
    host.emit({ jobId: "j1", state: "completed" });
    const queued = runtime.send("w1", "held");
    expect(runtime.get("w1")?.queued).toEqual(["held"]);
    host.followUpJobIds.push("j2");
    expect(await queued).toEqual({ ok: true, mode: "queued" });
    await flush();
    expect(host.followUpCalls).toEqual([{ id: "w1", message: "held" }]);
    expect(runtime.get("w1")?.jobId).toBe("j2");
    expect(runtime.get("w1")?.state).toBe("running");
    host.emit({ jobId: "j2", state: "completed" });
    expect(runtime.get("w1")?.state).toBe("settling");
    await flush();
    expect(runtime.get("w1")?.state).toBe("idle");
  });

  test("rejects dead and unknown workers", async () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    expect(await runtime.send("missing", "hi")).toEqual({
      ok: false,
      error: "Unknown worker: missing",
    });
    await runtime.spawn({ task: "x" });
    expect(await runtime.kill("w1")).toEqual({ ok: true });
    expect(await runtime.send("w1", "hi")).toEqual({
      ok: false,
      error: "Worker is dead: w1",
    });
    expect(host.steerCalls).toEqual([]);
    expect(host.ensureLiveCalls).toEqual([]);
    expect(host.followUpCalls).toEqual([]);
  });
});

describe("WorkerRuntime job events", () => {
  test("completed with an empty queue settles then becomes idle", async () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    await runtime.spawn({ task: "x" });
    host.emit({ jobId: "j1", state: "completed" });
    expect(runtime.get("w1")?.state).toBe("settling");
    await flush();
    expect(runtime.get("w1")?.state).toBe("idle");
    expect(host.followUpCalls).toEqual([]);
  });

  test("running event moves an idle worker back to running", async () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    await runtime.spawn({ task: "x" });
    host.emit({ jobId: "j1", state: "completed" });
    await flush();
    expect(runtime.get("w1")?.state).toBe("idle");
    host.emit({ jobId: "j1", state: "running" });
    expect(runtime.get("w1")?.state).toBe("running");
  });

  test("failed and cancelled mark the worker dead and clear the queue", async () => {
    for (const state of ["failed", "cancelled"] as const) {
      const host = new FakeHost();
      const runtime = new WorkerRuntime(host);
      await runtime.spawn({ task: "x" });
      host.emit({ jobId: "j1", state: "completed" });
      const queued = runtime.send("w1", "held");
      expect(runtime.get("w1")?.queued).toEqual(["held"]);
      host.emit({ jobId: "j1", state });
      const worker = runtime.get("w1");
      expect(worker?.state).toBe("dead");
      expect(worker?.queued).toEqual([]);
      expect(await queued).toEqual({ ok: true, mode: "queued" });
      await flush();
      expect(host.followUpCalls).toEqual([]);
      expect(worker?.state).toBe("dead");
    }
  });

  test("events for unknown jobs are ignored", async () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    await runtime.spawn({ task: "x" });
    host.emit({ jobId: "elsewhere", state: "completed" });
    host.emit({ jobId: "elsewhere", state: "running", usage: { tokens: 500, cost: 2 } });
    host.emit({ jobId: "elsewhere", state: "failed" });
    await flush();
    const worker = runtime.get("w1");
    expect(worker?.state).toBe("running");
    expect(worker?.usage).toEqual({ tokens: 0, cost: 0 });
    expect(host.followUpCalls).toEqual([]);
  });

  test("keeps the worker settling and warns when a queued follow-up fails", async () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    await runtime.spawn({ task: "x" });
    host.emit({ jobId: "j1", state: "completed" });
    const queued = runtime.send("w1", "held");
    expect(runtime.get("w1")?.queued).toEqual(["held"]);
    host.followUpResults.push({ ok: false, error: "busy" });
    expect(await queued).toEqual({ ok: true, mode: "queued" });
    await flush();
    const worker = runtime.get("w1");
    expect(worker?.state).toBe("settling");
    expect(worker?.queued).toEqual(["held"]);
    expect(host.warnings.some(message => message.includes("busy"))).toBe(true);
    host.emit({ jobId: "j1", state: "completed" });
    await flush();
    expect(host.followUpCalls).toEqual([
      { id: "w1", message: "held" },
      { id: "w1", message: "held" },
    ]);
    expect(runtime.get("w1")?.state).toBe("idle");
  });
});

describe("WorkerRuntime.kill", () => {
  test("marks the worker dead and clears queued messages", async () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    await runtime.spawn({ task: "x" });
    host.emit({ jobId: "j1", state: "completed" });
    const queued = runtime.send("w1", "held");
    expect(runtime.get("w1")?.queued).toEqual(["held"]);
    expect(await runtime.kill("w1")).toEqual({ ok: true });
    expect(host.killCalls).toEqual(["w1"]);
    const worker = runtime.get("w1");
    expect(worker?.state).toBe("dead");
    expect(worker?.queued).toEqual([]);
    expect(await queued).toEqual({ ok: true, mode: "queued" });
    await flush();
    expect(host.followUpCalls).toEqual([]);
    expect(worker?.state).toBe("dead");
  });

  test("failed kill keeps state and preserves queued messages", async () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    await runtime.spawn({ task: "x" });
    host.emit({ jobId: "j1", state: "completed" });
    const queued = runtime.send("w1", "held");
    host.killResult = { ok: false, error: "kill denied" };
    expect(await runtime.kill("w1")).toEqual({ ok: false, error: "kill denied" });
    expect(runtime.get("w1")?.state).toBe("settling");
    expect(await queued).toEqual({ ok: true, mode: "queued" });
    await flush();
    expect(host.followUpCalls).toEqual([{ id: "w1", message: "held" }]);
    expect(runtime.get("w1")?.state).toBe("idle");
  });

  test("unknown ids and host failures leave state unchanged", async () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    expect(await runtime.kill("missing")).toEqual({
      ok: false,
      error: "Unknown worker: missing",
    });
    await runtime.spawn({ task: "x" });
    host.killResult = { ok: false, error: "kill denied" };
    expect(await runtime.kill("w1")).toEqual({ ok: false, error: "kill denied" });
    expect(runtime.get("w1")?.state).toBe("running");
    host.killResult = { ok: true };
    host.killError = new Error("kill transport down");
    expect(await runtime.kill("w1")).toEqual({ ok: false, error: "kill transport down" });
    expect(runtime.get("w1")?.state).toBe("running");
  });
});

describe("WorkerRuntime.list", () => {
  test("returns tracked workers and host definitions", async () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    host.definitionsValue.push({ name: "task", description: "default" }, { name: "sonic" });
    await runtime.spawn({ task: "x" });
    const listed = runtime.list();
    expect(listed.workers).toEqual(runtime.workers());
    expect(listed.workers).toHaveLength(1);
    expect(listed.workers[0]?.id).toBe("w1");
    expect(listed.definitions).toEqual([
      { name: "task", description: "default" },
      { name: "sonic" },
    ]);
  });

  test("degrades to empty definitions with a warning when the host throws", () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    host.definitionsError = new Error("definitions down");
    expect(runtime.list()).toEqual({ workers: [], definitions: [] });
    expect(host.warnings.some(message => message.includes("definitions down"))).toBe(true);
  });
});

describe("WorkerRuntime.hydrate", () => {
  test("adds persisted workers as idle without overwriting tracked ones", async () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    await runtime.spawn({ task: "x" });
    host.persistedValue.push(
      { id: "w1", agent: "sonic", name: "existing", jobId: "j-old" },
      { id: "w2", agent: "reviewer", name: "  Persisted  ", jobId: "j2" },
      { id: "w3", agent: "task" },
    );
    runtime.hydrate();
    const existing = runtime.get("w1");
    expect(existing?.state).toBe("running");
    expect(existing?.agent).toBe("task");
    expect(existing?.name).toBeUndefined();
    expect(existing?.jobId).toBe("j1");
    expect(runtime.get("w2")).toEqual({
      id: "w2",
      name: "Persisted",
      agent: "reviewer",
      state: "idle",
      jobId: "j2",
      queued: [],
      usage: { tokens: 0, cost: 0 },
    });
    expect(runtime.get("w3")).toEqual({
      id: "w3",
      agent: "task",
      state: "idle",
      jobId: "",
      queued: [],
      usage: { tokens: 0, cost: 0 },
    });
    runtime.hydrate();
    expect(runtime.workers()).toHaveLength(3);
  });

  test("warns and does not throw when the host persisted read fails", () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    host.persistedError = new Error("persisted down");
    expect(() => runtime.hydrate()).not.toThrow();
    expect(runtime.workers()).toEqual([]);
    expect(host.warnings.some(message => message.includes("persisted down"))).toBe(true);
  });
});

describe("WorkerRuntime spend", () => {
  test("folds cumulative usage deltas once and ignores repeats or regressions", async () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    await runtime.spawn({ task: "x" });
    host.emit({ jobId: "j1", state: "running", usage: { tokens: 100, cost: 0.5 } });
    expect(runtime.get("w1")?.usage).toEqual({ tokens: 100, cost: 0.5 });
    host.emit({ jobId: "j1", state: "running", usage: { tokens: 100, cost: 0.5 } });
    expect(runtime.get("w1")?.usage).toEqual({ tokens: 100, cost: 0.5 });
    host.emit({ jobId: "j1", state: "running", usage: { tokens: 60, cost: 0.2 } });
    expect(runtime.get("w1")?.usage).toEqual({ tokens: 100, cost: 0.5 });
    host.emit({ jobId: "j1", state: "running", usage: { tokens: 150 } });
    expect(runtime.get("w1")?.usage).toEqual({ tokens: 150, cost: 0.5 });
    host.emit({ jobId: "j1", state: "completed", usage: { cost: 0.75 } });
    expect(runtime.get("w1")?.usage).toEqual({ tokens: 150, cost: 0.75 });
    host.emit({ jobId: "j1", state: "running", usage: { tokens: 150, cost: 0.75 } });
    expect(runtime.get("w1")?.usage).toEqual({ tokens: 150, cost: 0.75 });
  });

  test("ignores usage reported for unknown jobs", async () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    await runtime.spawn({ task: "x" });
    host.emit({ jobId: "other", state: "running", usage: { tokens: 500, cost: 2 } });
    host.emit({ jobId: "other", state: "completed", usage: { tokens: 900, cost: 3 } });
    await flush();
    expect(runtime.get("w1")?.usage).toEqual({ tokens: 0, cost: 0 });
  });
});

describe("WorkerRuntime.pendingDelivery", () => {
  test("is true only for tracked job ids across both host seams", async () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    expect(runtime.pendingDelivery()).toBe(false);
    await runtime.spawn({ task: "x" });
    await runtime.spawn({ task: "y" });
    expect(runtime.pendingDelivery()).toBe(false);
    host.deliveryPending.add("j9");
    host.pendingIds = ["j9"];
    expect(runtime.pendingDelivery()).toBe(false);
    host.deliveryPending.add("j2");
    expect(runtime.pendingDelivery()).toBe(true);
    host.deliveryPending.delete("j2");
    expect(runtime.pendingDelivery()).toBe(false);
    host.pendingIds = ["j9", "j1"];
    expect(runtime.pendingDelivery()).toBe(true);
    host.pendingIds = [];
    expect(runtime.pendingDelivery()).toBe(false);
  });

  test("counts hydrated job ids and survives host probe errors", () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    host.persistedValue.push({ id: "w1", agent: "task", jobId: "j7" });
    runtime.hydrate();
    host.deliveryPending.add("j7");
    expect(runtime.pendingDelivery()).toBe(true);
    host.deliveryPendingError = new Error("probe down");
    host.pendingIds = ["j7"];
    expect(runtime.pendingDelivery()).toBe(true);
    host.pendingIdsError = new Error("list down");
    expect(runtime.pendingDelivery()).toBe(false);
    expect(host.warnings.length).toBeGreaterThan(0);
  });

  test("ignores hydrated records without a job id", () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    host.persistedValue.push({ id: "w1", agent: "task" });
    runtime.hydrate();
    host.deliveryPending.add("");
    host.pendingIds = [""];
    expect(runtime.pendingDelivery()).toBe(false);
  });
});

describe("WorkerRuntime.shutdown", () => {
  test("unsubscribes, clears queues, and ignores later events", async () => {
    const host = new FakeHost();
    const runtime = new WorkerRuntime(host);
    await runtime.spawn({ task: "x" });
    host.emit({ jobId: "j1", state: "completed" });
    const queued = runtime.send("w1", "held");
    expect(host.listeners.size).toBe(1);
    expect(runtime.get("w1")?.queued).toEqual(["held"]);
    runtime.shutdown();
    expect(host.unsubscribeCalls).toBe(1);
    expect(host.listeners.size).toBe(0);
    expect(runtime.get("w1")?.queued).toEqual([]);
    expect(await queued).toEqual({ ok: true, mode: "queued" });
    host.emit({ jobId: "j1", state: "failed" });
    host.emit({ jobId: "j1", state: "running" });
    await flush();
    expect(host.followUpCalls).toEqual([]);
    expect(runtime.get("w1")?.state).toBe("settling");
    runtime.shutdown();
    expect(host.unsubscribeCalls).toBe(1);
  });

  test("never throws when the unsubscribe function throws", () => {
    const host = new FakeHost();
    host.unsubscribeThrows = true;
    const runtime = new WorkerRuntime(host);
    expect(() => runtime.shutdown()).not.toThrow();
    expect(host.unsubscribeCalls).toBe(1);
    expect(host.warnings.some(message => message.includes("unsubscribe boom"))).toBe(true);
  });
});
