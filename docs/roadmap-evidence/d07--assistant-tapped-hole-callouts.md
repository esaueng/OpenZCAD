---
row: D07
---

The drawing assistant reads a tapped hole's callout with the sheet's hole
lookup: its digest, its proposal check and its auto-dimension request label a
cosmetic 1/4-20 UNC tapped bore `1/4-20 UNC THRU` (`1/4-20 UNC-2B THRU` with
a class) and agree with Dimension Check, instead of reading `Ø5.11`, marking a
classed callout broken or proposing a second callout for the bore. One
builder, `drawingAssistantSource`, gives all three the lookup (#3201;
`drawing-fits.test.ts`).
