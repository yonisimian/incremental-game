/**
 * Grant sections — the editor for what a perk hands out at round start or a
 * milestone at its claim: one section per kind (resources, generators,
 * upgrade levels), each a row per granted key plus an add button. Shared by the
 * perks and milestones views, which differ only in who holds the grant and
 * the section titles.
 */

import {
  addGrant,
  grantKeys,
  listGenerators,
  listResources,
  nodeFlavor,
  setGrant,
  setGrantKey,
  type GrantKind,
  type GrantOwner,
  type GrantRow,
} from '../model.js'
import { numberInput } from './controls.js'
import { el } from './dom.js'
import type { EditorContext } from './types.js'

const GRANT_KINDS: readonly { kind: GrantKind; noun: string; add: string }[] = [
  { kind: 'resources', noun: 'resources', add: '+ resource' },
  { kind: 'generators', noun: 'generators', add: '+ generator' },
  { kind: 'upgrades', noun: 'upgrades', add: '+ upgrade' },
]

/** Who holds the grant being edited, what it grants now, and how its sections are titled. */
export interface GrantTarget {
  readonly owner: GrantOwner
  readonly id: string
  readonly grants: Readonly<Record<GrantKind, readonly GrantRow[]>>
  /** The section title for a kind's noun, e.g. `Start with resources`. */
  readonly title: (noun: string) => string
}

/** One section per grant kind. */
export function buildGrantSections(
  ctx: EditorContext,
  target: GrantTarget,
  render: () => void,
): HTMLElement[] {
  return GRANT_KINDS.map((meta) => buildGrantSection(ctx, target, meta, render))
}

/** The grants of one kind: a row per granted key plus an add button. */
function buildGrantSection(
  ctx: EditorContext,
  target: GrantTarget,
  meta: (typeof GRANT_KINDS)[number],
  render: () => void,
): HTMLElement {
  const tree = ctx.tree
  const { kind } = meta
  const section = el('div', 'ed-section')
  section.append(el('h4', 'ed-section-title', target.title(meta.noun)))

  const granted = target.grants[kind]
  const taken = new Set(granted.map((g) => g.key))
  const rows = el('div', 'ed-rows')
  for (const grant of granted) rows.append(buildGrantRow(ctx, target, kind, grant, taken, render))

  const add = el('button', 'ed-btn', meta.add)
  add.type = 'button'
  add.disabled = taken.size >= grantKeys(tree, kind).length
  add.addEventListener('click', () => {
    const key = addGrant(tree, target.owner, target.id, kind)
    if (key === null) return
    ctx.markDirty()
    ctx.setStatus(`${target.id} now grants ${key}`)
    render()
  })

  section.append(rows, add)
  return section
}

/** One grant: what (a select excluding the owner's other grants) + how many + remove. */
function buildGrantRow(
  ctx: EditorContext,
  target: GrantTarget,
  kind: GrantKind,
  grant: GrantRow,
  taken: ReadonlySet<string>,
  render: () => void,
): HTMLElement {
  const tree = ctx.tree
  const { owner, id } = target
  const row = el('div', 'ed-attack-cost-row')

  const labels = grantLabels(ctx, kind)
  const select = el('select', 'ed-input')
  for (const key of grantKeys(tree, kind)) {
    if (key !== grant.key && taken.has(key)) continue
    const opt = el('option', undefined, labels.get(key) ?? key)
    opt.value = key
    if (key === grant.key) opt.selected = true
    select.append(opt)
  }
  select.addEventListener('change', () => {
    if (!setGrantKey(tree, owner, id, kind, grant.key, select.value)) return
    ctx.markDirty()
    render()
  })

  const amount = numberInput(
    ctx,
    grant.count,
    (n) => {
      if (n <= 0) return false
      setGrant(tree, owner, id, kind, grant.key, n)
    },
    { step: kind === 'resources' ? 'any' : '1', min: kind === 'resources' ? '0' : '1' },
  )

  const remove = el('button', 'ed-btn ed-btn-remove', '✕')
  remove.type = 'button'
  remove.title = `Stop granting ${grant.key}`
  remove.addEventListener('click', () => {
    setGrant(tree, owner, id, kind, grant.key, 0)
    ctx.markDirty()
    render()
  })

  row.append(select, amount, remove)
  return row
}

/** Display labels (icon + name + id) for the keys a grant of `kind` may name. */
export function grantLabels(ctx: EditorContext, kind: GrantKind): Map<string, string> {
  const tree = ctx.tree
  if (kind === 'resources')
    return new Map(listResources(tree).map((r) => [r.key, `${r.icon} ${r.displayName} (${r.key})`]))
  if (kind === 'generators')
    return new Map(listGenerators(tree).map((g) => [g.id, `${g.icon} ${g.name} (${g.id})`]))
  return new Map(
    grantKeys(tree, 'upgrades').map((id) => {
      const f = nodeFlavor(tree, id)
      return [id, `${f.icon} ${f.name} (${id})`]
    }),
  )
}
