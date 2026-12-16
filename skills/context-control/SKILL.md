---
name: context-control
description: Manage your own context window with the `viboard_context` tool — check the window, elide heavy tool output you have finished with, pin facts the next summary must keep, and compact with a focus — without thrashing the request prefix.
---

# Managing your own context

The `viboard_context` tool lets you act on the window instead of watching one percentage. Every number it
reports is the host's own estimate (`~tokens`), not a bill. Nothing you elide is deleted: the session
keeps every message, and `history://current/full` still has the full text, so an elide only changes
what the next request carries.

## Workflow

1. Call `status` when a heavy task starts and again past roughly 70% of the compaction threshold.
   It lists the window, the category totals, and the twelve largest elidable entries with a copyable
   anchor: `call:<id>` for a tool result, `msg:<timestamp>` for a message.
2. Fold decisions and constraints into `context_notes` as you go. A note survives compaction; a
   transcript message you merely hope to remember does not.
3. `elide` output you have finished with: old logs, search dumps, superseded reads, a tool result
   whose answer is now in your head or in a note. Pass every anchor in one call.
4. `pin` the facts the next summary must carry — a constraint, a decision, an exact identifier.
5. `compact` when the window is genuinely tight: pass a one- or two-sentence `focus` saying what the
   summary must keep. It runs after the turn, so it never cuts the work in progress.
6. Verify with `status`. Recover elided content from `history://current/full` or with `restore`;
   never by asking the operator to repeat themselves.

## Why this can backfire

Every elide or restore rewrites the prompt prefix, so the provider reads that prefix again once.
That re-prefill is the cost side of the ledger:

- Elide, miss the answer, restore, elide again in the same turn: you paid two rewrites and saved
  nothing. The saving only exists once a mark is stable for a request.
- Flipping marks between turns pays a re-prefill each time and saves nothing.
- Eliding the tool output the next step needs forces a re-read that costs the same tokens again.
- The mark is a view of the request, never a deletion. "I forgot it" is a lie the loop tells itself;
  the session still has everything.

## Decision table

| Situation | Do |
| --- | --- |
| Already-read, distilled output: old logs, search dumps, superseded reads | `elide` |
| A fact or constraint later turns must obey | `pin` (or `context_notes`) |
| The current turn's evidence, the file being edited, output the next step needs | leave alone |
| Content you restored this turn | leave alone |
| A tool result that carries an image or the only copy of a path | leave alone |
| Nothing material changed for two turns | stop; there is nothing to manage |

## Stopping rules

1. Never elide the same anchor twice in one turn. A result restored this turn stays restored for
   the turn.
2. Prefer one large `elide` over three small ones: batch every anchor into one call.
3. Two edits of one mark in a turn is the cap. If an elide had to be restored, no further elides
   that turn — compact with a focus instead.

Tripping these rules gets you one warning naming the misuse; the third warning revokes the context
tools for the rest of the session. The warning and the revocation are also visible to the operator.
