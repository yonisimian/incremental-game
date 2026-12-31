import type {
  GameMode,
  Goal,
  GoalChoice,
  PerkPickSettings,
  RoomSettings,
  RoomVisibility,
} from '@game/shared'
import {
  getModeDefinition,
  getModeFlavor,
  getAvailableModes,
  isAvailableMode,
  customizeGoal,
  findGoalChoice,
  getQuickGoals,
  RANDOM_GOAL,
  MIN_TARGET_SCORE,
  MAX_TARGET_SCORE,
  MIN_ROUND_DURATION_SEC,
  MAX_ROUND_DURATION_SEC,
} from '@game/shared'
import type { GameState } from '../game.js'
import {
  cancelQueue,
  getState,
  queueForAnyGoal,
  resignMatch,
  requestBot,
  startRoomMatch,
  updateRoomSettings,
} from '../game.js'
import { connect } from '../network.js'
import { app, escapeAttr } from './helpers.js'
import { formatNumber } from './format-number.js'
import { renderResignButton, syncResignButton } from './components.js'
import { onlineCountHtml } from './online-count.js'

// ─── Shared Fragments ────────────────────────────────────────────────

function botButtonHtml(id: string): string {
  return `<button class="bot-btn" id="${id}">🤖 Play against a bot</button>`
}

export function renderWakingScreen(): void {
  app.innerHTML = `
    <div class="screen waking-screen">
      <h1>incremen<span class="brand-t">T</span>al</h1>
      <p class="status-text">Waking up server…</p>
      <div class="spinner"></div>
    </div>
  `
}

export function renderLoadingScreen(): void {
  app.innerHTML = `
    <div class="screen waking-screen">
      <h1>incremen<span class="brand-t">T</span>al</h1>
      <p class="status-text">Loading game…</p>
      <div class="spinner"></div>
    </div>
  `
}

export function renderLoadErrorScreen(): void {
  app.innerHTML = `
    <div class="screen waking-screen">
      <h1>incremen<span class="brand-t">T</span>al</h1>
      <p class="status-text">Couldn't load the game data.</p>
      <button class="bot-btn" id="retry-load-btn">Retry</button>
    </div>
  `

  document.getElementById('retry-load-btn')!.addEventListener('click', () => {
    void connect()
  })
}

/** How long a player waits on one goal before being offered any goal. */
export const ANY_GOAL_OFFER_DELAY_MS = 3_000

type WaitingState = Pick<GameState, 'queuedGoal' | 'queuedGoals'>

let anyGoalOfferAt = 0
let anyGoalOfferTimer: ReturnType<typeof setTimeout> | undefined

/**
 * Waiting for an opponent: in the quick-match queue (`queuedGoal` set) or for
 * a rematch. Queued on one goal, the player is offered any goal after a while.
 */
export function renderWaitingScreen(state: WaitingState): void {
  anyGoalOfferAt = Date.now() + ANY_GOAL_OFFER_DELAY_MS
  clearTimeout(anyGoalOfferTimer)
  anyGoalOfferTimer = setTimeout(() => {
    syncAnyGoalOffer(getState())
  }, ANY_GOAL_OFFER_DELAY_MS)
  drawWaitingScreen(state)
}

/** Redraw the waiting screen without restarting the any-goal offer's delay. */
export function updateWaitingScreen(state: WaitingState): void {
  drawWaitingScreen(state)
}

/** Once the delay is up, offer any goal only while someone waits on another goal. */
function anyGoalOffered({ queuedGoal, queuedGoals }: WaitingState): boolean {
  return Date.now() >= anyGoalOfferAt && queuedGoals.some((g) => g !== queuedGoal)
}

/** Show or hide the any-goal offer to match the latest queue status. */
export function syncAnyGoalOffer(state: WaitingState): void {
  document.getElementById('any-goal-offer')?.classList.toggle('revealed', anyGoalOffered(state))
}

