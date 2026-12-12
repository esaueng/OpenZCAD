---
row: M16
---

The bend table's per-bend inside radius, relief width and relief extension
now read and are typed in the display unit, as the Options lengths beside it
are: a millimetre bend shown in inches reads 0.118 in for 3 mm, a typed
0.125 is stored as 3.175 mm (through `evaluateEntryWithStored`, so a typed
unit such as `4 mm` and expressions behave as in every Options field), and
fields left unedited store nothing, so the stored lengths never drift
(`apps/web/src/components/SheetMetalBendPanel.test.tsx`, #2159).
