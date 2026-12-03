#!/usr/bin/env bash
# Build the three variants and run the matrix in Node, Chromium and WebKit.
# From anywhere; writes spikes/mls/results/stage-c/. Single cargo job and
# one browser page at a time (shared machine).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
cd "$here"
rm -rf ../results/stage-c
for v in "" patched 0.58; do ./build.sh $v; done
cd "$repo"
node spikes/mls/mls-rs-pq/run-node.mjs
node spikes/mls/mls-rs-pq/run-node.mjs --pkg mls-rs-pq-058
node spikes/mls/mls-rs-pq/run-node.mjs --pkg mls-rs-pq-patched --no-sizes
node spikes/mls/mls-rs-pq/web/run-browsers.mjs
node spikes/mls/mls-rs-pq/web/run-browsers.mjs --pkg mls-rs-pq-058