function drawWaitingScreen(state: WaitingState): void {
  const { queuedGoal } = state
  const goal =
    queuedGoal && queuedGoal !== 'random'
      ? getQuickGoals().find((g) => g.type === queuedGoal)
      : undefined
  const goalHtml = goal
    ? `<p class="status-text waiting-goal" id="waiting-goal">Goal: ${escapeAttr(goal.label)}</p>`
    : ''
  const anyGoalHtml = goal
    ? `<div class="any-goal-offer${anyGoalOffered(state) ? ' revealed' : ''}" id="any-goal-offer" aria-live="polite">
        <p class="any-goal-hint">Someone is waiting on a different goal.</p>
        <button class="bot-btn" id="any-goal-btn">🎲 Switch to random goal</button>
      </div>`
    : ''
  app.innerHTML = `
    <div class="screen waiting-screen">
      <button class="quit-btn" id="cancel-queue-btn">← Cancel</button>
      <h1>incremen<span class="brand-t">T</span>al</h1>
      <p class="status-text">Looking for opponent…</p>
      ${goalHtml}
      <div class="spinner"></div>
      <div class="waiting-actions">
        ${anyGoalHtml}
        ${botButtonHtml('bot-btn')}
      </div>
      ${onlineCountHtml()}
    </div>
  `

  document.getElementById('cancel-queue-btn')!.addEventListener('click', cancelQueue)
  document.getElementById('bot-btn')!.addEventListener('click', requestBot)
  document.getElementById('any-goal-btn')?.addEventListener('click', queueForAnyGoal)
}

/** Reconnected mid-match: waiting for the server to hand the seat back. */
export function renderResumingScreen(): void {
  app.innerHTML = `
    <div class="screen waiting-screen">
      <h1>incremen<span class="brand-t">T</span>al</h1>
      <p class="status-text">Rejoining your match…</p>
      <div class="spinner"></div>
    </div>
  `
}

export function renderCountdownScreen(state: Readonly<GameState>): void {
  app.innerHTML = `
    <div class="screen countdown-screen">
      ${renderResignButton(state)}
      <div class="countdown-number" id="countdown">${state.countdown}</div>
    </div>
  `

  document.getElementById('resign-btn')!.addEventListener('click', resignMatch)
}

export function updateCountdown(state: Readonly<GameState>): void {
  const el = document.getElementById('countdown')
  if (el) {
    el.textContent = state.countdown <= 0 ? 'GO!' : String(state.countdown)
  }
  syncResignButton(state)
}

// ─── Room Screen ─────────────────────────────────────────────────────

// Signature of the last-rendered room-settings block. Lets updateRoomScreen
// skip re-rendering when nothing in the settings changed — important because
// the creator's goal-tuning input is focusable: an unrelated update (e.g. an
// opponent joining) must not blow away an in-progress edit and steal focus.
let lastSettingsSig: string | null = null

/** Identifies everything the settings block renders from (role + mode + goal + perks + visibility). */
function settingsSignature(isCreator: boolean, settings: RoomSettings): string {
  const { mode, goal, perkPick, visibility } = settings
  const tunable =
    goal.type === 'target-score' ? goal.target : goal.type === 'timed' ? goal.durationSec : ''
  const perks = `${perkPick.on}:${perkPick.pick}:${perkPick.offered}`
  return `${isCreator ? 'c' : 'j'}|${mode}|${goal.type}|${tunable}|${perks}|${visibility}`
}

function renderSettings(isCreator: boolean, settings: RoomSettings): string {
  return isCreator ? renderCreatorSettings(settings) : renderJoinerSettings(settings)
}

