---
row: D01
---

Drawing sheet sets and view scales (schema v167, built on v166). Draw
exports every sheet as one vector PDF, in tab order, with each page's own
paper size, orientation and title block. The active sheet still exports by
itself. View properties can inherit the sheet scale, choose a preset or
take a typed paper-to-model ratio of positive whole numbers from 1 to 1000.
The editor and printed page label differing ratios. Each view chooses its
scale independently, including views aligned with a base. Layout and picking use the
view's scale, while annotations keep their model values. Fit and Auto scale
preserve explicit view and detail scales. Older schemas refuse view scale
overrides in the document, edit history and drawing commands. Evidence:
`test/drawing-sheets.test.ts` (PDF page tree, page boxes, title blocks,
scale persistence, undo, replay and fitting),
`test/drawing-annotations.test.ts` (paper geometry and measured text), and
`test/e2e/drawing-pdf-view-scale.spec.ts` (preset and custom scales,
undo/redo, reload and mixed-paper export). Custom view angles remain open.
