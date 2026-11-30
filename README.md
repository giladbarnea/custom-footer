![Nested dark wireframe frames and a calibrated horizon ruler in deep space](assets/banner.jpg)

<div align="center">

# Custom Footer

> **Context, prompt cache, cost, and loaded skills — ranked to fit any screen.**

[![Pi extension](https://shieldcn.dev/badge/pi-extension.svg?variant=secondary)](https://github.com/earendil-works/pi)
[![npm version](https://shieldcn.dev/npm/%40giladbarnea%2Fpi-custom-footer.svg?variant=secondary)](https://www.npmjs.com/package/@giladbarnea/pi-custom-footer)
[![npm downloads](https://shieldcn.dev/npm/dm/%40giladbarnea%2Fpi-custom-footer.svg?variant=secondary)](https://www.npmjs.com/package/@giladbarnea/pi-custom-footer)
[![CI tests](https://shieldcn.dev/github/ci/giladbarnea/custom-footer.svg?workflow=test.yml&branch=main&variant=secondary)](https://github.com/giladbarnea/custom-footer/actions/workflows/test.yml)
[![Pi 1.5 and 1.6](https://shieldcn.dev/badge/Pi-1.5_%7C_1.6.svg?variant=secondary)](https://github.com/earendil-works/pi)
[![zero dependencies](https://shieldcn.dev/badge/zero_dependencies.svg?variant=secondary)](https://github.com/giladbarnea/custom-footer/blob/main/package.json)
[![TypeScript](https://shieldcn.dev/badge/typescript.svg?logo=typescript&variant=secondary)](https://www.typescriptlang.org/)
[![MIT license](https://shieldcn.dev/github/license/giladbarnea/custom-footer.svg?variant=secondary)](https://github.com/giladbarnea/custom-footer/blob/main/LICENSE)

Replaces [Pi](https://github.com/earendil-works/pi)’s footer with a live, theme-native cockpit around the editor — designed from a 40-column phone screen up to a wide desktop.

</div>

![Custom Footer wrapping the Pi editor: model, thinking level, session name and ID, and loaded skills with token ages above; git branch, cwd pill, context gauge, cost, prompt cache hit rate, and live warm countdown below](assets/hero-editor.png)

*Everything you need around the editor: model, thinking, session identity, and loaded skills above; place, context, spend, cache health, and warmth below.*

---

## Install

```sh
pi install npm:@giladbarnea/pi-custom-footer
```

Tested in CI against **Pi 1.5.x** and **1.6.x** (Node >= 22.19). Zero runtime dependencies. No configuration required.

---

## Every width and height is first-class

Most status bars break the moment you open a split pane or SSH in from your phone — clipping off the right edge or wrapping into a wall of lines.

Custom Footer treats every terminal size as a first-class layout. Header, skill rows, and footer each pack onto the fewest lines possible and shed details in a strict priority order: optional suffixes first, then labels, rounding, whitespace, icons, and only then whole facts. Resize freely — header and footer share one cached snapshot and never rescan the conversation on resize.

![The same live Pi session rendered at four terminal sizes: 146x40 desktop, 98x30 tmux split, 56x24 narrow pane, and 44x21 phone over SSH](assets/responsive-widths.png)

*The same session from desktop to phone over SSH. Each step sheds only what matters least, and skill rows scale with terminal height.*

---

## Prompt cache that explains itself

Token counters tell you what happened after the bill arrives. Custom Footer tells you while you can still act on it:

- **Session reuse & last-turn verdict:** cumulative hit rate with reused tokens when there is room (`98.8% session (2.0M reused)`), plus the last turn as `hit 99%` or `miss 45%` (a hit means > 90% of the prompt came from cache).
- **Actionable cache-miss alerts:** mirrors Pi’s own miss accounting — surfacing extra re-billed cost and why it happened (`miss after 6m idle: 199k re-billed $0.38` or `model switch`). Because a miss only fires when something just went wrong, it **outranks routine metrics** as the terminal narrows and keeps its cost to the very last column.
- **Live cache-warmth countdown:** `warm for 26m`, ticking once a minute without waiting for session events. Counts down to the latest of the model’s cache lifetime, Pi’s own idle warming horizon (Pi 1.5.1+), and any active [`pi-keep-cache-warm`](https://github.com/giladbarnea/pi-keep-cache-warm) deadline in this session. Models without a declared cache lifetime (such as OpenAI and Codex) show nothing.

![Three rendered footer states: healthy and warm with quiet green ramps; a 6-minute idle cache miss at full width, 44 columns, and 34 columns; and high context pressure with an over-budget weekly quota pace bar](assets/cache-and-pace.png)

*Quiet when healthy, loud only when there is something to act on.*

---

## Loaded skills, with depth in context

Above the editor, a dedicated row tracks every skill currently in the model’s context — along with its **token age** (`tdd -18k`), measuring how many tokens the context has grown since the first response after the skill loaded.

- **Tracks the real projected context:** covers `/skill` expansions, direct `read` calls, and nested `read` calls inside codemode scripts (whose returned text is recorded in a custom session entry never sent to the model).
- **Stays truthful across edits:** compaction, branch switches, forks, and native context edits automatically drop skills whose text is no longer present verbatim — and restore them if brought back.
- **Height-aware layout:** scales skill rows with terminal height (1 row on a 21-row phone screen, 2 at 22–29 rows, 3 at 30–37 rows). When space tightens, it drops ages first, then separators, then middle-truncates long names (`caut…ctor`), hiding trailing skills behind `+N` only as a last resort.

---

## Theme-native color grammar

Zero hardcoded colors. Everything resolves through your active Pi theme with truecolor RGB blending (and clean fallback to nearest theme tokens in 256-color terminals):

- **Ramps for measurements:** context usage, cache hit rate, and quota pace stay muted when healthy and warm up only as action is needed.
- **Families for categories:** place (git branch, dirty `*`, and the single filled `cwd/` pill), spend (total cost, `sub` OAuth mark, and average cost/turn), machine (model and thinking level), and loaded skills each hold one consistent theme token across the bar.
- **Zero noise:** session names automatically strip a redundant directory prefix; numbers scale precision by magnitude (`$1.69`, `$12.3`, `$123`); other extensions’ status messages render cleanly underneath.

---

## Under the hood

### Shrink order

Every region picks the fullest state that achieves the minimum line count:

- **Footer:** optional `(reused)` suffix → pace bar & `resets in` → labels (`context`, `tokens`, `cache`, `warm for`) → shorter readings (last message’s cache share or miss tokens, then rounded cost) → padding & separators → branch icon → whole facts (`sub`, stale quota age, pace reading + reset time, plain `hit`/`miss`, token counts, session hit rate, word `target`, cache warm time, cost per turn) → detected miss drops its cause while keeping its cost → target rate hides only where it alone would add a line.
- **Header:** narrower separators → short thinking level (`high` → `h`) → session ID trimmed to its first two segments.
- **Skills:** token ages → separators → middle-truncate longest names down to 4 characters per side → `+N` overflow at the end of the last row.

### Optional weekly quota pace

If `~/.cache/quota/provider-usage.json` (or under `XDG_CACHE_HOME`) exists, Custom Footer passively displays your weekly subscription pace for the active model’s pool (Claude, Fable — capped by the shared Claude week — or Codex):

`pace ━━━━●┊─── 1.07× ≤ target 1.18× · resets in 12h`

The dot passes the time marker and `≤` flips to `>` when you burn ahead of budget, colored by `burn ÷ target` (cool when under-burning, green within 5% of target, warming through amber to red when over). Readings older than 30 minutes append their age (`· 2h old`). The footer never spawns commands or fetches from the network; without the cache file, nothing is shown.

### Works well with

- [`@giladbarnea/pi-keep-cache-warm`](https://github.com/giladbarnea/pi-keep-cache-warm) — extends the live `warm for` countdown while armed in the session.
- [`@giladbarnea/pi-self-edit-context`](https://github.com/giladbarnea/pi-self-edit-context) — native context edits immediately update which skills remain shown as loaded.
- [`@giladbarnea/pi-context-auto-heads-up`](https://github.com/giladbarnea/pi-context-auto-heads-up) — gives the agent itself a heads-up at 50% / 75% / 90% context, complementing the gauge you see here.
- [`@giladbarnea/pi-simple-team`](https://github.com/giladbarnea/pi-simple-team) — flat, live multi-agent teams in Pi.

---

## Development

```sh
npm ci
npm test
npm run check
```

Tests verify exact layouts from 30 to 240 columns, height-scaled skill rows, cache-miss parity against Pi’s internals, cache-expiry timing, forks, compaction, and native context edits — all offline via a local scripted provider.
