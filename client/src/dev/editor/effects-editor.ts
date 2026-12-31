/**
 * Reusable effects editor — renders the add/remove/edit UI for a list of effect
 * refs, with each effect's form generated from its registered zod param schema.
 * Shared by the upgrade-node inspector and the attacks view, so both author
 * effects identically. The host owns *where* the effects live (a tree node's
 * `effects`, an attack's `effects`, …) via `getEffects`/`setEffects`; this module
 * owns the form rendering and validation.
 */

import {
  addressableSourcesFor,
  ALL_GENERATORS_FIELD,
  addressableTargetsFor,
  ATTACK_STATS,
  CONDITIONAL_EFFECT,
  attackStatOpsFor,
  attackStatsFor,
  purchaseTargetsFor,
  enemyDataKeysFor,
  enemyDebuffTargetsFor,
  enemyStatKeysFor,
  NON_RESOURCE_INTEL_KEYS,
  isEffectAllowedOn,
  isTimeEffectType,
  listEffectTypes,
  resolveEffect,
  UNLOCKABLE_SYSTEMS,
  type AttackStat,
  type AttackStatOp,
  type EffectHost,
  type TreeFile,
} from '@game/shared'

import {
  defaultParamsForEffect,
  describeEffectSchema,
  matchVariant,
  type EffectFormSpec,
  type FieldSpec,
  type VariantSpec,
} from './effect-schema.js'
import { describeEffectRef } from './effect-preview.js'
import {
  asConditional,
  collectIds,
  defaultCondition,
  walkPositioned,
  type ConditionalMut,
} from './model.js'
import { ALL_CONDITION_TYPES, buildConditionRow } from './views/condition.js'
import { ALL_PANELS } from '../../ui/mode-ui.js'
import { el, field } from './views/dom.js'

/** A single effect ref: a `type` discriminant plus inline params. */
interface EffectEntry {
  readonly type: string
  readonly [param: string]: unknown
}

/**
 * Where the edited effects live. The editor reads via `getEffects` and persists
 * via `setEffects`, which the host implements to write the new array back and
 * mark the document dirty (and re-render anything derived from it).
 */
export interface EffectsHost {
  readonly tree: TreeFile
  /**
   * Which host these effects live on. The "+ effect" picker offers only the
   * effects legal there, so an effect no consumer would ever read — a steal on
   * an upgrade, a production bonus on an attack — can't be authored in the first
   * place (`validateModeDefinition` rejects it at load either way).
   */
  readonly effectHost: EffectHost
  /**
   * For a conditional's branch: the host the conditional itself sits on. A
   * branch effect must be legal there as well as on `'conditional'`.
   */
  readonly outerHost?: EffectHost
  /** The section's title; "Effects" by default. */
  readonly title?: string
  getEffects(): readonly EffectEntry[]
  setEffects(next: EffectEntry[]): void
}

/** The slice of a zod issue the form reads to place and phrase a complaint. */
interface ParamIssue {
  readonly code: string
  readonly message: string
  readonly path: readonly PropertyKey[]
  readonly minimum?: number | bigint
  readonly maximum?: number | bigint
  readonly inclusive?: boolean
  readonly expected?: string
  readonly values?: readonly unknown[]
  /** Per-union-option issues, for an `invalid_union`. */
  readonly errors?: readonly (readonly ParamIssue[])[]
}

/** zod's `safeParse` is all this module needs from a resolved effect schema. */
interface ScalarSchema {
  safeParse(value: unknown): { success: boolean; error?: { issues: readonly ParamIssue[] } }
}

function paramsOf(ref: EffectEntry): Record<string, unknown> {
  return Object.fromEntries(Object.entries(ref).filter(([key]) => key !== 'type'))
}

/**
 * One picker option: a bare key (label = key) or an explicit value/label pair
 * (so catalog-driven fields can show a human description while storing the key).
 */
export type EffectFieldOption = string | { readonly value: string; readonly label: string }

