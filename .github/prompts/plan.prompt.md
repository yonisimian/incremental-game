---
description: 'Use when starting any feature or non-trivial change — write a full plan (files, types, tests, open questions) in docs/plans before writing production code.'
name: 'Plan'
argument-hint: 'What to plan (feature, refactor, or change)'
agent: 'agent'
---

# Plan a feature or non-trivial change

Produce a written plan. Do **not** write production code yet — tests, types, and pseudocode inside the plan are fine.

1. **Where to write it.** New feature → an unnumbered `name.md` in `docs/plans/future/`. Move it to `docs/plans/wip/` while a branch for it is open (add the branch and PR to its `## Status:` line). Once merged, move it to `docs/plans/done/` as `NN-name.md` (`NN` = highest there + 1), even if steps remain — note them in the status line, set to `## Status: Done · <merge date> · <branch> · [#<n>](https://github.com/yonisimian/incremental-game/pull/<n>)`. Done plans never move back: remaining steps get a new plan in `future/` that links the done one. Refer to other plans by link, never by bare number. Small change to an existing system → a section in the relevant doc (`docs/DESIGN.md`, etc.). Pick whichever fits; don't create a doc if a section will do. If the plan grows from a card in `docs/board/`, fold anything the plan doesn't cover into it and delete the card.
2. **What to cover.** The problem, the approach, the files/modules touched, data or type changes, test strategy, and any open questions. Keep it proportional to the change — not every task needs a long doc. If the change builds a mechanic no shipped tree will use, or puts one in [docs/UNUSED-MECHANICS.md](../../docs/UNUSED-MECHANICS.md) into a tree, include adding or deleting its row there.
3. **Complexity check.** Flag any new abstraction, field, or coupling and justify it. Prefer deleting over adding. Call out speculative "in case we need it" work.
4. **Present and wait.** Show the plan and stop. Do not implement until I approve ("go", "implement", "looks good"). Iterate if I ask.

After approval, implement per the workflow in `copilot-instructions.md`: commit locally, self-review with `git diff HEAD~1`, run the affected tests, and wait for my review before shipping.
