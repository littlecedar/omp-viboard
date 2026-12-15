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
| Start a plan | `Ctrl+P`, or `/viboard plan <brief>` (the first sentence titles it, the whole text is its first message) |
| Steer a worker | Select its `IRC` card, type, press `Enter` |
| Change thread order | Focus Threads, `Ctrl+S` toggles `activity` / `created` |
| Resize panes | Drag a divider; the center `┼` moves both splits |

## More

Settings, appearance, troubleshooting, how it works, and development live in [docs/MORE.md](docs/MORE.md).

## Other Ways In

#### Specific Release

No marketplace, static, bare install:

```sh
omp plugin install https://github.com/littlecedar/omp-viboard.git#some.ver.sion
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
