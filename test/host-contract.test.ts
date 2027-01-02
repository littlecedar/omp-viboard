import { describe, expect, test } from "bun:test";
import type { ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import type { ToolSession } from "@oh-my-pi/pi-coding-agent/tools/registry";
import { askWorkerLabel, createWorkerToolSession, workerHostAvailable } from "../src/host";

interface FakeSession {
  sessionManager: { getCwd: () => string; getSessionFile: () => string | null | undefined };
  settings: Record<string, unknown>;
  getToolByName?: (name: string) => unknown;
}

function fakeSession(overrides: Partial<FakeSession> = {}): FakeSession {
  return {
    sessionManager: {
      getCwd: () => "/work",
      getSessionFile: () => "/tmp/session.jsonl",
    },
    settings: { marker: true },
    getToolByName: name => (name === "wait" ? { name: "wait" } : undefined),
    ...overrides,
  };
}

describe("createWorkerToolSession", () => {
  test("exposes the required ToolSession contract from the host session", () => {
    const session = fakeSession();
    const events = { emit: () => {} };
    const check: ToolSession | undefined = createWorkerToolSession(session, { hasUI: true }, events);
    expect(check).toBeDefined();
    const toolSession = check!;
    expect(toolSession.cwd).toBe("/work");
    expect(toolSession.hasUI).toBe(true);
    expect(toolSession.getSessionFile()).toBe("/tmp/session.jsonl");
    expect(toolSession.getSessionSpawns()).toBe("*");
    expect(toolSession.settings as unknown).toBe(session.settings);
    expect(toolSession.taskDepth).toBe(0);
    expect(toolSession.eventBus as unknown).toBe(events);
    expect(toolSession.subagentEventBus as unknown).toBe(events);
  });

  test("defaults hasUI to false and omits event buses when no events are passed", () => {
    const toolSession = createWorkerToolSession(fakeSession(), undefined);
    expect(toolSession).toBeDefined();
    expect(toolSession!.hasUI).toBe(false);
    expect(toolSession!.eventBus).toBeUndefined();
    expect(toolSession!.subagentEventBus).toBeUndefined();
  });

  test("getSessionFile maps null/undefined to null and passes strings through", () => {
    for (const value of [null, undefined, ""]) {
      const toolSession = createWorkerToolSession(
        fakeSession({ sessionManager: { getCwd: () => "/work", getSessionFile: () => value } }),
        { hasUI: false },
      );
      expect(toolSession).toBeDefined();
      expect(toolSession!.getSessionFile()).toBeNull();
    }
    const throwing = createWorkerToolSession(
      fakeSession({
        sessionManager: {
          getCwd: () => "/work",
          getSessionFile: () => {
            throw new Error("boom");
          },
        },
      }),
      { hasUI: false },
    );
    expect(throwing).toBeDefined();
    expect(throwing!.getSessionFile()).toBeNull();
  });

  test("returns undefined for each missing host seam", () => {
    expect(createWorkerToolSession(undefined, { hasUI: true })).toBeUndefined();
    expect(createWorkerToolSession(null, { hasUI: true })).toBeUndefined();
    expect(createWorkerToolSession({ settings: {} }, { hasUI: true })).toBeUndefined();
    expect(createWorkerToolSession({ sessionManager: null, settings: {} }, { hasUI: true })).toBeUndefined();
    expect(
      createWorkerToolSession(
        { sessionManager: { getCwd: () => "/work", getSessionFile: () => null } },
        { hasUI: true },
      ),
    ).toBeUndefined();
    expect(
      createWorkerToolSession(
        { sessionManager: { getCwd: "/work", getSessionFile: () => null }, settings: {} },
        { hasUI: true },
      ),
    ).toBeUndefined();
    expect(
      createWorkerToolSession(
        { sessionManager: { getCwd: () => "/work", getSessionFile: null }, settings: {} },
        { hasUI: true },
      ),
    ).toBeUndefined();
  });

  test("never throws when host getters or getCwd throw", () => {
    const throwingGetters = {
      get sessionManager(): never {
        throw new Error("no manager");
      },
      settings: {},
    };
    expect(createWorkerToolSession(throwingGetters, { hasUI: true })).toBeUndefined();
    const throwingCwd = fakeSession({
      sessionManager: {
        getCwd: () => {
          throw new Error("no cwd");
        },
        getSessionFile: () => null,
      },
    });
    expect(createWorkerToolSession(throwingCwd, { hasUI: true })).toBeUndefined();
  });
});

describe("askWorkerLabel", () => {
  test("resolves undefined without throwing on a bare context", async () => {
    await expect(askWorkerLabel({} as ExtensionContext, "Audit auth flow")).resolves.toBeUndefined();
  });
});

describe("workerHostAvailable", () => {
  test("is true when every seam and the wait tool are present", () => {
    expect(workerHostAvailable(fakeSession(), { hasUI: true })).toBe(true);
    expect(workerHostAvailable(fakeSession(), { hasUI: false })).toBe(true);
  });

  test("is false for each missing seam", () => {
    expect(workerHostAvailable(undefined, { hasUI: true })).toBe(false);
    expect(workerHostAvailable(fakeSession(), undefined)).toBe(false);
    expect(workerHostAvailable({ settings: {}, getToolByName: () => ({}) }, { hasUI: true })).toBe(false);
    expect(
      workerHostAvailable(
        { sessionManager: { getSessionFile: () => null }, settings: {}, getToolByName: () => ({}) },
        { hasUI: true },
      ),
    ).toBe(false);
    expect(
      workerHostAvailable(
        { sessionManager: { getCwd: () => "/work" }, settings: {}, getToolByName: () => ({}) },
        { hasUI: true },
      ),
    ).toBe(false);
    expect(
      workerHostAvailable(
        {
          sessionManager: { getCwd: () => "/work", getSessionFile: () => null },
          getToolByName: () => ({}),
        },
        { hasUI: true },
      ),
    ).toBe(false);
    expect(
      workerHostAvailable(fakeSession(), {} as unknown as { hasUI?: boolean }),
    ).toBe(false);
    expect(
      workerHostAvailable(fakeSession(), { hasUI: "yes" } as unknown as { hasUI?: boolean }),
    ).toBe(false);
    expect(
      workerHostAvailable(
        { ...fakeSession(), getToolByName: undefined },
        { hasUI: true },
      ),
    ).toBe(false);
  });

  test("is false when the wait tool is absent or the tool lookup throws", () => {
    expect(
      workerHostAvailable(
        fakeSession({ getToolByName: () => undefined }),
        { hasUI: true },
      ),
    ).toBe(false);
    expect(
      workerHostAvailable(
        fakeSession({ getToolByName: () => null }),
        { hasUI: true },
      ),
    ).toBe(false);
    expect(
      workerHostAvailable(
        fakeSession({ getToolByName: () => false }),
        { hasUI: true },
      ),
    ).toBe(false);
    expect(
      workerHostAvailable(
        fakeSession({
          getToolByName: () => {
            throw new Error("boom");
          },
        }),
        { hasUI: true },
      ),
    ).toBe(false);
  });
});
