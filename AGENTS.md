# Repository Guidelines

## Project Overview

`omp-viboard` is an [omp](https://github.com/oh-my-pi) extension that gives vibe mode a threaded,
non-blocking question board: the director agent asks in threads, the operator answers asynchronously
in a fullscreen TUI, and each answer arrives back to the agent as an `aside` user message. Threads,
messages, forms, and drafts persist in the session branch. Private package (`"private": true`),
AGPL-3.0-only, no build step: the extension is shipped and loaded as TypeScript source.

## Architecture & Data Flow

Event-sourced domain core + a pi-tui component + a thin host adapter. Board state is never persisted;
it is replayed from append-only session entries on every session event.

```mermaid
flowchart LR
  A["agent: viboard tool / /viboard"] -->|buildCreateEvent, buildOpenEvent, buildPostEvent, buildCloseEvent| S[("session entries<br/>type=custom, customType=omp-viboard")]
  S -->|sessionManager.getBranch + rebuildBoard| B["BoardState (src/state.ts)"]
  B --> V["BoardView (src/board-view.ts)"]
  V -->|sendReply / sendForm| R["buildReplyEvent"]
  R --> S
  R -->|formatReplyMessage, deliverAs: aside| A
  E["message_update / message_end"] --> F["StreamFeed (src/stream.ts)"]
  F --> V
```

- `src/extension.ts` is the only file that touches `pi` (`ExtensionAPI`) or `ctx`; `src/board-view.ts`
  is the only one that touches pi-tui widgets. Import direction is one-way:
  `extension -> board-view -> {state, composer, stream, status}`, `extension -> {state, stream, composer,
  settings, status}`. `src/state.ts` imports nothing.
- Tool actions validate, then `appendEntry`, then `applyEvent`, then refresh the widget; an
  `appendEntry` throw leaves state untouched and returns an error. Reply and form-answer events apply
  even when the append fails (warning only), so a resumed session can drop a reply that was delivered.
- Lifecycle wiring (`src/extension.ts:669-768`): `agent_start`, `message_start`, `message_update`,
  `message_end`, `agent_end`, `session_start`, `session_switch`, `session_branch`, `session_tree`,
  `mode_changed`, `before_agent_start`. Stream blocks come from `message_update` deltas; the turn
  summary comes from `message_end` usage; `agent_end` closes the block list. The first
  `before_agent_start` after an operator reply or form answer appends a one-shot acknowledgment
  reminder carrying that thread id, independent of the `promptNudgeGap` cadence.
- Guards, in this order: subagent, then no UI, then not TUI mode, then vibe not active. The board
  belongs to the top-level session only.
- `StreamFeed` is an in-memory tail (24 blocks, 8 000 chars per block, 24 000 total, newest kept).
`StreamSnapshot` copies blocks so readers cannot mutate feed.
- Status strips replace the old rule rows. `BoardViewDeps.status` supplies model, context, usage, git,
and active-time facts; `src/status.ts` resolves extra indicators from the host status-line settings
(only when `statusLine.preset` is `custom`) and formats them like the host status line. Git facts are
read through single-flight `pi.exec("git", …)` on board open, `agent_end`, and reload; failures hide
the git segment. `BoardView.render` patches `┬ ┴ ├ ┤` over the divider after rendering the frame.

## Key Directories

| Path | Purpose |
| --- | --- |
| `src/` | Extension source, loaded directly by omp (no `dist/`) |
| `test/` | `bun:test` suite, one file per source module |
| `package.json` | Manifest, scripts, and the `omp` contribution block (entry + settings knobs) |
| root | `README.md` (operator manual), `LICENSE`, `tsconfig.json`, `bun.lock`, `.gitignore` |

There are no scripts, docs, fixtures, migrations, or vendored directories. Do not add code under names
the stock `.gitignore` swallows (`lib/`, `build/`, `dist/`, `out/`, `var/`, `target/`).

## Development Commands

```sh
bun install                     # Bun only; no npm/node toolchain
bun run check                   # the gate: tsc --noEmit && bun test
bun run typecheck               # tsc --noEmit over src + test
bun test                        # whole suite
bun test test/state.test.ts     # one module
bun test -t "manifest defaults" # one test name (also --test-name-pattern)
```

Run against a live omp (pick one):

```sh
omp --extension ./src/extension.ts        # unlinked development run
bun install && omp plugin link "$(pwd)"   # then restart omp
omp plugin uninstall omp-viboard
omp plugin config set omp-viboard promptNudgeGap 2   # or /settings -> Plugins -> omp-viboard
```

There is no `build`, `lint`, `format`, `dev`, or coverage script, and no CI: `bun run check` locally is
the only gate, so run it before yielding a code change.

## Code Conventions & Common Patterns

- TypeScript `strict` + `isolatedModules`: type-only imports must be `import type`; relative imports
  stay extensionless (`from "./state"`).
- Two-space indent, double quotes, semicolons, trailing commas, ~120-column soft limit (prompt and
  schema strings exceed it). Nothing enforces formatting, so match the file.
- Errors do not cross module boundaries. Use result unions:
  `{ ok: true; text: string } | { ok: false; error: string }` (`Validation`, `src/state.ts:76`), and
  `{ ok: true } | { ok: false; error: string }` for IO (`sendReply`, `sendForm`).
- Catch host exceptions at the seam (`src/extension.ts`), log `pi.logger.warn`, fall back to
  `DEFAULT_KNOBS` / `DEFAULT_COMPOSER_SETTINGS`. Every user-facing error is prefixed `viboard:` and
  says what happens next (`viboard: thread t1 is closed.`).
- Render and input paths are synchronous and pure except for render caches; async work is launched
  with `void` and reported through `#notice` or `ctx.ui.notify`.
- Readers never get internal references: `StreamFeed.snapshot()` copies blocks, formatters return new
  strings and arrays, `orderedOpenThreads` sorts a copy.
- Private state uses `#field` inside `BoardView`; module helpers sit above the class that uses them.
  `!` after an explicit bounds or identity check is house style, so do not replace it with optional
  chaining that hides the guard.
- Comments are one-line JSDoc on exported domain helpers, comments that state an invariant, or an
  accepted approximation in the form `// shortcut: <limit>, <when to upgrade>` (`src/stream.ts:41`).
- Settings defaults live in three places (`package.json` `omp.settings`, `DEFAULT_KNOBS` in
  `src/settings.ts`, README table); `test/settings.test.ts` enforces the first two.
- User-visible copy and geometry are contracts pinned by tests; when changing them, update
  `test/*.test.ts` and `README.md` in the same change.

## Important Files

| File | Role |
| --- | --- |
| `src/extension.ts` | Entry (`export default viboardExtension(pi, options)`), `viboard` tool, `/viboard` command, session replay, widget, prompt nudge and one-shot acknowledgment reminder. Test seams: `ViboardExtensionOptions.settings`, `.composer`, and `.statusSettings` |
| `src/state.ts` | Pure domain: events, `applyEvent`, `parseEvent`, `rebuildBoard`/`rebuildDrafts`, form detection (`formHtml`, `activeFormMessage`), limits, text formatters. Imports nothing |
| `src/board-view.ts` | Fullscreen four-pane component: `BoardFrame`, `Pane`, `StatusStrip`, `SplitPane`, focus/key/mouse model, composer editor, ask form over stream pane. Focusable (`focused`, `setUseTerminalCursor`) so TUI forwards hardware-cursor mode; the software-cursor fallback adds one cell before ghost text |
| `src/status.ts` | Status-strip settings (`StatusSettings`, `DEFAULT_STATUS_SETTINGS`, `readStatusSettings`) and pure segment formatters for the Stream and Input strips |
| `src/stream.ts` | `StreamFeed` block buffer plus `TokenRateMeter` delegation (`rate`, turn summary) |
| `src/settings.ts` | `PLUGIN_NAME`, `DEFAULT_KNOBS`, `readKnobs` clamping |
| `src/composer.ts` | `ComposerSettings` from host settings, `DEFAULT_COMPOSER_SETTINGS`, `composerAutocomplete` |
| `package.json` | `omp.extensions: ["./src/extension.ts"]`, three settings knobs, scripts, exact pi dev pins |
| `tsconfig.json` | Typecheck only: ES2022, `module: "Preserve"`, `moduleResolution: "bundler"`, `noEmit`, `types: ["bun"]` |

Layout constants: columns split 40% left / 60% right; the left column splits 30% threads / 70% stream.
Cards are exactly 3 rows plus a blank row (`cardIndexAt` hardcodes `/ 4`). The footer click target is
the last terminal row, columns 3..2+`[ctrl-r review & close]`.

## Runtime/Tooling Preferences

- Bun is required for tooling: `bun test`, `bun:test` imports, `Bun.file()` in tests, `types: ["bun"]`
  (measured with Bun 1.4.3). Node cannot run the suite. Source code itself uses no Bun or Node APIs.
- No bundle, no emit, no bundler config. `omp.extensions` points at TypeScript source, so never add a
  `dist/` pipeline without changing the manifest too.
- `@oh-my-pi/pi-coding-agent` and `@oh-my-pi/pi-tui` are pinned exactly at `18.18.6` in
  `devDependencies` (host-provided at runtime). Source imports deep, unversioned subpaths
  (`@oh-my-pi/pi-tui/prompt/custom-editor`, `@oh-my-pi/pi-coding-agent/modes/settings`,
  `.../utils/token-rate`, `.../extensibility/plugins/loader`), so the dev pin must match the omp host.
  Do not widen them to `^`.
- No runtime dependencies, no `peerDependencies`, no `engines`, no `packageManager`, no lint or
  formatter config.
- Pi-tui's `setMagicKeywords` is a process-global registry shared with the host composer. `BoardView`
  sets its own list at construction and restores `DEFAULT_COMPOSER_SETTINGS.magicKeywords` in
  `dispose()`; never restore any other value.

## Testing & QA

- Framework: `bun:test` (`describe` / `test` / `expect`; `vi` only in `test/board-view.test.ts`).
  7 files, 159 tests, 910 `expect()` calls, 0 failures on `main` at `e131736` plus the status strips
  and acknowledgment reminder changes, measured 2026-11-12. No `bunfig.toml`, no
  preload, no snapshots, no `beforeEach`; each test builds its own state.
- Layout: `test/<module>.test.ts` mirrors `src/<module>.ts`. Add new behavior tests to the matching file;
`test/status.test.ts` covers strip settings resolution and formatting.
- Board tests drive the real `BoardView` headlessly: fake `BoardViewDeps` (`host` with
  `terminal.rows`/`terminal.columns` and `requestRender`), `identityTheme`/`identityMarkdown`, then
  `view.render(120)` and `view.handleInput()`. `ensureThemeSync()` must run once because
  `HtmlFormDialog` draws with the global theme. Frame scrapers assume row 0 is the border and row 1 the
  header with a single `│`.
- Extension tests use hand-written `ExtensionAPI`/`ExtensionContext` fakes (`fakePi`, `fakeCtx`,
  `zodStub`, `sendGate`) and mount the real `BoardView` through `ui.custom`. Adding a host API call means
  extending those fakes.
- Determinism: pass explicit clocks (`buildOpenEvent(..., at)`, `feed.snapshot(now)`); the draft
  debounce is the only `vi.useFakeTimers()` test. Drain microtasks with
  `for (...) await Promise.resolve()` instead of sleeping. Threads opened in the same millisecond sort
  by id, so select defensively when ids tie.
- Contracts worth knowing before editing output: exact widget lines
  (` viboard · 1 thread · /viboard to open`), the `formatList`/`formatReadThread`/`formatFormAnswer`
  strings, `Agent`/`You` labels (never `director`/`operator`), `Stream · ask form`, the `▸` selection
  marker, `viboard · N open`, the Stream and Input strip strings, the `┬ ┴ ├ ┤` junctions, the
  40/60 column split, an input pane with no border, and the
  `Conversation size: W character columns × H visible rows` hint returned by `open` and `post`.
- Known gaps (no direct assertions): `stamp`, `summaryText`, `cardLines`, and `conversationLines`
  beyond render; `message_start`, `message_update`, `session_branch`, `session_tree`; `loadRawSettings`
  and `readComposerSettings`; non-40-row terminals; real `@file` completion.
- Gate before yielding: `bun run check` (typecheck plus suite). Nothing else enforces style or tests.
