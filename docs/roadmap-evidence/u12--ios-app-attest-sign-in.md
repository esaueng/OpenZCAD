---
row: U12
---

App Attest for iPhone and iPad sign-in (security fix): the public
`openzcad-ios` client id no longer starts a sign-in by itself. A start needs
an Apple App Attest assertion from a key Apple certified for
`IOS_APP_ATTEST_APP_ID` (team ID and bundle ID), signed over a one-time
server challenge, the client id, the state and the PKCE challenge
(`/api/auth/desktop/attest/challenge`, `/api/auth/desktop/attest`). The key is
bound to the attempt, its one-tap approval, the exchange and every refresh
and access token (migration 0073); unset, the server signs no iOS app in.
The Swift client is staged. Regression: `test/app-attest.test.ts` (pinned
Apple root, chain, nonce, App ID, counter, environment) and
`test/ios-app-attest-auth.test.ts` (unattested, foreign-App-ID and replayed
starts refused; genuine app keeps proof, PKCE, state and expiry).
