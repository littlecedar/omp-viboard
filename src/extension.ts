import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { Text, type Component } from "@oh-my-pi/pi-tui";
import type { NativeToolView } from "@oh-my-pi/pi-tui/tools/renderer";

function toolCallSummary(args: { action?: string; title?: string; thread?: string; html?: string }): string {
  const target = args.thread ?? args.title;
  const summary = [args.action ?? "open", target ? sanitizeText(target).replace(/\s+/g, " ").trim() : undefined]
    .filter(Boolean)
    .join(" ");
  return `${summary}${args.html === undefined ? "" : " [form]"}`;
}

import { BoardView, type BoardViewResult, type PaneFocus } from "./board-view";
import { DEFAULT_COMPOSER_SETTINGS, readComposerSettings, type ComposerSettings } from "./composer";
import {
  DEFAULT_STATUS_SETTINGS,
  readStatusSettings,
  type BoardGit,
  type BoardStatusFacts,
  type StatusSettings,
} from "./status";
import { DEFAULT_KNOBS, loadRawSettings, readKnobs, type ViboardKnobs } from "./settings";
import {
  DRAFT_TYPE,
  EVENT_TYPE,
  activeFormMessage,
  applyEvent,
  buildCloseEvent,
  buildCreateEvent,
  buildDraftEvent,
  buildOpenEvent,
  buildPostEvent,
  buildReplyEvent,
  createBoard,
  formatCloseResult,
  formatFormAnswer,
  formatList,
  formatOpenResult,
  formatPostResult,
  formatReadThread,
  formatReplyMessage,
  formatWidgetLines,
  sanitizeText,
  normalizeHtml,
  normalizeMessage,
  normalizeTitle,
  openThreads,
  orderedOpenThreads,
  rebuildBoard,
  rebuildDrafts,
  sanitizeFormData,
  type BoardState,
} from "./state";
import { StreamFeed } from "./stream";
import { formatTurnUsage, TurnUsageTally } from "@oh-my-pi/pi-tui/overlays/usage-row";

const TOOL_NAME = "viboard";
const WIDGET_KEY = "omp-viboard";

export const VIBOARD_PROMPT_MARKER = "`viboard` is active this turn";

export const VIBOARD_PROMPT = `<system-reminder>
Vibe mode: ${VIBOARD_PROMPT_MARKER}. It gives threaded, non-blocking conversations with the operator; each thread is one topic and several refine in parallel while you keep working.

Open a new \`viboard\` thread with \`open\` for each topic or issue as soon as it arises — a decision, preference, or missing fact that genuinely changes the work — so the operator can answer each one asynchronously; never bundle unrelated questions in one thread. Never ask what the repo, tools, or a quick read can answer. After \`open\`, keep working; do not wait or poll — operator replies arrive as user messages. Continue the same topic with \`post\`, and close a thread with \`close\` as soon as its question is answered or the discussion is settled; do not leave answered or moot threads open. When the operator asks you to review a thread, close it if it is settled, otherwise post the remaining question and keep it open. Ask forms open automatically over the stream pane; the operator answers them there. If the operator types a normal reply while a form is open, consider the new input and update the form with \`post\` plus \`html\` when it changes a question or option; otherwise use it as the reply. Use \`list\`/\`read\` to reorient after compaction. A message may carry one short HTML form for structured choices.

Write every thread message in plain, human language for a non-expert: short sentences, no internal jargon, file paths, symbol names, or tool chatter unless the choice needs them. State the question, the options, and what you will do with the answer.
</system-reminder>`;

export const VIBOARD_ACK_PROMPT_MARKER = "The operator messaged viboard";

function threadAckPrompt(threadId: string): string {
  return `<system-reminder>\n${VIBOARD_ACK_PROMPT_MARKER} thread ${threadId}. If a brief acknowledgment in that thread seems appropriate, post one with the \`viboard\` tool; otherwise keep working.\n</system-reminder>`;
}

export interface ViboardExtensionOptions {
  settings?: (cwd: string) => Promise<Record<string, unknown>>;
  composer?: (cwd: string) => Promise<ComposerSettings>;
  statusSettings?: (cwd: string) => Promise<StatusSettings>;
}

interface ViboardDetails {
  action: string;
  id?: string;
  open?: number;
  error?: string;
}

