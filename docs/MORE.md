# More

The long version of the operator manual: settings, appearance, troubleshooting, how it works, and development. Back to the [README](../README.md).

## Make It Yours

Set these in `/settings` → Plugins → omp-viboard, or from the shell:

```sh
omp plugin config set omp-viboard <knob> <value>
omp plugin config get omp-viboard <knob>
```

### Layout and Thread Order

| Setting | Default | Description |
| --- | ---: | --- |
| `leftColumnPercent` | 34 | Left column width baseline, percent (20–80). |
| `threadsPercent` | 67 | Threads' share of the left column baseline; Stream takes the rest (20–80). |
| `conversationPercent` | 67 | Conversation's share of the right column baseline; Input takes the rest (20–80). |
| `threadSort` | `activity` | `activity`: newest first within each kind. `created`: oldest first. |

The three percentages are the board-open baseline for every thread without a saved shape and for a
double-click frame reset. Each thread remembers its own divider drags across thread switches,
closing the board, and reloads, stored on the current session branch as `omp-viboard-pane-shape`
entries; older builds ignore them. All Worker mirror cards share one saved shape. Double-clicking
any pane frame (outer border, divider, strip rule, or separator) resets the current thread's shape —
or the shared mirror shape — to this baseline without touching other threads. The reset clears the
override, so a later settings change applies to that thread again.

### Reminders and deadlines

| Setting | Default | Description |
| --- | ---: | --- |
| `promptNudgeGap` | 0 | Quiet turns between reminders. `0` every turn; `2` on turns 1, 4, 7… |
| `awaitNudge` | `true` | Remind when the director asked in prose without the board. |
| `telegraphicNudge` | `true` | Telegraphic compression: explain a long message or plan in plain prose. |
| `awaitJudgeThreshold` | 70 | With `judge`, the 0–100 score that fires the await reminder. |
| `initialReplyDeadlineSeconds` | 30 | Seconds for the first response after your first reply. `0` disables. |
| `initialReplyDeadlineMode` | `nudge` | `nudge`: during the turn. `turn`: next boundary. |
| `successiveReplyDeadlineSeconds` | 300 | Seconds between later reminders. `0` disables. |
| `successiveReplyDeadlineMode` | `turn` | Later reminders: `nudge` during the turn or `turn` at the boundary. |
| `hardUpdateDeadlineSeconds` | 600 | Maximum silence before a reminder, even in `turn` mode. `0` disables. |

The await reminder tells the director to ask in the owning thread. Without `judge`, a heuristic
checks the last prose line for `?` or an ask phrase. With `judge`, its score measures whether the
turn stopped and waited. The four hunger levels score 0, 33, 67, and 100, so the default 70 admits
only a stop. Every numeric score on a non-board turn records a visibility-only `Decision` row
(`Does this reply stop for Operator input (70%)? Yes|No (<score>%)`) in `General`, below
`awaitJudgeThreshold` included; only scores at or above the threshold fire the reminder. A timeout
falls back to the heuristic. `awaitNudge: false` disables it.

`telegraphicNudge` covers long messages: with the `judge` role configured, when a long message or
plan near the length cap reads as compressed notes, the next prompt once asks the director to
explain it in plain prose on a topic. Its `Decision` row reads
`Does this message read as compressed notes (60%)? Yes|No (<score>%)`. `telegraphicNudge: false`
disables it.

When the director asks to close a thread, the board posts a close form with two choices: **Close
the thread** and **Keep it open**. The thread stays open until you pick Close; Keep it open records
your answer and leaves the thread as it is. A plan review's Save and stop is your own decision and
closes directly, with no second form.

`Ctrl-R` (or clicking its painted footer hint) asks the director to review the thread and close it
if settled. That review request counts
as your agreement to close: if the director agrees, `viboard_close` closes the thread directly, even
while another form is open or a close request is pending. If the director does not agree, nothing
closes; they post the remaining question instead. A later ordinary reply or form answer replaces
the pending review request, so the director then needs your confirmation on the close form. If you
have any queued input on the thread that the director has not received yet — including a queued
Keep it open or Close answer — `viboard_close` refuses `pending` until that input commits; the
queued answer then wins.

Closing a thread clears its reminders: the rest of that turn no longer acknowledges it, its deadline
stops counting, and a reply held for delivery is refused with an error notice naming the thread
instead of being sent without a row.

`Ctrl-T` (or its footer hint) toggles the selected board thread's automatic update countdown. Off
hides its countdown and
suppresses nudges, turn-mode blocks, and the hard backstop for that thread only; on re-arms the normal
rules from its last reply. If the thread is a settled Director reply (including a restarted Oversight
thread whose last row is mirrored Director prose), unmuting starts a fresh initial wait from that
keypress when it came after the last Director post, and stays on until muted again (or the thread
closes): every later Director post re-anchors the wait at that post with the successive cadence, in
`nudge` mode so the countdown stays visible. Session notices (compaction, gate, error, Budget) and
advisor notes never count as the last reply, so they neither settle the thread nor stop its countdown.
Unmuting a thread that still has no eligible wait (no operator reply, an open form, an exhausted
budget) says no countdown is due instead of claiming one started. The choice is stored as a thread
event, so a reload keeps it. Worker cards ignore the key; plan and Oversight threads accept it.

### Retention

