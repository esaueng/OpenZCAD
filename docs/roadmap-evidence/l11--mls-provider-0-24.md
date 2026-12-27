---
row: L11
---

The MLS crate runs `mls-rs-crypto-rustcrypto` 0.24.0, the provider version
ADR-024's stage (c) already names, with a refreshed lockfile and rebuilt
`packages/mls/pkg`. `cargo audit` reports no advisories for the crate's
lockfile. `mls-rs` stays at the vendored 0.58.0 because awslabs/mls-rs#424 is
unreleased. Cipher suite 0x0002, the package API and stored session state are
unchanged (PR #3366).
