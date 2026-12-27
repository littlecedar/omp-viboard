import { parseBudgetField, type BudgetCaps, type ThreadBudget } from "./state";
import {
  DEFAULT_TODO_PHASE,
  addTodoPhase,
  appendTodoTask,
  cloneTodoPhases,
  deriveTodoTaskTags,
  findTodoPhaseFuzzy,
  moveTodoTask,
  moveTodoTaskTo,
  removeTodoPhase,
  removeTodoTask,
  renameTodoPhase,
  renameTodoTask,
  setTodoPhaseStatus,
  setTodoTaskStatus,
  todoPhasesFingerprint,
  toggleTodoPhaseAbandoned,
  toggleTodoPhaseCompleted,
  toggleTodoTaskAbandoned,
  toggleTodoTaskCompleted,
  type TodoActorSource,
  type TodoMutation,
  type TodoPhase,
  type TodoStatus,
  type TodoTask,
} from "./todo";

export type TodoEditorMode = "editor" | "conversation";
export type TodoEditorView = "list" | "ledger";
export type TodoBudgetField = "tokens" | "cost" | "seconds";
export const TODO_BUDGET_FIELDS: readonly TodoBudgetField[] = ["tokens", "cost", "seconds"];

export type TodoSelection =
  | { kind: "task"; content: string }
  | { kind: "phase"; name: string }
  | undefined;

export type TodoPrompt =
  | { kind: "add"; label: string; text: string; targetPhase: string; baseFingerprint: string }
  | { kind: "phase"; label: string; text: string; baseFingerprint: string }
  | {
      kind: "rename";
      label: string;
      text: string;
      target: { kind: "task"; content: string } | { kind: "phase"; name: string };
      baseFingerprint: string;
    }
  | {
      kind: "confirm-delete";
      label: string;
      text: string;
      target: { kind: "task"; content: string } | { kind: "phase"; name: string };
      baseFingerprint: string;
    };

export interface TodoBudgetPrompt {
  task: string;
  tag: string;
  field: TodoBudgetField;
  values: Record<TodoBudgetField, string>;
  baseFingerprint: string;
  error?: string;
}

export interface TodoDragState {
  content: string;
  originPhase: string;
  originIndex: number;
  target?: { phase: string; index: number };
}

export interface TodoEditorRowPhase {
  kind: "phase";
  name: string;
  index: number;
  done: number;
  total: number;
  selected: boolean;
}
export interface TodoEditorRowTask {
  kind: "task";
  content: string;
  status: TodoStatus;
  phase: string;
  index: number;
  tag: string;
  selected: boolean;
}
export type TodoEditorRow = TodoEditorRowPhase | TodoEditorRowTask;

export interface TodoEditorCommitOptions {
  undo?: boolean;
  action?: string;
  removed?: boolean;
}

/** The editor's view of the host list and its commit/budget seams; BoardView and tests inject it. */
export interface TodoEditorHost {
  phases(): readonly TodoPhase[];
  commit(
    phases: TodoPhase[],
    actor: TodoActorSource,
    options?: TodoEditorCommitOptions,
  ): { ok: true } | { ok: false; error: string };
  taskBudget?(tag: string): ThreadBudget | undefined;
  setTaskBudget?(tag: string, caps: BudgetCaps | null): { ok: true } | { ok: false; error: string };
  notify?(text: string, level: "info" | "error"): void;
}

function taskLocation(phases: readonly TodoPhase[], content: string): { phase: string; index: number; task: TodoTask } | undefined {
  for (const phase of phases) {
    const index = phase.tasks.findIndex(task => task.content === content);
    if (index >= 0) return { phase: phase.name, index, task: phase.tasks[index]! };
  }
  return undefined;
}

