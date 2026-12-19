# Editor

Exported from the Trello board. [Back to the index](README.md).

## Ctrl z support

[Trello card](https://trello.com/c/zyjt6cuA)

**Status (2026-12-19):** Not done.

## Branches in the tree

[Trello card](https://trello.com/c/enNEQ0wZ)

**Status (2026-12-19):** Partly done. Nodes sit at an offset from their layout parent, so dragging a node moves its subtree, and categories split the tree into islands (#178). Adding a node does not push the other branches aside.

I want to group in the upgrade tree the branches into distinct dynamic branches so if I add one upgrade to right it moves automatically

## Conditional Modifier

[Trello card](https://trello.com/c/h5h28Wnz)

**Status (2026-12-19):** Not done.

Some examples:

If have sum 100 generators, gain additional ale production

If have cps higher than 12, gain bonus clicking power, otherwise gain bonus for generators

If wood production higher than 1000 per sec, gain ale production, otherwise lower ale production

NEW: Maybe don`t add this as effect but as new thing called condition, and the effect part will be just a regular effect in as it now

### Templates

- [ ] If some condition happens then get bonus
- [ ] If some condition happens then get bonus, get other effect otherwise (good/bad)

## Enhance Relative Modifier

[Trello card](https://trello.com/c/CLSJytLk)

**Status (2026-12-19):** Not done. `relativeModifier` still applies its factor per unit, with no step size.

Now it doing the one for one factor

For example if I want an upgrade that for every 10 generators I will get 10 percent boosts, it cant, it will do for every generator give 1 percent boost.

And Update UI in the editor to be more user friendly.

## Configure cost scaling 2

[Trello card](https://trello.com/c/kKWflvM9)

**Status (2026-12-19):** Not done. Cost scaling is still linear or exponential only.

Most of it was done, (cost scaling for each resource, 2 formulas linear and exponential, and editor validation)

need to add option for hardcoded costs scaling without formula

and for more scaling formulas ^ or log.

## multi select in some effects

[Trello card](https://trello.com/c/ya4bbHCd)

**Status (2026-12-19):** Not done. Effect params take a single id. The only multi-target option is the `allResources` and `allGenerators` targets (#142).

now some attacks/effects gave to choose one upgrades/generator/attack.

I want to add an option to select multiply

## Allow bad upgrades

[Trello card](https://trello.com/c/iyDnF45h)

**Status (2026-12-19):** Not done. Validation still rejects harmful values, such as an attack stat moved the wrong way or a `baseModifier` below 1.

For now we in every upgrade, validate that it cant hurt you. But later we can have one upgrade that will for examples Increase prepare time but increase the power very much Decrease generator power but make it a lot cheaper

etc…

so I am thinking on allowing it but writing in the editor or changing the color ti indicate that this effect is harmfull

## attack stat effect the additive issue

[Trello card](https://trello.com/c/BQO0ji0b)

**Status (2026-12-19):** Unchanged. `attackStat` still has the `add`, `mult` and `offset` ops from #137.

Now there is offset for some stats which works as additive And the the + factor, is multiplicative of the base factor which is strange to me

## Error Handling

[Trello card](https://trello.com/c/KuWUThei)

**Status (2026-12-19):** Partly done. (1) #162 shows effect-param errors under each field, and #169 marks bad slot costs; other fields and the header summary are not done. (2) Copy, Export and Import run the boot validator, but only when clicked. (3) Not done: no live validation, red tab or link to the field.

1. Do the error handling format of slots in attacks and pacts in other parts. In the slots if there is an eror it will write under the field itself and not in the header when you copy or export, lets do it for others fields as well. And in the header just will write that there is errors.
2. Editor doesn't run the boot validator, so a cross-entity rule like "can never be held" only surfaces at server start. Pre-existing design and out of this PR's scope, but the natural next step for the editor.
3. Currently, if there’s an error, the error is shown in the field that’s erroneous. This is great; the issues are that we don’t see the errors until we try to “copy json”, and in addition if we changed a field and then switched to another tab, we won’t see the erroneous field and it’s hard to trace it… perhaps we should paint the erroneous tab in red, and perhaps we should point directly (e.g. via hyperlink) to the erroneous field.

## Archived

### Unlocks

✅ Done · [Trello card](https://trello.com/c/duLOCVHh)

Add as effect to unlock panels/generators/systems, so we can configure it via editor.

For example look at g1-g2

### Modifiers as effect

✅ Done · [Trello card](https://trello.com/c/VjH9y1O2)

Move the modifiers as effect, to unify them and clean it up a bit.

Name it basic modifier.

### Relative Modifier

✅ Done · [Trello card](https://trello.com/c/mU4EHUp6)

An effect that can connect many data points together Like PeakCps affect ClickIncome as additive 1

There will be for now 4 input Source Target Modifier Factor

Name for it Relative Modifier

### Separators

✅ Done · [Trello card](https://trello.com/c/9lMNPpm9)

In the modifiers/effects and separators per category (generator, highlight, base) To organize the amount of effects.

### Add option to add generators, attack, resources

✅ Done · [Trello card](https://trello.com/c/jDahvMUT)

### Configure cost scaling

✅ Done · [Trello card](https://trello.com/c/LJC9yRGk)

Now in the editor I can configure the starting cost of the upgrade only.

But in the future I will want to configure the scaling to. For now if the is multi resources cost, the scaling will be one for both, cannot be different.

I will want the scaling input to show only when the upgrade is not single level.

And then an option how to scale the cost, +,*,^ or hardcoded.

Some of it was done, what remaining moving to phase 2
