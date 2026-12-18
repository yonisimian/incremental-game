import { describe, expect, it } from 'vitest'
import { formatPercentChange } from '../src/ui/purchase-preview.js'

describe('formatPercentChange', () => {
  it('shows whole percentages from 10% up', () => {
    expect(formatPercentChange({ before: 1, after: 2 })).toBe('+100%')
    expect(formatPercentChange({ before: 40, after: 45 })).toBe('+13%')
  })

  it('keeps a decimal below 10%', () => {
    expect(formatPercentChange({ before: 200, after: 201 })).toBe('+0.5%')
  })

  it('signs a drop', () => {
    expect(formatPercentChange({ before: 10, after: 5 })).toBe('-50%')
  })

  it('says nothing when starting from zero', () => {
    expect(formatPercentChange({ before: 0, after: 5 })).toBe('')
  })
})
