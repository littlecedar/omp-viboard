# ViBoard

**Threaded, non-blocking conversations for omp vibe mode.** The director asks questions in
threads; you answer when it suits you, and the work keeps moving.

A plain vibe-mode session is one stream, so a question can stop the work until you reply. ViBoard
adds a four-pane board with one history per topic, optional forms, and replies that reach the
director as ordinary user messages at a safe handoff point.

> Public omp extension · AGPL-3.0-only · TypeScript source, no build step

## Install and start

Add the public marketplace once, then install ViBoard from it:

```sh
omp plugin marketplace add https://github.com/littlecedar/omp-viboard.git
omp plugin install omp-viboard@viboard
```

The marketplace is named `viboard`; `omp plugin list` shows the installed plugin as
`omp-viboard@viboard`. To install a specific release without the marketplace, use the direct tag
install as a fallback:

```sh
omp plugin install https://github.com/littlecedar/omp-viboard.git#v0.48.5
```

Drop the `#vX.Y.Z` fragment to follow `main`, the development tip, which may break between releases.

It installs from the public repository with no local checkout. Restart omp, enter vibe mode with
`/vibe` (or `/vibe <prompt>`), then open the board with
`/viboard`. In a fresh session, this creates the permanent `Oversight` thread, displayed as
`General`, and focuses Input.

The director opens topic threads as it needs them. Type in Input and press `Enter` to reply. Your
message is queued while the director works and delivered at its next `vibe_wait` or when the turn
ends. `Enter` on an empty composer sends the selected thread's oldest queued prompt at once as a
nudge/steer; `Ctrl+Up` takes the newest one back into Input as plain text, and the next `Enter`
sends it as an ordinary reply.

Close the board with `Esc`; run `/viboard` again to reopen it. Outside the board, run
`/viboard <topic>` to open a topic thread or `/viboard plan <topic>` to open a planning thread.
Inside the board, use `Ctrl+N` and `Ctrl+P` respectively.

For a one-off development run without installing, use `omp --extension ./src/extension.ts`. To move a
marketplace install to a newer release, refresh the catalog, upgrade, and restart omp:

```sh
omp plugin marketplace update viboard
omp plugin upgrade omp-viboard
```

`omp update --plugins --check` lists what is due; it reads cached catalogs, so run
`omp plugin marketplace update` first. A direct tag install does not advance on its own: install the
new tag (`omp plugin install <url>#vX.Y.Z`) or switch to the marketplace.

For unattended upgrades, run `omp config set marketplace.autoUpdate auto`: omp refreshes catalogs
older than 24 hours at startup and installs newer catalog versions. The default `notify` mode in omp
only writes a debug log line, so it is not a visible notice.

If you already installed the tag directly, remove it first (`omp plugin uninstall omp-viboard`); a
marketplace install refuses a runtime name another install still owns. To remove ViBoard later, use
the same command. For a linked development checkout instead:
`bun install && omp plugin link "$(pwd)"`.

## On this page

