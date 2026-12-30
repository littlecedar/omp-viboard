import { describe, expect, test } from "bun:test";
import {
  TodoEditor,
  todoEditorRows,
  type TodoEditorCommitOptions,
  type TodoEditorHost,
} from "../src/todo-editor";
import {
  cloneTodoPhases,
  deriveTodoTaskTags,
  todoPhasesFingerprint,
  todoTaskBudgetView,
  type TodoActorSource,
  type TodoPhase,
} from "../src/todo";
import { BoardView, type BoardViewDeps } from "../src/board-view";
import {
  applyEvent,
  buildTodoThreadEvent,
  createBoard,
  type BudgetCaps,
  type BoardState,
  type ThreadBudget,
} from "../src/state";
import { fakeHost, fakeTheme, hostMarkdown } from "./helpers/tui";

function initialPhases(): TodoPhase[] {
  return [
    { name: "Plan", tasks: [{ content: "Fix parser", status: "pending" }, { content: "Add tests", status: "pending" }] },
    { name: "Ship", tasks: [{ content: "Write notes", status: "pending" }] },
  ];
}

function editorHarness(options: { failCommit?: boolean; phases?: TodoPhase[] } = {}) {
  let phases = cloneTodoPhases(options.phases ?? initialPhases());
  const commits: Array<{ phases: TodoPhase[]; actor: TodoActorSource; options?: TodoEditorCommitOptions }> = [];
  const notifications: string[] = [];
  const budgets = new Map<string, ThreadBudget>();
  const budgetWrites: Array<{ tag: string; caps: BudgetCaps | null }> = [];
  let budgetUndo: Map<string, ThreadBudget> | undefined;
  let fail = options.failCommit ?? false;
  const host: TodoEditorHost = {
    phases: () => cloneTodoPhases(phases),
    commit: (next, actor, commitOptions) => {
      if (fail) return { ok: false, error: "ViBoard: host refused the edit." };
      if (commitOptions?.undo === true && budgetUndo !== undefined) {
        budgets.clear();
        for (const [tag, caps] of budgetUndo) budgets.set(tag, { ...caps });
        budgetUndo = undefined;
      } else {
        budgetUndo = new Map([...budgets].map(([tag, caps]) => [tag, { ...caps }]));
        const nextTags = new Set(deriveTodoTaskTags(next).values());
        for (const tag of [...budgets.keys()]) if (!nextTags.has(tag)) budgets.delete(tag);
      }
      phases = cloneTodoPhases(next);
      commits.push({ phases: cloneTodoPhases(next), actor, ...(commitOptions === undefined ? {} : { options: commitOptions }) });
      return { ok: true };
    },
    taskBudget: tag => budgets.get(tag),
    setTaskBudget: (tag, caps) => {
      if (caps === null) budgets.delete(tag);
      else budgets.set(tag, { ...caps, elapsedMs: 0 });
      budgetWrites.push({ tag, caps });
      return { ok: true };
    },
    notify: text => notifications.push(text),
  };
  const editor = new TodoEditor(host);
  return {
    editor,
    host,
    commits,
    notifications,
    budgets,
    budgetWrites,
    get phases() {
      return phases;
    },
    setPhases(next: TodoPhase[]) {
      phases = cloneTodoPhases(next);
    },
    setFail(value: boolean) {
      fail = value;
    },
  };
}

