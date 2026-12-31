---
row: U13
---

Design polish of Assemble, Draw, View and Tweak in the regular workspace.

- **One solid accent per card.** "Start an assembly" shows Fixed as a word and
  a filled pin on its row, so Add is the one accent; names, pins, text and
  button share two edges, and a long list scrolls between them. The parts
  list's pins, a joint's Play, View's Loop and Export PDF on an out-of-date
  sheet no longer compete with the control to press either.
- **Tweak and View keep to their content.** The standing how-to lines and the
  second, mono name on each Tweak row are gone. The rows share the list's
  column tracks, so every field ends in one line whatever a value works out
  to. The Parts button wears a count only while its list is closed and there
  is more than one part.
- **Draw.** The empty stage shows the outline of the sheet to come. On a
  landscape tablet, properties open beside the sheet instead of shrinking it
  to a 170 px thumbnail and covering their own heading. On a phone Export PDF
  is on screen. The title block's automatic date is the local one (review
  J12).
- **Timeline.** In a narrow dock, Key and Close stay on the clock's line and
  the recording hint has its own.

`test/e2e/mode-panel-alignment.spec.ts` measures the card, the Tweak fields,
the drawing properties and the timeline at the sizes that broke, and fails on
the previous build. `test/drawing-sheet-format.test.ts` holds the local date in
two time zones. Judged from matching before and after captures at 1440 × 900,
1100 × 700, 1024 × 768 and 390 × 844, dark and light.
