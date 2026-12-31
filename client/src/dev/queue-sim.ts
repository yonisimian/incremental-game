/**
 * Queue Simulation tab — author a strategy as an ordered action queue, run it
 * through the shared `simulate()` engine, and chart the result with action
 * markers + a run report.
 *
 * Strategies save/load to JSON files; reference strategies under
 * `shared/strategies/<mode>/` are bundled and listed alongside session ones. A
 * match log (the end screen's export, or the Live tab's) imports as one replay
 * per seat: run with the Timestamps timing it reproduces the round, and the
 * real score is charted beside it.
 */

import {
  MAX_CPS,
  ROUND_DURATION_SEC,
  compareReplay,
  getModeFlavor,
  matchLogToStrategy,
  simulate,
  validateStrategyForMode,
} from '@game/shared'
import type {
  GameMode,
  MatchLog,
  ModeDefinition,
  PlayerLog,
  QueueStrategy,
  SimAction,
  SimGoal,
  SimResult,
  SimTiming,
} from '@game/shared'

import { renderChart } from './chart.js'
import type { ChartMarker, ChartPoint, ChartSeries } from './chart.js'
import {
  loadBundledStrategies,
  loadMatchLogFromFile,
  loadStrategyFromFile,
  saveStrategyToFile,
} from './strategy-io.js'
import {
  actionSummary,
  attackOptions,
  cloneStrategy,
  enumerationToQueue,
  generatorOptions,
  makeEmptyStrategy,
  modeDefOf,
  moveAction,
  milestoneOptions,
  pactOptions,
  perkOptions,
  setStrategyPerk,
  resourceOptions,
  upgradeOptions,
} from './queue-model.js'
import type { Option } from './queue-model.js'
import { generateStrategies } from './strategies.js'

// ─── Cross-tab import bridge ─────────────────────────────────────────
//
// The Live tab hands a finished round's match log here. The Queue tab mounts
// lazily, so an import that arrives before the first mount is buffered and
// drained on mount; later imports go straight to the live sink.

let queueImportSink: ((log: MatchLog) => void) | null = null
const pendingImports: MatchLog[] = []

/** Add a match log's replays to the Queue tab's session list (from another dev-panel tab). */
export function importMatchLogToQueue(log: MatchLog): void {
  if (queueImportSink) queueImportSink(log)
  else pendingImports.push(log)
}

/** A replay's real score per second, from its match log. */
type RealSamples = PlayerLog['samples']

/** The Timing control: one of the engine's timings, or both side by side. */
type TimingChoice = SimTiming | 'both'

/** One simulated run, with the real round's samples when it replays one. */
interface Run {
  result: SimResult
  real?: RealSamples
}

const ACTION_KINDS: { value: SimAction['kind']; label: string }[] = [
  { value: 'buy', label: 'Buy upgrade' },
  { value: 'buy_generator', label: 'Buy generator' },
  { value: 'sell_generator', label: 'Sell generator' },
  { value: 'set_highlight', label: 'Set highlight' },
  { value: 'set_click_rate', label: 'Set click rate' },
  { value: 'wait', label: 'Wait' },
  { value: 'activate_attack', label: 'Activate attack' },
  { value: 'activate_pact', label: 'Activate pact' },
  { value: 'claim_milestone', label: 'Claim milestone' },
]

