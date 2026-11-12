export const EVENT_TYPE = "omp-viboard";
export const EVENT_VERSION = 1;
export const MAX_TITLE = 120;
export const MAX_MESSAGE = 20_000;
export const MAX_HTML = 20_000;
export const MAX_WIDGET_THREADS = 4;

export type Author = "director" | "operator";

export interface Message {
  author: Author;
  text: string;
  at: number;
  html?: string;
  data?: Record<string, unknown>;
}

export interface Thread {
  id: string;
  title: string;
  status: "open" | "closed";
  createdAt: number;
  messages: Message[];
}

export interface BoardState {
  seq: number;
  threads: Map<string, Thread>;
}

export interface OpenEvent {
  v: 1;
  kind: "open";
  id: string;
  title: string;
  text: string;
  html?: string;
  at: number;
}

export interface PostEvent {
  v: 1;
  kind: "post";
  id: string;
  text: string;
  html?: string;
  at: number;
}

export interface ReplyEvent {
  v: 1;
  kind: "reply";
  id: string;
  text: string;
  data?: Record<string, unknown>;
  at: number;
}

export interface CloseEvent {
  v: 1;
  kind: "close";
  id: string;
  at: number;
}

export interface CreateEvent {
  v: 1;
  kind: "create";
  id: string;
  title: string;
  at: number;
}

export type BoardEvent = CreateEvent | OpenEvent | PostEvent | ReplyEvent | CloseEvent;

export type Validation = { ok: true; text: string } | { ok: false; error: string };
export type HtmlValidation = { ok: true; html: string | undefined } | { ok: false; error: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isThreadId(value: unknown): value is string {
  return typeof value === "string" && /^t\d+$/.test(value);
}

function optionalString(value: unknown, max: number): string | undefined | false {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > max) return false;
  return value;
}

function optionalData(value: unknown): Record<string, unknown> | undefined | false {
  if (value === undefined) return undefined;
  if (!isPlainObject(value)) return false;
  return value;
}

export function createBoard(): BoardState {
  return { seq: 0, threads: new Map() };
}

export function parseEvent(value: unknown): BoardEvent | undefined {
  if (!isPlainObject(value)) return undefined;
  if (value.v !== EVENT_VERSION) return undefined;
  if (!isThreadId(value.id)) return undefined;
  if (typeof value.at !== "number" || !Number.isFinite(value.at)) return undefined;
  const id = value.id;
  const at = value.at;

  switch (value.kind) {
    case "create":
      if (typeof value.title !== "string" || value.title.length > MAX_TITLE) return undefined;
      return { v: EVENT_VERSION, kind: "create", id, title: value.title, at };
    case "open": {
      if (typeof value.title !== "string" || value.title.length > MAX_TITLE) return undefined;
      if (typeof value.text !== "string" || value.text.length > MAX_MESSAGE) return undefined;
      const html = optionalString(value.html, MAX_HTML);
      if (html === false) return undefined;
      return { v: EVENT_VERSION, kind: "open", id, title: value.title, text: value.text, at, ...(html === undefined ? {} : { html }) };
    }
    case "post": {
      if (typeof value.text !== "string" || value.text.length > MAX_MESSAGE) return undefined;
      const html = optionalString(value.html, MAX_HTML);
      if (html === false) return undefined;
      return { v: EVENT_VERSION, kind: "post", id, text: value.text, at, ...(html === undefined ? {} : { html }) };
    }
    case "reply": {
      if (typeof value.text !== "string" || value.text.length > MAX_MESSAGE) return undefined;
      const data = optionalData(value.data);
      if (data === false) return undefined;
      return { v: EVENT_VERSION, kind: "reply", id, text: value.text, at, ...(data === undefined ? {} : { data }) };
    }
    case "close":
      return { v: EVENT_VERSION, kind: "close", id, at };
    default:
      return undefined;
  }
}

