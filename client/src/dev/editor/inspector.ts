/**
 * Editor inspector — a static-field form for the selected node. Mutates the
 * node in place and calls `onChange` after each edit so the host can re-render
 * the canvas and mark the document dirty.
 *
 * Covers the data-only fields (id, cost, purchaseLimit, prerequisites, choice
 * group) plus dynamic `effects`, whose forms are generated from each registered
 * effect's zod param schema (production bonuses are the `baseModifier` effect).
 */

import {
  ATTACKS_SUFFERED_META_KEY,
  formatGameDuration,
  GAME_SEC_KEY,
  type CostEntry,
  type TreeFile,
  type TreeUpgradeNode,
} from '@game/shared'

import { buildEffectsSection } from './effects-editor.js'
import { findNode, nodeFlavor, renameNode, setNodeFlavor, type CategoryRow } from './model.js'
import { el, field } from './views/dom.js'

export interface InspectorContext {
  readonly tree: TreeFile
  readonly node: TreeUpgradeNode
  /** All node ids in the tree (for the prerequisite checklist). */
  readonly allIds: readonly string[]
  /** Selectable cost currencies (the tree's resources), with display labels. */
  readonly currencies: readonly Currency[]
  /** The node's current layout parent id, or `null` if it's a root. */
  readonly parentId: string | null
  /** Ids that can't be the node's parent (itself + its descendants). */
  readonly descendantIds: readonly string[]
  /** Every category in order, with its name. */
  readonly categories: readonly CategoryRow[]
  /** The category of every node, by node id (the selected node's included). */
  readonly categoryById: ReadonlyMap<string, string>
  /** Re-parent the node (or make it a root when `null`). */
  readonly onReparent: (parentId: string | null) => void
  /** Move the node, with its subtree, to the top level of another category. */
  readonly onMoveCategory: (categoryId: string) => void
  /** Called after any edit that changes the working tree. */
  readonly onChange: () => void
}

/** A selectable cost currency: the stable resource `key` plus a display `label`. */
export interface Currency {
  readonly key: string
  readonly label: string
}

type Prereq = NonNullable<TreeUpgradeNode['prerequisites']>

// ─── Prerequisite representability ───────────────────────────────────
//
// The simple editor models "all/any of N upgrade ids", each with an optional
// minimum level, plus one checkbox for the `meta` gate the tree uses today —
// "hit by an enemy attack", which ANDs onto whatever the checklist
// says. Anything richer (nested groups, other meta keys or thresholds)
// round-trips through a raw-JSON textarea instead.

/** A single required upgrade. `minLevel` of 1 (or omitted) means "owned". */
interface SimplePrereqItem {
  readonly id: string
  readonly minLevel?: number
}

export interface SimplePrereq {
  readonly mode: 'all' | 'any'
  readonly items: SimplePrereqItem[]
  /** Also require the player to have been hit by an enemy attack once. */
  readonly hitByAttack: boolean
  /** Also require this many seconds of game time (a positive integer); absent = no time gate. */
  readonly minGameSec?: number
}

/** The `meta` gate the hit-by-attack checkbox authors. */
const HIT_BY_ATTACK: Prereq = { type: 'meta', key: ATTACKS_SUFFERED_META_KEY, min: 1 }

function isHitByAttack(node: Prereq): boolean {
  return node.type === 'meta' && node.key === ATTACKS_SUFFERED_META_KEY && node.min === 1
}

/** The form's gates, read off `meta` nodes — `null` if one isn't a gate the form authors. */
function readGates(
  metas: readonly Prereq[],
): Pick<SimplePrereq, 'hitByAttack' | 'minGameSec'> | null {
  let hitByAttack = false
  let minGameSec: number | undefined
  for (const node of metas) {
    if (!hitByAttack && isHitByAttack(node)) hitByAttack = true
    else if (minGameSec === undefined && node.type === 'meta' && node.key === GAME_SEC_KEY)
      minGameSec = node.min
    else return null
  }
  return minGameSec === undefined ? { hitByAttack } : { hitByAttack, minGameSec }
}

