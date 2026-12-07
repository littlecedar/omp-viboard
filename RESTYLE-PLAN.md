# ViBoard form restyle — session handoff plan

Untracked on purpose. Delete or commit as the operator prefers.

## Where the repo stands

- `main` = `432dd62`, version `0.37.3`, tag `v0.37.3`, working tree clean, four
  `@oh-my-pi/*` dev pins at **19.4.8**, gate green at 981 pass / 0 fail / 8,853
  expects / 16 files.
- History that matters:
  - `3bdb483` (0.37.0) — the native ask card, vendored painter on top of the host's
    `HtmlFormModel`. **Failed to load in omp.**
  - `71a43ef` (0.37.1) — revert; `src/`, `test/`, `assets/` byte-identical to the
    pre-feature tree.
  - `a03d314` (0.37.2) — hourly refresh guard made locale-proof (`LC_ALL=C sort`).
  - `432dd62` (0.37.3) — the timer itself repinned 19.4.6 → 19.4.8.
- No workers running. Analysis session `vendor-size` was idle holding the closure and
  style studies; its transcripts live at `history://vendor-size`.

## Why the native card failed (the rule to obey)

An omp extension's `@oh-my-pi/*` imports resolve through a registry baked into the
compiled omp binary, not the repo's node_modules. Anything not registered kills the
whole extension at load, before our code runs; the error may name the package rather
than the bad subpath.

- Registered: `pi-tui/**`, `pi-utils/**`, `pi-ai`/`pi-natives`/`pi-wire` roots,
  `pi-coding-agent/{tools,config,modes,utils,atoms}/**`.
- **Not registered: `pi-coding-agent/ui/**`** — `rootWildcard` is deliberately null,
  so its catch-all export is excluded. Every one of the seven failing imports in
  `ask-card.ts` was a `ui/**` path.
- Source of truth: `node_modules/@oh-my-pi/pi-coding-agent/scripts/legacy-pi-virtual-module.ts`
  (`BUNDLED_PACKAGES`) and `src/extensibility/plugins/legacy-pi-compat.ts`.
- Cheap preflight: `strings -a "$(command -v omp)" | grep -c '<specifier>'` — zero
  means unregistered.
- **Acceptance test that counts: a real `omp --extension ./src/extension.ts -p hi`
  with no "Failed to load extension" line.** `bun run check` cannot see this class of
  failure; that is exactly how 0.37.0 shipped broken.
- Managed skill with this procedure: `skill://omp-extension-host-import-preflight`.

## Operator decision state

- Copying ~8k host lines was proposed; the operator declined and asked instead:
  **"give ViBoard's forms a visual style like omp's forms"**, without copying.
- A four-route form posted on t1 was reported lost; the style-only request supersedes
  it. Do not re-post route forms unless asked.
- Board posting from the exiting session is broken: `viboard` `post` returns
  "message is required" even with a body (worked earlier in the same session; the
  extension reloaded in between). Until fixed: report in chat (assistant messages
  mirror into General), or restart omp.

## Chosen route: style-only restyle (no copied code)

Measured reachable likeness: **~90–93 %** for a typical ask form, at **~+85…105 net
lines in `src/tui/form.ts` (637 → ≈730)**, **1 line in `src/board-view.ts`**, and
~10 look-test rewrites. No new production file; `src/tui/ask-card.ts` does not return.

### Look decomposition (element → mechanism)

| Element | Build with |
|---|---|
| box chrome, corners, scroll bar | `pi-tui/term/painters/picker` frame helpers + its scrollbar; edge tone `border` |
| title `Ask · N of M answered` / `Plan review` | own formatter; progress only when ≥2 named fields |
| `❯` pointer | `theme.symbols.symbol("nav.cursor")` (already used in board-view) |
| `◉/○/☑/☐` + colours | `theme.symbols` radio/checkbox keys (already used) |
| `Other: type your own` | label + `EditorModel` placeholder |
| `‹ value › n/N` | `theme.fg` + `truncate` + literal `‹ ›` (~10 lines) |
| `│ text` bar + caret | bar + `EditorModel.render()` (~10 lines) |
| fold `✓ question` + answer | symbols + `wrap`/`truncate` (~25 lines) |
| pill chips `✓ A B +N` | port 20-line fold/pill logic, `theme.bg("selectedBg", …)` |
| Submit row | existing row, `nav.cursor` prefix, `strong accent` when focused |
| hint row | `pi-tui/theme/keys` (`keyStyleOf`, `keyHintPlatform`, key formatting) |
| section titles / span styling | `theme.style("strong", …)`, map `FormSpan.style` → `mdCode` |
| tables/mermaid (optional, +35) | `pi-tui/text/markdown/{table,mermaid}` |

