/**
 * Pure argument normalization for ViBoard tools and omp's read/bash/write/edit built-ins.
 * Imports nothing: every helper is deterministic over plain objects and never mutates its input.
 */

/** Value shape a normalized argument must satisfy. */
export type ArgKind = "string" | "number" | "boolean" | "string[]" | "array" | "object" | "enum";

/** One canonical argument and the aliases operator-approved for it. */
export interface ArgFieldSpec {
  readonly name: string;
  readonly kind: ArgKind;
  readonly required?: boolean;
  readonly aliases?: readonly string[];
  readonly values?: readonly string[];
  /** Trimmed numeric strings become numbers before the type check. */
  readonly coerceNumber?: boolean;
  /** Native range keys whose shape the native tool owns; kept without a type check. */
  readonly unchecked?: boolean;
}

/** Canonical fields of one tool shape. */
export interface ToolArgSpec {
  readonly tool: string;
  readonly fields: readonly ArgFieldSpec[];
}

/** Built-in spec: read/bash/write have one shape; edit resolves a shape from the live schema. */
export interface BuiltinToolSpec {
  readonly fields: readonly ArgFieldSpec[];
  readonly editModes?: {
    readonly replace: ToolArgSpec;
    readonly patch: ToolArgSpec;
    readonly input: ToolArgSpec;
  };
}

/** Successful normalization, or a refusal ready to return from a `tool_call` hook. */
export type ToolArgsResult =
  | { readonly ok: true; readonly args: Record<string, unknown> }
  | {
      readonly ok: false;
      readonly block: true;
      readonly reason: string;
      /** Best-effort normalized view for read-only gates (absent for non-object input). */
      readonly args?: Record<string, unknown>;
    };

export type BuiltinToolName = "read" | "bash" | "write" | "edit";

export type EditArgMode = "replace" | "patch" | "input";

/** Options for {@link requireAndTypeCheck}. */
export interface TypeCheckOptions {
  readonly declaredKeys?: readonly string[];
  /** Active input-only edit mode label, e.g. `sloppy`, `hashline`, `apply_patch`. */
  readonly mode?: string;
}

export interface BuiltinNormalizeOptions {
  /** Active input-only edit mode label; callers read it from the live native edit tool. */
  readonly editMode?: string;
}

