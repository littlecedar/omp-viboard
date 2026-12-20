import { describe, expect, test } from "bun:test";
import { toolWireSchema } from "@oh-my-pi/pi-ai/utils/schema";
import {
  createBuiltinProxy,
  installBuiltinProxies,
  isBuiltinProxy,
  type BuiltinProxyDefinition,
  type BuiltinProxyHost,
} from "../src/builtin-proxy";

interface NativeCalls {
  approval: unknown[];
  cache: unknown[];
  targets: unknown[];
  touched: unknown[];
  details: unknown[];
  digest: unknown[];
  paths: unknown[];
  bind: unknown[];
}

interface FakeNative {
  name: string;
  label: string;
  description: string;
  parameters: { toJsonSchema: () => unknown };
  strict: boolean;
  loadMode: string;
  approval?: unknown;
  approvalCacheTargets?: (args: unknown) => unknown;
  approvalTargets?: (args: unknown) => unknown;
  touchedFiles?: (args: unknown) => unknown;
  formatApprovalDetails?: (args: unknown) => unknown;
  matcherDigest?: (args: unknown) => unknown;
  matcherPaths?: (args: unknown) => unknown;
  bindApprovalTargets?: (args: unknown) => void;
  customWireName?: string;
  customFormat?: unknown;
  effect?: string;
  docTopics?: () => Record<string, string>;
  openArgStream?: (init: unknown) => unknown;
  servesToolCommandLine?: (command: string) => boolean;
  [key: string]: unknown;
}

function makeNative(
  name: string,
  properties: Record<string, unknown>,
  required: readonly string[],
  overrides: Record<string, unknown> = {},
): { native: FakeNative; calls: NativeCalls } {
  const calls: NativeCalls = {
    approval: [],
    cache: [],
    targets: [],
    touched: [],
    details: [],
    digest: [],
    paths: [],
    bind: [],
  };
  const schema = { type: "object", properties, required: [...required] };
  const native: FakeNative = {
    name,
    label: `${name} label`,
    description: `${name} description`,
    parameters: { toJsonSchema: () => schema },
    strict: true,
    loadMode: "essential",
    approval: (args: unknown) => {
      calls.approval.push(args);
      return "write";
    },
    approvalCacheTargets: (args: unknown) => {
      calls.cache.push(args);
      return ["cache:key"];
    },
    approvalTargets: (args: unknown) => {
      calls.targets.push(args);
      return ["target"];
    },
    touchedFiles: (args: unknown) => {
      calls.touched.push(args);
      return ["touched"];
    },
    formatApprovalDetails: (args: unknown) => {
      calls.details.push(args);
      return ["detail"];
    },
    matcherDigest: (args: unknown) => {
      calls.digest.push(args);
      return "digest";
    },
    matcherPaths: (args: unknown) => {
      calls.paths.push(args);
      return ["path"];
    },
    bindApprovalTargets: (args: unknown) => {
      calls.bind.push(args);
    },
    ...overrides,
  };
  return { native, calls };
}

const WRITE_PROPS = { path: { type: "string" }, content: { type: "string" } };

function writeNative(overrides: Record<string, unknown> = {}) {
  return makeNative("write", WRITE_PROPS, ["path", "content"], overrides);
}

const nativeResult = {
  content: [{ type: "text", text: "native ran" }],
  details: { diff: "--- a\n+++ b\n", bytes: 2 },
  isError: false,
};

function contextWith(invokeTool?: (params: Record<string, unknown>) => Promise<unknown>) {
  return invokeTool === undefined ? {} : { invokeTool };
}

