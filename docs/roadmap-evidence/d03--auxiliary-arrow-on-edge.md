---
row: D03
---

An auxiliary view's source arrow lies on the line through the edge the view
was taken from, square to it and starting just outside the source's
footprint, instead of aiming at the middle of the whole source view, so in a
view of several bodies it points at the picked body in the sheet, SVG and
PDF. Saved views keep their schema: the edge is found again among the
source's straight lines square to the stored sight, the one nearest the
auxiliary view; the arrow aims at the middle as before only when there is
none (#2106; `drawing-auxiliary-views.test.ts`).