type UpgradeNode = Extract<Prereq, { type: 'upgrade' }>

/** The checklist items for a list of nodes, or `null` if any is not a bare upgrade. */
function upgradeItems(nodes: readonly Prereq[]): SimplePrereqItem[] | null {
  const items: SimplePrereqItem[] = []
  for (const node of nodes) {
    if (node.type !== 'upgrade') return null
    items.push({ id: node.id, minLevel: node.minLevel })
  }
  return items
}

export function asSimplePrereq(prereq: Prereq | undefined): SimplePrereq | null {
  if (!prereq) return { mode: 'all', items: [], hitByAttack: false }
  if (prereq.type === 'upgrade') {
    return {
      mode: 'all',
      items: [{ id: prereq.id, minLevel: prereq.minLevel }],
      hitByAttack: false,
    }
  }
  // Only the form's gates are representable: the checkbox's exact one and a
  // single time gate. Another key or threshold is JSON territory.
  if (prereq.type === 'meta') {
    const gates = readGates([prereq])
    return gates && { mode: 'all', items: [], ...gates }
  }

  const plain = upgradeItems(prereq.items)
  if (plain) return { mode: prereq.type, items: plain, hitByAttack: false }
  if (prereq.type !== 'all') return null

  // `all` of [upgrades…, gates…] — or of [any(upgrades…), gates…], which is
  // how `fromSimplePrereq` spells an any-group with a gate on.
  const metas = prereq.items.filter((i) => i.type === 'meta')
  const gates = metas.length > 0 ? readGates(metas) : null
  if (!gates) return null
  const rest = prereq.items.filter((i) => i.type !== 'meta')
  const restItems = upgradeItems(rest)
  if (restItems) return { mode: 'all', items: restItems, ...gates }
  if (rest.length === 1 && rest[0].type === 'any') {
    const inner = upgradeItems(rest[0].items)
    if (inner) return { mode: 'any', items: inner, ...gates }
  }
  return null
}

export function fromSimplePrereq(simple: SimplePrereq): Prereq | undefined {
  // A minLevel of 1 is the default ("owned"), so drop it to keep the JSON terse.
  const toExpr = (item: SimplePrereqItem): UpgradeNode =>
    item.minLevel !== undefined && item.minLevel > 1
      ? { type: 'upgrade', id: item.id, minLevel: item.minLevel }
      : { type: 'upgrade', id: item.id }
  const upgrades: Prereq | undefined =
    simple.items.length === 0
      ? undefined
      : simple.items.length === 1
        ? toExpr(simple.items[0])
        : { type: simple.mode, items: simple.items.map(toExpr) }
  const gates: Prereq[] = []
  if (simple.hitByAttack) gates.push(HIT_BY_ATTACK)
  if (simple.minGameSec !== undefined)
    gates.push({ type: 'meta', key: GAME_SEC_KEY, min: simple.minGameSec })
  if (gates.length === 0) return upgrades
  if (!upgrades && gates.length === 1) return gates[0]
  // The gates AND onto the checklist: an `all` group flattens, an `any` group
  // (or a lone upgrade) nests as one member beside them.
  const members = !upgrades ? [] : upgrades.type === 'all' ? upgrades.items : [upgrades]
  return { type: 'all', items: [...members, ...gates] }
}

// ─── Section builders ────────────────────────────────────────────────

function buildIdSection(ctx: InspectorContext): HTMLElement {
  const input = el('input', 'ed-input')
  input.type = 'text'
  input.value = ctx.node.id
  input.addEventListener('change', () => {
    const next = input.value.trim()
    if (next !== ctx.node.id && renameNode(ctx.tree, ctx.node.id, next)) {
      ctx.onChange()
    } else {
      input.value = ctx.node.id
    }
  })
  return field('ID', input)
}

