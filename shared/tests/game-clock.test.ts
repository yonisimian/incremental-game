import { describe, expect, it } from 'vitest'
import { formatGameDuration } from '../src/game-clock.js'

describe('formatGameDuration', () => {
  it.each([
    [0, '0s'],
    [42, '42s'],
    [60, '1m'],
    [252, '4m 12s'],
    [3600, '1h'],
    [3601, '1h'],
    [5400, '1h 30m'],
    [345_600, '4d'],
    [194_400, '2d 6h'],
  ])('%d s reads %s', (sec, label) => {
    expect(formatGameDuration(sec)).toBe(label)
  })

  it('rounds a fraction up, so a running countdown never reads 0s', () => {
    expect(formatGameDuration(0.2)).toBe('1s')
    expect(formatGameDuration(59.5)).toBe('1m')
  })

  it('reads negative or non-finite input as 0s', () => {
    expect(formatGameDuration(-5)).toBe('0s')
    expect(formatGameDuration(Number.NaN)).toBe('0s')
  })
})
