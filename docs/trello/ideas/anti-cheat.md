---
status: open
---

# Anti-cheat

**Status (2026-12-20):** The server drops clicks above `MAX_CPS` (`server/src/validation.ts`) but doesn't punish the player, and nothing looks at click timing.

- [ ] Punish players with too-high CPS
- [ ] Detect auto-clickers by evenly spaced clicks
