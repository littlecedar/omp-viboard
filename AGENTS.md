# Repository Guidelines

Agent-facing guide to the `omp-viboard` repository. The gate `bun run check` is green (1941 pass / 0
fail / 22,712 expect() calls across 30 files, Bun 1.4.5; measured 2027-01-02).
The README is the operator manual; this file covers architecture, files, and conventions for agents
changing the code.

## Project Overview

ViBoard is a public omp extension that adds a threaded, non-blocking question board to omp's vibe mode:
the director asks questions in threads, the operator answers asynchronously, and each answer reaches
the director as a plain user message at a safe handoff point. The board is a fullscreen four-pane TUI
(Threads, Stream, Conversation, Input) with topic, plan, Worker-mirror, permanent oversight and TODO
threads, HTML forms, reply deadlines, per-thread and per-task spend budgets, plan review, and a
compaction overlay.

- Package `omp-viboard`: `private: true` (never published to npm; installed from the public GitHub
  repository), AGPL-3.0-only, version `0.76.0`.
- Pure TypeScript source loaded directly by omp (`omp.extensions: ["./src/extension.ts"]`); there is no
  build, bundle, or emit step.
- 38 source files (24 in `src/`, 14 in `src/tui/`), about 37.7k lines; 30 `bun:test` files plus one
  helper, about 51.3k lines.
- User-visible branding is always `ViBoard`; identifiers stay lowercase (`viboard_*` tools, `/viboard`
  command, `omp-viboard` package).
- `README.md` is the operator manual (quickstart, board, tasks, keys, other install routes,
  uninstall) and points to `docs/MORE.md` for settings, appearance, troubleshooting, and internals;
  both link here for architecture and conventions. `AGENTS.md` is this agent-facing guide.

## Architecture & Data Flow

```mermaid
flowchart LR
  A["agent: viboard_* tools / /viboard"] -->|buildCreateEvent, buildOpenEvent, buildPostEvent, buildCloseRequestEvent, buildCloseEvent, buildCostEvent| S[("session entries<br/>type=custom, customType=omp-viboard")]
  S -->|sessionManager.getBranch + rebuildBoard| B["BoardState (src/state.ts)"]
  B --> V["BoardView (src/board-view.ts)"]
  V -->|sendReply / sendForm / steer| R["buildReplyEvent"]
  R --> S
  R -->|formatReplyMessage + sendUserMessage| A
  E["message_update / message_end"] --> F["StreamFeed (src/stream.ts)"]
  F --> V
  L["subagent lifecycle + AgentRegistry"] --> I["IrcThreads (src/irc.ts)"]
  I --> V
```

### Layering and host seams

- `src/state.ts` imports nothing: pure domain (events, validation, replay, ordering, form/queue/await
  helpers). `src/todo.ts` imports only `state`: checklist normalization, tags, marker parsing/stripping,
  markdown round-trip, ledger diffs, task budgets, `/todo` verbs, and prose-marker application.
  `src/todo-editor.ts` imports `{state, todo}`: the pure checklist/ledger editor machine (selection,
  prompts, budget fields, undo, reorder/drag); `board-view.ts` mounts it and renders both modes.
  `src/worker-runtime.ts` imports nothing: host-free `WorkerRuntime` over an injected `WorkerHost`
  (spawn validation, agent alias resolution, steer/settle-queue/follow-up send routing, kill,
  definitions, persisted hydration, job-event usage folding, pending delivery, shutdown) returning
  result unions and never throwing across the boundary.
- `src/card-name.ts` imports only `./plan`: deterministic WORKER card naming (`WORKER_NAME_MAX = 26`,
  `runIdSuffix`, `workerNameFromBrief`, `workerNameFallback`, `workerNameFromModelReply`,
  `WORKER_LABEL_SYSTEM_PROMPT`, `workerLabelPrompt`).
- `src/tool-args.ts` imports nothing: pure argument specs, operator-approved alias tables, coercion,
  type/enum checks, mode-aware edit rules, and derived-key stripping for ViBoard and built-ins.
  `src/builtin-proxy.ts` imports only `./tool-args`: same-name read/bash/write/edit proxies and their
  `session_start` installer, delegating live metadata/approval to the native tool and executing
  through `ctx.invokeTool`.
- `src/host.ts` exposes the guarded `localBuiltinHost(agentId)` shortcut seam over the local
  `AgentSession` (`getToolByName`, `setToolBuiltIn`, `proposeHeadRefresh`), feature-detected by
  callers so a missing host degrades to ViBoard-only normalization, and the guarded
  `MainFollowUpBridge` (`mainFollowUpBridge`/`localMainFollowUpBridge`) over the same session's
  follow-up queue: copied-queue snapshots, identity claims, and gated `moveFollowUpsToSteering`
  promotion, the JUDGE-role probes including `askTelegraphicJudge`, and the guarded
  `session/side-request` `completeSideRequest` loader behind `askWorkerLabel` (`widget` role). It
  also holds the guarded
  worker seams: `createWorkerToolSession` (minimal `ToolSession` adapter over the live main
  session, undefined on drift), `workerHostAvailable` (sessionManager `getCwd`/`getSessionFile`,
  settings, boolean `hasUI`, and a registered `wait` tool), and `createWorkerHost` (real
  `WorkerHost` over `AsyncJobManager`, structured subagent runs/follow-up turns, steer, lifecycle
  keep-alive/release, agent-definition discovery through `discoverAgents` plus session agents,
  and persisted parked/aborted subagents).
- `src/tui/*` never imports a top-level module: `tui/form.ts` -> `{text, editor, theme}`,
  `tui/layout.ts` -> `{text, keys}`, `tui/viewport.ts` -> `text`.
- `src/board-view.ts` is the composition root for pi-tui nodes/painters/widgets. It imports `tui/*` plus
  `{state, composer, settings, style, brand, status, stream, compaction}` and host
  `tools/html-form/{parse,data}`. Only `src/tui/*` builds pi-tui nodes, painters, or widgets.
- `src/extension.ts` is the only module that receives `ExtensionAPI` and registers the tool, the
  command, and every lifecycle hook. `src/host.ts` is the only other module that takes an
  `ExtensionContext` (as a parameter) and the single place for host-private reads (registry handles,
  `resolveJudge`, the `tui.mouse` override, `/context` modules, and the live todo tracker seams
  `readTodoPhases`/`commitTodoPhases` with their branch-scan/append fallbacks and clipboard copy), each
  guarded and marked with a `shortcut:` note.
- `src/tui/board-node.ts` is the one host-private mount: the `viboard` canvas role, its painter and
  pointer widget, pinned by a comment and a test.
- Host imports are deep, unversioned subpaths (`@oh-my-pi/pi-tui/text/width`,
  `@oh-my-pi/pi-coding-agent/config/settings`, ...). `@oh-my-pi/pi-agent-core` is host-provided only
  and is never imported.
