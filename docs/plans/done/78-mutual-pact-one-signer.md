# One signer per mutual passive pact

## Status: Done · 2026-12-31 · `feat/mutual-pact-one-signer` · [#262](https://github.com/yonisimian/incremental-game/pull/262)

Grows from the board card "One signer per mutual passive pact" (first filed as the question "Mutual pacts does not double when bought by two players"), deleted in this branch.

Decisions taken (2026-12-31):

- Once one player holds a mutual passive pact, the other cannot buy it. Doubling the effect was rejected because it would make mutual pacts stronger than they are tuned for.
- **Passive only.** Active mutual pacts stay buyable by both, because holding one gives you your own timing and cooldown.
- A mutual passive pact may only be gained by buying it: boot validation rejects every other route.
- The tree shows the node as "signed by your opponent, already in force", not as a plain locked node.
- A buy that loses a race is rolled back with a message, not silently.

## Problem

A mutual passive pact one player signed already gives both players its buffs, and counts once when both sign it (`pactsInForce` in [pacts.ts](../../../shared/src/pacts.ts)). So today the second player can buy it and get nothing for the upgrade and the pact slot.

## Approach

### 1. A stamp: `PlayerState.partnerSignedPacts`

`purchaseBlockReason` reads one player's state, and the partner's pacts live in the other. Cross-player purchase rules already have a pattern: the server stamps the result on the player's own state (`incomingPurchaseLocks`), and every purchase path reads the stamp. This one follows it:

- `partnerSignedPacts?: string[]` on `PlayerState`: the mutual passive pacts the partner holds, in mode order. Absent when none, like the other stamps.
- New `partnerSignedPacts(partner, mode)` in `pacts.ts`, the passive half of what `sharedPacts` already reveals.
- Stamped in the server's `syncCostFactors` beside the other stamps, which already runs before every action batch, before the bot's turn and before each broadcast. A partner's pacts only change through the partner's own batch, so the stamp is fresh whenever a buy is judged.
- Carried by the client's `clonePlayerState`, so a replayed optimistic buy is refused as the server refused it.

Not added to the match log: a replay only replays buys the server accepted, so a missing stamp can never refuse one.

New field, justified: it is the one way the shared purchase rule can see the partner without changing the signature of `purchaseBlockReason` and every caller. The client already has the same ids in `OpponentView.pacts`, but reading them there would split the rule between the server and the client.

### 2. The purchase gate

A new `PurchaseBlockReason`, `'pact-signed-by-partner'`, returned when the upgrade unlocks any pact in `partnerSignedPacts` (read from the `unlockPact` gate index). It sits with the permanent reasons, ahead of `'pact-slots'`: a slot would not help. An upgrade that unlocks several pacts is refused when any of them is signed, so the "one holder" rule holds without exceptions. Boot already rejects such a signer (see below).

### 3. Boot validation

In `validateModeDefinition`, a mutual passive pact must not be unlocked by:

- the mode's starting effects,
- an upgrade that starts owned (`startOwned`),
- an upgrade that a perk's `start.upgrades` grants.

A perk's `effects` can't unlock a pact already (`unlockPact` doesn't allow the `perk` host). Together with the gate, at most one player ever holds a given mutual passive pact. The shipped trees pass the rule.

The partner can never buy the signing upgrade, so it must be a leaf that only signs: boot rejects a signer that carries any other effect or that another upgrade lists as a prerequisite. Otherwise the player who didn't sign would silently lose that effect or subtree. The cost: the signer can't be rewarded for signing first (an extra effect, or a follow-up only the signer reaches), so the other player rides free. Loosening this rule is how to add such a reward.

### 4. Client

- `NODE_STATE_CLASS`: the new reason gets its own class, `partner-signed`: not dimmed, with a dashed accent ring, since the pact is in force.
- Upgrade detail: "Signed by your opponent — already in force for you".
- When a snapshot shows the opponent signed a pact this player had optimistically bought, the existing "signed by the enemy" toast changes to: "<pact>: the enemy signed it first — it's in force for you, and nothing was spent". Detected from the pacts the player held before the reconcile, so it works whether or not the batch was already acknowledged.

### 5. Bot

`advancePlan` drops a step refused with `'pact-signed-by-partner'`, like `'pact-slots'`.

## Files

- `shared/src/types.ts`: `partnerSignedPacts`.
- `shared/src/pacts.ts`: `partnerSignedPacts()`, `unlocksPartnerSignedPact()`.
- `shared/src/purchase-validation.ts`: the new reason.
- `shared/src/modes/index.ts`: the boot rule.
- `server/src/match.ts`: the stamp.
- `server/src/bot.ts`: drop the step.
- `client/src/game.ts`: clone the stamp, the toast.
- `client/src/ui/components.ts`, `client/src/ui/upgrade-detail.ts`, `client/src/style.css`: the node.

## Tests

- Shared (logic, `pacts.test.ts`): `partnerSignedPacts` lists only mutual passive pacts; `purchaseBlockReason` returns the new reason for a stamped pact, ahead of a full slot budget, and not for a one-sided, unsigned or mutual active pact; each boot route throws, a signer with another effect or a dependent throws, and the routes stay open for one-sided and active pacts.
- Server (unit): after one player signs the test tree's mutual `p3`, the other is stamped, their buy is refused and nothing is charged (`match.test.ts`). The bot skips a stamped pact and signs the rest (`bot.test.ts`).
- Client: the upgrade detail shows the reason and disables Buy (DOM unit). A predicted signature that loses the race is undone with the race toast, whether its batch was still pending or already acked, and a stamped one is never predicted (node tier, toasts mocked, `attack-event-toasts.test.ts`).

## Open questions

None.