function buildCategorySection(ctx: InspectorContext): HTMLElement {
  const select = el('select', 'ed-input')
  const current = ctx.categoryById.get(ctx.node.id)
  for (const c of ctx.categories) {
    const opt = el('option', undefined, c.name)
    opt.value = c.id
    if (c.id === current) opt.selected = true
    select.append(opt)
  }
  select.addEventListener('change', () => {
    ctx.onMoveCategory(select.value)
  })
  const wrap = field('Category', select)
  wrap.append(el('p', 'ed-hint', 'Moves the node and its subtree, as a root, keeping its place.'))
  return wrap
}

function buildParentSection(ctx: InspectorContext): HTMLElement {
  const select = el('select', 'ed-input')
  const root = el('option', undefined, '(root)')
  root.value = ''
  if (ctx.parentId === null) root.selected = true
  select.append(root)

  // Exclude the node itself and its descendants — those would make a cycle —
  // and nodes in other categories: moving categories is the Category field's job.
  const excluded = new Set(ctx.descendantIds)
  const category = ctx.categoryById.get(ctx.node.id)
  for (const id of ctx.allIds) {
    if (excluded.has(id) || ctx.categoryById.get(id) !== category) continue
    const opt = el('option', undefined, id)
    opt.value = id
    if (id === ctx.parentId) opt.selected = true
    select.append(opt)
  }

  select.addEventListener('change', () => {
    ctx.onReparent(select.value === '' ? null : select.value)
  })

  const wrap = field('Parent', select)
  wrap.append(
    el('p', 'ed-hint', 'Reparenting keeps the node in place; it then moves with its parent.'),
  )
  return wrap
}

function buildCostSection(ctx: InspectorContext): { element: HTMLElement; refresh: () => void } {
  const section = el('div', 'ed-section')
  section.append(el('h4', 'ed-section-title', 'Cost'))
  const blocks = el('div', 'ed-rows')
  const addOption = el('button', 'ed-btn', '+ alternative cost')
  addOption.type = 'button'
  addOption.title = 'Another way to pay: a buy pays exactly one cost option in full'

  // The cost options are the model; every block is rebuilt from them after any
  // structural change (an option or a currency added or removed, a currency
  // picked), so each dropdown can exclude currencies already chosen in its
  // sibling rows — preventing duplicate keys that would otherwise silently merge
  // on save.
  const render = (): void => {
    blocks.replaceChildren()
    const several = ctx.node.cost.length > 1
    ctx.node.cost.forEach((_, option) => {
      blocks.append(buildCostOptionBlock(ctx, option, several, render))
    })
  }

  addOption.addEventListener('click', () => {
    const first = ctx.currencies.at(0)
    ctx.node.cost = [...ctx.node.cost, first ? { [first.key]: { baseCost: 0 } } : {}]
    ctx.onChange()
    render()
  })

  render()
  section.append(blocks, addOption)
  section.append(
    el(
      'p',
      'ed-hint',
      'Each currency has an optional per-level scaling: Flat (constant), Linear (baseCost + factor·level), or Exponential (baseCost·factor^level). Level-0 price is the base above. One-shot upgrades (purchase limit 1) ignore scaling. With alternative costs, a buy pays exactly one option in full: a quick buy the first the player can afford, the detail popup the one they pick.',
    ),
  )
  return { element: section, refresh: render }
}

/** Replace cost option `option` of the node with `next`, keeping the others. */
function setCostOption(
  ctx: InspectorContext,
  option: number,
  next: Record<string, CostEntry>,
): void {
  ctx.node.cost = ctx.node.cost.map((o, i) => (i === option ? next : o))
}

/**
 * The rows of one cost option: a label and a remove button when the upgrade has
 * several, the column header, one row per currency, and `+ currency`.
 */
