---
row: L19
---

Free moves onto the same zero-data-retention route as Premium (primary and
fallback, one pinned endpoint each, `zdr: true`, data collection denied, no
fallback to another host), under tier-neutral `AI_ZDR_*` variables with the
`AI_PREMIUM_*` names kept as aliases; the official configurations retire the
free Nemotron route, and self-hosted deployments without the variables keep it.
Free gains its own hidden $0.30 monthly spend ceiling
(`AI_FREE_MONTHLY_COST_CEILING_USD`), enforced like Premium's, retries
included. Encrypted-project consent moves to copy version 4 with zero-data-
retention wording and binds the policy into its route, so consents to the old
free route are asked again once. Every built-in request now needs the account's
one-time opt-in ("Use AI" or "Don’t use AI", changeable in Settings › AI
Assistant), which the Worker enforces with `403 ASSISTANT_DATA_CONSENT_REQUIRED`.
Plans, About, Settings, the privacy policy and the docs say all built-in AI is
private (`assistant-free-zdr.test.ts`, `assistant-zdr-routing.test.ts`,
`e2ee-assistant-consent.test.ts`, `plan-allowances.test.ts`,
`AssistantPanel.optIn.test.tsx`, `SettingsPage.test.tsx`,
`privacyPolicyPage.test.ts`; docs/ai-assistant.md).
