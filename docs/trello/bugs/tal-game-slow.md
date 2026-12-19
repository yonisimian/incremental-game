---
trello: https://trello.com/c/VgKQ5BI8
status: open
---

# Tal game slow

The problem is intermittent, so the checks below are for the moment it happens again.

1. **Was the server restarting at that moment?**

Look at the terminal running `pnpm dev`. Each boot prints an `incremenTal server listening` line. If you see it more than once shortly after start, or right around the time you loaded the page, the restart theory is confirmed. You can also save any file in `shared/src` and reload the page a second later to reproduce it on purpose.

1. **Is it the 2 second client timeout or a real failure?**

In the Firefox Network tab, open the aborted request and look at the Timings panel. If it sits in "Waiting" or "Blocked" for about 2000 ms and then aborts, it is the client's own AbortController firing at network.ts:81. A quick experiment is to temporarily change HEALTH\_COLD\_START_MS to 10000. If the slow loads disappear, the server does eventually answer and the timeout is just too tight.

1. **Is the Windows to WSL hop the slow part?**

When it is misbehaving, run this from a Windows PowerShell and from a WSL terminal at the same time:

```powershell
curl.exe -s -o NUL -w "%{http_code} %{time_total}s`n" http://localhost:10000/
```

```bash
curl -s -o /dev/null -w "%{http_code} %{time_total}s\n" http://localhost:10000/
```

Fast from WSL but slow or failing from Windows means WSL's localhost port forwarding is the bottleneck.

1. **Rule out IPv6 localhost.**

Firefox tries `::1` before `127.0.0.1` for localhost, and WSL2 forwarding of IPv6 localhost is known to be flaky. Vite is bound to IPv4 only, the game server to all interfaces, so they can behave differently. To test, change `client/.env.development` to `ws://127.0.0.1:10000/ws`, restart the client, and see if the issue goes away. Also check `%UserProfile%\.wslconfig` for `localhostForwarding` or `networkingMode=mirrored`, which change this behavior.

1. **Confirm the backoff is what makes it long.**

After an abort, note how long until the next GET to port 10000 appears in the Network tab. If the gaps go 1s, 2s, 4s, 8s, the doubling in `scheduleReconnect` is why a short hiccup turns into a long wait.

Checks 1 and 2 are the fastest and will most likely settle it. Send me what you see and I can propose the fix that matches.