/**
 * Fixed option set for an effect's string param, or `undefined` to render a free
 * text input. The effect schema (`z.string()`) carries no enum, so id-referencing
 * fields are mapped here — a UI-only concern: `generatorCost`'s `generator` picks
 * from the tree's generators (`generatorLimit`'s from the limited ones),
 * `upgradeCost`'s `category` from its categories, `panelUnlock`'s `panel` from
 * the known panels, and
 * `unlockAttack`'s and `attackStat`'s `attack` from the tree's attacks, and
 * `accessEnemyData`'s `data` from the tree's resource keys (stockpile) plus a
 * `:rate` variant per resource (per-second production) and the non-resource
 * intel keys (peak CPS, purchases), `stealResource`'s `resource` from the
 * tree's resource keys, and `stealGenerator`'s `generator` from its generators.
 * `relativeModifier`'s `field`/`source` come from the
 * shared addressable-field catalog (labelled), the same set the
 * boot-time validator enforces; `enemyProductionModifier`'s `field` uses the
 * narrower enemy-debuff catalog (resource rates plus click income and highlight
 * factor — generator targets don't apply to a debuff); `enemyCostModifier`'s
 * `target` uses the enemy-cost catalog (a whole scope, or one upgrade /
 * generator by namespaced key), as does `mirrorCostModifier`'s;
 * `mirrorStatModifier`'s `source` uses the enemy-stat catalog and its `field`
 * the enemy-debuff one; and every time-clock effect's `clock` picks from the
 * tree's own node ids.
 *
 * A few option sets depend on a *sibling* param, which is what `params` (the
 * ref's current params, minus `type`) is for: `attackStat`'s `stat` drops
 * the active-only stats (`prepareCost`, `prepareTime`, `duration`, `cooldown`)
 * once `attack` names a passive attack, since a passive attack is never
 * activated and has none of them. See
 * {@link OPTION_SOURCE_FIELDS} for how the form re-resolves after such an edit.
 *
 * Exported for testing: every id-referencing param should resolve to a picker,
 * so free text can never author a key the boot-time validator would reject.
 */
export function effectFieldOptions(
  tree: TreeFile,
  effectType: string,
  fieldKey: string,
  params?: Readonly<Record<string, unknown>>,
): readonly EffectFieldOption[] | undefined {
  if (effectType === 'attackStat' && fieldKey === 'op') {
    // Which ops the chosen stat accepts (the schema rejects the rest at load),
    // labelled so the *relative* ops can't be misread as the stat's own unit —
    // `add: 5` on prepareTime is a ×6 multiplier, not five seconds.
    return attackStatOpsFor(attackStatOf(params)).map((op) => ({
      value: op,
      label: ATTACK_STAT_OP_LABELS[op],
    }))
  }
  if (effectType === 'batteryStat' && fieldKey === 'op') {
    // The battery's `add` *is* in the stat's own unit (it shifts
    // `BATTERY_DEFAULTS`), so it needs no qualifier — only `mult` is spelled out.
    return [
      { value: 'add', label: 'add' },
      { value: 'mult', label: 'multiply' },
    ]
  }
  if (effectType === 'attackStat' && fieldKey === 'stat') {
    // The attack's own kind decides which stats mean anything on it; until one
    // is picked, the full list.
    const target = params?.attack
    const attack =
      typeof target === 'string' ? tree.attacks.find((a) => a.id === target) : undefined
    return [...attackStatsFor(attack?.kind ?? 'active')]
  }
  if (effectType === 'relativeModifier' && fieldKey === 'source') {
    return addressableSourcesFor(
      tree.resources,
      collectIds(tree),
      tree.generators.map((g) => g.id),
    ).map((f) => ({ value: f.key, label: f.label }))
  }
  if (effectType === 'relativeModifier' && fieldKey === 'field') {
    return addressableTargetsFor(
      tree.resources,
      tree.generators.map((g) => g.id),
    ).map((f) => ({ value: f.key, label: f.label }))
  }
  // A pact's bonus (mirrored or flat) lands on the same targets a debuff may
  // hit (a bonus merges in after generator output is folded, for the same reason).
  if (
    (effectType === 'enemyProductionModifier' ||
      effectType === 'mirrorStatModifier' ||
      effectType === 'pactProductionModifier') &&
    fieldKey === 'field'
  ) {
    return enemyDebuffTargetsFor(tree.resources).map((f) => ({ value: f.key, label: f.label }))
  }
  if (effectType === 'mirrorStatModifier' && fieldKey === 'source') {
    return enemyStatKeysFor(
      tree.resources,
      collectIds(tree),
      tree.generators.map((g) => g.id),
    ).map((f) => ({ value: f.key, label: f.label }))
  }
  // One purchase-target catalog for everything aimed at what a player buys: an
  // attack's inflation or lock, and a pact's mirrored discount naming what the
  // enemy already bought — one spelling per concept.
  if (
    (effectType === 'enemyCostModifier' ||
      effectType === 'enemyPurchaseLock' ||
      effectType === 'mirrorCostModifier') &&
    fieldKey === 'target'
  ) {
    return purchaseTargetsFor(
      collectIds(tree),
      tree.generators.map((g) => g.id),
    ).map((f) => ({ value: f.key, label: f.label }))
  }
  if (
    (effectType === 'generatorCost' || effectType === 'generatorUnlock') &&
    fieldKey === 'generator'
  ) {
    return tree.generators.map((g) => g.id)
  }
  // These two may also name every generator at once, as `'allGenerators'`.
  if (
    (effectType === 'generatorRefund' || effectType === 'sellSurge') &&
    fieldKey === 'generator'
  ) {
    return [
      { value: ALL_GENERATORS_FIELD, label: 'All generators' },
      ...tree.generators.map((g) => ({ value: g.id, label: g.id })),
    ]
  }
  if (effectType === 'generatorLimit' && fieldKey === 'generator') {
    // Only a generator with a limit can have it raised (boot rejects the rest).
    return tree.generators.filter((g) => g.limit !== undefined).map((g) => g.id)
  }
  if (effectType === 'upgradeCost' && fieldKey === 'category') {
    return tree.categories.map((c) => c.id)
  }
  if (effectType === 'panelUnlock' && fieldKey === 'panel') {
    return ALL_PANELS.map((p) => p.id)
  }
  if (effectType === 'systemUnlock' && fieldKey === 'system') {
    return [...UNLOCKABLE_SYSTEMS]
  }
  if (effectType === 'accessEnemyData' && fieldKey === 'data') {
    return [...tree.resources.flatMap((key) => enemyDataKeysFor(key)), ...NON_RESOURCE_INTEL_KEYS]
  }
  if ((effectType === 'unlockAttack' || effectType === 'attackStat') && fieldKey === 'attack') {
    return tree.attacks.map((a) => a.id)
  }
  if (effectType === 'stealResource' && fieldKey === 'resource') {
    return tree.resources
  }
  if (effectType === 'stealGenerator' && fieldKey === 'generator') {
    return tree.generators.map((g) => g.id)
  }
  if (effectType === 'unlockPact' && fieldKey === 'pact') {
    return tree.pacts.map((p) => p.id)
  }
  // Every time-clock effect names the upgrade whose purchase starts the clock, so
  // the picker is the tree's own node ids — the same set `validateModeDefinition`
  // checks the ref against.
  if (isTimeEffectType(effectType) && fieldKey === 'clock') {
    return collectIds(tree)
  }
  // `upgradeLimit` raises another node's level limit, so it picks from the
  // nodes that have one: `validateUpgradeLimits` rejects an unlimited target.
  // A note under the picker says so (see `FIELD_HINTS`).
  if (effectType === 'upgradeLimit' && fieldKey === 'upgrade') {
    return walkPositioned(tree)
      .filter((p) => p.node.purchaseLimit !== null)
      .map((p) => p.node.id)
  }
  // `baseModifier` and the time clock's payout target the same production catalog
  // the boot-time validator enforces: each resource's global rate (`rK`) and
  // isolated base producer (`bK`), each generator, plus the `clickIncome` special.
  if (
    (effectType === 'baseModifier' ||
      effectType === 'timeScaledModifier' ||
      effectType === 'sellSurge') &&
    fieldKey === 'field'
  ) {
    return addressableTargetsFor(
      tree.resources,
      tree.generators.map((g) => g.id),
    ).map((f) => ({ value: f.key, label: f.label }))
  }
  return undefined
}

