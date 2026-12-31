/**
 * Milestones section — an authoring list for the mode's milestones: id,
 * primary-flavor display (icon · name · reward description), the condition a
 * player must meet (what kind, what it names, and the target), and the reward
 * effects a claim holds for the rest of the round. Effects reuse the shared
 * effects-editor limited to the `'milestone'` host.
 */

import {
  addMilestone,
  defaultMilestoneCondition,
  listGenerators,
  listMilestones,
  listResources,
  milestoneEffects,
  nodeFlavor,
  perkGrantKeys,
  removeMilestone,
  renameMilestone,
  setMilestoneCondition,
  setMilestoneEffects,
  setMilestoneFlavor,
  type MilestoneConditionMut,
  type MilestoneConditionType,
  type MilestoneRow,
} from '../model.js'
import { buildEffectsSection } from '../effects-editor.js'
import { addButton, numberInput, removeButton, renameInput } from './controls.js'
import { el, labeled, labeledInput } from './dom.js'
import type { EditorContext, EditorView } from './types.js'

const CONDITION_TYPES: readonly { type: MilestoneConditionType; label: string }[] = [
  { type: 'earned', label: 'Earn a resource' },
  { type: 'generators', label: 'Own generators' },
  { type: 'upgrades', label: 'Own upgrade levels' },
]

/** The value of the "what" select that means every generator or upgrade. */
const ANY = ''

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

  card.append(buildConditionSection(ctx, row, render))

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
  const { condition } = row
  const section = el('div', 'ed-section')
  section.append(el('h4', 'ed-section-title', 'Condition'))
  const line = el('div', 'ed-attack-cost-row')

  const commit = (next: MilestoneConditionMut): void => {
    setMilestoneCondition(tree, row.id, next)
    ctx.markDirty()
  }

  const typeSelect = el('select', 'ed-input')
  for (const { type, label } of CONDITION_TYPES) {
    const opt = el('option', undefined, label)
    opt.value = type
    if (type === condition.type) opt.selected = true
    typeSelect.append(opt)
  }
  typeSelect.addEventListener('change', () => {
    commit(defaultMilestoneCondition(tree, typeSelect.value as MilestoneConditionType))
    render()
  })

  const whatSelect = el('select', 'ed-input')
  if (condition.type !== 'earned') {
    const any = el(
      'option',
      undefined,
      condition.type === 'generators' ? 'any generator' : 'any upgrade',
    )
    any.value = ANY
    whatSelect.append(any)
  }
  const named =
    condition.type === 'earned'
      ? condition.resource
      : condition.type === 'generators'
        ? (condition.generator ?? ANY)
        : (condition.upgrade ?? ANY)
  for (const [key, label] of conditionTargets(ctx, condition.type)) {
    const opt = el('option', undefined, label)
    opt.value = key
    if (key === named) opt.selected = true
    whatSelect.append(opt)
  }
  whatSelect.addEventListener('change', () => {
    const key = whatSelect.value
    if (condition.type === 'earned') commit({ ...condition, resource: key })
    else if (condition.type === 'generators') {
      const { generator: _drop, ...rest } = condition
      commit(key === ANY ? rest : { ...rest, generator: key })
    } else {
      const { upgrade: _drop, ...rest } = condition
      commit(key === ANY ? rest : { ...rest, upgrade: key })
    }
    render()
  })

  const target = numberInput(
    ctx,
    condition.type === 'earned' ? condition.amount : condition.count,
    (n) => {
      if (!(n > 0)) return false
      if (condition.type === 'earned') commit({ ...condition, amount: n })
      else {
        if (!Number.isInteger(n)) return false
        commit({ ...condition, count: n })
      }
    },
    { step: condition.type === 'earned' ? 'any' : '1', min: '1', allowBlank: false },
  )

  line.append(typeSelect, whatSelect, target)
  section.append(line)
  return section
}

/** What a condition of `type` may name, as `[key, label]` (icon + name + id). */
function conditionTargets(ctx: EditorContext, type: MilestoneConditionType): [string, string][] {
  const tree = ctx.tree
  if (type === 'earned')
    return listResources(tree).map((r) => [r.key, `${r.icon} ${r.displayName} (${r.key})`])
  if (type === 'generators')
    return listGenerators(tree).map((g) => [g.id, `${g.icon} ${g.name} (${g.id})`])
  return perkGrantKeys(tree, 'upgrades').map((id) => {
    const f = nodeFlavor(tree, id)
    return [id, `${f.icon} ${f.name} (${id})`]
  })
}