describe("TodoEditor identity and modes", () => {
  test("starts on the first task, keeps identity across sync and falls back when removed", () => {
    const h = editorHarness();
    expect(h.editor.selection).toEqual({ kind: "task", content: "Fix parser" });
    expect(h.editor.rows().map(row => `${row.kind}:${row.kind === "task" ? row.content : row.name}`)).toEqual([
      "phase:Plan",
      "task:Fix parser",
      "task:Add tests",
      "phase:Ship",
      "task:Write notes",
    ]);
    h.editor.selectTask("Add tests");
    h.editor.sync(h.phases.map(phase => ({ ...phase, tasks: [...phase.tasks] })));
    expect(h.editor.selection).toEqual({ kind: "task", content: "Add tests" });
    h.editor.sync(initialPhases().map(phase => ({ ...phase, tasks: phase.tasks.filter(task => task.content !== "Add tests") })));
    expect(h.editor.selection).toEqual({ kind: "phase", name: "Ship" });
    h.editor.sync([]);
    expect(h.editor.selection).toBeUndefined();
    h.editor.sync(initialPhases());
    expect(h.editor.selection).toEqual({ kind: "task", content: "Fix parser" });
  });

  test("navigation, phase selection, modes and ledger reset per selection", () => {
    const h = editorHarness();
    h.editor.moveSelection(1);
    expect(h.editor.selection).toEqual({ kind: "task", content: "Add tests" });
    h.editor.moveSelection(1);
    expect(h.editor.selection).toEqual({ kind: "phase", name: "Ship" });
    h.editor.selectFirst();
    expect(h.editor.selection).toEqual({ kind: "phase", name: "Plan" });
    h.editor.selectLast();
    expect(h.editor.selection).toEqual({ kind: "task", content: "Write notes" });
    h.editor.pageSelection(-1, 2);
    expect(h.editor.selection).toEqual({ kind: "task", content: "Add tests" });
    h.editor.selectPhase("Plan");
    expect(h.editor.selectedPhaseName()).toBe("Plan");
    h.editor.beginAdd();
    expect(h.editor.prompt?.kind).toBe("add");
    h.editor.setMode("conversation");
    expect(h.editor.mode).toBe("conversation");
    expect(h.editor.prompt).toBeUndefined();
    h.editor.showLedger();
    expect(h.editor.view).toBe("ledger");
    expect(h.editor.mode).toBe("editor");
    h.editor.toggleLedger();
    expect(h.editor.view).toBe("list");
    h.editor.toggleLedger();
    expect(h.editor.view).toBe("ledger");
    h.editor.setMode("conversation");
    h.editor.resetForSelection();
    expect(h.editor.mode).toBe("editor");
    expect(h.editor.view).toBe("list");
    expect(h.editor.selection).toEqual({ kind: "task", content: "Fix parser" });
  });

  test("todoEditorRows projects done/total phase counts and tags", () => {
    const phases: TodoPhase[] = [
      { name: "A", tasks: [{ content: "One", status: "completed" }, { content: "Two", status: "abandoned" }] },
    ];
    const rows = todoEditorRows(phases, { kind: "task", content: "Two" });
    expect(rows[0]).toMatchObject({ kind: "phase", name: "A", done: 2, total: 2, selected: false });
    expect(rows[1]).toMatchObject({ kind: "task", content: "One", tag: "task-one", selected: false });
    expect(rows[2]).toMatchObject({ kind: "task", content: "Two", tag: "task-two", selected: true });
  });
});

