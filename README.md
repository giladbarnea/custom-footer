![Muted slate-blue, sage, and ochre light diffused across a dark horizon slit](assets/banner.jpg)

<div align="center">

# Custom Footer

> **Context, prompt cache, cost, and loaded skills — ranked to fit any screen.**

[![Pi extension](https://shieldcn.dev/badge/pi-extension.svg?variant=secondary)](https://github.com/earendil-works/pi)
[![npm version](https://shieldcn.dev/npm/%40giladbarnea%2Fpi-custom-footer.svg?variant=secondary)](https://www.npmjs.com/package/@giladbarnea/pi-custom-footer)
[![npm downloads](https://shieldcn.dev/npm/dm/%40giladbarnea%2Fpi-custom-footer.svg?variant=secondary)](https://www.npmjs.com/package/@giladbarnea/pi-custom-footer)
[![CI tests](https://shieldcn.dev/github/ci/giladbarnea/custom-footer.svg?workflow=test.yml&branch=main&variant=secondary)](https://github.com/giladbarnea/custom-footer/actions/workflows/test.yml)
[![Pi 1.10 and 1.11](https://shieldcn.dev/badge/Pi-1.10_%7C_1.11.svg?variant=secondary)](https://github.com/earendil-works/pi)
[![zero dependencies](https://shieldcn.dev/badge/zero_dependencies.svg?variant=secondary)](https://github.com/giladbarnea/custom-footer/blob/main/package.json)
[![TypeScript](https://shieldcn.dev/badge/typescript.svg?logo=typescript&variant=secondary)](https://www.typescriptlang.org/)
[![MIT license](https://shieldcn.dev/github/license/giladbarnea/custom-footer.svg?variant=secondary)](https://github.com/giladbarnea/custom-footer/blob/main/LICENSE)

A live, theme-native cockpit around [Pi](https://github.com/earendil-works/pi)’s editor — built from a 40-column phone up to a wide desktop.

</div>

![Custom Footer wrapping the Pi editor: model, thinking level, session name and ID, and loaded skills with token ages above; git branch, cwd pill, context gauge, cost, prompt cache hit rate, and live warm countdown below](assets/hero-editor.png)

*Model, thinking, session ID, and loaded skills above the editor; place, context, spend, cache health, and warmth below.*

---

## Install

```sh
pi install npm:@giladbarnea/pi-custom-footer
```

Pi 1.10.x & 1.11.x · Node >= 22.19 · zero runtime dependencies · zero config.

---

## Mobile friendly

Most status bars clip or explode into five lines the moment you open a tmux split, switch to an iPad, or SSH in from a phone.

Custom Footer ranks every detail and sheds what matters least first — down to a 40×21 phone screen with the keyboard up.

![The same live Pi session rendered at four terminal sizes: 146x40 desktop, 98x30 tmux split, 56x24 narrow pane, and 44x21 phone over SSH](assets/responsive-widths.png)

*The same live session from desktop to phone over SSH. Skill rows scale with terminal height.*

- **Width-ranked:** drops suffixes, labels, rounding, and icons before hiding any fact.
- **Zero-cost resize:** header and footer share one cached snapshot and never rescan history on resize.

---

## Prompt cache that explains itself

See cache health while you can still act on it.

- **Session reuse & last turn:** `98.8% session (2.0M reused)` plus `hit 99%` / `miss 45%` (`> 90%` cached = hit).
- **Miss alerts that stick:** flags idle gaps or model switches with extra cost (`miss after 6m idle: 199k re-billed $0.38`) — **outranking routine stats** on narrow screens.
- **Live warm countdown:** `warm for 26m`, ticking every minute across cache TTL, Pi's idle warming, and [`pi-keep-cache-warm`](https://github.com/giladbarnea/pi-keep-cache-warm).

![Three rendered footer states: healthy and warm with quiet green ramps; a 6-minute idle cache miss at full width, 44 columns, and 34 columns; and high context pressure with an over-budget weekly quota pace bar](assets/cache-and-pace.png)

*Quiet when healthy. Loud only when something needs action.*

---

## Loaded skills, with context depth

A row above the editor lists every skill still in context alongside its **token age** (`tdd -18k`) — how far context has grown since it loaded.

- **Every load path:** tracks `/skill`, `read`, and bash commands that print a skill's whole file (`cat`, `sed`, `head`), whether called directly or inside a codemode script, including a script that prints them inside an object. A bash command counts only paths it spells out.
- **Truthful across edits:** compaction, forks, and native context edits drop skills removed verbatim and restore them if brought back.
- **Changed on disk:** `cleanup*` marks a skill when one of its files, its `SKILL.md` or any file under its folder, no longer matches its latest copy in context, including after the agent edits it, until that file is read again. Only `SKILL.md` decides whether the skill is listed. Checked on session events and once a minute, never per redraw.
- **Height-aware:** 1 row at 21 terminal rows, 2 at 22–29, 3 at 30–37; sheds ages → separators → middle-truncation (`caut…ctor`) → `+N`.

---

## Theme-native color grammar

Zero hardcoded colors. Truecolor RGB blending from your active Pi theme, with clean 256-color fallback.

- **Ramps for measurements:** context, cache, and pace stay muted when healthy and heat up only when actionable.
- **Families for categories:** place (`branch` + `cwd/` pill), spend (`$1.69 sub`), machine (model/thinking), and skills each hold one steady hue.
- **Zero clutter:** strips redundant cwd prefixes from session names, scales decimals by magnitude (`$1.69`, `$12.3`, `$123`), and renders other extensions’ statuses below.

---

## Under the hood

### Shrink order

Each region picks the fullest state that achieves the fewest lines:

- **Footer formatting:** `(reused)` suffix → pace bar & `resets in` → labels → cache share & rounded cost → padding & separators → branch icon.
- **Footer facts:** `sub` → stale pace age → pace & reset time → plain `hit`/`miss` → token counts → session hit rate → `target` → warm time → cost/turn → miss cause *(keeps cost)* → target rate *(only if it alone adds a line)*.
- **Header:** separators → thinking (`high` → `h`) → session ID (first two segments).
- **Skills:** token ages → separators → middle-truncate (`caut…ctor`, 4 chars/side) → `+N`.

### Optional weekly quota pace

`pace ━━━━●┊─── 1.07× ≤ target 1.18× · resets in 12h`

- **Passive & offline:** reads `~/.cache/quota/provider-usage.json` (Claude, Fable, or Codex) — never runs commands or fetches; hidden if absent.
- **Heat-mapped:** dot passes `┊` and `≤` flips to `>` when over budget; readings past 30m show their age (`· 2h old`).

### Works well with

- [`@giladbarnea/pi-keep-cache-warm`](https://github.com/giladbarnea/pi-keep-cache-warm) — extends the live `warm for` countdown while armed.
- [`@giladbarnea/pi-self-edit-context`](https://github.com/giladbarnea/pi-self-edit-context) — native context edits immediately update tracked skills.
- [`@giladbarnea/pi-context-auto-heads-up`](https://github.com/giladbarnea/pi-context-auto-heads-up) — gives the agent itself a heads-up at 50% / 75% / 90% context.
- [`@giladbarnea/pi-simple-team`](https://github.com/giladbarnea/pi-simple-team) — flat, live multi-agent teams in Pi.

---

## Development

```sh
npm ci
npm test
npm run check
```

Offline tests cover 30–240 column layouts, height-scaled skills, Pi cache-miss parity, expiry timing, forks, compaction, and context edits.
