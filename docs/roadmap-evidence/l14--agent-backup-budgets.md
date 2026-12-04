---
row: L14
---

Granted backups are hashed and checked for JSON complexity while streaming. The
bridge shares overlapping reads of the same grant and caps concurrent MCP calls.
The grant tests cover structural refusal, shared reads, and revision changes.
