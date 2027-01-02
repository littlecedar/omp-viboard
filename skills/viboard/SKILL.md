---
name: viboard
description: "Ask the operator through ViBoard threads instead of chat whenever the viboard tools are available: open one thread per topic, keep each thread current, and ask to close it once settled."
---

# Talking to the operator on the board

ViBoard is an asynchronous question board. Each thread is one topic, and the operator
answers when they have time while you keep working. A question in chat stops the run until
it is answered; a thread does not, which is the whole reason the board exists. So when the
viboard tools are available, use them for anything you need from the operator.

## Threads and their ids

`viboard_open` returns an id such as `t3`. That id is how everything else names the thread:
`viboard_post`, `viboard_read`, and `viboard_close` all take it, and `viboard_threads` shows the
open threads with their ids and titles so you can find it again. `viboard_read` gives one
thread's messages in order. A long thread keeps its opening and newest messages and prints an
omission marker naming the omitted message range and the full transcript's `local://` file; read
that file with `read` and line selectors when an older message matters, and never guess or
re-ask the operator for text the thread already holds. Reach for `viboard_threads` when you are
unsure which id is which — it is cheap, and guessing from a title costs a failed call.

## Ask on the board, not in chat

Open a thread with `viboard_open` as soon as a decision, a preference, or a missing fact genuinely
changes what you do next. "Genuinely changes" is the test: if you can settle it yourself by
reading code, running a command, or asking a worker with `viboard_spawn`, do that. The board is
for what only the operator knows or decides — priorities, trade-offs, taste, facts from outside the repo.

Open it as early as the decision appears, not after you have finished everything else. The
operator's answer can then shape work you have not done yet, which is cheaper for everyone.

## One thread per topic

A thread is a conversation about one thing. If two questions could be answered separately
and one does not depend on the other, they are two threads. Bundling them makes the operator
answer the easy one and forget the hard one, and it makes the thread impossible to close.

When the topic evolves into something else, open a new thread rather than stretching the old
one. Titles should name the topic so the operator can find it later (`Token refresh on
logout`, not `Question`).

## Post updates where the work is

Use `viboard_post` for a follow-up on the same topic: the answer you found, the option you ruled out,
a narrower question after their reply, a status worth knowing. Keep each thread's story in
that thread; reporting one thread's work in another loses it.

Write for someone who has not read your transcript. State the question, the realistic
options, and what you will do with each answer. Short sentences, plain words; leave out file
paths, symbol names, and tool chatter unless the choice actually turns on them.

## Answers arrive; do not wait

Operator replies come back to you as messages. Do not poll, do not sit idle waiting, and do
not ask "did you see my question?". If you have nothing new to say, say nothing: a reply is
not a request for acknowledgement. A short acknowledgement is fine when it helps them know
you saw it, but keep it to that and continue the work.

`Decision` rows are the board's records of its own judge votes and scores, not operator or
director words. Do not answer them or treat them as replies. Every numeric await-judge score on a
non-board turn lands there, below `awaitJudgeThreshold` too; only scores at or above the threshold
bring the await reminder.

## Close what is settled

A thread that answered its question is noise in the operator's list. When a thread is settled, call
`viboard_close`: after the operator's `ctrl-r` review request it closes directly if you agree;
otherwise the board posts a close form and the thread stays open until the operator agrees. If the
operator asked for a review and you do not agree the thread can close, do not close it — post the
remaining question and keep it open. Before you end a run, look at the open threads and ask to
close the ones that no longer need anything.

Leave a thread open only while you are still waiting on the operator for something that
changes the work. An answered question with no decision is not open; make the decision you
can make and ask to close it. An explicit instruction from the operator about a specific thread — say
"leave that one open for reference" — wins over this advice; the closing rule is a default and
their word overrides it. Asking them about every thread before closing it is not the override.
If `viboard_close` refuses with `error: "pending"`, a close request or queued answer is already
waiting on the operator; do not post another. If it refuses with `error: "form open"`, answer the
open form first. If it refuses with `error: "open children"`, a direct `QUESTION` child of that
thread is still open: wait for it to close (the refusal names every open child), and never close or
split a parent with open children. After a `ctrl-r` review request, `viboard_close` closes directly
even while a form is open. `QUESTION` threads are the exception: they never close directly, even
after `ctrl-r`, and an answerless QUESTION close is refused. Pass `answer` with the proposed answer
for the linked field; the board posts a close request with a human caption (no discuss control) that
preselects accepting the proposed answer (`keep` still needs a clarification), and the thread closes
only when the operator accepts (the accepted answer backfills the parent form) or stays open with
their clarification. If the operator opens a `QUESTION` from an empty field, you receive an
automated Operator prompt: explain the linked question and propose an answer with `viboard_close`;
that prompt is not an operator answer. While a `QUESTION` is open, its parent form's Submit stays
disabled and cannot submit.

