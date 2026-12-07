---
row: D02
---

Closes #2840 (PR 3 of 3): a section view on a sheet with a parts list or balloon now cuts an assembly part pinned to another configuration from that configuration's one build. That configuration's build is asked for the cut. The part's cut outlines, hatching and section edges, and the dimensions, notes, balloons and hole callouts on it, are read from that build. The section exports, current or kept. A kept drawing (the drawing an out-of-date sheet shows) records how each of its projections drew pinned parts. It is released when every pinned part a guarded view draws was drawn from its own configuration with nothing on it uncertain, and held otherwise.

- Still held, drawn as today with the guard's notice: a part its configuration does not cut (or does not build), and a section of an exploded view. The part's cut is asked of its configuration apart from any other cut on that plane, so it never spoils a view's own Configuration's section. The active configuration's cut asks for the same bodies as before, so it is never refused where it was not. A kept drawing stays held until an Update if it drew a pinned part another way, if its sheet listed no parts when kept, if a projection was kept from an earlier build, or if a paper note or an unreadable hole callout sits on the part (`DrawingWorkspace.pinnedRows.test.tsx`, `viewPartRows.test.ts`).
- No schema change. A sheet with such a section view goes out of date once, since its stored fence now names the part's configuration. Existing annotations on the cut part are marked lost the first time it is drawn.
