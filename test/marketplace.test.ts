import { describe, expect, test } from "bun:test";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The repo root: the package a linked plugin install points at. */
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

describe("marketplace catalog", () => {
  test("pins the tag it names and the repository it installs from", async () => {
    const catalog = await Bun.file(join(ROOT, ".omp-plugin", "marketplace.json")).json();
    const pkg = await Bun.file(join(ROOT, "package.json")).json();

    expect(catalog.name).toBe("viboard");
    const plugins = catalog.plugins.filter((entry: { name: string }) => entry.name === "omp-viboard");
    expect(plugins).toHaveLength(1);
    const plugin = plugins[0];
    if (!plugin) throw new Error("omp-viboard missing from the marketplace catalog");
    expect(plugin.source).toMatchObject({ source: "url", url: pkg.repository.url });
    expect(plugin.source.ref).toBe(`v${plugin.version}`);
  });
});