export function applyEvent(state: BoardState, event: BoardEvent): boolean {
  if (event.kind === "create") {
    const numericId = Number(event.id.slice(1));
    state.seq = Math.max(state.seq, numericId);
    if (state.threads.has(event.id)) return false;
    state.threads.set(event.id, {
      id: event.id,
      title: event.title,
      status: "open",
      createdAt: event.at,
      messages: [{ author: "operator", text: event.title, at: event.at }],
    });
    return true;
  }
  if (event.kind === "open") {
    const numericId = Number(event.id.slice(1));
    state.seq = Math.max(state.seq, numericId);
    if (state.threads.has(event.id)) return false;
    state.threads.set(event.id, {
      id: event.id,
      title: event.title,
      status: "open",
      createdAt: event.at,
      messages: [{ author: "director", text: event.text, at: event.at, ...(event.html ? { html: event.html } : {}) }],
    });
    return true;
  }

  const thread = state.threads.get(event.id);
  if (!thread || thread.status !== "open") return false;

  if (event.kind === "post") {
    thread.messages.push({ author: "director", text: event.text, at: event.at, ...(event.html ? { html: event.html } : {}) });
    return true;
  }
  if (event.kind === "reply") {
    thread.messages.push({ author: "operator", text: event.text, at: event.at, ...(event.data ? { data: event.data } : {}) });
    return true;
  }
  thread.status = "closed";
  return true;
}

export function rebuildBoard(entries: Iterable<unknown>): BoardState {
  const state = createBoard();
  for (const entry of entries) {
    if (!isPlainObject(entry)) continue;
    if (entry.type !== "custom" || entry.customType !== EVENT_TYPE) continue;
    const event = parseEvent(entry.data);
    if (event) applyEvent(state, event);
  }
  return state;
}

export function buildCreateEvent(state: BoardState, title: string, now: number): CreateEvent {
  return { v: EVENT_VERSION, kind: "create", id: `t${state.seq + 1}`, title, at: now };
}

export function buildOpenEvent(state: BoardState, title: string, text: string, html: string | undefined, now: number): OpenEvent {
  return { v: EVENT_VERSION, kind: "open", id: `t${state.seq + 1}`, title, text, at: now, ...(html ? { html } : {}) };
}

export function buildPostEvent(id: string, text: string, html: string | undefined, now: number): PostEvent {
  return { v: EVENT_VERSION, kind: "post", id, text, at: now, ...(html ? { html } : {}) };
}

export function buildReplyEvent(id: string, text: string, now: number, data?: Record<string, unknown>): ReplyEvent {
  return { v: EVENT_VERSION, kind: "reply", id, text, at: now, ...(data ? { data } : {}) };
}

export function buildCloseEvent(id: string, now: number): CloseEvent {
  return { v: EVENT_VERSION, kind: "close", id, at: now };
}

export const DRAFT_TYPE = "omp-viboard-draft";

export interface DraftEvent {
  v: 1;
  id: string;
  text: string;
  at: number;
}

export function buildDraftEvent(id: string, text: string, now: number): DraftEvent {
  return { v: EVENT_VERSION, id, text, at: now };
}

export function parseDraftEvent(value: unknown): DraftEvent | undefined {
  if (!isPlainObject(value)) return undefined;
  if (value.v !== EVENT_VERSION) return undefined;
  if (!isThreadId(value.id)) return undefined;
  if (typeof value.text !== "string" || value.text.length > MAX_MESSAGE) return undefined;
  if (typeof value.at !== "number" || !Number.isFinite(value.at)) return undefined;
  return { v: EVENT_VERSION, id: value.id, text: value.text, at: value.at };
}

export function rebuildDrafts(entries: Iterable<unknown>): Map<string, string> {
  const drafts = new Map<string, string>();
  for (const entry of entries) {
    if (!isPlainObject(entry)) continue;
    if (entry.type !== "custom" || entry.customType !== DRAFT_TYPE) continue;
    const draft = parseDraftEvent(entry.data);
    if (!draft) continue;
    if (draft.text === "") drafts.delete(draft.id);
    else drafts.set(draft.id, draft.text);
  }
  return drafts;
}

