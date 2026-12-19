# Click System

Exported from the Trello board. [Back to the index](README.md).

## New data params

[Trello card](https://trello.com/c/kGfk4Per)

**Status (2026-12-19):** Average CPS is in the Data panel. Clicks per resource (only click income per resource is tracked) and a last-minute average are not done.

Save for each player data about his clicks:

### Data

- [x] PeakCps
- [x] Total Clicks
- [ ] Total clicks per resource
- [x] Average Cps through the match
- [ ] Average Cos through last minute or some other time?

## Clicker: CPS Encourager Mechanism

[Trello card](https://trello.com/c/rDI4pwBn)

**Status (2026-12-19):** Not done. The only CPS reward is the peak-CPS click bonus (#68).

Let’s encourage players to click fast by rewarding players with high cps. Here’s Copilot’s take on this idea:

**A. Frenzy mode** — sustain ≥8 CPS for 2 seconds → enter "Frenzy" for 5 seconds (2× income, golden glow on button, screen tint). Drops off if you slow down. Creates tension: "can I keep this up?" Risk/reward because fast tapping is tiring.

**B. Combo multiplier** — tie the existing combo counter to actual income: combo 5+ = 1.25×, combo 10+ = 1.5×, combo 20+ = 2×. Simplest to implement (the combo tracker already exists), but it's discrete steps again and rewards any clicking, not specifically _fast_ clicking.

**C. CPS heat bar** — a visible bar that fills based on rolling CPS. Higher fill = higher income multiplier (continuous, like the combo color). Decays smoothly when you slow down. More visual and intuitive than frenzy, but adds permanent UI.

**D. Click burst** — hold a "charge" that builds with sustained fast clicking, then release for a one-time big score dump. Interesting but changes the core mechanic away from simple tapping.

Copilot recommendation: **A (Frenzy)**. It's the most exciting game-feel moment ("I'm on fire!"), creates natural peaks in a round, and the server already tracks CPS for anti-cheat so validation is easy. It's also a natural purchasable upgrade slot later ("unlock Frenzy at 200 currency").

## Archived

### MAX CPS encourage upgrade

✅ Done · [Trello card](https://trello.com/c/4iACpEZa)

For now one upgrade with the new clicks data

Max CPS give additional click value (1 for 1)

Later can be more like template/condition for such upgrades

### Click System

[Trello card](https://trello.com/c/YAtxA1Pr)

Add data param for clicks per second (cps) max cps/ average cps/ total clicks, max cpm/ average cpm.

Upgrades the affected by clicks data.

Read Clicker: CPS Encourager Mechanism in Systems

Maybe auto-clicker branch.

Tal thinks good practice to do a template upgrade Choose field (MAX CPS, …) affects filed (click power) by factor (1)= Max cps adds to the clicking power 1 for 1 (16 Max cps equals plus 16 click power)

Later can upgrade the template to be with different formulas (linear, exponential, etc…)

and different templates If filed operator value than filed factor = if average cps bigger than 13, double production

then these templates can work not only for click upgrades