| Setting | Default | Description |
| --- | ---: | --- |
| `closedThreadRetentionSeconds` | 900 | Seconds after a thread is explicitly closed before ViBoard prunes it. `0` disables the age trigger. |
| `closedThreadRetentionMax` | 100 | Keep at most this many closed threads, newest first. `0` disables the count cap. |
| `threadMessageRetention` | 100 | Messages kept per open thread; once over the limit, the oldest rows trim down to 80%. `0` disables. |
| `todoCompletedRetentionSeconds` | 600 | Seconds a completed TODO task stays before ViBoard removes it. `0` disables automatic removal. |

Only explicitly closed threads are pruned; an inactive open thread is never closed or archived
automatically. `Oversight` and `TODO` are never deleted, though their message history may trim.
Trimming waits while a thread has an active form, an undecided plan review, a pending close request,
or queued operator input, and always keeps the newest row, the latest director proposal or form,
and the newest operator row. Retention runs when a board opens, on reload or branch switch, at the
end of a main turn when the session is idle and no compaction or handoff is in flight, and from
`/viboard prune [closed|messages|all]`; it never runs in side turns or subagent sessions, and no
background timer drives thread or message retention (completed TODO task retention uses its own host
timer; see [TODO Checklist](#todo-checklist)). The command runs both passes with no argument or with `all`, only closed
pruning with `closed`, and only message trimming with `messages`, reporting its counts in-board (or
as a notification when the board is closed). Pruned threads and trimmed rows disappear from the
board and `viboard_read`; pruning drops the thread's pane shape, draft, seen, plan-reveal, deadline,
budget, and plan-gate runtime state while the shared Worker mirror shape stays; the host's raw
session file keeps its append-only entries.

### Small-context compact mode

| Setting | Default | Description |
| --- | ---: | --- |
| `compactPrompt` | `auto` | `auto` turns compact mode on when the model's context window is 64,000 tokens or less; `on` forces it; `off` disables it. |

Compact mode keeps ViBoard usable on 8k–64k context workstations and small models. Under `auto`, an
unknown, null, or non-positive context window stays full; the decision is latched once per session
(main and workers) and resets when the session loads or shuts down, so changing models or settings
takes effect in a new session or after a restart.

In compact mode the director gets one compact rules block plus the usual context-control note in
place of the four full prompt blocks. Vibe workers get the shorter worker note, and plan workers keep
the plan prompt alone. The periodic ViBoard nudge is skipped, while plan, gate, budget, deadline,
ack, await, peer, and context reminders still ride the tail. `viboard_read` caps output at 4,000
characters instead of 12,000; the full transcript still spills to a `local://` artifact. Tool
schemas are unchanged, so `viboard_context` stays available for eliding output.

Host blocks ViBoard cannot shrink — the base prompt, host tool schemas, skills catalog, rules,
`AGENTS.md` (main only), memory, and host compaction — share the same window. Operators can tune
`promptNudgeGap`, `awaitNudge`, and the deadline modes to cut injected reminders, and keep host
skills, `AGENTS.md`, and memory lean for small windows.

### Budgets

A thread budget sets up to three caps together: tokens (`input + cacheWrite + output`), USD cost,
and active-session wallclock seconds. The tightest remaining ratio governs the level: `warning`
from 80%, `exhausted` at or over a cap. Zero, blank or omitted caps unset that cap; all three unset
removes the budget. There is no settings knob.

Set caps from the bar at the bottom of Input, which sits below a dim horizontal rule. Unset caps
show `∞` as the denominator. Click a field, type (digits, `.`, `k`/`m` for tokens; `$` for cost;
`s`/`m`/`h` or `mm:ss` for time), then Enter or blur to commit, Tab or the
arrow keys to move between fields, Esc to cancel. Blank or `0` clears one cap; clearing all three
removes the budget. Invalid text reverts with a notice and writes nothing. The director can set the
same caps with `viboard_budget`, and `/budget` on the selected thread accepts `off`, `200k`, `$5`,
`90s`, `1h`, `01:30` and bare token counts; bare `/budget` prints the budget and spend. Worker
mirrors are muted and read-only. The permanent TODO card mirrors Oversight's session-wide caps and
spend in its bar and spend slot; editing that bar or running `/budget` on TODO writes Oversight's
budget, and its notices appear on Oversight.

Wallclock counts while the session is alive, even with the board closed, and pauses only when the
agent has no work and you are away (terminal focus-out, or ten minutes without interaction); it
resumes without crediting the gap. It stops at the thread's time cap: elapsed freezes at the cap
(no overage accrues in the background), and raising the cap resumes counting from that frozen
value. The board checkpoints active time on pauses, turn boundaries,
edits, closes, compactions, every 30 seconds while open, and shutdown, so a hard kill loses at most
the last checkpoint. Closed threads freeze their clock.

Crossing into warning or exhaustion appends one `Budget` notice row, and the director sees a
volatile reminder with the tightest measure. Exhaustion pauses the plan drafting/review work and
side turns for that thread (proposing is allowed) and suppresses its update deadlines; it never
closes the thread, changes a plan stage, or completes a goal. Raising the budget re-evaluates at
once; a raise below spend stays exhausted. Oversight's budget covers the session-wide cap: the
host's usage total plus detached spawn runs (deduped by run id) plus old cost events classified as
legacy, capped against the host's subagent cost so task children are not counted twice. Director
Director and task spend is already in the host total and is never added again.

### TODO Checklist

The permanent `TODO` card sits directly below `Oversight` and tracks the host todo list. Its subject
lists open task names, including the active one; the two summary rows show the first two pending
tasks (`☐`), stay blank when only an active task is open, or read `no tasks` when none are open,
and the status reads counts like `1/3 done · 1 active` plus a clickable ` · ledger` link when it
fits. Its spend and budget bar mirror Oversight's session-wide numbers (see [Budgets](#budgets)).

Select the TODO card to edit the checklist; tasks are indented under their phase rows. `↑↓`/`j k`,
`PageUp`/`PageDown`, and `Home`/`End` move;
`space` or `d` toggles done; `s` starts the task; `x` drops it; `a` adds a task; `n` adds a phase;
`r` renames the selected task or phase; `del`/`backspace` asks to delete; on a selected phase row it
deletes the phase and all its tasks, as does `/todo rm <phase>`; `b` edits the task's
task budget; `u` undoes the last checklist commit; `ctrl+↑`/`ctrl+↓` (or `ctrl+shift+↑`/`↓`) reorders;
dragging a task onto a row or between phases moves it. A commit opens a modal prompt in Input for
add, new phase, and rename, or a two-choice confirm for delete; Enter commits, Esc cancels, and an
error keeps your text. Every painted hint is also a mouse target for the same key: single-key hints
click anywhere on the item, multi-key alternatives click each key token (the shared description is
inert), and `drag task` as well as task actions in the ledger view stay unclickable. `l` or the
clickable `l ledger` hint switches to the newest-first change ledger
(`l list` returns; `j k`, PageUp/PageDown, Home/End scroll it). The hints sit directly above the
Input strip, below a muted horizontal rule matching the budget footer rule with a blank spacer
above the rule. Prompt hints (`Enter to confirm`, `Esc to cancel`, budget `tab`/`enter`/`esc`) are
clickable too. Input remains
the composer in checklist mode: type and press Enter to send, `Tab`/`Shift+Tab` or clicking Input
focuses it, and `Ctrl+Up` recalls earlier input. `c` toggles the checklist against the thread's
conversation and hides the rule and hints in conversation mode; `c` or Esc returns to the checklist.
While an edit prompt is open, `Ctrl+Up` reorders instead of recalling.

Task budgets are keyed by the stable tag of the task text (e.g. `task-fix-build`). The `b` editor
shows tokens, cost, and time fields (`tab`/arrows switch, `enter` or blur commits, `esc` cancels);
blank or `0` clears one cap, and clearing all removes the budget. Invalid text reverts with a notice.
The task row shows a meter at the right edge; warning and exhaustion alerts ride the director's
context tail. Renaming a task migrates its budget, time, and spend to the new tag; removing it drops
them; undo restores the previous commit's budget snapshot. The director's assistant usage charges
the in-progress task, and a bound worker brief (`[ViBoard thread tN task <tag>]`) charges that tag's
settled usage. Task spend is runtime-only.

Completed tasks stay in the list for ten minutes by default (`todoCompletedRetentionSeconds`), then
ViBoard removes them automatically while keeping their phase. Completion times persist in the
session branch, so a reload or branch switch honors the elapsed time and removes an overdue task
right away; a task completed before its timestamp existed seeds a full window when first seen.
Reopening, dropping, removing, or abandoning a task cancels the pending removal, while renaming a
completed task carries its timestamp to the new name. The removal commits through the normal todo
seam as `Operator (retention)` in the ledger and clears the task's budget, time, and spend. Undo
restores the previous completion timestamps too. Set `todoCompletedRetentionSeconds` to `0` to
disable automatic removal; changes take effect on the next load or board open.

`/todo` stays in the board and never hands off to the host composer: `/todo` (or `list`/`edit`)
selects the checklist; `ledger` selects the ledger; `copy` copies Markdown to the clipboard; `export
|[<path>]` and `import [<path>]` round-trip the default `TODO.md`; `append [<phase>] <task...>` adds
a task (fuzzy phase match or auto-create); `start <task>`, `done [<task|phase>]`, `drop
|[<task|phase>]`, and immediate `rm [<task|phase>]` mutate using fuzzy content/tag/phase matches;
`rm <phase>` deletes the phase and all its tasks. `collapse`, `expand`, `help`/`?` cover the rest.
Errors show a notice and write nothing.

The director may mark existing tasks from assistant prose with `{{todo:start <tag>}}`,
`{{todo:done <tag>}}`, or `{{todo:drop <tag>}}`; `{% ... %}`, `[[...]]`, and `[todo ...]` forms work
too. Markers inside code fences or inline code are ignored, only existing task tags apply (up to
eight per message), a no-op writes nothing, and Oversight mirror strips the markers. When work tools
run while the TODO list is empty, finished, or lacks an active task and no `todo` call accounts for
the batch, the director gets one advisory reminder per batch; it never blocks a tool and clears at
the turn end.

### Context Control

| Setting | Default | Description |
| --- | ---: | --- |
| `contextTool` | `true` | Let the director thin finished tool output and pin facts with the `viboard_context` tool. Off refuses every action and hides its skill. |

The `viboard_context` tool gives the director its own view of the window. `status` reports used, free and
compaction-threshold tokens plus the largest elidable entries; `elide` replaces chosen tool output or
messages with a one-line stand-in in the next request; `pin` carries a fact into the next summary;
`restore` brings content back; `compact` queues a compaction with an optional focus for the end of
the turn. Nothing is deleted — history keeps every message, and the marks are a per-request view.
Every number is the host's own token estimate, never a gateway or a bill; without a priced provider
the board reports tokens, not currency. Repeated misuse (the same anchor elided twice in a turn,
elides split across calls, restoring what was just elided, threshold crossings without compacting,
status loops) earns two warnings and then revokes the tool for the session; a new session starts
clean.

### Drafts and Session Behavior

| Setting | Default | Description |
| --- | ---: | --- |
| `draftSaveDelaySeconds` | 0.8 | Deprecated and ignored; drafts now save when the composer closes, the thread switches, or a turn boundary arrives. Removal is deferred. |
| `sessionRenameSeconds` | 300 | Seconds between session-title updates. `0` stops renaming. |
| `ircMirrorIdleSeconds` | 300 | How long a yielded worker's `WORKER` card stays. `0` keeps all. |
| `workerCardModelName` | `false` | Let the `widget` model refine an unnamed `WORKER` card name from its spawn brief; off derives the name deterministically and calls no model. |

A reply draft is saved when the composer closes, the thread switches, or a turn boundary arrives;
typing itself writes nothing. The old delay setting is still accepted so existing configs load.
Renaming happens at a turn boundary after the interval, only when the turn produced assistant
output. ViBoard asks the session's model and can overwrite `/rename`. `sessionRenameSeconds: 0`
stops future writes but does not restore omp's automatic naming in this session; set `0` and start
`/new` to hand it back.

Unnamed `WORKER` cards derive their name from the spawn brief with no model call: a plan or task
marker (`Plan <slug>` / `task-<slug>`), else the brief's first meaningful line, capped at 26 cells.
A brief with only markers or no usable line falls back to the agent label plus a four-hex run-id
suffix; two live cards with the same automatic name get the suffix (then `-2`, `-3`, …). A
director-supplied `name` always wins and is never renamed. `workerCardModelName: true` opts into an
asynchronous refinement through the host's `widget` model role (bounded to 6 seconds and 96 tokens);
it upgrades only an automatic name, never a director name, and any failure keeps the derived name
with one warning per failing streak.

Layout sets the baseline next open; divider drags are remembered per thread across switches, close,
and reload, and double-clicking a pane frame resets that thread or the shared Worker mirror shape to
the baseline. Most settings wait for the next open. Reminders, await, rename, mirror expiry,
worker card model names, deadlines, and retention apply from the next turn or open.

### Appearance

Optional `style.yaml` files control visual details. The project file wins over the user file:
`<project>/.omp/omp-viboard/style.yaml` and `~/.omp/agent/omp-viboard/style.yaml`.

```yaml
brand:
  from: "#ff2fd6"   # Gradient start; ends at the theme's border colour
  capBoost: 0.35     # 0..1, how far capital letters lift toward white
glow:
  cells: 6           # 0..12 cells of accent fade beside each junction
  enabled: true
frame:
  focus: live        # live, always, or off
```

`frame.focus` defaults to `live`: the focused pane's boundary is accented, and Stream only while
producing output. `always` keeps Stream accented at rest; `off` restores the whole-frame accent.
`glow.cells: 0` or `glow.enabled: false` disables the junction fade. Values clamp; malformed values
default; unknown keys are ignored. Style loads with the session, so changes need a new session or
restart.

Block chrome is the session accent rotated to a complementary hue, cool side first, clear of the
theme accent (never gold). Labels, selects, `Other`, and headings use that hue at high lightness with
a tenth of its chroma (dark ink on light themes). Questions sit one band below body at three tenths,
on the top edge unless crowding moves them inside under a blank row. Counters, placeholders,
disabled labels, off-cursor Submit, and key hints sit one step darker. The cursor glyph wears the
hue spun 33% of the wheel. Without a ramp, theme tokens stand: dim hints, faint-then-muted questions.
Text stays neutral: every form colour comes off the frame's ramp. The only chrome is the rules,
corners, counters, section marker, title rule, and the cursor's Submit row. An empty field shows a
secondary-tone placeholder.


## When Something Feels Off

- **Mouse input does nothing.** Mouse capture is temporary and restored on close. Check your
  terminal sends mouse reports; tmux forwards the requested modes even with `mouse` off, and
  `set -g mouse on` only adds tmux bindings. Left-drag selects text inside Threads, Stream, or
  Conversation, and `Alt+C` copies it; terminal Shift-drag selects physical screen rows across
  panes. Keyboard works without reports.
- **A reply seems ignored.** While the director works, replies wait for a host `wait`, turn end, or
  an advisor handoff; an idle director or running wait takes them now. A reply on a thread with an
  unanswered form stays held until the form is answered or the thread closes. `waiting` means a form
  blocks the director. See [queue rules](#queue-and-deferred-prompts).
- **The director keeps getting reminders.** Increase `initialReplyDeadlineSeconds` or
  `successiveReplyDeadlineSeconds`, or set the relevant value to `0`. `hardUpdateDeadlineSeconds`
  is a separate backstop, including for `turn` mode.
- **A setting did not change anything.** Layout and most settings apply next open, while saved
  per-thread pane shapes keep their overrides until reset; reminders, await, rename, mirror, and
  deadlines apply from the next turn. Code changes need an omp restart.
- **`Shift+Enter` sends instead of making a newline.** In tmux without `extended-keys on`, it may
  arrive as plain `Enter`. Use `Alt+Enter` or `Ctrl+J`, or enable `set -g extended-keys on` in a
  tmux version that forwards them.
- **A key conflicts with tmux.** Board shortcuts avoid tmux's `C-b` and byobu's `C-a`; `Tab`,
  arrows, `PgUp`/`PgDn`, and `Esc` arrive directly.
- **Clipboard copy does not paste in tmux.** tmux's defaults ignore app OSC 52: `set-clipboard
  external` forwards only tmux's own selections, and `allow-passthrough off` swallows DCS
  passthrough on tmux 3.3+, so copied text lands only in the tmux paste buffer. Paste it with
  `prefix + ]` (`paste-buffer -p`) or `tmux paste-buffer -p -t <pane>`; terminal chords such as
  `Ctrl+Shift+V` and `Shift+Insert` paste only the system clipboard. For system-clipboard copy,
  run `tmux set -s set-clipboard on` once (preferred, optionally add it to `~/.tmux.conf`), or
  enable `allow-passthrough on` in a visible pane; `allow-passthrough` exists in tmux 3.3+, and
  earlier tmux forwards DCS by default. The attached client must also advertise clipboard support
  (for example a `clipboard` entry from `Ms` or `terminal-features`). Without forwarding, ViBoard
  shows the partial guidance (`ViBoard: tmux blocks clipboard forwarding ... text is in the tmux
  paste buffer ... press C-a ] ... tmux set -s set-clipboard on`) instead of a `copy failed: ...`
  error; `/todo copy` follows the same path.
- **A form disappeared.** Only the newest active form is shown; answered or replaced forms are not
  restored. Ask the director to post it again.
- **Threads are missing after resuming.** Topic, plan, and Oversight threads persist; `WORKER` mirrors
  are runtime-only and start empty. Closed threads prune after `closedThreadRetentionSeconds` (or
  beyond `closedThreadRetentionMax`); set either to `0` to keep closed threads.
- **A long thread lost its oldest messages.** Open threads trim to 80% of `threadMessageRetention`
  when they pass the limit. Set it to `0` to keep every row. Active forms, undecided plan reviews,
  pending close requests, and queued input pause trimming, and the newest rows, latest proposal or
  form, and newest operator row survive.
- **An idle worker card disappeared.** Yielded `WORKER` cards expire after `ircMirrorIdleSeconds`; set
  it to `0` to keep every mirror. Live activity rows redraw on the host's shimmer timer; the
  Director working/idle strip state is static and still updates with shimmer off.
- **A tool call was rejected for an argument name.** ViBoard and omp's `read`/`bash`/`write`/`edit`
  tools accept common aliases (`thread_id`/`id`, `file_path`, `cmd`, ...); the canonical name wins
  when both appear, and a missing required argument returns the parameter list. The synonyms are
  operator-approved and broad; check the alias table in `src/tool-args.ts` first (suspect this table
  if an argument-mapping bug appears).

## How It Works

### Board keys

| Key | Action |
| --- | --- |
| `Ctrl+N` | New thread menu: choose Topic (default) or Plan, then type the title. |
| `Ctrl+D` | Discuss the focused form field in a `QUESTION` thread, carrying any typed text into it; an empty field asks the Director to explain and recommend an answer. |
| `Ctrl+R` | Ask the director to review the thread and close it if settled. |
| `Ctrl+U` | Request a status update. |
| `Ctrl+K` | Compact the session. |
| `Ctrl+S` | Flip the thread sort order (Threads focused). |
| `Ctrl+F` | Cue the newest active form or plan review. |
| `Ctrl+T` | Mute or unmute the selected thread's update countdown. |
| `Alt+C` | Copy the pane selection, or the focused pane's visible rows. |
| `Ctrl+Up` | Recall the newest queued prompt into Input (reorders tasks while a TODO edit prompt is open). |

The new-thread menu's Plan entry follows `/plan` semantics: the typed line is both the title source
and the opening brief, duplicate titles get a free numbered plan path (`-2`, `-3`, …), and the plan
starts in `drafting`.

### Copying text

Drag inside Threads, Stream or Conversation to select that pane's text; releasing copies it.
`Alt+C` copies the selection, or the focused pane's visible rows when nothing is selected.
`/todo copy` uses the same clipboard path. Terminal Shift-drag still selects physical screen rows
across panes.

A copy reaches the system clipboard through a local GUI tool (`wl-copy`, or `xclip`/`xsel`) on a
local session, the native clipboard on non-Linux hosts, or OSC 52 through the terminal. Inside
tmux, ViBoard probes tmux's forwarding options and sends only a sequence tmux honours: plain
OSC 52 when `set-clipboard on` proves tmux parsed it, or DCS passthrough when `allow-passthrough`
allows it in the visible pane. When tmux blocks forwarding or the client lacks clipboard support,
ViBoard still loads the tmux paste buffer and reports a partial notice instead of claiming the
system clipboard was updated, naming the probed prefix key and the one-time enabling command.

Paste the system clipboard with the terminal's chord (Konsole `Ctrl+Shift+V` or `Shift+Insert`, or
a mapped middle-click). Paste the tmux paste buffer with `prefix + ]` (`paste-buffer -p`) or
`tmux paste-buffer -p -t <pane>`; that tmux paste path works under default tmux settings.

### Thread Roles

- `TOPIC` — one topic; several can progress in parallel.
- `PLAN` — a proposal and your decision.
- `QUESTION` — discussion of one field in a parent thread's active form; closes only when you
  accept a proposed answer.
- `WORKER` — a read-only subagent mirror, runtime only.
- `OVERSIGHT` — the permanent cross-cutting thread, displayed as `General`.

The Stream strip carries no Director state: it is form, model, effort, advisor, thinking level,
preset extras and `t/s` only. Director activity lives on the Oversight and approved `PLAN`
activity rows. When the Director is otherwise idle but a tracked worker is still running or
settling, or the host still holds a finished worker's result for delivery, those rows show
`waiting for worker…` or `worker result pending` instead of `idle`, then settle back as soon as
delivery lands or a turn starts. The rows are hue-coded: cyan (`borderAccent`) for agent,
drafting and approved work, green (`success`) for waiting on a worker, warning for a pending
result. They do not depend on shimmer or motion, and the strip stays visible regardless of the
selected thread or Thread list scroll. An approved `PLAN` card shows that same live activity row
while the director works and returns to `approved` once idle.

When the director reads a very long thread, `viboard_read` keeps its opening and newest messages,
marks the omitted middle range, and links the full transcript as a `local://` file the director
can read with line selectors. The board's Conversation pane still shows every message.

