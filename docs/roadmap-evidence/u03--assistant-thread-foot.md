---
row: U03
---

The assistant thread stays where the user scrolls at the foot of a reply taller
than the panel. It used to jump back to the ask there, which moved Apply out
from under the pointer and lost the click (`AssistantPanel.test.tsx`; the
`growing-holder.spec.ts` qualification failure of 16 December).
