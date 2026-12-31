/**
 * Editor data model — a mutable working copy of a `TreeFile` plus pure helpers
 * for walking the nested authoring tree, resolving absolute node positions from
 * relative offsets, and looking nodes up by id.
 *
 * The editor mutates this working copy in place (zod-inferred arrays are
 * mutable); `io.ts` is the only boundary that validates it against the schema.
 */

import type { Condition, CostScope, TreeFile, TreeUpgradeNode } from '@game/shared'
import {
  ALL_GENERATORS_FIELD,
  CONDITIONAL_EFFECT,
  ALL_RESOURCES_FIELD,
  ENEMY_DATA_RATE_SUFFIX,
  enemyDataResourceKey,
  entityCostTargetKey,
  isEffectAllowedOn,
  isTimeEffectType,
  parsePurchaseTarget,
  renameSalesSourceEntity,
  salesSourceEntity,
} from '@game/shared'

/** A node's display-flavor entry, as stored in the mode flavor table. */
export type NodeFlavor = TreeFile['flavors'][number]['upgrades'][number]

/** Default icon for a freshly seeded flavor entry (matches the canvas default). */
const DEFAULT_FLAVOR_ICON = '❓'

/** Default icon for a freshly added resource. */
const DEFAULT_RESOURCE_ICON = '💎'

/** Default icon for a freshly added generator. */
const DEFAULT_GENERATOR_ICON = '🏭'

/**
 * Source-key prefix marking a `relativeModifier` source as a resource stockpile
 * (e.g. `resource:r0`). Mirrors the private constant in the shared
 * `addressable` module — kept in sync via the round-trip tests.
 */
const RESOURCE_SOURCE_PREFIX = 'resource:'

/** A node paired with its resolved absolute canvas position. */
export interface PositionedNode {
  readonly node: TreeUpgradeNode
  readonly x: number
  readonly y: number
  /** Absolute position of the layout parent (the origin for roots). */
  readonly parent: TreeUpgradeNode | null
  /** Id of the category the node sits in. */
  readonly category: string
}

/** Deep-clone a tree file so the editor can mutate without touching the source. */
export function cloneTree(tree: TreeFile): TreeFile {
  return structuredClone(tree)
}

/**
 * Typed accessor for a node's children. zod's recursive getter infers `children`
 * loosely (`Record<string, unknown>[]`), but parsed trees are validated, so the
 * narrowing to `TreeUpgradeNode[]` is sound.
 */
function childrenOf(node: TreeUpgradeNode): readonly TreeUpgradeNode[] {
  return (node.children ?? []) as unknown as readonly TreeUpgradeNode[]
}

/** Every category's top-level nodes, in file order. */
function rootsOf(tree: TreeFile): readonly TreeUpgradeNode[] {
  return tree.categories.flatMap((c) => c.upgrades)
}

/**
 * Walk every node depth-first, resolving each node's absolute position by
 * accumulating offsets (`abs = parentAbs + offset`; roots offset from origin).
 */
export function walkPositioned(tree: TreeFile): PositionedNode[] {
  const out: PositionedNode[] = []
  const visit = (
    nodes: readonly TreeUpgradeNode[],
    baseX: number,
    baseY: number,
    parent: TreeUpgradeNode | null,
    category: string,
  ): void => {
    for (const node of nodes) {
      const x = baseX + node.offset.x
      const y = baseY + node.offset.y
      out.push({ node, x, y, parent, category })
      const children = childrenOf(node)
      if (children.length > 0) visit(children, x, y, node, category)
    }
  }
  // Every category's roots offset from the same origin: positions are global.
  for (const c of tree.categories) visit(c.upgrades, 0, 0, null, c.id)
  return out
}

/** The id of the category a node sits in, or `null` if the id is unknown. */
export function categoryOf(tree: TreeFile, id: string): string | null {
  return walkPositioned(tree).find((p) => p.node.id === id)?.category ?? null
}

/** Find a node by id anywhere in the nested tree, or `null`. */
export function findNode(tree: TreeFile, id: string): TreeUpgradeNode | null {
  const stack = [...rootsOf(tree)]
  while (stack.length > 0) {
    const node = stack.pop()!
    if (node.id === id) return node
    stack.push(...childrenOf(node))
  }
  return null
}

/** Every node id in the tree (document order). */
export function collectIds(tree: TreeFile): string[] {
  return walkPositioned(tree).map((p) => p.node.id)
}

/** Absolute canvas position of a node, or `null` if the id is unknown. */
export function nodePosition(tree: TreeFile, id: string): { x: number; y: number } | null {
  const p = walkPositioned(tree).find((n) => n.node.id === id)
  return p ? { x: p.x, y: p.y } : null
}

/**
 * Move a node so its absolute position becomes (`absX`, `absY`), by adjusting
 * its offset relative to its layout parent. Children move with it (their offsets
 * are unchanged). No-op if the id is unknown.
 */
export function setNodePosition(tree: TreeFile, id: string, absX: number, absY: number): void {
  const target = walkPositioned(tree).find((p) => p.node.id === id)
  if (!target) return
  const parentX = target.x - target.node.offset.x
  const parentY = target.y - target.node.offset.y
  target.node.offset = { x: absX - parentX, y: absY - parentY }
}

/**
 * The set of upgrade ids referenced by a prerequisite expression. Used to draw
 * prerequisite edges on the canvas.
 */
export function prerequisiteRefs(node: TreeUpgradeNode): string[] {
  const refs: string[] = []
  const collect = (expr: TreeUpgradeNode['prerequisites']): void => {
    if (!expr) return
    if (expr.type === 'upgrade') {
      refs.push(expr.id)
      return
    }
    if (expr.type === 'meta') return // names no upgrade — nothing to draw
    for (const item of expr.items) collect(item)
  }
  collect(node.prerequisites)
  return refs
}

// ─── Mutation ────────────────────────────────────────────────────────

type Prereq = NonNullable<TreeUpgradeNode['prerequisites']>

/**
 * Set (or clear) a node's children. zod's recursive getter types `children`
 * loosely, so the write goes through a narrow cast; an empty array is removed
 * entirely to keep the serialized tree minimal (matches the authoring shape).
 */
function setChildren(node: TreeUpgradeNode, children: TreeUpgradeNode[]): void {
  const mutable = node as { children?: TreeUpgradeNode[] }
  if (children.length === 0) delete mutable.children
  else mutable.children = children
}

/** A fresh, minimal-but-valid node at the given offset. */
export function createNode(id: string, offset: { x: number; y: number }): TreeUpgradeNode {
  return { id, cost: [{}], purchaseLimit: 1, offset }
}

/** Generate an id not already used in the tree (`base`, then `base-2`, …). */
export function uniqueId(tree: TreeFile, base = 'node'): string {
  const existing = new Set(collectIds(tree))
  if (!existing.has(base)) return base
  let n = 2
  while (existing.has(`${base}-${n}`)) n++
  return `${base}-${n}`
}

/**
 * Append `node` as a child of `parentId`, or as a new root of `categoryId` (the
 * first category by default) when `parentId` is `null` (or the parent can't be
 * found). Mutates the tree in place. Also seeds a
 * default flavor entry for the node so the tree stays loadable (the runtime
 * requires every upgrade to have one); idempotent, so re-parenting won't
 * duplicate it.
 */
export function addNode(
  tree: TreeFile,
  parentId: string | null,
  node: TreeUpgradeNode,
  categoryId: string = tree.categories[0].id,
): void {
  ensureNodeFlavor(tree, node.id)
  const parent = parentId === null ? null : findNode(tree, parentId)
  if (!parent) {
    const category = tree.categories.find((c) => c.id === categoryId) ?? tree.categories[0]
    category.upgrades.push(node)
    return
  }
  setChildren(parent, [...childrenOf(parent), node])
}

// ─── Display flavor (the mode flavor table) ──────────────────────────
//
// Flavor lives solely in `flavors[].upgrades[]`; the runtime resolves names,
// icons, and descriptions only from there. The editor reads/writes the primary
// flavor (`flavors[0]`) and keeps every flavor's table in sync with the node set
// so the tree stays valid (`validateModeDefinition` forbids missing/orphaned
// entries in any flavor).

/** The primary flavor's editable upgrade table, or `[]` if the tree has none. */
function primaryFlavorUpgrades(tree: TreeFile): NodeFlavor[] {
  return tree.flavors[0]?.upgrades ?? []
}

/** The display flavor for `id`, or a default derived from the id when absent. */
export function nodeFlavor(tree: TreeFile, id: string): NodeFlavor {
  return (
    primaryFlavorUpgrades(tree).find((entry) => entry.id === id) ?? {
      id,
      name: id,
      icon: DEFAULT_FLAVOR_ICON,
      description: '',
    }
  )
}

/** Upsert the primary display flavor for `id`. Mutates the tree in place. */
export function setNodeFlavor(
  tree: TreeFile,
  id: string,
  values: { name: string; icon: string; description: string },
): void {
  const table = primaryFlavorUpgrades(tree)
  const existing = table.find((entry) => entry.id === id)
  if (existing) {
    existing.name = values.name
    existing.icon = values.icon
    existing.description = values.description
  } else {
    table.push({ id, ...values })
  }
}

/**
 * Rename a node's id, keeping the rest of the tree referentially valid: every
 * flavor entry and every prerequisite reference pointing at the old id is
 * rewritten in lockstep (the runtime rejects orphaned flavor entries and
 * dangling prerequisite references alike, so a bare `node.id =` would invalidate
 * the tree). Returns `true` when the rename is applied; fails without mutating
 * when the new id is blank, already in use, or the node is absent. An unchanged
 * id is a successful no-op.
 */
export function renameNode(tree: TreeFile, oldId: string, newId: string): boolean {
  if (oldId === newId) return true
  if (newId === '' || findNode(tree, newId)) return false
  const node = findNode(tree, oldId)
  if (!node) return false

  node.id = newId
  for (const flavor of tree.flavors) {
    const entry = flavor.upgrades.find((e) => e.id === oldId)
    if (entry) entry.id = newId
  }
  for (const { node: ref } of walkPositioned(tree)) {
    if (ref.prerequisites) ref.prerequisites = renamePrereqRef(ref.prerequisites, oldId, newId)
  }
  // A time clock is addressed by upgrade id too, so the `clock` param cascades
  // exactly like a prerequisite — left dangling it would stop the clock from ever
  // starting, and `validateModeDefinition` refuses to boot on it. So does an
  // `upgrade:<id>` key on a cost effect's `target`, or a pact mirror's or
  // `relativeModifier`'s `source`.
  for (const ref of allEffectRefs(tree)) {
    if (isTimeEffectType(ref.type) && ref.clock === oldId) ref.clock = newId
    renameEntityKey(ref, 'upgrade', oldId, newId)
  }
  renameGrantKey(tree, 'upgrades', oldId, newId)
  renameConditionKey(tree, 'upgrade', oldId, newId)
  return true
}

/** Ensure every flavor has an entry for `id` (default when missing). No-op if present. */
function ensureNodeFlavor(tree: TreeFile, id: string): void {
  for (const flavor of tree.flavors) {
    if (!flavor.upgrades.some((entry) => entry.id === id)) {
      flavor.upgrades.push({ id, name: id, icon: DEFAULT_FLAVOR_ICON, description: '' })
    }
  }
}

/** Drop flavor entries for any of `removed` from every flavor. */
function pruneFlavors(tree: TreeFile, removed: ReadonlySet<string>): void {
  for (const flavor of tree.flavors) {
    flavor.upgrades = flavor.upgrades.filter((entry) => !removed.has(entry.id))
  }
}

