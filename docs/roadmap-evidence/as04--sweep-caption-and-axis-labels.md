---
row: AS04
---

Through motion's display says what it sampled (#2313, #2314, #2316): the
caption counts the even positions and their spacing apart from the
positions added where a result turns ("25 positions, every 0.08 s, plus 8
more between them"); the boundary tolerance and "may start up to" margins
round up with enough decimals to stay nonzero ("within 0.003 s" for a 1 s
study, `formatSweepSpan`); and a multi-DOF joint's ranges name their axis
("Pivot · Turn Y (0.0° to 360.0°)"). Evidence: `AssemblyInterferenceSection.test.tsx`,
`assemblyUi.test.ts` and `test/e2e/assembly-interference-motion.spec.ts`.