- [Install and start](#install-and-start)
- [See the board](#the-board)
- [How it works](#how-it-works)
- [Everyday tasks](#everyday-tasks)
- [Keyboard reference](#keyboard-reference)
- [Settings](#settings)
- [Appearance](#appearance)
- [Troubleshooting](#troubleshooting)
- [Development](#development)

## The board

![ViBoard at 120 columns: thread cards show a working oversight thread, a plan in review, a topic with a reply countdown and spend, and a running IRC worker; the top border carries the counts, sort, subagent badge, directory, branch and session name, the Stream strip carries the model, thinking level, advisor icon and live token rate, the Input strip carries the context gauge and held-input counts, and the bottom row carries the key hints above a plain border](assets/board.png)

The four panes are Threads, Stream, Conversation, and Input. Thread cards show their type, status,
and spend; a thread with an armed reply deadline shows its countdown. A card carrying unread
director or advisor rows paints its `[t#]` in the accent until you select it; IRC cards never flag.
The top border shows open and waiting counts, sort order, working directory, git branch, and
session name. The Stream strip shows the model and live token rate; the Input strip shows context
usage.

![The same board with an ask form open in the Input pane: a radio group with an Other row, a select, a text field and a textarea, with the active field's block chrome shining](assets/form.png)

Forms appear in the Input pane, their title row opening the pane under a thin rule and their rows
running down to its bottom frame. Each field sits in its own framed block with a dim `n/M` counter
on its edge, and the block's rule chrome ramps from a chrome hue toward the frame's quiet colour:
the chrome hue is the frame's session accent rotated onto a complementary hue, taking the cool side
of the wheel first and kept clear of the theme accent (never gold); the active field's block shines
brightest at its left, while the other blocks start a third of the way in and stay faint. Text stays
neutral: every form colour comes off the frame's ramp. Option labels, select values, the `Other`
label and headings are the accent's hue at high lightness with a tenth of its chroma (dark ink at
low lightness on light themes); questions keep that hue one band below body with three tenths of the
chroma, pairing
with the chrome's complement, and sit on the block's top edge unless crowding it moves them inside
under one blank row. Secondary text (counters, placeholders, disabled labels, off-cursor Submit, key
hints) sits one step darker, and the cursor row is marked by its marker glyph in the chrome hue spun
33% of the wheel. Never
coloured by the theme's text tokens while a ramp exists; without one the tokens stand (dim hints,
faint-then-muted questions). The only chrome on a form is its rules,
corners, counters, section marker, title rule and the cursor's Submit row. An empty field shows a
secondary-tone placeholder.
Use `Tab` to move between fields and Submit (it wraps), `Enter` or `Space` to choose or keep an
answer, and `Ctrl+Enter` to submit. Arrow keys skip disabled options, and a form taller than the
pane marks the rows below with `▾ N more`. `Esc` leaves the form.

## How it works

### Threads and their roles

- **`TOPIC`** — a conversation about one topic. Several can progress in parallel.
- **`PLAN`** — a proposal and operator decision for planned work.
- **`IRC`** — a read-only view of a running subagent, with steering routed through the director.
  These mirrors exist only at runtime; they do not survive a session resume.
- **`OVERSIGHT`** — the permanent, cross-cutting thread, displayed as `General` by default.

An undecided plan is not approval: while drafting or awaiting review, the director is told not to
start or steer implementation workers for it. A marked worker that edits or writes before approval
adds a notice to the plan thread. Undecided plans cannot be closed directly; ask the director to
propose and choose **Save and stop**, or ask it to abandon the plan. An unanswered form also blocks
`propose`, so a review form cannot replace the question awaiting your answer. A plan that arrives
while its thread is open and selected moves Conversation to the top of the plan; opening, resuming or
switching to a review starts at its newest row, and later replies never jump it back to the top.

The board also offers a plan when a topic outgrows a topic: a `move` / `keep` form appears in the
thread, and **Move it into a plan thread** keeps its id, history, drafts and queue while it starts
drafting; **Keep talking here** leaves it a topic. While that offer is open the thread's replies
wait, like any unanswered form.

### Replies, forms, and the queue

- Replies sent while the director is working are held until its next `vibe_wait` or turn end. A
  reply sent while a wait is already running goes through immediately.
- A queued row draws dark and italic in Conversation, with a live `queued for:` age after its
  timestamp; it returns to normal the moment it ships.
- A composer line whose first two characters are `->` is a deferred prompt. `Enter` sends the
  unmarked lines as one ordinary reply first, then queues each `->` line as its own message, in line
  order, with the marker stripped. A bare `->` line refuses the whole buffer with a notice and sends
  nothing. Deferred prompts always queue, even while the director is idle, are never sent by an
  empty-composer `Enter`, and ship at the next delivery point.
- Pressing `Enter` on an empty composer sends the selected thread's oldest non-deferred queued
  prompt now, through the same plain message path as a wait-time flush; the row stays in
  Conversation and only its `queued for:` age goes away. `Ctrl+Up` takes the newest queued prompt
  back into Input as plain text, removes its row through a replay-safe recall, and the next `Enter`
  sends it as an ordinary reply (queued again only if the director is working). The placeholder
  shows `enter sends the next queued prompt`, or `ctrl+up recalls the next queued prompt` when only
  deferred prompts remain.
- A queued reply on a thread with an unanswered form waits until that form is answered or the thread
  is closed. A queued form answer goes to the front of the queue, ahead of other held replies.
- Form answers ask the director to respond in that thread. The Stream is live activity; Conversation
  is the thread record and persists across reloads.
- If you leave an open form with `Esc` and send a composer reply in that thread, the reply includes
  a note asking the director to revise the form if your message changes its question. The form stays
  open.
- Deadline reminders and `Ctrl+U` status requests are asides. They do not cut into a tool step.

A thread's latest active form is shown when that thread is selected. Forms support radio and
checkbox groups, selects, text inputs, and textareas. A plan review form offers **Execute**,
**Compact then execute**, **Refine**, and **Save and stop**. A compact decision is recorded before
compaction starts; the Input pane shows the context map on the terminal background while it runs,
its grid filling the pane's whole body, shimmering the categories the summarizer is rewriting and
clearing their cells one category at a time while free space takes them up, then erasing the dropped
cells with a fading edge and a countdown header that stays on the committed after count while the
final map holds for about a second and Input returns; the category key names the same categories at
the top of the Stream pane for those seconds, above the live feed when the pane has room; the committed
row already in every thread carries the result, so no result line or finished card is painted. The
clears ride slight per-item delays, and the commit cuts any that have not played, so no synthetic
motion outlives the real compaction. All of the motion is foreground only: the overlay never paints a
background of its own.

![A board compaction mid-run: the Input pane shows the full-width context map with the summarizer's categories clearing item by item, the used run compacted left as free space takes their tokens, the category key at the top of the Stream pane, and the compacting marker on the bottom row](assets/compact.png)

The director's prose appears in `Oversight` as each assistant message finishes. Advisor notes appear
there too, or in the relevant `IRC` card for a worker. Advisor and system notice rows do not count as
a speaker or change which side a thread is waiting on. Compaction, status and review requests, and
form-related notices appear as labelled rules in Conversation. A failed send or form submit appears
as a temporary notice in that thread.

## Everyday tasks

| Goal | How |
| --- | --- |
| Open a thread | `Ctrl+N` in the board, or `/viboard <topic>` outside it |
| Answer a form | Select its thread; answer in Input, then submit |
| Request a status update | `Ctrl+U` on the selected thread |
| Request a review | `Ctrl+R`; the director decides whether to close the thread |
| Compact the session | `Ctrl+K` in the board; the bottom row shows `compacting…` and the Input pane shows the context map until it settles, then holds the final map for about a second and returns Input — the result is already a row in every thread. The host's own auto-compaction paints the same overlay |
| Start a plan | `Ctrl+P` or `/viboard plan <topic>` |
| Move a growing conversation into a plan | Accept the board's plan offer form in that thread |
| Decide on a plan | Submit the `Plan review` form; refine with feedback, execute, compact then execute, or save and stop |
| Steer a worker | Select its `IRC` card, type in Input, and press `Enter`; the note goes through the director |
| Change thread order | Focus Threads and press `Ctrl+S` to switch between `activity` and `created` |
| Resize panes | Drag a divider; drag the center `┼` to move both splits together |

`Ctrl+R` requests a review; it does not close the thread by itself. Plan approval also does not close
the plan thread: after implementing an approved plan, the director must close it. **Save and stop**
closes a plan without implementing it.

## Keyboard reference

| Key | Action |
| --- | --- |
| `Tab` / `Shift+Tab` | Move focus between panes and active form fields |
| `Ctrl+F` | Focus the selected thread's active form |
| `Ctrl+U` | Request a short status update |
| `Ctrl+R` | Ask the director to review the thread |
| `Ctrl+K` | Compact the session |
| `Ctrl+N` / `Ctrl+P` | Create a topic thread / planning thread |
| `Ctrl+S` | Toggle `created` / `activity` order (Threads pane) |
| `Up` / `Down` (`k` / `j`) | Select threads, scroll Conversation, or move through form fields |
| `PgUp` / `PgDn` | Page the focused pane |
| `Home` / `End` | Jump to the start or end of the focused pane |
| `Enter` | Focus Input; send from Input (empty: recall the next queued prompt); choose or advance in a form |
| `Ctrl+Up` | Recall the newest queued prompt (Input, empty composer) |
| `Shift+Enter` | Insert a newline in Input |
| `Ctrl+Enter` | Submit a form |
| `Esc` | Leave a form, then Input, then close the board |

When queued prompts exist, `Enter` on an empty composer recalls the next one for the selected thread
into Input, and `Ctrl+Up` recalls the newest. The recalled text is plain, so submitting it replies
through the ordinary path. Typing a letter while Threads has focus
moves directly to Input. The composer supports undo (`Ctrl+Z`),
selection, word deletion, yank, and up/down history. `@file` and `/command` suggestions appear above
the composer; use arrows, `Tab`, or `Enter` to accept, and `Esc` to dismiss. A paste over 1,000
characters or 10 lines is shown as one `pasted N lines · X.X KB` chip until the next edit; the draft
and sent message retain the full text. Vim mode is inert because extensions cannot access it on this
host.

The bottom chrome is three rows: a separator whose `┴` sits at the pane divider (the divider's
verticals end there), a bottom row with the keys for the focused pane as one right-justified run in
the same derived tone as a dimmed form question (the theme `dim` token when no session accent
exists), and a bottom border that carries the frame's left-to-right accent ramp like the top. The
row pads with blanks around its content: the run ends at a two-cell blank tail,
with blank fill to its left; when the run is full it drops whole tail indicators, never cutting one
mid-word, and a terminal too narrow for the leading indicator leaves the row blank. The live marker
(`sending…` or `compacting…`) takes the bottom row left-justified instead of the hints. The chrome is
always three rows, so changing focus or opening a form never resizes the panes; below seven terminal
rows the compact shape returns the hints and the marker to the bottom border, where only the rule
cells ramp and the hint glyphs keep their tone.

## Settings

Configure these in `/settings` → Plugins → omp-viboard, or from the shell:

```sh
omp plugin config set omp-viboard <knob> <value>
omp plugin config get omp-viboard <knob>
```

### Layout and thread order

| Setting | Default | Description |
| --- | ---: | --- |
| `leftColumnPercent` | 40 | Starting width of the left column, as a percent of the board (20–80). |
| `threadsPercent` | 70 | Starting share of the left column used by Threads; Stream uses the rest (20–80). |
| `conversationPercent` | 70 | Starting share of the right column used by Conversation; Input uses the rest (20–80). |
| `threadSort` | `activity` | `activity` puts the most recently active thread first within each kind; `created` puts the oldest first. |

### Reminders and deadlines

| Setting | Default | Description |
| --- | ---: | --- |
| `promptNudgeGap` | 0 | Quiet turns between ViBoard reminders. `0` reminds every turn; `2` reminds on turns 1, 4, 7… |
| `awaitNudge` | `true` | Add a next-turn reminder when the director asked a question in prose without using the board. |
| `awaitJudgeThreshold` | 70 | With a `judge` role, the 0–100 score at or above which the await reminder fires. |
| `initialReplyDeadlineSeconds` | 30 | Seconds to wait for the agent's first response after your first reply in a thread. `0` disables this deadline. |
| `initialReplyDeadlineMode` | `nudge` | `nudge` injects the reminder into the running turn; `turn` waits for the next turn boundary. |
| `successiveReplyDeadlineSeconds` | 300 | Seconds between later reminders. `0` disables this deadline. |
| `successiveReplyDeadlineMode` | `turn` | Delivery mode for later reminders: `nudge` during the turn or `turn` at the next boundary. |
| `hardUpdateDeadlineSeconds` | 600 | Maximum silence before a reminder, even in `turn` mode. `0` disables the backstop. |

The await reminder tells the director to ask in the thread that owns its question. Without a `judge`
role, a phrase heuristic checks whether the last non-empty prose line ends in `?` or an ask phrase.
With a `judge` role, its score measures whether the turn stopped and waited; the four hunger levels
score 0, 33, 67, and 100, so the default threshold of 70 admits only a turn that stopped to wait. A
judge timeout or failure falls back to the heuristic. Set `awaitNudge` to `false` to disable this
reminder.

### Drafts and session behavior

| Setting | Default | Description |
| --- | ---: | --- |
| `draftSaveDelaySeconds` | 0.8 | Typing pause before saving a draft. `0` saves on each keystroke. |
| `sessionRenameSeconds` | 300 | Seconds between session-title updates based on recent work. `0` stops ViBoard renaming. |
| `ircMirrorIdleSeconds` | 300 | How long a yielded worker's `IRC` card remains before removal. `0` keeps all mirrors. |

Renaming happens at a turn boundary after the interval, and only when the turn produced assistant
output. ViBoard asks the session's own model for a short title; it can overwrite a name you set with
`/rename`. Setting `sessionRenameSeconds` to `0` stops future ViBoard writes, but does not restore
omp's automatic naming in the current session. To hand naming back, set it to `0` and start a new
session with `/new` (or launch a fresh omp session).

Layout percentages set the starting arrangement on the next board open; you can drag dividers for
the current session. Most settings take effect the next time the board opens. Reminder, await,
rename, mirror-expiry, and deadline settings take effect from the next turn.

## Appearance

Optional `style.yaml` files control visual details. The project file takes precedence over the user
file:

- `<project>/.omp/omp-viboard/style.yaml`
- `~/.omp/agent/omp-viboard/style.yaml`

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

`frame.focus` defaults to `live`: the focused pane's boundary is accented, and Stream is accented
only while producing output. `always` keeps Stream accented at rest too; `off` restores the
whole-frame accent. `glow.cells: 0` or `glow.enabled: false` disables the junction fade. Out-of-range
values are clamped, malformed values use defaults, and unknown keys are ignored. Style is read when
a session loads, so changes require a new session or an omp restart.

## Troubleshooting

- **Mouse input does nothing.** The board temporarily enables terminal mouse capture and restores
  the setting when it closes; no setting is persisted. If clicks, scrolling, or divider drags do not
  work, check that your terminal sends mouse reports. tmux forwards the app's requested mouse modes
  even with tmux's own `mouse` option off; `set -g mouse on` is optional and adds tmux bindings. With
  capture enabled, shift-drag selects text. Keyboard navigation works without mouse reports.
- **A reply seems ignored.** While the director works, replies wait for `vibe_wait` or turn end. The
  composer says `enter sends the next queued prompt` while the selected thread has a non-deferred
  prompt queued, or `ctrl+up recalls the next queued prompt` when only deferred ones remain; `Enter`
  on an empty composer sends that thread's oldest non-deferred queued prompt at once, and `Ctrl+Up`
  recalls the newest into the composer. A reply on a thread with an unanswered form stays held until
  the form is answered or the thread is closed if it is queued. A reply sent
  while the director is idle, or while a wait is already running, goes through immediately. The
  `waiting` count means a form is blocking the director.
- **The director keeps getting reminders.** Increase `initialReplyDeadlineSeconds` or
  `successiveReplyDeadlineSeconds`, or set the relevant value to `0`. `hardUpdateDeadlineSeconds` is
  a separate backstop, including for `turn` mode.
- **A setting did not change anything.** Layout and most settings apply on the next board open;
  reminder, await, rename, mirror, and deadline settings apply from the next turn. Code changes need
  an omp restart.
- **`Shift+Enter` sends instead of making a newline.** In tmux without `extended-keys on`, it may
  arrive as plain `Enter`. Use `Alt+Enter` or `Ctrl+J`, or enable extended keys with
  `set -g extended-keys on` in a tmux version that forwards them.
- **A key conflicts with tmux.** Board shortcuts do not use tmux's `C-b` or byobu's `C-a` prefix;
  `Tab`, arrows, `PgUp`/`PgDn`, and `Esc` should arrive directly.
- **A form disappeared.** Only the newest active form in a thread is shown. Answered or replaced
  forms are not restored; ask the director to post the form again.
- **Threads are missing after resuming.** Topic, plan, and Oversight threads persist in the session.
  `IRC` mirrors are runtime-only and start empty after a resume.
- **An idle worker card disappeared.** Yielded `IRC` cards expire after `ircMirrorIdleSeconds`;
  set it to `0` to keep every mirror. Stream redraws use the host's shimmer timer.

## Development

```sh
git clone https://github.com/littlecedar/omp-viboard.git omp-viboard
cd omp-viboard
bun install
bun run check    # tsc --noEmit && bun test
```

`bun run check` is the project's only gate. See [AGENTS.md](AGENTS.md) for architecture, file map,
test layout, and conventions.
