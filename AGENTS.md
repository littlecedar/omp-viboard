# Repository Guidelines

## Project Overview

`omp-viboard` is an [omp](https://github.com/oh-my-pi) extension that gives vibe mode a threaded,
non-blocking question board: the director agent asks in threads, the operator answers asynchronously
in a fullscreen TUI, and each answer arrives back to the agent as a plain user message — held while a
turn runs, then delivered at the director's next `vibe_wait` or when the turn ends. Threads,
messages, forms, and drafts persist in the session branch. Published from a public repository rather
than npm — `"private": true` keeps it off the registry — AGPL-3.0-only, no build step: the extension
is shipped and loaded as TypeScript source.

## Architecture & Data Flow

Event-sourced domain core + a pi-tui component + a thin host adapter. Board state is never persisted;
it is replayed from append-only session entries on every session event. IRC threads are the one runtime
exception: `IrcThreads` mirrors live subagent sessions in memory and never appends an entry, so a resume
starts without them (worker sessions do not survive a resume).

```mermaid
flowchart LR
  A["agent: viboard tool / /viboard"] -->|buildCreateEvent, buildOpenEvent, buildPostEvent, buildCloseEvent, buildCostEvent| S[("session entries<br/>type=custom, customType=omp-viboard")]
  S -->|sessionManager.getBranch + rebuildBoard| B["BoardState (src/state.ts)"]
  B --> V["BoardView (src/board-view.ts)"]
  V -->|sendReply / sendForm| R["buildReplyEvent"]
  R --> S
  R -->|formatReplyMessage, sendUserMessage| A
  E["message_update / message_end"] --> F["StreamFeed (src/stream.ts)"]
  F --> V
```

- `src/extension.ts` is the only file that touches `pi` (`ExtensionAPI`) or `ctx`; `src/board-view.ts`
  is the only one that touches pi-tui widgets. Import direction is one-way:
  `extension -> board-view -> {state, composer, stream, status, brand, style, compaction}`, `extension -> {state, stream, composer,
  settings, status, brand, style, plan, host, irc, compaction}`, `irc -> {state, stream}`, `host -> {state, compaction}`. `src/state.ts` imports nothing.
- Tool actions validate, then `appendEntry`, then `applyEvent`, then refresh the widget; an
  `appendEntry` throw leaves state untouched and returns an error. Reply and form-answer events apply
  even when the append fails (warning only), so a resumed session can drop a reply that was delivered.
- Operator input is queued while the director works. `sendReplyToThread`, `sendIrcSteer`, and
  `sendFormToThread` append their row and arm the acknowledgment first, then hand the formatted
  message to `enqueueInput`: while the main agent has a turn open (`turnStartedAt` set and the host's
  idle oracle false) and no wait is in flight, the item is held in the extension's runtime `queued`
  array — an oversight thread's message joins the front, behind earlier oversight items, a form answer
  joins the very front ahead of everything, and each item carries its thread id. A held queue flushes in order through plain
  `sendUserMessage` (no options: a steer while streaming, a new turn when idle) at a
  `vibe_wait`/`wait` `tool_execution_start`, and at `agent_start`/`agent_end` as turn-boundary
  backstops, skipping every item whose thread is open and still shows an active form
  (`activeFormMessage`), so a reply on that thread waits for the answer it belongs with; the hold ends
  when the form is answered or the thread closes, and an item with no thread id is never held. The
  matching `tool_execution_end` clears the in-flight flag. Input sent while a wait is
  already running goes at once, so a reply still interrupts a pure wait, but a `->` deferred prompt
  always queues, even while idle or during a wait. A composer line whose first two characters are
  `->` (`QUEUE_MARKER`; leading spaces disqualify) is a deferred prompt: `Enter` sends the unmarked
  lines as one ordinary reply first, then queues each marker line in order with `->` and one
  following space stripped, under one `sending…` marker, and a bare marker refuses the buffer with a
  notice and sends nothing. `Enter` on an empty composer (`onSubmit("")`) recalls the queue head for
  the selected thread — the first queued item carrying composer text — and `Ctrl+Up` in Input
  recalls the newest; both restore `-> text` into the composer, append one `recall` event that
  removes that row from Conversation (replay-safe, no-op when the row is absent), then take the item
  out of the queue. The placeholder `enter recalls the next queued prompt` is the contract, shown
  while the `queueCounts` totals are above zero and the composer is empty. The queue is runtime only:
  `reload` clears it, a mid-turn compaction keeps it, and a failed delivery is reported through
  `ctx.ui.notify` after the local row already exists. Each held item also carries the conversation
  `row` it speaks for, its `queuedAt` stamp, and — for a composer reply — the `text` a recall
  restores and the `deferred` flag (all runtime only, never persisted), so the board paints that row
  dark and italic with a live `queued for:` age; the map is derived from `queued` on every frame,
  and a recall or a flush just stops finding the item there. A plan review's
  `compact` decision records its answer — append, apply, plan ack, refresh — before awaiting
  `compactFor`, so an interrupted or
  stalled compaction can never swallow the operator's decision; delivery waits
  for the compaction to settle, and a failed compaction still notifies as a warning. While the run
  covers the pane, the Input pane shows the extension-owned compaction overlay — the host `/context`
  map on a board run, the committed before → after counts when it settles — and keys, paste and Input
  clicks are swallowed (`escape` keeps its normal meaning).
- Thread spend is the one accounting that is not user input, and no host payload carries it: a
  `SubagentLifecyclePayload` has no usage at any status, and a `vibe_spawn` leaves no `task` tool result
  behind, so the main session's `getUsageStatistics().cost` misses vibe work entirely (it counts only
  `task` results, and `subagentCost` only that subset). The number is read instead from the run's own
  session through the registry handle (`AgentRegistry.global().get(id)?.session?.sessionManager
  .getUsageStatistics().cost`) — not an extension contract, so every read is guarded and a missing,
  parked, or throwing handle reads as nothing. Attribution is a prompt convention: a brief opens with
  `[ViBoard thread <id>]` (plan research may carry `[ViBoard plan <id> <slug>]`), parsed on the main
  instance by pairing `tool_execution_start.args` with `tool_execution_end.result`
  (`details.spawned.id` for `vibe_spawn`, `details.results[0].id` for `task`); a brief with no marker,
  or a marker naming no thread on this board, is unattributed and only ever moves the Oversight total.
  Settled spend folds as one `{kind: "cost"}` event per run (`buildCostEvent`), holding the delta over
  what that run already folded, because a multi-turn run settles once per turn; a `task` spawn settles
  before its own tool result lands, so its fold happens at the result. In-flight spend is never
  persisted — cards read it live — so the two can never double count. `BoardState.costs` holds the
  per-thread sums, and `cardCost` composes a card as settled sums plus each attributed run's unsettled
  tail; the Oversight card instead sums the session's own spend
  (`usage.cost - usage.subagentCost`) plus every run it saw start, and an IRC card shows its own run
  whatever thread that work served.
- Lifecycle wiring (`src/extension.ts:2255-2483`): `agent_start`, `message_start`, `message_update`,
  `message_end`, `agent_end`, `session_start`, `session_switch`, `session_branch`, `session_tree`,
  `session_compact`, `session.compacting`, `mode_changed`, `context`, `before_agent_start`. Stream blocks come from
  `message_update` deltas; the turn
  summary comes from `message_end` usage; `agent_end` closes the block list.
  Each main-session assistant message's text parts (trimmed, non-empty, in order) go through
  `mirrorTurnProse` at its own `message_end`, appended to `turnProse` first: a tool loop runs several
  assistant messages before the run ends, and the operator reads each one in Oversight as it lands.
  `agent_end`, after `turnStartedAt` clears, runs the same mirror once more as a backstop, and its
  re-flush dedupes to nothing. The mirror builds its dedupe set from every director row with `at >=
  turnStartedAt`, so text already posted to any open thread by a tool call in the same turn is skipped
  (that post is the explicit thread tie), the earlier messages of the turn are not repeated, and an
  identical paragraph repeated inside one turn collapses to one row. A near-identical row in the same
  Oversight thread and turn is skipped too: `nearDuplicate` compares the real normalized text (inline
  `*`/`_`/backtick markers stripped, whitespace collapsed, lowercased, token-set Jaccard over its
  words) under a modelled rule — both bodies at least 120 normalized characters and similarity at
  least 0.9, the quoted post/mirror pair measuring 0.932 — so a same-turn follow-up that shares an
  opening but changes the body (0.25) still lands, a short pair never collapses by the near rule
  (identical short text still collapses exactly), and a near row in another thread never suppresses
  the mirror, because only that post is that thread's answer. The dedupe is bidirectional: the
  mirror records each body it appends in a module-level `mirroredProse` set, cleared at main-session
  `agent_start`, and a `viboard` `post` of that same or a near-identical text with no `html` to the
  Oversight thread makes no second row — it returns the ordinary post result plus a note that the text
  is already recorded. A post carrying a form always appends, because the form is the content, and
  the same or a near-identical text posted to any other thread still appends there, because that post
  is that thread's answer. A failed
  append logs one `pi.logger.warn` and skips that row; only when it appended does the mirror call
  `reloadDeadlines`, `refreshWidget`, and `bump`. Thinking blocks and tool calls never leave the Stream
  pane, a turn with no prose appends nothing, no open Oversight thread appends nothing, and a subagent
  `message_end` or `agent_end` appends nothing.
  A committed compaction (`session_compact`, manual or auto) appends one director row labelled
  `Compaction` with `notice: "compaction"` to every open non-IRC thread — `compacted · <before> → <after> tokens`, or
  `compacted · <before> tokens before` when the entry carries no `tokensAfter`, tokens
  formatted `182.4k`/`1.5m` — skipping a non-finite or non-positive `tokensBefore`, appending nothing in
  a subagent session, and never mirroring into an IRC card; a closed thread gains none. The rows are
  event-sourced (`PostEvent.label`/`PostEvent.notice`), one event per thread, and a failed append logs one
  `pi.logger.warn` and skips just that thread, while only an appended row runs `reloadDeadlines`,
  `refreshWidget`, and `bump`. The same entry feeds the compaction overlay's authoritative
  `tokensBefore`/`tokensAfter` (main session only), which replace the snapshot's `used` count.
  `session_compact` does not replay on resume, so these rows are not
  backfilled. The label is `COMPACTION_LABEL`, and both readers of a thread's newest speaker skip
  these rows through `lastReplyMessage` (the newest message that is not a `compaction` notice and does
  not carry the legacy label, falling back to the opening message when every row is one): a notice
  marks the session, it never speaks for a side. The other notice kinds are `update` (`ctrl-u`'s
  `status update requested` row) and `review` (`ctrl-r` stores `review requested` while the delivered
  message still carries `REVIEW_REQUEST`); both keep deciding the side, because they put the move on
  the director.
  The host's advisor notes arrive as a custom message (`customType: "advisor"`, `display: true`,
  `details.notes`) and append one event-sourced `advisor` row to the open Oversight thread: each note
  is one line, `**Concern** · <note> — <advisor> (T-2)`, using the host's own rank labels
  (`Blocker`/`Concern`/`Nit`, plain `Note` when severity is absent) and adding the source and `T-n`
  only when the note carries them (the host's implicit `default` advisor adds no name); blank notes
  are skipped and an empty format appends nothing, as
  does a missing Oversight thread (silently), and a failed append logs one `pi.logger.warn` and skips
  the row. An advisor row speaks for no side: `lastReplyMessage` skips it, so the card's waiting word,
  both deadline gates and their anchors never move, `summaryText` keeps the newest real message as the
  card's summary, and `formHtml` reads only director rows, so a
  `<form>` inside a note is inert. An appended row runs `refreshWidget` and `bump` but no deadline
  reload, because the side did not change.
  The first `before_agent_start` after an operator reply or form answer appends a one-shot acknowledgment
  reminder carrying that thread id, independent of the `promptNudgeGap` cadence; it says to answer that
  thread by posting, because the operator reads threads and not the stream. A plan decision is a choice,
  so it carries its own `pendingPlanAck` instead: an approval says the plan was approved and must be
  implemented then closed with `viboard` `close`, a refine says to update the plan and `propose` again on
  that thread, and Save closes the thread so it says nothing. In vibe mode the
  `context` handler rewrites the host's own directive sentence (`customType: "vibe-mode-context"`) in
  the outgoing message copy to one fixed vibe tool list — the host's stored message stays
  untouched — and every vibe turn still appends `VIBE_TOOLSET_NOTE` (deduped on
  `VIBE_TOOLSET_NOTE_MARKER`) as the fallback for a host whose message it cannot identify, plus
  `VIBE_DELEGATE_NOTE` (deduped on `VIBE_DELEGATE_NOTE_MARKER`), because that toolset also omits `task`, so
  the note sends investigation, audits, and implementation to `vibe_spawn` and keeps `read` for verification.
  `VIBE_PEER_NOTE` (deduped on `Vibe peer questions:`) says a brief may allow peer questions over the IRC
  bus, with the line included only when a live peer exists and naming that peer's id, and that the asker's
  turn result is how the answer reaches the director. Its one exception is a split plan's sibling
  drafting workers, when the split result says so: they may exchange design notes over the IRC bus about
  the shared design, and the director still decides.
  Every open plan thread additionally appears in `planGate`, one block naming each thread and its stage
  duty: `drafting` is not proposed yet and nothing implements or schedules it until `propose` lands,
  `review` is waiting on the operator's decision and must not be implemented, and `approved` must be
  implemented and then closed with `viboard` `close`, because approval never closes the card. Every
  block also carries `PLAN_FORM_SENTENCE`: a plan thread with an open form is waiting on the operator's
  answer, so nothing proposes or implements it until the form is answered. That block
  dedupes on its whole text rather than a marker, because its bytes carry the stages and thread list — a
  stage change must emit a new block while an identical repeat must not — and it costs nothing when no
  plan thread is open. That gate is prompt-level, so a `vibe_spawn`/`task` brief carrying
  `[ViBoard plan <id> <slug>]` for a thread that is not approved is also watched on the run's own
  session: its first `edit`/`write` appends one event-sourced `notice: "gate"` row, `worker <runId>
  made changes before the plan decision`, to that plan thread, while read-only tools, an approved plan,
  and an unmarked brief never record one. The plan protocol itself (`formatPlanPrompt`) is the
  drafting/review contract and stops once a plan is approved; it also says a propose may come back split
  into child plans, each child is drafted and proposed separately, sibling drafting workers may exchange
  design notes over the IRC bus with the director deciding, and no child is implemented before its own
  approval.
  A complex `propose` may instead be decomposed. The JUDGE role (`askPlanSplit`, one conservative
  `choice` question — split only for two or more independently implementable workstreams with separable
  files and verification, single when in doubt — 8s timeout, split at confidence ≥ 0.6, `undefined`
  without a role or on any throw) decides whether to try. One `ctx.runEphemeralTurn` (`tools: false`,
  purpose `viboard-plan-split`, 20s timeout) asks `planSplitPrompt` for only
  `{"parts":[{"title":"…","scope":"…"}]}`; `parsePlanParts` accepts 2–6 sanitized parts with non-empty
  titles ≤ `MAX_TITLE` and one-sentence scopes. Every child title goes through `planSlugFor`, and every
  path must be unique against every thread's `planPath` and among the parts. Any failure — no judge, a
  throw or timeout, an absent side turn, invalid JSON, a bad slug, a collision, or an append error —
  falls back to today's single review (the append case restores `board.seq` and leaves the board
  untouched). Success appends one `split` event: the parent closes (its stage stays `drafting`, because
  it was never reviewed) and each part opens as a `plan` child at `drafting` with a director scope row;
  no plan message, review form, or role is posted. `formatSplitResult` names every child, says the
  parent is closed as decomposed, and tells the director to brief one `good` worker per child with the
  holistic goal, the child scope, its plan file, and the sibling ids, to let sibling drafting workers
  exchange design notes over the IRC bus (the director decides disagreements), to propose and review
  each child separately, and never to implement a child before its own approval. The parent's plan file
  stays where propose wrote it; child files do not exist until each child is drafted and proposed.
  Both paths read the same `VIBE_TOOLSET_TOOLS` constant and never a live enumeration: the host's vibe
  context message sits early in the array, so a per-request difference would invalidate the provider prompt
  cache for the whole conversation. The trade-off is that a host which changes its vibe toolset needs that
  constant updated by hand.
  One more one-shot rides the prompt: `VIBOARD_AWAIT_NOTE` (marker `VIBE await note:`) fires at most once,
  on the next prompt, when the last main turn ended in prose and made no successful `viboard` call.
  `tool_execution_end` sets `turnUsedBoard` on such a call, `agent_start` resets it, and `agent_end`
  captures `endedTurn = {prose: last text, usedBoard}` and fire-and-forgets `scoreAwait`;
  `before_agent_start` consumes `endedTurn` and decides on `score >= awaitJudgeThreshold` when a score
  landed, else on `awaitingInput`. `scoreAwait` is gated by `awaitNudge`, asks `askAwaitJudge` under a 4s
  timeout (no configured JUDGE role resolves to undefined), writes the score only while
  `endedTurn === turn` so a late vote is dropped, and on a throw logs one `pi.logger.warn` per
  `judgeFailureLogged` streak and leaves the heuristic to decide. The four hunger levels score
  0/33/67/100, so the default 70 admits only a turn that stopped and waited. `endedTurn` and
  `turnUsedBoard` clear on reload and when vibe goes inactive.
  `agent_end` and every mid-loop `turn_end` also stamp the rename clock (`lastRenamedAt`, reset by
  `reload`), and once `sessionRenameSeconds` (300) have passed they run one `ctx.runEphemeralTurn` (no
  model override, so the side turn uses the session's own model) asking for a short title from the
  conversation, trims the first reply line (`sessionTitleFrom`, 80 chars), and writes it with
  `pi.setSessionName`; a turn with no assistant output never renames, `0` hands naming back to omp,
  and a host without `runEphemeralTurn` keeps the current name. The ask itself is
  `sessionTitlePrompt(recentSessionWindow(getBranch(), wide), avoid)`: the newest ten message rows
  (700 chars each, 4,000 total ≈ 1.2k tokens; twenty/900/8,000 once a rejection has happened), oldest
  first; **never the current title** — a model handed its own old title copies it back, which was the
  stale-name bug — and the names this session already used are listed only as "do not reuse".
  `usedTitles` (seeded from `getSessionName()` in `reload`, capped at 40) plus `titleKey` (case and
  spacing folded) is the echo test: a candidate equal to the live name or to any earlier one is
  rejected — nothing written, `renameRejections` ++, a `pi.logger.debug` with the streak length, and
  the interval is **not** restarted, so the next boundary asks again with the wider window. A name must
  start with a letter or digit: `sessionTitleFrom` drops everything before it (PUA card glyphs, emoji,
  quotes, markdown), and `CARD_TITLE_LABEL` (`/^[A-Z][A-Z0-9 _-]{1,14}:(\s|$)/`) rejects the host's
  status-card shape (`KEY: …`, `COMMIT: …`) as malformed, with its own debug streak line, so those
  never land in `usedTitles` as renames. After the
  write the name is read back and the interval restarts only when the read name matches the candidate.
  `setSessionName` reaches the host as source `user`, which permanently mutes the host's own
  auto-titler for that session while the plugin is active — intended, and why the read-back exists.
  A rename overwrites any name, a manual one included: ViBoard is the namer while it is loaded.
  Handing back is therefore only possible for a *new* session: `0` stops ViBoard's writes, but the
  host refuses `auto` titles once the source is `user` (`session-manager.ts:3469`) and its refresh
  path requires `titleSource !== "user"` (`agent-session.ts:11684-11690 #titleRefreshable`), while the
  only reset of both name and source is `#resetToNewSession` (`session-manager.ts:2067-2082`). So
  the operator sets the knob to 0 and runs `/new` (or starts a fresh `omp`); the current session keeps
  whatever name it already carries. The check
  runs at the turn boundary rather than on a timer, so a rename lands on the first turn after the
  interval; `turn_end` is what lets a session that keeps working through continuations, queued
  prompts, or long tool loops refresh its name without ever reaching `agent_end`. Only a side turn
  that yields a title restarts the clock (`lastRenamedAt` set after the write, one `renameInFlight`
  guard claimed before the first await so one turn's two boundaries share a single side turn): an
  empty reply or a throw retries at the next turn and logs one `pi.logger.warn` per failure streak
  (`renameFailureLogged`, cleared by success and `reload`); a rate-limited deployment (429
  `max_parallel_requests` exhausted) is the usual throw. A landed rename calls `bump()`, because the
  write resolves after the boundary already repainted: that frame is what re-reads `getSessionName()`
  in the board's top border (`session_name` is the border's last right part, so a preset cannot drop
  it; the widget shows none).
  Reply deadlines run on the host's contained timers (`ctx.setTimeout`/`ctx.clearTimer`, cleared by
  `reload`), not the prompt cadence: per-thread anchors `{anchorAt, nextAt, reminded}` are recomputed on
  every board mutation, `message_end` (user turns), `agent_start`/`agent_end`, and before each fire, and
  a director-anchored thread is live only while the turn that made its last post still runs: the anchor
  and both gates read `lastReplyMessage(thread)`, so a compaction notice or an advisor note is never that last post, and the gate
  first skips a director-last thread when the host's idle oracle on the stored main context
  (`ctx.isIdle()`, guarded by `typeof … === "function"`) reports the session idle — so a missed
  `agent_end` cannot keep a settled thread alive — and otherwise compares that post's `at` with the live
  `turnStartedAt` (set by `agent_start`, cleared by `agent_end`), so a settled thread never reminds and a
  later turn cannot re-anchor the old post's backstop. A host without the oracle keeps the stamp rule
  alone. An operator
  message gets `initialReplyDeadlineSeconds` (30) first, then `successiveReplyDeadlineSeconds` (300) between
  later reminders; a director message uses the successive deadline only while its turn runs. Threads with
  an open form and IRC mirrors never qualify, and neither does a thread the operator has not replied in
  yet: `deadlineWaits` skips a thread whose only operator messages are its opening one, so opening a
  thread (`viboard` `open`, `/viboard`, `ctrl+n`, the `General` fallback) arms no timer and the first real
  reply starts the initial deadline. `0` disables a deadline, and a deadline whose mode is
  `turn` contributes no timer. `nudge` mode arms one timer for the earliest due thread and sends one
  `deadlinePrompt` aside (`deliverAs: "aside"`) naming every due thread as `t1 "Title" (waiting 14m)`.
  Defaults: initial `nudge`, successive `turn`. `turn` mode only appends that same block in
  `before_agent_start` when the thread is already overdue
  (deduped on `VIBE_DEADLINE_MARKER`), so a reminder never arrives both ways.
  `hardUpdateDeadlineSeconds` (600) is the ceiling on silence: each state also carries `hardAt`
  (anchor + hard), `fireDeadlines` is due when `(mode === "nudge" && nextAt <= now) || hardAt <= now`,
  and `armDeadlines` schedules `min(nudge nextAt, hardAt)` so a `turn`-mode thread still gets one
  nudge when no boundary ever comes. The timer is stored beside the context that armed it and cleared
  through that exact context, because a later event's context cannot clear it; a generation counter
  retires a superseded callback, so one that still fires sends nothing and re-arms nothing. A delivery resets both clocks (`restartDeadlines`: `nextAt =
  now + successive`, `hardAt = now + hard`): a nudge, a `turn` block at a boundary, or a `ctrl-u`
  `requestUpdate` all postpone the backstop, so it never doubles a normal reminder and one aside
  names every thread due at that fire. `0` disables the backstop. IRC mirrors and open-form threads
  stay out through `deadlineWaits`, as before.
  Board deps the deadline machinery supplies: `updateCountdown(threadId)` = ms to
  `min(nextAt, hardAt)`, `undefined` without an armed wait; `requestUpdate(threadId)` appends one
  operator row through `buildReplyEvent` (`UPDATE_REQUEST_ROW`, `notice: "update"`, the same path a
  review request takes with `notice: "review"`)
  and then sends one `updateRequestPrompt` aside (`VIBOARD_UPDATE_MARKER`), leaving the stage alone;
  the row becomes the state's `anchorAt` and `restartDeadlines` runs, so the next reminder is the
  successive one rather than a fresh initial, and an append that throws is logged once while the
  aside still goes out. Unknown, closed, and IRC ids are ignored (no row, no aside). `factsForThread(threadId)` gives an
  IRC mirror the session facts with `model`, the host thinking-level word (`thinkingLevel`, built by the
  strip's own `thinkingLevelWord` adapter from the worker handle's `model` + `thinkingLevel`), the context
  fields (`contextPercent`,
  `contextTokens`, `contextWindow`, and the compaction/speculation boundaries derived from that
  window), and `working` replaced by the worker's own handle; the strips read it for the selected
  mirror and every mirror card reads its `working` for its status row; every handle read is guarded, so a non-mirror, a
  pruned mirror, or a parked handle reads `undefined` (a handle that throws keeps the session facts
  with unknown model/level/context). A selected mirror with no facts reads the session facts with
  `model`, `thinkingLevel`, and every context field blanked (path, cwd, session name, and git stay), so a
  worker whose handle is gone shows no model or level rather than the director's.
  `ViboardExtensionOptions.boardDeps` observes the deps object for
  tests, like `settings`.
