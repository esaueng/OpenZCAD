---
row: L03
---

A saved version open for preview no longer keeps Build's edit steps in the stage line (#2424): the line is chosen in one place, `composeWorkspaceGuidance` in `apps/web/src/lib/workspaceGuidance.ts`, which puts "Previewing a saved version · read only · close it to edit" ahead of every edit step (a picked edge's "Drag the arrow to set the fillet on edge…", an armed tool, a picked edge or feature, two picked bodies), and opening a preview ends a command running in place as a workspace switch does. `lib/workspaceGuidance.test.ts` covers each step with the preview open and closed.
