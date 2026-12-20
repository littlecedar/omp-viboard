/**
 * Lightweight same-name proxies for omp's read/bash/write/edit built-ins. A proxy delegates all
 * live metadata and approval callbacks to the native tool, normalizes operator-approved argument
 * aliases before approval and execution, and runs the native through `ctx.invokeTool`.
 */

import {
  declaredToolKeys,
  editModeLabel,
  isArgsRecord,
  normalizeBuiltinArgs,
  stripDerivedEditKeys,
  type ToolArgsResult,
} from "./tool-args";

export const BUILTIN_PROXY_TOOL_NAMES = ["read", "bash", "write", "edit"] as const;
export type BuiltinProxyToolName = (typeof BUILTIN_PROXY_TOOL_NAMES)[number];

/** Marker forwarded by `applyToolProxy` so a later install recognizes our own proxy. */
export const BUILTIN_PROXY_MARK = Symbol.for("omp-viboard.builtin-proxy");

type AnyCallback = (...args: unknown[]) => unknown;

/** Minimal structural shape of the native tool and the extension context the proxy needs. */
export interface BuiltinProxyNativeTool {
  readonly name?: unknown;
  readonly label?: unknown;
  readonly description?: unknown;
  readonly parameters?: unknown;
  readonly strict?: unknown;
  readonly loadMode?: unknown;
  readonly readsSkillUris?: unknown;
  readonly customWireName?: unknown;
  readonly customFormat?: unknown;
  readonly examples?: unknown;
  readonly docTopics?: unknown;
  readonly effect?: unknown;
  readonly approval?: unknown;
  readonly approvalCacheTargets?: unknown;
  readonly approvalTargets?: unknown;
  readonly touchedFiles?: unknown;
  readonly matcherDigest?: unknown;
  readonly matcherPaths?: unknown;
  readonly matcherEntries?: unknown;
  readonly openArgStream?: unknown;
  readonly bindApprovalTargets?: unknown;
  readonly servesToolCommandLine?: unknown;
  readonly formatApprovalDetails?: unknown;
  readonly mode?: unknown;
  readonly [key: string]: unknown;
}

export interface BuiltinProxyExecuteContext {
  invokeTool?: (params: Record<string, unknown>) => Promise<unknown>;
}

export interface BuiltinProxyDefinition {
  readonly name: string;
  readonly label: string;
  readonly description: string;
  readonly parameters: unknown;
  readonly strict: boolean;
  readonly lenientArgValidation: true;
  readonly loadMode?: unknown;
  readonly readsSkillUris?: unknown;
  readonly customWireName?: string;
  readonly customFormat?: unknown;
  readonly examples?: unknown;
  readonly effect?: unknown;
  readonly approval?: ((args: unknown, ...rest: unknown[]) => unknown) | string;
  readonly approvalCacheTargets?: (args: unknown) => unknown;
  readonly approvalTargets?: (args: unknown) => unknown;
  readonly touchedFiles?: (args: unknown) => unknown;
  readonly formatApprovalDetails?: (args: unknown) => unknown;
  readonly matcherDigest?: (args: unknown) => unknown;
  readonly matcherPaths?: (args: unknown) => unknown;
  readonly matcherEntries?: (args: unknown) => unknown;
  readonly bindApprovalTargets?: (args: unknown) => void;
  readonly docTopics?: () => unknown;
  readonly openArgStream?: (init: unknown) => unknown;
  readonly servesToolCommandLine?: (command: string) => unknown;
  readonly [key: string]: unknown;
  execute(
    toolCallId: string,
    params: unknown,
    signal?: AbortSignal,
    onUpdate?: unknown,
    ctx?: BuiltinProxyExecuteContext,
  ): Promise<unknown>;
}

/** Minimal extension API surface the installer needs. */
export interface BuiltinProxyApi {
  registerTool(tool: unknown): void;
  getActiveTools(): string[];
  setActiveTools(names: string[]): Promise<void>;
}