describe("TodoEditor prompts, confirm, undo and retention", () => {
  test("add, new phase, rename and delete prompts commit with selection following identity", () => {
    const h = editorHarness();
    h.editor.selectPhase("Plan");
    h.editor.beginAdd();
    expect(h.editor.prompt).toMatchObject({ kind: "add", label: "Add task:", targetPhase: "Plan" });
    h.editor.setPromptText("Ship it");
    expect(h.editor.submitPrompt()).toBe(true);
    expect(h.editor.prompt).toBeUndefined();
    expect(h.editor.selection).toEqual({ kind: "task", content: "Ship it" });
    expect(h.commits.at(-1)!.actor).toBe("operator-editor");
    expect(h.phases[0]!.tasks.at(-1)).toEqual({ content: "Ship it", status: "pending" });

    h.editor.beginNewPhase();
    expect(h.editor.prompt).toMatchObject({ kind: "phase", label: "New phase:" });
    h.editor.setPromptText("Verify");
    expect(h.editor.submitPrompt()).toBe(true);
    expect(h.editor.selection).toEqual({ kind: "phase", name: "Verify" });

    h.editor.beginRename();
    h.editor.setPromptText("Check");
    expect(h.editor.submitPrompt()).toBe(true);
    expect(h.editor.selection).toEqual({ kind: "phase", name: "Check" });
    expect(h.phases.at(-1)!.name).toBe("Check");

    h.editor.selectTask("Fix parser");
    h.editor.beginRename();
    h.editor.setPromptText("Fix lexer");
    expect(h.editor.submitPrompt()).toBe(true);
    expect(h.editor.selection).toEqual({ kind: "task", content: "Fix lexer" });

    h.editor.beginDelete();
    expect(h.editor.prompt).toMatchObject({ kind: "confirm-delete", label: 'Delete task "Fix lexer"' });
    expect(h.editor.prompt?.label).not.toContain("Enter to confirm");
    expect(h.editor.confirmDelete()).toBe(true);
    expect(h.editor.prompt).toBeUndefined();
    expect(h.editor.selection).toEqual({ kind: "task", content: "Add tests" });
    expect(h.phases[0]!.tasks.map(task => task.content)).not.toContain("Fix lexer");
  });

  test("phase delete confirms with task count, cancels cleanly, and undo restores tasks and budgets", () => {
    const h = editorHarness();
    h.editor.selectTask("Fix parser");
    h.editor.beginBudget();
    h.editor.setBudgetDraft("tokens", "1000");
    expect(h.editor.submitBudget()).toBe(true);
    expect(h.budgets.get("task-fix-parser")).toEqual({ tokens: 1000, cost: null, seconds: null, elapsedMs: 0 });

    h.editor.selectPhase("Ship");
    h.editor.beginDelete();
    expect(h.editor.prompt).toMatchObject({ kind: "confirm-delete", label: 'Delete phase "Ship" and 1 task' });
    h.editor.cancelPrompt();
    expect(h.editor.prompt).toBeUndefined();
    expect(h.phases[1]).toEqual({ name: "Ship", tasks: [{ content: "Write notes", status: "pending" }] });
    expect(h.commits).toHaveLength(0);

    h.editor.selectPhase("Plan");
    h.editor.beginDelete();
    expect(h.editor.prompt).toMatchObject({ kind: "confirm-delete", label: 'Delete phase "Plan" and 2 tasks' });
    expect(h.editor.prompt?.label).not.toContain("Enter to confirm");
    expect(h.editor.confirmDelete()).toBe(true);
    expect(h.editor.prompt).toBeUndefined();
    expect(h.phases).toEqual([{ name: "Ship", tasks: [{ content: "Write notes", status: "pending" }] }]);
    expect(h.editor.selection).toEqual({ kind: "phase", name: "Ship" });
    expect(h.budgets.has("task-fix-parser")).toBe(false);

    expect(h.editor.canUndo).toBe(true);
    expect(h.editor.undo()).toBe(true);
    expect(h.phases).toEqual(initialPhases());
    expect(h.editor.selection).toEqual({ kind: "phase", name: "Plan" });
    expect(h.budgets.get("task-fix-parser")).toEqual({ tokens: 1000, cost: null, seconds: null, elapsedMs: 0 });
    expect(h.commits.at(-1)!.options).toEqual({ undo: true, action: "undo" });
    expect(h.editor.canUndo).toBe(false);
  });

  test("deleting the only phase leaves an empty checklist and undo restores it", () => {
    const only: TodoPhase[] = [{ name: "Only", tasks: [] }];
    const h = editorHarness({ phases: only });
    expect(h.editor.selection).toEqual({ kind: "phase", name: "Only" });
    h.editor.beginDelete();
    expect(h.editor.prompt).toMatchObject({ kind: "confirm-delete", label: 'Delete phase "Only"' });
    expect(h.editor.confirmDelete()).toBe(true);
    expect(h.phases).toEqual([]);
    expect(h.editor.selection).toBeUndefined();
    expect(h.editor.rows()).toEqual([]);
    expect(h.editor.canUndo).toBe(true);
    expect(h.editor.undo()).toBe(true);
    expect(h.phases).toEqual(only);
    expect(h.editor.selection).toEqual({ kind: "phase", name: "Only" });
  });

  test("invalid input and changed host list keep the prompt buffer for correction", () => {
    const h = editorHarness();
    h.editor.beginAdd();
    h.editor.setPromptText("   ");
    expect(h.editor.submitPrompt()).toBe(false);
    expect(h.editor.prompt?.text).toBe("   ");
    expect(h.notifications.at(-1)).toContain("cannot be empty");

    h.editor.setPromptText("New task");
    h.setPhases(
      initialPhases().map((phase, index) =>
        index === 0 ? { ...phase, tasks: [...phase.tasks, { content: "External", status: "pending" }] } : phase,
      ),
    );
    expect(h.editor.submitPrompt()).toBe(false);
    expect(h.editor.prompt?.kind).toBe("add");
    expect(h.editor.prompt?.text).toBe("New task");
    expect(h.commits).toHaveLength(0);
    expect(h.notifications.at(-1)).toContain("changed while editing");

    h.editor.sync();
    h.setFail(true);
    h.editor.beginAdd();
    h.editor.setPromptText("Will fail");
    expect(h.editor.submitPrompt()).toBe(false);
    expect(h.editor.prompt?.kind).toBe("add");
    expect(h.notifications.at(-1)).toContain("host refused");
    h.setFail(false);
    h.editor.cancelPrompt();
    expect(h.editor.prompt).toBeUndefined();
  });

  test("rename/phase failures keep the prompt open and same-text rename closes cleanly", () => {
    const h = editorHarness({ failCommit: true });
    h.editor.beginNewPhase();
    h.editor.setPromptText("New");
    expect(h.editor.submitPrompt()).toBe(false);
    expect(h.editor.prompt?.kind).toBe("phase");
    expect(h.editor.prompt?.text).toBe("New");

    h.editor.cancelPrompt();
    h.editor.selectTask("Fix parser");
    h.editor.beginRename();
    expect(h.editor.prompt?.text).toBe("Fix parser");
    h.editor.setPromptText("Fix lexer");
    expect(h.editor.submitPrompt()).toBe(false);
    expect(h.editor.prompt?.kind).toBe("rename");

    h.setFail(false);
    h.editor.setPromptText("Fix parser");
    expect(h.editor.submitPrompt()).toBe(true);
    expect(h.editor.prompt).toBeUndefined();
    expect(h.commits).toHaveLength(0);
  });

  test("toggle/start/drop and phase operations mutate through the host seam", () => {
    const h = editorHarness();
    expect(h.editor.toggleCompleted()).toBe(true);
    expect(h.phases[0]!.tasks[0]!.status).toBe("completed");
    expect(h.editor.toggleAbandoned()).toBe(true);
    expect(h.phases[0]!.tasks[0]!.status).toBe("abandoned");
    expect(h.editor.toggleAbandoned()).toBe(true);
    expect(h.phases[0]!.tasks[0]!.status).toBe("pending");
    expect(h.editor.startSelected()).toBe(true);
    expect(h.phases[0]!.tasks[0]!.status).toBe("in_progress");
    h.editor.selectTask("Add tests");
    expect(h.editor.startSelected()).toBe(true);
    expect(h.phases[0]!.tasks.map(task => task.status)).toEqual(["pending", "in_progress"]);
    h.editor.selectPhase("Ship");
    expect(h.editor.toggleCompleted()).toBe(true);
    expect(h.phases[1]!.tasks[0]!.status).toBe("completed");
    h.editor.selectTask("Write notes");
    expect(h.editor.reorder(-1)).toBe(true);
    expect(h.phases[0]!.tasks.map(task => task.content)).toEqual(["Fix parser", "Add tests", "Write notes"]);
    expect(h.editor.reorder(-1)).toBe(true);
    expect(h.editor.reorder(-1)).toBe(true);
    expect(h.editor.reorder(-1)).toBe(false);
  });

  test("reorder crosses phases, keeps active status and selection, and undo restores", () => {
    const h = editorHarness();
    expect(h.editor.reorder(1)).toBe(true);
    expect(h.phases[0]!.tasks.map(task => task.content)).toEqual(["Add tests", "Fix parser"]);
    expect(h.editor.selection).toEqual({ kind: "task", content: "Fix parser" });
    expect(h.editor.reorder(1)).toBe(true);
    expect(h.phases).toEqual([
      { name: "Plan", tasks: [{ content: "Add tests", status: "pending" }] },
      { name: "Ship", tasks: [{ content: "Fix parser", status: "pending" }, { content: "Write notes", status: "pending" }] },
    ]);
    expect(h.editor.canUndo).toBe(true);
    expect(h.editor.undo()).toBe(true);
    expect(h.phases).toEqual([
      { name: "Plan", tasks: [{ content: "Add tests", status: "pending" }, { content: "Fix parser", status: "pending" }] },
      { name: "Ship", tasks: [{ content: "Write notes", status: "pending" }] },
    ]);
    expect(h.editor.selection).toEqual({ kind: "task", content: "Fix parser" });
    expect(h.editor.canUndo).toBe(false);
    expect(h.editor.undo()).toBe(false);
    // No-op reorder writes nothing.
    h.editor.selectTask("Write notes");
    const before = h.commits.length;
    expect(h.editor.reorder(1)).toBe(false);
    expect(h.commits).toHaveLength(before);
  });

  test("undo is refused once the host list diverges from the post-commit fingerprint", () => {
    const h = editorHarness();
    expect(h.editor.toggleCompleted()).toBe(true);
    const committed = h.phases;
    h.setPhases([...committed, { name: "Other", tasks: [] }]);
    expect(h.editor.canUndo).toBe(false);
    expect(h.editor.undo()).toBe(false);
    expect(h.editor.phases).toEqual(committed);
  });
});