/** Mount the Queue tab into `pane` for mode `modeId` (the dev panel's selected tree). */
export function initQueueSim(pane: HTMLElement, modeId: GameMode): void {
  const mode = modeDefOf(modeId)

  // ── Session state ──
  // Seed with bundled reference strategies for this mode; fall back to one
  // empty scratch strategy so the editor always has a selection.
  const bundled = loadBundledStrategies(modeId)
  const strategies: QueueStrategy[] = bundled.length
    ? bundled
    : [makeEmptyStrategy('Strategy 1', modeId)]
  let selected = 0
  const runChecked = new Set<number>(strategies.map((_, i) => i))
  /** The real round behind each imported replay, for the chart and the report. */
  const realSamples = new WeakMap<QueueStrategy, RealSamples>()
  let editingRow: number | null = null
  // Titles of charts the user has collapsed — persisted across re-runs.
  const collapsedCharts = new Set<string>()

  pane.innerHTML = layout()

  const listEl = pane.querySelector<HTMLDivElement>('#q-list')!
  const nameInput = pane.querySelector<HTMLInputElement>('#q-name')!
  const perksEl = pane.querySelector<HTMLDivElement>('#q-perks')!
  const autoClaimEl = pane.querySelector<HTMLLabelElement>('#q-auto-claim')!
  const autoClaimInput = autoClaimEl.querySelector<HTMLInputElement>('input')!
  autoClaimInput.addEventListener('change', () => {
    if (autoClaimInput.checked) current().autoClaimMilestones = true
    else delete current().autoClaimMilestones
  })
  const tableBody = pane.querySelector<HTMLTableSectionElement>('#q-rows')!
  const kindSelect = pane.querySelector<HTMLSelectElement>('#q-kind')!
  const paramsEl = pane.querySelector<HTMLDivElement>('#q-params')!
  const addBtn = pane.querySelector<HTMLButtonElement>('#q-add')!
  const cancelEditBtn = pane.querySelector<HTMLButtonElement>('#q-cancel-edit')!
  const formError = pane.querySelector<HTMLDivElement>('#q-form-error')!
  const chartsEl = pane.querySelector<HTMLDivElement>('#q-charts')!
  const reportEl = pane.querySelector<HTMLDivElement>('#q-report')!
  const ioStatus = pane.querySelector<HTMLSpanElement>('#q-io-status')!
  const goalSelect = pane.querySelector<HTMLSelectElement>('#q-goal')!
  const goalTimeInput = pane.querySelector<HTMLInputElement>('#q-goal-time')!
  const goalScoreInput = pane.querySelector<HTMLInputElement>('#q-goal-score')!
  const timingSelect = pane.querySelector<HTMLSelectElement>('#q-timing')!

  // Seed the goal inputs from the mode's own authored goals, so changing a
  // mode's default duration / target score (in its tree JSON) is the single
  // source that flows through here too. Fall back to the generic round length /
  // the mode's timed target when a goal type isn't authored.
  const timedGoalDef = mode.goals.find((g) => g.type === 'timed')
  const scoreGoalDef = mode.goals.find((g) => g.type === 'target-score')
  const defaultGoalSeconds =
    timedGoalDef?.type === 'timed' ? timedGoalDef.durationSec : ROUND_DURATION_SEC
  const defaultGoalScore = scoreGoalDef?.type === 'target-score' ? scoreGoalDef.target : 1000
  goalTimeInput.value = String(defaultGoalSeconds)
  goalScoreInput.value = String(defaultGoalScore)

  // Name the actual goal upgrade in the race hint (falls back to generic text).
  const goalUpgrade = mode.upgrades.find((u) => u.goalType === 'buy-upgrade')
  if (goalUpgrade) {
    const goalName =
      getModeFlavor(mode).upgrades.find((u) => u.id === goalUpgrade.id)?.name ?? goalUpgrade.id
    pane.querySelector<HTMLSpanElement>('#q-goal-race-hint')!.textContent =
      `Ends when ${goalName} can be bought (even if it isn't in the queue).`
  }

  // Show only the input relevant to the selected goal kind.
  function syncGoalFields(): void {
    const kind = goalSelect.value
    pane.querySelector('#q-goal-time-wrap')!.classList.toggle('hidden', kind !== 'timed')
    pane.querySelector('#q-goal-score-wrap')!.classList.toggle('hidden', kind !== 'score')
    pane.querySelector('#q-goal-race-hint')!.classList.toggle('hidden', kind !== 'race_to_buy')
  }
  goalSelect.addEventListener('change', syncGoalFields)
  syncGoalFields()

  function buildGoal(): SimGoal {
    switch (goalSelect.value) {
      case 'score': {
        const target = Number(goalScoreInput.value)
        return { kind: 'score', target: target > 0 ? target : defaultGoalScore }
      }
      case 'race_to_buy':
        return { kind: 'race_to_buy' }
      default: {
        const durationSec = Number(goalTimeInput.value)
        return { kind: 'timed', durationSec: durationSec > 0 ? durationSec : defaultGoalSeconds }
      }
    }
  }

  // Populate the kind dropdown + params once.
  kindSelect.innerHTML = ACTION_KINDS.map(
    (k) => `<option value="${k.value}">${k.label}</option>`,
  ).join('')
  renderParams()

  // ── Renders ──
  function current(): QueueStrategy {
    return strategies[selected]
  }

  function renderList(): void {
    listEl.innerHTML = ''
    strategies.forEach((s, i) => {
      const item = document.createElement('div')
      item.className = `q-list-item${i === selected ? ' selected' : ''}`
      const cb = document.createElement('input')
      cb.type = 'checkbox'
      cb.checked = runChecked.has(i)
      cb.title = 'Include in run'
      cb.addEventListener('change', () => {
        if (cb.checked) runChecked.add(i)
        else runChecked.delete(i)
      })
      const name = document.createElement('button')
      name.className = 'q-list-name'
      name.textContent = `${s.name} (${s.actions.length})`
      name.addEventListener('click', () => {
        selected = i
        editingRow = null
        renderAll()
      })
      item.append(
        cb,
        name,
        rowBtn('↑', i === 0, () => {
          reorderStrategy(i, i - 1)
        }),
        rowBtn('↓', i === strategies.length - 1, () => {
          reorderStrategy(i, i + 1)
        }),
      )
      listEl.appendChild(item)
    })
  }

  /** One checkbox per perk the mode defines; none (and no row) without perks. */
  function renderPerks(): void {
    const options = perkOptions(mode)
    perksEl.replaceChildren()
    perksEl.classList.toggle('hidden', options.length === 0)
    if (options.length === 0) return
    const title = document.createElement('span')
    title.textContent = 'Perks'
    perksEl.append(title)
    const held = new Set(current().perks)
    for (const option of options) {
      const label = document.createElement('label')
      if (option.hint) label.title = option.hint
      const cb = document.createElement('input')
      cb.type = 'checkbox'
      cb.checked = held.has(option.value)
      cb.dataset.perk = option.value
      cb.addEventListener('change', () => {
        setStrategyPerk(current(), mode, option.value, cb.checked)
      })
      label.append(cb, ` ${option.label}`)
      perksEl.append(label)
    }
  }

  /** The auto-claim toggle; hidden in a mode without milestones. */
  function renderAutoClaim(): void {
    autoClaimEl.classList.toggle('hidden', milestoneOptions(mode).length === 0)
    autoClaimInput.checked = current().autoClaimMilestones === true
  }

  function renderEditor(): void {
    nameInput.value = current().name
    renderPerks()
    renderAutoClaim()
    tableBody.innerHTML = ''
    const actions = current().actions
    actions.forEach((action, i) => {
      const { kind, target, params } = actionSummary(action, mode)
      const tr = document.createElement('tr')
      if (i === editingRow) tr.className = 'editing'
      tr.innerHTML = `
        <td>${i + 1}</td>
        <td>${kind}</td>
        <td>${target}</td>
        <td>${params}</td>`
      const controls = document.createElement('td')
      controls.className = 'q-row-controls'
      controls.append(
        rowBtn('↑', i === 0, () => {
          reorder(i, i - 1)
        }),
        rowBtn('↓', i === actions.length - 1, () => {
          reorder(i, i + 1)
        }),
        rowBtn('✎', false, () => {
          beginEdit(i)
        }),
        rowBtn('🗑', false, () => {
          deleteRow(i)
        }),
      )
      tr.appendChild(controls)
      tableBody.appendChild(tr)
    })
    if (actions.length === 0) {
      tableBody.innerHTML =
        '<tr><td colspan="5" class="q-empty">No actions yet — add one below.</td></tr>'
    }
    addBtn.textContent = editingRow === null ? 'Add action' : 'Update action'
    cancelEditBtn.classList.toggle('hidden', editingRow === null)
  }

  function renderParams(): void {
    const kind = kindSelect.value as SimAction['kind']
    paramsEl.innerHTML = paramsHtml(kind, mode)
    // wait needs a nested toggle between its two condition kinds
    const condSelect = paramsEl.querySelector<HTMLSelectElement>('#q-wait-cond')
    if (condSelect) {
      condSelect.addEventListener('change', () => {
        const secWrap = paramsEl.querySelector<HTMLElement>('#q-wait-seconds-wrap')!
        const resWrap = paramsEl.querySelector<HTMLElement>('#q-wait-res-wrap')!
        const isSeconds = condSelect.value === 'seconds'
        secWrap.classList.toggle('hidden', !isSeconds)
        resWrap.classList.toggle('hidden', isSeconds)
      })
    }
  }

  function renderAll(): void {
    renderList()
    renderEditor()
  }

  // ── Row helpers ──
  function rowBtn(text: string, disabled: boolean, onClick: () => void): HTMLButtonElement {
    const b = document.createElement('button')
    b.className = 'q-row-btn'
    b.textContent = text
    b.disabled = disabled
    b.addEventListener('click', onClick)
    return b
  }

  function reorder(from: number, to: number): void {
    moveAction(current(), from, to)
    if (editingRow === from) editingRow = to
    else if (editingRow === to) editingRow = from
    renderEditor()
  }

  // Swap two strategies in the list, keeping the selection and the run
  // checkboxes attached to their strategies (both are index-based).
  function reorderStrategy(from: number, to: number): void {
    if (to < 0 || to >= strategies.length) return
    ;[strategies[from], strategies[to]] = [strategies[to], strategies[from]]
    if (selected === from) selected = to
    else if (selected === to) selected = from
    const hadFrom = runChecked.has(from)
    const hadTo = runChecked.has(to)
    runChecked.delete(from)
    runChecked.delete(to)
    if (hadTo) runChecked.add(from)
    if (hadFrom) runChecked.add(to)
    renderAll()
  }

  function deleteRow(i: number): void {
    current().actions.splice(i, 1)
    if (editingRow === i) editingRow = null
    else if (editingRow !== null && editingRow > i) editingRow -= 1
    renderAll()
  }

  function beginEdit(i: number): void {
    editingRow = i
    loadActionIntoForm(current().actions[i])
    renderEditor()
  }

  function loadActionIntoForm(action: SimAction): void {
    kindSelect.value = action.kind
    renderParams()
    const set = (id: string, value: string): void => {
      const el = paramsEl.querySelector<HTMLInputElement | HTMLSelectElement>(id)
      if (el) el.value = value
    }
    switch (action.kind) {
      case 'buy':
        set('#q-upgrade', action.upgradeId)
        set('#q-count', String(action.count ?? 1))
        break
      case 'buy_generator':
        set('#q-generator', action.generatorId)
        set('#q-count', String(action.count ?? 1))
        break
      case 'sell_generator':
        set('#q-generator', action.generatorId)
        break
      case 'set_highlight':
        set('#q-resource', action.highlight ?? '')
        break
      case 'set_click_rate':
        set('#q-resource', action.resource ?? '')
        set('#q-cps', String(action.cps))
        break
      case 'wait':
        set('#q-wait-cond', action.until.kind)
        paramsEl
          .querySelector<HTMLSelectElement>('#q-wait-cond')!
          .dispatchEvent(new Event('change'))
        if (action.until.kind === 'seconds') set('#q-wait-seconds', String(action.until.seconds))
        else {
          set('#q-wait-res', action.until.resource)
          set('#q-wait-amount', String(action.until.amount))
        }
        break
      case 'activate_attack':
        set('#q-attack', action.attackId)
        break
      case 'activate_pact':
        set('#q-pact', action.pactId)
        break
      case 'claim_milestone':
        set('#q-milestone', action.milestoneId)
        break
    }
  }

  // ── Build an action from the form; returns null + sets error on invalid ──
  function buildAction(): SimAction | null {
    formError.textContent = ''
    const kind = kindSelect.value as SimAction['kind']
    const val = (id: string): string =>
      paramsEl.querySelector<HTMLInputElement | HTMLSelectElement>(id)?.value ?? ''
    const fail = (msg: string): null => {
      formError.textContent = msg
      return null
    }

    switch (kind) {
      case 'buy':
      case 'buy_generator': {
        const count = Number(val('#q-count'))
        if (!Number.isInteger(count) || count < 1) return fail('Count must be a positive integer.')
        const id = kind === 'buy' ? val('#q-upgrade') : val('#q-generator')
        if (!id) return fail('Select a target.')
        return kind === 'buy' ? { kind, upgradeId: id, count } : { kind, generatorId: id, count }
      }
      case 'sell_generator': {
        const id = val('#q-generator')
        if (!id) return fail('Select a target.')
        return { kind, generatorId: id }
      }
      case 'set_highlight':
        // Blank means release, so there's nothing to reject here.
        return { kind, highlight: val('#q-resource') || null }
      case 'set_click_rate': {
        const cps = Number(val('#q-cps'))
        if (!Number.isFinite(cps) || cps < 0 || cps > MAX_CPS)
          return fail(`cps must be 0–${MAX_CPS}.`)
        const res = val('#q-resource')
        return { kind, cps, ...(res ? { resource: res } : {}) }
      }
      case 'wait': {
        if (val('#q-wait-cond') === 'seconds') {
          const seconds = Number(val('#q-wait-seconds'))
          if (!(seconds > 0)) return fail('Seconds must be positive.')
          return { kind, until: { kind: 'seconds', seconds } }
        }
        const amount = Number(val('#q-wait-amount'))
        const resource = val('#q-wait-res')
        if (!resource) return fail('Select a resource.')
        if (!(amount > 0)) return fail('Amount must be positive.')
        return { kind, until: { kind: 'resource_at_least', resource, amount } }
      }
      case 'activate_attack': {
        const attackId = val('#q-attack')
        if (!attackId) return fail('This mode has no active attack.')
        return { kind, attackId }
      }
      case 'activate_pact': {
        const pactId = val('#q-pact')
        if (!pactId) return fail('This mode has no active pact.')
        return { kind, pactId }
      }
      case 'claim_milestone': {
        const milestoneId = val('#q-milestone')
        if (!milestoneId) return fail('This mode has no milestone.')
        return { kind, milestoneId }
      }
    }
  }

  // ── Wiring ──
  kindSelect.addEventListener('change', renderParams)

  nameInput.addEventListener('input', () => {
    current().name = nameInput.value
    renderList()
  })

  addBtn.addEventListener('click', () => {
    const action = buildAction()
    if (!action) return
    if (editingRow === null) current().actions.push(action)
    else {
      current().actions[editingRow] = action
      editingRow = null
    }
    renderAll()
  })

  cancelEditBtn.addEventListener('click', () => {
    editingRow = null
    renderEditor()
  })

  pane.querySelector<HTMLButtonElement>('#q-new')!.addEventListener('click', () => {
    strategies.push(makeEmptyStrategy(`Strategy ${strategies.length + 1}`, modeId))
    selected = strategies.length - 1
    runChecked.add(selected)
    editingRow = null
    renderAll()
  })

  pane.querySelector<HTMLButtonElement>('#q-dup')!.addEventListener('click', () => {
    strategies.push(cloneStrategy(current(), `${current().name} (copy)`))
    selected = strategies.length - 1
    runChecked.add(selected)
    editingRow = null
    renderAll()
  })

  pane.querySelector<HTMLButtonElement>('#q-del')!.addEventListener('click', () => {
    if (strategies.length === 1) return // keep at least one
    strategies.splice(selected, 1)
    runChecked.clear()
    strategies.forEach((_, i) => runChecked.add(i))
    selected = Math.max(0, selected - 1)
    editingRow = null
    renderAll()
  })

  function setStatus(msg: string, isError = false): void {
    ioStatus.textContent = msg
    ioStatus.classList.toggle('error', isError)
  }

  pane.querySelector<HTMLButtonElement>('#q-save')!.addEventListener('click', () => {
    const strategy = current()
    setStatus('')
    saveStrategyToFile(strategy).then(
      () => {
        setStatus(`Saved "${strategy.name}".`)
      },
      (err: unknown) => {
        setStatus(`Save failed: ${errText(err)}`, true)
      },
    )
  })

  pane.querySelector<HTMLButtonElement>('#q-load')!.addEventListener('click', () => {
    setStatus('')
    loadStrategyFromFile().then(
      (loaded) => {
        if (!loaded) return // cancelled
        if (loaded.mode !== modeId) {
          setStatus(`Strategy is for mode "${loaded.mode}"; this panel runs "${modeId}".`, true)
          return
        }
        strategies.push(loaded)
        selected = strategies.length - 1
        runChecked.add(selected)
        editingRow = null
        renderAll()
        const issues = validateStrategyForMode(loaded, mode)
        setStatus(
          issues.length
            ? `Loaded "${loaded.name}" with ${issues.length} issue(s) — see Run report.`
            : `Loaded "${loaded.name}".`,
          issues.length > 0,
        )
      },
      (err: unknown) => {
        setStatus(`Load failed: ${errText(err)}`, true)
      },
    )
  })

  pane.querySelector<HTMLButtonElement>('#q-seed')!.addEventListener('click', () => {
    setStatus('')
    const generated = generateStrategies(mode)
    if (generated.length === 0) {
      setStatus('Enumeration produced no strategies for this mode.', true)
      return
    }
    for (const g of generated) {
      strategies.push(enumerationToQueue(g, modeId))
      runChecked.add(strategies.length - 1)
    }
    selected = strategies.length - 1
    editingRow = null
    renderAll()
    setStatus(`Seeded ${generated.length} strategy(ies) from enumeration.`)
  })

  pane.querySelector<HTMLButtonElement>('#q-import-log')!.addEventListener('click', () => {
    setStatus('')
    loadMatchLogFromFile().then(
      (log) => {
        if (log) acceptImport(log)
      },
      (err: unknown) => {
        setStatus(`Import failed: ${errText(err)}`, true)
      },
    )
  })

  pane.querySelector<HTMLButtonElement>('#q-run')!.addEventListener('click', () => {
    const toRun = strategies.filter((_, i) => runChecked.has(i))
    if (toRun.length === 0) return
    runStrategies(
      toRun.map((strategy) => ({ strategy, real: realSamples.get(strategy) })),
      modeId,
      buildGoal(),
      timingSelect.value as TimingChoice,
      { chartsEl, reportEl, collapsed: collapsedCharts },
    )
  })

  // Accept a match log (from the import button, or handed over by the Live
  // tab): append one replay per seat, check them for the next run, and set the
  // run up to reproduce the round — timed to its length, on its timestamps.
  // Drain anything buffered before mount.
  const acceptImport = (log: MatchLog): void => {
    if (log.mode !== modeId) {
      setStatus(`Match log is for mode "${log.mode}"; this panel runs "${modeId}".`, true)
      return
    }
    for (const seat of [0, 1] as const) {
      const strategy = matchLogToStrategy(log, seat)
      strategies.push(strategy)
      realSamples.set(strategy, log.players[seat].samples)
      runChecked.add(strategies.length - 1)
    }
    selected = strategies.length - 1
    editingRow = null
    goalSelect.value = 'timed'
    goalTimeInput.value = String(log.durationSec)
    syncGoalFields()
    timingSelect.value = 'timestamps'
    renderAll()
    setStatus(`Imported match ${log.matchId.slice(0, 8)}: one replay per player.`)
  }
  pendingImports.splice(0).forEach(acceptImport)
  queueImportSink = acceptImport

  renderAll()
}

