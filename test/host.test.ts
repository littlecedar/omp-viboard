import { describe, expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { cfgTuiMouse } from "@oh-my-pi/pi-coding-agent/modes/settings";
import { AgentRegistry } from "@oh-my-pi/pi-coding-agent/registry/agent-registry";
import {
  borrowMouseCapture,
  cancelPendingColdCompaction,
  choiceJudgeVote,
  copyTextToClipboard,
  judgeConfigured,
  mainFollowUpBridge,
  probabilityJudgeVote,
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

  test("a choice vote floors the Yes score, complements a No choice, and never contradicts the verdict", () => {
    expect(choiceJudgeVote(true, 0.82)).toEqual({ verdict: true, score: 82, threshold: 60 });
    expect(choiceJudgeVote(true, 0.595)).toEqual({ verdict: false, score: 59, threshold: 60 });
    expect(choiceJudgeVote(true, 0.6)).toEqual({ verdict: true, score: 60, threshold: 60 });
    expect(choiceJudgeVote(true, 0.605)).toEqual({ verdict: true, score: 60, threshold: 60 });
    expect(choiceJudgeVote(false, 0.62)).toEqual({ verdict: false, score: 38, threshold: 60 });
    expect(choiceJudgeVote(false, 0.4)).toEqual({ verdict: false, score: 59, threshold: 60 });
    expect(choiceJudgeVote(false, 0.405)).toEqual({ verdict: false, score: 59, threshold: 60 });
    expect(choiceJudgeVote(false, 0.395)).toEqual({ verdict: false, score: 59, threshold: 60 });
  });

  test("a probability vote floors the score at the 0.6 bar and never contradicts the verdict", () => {
    expect(probabilityJudgeVote(0.71)).toEqual({ verdict: true, score: 71, threshold: 60 });
    expect(probabilityJudgeVote(0.595)).toEqual({ verdict: false, score: 59, threshold: 60 });
    expect(probabilityJudgeVote(0.6)).toEqual({ verdict: true, score: 60, threshold: 60 });
    expect(probabilityJudgeVote(0.605)).toEqual({ verdict: true, score: 60, threshold: 60 });
    expect(probabilityJudgeVote(0.38)).toEqual({ verdict: false, score: 38, threshold: 60 });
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

describe("clipboard copy", () => {
  type ProbeFields = {
    paneTty: string;
    clientTty: string;
    termFeatures: string;
    setClipboard: string;
    allowPassthrough: string;
    prefix: string;
    paneActive: string;
    windowActive: string;
  };

  function tmuxProbeOutput(overrides: Partial<ProbeFields> = {}): string {
    const fields: ProbeFields = {
      paneTty: "/dev/pts/2",
      clientTty: "/dev/pts/0",
      termFeatures: "bpaste,ccolour,clipboard,extkeys",
      setClipboard: "on",
      allowPassthrough: "off",
      prefix: "C-a",
      paneActive: "1",
      windowActive: "1",
      ...overrides,
    };
    return [
      fields.paneTty,
      fields.clientTty,
      fields.termFeatures,
      fields.setClipboard,
      fields.allowPassthrough,
      fields.prefix,
      fields.paneActive,
      fields.windowActive,
    ].join("\t");
  }

  function fakeTmuxPort(
    options: {
      probe?: TmuxClipboardProbeResult | (() => Promise<TmuxClipboardProbeResult>);
      buffer?: string | null;
      read?: (call: number) => TmuxClipboardReadResult | Promise<TmuxClipboardReadResult>;
      load?: (payload: string) => ClipboardCommandResult | Promise<ClipboardCommandResult>;
    } = {},
  ) {
    let buffer: string | null = options.buffer ?? null;
    const loads: string[] = [];
    const readCalls: number[] = [];
    const counters = { probeCalls: 0 };
    const probe = options.probe ?? { ok: true as const, output: tmuxProbeOutput() };
    const port: TmuxClipboardPort = {
      probe: async () => {
        counters.probeCalls++;
        return typeof probe === "function" ? await probe() : probe;
      },
      loadBuffer: async payload => {
        loads.push(payload);
        const result = options.load ? await options.load(payload) : ({ ok: true } as const);
        if (result.ok) buffer = payload;
        return result;
      },
      readBuffer: async () => {
        const call = readCalls.length + 1;
        readCalls.push(call);
        if (options.read) return await options.read(call);
        if (buffer === null) return { ok: false, error: "tmux show-buffer exited with code 1" };
        return { ok: true, text: buffer };
      },
    };
    return {
      port,
      loads,
      readCalls,
      counters,
      get buffer() {
        return buffer;
      },
      setBuffer(value: string | null) {
        buffer = value;
      },
    };
  }

  const tmuxEnv: Readonly<Record<string, string | undefined>> = {
    TMUX: "/tmp/tmux-1000/default,1,0",
    TMUX_PANE: "%1",
  };

  function linuxDeps(overrides: Partial<ClipboardCopyDeps> = {}): ClipboardCopyDeps {
    return {
      env: {},
      platform: "linux",
      copyHost: async () => {
        throw new Error("host clipboard should be skipped on Linux");
      },
      runCommand: async () => ({ ok: false, error: "unexpected helper call" }),
      writeTerminal: () => false,
      ...overrides,
    };
  }

  function recordingWriter(
    onWrite?: (sequence: string, path: string | undefined) => boolean | void,
  ): { writes: Array<{ sequence: string; path?: string }>; writeTerminal: (sequence: string, path?: string) => boolean } {
    const writes: Array<{ sequence: string; path?: string }> = [];
    return {
      writes,
      writeTerminal: (sequence, path) => {
        writes.push({ sequence, ...(path === undefined ? {} : { path }) });
        const outcome = onWrite?.(sequence, path);
        return outcome === undefined ? true : outcome;
      },
    };
  }

  test("osc52Sequence and wrapTmuxPassthrough build the wire sequences", () => {
    const text = "café line\nsecond";
    const osc = `\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`;
    expect(osc52Sequence(text)).toBe(osc);
    expect(wrapTmuxPassthrough(osc)).toBe(`\x1bPtmux;${osc.replaceAll("\x1b", "\x1b\x1b")}\x1b\\`);
  });

  test("parses the tmux probe state with conservative defaults", () => {
    expect(
      parseTmuxClipboardState(
        tmuxProbeOutput({
          termFeatures: "bpaste,clipboard",
          setClipboard: "external",
          allowPassthrough: "",
        }),
      ),
    ).toEqual({
      paneTty: "/dev/pts/2",
      clientAttached: true,
      clientSupportsClipboard: true,
      setClipboard: "external",
      allowPassthrough: "on",
      paneVisible: true,
      prefix: "C-a",
    });

    const degraded = parseTmuxClipboardState(
      tmuxProbeOutput({
        clientTty: "",
        termFeatures: "Ms",
        setClipboard: "bogus",
        allowPassthrough: "bogus",
        prefix: "",
        paneActive: "0",
        windowActive: "1",
      }),
    );
    expect(degraded.clientAttached).toBe(false);
    expect(degraded.clientSupportsClipboard).toBe(true);
    expect(degraded.setClipboard).toBe("off");
    expect(degraded.allowPassthrough).toBe("off");
    expect(degraded.paneVisible).toBe(false);
    expect(degraded.prefix).toBe("");

    expect(parseTmuxClipboardState("")).toEqual({
      paneTty: "",
      clientAttached: false,
      clientSupportsClipboard: false,
      setClipboard: "off",
      allowPassthrough: "on",
      paneVisible: false,
      prefix: "",
    });
  });

  test("set-clipboard on proves plain OSC 52 via the paste buffer without loading text first", async () => {
    const text = "first line\nsecond line";
    const fake = fakeTmuxPort({
      buffer: "previous",
      read: call => {
        if (call === 1) return { ok: true, text: "previous" };
        if (call === 2) return { ok: true, text: "previous" };
        return { ok: true, text };
      },
    });
    const writer = recordingWriter();
    const result = await copyTextToClipboard(
      text,
      linuxDeps({ env: tmuxEnv, tmuxClipboard: fake.port, writeTerminal: writer.writeTerminal }),
    );
    expect(result).toEqual({ ok: true, via: "tmux-clipboard" });
    expect(writer.writes).toEqual([{ sequence: osc52Sequence(text), path: "/dev/pts/2" }]);
    expect(fake.loads).toEqual([]);
    expect(fake.readCalls).toHaveLength(3);
  });

  test("set-clipboard on loads a sentinel when the paste buffer already equals the copied text", async () => {
    const text = "repeat copy";
    const ignored = fakeTmuxPort({ buffer: text });
    const ignoredWriter = recordingWriter();
    const ignoredResult = await copyTextToClipboard(
      text,
      linuxDeps({
        env: tmuxEnv,
        tmuxClipboard: ignored.port,
        writeTerminal: ignoredWriter.writeTerminal,
      }),
    );
    expect(ignoredResult.ok).toBe(false);
    expect(ignoredResult).toMatchObject({ ok: false, partial: true, tmuxBuffer: true });
    if (!ignoredResult.ok) {
      expect(ignoredResult.error).toContain("tmux OSC 52 verification failed");
      expect(ignoredResult.error).toContain("tmux set -s set-clipboard on");
      expect(ignoredResult.error).toContain("C-a ]");
    }
    expect(ignoredWriter.writes).toEqual([{ sequence: osc52Sequence(text), path: "/dev/pts/2" }]);
    expect(ignored.loads[0]).toMatch(/^viboard-clip-sentinel-/);
    expect(ignored.loads[0]).not.toBe(text);
    expect(ignored.loads.at(-1)).toBe(text);
    expect(ignored.buffer).toBe(text);
    expect(ignored.readCalls).toHaveLength(4);

    const honored = fakeTmuxPort({ buffer: text });
    const honoredWriter = recordingWriter(sequence => {
      if (sequence === osc52Sequence(text)) honored.setBuffer(text);
    });
    const honoredResult = await copyTextToClipboard(
      text,
      linuxDeps({
        env: tmuxEnv,
        tmuxClipboard: honored.port,
        writeTerminal: honoredWriter.writeTerminal,
      }),
    );
    expect(honoredResult).toEqual({ ok: true, via: "tmux-clipboard" });
    expect(honored.loads).toHaveLength(1);
    expect(honored.loads[0]).toMatch(/^viboard-clip-sentinel-/);
    expect(honored.buffer).toBe(text);
    expect(honoredWriter.writes).toEqual([{ sequence: osc52Sequence(text), path: "/dev/pts/2" }]);
  });

  test("set-clipboard on mismatch never reports tmux-clipboard and uses passthrough only when eligible", async () => {
    const text = "mismatch text";
    const passthroughFake = fakeTmuxPort({
      probe: { ok: true, output: tmuxProbeOutput({ setClipboard: "on", allowPassthrough: "on" }) },
      buffer: "previous",
      read: call => (call === 1 ? { ok: true, text: "previous" } : { ok: false, error: "show-buffer failed" }),
    });
    const passthroughWriter = recordingWriter();
    const passthroughResult = await copyTextToClipboard(
      text,
      linuxDeps({
        env: tmuxEnv,
        tmuxClipboard: passthroughFake.port,
        writeTerminal: passthroughWriter.writeTerminal,
      }),
    );
    expect(passthroughResult).toEqual({ ok: true, via: "tmux-passthrough" });
    expect(passthroughWriter.writes).toEqual([
      { sequence: osc52Sequence(text), path: "/dev/pts/2" },
      { sequence: wrapTmuxPassthrough(osc52Sequence(text)), path: "/dev/pts/2" },
    ]);
    expect(passthroughFake.loads).toEqual([text]);
    expect(passthroughFake.buffer).toBe(text);

    const blockedFake = fakeTmuxPort({
      probe: { ok: true, output: tmuxProbeOutput({ setClipboard: "on", allowPassthrough: "off" }) },
      buffer: "previous",
      read: call => (call === 1 ? { ok: true, text: "previous" } : { ok: true, text: "other" }),
    });
    const blockedWriter = recordingWriter();
    const blockedResult = await copyTextToClipboard(
      text,
      linuxDeps({
        env: tmuxEnv,
        tmuxClipboard: blockedFake.port,
        writeTerminal: blockedWriter.writeTerminal,
      }),
    );
    expect(blockedResult).toMatchObject({ ok: false, partial: true, tmuxBuffer: true });
    if (!blockedResult.ok) {
      expect(blockedResult.error).toContain("tmux OSC 52 verification failed");
      expect(blockedResult.error).toContain("allow-passthrough is off");
      expect(blockedResult.error).toContain("tmux set -s set-clipboard on");
    }
    expect(blockedWriter.writes).toEqual([{ sequence: osc52Sequence(text), path: "/dev/pts/2" }]);
    expect(blockedFake.loads).toEqual([text]);
    expect(blockedFake.buffer).toBe(text);
  });

  test("set-clipboard on without clipboard-capable client or attached client never claims success", async () => {
    const text = "no client support";
    const incapable = fakeTmuxPort({
      probe: {
        ok: true,
        output: tmuxProbeOutput({
          setClipboard: "on",
          allowPassthrough: "on",
          termFeatures: "bpaste,ccolour",
        }),
      },
      buffer: "previous",
    });
    const incapableWriter = recordingWriter();
    const incapableResult = await copyTextToClipboard(
      text,
      linuxDeps({
        env: tmuxEnv,
        tmuxClipboard: incapable.port,
        writeTerminal: incapableWriter.writeTerminal,
      }),
    );
    expect(incapableResult).toMatchObject({ ok: false, partial: true, tmuxBuffer: true });
    if (!incapableResult.ok) {
      expect(incapableResult.error).toContain("lacks clipboard support");
      expect(incapableResult.error).toContain("terminal-features");
      expect(incapableResult.error).toContain("xterm-256color:clipboard");
      expect(incapableResult.error).toContain("tmux set -s set-clipboard on");
    }
    expect(incapableWriter.writes).toEqual([]);
    expect(incapable.loads).toEqual([text]);
    expect(incapable.readCalls).toEqual([]);

    const detached = fakeTmuxPort({
      probe: {
        ok: true,
        output: tmuxProbeOutput({
          setClipboard: "on",
          allowPassthrough: "all",
          clientTty: "",
          termFeatures: "",
        }),
      },
    });
    const detachedWriter = recordingWriter();
    const detachedResult = await copyTextToClipboard(
      text,
      linuxDeps({
        env: tmuxEnv,
        tmuxClipboard: detached.port,
        writeTerminal: detachedWriter.writeTerminal,
      }),
    );
    expect(detachedResult).toMatchObject({ ok: false, partial: true, tmuxBuffer: true });
    if (!detachedResult.ok) expect(detachedResult.error).toContain("no tmux client attached");
    expect(detachedWriter.writes).toEqual([]);
    expect(detached.loads).toEqual([text]);
    expect(detached.readCalls).toEqual([]);
  });

  test("external set-clipboard uses DCS passthrough only when allowed and the pane is visible", async () => {
    const text = "passthrough text";
    const visible = fakeTmuxPort({
      probe: { ok: true, output: tmuxProbeOutput({ setClipboard: "external", allowPassthrough: "on" }) },
    });
    const visibleWriter = recordingWriter();
    const visibleResult = await copyTextToClipboard(
      text,
      linuxDeps({ env: tmuxEnv, tmuxClipboard: visible.port, writeTerminal: visibleWriter.writeTerminal }),
    );
    expect(visibleResult).toEqual({ ok: true, via: "tmux-passthrough" });
    expect(visibleWriter.writes).toEqual([
      { sequence: wrapTmuxPassthrough(osc52Sequence(text)), path: "/dev/pts/2" },
    ]);
    expect(visible.loads).toEqual([text]);
    expect(visible.buffer).toBe(text);
    expect(visible.readCalls).toEqual([]);

    const invisible = fakeTmuxPort({
      probe: {
        ok: true,
        output: tmuxProbeOutput({
          setClipboard: "external",
          allowPassthrough: "on",
          paneActive: "0",
        }),
      },
    });
    const invisibleWriter = recordingWriter();
    const invisibleResult = await copyTextToClipboard(
      text,
      linuxDeps({ env: tmuxEnv, tmuxClipboard: invisible.port, writeTerminal: invisibleWriter.writeTerminal }),
    );
    expect(invisibleResult).toMatchObject({ ok: false, partial: true, tmuxBuffer: true });
    if (!invisibleResult.ok) {
      expect(invisibleResult.error).toContain("pane is not visible");
      expect(invisibleResult.error).toContain("C-a ]");
      expect(invisibleResult.error).toContain("tmux set -s set-clipboard on");
    }
    expect(invisibleWriter.writes).toEqual([]);
    expect(invisible.loads).toEqual([text]);
    expect(invisible.readCalls).toEqual([]);

    const allInvisible = fakeTmuxPort({
      probe: {
        ok: true,
        output: tmuxProbeOutput({
          setClipboard: "external",
          allowPassthrough: "all",
          paneActive: "0",
          windowActive: "0",
        }),
      },
    });
    const allWriter = recordingWriter();
    const allResult = await copyTextToClipboard(
      text,
      linuxDeps({ env: tmuxEnv, tmuxClipboard: allInvisible.port, writeTerminal: allWriter.writeTerminal }),
    );
    expect(allResult).toEqual({ ok: true, via: "tmux-passthrough" });
    expect(allWriter.writes).toEqual([
      { sequence: wrapTmuxPassthrough(osc52Sequence(text)), path: "/dev/pts/2" },
    ]);
    expect(allInvisible.loads).toEqual([text]);
  });

  test("default external set-clipboard with allow-passthrough off keeps only the tmux paste buffer", async () => {
    const text = "default tmux";
    const fake = fakeTmuxPort({
      probe: { ok: true, output: tmuxProbeOutput({ setClipboard: "external", allowPassthrough: "off" }) },
    });
    const writer = recordingWriter();
    const result = await copyTextToClipboard(
      text,
      linuxDeps({ env: tmuxEnv, tmuxClipboard: fake.port, writeTerminal: writer.writeTerminal }),
    );
    expect(result).toMatchObject({ ok: false, partial: true, tmuxBuffer: true });
    if (!result.ok) {
      expect(result.error).toContain("tmux blocks clipboard forwarding");
      expect(result.error).toContain("allow-passthrough is off");
      expect(result.error).toContain("text is in the tmux paste buffer");
      expect(result.error).toContain("press C-a ]");
      expect(result.error).toContain("tmux set -s set-clipboard on");
    }
    expect(writer.writes).toEqual([]);
    expect(fake.loads).toEqual([text]);
    expect(fake.readCalls).toEqual([]);

    const noPrefix = fakeTmuxPort({
      probe: {
        ok: true,
        output: tmuxProbeOutput({
          setClipboard: "external",
          allowPassthrough: "off",
          prefix: "",
        }),
      },
    });
    const noPrefixResult = await copyTextToClipboard(
      text,
      linuxDeps({ env: tmuxEnv, tmuxClipboard: noPrefix.port, writeTerminal: () => false }),
    );
    expect(noPrefixResult.ok).toBe(false);
    if (!noPrefixResult.ok) expect(noPrefixResult.error).toContain("press prefix + ]");
  });

  test("probe failure writes no tty sequence and degrades to the paste buffer", async () => {
    const text = "probe failed";
    const failedProbe = fakeTmuxPort({
      probe: { ok: false, error: "tmux not running" },
    });
    const failedWriter = recordingWriter();
    const failedResult = await copyTextToClipboard(
      text,
      linuxDeps({ env: tmuxEnv, tmuxClipboard: failedProbe.port, writeTerminal: failedWriter.writeTerminal }),
    );
    expect(failedResult).toMatchObject({ ok: false, partial: true, tmuxBuffer: true });
    if (!failedResult.ok) {
      expect(failedResult.error).toContain("tmux probe failed");
      expect(failedResult.error).toContain("tmux not running");
      expect(failedResult.error).toContain("press prefix + ]");
      expect(failedResult.error).toContain("tmux set -s set-clipboard on");
    }
    expect(failedWriter.writes).toEqual([]);
    expect(failedProbe.loads).toEqual([text]);
    expect(failedProbe.readCalls).toEqual([]);

    const throwingProbe = fakeTmuxPort({
      probe: async () => {
        throw new Error("probe boom");
      },
    });
    const thrownResult = await copyTextToClipboard(
      text,
      linuxDeps({ env: tmuxEnv, tmuxClipboard: throwingProbe.port, writeTerminal: () => true }),
    );
    expect(thrownResult).toMatchObject({ ok: false, partial: true, tmuxBuffer: true });
    if (!thrownResult.ok) expect(thrownResult.error).toContain("probe boom");

    const loadFails = fakeTmuxPort({
      probe: { ok: false, error: "tmux not running" },
      load: () => ({ ok: false, error: "load failed" }),
    });
    const loadFailedResult = await copyTextToClipboard(
      text,
      linuxDeps({ env: tmuxEnv, tmuxClipboard: loadFails.port, writeTerminal: () => true }),
    );
    expect(loadFailedResult).toMatchObject({ ok: false, partial: true, tmuxBuffer: false });
    if (!loadFailedResult.ok) {
      expect(loadFailedResult.error).toContain("tmux paste buffer load failed");
      expect(loadFailedResult.error).toContain("could not be loaded");
    }
  });

  test("local GUI tools are authoritative outside SSH and ignored over SSH", async () => {
    const waylandCalls: Array<{ command: readonly string[]; input: string }> = [];
    let waylandHostCalls = 0;
    const wayland = await copyTextToClipboard("wayland text", {
      env: { WAYLAND_DISPLAY: "wayland-0", DISPLAY: ":0" },
      platform: "linux",
      copyHost: async () => {
        waylandHostCalls++;
      },
      runCommand: async (command, input) => {
        waylandCalls.push({ command: [...command], input });
        return { ok: true };
      },
      writeTerminal: () => false,
    });
    expect(wayland).toEqual({ ok: true, via: "gui" });
    expect(waylandCalls).toEqual([{ command: ["wl-copy"], input: "wayland text" }]);
    expect(waylandHostCalls).toBe(0);

    const x11Calls: string[][] = [];
    const x11 = await copyTextToClipboard("x11 text", {
      env: { DISPLAY: ":0" },
      platform: "linux",
      copyHost: async () => {
        throw new Error("host failed");
      },
      runCommand: async command => {
        x11Calls.push([...command]);
        if (command[0] === "xclip") return { ok: false, error: "xclip unavailable" };
        return { ok: true };
      },
      writeTerminal: () => false,
    });
    expect(x11).toEqual({ ok: true, via: "gui" });
    expect(x11Calls).toEqual([
      ["xclip", "-selection", "clipboard"],
      ["xsel", "-b"],
    ]);

    // Local GUI under blocked tmux wins without probing or writing any tmux sequence.
    const blockedTmux = fakeTmuxPort({
      probe: { ok: true, output: tmuxProbeOutput({ setClipboard: "external", allowPassthrough: "off" }) },
    });
    const guiUnderTmuxWriter = recordingWriter();
    const guiUnderTmux = await copyTextToClipboard("local gui under tmux", {
      env: { ...tmuxEnv, WAYLAND_DISPLAY: "wayland-0" },
      platform: "linux",
      copyHost: async () => {
        throw new Error("host failed");
      },
      runCommand: async command => {
        expect(command).toEqual(["wl-copy"]);
        return { ok: true };
      },
      tmuxClipboard: blockedTmux.port,
      writeTerminal: guiUnderTmuxWriter.writeTerminal,
    });
    expect(guiUnderTmux).toEqual({ ok: true, via: "gui" });
    expect(blockedTmux.counters.probeCalls).toBe(0);
    expect(blockedTmux.loads).toEqual([]);
    expect(guiUnderTmuxWriter.writes).toEqual([]);

    // SSH with a forwarded DISPLAY must not call xclip/xsel or trust them.
    const sshCalls: string[][] = [];
    const sshWrites: string[] = [];
    const sshResult = await copyTextToClipboard("ssh text", {
      env: { SSH_CONNECTION: "10.0.0.2 51000 10.0.0.1 22", DISPLAY: ":0" },
      platform: "linux",
      copyHost: async () => {
        throw new Error("host should be skipped");
      },
      runCommand: async command => {
        sshCalls.push([...command]);
        return { ok: true };
      },
      writeTerminal: sequence => {
        sshWrites.push(sequence);
        return true;
      },
    });
    expect(sshResult).toEqual({ ok: true, via: "terminal" });
    expect(sshCalls).toEqual([]);
    expect(sshWrites).toEqual([osc52Sequence("ssh text")]);

    const sshFailed = await copyTextToClipboard("ssh text", {
      env: { SSH_CONNECTION: "10.0.0.2 51000 10.0.0.1 22", DISPLAY: ":0" },
      platform: "linux",
      copyHost: async () => {
        throw new Error("host should be skipped");
      },
      runCommand: async command => {
        sshCalls.push([...command]);
        return { ok: true };
      },
      writeTerminal: () => false,
    });
    expect(sshFailed.ok).toBe(false);
    if (!sshFailed.ok) {
      expect(sshFailed.error).toContain("terminal: no writable terminal for OSC 52");
      expect(sshFailed.error).not.toContain("xclip");
      expect(sshFailed.error).not.toContain("host clipboard");
    }
    expect(sshCalls).toEqual([]);
  });

  test("non-tmux terminals receive plain OSC 52 through the terminal chain", async () => {
    const text = "café line\nsecond";
    const writer = recordingWriter();
    const result = await copyTextToClipboard(
      text,
      linuxDeps({ env: {}, writeTerminal: writer.writeTerminal }),
    );
    expect(result).toEqual({ ok: true, via: "terminal" });
    expect(writer.writes).toEqual([{ sequence: osc52Sequence(text) }]);
  });

  test("non-Linux host success is authoritative while Linux skips the host util", async () => {
    const text = "host text";
    const hostTexts: string[] = [];
    const hostWriter = recordingWriter();
    const host = await copyTextToClipboard(text, {
      env: {},
      platform: "darwin",
      copyHost: async value => {
        hostTexts.push(value);
      },
      writeTerminal: hostWriter.writeTerminal,
    });
    expect(host).toEqual({ ok: true, via: "host" });
    expect(hostTexts).toEqual([text]);
    expect(hostWriter.writes).toEqual([]);

    const winHost = await copyTextToClipboard(text, {
      env: {},
      platform: "win32",
      copyHost: async () => {},
      writeTerminal: () => false,
    });
    expect(winHost).toEqual({ ok: true, via: "host" });

    let linuxHostCalls = 0;
    const linuxHostOnly = await copyTextToClipboard(text, {
      env: {},
      platform: "linux",
      copyHost: async () => {
        linuxHostCalls++;
      },
      writeTerminal: () => false,
    });
    expect(linuxHostCalls).toBe(0);
    expect(linuxHostOnly.ok).toBe(false);
    if (!linuxHostOnly.ok) {
      expect(linuxHostOnly.partial).toBeUndefined();
      expect(linuxHostOnly.error).toBe("terminal: no writable terminal for OSC 52");
    }
  });

  test("joins channel errors and never throws", async () => {
    const joined = await copyTextToClipboard("secret", {
      env: { DISPLAY: ":0" },
      platform: "linux",
      copyHost: async () => {
        throw new Error("host failed");
      },
      runCommand: async command => {
        if (command[0] === "xclip") return { ok: false, error: "xclip unavailable" };
        throw new Error("spawn boom");
      },
      writeTerminal: () => {
        throw new Error("tty boom");
      },
    });
    expect(joined.ok).toBe(false);
    if (!joined.ok) {
      expect(joined.partial).toBeUndefined();
      expect(joined.error).toContain("xclip unavailable");
      expect(joined.error).toContain("spawn boom");
      expect(joined.error).toContain("tty boom");
    }

    const hostFailure = await copyTextToClipboard("secret", {
      env: {},
      platform: "darwin",
      copyHost: async () => {
        throw new Error("host failed");
      },
      writeTerminal: () => false,
    });
    expect(hostFailure.ok).toBe(false);
    if (!hostFailure.ok) {
      expect(hostFailure.error).toContain("host clipboard: host failed");
      expect(hostFailure.error).toContain("terminal: no writable terminal for OSC 52");
    }
  });

  test("writeClipboardSequence with a target path writes only that device and never throws", async () => {
    const sequence = osc52Sequence("café payload\nsecond");
    expect(writeClipboardSequence(sequence, "")).toBe(false);
    expect(writeClipboardSequence(sequence, "/dev/null")).toBe(true);
    if (existsSync("/dev/full")) expect(writeClipboardSequence(sequence, "/dev/full")).toBe(false);

    const dir = await tempDir();
    try {
      const missing = join(dir, "missing-tty");
      expect(writeClipboardSequence(sequence, missing)).toBe(false);

      const regular = join(dir, "not-a-tty");
      await writeFile(regular, "keep");
      // A regular file is rejected as a device path and receives no fallback bytes.
      expect(writeClipboardSequence(sequence, regular)).toBe(false);
      expect(await readFile(regular, "utf8")).toBe("keep");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("runClipboardCommand exercises the production subprocess path", async () => {
    const ok = await runClipboardCommand(
      [process.execPath, "-e", "process.stdin.on('data', () => {});"],
      "clipboard payload",
      2_000,
    );
    expect(ok).toEqual({ ok: true });

    const nonzero = await runClipboardCommand([process.execPath, "-e", "process.exit(3);"], "", 2_000);
    expect(nonzero.ok).toBe(false);
    if (!nonzero.ok) expect(nonzero.error).toContain("code 3");

    const missing = await runClipboardCommand(["viboard-clipboard-missing-tool-7f3a"], "payload", 2_000);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error).toContain("viboard-clipboard-missing-tool-7f3a");
  });

  test("runClipboardCommand times out a long-running command", async () => {
    // Real child-process sleep on purpose: fake timers cannot drive spawn's timeout option.
    const started = Date.now();
    const result = await runClipboardCommand(
      [process.execPath, "-e", "setTimeout(() => {}, 10000);"],
      "",
      150,
    );
    const elapsed = Date.now() - started;

    expect(result.ok).toBe(false);
    expect(elapsed).toBeLessThan(2_000);
    if (!result.ok) expect(result.error).toContain(process.execPath);
  });
});
