# omp-viboard

Threaded, non-blocking conversations with the vibe-mode director. Each thread is one discussion topic; multiple threads refine in parallel while the director keeps working. A director message may carry an HTML form, answered inline in the board when the operator has time.

## Install

From this repository:

```sh
bun install
omp plugin link "$(pwd)"
```

Restart omp so it loads the plugin. For development without linking:

```sh
omp --extension ./src/extension.ts
```

Remove it with `omp plugin uninstall omp-viboard`.

## Use

Enter vibe mode (`/vibe`, or `/vibe <prompt>`). The director calls the `viboard` tool:

- `open` starts a thread with a title, text, and optional HTML form. It returns immediately.
- `post` adds a follow-up to the same thread.
- `list` and `read` reorient after compaction.
- `close` ends a resolved thread.

`/viboard [topic]` enters vibe mode when needed and opens the fullscreen board. With a topic it starts a new thread titled `[topic]`, records that turn as the thread's first operator message, and opens the board on it with the cursor in the input pane; without a topic it reopens the board where you left off, prompting for a topic only while no thread is open. The Threads pane lists open threads; `*` marks the thread whose last message is the director's. Board panes:

| Pane | Shows |
| --- | --- |
| Threads (top left) | open threads, one card each; the selected card is marked `▸` |
| Stream (bottom left) | the agent's live answer, thinking, turn summary, and active ask form |
| Conversation (top right) | the selected thread as markdown, labelled `Agent` / `You` |
| Input (bottom right) | your reply, using omp's composer editor; drafts are saved in the session |

A fullscreen frame surrounds the board. The top border shows `viboard · N open`; a one-row status strip above Stream shows the run state, model, and context, and a strip above Input shows the working directory, git branch with dirty counts, and session cost. Both strips use the theme's status-line colors and the symbol preset's box glyphs, and the frame joins the column divider with T-junctions. The bottom border shows key hints and the clickable `[ctrl-r review & close]` action. The left column splits 30% threads / 70% stream; the right column holds conversation and input. `open` and `post` results report the conversation's character width and visible rows; keep tables and code inside that width, and prefer lists when a table would be wider.

| Key | Action |
| --- | --- |
| Tab / Shift+Tab | Move focus between threads, conversation, input, and active form; with text in Input, Tab reaches the composer's completion |
| Ctrl-F | Focus selected thread's active ask form, or newest open thread with one |
| Ctrl-R | Ask director to review selected thread and close it if settled |
| Up/Down (also `k`/`j`) | Select a card, or scroll the conversation; move between form fields |
| PgUp/PgDn | Page the conversation from any focus except the input |
| Home/End | Jump to the start or end of the conversation |
| Enter | Focus the input; in the input, send the reply (Shift+Enter adds a newline); in the form, choose or advance, and submit from Submit |
| Esc | Leave the form for the input, leave the input, then close the board |

The board stays mounted while replies and the director stream update in place; only Esc closes it. Typing any character while a list pane has focus moves straight into the input. Wheel and click work in the board when the terminal reports mouse events.

Replies are delivered as user messages (`aside`: at the next step boundary while the director works, or a new turn when idle). A reply or form answer also arms a one-shot reminder on the director's next turn: post a brief acknowledgment in that thread if it seems appropriate, otherwise keep working.

Input uses omp's composer editing: undo/redo, kill ring, multiline editing, large-paste chips, history, spelling, Vim mode, `@file`/path completion, magic-keyword completion, and magic-keyword highlighting. There is no editor border; the pane title shows the Vim mode and staged attachments sit on the pane frame. Slash commands, `/skill:` mentions, `^` model mentions, and queue shorthand are intentionally absent. Composer settings are read once when the board opens; changes apply on the next open.

The Stream pane title carries the live `tok/s` reading (`Stream · 42.5 tok/s`, or `Stream` before a rate exists). Its body ends with the turn summary (`12.4s · 19K tok · $0.02 this turn`); the summary clears when the next turn starts. An active ask form paints over the Stream pane and replaces its title with `Stream · ask form`.

No board key is a tmux `C-b` or byobu `C-a` prefix chord, so Tab, arrows, PgUp/PgDn and Esc reach ViBoard directly. Wheel support needs `set -g mouse on`; the keyboard covers every pane without it.

## Forms

A director message may carry one `<form>`, using the same grammar as the `ask` tool: named radio/checkbox groups, `<select>`, text inputs, and `<textarea>`; `checked`/`selected`/`value` preselect; no buttons, scripts, or styles. Radio and checkbox groups get a free-text "Other" row automatically. A form may also arrive inside the message text; the first named `<form>…</form>` is extracted and the surrounding text stays readable.

The selected thread's latest active director form opens automatically over the Stream pane, never in the Input pane. Switching threads hides the previous thread's form and paints the newly selected thread's active form. Answered forms are never painted again. A form is active until an operator message with form answers follows it. Tab reaches the form from the panes, or press Ctrl-F; fill it with the usual form keys (Space toggles or opens a dropdown, arrows move between fields), and confirm on its Submit row. The submitted data is delivered as `User answers:` JSON and shown as key/value rows in the conversation; the board stays mounted. Esc leaves the form and returns to Input.

Typing and submitting in Input while a form is active sends a normal reply with a note asking the director to revise the form when the input changes a question; the form stays open until answered or replaced. A form-only `open` or `post` may carry empty text when the form itself is the question.

## Limits

- Top-level TUI only. Subagents cannot open threads; the director relays their questions.
- Title ≤120 characters, message ≤20000 characters, form ≤20000 characters.
- Only the latest active director form in a thread is rendered; older or answered forms are not painted. Post a new form to make it current.
- The operator can request a review; closing stays the director's decision. No timeout.
- Tall forms use their own pagination and are clipped in the 70% Stream pane; keep forms short.
- Large-paste chips are live-only across thread switches: the draft keeps the expanded text. Images, predictions, and prompt execution are out of scope.
- The pane shows at most four threads plus `+N more`; the board lists every open thread.
- Threads and reply drafts persist in the session branch through resume and branch switches.

## Settings

Three knobs live in the plugin runtime config and are editable in `/settings` → Plugins → omp-viboard:

| Knob | Default | Meaning |
| --- | --- | --- |
| `draftSaveDelayMs` | 800 | Typing pause before a draft is saved (0 saves on every keystroke) |
| `promptNudgeGap` | 0 | Quiet turns between viboard reminders: 0 reminds every turn, 2 reminds on turns 1, 4, 7… |
| `mouse` | on | Wheel and click in the board; off keeps the terminal's native text selection |

From the shell: `omp plugin config set omp-viboard promptNudgeGap 2`, `omp plugin config get omp-viboard mouse`. New values apply on the next board open; `promptNudgeGap` applies on the next turn.

Indicators enabled in omp's status-line settings that the board can source — token totals, cache reads/writes, active time, and the session name — are appended to the matching strip; unsupported indicators are skipped.

## Development

```sh
bun install
bun run check
```
