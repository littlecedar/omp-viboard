# ViBoard

**Threaded, non-blocking conversations for omp vibe mode.**

The director asks in threads. Answer when it suits you. The work keeps moving.

A plain vibe session is one stream: every question parks the work until you reply. ViBoard gives
you four panes, one history per topic, forms for the fiddly questions, and replies that land at the
next safe handoff.

> Public omp extension · AGPL-3.0-only · TypeScript source, no build step

## contents

- [Quickstart](#quickstart)
- [The board](#the-board)
- [Why it feels different](#why-it-feels-different)
- [Everyday moves](#everyday-moves)
- [Keys](#keys)
- [Make it yours](#make-it-yours)
- [When something feels off](#when-something-feels-off)
- [How it works](#how-it-works)
- [Development](#development)

## Quickstart

Add the public marketplace once, then install ViBoard:

```sh
omp plugin marketplace add https://github.com/littlecedar/omp-viboard.git
omp plugin install omp-viboard@viboard
```

The marketplace is named `viboard`; `omp plugin list` shows `omp-viboard@viboard`. It installs from
the public repository with no local checkout. Restart omp, enter vibe mode with `/vibe` (or
`/vibe <prompt>`), then open the board with `/viboard`. A fresh session gets the permanent
`Oversight` thread, displayed as `General`, with Input focused.

Type and press `Enter`. Replies queue while the director works and land at its next `vibe_wait` or
turn end. `Enter` on an empty composer sends the oldest non-deferred queued prompt; `Ctrl+Up`
recalls the newest.

`Esc` closes the board; `/viboard` reopens it. Outside, `/viboard <topic>` opens a topic and
`/viboard plan <topic>` a planning thread; inside, `Ctrl+N` and `Ctrl+P`.

### Other ways in

Install a specific release without the marketplace:

```sh
omp plugin install https://github.com/littlecedar/omp-viboard.git#v0.52.0
```

Drop the tag fragment to follow `main`, which may break between releases. Advance with
`omp plugin marketplace update viboard`, then `omp plugin upgrade omp-viboard`.
`omp update --plugins --check` reads cached catalogs, so update first; a direct tag install does not
advance on its own.

Unattended upgrades: `omp config set marketplace.autoUpdate auto` refreshes catalogs older than 24
hours at startup and installs newer versions; the default `notify` mode only writes a debug log.

A marketplace install refuses a runtime name another install owns. Remove a direct tag first with
`omp plugin uninstall omp-viboard`, which also removes ViBoard later.

Linked checkout: `bun install && omp plugin link "$(pwd)"`. One-off run:
`omp --extension ./src/extension.ts`.

## The board

![ViBoard at 120 columns: thread cards with counts, deadlines, and spend; the top border with counts, sort, branch, and session name; the Stream strip with the model and token rate; the Input strip with the context gauge; the bottom row with key hints](assets/board.png)

Four panes, no ceremony:

- **Threads** — conversations, type, status, spend. An armed deadline counts down; unread director
  or advisor rows paint `[t#]` in the accent until selected. `IRC` never flags.
- **Stream** — model, thinking level, advisor icon, token rate.
- **Conversation** — the thread record, persisted across reloads.
- **Input** — reply, steer, or answer; its strip carries the context gauge.

The top border carries open and waiting counts, sort order, cwd, branch, session name.

![An ask form in Input: a radio group with an Other row, a select, a text field, a textarea; the active field's block shines](assets/form.png)

Forms open in Input under a thin rule. Each field gets a framed block, a dim `n/M` counter, and
chrome ramped from the session accent to the frame's quiet colour. The active block shines
brightest; the rest start a third of the way in and stay faint. No gold, no theme text.

`Tab`/`Shift+Tab` moves between fields and Submit and wraps. `Enter`/`Space` chooses; `Ctrl+Enter`
submits. Arrows skip disabled options; tall forms mark hidden rows with `▾ N more`. `Esc` leaves.

## Why it feels different

**Answers never block the work.** Replies queue while the director works and ship at the next
`vibe_wait` or turn end. A pending reply shows its age.

**Forms, not interrogations.** A form asks once and records the answer. Form answers ask the
director to respond in that thread. Leave it with `Esc` and reply; the reply asks the director to
revise the form if the question changed. The form stays open, and switching threads and back keeps
what you have typed; a replacement form keeps the answers to the questions it still asks.

**Plans while the work continues.** A plan is a proposal and your decision, not a stop sign. Draft
it, argue, approve; the rest of the board keeps moving.

**Workers you can steer.** An `IRC` card mirrors a running subagent, read-only. Select it, type,
press `Enter`; the note goes through the director. Mirrors do not survive a resume.

A topic that outgrows itself gets a `move` / `keep` form. **Move it into a plan thread** keeps id,
history, drafts, and queue while it drafts; **Keep talking here** leaves it a topic. Replies wait
while the offer is open.

## Everyday moves

| Goal | How |
| --- | --- |
| Open a thread | `Ctrl+N`, or `/viboard <topic>` outside |
| Answer a form | Select its thread, answer, submit |
| Status update | `Ctrl+U` |
| Request a review | `Ctrl+R`; the director decides whether to close |
| Compact | `Ctrl+K`; the map shows until it settles |
| Start a plan | `Ctrl+P` or `/viboard plan <topic>` |
| Move into a plan | Accept the plan offer |
| Decide a plan | `Plan review`: refine, execute, compact then execute, or save and stop |
| Steer a worker | Select its `IRC` card, type, press `Enter` |
| Change thread order | Focus Threads, `Ctrl+S` toggles `activity` / `created` |
| Resize panes | Drag a divider; the center `┼` moves both splits |

`Ctrl+R` requests a review; it does not close the thread. Plan approval does not close the plan
thread either: after implementing, the director must close it. **Save and stop** closes a plan
without implementing it.

## Keys

| Key | Action |
| --- | --- |
| `Tab` / `Shift+Tab` | Move focus (panes, form fields) |
| `Ctrl+F` | Focus the active form |
| `Ctrl+U` | Status update |
| `Ctrl+R` | Request a review |
| `Ctrl+K` | Compact |
| `Ctrl+N` / `Ctrl+P` | New topic / plan thread |
| `Ctrl+S` | Toggle `created` / `activity` |
| `Up` / `Down` (`k` / `j`) | Select, scroll, move form fields |
| `PgUp` / `PgDn` | Page the focused pane |
| `Home` / `End` | Jump to start or end |
| `Enter` | Focus Input; send (empty: recall next queued); choose or advance in a form |
| `Ctrl+Up` | Recall the newest queued prompt |
| `Shift+Enter` | Newline |
| `Ctrl+Enter` | Submit a form |
| `Esc` | Leave form, then Input, then board |

Typing a letter while Threads has focus moves to Input.

Composer: undo (`Ctrl+Z`), selection, word deletion, yank, and up/down history. `@` mentions and
`/command` suggestions accept with arrows, `Tab`, or `Enter`, dismiss with `Esc`. A bare `@` shows
every host scope (files, models, chat, git, MCP, SSH, secrets); `Tab`/`Shift+Tab` walk them, and
`@` paths quote themselves when they contain spaces. `:smile:` expands to its emoji as you type; a
description-only `/command` row submits the typed text on `Enter`. A paste over 1,000
characters or 10 lines shows one `pasted N lines · X.X KB` chip until the next edit; the draft and
sent message keep the full text. Vim mode is inert: extensions cannot reach it here.

Bottom chrome is three rows. The separator carries `┴` at the divider. The bottom row carries the
focused pane's keys right-justified in the dimmed-question tone (theme `dim` without an accent).
The border carries the frame's accent ramp. The run ends at a two-cell blank tail; when full it
drops whole indicators, and a narrow terminal leaves the row blank. `sending…`/`compacting…` takes
the row left-justified instead of the hints. Always three rows, so focus and forms never resize.
Below seven rows the hints and marker return to the bottom border, where only the rule cells ramp
and the hint glyphs keep their tone.

## Make it yours

Set these in `/settings` → Plugins → omp-viboard, or from the shell:

```sh
omp plugin config set omp-viboard <knob> <value>
omp plugin config get omp-viboard <knob>
```

### Layout and thread order

| Setting | Default | Description |
| --- | ---: | --- |
| `leftColumnPercent` | 40 | Left column width at open, percent (20–80). |
| `threadsPercent` | 70 | Threads' share of the left column; Stream takes the rest (20–80). |
| `conversationPercent` | 70 | Conversation's share of the right column; Input takes the rest (20–80). |
| `threadSort` | `activity` | `activity`: newest first within each kind. `created`: oldest first. |

### Reminders and deadlines

| Setting | Default | Description |
| --- | ---: | --- |
| `promptNudgeGap` | 0 | Quiet turns between reminders. `0` every turn; `2` on turns 1, 4, 7… |
| `awaitNudge` | `true` | Remind when the director asked in prose without the board. |
| `awaitJudgeThreshold` | 70 | With `judge`, the 0–100 score that fires the await reminder. |
| `initialReplyDeadlineSeconds` | 30 | Seconds for the first response after your first reply. `0` disables. |
| `initialReplyDeadlineMode` | `nudge` | `nudge`: during the turn. `turn`: next boundary. |
| `successiveReplyDeadlineSeconds` | 300 | Seconds between later reminders. `0` disables. |
| `successiveReplyDeadlineMode` | `turn` | Later reminders: `nudge` during the turn or `turn` at the boundary. |
| `hardUpdateDeadlineSeconds` | 600 | Maximum silence before a reminder, even in `turn` mode. `0` disables. |

The await reminder tells the director to ask in the owning thread. Without `judge`, a heuristic
checks the last prose line for `?` or an ask phrase. With `judge`, its score measures whether the
turn stopped and waited. The four hunger levels score 0, 33, 67, and 100, so the default 70 admits
only a stop. A timeout falls back to the heuristic. `awaitNudge: false` disables it.

### Context control

| Setting | Default | Description |
| --- | ---: | --- |
| `contextTool` | `true` | Let the director thin finished tool output and pin facts with the `context` tool. Off refuses every action and hides its skill. |

The `context` tool gives the director its own view of the window. `status` reports used, free and
compaction-threshold tokens plus the largest elidable entries; `elide` replaces chosen tool output or
messages with a one-line stand-in in the next request; `pin` carries a fact into the next summary;
`restore` brings content back; `compact` queues a compaction with an optional focus for the end of
the turn. Nothing is deleted — history keeps every message, and the marks are a per-request view.
Every number is the host's own token estimate, never a gateway or a bill; without a priced provider
the board reports tokens, not currency. Repeated misuse (the same anchor elided twice in a turn,
elides split across calls, restoring what was just elided, threshold crossings without compacting,
status loops) earns two warnings and then revokes the tool for the session; a new session starts
clean.

### Drafts and session behavior

| Setting | Default | Description |
| --- | ---: | --- |
| `draftSaveDelaySeconds` | 0.8 | Typing pause before the draft saves. `0` every keystroke. |
| `sessionRenameSeconds` | 300 | Seconds between session-title updates. `0` stops renaming. |
| `ircMirrorIdleSeconds` | 300 | How long a yielded worker's `IRC` card stays. `0` keeps all. |

Renaming happens at a turn boundary after the interval, only when the turn produced assistant
output. ViBoard asks the session's model and can overwrite `/rename`. `sessionRenameSeconds: 0`
stops future writes but does not restore omp's automatic naming in this session; set `0` and start
`/new` to hand it back.

Layout applies next open; drag dividers for this session. Most settings wait for the next open.
Reminders, await, rename, mirror expiry, and deadlines apply from the next turn.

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

## When something feels off

- **Mouse input does nothing.** Mouse capture is temporary and restored on close. Check your
  terminal sends mouse reports; tmux forwards the requested modes even with `mouse` off, and
  `set -g mouse on` only adds tmux bindings. Shift-drag selects. Keyboard works without reports.
- **A reply seems ignored.** While the director works, replies wait for `vibe_wait` or turn end; an
  idle director or running wait takes them now. A reply on a thread with an unanswered form stays
  held until the form is answered or the thread closes. `waiting` means a form blocks the director.
  See [queue rules](#queue-and-deferred-prompts).
- **The director keeps getting reminders.** Increase `initialReplyDeadlineSeconds` or
  `successiveReplyDeadlineSeconds`, or set the relevant value to `0`. `hardUpdateDeadlineSeconds`
  is a separate backstop, including for `turn` mode.
- **A setting did not change anything.** Layout and most settings apply next open; reminders,
  await, rename, mirror, and deadlines apply from the next turn. Code changes need an omp restart.
- **`Shift+Enter` sends instead of making a newline.** In tmux without `extended-keys on`, it may
  arrive as plain `Enter`. Use `Alt+Enter` or `Ctrl+J`, or enable `set -g extended-keys on` in a
  tmux version that forwards them.
- **A key conflicts with tmux.** Board shortcuts avoid tmux's `C-b` and byobu's `C-a`; `Tab`,
  arrows, `PgUp`/`PgDn`, and `Esc` arrive directly.
- **A form disappeared.** Only the newest active form is shown; answered or replaced forms are not
  restored. Ask the director to post it again.
- **Threads are missing after resuming.** Topic, plan, and Oversight threads persist; `IRC` mirrors
  are runtime-only and start empty.
- **An idle worker card disappeared.** Yielded `IRC` cards expire after `ircMirrorIdleSeconds`; set
  it to `0` to keep every mirror. Stream redraws use the host's shimmer timer.

## How it works

### Thread roles

- `TOPIC` — one topic; several can progress in parallel.
- `PLAN` — a proposal and your decision.
- `IRC` — a read-only subagent mirror, runtime only.
- `OVERSIGHT` — the permanent cross-cutting thread, displayed as `General`.

### Plans

An undecided plan is not approval. While drafting or in review, the director will not start or steer
implementation workers. A marked worker that edits before approval adds a notice to the plan thread.
Undecided plans cannot close directly: ask the director to propose and choose **Save and stop**, or
abandon the plan. An unanswered form also blocks `propose`.

A proposal can bring its open questions with it. When it does, the form asks them instead of
offering execute, refine, and save; submitting your answers is a refine, and the next draft settles
them. A plan that raises a question without asking it on that form is refused.

A plan arriving while its thread is open and selected moves Conversation to the top. Opening,
resuming, or switching to review starts at its newest row. Later replies never jump it back.

### Queue and deferred prompts

- Replies sent while the director works wait for its next `vibe_wait` or turn end; a reply sent
  while a wait runs goes through immediately.
- An unsent reply is not in the conversation yet: it waits in a muted band below the messages, in
  queue order, with a live `queued for:` age. Its row lands at the send, and the band entry goes
  with it. The band is view-only: `read`, `list` and the card summary never show unsent text.
- A line starting with `->` is deferred. `Enter` sends the unmarked lines as one reply, then queues
  each `->` line in order with the marker stripped. A bare `->` refuses the whole buffer. Deferred
  prompts always queue, never ship on an empty `Enter`, and ship at the next delivery point.
- `Enter` on an empty composer sends the oldest non-deferred queued prompt now; its row lands and
  the band entry clears. `Ctrl+Up` recalls the newest into Input as plain text; the next `Enter`
  sends it as an ordinary reply, and a recall leaves no row behind. The placeholder reads
  `enter sends the next queued prompt`, or `ctrl+up recalls the next queued prompt` when only
  deferred remain.
- A queued reply on a thread with an unanswered form waits until the form is answered or the thread
  closes. A queued form answer goes to the front.
- A plan decision (Execute, Compact, Refine, Save) is queued like any answer: the card and stage keep
  saying `waiting for you` / review until the director receives it. Only Compact then execute records
  immediately, before its compaction. Reload or a session switch drops pending text, including a
  queued decision; the form reopens and you decide again.
- Deadline reminders and `Ctrl+U` status requests are asides; they do not cut into a tool step.

### Compaction and notices

![A compaction mid-run: the context map in Input, categories clearing, the category key at the top of Stream, and the compacting marker](assets/compact.png)

A compact decision is recorded before compaction starts. Input shows the context map on the terminal
background. The grid fills the pane's whole body and shimmers the categories being rewritten. It
clears them one at a time while free space takes their tokens, then erases dropped cells with a
fading edge. A countdown header holds on the committed after count while the final map stays about a
second and Input returns. The category key names the same categories at the top of Stream above the
live feed when there is room. The committed row already in every thread carries the result, so no
result line or finished card is painted. Clears ride slight per-item delays; the commit cuts any
unplayed. Foreground only. The host's own auto-compaction paints the same overlay.

The director's prose appears in `Oversight` as each assistant message finishes; advisor notes appear
there or in the relevant `IRC` card. Advisor and system notices do not count as a speaker or change
the waiting side. Compaction, status, review, and form notices appear as labelled rules in
Conversation; a failed send or submit appears as a temporary notice.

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

`bun run check` is the project's only gate. See [AGENTS.md](AGENTS.md) for architecture, file map,
test layout, and conventions.
