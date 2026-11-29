---
row: U12
---

Slice 13, one-tap sign-in: the iPhone and iPad app no longer asks for the
8-character app code. Its approval page (`/?desktopAuth=<attempt>&nativeApp=ios`)
shows **Connect this app** after the email sign-in; approving returns a
one-time proof through `openzcad-ios-sign-in://approved`, which only the
app's `ASWebAuthenticationSession` receives, and the exchange for an attempt
approved this way needs that proof beside the PKCE verifier. The proof's hash
replaces the attempt's code hash (no migration), so the typed code can no
longer approve it; the Mac app keeps its code. Regression:
`test/desktop-auth.test.ts` (one-tap approval, pending without the proof,
wrong proof refused, Mac attempts refused code-less, no proof on code
approvals, another account cannot take over),
`apps/web/src/lib/appSignInApproval.test.ts`,
`apps/web/src/components/SettingsPage.test.tsx` and
`apps/ipad/Tests/NativeSessionTests.swift` (callback parsing, proof sent).
