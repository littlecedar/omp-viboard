import { describe, expect, test } from "bun:test";
import {
  BUILTIN_ARG_SPECS,
  VIBOARD_ARG_SPECS,
  aliasArgs,
  coerceNumericStrings,
  declaredToolKeys,
  editModeLabel,
  formatExpectedParams,
  normalizeBuiltinArgs,
  normalizeViboardArgs,
  requireAndTypeCheck,
  stripDerivedEditKeys,
  type ToolArgsResult,
} from "../src/tool-args";

const okArgs = (result: ToolArgsResult): Record<string, unknown> => {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.reason);
  return result.args;
};

describe("ViBoard argument aliases", () => {
  test("adopts the full operator-approved alias table", () => {
    expect(okArgs(normalizeViboardArgs("viboard_open", { subject: "Topic", content: "Body", form: "<form></form>" }))).toEqual({
      title: "Topic",
      text: "Body",
      html: "<form></form>",
    });
    expect(okArgs(normalizeViboardArgs("viboard_open", { topic: "T", message: "M" }))).toEqual({ title: "T", text: "M" });
    expect(okArgs(normalizeViboardArgs("viboard_open", { heading: "H", body: "B" }))).toEqual({ title: "H", text: "B" });
    expect(okArgs(normalizeViboardArgs("viboard_post", { message: "Hi", thread_id: "t1", form: "<form></form>" }))).toEqual({
      text: "Hi",
      thread: "t1",
      html: "<form></form>",
    });
    expect(okArgs(normalizeViboardArgs("viboard_post", { body: "B", threadId: "t2" }))).toEqual({ text: "B", thread: "t2" });
    expect(okArgs(normalizeViboardArgs("viboard_post", { content: "C", id: "t3" }))).toEqual({ text: "C", thread: "t3" });
    expect(okArgs(normalizeViboardArgs("viboard_post", { text: "T", tid: "t4" }))).toEqual({ text: "T", thread: "t4" });
    expect(okArgs(normalizeViboardArgs("viboard_read", { tid: "t1" }))).toEqual({ thread: "t1" });
    expect(okArgs(normalizeViboardArgs("viboard_close", { thread_id: "t9" }))).toEqual({ thread: "t9" });
    expect(okArgs(normalizeViboardArgs("viboard_close", { id: "t9", proposed_answer: "yes" }))).toEqual({
      thread: "t9",
      answer: "yes",
    });
    expect(okArgs(normalizeViboardArgs("viboard_close", { thread: "t9", answer: "canon", proposedAnswer: "alias" }))).toEqual({
      thread: "t9",
      answer: "canon",
    });
    expect(
      okArgs(normalizeViboardArgs("viboard_plan", { heading: "Plan", brief: "Brief text", plan_slug: "slug-1" })),
    ).toEqual({ title: "Plan", text: "Brief text", slug: "slug-1" });
    expect(okArgs(normalizeViboardArgs("viboard_plan", { subject: "P", content: "C", planSlug: "s2" }))).toEqual({
      title: "P",
      text: "C",
      slug: "s2",
    });
    expect(
      okArgs(normalizeViboardArgs("viboard_propose", { id: "t1", questions: ["Q1"], body: "Plan" })),
    ).toEqual({ thread: "t1", query: ["Q1"], text: "Plan" });
    expect(okArgs(normalizeViboardArgs("viboard_propose", { threadId: "t1", queries: ["Q2"] }))).toEqual({
      thread: "t1",
      query: ["Q2"],
    });
    expect(
      okArgs(
        normalizeViboardArgs("viboard_budget", {
          tid: "t1",
          token_budget: "1000",
          costUsd: "1.25",
          timeout_seconds: "60",
        }),
      ),
    ).toEqual({ thread: "t1", tokens: 1000, cost: 1.25, seconds: 60 });
    expect(
      okArgs(
        normalizeViboardArgs("viboard_budget", {
          thread: "t1",
          tokenBudget: 10,
          cost_usd: "2",
          timeoutSeconds: "30",
        }),
      ),
    ).toEqual({ thread: "t1", tokens: 10, cost: 2, seconds: 30 });
    expect(
      okArgs(
        normalizeViboardArgs("viboard_context", {
          operation: "elide",
          message: "note",
          anchors: ["call:1", "msg:2"],
          reason: "why",
          mode: "remote",
          focus: "keep",
        }),
      ),
    ).toEqual({
      action: "elide",
      text: "note",
      items: ["call:1", "msg:2"],
      reason: "why",
      mode: "remote",
      focus: "keep",
    });
    expect(okArgs(normalizeViboardArgs("viboard_context", { op: "pin", content: "fact" }))).toEqual({
      action: "pin",
      text: "fact",
    });
    expect(okArgs(normalizeViboardArgs("viboard_context", { action: "status" }))).toEqual({ action: "status" });
    expect(okArgs(normalizeViboardArgs("viboard_threads", {}))).toEqual({});
    expect(okArgs(normalizeViboardArgs("viboard_spawn", { brief: "Do it", kind: "sonic", title: "Builder" }))).toEqual({
      task: "Do it",
      agent: "sonic",
      name: "Builder",
    });
    expect(okArgs(normalizeViboardArgs("viboard_spawn", { prompt: "P", definition: "task" }))).toEqual({
      task: "P",
      agent: "task",
    });
    expect(okArgs(normalizeViboardArgs("viboard_send", { worker_id: "run-1", body: "hello" }))).toEqual({
      worker: "run-1",
      message: "hello",
    });
    expect(okArgs(normalizeViboardArgs("viboard_kill", { id: "run-1" }))).toEqual({ worker: "run-1" });
    expect(okArgs(normalizeViboardArgs("viboard_list", {}))).toEqual({});
    for (const name of Object.keys(VIBOARD_ARG_SPECS)) expect(VIBOARD_ARG_SPECS[name]!.tool).toBe(name);
  });

  test("canonical wins and every alias key is deleted", () => {
    expect(okArgs(normalizeViboardArgs("viboard_post", { text: "canon", message: "alias", content: "other" }))).toEqual({
      text: "canon",
    });
    expect(okArgs(normalizeViboardArgs("viboard_close", { thread: "canon", id: "alias", tid: "other" }))).toEqual({
      thread: "canon",
    });
    expect(okArgs(normalizeViboardArgs("viboard_open", { title: "Canon", subject: "Alias", text: "T" }))).toEqual({
      title: "Canon",
      text: "T",
    });
  });

  test("alias priority follows declared order and skips null aliases", () => {
    expect(okArgs(normalizeViboardArgs("viboard_open", { content: "first", message: "second", body: "third", title: "T" }))).toEqual({
      title: "T",
      text: "first",
    });
    expect(okArgs(normalizeViboardArgs("viboard_post", { content: null, message: "second", body: "third" }))).toEqual({
      text: "second",
    });
    expect(okArgs(normalizeViboardArgs("viboard_close", { thread_id: null, threadId: "second", id: "third" }))).toEqual({
      thread: "second",
    });
  });

  test("unknown keys stay on success and are named only in missing-required errors", () => {
    expect(okArgs(normalizeViboardArgs("viboard_post", { text: "Hi", channel: "general" }))).toEqual({
      text: "Hi",
      channel: "general",
    });
    expect(normalizeViboardArgs("viboard_post", { channel: "general" })).toEqual({
      ok: false,
      block: true,
      reason:
        'viboard_post: missing required argument "text". Unknown argument "channel". viboard_post takes: text (string, required), thread (string, optional), html (string, optional).',
      args: { channel: "general" },
    });
    expect(normalizeViboardArgs("viboard_close", {})).toEqual({
      ok: false,
      block: true,
      reason:
        'viboard_close: missing required argument "thread". viboard_close takes: thread (string, required), answer (string, optional).',
      args: {},
    });
    expect(normalizeViboardArgs("viboard_post", { a: 1, b: 2 })).toMatchObject({
      block: true,
      reason: expect.stringContaining('Unknown arguments "a", "b".'),
    });
    expect(normalizeViboardArgs("viboard_spawn", {})).toEqual({
      ok: false,
      block: true,
      reason:
        'viboard_spawn: missing required argument "task". viboard_spawn takes: task (string, required), agent (string, optional), name (string, optional).',
      args: {},
    });
    expect(normalizeViboardArgs("viboard_send", { worker: "run-1" })).toEqual({
      ok: false,
      block: true,
      reason:
        'viboard_send: missing required argument "message". viboard_send takes: worker (string, required), message (string, required).',
      args: { worker: "run-1" },
    });
  });

  test("drops optional nulls, treats required null as missing, and never mutates input", () => {
    const input = { text: "Hi", thread: null, html: null, channel: "general" };
    const snapshot = structuredClone(input);
    expect(okArgs(normalizeViboardArgs("viboard_post", input))).toEqual({ text: "Hi", channel: "general" });
    expect(input).toEqual(snapshot);
    expect(normalizeViboardArgs("viboard_close", { thread: null })).toMatchObject({ block: true, reason: expect.stringContaining('missing required argument "thread"') });
    expect(okArgs(normalizeViboardArgs("viboard_read", { thread: null }))).toEqual({});
    expect(okArgs(normalizeViboardArgs("viboard_read", {}))).toEqual({});
  });

  test("normalization is idempotent", () => {
    const once = okArgs(
      normalizeViboardArgs("viboard_budget", { thread_id: "t1", token_budget: "42", cost_usd: null, extra: "kept" }),
    );
    expect(okArgs(normalizeViboardArgs("viboard_budget", once))).toEqual(once);
    expect(once).toEqual({ thread: "t1", tokens: 42, extra: "kept" });
  });

  test("coerces numeric strings and rejects bad types, enums, and non-objects", () => {
    expect(normalizeViboardArgs("viboard_budget", { thread: "t1", tokens: "abc" })).toEqual({
      ok: false,
      block: true,
      reason: 'viboard_budget: argument "tokens" must be a number.',
      args: { thread: "t1", tokens: "abc" },
    });
    expect(normalizeViboardArgs("viboard_budget", { thread: "t1", tokens: "-5" })).toMatchObject({
      block: true,
      reason: 'viboard_budget: argument "tokens" must be a number.',
    });
    expect(normalizeViboardArgs("viboard_budget", { thread: "t1", cost: " 1.5 " })).toMatchObject({
      ok: true,
      args: { thread: "t1", cost: 1.5 },
    });
    expect(normalizeViboardArgs("viboard_budget", { thread: 7 })).toMatchObject({
      block: true,
      reason: 'viboard_budget: argument "thread" must be a string.',
    });
    expect(normalizeViboardArgs("viboard_context", { action: "bogus" })).toMatchObject({
      block: true,
      reason: 'viboard_context: argument "action" must be one of status, elide, pin, restore, compact.',
    });
    expect(normalizeViboardArgs("viboard_propose", { thread: "t1", query: ["ok", 2] })).toMatchObject({
      block: true,
      reason: 'viboard_propose: argument "query" must be an array of strings.',
    });
    expect(normalizeViboardArgs("viboard_open", { title: "T", text: 3 })).toMatchObject({
      block: true,
      reason: 'viboard_open: argument "text" must be a string.',
    });
    for (const bad of [null, undefined, [], "text", 4]) {
      expect(normalizeViboardArgs("viboard_close", bad)).toEqual({
        ok: false,
        block: true,
        reason:
          "viboard_close: arguments must be an object. viboard_close takes: thread (string, required), answer (string, optional).",
      });
    }
    expect(normalizeViboardArgs("viboard_missing", {})).toEqual({
      ok: false,
      block: true,
      reason: "ViBoard: no argument rules for viboard_missing.",
    });
  });
});

