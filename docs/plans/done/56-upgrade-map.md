# 56 — The upgrade map

## Status: Done · 2026-12-17 · `feat/upgrade-map` · [#187](https://github.com/yonisimian/incremental-game/pull/187)

Built as planned, with these differences:

- **Gutters.** 288 world px across and 384 down, not 192. Labels keep one
  size on screen, so on a phone at the whole-map zoom they need about 100px
  between neighbouring islands; the vertical gutters also hold the labels.
- **Bank.** The draft layout also moves `sb-unlock` into the Click island.
  It sat far below Click to dodge Highlight, and on the map it read as part
  of the island below. Click shrinks from 768px to 192px tall.
- **Overview button and minimap.** Shown only once zoomed in past 1.05× the
  whole-map fit. At the fit, every corner of the viewport holds a label or a
  node, and neither control does anything there.
- **Fit.** `MIN_ZOOM` drops to 0.15 so the map fits a phone. A fit keeps 64
  screen px free at the top for the labels and 80 world px around the nodes
  (the tint's reach).
- **Buyable count.** A number badge on the label's corner, like a
  notification count, rather than "3 buyable" text; the label's
  `aria-label` spells it out. The minimap's dot sits where the label is.
- **Labels update in place.** `syncNodes` becomes `syncButtons`, which
  patches the labels the same way, so a changing count can't swallow a tap.
  A node revealed by an update now goes after the labels layer, matching a
  full render.
- **`--tree-zoom`.** Pan/zoom's `onChange` came with the tints and labels
  (step 4), which need it, rather than with fly-to.
- **Editor.** Islands draw only in the All view. The category bar gains a
  color input; a new category starts gray (`#94a3b8`).
- **Removal.** `fitZoom` moves to `pan-zoom.ts` and `tree-categories.ts` is
  deleted. The renderer's `scope` option goes too.
- **Shared with the tree reader.** Merging main brought #182's
  `mountTreeView`, shared by the panel and the About dialog's tree reader.
  The map's shell, fit, fly-to and minimap moved into it, so the reader
  shows the map too, without buyable counts (it has no player). Fits and
  flights measure the viewport with client sizes, as `centeredPanZoom` does,
  so a dialog's opening scale can't skew them.
- **Order of commits.** The layout fixes (bank, wider gutters) landed as
  their own data commits once screenshots showed the collisions.

Known: at round start every island's root is affordable, so nearly every
label shows a 1. True, but it carries little information until the economy
grows.

Replaces the one-category-at-a-time view from
[54](54-upgrade-category-subtrees.md) and
[55](55-category-navigation.md) with a single map of category islands. Built
on `feat/upgrade-map`, branched from `feat/upgrade-category-subtrees`, which
stays unmerged until this lands.

---

## Problem

The category view from 54/55 broke the tree into pieces, but playtesting
showed:

- Moving between categories is slow. The arrows step one at a time, and the
  ruler's icons only mean something once you know them.
- There's no big picture. You never see how the categories relate or how much
  of the tree is left.
- The title bar above the tree and the ruler under it take a lot of height,
  so the tree itself gets small, worst on a phone.

The old whole tree, the alternative, is one tangle of 81 nodes. A new player
can't tell where one system ends and the next begins.

The layout is why the whole tree reads as a tangle. Categories share columns
and sit one node apart:

```text
 y=144  .1.23......4...4.6...8..     1 Base Production   5 Highlight
   240  1.12..3..3.4.4.46.6..8.8     2 Global Production 6 Attack
   336  1.12.3.33.34....6.68.8.8     3 Generators        7 Diplomacy
   432  ..123..3..3..5..6.6..8..     4 Click             8 Espionage
   528  ......3..3...5.56.6.8.8.
   552  ..333...................
```

(One character per occupied column/row of `idler.json` positions, empty ones
dropped. Highlight sits inside Click's column; Global Production inside the
gap between Base Production and Generators.)

## Goal

One map, always whole. Each category is a separate **island** with its own
color and a large label, readable at any zoom. Tap an island to fly into it;
tap the overview button or the minimap to get back out. No names or keys to
learn, and the same gestures on touch and mouse.

---

## Facts this rests on

Checked against `idler.json`:

- **No prerequisite crosses categories.** Every edge stays inside its island,
  so islands can move as rigid blocks without stretching an edge.
- **Every category's roots are available from the start** (except Espionage's
  `d-alert`, which waits for the first attack suffered). No island is ever
  locked as a whole, so there's no "locked island" state to design.
