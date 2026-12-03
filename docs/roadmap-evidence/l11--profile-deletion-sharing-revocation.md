---
row: L11
---

Deleting a cloud profile now permanently retires memberships, invitations and share links for its retained plaintext projects before erasing the sharing preference; migration 0072 closes the same fail-open path for already-deleted profiles and protects the migration-before-Worker rollout interval while active accounts without saved settings keep the default-on behavior. Encrypted memberships remain untouched, and the deletion preview states the collaborator impact. Regression evidence: `test/account-deletion.test.ts`, `test/migration-0072-profile-sharing-revocation.test.ts`, `CloudDataDeletionDialog.test.tsx`.
