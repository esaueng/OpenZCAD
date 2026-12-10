---
row: F06
---

With an explicit facet angle the mesh check runs the writers' own rebuild
(`angularExportSolid`), so it refuses what the export refuses and counts and
measures the rebuilt mesh each file holds (`mesh-check-angular-rebuild.test.ts`,
#2946).
