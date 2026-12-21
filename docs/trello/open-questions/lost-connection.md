---
trello: https://trello.com/c/oVi9YKzo
---

# Lost connection

**Status (2026-12-19):** Still the case. A disconnect forfeits at once; the grace period is a TODO in `server/src/match.ts`, and a new socket gets a new identity.

Now if we refresh the page in the middle of the game, we need to start a new game. This was also reported as a bug when refreshing on a phone.

Need to change it, to give the player the opportunity to reconnect