/** All ids in the subtree rooted at `node` (the node itself plus descendants). */
function subtreeIds(node: TreeUpgradeNode): string[] {
  const ids = [node.id]
  for (const child of childrenOf(node)) ids.push(...subtreeIds(child))
  return ids
}

/** Drop references to any removed id from a prerequisite expression. */
function prunePrereq(expr: Prereq, removed: ReadonlySet<string>): Prereq | undefined {
  if (expr.type === 'upgrade') return removed.has(expr.id) ? undefined : expr
  if (expr.type === 'meta') return expr // references no node, so nothing to prune
  const items = expr.items
    .map((item) => prunePrereq(item, removed))
    .filter((item): item is Prereq => item !== undefined)
  if (items.length === 0) return undefined
  return { type: expr.type, items }
}

/** Rewrite every reference to `oldId` as `newId` within a prerequisite expression. */
function renamePrereqRef(expr: Prereq, oldId: string, newId: string): Prereq {
  if (expr.type === 'upgrade') return expr.id === oldId ? { ...expr, id: newId } : expr
  if (expr.type === 'meta') return expr
  return { type: expr.type, items: expr.items.map((item) => renamePrereqRef(item, oldId, newId)) }
}

/**
 * Strip references to any of `removed` across the whole tree: prerequisite
 * expressions, plus the effects that address an upgrade by id — a time clock's
 * `clock`, and an `upgrade:<id>` key on a cost effect's `target` or a pact
 * mirror's `source`. A ref left pointing at a gone upgrade would refuse to
 * boot, and there is nothing sensible to re-point it at, so the whole ref goes.
 */
function pruneReferences(tree: TreeFile, removed: ReadonlySet<string>): void {
  for (const { node } of walkPositioned(tree)) {
    if (node.prerequisites) {
      const pruned = prunePrereq(node.prerequisites, removed)
      if (pruned) node.prerequisites = pruned
      else delete (node as { prerequisites?: Prereq }).prerequisites
    }
  }
  pruneDanglingUpgradeRefs(tree, removed)
}

/** Drop every effect ref that names a gone upgrade (by clock or by entity key). */
function pruneDanglingUpgradeRefs(tree: TreeFile, removed: ReadonlySet<string>): void {
  const dangling = (ref: EffectRefMut): boolean => {
    if (isTimeEffectType(ref.type) && typeof ref.clock === 'string' && removed.has(ref.clock))
      return true
    const entity = namedEntity(ref)
    return entity?.scope === 'upgrade' && removed.has(entity.id)
  }

  // Pruned in place, a conditional's branches included; a conditional left
  // with no `then` effect goes too, since the runtime refuses one.
  const prune = (list: EffectRefMut[]): void => {
    for (const ref of list) {
      const conditional = asConditional(ref)
      if (!conditional) continue
      prune(conditional.then)
      if (conditional.otherwise) prune(conditional.otherwise)
    }
    const kept = list.filter((ref) => !dangling(ref) && asConditional(ref)?.then.length !== 0)
    list.splice(0, list.length, ...kept)
  }
  for (const list of allEffectLists(tree)) prune(list)
}

/**
 * Remove the node with `id` (and its whole subtree) from the tree, then strip
 * any prerequisite or time-clock references to the removed ids so the result
 * stays valid.
 * Returns the removed ids, or `[]` if nothing matched.
 */
export function removeNode(tree: TreeFile, id: string): string[] {
  let removed: string[] = []

  const removeFrom = (list: TreeUpgradeNode[]): boolean => {
    const idx = list.findIndex((n) => n.id === id)
    if (idx >= 0) {
      removed = subtreeIds(list[idx])
      list.splice(idx, 1)
      return true
    }
    for (const node of list) {
      const kids = [...childrenOf(node)]
      if (kids.length > 0 && removeFrom(kids)) {
        setChildren(node, kids)
        return true
      }
    }
    return false
  }
  tree.categories.some((c) => removeFrom(c.upgrades))
  if (removed.length > 0) {
    const removedSet = new Set(removed)
    pruneFlavors(tree, removedSet)
    pruneReferences(tree, removedSet)
    for (const perk of tree.perks)
      for (const id of removed) setGrant(tree, 'perk', perk.id, 'upgrades', id, 0)
    for (const m of tree.milestones)
      for (const id of removed) setGrant(tree, 'milestone', m.id, 'upgrades', id, 0)
    // A condition on a removed upgrade falls back to counting every upgrade's levels.
    for (const { condition } of allConditions(tree)) {
      if ('upgrade' in condition && condition.upgrade && removedSet.has(condition.upgrade))
        delete condition.upgrade
    }
  }
  return removed
}

/** The id of a node's layout parent, or `null` if it's a root (or unknown). */
export function parentOf(tree: TreeFile, id: string): string | null {
  const p = walkPositioned(tree).find((n) => n.node.id === id)
  return p?.parent?.id ?? null
}

/** Every id in the subtree rooted at `id` (inclusive), or `[]` if unknown. */
export function subtreeIdsOf(tree: TreeFile, id: string): string[] {
  const node = findNode(tree, id)
  return node ? subtreeIds(node) : []
}

/** Detach `id` from wherever it sits and return its node, or `null` if absent. */
function detachNode(tree: TreeFile, id: string): TreeUpgradeNode | null {
  let found: TreeUpgradeNode | null = null
  const removeFrom = (list: TreeUpgradeNode[]): boolean => {
    const idx = list.findIndex((n) => n.id === id)
    if (idx >= 0) {
      found = list[idx]
      list.splice(idx, 1)
      return true
    }
    for (const node of list) {
      const kids = [...childrenOf(node)]
      if (kids.length > 0 && removeFrom(kids)) {
        setChildren(node, kids)
        return true
      }
    }
    return false
  }
  tree.categories.some((c) => removeFrom(c.upgrades))
  return found
}

/**
 * Re-parent `id` under `newParentId` (or make it a root when `null`), preserving
 * the node's absolute canvas position by recomputing its offset — so its whole
 * subtree stays put visually but now drags with the new parent. No-op (returns
 * `false`) when the id is unknown, the parent is unchanged, or the move would
 * create a cycle (the new parent is the node itself or one of its descendants).
 */
export function reparentNode(tree: TreeFile, id: string, newParentId: string | null): boolean {
  if (id === newParentId) return false
  if (parentOf(tree, id) === newParentId) return false
  // A parent in another category would move the node there; that's moveToCategory's job.
  if (newParentId !== null && categoryOf(tree, newParentId) !== categoryOf(tree, id)) return false
  const node = findNode(tree, id)
  if (!node) return false
  if (newParentId !== null && subtreeIds(node).includes(newParentId)) return false

  const abs = nodePosition(tree, id)
  if (!abs) return false
  // A node made a root stays in its own category.
  const category = categoryOf(tree, id) ?? undefined

  detachNode(tree, id)

  // Keep the absolute position fixed: offset = abs − parentAbs (origin for roots).
  const base =
    newParentId === null ? { x: 0, y: 0 } : (nodePosition(tree, newParentId) ?? { x: 0, y: 0 })
  node.offset = { x: abs.x - base.x, y: abs.y - base.y }
  addNode(tree, newParentId, node, category)
  return true
}

// ─── Categories ──────────────────────────────────────────────────────
//
// Categories group the top-level nodes; their names, icons and colors live in
// every flavor's `categories` table, kept in sync with the mechanics list so the
// tree stays loadable (the runtime rejects a missing or orphaned entry). Array
// order is the order the editor's arrows step through.

/** An editable category row: id + primary-flavor display data + how many nodes it holds. */
export interface CategoryRow {
  readonly id: string
  readonly name: string
  readonly icon: string
  readonly color: string
  readonly size: number
}

/** The icon a new category starts with. */
export const DEFAULT_CATEGORY_ICON = '📁'

/** The color a new category starts with: a neutral gray. */
const DEFAULT_CATEGORY_COLOR = '#94a3b8'

/** Every category in order, named from the primary flavor. */
export function listCategories(tree: TreeFile): CategoryRow[] {
  const flavor = new Map((tree.flavors[0]?.categories ?? []).map((c) => [c.id, c]))
  const sizes = new Map<string, number>()
  for (const p of walkPositioned(tree)) sizes.set(p.category, (sizes.get(p.category) ?? 0) + 1)
  return tree.categories.map((c) => ({
    id: c.id,
    name: flavor.get(c.id)?.name ?? c.id,
    icon: flavor.get(c.id)?.icon ?? DEFAULT_CATEGORY_ICON,
    color: flavor.get(c.id)?.color ?? DEFAULT_CATEGORY_COLOR,
    size: sizes.get(c.id) ?? 0,
  }))
}

/** Append an empty category (next free `cN` id, named after it) and return its id. */
export function addCategory(tree: TreeFile): string {
  const taken = new Set(tree.categories.map((c) => c.id))
  let n = tree.categories.length
  while (taken.has(`c${n}`)) n++
  const id = `c${n}`
  tree.categories.push({ id, upgrades: [] })
  for (const flavor of tree.flavors) flavor.categories.push(newCategoryFlavor(id))
  return id
}

/** Rename a category in every flavor. */
export function renameCategory(tree: TreeFile, id: string, name: string): void {
  for (const flavor of tree.flavors) categoryFlavor(flavor, id).name = name
}

/** Set a category's icon in every flavor. */
export function setCategoryIcon(tree: TreeFile, id: string, icon: string): void {
  for (const flavor of tree.flavors) categoryFlavor(flavor, id).icon = icon
}

/** Set a category's color in every flavor. */
export function setCategoryColor(tree: TreeFile, id: string, color: string): void {
  for (const flavor of tree.flavors) categoryFlavor(flavor, id).color = color
}

type CategoryFlavorEntry = TreeFile['flavors'][number]['categories'][number]

function newCategoryFlavor(id: string): CategoryFlavorEntry {
  return { id, name: id, icon: DEFAULT_CATEGORY_ICON, color: DEFAULT_CATEGORY_COLOR }
}

/** A flavor's entry for category `id`, added with defaults when it's missing. */
function categoryFlavor(flavor: TreeFile['flavors'][number], id: string): CategoryFlavorEntry {
  let entry = flavor.categories.find((c) => c.id === id)
  if (!entry) {
    entry = newCategoryFlavor(id)
    flavor.categories.push(entry)
  }
  return entry
}

/**
 * Move every node of category `id` by (`dx`, `dy`). Only its roots' offsets
 * change, so the island moves as one block and keeps its shape.
 */
export function shiftCategory(tree: TreeFile, id: string, dx: number, dy: number): void {
  for (const root of tree.categories.find((c) => c.id === id)?.upgrades ?? []) {
    root.offset = { x: root.offset.x + dx, y: root.offset.y + dy }
  }
}

/** Delete an empty category. Blocked while it holds nodes, or when it's the last one. */
export function removeCategory(tree: TreeFile, id: string): MutationResult {
  const category = tree.categories.find((c) => c.id === id)
  if (!category) return { ok: false, reason: `No category '${id}'` }
  if (category.upgrades.length > 0) return { ok: false, reason: 'Move or delete its nodes first' }
  if (tree.categories.length === 1) return { ok: false, reason: 'A tree needs one category' }
  for (const ref of allEffectRefs(tree)) {
    if (ref.type === 'upgradeCost' && ref.category === id)
      return { ok: false, reason: 'An upgradeCost effect discounts it' }
  }
  tree.categories = tree.categories.filter((c) => c.id !== id)
  for (const flavor of tree.flavors) {
    flavor.categories = flavor.categories.filter((c) => c.id !== id)
  }
  return { ok: true }
}

