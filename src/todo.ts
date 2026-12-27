import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  BUDGET_WARN_RATIO,
  budgetState,
  formatBudgetClock,
  formatBudgetTokens,
  type BudgetLevel,
  type BudgetState,
  type ThreadBudget,
  type ThreadSpend,
} from "./state";

/** Lifecycle state of a todo item; the legacy `blocked` status normalizes to `pending`. */
export type TodoStatus = "pending" | "in_progress" | "completed" | "abandoned";
export type TodoTask = { content: string; status: TodoStatus };
export type TodoPhase = { name: string; tasks: TodoTask[] };

export type TodoActorSource = "operator-editor" | "prose" | "operator-command" | "operator-retention";
export type TodoLedgerActor = "director-tool" | TodoActorSource;

export const DEFAULT_TODO_PHASE = "Tasks";
export const TODO_THREAD_TITLE = "TODO";
export const MAX_TODO_TASKS = 200;
export const MAX_TODO_PHASES = 20;
export const MAX_TODO_TASK_CHARS = 500;
export const MAX_TODO_PHASE_CHARS = 80;
export const MAX_TODO_TAG_CHARS = 32;
export const MAX_TODO_LEDGER_ROWS = 500;
export const TODO_SUBJECT_COLS = 48;
export const TODO_MARKER_CAP = 8;
export const TODO_TASK_MARKER = "task";
export const TODO_PROSE_MARKER_EXAMPLE = "{{todo:done task-fix-build}}";

const TODO_STATUSES: ReadonlySet<string> = new Set(["pending", "in_progress", "completed", "abandoned"]);

export interface TodoCounts {
  total: number;
  pending: number;
  inProgress: number;
  completed: number;
  abandoned: number;
  /** Every task not completed or abandoned. */
  open: number;
  /** Tasks in_progress. */
  active: number;
}

/** Defensive clone of a todo phase list. */
export function cloneTodoPhases(phases: readonly TodoPhase[]): TodoPhase[] {
  return phases.map(phase => ({
    name: phase.name,
    tasks: phase.tasks.map(task => ({ content: task.content, status: task.status })),
  }));
}

function normalizeStatus(value: unknown): TodoStatus {
  if (value === "blocked") return "pending";
  return typeof value === "string" && TODO_STATUSES.has(value) ? (value as TodoStatus) : "pending";
}

/** Normalize a host snapshot, dropping malformed entries and mapping legacy `blocked` to pending. */
export function normalizeTodoPhases(value: unknown): TodoPhase[] {
  if (!Array.isArray(value)) return [];
  const phases: TodoPhase[] = [];
  for (const phase of value) {
    if (typeof phase !== "object" || phase === null) continue;
    const name = Reflect.get(phase, "name");
    const tasks = Reflect.get(phase, "tasks");
    if (typeof name !== "string" || !Array.isArray(tasks)) continue;
    const out: TodoTask[] = [];
    for (const task of tasks) {
      if (typeof task !== "object" || task === null) continue;
      const content = Reflect.get(task, "content");
      if (typeof content !== "string") continue;
      out.push({ content, status: normalizeStatus(Reflect.get(task, "status")) });
    }
    phases.push({ name, tasks: out });
  }
  return phases;
}

export type TodoValidation = { ok: true; phases: TodoPhase[] } | { ok: false; error: string };

/** Mirror host edit validation: trimmed non-empty names, unique names/content, size and count caps. */
export function validateTodoPhases(value: unknown): TodoValidation {
  if (!Array.isArray(value)) return { ok: false, error: "ViBoard: todo list must be a list of phases." };
  if (value.length > MAX_TODO_PHASES) {
    return { ok: false, error: `ViBoard: too many todo phases (${value.length} > ${MAX_TODO_PHASES}).` };
  }
  const phases: TodoPhase[] = [];
  const phaseNames = new Set<string>();
  const contents = new Set<string>();
  let taskCount = 0;
  for (const rawPhase of value) {
    if (typeof rawPhase !== "object" || rawPhase === null) {
      return { ok: false, error: "ViBoard: each todo phase must have a name and tasks." };
    }
    const rawName = Reflect.get(rawPhase, "name");
    const rawTasks = Reflect.get(rawPhase, "tasks");
    if (typeof rawName !== "string" || !Array.isArray(rawTasks)) {
      return { ok: false, error: "ViBoard: each todo phase must have a name and tasks." };
    }
    const name = rawName.trim();
    if (name === "") return { ok: false, error: "ViBoard: phase names cannot be empty." };
    if (name.length > MAX_TODO_PHASE_CHARS) {
      return { ok: false, error: `ViBoard: phase name is too long (${name.length} > ${MAX_TODO_PHASE_CHARS} characters).` };
    }
    if (phaseNames.has(name)) return { ok: false, error: `ViBoard: duplicate phase "${name}".` };
    phaseNames.add(name);
    const tasks: TodoTask[] = [];
    for (const rawTask of rawTasks) {
      if (typeof rawTask !== "object" || rawTask === null) {
        return { ok: false, error: "ViBoard: each todo task must have content and a status." };
      }
      const rawContent = Reflect.get(rawTask, "content");
      if (typeof rawContent !== "string") {
        return { ok: false, error: "ViBoard: each todo task must have content and a status." };
      }
      const content = rawContent.trim();
      if (content === "") return { ok: false, error: "ViBoard: task content cannot be empty." };
      if (content.length > MAX_TODO_TASK_CHARS) {
        return {
          ok: false,
          error: `ViBoard: task text is too long (${content.length} > ${MAX_TODO_TASK_CHARS} characters).`,
        };
      }
      if (contents.has(content)) return { ok: false, error: `ViBoard: duplicate task "${content}".` };
      contents.add(content);
      taskCount += 1;
      if (taskCount > MAX_TODO_TASKS) {
        return { ok: false, error: `ViBoard: too many todo tasks (${taskCount} > ${MAX_TODO_TASKS}).` };
      }
      tasks.push({ content, status: normalizeStatus(Reflect.get(rawTask, "status")) });
    }
    phases.push({ name, tasks });
  }
  return { ok: true, phases };
}

/** JSON fingerprint of phase names, task contents and statuses: stable and order-sensitive. */
export function todoPhasesFingerprint(phases: readonly TodoPhase[]): string {
  return JSON.stringify(
    phases.map(phase => ({ name: phase.name, tasks: phase.tasks.map(task => ({ content: task.content, status: task.status })) })),
  );
}

export function todoCounts(phases: readonly TodoPhase[]): TodoCounts {
  let pending = 0;
  let inProgress = 0;
  let completed = 0;
  let abandoned = 0;
  for (const phase of phases) {
    for (const task of phase.tasks) {
      if (task.status === "pending") pending += 1;
      else if (task.status === "in_progress") inProgress += 1;
      else if (task.status === "completed") completed += 1;
      else abandoned += 1;
    }
  }
  return {
    total: pending + inProgress + completed + abandoned,
    pending,
    inProgress,
    completed,
    abandoned,
    open: pending + inProgress,
    active: inProgress,
  };
}

/** Clip text at a word boundary to `max` columns; ASCII cell arithmetic is enough for task labels. */
function clipWordBoundary(text: string, max: number): string {
  if (text.length <= max) return text;
  const raw = text.slice(0, max);
  const boundary = raw.lastIndexOf(" ");
  const cut = boundary > 0 ? raw.slice(0, boundary) : raw;
  return cut.replace(/\s+$/, "");
}

/**
 * Card subject derived from the list, oldest to newest: open tasks joined by `, ` and clipped at a
 * word boundary to 48 columns; empty `no tasks`; none open with completed `all N done`; only
 * abandoned `no open tasks`.
 */
export function todoSubject(phases: readonly TodoPhase[]): string {
  const counts = todoCounts(phases);
  if (counts.total === 0) return "no tasks";
  const open = phases.flatMap(phase =>
    phase.tasks.filter(task => task.status === "pending" || task.status === "in_progress").map(task => task.content),
  );
  if (open.length > 0) return clipWordBoundary(open.join(", "), TODO_SUBJECT_COLS);
  if (counts.completed > 0) return `all ${counts.total} done`;
  return "no open tasks";
}

/** Progress line shared by card status and header: `3/5 done · 1 active` or `3/5 done`. */
function progressText(counts: TodoCounts): string {
  const base = `${counts.completed}/${counts.total} done`;
  return counts.active > 0 ? `${base} · ${counts.active} active` : base;
}

/** Card status progress: `3/5 done · 1 active`, `all N done`, or `no tasks`. */
export function todoStatusText(phases: readonly TodoPhase[]): string {
  const counts = todoCounts(phases);
  if (counts.total === 0) return "no tasks";
  if (counts.open === 0) return `all ${counts.total} done`;
  return progressText(counts);
}

/** Header progress: `TODO · 3/5 done · 1 active` (the `TODO` token is added by the renderer). */
export function todoHeaderText(phases: readonly TodoPhase[]): string {
  const counts = todoCounts(phases);
  if (counts.total === 0) return "no tasks";
  return progressText(counts);
}

function tagBase(content: string): string {
  const slug = content
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const limit = MAX_TODO_TAG_CHARS - TODO_TASK_MARKER.length - 1;
  return slug.slice(0, limit).replace(/-+$/g, "") || "task";
}

/**
 * Stable content-derived tags for every task: `task-<slug>`, ASCII lowercase alnum/hyphens, at
 * most 32 characters total, collision-suffixed `-2`, `-3`, ... in list order.
 */
