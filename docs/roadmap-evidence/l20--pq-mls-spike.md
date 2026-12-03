---
row: L20
---

Stage (c) MLS spike recorded in `docs/adrs/ADR-024-end-to-end-encrypted-projects.md` (Spike outcomes, 2026-12-03; code on the unmerged `spike/pq-mls` branch at 955aaf5): an `MLKEM768-P256` HPKE provider for mls-rs on private-use suite 0xF002 passes in Node, Chromium and WebKit (Safari and WKWebView outstanding); mls-rs refuses ReInit from an old tree with interior blank leaves (`NotASubgroup`), fixed by a one-line member-count patch or the fresh-group fallback, pending an owner decision; PQ Welcomes and the transition exceed the 256 KiB Worker limits at the 50-member cap; the mls-rs 0.58.0 bump is clean. Proposed resolutions for third-round open issues 1–3 added. Stage (c) stays proposed, not approved.
