import { describe, expect, test } from "bun:test";
import {
  addTodoPhase,
  appendTodoTask,
  applyOpsToPhases,
  applyTodoMarkers,
  buildTodoLedger,
  canonicalTodoSnapshot,
  cloneTodoPhases,
  committedTodoPhasesFromResult,
  deriveTodoTaskTags,
  diffTodoPhases,
  findTodoPhaseFuzzy,
  findTodoTaskFuzzy,
  markdownToPhases,
  migrateTaskBudgets,
  moveTodoTask,
  moveTodoTaskTo,
  normalizeTodoPhases,
  normalizeTodoTag,
  parseTodoMarkers,
  phasesToMarkdown,
  pruneCompletedTodoTasks,
  removeTodoPhase,
  removeTodoTask,
  renameTodoPhase,
  renameTodoTask,
  resolveTodoMarkdownPath,
  runTodoVerb,
  scanTodoMarkerSpans,
  scanTodoPhases,
  setTodoPhaseStatus,
  setTodoTaskStatus,
  stripTodoMarkers,
  taskBudgetMeter,
  taskBudgetNote,
  todoCounts,
  todoHeaderText,
  todoStatusText,
  todoSubject,
  todoTaskBudgetView,
  toggleTodoPhaseAbandoned,
  toggleTodoTaskAbandoned,
  toggleTodoTaskCompleted,
  validateTodoPhases,
  type TodoPhase,
} from "../src/todo";
import type { ThreadBudget } from "../src/state";

const sample: TodoPhase[] = [
  { name: "Plan", tasks: [{ content: "Fix build", status: "completed" }, { content: "Add tests", status: "in_progress" }] },
  { name: "Ship", tasks: [{ content: "Write notes", status: "pending" }] },
];

function budget(overrides: Partial<ThreadBudget> = {}): ThreadBudget {
  return { tokens: null, cost: null, seconds: null, elapsedMs: 0, ...overrides };
}

function customEntry(customType: string, data: unknown, timestamp = 1): unknown {
  return { type: "custom", customType, timestamp, data };
}

function toolEntry(op: string, phases: unknown[], timestamp = 1, isError = false): unknown {
  return {
    type: "message",
    timestamp,
    message: { role: "toolResult", toolName: "todo", isError, details: { op, phases } },
  };
}

describe("todo normalization and validation", () => {
  test("normalizes legacy blocked, drops malformed phases/tasks, and clones", () => {
    const phases = normalizeTodoPhases([
      {
        name: " Plan ",
        tasks: [
          { content: "Fix parser", status: "blocked" },
          { content: "Write tests", status: "in_progress" },
          { content: "Drop me", status: "wat" },
          { nope: true },
          null,
        ],
      },
      { name: "Empty", tasks: [] },
      { name: 42, tasks: [] },
      null,
    ]);
    expect(phases).toEqual([
      {
        name: " Plan ",
        tasks: [
          { content: "Fix parser", status: "pending" },
          { content: "Write tests", status: "in_progress" },
          { content: "Drop me", status: "pending" },
        ],
      },
      { name: "Empty", tasks: [] },
    ]);
    const copy = cloneTodoPhases(phases);
    copy[0]!.tasks[0]!.content = "changed";
    expect(phases[0]!.tasks[0]!.content).toBe("Fix parser");
    expect(normalizeTodoPhases("nope")).toEqual([]);
  });

  test("validation trims, rejects duplicates/empties/overlong and enforces counts", () => {
    const ok = validateTodoPhases([{ name: " Phase ", tasks: [{ content: " Task ", status: "pending" }] }]);
    expect(ok).toEqual({ ok: true, phases: [{ name: "Phase", tasks: [{ content: "Task", status: "pending" }] }] });
    expect(validateTodoPhases(null)).toEqual({ ok: false, error: "ViBoard: todo list must be a list of phases." });
    expect(validateTodoPhases([{ name: "", tasks: [] }]).ok).toBe(false);
    expect(validateTodoPhases([{ name: "A", tasks: [] }, { name: "A", tasks: [] }]).ok).toBe(false);
    expect(
      validateTodoPhases([
        { name: "A", tasks: [{ content: "Same", status: "pending" }] },
        { name: "B", tasks: [{ content: "Same", status: "pending" }] },
      ]).ok,
    ).toBe(false);
    const overTask = validateTodoPhases([{ name: "A", tasks: [{ content: "x".repeat(501), status: "pending" }] }]);
    expect(overTask.ok).toBe(false);
    if (!overTask.ok) expect(overTask.error).toContain("too long");
    expect(validateTodoPhases([{ name: "x".repeat(81), tasks: [] }]).ok).toBe(false);
    const manyPhases = Array.from({ length: 21 }, (_, i) => ({ name: `P${i}`, tasks: [] }));
    const overPhases = validateTodoPhases(manyPhases);
    expect(overPhases.ok).toBe(false);
    if (!overPhases.ok) expect(overPhases.error).toContain("too many todo phases");
    const manyTasks = Array.from({ length: 201 }, (_, i) => ({ content: `T${i}`, status: "pending" }));
    const overTasks = validateTodoPhases([{ name: "A", tasks: manyTasks }]);
    expect(overTasks.ok).toBe(false);
    if (!overTasks.ok) expect(overTasks.error).toContain("too many todo tasks");
  });
});

