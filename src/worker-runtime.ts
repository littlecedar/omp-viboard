/** Lifecycle state of a tracked worker. */
export type WorkerState = "running" | "settling" | "idle" | "dead";

/** Agent definition a worker may be spawned with. */
export interface WorkerDefinition {
  name: string;
  description?: string;
}

/** Snapshot of one tracked worker. */
export interface WorkerRecord {
  /** Host run id, the worker's identifier. */
  id: string;
  /** Optional display name (at most 48 characters). */
  name?: string;
  /** Resolved agent definition name. */
  agent: string;
  state: WorkerState;
  jobId: string;
  /** Messages held while the worker is settling. */
  queued: readonly string[];
  usage: { tokens: number; cost: number };
}

/** Job-level lifecycle event emitted by the host. */
export interface WorkerEvent {
  jobId: string;
  state: "running" | "completed" | "failed" | "cancelled";
  usage?: { tokens?: number; cost?: number };
}

/** Host seam the runtime drives; real host calls are wired in by the extension. */
export interface WorkerHost {
  spawn(input: {
    agent: string;
    task: string;
    name?: string;
    toolCallId?: string;
  }): Promise<{ ok: true; id: string; jobId: string } | { ok: false; error: string }>;
  steer(id: string, message: string): Promise<{ ok: true } | { ok: false; error: string }>;
  followUpTurn(
    id: string,
    message: string,
    toolCallId?: string,
  ): Promise<{ ok: true; jobId?: string } | { ok: false; error: string }>;
  ensureLive(id: string): Promise<boolean>;
  kill(id: string): Promise<{ ok: true } | { ok: false; error: string }>;
  definitions(): readonly WorkerDefinition[];
  persisted(): readonly { id: string; agent: string; name?: string; jobId?: string }[];
  isDeliveryPending(jobId: string): boolean;
  pendingDeliveryJobIds(): readonly string[];
  subscribe(listener: (event: WorkerEvent) => void): () => void;
  warn?(message: string): void;
}

/** Result union returned across the runtime boundary; errors are never thrown. */
export type WorkerResult<T> = ({ ok: true } & T) | { ok: false; error: string };

interface MutableWorkerRecord extends Omit<WorkerRecord, "queued"> {
  queued: string[];
}

const MAX_WORKER_NAME = 48;
const BASELINE_AGENT = "task";
const AGENT_ALIASES: Record<string, string> = {
  fast: "sonic",
  good: "task",
};

function errorText(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message !== "") return error.message;
  if (typeof error === "string" && error !== "") return error;
  return fallback;
}

/** Host-free worker lifecycle runtime driven through an injected WorkerHost. */
export class WorkerRuntime {
  #host: WorkerHost;
  #records = new Map<string, MutableWorkerRecord>();
  /** Highest cumulative usage totals observed per job id. */
  #jobTotals = new Map<string, { tokens: number; cost: number }>();
  #unsubscribe: (() => void) | undefined;
  #listening = false;
  #draining = new Set<string>();
  #killing = new Set<string>();
  /** Tool-call ids aligned with each worker's settle queue. */
  #queuedToolCallIds = new Map<string, (string | undefined)[]>();