export function renderRoomScreen(state: Readonly<GameState>): void {
  const { roomCode, roomSettings, isRoomCreator } = state
  if (!roomCode || !roomSettings) return

  lastSettingsSig = settingsSignature(isRoomCreator, roomSettings)
  const shareUrl = `${location.origin}${location.pathname}?room=${roomCode}`
  const playerSlots = renderPlayerSlots(state)
  const settingsHtml = renderSettings(isRoomCreator, roomSettings)
  const actionsSig = roomActionsSignature(state)

  app.innerHTML = `
    <div class="screen room-screen">
      <button class="quit-btn" id="leave-room-btn">← Leave</button>
      <h1>incremen<span class="brand-t">T</span>al</h1>
      <div class="room-code-display">
        <span class="room-code-label">Room Code</span>
        <span class="room-code" id="room-code">${roomCode}</span>
        <button class="copy-btn" id="copy-link-btn" data-tooltip="Copy invite link">📋</button>
        ${hasShareApi() ? '<button class="share-btn" id="share-btn" data-tooltip="Share invite">📤</button>' : ''}
      </div>
      <div class="room-players" id="room-players">${playerSlots}</div>
      ${settingsHtml}
      <div class="room-actions" id="room-actions" data-sig="${actionsSig}">${renderRoomActions(state)}</div>
    </div>
  `

  // Event listeners
  document.getElementById('leave-room-btn')!.addEventListener('click', cancelQueue)

  document.getElementById('copy-link-btn')!.addEventListener('click', () => {
    void navigator.clipboard.writeText(shareUrl)
    const btn = document.getElementById('copy-link-btn')!
    btn.textContent = '✓'
    btn.style.color = '#4ade80'
    setTimeout(() => {
      btn.textContent = '📋'
      btn.style.color = ''
    }, 1500)
  })

  document.getElementById('share-btn')?.addEventListener('click', () => {
    void navigator.share({ title: 'Join my game!', url: shareUrl })
  })

  if (isRoomCreator) {
    wireCreatorSettings(roomSettings.mode)
  }

  wireRoomActions()
}

export function updateRoomScreen(state: Readonly<GameState>): void {
  // Re-render the player slots and settings in-place
  const playersEl = document.getElementById('room-players')
  if (playersEl) {
    playersEl.innerHTML = renderPlayerSlots(state)
  }

  // Settings section: re-render only when its inputs would actually differ.
  // Skipping no-op renders preserves an in-progress goal-tuning edit (and its
  // focus) when an unrelated update — like an opponent joining — arrives.
  const settingsEl = document.getElementById('room-settings')
  if (settingsEl && state.roomSettings) {
    const sig = settingsSignature(state.isRoomCreator, state.roomSettings)
    if (sig !== lastSettingsSig) {
      lastSettingsSig = sig
      settingsEl.outerHTML = renderSettings(state.isRoomCreator, state.roomSettings)
      if (state.isRoomCreator) {
        wireCreatorSettings(state.roomSettings.mode)
      }
    }
  }

  // Call to action: swap it only when the role or head count changed.
  const actionsEl = document.getElementById('room-actions')
  if (actionsEl) {
    const sig = roomActionsSignature(state)
    if (actionsEl.dataset.sig !== sig) {
      actionsEl.dataset.sig = sig
      actionsEl.innerHTML = renderRoomActions(state)
      wireRoomActions()
    }
  }
}

type RoomView = Pick<GameState, 'isRoomCreator' | 'roomPlayers' | 'roomOpponentAway'>

/** Identifies everything the room's call-to-action block renders from. */
function roomActionsSignature(state: Readonly<RoomView>): string {
  const away = state.roomOpponentAway ? '|away' : ''
  return `${state.isRoomCreator ? 'c' : 'j'}|${state.roomPlayers.length}${away}`
}

/**
 * The room's call to action: alone, the creator can summon a bot; once the
 * second player is in, the creator starts the match and the joiner waits. The
 * creator can't start while the guest's dropped connection holds their seat.
 */
function renderRoomActions(state: Readonly<RoomView>): string {
  const isCreator = state.isRoomCreator
  if (state.roomPlayers.length < 2) return isCreator ? botButtonHtml('room-bot-btn') : ''
  if (isCreator && state.roomOpponentAway) {
    return '<p class="status-text" id="room-opponent-away">Waiting for your opponent to reconnect…</p>'
  }
  if (isCreator) return '<button class="start-btn" id="room-start-btn">▶ Start game</button>'
  return '<p class="status-text" id="room-waiting">Waiting for the host to start…</p>'
}

function wireRoomActions(): void {
  document.getElementById('room-bot-btn')?.addEventListener('click', requestBot)
  document.getElementById('room-start-btn')?.addEventListener('click', startRoomMatch)
}