function flatRows(phases: readonly TodoPhase[], selection: TodoSelection): TodoEditorRow[] {
  const tags = deriveTodoTaskTags(phases);
  const rows: TodoEditorRow[] = [];
  phases.forEach((phase, index) => {
    rows.push({
      kind: "phase",
      name: phase.name,
      index,
      done: phase.tasks.filter(task => task.status === "completed" || task.status === "abandoned").length,
      total: phase.tasks.length,
      selected: selection?.kind === "phase" && selection.name === phase.name,
    });
    phase.tasks.forEach((task, taskIndex) => {
      rows.push({
        kind: "task",
        content: task.content,
        status: task.status,
        phase: phase.name,
        index: taskIndex,
        tag: tags.get(task.content) ?? "",
        selected: selection?.kind === "task" && selection.content === task.content,
      });
    });
  });
  return rows;
}

/** Rows of the checklist in draw order: each phase header followed by its tasks. */
export function todoEditorRows(phases: readonly TodoPhase[], selection: TodoSelection): TodoEditorRow[] {
  return flatRows(phases, selection);
}

/**
 * Pure-ish editor machine for the selected TODO thread: selection identity, editor/conversation
 * modes, one-line prompts and inline confirm, budget prompt, drag/reorder state, and one-level undo
 * guarded by the post-commit fingerprint of the host list.
 */
export class TodoEditor {
  readonly #host: TodoEditorHost;
  #phases: TodoPhase[] = [];
  #selection: TodoSelection;
  #mode: TodoEditorMode = "editor";
  #view: TodoEditorView = "list";
  #prompt: TodoPrompt | undefined;
  #budgetPrompt: TodoBudgetPrompt | undefined;
  #drag: TodoDragState | undefined;
  #undo: { phases: TodoPhase[]; post: string; selection: TodoSelection } | undefined;

  constructor(host: TodoEditorHost) {
    this.#host = host;
    this.#phases = cloneTodoPhases(host.phases());
    this.#selection = this.#defaultSelection();
  }

  get phases(): readonly TodoPhase[] {
    return this.#phases;
  }
  get selection(): TodoSelection {
    return this.#selection;
  }
  get mode(): TodoEditorMode {
    return this.#mode;
  }
  get view(): TodoEditorView {
    return this.#view;
  }
  get prompt(): TodoPrompt | undefined {
    return this.#prompt;
  }
  get budgetPrompt(): TodoBudgetPrompt | undefined {
    return this.#budgetPrompt;
  }
  get drag(): TodoDragState | undefined {
    return this.#drag;
  }
  get canUndo(): boolean {
    return this.#undo !== undefined && todoPhasesFingerprint(this.#host.phases()) === this.#undo.post;
  }
  get activePrompt(): TodoPrompt | TodoBudgetPrompt | undefined {
    return this.#prompt ?? this.#budgetPrompt;
  }