describe("exported helpers", () => {
  test("aliasArgs moves values without mutating and deletes aliases", () => {
    const input = { thread_id: "t1", id: "t2", extra: 1 };
    expect(aliasArgs(input, { thread: ["thread_id", "id"] })).toEqual({ thread: "t1", extra: 1 });
    expect(input).toEqual({ thread_id: "t1", id: "t2", extra: 1 });
    expect(aliasArgs({ thread: null, id: "t2" }, { thread: ["thread_id", "id"] })).toEqual({ thread: "t2" });
    expect(aliasArgs({ thread: "canon", id: "t2" }, { thread: ["thread_id", "id"] })).toEqual({ thread: "canon" });
  });

  test("coerceNumericStrings trims only non-negative decimal strings and leaves input alone", () => {
    const input = { a: " 5 ", b: "1.5", c: "-2", d: "abc", e: 3, f: null };
    const out = coerceNumericStrings(input, ["a", "b", "c", "d", "e", "f", "missing"]);
    expect(out).toEqual({ a: 5, b: 1.5, c: "-2", d: "abc", e: 3, f: null });
    expect(input).toEqual({ a: " 5 ", b: "1.5", c: "-2", d: "abc", e: 3, f: null });
  });

  test("requireAndTypeCheck enforces required fields and checks against a spec", () => {
    const spec = VIBOARD_ARG_SPECS.viboard_budget!;
    expect(requireAndTypeCheck(spec, { thread: "t1", tokens: 5 })).toEqual({
      ok: true,
      args: { thread: "t1", tokens: 5 },
    });
    expect(requireAndTypeCheck(spec, { thread: "t1", tokens: "5" })).toMatchObject({
      block: true,
      reason: 'viboard_budget: argument "tokens" must be a number.',
    });
  });

  test("formatExpectedParams follows declared keys when provided", () => {
    expect(formatExpectedParams(VIBOARD_ARG_SPECS.viboard_close!)).toBe(
      "viboard_close takes: thread (string, required), answer (string, optional)",
    );
    expect(formatExpectedParams(VIBOARD_ARG_SPECS.viboard_post!, ["text", "thread"])).toBe(
      "viboard_post takes: text (string, required), thread (string, optional)",
    );
    expect(formatExpectedParams(VIBOARD_ARG_SPECS.viboard_threads!)).toBe("viboard_threads takes: no arguments");
    expect(formatExpectedParams(BUILTIN_ARG_SPECS.edit.editModes!.input, ["input"])).toBe(
      "edit takes: input (string, required)",
    );
  });
});

