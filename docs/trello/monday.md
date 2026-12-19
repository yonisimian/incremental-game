# Monday

Exported from the Trello board. [Back to the index](README.md).

## missing upgrades

[Trello card](https://trello.com/c/3RgpWd7z)

**Status (2026-12-19):** Not done. The Bank node (`sb-unlock`) and the clicking nodes `sc-clicking` and `sc-production` are still coming-soon nodes with no effects.

Fill effects for the upgrades with no effect like bank, timed, clicking behaviour

### Checklist

- [ ] Bank - empty upgrade
- [ ] Clicking - affects global production and vice versa

## Descriptions

[Trello card](https://trello.com/c/YxOsZqzS)

**Status (2026-12-19):** Partly done. #163 rewrote the upgrade names and descriptions for alpha. Nothing checks that a description still matches its effects.

Update the upgrade descriptions

## simulator vs support

[Trello card](https://trello.com/c/bzomcKe3)

**Status (2026-12-19):** Partly done. The simulator can activate attacks and pacts, and since #198 it replays the strikes received in a recorded match. Two strategies playing against each other is not supported.

Need to add support in the simulation for: being attacked attack and play to strategies against each other

## Report of games that happen

[Trello card](https://trello.com/c/r22NZ6TH)

**Status (2026-12-19):** Partly done. The server records every match (#198), and the end screen's "Found a bug?" modal lets the player save it to a file. Nothing reaches us automatically, and the Discord link there is still a placeholder.

I want a report systems so when our friends will paly the game when they finish we will get the report or something

## Pipeline v2 add categories

[Trello card](https://trello.com/c/krBK2tfP)

**Status (2026-12-19):** Unclear what was meant. Upgrade categories exist (#178), but the modifier pipeline still has only its additive and multiplicative stages.

## Accessability

[Trello card](https://trello.com/c/lseyiXvv)

**Status (2026-12-19):** Partly done, with no dedicated pass. There are ARIA labels and roles, a live region for toasts, reduced-motion support (#154) and an axe e2e test. There are no colour-blind or font-size options, and Tab focus is blocked in a match.

## meta upgrade

[Trello card](https://trello.com/c/CbnSf2c6)

**Status (2026-12-19):** Not done. `purchaseLimit` is fixed per upgrade.

upgrade to increase the limit of one or some other upgrades level. so I can by more of these upgrdes

## Fixed place for highlight and clicks

[Trello card](https://trello.com/c/IwFiWpWF)

**Status (2026-12-19):** Not done. The highlight cards are still inserted above the click cards when highlighting unlocks.

Now clicks on top and when I buy highLight he is on top, want to make the fixed position

## Archived

### Make Highlight an upgrade by itself

[Trello card](https://trello.com/c/QOSnnksE)

### Start with zero production but starting funds

✅ Done · [Trello card](https://trello.com/c/m19jhQej)

### Fix starting funds and fix why in the first moment it is still zero

✅ Done · [Trello card](https://trello.com/c/hLZp2SdS)

### In the editor add support in the prerequisites to add minLevel of the upgrade

✅ Done · [Trello card](https://trello.com/c/BAeGDzSK)

Plus check that it checks that the prerequisite can get to the required level

### In the lobby to change the points needed and the time for the game modes

✅ Done · [Trello card](https://trello.com/c/FpdDXnkd)

### Click fix to now show so many digits after decimals

✅ Done · [Trello card](https://trello.com/c/vtPV2aQH)

### Fix the infinity upgrades

✅ Done · [Trello card](https://trello.com/c/KX4VdlH2)

### Rematch with bot fix

✅ Done · [Trello card](https://trello.com/c/N3t1mBhq)

### Generator issues

[Trello card](https://trello.com/c/kua4E6LR)

In the generatorCost effect maybe the cost scaling reducing the cost too? I had a g1 with 20 cost and when purchased the cost scaling it decreased to 19 why?

generatorCost clamp the factors in the editor

### ---

[Trello card](https://trello.com/c/bRwbmIls)

### Systems Upgrades

[Trello card](https://trello.com/c/eq5aCkbm)

### Configurable number viewing mode (at least: name `123k`, scientific `1.23e5`, engineering `123e3`)

[Trello card](https://trello.com/c/VRzVYRJq)

### Double click to add new node in the editor

✅ Done · [Trello card](https://trello.com/c/Ad9VEoq6)

### Configurable digit grouping (e.g. `123,456` / `123.456` / none)

[Trello card](https://trello.com/c/wARbVJtL)

### Delete key to remove node in the editor

✅ Done · [Trello card](https://trello.com/c/iDT5h5Xk)

### Click on the grid to deselect node

✅ Done · [Trello card](https://trello.com/c/F83D5Xw2)

### Hotkeys

[Trello card](https://trello.com/c/iscTvOwd)

Think about 2 ways to implement hotkeys, All hotkeys unique and we can use them not matter in what panel we are. (click or change highlight from the attack panel) Hotkeys are per panel that way we can use the same hotkeys.

May be hybrid some hotkeys per panel and some global like click

### Select multiply nodes ?

[Trello card](https://trello.com/c/U4usbOZh)

Ctrl + click to select one more node, you cannot update them but can move them all togheter

### Interpolation of the resources

[Trello card](https://trello.com/c/TRE9owh2)

### UI to add data per sec

✅ Done · [Trello card](https://trello.com/c/fofknMeE)

### Data Panel

[Trello card](https://trello.com/c/IxcBPCww)

With how the game is scaling there is many different source of production/modifiers

Generators Base production Multiplier like time, global, base, for each generator

We now can see how many the overall production is and each multiplier in the upgrades but it is messy

Suggested solution: add a panel that will show you all your production in one place with modifiers.

### Editor in modifier drop down for resources

✅ Done · [Trello card](https://trello.com/c/fMcbHTkQ)
