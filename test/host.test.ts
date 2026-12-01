import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { cfgTuiMouse } from "@oh-my-pi/pi-coding-agent/modes/settings";
import { borrowMouseCapture, judgeConfigured, readAgentNames, readCompactionMap, readPlanRoles } from "../src/host";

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

describe("role cycle", () => {
  test("returns undefined without a live session for the agent id", async () => {
    expect(await readPlanRoles(process.cwd(), "no-such-agent")).toBeUndefined();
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