/** How each `attackStat` operator is titled in the form. */
const ATTACK_STAT_OP_LABELS: Readonly<Record<AttackStatOp, string>> = {
  add: '+ to multiplier',
  mult: '× multiplier',
  offset: 'offset (seconds)',
}

/** The `attackStat` stat a ref's params name, defaulting to the first one. */
function attackStatOf(params?: Readonly<Record<string, unknown>>): AttackStat {
  const stat = params?.stat
  const known: readonly string[] = ATTACK_STATS
  return typeof stat === 'string' && known.includes(stat) ? (stat as AttackStat) : ATTACK_STATS[0]
}

/**
 * Per effect type, the params whose value *narrows another param's* option set —
 * so editing one must re-resolve the rest of the block.
 *
 * `attackStat` is the only case today: once `attack` names a passive attack, the
 * stats an active attack alone can use (`prepareCost`, `prepareTime`,
 * `duration`, `cooldown`) leave the
 * `stat` picker, and a stat already selected has to go with them — otherwise the
 * form would keep writing a combination `validateModeDefinition` refuses to boot
 * on, which the author only discovers as a startup error.
 */
const OPTION_SOURCE_FIELDS: Record<string, readonly string[]> = {
  // A chain, resolved in schema order: `attack` narrows `stat` (a passive attack
  // has no prepare cost or delay), and `stat` in turn narrows `op` (only the
  // time stats have a unit an `offset` can shift). `repairOptionValues` walks
  // the fields in that same order, so one edit can cascade through both.
  attackStat: ['attack', 'stat'],
}