export function deriveTodoTaskTags(phases: readonly TodoPhase[]): Map<string, string> {
  const used = new Set<string>();
  const result = new Map<string, string>();
  for (const phase of phases) {
    for (const task of phase.tasks) {
      const baseSlug = tagBase(task.content);
      let candidate = `${TODO_TASK_MARKER}-${baseSlug}`;
      let suffix = 1;
      while (used.has(candidate)) {
        suffix += 1;
        const suffixText = `-${suffix}`;
        const room = MAX_TODO_TAG_CHARS - TODO_TASK_MARKER.length - 1 - suffixText.length;
        const stem = baseSlug.slice(0, Math.max(1, room)).replace(/-+$/g, "") || "task";
        candidate = `${TODO_TASK_MARKER}-${stem}${suffixText}`;
      }
      used.add(candidate);
      result.set(task.content, candidate);
    }
  }
  return result;
}

/** Normalize a marker tag reference: strip wrappers, lowercase, `_`/spaces -> `-`, prefix `task-`. */
export function normalizeTodoTag(raw: string): string | undefined {
  let text = raw.trim();
  for (;;) {
    const stripped = text
      .trim()
      .replace(/^(`+|"+|'+|<+|\[+)/, "")
      .replace(/(`+|"+|'+|>+|\]+)$/, "")
      .trim();
    if (stripped === text) break;
    text = stripped;
  }
  if (text === "") return undefined;
  const normalized = text
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (normalized === "") return undefined;
  if (normalized === TODO_TASK_MARKER) return undefined;
  return normalized.startsWith(`${TODO_TASK_MARKER}-`) ? normalized : `${TODO_TASK_MARKER}-${normalized}`;
}

// =============================================================================
// Branch snapshots and the ledger
// =============================================================================

export interface TodoCanonicalSnapshot {
  phases: TodoPhase[];
  source: "tool" | "user-edit";
  op?: string;
}

function entryTimestamp(entry: unknown): number {
  if (typeof entry !== "object" || entry === null) return 0;
  const at = Reflect.get(entry, "at");
  if (typeof at === "number" && Number.isFinite(at)) return at;
  const timestamp = Reflect.get(entry, "timestamp");
  if (typeof timestamp === "number" && Number.isFinite(timestamp)) return timestamp;
  if (typeof timestamp === "string") {
    const parsed = Date.parse(timestamp);
    if (Number.isFinite(parsed)) return parsed;
  }
  const message = Reflect.get(entry, "message");
  if (typeof message === "object" && message !== null) {
    const messageAt = Reflect.get(message, "timestamp");
    if (typeof messageAt === "number" && Number.isFinite(messageAt)) return messageAt;
    if (typeof messageAt === "string") {
      const parsed = Date.parse(messageAt);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return 0;
}

/** The canonical todo snapshot one branch entry carries: a todo tool result or a user list edit. */
export function canonicalTodoSnapshot(entry: unknown): TodoCanonicalSnapshot | undefined {
  if (typeof entry !== "object" || entry === null) return undefined;
  const type = Reflect.get(entry, "type");
  if (type === "custom") {
    const customType = Reflect.get(entry, "customType");
    if (customType !== "user_todo_edit") return undefined;
    const data = Reflect.get(entry, "data");
    if (typeof data !== "object" || data === null) return undefined;
    const phases = Reflect.get(data, "phases");
    if (!Array.isArray(phases)) return undefined;
    return { phases: normalizeTodoPhases(phases), source: "user-edit" };
  }
  if (type !== "message") return undefined;
  const message = Reflect.get(entry, "message");
  if (typeof message !== "object" || message === null) return undefined;
  if (Reflect.get(message, "role") !== "toolResult") return undefined;
  if (Reflect.get(message, "toolName") !== "todo") return undefined;
  if (Reflect.get(message, "isError") === true) return undefined;
  const details = Reflect.get(message, "details");
  if (typeof details !== "object" || details === null) return undefined;
  const op = Reflect.get(details, "op");
  if (op === "view") return undefined;
  const phases = Reflect.get(details, "phases");
  if (!Array.isArray(phases)) return undefined;
  return {
    phases: normalizeTodoPhases(phases),
    source: "tool",
    ...(typeof op === "string" ? { op } : {}),
  };
}

/** Latest canonical todo snapshot on a branch, or `[]` when the session has none. */
export function scanTodoPhases(entries: Iterable<unknown>): TodoPhase[] {
  let latest: TodoPhase[] = [];
  for (const entry of entries) {
    const snapshot = canonicalTodoSnapshot(entry);
    if (snapshot !== undefined) latest = snapshot.phases;
  }
  return cloneTodoPhases(latest);
}

/** Alias matching the host helper's name for the branch scan. */
export const getLatestTodoPhasesFromEntries = scanTodoPhases;

/** Extract committed phases from a `todo` tool result's details (like the host's helper). */
export function committedTodoPhasesFromResult(result: unknown): { phases: TodoPhase[]; op?: string } | undefined {
  if (typeof result !== "object" || result === null) return undefined;
  if (Reflect.get(result, "isError") === true) return undefined;
  const details = Reflect.get(result, "details");
  if (typeof details !== "object" || details === null) return undefined;
  const op = Reflect.get(details, "op");
  if (op === "view") return undefined;
  const phases = Reflect.get(details, "phases");
  if (!Array.isArray(phases)) return undefined;
  return { phases: normalizeTodoPhases(phases), ...(typeof op === "string" ? { op } : {}) };
}

export type TodoChangeKind =
  | "created"
  | "started"
  | "completed"
  | "dropped"
  | "reopened"
  | "removed"
  | "renamed"
  | "moved"
  | "reordered"
  | "phase-added"
  | "phase-renamed"
  | "phase-removed"
  | "task-budget";

export interface TodoBudgetSnapshot {
  tokens: number | null;
  cost: number | null;
  seconds: number | null;
}

export interface TodoLedgerEntry {
  at: number;
  kind: TodoChangeKind;
  actor: TodoLedgerActor;
  task?: string;
  previous?: string;
  phase?: string;
  fromPhase?: string;
  tag?: string;
  op?: string;
  /** Present on `task-budget` rows: the caps written, or null when cleared. */
  budget?: TodoBudgetSnapshot | null;
}

export interface TodoTransition {
  kind: TodoChangeKind;
  task?: string;
  previous?: string;
  phase?: string;
  fromPhase?: string;
  tag?: string;
  oldTag?: string;
}

function taskMap(phases: readonly TodoPhase[]): Map<string, { phase: string; task: TodoTask; index: number }> {
  const map = new Map<string, { phase: string; task: TodoTask; index: number }>();
  for (const phase of phases) {
    phase.tasks.forEach((task, index) => {
      if (!map.has(task.content)) map.set(task.content, { phase: phase.name, task, index });
    });
  }
  return map;
}

function phaseForNew(
  prev: readonly TodoPhase[],
  next: readonly TodoPhase[],
): { oldNameForNew: Map<string, string>; renamed: Array<{ from: string; to: string }>; added: string[]; removed: string[] } {
  const prevByName = new Map(prev.map(phase => [phase.name, phase]));
  const nextByName = new Map(next.map(phase => [phase.name, phase]));
  const oldNameForNew = new Map<string, string>();
  for (const phase of next) if (prevByName.has(phase.name)) oldNameForNew.set(phase.name, phase.name);
  const unmatchedOld = prev.filter(phase => !nextByName.has(phase.name));
  const unmatchedNew = next.filter(phase => !prevByName.has(phase.name));
  const usedOld = new Set<string>();
  const renamed: Array<{ from: string; to: string }> = [];
  for (const np of unmatchedNew) {
    const newContents = new Set(np.tasks.map(task => task.content));
    const sameSet = unmatchedOld.find(
      op =>
        !usedOld.has(op.name) &&
        op.tasks.length === np.tasks.length &&
        op.tasks.length > 0 &&
        op.tasks.every(task => newContents.has(task.content)),
    );
    const overlap = unmatchedOld.find(
      op => !usedOld.has(op.name) && op.tasks.some(task => newContents.has(task.content)),
    );
    const pair = sameSet ?? overlap;
    if (pair) {
      usedOld.add(pair.name);
      oldNameForNew.set(np.name, pair.name);
      renamed.push({ from: pair.name, to: np.name });
    }
  }
  const added: string[] = [];
  for (const phase of next) {
    if (!prevByName.has(phase.name) && ![...oldNameForNew.values()].includes(phase.name)) {
      if (!oldNameForNew.has(phase.name)) added.push(phase.name);
    }
  }
  const removed = unmatchedOld.filter(phase => !usedOld.has(phase.name)).map(phase => phase.name);
  return { oldNameForNew, renamed, added, removed };
}

function statusKind(oldStatus: TodoStatus, newStatus: TodoStatus): TodoChangeKind | undefined {
  if (oldStatus === newStatus) return undefined;
  if (newStatus === "completed") return "completed";
  if (newStatus === "abandoned") return "dropped";
  if (newStatus === "in_progress") return "started";
  return "reopened";
}

function pushStatus(transitions: TodoTransition[], oldTask: TodoTask, newTask: TodoTask, tag: string | undefined): void {
  const kind = statusKind(oldTask.status, newTask.status);
  if (kind !== undefined) transitions.push({ kind, task: newTask.content, ...(tag === undefined ? {} : { tag }) });
}

/** Deterministic transitions between two canonical todo snapshots. */
export function diffTodoPhases(prev: readonly TodoPhase[], next: readonly TodoPhase[]): TodoTransition[] {
  const transitions: TodoTransition[] = [];
  if (todoPhasesFingerprint(prev) === todoPhasesFingerprint(next)) return transitions;
  const prevTags = deriveTodoTaskTags(prev);
  const nextTags = deriveTodoTaskTags(next);
  const prevMap = taskMap(prev);
  const nextMap = taskMap(next);
  const { oldNameForNew, renamed, added, removed } = phaseForNew(prev, next);
  const prevByName = new Map(prev.map(phase => [phase.name, phase]));
  const nextByName = new Map(next.map(phase => [phase.name, phase]));
  const mappedOldName = (oldPhase: string): string => {
    for (const [newName, oldName] of oldNameForNew) if (oldName === oldPhase) return newName;
    return oldPhase;
  };

  for (const phase of next) {
    if (added.includes(phase.name)) transitions.push({ kind: "phase-added", phase: phase.name });
  }
  for (const rename of renamed) transitions.push({ kind: "phase-renamed", phase: rename.to, previous: rename.from });

  // Pair unmatched old/new tasks inside each corresponding phase as renames.
  const renamedFrom = new Map<string, { content: string; phase: string }>(); // new content -> old task
  const renamedOld = new Set<string>();
  for (const phase of next) {
    const oldName = oldNameForNew.get(phase.name);
    const oldPhase = oldName === undefined ? undefined : prevByName.get(oldName);
    const unmatchedOld = (oldPhase?.tasks ?? []).filter(task => !nextMap.has(task.content));
    const unmatchedNew = phase.tasks.filter(task => !prevMap.has(task.content));
    for (const newTask of unmatchedNew) {
      const oldIndex = unmatchedNew.indexOf(newTask);
      let best: { task: TodoTask; index: number } | undefined;
      for (const oldTask of unmatchedOld) {
        if (renamedOld.has(oldTask.content)) continue;
        if (oldTask.status !== newTask.status) continue;
        const oldTaskIndex = oldPhase!.tasks.findIndex(task => task.content === oldTask.content);
        const distance = Math.abs(oldTaskIndex - oldIndex);
        if (best === undefined || distance < Math.abs(oldPhase!.tasks.findIndex(t => t.content === best!.task.content) - oldIndex)) {
          best = { task: oldTask, index: distance };
        }
      }
      if (best !== undefined) {
        renamedOld.add(best.task.content);
        renamedFrom.set(newTask.content, { content: best.task.content, phase: oldPhase!.name });
      }
    }
  }

  for (const phase of next) {
    const oldName = oldNameForNew.get(phase.name);
    const oldPhase = oldName === undefined ? undefined : prevByName.get(oldName);
    for (const task of phase.tasks) {
      const oldHit = prevMap.get(task.content);
      const newTag = nextTags.get(task.content);
      if (renamedFrom.has(task.content)) {
        const old = renamedFrom.get(task.content)!;
        transitions.push({
          kind: "renamed",
          task: task.content,
          previous: old.content,
          phase: phase.name,
          ...(newTag === undefined ? {} : { tag: newTag }),
          ...(prevTags.get(old.content) === undefined ? {} : { oldTag: prevTags.get(old.content)! }),
        });
        continue;
      }
      if (oldHit === undefined) {
        transitions.push({
          kind: "created",
          task: task.content,
          phase: phase.name,
          ...(newTag === undefined ? {} : { tag: newTag }),
        });
        continue;
      }
      pushStatus(transitions, oldHit.task, task, newTag);
      if (mappedOldName(oldHit.phase) !== phase.name) {
        transitions.push({
          kind: "moved",
          task: task.content,
          phase: phase.name,
          fromPhase: oldHit.phase,
          ...(newTag === undefined ? {} : { tag: newTag }),
        });
      }
    }
    // Reorder within one phase: same set of matched tasks, different order.
    if (oldPhase !== undefined) {
      const common = phase.tasks.filter(task => prevMap.get(task.content)?.phase === oldName && !renamedFrom.has(task.content));
      const commonContents = new Set(common.map(task => task.content));
      const oldOrder = oldPhase.tasks.filter(task => commonContents.has(task.content)).map(task => task.content);
      const newOrder = common.map(task => task.content);
      if (oldOrder.length === newOrder.length && oldOrder.length > 1 && oldOrder.some((content, i) => content !== newOrder[i])) {
        const at = newOrder.findIndex((content, i) => content !== oldOrder[i]);
        const movedTask = newOrder[at]!;
        transitions.push({
          kind: "reordered",
          task: movedTask,
          phase: phase.name,
          ...(nextTags.get(movedTask) === undefined ? {} : { tag: nextTags.get(movedTask)! }),
        });
      }
    }
  }

  // Removed tasks: unmatched old contents in old phase order.
  for (const phase of prev) {
    for (const task of phase.tasks) {
      if (nextMap.has(task.content) || renamedOld.has(task.content)) continue;
      const tag = prevTags.get(task.content);
      transitions.push({
        kind: "removed",
        task: task.content,
        phase: phase.name,
        ...(tag === undefined ? {} : { tag }),
      });
    }
  }
  for (const name of removed) transitions.push({ kind: "phase-removed", phase: name });
  // A renamed phase also can carry task renames; nothing else to add.
  for (const phase of next) {
    if (nextByName.has(phase.name)) continue;
  }
  return transitions;
}

const LEDGER_ACTORS: Record<TodoActorSource, true> = {
  "operator-editor": true,
  prose: true,
  "operator-command": true,
  "operator-retention": true,
};

export interface TodoActorEventLike {
  source: TodoActorSource;
  at: number;
}

/** The todo-actor entry a board commit appends after its host edit, or undefined for other data. */
export function parseTodoActorEvent(entry: unknown): TodoActorEventLike | undefined {
  if (typeof entry !== "object" || entry === null) return undefined;
  if (Reflect.get(entry, "type") !== "custom") return undefined;
  const customType = Reflect.get(entry, "customType");
  if (typeof customType !== "string") return undefined;
  const data = Reflect.get(entry, "data");
  if (typeof data !== "object" || data === null) return undefined;
  if (Reflect.get(data, "kind") !== "todo-actor") return undefined;
  if (customType !== "omp-viboard") return undefined;
  const source = Reflect.get(data, "source");
  if (typeof source !== "string" || !Object.hasOwn(LEDGER_ACTORS, source)) return undefined;
  const at = Reflect.get(data, "at");
  return { source: source as TodoActorSource, at: typeof at === "number" && Number.isFinite(at) ? at : 0 };
}

function parseTodoTaskBudgetEntry(
  entry: unknown,
): { at: number; task: string; budget: TodoBudgetSnapshot | null } | undefined {
  if (typeof entry !== "object" || entry === null) return undefined;
  if (Reflect.get(entry, "type") !== "custom" || Reflect.get(entry, "customType") !== "omp-viboard") return undefined;
  const data = Reflect.get(entry, "data");
  if (typeof data !== "object" || data === null) return undefined;
  if (Reflect.get(data, "kind") !== "todo-task-budget") return undefined;
  const task = Reflect.get(data, "task");
  if (typeof task !== "string" || task.length === 0) return undefined;
  const readCap = (key: string): number | null => {
    const value = Reflect.get(data, key);
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
  };
  const tokens = readCap("tokens");
  const cost = readCap("cost");
  const seconds = readCap("seconds");
  const at = Reflect.get(data, "at");
  return {
    at: typeof at === "number" && Number.isFinite(at) ? at : 0,
    task,
    budget: tokens === null && cost === null && seconds === null ? null : { tokens, cost, seconds },
  };
}

/**
 * Walk branch entries in order, diffing each canonical todo snapshot and tagging each transition
 * with its provenance: a `todo` tool result (director-tool + op), a `user_todo_edit` (operator
 * command), or the board's following `todo-actor` entry (editor, prose, or command). Task-budget
 * writes appear as `task-budget` operator rows keyed by the task tag. Deterministic from the branch.
 */
export function buildTodoLedger(entries: Iterable<unknown>): TodoLedgerEntry[] {
  const ledger: TodoLedgerEntry[] = [];
  let phases: TodoPhase[] = [];
  let pendingActor: { entries: TodoLedgerEntry[]; at: number } | undefined;
  for (const entry of entries) {
    const actor = parseTodoActorEvent(entry);
    if (actor !== undefined) {
      if (pendingActor !== undefined) {
        for (const transition of pendingActor.entries) {
          transition.actor = actor.source;
          if (actor.at > 0) transition.at = actor.at;
        }
        pendingActor = undefined;
      }
      continue;
    }
    const budgetEntry = parseTodoTaskBudgetEntry(entry);
    if (budgetEntry !== undefined) {
      pendingActor = undefined;
      ledger.push({
        at: budgetEntry.at,
        kind: "task-budget",
        actor: "operator-command",
        tag: budgetEntry.task,
        budget: budgetEntry.budget,
      });
      continue;
    }
    const snapshot = canonicalTodoSnapshot(entry);
    if (snapshot === undefined) continue;
    pendingActor = undefined;
    const at = entryTimestamp(entry);
    const transitions = diffTodoPhases(phases, snapshot.phases);
    const created: TodoLedgerEntry[] = transitions.map(transition => ({
      at,
      kind: transition.kind,
      actor: snapshot.source === "tool" ? "director-tool" : "operator-command",
      ...(transition.task === undefined ? {} : { task: transition.task }),
      ...(transition.previous === undefined ? {} : { previous: transition.previous }),
      ...(transition.phase === undefined ? {} : { phase: transition.phase }),
      ...(transition.fromPhase === undefined ? {} : { fromPhase: transition.fromPhase }),
      ...(transition.tag === undefined ? {} : { tag: transition.tag }),
      ...(snapshot.op === undefined ? {} : { op: snapshot.op }),
    }));
    ledger.push(...created);
    if (snapshot.source === "user-edit" && created.length > 0) {
      pendingActor = { entries: created, at };
    }
    phases = cloneTodoPhases(snapshot.phases);
  }
  return ledger;
}

// =============================================================================
// Mutations, reorder, editor helpers
// =============================================================================

/** Host rule: keep at most one task in_progress; when none is, the first pending becomes active. */
export function normalizeInProgressTask(phases: TodoPhase[]): void {
  const tasks = phases.flatMap(phase => phase.tasks);
  if (tasks.length === 0) return;
  const active = tasks.filter(task => task.status === "in_progress");
  if (active.length > 1) {
    for (const task of active.slice(1)) task.status = "pending";
  }
  if (active.length > 0) return;
  const firstPending = tasks.find(task => task.status === "pending");
  if (firstPending) firstPending.status = "in_progress";
}

function findTask(phases: readonly TodoPhase[], content: string): { phase: TodoPhase; task: TodoTask } | undefined {
  for (const phase of phases) {
    const task = phase.tasks.find(entry => entry.content === content);
    if (task !== undefined) return { phase, task };
  }
  return undefined;
}

export type TodoMutation = { ok: true; phases: TodoPhase[]; changed: boolean } | { ok: false; error: string };

function mutated(prev: readonly TodoPhase[], next: TodoPhase[]): TodoMutation {
  const checked = validateTodoPhases(next);
  if (!checked.ok) return { ok: false, error: checked.error };
  return { ok: true, phases: checked.phases, changed: todoPhasesFingerprint(prev) !== todoPhasesFingerprint(checked.phases) };
}

/** Set one task's status; `start` demotes every other in_progress task to pending (host rule). */
export function setTodoTaskStatus(
  phases: readonly TodoPhase[],
  content: string,
  status: TodoStatus,
): TodoMutation {
  const next = cloneTodoPhases(phases);
  const hit = findTask(next, content);
  if (hit === undefined) return { ok: false, error: `ViBoard: task "${content}" not found.` };
  if (status === "in_progress") {
    for (const phase of next) {
      for (const task of phase.tasks) {
        if (task !== hit.task && task.status === "in_progress") task.status = "pending";
      }
    }
  }
  hit.task.status = status;
  return mutated(phases, next);
}

/** Apply one status to every task in a phase. */
export function setTodoPhaseStatus(
  phases: readonly TodoPhase[],
  phaseName: string,
  status: TodoStatus,
): TodoMutation {
  const next = cloneTodoPhases(phases);
  const phase = next.find(entry => entry.name === phaseName);
  if (phase === undefined) return { ok: false, error: `ViBoard: phase "${phaseName}" not found.` };
  if (status === "in_progress") {
    // The phase header starts its first pending task only, matching the key contract.
    const firstPending = phase.tasks.find(task => task.status === "pending") ?? phase.tasks[0];
    if (firstPending === undefined) return mutated(phases, next);
    return setTodoTaskStatus(phases, firstPending.content, "in_progress");
  }
  for (const task of phase.tasks) task.status = status;
  return mutated(phases, next);
}

/** Toggle completed↔pending for a task or every task in a phase. */
export function toggleTodoTaskCompleted(phases: readonly TodoPhase[], content: string): TodoMutation {
  const hit = findTask(phases, content);
  if (hit === undefined) return { ok: false, error: `ViBoard: task "${content}" not found.` };
  return setTodoTaskStatus(phases, content, hit.task.status === "completed" ? "pending" : "completed");
}

export function toggleTodoPhaseCompleted(phases: readonly TodoPhase[], phaseName: string): TodoMutation {
  const phase = phases.find(entry => entry.name === phaseName);
  if (phase === undefined) return { ok: false, error: `ViBoard: phase "${phaseName}" not found.` };
  const allCompleted = phase.tasks.length > 0 && phase.tasks.every(task => task.status === "completed");
  return setTodoPhaseStatus(phases, phaseName, allCompleted ? "pending" : "completed");
}

/** Toggle abandoned↔pending for a task or phase. */
export function toggleTodoTaskAbandoned(phases: readonly TodoPhase[], content: string): TodoMutation {
  const hit = findTask(phases, content);
  if (hit === undefined) return { ok: false, error: `ViBoard: task "${content}" not found.` };
  return setTodoTaskStatus(phases, content, hit.task.status === "abandoned" ? "pending" : "abandoned");
}

export function toggleTodoPhaseAbandoned(phases: readonly TodoPhase[], phaseName: string): TodoMutation {
  const phase = phases.find(entry => entry.name === phaseName);
  if (phase === undefined) return { ok: false, error: `ViBoard: phase "${phaseName}" not found.` };
  const allAbandoned = phase.tasks.length > 0 && phase.tasks.every(task => task.status === "abandoned");
  return setTodoPhaseStatus(phases, phaseName, allAbandoned ? "pending" : "abandoned");
}

/** Append one task to a phase, creating the phase when needed. */
export function appendTodoTask(
  phases: readonly TodoPhase[],
  content: string,
  phaseName?: string,
): TodoMutation & { phase?: string } {
  const text = content.trim();
  if (text === "") return { ok: false, error: "ViBoard: task text cannot be empty." };
  const next = cloneTodoPhases(phases);
  const targetName = phaseName?.trim() || next.at(-1)?.name || DEFAULT_TODO_PHASE;
  let phase = next.find(entry => entry.name === targetName);
  if (phase === undefined) {
    if (next.length >= MAX_TODO_PHASES) {
      return { ok: false, error: `ViBoard: at most ${MAX_TODO_PHASES} phases are allowed.` };
    }
    phase = { name: targetName, tasks: [] };
    next.push(phase);
  }
  phase.tasks.push({ content: text, status: "pending" });
  const result = mutated(phases, next);
  if (!result.ok) return result;
  return { ...result, phase: targetName };
}

/** Add an empty phase. */
export function addTodoPhase(phases: readonly TodoPhase[], name: string): TodoMutation {
  const next = cloneTodoPhases(phases);
  const text = name.trim();
  if (text === "") return { ok: false, error: "ViBoard: phase name cannot be empty." };
  if (next.some(phase => phase.name === text)) return { ok: false, error: `ViBoard: phase "${text}" already exists.` };
  if (next.length >= MAX_TODO_PHASES) {
    return { ok: false, error: `ViBoard: at most ${MAX_TODO_PHASES} phases are allowed.` };
  }
  next.push({ name: text, tasks: [] });
  return mutated(phases, next);
}

/** Rename a task; the old content (and its tag) is gone, the new content derives a new tag. */
export function renameTodoTask(phases: readonly TodoPhase[], content: string, newContent: string): TodoMutation {
  const next = cloneTodoPhases(phases);
  const hit = findTask(next, content);
  if (hit === undefined) return { ok: false, error: `ViBoard: task "${content}" not found.` };
  const text = newContent.trim();
  if (text === "") return { ok: false, error: "ViBoard: task text cannot be empty." };
  if (text === content) return { ok: true, phases: cloneTodoPhases(phases), changed: false };
  hit.task.content = text;
  return mutated(phases, next);
}

/** Rename a phase; its tasks move with it. */
export function renameTodoPhase(phases: readonly TodoPhase[], phaseName: string, newName: string): TodoMutation {
  const next = cloneTodoPhases(phases);
  const phase = next.find(entry => entry.name === phaseName);
  if (phase === undefined) return { ok: false, error: `ViBoard: phase "${phaseName}" not found.` };
  const text = newName.trim();
  if (text === "") return { ok: false, error: "ViBoard: phase name cannot be empty." };
  if (text === phaseName) return { ok: true, phases: cloneTodoPhases(phases), changed: false };
  phase.name = text;
  return mutated(phases, next);
}

/** Remove a task or a whole phase (a phase is removed when named; task removal keeps empty phases). */
export function removeTodoTask(phases: readonly TodoPhase[], content: string): TodoMutation {
  const next = cloneTodoPhases(phases);
  const hit = findTask(next, content);
  if (hit === undefined) return { ok: false, error: `ViBoard: task "${content}" not found.` };
  hit.phase.tasks = hit.phase.tasks.filter(task => task.content !== content);
  return mutated(phases, next);
}

export function removeTodoPhase(phases: readonly TodoPhase[], phaseName: string): TodoMutation {
  const next = cloneTodoPhases(phases);
  const at = next.findIndex(phase => phase.name === phaseName);
  if (at < 0) return { ok: false, error: `ViBoard: phase "${phaseName}" not found.` };
  next.splice(at, 1);
  return mutated(phases, next);
}

/** Remove only completed tasks whose content is due; emptied phases stay in place. */
export function pruneCompletedTodoTasks(phases: readonly TodoPhase[], due: ReadonlySet<string>): TodoMutation {
  const next = cloneTodoPhases(phases);
  for (const phase of next) {
    phase.tasks = phase.tasks.filter(task => task.status !== "completed" || !due.has(task.content));
  }
  return mutated(phases, next);
}

/** Move a task one row up or down across phase boundaries; emptied source phases drop. */
export function moveTodoTask(phases: readonly TodoPhase[], content: string, delta: -1 | 1): TodoMutation {
  const next = cloneTodoPhases(phases);
  let phaseIndex = -1;
  let taskIndex = -1;
  for (let p = 0; p < next.length; p += 1) {
    const at = next[p]!.tasks.findIndex(task => task.content === content);
    if (at >= 0) {
      phaseIndex = p;
      taskIndex = at;
      break;
    }
  }
  if (phaseIndex < 0) return { ok: false, error: `ViBoard: task "${content}" not found.` };
  const source = next[phaseIndex]!;
  if (delta < 0) {
    if (taskIndex > 0) {
      const [task] = source.tasks.splice(taskIndex, 1);
      source.tasks.splice(taskIndex - 1, 0, task!);
    } else if (phaseIndex > 0) {
      const target = next[phaseIndex - 1]!;
      const [task] = source.tasks.splice(taskIndex, 1);
      target.tasks.push(task!);
      if (source.tasks.length === 0) next.splice(phaseIndex, 1);
    } else return { ok: true, phases: cloneTodoPhases(phases), changed: false };
  } else {
    if (taskIndex < source.tasks.length - 1) {
      const [task] = source.tasks.splice(taskIndex, 1);
      source.tasks.splice(taskIndex + 1, 0, task!);
    } else if (phaseIndex < next.length - 1) {
      const target = next[phaseIndex + 1]!;
      const [task] = source.tasks.splice(taskIndex, 1);
      target.tasks.unshift(task!);
      if (source.tasks.length === 0) next.splice(phaseIndex, 1);
    } else return { ok: true, phases: cloneTodoPhases(phases), changed: false };
  }
  return mutated(phases, next);
}

/** Move a task to a target phase at an optional index (drag-and-drop); emptied source phases drop. */
export function moveTodoTaskTo(
  phases: readonly TodoPhase[],
  content: string,
  targetPhase: string,
  targetIndex?: number,
): TodoMutation {
  const next = cloneTodoPhases(phases);
  let source: TodoPhase | undefined;
  let fromIndex = -1;
  for (const phase of next) {
    const at = phase.tasks.findIndex(task => task.content === content);
    if (at >= 0) {
      source = phase;
      fromIndex = at;
      break;
    }
  }
  if (source === undefined) return { ok: false, error: `ViBoard: task "${content}" not found.` };
  const target = next.find(phase => phase.name === targetPhase);
  if (target === undefined) return { ok: false, error: `ViBoard: phase "${targetPhase}" not found.` };
  if (source === target) {
    const clamped = targetIndex === undefined ? target.tasks.length : Math.max(0, Math.min(target.tasks.length, targetIndex));
    const adjusted = clamped > fromIndex ? clamped - 1 : clamped;
    if (adjusted === fromIndex) return { ok: true, phases: cloneTodoPhases(phases), changed: false };
  }
  const [task] = source.tasks.splice(fromIndex, 1);
  const index =
    targetIndex === undefined
      ? target.tasks.length
      : Math.max(0, Math.min(target.tasks.length, targetIndex));
  target.tasks.splice(index, 0, task!);
  if (source.tasks.length === 0 && source !== target) next.splice(next.indexOf(source), 1);
  return mutated(phases, next);
}

// =============================================================================
// Prose status markers
// =============================================================================

const MARKER_VERBS: Readonly<Record<string, "done" | "start" | "drop">> = {
  done: "done",
  complete: "done",
  completed: "done",
  finish: "done",
  finished: "done",
  close: "done",
  closed: "done",
  start: "start",
  started: "start",
  begin: "start",
  begun: "start",
  in_progress: "start",
  "in-progress": "start",
  inprogress: "start",
  active: "start",
  working: "start",
  drop: "drop",
  dropped: "drop",
  abandon: "drop",
  abandoned: "drop",
  cancel: "drop",
  cancelled: "drop",
  canceled: "drop",
  remove: "drop",
  removed: "drop",
};

export interface TodoMarkerSpan {
  /** Start index in the original message text. */
  start: number;
  /** Exclusive end index in the original message text. */
  end: number;
  raw: string;
}

export interface TodoMarker extends TodoMarkerSpan {
  op: "done" | "start" | "drop";
  verb: string;
  tag: string;
  content: string;
}

const DELIMITED_MARKER = /\{\{([^{}\n]*?)\}\}|\{%([^{}%\n]*?)%\}|\[\[([^\[\]\n]*?)\]\]|\[([^\[\]\n]*?)\]/g;

function maskCode(text: string): string {
  // Fenced blocks and inline code become spaces, preserving indices and newlines.
  let out = text.replace(/(```[\s\S]*?```|~~~[\s\S]*?~~~)/g, block => block.replace(/[^\n]/g, " "));
  out = out.replace(/`[^`\n]*`/g, span => span.replace(/[^\n]/g, " "));
  return out;
}

interface ParsedMarkerParts {
  op: "done" | "start" | "drop";
  verb: string;
  tag: string;
}

function parseMarkerInner(inner: string, bracketNeedKey: boolean): ParsedMarkerParts | undefined {
  let text = inner.trim();
  if (text === "") return undefined;
  let hasKey = false;
  const keyMatch = /^(todo|task)(?=$|[\s:=])/i.exec(text);
  if (keyMatch !== null) {
    hasKey = true;
    text = text.slice(keyMatch[0].length).replace(/^\s*/, "");
    if (/^[:=]/.test(text)) text = text.slice(1).trim();
  }
  if (bracketNeedKey && !hasKey) return undefined;
  if (text === "") return undefined;
  const verbMatch = /^([A-Za-z][A-Za-z_-]*)(?=$|[\s:=])/.exec(text);
  if (verbMatch === null) return undefined;
  const verb = verbMatch[1]!.toLowerCase();
  const op = MARKER_VERBS[verb];
  if (op === undefined) return undefined;
  text = text.slice(verbMatch[0].length).replace(/^\s*/, "");
  if (/^[:=]/.test(text)) text = text.slice(1).trim();
  else text = text.trim();
  if (text === "") return undefined;
  let tagText = text;
  // Accept optional wrappers around the whole tag, repeated.
  for (let i = 0; i < 4; i += 1) {
    const wrapped = /^(`+|"+|'+|<+)([\s\S]*?)(`+|"+|'+|>+)$/.exec(tagText.trim());
    if (wrapped === null) break;
    tagText = wrapped[2]!.trim();
  }
  const tag = normalizeTodoTag(tagText);
  if (tag === undefined) return undefined;
  return { op, verb, tag };
}

/** All syntactically accepted marker matches outside code fences/inline code, in order. */
export function scanTodoMarkerSpans(text: string): Array<TodoMarkerSpan & ParsedMarkerParts & { needKey: boolean }> {
  const masked = maskCode(text);
  const spans: Array<TodoMarkerSpan & ParsedMarkerParts & { needKey: boolean }> = [];
  DELIMITED_MARKER.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = DELIMITED_MARKER.exec(masked)) !== null) {
    const matched = match[0];
    const start = match.index;
    const end = start + matched.length;
    let inner: string | undefined;
    let needKey = false;
    if (match[1] !== undefined) inner = match[1];
    else if (match[2] !== undefined) inner = match[2];
    else if (match[3] !== undefined) inner = match[3];
    else if (match[4] !== undefined) {
      inner = match[4];
      needKey = true;
    }
    if (inner === undefined) continue;
    const parsed = parseMarkerInner(inner, needKey);
    if (parsed === undefined) continue;
    spans.push({ start, end, raw: text.slice(start, end), ...parsed, needKey });
  }
  return spans;
}

/**
 * Parse resolved prose status markers against the known tasks: only markers naming exactly one
 * existing task survive, capped at 8 per message in written order.
 */
export function parseTodoMarkers(text: string, phases: readonly TodoPhase[]): TodoMarker[] {
  const tags = deriveTodoTaskTags(phases);
  const tagToContent = new Map<string, string>();
  for (const [content, tag] of tags) tagToContent.set(tag, content);
  const markers: TodoMarker[] = [];
  for (const span of scanTodoMarkerSpans(text)) {
    const content = tagToContent.get(span.tag);
    if (content === undefined) continue;
    markers.push({
      start: span.start,
      end: span.end,
      raw: span.raw,
      op: span.op,
      verb: span.verb,
      tag: span.tag,
      content,
    });
    if (markers.length >= TODO_MARKER_CAP) break;
  }
  return markers;
}

export type TodoMarkerApply =
  | { ok: true; phases: TodoPhase[]; changed: boolean; applied: TodoMarker[] }
  | { ok: false; error: string };

/**
 * Apply markers in written order: done -> completed, start -> in_progress (demoting another per
 * host rule), drop -> abandoned. No-op markers write nothing.
 */
export function applyTodoMarkers(phases: readonly TodoPhase[], markers: readonly TodoMarker[]): TodoMarkerApply {
  const next = cloneTodoPhases(phases);
  const applied: TodoMarker[] = [];
  for (const marker of markers) {
    const hit = findTask(next, marker.content);
    if (hit === undefined) continue;
    const targetStatus: TodoStatus =
      marker.op === "done" ? "completed" : marker.op === "start" ? "in_progress" : "abandoned";
    if (hit.task.status === targetStatus && targetStatus !== "in_progress") continue;
    if (targetStatus === "in_progress") {
      let demoted = false;
      for (const phase of next) {
        for (const task of phase.tasks) {
          if (task !== hit.task && task.status === "in_progress") {
            task.status = "pending";
            demoted = true;
          }
        }
      }
      if (hit.task.status !== "in_progress" || demoted) {
        hit.task.status = "in_progress";
        applied.push(marker);
      }
      continue;
    }
    hit.task.status = targetStatus;
    applied.push(marker);
  }
  const checked = validateTodoPhases(next);
  if (!checked.ok) return { ok: false, error: checked.error };
  return {
    ok: true,
    phases: checked.phases,
    changed: todoPhasesFingerprint(phases) !== todoPhasesFingerprint(checked.phases),
    applied,
  };
}

/** Remove accepted prose marker spans from a body, preserving fenced and inline code. */
export function stripTodoMarkers(text: string): string {
  const spans = scanTodoMarkerSpans(text);
  if (spans.length === 0) return text;
  let out = "";
  let at = 0;
  for (const span of spans) {
    out += text.slice(at, span.start);
    at = span.end;
  }
  out += text.slice(at);
  // Tidy leftover marker-only lines and doubled spaces on the surrounding prose.
  const lines = out.split("\n");
  const kept: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === "") {
      if (kept.length > 0 && kept.at(-1) !== "") kept.push("");
      continue;
    }
    kept.push(line.replace(/[ \t]{2,}/g, " ").replace(/\s+([.,;:!?])/g, "$1").trimEnd());
  }
  while (kept.length > 0 && kept.at(-1) === "") kept.pop();
  return kept.join("\n");
}

