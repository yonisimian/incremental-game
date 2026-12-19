# Board

Work we track in the repo: one folder per list, one file per card. It started as an import of the Trello board on 2026-12-19, without the archived cards.

## Lists

- [Alpha reviews](alpha-reviews/README.md)
- [Monday](monday/README.md)
- [Lobby/Game screen](lobby-game-screen/README.md)
- [Bugs](bugs/README.md)
- [Editor](editor/README.md)
- [Attack & Pacts System](features/attack-pacts-system/README.md)
- [Highlight system](features/highlight-system/README.md)
- [Generator System](features/generator-system/README.md)
- [Click System](features/click-system/README.md)
- [Espionage](features/espionage/README.md)
- [Better Code](better-code/README.md)
- [Open Questions](open-questions/README.md)
- [Ideas](ideas/README.md)
- [Quality of Life](quality-of-life/README.md)

## Cards

Each card file starts with a small header:

```yaml
---
trello: https://trello.com/c/… # only on cards imported from Trello
status: open # or partial
---
```

Then the title as a heading, and the description, checklists and notes in plain Markdown. On 2026-12-19 every card was checked against the code, and a card that is partly done, or could look done, has a dated **Status** line under its title.

## Working with cards

- **Add** a card: create `<list>/<card-name>.md` with the header, and add a line for it to that list's README.
- **Move** a card: `git mv` it to the other list folder, and move its line between the two READMEs.
- **Finish** a card: delete the file and its README line in the PR that does the work. The PR and git history are the record.
- **Grow** a card into a design: when it needs a plan, write one in [docs/plans/future/](../plans/future/) and delete the card.
