import { describe, expect, test } from "bun:test";
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import type { AsyncJobManagerApi } from "@oh-my-pi/pi-coding-agent/async/job-manager";
import { AgentRegistry } from "@oh-my-pi/pi-coding-agent/registry/agent-registry";
import type { AgentSessionHandle } from "@oh-my-pi/pi-coding-agent/session/agent-session-handle";
import { createWorkerHost } from "../src/host";
import type { WorkerEvent } from "../src/worker-runtime";

const fakePi = (): ExtensionAPI => ({ events: { emit: () => {} } }) as unknown as ExtensionAPI;

function fakeCtx(agentId: string): ExtensionContext {
  return { agent: { id: agentId }, hasUI: true } as unknown as ExtensionContext;
}

function fakeMainSession(agentId: string) {
  return {
    sessionManager: {
      getCwd: () => process.cwd(),
      getSessionFile: () => "/tmp/viboard-worker-session.jsonl",
      getArtifactsDir: () => null,
      getSessionId: () => "viboard-worker-session",
    },
    settings: { marker: true },
    getAgentId: () => agentId,
    getSessionAgents: () => [],
    getToolByName: (name: string) => (name === "wait" ? { name: "wait" } : undefined),
  };
}

function registerMainSession(id: string, session: unknown): void {
  AgentRegistry.global().register({
    id,
    displayName: id,
    kind: "main",
    session: session as AgentSessionHandle,
  });
}

type JobStatus = "running" | "completed" | "failed" | "cancelled";

class FakeJobManager {
  readonly jobs = new Map<string, { id: string; status: JobStatus }>();
  readonly evicted = new Map<string, { status: JobStatus }>();
  listener: (() => void) | undefined;

  register(_type: string, _label: string, _run: unknown, options?: { id?: string }): string {
    const id = options?.id ?? `job-${this.jobs.size + 1}`;
    this.jobs.set(id, { id, status: "running" });
    return id;
  }

  getJob(id: string) {
    return this.jobs.get(id);
  }

  getEvictedJob(id: string) {
    return this.evicted.get(id);
  }

  cancel(id: string): boolean {
    const job = this.jobs.get(id);
    if (job === undefined) return false;
    job.status = "cancelled";
    return true;
  }

  onJobsChanged(listener: () => void): () => void {
    this.listener = listener;
    return () => {
      if (this.listener === listener) this.listener = undefined;
    };
  }

  isDeliveryPending(): boolean {
    return false;
  }

  getDeliveryState() {
    return { queued: 0, delivering: false, pendingJobIds: [] as string[] };
  }

  notify(): void {
    this.listener?.();
  }
}

describe("createWorkerHost guards", () => {
  test("returns undefined when the local main session is missing", () => {
    const id = "viboard-worker-missing-main";
    expect(AgentRegistry.global().get(id)).toBeUndefined();
    expect(createWorkerHost(fakePi(), fakeCtx(id))).toBeUndefined();
  });

  test("returns undefined when the worker host seams are unavailable", () => {
    const id = "viboard-worker-no-seams";
    const session = { ...fakeMainSession(id), getToolByName: () => undefined };
    registerMainSession(id, session);
    try {
      expect(createWorkerHost(fakePi(), fakeCtx(id))).toBeUndefined();
    } finally {
      AgentRegistry.global().unregister(id);
    }
  });
});