describe("built-in argument aliases", () => {
  test("read adopts path/offset/limit aliases and leaves native range keys untouched", () => {
    const input = {
      file_path: "src/app.ts",
      line: 10,
      max_lines: 20,
      lines: "10-20",
      start_line: 10,
      view_range: [10, 20],
    };
    const result = normalizeBuiltinArgs("read", input, ["path"]);
    expect(okArgs(result)).toEqual({
      path: "src/app.ts",
      offset: 10,
      limit: 20,
      lines: "10-20",
      start_line: 10,
      view_range: [10, 20],
    });
    expect(input).toEqual({
      file_path: "src/app.ts",
      line: 10,
      max_lines: 20,
      lines: "10-20",
      start_line: 10,
      view_range: [10, 20],
    });
    expect(okArgs(normalizeBuiltinArgs("read", { filePath: "a" }, ["path"]))).toEqual({ path: "a" });
    expect(okArgs(normalizeBuiltinArgs("read", { filename: "a" }, ["path"]))).toEqual({ path: "a" });
    expect(okArgs(normalizeBuiltinArgs("read", { file: "a" }, ["path"]))).toEqual({ path: "a" });
    expect(okArgs(normalizeBuiltinArgs("read", { absolute_path: "a" }, ["path"]))).toEqual({ path: "a" });
    // Canonical path wins; alias priority follows declared order.
    expect(okArgs(normalizeBuiltinArgs("read", { path: "canon", file_path: "alias" }, ["path"]))).toEqual({ path: "canon" });
    expect(okArgs(normalizeBuiltinArgs("read", { filename: "second", file_path: "first" }, ["path"]))).toEqual({
      path: "first",
    });
    // Canonical offset/limit win and aliases are dropped.
    expect(okArgs(normalizeBuiltinArgs("read", { path: "a", offset: 1, line: 2, limit: 3, max_lines: 4 }, ["path"]))).toEqual({
      path: "a",
      offset: 1,
      limit: 3,
    });
    expect(normalizeBuiltinArgs("read", { line: 5 }, ["path"])).toEqual({
      ok: false,
      block: true,
      reason: 'read: missing required argument "path". read takes: path (string, required).',
      args: { offset: 5 },
    });
  });

  test("bash adopts command/timeout aliases and coerces a numeric timeout", () => {
    const declared = ["command", "timeout", "pty", "notify"];
    expect(okArgs(normalizeBuiltinArgs("bash", { cmd: "ls", timeoutSeconds: " 5 " }, declared))).toEqual({
      command: "ls",
      timeout: 5,
    });
    expect(okArgs(normalizeBuiltinArgs("bash", { script: "ls", timeout_seconds: 7 }, declared))).toEqual({
      command: "ls",
      timeout: 7,
    });
    expect(okArgs(normalizeBuiltinArgs("bash", { command: "ls", timeout: 1, timeout_sec: 2 }, declared))).toEqual({
      command: "ls",
      timeout: 1,
    });
    expect(okArgs(normalizeBuiltinArgs("bash", { script: "ls", timeout_sec: "3" }, declared))).toEqual({
      command: "ls",
      timeout: 3,
    });
    expect(normalizeBuiltinArgs("bash", { timeout: "1" }, declared)).toEqual({
      ok: false,
      block: true,
      reason:
        'bash: missing required argument "command". bash takes: command (string, required), timeout (number, optional), pty (boolean, optional), notify (string, optional).',
      args: { timeout: 1 },
    });
    expect(normalizeBuiltinArgs("bash", { cmd: "ls", timeout: "soon" }, declared)).toMatchObject({
      block: true,
      reason: 'bash: argument "timeout" must be a number.',
    });
    expect(normalizeBuiltinArgs("bash", { cmd: "ls", pty: "yes" }, declared)).toMatchObject({
      block: true,
      reason: 'bash: argument "pty" must be a boolean.',
    });
    expect(normalizeBuiltinArgs("bash", { cmd: "ls", notify: 5 }, declared)).toMatchObject({
      block: true,
      reason: 'bash: argument "notify" must be a string.',
    });
  });

  test("write adopts path and content aliases", () => {
    expect(okArgs(normalizeBuiltinArgs("write", { file_path: "a.ts", contents: "body" }, ["path", "content"]))).toEqual({
      path: "a.ts",
      content: "body",
    });
    expect(okArgs(normalizeBuiltinArgs("write", { filePath: "a", text: "t" }, ["path", "content"]))).toEqual({
      path: "a",
      content: "t",
    });
    expect(okArgs(normalizeBuiltinArgs("write", { filename: "a", data: "d" }, ["path", "content"]))).toEqual({
      path: "a",
      content: "d",
    });
    expect(okArgs(normalizeBuiltinArgs("write", { file: "a", content: "c", path: "canon" }, ["path", "content"]))).toEqual({
      path: "canon",
      content: "c",
    });
    expect(normalizeBuiltinArgs("write", { file_path: "a.ts" }, ["path", "content"])).toEqual({
      ok: false,
      block: true,
      reason:
        'write: missing required argument "content". write takes: path (string, required), content (string, required).',
      args: { path: "a.ts" },
    });
    expect(normalizeBuiltinArgs("write", { path: "a", content: 4 }, ["path", "content"])).toMatchObject({
      block: true,
      reason: 'write: argument "content" must be a string.',
    });
  });

  test("edit replace mode adopts replace aliases", () => {
    const declared = ["path", "old_string", "new_string", "replace_all"];
    const input = { file_path: "src/a.ts", oldText: "old", newText: "new", replaceAll: true };
    const result = normalizeBuiltinArgs("edit", input, declared);
    expect(okArgs(result)).toEqual({
      path: "src/a.ts",
      old_string: "old",
      new_string: "new",
      replace_all: true,
    });
    expect(input).toEqual({ file_path: "src/a.ts", oldText: "old", newText: "new", replaceAll: true });
    expect(
      okArgs(normalizeBuiltinArgs("edit", { path: "a", old_str: "o", new_str: "n" }, declared)),
    ).toEqual({ path: "a", old_string: "o", new_string: "n" });
    expect(okArgs(normalizeBuiltinArgs("edit", { path: "a", old: "o", new: "n" }, declared))).toEqual({
      path: "a",
      old_string: "o",
      new_string: "n",
    });
    expect(okArgs(normalizeBuiltinArgs("edit", { path: "a", oldString: "o", newString: "n" }, declared))).toEqual({
      path: "a",
      old_string: "o",
      new_string: "n",
    });
    expect(okArgs(normalizeBuiltinArgs("edit", { path: "a", old_text: "o", new_text: "n" }, declared))).toEqual({
      path: "a",
      old_string: "o",
      new_string: "n",
    });
    // Canonical wins and replace_all aliases clean up.
    expect(
      okArgs(normalizeBuiltinArgs("edit", { path: "a", old_string: "canon", oldText: "alias", new_string: "n", replace_all: false, replaceAll: true }, declared)),
    ).toEqual({ path: "a", old_string: "canon", new_string: "n", replace_all: false });
    expect(normalizeBuiltinArgs("edit", { path: "a", oldText: "o" }, declared)).toMatchObject({
      block: true,
      reason:
        'edit: missing required argument "new_string". edit takes: path (string, required), old_string (string, required), new_string (string, required), replace_all (boolean, optional).',
    });
  });

  test("edit patch mode aliases only the path and leaves edits untouched", () => {
    const edits = [{ op: "update", diff: "@@ -1 +1 @@" }];
    expect(okArgs(normalizeBuiltinArgs("edit", { file_path: "src/a.ts", edits }, ["path", "edits"]))).toEqual({
      path: "src/a.ts",
      edits,
    });
    expect(normalizeBuiltinArgs("edit", { file_path: "src/a.ts" }, ["path", "edits"])).toMatchObject({
      block: true,
      reason: expect.stringContaining('missing required argument "edits"'),
    });
    expect(normalizeBuiltinArgs("edit", { path: "a", edits: "not-array" }, ["path", "edits"])).toMatchObject({
      block: true,
      reason: 'edit: argument "edits" must be an array.',
    });
  });

  test("edit input-only modes alias input and report the active mode", () => {
    expect(okArgs(normalizeBuiltinArgs("edit", { patch: "@@ a" }, ["input"]))).toEqual({ input: "@@ a" });
    expect(okArgs(normalizeBuiltinArgs("edit", { text: "@@ t" }, ["input"]))).toEqual({ input: "@@ t" });
    expect(okArgs(normalizeBuiltinArgs("edit", { content: "@@ c" }, ["input"]))).toEqual({ input: "@@ c" });
    expect(okArgs(normalizeBuiltinArgs("edit", { input: "canon", patch: "alias" }, ["input"]))).toEqual({ input: "canon" });
    expect(normalizeBuiltinArgs("edit", { old_string: "o", new_string: "n" }, ["input"])).toEqual({
      ok: false,
      block: true,
      reason:
        'edit: missing required argument "input" (sloppy mode). Unknown arguments "old_string", "new_string". edit takes: input (string, required).',
      args: { old_string: "o", new_string: "n" },
    });
    expect(normalizeBuiltinArgs("edit", {}, ["input"], { editMode: "hashline" })).toEqual({
      ok: false,
      block: true,
      reason: 'edit: missing required argument "input" (hashline mode). edit takes: input (string, required).',
      args: {},
    });
    expect(normalizeBuiltinArgs("edit", { patch: "@@ a" }, ["input"], { editMode: "apply_patch" })).toMatchObject({
      ok: true,
      args: { input: "@@ a" },
    });
  });

  test("edit never synthesizes across modes", () => {
    const declaredReplace = ["path", "old_string", "new_string", "replace_all"];
    expect(normalizeBuiltinArgs("edit", { input: "@@ a" }, declaredReplace)).toEqual({
      ok: false,
      block: true,
      reason:
        'edit: missing required arguments "path", "old_string", "new_string". Unknown argument "input". edit takes: path (string, required), old_string (string, required), new_string (string, required), replace_all (boolean, optional).',
      args: { input: "@@ a" },
    });
    expect(normalizeBuiltinArgs("edit", { path: "a", patch: "@@ a" }, ["input"])).toEqual({
      ok: true,
      args: { input: "@@ a", path: "a" },
    });
    expect(normalizeBuiltinArgs("edit", { path: "a", old_string: "o", new_string: "n" }, ["input"])).toMatchObject({
      block: true,
      reason: expect.stringContaining('missing required argument "input"'),
    });
  });

  test("derived edit path/paths are stripped for the execution revision but kept in the gate view", () => {
    const args = { input: "@@ a", path: "src/a.ts", paths: ["src/a.ts"] };
    const gate = normalizeBuiltinArgs("edit", args, ["input"]);
    expect(okArgs(gate)).toEqual(args);
    expect(stripDerivedEditKeys("edit", okArgs(gate), ["input"])).toEqual({ input: "@@ a" });
    const withStray = okArgs(normalizeBuiltinArgs("edit", { input: "@@ a", path: "src/a.ts", extra: 1 }, ["input"]));
    expect(withStray).toEqual({ input: "@@ a", path: "src/a.ts", extra: 1 });
    expect(stripDerivedEditKeys("edit", withStray, ["input"])).toEqual({ input: "@@ a" });
    // Declared replace path stays; an undeclared paths key still drops.
    expect(stripDerivedEditKeys("edit", { path: "a", paths: ["a"], old_string: "o", new_string: "n" }, ["path", "old_string", "new_string"])).toEqual({
      path: "a",
      old_string: "o",
      new_string: "n",
    });
    expect(stripDerivedEditKeys("write", { file_path: "a" }, ["path", "content"])).toEqual({ file_path: "a" });
    expect(stripDerivedEditKeys("edit", { input: "@@ a", path: "a" })).toEqual({ input: "@@ a", path: "a" });
  });

  test("missing command/path errors name every declared parameter", () => {
    expect(normalizeBuiltinArgs("read", {}, [])).toEqual({
      ok: false,
      block: true,
      reason: "read: missing required argument \"path\". read takes: no arguments.",
      args: {},
    });
    expect(normalizeBuiltinArgs("bash", { cmd: "ls" }, ["command"])).toEqual({
      ok: true,
      args: { command: "ls" },
    });
    for (const name of Object.keys(BUILTIN_ARG_SPECS)) expect(name).toMatch(/read|bash|write|edit/);
  });
});

