# Welcome, About and paid Premium

Roadmap: **L19**. Builds on the Free/Premium policy of **L10**
([account tiers](account-tiers.md)).

## Where the product is introduced

`zcad.app/` stays the app. A separate marketing homepage at `/` (moving the
app to `/app`, or serving either by cookie) was considered and set aside: it
changes or overloads the address every bookmark, installed app, invitation
and device-approval link uses, and a subdomain would strand the local
projects and encryption keys that belong to the `zcad.app` origin.

Instead the app introduces itself:

- **Welcome card.** On a first visit the Start screen shows a short card:
  what OpenZCAD is, end-to-end encryption on a card of its own, the other
  highlights, **Get started** (focus moves to the new project's name) and
  **See plans**. It says where its content goes ("You can
  find this again in About"), and the About entry is highlighted for a few
  seconds after it closes. Seen is a per-device flag in localStorage
  (`openzcad-welcome-seen:v1`); unreadable storage counts as seen.
- **When it does not show** (`shouldOfferWelcome`): the desktop and iOS
  shells, an installed (standalone) app, any address with a fragment (an
  invitation, share or device-approval link opens its own dialog), a device
  that already holds projects of its own, and E2E builds unless the page sets
  `window.__ozWelcome = true`.
- **About OpenZCAD.** Opened from the Start screen column's foot and from
  Settings › Advanced › About this build, so it is reachable inside a project
  too. Tabs: **Overview** (the welcome's content, with more on encryption:
  what it hides, who holds the keys, and its limits) and **Plans** (Free
  beside Premium). The encryption copy makes only claims the privacy policy
  makes, and says encryption is off until the account turns it on. The footer carries the build, source code and privacy links, and
  on the Start screen **Show welcome again**.

## Plans table

`apps/web/src/lib/planAllowances.ts` states the official deployment's default
allowances as copy, because the client bundle cannot import the server's
policy. `test/plan-allowances.test.ts` compares it with
`accountEntitlements` and fails when a default changes without the table. A
deployment may override the defaults; Settings › Account shows an account's
effective allowances. Until billing exists, Premium is by invitation and
**Upgrade** is disabled with "coming soon".

Premium will cost $10 a month or $50 a year. Its AI allowance is credits, not
requests per window: the table's **AI credits per month** row reads 25 / 250,
and **Private AI (zero data retention)** reads Yes / Yes, since the built-in
assistant takes the same zero-data-retention route on both plans. Premium's
pitch is 10× the credits, more storage and more requests at once. The Yes is
configuration, not a tier default, so the test also checks that both official
configurations set the `AI_ZDR_*` route and no longer set the free route's
switches (`AI_DEPLOYMENT_FREE_ENABLED`, `AI_ENCRYPTED_FREE_TRAINING_ENABLED`).

## AI credits and the private route (shipped)

- **Credits.** 25 a month on Free, 250 on Premium, resetting on the 1st at
  00:00 UTC until billing periods exist. A message costs 1, or 3 with
  drawings. The Worker charges at admission in the burst guard's D1 batch
  (migration 0070), refunds a message the provider failed after the one free
  retry, and lets the browser claim back a message whose retried patch failed
  exact preflight, once per message and 20 times a month. The assistant panel
  shows what is left and when it resets; out of credits, Free is pointed
  here.
- **Private AI, on both plans.** The built-in assistant goes to Inkling 2
  Mini on PrimeIntellect's flex endpoint, retrying a provider failure on
  MiniMax M3.1 Flash on Inferact, each pinned with zero data retention and
  data collection denied. #2519 gave it to Premium; the owner then moved Free
  onto the same route, replacing the free Nemotron model, whose route let
  NVIDIA log prompts and train on them. Live CAD tests chose them: Inkling 2
  Mini on that endpoint passed 39/40 requests (all 8 drawings) with no hangs;
  MiniMax on Inferact 13/20 at about 2 s; the free Nemotron model's paid twin
  4/20; every other host did much worse. The route's variables are
  `AI_ZDR_*`, with the older `AI_PREMIUM_*` names still read.
- **Spend.** Each request's reported cost is recorded and the account stops
  for the month at $0.30 of it on Free (`AI_FREE_MONTHLY_COST_CEILING_USD`)
  or $1.50 on Premium, with the same out-of-credits answer.
- **Asking first.** The built-in assistant asks once per account before its
  first request, with **Use AI** and **Don’t use AI**, and the Worker refuses
  built-in requests until the account allows it. Settings › AI Assistant
  changes the answer.

Details: [AI assistant › Credits](../ai-assistant.md#credits) and
[Asking first](../ai-assistant.md#asking-first).

## Billing (next)

- Provider: Stripe Checkout and Customer Portal (owner decision, 2026-12-17).
  The privacy policy names Stripe (section 13), and openzcad.com/terms/ and
  /refunds/ set cancel-any-time, no refunds. Deleting a profile must delete
  its plan and Stripe ids, as the policy's retention table states. Before it
  does, it must cancel any active subscription in Stripe (or refuse to delete
  until the user cancels), so a deleted account is never charged again.
- Worker routes: create a checkout session, open the portal, and a webhook
  that verifies the provider's signature, rejects stale timestamps and
  applies each event once.
- Storage: an `account_entitlements` table (account, tier, provider customer
  and subscription ids, status, current period end), applied as a D1
  migration before the dependent Worker deploys. An account is Premium with
  an active entitlement or a `PREMIUM_USER_EMAILS` grant.
- Secrets: the provider's secret key and webhook signing secret are Worker
  secrets listed in `secrets.required` for the stable Worker, never in the
  repository; local development uses test-mode keys in `.dev.vars`. Price ids
  are configuration. Tests sign fixture events with a test-only secret, so CI
  needs no billing credentials. Billing is off when the secrets are unset, so
  self-hosted deployments keep today's behaviour.
- Server-authoritative: the tier comes from the entitlement row, never from
  the client or a success redirect; the server chooses the price; logs carry
  event ids and types only.
- Before charging: terms of service, and the privacy policy names the payment
  processor.
