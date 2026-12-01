---
row: F06
---

A configuration row's failure shows while the model is edited, not at
export. Once an edit settles (750 ms), every row an assembly part is pinned
to, every row a drawing view names and the row View shows are built in the
background through the one row build (`buildConfigurationRowWith`) on the
geometry worker, one at a time. A row is built once per model content
(results are cached by the content hash and the row); a new edit or the
model's own rebuild cancels the row under way, so a check never holds up
editing, and rows Assemble or View already build are read from those
builds rather than built twice. The configuration table shows each row as
OK, a stand-in (naming the feature that failed) or failed (with the step
and a plain reason, such as "Large: sketch Distance can't be solved —
constraints conflict."), with the detail on hover or keyboard focus, a list
of the failed and stand-in rows under the table, and a way to the sketch or
feature at fault. In Assemble, a part pinned to a failed row is no longer
drawn from the model as it is: it is left out of the view, flagged "Not
built" in the parts list, and its details say which row failed and why.
The check and its wording load on their own, outside the entry chunk
(#2463, `configurationRowHealth.test.ts`, `componentRowDraw.test.ts`,
`configuration-row-health.spec.ts`).
