---
row: U13
---

Slice 2a, shared segmented control and icon stroke: `styles/components/primitives.css` paints one segmented control (`oz-segmented` track, `oz-segment` items: a recessed track, the tested tinted-fill selection, a whole-button hover for pointers that hover, the accent focus ring) for Settings' choices, the phone's panel tabs and library shelves, and the Build tools filter, which had four tracks and three selected colours. Each host keeps its own size, shape and semantics (radios, tabs, pressed buttons). Every lucide icon draws at one 1.75 stroke through `LucideProvider` (`lib/iconStroke.ts`), and the hand-drawn glyphs that sit among them read the same constant. `styles/primitivesContracts.test.ts` fails when a host drops the shared classes, repaints a selected item, or a glyph returns to the stock 2px stroke. The plan splits slice 2 into 2a and 2b.