### Question threads

Press `Ctrl+D` on a form field (or click its discuss affordance) to move the field's typed text into
a linked `QUESTION` thread and focus its Input pane. The thread opens with the complete field
question as its Director-authored opening row (its list title stays capped at 120 characters), while
the typed text lives only in the draft until you send it. With no operator-entered text (typed or
`Other` non-whitespace text; untouched prefills and picks alone count as empty) the board posts an
automated Operator prompt asking the Director to explain the linked question and recommend an answer
to propose with `viboard_close`; that automated row is not an answer and does not close the thread.
The field locks in the parent form with a
placeholder naming that thread; clicking the placeholder reveals it. Only a topic, plan, or
`QUESTION` parent with an active form can open one (field label 1-2,000 characters), one open
`QUESTION` per field, and a `QUESTION` can open child `QUESTION`s from its own forms. The parent
form's Submit stays muted and inert while any direct child `QUESTION` is open, the parent cannot be
closed or split with open children (`viboard_close` returns `error: "open children"` naming them),
and a prose question is refused as on any other thread. Plan-linked `QUESTION` cards render under
their plan with a curvy connector; topic-rooted or orphaned questions stay in the regular question
group.

A `QUESTION` never closes directly, even after `Ctrl+R`. The director's `viboard_close` must supply
`answer` (the proposed answer for the linked field, up to 2,000 characters) and posts a close-request
form that shows it, preselects `close` to accept the proposed answer (plain close forms still
preselect `keep`), keeps a human caption above the radio group, offers no
discuss control, and takes an optional clarification. Choosing `close` stores the reply, closes the
thread with `closeAnswer`, and backfills the answer into the parent form field; choosing `keep`
requires a clarification, stays open, and delivers it to the director. An answerless QUESTION close
is refused, a pending close request blocks another request, and queued operator input blocks closing
until it commits. A closed QUESTION awaiting its parent form's backfill is retained even past
closed-thread retention until the parent is answered or closed. Reload and replay rebuild the links,
locks, accepted answers, and close request from the session entries.