describe("canonical snapshots and scanning", () => {
  test("reads user edits and tool results, ignoring view/error and malformed entries", () => {
    const first: TodoPhase[] = [{ name: "Tasks", tasks: [{ content: "One", status: "pending" }] }];
    const second: TodoPhase[] = [{ name: "Tasks", tasks: [{ content: "One", status: "in_progress" }] }];
    const third: TodoPhase[] = [{ name: "Tasks", tasks: [{ content: "One", status: "completed" }] }];
    const view = toolEntry("view", third, 30);
    const error = toolEntry("done", third, 40, true);
    const entries = [
      customEntry("user_todo_edit", { phases: first }, 10),
      toolEntry("start", second, 20),
      view,
      error,
      { type: "message", timestamp: 50, message: { role: "toolResult", toolName: "other", details: { phases: third } } },
    ];
    expect(scanTodoPhases(entries)).toEqual(second);
    expect(canonicalTodoSnapshot(entries[0])).toMatchObject({ source: "user-edit" });
    expect(canonicalTodoSnapshot(entries[1])).toMatchObject({ source: "tool", op: "start" });
    expect(canonicalTodoSnapshot(view)).toBeUndefined();
    expect(canonicalTodoSnapshot(error)).toBeUndefined();
    expect(committedTodoPhasesFromResult({ details: { op: "done", phases: third } })).toEqual({ phases: third, op: "done" });
    expect(committedTodoPhasesFromResult({ isError: true, details: { op: "done", phases: third } })).toBeUndefined();
    expect(committedTodoPhasesFromResult({ details: { op: "view", phases: third } })).toBeUndefined();
  });
});

