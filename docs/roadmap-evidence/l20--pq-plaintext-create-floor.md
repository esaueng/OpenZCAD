---
row: L20
---

Two #2618 release blockers closed: a switched account gets no plaintext
project when the session and config reads both fail, when another tab
records the floor after the new-project decision, or when a tab still
holding K₁ saves an "off". After the floor the "Encrypt new projects"
record names the account key it is MAC'd under (version 2; classical
records stay version 1), and the Worker refuses one that does not name the
current post-floor key. It stores a plaintext create, adoption or copy for
a switched account only while its stored "off" names that key (409
`E2EE_PQ_ENCRYPTION_REQUIRED` otherwise), whatever the rollout flags say,
and the insert carries the same condition, so a floor committed after the
check still refuses it. Its R2 upload is recorded pending under that
condition first (migration 0055's records), so a refused create writes no
object or leaves one the sweep removes; the preference write carries its
key rule the same way (no migration). The browser sends no plaintext
create without a readable session, re-checks the floor at the send gate
(`projectWriteGate.ts`, desktop name-only creates included) and counts
only a key-naming "off". Regression: `test/e2ee-pq-plaintext-create.test.ts`,
`apps/web/src/lib/projectRequestContext.test.ts`,
`apps/web/src/lib/projectFormatLoads.test.ts`,
`apps/web/src/lib/e2ee/projectPreferences.test.ts`,
`packages/crypto/src/account-records.test.ts`. The switch stays off until
#2618 is empty.
