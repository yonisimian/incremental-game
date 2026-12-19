---
trello: https://trello.com/c/75AovOMG
status: open
---

# Client doesn't predict its own pact bonus

**Status (2026-12-19):** Not fixed. The client still takes pact bonuses only from the server snapshot.

**The problem.** The client predicts optimistically so clicks feel instant. When you press Drum Accord, the client immediately deducts 300 Wood, opens the window, and shows "Active for 15s". That part is predicted correctly, using the same shared `applyPactActivation` the server runs.

What the client does not predict is what the window is worth. Click income on the client is computed from your own modifiers plus a list the server sent called `pactBonuses`. That list is the server's resolved answer to "what are the pacts in force paying you right now". The client never computes it itself. It just stores whatever arrived in the last state update, at game.ts:1082.

So the sequence is:

1. You press Drum Accord. The window opens locally. `pactBonuses` still says "nothing", because the server has not heard about the activation yet.
2. You click Wood a few times. Each predicted click is priced at ×1, since no pact bonus is known.
3. Up to half a second later the server's state update arrives with the ×2 bonus. Reconcile replays your unacknowledged clicks on top of the server snapshot, now at ×2. Your Wood count jumps up.

The card also shows no worth lines in that gap, because they come from the same list. It is a half-second visual hiccup, not a scoring bug. The server always credits the right amount. But the whole point of the ackSeq replay is that predicted values match what the server will credit, so the number never jumps. For this one case, it jumps.

**The fix.** For your own window, the client has everything it needs. A `pactProductionModifier` effect, which is what gives Drum Accord its ×2, is a flat authored value. It reads no opponent state. Only the mirror effects, like Trade Route's "+2% per enemy woodcutter", need the partner snapshot the server has.

So the client would compute, for its own open windows, the pact modifiers whose outputs are flat `pactModifier` kinds, and merge them with the server-sent list. Roughly: in `externalModifiers`, add the flat outputs of your own open windows that the server list does not yet mention, so the predicted click pays ×2 the moment the window opens. Once the server update arrives, its `pactBonuses` entry for that pact takes over and the local one is dropped, so nothing is counted twice.

Concretely that means a small shared helper, something like "flat bonuses of the owner's open windows", that both the client prediction and the relations panel's worth lines can read. The panel would then show "+100% per click" instantly too.

**Why I left it.** It is a feature-level change to the prediction path rather than a correction, and it touches the reconcile logic, where a mistake would double-count a bonus for a tick. It deserves its own small change with its own test, where you activate, click in the gap, and check the predicted total equals the reconciled total.
