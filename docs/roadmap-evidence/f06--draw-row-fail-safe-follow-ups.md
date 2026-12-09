---
row: F06
---

Drawings on configuration rows refuse only what they must (#2554): a view refused from a row build that waited on a font or a source is drawn again once one lands; an import source that comes back after a temporary download failure, or a worker respawn, asks again for a row build that waited on it, so its exports are enabled again; a body a row does not build is left out of a shared section cut and refuses only the section views that draw it; a cut refused as over the reply's memory allowance gives back what it took; and a row's held answer counts its cut edge records against the cache budget (`DrawingWorkspace.pinnedRows.test.tsx`, `configuration-row-consumers.test.ts`, `geometryWorker.test.ts`, `rowBuild.test.ts`).
