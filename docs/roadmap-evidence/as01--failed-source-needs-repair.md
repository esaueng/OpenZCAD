---
row: AS01
---

Assemble tells a part whose source body was deleted ("Body deleted") from
one whose source is still authored but, by the build's own failure record,
failed to rebuild ("Needs repair", naming the first failed feature to repair
in Build); a pinned row's own state comes first, and the part and its joints
stay intact either way (`staleSource.test.ts`, `AssemblyPanel.test.tsx`,
#2185).
