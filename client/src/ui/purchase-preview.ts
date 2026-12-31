import {
  PREVIEW_COST_COPIES,
  getGeneratorIcon,
  getGeneratorName,
  getResourceIcon,
  getResourceName,
  type ModeFlavor,
  type PurchasePreview,
  type StatChange,
} from '@game/shared'
import { escapeAttr } from './helpers.js'
import { formatDecimal, formatNumber, formatRateFigure, rateDecimals } from './format-number.js'

// ─── Purchase preview rows ───────────────────────────────────────────
//
// Display for `previewPurchase`: one row per stat a purchase moves, in the
// player's own current numbers ("🪵 Base  10 → 15 /s"). Labels match the data
// panel (Base, Generators, Total, Per click), top-down from where the bonus
// lands to the bottom line. The percentage sits on Total and Per click, the
// figures that compare across upgrades; other rows show the plain delta.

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

/** A row; `helps` colors the change note, since a lower price is a gain too. */
function row(label: string, value: string, note: string, helps: boolean): string {
  return `
    <div class="purchase-preview-row">
      <span class="purchase-preview-label">${label}</span>
      <span class="purchase-preview-value">${value}</span>
      <span class="purchase-preview-change${helps ? '' : ' worse'}">${note}</span>
    </div>`
}

function rateValue({ before, after }: StatChange, unit: string): string {
  return `${formatRateFigure(before)} → ${formatRateFigure(after)}${unit}`
}

/** `value` as its figure reads, so a delta adds up with the figures beside it. */
function shown(value: number): number {
  return Number(value.toFixed(rateDecimals(value)))
}

function rateRow(label: string, change: StatChange, unit: string, withPercent: boolean): string {
  const delta = change.after - change.before
  // Figures that read the same still moved: fall back to the exact delta.
  const shownDelta = shown(change.after) - shown(change.before) || delta
  const plain = `${shownDelta < 0 ? '-' : '+'}${formatRateFigure(Math.abs(shownDelta))}`
  const note = (withPercent && formatPercentChange(change)) || plain
  return row(label, rateValue(change, unit), note, delta >= 0)
}

/**
 * The preview's rows as markup, or `''` when the purchase moves nothing — so a
 * caller can hide the block rather than print "no change", which would read as
 * "this upgrade is useless" for a panel or attack unlock.
 */
export function renderPurchasePreviewRows(preview: PurchasePreview, flavor: ModeFlavor): string {
  const rows: string[] = []
  const genLabel = (id: string): string =>
    `${escapeAttr(getGeneratorIcon(flavor, id))} ${escapeAttr(getGeneratorName(flavor, id))}`
  for (const [r, change] of Object.entries(preview.resources)) {
    const icon = escapeAttr(getResourceIcon(flavor, r))
    const name = escapeAttr(getResourceName(flavor, r))
    const title = `${icon}<span class="sr-only"> ${name}</span>`
    if (change.base) rows.push(rateRow(`${title} Base`, change.base, ' /s', false))
    const byGenerator = Object.entries(change.byGenerator ?? {})
    for (const [id, gen] of byGenerator) rows.push(rateRow(genLabel(id), gen, ' /s', false))
    // With one generator moving the sum, the Generators row would repeat it.
    const repeats =
      byGenerator.length === 1 &&
      change.generators !== undefined &&
      rateValue(byGenerator[0][1], '') === rateValue(change.generators, '')
    if (change.generators && !repeats) {
      rows.push(rateRow(`${title} Generators`, change.generators, ' /s', false))
    }
    rows.push(rateRow(`${title} Total`, change.total, ' /s', true))
  }
  if (preview.click) rows.push(rateRow('👆 Per click', preview.click, '', true))
  if (preview.autoClicks) rows.push(rateRow('👆 Auto-clicks', preview.autoClicks, ' /s', false))
  for (const [id, cost] of Object.entries(preview.generatorCosts ?? {})) {
    const icon = escapeAttr(getResourceIcon(flavor, cost.currency))
    const value = `${formatNumber(cost.before)} → ${formatNumber(cost.after)} ${icon}`
    const genIcon = escapeAttr(getGeneratorIcon(flavor, id))
    const genName = escapeAttr(getGeneratorName(flavor, id))
    const label = `${genIcon}<span class="sr-only"> ${genName}</span> Next ${PREVIEW_COST_COPIES}`
    rows.push(row(label, value, formatPercentChange(cost), cost.after <= cost.before))
  }
  return rows.join('')
}