describe("builtin proxy definition", () => {
  test("delegates live metadata, forwards custom wire metadata, and is lenient", () => {
    const { native } = makeNative(
      "edit",
      { input: { type: "string" } },
      ["input"],
      {
        customWireName: "apply_patch",
        customFormat: { syntax: "lark", definition: "start: /.+/" },
        effect: "write",
        docTopics: () => ({ main: "topic" }),
        servesToolCommandLine: () => true,
      },
    );
    const proxy = createBuiltinProxy("edit", native)!;
    expect(proxy.name).toBe("edit");
    expect(proxy.label).toBe("edit label");
    expect(proxy.description).toBe("edit description");
    expect(proxy.parameters).toBe(native.parameters);
    expect(proxy.strict).toBe(true);
    expect(proxy.loadMode).toBe("essential");
    expect(proxy.customWireName).toBe("apply_patch");
    expect(proxy.customFormat).toEqual({ syntax: "lark", definition: "start: /.+/" });
    expect(proxy.effect).toBe("write");
    expect(proxy.lenientArgValidation).toBe(true);
    expect(proxy.docTopics?.()).toEqual({ main: "topic" });
    expect(proxy.servesToolCommandLine?.("echo")).toBe(true);
    expect(isBuiltinProxy(proxy)).toBe(true);
    expect(isBuiltinProxy(native)).toBe(false);

    native.description = "changed description";
    native.label = "changed label";
    expect(proxy.description).toBe("changed description");
    expect(proxy.label).toBe("changed label");

    // Wire shape and strict flag are identical to the native tool.
    expect(toolWireSchema(proxy as never)).toEqual(toolWireSchema(native as never));
  });

  test("declines to proxy a native without schema or approval metadata", () => {
    expect(createBuiltinProxy("write", undefined)).toBeUndefined();
    const noApproval = writeNative();
    delete noApproval.native.approval;
    expect(createBuiltinProxy("write", noApproval.native)).toBeUndefined();
    const noSchema = writeNative({ parameters: {} });
    expect(createBuiltinProxy("write", noSchema.native)).toBeUndefined();
  });

  test("execute normalizes aliases once, returns the native result untouched, and never mutates params", async () => {
    const { native } = writeNative();
    const proxy = createBuiltinProxy("write", native)!;
    const invoked: Array<Record<string, unknown>> = [];
    const ctx = contextWith(async params => {
      invoked.push(params);
      return nativeResult;
    });
    const input = { file_path: "src/a.ts", contents: "hi", note: "kept" };
    const snapshot = structuredClone(input);
    const result = await proxy.execute("call-1", input, undefined, undefined, ctx);
    expect(invoked).toEqual([{ path: "src/a.ts", content: "hi", note: "kept" }]);
    expect(result).toBe(nativeResult);
    expect(nativeResult.details).toEqual({ diff: "--- a\n+++ b\n", bytes: 2 });
    expect(nativeResult.isError).toBe(false);
    expect(input).toEqual(snapshot);

    const canonical = { path: "src/b.ts", content: "bye" };
    const again = await proxy.execute("call-2", canonical, undefined, undefined, ctx);
    expect(invoked).toEqual([
      { path: "src/a.ts", content: "hi", note: "kept" },
      { path: "src/b.ts", content: "bye" },
    ]);
    expect(again).toBe(nativeResult);
  });

  test("execute returns a compact tool error for bad aliases and never invokes", async () => {
    const { native } = writeNative();
    const proxy = createBuiltinProxy("write", native)!;
    const invoked: unknown[] = [];
    const ctx = contextWith(async params => {
      invoked.push(params);
      return nativeResult;
    });
    const missing = await proxy.execute("call-1", { file_path: "src/a.ts" }, undefined, undefined, ctx);
    expect(missing).toEqual({
      content: [
        {
          type: "text",
          text: 'write: missing required argument "content". write takes: path (string, required), content (string, required).',
        },
      ],
      isError: true,
    });
    const nonObject = await proxy.execute("call-2", null, undefined, undefined, ctx);
    expect(nonObject).toMatchObject({
      isError: true,
      content: [
        {
          type: "text",
          text: "write: arguments must be an object. write takes: path (string, required), content (string, required).",
        },
      ],
    });
    expect(invoked).toEqual([]);
  });

  test("execute propagates native throws and errors cleanly without ctx.invokeTool", async () => {
    const { native } = writeNative();
    const proxy = createBuiltinProxy("write", native)!;
    const throwing = contextWith(async () => {
      throw new Error("native boom");
    });
    await expect(proxy.execute("call-1", { file_path: "a", text: "b" }, undefined, undefined, throwing)).rejects.toThrow(
      "native boom",
    );

    const missing = await proxy.execute("call-2", { file_path: "a", text: "b" }, undefined, undefined, contextWith());
    expect(missing).toMatchObject({
      isError: true,
      content: [{ type: "text", text: expect.stringMatching(/write.*ctx\.invokeTool is unavailable/) }],
    });
  });

  test("approval, cache, target, and metadata callbacks receive canonical args", async () => {
    const { native, calls } = writeNative();
    const proxy = createBuiltinProxy("write", native)!;
    const aliasArgs = { file_path: "src/a.ts", contents: "hi" };
    const canonical = { path: "src/a.ts", content: "hi" };
    const approval = proxy.approval;
    expect(typeof approval).toBe("function");
    if (typeof approval !== "function") throw new Error("approval callback was not wrapped");
    expect(approval(aliasArgs)).toBe("write");
    expect(proxy.approvalCacheTargets?.(aliasArgs)).toEqual(["cache:key"]);
    expect(proxy.approvalTargets?.(aliasArgs)).toEqual(["target"]);
    expect(proxy.touchedFiles?.(aliasArgs)).toEqual(["touched"]);
    expect(proxy.formatApprovalDetails?.(aliasArgs)).toEqual(["detail"]);
    expect(proxy.matcherDigest?.(aliasArgs)).toBe("digest");
    expect(proxy.matcherPaths?.(aliasArgs)).toEqual(["path"]);
    proxy.bindApprovalTargets?.(aliasArgs);
    expect(calls.approval).toEqual([canonical]);
    expect(calls.cache).toEqual([canonical]);
    expect(calls.targets).toEqual([canonical]);
    expect(calls.touched).toEqual([canonical]);
    expect(calls.details).toEqual([canonical]);
    expect(calls.digest).toEqual([canonical]);
    expect(calls.paths).toEqual([canonical]);
    expect(calls.bind).toEqual([canonical]);

    // A non-callable approval tier passes through unchanged.
    const tiered = writeNative({ approval: "read" });
    const tieredProxy = createBuiltinProxy("write", tiered.native)!;
    expect(tieredProxy.approval).toBe("read");

    // When aliases cannot be normalized (missing content), callbacks see the raw args.
    approval({ file_path: "src/a.ts" });
    expect(calls.approval.at(-1)).toEqual({ file_path: "src/a.ts" });
  });

  test("edit replace mode adopts aliases and delegates canonical args", async () => {
    const { native } = makeNative(
      "edit",
      {
        path: { type: "string" },
        old_string: { type: "string" },
        new_string: { type: "string" },
        replace_all: { type: "boolean" },
      },
      ["path", "old_string", "new_string"],
    );
    const proxy = createBuiltinProxy("edit", native)!;
    const invoked: Array<Record<string, unknown>> = [];
    const ctx = contextWith(async params => {
      invoked.push(params);
      return nativeResult;
    });
    await proxy.execute(
      "call-1",
      { file_path: "src/a.ts", oldText: "old", newText: "new", replaceAll: true },
      undefined,
      undefined,
      ctx,
    );
    expect(invoked).toEqual([{ path: "src/a.ts", old_string: "old", new_string: "new", replace_all: true }]);
  });

  test("edit input-only modes detect sloppy/hashline/apply_patch and strip derived path keys", async () => {
    const sloppy = makeNative("edit", { input: { type: "string" } }, ["input"], { mode: "sloppy" });
    const sloppyProxy = createBuiltinProxy("edit", sloppy.native)!;
    const sloppyCalls: Array<Record<string, unknown>> = [];
    await sloppyProxy.execute(
      "call-1",
      { patch: "@@ a", path: "src/derived.ts", paths: ["src/derived.ts"] },
      undefined,
      undefined,
      contextWith(async params => {
        sloppyCalls.push(params);
        return nativeResult;
      }),
    );
    expect(sloppyCalls).toEqual([{ input: "@@ a" }]);
    const sloppyMissing = await sloppyProxy.execute("call-2", { path: "src/derived.ts" }, undefined, undefined, contextWith(async () => nativeResult));
    expect(sloppyMissing).toMatchObject({
      isError: true,
      content: [{ type: "text", text: expect.stringContaining('(sloppy mode)') }],
    });

    const hashline = makeNative("edit", { input: { type: "string" } }, ["input"], { mode: "hashline" });
    const hashlineProxy = createBuiltinProxy("edit", hashline.native)!;
    const hashlineCalls: Array<Record<string, unknown>> = [];
    await hashlineProxy.execute(
      "call-3",
      { text: "@@ h" },
      undefined,
      undefined,
      contextWith(async params => {
        hashlineCalls.push(params);
        return nativeResult;
      }),
    );
    expect(hashlineCalls).toEqual([{ input: "@@ h" }]);
    const hashlineMissing = await hashlineProxy.execute("call-4", {}, undefined, undefined, contextWith(async () => nativeResult));
    expect(hashlineMissing).toMatchObject({
      content: [{ type: "text", text: expect.stringContaining('(hashline mode)') }],
    });

    const applyPatch = makeNative("edit", { input: { type: "string" } }, ["input"], {
      mode: "apply_patch",
      customWireName: "apply_patch",
    });
    const applyProxy = createBuiltinProxy("edit", applyPatch.native)!;
    expect(applyProxy.customWireName).toBe("apply_patch");
    const applyCalls: Array<Record<string, unknown>> = [];
    await applyProxy.execute(
      "call-5",
      { content: "@@ ap" },
      undefined,
      undefined,
      contextWith(async params => {
        applyCalls.push(params);
        return nativeResult;
      }),
    );
    expect(applyCalls).toEqual([{ input: "@@ ap" }]);
    const applyMissing = await applyProxy.execute("call-6", {}, undefined, undefined, contextWith(async () => nativeResult));
    expect(applyMissing).toMatchObject({
      content: [{ type: "text", text: expect.stringContaining('(apply_patch mode)') }],
    });
  });
});