describe("createWorkerHost pure branches", () => {
  test("builds a host with safe defaults when no job manager is attached", async () => {
    const id = "viboard-worker-pure";
    registerMainSession(id, fakeMainSession(id));
    try {
      const host = createWorkerHost(fakePi(), fakeCtx(id));
      expect(host).toBeDefined();
      expect(host!.pendingDeliveryJobIds()).toEqual([]);
      expect(host!.isDeliveryPending("no-such-job")).toBe(false);
      expect(host!.definitions().every(entry => typeof entry.name === "string")).toBe(true);
      expect(await host!.steer("viboard-worker-absent", "hi")).toEqual({
        ok: false,
        error: "Worker is not live: viboard-worker-absent",
      });
      expect(await host!.followUpTurn("viboard-worker-absent", "hi")).toEqual({
        ok: false,
        error: 'Unknown worker agent for "viboard-worker-absent"',
      });
      const unsubscribe = host!.subscribe(() => {});
      expect(typeof unsubscribe).toBe("function");
      unsubscribe();
      unsubscribe();
    } finally {
      AgentRegistry.global().unregister(id);
    }
  });

  test("emits per-job usage deltas and evicted terminal states once", async () => {
    const mainId = "viboard-worker-events-main";
    const workerId = "viboard-worker-events-sub";
    let usage = { input: 100, cacheWrite: 10, output: 5, cost: 0.5 };
    const workerSession = { sessionManager: { getUsageStatistics: () => usage } };
    const jobs = new FakeJobManager();
    registerMainSession(mainId, {
      ...fakeMainSession(mainId),
      asyncJobManager: jobs as unknown as AsyncJobManagerApi,
      getSessionAgents: () => [{ name: "scout", description: "Scout worker" }],
    });
    AgentRegistry.global().register({
      id: workerId,
      displayName: workerId,
      kind: "sub",
      session: workerSession as unknown as AgentSessionHandle,
      history: { agent: "scout" },
    });
    try {
      const host = createWorkerHost(fakePi(), fakeCtx(mainId))!;
      const events: WorkerEvent[] = [];
      const unsubscribe = host.subscribe(event => events.push(event));

      const firstJob = `${workerId}-t1`;
      expect(await host.followUpTurn(workerId, "first")).toEqual({ ok: true, jobId: firstJob });
      usage = { input: 150, cacheWrite: 20, output: 15, cost: 1 };
      jobs.jobs.get(firstJob)!.status = "completed";
      jobs.notify();
      expect(events).toEqual([
        { jobId: firstJob, state: "completed", usage: { tokens: 70, cost: 0.5 } },
      ]);

      const evictedJob = `${workerId}-t2`;
      expect(await host.followUpTurn(workerId, "second")).toEqual({ ok: true, jobId: evictedJob });
      usage = { input: 170, cacheWrite: 20, output: 20, cost: 1.25 };
      jobs.jobs.delete(evictedJob);
      jobs.evicted.set(evictedJob, { status: "cancelled" });
      jobs.notify();
      jobs.notify();
      expect(events).toEqual([
        { jobId: firstJob, state: "completed", usage: { tokens: 70, cost: 0.5 } },
        { jobId: evictedJob, state: "cancelled", usage: { tokens: 25, cost: 0.25 } },
      ]);

      const missingJob = `${workerId}-t3`;
      expect(await host.followUpTurn(workerId, "third")).toEqual({ ok: true, jobId: missingJob });
      jobs.jobs.delete(missingJob);
      jobs.notify();
      expect(events).toEqual([
        { jobId: firstJob, state: "completed", usage: { tokens: 70, cost: 0.5 } },
        { jobId: evictedJob, state: "cancelled", usage: { tokens: 25, cost: 0.25 } },
        { jobId: missingJob, state: "failed", usage: { tokens: 0, cost: 0 } },
      ]);
      unsubscribe();
    } finally {
      AgentRegistry.global().unregister(workerId);
      AgentRegistry.global().unregister(mainId);
    }
  });

  test("persisted maps parked subagent refs to worker entries", () => {
    const mainId = "viboard-worker-persisted-main";
    const subId = "viboard-worker-persisted-sub";
    registerMainSession(mainId, fakeMainSession(mainId));
    AgentRegistry.global().register({
      id: subId,
      displayName: "Scout One",
      kind: "sub",
      session: null,
      status: "parked",
      history: { agent: "scout" },
    });
    try {
      const host = createWorkerHost(fakePi(), fakeCtx(mainId));
      expect(host).toBeDefined();
      const entries = host!.persisted();
      expect(entries).toContainEqual({ id: subId, agent: "scout", name: "Scout One" });
      expect(entries.some(entry => entry.id === mainId)).toBe(false);
    } finally {
      AgentRegistry.global().unregister(subId);
      AgentRegistry.global().unregister(mainId);
    }
  });
});