// ─── Room Helpers ────────────────────────────────────────────────────

/**
 * The two seats. The host always sits first (the server lists the creator
 * first, and promotion keeps it that way). A seated player with no name shows
 * a role label instead, so an empty name never reads as an empty seat. Each
 * seat also carries tags: "Lobby owner" on the host's seat for everyone,
 * "(you)" on whichever seat is the viewer's, and "Reconnecting…" on the other
 * seat while its player's connection is down.
 */
function renderPlayerSlots(state: Readonly<RoomView>): string {
  const { roomPlayers: players, isRoomCreator, roomOpponentAway } = state
  const host = players[0] ?? ''
  const guest = players.length > 1 ? (players[1] ?? '') : null
  const guestLabel = guest === null ? 'Waiting…' : guest ? escapeAttr(guest) : 'Guest'
  const you = '(you)'
  const away = roomOpponentAway ? ['Reconnecting…'] : []
  const hostTags = ['Lobby owner', ...(isRoomCreator ? [you] : away)]
  const guestTags = guest === null ? [] : isRoomCreator ? away : [you]
  return `
    ${renderPlayerSlot(true, host ? escapeAttr(host) : 'Host', hostTags)}
    <div class="player-slot-vs">vs</div>
    ${renderPlayerSlot(guest !== null, guestLabel, guestTags)}
  `
}

function renderPlayerSlot(filled: boolean, label: string, tags: string[]): string {
  const tagsHtml =
    tags.length > 0
      ? `<span class="player-slot-tags">${tags.map((t) => `<span class="player-tag">${t}</span>`).join('')}</span>`
      : ''
  return `<div class="player-slot ${filled ? 'filled' : 'empty'}"><span class="player-slot-name">${label}</span>${tagsHtml}</div>`
}

/** The visibility picker's chip labels. */
const VISIBILITY_LABELS: Record<RoomVisibility, string> = {
  private: '🔒 Private',
  public: '🌐 Public',
}

/**
 * Who can find the room (creator only): private rooms are joined by code or
 * link alone; public ones are also listed on the Rooms screen.
 */
function renderVisibilityRow(visibility: RoomVisibility): string {
  const chips = (['private', 'public'] as const)
    .map((v) => {
      const selected = v === visibility
      return `<button class="visibility-chip${selected ? ' selected' : ''}" data-visibility="${v}" aria-pressed="${selected}">${VISIBILITY_LABELS[v]}</button>`
    })
    .join('')
  const hint =
    visibility === 'public'
      ? 'Listed in the room browser — anyone can join'
      : 'Only players with the code or link can join'
  return `
      <div class="setting-row">
        <span class="setting-label">Visibility</span>
        <div class="visibility-chips" id="visibility-chips">${chips}</div>
        <span class="setting-hint" id="visibility-hint">${hint}</span>
      </div>`
}

function renderCreatorSettings({ mode, goal, perkPick, visibility }: RoomSettings): string {
  const modeDef = getModeDefinition(mode)
  const modes = getAvailableModes()
  // Hide the mode picker entirely when there's only one mode to choose from.
  const modeRow =
    modes.length > 1
      ? `
      <div class="setting-row">
        <span class="setting-label">Mode</span>
        <div class="mode-chips" id="mode-chips">${modes
          .map((m) => {
            const def = getModeDefinition(m)
            const selected = m === mode ? ' selected' : ''
            return `<button class="mode-chip${selected}" data-mode="${m}">${escapeAttr(getModeFlavor(def).displayName)}</button>`
          })
          .join('')}</div>
      </div>`
      : ''

  // "Random" only means something when there is more than one goal to roll.
  const goalChoices: readonly GoalChoice[] =
    modeDef.goals.length > 1 ? [...modeDef.goals, RANDOM_GOAL] : modeDef.goals
  const goalChips = goalChoices
    .map((g) => {
      const selected = g.type === goal.type ? ' selected' : ''
      return `<button class="goal-chip${selected}" data-goal-type="${g.type}">${escapeAttr(g.label)}</button>`
    })
    .join('')

  return `
    <div class="room-settings" id="room-settings">${renderVisibilityRow(visibility)}${modeRow}
      <div class="setting-row">
        <span class="setting-label">Goal</span>
        <div class="goal-chips" id="goal-chips">${goalChips}</div>
      </div>
      ${renderGoalTuningRow(goal)}${renderPerkPickRow(mode, perkPick)}
    </div>
  `
}

