---
trello: https://trello.com/c/VgKQ5BI8
---

# Tal game slow

In local dev (Firefox on Windows, server in WSL), the game sometimes takes long to connect: the health probe to port 10000 aborts and the reconnects back off. It's intermittent. #216 fixed one cause of aborted probes (an unread body, on reload), so first check whether it still happens.

Suspects, with the quickest check for each:

1. **The dev server was restarting.** More than one `incremenTal server listening` line in the `pnpm dev` terminal around the page load. Saving a file in `shared/src` and reloading reproduces it.
2. **The client's 2 s timeout is too tight.** In the Network tab, the aborted request sits in "Waiting" for about 2000 ms. Raising `HEALTH_COLD_START_MS` to 10000 makes it go away.
3. **The Windows → WSL hop.** `curl` to `localhost:10000` is fast from WSL but slow from Windows.
4. **IPv6 localhost.** Firefox tries `::1` first, and WSL2 forwards it poorly. Pointing `client/.env.development` at `ws://127.0.0.1:10000/ws` makes it go away.
5. **The reconnect backoff.** Gaps of 1 s, 2 s, 4 s, 8 s between retries mean the doubling in `scheduleReconnect` turns a short hiccup into a long wait.
