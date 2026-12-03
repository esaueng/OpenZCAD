---
row: L20
---

Worker side of a switched account's device list and contacts list (stage (b) wave 3A, migration 0074 held for the owner). It stores and serves each device's PQ key announcement with its key records. It accepts the PQ floor and later device-list format version 4 entries, verified hybrid under the identity's certified ML-DSA-65 key, with Seal 2 deliveries and migrated targets re-keyed. The floor append is fenced on the contacts list it names, closing ADR-024 open issue 1. From the floor on it refuses version 1 device-list entries, contacts records, identity transitions, approval grants and revocation cutoffs. `readPqFloor` (`apps/web/worker/e2eePqFloor.ts`) is the shared floor lookup. Regression and refusal tests: `test/e2ee-pq-floor.test.ts`, `test/e2ee-contacts.test.ts`.