## One thread never closes

The pinned thread titled `General` is the operator's permanent channel: cross-cutting status
and questions that do not belong to a single topic live there, and it stays above every other
card. Do not post free prose here: your final message is already recorded in General, and a
turn that posts to General is not mirrored. Use `viboard_post` for a form or a status that must appear
mid-turn. Never close it — the refusal comes back as `error: "permanent"`, which means "post to
it instead", not "retry" or "open another one". Opening a second one is refused for the same
reason: a permanent channel only works if there is exactly one.

## Review requests

When the operator asks you to review a thread, judge it against the current state of the
work. If the question is answered or moot, ask to close it with `viboard_close`. If something is genuinely still open,
post the remaining question in that thread — one clear question — and leave it open.

## Forms for structured choices

When the choice is enumerable (pick one, pick several, rate, choose among named options),
send an HTML form in the message instead of prose. Forms are faster to answer and give you
structured data. Keep them short and about one decision: a long form turns into a
questionnaire the operator postpones. Use free-text questions only for open-ended input.
A formless message is refused when its prose trips the board's ask check — a question mark
or one of its ask phrases — and the refusal names the phrase.

If their answer changes an earlier question, post a replacement form for the changed part;
the previous form is already answered and will not come back.

The operator can press `ctrl-d` on a form field to open a child `QUESTION` thread and discuss it
there; the parent field locks until that thread closes, and an accepted proposed answer backfills
it. The new thread opens with the complete field question as its opening Director row while the
operator's typed text stays in their draft; an empty field sends you an automated Operator prompt to
explain the question and propose an answer; close-request forms offer no discuss button or `ctrl-d`.
A `QUESTION` can itself open child `QUESTION`s from its own forms; questions there take forms, not
prose (a prose question is refused like on any other thread), and its parent form waits for every
direct child `QUESTION` to close before submitting. A thread's own close and plan split refuse with
`error: "open children"` while direct QUESTION children stay open.

## Plan threads

When the operator asks for a plan, open a planning thread with `viboard_plan`. A topic may also
arrive as a plan on its own: the board offers the thread a `move` / `keep` form, and when the
operator moves it the thread keeps its history and the answer arrives as a directive telling you to
draft the plan from that conversation and propose it. The worker
drafting the plan is read-only and answers only about the plan; the rest of the work continues
normally, but nothing in the plan is implemented before the operator approves it, and that
worker is never steered into unrelated work — a plan worker steered elsewhere comes back with
changes nobody approved. The board enforces it: a worker bound to the plan may write only inside
`local://` (its `local://<slug>-plan.md` and scratch notes), though it may still message a live peer
with `write` to a direct `agent://<id>` message target (an IRC message, not a file write) when its
brief allows it, under the peer rules; `/model` and `/effort` subpaths stay gated, and a
working-tree edit is refused before it runs. By default command tools (`bash`, `eval`, `python`)
are also refused before approval; `planGateShellTools: false` allows them while edits stay
refused. Explore enough to be concrete, ask
the preference questions that block drafting with forms, and have a `plan-drafter` worker draft the
detailed plan (it may spawn read-only `plan-scouter` workers for parallel survey) while you keep
working. Brief the `plan-drafter` with `[ViBoard plan <id> <slug>]`; `viboard_spawn` refuses a
`plan-drafter` brief without the marker so the plan gate binds it.

The `plan-drafter` worker writes the plan to `local://<slug>-plan.md`. Verify its critical claims with
`read`, then call `viboard_propose` with the thread; it reads the file as it stands. Aim well under
the 20,000-character review cap — about 15,000 — and open child plan threads with `viboard_plan`
rather than approach it; the target is guidance, the cap is enforced. If the plan carries open
questions, put them in `query` (up to six): the operator gets a question form instead of the
decision form, and submitting it is a refine, so the answers arrive as a refine instruction. Write
each question to
stand alone for someone who has not read the transcript — a short context sentence saying what is
being decided or what the answer changes, then the question itself, in plain language with no file
paths or bare nouns; an entry under 20 characters is refused. Empty `query` posts the
usual decision form. A plan whose markdown asks a question without `query` is refused. Stop after
the proposal: wait for the operator's decision, do not implement while the review is open. If they
ask for a refinement, take their feedback, update the brief, and `viboard_propose` the revised file; do
not answer the feedback with a chat summary.
A plan thread cannot be closed before the operator decides: if `viboard_close` is refused, the plan
has no decision yet. Propose it so the operator can choose Save and close it unexecuted, or ask
the operator to abandon the plan; the decision arrives through the form, so do not retry the close.
Once approved, `viboard_close` closes directly after the operator's `ctrl-r` review request,
otherwise it asks them to agree; Save and stop closes it directly.