### Tool Results

Every successful edit result shown to the model keeps its summary and also carries the unified diff
as a following text block. The appended diff stops at 3,000 characters with
`[… diff cut; read the file to see the rest]`; multiple files arrive as one joined diff. A failed
edit, or an empty or missing diff, is left as the host produced it.

An image read names its file instead of saying `Read image file`: the text line becomes
`Image <path> [<mime>]`, keeping any resized-image suffix and dimension note, and the image itself
is unchanged.

A bash result full of progress-bar redraws keeps the last frame of each run. Adjacent frames with
the same shape — a bar, a rate, a percentage plus fraction, or a spinner — collapse to
`[… <N> earlier progress lines collapsed]` followed by the final frame, so a tqdm, pip, cargo, or
git progress bar reads as one line. Line logs, notices, exit codes, identical repeated frames,
two-line runs, and percentages that jump backwards are left as the host produced them.

A successful write result names the line count after the path:
`Successfully wrote <N> bytes to <path> (<lines> line[s])`. The count is added only when the
reported bytes equal the UTF-8 byte length of the requested content, because hashline stripping,
a CRLF/BOM convention, or a formatter can change what actually lands on disk. Snapshot headers and
other notes stay intact.

All these rewrites run in every session, the main director and workers alike. Unknown tools
(including `ast_edit`), plain text reads, and the text-only model's `Image metadata:` block are left
alone. If a rewrite fails, the original result is returned unchanged.