describe("TodoEditor budget prompt", () => {
  test("three fields validate, advance, write caps and clear/remove", () => {
    const h = editorHarness();
    h.editor.beginBudget();
    expect(h.editor.budgetPrompt).toMatchObject({ task: "Fix parser", tag: "task-fix-parser", field: "tokens" });
    h.editor.setBudgetDraft("tokens", "bad");
    expect(h.editor.submitBudgetField()).toBe(false);
    expect(h.editor.budgetPrompt?.field).toBe("tokens");
    expect(h.editor.budgetPrompt?.error).toBeDefined();
    h.editor.setBudgetDraft("tokens", "1000");
    expect(h.editor.submitBudgetField()).toBe(true);
    expect(h.editor.budgetPrompt?.field).toBe("cost");
    h.editor.setBudgetDraft("cost", "$2");
    expect(h.editor.submitBudgetField()).toBe(true);
    expect(h.editor.budgetPrompt?.field).toBe("seconds");
    h.editor.setBudgetDraft("seconds", "60s");
    expect(h.editor.submitBudgetField()).toBe(true);
    expect(h.editor.budgetPrompt).toBeUndefined();
    expect(h.budgetWrites.at(-1)).toEqual({
      tag: "task-fix-parser",
      caps: { tokens: 1000, cost: 2, seconds: 60 },
    });

    h.editor.beginBudget();
    expect(h.editor.budgetDraft("tokens")).toBe("1000");
    expect(h.editor.budgetDraft("cost")).toBe("2");
    expect(h.editor.budgetDraft("seconds")).toBe("60s");
    h.editor.setBudgetDraft("tokens", "");
    h.editor.setBudgetDraft("cost", "0");
    h.editor.setBudgetDraft("seconds", "");
    expect(h.editor.submitBudget()).toBe(true);
    expect(h.budgetWrites.at(-1)).toEqual({ tag: "task-fix-parser", caps: null });
    expect(h.budgets.has("task-fix-parser")).toBe(false);
  });

  test("budget prompt refuses a missing task selection and changed list", () => {
    const h = editorHarness({ phases: [] });
    h.editor.beginBudget();
    expect(h.editor.budgetPrompt).toBeUndefined();
    expect(h.notifications.at(-1)).toContain("select a task");
    h.setPhases(initialPhases());
    h.editor.sync();
    h.editor.selectPhase("Plan");
    h.editor.beginBudget();
    expect(h.editor.budgetPrompt).toBeUndefined();

    h.editor.selectTask("Fix parser");
    h.editor.beginBudget();
    h.setPhases(initialPhases().map(phase => ({ ...phase, tasks: [...phase.tasks, { content: "Extra", status: "pending" }] })));
    expect(h.editor.submitBudget()).toBe(false);
    expect(h.editor.budgetPrompt?.error).toContain("changed while editing");
    h.setPhases(initialPhases());
    h.editor.setBudgetDraft("tokens", "10");
    expect(h.editor.submitBudgetField()).toBe(true);
    expect(h.editor.budgetPrompt?.field).toBe("cost");
  });
});