**Verify before coding:** the style study claims `term/painters/picker` exports
`boxTop`/`boxRow`/`boxBottom`/`scrollbar`. The file read shown so far exposes
`pickerTerm`, `pickerEntries`, `pickerNavIds`, `pickerPage`, `paintPickerList`,
`paintPickerFooter`, `boxedSheet`, `paintPickerSheet`, `definePickerLook` — the
frame helpers may be in the folded ranges (≈ lines 163–291) or may not exist under
those names. Read `node_modules/@oh-my-pi/pi-tui/src/term/painters/picker.ts` fully
before relying on them; if absent, the box is ~15 lines of local drawing (the panel
already has `wrapBeside` and box helpers).

### Cannot be reproduced (feature gaps, not look gaps)

Countdown `(Ns)`; option notes / note editor; dropdown overlay interaction (inline
`‹ ›` stepper stays); collapsed card `alt+h`; raster media (text alt only);
form action buttons / error count. Say so plainly if asked.

### Ordered implementation steps

1. `form.ts`: picker frame helpers + edge tone `border`; title `Ask`/`Plan review`
   with progress; `board-view.ts:2103` passes `"Ask"`.
2. `form.ts`: only the focused field opens; every other field folds to
   `✓/○/!` + answer; keep `#field/#row/#onSubmitRow` and every `FormHit`.
3. Restyle the open field: pointer label, glyph colours, `Other: `, `│ ‹ … › n/N`,
   `│ text`, Submit via `nav.cursor`.
4. Fold pill chips (`+N`, `selectedBg`) and the contextual hint line.
5. Scrollbar inside the frame.
6. Tests: update the `▸` picker helper and the look assertions (see below); gate.
7. Re-shoot `assets/form.png` with `.omp/capture.ts` (clone-local, not shipped).

### Test pins that will move

`test/board-view.test.ts`: `:763`, `:1271-1277`, `:1362` (`╭─ Form`), `:1383-1397`
(`○` offsets, `▸ value`, `│ │` chrome, `╭─ Which database? ─`), `:7985-8050`
(panel edge `borderMuted`, `toolPendingBg` fill), `:8090-8130` (`▸` picker helper).
Click tests `:1650-1791` survive as long as every row keeps its `FormHit`.

### Risks

- Folding changes row arithmetic: expect a second test-adjustment pass after the
  first render.
- Border tone: `border` buys exactness and breaks two SGR assertions; `borderMuted`
  keeps board consistency but is visibly one token off. Operator question.
- `wrapBeside` (vendored, `form.ts:24-44`) must drive every continuation; the
  scrollbar shrinks content to `inner-1` while hit rectangles stay full-row.
- Captures must be re-shot after any frame/card change.

## Alternative routes (rejected/held, measured for reference)

- **Vendor the cluster**: 13 host files / 7,027 copied lines + 119 local helper lines
  (was 16 / 8,248 before replacing two `.tsx` files with ~119 local `.ts`), 4 import
  edits, no `jsx` flag. Churn: 0 of 16 changed 19.4.6→19.4.8; 13 of 16 changed
  19.2→19.4; cluster is 4 minors old. Guards: byte-compare test against installed
  sources (refresh fails loudly) + parity tests on the five local helpers.
- **Mount `ctx.ui.formDialog`**: native look/keys, but no row hitboxes and the dialog
  is omp's own surface (would sit over the board, hiding a typed reply).
- **Upstream**: ask omp to register `ui/**` (or a form surface) for extensions, then
  re-land `3bdb483`.

## Publishing rules (repo contract)

- Gate: `PATH="$HOME/.bun/bin:$PATH" bun run check`; plus the real-load acceptance
  test above.
- A look/behaviour change is a minor bump; docs + AGENTS measured counts must match
  the gate numbers; commit subject imperative/one line (~60–90 chars), body prose ≤72
  cols, no trailers, version bump in the same commit; push main.
- Never checkout branches in the live checkout (it is symlinked into omp); use a
  worktree. Marketplace catalog and README fallback pin the newest tag; the hourly
  refresh owns pins and will publish on its own (timer `omp-viboard-host-refresh`).

## Suggested first actions next session

1. Read this file, `src/tui/form.ts` (637 lines), `test/board-view.test.ts` form
   areas, and the full `picker.ts` to settle the frame-helper question.
2. Ask the operator the two open choices: border tone, and whether to include the
   optional table/mermaid/media pass.
3. Implement steps 1–7, gate, real-load test, re-shoot capture, publish as `0.38.0`.