export function openThreads(state: BoardState): Thread[] {
  return [...state.threads.values()].filter(thread => thread.status === "open");
}

export function orderedOpenThreads(state: BoardState): Thread[] {
  return openThreads(state).sort((a, b) => {
    const delta = lastMessage(b).at - lastMessage(a).at;
    if (delta !== 0) return delta;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export function lastMessage(thread: Thread): Message {
  return thread.messages[thread.messages.length - 1];
}

export function lastAuthor(thread: Thread): Author {
  return lastMessage(thread).author;
}

const FORM_BLOCK = /<form\b[\s\S]*?<\/form>/i;
const FORM_BLOCKS = /<form\b[\s\S]*?<\/form>/gi;

/** A director message's form: its `html` field, else the first named <form> block in its text. */
export function formHtml(message: Message): string | undefined {
  if (message.author !== "director") return undefined;
  if (message.html) return message.html;
  const match = message.text.match(FORM_BLOCK);
  if (!match) return undefined;
  const html = match[0];
  if (html.length > MAX_HTML || !/\bname\s*=/i.test(html)) return undefined;
  return html;
}

/** The message body with any embedded form markup removed; empty when the form was the whole message. */
export function messageText(message: Message): string {
  if (message.author !== "director") return message.text;
  if (!formHtml(message)) return message.text;
  return message.text.replace(FORM_BLOCKS, "").trim();
}

export function latestFormMessage(thread: Thread): Message | undefined {
  for (let i = thread.messages.length - 1; i >= 0; i -= 1) {
    const message = thread.messages[i]!;
    if (message.author === "director" && formHtml(message)) return message;
  }
  return undefined;
}

/** Latest director form that has no operator form answer after it. */
export function activeFormMessage(thread: Thread): Message | undefined {
  for (let i = thread.messages.length - 1; i >= 0; i -= 1) {
    const message = thread.messages[i]!;
    if (message.author !== "director" || !formHtml(message)) continue;
    for (let j = i + 1; j < thread.messages.length; j += 1) {
      const later = thread.messages[j]!;
      if (later.author === "operator" && later.data && Object.keys(later.data).length > 0) return undefined;
    }
    return message;
  }
  return undefined;
}

export const FORM_INPUT_NOTE =
  "The operator typed this while the ask form is still open. Consider it; if it changes any asked question or option, update the form with `viboard` `post` and `html`; otherwise treat it as the reply.";

/** A normal Input-pane reply with the form-open instruction appended. */
export function formatFormInput(text: string): string {
  return `${text}\n\n${FORM_INPUT_NOTE}`;
}

export const REVIEW_REQUEST =
  "Please review this thread and close it if you agree it can be closed. If something is still open, post the remaining question and keep it open.";

export function hasForm(thread: Thread): boolean {
  return latestFormMessage(thread) !== undefined;
}

export function formatWidgetLines(state: BoardState): string[] | undefined {
  const threads = orderedOpenThreads(state);
  if (threads.length === 0) return undefined;
  const lines = [`viboard · ${threads.length} thread${threads.length === 1 ? "" : "s"} · /viboard to open`];
  for (const thread of threads.slice(0, MAX_WIDGET_THREADS)) {
    const form = latestFormMessage(thread) ? "[form] " : "";
    lines.push(` ${thread.id}${lastAuthor(thread) === "director" ? " *" : "  "} ${form}${thread.title}`);
  }
  if (threads.length > MAX_WIDGET_THREADS) lines.push(` +${threads.length - MAX_WIDGET_THREADS} more · /viboard`);
  return lines;
}

function shorten(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 3)}...`;
}

export function formatList(state: BoardState): string {
  const threads = orderedOpenThreads(state);
  if (threads.length === 0) return "No open viboard threads.";
  const lines = [`Open viboard threads (${threads.length}):`];
  for (const thread of threads) {
    const count = thread.messages.length;
    const body = messageText(lastMessage(thread)).replace(/\s+/g, " ").trim();
    const snippet = shorten(body || "[form]", 160);
    lines.push(`- ${thread.id} "${thread.title}" · ${count} message${count === 1 ? "" : "s"} · last: ${lastAuthor(thread)} · "${snippet}"`);
  }
  return lines.join("\n");
}

export function formatReadThread(thread: Thread): string {
  const count = thread.messages.length;
  const lines = [`Thread ${thread.id} "${thread.title}" (${thread.status}, ${count} message${count === 1 ? "" : "s"}):`];
  thread.messages.forEach((message, index) => {
    const body = messageText(message);
    lines.push(`[${index + 1}] ${message.author}:${body ? ` ${body}` : ""}${formHtml(message) ? " [form]" : ""}`);
  });
  return lines.join("\n");
}

export function formatReplyMessage(thread: Thread, text: string): string {
  return `[viboard thread ${thread.id}] ${thread.title}\n\n${text}`;
}

export function formatFormAnswer(data: Record<string, unknown>): string {
  return `User answers:\n${JSON.stringify(data, null, 2)}`;
}

export interface ConversationSize {
  width: number;
  height: number;
}

function conversationHint(size: ConversationSize | undefined): string {
  if (!size) return "";
  return ` Conversation size: ${size.width} character columns × ${size.height} visible rows (terminal cells). Avoid tables wider than ${size.width} columns; prefer lists.`;
}

export function formatOpenResult(id: string, open: number, size?: ConversationSize): string {
  return `Opened viboard thread ${id} (${open} thread${open === 1 ? "" : "s"} open). Keep working; operator replies arrive as user messages. Do not poll; use post to continue this thread.${conversationHint(size)}`;
}

export function formatPostResult(id: string, size?: ConversationSize): string {
  return `Posted to viboard thread ${id}. Keep working; operator replies arrive as user messages.${conversationHint(size)}`;
}

export function formatCloseResult(id: string): string {
  return `Closed viboard thread ${id}.`;
}

export function sanitizeText(value: string): string {
  return value.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
}

export function normalizeTitle(value: unknown): Validation {
  const raw = String(value ?? "").replace(/\r\n?/g, "\n");
  const text = sanitizeText(raw).replace(/\s+/g, " ").trim();
  if (!text) return { ok: false, error: "viboard: title is required (max 120 characters)." };
  if (text.length > MAX_TITLE) return { ok: false, error: `viboard: title is too long (${text.length} > 120 characters).` };
  return { ok: true, text };
}

export function normalizeMessage(value: unknown): Validation {
  const raw = String(value ?? "").replace(/\r\n?/g, "\n");
  const text = sanitizeText(raw).trim();
  if (!text) return { ok: false, error: "viboard: message is required (max 20000 characters)." };
  if (text.length > MAX_MESSAGE) return { ok: false, error: `viboard: message is too long (${text.length} > 20000 characters).` };
  return { ok: true, text };
}

export function normalizeHtml(value: unknown): HtmlValidation {
  const html = String(value ?? "").trim();
  if (!html) return { ok: true, html: undefined };
  if (html.length > MAX_HTML) return { ok: false, error: `viboard: form is too long (${html.length} > 20000 characters).` };
  if (!/<form\b/i.test(html)) return { ok: false, error: "viboard: form must contain one <form>." };
  if (!/\bname\s*=/i.test(html)) return { ok: false, error: "viboard: the form needs at least one control with a name." };
  return { ok: true, html };
}

function sanitizeFormValue(value: unknown): unknown {
  if (typeof value === "string") return sanitizeText(value);
  if (Array.isArray(value)) return value.map(sanitizeFormValue);
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value)) out[key] = sanitizeFormValue(nested);
    return out;
  }
  return value;
}

export function sanitizeFormData(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) out[key] = sanitizeFormValue(value);
  return out;
}
