---
row: L01
---

Account refresh checks tab ownership at each device write, including quota
retries. Measurement sync retains newer device readings through repeated
revision conflicts. Account save status tracks queued writes and preserves
halts across connectivity changes (`account-project-refresh.test.ts`,
`measurement-cloud-sync.test.ts`, `cloud-project-autosave.test.ts`).