/**
 * Move a node, with its subtree, to the top level of another category. Its
 * absolute position is kept (a root's offset is from the origin, which every
 * category shares). Refused when a prerequisite would then cross categories,
 * which the game rejects on load.
 */
export function moveToCategory(tree: TreeFile, nodeId: string, categoryId: string): MutationResult {
  if (!tree.categories.some((c) => c.id === categoryId)) {
    return { ok: false, reason: `No category '${categoryId}'` }
  }
  const positioned = walkPositioned(tree)
  const from = positioned.find((p) => p.node.id === nodeId)
  if (!from) return { ok: false, reason: `No node '${nodeId}'` }
  if (from.category === categoryId) return { ok: false, reason: `${nodeId} is in ${categoryId}` }

  const moving = new Set(subtreeIds(from.node))
  const after = new Map(
    positioned.map((p) => [p.node.id, moving.has(p.node.id) ? categoryId : p.category]),
  )
  const broken = positioned.flatMap((p) =>
    prerequisiteRefs(p.node)
      .filter(
        (req) =>
          (moving.has(p.node.id) || moving.has(req)) &&
          after.has(req) &&
          after.get(req) !== after.get(p.node.id),
      )
      .map((req) => `${p.node.id} requires ${req}`),
  )
  if (broken.length > 0) {
    return { ok: false, reason: `Prerequisites would cross categories: ${broken.join(', ')}` }
  }

  detachNode(tree, nodeId)
  from.node.offset = { x: from.x, y: from.y }
  addNode(tree, null, from.node, categoryId)
  return { ok: true }
}

// ─── Resources + generators ──────────────────────────────────────────
//
// Resources, generators, upgrades, effects, and flavor all cross-reference each
// other. These helpers keep the working tree referentially valid
// continuously: rename rewrites every reference, and delete is *blocked* (with a
// human reason) while anything still points at the id, so the tree never needs a
// repair pass. `io.ts`'s `assertLoadable` remains the final guard at export.

/** A successful mutation, or a blocked one with a human-readable reason. */
export type MutationResult = { ok: true } | { ok: false; reason: string }

/** An editable resource row: stable key + primary-flavor display + initial amount. */
export interface ResourceRow {
  readonly key: string
  readonly displayName: string
  readonly icon: string
  readonly className?: string
  readonly initial: number
  readonly isScore: boolean
}

/** An editable generator row: mechanics + primary-flavor display, flattened. */
export interface GeneratorRow {
  readonly id: string
  readonly name: string
  readonly icon: string
  readonly baseCost: number
  readonly scaleType: 'flat' | 'linear' | 'exponential'
  readonly scaleFactor: number
  readonly costCurrency: string
  readonly productionResource: string
  readonly productionRate: number
  /** The most copies a player may hold; absent = unlimited. */
  readonly limit?: number
}

/** A mutable effect ref (the file's loose `{ type, …params }` shape). */
type EffectRefMut = { type: string } & Record<string, unknown>

/**
 * Every effect ref in the tree, mutable in place: the mode-level
 * `tree.startingEffects`, every upgrade's `effects`, every attack's `effects`,
 * every pact's `effects`, every perk's `effects` **and** every milestone's
 * reward `effects`. All six are validated by the runtime, so a
 * cascade that misses any location would let an export fail (e.g. an attack's
 * `enemyProductionModifier.field` or a pact's `mirrorStatModifier.source` left
 * dangling after a resource rename).
 */
function* allEffectRefs(tree: TreeFile): Generator<EffectRefMut> {
  for (const list of allEffectLists(tree)) yield* withBranchRefs(list)
}

/** Every effect list in the tree (see {@link allEffectRefs}), top level only. */
function* allEffectLists(tree: TreeFile): Generator<EffectRefMut[]> {
  yield tree.startingEffects
  for (const { node } of walkPositioned(tree)) if (node.effects) yield node.effects
  for (const attack of tree.attacks) if (attack.effects) yield attack.effects
  for (const pact of tree.pacts) if (pact.effects) yield pact.effects
  for (const perk of tree.perks) if (perk.effects) yield perk.effects
  for (const milestone of tree.milestones) yield milestone.reward.effects
}

/**
 * Each ref of `list`, each conditional followed by its branch effects: a
 * branch effect names resources, generators and upgrades like any other, so
 * every cascade that walks refs reaches it too.
 */
function* withBranchRefs(list: readonly EffectRefMut[]): Generator<EffectRefMut> {
  for (const ref of list) {
    yield ref
    const conditional = asConditional(ref)
    if (!conditional) continue
    yield* conditional.then
    yield* conditional.otherwise ?? []
  }
}

// ─── Conditions ──────────────────────────────────────────────────────

/** `T` with its fields writable, kept a union per member. */
type Mutable<T> = T extends unknown ? { -readonly [K in keyof T]: T[K] } : never

/** A condition as the editor edits it (a milestone's, or a conditional effect's). */
export type ConditionMut = Mutable<Condition>

/** A conditional effect ref, typed: the tree file holds its parts as loose params. */
export interface ConditionalMut extends EffectRefMut {
  condition: ConditionMut
  then: EffectRefMut[]
  otherwise?: EffectRefMut[]
}

/** `ref` as a conditional effect, or `null` for any other effect. */
export function asConditional(ref: EffectRefMut): ConditionalMut | null {
  return ref.type === CONDITIONAL_EFFECT ? (ref as ConditionalMut) : null
}

/** A fresh condition of `type`: the first thing it can name (or every one), at a target of 1. */
export function defaultCondition(tree: TreeFile, type: ConditionMut['type']): ConditionMut {
  switch (type) {
    case 'earned':
    case 'holding':
    case 'production':
      return { type, resource: tree.scoreResource, amount: 1 }
    case 'peakCps':
      return { type, amount: 1 }
    default:
      return { type, count: 1 }
  }
}

/**
 * Every condition in the tree, mutable in place, labelled for a reference
 * list: each milestone's, and each conditional effect's.
 */
function* allConditions(tree: TreeFile): Generator<{ where: string; condition: ConditionMut }> {
  for (const m of tree.milestones) yield { where: `milestone '${m.id}'`, condition: m.condition }
  for (const ref of allEffectRefs(tree)) {
    const conditional = asConditional(ref)
    if (conditional) yield { where: 'a conditional effect', condition: conditional.condition }
  }
}

/** The resource, generator or upgrade a condition names, by kind (absent when none). */
function conditionKey(
  condition: ConditionMut,
  kind: 'resource' | 'generator' | 'upgrade',
): string | undefined {
  if (kind === 'resource') return 'resource' in condition ? condition.resource : undefined
  if (kind === 'generator') return 'generator' in condition ? condition.generator : undefined
  return 'upgrade' in condition ? condition.upgrade : undefined
}

/** Where `key` (a resource, generator or upgrade) is named by a condition, for a reference list. */
function conditionReferences(
  tree: TreeFile,
  kind: 'resource' | 'generator' | 'upgrade',
  key: string,
): string[] {
  const refs: string[] = []
  for (const { where, condition } of allConditions(tree))
    if (conditionKey(condition, kind) === key) refs.push(`${where} condition`)
  return refs
}

/** Follow a resource / generator / upgrade rename into every condition. */
function renameConditionKey(
  tree: TreeFile,
  kind: 'resource' | 'generator' | 'upgrade',
  oldKey: string,
  newKey: string,
): void {
  for (const { condition } of allConditions(tree)) {
    if (conditionKey(condition, kind) !== oldKey) continue
    if (kind === 'resource' && 'resource' in condition) condition.resource = newKey
    if (kind === 'generator' && 'generator' in condition) condition.generator = newKey
    if (kind === 'upgrade' && 'upgrade' in condition) condition.upgrade = newKey
  }
}

/**
 * The param through which `ref` may name one upgrade or generator by a
 * namespaced key (`upgrade:<id>` / `generator:<id>`): the cost effects'
 * `target` (an attack's inflation, a pact's mirrored discount), and the
 * `source` of a pact mirror or a `relativeModifier`. `null` for every other
 * effect.
 */
function entityKeyParam(ref: EffectRefMut): 'target' | 'source' | null {
  if (ref.type === 'enemyCostModifier' || ref.type === 'mirrorCostModifier') return 'target'
  if (ref.type === 'mirrorStatModifier' || ref.type === 'relativeModifier') return 'source'
  return null
}

/** The single entity `ref` names through a namespaced key, if any (a whole-scope key names none). */
function namedEntity(
  ref: EffectRefMut,
): { param: 'target' | 'source'; scope: CostScope; id: string } | null {
  const param = entityKeyParam(ref)
  if (!param) return null
  const value = ref[param]
  if (typeof value !== 'string') return null
  const parsed = parsePurchaseTarget(value)
  if (parsed?.length !== 1 || parsed[0].id === undefined) return null
  return { param, scope: parsed[0].scope, id: parsed[0].id }
}

/** Whether `ref` names entity `id` of `scope` through a namespaced key; the naming param if so. */
function entityKeyNaming(
  ref: EffectRefMut,
  scope: CostScope,
  id: string,
): 'target' | 'source' | null {
  const entity = namedEntity(ref)
  if (entity?.scope !== scope || entity.id !== id) return null
  return entity.param
}

/** Rewrite `ref`'s namespaced entity key from `oldId` to `newId` within `scope`, if it names it. */
function renameEntityKey(ref: EffectRefMut, scope: CostScope, oldId: string, newId: string): void {
  const param = entityKeyNaming(ref, scope, oldId)
  if (param) ref[param] = entityCostTargetKey(scope, newId)
}

/** Human label for an effect ref that names `id` through a namespaced key, or `null`. */
function entityKeyReference(ref: EffectRefMut, scope: CostScope, id: string): string | null {
  const param = entityKeyNaming(ref, scope, id)
  return param ? `a ${ref.type} ${param}` : null
}

/**
 * Whether `ref` targets production field `field` through a plain `field` param —
 * `baseModifier` and a time clock's `timeScaledModifier` payout, which share the
 * one production catalog (`addressableTargets`). `relativeModifier` also has a
 * `field`, but it carries a `source` alongside it and so is handled separately at
 * each call site.
 */
function targetsProductionField(ref: EffectRefMut, field: string): boolean {
  return (
    (ref.type === 'baseModifier' ||
      ref.type === 'timeScaledModifier' ||
      ref.type === 'sellSurge') &&
    ref.field === field
  )
}

/** The `highlight` meta value (a resource key) if set, else `undefined`. */
function highlightKey(tree: TreeFile): string | undefined {
  const h = tree.initialMeta.highlight
  return typeof h === 'string' ? h : undefined
}

// ─── Resources ───────────────────────────────────────────────────────

/** The next free `rN` resource key. */
function uniqueResourceKey(tree: TreeFile): string {
  const used = new Set(tree.resources)
  let n = 0
  while (used.has(`r${n}`)) n++
  return `r${n}`
}

/** Resource rows for the editor (primary flavor joined, in declaration order). */
export function listResources(tree: TreeFile): ResourceRow[] {
  const flavor = new Map((tree.flavors[0]?.resources ?? []).map((r) => [r.key, r]))
  return tree.resources.map((key) => {
    const f = flavor.get(key)
    const initial = tree.initialResources[key]
    return {
      key,
      displayName: f?.displayName ?? key,
      icon: f?.icon ?? DEFAULT_RESOURCE_ICON,
      ...(f?.className ? { className: f.className } : {}),
      initial: typeof initial === 'number' ? initial : 0,
      isScore: tree.scoreResource === key,
    }
  })
}

