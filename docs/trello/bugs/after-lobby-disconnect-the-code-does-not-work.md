---
trello: https://trello.com/c/KFBos1Gi
status: open
---

# after lobby disconnect the code does not work

**Status (2026-12-19):** Not fixed. When the socket closes, the server removes the player from the room and destroys it if empty, but the client reconnects still showing the old room screen and code.
