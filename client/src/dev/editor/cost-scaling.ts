/**
 * The scaling half of a cost row, shared by the inspector's upgrade cost rows
 * and the generators view: a scaling `<select>` (Flat, the four formulas,
 * Table), one value box — the formula's factor, or the table's typed price list
 * — and an error line.
 *
 * The controls never write a malformed entry: on every edit they build the
 * whole entry (base included, read through `baseCost`) and check it with the
 * engine's own `costEntryProblem` (plus the schema's positivity rules), so a
 * falling table or a zero factor is reported under the row and the tree keeps
 * its last sound entry until the typing is fixed.
 */

import { costEntryProblem } from '@game/shared'
import {
  COST_SCALING_OPTIONS,
  costScalingOf,
  formatCostTable,
  parseCostTable,
  withCostScaling,
  type CostScaling,
  type FileCostEntry,
} from './model.js'
import { el } from './views/dom.js'

export interface CostScalingControls {
  /** The scaling `<select>`. */
  readonly type: HTMLSelectElement
  /** The value cell: the factor box, or the price-list box for a table. */
  readonly value: HTMLElement
  /** The error line (empty, and hidden, while the entry is sound). */
  readonly error: HTMLElement
  /** Rebuild the entry from the controls and commit it if sound (e.g. after a base edit). */
  readonly commit: () => void
}

export interface CostScalingOptions {
  /** The entry as authored. */
  readonly entry: FileCostEntry
  /** The base the entry is built with, read on every commit. */
  readonly baseCost: () => number
  /** Disable every control (a one-shot upgrade, which never scales). */
  readonly disabled?: boolean
  /** The select's tooltip while disabled. */
  readonly disabledTitle?: string
  /** Write a sound entry into the tree. */
  readonly write: (entry: FileCostEntry) => void
}

/** Why a formula's factor or the base can't be written, before the entry rule runs. */
function positivityProblem(entry: FileCostEntry): string | null {
  if (!(entry.baseCost > 0)) return `Base cost must be positive; got ${entry.baseCost}`
  if (entry.scaleFactor !== undefined && !(entry.scaleFactor > 0))
    return `Factor must be positive; got ${entry.scaleFactor}`
  return null
}

export function buildCostScalingControls(options: CostScalingOptions): CostScalingControls {
  const { entry, disabled = false } = options
  let scaling: CostScaling = costScalingOf(entry)

  const type = el('select', 'ed-input ed-cost-scaling')
  for (const option of COST_SCALING_OPTIONS) {
    const opt = el('option', undefined, option.label)
    opt.value = option.value
    if (option.value === scaling) opt.selected = true
    type.append(opt)
  }
  type.disabled = disabled
  type.title = disabled
    ? (options.disabledTitle ?? 'Scaling has no effect here')
    : 'Per-level cost growth for this currency'

  const factor = el('input', 'ed-input ed-cost-factor')
  factor.type = 'number'
  factor.step = '0.01'
  factor.value = String(entry.scaleFactor ?? 0)

  const table = el('input', 'ed-input ed-cost-table')
  table.type = 'text'
  table.placeholder = '25, 60, 150'
  table.value = formatCostTable(entry.table ?? [])

  const value = el('span', 'ed-cost-value')
  value.append(factor, table)
  const error = el('span', 'ed-error ed-field-error ed-cost-error')

  // Show the box the scaling reads, with what it means as its tooltip.
  const sync = (): void => {
    const hint = COST_SCALING_OPTIONS.find((o) => o.value === scaling)?.hint ?? ''
    factor.hidden = scaling === 'table'
    table.hidden = scaling !== 'table'
    factor.disabled = disabled || scaling === 'flat'
    table.disabled = disabled
    factor.title = hint
    table.title = hint
  }

  const showProblem = (problem: string | null): void => {
    error.textContent = problem ?? ''
    factor.classList.toggle('invalid', problem !== null && scaling !== 'table')
    table.classList.toggle('invalid', problem !== null && scaling === 'table')
  }

  // The entry the controls describe, or why they describe none.
  const read = (): { entry: FileCostEntry } | { problem: string } => {
    const baseCost = options.baseCost()
    if (scaling === 'flat') return { entry: { baseCost } }
    if (scaling === 'table') {
      const parsed = parseCostTable(table.value)
      if (!parsed.ok) return { problem: parsed.reason }
      return { entry: { baseCost, scaleType: 'table', table: parsed.table } }
    }
    return { entry: { baseCost, scaleType: scaling, scaleFactor: Number(factor.value) || 0 } }
  }

  const commit = (): void => {
    const result = read()
    const problem =
      'problem' in result
        ? result.problem
        : (positivityProblem(result.entry) ?? costEntryProblem(result.entry))
    showProblem(problem)
    if (problem === null && 'entry' in result) options.write(result.entry)
  }

  type.addEventListener('change', () => {
    // Seed the new scaling from what the controls hold now (a sensible default
    // factor, or the current curve's prices for a table).
    const result = read()
    const current = 'entry' in result ? result.entry : { baseCost: options.baseCost() }
    scaling = type.value as CostScaling
    const seeded = withCostScaling(current, scaling)
    factor.value = String(seeded.scaleFactor ?? 0)
    if (seeded.table !== undefined) table.value = formatCostTable(seeded.table)
    sync()
    commit()
  })
  factor.addEventListener('change', commit)
  table.addEventListener('change', commit)

  sync()
  return { type, value, error, commit }
}
