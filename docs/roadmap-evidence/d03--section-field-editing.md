---
row: D03
---

Section editing commits only what was typed: a focus change or a cleared
entry leaves the cut where it is, a refused step position reads back as the
stored one with a message naming the step already there, and Add step never
generates a step on top of the last (it says when the line has no room).
A section's cut, steps and a detail's radius are shown and typed in the
project's display unit with a nudge of about half a millimetre in every
unit, and show the stored value to a tenth of a micrometre. A step to the
depth the line already runs at changes no plane: the cut and its line are
those without it, and the spans are numbered over the declared steps, so
that step keeps its slot and the spans after it keep their names. The cut
edges of two spans at one depth carry their own segment names, so a
dimension follows its span when a jog moves, and a dimension stays on its
own edge when another edge moves to where it was. A value typed for one
view commits to it when the canvas selects another first, never once an
undo has taken the view away; the text a field shows typed back commits
nothing, an explicit value over a rounded display commits, and depths and
positions within the model length tolerance are one (`DrawingNumberField.test.tsx`,
`sectionSteps.test.ts`, `DrawingWorkspace.test.tsx`,
`topology-resolution.test.ts`, `drawing-stepped-sections.test.ts`,
`drawing-stepped-sections.spec.ts`).
