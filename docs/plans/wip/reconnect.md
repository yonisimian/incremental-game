# Reconnect to a running match

## Status: WIP · `feat/reconnect` · [#229](https://github.com/yonisimian/incremental-game/pull/229)

Grown from the board card "Lost connection" in Open Questions ([Trello](https://trello.com/c/oVi9YKzo)): reloading the page mid-match, or a phone suspending the tab, ended the match. The card is deleted with this change.

## Problem

A closed socket forfeited at once (`Match.handleDisconnect`, with a TODO for a grace period), and a new socket got a new player id, so nothing could take the seat back. A reload lost the match, and a phone that dropped its connection for a moment lost it too.

## Approach

- **Hold the seat.** When a player's socket closes mid-match, the server keeps their seat for `RECONNECT_GRACE_SEC` (30 s, in `shared/src/game-config.ts`). The round clock keeps running and their state keeps producing, as for a player who simply stopped clicking. They forfeit only when the grace runs out. Each seat has its own grace timer, so both players can be away at once. No `STATE_UPDATE` is built for an away player, so the attack events and espionage-feed purchases it would drain wait for the snapshot their resume sends.
- **The seat token is the reconnect token.** Every match already gives each seat a secret token (`PERK_OFFER` / `ROUND_START`), which rematch pairs by. The client keeps `{ matchId, seatToken }` in `sessionStorage` (per tab, survives a reload, gone with the tab) while a match is on, and clears it when the match ends or is left.
- **Resume.** On every new connection with a token, the client sends `RESUME { matchId, seatToken }` and waits on a "Rejoining your match…" screen. The server finds the match by id (`matchesById` in `main.ts`), and the match puts the socket back in the seat. The connection then takes over the seat's player id, so its messages and its close reach the match as before. The player gets what their screen needs:
  - during the perk pick: `PERK_OFFER` again, with their selection (or confirmed pick) and the time left, then `PERK_READY` if the opponent already picked;
  - during the countdown or the round: `MATCH_RESUMED` (what `ROUND_START` carries, plus `ackSeq` and the countdown left) and a `STATE_UPDATE` at once;
  - after the round (it ended while they were away): `MATCH_RESUMED` and their `ROUND_END`, so even a reloaded page can draw the end screen. Ended matches stay findable for one grace after they end.
  - An unknown token, the bot's seat, or a seat that already forfeited gets `RESUME_FAILED`, and the client goes back to the menu.
  - No answer within `RESUME_TIMEOUT_MS` (5 s; a server that predates `RESUME` ignores it): the client sends `QUIT`, in case a late answer gave it the seat, and goes back to the menu, so the rejoining screen can't trap the tab.
- **Sequence numbers.** The client drops whatever it predicted but never got acknowledged and numbers its next batches from the server's `ackSeq`, so the first snapshot after a resume can't prune new predictions.
- **The opponent is told.** `OPPONENT_CONNECTION { connected: false, graceSec }` when the other player drops, `{ connected: true }` when they come back. The client shows a sticky warning toast ("Rival disconnected — forfeits in 23.4s", counted down on the round clock) and a short "reconnected" toast; the perk screen's status line says the opponent disconnected. A resuming player is told if their opponent is still away. A bot needs nothing.
- **A second tab.** A duplicated tab copies `sessionStorage`, so it can resume the same seat. The newest connection wins: the server closes the old socket with `SEAT_REPLACED_CLOSE_CODE` (4000), and that tab gives the match up instead of taking the seat back.

## Files

- `shared/src/game-config.ts`: `RECONNECT_GRACE_SEC`.
- `shared/src/messages.ts`: `RESUME`, `MATCH_RESUMED`, `RESUME_FAILED`, `OPPONENT_CONNECTION`, `PERK_OFFER.confirmed`, `SEAT_REPLACED_CLOSE_CODE`.
- `server/src/match.ts`: grace timers in `handleDisconnect`, `resume()`, the kept `ROUND_END`s, `stateUpdateFor` (the per-player half of the broadcast, also used by a resume).
- `server/src/main.ts`: `matchesById`, the `RESUME` route, re-identifying the connection.
- `client/src/resume-token.ts` (new), `client/src/network.ts` (`sendResume`, `resetSeq(to)`, the seat-replaced close), `client/src/game.ts` (`resumeMatch`, the resumed round, the opponent notice), `client/src/main.ts`, `client/src/ui/` (the resuming screen, the perk status line).
- `client/src/ui/privacy-modal.ts`: the tab keeps a random key for its match.

## Tests

- Server unit (`match.test.ts`, `perks.test.ts`, `bot.test.ts`): the seat is held and the opponent told; the away player keeps producing; forfeit exactly when the grace runs out; resume within the grace (snapshot, ack, the opponent told, no forfeit after); a replaced live socket's close is ignored; a resuming player hears the opponent is still away; unknown token, forfeited seat and bot seat refused; the round's result handed back after it ended; resume during the perk pick.
- Client unit (`resume.test.ts`): the token's storage and lifecycle; the resume path for a reloaded page and for a page that stayed open; resume into the countdown; the result of a round that ended while away; `RESUME_FAILED`; a replaced seat; the opponent notice.
- e2e (`reconnect.spec.ts`): a reload mid-match comes back to the same match with its score and clock while the survivor plays on and sees the drop and the return; a closed page holds its seat and the survivor sees the countdown notice; `@extended`: a seat not taken back within the grace forfeits (replaces the old immediate-forfeit test).

## Left for later

- **A reload on the end screen** returns to the menu: the token is cleared when the round ends, so the end screen and its rematch button are not restored then. (A player who was away when the round ended does get their result.)
- **A silently dead socket** (a phone that suspends without closing the TCP connection) is only noticed by the heartbeat, which takes up to two intervals (60 s) before the grace even starts. A shorter heartbeat during a match would tighten this.
- **What a reloaded page loses**: the espionage purchase feed and the round-stats history before the reload (the server sends each feed event once), and the attack toasts already shown. The state itself is whole.
- **Pause on disconnect** in a bot match: the round runs on while the human is away, as against a human.
