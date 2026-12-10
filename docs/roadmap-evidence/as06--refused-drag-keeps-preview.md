---
row: AS06
---

A viewport press whose drag is refused (an edge-on joint, a grounded part, an AS09 loop follower) leaves the Assembly Player's preview, a playing motion, and the pose they show as they were; playback and the preview stop only once a drag session has started, which still builds from rest (#3012). Test: a scrubbed preview and then a playing study kept through edge-on and grounded refusals, and the next real drag stopping both and saving only the dragged joint (`apps/web/src/components/viewer/assemblyViewport.test.ts`, "leaves the player’s preview and playback on through a refused drag (#3012)").
