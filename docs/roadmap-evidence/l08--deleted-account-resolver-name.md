---
row: L08
---

Deleting all cloud data clears the account's name from other people's comment threads it resolved: migration 0087 stores the resolver's account id beside the name, gives each stored name to the one account it fits and clears the rest (`test/migration-0087-comment-resolver-account.test.ts`, `test/account-deletion.test.ts`).
