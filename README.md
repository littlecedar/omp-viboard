# ViBoard

**asynchronous, threaded, cybernetic harness for oh-my-pi vibe mode.**

Thread your ideas into topics. Refine your noise into plans. Answer when it suits you. One thought or 100, the agent lifts your signal.

`/vibe` sessions are one stream, endless scrolling, impossible focus: questions get lost, ambiguities rot quality, the noise floor ramps.

**ViBoard** untangles your mind. Forms capture thoughts. Threads focus humans. Queues focus agents. And you surf the vibes.

> Public omp extension · AGPL-3.0-only · TypeScript source, no build step

![ViBoard at 120 columns. left-right-top-bottom. Threads pane with counts, deadlines, spend. top border with counts, sort, branch, session name. Conversation pane brings discussion. Stream pane with model and token rate,  Input pane with the context gauge, queues, and forms. the active field's block shines](assets/form.png)

Four panes, no ceremony:

- **Threads** -- type, status, spend. Update deadline counts down.
- **Conversation** -- thread record, persists across reloads.
- **Stream** -- model, accessories, token rate.
- **Input** -- reply, steer, or answer. context gauge and queue.

## Get In

1. Add the public marketplace, install ViBoard:

```sh
omp plugin marketplace add https://github.com/littlecedar/omp-viboard.git
omp plugin install omp-viboard@viboard
```

2. `omp plugin list` shows `omp-viboard@viboard`. 
3. restart omp.
4. open the `/viboard`.

### Unattended Upgrades

`omp config set marketplace.autoUpdate auto` refreshes catalogs older than 24 hours at startup and installs newer versions; the default `notify` mode only writes a debug log.

## Why it Feels Different

**Asks and Answers never block the board.** Answer the Director's questions whenever you want. Your replies are queued and ship on safe turn boundaries. You can't overload the Director.

**Topics incubate plans**. A topic is for yapping, not waiting. As ideas take shape, Director will prompt when it's time to make a plan.

**Plan while the board keeps moving** Plan threads catch ambiguity and contradictions to help you to refine your thoughts. Draft, argue, refine your way to durable specifications. Questions all suck? Tap `Esc` and reply. Director will revise and try again. Tap `Esc` by mistake? All good: your answers were saved. The next form will have them!

**Workers you can steer, safely.** An `IRC` card mirrors a running subagent. Director relays your steers.

A topic that outgrows itself gets a `move` / `keep` form. **Move it into a plan thread** keeps id, history, drafts, and queue while it drafts; **Keep talking here** leaves it a topic. Replies wait while the offer is open.

## Everyday Moves

**ViBoard uses the standard omp composer, with some tweaks.**

| Goal | How |
| --- | --- |
| Open a thread | `Ctrl+N`, or `/viboard <topic>` outside |
| Answer a form | Select its thread|
| Status update | `Ctrl+U` |
| Review to close | `Ctrl+R`; Director decides when to close a thread|
| Compact | `Ctrl+K`; the map shows until it settles |
| Start a plan | `Ctrl+P` or `/viboard plan <topic>` |
| Steer a worker | Select its `IRC` card, type, press `Enter` |
| Change thread order | Focus Threads, `Ctrl+S` toggles `activity` / `created` |
| Resize panes | Drag a divider; the center `┼` moves both splits |

## Make It Yours

Set these in `/settings` → Plugins → omp-viboard, or from the shell:

```sh
omp plugin config set omp-viboard <knob> <value>
omp plugin config get omp-viboard <knob>
```

### Layout and Thread Order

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

### Context Control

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

### Drafts and Session Behavior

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


## When Something Feels Off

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

## How It Works

### Thread Roles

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

### Queue and Deferred Prompts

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

### Compaction and Notices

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

## Other Ways In

#### Specific Release

No marketplace, static, bare install:

```sh
omp plugin install https://github.com/littlecedar/omp-viboard.git#v0.52.0
```

#### Dangerzone

*It will certainly break sometimes.*

Drop the tag fragment to follow `main`:
```sh
omp plugin install https://github.com/littlecedar/omp-viboard.git
omp plugin marketplace update viboard
omp plugin upgrade omp-viboard
```

`omp update --plugins --check` reads cached catalogs, so always `omp plugin marketplace update viboard` first. **A direct tag install does not update on its own!**

#### Local Dev Linked Checkout

```sh
bun install && omp plugin link "$(pwd)"
```

Or one-off run with:

```sh
omp --extension ./src/extension.ts
```

## Get Out

Want to uninstall?

```sh
omp plugin uninstall omp-viboard
```

## Development

```sh
git clone https://github.com/littlecedar/omp-viboard.git omp-viboard
cd omp-viboard
bun install
bun run check    # tsc --noEmit && bun test
```

`bun run check` is the project's only gate. See [AGENTS.md](AGENTS.md) for architecture, file map,
test layout, and conventions.
