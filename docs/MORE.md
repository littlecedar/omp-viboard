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

Closing a thread clears its reminders: the rest of that turn no longer acknowledges it, its deadline
stops counting, and a reply held for delivery is refused with an error notice naming the thread
instead of being sent without a row.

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
| `ircMirrorIdleSeconds` | 300 | How long a yielded worker's `IRC` card stays. `0` keeps all. |

A reply draft is saved when the composer closes, the thread switches, or a turn boundary arrives;
typing itself writes nothing. The old delay setting is still accepted so existing configs load.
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
implementation workers. A worker bound to an unapproved plan may research and write its
`local://` plan file, but working-tree edits are refused before they run; a write that still slips
through adds a notice to the plan thread. The binding follows the spawn or task brief, a steer, the
worker's opening prompt, or its read of the plan file, and it reaches that worker's descendants.
Approving or closing the plan releases it. Undecided plans cannot close directly: ask the director
to propose and choose **Save and stop**, or abandon the plan. An unanswered form also blocks a
proposal. The drafting worker writes the plan to a file; the director checks that file, then posts
it whole for your decision. A plan too large for one review is refused, not shortened, and must be
split into child plans.

A proposal can bring its open questions with it. When it does, the form asks them instead of
offering execute, refine, and save; submitting your answers is a refine, and the next draft settles
them. A plan that raises a question without asking it on that form is refused. The review and offer
forms take no typed answer: execute, refine, and save (or move and keep) are the whole choice.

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
- A single-line input starting with `/` that names a known host command is not sent to the director:
  a command the host marks inline runs in place over the board, anything else closes the board with
  the whole command (arguments included) prefilled in omp's own composer, where `Enter` runs it. The
  known names come from the host's command list plus the session's file prompts and commands, so
  `skill:<name>` and namespaced file commands work. An unknown name, and any multi-line buffer, is
  sent as an ordinary reply.
- ViBoard runs `/goal`, `/vibe`, `/loop`, `/rename <title>`, and `/btw <question>` in place; bare
  `/rename` and `/btw`, and every other known host command, use the handoff above except the five
  below.
- Five names stay in the board instead of handing off. `/plan <brief>` opens a plan thread and
  selects it, the board's plan surface where the host's plan-mode toggle cannot run: the title is
  the brief's first sentence, the whole text is its opening message, and the plan file name is
  derived from the title (sanitized, cut to 64 characters, numbered until free) so a brief is never
  refused. `/plan-review` selects the newest plan whose review form is still undecided and puts the
  caret in that form.
  `/compact [mode] [focus]` and `/handoff [--local|focus]` run a compaction when the session is
  idle and queue it for the end of the turn otherwise; `--local` writes a model-free continuation
  brief and paints its path, calling no model. `/shake [elide|images|thinking]` trims the context
  and paints the host's summary as a `Context` row. These shadow the host commands only while the
  board is open.
- `Enter` on an empty composer sends the oldest non-deferred queued prompt now; its row lands and
  the band entry clears. `Ctrl+Up` recalls the newest into Input as plain text; the next `Enter`
  sends it as an ordinary reply, and a recall leaves no row behind. The placeholder reads
  `enter sends the next queued prompt`, or `ctrl+up recalls the next queued prompt` when only
  deferred remain.
- A queued reply on a thread with an unanswered form waits until the form is answered or the thread
  closes. A queued form answer goes to the front.
- A plan decision (Execute, Refine, Save) is queued like any answer: the card says
  `1 response queued` and the stage stays review until the director receives it. Reload or a session
  switch drops pending text, including a queued decision; the form reopens and you decide again.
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

The director's prose appears in `Oversight` as each assistant message finishes; advisor notes appear
there or in the relevant `IRC` card. Advisor and system notices do not count as a speaker or change
the waiting side. Compaction, status, review, and form notices appear as labelled rules in
Conversation; a failed request is one `Error` rule in `General`, never the director's words; a
failed send or submit appears as a temporary notice.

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
