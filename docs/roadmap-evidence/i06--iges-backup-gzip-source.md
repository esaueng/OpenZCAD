---
row: I06
---

The IGES backup round trip reads the translated STEP source from a version 2
backup, where #2597 stores it as base64 gzip (`encoding: "gzip"`), before
checking its STEP header; the stale plain-text read had failed whenever the
full browser suite ran (`iges-exchange.spec.ts`, #2653).