describe("TodoEditor drag state", () => {
  test("dragStart/dragTarget/dragRelease moves cross-phase and same-position is a no-op", () => {
    const h = editorHarness();
    h.editor.dragStart("Fix parser");
    expect(h.editor.selection).toEqual({ kind: "task", content: "Fix parser" });
    expect(h.editor.drag?.originPhase).toBe("Plan");
    h.editor.dragTarget("Ship", 0);
    expect(h.editor.drag?.target).toEqual({ phase: "Ship", index: 0 });
    expect(h.editor.dragRelease()).toBe(true);
    expect(h.editor.drag).toBeUndefined();
    expect(h.phases).toEqual([
      { name: "Plan", tasks: [{ content: "Add tests", status: "pending" }] },
      {
        name: "Ship",
        tasks: [
          { content: "Fix parser", status: "pending" },
          { content: "Write notes", status: "pending" },
        ],
      },
    ]);
    expect(h.editor.selection).toEqual({ kind: "task", content: "Fix parser" });

    h.editor.dragStart("Fix parser");
    h.editor.dragTarget("Ship", 0);
    expect(h.editor.dragRelease()).toBe(false);
    h.editor.dragStart("Fix parser");
    h.editor.dragTarget("Plan", 1);
    expect(h.editor.dragRelease()).toBe(true);
    expect(h.phases[0]!.tasks.map(task => task.content)).toEqual(["Add tests", "Fix parser"]);
  });

  test("dragCancel, vanished content and missing target cancel cleanly", () => {
    const h = editorHarness();
    h.editor.dragStart("Fix parser");
    h.editor.dragCancel();
    expect(h.editor.drag).toBeUndefined();
    h.editor.dragStart("Fix parser");
    expect(h.editor.dragRelease()).toBe(false);
    h.editor.dragStart("Fix parser");
    h.editor.sync(initialPhases().map(phase => ({ ...phase, tasks: phase.tasks.filter(task => task.content !== "Fix parser") })));
    expect(h.editor.drag).toBeUndefined();
    h.editor.dragStart("Add tests");
    h.editor.dragTarget("Missing", 0);
    expect(h.editor.drag?.target).toBeUndefined();
    h.editor.dragTarget("Ship", 0);
    h.setPhases(initialPhases().map(phase => ({ ...phase, tasks: phase.tasks.filter(task => task.content !== "Add tests") })));
    expect(h.editor.dragRelease()).toBe(false);
    expect(h.commits).toHaveLength(0);
  });
});

