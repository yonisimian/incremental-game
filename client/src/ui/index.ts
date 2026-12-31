import type { ConnectionState } from '../network.js'
import type { GameState, Screen } from '../game.js'
import { getState } from '../game.js'
import { app } from './helpers.js'
import { renderLobbyScreen } from './lobby.js'
import { renderBrowseScreen, updateBrowseScreen } from './browse.js'
import {
  renderWakingScreen,
  renderLoadingScreen,
  renderLoadErrorScreen,
  renderWaitingScreen,
  updateWaitingScreen,
  renderResumingScreen,
  renderCountdownScreen,
  updateCountdown,
  renderRoomScreen,
  updateRoomScreen,
} from './screens.js'
import { renderPerksScreen, updatePerksScreen } from './perks.js'
import { renderPlayingScreen, updatePlaying } from './playing.js'
import { renderEndScreen } from './end.js'
import { initHotkeys } from './hotkeys.js'
import { loadKeyboardLayout } from './key-map.js'
import { markRender, initPerfOverlay } from './perf-overlay.js'

// ─── State ───────────────────────────────────────────────────────────

let currentScreen: Screen | 'waking' | 'loading' | 'load-error' | null = null
let connectionState: ConnectionState = 'disconnected'

// ─── Public API ──────────────────────────────────────────────────────

/** Called whenever the game state changes. */
export function render(state: Readonly<GameState>): void {
  const endMark = markRender()
  // The connection overlay takes priority during boot (waking / tree load).
  if (connectionState === 'waking' || connectionState === 'connecting') {
    if (currentScreen !== 'waking') {
      currentScreen = 'waking'
      renderWakingScreen()
    }
    endMark()
    return
  }
  if (connectionState === 'loading') {
    if (currentScreen !== 'loading') {
      currentScreen = 'loading'
      renderLoadingScreen()
    }
    endMark()
    return
  }
  if (connectionState === 'load-error') {
    if (currentScreen !== 'load-error') {
      currentScreen = 'load-error'
      renderLoadErrorScreen()
    }
    endMark()
    return
  }

  if (state.screen !== currentScreen) {
    currentScreen = state.screen
    switch (state.screen) {
      case 'lobby':
        renderLobbyScreen()
        break
      case 'browse':
        renderBrowseScreen(state)
        break
      case 'room':
        renderRoomScreen(state)
        break
      case 'waiting':
        renderWaitingScreen(state)
        break
      case 'resuming':
        renderResumingScreen()
        break
      case 'perks':
        renderPerksScreen(state)
        break
      case 'countdown':
        renderCountdownScreen(state)
        break
      case 'playing':
        renderPlayingScreen(state)
        break
      case 'ended':
        renderEndScreen(state)
        break
    }
  } else {
    // Update existing screen in-place
    switch (state.screen) {
      case 'lobby':
        // Lobby errors arrive without a screen transition, so refresh the
        // screen to surface the new message and restore its event listeners.
        renderLobbyScreen()
        break
      case 'browse':
        updateBrowseScreen(state)
        break
      case 'waiting':
        // Switching to a random goal drops the goal line and its offer.
        updateWaitingScreen(state)
        break
      case 'room':
        updateRoomScreen(state)
        break
      case 'perks':
        updatePerksScreen(state)
        break
      case 'countdown':
        updateCountdown(state)
        break
      case 'playing':
        updatePlaying(state)
        break
    }
  }
  endMark()
}

/** Called when the connection state changes. */
export function handleConnectionChange(state: ConnectionState): void {
  connectionState = state

  if (state === 'waking' || state === 'connecting') {
    if (currentScreen !== 'waking') {
      currentScreen = 'waking'
      renderWakingScreen()
    }
  } else if (state === 'loading') {
    if (currentScreen !== 'loading') {
      currentScreen = 'loading'
      renderLoadingScreen()
    }
  } else if (state === 'load-error') {
    if (currentScreen !== 'load-error') {
      currentScreen = 'load-error'
      renderLoadErrorScreen()
    }
  } else if (state === 'connected') {
    // Re-render current game state
    currentScreen = null // force re-render
    render(getState())
  } else {
    // disconnected — show overlay when in an active session
    const gs = getState()
    if (
      gs.screen === 'playing' ||
      gs.screen === 'resuming' ||
      gs.screen === 'perks' ||
      gs.screen === 'countdown' ||
      gs.screen === 'waiting' ||
      gs.screen === 'room'
    ) {
      app.innerHTML = `
        <div class="screen disconnected-screen">
          <h1>Disconnected</h1>
          <p>Reconnecting…</p>
        </div>
      `
      currentScreen = null
    }
  }
}

// ─── Init ────────────────────────────────────────────────────────────

initHotkeys()
loadKeyboardLayout()
initPerfOverlay()