/** The stored value of a picker option. */
function optionValue(option: EffectFieldOption): string {
  return typeof option === 'string' ? option : option.value
}

/**
 * Display names for param keys whose schema spelling reads worse than the thing
 * it names. Presentation only — the stored key is untouched.
 */
const FIELD_LABELS: Record<string, string> = {
  op: 'operator',
}

/** A param's display name, without the form's `(optional)` suffix. */
function fieldName(key: string): string {
  return FIELD_LABELS[key] ?? key
}

/** How a param is titled in the form. */
function fieldLabel(spec: FieldSpec): string {
  const name = fieldName(spec.key)
  return spec.optional ? `${name} (optional)` : name
}

function formatParamValue(value: unknown): string {
  return typeof value === 'string' ? `'${value}'` : String(value)
}

/**
 * Phrase a schema issue about one param so it names the param and the value it
 * holds — zod's stock messages ("Too small: expected number to be >0") say
 * neither. A `custom` issue is an effect's own guard, which already does.
 *
 * Exported for testing.
 */
export function describeParamIssue(issue: ParamIssue, key: string, value: unknown): string {
  const name = fieldName(key)
  const got = `; got ${formatParamValue(value)}`
  switch (issue.code) {
    case 'too_small':
      if (issue.minimum !== undefined) {
        return `${name} must be ${issue.inclusive ? '≥' : '>'} ${issue.minimum}${got}`
      }
      break
    case 'too_big':
      if (issue.maximum !== undefined) {
        return `${name} must be ${issue.inclusive ? '≤' : '<'} ${issue.maximum}${got}`
      }
      break
    case 'invalid_type':
      if (value === undefined) return `${name} is required`
      if (issue.expected === 'int') return `${name} must be a whole number${got}`
      if (issue.expected) return `${name} must be a ${issue.expected}${got}`
      break
    case 'invalid_value':
      if (issue.values) {
        return `${name} must be one of ${issue.values.map(formatParamValue).join(', ')}${got}`
      }
      break
    case 'custom':
      return issue.message
  }
  return `${name}: ${issue.message}`
}

/**
 * Re-resolve every option-bearing field of `values` and snap any value the
 * narrowed options no longer offer to the first one they do.
 *
 * Only called after an {@link OPTION_SOURCE_FIELDS} edit, so it can't touch the
 * "unrecognized value preserved as its own option" path that a since-removed id
 * relies on during ordinary editing.
 */
function repairOptionValues(
  tree: TreeFile,
  effectType: string,
  variant: VariantSpec,
  values: Record<string, unknown>,
): Record<string, unknown> {
  const next = { ...values }
  for (const spec of variant.fields) {
    if (spec.kind !== 'string') continue
    const options = effectFieldOptions(tree, effectType, spec.key, next)
    if (!options || options.length === 0) continue
    const current = next[spec.key]
    if (typeof current !== 'string') continue
    if (!options.some((option) => optionValue(option) === current)) {
      next[spec.key] = optionValue(options[0])
    }
  }
  return next
}

/**
 * Mirror a `value` an option repair has just invalidated.
 *
 * Snapping a picker can change what the block's number *means*: `attackStat`'s
 * legal range follows the stat, so re-pointing a ×0.5 discount at `power` — a
 * stat that may only grow — leaves a number the schema rejects, and the edit
 * would silently fail to save. Every op has an exact opposite (`mult` inverts,
 * `add` and `offset` negate), so the mirrored value is the same-sized change the
 * other way: ×0.5 becomes ×2, -1s becomes +1s.
 *
 * Only reached after an {@link OPTION_SOURCE_FIELDS} edit or a `drawback` toggle
 * (which flips the direction every guarded number must move), and only when
 * the block no longer parses — an authored number is never rewritten while it
 * is still legal. If the mirror does not parse either (a `0`, whose opposite is
 * itself), the value stands and the error line says why.
 */
function repairGuardedValue(
  schema: ScalarSchema,
  values: Record<string, unknown>,
): Record<string, unknown> {
  if (schema.safeParse(values).success) return values
  const mirrored = mirrorGuardedValues(values)
  return schema.safeParse(mirrored).success ? mirrored : values
}

/**
 * The param whose tick flips which way an effect's value must move: the cost
 * half of a trade-off upgrade (see `guardHeldModifierValue` and its siblings).
 */
const DRAWBACK_FIELD = 'drawback'

const DRAWBACK_TIP =
  'Cost half of a trade-off: this effect must hurt the buyer. Mention it in the upgrade’s description.'

/**
 * `values` with every guarded number turned into the same-sized change the
 * other way: a factor inverts (a `mult` op, a `multiplicative` stage, a cost
 * factor), anything else negates. A `0` is its own opposite and stays.
 */
