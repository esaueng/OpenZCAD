---
row: L06
---

A desktop token refresh is bound to the session it started in: one that
finishes after a sign-out or an account switch stores nothing and clears
nothing, and the tokens it was issued are revoked (best effort). The window
may navigate only to the bundled app, or to the configured dev server in a
development build. Regression coverage in
`apps/desktop/src-tauri/src/desktop_auth.rs` and
`apps/desktop/src-tauri/src/navigation.rs`; the packaged app was not exercised.
[Session rules](docs/macos/authentication-flow.md).
