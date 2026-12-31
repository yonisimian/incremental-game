// ─── How to Play: Slides ─────────────────────────────────────────────
//
// What the slideshow says, one topic per slide, in the order a round unlocks
// them. Names come from the mode's flavor and the panels' own labels, and each
// system is introduced by the upgrade that unlocks it, found by its effect —
// so the copy follows a rename in the tree without an edit here.

import {
  getResourceIcon,
  getResourceName,
  getUpgradeName,
  type EffectRef,
  type Goal,
  type ModeDefinition,
  type ModeFlavor,
} from '@game/shared'
import { formatNumber } from '../format-number.js'
import { escapeAttr, formatDuration } from '../helpers.js'
import { boundKeyLabel } from '../key-map.js'
import { attackPanel } from '../panels/attack-panel.js'
import { espionagePanel } from '../panels/espionage-panel.js'
import { generatorsPanel } from '../panels/generators-panel.js'
import { internationalRelationshipPanel } from '../panels/international-relationship-panel.js'
import { upgradeTreePanel } from '../panels/upgrade-tree-panel.js'

export interface SlideContext {
  readonly modeDef: ModeDefinition
  readonly flavor: ModeFlavor
}

export interface Slide {
  readonly id: string
  readonly title: string
  /** The slide's HTML. Names read from the flavor are escaped. */
  readonly body: (ctx: SlideContext) => string
}

/** Stands in for an unlock the mode doesn't have, so a slide still reads. */
export const MISSING_UNLOCK = 'an upgrade'

// ─── Helpers ─────────────────────────────────────────────────────────

/** A resource as the counters show it: icon and name. */
function resource(ctx: SlideContext, key: string): string {
  const { flavor } = ctx
  return escapeAttr(`${getResourceIcon(flavor, key)} ${getResourceName(flavor, key)}`)
}

/** The name of the first upgrade with an effect matching `match`, in bold. */
function unlockedBy(ctx: SlideContext, match: (effect: EffectRef) => boolean): string {
  const upgrade = ctx.modeDef.upgrades.find((u) => u.effects?.some(match))
  if (!upgrade) return MISSING_UNLOCK
  return `<strong>${escapeAttr(getUpgradeName(ctx.flavor, upgrade.id))}</strong>`
}

const panelUnlock =
  (panel: string) =>
  (effect: EffectRef): boolean =>
    effect.type === 'panelUnlock' && effect.panel === panel

const systemUnlock =
  (system: string) =>
  (effect: EffectRef): boolean =>
    effect.type === 'systemUnlock' && effect.system === system

/** A panel's tab name, in bold. */
const tab = (label: string): string => `<strong>${label}</strong>`

/** One line per goal: its label, then what wins it. */
function goalLine(ctx: SlideContext, goal: Goal): string {
  const score = escapeAttr(ctx.flavor.scoreLabel)
  const label = `<strong>${escapeAttr(goal.label)}</strong>`
  switch (goal.type) {
    case 'timed':
      return `${label}: the higher ${score} after ${formatDuration(goal.durationSec)} wins.`
    case 'target-score':
      return `${label}: the first to a ${score} of ${formatNumber(goal.target)} wins.`
    case 'buy-upgrade': {
      const trophy = ctx.modeDef.upgrades.find((u) => u.goalType === 'buy-upgrade')
      const name = trophy ? escapeAttr(getUpgradeName(ctx.flavor, trophy.id)) : 'the trophy'
      return `${label}: the first to buy <strong>${name}</strong> wins.`
    }
  }
}

// ─── Slides ──────────────────────────────────────────────────────────

