---
row: M02
---

A Features Mirror Pattern whose reflection misses, removes nothing from or does not join the target no longer recommends a skip it has no control for: it refuses with "The reflection of <feature> misses <body>; move the mirror plane, or stop repeating <feature>." (also for a repeated fillet or chamfer whose edge it cannot find), while linear, circular, grid, point and path patterns keep their skip guidance (`test/mirror-pattern.test.ts`, #2396). History's Uses list and the dependency graph behind delete, suppress and repair now include every feature a feature pattern repeats, so a cut repeated from before the target body's last producer is a direct dependency and the last cut that is both is listed once (`apps/web/src/lib/featureHistory.test.ts`, `apps/web/src/components/FeatureHistoryPanel.test.tsx`, #2397).