// ─── Run + render ────────────────────────────────────────────────────

function runStrategies(
  toRun: { strategy: QueueStrategy; real?: RealSamples }[],
  modeId: GameMode,
  goal: SimGoal,
  timing: TimingChoice,
  out: {
    chartsEl: HTMLDivElement
    reportEl: HTMLDivElement
    collapsed: Set<string>
  },
): void {
  const runs: Run[] = []
  const problems: { name: string; issues: string[] }[] = []
  const mode = modeDefOf(modeId)
  const timings: SimTiming[] = timing === 'both' ? ['asap', 'timestamps'] : [timing]
  for (const { strategy: s, real } of toRun) {
    // A strategy imported from another tab (e.g. a Live recording) can be for
    // a different tree than the one selected.
    if (s.mode !== modeId) {
      problems.push({ name: s.name, issues: [`is for mode "${s.mode}", not "${modeId}"`] })
      continue
    }
    const issues = validateStrategyForMode(s, mode)
    if (issues.length > 0) {
      problems.push({ name: s.name, issues })
      continue
    }
    for (const t of timings) {
      const result = simulate(s, { modeDef: mode, goal, timing: t })
      if (timing === 'both') result.name = `${s.name} · ${t === 'asap' ? 'asap' : 'timed'}`
      runs.push({ result, real })
    }
  }
  const results = runs.map((r) => r.result)
  // Each replayed round once, however many timings ran it.
  const reals = toRun.flatMap(({ strategy, real }) =>
    real ? [{ label: `${strategy.name} · real`, samples: real }] : [],
  )

  renderCharts(results, mode, out.chartsEl, out.collapsed, reals)
  renderReport(runs, goal, problems, out.reportEl)
}

