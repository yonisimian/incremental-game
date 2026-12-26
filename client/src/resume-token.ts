/**
 * The current match's seat, kept in `sessionStorage` so a reload of the same
 * tab (or a phone bringing a suspended tab back) can ask the server for its
 * seat again. Per tab, gone when the tab closes; saved while a match is on and
 * cleared once it ends or is left.
 */

/** What a `RESUME` sends: the match and this player's seat token in it. */
export interface ResumeToken {
  matchId: string
  seatToken: string
}

const STORAGE_KEY = 'match-seat'

/** Remember the seat of the match being played. */
export function saveResumeToken(token: ResumeToken): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(token))
  } catch {
    /* sessionStorage unavailable: a reload starts over, as before */
  }
}

/** The seat to resume, or `null` when there is none (or what is stored is not one). */
export function loadResumeToken(): ResumeToken | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY)
    if (raw === null) return null
    const parsed = JSON.parse(raw) as Partial<ResumeToken> | null
    if (typeof parsed?.matchId !== 'string' || typeof parsed.seatToken !== 'string') return null
    return { matchId: parsed.matchId, seatToken: parsed.seatToken }
  } catch {
    return null
  }
}

/** Forget the seat: the match ended, was left, or can't be resumed. */
export function clearResumeToken(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY)
  } catch {
    /* sessionStorage unavailable */
  }
}