/**
 * Editable numeric input for the selected goal's tunable value (creator only).
 * Goals with nothing to tune (race, random) render no row.
 */
function renderGoalTuningRow(goal: GoalChoice): string {
  if (goal.type === 'target-score') {
    return `
      <div class="setting-row">
        <span class="setting-label">Target score</span>
        <input
          class="setting-input"
          id="goal-target-input"
          type="number"
          aria-label="Target score"
          inputmode="numeric"
          min="${MIN_TARGET_SCORE}"
          max="${MAX_TARGET_SCORE}"
          step="1"
          value="${goal.target}"
        />
      </div>`
  }
  if (goal.type === 'timed') {
    return `
      <div class="setting-row">
        <span class="setting-label">Time (seconds)</span>
        <input
          class="setting-input"
          id="goal-duration-input"
          type="number"
          aria-label="Time in seconds"
          inputmode="numeric"
          min="${MIN_ROUND_DURATION_SEC}"
          max="${MAX_ROUND_DURATION_SEC}"
          step="1"
          value="${goal.durationSec}"
        />
      </div>`
  }
  return ''
}

/** How many perks a mode has to offer. */
function perkCount(mode: GameMode): number {
  return getModeDefinition(mode).perks?.length ?? 0
}

/**
 * The perk pick (creator only): an on/off toggle, then "Pick [n] of [m]". The
 * counts are greyed out while perks are off. A mode with no perks has nothing
 * to set, so it renders no row.
 */
function renderPerkPickRow(mode: GameMode, { on, pick, offered }: PerkPickSettings): string {
  const count = perkCount(mode)
  if (count === 0) return ''
  const disabled = on ? '' : ' disabled'
  return `
      <div class="setting-row">
        <span class="setting-label">Perks</span>
        <div class="perk-pick${on ? '' : ' off'}" id="perk-pick">
          <button class="perk-toggle${on ? ' selected' : ''}" id="perk-toggle" aria-pressed="${on}">${on ? 'On' : 'Off'}</button>
          <span class="perk-pick-counts">
            Pick
            <input class="setting-input perk-count-input" id="perk-pick-input" type="number" aria-label="Perks to pick" inputmode="numeric" min="1" max="${offered}" step="1" value="${pick}"${disabled} />
            of
            <input class="setting-input perk-count-input" id="perk-offered-input" type="number" aria-label="Perks offered" inputmode="numeric" min="1" max="${count}" step="1" value="${offered}"${disabled} />
          </span>
        </div>
      </div>`
}

/** The perk pick as the joiner sees it, or '' when the mode has no perks. */
export function perkPickLabel(mode: GameMode, { on, pick, offered }: PerkPickSettings): string {
  if (perkCount(mode) === 0) return ''
  return on ? `Pick ${pick} of ${offered}` : 'Off'
}

/** The goal as the joiner sees it: its label, then its target or duration if it has one. */
export function goalSummary(mode: GameMode, goal: GoalChoice): string {
  const label = findGoalChoice(mode, goal.type)?.label ?? goal.type
  const detail = goalDetail(goal)
  return detail ? `${label} · ${detail}` : label
}

function renderJoinerSettings({ mode, goal, perkPick }: RoomSettings): string {
  const modeDef = getModeDefinition(mode)
  const perksLabel = perkPickLabel(mode, perkPick)
  return `
    <div class="room-settings" id="room-settings">
      <div class="setting-row">
        <span class="setting-label">Mode</span>
        <span class="setting-value">${escapeAttr(getModeFlavor(modeDef).displayName)}</span>
      </div>
      <div class="setting-row">
        <span class="setting-label">Goal</span>
        <span class="setting-value">${escapeAttr(goalSummary(mode, goal))}</span>
      </div>${
        perksLabel
          ? `
      <div class="setting-row">
        <span class="setting-label">Perks</span>
        <span class="setting-value" id="perk-pick-value">${escapeAttr(perksLabel)}</span>
      </div>`
          : ''
      }
    </div>
  `
}