// =============================================================================
// Markdown round-trip
// =============================================================================

const STATUS_TO_MARKER: Record<TodoStatus, string> = {
  pending: " ",
  in_progress: "/",
  completed: "x",
  abandoned: "-",
};

const MARKER_TO_STATUS: Record<string, TodoStatus> = {
  " ": "pending",
  "": "pending",
  x: "completed",
  X: "completed",
  "/": "in_progress",
  ">": "in_progress",
  "-": "abandoned",
  "~": "abandoned",
};

const TODO_CONTINUATION_INDENT = "  ";
const TODO_HEADING_PATTERN = /^#{1,6}\s+(.+?)\s*$/;
const TODO_CHECKBOX_PATTERN = /^[-*+]\s*\\?\[(.?)\\?\](?:\s(.*))?$/s;

export function resolveTodoMarkdownPath(input: string, cwd: string): string {
  let raw = input.trim();
  raw = raw.replace(/^(["'`])([\s\S]*)\1$/, "$2").trim();
  if (raw === "") raw = "TODO.md";
  if (raw === "~") raw = os.homedir();
  else if (raw.startsWith("~/")) raw = path.join(os.homedir(), raw.slice(2));
  return path.resolve(cwd, raw);
}

/** Render todo phases as the host's Markdown checklist, byte-identical for copy/export. */
export function phasesToMarkdown(phases: readonly TodoPhase[]): string {
  if (phases.length === 0) return "# Todos\n";
  const out: string[] = [];
  for (let i = 0; i < phases.length; i += 1) {
    if (i > 0) out.push("");
    out.push(`# ${phases[i]!.name}`);
    for (const task of phases[i]!.tasks) {
      const [firstLine, ...continuations] = task.content.split("\n");
      out.push(`- [${STATUS_TO_MARKER[task.status]}] ${firstLine}`);
      for (const line of continuations) {
        const escaped = line.replace(/^(\s*)(?=[#*+\\-]|$)/, "$1\\");
        out.push(`${TODO_CONTINUATION_INDENT}${escaped}`);
      }
    }
  }
  return `${out.join("\n")}\n`;
}

/** Parse a Markdown checklist back into todo phases, mirroring the host's parser and errors. */
export function markdownToPhases(md: string): { phases: TodoPhase[]; errors: string[] } {
  const errors: string[] = [];
  const phases: TodoPhase[] = [];
  let currentPhase: TodoPhase | undefined;
  const lines = md.split(/\r?\n/);
  for (let lineNum = 0; lineNum < lines.length; lineNum += 1) {
    const raw = lines[lineNum]!;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const headingMatch = TODO_HEADING_PATTERN.exec(trimmed);
    if (headingMatch !== null) {
      currentPhase = { name: headingMatch[1]!.trim(), tasks: [] };
      phases.push(currentPhase);
      continue;
    }
    const taskMatch = TODO_CHECKBOX_PATTERN.exec(raw.trimStart());
    const taskLine = lineNum + 1;
    if (taskMatch === null) {
      errors.push(`Line ${taskLine}: unrecognized syntax "${trimmed}"`);
      continue;
    }
    const contentLines = [taskMatch[2] ?? ""];
    while (lines[lineNum + 1]?.startsWith(TODO_CONTINUATION_INDENT)) {
      const line = lines[lineNum + 1]!.slice(TODO_CONTINUATION_INDENT.length);
      const trimmedLine = line.trim();
      if (!trimmedLine || TODO_HEADING_PATTERN.test(trimmedLine) || TODO_CHECKBOX_PATTERN.test(trimmedLine)) break;
      contentLines.push(line.replace(/^(\s*)\\(?=[#*+\\-]|$)/, "$1"));
      lineNum += 1;
    }
    const content = contentLines.length === 1 ? contentLines[0]!.trim() : contentLines.join("\n");
    if (!content) {
      errors.push(`Line ${taskLine}: unrecognized syntax "${trimmed}"`);
      continue;
    }
    if (currentPhase === undefined) {
      currentPhase = { name: "Todos", tasks: [] };
      phases.push(currentPhase);
    }
    const marker = taskMatch[1] ?? "";
    const status = MARKER_TO_STATUS[marker];
    if (status === undefined) {
      errors.push(`Line ${taskLine}: unknown status marker "[${marker}]" (use [ ], [x], [/], [-])`);
      continue;
    }
    currentPhase.tasks.push({ content, status });
  }
  normalizeInProgressTask(phases);
  return { phases, errors };
}

// =============================================================================
// /todo verbs
// =============================================================================

export function tokenizeTodoArgs(input: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let inQuote = false;
  for (let index = 0; index < input.length; index += 1) {
    const ch = input[index]!;
    if (ch === "\\" && index + 1 < input.length) {
      current += input[++index]!;
      continue;
    }
    if (ch === '"') {
      inQuote = !inQuote;
      continue;
    }
    if (!inQuote && /\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current) tokens.push(current);
  return tokens;
}

export function titleCaseWords(text: string): string {
  return text
    .split(/\s+/)
    .filter(Boolean)
    .map(word => word[0]!.toUpperCase() + word.slice(1))
    .join(" ");
}

export function titleCaseSentence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return trimmed;
  return trimmed[0]!.toUpperCase() + trimmed.slice(1);
}

export function findTodoPhaseFuzzy(phases: readonly TodoPhase[], query: string): TodoPhase | undefined {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return undefined;
  const exact = phases.find(phase => phase.name.toLowerCase() === normalizedQuery);
  if (exact) return exact;
  const prefix = phases.filter(phase => phase.name.toLowerCase().startsWith(normalizedQuery));
  if (prefix.length === 1) return prefix[0];
  const substring = phases.filter(phase => phase.name.toLowerCase().includes(normalizedQuery));
  if (substring.length === 1) return substring[0];
  return undefined;
}

/** Exact-then-contains content/tag lookup; ties resolve to the single active match when unique. */
export function findTodoTaskFuzzy(
  phases: readonly TodoPhase[],
  query: string,
): { task: TodoTask; phase: TodoPhase } | undefined {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return undefined;
  const tags = deriveTodoTaskTags(phases);
  const all = phases.flatMap(phase => phase.tasks.map(task => ({ task, phase, tag: tags.get(task.content) ?? "" })));
  const matchExact = (entry: (typeof all)[number]): boolean =>
    entry.task.content.toLowerCase() === normalizedQuery || entry.tag === normalizedQuery;
  const exact = all.find(matchExact);
  if (exact) return { task: exact.task, phase: exact.phase };
  const normalizedTag = normalizeTodoTag(query);
  if (normalizedTag !== undefined) {
    const byTag = all.find(entry => entry.tag === normalizedTag);
    if (byTag) return { task: byTag.task, phase: byTag.phase };
  }
  const matches = all.filter(
    entry =>
      entry.task.content.toLowerCase().includes(normalizedQuery) ||
      entry.tag.includes(normalizedQuery) ||
      // Tag input without the `task-` prefix searches the slug part too.
      (normalizedTag !== undefined && entry.tag.includes(normalizedTag.replace(/^task-/, ""))),
  );
  if (matches.length === 1) return { task: matches[0]!.task, phase: matches[0]!.phase };
  const active = matches.filter(entry => entry.task.status === "in_progress" || entry.task.status === "pending");
  if (active.length === 1) return { task: active[0]!.task, phase: active[0]!.phase };
  return undefined;
}

/** Host-style ops applied to phases; used by `/todo` verbs and editor helpers. */
export type TodoOp =
  | { op: "init"; list?: Array<{ phase: string; items: string[] }>; items?: string[]; phase?: string }
  | { op: "append"; items: string[]; phase?: string }
  | { op: "start"; task?: string }
  | { op: "done" | "drop" | "rm"; task?: string | string[]; phase?: string; items?: string[] };

function taskTargets(phases: readonly TodoPhase[], op: TodoOp): string[] {
  if (!("task" in op) || op.task === undefined) {
    return "items" in op && (op.op === "done" || op.op === "drop" || op.op === "rm") ? (op.items ?? []) : [];
  }
  const values = typeof op.task === "string" ? [op.task] : op.task;
  const tags = deriveTodoTaskTags(phases);
  const out: string[] = [];
  for (const value of values) {
    const hit = findTodoTaskFuzzy(phases, value);
    if (hit !== undefined) out.push(hit.task.content);
    else if (tags.has(value)) out.push(value);
  }
  return out;
}

/** Apply one host-style todo op with the host's normalization, collecting errors. */
export function applyOpsToPhases(
  currentPhases: readonly TodoPhase[],
  ops: readonly TodoOp[],
): { phases: TodoPhase[]; errors: string[] } {
  const errors: string[] = [];
  let phases = cloneTodoPhases(currentPhases);
  for (const entry of ops) {
    if (entry.op === "init") {
      const list = entry.list ?? (entry.items && entry.items.length > 0 ? [{ phase: entry.phase ?? "", items: entry.items }] : undefined);
      if (list === undefined || list.length === 0) {
        errors.push("Missing list for init operation");
        continue;
      }
      const next: TodoPhase[] = [];
      const seenPhases = new Set<string>();
      const seenTasks = new Set<string>();
      for (const part of list) {
        const name = part.phase || DEFAULT_TODO_PHASE;
        if (seenPhases.has(name)) errors.push(`Duplicate phase "${name}" in init list`);
        seenPhases.add(name);
        const tasks: TodoTask[] = [];
        for (const content of part.items) {
          if (seenTasks.has(content)) errors.push(`Duplicate task "${content}" in init list`);
          seenTasks.add(content);
          tasks.push({ content, status: "pending" });
        }
        next.push({ name, tasks });
      }
      phases = next;
      normalizeInProgressTask(phases);
      continue;
    }
    if (entry.op === "append") {
      if (!entry.items || entry.items.length === 0) {
        errors.push("Missing items for append operation");
        continue;
      }
      const seen = new Set<string>();
      let duplicate = false;
      for (const content of entry.items) {
        if (seen.has(content) || phases.some(phase => phase.tasks.some(task => task.content === content))) {
          errors.push(`Task "${content}" already exists`);
          duplicate = true;
        }
        seen.add(content);
      }
      if (duplicate) continue;
      const requested = entry.phase?.trim() ? entry.phase : undefined;
      const active = requested === undefined ? phases.flatMap(phase => phase.tasks).find(task => task.status === "in_progress" || task.status === "pending") : undefined;
      const activePhase = active === undefined ? undefined : phases.find(phase => phase.tasks.includes(active))?.name;
      const name = requested ?? activePhase ?? phases.at(-1)?.name ?? DEFAULT_TODO_PHASE;
      let phase = phases.find(item => item.name === name);
      if (phase === undefined) {
        phase = { name, tasks: [] };
        phases.push(phase);
      }
      for (const content of entry.items) phase.tasks.push({ content, status: "pending" });
      normalizeInProgressTask(phases);
      continue;
    }
    if (entry.op === "start") {
      const targets = taskTargets(phases, entry);
      if (targets.length === 0) {
        errors.push("Missing task content");
        continue;
      }
      if (targets.length > 1) {
        errors.push("start takes a single task: only one task can be in progress");
        continue;
      }
      const result = setTodoTaskStatus(phases, targets[0]!, "in_progress");
      if (!result.ok) errors.push(result.error);
      else phases = result.phases;
      continue;
    }
    if (entry.op === "done" || entry.op === "drop") {
      const status: TodoStatus = entry.op === "done" ? "completed" : "abandoned";
      const targets = taskTargets(phases, entry);
      if (targets.length === 0 && entry.phase !== undefined) {
        const phase = findTodoPhaseFuzzy(phases, entry.phase) ?? phases.find(item => item.name === entry.phase);
        if (phase === undefined) errors.push(`Phase "${entry.phase}" not found`);
        else for (const task of phase.tasks) targets.push(task.content);
      }
      if (targets.length === 0) {
        errors.push(`${entry.op} needs a task, items or a phase`);
        continue;
      }
      for (const content of targets) {
        const result = setTodoTaskStatus(phases, content, status);
        if (!result.ok) errors.push(result.error);
        else phases = result.phases;
      }
      normalizeInProgressTask(phases);
      continue;
    }
    if (entry.op === "rm") {
      const targets = taskTargets(phases, entry);
      if (targets.length > 0) {
        for (const content of targets) {
          const result = removeTodoTask(phases, content);
          if (!result.ok) errors.push(result.error);
          else phases = result.phases;
        }
      } else if (entry.phase !== undefined) {
        const phase = findTodoPhaseFuzzy(phases, entry.phase) ?? phases.find(item => item.name === entry.phase);
        if (phase === undefined) errors.push(`Phase "${entry.phase}" not found`);
        else {
          const result = removeTodoPhase(phases, phase.name);
          if (!result.ok) errors.push(result.error);
          else phases = result.phases;
        }
      } else {
        errors.push("rm needs a task, items or a phase");
      }
      normalizeInProgressTask(phases);
    }
  }
  normalizeInProgressTask(phases);
  return { phases, errors };
}

export const TODO_HELP_TEXT = [
  "Usage: /todo <verb> [args]",
  "  /todo                              Show the TODO checklist",
  "  /todo list                         Select the TODO checklist",
  "  /todo ledger                       Show the TODO change ledger",
  "  /todo edit                         Open the TODO checklist editor",
  "  /todo copy                         Copy todos as Markdown to clipboard",
  "  /todo expand                       Select the full TODO checklist",
  "  /todo collapse                     Show the full-list notice",
  "  /todo export [<path>]              Write todos to file (default: TODO.md)",
  "  /todo import [<path>]              Replace todos from file (default: TODO.md)",
  "  /todo append [<phase>] <task...>   Append a task; phase fuzzy-matched or auto-created",
  "  /todo start  <task>                Mark task in_progress (fuzzy content/tag match)",
  "  /todo done   [<task|phase>]        Mark task/phase/all completed",
  "  /todo drop   [<task|phase>]        Mark task/phase/all abandoned",
  "  /todo rm     [<task|phase>]        Remove task/phase/all (phase removes its tasks; undo with u)",
  "  /todo help                         Show this usage",
].join("\n");

export type TodoCopyResult =
  | { ok: true; partial?: boolean; tmuxBuffer?: boolean; via?: string }
  | { ok: false; partial?: boolean; tmuxBuffer?: boolean; via?: string; error: string };

export interface TodoVerbHost {
  phases: readonly TodoPhase[];
  cwd: string;
  commit(phases: TodoPhase[], action: string, opts?: { removed?: boolean }): { ok: true } | { ok: false; error: string };
  copy?: (text: string) => Promise<TodoCopyResult>;
  writeFile?: (path: string, content: string) => Promise<void>;
  readFile?: (path: string) => Promise<string>;
}

export interface TodoVerbOutcome {
  selection?: "editor" | "ledger";
  notice?: { text: string; level: "info" | "error" };
}

/** Run one board-native `/todo` invocation; mutations commit through `host.commit`. */
export async function runTodoVerb(args: string, host: TodoVerbHost): Promise<TodoVerbOutcome> {
  const trimmed = args.trim();
  if (trimmed === "") return { selection: "editor" };
  const space = trimmed.search(/\s/);
  const verb = (space === -1 ? trimmed : trimmed.slice(0, space)).toLowerCase();
  const rest = space === -1 ? "" : trimmed.slice(space + 1).trim();
  const error = (text: string): TodoVerbOutcome => ({
    notice: { text: text.startsWith("ViBoard:") ? text : `ViBoard: ${text}`, level: "error" },
  });
  const info = (text: string): TodoVerbOutcome => ({ notice: { text, level: "info" } });
  const commit = (
    phases: TodoPhase[],
    action: string,
    opts?: { removed?: boolean },
    notice?: string,
  ): TodoVerbOutcome => {
    const checked = validateTodoPhases(phases);
    if (!checked.ok) return error(checked.error);
    const result = host.commit(checked.phases, action, opts);
    if (!result.ok) return error(result.error);
    return { ...(notice === undefined ? {} : { notice: { text: notice, level: "info" as const } }) };
  };
  switch (verb) {
    case "list":
    case "edit":
    case "expand":
      return { selection: "editor" };
    case "ledger":
      return { selection: "ledger" };
    case "collapse":
      return info("ViBoard: the TODO checklist already shows the full list.");
    case "help":
    case "?":
      return info(TODO_HELP_TEXT);
    case "copy": {
      if (host.phases.length === 0) return info("No todos to copy.");
      if (host.copy === undefined) return error("clipboard copy is unavailable.");
      const result = await host.copy(phasesToMarkdown(host.phases));
      if (!result.ok) {
        if (result.partial) {
          const text = result.error.startsWith("ViBoard:") ? result.error : `ViBoard: ${result.error}`;
          return info(text);
        }
        return error(result.error);
      }
      return info("Copied todos as Markdown to clipboard.");
    }
    case "export": {
      if (host.phases.length === 0) return info("No todos to export.");
      const target = resolveTodoMarkdownPath(rest, host.cwd);
      try {
        if (host.writeFile !== undefined) await host.writeFile(target, phasesToMarkdown(host.phases));
        else await fs.writeFile(target, phasesToMarkdown(host.phases), "utf8");
      } catch (err) {
        return error(`Failed to write todos: ${err instanceof Error ? err.message : String(err)}`);
      }
      return info(`Wrote todos to ${target}`);
    }
    case "import": {
      const source = resolveTodoMarkdownPath(rest, host.cwd);
      let content: string;
      try {
        content = host.readFile !== undefined ? await host.readFile(source) : await fs.readFile(source, "utf8");
      } catch (err) {
        return error(`Failed to read todos: ${err instanceof Error ? err.message : String(err)}`);
      }
      const parsed = markdownToPhases(content);
      if (parsed.errors.length > 0) {
        return error(`Could not parse ${source}:\n  ${parsed.errors.join("\n  ")}`);
      }
      const checked = validateTodoPhases(parsed.phases);
      if (!checked.ok) return error(checked.error);
      const count = checked.phases.reduce((sum, phase) => sum + phase.tasks.length, 0);
      return commit(
        checked.phases,
        `/todo import ${source}`,
        undefined,
        `Imported ${checked.phases.length} phase(s), ${count} task(s) from ${source}.`,
      );
    }
    case "append": {
      const tokens = tokenizeTodoArgs(rest);
      if (tokens.length === 0) return error("Usage: /todo append [<phase>] <task...>");
      let phaseName: string | undefined;
      let content: string;
      if (tokens.length === 1) content = tokens[0]!;
      else {
        phaseName = tokens[0]!;
        content = tokens.slice(1).join(" ");
      }
      const next = cloneTodoPhases(host.phases);
      let target: TodoPhase | undefined;
      if (phaseName !== undefined) {
        target = findTodoPhaseFuzzy(next, phaseName);
        if (target === undefined) {
          target = { name: titleCaseWords(phaseName), tasks: [] };
          next.push(target);
        }
      } else if (next.length > 0) target = next.at(-1);
      else {
        target = { name: DEFAULT_TODO_PHASE, tasks: [] };
        next.push(target);
      }
      if (target === undefined) return error("ViBoard: the target phase is unavailable.");
      const finalContent = titleCaseSentence(content);
      target.tasks.push({ content: finalContent, status: "pending" });
      return commit(next, `/todo append → ${target.name}`, undefined, `Appended to ${target.name}: ${finalContent}`);
    }
    case "start": {
      if (rest === "") return error("Usage: /todo start <task>");
      const hit = findTodoTaskFuzzy(host.phases, rest);
      if (hit === undefined) return error(`No task matched "${rest}". Use /todo to list current tasks.`);
      const result = applyOpsToPhases(host.phases, [{ op: "start", task: hit.task.content }]);
      if (result.errors.length > 0) return error(result.errors.join("; "));
      return commit(result.phases, `/todo start ${hit.task.content}`, undefined, `Started: ${hit.task.content}`);
    }
    case "done":
    case "drop": {
      const target = verb === "done" ? "completed" : "abandoned";
      const op: "done" | "drop" = verb;
      if (rest === "") {
        const all = host.phases.flatMap(phase => phase.tasks.map(task => task.content));
        const next = cloneTodoPhases(host.phases);
        for (const phase of next) for (const task of phase.tasks) task.status = target;
        if (all.length > 0) normalizeInProgressTask(next);
        return commit(next, `/todo ${op} (all)`, undefined, `Marked all tasks ${target}.`);
      }
      const taskHit = findTodoTaskFuzzy(host.phases, rest);
      if (taskHit !== undefined) {
        const result = applyOpsToPhases(host.phases, [{ op, task: taskHit.task.content }]);
        if (result.errors.length > 0) return error(result.errors.join("; "));
        return commit(result.phases, `/todo ${op} ${taskHit.task.content}`, undefined, `Marked ${target}: ${taskHit.task.content}`);
      }
      const phaseHit = findTodoPhaseFuzzy(host.phases, rest);
      if (phaseHit !== undefined) {
        const result = applyOpsToPhases(host.phases, [{ op, phase: phaseHit.name }]);
        if (result.errors.length > 0) return error(result.errors.join("; "));
        return commit(result.phases, `/todo ${op} ${phaseHit.name}`, undefined, `Marked phase ${phaseHit.name} ${target}.`);
      }
      return error(`No task or phase matched "${rest}".`);
    }
    case "rm": {
      if (rest === "") {
        return commit([], "/todo rm (all)", { removed: true }, "Cleared all todos.");
      }
      const taskHit = findTodoTaskFuzzy(host.phases, rest);
      if (taskHit !== undefined) {
        const result = removeTodoTask(host.phases, taskHit.task.content);
        if (!result.ok) return error(result.error);
        return commit(result.phases, `/todo rm ${taskHit.task.content}`, { removed: true }, `Removed: ${taskHit.task.content}`);
      }
      const phaseHit = findTodoPhaseFuzzy(host.phases, rest);
      if (phaseHit !== undefined) {
        const result = removeTodoPhase(host.phases, phaseHit.name);
        if (!result.ok) return error(result.error);
        return commit(result.phases, `/todo rm ${phaseHit.name}`, { removed: true }, `Removed phase: ${phaseHit.name}`);
      }
      return error(`No task or phase matched "${rest}".`);
    }
    default:
      return error(`Unknown /todo verb "${verb}".\n${TODO_HELP_TEXT}`);
  }
}

// =============================================================================
// Tag-keyed task budgets
// =============================================================================

export interface TaskBudgetView {
  budget: ThreadBudget | null;
  spend: ThreadSpend;
  wallclockMs: number;
  state: BudgetState;
}

/** Budget evaluation for a tag-keyed task budget; reuses the thread-budget state machine. */
export function taskBudgetState(
  budget: ThreadBudget | null | undefined,
  spend: ThreadSpend,
  wallclockMs: number,
): BudgetState {
  return budgetState(budget ?? null, spend, wallclockMs);
}

/** Meter view for a task row and budget surfaces: caps, spend, wallclock and evaluated state. */
export function todoTaskBudgetView(
  budget: ThreadBudget | null | undefined,
  spend: ThreadSpend,
  wallclockMs: number,
): TaskBudgetView {
  const effective = budget ?? null;
  return {
    budget: effective,
    spend,
    wallclockMs,
    state: taskBudgetState(effective, spend, wallclockMs),
  };
}

/** Open tasks with their stable tags for the context tail and `viboard_read` (up to `limit`). */
export function todoToolNote(phases: readonly TodoPhase[], limit = 12): string {
  const tags = deriveTodoTaskTags(phases);
  const open = phases.flatMap(phase =>
    phase.tasks
      .filter(task => task.status === "pending" || task.status === "in_progress")
      .map(task => ({ phase: phase.name, task, tag: tags.get(task.content) ?? "" })),
  );
  if (open.length === 0) return "No open todo tasks.";
  const lines = open
    .slice(0, limit)
    .map(
      ({ task, tag, phase }) =>
        `- ${tag}: ${task.content.replace(/\s+/g, " ")} (${task.status}, ${phase})`,
    );
  const more = open.length > limit ? `\n(+${open.length - limit} more open tasks)` : "";
  return `Open todo tasks (tags for markers):\n${lines.join("\n")}${more}`;
}

/** Task budget line for the context tail: `task-fix-build: 82% of 100k tokens`. */
export function taskBudgetNote(tag: string, budget: ThreadBudget, state: BudgetState): string | undefined {
  if (state.tightest === null || state.level === "ok") return undefined;
  const percent = `${Math.round(state.ratio * 100)}%`;
  const measure = state.tightest;
  if (measure === "cost") {
    const cap = budget.cost ?? 0;
    return `${tag}: ${percent} of $${cap.toFixed(2)} cost`;
  }
  if (measure === "seconds") {
    const cap = budget.seconds ?? 0;
    return `${tag}: ${percent} of ${formatBudgetClock(cap * 1_000)} time`;
  }
  const cap = budget.tokens ?? 0;
  return `${tag}: ${percent} of ${formatBudgetTokens(cap)} tokens`;
}

/** Meter text for a task row: warnings/exhaustion paint by the same thresholds as thread budgets. */
export function taskBudgetMeter(
  budget: ThreadBudget | null | undefined,
  spend: ThreadSpend,
  wallclockMs: number,
): { text: string; level: BudgetLevel } | undefined {
  if (budget === undefined || budget === null) return undefined;
  const state = taskBudgetState(budget, spend, wallclockMs);
  if (state.tightest === null) return undefined;
  const level: BudgetLevel = state.ratio >= 1 ? "exhausted" : state.ratio >= BUDGET_WARN_RATIO ? "warn" : "ok";
  return { text: `${Math.round(state.ratio * 100)}%`, level };
}

export interface TaskBudgetMigration {
  /** Budget events to append: a copied budget under a new tag, or `null` clearing a removed tag. */
  budgets: Array<{ tag: string; budget: ThreadBudget | null }>;
  /** Time checkpoints to append under new/cleared tags. */
  times: Array<{ tag: string; elapsedMs: number }>;
  /** Old tag -> new tag for live run rebinding. */
  rebind: Map<string, string>;
}

/**
 * Reconcile tag-keyed task budgets and elapsed checkpoints across a phases commit: renames re-emit
 * under the new tag (dropping the old), removals clear the old budget, and reorder/status changes
 * emit nothing because tags are content-derived.
 */
export function migrateTaskBudgets(
  prev: readonly TodoPhase[],
  next: readonly TodoPhase[],
  budgets: ReadonlyMap<string, ThreadBudget>,
  times: ReadonlyMap<string, number> = new Map(),
): TaskBudgetMigration {
  const migration: TaskBudgetMigration = { budgets: [], times: [], rebind: new Map() };
  const transitions = diffTodoPhases(prev, next);
  if (transitions.length === 0) return migration;
  const prevTags = deriveTodoTaskTags(prev);
  const nextTags = deriveTodoTaskTags(next);
  const renamed = transitions.filter(entry => entry.kind === "renamed" && entry.previous !== undefined && entry.task !== undefined);
  const movedOld = new Set<string>();
  for (const rename of renamed) {
    const oldTag = prevTags.get(rename.previous!);
    const newTag = nextTags.get(rename.task!);
    if (oldTag === undefined || newTag === undefined || oldTag === newTag) continue;
    movedOld.add(oldTag);
    migration.rebind.set(oldTag, newTag);
    const budget = budgets.get(oldTag);
    if (budget !== undefined) {
      migration.budgets.push({ tag: newTag, budget: { ...budget, anchorAt: undefined } });
      migration.budgets.push({ tag: oldTag, budget: null });
    }
    const elapsed = times.get(oldTag);
    if (elapsed !== undefined && elapsed > 0) {
      migration.times.push({ tag: newTag, elapsedMs: elapsed });
      migration.times.push({ tag: oldTag, elapsedMs: 0 });
    }
  }
  const nextContents = new Set(next.flatMap(phase => phase.tasks.map(task => task.content)));
  for (const phase of prev) {
    for (const task of phase.tasks) {
      if (nextContents.has(task.content)) continue;
      const oldTag = prevTags.get(task.content);
      if (oldTag === undefined || movedOld.has(oldTag)) continue;
      if (budgets.has(oldTag)) migration.budgets.push({ tag: oldTag, budget: null });
    }
  }
  return migration;
}
