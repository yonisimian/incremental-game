import { describe, expect, it } from 'vitest'
import { formatModifierValue } from '../src/ui/modifier-label.js'

describe('formatModifierValue', () => {
  it('signs a bonus and a drawback alike, on every stage', () => {
    expect(formatModifierValue({ stage: 'additive', field: 'r0', value: 3 })).toBe('+3')
    expect(formatModifierValue({ stage: 'additive', field: 'r0', value: -3 })).toBe('-3')
    expect(formatModifierValue({ stage: 'increased', field: 'r0', value: 0.12 })).toBe('+12%')
    expect(formatModifierValue({ stage: 'increased', field: 'r0', value: -0.12 })).toBe('-12%')
    expect(formatModifierValue({ stage: 'multiplicative', field: 'r0', value: 0.7 })).toBe('×0.7')
  })
})
