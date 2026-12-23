---
row: M14
---

Pre-v60 content schema guards (#2964, follow-up to #2574): a document claiming an older schema is refused before normalization when it holds a U09 region revolve (`profile` on a revolve, v38), an M14 throated worm wheel (`throated` or `outsideDiameter`, v43), a D03 drawing section view (v47), an M15 modeled screw thread (v53), or M14 teeth over part of a body's face (`offset`, `anchor`, or `faceWidth` on teeth cut into a body, v55), in its nodes or drawings, its retained undo history, or a logged command or patch. Shared field names (`profile`, `offset`, `anchor`, `faceWidth`) are judged by the kind each patch edits. Creating or editing the same content in such a document is refused too (`test/pre-v60-content-schema.test.ts`).