### Plans

| Setting | Default | Description |
| --- | ---: | --- |
| `planGateShellTools` | `true` | Plan gate shell tools — refuse bash, eval and python for workers bound to an unapproved plan until the operator approves it. Off lets bound workers run command tools before approval; working-tree edits stay refused. |

An undecided plan is not approval. While drafting or in review, the director will not start or steer
implementation workers. A worker bound to an unapproved plan may research and write its
`local://` plan file, but working-tree edits, and by default command tools (`bash`, `eval`,
`python`), are refused before they run; a write or, while `planGateShellTools` is on, a command
execution that still slips through adds a notice to the plan thread. Setting
`planGateShellTools: false` relaxes only the command refusal; working-tree edits stay refused. A
`write` to a direct `agent://<id>` message target
messages a peer over IRC instead of writing a file; subpaths such as `/model` and `/effort` stay
gated. The binding follows the spawn or task brief, a steer, the worker's opening prompt, or its
read of the plan file, and it reaches that worker's descendants.
Approving or closing the plan releases it. Undecided plans cannot close directly: ask the director
to propose and choose **Save and stop**, or abandon the plan. Once approved, the director can ask
to close the thread and you confirm on the close form; after a `Ctrl-R` review request the director
can close it directly. An unanswered form (including a form with an open child `QUESTION`) also
blocks a proposal; a `QUESTION` itself always closes through an accepted proposed answer. The
drafting worker writes the plan to a file; the director checks that file, then posts
it whole for your decision. A plan too large for one review is refused, not shortened, and must be
split into child plans. The read-only planning worker (`plan-drafter`) has no shell tools, may spawn
read-only `plan-scouter` scouts for parallel survey, and requires the plan marker in its brief so
the gate binds it.

