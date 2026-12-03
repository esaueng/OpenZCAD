# Stage (c) post-quantum MLS spike (ADR-024)

Throwaway research code for ADR-024's "Open before stage (c)" list
(`docs/adrs/ADR-024-end-to-end-encrypted-projects.md`, Stage (c): post-quantum
MLS). It lives only on the `spike/pq-mls` branch and is **never merged**.
Nothing in `apps/` or `packages/` imports it. It changes no production crate,
committed WASM package, Worker route, migration or flag.

## What is here

| Path                                  | What                                                                                                                                                         |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/pq.rs`                           | The PQ provider: mls-rs-crypto-rustcrypto 0.22.1 with its HPKE KEM replaced by `MLKEM768-P256` (draft-ietf-hpke-pq KEM 0x0050) from rust-hpke 0.15.2         |
| `src/lib.rs`                          | Fork of `../mls-rs-wasm` (the PR #748 harness): main and rejoin scenarios with the suite and the tightened PQ policy as runtime switches                     |
| `src/stage_c.rs`                      | New scenarios: provider conformance, ReInit layouts, KeyPackages, sizes, tightened policy                                                                    |
| `suite.mjs`                           | The case matrix and its expectations, shared by Node and the browsers                                                                                        |
| `run-node.mjs`                        | Node runner                                                                                                                                                  |
| `web/`                                | Static page, module Worker and Playwright runner (Chromium and WebKit)                                                                                       |
| `run-all.sh`                          | Builds the three variants and runs every host                                                                                                                |
| `../mls-rs-pq-058/`                   | The same source against mls-rs 0.58.0 + mls-rs-crypto-rustcrypto 0.24.0 (bump trial)                                                                        |
| `../mls-rs-pq-patched/`               | The same source against mls-rs 0.56.0 with `reinit-member-count.patch` (vendor copy made by `prepare.sh`, git-ignored)                                       |
| `../bump-0.58/`                       | The production crate's unchanged `src/` compiled against mls-rs 0.58.0 (`cargo test`)                                                                        |
| `../results/stage-c/`                 | Raw JSON from the runs the ADR quotes                                                                                                                        |

The private-use suite is **0xF002**: suite 0x0002 (AES-128-GCM, SHA-256,
ECDSA P-256 framing signatures) with `MLKEM768-P256` as the HPKE KEM.
Leaf credentials carry a certification stand-in of the real size: 73 bytes
(version 2) on 0x0002 and 3382 bytes (proposed version 3 with ML-DSA-65) on
0xF002. User and device ids are 36 bytes in the size scenario.

## Run

Needs Rust 1.96.0 with `wasm32-unknown-unknown`, the wasm-bindgen CLI 0.2.126,
`pnpm install` at the repository root, and the Playwright Chromium and WebKit
browsers (`pnpm exec playwright install chromium webkit`).

```bash
# wasm-bindgen CLI, kept inside this directory's target/
CARGO_TARGET_DIR=$PWD/spikes/mls/mls-rs-pq/target/tools-build \
  cargo +1.96.0 install wasm-bindgen-cli --version 0.2.126 --locked -j 1 \
  --root spikes/mls/mls-rs-pq/target/tools
export PATH=$PWD/spikes/mls/mls-rs-pq/target/tools/bin:$PATH

spikes/mls/mls-rs-pq/run-all.sh
```

Or piece by piece, from the repository root:

```bash
spikes/mls/mls-rs-pq/build.sh            # mls-rs 0.56.0 -> spikes/mls/pkg/mls-rs-pq
spikes/mls/mls-rs-pq/build.sh patched    # + reinit-member-count.patch
spikes/mls/mls-rs-pq/build.sh 0.58       # mls-rs 0.58.0
node spikes/mls/mls-rs-pq/run-node.mjs [--pkg mls-rs-pq-058] [--no-sizes] [--only reinit]
node spikes/mls/mls-rs-pq/web/run-browsers.mjs [--pkg mls-rs-pq-058] [--browsers chromium,webkit]
(cd spikes/mls/bump-0.58 && CARGO_BUILD_JOBS=1 cargo +1.96.0 test --target-dir target)
```

Every build uses one cargo job and keeps `target/` inside the spike.

**Safari / WKWebView is not run here.** It needs macOS. On a Mac, serve
`spikes/mls/` (any static server), open `/mls-rs-pq/web/?auto=1` in Safari
and collect the JSON the page POSTs to `/results`. For WKWebView, load the
same page in the desktop shell. Never dispatch the `apple-silicon` workflow
for this.

The production TypeScript suite was also run against a 0.58.0 build of the
production crate by building `../bump-0.58` for `wasm32-unknown-unknown`,
running wasm-bindgen into a scratch directory, copying it over
`packages/mls/pkg` for one `pnpm exec vitest run packages/mls/src` run, and
then restoring it with `git checkout -- packages/mls/pkg`. Do not commit the
swapped package.

## Cases

| Case                    | Shows                                                                                                                                  |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `conformance`           | `kem_derive` = draft DeriveKeyPair; seal/open and the exporter interoperate with rust-hpke both ways; either KEM half matters; key validation |
| `main-*`, `rejoin-*`    | The PR #748 scenarios on 0x0002 and 0xF002, with the tightened policy off and on                                                        |
| `reinit-*`              | ReInit from a 0x0002 group to 0xF002 for different old-tree layouts, with one device offline and welcomed by its last-resort KeyPackage |
| `fresh-*`               | The fallback: after the ReInit Commit, the owner creates a fresh 0xF002 group without the reinit PSK; members check it against the ReInit and the old roster |
| `key-packages`          | Single-use and last-resort PQ KeyPackages; a classical KeyPackage refused by a PQ group                                                 |
| `policy-pq`, `policy-classical` | By-reference Update/Add refused, SelfRemove needs a departure, stale-leaf removal then recovery Add with a lost epoch race (PQ only) |
| `sizes-*`               | Message sizes at 16, 50 and 100 leaves; `-v2cert` and `-notree` decompose the PQ cost                                                   |

## Results (2026-12-03)

Every case met its expectation: Node 24 30/30 on mls-rs 0.56.0 and 0.58.0,
23/23 on the patched build (sizes skipped), and 27/27 in Playwright Chromium
(HeadlessChrome 156) and WebKit (27.2) on 0.56.0 and 0.58.0. Sizes agree
across hosts to within about 30 bytes (ECDSA signature encodings vary in
length). ADR-024's stage (c) section records the outcomes.

**Follow-up (2026-12-03).** `sizes-pq-50-v2cert-notree` and
`sizes-pq-100-v2cert-notree` measure the size approach the owner chose
(version 2 leaf certification, ratchet tree outside the Welcome), and every
size case now also reports `group_info_without_tree`. Raw JSON:
`../results/stage-c/node-mls-rs-pq-sizes.json` (Node, `--only sizes`).
