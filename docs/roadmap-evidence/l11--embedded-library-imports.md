---
row: L11
---

Device projects with files embedded in the document, which includes 7 of the
50 public library models, save to an encrypted account: each import is
referenced and its bytes follow as an encrypted blob, and a save state that
embeds a file is referenced when restored into an encrypted project
(`test/e2ee-encrypted-copies.test.ts`,
`apps/web/src/lib/embeddedImports.test.ts`,
`test/e2e/encrypted-content-blobs.spec.ts`, PR #3396).
