---
row: L01
---

Final D1 writes use the live session for encrypted device approvals and
plaintext invitation and link creation. Multipart part and completion writes
use the deployment's current sharing policy. Regression coverage in
`test/e2ee-account-keys.test.ts`, `test/plaintext-revocation-races.test.ts`
and `test/mesh-artifact-discard.test.ts` (#2682, #2683 and #2684).
