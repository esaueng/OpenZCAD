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
depth the line already runs at changes no plane: the cut, its line and its
named edges are those without it, and the cut edges of two spans at one
depth carry their own segment names, so a dimension follows its span when a
jog moves. A section edge's hash outranks its segment name, so a dimension
saved under another count of the segments stays on its edge. A value typed
for one view commits to it when the canvas selects another first, an
explicit value over a rounded display commits, and depths and positions
within the model length tolerance are one (`DrawingNumberField.test.tsx`,
`sectionSteps.test.ts`, `DrawingWorkspace.test.tsx`,
`topology-resolution.test.ts`, `drawing-stepped-sections.test.ts`,
`drawing-stepped-sections.spec.ts`).