/**
 * Append a new resource: a unique `rN` key, a zero starting amount, and a default
 * flavor entry in **every** flavor (the runtime requires matching keys across
 * flavors). Returns the new key.
 */
export function addResource(tree: TreeFile): string {
  const key = uniqueResourceKey(tree)
  tree.resources.push(key)
  tree.initialResources[key] = 0
  for (const f of tree.flavors) {
    f.resources.push({ key, displayName: key, icon: DEFAULT_RESOURCE_ICON })
  }
  return key
}

/**
 * The human-readable references that pin resource `key` in place (and thus block
 * deletion): the only-resource and score-resource invariants, generator cost +
 * production, the `highlight` meta, upgrade costs, and effect refs (mode-level,
 * per-upgrade, and per-attack). Owned data that cascades on delete (initial
 * amount, flavor entries) is deliberately excluded.
 */
export function resourceReferences(tree: TreeFile, key: string): string[] {
  const refs: string[] = []
  if (tree.resources.length <= 1) refs.push('the only resource')
  if (tree.scoreResource === key) refs.push('the score resource')
  for (const g of tree.generators) {
    if (key in g.cost) refs.push(`generator '${g.id}' cost`)
    if (g.production.resource === key) refs.push(`generator '${g.id}' production`)
  }
  if (highlightKey(tree) === key) refs.push('the highlight meta')
  for (const { node } of walkPositioned(tree)) {
    if (node.cost.some((option) => key in option)) refs.push(`upgrade '${node.id}' cost`)
  }
  for (const a of tree.attacks) {
    if (a.prepareCost && key in a.prepareCost) refs.push(`attack '${a.id}' prepare cost`)
  }
  for (const p of tree.pacts) {
    if (p.activationCost && key in p.activationCost) refs.push(`pact '${p.id}' activation cost`)
  }
  for (const p of tree.perks) {
    if (p.start?.resources && key in p.start.resources) refs.push(`perk '${p.id}' start`)
  }
  for (const m of tree.milestones) {
    if (m.reward.grant?.resources && key in m.reward.grant.resources)
      refs.push(`milestone '${m.id}' grant`)
  }
  refs.push(...conditionReferences(tree, 'resource', key))
  for (const ref of allEffectRefs(tree)) {
    if (ref.type === 'relativeModifier') {
      if (
        ref.source === `${RESOURCE_SOURCE_PREFIX}${key}` ||
        (typeof ref.source === 'string' && salesSourceEntity(ref.source) === key)
      )
        refs.push('a relativeModifier source')
      if (ref.field === key) refs.push('a relativeModifier field')
    } else if (targetsProductionField(ref, key)) {
      refs.push(`a ${ref.type} field`)
    } else if (ref.type === 'enemyProductionModifier' && ref.field === key) {
      refs.push('an enemyProductionModifier field')
    } else if (ref.type === 'stealResource' && ref.resource === key) {
      refs.push('a stealResource effect')
    } else if (
      ref.type === 'accessEnemyData' &&
      typeof ref.data === 'string' &&
      enemyDataResourceKey(ref.data) === key
    ) {
      refs.push('an accessEnemyData effect')
    } else if (ref.type === 'mirrorStatModifier') {
      // A pact mirror reads a resource (stockpile or `:rate`) and feeds one.
      if (typeof ref.source === 'string' && enemyDataResourceKey(ref.source) === key)
        refs.push('a mirrorStatModifier source')
      if (ref.field === key) refs.push('a mirrorStatModifier field')
    } else if (ref.type === 'pactProductionModifier' && ref.field === key) {
      refs.push('a pactProductionModifier field')
    }
  }
  return refs
}

/**
 * Rename resource `oldKey → newKey`, rewriting every reference so the tree stays
 * loadable: the resource list, score resource, initial amounts, the `highlight`
 * meta, generator cost + production, upgrade cost record
 * keys, attack prepare-cost record keys, effect refs (the `resource:`-prefixed
 * `relativeModifier` source, the bare `field` target of
 * `relativeModifier`/`baseModifier`/`timeScaledModifier`/`enemyProductionModifier`, the `resource` of
 * `stealResource`, and `accessEnemyData` data across every effect location), and
 * every flavor's resource entry. The index-based base-producer target (`bK`)
 * needs no rewrite — a rename never reorders resources. Fails (no mutation) when
 * the new key is blank, already in use, or the old key is absent. An unchanged
 * key is a successful no-op.
 */
export function renameResource(tree: TreeFile, oldKey: string, newKey: string): boolean {
  if (oldKey === newKey) return true
  if (newKey === '' || tree.resources.includes(newKey)) return false
  if (!tree.resources.includes(oldKey)) return false

  tree.resources = tree.resources.map((k) => (k === oldKey ? newKey : k))
  if (tree.scoreResource === oldKey) tree.scoreResource = newKey
  if (oldKey in tree.initialResources) {
    tree.initialResources[newKey] = tree.initialResources[oldKey]
    Reflect.deleteProperty(tree.initialResources, oldKey)
  }
  if (highlightKey(tree) === oldKey) tree.initialMeta.highlight = newKey
  for (const g of tree.generators) {
    if (oldKey in g.cost) {
      g.cost = Object.fromEntries(
        Object.entries(g.cost).map(([k, v]) => [k === oldKey ? newKey : k, v]),
      )
    }
    if (g.production.resource === oldKey) g.production.resource = newKey
  }
  for (const { node } of walkPositioned(tree)) {
    for (const option of node.cost) {
      if (!(oldKey in option)) continue
      option[newKey] = option[oldKey]
      Reflect.deleteProperty(option, oldKey)
    }
  }
  for (const a of tree.attacks) {
    if (a.prepareCost && oldKey in a.prepareCost) {
      a.prepareCost = Object.fromEntries(
        Object.entries(a.prepareCost).map(([k, v]) => [k === oldKey ? newKey : k, v]),
      )
    }
  }
  for (const p of tree.pacts) {
    if (p.activationCost && oldKey in p.activationCost) {
      p.activationCost = Object.fromEntries(
        Object.entries(p.activationCost).map(([k, v]) => [k === oldKey ? newKey : k, v]),
      )
    }
  }
  for (const ref of allEffectRefs(tree)) {
    if (ref.type === 'relativeModifier') {
      if (ref.source === `${RESOURCE_SOURCE_PREFIX}${oldKey}`)
        ref.source = `${RESOURCE_SOURCE_PREFIX}${newKey}`
      else if (typeof ref.source === 'string' && salesSourceEntity(ref.source) === oldKey)
        ref.source = renameSalesSourceEntity(ref.source, newKey)
      if (ref.field === oldKey) ref.field = newKey
    } else if (targetsProductionField(ref, oldKey)) {
      ref.field = newKey
    } else if (ref.type === 'enemyProductionModifier' && ref.field === oldKey) {
      ref.field = newKey
    } else if (ref.type === 'stealResource' && ref.resource === oldKey) {
      ref.resource = newKey
    } else if (
      ref.type === 'accessEnemyData' &&
      typeof ref.data === 'string' &&
      enemyDataResourceKey(ref.data) === oldKey
    ) {
      ref.data = ref.data.endsWith(ENEMY_DATA_RATE_SUFFIX)
        ? `${newKey}${ENEMY_DATA_RATE_SUFFIX}`
        : newKey
    } else if (ref.type === 'mirrorStatModifier') {
      if (typeof ref.source === 'string' && enemyDataResourceKey(ref.source) === oldKey)
        ref.source = ref.source.endsWith(ENEMY_DATA_RATE_SUFFIX)
          ? `${newKey}${ENEMY_DATA_RATE_SUFFIX}`
          : newKey
      if (ref.field === oldKey) ref.field = newKey
    } else if (ref.type === 'pactProductionModifier' && ref.field === oldKey) {
      ref.field = newKey
    }
  }
  renameGrantKey(tree, 'resources', oldKey, newKey)
  renameConditionKey(tree, 'resource', oldKey, newKey)
  for (const f of tree.flavors) {
    for (const r of f.resources) if (r.key === oldKey) r.key = newKey
  }
  return true
}

/**
 * Remove resource `key`, dropping its owned data (initial amount + every flavor's
 * entry). Blocked when anything still references it (see {@link
 * resourceReferences}) so the tree stays loadable without a repair pass.
 */
export function removeResource(tree: TreeFile, key: string): MutationResult {
  if (!tree.resources.includes(key)) return { ok: false, reason: `unknown resource '${key}'` }
  const refs = resourceReferences(tree, key)
  if (refs.length > 0) return { ok: false, reason: `referenced by ${refs.join(', ')}` }
  tree.resources = tree.resources.filter((k) => k !== key)
  Reflect.deleteProperty(tree.initialResources, key)
  for (const f of tree.flavors) {
    f.resources = f.resources.filter((r) => r.key !== key)
  }
  return { ok: true }
}

/** Upsert the primary flavor's display data for resource `key`. No-op if absent. */
export function setResourceFlavor(
  tree: TreeFile,
  key: string,
  values: { displayName: string; icon: string; className?: string },
): void {
  const entry = tree.flavors[0]?.resources.find((r) => r.key === key)
  if (!entry) return
  entry.displayName = values.displayName
  entry.icon = values.icon
  if (values.className) entry.className = values.className
  else delete entry.className
}

/** Set the starting amount for resource `key`. */
export function setInitialResource(tree: TreeFile, key: string, amount: number): void {
  if (tree.resources.includes(key)) tree.initialResources[key] = amount
}

/** Point `scoreResource` at `key` (must be a live resource). */
export function setScoreResource(tree: TreeFile, key: string): void {
  if (tree.resources.includes(key)) tree.scoreResource = key
}

// ─── Generators ──────────────────────────────────────────────────────

/** The next free `gN` generator id. */
function uniqueGeneratorId(tree: TreeFile): string {
  const used = new Set(tree.generators.map((g) => g.id))
  let n = 0
  while (used.has(`g${n}`)) n++
  return `g${n}`
}

/** Generator rows for the editor (primary flavor joined, in declaration order). */
export function listGenerators(tree: TreeFile): GeneratorRow[] {
  const flavor = new Map((tree.flavors[0]?.generators ?? []).map((g) => [g.id, g]))
  return tree.generators.map((g) => {
    const f = flavor.get(g.id)
    const [currency, entry] = Object.entries(g.cost)[0] ?? ['r0', { baseCost: 0 }]
    return {
      id: g.id,
      name: f?.name ?? g.id,
      icon: f?.icon ?? DEFAULT_GENERATOR_ICON,
      baseCost: entry.baseCost,
      scaleType: entry.scaleType ?? 'flat',
      scaleFactor: entry.scaleFactor ?? 0,
      costCurrency: currency,
      productionResource: g.production.resource,
      productionRate: g.production.rate,
      ...(g.limit !== undefined ? { limit: g.limit } : {}),
    }
  })
}

/**
 * Append a new generator with a unique `gN` id, sensible defaults (cost +
 * production in the first resource), and a default flavor entry in every flavor.
 * Returns the new id.
 */
export function addGenerator(tree: TreeFile): string {
  const id = uniqueGeneratorId(tree)
  const resource = tree.resources[0] ?? 'r0'
  tree.generators.push({
    id,
    cost: { [resource]: { baseCost: 10, scaleType: 'exponential', scaleFactor: 1.15 } },
    production: { resource, rate: 1 },
  })
  for (const f of tree.flavors) {
    f.generators.push({ id, name: id, icon: DEFAULT_GENERATOR_ICON })
  }
  return id
}

