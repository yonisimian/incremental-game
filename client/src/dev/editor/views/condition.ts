/**
 * The condition picker, shared by a milestone's condition and a conditional
 * effect's: what kind of condition, what it names (a resource, or a generator
 * or upgrade, or every one), and the number it asks for. The caller decides
 * which kinds are offered (a milestone takes only the ones that never drop
 * through spending) and owns where the condition is written back.
 */

import type { TreeFile } from '@game/shared'
import { defaultCondition, grantKeys, type ConditionMut } from '../model.js'
import { grantLabels } from './grants.js'
import { el, labeledInput } from './dom.js'

/** A condition kind as the picker titles it. */
export interface ConditionTypeOption {
  readonly type: ConditionMut['type']
  readonly label: string
}

/** Every condition kind, in the order the picker lists them. */
export const ALL_CONDITION_TYPES: readonly ConditionTypeOption[] = [
  { type: 'earned', label: 'Earn a resource' },
  { type: 'generators', label: 'Own generators' },
  { type: 'upgrades', label: 'Own upgrade levels' },
  { type: 'clicks', label: 'Click' },
  { type: 'attacks', label: 'Launch attacks' },
  { type: 'generatorsBought', label: 'Buy generators' },
  { type: 'upgradesBought', label: 'Buy upgrade levels' },
  { type: 'holding', label: 'Hold a resource' },
  { type: 'production', label: 'Produce a resource per second' },
  { type: 'peakCps', label: 'Reach a peak CPS' },
]

/** The value of the "what" select that means every generator or upgrade. */
const ANY = ''

/** Which named thing a condition of each kind points at, if any. */
function conditionSubject(condition: ConditionMut): 'resources' | 'generators' | 'upgrades' | null {
  if ('resource' in condition) return 'resources'
  switch (condition.type) {
    case 'generators':
    case 'generatorsBought':
      return 'generators'
    case 'upgrades':
    case 'upgradesBought':
      return 'upgrades'
    default:
      return null
  }
}

/**
 * One line of controls for `initial`: its kind (from `types`), what it
 * names, and the number. Each edit calls `write` with the new condition; a
 * change of kind or subject then calls `render`, since the line's shape may
 * change with it. The number commits without a render, so later edits build on
 * the last committed condition, not the one the row opened with.
 */
export function buildConditionRow(
  tree: TreeFile,
  initial: ConditionMut,
  types: readonly ConditionTypeOption[],
  write: (next: ConditionMut) => void,
  render: () => void,
): HTMLElement {
  let condition = initial
  const commit = (next: ConditionMut): void => {
    condition = next
    write(next)
  }
  const line = el('div', 'ed-attack-cost-row')

  const typeSelect = el('select', 'ed-input')
  for (const { type, label } of types) {
    const opt = el('option', undefined, label)
    opt.value = type
    typeSelect.append(opt)
  }
  typeSelect.value = condition.type
  typeSelect.addEventListener('change', () => {
    commit(defaultCondition(tree, typeSelect.value as ConditionMut['type']))
    render()
  })
  line.append(typeSelect)

  const subject = conditionSubject(condition)
  if (subject) {
    const whatSelect = el('select', 'ed-input')
    if (subject !== 'resources') {
      const any = el(
        'option',
        undefined,
        subject === 'generators' ? 'any generator' : 'any upgrade',
      )
      any.value = ANY
      whatSelect.append(any)
    }
    const named =
      'resource' in condition
        ? condition.resource
        : 'generator' in condition
          ? (condition.generator ?? ANY)
          : 'upgrade' in condition
            ? (condition.upgrade ?? ANY)
            : ANY
    const labels = grantLabels(tree, subject)
    for (const key of grantKeys(tree, subject)) {
      const opt = el('option', undefined, labels.get(key) ?? key)
      opt.value = key
      whatSelect.append(opt)
    }
    whatSelect.value = named
    whatSelect.addEventListener('change', () => {
      const key = whatSelect.value
      if ('resource' in condition) commit({ ...condition, resource: key })
      else if (condition.type === 'generators' || condition.type === 'generatorsBought') {
        const { generator: _drop, ...rest } = condition
        commit(key === ANY ? rest : { ...rest, generator: key })
      } else if (condition.type === 'upgrades' || condition.type === 'upgradesBought') {
        const { upgrade: _drop, ...rest } = condition
        commit(key === ANY ? rest : { ...rest, upgrade: key })
      }
      render()
    })
    line.append(whatSelect)
  }

  const counted = 'count' in condition
  const current = 'count' in condition ? condition.count : condition.amount
  const target = labeledInput('number', String(current), 'ed-input ed-input-num')
  target.step = counted ? '1' : 'any'
  target.min = counted ? '1' : '0'
  let last = current
  target.addEventListener('change', () => {
    const n = Number(target.value)
    if (!(Number.isFinite(n) && n > 0) || (counted && !Number.isInteger(n))) {
      target.value = String(last)
      return
    }
    last = n
    commit('count' in condition ? { ...condition, count: n } : { ...condition, amount: n })
  })
  line.append(target)

  return line
}
