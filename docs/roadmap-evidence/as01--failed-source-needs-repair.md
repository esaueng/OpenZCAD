---
row: AS01
---

Assemble tells a part whose source body was deleted ("Body deleted") from
one whose source is still authored but failed to rebuild ("Needs repair",
naming the feature to repair in Build); the part and its joints stay
intact either way (`staleSource.test.ts`, `AssemblyPanel.test.tsx`, #2185).