// Operator-approved broad synonyms; suspect this table first if an argument-mapping bug appears.
export const VIBOARD_ARG_SPECS: Readonly<Record<string, ToolArgSpec>> = {
  viboard_open: {
    tool: "viboard_open",
    fields: [
      { name: "title", kind: "string", required: true, aliases: ["subject", "topic", "heading"] },
      { name: "text", kind: "string", required: true, aliases: ["content", "message", "body"] },
      { name: "html", kind: "string", aliases: ["form"] },
    ],
  },
  viboard_post: {
    tool: "viboard_post",
    fields: [
      { name: "text", kind: "string", required: true, aliases: ["content", "message", "body"] },
      { name: "thread", kind: "string", aliases: ["thread_id", "threadId", "id", "tid"] },
      { name: "html", kind: "string", aliases: ["form"] },
    ],
  },
  viboard_threads: {
    tool: "viboard_threads",
    fields: [],
  },
  viboard_read: {
    tool: "viboard_read",
    fields: [{ name: "thread", kind: "string", aliases: ["thread_id", "threadId", "id", "tid"] }],
  },
  viboard_close: {
    tool: "viboard_close",
    fields: [
      { name: "thread", kind: "string", required: true, aliases: ["thread_id", "threadId", "id", "tid"] },
      { name: "answer", kind: "string", aliases: ["proposed_answer", "proposedAnswer"] },
    ],
  },
  viboard_plan: {
    tool: "viboard_plan",
    fields: [
      { name: "title", kind: "string", required: true, aliases: ["subject", "topic", "heading"] },
      { name: "text", kind: "string", required: true, aliases: ["content", "message", "body", "brief"] },
      { name: "slug", kind: "string", aliases: ["plan_slug", "planSlug"] },
    ],
  },
  viboard_propose: {
    tool: "viboard_propose",
    fields: [
      { name: "thread", kind: "string", required: true, aliases: ["thread_id", "threadId", "id", "tid"] },
      { name: "query", kind: "string[]", aliases: ["questions", "queries"] },
      { name: "text", kind: "string", aliases: ["content", "message", "body"] },
    ],
  },
  viboard_budget: {
    tool: "viboard_budget",
    fields: [
      { name: "thread", kind: "string", required: true, aliases: ["thread_id", "threadId", "id", "tid"] },
      { name: "tokens", kind: "number", aliases: ["token_budget", "tokenBudget"], coerceNumber: true },
      { name: "cost", kind: "number", aliases: ["cost_usd", "costUsd"], coerceNumber: true },
      { name: "seconds", kind: "number", aliases: ["timeout_seconds", "timeoutSeconds"], coerceNumber: true },
    ],
  },
  viboard_context: {
    tool: "viboard_context",
    fields: [
      {
        name: "action",
        kind: "enum",
        required: true,
        values: ["status", "elide", "pin", "restore", "compact"],
        aliases: ["op", "operation"],
      },
      { name: "text", kind: "string", aliases: ["content", "message"] },
      { name: "items", kind: "string[]", aliases: ["anchors"] },
      { name: "reason", kind: "string" },
      { name: "mode", kind: "string" },
      { name: "focus", kind: "string" },
    ],
  },
  viboard_spawn: {
    tool: "viboard_spawn",
    fields: [
      { name: "task", kind: "string", required: true, aliases: ["brief", "prompt"] },
      { name: "agent", kind: "string", aliases: ["kind", "definition"] },
      { name: "name", kind: "string", aliases: ["title"] },
    ],
  },
  viboard_send: {
    tool: "viboard_send",
    fields: [
      { name: "worker", kind: "string", required: true, aliases: ["id", "worker_id", "workerId"] },
      { name: "message", kind: "string", required: true, aliases: ["text", "content", "body"] },
    ],
  },
  viboard_kill: {
    tool: "viboard_kill",
    fields: [{ name: "worker", kind: "string", required: true, aliases: ["id", "worker_id", "workerId"] }],
  },
  viboard_list: {
    tool: "viboard_list",
    fields: [],
  },
};

const FILE_PATH_ALIASES = ["file_path", "filePath", "filename", "file", "absolute_path"] as const;

const READ_SPEC: ToolArgSpec = {
  tool: "read",
  fields: [
    { name: "path", kind: "string", required: true, aliases: FILE_PATH_ALIASES },
    // Range keys stay unchecked: the native read translates them and owns their own errors.
    { name: "offset", kind: "number", aliases: ["line"], unchecked: true },
    { name: "limit", kind: "number", aliases: ["max_lines"], unchecked: true },
  ],
};

const BASH_SPEC: ToolArgSpec = {
  tool: "bash",
  fields: [
    { name: "command", kind: "string", required: true, aliases: ["cmd", "script"] },
    {
      name: "timeout",
      kind: "number",
      aliases: ["timeoutSeconds", "timeout_seconds", "timeout_sec"],
      coerceNumber: true,
    },
    { name: "pty", kind: "boolean" },
    { name: "notify", kind: "string" },
    { name: "name", kind: "string" },
    { name: "ready", kind: "object" },
  ],
};

const WRITE_SPEC: ToolArgSpec = {
  tool: "write",
  fields: [
    { name: "path", kind: "string", required: true, aliases: FILE_PATH_ALIASES },
    { name: "content", kind: "string", required: true, aliases: ["contents", "text", "data"] },
  ],
};

const EDIT_REPLACE_SPEC: ToolArgSpec = {
  tool: "edit",
  fields: [
    { name: "path", kind: "string", required: true, aliases: FILE_PATH_ALIASES },
    {
      name: "old_string",
      kind: "string",
      required: true,
      aliases: ["oldText", "old_str", "old", "oldString", "old_text"],
    },
    {
      name: "new_string",
      kind: "string",
      required: true,
      aliases: ["newText", "new_str", "new", "newString", "new_text"],
    },
    { name: "replace_all", kind: "boolean", aliases: ["replaceAll"] },
  ],
};

const EDIT_PATCH_SPEC: ToolArgSpec = {
  tool: "edit",
  fields: [
    { name: "path", kind: "string", required: true, aliases: FILE_PATH_ALIASES },
    { name: "edits", kind: "array", required: true },
  ],
};

