---
row: F06
---

A mesh file of the active row reads its builds' failures as STEP and IGES do (#2825): a part whose pinned row fails to build it, built by the export whether or not Assemble has built the row, is left out of STL, 3MF and OBJ and named in STEP's words, the status counts what the file holds, and a file the failure leaves nothing of is refused with that reason; the model's own failures are read from the scope STEP is asked for (`MeshExportFailureOptions`; `test/mesh-export-pinned-row-failure.test.ts`, `apps/web/src/worker/geometryWorker.test.ts`, `apps/web/src/lib/meshExportPackage.test.ts`).
