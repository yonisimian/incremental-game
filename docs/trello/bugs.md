# Bugs

Exported from the Trello board. [Back to the index](README.md).

## Click effect

[Trello card](https://trello.com/c/OGW1nIX7)

**Status (2026-12-19):** Unclear. Space clicks from any panel and earns income by design, while the click VFX only show on the Play panel. #159 removed the combo counter and the shockwave, which may have been what Yonni saw.

Yonni said that the click effect working even not in the click panel, Tal could not reproduce it. Tal _could_ reproduce it don't lie to me ni🅱️🅱️a.

## Sometimes buy generator don`t work

[Trello card](https://trello.com/c/203gjz4w)

**Status (2026-12-19):** Not fixed. Likely cause: the generators panel replaces its list's HTML whenever a cost, count or affordability changes, so a click whose press and release land on different button elements is lost. #172 fixed the same pattern for tree nodes.

## Edit numeric validation with a string

[Trello card](https://trello.com/c/hVaUcvMj)

**Status (2026-12-19):** Still happens. The editor's number inputs turn non-numeric text into 0, and 0 is a valid prepare time. Only the slot-cost fields reject a blank, and effect params show "value is required".

example: for prepare time in attacks I can write “hhh“ and it will let me copy the json without error nut the value will be 0

## Tal game slow

[Trello card](https://trello.com/c/VgKQ5BI8)

The problem is intermittent, so the checks below are for the moment it happens again.

1. **Was the server restarting at that moment?**

Look at the terminal running `pnpm dev`. Each boot prints an `incremenTal server listening` line. If you see it more than once shortly after start, or right around the time you loaded the page, the restart theory is confirmed. You can also save any file in `shared/src` and reload the page a second later to reproduce it on purpose.

1. **Is it the 2 second client timeout or a real failure?**

In the Firefox Network tab, open the aborted request and look at the Timings panel. If it sits in "Waiting" or "Blocked" for about 2000 ms and then aborts, it is the client's own AbortController firing at network.ts:81. A quick experiment is to temporarily change HEALTH\_COLD\_START_MS to 10000. If the slow loads disappear, the server does eventually answer and the timeout is just too tight.

1. **Is the Windows to WSL hop the slow part?**

When it is misbehaving, run this from a Windows PowerShell and from a WSL terminal at the same time:

```powershell
curl.exe -s -o NUL -w "%{http_code} %{time_total}s`n" http://localhost:10000/
```

```bash
curl -s -o /dev/null -w "%{http_code} %{time_total}s\n" http://localhost:10000/
```

Fast from WSL but slow or failing from Windows means WSL's localhost port forwarding is the bottleneck.

1. **Rule out IPv6 localhost.**

Firefox tries `::1` before `127.0.0.1` for localhost, and WSL2 forwarding of IPv6 localhost is known to be flaky. Vite is bound to IPv4 only, the game server to all interfaces, so they can behave differently. To test, change `client/.env.development` to `ws://127.0.0.1:10000/ws`, restart the client, and see if the issue goes away. Also check `%UserProfile%\.wslconfig` for `localhostForwarding` or `networkingMode=mirrored`, which change this behavior.

1. **Confirm the backoff is what makes it long.**

After an abort, note how long until the next GET to port 10000 appears in the Network tab. If the gaps go 1s, 2s, 4s, 8s, the doubling in `scheduleReconnect` is why a short hiccup turns into a long wait.

Checks 1 and 2 are the fastest and will most likely settle it. Send me what you see and I can propose the fix that matches.

## In the attack prepare cost there is no interpolation

[Trello card](https://trello.com/c/wpAMgkqz)

**Status (2026-12-19):** Not fixed. #160 interpolates the counters and countdowns, but the held/needed shortfall on an unaffordable attack still updates only on snapshots.

## Mutual pacts does not double when bought by two players

[Trello card](https://trello.com/c/1kprtg6T)

**Status (2026-12-19):** Still undecided. A pact both players signed counts once, and nothing stops the second player buying it, so their purchase adds nothing.

I dont know if it a bug but need to decide.

If we not double the affect then maybe we deny the second player to purchase this pact?

## Claude

[Trello card](https://trello.com/c/75AovOMG)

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

## refresh on phone disconnects

[Trello card](https://trello.com/c/q5zKIdkp)

**Status (2026-12-19):** Not fixed. A disconnect forfeits the match at once (the grace period is a TODO in `server/src/match.ts`), and a new socket gets a new identity.

## after lobby disconnect the code does not work

[Trello card](https://trello.com/c/KFBos1Gi)

**Status (2026-12-19):** Not fixed. When the socket closes, the server removes the player from the room and destroys it if empty, but the client reconnects still showing the old room screen and code.

## the round timer sometimes glitches for half a second

[Trello card](https://trello.com/c/tcPLTUFr)

**Status (2026-12-19):** Not fixed. Likely cause: the round timer re-anchors on every snapshot with no forward-only clamp (the game clock has one), so a late snapshot stalls it and the next one makes it jump.

## Archived

### Bugs I found

[Trello card](https://trello.com/c/F2fVF1mH)

The first bug seems to be different If I configure the time to be 10 seconds I will start the game with timer showing 9, and end the game when the game reaches 0 and then one second.

I think it is because the time showing only full seconds so what really happens is I start with 9:99 but will show 9 And in the end it is show 0 but it is 0:99 so I wait for a second

Suggestion in the last seconds to show more precise the time with Decisecond or even Centisecond

#### Checklist

- [ ] timed match is 30 seconds but starts at 31 (need to see if it finished when 1 switches to 0 or one second after 1 switched to 0)
- [x] after hitting "Rematch" I can't hit "Play against a bot"
- [ ] Something with the editor when you make new node and then rename it, you cannot export with message [idler] flavor 'medieval': references unknown upgrade 'node'
- [ ] Yonni said that the click effect working even not in the click panel, Tal could not reproduce it.

### Stale flavour

✅ Done · [Trello card](https://trello.com/c/9Dyc8NGo)

Something with the editor when you make new node and then rename it, you cannot export with message [idler] flavor 'medieval': references unknown upgrade 'node'

### Match Timer

✅ Done · [Trello card](https://trello.com/c/ff1BT3OH)

If I configure the time to be 10 seconds I will start the game with timer showing 9, and end the game when the game reaches 0 and then one second.

I think it is because the time showing only full seconds so what really happens is I start with 9:99 but will show 9 And in the end it is show 0 but it is 0:99 so I wait for a second

Suggestion in the last seconds to show more precise the time with Decisecond or even Centisecond

### Passive attack

✅ Done · [Trello card](https://trello.com/c/Cl7EKEqY)

Doing a game with two players, player 2 have 10 wood per sec Player one doing the passive attack, in his espionage panel he sees that player 2 doing 9 wood per sec, but in players 2 window nothing changed.

### Dominant Generators

✅ Done · [Trello card](https://trello.com/c/uqW6Q5oA)

It works but in case of tie both generators get the bonus, we want only one of them (the lower tier/who was before/after)

### Low tier support

✅ Done · [Trello card](https://trello.com/c/35mr6CXy)

The first upgrade work almost good.

Need to verify how the modifier works.

But it looks like the second level of this generators does not do anything.

### Highlight multiplier upgrade

✅ Done · [Trello card](https://trello.com/c/CSVN6cBA)

When you by the highlight additional multiplier the first time, all good. From the second time onward it does not add more.