- Guards, in this order: subagent, then no UI, then not TUI mode, then vibe not active. The board
  belongs to the top-level session only.
- `StreamFeed` is an in-memory tail (24 blocks, 8 000 chars per block, 24 000 total, newest kept) of
`text`, `thinking`, and `tool` blocks; `tool(name, detail)` pushes one finished condensed call block and
returns its id, sharing the same trim budgets. The director feed starts each turn with `turnBegin`
(earlier turns stay; only the live rate and the turn summary restart) and is emptied only by `clear()` on
session reload/switch, so an operator reply — which starts a turn when idle — never blanks the pane;
`begin()` still empties a feed that really is a new stream. Neither `turnBegin` nor an IRC mirror's
`agent_start` opens a meter window (a mirror calls `clear()` then `turnBegin`): the host opens one only
inside a message, so an idle turn never accrues its modelled hidden-token rate. The live rate spans the
message's own request — `message_start`'s `timestamp` to `message_end`'s `timestamp + duration`, never
the wall-clock delivery window, so a buffered or non-streamed reply cannot divide its whole billed
output by the few milliseconds it took to arrive; an absent `timestamp`/`duration` fixture falls back to
`Date.now()`, and the IRC mirror reads the same message fields. `toolDetail(args)` in `src/stream.ts` condenses a call to the first of
`path`/`file_path`/`command`/`query`/`pattern`/`url`, whitespace collapsed, capped at 60 chars; the extension
keeps a `toolCallId` block-id map and `IrcThreads` keeps its own per-run map so a worker's tool calls land
in that run's stream with the same ` · 3 lines` / ` · ✗ exit 1` tail; the mirror's conversation pane carries
no tool rows, only real messages — except a successful `yield`, whose payload (a string as-is, else the task
result's pretty JSON in a fenced `json` block, so it renders as a code block rather than one wrapped paragraph) lands as the worker's reply row, deduped against the last row's text.
`tool_execution_end` appends ` · <summary>` (or ` · ✗ <summary>`) to that row through
`toolResult(id, summary, isError)`: the error's first line, else the text part's line count (`3 lines`)
or char count (`980 chars`), summary capped at 40 chars and the whole row kept at 60, so the call stays
one row. The map clears on `agent_start` and reload, so a result after a cleared feed is dropped.
`StreamSnapshot` copies blocks so readers cannot mutate the feed. The pane stays the live view; the
Oversight thread is the record of the director's prose and outlives a reload.
- Status strips replace the old rule rows. `BoardViewDeps.status` supplies model, the host thinking-level
word (extension calls `thinkingLevelWord` from `@oh-my-pi/pi-tui/status-line/segments` per render over a
`{ state: { model, thinkingLevel: pi.getThinkingLevel?.(), messages: [] }, isAutoThinking: false,
autoResolvedThinkingLevel: () => undefined }` adapter, so the word is host-derived: `undefined` for a model
without `thinking`, `off` with no level, else the session level; auto resolution is not exposed to
extensions), whether advisors are configured (`BoardStatusFacts.advisor`, filled by the extension through the
defensive `advisorConfigured()` probe of the main session's registry handle: a missing ref, parked session,
handle without the method, or a throw all mean no icon, never an error), whether the host reports
auto-compaction boundaries (`BoardStatusFacts.compactionPercent` / `.speculationPercent`, filled by the
defensive `compactionBoundaryFacts()` probe of the main session: only a view session with live settings
runs the host's own `getSessionCompactionBoundaries()` chain — `resolveModelCompactionSettings` →
threshold → speculation lead → `computeCompactionBoundaries`; a missing ref, worker-homed session,
disabled compaction, or a throw all mean no markers, never an error), the streaming `working` label
from the host's own `tool_execution_start.intent` (trimmed and stripped of trailing dots like the host's
`normalizeIntent`; the registry's `activity` field is subagent-only, so reading it left the main session
blank), falling back to `"Working…"` (a missing intent, a blank override, or a throw all mean the
fallback) and absent once the turn ends or the host's idle oracle (`ctx.isIdle()`, capability guarded)
reports no turn in flight — that idle word wins even when a missed `agent_end` left the run flag set,
and the read clears nothing, so a late `agent_end` still mirrors its prose; context, usage, git, and active-time facts; `src/status.ts` resolves extra indicators from the
host status-line settings (only when `statusLine.preset` is `custom`) and formats them like the host status
line. Stream base is `form`, `model`; while a rate exists (`snapshot.active` and a defined rate) the
Stream strip's right edge carries a rule-inset `─┤ 12.3 t/s ├─` segment — frame rule and tees in
`borderMuted`, the sentence in `dim` — and the body budget it leaves (`stripBodyRoom`) drops
custom-preset extras from the tail first, then the `form` marker, then truncates the model to the
remaining room when at least `MODEL_MIN_CELLS` (12) remain, else drops the model entirely, because the
rate wins. An absent body leaves no separator and no trailing blank: the strip is the leading `─ `
followed by rule all the way to the divider (or the right segment), so a missing model never opens a
gap. Cost is never drawn. The Input strip is the
context reading alone, with the held-input indicator on its right edge: `─┤ 1 oversight  3 queued ├─`
(disjoint counts, each hidden at zero, the whole segment hidden when the queue is empty; the trailing
rule cell keeps the count off the frame). Both
`INPUT_BASE` and `INPUT_EXTRAS` are empty: a custom preset cannot add an Input extra, and the session
name moved to the top border. `form` renders `● ask form` /
`● plan review` only while a form is open; `model` is the name in `statusLineModel`, preceded by the
level's leading glyph when `statusLine.compactThinkingLevel` is on (the host default: `◒ model`, tail
gone) and followed by the host
advisor icon `theme.symbols.icon("advisor")` in that same token when `facts.advisor` is true (presence only: no status
colour, no closed-eye state, and nothing when no advisors are configured, so the tail form reads
`m 👁 · high` when configured and `m · high` when not), then a `dim` ` · `, then
the level word in `thinkingLevelToken(level)` (host describe form: `model · high`, `model · off`; an `auto`
word renders the host pending form `${theme.thinking.autoPending} auto`). Both symbols come from the resolved
theme, never a local glyph table, so the `symbolPreset` shows through: unicode `◒ model 👁` compact and
`model 👁 · ◒ high` in the tail form, nerd and
ascii swap in the host's own families (ascii `[high] model (adv)` compact, `model (adv) · [high]` tail), `off` uses `theme.status.disabled` and
`auto` the pending symbol. Absent or unknown words add
nothing, and the host segment option `model.showThinkingLevel` (preset default; `StatusSettings.showThinkingLevel`)
turns the word off. `StatusSettings.sessionAccent` mirrors the host `statusLine.sessionAccent` (default
on) and the board reads it when it opens: the toggle snapshots with the rest of the status settings and
applies on the next board open, because the host emits no settings-change event. With stops present the
top border's session name is painted in the bright accent ANSI (else today's `accent` token) and the
context gauge's used run becomes a per-cell eight-band ramp from the accent toward the quiet stop, its
embedded percent label on the bright stop; remainder, ticks, and the fallback path keep today's tokens.
`statusLine.contextLine` reaches the Input strip whole
(`StatusSettings.contextLine`); `inlineContextText` mirrors the host's `#buildContextGaugeFill`
(`pi-tui/status-line/component.ts` ≈3378–3525): a 40-cell gauge with the used
run in `borderAccent` (the accent ramp when stops resolve), the remainder in `border`, host-style `embedded` labels
(`embeddedContextPercent` + `formatNumber(window)` inside the bar), and `context.speculation` /
`context.compaction` ticks at the facts' percentages when a hard boundary exists. `percentage` keeps the
bar without labels/ticks, `annotated` adds ticks, and `off` hides it. The strip gives the reading the content width left before
the queue segment — one rule cell sits between them — and the
reading takes the widest form that fits: the gauge (up to 40
cells) from 15 cells up, then `formatContextUsage`, then a plain percent, then nothing; a segment that would
push it to nothing leaves the reading empty. The reading starts on the strip's first cell, flush against the frame.
Whatever the reading leaves is filled with the horizontal rule up to the segment (or the right frame),
so no blank cell ever sits between the gauge and the fill or the right
frame. The 85-, 94-, 120- and 160-column boards give the gauge its 40-cell cap. The countdown lives on the thread cards, never here. The host 8-cell marker
guard, label minimum width, and label placement remain in the gauge path. `contextIcon()` supplies the `context_total`
strip extra's icon: matching `theme.symbols.icon("context")` against `presetSymbols("unicode")["icon.context"]`
or `presetSymbols("nerd")["icon.context"]` selects the operator-chosen `🪣` (unicode) or `󰨾` (nerd), while
ascii keeps `ctx:` and an unmatched theme keeps the host icon; the live theme getter makes a preset swap
repaint without reopening. `StatusSettings.separator`
(default `powerline-thin`, from `statusLine.separator`) supplies the join glyph for strips, the top border,
and bottom-row key hints through `statusSeparator`; a blank glyph joins with one space. From seven
terminal rows up the bottom chrome is three rows: a full-width separator whose `┴` sits exactly at the
pane divider column, a full-width bottom row, and a plain `╰────╯` border. The divider's verticals end
at the separator. The bottom row is one container: the live marker owns it when present, left-justified;
otherwise the key hints sit as one right-justified run that ends at the blank two-cell tail before the
corner, with blank fill to its left — the row pads with spaces, never the border's rule. The block is
always exactly one row: a run that cannot seat its leading
indicator drops it whole, and the tail drops whole indicators in priority order, never cutting one
mid-word. The review hint's click rect is measured on the drawn run. Below seven rows the compact shape
keeps today's footer-in-the-border row, where the lead, fill and tail stay rule because the footer is
the border row. Git facts are read through single-flight `pi.exec("git", …)` on board open, `agent_end`,
and reload; failures hide the git segment. `#frameGlyphs()` resolves every border glyph per render from the live theme's symbol families
(`boxRound` corners, horizontal and vertical; `boxSharp` tees including `teeUp` (`┴`) and their cross), so the operator's `symbolPreset`
shows through — unicode and nerd keep `╭ ╮ ╰ ╯` with `├ ┤ ┬ ┼ ┴`, ascii renders all `+` with `-`/`|` rules —
and a preset swap repaints the open board with no reopen and no extra listener: the extension's `theme` getter
returns `currentTheme()` (the host's live theme signal), and nothing captures glyphs at
construction. `BoardView.render` derives this render's session accent stops once
(`#accentStops()` → `sessionAccentStops`), repaints the frame's own rule cells (`#paintFrame`, a
positional eight-band ramp: horizontal cells and corners run bright accent at the left edge to the
quiet stop at the right, vertical cells run bright top to quiet bottom; only cells whose active SGR
is the `borderMuted` chrome are touched, corners included despite nested style resets, so the
gauge's used run and remainder keep their own paints), and never repaints a cell inside a pane body:
the four `#paneRect` bodies gate both the corner and the muted arm, so a form's panel and field blocks
keep their own chrome while only the outer border, divider column and strip rows take the ramp. It
patches `┬ ├ ┤ ┴` over the divider (tees in
the bright accent ANSI when stops exist, else `borderAccent`), then fades border cells outward from
each junction from the bright accent to the quiet stop over
`style.glow.cells` cells (six by default; zero or `glow.enabled: false` skips the fade and leaves the
junction glyphs accent-colored): horizontal cells along the border and separator rows over the full run,
and vertical cells up and down the border columns (both frame edges and the divider) over half the run,
`ceil(cells / 2)` (three by default), beside `┬`, the inner `├`/`┤` junctions and the separator's `┴`
(upward only).
Only cells whose glyph equals the frame horizontal or vertical glyph are recolored, so strip text is
untouched. `style.frame.focus` masks that paint: `live` (the default) lights the focused pane plus
Stream only while its feed is active (`#streamSnapshot().active`, the gate the rate segment reads),
`always` lights the focused pane's boundary and the Stream pane's boundary even at rest, and `off` is
the whole frame. A
pane's boundary is the one-cell ring around its rect (`#paneRect`, from `#split.measure` and
`RowStack.childRect`; the strips are each stack's second child): the outer border over its column, the
divider column beside it, and the strip row toward its neighbour, so the divider column is shared by both
columns and a strip row lights when either neighbour does; `form` focus lights the Input pane. Lit cells
ramp inside their own lit run (`#frameMask` stores each cell's `across`/`down` position, bright at the
run's start). Every junction glyph that exists is drawn in split mode — `┬` on the top border, `├`/`┤` at
the strip rows' outer edges, `┼` where both strips share a row, and `├`/`┴`/`┤` across the separator at
the divider — while the bottom border is plain and carries no tee. The mask lights the separator as the
lower panes' bottom boundary and leaves the bottom row and border unlit; the `┴` glows horizontally both
ways and vertically upward only. The mask
picks only the junction's color: the
accent ramp where lit, the frame's `borderMuted` bytes where not; only lit junctions glow. Without stops
every path is today's `borderAccent`/`borderMuted` output byte for byte, and with `frame.focus: off` no
mask exists, so the same bytes come out. The
glow blends each cell by its distance from the junction, so the cell beside it is the brightest halo,
while `#paintFrame` resolves its eight banded SGR strings once per render
(`#bandTable`, keyed by `accent|quiet|depth`) and looks one up per cell, so no frame does per-cell color
math; a band that will not blend keeps its cell's own paint. `#paintFrame` walks each row with a
character scan (SGR tokens skipped by index, ASCII glyphs counted one cell) and `#glowJunctions` replaces
each contiguous glow run through `replaceCells`, one segment extraction per run instead of one per cell.
`src/brand.ts` paints the literal `ViBoard` as a magenta-to-`borderMuted` per-letter gradient (caps mixed
35% toward white) for the top border and the widget heading, with the gradient start and capital lift
overridable through the `brand` argument from `StyleSettings` and the far stop through `brandWord`'s
optional fourth argument (the board passes the accent's `quiet` stop); a theme whose `hex` throws keeps
plain text. `sessionAccentStops(theme, name, enabled)` derives the two hex stops once per render — the
host's own contrast-clamped accent from `sessionAccentHex(theme, name)` (`src/tui/accent.ts`, vendored:
the host UI module is not loadable from an extension) and the quiet stop: a dark theme (`theme.dark ===
true`) ends on `borderMuted`'s own Rec.709 luma as one neutral gray with no tint, or the constant
`#3a3a3a` when `borderMuted` will not resolve, while a light theme and a theme that cannot classify
itself keep `blendHex(accent, borderMuted, 0.55)`, or a flat accent when `borderMuted` will not resolve —
and returns `undefined` when the setting is off, the session is unnamed, or the theme has no accent hex.
The board's Theme is the host's new contract (`fg`/`bg`/`style`/`has`/`hex`/`fgSgr`/`depth`/`symbols`);
symbols and icons come from `theme.symbols`, never a local glyph table. `src/style.ts` resolves the
optional `style.yaml` files (project `.omp/omp-viboard/style.yaml` first, then user
`~/.omp/agent/omp-viboard/style.yaml`), parses a two-level YAML subset, clamps `brand.capBoost` to 0..1
and `glow.cells` to 0..12, reads `frame.focus` as `off | always | live` (junk falls back to `live`), and
keeps `DEFAULT_STYLE_SETTINGS` for missing, malformed, or unknown keys.
- New threads come from two paths that share one helper: `/viboard <topic>` and the empty-args
  fallback, which creates the permanent oversight thread titled `General`; both call
  `createThread(ctx, title)` in `src/extension.ts`, which validates, appends,
applies, refreshes the widget, and returns `{ ok: true; id } | { ok: false; error }`; the caller
notifies. The board's `ctrl+n` opens an in-board title prompt and calls the
`BoardViewDeps.createThread` seam; `ctrl+p` opens the same prompt in plan mode and calls the
`createPlanThread` seam (absent dep leaves `ctrl+p` inert) — never `ctx.ui.input`, which cannot receive
input behind the fullscreen overlay.
- Plan threads' Conversation renders the current round: it starts at the operator's `refine` message
  once a revised plan (`choice: "plan"`) is posted after it, so drafting keeps the whole prior round
  and the posted revision snaps the window to that refinement plus the new plan; a refinement still
  awaiting its revision, and every non-refine reply, leave the window where it was (no pair → full
  history). `conversationLines` slices there and the `#conversationContent` cache key carries that index.
  A thread with any message in the delivery queue bypasses that cache (the age changes every second) and
  is never stored while queued; `#markdownRows` still caches bodies by text.
  `#syncForm` builds a `BoardForm` (`src/tui/form.ts`) from the thread's active form message and renders
  it as a framed panel on the host's tool surface (`theme.bg("toolPendingBg", …)`) from the Input pane's
  first body row: the panel edge is `borderMuted` chrome — the same dark grey as the board frame and an
  inactive field block — with the title label in `accent`; the host's `parseHtmlForm` AST drawn by hand,
  each field its own `╭─ question ──╮` block with an accent border on the active field, `◉` and the
  theme's checkbox glyph (`☑`, or `▣` on a terminal without emoji support) option rows, a `▸` select
  line, text fields as inset editor lines, option and select text wrapped at the block width with
  continuation rows hanging under their label, a question too long for the top edge
  drawn as wrapped rows inside a plain-edged block, an automatic `Other` row inside its group
  (the cursor lands in its editor on a step or a click but only its typed text checks it: a radio
  group's checked set is exactly that row while the text is non-empty and empty again once cleared, and
  a checkbox group's non-empty text checks it while blank text unchecks it), a `Submit` row and a hint
  row. The panel pins its frame and scrolls only the
  body, keeping the active editor's caret row visible. Its click map (`hitAt`/`handleMouse`) marks
  `FormHit.submit`, so a click on the submit row submits while a click on a text row only focuses. Keys
  route to a visible form even while focus is `"input"`: Enter on an answer picks it and moves to the
  next field, picking an option in a radio group clears its typed `Other` text (`choiceValue` would
  otherwise prefer the text over the option), a single `<select>` draws one `▸ label` row whose
  options `left`/`right` cycle from the current choice and wrap while `enter`/`space` keep the choice
  and move to the next field, `ctrl+enter` submits anywhere,
  `tab`/`shift+tab` walk fields, up/down leave an editor at its first/last line, and the form's fields
  paint their carets only while the Input pane has focus (`setCaret`). An open, closed, or submitted
  form never changes any pane geometry — the configured Conversation/Input split holds exactly. It
  focuses a newly created form when focus sat outside input/form or when the operator just submitted on
  that thread (`#autoFocusForm`, cleared on thread select and title-prompt open), so a second proposal
  after a refine answer is keyboard-ready. The Stream pane keeps rendering its own stream behind the form.
- IRC mirrors come from `pi.events.on(TASK_SUBAGENT_LIFECYCLE_CHANNEL, …)` subscribed once at factory load:
  only `status === "started"` acts — it opens a thread (or, on a later turn, re-subscribes the new session from
  the `ircSession` seam while keeping the history). `completed`/`failed`/`aborted` are per-turn settle frames,
  so they leave the mirror alone; the run's real end is `AgentRegistry.global().onChange` with
  `{ type: "removed", ref }`, which finishes the thread. Each thread subscribes that session's own events and
  unsubscribes on finish/clear. The started frame carries both names final: `payload.id` is the subagent's
  session name (the run id itself, minted by `vibe_spawn`'s `name` argument, so a collision suffix is already
  applied), and `payload.agent` is the agent definition label (`task`, `sonic`) the operator reads as the
  model name; the wiring passes the first as `IrcRun.name` and the second as `IrcRun.agent`, and never reads
  `AgentRegistry.global().get(id)?.displayName`, which is that same definition label and was the bug that
  titled cards `task`/`sonic`. Only the lifecycle channel is subscribed (the per-token channel would mirror
  the whole stream into a card), `reload()` clears the mirrors, and `BoardViewDeps.ircThreads` supplies them
  while `BoardViewDeps.ircStream` (`irc.stream(id)`) supplies the selected mirror's own feed for the
  Stream pane. `BoardView.#streamSnapshot()` picks by thread kind: `kind === "irc"` renders
  `ircStream(id)`, or a module-level empty snapshot once that feed is gone (never the director's
  blocks); any other kind renders `deps.stream()`. The Stream strip's rate follows whichever snapshot
  is shown; `factsForThread` supplies the mirror's model, thinking-level word and context fields for
  both strips, while path, git and session name stay the session's own (cost is never drawn).
  Worker block ids can reuse the director's, so the rendered Markdown cache (`#markdownCache`) is
  content-keyed (`width | themeEpoch | textStyle | text`) and a source switch cannot serve a stale body.
  Mirrors expire on one contained host timer (`ircTimer`/`ircCtx`, cleared by `reload`), since a quiet
  board never repaints: `armClock` is called from the started path, the registry-removed path, a
  park/unpark, `armDeadlines` (the hook every deadline change goes through), and the board's open and
  close. It ticks once a second while `countdownVisible()` — an open board with queued operator
  input, a thread whose `min(nextAt, hardAt)` is finite (`updateCountdown`'s own test), or a parked
  mirror with `ircMirrorIdleSeconds > 0` — so a card's `mm:ss` and every queued row's age move at
  rest; otherwise it samples at a fifth of
  the idle window while mirrors exist (floored 1s, capped 60s), and arms nothing with neither. An
  unchanged cadence keeps its running timer, so a busy board never postpones the sweep it already has;
  a countdown tick repaints even when nothing was pruned. Each tick calls
  `irc.prune(Date.now(), ircIdleMs, id => running.has(id))` with the registry's running subagent ids,
  and on a removal or a countdown tick repaints (a removal also refreshes the widget line). A run the
  host still reports running therefore keeps its card even when parked past
  the window, so a worker flipped back to running mid-sweep is protected from the next one. `prune` only
  drops mirrors parked by `agent_end` with `yielded: true`, so the clock
  starts at the yield and a running turn never expires; any later event (next turn's `agent_start`, a
  row`) unparks the mirror. A later turn of the same run then opens a fresh card with a newly allocated
  `[t#] IRC <session name> <agent label> starting…` title, and `0` disables expiry so every mirror stays.
  A worker's own advisor notes (`customType: "advisor"`) take the same `formatAdvisorNotes` path and
  append one `author: "advisor"`, `label: "Advisor"` row before the Director branch: no Director row,
  no raw `<advisory>` XML, no retitle or interim-title update, no form; `display: false` still skips
  first, and an empty format appends nothing.
- The frame's subagent badge reads `BoardStatusFacts.subagents`, supplied by the `subagents` option
seam in `ViboardExtensionOptions` (default: running subagents from `AgentRegistry.global()` via
`getRunningSubagentBadgeAgentIds`). The extension always subscribes to `AgentRegistry.global().onChange`:
every change repaints the open board, and a removed ref also finishes that worker's IRC mirror.
- Stream thinking and prose use host default text styles: thinking is `thinkingText` plus italic,
prose is `assistantMessageText` when the theme defines it. A `tool` block is one `dim` row,
`▸ <name> <detail>`, truncated to the pane width so it never wraps.

## Key Directories

| Path | Purpose |
| --- | --- |
| `src/` | Extension source, loaded directly by omp (no `dist/`) |
| `src/tui/` | The board's own rendering primitives over the host's reactive TUI (see Important Files) |
| `skills/` | Agent-facing skill shipped with the plugin (`skills/<name>/SKILL.md`); omp's `omp-plugins` sub-discovery scans an extension package's `skills/` children, so no manifest key declares it. Frontmatter is exactly `name` (equal to the directory) and `description`, and the body is plain grammatical English. `viboard/SKILL.md` restates the plan-thread protocol the director must follow (worker read-only, never steered off the plan, a pending review is never approval) |
| `test/` | `bun:test` suite, one file per source module plus `skill.test.ts` for the shipped skill (13 files) |
| `package.json` | Manifest, scripts, and the `omp` contribution block (entry + settings knobs) |
| root | `README.md` (operator manual), `assets/` (the README's board captures), `LICENSE`, `tsconfig.json`, `bun.lock`, `.gitignore` |

`assets/board.png`, `assets/form.png` and `assets/compact.png` are headless captures of the real
board at 120x40: a throwaway `.omp/capture.ts` (git-ignored) builds a demo `BoardState` with the
extension's own event builders, renders `BoardView` with the host's live default theme
(`currentTheme()`), converts the SGR rows to SVG at 8.4x17 cells in Hack Nerd Font Mono, and runs
`rsvg-convert` to PNG. The shimmer and relative times read the wall clock, so every run rewrites all
three PNGs; re-shoot them with `PATH="$HOME/.bun/bin:$PATH" bun .omp/capture.ts` whenever the frame,
card template, strips or form panel change, and commit them with the README so GitHub renders them.

There are no scripts, fixtures, or migrations. `src/tui/accent.ts` and the usage/billing
formatters in `src/tui/format.ts` are vendored host helpers (the host's own modules do not load from an
extension); they carry their provenance and must be re-checked on every `refresh-host`. Do not add code
under names the stock `.gitignore` swallows (`lib/`, `build/`, `dist/`, `out/`, `var/`, `target/`).

## Development Commands

```sh
bun install                     # Bun only; no npm/node toolchain
bun run check                   # the gate: tsc --noEmit && bun test
bun run typecheck               # tsc --noEmit over src + test
bun test                        # whole suite
bun test test/state.test.ts     # one module
bun test -t "manifest defaults" # one test name (also --test-name-pattern)
```

Run against a live omp (pick one):

```sh
omp plugin install https://forgejo.littlecedar.net/littlecedar/omp-viboard.git#v0.30.4   # newest release tag
omp plugin install https://forgejo.littlecedar.net/littlecedar/omp-viboard.git#main   # rolling development tip, may break
omp --extension ./src/extension.ts        # unlinked development run
bun install && omp plugin link "$(pwd)"   # linked development install, then restart omp
git worktree add ../omp-viboard-wt <branch> && (cd ../omp-viboard-wt && bun install)   # branch experiment, run with omp --extension ../omp-viboard-wt/src/extension.ts
omp plugin uninstall omp-viboard
omp plugin config set omp-viboard promptNudgeGap 2   # or /settings -> Plugins -> omp-viboard
```

`omp plugin upgrade` only re-installs the recorded ref and cannot advance a git install; to move,
install the new tag (the changed ref forces a fresh resolution).

**Live plugin hazard:** `~/.omp/plugins/node_modules/omp-viboard` is a symlink to this checkout, so any
`git checkout` or `git bisect` here silently changes the running plugin, and `omp plugin list` reports
that branch's version. Use a worktree for experiments; `.omp/capture.ts` exists only in the main
checkout, so copy it into a worktree that needs a capture re-shoot. Never run `omp plugin install <url>`
on this host: it replaces the symlink with a package copy, after which the checkout is no longer live.

There is no `build`, `lint`, `format`, `dev`, or coverage script, and no CI: `bun run check` locally is
the only gate, so run it before yielding a code change.

## Versioning

Semantic versioning, hand-bumped in `package.json` on every commit that is pushed; the major version
stays `0` until release, so a 0.x minor may carry breaking changes. A feature or behavior change is a
minor bump, a fix or docs-only change a patch. A multi-commit push carries a bump in each commit, never
one bump for the series.

`main` is the only long-lived branch, and the default. A release is an annotated tag `vX.Y.Z` on `main`
HEAD whose commit's `package.json` version is `X.Y.Z`; a pushed tag is never moved. Versions on `main`
may advance between tags, so a tag can skip numbers. Cut one when the gate is green and HEAD's version
is the one you want:

```sh
bun run check
v=$(jq -r .version package.json)
test -z "$(git tag -l "v$v")" || { echo "v$v already exists"; exit 1; }
git tag -a "v$v" -m "ViBoard $v"
git push origin "v$v"
```

## Code Conventions & Common Patterns

- TypeScript `strict` + `isolatedModules`: type-only imports must be `import type`; relative imports
  stay extensionless (`from "./state"`).
- Two-space indent, double quotes, semicolons, trailing commas, ~120-column soft limit (prompt and
  schema strings exceed it). Nothing enforces formatting, so match the file.
- Errors do not cross module boundaries. Use result unions:
  `{ ok: true; text: string } | { ok: false; error: string }` (`Validation`, `src/state.ts:76`), and
  `{ ok: true } | { ok: false; error: string }` for IO (`sendReply`, `sendForm`).
- Catch host exceptions at the seam (`src/extension.ts`), log `pi.logger.warn`, fall back to
  `DEFAULT_KNOBS` / `DEFAULT_COMPOSER_SETTINGS`. Every user-facing error is prefixed `ViBoard:` and
  says what happens next (`ViBoard: thread t1 is closed.`).
- Render and input paths are synchronous and pure except for render caches; async work is launched
  with `void` and reported as a runtime notice row in the target thread's Conversation
  (`#showNotice`) or through `ctx.ui.notify`. A render cache lives for one frame:
  the thread list and counts (`#threadsCache`) and the status facts (`#statusCache`) are cleared at
  the top of `render()` and never carried across the event loop, while the markdown caches
  (`#markdownCache`, `#conversationCache`) re-key on their own content.
- A `UiNode` built inside `render()` is owned by the canvas paint computation, and the host disposes it
  on the next paint; a disposed computation keeps returning its cached value (`Computation.read` in
  `node_modules/@oh-my-pi/pi-tui/src/reactive.ts`), so the node's props freeze — the form's textarea
  painted nothing and the widget's stale snapshot got every keystroke after the first rejected. Never
  construct a node in a render path: build it under a detached owner (`createRoot` / `runWithOwner(null)`,
  as `#syncForm` does) and retire that owner with the object it holds. Pinned by `a form's editor
  survives the paint owner rerunning between keystrokes` and `two keystrokes with no render between them
  both reach a form text field` in `test/board-view.test.ts`.
- Readers never get internal references: `StreamFeed.snapshot()` copies blocks, formatters return new
  strings and arrays, `orderedOpenThreads` sorts a copy.
- Private state uses `#field` inside `BoardView`; module helpers sit above the class that uses them.
  `!` after an explicit bounds or identity check is house style, so do not replace it with optional
  chaining that hides the guard.
- Comments are one-line JSDoc on exported domain helpers, comments that state an invariant, or an
  accepted approximation in the form `// shortcut: <limit>, <when to upgrade>` (`src/stream.ts:41`).
- Settings defaults live in three places (`package.json` `omp.settings`, `DEFAULT_KNOBS` /
  `DEFAULT_PANE_LAYOUT` in `src/settings.ts`, README table); `test/settings.test.ts` enforces the first
  two. `threadSort` and both deadline modes are `type: "enum"` with their `values`, so the settings pane
  renders select lists and the CLI rejects an out-of-set value; `awaitNudge` is `type: "boolean"`; the numeric
  knobs stay free text (no `step` takes effect on the plugin path); `awaitJudgeThreshold` floors and clamps 0-100. Every manifest time knob is seconds
  (`draftSaveDelaySeconds`, `sessionRenameSeconds`, `ircMirrorIdleSeconds`, `initialReplyDeadlineSeconds`,
  `successiveReplyDeadlineSeconds`, `hardUpdateDeadlineSeconds`) with no millisecond key left;
  `readKnobs` converts the one internal millisecond field (`draftSaveDelayMs`, the board's debounce)
  from seconds and still accepts a stored `draftSaveDelayMs` as milliseconds, like the minutes-era
  deadline keys. Style defaults live only in `DEFAULT_STYLE_SETTINGS` (`src/style.ts`) and are pinned by
  `test/style.test.ts`.
- User-visible copy and geometry are contracts pinned by tests; when changing them, update
  `test/*.test.ts` and `README.md` in the same change.

## Important Files

| File | Role |
| --- | --- |
| `src/extension.ts` | Entry (`export default viboardExtension(pi, options)`), `viboard` tool (`open`/`post`/`list`/`read`/`close`/`plan`/`propose`; `close` refuses an undecided plan thread with `error: "undecided"` and names the way out — propose and let the operator pick Save to close it unexecuted, or ask them to abandon the plan; retrying does nothing), `/viboard` command (a topic, `/viboard plan <topic>`, and the empty-board `Oversight` create whose `close` returns `error: "permanent"`), shared `createThread` helper (an `Oversight` title passes `oversight: true` and refuses with `already exists (tN)` when one is open), `list` formatting with the configured `threadSort`, plan review decisions (`propose` writes `local://<slug>-plan.md` from its `text` through `pi.exec("bash", …)` positional args before reading it back, and the plan review copy sends drafting to a `good` vibe worker; a `planJudge` verdict then one side turn may split the plan instead — child slugs checked against every thread's `planPath`, one `split` event, no review form, every failure falling back to the single review), session replay, widget, prompt nudge, one-shot acknowledgment reminder, the `context` handler that rewrites the host's `vibe-mode-context` toolset sentence in the outgoing copy, `message_end` advisor ingestion (a main-session `customType: "advisor"` message formats `details.notes` and appends one event-sourced `Advisor` row to the open Oversight thread, no thread or an empty format appends nothing, and a failed append logs one warn and skips the row), the every-vibe-turn `VIBE_TOOLSET_NOTE` fallback with the fixed vibe tool list, the `VIBE_DELEGATE_NOTE` that sends work to `vibe_spawn` workers, the per-turn `planGate` block naming every open plan thread and its stage duty — drafting is not proposed yet, review waits on the decision, approved must be implemented then closed (deduped on its whole text, so a stage change emits a new block and a repeat does not), the `pendingPlanAck` decision reminder (approval names the close, refine names `propose`), and the stage-named `deadlinePrompt` row (`plan approved, waiting 14m`), and the `withPlanStage` stage line (`drafting`/`review`/`approved`) appended to `open`/`post`/`plan`/`propose` results, a formless `open`/`post` whose text reads as a question on any prose line (`asksQuestion`) is refused before any append with the exported `QUESTION_FORM_ERROR` and `error: "form required"` (the director must re-post it with `html`; a form or a plain statement passes), plus the `deadlinePrompt`/`deadlineClock`/`deadlineConfigFor` pair of reply deadlines (nudge timer vs turn block). `propose` notifies when the review lands with the board closed, and a board mount that throws closes the thread it just created. Test seams: `ViboardExtensionOptions.settings`, `.composer`, `.statusSettings`, `.style`, `.subagents`, `.agents`, `.awaitJudge`, `.planJudge`, `.ircSession`, `.activity`, and `.compact`. Thread spend: `runThread`/`foldedCost`/`runCost`/`spawnBriefs` maps, `briefThread`/`spawnBrief`/`spawnRunId`/`readRunCost`/`foldRun`/`cardCost` (see the spend bullet above), fed by `tool_execution_start`/`tool_execution_end` and the `TASK_SUBAGENT_LIFECYCLE_CHANNEL` settle, and handed to the board as `threadCost` |
| `src/state.ts` | Pure domain: events (plus `propose`, `split`, `recall` and `cost`; `RecallEvent`/`buildRecallEvent` names the queued row by `rowAt` + `text`, applies before the open guard (a row queued before its thread closed still leaves on replay), splices the newest matching operator message, and no-ops when absent; `SplitEvent`/`buildSplitEvent` carries 2–6 `{id,title,path,scope}` parts — child ids `tN`, unique and not the parent, titles ≤ `MAX_TITLE`, `PLAN_URL` paths, non-empty scopes, one bad part rejects the whole event; `applyEvent` closes the open plan parent (stage untouched) and opens one drafting `plan` child per part on a director scope row, refuses a non-plan parent or any existing child id, and raises `seq` to the highest child, so a replay is a no-op; `CostEvent`/`buildCostEvent`, `runId` capped by `MAX_RUN_ID`, `cost` a finite non-negative number, folded into `BoardState.costs` as a per-thread sum without the open guard so closed cards keep their spend), `MAX_PLAN_PARTS`, `applyEvent`, `parseEvent`, `rebuildBoard`/`rebuildDrafts`, `PostEvent.label` (a speaker override such as the `Compaction` notice, capped like a title) plus `PostEvent.notice`/`ReplyEvent.notice` (`NoticeKind` = `compaction`/`update`/`review`, copied onto the message; `speakerWord` labels a notice `Notice` in tool text), `Message.notice`, `Message.author` (adds `advisor`; `ADVISOR_LABEL` is `Advisor`), `AdvisorEvent`/`buildAdvisorEvent` (one advisor row, ignored on a closed thread and replaying like every event), `advisorNotesOf`/`formatAdvisorNotes` (a host advisor custom message's `details.notes` read defensively into one `**Concern** · <note> — <advisor> (T-2)` line per note, with the host's `Blocker`/`Concern`/`Nit`/`Note` ranks and the source and `T-n` only when carried; `""` when nothing survives), `lastReplyMessage` (skips compaction and gate notices plus advisor rows), `messageBody`/`hasFormNote`, `REVIEW_ROW`, `ThreadKind` (`topic`/`plan`/`irc`/`oversight`) with plan stage and `PLAN_URL`, `CreateEvent.oversight` (only exactly `true` parses; a create with both flags is a plan; a second flagged create is refused) and its permanent-close guard (`applyEvent` refuses `close` on oversight) plus the undecided-plan guard (a replayed `close` on a plan thread whose stage is not `approved` is ignored), `rebuildBoard`'s post-replay promotion (no oversight yet → the newest still-open thread titled exactly `Oversight` becomes it, closed ones never qualify) and legacy retitle (a promoted or flagged oversight thread still titled `Oversight` becomes `General`, other titles and the seeded first message untouched), `Message.label`, `Thread.agentId`, `Thread.agentName` (the run id, i.e. the subagent's session name), `Thread.agentType` (the agent definition label, `task`/`sonic`), and `allocateThreadId(state)` (`++seq`, `t<seq>`, shared by ordinary creates and IRC mirrors so ids never collide), `ThreadSort` (`"created"`/`"activity"`) with `orderedThreads(threads, sort = "activity")` grouping oversight → plan → topic → irc (topic is the catch-all rank) and sorting within a group oldest-created or newest-activity first (id tiebreak), `orderedOpenThreads(state, sort = "activity")` delegating, form detection (`formHtml`, `activeFormMessage`; both director-only, so an advisor or operator row never carries a form, and both memoized — per message, and per thread keyed on its message count and newest stamp — so a frame never rescans a thread's history), limits, text formatters (`formatList(state, sort = "created")` tags `[oversight]`; `formatReadThread` names `oversight`), and the pure await helpers (`proseOnly`, `awaitingInput`, `awaitsOperator`, `hungerScore`). Imports nothing |
| `src/plan.ts` | Plan copy: `PLAN_CHOICES`/`planChoiceHtml()`, `formatDecisionReply(id, path, decision, feedback)` (an approval names the thread to close, a refine names the thread to propose again), `formatPlanPrompt` (the plan worker is read-only while the rest of the work continues and must not be steered off the plan, a `good` vibe worker drafts the plan, `propose` carries its markdown in `text`, and the brief opens with `[ViBoard plan <id> <slug>]` so the researcher's spend reaches its card), `PLAN_GATE_MARKER`/`PLAN_GATE_SENTENCE`, `planGate(threads)` (one block naming every open plan thread and its stage duty — drafting is not proposed yet, review is waiting on the decision, approved must be implemented then closed — `undefined` when there is none), `planStageNote(thread)` (the stage line in tool results, with the approved close duty), `matchPlanMarker`, `planSlug`, `planSubagentPrompt`, and the split copy: `planSplitPrompt(title, plan)` (only-JSON 2–6 part request, plan bounded to 16k), `parsePlanParts(reply)` (fences and surrounding prose tolerated; sanitized titles/scopes or `undefined`), `formatSplitResult(parentId, parts, size?)` (every child named, the parent closed as decomposed, one `good` worker per child, sibling IRC design notes with the director deciding, each child proposed and approved separately) |
| `src/irc.ts` | Runtime-only `IrcThreads` looking glass: `start(run, session)` (a later turn's start keeps the thread and history, rewrites both names so a card opened under the old display-name wiring heals, unsubscribes the old session, and subscribes the new one), `finish(id)`, `event(id, event)`, `threads()`, `clear()`, `prune(now, idleMs, keep?)` (drops a mirror parked by a yield for at least `idleMs`, skipping any id `keep` reports still live); one `kind: "irc"` thread per subagent run: `id` is allocated from `IrcThreadsOptions.nextId` (extension passes the board allocator), `agentId` keeps the run id, `#runByThread` resolves the card id back to the run for `has`/`steer`/`stream`/`runId`, `agentName` is the session name (`IrcRun.name`, defaulting to the run id and degraded to the agent label only for a corrupt empty id), and `agentType` is `IrcRun.agent`, the agent definition label; messages are `author: "operator"` with a `label` (`Director` or the worker's `agentName`, so no form can ever activate), except an advisor note: a `custom` message with `display: false` is skipped before any retitle, matching the host transcript, while `display` absent or `true` still mirrors as `Director`; a `customType: "advisor"` message instead formats its `details.notes` through the shared `formatAdvisorNotes` and appends one `author: "advisor"`, `label: "Advisor"` row before the Director branch — no Director row, no raw `<advisory>` XML, no retitle or interim-title update, and an empty format appends nothing — and no tool rows except a successful `yield`'s payload (a string as-is, else the task result's pretty JSON in a fenced `json` block, deduped against the last row's text) — every other tool call lives only in that run's stream: the mirror keeps each run's tool-call block ids and, on the run session's `tool_execution_end`, appends the director feed's same result tail — ` · 3 lines`, ` · ✗ exit 1` — through `StreamFeed.toolResult`, using `resultText`/`toolSummary`/`MAX_TOOL_SUMMARY` shared from `src/stream.ts`, and a result for a call the mirror never saw is inert; the title starts `starting…`, the first `Director` message sets an interim first line capped at 120, then `IrcThreadsOptions.name(thread, briefing)` gets one attempt (extension's side turn, `changed` repaints on success, failure or absence keeps the interim title), 200-row / 40k-char caps drop the oldest, `IrcSession` is the `subscribe` slice of a live session, and a mirrored message or tool row repaints the board through `IrcThreadsOptions.changed` while stream deltas do not |
| `src/compaction.ts` | The host-free compaction overlay model: the run phases and `CompactMap`/`CompactRun` shapes, `COMPACT_REVEAL_MS`/`COMPACT_DONE_HOLD_MS`/`COMPACT_FAILED_HOLD_MS`, the 120 ms/3-cell scan constants and the 700 ms delete sweep (`compactDeleteProgress`/`compactDeleteCells`/`compactDeleteState`), `COMPACT_PRESENTATION` (host category colors and symbol keys), `allocateCompactSegments` (largest-remainder split onto used, zeros dropped), `compactMapGeometry`/`compactMapCells` (the host map's grid and 70% full rule), `compactMapFromView`, `compactRunVisible`/`compactRunBusy`/`compactRunCovering` (host runs never cover Input), `compactScanCell` (time only), and `formatCompactResult` (`compacted · 182.4k → 41.2k tokens`, short form without `tokensAfter`) |
| `src/host.ts` | Host roster reader: `readAgentNames` (`discoverAgents` plus session agents); the await judge: `judgeConfigured` (only an explicit `judge` model role counts; the built-in chain resolves without one) and `askAwaitJudge` (0..100 hunger score from the `judge` role through `resolveJudge`, 4s timeout, undefined without a configured role); the plan split judge: `askPlanSplit(ctx, plan, title)` (one conservative `choice` verdict through `resolveJudge`, purpose `viboard-plan-split`, plan bounded to 16k, 8s timeout, true only for `split` at confidence ≥ 0.6, undefined without a role or on any throw); the board's mouse borrow: `borrowMouseCaptureFor(cwd)` resolves the live session settings (`findScopedSettings`) and `borrowMouseCapture` flips `tui.mouse` through the handle's runtime-override layer (`override`/`clearOverride`, never persisted), returning a once-only release; the compaction map: `readCompactionMap(agentId, load?)` takes one `/context` snapshot (`computeSessionContextBreakdown` without snapcompact savings, then `buildSessionContextView`) from the main session's local handle, with both host context modules loaded once through a cached, guarded dynamic `import()` — a failed load logs one warning, returns no map, and never fails the plugin |
| `src/board-view.ts` | Fullscreen four-pane board: `BoardFrame`, `Pane`, `StatusStrip`, `RowStack`/`ColumnSplit` layout, focus/key/mouse model, the `EditorModel` composer (`#submit` splits a mixed buffer into one ordinary reply plus deferred `->` prompts, an empty Enter and `ctrl+up` recall a queued prompt as `-> text`, and `#composerRows` shimmers the marker cells), the `BoardForm` in the Input pane while the Stream keeps streaming and the pane split never moving for it (the form's own click map), the `boardNode` mount (a `viboard`-role canvas node: rows, keys, pastes and pointer reports), in-board `ctrl+n` / `ctrl+p` title prompt (`createThread` / `createPlanThread` deps), accent `PLAN` type token, the pure `threadStatus` helper for each card's fourth status row (`cardIndexAt` counts five rows per card), the pure `summaryText`/`plainSummary` pair for the two summary rows (an advisor note never becomes the summary), `threadCost` deps seam plus `threadCostText` (`$0.42 ` after the id, via the host's `formatBillingSummary`, nothing for zero or a sub-cent figure, and `cardLines(..., cost, countdown)` plus `threadTitle(thread, cost, countdown)` split out the countdown, spend, type and IRC name/flavor so each keeps its own color and truncation eats only the subject), stream styling from host text styles, dynamic pane ratios with draggable internal dividers. Focus is the host mount's (`focused`) and each editor paints its caret only while its pane has focus (`setCaret`); the host `<editor>` painter owns the caret and placeholder. `#threads()` merges board threads and `ircThreads()` through `orderedThreads(..., #sort)` with `#sort` from the `threadSort` dep (default `activity`); the merged list and its open/awaiting counts are built once per render (`#frameThreads`, `#threadsCache`) and shared by the panes and both borders, with the frame's status facts read once (`#status`, `#statusCache`), and both memos die with that frame (the list one is dropped on a selection change), `ctrl-s` on a Threads-focused board flips it for the session and the frame's `sort` segment names the mode and is clickable there via `#sortClick` (none when the segment dropped), the top border's right segment starts at the Conversation pane's first column and carries `statusPathText` then `statusGitText` (git drops first, then path), never the selected thread, whose `[t#] mm:ss spend TYPE <session name> flavor <subject>` composition stays on cards via `threadTitle`/`threadTitleParts` (IRC: `IRC <session name> <agent label> <subject>`, the flavor dropped when absent or equal to the name); the top border carries path then git only, the strip above Input starts flush with `<context reading><separator><session name>`, and the prompt line is `<pip>text`; the bottom border's single hints indicator carries the actions (including the seam-gated `ctrl-u request update`) and `#reviewClick` measures the review run on the bottom frame row, every pane is titleless; `cardLines` paints each kind's TYPE token (plan `PLAN` accent, IRC `IRC` success, oversight `OVERSIGHT` warning, topic `TOPIC` custom-message label) while the subject wears `text` and the marker, countdown and time keep `muted`. `kind: "irc"` threads are a looking glass with director-routed steering: `#readOnly()` drops form sync, reply/review, and the review action; the Input pane is a real `Steer` composer whose `#send` calls `sendIrcSteer` and whose drafts are never persisted; reply hints become the steer hint; the Input pane's compaction overlay (`#renderCompactOverlay` over the extension's `compactRun` dep: host `/context` map cells, legend, status-band fallback, committed result line, reveal and hold gates) |
| `src/status.ts` | Status-strip settings (`StatusSettings`, `DEFAULT_STATUS_SETTINGS`, `readStatusSettings`), separator join (`statusSeparator`), pure segment formatters Stream and Input strips (`INPUT_BASE` is empty), `statusPathText`/`statusGitText` reused by the top border, and `inlineContextText` for the host-style Context-Reactive Line gauge in the Input strip |
| `src/brand.ts` | `brandWord` magenta-to-`borderMuted` gradient for the `ViBoard` heading, `gradientWord` per-letter speaker-name gradient across two theme tokens or a fixed palette, `sessionAccentStops` (dark themes end neutral), `scrollbarPaints` for the dark scrollbar pair, plus `blendHex` interpolation used by the junction glow |
| `src/style.ts` | `StyleSettings`, `DEFAULT_STYLE_SETTINGS`, `styleFrom` clamping, `parseStyleYaml` two-level subset, `frame.focus` (`off`/`always`/`live`, default `live`, junk reads as `live`), and `styleFilePaths` project-then-user `style.yaml` resolution |
| `src/stream.ts` | `StreamFeed` block buffer of `text`/`thinking`/`tool` blocks plus `TokenRateMeter` delegation (`rate`, turn summary); also the shared tool-row helpers `toolDetail`, `resultText`, `toolSummary`/`MAX_TOOL_SUMMARY`, and the `toolResult` tail both the director feed and an IRC mirror use |
| `src/settings.ts` | `PLUGIN_NAME`, `DEFAULT_KNOBS`, `DEFAULT_PANE_LAYOUT`, `readKnobs` clamping |
| `src/tui/` | The board's rendering primitives over the host's reactive TUI: `text.ts` (cell helpers), `theme.ts` (Theme contract + shimmer tiers), `keys.ts` (input decoding, `BoardMouseEvent`), `format.ts` (context/billing formatters, thinking tokens, separators, turn line — vendored from the host UI), `accent.ts` (vendored session accent), `markdown.ts` (`renderMarkdown` rows), `layout.ts` (`RowStack`/`ColumnSplit`), `viewport.ts` (`Viewport`: clip, scrollbar, reveal), `editor.ts` (`EditorModel` over a host `<editor>` node and its field widget; `paint` returns rows plus caret and `replaceDraft` recalls text through `onChange`), `form.ts` (`BoardForm` over the host's `parseHtmlForm` AST; the host's `fieldError` helper is available but deliberately not enforced — `required`, numeric `min`/`max`, `minlength`/`maxlength`, `email`, `url` and `pattern` are ignored, and the form submits what the operator entered), `board-node.ts` (the `viboard` canvas role painter and mouse widget) |
| `src/composer.ts` | `ComposerSettings` from host settings and `DEFAULT_COMPOSER_SETTINGS`, plus `composerAutocomplete`: the board's `@file`/`/command` and magic-keyword completion provider over the host's `fuzzyFind` and `readdirSync` (vim, spelling and IME-safe caret stay read but inert) |
| `package.json` | `omp.extensions: ["./src/extension.ts"]`, fifteen settings knobs, scripts, exact pi dev pins |
| `tsconfig.json` | Typecheck only: ES2022, `module: "Preserve"`, `moduleResolution: "bundler"`, `noEmit`, `types: ["bun"]` |

Layout starts from `DEFAULT_PANE_LAYOUT`: 40% left / 60% right, 70% Threads / 30% Stream, and
70% Conversation / 30% Input. Both strips then share a row, so `#patchJunctions` draws a `┼` there
instead of two tees, and `#dividerAt` gives that one cell its own `"cross"` hit: dragging it moves both
splits from the same pointer position and sets the threads and conversation vertical ratios to one
value, so the strips keep meeting on one rule; without the shared row there is no `┼` and no cross
drag, and every other cell keeps its single-axis `columns`/`threads`/`conversation` hit. Every pane
reserves its last row as blank — one empty row between the pane's content and its bottom edge (the
strip row for Threads and Conversation, the separator row for Stream and Input; the frame's bottom
border in compact mode), so the vertical drag budget is `bodyHeight - 1`, and a pane with fewer than 2
content rows drops the padding.
`ColumnSplit.setLeftSize` and `RowStack.setChildren` (`src/tui/layout.ts`) apply live drags; the
24-column and 3-row minimums still win. Panes are titleless: a `Pane` draws only its body. Conversation,
Input and Stream carry a one-cell inset on the left (`pad: 1`) and on Input's right; each wrapped row is
prefixed with one space, and the trailing blank row stays empty. Conversation and Stream set
`padRight: 0`, so their scrollbar owns the pane's last column, directly against the right frame, and
their text stops one cell short of it (Conversation's markdown body renders at `contentWidth - 3`,
Stream's at `contentWidth - 1`) to keep a blank cell between text and bar; Input keeps its right
margin on both sides. Threads keeps `pad: 0` because its cards carry their own gutter. Threads and
Stream start on content; Input's first line is `<pip>text`, and the context reading
lives in the strip above. The pip is `theme.symbols.symbol("nav.cursor")` plus one trailing space (`❯` unicode,
nerd chevron, `>` ascii), and the editor renders at `width - visibleWidth(pip)`; Conversation's first row is
its markdown. `#inputStrip` renders `<context reading>` then the held-input indicator on its right edge;
the context gets the strip content left before that segment — one rule cell between them — and degrades
through its own ladder, while the indicator hides whole when the queue is empty. `childRect(1)` still resolves to the strip row in both columns because the strips
are each stack's second child, not because Conversation kept a title row.
Selecting a thread sets `#pendingScroll = "bottom"`, so its conversation snaps to the newest message and
no per-thread scroll offset is remembered; a streaming turn only replaces the view's lines, so a viewport
scrolled up stays where it was. The composer is the board's `EditorModel` (`src/tui/editor.ts`): a host
`<editor>` node painted by the host's own painter and edited by the host's own field widget (motions,
kills, yank, undo, selection, word deletes), with the model owning text, caret, undo and the up/down
history (recall starts only from an empty composer; a draft leaves up/down to the caret). The host's
`editor.newLine` covers `shift+enter`, `ctrl+j` and `alt+enter`; the board submits
only on an Enter whose raw is not a bare LF, so under tmux without `extended-keys on` — where
shift+Enter arrives as plain Enter — the fallback is `alt+enter` or `ctrl+j`. Enter runs
`BoardView.#submit`: an empty composer recalls the selected thread's queue head as `-> text`, a
buffer with no marker line is the ordinary reply, and a mixed buffer sends its unmarked lines first
and queues each `->` line as its own deferred prompt in line order; a bare marker restores the buffer
and shows a notice. `ctrl+up` over an empty Input recalls the newest queued prompt and otherwise
stays the editor's key. `EditorModel.paint` returns the host block's rows and caret (the pane
shimmers each deferred prompt's two marker cells through `#workingText`, skipping the caret's own
marker cells), and `replaceDraft` puts recalled text back through `onChange`. Pointer reports arrive
through the board's `viboard`-role `canvas` node (`src/tui/board-node.ts`): its painter emits one
whole-board hit and its role widget routes every report to `BoardView`, whose `BoardMouseEvent` carries
`leftClick`, `release`, `wheel` and `motion` (`src/tui/keys.ts`). The terminal only sends reports while
mouse capture is on, so the board borrows it for its own lifetime: `borrowMouseCaptureFor` in
`src/host.ts` writes the host's runtime-override layer for `tui.mouse` (never config.yml) when the
board opens and clears it on close, which the host's `interactive-mode` listener applies live to the
same session settings instance (checked against `@oh-my-pi/pi-coding-agent` 19.4.3). The old plugin
`mouse` knob is gone. Wheel over Threads steps the selection, wheel over Conversation, Stream or a
visible form scrolls, a left click anywhere in a pane focuses it and a click on a thread
card in the list selects that card, dividers drag (up to the separator row), and the sort segment and the
bottom row's review hint stay clickable. A press on a
pane's scrollbar column grabs the thumb and motion drags the view to the pointer, clamped at both
track ends, while a press on the track pages one screen. `Viewport.scrollbarThumb`/`scrollbarHit`/
`scrollbarOffsetForRow` own that geometry, and the board's `#scrollDrag` maps board rows through the
pane top so a grab survives leaving the pane and dies on release, dispose or a thread switch; the
Threads bar scrolls the list without moving the selection. The three
`Viewport`s (`src/tui/viewport.ts`) wear a scrollbar theme resolved from the live
theme on every render: a dark theme paints the thumb as the neutral gray at `borderMuted`'s Rec.709 luma
and the track 35% darker (both through `scrollbarPaints`, whose callbacks use `fgSgr` in the theme's
depth and end each glyph with the frame reset), while a light or unclassifiable theme and a dark theme
whose `borderMuted` will not resolve keep the host default glyphs and bytes.
Cards are exactly four content rows plus a blank row: the title line, two summary rows, then a status
row (`cardIndexAt` hardcodes `/ 5`, and `#revealSelection` steps `index * 5`, so hit-testing, scrolling
and reveal all use the five-row stride). The summary rows are plain prose: `plainSummary` drops
line-start heading, quote and list markers plus inline emphasis, code and link markup from the last
message and falls back to the raw text when stripping empties it, while the Conversation pane keeps
rendering the full markdown. A selected card paints an `accent` `▌` gutter in column 0 of
its four content rows (never the trailing blank row, which stays the pane-padding contract) and lifts its
subject to `text`; every card keeps a fixed two-character hanging indent on its summary and status rows —
the bar plus three spaces when selected, four spaces when not — so the title's text starts at column 2
while those rows start at column 4 in both states and the indent never moves with selection. Unselected cards keep muted subjects;
the bar and
the subject soften to `muted` whenever the board or the Threads pane is not focused, so the highlighted
card never stays bright. `cardLines` takes a trailing `focused = true` argument for that echo, and
`#renderThreads` passes `this.focused && this.#focus === "threads"`. The reveal covers the whole card: `#revealSelection` calls
`Viewport.revealRange({ id, start: index * 5, end: index * 5 + 4, mode: "once" }, width)` with the
width the Threads pane last rendered at, so a card at the fold is scrolled until its status row and
trailing blank are on screen, not just its title. It is one-shot — the host releases the range itself and
the reveal forgets its previous anchor first so an explicit selection always re-reveals — because a pinned
active row re-applies its offset on every `setLines`/`setHeight` and would undo any scroll that is not a
selection change. The wheel over the list keeps stepping the selection, so passing the fold scrolls through the
reveal; `pgup`/`pgdn`/`home`/`end` act on the focused pane's view (`#threadsView` under Threads focus,
else `#conversationView`) and clamp at both ends. `threadStatus(thread, activity)` is the pure fourth-row mapper:
the Oversight card shows the session's own `working` line and an IRC mirror its worker's
(`factsForThread(id)?.working`), each falling back to `idle` when nothing works; a plan card reads
`drafting plan` / `waiting for you` / `approved` from `planStage`; a topic card reads `waiting for you`
while an active form is open or `lastReplyMessage(thread)` is the director's or the thread's opening row
(a compaction notice on top is skipped), else `waiting for agent`. A live row
is shimmered through `#workingText` (the host `shimmerText` in the operator's `display.shimmer` style
over `shimmerTiers`, or static muted text when the host's shimmer is off), a static
word wears `muted` (the word lifts to `text` on the selected card; the four-cell indent is the same in both states),
and the row is truncated to the card width with the template's fixed four-cell indent (the
summary rows' indent) and never wraps. The top border carries no
key hints and splits into two segments sharing the row, like the strips. The left segment starts at
frame column 3 and spans the left column: `ViBoard` (brand gradient), `N open` (+ `K await` only while
threads wait on the operator), `sort <created|activity>`, and the subagent badge, joined by the status separator. One
breathing cell separates that text from the rule fill that continues to the junction; a segment that
exactly fills the column meets the junction flush, since there is no fill cell to space it from. The
right segment starts one rule cell right of the `┬` junction (`dividerCol + 3`: pane edge
`dividerCol + 2`, junction `dividerCol + 1`) and carries the working directory, then the git branch,
then the session name, built by `statusPathText`/`statusGitText`/`statusSessionNameText`
(`status("path"|"git"|"session_name", …)`), joined by the configured separator. Git drops first, then
path, then the name last, each as a whole part; the path keeps its own max-length clamp and the name its
formatter. No countdown or selected-thread title lives on the border; `threadTitle`/`threadTitleParts` belong to cards
only (`<marker>[id] countdown spend TYPE session flavor subject <right-aligned stamp>`, one space between
segments and no dot glyphs). The segments, in order: `[t#]` muted, `mm:ss` (plain digits, muted, present only
while the thread has an armed deadline or is a parked IRC mirror counting down its remaining TTL), spend (host `formatBillingSummary`, painted a lifted money green — the
theme's `success` hex blended 35% toward `#ffffff`, falling back to the `success` token — only when the thread has
spend), the TYPE token, the IRC session name, the IRC flavor, the subject, and the muted stamp. Each TYPE token
has its own color: `TOPIC` `customMessageLabel`, `PLAN` `accent`, `IRC` `success`, `OVERSIGHT` `warning`. The subject is
`thread.title` in the theme's `text` color when selected and `muted` when not; for an IRC card the session name is `Thread.agentName` (the run id) in
`statusLineModel`, the optional flavor is the agent definition label (`Thread.agentType`, e.g. `task`) in
`dim` and is omitted when absent or identical to the name, and the LLM subject is capped at 32 visible characters
with an ellipsis (the stored title never changes). A plan's stage stays on its status row, never in the type token, so
a card reads `[t3] IRC pane-spacer task Fix the pane gap`. Only the subject may shorten: it fills the cells
left after the whole segments and the stamp, ellipsizes to one visible character, and then vanishes. When the
fixed prefix plus stamp no longer fits, whole segments drop in order — countdown, spend, flavor, session name,
type token, then id — and the stamp always survives, so no bracket or glyph is ever cut. `#frameStatusLayout(frameWidth)` computes both segment
budgets from the split geometry (`leftLimit = dividerCol - 2`,
`rightLimit = total - dividerCol - 5 - TOP_RIGHT_INSET`, with `TOP_RIGHT_INSET = 1` for the one rule cell
after the junction; the run itself is `topRunWidth(frameWidth)` cells after the named `TOP_RUN_INSET`
chrome, which is 4 for the `─ ` prefix plus the ` ─` suffix’s space and rule, corners excluded) and returns
the padded run, so `BoardFrame.render` receives the frame width and inserts no separate truncation, while
`#sortClick` measures with the same helper. The top row reserves a space before the rule only when the
run's trailing visible cell is not the horizontal glyph; a run ending in rules (no path/git) continues
straight into `─╮`, so there is never a blank inside a rule run and text keeps its space before the corner.
Right parts drop from the tail: git first, then path, then the session name last, each as a whole part;
the path's own max-length clamp is the only ellipsis. Left parts drop from the tail unchanged (badge, then `sort`, then the await count, then
the open count). When the split is missing or the divider leaves no room for the run start
(`dividerCol < 2`), the left group fills the single run. In split mode the run leaves a rule cell at the
junction, so `#patchJunctions` paints `┬` there. A click on row 0 inside the surviving `sort` run toggles
through `#toggleSort` exactly like `ctrl-s`, and a dropped or clipped `sort` has no target. A reorder drops
the thread cache and reveals the selected card under the new order, so a thread that moves to the far end
stays on screen instead of looking closed. The bottom row
(`#footerLayout`) owns
`inner` cells: it draws a blank lead, then either the live progress marker (`sending…`, or
`compacting…` while a compaction run is busy, `muted`, left-justified after the lead) or the key
hints as one right-justified run against the blank two-cell tail, with the blank fill to its left;
`BoardFrame` adds the side rules and any shortfall pad. The row always ends `  │`; the separator above
it carries the `┴`, and the plain border below it ends `──╯`, so no hint is ever cut. Below seven
terminal rows the same builder owns the compact border row, where the lead, fill and tail stay rule.
The fitter keeps the hint list's head and
drops whole tail indicators when the container is full; a terminal too narrow for the leading hint
shows a blank row. An idle and a working board draw the same unbroken chrome. The Input pane's compaction overlay (`src/compaction.ts`, `#renderCompactOverlay`) paints the
host `/context` map while a board run is past its 150 ms reveal: the ten host categories allocated onto
used tokens by the host's largest-remainder rule, the free and auto-compact-buffer cells, the host
glyphs and colors, a header with before tokens and elapsed time, and a legend. The scan band is
modelled time only (three cells, 120 ms; reduced motion keeps it static) — never a percentage or an
ETA. The map is one one-shot `buildSessionContextView` snapshot taken by the extension
(`readCompactionMap` in `src/host.ts`) through one cached, guarded dynamic `import()` of the host
context modules, never a static import; a failed load degrades to the status bands (used /
auto-compact buffer / free) and keeps working, so a display feature cannot take the plugin down. The
board never reads the host. On settle it keeps the map for one delete sweep: the committed removal
(`tokensAfter..tokensBefore`, REAL, from `session_compact` → `noteCompactCommit`) erases the tail of
the used run over `COMPACT_DELETE_MS` (700 ms), the leading cell flashing strong, then the committed
`tokensBefore → tokensAfter` result line takes over. Where those dropped cells sit in the map is
MODELLED: the map is a category window in display order (`CONTEXT_CATEGORIES`), while the host
summarizes the oldest message history and keeps the newest `keepRecentTokens` suffix
(`findCutPoint`), so the system prompt, tools, and instructions survive; the board paints the
`after..before` tail of the used run, clamped to the map's own used count. The sweep is time-derived
from the commit stamp (`deleteStartedAt`) and rides the same 66 ms shimmer ticks as the scan; reduced
motion (no shimmer style) shows the result line at once, and a run that never painted the panel
(under the reveal) shows nothing. While the host is summarizing a board run, the map marks the cells
of the categories the real summarize set covers: `session.compacting` (a typed, non-veto customization
hook that fires before the LLM call with the exact `messagesToSummarize + turnPrefixMessages`) is
observed purely — the handler returns nothing, so the host's prompt, context, and message selection
are untouched — and `compactSummarizeCategories` maps those message shapes to `user-messages`,
`assistant-messages`, `assistant-thinking`, `tool-calls`, and `tool-output`. Those cells paint strong
with one moving host-shimmer band on the same 66 ms clock; reduced motion keeps them static. REAL:
the phase and the summarized messages. MODELLED: which map cells represent them (the board's category
window). The window clears at `session_compact` or when the run settles, and a host auto-compaction
never covers Input. A failure
shows its first line and keeps the extension's warning. Keys, paste and Input clicks wait while the overlay covers the pane (`escape` still
leaves the board), and the composer returns byte-identical with its draft and caret. A notice
never draws here, so it hides neither the hints nor the review target. Thread activity lives only
on each card's status row; the shimmer gate (`shimmerWorking` in `src/extension.ts`) arms on `feed.active`
**or** any displayed IRC mirror whose registry run still works — selected or not, because every mirror
carries its own row — or the composer holding a `->` deferred line (`openView.composerShimmer()`,
painted through `#workingText` on the same clock), or a board compaction run still `running` or
inside its delete sweep (the overlay's animation clock); and never
while the host's shared shimmer mode is disabled (`shimmerEnabled()`);
the stored main context's idle oracle (`ctx.isIdle()`, capability guarded) gates only the session's
own `feed.active` line, so it settles a run whose `agent_end` never landed while a working mirror
still arms the timer whatever Main's idle state; `bump` re-arms it. The junction column `dividerCol + 1`
carries the horizontal rule on the top border, which `#patchJunctions` overwrites with `┬` when the
mask lights it (an unlit junction keeps the muted rule, never a gap); the bottom border is one
continuous container, so its row carries no tee and the divider's verticals stop one row above it. The
footer's one row (`#footerLayout`) owns all `inner` cells: a rule lead and a ` ─` tail bracket the
container, the marker row keeps its old left-justified seat after the lead when a send or a compaction
run is in flight, and otherwise the hint run is right-justified against the tail with the rule fill to
its left. The row always ends ` ─╯`, and the border row is continuous, so no hint is ever cut.
`#footerHints()` orders the pane's navigation first (`↑/↓`; Input has no send hint), then
`ctrl-u request update` when a board thread is selected and the seam exists, then actions
(`ctrl-r review & close` only when reviewable — not oversight and no plan review open — then
`ctrl-k compact` when the seam exists, then `ctrl-p plan`, then `ctrl-n new`, each when its seam
exists), then `esc`, then view-only toggles; `#fitFooterHints` keeps the longest whole-indicator
prefix that fits the container, so that head survives and the whole tail drops as units — never a
mid-word cut, and never a second footer row. A terminal too narrow to seat the leading hint shows the
rule only. `#reviewClick` measures the review run inside the drawn row: its drawn start column (from
the right-justified fill) plus the visible offset of the preceding parts and separators, with the same
eligibility gate.
`ctrl-k` asks the board's `compact` dep to compact the session (`void`, so the frame keeps painting);
the extension's own run drives both the footer `compacting…` marker (running or settling, board or
host) and the Input overlay. A press while a send or a run is in flight is a no-op (`#busy`, or
`compactRun()` defined), a failure is the extension's own `ctx.ui.notify` warning, and the plan-form
compact decision shares that same run (recorded answer first, delivery waiting for it).
The board's activity rows repaint on their own contained timer (`SHIMMER_REPAINT_MS = 66`, `armShimmer`): one `ctx.setTimeout` tick
re-arms itself only while the board is open, the host shimmer mode is enabled, and a displayed activity
row is live (`feed.active` while the stored main context is not idle, or any working mirror whatever
its idle state), so a live row animates at ~15 fps with no
host event; the chain stops arming when any condition drops, a tick that finds the gate quiet repaints
once before stopping so the idle frame replaces the last shimmer frame, the board mount's `finally` clears it on
close, and `reload`/`agent_end` re-evaluate it. The 66 ms cadence is unchanged from the old footer line;
the host's own loader redraws at 33 ms, so the board's sweep advances ~2 cells per frame where the
host's advances ~1.

## Operator-facing contract notes

Facts an operator or support reader relied on before the README was split; they have no better home.

- Limits: thread title 120 characters, message 20000 characters, form 20000 characters.
- Subagents never open threads; the board is top-level TUI only and the director relays worker questions.
- A planning decision executes in the current session. A fresh session (native plan-mode `execute`/`save`)
  is not reachable from an extension.
- Only the latest active director form in a thread is rendered; older and answered forms are never
  painted again, so posting a new form is how a stale one is replaced. Switching threads hides the
  previous form and paints the newly selected thread's active form.
- Form grammar is the `ask` tool's: named radio and checkbox groups, `<select>`, text inputs and
  `<textarea>`; `checked`/`selected`/`value` preselect; no buttons, scripts or styles. Radio and checkbox
  groups get an automatic free-text "Other" row. The first named `<form>…</form>` inside a message's text
  is extracted and the surrounding prose stays readable; in the Conversation pane the form block and any
  bare field fragments are removed while the plain prose remains. A form-only `open`/`post` may carry
  empty text.
- Keys go to the visible form even while focus is `"input"`, so typing edits the active form field;
  `Esc` hands the pane back to the composer. Board action keys are matched before that dispatch, so
  `ctrl+k` (the host editor's `editor.deleteToLineEnd` binding) and `ctrl+u`
  (`editor.deleteToLineStart`) run the board action, not the editor motion, in the composer and form
  fields. A reply sent from the composer while the thread's form is still active (after `Esc`)
  carries a note asking the director to revise the form if the input changes a question; the form
  itself stays open. The Conversation pane draws the operator's words first and the note as its own
  notice row.
- A notice row (compaction, `ctrl-u` update request, `ctrl-r` review request, the form-open note) draws
  as a labelled rule `───── ⓘ <text> ─────` in the Conversation pane and in a card summary, never as a
  speaker: no speaker paint, no timestamp, no Markdown. A `ctrl-r` request stores `review requested` in
  the thread while the director still receives the full instruction.
- Runtime notices — a failed send, steer or form submit, an unreadable form, no active form for
  `ctrl-f`, and the sort toggle — draw the same labelled rule at the tail of the target thread's
  Conversation in the `error` token, one at a time, cleared by the next action on that thread or a
  thread switch, and never persisted: a reload drops them. A board-level notice with no thread (no
  active form, the sort toggle) draws in the selected thread, or under ` no open threads` when none is
  selected. `sending…`/`compacting…` stay bottom-border progress markers, not messages.
- A message body drops lines that are only an HTML/XML tag (a pasted `<system-reminder>`, `<vibe-mode>`)
  outside fenced code, so system markup never paints as prose; a fenced example keeps its tags, inline
  tags stay, and a message left with nothing drawable draws no header.
- Tall forms paginate and clip inside the Input pane; keep forms short.
- Large-paste chips are live-only across thread switches (the draft keeps the expanded text). Images,
  predictions and prompt execution are out of scope.
- IRC steering is director-routed: no reply event, no form, no review action, and no persisted drafts.
  The note shows as an `Operator` row in the card, reaches only the director, and is relayed with
  `vibe_send`; the worker never receives the operator's message directly.
- `ctrl-r` only requests a review; closing stays the director's decision and has no timeout.
- `ctrl-k` compacts the session through the board's `compact` seam; the bottom border carries the
  existing `compacting…` marker until the host settles, a second press while it runs is a no-op, and
  the extension reports a failure with one `ViBoard: compaction failed (…).` warning.
- `propose` without `text` posts the existing `local://<slug>-plan.md` as it stands. It refuses while
  any form on the plan thread is unanswered (`error: "form open"`, checked before the plan file is
  written or anything is appended): proposing would replace the operator's question with the review
  form and lose the answer. Its review form offers
  Execute, Compact then execute, Refine (needs feedback) and Save and stop; `save` closes the thread.
- Plan-mode read-only behaviour and the pre-propose gate are prompt-enforced, not host-enforced, and
  scoped to the worker drafting the plan: vibe mode and plan mode are mutually exclusive, so the
  contract lives in the injected prompt while other work continues. The gate is prompt-level because
  omp's per-tool veto (`pi.on("tool_call", …)` returning `block`) cannot tell a plan implementation
  from unrelated work inside a `vibe_spawn` brief; the hard refusals stay ViBoard's own.
- While a plan review is open the bottom hints read `ctrl-f plan review` and hide
  `ctrl-r review & close`; a decision already ends that round.
- Status-line indicators the board can source — token totals, cache reads/writes, active time — are
  appended to the Stream strip (only under a `custom` preset); unsupported ones are skipped, and the
  Input strip carries only the context reading.
- `promptNudgeGap` counts quiet turns: 0 reminds on every turn, 2 on turns 1, 4, 7…
- Settings application timing: layout and most knobs load on the next board open;
  `promptNudgeGap`, `awaitNudge`, `awaitJudgeThreshold`, `sessionRenameSeconds`, `ircMirrorIdleSeconds` and the four deadline knobs apply from
  the next turn.
- Legacy stored settings: `successiveReplyDeadlineMinutes` is read as minutes and multiplied by 60;
  the older `responseDeadlineMinutes` still sets the successive deadline; a stored `draftSaveDelayMs` is
  read as milliseconds. In each case the seconds key wins when both are present.
- `style.yaml` is read when a session loads, so edits land on a new session or an omp restart.
  Malformed values fall back to `DEFAULT_STYLE_SETTINGS`, out-of-range values are clamped
  (`brand.capBoost` 0..1, `glow.cells` 0..12), and unknown keys are ignored.

## Runtime/Tooling Preferences

- Bun is required for tooling: `bun test`, `bun:test` imports, `Bun.file()` in tests, `types: ["bun"]`
  (measured with Bun 1.4.5). Node cannot run the suite. Source code itself uses no Bun or Node APIs.
- No bundle, no emit, no bundler config. `omp.extensions` points at TypeScript source, so never add a
  `dist/` pipeline without changing the manifest too.
- The four host packages are pinned to the exact version the running `omp` bundles, never a caret
  range: `@oh-my-pi/pi-coding-agent`, `@oh-my-pi/pi-tui`, `@oh-my-pi/pi-utils`, `@oh-my-pi/pi-natives`
  (19.4.3 on 2026-12-03, matching `omp --version`). omp is a rolling auto-updating release, so the running host
  is the authority for behaviour: refresh before any host-facing work with `bun run refresh-host`
  (it reads the real `omp --version` — the script strips `node_modules/.bin` from PATH, because a bun
  script would otherwise run the dev-dependency `omp` binary — and re-pins all four), then `bun install`
  and `bun run check`. Never depend on host-private structure without one named place, a comment, and a
  test that fails when the host changes — the `viboard` canvas role in `src/tui/board-node.ts` (painter
  and widget keyed by role, since the host's canvas adapter paints no hits) is the pinned example. The
  host's `ui/*` and `modes/*` source modules are not loadable from an extension when they pull
  `pi-natives` or `pi-agent-core`, so the board vendors the helpers it needs (`src/tui/accent.ts`,
  the billing/context formatters in `src/tui/format.ts`, `wrapBeside` in `src/tui/form.ts`) and
  imports only modules that load
  (`config/*`, `tools/html-form/*`, `task/session-observer-registry`,
  `modes/view-model/overlays/*`, `utils/render-utils`). Verify an export in the bundled surface, not
  just the source tree: the running `omp` serves a fixed virtual-module registry
  (`omp-legacy-pi-bundled:`), so a name can be in the pinned package's source and still fail at load —
  19.4.2 dropped `wrapBeside` from `text/width` in both, and the dev gate only saw it after
  `refresh-host` (the typecheck then fails; the load probe `omp -p --extension ./src/extension.ts`
  fails at startup). Source imports deep, unversioned subpaths
  (`@oh-my-pi/pi-tui/term/*`, `@oh-my-pi/pi-tui/text/*`, `@oh-my-pi/pi-coding-agent/modes/settings`,
  `.../utils/token-rate`, `.../extensibility/plugins/loader`, `@oh-my-pi/pi-utils/dirs`), so refresh all
  four together. `@oh-my-pi/pi-agent-core` is host-provided only, never imported here.
- No runtime dependencies, no `peerDependencies`, no `engines`, no `packageManager`, no lint or
  formatter config. The board owns its editor and form: the host's composer and HTML-form dialog
  classes are not exported, so `src/tui/editor.ts` drives the host's `<editor>` node and field widget,
  and `src/tui/form.ts` draws the host's `parseHtmlForm` AST itself. Vim mode, spelling and the
  IME-safe caret stay read (and visible) but inert; magic keywords complete on `tab`, a large paste
  (over 1000 characters or 10 lines) draws as one chip row while the draft and the sent text stay
  whole, and `ctrl+z` is undo (the host widget binds `editor.undo` to `ctrl+-`/`ctrl+_`; the board maps
  `ctrl+z`). The composer popup completes `@` files and `/` commands above the composer: the host's
  `CombinedAutocompleteProvider` is not an importable surface in compiled omp (absent from the
  bundled registry; its `pi-natives` import fails under the extension graph's `?mtime` paths), so
  `composerAutocomplete` implements the same contract over the host's native `fuzzyFind`, plus
  `readdirSync` for a directory listing. `src/tui/form.ts` inlines the host's `boxRows` for the same
  reason (`ui/styles/panels/common` is not bundled), and vendors `wrapBeside`, which 19.4.2 removed
  from `text/width`.

## Testing & QA

- Board assertions belong after `command.handler`/`tool.execute` returns, never inside an `actions` callback, because an error thrown there is swallowed by the mount's catch; the file-level `openedSetups` afterEach rethrows any captured action error as a test failure.
- Framework: `bun:test` (`describe` / `test` / `expect`; `vi` fake timers in `test/board-view.test.ts`, the
  extension's deadline describe, the Oversight prose mirror and advisor notes describes, and the stream
  pane's rate tests, the only groups using `beforeEach`/`afterEach`).
  15 files, 915 tests, 8471 `expect()` calls, 0 failures, measured 2026-12-04 after the blank bottom row
  (the row pads with spaces around the marker and hints, the compact border keeps its rules), after the near-duplicate
  mirror rule (the quoted post/mirror pair collapses at 0.932, a shared-opening follow-up at 0.25
  stays, and a short pair only collapses exactly), after the vendored
  `wrapBeside` (19.4.2 dropped it from `text/width`, so the import failed at load under the real host),
  after the form header's blank-text count (an empty field is not answered, a prefilled one is), after the summarize
  shimmer (the real `session.compacting` set marks its category cells, reduced motion static), after
  the compaction delete sweep (the committed removal erases the map tail before the result line,
  reduced motion static), after the right-justified footer run (one row at every width, the whole tail
  drops in priority order, the bottom border is continuous with no junction tee, and the review rect
  follows the drawn run), after the tab hints
  moved into the navigation head, the plan review form shrank to its four decisions (host runs never cover Input),
  after the queued-row
  styling, the Advisor red speaker name and the timer (the omp 19.2.1 TUI port: the `viboard` canvas node, `EditorModel`, `BoardForm`, `Viewport`, `RowStack`/`ColumnSplit`, the
  vendored accent and billing helpers, the dropped mouse knob), the countdown clock (a board deadline or
  a parked mirror ticks once a second and repaints, no countdown arms no timer, the tick never
  postpones the deadline nudge), the `frame.focus` mask, the form's own chrome under both frame
  passes (the panel's corners, rules and verticals in `borderMuted`, the active block in `accent`, no
  default-foreground cell inside the panel, and `frame.focus: off` leaving those paints while the outer
  border still ramps), the form's text wrapping (a long question drawn inside a plain-edged block with
  every word at 85 and 120, an option and a select continuation hanging under their label, every panel
  row filling the pane with its right border in one column, and a short question staying on the edge),
  the compact decision's recorded-first ordering (a stalled compaction leaves the
  reply row already logged before the stall resolves, a throwing one still leaves the reply and warns,
  and the normal path puts the Compaction row behind the answer), the compaction overlay (the reveal
  gate, the host map legend and status-band fallback, keys and paste ignored while it covers Input,
  the draft and caret restored, a failed run's error line, and the panes unmoved at 85 and 120), the board's
  own mouse-capture borrow,
  the restored composer popup, after the runtime notices,
  after the notice rows and the markup strip, after the await nudge
  and the frame's `K await` count, after the plan close loop,
  after the open-form propose refusal (a plan thread with an unanswered question form refuses
  `propose` with `error: "form open"` before writing the plan file or appending anything, the
  answer lets the propose land, an open form arms no deadline and the answer re-arms it, and the
  plan prompt and gate carry the open-form duty),
  after the plan gate record (a marked run's first `edit`/`write` against an unapproved plan lands one
  notice row, read-only tools and approved plans record none, and a reload drops the watcher),
  detecting the host panel chrome and drawing its key-hint row, after operator input moving
  to plain user messages (deadline nudges and `ctrl-u` requests still asides), after queued operator
  input and the strip re-layout (the wait and turn-end flush with oversight first, a deferred prompt
  queueing while idle or during a wait and shipping at the turn end, head vs newest recall per
  thread, a failed recall append still recalling, a reply on a thread with an open form held past
  the wait and the turn end and shipping behind its form answer, another thread's reply still
  flushing, a form answer during a wait going at once, a form answer joining the front ahead of an
  oversight item, a recalled reply clearing its row and a held one keeping it, and a closed thread
  releasing the hold,
  the Stream strip's `t/s` segment with its
  extras → form → model ladder, and the Input strip's held-input indicator at 85/120/160), the
  selected-card gutter (the `▌` bar on four content rows and never the trailing blank, the title's text
  at column 2 in both states, the summary and status rows at a fixed four-cell hanging indent in both
  states — four spaces when unselected, the bar plus three spaces when selected — so the word clips at
  the same width while the row still fills the card, the
  muted soft echo once the board or the Threads pane loses focus, the muted unselected subject, the
  lifted static status word beside an unchanged live shimmer, the summary rows wrapping four cells
  narrower so the bar and its spaces never overflow the card, and full-width frames at 85/120/160
  columns in the unicode and ascii presets),
  the per-message prose flush (a mid-turn `message_end` mirrors into Oversight before `agent_end`, the open
  board holds the row, the `agent_end` backstop adds no second row, a missed `agent_end` keeps its
  paragraph, an identical paragraph repeated in one turn collapses to one row, and the acknowledgment
  reminder names the post path),
  the bidirectional prose dedupe (a post of already-mirrored text with no form to Oversight makes no
  second row and still returns the post result, a post carrying a form always appends with the form
  active, the same text posted to a topic thread appends there, and different text posted to Oversight
  still appends),
  the advisor mirror (a main-session `advisor` custom message appends one `Advisor` row to Oversight
  carrying the rank word and note, no Oversight thread or an empty format appends nothing, a failed
  append logs once, an advisor row moves neither the card summary nor its deadline anchor, and a
  worker's note lands in its IRC card without retitling or mirroring the raw XML; the state suite pins
  the event replay, the closed-thread skip, `lastReplyMessage` and the card's waiting word, the form
  skip, and the formatter's rank words, source and `T-n`),
  the whole-card reveal (keyboard and wheel past the fold bring the last card's title, status row and
  trailing blank on screen without a snap-back, and a card cut off by the fold is revealed whole once
  it is clicked),
  the dark scrollbar pair (thumb #333333 from a tinted `borderMuted`, track #212121, content columns
  untouched, light and unclassifiable themes byte-identical, and a theme swap repainting the cell),
  the mouse-interactive scrollbars (a thumb drag reaches both ends of Conversation at 85 and 120
  columns and of Stream and Threads at 120, a track press pages without grabbing, a release ends the
  grab, and wheel, a card click one cell beside the bar and the divider drags keep their precedence),
  the session accent (frame rules ramped bright to quiet — a dark theme ends on an untinted neutral gray from
  `borderMuted`'s luma, light keeps the tinted blend, and a dark theme without `borderMuted` ends on
  `#3a3a3a` — accent junction tees, accented session name and
  context used-run bands, byte-identical output when the setting is off, the session unnamed, or the
  theme lacks accent inputs), the fenced structured yield, the top-border session name (the border carries path, git, then the name, dropping git first, then path,
  then the name, and the name survives while both drop) and the Stream strip's rate segment (the live
  `─┤ … t/s ├─` sits at the right edge after the model with one blank cell before the rule fill and one
  rule cell before the segment, the body drops
  preset extras then the form marker then truncates the model at 12 cells or drops it, and an idle
  stream draws no segment), the
  live rate's own span (a buffered reply reads its billed output over the message's `timestamp` →
  `timestamp + duration` rather than the delivery window, a turn that begins and waits adds no modelled
  rate, `agent_end` leaves an open generation out of the meter, and an IRC mirror's burst closes on the
  same message span), the
  Stream strip's per-thread model/level indicator (a selected IRC mirror shows its own model and
  thinking-level glyph on the first render and across up/down selection, and a mirror whose handle is
  gone blanks model, level and context while path and session name stay), the
  activity-line idle-oracle gate (a stale run flag with the host reporting idle renders `idle` on the
  Oversight card and stops the shimmer, while the same setup with a running host keeps the intent
  sentence and animates), the
  reply-deadline idle-oracle gate, the color-coded card
  template (per-kind TYPE tokens and per-segment colors, countdowns without brackets, lifted money green,
  the 32-character IRC subject cap, and the subject → countdown → spend → flavor → name → type → id
  drop ladder) and after the IRC session-name
  fix (a card and its worker rows show the run id as the session name with the agent label beside it, a
  label equal to the name draws once, a blank session name degrades to the agent label, and a later turn's
  start rewrites both names so a card opened under the old display-name wiring heals) and after the Oversight prose
  mirror (two assistant messages in one turn land as ordered Oversight director rows with timestamps, a
  same-turn paragraph is visible in Oversight before `agent_end`, the open board repaints onto it
  mid-turn, the `agent_end` backstop adds no second row, a missed `agent_end` loses nothing when the
  next run starts, an identical paragraph repeated in one turn collapses to one row, a
  same-turn tool `post` of the same text dedupes them, tool-only or empty prose appends nothing, a board
  without an Oversight thread appends nothing and logs nothing, mirrored rows arm no deadline after
  `agent_end`, and a subagent `message_end` or `agent_end` appends nothing), the compaction notice (one labelled
  `Compaction` row lands in every open topic, plan, and Oversight thread with the long or short token
  text, a closed thread and an IRC mirror gain none, a subagent session and a non-finite
  `tokensBefore` append nothing, a failed append logs once and the other threads still get rows, the
  row survives replay, arms no deadline after `agent_end`, never changes a topic card's waiting word
  when it sits on top, and a mid-turn compaction never moves an answered thread's anchor (the
  successive reminder still lands at the operator reply's deadline) while a thread the operator never
  replied in arms nothing, and draws as a labelled rule at 85/120/160 columns with no speaker paint,
  degrading to a bare truncated label on a narrow pane), the notice rows (update and review requests
  show their short words with no `Operator` header, a reply sent from the composer while the thread's
  form is still active (after `Esc` leaves the form) keeps the
  instruction out of the body and draws it as its own row, and `summaryText` returns a notice's text
  with no speaker prefix), the form-layout
rule (a topic or plan form never moves the Conversation/Input boundary, pages inside the normal Input
pane with its page indicator, PgUp/PgDn and the wheel, the wheel scrolls the body three rows a notch with
the frame pinned and both ends clamped, the cursor stays put and a keystroke re-anchors, PageDown
persists across a frame, renders correctly on a board mounted with an active form, and a form fills the
Input pane body whether it is taller than the old cap or shorter than the pane, its top border on the
first body row and its bottom border on the last body row above the pane's trailing blank), the form's
`Other` selection (the cursor stepping onto a radio's `Other` row or a click landing there only moves
into its editor, the row checks itself only while its typed text is non-empty and its typed text is the
submitted value, clearing the text unchecks it so an empty group submits nothing, picking another radio
option clears that text, and a checkbox group's non-empty `Other` text checks its row and joins the
submitted array while blank text unchecks it) and the settled-thread
 deadline gate (a director post's backstop dies with its turn: the stamp rule and the host idle oracle
 both withhold it, so idle time, a missed `agent_end`, and unrelated later turns leave a settled thread silent), the four-row cards (a status row per kind — Oversight activity and
 `idle`, IRC worker activity and `idle`, the three plan stages, topic waiting words — clipped but never
 wrapped at 85 and 120 columns, with the five-row `cardIndexAt`, selection and scroll stride, and a
 selected card's `accent` `▌` gutter down its four content rows that softens to `muted` when the board
 or the Threads pane is not focused, never touching its trailing blank row, with the selected subject
 lifted to `text` and unselected subjects muted, and plain summary rows — line-start heading, quote
 and list markers stripped while a prose `a - b` and `C# 12` keep their characters, inline emphasis,
 code and link markup stripped, `snake_case` and a lone `*` surviving, an all-markup body
 falling back to its raw text, and a markdown director post plain on the card while the Conversation
 still receives the markdown), the card
 shimmer gate (an unselected working mirror arms the 66 ms timer, an idle Main still animates that
 mirror, a disabled host shimmer mode keeps it off while the text still renders, and the host idle
 oracle stops only the session's own stale run flag), the mirror activity line (every
 mirror card's own run activity, never the session's), speaker name colors (fixed Director gold,
 Operator blue and Advisor red gradients pinned at their first and last letter SGRs, the three palettes
 sharing no color, unchanged by a theme token swap or a warning/error retint, with a single-color
 fallback when the theme cannot resolve hexes, marker
 attribution, settle deltas, Oversight total, in-flight overlay not persisted, resume, 120/85-column
 titles), the plan gate (every open plan thread named with its stage duty — drafting not proposed, review
 not implementable, approved implement then close — the one-shot decision acknowledgment naming the
 close, and a plan deadline that names its stage) and
 the removed Stream cost, kind-grouped thread
order (`activity` default, `ctrl-s` toggle, a reorder on a short overflowing list keeping the selection and
revealing the selected card's whole range while its notice lands in the conversation, per-kind TYPE tokens), the titleless Threads, Stream, Conversation and Input
panes (first row is content; Input's first line starts one cell in with the accent `❯` pip and no context, Conversation's at its first message), the pane inset (at 85 and 120 columns every Conversation, Input and Stream content row starts on a blank cell with its text one cell in; Input also ends on a blank, while Conversation and Stream put a blank cell before their scrollbar in the pane's last column against the right frame, Threads rows keep their card gutter and gain none, the form panel's box edges sit one cell in from the divider and the frame while the compact busy line centers in the inset body, and the border, strips and junctions are untouched), the context reading flush at the strip's first cell before the session name (gauge from a 15-cell share up to the 40-cell cap: 27/33/38/38 at 85/94/120/160 with that name; embedded labels, preset speculation/compaction ticks, no-boundary and narrow-fallback cases in all three symbol presets), the strip's fill running on as rule straight from the gauge to the queue segment (or the right frame) with no blank cell at 85 and 120, each armed thread card's plain `mm:ss` right after its `[t#]` id (per-thread values differ, unarmed threads and running IRC mirrors draw none, a parked mirror shows its remaining TTL, a narrow card drops it whole, never a partial, 85/120-column widths stay exact), the top border dropping git then path with no countdown, the session name surviving while the reading drops, `off` and no-reading cases, configured extras after the name, the preset prompt pip (unicode `❯`, nerd chevron, ascii `>`), the top border ending ` ─╮`, the bottom row ending ` ─│` and the plain border ending `──╯` after reserving the space and rule against the corner, the three-row bottom chrome at 85 and 120 columns (separator `┴` at the divider, a continuous bottom row, a plain border), the tiny-height compact fallback (2/4/6 rows keep the footer in the border, 7 flips to full chrome), the two-segment top border whose left group takes one breathing cell before the rule fill (flush at 85, where it exactly fills the column) and whose right segment starts one rule cell right of the `┬` junction and carries path then git (git drops first, then path, no selected-thread title), the frame's
`sort <mode>` carrier and its click target measured on the drawn run (dropped from the left segment's tail before the counts, no stale target when the segment is dropped or truncated), `┬` painted in split mode, the tiny-frame left-group fallback, the idle bottom row's unbroken rule fill at 120 and 85 columns, the one right-justified footer run
(focus hints and actions as one right-justified run ending at the ` ─` tail, the whole tail dropped by priority at 85 and 120 columns with all seams, the separator carrying the only tee and the plain border below the hint row, the review hint clickable on the drawn run and inert on the separator, bottom-row rule cells and border, and the block staying one row across focus changes), the runtime notice rows
(a failed send draws an `error` labelled rule at the conversation tail at 85/120/160 columns with the border
hints intact, a long error truncates with an ellipsis, a notice stays in its own thread and a switch clears it,
a successful send clears it, and a board-level notice with no thread sits under ` no open threads`), the rate living on the
Stream strip's right edge after the model (absent when idle; the Input strip's held-input indicator sits at
its own right edge, hidden when the queue is empty), the
activity-backed status row (the host's tool intent on the Oversight card, the `Working…` fallback,
`idle` once the turn ends or the host reports idle under a stale run flag) shimmering through the host palette while the bottom border stays a rule
run (one contained 66 ms timer), the fixed `VIBE_TOOLSET_TOOLS` list behind both the host-sentence rewrite and
the per-turn note, the per-turn `VIBE_PEER_NOTE` that lets a brief permit peer questions over the IRC bus
with the answer surfacing through the asker's turn result, the symbol preset reaching both the frame and the strip live (ascii `+`/`-`/`|`
junctions, per-preset advisor and effort symbols, a preset change after the board opened), the compact
effort glyph in front of the model (tail form when `compactThinkingLevel` is off), a reply keeping
the earlier stream (`turnBegin`), selecting a thread snapping its conversation to the newest message with
a scrolled-up viewport left alone by streaming, the host editor's word deletes (`ctrl-backspace`, no
interception), post-replay oversight promotion, the permanent
oversight thread (pinned, warning `OVERSIGHT` token over a text-colored subject, and review & close refused end to end — no hint, no click target,
`ctrl-r` posts nothing), and the
replayed legacy pin retitled `General`; also after the hidden-custom skip and the tag-only-line strip (a
`display: false` custom message appends nothing and never retitles, `display` absent or `true` still
mirrors as `Director`, bare `<system-reminder>` lines drop outside fences while a fenced example keeps
its tags, and a markup-only post draws no header); also after director-routed IRC steering, the IRC settle-frame fix, the bar-run form click fix, and the
successive deadline defaulting to `turn`; also covers the selected IRC mirror switching the Stream pane to
that worker's own feed and rate (an empty feed reads `no output yet`) while the Stream strip's model and
thinking-level glyph follow the selected thread (the worker's own on a first render and across up/down
selection, a mirror with no facts blanking model, level and context while path and session name stay),
the context gauge coming from those same facts (cost is never drawn), the worker stream rendering the same `toolResult` tails as
the director pane
(` · 3 lines`, ` · ✗ exit 1`) with only a successful yield as a conversation row (a string as prose, a structured payload as a fenced `json` code block), the advisor icon on the
model segment (present with advisors configured, absent otherwise), the `● ask form` / `● plan review` strip segments, the rate after the model on the Stream strip's right edge (preset extras, then the form marker, then the model truncated at 12 cells or dropped), the held-input indicator on the Input strip, the model's thinking-level
word (`model · high`, `model · off`, host `⟳ auto` form, `showThinkingLevel` gate), the context form ladder, session renaming (`sessionRenameSeconds`, one side turn on
the session's own model written through `pi.setSessionName`, checked at every `turn_end` and at
`agent_end` so a continuously working session still refreshes, interval restarted only by a landed
rename, empty or failing side turn retried next turn with one warn, board repaint after the write), IRC mirror expiry (`ircMirrorIdleSeconds`
clock started by the yield, the 1s countdown tick that repaints a card's `mm:ss` at rest, a running run kept by the `keep` callback, fresh card after expiry), the two reply deadlines (nudge timer vs turn block),
the deadline timer bound to its arming context behind a generation guard (reloads and a second
event context between arm and fire still send exactly one aside, the hard backstop fires once,
a superseded callback is inert, and a normal 30s nudge still fires),
the deadline gate on opened threads (no deadline until the first operator reply), the undecided-plan close
refusal (`error: "undecided"`, also ignored on replay), plan-from-text propose,
the plan split (`planJudge` true plus a side-turn stub closes the parent, opens `t2`/`t3` at drafting
with their scope rows, posts no review form or role, and returns the split result; a disagreeing,
throwing, absent, throwing-side-turn, or invalid-JSON split, and a child slug colliding with an
existing `planPath`, all fall back to the single review; a split append failure returns
`error: "append failed"`, leaves the board and its sequence untouched, and a retry still starts at
`t2`; the domain event round-trips, validates 2–6 parts, refuses a non-plan parent or an existing
child id, advances `seq`, and replays as a no-op; `parsePlanParts` reads fenced and prose-wrapped JSON
and rejects counts and bad fields; `formatSplitResult` names every child and the IRC design-note
exception),
the plan revision window, delegation note, form-click native events, plan-current-turn, IRC
`[t#] IRC <session name> <agent label> <subject>` titles (allocated board ids, steering by card id,
briefing interim, the flavor label dropped when it equals the name or is absent, no `displayName` read on the
lifecycle path, a later turn's start healing both names, a card and worker rows over a run id that differs
from the label, a 32-visible-character subject cap, a narrow card dropping spend before the fixed name and flavor, one model naming turn on success and one
warn on failure), the reserved blank row at the bottom of every pane, the cross-cell drag
moving both splits, the widget without the unread
segment, 70% Threads default, half vertical glow, form software-cursor changes, and the thread-list
scroll fix (keyboard selection past the fold scrolls the list and keeps the selected card visible,
the wheel stepping selection and scrolling with no snap-back on the next render, `pgup`/`pgdn`/
`home`/`end` acting on the focused pane's view and clamping at both ends, conversation paging
unchanged, and the conversation wheel leaving the list untouched), the formless question guard (a
question on any prose line of an `open`/`post` with no `html` fails with `QUESTION_FORM_ERROR` and
`error: "form required"` and appends nothing, while a post carrying a form or a plain statement still
lands). No `bunfig.toml`, no
preload, no snapshots; each other test builds its own state.
- Layout: `test/<module>.test.ts` mirrors `src/<module>.ts`. Add new behavior tests to the matching file;
`test/status.test.ts` covers strip settings resolution and formatting, `test/style.test.ts` the style file
parser and clamping, `test/plan.test.ts` the plan copy, choice form, and split prompt/parse/result,
`test/host.test.ts` the agent roster, the judge-role probe, the compaction map, and the mouse borrow, and
`test/irc.test.ts` the runtime mirror's lifecycle, labels, caps, and unsubscribe paths.
- Board tests drive the real `BoardView` headlessly: fake `BoardViewDeps` (`host` with
  `terminal.rows`/`terminal.columns` and `requestRender`), `fakeTheme()`/`hostMarkdown` from
  `test/helpers/tui.ts`, then `view.render(120)` and `view.handleInput()`. No global theme is involved:
  the board paints through its own `staticEnvironment` over `deps.theme`. Frame scrapers assume row 0 is
  the border and row 1 the header with a single `│`.
- Extension tests use hand-written `ExtensionAPI`/`ExtensionContext` fakes (`fakePi`, `fakeCtx`,
  `zodStub`, `sendGate`) and mount the real `BoardView` through `ui.custom`. Adding a host API call means
  extending those fakes. `setup()` defaults the `style` seam to `DEFAULT_STYLE_SETTINGS`, so the suite
  never shells out to read `style.yaml`.
- Determinism: pass explicit clocks (`buildOpenEvent(..., at)`, `feed.snapshot(now)`); the draft
  debounce is the only `vi.useFakeTimers()` test. Drain microtasks with
  `for (...) await Promise.resolve()` instead of sleeping. Threads opened in the same millisecond sort
  by id, so select defensively when ids tie.
- Contracts worth knowing before editing output: the single-line widget
  (`ViBoard · 1 thread · 0 plans · 1 waiting · /viboard to open`, no thread titles or form markers;
  `waiting` counts open forms the director is blocked on;
  heading brand-gradient when the theme resolves colors), the condensed stream tool row
  (`▸ read src/state.ts`, one `dim` line, ` · 3 lines` or ` · ✗ exit 1` result tail), the
  `formatList`/`formatReadThread`/`formatFormAnswer` strings, `Director`/`Operator` labels (never
  `director`/`operator` or the old `Agent`/`You`) so IRC conversations label rows `Director`/`<session name>` (the run id, never the agent label) and show a worker's tool calls only in that run's
Stream pane (one dim `▸ read src/auth.ts` row with its result tail), never as conversation rows; speaker paint is
`Director` a fixed gold gradient `#ffd75e`→`#c9962b`, `Operator` a fixed blue gradient `#8fd3ff`→`#2f6fd0`,
`Advisor` a fixed red gradient `#ff8f8f`→`#c02b2b` (each gated on the theme's own `accent`/`border`,
`customMessageLabel`/`accent` and `warning`/`error` hexes resolving, and falling back to a single `accent` /
`user-message` / `warning` token when they do not), every other name a stable session-accent hue derived from the name, timestamp muted, a notice row taking no speaker path at all (a `dim` rule and a `muted` label from `theme.symbols.symbol("status.info")` / `boxRound.horizontal`, the label in `error` for a runtime notice), the `▸` selection
  marker, the per-kind TYPE tokens (topic `TOPIC` `customMessageLabel`, plan `PLAN` `accent`, IRC `IRC`
  `success`, oversight `OVERSIGHT` `warning`) over a `text`-colored subject, the muted
  `mm:ss`, the lifted-money-green spend, the dotted-free single-space separation, and the `starting…` summary for an empty mirror,
  the frame's `sort created` / `sort activity` segment (the only carrier of the mode; every pane has
  no title row), the `ctrl-s sort` threads-focus hint, and the
  `[t#] IRC <session name> <agent label> <subject>` card title (`<session name>` is the run id the
  lifecycle `started` frame carries, painted `statusLineModel`; `<agent label>` is that frame's `agent`
  (`task`, `sonic`), drawn as the `dim` flavor and dropped
  when absent or equal to the name; subject starts `starting…`, the briefing's first line becomes an interim
  subject within the stored 120 cap, the card shows at most 32 visible characters of it with an ellipsis,
  and one model naming callback may replace it once) with its
  `Steer this worker (via the director)` Input placeholder (Input is titleless; while input is held and
  the composer is empty it reads `enter recalls the next queued prompt`), the `enter or type to steer` threads-focus hint,
  the `[oversight]` list tag and `, oversight` read header, the
  `K await` counts open threads whose next move is the operator's beside `N open` in the top border,
  the top border's right segment carrying path then git (git drops first, then path; no selected-thread
  title), starting one rule cell right of the `┬` junction, ending with the reserved `─╮` (a space before
  that rule only after displayed text), its separator glyph from `statusLine.separator`
  (plus the `👥 N` subagent badge) and no key hints there, the plan card's `PLAN` type token (the stage lives only on its status row), the plan-from-`text` propose contract
  (`propose` writes `local://<slug>-plan.md`; `formatPlanOpenResult`/`formatProposeResult` say so),
  the `┬ ├ ┤ ┴` junctions with the accent-to-muted glow (six cells horizontally, three vertically by default,
  the separator's `┴` glowing upward only) and the
  `┼` cross where both strips share a row, the Stream strip order (`● ask form` /
  `● plan review`, model with the compact effort glyph in front (`◒ m`, the host default) or the thinking-level word after a `dim` separator when `compactThinkingLevel` is off (`m · ◒ high`, `m · ◒ off`), and the advisor icon `m 👁` when configured; cost is never drawn, no context, no rate here),
Input strip (`session_name` with the Context-Reactive Line before it; path/git moved to the top border) and separator glyph,
and the Input first line's accent `❯` prompt pip from `theme.symbols.symbol("nav.cursor")` with no context,
then the composer text (the strip's gauge uses `embedded` labels `42%` / `200K`, `borderAccent` used run,
`border` remainder, `context.speculation` / `context.compaction` ticks at host cells;
`percentage`/`annotated`/`off` modes; below 8 cells plain `42.0%/200K`, then `42.0%`, then none),
the bottom row's one right-justified hint run
  under Input carrying focus hints and actions (`ctrl-u request update` for a board thread with the seam,
  `ctrl-r review & close` only reviewable, `ctrl-k compact` when the seam exists, `ctrl-p plan`,
  `ctrl-n new`; Tab rides in the navigation head — `tab pane` after the arrows (first for input focus),
  `tab fields` after `↑/↓ move`;
  every drawn indicator whole with the tail dropped as whole units by priority at 85 and 120
  columns with all seams, the rule fill to its left, no junction tee on the hint row, the review
  click landing on the drawn run, the block keeping one row across focuses, and the reserved ` ─│`
  space+rule tail before the frame),
  the ctrl-k compaction (`ctrl-k compact` offered only with the seam and after review, one seam call per
  press, a second press while pending inert, the `compacting…` marker until the promise settles, and
  through the mounted board one call, a throwing seam warning once and clearing the marker), the Input
  strip's live `t/s` segment at its right edge
  (absent when idle), the Input strip's held-input indicator (`─┤ 1 oversight  3 queued ├─`, each count
  hidden at zero, the whole segment hidden when the queue is empty) beside the context reading, and
  the left segment's pure rule
  run while no marker shows; the rule runs
  unbroken under a pane's scrollbar column,
  40/60 column split, an input pane with no border or title, and the
  `Conversation size: W character columns × H visible rows` hint returned by `open` and `post` (`H` is one larger than before the title row was removed), and the
  `Vibe toolset note:` block rides every vibe turn naming the fixed vibe tool list, its sibling
  `Vibe delegation:` block that sends reading work to `vibe_spawn`, the `Vibe deadline:` block naming overdue
  threads as `t1 "Title" (waiting 14m)`, and the one-shot `Vibe await note:` when the last turn asked in
  prose without a successful `viboard` call (`awaitNudge`), decided by the `judge` role's 0..100 hunger
  score at `awaitJudgeThreshold` when that role is configured and by the phrase heuristic otherwise.
- Known gaps (no direct assertions): `stamp`; `message_start`, `message_update`, `session_branch`, `session_tree`; `loadRawSettings`
  and `readComposerSettings`; non-40-row terminals; real `@file` completion.
- Gate before yielding: `bun run check` (typecheck plus suite). Nothing else enforces style or tests.
