---
row: D06
---

Dimension Check lists a view that draws an assembly part pinned to another
configuration as not checked until that view is drawn from the part's own
configuration (or says why it could not be), instead of checking the active
configuration's geometry for the part meanwhile; once drawn it checks the part
as its own configuration builds it (`DrawingWorkspace.pinnedRows.test.tsx`,
issue #2889).
