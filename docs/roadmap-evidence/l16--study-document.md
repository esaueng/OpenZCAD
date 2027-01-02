---
row: L16
---

Slice C, first half, delivered 2027-01-02: the studies in the document (schema
v178, builds on v177). A study holds the supports and loads of one part on its
faces, and its element size; it is edited by `study.*` commands that undo,
replay and never rebuild. It follows its part through later steps that remake
the body, and keeps its faces through a dimension edit by their lineage names,
which it also asks the kernel for after a Combine. A face that is gone leaves
its support or load broken; nothing takes its place
(`test/simulation-studies.test.ts`, on the real kernel). Share links and
diagnostics leave studies out, and a stored-unit conversion waits for them.
Next is the Simulate workspace that edits them.
