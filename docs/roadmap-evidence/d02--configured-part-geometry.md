---
row: D02
---

Part of #2840 (PR 1 of 3): an exploded view, and any view on a sheet with a parts list or balloon, now draws an assembly part pinned to another configuration from that configuration's exact build, as Assemble shows it. Each distinct pinned configuration is built once per sheet on screen or being exported (one build for the issue's two-part example, three for three pinned configurations across two views). The sheet's stored fence gains a `|p:` part, so a sheet goes stale when a part's configuration changes; older fences still parse, and there is no schema change.

- A body is drawn from a part's configuration only when the body that stands for the part is certain: the part's own body, live in the active build, with every part that stands for it pinned to one configuration, and in an exploded view placed by no joint (a joint's pose is solved from the active build). Otherwise the part is drawn as before and the guard (#2850) names it and holds the export.
- A configuration that is still building shows the view as pending, and one that failed, or in which a feature failed, shows it as not built; the export is held in both cases. The guard reads how each projection actually drew a part, so a drawing made before the configuration's build landed is never taken for one made from it. A configuration whose build does not show the body falls back to the guard.
- The export stays held while a dimension, note, balloon, hole table or cosmetic thread on such a part is not yet read from its configuration (PR 2). It is also held for section views and kept drawings (PR 3). Existing annotations on an affected part are marked lost the first time the sheet is drawn after this change (`viewPartRows.test.ts`, `partRowFence.test.ts`, `DrawingWorkspace.pinnedRows.test.tsx`).