/**
 * A real round's score as a series on `xData`: the latest sample at or before
 * each x, ending at the last sample (later x stay a gap).
 */
function realSeries(samples: RealSamples, xData: number[]): number[] {
  const end = samples.at(-1)?.t ?? 0
  const data: number[] = []
  let i = 0
  for (const x of xData) {
    if (x > end + 1e-9) break
    while (i + 1 < samples.length && samples[i + 1].t <= x + 1e-9) i++
    data.push(samples[i]?.score ?? 0)
  }
  return data
}

function markersFor(result: SimResult): ChartMarker[] {
  return result.events
    .filter(
      (e) =>
        e.kind === 'buy' ||
        e.kind === 'buy_generator' ||
        e.kind === 'sell_generator' ||
        e.kind === 'set_highlight',
    )
    .map((e) => ({ x: e.timeSec, label: e.label }))
}

/** Cumulative count of upgrade/generator purchases at each snapshot time. */
function cumulativePurchases(result: SimResult, xData: number[]): number[] {
  const times = result.events
    .filter((e) => e.kind === 'buy' || e.kind === 'buy_generator')
    .map((e) => e.timeSec)
    .sort((a, b) => a - b)
  let idx = 0
  return xData.map((x) => {
    while (idx < times.length && times[idx] <= x) idx++
    return idx
  })
}