/** Minimal host session seam the installer feature-detects. */
export interface BuiltinProxyHost {
  getToolByName?: (name: string) => unknown;
  setToolBuiltIn?: (name: string, builtIn: boolean) => void;
  proposeHeadRefresh?: () => Promise<void>;
}

export interface InstallBuiltinProxiesOptions {
  api: BuiltinProxyApi;
  host: BuiltinProxyHost | undefined;
  /** Per-session record of tools already installed or already proxied. */
  installed?: Record<string, true>;
  /** Called once by the caller when the host seam cannot support proxies. */
  warnFallback: (detail: string) => void;
  onError?: (message: string) => void;
}

/** Whether a registry entry is one of our built-in proxies. */
export function isBuiltinProxy(tool: unknown): boolean {
  return typeof tool === "object" && tool !== null && Reflect.get(tool, BUILTIN_PROXY_MARK) === true;
}

function wrapArgCallback(
  value: unknown,
  normalize: (args: unknown) => unknown,
): ((args: unknown, ...rest: unknown[]) => unknown) | string | undefined {
  if (typeof value === "string") return value;
  if (typeof value !== "function") return undefined;
  return (args: unknown, ...rest: unknown[]) => (value as AnyCallback)(normalize(args), ...rest);
}

function wrapOptionalCallback(
  value: unknown,
  normalize: (args: unknown) => unknown,
): ((args: unknown) => unknown) | undefined {
  if (typeof value !== "function") return undefined;
  return (args: unknown) => (value as AnyCallback)(normalize(args));
}

/**
 * Install same-name proxies for every available native built-in (read/bash/write/edit, where
 * present). Captures each native before its override, drains the host registration barrier, and
 * restores built-in provenance and head rendering. Idempotent through `installed`.
 */
