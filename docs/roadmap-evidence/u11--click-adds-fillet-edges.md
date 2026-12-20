---
row: U11
---

Click to add edges on a desktop: with a fillet or chamfer armed on held
edges, a plain mouse click on another edge of the same body adds it and a
click on a held edge drops it, as a tap does on touch, so edges that meet
round together without Shift. A repeat click at one spot is still "select
other" and replaces, and double clicks read only their own pointer's picks
(`apps/web/src/lib/interaction/pickAddsEdge.ts`,
`apps/web/src/components/viewer/tapPicks.ts`,
`desktop-click-add-edges.spec.ts`).
