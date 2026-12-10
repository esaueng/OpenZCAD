---
row: AS06
---

A joint slider that only takes and leaves focus (a Tab's key-up, a blur, a press that moves nothing) saves nothing: an Animate sweep's playing frame, or the last frame a Once sweep leaves showing, is no longer saved as the joint's rest pose with an undo step for an edit nobody made (#2992). The slider commits only after one of its own changes; a value set over the sweep's pose still saves once. Test: `apps/web/src/components/assembly/AssemblyPanel.test.tsx`, "saves nothing from a joint slider that only takes and leaves focus over an Animate sweep (#2992)".
