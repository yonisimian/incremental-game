# Raising a one-shot upgrade

An `upgradeLimit` raise may target a one-shot upgrade (`purchaseLimit: 1`), but the tree schema forbids cost scaling on one-shot nodes (`UpgradeNodeSchema` in `shared/src/tree/schema.ts`). So every extra level a raise unlocks costs the same as the first.

Some one-shots also gain nothing from a second level: `timeRetroactive` and the unlock effects (`panelUnlock`, `unlockAttack`, …) are a state, not a quantity, so raising them sells levels that do nothing.

Options:

- Accept it: flat pricing is a valid design choice for a raised one-shot.
- Move the no-scaling rule into boot validation and key it on the reachable limit (`validateUpgradeLimits`), so a raised one-shot may scale.
- Reject raising a one-shot in `validateUpgradeLimits`; the author raises the base `purchaseLimit` instead.

Background: [upgrade limit raises](../../../plans/done/64-upgrade-limit-raise.md).