/** Human-readable summary of a goal's tunable value, or '' if none. */
function goalDetail(goal: GoalChoice): string {
  if (goal.type === 'target-score') return `${formatNumber(goal.target)} pts`
  if (goal.type === 'timed') return `${goal.durationSec}s`
  return ''
}

function wireCreatorSettings(currentMode: GameMode): void {
  // Visibility chips
  document
    .querySelectorAll<HTMLButtonElement>('#visibility-chips .visibility-chip')
    .forEach((chip) => {
      chip.addEventListener('click', () => {
        const visibility = chip.dataset.visibility
        if (visibility === 'private' || visibility === 'public') updateRoomSettings({ visibility })
      })
    })

  // Mode chips
  document.querySelectorAll<HTMLButtonElement>('#mode-chips .mode-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const mode = chip.dataset.mode
      if (isAvailableMode(mode)) {
        updateRoomSettings({ mode })
      }
    })
  })

  // Goal chips
  document.querySelectorAll<HTMLButtonElement>('#goal-chips .goal-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const goalType = chip.dataset.goalType
      if (!goalType) return
      const goal = findGoalChoice(currentMode, goalType)
      if (goal) updateRoomSettings({ goal })
    })
  })

  // Perk pick: the toggle, and the two counts (committed on change, like the
  // goal tuning; the shared clamp keeps them in range on both ends).
  const toggle = document.getElementById('perk-toggle')
  toggle?.addEventListener('click', () => {
    updateRoomSettings({ perkPick: { on: toggle.getAttribute('aria-pressed') !== 'true' } })
  })
  wirePerkCountInput('perk-pick-input', 'pick')
  wirePerkCountInput('perk-offered-input', 'offered')

  // Goal tuning inputs (target score / duration). Commit on change/blur so the
  // value is sent once the creator finishes editing rather than per keystroke.
  wireGoalTuningInput('goal-target-input', currentMode, 'target-score', (g, value) => ({
    ...g,
    target: value,
  }))
  wireGoalTuningInput('goal-duration-input', currentMode, 'timed', (g, value) => ({
    ...g,
    durationSec: value,
  }))
}

/**
 * Wire a numeric goal-tuning input: on commit, rebuild the goal from the mode's
 * predefined definition with the edited value, clamp it via the shared helper,
 * and push the update. Clamping keeps the optimistic local value in sync with
 * what the authoritative server will broadcast back.
 */
function wireGoalTuningInput(
  inputId: string,
  currentMode: GameMode,
  goalType: Goal['type'],
  withValue: (goal: Goal, value: number) => Goal,
): void {
  const input = document.getElementById(inputId) as HTMLInputElement | null
  if (!input) return
  const commit = (): void => {
    const modeDef = getModeDefinition(currentMode)
    const base = modeDef.goals.find((g) => g.type === goalType)
    if (!base) return
    const parsed = Number(input.value)
    if (!Number.isFinite(parsed)) return
    const goal = customizeGoal(base, withValue(base, parsed))
    updateRoomSettings({ goal })
  }
  input.addEventListener('change', commit)
}

/** Wire one perk count input: on commit, send the number; the clamp does the rest. */
function wirePerkCountInput(inputId: string, field: 'pick' | 'offered'): void {
  const input = document.getElementById(inputId) as HTMLInputElement | null
  if (!input) return
  input.addEventListener('change', () => {
    const parsed = Number(input.value)
    if (!Number.isFinite(parsed) || input.value === '') return
    // Show the clamped value at once: a commit that clamps back to the current
    // setting changes nothing, so the block wouldn't re-render to fix it.
    const value = Math.min(Number(input.max), Math.max(Number(input.min), Math.round(parsed)))
    input.value = String(value)
    updateRoomSettings({ perkPick: { [field]: value } })
  })
}

function hasShareApi(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function'
}