function mirrorGuardedValues(values: Record<string, unknown>): Record<string, unknown> {
  const next = { ...values }
  for (const key of ['value', 'costFactor', 'scalingFactor']) {
    const n = next[key]
    if (typeof n !== 'number' || n === 0) continue
    const factor = key !== 'value' || values.op === 'mult' || values.stage === 'multiplicative'
    next[key] = factor ? 1 / n : -n
  }
  return next
}

function buildEffectField(
  spec: FieldSpec,
  current: unknown,
  onChange: () => void,
  options?: readonly EffectFieldOption[],
): { row: HTMLElement; read: () => unknown } {
  const label = fieldLabel(spec)
  if (spec.kind === 'boolean') {
    const input = el('input', 'ed-input ed-effect-check')
    input.type = 'checkbox'
    input.checked = current === true || (current === undefined && spec.defaultValue === true)
    input.addEventListener('change', onChange)
    return { row: field(label, input), read: () => input.checked }
  }
  // A string field with a fixed option set renders as a picker: host-supplied
  // options (e.g. the `generatorCost` effect's `generator`) or the field's own
  // enum members (e.g. the `baseModifier` effect's `stage`). Options are either
  // bare keys or value/label pairs (e.g. `relativeModifier`'s catalog-driven
  // source/field, which show a description but store the key). An unrecognized
  // current value (a since-removed id) is preserved as its own option rather
  // than silently lost. An optional field leads with a blank option, which
  // reads back as unset, so a choice can be cleared again.
  const rawOptions = options ?? spec.options
  if (spec.kind === 'string' && rawOptions) {
    const selectOptions = rawOptions.map((o) =>
      typeof o === 'string' ? { value: o, label: o } : o,
    )
    const select = el('select', 'ed-input')
    const value = typeof current === 'string' ? current : ''
    if (spec.optional) {
      const blank = el('option', undefined, EMPTY_OPTION_LABEL)
      blank.value = ''
      select.append(blank)
    }
    if (value !== '' && !selectOptions.some((o) => o.value === value)) {
      const opt = el('option', undefined, `${value} (unknown)`)
      opt.value = value
      select.append(opt)
    }
    for (const { value: optValue, label: optLabel } of selectOptions) {
      const opt = el('option', undefined, optLabel)
      opt.value = optValue
      select.append(opt)
    }
    // Select by assigning the *select's* value once every option is in place,
    // rather than flagging an option as `selected` before insertion — browsers
    // honor a pre-insertion flag, happy-dom does not, and this says what it means
    // either way. An absent value leaves the browser's own default: the first
    // option, which is the blank one on an optional field.
    if (value !== '') select.value = value
    select.addEventListener('change', onChange)
    return {
      row: field(label, select),
      read: () => (select.value === '' ? undefined : select.value),
    }
  }
  const input = el('input', 'ed-input')
  input.type = spec.kind === 'number' ? 'number' : 'text'
  const initial = current ?? spec.defaultValue
  if (typeof initial === 'number' || typeof initial === 'string' || typeof initial === 'boolean') {
    input.value = String(initial)
  }
  input.addEventListener('change', onChange)
  const read = (): unknown => {
    const raw = input.value.trim()
    if (raw === '') return undefined
    return spec.kind === 'number' ? Number(raw) : raw
  }
  return { row: field(label, input), read }
}