A proposal can bring its open questions with it. When it does, the form asks them instead of
offering execute, refine, and save; submitting your answers is a refine, and the next draft settles
them. A plan that raises a question without asking it on that form is refused. The review, offer,
and close-request forms take no typed answer: execute, refine, and save (or move and keep, close and
keep it open) are the whole choice.

A new plan review opens Conversation at its first row the first time it is shown — whether it
landed while its thread was selected, another thread was selected, or before the board opened; a
switch back to an already-shown review baselines at the newest row, and later replies never jump
it back.

### Queue and Deferred Prompts

- Replies sent while the director works wait for its next turn end, a host `wait`, or session end;
  a reply sent while a wait runs goes through immediately.
- When advisor notes arrive during a live turn, held replies hand off at the next turn boundary
  through the host's follow-up queue instead of waiting for the whole run to end. They still commit
  their row first, keep form holds and queue order, and are sent as plain replies without running
  commands or prompt resets. When a wait starts, handed-off replies move ahead of newer steering
  when the host is safe to move them. When moving is unsafe, ViBoard keeps that handed-off reply
  tracked while it is queued or on its way into the transcript, and withholds the wait's newer
  replies; automatic flush points and replies arriving during the wait also wait. While that reply
  stays tracked and withheld, a bounded 100 ms retry at idle/wait yield points flushes the queued
  plain replies once the host follow-up clears, with no further turn or end event needed; during a
  live non-wait run, replies still wait for the next wait/yield or turn end. If the host queue
  cannot be inspected, normal flushing resumes. Newer replies stay queued for a later flush or stop
  so they cannot steer ahead of the older handed-off reply. A tracked worker result still pending
  host delivery withholds the same automatic flushes and wait sends until it clears. Because omp
  withholds `agent_end` while a command prompt such as the open board's `/viboard` is in flight, a
  director `turn_end` flushes at a yield point or arms that same bounded retry, so queued replies
  ship once the host reports idle without waiting for the board to close; a continuing `turn_start`
  cancels the turn-end-only poll.