function buildCostOptionBlock(
  ctx: InspectorContext,
  option: number,
  several: boolean,
  rerender: () => void,
): HTMLElement {
  const block = el('div', 'ed-rows')
  const cost = ctx.node.cost[option]
  if (several) {
    const label = el('div', 'ed-row')
    const remove = el('button', 'ed-btn ed-btn-remove', 'Remove this option')
    remove.type = 'button'
    remove.addEventListener('click', () => {
      ctx.node.cost = ctx.node.cost.filter((_, i) => i !== option)
      ctx.onChange()
      rerender()
    })
    label.append(
      el('span', 'ed-hint', option === 0 ? 'Option 1' : `Option ${option + 1} (or)`),
      remove,
    )
    block.append(label)
  }

  // Column titles aligned with the cost-row controls below (shared grid).
  const used = new Set(Object.keys(cost))
  if (used.size > 0) {
    const header = el('div', 'ed-cost-row ed-cost-header')
    header.append(
      el('span', 'ed-cost-th', 'Currency'),
      el('span', 'ed-cost-th', 'Cost'),
      el('span', 'ed-cost-th', 'Scaling'),
      el('span', 'ed-cost-th', 'Factor'),
      el('span', 'ed-cost-th'),
    )
    block.append(header)
  }
  for (const [key, entry] of Object.entries(cost)) {
    // Offer this row's own currency plus any not used by another row.
    const available = ctx.currencies.filter((c) => c.key === key || !used.has(c.key))
    block.append(buildCostRow(ctx, option, key, entry, available, rerender))
  }

  const add = el('button', 'ed-btn', '+ currency')
  add.type = 'button'
  // Disable adding when every currency is already in use (or none exist).
  const free = ctx.currencies.find((c) => !used.has(c.key))
  add.disabled = free === undefined
  add.addEventListener('click', () => {
    if (!free) return
    setCostOption(ctx, option, { ...cost, [free.key]: { baseCost: 0 } })
    ctx.onChange()
    rerender()
  })
  block.append(add)
  return block
}

/**
 * A single cost row: currency dropdown + level-0 base + per-currency scaling
 * (Flat/Linear/Exponential) + growth factor. Writes the currency's
 * {@link CostEntry} into cost option `option` of `ctx.node.cost`; structural
 * edits (currency change, removal) call `rerender` so sibling rows refresh
 * available currencies.
 *
 * "Flat" writes an entry with no scaling; its factor box is disabled.
 * A one-shot upgrade (`purchaseLimit === 1`) is only ever bought at level 0, so
 * its scaling controls are disabled; the purchase-limit control normalizes such
 * entries to flat, so a one-shot row never renders stale scaling.
 */