function buildEffectBlock(
  host: EffectsHost,
  ref: EffectEntry,
  index: number,
  rerender: () => void,
): HTMLElement {
  const block = el('div', 'ed-effect')
  const header = el('div', 'ed-effect-header ed-row')
  header.append(el('strong', 'ed-effect-type', ref.type))
  // The `drawback` param renders as this header toggle rather than a form row.
  const drawbackToggle = el('button', 'ed-effect-drawback', 'Drawback')
  drawbackToggle.type = 'button'
  drawbackToggle.hidden = true
  drawbackToggle.dataset.tip = DRAWBACK_TIP
  header.append(drawbackToggle)
  const markDrawback = (values: Readonly<Record<string, unknown>>): void => {
    const drawback = values[DRAWBACK_FIELD] === true
    drawbackToggle.setAttribute('aria-pressed', String(drawback))
    block.classList.toggle('ed-effect--drawback', drawback)
  }
  markDrawback(ref)
  const remove = el('button', 'ed-btn ed-btn-remove', '✕')
  remove.type = 'button'
  remove.addEventListener('click', () => {
    host.setEffects(host.getEffects().filter((_, j) => j !== index))
    rerender()
  })
  header.append(remove)
  block.append(header)

  const conditional = asConditional(ref)
  if (conditional) {
    block.append(...buildConditionalBody(host, conditional, index, rerender))
    return block
  }

  const def = resolveEffect(ref.type)
  if (!def) {
    block.append(el('p', 'ed-hint', 'Unknown effect type — not editable.'))
    return block
  }
  let spec: EffectFormSpec
  try {
    spec = describeEffectSchema(def.schema)
  } catch {
    block.append(el('p', 'ed-hint', 'Effect schema not editable.'))
    return block
  }
  const schema: ScalarSchema = def.schema

  let params = paramsOf(ref)
  let variant = matchVariant(spec, params)
  let drawbackOn = false
  const reads = new Map<string, () => unknown>()
  const collect = (): Record<string, unknown> => {
    const out: Record<string, unknown> = {}
    for (const [key, read] of reads) {
      const value = read()
      if (value !== undefined) out[key] = value
    }
    return out
  }
  const fieldsWrap = el('div', 'ed-fields')
  // Issues about one param sit under that param's row; the block-level line is
  // for the rest (a cross-field rule like "set at least one of…").
  const error = el('p', 'ed-error')
  const fieldErrors = new Map<string, HTMLElement>()
  // What the authored params actually resolve to, for the refs whose numbers are
  // two abstractions from the outcome (see `describeEffectRef`). Empty for every
  // other effect, so the row simply collapses.
  const preview = el('p', 'ed-hint ed-effect-preview')

  const renderPreview = (values: Record<string, unknown>): void => {
    preview.textContent = describeEffectRef(host.tree, { type: ref.type, ...values }) ?? ''
  }

  const clearErrors = (): void => {
    error.textContent = ''
    for (const line of fieldErrors.values()) line.textContent = ''
  }

  /** Report (or clear) the schema's complaints about `values`, each under its param. */
  const showError = (values: Record<string, unknown>): boolean => {
    clearErrors()
    const result = schema.safeParse(values)
    if (result.success) return true
    // A union that no option accepted nests each option's issues; the form is
    // editing one option, so those are the ones to show.
    const issues = (result.error?.issues ?? []).flatMap((issue) =>
      issue.code === 'invalid_union' && issue.errors?.[variant.index]
        ? issue.errors[variant.index]
        : [issue],
    )
    for (const issue of issues) {
      const key = issue.path[0]
      const line = typeof key === 'string' ? fieldErrors.get(key) : undefined
      if (line && typeof key === 'string') {
        line.textContent ||= describeParamIssue(issue, key, values[key])
      } else {
        error.textContent ||= issue.message
      }
    }
    if (!issues.length) error.textContent = 'Invalid params'
    return false
  }

  const writeFrom = (values: Record<string, unknown>, silent = false): void => {
    renderPreview(values)
    markDrawback(values)
    if (!showError(values)) {
      if (silent) clearErrors()
      return
    }
    host.setEffects(
      host.getEffects().map((r, j) => (j === index ? { type: ref.type, ...values } : r)),
    )
  }

  const buildFields = (): void => {
    fieldsWrap.replaceChildren()
    fieldErrors.clear()
    reads.clear()
    drawbackOn = params[DRAWBACK_FIELD] === true
    drawbackToggle.hidden = !variant.fields.some((f) => f.key === DRAWBACK_FIELD)
    const sources = OPTION_SOURCE_FIELDS[ref.type] ?? []
    for (const fieldSpec of variant.fields) {
      if (fieldSpec.key === DRAWBACK_FIELD) {
        reads.set(DRAWBACK_FIELD, () => (drawbackOn ? true : undefined))
        continue
      }
      const { row, read } = buildEffectField(
        fieldSpec,
        params[fieldSpec.key],
        () => {
          // A field the block's *other* option sets depend on (`attackStat`'s
          // `attack`): re-resolve them and rebuild, so a choice the new options
          // no longer offer can't stay selected and reach the tree file.
          if (sources.includes(fieldSpec.key)) {
            params = repairGuardedValue(
              schema,
              repairOptionValues(host.tree, ref.type, variant, collect()),
            )
            buildFields()
            writeFrom(params)
            return
          }
          writeFrom(collect())
        },
        effectFieldOptions(host.tree, ref.type, fieldSpec.key, params),
      )
      reads.set(fieldSpec.key, read)
      const hint = effectFieldHint(ref.type, fieldSpec.key)
      if (hint) row.append(el('p', 'ed-hint', hint))
      const line = el('p', 'ed-error ed-field-error')
      fieldErrors.set(fieldSpec.key, line)
      row.append(line)
      fieldsWrap.append(row)
    }
  }
  // Toggling flips the direction the value must move, so the number authored
  // for the old side is now wrong by design: mirror it (×2 becomes ×0.5, +1
  // becomes -1) rather than leave a block that refuses to save.
  drawbackToggle.addEventListener('click', () => {
    drawbackOn = !drawbackOn
    params = repairGuardedValue(schema, collect())
    buildFields()
    writeFrom(params)
  })
  buildFields()
  renderPreview(params)
  // Report what the block already holds, rather than waiting for an edit: a ref
  // the schema rejects — seeded by an older add button, hand-edited, or left
  // behind by a guard that has since tightened — is one the mode refuses to boot
  // on, and the author should meet it here rather than at startup.
  showError(params)

  if (spec.variants.length > 1) {
    const variantSelect = el('select', 'ed-input')
    for (const option of spec.variants) {
      const opt = el('option', undefined, option.label)
      opt.value = String(option.index)
      if (option.index === variant.index) opt.selected = true
      variantSelect.append(opt)
    }
    variantSelect.addEventListener('change', () => {
      const picked = spec.variants.find((v) => v.index === Number(variantSelect.value))
      if (!picked) return
      variant = picked
      // Seeded through the same candidate probe the add button uses, so
      // switching shape lands on params the variant's own guards accept.
      params = defaultParamsForEffect({ variants: [picked] }, (p) => schema.safeParse(p).success)
      buildFields()
      // Seeded defaults for a stricter variant (e.g. an empty required id) may
      // not parse yet; persist if valid but don't flash an error before the
      // user has touched the new fields.
      writeFrom(params, true)
    })
    block.append(field('Shape', variantSelect))
  }

  block.append(fieldsWrap, preview, error)
  return block
}