  rows(): TodoEditorRow[] {
    return flatRows(this.#phases, this.#selection);
  }
  rowIndex(): number {
    const rows = this.rows();
    const selection = this.#selection;
    if (selection?.kind === "task") {
      return rows.findIndex(row => row.kind === "task" && row.content === selection.content);
    }
    if (selection?.kind === "phase") {
      return rows.findIndex(row => row.kind === "phase" && row.name === selection.name);
    }
    return -1;
  }
  selectedTaskContent(): string | undefined {
    return this.#selection?.kind === "task" ? this.#selection.content : undefined;
  }
  selectedPhaseName(): string | undefined {
    if (this.#selection?.kind === "phase") return this.#selection.name;
    if (this.#selection?.kind === "task") return taskLocation(this.#phases, this.#selection.content)?.phase;
    return undefined;
  }
  selectedTag(): string | undefined {
    const content = this.selectedTaskContent();
    if (content === undefined) return undefined;
    return deriveTodoTaskTags(this.#phases).get(content);
  }

  #defaultSelection(): TodoSelection {
    const firstTask = this.#phases.flatMap(phase => phase.tasks)[0];
    if (firstTask !== undefined) return { kind: "task", content: firstTask.content };
    return this.#phases[0] === undefined ? undefined : { kind: "phase", name: this.#phases[0].name };
  }

  /** Pull the host list; keep selection identity, cancel a drag whose content vanished, and reset invalid prompts. */
  sync(phases: readonly TodoPhase[] = this.#host.phases()): void {
    const before = this.#phases;
    const selection = this.#selection;
    const beforeRows = flatRows(before, selection);
    const beforeIndex =
      selection === undefined
        ? -1
        : beforeRows.findIndex(row =>
            selection.kind === "task"
              ? row.kind === "task" && row.content === selection.content
              : row.kind === "phase" && row.name === selection.name,
          );
    const changed = todoPhasesFingerprint(before) !== todoPhasesFingerprint(phases);
    this.#phases = cloneTodoPhases(phases);
    if (selection !== undefined) {
      const exists =
        selection.kind === "task"
          ? taskLocation(this.#phases, selection.content) !== undefined
          : this.#phases.some(phase => phase.name === selection.name);
      if (!exists) {
        const rows = this.rows();
        const next = rows[Math.min(Math.max(0, beforeIndex), Math.max(0, rows.length - 1))];
        this.#selection =
          next === undefined
            ? undefined
            : next.kind === "task"
              ? { kind: "task", content: next.content }
              : { kind: "phase", name: next.name };
        if (this.#selection === undefined) this.#selection = this.#defaultSelection();
      }
    } else if (changed) {
      this.#selection = this.#defaultSelection();
    }
    if (this.#drag !== undefined && taskLocation(this.#phases, this.#drag.content) === undefined) {
      this.#drag = undefined;
    }
    if (this.#prompt !== undefined && this.#prompt.kind !== "confirm-delete" && changed) {
      // Buffers stay open: submit resolves names and refuses if the list changed underneath.
    }
    if (this.#budgetPrompt !== undefined && taskLocation(this.#phases, this.#budgetPrompt.task) === undefined) {
      // Keep the prompt for its error state; submit refuses an absent task.
    }
  }

  select(selection: TodoSelection): void {
    this.#selection = selection;
  }
  selectTask(content: string): void {
    if (taskLocation(this.#phases, content) !== undefined) this.#selection = { kind: "task", content };
  }
  selectPhase(name: string): void {
    if (this.#phases.some(phase => phase.name === name)) this.#selection = { kind: "phase", name };
  }
  selectRow(index: number): void {
    const rows = this.rows();
    if (rows.length === 0) {
      this.#selection = undefined;
      return;
    }
    const row = rows[Math.max(0, Math.min(rows.length - 1, index))];
    if (row === undefined) return;
    this.#selection = row.kind === "task" ? { kind: "task", content: row.content } : { kind: "phase", name: row.name };
  }
  moveSelection(delta: number): void {
    const at = this.rowIndex();
    this.selectRow((at < 0 ? 0 : at) + delta);
  }
  pageSelection(delta: number, pageRows: number): void {
    this.selectRow(this.rowIndex() + Math.sign(delta) * Math.max(1, pageRows));
  }
  selectFirst(): void {
    this.selectRow(0);
  }
  selectLast(): void {
    this.selectRow(this.rows().length - 1);
  }

  setMode(mode: TodoEditorMode): void {
    this.#mode = mode;
    if (mode === "conversation") {
      this.#prompt = undefined;
      this.#budgetPrompt = undefined;
      this.#drag = undefined;
    }
  }
  toggleMode(): void {
    this.setMode(this.#mode === "editor" ? "conversation" : "editor");
  }
  /** Reset the per-selection view: mode back to the editor and ledger back to the list. */
  resetForSelection(): void {
    this.#mode = "editor";
    this.#view = "list";
    this.#prompt = undefined;
    this.#budgetPrompt = undefined;
    this.#drag = undefined;
    this.#selection = this.#defaultSelection();
  }
  showLedger(): void {
    this.#view = "ledger";
    this.#mode = "editor";
  }
  toggleLedger(): void {
    this.#view = this.#view === "ledger" ? "list" : "ledger";
  }

  #notify(text: string, level: "info" | "error" = "error"): void {
    this.#host.notify?.(text, level);
  }

  #commit(
    next: TodoPhase[],
    options: TodoEditorCommitOptions & { selection?: TodoSelection; actor?: TodoActorSource } = {},
  ): boolean {
    if (todoPhasesFingerprint(this.#phases) === todoPhasesFingerprint(next)) return false;
    const prior = cloneTodoPhases(this.#phases);
    const result = this.#host.commit(cloneTodoPhases(next), options.actor ?? "operator-editor", options);
    if (!result.ok) {
      this.#notify(result.error, "error");
      return false;
    }
    if (options.undo === true) this.#undo = undefined;
    else {
      this.#undo = {
        phases: prior,
        post: todoPhasesFingerprint(next),
        selection: this.#selection,
      };
    }
    this.#phases = cloneTodoPhases(next);
    if (options.selection !== undefined) this.#selection = options.selection;
    this.sync(this.#phases);
    return true;
  }

  #mutate(result: TodoMutation, selection?: TodoSelection): boolean {
    if (!result.ok) {
      this.#notify(result.error, "error");
      return false;
    }
    if (!result.changed) return false;
    return this.#commit(result.phases, { selection });
  }

  toggleCompleted(): boolean {
    const selection = this.#selection;
    if (selection === undefined) return false;
    if (selection.kind === "phase") return this.#mutate(toggleTodoPhaseCompleted(this.#phases, selection.name), selection);
    const result = toggleTodoTaskCompleted(this.#phases, selection.content);
    return this.#mutate(result, selection);
  }

  startSelected(): boolean {
    const selection = this.#selection;
    if (selection === undefined) return false;
    if (selection.kind === "phase") {
      return this.#mutate(setTodoPhaseStatus(this.#phases, selection.name, "in_progress"), selection);
    }
    return this.#mutate(setTodoTaskStatus(this.#phases, selection.content, "in_progress"), selection);
  }

  toggleAbandoned(): boolean {
    const selection = this.#selection;
    if (selection === undefined) return false;
    if (selection.kind === "phase") return this.#mutate(toggleTodoPhaseAbandoned(this.#phases, selection.name), selection);
    return this.#mutate(toggleTodoTaskAbandoned(this.#phases, selection.content), selection);
  }

  beginAdd(): void {
    if (this.#mode !== "editor") return;
    const targetPhase = this.selectedPhaseName() ?? this.#phases.at(-1)?.name ?? DEFAULT_TODO_PHASE;
    this.#prompt = {
      kind: "add",
      label: "Add task:",
      text: "",
      targetPhase,
      baseFingerprint: todoPhasesFingerprint(this.#phases),
    };
    this.#budgetPrompt = undefined;
  }

  beginNewPhase(): void {
    if (this.#mode !== "editor") return;
    this.#prompt = {
      kind: "phase",
      label: "New phase:",
      text: "",
      baseFingerprint: todoPhasesFingerprint(this.#phases),
    };
    this.#budgetPrompt = undefined;
  }

  beginRename(): void {
    if (this.#mode !== "editor" || this.#selection === undefined) return;
    const target =
      this.#selection.kind === "task"
        ? { kind: "task" as const, content: this.#selection.content }
        : { kind: "phase" as const, name: this.#selection.name };
    const current =
      target.kind === "task"
        ? taskLocation(this.#phases, target.content)?.task.content ?? ""
        : target.name;
    this.#prompt = {
      kind: "rename",
      label: "Rename:",
      text: current,
      target,
      baseFingerprint: todoPhasesFingerprint(this.#phases),
    };
    this.#budgetPrompt = undefined;
  }

  beginDelete(): void {
    if (this.#mode !== "editor" || this.#selection === undefined) return;
    const target =
      this.#selection.kind === "task"
        ? { kind: "task" as const, content: this.#selection.content }
        : { kind: "phase" as const, name: this.#selection.name };
    let label: string;
    if (target.kind === "task") {
      label = `Delete task "${target.content}"`;
    } else {
      const count = this.#phases.find(phase => phase.name === target.name)?.tasks.length ?? 0;
      label = count === 0 ? `Delete phase "${target.name}"` : `Delete phase "${target.name}" and ${count} ${count === 1 ? "task" : "tasks"}`;
    }
    this.#prompt = {
      kind: "confirm-delete",
      label,
      text: "",
      target,
      baseFingerprint: todoPhasesFingerprint(this.#phases),
    };
    this.#budgetPrompt = undefined;
  }

  confirmDelete(): boolean {
    const prompt = this.#prompt;
    if (prompt?.kind === "confirm-delete") return this.submitPrompt();
    return false;
  }

  beginBudget(): void {
    if (this.#mode !== "editor") return;
    const content = this.selectedTaskContent();
    if (content === undefined) {
      this.#notify("ViBoard: select a task to set its budget.");
      return;
    }
    const tag = deriveTodoTaskTags(this.#phases).get(content);
    if (tag === undefined) return;
    const budget = this.#host.taskBudget?.(tag);
    const values: Record<TodoBudgetField, string> = {
      tokens: budget?.tokens === null || budget?.tokens === undefined ? "" : String(budget.tokens),
      cost: budget?.cost === null || budget?.cost === undefined ? "" : String(budget.cost),
      seconds:
        budget?.seconds === null || budget?.seconds === undefined
          ? ""
          : `${budget.seconds}s`,
    };
    this.#budgetPrompt = {
      task: content,
      tag,
      field: "tokens",
      values,
      baseFingerprint: todoPhasesFingerprint(this.#phases),
    };
    this.#prompt = undefined;
  }

  promptText(): string {
    return this.#prompt?.text ?? "";
  }
  setPromptText(text: string): void {
    if (this.#prompt !== undefined) this.#prompt = { ...this.#prompt, text };
  }

  cancelPrompt(): void {
    this.#prompt = undefined;
    this.#budgetPrompt = undefined;
  }

  /** Submit the open prompt; failures keep the buffer open for correction. */
  submitPrompt(): boolean {
    const prompt = this.#prompt;
    if (prompt === undefined) return false;
    const current = this.#host.phases();
    if (todoPhasesFingerprint(current) !== prompt.baseFingerprint) {
      this.#notify("ViBoard: the todo list changed while editing; review the list and submit again.");
      return false;
    }
    this.#phases = cloneTodoPhases(current);
    if (prompt.kind === "confirm-delete") {
      const target = prompt.target;
      const result =
        target.kind === "task" ? removeTodoTask(this.#phases, target.content) : removeTodoPhase(this.#phases, target.name);
      if (!result.ok) {
        this.#notify(result.error, "error");
        return false;
      }
      if (!result.changed) {
        this.#prompt = undefined;
        return false;
      }
      const rowsBefore = flatRows(this.#phases, target);
      const at = rowsBefore.findIndex(row =>
        target.kind === "task" ? row.kind === "task" && row.content === target.content : row.kind === "phase" && row.name === target.name,
      );
      const rowsAfter = flatRows(result.phases, undefined);
      const next = rowsAfter[Math.min(Math.max(0, at), rowsAfter.length - 1)];
      const selection: TodoSelection =
        next === undefined ? undefined : next.kind === "task" ? { kind: "task", content: next.content } : { kind: "phase", name: next.name };
      if (!this.#commit(result.phases, { selection })) return false;
      this.#prompt = undefined;
      return true;
    }
    const text = prompt.text.trim();
    if (prompt.kind === "add") {
      if (text === "") {
        this.#notify("ViBoard: task text cannot be empty.");
        return false;
      }
      const result = appendTodoTask(this.#phases, text, prompt.targetPhase);
      if (!result.ok) {
        this.#notify(result.error, "error");
        return false;
      }
      if (!this.#commit(result.phases, { selection: { kind: "task", content: text } })) {
        if (todoPhasesFingerprint(this.#phases) !== todoPhasesFingerprint(result.phases)) return false;
      }
      this.#prompt = undefined;
      return true;
    }
    if (prompt.kind === "phase") {
      if (text === "") {
        this.#notify("ViBoard: phase name cannot be empty.");
        return false;
      }
      const result = addTodoPhase(this.#phases, text);
      if (!result.ok) {
        this.#notify(result.error, "error");
        return false;
      }
      const selection: TodoSelection = { kind: "phase", name: text };
      if (!this.#commit(result.phases, { selection })) return false;
      this.#prompt = undefined;
      return true;
    }
    // Rename: resolve the target content/name against the unchanged list.
    if (text === "") {
      this.#notify(prompt.target.kind === "task" ? "ViBoard: task text cannot be empty." : "ViBoard: phase name cannot be empty.");
      return false;
    }
    const target = prompt.target;
    if (target.kind === "task") {
      if (taskLocation(this.#phases, target.content) === undefined) {
        this.#notify("ViBoard: that task no longer exists.");
        return false;
      }
      const result = renameTodoTask(this.#phases, target.content, text);
      if (!result.ok) {
        this.#notify(result.error, "error");
        return false;
      }
      if (!result.changed) {
        this.#prompt = undefined;
        return true;
      }
      const selection: TodoSelection = { kind: "task", content: text };
      if (!this.#commit(result.phases, { selection })) return false;
      this.#prompt = undefined;
      return true;
    }
    if (!this.#phases.some(phase => phase.name === target.name)) {
      this.#notify("ViBoard: that phase no longer exists.");
      return false;
    }
    const result = renameTodoPhase(this.#phases, target.name, text);
    if (!result.ok) {
      this.#notify(result.error, "error");
      return false;
    }
    if (!result.changed) {
      this.#prompt = undefined;
      return true;
    }
    const selection: TodoSelection = { kind: "phase", name: text };
    if (!this.#commit(result.phases, { selection })) return false;
    this.#prompt = undefined;
    return true;
  }

  // ---------------------------------------------------------------------------
  // Budget prompt
  // ---------------------------------------------------------------------------

  setBudgetDraft(field: TodoBudgetField, text: string): void {
    if (this.#budgetPrompt === undefined) return;
    this.#budgetPrompt = {
      ...this.#budgetPrompt,
      values: { ...this.#budgetPrompt.values, [field]: text },
      error: undefined,
    };
  }
  budgetDraft(field: TodoBudgetField): string {
    return this.#budgetPrompt?.values[field] ?? "";
  }
  moveBudgetField(delta: number): void {
    const prompt = this.#budgetPrompt;
    if (prompt === undefined) return;
    const at = TODO_BUDGET_FIELDS.indexOf(prompt.field);
    const next = TODO_BUDGET_FIELDS[(at + delta + TODO_BUDGET_FIELDS.length) % TODO_BUDGET_FIELDS.length]!;
    this.#budgetPrompt = { ...prompt, field: next, error: undefined };
  }
  /** Validate the active field; Enter advances to the next field and the last one commits all three. */
  submitBudgetField(): boolean {
    const prompt = this.#budgetPrompt;
    if (prompt === undefined) return false;
    const parsed = parseBudgetField(prompt.field, prompt.values[prompt.field]);
    if (!parsed.ok) {
      this.#budgetPrompt = { ...prompt, error: parsed.error };
      this.#notify(parsed.error, "error");
      return false;
    }
    if (prompt.field !== "seconds") {
      this.moveBudgetField(1);
      return true;
    }
    return this.submitBudget();
  }

  /** Commit all three budget fields: blank/0 clears a cap, all blank removes the task budget. */
  submitBudget(): boolean {
    const prompt = this.#budgetPrompt;
    if (prompt === undefined) return false;
    const current = this.#host.phases();
    if (todoPhasesFingerprint(current) !== prompt.baseFingerprint) {
      this.#budgetPrompt = { ...prompt, error: "ViBoard: the todo list changed while editing." };
      this.#notify("ViBoard: the todo list changed while editing; review the list and submit again.");
      return false;
    }
    if (taskLocation(current, prompt.task) === undefined) {
      this.#budgetPrompt = { ...prompt, error: "ViBoard: that task no longer exists." };
      this.#notify("ViBoard: that task no longer exists.");
      return false;
    }
    const caps: BudgetCaps = { tokens: null, cost: null, seconds: null };
    for (const field of TODO_BUDGET_FIELDS) {
      const parsed = parseBudgetField(field, prompt.values[field]);
      if (!parsed.ok) {
        this.#budgetPrompt = { ...prompt, field, error: parsed.error };
        this.#notify(parsed.error, "error");
        return false;
      }
      caps[field] = parsed.value;
    }
    if (this.#host.setTaskBudget === undefined) {
      this.#notify("ViBoard: task budgets are unavailable on this host.");
      return false;
    }
    const allUnset = caps.tokens === null && caps.cost === null && caps.seconds === null;
    const result = this.#host.setTaskBudget(prompt.tag, allUnset ? null : caps);
    if (!result.ok) {
      this.#budgetPrompt = { ...prompt, error: result.error };
      this.#notify(result.error, "error");
      return false;
    }
    this.#budgetPrompt = undefined;
    return true;
  }

  // ---------------------------------------------------------------------------
  // Reorder, drag and undo
  // ---------------------------------------------------------------------------

  /** Keyboard reorder: move the selected task one row up/down, crossing phases; selection follows. */
  reorder(delta: -1 | 1): boolean {
    if (this.#mode !== "editor" || this.#prompt !== undefined || this.#budgetPrompt !== undefined) return false;
    const content = this.selectedTaskContent();
    if (content === undefined) return false;
    const result = moveTodoTask(this.#phases, content, delta);
    if (!result.ok) {
      this.#notify(result.error, "error");
      return false;
    }
    if (!result.changed) return false;
    return this.#commit(result.phases, { selection: { kind: "task", content } });
  }

  dragStart(content: string): void {
    const hit = taskLocation(this.#phases, content);
    if (hit === undefined) return;
    this.#selection = { kind: "task", content };
    this.#drag = { content, originPhase: hit.phase, originIndex: hit.index };
  }
  dragTarget(phase: string, index: number): void {
    const drag = this.#drag;
    if (drag === undefined) return;
    if (taskLocation(this.#phases, drag.content) === undefined) {
      this.#drag = undefined;
      return;
    }
    if (!this.#phases.some(entry => entry.name === phase)) return;
    this.#drag = { ...drag, target: { phase, index: Math.max(0, Math.floor(index)) } };
  }
  dragCancel(): void {
    this.#drag = undefined;
  }
  /** Release a drag: no-op/same-position cancels, otherwise commits the move and keeps selection. */
  dragRelease(): boolean {
    const current = this.#host.phases();
    if (todoPhasesFingerprint(current) !== todoPhasesFingerprint(this.#phases)) this.sync(current);
    const drag = this.#drag;
    if (drag === undefined) return false;
    this.#drag = undefined;
    const target = drag.target;
    if (target === undefined) return false;
    const location = taskLocation(this.#phases, drag.content);
    if (location === undefined) return false;
    if (location.phase === target.phase) {
      if (target.index === location.index || target.index === location.index + 1) return false;
    }
    const result = moveTodoTaskTo(this.#phases, drag.content, target.phase, target.index);
    if (!result.ok) {
      this.#notify(result.error, "error");
      return false;
    }
    if (!result.changed) return false;
    return this.#commit(result.phases, { selection: { kind: "task", content: drag.content } });
  }

  /** One-level undo, only while the host list still equals the post-commit fingerprint. */
  undo(): boolean {
    const undo = this.#undo;
    if (undo === undefined) return false;
    if (todoPhasesFingerprint(this.#host.phases()) !== undo.post) return false;
    const result = this.#host.commit(cloneTodoPhases(undo.phases), "operator-editor", { undo: true, action: "undo" });
    if (!result.ok) {
      this.#notify(result.error, "error");
      return false;
    }
    this.#undo = undefined;
    this.#phases = cloneTodoPhases(undo.phases);
    this.#selection = undo.selection;
    this.sync(this.#phases);
    return true;
  }

  /** Local validation helper used by board key handling: active prompt or budget owns typing. */
  hasOpenPrompt(): boolean {
    return this.#prompt !== undefined || this.#budgetPrompt !== undefined;
  }

  /** Phase lookup helpers used by board keys. */
  phaseAt(index: number): string | undefined {
    return this.#phases[index]?.name;
  }
  fuzzyPhase(query: string): string | undefined {
    return findTodoPhaseFuzzy(this.#phases, query)?.name;
  }
}
