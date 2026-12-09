---
row: O01
---

Triage of qualification runs 47917524451 and 48145423059 on 069a7d14b
(#2904). Sketch relation glyphs keep their chips through a save that changes
none of them (`useStructurallyStable`); a rebuild had taken every chip off
the page for a frame, and a new `@ci-smoke` case in
`test/e2e/sketch-relation-glyphs.spec.ts` pins it. The visual-selection drag
reads the pointer-following radius handle from #2781, the workspace-view sync
notice gives way to a live drag as #2780 decided, and the scripted custom
feature reloads only once the redo is saved.