/**
 * A conditional effect's form: its condition, then one nested effects section
 * per branch. Its schema holds lists of effects, which the generated form can't
 * draw. A conditional with no `then` effect is refused at boot, so removing the
 * last one is reported and not written.
 */
function buildConditionalBody(
  host: EffectsHost,
  ref: ConditionalMut,
  index: number,
  rerender: () => void,
): HTMLElement[] {
  // Read back on every edit: the branches and the condition are edited apart.
  const current = (): ConditionalMut => asConditional(host.getEffects()[index]) ?? ref
  const write = (next: ConditionalMut): void => {
    host.setEffects(host.getEffects().map((r, j) => (j === index ? next : r)))
  }
  const error = el('p', 'ed-error ed-field-error')

  const condition = buildConditionRow(
    host.tree,
    ref.condition,
    ALL_CONDITION_TYPES,
    (next) => {
      write({ ...current(), condition: next })
    },
    rerender,
  )

  const shared = {
    tree: host.tree,
    effectHost: 'conditional',
    outerHost: host.effectHost,
  } as const
  const then = buildEffectsSection({
    ...shared,
    title: 'While it holds',
    getEffects: () => current().then,
    setEffects: (next) => {
      error.textContent =
        next.length === 0 ? 'A conditional needs at least one effect while it holds.' : ''
      if (next.length > 0) write({ ...current(), then: next })
    },
  })
  const otherwise = buildEffectsSection({
    ...shared,
    title: 'Otherwise (optional)',
    getEffects: () => current().otherwise ?? [],
    setEffects: (next) => {
      const { otherwise: _drop, ...rest } = current()
      write(next.length > 0 ? { ...rest, otherwise: next } : rest)
    },
  })
  return [field('Condition', condition), then, error, otherwise]
}

/** What "+ effect" adds for a conditional: a condition and one bonus to hold, ready to edit. */
function defaultConditional(tree: TreeFile): ConditionalMut {
  return {
    type: CONDITIONAL_EFFECT,
    condition: defaultCondition(tree, 'generators'),
    then: [{ type: 'baseModifier', stage: 'additive', field: tree.scoreResource, value: 1 }],
  }
}

/**
 * A note shown under one effect's param, keyed `type.field`: for a picker whose
 * options are filtered, so an empty or short list says why.
 */
const FIELD_HINTS: Readonly<Record<string, string>> = {
  'upgradeLimit.upgrade':
    'Only upgrades with a level limit are listed: an unlimited upgrade has no limit to raise.',
  'generatorLimit.generator':
    'Generators without a limit are not listed: give one a limit in Generators first.',
}

/** What an optional picker's blank option says: leaving the param unset. */
const EMPTY_OPTION_LABEL = '(none)'

/** The note under `effectType`'s `fieldKey` param, if it has one. Exported for testing. */
export function effectFieldHint(effectType: string, fieldKey: string): string | undefined {
  return FIELD_HINTS[`${effectType}.${fieldKey}`]
}

/** A picker group: a label and the effect types to list under it. */
export interface EffectGroup {
  readonly label: string
  readonly types: readonly string[]
}

