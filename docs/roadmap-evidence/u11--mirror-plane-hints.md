---
row: U11
---

Mirror, Split and Mirror pattern explain their plane (#2393, #2348): a typed
normal of 0, 0, 0 now says "The plane normal needs at least one nonzero
component" in the bar's status in place of the slide hint, marks the three
Normal fields invalid with that line under their row, and holds Done until a
component is nonzero (`standingRefusal` in `apps/web/src/lib/inPlace/tools.ts`,
surfaced by `useInPlaceCommand.ts`). A picked named datum plane, which has no
slide handle or Offset field, is hinted "Pick another plane, or edit the datum
plane to move it", new or edited; planes that slide keep the slide hint
(`tools.test.ts`, `useInPlaceCommand.test.tsx`, `InPlaceCommandBar.test.tsx`).
