# PLAN: Browse rooms

## Status: WIP · `feat/browse-rooms` · [#225](https://github.com/yonisimian/incremental-game/pull/225)

> **Date:** 2026-12-22 · grows from the board card "new browse rooms" (deleted in this PR) · builds on [the lobby rework](../done/02-lobby-rework.md)

## 1. Problem

A room can only be joined by its code, so a player with no friend to invite has only Quick Match (random mode and goal). A host who wants to play their own settings against a stranger has no way to be found.

## 2. Approach

- **Visibility is a room setting.** `RoomSettings` gains `visibility: 'private' | 'public'`. Every room starts `private`; the host flips it with the existing `ROOM_UPDATE` (`{ visibility }`), the server broadcasts it with the existing `ROOM_UPDATED`, and the room screen shows a Private / Public picker to the host (the guest, already in, isn't shown it). A private room keeps working by code and link exactly as today. A rematch reopens the room with the visibility it had.
- **Listing.** `listPublicRooms()` in `server/src/matchmaking.ts` returns every room that is public and has one player (oldest first, so the longest wait is filled first). A room in a match is already out of the `rooms` map (`startRoom` removes it), so it never shows; a full room and a private room are filtered out.
- **Wire.** Client → server `ROOM_BROWSE {}`; server → client `ROOM_LIST { rooms: PublicRoom[] }` with `PublicRoom = { code, host, settings }` (host = display name, may be empty).
- **Joining from the list** reuses `ROOM_JOIN` with a new `fromBrowse: true` flag: the server then refuses a room that went private since the list was sent (`not_found`), so a click on a row from a list a few seconds old doesn't land a stranger in a room its host just closed. It guards that race, not access: the list carried the code, and a code typed or linked joins a room whatever its visibility. A room that filled (`full`) or closed (`not_found`) answers with the existing `ROOM_ERROR`; the browse screen shows it in its own words ("That room just filled up", "That room is no longer open") and refreshes the list.
- **Freshness: polling, not push.** While the browse screen is open the client sends `ROOM_BROWSE` every 3 s. Push would need a subscriber set on the server and a broadcast hook in every room mutation (create, join, leave, settings, start, expire, rematch reopen), plus unsubscribe on every way of leaving the screen. Polling is one request/response pair and no server state; with at most `MAX_ROOMS` (20) rooms the reply is tiny, and 3 s is fresh enough for picking a room — a stale entry is caught by the join error above.
- **Client.** New screen `'browse'` (`client/src/ui/browse.ts`) reached from a "Browse Rooms" button in the lobby: a back button and one row per room (host, mode, goal with its target/duration, perks) with a Join button; the row's parts wrap between each other, never inside one. No Refresh button: the poll already keeps the list fresh. Empty list → "No public rooms right now" and a **Create a public room** button: `ROOM_CREATE` takes an optional `visibility: 'public'`, so the room opens listed in one step. With few players online the list is mostly empty, and that button is what fills it.

## 3. Files

- `shared/src/messages.ts` — `RoomVisibility`, `RoomSettings.visibility`, `RoomCreateMessage.visibility`, `RoomUpdateMessage.visibility`, `RoomJoinMessage.fromBrowse`, `RoomBrowseMessage`, `RoomListMessage`, `PublicRoom`.
- `server/src/matchmaking.ts` — `Room.visibility`, default private (`createRoom` takes it), `updateRoomSettings` accepts it, `joinRoom(…, { fromBrowse })`, `listPublicRooms()`, `RoomSnapshot.visibility`.
- `server/src/main.ts`, `server/src/rematch.ts` — route `ROOM_BROWSE`, pass `fromBrowse`, carry visibility through the rematch record.
- `client/src/network.ts`, `client/src/game.ts` — send helpers, `'browse'` screen, `publicRooms` state, poll timer, browse join, browse-aware `ROOM_ERROR`.
- `client/src/ui/browse.ts` (new), `lobby.ts`, `screens.ts`, `index.ts`, CSS.
- `docs/DESIGN.md` — messages and game flow.

## 4. Tests

- Server unit (`server/tests/matchmaking.test.ts`): rooms start private unless created public; host (only) changes visibility; the listing holds only public rooms with one player, drops full and started rooms; browse join refuses a private room; rematch keeps visibility.
- Client DOM (`client/tests/browse-rooms.dom.test.ts`): lobby button opens browse; rows render host/mode/goal; Join sends the code; empty list offers Create a public room; large targets formatted; error message; visibility picker on the room screen calls `updateRoomSettings`, and the guest sees none.
- e2e (`ROOM-06`): host makes a room public, a second player sees it under Browse and joins.