describe("builtin proxy installer", () => {
  function fakeSessionHost(options: { omit?: string[]; active?: string[] } = {}) {
    const omitted = new Set(options.omit ?? []);
    const natives: Record<string, FakeNative> = {
      read: makeNative("read", { path: { type: "string" } }, ["path"]).native,
      bash: makeNative("bash", { command: { type: "string" }, timeout: { type: "number" } }, ["command"]).native,
      write: writeNative().native,
      edit: makeNative("edit", { input: { type: "string" } }, ["input"], { mode: "sloppy" }).native,
    };
    const registry: Record<string, unknown> = {};
    for (const [name, tool] of Object.entries(natives)) if (!omitted.has(name)) registry[name] = tool;
    const active = [...(options.active ?? ["read", "write", "edit"])];
    const registrations: string[] = [];
    const setActiveCalls: string[][] = [];
    const provenance: Array<[string, boolean]> = [];
    const refreshes: string[] = [];
    const pending: Promise<void>[] = [];
    let drained = 0;
    const host: BuiltinProxyHost = {
      getToolByName: name => {
        if (!(name in registry)) return undefined;
        return registry[name];
      },
      setToolBuiltIn: (name, builtIn) => {
        provenance.push([name, builtIn]);
      },
      proposeHeadRefresh: async () => {
        refreshes.push("refresh");
      },
    };
    const api = {
      registerTool: (tool: unknown) => {
        const name = (tool as { name: string }).name;
        registrations.push(name);
        // Emulate the host's asynchronous late registration: the registry swap lands only when the
        // barrier drains through setActiveTools.
        pending.push(
          Promise.resolve().then(() => {
            registry[name] = tool;
          }),
        );
      },
      getActiveTools: () => [...active],
      setActiveTools: async (names: string[]) => {
        drained += 1;
        setActiveCalls.push([...names]);
        await Promise.all(pending.splice(0));
        active.splice(0, active.length, ...names);
      },
    };
    return { host, api, natives, registry, active, registrations, setActiveCalls, provenance, refreshes, drained: () => drained };
  }

  test("installs same-name proxies, drains the barrier, restores provenance, and keeps inactive tools inactive", async () => {
    const harness = fakeSessionHost({ active: ["read", "write", "edit"] });
    const warnings: string[] = [];
    const installed = await installBuiltinProxies({
      api: harness.api,
      host: harness.host,
      warnFallback: detail => warnings.push(detail),
      onError: detail => warnings.push(detail),
    });
    expect(warnings).toEqual([]);
    expect(harness.registrations).toEqual(["read", "bash", "write", "edit"]);
    expect(installed).toEqual({ read: true, bash: true, write: true, edit: true });
    expect(harness.drained()).toBe(4);
    for (const call of harness.setActiveCalls) expect(call).toEqual(["read", "write", "edit"]);
    expect(harness.active).toEqual(["read", "write", "edit"]);
    expect(harness.provenance).toEqual([
      ["read", true],
      ["bash", true],
      ["write", true],
      ["edit", true],
    ]);
    expect(harness.refreshes).toHaveLength(4);
    for (const name of ["read", "bash", "write", "edit"] as const) {
      const proxy = harness.registry[name] as BuiltinProxyDefinition;
      expect(isBuiltinProxy(proxy)).toBe(true);
      expect(proxy.name).toBe(name);
      expect(proxy.lenientArgValidation).toBe(true);
      expect(proxy.parameters).toBe(harness.natives[name]!.parameters);
      expect(proxy.strict).toBe(true);
      expect(proxy.description).toBe(harness.natives[name]!.description);
      expect(toolWireSchema(proxy as never)).toEqual(toolWireSchema(harness.natives[name] as never));
    }

    // Idempotent: a second session_start sees the proxies and does nothing more.
    const again = await installBuiltinProxies({
      api: harness.api,
      host: harness.host,
      installed,
      warnFallback: detail => warnings.push(detail),
    });
    expect(again).toEqual(installed);
    expect(harness.registrations).toHaveLength(4);
    expect(harness.provenance).toHaveLength(4);
    expect(harness.refreshes).toHaveLength(4);
  });

  test("skips missing native tools without warning and marks already-proxied entries", async () => {
    const harness = fakeSessionHost({ omit: ["edit"], active: ["read", "bash", "write"] });
    const warnings: string[] = [];
    const installed = await installBuiltinProxies({
      api: harness.api,
      host: harness.host,
      warnFallback: detail => warnings.push(detail),
    });
    expect(warnings).toEqual([]);
    expect(harness.registrations).toEqual(["read", "bash", "write"]);
    expect(installed).toEqual({ read: true, bash: true, write: true });
  });

  test("missing seam warns once, installs nothing, and leaves the installed record untouched", async () => {
    const harness = fakeSessionHost();
    const warnings: string[] = [];
    const installed = await installBuiltinProxies({
      api: harness.api,
      host: undefined,
      warnFallback: detail => warnings.push(detail),
    });
    expect(warnings).toEqual(["local AgentSession seam missing"]);
    expect(installed).toEqual({});
    expect(harness.registrations).toEqual([]);

    const partialWarnings: string[] = [];
    const partial = await installBuiltinProxies({
      api: harness.api,
      host: { getToolByName: () => undefined },
      warnFallback: detail => partialWarnings.push(detail),
    });
    expect(partialWarnings).toEqual(["local AgentSession seam missing"]);
    expect(partial).toEqual({});
  });

  test("warns fallback when a present native lacks metadata and continues with the rest", async () => {
    const harness = fakeSessionHost({ active: ["read", "bash", "write", "edit"] });
    delete harness.natives.edit!.approval;
    const warnings: string[] = [];
    const errors: string[] = [];
    const installed = await installBuiltinProxies({
      api: harness.api,
      host: harness.host,
      warnFallback: detail => warnings.push(detail),
      onError: message => errors.push(message),
    });
    expect(warnings).toEqual(["edit native metadata unavailable"]);
    expect(errors).toEqual([]);
    expect(installed).toEqual({ read: true, bash: true, write: true });
    expect(isBuiltinProxy(harness.registry.edit)).toBe(false);
  });

  test("registration errors are reported and do not stop later tools", async () => {
    const harness = fakeSessionHost({ active: ["read", "bash", "write", "edit"] });
    const baseApi = harness.api;
    const api = {
      ...baseApi,
      registerTool: (tool: unknown) => {
        if ((tool as { name: string }).name === "bash") throw new Error("boom");
        baseApi.registerTool(tool);
      },
    };
    const errors: string[] = [];
    const installed = await installBuiltinProxies({
      api,
      host: harness.host,
      warnFallback: () => {},
      onError: message => errors.push(message),
    });
    expect(errors).toEqual(["ViBoard: could not install the bash argument proxy: boom"]);
    expect(installed).toEqual({ read: true, write: true, edit: true });
  });
});
