#!/usr/bin/env bash
# Build the stage (c) PQ spike WASM into ../pkg/mls-rs-pq (git-ignored).
# Single cargo job (shared machine). Needs Rust 1.96.0 with the
# wasm32-unknown-unknown target and the wasm-bindgen CLI 0.2.126.
#
#   ./build.sh          mls-rs 0.56.0 (the pinned version)
#   ./build.sh 0.58     mls-rs 0.58.0 (the bump trial, ../mls-rs-pq-058)
#   ./build.sh patched  mls-rs 0.56.0 + ../mls-rs-pq-patched/reinit-member-count.patch
set -euo pipefail
cd "$(dirname "$0")"
crate=.
out=mls-rs-pq
if [[ "${1:-}" == "0.58" ]]; then crate=../mls-rs-pq-058; out=mls-rs-pq-058; fi
if [[ "${1:-}" == "patched" ]]; then
  crate=../mls-rs-pq-patched; out=mls-rs-pq-patched
  [[ -d "$crate/vendor/mls-rs" ]] || "$crate/prepare.sh"
fi
export CARGO_BUILD_JOBS=1
(cd "$crate" && RUSTFLAGS="--cfg getrandom_backend=\"wasm_js\" --cfg mls_build_async ${EXTRA_RUSTFLAGS:-}" \
  cargo +1.96.0 build --locked --release --target wasm32-unknown-unknown --target-dir target)
wasm-bindgen --target web --out-dir "../pkg/$out" --out-name openzcad_mls_spike_pq \
  "$crate/target/wasm32-unknown-unknown/release/openzcad_mls_spike_pq.wasm"
ls -l "../pkg/$out"/*.wasm