const EDIT_INPUT_SPEC: ToolArgSpec = {
  tool: "edit",
  fields: [{ name: "input", kind: "string", required: true, aliases: ["patch", "text", "content"] }],
};

// Operator-approved broad synonyms; suspect this table first if an argument-mapping bug appears.
export const BUILTIN_ARG_SPECS: Readonly<Record<BuiltinToolName, BuiltinToolSpec>> = {
  read: { fields: READ_SPEC.fields },
  bash: { fields: BASH_SPEC.fields },
  write: { fields: WRITE_SPEC.fields },
  edit: {
    fields: [],
    editModes: { replace: EDIT_REPLACE_SPEC, patch: EDIT_PATCH_SPEC, input: EDIT_INPUT_SPEC },
  },
};

const NUMERIC_STRING_RE = /^\d+(\.\d+)?$/;

/** Plain object record guard used across normalization. */
export function isArgsRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Canonical ← aliases map from a tool's field specs. */
function aliasMap(spec: ToolArgSpec): Record<string, readonly string[]> {
  const map: Record<string, readonly string[]> = {};
  for (const field of spec.fields) {
    if (field.aliases !== undefined && field.aliases.length > 0) map[field.name] = field.aliases;
  }
  return map;
}

/**
 * Move aliases onto canonical names in a fresh copy: canonical wins when it is a non-null value,
 * otherwise the first non-null alias in declared order wins; every alias key is deleted.
 */
export function aliasArgs(
  args: Readonly<Record<string, unknown>>,
  aliases: Readonly<Record<string, readonly string[]>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...args };
  for (const [canonical, names] of Object.entries(aliases)) {
    if (out[canonical] === undefined || out[canonical] === null) {
      for (const alias of names) {
        if (!Object.hasOwn(out, alias)) continue;
        const value = out[alias];
        if (value === undefined || value === null) continue;
        out[canonical] = value;
        break;
      }
    }
    for (const alias of names) delete out[alias];
  }
  return out;
}

/** Coerce trimmed numeric strings on `keys` to numbers in a fresh copy; other values stay untouched. */
export function coerceNumericStrings(
  args: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...args };
  for (const key of keys) {
    if (!Object.hasOwn(out, key)) continue;
    const value = out[key];
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (!NUMERIC_STRING_RE.test(trimmed)) continue;
    const numeric = Number(trimmed);
    if (!Number.isFinite(numeric)) continue;
    out[key] = numeric;
  }
  return out;
}

/** Type label used in expected-parameter lists and type errors. */
function kindLabel(field: ArgFieldSpec): string {
  switch (field.kind) {
    case "enum":
      return `enum ${(field.values ?? []).join("|")}`;
    case "string[]":
      return "string[]";
    default:
      return field.kind;
  }
}

/**
 * The `"<tool> takes: ..."` parameter summary. With live declared keys, the list follows them
 * (native schema order) and includes only fields the schema declares.
 */
export function formatExpectedParams(spec: ToolArgSpec, declaredKeys?: readonly string[]): string {
  const fields = new Map(spec.fields.map(field => [field.name, field]));
  const names = declaredKeys ?? spec.fields.map(field => field.name);
  if (names.length === 0) return `${spec.tool} takes: no arguments`;
  const parts = names.map(name => {
    const field = fields.get(name);
    if (field === undefined) return `${name} (optional)`;
    return `${name} (${kindLabel(field)}, ${field.required === true ? "required" : "optional"})`;
  });
  return `${spec.tool} takes: ${parts.join(", ")}`;
}

function typeMatches(field: ArgFieldSpec, value: unknown): boolean {
  switch (field.kind) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number";
    case "boolean":
      return typeof value === "boolean";
    case "string[]":
      return Array.isArray(value) && value.every(item => typeof item === "string");
    case "array":
      return Array.isArray(value);
    case "object":
      return typeof value === "object" && value !== null && !Array.isArray(value);
    case "enum":
      return typeof value === "string" && (field.values ?? []).includes(value);
  }
}

