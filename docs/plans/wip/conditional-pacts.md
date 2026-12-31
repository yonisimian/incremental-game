# Conditional pacts

## Status: WIP · `feat/conditional-pacts` · [#274](https://github.com/yonisimian/incremental-game/pull/274)

From the board card "Conditional Pacts": "Like active pacts but with condition like: if the enemy in 10 seconds spent 10,000 wood, get boost." Every decision below was made without review, at the user's request.

## Problem

An active pact always pays: sign it, and the boost comes. Nothing rewards reading the enemy, such as guessing that they are about to make a big purchase.

## Approach

An active pact may carry a `condition`, which turns it into a bet on the enemy:

```json
"condition": { "type": "enemySpent", "resource": "r0", "amount": 10000, "withinSec": 10 }
```

Signing pays the price and, after the prepare time, opens a **watch**. The moment the enemy has spent the amount, the pact's window opens for its usual duration, then it rests. If time runs out first, the price is lost and the pact goes straight to its rest.

- The watch is a new list on the signer's state, `pactWatches`, with the spending counted so far. The code that decides which pacts are in force is unchanged: a watch is not a window until it is met.
- The server counts the enemy's spending and decides, since only it sees both players. The client predicts the watch opening and nothing after it.
- The card states the terms, then shows a countdown and progress ("250 / 1,000 🪵 spent").
- The match log records when a condition was met, so replays open the window at the same moment.

No tree is changed. Which pacts `idler` should offer is a balance decision.

## Decisions (blocking, decided here)

1. **It is signed like an active pact, and can be lost.** The card says "like active pacts".
   - Other option: a passive pact that watches all round and pays every time the enemy crosses the line. No choice to make, and no risk.
   - Other option: refund part of the price on a miss.
2. **The boost opens as soon as the condition is met**, not when the watch ends.
   - Other option: always wait out the watch, so the timing is predictable.
3. **Spending means what the enemy pays**: upgrades, generators, attack preparation and pact activation. What an attack steals does not count, and selling a generator does not lower the count.
   - Other option: purchases only.
4. **The signer sees the progress**, even without espionage. It reveals what the enemy spent of one resource for a few seconds, which the signer paid for.
   - Other option: only the countdown; or the progress only with the matching espionage upgrade.
5. **The enemy is not told they are being watched.** They see the pact only if its window reaches them, as today.
   - Other option: warn them, so they can hold back their spending as a counter.
6. **One kind of condition for now.** `type` leaves room for more.
7. **Built from `main`, apart from the conditions in #267.** Those judge a player's own state at one moment; this one adds up what the enemy does over time.
   - Other option: extend that condition model with an "enemy" side and a time limit, once #267 is merged.

## Open questions (not blocking)

1. **Which conditions next?** The enemy buys N generators; attacks you; earns less than X; switches highlight.
2. **Should a met or missed bet show a toast?** Today the card changes state, which a player on another tab won't see.
3. **Should the bot sign pacts?** It signs none today, conditional or not. Its own spending does count toward yours.
4. **A hand-written strategy in the simulator always misses**, because it has no enemy. Should it accept a "met at" time?

## Found on the way

The server cached what pacts are worth once per tick, so a click arriving just after a window opened or closed was still paid at the old rate until the next tick. A bet can open at any tick, so the cache is now refreshed whenever a window is live. This also changes ordinary active pacts, by at most one tick of clicks.

Not fixed here: when a player clicks and signs an ordinary active pact in the same batch, the match log cannot tell which came first, so a replay pays those clicks with the bonus. The real match is right; only the replay drifts.

## Files

- `shared/src/pacts.ts` — the watch: opening, counting, resolving, block reason.
- `shared/src/types.ts`, `tree/schema.ts`, `modes/index.ts` — the block, the state, boot checks.
- `shared/src/match-log.ts`, `simulation/`, `server/src/match-recorder.ts` — logging and replay.
- `server/src/match.ts` — counts every payment, resolves each tick.
- `client/src/ui/` — card, lifecycle, terms text, styles; `stats/round-stats.ts` counts a missed bet as an activation.
- `client/src/dev/editor/` — the condition section, resource rename and delete.

## Tests

Shared: the watch's life, counting, block reasons, simulator, boot checks. Server: a bet met by real purchases, and a full match with a met and a missed bet replayed from its log. Client: the card's terms and progress, and the editor section.