export const SLIDES: readonly Slide[] = [
  {
    id: 'race',
    title: 'The race',
    body: (ctx) => `
      <p>You and a rival play at the same time, each growing your own economy.
      Every round has one of these goals:</p>
      <ul>${ctx.modeDef.goals.map((g) => `<li>${goalLine(ctx, g)}</li>`).join('')}</ul>`,
  },
  {
    id: 'score',
    title: 'Score and resources',
    body: (ctx) => {
      const names = ctx.modeDef.resources.map((r) => resource(ctx, r))
      const score = escapeAttr(ctx.flavor.scoreLabel)
      return `
        <p>You collect ${names.join(' and ')}. Buying spends them, so they go up and down.</p>
        <p>Your ${score} is all the ${resource(ctx, ctx.modeDef.scoreResource)} you have ever
        earned. Spending never lowers it, so buying is never a step back.</p>`
    },
  },
  {
    id: 'clicking',
    title: 'Clicking',
    body: (ctx) => {
      const unlock = ctx.modeDef.upgrades.find((u) => u.effects?.some(systemUnlock('click')))
      const when =
        !unlock || unlock.startOwned
          ? 'You can from the very start.'
          : `Clicking isn't free: buy ${unlockedBy(ctx, systemUnlock('click'))} first.`
      return `
      <p>Click a resource's card to earn it. ${when}</p>
      ${clickKeysLine()}`
    },
  },
  {
    id: 'upgrades',
    title: 'Upgrades',
    body: () => `
      <p>The ${tab(upgradeTreePanel.label)} tab holds the upgrade tree. Upgrades raise your
      income, unlock new ways to play, and open new tabs.</p>
      <p>The tree is a map of islands. Tap one to fly there, and ⤢<span class="kbd-hint"> (or <kbd>Backspace</kbd>)</span> to
      see them all, each with a count of what you can buy on it.</p>
      <p>Tap any upgrade to read what it does and buy it.</p>`,
  },
  {
    id: 'highlight',
    title: 'Highlight',
    body: (ctx) => `
      <p>${unlockedBy(ctx, systemUnlock('highlight'))} lets you pick one resource to produce
      faster. <kbd>Tab</kbd> moves the highlight to the next resource.</p>
      <p>${unlockedBy(ctx, systemUnlock('highlightBattery'))} boosts it further. It drains
      while a resource is highlighted and refills while none is.</p>
      <p>Or take ${unlockedBy(ctx, systemUnlock('highlightOnClicks'))} instead: the
      highlight then boosts every click, not production.</p>`,
  },
  {
    id: 'generators',
    title: 'Generators',
    body: (ctx) => `
      <p>${unlockedBy(ctx, panelUnlock(generatorsPanel.id))} opens the
      ${tab(generatorsPanel.label)} tab. Generators produce resources on their own, all
      round long.</p>
      <p>Each copy costs more than the last, and later upgrades unlock more kinds.</p>`,
  },
  {
    id: 'attacks',
    title: 'Attacks',
    body: (ctx) => `
      <p>${unlockedBy(ctx, panelUnlock(attackPanel.id))} opens the ${tab(attackPanel.label)}
      tab. Attacks steal from your rival or slow them down. Stealing takes resources, never
      their ${escapeAttr(ctx.flavor.scoreLabel)}.</p>
      <p>Active attacks take time to prepare, strike, then cool down. Each card shows its
      ⏳ prepare time, ⏱️ duration and ❄️ cooldown. Passive ones work for as long as you hold
      them. Slots limit how many you hold.</p>`,
  },
  {
    id: 'espionage',
    title: 'Espionage',
    body: (ctx) => `
      <p>${unlockedBy(ctx, panelUnlock(espionagePanel.id))} opens the
      ${tab(espionagePanel.label)} tab, where you watch your rival. More spy upgrades reveal
      more of what they have.</p>`,
  },
  {
    id: 'pacts',
    title: 'Pacts',
    body: (ctx) => `
      <p>${unlockedBy(ctx, panelUnlock(internationalRelationshipPanel.id))} opens the
      ${tab(internationalRelationshipPanel.label)} tab, where you sign pacts: deals that pay
      off from what your rival does.</p>
      <p>Passive pacts work while signed. Active ones take time to prepare, work for a while,
      then cool down. Some are mutual, so your rival gains too. Slots limit how many you hold.</p>`,
  },
  {
    id: 'ready',
    title: 'Ready',
    body: () => `
      <p><strong>Quick Match</strong> pairs you with a rival. If nobody is around, you can
      play a bot instead.</p>
      <button class="about-tree-btn" id="how-to-play-tree-btn">🌳 Browse the upgrade tree</button>`,
  },
]

/** The click keys, as the player bound them; nothing for an unbound one. */
function clickKeysLine(): string {
  const click = boundKeyLabel('click')
  const cycle = boundKeyLabel('clickTarget')
  const kbd = (k: string) => `<kbd>${escapeAttr(k)}</kbd>`
  if (click && cycle) {
    return `<p>${kbd(click)} clicks too, and ${kbd(cycle)} switches which resource it clicks.</p>`
  }
  if (click) return `<p>${kbd(click)} clicks too.</p>`
  if (cycle) return `<p>${kbd(cycle)} switches which resource you click.</p>`
  return ''
}
