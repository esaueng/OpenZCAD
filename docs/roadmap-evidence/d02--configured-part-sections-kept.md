---
row: D02
---

Closes #2840 (PR 3 of 3): a section view on a sheet with a parts list or balloon now cuts an assembly part pinned to another configuration from that configuration's one build. That configuration's build is asked for the cut. The part's cut outlines, hatching and section edges, and the dimensions, notes, balloons and hole callouts on it, are read from that build. The section exports, current or kept. A kept drawing (the drawing an out-of-date sheet shows) records how each of its projections drew pinned parts. It is released when every pinned part a guarded view draws was drawn from its own configuration with nothing on it uncertain, and held otherwise.

- Still held, or refused: a part its configuration cannot cut refuses its section view, and the active configuration never cuts it instead. A section of an exploded view draws as today with the guard's notice. A kept drawing that drew a pinned part another way (before a parts list was added, say), or with a paper note or an unreadable hole callout on it, stays held until an Update (`DrawingWorkspace.pinnedRows.test.tsx`, `viewPartRows.test.ts`).
- No schema change. A sheet with such a section view goes out of date once, since its stored fence now names the part's configuration. Existing annotations on the cut part are marked lost the first time it is drawn.
