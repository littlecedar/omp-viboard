# Repository Guidelines

Agent-facing guide to the `omp-viboard` repository. The gate `bun run check` is green (1250 pass / 0
fail / 12,280 expect() calls across 17 files, Bun 1.4.5; measured 2026-12-15).
The README is the operator manual; this file covers architecture, files, and conventions for agents
changing the code.

## Project Overview

ViBoard is a public omp extension that adds a threaded, non-blocking question board to omp's vibe mode:
the director asks questions in threads, the operator answers asynchronously, and each answer reaches
the director as a plain user message at a safe handoff point. The board is a fullscreen four-pane TUI
(Threads, Stream, Conversation, Input) with topic, plan, IRC-mirror, and permanent oversight threads,
HTML forms, reply deadlines, per-thread spend, plan review, and a compaction overlay.

- Package `omp-viboard`: `private: true` (never published to npm; installed from the public GitHub
  repository), AGPL-3.0-only, version `0.65.3`.
- Pure TypeScript source loaded directly by omp (`omp.extensions: ["./src/extension.ts"]`); there is no
  build, bundle, or emit step.
- 27 source files (15 in `src/`, 12 in `src/tui/`), about 19.1k lines; 17 `bun:test` files plus one
  helper, about 24.3k lines.
- User-visible branding is always `ViBoard`; identifiers stay lowercase (`viboard_*` tools, `/viboard`
  command, `omp-viboard` package).
- `README.md` is the operator manual (quickstart, board, tasks, keys, other install routes,
  uninstall) and points to `docs/MORE.md` for settings, appearance, troubleshooting, and internals;
  both link here for architecture and conventions. `AGENTS.md` is this agent-facing guide.

## Architecture & Data Flow

