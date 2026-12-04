---
row: L14
---

The local MCP bridge requires POSIX ownership and no-follow file access before
resolving any project grant. Grant creation and reads refuse Windows, where
Node cannot enforce the bridge's ownership and path checks. Regression coverage
in `test/agent-bridge.test.ts` exercises the refusal and existing POSIX grants.
