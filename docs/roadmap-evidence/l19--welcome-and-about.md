---
row: L19
---

First slice: the Start screen offers a first-visit welcome card (once per device; never in the desktop or iOS shells, an installed app, a link with a fragment, or to a device with projects of its own) whose content stays in About OpenZCAD, opened from the Start screen column's foot and Settings › Advanced. About › Plans states the default Free and Premium allowances; Upgrade reads "coming soon". Regression coverage: `apps/web/src/lib/welcome.test.ts`, `apps/web/src/components/StartScreen.welcome.test.tsx`, `test/plan-allowances.test.ts` (the table against `accountEntitlements` defaults) and `test/e2e/welcome.spec.ts`.
