---
row: O01
---

Triage of qualification run 48423336670 on d930f5a6b (#2996). The wrapped
refusal case in `test/e2e/history-reorder-consumed-cutter.spec.ts` waits out
the two hidden frames a growing refusal is drawn in before it measures; the
faster style recalculation from #2748 had put every read inside them. The
3D mouse twist and roll in `test/e2e/space-mouse.spec.ts` let go in the page
on the first frame past the threshold, so a slow poll can no longer turn the
view a full circle. The autosave-debounce case in `test/e2e/cloud-sync.spec.ts`
fixes the fake clock's wall time before pausing at that same time, so a
stalled runner cannot leave the pause in the past.