function buildCostRow(
  ctx: InspectorContext,
  option: number,
  key: string,
  entry: CostEntry,
  available: readonly Currency[],
  rerender: () => void,
): HTMLDivElement {
  // Scaling is meaningless for one-shot upgrades (only bought once, at level 0).
  const oneShot = ctx.node.purchaseLimit === 1
  const row = el('div', 'ed-cost-row')
  const keySelect = buildCurrencySelect(available, key)
  keySelect.classList.add('ed-cost-key')
  const amountInput = el('input', 'ed-input ed-cost-amount')
  amountInput.type = 'number'
  amountInput.value = String(entry.baseCost)

  const typeSelect = el('select', 'ed-input ed-cost-scaling')
  const scalingOptions: readonly (readonly [string, string])[] = [
    ['flat', 'Flat'],
    ['linear', 'Linear'],
    ['exponential', 'Exponential'],
  ]
  for (const [value, label] of scalingOptions) {
    const opt = el('option', undefined, label)
    opt.value = value
    if (value === (entry.scaleType ?? 'flat')) opt.selected = true
    typeSelect.append(opt)
  }
  typeSelect.disabled = oneShot
  typeSelect.title = oneShot
    ? 'One-shot upgrades (purchase limit 1) are only ever bought once, so scaling has no effect'
    : 'Per-level cost growth for this currency'

  const factorInput = el('input', 'ed-input ed-cost-factor')
  factorInput.type = 'number'
  factorInput.step = '0.01'
  factorInput.title = 'Per-level growth factor'
  factorInput.value = String(entry.scaleFactor ?? 0)
  factorInput.disabled = oneShot || entry.scaleType === undefined

  const remove = el('button', 'ed-btn ed-btn-remove', '✕')
  remove.type = 'button'

  const current = (): Record<string, CostEntry> => ctx.node.cost[option]

  // Write this currency's entry from the current controls (Flat = no scaling).
  const commit = (): void => {
    const scaleType = typeSelect.value as 'flat' | 'linear' | 'exponential'
    const baseCost = Number(amountInput.value) || 0
    const next: CostEntry =
      scaleType === 'flat'
        ? { baseCost }
        : { baseCost, scaleType, scaleFactor: Number(factorInput.value) || 0 }
    setCostOption(ctx, option, { ...current(), [key]: next })
    ctx.onChange()
  }

  // Renaming a currency: move its entry to the new key (preserving order).
  keySelect.addEventListener('change', () => {
    const nextKey = keySelect.value
    const next: Record<string, CostEntry> = {}
    for (const [k, v] of Object.entries(current())) next[k === key ? nextKey : k] = v
    setCostOption(ctx, option, next)
    ctx.onChange()
    rerender()
  })
  amountInput.addEventListener('change', commit)
  typeSelect.addEventListener('change', () => {
    const enabled = typeSelect.value !== 'flat'
    factorInput.disabled = !enabled
    if (!enabled) factorInput.value = '0'
    // Give a sensible default when switching on from a zeroed/flat factor.
    else if (Number(factorInput.value) === 0)
      factorInput.value = typeSelect.value === 'exponential' ? '1.15' : '1'
    commit()
  })
  factorInput.addEventListener('change', commit)
  remove.addEventListener('click', () => {
    setCostOption(
      ctx,
      option,
      Object.fromEntries(Object.entries(current()).filter(([k]) => k !== key)),
    )
    ctx.onChange()
    rerender()
  })

  row.append(keySelect, amountInput, typeSelect, factorInput, remove)
  return row
}

/**
 * A `<select>` of the given currencies. If `value` isn't among them (e.g. a
 * cost referencing a since-removed resource), it's added as an option so the
 * existing value is preserved rather than silently dropped.
 */
function buildCurrencySelect(currencies: readonly Currency[], value: string): HTMLSelectElement {
  const select = el('select', 'ed-input')
  const known = currencies.some((c) => c.key === value)
  const options = known || value === '' ? currencies : [{ key: value, label: value }, ...currencies]
  for (const { key, label } of options) {
    const opt = el('option', undefined, label)
    opt.value = key
    if (key === value) opt.selected = true
    select.append(opt)
  }
  return select
}

function buildPurchaseLimitSection(ctx: InspectorContext, onLimitChange?: () => void): HTMLElement {
  const unlimited = el('input')
  unlimited.type = 'checkbox'
  unlimited.checked = ctx.node.purchaseLimit === null
  const number = el('input', 'ed-input')
  number.type = 'number'
  number.min = '1'
  number.value = String(ctx.node.purchaseLimit ?? 1)
  number.disabled = unlimited.checked

  const sync = (): void => {
    const limit = unlimited.checked ? null : Math.max(1, Number(number.value) || 1)
    ctx.node.purchaseLimit = limit
    number.disabled = unlimited.checked
    // A one-shot upgrade (limit 1) is only ever bought at level 0, so scaling is
    // inert. Normalize its cost to flat entries so we never persist — or ship —
    // dead scaling (the scale controls are also disabled while one-shot).
    if (limit === 1) {
      ctx.node.cost = ctx.node.cost.map((option) =>
        Object.fromEntries(
          Object.entries(option).map(([key, entry]) => [key, { baseCost: entry.baseCost }]),
        ),
      )
    }
    ctx.onChange()
    // Toggling one-shot (limit 1) enables/disables the cost scaling controls.
    onLimitChange?.()
  }
  unlimited.addEventListener('change', sync)
  number.addEventListener('change', sync)

  const control = el('div', 'ed-row')
  const unlimitedLabel = el('label', 'ed-checkbox')
  unlimitedLabel.append(unlimited, document.createTextNode(' unlimited'))
  control.append(number, unlimitedLabel)
  return field('Purchase limit', control)
}

