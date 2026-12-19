import { describe, expect, it } from 'vitest'
import { getModeDefinition, getModeFlavor } from '@game/shared'
import { formatPercentChange, renderPurchasePreviewRows } from '../src/ui/purchase-preview.js'

const flavor = getModeFlavor(getModeDefinition('idler'))
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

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

describe('renderPurchasePreviewRows', () => {
  const g0 = { before: 1.5, after: 4.5 }

  it('drops the Generators row when it would repeat the one generator', () => {
    const html = renderPurchasePreviewRows(
      {
        resources: {
          r0: { byGenerator: { g0 }, generators: g0, total: { before: 2.5, after: 5.5 } },
        },
      },
      flavor,
    )
    expect(text(html)).not.toContain('Generators')
    expect(text(html)).toContain('+3 ')
    expect(text(html)).toContain('+120%')
  })

  it('keeps the Generators row when several generators move', () => {
    const html = renderPurchasePreviewRows(
      {
        resources: {
          r0: {
            byGenerator: { g0, g1: { before: 1, after: 2 } },
            generators: { before: 2.5, after: 6.5 },
            total: { before: 3.5, after: 7.5 },
          },
        },
      },
      flavor,
    )
    expect(text(html)).toContain('Generators')
  })

  it('gives a delta that adds up with the figures shown', () => {
    const row = (base: { before: number; after: number }) =>
      text(renderPurchasePreviewRows({ resources: { r0: { base, total: base } } }, flavor))
    expect(row({ before: 1.5, after: 1.66 })).toContain('1.5 → 1.7 /s +0.2 ')
    // Figures that read the same still show the move.
    expect(row({ before: 100, after: 100.04 })).toContain('100 → 100 /s +0.04 ')
  })

  it('marks a drop in income as worse, and a drop in price as better', () => {
    const drop = renderPurchasePreviewRows(
      { resources: { r0: { total: { before: 10, after: 5 } } } },
      flavor,
    )
    expect(drop).toContain('purchase-preview-change worse')
    const cheaper = renderPurchasePreviewRows(
      { resources: {}, generatorCosts: { g0: { currency: 'r1', before: 100, after: 90 } } },
      flavor,
    )
    expect(cheaper).not.toContain('worse')
    expect(text(cheaper)).toContain('-10%')
  })
})
