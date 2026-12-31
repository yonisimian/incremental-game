// ─── Round ───────────────────────────────────────────────────────────

/** Default round duration in seconds (generic timed goal / test default). */
export const ROUND_DURATION_SEC = 30

/** Default round duration in seconds (idler timed). */
export const IDLER_ROUND_DURATION_SEC = 35

/** Default target score for idler target-score mode. */
export const IDLER_TARGET_SCORE = 364

/** Safety cap for target-score matches (seconds). */
export const TARGET_SCORE_SAFETY_CAP_SEC = 300

/** Safety cap for buy-upgrade matches (seconds). */
export const BUY_UPGRADE_SAFETY_CAP_SEC = 600

/** Bounds for a creator-customized target score (target-score goal). */
export const MIN_TARGET_SCORE = 10
export const MAX_TARGET_SCORE = 100_000_000

/** Bounds for a creator-customized round duration (timed goal, seconds). */
export const MIN_ROUND_DURATION_SEC = 10
export const MAX_ROUND_DURATION_SEC = 600

/**
 * Hard ceiling for any resource stockpile and for score. Past this, a double
 * becomes `Infinity`, which `JSON.stringify` wires as `null` and every client
 * read (`?? 0`) then turns into 0 — so an overflow reads as "you lost
 * everything". Values saturate here.
 */
export const MAX_RESOURCE = Number.MAX_VALUE

/**
 * Countdown before round starts (seconds).
 *
 * TODO: Temporarily 0 to skip the countdown during development. Restore to 3
 * before publishing the game.
 */
export const COUNTDOWN_SEC = 0
/** Fraction of a generator copy's cost refunded when it is sold. */
export const GENERATOR_SELL_REFUND_RATE = 0.5
/**
 * Below this many seconds remaining, the round timer switches from `M:SS` to a
 * tense `seconds:centiseconds` readout (e.g. `9:99` … `0:00`).
 */
export const TIMER_CENTISECONDS_BELOW_SEC = 10

// ─── Server Tick Rates ───────────────────────────────────────────────

/** How often the server computes passive income (ms). */
export const TICK_INTERVAL_MS = 250

/** How often the server broadcasts state updates (ms). */
export const BROADCAST_INTERVAL_MS = 500

// ─── Anti-Cheat ──────────────────────────────────────────────────────

/** Maximum clicks per second allowed before server rejects actions. */
export const MAX_CPS = 20

// ─── Heartbeat ───────────────────────────────────────────────────────

/** Ping interval for WebSocket keepalive (ms). */
export const HEARTBEAT_INTERVAL_MS = 30_000

// ─── Reconnect ───────────────────────────────────────────────────────

/**
 * How long the server holds a player's seat after their connection drops
 * mid-match (a reload, a phone suspending the tab, a network blip) before they
 * forfeit. The round keeps running meanwhile; coming back within it resumes
 * the match.
 */
export const RECONNECT_GRACE_SEC = 30

// ─── Rooms ───────────────────────────────────────────────────────────

/** Maximum number of active rooms the server will host simultaneously. */
export const MAX_ROOMS = 20

/** Time-to-live for non-full rooms before auto-expiry (ms). 10 minutes. */
export const ROOM_TTL_MS = 10 * 60 * 1000

/** How often the server broadcasts SERVER_STATUS to all clients (ms). */
export const SERVER_STATUS_INTERVAL_MS = 5_000

// ─── Attacks ─────────────────────────────────────────────────────────

/**
 * The least stealth an active strike can have — authored or after the
 * attacker's `attackStat` upgrades. With one stealth point a point of
 * perception buys one second of warning; nothing is easier to see than that,
 * and a floor above zero keeps `perception / stealthPoints` finite.
 */
export const MIN_STEALTH_POINTS = 1
