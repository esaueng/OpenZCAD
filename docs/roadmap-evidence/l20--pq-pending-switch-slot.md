---
row: L20
---

An unanswered post-quantum switch stays pending across a reload and in
other tabs: its slot (identity generation and sequence, no key) is kept in
device storage, so a retry refused from the same classical head reads the
account back instead of reporting "not switched", and another page's send
reads as unknown. Every write that settles a read-back is a compare-and-set
on the entry it read with, so a stale read-back never replaces a newer
switch's slot (#2618, #2662 re-check;
`PostQuantumSettings.test.tsx`).
