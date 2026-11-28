# ViBoard

Threaded, non-blocking conversations with the vibe-mode director: it asks in threads, you answer when you get a moment, and the work keeps moving.

A plain vibe-mode session is one stream — a question stops everything until you answer it. ViBoard gives that agent a four-pane board instead: each topic is a thread with its own history, questions can arrive as small forms, and nothing waits on you. Your answers reach the director as ordinary messages when it is next free.

**Status:** private omp extension, AGPL-3.0. TypeScript source, no build step.

## At a glance

![ViBoard at 120 columns: thread cards and the live stream on the left, the selected thread's conversation and the composer on the right](docs/board.png)

The board at 120 columns. Cards carry their type token (`OVERSIGHT`, `PLAN`, `TOPIC`, `IRC`), their spend and a status row; the selected card wears the accent `▌` gutter, and while a thread owes you a reply its `mm:ss` countdown sits right after the id — a parked `IRC` mirror counts its remaining time before expiry in that same slot. The top border carries the open and awaiting counts, the sort order, the working directory, the git branch and the session name; above Stream sit the model, the advisor mark and the live token rate, and above Input the context usage.

![The same board with a release-window form open in the Input pane](docs/form.png)

A form takes over the Input pane: each field is its own framed block, the active field wears the accent border, and the footer swaps to the form keys. `Tab` walks fields, `Enter`/`Space` choose or keep a value and move on, `Ctrl+Enter` submits, `Esc` leaves the form.

## Install

```sh
bun install
omp plugin link "$(pwd)"
```

Restart omp. For a one-off development run without linking: `omp --extension ./src/extension.ts`. Remove it with `omp plugin uninstall omp-viboard`.

## First run

1. Start omp in your project and enter vibe mode: `/vibe` (or `/vibe <prompt>`).
2. Open the board: `/viboard`. On a fresh session this creates the `Oversight` thread, named `General`, and leaves you in the Input pane.
3. The director opens threads as it has questions. Type in Input and press Enter to reply; while the director works the reply is held and arrives at its next wait or when the turn ends. Press Enter again on the empty line to send the newest held reply now.
4. `Esc` closes the board. `/viboard` reopens it where you left off, and a one-line heading above the editor shows `ViBoard · 2 threads · 1 plan · 1 waiting`.

`/viboard <topic>` opens a thread on that topic immediately; `/viboard plan <topic>` opens a planning thread.

## Core ideas

- **Threads.** One topic per thread. Several refine in parallel while the director works; settled ones get closed.
- **Kinds.** `TOPIC` a general conversation, `PLAN` a planning thread, `IRC` a read-only looking glass into a running subagent, `OVERSIGHT` the one permanent cross-cutting thread. A plan is not approved while drafting or in review: the director is told not to spawn or steer implementation workers for it, and if a marked worker edits or writes anyway, the thread records a notice row. While a form on the thread is unanswered, `propose` is refused so the review form never replaces the question.
- **Forms.** A message can carry a form — radios, checkboxes, selects, text fields. The selected thread's latest form takes over the Input pane; fill it when convenient and Submit. A plan review's compact decision records your answer first, then shows `Compacting…` in the pane until the compaction settles.
- **Replies are queued while it works.** A reply is held and delivered when the director calls `vibe_wait` or its turn ends, so it never cuts off a tool mid-step. A reply sent while a wait already runs goes in at once. Press Enter again on an empty line to ship the newest held reply now, even one a form is holding. A form answer jumps the queue ahead of replies already waiting, and replies on a thread with an open form wait until you answer it. A form answer also asks it to answer in that thread, since you read threads and not the stream. Deadline nudges and the `ctrl-u` status request stay asides, so they wait for a step boundary.
- **Stream is live, Conversation is the record.** Stream shows the current answer, thinking and tool calls; Conversation keeps the thread's messages and survives a reload. The director's prose lands in `Oversight` as each assistant message finishes, not only when the turn ends. The host's advisor notes land in `Oversight`, and a worker's notes in its `IRC` card, as `Advisor` rows; they never count as a side, so they move no waiting word or deadline. System rows — a compaction, a `ctrl-u` status request, a `ctrl-r` review request, a reply sent from the composer while the thread's form is still active — draw as a labelled notice rule, never as a speaker. A failed send or form submit shows as a notice row in that thread's conversation.

## Everyday tasks

| I want to… | Do this |
| --- | --- |
| Open a thread | `ctrl-n` in the board, or `/viboard <topic>` outside it |
| Answer a form | Select the thread; the form is in Input. Click an option, or `Tab`/arrows and `Space`, then Submit |
| Ask for status | `ctrl-u` on the selected thread |
| Ask for a review | `ctrl-r`; the director reviews the thread and closes it if settled |
| Start planning | `ctrl-p`, or `/viboard plan <topic>` |
| Approve or refine a plan | Answer the `Plan review` form: execute, compact then execute, refine with feedback, or save and stop |
| Steer a worker | Select its `IRC` card, type, Enter; your note goes via the director |
| Read the status strip | Top border: open and awaiting counts, sort order, path/git, session name. Above Stream, right edge: live t/s. Above Input: context usage and held-input counts |
| Close a thread | `ctrl-r` and let the director decide, or ask it in the thread |

## Keys

| Key | Action |
| --- | --- |
| `Tab` / `Shift+Tab` | Move focus between Threads, Conversation, Input and an active form |
| `Ctrl-F` | Focus the selected thread's active form |
| `Ctrl-R` | Ask the director to review the thread and close it if settled |
| `Ctrl-U` | Ask for a short status update on the thread |
| `Ctrl-N` | New thread |
| `Ctrl-P` | New planning thread |
| `Ctrl-S` | Toggle thread order (`created` / `activity`) from the Threads pane |
| `Up` / `Down` (`k` / `j`) | Select a thread, scroll the conversation, or move between form fields |
| `PgUp` / `PgDn` | Page the focused pane |
| `Home` / `End` | Jump to the start or end of the focused pane |
| `Enter` | Focus Input; in Input, send (`Shift+Enter` for a newline); on an empty line with input held, send the newest held reply now; in a form, choose or advance |
| `Esc` | Leave a form, then Input, then close the board |

Typing a letter while the Threads pane has focus moves straight into Input. Input is the board's own editor on a host `<editor>` field: undo (`ctrl+z`), selection, word deletes, yank and up/down history work; `@file` and `/command` completion pop up above the composer (`up`/`down`, `tab`/`enter` accept, `esc` dismiss). A large paste (over 1000 characters or 10 lines) stays whole in the draft and the sent reply but draws as one `pasted N lines · X.X KB` chip until the next edit. Vim mode is not available to extensions on this host and stays inert.

## Settings

All fifteen knobs live in `/settings` → Plugins → omp-viboard, or from the shell with `omp plugin config set omp-viboard <knob> <value>` (read one back with `… get`).

| Knob | Default | Meaning |
| --- | --- | --- |
| `draftSaveDelaySeconds` | 0.8 | Seconds of typing pause before a draft is saved (0 saves on every keystroke) |
| `promptNudgeGap` | 0 | Quiet turns between reminders: 0 reminds every turn, 2 reminds on turns 1, 4, 7… |
| `sessionRenameSeconds` | 300 | Seconds between session renames from recent work (0 lets omp name it) |
| `ircMirrorIdleSeconds` | 300 | Seconds a yielded worker's `IRC` card stays before it is dropped (0 keeps all) |
| `initialReplyDeadlineSeconds` | 30 | Seconds to wait for the agent's first reply to a new message |
| `successiveReplyDeadlineSeconds` | 300 | Seconds between later reminders while the agent works on a thread |
| `hardUpdateDeadlineSeconds` | 600 | Ceiling on silence: one reminder after this long, whatever the delivery mode |
| `initialReplyDeadlineMode` | `nudge` | `nudge` reminds inside the running turn; `turn` waits for the next turn |
| `successiveReplyDeadlineMode` | `turn` | Same choice for later reminders |
| `awaitNudge` | on | One reminder on the next turn when the agent asked you in prose without a board call |
| `awaitJudgeThreshold` | 70 | With a `judge` role, the 0–100 hunger score at or above which that reminder fires |
| `leftColumnPercent` | 40 | Starting width of the left column (20–80) |
| `threadsPercent` | 70 | Starting share of the left column taken by Threads (20–80) |
| `conversationPercent` | 70 | Starting share of the right column taken by Conversation (20–80) |
| `threadSort` | `activity` | `activity` (default) puts the busiest on top; `created` runs each kind group oldest first |

Drag any internal divider to resize for the session; grab the `┼` in the middle to move both splits together. The percentages set the starting layout on the next open. Most other settings also apply on the next board open — the prompt and await nudges, rename, mirror and deadline knobs apply from the next turn.

**Await nudge.** When a turn ends by asking you something in prose and makes no `viboard` call, the next turn's prompt tells it to ask in the thread that owns the question. Without a `judge` model role, a phrase heuristic decides: the last non-empty prose line ending in `?` or an ask phrase. With a `judge` role configured, that model scores how much the turn stops and waits (0–100) and the note fires at `awaitJudgeThreshold`; the four hunger levels score 0/33/67/100, so 70 admits only a turn that stopped to wait. A judge failure or timeout falls back to the heuristic, and `awaitNudge: false` turns the whole thing off.

**Session renaming.** Once `sessionRenameSeconds` has passed, the next turn that produced output asks the session's own model for a short title and renames the session, so the status line and resume picker follow the actual work. This overwrites any name, including one you set with `/rename`. Set the knob to `0` to stop it — but a session already named by ViBoard stays named until you start a new one (`/new`, or a fresh `omp`), because the host will not take an `auto` title back.

## Styling

Two optional files tune the visual constants; the project file wins:

- `<project>/.omp/omp-viboard/style.yaml`
- `~/.omp/agent/omp-viboard/style.yaml`

```yaml
brand:
  from: "#ff2fd6"   # gradient start; it ends on the theme's border colour
  capBoost: 0.35    # 0..1, how far capitals lift toward white
glow:
  cells: 6          # 0..12 cells of accent fading out beside each junction
  enabled: true
frame:
  focus: live       # live (default): the focused pane, and Stream only while it produces output
                    # always: the focused pane and the Stream pane, even at rest
                    # off: the whole frame, the old look
```

Malformed values fall back to these defaults, out-of-range values are clamped, unknown keys are ignored, and `cells: 0` or `enabled: false` turns the fade off. `frame.focus` defaults to `live`: the accent lights the focused pane's boundary (Threads, Conversation, or Input where a form draws) and Stream's, the latter only while the stream is producing output. `always` keeps Stream lit at rest too, `off` restores the old whole-frame accent byte for byte, and junk falls back to `live`. The file is read when a session loads, so edits land on a new session or an omp restart.

## Troubleshooting

- **Mouse does nothing.** The board turns terminal mouse capture on for as long as it is open, so wheel, click, divider drags, scrollbar thumb drags and track clicks (a click above or below the thumb pages) work without touching any setting: the write is in-memory only (the host's runtime-override layer for `tui.mouse`), and closing the board puts the setting back exactly as your config has it — `omp config get tui.mouse` still reports the file's value while the board is open. If nothing responds, the terminal is not delivering reports: tmux needs no setting — it forwards the app's requested mouse modes even with its own `mouse` option off (verified on tmux 3.8 with a pty probe; the forwarding path exists since 2.9), and `set -g mouse on` is optional and only adds tmux's own bindings. With capture on, shift-drag selects text. Keyboard reaches every pane without any of it.
- **My reply seems ignored.** While the director works, a reply is queued and the composer hint says `press enter again to send your last as a nudge/steer`; it arrives at the director's next `vibe_wait` or when its turn ends, and a second Enter ships the newest one at once. `ctrl-u` asks for a status line; the `waiting` count in the heading means a form is blocking the director.
- **The director keeps nagging me.** That is the reply deadlines. Raise `initialReplyDeadlineSeconds` / `successiveReplyDeadlineSeconds`, or set them to 0. `hardUpdateDeadlineSeconds` is the backstop that fires even in `turn` mode.
- **A setting did nothing.** Layout and most knobs apply on the next board open; a code change needs a restart of omp to load.
- **Shift+Enter submits instead of adding a line.** Under tmux without `extended-keys on`, shift+Enter arrives as a plain Enter, which sends. Use `alt+enter` or `ctrl+j` for a newline, or enable extended keys (`set -g extended-keys on`, with a tmux new enough to forward them).
- **Keys conflict with tmux.** No board key uses tmux's `C-b` or byobu's `C-a` prefix, so `Tab`, arrows, `PgUp`/`PgDn` and `Esc` arrive directly.
- **My form vanished.** Only the newest active form per thread is painted; an answered or superseded form does not come back. Ask the director to post it again.
- **Threads are missing after a resume.** Ask, plan and Oversight threads persist in the session; `IRC` mirrors are runtime-only and start empty.
- **The board feels slow to update while a worker runs.** Repaints ride the host's shimmer timer; a quiet board still expires stale `IRC` cards.

## Development

```sh
bun install
bun run check    # tsc --noEmit && bun test
```

`bun run check` is the only gate. Architecture, file map, test layout and conventions live in [AGENTS.md](AGENTS.md).
