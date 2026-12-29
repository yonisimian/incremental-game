# Board

Work we track in the repo: one folder per area, one file per card. It started as an import of the Trello board on 2026-12-19, without the archived cards.

## Folders

A card sits in the folder of the area it changes. Two folders are exceptions and hold cards that need something first:

- [Bugs](bugs/): defects in the game, waiting for a fix.
- [Questions](questions/): waiting for a decision. Once decided, the card moves to its area as work, or is deleted.

Areas:

- **Gameplay**
  - [Attacks & pacts](gameplay/attacks-pacts/)
  - [Clicks](gameplay/clicks/)
  - [Generators](gameplay/generators/)
  - [Highlight](gameplay/highlight/)
  - [Espionage](gameplay/espionage/)
  - [Effects](gameplay/effects/): the effects engine and what effects can express
  - [Tree design](gameplay/tree-design/): the economy and the upgrade tree's content
  - [Modes & formats](gameplay/modes-formats/): new modes, player counts, match formats
- [Client UX](client-ux/): UI, toasts, settings, lobby and end screens, the Data panel, sound and VFX, accessibility
- **Dev tools**
  - [Editor](dev-tools/editor/)
  - [Simulator](dev-tools/simulator/)
- [Engineering](engineering/): tests, docs, tooling, infra, anti-cheat, release cleanup

## Cards

A card is the title as a heading, then the description, checklists and notes in plain Markdown. Cards imported from Trello keep their link in a header:

```yaml
---
trello: https://trello.com/c/…
---
```

An idea we haven't decided to build has `kind: idea` in the same header. `grep -rl 'kind: idea' docs/board` lists them all.

A card that is partly done, or could look done, has a dated **Status** line under its title saying what exists and what is missing. No Status line means nothing is built yet.

## Working with cards

- **Add** a card: create `<folder>/<card-name>.md`.
- **Move** a card: `git mv` it to the other folder, and fix any relative links to or from it.
- **Finish** a card: delete the file in the PR that does the work. The PR and git history are the record.
- **Grow** a card into a design: when it needs a plan, write one in [docs/plans/future/](../plans/future/) and delete the card.