function buildComingSoonField(ctx: InspectorContext): HTMLElement {
  const box = el('input')
  box.type = 'checkbox'
  box.checked = ctx.node.comingSoon === true
  box.addEventListener('change', () => {
    if (box.checked) ctx.node.comingSoon = true
    else delete ctx.node.comingSoon
    ctx.onChange()
  })
  const label = el('label', 'ed-checkbox')
  label.append(box, document.createTextNode(' coming soon (shown, not buyable)'))
  return field('Availability', label)
}

function buildStartOwnedField(ctx: InspectorContext): HTMLElement {
  const box = el('input')
  box.type = 'checkbox'
  box.checked = ctx.node.startOwned === true
  box.addEventListener('change', () => {
    if (box.checked) ctx.node.startOwned = true
    else delete ctx.node.startOwned
    ctx.onChange()
  })
  const label = el('label', 'ed-checkbox')
  label.append(box, document.createTextNode(' owned at round start'))
  return field('Start', label)
}

function buildPrerequisitesSection(ctx: InspectorContext): HTMLElement {
  const section = el('div', 'ed-section')
  section.append(el('h4', 'ed-section-title', 'Prerequisites'))

  const simple = asSimplePrereq(ctx.node.prerequisites)
  if (!simple) {
    section.append(buildPrereqJsonFallback(ctx))
    return section
  }

  const modeSelect = el('select', 'ed-input')
  for (const mode of ['all', 'any'] as const) {
    const opt = el('option', undefined, mode === 'all' ? 'all of' : 'any of')
    opt.value = mode
    if (mode === simple.mode) opt.selected = true
    modeSelect.append(opt)
  }
  const checklist = el('div', 'ed-checklist')

  const sync = (): void => {
    const items: SimplePrereqItem[] = []
    for (const row of checklist.querySelectorAll<HTMLDivElement>('.ed-prereq-row')) {
      const box = row.querySelector<HTMLInputElement>('input[type=checkbox]')!
      if (!box.checked) continue
      const level = row.querySelector<HTMLInputElement>('.ed-prereq-level')!
      let minLevel = Math.max(1, Math.floor(Number(level.value) || 1))
      // Clamp to the parent's purchase limit so we never author JSON the loader
      // would reject; reflect the clamp back into the field.
      const max = Number(level.max)
      if (Number.isFinite(max) && max >= 1) minLevel = Math.min(minLevel, max)
      if (String(minLevel) !== level.value) level.value = String(minLevel)
      items.push({ id: box.value, minLevel: minLevel > 1 ? minLevel : undefined })
    }
    // Seconds as a positive integer, as the loader requires; anything below 1
    // (or empty) means no time gate. Reflect the cleanup back into the field.
    const sec = Math.floor(Number(timeInput.value))
    const minGameSec = timeInput.value.trim() !== '' && sec >= 1 ? sec : undefined
    timeInput.value = minGameSec === undefined ? '' : String(minGameSec)
    syncTimePreview()
    ctx.node.prerequisites = fromSimplePrereq({
      mode: modeSelect.value as 'all' | 'any',
      items,
      hitByAttack: hitBox.checked,
      ...(minGameSec === undefined ? {} : { minGameSec }),
    })
    ctx.onChange()
  }
  modeSelect.addEventListener('change', sync)

  // The one `meta` gate the tree authors today: the node stays locked
  // until an enemy active strike has landed on the player.
  const hitBox = el('input')
  hitBox.type = 'checkbox'
  hitBox.checked = simple.hitByAttack
  hitBox.addEventListener('change', sync)
  const hitLabel = el('label', 'ed-checkbox')
  hitLabel.append(hitBox, document.createTextNode(' also requires being hit by an enemy attack'))

  // A time gate: the node stays locked until this much game time has passed
  // (paused time doesn't count). The preview shows how the game will read it.
  const timeInput = el('input', 'ed-input')
  timeInput.type = 'number'
  timeInput.min = '1'
  timeInput.step = '1'
  timeInput.placeholder = 'none'
  timeInput.title = 'Seconds of game time before the upgrade unlocks'
  timeInput.value = simple.minGameSec === undefined ? '' : String(simple.minGameSec)
  timeInput.addEventListener('change', sync)
  const timePreview = el('span', 'ed-hint')
  const syncTimePreview = (): void => {
    const sec = Number(timeInput.value)
    timePreview.textContent =
      timeInput.value !== '' && sec >= 1 ? `= ${formatGameDuration(sec)}` : ''
  }
  syncTimePreview()
  timeInput.addEventListener('input', syncTimePreview)
  const timeRow = el('div', 'ed-row')
  timeRow.append(timeInput, timePreview)

  // A prerequisite in another category would join two islands of the map, so
  // it's refused when the tree loads. Options from other categories
  // carry their category's name, and picking one shows a warning.
  const ownCategory = ctx.categoryById.get(ctx.node.id)
  const categoryName = new Map(ctx.categories.map((c) => [c.id, c.name]))
  const crossWarning = el(
    'p',
    'ed-error',
    'A prerequisite from another category: the game refuses to load this tree.',
  )
  const syncCrossWarning = (): void => {
    const crosses = [...checklist.querySelectorAll<HTMLInputElement>('input[type=checkbox]')].some(
      (box) => box.checked && ctx.categoryById.get(box.value) !== ownCategory,
    )
    crossWarning.hidden = !crosses
  }

  const selected = new Map(simple.items.map((i) => [i.id, i.minLevel ?? 1]))
  for (const id of ctx.allIds) {
    if (id === ctx.node.id) continue
    const row = el('div', 'ed-prereq-row ed-row')
    const item = el('label', 'ed-checklist-item')
    const box = el('input')
    box.type = 'checkbox'
    box.value = id
    box.checked = selected.has(id)
    const otherCategory = ctx.categoryById.get(id)
    const label =
      otherCategory === ownCategory
        ? ` ${id}`
        : ` ${id} (${categoryName.get(otherCategory ?? '') ?? otherCategory})`
    item.append(box, document.createTextNode(label))

    // Per-prerequisite minimum level. Capped at the target's purchase limit so
    // the form can't author a value the loader's validation would reject.
    const level = el('input', 'ed-input ed-prereq-level')
    level.type = 'number'
    level.min = '1'
    level.title = 'Minimum level'
    const limit = findNode(ctx.tree, id)?.purchaseLimit
    if (typeof limit === 'number') level.max = String(limit)
    level.value = String(selected.get(id) ?? 1)
    level.disabled = !box.checked

    box.addEventListener('change', () => {
      level.disabled = !box.checked
      syncCrossWarning()
      sync()
    })
    level.addEventListener('change', sync)

    row.append(item, level)
    checklist.append(row)
  }
  syncCrossWarning()

  section.append(
    field('Require', modeSelect),
    checklist,
    crossWarning,
    hitLabel,
    field('After (s)', timeRow),
  )
  return section
}

