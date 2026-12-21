/**
 * Perks section — an authoring list for the mode's perks: id, primary-flavor
 * display (icon · name · description), the one-time grants a perk hands out at
 * round start (resources, generators, upgrade levels), and the effects it holds
 * for the whole round. Effects reuse the shared effects-editor limited to the
 * `'perk'` host, so the picker offers only the static economy effects a perk
 * may carry.
 *
 * How many perks a match offers, and how many each player keeps, is not here:
 * that is a match setting, set in the room lobby (see `shared/src/perk-pick.ts`).
 */

import {
  addPerk,
  addPerkGrant,
  listPerks,
  perkEffects,
  perkGrantKeys,
  removePerk,
  renamePerk,
  setPerkEffects,
  setPerkFlavor,
  setPerkGrant,
  setPerkGrantKey,
  listGenerators,
  listResources,
  nodeFlavor,
  type PerkGrantKind,
  type PerkGrantRow,
  type PerkRow,
} from '../model.js'
import { buildEffectsSection } from '../effects-editor.js'
import { addButton, numberInput, removeButton, renameInput } from './controls.js'
import { el, labeled, labeledInput } from './dom.js'
import type { EditorContext, EditorView } from './types.js'

export function createPerksView(): EditorView {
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
        '➕ Add perk',
        () => addPerk(c.tree),
        (id) => `Added perk ${id}`,
        render,
      ),
    )
    left.append(toolbar)

    const list = el('div', 'ed-gen-list')
    const perks = listPerks(c.tree)
    if (perks.length === 0) {
      list.append(el('div', 'ed-preview-msg', 'No perks yet.'))
    } else {
      for (const row of perks) list.append(buildRow(c, row, render))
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

function buildRow(ctx: EditorContext, row: PerkRow, render: () => void): HTMLElement {
  const tree = ctx.tree
  const card = el('div', 'ed-gen-card')

  // ── Header: id rename + remove ──
  const header = el('div', 'ed-gen-card-head')
  const idInput = renameInput(ctx, row.id, (next) => renamePerk(tree, row.id, next), render)
  const removeBtn = removeButton(
    ctx,
    [],
    () => removePerk(tree, row.id),
    { removed: `Removed perk ${row.id}`, blocked: `Can't remove ${row.id}` },
    render,
  )
  header.append(labeled('ID', idInput), removeBtn)
  card.append(header)

  // ── Flavor: icon + name + description ──
  const iconInput = labeledInput('text', row.icon, 'ed-input ed-input-icon')
  const nameInput = labeledInput('text', row.name)
  const descInput = labeledInput('text', row.description)
  const commitFlavor = (): void => {
    setPerkFlavor(tree, row.id, {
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
    labeled('Description', descInput),
  )
  card.append(fields)

  // ── Start grants: one section per kind ──
  for (const kind of GRANT_KINDS) card.append(buildGrantSection(ctx, row, kind.kind, render))

  // ── Effects held for the whole round ──
  card.append(
    buildEffectsSection({
      effectHost: 'perk',
      tree,
      getEffects: () => perkEffects(tree, row.id),
      setEffects: (next) => {
        setPerkEffects(tree, row.id, [...next])
        ctx.markDirty()
      },
    }),
  )

  return card
}

const GRANT_KINDS: readonly { kind: PerkGrantKind; title: string; add: string }[] = [
  { kind: 'resources', title: 'Start with resources', add: '+ resource' },
  { kind: 'generators', title: 'Start with generators', add: '+ generator' },
  { kind: 'upgrades', title: 'Start with upgrades', add: '+ upgrade' },
]

/** The grants of one kind: a row per granted key plus an add button. */
function buildGrantSection(
  ctx: EditorContext,
  perk: PerkRow,
  kind: PerkGrantKind,
  render: () => void,
): HTMLElement {
  const tree = ctx.tree
  const meta = GRANT_KINDS.find((k) => k.kind === kind)!
  const section = el('div', 'ed-section')
  section.append(el('h4', 'ed-section-title', meta.title))

  const granted = perk.grants[kind]
  const taken = new Set(granted.map((g) => g.key))
  const rows = el('div', 'ed-rows')
  for (const grant of granted) rows.append(buildGrantRow(ctx, perk.id, kind, grant, taken, render))

  const add = el('button', 'ed-btn', meta.add)
  add.type = 'button'
  add.disabled = taken.size >= perkGrantKeys(tree, kind).length
  add.addEventListener('click', () => {
    const key = addPerkGrant(tree, perk.id, kind)
    if (key === null) return
    ctx.markDirty()
    ctx.setStatus(`${perk.id} now grants ${key}`)
    render()
  })

  section.append(rows, add)
  return section
}

/** One grant: what (a select excluding the perk's other grants) + how many + remove. */
function buildGrantRow(
  ctx: EditorContext,
  perkId: string,
  kind: PerkGrantKind,
  grant: PerkGrantRow,
  taken: ReadonlySet<string>,
  render: () => void,
): HTMLElement {
  const tree = ctx.tree
  const row = el('div', 'ed-attack-cost-row')

  const labels = grantLabels(ctx, kind)
  const select = el('select', 'ed-input')
  for (const key of perkGrantKeys(tree, kind)) {
    if (key !== grant.key && taken.has(key)) continue
    const opt = el('option', undefined, labels.get(key) ?? key)
    opt.value = key
    if (key === grant.key) opt.selected = true
    select.append(opt)
  }
  select.addEventListener('change', () => {
    if (!setPerkGrantKey(tree, perkId, kind, grant.key, select.value)) return
    ctx.markDirty()
    render()
  })

  const amount = numberInput(
    ctx,
    grant.count,
    (n) => {
      if (n <= 0) return false
      setPerkGrant(tree, perkId, kind, grant.key, n)
    },
    { step: kind === 'resources' ? 'any' : '1', min: kind === 'resources' ? '0' : '1' },
  )

  const remove = el('button', 'ed-btn ed-btn-remove', '✕')
  remove.type = 'button'
  remove.title = `Stop granting ${grant.key}`
  remove.addEventListener('click', () => {
    setPerkGrant(tree, perkId, kind, grant.key, 0)
    ctx.markDirty()
    render()
  })

  row.append(select, amount, remove)
  return row
}

/** Display labels (icon + name + id) for the keys a grant of `kind` may name. */
function grantLabels(ctx: EditorContext, kind: PerkGrantKind): Map<string, string> {
  const tree = ctx.tree
  if (kind === 'resources')
    return new Map(listResources(tree).map((r) => [r.key, `${r.icon} ${r.displayName} (${r.key})`]))
  if (kind === 'generators')
    return new Map(listGenerators(tree).map((g) => [g.id, `${g.icon} ${g.name} (${g.id})`]))
  return new Map(
    perkGrantKeys(tree, 'upgrades').map((id) => {
      const f = nodeFlavor(tree, id)
      return [id, `${f.icon} ${f.name} (${id})`]
    }),
  )
}
