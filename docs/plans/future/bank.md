# Bank: a vault, investments, and loans

## Status: Design (not scheduled)

A new gated panel with three single-player financial products. Each one is a
decision about **when** to hold resources, the axis attacks already stress
(steals read the stockpile you _hold_) but nothing lets you answer yet:

| Product        | Verb                      | Trade-off                                                                                          |
| -------------- | ------------------------- | -------------------------------------------------------------------------------------------------- |
| **Vault**      | deposit / withdraw        | Vaulted resources can't be stolen, but can't be spent either, and withdrawing costs a fee.         |
| **Investment** | lock an amount for a term | Pays back principal + yield at maturity (the yield counts as score). The money is idle until then. |
| **Loan**       | borrow now                | Resources now, paid for with a self-inflicted production debuff for a fixed window.                |

All three are **pure functions of the player's own state**, so the client can
predict every action and the server stays authoritative. Nothing here needs a
cross-player resolver. The only cross-player effect is that steals can't reach
the vault, and that comes for free (see §3).

---

## What already exists (verified)

- **Steals read `victim.resources` only.** `resolveAttackStrike`
  ([attacks.ts](../../../shared/src/attacks.ts#L491)) computes both `fraction` and
  flat `amount` against `victim.resources[out.resource]` and caps at that.
  Resources kept anywhere else are unreachable, and the code doesn't change.
- **Timed windows are a solved pattern.** `ActiveDebuff { attack, expiresAtSec }`
  is stored on the player, judged at read time against `meta.gameSec`, and swept
  by the server as hygiene (`resolveDueAttacks`,
  [match.ts](../../../server/src/match.ts#L660)).
- **`collectModifiers(state, mode)` is the one production call site.** The
  server's income tick, click path, and pact snapshot, the client's rates, the
  data panel, and the sim all start from it
  ([modes/index.ts](../../../shared/src/modes/index.ts#L1234)). Anything
  derived from the player's own state that goes in here reaches all of them.
- **Self-debuff vocabulary exists.** `enemyProductionModifier` (debuff-guarded,
  outputs `enemyModifier`) + `resolveEnemyDebuffs` turn an authored penalty
  into pipeline modifiers, including the `clickIncome` → incoming-click
  ordering ([modes/index.ts](../../../shared/src/modes/index.ts#L1655)).
- **Score-free crediting exists.** `creditResource(state, r, amt, '')` credits
  without touching score. Stolen resources use it.
- **Panels:** 7 of 10 grid slots are used in idler (play, tree, generators,
  attack, relations, espionage, data). `panelUnlock` gates a tab by panel `id`.
- **Unlock-per-item effects** (`unlockAttack`, `unlockPact`) are 30-line
  echo effects gated by `is*Unlocked`.
- **Active pacts and cooldowns are built** ([48](../done/48-active-pacts.md),
  [47](../done/47-attack-cooldown.md)). This plan doesn't depend on either one.

---

## 1. Mode data

A new optional `bank` section on `ModeDefinition` (and `TreeFile` schema/codec),
authored like `attacks` / `pacts`:

```ts
export interface BankDefinition {
  /** Omit for no vault. */
  readonly vault?: VaultDefinition
  readonly investments?: readonly InvestmentDefinition[]
  readonly loans?: readonly LoanDefinition[]
}

export interface VaultDefinition {
  /** Which resources may be vaulted (subset of `mode.resources`). */
  readonly resources: readonly string[]
  /** Share lost on withdrawal, [0, 1). Deposit is free. */
  readonly withdrawFee: number
}

export interface InvestmentDefinition {
  readonly id: string
  readonly resource: string
  /** Game seconds from investing to payout. */
  readonly termSec: number
  /** Profit share at maturity, e.g. 0.3 = principal × 1.3 returned. */
  readonly yield: number
}

export interface LoanDefinition {
  readonly id: string
  readonly resource: string
  /** Exactly one: a flat principal, or a share of the borrower's lifetime score ("credit line"). */
  readonly amount?: number
  readonly scoreFraction?: number
  /** Game seconds the penalty effects stay in force. */
  readonly durationSec: number
  /** Penalty effects — host `loan` (see §4). */
  readonly effects: readonly EffectRef[]
}
```

Flavor: `ModeFlavor.bank?: { investments: ItemFlavor[]; loans: ItemFlavor[] }`
(`{ id, name, icon, description }`, same as `PactFlavor`). The vault has no
flavor. It is "the vault" and borrows the resource icons.

**Loan principal scales with `score` (`scoreFraction`).** A flat principal
is either trivial or useless depending on when in the round it's taken. Score
never decreases and is already in state, so a credit line pegged to it gives
the client and server the same number, with no rate snapshot to disagree about.
`amount` is kept for flat early-game loans. This follows `stealResource`'s
exactly-one-of `fraction | amount` rule.

`validateModeDefinition` additions: vault/investment/loan resources ∈
`mode.resources`, unique ids, flavor coverage both ways, `withdrawFee ∈ [0,1)`,
`termSec > 0`, `yield > 0`, `durationSec > 0`, exactly one of
`amount`/`scoreFraction`, loan effects legal on host `loan`, and no
`highlightFactor` field on a loan penalty (§4).

---

## 2. Player state

Three optional fields. Each is absent when empty, the same convention as
`activeDebuffs`:

```ts
/** Resources held in the bank's vault, keyed by resource. Unreachable by steals, unspendable. */
vault?: Record<string, number>
/** Open investments; paid out by the server tick at `maturesAtSec`. */
investments?: { readonly id: string; readonly principal: number; readonly maturesAtSec: number }[]
/** Open loan penalty windows. Read by `collectModifiers` while `gameSec < expiresAtSec`. */
activeLoans?: { readonly id: string; readonly expiresAtSec: number }[]
```

**Why these aren't a single `bank?: {...}` object:** the flat fields match `pendingAttacks` /
`activeDebuffs` / `activePacts`, and each has its own sweep. Either
way needs the same clone code.

**Why the vault isn't a pseudo-resource like `r0_vault`:** resources are wired into flavor,
rates, the pipeline, intel keys and `relativeModifier` sources. A resource the
pipeline must never produce would need exceptions in all of those places.

Must be carried by `clonePlayerState` (client) and `playerWithoutGenerators`
(shared). All three are **predicted** (the action itself creates them), so the
clone is deep.

---

## 3. Vault

- `bank_deposit { resource, fraction }` moves `fraction × held` from
  `resources[r]` to `vault[r]`. Score is untouched.
- `bank_withdraw { resource, fraction }` moves `fraction × vaulted` back,
  credits `× (1 − withdrawFee)` with `creditResource(…, '')`, and burns the fee.

**The wire carries `fraction ∈ (0, 1]`, not an amount.** The UI buttons are
50% / All, and a fraction survives server/client drift. The case that matters is "deposit all" sent just
before a strike. The server deposits what is actually there, and the reconcile
replay recomputes from the reconciled state. An absolute amount would be
rejected whenever a steal or tick shifted the stockpile under it.

**Protection is free.** Vaulted resources aren't in `resources`, so
`resolveAttackStrike`, both steal shapes, and their caps never see them. No
change is needed in attacks.

**Side effects, all intended:**

- A vaulted stockpile no longer feeds `relativeModifier` sources
  (`resource:r0`).
- The enemy's intel shows a stockpile that is smaller than it really is.
- The vault is the reason to take a `r0` steal alert seriously: deposit, eat
  the fee, and deny the 10%.

**Why a fee and no interest:** with a free vault the dominant play is "vault
everything, withdraw just before each buy," which turns steals into a
click tax. The fee makes vaulting a reaction to a threat rather than a default.
Yield belongs to investments.

**Balance note:** `a0` steals 10% of held `r0`. A 10% fee makes pre-emptive
vaulting break-even against a single landed steal, so the vault only pays off
when a steal is actually coming. That is the attack alert's job. Tune `withdrawFee` with
check-balance, not in this doc.

---

## 4. Loans

- `take_loan { bankId }` credits the principal with `creditResource(…, '')`,
  which **never adds to score** (otherwise borrow → score is free points), and
  pushes `{ id, expiresAtSec: gameSec + durationSec }`.
- Block reasons: `unknown | locked | already-active` (one open window per loan
  id, the same rule as attacks' `already-active`) `| no-credit` (a
  `scoreFraction` loan at score 0).
- No repayment in resources. The penalty window **is** the repayment. That's
  what was asked for, and it's the whole mechanic: a loan moves future
  production to now, at a loss.

**Penalty path.** Loan `effects` reuse `enemyProductionModifier` by adding a
new host, `loan`:

```ts
// enemy-production-modifier.ts
hosts: ['passiveAttack', 'activeAttack', 'loan']

// modes/index.ts — inside collectModifiers, after generators
modifiers.push(...resolveEnemyDebuffs(collectLoanDebuffs(state, mode), state, mode))
```

`collectLoanDebuffs` walks open `activeLoans` (read-time expiry against
`meta.gameSec`, like `windowsInForce`) and gathers `enemyModifier` outputs
unscaled. Loans have no `power`.

**Why inside `collectModifiers` and not beside `collectEnemyDebuffs` at the call sites:**
it's the borrower's own state, and putting it here means the server tick,
click path, pact snapshot, client rates, data panel and sim pick it up with
zero call-site edits. Putting it beside the enemy debuffs would take 4+ edits
and one would get missed.

**Cost of reuse:** the effect is named "enemy" but also runs on a self-inflicted loan.
It's the same math (a debuff on the holder), so reusing it is better than a
near-identical `loanPenalty` effect. **Restriction:** no `highlightFactor`
on loans in v1. `resolveEnemyDebuffs` folds highlight debuffs into one ratio
per call, and a second call would compound it differently from one fold.
Validation rejects it.

**Late-round loophole (flagged, see open questions):** in the **buy-upgrade**
goal, a loan taken to afford the trophy never gets repaid, because the round
ends. In **timed** and **target-score** goals the principal adds no score, so
a loan only pays off if what it buys out-produces the penalty.

---

## 5. Investments

- `invest { bankId, fraction }` moves `fraction × held` of the product's
  resource into `{ id, principal, maturesAtSec: gameSec + termSec }`.
  Block reasons: `unknown | locked | already-active` (one open investment per product) `| empty`.
- **Maturity is resolved on the server tick** (`resolveMaturedInvestments`,
  beside `resolveDueAttacks`). It returns the principal via
  `creditResource(…, '')` and the profit via
  `creditResource(…, mode.scoreResource)`, so **profit counts toward score** when
  the resource is the score resource. The client doesn't predict the payout.
  It arrives in the snapshot, like a strike.
- Invested resources are also out of steal reach (same reason as the vault).

**Why profit scores:** score is "total earned," and yield is earned. It also
gives resources left over late in the round something to do. Near the end a generator can't
pay back its cost, but a short investment can still mature, so there's a
real choice between late investing and late building. If profit didn't count, an
investment would just be a slower, safer vault.

**Stocks vs. bonds.** v1 is a deterministic **bond** (fixed yield). A true
"stock" needs variance. See open question 1 for a seeded, shared market that
keeps client prediction exact.

---

## 6. Actions, server, client

**Types** (`shared/src/types.ts`): `ActionType` +=
`'bank_deposit' | 'bank_withdraw' | 'invest' | 'take_loan'`. `PlayerAction`
+= `bankId?: string` and `fraction?: number` (`resource` already exists).
`BotAction` gets nothing in v1 because the bot doesn't bank.

**Shared** (`shared/src/bank.ts`, new, mirroring `attacks.ts`):

```ts
isVaultUnlocked / isBankProductUnlocked
bankBlockReason(state, action, mode): BankBlockReason | null
isValidBankAction(state, action, mode): boolean   // incl. fraction ∈ (0,1], finite
applyBankAction(state, action, mode): void        // deposit | withdraw | invest | take_loan
collectLoanDebuffs(state, mode): Modifier[]
resolveMaturedInvestments(state, mode): InvestmentPayout[]   // mutates; server-only caller
openLoanWindows / loanRemainingSec / investmentRemainingSec
```

**One new effect: `unlockBankProduct { product }`.** It gates an investment or
loan the same way `unlockPact` gates a pact. The vault is gated by
`panelUnlock: 'bank'` itself. _Could be deleted:_ if every product becomes
available with the panel, this effect goes away. It's kept because a
"Finance" branch (Bank → Bonds → Moneylender) is how the tree paces
every other system.

**Server** (`match.ts`):

- `processActions`: one branch per action type. Each is
  `isValidBankAction` → `applyBankAction`.
- Tick: `resolveMaturedInvestments` + sweep expired `activeLoans`, beside
  `resolveDueAttacks`.
- `endRound`: clear `vault` / `investments` / `activeLoans` next to
  `activeDebuffs`.
- Purchase locks (embargo) **don't** block bank actions. They aren't purchases,
  and `incomingPurchaseLocks` already exempts selling and activation.

**Client** (`game.ts`): `doBankDeposit` / `doBankWithdraw` / `doInvest` /
`doTakeLoan`, each `isValid… → apply… → queueAction → trackPredicted`, plus
four `case`s in the reconcile replay, all calling the same shared function.

**Latency caveat:** a deposit waits up to one action batch (~500 ms) before it
is sent. If a strike lands in that gap, it takes the stockpile and
reconciliation shows the loss. That's acceptable because the attack alert gives
seconds of warning. Flushing the batch early for `bank_deposit` is possible but
not planned.

---

## 7. Panel

`client/src/ui/panels/bank-panel.ts`, `id: 'bank'`, 🏦. It is added to `gatedPanels`
(after espionage) and `ALL_PANELS`, taking grid slot 8 of 10. Three blocks, each hidden when
nothing in it is unlocked:

- **Vault**: one row per vault resource: `🪵 held 1.2k · vaulted 3.4k`,
  `[Deposit 50%] [Deposit all] [Withdraw all (−10%)]`.
- **Investments**: one card per unlocked product: flavor name/desc,
  `Lock 50% / All → +30% in 20s`. While open: a countdown and the expected
  payout. A warning if it would mature after a **timed** round ends (client
  only, since the client knows `timeLeft`).
- **Loans**: one card per unlocked loan: `Borrow 🪵 X now · 🪵 −40% for 30s`,
  with X live from `scoreFraction × score`. While open: a countdown in the
  attack panel's "active" tone.

Toasts: `💰 Took Moneylender's advance` (own action, predicted). Maturity
toasts would need a server event channel (`bankEvents`, like
`attackEvents`). **Not in v1:** the card's countdown ending and the resource
jump carry it.

---

## 8. Idler content (first pass, numbers to tune)

- Tree: a "Finance" node with `panelUnlock: 'bank'` (vault on `r0`, `r1`,
  `withdrawFee: 0.1`), then two children with `unlockBankProduct`.
- Investment `timber-futures` 🌲: `r0`, `termSec: 20`, `yield: 0.25`.
- Loan `moneylender` 💰: `r0`, `scoreFraction: 0.25`, `durationSec: 30`,
  effect `enemyProductionModifier { stage: multiplicative, field: r0, value: 0.6 }`.

The timed goal is 35 s by default (10–600 s authorable), so a 30 s penalty is
most of a default round. These numbers are placeholders until check-balance
runs.

---

## Phasing

Each phase ships on its own and is useful by itself:

1. **Vault + panel.** State field, 2 actions, schema/flavor/validation, panel
   (vault block), idler node. Delivers "safe from attacks."
2. **Loans.** Host `loan`, `collectLoanDebuffs` in `collectModifiers`,
   `take_loan`, `unlockBankProduct`, loan block.
3. **Investments.** `invest`, tick maturity, investment block.
4. **Tooling.** Editor view `client/src/dev/editor/views/bank.ts` (mirrors
   `pacts.ts`), plus sim/strategy support for `take_loan` / `invest` so
   check-balance can tune them. Both are single-player, so the sim can model
   them exactly, unlike attacks.

---

## Tests

| Tier           | File                                    | Covers                                                                                                                                                                                                                                                                                                         |
| -------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| logic (shared) | `shared/tests/bank.test.ts`             | deposit/withdraw math + fee; fraction bounds; **steal can't reach vault/investments** (`resolveAttackStrike` with a vaulted victim); loan principal leaves score unchanged; loan penalty appears in `collectModifiers` inside the window and not after; maturity pays principal + scored profit; block reasons |
| logic (shared) | `shared/tests/modes.test.ts` (existing) | `validateModeDefinition` rejections: foreign resource, both/neither principal, `highlightFactor` loan penalty, flavor orphan                                                                                                                                                                                   |
| logic (shared) | codec round-trip test (existing)        | `bank` section encodes/decodes                                                                                                                                                                                                                                                                                 |
| logic (client) | `client/tests/game.test.ts`             | reconcile replay of each bank action on top of a snapshot                                                                                                                                                                                                                                                      |
| DOM            | `client/tests/bank-panel.dom.test.ts`   | blocks hidden until unlocked; button disabled states; countdowns; timed-round maturity warning                                                                                                                                                                                                                 |
| server         | `server/tests/…` (match)                | actions validated and applied; investments mature on tick; loans swept; `endRound` clears                                                                                                                                                                                                                      |
| e2e            | `e2e/tests/bank.spec.ts`                | two players: A vaults, B's steal lands, A's vault is intact on A's screen (crosses server authority + WS)                                                                                                                                                                                                      |

---

## Complexity check

| Added                                            | Justification                                                                         |
| ------------------------------------------------ | ------------------------------------------------------------------------------------- |
| 3 `PlayerState` fields                           | One per product, each with distinct lifetime (none / term / window). No derived data. |
| 4 action types                                   | One per verb, each a one-line server branch and one reconcile `case`.                 |
| `ModeDefinition.bank` + flavor                   | Needed for data-driven products, same shape as attacks/pacts.                         |
| Effect host `loan`                               | Enforces placement at load. Reuses an existing effect rather than adding a twin.      |
| `unlockBankProduct` effect                       | **Deletable** if the panel unlock should gate everything.                             |
| New `bank.ts` module + panel                     | The feature itself.                                                                   |
| Coupling: `collectModifiers` reads `activeLoans` | Deliberate: one edit instead of 4+ call sites.                                        |

**Deliberately not in v1** (speculative until playtested): `bankStat` upgrades
(fee/yield/penalty scaling à la `attackStat`), vault capacity, a "heist"
attack that targets the vault, intel on the enemy's vault, bot banking,
maturity/loan toasts via a server event channel, cooldowns (a `cooldownSec`
on loans, like attacks and pacts have, is a one-line addition later).

---

## Open questions

1. **Stocks: bonds or a market?** v1 = fixed-yield bonds (deterministic,
   balanceable). A "real" stock could come from a **seeded shared market**:
   the server sends a seed in `MATCH_START`, and `marketPrice(seed, gameSec)` is a
   deterministic random walk in shared, so both players see the same chart and the
   client predicts exactly. You buy shares at P(t) and sell at P(t′), which
   adds risk and a timing skill with no RNG trust issue. Costs: a PRNG, a
   `MATCH_START` field, a sparkline in the panel, and `sell_shares`. Recommend a later
   plan once bonds are playtested.
2. **Buy-upgrade loophole.** A loan can finance the trophy and never be repaid.
   Accept it as "mortgage the future to win the race," or disable loans in that
   goal? Recommend accepting it for now; `scoreFraction` already limits the size.
3. **Should investment profit score?** Recommended yes (§5). If no, investments
   need a much higher yield to compete with generators.
4. **Late investments in timed rounds.** Warn only (proposed), or have the
   server reject an investment that can't mature before round end? Rejecting
   needs the round end in shared validation, which it doesn't have today.
5. **Withdraw fee vs. delay.** A fee is simple and predictable. A withdrawal
   _delay_ ("wire transfer") is more thematic but needs a pending state and a
   decision about whether funds in transit can be stolen. Recommend the fee.
