#!/usr/bin/env bash
# Copy mls-rs 0.56.0 from the Cargo registry into vendor/ and apply
# reinit-member-count.patch. Run `cargo fetch` in ../mls-rs-pq first.
set -euo pipefail
cd "$(dirname "$0")"
src="$(ls -d "${CARGO_HOME:-$HOME/.cargo}"/registry/src/*/mls-rs-0.56.0 | head -1)"
[[ -d "$src" ]] || { echo "mls-rs 0.56.0 is not in the Cargo registry: run cargo fetch in ../mls-rs-pq" >&2; exit 1; }
rm -rf vendor && mkdir -p vendor && cp -R "$src" vendor/mls-rs
chmod -R u+w vendor/mls-rs
(cd vendor/mls-rs && patch -p1 < ../../reinit-member-count.patch)
