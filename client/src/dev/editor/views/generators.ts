/**
 * Generators section — an authoring table (left) beside a live preview (right)
 * showing how every generator renders in the in-game panel, as if all unlocked.
 *
 * The preview reuses the game's pure `renderGeneratorCardView` over a throwaway
 * `ModeDefinition` built from the working tree (the tree is never registered as a
 * mode, so the game's registry path can't be used). While the tree is mid-edit
 * and invalid, the preview shows the validation message instead — the same text
 * an export would surface.
 */

import {
  getGeneratorCost,
  getModeFlavor,
  toModeDefinition,
  type GeneratorDefinition,
} from '@game/shared'
import { renderGeneratorCardView } from '../../../ui/panels/generators-panel.js'
import {
  addGenerator,
  generatorReferences,
  listGenerators,
  listResources,
  removeGenerator,
  renameGenerator,
  setGeneratorField,
  setGeneratorFlavor,
  type GeneratorProducesRow,
  type GeneratorRow,
} from '../model.js'
import { addButton, numberInput, removeButton, renameInput, resourceSelect } from './controls.js'
import { el, labeled, labeledInput } from './dom.js'
import type { EditorContext, EditorView } from './types.js'

export function createGeneratorsView(): EditorView {
  let host: HTMLElement | null = null
  let ctx: EditorContext | null = null
  let preview: HTMLElement | null = null

  const renderPreview = (): void => {
    if (!preview || !ctx) return
    preview.innerHTML = ''
    let modeDef
    try {
      modeDef = toModeDefinition(ctx.tree)
    } catch (err) {
      preview.append(
        el(
          'div',
          'ed-preview-msg ed-preview-error',
          err instanceof Error ? err.message : 'Invalid tree',
        ),
      )
      return
    }
    if (modeDef.generators.length === 0) {
      preview.append(el('div', 'ed-preview-msg', 'No generators yet.'))
      return
    }
    const flavor = getModeFlavor(modeDef)
    const list = el('div', 'generator-list')
    list.innerHTML = modeDef.generators.map((def) => previewCard(def, flavor)).join('')
    preview.append(list)
  }

  const render = (): void => {
    if (!host || !ctx) return
    const c = ctx
    host.innerHTML = ''

    const root = el('div', 'ed-gen-root')

    // Left: authoring list.
    const left = el('div', 'ed-gen-edit')
    const toolbar = el('div', 'ed-form-toolbar')
    toolbar.append(
      addButton(
        c,
        '➕ Add generator',
        () => addGenerator(c.tree),
        (id) => `Added generator ${id}`,
        render,
      ),
    )
    left.append(toolbar)

    const list = el('div', 'ed-gen-list')
    for (const row of listGenerators(c.tree)) list.append(buildRow(c, row, render, renderPreview))
    left.append(list)

    // Right: live preview.
    const right = el('div', 'ed-gen-preview')
    right.append(el('h3', 'ed-gen-preview-title', 'Preview'))
    preview = el('div', 'ed-gen-preview-body')
    right.append(preview)

    root.append(left, right)
    host.append(root)
    renderPreview()
  }

  return {
    mount(h, c): void {
      host = h
      ctx = c
      render()
    },
    refresh: render,
    unmount(): void {
      if (host) host.innerHTML = ''
      host = null
      ctx = null
      preview = null
    },
  }
}

/** One preview card: zero owned, shown as affordable (an authoring preview). */
function previewCard(
  def: GeneratorDefinition,
  flavor: Parameters<typeof renderGeneratorCardView>[1],
): string {
  return renderGeneratorCardView(def, flavor, {
    owned: 0,
    nextCost: getGeneratorCost(def, 0),
    affordable: true,
    maxAffordable: 0,
    bulkCost: 0,
    sellRefund: 0,
    canSell: false,
    ...(def.limit !== undefined ? { limit: def.limit } : {}),
  })
}