/**
 * One labeled dot per purchase, sitting on the cumulative line (y = the running
 * count after that buy). The label is the bought upgrade/generator's flavor
 * name (falling back to its id).
 */
function purchasePoints(result: SimResult, mode: ModeDefinition): ChartPoint[] {
  const flavor = getModeFlavor(mode)
  const upName = new Map(flavor.upgrades.map((u) => [u.id, u.name]))
  const genName = new Map(flavor.generators.map((g) => [g.id, g.name]))
  return result.events
    .filter((e) => e.kind === 'buy' || e.kind === 'buy_generator')
    .sort((a, b) => a.timeSec - b.timeSec)
    .map((e, i) => {
      const id = e.label.replace(/^[^:]*:/, '')
      const name = e.kind === 'buy' ? (upName.get(id) ?? id) : (genName.get(id) ?? id)
      return { x: e.timeSec, y: i + 1, label: name }
    })
}

function renderCharts(
  results: SimResult[],
  mode: ModeDefinition,
  container: HTMLDivElement,
  collapsed: Set<string>,
  reals: { label: string; samples: RealSamples }[],
): void {
  container.innerHTML = ''
  if (results.length === 0) return
  // The x-axis must span the LONGEST-running strategy (uPlot sizes every series
  // to xData's length), otherwise shorter-first ordering would clip the others.
  const longest = results.reduce((a, b) => (b.snapshots.length > a.snapshots.length ? b : a))
  const xData = longest.snapshots.map((s) => s.timeSec)
  const cards: HTMLElement[] = []

  // "Collapse all / Expand all" toolbar.
  const toolbar = document.createElement('section')
  toolbar.className = 'q-charts-toolbar'
  const collapseAllBtn = document.createElement('button')
  collapseAllBtn.className = 'q-collapse-all'
  toolbar.appendChild(collapseAllBtn)
  container.appendChild(toolbar)

  const syncCollapseAll = (): void => {
    const allCollapsed = cards.length > 0 && cards.every((c) => c.classList.contains('collapsed'))
    collapseAllBtn.textContent = allCollapsed ? '▸ Expand all' : '▾ Collapse all'
  }

  // Build one collapsible chart card. The chart is rendered while visible so
  // uPlot measures the right width; collapse is applied afterward.
  const addCard = (title: string, series: ChartSeries[]): void => {
    const card = document.createElement('section')
    card.className = 'q-chart-card'
    card.dataset.title = title

    const head = document.createElement('button')
    head.className = 'q-chart-head'
    head.innerHTML = '<span class="q-caret" aria-hidden="true">▾</span>'
    head.append(document.createTextNode(` ${title}`))

    const body = document.createElement('div')
    body.className = 'q-chart-body'

    card.append(head, body)
    container.appendChild(card)
    cards.push(card)

    renderChart(body, title, xData, series)

    const setCollapsed = (v: boolean): void => {
      card.classList.toggle('collapsed', v)
      head.setAttribute('aria-expanded', String(!v))
      if (v) collapsed.add(title)
      else collapsed.delete(title)
      syncCollapseAll()
    }
    setCollapsed(collapsed.has(title))
    head.addEventListener('click', () => {
      setCollapsed(!card.classList.contains('collapsed'))
    })
  }

  collapseAllBtn.addEventListener('click', () => {
    const shouldCollapse = !cards.every((c) => c.classList.contains('collapsed'))
    for (const card of cards) {
      const title = card.dataset.title ?? ''
      card.classList.toggle('collapsed', shouldCollapse)
      card.querySelector('.q-chart-head')?.setAttribute('aria-expanded', String(!shouldCollapse))
      if (shouldCollapse) collapsed.add(title)
      else collapsed.delete(title)
    }
    syncCollapseAll()
  })

  const flavorRes = getModeFlavor(mode).resources
  const resName = (key: string): string => flavorRes.find((r) => r.key === key)?.displayName ?? key

  addCard('Score', [
    ...results.map((r) => ({
      label: r.name,
      data: r.snapshots.map((s) => s.score),
      markers: markersFor(r),
    })),
    ...reals.map((r) => ({ label: r.label, data: realSeries(r.samples, xData) })),
  ])

  // Cumulative upgrade/generator purchases over time. The step line shows the
  // pace of buying; each labeled dot marks a specific purchase (hover to see
  // what was bought and when).
  addCard(
    'Purchases',
    results.map((r) => ({
      label: r.name,
      data: cumulativePurchases(r, xData),
      points: purchasePoints(r, mode),
    })),
  )

  for (const resKey of mode.resources) {
    addCard(
      `${resName(resKey)} Balance`,
      results.map((r) => ({
        label: r.name,
        data: r.snapshots.map((s) => s.resources[resKey] ?? 0),
        markers: markersFor(r),
      })),
    )
    addCard(
      `${resName(resKey)}/sec`,
      results.map((r) => ({
        label: r.name,
        data: r.snapshots.map((s) => s.incomePerSec[resKey] ?? 0),
        markers: markersFor(r),
      })),
    )
  }

  syncCollapseAll()
}

