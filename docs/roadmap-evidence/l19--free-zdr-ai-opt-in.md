---
row: L19
---

Free moves onto the same zero-data-retention route as Premium (primary and
fallback, one pinned endpoint each, `zdr: true`, data collection denied,
OpenRouter fallbacks off; a plaintext project's provider failure retries once on
the pinned ZDR fallback, an encrypted project's stays on the primary), under tier-neutral `AI_ZDR_*` variables with the
`AI_PREMIUM_*` names kept as aliases; the official configurations retire the
free Nemotron route, and self-hosted deployments without the variables keep it.
Free gains its own hidden $0.30 monthly spend ceiling
(`AI_FREE_MONTHLY_COST_CEILING_USD`), enforced like Premium's, retries
included. Encrypted-project consent moves to copy version 4 with zero-data-
retention wording and binds the policy into its route, so consents to the old
free route are asked again once. Every built-in request now needs the account's
one-time opt-in ("Use AI" or "Don’t use AI", changeable in Settings › AI
Assistant), stored as the account's own record (migration
`0071_ai_data_consents.sql`, `PUT /api/settings/assistant-data-consent`, with
its time) rather than in synced settings, so no settings save, stale device or
other account's sign-in upload can give or restore it; the Worker reads only
that record and enforces it with `403 ASSISTANT_DATA_CONSENT_REQUIRED`. Each
answer names the account it was shown to and applies only while that account
is signed in and its users row exists. "Don’t use AI" always applies at once:
no ticket or revision, it bumps the revision and invalidates every
outstanding ticket, and on the client it blocks every send and aborts every
built-in request in progress, native credential preparation and 401 retries
included, before its save starts. "Use AI" is applied by compare-and-set
against the revision it was based on and presents a one-time ticket from its
read, bound to the reading session or desktop token, the account and the
revision and checked and used up in the write's own batch by the database's
clock, so a native host's replay after a 401 under a new credential writes
nothing; one gate (`builtInAssistantMaySend`) holds every panel send path,
and stays in force through a switch to a personal key until that switch is
saved to the account's settings. Strict
ZDR also needs the deployment's OpenRouter account set to "ZDR only" (Safety
Retention excluded), which no request parameter can do.
Plans, About, Settings, the privacy policy and the docs say all built-in AI is
private (`assistant-free-zdr.test.ts`, `assistant-zdr-routing.test.ts`,
`e2ee-assistant-consent.test.ts`, `plan-allowances.test.ts`,
`AssistantPanel.optIn.test.tsx`, `SettingsPage.test.tsx`,
`privacyPolicyPage.test.ts`, `builtInAssistantConsent.test.ts`,
`builtInAssistantDecline.test.ts`,
`app-settings.test.ts`; docs/ai-assistant.md).