function typeErrorReason(spec: ToolArgSpec, field: ArgFieldSpec): string {
  switch (field.kind) {
    case "number":
      return `${spec.tool}: argument "${field.name}" must be a number.`;
    case "string":
      return `${spec.tool}: argument "${field.name}" must be a string.`;
    case "boolean":
      return `${spec.tool}: argument "${field.name}" must be a boolean.`;
    case "string[]":
      return `${spec.tool}: argument "${field.name}" must be an array of strings.`;
    case "array":
      return `${spec.tool}: argument "${field.name}" must be an array.`;
    case "object":
      return `${spec.tool}: argument "${field.name}" must be an object.`;
    case "enum":
      return `${spec.tool}: argument "${field.name}" must be one of ${(field.values ?? []).join(", ")}.`;
  }
}

function nonObjectResult(spec: ToolArgSpec, declaredKeys?: readonly string[]): ToolArgsResult {
  return {
    ok: false,
    block: true,
    reason: `${spec.tool}: arguments must be an object. ${formatExpectedParams(spec, declaredKeys)}.`,
  };
}

/**
 * Drop optional nulls, require required fields, then type/enum-check present values.
 * Unknown keys stay on the normalized object and are named only when a required field is missing.
 */
export function requireAndTypeCheck(
  spec: ToolArgSpec,
  args: Readonly<Record<string, unknown>>,
  options: TypeCheckOptions = {},
): ToolArgsResult {
  const out: Record<string, unknown> = { ...args };
  const missing: string[] = [];
  for (const field of spec.fields) {
    const value = out[field.name];
    if (value === undefined || value === null) {
      delete out[field.name];
      if (field.required === true) missing.push(field.name);
    }
  }
  if (missing.length > 0) {
    const declared: Record<string, true> = {};
    for (const field of spec.fields) declared[field.name] = true;
    const unknown = Object.keys(out).filter(key => declared[key] !== true);
    const missingText =
      missing.length === 1
        ? `missing required argument "${missing[0]}"`
        : `missing required arguments ${missing.map(name => `"${name}"`).join(", ")}`;
    const modeNote = options.mode === undefined ? "" : ` (${options.mode} mode)`;
    let reason = `${spec.tool}: ${missingText}${modeNote}.`;
    if (unknown.length === 1) reason += ` Unknown argument "${unknown[0]}".`;
    else if (unknown.length > 1) reason += ` Unknown arguments ${unknown.map(name => `"${name}"`).join(", ")}.`;
    reason += ` ${formatExpectedParams(spec, options.declaredKeys)}.`;
    return { ok: false, block: true, reason, args: out };
  }
  for (const field of spec.fields) {
    const value = out[field.name];
    if (value === undefined || value === null || field.unchecked === true) continue;
    if (typeMatches(field, value)) continue;
    return { ok: false, block: true, reason: typeErrorReason(spec, field), args: out };
  }
  return { ok: true, args: out };
}

/** Normalize one ViBoard tool call; every tool always has a complete spec. */
export function normalizeViboardArgs(toolName: string, args: unknown): ToolArgsResult {
  const spec = Object.hasOwn(VIBOARD_ARG_SPECS, toolName) ? VIBOARD_ARG_SPECS[toolName] : undefined;
  if (spec === undefined) return { ok: false, block: true, reason: `ViBoard: no argument rules for ${toolName}.` };
  if (!isArgsRecord(args)) return nonObjectResult(spec);
  const aliased = aliasArgs(args, aliasMap(spec));
  const numericKeys = spec.fields.filter(field => field.coerceNumber === true).map(field => field.name);
  const coerced = numericKeys.length > 0 ? coerceNumericStrings(aliased, numericKeys) : aliased;
  return requireAndTypeCheck(spec, coerced);
}

/** Pick the edit mode from live declared keys, or infer it from argument names as a fallback. */
export function resolveEditArgMode(
  args: Readonly<Record<string, unknown>>,
  declaredKeys?: readonly string[],
): EditArgMode {
  if (declaredKeys !== undefined) {
    if (declaredKeys.includes("input")) return "input";
    if (declaredKeys.includes("old_string") || declaredKeys.includes("new_string")) return "replace";
    if (declaredKeys.includes("edits")) return "patch";
  }
  const keys = Object.keys(args);
  const replaceKeys: Record<string, true> = {
    old_string: true,
    new_string: true,
    oldString: true,
    newString: true,
    oldText: true,
    newText: true,
    old_str: true,
    new_str: true,
    old_text: true,
    new_text: true,
    old: true,
    new: true,
  };
  if (keys.some(key => replaceKeys[key] === true)) return "replace";
  if (keys.includes("edits")) return "patch";
  return "input";
}

