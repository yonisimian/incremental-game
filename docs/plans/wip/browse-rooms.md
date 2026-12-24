# PLAN: Browse rooms

## Status: WIP · `feat/browse-rooms` · [#225](https://github.com/yonisimian/incremental-game/pull/225)

> **Date:** 2026-12-22 · grows from the board card "new browse rooms" (deleted in this PR) · builds on [the lobby rework](../done/02-lobby-rework.md)

## 1. Problem

A room can only be joined by its code, so a player with no friend to invite has only Quick Match (random mode and goal). A host who wants to play their own settings against a stranger has no way to be found.

## 2. Approach

- **Visibility is a room setting.** `RoomSettings` gains `visibility: 'private' | 'public'`. Every room starts `private`; the host flips it with the existing `ROOM_UPDATE` (`{ visibility }`), the server broadcasts it with the existing `ROOM_UPDATED`, and the room screen shows a Private / Public picker to the host (the guest, already in, isn't shown it). A private room keeps working by code and link exactly as today. A rematch reopens the room with the visibility it had.
- **Listing.** `listPublicRooms()` in `server/src/matchmaking.ts` returns every room that is public and has one player (oldest first, so the longest wait is filled first). A room in a match is already out of the `rooms` map (`startRoom` removes it), so it never shows; a full room and a private room are filtered out.
- **Wire.** Client → server `ROOM_BROWSE {}`; server → client `ROOM_LIST { rooms: PublicRoom[], activeRooms }` with `PublicRoom = { code, host, settings }` (host = display name, may be empty) and `activeRooms` the count of rooms not yet started, private or public.
- **Joining from the list** reuses `ROOM_JOIN` with a new `fromBrowse: true` flag: the server then refuses a room that went private since the list was sent (`not_found`), so a click on a row from a list a few seconds old doesn't land a stranger in a room its host just closed. It guards that race, not access: the list carried the code, and a code typed or linked joins a room whatever its visibility. A room that filled (`full`) or closed (`not_found`) answers with the existing `ROOM_ERROR`; the screen shows it and refreshes the list.
- **Freshness: polling, not push.** While the browse screen is open the client sends `ROOM_BROWSE` every 3 s. Push would need a subscriber set on the server and a broadcast hook in every room mutation (create, join, leave, settings, start, expire, rematch reopen), plus unsubscribe on every way of leaving the screen. Polling is one request/response pair and no server state; with at most `MAX_ROOMS` (20) rooms the reply is tiny, and 3 s is fresh enough for picking a room — a stale entry is caught by the join error above.
- **Client: one Rooms screen.** The lobby keeps Quick Match and a single **Rooms** button; the new screen `'browse'` (`client/src/ui/browse.ts`) holds every way into a room: Create Room, join by code, and the public list (one row per room: host, goal with its target/duration, perks, and a Join button; the mode joins them once there is more than one; the row's parts wrap between each other, never inside one). Five lobby entries were too many for a phone, and all but Quick Match lead to the same place. The list sits in its own fixed-height bordered panel, shown even when empty (shrinking only on a viewport too short for it), and scrolls on its own, so the actions never scroll away. Create Room and join by code stay outside the panel: it is headed "Room browser", and a created room starts private, a code mostly joins a private one. The panel's header shows `activeRooms/MAX_ROOMS` (e.g. "3/20"): every room not yet started, the number the cap counts, so at "20/20" Create Room is disabled and says the server is full (the server still refuses a create that races the poll). Join stays disabled until the code has six characters. A running match isn't counted: it has left the rooms map and isn't capped. No Refresh button: the poll already keeps the list fresh. Empty list → "No public rooms right now". Leaving a room, or its expiry, returns to the Rooms screen rather than the lobby, since that is where the player came from.

## 3. Files

- `shared/src/messages.ts` — `RoomVisibility`, `RoomSettings.visibility`, `RoomUpdateMessage.visibility`, `RoomJoinMessage.fromBrowse`, `RoomBrowseMessage`, `RoomListMessage`, `PublicRoom`.
- `server/src/matchmaking.ts` — `Room.visibility`, private at creation, `updateRoomSettings` accepts it, `joinRoom(…, { fromBrowse })`, `listPublicRooms()`, `RoomSnapshot.visibility`.
- `server/src/main.ts`, `server/src/rematch.ts` — route `ROOM_BROWSE`, pass `fromBrowse`, carry visibility through the rematch record.
- `client/src/network.ts`, `client/src/game.ts` — send helpers, `'browse'` screen, `publicRooms` state, poll timer, create/join from the Rooms screen, leaving a room returns there, browse-aware `ROOM_ERROR`.
- `client/src/ui/browse.ts` (new), `lobby.ts`, `screens.ts`, `index.ts`, CSS.
- `docs/DESIGN.md` — messages and game flow.

## 4. Tests

- Server unit (`server/tests/matchmaking.test.ts`): rooms start private; host (only) changes visibility; the listing holds only public rooms with one player, drops full and started rooms; browse join refuses a private room; rematch keeps visibility; a create past `MAX_ROOMS` is refused.
- Client logic (`client/tests/game.test.ts`): polling starts and stops; create and join by code only from the Rooms screen; leaving or losing a room returns there and polls again; a failed list join stays and refreshes.
- Client DOM (`client/tests/browse-rooms.dom.test.ts`): lobby Rooms button opens the screen; Create Room and join by code; rows render host/mode/goal; Join sends the code; empty list; large targets formatted; error message; visibility picker on the room screen calls `updateRoomSettings`, and the guest sees none.
- e2e (`ROOM-01`, `ROOM-02`, `ROOM-06`, `A11Y-01`): leaving a room lands on Rooms; join by code errors show there; host makes a room public, a second player sees it in the list and joins; the Rooms screen passes axe.
