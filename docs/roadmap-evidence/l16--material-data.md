---
row: L16
---

Slice B, material data, delivered 2027-01-02. A custom material holds stiffness,
Poisson’s ratio, yield strength, thermal expansion and heat conduction beside
its density, each with an optional source (schema v177, builds on v176). The
presets have values read from named data sheets and standards; a metal’s yield
strength is its standard’s minimum. Oak has none, because wood has no single
value. The values save, undo, replay and go through configurations, shares and
Insert project with the material, and a unit conversion changes none of them:
only what is shown follows, in ksi beside inches. `solverMaterial` gives a solve
its material or names every value it lacks, as the engine does
(`test/material-properties.test.ts`, `test/simulation-engine.test.ts`,
`Inspector.test.tsx`). Next is slice C, study setup.
