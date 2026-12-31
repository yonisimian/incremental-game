# Scalable active attack

## Status: WIP · `feat/scalable-active-attack` · [#273](https://github.com/yonisimian/incremental-game/pull/273)

From the board card "Scalable active attack". Every decision below was made without review, at the user's request.

## Problem

An active attack has one size. A player who has saved up can only throw the same strike again, so there is no choice between a quick jab and one big hit.

## Approach

An active attack may carry a `scaling` block. Its card then has a slider, "Force ×1.0" up to the block's `max`, and everything on the card (price, power, timings) is quoted at the picked force.

```json
"scaling": { "max": 3, "prepareCost": 1.5, "cooldown": 0.5, "power": 1 }
```

Each number is the stat's growth per ×1 of force: at force `s` the stat is multiplied by `1 + growth × (s − 1)`. Above, force ×2 costs ×2.5, rests ×1.5 and hits ×2. Prices are `prepareCost`, `prepareTime` and `cooldown`; gains are `power` and `duration`.

- The activation carries the force. The server holds it to the attack's range and treats anything that isn't a number as ×1.
- It is stamped on the pending strike and then on the debuff window, so moving the slider later changes nothing already thrown.
- It multiplies on top of the `attackStat` upgrades. An upgrade's flat seconds are added after both.
- The match log records it and the simulator replays it.

No tree is changed. Which `idler` attacks should scale is a balance decision.

## Decisions (blocking, decided here)

1. **A continuous slider in steps of 0.1**, as the card asks.
   - Other option: two or three named sizes (light, normal, heavy) as buttons. Easier on a phone and to balance.
   - Other option: hold the button to charge.
2. **The author picks which stats grow, and how fast.** Boot validation asks for at least one price and one gain, and rejects a stat the attack doesn't have.
   - Other option: one fixed rule for every attack, such as double the cost for double the power.
3. **Growth is linear.** The price can still grow faster than the gain by giving it a larger number.
   - Other option: an exponent per stat, for prices that accelerate.
4. **×1 is the bottom**: an attack is never thrown weaker than authored.
   - Other option: a `min` below 1, for a cheap poke.
5. **The slider keeps its place** between strikes and rounds, until the page is reloaded.
   - Other option: go back to ×1 after each strike.

## Open questions (not blocking)

1. **Should the enemy see the force?** Today an alert names the attack at most. Options: hide it (current); show it to a player who can already see which attack is coming.
2. **Should force cost stealth?** A bigger strike could be easier to spot. That is one more price in the list.
3. **Should the bot use it?** It always throws ×1 today.
4. **Should active pacts scale too?** They have the same cost, window and cooldown.
5. **Queue simulator form:** a queued attack in the dev panel is thrown at ×1; an imported match keeps its force. A field could be added.

## Files

- `shared/src/attack-scaling.ts` — the force's range and factors.
- `shared/src/attacks.ts`, `shared/src/modes/index.ts` — applied in `collectAttackParams`, stamped, boot checks.
- `shared/src/types.ts`, `tree/schema.ts`, `match-log.ts`, `simulation/` — the block, the action field, the log and the replay.
- `server/src/match.ts`, `client/src/game.ts` — activation and prediction.
- `client/src/ui/panels/attack-panel.ts`, `style.css` — the slider.
- `client/src/dev/editor/` — the scaling section of the attack editor.

## Tests

Shared: range, price, delay, strike, window, cooldown, rewind history, simulator, boot checks. Server: an out-of-range and a non-number force through a real match. Client: the slider (re-quoting, surviving a re-render, locking in flight) and the editor section.