- Categories already have abstract ids, names and icons (55). Only the color
  is new.

---

## Decisions

| Question                   | Decision                                                                                                                                                                     |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One view or a setting      | One view for everyone. The categories setting, the title bar, the arrows and the ruler are removed.                                                                          |
| Layout                     | Each category moves as one rigid block (only its roots' `offset`s change) into its own island, with a gutter of at least two node pitches (192 world px) between islands.    |
| Who places the islands     | A first draft: two rows, economy on top (Goal, Base, Global, Generators, Click, Highlight) and the versus systems below (Attack, Diplomacy, Espionage). Tuned in the editor. |
| Category color             | A new required `color` (hex) on each flavor category entry, next to `name` and `icon`. Display data, so it lives in the flavor.                                              |
| What gets the color        | The island's background tint and its label. **Never the node.** A node's look already shows its state (owned, too expensive, locked), and a red ring means locked-by-attack. |
| Island shape               | The union of a soft circle around each drawn node, in one SVG group per island, so same-island circles merge into one blob and never darken where they overlap.              |
| Hidden / Peek modes        | The tint covers only the drawn nodes, so it never reveals hidden ones. The island grows as the player explores.                                                              |
| Label position             | Centered above the island's full bounds (all its nodes, hidden or not), so the label never jumps as nodes appear.                                                            |
| Label size                 | Constant on screen at every zoom: the canvas carries a `--tree-zoom` variable and the label scales by its inverse.                                                           |
| Buyable count              | Each label shows how many of the island's drawn nodes the player can buy now ("3 buyable"), hidden at zero.                                                                  |
| First view of a match      | The whole map, fitted to the viewport.                                                                                                                                       |
| Fly in                     | A tap on an island's tint or label (not on a node, which still opens its popup) flies to fit that island. Drags don't count as taps, as today.                               |
| Fly out                    | An overview button (⤢) in the viewport's corner fits the whole map.                                                                                                          |
| Minimap                    | A small map in the other bottom corner: the island tints, a frame for what's on screen, and a dot on islands with something buyable. A tap flies to the island under it.     |
| Overlays                   | The overview button and the minimap float over the viewport, so the tree gets the panel's full height.                                                                       |
| Animation                  | Fly-to eases over about 300 ms. Any pointer input cancels it. Reduced motion jumps instead.                                                                                  |
| Keyboard and search        | Not planned. They rely on knowing names, and don't help on a phone. The minimap covers the same need by place and color.                                                     |
| Pan/zoom memory            | One view per match, kept across tab switches (as before 54). The per-category views go.                                                                                      |
| The round's missing trophy | An island with no upgrade this round (the Goal outside trophy rounds) isn't drawn: no tint, no label, not on the minimap.                                                    |

---

## Approach

### 1. Draft island layout

A one-off script (not committed) translates each category's roots in
`idler.json` into the two-row draft, keeping the gutter. Every position inside
an island keeps its relative place. The result is committed as data only.

### 2. Category colors

`CategoryFlavorSchema` and `CategoryFlavor` gain `color: string` (a
`#rrggbb` hex, validated by a regex). `shared/src/flavor.ts` gains
`getCategoryColor(flavor, id)`, cached like the name and icon. The editor's
category bar gets a color input that writes every flavor, and
`addCategory` gives new categories a neutral gray. `idler.json` gets a color
per category, Attack red.

### 3. Editor: islands in the All view

The editor's All view draws the same island tints and labels as the game
(the renderer from step 4 is shared), and dragging an island's tint moves the
whole category: it shifts that category's root offsets by the drag. This is
how the draft layout gets tuned.

### 4. Island layer

`renderUpgradeTree` returns a third layer, `islandsSvg`: per round category,
a `<g class="tree-island" style="--island-color: …">` of circles (radius
about 72 world px) at each drawn node, under the edges. Group opacity, not
fill opacity, so overlaps merge. Labels are absolutely-positioned elements in
the canvas, like nodes, each a `<button class="tree-island-label"
data-island="cN">` with the icon, the name and the buyable count.

`syncNodes`'s idea extends to the islands: `update()` refreshes the islands
and labels only when their markup changed (a reveal or a buyable count).

### 5. Pan/zoom hooks

`setupPanZoom` gains:

- `onChange(state)` option, called after every transform. The panel uses it to
  set `--tree-zoom` on the canvas and move the minimap's frame.
- `flyTo(target, durationMs)` on the handle: eases pan and zoom with
  `requestAnimationFrame`; pointerdown or wheel cancels it. Reduced motion (or
  `durationMs` 0) applies the target at once.

### 6. Fly in and out

The panel computes a fit target from bounds (reusing `fitZoom`, now with
`MIN_ZOOM` low enough to fit the whole map). A tap on a label or a tint flies
to fit that island; the ⤢ button flies to fit the map. The first render of a
match applies the whole-map fit without animation.

### 7. Minimap

An `<svg class="tree-minimap">` in the viewport's corner with a `viewBox` of
the map's bounds: one simplified blob per island (the same circles, no
labels), a buyable dot per island, and a `<rect>` frame for the viewport,
moved by `onChange`. A tap converts to world coordinates and flies to the
island whose tint contains the point, or the nearest island.

