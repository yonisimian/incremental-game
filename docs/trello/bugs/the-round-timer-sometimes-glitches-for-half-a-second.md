---
trello: https://trello.com/c/tcPLTUFr
status: open
---

# the round timer sometimes glitches for half a second

**Status (2026-12-19):** Not fixed. Likely cause: the round timer re-anchors on every snapshot with no forward-only clamp (the game clock has one), so a late snapshot stalls it and the next one makes it jump.
