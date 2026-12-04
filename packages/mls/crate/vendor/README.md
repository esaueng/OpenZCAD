# Vendored mls-rs

`mls-rs/` contains the exact [crates.io release of mls-rs 0.58.0](https://crates.io/crates/mls-rs/0.58.0),
plus the patch below. The archive's SHA-256, verified against the registry
entry in `../Cargo.lock` before extraction, is
`2b270eb595cfada9f720ac9dec789b202f93515e8221ef3c73d598f5992094b6`.
`../Cargo.toml` resolves the exact `=0.58.0` pin to this directory via
`[patch.crates-io]`. The other MLS crates still resolve from crates.io.

The crate is dual-licensed under Apache-2.0 or MIT. The published archive
omits the license texts, so `LICENSE-apache` and `LICENSE-mit` are copied
verbatim from the [release source commit](https://github.com/awslabs/mls-rs/tree/67fc7e2efbb96188bca9fd67c8a45699c7d71de7)
recorded in the archived `.cargo_vcs_info.json`.

## Applied patches

- [awslabs/mls-rs#424](https://github.com/awslabs/mls-rs/pull/424) compares
  member counts during ReInit so that removing an interior leaf can leave
  a blank slot in the old tree. The vendored integration test is part of
  the upstream patch. OpenZCAD's `../tests/reinit.rs` exercises the same
  case with the project's pinned RustCrypto provider in the MLS WASM CI job.

## Security advisories

Because `mls-rs` now resolves from a path, not the crates.io registry, tools
that match advisories against registry packages (Dependabot alerts, a
registry-scoped RustSec query) no longer flag it. Check the
[RustSec advisories for mls-rs](https://rustsec.org/packages/mls-rs.html)
and the upstream releases by hand on every MLS bump, and whenever an mls-rs
security release is announced. A fixed release means re-vendoring by the
steps below.

## Updating the pin

1. In a reviewed version bump, obtain the new `.crate` from crates.io and
   verify its SHA-256 against the registry checksum before extracting it.
2. If a patch is still needed, replace this directory with the new release
   archive, preserve its license texts and Cargo metadata, and reapply
   each patch absent from the release. Update the checksum and patch list.
   Once the release includes all carried fixes, remove the vendored crate
   and the `mls-rs` entry under `[patch.crates-io]`. Remove the vendored
   paths from the source inventory in `packages/mls/build.sh` and
   `packages/mls/src/pkg.test.ts`.
3. Update the exact pin and regenerate the lockfile. Run the locked crate
   tests, then rebuild and check `packages/mls/pkg` with `packages/mls/build.sh`.