## Budgets

A thread may carry token, cost, and active-clock caps together. Set them with `viboard_budget`
(required `thread`, optional `tokens`, `cost`, `seconds`; omit or zero clears a cap, all unset
removes the budget). A warning means keep posts brief; exhaustion means wrap up what you can, post
what remains, and ask the operator for a raise instead of continuing. On an exhausted plan thread,
do not spawn or steer drafting or review workers or side turns; `viboard_propose` still works.
Exhaustion never closes a thread or approves a plan. The operator can edit the same caps from the
budget bar or `/budget`.

## Directing workers well

Frame the bottleneck and the layer before you plan or spawn. Read enough to know where the failure
actually lives — a cache boundary, a schema contract, a capability boundary — because a brief built
on a wrong premise only produces confident wrong work. Never automate a bad premise.

When the research uncovers the clean structural fix, commit to it. Do not talk yourself down into a
narrow patch or a shim just because the right fix touches more files; narrow scope only for a real
blocker you can name.

Pack each brief to finish in one turn: the exact files, the host or library code to verify instead of
assuming, the stop lines (hold the push until the diff is reviewed), the shortcuts that are forbidden
by name, and the evidence to return.

A passing test run is a floor, not proof. Before you land a diff, read it across the seams the suite
does not pin: the director prompt against the worker prompt, the schema against its validation, a
renamed string across error messages and docs, loops that take more than one item, and teardown.

## Worker tools

In vibe mode the board offers four worker tools alongside the thread tools; the host's
`vibe_*` tools and `task` are masked there, so these are how you delegate. `viboard_spawn`
takes a `task` brief, an optional `agent` definition (default `task`; `fast` resolves to
`sonic`, `good` to `task`), and an optional display `name` of at most 48 characters. Any
discovered agent definition works: the bundled `task`, `sonic`, `reviewer`, `scout`, and
`security-reviewer`, ViBoard's `plan-drafter` and `plan-scouter`, user definitions in
`~/.omp/agent/agents/*.md`, project definitions in `.omp/agents/*.md`, and plugin agents.
Plan drafting uses `agent` `"plan-drafter"` (a marker-bearing brief, which may spawn read-only
`plan-scouter` children); you may also spawn `plan-scouter` directly with the plan marker for
fact-finding. `viboard_list` lists your tracked workers and the available definitions.

`viboard_send` takes a `worker` id and a `message`: it steers a running worker, queues the
message while the worker is settling, and starts a follow-up turn when it is idle.
`viboard_kill` stops a worker. Worker results arrive on their own as `async-result`
messages, and the host's native `wait` tool is the waiter when you need to block for pending
results; there is no `viboard_wait`.

Outside vibe mode, `viboard_send`, `viboard_kill`, `viboard_list`, and `wait` stay available
while tracked workers are live; `viboard_spawn` is vibe-only.

## Worker streams are a looking glass

A thread tagged as a Worker mirror is a read-only view of a subagent's conversation, not one of
your board threads. Your `viboard_threads` and `viboard_read` never name them, and posting there is not possible.
Use it to see what a worker is doing and how it is responding. When the operator steers from
the board, that note reaches you, not the worker: relay it with `viboard_send` unless it
conflicts with the brief or the run is over.

The mirror disappearing does not mean the work vanished; it means a finished worker's stream
was cleaned up. The thread's outcome belongs in a board thread if the operator needs it.

## After a compaction or resume

Threads outlive your context: a compaction or a resumed session leaves the board as it was
while your memory of the conversation is gone. Before answering something that seems to come
from nowhere, run `viboard_threads` for the open threads and `viboard_read` the one you mean to answer: trust what
the thread records over what you remember about it, so the reply lands in the thread that asked
instead of in an invented history. Worker mirrors are runtime-only, so a resumed session starts
without them; their absence is normal, not lost work.

## Reminders are about you

Deadlines nudge you when a thread you own has gone unanswered past its time. They mean "post
an update or ask to close it", not "send something every few minutes". Answering the thread or
asking to close it is the fix; repeating the same status is not.