function buildRow(
  ctx: EditorContext,
  row: GeneratorRow,
  render: () => void,
  renderPreview: () => void,
): HTMLElement {
  const tree = ctx.tree
  const card = el('div', 'ed-gen-card')

  // ── Header: id rename + remove ──
  const header = el('div', 'ed-gen-card-head')
  const idInput = renameInput(ctx, row.id, (next) => renameGenerator(tree, row.id, next), render)

  const removeBtn = removeButton(
    ctx,
    generatorReferences(tree, row.id),
    () => removeGenerator(tree, row.id),
    { removed: `Removed generator ${row.id}`, blocked: `Can't remove ${row.id}` },
    render,
  )
  header.append(labeled('ID', idInput), removeBtn)
  card.append(header)

  // ── Flavor: icon + name ──
  const iconInput = labeledInput('text', row.icon, 'ed-input ed-input-icon')
  const nameInput = labeledInput('text', row.name)
  const commitFlavor = (): void => {
    setGeneratorFlavor(tree, row.id, { name: nameInput.value, icon: iconInput.value })
    ctx.markDirty()
    renderPreview()
  }
  iconInput.addEventListener('input', commitFlavor)
  nameInput.addEventListener('input', commitFlavor)

  // ── Mechanics ──
  const baseCost = numberInput(
    ctx,
    row.baseCost,
    (n) => {
      setGeneratorField(tree, row.id, { baseCost: n })
    },
    { onDone: renderPreview },
  )

  const scaleFactor = numberInput(
    ctx,
    row.scaleFactor,
    (n) => {
      setGeneratorField(tree, row.id, { scaleFactor: n })
    },
    { step: '0.01', onDone: renderPreview },
  )
  scaleFactor.disabled = row.scaleType === 'flat'

  const scaleType = el('select', 'ed-input')
  const scaleOptions = [
    ['flat', 'Flat'],
    ['linear', 'Linear'],
    ['exponential', 'Exponential'],
  ] as const
  for (const [value, label] of scaleOptions) {
    const opt = el('option', undefined, label)
    opt.value = value
    if (value === row.scaleType) opt.selected = true
    scaleType.append(opt)
  }
  scaleType.addEventListener('change', () => {
    const value = scaleType.value as 'flat' | 'linear' | 'exponential'
    const enabled = value !== 'flat'
    scaleFactor.disabled = !enabled
    // Give a sensible default when switching on from a flat/zeroed factor.
    if (enabled && Number(scaleFactor.value) === 0)
      scaleFactor.value = value === 'exponential' ? '1.15' : '1'
    else if (!enabled) scaleFactor.value = '0'
    setGeneratorField(tree, row.id, {
      scaleType: value,
      scaleFactor: Number(scaleFactor.value) || 0,
    })
    ctx.markDirty()
    renderPreview()
  })

  const currency = resourceSelect(tree, row.costCurrency, (value) => {
    setGeneratorField(tree, row.id, { costCurrency: value })
    ctx.markDirty()
    renderPreview()
  })

  const produces = productionSelect(ctx, row, (value) => {
    setGeneratorField(tree, row.id, { produces: value })
    ctx.markDirty()
    render() // the rate's label follows the kind
  })

  const rate = numberInput(
    ctx,
    row.productionRate,
    (n) => {
      setGeneratorField(tree, row.id, { productionRate: n })
    },
    { step: '0.1', onDone: renderPreview },
  )

  // Blank = unlimited: a limit has no meaningful zero, so clearing the field
  // removes it rather than reading as 0 the way `numberInput` does.
  const limit = labeledInput('number', row.limit?.toString() ?? '', 'ed-input ed-input-num')
  limit.min = '1'
  limit.step = '1'
  limit.placeholder = '∞'
  let committed = limit.value
  limit.addEventListener('change', () => {
    const raw = limit.value.trim()
    const n = Number(raw)
    if (raw === '') {
      setGeneratorField(tree, row.id, { limit: null })
    } else if (Number.isInteger(n) && n > 0) {
      setGeneratorField(tree, row.id, { limit: n })
    } else {
      limit.value = committed
      return
    }
    committed = raw
    ctx.markDirty()
    renderPreview()
  })

  const fields = el('div', 'ed-gen-card-fields')
  fields.append(
    labeled('Icon', iconInput),
    labeled('Name', nameInput),
    labeled('Base cost', baseCost),
    labeled('Scaling', scaleType),
    labeled('Factor', scaleFactor),
    labeled('Cost currency', currency),
    labeled('Produces', produces),
    labeled(row.produces.kind === 'generator' ? 'Copies /s' : 'Rate /s', rate),
    labeled('Limit', limit),
  )
  card.append(fields)
  return card
}

/**
 * The "Produces" select: every resource, then every other generator — picking
 * one makes this a meta generator that produces its copies. Boot validation
 * (shown in the preview) rejects a loop of meta generators.
 */
function productionSelect(
  ctx: EditorContext,
  row: GeneratorRow,
  onChange: (value: GeneratorProducesRow) => void,
): HTMLSelectElement {
  const sel = el('select', 'ed-input')
  const add = (kind: GeneratorProducesRow['kind'], id: string, label: string): void => {
    const opt = el('option', undefined, label)
    opt.value = `${kind}:${id}`
    if (row.produces.kind === kind && row.produces.id === id) opt.selected = true
    sel.append(opt)
  }
  for (const r of listResources(ctx.tree))
    add('resource', r.key, `${r.icon} ${r.displayName} (${r.key})`)
  for (const g of listGenerators(ctx.tree)) {
    if (g.id !== row.id) add('generator', g.id, `${g.icon} ${g.name} copies (${g.id})`)
  }
  sel.addEventListener('change', () => {
    const [kind, ...rest] = sel.value.split(':')
    onChange({ kind: kind === 'generator' ? 'generator' : 'resource', id: rest.join(':') })
  })
  return sel
}
