---
row: U09
---

A running in-place command's bar and its own panel over the bar (Bend's
table) stand over the open Tools drawer, under the rail's popovers, so with
the model panels docked at tablet width the table's index, angle, position
and inside radius, which lay under the drawer, take a pointer again (#3060).
Options open still lift the bar to the popover layer. Evidence:
`test/e2e/sheet-metal-bend-panel-fit.spec.ts` hit-tests every control of the
bend table and the bar's Cancel and Done at 1280 × 800, 820 × 1180 and
820 × 550, model alone and every panel docked;
`apps/web/src/styles/viewerResponsiveContracts.test.ts` pins the layer.
