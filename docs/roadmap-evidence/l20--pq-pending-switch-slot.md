---
row: L20
---

An unanswered post-quantum switch stays pending across a reload, in other
tabs and through a sign-out: each sent attempt keeps its own entry (its
slot, never a key) in device storage, so a retry refused from the same
classical head, or one that waited for the device lock while another tab
sent, reads the account back instead of reporting "not switched". An
attempt removes only its own entry and a read-back only the entries whose
slots it found closed, so a stale read-back never drops a newer switch
(#2618, #2662 re-check; `PostQuantumSettings.test.tsx`).
