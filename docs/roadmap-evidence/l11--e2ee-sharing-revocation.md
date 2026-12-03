---
row: L11
---

The owner's Project sharing switch now revokes encrypted-project member reads
and writes at both request admission and transaction-time member/editor fences,
while preserving owner access and legacy default-on settings. Regression
evidence: `test/e2ee-member-roles.test.ts`.
