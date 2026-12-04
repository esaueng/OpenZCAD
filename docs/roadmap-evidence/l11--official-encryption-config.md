---
row: L11
---

Hosted beta and stable builds and their native bundles require a valid
encryption config before an unpinned device creates an account project or
writes a library record. Self-hosted web builds still support plaintext-only
deployments. Regression evidence: `apps/web/src/lib/projectFormatLoads.test.ts`.