/** Effects whose `generator` param names a generator by id. */
const GENERATOR_PARAM_EFFECTS: ReadonlySet<string> = new Set([
  'generatorCost',
  'generatorUnlock',
  'generatorLimit',
  'generatorRefund',
  'sellSurge',
  'stealGenerator',
])

/**
 * Human-readable references that block deleting generator `id`: the
 * {@link GENERATOR_PARAM_EFFECTS} naming it, `relativeModifier` /
 * `baseModifier` / `timeScaledModifier` fields targeting its output, and the
 * `generator:<id>` keys of a cost effect's `target` or the `source` of a pact
 * mirror or a `relativeModifier` — across every effect location.
 */
export function generatorReferences(tree: TreeFile, id: string): string[] {
  const refs: string[] = []
  for (const ref of allEffectRefs(tree)) {
    if (GENERATOR_PARAM_EFFECTS.has(ref.type) && ref.generator === id) {
      refs.push(`a ${ref.type} effect`)
    } else if (ref.type === 'relativeModifier') {
      if (ref.field === id) refs.push('a relativeModifier field')
      if (
        (typeof ref.source === 'string' && salesSourceEntity(ref.source) === id) ||
        entityKeyNaming(ref, 'generator', id)
      )
        refs.push('a relativeModifier source')
    } else if (targetsProductionField(ref, id)) {
      refs.push(`a ${ref.type} field`)
    } else {
      const keyed = entityKeyReference(ref, 'generator', id)
      if (keyed) refs.push(keyed)
    }
  }
  for (const p of tree.perks) {
    if (p.start?.generators && id in p.start.generators) refs.push(`perk '${p.id}' start`)
  }
  for (const m of tree.milestones) {
    if (m.reward.grant?.generators && id in m.reward.grant.generators)
      refs.push(`milestone '${m.id}' grant`)
  }
  refs.push(...conditionReferences(tree, 'generator', id))
  return refs
}

/**
 * Rename generator `oldId → newId`, rewriting every reference (the `generator`
 * param of every {@link GENERATOR_PARAM_EFFECTS} effect,
 * `relativeModifier`/`baseModifier`/`timeScaledModifier` field targets, a
 * `relativeModifier`'s sales or owned-copies source (`sales:sold:<id>`,
 * `generator:<id>`), across every effect
 * location, and every flavor's generator entry). Fails (no mutation) when the
 * new id is blank, in use, an id boot would reject, or the old id is
 * absent.
 */
export function renameGenerator(tree: TreeFile, oldId: string, newId: string): boolean {
  if (oldId === newId) return true
  if (
    newId === '' ||
    tree.generators.some((g) => g.id === newId) ||
    tree.resources.includes(newId) || // boot rejects a generator id equal to a resource key
    newId === ALL_RESOURCES_FIELD || // ...or to an aggregate-target sentinel
    newId === ALL_GENERATORS_FIELD
  )
    return false
  const gen = tree.generators.find((g) => g.id === oldId)
  if (!gen) return false

  gen.id = newId
  for (const f of tree.flavors) {
    for (const fg of f.generators) if (fg.id === oldId) fg.id = newId
  }
  for (const ref of allEffectRefs(tree)) {
    if (GENERATOR_PARAM_EFFECTS.has(ref.type) && ref.generator === oldId) {
      ref.generator = newId
    } else if (ref.type === 'relativeModifier') {
      if (ref.field === oldId) ref.field = newId
      if (typeof ref.source === 'string' && salesSourceEntity(ref.source) === oldId)
        ref.source = renameSalesSourceEntity(ref.source, newId)
      else renameEntityKey(ref, 'generator', oldId, newId)
    } else if (targetsProductionField(ref, oldId)) {
      ref.field = newId
    } else {
      renameEntityKey(ref, 'generator', oldId, newId)
    }
  }
  renameGrantKey(tree, 'generators', oldId, newId)
  renameConditionKey(tree, 'generator', oldId, newId)
  return true
}

/**
 * Remove generator `id` and its flavor entries. Blocked when an effect still
 * references it (see {@link generatorReferences}).
 */
export function removeGenerator(tree: TreeFile, id: string): MutationResult {
  if (!tree.generators.some((g) => g.id === id))
    return { ok: false, reason: `unknown generator '${id}'` }
  const refs = generatorReferences(tree, id)
  if (refs.length > 0) return { ok: false, reason: `referenced by ${refs.join(', ')}` }
  tree.generators = tree.generators.filter((g) => g.id !== id)
  for (const f of tree.flavors) {
    f.generators = f.generators.filter((fg) => fg.id !== id)
  }
  return { ok: true }
}

/** Patch a generator's mechanics. Unknown id is a no-op. */
export function setGeneratorField(
  tree: TreeFile,
  id: string,
  patch: Partial<{
    baseCost: number
    scaleType: 'flat' | 'linear' | 'exponential'
    scaleFactor: number
    costCurrency: string
    productionResource: string
    productionRate: number
    /** `null` clears the limit (unlimited). */
    limit: number | null
  }>,
): void {
  const gen = tree.generators.find((g) => g.id === id)
  if (!gen) return
  const touchesCost =
    patch.baseCost !== undefined ||
    patch.scaleType !== undefined ||
    patch.scaleFactor !== undefined ||
    patch.costCurrency !== undefined
  if (touchesCost) {
    const [currency, entry] = Object.entries(gen.cost)[0] ?? ['r0', { baseCost: 0 }]
    const nextCurrency = patch.costCurrency ?? currency
    const baseCost = patch.baseCost ?? entry.baseCost
    const scaleType = patch.scaleType ?? entry.scaleType ?? 'flat'
    const scaleFactor = patch.scaleFactor ?? entry.scaleFactor ?? 0
    gen.cost =
      scaleType === 'flat'
        ? { [nextCurrency]: { baseCost } }
        : { [nextCurrency]: { baseCost, scaleType, scaleFactor } }
  }
  if (patch.productionResource !== undefined) gen.production.resource = patch.productionResource
  if (patch.productionRate !== undefined) gen.production.rate = patch.productionRate
  if (patch.limit === null) delete gen.limit
  else if (patch.limit !== undefined) gen.limit = patch.limit
}

/** Upsert the primary flavor's display data for generator `id`. No-op if absent. */
export function setGeneratorFlavor(
  tree: TreeFile,
  id: string,
  values: { name: string; icon: string },
): void {
  const entry = tree.flavors[0]?.generators.find((g) => g.id === id)
  if (!entry) return
  entry.name = values.name
  entry.icon = values.icon
}

// ─── Attacks ─────────────────────────────────────────────────────────

/** Default icon for a new attack, before the author picks one. */
const DEFAULT_ATTACK_ICON = '💥'

/** One currency of an attack's preparation cost. */
export interface AttackCostRow {
  readonly currency: string
  /** The flat amount charged on activation (attack costs never scale). */
  readonly baseCost: number
}

/** An editable attack row: mechanics (id, kind) + primary-flavor display. */
export interface AttackRow {
  readonly id: string
  readonly kind: 'active' | 'passive'
  readonly name: string
  readonly icon: string
  readonly description: string
  /** Preparation cost, one entry per currency in authoring order (empty when unset). */
  readonly prepareCost: readonly AttackCostRow[]
  /** Seconds between activation and the strike landing (0 when unset). */
  readonly prepareTimeSec: number
  /**
   * Seconds the strike's debuff effects stay in force, or `null` when unset —
   * distinct from `prepareTimeSec`'s `0` default because the validator treats
   * absence and zero differently here (absent is legal on an all-steal attack;
   * zero never is).
   */
  readonly durationSec: number | null
  /**
   * Seconds the attack rests after it finishes before it can be activated
   * again, or `null` when unset (no cooldown). Nullable for the same reason as
   * `durationSec`: absence is legal, zero never is.
   */
  readonly cooldownSec: number | null
  /** Slots of its kind's budget this attack takes while held (1 when unset). */
  readonly slotCost: number
}

/**
 * The value written for an authored slot cost: a whole number above 1, or
 * `undefined` (absent) for the default of 1 so the file stays minimal.
 * Anything else — below 1, or fractional — is refused: the schema requires a
 * positive count, and silently writing a nearby value would hide the slip.
 */
function normalizeSlotCost(
  slotCost: number,
): { ok: true; value: number | undefined } | { ok: false; reason: string } {
  if (!Number.isInteger(slotCost) || slotCost < 1)
    return { ok: false, reason: `slot cost must be a positive whole number (got ${slotCost})` }
  return { ok: true, value: slotCost > 1 ? slotCost : undefined }
}

/** The next free `aN` attack id. */
function uniqueAttackId(tree: TreeFile): string {
  const used = new Set(tree.attacks.map((a) => a.id))
  let n = 0
  while (used.has(`a${n}`)) n++
  return `a${n}`
}

/** Attack rows for the editor (primary flavor joined, in declaration order). */
export function listAttacks(tree: TreeFile): AttackRow[] {
  const flavor = new Map((tree.flavors[0]?.attacks ?? []).map((a) => [a.id, a]))
  return tree.attacks.map((a) => {
    const f = flavor.get(a.id)
    return {
      id: a.id,
      kind: a.kind,
      name: f?.name ?? a.id,
      icon: f?.icon ?? DEFAULT_ATTACK_ICON,
      description: f?.description ?? '',
      prepareCost: Object.entries(a.prepareCost ?? {}).map(([currency, entry]) => ({
        currency,
        baseCost: entry.baseCost,
      })),
      prepareTimeSec: a.prepareTimeSec ?? 0,
      durationSec: a.durationSec ?? null,
      cooldownSec: a.cooldownSec ?? null,
      slotCost: a.slotCost ?? 1,
    }
  })
}

/**
 * Append a new passive attack with a unique `aN` id and a default flavor entry
 * in every flavor (the runtime requires matching keys across flavors). Returns
 * the new id. Passive is the default since it's the only kind with continuous
 * behavior today.
 */
export function addAttack(tree: TreeFile): string {
  const id = uniqueAttackId(tree)
  tree.attacks.push({ id, kind: 'passive' })
  for (const f of tree.flavors) {
    f.attacks.push({ id, name: id, icon: DEFAULT_ATTACK_ICON, description: '' })
  }
  return id
}

/** Human-readable references that block deleting attack `id`: `unlockAttack` effects naming it. */
export function attackReferences(tree: TreeFile, id: string): string[] {
  const refs: string[] = []
  for (const ref of allEffectRefs(tree)) {
    if (ref.type === 'unlockAttack' && ref.attack === id) refs.push('an unlockAttack effect')
  }
  return refs
}

/**
 * Rename attack `oldId → newId`, rewriting every `unlockAttack` reference and
 * each flavor's attack entry. Fails (no mutation) when the new id is blank, in
 * use, or the old id is absent.
 */
export function renameAttack(tree: TreeFile, oldId: string, newId: string): boolean {
  if (oldId === newId) return true
  if (newId === '' || tree.attacks.some((a) => a.id === newId)) return false
  const attack = tree.attacks.find((a) => a.id === oldId)
  if (!attack) return false

  attack.id = newId
  for (const f of tree.flavors) {
    for (const fa of f.attacks) if (fa.id === oldId) fa.id = newId
  }
  for (const ref of allEffectRefs(tree)) {
    if (ref.type === 'unlockAttack' && ref.attack === oldId) ref.attack = newId
  }
  return true
}

/**
 * Remove attack `id` and its flavor entries. Blocked when an `unlockAttack`
 * effect still references it (see {@link attackReferences}).
 */
