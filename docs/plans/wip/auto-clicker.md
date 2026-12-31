# Auto-clicker

## Status: WIP · `feat/auto-clicker` · [#272](https://github.com/yonisimian/incremental-game/pull/272)

From the board card "Auto Clicker". Every decision below was made without review, at the user's request.

## Problem

Automatic clicks exist only as a gift: a pact's `partnerAutoClick` clicks for the _enemy_. Nothing lets a player buy an auto-clicker for themselves, so clicking stops paying as soon as the player's hand does something else.

## Approach

A new effect, `autoClick { clicksPerSec, generator? }`, held by an upgrade, a perk or the mode. It joins the path the gifted clicks already take: the server adds the two rates and credits them each tick, at the player's own click income, to the resource they last clicked. The simulator does the same, so match logs replay.

- An upgrade's rate scales with its level.
- With `generator`, the rate is also per copy of that generator owned. That is how a generator becomes an auto-clicker: a mode-level effect naming it, or an upgrade that teaches it to click.
- The client works out its own rate from its own state, so nothing new goes on the wire. The Play panel's cursor and popups play the sum of both sources. The data panel's Clicking section shows "Your auto-clicks" once there are any, and an upgrade's preview shows the change in clicks per second.

No tree is changed. This adds the capability; whether `idler` should have an auto-clicker, and at what price, is a balance decision.

## Decisions (blocking, decided here)

1. **One effect covers both the upgrade and the generator.** The card asks for "something like generator or upgrade branch".
   - Other option: a new kind of generator that produces clicks instead of a resource. It needs changes to the generator schema, cards, rates and editor.
   - Other option: upgrades only, without `generator`.
2. **An automatic click is not a real click.** It never counts toward peak CPS, total clicks or the rate limit, as with gifted clicks.
   - Other option: count it toward peak CPS, so upgrades that scale with peak CPS reward it. That would let a purchase replace clicking speed.
3. **It lands on what the player last clicked**, the score resource before their first click.
   - Other option: a `resource` param on the effect, so each auto-clicker has a fixed target.
4. **It needs clicking to be unlocked**, and boot rejects it in a mode without clicks.
   - Other option: click from the start, even while the player cannot.
5. **One effect is capped at the human click limit (`MAX_CPS`) per level or copy; the total is not capped.** The upgrade's purchase limit bounds the total.
   - Other option: cap the total at `MAX_CPS` too.

## Open questions (not blocking)

1. **Should the income count in the per-second rates in the header?** Today neither gifted nor own automatic clicks do. Options: leave it out (current); add it to the rate of the resource it lands on; show it as a separate figure.
2. **Should `idler` get one, and where?** Options: an upgrade branch near the click upgrades; a perk; an upgrade that teaches the first generator to click.
3. **Should a generator's card say it also clicks?** Today the data panel shows the total only, and the card's gain figure covers production alone.
4. **Should critical clicks (a separate card) apply to automatic clicks?** To settle when that card is built.

## Files

- `shared/src/effects/seed/auto-click.ts`, `effects/types.ts`, `effects/index.ts` — the effect.
- `shared/src/auto-clicks.ts` — `collectAutoClicks`, its one reader.
- `shared/src/modes/index.ts` — boot checks (known generator, clicks enabled).
- `shared/src/purchase-preview.ts`, `shared/src/simulation/simulate.ts`, `server/src/match.ts` — preview and crediting.
- `client/src/ui/panels/auto-click-vfx.ts`, `data-panel.ts`, `client/src/ui/purchase-preview.ts` — display.
- `client/src/dev/editor/` — picker group, generator options, rename and delete references.

## Tests

Shared: levels, copies, every host, the click gate, boot checks, preview, simulation. Server: crediting through a real match, no peak CPS. Client: the click effects, the data panel row, the editor's generator picker.
