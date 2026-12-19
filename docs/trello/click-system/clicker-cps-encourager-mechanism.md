---
trello: https://trello.com/c/rDI4pwBn
status: open
---

# Clicker: CPS Encourager Mechanism

**Status (2026-12-19):** Not done. The only CPS reward is the peak-CPS click bonus (#68).

Let’s encourage players to click fast by rewarding players with high cps. Here’s Copilot’s take on this idea:

**A. Frenzy mode** — sustain ≥8 CPS for 2 seconds → enter "Frenzy" for 5 seconds (2× income, golden glow on button, screen tint). Drops off if you slow down. Creates tension: "can I keep this up?" Risk/reward because fast tapping is tiring.

**B. Combo multiplier** — tie the existing combo counter to actual income: combo 5+ = 1.25×, combo 10+ = 1.5×, combo 20+ = 2×. Simplest to implement (the combo tracker already exists), but it's discrete steps again and rewards any clicking, not specifically _fast_ clicking.

**C. CPS heat bar** — a visible bar that fills based on rolling CPS. Higher fill = higher income multiplier (continuous, like the combo color). Decays smoothly when you slow down. More visual and intuitive than frenzy, but adds permanent UI.

**D. Click burst** — hold a "charge" that builds with sustained fast clicking, then release for a one-time big score dump. Interesting but changes the core mechanic away from simple tapping.

Copilot recommendation: **A (Frenzy)**. It's the most exciting game-feel moment ("I'm on fire!"), creates natural peaks in a round, and the server already tracks CPS for anti-cheat so validation is easy. It's also a natural purchasable upgrade slot later ("unlock Frenzy at 200 currency").
