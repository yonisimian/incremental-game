/**
 * Milestones section — an authoring list for the mode's milestones: id,
 * primary-flavor display (icon · name · reward description), how it is won
 * (regular, race, or timed with its deadline), the condition a player must
 * meet (what kind, what it names, and the target), and the reward: what a
 * claim grants at once, and the effects it holds for the rest of the round.
 * Effects reuse the shared effects-editor limited to the `'milestone'` host.
 */

import { MILESTONE_CONDITION_TYPES } from '@game/shared'
import {
  addMilestone,
  listMilestones,
  milestoneEffects,
  removeMilestone,
  renameMilestone,
  setMilestoneCondition,
  setMilestoneDeadline,
  setMilestoneEffects,
  setMilestoneFlavor,
  setMilestoneType,
  type MilestoneConditionMut,
  type MilestoneRow,
  type MilestoneTypeMut,
} from '../model.js'
import { buildEffectsSection } from '../effects-editor.js'
import { addButton, numberInput, removeButton, renameInput } from './controls.js'
import { ALL_CONDITION_TYPES, buildConditionRow } from './condition.js'
import { buildGrantSections } from './grants.js'
import { el, labeled, labeledInput } from './dom.js'
import type { EditorContext, EditorView } from './types.js'

/** The condition kinds a milestone may ask for: the ones ordinary play never takes back. */
const MILESTONE_CONDITIONS = ALL_CONDITION_TYPES.filter((o) =>
  (MILESTONE_CONDITION_TYPES as readonly string[]).includes(o.type),
)

const MILESTONE_TYPES: readonly { type: MilestoneTypeMut; label: string }[] = [
  { type: 'regular', label: 'Regular — anyone may claim it' },
  { type: 'race', label: 'Race — first to meet it' },
  { type: 'timed', label: 'Timed — claim before a deadline' },
]

export function createMilestonesView(): EditorView {
  let host: HTMLElement | null = null
  let ctx: EditorContext | null = null

  const render = (): void => {
    if (!host || !ctx) return
    const c = ctx
    host.innerHTML = ''

    const root = el('div', 'ed-gen-root')
    const left = el('div', 'ed-gen-edit')

    const toolbar = el('div', 'ed-form-toolbar')
    toolbar.append(
      addButton(
        c,
        '➕ Add milestone',
        () => addMilestone(c.tree),
        (id) => `Added milestone ${id}`,
        render,
      ),
    )
    left.append(toolbar)

    const list = el('div', 'ed-gen-list')
    const milestones = listMilestones(c.tree)
    if (milestones.length === 0) {
      list.append(el('div', 'ed-preview-msg', 'No milestones yet.'))
    } else {
      for (const row of milestones) list.append(buildRow(c, row, render))
    }
    left.append(list)

    root.append(left)
    host.append(root)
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
    },
  }
}

function buildRow(ctx: EditorContext, row: MilestoneRow, render: () => void): HTMLElement {
  const tree = ctx.tree
  const card = el('div', 'ed-gen-card')

  // ── Header: id rename + remove ──
  const header = el('div', 'ed-gen-card-head')
  const idInput = renameInput(ctx, row.id, (next) => renameMilestone(tree, row.id, next), render)
  const removeBtn = removeButton(
    ctx,
    [],
    () => removeMilestone(tree, row.id),
    { removed: `Removed milestone ${row.id}`, blocked: `Can't remove ${row.id}` },
    render,
  )
  header.append(labeled('ID', idInput), removeBtn)
  card.append(header)

  // ── Flavor: icon + name + reward description ──
  const iconInput = labeledInput('text', row.icon, 'ed-input ed-input-icon')
  const nameInput = labeledInput('text', row.name)
  const descInput = labeledInput('text', row.description)
  const commitFlavor = (): void => {
    setMilestoneFlavor(tree, row.id, {
      name: nameInput.value,
      icon: iconInput.value,
      description: descInput.value,
    })
    ctx.markDirty()
  }
  iconInput.addEventListener('input', commitFlavor)
  nameInput.addEventListener('input', commitFlavor)
  descInput.addEventListener('input', commitFlavor)

  const fields = el('div', 'ed-gen-card-fields')
  fields.append(
    labeled('Icon', iconInput),
    labeled('Name', nameInput),
    labeled('Reward text', descInput),
  )
  card.append(fields)

  card.append(buildTypeSection(ctx, row, render))
  card.append(buildConditionSection(ctx, row, render))

  // ── Reward: holdings granted at the claim ──
  card.append(
    ...buildGrantSections(
      ctx,
      { owner: 'milestone', id: row.id, grants: row.grants, title: (noun) => `Grant ${noun}` },
      render,
    ),
  )

  // ── Reward: effects held from the claim on ──
  card.append(
    buildEffectsSection({
      effectHost: 'milestone',
      tree,
      getEffects: () => milestoneEffects(tree, row.id),
      setEffects: (next) => {
        setMilestoneEffects(tree, row.id, [...next])
        ctx.markDirty()
      },
    }),
  )

  return card
}

/** The condition: its kind, what it names (or every one), and the target number. */
function buildConditionSection(
  ctx: EditorContext,
  row: MilestoneRow,
  render: () => void,
): HTMLElement {
  const tree = ctx.tree
  const section = el('div', 'ed-section')
  section.append(
    el('h4', 'ed-section-title', 'Condition'),
    buildConditionRow(
      tree,
      row.condition,
      MILESTONE_CONDITIONS,
      (next) => {
        // Only milestone kinds are offered, so only those come back.
        setMilestoneCondition(tree, row.id, next as MilestoneConditionMut)
        ctx.markDirty()
      },
      render,
    ),
  )
  return section
}

/** How the milestone is won (regular, race or timed) and, when timed, its deadline. */
function buildTypeSection(ctx: EditorContext, row: MilestoneRow, render: () => void): HTMLElement {
  const tree = ctx.tree
  const section = el('div', 'ed-section')
  section.append(el('h4', 'ed-section-title', 'Type'))
  const line = el('div', 'ed-attack-cost-row')

  const typeSelect = el('select', 'ed-input')
  for (const { type, label } of MILESTONE_TYPES) {
    const opt = el('option', undefined, label)
    opt.value = type
    if (type === row.type) opt.selected = true
    typeSelect.append(opt)
  }
  typeSelect.addEventListener('change', () => {
    setMilestoneType(tree, row.id, typeSelect.value as MilestoneTypeMut)
    ctx.markDirty()
    render()
  })
  line.append(typeSelect)

  if (row.type === 'timed') {
    const deadline = numberInput(
      ctx,
      row.untilSec ?? 0,
      (n) => {
        if (!(n > 0)) return false
        setMilestoneDeadline(tree, row.id, n)
      },
      { step: 'any', min: '1', allowBlank: false },
    )
    line.append(labeled('Claim before (s)', deadline))
  }

  section.append(line)
  return section
}
