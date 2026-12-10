---
row: I04
---

The mesh export's printability check names bodies that share material (#2367): it runs the exact clash query AS04 uses on every pair of exported bodies where the files place them, reports each overlap with its shared volume in mm³, tells touching pairs and pairs the kernel cannot settle apart from overlaps, and no longer calls overlapping bodies ready for slicing, while the export stays open for an intended overlap (`test/mesh-check-body-overlap.test.ts`, `apps/web/src/components/ExportDialog.test.tsx`).