function buildPrereqJsonFallback(ctx: InspectorContext): HTMLElement {
  const wrap = el('div')
  wrap.append(el('p', 'ed-hint', 'Advanced prerequisite (nested or min-level) — edit as JSON.'))
  const textarea = el('textarea', 'ed-input ed-json')
  textarea.rows = 5
  textarea.value = JSON.stringify(ctx.node.prerequisites, null, 2)
  const error = el('p', 'ed-error')
  textarea.addEventListener('change', () => {
    try {
      ctx.node.prerequisites = JSON.parse(textarea.value) as Prereq
      error.textContent = ''
      ctx.onChange()
    } catch {
      error.textContent = 'Invalid JSON'
    }
  })
  wrap.append(textarea, error)
  return wrap
}

function buildFlavorSection(ctx: InspectorContext): HTMLElement {
  const section = el('div', 'ed-section')
  section.append(el('h4', 'ed-section-title', 'Flavor'))

  const current = nodeFlavor(ctx.tree, ctx.node.id)
  const nameInput = el('input', 'ed-input')
  nameInput.type = 'text'
  nameInput.value = current.name
  const iconInput = el('input', 'ed-input')
  iconInput.type = 'text'
  iconInput.value = current.icon
  const descriptionInput = el('textarea', 'ed-input ed-json')
  descriptionInput.rows = 3
  descriptionInput.value = current.description

  const sync = (): void => {
    setNodeFlavor(ctx.tree, ctx.node.id, {
      name: nameInput.value.trim() || ctx.node.id,
      icon: iconInput.value.trim() || current.icon,
      description: descriptionInput.value.trim(),
    })
    ctx.onChange()
  }

  nameInput.addEventListener('change', sync)
  iconInput.addEventListener('change', sync)
  descriptionInput.addEventListener('change', sync)

  section.append(
    field('Name', nameInput),
    field('Icon', iconInput),
    field('Description', descriptionInput),
  )
  return section
}

