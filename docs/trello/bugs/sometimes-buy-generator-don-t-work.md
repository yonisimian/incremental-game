---
trello: https://trello.com/c/203gjz4w
status: open
---

# Sometimes buy generator don`t work

**Status (2026-12-19):** Not fixed. Likely cause: the generators panel replaces its list's HTML whenever a cost, count or affordability changes, so a click whose press and release land on different button elements is lost. #172 fixed the same pattern for tree nodes.
