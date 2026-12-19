---
trello: https://trello.com/c/hVaUcvMj
status: open
---

# Edit numeric validation with a string

**Status (2026-12-19):** Still happens. The editor's number inputs turn non-numeric text into 0, and 0 is a valid prepare time. Only the slot-cost fields reject a blank, and effect params show "value is required".

example: for prepare time in attacks I can write “hhh“ and it will let me copy the json without error nut the value will be 0
