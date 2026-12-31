# Perception and stealth points

## Status: Done · 2026-12-31 · `feat/alert-stealth-points` · [#258](https://github.com/yonisimian/incremental-game/pull/258)

Grows from the board card "Alert weight", deleted in this branch.

Decisions taken (2026-12-31):

- **Stealth is mandatory, at least 1**, on every active attack that carries effects. No default: a forgotten value fails at boot.
- **Attackers can raise stealth**, through a new `stealth` stat on `attackStat`.
- **Stealth and perception show in the data panel** only: not on the attack card or the warning.
- **The idler numbers** in the table below are accepted as a first pass.

## Problem

The attack alert built in [the attack alert plan](../done/41-attack-alert.md) warns a fixed number of seconds before every enemy strike: `d-alert` gave 5 seconds, each `d-as` level added 1, and that lead was the same for a cheap Misdirection and a slow Termite Swarm. Attacks had no way to be harder or easier to see coming.

## Approach

Make the warning a contest between two numbers:

- **Perception**: what the defender has. The `attackAlert` effect grants it, in place of seconds. Named after the common perception-against-stealth pairing in games.
- **Stealth points**: what each active attack has. A new field on the attack definition, raised by the attacker's `attackStat` upgrades.

An incoming strike shows up `perception / stealthPoints` game seconds before it lands. With 100 perception, a 50-stealth attack is announced 2 seconds early and a 25-stealth attack 4 seconds early.

**The prepare time is not touched.** Stealth and alert decide only _when the warning appears_. The strike still lands at its `readyAtSec`, worked out from `prepareTimeSec` and the attacker's `attackStat` exactly as before. Nothing here delays, speeds up or cancels a strike. As before, the lead is not clamped either: a lead longer than the strike's prepare time means the warning appears as soon as the attack is fired.

The reveal (`d-aa`, `revealAttack`) is unchanged: it still only adds the attack's name to the warning.

## Changes

### 1. Stealth points on the attack

- `AttackDefinition.stealthPoints?: number` ([types.ts](../../../shared/src/types.ts)), and `stealthPoints: z.number().min(MIN_STEALTH_POINTS).optional()` on `AttackSchema` ([tree/schema.ts](../../../shared/src/tree/schema.ts)). Optional in the type only because passive attacks don't have it.
- `MIN_STEALTH_POINTS = 1` in [game-config.ts](../../../shared/src/game-config.ts).
- `validateModeDefinition` ([modes/index.ts](../../../shared/src/modes/index.ts)) requires it on an active attack with effects (next to `prepareCost` / `prepareTimeSec`), rejects a value below 1 on a programmatically built mode, and rejects it on a passive attack. Effect-less active placeholders stay legal, as they are for the cost and the delay.

### 2. The `stealth` stat on `attackStat`

`stealth` joins `ATTACK_STATS` ([attack-stat.ts](../../../shared/src/effects/seed/attack-stat.ts)) with direction `increase` (more stealth helps the attacker). It takes `add`, `mult` and `offset`: stealth points are a single, well-defined unit, so `offset: 2` means "+2 stealth per level". Active attacks only (`attackStatsFor`).

`AttackParams` gains `stealth` (the multiplier) and `stealthOffset` (the points). `getAttackStealthPoints(def, params)` in [attacks.ts](../../../shared/src/attacks.ts) is the authored value scaled, then shifted, floored at `MIN_STEALTH_POINTS`, the same shape as the timing getters. Boot validation also rejects a stealth `offset`, `add` or `mult` that already floors the attack to 1 at one copy, the twin of the existing check for timings. Unlike the timings, a scaling drawback can reach the floor too, since an authored stealth can sit on it.

### 3. Stealth is stamped on the strike

`PendingAttack` gains a required `stealthPoints`, set by `applyAttackActivation` from the attacker's stats at the moment of firing, as `readyAtSec` already is. This was not in the first draft (which looked stealth up from the mode on every broadcast). Stamping is simpler and fixes a real problem: with a live lookup, a stealth upgrade bought while a strike is in flight would shrink the lead and make a warning already on the victim's screen disappear early. It also means `incomingAttacksWithin` needs no `mode` parameter.

### 4. Perception on the effect

The `attackAlert` param and output field `leadSec` are renamed to `perception`. Everything else stays: `perception × owned`, `revealAttack` is a flag, a ref must grant at least one of the two, and the effect keeps its name. `AttackAlert` (the collected grant) is `{ perception, revealAttack }`.

