---
row: U13
---

Touch and compact polish, and one column for every rail (owner, 30 December
2026).

- **Rails.** The instrument, View, Tweak, sketch, relations and Draw rails no
  longer fold into two or three columns, scroll, or shrink their targets on a
  short window; Draw's keeps one row where it lies under the sheet. What does
  not fit is named behind the rail's "…", least used first
  (`apps/web/src/hooks/useRailMore.ts`). Undo, Redo, a tool in use and an open
  panel's button stay on the rail; a view setting that is on, as the grid is
  by default, goes in its turn, so a phone keeps Fit view. The group lines run
  edge to edge and a variant's dot sits on its icon.
- **Phone and tablet stage.** Tweak's table and Assemble's card move the model
  clear of themselves up to 960 px wide, not only on a phone. A phone's rails
  end above an armed command's bar, which covered the last tool of each, and
  Draw's row of tools stands over the notice line. The search bar
  stands at one place in every mode, set in one size, with whole rows in its
  list and no Tools drawer open behind it. Phones 541 to 620 px tall place the
  modeling guide and the hidden panels' pill as taller ones do.
- **Section panel.** On a phone on its side it runs down to the notice row and
  keeps its measurement and DXF in view, which its foot cut off
  (`design-review-followups.spec.ts`).
- **Compact sheets.** "Pick a sketch plane" has equal tiles, one focus mark, a
  quiet Cancel and its Offset on the tiles' columns; group titles share the
  sheet title's edge, and the Display tiles line up.

`test/e2e/rail-overflow.spec.ts` checks, at eight window sizes for the model
rails and seven for Draw's, that each rail is one line of full-size targets
inside the stage and that every tool is on it or named in its menu, and presses
one there. `useRailMore.test.ts` holds the order and the buttons that stay.
Judged from matching
before and after captures at 390 × 844, 360 × 640, 844 × 390, 1024 × 768,
768 × 1024, 1180 × 820 and 1280 × 600, dark and light.
