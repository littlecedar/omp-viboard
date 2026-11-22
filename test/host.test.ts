import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { judgeConfigured, readAgentNames, readPlanRoles } from "../src/host";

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
