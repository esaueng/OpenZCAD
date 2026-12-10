---
row: M16
---

The stale-projection trace marks a manually suppressed step's stand-in stale
only from where its input already was, so a later in-place Move no longer
refuses a sound sheet linked to it (#2853), and a body downstream of a reader
(a copy of a Loft) carries that reader's own resolved repair target in the
STEP/IGES/layout note (#2480) (`sheet-metal-flat-pattern-source.test.ts`).