describe("TODO board interactions", () => {
  function boardHarness(options: { phases?: TodoPhase[]; drafts?: Map<string, string> } = {}) {
    const boardState: BoardState = createBoard();
    const event = buildTodoThreadEvent(boardState, 10);
    applyEvent(boardState, event);
    let phases = cloneTodoPhases(options.phases ?? initialPhases());
    const commits: Array<{ phases: TodoPhase[]; actor: TodoActorSource }> = [];
    const budgets = new Map<string, { tokens: number | null; cost: number | null; seconds: number | null }>();
    const budgetWrites: Array<{ tag: string; caps: BudgetCaps | null }> = [];
    const recalls: string[] = [];
    const drafts = options.drafts ?? new Map<string, string>();
    let renders = 0;
    const host = fakeHost(40, 120);
    host.requestRender = () => {
      renders += 1;
    };
    const deps: BoardViewDeps = {
      host,
      theme: fakeTheme(),
      board: () => boardState,
      drafts: () => drafts,
      saveDraft: (id, text) => {
        drafts.set(id, text);
      },
      paneShapes: () => new Map(),
      savePaneShape: () => {},
      stream: () => ({ blocks: [], active: false, updatedAt: undefined }),
      sendReply: async () => ({ ok: true }),
      sendForm: async () => ({ ok: true }),
      cwd: "/tmp/viboard",
      done: () => {},
      markdown: hostMarkdown,
      todoPhases: () => phases,
      todoLedger: () => [],
      commitTodo: (next, actor) => {
        phases = cloneTodoPhases(next);
        commits.push({ phases: cloneTodoPhases(next), actor });
        return { ok: true };
      },
      todoTaskBudget: tag => {
        const caps = budgets.get(tag);
        const spend = { tokens: 0, cost: 0 };
        const budget = caps === undefined ? null : { ...caps, elapsedMs: 0 };
        return todoTaskBudgetView(budget, spend, 0);
      },
      setTodoTaskBudget: (tag, caps) => {
        if (caps === null) budgets.delete(tag);
        else budgets.set(tag, caps);
        budgetWrites.push({ tag, caps });
        return { ok: true };
      },
      recallQueued: () => {
        recalls.push("recalled");
        return "queued prompt";
      },
      initialThreadId: event.id,
      initialFocus: "conversation",
    };
    const view = new BoardView(deps);
    view.focused = true;
    return {
      view,
      boardState,
      event,
      commits,
      budgetWrites,
      recalls,
      drafts,
      get phases() {
        return phases;
      },
      get renders() {
        return renders;
      },
    };
  }

  function plainRow(view: BoardView, needle: string, occurrence = "right"): { row: number; col: number; line: string } {
    const lines = view.render(120).map(line => line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, ""));
    const header = lines.findIndex(line => line.includes("TODO ·"));
    const rightStart = lines[header]!.indexOf("TODO ·");
    for (let index = 0; index < lines.length; index += 1) {
      const haystack = occurrence === "right" ? lines[index]!.slice(rightStart) : lines[index]!;
      if (haystack.includes(needle)) {
        const at = occurrence === "right" ? lines[index]!.indexOf(needle, rightStart) : lines[index]!.indexOf(needle);
        return { row: index + 1, col: at + 1, line: lines[index]! };
      }
    }
    throw new Error(`row not found: ${needle}`);
  }

  test("editor keys toggle/start/drop, add prompt, ctrl and ctrl+shift reorder, and conversation recall", () => {
    const h = boardHarness();
    h.view.focused = true;
    h.view.render(120);
    // ctrl+down swaps Fix parser and Add tests in the editor.
    h.view.handleInput("\x1b[1;5B");
    expect(h.phases[0]!.tasks.map(task => task.content)).toEqual(["Add tests", "Fix parser"]);
    // ctrl+shift+up is the backup chord and moves the selected task back.
    h.view.handleInput("\x1b[1;6A");
    expect(h.phases[0]!.tasks.map(task => task.content)).toEqual(["Fix parser", "Add tests"]);
    expect(h.recalls).toHaveLength(0);

    // Space toggles completed, s starts, x drops; selection remains on the task.
    h.view.handleInput(" ");
    expect(h.phases[0]!.tasks[0]!.status).toBe("completed");
    h.view.handleInput("s");
    expect(h.phases[0]!.tasks[0]!.status).toBe("in_progress");
    h.view.handleInput("x");
    expect(h.phases[0]!.tasks[0]!.status).toBe("abandoned");
    h.view.handleInput("x");
    expect(h.phases[0]!.tasks[0]!.status).toBe("pending");

    // Add task prompt is labeled and Enter commits through the board seam.
    h.view.handleInput("a");
    expect(h.view.render(120).map(line => line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "")).join("\n")).toContain("Add task:");
    for (const char of "New task") h.view.handleInput(char);
    h.view.render(120);
    h.view.handleInput("\r");
    expect(h.phases[0]!.tasks.at(-1)).toEqual({ content: "New task", status: "pending" });
    expect(h.commits.at(-1)!.actor).toBe("operator-editor");

    // c switches to conversation; c toggles back; empty-composer ctrl+up recalls instead of reordering.
    h.view.handleInput("c");
    h.view.handleInput("\t");
    h.view.handleInput("\x1b[1;5A");
    expect(h.recalls).toHaveLength(1);
    expect(h.view.render(120).map(line => line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "")).join("\n")).toContain(
      "queued prompt",
    );
    for (const char of "hello") h.view.handleInput(char);
    // Clearing the composer lets Escape return to the checklist editor.
    for (let step = 0; step < 40; step += 1) h.view.handleInput("\x7f");
    h.view.handleInput("\x1b");
    const lines = h.view.render(120).map(line => line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "")).join("\n");
    expect(lines).toContain("TODO ·");
  });

  test("conversation mode c toggles back to the editor when the composer is empty", () => {
    const h = boardHarness();
    h.view.render(120);
    h.view.handleInput("c");
    h.view.render(120);
    expect(h.view.render(120).map(line => line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "")).join("\n")).not.toContain("Plan (0/2)");
    h.view.handleInput("c");
    expect(h.view.render(120).map(line => line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "")).join("\n")).toContain("Plan (0/2)");
  });

  test("mouse glyph press toggles completed and drag paints an insertion bar then commits", () => {
    const h = boardHarness();
    h.view.render(120);
    const glyph = plainRow(h.view, "☐ Add tests");
    h.view.handleInput(`\x1b[<0;${glyph.col};${glyph.row}M`);
    expect(h.phases[0]!.tasks[1]!.status).toBe("completed");

    // Drag Fix parser onto the Ship phase header (drop appends to that phase).
    h.view.render(120);
    const taskRow = plainRow(h.view, "Fix parser");
    const ship = plainRow(h.view, "Ship (0/1)");
    // Press on the task text, not the glyph, then move over the Ship header; motion paints the insertion bar.
    h.view.handleInput(`\x1b[<0;${taskRow.col};${taskRow.row}M`);
    h.view.handleInput(`\x1b[<32;${ship.col};${ship.row}M`);
    expect(h.view.render(120).map(line => line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "")).join("\n")).toContain("┃");
    h.view.handleInput(`\x1b[<0;${ship.col};${ship.row}m`);
    expect(h.phases[1]!.tasks.at(-1)).toEqual({ content: "Fix parser", status: "pending" });
  });
});
