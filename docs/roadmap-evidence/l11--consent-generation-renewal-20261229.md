---
row: L11
---

Per-device assistant and live-agent consent now use authenticated consent
generations, with an explicit Stop before renewed Allow, listed-device write
signatures, bounded local minima, and generation-bound dispatch checks.
Migration `0088_e2ee_consent_generations.sql` keeps the project-document schema
unchanged. L21 is also affected. Focused evidence includes
`apps/web/src/lib/e2ee/consentGeneration.test.ts`,
`test/e2ee-consent-generations.test.ts`, the consent/relay unit suites, and
`test/e2e/encrypted-assistant-consent.spec.ts` and
`test/e2e/live-agent-connect.spec.ts`. The ADR amendment documents quota and
interruption behavior, conservative marker collisions and old-client limits.