function renderReport(
  runs: Run[],
  goal: SimGoal,
  problems: { name: string; issues: string[] }[],
  container: HTMLDivElement,
): void {
  const results = runs.map((r) => r.result)
  const realOf = new Map(runs.map((r) => [r.result, r.real]))
  let html = ''

  if (problems.length > 0) {
    html += '<div class="q-problems">'
    for (const p of problems) {
      html += `<div>⚠️ <strong>${escapeHtml(p.name)}</strong>: ${p.issues.map(escapeHtml).join('; ')}</div>`
    }
    html += '</div>'
  }

  const endSec = (r: SimResult): number => r.snapshots.at(-1)?.timeSec ?? 0

  if (results.length > 0) {
    const best = Math.max(...results.map((r) => r.finalScore))
    // Timed: rank by score. Score/race: goal-reachers first, then fastest time.
    const sorted = [...results].sort((a, b) => {
      if (goal.kind === 'timed') return b.finalScore - a.finalScore
      if (a.goalReached !== b.goalReached) return a.goalReached ? -1 : 1
      return endSec(a) - endSec(b)
    })
    html += `
      <table class="q-report-table">
        <thead>
          <tr><th>Strategy</th><th>Score</th><th>% Best</th><th>Time (s)</th><th>Actions fired</th><th>Late</th><th>vs real</th><th>Not reached</th></tr>
        </thead>
        <tbody>`
    for (const r of sorted) {
      const pct = best > 0 ? ((r.finalScore / best) * 100).toFixed(0) : '0'
      const time = r.goalReached ? endSec(r).toFixed(1) : `${endSec(r).toFixed(1)} (cap)`
      const notReached =
        r.notReached.length === 0
          ? '—'
          : r.notReached.map((n) => `#${n.index + 1} ${n.action.kind} (${n.reason})`).join(', ')
      // Count distinct queue rows that fired, not per-unit events (a `count: N`
      // buy emits N events but is one authored action). Strikes, hits and the
      // race's own buy belong to no row.
      const actionsFired = new Set(r.events.filter((e) => e.index >= 0).map((e) => e.index)).size
      const real = realOf.get(r)
      html += `
        <tr>
          <td>${escapeHtml(r.name)}</td>
          <td>${r.finalScore.toFixed(1)}</td>
          <td>${pct}%</td>
          <td>${escapeHtml(time)}</td>
          <td>${actionsFired}${r.wastedClicks > 0 ? ` (${r.wastedClicks} clicks wasted)` : ''}</td>
          <td class="q-notreached">${escapeHtml(lateSummary(r))}</td>
          <td>${real ? escapeHtml(realSummary(r, real)) : '—'}</td>
          <td class="q-notreached">${escapeHtml(notReached)}</td>
        </tr>`
    }
    html += '</tbody></table>'
  }

  container.innerHTML = html || '<p class="q-hint">Select strategies and press Run.</p>'
}