export function removeAttack(tree: TreeFile, id: string): MutationResult {
  if (!tree.attacks.some((a) => a.id === id)) return { ok: false, reason: `unknown attack '${id}'` }
  const refs = attackReferences(tree, id)
  if (refs.length > 0) return { ok: false, reason: `referenced by ${refs.join(', ')}` }
  tree.attacks = tree.attacks.filter((a) => a.id !== id)
  for (const f of tree.flavors) {
    f.attacks = f.attacks.filter((fa) => fa.id !== id)
  }
  return { ok: true }
}

/**
 * Set attack `id`'s kind. Unknown id is a no-op. Switching to `passive` strips
 * any preparation cost/time, window and cooldown — the boot-time validator
 * rejects those on passive attacks, so leaving them would make the tree
 * unloadable.
 */
export function setAttackKind(tree: TreeFile, id: string, kind: 'active' | 'passive'): void {
  const attack = tree.attacks.find((a) => a.id === id)
  if (!attack) return
  attack.kind = kind
  if (kind === 'passive') {
    delete attack.prepareCost
    delete attack.prepareTimeSec
    delete attack.durationSec
    delete attack.cooldownSec
  }
}

/**
 * Set attack `id`'s preparation lead time in seconds. Unknown id is a no-op.
 * Only meaningful on `active` attacks; the boot-time validator rejects prepare
 * data on passive attacks (see {@link setAttackKind}).
 */
export function setAttackPrepareTime(tree: TreeFile, id: string, timeSec: number): void {
  const attack = tree.attacks.find((a) => a.id === id)
  if (!attack) return
  attack.prepareTimeSec = timeSec
}

/**
 * Set how long attack `id`'s debuff effects stay in force after the strike, in
 * seconds, or clear it with `null`. Unknown id is a no-op. Only meaningful on an
 * `active` attack carrying an `enemyProductionModifier` / `enemyCostModifier`;
 * the boot-time validator rejects a window on a passive attack, on an all-steal
 * attack, and a non-positive one. `0` is the field's "unset" display, so it
 * clears like `null`; any other value is written as typed — a negative stays in
 * the tree so export reports it, as with {@link setAttackPrepareTime}.
 */
export function setAttackDuration(tree: TreeFile, id: string, durationSec: number | null): void {
  const attack = tree.attacks.find((a) => a.id === id)
  if (!attack) return
  if (durationSec === null || durationSec === 0) delete attack.durationSec
  else attack.durationSec = durationSec
}

/**
 * Set how long attack `id` rests after it finishes (its window closes, or the
 * strike lands) before it can be activated again, in seconds, or clear it with
 * `null`. Unknown id is a no-op. Only meaningful on an `active` attack; the
 * boot-time validator rejects a cooldown on a passive attack and a non-positive
 * one. `0` clears like `null`; anything else is written as typed so a negative
 * surfaces on export, as with {@link setAttackDuration}.
 */
export function setAttackCooldown(tree: TreeFile, id: string, cooldownSec: number | null): void {
  const attack = tree.attacks.find((a) => a.id === id)
  if (!attack) return
  if (cooldownSec === null || cooldownSec === 0) delete attack.cooldownSec
  else attack.cooldownSec = cooldownSec
}

/**
 * Set how many slots of its kind's budget attack `id` takes, a whole number;
 * `1` is written as absent (the default). Refuses a value below 1 or a
 * fraction, leaving the attack as it was. Unknown id is a no-op.
 */
export function setAttackSlotCost(tree: TreeFile, id: string, slotCost: number): MutationResult {
  const attack = tree.attacks.find((a) => a.id === id)
  if (!attack) return { ok: true }
  const result = normalizeSlotCost(slotCost)
  if (!result.ok) return result
  if (result.value === undefined) delete attack.slotCost
  else attack.slotCost = result.value
  return { ok: true }
}

/**
 * Set one currency's flat preparation cost on attack `id`, leaving the attack's
 * other currencies untouched — a prepare cost may charge several resources at
 * once. Unknown id is a no-op. Attack costs are always evaluated at level 0, so
 * every entry is a flat `{ baseCost }` — no scaling. A prepare cost without a
 * prepare time fails validation at boot, so the time defaults to 0 here.
 */
export function setAttackPrepareCost(
  tree: TreeFile,
  id: string,
  currency: string,
  baseCost: number,
): void {
  const attack = tree.attacks.find((a) => a.id === id)
  if (!attack) return
  attack.prepareCost = { ...attack.prepareCost, [currency]: { baseCost } }
  attack.prepareTimeSec ??= 0
}

/**
 * Add the first resource not already charged to attack `id`'s prepare cost, at
 * a base cost of 0. Returns the currency added, or `null` when the id is unknown
 * or every resource is already charged.
 */
export function addAttackPrepareCurrency(tree: TreeFile, id: string): string | null {
  const attack = tree.attacks.find((a) => a.id === id)
  if (!attack) return null
  const free = tree.resources.find((key) => !(key in (attack.prepareCost ?? {})))
  if (free === undefined) return null
  setAttackPrepareCost(tree, id, free, 0)
  return free
}

/**
 * Move one prepare-cost entry of attack `id` from currency `from` to `to`,
 * preserving the order of the other entries (so the editor's rows don't jump).
 * Returns `false` — leaving the tree untouched — when `from` isn't charged or
 * `to` already is, since merging the two would silently drop an amount.
 */
export function setAttackPrepareCurrency(
  tree: TreeFile,
  id: string,
  from: string,
  to: string,
): boolean {
  if (from === to) return true
  const attack = tree.attacks.find((a) => a.id === id)
  const cost = attack?.prepareCost
  if (!attack || !cost || !(from in cost) || to in cost) return false
  attack.prepareCost = Object.fromEntries(
    Object.entries(cost).map(([key, entry]) => [key === from ? to : key, entry]),
  )
  return true
}

/**
 * Drop `currency` from attack `id`'s prepare cost, removing the cost entirely
 * once its last currency goes. Refuses to strip the last currency of an active
 * attack that carries effects: such an attack is activated by paying its cost,
 * and the boot-time validator rejects it without one.
 */
export function removeAttackPrepareCurrency(
  tree: TreeFile,
  id: string,
  currency: string,
): MutationResult {
  const attack = tree.attacks.find((a) => a.id === id)
  if (!attack) return { ok: false, reason: `unknown attack '${id}'` }
  const cost = attack.prepareCost
  if (!cost || !(currency in cost))
    return { ok: false, reason: `attack '${id}' has no ${currency} prepare cost` }

  const rest = Object.entries(cost).filter(([key]) => key !== currency)
  if (rest.length === 0 && attack.kind === 'active' && (attack.effects?.length ?? 0) > 0)
    return { ok: false, reason: 'an active attack with effects needs a prepare cost' }

  if (rest.length === 0) delete attack.prepareCost
  else attack.prepareCost = Object.fromEntries(rest)
  return { ok: true }
}

/** The effect refs on attack `id` (empty when none / unknown id). */
export function attackEffects(tree: TreeFile, id: string): EffectRefMut[] {
  return tree.attacks.find((a) => a.id === id)?.effects ?? []
}

/** Replace attack `id`'s effects (clearing the field when empty). Unknown id is a no-op. */
export function setAttackEffects(tree: TreeFile, id: string, effects: EffectRefMut[]): void {
  const attack = tree.attacks.find((a) => a.id === id)
  if (!attack) return
  if (effects.length > 0) attack.effects = effects
  else delete attack.effects
}

/** Upsert the primary flavor's display data for attack `id`. No-op if absent. */
export function setAttackFlavor(
  tree: TreeFile,
  id: string,
  values: { name: string; icon: string; description: string },
): void {
  const entry = tree.flavors[0]?.attacks.find((a) => a.id === id)
  if (!entry) return
  entry.name = values.name
  entry.icon = values.icon
  entry.description = values.description
}

// ─── Pacts ───────────────────────────────────────────────────────────

/** Default icon for a new pact, before the author picks one. */
const DEFAULT_PACT_ICON = '🤝'

/** An editable pact row: mechanics (id, kind, mutual, activation) + primary-flavor display. */
export interface PactRow {
  readonly id: string
  readonly kind: 'active' | 'passive'
  /** Whether the partner benefits too (default false). */
  readonly mutual: boolean
  readonly name: string
  readonly icon: string
  readonly description: string
  /** Activation cost, one entry per currency in authoring order (empty when unset). */
  readonly activationCost: readonly AttackCostRow[]
  /** Seconds between activation and the window opening (0 when unset). */
  readonly prepareTimeSec: number
  /** Seconds the window stays open, or `null` when unset. */
  readonly durationSec: number | null
  /** Seconds the pact rests after its window closes, or `null` when unset. */
  readonly cooldownSec: number | null
  /** Slots of its kind's budget this pact takes while held (1 when unset). */
  readonly slotCost: number
}

/** The next free `pN` pact id. */
function uniquePactId(tree: TreeFile): string {
  const used = new Set(tree.pacts.map((p) => p.id))
  let n = 0
  while (used.has(`p${n}`)) n++
  return `p${n}`
}

/** Pact rows for the editor (primary flavor joined, in declaration order). */
export function listPacts(tree: TreeFile): PactRow[] {
  const flavor = new Map((tree.flavors[0]?.pacts ?? []).map((p) => [p.id, p]))
  return tree.pacts.map((p) => {
    const f = flavor.get(p.id)
    return {
      id: p.id,
      kind: p.kind,
      mutual: p.mutual === true,
      name: f?.name ?? p.id,
      icon: f?.icon ?? DEFAULT_PACT_ICON,
      description: f?.description ?? '',
      activationCost: Object.entries(p.activationCost ?? {}).map(([currency, entry]) => ({
        currency,
        baseCost: entry.baseCost,
      })),
      prepareTimeSec: p.prepareTimeSec ?? 0,
      durationSec: p.durationSec ?? null,
      cooldownSec: p.cooldownSec ?? null,
      slotCost: p.slotCost ?? 1,
    }
  })
}

/**
 * Append a new passive pact with a unique `pN` id and a default flavor entry
 * in every flavor (the runtime requires matching keys across flavors). Returns
 * the new id. Passive is the default since it is the only kind with behavior.
 */
export function addPact(tree: TreeFile): string {
  const id = uniquePactId(tree)
  tree.pacts.push({ id, kind: 'passive' })
  for (const f of tree.flavors) {
    f.pacts.push({ id, name: id, icon: DEFAULT_PACT_ICON, description: '' })
  }
  return id
}

/** Human-readable references that block deleting pact `id`: `unlockPact` effects naming it. */
export function pactReferences(tree: TreeFile, id: string): string[] {
  const refs: string[] = []
  for (const ref of allEffectRefs(tree)) {
    if (ref.type === 'unlockPact' && ref.pact === id) refs.push('an unlockPact effect')
  }
  return refs
}

/**
 * Rename pact `oldId → newId`, rewriting every `unlockPact` reference and each
 * flavor's pact entry. Fails (no mutation) when the new id is blank, in use, or
 * the old id is absent.
 */
export function renamePact(tree: TreeFile, oldId: string, newId: string): boolean {
  if (oldId === newId) return true
  if (newId === '' || tree.pacts.some((p) => p.id === newId)) return false
  const pact = tree.pacts.find((p) => p.id === oldId)
  if (!pact) return false

  pact.id = newId
  for (const f of tree.flavors) {
    for (const fp of f.pacts) if (fp.id === oldId) fp.id = newId
  }
  for (const ref of allEffectRefs(tree)) {
    if (ref.type === 'unlockPact' && ref.pact === oldId) ref.pact = newId
  }
  return true
}

/**
 * Remove pact `id` and its flavor entries. Blocked when an `unlockPact` effect
 * still references it (see {@link pactReferences}).
 */
