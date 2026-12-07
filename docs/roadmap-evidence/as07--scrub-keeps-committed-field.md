---
row: AS07
---

Scrubbing a study no longer keys a joint value already committed with Enter
(#2087): the inspector's value field commits only what was typed since the
shown value last changed, so the blur a ruler press causes after the scrub
renders writes nothing (`AssemblyStudyFieldScrub.test.tsx`, PR #PRNUM).
