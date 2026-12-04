---
row: L20
---

Vendored the checksum-verified `mls-rs` 0.58.0 crates.io release with
[awslabs/mls-rs#424](https://github.com/awslabs/mls-rs/pull/424). The MLS
WASM workflow tests ReInit after an interior leaf removal using the pinned
RustCrypto provider and reproduces the committed WASM from the patched source.