describe("live native schema helpers", () => {
  test("declaredToolKeys reads toJsonSchema properties and degrades on malformed schemas", () => {
    expect(
      declaredToolKeys({
        parameters: {
          toJsonSchema: () => ({
            type: "object",
            properties: { path: { type: "string" }, edits: { type: "array" } },
            required: ["path"],
          }),
        },
      }),
    ).toEqual(["path", "edits"]);
    expect(declaredToolKeys({ parameters: { type: "object", properties: { a: {} } } })).toEqual(["a"]);
    expect(declaredToolKeys({ parameters: { toJsonSchema: () => undefined } })).toBeUndefined();
    expect(declaredToolKeys({})).toBeUndefined();
    expect(declaredToolKeys(null)).toBeUndefined();
    expect(
      declaredToolKeys({
        get parameters() {
          throw new Error("boom");
        },
      }),
    ).toBeUndefined();
  });

  test("editModeLabel names input-only modes", () => {
    expect(editModeLabel({ customWireName: "apply_patch", mode: "apply_patch" }, ["input"])).toBe("apply_patch");
    expect(editModeLabel({ mode: "hashline" }, ["input"])).toBe("hashline");
    expect(editModeLabel({ mode: "sloppy" }, ["input"])).toBe("sloppy");
    expect(editModeLabel({ mode: "replace" }, ["input"])).toBe("magic");
    expect(editModeLabel({ mode: "replace" }, ["path", "old_string", "new_string"])).toBeUndefined();
    expect(editModeLabel({}, ["input"])).toBe("sloppy");
  });
});
