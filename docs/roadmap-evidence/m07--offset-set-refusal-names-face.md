---
row: M07
---

A refused Offset faces step names the face the way the Inspector lists it: the reopened card lists every face of the set as "face 1 · Back face", "face 2 · Right face", … (stored order, named by each face's recorded normal, so the names hold after the faces have moved), and a later step's refusal reads "Offsetting face 1 (Back face) after the others…". On a step that moves several faces on one plane it names the face the kernel refused at ("face 2" for the back wall behind a pocket when a notch splits the back in two), or every face of the step when the kernel names none. A later step that changes the body's face count without an exact journal, such as a back wall pushed exactly onto a pocket's wall, now refuses naming that step's face instead of "Face 2 could not be followed", which blamed the face lost after it (`test/offset-faces-direct-edit.test.ts`, `apps/web/src/components/Inspector.test.tsx`, `apps/web/src/lib/refusalLanguage.test.ts`, #2377).
