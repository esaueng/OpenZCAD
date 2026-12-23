---
row: I04
---

The mesh export's scope line no longer calls a mesh ready for slicing after a refused re-check clears the passing verdicts (#2860) when a check already found it open or its bodies overlapping: the refusal keeps that unit's report without its figures, as #2950 keeps an overrun, and with no check yet the line reads as before (`apps/web/src/components/ExportDialog.test.tsx`, #2981).
