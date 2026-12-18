import {
  getGeneratorIcon,
  getGeneratorName,
  getResourceIcon,
  getResourceName,
  type ModeFlavor,
  type PurchasePreview,
  type StatChange,
} from '@game/shared'
import { escapeAttr } from './helpers.js'
import { formatDecimal } from './format-number.js'

// ─── Purchase preview rows ───────────────────────────────────────────
//
// Display for `previewPurchase`: one row per stat a purchase moves, in the
// player's own current numbers ("🪵 Base  10 → 15 /s"). Labels match the data
// panel (Base, Generators, Total, Per click), top-down from where the bonus
// lands to the bottom line. The percentage sits on the aggregate rows
// (Generators, Total, Per click), the figures worth comparing across upgrades.

/**
 * A relative change as a signed percentage (`+12%`, `+0.5%`), or `''` when there
 * is no meaningful base to compare against (from zero, it is "∞%").
 */
export function formatPercentChange({ before, after }: StatChange): string {
  if (before <= 0) return ''
  const pct = ((after - before) / before) * 100
  const sign = pct < 0 ? '-' : '+'
  return `${sign}${formatDecimal(Math.abs(pct), Math.abs(pct) < 10 ? 1 : 0)}%`
}

function row(label: string, change: StatChange, unit: string, withPercent: boolean): string {
  const pct = withPercent ? formatPercentChange(change) : ''
  return `
    <div class="purchase-preview-row">
      <span class="purchase-preview-label">${label}</span>
      <span class="purchase-preview-value">${formatDecimal(change.before, 1)} → ${formatDecimal(change.after, 1)}${unit}</span>
      <span class="purchase-preview-pct">${pct}</span>
    </div>`
}

/**
 * The preview's rows as markup, or `''` when the purchase moves nothing — so a
 * caller can hide the block rather than print "no change", which would read as
 * "this upgrade is useless" for a panel or attack unlock.
 */
export function renderPurchasePreviewRows(preview: PurchasePreview, flavor: ModeFlavor): string {
  const rows: string[] = []
  for (const [r, change] of Object.entries(preview.resources)) {
    const icon = escapeAttr(getResourceIcon(flavor, r))
    const name = escapeAttr(getResourceName(flavor, r))
    const title = `${icon}<span class="sr-only"> ${name}</span>`
    if (change.base) rows.push(row(`${title} Base`, change.base, ' /s', false))
    for (const [id, gen] of Object.entries(change.byGenerator ?? {})) {
      const label = `${escapeAttr(getGeneratorIcon(flavor, id))} ${escapeAttr(getGeneratorName(flavor, id))}`
      rows.push(row(label, gen, ' /s', false))
    }
    if (change.generators) {
      rows.push(row(`${title} Generators`, change.generators, ' /s', true))
    }
    rows.push(row(`${title} Total`, change.total, ' /s', true))
  }
  if (preview.click) rows.push(row('👆 Per click', preview.click, '', true))
  return rows.join('')
}
