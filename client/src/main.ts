import './style.css'
import {
  setMessageHandler,
  setConnectionStateHandler,
  setSeatReplacedHandler,
  connect,
  sendRoomJoin,
} from './network.js'
import {
  handleServerMessage,
  setStateChangeHandler,
  setServerStatusHandler,
  getState,
  setRoomJoinResolvedCallback,
  resumeMatch,
  resumeLobby,
  seatReplaced,
} from './game.js'
import { render, handleConnectionChange } from './ui/index.js'
import { updateOnlineCount } from './ui/online-count.js'
import { syncAnyGoalOffer } from './ui/screens.js'
import { initDevRecorder } from './dev-recorder.js'

// ─── URL room-code handling ──────────────────────────────────────────

let pendingRoomCode = new URLSearchParams(location.search).get('room')

/** Strip the ?room= param from the URL bar (once join succeeds or fails). */
function clearRoomParam(): void {
  if (!pendingRoomCode) return
  pendingRoomCode = null
  const url = new URL(location.href)
  url.searchParams.delete('room')
  history.replaceState(null, '', url.pathname + url.search)
}

// Wire modules together
setMessageHandler(handleServerMessage)
setStateChangeHandler(render)
setServerStatusHandler((state) => {
  updateOnlineCount()
  syncAnyGoalOffer(state)
})
setRoomJoinResolvedCallback(clearRoomParam)
setSeatReplacedHandler(seatReplaced)
setConnectionStateHandler((connState) => {
  // A tab that was in a match (reloaded, or its connection dropped) asks for
  // its seat back first, so the menu never flashes up in between. One that was
  // in a room or the queue goes back to it.
  const resuming = connState === 'connected' && (resumeMatch() || resumeLobby())
  handleConnectionChange(connState)

  // Auto-join room when connected, if a ?room= param was present
  if (connState === 'connected' && pendingRoomCode && !resuming) {
    // Defer to next microtask so the first render completes before the
    // server can respond with ROOM_JOINED / ROOM_ERROR.
    queueMicrotask(() => {
      if (!pendingRoomCode) return
      const name = getState().playerName
      sendRoomJoin(pendingRoomCode, name)
    })
  }
})

// Activate dev recorder if ?dev or localStorage flag is set
initDevRecorder()

// Go!
void connect()