function buildChoiceSection(ctx: InspectorContext): HTMLElement {
  const section = el('div', 'ed-section')
  section.append(el('h4', 'ed-section-title', 'Choice group'))

  const groupInput = el('input', 'ed-input')
  groupInput.type = 'text'
  groupInput.placeholder = 'group id (optional)'
  groupInput.value = ctx.node.choiceGroup ?? ''
  const labelInput = el('input', 'ed-input')
  labelInput.type = 'text'
  labelInput.placeholder = 'label (optional)'
  labelInput.value = ctx.node.choiceLabel ?? ''

  const sync = (): void => {
    const group = groupInput.value.trim()
    const label = labelInput.value.trim()
    if (group) ctx.node.choiceGroup = group
    else delete ctx.node.choiceGroup
    if (label) ctx.node.choiceLabel = label
    else delete ctx.node.choiceLabel
    ctx.onChange()
  }
  groupInput.addEventListener('change', sync)
  labelInput.addEventListener('change', sync)

  section.append(field('Group', groupInput), field('Label', labelInput))
  return section
}

// ─── Entry point ─────────────────────────────────────────────────────

/** Render the inspector for the selected node into `container`. */
export function renderInspector(container: HTMLElement, ctx: InspectorContext): void {
  container.innerHTML = ''
  const cost = buildCostSection(ctx)
  container.append(
    buildIdSection(ctx),
    buildCategorySection(ctx),
    buildParentSection(ctx),
    cost.element,
    buildPurchaseLimitSection(ctx, cost.refresh),
    buildComingSoonField(ctx),
    buildStartOwnedField(ctx),
    buildPrerequisitesSection(ctx),
    buildEffectsSection({
      effectHost: 'upgrade',
      tree: ctx.tree,
      getEffects: () => ctx.node.effects ?? [],
      setEffects: (next) => {
        ctx.node.effects = next.length > 0 ? next : undefined
        ctx.onChange()
      },
    }),
    buildFlavorSection(ctx),
    buildChoiceSection(ctx),
  )
}

/** Render an empty-state placeholder when no node is selected. */
export function renderInspectorEmpty(container: HTMLElement): void {
  container.innerHTML = '<p class="ed-empty">Select a node to edit it.</p>'
}