export function removePact(tree: TreeFile, id: string): MutationResult {
  if (!tree.pacts.some((p) => p.id === id)) return { ok: false, reason: `unknown pact '${id}'` }
  const refs = pactReferences(tree, id)
  if (refs.length > 0) return { ok: false, reason: `referenced by ${refs.join(', ')}` }
  tree.pacts = tree.pacts.filter((p) => p.id !== id)
  for (const f of tree.flavors) {
    f.pacts = f.pacts.filter((fp) => fp.id !== id)
  }
  return { ok: true }
}

/**
 * Set pact `id`'s kind. Switching to `passive` strips the activation cost,
 * preparation, duration and cooldown — the boot-time validator rejects them on a passive
 * pact, as `setAttackKind` does for attacks. Refuses while the pact carries an
 * effect the new kind cannot host (`partnerAutoClick` lives on active pacts
 * only): the validator would reject the saved tree, and silently dropping the
 * effect would lose authored work. Clear or move those effects first.
 */
export function setPactKind(
  tree: TreeFile,
  id: string,
  kind: 'active' | 'passive',
): MutationResult {
  const pact = tree.pacts.find((p) => p.id === id)
  if (!pact) return { ok: false, reason: `unknown pact '${id}'` }
  const host = kind === 'active' ? 'activePact' : 'passivePact'
  const stranded = (pact.effects ?? [])
    .map((ref) => ref.type)
    .filter((type) => !isEffectAllowedOn(type, host))
  if (stranded.length > 0)
    return {
      ok: false,
      reason: `${stranded.join(', ')} only ${stranded.length === 1 ? 'applies' : 'apply'} on ${kind === 'active' ? 'a passive' : 'an active'} pact — remove ${stranded.length === 1 ? 'it' : 'them'} first`,
    }
  pact.kind = kind
  if (kind === 'passive') {
    delete pact.activationCost
    delete pact.prepareTimeSec
    delete pact.durationSec
    delete pact.cooldownSec
  }
  return { ok: true }
}

/**
 * Set how long pact `id` prepares between activation and its window opening,
 * in seconds. `0` — or a negative value, which the validator rejects — is
 * written as *cleared* (the window opens on activation), keeping the tree
 * loadable mid-edit. Unknown id is a no-op.
 */
export function setPactPrepareTime(tree: TreeFile, id: string, prepareTimeSec: number): void {
  const pact = tree.pacts.find((p) => p.id === id)
  if (!pact) return
  if (!(prepareTimeSec > 0)) delete pact.prepareTimeSec
  else pact.prepareTimeSec = prepareTimeSec
}

/**
 * Set how long pact `id`'s window stays open once it opens, in seconds, or
 * clear it with `null`. A non-positive value is written as *cleared* (the
 * validator rejects it), keeping the tree loadable mid-edit. Unknown id is a
 * no-op.
 */
export function setPactDuration(tree: TreeFile, id: string, durationSec: number | null): void {
  const pact = tree.pacts.find((p) => p.id === id)
  if (!pact) return
  if (durationSec === null || !(durationSec > 0)) delete pact.durationSec
  else pact.durationSec = durationSec
}

/**
 * Set how long pact `id` rests after its window closes, in seconds, or clear
 * it with `null` (and on a non-positive value, as {@link setPactDuration}).
 */
export function setPactCooldown(tree: TreeFile, id: string, cooldownSec: number | null): void {
  const pact = tree.pacts.find((p) => p.id === id)
  if (!pact) return
  if (cooldownSec === null || !(cooldownSec > 0)) delete pact.cooldownSec
  else pact.cooldownSec = cooldownSec
}

/**
 * Set how many slots of its kind's budget pact `id` takes — the rules of
 * {@link setAttackSlotCost}: whole, `1` written as absent, the rest refused.
 */
export function setPactSlotCost(tree: TreeFile, id: string, slotCost: number): MutationResult {
  const pact = tree.pacts.find((p) => p.id === id)
  if (!pact) return { ok: true }
  const result = normalizeSlotCost(slotCost)
  if (!result.ok) return result
  if (result.value === undefined) delete pact.slotCost
  else pact.slotCost = result.value
  return { ok: true }
}

/**
 * Set one currency's flat activation cost on pact `id`, leaving its other
 * currencies untouched — the pact twin of {@link setAttackPrepareCost}.
 * Unknown id is a no-op.
 */
export function setPactActivationCost(
  tree: TreeFile,
  id: string,
  currency: string,
  baseCost: number,
): void {
  const pact = tree.pacts.find((p) => p.id === id)
  if (!pact) return
  pact.activationCost = { ...pact.activationCost, [currency]: { baseCost } }
}

/**
 * Add the first resource not already charged to pact `id`'s activation cost,
 * at 0. Returns the currency added, or `null` when the id is unknown or every
 * resource is already charged.
 */
export function addPactActivationCurrency(tree: TreeFile, id: string): string | null {
  const pact = tree.pacts.find((p) => p.id === id)
  if (!pact) return null
  const free = tree.resources.find((key) => !(key in (pact.activationCost ?? {})))
  if (free === undefined) return null
  setPactActivationCost(tree, id, free, 0)
  return free
}

/**
 * Move one activation-cost entry of pact `id` from currency `from` to `to`,
 * keeping the other entries in order. `false` — no change — when `from` isn't
 * charged or `to` already is.
 */
export function setPactActivationCurrency(
  tree: TreeFile,
  id: string,
  from: string,
  to: string,
): boolean {
  if (from === to) return true
  const pact = tree.pacts.find((p) => p.id === id)
  const cost = pact?.activationCost
  if (!pact || !cost || !(from in cost) || to in cost) return false
  pact.activationCost = Object.fromEntries(
    Object.entries(cost).map(([key, entry]) => [key === from ? to : key, entry]),
  )
  return true
}

/**
 * Drop `currency` from pact `id`'s activation cost, removing the cost once its
 * last currency goes. Refuses to strip the last currency of an active pact that
 * carries effects, which the validator rejects without one.
 */
export function removePactActivationCurrency(
  tree: TreeFile,
  id: string,
  currency: string,
): MutationResult {
  const pact = tree.pacts.find((p) => p.id === id)
  if (!pact) return { ok: false, reason: `unknown pact '${id}'` }
  const cost = pact.activationCost
  if (!cost || !(currency in cost))
    return { ok: false, reason: `pact '${id}' has no ${currency} activation cost` }
  const rest = Object.entries(cost).filter(([key]) => key !== currency)
  if (rest.length === 0 && pact.kind === 'active' && (pact.effects?.length ?? 0) > 0)
    return { ok: false, reason: 'an active pact with effects needs an activation cost' }
  if (rest.length === 0) delete pact.activationCost
  else pact.activationCost = Object.fromEntries(rest)
  return { ok: true }
}

/**
 * Set whether pact `id` is mutual. Written as absent rather than `false` so the
 * serialized file stays minimal (absent is the default). Unknown id is a no-op.
 */
export function setPactMutual(tree: TreeFile, id: string, mutual: boolean): void {
  const pact = tree.pacts.find((p) => p.id === id)
  if (!pact) return
  if (mutual) pact.mutual = true
  else delete pact.mutual
}

/** The effect refs on pact `id` (empty when none / unknown id). */
export function pactEffects(tree: TreeFile, id: string): EffectRefMut[] {
  return tree.pacts.find((p) => p.id === id)?.effects ?? []
}

/** Replace pact `id`'s effects (clearing the field when empty). Unknown id is a no-op. */
export function setPactEffects(tree: TreeFile, id: string, effects: EffectRefMut[]): void {
  const pact = tree.pacts.find((p) => p.id === id)
  if (!pact) return
  if (effects.length > 0) pact.effects = effects
  else delete pact.effects
}

/** Upsert the primary flavor's display data for pact `id`. No-op if absent. */
export function setPactFlavor(
  tree: TreeFile,
  id: string,
  values: { name: string; icon: string; description: string },
): void {
  const entry = tree.flavors[0]?.pacts.find((p) => p.id === id)
  if (!entry) return
  entry.name = values.name
  entry.icon = values.icon
  entry.description = values.description
}

// ─── Perks ───────────────────────────────────────────────────────────

/** Default icon for a new perk, before the author picks one. */
const DEFAULT_PERK_ICON = '✨'

/**
 * What a grant can hand out: resources, generators or upgrade levels. A perk
 * grants them at round start, a milestone at its claim.
 */
export type GrantKind = 'resources' | 'generators' | 'upgrades'

/** One grant: a resource amount, a generator count or an upgrade level. */
export interface GrantRow {
  readonly key: string
  readonly count: number
}

/** Who holds a grant: a perk (its `start`) or a milestone (its `reward.grant`). */
export type GrantOwner = 'perk' | 'milestone'

/** A grant as the tree file holds it. */
type GrantMut = NonNullable<TreeFile['perks'][number]['start']>

/** A grant's rows, one list per kind, in the file's order. */
function grantRows(grant: GrantMut | undefined): Record<GrantKind, GrantRow[]> {
  const rows = (counts: Readonly<Record<string, number>> | undefined): GrantRow[] =>
    Object.entries(counts ?? {}).map(([key, count]) => ({ key, count }))
  return {
    resources: rows(grant?.resources),
    generators: rows(grant?.generators),
    upgrades: rows(grant?.upgrades),
  }
}

/** Read and write the grant `owner` `id` holds, or `null` when there is no such owner. */
function grantSlot(
  tree: TreeFile,
  owner: GrantOwner,
  id: string,
): { get: () => GrantMut | undefined; set: (grant: GrantMut | undefined) => void } | null {
  if (owner === 'perk') {
    const perk = tree.perks.find((p) => p.id === id)
    if (!perk) return null
    return {
      get: () => perk.start,
      set: (grant) => {
        if (grant) perk.start = grant
        else delete perk.start
      },
    }
  }
  const milestone = tree.milestones.find((m) => m.id === id)
  if (!milestone) return null
  return {
    get: () => milestone.reward.grant,
    set: (grant) => {
      if (grant) milestone.reward.grant = grant
      else delete milestone.reward.grant
    },
  }
}

/** An editable perk row: id, start grants, and primary-flavor display. */
export interface PerkRow {
  readonly id: string
  readonly name: string
  readonly icon: string
  readonly description: string
  readonly grants: Readonly<Record<GrantKind, readonly GrantRow[]>>
}

/** The next free `perkN` id. */
function uniquePerkId(tree: TreeFile): string {
  const used = new Set(tree.perks.map((p) => p.id))
  let n = 0
  while (used.has(`perk${n}`)) n++
  return `perk${n}`
}

/** Perk rows for the editor (primary flavor joined, in declaration order). */
export function listPerks(tree: TreeFile): PerkRow[] {
  const flavor = new Map((tree.flavors[0]?.perks ?? []).map((p) => [p.id, p]))
  return tree.perks.map((p) => {
    const f = flavor.get(p.id)
    return {
      id: p.id,
      name: f?.name ?? p.id,
      icon: f?.icon ?? DEFAULT_PERK_ICON,
      description: f?.description ?? '',
      grants: grantRows(p.start),
    }
  })
}

/**
 * Append a new perk with a unique id and a default flavor entry in every
 * flavor. It starts empty, which the runtime refuses (a perk must grant or
 * carry something), so the author gives it a grant or an effect next.
 */
export function addPerk(tree: TreeFile): string {
  const id = uniquePerkId(tree)
  tree.perks.push({ id })
  for (const f of tree.flavors) {
    f.perks.push({ id, name: id, icon: DEFAULT_PERK_ICON, description: '' })
  }
  return id
}

