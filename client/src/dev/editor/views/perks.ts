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
  listPerks,
  perkEffects,
  removePerk,
  renamePerk,
  setPerkEffects,
  setPerkFlavor,
  type PerkRow,
} from '../model.js'
import { buildEffectsSection } from '../effects-editor.js'
import { addButton, removeButton, renameInput } from './controls.js'
import { buildGrantSections } from './grants.js'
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
  card.append(
    ...buildGrantSections(
      ctx,
      { owner: 'perk', id: row.id, grants: row.grants, title: (noun) => `Start with ${noun}` },
      render,
    ),
  )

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