describe("tags, counts and subject", () => {
  test("derives stable collision-suffixed tags and normalizes marker references", () => {
    const tags = deriveTodoTaskTags([
      {
        name: "A",
        tasks: [
          { content: "Fix build", status: "pending" },
          { content: "Fix: build", status: "pending" },
          { content: "  Fix   build!! ", status: "pending" },
          { content: "Ünicode and words", status: "pending" },
          { content: "!!!", status: "pending" },
        ],
      },
    ]);
    expect(tags.get("Fix build")).toBe("task-fix-build");
    expect(tags.get("Fix: build")).toBe("task-fix-build-2");
    expect(tags.get("  Fix   build!! ")).toBe("task-fix-build-3");
    expect(tags.get("Ünicode and words")).toBe("task-unicode-and-words");
    expect(tags.get("!!!")).toBe("task-task");
    for (const tag of tags.values()) {
      expect(tag).toMatch(/^task-[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect(tag.length).toBeLessThanOrEqual(32);
    }
    const long = deriveTodoTaskTags([
      { name: "A", tasks: [{ content: "x".repeat(100), status: "pending" }, { content: `y${"x".repeat(99)}`, status: "pending" }] },
    ]);
    for (const tag of long.values()) expect(tag.length).toBeLessThanOrEqual(32);
    expect(normalizeTodoTag("  `Fix_Build` ")).toBe("task-fix-build");
    expect(normalizeTodoTag("task-Fix-Build")).toBe("task-fix-build");
    expect(normalizeTodoTag("task")).toBeUndefined();
    expect(normalizeTodoTag("  ")).toBeUndefined();
  });

  test("counts, subject, status and header follow the planned states", () => {
    expect(todoCounts(sample)).toEqual({
      total: 3,
      pending: 1,
      inProgress: 1,
      completed: 1,
      abandoned: 0,
      open: 2,
      active: 1,
    });
    expect(todoSubject([])).toBe("no tasks");
    expect(todoSubject(sample)).toBe("Add tests, Write notes");
    const longSubject = todoSubject([
      { name: "A", tasks: [{ content: "one two three four five six seven eight nine ten eleven twelve", status: "pending" }] },
    ]);
    expect(longSubject.length).toBeLessThanOrEqual(48);
    expect(longSubject.startsWith("one two three")).toBe(true);
    const done: TodoPhase[] = [{ name: "A", tasks: [{ content: "A", status: "completed" }, { content: "B", status: "completed" }] }];
    expect(todoSubject(done)).toBe("all 2 done");
    expect(todoStatusText(done)).toBe("all 2 done");
    const dropped: TodoPhase[] = [{ name: "A", tasks: [{ content: "A", status: "abandoned" }] }];
    expect(todoSubject(dropped)).toBe("no open tasks");
    expect(todoStatusText(dropped)).toBe("all 1 done");
    expect(todoStatusText([])).toBe("no tasks");
    expect(todoHeaderText(sample)).toBe("1/3 done · 1 active");
    expect(todoStatusText(sample)).toBe("1/3 done · 1 active");
    expect(todoHeaderText([])).toBe("no tasks");
  });
});

describe("todo ledger diffs", () => {
  test("attributes transitions to tool, user edit and following todo-actor provenance", () => {
    const initial: TodoPhase[] = [{ name: "Tasks", tasks: [{ content: "Fix build", status: "pending" }] }];
    const started: TodoPhase[] = [{ name: "Tasks", tasks: [{ content: "Fix build", status: "in_progress" }] }];
    const edited: TodoPhase[] = [{ name: "Work", tasks: [{ content: "Fix build", status: "completed" }, { content: "Add tests", status: "pending" }] }];
    const entries = [
      toolEntry("init", initial, 10),
      toolEntry("start", started, 20),
      customEntry("user_todo_edit", { phases: edited }, 30),
      customEntry("omp-viboard", { v: 1, kind: "todo-actor", id: "t1", source: "operator-editor", at: 31 }, 31),
    ];
    const ledger = buildTodoLedger(entries);
    expect(ledger.map(row => `${row.kind}:${row.actor}`)).toEqual([
      "phase-added:director-tool",
      "created:director-tool",
      "started:director-tool",
      "phase-renamed:operator-editor",
      "completed:operator-editor",
      "created:operator-editor",
    ]);
    expect(ledger[1]).toMatchObject({ task: "Fix build", phase: "Tasks", tag: "task-fix-build", op: "init", at: 10 });
    expect(ledger[2]).toMatchObject({ kind: "started", task: "Fix build", actor: "director-tool", op: "start" });
    expect(ledger[3]).toMatchObject({ kind: "phase-renamed", phase: "Work", previous: "Tasks", actor: "operator-editor", at: 31 });
    expect(ledger[5]).toMatchObject({ kind: "created", task: "Add tests", phase: "Work" });

    const retentionEntries = [
      toolEntry("init", initial, 10),
      customEntry("user_todo_edit", { phases: [] }, 20),
      customEntry("omp-viboard", { v: 1, kind: "todo-actor", id: "t1", source: "operator-retention", at: 21 }, 21),
    ];
    const retention = buildTodoLedger(retentionEntries);
    expect(retention.find(row => row.kind === "removed")).toMatchObject({
      task: "Fix build",
      actor: "operator-retention",
      at: 21,
    });
  });

  test("records reorder, move, rename and removal transitions deterministically", () => {
    const prev: TodoPhase[] = [
      { name: "A", tasks: [{ content: "One", status: "pending" }, { content: "Two", status: "pending" }] },
      { name: "B", tasks: [] },
    ];
    const next: TodoPhase[] = [
      { name: "A", tasks: [{ content: "Two", status: "pending" }, { content: "Ones", status: "pending" }] },
      { name: "B", tasks: [] },
    ];
    const transitions = diffTodoPhases(prev, next);
    expect(transitions.some(t => t.kind === "renamed" && t.previous === "One" && t.task === "Ones")).toBe(true);
    const reorder = diffTodoPhases(
      [{ name: "A", tasks: [{ content: "One", status: "pending" }, { content: "Two", status: "pending" }] }],
      [{ name: "A", tasks: [{ content: "Two", status: "pending" }, { content: "One", status: "pending" }] }],
    );
    expect(reorder.some(t => t.kind === "reordered" && t.task === "Two")).toBe(true);
    const moved = diffTodoPhases(
      [{ name: "A", tasks: [{ content: "One", status: "pending" }] }],
      [{ name: "A", tasks: [] }, { name: "B", tasks: [{ content: "One", status: "pending" }] }],
    );
    expect(moved.some(t => t.kind === "moved" && t.task === "One" && t.fromPhase === "A" && t.phase === "B")).toBe(true);
    expect(moved.some(t => t.kind === "phase-added" && t.phase === "B")).toBe(true);
    const removed = diffTodoPhases(prev, [{ name: "A", tasks: [{ content: "Two", status: "pending" }] }]);
    expect(removed.some(t => t.kind === "removed" && t.task === "One")).toBe(true);
    expect(removed.some(t => t.kind === "phase-removed" && t.phase === "B")).toBe(true);
    expect(buildTodoLedger([toolEntry("done", prev, 5), toolEntry("done", next, 6)])).toEqual(
      buildTodoLedger([toolEntry("done", prev, 5), toolEntry("done", next, 6)]),
    );
  });

  test("adds task-budget rows keyed by tag and tolerates clears", () => {
    const entries = [
      toolEntry("init", [{ name: "Tasks", tasks: [{ content: "Fix build", status: "pending" }] }], 10),
      customEntry(
        "omp-viboard",
        { v: 1, kind: "todo-task-budget", id: "t0", task: "task-fix-build", tokens: 1000, cost: 2, seconds: 60, elapsedMs: 0, at: 20 },
        20,
      ),
      customEntry(
        "omp-viboard",
        { v: 1, kind: "todo-task-budget", id: "t0", task: "task-fix-build", tokens: null, cost: null, seconds: null, elapsedMs: 0, at: 30 },
        30,
      ),
      customEntry("omp-viboard", { v: 1, kind: "todo-task-time", id: "t0", task: "task-fix-build", elapsedMs: 50, at: 31 }, 31),
    ];
    const ledger = buildTodoLedger(entries);
    expect(ledger.filter(row => row.kind === "task-budget")).toEqual([
      { at: 20, kind: "task-budget", actor: "operator-command", tag: "task-fix-build", budget: { tokens: 1000, cost: 2, seconds: 60 } },
      { at: 30, kind: "task-budget", actor: "operator-command", tag: "task-fix-build", budget: null },
    ]);
  });
});

describe("todo mutations", () => {
  test("append, add phase, rename, remove and toggle statuses", () => {
    const appended = appendTodoTask([], "Fix build");
    expect(appended).toMatchObject({ ok: true, phase: "Tasks", changed: true });
    if (appended.ok) expect(appended.phases).toEqual([{ name: "Tasks", tasks: [{ content: "Fix build", status: "pending" }] }]);
    expect(appendTodoTask([], "   ").ok).toBe(false);
    const phase = addTodoPhase(appended.ok ? appended.phases : [], "Verify");
    expect(phase.ok).toBe(true);
    if (!phase.ok) return;
    expect(addTodoPhase(phase.phases, "Verify").ok).toBe(false);
    const toggled = toggleTodoTaskCompleted(phase.phases, "Fix build");
    expect(toggled.ok && toggled.phases[0]!.tasks[0]!.status).toBe("completed");
    const back = toggleTodoTaskCompleted(toggled.ok ? toggled.phases : [], "Fix build");
    expect(back.ok && back.phases[0]!.tasks[0]!.status).toBe("pending");
    const abandoned = toggleTodoTaskAbandoned(back.ok ? back.phases : [], "Fix build");
    expect(abandoned.ok && abandoned.phases[0]!.tasks[0]!.status).toBe("abandoned");
    const renamedTask = renameTodoTask(abandoned.ok ? abandoned.phases : [], "Fix build", "Fix pipeline");
    expect(renamedTask.ok && renamedTask.changed).toBe(true);
    const renamedPhase = renameTodoPhase(renamedTask.ok ? renamedTask.phases : [], "Verify", "Check");
    expect(renamedPhase.ok && renamedPhase.phases[1]!.name).toBe("Check");
    const removedTask = removeTodoTask(renamedPhase.ok ? renamedPhase.phases : [], "Fix pipeline");
    expect(removedTask.ok && removedTask.phases[0]!.tasks).toEqual([]);
    const removedPhase = removeTodoPhase(removedTask.ok ? removedTask.phases : [], "Check");
    expect(removedPhase.ok && removedPhase.phases).toEqual([{ name: "Tasks", tasks: [] }]);
    expect(toggleTodoTaskCompleted(sample, "Missing").ok).toBe(false);
    expect(renameTodoTask(sample, "Fix build", "  ").ok).toBe(false);
  });

  test("removeTodoPhase removes the phase and its tasks, including the only phase", () => {
    const full: TodoPhase[] = [
      {
        name: "Only",
        tasks: [
          { content: "One", status: "completed" },
          { content: "Two", status: "pending" },
        ],
      },
    ];
    const gone = removeTodoPhase(full, "Only");
    expect(gone).toMatchObject({ ok: true, changed: true });
    if (gone.ok) expect(gone.phases).toEqual([]);
    expect(removeTodoPhase(full, "Missing").ok).toBe(false);
  });

  test("pruneCompletedTodoTasks removes only due completed tasks and keeps emptied phases", () => {
    const phases: TodoPhase[] = [
      { name: "Done", tasks: [{ content: "Old", status: "completed" }, { content: "Fresh", status: "completed" }] },
      { name: "Open", tasks: [{ content: "Pending", status: "pending" }, { content: "Abandoned", status: "abandoned" }] },
      { name: "Empty", tasks: [] },
    ];
    const pruned = pruneCompletedTodoTasks(phases, new Set(["Old", "Pending", "Abandoned"]));
    expect(pruned.ok).toBe(true);
    if (!pruned.ok) return;
    expect(pruned.changed).toBe(true);
    expect(pruned.phases).toEqual([
      { name: "Done", tasks: [{ content: "Fresh", status: "completed" }] },
      { name: "Open", tasks: [{ content: "Pending", status: "pending" }, { content: "Abandoned", status: "abandoned" }] },
      { name: "Empty", tasks: [] },
    ]);

    const noop = pruneCompletedTodoTasks(pruned.phases, new Set(["Pending", "Abandoned", "Missing"]));
    expect(noop).toMatchObject({ ok: true, changed: false });
    if (noop.ok) expect(noop.phases).toEqual(pruned.phases);

    const emptied = pruneCompletedTodoTasks(pruned.phases, new Set(["Fresh"]));
    expect(emptied).toMatchObject({ ok: true, changed: true });
    if (emptied.ok) expect(emptied.phases[0]).toEqual({ name: "Done", tasks: [] });
  });

  test("start demotes another active task and phase status affects every task or first pending", () => {
    const phases: TodoPhase[] = [
      { name: "A", tasks: [{ content: "One", status: "in_progress" }, { content: "Two", status: "pending" }] },
      { name: "B", tasks: [{ content: "Three", status: "pending" }] },
    ];
    const started = setTodoTaskStatus(phases, "Two", "in_progress");
    expect(started.ok).toBe(true);
    if (started.ok) {
      expect(started.phases[0]!.tasks.map(task => task.status)).toEqual(["pending", "in_progress"]);
    }
    const phaseDone = setTodoPhaseStatus(phases, "A", "completed");
    expect(phaseDone.ok && phaseDone.phases[0]!.tasks.every(task => task.status === "completed")).toBe(true);
    const phaseStart = setTodoPhaseStatus(phases, "A", "in_progress");
    expect(phaseStart.ok && phaseStart.phases[0]!.tasks.find(task => task.status === "in_progress")?.content).toBe("Two");
    const phaseDrop = toggleTodoPhaseAbandoned(phases, "A");
    expect(phaseDrop.ok && phaseDrop.phases[0]!.tasks.every(task => task.status === "abandoned")).toBe(true);
  });

  test("reorders one row across phase boundaries and drops emptied phases", () => {
    const phases: TodoPhase[] = [
      { name: "A", tasks: [{ content: "One", status: "in_progress" }] },
      { name: "B", tasks: [{ content: "Two", status: "pending" }] },
    ];
    const down = moveTodoTask(phases, "One", 1);
    expect(down.ok).toBe(true);
    if (down.ok) {
      expect(down.phases).toEqual([{ name: "B", tasks: [{ content: "One", status: "in_progress" }, { content: "Two", status: "pending" }] }]);
    }
    const up = moveTodoTask(phases, "Two", -1);
    expect(up.ok).toBe(true);
    if (up.ok) {
      expect(up.phases).toEqual([
        { name: "A", tasks: [{ content: "One", status: "in_progress" }, { content: "Two", status: "pending" }] },
      ]);
    }
    const noop = moveTodoTask(phases, "One", -1);
    expect(noop).toMatchObject({ ok: true, changed: false });
    const dragged = moveTodoTaskTo(phases, "One", "B", 1);
    expect(dragged.ok).toBe(true);
    if (dragged.ok) expect(dragged.phases).toEqual([{ name: "B", tasks: [{ content: "Two", status: "pending" }, { content: "One", status: "in_progress" }] }]);
    const same = moveTodoTaskTo(phases, "One", "A", 0);
    expect(same).toMatchObject({ ok: true, changed: false });
    expect(moveTodoTaskTo(phases, "One", "Missing", 0).ok).toBe(false);
  });

  test("fuzzy matchers prefer exact then substring content and phase names", () => {
    expect(findTodoPhaseFuzzy(sample, "plan")?.name).toBe("Plan");
    expect(findTodoPhaseFuzzy(sample, "sh")?.name).toBe("Ship");
    expect(findTodoPhaseFuzzy(sample, "zz")).toBeUndefined();
    expect(findTodoTaskFuzzy(sample, "fix build")?.task.content).toBe("Fix build");
    expect(findTodoTaskFuzzy(sample, "notes")?.task.content).toBe("Write notes");
    expect(findTodoTaskFuzzy(sample, "task-fix-build")?.task.content).toBe("Fix build");
    expect(findTodoTaskFuzzy(sample, "none")).toBeUndefined();
  });
});

describe("prose markers", () => {
  const phases: TodoPhase[] = [
    {
      name: "Tasks",
      tasks: [
        { content: "Fix build", status: "pending" },
        { content: "Add tests", status: "pending" },
      ],
    },
  ];

  test("accepts the relaxed delimited table and resolves exact tags only", () => {
    const text =
      "Shipped {{todo:done task-fix-build}} and {% start task-add-tests %} plus [[drop task-fix-build]] and [todo done task-add-tests].";
    const spans = scanTodoMarkerSpans(text);
    expect(spans.map(span => [span.op, span.tag])).toEqual([
      ["done", "task-fix-build"],
      ["start", "task-add-tests"],
      ["drop", "task-fix-build"],
      ["done", "task-add-tests"],
    ]);
    const markers = parseTodoMarkers(text, phases);
    expect(markers).toHaveLength(4);
    expect(markers[0]).toMatchObject({ op: "done", tag: "task-fix-build", content: "Fix build" });
    const applied = applyTodoMarkers(phases, markers);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    // Written order: done then drop leaves Fix build abandoned; start then done completes Add tests.
    expect(applied.phases[0]!.tasks).toEqual([
      { content: "Fix build", status: "abandoned" },
      { content: "Add tests", status: "completed" },
    ]);
    expect(applied.applied).toHaveLength(4);
  });

  test("ignores code, unknown tags, natural language, unmatched delimiters and caps at 8", () => {
    const text = [
      "```",
      "{{todo:done task-fix-build}}",
      "```",
      "Inline `{{todo:done task-fix-build}}` is code.",
      "Done task-fix-build in natural language.",
      "{{done task-fix-build}}",
      "[done task-fix-build]",
      "{{todo:done task-missing}}",
      "{{todo:done task-fix-build}",
      "{{todo:done task-fix-build}} {{todo:done task-fix-build}} {{todo:start task-add-tests}}",
    ].join("\n");
    const spans = scanTodoMarkerSpans(text);
    // Code, bare brackets and natural language are ignored; keyless curly and unknown-tag forms still scan.
    expect(spans.map(span => span.tag)).toEqual([
      "task-fix-build",
      "task-missing",
      "task-fix-build",
      "task-fix-build",
      "task-add-tests",
    ]);
    expect(parseTodoMarkers(text, phases)).toHaveLength(4);
    const many = Array.from({ length: 10 }, () => "{{todo:done task-fix-build}}").join(" ");
    expect(parseTodoMarkers(many, phases)).toHaveLength(8);
    // Markers never create tasks and idempotent no-ops write nothing.
    const noop = applyTodoMarkers(
      [{ name: "Tasks", tasks: [{ content: "Fix build", status: "completed" }] }],
      parseTodoMarkers("{{todo:done task-fix-build}}", [{ name: "Tasks", tasks: [{ content: "Fix build", status: "completed" }] }]),
    );
    expect(noop).toMatchObject({ ok: true, changed: false });
    expect(applyTodoMarkers(phases, parseTodoMarkers("{{todo:done task-missing}}", phases))).toMatchObject({ ok: true, changed: false });
  });

  test("stripTodoMarkers removes accepted spans preserving code and tidying surrounding prose", () => {
    const text =
      "Done {{todo:done task-fix-build}} now.\n\n{{todo:start task-add-tests}}\nKeep `{{todo:done task-fix-build}}` code.\n```\n{{todo:drop task-add-tests}}\n```";
    const stripped = stripTodoMarkers(text);
    expect(stripped).not.toContain("{{todo:done task-fix-build}} now");
    expect(stripped).toContain("Done now.");
    expect(stripped).toContain("Keep `{{todo:done task-fix-build}}` code.");
    expect(stripped).toContain("```\n{{todo:drop task-add-tests}}\n```");
    expect(stripTodoMarkers("plain prose")).toBe("plain prose");
  });
});

describe("task-keyed budgets", () => {
  test("migration copies budgets/time on rename, drops old tag, and keeps reorder/status untouched", () => {
    const prev: TodoPhase[] = [
      { name: "A", tasks: [{ content: "Fix build", status: "pending" }, { content: "Add tests", status: "pending" }] },
    ];
    const renamed: TodoPhase[] = [
      { name: "A", tasks: [{ content: "Fix pipeline", status: "pending" }, { content: "Add tests", status: "pending" }] },
    ];
    const budgets = new Map<string, ThreadBudget>([["task-fix-build", budget({ tokens: 1000 })]]);
    const times = new Map<string, number>([["task-fix-build", 500]]);
    const migration = migrateTaskBudgets(prev, renamed, budgets, times);
    expect(migration.rebind.get("task-fix-build")).toBe("task-fix-pipeline");
    expect(migration.budgets).toEqual([
      { tag: "task-fix-pipeline", budget: expect.objectContaining({ tokens: 1000 }) },
      { tag: "task-fix-build", budget: null },
    ]);
    expect(migration.budgets[0]!.budget!.anchorAt).toBeUndefined();
    expect(migration.times).toEqual([
      { tag: "task-fix-pipeline", elapsedMs: 500 },
      { tag: "task-fix-build", elapsedMs: 0 },
    ]);

    const reordered: TodoPhase[] = [{ name: "A", tasks: [prev[0]!.tasks[1]!, prev[0]!.tasks[0]!] }];
    expect(migrateTaskBudgets(prev, reordered, budgets, times)).toMatchObject({ budgets: [], times: [] });
    const completed: TodoPhase[] = [{ name: "A", tasks: [{ ...prev[0]!.tasks[0]!, status: "in_progress" }, prev[0]!.tasks[1]!] }];
    expect(migrateTaskBudgets(prev, completed, budgets, times)).toMatchObject({ budgets: [], times: [] });

    const removed: TodoPhase[] = [{ name: "A", tasks: [prev[0]!.tasks[1]!] }];
    const removal = migrateTaskBudgets(prev, removed, budgets, times);
    expect(removal.budgets).toEqual([{ tag: "task-fix-build", budget: null }]);
    // Restoring the task is a fresh tag again; a second migration carries the budget back through rebind.
    const restored = migrateTaskBudgets(removed, prev, new Map([["task-add-tests", budget({ tokens: 5 })]]), new Map());
    expect(restored.budgets).toEqual([]);
  });

  test("budget views, notes and meters evaluate spend against caps", () => {
    const b = budget({ tokens: 1000 });
    const view = todoTaskBudgetView(b, { tokens: 820, cost: 0 }, 0);
    expect(view.state.level).toBe("warn");
    expect(taskBudgetNote("task-fix-build", b, view.state)).toContain("task-fix-build: 82%");
    expect(taskBudgetMeter(b, { tokens: 820, cost: 0 }, 0)).toEqual({ text: "82%", level: "warn" });
    expect(taskBudgetMeter(b, { tokens: 1000, cost: 0 }, 0)).toEqual({ text: "100%", level: "exhausted" });
    expect(taskBudgetMeter(b, { tokens: 100, cost: 0 }, 0)).toEqual({ text: "10%", level: "ok" });
    expect(taskBudgetMeter(null, { tokens: 100, cost: 0 }, 0)).toBeUndefined();
    expect(taskBudgetNote("task-fix-build", b, view.state)).toContain("tokens");
    const cost = budget({ cost: 2 });
    const costState = todoTaskBudgetView(cost, { tokens: 0, cost: 2 }, 0).state;
    expect(taskBudgetNote("task-x", cost, costState)).toBe("task-x: 100% of $2.00 cost");
    const time = budget({ seconds: 60 });
    const timeState = todoTaskBudgetView(time, { tokens: 0, cost: 0 }, 60_000).state;
    expect(taskBudgetNote("task-x", time, timeState)).toContain("task-x: 100% of");
  });
});

describe("markdown export and import", () => {
  test("round-trips statuses, escaped continuation lines and empty lists", () => {
    const phases: TodoPhase[] = [
      {
        name: "Plan",
        tasks: [
          { content: "Fix build", status: "pending" },
          { content: "Add tests\n# keep heading text\n- dash", status: "in_progress" },
          { content: "Ship", status: "completed" },
          { content: "Old idea", status: "abandoned" },
        ],
      },
      { name: "Empty", tasks: [] },
    ];
    const markdown = phasesToMarkdown(phases);
    expect(markdown).toContain("# Plan");
    expect(markdown).toContain("- [ ] Fix build");
    expect(markdown).toContain("- [/] Add tests");
    expect(markdown).toContain("- [x] Ship");
    expect(markdown).toContain("- [-] Old idea");
    expect(markdown).toContain("  \\# keep heading text");
    expect(phasesToMarkdown([])).toBe("# Todos\n");
    const parsed = markdownToPhases(markdown);
    expect(parsed.errors).toEqual([]);
    expect(parsed.phases).toEqual(phases);
  });

  test("reports syntax and marker errors and normalizes first in-progress only", () => {
    const md = [
      "Loose line",
      "# Plan",
      "- [?] Bad marker",
      "- [ ] ",
      "- [ ] Good",
      "- [/] First active",
      "- [/] Second active",
    ].join("\n");
    const parsed = markdownToPhases(md);
    expect(parsed.errors.length).toBeGreaterThanOrEqual(3);
    expect(parsed.errors.some(error => error.includes("unrecognized syntax"))).toBe(true);
    expect(parsed.errors.some(error => error.includes("unknown status marker"))).toBe(true);
    expect(parsed.phases).toEqual([
      {
        name: "Plan",
        tasks: [
          { content: "Good", status: "pending" },
          { content: "First active", status: "in_progress" },
          { content: "Second active", status: "pending" },
        ],
      },
    ]);
    expect(markdownToPhases("# P\n- [x] Done").phases).toEqual([{ name: "P", tasks: [{ content: "Done", status: "completed" }] }]);
    expect(resolveTodoMarkdownPath("", "/tmp/work")).toBe("/tmp/work/TODO.md");
    expect(resolveTodoMarkdownPath("'sub/todo.md'", "/tmp/work")).toBe("/tmp/work/sub/todo.md");
  });
});

describe("/todo verbs", () => {
  function host(initial: TodoPhase[] = cloneTodoPhases(sample)) {
    const commits: Array<{ phases: TodoPhase[]; action: string; removed?: boolean }> = [];
    const copies: string[] = [];
    const files = new Map<string, string>();
    let phases = cloneTodoPhases(initial);
    return {
      commits,
      copies,
      files,
      get phases() {
        return phases;
      },
      host: {
        get phases() {
          return phases;
        },
        cwd: "/tmp/todo-test",
        commit: (next: TodoPhase[], action: string, opts?: { removed?: boolean }) => {
          phases = cloneTodoPhases(next);
          commits.push({ phases: next, action, removed: opts?.removed });
          return { ok: true as const };
        },
        copy: async (text: string) => {
          copies.push(text);
          return { ok: true as const };
        },
        writeFile: async (path: string, content: string) => {
          files.set(path, content);
        },
        readFile: async (path: string) => {
          const content = files.get(path);
          if (content === undefined) throw new Error("missing file");
          return content;
        },
      },
    };
  }

  test("selects views and runs append/start/done/drop/rm with host-style semantics", async () => {
    const h = host();
    expect(await runTodoVerb("", h.host)).toEqual({ selection: "editor" });
    expect(await runTodoVerb("list", h.host)).toEqual({ selection: "editor" });
    expect(await runTodoVerb("edit", h.host)).toEqual({ selection: "editor" });
    expect(await runTodoVerb("expand", h.host)).toEqual({ selection: "editor" });
    expect(await runTodoVerb("ledger", h.host)).toEqual({ selection: "ledger" });

    const appended = await runTodoVerb("append Plan Add docs", h.host);
    expect(appended.notice).toMatchObject({ level: "info", text: expect.stringContaining("Appended to Plan") });
    expect(h.commits.at(-1)!.phases.find(phase => phase.name === "Plan")!.tasks.at(-1)).toEqual({
      content: "Add docs",
      status: "pending",
    });

    const started = await runTodoVerb("start add docs", h.host);
    expect(started.notice?.text).toBe("Started: Add docs");
    expect(h.commits.at(-1)!.phases[0]!.tasks[2]!.status).toBe("in_progress");

    const doneOne = await runTodoVerb("done write", h.host);
    expect(doneOne.notice?.text).toContain("completed");
    expect(h.commits.at(-1)!.phases[1]!.tasks[0]!.status).toBe("completed");

    const doneAll = await runTodoVerb("done", h.host);
    expect(doneAll.notice?.text).toContain("all tasks");
    expect(h.commits.at(-1)!.phases.every(phase => phase.tasks.every(task => task.status === "completed"))).toBe(true);

    const drop = await runTodoVerb("drop plan", h.host);
    expect(drop.notice?.text).toContain("phase Plan");
    const rmTask = await runTodoVerb("rm notes", h.host);
    expect(rmTask.notice?.text).toBe("Removed: Write notes");
    expect(h.commits.at(-1)!.removed).toBe(true);
    const rmPhase = await runTodoVerb("rm plan", h.host);
    expect(rmPhase.notice?.text).toBe("Removed phase: Plan");
    expect(h.commits.at(-1)!.phases.map(phase => phase.name)).toEqual(["Ship"]);
    expect(h.commits.at(-1)!.removed).toBe(true);
    const rmAll = await runTodoVerb("rm", h.host);
    expect(rmAll.notice?.text).toBe("Cleared all todos.");
    expect(h.commits.at(-1)!.phases).toEqual([]);
    expect(h.commits.at(-1)!.removed).toBe(true);
  });

  test("copy, export, import, help and error paths report notices without throwing", async () => {
    const h = host();
    const copy = await runTodoVerb("copy", h.host);
    expect(copy).toEqual({ notice: { text: "Copied todos as Markdown to clipboard.", level: "info" } });
    expect(h.copies).toEqual([phasesToMarkdown(sample)]);
    const emptyCopy = await runTodoVerb("copy", host([]).host);
    expect(emptyCopy).toEqual({ notice: { text: "No todos to copy.", level: "info" } });

    const exported = await runTodoVerb("export todo.md", h.host);
    expect(exported.notice).toEqual({ text: expect.stringContaining("Wrote todos to /tmp/todo-test/todo.md"), level: "info" });
    expect(h.files.get("/tmp/todo-test/todo.md")).toBe(phasesToMarkdown(sample));
    const imported = await runTodoVerb("import todo.md", h.host);
    expect(imported.notice?.text).toContain("Imported 2 phase(s), 3 task(s)");
    expect(h.commits.at(-1)!.phases).toEqual(sample);

    const help = await runTodoVerb("help", h.host);
    expect(help.notice?.text).toContain("/todo append");
    const unknown = await runTodoVerb("explode", h.host);
    expect(unknown.notice).toMatchObject({ level: "error", text: expect.stringContaining('Unknown /todo verb "explode"') });
    expect((await runTodoVerb("start", h.host)).notice?.level).toBe("error");
    expect((await runTodoVerb("start nope", h.host)).notice?.level).toBe("error");
    expect((await runTodoVerb("done nope", h.host)).notice?.level).toBe("error");
    expect((await runTodoVerb("rm nope", h.host)).notice?.level).toBe("error");
    expect((await runTodoVerb("append", h.host)).notice?.level).toBe("error");
    expect((await runTodoVerb("import missing.md", h.host)).notice?.text).toContain("Failed to read todos");
    h.files.set("/tmp/todo-test/bad.md", "# P\nbad line\n");
    expect((await runTodoVerb("import bad.md", h.host)).notice?.text).toContain("Could not parse");
    expect((await runTodoVerb("collapse", h.host)).notice?.text).toContain("already shows");
    const failCopy = await runTodoVerb("copy", {
      ...h.host,
      copy: async () => ({ ok: false, error: "no clipboard" }),
    });
    expect(failCopy.notice).toMatchObject({ level: "error", text: expect.stringContaining("no clipboard") });
    const noCopy = await runTodoVerb("copy", { phases: sample, cwd: "/tmp", commit: () => ({ ok: true }) });
    expect(noCopy.notice).toEqual({ level: "error", text: "ViBoard: clipboard copy is unavailable." });
  });

  test("copy reports partial clipboard results as info with host guidance", async () => {
    const h = host();
    const guidance =
      "tmux blocks clipboard forwarding; text is in the tmux paste buffer; press C-a ] to paste; run tmux set -s set-clipboard on";

    const partial = await runTodoVerb("copy", {
      ...h.host,
      copy: async () => ({ ok: false, partial: true, tmuxBuffer: true, error: guidance }),
    });
    expect(partial).toEqual({ notice: { level: "info", text: `ViBoard: ${guidance}` } });

    const prefixed = await runTodoVerb("copy", {
      ...h.host,
      copy: async () => ({ ok: false, partial: true, tmuxBuffer: false, error: "ViBoard: already prefixed guidance" }),
    });
    expect(prefixed).toEqual({ notice: { level: "info", text: "ViBoard: already prefixed guidance" } });

    const success = await runTodoVerb("copy", {
      ...h.host,
      copy: async () => ({ ok: true, via: "gui" }),
    });
    expect(success).toEqual({ notice: { text: "Copied todos as Markdown to clipboard.", level: "info" } });

    const failed = await runTodoVerb("copy", {
      ...h.host,
      copy: async () => ({ ok: false, partial: false, tmuxBuffer: true, error: "hard failure" }),
    });
    expect(failed).toEqual({ notice: { level: "error", text: "ViBoard: hard failure" } });
  });

  test("applyOpsToPhases rm phase delegates to removeTodoPhase while task rm keeps an empty phase", () => {
    const phases: TodoPhase[] = [
      { name: "Plan", tasks: [{ content: "Fix build", status: "pending" }, { content: "Add tests", status: "completed" }] },
      { name: "Ship", tasks: [] },
    ];
    const removedPhase = applyOpsToPhases(phases, [{ op: "rm", phase: "plan" }]);
    expect(removedPhase.errors).toEqual([]);
    expect(removedPhase.phases).toEqual([{ name: "Ship", tasks: [] }]);

    const removedTask = applyOpsToPhases(phases, [{ op: "rm", task: "Add tests" }]);
    expect(removedTask.errors).toEqual([]);
    expect(removedTask.phases[0]).toEqual({ name: "Plan", tasks: [{ content: "Fix build", status: "in_progress" }] });

    expect(applyOpsToPhases(phases, [{ op: "rm", phase: "Missing" }]).errors[0]).toContain("not found");
  });

  test("start passes through applyOps and commit failures surface as errors", async () => {
    const phases: TodoPhase[] = [{ name: "Tasks", tasks: [{ content: "Fix build", status: "pending" }] }];
    const failing = {
      phases,
      cwd: "/tmp",
      commit: () => ({ ok: false as const, error: "ViBoard: disk full" }),
      copy: async () => ({ ok: true as const }),
    };
    const result = await runTodoVerb("start fix", failing);
    expect(result.notice).toEqual({ level: "error", text: "ViBoard: disk full" });
    expect((await runTodoVerb("append", { ...failing, phases: [] })).notice?.text).toContain("Usage:");
  });
});