export async function installBuiltinProxies(options: InstallBuiltinProxiesOptions): Promise<Record<string, true>> {
  const { api, host, warnFallback, onError } = options;
  const installed = options.installed ?? {};
  if (
    host === undefined ||
    typeof host.getToolByName !== "function" ||
    typeof host.setToolBuiltIn !== "function" ||
    typeof host.proposeHeadRefresh !== "function"
  ) {
    warnFallback("local AgentSession seam missing");
    return installed;
  }
  for (const name of BUILTIN_PROXY_TOOL_NAMES) {
    if (installed[name] === true) continue;
    let native: unknown;
    try {
      native = host.getToolByName(name);
    } catch (error) {
      onError?.(`ViBoard: could not read the native ${name} tool for aliasing: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    if (native === undefined) continue;
    if (isBuiltinProxy(native)) {
      installed[name] = true;
      continue;
    }
    const proxy = createBuiltinProxy(name, native as BuiltinProxyNativeTool);
    if (proxy === undefined) {
      warnFallback(`${name} native metadata unavailable`);
      continue;
    }
    try {
      api.registerTool(proxy);
      // Draining the registration barrier keeps the replacement live before provenance is restored.
      await api.setActiveTools(api.getActiveTools());
      host.setToolBuiltIn(name, true);
      await host.proposeHeadRefresh();
      installed[name] = true;
    } catch (error) {
      onError?.(`ViBoard: could not install the ${name} argument proxy: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return installed;
}

/**
 * Build the proxy definition for one native built-in, or undefined when the native tool lacks the
 * schema or approval metadata the proxy delegates to.
 */
export function createBuiltinProxy(
  name: BuiltinProxyToolName,
  native: BuiltinProxyNativeTool | undefined,
): BuiltinProxyDefinition | undefined {
  if (!isArgsRecord(native)) return undefined;
  const initialKeys = declaredToolKeys(native);
  if (initialKeys === undefined) return undefined;
  if (native.approval === undefined) return undefined;

  const liveKeys = (): readonly string[] => declaredToolKeys(native) ?? initialKeys;
  const normalizeResult = (args: unknown): { result: ToolArgsResult; keys: readonly string[] } => {
    const keys = liveKeys();
    return {
      result: normalizeBuiltinArgs(name, args, keys, { editMode: editModeLabel(native, keys) }),
      keys,
    };
  };
  /** Canonical view for approvals, cache targets and stream matchers; raw args when normalization fails. */
  const normalizedOrRaw = (args: unknown): unknown => {
    const { result } = normalizeResult(args);
    return result.ok ? result.args : args;
  };
  const delegateMethod = (key: string): ((...args: unknown[]) => unknown) | undefined => {
    const value = Reflect.get(native, key);
    if (typeof value !== "function") return undefined;
    return (...args: unknown[]) => (value as AnyCallback).call(native, ...args);
  };

  const proxy: BuiltinProxyDefinition = {
    get name() {
      return typeof native.name === "string" ? native.name : name;
    },
    get label() {
      return typeof native.label === "string" ? native.label : name;
    },
    get description() {
      return typeof native.description === "string" ? native.description : "";
    },
    get parameters() {
      return native.parameters;
    },
    get strict() {
      return native.strict === true;
    },
    get loadMode() {
      return native.loadMode;
    },
    get readsSkillUris() {
      return native.readsSkillUris;
    },
    get customWireName() {
      return typeof native.customWireName === "string" ? native.customWireName : undefined;
    },
    get customFormat() {
      return native.customFormat;
    },
    get examples() {
      return native.examples;
    },
    get docTopics() {
      const fn = native.docTopics;
      return typeof fn === "function" ? () => (fn as AnyCallback).call(native) : undefined;
    },
    get effect() {
      return native.effect;
    },
    get approval() {
      return wrapArgCallback(native.approval, normalizedOrRaw);
    },
    get approvalCacheTargets() {
      return wrapOptionalCallback(native.approvalCacheTargets, normalizedOrRaw);
    },
    get approvalTargets() {
      return wrapOptionalCallback(native.approvalTargets, normalizedOrRaw);
    },
    get touchedFiles() {
      return wrapOptionalCallback(native.touchedFiles, normalizedOrRaw);
    },
    get formatApprovalDetails() {
      return wrapOptionalCallback(native.formatApprovalDetails, normalizedOrRaw);
    },
    get matcherDigest() {
      return wrapOptionalCallback(native.matcherDigest, normalizedOrRaw);
    },
    get matcherPaths() {
      return wrapOptionalCallback(native.matcherPaths, normalizedOrRaw);
    },
    get matcherEntries() {
      return wrapOptionalCallback(native.matcherEntries, normalizedOrRaw);
    },
    get bindApprovalTargets() {
      const fn = native.bindApprovalTargets;
      return typeof fn === "function"
        ? (args: unknown) => (fn as AnyCallback)(normalizedOrRaw(args))
        : undefined;
    },
    get openArgStream() {
      return delegateMethod("openArgStream");
    },
    get servesToolCommandLine() {
      return delegateMethod("servesToolCommandLine");
    },
    get hidden() {
      return native.hidden;
    },
    get summary() {
      return native.summary;
    },
    get deferrable() {
      return native.deferrable;
    },
    get delegationGuidance() {
      return native.delegationGuidance;
    },
    get speculation() {
      return native.speculation;
    },
    get interruptible() {
      return native.interruptible;
    },
    get handlesToolInterrupt() {
      return native.handlesToolInterrupt;
    },
    get intent() {
      return native.intent;
    },
    lenientArgValidation: true as const,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const { result, keys } = normalizeResult(params);
      if (!result.ok) return { content: [{ type: "text", text: result.reason }], isError: true };
      const execution = stripDerivedEditKeys(name, result.args, keys);
      const invoke = ctx?.invokeTool;
      if (typeof invoke !== "function") {
        return {
          content: [
            {
              type: "text",
              text: `ViBoard: ${name} alias proxy cannot delegate to the native ${name} tool because ctx.invokeTool is unavailable in this host.`,
            },
          ],
          isError: true,
        };
      }
      return await invoke(execution);
    },
  };
  Object.defineProperty(proxy, BUILTIN_PROXY_MARK, { value: true, enumerable: true, configurable: true });
  return proxy;
}
