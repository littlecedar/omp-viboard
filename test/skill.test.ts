import { describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { listOmpExtensionRoots } from "@oh-my-pi/pi-coding-agent/discovery/omp-extension-roots";
import { scanSkillsFromDir } from "@oh-my-pi/pi-coding-agent/discovery/helpers";
import { parseAgent } from "@oh-my-pi/pi-coding-agent/task/agents";
import { discoverAgents, getAgent } from "@oh-my-pi/pi-coding-agent/task/discovery";

/** The repo root: the package a linked plugin install points at. */
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const VIBOARD_SKILL = join(ROOT, "skills", "viboard", "SKILL.md");
const CONTEXT_SKILL = join(ROOT, "skills", "context-control", "SKILL.md");
const SKILL_FILES = [
  { name: "viboard", path: VIBOARD_SKILL },
  { name: "context-control", path: CONTEXT_SKILL },
] as const;

describe("agent skill", () => {
  test("the loader finds the shipped skills through the package root", async () => {
    const context = {
      cwd: ROOT,
      home: ROOT,
      repoRoot: ROOT,
      extensionRoots: {
        explicit: [ROOT],
        mode: "explicit-only" as const,
        configured: [],
        configuredLevel: "user" as const,
      },
    };
    const roots = await listOmpExtensionRoots(context);
    expect(roots.map(root => root.path)).toEqual([ROOT]);
    // The same call the omp-plugins provider makes for an extension package's skills/ tree.
    const scan = await scanSkillsFromDir(context, {
      dir: join(roots[0]!.path, "skills"),
      providerId: "omp-plugins",
      level: roots[0]!.level,
      requireDescription: true,
      pluginName: roots[0]!.name,
    });
    expect(scan.warnings).toEqual([]);
    expect(scan.items.map(skill => skill.name).sort()).toEqual(["context-control", "viboard"]);
    for (const expected of SKILL_FILES) {
      const skill = scan.items.find(item => item.name === expected.name)!;
      expect(skill.path).toBe(expected.path);
      expect(skill.frontmatter?.name).toBe(expected.name);
      expect(String(skill.frontmatter?.description ?? "").length).toBeGreaterThan(40);
      expect(skill.content.trim().length).toBeGreaterThan(0);
    }
  });

  test("the skill frontmatter is exactly the two required keys", async () => {
    for (const skill of SKILL_FILES) {
      const text = await Bun.file(skill.path).text();
      const frontmatter = text.slice(text.indexOf("---") + 3, text.indexOf("\n---", 3));
      const keys = frontmatter
        .split("\n")
        .map(line => /^([a-z][a-z-]*):/.exec(line.trim())?.[1])
        .filter((key): key is string => key !== undefined);
      expect(keys).toEqual(["name", "description"]);
      expect(text).toStartWith("---\n");
      // Detail belongs in the body, not in a pile of reference files.
      expect(text.split("\n").length).toBeLessThan(500);
    }
  });

  test("the context skill carries the decision table and the stopping rules", async () => {
    const text = await Bun.file(CONTEXT_SKILL).text();
    expect(text).toContain("## Decision table");
    expect(text).toContain("## Stopping rules");
    expect(text).toContain("Never elide the same anchor twice in one turn");
    expect(text).toContain("third warning revokes");
  });
});

describe("agent definitions", () => {
  const DRAFTER = join(ROOT, "agents", "plan-drafter.md");
  const SCOUTER = join(ROOT, "agents", "plan-scouter.md");
  const READ_TOOLS = ["read", "grep", "glob", "find", "ast_grep", "web_search"];

  test("plan-drafter parses with its drafting surface, scouter-only spawns, and contract", async () => {
    const drafter = parseAgent(DRAFTER, await Bun.file(DRAFTER).text(), "project");
    expect(drafter.name).toBe("plan-drafter");
    expect(drafter.description.length).toBeGreaterThan(40);
    expect(drafter.model).toEqual(["@task"]);
    expect(drafter.thinkingLevel as string | undefined).toBe("high");
    expect(drafter.spawns).toEqual(["plan-scouter"]);
    expect(drafter.tools).toEqual([...READ_TOOLS, "write", "edit", "task"]);
    for (const tool of ["bash", "eval", "python", "lsp"]) expect(drafter.tools).not.toContain(tool);
    expect(drafter.systemPrompt).toContain("### Open questions for the operator");
    expect(drafter.systemPrompt).toContain("### Critical Files for Implementation");
    expect(drafter.systemPrompt.indexOf("### Open questions for the operator")).toBeLessThan(
      drafter.systemPrompt.indexOf("### Critical Files for Implementation"),
    );
    expect(drafter.systemPrompt).toContain("Write only `local://<slug>-plan.md`");
    expect(drafter.systemPrompt).toContain("spawn read-only `plan-scouter` children with `task`");
  });

  test("plan-scouter parses read-only with no writes, shell, spawns, or task tool", async () => {
    const scouter = parseAgent(SCOUTER, await Bun.file(SCOUTER).text(), "project");
    expect(scouter.name).toBe("plan-scouter");
    expect(scouter.description.length).toBeGreaterThan(40);
    expect(scouter.model).toEqual(["@smol"]);
    expect(scouter.thinkingLevel as string | undefined).toBe("medium");
    expect(scouter.spawns).toBeUndefined();
    expect(scouter.tools).toEqual(READ_TOOLS);
    for (const tool of ["write", "edit", "bash", "eval", "python", "task", "lsp"]) {
      expect(scouter.tools).not.toContain(tool);
    }
    expect(scouter.systemPrompt).toContain("exact `file:line` references");
    expect(scouter.systemPrompt).toContain("NEVER edit or write files");
    expect(scouter.systemPrompt).toContain("Shell tools are unavailable");
  });

  test("neither plan agent enables lsp or shell tools the plan gate cannot classify", async () => {
    // The host lsp tool exposes rename, rename_file and code_actions(apply)
    // writes, and the plan gate only classifies edit/write/ast_edit plus
    // bash/eval/python, so a plan worker must not reach lsp at all.
    for (const file of [DRAFTER, SCOUTER]) {
      const agent = parseAgent(file, await Bun.file(file).text(), "project");
      for (const tool of ["lsp", "bash", "eval", "python"]) {
        expect(agent.tools).not.toContain(tool);
      }
    }
  });

  test("the package ships agents and discoverAgents finds both definitions", async () => {
    const pkg = (await Bun.file(join(ROOT, "package.json")).json()) as { files?: string[] };
    expect(pkg.files).toContain("agents");
    const home = mkdtempSync(join(tmpdir(), "viboard-agents-"));
    try {
      const discovered = await discoverAgents(ROOT, home, {
        explicit: [ROOT],
        configured: [],
        configuredLevel: "user",
        mode: "merge",
      });
      expect(getAgent(discovered.agents, "plan-drafter")?.spawns).toEqual(["plan-scouter"]);
      expect(getAgent(discovered.agents, "plan-scouter")?.tools).toEqual(READ_TOOLS);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
