import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { cfgTuiMouse } from "@oh-my-pi/pi-coding-agent/modes/settings";
import { AgentRegistry } from "@oh-my-pi/pi-coding-agent/registry/agent-registry";
import {
  borrowMouseCapture,
  cancelPendingColdCompaction,
  copyTextToClipboard,
  judgeConfigured,
  mainFollowUpBridge,
  osc52Sequence,
  parseTmuxClipboardState,
  readAgentMeter,
  readAgentNames,
  readCompactionMap,
  readContextDetail,
  runClipboardCommand,
  wrapTmuxPassthrough,
  writeClipboardSequence,
  type ClipboardCommandResult,
  type ClipboardCopyDeps,
  type TmuxClipboardPort,
  type TmuxClipboardProbeResult,
  type TmuxClipboardReadResult,
} from "../src/host";

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "viboard-host-"));
}

describe("agent roster", () => {
  test("includes the bundled agents, sorted and deduped", async () => {
    const cwd = await tempDir();
    try {
      const names = await readAgentNames(cwd, "no-such-agent");
      expect(names).toContain("scout");
      expect(names).toContain("task");
      expect([...names].sort()).toEqual(names);
      expect(new Set(names).size).toBe(names.length);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  test("includes a custom project agent", async () => {
    const cwd = await tempDir();
    try {
      await mkdir(join(cwd, ".omp", "agents"), { recursive: true });
      await writeFile(
        join(cwd, ".omp", "agents", "my-agent.md"),
        "---\nname: my-agent\ndescription: Fixture agent for the roster test.\n---\nDo the thing.\n",
      );
      expect(await readAgentNames(cwd, "no-such-agent")).toContain("my-agent");
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
});

describe("judge role", () => {
  test("judgeConfigured reads only the explicit role", () => {
    expect(judgeConfigured({ getModelRole: () => undefined })).toBe(false);
    expect(judgeConfigured({ getModelRole: role => (role === "judge" ? "@tiny" : undefined) })).toBe(true);
  });
});

describe("compaction map", () => {
  test("a missing or failing module load reads as no map", async () => {
    expect(await readCompactionMap("no-such-agent", async () => undefined)).toBeUndefined();
    expect(
      await readCompactionMap("no-such-agent", async () => {
        throw new Error("modules unavailable");
      }),
    ).toBeUndefined();
  });

  test("a snapshot that throws or a missing session reads as no map", async () => {
    const modules = {
      computeSessionContextBreakdown: () => {
        throw new Error("boom");
      },
      buildSessionContextView: () => {
        throw new Error("never called");
      },
    };
    expect(await readCompactionMap("no-such-agent", async () => modules)).toBeUndefined();
  });
});

describe("context detail snapshot", () => {
  const registry = AgentRegistry.global();
  const id = "host-detail-agent";

  function registerSession(session: unknown): void {
    registry.unregister(id);
    registry.register({ id, displayName: id, kind: "sub", session: session as never });
  }

  function breakdown(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      model: undefined,
      contextWindow: 200_000,
      categories: [],
      usedTokens: 84_000,
      autoCompactBufferTokens: 16_000,
      freeTokens: 100_000,
      thresholdTokens: 170_000,
      ...overrides,
    };
  }

  function modules(options: {
    plain?: () => unknown;
    savings?: () => unknown;
    build?: (session: unknown, breakdown: unknown) => unknown;
  }): never {
    return {
      computeSessionContextBreakdown: options.plain ?? (() => breakdown()),
      ...(options.savings === undefined ? {} : { computeSessionContextBreakdownWithSavings: options.savings }),
      buildSessionContextView:
        options.build ??
        ((_session: unknown, value: unknown) => ({
          breakdown: value,
          categories: [{ id: "system-prompt", label: "System Prompt", tokens: 10_000 }],
          notices: ["notice"],
        })),
    } as never;
  }

  test("returns undefined for missing modules, missing or non-local sessions, bad windows and throws", async () => {
    registerSession({});
    try {
      expect(await readContextDetail(id, async () => undefined)).toBeUndefined();
      expect(
        await readContextDetail(id, async () => {
          throw new Error("load failed");
        }),
      ).toBeUndefined();
      // No session registered under this id.
      registry.unregister(id);
      expect(await readContextDetail(id, async () => modules({}))).toBeUndefined();
      // A handle homed on another thread is not a local session.
      registerSession({ instanceKey: "another-thread:1" });
      expect(await readContextDetail(id, async () => modules({}))).toBeUndefined();
      // Local session, but the window is not usable.
      registerSession({});
      expect(
        await readContextDetail(id, async () => modules({ plain: () => breakdown({ contextWindow: 0 }) })),
      ).toBeUndefined();
      expect(
        await readContextDetail(
          id,
          async () => modules({ plain: () => breakdown({ contextWindow: Number.NaN }) }),
        ),
      ).toBeUndefined();
      // Breakdown and view builders that throw degrade to undefined.
      expect(
        await readContextDetail(
          id,
          async () =>
            modules({
              plain: () => {
                throw new Error("breakdown failed");
              },
            }),
        ),
      ).toBeUndefined();
      expect(
        await readContextDetail(
          id,
          async () =>
            modules({
              build: () => {
                throw new Error("view failed");
              },
            }),
        ),
      ).toBeUndefined();
    } finally {
      registry.unregister(id);
    }
  });

  test("prefers the savings breakdown and falls back to plain on timeout, failure or bad window", async () => {
    registerSession({});
    try {
      const saved = breakdown({ usedTokens: 70_000, snapcompact: { visionCapable: true, savedTokens: 14_000 } });
      const seen: unknown[] = [];
      const preferred = await readContextDetail(
        id,
        async () =>
          modules({
            savings: () => saved,
            plain: () => breakdown({ usedTokens: 84_000 }),
            build: (_session, value) => {
              seen.push(value);
              return { breakdown: value, categories: [] };
            },
          }),
      );
      expect(preferred?.breakdown.usedTokens).toBe(70_000);
      expect(seen).toEqual([saved]);

      const plain = breakdown({ usedTokens: 84_000 });
      const plainRead = (savings: () => unknown) =>
        readContextDetail(
          id,
          async () => modules({ savings, plain: () => plain, build: (_session, value) => ({ breakdown: value, categories: [] }) }),
          0,
        );
      // A savings planner that never settles falls back after the bounded race.
      const timedOut = await plainRead(() => new Promise(() => {}));
      expect(timedOut?.breakdown.usedTokens).toBe(84_000);
      // A rejecting or throwing planner falls back too.
      const rejected = await plainRead(() => Promise.reject(new Error("planner failed")));
      expect(rejected?.breakdown.usedTokens).toBe(84_000);
      const thrown = await plainRead(() => {
        throw new Error("planner threw");
      });
      expect(thrown?.breakdown.usedTokens).toBe(84_000);
      // A savings result with an invalid window is ignored.
      const invalid = await plainRead(() => breakdown({ contextWindow: 0, usedTokens: 1 }));
      expect(invalid?.breakdown.usedTokens).toBe(84_000);
      // Without the savings export, the plain breakdown is used directly.
      const noSavings = await readContextDetail(
        id,
        async () => modules({ plain: () => plain, build: (_session, value) => ({ breakdown: value, categories: [] }) }),
      );
      expect(noSavings?.breakdown.usedTokens).toBe(84_000);
    } finally {
      registry.unregister(id);
    }
  });

  test("readCompactionMap still maps a local session breakdown and categories", async () => {
    registerSession({});
    try {
      const map = await readCompactionMap(
        id,
        async () =>
          modules({
            build: () => ({
              breakdown: breakdown({ usedTokens: 50_000, thresholdTokens: 170_000 }),
              categories: [
                { id: "system-prompt", label: "System Prompt", tokens: 10_000 },
                { id: "assistant-messages", label: "Assistant Messages", tokens: 40_000 },
              ],
            }),
          }),
      );
      expect(map).toMatchObject({
        window: 200_000,
        used: 50_000,
        free: 100_000,
        buffer: 16_000,
        thresholdTokens: 170_000,
      });
      expect(map?.segments.map(segment => [segment.id, segment.tokens])).toEqual([
        ["system-prompt", 10_000],
        ["assistant-messages", 40_000],
      ]);
      // Missing modules and throws remain undefined.
      expect(await readCompactionMap("no-such-agent", async () => undefined)).toBeUndefined();
      expect(
        await readCompactionMap("no-such-agent", async () => {
          throw new Error("modules unavailable");
        }),
      ).toBeUndefined();
    } finally {
      registry.unregister(id);
    }
  });

  test("readAgentMeter reads a RemoteAgentSession-like handle without pending or cancel", () => {
    const remote = {
      getContextUsage: () => ({ percent: 12.5, tokens: 25_000, contextWindow: 200_000 }),
      sessionManager: { getCompactionCount: () => 2 },
      compactionSpeculation: "running",
    };
    expect(() => readAgentMeter(remote, () => [])).not.toThrow();
    expect(readAgentMeter(remote, () => [])).toEqual({
      compactionCount: 2,
      speculationState: "running",
    });
    // Remote handles lack the local-only pending and cancel surfaces.
    expect(cancelPendingColdCompaction(remote)).toBeUndefined();
  });

  test("readAgentMeter guards every surface independently", () => {
    expect(readAgentMeter(undefined)).toEqual({ compactionCount: 0, speculationState: "idle" });
    expect(readAgentMeter(null, [{ type: "compaction" }, { type: "message" }, { type: "compaction" }])).toEqual({
      compactionCount: 2,
      speculationState: "idle",
    });
    // A direct count wins over the branch fallback; a manager count works when no direct method exists.
    expect(
      readAgentMeter(
        { getCompactionCount: () => 3, compactionSpeculation: "armed" },
        [{ type: "compaction" }, { type: "compaction" }],
      ),
    ).toEqual({ compactionCount: 3, speculationState: "armed" });
    expect(readAgentMeter({ sessionManager: { getCompactionCount: () => 4 } })).toEqual({
      compactionCount: 4,
      speculationState: "idle",
    });
    // A throwing count getter falls back to the branch scan; a throwing count method clears count.
    expect(
      readAgentMeter(
        {
          get getCompactionCount() {
            throw new Error("parked");
          },
          sessionManager: { getCompactionCount: () => 9 },
        },
        [{ type: "compaction" }],
      ),
    ).toEqual({ compactionCount: 1, speculationState: "idle" });
    expect(
      readAgentMeter({
        getCompactionCount: () => {
          throw new Error("parked");
        },
        compactionSpeculation: "armed",
      }),
    ).toEqual({ compactionCount: 0, speculationState: "armed" });
    // Non-finite, negative or non-number counts read as zero.
    expect(readAgentMeter({ getCompactionCount: () => -1 })).toEqual({
      compactionCount: 0,
      speculationState: "idle",
    });
    expect(readAgentMeter({ getCompactionCount: () => "2" })).toEqual({
      compactionCount: 0,
      speculationState: "idle",
    });
    // Branch sources may be a function and guard throws.
    expect(readAgentMeter({}, () => [{ type: "compaction" }])).toEqual({
      compactionCount: 1,
      speculationState: "idle",
    });
    expect(
      readAgentMeter({}, () => {
        throw new Error("branch gone");
      }),
    ).toEqual({ compactionCount: 0, speculationState: "idle" });
    // Speculation values are validated and a throwing getter clears only speculation.
    expect(readAgentMeter({ compactionSpeculation: "weird" })).toEqual({
      compactionCount: 0,
      speculationState: "idle",
    });
    expect(
      readAgentMeter({
        get compactionSpeculation(): string {
          throw new Error("parked");
        },
        getCompactionCount: () => 1,
      }),
    ).toEqual({ compactionCount: 1, speculationState: "idle" });
    // Pending compaction maps valid fields and ignores malformed values.
    expect(
      readAgentMeter({
        getPendingColdCompaction: () => ({
          method: "snapcompact",
          reason: "model-switch",
          targetTokens: 64_000,
        }),
      }),
    ).toEqual({
      compactionCount: 0,
      speculationState: "idle",
      pendingCompaction: { method: "snapcompact", reason: "model-switch", targetTokens: 64_000 },
    });
    expect(
      readAgentMeter({
        getPendingColdCompaction: () => ({ method: "soft", reason: "", targetTokens: Number.NaN }),
      }),
    ).toEqual({
      compactionCount: 0,
      speculationState: "idle",
      pendingCompaction: { method: "soft" },
    });
    expect(readAgentMeter({ getPendingColdCompaction: () => ({ reason: "model-switch" }) })).toEqual({
      compactionCount: 0,
      speculationState: "idle",
    });
    expect(readAgentMeter({ getPendingColdCompaction: () => null })).toEqual({
      compactionCount: 0,
      speculationState: "idle",
    });
    expect(
      readAgentMeter({
        getPendingColdCompaction: () => {
          throw new Error("parked");
        },
        compactionSpeculation: "running",
        getCompactionCount: () => 1,
      }),
    ).toEqual({ compactionCount: 1, speculationState: "running" });
  });

  test("cancelPendingColdCompaction feature-detects and returns the boolean result", () => {
    expect(cancelPendingColdCompaction(undefined)).toBeUndefined();
    expect(cancelPendingColdCompaction({})).toBeUndefined();
    expect(
      cancelPendingColdCompaction({
        get cancelPendingColdCompaction() {
          throw new Error("parked");
        },
      }),
    ).toBeUndefined();
    expect(cancelPendingColdCompaction({ cancelPendingColdCompaction: () => true })).toBe(true);
    expect(cancelPendingColdCompaction({ cancelPendingColdCompaction: () => false })).toBe(false);
    expect(cancelPendingColdCompaction({ cancelPendingColdCompaction: () => "yes" })).toBe(false);
    // Method throws propagate for the caller's logged-once guard.
    expect(() =>
      cancelPendingColdCompaction({
        cancelPendingColdCompaction: () => {
          throw new Error("host refused");
        },
      }),
    ).toThrow("host refused");
  });
});

function fakeFollowUpHost() {
  const followUp: object[] = [];
  const delivering: object[] = [];
  const steering: object[] = [];
  const liveSteered: object[] = [];
  const messages: object[] = [];
  const moves: Array<{ followUp: object[]; promoted: object[] }> = [];
  const state = { claimActive: false, failMove: false };
  const agent = {
    state: { messages },
    peekFollowUpQueue: () => (state.claimActive ? [...followUp] : followUp),
    peekDeliveringMessages: (queue?: "followUp" | "steering") => (queue === "followUp" ? delivering : []),
    peekSteeringQueue: () => steering,
    peekLiveSteeredMessages: () => liveSteered,
    moveFollowUpsToSteering: (next: readonly unknown[], promoted: readonly unknown[]) => {
      if (state.failMove) throw new Error("move failed");
      const kept = [...(next as object[])];
      const moved = [...(promoted as object[])];
      moves.push({ followUp: kept, promoted: moved });
      followUp.splice(0, followUp.length, ...kept);
      steering.push(...moved);
    },
  };
  const session = {
    agent,
    sendUserMessage: async (_text: string, _options?: unknown) => {},
  };
  return { session, followUp, delivering, steering, liveSteered, messages, moves, state };
}

describe("main follow-up bridge", () => {
  test("available feature-detects the local session and snapshot guards missing state", () => {
    expect(mainFollowUpBridge(undefined).available()).toBe(false);
    expect(mainFollowUpBridge({}).available()).toBe(false);
    const fake = fakeFollowUpHost();
    const bridge = mainFollowUpBridge(fake.session);
    expect(bridge.available()).toBe(true);
    expect(bridge.snapshot()).toEqual({
      followUp: [],
      delivering: [],
      steering: [],
      liveSteered: [],
      messageCount: 0,
      unclaimed: true,
    });
    expect(mainFollowUpBridge({ ...fake.session, sendUserMessage: undefined }).available()).toBe(false);
    const partial = { ...fake.session.agent, peekLiveSteeredMessages: undefined };
    expect(mainFollowUpBridge({ ...fake.session, agent: partial }).available()).toBe(false);
    const throwing = {
      ...fake.session,
      agent: {
        ...fake.session.agent,
        get peekFollowUpQueue() {
          throw new Error("host parked");
        },
      },
    };
    expect(mainFollowUpBridge(throwing).available()).toBe(false);
    expect(mainFollowUpBridge(throwing).snapshot()).toBeUndefined();
    const noState = { ...fake.session, agent: { ...fake.session.agent, state: {} } };
    expect(mainFollowUpBridge(noState).snapshot()).toBeUndefined();
  });

  test("snapshot copies queues so later host mutations keep before-state", () => {
    const fake = fakeFollowUpHost();
    const initialFollow = { id: 1 };
    const initialDeliver = { id: 2 };
    const initialSteer = { id: 3 };
    const initialLive = { id: 4 };
    fake.followUp.push(initialFollow);
    fake.delivering.push(initialDeliver);
    fake.steering.push(initialSteer);
    fake.liveSteered.push(initialLive);
    fake.messages.push({ id: 5 });
    const bridge = mainFollowUpBridge(fake.session);
    const before = bridge.snapshot()!;
    expect(before.unclaimed).toBe(true);
    fake.followUp.push({ id: 6 });
    fake.delivering.length = 0;
    fake.steering.push({ id: 7 });
    fake.liveSteered.push({ id: 8 });
    fake.messages.push({ id: 9 });
    expect(before.followUp).toEqual([initialFollow]);
    expect(before.delivering).toEqual([initialDeliver]);
    expect(before.steering).toEqual([initialSteer]);
    expect(before.liveSteered).toEqual([initialLive]);
    expect(before.messageCount).toBe(1);
    expect(before.unclaimed).toBe(true);
  });

  test("claim owns only an exact prefix-plus-one follow-up addition", () => {
    const fake = fakeFollowUpHost();
    const manual = { id: "manual", text: "same" };
    fake.followUp.push(manual);
    const bridge = mainFollowUpBridge(fake.session);
    const before = bridge.snapshot()!;
    const added = { id: "vi", text: "same" };
    fake.followUp.push(added);
    const after = bridge.snapshot()!;
    expect(before.followUp).toEqual([manual]);
    expect(bridge.claim(before, after)).toBe(added);
    // Two ViBoard sends each claim their own object, never the identical earlier one.
    const before2 = bridge.snapshot()!;
    const second = { id: "vi2", text: "same" };
    fake.followUp.push(second);
    const claimed = bridge.claim(before2, bridge.snapshot()!);
    expect(claimed).toBe(second);
    expect(claimed).not.toBe(manual);
  });

  test("claim refuses companions, prefix changes, queue changes and host delivery", () => {
    const fresh = () => {
      const fake = fakeFollowUpHost();
      const base = { id: "base" };
      fake.followUp.push(base);
      return { fake, bridge: mainFollowUpBridge(fake.session), base };
    };
    {
      const { fake, bridge } = fresh();
      const before = bridge.snapshot()!;
      fake.followUp.push({ id: "foreign" }, { id: "vi" });
      expect(bridge.claim(before, bridge.snapshot()!)).toBeUndefined();
    }
    {
      const { fake, bridge, base } = fresh();
      const before = bridge.snapshot()!;
      fake.followUp[0] = { id: "replacement" };
      fake.followUp.push({ id: "vi" });
      expect(bridge.claim(before, bridge.snapshot()!)).toBeUndefined();
      fake.followUp[0] = base;
    }
    {
      const { fake, bridge } = fresh();
      const before = bridge.snapshot()!;
      fake.followUp.push({ id: "vi" });
      fake.steering.push({ id: "steer" });
      expect(bridge.claim(before, bridge.snapshot()!)).toBeUndefined();
    }
    {
      const { fake, bridge } = fresh();
      const before = bridge.snapshot()!;
      fake.followUp.push({ id: "vi" });
      fake.liveSteered.push({ id: "live" });
      expect(bridge.claim(before, bridge.snapshot()!)).toBeUndefined();
    }
    {
      const { fake, bridge } = fresh();
      const before = bridge.snapshot()!;
      fake.followUp.push({ id: "vi" });
      fake.messages.push({ id: "message" });
      expect(bridge.claim(before, bridge.snapshot()!)).toBeUndefined();
    }
    {
      const { fake, bridge } = fresh();
      const before = bridge.snapshot()!;
      fake.followUp.push({ id: "vi" });
      fake.delivering.push({ id: "delivering" });
      expect(bridge.claim(before, bridge.snapshot()!)).toBeUndefined();
    }
    {
      const { fake, bridge } = fresh();
      const before = bridge.snapshot()!;
      fake.followUp.push({ id: "vi" });
      fake.state.claimActive = true;
      const after = bridge.snapshot()!;
      expect(after.unclaimed).toBe(false);
      expect(bridge.claim(before, after)).toBeUndefined();
    }
  });

  test("promote moves one claimed object only and gates on delivery or an active claim", () => {
    const fake = fakeFollowUpHost();
    const manual = { id: "manual", text: "same" };
    const handle = { id: "vi", text: "same" };
    const other = { id: "other" };
    const sameTextSteer = { id: "steer", text: "same" };
    fake.followUp.push(manual, handle, other);
    fake.steering.push(sameTextSteer);
    const bridge = mainFollowUpBridge(fake.session);
    expect(bridge.canPromote()).toBe(true);
    expect(bridge.promote(handle)).toBe("promoted");
    expect(fake.moves).toEqual([{ followUp: [manual, other], promoted: [handle] }]);
    expect(fake.followUp).toEqual([manual, other]);
    expect(fake.steering).toEqual([sameTextSteer, handle]);
    expect(bridge.promote(handle)).toBe("absent");
    expect(fake.moves).toHaveLength(1);
    fake.followUp.push(handle);
    fake.delivering.push({ id: "foreign" });
    expect(bridge.canPromote()).toBe(false);
    expect(bridge.promote(handle)).toBe("unsafe");
    expect(fake.followUp).toEqual([manual, other, handle]);
    expect(fake.moves).toHaveLength(1);
    fake.delivering.length = 0;
    fake.state.claimActive = true;
    expect(bridge.canPromote()).toBe(false);
    expect(bridge.promote(handle)).toBe("unsafe");
    expect(fake.followUp).toEqual([manual, other, handle]);
    expect(fake.moves).toHaveLength(1);
  });

  test("promote refuses duplicate handles and move throws", () => {
    const fake = fakeFollowUpHost();
    const handle = { id: "dup" };
    fake.followUp.push(handle, handle);
    const bridge = mainFollowUpBridge(fake.session);
    expect(bridge.promote(handle)).toBe("unsafe");
    expect(fake.moves).toHaveLength(0);
    expect(fake.followUp).toEqual([handle, handle]);
    fake.followUp.length = 0;
    fake.followUp.push(handle);
    fake.state.failMove = true;
    expect(bridge.promote(handle)).toBe("unsafe");
    expect(fake.followUp).toEqual([handle]);
  });
});

describe("mouse capture", () => {
  test("turns tui.mouse on through the runtime override and restores it once", () => {
    const settings = Settings.isolated();
    const calls: string[] = [];
    let on = false;
    const handle = {
      get: () => on,
      override: (_settings: Settings, value: boolean) => {
        calls.push(`override:${value}`);
        on = value;
      },
      clearOverride: () => {
        calls.push("clear");
        on = false;
      },
    };
    const release = borrowMouseCapture(settings, handle);
    expect(calls).toEqual(["override:true"]);
    release();
    release();
    expect(calls).toEqual(["override:true", "clear"]);
  });

  test("leaves an already-enabled setting alone", () => {
    const settings = Settings.isolated();
    const calls: string[] = [];
    const handle = {
      get: () => true,
      override: () => calls.push("override"),
      clearOverride: () => calls.push("clear"),
    };
    borrowMouseCapture(settings, handle)();
    expect(calls).toEqual([]);
  });

  test("a throwing override leaves a release that never throws", () => {
    const settings = Settings.isolated();
    const handle = {
      get: () => false,
      override: () => {
        throw new Error("boom");
      },
      clearOverride: () => {
        throw new Error("never called");
      },
    };
    expect(() => borrowMouseCapture(settings, handle)()).not.toThrow();
  });

  test("flips the host's own handle on a live instance and puts it back", () => {
    const settings = Settings.isolated();
    expect(cfgTuiMouse.get(settings)).toBe(false);
    const release = borrowMouseCapture(settings);
    expect(cfgTuiMouse.get(settings)).toBe(true);
    release();
    expect(cfgTuiMouse.get(settings)).toBe(false);
  });
});