/**
 * Display grouping for the "+ effect" picker — a UI-only authoring affordance.
 * The registry stays the source of *which* effects exist (`listEffectTypes`);
 * this table only decides how to *present* them. Any registered type not named
 * here falls into a trailing sorted "Other" group (see {@link groupEffectTypes}),
 * so a newly-registered effect is never silently hidden.
 */
export const EFFECT_GROUPS: readonly EffectGroup[] = [
  { label: 'Production', types: ['baseModifier', 'relativeModifier', 'enemyProductionModifier'] },
  { label: 'Conditions', types: [CONDITIONAL_EFFECT] },
  { label: 'Upgrades', types: ['upgradeCost'] },
  {
    label: 'Highlight',
    types: ['highlightMultiplier', 'highlightSurge', 'batteryStat', 'batteryBand'],
  },
  {
    label: 'Generators',
    types: [
      'generatorCost',
      'generatorUnlock',
      'generatorLimit',
      'generatorRefund',
      'sellSurge',
      'lowerTierBoost',
      'dominantGenerator',
      'balancedGenerators',
    ],
  },
  {
    label: 'Unlocks',
    types: [
      'panelUnlock',
      'systemUnlock',
      'unlockAttack',
      'unlockPact',
      'accessEnemyData',
      'upgradeLimit',
    ],
  },
  {
    label: 'Offense',
    types: [
      'stealResource',
      'stealGenerator',
      'revertResources',
      'shiftEnemyHighlight',
      'enemyCostModifier',
      'enemyPurchaseLock',
      'enemyRefundModifier',
      'attackStat',
      'attackSlots',
    ],
  },
  { label: 'Defense', types: ['attackAlert'] },
  {
    label: 'Pacts',
    types: [
      'mirrorCostModifier',
      'mirrorStatModifier',
      'pactProductionModifier',
      'partnerAutoClick',
      'pactSlots',
    ],
  },
  {
    label: 'Time clock',
    types: ['timeScaledModifier', 'timeFactorBoost', 'timeRetroactive'],
  },
]

/**
 * Partition `available` effect types into display groups by {@link EFFECT_GROUPS}
 * membership, preserving each group's declared order. Any type not named in a
 * group lands in a trailing sorted "Other" group. Empty groups are omitted, so
 * every input type appears exactly once across the result.
 */
export function groupEffectTypes(available: readonly string[]): EffectGroup[] {
  const pool = new Set(available)
  const groups: EffectGroup[] = []
  for (const { label, types } of EFFECT_GROUPS) {
    const present = types.filter((t) => pool.delete(t))
    if (present.length > 0) groups.push({ label, types: present })
  }
  if (pool.size > 0) groups.push({ label: 'Other', types: [...pool].sort() })
  return groups
}

/** Build the full effects section (list + add control) for a host. */
export function buildEffectsSection(host: EffectsHost): HTMLElement {
  const section = el('div', 'ed-section')
  section.append(el('h4', 'ed-section-title', host.title ?? 'Effects'))
  const rows = el('div', 'ed-rows')

  const render = (): void => {
    rows.replaceChildren()
    host.getEffects().forEach((ref, index) => {
      rows.append(buildEffectBlock(host, ref, index, render))
    })
  }
  render()

  const types = listEffectTypes().filter(
    (type) =>
      isEffectAllowedOn(type, host.effectHost) &&
      (host.outerHost === undefined || isEffectAllowedOn(type, host.outerHost)),
  )
  const addSelect = el('select', 'ed-input')
  for (const group of groupEffectTypes(types)) {
    const optgroup = document.createElement('optgroup')
    optgroup.label = group.label
    for (const type of group.types) {
      const opt = el('option', undefined, type)
      opt.value = type
      optgroup.append(opt)
    }
    addSelect.append(optgroup)
  }
  const add = el('button', 'ed-btn', '+ effect')
  add.type = 'button'
  add.disabled = types.length === 0
  add.addEventListener('click', () => {
    if (addSelect.value === CONDITIONAL_EFFECT) {
      host.setEffects([...host.getEffects(), defaultConditional(host.tree)])
      render()
      return
    }
    const def = resolveEffect(addSelect.value)
    if (!def) return
    let spec: EffectFormSpec
    try {
      spec = describeEffectSchema(def.schema)
    } catch {
      return
    }
    const schema: ScalarSchema = def.schema
    const params = defaultParamsForEffect(spec, (p) => schema.safeParse(p).success)
    host.setEffects([...host.getEffects(), { type: addSelect.value, ...params }])
    render()
  })

  const addRow = el('div', 'ed-row')
  addRow.append(addSelect, add)
  section.append(rows, addRow)
  return section
}