```mermaid
flowchart LR
  A["agent: viboard_* tools / /viboard"] -->|buildCreateEvent, buildOpenEvent, buildPostEvent, buildCloseEvent, buildCostEvent| S[("session entries<br/>type=custom, customType=omp-viboard")]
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
  helpers).
- `src/tui/*` never imports a top-level module: `tui/form.ts` -> `{text, editor, theme}`,
  `tui/layout.ts` -> `{text, keys}`, `tui/viewport.ts` -> `text`.
- `src/board-view.ts` is the composition root for pi-tui nodes/painters/widgets. It imports `tui/*` plus
  `{state, composer, settings, style, brand, status, stream, compaction}` and host
  `tools/html-form/{parse,data}`. Only `src/tui/*` builds pi-tui nodes, painters, or widgets.
- `src/extension.ts` is the only module that receives `ExtensionAPI` and registers the tool, the
  command, and every lifecycle hook. `src/host.ts` is the only other module that takes an
  `ExtensionContext` (as a parameter) and the single place for host-private reads (registry handles,
  `resolveJudge`, the `tui.mouse` override, `/context` modules), each guarded and marked with a
  `shortcut:` note.
- `src/tui/board-node.ts` is the one host-private mount: the `viboard` canvas role, its painter and
  pointer widget, pinned by a comment and a test.
- Host imports are deep, unversioned subpaths (`@oh-my-pi/pi-tui/text/width`,
  `@oh-my-pi/pi-coding-agent/config/settings`, ...). `@oh-my-pi/pi-agent-core` is host-provided only
  and is never imported.
- One-way direction: extension -> board-view -> {tui/*, state, composer, settings, style, brand,
  status, stream, compaction}; status -> brand -> tui/*; host -> {state, compaction};
  irc -> {state, stream}; plan -> state; compaction -> tui/format.

### Tools

Seven small tools, one per action, all `strict: true`, `approval: "read"`, `loadMode: "essential"`,
`defaultInactive: true`, registered only in vibe mode next to `viboard_context`:

|Tool|Parameters|
|---|---|
|`viboard_open`|`title`, `text`, optional `html`|
|`viboard_post`|`text`, optional `thread`, optional `html`|
|`viboard_list`|none|
|`viboard_read`|optional `thread`|
|`viboard_close`|`thread` (required; closing is destructive)|
|`viboard_plan`|`title`, `text`, optional `slug`|
|`viboard_propose`|`thread`, optional `query`, optional `text`|

The handlers share one `runTool(action, params, ctx)` body; `VIBOARD_TOOL_NAMES` is the single source
of the wire names, the active-set sync, and the tool-call feed's skip rule. Descriptions stay one
line; deeper guidance lives in `VIBOARD_RULES` and `skills/viboard/SKILL.md`. `bun test` pins the
o200k token budgets (`VIBOARD_RULES` <= 380, the seven tools <= 760 strict,
`viboard_context` <= 530 strict, `VIBE_WORKER_NOTE` <= 140, the four static prompt blocks <= 700),
so a description cannot quietly re-inflate the prompt.

### Event-sourced board

- Session entries are `{type:"custom", customType:"omp-viboard", data:<BoardEvent>}` with
  `EVENT_VERSION = 1`. Events: `create`, `open`, `post`, `reply`, `advisor`, `close`, `propose`,
  `promote`, `split`, `recall` (legacy; a recall now leaves no row and writes nothing — the replay
  branch stays for old sessions), `cost`. Drafts are a second family (`omp-viboard-draft`). Context
  control adds two more: `omp-viboard-context` (the full marks list, last entry wins) and
  `omp-viboard-context-discipline` (strikes and revocation, written only when they change).
- `applyEvent` is the only mutator, used both live and on replay. `rebuildBoard(entries)` replays
  matching entries, then promotes the newest open thread titled `Oversight` and retitles a legacy
  `Oversight` thread to `General`.
- Rebuild runs in `reload()` from `sessionManager.getBranch()`, called by `session_start`,
  `session_switch`, `session_branch`, and `session_tree` only. Tool and message events mutate the
  in-memory board in place; the board is not re-replayed on every event.
- Thread ordering groups oversight -> plan -> topic -> irc (topic is the catch-all rank), then sorts
  within a group oldest-created or newest-activity first, with an id tiebreak. The board's list
  merges board threads with live IRC mirrors through `orderedThreads([...board, ...mirrors], sort)`.
- Drafts are a second entry family (`omp-viboard-draft`): per-thread composer text is saved when
  the composer closes, the thread switches, or a turn boundary arrives, and is replayed with the
  board; a send or recall clears it. The old `draftSaveDelaySeconds` key is accepted but ignored.
- Form answers are view state (`#formAnswers`), keyed by thread and field name: `#releaseForm`
  stashes the outgoing form's `answers()` and a rebuild passes them back, so a thread switch keeps
  them; a replacement form keeps only names it still asks with the same kind, matched by option
  value. A successful submit clears the thread's entry, and the answered message is not re-stashed.
- Invariants: ids match `t\d+`; create/open raise `seq`; duplicate ids are refused; at most one
  oversight thread; oversight never closes (`error: "permanent"`); a plan closes only at `approved`
  (a replayed close on an undecided plan is ignored; the tool returns `error: "undecided"`); split
  requires a plan parent, unique child ids, and 2..6 parts; a review-form reply moves the stage
  (`refine` -> drafting, otherwise approved); `promote` requires an open topic with no plan path and
  a valid, unused plan URL, then keeps id and messages while setting kind/plan path/drafting. An
  older build skips the unknown kind and replays a promoted thread as a topic.
- Tool path: validate -> `pi.appendEntry` -> `applyEvent` -> `afterBoardChange` (widget refresh,
  deadlines, bump). An append throw leaves state untouched and returns `error: "append failed"`.
  Reply and form-answer paths apply even when the append throws (warning only), so a delivered answer
  is not lost.
- Limits: title 120, message 20,000, form 20,000, slug 64, plan parts 6, run id 200; a plan body
  is refused above the review cap, never truncated.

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
  row in queue order before its first send. A plan decision's stage, one-shot ack and `save` close
  happen in that commit (reply apply -> ack -> close); until then the stage stays `review` and the
  card and gate truthfully keep saying so.
- A held queue flushes in order through plain `sendUserMessage` at a `vibe_wait`/`wait`
  `tool_execution_start`, and at `agent_start`/`agent_end` as turn-boundary backstops, skipping items
  whose thread still shows an active form. Input sent while a wait is already running goes at once; a
  deferred (`->`) prompt always queues.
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
  `btw`, plus the board-native `plan`, `compact`, `shake`, `handoff` and `plan-review`, which shadow
  the host names only while the board is open. `/plan <brief>` opens a plan thread and selects it
  (the host's plan-mode toggle refuses in vibe mode): the title is the brief's first sentence and the
  full text is its opening message, exactly as `viboard_plan` opens one. Its plan file name is
  derived from the title — sanitized, cut to a 64-character slug at a hyphen, and number-suffixed
  (`-2`, `-3`, …) until free — so no brief is refused for its slug. The board's plan prompt
  (`Ctrl+P`) opens one the same way, the typed line as both subject and brief, and shows a refused
  title inline in the prompt instead of notifying;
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
  queued prompt` while it holds a non-deferred prompt, `ctrl+up recalls the next queued prompt` when
  only deferred ones remain.
- The queue is runtime-only: `reload` clears it, nothing persists it, and pending text is lost,
  including a queued plan decision (its form replays active and the stage is still `review`, so the
  operator decides again). A failed delivery keeps the row (already committed) and drops the item;
  there is no retry. A held reply whose thread closes before delivery is refused with an error
  notice naming the thread: its row can no longer be stored, so the text is never shipped rowless.

### Reply deadlines

- Per-thread `{anchorAt, nextAt, hardAt, reminded}` recomputed on every board mutation, user
  `message_end`, `agent_start`/`agent_end`, and before each fire. A thread qualifies only when open,
  non-IRC, with no active form, and after at least one operator reply beyond the opening message. A
  director-last thread is live only while its turn runs (host idle oracle first, then
  `at >= turnStartedAt`).
- `initialReplyDeadlineSeconds` (30) starts the clock after the first operator reply;
  `successiveReplyDeadlineSeconds` (300) separates later reminders; `hardUpdateDeadlineSeconds` (600)
  is the ceiling. Modes are `nudge` (one aside naming every due thread) or `turn` (a
  `before_agent_start` block). `0` disables a deadline.
- One contained timer schedules the earliest nudge or hard backstop, bound to the arming context and
  retired by a generation counter; delivery restarts both clocks. `ctrl-u` appends an `update` notice
  row, sends an aside, re-anchors, and restarts both clocks.
- Closing a thread forgets every obligation it owns: a pending acknowledgment, an ack or deadline
  block already materialized on the turn's tail, and its deadline anchor. A later request in the
  same turn carries none of them, so a closed thread is never named again.

### Thread spend

- No host payload carries it: a subagent lifecycle payload has no usage, and `vibe_spawn` leaves no
  `task` result. Spend is read from the run's own session through the registry
  (`getUsageStatistics().cost`), every read guarded.
- Attribution is a prompt convention: a brief opens `[ViBoard thread <id>]` (plan research may use
  `[ViBoard plan <id> <slug>]`), parsed by pairing `tool_execution_start.args` with
  `tool_execution_end.result` (`details.spawned.id` for `vibe_spawn`, `details.results[0].id` for
  `task`). Unmarked briefs move only the Oversight total.
- Settled spend folds as one `{kind:"cost"}` event per run, holding the delta over what already
  folded. In-flight spend is never persisted; `cardCost` is settled sums plus each attributed run's
  unsettled tail. Oversight sums the session's own spend (`cost - subagentCost`) plus every run seen;
  an IRC card shows its own run.

### IRC mirrors

- `IrcThreads` mirrors live subagent sessions in memory and never appends an entry, so a resume starts
  without them. Only the lifecycle `started` frame opens a thread; `completed`/`failed`/`aborted` are
  per-turn settle frames and leave it alone; the real end is a registry `removed` ref.
- A later turn's `started` keeps the history, rewrites `agentName`/`agentType`, and resubscribes.
  `agent_end` with `yielded: true` parks the mirror; `prune(now, idleMs, keep?)` drops only parked
  mirrors, skipping ids the registry still reports running; `ircMirrorIdleSeconds = 0` disables
  expiry.
- `payload.id` is the run id (the subagent session name, `agentName`); `payload.agent` is the agent
  definition label (`task`/`sonic`, `agentType`). Never read the registry's `displayName` for the
  title.
- One contained clock: 1 s while a countdown is visible, otherwise idle-window/5 (1-60 s); an
  unchanged cadence keeps its timer.
- Selecting a mirror switches the Stream pane to that run's own feed (`#streamSnapshot()`; an empty
  snapshot once the feed is gone), and `factsForThread` supplies the mirror's model, thinking-level
  word, and context fields to both strips; path, git, and session name stay the session's own. A
  successful `yield` payload is the mirror's only conversation row (a string as-is, else pretty JSON
  in a fenced `json` block), deduped against the last row.
- Mirrors are read-only: no forms, no reply events, no persisted drafts. Operator steers append an
  `Operator` row and reach the director (relayed with `vibe_send`), never the worker directly.

### Plan protocol

- `viboard_plan` opens a plan thread; `/plan` and `/viboard plan` open one the same way, the brief as
  the opening message and its first sentence as the title, but derive a free file name instead of
  refusing a duplicate slug. A `good` vibe worker drafts the plan, briefed with
  `[ViBoard plan <id> <slug>]`. The worker is read-only toward the repo but writes the plan file
  (`local://<slug>-plan.md`) and nothing else; the director verifies it, then posts it with
  `viboard_propose`.
- The board offers a plan card itself when a topic outgrows a topic: at `agent_end`, with the board
  open, a topic with >= 10 conversational rows, >= 4 operator rows (notices and the opening title
  excluded), no active form, and never offered or grown 6 messages since its last `plan_offer` form
  gets one `post` carrying `PLAN_OFFER_TEXT` and a `move`/`keep` form, with no director turn. JUDGE
  `askPlanCandidate` (6 s, probability >= 0.6, undefined without a `judge` role) may veto; a judge
  failure leaves the heuristic standing. `move` appends one `promote` event (slug from the title,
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
  `save` closes it. A review landing while its plan thread is selected opens Conversation at the
  plan's first row; a fresh open, resume or switch baselines at the newest row, and only a new
  proposal re-anchors — later replies follow the existing tail-distance rule.
- Split: JUDGE `askPlanSplit` (8 s, confidence >= 0.6, undefined without a `judge` role) -> one side
  turn (`tools:false`, purpose `viboard-plan-split`, 20 s) -> `parsePlanParts` 2..6 -> unique slugs
  against every `planPath` -> one `split` event. Any failure falls back to the single review and
  restores `board.seq`.
- The per-stage `planGate` tail block lists every open plan thread grouped by stage and states each
  stage's duty once (drafting not proposed, review not implementable, approved implement-then-close);
  `PLAN_FORM_SENTENCE` covers an open form. A bound run's first `edit`/`write`/`ast_edit` against
  an unapproved plan appends one `notice:"gate"` row.
- Workspace isolation is the enforceable half: a worker bound to an unapproved plan gets a public
  `tool_call` refusal for `edit`/`write`/`ast_edit` whose targets leave the session `local://` root.
  `planGateWrites` extracts every target (edit paths, `paths`, `move`/`rename` destinations, deletes,
  hashline/apply_patch headers, `ast_edit.paths`); a call with no explicit target is refused, and
  `pathInsideLocalRoot` rejects `..` and symlink escapes via the nearest existing ancestor's real
  path. Binding comes from the spawn/task brief paired by result index, `vibe_send` text or target
  transcript, a worker's opening prompt or plan-file `read`, and ancestor runs; main publishes
  `{plans, localRoot, runs}` on `globalThis[Symbol.for("omp-viboard.plan-gate")]` and the
  `omp-viboard:plan-gate` event bus (`-query`, `bind`, `gate-block`). Approval or close drops the
  bindings; Layer 1 and the session watcher share one `gateFlagged` row per run; `local://` writes
  are drafting, not implementation. The handler fails open on an internal error.

### Prompt injections and lifecycle

- Registered hooks: `session_start`, `session_switch`, `session_branch`, `session_tree`,
  `agent_start`, `agent_end`, `message_start`, `message_update`, `message_end`, `tool_call`,
  `tool_execution_start`, `tool_execution_end`, `turn_end`, `session_compact`, `session.compacting`,
  `auto_compaction_start`, `auto_compaction_end`, `mode_changed`, `context`, `before_agent_start`,
  `session_shutdown`.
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
- A committed compaction appends one labelled `Compaction` row to every open non-IRC thread
  (`compacted · before -> after tokens`), skipped for subagent sessions, non-finite counts, and
  closed threads. These rows do not replay on resume, never speak for a side (`lastReplyMessage`
  skips them), and arm no deadline.
- Advisor notes (`customType:"advisor"`) append one `Advisor` row per note to Oversight. They never
  speak for a side (`lastReplyMessage` skips them), and a `<form>` inside a note is inert.
- Prompt-cache split: `before_agent_start` returns only byte-stable blocks — `VIBOARD_RULES`
  (thread discipline, form grammar, General/free-prose rule, spend markers, table guidance; never
  terminal dimensions), `VIBE_TOOLSET_NOTE` (the `context` handler rewrites the host's toolset
  sentence to the same constant), `VIBE_DELEGATE_NOTE`, and the `Context control note` whose only
  variable is availability (on, off, revoked). Every volatile block rides ONE ephemeral `custom`
  message appended at the tail of `event.messages` in the `context` hook (type `viboard-reminder`,
  `display:false`; the runner marks it per-call): the plan protocol while drafting/reviewing, the
  per-stage plan gate, the nudge, the peer note only while a worker runs, the one-shot
  acknowledgment/plan ack, the one-shot `VIBOARD_AWAIT_NOTE` (JUDGE hunger score at
  `awaitJudgeThreshold`, phrase heuristic when no judge role is configured), the one-shot context
  warning, and turn-mode deadline blocks. One-shots latch for the whole turn (every tool-loop
  request) and clear at `agent_end`; closing a thread drops its ack and rebuilds the deadline block
  without it, so the rest of the turn never names a closed thread. The tail is skipped for subagents
  and for the plugin's own side turns (an `AsyncLocalStorage` scope around `runEphemeralTurn`), so a
  judge in flight never blanks the main turn's tail.
- Subagent prompts: a worker appends `VIBE_WORKER_NOTE` (verify real callers before acting, commit
  to the clean root-cause design instead of a timid patch, audit what the suite does not pin) when it
  is a vibe worker. The decision is latched once on its first `before_agent_start` — from the plan-gate
  snapshot's `vibe` flag (main publishes it and republishes on a `mode_changed` flip) or a ViBoard
  thread marker in the brief — so the worker's cached prefix stays byte-identical for the whole run,
  and a non-vibe subagent (no vibe snapshot, no marker) gets no addition at all. `VIBE_WORKER_NOTE`
  scopes its edit instructions to implementation briefs ("when your brief includes implementation"),
  so a read-only research worker is not told to edit. A plan-marker worker is excluded from the latch
  entirely: it gets `planSubagentPrompt` alone, which already carries the structural-design
  commitment, and never flips to the worker note on a later turn; that plan prompt is itself one-shot
  and deduped on `Plan task:`.
- Session rename: every `turn_end`/`agent_end` past `sessionRenameSeconds` runs one ephemeral turn
  for a title, rejects echoes of the current or already-used titles, writes through
  `pi.setSessionName`, and reads back before restarting the clock.

### Board rendering

- Four panes: Threads/Stream on the left, Conversation/Input on the right. Default 40/60 and 70/30
  splits. Both strips share a row, so a `┼` sits at the divider. Panes are titleless; Conversation,
  Input, and Stream inset content one cell; Conversation and Stream own a scrollbar in the last
  column. Stream is the last stop in the Tab cycle (`threads → conversation → input → stream`), and
  a click on its body focuses it. Every pane reserves one blank row above its bottom edge; the Input
  pane drops it while a form or the compaction overlay fills the body, so those run to the last body
  row.
- Cards are exactly four content rows plus a blank row (stride 5). Title:
  `[t#] mm:ss $spend TYPE [IRC session flavor] subject ... stamp`. TYPE tokens: `TOPIC`
  (`customMessageLabel`), `PLAN` (`accent`), `IRC` (`success`), `OVERSIGHT` (`warning`). Only the
  subject shortens; the drop ladder is countdown -> spend -> flavor -> session name -> type -> id,
  and the stamp always survives. The selected card gets an accent `▌` gutter on its four content
  rows and a lifted subject. An unselected card with a director or advisor row past the operator's
  last look paints its `[t#]` token in `accent`; the counts are session-runtime and survive a board
  reopen, while read, selected, and IRC cards keep it `muted`. An IRC subject caps at 32 visible
  characters.
- Status rows: oversight/IRC activity (`idle` fallback) and a plan still `drafting plan` shimmer
  while live and paint static when the shimmer mode is off; plan `waiting for you` (review) and
  topic `waiting for you` paint `warning` whether selected or not; plan `approved` and topic
  `waiting for agent` keep the normal selected/muted paint. A topic says `waiting for you` only
  when the director's last prose line asks the operator something (an open form always waits).
  A reply still held in the delivery queue reads `1 response queued` / `N responses queued` and
  outranks every waiting word (including a review plan and the `idle` fallback); an IRC mirror is
  steered, never queued, and keeps its activity row.
- Stream strip: form marker (`● ask form` / `● plan review`), model with the compact effort glyph,
  advisor icon when configured, thinking-level word, preset extras, and the live `t/s` segment at
  the right edge. Cost is never drawn. Input strip: the context reading (host gauge ladder), the
  shimmering compaction phase to its right while a run paints, and the held-input indicator
  (`─┤ 1 oversight  3 queued ├─`).
- Top border: left `ViBoard · N open · K await · sort <mode> · subagent badge`; right path, git
  branch, session name. Git drops first, then path, then the name. `ctrl-s` flips the sort mode on a
  Threads-focused board, and the drawn `sort <mode>` segment is clickable. Bottom chrome from 7 rows:
  separator (`┴` at the divider), one bottom row (progress marker or one right-justified hint run in
  the form's dimmed question tone, `dim` only without a ramp), then a bottom border that carries the
  same left-to-right accent ramp as the top; below 7 rows the footer lives in the border, whose rule
  cells still ramp while the hint glyphs keep their tone.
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
- `StreamFeed` is an in-memory tail (24 blocks, 8,000 chars per block, 24,000 total) of text,
  thinking, and tool blocks. A tool call is one dim row (`▸ name detail`) with a ` · 3 lines` or
  ` · ✗ exit 1` result tail. The pane keeps earlier turns; only the live rate and turn summary
  restart per turn. With Stream focused, Up/Down/j/k, PageUp/PageDown and Home/End scroll the pane;
  any manual scroll (wheel, bar drag, or key) detaches it from the tail, new blocks leave the window
  where it is, and End or scrolling back to the tail re-arms the follow. A covering compaction
  clears the Stream body and centers the category key horizontally and vertically in the pane body;
  the feed returns when the run ends.
- Timers: one contained 66 ms shimmer tick while any activity row, a drafting plan card, or a
  running compaction's phase/sweep is live; one 1 s countdown tick while a deadline or parked
  mirror counts down; the IRC expiry clock; compaction holds.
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

### Settings and style

|Key|Default|Key|Default|
|---|---|---|---|
|`draftSaveDelaySeconds`|0.8 (deprecated, ignored)|`awaitNudge`|true|
|`promptNudgeGap`|0|`awaitJudgeThreshold`|70|
|`sessionRenameSeconds`|300|`threadSort`|`activity`|
|`ircMirrorIdleSeconds`|300|`leftColumnPercent`|40|
|`initialReplyDeadlineSeconds`|30|`threadsPercent`|70|
|`initialReplyDeadlineMode`|`nudge`|`conversationPercent`|70|
|`successiveReplyDeadlineSeconds`|300|`successiveReplyDeadlineMode`|`turn`|
|`hardUpdateDeadlineSeconds`|600|`contextTool`|true|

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
- Settings timing: layout and most knobs apply on the next board open; nudge/await/rename/IRC/deadline
  knobs apply from the next turn. The board snapshots status settings at open because the host emits
  no settings-change event.

### Guards

Board mount and tool activation, in order: subagent (`ctx.agent.kind !== "main"`), no UI, not TUI
mode, vibe not active. The board belongs to the top-level session only. The `viboard_context` tool
rides the same activation set as the `viboard_*` tools, and is removed from the active set when
`contextTool` is off or the discipline is revoked; its own gate repeats that check inside `execute`.

## Key Directories

|Path|Purpose|
|---|---|
|`src/`|Extension source loaded directly by omp; 15 modules, no build step|
|`src/tui/`|Board rendering primitives over the host's reactive TUI: `text`, `theme`, `keys`, `entities`, `format` (vendored), `accent` (vendored), `markdown`, `layout`, `viewport`, `editor`, `form`, `board-node`|
|`test/`|`bun:test` suite: one file per top-level module, plus `markdown` (tui), `skill`, and `helpers/tui.ts`|
|`test/helpers/`|`fakeTheme`, `plainMarkdown`, `hostMarkdown` shared board-test fakes|
|`skills/viboard/`, `skills/context-control/`|Agent-facing skills shipped with the plugin; discovered from the package's `skills/` children|
|`assets/`|README captures: `board.png`, `form.png`, `compact.png`; also tracked but unreferenced `frame-focus.png`|
|`docs/`|Operator manual detail: `MORE.md` (settings, appearance, troubleshooting, internals, development)|
|`.omp/`|Clone-local, never shipped: `capture.ts` (README capture pipeline), SVGs, local audit artifacts; ignored via `.git/info/exclude`, not `.gitignore`|
|`.idea/`, `.swival/`|Local IDE/tool state, ignored via `.git/info/exclude`|
|root|`README.md` (operator manual), `AGENTS.md` (this file), `package.json`, `tsconfig.json`, `bun.lock`, `.gitignore`, `LICENSE`|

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
omp plugin install https://github.com/littlecedar/omp-viboard.git#v0.65.3  # newest tag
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
  (`edit`, `write`, `ast_edit`), never on `vibe_spawn`/`vibe_send`/`task`: blocking a spawn breaks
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
|`src/extension.ts`|Entry point (`export default viboardExtension(pi, options)`), the seven `viboard_*` tools (`viboard_open`/`viboard_post`/`viboard_list`/`viboard_read`/`viboard_close`/`viboard_plan`/`viboard_propose`), `viboard_context` tool (`status`/`elide`/`pin`/`restore`/`compact`), `/viboard` command, lifecycle hooks, queue, deadlines, rename, spend, IRC orchestration, plan protocol, prompt injections, context marks/discipline. Test seams: `ViboardExtensionOptions` (settings, composer, statusSettings, style, subagents, advisor, activity, agents, awaitJudge, planJudge, ircSession, boardDeps, boardView, shimmer, compact, compactMap, contextView)|
|`src/state.ts`|Pure domain: event types/builders/validation, `applyEvent`, `rebuildBoard`, drafts, thread ordering, form detection, queue/composer helpers, await heuristics, limits. Imports nothing|
|`src/board-view.ts`|Fullscreen board: frame, panes, strips, layout, focus/key/mouse model, cards, conversation, composer (`EditorModel`), `BoardForm`, scrollbars, compaction overlay, render caches. `BoardViewDeps` starts at `:130`; `BoardView` at `:898`|
|`src/irc.ts`|`IrcThreads`: runtime-only mirror of subagent sessions; lifecycle, labels, caps, streams, unsubscribe, prune|
|`src/plan.ts`|Plan copy: review form HTML, decision replies, plan prompt/gate/markers, split prompt/parser/result|
|`src/stream.ts`|`StreamFeed` (text/thinking/tool blocks, budgets) + `TokenRateMeter` delegation + shared tool-row helpers (`toolDetail`, `resultText`, `toolSummary`)|
|`src/compaction.ts`|Host-free compaction-overlay model: categories, map geometry/allocation, scan/delete timing, result text, `formatContextMove`|
|`src/context-control.ts`|Host-free context-control model: mark types/parse, `applyMarks` request rewrite, turn ledger and misuse trips, prompt/notice text, discipline state|
|`src/context-snapshot.ts`|Host-free `status` body: anchors, top entries, category totals, marks line, move details|
|`src/status.ts`|Status-strip settings and segment formatters; inline context gauge; path/git formatters reused by the top border|
|`src/brand.ts`|`ViBoard` gradient, `gradientWord`, scrollbar paints|
|`src/style.ts`|`style.yaml` two-level parser, clamps, `frame.focus`, project-then-user file resolution|
|`src/settings.ts`|`PLUGIN_NAME`, pane layout, `DEFAULT_KNOBS`, `readKnobs` (seconds -> ms, legacy keys, clamps)|
|`src/composer.ts`|Composer settings + the host-provider wrapper: magic-keyword Tab completion over the captured autocomplete provider|
|`src/host.ts`|Guarded host reads: agent roster, JUDGE-role probes, `tui.mouse` borrow, `/context` compaction map and `readContextView` snapshot|
|`src/tui/text.ts`|Cell-model helpers over the host width engine (`truncateToWidth`, `replaceCells`, `Ellipsis`)|
|`src/tui/theme.ts`|`BoardTheme`/`StyleFn` aliases, `themeHex`, `blendHex`/`parseHex`/`toHex` hex helpers, `shimmerTiers`|
|`src/tui/keys.ts`|`decodeInput` re-export + `BoardMouseEvent` mapping|
|`src/tui/entities.ts`|Generated WHATWG HTML named-reference table + `decodeFormEntities`: decodes non-markup entities before the host form parser, which knows only ~100 names|
|`src/tui/format.ts`|Vendored host formatters: context level/usage, billing, thinking tokens, separators, turn line|
|`src/tui/accent.ts`|Vendored host session accent (OKLCH arc, contrast clamp), session-accent stops for the frame ramp, caches|
|`src/tui/markdown.ts`|`renderMarkdown` rows through the host renderer|
|`src/tui/layout.ts`|`RowStack` (fixed/grow row budgets) and `ColumnSplit` (divider, measure)|
|`src/tui/viewport.ts`|`Viewport`: clip, scrollbar geometry, reveal ranges|
|`src/tui/editor.ts`|`EditorModel`: host `<editor>` node + field widget, undo, history, chip, autocomplete (mention palette, scope walk, inline emoji)|
|`src/tui/form.ts`|`BoardForm`: host `parseHtmlForm` AST drawn as rows, cursor, per-field editors, submit|
|`src/tui/board-node.ts`|`viboard`-role canvas node: painter, one whole-board hit, pointer sink|
|`package.json`|Manifest: `omp.extensions`, 16 settings knobs, scripts, exact dev pins, `files`|
|`tsconfig.json`|Typecheck only: ES2022, `module: "Preserve"`, `moduleResolution: "bundler"`, `noEmit`, `strict`, `isolatedModules`, `types: ["bun"]`, `include: ["src","test"]`|
|`skills/viboard/SKILL.md`|Shipped director skill: one thread per topic, operator-only decisions, forms, plan protocol, IRC relay, resume, close discipline|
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
- Current pin state: all four host packages pinned `19.8.2` (newest upstream omp). Pins are exact,
  never caret ranges.
- No build/bundle/emit; `omp.extensions` points at `./src/extension.ts`. Never add a `dist/` pipeline
  without changing the manifest.
- `.github/workflows/check.yml` runs `bun run check` on every push, PR and merge-queue entry; a
  `v*` tag run also publishes the Release, and a red `check` on a `bump-host-pins/*` or `release/*`
  PR runs the `reap` job that records it on `host-pins/status` and closes the PR. No lint/format
  config, no coverage config, no `bunfig.toml`, no preload, no snapshots.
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
- `.github/workflows/host-pins.yml` is the only pin path: every 15 minutes (`7,22,37,52`, plus
  `workflow_dispatch`) it resolves the target, no-ops when the pins already match or the version is
  recorded broken, and otherwise opens one `bump-host-pins/<v>` PR (four exact pins plus `bun.lock`)
  with squash auto-merge armed. A no-op tick still commits `heartbeat.json` to `host-pins/status`,
  so the repository never idles long enough for GitHub to disable the schedule.
- The watcher pushes with a write deploy key (`HOST_PINS_SSH_KEY`), never `GITHUB_TOKEN`: a token
  push suppresses the `pull_request` run and the required `check` would never report.
- A red `check` on a bump PR closes it and deletes the branch in the same run (`check.yml` `reap`),
  records `status.json` on the `host-pins/status` branch, and the watcher refuses that version until
  a newer release appears — no issues, no red PR left open, no masked test.
- `tools/release.sh` is the release half (see Versioning & Releases); `tools/host-status.sh` owns
  `status.json` and the heartbeat record.

## Testing & QA

- Framework: `bun:test` only (`describe`/`test`/`expect`; `vi` for fake timers). No snapshots, no
  preload, no `bunfig.toml`.
- Gate: `bun run check` = `tsc --noEmit && bun test`; tsconfig includes both `src` and `test`, so a
  test-only type error fails. The same gate runs in CI (`check`) on every push, PR and merge-queue
  entry.
- Measured on 2026-12-15 with Bun 1.4.5: **1250 pass / 0 fail / 12,280 expect() calls across 17
  files** (3.36 s test run). Publish only gate-measured numbers; static `test(` / `expect(` counts
  differ because loops register and assert repeatedly.
- Layout: `test/<module>.test.ts` mirrors `src/<module>.ts` for the 13 top-level modules;
  `markdown.test.ts` covers `src/tui/markdown.ts`; `skill.test.ts` covers the shipped skill;
  `helpers/tui.ts` holds shared fakes. Most `src/tui/*` modules have no direct test and are covered
  indirectly through `board-view.test.ts`.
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
  instead of sleeps, id tie-break for same-millisecond threads. `vi.useFakeTimers()` appears in 12
  describes (board view, IRC threads; extension input delivery, queued input, stream pane, Oversight
  mirror, advisor notes, compaction notice, deadlines, rename, mirror activity/expiry).
- Shared globals: tests mutate the real `AgentRegistry.global()` and `currentTheme()` and restore
  them in hooks; a leaked ref or theme is possible only via a skipped hook.
- Contracts pinned by tests (do not break): the widget line, `formatList`/`formatReadThread`/
  `formatFormAnswer` strings, `Director`/`Operator`/`Advisor` labels and gradient hexes, the card
  title template and drop ladder, strip segments and budget drop order, notice rows, form semantics
  (`Other` row, select wrap, paging, field blocks, no background, counters, placeholders, the
  overflow marker, Enter-advances and Tab wrap), deadline gates, IRC titles/steering, plan split,
  frame chrome/junctions/footer hints, prompt markers, `questionFormError` naming the matched
  `ASK_PHRASES` entry, `error: "form required"`, `error: "undecided"`, manifest parity, and
  skill packaging.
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
- `.github/workflows/release.yml` runs `tools/release.sh --release` on every push to `main`. With the
  pins already anchored it repairs a missing tag; with merged pins ahead of the anchors it advances
  `package.json`, the catalog (`version` and `source.ref`) and the AGENTS release anchors in one
  commit, gates the edited tree in a throwaway worktree, publishes it through a `release/vX.Y.Z` PR
  squashed by the queue, and tags the squashed `origin/main` commit. The marketplace parity test
  must pass, or the gate fails before anything is pushed.

- Current state: `main` at `0.65.3`; newest tag `v0.65.3` (annotated). The marketplace catalog pins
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
  is invisible to `viboard_list`, to both defaults, and in the open-id guidance; the operator still
  sees it on the board and `formatWidgetLines` still counts it. `close` never defaults: closing is
  destructive, so a missing id is refused with the open ids. An explicit id always wins.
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
  board authors for a plan (the review decision, the offer) opt out of `Other`: their answers are a
  closed set, so a typed decision could never be read.
- A `post` or `open` whose prose trips the ask check with no `html` is refused
  (`error: "form required"`): a question mark, or an `ASK_PHRASES` phrase such as "your
  decision"; the refusal names the matched phrase. Behavior is unchanged — a statement
  containing an ask phrase is still refused — only the notice names the trigger.
- Keys go to a visible form even while focus is `input`; `Esc` returns the pane to the composer.
  Board action keys are matched before editor dispatch, so `ctrl+k` (compact) and `ctrl+u` (update
  request) run the board action, not the editor motion.
- A reply sent from the composer while the thread's form is still active (after `Esc`) carries a
  note asking the director to revise the form if the input changes a question; the form stays open.
- `/goal`, `/vibe`, `/loop`, `/rename <title>`, and `/btw <question>` run in the composer in place;
  bare `/rename` and `/btw`, and every other known host command, hand off. A refused command shows
  the notice row and sends nothing.
- A notice row draws as a labelled rule (`───── ⓘ text ─────`), never as a speaker: compaction,
  `ctrl-u` update, `ctrl-r` review, and the form-open note. Runtime notices (failed send/steer/form,
  unreadable form, no active form, sort toggle) draw the same rule in the `error` token at the
  thread tail, one at a time, cleared by the next action or a thread switch, never persisted.
  `sending…`/`compacting…` are bottom-row progress markers, not messages.
- Message bodies drop tag-only lines outside fenced code, so pasted system markup never paints as
  prose.
- `ctrl-r` only requests a review; closing stays the director's decision. IRC steering is
  director-routed: no reply event, no form, no review action, no persisted drafts.
- `propose` without `text` posts the existing plan file; it refuses while a form is open
  (`error: "form open"`). Non-empty `query` shows a question form instead of the three choices and
  submitting it is a refine pass; empty or absent `query` keeps the unchanged three-choice form
  (Execute, Refine, Save and stop). A plan whose markdown asks a question
  with no `query` is refused (`error: "form required"`); `save` closes the thread.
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
  older build replays a promoted thread as a topic.
- Plan-mode read-only behavior and the pre-propose gate are prompt-enforced, not host-enforced, and
  scoped to the worker drafting the plan.
- While a plan review is open the hints read `ctrl-f plan review` and hide `ctrl-r review & close`.
- `promptNudgeGap` counts quiet turns: 0 reminds on every turn, 2 on turns 1, 4, 7, ...
- Settings timing: layout and most knobs apply on the next board open; nudge/await/rename/IRC/deadline
  knobs apply from the next turn.
- Legacy stored settings: `successiveReplyDeadlineMinutes` is read as minutes and multiplied by 60;
  the older `responseDeadlineMinutes` still sets the successive deadline; a stored
  `draftSaveDelayMs` is read as milliseconds. Seconds keys win when both are present.
- `style.yaml` is read when a session loads, so edits land on a new session or an omp restart.
  Out-of-range values clamp; unknown keys are ignored.
- The permanent thread is created as `Oversight`, displayed as `General`, and pinned above every
  other card. Closing refuses with `error: "permanent"`; opening a second one is refused too.
- Free prose's one home is the final assistant message, which is mirrored to General. The `viboard_*`
  tools are for forms and mid-turn status; a turn that posts to General (form or text) is not mirrored,
  so its prose is not repeated there.