- One-way direction: extension -> board-view -> {tui/*, state, composer, settings, style, brand,
  status, stream, compaction}; status -> brand -> tui/*; host -> {state, compaction, card-name};
  irc -> {state, stream, card-name}; card-name -> plan; plan -> state; compaction -> tui/format.

### Tools

Eight small board tools, one per action, all `strict: true`, `approval: "read"`,
`loadMode: "essential"`, `defaultInactive: true`, registered only in vibe mode next to
`viboard_context`:

|Tool|Parameters|
|---|---|
|`viboard_open`|`title`, `text`, optional `html`|
|`viboard_post`|`text`, optional `thread`, optional `html`|
|`viboard_threads`|none|
|`viboard_read`|optional `thread`|
|`viboard_close`|`thread` (required; closes directly after a ctrl-r request, else posts a close request the operator must agree to)|
|`viboard_plan`|`title`, `text`, optional `slug`|
|`viboard_propose`|`thread`, optional `query`, optional `text`|
|`viboard_budget`|`thread` (required), optional numeric `tokens`, `cost`, `seconds`|

Four worker tools share the same strict / essential / inactive / lenient flags and one-action shape:

|Tool|Parameters|Approval|
|---|---|---|
|`viboard_spawn`|`task`, optional `agent` (default `task`; `fast` -> `sonic`, `good` -> `task`; any discovered agent definition), optional `name` (at most 48 characters)|`exec`|
|`viboard_send`|`worker`, `message` (steers a running worker, queues while settling, else starts a follow-up turn)|`exec`|
|`viboard_kill`|`worker`|`exec`|
|`viboard_list`|none (tracked worker roster plus available definitions)|`read`|

The host's native `wait` tool is offered alongside the worker tools as the waiter (pending worker
results also self-deliver as `async-result` messages); there is no `viboard_wait` tool.

The board handlers share one `runTool(action, params, ctx)` body; the worker handlers share
`runWorkerTool(action, toolCallId, params, ctx)`, re-normalizing through `normalizeViboardArgs` and
returning text plus details (`action`, `id`, `worker`, `error`). `VIBOARD_TOOL_NAMES` is the single
source of the board wire names, the active-set sync, and the tool-call feed's skip rule;
`VIBOARD_WORKER_TOOL_NAMES` is the same source for the four worker names. Descriptions stay one
line; deeper guidance lives in `VIBOARD_RULES` and `skills/viboard/SKILL.md`. `bun test` pins the
o200k token budgets (`VIBOARD_RULES` <= 540, the twelve board+worker tools <= 1171 strict,
`viboard_context` <= 530 strict, `VIBE_WORKER_NOTE` <= 170, the static prompt <= 780,
`VIBOARD_COMPACT_RULES` <= 180, `VIBE_WORKER_COMPACT_NOTE` <= 115, the compact static prompt
<= 235), so a description cannot quietly re-inflate the prompt. Measured at this content: rules 538,
toolset 38, delegation 149, availability 51, static 776, compact rules 171, worker 164, compact
worker 102, compact static 222; thirteen tools 1643 strict — board 889, workers 282
(`viboard_spawn` 114, `viboard_send` 80, `viboard_kill` 48, `viboard_list` 40) — `viboard_context`
472; host `wait` is ~358 host-side, bringing the active surface to ~2001.

Activation and masking (`syncTool`, main sessions only): `workerCapability(ctx)` is true when the
`workerHost` test seam is supplied or `localMainSession(ctx.agent.id)` passes
`workerHostAvailable`. On a worker-capable host, vibe mode activates the 8 board tools,
`viboard_context` (when `contextTool` is on and not revoked), the 4 worker tools, and host `wait`,
and masks the host `vibe_spawn`/`vibe_send`/`vibe_wait`/`vibe_kill`/`vibe_list` tools and `task`;
`read`/`todo` stay as the host left them. With vibe off but live tracked workers (a runtime record
whose state is not `dead`), it offers `viboard_send`, `viboard_kill`, `viboard_list`, and `wait`
(no `viboard_spawn`) and leaves host tools alone; with no workers it restores the pre-vibe set.
Without the capability probe, worker tools stay inactive, no host tool is masked, and the host's own
tools remain usable. `workerRuntimeFor` lazily builds the runtime from
`options.workerHost?.(ctx) ?? createWorkerHost(pi, ctx)` and calls `hydrate()`;
`resetWorkerRuntime` shuts it down and clears it on session reload/shutdown. On reload, `reload()`
re-creates the runtime and re-hydrates it on a worker-capable host (`if (workerCapability(ctx)) workerRuntimeFor(ctx)`, right after `refreshAgents` and before `syncTool`), so persisted workers and pending result delivery show immediately without waiting for the next worker call. `runWorkerTool`
refuses subagents (`error: "subagent"`), non-TUI hosts (`no ui`), spawn outside vibe (`not vibe`),
non-spawn calls outside vibe with no tracked workers (`not vibe`), and a missing host seam
(`unavailable`).

Argument tolerance (validation-before-hook): omp validates raw arguments before it emits `tool_call`,
so all thirteen ViBoard tools and the same-name `read`/`bash`/`write`/`edit` proxies opt into
`lenientArgValidation: true`. Worker tools add `brief`/`prompt` for `task`, `kind`/`definition` for
`agent`, `title` for `name`, `id`/`worker_id`/`workerId` for `worker`, and `text`/`content`/`body`
for `message`. `normalizeViboardArgs` and `normalizeBuiltinArgs(toolName, args,
declaredKeys?)` in `src/tool-args.ts` apply the operator-approved synonyms: canonical wins (present
means a non-null own value; aliases are deleted), unknown keys stay and are named only in
missing-required errors, optional nulls drop, required nulls are missing, numeric strings coerce for
`viboard_budget` caps and `bash.timeout`, and type/enum checks run after coercion; they never mutate
input and return `{block: true, reason}` with the parameter list and no echoed values. Built-in rules
follow the live native schema's declared keys: `read` maps `path` plus `offset`/`limit` (leaving
native range keys untouched), `bash` maps `command`/`timeout`, `write` maps `path`/`content`, and
`edit` resolves replace/patch/input-only modes with no cross-mode synthesis. The `tool_call` hook
normalizes before approval, events, and persistence: the plan-gate view keeps normalized targets
(`file_path` aliases and hashline's derived `path`/`paths`), while the execution revision strips
undeclared synthetic `path`/`paths` for input-only edits; ViBoard/`viboard_context` `execute` guards
re-normalize calls that bypass the loop. `src/builtin-proxy.ts` installs each proxy at `session_start`
through `src/host.ts`, delegates live metadata and wrapped approval/cache/target callbacks to the
native tool, drains the registration barrier with `pi.setActiveTools(pi.getActiveTools())`, restores
`setToolBuiltIn(name, true)` + `proposeHeadRefresh()`, re-normalizes in `execute`, and delegates to
`ctx.invokeTool(normalized)` returning the native result untouched (`content`/`details`/`isError`);
the `tool_result` hook remains the sole result rewriter (canonical `input.path` for image reads,
`details.diff` appended once). Missing host seams warn once and fall back to ViBoard normalization
plus hook-only optional built-in aliases (`bash.timeout*`, `read.line`/`max_lines`); missing
`ctx.invokeTool` returns a clear tool error.

Operator-approved broad synonyms; suspect this table first if an argument-mapping bug appears (the
alias table lives in `src/tool-args.ts`).

`viboard_read` output is bounded to `MAX_READ_CHARS = 12_000` characters, or
`COMPACT_READ_CHARS = 4_000` in compact mode: under the ceiling it is the byte-identical full
transcript; over it the header survives, complete messages are taken 1/3 from the opening and 2/3
from the newest end, oversized boundary messages are clipped inline, and one explicit marker names
the omitted message range and character total. The handler builds the complete transcript with
`{ limit: Infinity }`, saves it through `ctx.sessionManager.saveArtifact`, and passes `spillUrl(id)`
(`local://<id>.log`) to the marker; save failures or a missing id log one `pi.logger.warn` and fall
fall back to the no-link marker. `formatList` still lists every open thread id with its 160-char snippet.

### Worker runtime

- `WorkerRuntime` (`src/worker-runtime.ts`) tracks workers by host run id with state
  `running`/`settling`/`idle`/`dead`, resolved `agent`, optional display `name` (<= 48 chars),
  `jobId`, settling message queue, and folded `{tokens, cost}` usage; every call returns a result
  union and host exceptions are caught.
- `spawn` rejects an empty task and oversized names; `WorkerRuntime.resolveAgent` defaults empty to
  `task` and maps `fast` -> `sonic`, `good` -> `task`, passing unknown names through to
  `createWorkerHost` for definition validation. `createWorkerHost.spawn` resolves the agent through
  `discoverAgents` plus session agents (bundled `task`/`sonic`/`reviewer`/`scout`/`security-reviewer`,
  ViBoard's shipped `plan-drafter`/`plan-scouter`, user `~/.omp/agent/agents/*.md`, project
  `.omp/agents/*.md`, plugin agents), reserves a structured subagent id, and registers a
  keep-alive detached run on `AsyncJobManager`. `viboard_spawn` refuses a `plan-drafter` brief
  without `[ViBoard plan <id> <slug>]` (the plan gate binding); `plan-drafter` spawns only
  read-only `plan-scouter` children, and marker-bound `plan-scouter` prompts skip the injected
  drafting contract. Plan prompts select `plan-drafter` while `good` still resolves to `task`.
- `send` routes by worker state: `running` steers through the host (`mode: "steer"`); `settling`
  queues the message (`mode: "queued"`) and the job-event drain sends it as a follow-up turn once
  the worker settles; `idle` checks liveness (`ensureLive`) and starts a follow-up turn
  (`mode: "followUp"`, refreshing the job id); `dead` refuses.
- `kill` cancels/releases the host run (best effort cancel then tombstone release), marks the worker
  `dead`, and clears its queue. `list` returns the tracked roster plus the host's cached agent
  definitions (refreshed at construction, on spawn, and when empty). `hydrate` loads persisted
  parked/aborted subagents as `idle` records without replacing tracked ones. Job events fold usage
  deltas; `shutdown` unsubscribes and clears queues.
- `pendingDelivery()` asks the host (`isDeliveryPending` per tracked job id and
  `pendingDeliveryJobIds`) whether any tracked worker result is still undelivered; probe failures
  warn and fail open. The extension's `workerDeliveryPending()` wraps it to gate
  `trackedHostFollowUpsClear`, `scheduleWaitFlush` (arming the 100 ms retry), and `armQueueRetry`,
  so queued operator replies cannot ship ahead of a pending worker result.
- An otherwise idle Director keeps its activity row out of bare `idle`: `statusFacts` reports
  `waiting for worker…` while any tracked worker is `running`/`settling` and `worker result pending`
  while `workerDeliveryPending()` holds. The Oversight/approved-PLAN activity rows read that
  same `working` text, with hue by state: cyan (`borderAccent`) for agent/drafting/approved
  work, green (`success`) for waiting on a worker, warning for a pending result. One contained
  250 ms probe timer (no animation clock) repaints only when the pending label changes, stops
  and clears as soon as pending clears or a turn starts, and is cleared on board close, reload, and
  `session_shutdown`. A reload re-creates and re-hydrates the worker runtime on a worker-capable
  host before the final `armPendingTimer(ctx)`, so persisted workers and pending delivery re-arm
  the probe immediately instead of waiting for the next worker call.
  On host 19.9.0 the queued async-result idle wake path is wired end to end
  (`YieldQueue.#enqueue` -> `scheduleIdleFlush` ->
  `#openIdleDeliveryWindow` -> `#closeIdleDeliveryWindow` -> `injectIdle` -> `agent.prompt`), so
  ViBoard does not send a nudge prompt.

### Event-sourced board

- Session entries are `{type:"custom", customType:"omp-viboard", data:<BoardEvent>}` with
  `EVENT_VERSION = 1`. Events: `create`, `open`, `post`, `reply`, `advisor`, `decision`
  (`call: await|telegraphic|plan-offer|plan-split|split`, text 1..400), `close`, `question`
  (linked to one parent form field: `title`, `parentId`, `field`, `label`), `propose`,
  `promote`, `split`, `recall` (legacy; a recall now leaves no row and writes nothing — the replay
  branch stays for old sessions), `cost` (optional `tokens` and `source: director|task|spawn`; absent
  `legacy`), `deadline` (per-thread countdown/reminder mute), `budget` (nullable token/cost/seconds
  caps plus `elapsedMs`), `budget-time` (monotonic wallclock checkpoint), `todo` (the permanent TODO
  thread, title `TODO`), `todo-actor` (`source: operator-editor|prose|operator-command`), `todo-task-budget`
  (tag-keyed nullable token/cost/seconds caps plus `elapsedMs`; null caps clear the budget), and
  `todo-task-time` (monotonic tag-keyed active wallclock checkpoint clamped by the seconds cap),
  `prune` (batch of explicitly closed non-permanent thread ids plus the recorded `seq`), and `trim`
  (one open thread's `drop` oldest rows). Older builds skip the unknown kinds, drop unknown notice
  kinds, and replay a promoted thread as a topic;
  a session from an older build lacks the `todo` event and reseeds it on load without consuming the
  next operator thread id (`ensureTodoThread` reserves `t0`). The permanent Oversight thread is seeded
  the same way: `reload()` and `showBoard` call `ensureOversightThread(ctx)` right after
  `ensureTodoThread(ctx)`, and when the rebuilt board has no thread of kind `oversight`,
  `buildOversightThreadEvent(state, now)` yields one flagged `create` event (`oversight: true`, title
  `General`, id `t${state.seq + 1}`, the next free thread id) that is appended and applied; a failed
  append logs a warning and leaves the board unchanged. TODO is seeded first so ids are `t0` then the
  next free id, and `rebuildBoard`'s legacy `Oversight`-title promotion and retitling to `General` run
  first so no duplicate is seeded. Drafts are a second family (`omp-viboard-draft`); pane shapes are a
  third (`omp-viboard-pane-shape`, per durable thread plus the shared `__worker__` sentinel for IRC
  mirrors): last entry wins, `shape: null` clears, and double-clicking a pane frame resets the
  selected thread or mirror to the board-open baseline. Context control adds two more:
  `omp-viboard-context` (the full marks list, last entry wins) and
  `omp-viboard-context-discipline` (strikes and revocation, written only when they change).
- `decision` rows record model decision calls as the `Decision` actor: `authorLabel` maps
  `decision` to `Decision`, `speakerWord`/`formatReadThread` print it, the board paints the violet
  palette (`#b9a8ff`→`#6a52c9`), and `isActorNote` covers `advisor` + `decision` so both are skipped
  by `lastReplyMessage`, `operatorRequestedClose`, card `summaryText`, `planOfferTranscript`, and
  plan-offer counts/regrowth. They land in the linked open thread or open Oversight (`General`) when
  it is closed or absent, record only (no cost event, deadline, ledger, or prompt), and `#unread`
  treats them as news like Advisor rows. Judge rows read
  `<Question> (<threshold>%)? <Yes|No> (<score>%)` with whole-integer percents and the score
  measuring the Yes answer: `Does this reply stop for Operator input` (await threshold, score =
  hunger), `Does this message read as compressed notes` (60), `Should this conversation become a
  plan` (60), and `Should this plan be split into child plans` (60); choice judges score a No
  choice as the confidence complement. Every numeric await-judge score on a non-board turn records
  an `await` row, below `awaitJudgeThreshold` included: the row is visibility-only, and only scores
  at or above the threshold drive `VIBOARD_AWAIT_NOTE`. A `plan-offer` Decision row is a durable
  marker: a quiet veto holds re-offer and re-judge until six non-decision rows arrive. Old builds
  skip the event.
- `applyEvent` is the only mutator, used both live and on replay. `rebuildBoard(entries)` replays
  matching entries, then promotes the newest open thread titled `Oversight` and retitles a legacy
  `Oversight` thread to `General`.
- Rebuild runs in `reload()` from `sessionManager.getBranch()`, called by `session_start`,
  `session_switch`, `session_branch`, and `session_tree` only. Tool and message events mutate the
  in-memory board in place; the board is not re-replayed on every event.
- Bounded retention (`runRetention`): `planClosedThreadPrune` prunes explicitly closed non-`oversight`/
  non-`todo`/non-IRC threads past `closedThreadRetentionSeconds` (default 900), then caps the newest
  closed threads at `closedThreadRetentionMax` (default 100); protected queued-input thread ids stay,
  and a closed QUESTION with `closeAnswer` whose open parent still has an active form stays until
  the parent form is answered or the parent closes (pending backfill).
  `planThreadTrim` trims an over-limit open thread (default `threadMessageRetention` 100) to 80% of the
  limit, never while an active form, undecided plan review, pending close request, or queued input
  holds it, and preserves the newest row, latest director proposal/form, and newest operator row.
  Append-then-apply failures leave live state untouched and log once per streak. A successful prune
  cleans every thread-keyed runtime map (pane shapes, drafts, seen, plan-reveal, deadlines, budget
  notices, ack/prompt, turn sets, run bindings, plan-gate bindings) and clears pruned threads from
  reloaded drafts and pane shapes while keeping the `__worker__` mirror shape. Triggers: `reload()`
  after rebuild, `showBoard`, main `agent_end` when terminal, host-idle,
  and not compacting or handing off, and `/viboard prune [closed|messages|all]`; never side turns or
  subagents, no timer. `rebuildBoard` applies both kinds in order and pre-scans prune ids to skip
  their replay while keeping `seq`, splits, cost, and trim cutoffs exact. Old builds skip unknown kinds.
- Thread ordering (`KIND_RANK`) groups oversight -> todo -> topic -> plan -> QUESTION -> irc (topic
  is the catch-all rank), then sorts within a group oldest-created or newest-activity first, with an
  id tiebreak. Plan-linked QUESTIONs follow their plan depth-first (siblings sorted, nested children
  after their parent); QUESTIONs rooted at a topic, an absent/closed parent, or a malformed cycle
  stay in the flattened QUESTION group. The board's list merges board threads with live Worker
  mirrors through `orderedThreads([...board, ...mirrors], sort)`. `awaitingOperator` is false for
  oversight and TODO threads; a QUESTION with only its seeded Director opening row is also waiting
  on the operator until they write. Empty-field discuss opens a QUESTION with an automated Operator
  prompt row asking the Director to explain the linked question and recommend an answer, so the
  thread becomes listable; the row is not an operator answer, form answer, close consent, or
  default thread. The Threads pane draws the plan-rooted QUESTION connector
  (three columns per depth, selection bar at column 0, `theme.symbols.box` glyphs, rails retained
  when scrolled off the top).
- Drafts are a second entry family (`omp-viboard-draft`): per-thread composer text is saved when
  the composer closes, the thread switches, or a turn boundary arrives, and is replayed with the
  board; a send or recall clears it. The old `draftSaveDelaySeconds` key is accepted but ignored.
- Form answers are view state (`#formAnswers`), keyed by thread and field name: `#releaseForm`
  stashes the outgoing form's `answers()` and a rebuild passes them back, so a thread switch keeps
  them; a replacement form keeps only names it still asks with the same kind, matched by option
  value. A successful submit clears the thread's entry, and the answered message is not re-stashed.
- Invariants: ids match `t\d+`; create/open raise `seq`; duplicate ids are refused; at most one
  oversight thread and at most one TODO thread (both permanent and never close, `error: "permanent"`);
  TODO has no operator budget of its own (its bar mirrors Oversight's); a plan closes only at `approved`
  (a replayed close on an undecided plan is ignored; the tool returns `error: "undecided"`); split
  requires a plan parent, unique child ids, and 2..6 parts; a review-form reply moves the stage
  (`refine` -> drafting, otherwise approved); `promote` requires an open topic with no plan path and
  a valid, unused plan URL, then keeps id and messages while setting kind/plan path/drafting.
  `question` requires an open topic/plan/question parent with an active form, a non-empty label
  (field 1-200, label 1-2,000) and no other open child for the same field; the opening row is
  Director-authored with the complete field question (title stays capped at 120) and the operator's
  typed text stays only in the persisted draft. Discussing a field with no operator-entered text
  (non-whitespace typed or `Other` text; untouched prefills and picks alone do not count) queues a
  durable automated Operator prompt (`automated: true` on the reply, valid only on a QUESTION with
  no `data`/`notice`) asking the Director to explain the linked question and recommend an answer;
  it counts as an operator move for deadlines and `lastReplyMessage`, but never as an operator
  answer, close consent, ack, recall/ship, default-thread target, or backfill (older builds read it
  as a plain Operator reply). Child QUESTIONs may nest, an open direct child blocks
  submitting the parent form and blocks closing or splitting the parent (`error: "open children"`
  from `viboard_close`, naming every open child), and only an explicit `closeAnswer` closes a
  QUESTION with its accepted answer (clipped to 4,000 for backfill); an answerless QUESTION close or
  a `closeAnswer` on a non-QUESTION close is refused in replay and the prune pre-scan alike. An
  older build skips the unknown kind and replays a promoted thread as a topic.
- Closing needs both sides: `viboard_close` closes directly only after the operator's `ctrl-r`
  review request (below); otherwise it posts a board-authored close-request `post` event
  (`closeRequest: true`, carrying `<form>` with radio `close_request`
  values `close`/`keep`, `keep` preselected, a human caption immediately before the radio group)
  and refuses while another form is open (`error: "form open"`), a close request is already pending
  (`error: "pending"`), or open direct QUESTION children exist (`error: "open children"`). A
  QUESTION never closes directly: `viboard_close` requires `answer` (1-2,000 characters) and posts
  the same close-request form carrying `proposedAnswer`, preselecting `close` (accept; plain close
  forms still preselect `keep`) with an optional clarification; accepting stores the reply, closes
  with `closeAnswer`, and backfills the parent form field, while keeping requires a clarification
  and delivers it. `closeCommittedThread` rechecks
  open children and requires a sanitized non-empty accepted answer for QUESTION closes (no
  answerless fallback). Close-request forms (plain and QUESTION) offer no discuss button or `C-d`,
  and a form whose linked QUESTIONs are open paints Submit muted and disables Enter/Ctrl+Enter/click
  until the last child closes. The durable `closeRequest` message marker — not answer data or prose
  — is what lets only that form's `close` answer close the thread; a normal form carrying a
  `close_request` field cannot close it. Oversight still refuses `permanent`, an undecided plan
  still refuses `undecided`, and a legacy raw `close` event still close-replays through `applyEvent`.
- The operator's `ctrl-r` review request is durable consent to close. `operatorRequestedClose`
  reads the newest operator row, skipping director and actor rows (advisor/decision) and session
  notices (compaction, gate, error): `notice === "review"` means the request is pending. A later
  operator reply, form answer, or `ctrl-u` update row supersedes it; queued requests are not rows
  until commit.
  Any queued operator input for the thread (a queued close answer, reply, form answer, defer, notice,
  or ctrl-r request) is newer than every committed row: the queued close-answer guard runs before
  the ctrl-r direct-close branch, and that branch refuses `error: "pending"` for any other queued
  item on the thread until it commits. `viboard_close` then closes directly with the normal close
  cleanup, even with a form open or a close request pending; otherwise the pending/form-open gates
  and close-request form apply. QUESTION threads never take the direct-close branch: a `ctrl-r`
  request is only a review trigger there, while an open form still needs an answer unless that
  request is the newest operator row. A `ctrl-r` request alone never closes the thread.
- Tool path: validate -> `pi.appendEntry` -> `applyEvent` -> `afterBoardChange` (widget refresh,
  deadlines, bump). An append throw leaves state untouched and returns `error: "append failed"`.
  Reply and form-answer paths apply even when the append throws (warning only), so a delivered answer
  is not lost.
- Limits: title 120, message 20,000, form 20,000, slug 64, plan parts 6, run id 200, question field
  200, question label 1-2,000, proposed answer 2,000, clarification 4,000; a plan body is refused
  above the review cap, never truncated.

### Operator input queue

- `sendReplyToThread`, `sendFormToThread`, and `sendIrcSteer` build the payload and call
  `enqueueInput`; nothing commits at submit. While the main agent has a turn open
  and no wait is in flight, the item is held in the runtime `queued` array: a form answer unshifts
  to the front, an oversight item joins behind earlier oversight items, everything else is FIFO.
  Held items carry the thread id, the row's `rowText`/`data`/`notice` (committed at delivery, never
  carried as a `Message`), `queuedAt`, and (for composer replies) the `text` and `deferred` flag
  that recall and ship eligibility read.
- `thread.messages` holds delivered rows only, in delivery order: one `commitQueuedRow` builds,
  appends and applies the reply event immediately before `sendUserMessage`. A batch commits every
  row in queue order before its first send, and an immediate send commits its row inside its
  serialized task; a row whose thread closed before it can commit (mid-batch, or while the
  immediate task waited its turn) is refused with an error notice instead of shipping rowless.
  A plan decision's stage, one-shot ack and `save` close, and an agreed close request's close
  (`close_request: "close"`), happen in that commit
  (reply apply -> close); until then the stage stays `review` and the card and gate truthfully keep
  saying so. The agreeing reply row reaches the director as a normal user message even though the
  thread it names is now closed.
- One serialized `flushTail` orders all queue sends and promotions. A held queue flushes in order
  through plain `sendUserMessage` at a `vibe_wait`/`wait` `tool_execution_start`, and at
  `agent_start`/`agent_end` as turn-boundary backstops, skipping items whose thread still shows an
  active form. A main `turn_end` also flushes at a yield point or arms the bounded idle retry while
  the host still reports busy, because omp withholds `agent_end` while a command prompt (the open
  board's `/viboard`) is in flight; a continuing `turn_start` cancels that turn-end-only retry.
  Automatic plain flushes (turn boundaries and idle advisor handoff) prune tracked host
  follow-ups by object identity and are withheld while an older one remains in the host follow-up
  queue or delivering list, or while `workerDeliveryPending()` reports a tracked worker job with a
  pending host result delivery. Every submitted item is a visible `queued` member from submit (pending
  band, recall and clock included); an immediate send (idle or at a running wait) still runs its
  check, row commit and send inside a serialized task, so earlier handoffs/flushes complete first
  and a withheld reply keeps no row. Input sent while a wait is already running goes at once unless
  a tracked follow-up or pending worker delivery still waits, in which case it stays queued in place
  for a later flush.
  Manual `Enter` shipping stays deliberate. A deferred (`->`) prompt always queues.
- Advisor handoff: a live main-session advisor note (`message_end` with notes, not a side turn) arms
  `advisorFollowUpArmed`. On arm and on each main `turn_end` while armed, the same held batch
  commits its rows first and sends each item through `sendUserMessage(text, { deliverAs: "followUp" })`
  only: no `prompt()`, command execution, magic-keyword notices, or `#noteUserTurn` plan/advisor
  resets. Ownership is object identity through `MainFollowUpBridge`: copies of the host
  follow-up/delivering/steering/live-steered queues plus `state.messages.length` are snapshotted
  around each send, and only an exact prefix-plus-one trailing object with unchanged sibling queues
  and no active follow-up claim or delivery is tracked. If the job sees an idle host it uses the
  guarded plain flush path; if the bridge or safe follow-up state is unavailable, items stay in
  ViBoard for the existing flush. Only claimed handles are tracked; unowned sends remain host-owned
  follow-ups.
- Wait promotion: at a `vibe_wait`/`wait` start, serialized ahead of the plain flush, each tracked
  handle is promoted in order through gated `moveFollowUpsToSteering` (only while no follow-up
  delivery or preparation claim is active). `promoted` and `absent` handles are dropped from
  tracking and the plain flush runs. An `unsafe` or throwing promotion changes nothing and leaves
  the host object for normal stop delivery, but keeps the handle tracked while it appears in either
  the host follow-up queue or its follow-up delivering list; that wait tick withholds the plain
  flush, and automatic `agent_start`/`agent_end`/idle advisor-handoff plain flushes, plus immediate
  sends during a wait, are withheld while a tracked handle remains pending or `workerDeliveryPending()`
  is true. A bounded 100 ms retry at idle/wait yield points rechecks tracking and worker delivery
  and flushes the queued plain replies once both clear, with no further turn or end event needed; a
  live non-wait run still waits for the next wait/yield or turn end. Newer ViBoard queued
  input stays in `queued` for a later flush/stop and cannot steer ahead of the older host follow-up.
  Once promotion is safe or tracking is pruned by confirmed absence from both lists, promotion runs
  before newer steering sends reach the host, so promoted objects sit ahead in order. An unavailable
  bridge at wait start, or an unavailable/throwing snapshot during the clear check, fails open:
  tracking drops and normal plain flushing resumes. The arm clears on `agent_start`/`agent_end`/
  reload/shutdown; tracked handles clear on reload/shutdown. A late advisor note may share the stop
  boundary or steer the resulting operator turn; no advisor work is preempted, cancelled, or
  suppressed.
- Deferred prompts: a composer line whose first two characters are `->` is split off and queued after
  the ordinary reply; a bare marker refuses the whole buffer. `Enter` on an empty composer ships the
  selected thread's oldest non-deferred queued prompt as a nudge/steer through plain
  `sendUserMessage`; its row lands at that send and its band entry clears. A deferred (`->`) prompt
  never ships this way. `ctrl+up` is the only recall: it takes the newest queued prompt back into
  the composer as plain text, so the next `Enter` replies through the ordinary path (immediate when
  idle or at a wait, else held for the next yield) instead of re-queueing as deferred. A recall
  removes only the queue item and writes no event: nothing was ever a row.
- Slash commands: a single-line buffer starting with `/` resolves before the queue. `VIBOARD_COMMANDS`
  runs in ViBoard's own handler: `viboard`, the session-mode `goal`, `vibe`, `loop`, `rename` and
  `btw`, plus the board-native `plan`, `todo`, `prune`, `budget`, `compact`, `shake`, `handoff` and
  `plan-review`, which shadow the host names only while the board is open. The command
  `/viboard prune [closed|messages|all]` (and the `/prune` alias) runs retention immediately and
  reports pruned thread and trimmed row/thread counts in-board; the host `/viboard prune ...`
  handler runs the same command and notifies through `ctx.ui.notify` when the board is closed.
  `/plan <brief>` opens a plan thread and selects it
  (the host's plan-mode toggle refuses in vibe mode): the title is the brief's first sentence and the
  full text is its opening message, exactly as `viboard_plan` opens one. Its plan file name is
  derived from the title — sanitized, cut to a 64-character slug at a hyphen, and number-suffixed
  (`-2`, `-3`, …) until free — so no brief is refused for its slug. `Ctrl+N` opens the board's
  two-step new-thread menu in Stream: choose Topic (the default) or Plan, then type the title. Plan
  follows `/plan` semantics through `createPlanThread` — the typed line is both title source and
  opening brief, the path is free-numbered, and the thread opens with `planStage: "drafting"` —
  and a refused title shows inline in the menu instead of notifying; `Ctrl+P` is unbound;
  `/plan-review` selects the newest undecided plan review and focuses its form; `/compact [mode]
  [focus]` and `/handoff [--local|focus]` run now when idle and queue for the turn's end otherwise;
  `/shake [elide|images|thinking]` trims the context and paints the host's summary as a `Context`
  row. A host inline command runs in place over the mounted board, whose host menu stacks above it
  and returns focus on close; any other known host name hands off, closing the board with the whole
  line (arguments included) prefilled in omp's composer and reopening on the first turn/session
  event or the first composer key after the host UI closes. The known names are the builtins,
  `pi.getCommands()` (extension, custom and skill commands), and the local session's
  `promptTemplates` and `slashCommands`, so `skill:<name>` and `plugin:cmd` keep their colon. An
  unknown name or a multi-line buffer stays prose; a refused handoff keeps the line.
- The pending band below the conversation is view-only: muted rows with their `queued for:` age, in
  queue order, never a `Message`. Pending input never reaches `read`/`list`, the widget,
  unread/deadline counts, the card summary, or replay.
- The composer placeholder names what the selected thread's queue offers: `enter sends the next
  queued prompt` while it holds a non-deferred prompt, `C+up recalls the next queued prompt` when
  only deferred ones remain.
- The queue is runtime-only: `reload` clears it, nothing persists it, and pending text is lost,
  including a queued plan decision (its form replays active and the stage is still `review`, so the
  operator decides again). A failed delivery keeps the row (already committed) and drops the item;
  there is no retry. A held reply whose thread closes before delivery is refused with an error
  notice naming the thread: its row can no longer be stored, so the text is never shipped rowless.

### Reply deadlines

- Per-thread `{anchorAt, nextAt, hardAt, reminded}` recomputed on every board mutation, user
  `message_end`, `agent_start`/`agent_end`, and before each fire. A thread qualifies only when open,
  non-Worker, not `deadlineMuted`, with no active form, not budget-exhausted, and after at least one operator reply beyond the
  opening message. A director-last thread is live only while its turn runs (host idle oracle first,
  then `at >= turnStartedAt`). Session notices (compaction, gate, error, Budget) and advisor rows
  never count as the last reply, so they neither settle a thread nor suppress its countdown.
  An explicit `ctrl-t` unmute records `deadlineUnmutedAt`, which stays on until muted again (or the
  thread closes): on a settled director reply it starts a fresh initial wait from the unmute gesture
  when the unmute came after the post, and re-anchors on every later director post at successive
  cadence, so `ctrl-t` on visibly starts the countdown even on a restarted Oversight thread.
- `initialReplyDeadlineSeconds` (30) starts the clock after the first operator reply;
  `successiveReplyDeadlineSeconds` (300) separates later reminders; `hardUpdateDeadlineSeconds` (600)
  is the ceiling. Modes are `nudge` (one aside naming every due thread) or `turn` (a
  `before_agent_start` block). `0` disables a deadline.
- One contained timer schedules the earliest nudge or hard backstop, bound to the arming context and
  retired by a generation counter; delivery restarts both clocks. `ctrl-u` appends an `update` notice
  row, sends an aside, re-anchors, and restarts both clocks. `ctrl-t` toggles a board thread's
  persisted `deadlineMuted` flag: off drops its anchor and any latched turn deadline block naming it
  and suppresses countdown/reminders; on re-arms them and records `deadlineUnmutedAt` so a settled
  director-last wait stays on until muted again. Worker mirrors ignore it. Unmuting a thread that
  still has no eligible wait (no operator reply, open form, exhausted budget, TODO, settled director
  without a re-arm) says
  `no countdown is due` rather than claiming a timer is running.
- Closing a thread forgets every obligation it owns: a pending acknowledgment, an ack or deadline
  block already materialized on the turn's tail, and its deadline anchor. A later request in the
  same turn carries none of them, so a closed thread is never named again.

### Thread spend

- No host payload carries spend: a run's `getUsageStatistics()` gives `cost` and billable tokens
  (`input + cacheWrite + output`), read through the registry and guarded; missing reads are 0.
  `threadSpend(id, ctx)` is the sole accounting surface and `cardCost` delegates to it. The TODO card
  maps to Oversight's session-wide spend by the same rule as its budget bar (`cardCost`/`threadSpend`
  include `kind === "todo"`).
- Attribution is a prompt convention: a brief opens `[ViBoard thread <id>]` (plan research may use
  `[ViBoard plan <id> <slug>]`), parsed by pairing spawn/task args with their results.
  `spawnBriefList`/`spawnNameList` cover `viboard_spawn` (`task`/`name`), `task`, and legacy
  `vibe_spawn`; `spawnRunIds` reads `details.worker.id` (`viboard_spawn`), legacy
  `details.spawned.id`, or `task` result ids. Unmarked detached `spawn` runs persist an
  Oversight-only settled event so replay can count them; `task` children are already in the host
  session total and never add again.
- Workers fold deltas as one `cost` event per settle/removal with tokens and source (`task`/`spawn`);
  in-flight tails stay memory-only. Director turns record per-assistant-call usage at `message_end`
  and split each call across ordered tool-call slots: precedence is `viboard_*` target (created,
  named or default), spawn/task brief marker (`viboard_spawn`/`task`, legacy `vibe_spawn`),
  `viboard_send` served thread (target from `worker` or legacy `session`), then plan adjacency
  (path/slug/title for generic tools); unresolved slots and no-tool calls fall back to
  `turnTouched`, split by `splitThreadSpend` (0 bills nothing). Queued reply/form delivery seeds the
  turn. At `agent_end` each touched thread gets one `cost` event (`director:<turnStartedAt>:<id>`,
  source `director`); workers never split into parents.
- `BoardState.spend` holds per-thread settled `{tokens, cost}`; `BoardState.runs` holds settled spend
  by run id with source, normalizing source-less legacy `cost` events to `legacy` on replay (a tagged
  entry for a run id wins; idempotent, no migration writes).
- Oversight's session-wide cap is `usage.cost` + settled/live `spawn` runs + legacy residual
  `max(0, legacyCost - usage.subagentCost)`; tokens are `billableTokens(usage)` + spawn + legacy only
  while the residual is positive. `director`/`task` events are excluded (the host total holds them).
  A Worker card shows its own run.
- In-flight tails and provisional turn shares are memory-only (`shortcut: in-flight tail memory-only,
  upgrade if crash-loss needs recovery`).

### Budgets

- One optional `ThreadBudget` per thread holds nullable `tokens` (integer <=1e12), `cost` (USD
  <=1e6), `seconds` (integer <=604800) caps, `elapsedMs`, and a runtime-only `anchorAt`. All unset
  (`0`, blank or null) removes the budget; `budgetState` enforces the tightest remaining ratio with
  `BUDGET_WARN_RATIO = 0.8`. No manifest knob.
- `BUDGET_GLOBAL_KEY`/`BUDGET_CHANNEL`/`BUDGET_QUERY` in `src/state.ts` carry the worker seam: main
  publishes `Record<threadId, {budget, spend, level, exhausted, remaining, at}>` under the root id,
  answers queries, and clears it on reload/shutdown.
- Wallclock counts while the session is active (board open or closed) and pauses only when the agent
  has no active work for 10m and the operator is away (terminal focus-out via guarded
  `ui.onTerminalInput`, or 10m without operator interaction); `budgetWallclockMs` is the only source
  for bar, card, timer and snapshot and clamps to the thread's `seconds` cap. At the cap the anchor
  is dropped and elapsed freezes at `seconds * 1000` (no overage accumulates); raising the cap past
  the frozen elapsed re-anchors from `now` and resumes from that value, while an edit that leaves
  no headroom keeps it frozen. Pause/resume, `turn_end`/`agent_end`, edits, close, compact,
  every 30s while open, and shutdown flush `budget-time` checkpoints (clamped, so legacy over-cap
  values normalize at the cap); closed threads freeze and anchors reset on reload only with
  headroom. `armBudgetTimer` owns the contained 1s/idle tick and nearest expiry and
  clears on shutdown/pause. `shortcut: terminal focus only, not desktop idle`.
- `evaluateBudgets` latches warn/exhausted per thread, appends one persisted `Budget` notice row on
  entering a level, resets on clear/raise, and feeds `formatBudgetPrompt` on the context tail.
  Exhaustion suppresses deadline waits, refuses spawning/steering drafting or review workers and
  side turns for a plan thread (`propose` still allowed), and asks the director to wrap up; no budget
  path closes a thread, moves `planStage`, or completes a goal.
- `viboard_budget`, `/budget` (selected thread; `off` clears, bare prints), and the Input-bottom bar
  all go through `applyBudgetCaps`: one event replaces caps, edits keep `elapsedMs`, clear+set starts
  at zero, and zero/blank clears a cap. Worker mirrors refuse; Oversight is allowed. The bar exists
  on every selected thread (Oversight labelled session-wide, mirrors muted), hides over forms and
  the compaction overlay, draws a two-row footer (bar plus a dim horizontal rule, blank spacer when
  room allows, rule dropped on two-row bodies, `∞` for unset caps), records hit rectangles tested
  before pane body hits, and paints `text`/`muted` ok, `warning` warn, `error` exhausted, `accent` focused.
  Card spend slot shows the tightest-measure meter when a budget is set. The TODO card's bar mirrors
  Oversight's session-wide caps/spend; edits from TODO (`/budget`, bar, `viboard_budget`) write the
  Oversight `budget` event with notices on Oversight, while cardCost and bar reads both map through
  the same session-wide spend.

### TODO thread and task budgets

- `ensureTodoThread` seeds the permanent `todo` thread (`t0`, title `TODO`) on load/branch switch
  when the branch lacks one; the host todo list stays authoritative. `ensureOversightThread` runs
  right after and seeds the permanent Oversight thread the same way (`buildOversightThreadEvent`,
  title `General`, next free id) when the branch lacks a thread of kind `oversight`; see
  Event-sourced board. `readTodoPhases` reads the local
  main `AgentSession.getTodoPhases()` when available and falls back to the newest canonical branch
  snapshot (`user_todo_edit` or non-error `todo` tool result, ignoring view/error); `commitTodoPhases`
  commits through the live `AgentSession.commitTodoPhases()` else appends raw
  `user_todo_edit {phases}`, then records a `todo-actor` provenance event. `board-view.ts` imports
  pure `todo.ts` helpers and mounts `todo-editor.ts`; extension -> board-view -> {todo,todo-editor}.
- Normalization/limits: phases/tasks trim and collapse whitespace, statuses pending/in_progress/
  completed/abandoned (legacy `blocked` -> pending), at most one in_progress (new start demotes the
  previous), caps 20 phases / 200 tasks / 80-char phase / 500-char task, tags `[A-Za-z0-9_-]`
  normalized to `task-<slug>` <= 32 chars with collision suffixes; `todoSubject`/`todoHeaderText`/
  `todoCounts` drive the card, read header, and context note. Diffing emits created/started/completed/
  dropped/reopened/removed/renamed/moved/reordered/phase-* rows with task/previous/phase/tag fields;
  `buildTodoLedger` rebuilds from branch entries newest-last, while `todoLedgerView` slices the newest
  500 and reverses; live commits merge transitions and `task-budget` rows. Ledger row labels:
  `Director (todo <op|kind>)`, `Operator`, `Operator (todo ...)`, `Operator (task budget)`.
- Prose markers: on each main-session assistant `message_end` (not side turns), scan prose text
  outside code fences/inline code for `{{todo:start|done|drop <tag>}}` plus relaxed `{% ... %}`,
  `[[...]]`, and bracket `[todo ...]` forms; only tags naming existing tasks survive, capped at 8
  written order, applied once per message object. Markers run at `message_end` before the same
  message's tool calls land, commit through the host seam with actor `prose`, action `marker`; no-op
  markers write nothing and unknown tags are ignored. `stripTodoMarkers` removes markers from
  Oversight-mirrored prose; `handleTodoProseMarkers` fails open (warn only).
- Advisory work-batch nags: `TODO_WORK_TOOLS` = edit/write/ast_edit/bash/eval/python/vibe_spawn/viboard_spawn/task;
  one batch flags work, a `todo` tool call or successful commit accounts for it, and the next
  `context` hook tail adds one reminder only when work is unaccounted (empty list / all done / no
  in-progress task), never blocks tools, and clears at `agent_end` or a vibe-mode flip. The tail also
  carries open task tags (`todoToolNote`) and task-budget alert lines.
- Task budgets: tag-keyed caps (`todo-task-budget`, nullable tokens/cost/seconds) plus wallclock
  (`todo-task-time`, runtime anchors); rename/reorder migrate caps/times/spend to the new tag,
  removal drops them, and editor undo restores the pre-commit budget/time/spend/anchor snapshot.
  Director assistant usage charges the in_progress task at `message_end` before that message's
  markers; bound worker runs (`[ViBoard thread tN task <tag>]` -> `runTaskTag`/global binding map)
  charge their settled delta to the tag. The task row shows `taskBudgetMeter`; budget prompts/prompts
  are editor-native (`b`); alerts ride the tail.
- Board `/todo` verbs (`runTodoVerb`): `list`/`edit`/`expand`, `ledger`, `collapse`, `help`/`?`,
  `copy` (clipboard seam), `export`/`import` (Markdown round-trip, default `TODO.md`), `append`
  (fuzzy phase or auto-create), `start`, `done`, `drop`, and immediate `rm`; mutations validate and
  commit with actor `operator-command`, errors show a notice, and every verb stays in the board (no
  host handoff). Board keys on the TODO card: `l` ledger/list toggle, `c` conversation mode, arrows/
  j/k/PageUp/PageDown/Home/End select, space/d done, s start, x drop, a add, n phase, r rename,
  delete/backspace remove (confirm), b budget, u undo, ctrl+↑/↓ and ctrl+shift+↑/↓ reorder, drag task
  to insert in editor/ledger; composer recall (`ctrl+up`) is not shadowed. Every painted hint is a
  mouse target: single-key hints click the whole item, multi-key alternatives click each key token
  (the shared description is inert), and `drag task` plus task actions in the ledger view register
  no rect. TODO-pane hint clicks set focus to Conversation before dispatching through `#handleKey`.

### Worker mirrors

- `IrcThreads` mirrors live subagent sessions in memory and never appends an entry, so a resume starts
  without them. Only the lifecycle `started` frame opens a thread; `completed`/`failed`/`aborted` are
  per-turn settle frames and leave it alone; the real end is a registry `removed` ref.
- A later turn's `started` keeps the history, rewrites `agentName`/`agentType`, and resubscribes.
  `agent_end` with `yielded: true` parks the mirror; `prune(now, idleMs, keep?)` drops only parked
  mirrors, skipping ids the registry still reports running; `ircMirrorIdleSeconds = 0` disables
  expiry.
- `payload.id` is the run id (the subagent session name); `payload.agent` is the agent label
  (`task`/`sonic`, `agentType`). A director-supplied `name` is positively paired at `started`
  (`spawnNames`) and `tool_execution_end` (`namedRuns`) and always wins: director names are never
  collision-suffixed or replaced. Unnamed/generated runs get an automatic card name from
  `src/card-name.ts`: `workerNameFromBrief` reads the brief's plan slug (`Plan <slug>`) or task tag
  (`task-<slug>`), else its first meaningful line, capped at 26 cells; only markers or a blank brief
  fall back to `workerNameFallback(agent, runId)` (`agent-<4 hex FNV-1a>`). `IrcThreads` tracks each
  mirror's origin (`CardNameOrigin`: `director > model > derived > label`); `IrcRun.auto` carries a
  derived/model name computed before `started`, later turns' starts keep derived/model names, and
  automatic collisions append `-<run-id hash>` (then `-2`, `-3`, …). A nested worker's first
  Director message derives its name and fires `onBrief` once (skipped for director/model origins).
  `workerCardModelName` (default false) opts into `labelWorkerCard`: it awaits `askWorkerLabel`
  (`widget` role through the guarded `shortcut:` `session/side-request` `completeSideRequest` seam,
  6 s timeout, 96 tokens), normalizes the reply with `workerNameFromModelReply`, and upgrades only
  over derived/label origins; nothing awaits on spawn, and a failure warns once per streak and keeps
  the derived name. Never read the registry's `displayName`, a progress snapshot's `description`, or
  a lifecycle frame's `description` for the title.
- One contained clock: 1 s while a countdown is visible, otherwise idle-window/5 (1-60 s); an
  unchanged cadence keeps its timer.
- Selecting a mirror switches the Stream pane to that run's own feed (`#streamSnapshot()`; an empty
  snapshot once the feed is gone), and `factsForThread` supplies the mirror's model, thinking-level
  word, and context fields to both strips; path, git, and session name stay the session's own. A
  successful `yield` payload is the mirror's only conversation row (a string as-is, else pretty JSON
  in a fenced `json` block), deduped against the last row.
- Mirrors are read-only: no forms, no reply events, no persisted drafts. Operator steers append an
  `Operator` row and reach the director (relayed with `viboard_send`; `ircSteerPrompt` names it),
  never the worker directly.

### Plan protocol

- `viboard_plan` opens a plan thread; `/plan` and `/viboard plan` open one the same way, the brief as
  the opening message and its first sentence as the title, but derive a free file name instead of
  refusing a duplicate slug. A `plan-drafter` worker (only `plan-*` workers are exposed as PLAN
  drafters) drafted through `viboard_spawn` writes the plan, briefed with `[ViBoard plan <id> <slug>]`.
  The worker is read-only
  toward the repo but writes the plan file (`local://<slug>-plan.md`) and nothing else; the director
  verifies it, then posts it with `viboard_propose`. Plan prompts in `src/plan.ts` (decomposition
  and the plan-thread contract) name `viboard_spawn` the same way.
- The board offers a plan card itself when a topic outgrows a topic: at `agent_end`, with the board
  open, a topic with >= 10 conversational rows, >= 4 operator rows (notices, Decision rows and the
  opening title excluded), no active form, and never offered or grown 6 non-decision messages since
  its last `plan_offer` form or `plan-offer` Decision marker gets one `post` carrying
  `PLAN_OFFER_TEXT` and a `move`/`keep` form, with no director turn. JUDGE `askPlanCandidate` (6 s,
  probability >= 0.6, undefined without a `judge` role) may veto; a judge failure leaves the
  heuristic standing. A fresh defined vote records a `Decision` row
  (`Should this conversation become a plan (60%)? Yes|No (<score>%)`) after the staleness checks; a
  stale or undefined vote records nothing, and a failed
  offer append leaves no marker so the topic is re-judged next pass. `move` appends one `promote`
  event (slug from the title,
  numeric suffix on collision) and stores the operator row as `formatPromoteReply`, so the plan
  prompt and gate take over on the next turn; `keep` is an ordinary reply. While the offer form is
  open the thread's queued replies are held and its deadlines stay off, like any other form.
- `viboard_propose` is file-first: the drafting worker writes `local://<slug>-plan.md`, the director
  verifies it with `read`, then calls `viboard_propose` with the thread; `text` is an optional
  markdown override. It refuses while any form is unanswered (`error: "form open"`), and refuses a
  plan whose markdown asks the operator a question unless `query` carries those questions
  (`error: "form required"`). A plan whose review text would exceed `MAX_MESSAGE` is refused
  (`error: "plan too large"`) and must be split into child plan threads; drafting guidance aims
  at about 15,000 characters, which is guidance, not a second gate. Non-empty
  `query` (at most 6 questions of 500 characters; answers capped at 1,000, optional feedback at
  4,000) replaces the review form with a question form whose hidden `decision=refine` makes
  submitting it a refine pass: the reply is `refine`, one `Q:`/`A:` pair per question
  (`A: (unanswered)` for a blank answer), and the feedback (`Feedback: (none)` when blank); the
  stage returns to `drafting`; no split runs. The decision form's `refine` still requires
  feedback. Each question must stand alone for someone who has not read the transcript, so its
  entry gives a short context sentence (what is being decided or what the answer changes) and then
  the question; an entry under 20 characters after trimming is refused with `error: "query too
  terse"` and nothing is written. Empty or absent `query` posts the standard review form byte for
  byte (Execute / Refine / Save and stop). Approval never closes the card;
  `save` closes it directly; an approved thread's `viboard_close` closes directly after a `ctrl-r` review request and otherwise posts a close request the operator confirms. A new review opens Conversation at the plan's first row the first time it is
  shown — whether it landed while its thread was selected, another thread was selected, or before
  the board opened; a switch back to an already-shown review baselines at the newest row, and only
  a new proposal re-anchors — later replies follow the existing tail-distance rule.
- Split: JUDGE `askPlanSplit` (8 s, confidence >= 0.6, undefined without a `judge` role) -> one side
  turn (`tools:false`, purpose `viboard-plan-split`, 20 s) -> `parsePlanParts` 2..6 -> unique slugs
  against every `planPath` -> one `split` event. The vote and the decomposition record `Decision`
  rows in the plan thread (`Should this plan be split into child plans (60%)? Yes|No (<score>%)`,
  `Plan split: N child plans — titles`) before the split event; an undefined vote or throw records
  none, and the decomposition row stays even if a later step abandons the split. Any failure falls
  back to the single review and restores `board.seq`.
- The per-stage `planGate` tail block lists every open plan thread grouped by stage and states each
  stage's duty once (drafting not proposed, review not implementable, approved implement-then-ask-to-close);
  `PLAN_FORM_SENTENCE` covers an open form. A bound run's first `edit`/`write`/`ast_edit`, or
  command-tool execution while `planGateShellTools` is on, against an unapproved plan appends one
  `notice:"gate"` row.
- Workspace isolation is the enforceable half: a worker bound to an unapproved plan gets a public
  `tool_call` refusal for `edit`/`write`/`ast_edit` whose targets leave the session `local://` root;
  an unbound `plan-drafter` worker (`ctx.agent.name`) gets that same write refusal even with no plan
  binding, so a native `task` spawn outside vibe mode still cannot touch the working tree;
  `bash`/`eval`/`python` (`PLAN_GATE_SHELL_TOOLS`, classified by `planGateToolKind`) are refused
  for a bound run while `planGateShellTools` is true, and edit gating is unchanged when it is false.
  A `write` to a direct `agent://<id>` peer-message target (optionally `?progress`) is an IRC
  message, not a filesystem write: `planGateMessageWrite` exempts it from `writesInsideLocal` and
  `writesOnlyLocal` in both gate halves, while `/model` and `/effort` control subpaths and other
  suffixes stay gated, and `edit`/`ast_edit` stay filesystem-gated.
  `planGateWrites` extracts every target (edit paths, `paths`, `move`/`rename` destinations, deletes,
  hashline/apply_patch headers, `ast_edit.paths`); a call with no explicit target is refused, and
  `pathInsideLocalRoot` takes the target un-collapsed, expands symlink components one at a time
  before applying a following `..`, keeps a missing tail lexical, and fails closed on loops,
  unreadable components, or more than 16 hops. Binding comes from the spawn/task brief paired by
  result index (`viboard_spawn` included), `viboard_send` text or target transcript (legacy
  `vibe_send` included), a worker's opening prompt or plan-file `read`, and ancestor runs;
  `exhaustedPlanRefusal` refuses both
  `viboard_spawn`/`viboard_send` calls on exhausted plan threads; main publishes
  `{plans, localRoot, runs}` on `globalThis[Symbol.for("omp-viboard.plan-gate")]` and the
  `omp-viboard:plan-gate` event bus (`-query`, `bind`, `gate-block`). Approval or close drops the
  bindings; Layer 1 and the session watcher share one `gateFlagged` row per run; `local://` writes
  are drafting, not implementation. The handler fails open on an internal error.

### Prompt injections and lifecycle

- Registered hooks: `session_start`, `session_switch`, `session_branch`, `session_tree`,
  `agent_start`, `agent_end`, `message_start`, `message_update`, `message_end`, `tool_call`,
  `tool_result`, `tool_execution_start`, `tool_execution_end`, `turn_end`, `todo_reminder`,
  `session_compact`, `session.compacting`, `auto_compaction_start`, `auto_compaction_end`,
  `mode_changed`, `context`, `before_agent_start`, `session_shutdown`.
- `tool_result` rewrites model-visible results for every session, main and subagent alike: a
  successful `edit` result gets its unified diff appended as a new text block (capped at 3,000
  characters with `[… diff cut; read the file to see the rest]`); an image `read` text block
  `Read image file [<mime>]` (or `Read SVG file [<mime>]`) becomes `Image <path> [<mime>]` with its
  suffix and dimension note kept; a `bash` run of three or more adjacent progress frames (bar, rate,
  percent+fraction, or spinner; same skeleton, non-decreasing numbers) collapses to
  `[… <N> earlier progress lines collapsed]` plus the last frame, notices and exit codes kept; and
  a `write` result whose reported bytes equal the UTF-8 length of `input.content` gains
  ` (<N> line[s])`. Empty/missing diffs, errored edits, unknown tools (including `ast_edit`), plain
  reads, `Image metadata:` blocks, bare percents, identical frames and byte-mismatched writes stay
  unchanged; `details` and `isError` are never touched. A rewrite error logs one warning and leaves
  the result alone. The pure helpers live in `src/tool-results.ts`; built-in alias proxies return
  native results untouched, so this hook is the only result rewriter.
- `message_update` deltas feed `StreamFeed`; `message_end` usage feeds the turn summary. Each
  main-session assistant message's text parts are mirrored into the open Oversight thread at its own
  `message_end`, deduped per turn and by a near-duplicate rule (both bodies >= 120 normalized
  characters and >= 0.9 token-set Jaccard similarity); `agent_end` is a backstop and adds no second
  row. A turn that appended a row to Oversight through a `viboard_*` tool (`viboard_post`, form or
  text) is
  not mirrored: the tool row is that turn's General record, and the flag resets with
  `turnUsedBoard`. A failed request (`stopReason:"error"` with a non-empty `errorMessage`) mirrors
  the host's pinned turn error as one labelled `Error` notice row into General, whatever the reply
  did with tools; silent aborts (`__omp.silent_abort__`) and retries superseded or recovered by a
  retry are excluded, and the row arms no deadline and moves no waiting word.
- A committed compaction appends one labelled `Compaction` row to every open non-Worker thread
  (`compacted · before -> after tokens`), skipped for subagent sessions, non-finite counts, and
  closed threads. These rows do not replay on resume, never speak for a side (`lastReplyMessage`
  skips them), and arm no deadline.
- Advisor notes (`customType:"advisor"`) append one `Advisor` row per note to Oversight. They never
  speak for a side (`lastReplyMessage` skips them), and a `<form>` inside a note is inert.
- Prompt-cache split: `before_agent_start` returns only byte-stable blocks — on the full path,
  `VIBOARD_RULES` (thread discipline, form grammar, General/free-prose rule, spend markers, TODO
  marker guidance — one active task, `{{todo:start <tag>}}`/`done`/`drop`, create tasks with the
  todo tool — a Workers paragraph naming `viboard_spawn` (optional `agent`), `viboard_send`,
  `viboard_kill`, `viboard_list`, host `wait` and the brief markers, table guidance; never terminal
  dimensions), `VIBE_TOOLSET_NOTE` (a short authority pointer; the `context` handler still rewrites
  the host's `Toolset:` line to the fixed 15-name `VIBE_TOOLSET_TOOLS` list — 8 board tools, `read`,
  `todo`, 4 worker tools, `wait` — with no host `vibe_*` or `vb_*`/`viboard_wait` names),
  `VIBE_DELEGATE_NOTE` (delegate to `viboard_spawn`, answer with `viboard_send`), and the
  `Context control note` whose only variable is availability
  (on, off, revoked). In compact mode (`compactPrompt: "auto" | "on" | "off"`, default `"auto"`),
  `compactPromptFor` checks `ctx.model?.contextWindow ?? ctx.getContextUsage()?.contextWindow`; a
  known finite window `<= COMPACT_CONTEXT_WINDOW` (64_000) turns it on, `on` forces it and `off`
  disables it, and an unknown/null window stays full. The decision is latched per session on the
  first vibe turn (`compactPromptLatched` for main, `subagentCompact` for workers), reset on
  session reload and `session_shutdown`, so switching models mid-session keeps the cached bytes
  identical. Compact mode replaces the four director blocks with `VIBOARD_COMPACT_RULES` plus the
  same `Context control note` (the compact rules also name `viboard_spawn`/`viboard_send` and
  forbid wait/poll), and suppresses only the periodic `VIBOARD_NUDGE`. Every volatile
  block rides ONE ephemeral `custom` message appended at the tail of `event.messages` in the
  `context` hook (type `viboard-reminder`, `display:false`; the runner marks it per-call): the plan
  protocol while drafting/reviewing, the per-stage plan gate, the budget warning/exhaustion prompt,
  the TODO open-task note and task-budget alerts, the advisory unaccounted-work batch nag, the
  full-path nudge, `VIBE_PEER_NOTE` only while a worker runs (peer id from the spawn result or
  `viboard_list`), the one-shot acknowledgment/plan ack,
  the one-shot telegraphic note set by `viboard_open`/`viboard_post`/`viboard_propose` when the
  detector and `askTelegraphicJudge` agree, subject to one per turn, the thread cooldown and the
  session cap, the one-shot `VIBOARD_AWAIT_NOTE` (JUDGE hunger score at `awaitJudgeThreshold`,
  phrase heuristic when no judge role is configured), the one-shot context warning, and turn-mode
  deadline blocks. One-shots latch for the whole turn (every tool-loop request) and clear at
  `agent_end`; closing a thread drops its
  ack and rebuilds the deadline block without it, so the rest of the turn never names a closed
  thread. The tail is skipped for subagents and for the plugin's own side turns (an
  `AsyncLocalStorage` scope around `runEphemeralTurn`), so a judge in flight never blanks the main
  turn's tail.
- Subagent prompts: a worker appends `VIBE_WORKER_NOTE` (facts over assumptions, verify real callers
  before acting, commit to the root-cause design instead of a timid patch, audit what the suite does
  not pin) when it is a vibe worker; compact mode substitutes `VIBE_WORKER_COMPACT_NOTE`. The
  decision is latched once on its first `before_agent_start` — from the plan-gate snapshot's `vibe`
  flag (main publishes it and republishes on a `mode_changed` flip) or a ViBoard thread marker in
  the brief — so the worker's cached prefix stays byte-identical for the whole run, and a non-vibe
  subagent (no vibe snapshot, no marker) gets no addition at all. A plan-marker worker is excluded
  from the latch entirely: it gets `planSubagentPrompt` alone (in compact mode too), which already
  carries the structural-design commitment and the facts/assumptions/Director-question line, and
  never flips to the worker note on a later turn; that plan prompt is itself one-shot and deduped on
  `Plan task:`.
- Session rename: every `turn_end`/`agent_end` past `sessionRenameSeconds` runs one ephemeral turn
  for a title, rejects echoes of the current or already-used titles, writes through
  `pi.setSessionName`, and reads back before restarting the clock.

### Board rendering

- Four panes: Threads/Stream on the left, Conversation/Input on the right. Default 34/66 and 67/33
  splits. Both strips share a row, so a `┼` sits at the divider. Panes are titleless; Conversation,
  Input, and Stream inset content one cell; Conversation and Stream own a scrollbar in the last
  column. Stream is the last stop in the Tab cycle (`threads → conversation → input → stream`), and
  a click on its body focuses it. Every pane reserves one blank row above its bottom edge; the Input
  pane drops it while a form or the compaction overlay fills the body, and while the budget bar
  draws, so those run to the last body row. In normal composer states the Input body's bottom-most
  row carries the selected thread's budget bar with a dim horizontal rule directly above it and a
  blank spacer above the rule when room allows (two-row bodies keep the composer above the bar with
  no rule; one-row bodies show the composer alone; `tokens`, `cost`, `time` as used/limit with `∞`
  for unset caps; Oversight labelled session-wide; mirrors muted and non-editable): render-recorded
  field rectangles are hit-tested before pane body hits; click focuses a field, Left/Right/Tab switch,
  Enter/blur commits through
  `parseBudgetField` (one event only on change), Esc cancels and refocuses the composer, and invalid
  text reverts with a notice and brief error paint. A budgeted card's spend slot shows the tightest
  measure instead of cost; no strip segment is added.
- The TODO card sits directly below OVERSIGHT (`KIND_RANK`) with the same `warning` token. Its
  subject is derived (`todoSubject`, e.g. `Fix build, Write notes`) and includes active tasks; its
  two summary rows show the first two pending tasks with `☐` glyphs, `no tasks` when no open tasks
  exist, or stay blank when only active (`in_progress`) tasks remain (`✓`/`⊘`/`▣` in the pane); its
  status row shows counts (`1/3 done · 1 active`) plus a dim clickable ` · ledger`
  link when it fits. Selecting it swaps Conversation for the checklist/ledger pane—whose key hints
  (`l ledger/list`, `c messages`, arrows, space, s, x, a, n, r, del, b, u, reorder, drag) sit
  directly above the Input strip below a muted rule with a blank spacer above it, wrap by words,
  and dispatch their key when clicked (per-token targets on multi-key hints; task hints inert in
  ledger)—and Input for labeled prompts and the three-field task-budget editor. Checklist task rows
  are indented two cells under their phase rows (status glyph column 4, content column 6;
  gutter/selection/drag stays in columns 0-1). The ledger mode paints newest-first rows
  (`12:04 ✓ Fix parser · Director (todo start)`, task-budget rows `▤ tag: 1k tok / $0.50 / 60s`,
  `Operator (task budget)`). `c` enters conversation mode; `c`/Esc returns to the checklist. Its
  budget bar mirrors Oversight's session-wide caps/spend and edits write Oversight.
- Cards are exactly four content rows plus a blank row (stride 5). Title:
  `[t#] mm:ss $spend TYPE [WORKER session flavor] subject ... stamp` (the spend slot shows the
  budget's tightest-measure meter when the thread has a budget). TYPE tokens: `TOPIC`
  (`customMessageLabel`), `PLAN` (`accent`), `WORKER` (`success`), `OVERSIGHT`/`TODO` (`warning`). Only the
  subject shortens; the drop ladder is countdown -> spend -> flavor -> session name -> type -> id,
  and the stamp always survives. The selected card gets an accent `▌` gutter on its four content
  rows and a lifted subject. An unselected card with a director or advisor row past the operator's
  last look paints its `[t#]` token in `accent`; the counts are session-runtime and survive a board
  reopen, while read, selected, and Worker cards keep it `muted`. A Worker subject caps at 32 visible
  characters.
- Status rows: oversight/Worker activity (`idle` fallback), an approved plan follows the Director's
  live activity while a run is in flight and falls back to static `approved` when idle, and a plan
  still `drafting plan` shimmers while live and paints static when the shimmer mode is off; plan
  `waiting for you` (review) and topic `waiting for you` paint `warning` whether selected or not;
  topic `waiting for agent` keeps the normal selected/muted paint. A topic says `waiting for you`
  only when the director's last prose line asks the operator something (an open form always waits).
  A reply still held in the delivery queue reads `1 response queued` / `N responses queued` and
  outranks every waiting word (including a review plan and the `idle` fallback); a Worker mirror is
  steered, never queued, and keeps its activity row.
- Stream strip: form marker (`● ask form` / `● plan review`), model with the compact effort
  glyph, advisor icon when configured, thinking-level word, preset extras, and the live `t/s`
  segment at the right edge. Director activity never appears here — it lives only on the
  Oversight/approved-PLAN card rows. Cost is never drawn. Input strip: the context reading (host gauge ladder,
  with `×N` compactions, the queued-compaction shrink mark and dotted cut share, and armed/running
  speculation tones), the shimmering compaction phase to its right while a run paints, and the
  held-input indicator (`─┤ 1 oversight  3 queued ├─`). Clicking the shrink mark cancels the
  viewed agent's queued compaction; clicking the gauge toggles the Context detail overlay. Both
  strips and the overlay follow the viewed agent — main for director threads, the worker handle
  for Worker mirrors, never borrowing the other's facts; a gone worker clears its reading.
- Top border: left `ViBoard · N open · K await · sort <mode> · subagent badge`; right path, git
  branch, session name. Git drops first, then path, then the name. `ctrl-s` flips the sort mode on a
  Threads-focused board, and the drawn `sort <mode>` segment is clickable. Bottom chrome from 7 rows:
  separator (`┴` at the divider), one bottom row (progress marker or one right-justified hint run in
  the form's dimmed question tone, `dim` only without a ramp), then a bottom border that carries the
  same left-to-right accent ramp as the top; below 7 rows the footer lives in the border, whose rule
  cells still ramp while the hint glyphs keep their tone. Every painted keybind indicator is also a
  mouse target through `src/tui/hints.ts` (`HintSpec`/`HintKey`/`layoutHints`/`hintAt`): the footer
  run (fit, board-column rects), TODO pane and prompt hints, new-thread menu steps, the form inline
  line (Submit row keeps its own hit/disabled guard) and the Context detail overlay. The same
  descriptor paints the label and records its rects, so dropped or shifted hints move with their
  text. Single-key hints target the whole painted item; multi-key alternatives register one rect per
  key token and leave the shared description inert; disabled or inapplicable hints paint with no
  rect and dispatch nothing; `drag task` stays inert. A click resolves `{specId, keyIndex}` and calls
  `#handleKey(press)` (form inline hits in the Input form branch, not `form.handleMouse`), adding no
  activity call. Surface pointer locks stay unchanged: the new-thread menu is a global pointer modal,
  while compaction (no hints; busy footer carries no rects) and Context detail lock only Input.
- Frame: glyphs resolved per render from the live theme (`boxRound`/`boxSharp`), session-accent ramp
  on `borderMuted` rule cells (the bottom border lit end to end), accent junctions with a fade
  (`glow.cells` horizontally,
  `ceil(cells/2)` vertically), `frame.focus` `live|always|off`. Scrollbars use a dark-theme neutral
  pair and fall back to host glyphs on light or unclassifiable themes. The accent mask is cached by
  the geometry it reads — both sizes, focus, `frame.focus`, accent presence, the live feed, and the
  three split ratios — and the paint walks only the cells no pane owns, so a frame repaints chrome
  without rebuilding it or re-reading pane bodies.
- Forms render as Input pane content over the host's `parseHtmlForm` AST: a title row (`Form` as a
  neutral `strong` heading, `N of M answered` in dim) over a chrome rule, then section headings
  (`▸` marker in chrome), a framed block per field (its rule cells — the top and bottom runs and the
  sides — ramp cell by cell from the chrome hue to the frame's quiet end: full shine on the cursor's
  block, a third of the way in on every other block, nudged toward the shine when a theme would sink
  it into the rule. The chrome hue is the frame's session accent rotated onto a complementary hue,
  scanned cool side first (‑120 degrees and down, since a warm frame's complement is warm too) and
  kept at least 45 degrees from the theme accent and 30 from its label hue, so the theme accent never
  returns, with its chroma held back and its lightness inside a band under the frame accent's. Content
  text comes off the same ramp and stays near-neutral: body text (questions, option labels, a single
  select's value, the `Other` label, the heading and section titles) is the frame accent's hue at high
  lightness with a tenth of its chroma (the band inverts to dark ink at low lightness on light
  themes), secondary text (`N of M answered`, placeholders, disabled
  labels, an off-cursor Submit range, key hints) sits one step darker at a sixteenth of it, and the
  question title — on the top edge or, when the counter crowds it, inside the block — carries the
  accent's own hue one band below body (lightness minus 0.12) with three tenths of its chroma
  (weighted `strong` on the cursor's), so it pairs with the chrome's complement. An inside question
  leaves one blank row above its options. The cursor row's marker glyph is the chrome hue spun 33%
  of the wheel. Without a ramp
  (no session accent) the tokens stand: `text`, `dim`, and the question ladder `muted` → faint →
  `text`. Chrome appears only on the rules,
  the block's four corners, the `n/M` counter, the header rule, the `▸` marker and the cursor's
  `❯ Submit`; a question that would crowd the counter moves inside and wraps), the Submit row
  (`❯ Submit` in the chrome hue on the cursor, secondary otherwise) and the key hints, all on the terminal
  background — no surface tint, no background escapes anywhere, foreground colors only. Empty editors
  show a secondary-tone placeholder after the caret (`Type an answer…`, `Other…`). Enter advances to the next
  field (a textarea keeps Enter as its newline); `Ctrl+Enter` submits. Arrows skip disabled options,
  Tab/Shift+Tab step fields and Submit and wrap, and a body taller than the pane paints a secondary `▾ N
  more` on its last row — never a hit row, and never over the cursor's row. The pane split never moves. The composer is `EditorModel` over the host `<editor>` node (undo, kills,
  history, autocomplete). Pointer reports arrive through the `viboard` canvas node; the board borrows
  `tui.mouse` (any-motion tracking) for its lifetime and clears it on close. A bare hover report —
  motion with no button, wheel or open drag — repaints nothing; drags, wheels and clicks still do.
  A left drag inside Threads, Stream or Conversation selects that pane's text only and paints
  inverse SGR on the selected cells; release copies through `copyText` and keeps the selection.
  `Alt+C` (plus `Super+C` / `Ctrl+Shift+C`) copies the selection or the focused pane's visible rows;
  the first `Esc` clears a selection before the second closes the board. A plain click copies
  nothing. The selection clears on thread switch, TODO/conversation mode change, context detail
  open, compaction cover, and a press outside the selected pane.
- Thread creation is a modal two-step menu in the Stream pane (`Ctrl+N`, shown only while a
  creation dep exists): the kind picker (`New thread`, `Thread kind:`, `Topic`/`Plan` rows with an
  accent `▌ ` selected marker, `↑/↓ choose · Enter next · Esc cancel`) then the title editor
  (`New thread`/`New plan`, `Thread title:`, inline error, `Enter to create · Esc back`). Only
  creatable kinds are offered (Topic default, Plan when `createPlanThread` is wired); Esc in the
  title step returns to kinds keeping the text, and a second Esc cancels and restores the prior
  focus. The menu outranks Context detail and every form/TODO/composer key; a compaction cover
  outranks it and cancels it at key time and on the run sync site. It suppresses composer/TODO/form
  carets, composer popups and form auto-focus. It is modal for pointers too: kind-row hits are
  recorded in Pane body-local coordinates so a left click selects and advances, while clicks, drags
  and wheels in Threads, Conversation, Input and Stream outside those rows change neither focus,
  thread selection, scroll, text selection, copy nor the composer draft; title-step clicks change
  nothing. `C-n new` is hinted for either creation dep; `C-p` is unbound.
- `StreamFeed` is an in-memory tail (24 blocks, 8,000 chars per block, 24,000 total) of text,
  thinking, and tool blocks. A tool call is one dim row (`▸ name detail`) with a ` · 3 lines` or
  ` · ✗ exit 1` result tail. The pane keeps earlier turns; only the live rate and turn summary
  restart per turn. With Stream focused, Up/Down/j/k, PageUp/PageDown and Home/End scroll the pane;
  any manual scroll (wheel, bar drag, or key) detaches it from the tail, new blocks leave the window
  where it is, and End or scrolling back to the tail re-arms the follow. A covering compaction
  clears the Stream body and centers the category key horizontally and vertically in the pane body;
  the feed returns when the run ends.
- Timers: one contained 66 ms shimmer tick while any activity row, a drafting plan card, a viewed
  running speculation tick, or a running compaction's phase/sweep is live; one 1 s countdown tick
  while a deadline or parked mirror counts down; one 1 s meter refresh while the board is open
  (main and live mirrors, cleared on close/shutdown); the Worker expiry clock; compaction holds;
  the contained budget tick/expiry clock (1 s while running, paused with the budget, cleared on
  shutdown).
- Compaction overlay: while a compaction covers Input (past a 150 ms reveal), the host `/context`
  map is painted on the terminal background — no panel tint, foreground colors only — with ten
  categories, largest-remainder allocation, and a grid
  that fills the Input pane's body width and height (one glyph column per two body cells with a
  space gap on wide panes, one per body cell without it on narrow ones; only a parity cell is left
  free), one gradient header row above it. It runs a 3-cell/120 ms
  scan, a comet tail behind it (off during the erase), and a 3,000 ms delete sweep whose edge fades
  behind a strong leading cell. Only used-context cells shimmer or animate: the scan, comet,
  cascade, summarize shimmer, and delete-sweep edge and leading flash never touch free-context cells.
  Free space and the auto-compact buffer own no cells: the grid ends in the padding that completes
  the rectangle, painted as the free glyph, and a cleared or not-yet-revealed cell becomes that
  padding at once, so the block never opens a hole. The category key is painted by the Stream pane
  (`#compactStreamLegend`): the Stream body is cleared first and the key (the ten categories only,
  whole entries packed into one row per line, full labels + counts, then short labels + counts,
  short names, then `+N more`) sits centered both horizontally and vertically in the cleared pane
  body, with the live feed restored when the run ends. The Input strip shows
  the current phase (`scanning`, `summarizing`, `committing`, `clearing`, or `landing`) to the right
  of the context reading, shimmered left to right, and the footer row runs a repeating
  ` · Compacting...` marquee right to left while the run is in flight. A running map cascades
  categories in one 36 ms step at a time, then clears the categories the host's summarize set names:
  each one loses its cells over its own 480 ms window, one item every 220 ms after the cascade's
  360 ms lead, the freed cells becoming padding so the used run compacts left. The host exposes no
  per-item progress, so the summarize set and the map are real and the pace is the model, and the
  header count falls with the cleared cells; every pending clear is cut at the commit, where the
  snapshot's cleared total starts the delete sweep
  from the arrangement the run reached (the committed before -> after is the landing truth).
  The gradient header then walks that arrangement down to the committed after and stays on it
  through the landing. The final map is clipped to the committed after, holds for 1,000 ms
  past the sweep, then the overlay is gone: no result text is painted, because the committed row in
  every open thread already carries the result. A run with no map paints a used-to-free bar until
  its own finish, and a failed run keeps its error card for 2,500 ms. `compactDismissAt` is the
  single deadline and `compactRunPainted` gates the board, so the overlay is gone the moment the run
  retires.
  Board runs and the host's own auto-compaction both cover; the
  auto-compaction starts with no map and paints the bar until the snapshot load lands. Keys,
  paste, and Input clicks are swallowed except `escape`. A failed host-module load degrades to
  status bands.
- Context detail overlay: `src/context-detail.ts` is the host-free model; `BoardView` paints it in
  Input below the compaction overlay and above forms/TODO/budget/composer. It opens from a gauge
  click, bare `/context` while the board is open (arguments still hand off to the host), or
  `BoardView.openContextDetail()`. Director threads load one `readContextDetail` snapshot per open
  and paint the `/context` overview: usage/room/count/speculation/pending lines, stacked meter,
  category legend, snapcompact savings and notices; categories open entry lists with selected
  previews, and entries open the full sanitized body with Up/Down/Page/Home/End/wheel scroll.
  Seam absent/undefined/throw shows meter lines plus `Full breakdown unavailable on this host.`
  Worker mirrors skip loading (meter-only facts + `Category breakdown unavailable for worker
  sessions on this host.`; a gone handle paints `Context unavailable for this worker session.`).
  Modal keys except tab/shift+tab/ctrl chords; Esc closes only the panel, restoring composer/form
  focus, and compaction start dismisses it. Per-agent meter extras live in `meterByAgent` (main and
  live mirrors), refreshed on board open, reloads, compaction/mode/message/turn/tool/agent hooks,
  thread selection, and the board-open 1 s timer; cancel calls the viewed handle's
  `cancelPendingColdCompaction` feature-detected through `src/host.ts`.

### Settings and style

|Key|Default|Key|Default|
|---|---|---|---|
|`draftSaveDelaySeconds`|0.8 (deprecated, ignored)|`awaitNudge`|true|
|`promptNudgeGap`|0|`awaitJudgeThreshold`|70|
|`sessionRenameSeconds`|300|`threadSort`|`activity`|
|`ircMirrorIdleSeconds`|300|`leftColumnPercent`|34|
|`initialReplyDeadlineSeconds`|30|`threadsPercent`|67|
|`initialReplyDeadlineMode`|`nudge`|`conversationPercent`|67|
|`successiveReplyDeadlineSeconds`|300|`successiveReplyDeadlineMode`|`turn`|
|`hardUpdateDeadlineSeconds`|600|`contextTool`|true|
|`compactPrompt`|`auto`|`closedThreadRetentionSeconds`|900|
|`closedThreadRetentionMax`|100|`threadMessageRetention`|100|
|`telegraphicNudge`|true|`planGateShellTools`|true|
|`workerCardModelName`|false|`todoCompletedRetentionSeconds`|600|

- Defaults live in three places: `package.json` `omp.settings`, `DEFAULT_KNOBS`/
  `DEFAULT_PANE_LAYOUT` in `src/settings.ts`, and the `docs/MORE.md` table.
  `test/settings.test.ts` enforces manifest parity. Three more default constants cover non-manifest
  settings: `DEFAULT_COMPOSER_SETTINGS`, `DEFAULT_STATUS_SETTINGS`, `DEFAULT_STYLE_SETTINGS`.
- Every manifest time knob is seconds. `readKnobs` still parses the deprecated
  `draftSaveDelaySeconds` and legacy `draftSaveDelayMs` so old configs load unchanged, and still
  accepts legacy `successiveReplyDeadlineMinutes` and `responseDeadlineMinutes`. Selects use
  `type: "enum"` + `values` (never `enum`).
- `style.yaml` is read when a session loads, from project `.omp/omp-viboard/style.yaml` then user
  `~/.omp/agent/omp-viboard/style.yaml`. Two-level YAML subset; `brand.capBoost` 0-1, `glow.cells`
  0-12, `frame.focus` `off|always|live`; junk falls back to `DEFAULT_STYLE_SETTINGS`.
- Settings timing: layout and most knobs apply on the next board open; nudge/await/rename/Worker/deadline
  and retention knobs apply from the next turn or board open. `compactPrompt` is latched on the
  session's first vibe turn and clears when the session reloads or shuts down, so changing it or
  the model takes effect in a new session or after a restart. `planGateShellTools` is read live: the
  blocking `tool_call` half awaits `knobsFor` for each bound call, so a change applies to that
  worker's next call without a board reopen; the synchronous gate notice watcher reads the cached
  `planGateShellKnob` refreshed by the latest `knobsFor` read. The board snapshots status settings
  at open because the host emits no settings-change event.

### Guards

Board mount and tool activation, in order: subagent (`ctx.agent.kind !== "main"`), no UI, not TUI
mode, vibe not active. The board belongs to the top-level session only. The `viboard_context` tool
rides the same activation set as the `viboard_*` tools, and is removed from the active set when
`contextTool` is off or the discipline is revoked; its own gate repeats that check inside `execute`.
Worker tools are main-only and TUI-only (`error: "subagent"` / `"no ui"`); `viboard_spawn`
additionally requires vibe mode (`error: "not vibe"`), while `viboard_send`/`viboard_kill`/
`viboard_list` serve tracked workers outside vibe and refuse when no worker exists. `syncTool`
offers the worker tools plus host `wait` only on a worker-capable host (`workerHost` seam or
`workerHostAvailable`), and in vibe mode that host masks `vibe_spawn`/`vibe_send`/`vibe_wait`/
`vibe_kill`/`vibe_list` and `task`; without the probe, worker tools stay inactive, no host tool is
masked, and host tools remain usable. A missing runtime seam returns `error: "unavailable"`. Both
the handler guard and `syncTool` follow this split.

## Key Directories

|Path|Purpose|
|---|---|
|`src/`|Extension source loaded directly by omp; 24 modules, no build step|
|`src/tui/`|Board rendering primitives over the host's reactive TUI: `text`, `theme`, `keys`, `entities`, `format` (vendored), `accent` (vendored), `markdown`, `layout`, `viewport`, `selection`, `editor`, `form`, `board-node`|
|`test/`|`bun:test` suite (30 files): one file per top-level module (including `worker-runtime`, `host-worker`, `host-contract`, `todo`, `todo-editor`, `card-name`, and `telegraphic`), plus `context` (control and snapshot), `selection`/`markdown` (tui), `skill`, `marketplace`, and `helpers/tui.ts`|
|`test/helpers/`|`fakeTheme`, `plainMarkdown`, `hostMarkdown` shared board-test fakes|
|`skills/viboard/`, `skills/context-control/`|Agent-facing skills shipped with the plugin; discovered from the package's `skills/` children|
|`assets/`|README captures: `board.png`, `form.png`, `compact.png`; also tracked but unreferenced `frame-focus.png`|
|`docs/`|Operator manual detail: `MORE.md` (settings, appearance, troubleshooting, internals, development)|
|`.omp/`|Clone-local, never shipped: `capture.ts` (README capture pipeline), SVGs, local audit artifacts; ignored via `.git/info/exclude`, not `.gitignore`|
|`.idea/`, `.swival/`|Local IDE/tool state, ignored via `.git/info/exclude`|
|root|`README.md` (operator manual), `AGENTS.md` (this file), `package.json`, `.plugin/plugin.json`, `.codex-plugin/plugin.json`, `.claude-plugin/plugin.json`, `tsconfig.json`, `bun.lock`, `.gitignore`, `LICENSE`|

## Development Commands

Bun is not on a non-login PATH here; the binary is `~/.bun/bin/bun` (1.4.5). Prefix commands with
`PATH="$HOME/.bun/bin:$PATH"` or use a login shell.

```sh
bun install                      # Bun only; no npm/node toolchain
bun run check                    # the gate: tsc --noEmit && bun test
bun run typecheck                # tsc --noEmit over src + test
bun test                         # whole suite
bun test test/state.test.ts      # one module
bun test -t "manifest defaults"  # one test name (--test-name-pattern also works)
bun run release                  # rehearse the release choreography; --release publishes
```

Run against a live omp:

```sh
omp plugin marketplace add https://github.com/littlecedar/omp-viboard.git
omp plugin install omp-viboard@viboard      # marketplace install, restart omp
omp plugin install https://github.com/littlecedar/omp-viboard.git#v0.76.0  # newest tag
omp plugin install https://github.com/littlecedar/omp-viboard.git#main    # dev tip
omp --extension ./src/extension.ts        # unlinked development run
bun install && omp plugin link "$(pwd)"   # linked development install, restart omp
git worktree add ../omp-viboard-wt <branch> && (cd ../omp-viboard-wt && bun install)
omp plugin marketplace update viboard && omp plugin upgrade omp-viboard  # advance marketplace install
omp update --plugins --check              # what is due (cached catalogs)
omp config set marketplace.autoUpdate auto   # unattended upgrades at startup
omp plugin uninstall omp-viboard
omp plugin config set omp-viboard promptNudgeGap 2   # or /settings -> Plugins -> omp-viboard
```

- `bun run release` runs `tools/release.sh`, the release half: it reads `origin/main` and no-ops
  when version, catalog and tag agree, repairs a missing tag, refuses a catalog that disagrees with
  the package version, or choreographs the next patch release — version, catalog and the AGENTS
  release anchors together — in a throwaway worktree, gates the edited tree, pushes a
  `release/vX.Y.Z` branch, opens a PR, waits for the merge queue, and tags the squashed `origin/main`
  commit. A bare run or `--dry-run` rehearses: edits, gates, prints the diff, publishes nothing.
- A direct git install stays on the ref it recorded: `omp plugin upgrade` re-installs that ref and
  cannot advance it; install the new tag instead. A marketplace install advances with
  `omp plugin marketplace update viboard` then `omp plugin upgrade omp-viboard`, followed by an omp
  restart. `omp update --plugins --check` reads cached catalogs, so refresh the marketplace first.
- Re-shoot README captures after any frame, card, strip, or form change:
  `PATH="$HOME/.bun/bin:$PATH" bun .omp/capture.ts` (120x40, 8.4x17 cells, Hack Nerd Font Mono,
  `rsvg-convert`). Shimmer and relative times read the wall clock, so every run rewrites all three
  PNGs; commit them with the README.
- There is no `build`, `lint`, `format`, `dev`, or coverage script. `bun run check` is the gate,
  locally and in CI.

Live-plugin hazard: `~/.omp/plugins/node_modules/omp-viboard` symlinks to this checkout, so any
`git checkout` or `git bisect` here changes the running plugin, and `omp plugin list` reports the
checked-out branch's version. Use a worktree for experiments. Never run `omp plugin install <url>` on
this host: it replaces the symlink with a package copy.

## Harness Engineering Principles

These are the rules that keep an async, multi-threaded agent harness honest; a change that breaks one
is a regression even when the suite is green.

- **Enforce at the capability boundary, not the handoff.** Workflow rules belong on the mutating tools
  (`edit`, `write`, `ast_edit`), never on `viboard_spawn`/`viboard_send`/`task` (or legacy
  `vibe_spawn`/`vibe_send`): blocking a spawn breaks
  async multi-thread work and turns attribution markers into permission checks. Check moves, deletes,
  missing targets, and dangling or live symlinks, and exempt the sandbox (`local://`) by resolving it,
  not by trusting the string. Every `tool_call` hook fails open (`try/catch` → `undefined`), because
  the host treats a throw or timeout as a block.
- **Treat prompt-cache stability as a first-class invariant.** `before_agent_start` additions must be
  strictly byte-stable in steady state; volatile or one-shot reminders ride one ephemeral `custom`
  message appended to a shallow copy of `event.messages` in `pi.on("context")`, scoped away from side
  turns with `AsyncLocalStorage`. Latch a subagent's static additions once on its first turn so the
  worker prefix never flickers when the director changes mode mid-run.
- **Design tool surfaces for smaller models under strict schemas.** Test against the real
  `@oh-my-pi/omptype/zod` plus `toolWireSchema` and `adaptSchemaForStrict`, not only `zodStub`:
  strict conversion turns optional fields into required `null`s. Prefer small single-purpose tools
  (0–3 fields) with shared rules consolidated once in static text over flat multiplexed schemas; keep
  every schema truthful (an optional `text` a file-first call may omit, a `context` required only for
  `pin`); pin o200k token budgets in tests; drop a disabled or revoked tool from the active set
  immediately.
- **Keep durable tool results lean and producer–consumer contracts aligned.** Tool results stay in
  history forever: no repeated boilerplate, environment metadata only when new or changed, per-item
  gate blocks deduplicated by stage. A workflow change lands on both sides — director prompt, worker
  prompt, skill, error strings, replay paths — because a green suite pins only what someone thought
  to assert.
- **Prefer public host APIs and isolate host-private seams.** Check whether `ExtensionAPI` already
  runs in subagents (`pi.on("tool_call")`, `pi.events`) before reading host internals; when an
  internal is unavoidable, isolate it in `src/host.ts` or `src/tui/board-node.ts` behind a guard,
  degrade cleanly, mark it with `shortcut:`, and verify it against the running omp bundle.
- **Commit to the root-cause fix and audit after green.** Once the research points at the clean
  structural fix, build it instead of retreating to a shim that touches fewer files; narrow scope
  only for a named blocker. Before landing, audit the seams a suite does not pin: arrays versus
  `[0]`/first-entry reads, mid-turn state transitions, cross-session shared-global isolation, and
  teardown on `session_shutdown`.

## Code Conventions & Common Patterns

- TypeScript `strict` + `isolatedModules`; `import type` for types; extensionless relative imports;
  two-space indent, double quotes, semicolons, trailing commas, ~120-column soft limit. No formatter
  enforces this; match the file.
- Errors do not cross module boundaries. Use result unions (`{ok:true;text}|{ok:false;error}`,
  `{ok:true}|{ok:false;error}`); the only `throw`s in `src/` are programmer assertions (a missing host
  node/factory). Catch host exceptions at the seam, log one `pi.logger.warn`, and degrade to the
  fallback. User-facing errors start `ViBoard:` and say what happens next.
- Render paths are synchronous and pure except per-frame caches. `render()` clears `#threadsCache`,
  `#statusCache`, and `#streamCache`; content-keyed caches (`#markdownCache` key
  `width|epoch|textStyle|text`, `#conversationCache` key including the plan-round index) survive.
  Never construct a `UiNode` in a render path: build under a detached `createRoot`/`runWithOwner(null)`
  and retire that owner with the object (the form does this).
- Timers are host-contained (`ctx.setTimeout`/`ctx.clearTimer`) and stored beside the context that
  armed them.
- Naming: `#field` private state, module helpers above the class that uses them, `SCREAMING_SNAKE`
  constants, `build*Event` builders, `has*/is*/awaits*` predicates. Readers never get internal
  references: snapshots copy blocks, formatters return new strings/arrays.
- Comments: one-line JSDoc on exported domain helpers, invariant comments, and
  `// shortcut: <limit>, <when to upgrade>` for accepted approximations.
- Settings defaults live in three places (manifest, `DEFAULT_KNOBS`, `docs/MORE.md`); style defaults
  only in `DEFAULT_STYLE_SETTINGS`. User-visible copy and geometry are contracts pinned by tests:
  update `test/*.test.ts` and the operator docs (`README.md` or `docs/MORE.md`) in the same change.
- Vendored host helpers (`src/tui/accent.ts`, `src/tui/format.ts`, `wrapBeside` and `boxRows` in
- Vendored host helpers (`src/tui/accent.ts`, `src/tui/format.ts`, `wrapBeside` and `boxRows` in
  `src/tui/form.ts`) carry provenance headers and must be re-checked on every host-pin bump. Never
  depend on host-private structure without one named place, a comment, and a test that fails when the
  host changes; verify an export in the running omp's bundled surface, not just the package source.
  The composer's autocomplete provider is captured through `ctx.ui.addAutocompleteProvider`; that
  factory is the one named place for the host-private mention and inline-replacement methods.
- Host packages are pinned exactly to the version the running omp bundles; deep unversioned subpaths
  mean all four move together. `@oh-my-pi/pi-agent-core` is host-provided only and never imported.
  Source may use `node:` builtins, but no Bun APIs.

## Important Files

|File|Role|
|---|---|
|`src/extension.ts`|Entry point (`export default viboardExtension(pi, options)`), the eight board `viboard_*` tools (`viboard_open`/`viboard_post`/`viboard_threads`/`viboard_read`/`viboard_close`/`viboard_plan`/`viboard_propose`/`viboard_budget`), the four worker tools (`viboard_spawn`/`viboard_send`/`viboard_kill`/`viboard_list`), `viboard_context` tool (`status`/`elide`/`pin`/`restore`/`compact`), `/viboard`, `/todo`, `/prune` and `/budget` commands, lifecycle hooks, queue, deadlines, retention runner and `/viboard prune`, rename, spend, budgets and budget bar, TODO thread/markers/advisory nags/task budgets/ledger, Oversight seeding (`ensureOversightThread`), Worker-mirror orchestration, worker runtime lifecycle (`workerRuntimeFor`/`resetWorkerRuntime`/`workerCapability`/`syncTool` masking and `wait`), plan protocol, prompt injections, context marks/discipline, and `considerTelegraphic`. Board pane copy passes `copyText` through the `copyClipboard` seam. Test seams: `ViboardExtensionOptions` (settings, composer, statusSettings, style, subagents, advisor, activity, agents, awaitJudge, planJudge, telegraphicJudge, workerLabel, ircSession, boardDeps, boardView, shimmer, compact, compactMap, contextView, copyClipboard, workerHost)|
|`src/telegraphic.ts`|Host-free telegraphic detector and guard: `detectTelegraphic`, `TelegraphicGuard`, `bodyHash`, `telegraphicExcerpt`, `telegraphicNote`, `VIBOARD_TELEGRAPHIC_NOTE_MARKER`|
|`src/state.ts`|Pure domain: event types/builders/validation (`todo*` events, `buildOversightThreadEvent`, task budgets, `prune`/`trim` retention planning), `applyEvent`, `rebuildBoard`, drafts, `KIND_RANK` ordering, `awaitingOperator`, form detection, queue/composer helpers, await heuristics, limits. Imports nothing|
|`src/todo.ts`|Host-free TODO model: normalization, task tags, prose markers/strip, markdown round-trip, ledger diffs/rebuild, tag-keyed task budgets, `/todo` verbs, read/context notes. Imports only `state`|
|`src/todo-editor.ts`|Host-free TODO editor machine: selection identity, editor/conversation + list/ledger modes, prompts/confirm, add/rename/delete/start/done/drop, reorder/drag, task-budget fields, undo/commit. Imports `{state, todo}`|
|`src/board-view.ts`|Fullscreen board: frame, panes, strips, layout, focus/key/mouse model, cards, TODO checklist/ledger/editor pane, conversation, composer (`EditorModel`), `BoardForm`, scrollbars, compaction overlay, render caches, pane selection frames/highlight, mouse drag, `Alt+C` copy, `copyText` seam. `BoardViewDeps` starts at `:208`; `BoardView` at `:1096`|
|`src/card-name.ts`|Pure WORKER card naming: `WORKER_NAME_MAX` (26), FNV-1a `runIdSuffix`, brief derivation (plan slug/task tag/first meaningful line), run-id fallback, model-reply normalization, label system prompt/prompt cap. Imports only `./plan`|
|`src/irc.ts`|`IrcThreads`: runtime-only mirror of subagent sessions; lifecycle, card-name origins (`director > model > derived > label`), collision claims, nested first-brief derivation/`onBrief`, labels, caps, streams, unsubscribe, prune|
|`src/plan.ts`|Plan copy: review form HTML, decision replies, plan prompt/gate/markers (prompts brief through `viboard_spawn`), `stripBriefMarkers`, split prompt/parser/result|
|`src/stream.ts`|`StreamFeed` (text/thinking/tool blocks, budgets) + `TokenRateMeter` delegation + shared tool-row helpers (`toolDetail`, `resultText`, `toolSummary`)|
|`src/compaction.ts`|Host-free compaction-overlay model: categories, map geometry/allocation, scan/delete timing, result text, `formatContextMove`|
|`src/context-detail.ts`|Host-free Context detail overlay model: overview rows/meter allocation, snapcompact/facts/room lines, entry previews/bodies, `ContextDetailModel` navigation and worker/gone modes|
|`src/context-control.ts`|Host-free context-control model: mark types/parse, `applyMarks` request rewrite, turn ledger and misuse trips, prompt/notice text, discipline state|
|`src/context-snapshot.ts`|Host-free `status` body: anchors, top entries, category totals, marks line, move details|
|`src/status.ts`|Status-strip settings and segment formatters; inline context gauge; path/git formatters reused by the top border|
|`src/brand.ts`|`ViBoard` gradient, `gradientWord`, scrollbar paints|
|`src/style.ts`|`style.yaml` two-level parser, clamps, `frame.focus`, project-then-user file resolution|
|`src/settings.ts`|`PLUGIN_NAME`, pane layout, `DEFAULT_KNOBS`, `readKnobs` (seconds -> ms, legacy keys, clamps)|
|`src/composer.ts`|Composer settings + the host-provider wrapper: magic-keyword Tab completion over the captured autocomplete provider|
|`src/worker-runtime.ts`|Host-free `WorkerRuntime`: worker records/states, agent alias resolution, spawn validation, send routing (steer/queue/follow-up), kill, list (roster + definitions), persisted hydration, job-event usage folding, `pendingDelivery`, shutdown. Imports nothing|
|`src/host.ts`|Guarded host reads and seams: `createWorkerToolSession`/`workerHostAvailable`/`createWorkerHost` worker-tool seams over `AsyncJobManager`, structured subagent runs, steering/follow-up turns, lifecycle keep-alive/release and `discoverAgents`, `readAgentNames`, agent roster, JUDGE-role probes including `askTelegraphicJudge`, guarded `completeSideRequest` loader and `askWorkerLabel` (`widget` role), `tui.mouse` borrow, `/context` compaction map and `readContextView` snapshot, `readTodoPhases`/`commitTodoPhases` live tracker seams with branch fallbacks, guarded clipboard copy (host OSC 52 plus tmux passthrough options)|
|`src/tool-results.ts`|Pure `tool_result` rewrites: append a successful edit's unified diff (3,000-character cap with cut marker), name the file on image reads (`Read image file`/`Read SVG file` -> `Image <path>`), collapse adjacent bash progress frames to a marker plus the last frame, and annotate byte-matched write results with `(<N> line[s])` |
|`src/tui/text.ts`|Cell-model helpers over the host width engine (`truncateToWidth`, `replaceCells`, `Ellipsis`)|
|`src/tui/theme.ts`|`BoardTheme`/`StyleFn` aliases, `themeHex`, `blendHex`/`parseHex`/`toHex` hex helpers, `shimmerTiers`|
|`src/tui/keys.ts`|`decodeInput` re-export + `BoardMouseEvent` mapping|
|`src/tui/hints.ts`|Keybind hint descriptors and layout: `HintKey`/`HintSpec`/`HintRect`, `hintKey`, `formatHint`, `layoutHints` (`fit`/`wrap`), `hintAt`|
|`src/tui/entities.ts`|Generated WHATWG HTML named-reference table + `decodeFormEntities`: decodes non-markup entities before the host form parser, which knows only ~100 names|
|`src/tui/format.ts`|Vendored host formatters: context level/usage, billing, thinking tokens, separators, turn line|
|`src/tui/accent.ts`|Vendored host session accent (OKLCH arc, contrast clamp), session-accent stops for the frame ramp, caches|
|`src/tui/markdown.ts`|`renderMarkdown` rows through the host renderer|
|`src/tui/layout.ts`|`RowStack` (fixed/grow row budgets) and `ColumnSplit` (divider, measure)|
|`src/tui/viewport.ts`|`Viewport`: clip, scrollbar geometry, reveal ranges, `getLines`/`contentWidth` read-only accessors|
|`src/tui/selection.ts`|Host-free pane selection model (`begin`/`extend`/`resolve`/`ranges`/`text`/`visibleText`/`inverseRow`); the one named seam over `@oh-my-pi/pi-tui/term/transcript-cells`|
|`src/tui/editor.ts`|`EditorModel`: host `<editor>` node + field widget, undo, history, chip, autocomplete (mention palette, scope walk, inline emoji)|
|`src/tui/form.ts`|`BoardForm`: host `parseHtmlForm` AST drawn as rows, cursor, per-field editors, submit|
|`src/tui/board-node.ts`|`viboard`-role canvas node: painter, one whole-board hit, pointer sink|
|`test/worker-runtime.test.ts`|Host-free `WorkerRuntime` contract: alias resolution, spawn validation, send routing/drain, job events, kill, list, hydration, spend, `pendingDelivery`, shutdown|
|`test/host-worker.test.ts`|`createWorkerHost` guarded branches: unavailable session/seams return undefined; spawn/steer/follow-up/kill/list/persisted/delivery/subscribe pure branches|
|`test/card-name.test.ts`|Deterministic WORKER card naming: plan/task markers, marker stripping, line skipping, 26-cell trim, fallbacks, reply normalization, label prompt cap|
|`test/host-contract.test.ts`|`createWorkerToolSession` and `workerHostAvailable` host-shape contract probes; `askWorkerLabel` bare-context guard|
|`test/telegraphic.test.ts`|Telegraphic detector fixtures, units, `TelegraphicGuard`, `bodyHash`/note helpers|
|`package.json`|Manifest: `omp.extensions`, 24 settings knobs, scripts, exact dev pins, `files`|
|`tsconfig.json`|Typecheck only: ES2022, `module: "Preserve"`, `moduleResolution: "bundler"`, `noEmit`, `strict`, `isolatedModules`, `types: ["bun"]`, `include: ["src","test"]`|
|`skills/viboard/SKILL.md`|Shipped director skill: one thread per topic, operator-only decisions, forms, plan protocol, worker tools and host `wait`, Worker relay, resume, close discipline|
|`skills/context-control/SKILL.md`|Shipped context skill: workflow, thrash failure modes, decision table, three stopping rules|
|`README.md`|Operator manual: install, why, board moves, keys, other install routes, uninstall; its bare-install example is a non-tag placeholder the release script leaves alone; points to `docs/MORE.md`|
|`docs/MORE.md`|Operator detail moved verbatim from the README: settings, appearance, troubleshooting, internals, development|
|`.omp/capture.ts`|Clone-local capture pipeline for the README PNGs (never tracked, never shipped)|

## Runtime/Tooling Preferences

- Bun only (measured 1.4.5): `bun install`, `bun test`, `bun run check`. Node cannot run the suite;
  source itself uses no Bun APIs.
- The Bun binary lives at `~/.bun/bin/bun` and is not on a non-login PATH; prefix commands with
  `PATH="$HOME/.bun/bin:$PATH"` or use a login shell.
- No runtime dependencies, no peer dependencies, no `engines`, no `packageManager`, and no npm
  lockfile. Dev dependencies: four exact `@oh-my-pi/*` pins plus `@types/bun ^1.3.0` and
  `typescript ^5.9.0`.
- Current pin state: all four host packages pinned `19.9.2` (newest upstream omp). Pins are exact,
  never caret ranges.
- No build/bundle/emit; `omp.extensions` points at `./src/extension.ts`. Never add a `dist/` pipeline
  without changing the manifest.
- `.github/workflows/check.yml` runs `bun run check` on every push, PR and merge-queue entry; a
  `v*` tag run also publishes the Release, and a red `check` on a same-repository `bump-host-pins/*`
  or `release/*` pull-request head runs the `reap` job (records it on `host-pins/status`, closes the
  PR). Every workflow job runs on the org self-hosted runners (`hosted in praxis.red`), and the repo
  stays in that runner group; the trust boundary is the review policy (external contributors require
  approval; CI-workflow PRs from outside the organization are rejected), since a fork PR runs its own
  workflow definition. The `Install bun` step in every workflow resolves the latest stable Bun
  release tag (strict `bun-vX.Y.Z`; canary/beta/alpha builds are rejected) and installs that exact
  tag, so CI picks up Bun's security fixes; the "measured 1.4.5" notes are local reference
  measurements, not a CI pin. No lint/format config, no coverage config, no `bunfig.toml`, no
  preload, no snapshots.
- `.gitignore` is a stock template with no project edits; it swallows `lib/`, `build/`, `dist/`,
  `out/`, `var/`, and `target/`. Do not add code under those names. `.omp/`, `.idea/`, and `.swival/`
  are excluded only by clone-local `.git/info/exclude`, so a fresh clone shows them as untracked.
- `package.json` has `"files": ["src","skills","README.md","LICENSE"]` and `"private": true`;
  `origin` is GitHub and Forgejo is a read-only archive (its push URL is `no_push`). Never publish
  to npm.
- The extension loads TypeScript source directly, so a compile error or a missing bundled export
  fails at `omp` startup, not at install time.

### Host Refresh Automation

- The four `@oh-my-pi/*` dev pins always track the newest upstream omp release. The target is npm's
  `latest` for `@oh-my-pi/pi-coding-agent`, cross-checked against GitHub `can1357/oh-my-pi`'s
  `releases/latest`; a disagreement skips the tick rather than failing it.
- `.github/workflows/host-pins.yml` is the only pin path and runs on the self-hosted runners
  (heartbeat/status/reap semantics unchanged): every 15 minutes (`7,22,37,52`, plus
  `workflow_dispatch`) it resolves the target, no-ops when the pins already match or the version is
  recorded broken, and otherwise opens one `bump-host-pins/<v>` PR (four exact pins plus `bun.lock`)
  with squash auto-merge armed. A no-op tick still commits `heartbeat.json` to `host-pins/status`,
  so the repository never idles long enough for GitHub to disable the schedule. The `host-pins.yml`
  Reap step enumerates only same-repository `bump-host-pins/*` branches and records failures only
  for PRs whose head is in this repository; fork PRs named `bump-host-pins/*` are ignored.
- The workflows authenticate with the `HOST_REFRESH` GitHub App token (`HOST_REFRESH_CLIENT_ID` /
  `HOST_REFRESH_APP_PRIVATE_KEY`, repo secrets stored in GitHub) via `gh auth setup-git`;
  `HOST_PINS_SSH_KEY` is not referenced by any workflow.
- A red `check` on a same-repository `bump-host-pins/*` or `release/*` PR runs the `check.yml` `reap`
  job, which closes the PR, deletes the branch, and records `status.json` on the `host-pins/status`
  branch; the watcher refuses that version until a newer release appears — no issues, no red PR left
  open, no masked test.
- `tools/release.sh` is the release half (see Versioning & Releases); `tools/host-status.sh` owns
  `status.json` and the heartbeat record.

## Testing & QA

- Framework: `bun:test` only (`describe`/`test`/`expect`; `vi` for fake timers). No snapshots, no
  preload, no `bunfig.toml`.
- Gate: `bun run check` = `tsc --noEmit && bun test`; tsconfig includes both `src` and `test`, so a
  test-only type error fails. The same gate runs in CI (`check`) on every push, PR and merge-queue
  entry.
- Measured on 2027-01-02 with Bun 1.4.5: **1941 pass / 0 fail / 22,712 expect() calls across 30
  files** (5.99 s test run). Publish only gate-measured numbers; static `test(` / `expect(` counts
  differ because loops register and assert repeatedly.
- Layout: 30 test files cover the 24 top-level `src` modules. `test/<module>.test.ts` mirrors
  `src/<module>.ts` for 22 of them, including `card-name`, `worker-runtime`, `host-worker`,
  `host-contract`, `tool-args`, `builtin-proxy`, `host`, `tool-results`, `telegraphic`, `todo`,
  `todo-editor`, and `context-detail`; `host-worker.test.ts` and `host-contract.test.ts` cover
  `src/host.ts` worker seams; `context.test.ts` covers `src/context-control.ts` and
  `src/context-snapshot.ts`;
  `selection.test.ts` and `markdown.test.ts` cover `src/tui/selection.ts` and `src/tui/markdown.ts`;
  `skill.test.ts` covers the shipped skill; `marketplace.test.ts` covers the marketplace catalog and
  package pins; `helpers/tui.ts` holds shared fakes. Most `src/tui/*` modules have no direct test
  and are covered indirectly through `board-view.test.ts`.
- Board tests drive the real `BoardView` headlessly: fake `BoardViewDeps` with a mutable terminal
  (40x120 default), `fakeTheme()`/`hostMarkdown`, `view.render(width)`, and `view.handleInput()`.
  Frame scrapers assume row 0 is the border and read the divider from the `┬` on row 0, falling back
  to the first vertical in row 1; tests also exercise widths from 14 to 200 and rows 7-140.
- Extension tests use hand-written fakes (`fakePi`, `fakeCtx`, `zodStub`, `sendGate`) and mount the
  real view through `ui.custom`; `setup()` injects every seam (`DEFAULT_*` settings/style, shimmer
  `"classic"`, agents `[]`), so no real settings or style file is read. Assertions belong after the
  handler returns, never inside an action: the mount catch swallows action errors, and the file-level
  `openedSetups` afterEach rethrows the first one.
- Determinism: explicit clocks (`buildOpenEvent(..., at)`, `feed.snapshot(now)`), microtask drains
  instead of sleeps, id tie-break for same-millisecond threads. `vi.useFakeTimers()` appears in 13
  describes (board view, Worker threads; extension input delivery, queued input, stream pane, Oversight
  mirror, advisor notes, compaction notice, deadlines, rename, mirror activity/expiry, per-thread budgets).
- Shared globals: tests mutate the real `AgentRegistry.global()` and `currentTheme()` and restore
  them in hooks; a leaked ref or theme is possible only via a skipped hook.
- Contracts pinned by tests (do not break): the widget line, `formatList`/`formatFormAnswer`
  strings, `formatReadThread` strings for threads under the ceiling and its bounded head/tail
  marker shape over the ceiling, `Director`/`Operator`/`Advisor`/`Decision` labels and gradient
  hexes, the card title template and drop ladder, strip segments and budget drop order, notice rows,
  form semantics
  (`Other` row, select wrap, paging, field blocks, no background, counters, placeholders, the
  overflow marker, Enter-advances and Tab wrap), deadline gates, Worker titles/steering, plan split,
  frame chrome/junctions/footer hints, prompt markers and token pins (`VIBOARD_RULES` <= 540,
  twelve board+worker tools <= 1171 strict and the 13-tool total 1643, `viboard_context` <= 530,
  static prompt <= 780, compact static <= 235, worker note <= 170, compact worker note <= 115),
  worker tool names/approvals/guards and unavailable-host fallback, masking and active sets (host
  `vibe_*` and `task` masked only on a worker-capable host in vibe mode; non-vibe live-worker set
  is send/kill/list/wait; no-worker restore), `createWorkerToolSession`/`workerHostAvailable`/
  `createWorkerHost` host seams, `WorkerRuntime` spawn/send/kill/list/hydrate/pendingDelivery/
  shutdown, queue delivery gating while a tracked worker result is pending (`workerDeliveryPending`
  in wait flush and retry), spawn/send pairing (`spawnBriefList`/`spawnNameList`/`spawnRunIds`/
  `resolveToolSlot`/`exhaustedPlanRefusal`/`tool_execution_*`), director prompt negative assertions
  (no `vibe_*`, `viboard_wait`, or `vb_*`; `VIBE_TOOLSET_TOOLS` carries the 4 worker tools and
  `wait`), `ircSteerPrompt` naming `viboard_send`, TODO card/pane/ledger strings and keys,
  `todo`/`todo-actor`/`todo-task-budget`/`todo-task-time` event validation, task tags/migration,
  and `/todo` verbs,
  `questionFormError` naming the matched
  `ASK_PHRASES` entry, `error: "form required"`, `error: "undecided"`, `error: "open children"`,
  QUESTION links (field lock, one open per field, nested children, parent Submit disabled while any
  child is open, accepted answer backfill), QUESTION opening row/draft, plan-linked Threads
  ordering and connector glyphs/indent/selection/scroll, QUESTION close protocol (`answer`
  required, `proposedAnswer` + durable `closeRequest` marker, acceptance closes with `closeAnswer`,
  keep needs clarification, never direct-closes on `ctrl-r`, answerless close refused, reload/replay),
  close-request forms without discuss/`C-d` and with a human caption, the two-step close agreement
  (`error: "pending"` / `"form open"`, durable `closeRequest` marker, operator row before the close
  event), the `ctrl-r` review-row close predicate and direct close, manifest parity, and skill
  packaging.
- Known gaps with no direct assertions: `stamp`; `session_tree`; `loadRawSettings`;
  `readComposerSettings`; direct tests of `src/tui/{board-node,editor,form,format,keys,layout,text,
  theme,viewport}.ts` (indirect only; `accent` is covered directly by `brand.test.ts`); unused helper
  exports `fakeHost`/`paintEnv`/`key`/`paste`. Extension-level flows are pinned at 40x120 even though
  board tests vary size.
- Trap: `test/state.test.ts` embeds the strings `"901 pass"` / `"8204 expects"` as fixture data for
  the similarity assertion; never refresh them with real totals.

## Versioning & Releases

- Semver: a feature or behavior change is a minor bump, a fix a patch; the major stays `0` until
  release. Ordinary commits bump `package.json` by hand; `tools/release.sh` bumps the patch for a
  release after a pin bump.
- `main` is the only long-lived branch and the default. A release is an annotated tag `vX.Y.Z` on
  `main` HEAD whose commit's `package.json` version is `X.Y.Z`; a pushed tag is never moved.
  Versions on main may advance between tags, so a tag can skip numbers.
- `.omp-plugin/marketplace.json` makes this repository an omp marketplace named `viboard`. Its one
  plugin entry installs this repository from a `url` source pinned to the newest release tag
  (`source.ref`) and repeats that version as `plugins[0].version`; omp compares the installed
  version with the catalog version, so both fields are the update signal. The catalog intentionally
  lags `package.json` between releases.
- `.plugin/plugin.json` (Copilot legacy manifest path), `.codex-plugin/plugin.json` (Codex legacy
  manifest) and `.claude-plugin/plugin.json` (Claude Code and Qwen Code standard manifest) carry the
  plugin identity (`name`, `version`, `description`) and share the repository `skills/` tree. All
  three `version` fields mirror `package.json`, and `tools/release.sh` advances them with the
  package.
- `.github/workflows/release.yml` runs on the self-hosted runners on every push to `main` and
  invokes `tools/release.sh --release`. With the pins already anchored it repairs a missing tag;
  with merged pins ahead of the anchors it advances `package.json`, all three plugin manifests, the
  catalog (`version` and `source.ref`) and the AGENTS release anchors in one commit, gates the
  edited tree in a throwaway worktree, publishes it through a `release/vX.Y.Z` PR squashed by the
  queue, and tags the squashed `origin/main` commit. The marketplace parity test must pass, or the
  gate fails before anything is pushed.

- Current state: `main` at `0.76.0`; newest tag `v0.76.0` (annotated). The marketplace catalog pins
  the last released tag (it lags `package.json` until the next release). Docs describe `main`, which
  may run ahead between releases.
- Commit subjects: imperative, sentence case, one line, no conventional-commit prefix, no trailers;
  bodies are prose wrapped at <=72 columns. Include the version bump in the same commit.

## Operator-facing Contract Notes

Facts an operator or support reader relies on; they have no better home.

- Limits: thread title 120 characters, message 20,000, form 20,000.
- A `post` or `read` whose `thread` argument is missing lands on the thread the operator wrote in
  last — notice rows (gate, review, update) do not count — and a `post` falls back to the only open
  thread. A thread the operator opened but has not written in yet (its only row is the title echo)
  is invisible to `viboard_threads`, to both defaults, and in the open-id guidance; the operator still
  sees it on the board and `formatWidgetLines` still counts it. `close` never defaults: asking to
  close is a data-sensitive request, so a missing id is refused with the open ids. An explicit id
  always wins.
- `viboard_close` posts a board-authored close-request form (`close` / `keep`) and returns that the
  close is pending the operator's answer. The thread stays open until the operator picks `close`;
  `keep` leaves it open and delivers their answer to the director like any form answer. A later
  `viboard_close` asks again after `keep`. A pending request replays active after reload/resume;
  `pending` and `form open` refusals post nothing.
- After the operator's `ctrl-r` review request (their newest durable row is the review row, with
  director and actor rows (advisor/decision) and session notices skipped; later operator replies,
  forms, or `ctrl-u` updates supersede it; queued requests do not count), `viboard_close` closes
  directly and names the operator's request as the agreement, even while another form or close
  request is pending. A
  `ctrl-r` request alone never closes the thread; if the director does not agree, nothing closes.
- A `QUESTION` opens from a parent form field (label 1-2,000) with the complete field question as
  its Director-authored opening row while the operator's typed text stays only in the draft; an
  empty-field discuss instead queues an automated Operator prompt for the Director to explain and
  recommend an answer. A
  thread with open direct `QUESTION` children refuses closing and plan split (`viboard_close`
  returns `error: "open children"` naming every open child) and refuses answerless QUESTION closes.
  Close-request forms (plain and QUESTION) have no discuss button or `C-d`, show a human caption
  before their `close_request` radio group, and a form with open linked `QUESTION`s paints Submit
  muted with no `❯` cursor: Enter, Ctrl+Enter and click do nothing until the last child closes.
- Subagents never open threads; the board is top-level TUI only, and the director relays worker
  questions.
- Only the newest active director form in a thread is rendered; answered or replaced forms never
  return. Switching threads hides the previous form and paints the newly selected thread's active
  form. A form is marked answered at submit (runtime-only flag), so the queued answer cannot be held
  by its own form.
- An unsent reply, a plan decision included, is not a message: it draws only in the conversation's
  pending band (muted, with its `queued for:` age) and never appears in `read`/`list`, the widget,
  unread or deadline counts, or the card summary. Its row lands, and a plan decision's stage moves,
  at delivery; only `compact` records at submit, before its synchronous compaction.
- Form grammar is the `ask` tool's: named radio/checkbox groups, `<select>`, text inputs and
  `<textarea>`; `checked`/`selected`/`value` preselect; no buttons, scripts, or styles; every radio
  and checkbox group gets an automatic free-text `Other` row. The first named `<form>` is extracted
  and surrounding prose stays readable; a form-only `open`/`post` may carry empty text. Forms the
  board authors for a plan (the review decision, the offer) and the close request opt out of
  `Other`: their answers are a closed set, so a typed decision could never be read.
- A `post` or `open` whose prose trips the ask check with no `html` is refused
  (`error: "form required"`): a question mark, or an `ASK_PHRASES` phrase such as "your
  decision"; the refusal names the matched phrase. Behavior is unchanged — a statement
  containing an ask phrase is still refused — only the notice names the trigger.
- Keys go to a visible form even while focus is `input`; `Esc` returns the pane to `input`.
  Board action keys are matched before editor dispatch, so `ctrl+k` (compact), `ctrl-t` (toggle
  update countdown) and `ctrl+u` (update request) run the board action, not the editor motion.
  `Ctrl+N` opens the new-thread menu (Topic default, Plan second, then title) and is modal over
  Context detail, forms, TODO and the composer; `Ctrl+P` is unbound.
- A reply sent from the composer while the thread's form is still active (after `Esc`) carries a
  note asking the director to revise the form if the input changes a question; the form stays open.
- `/goal`, `/vibe`, `/loop`, `/rename <title>`, and `/btw <question>` run in the composer in place;
  bare `/rename` and `/btw`, and every other known host command, hand off. A refused command shows
  the notice row and sends nothing.
- A notice row draws as a labelled rule (`───── ⓘ text ─────`), never as a speaker: compaction,
  `ctrl-u` update, `ctrl-r` review, and the form-open note. Long notice text wraps on word
  boundaries inside the same rule frame, with continuation rows aligned under the first row's text;
  a pane too narrow to frame wraps under the glyph instead. Runtime notices (failed send/steer/form,
  unreadable form, no active form, sort toggle) draw the same rule in the `error` token at the
  thread tail, one at a time, cleared by the next action or a thread switch, never persisted.
  `sending…`/`compacting…` are bottom-row progress markers, not messages.
- Message bodies drop tag-only lines outside fenced code, so pasted system markup never paints as
  prose.
- `ctrl-r` records a review request that doubles as consent to close if the director agrees: `viboard_close` then closes directly; otherwise it posts the close-request form for confirmation. Worker steering is
  director-routed: no reply event, no form, no review action, no persisted drafts.
- `propose` without `text` posts the existing plan file; it refuses while a form is open
  (`error: "form open"`). Non-empty `query` shows a question form instead of the three choices and
  submitting it is a refine pass; empty or absent `query` keeps the unchanged three-choice form
  (Execute, Refine, Save and stop). A plan whose markdown asks a question
  with no `query` is refused (`error: "form required"`); `save` closes the thread directly (the
  operator is the agreeing side), while an approved plan's `viboard_close` closes directly after a
  `ctrl-r` review request and otherwise asks for agreement.
- Each `query` entry must stand alone on the form: a short context sentence, then the question;
  an entry under 20 characters after trimming is refused (`error: "query too terse"`) before the
  plan file is written.
- A query form's answers are capped (1,000 characters each) and the feedback at 4,000; the answers
  are the substance, so blank feedback submits and renders as `Feedback: (none)` in the refine
  reply. The reply lists every question, with `A: (unanswered)` for a blank answer, and the stage
  returns to `drafting`. The hidden `decision=refine` is submitted but never drawn. On the
  decision form, `refine` with blank feedback is still refused.
- A plan offer is the board's own form on a grown topic: `move` promotes that same thread into a
  plan (id, history, drafts and queue intact), `keep` leaves it a topic. While the offer form is
  open the thread's replies stay queued and its deadline is suppressed, like any other form; an
  older build replays a promoted thread as a topic. A quiet `no offer` Decision veto holds the
  topic until six non-decision rows arrive, and only a fresh verdict writes a Decision marker.
- Plan-mode read-only behavior and the pre-propose gate are prompt-enforced, not host-enforced, and
  scoped to the worker drafting the plan.
- While a plan review is open the hints read `C-f plan review` and hide `C-r review & close`.
- `promptNudgeGap` counts quiet turns: 0 reminds on every turn, 2 on turns 1, 4, 7, ...
- Settings timing: layout and most knobs apply on the next board open; nudge/await/rename/Worker/deadline
  knobs apply from the next turn; `compactPrompt` latches on the first vibe turn and clears when the
  session reloads or shuts down.
- Legacy stored settings: `successiveReplyDeadlineMinutes` is read as minutes and multiplied by 60;
  the older `responseDeadlineMinutes` still sets the successive deadline; a stored
  `draftSaveDelayMs` is read as milliseconds. Seconds keys win when both are present.
- `style.yaml` is read when a session loads, so edits land on a new session or an omp restart.
  Out-of-range values clamp; unknown keys are ignored.
- The permanent thread is created as `Oversight`, displayed as `General`, and pinned above every
  other card. `reload()` and `showBoard` seed it through `ensureOversightThread` (one flagged `create`
  event, title `General`, next free id) when the branch lacks a thread of kind `oversight`, after
  `rebuildBoard`'s legacy `Oversight` promotion/retitle. Closing refuses with `error: "permanent"`;
  opening a second one is refused too.
- Free prose's one home is the final assistant message, which is mirrored to General. The `viboard_*`
  tools are for forms and mid-turn status; a turn that posts to General (form or text) is not mirrored,
  so its prose is not repeated there.