/** Resolve the active canonical spec for a built-in call. */
export function resolveBuiltinSpec(
  toolName: string,
  args: Readonly<Record<string, unknown>>,
  declaredKeys?: readonly string[],
): ToolArgSpec | undefined {
  if (toolName === "edit") {
    const modes = BUILTIN_ARG_SPECS.edit.editModes!;
    const mode = resolveEditArgMode(args, declaredKeys);
    return modes[mode];
  }
  if (!Object.hasOwn(BUILTIN_ARG_SPECS, toolName)) return undefined;
  const entry = BUILTIN_ARG_SPECS[toolName as BuiltinToolName];
  return { tool: toolName, fields: entry.fields };
}

/**
 * Normalize a built-in call against its live declared keys (the native schema's property list).
 * Edit resolves its mode-aware shape from those keys; no cross-mode synthesis happens.
 */
export function normalizeBuiltinArgs(
  toolName: string,
  args: unknown,
  declaredKeys?: readonly string[],
  options: BuiltinNormalizeOptions = {},
): ToolArgsResult {
  const empty: Record<string, unknown> = isArgsRecord(args) ? args : {};
  const spec = resolveBuiltinSpec(toolName, empty, declaredKeys);
  if (spec === undefined) return { ok: false, block: true, reason: `${toolName}: no built-in argument rules.` };
  if (!isArgsRecord(args)) return nonObjectResult(spec, declaredKeys);
  const aliased = aliasArgs(args, aliasMap(spec));
  const numericKeys = spec.fields.filter(field => field.coerceNumber === true).map(field => field.name);
  const coerced = numericKeys.length > 0 ? coerceNumericStrings(aliased, numericKeys) : aliased;
  const mode =
    toolName === "edit" && resolveEditArgMode(args, declaredKeys) === "input"
      ? (options.editMode ?? "sloppy")
      : undefined;
  return requireAndTypeCheck(spec, coerced, { declaredKeys, mode });
}

/**
 * Execution revision for an edit call: keep declared native keys only, dropping synthetic
 * undeclared `path`/`paths` that the host's event normalizer adds for input-only modes. Plan gates
 * keep the normalized view with those targets.
 */
export function stripDerivedEditKeys(
  toolName: string,
  args: Readonly<Record<string, unknown>>,
  declaredKeys?: readonly string[],
): Record<string, unknown> {
  if (toolName !== "edit" || declaredKeys === undefined) return { ...args };
  const declared: Record<string, true> = {};
  for (const key of declaredKeys) declared[key] = true;
  const out: Record<string, unknown> = {};
  let changed = false;
  for (const [key, value] of Object.entries(args)) {
    if (declared[key] === true) out[key] = value;
    else changed = true;
  }
  return changed ? out : { ...args };
}

/** Property names declared by a native tool's live schema (`parameters.toJsonSchema()`). */
export function declaredToolKeys(tool: unknown): readonly string[] | undefined {
  try {
    if (!isArgsRecord(tool)) return undefined;
    const parameters = tool.parameters;
    let schema: unknown = parameters;
    if (isArgsRecord(parameters) && typeof parameters.toJsonSchema === "function") {
      schema = (parameters.toJsonSchema as () => unknown).call(parameters);
    }
    if (!isArgsRecord(schema) || !isArgsRecord(schema.properties)) return undefined;
    return Object.keys(schema.properties);
  } catch {
    return undefined;
  }
}

/** Human label for an input-only edit mode, read from the live native tool; undefined otherwise. */
export function editModeLabel(tool: unknown, declaredKeys: readonly string[]): string | undefined {
  if (!declaredKeys.includes("input")) return undefined;
  try {
    if (!isArgsRecord(tool)) return "sloppy";
    if (tool.customWireName === "apply_patch") return "apply_patch";
    const mode = tool.mode;
    if (mode === "hashline") return "hashline";
    if (mode === "apply_patch") return "apply_patch";
    if (mode === "replace" || mode === "patch") return "magic";
    if (mode === "sloppy") return "sloppy";
    return "sloppy";
  } catch {
    return "sloppy";
  }
}
