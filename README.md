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

`/viboard [topic]` enters vibe mode when needed and opens the fullscreen board. With a topic it starts a new thread titled `[topic]`, records that turn as the thread's first operator message, and opens the board on it with the cursor in the input pane; without a topic it reopens the board where you left off, prompting for a topic only while no thread is open. The pane above the editor lists open threads; `*` marks the thread whose last message is the director's. Board panes:

| Pane | Shows |
| --- | --- |
| Threads (top left) | open threads, one card each; the selected card is marked `▸` |
| Stream (bottom left) | the agent's live answer and thinking |
| Conversation (top right) | the selected thread as markdown, labelled `Agent` / `You` |
| Input (bottom right) | your reply, or the selected thread's latest form; drafts are saved in the session |

The split is 40/60: threads and stream on the left, conversation and input on the right. `open` and `post` results report the conversation's character width and visible rows; keep tables and code inside that width, and prefer lists when a table would be wider.

| Key | Action |
| --- | --- |
| Tab / Shift+Tab | Move focus between threads, conversation, input, and the thread's form |
| Up/Down (also `k`/`j`) | Select a card, or scroll the conversation; move between form fields |
| PgUp/PgDn | Page the conversation from any focus except the input |
| Home/End | Jump to the start or end of the conversation |
| Enter | Focus the input; in the input, send the reply (Shift+Enter adds a newline); in the form, choose or advance, and submit from Submit |
| Esc | Leave the form for the input, leave the input, then close the board |

The board stays mounted while replies and the director stream update in place; only Esc closes it. Typing any character while a list pane has focus moves straight into the input. Wheel and click work in the board when the terminal reports mouse events.

Replies are delivered as user messages (`aside`: at the next step boundary while the director works, or a new turn when idle).

No board key is a tmux `C-b` or byobu `C-a` prefix chord, so Tab, arrows, PgUp/PgDn and Esc reach ViBoard directly. Wheel support needs `set -g mouse on`; the keyboard covers every pane without it.

## Forms

A director message may carry one `<form>`, using the same grammar as the `ask` tool: named radio/checkbox groups, `<select>`, text inputs, and `<textarea>`; `checked`/`selected`/`value` preselect; no buttons, scripts, or styles. Radio and checkbox groups get a free-text "Other" row automatically.

The selected thread's latest director form renders directly in the input pane, replacing the editor. Tab to the pane, fill the form with the usual form keys (Space toggles or opens a dropdown, arrows move between fields), and confirm on its Submit row. The submitted data is delivered as `User answers:` JSON and shown as key/value rows in the conversation; the board stays mounted. Esc leaves the form for the ordinary input pane. Threads without a form keep the text editor, and a text reply can still be posted there.

## Limits

- Top-level TUI only. Subagents cannot open threads; the director relays their questions.
- Title ≤120 characters, message ≤20000 characters, form ≤20000 characters.
- Only the latest director form in a thread is rendered; older forms are not selectable. Post a new form to make it current.
- No operator-side close and no timeout: the director closes resolved threads.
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

## Development

```sh
bun install
bun run check
```
