---
row: U13
---

A new pattern along a path starts from the path's length, where it started
20 mm apart whatever the path: the copies share an open path out from end to
end, and a closed one with a last gap back to the original, down to a whole
millimetre or an eighth of an inch (two figures on a short path). They close up
where they would otherwise meet each other, measured turned where they follow
the path, or where a repeated feature would leave its part, and always stay on
the path. The spacing follows the path and the count until the user sets it.
Before anything is picked, a linear, grid or path pattern holds 20 mm in the
unit shown (1 in, 2 cm, 0.02 m) instead of 20 of any unit. Saved patterns and
edits keep what they store (`patternSpacing.test.ts`, `tools.test.ts`,
`useInPlaceCommand.test.tsx`, `path-pattern-start.test.ts` against the exact
kernel, `pattern-start-spacing.spec.ts`, `path-pattern.spec.ts`).

Known limit: the work is bounded whatever the path and the count, so it can end
before a spacing that keeps the copies apart, or on the part, is found; the
copies may then overlap or leave the part. On random hard paths, two in three
doubling back round a body sized to leave next to no room, a clear spacing was
missed in none of 32,697 patterns of three that had one, 4 of 23,124 of four,
none of 11,420 of six or ten, 1 of 1,344 of twenty, 9 of 591 of forty (1.5%),
35 of 740 of sixty (5%) and 23 of 192 of a hundred (12%).
