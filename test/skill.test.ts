import { describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { listOmpExtensionRoots } from "@oh-my-pi/pi-coding-agent/discovery/omp-extension-roots";
import { scanSkillsFromDir } from "@oh-my-pi/pi-coding-agent/discovery/helpers";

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
