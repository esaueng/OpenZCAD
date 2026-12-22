# Privacy policy page

The published privacy policy is the static page
[`apps/web/public/privacy.html`](../../apps/web/public/privacy.html), served
at `https://zcad.app/privacy` (Cloudflare's asset HTML handling maps the path
to the file; the Worker is not involved). It needs no script and no sign-in.
The app links it from Settings → Privacy & data and from the email sign-in
form; the desktop app links the hosted page. ADR-024 makes this page a
prerequisite for any public end-to-end encryption claim
([Delivery phases](../adrs/ADR-024-end-to-end-encrypted-projects.md#delivery-phases),
row 0).

It replaces the review draft in
[`privacy-policy-draft.md`](privacy-policy-draft.md). The maintainer supplied
the legal particulars on 2026-10-26: operator Esau Engineering LLC, contact
help@zcad.app (email only, no postal address), and governing law the State of
Michigan, United States (one sentence in section 1, the only place to edit).

## Placeholders

None left. The effective date (December 22, 2026, for the beta service, the
iPhone and iPad app, emails about our terms, comments, connected AI agents,
the second cookie and device use) is at the top of the page;
update it whenever the policy changes.
`apps/web/src/lib/privacyPolicyPlaceholders.test.ts` ("FILL IN BEFORE MERGE")
fails in `pnpm test:web` while any placeholder in square brackets and capitals
remains in the page, and passes once none do.

## Wording chosen without a maintainer decision

Where the draft left a question open, the page uses wording that is true
without a new commitment. Review these before merge:

- The lawful-bases sentence and the EU/UK representative or DPO line are
  removed: the maintainer confirmed the service is US-focused (2026-10-26).
  Restore them if the service targets EU or UK users.
- Cloudflare Web Analytics: the CSP in `apps/web/public/_headers` no longer
  allows its script or beacon (2026-11-14), so it cannot run on the app's
  pages even if it is enabled on the zone: the page holds decrypted models,
  unlocked account keys and share keys (ADR-024). The page says the policy
  blocks every third-party script but Turnstile. Edge traffic analytics,
  which need no script, are unaffected.
- Signed-out assistant counters: "kept without a set expiry". The code has no
  deletion path for them.
- App Attest key records (iPhone and iPad): "kept without a set expiry". The
  code has no deletion path for them, and deleting a profile leaves them.
- Names on comments: comments made through a share link have no account, so
  deleting an account leaves them, except replies in a thread it started: in
  a standard project those go with the thread, whoever wrote them. Its name
  on threads it marked resolved goes with "Delete all cloud data" (migration 0087) and stays when only the profile is deleted.
- Your own AI agent: the monthly data count is kept per account id until the
  month ends or the profile is deleted.
- Emails about terms and prices (section 12): the app sends neither. They
  match the promises in the website's Terms. Send them through Cloudflare's
  email service, to the accounts of both channels, or change that section.
- Glimpse retains Basic and Optional daily aggregates for up to 90 UTC days.
- Server logs: "for as long as Cloudflare's Workers Logs keep them for our
  account". The plan's window is not in the code.
- Backups: "up to 30 days", matching ADR-024 and the in-app copy for
  encrypting existing projects. R2 versioning and manual exports, if any, are
  not covered.
- Requests: "email help@zcad.app", with no response deadline.
- International transfers: data "may be processed in the United States and in
  other countries where Cloudflare and the AI provider operate".
- Children: "under 13", the US COPPA threshold.
- Changes: the current version is on the page with its effective date; no
  other notice is promised.
- Payments (section 13): Stripe, chosen by the maintainer on 2026-12-17,
  is named in the future tense because paid plans are not on sale yet.
  The billing-records retention ("until you delete your profile") is a
  requirement for the billing work in `docs/plans/welcome-and-plans.md`.
  Rewrite the section in the present tense when checkout ships.
- Legal requests: "We disclose data when the law requires it", with no promise
  to notify users.

## Keeping it true

Every statement in the page was checked against the code when it was
written; `apps/web/src/lib/privacyPolicyPage.test.ts` ties the figures it
states (session, cookie and code lifetimes, Trash, revision, room and version-log
retention, share-link and invitation lifetimes, the assistant's history
length, the configured AI provider, Basic statistics) to the constants and
deployment configuration that set them. When a change alters what the
service collects or how it protects it, update the page in the same pull
request. Re-read the encrypted-project sections before turning on
`E2EE_KEYS_ENABLED` or `E2EE_PROJECTS_ENABLED` for everyone: the page
describes encryption as opt-in per account and possibly not yet available.