/**
 * How late a timestamped run fired its actions past their recorded times: how
 * many were late, and the worst few. The replay's main signal.
 */
function lateSummary(result: SimResult): string {
  const late = result.events
    .filter((e) => e.lateSec !== undefined)
    .sort((a, b) => (b.lateSec ?? 0) - (a.lateSec ?? 0))
  if (late.length === 0) return '—'
  const worst = late
    .slice(0, 3)
    .map((e) => `#${e.index + 1} ${e.label} +${e.lateSec}s`)
    .join(', ')
  return `${late.length} late: ${worst}`
}

/** The real round's final score, and how far the replay strayed from it. */
function realSummary(result: SimResult, real: RealSamples): string {
  const gap = compareReplay(result, real)
  const final = real.at(-1)?.score ?? 0
  const pct = (x: number): string => `${(x * 100).toFixed(1)}%`
  return `${final.toFixed(1)} (end ${pct(gap.finalGap)}, worst ${pct(gap.maxGap)} @ ${gap.maxGapAtSec}s)`
}

// ─── Static markup ───────────────────────────────────────────────────

function optionsHtml(opts: Option[], includeBlank?: string): string {
  const blank = includeBlank ? `<option value="">${includeBlank}</option>` : ''
  return (
    blank +
    opts
      .map((o) => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`)
      .join('')
  )
}

function paramsHtml(kind: SimAction['kind'], mode: ModeDefinition): string {
  switch (kind) {
    case 'buy':
      return `
        <label>Upgrade <select id="q-upgrade">${optionsHtml(upgradeOptions(mode))}</select></label>
        <label>Count <input id="q-count" type="number" min="1" step="1" value="1" /></label>`
    case 'buy_generator':
      return `
        <label>Generator <select id="q-generator">${optionsHtml(generatorOptions(mode))}</select></label>
        <label>Count <input id="q-count" type="number" min="1" step="1" value="1" /></label>`
    case 'sell_generator':
      return `<label>Generator <select id="q-generator">${optionsHtml(generatorOptions(mode))}</select></label>`
    case 'set_highlight':
      // The blank option is the release — "highlight nothing" is a selection the
      // queue must be able to express, not an unfilled form.
      return `<label>Resource <select id="q-resource">${optionsHtml(resourceOptions(mode), 'release (none)')}</select></label>`
    case 'set_click_rate':
      return `
        <label>Resource <select id="q-resource">${optionsHtml(resourceOptions(mode), 'score (default)')}</select></label>
        <label>cps <input id="q-cps" type="number" min="0" max="${MAX_CPS}" step="1" value="10" /></label>`
    case 'wait':
      return `
        <label>Until
          <select id="q-wait-cond">
            <option value="seconds">seconds elapsed</option>
            <option value="resource_at_least">resource ≥ amount</option>
          </select>
        </label>
        <span id="q-wait-seconds-wrap"><label>Seconds <input id="q-wait-seconds" type="number" min="0" step="0.5" value="5" /></label></span>
        <span id="q-wait-res-wrap" class="hidden">
          <label>Resource <select id="q-wait-res">${optionsHtml(resourceOptions(mode))}</select></label>
          <label>Amount <input id="q-wait-amount" type="number" min="0" step="1" value="100" /></label>
        </span>`
    case 'activate_attack':
      return `<label>Attack <select id="q-attack">${optionsHtml(attackOptions(mode))}</select></label>`
    case 'activate_pact':
      return `<label>Pact <select id="q-pact">${optionsHtml(pactOptions(mode))}</select></label>`
    case 'claim_milestone':
      return `<label>Milestone <select id="q-milestone">${optionsHtml(milestoneOptions(mode))}</select></label>`
  }
}

function layout(): string {
  return `
    <section class="dev-controls">
      <button id="q-new">＋ New</button>
      <button id="q-dup">⧉ Duplicate</button>
      <button id="q-del">🗑 Delete</button>
      <button id="q-save">💾 Save</button>
      <button id="q-load">📂 Load</button>
      <button id="q-seed" title="Append every enumerated strategy for this mode as a starting point">＋ Seed from enumeration</button>
      <button id="q-import-log" title="Import a match log (the end screen's export) as one replay per player">📼 Import match log</button>
      <label class="q-goal-label">Goal
        <select id="q-goal">
          <option value="race_to_buy" selected>Race to buy</option>
          <option value="timed">Timed</option>
          <option value="score">Score</option>
        </select>
      </label>
      <label class="q-goal-field" id="q-goal-time-wrap">Seconds
        <input id="q-goal-time" type="number" min="1" step="1" />
      </label>
      <label class="q-goal-field hidden" id="q-goal-score-wrap">Score
        <input id="q-goal-score" type="number" min="1" step="1" />
      </label>
      <span class="q-goal-hint hidden" id="q-goal-race-hint">Ends when the goal upgrade can be bought.</span>
      <label class="q-goal-label" title="Timestamps holds each recorded action until its time; as soon as possible ignores the times">Timing
        <select id="q-timing">
          <option value="asap" selected>As soon as possible</option>
          <option value="timestamps">Timestamps</option>
          <option value="both">Both</option>
        </select>
      </label>
      <button id="q-run">▶ Run</button>
      <span id="q-io-status" class="q-io-status"></span>
    </section>
    <div class="q-layout">
      <aside class="q-sidebar">
        <h3>Strategies</h3>
        <div id="q-list"></div>
      </aside>
      <div class="q-editor">
        <label class="q-name-label">Name <input id="q-name" type="text" /></label>
        <div class="q-perks" id="q-perks"></div>
        <label class="q-auto-claim" id="q-auto-claim" title="Claim every milestone the moment it is reached, without queuing each claim">
          <input type="checkbox" /> Auto-claim milestones
        </label>
        <table class="q-table">
          <thead>
            <tr><th>#</th><th>Kind</th><th>Target</th><th>Params</th><th></th></tr>
          </thead>
          <tbody id="q-rows"></tbody>
        </table>
        <div class="q-form">
          <select id="q-kind"></select>
          <div id="q-params" class="q-params"></div>
          <button id="q-add">Add action</button>
          <button id="q-cancel-edit" class="hidden">Cancel</button>
          <div id="q-form-error" class="q-form-error"></div>
        </div>
      </div>
    </div>
    <section class="dev-charts" id="q-charts"></section>
    <section class="dev-report"><h2>Run Report</h2><div id="q-report"></div></section>
  `
}

/** Concise message from an unknown thrown value (ZodError, SyntaxError, …). */
function errText(err: unknown): string {
  if (err instanceof Error) return err.message.split('\n')[0]
  return String(err)
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => {
    switch (c) {
      case '&':
        return '&amp;'
      case '<':
        return '&lt;'
      case '>':
        return '&gt;'
      case '"':
        return '&quot;'
      default:
        return '&#39;'
    }
  })
}
