import { describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { listOmpExtensionRoots } from "@oh-my-pi/pi-coding-agent/discovery/omp-extension-roots";
import { scanSkillsFromDir } from "@oh-my-pi/pi-coding-agent/discovery/helpers";

/** The repo root: the package a linked plugin install points at. */
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SKILL_FILE = join(ROOT, "skills", "viboard", "SKILL.md");

describe("agent skill", () => {
  test("the loader finds the shipped skill through the package root", async () => {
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
    expect(scan.items.map(skill => skill.name)).toEqual(["viboard"]);
    const skill = scan.items[0]!;
    expect(skill.path).toBe(SKILL_FILE);
    expect(skill.frontmatter?.name).toBe("viboard");
    expect(String(skill.frontmatter?.description ?? "").length).toBeGreaterThan(40);
    expect(skill.content.trim().length).toBeGreaterThan(0);
  });

  test("the skill frontmatter is exactly the two required keys", async () => {
    const text = await Bun.file(SKILL_FILE).text();
    const frontmatter = text.slice(text.indexOf("---") + 3, text.indexOf("\n---", 3));
    const keys = frontmatter
      .split("\n")
      .map(line => /^([a-z][a-z-]*):/.exec(line.trim())?.[1])
      .filter((key): key is string => key !== undefined);
    expect(keys).toEqual(["name", "description"]);
    expect(text).toStartWith("---\n");
    // Detail belongs in the body, not in a pile of reference files.
    expect(text.split("\n").length).toBeLessThan(500);
  });
});