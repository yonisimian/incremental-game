# Board

Work we track in the repo: one folder per list, one file per card. It started as an import of the Trello board on 2026-12-19, without the archived cards.

## Lists

- [Alpha reviews](alpha-reviews/)
- [Monday](monday/)
- [Lobby/Game screen](lobby-game-screen/)
- [Bugs](bugs/)
- [Editor](editor/)
- [Attack & Pacts System](features/attack-pacts-system/)
- [Highlight system](features/highlight-system/)
- [Generator System](features/generator-system/)
- [Click System](features/click-system/)
- [Espionage](features/espionage/)
- [Better Code](better-code/)
- [Open Questions](open-questions/)
- [Ideas](ideas/)
- [Quality of Life](quality-of-life/)

## Cards

A card is the title as a heading, then the description, checklists and notes in plain Markdown. Cards imported from Trello keep their link in a header:

```yaml
---
trello: https://trello.com/c/…
---
```

A card that is partly done, or could look done, has a dated **Status** line under its title saying what exists and what is missing. No Status line means nothing is built yet.

## Working with cards

- **Add** a card: create `<list>/<card-name>.md`.
- **Move** a card: `git mv` it to the other list folder.
- **Finish** a card: delete the file in the PR that does the work. The PR and git history are the record.
- **Grow** a card into a design: when it needs a plan, write one in [docs/plans/future/](../plans/future/) and delete the card.