`alertLeadSec(alert, strike)` is `alert.perception / strike.stealthPoints`, and `incomingAttacksWithin` filters each pending strike by its own lead. The server's `projectIncomingAttacks` ([match.ts](../../../server/src/match.ts)) changed one line. The wire message `IncomingAttack` is unchanged (`readyAtSec`, plus `attack` with a reveal), so the game client needed no change.

### 5. Idler authoring

Perception: `d-alert` 10, `d-as` +2 per level (5 levels, max 20). Stealth is independent of prepare time. An attack's hiding power is `prepare × stealth`: the perception that sees it the moment it fires. At most 10, it's loud: even the first alert sees all of it. Between 10 and 20, it's hidden until the alert is upgraded. Above 20, part of it stays hidden even at max perception. The test tree keeps its own values, since its tests pin them.

| Attack | Prepare | Stealth | Hiding power | Warning at 10 | Warning at 20 |
| --- | --- | --- | --- | --- | --- |
| Ale Heist (`a1`) | 3s | 1 | 3 | whole prep | whole prep |
| Steal Wood (`a0`) | 6s | 1 | 6 | whole prep | whole prep |
| Raid Woodcutters (`a4`), Embargo | 10s | 1 | 10 | whole prep | whole prep |
| Fog of War | 3s | 4 | 12 | 2.5s | whole prep |
| Poach Sawmill (`a5`), Numb Hands | 8s | 2 | 16 | 5s | whole prep |
| Misdirection | 2s | 10 | 20 | 1s | whole prep |
| Rewind | 6s | 4 | 24 | 2.5s | 5s |
| Termite Swarm | 15s | 3 | 45 | 3.3s | 6.7s |

Flavor text:

- `d-alert`: "Get 10 perception: you spot an enemy attack (perception ÷ its stealth) seconds before it lands. Unlocks after you have been hit once."
- `d-as`: "+2 perception per level."

No idler upgrade uses the `stealth` stat yet. The idler has no `attackStat` upgrades at all today, so authoring some is left to the [Stealth attack](../../board/gameplay/attacks-pacts/stealth-attack.md) card.

### 6. Editor

- Effect forms come from the schemas, so `perception` and the `stealth` stat show up on their own.
- The attack form is hand-written ([model.ts](../../../client/src/dev/editor/model.ts), [views/attacks.ts](../../../client/src/dev/editor/views/attacks.ts)): a new "Stealth" field on active attacks (`setAttackStealth`). Switching an attack to passive strips it, and a first prepare cost defaults it to 1 so a new active attack loads.
- The `attackStat` preview line ([effect-preview.ts](../../../client/src/dev/editor/effect-preview.ts)) resolves a stealth stat against the attack's stealth, e.g. `a0 stealth: 3 stealth → 6 stealth (L1) · 12 stealth (L2)`.

### 7. Data panel

- Each active attack's stats line shows its resolved stealth after its prep time ([data-panel.ts](../../../client/src/ui/panels/data-panel.ts)).
- The Incoming block shows the player's perception, hidden while it is 0.

## Tests

- **shared** [attack-alert.test.ts](../../../shared/tests/attack-alert.test.ts): renamed to perception; each strike's lead is `perception / stealthPoints` (two strikes landing together, seen at different times); activation stamps the authored stealth, the upgraded stealth, never below 1, and keeps the stamp when stealth is bought mid-flight, while `readyAtSec` stays the same; validation requires stealth, rejects it below 1 and on a passive attack, rejects a flooring offset, add or mult and accepts a stealth stat.
- **server** [match.test.ts](../../../server/tests/match.test.ts): the alert tests use perception against `a0`'s 3 stealth; a new test makes `a0` stealthier and checks that the warning comes later and the strike still lands on time.
- **client**: editor model tests for the stealth field, a preview test for the stealth stat, and the effect-form error test renamed.
- Fixtures that build active attacks or pending strikes by hand gained a `stealthPoints`.

## Complexity check

- **New fields:** `stealthPoints` on `AttackDefinition` and on `PendingAttack`; `stealth` / `stealthOffset` on `AttackParams`. **One new stat** on an existing effect. **One rename** (`leadSec` → `perception`). No new effect, collector or wire field.
- No migration: nobody plays yet, so the files are renamed in place.
