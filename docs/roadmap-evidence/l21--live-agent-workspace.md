---
row: L21
---

Slice B1: the agent API runs inside the app tab against the open project.
`AgentWorkspace.commit` now takes a checked plan (the preflight's commands,
base, proposal and undo label) instead of a finished document; the file
workspace runs that plan as its own transaction (`runCommitPlan`), and
`LiveAgentWorkspace` (`apps/web/src/lib/agent/`) lists only the session's
project, derives on the app's kernel worker, shows preflight through the
app's preview path and commits through `applyPatch` / `commitCheckedPatch`
as one "Apply agent patch" step, so viewer role, edit lease, workspace mode
and the exact version fence apply unchanged. A project switch pauses the
session for good (`paused`); a gesture, edit session, tool or kernel job
answers `busy` with `retryAfterMs`. A transport-agnostic `AgentPipe` feeds
the MCP dispatcher, with an in-process test pipe compiled only into
`VITE_E2E=1` builds (`agent-api.test.ts`, `liveAgentWorkspace.test.ts`,
`live-agent-workspace.spec.ts`).
