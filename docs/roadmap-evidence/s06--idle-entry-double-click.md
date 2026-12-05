---
row: S06
---

Idle plane pick and viewport re-entry. With no command running, the Sketch
tool (S, its tile, command search) follows the pick: a selected planar face
is entered at once, normal to it, through the same face attachment as the
selection chip's Sketch, and a datum plane selected from its row or its quad
is entered by id, as the prompt's datum button does. A pick that cannot be
used yet (the exact build or the datum's frame still pending) is refused with
the reason and keeps the selection; with nothing usable picked the plane
prompt opens as before. A double-click on a finished sketch's curve or
region re-opens that sketch in Select, through the same path as its History
row's double-click; a touch double-tap takes the same route. Outside that,
a double-click keeps its meaning (edge run, body, fit view), and inside a
sketch it never re-enters another one. The pair is judged by the state its
first press found, so a double-click whose first click answers a section
pick cuts on the sketch's plane without re-opening it. With a command card
or in-place command open, the Sketch tool asks for a plane as before; only
the selected datum's own edit card gives way to it. Body picks keep the quiet-stage
boundary: while sketching, a click or double-click on a body neither selects
it nor leaves the sketch, since leaving by acting elsewhere belongs to the
sketch-overlay proposal (design review B1), which is still to be prototyped
and measured. Evidence: `apps/web/src/lib/interaction/sketchStart.test.ts`
and `test/e2e/sketch-idle-entry.spec.ts`. Remaining: hover plus key entry
(U05 names no key, and Space is Normal to selected face), world-plane tiles
as the idle prompt, same-plane continuation, hint and snap visibility, and
the sketch-overlay and dimension-on-draw prototypes with their measured
comparisons.
