---
row: L21
---

Slice B6: the live-only tools. A live session (`createAgentApi` with a
`live` workspace) also lists `get_selection` (read: the user's selection as
the digest's `selection` block, `createCadDigestSelection`),
`get_view_image` (read: the view drawn offscreen by the image-export
capture, returned as MCP PNG image content, longer side at most 1024 px and
at most 2 MiB, refused rather than exceeded, and refused with no model or no
viewport) and `undo_agent_change` (edit: the session's own newest step,
through the app's Undo under the same role, lease and busy rules, refused
with `conflict` once the user edited, undid or redid since; the app's
normalizations, such as the topology reference repair after a fillet, do
not count). Drawing-sheet proposals run through `preflightDrawingPatch` on
the sheet open in Draw and commit their checked commands as one "Apply
agent patch" step; outside Draw they are refused. The file server's list is
unchanged. A plain face or edge pick no longer counts as `busy`. Evidence:
`agent-api.test.ts`, `liveAgentWorkspace.test.ts`,
`liveAgentPreviewSource.test.ts`, `test/live-agent-drawing.test.ts` and
`live-agent-workspace.spec.ts` (selection, fillet apply and undo, undo
refusal after a user edit, image bound).
