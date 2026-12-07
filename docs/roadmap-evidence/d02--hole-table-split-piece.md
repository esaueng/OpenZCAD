---
row: D02
---

A hole table no longer reads a tap unread where a Split's other half, moved
and joined back, would carry a copy of another hole's axis onto it (#2496
part 4): `bodyPiecesAfter` records the half each piece went into, and the
placement walk drops a piece only where a Split plane parallel to the bore
proves the whole bore on the other side; a plane through the hole keeps
both, as main did. Evidence: `test/hole-tables.test.ts` (#2496 part 4
cases) and `packages/document-core/src/body-consumption.test.ts`.