/**
 * Rename perk `oldId → newId` and each flavor's entry. Nothing in the tree
 * names a perk, and the lobby's perk pick only counts them. Fails (no mutation) when the new id is blank, in use, or the old id is absent.
 */
export function renamePerk(tree: TreeFile, oldId: string, newId: string): boolean {
  if (oldId === newId) return true
  if (newId === '' || tree.perks.some((p) => p.id === newId)) return false
  const perk = tree.perks.find((p) => p.id === oldId)
  if (!perk) return false
  perk.id = newId
  for (const f of tree.flavors) {
    for (const fp of f.perks) if (fp.id === oldId) fp.id = newId
  }
  return true
}

/**
 * Remove perk `id` and its flavor entries. Never blocked: a room offering more
 * perks than are left is clamped to what the mode has.
 */
export function removePerk(tree: TreeFile, id: string): MutationResult {
  if (!tree.perks.some((p) => p.id === id)) return { ok: false, reason: `unknown perk '${id}'` }
  tree.perks = tree.perks.filter((p) => p.id !== id)
  for (const f of tree.flavors) {
    f.perks = f.perks.filter((fp) => fp.id !== id)
  }
  return { ok: true }
}

/** Upsert the primary flavor's display data for perk `id`. No-op if absent. */
export function setPerkFlavor(
  tree: TreeFile,
  id: string,
  values: { name: string; icon: string; description: string },
): void {
  const entry = tree.flavors[0]?.perks.find((p) => p.id === id)
  if (!entry) return
  entry.name = values.name
  entry.icon = values.icon
  entry.description = values.description
}

/** Perk `id`'s effects (empty when none or unknown). */
export function perkEffects(tree: TreeFile, id: string): EffectRefMut[] {
  return tree.perks.find((p) => p.id === id)?.effects ?? []
}

/** Replace perk `id`'s effects (clearing the field when empty). Unknown id is a no-op. */
export function setPerkEffects(tree: TreeFile, id: string, effects: EffectRefMut[]): void {
  const perk = tree.perks.find((p) => p.id === id)
  if (!perk) return
  if (effects.length > 0) perk.effects = effects
  else delete perk.effects
}

/**
 * Set how much of `key` the grant of `owner` `id` gives. Zero or less drops it,
 * and an emptied record (and then an emptied grant) goes with it, so the file
 * never carries a grant of nothing. Unknown owner is a no-op.
 */
export function setGrant(
  tree: TreeFile,
  owner: GrantOwner,
  id: string,
  kind: GrantKind,
  key: string,
  count: number,
): void {
  const slot = grantSlot(tree, owner, id)
  if (!slot) return
  const counts = { ...slot.get()?.[kind] }
  if (count > 0) counts[key] = count
  else Reflect.deleteProperty(counts, key)
  const grant = { ...slot.get() }
  if (Object.keys(counts).length > 0) grant[kind] = counts
  else Reflect.deleteProperty(grant, kind)
  slot.set(Object.keys(grant).length > 0 ? grant : undefined)
}

/** What a grant of `kind` may name in this tree, in authoring order. */
export function grantKeys(tree: TreeFile, kind: GrantKind): string[] {
  if (kind === 'resources') return [...tree.resources]
  if (kind === 'generators') return tree.generators.map((g) => g.id)
  return collectIds(tree)
}

/**
 * Grant one more thing of `kind` on `owner` `id`: the first key it doesn't
 * grant yet, at 1. Returns that key, or `null` when everything is already granted.
 */
export function addGrant(
  tree: TreeFile,
  owner: GrantOwner,
  id: string,
  kind: GrantKind,
): string | null {
  const slot = grantSlot(tree, owner, id)
  if (!slot) return null
  const held = slot.get()?.[kind] ?? {}
  const key = grantKeys(tree, kind).find((k) => !(k in held))
  if (key === undefined) return null
  setGrant(tree, owner, id, kind, key, 1)
  return key
}

/**
 * Point the grant of `oldKey` on `owner` `id` at `newKey`, keeping the amount
 * and its place. Fails when it already grants `newKey`.
 */
export function setGrantKey(
  tree: TreeFile,
  owner: GrantOwner,
  id: string,
  kind: GrantKind,
  oldKey: string,
  newKey: string,
): boolean {
  const slot = grantSlot(tree, owner, id)
  const grant = slot?.get()
  const counts = grant?.[kind]
  if (!slot || !grant || !counts || !(oldKey in counts)) return false
  if (oldKey === newKey) return true
  if (newKey in counts) return false
  slot.set({
    ...grant,
    [kind]: Object.fromEntries(
      Object.entries(counts).map(([k, v]) => [k === oldKey ? newKey : k, v]),
    ),
  })
  return true
}

/** Follow a resource / generator / upgrade rename into every perk's and milestone's grants. */
function renameGrantKey(tree: TreeFile, kind: GrantKind, oldKey: string, newKey: string): void {
  for (const perk of tree.perks) setGrantKey(tree, 'perk', perk.id, kind, oldKey, newKey)
  for (const m of tree.milestones) setGrantKey(tree, 'milestone', m.id, kind, oldKey, newKey)
}

// ─── Milestones ──────────────────────────────────────────────────────

/** Default icon for a new milestone, before the author picks one. */
const DEFAULT_MILESTONE_ICON = '🏆'

/** A milestone's condition, as the tree file holds it. */
export type MilestoneConditionMut = TreeFile['milestones'][number]['condition']

/** The kinds of condition a milestone can ask for. */
export type MilestoneConditionType = MilestoneConditionMut['type']

/** How a milestone is won: by anyone (`regular`), the first to meet it (`race`), or before a deadline (`timed`). */
export type MilestoneTypeMut = NonNullable<TreeFile['milestones'][number]['type']>

/** An editable milestone row: id, type, condition, grants, and primary-flavor display. */
export interface MilestoneRow {
  readonly id: string
  readonly name: string
  readonly icon: string
  readonly description: string
  readonly type: MilestoneTypeMut
  /** A timed milestone's deadline in round seconds; absent on the other types. */
  readonly untilSec?: number
  readonly condition: MilestoneConditionMut
  readonly grants: Readonly<Record<GrantKind, readonly GrantRow[]>>
}

/** The next free `milestoneN` id. */
function uniqueMilestoneId(tree: TreeFile): string {
  const used = new Set(tree.milestones.map((m) => m.id))
  let n = 0
  while (used.has(`milestone${n}`)) n++
  return `milestone${n}`
}

/** Milestone rows for the editor (primary flavor joined, in declaration order). */
export function listMilestones(tree: TreeFile): MilestoneRow[] {
  const flavor = new Map((tree.flavors[0]?.milestones ?? []).map((m) => [m.id, m]))
  return tree.milestones.map((m) => {
    const f = flavor.get(m.id)
    return {
      id: m.id,
      name: f?.name ?? m.id,
      icon: f?.icon ?? DEFAULT_MILESTONE_ICON,
      description: f?.description ?? '',
      type: m.type ?? 'regular',
      ...(m.untilSec !== undefined ? { untilSec: m.untilSec } : {}),
      condition: m.condition,
      grants: grantRows(m.reward.grant),
    }
  })
}

/** A fresh condition of `type`: the first thing it can name (or every one), at a target of 1. */
export function defaultMilestoneCondition(
  tree: TreeFile,
  type: MilestoneConditionType,
): MilestoneConditionMut {
  // A milestone kind's default is a milestone condition: only the type is wider.
  return defaultCondition(tree, type) as MilestoneConditionMut
}

/**
 * Append a new milestone with a unique id, a default condition and a default
 * flavor entry in every flavor. Its reward starts empty, which the runtime
 * refuses, so the author gives it an effect next.
 */
export function addMilestone(tree: TreeFile): string {
  const id = uniqueMilestoneId(tree)
  tree.milestones.push({
    id,
    condition: defaultMilestoneCondition(tree, 'earned'),
    reward: { effects: [] },
  })
  for (const f of tree.flavors) {
    f.milestones.push({ id, name: id, icon: DEFAULT_MILESTONE_ICON, description: '' })
  }
  return id
}

/**
 * Rename milestone `oldId → newId` and each flavor's entry. Nothing in the tree
 * names a milestone. Fails (no mutation) when the new id is blank, in use, or
 * the old id is absent.
 */
export function renameMilestone(tree: TreeFile, oldId: string, newId: string): boolean {
  if (oldId === newId) return true
  if (newId === '' || tree.milestones.some((m) => m.id === newId)) return false
  const milestone = tree.milestones.find((m) => m.id === oldId)
  if (!milestone) return false
  milestone.id = newId
  for (const f of tree.flavors) {
    for (const fm of f.milestones) if (fm.id === oldId) fm.id = newId
  }
  return true
}

/** Remove milestone `id` and its flavor entries. Never blocked: nothing names a milestone. */
export function removeMilestone(tree: TreeFile, id: string): MutationResult {
  if (!tree.milestones.some((m) => m.id === id))
    return { ok: false, reason: `unknown milestone '${id}'` }
  tree.milestones = tree.milestones.filter((m) => m.id !== id)
  for (const f of tree.flavors) {
    f.milestones = f.milestones.filter((fm) => fm.id !== id)
  }
  return { ok: true }
}

/** Upsert the primary flavor's display data for milestone `id`. No-op if absent. */
export function setMilestoneFlavor(
  tree: TreeFile,
  id: string,
  values: { name: string; icon: string; description: string },
): void {
  const entry = tree.flavors[0]?.milestones.find((m) => m.id === id)
  if (!entry) return
  entry.name = values.name
  entry.icon = values.icon
  entry.description = values.description
}

/** Replace milestone `id`'s condition. Unknown id is a no-op. */
export function setMilestoneCondition(
  tree: TreeFile,
  id: string,
  condition: MilestoneConditionMut,
): void {
  const milestone = tree.milestones.find((m) => m.id === id)
  if (milestone) milestone.condition = condition
}

/** A new timed milestone's deadline, in round seconds, until the author sets one. */
const DEFAULT_MILESTONE_DEADLINE_SEC = 60

/**
 * Set milestone `id`'s type. `regular` drops the field (the default); `timed`
 * gets a default deadline, and any other type loses it, since boot refuses a
 * timed milestone without one and a deadline anywhere else. Unknown id is a no-op.
 */
export function setMilestoneType(tree: TreeFile, id: string, type: MilestoneTypeMut): void {
  const milestone = tree.milestones.find((m) => m.id === id)
  if (!milestone) return
  if (type === 'regular') delete milestone.type
  else milestone.type = type
  if (type === 'timed') milestone.untilSec ??= DEFAULT_MILESTONE_DEADLINE_SEC
  else delete milestone.untilSec
}

/** Set a timed milestone's deadline. Not timed, or unknown id, is a no-op. */
export function setMilestoneDeadline(tree: TreeFile, id: string, untilSec: number): void {
  const milestone = tree.milestones.find((m) => m.id === id)
  if (milestone?.type === 'timed') milestone.untilSec = untilSec
}

/** Milestone `id`'s reward effects (empty when none or unknown). */
export function milestoneEffects(tree: TreeFile, id: string): EffectRefMut[] {
  return tree.milestones.find((m) => m.id === id)?.reward.effects ?? []
}

/** Replace milestone `id`'s reward effects. Unknown id is a no-op. */
export function setMilestoneEffects(tree: TreeFile, id: string, effects: EffectRefMut[]): void {
  const milestone = tree.milestones.find((m) => m.id === id)
  if (milestone) milestone.reward.effects = effects
}
