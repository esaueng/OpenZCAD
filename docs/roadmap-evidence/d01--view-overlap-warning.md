---
row: D01
---

A sheet now says when two of its views print over each other, such as an
enlarged detail across Isometric that "Fit views to sheet" moved with it: a
detail is measured by its own circle at its own scale, any other view by its
box, and the warning sits beside the border and title-block one without
blocking export (#2105; `drawing-sheets.test.ts`, `DrawingWorkspace.test.tsx`).