### 8. Remove the category view

Delete the title bar, the arrows, the ruler, `currentCategory`, the
per-category views, the categories setting (`tree-categories.ts`'s setting
half and its Settings section), their CSS and tests. `roundCategories` and
`fitZoom` stay.

---

## Edge cases

- **Viewport not laid out** (zero size, hidden tab): fits fall back to
  `MIN_ZOOM`, as in 55.
- **A one-node island** (Goal): the fit is capped at `FIT_MAX_ZOOM`, so the
  node stays its normal size.
- **Label wider than its island** at overview zoom: the label's max width is
  the island's width plus the gutter, and it wraps to two lines. The gutter
  is set so two neighboring labels don't touch at the fit-all zoom on a 360px
  screen.
- **Tap on a node inside a tint:** the node handles it (opens the popup); the
  tint's handler ignores clicks from inside a node.
- **Fly-to interrupted** by a drag or a pinch: the animation stops where it
  is and the gesture takes over.
- **Minimap over a node:** the minimap is small and semi-transparent, and the
  player can pan the node out from under it. It never takes clicks outside
  its own box.

---

## Tests

- Shared: flavor validation and codec tests gain `color` (a bad hex fails);
  a tree-file test that no two islands' bounds, grown by half the gutter,
  overlap.
- `components.test.ts`: the island layer has one group per round category
  with a circle per drawn node; Hidden mode draws no circle for a hidden node;
  a missing category draws nothing.
- `pan-zoom` DOM test: `onChange` fires on wheel; `flyTo` reaches the target;
  a pointerdown cancels it; reduced motion jumps.
- `upgrade-tree-panel.dom.test.ts`: the first render fits the whole map; a
  label tap flies to its island; ⤢ flies back; the buyable count matches
  `canBuy`; a node tap still opens the popup; the minimap tap picks the right
  island; the frame follows `onChange`.
- Editor DOM test: dragging an island moves only that category's roots.
- Removed: the category bar, ruler and setting tests.

---

## Implementation order

One commit each:

1. `docs(plans): 54 — the upgrade map`
2. `feat(shared): category colors` (schema, flavor lookup, editor field, data)
3. `feat(shared): islands layout draft` (data only)
4. `feat(client): island tints and labels`
5. `feat(client): fly to an island and back`
6. `feat(client): upgrade minimap`
7. `feat(client): buyable counts on islands`
8. `feat(dev): move an island in the editor`
9. `refactor(client): remove the category view`
10. `docs(plans): 54 as built`

Steps 4–7 keep the category view working beside the map (the islands draw in
the whole-tree view only), so both can be compared in play until step 9.