export default function viboardExtension(pi: ExtensionAPI, options: ViboardExtensionOptions = {}): void {
  pi.setLabel("Vibe Board");
  let board: BoardState = createBoard();
  let drafts = new Map<string, string>();
  let feed = new StreamFeed();
  let openView: BoardView | undefined;
  let lastConversationSize: { width: number; height: number } | undefined;
  let lastSelectedId: string | undefined;
  let lastFocus: PaneFocus = "threads";
  let turnCount = 0;
  let pendingAckThreadId: string | undefined;
  let lastVibe: boolean | undefined;
  const turnTally = new TurnUsageTally();
  let turnStartedAt: number | undefined;
  let turnOutputTokens: number | undefined;
  let statusSettings: StatusSettings = DEFAULT_STATUS_SETTINGS;
  let activeMs = 0;
  let activeSince: number | undefined;
  let gitFacts: BoardGit | null = null;
  let gitInFlight = false;
  let gitPending = false;
  let gitGeneration = 0;
  const z = pi.zod;

  const rawSettings = options.settings ?? loadRawSettings;
  const knobsFor = async (ctx: ExtensionContext): Promise<ViboardKnobs> => {
    try {
      return readKnobs(await rawSettings(ctx.cwd));
    } catch (error) {
      pi.logger.warn(`viboard: could not read plugin settings: ${messageOf(error)}`);
      return DEFAULT_KNOBS;
    }
  };
  const composerFor = async (ctx: ExtensionContext): Promise<ComposerSettings> => {
    try {
      return await (options.composer ?? readComposerSettings)(ctx.cwd);
    } catch (error) {
      pi.logger.warn(`viboard: could not read composer settings: ${messageOf(error)}`);
      return DEFAULT_COMPOSER_SETTINGS;
    }
  };
  const readGitSummary = async (cwd: string): Promise<BoardGit | null> => {
    try {
      const [head, status] = await Promise.all([
        pi.exec("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd, timeout: 2_000 }),
        pi.exec("git", ["status", "--porcelain"], { cwd, timeout: 2_000 }),
      ]);
      if (head.code !== 0 || status.code !== 0) return null;
      let staged = 0;
      let unstaged = 0;
      let untracked = 0;
      for (const line of status.stdout.split("\n")) {
        if (line.length < 2) continue;
        const x = line[0]!;
        const y = line[1]!;
        if (x === "?" && y === "?") {
          untracked += 1;
          continue;
        }
        if (x !== " ") staged += 1;
        if (y !== " ") unstaged += 1;
      }
      const branch = head.stdout.trim();
      return { branch: branch === "" || branch === "HEAD" ? null : branch, staged, unstaged, untracked };
    } catch {
      return null;
    }
  };
  const statusSettingsFor = async (ctx: ExtensionContext): Promise<StatusSettings> => {
    try {
      return await (options.statusSettings ?? readStatusSettings)(ctx.cwd);
    } catch (error) {
      pi.logger.warn(`viboard: could not read status settings: ${messageOf(error)}`);
      return DEFAULT_STATUS_SETTINGS;
    }
  };
  const refreshGit = async (ctx: ExtensionContext): Promise<void> => {
    if (ctx.agent.kind !== "main" || !statusSettings.git.enabled) {
      gitFacts = null;
      return;
    }
    if (gitInFlight) {
      gitPending = true;
      return;
    }
    gitInFlight = true;
    const generation = ++gitGeneration;
    try {
      const summary = await readGitSummary(ctx.cwd);
      if (generation === gitGeneration) {
        gitFacts = summary;
        openView?.invalidate();
      }
    } finally {
      gitInFlight = false;
      if (gitPending) {
        gitPending = false;
        void refreshGit(ctx);
      }
    }
  };
  const statusFacts = (ctx: ExtensionContext): BoardStatusFacts => {
    const usage = ctx.sessionManager.getUsageStatistics();
    const context = ctx.getContextUsage?.();
    const model = ctx.model;
    return {
      cwd: ctx.cwd,
      model: model?.name ?? model?.id,
      contextPercent: context?.percent,
      contextTokens: context?.tokens,
      contextWindow: context?.contextWindow,
      usage,
      activeMs: activeMs + (activeSince === undefined ? 0 : Date.now() - activeSince),
      sessionName: ctx.sessionManager.getSessionName(),
      git: gitFacts,
      subscription: model ? ctx.modelRegistry.isUsingSubscription(model) : false,
    };
  };
  const bump = (): void => {
    openView?.invalidate();
  };

  const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

  const usableSize = (size: { width: number; height: number } | undefined) =>
    size && Number.isFinite(size.width) && Number.isFinite(size.height) && size.width >= 1 && size.height >= 1
      ? size
      : undefined;

  /** Live pane measurement while mounted; otherwise the last size the board actually rendered. */
  const conversationSize = (): { width: number; height: number } | undefined => {
    if (openView) {
      const live = usableSize(openView.conversationSize);
      if (live) return live;
    }
    return usableSize(lastConversationSize);
  };

  const textResult = (text: string, details: ViboardDetails) => ({
    content: [{ type: "text" as const, text }],
    details,
  });

  const refreshWidget = (ctx: ExtensionContext): void => {
    if (ctx.agent.kind !== "main" || !ctx.hasUI) return;
    try {
      ctx.ui.setWidget(WIDGET_KEY, formatWidgetLines(board), { placement: "aboveEditor" });
    } catch (error) {
      pi.logger.warn(`viboard: widget update failed: ${messageOf(error)}`);
    }
  };

  const syncTool = async (ctx: ExtensionContext): Promise<void> => {
    if (ctx.agent.kind !== "main") return;
    let vibe = false;
    try {
      vibe = ctx.sessionModes?.getState().vibe.status === "active";
    } catch {
      return;
    }
    const active = pi.getActiveTools();
    const has = active.includes(TOOL_NAME);
    if (vibe !== has) {
      try {
        await pi.setActiveTools(vibe ? [...active, TOOL_NAME] : active.filter(name => name !== TOOL_NAME));
      } catch (error) {
        pi.logger.warn(`viboard: could not ${vibe ? "activate" : "deactivate"} tool: ${messageOf(error)}`);
        return;
      }
    }
    if (lastVibe !== vibe) {
      lastVibe = vibe;
      pi.logger.debug(`viboard: tool ${vibe ? "active" : "inactive"}`);
    }
  };

  const persistDraft = (threadId: string, text: string): void => {
    if ((drafts.get(threadId) ?? "") === text) return;
    if (text) drafts.set(threadId, text);
    else drafts.delete(threadId);
    try {
      pi.appendEntry(DRAFT_TYPE, buildDraftEvent(threadId, text, Date.now()));
    } catch (error) {
      pi.logger.warn(`viboard: could not save the draft: ${messageOf(error)}`);
    }
  };

  const sendReplyToThread = async (
    ctx: ExtensionContext,
    threadId: string,
    text: string,
  ): Promise<{ ok: true } | { ok: false; error: string }> => {
    const thread = board.threads.get(threadId);
    if (!thread || thread.status !== "open") return { ok: false, error: `viboard: thread ${threadId} is closed.` };
    const message = formatReplyMessage(thread, text);
    const event = buildReplyEvent(threadId, text, Date.now());
    try {
      pi.appendEntry(EVENT_TYPE, event);
    } catch {
      pi.logger.warn("viboard: reply could not be saved; it may be missing after resume.");
    }
    applyEvent(board, event);
    pendingAckThreadId = threadId;
    refreshWidget(ctx);
    bump();
    void pi.sendUserMessage(message, { deliverAs: "aside" }).catch((error: unknown) => {
      ctx.ui.notify(`viboard: reply saved locally but could not be delivered (${messageOf(error)}).`, "error");
    });
    return { ok: true };
  };

  const sendFormToThread = async (
    ctx: ExtensionContext,
    threadId: string,
    incoming: Record<string, unknown>,
  ): Promise<{ ok: true } | { ok: false; error: string }> => {
    const thread = board.threads.get(threadId);
    if (!thread || thread.status !== "open") return { ok: false, error: `viboard: thread ${threadId} is closed.` };
    if (!activeFormMessage(thread)) return { ok: false, error: "viboard: this thread has no active form." };
    const data = sanitizeFormData(incoming);
    if (Object.keys(data).length === 0) return { ok: false, error: "viboard: form has no named answers; thread kept open." };
    const normalized = normalizeMessage(formatFormAnswer(data));
    if (!normalized.ok) return { ok: false, error: normalized.error };
    const latest = board.threads.get(threadId);
    if (!latest || latest.status !== "open") return { ok: false, error: `viboard: thread ${threadId} is closed.` };
    const message = formatReplyMessage(latest, normalized.text);
    const event = buildReplyEvent(threadId, normalized.text, Date.now(), data);
    try {
      pi.appendEntry(EVENT_TYPE, event);
    } catch {
      ctx.ui.notify("viboard: form answer could not be saved; it may be missing after resume.", "warning");
    }
    applyEvent(board, event);
    pendingAckThreadId = threadId;
    refreshWidget(ctx);
    bump();
    void pi.sendUserMessage(message, { deliverAs: "aside" }).catch((error: unknown) => {
      ctx.ui.notify(`viboard: form answer saved locally but could not be delivered (${messageOf(error)}).`, "error");
    });
    return { ok: true };
  };

  const parameters = z.object({
    action: z
      .enum(["open", "post", "list", "read", "close"])
      .describe("open: start a thread; post: add a follow-up; list: show open threads; read: full transcript; close: end a thread"),
    title: z.string().optional().describe("One-line topic for open (max 120 characters)"),
    thread: z.string().optional().describe("Thread id for post/read/close, e.g. t1"),
    text: z.string().optional().describe("Your message for open/post (max 20000 characters); may be empty when html carries the question"),
    html: z.string().optional().describe("Optional one <form> for open/post (max 20000 characters)"),
  });

  pi.registerTool<typeof parameters, ViboardDetails>({
    name: TOOL_NAME,
    label: "Vibe Board",
    description: `Run threaded, non-blocking conversations with the operator. Each thread is one topic; open one per topic so several lines of refinement accrue independently. \`open\` starts a thread and returns immediately; \`post\` adds your follow-up to the same thread; the operator replies when free and each reply arrives as a user message. Never wait, poll, or repeat a question; keep working meanwhile. Use \`list\` to reorient after compaction and \`read\` for a thread's full transcript. \`close\` ends a resolved thread.

A message may carry one HTML form (\`html\`), the same grammar the ask tool uses: named radio/checkbox groups, <select>, text inputs, and <textarea>; checked/selected/value preselect; no <button>, <script>, or <style>. Radio and checkbox groups get a free-text "Other" row automatically. The latest form renders automatically over the board's stream pane; the operator answers it there. Open one thread per topic or issue so the operator can answer each asynchronously; never bundle unrelated questions. Close a thread with \`close\` as soon as its question is answered or the discussion is settled, and leave no answered or moot threads open. When the operator asks you to review a thread, close it if settled; otherwise post the remaining question. Ask forms open automatically over the stream pane; if the operator types a normal reply while one is open, consider it and update the form with \`post\` plus \`html\` when it changes a question. Keep forms short. Example: <form><p>Storage for the migration?</p><label><input type="radio" name="store" value="sqlite" checked> SQLite</label> <label><input type="radio" name="store" value="redis"> Redis</label></form>

Write every thread message in plain, human language for a non-expert: short sentences, no internal jargon, file paths, symbol names, or tool chatter unless the choice needs them; state the question, the options, and what happens next.

Actions:
- open: title + text (+ optional html); starts thread tN with your first message.
- post: thread + text (+ optional html); thread may be omitted when exactly one thread is open; text may be empty when html carries the question.
- list: open threads with id, title, message count, and last message.
- read: thread; full transcript, with [form] markers.
- close: thread; removes it from the operator's board.`,
    renderCall(args, _options, theme): Component {
      return new Text(
        `${theme.fg("toolTitle", theme.bold("Vibe Board"))} ${theme.fg("muted", toolCallSummary(args))}`,
        0,
        0,
      );
    },
    describeCall(args): NativeToolView {
      return { tool: { title: "Vibe Board", target: toolCallSummary(args) }, inline: true };
    },
    parameters,

    strict: true,
    approval: "read",
    loadMode: "essential",
    defaultInactive: true,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      if (ctx.agent.kind !== "main") {
        return textResult("viboard is available only to the top-level session.", { action: params.action, error: "subagent" });
      }
      if (!ctx.hasUI) {
        return textResult("viboard needs the interactive TUI.", { action: params.action, error: "no ui" });
      }
      let vibe = false;
      try {
        vibe = ctx.sessionModes?.getState().vibe.status === "active";
      } catch {
        vibe = false;
      }
      if (!vibe) {
        return textResult("viboard is available only in vibe mode. Put open questions in your final answer instead.", {
          action: params.action,
          error: "not vibe",
        });
      }

      if (params.action === "open") {
        const title = normalizeTitle(params.title);
        if (!title.ok) {
          return textResult(title.error, { action: "open", error: title.error, open: openThreads(board).length });
        }
        const html = normalizeHtml(params.html);
        if (!html.ok) {
          return textResult(html.error, { action: "open", error: html.error, open: openThreads(board).length });
        }
        const text = normalizeMessage(params.text);
        const formOnly = html.html !== undefined && (params.text ?? "").trim() === "";
        if (!text.ok && !formOnly) {
          return textResult(text.error, { action: "open", error: text.error, open: openThreads(board).length });
        }
        const event = buildOpenEvent(board, title.text, text.ok ? text.text : "", html.html, Date.now());
        try {
          pi.appendEntry(EVENT_TYPE, event);
        } catch (error) {
          return textResult(`viboard: could not save the thread (${messageOf(error)}); not opened.`, {
            action: "open",
            error: "append failed",
            open: openThreads(board).length,
          });
        }
        applyEvent(board, event);
        refreshWidget(ctx);
        bump();
        return textResult(formatOpenResult(event.id, openThreads(board).length, conversationSize()), {
          action: "open",
          id: event.id,
          open: openThreads(board).length,
        });
      }

      if (params.action === "post") {
        const requested = (params.thread ?? "").trim();
        const open = openThreads(board);
        const threadId = requested || (open.length === 1 ? open[0]!.id : "");
        const thread = board.threads.get(threadId);
        if (!thread) {
          return textResult(
            `No viboard thread ${threadId || "(missing thread)"}. Open: ${openThreads(board).map(item => item.id).join(", ") || "none"}.`,
            { action: "post", error: "unknown thread", open: openThreads(board).length },
          );
        }
        if (thread.status !== "open") {
          return textResult(`Viboard thread ${threadId} is closed. Open a new thread for a new topic.`, {
            action: "post",
            id: threadId,
            error: "closed thread",
            open: openThreads(board).length,
          });
        }
        const html = normalizeHtml(params.html);
        if (!html.ok) {
          return textResult(html.error, { action: "post", id: threadId, error: html.error, open: openThreads(board).length });
        }
        const text = normalizeMessage(params.text);
        const formOnly = html.html !== undefined && (params.text ?? "").trim() === "";
        if (!text.ok && !formOnly) {
          return textResult(text.error, { action: "post", id: threadId, error: text.error, open: openThreads(board).length });
        }
        const event = buildPostEvent(threadId, text.ok ? text.text : "", html.html, Date.now());
        try {
          pi.appendEntry(EVENT_TYPE, event);
        } catch (error) {
          return textResult(`viboard: could not save the post (${messageOf(error)}); thread unchanged.`, {
            action: "post",
            id: threadId,
            error: "append failed",
            open: openThreads(board).length,
          });
        }
        applyEvent(board, event);
        refreshWidget(ctx);
        bump();
        return textResult(formatPostResult(threadId, conversationSize()), {
          action: "post",
          id: threadId,
          open: openThreads(board).length,
        });
      }

      if (params.action === "list") {
        return textResult(formatList(board), { action: "list", open: openThreads(board).length });
      }

      if (params.action === "read") {
        const threadId = (params.thread ?? "").trim();
        const thread = board.threads.get(threadId);
        if (!thread) {
          return textResult(
            `No viboard thread ${threadId || "(missing thread)"}. Open: ${openThreads(board).map(item => item.id).join(", ") || "none"}.`,
            { action: "read", error: "unknown thread", open: openThreads(board).length },
          );
        }
        return textResult(formatReadThread(thread), {
          action: "read",
          id: thread.id,
          open: openThreads(board).length,
        });
      }

      if (params.action === "close") {
        const threadId = (params.thread ?? "").trim();
        const thread = board.threads.get(threadId);
        if (!thread) {
          return textResult(
            `No viboard thread ${threadId || "(missing thread)"}. Open: ${openThreads(board).map(item => item.id).join(", ") || "none"}.`,
            { action: "close", error: "unknown thread", open: openThreads(board).length },
          );
        }
        if (thread.status !== "open") {
          return textResult(`Viboard thread ${threadId} is already closed.`, {
            action: "close",
            id: threadId,
            error: "already closed",
            open: openThreads(board).length,
          });
        }
        const event = buildCloseEvent(threadId, Date.now());
        try {
          pi.appendEntry(EVENT_TYPE, event);
        } catch (error) {
          return textResult(`viboard: could not close the thread (${messageOf(error)}); thread unchanged.`, {
            action: "close",
            id: threadId,
            error: "append failed",
            open: openThreads(board).length,
          });
        }
        applyEvent(board, event);
        refreshWidget(ctx);
        bump();
        return textResult(formatCloseResult(threadId), { action: "close", id: threadId, open: openThreads(board).length });
      }

      return textResult("viboard: unknown action.", {
        action: String(params.action),
        open: openThreads(board).length,
        error: "unknown action",
      });
    },
  });

  const vibeActive = (ctx: ExtensionContext): boolean => {
    try {
      return ctx.sessionModes?.getState().vibe.status === "active";
    } catch {
      return false;
    }
  };

  pi.registerCommand("viboard", {
    description: "Open the viboard board, or start a thread for a topic",
    handler: async (args, ctx) => {
      if (ctx.agent.kind !== "main") {
        ctx.ui.notify("viboard: the board belongs to the top-level session.", "warning");
        return;
      }
      if (!ctx.hasUI || ctx.mode !== "tui") {
        ctx.ui.notify("viboard: the thread view needs the interactive TUI.", "warning");
        return;
      }
      if (!vibeActive(ctx)) {
        const modes = ctx.sessionModes;
        if (!modes) {
          ctx.ui.notify("viboard: this host cannot enter vibe mode.", "warning");
          return;
        }
        try {
          const outcome = await modes.set({ mode: "vibe", action: "enter" });
          if (!outcome.ok) {
            ctx.ui.notify(`viboard: ${outcome.message}`, "warning");
            return;
          }
        } catch (error) {
          ctx.ui.notify(`viboard: could not enter vibe mode (${messageOf(error)}).`, "warning");
          return;
        }
      }

      const raw = args.trim();
      // No topic with threads on the board: reopen where the operator left off instead of starting another thread.
      let initialThreadId: string | undefined = raw === "" ? lastSelectedId : undefined;
      let initialFocus: PaneFocus = raw === "" ? lastFocus : "input";
      if (raw !== "" || orderedOpenThreads(board).length === 0) {
        const answer = raw === "" ? await ctx.ui.input("New viboard thread", "Thread topic") : raw;
        if (answer === undefined) return;
        const title = normalizeTitle(answer);
        if (!title.ok) {
          ctx.ui.notify(title.error, "warning");
          return;
        }

        const event = buildCreateEvent(board, title.text, Date.now());
        try {
          pi.appendEntry(EVENT_TYPE, event);
        } catch (error) {
          ctx.ui.notify(`viboard: could not save the thread (${messageOf(error)}); not opened.`, "error");
          return;
        }
        applyEvent(board, event);
        refreshWidget(ctx);
        initialThreadId = event.id;
        initialFocus = "input";
      }

      const knobs = await knobsFor(ctx);
      const composer = await composerFor(ctx);
      statusSettings = await statusSettingsFor(ctx);
      void refreshGit(ctx);
      await ctx.ui.custom<BoardViewResult | undefined>(
        (tui, theme, _keybindings, done) => {
          let view!: BoardView;
          view = new BoardView({
            host: tui,
            theme,
            board: () => board,
            drafts: () => drafts,
            stream: () => feed.snapshot(),
            saveDraft: persistDraft,
            sendReply: (id, text) => sendReplyToThread(ctx, id, text),
            sendForm: (id, data) => sendFormToThread(ctx, id, data),
            cwd: ctx.cwd,
            composer,
            statusSettings,
            status: () => statusFacts(ctx),
            done: outcome => {
              lastSelectedId = view.selectedThreadId;
              lastFocus = view.focus;
              done(outcome);
            },
            initialThreadId,
            initialFocus,
            saveDelayMs: knobs.draftSaveDelayMs,
            onConversationSizeChange: size => {
              const valid = usableSize(size);
              if (valid) lastConversationSize = valid;
            },
          });
          openView = view;
          return view;
        },
        {
          overlay: true,
          overlayOptions: () => ({
            fullscreen: true,
            width: "100%",
            maxHeight: "100%",
            margin: 0,
            mouseTracking: knobs.mouse,
          }),
        },
      );
      openView = undefined;
    },
  });

  const reload = async (ctx: ExtensionContext): Promise<void> => {
    if (ctx.agent.kind !== "main") return;
    board = rebuildBoard(ctx.sessionManager.getBranch());
    drafts = rebuildDrafts(ctx.sessionManager.getBranch());
    feed.clear();
    turnTally.reset();
    turnStartedAt = undefined;
    turnOutputTokens = undefined;
    turnCount = 0;
    pendingAckThreadId = undefined;
    activeMs = 0;
    activeSince = undefined;
    gitFacts = null;
    refreshWidget(ctx);
    await syncTool(ctx);
    void refreshGit(ctx);
  };

  pi.on("agent_start", () => {
    const now = Date.now();
    turnStartedAt = now;
    activeSince ??= now;
    turnOutputTokens = undefined;
    turnTally.reset();
    feed.begin(now);
    bump();
  });

  pi.on("message_start", event => {
    if (event.message.role === "assistant") feed.generationBegin(Date.now());
  });

  pi.on("message_update", event => {
    const update = event.assistantMessageEvent;
    let changed = false;
    switch (update.type) {
      case "text_start":
        changed = feed.startBlock("text");
        break;
      case "thinking_start":
        changed = feed.startBlock("thinking");
        break;
      case "text_delta":
        changed = feed.delta("text", update.delta);
        break;
      case "thinking_delta":
        changed = feed.delta("thinking", update.delta);
        break;
      case "text_end":
        changed = feed.finishBlock("text", update.content);
        break;
      case "thinking_end":
        changed = feed.finishBlock("thinking", update.content);
        break;
      case "toolcall_delta":
        changed = feed.generationDelta(update.delta);
        break;
    }
    if (changed) bump();
  });

  pi.on("message_end", event => {
    if (event.message.role !== "assistant") return;
    turnOutputTokens = (turnOutputTokens ?? 0) + event.message.usage.output;
    const summary = turnTally.add(event.message, turnStartedAt);
    if (summary) feed.setTurnSummary(formatTurnUsage(summary).text);
    feed.generationEnd(Date.now(), event.message.usage.output);
    bump();
  });

  pi.on("agent_end", (_event, ctx) => {
    if (activeSince !== undefined) {
      activeMs += Date.now() - activeSince;
      activeSince = undefined;
    }
    feed.end(Date.now(), turnOutputTokens);
    turnTally.reset();
    turnStartedAt = undefined;
    turnOutputTokens = undefined;
    bump();
    void refreshGit(ctx);
  });

  pi.on("session_start", async (_event, ctx) => {
    await reload(ctx);
  });
  pi.on("session_switch", async (_event, ctx) => {
    await reload(ctx);
  });
  pi.on("session_branch", async (_event, ctx) => {
    await reload(ctx);
  });
  pi.on("session_tree", async (_event, ctx) => {
    await reload(ctx);
  });
  pi.on("mode_changed", async (_event, ctx) => {
    await syncTool(ctx);
    if (!vibeActive(ctx)) {
      turnCount = 0;
      pendingAckThreadId = undefined;
    }
  });
  pi.on("before_agent_start", async (event, ctx) => {
    await syncTool(ctx);
    if (ctx.agent.kind !== "main" || !vibeActive(ctx)) return;
    const knobs = await knobsFor(ctx);
    const remind = turnCount % (knobs.promptNudgeGap + 1) === 0;
    turnCount += 1;
    const ackThreadId = pendingAckThreadId;
    pendingAckThreadId = undefined;
    const additions: string[] = [];
    if (remind && !event.systemPrompt.some(block => block.includes(VIBOARD_PROMPT_MARKER))) {
      additions.push(VIBOARD_PROMPT);
    }
    if (ackThreadId !== undefined) additions.push(threadAckPrompt(ackThreadId));
    if (additions.length === 0) return;
    return { systemPrompt: [...event.systemPrompt, ...additions] };
  });
}