  constructor(host: WorkerHost) {
    this.#host = host;
    this.#listening = true;
    try {
      const unsubscribe = host.subscribe(event => this.#onEvent(event));
      this.#unsubscribe = typeof unsubscribe === "function" ? unsubscribe : undefined;
    } catch (error) {
      this.#listening = false;
      this.#warn(`worker runtime subscription failed: ${errorText(error, "unknown error")}`);
    }
  }

  /** Resolve an agent alias to a definition name; unknown names pass through and empty falls back to "task". */
  static resolveAgent(agent?: string): string {
    const trimmed = typeof agent === "string" ? agent.trim() : "";
    if (trimmed === "") return BASELINE_AGENT;
    const alias = AGENT_ALIASES[trimmed];
    return typeof alias === "string" ? alias : trimmed;
  }

  /** Spawn a worker after validating the task and optional display name. */
  async spawn(input: {
    task: string;
    agent?: string;
    name?: string;
    toolCallId?: string;
  }): Promise<WorkerResult<{ worker: WorkerRecord }>> {
    const task = typeof input.task === "string" ? input.task : "";
    if (task.trim() === "") return { ok: false, error: "Worker task must not be empty" };
    let name: string | undefined;
    if (input.name !== undefined) {
      const trimmed = input.name.trim();
      if (trimmed.length > MAX_WORKER_NAME) {
        return {
          ok: false,
          error: `Worker name must be ${MAX_WORKER_NAME} characters or fewer`,
        };
      }
      if (trimmed !== "") name = trimmed;
    }
    const agent = WorkerRuntime.resolveAgent(input.agent);
    let result: { ok: true; id: string; jobId: string } | { ok: false; error: string };
    try {
      result = await this.#host.spawn({
        agent,
        task,
        ...(name === undefined ? {} : { name }),
        ...(input.toolCallId === undefined ? {} : { toolCallId: input.toolCallId }),
      });
    } catch (error) {
      return { ok: false, error: errorText(error, "Worker spawn failed") };
    }
    if (!result.ok) return { ok: false, error: result.error };
    if (typeof result.id !== "string" || result.id === "") {
      return { ok: false, error: "Worker spawn returned no run id" };
    }
    const record: MutableWorkerRecord = {
      id: result.id,
      ...(name === undefined ? {} : { name }),
      agent,
      state: "running",
      jobId: typeof result.jobId === "string" ? result.jobId : "",
      queued: [],
      usage: { tokens: 0, cost: 0 },
    };
    this.#records.set(record.id, record);
    return { ok: true, worker: record };
  }

  /** Route a message to steering, the settle queue, or a fresh follow-up turn depending on worker state. */
  async send(
    id: string,
    message: string,
    toolCallId?: string,
  ): Promise<WorkerResult<{ mode: "steer" | "queued" | "followUp" }>> {
    const worker = this.#records.get(id);
    if (worker === undefined) return { ok: false, error: `Unknown worker: ${id}` };
    if (worker.state === "running") {
      try {
        const result = await this.#host.steer(id, message);
        if (!result.ok) return { ok: false, error: result.error };
      } catch (error) {
        return { ok: false, error: errorText(error, "Steer failed") };
      }
      return { ok: true, mode: "steer" };
    }
    if (worker.state === "settling") {
      worker.queued.push(message);
      const queuedToolCallIds = this.#queuedToolCallIds.get(id) ?? [];
      queuedToolCallIds.push(toolCallId);
      this.#queuedToolCallIds.set(id, queuedToolCallIds);
      return { ok: true, mode: "queued" };
    }
    if (worker.state === "idle") {
      let live: boolean;
      try {
        live = await this.#host.ensureLive(id);
      } catch (error) {
        return { ok: false, error: errorText(error, "Worker liveness check failed") };
      }
      if (!live) return { ok: false, error: `Worker is not live: ${id}` };
      const current = this.#records.get(id);
      if (current === undefined || current.state !== "idle") {
        return { ok: false, error: `Worker is no longer idle: ${id}` };
      }
      try {
        const result = await this.#host.followUpTurn(id, message, toolCallId);
        if (!result.ok) return { ok: false, error: result.error };
        if (result.jobId !== undefined) {
          const current = this.#records.get(id);
          if (current !== undefined) {
            current.jobId = result.jobId;
            current.state = "running";
          }
        }
      } catch (error) {
        return { ok: false, error: errorText(error, "Follow-up turn failed") };
      }
      return { ok: true, mode: "followUp" };
    }
    return { ok: false, error: `Worker is dead: ${id}` };
  }

  /** Kill a tracked worker through the host and mark it dead when the host confirms. */
  async kill(id: string): Promise<WorkerResult<{}>> {
    const worker = this.#records.get(id);
    if (worker === undefined) return { ok: false, error: `Unknown worker: ${id}` };
    this.#killing.add(id);
    let result: { ok: true } | { ok: false; error: string };
    try {
      result = await this.#host.kill(id);
    } catch (error) {
      this.#killing.delete(id);
      this.#resumeDrain(worker);
      return { ok: false, error: errorText(error, "Kill failed") };
    }
    this.#killing.delete(id);
    if (!result.ok) {
      this.#resumeDrain(worker);
      return { ok: false, error: result.error };
    }
    const current = this.#records.get(id) ?? worker;
    current.state = "dead";
    current.queued.length = 0;
    this.#queuedToolCallIds.delete(id);
    return { ok: true };
  }

  /** List tracked workers and the host's agent definitions. */
  list(): { workers: readonly WorkerRecord[]; definitions: readonly WorkerDefinition[] } {
    let definitions: readonly WorkerDefinition[] = [];
    try {
      definitions = this.#host.definitions();
    } catch (error) {
      this.#warn(`worker definitions failed: ${errorText(error, "unknown error")}`);
    }
    return { workers: this.workers(), definitions };
  }

  /** Load persisted workers as idle records without replacing tracked ones. */
  hydrate(): void {
    let entries: readonly { id: string; agent: string; name?: string; jobId?: string }[];
    try {
      entries = this.#host.persisted();
    } catch (error) {
      this.#warn(`worker hydration failed: ${errorText(error, "unknown error")}`);
      return;
    }
    for (const entry of entries) {
      if (typeof entry.id !== "string" || entry.id === "" || this.#records.has(entry.id)) continue;
      let name: string | undefined;
      if (typeof entry.name === "string") {
        const trimmed = entry.name.trim();
        if (trimmed !== "") name = trimmed.slice(0, MAX_WORKER_NAME);
      }
      const agent =
        typeof entry.agent === "string" && entry.agent.trim() !== ""
          ? entry.agent.trim()
          : BASELINE_AGENT;
      const record: MutableWorkerRecord = {
        id: entry.id,
        ...(name === undefined ? {} : { name }),
        agent,
        state: "idle",
        jobId: typeof entry.jobId === "string" ? entry.jobId : "",
        queued: [],
        usage: { tokens: 0, cost: 0 },
      };
      this.#records.set(record.id, record);
    }
  }

  /** Look up one tracked worker by id. */
  get(id: string): WorkerRecord | undefined {
    return this.#records.get(id);
  }

  /** All tracked workers in tracking order. */
  workers(): readonly WorkerRecord[] {
    return [...this.#records.values()];
  }

  /** Whether the host still has a pending result delivery for any tracked job. */
  pendingDelivery(): boolean {
    const jobIds = new Set<string>();
    for (const worker of this.#records.values()) {
      if (worker.jobId !== "") jobIds.add(worker.jobId);
    }
    if (jobIds.size === 0) return false;
    for (const jobId of jobIds) {
      try {
        if (this.#host.isDeliveryPending(jobId)) return true;
      } catch (error) {
        this.#warn(`worker delivery probe failed: ${errorText(error, "unknown error")}`);
      }
    }
    try {
      for (const jobId of this.#host.pendingDeliveryJobIds()) {
        if (jobIds.has(jobId)) return true;
      }
    } catch (error) {
      this.#warn(`worker pending delivery list failed: ${errorText(error, "unknown error")}`);
    }
    return false;
  }

  /** Detach the host listener and clear queued messages without throwing. */
  shutdown(): void {
    this.#listening = false;
    const unsubscribe = this.#unsubscribe;
    this.#unsubscribe = undefined;
    if (typeof unsubscribe === "function") {
      try {
        unsubscribe();
      } catch (error) {
        this.#warn(`worker runtime unsubscribe failed: ${errorText(error, "unknown error")}`);
      }
    }
    for (const worker of this.#records.values()) {
      worker.queued.length = 0;
    }
    this.#queuedToolCallIds.clear();
  }

  #onEvent(event: WorkerEvent): void {
    if (!this.#listening) return;
    const worker = this.#findByJobId(event.jobId);
    if (worker === undefined) return;
    this.#foldUsage(worker, event.jobId, event.usage);
    if (worker.state === "dead") return;
    if (event.state === "running") {
      worker.state = "running";
      return;
    }
    if (event.state === "completed") {
      worker.state = "settling";
      void this.#drainQueue(worker);
      return;
    }
    worker.state = "dead";
    worker.queued.length = 0;
    this.#queuedToolCallIds.delete(worker.id);
  }

  #findByJobId(jobId: string): MutableWorkerRecord | undefined {
    if (jobId === "") return undefined;
    for (const worker of this.#records.values()) {
      if (worker.jobId === jobId) return worker;
    }
    return undefined;
  }

  #foldUsage(
    worker: MutableWorkerRecord,
    jobId: string,
    usage: { tokens?: number; cost?: number } | undefined,
  ): void {
    if (usage === undefined) return;
    const totals = this.#jobTotals.get(jobId) ?? { tokens: 0, cost: 0 };
    if (
      typeof usage.tokens === "number" &&
      Number.isFinite(usage.tokens) &&
      usage.tokens > totals.tokens
    ) {
      worker.usage.tokens += usage.tokens - totals.tokens;
      totals.tokens = usage.tokens;
    }
    if (
      typeof usage.cost === "number" &&
      Number.isFinite(usage.cost) &&
      usage.cost > totals.cost
    ) {
      worker.usage.cost += usage.cost - totals.cost;
      totals.cost = usage.cost;
    }
    this.#jobTotals.set(jobId, totals);
  }

  #resumeDrain(worker: MutableWorkerRecord): void {
    if (!this.#listening || worker.state !== "settling") return;
    if (this.#draining.has(worker.id)) return;
    if (worker.queued.length === 0) {
      worker.state = "idle";
      return;
    }
    void this.#drainQueue(worker);
  }

  async #drainQueue(worker: MutableWorkerRecord): Promise<void> {
    if (this.#draining.has(worker.id)) return;
    this.#draining.add(worker.id);
    try {
      // Yield one microtask so a send() issued right after "completed" lands in the settle queue.
      await Promise.resolve();
      while (
        this.#listening &&
        !this.#killing.has(worker.id) &&
        worker.state === "settling" &&
        worker.queued.length > 0
      ) {
        const message = worker.queued.shift();
        if (message === undefined) break;
        const queuedToolCallIds = this.#queuedToolCallIds.get(worker.id);
        const toolCallId = queuedToolCallIds?.shift();
        if (queuedToolCallIds !== undefined && queuedToolCallIds.length === 0) {
          this.#queuedToolCallIds.delete(worker.id);
        }
        let result: { ok: true; jobId?: string } | { ok: false; error: string };
        try {
          result = await this.#host.followUpTurn(worker.id, message, toolCallId);
        } catch (error) {
          result = { ok: false, error: errorText(error, "Follow-up turn failed") };
        }
        if (!result.ok) {
          if (this.#listening && worker.state === "settling") {
            worker.queued.unshift(message);
            const pendingToolCallIds = this.#queuedToolCallIds.get(worker.id) ?? [];
            pendingToolCallIds.unshift(toolCallId);
            this.#queuedToolCallIds.set(worker.id, pendingToolCallIds);
            this.#warn(`worker ${worker.id} queued message failed: ${result.error}`);
          }
          return;
        }
        if (result.jobId !== undefined) {
          worker.jobId = result.jobId;
          worker.state = "running";
        }
      }
      if (
        this.#listening &&
        !this.#killing.has(worker.id) &&
        worker.state === "settling" &&
        worker.queued.length === 0
      ) {
        worker.state = "idle";
      }
    } finally {
      this.#draining.delete(worker.id);
    }
  }

  #warn(message: string): void {
    try {
      this.#host.warn?.(message);
    } catch {
      // Logging must never surface as a runtime error.
    }
  }
}