- An unsent reply is not in the conversation yet: it waits in a muted band below the messages, in
  queue order, with a live `queued for:` age. Its row lands at the send, and the band entry goes
  with it. The band is view-only: `read`, `list` and the card summary never show unsent text.
- A line starting with `->` is deferred. `Enter` sends the unmarked lines as one reply, then queues
  each `->` line in order with the marker stripped. A bare `->` refuses the whole buffer. Deferred
  prompts always queue, never ship on an empty `Enter`, and ship at the next delivery point.
- A single-line input starting with `/` that names a known host command is not sent to the director:
  a command the host marks inline runs in place over the board, anything else closes the board with
  the whole command (arguments included) prefilled in omp's own composer, where `Enter` runs it. The
  known names come from the host's command list plus the session's file prompts and commands, so
  `skill:<name>` and namespaced file commands work. An unknown name, and any multi-line buffer, is
  sent as an ordinary reply.
- ViBoard runs `/goal`, `/vibe`, `/loop`, `/rename <title>`, and `/btw <question>` in place; bare
  `/rename` and `/btw`, and every other known host command, use the handoff above except the seven
  below.
- Seven names stay in the board instead of handing off. `/plan <brief>` opens a plan thread and
  selects it, the board's plan surface where the host's plan-mode toggle cannot run: the title is
  the brief's first sentence, the whole text is its opening message, and the plan file name is
  derived from the title (sanitized, cut to 64 characters, numbered until free) so a brief is never
  refused. `/todo` runs the checklist verbs in place (see [TODO Checklist](#todo-checklist)).
  `/plan-review` selects the newest plan whose review form is still undecided and puts the
  caret in that form. `/budget` edits the selected thread's caps (see [Budgets](#budgets)).
  `/compact [mode] [focus]` and `/handoff [--local|focus]` run a compaction when the session is
  idle and queue it for the end of the turn otherwise; `--local` writes a model-free continuation
  brief and paints its path, calling no model. `/shake [elide|images|thinking]` trims the context
  and paints the host's summary as a `Context` row. These shadow the host commands only while the
  board is open. Bare `/context` also stays in the board while it is open and opens Context detail;
  `/context` with arguments still hands off to the host.
- `Enter` on an empty composer sends the oldest non-deferred queued prompt now; its row lands and
  the band entry clears. `Ctrl+Up` recalls the newest into Input as plain text; the next `Enter`
  sends it as an ordinary reply, and a recall leaves no row behind. The placeholder reads
  `enter sends the next queued prompt`, or `C+up recalls the next queued prompt` when only
  deferred remain.
- A queued reply on a thread with an unanswered form waits until the form is answered or the thread
  closes. A queued form answer goes to the front.
- A plan decision (Execute, Refine, Save) is queued like any answer: the card says
  `1 response queued` and the stage stays review until the director receives it. Reload or a session
  switch drops pending text, including a queued decision; the form reopens and you decide again.
- A close request's answer is queued like any form answer: picking Close stores your answer row,
  then the close event, and the director receives the answer as a normal user message.
- Deadline reminders and `Ctrl+U` status requests are asides; they do not cut into a tool step.

### Compaction and Notices

Input shows the context map on the terminal background. The grid fills the pane's whole body and
shimmers only the used categories being rewritten; free-context bins never shimmer or animate. It
clears used cells one at a time, the freed cells turning into the free padding that squares off the
map, then erases dropped cells with a fading edge. The header count falls with the cells and lands
on the committed after count while the final map stays about a second and Input returns. Free space
and the auto-compact buffer are padding only, never their own bins. Stream is cleared instead of
showing the live feed, with the ten-category key centered horizontally and vertically in it; the
Input strip names the current phase to the right of the context reading and
shimmers it, while the bottom row runs a repeating ` · Compacting...` marquee right to left. The
committed row already in every thread carries the result, so no result line or finished card is
painted. Clears ride slight per-item delays; the commit cuts any unplayed. Foreground only. The host's
own auto-compaction paints the same overlay.

The Input strip gauge also shows the viewed agent's compactions as `×N` after the window,
scheduled cold-resume/model-switch compaction as an accent shrink mark with a dotted cut through the
used share (click the mark to cancel it), and speculative compaction as an armed accent tick or a
running shimmer. Clicking the gauge, or typing bare `/context` while the board is open, opens
Context detail in Input: the host `/context` overview with usage, room before auto-compaction,
compaction count, speculation and pending-compaction lines, stacked meter, category legend,
snapcompact savings and notices; pick a category to preview entries and open one for its full
sanitized body. `Up`/`Down` browse or scroll, `Enter`/`Right` opens, `Esc`/`Left` backs out, `Page`
/`Home`/`End` and the wheel scroll, and `Esc` from the overview closes the panel without closing the
board. The painted hint tokens (`↑`/`↓`, `enter`, `esc`) are clickable and dispatch the same keys;
the overlay still locks only the Input pointer. Worker mirrors show their own meter-only context
facts plus `Category breakdown unavailable
for worker sessions on this host.`; a gone worker shows `Context unavailable for this worker
session.` Director threads load the full snapshot on open. Everything on the strips, Stream
`context_total` and the overlay follows the viewed thread, never borrowing the main session's
numbers for a worker.

The director's prose appears in `Oversight` as each assistant message finishes; advisor notes appear
there or in the relevant `WORKER` card. Advisor and system notices do not count as a speaker or change
the waiting side. Decision model calls land as `Decision` rows in the owning thread or `General`
when no open thread owns them: the await, telegraphic, plan-offer and plan-split judges, and
split decomposition. Judge rows read `<Question> (<threshold>%)? <Yes|No> (<score>%)`, with the
score measuring the Yes answer in whole percents: `Does this reply stop for Operator input`
(await threshold), `Does this message read as compressed notes` (60), `Should this conversation
become a plan` (60), and `Should this plan be split into child plans` (60). Every numeric
await-judge score on a non-board turn records this row, below `awaitJudgeThreshold` included,
while only scores at or above the threshold drive the await nudge.
They speak for neither side, change neither the card summary nor the waiting
side, never arrive as prompts, and carry no spend; a plan-offer veto holds until the thread grows
six non-decision rows. Compaction, status, review, and form notices appear as labelled rules in
Conversation; a notice longer than its pane wraps inside the rule frame, aligning its continuation
rows under the text, and a narrow pane too small to frame wraps under the glyph. A failed request is
one `Error` rule in `General`, never the director's words; a failed send or submit appears as a
temporary notice.

Context actions add one labelled `Context` row per action per turn to every open thread
(`context 62% → 41% · elided 3 results (~24.1k tokens)`); discipline warnings and the revocation land
in `Oversight`.

## Development

```sh
git clone https://github.com/littlecedar/omp-viboard.git omp-viboard
cd omp-viboard
bun install
bun run check    # tsc --noEmit && bun test
```

`bun run check` is the project's only gate. See [AGENTS.md](../AGENTS.md) for architecture, file map,
test layout, and conventions.
