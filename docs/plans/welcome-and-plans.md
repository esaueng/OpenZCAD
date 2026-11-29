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
  what OpenZCAD is, four highlights, **Get started** (focus moves to the new
  project's name) and **See plans**. It says where its content goes ("You can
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
  too. Tabs: **Overview** (the welcome's content) and **Plans** (Free beside
  Premium). The footer carries the build, source code and privacy links, and
  on the Start screen **Show welcome again**.

## Plans table

`apps/web/src/lib/planAllowances.ts` states the official deployment's default
allowances as copy, because the client bundle cannot import the server's
policy. `test/plan-allowances.test.ts` compares it with
`accountEntitlements` and fails when a default changes without the table. A
deployment may override the defaults; Settings › Account shows an account's
effective allowances. Until billing exists, Premium is by invitation and
**Upgrade** is disabled with "coming soon".

## Billing (next)

- Provider: Stripe Checkout and Customer Portal, or a merchant of record
  (Paddle, Lemon Squeezy) that handles VAT and sales tax. Owner decision.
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
