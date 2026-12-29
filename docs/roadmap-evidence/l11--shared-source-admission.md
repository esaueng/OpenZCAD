---
row: L11
---

Shared models (also L10) reserve decoded source space across open views,
leave the translation cache's save headroom, and release temporary sources
on exit after checking project, history, checkpoint and active claims
(`exactSourceResolver.test.ts`, `sourceBlobCleanup.test.ts`,
`e2ee-share-link-visitor.test.ts`).
