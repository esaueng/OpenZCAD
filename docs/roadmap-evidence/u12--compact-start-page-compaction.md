---
row: U12
---

Slice 10 follow-up, the compact start page compacted after the 4 Dec 2026
iPhone review (the first project stood about halfway down the first screen;
an empty library was two and a half screens). The phone library's head shows
the OpenZCAD mark and wordmark instead of "Projects", which the shelf segment
already says, beside a + New project, a ⋯ sheet and Settings. The + creates
under the suggested name and the default units: a phone asks for neither, and
both are changed in the project sheet, so the launch card (name, units,
Import) is not drawn there. The ⋯ sheet holds View (Grid, List), Sort by
(when there is more than one project) and Import project. The shelf's
toolbar draws no search, order or layout, no lone "All" tab and no Shared tab
(Shared is a segment), and takes no row when nothing in it shows. A tile's
checkbox shows only once something is picked (a held press picks), and a
project's pin only once it is pinned; Pin and Unpin are in the tile's ⋯
sheet. The empty shelf drops its dashed box and note, and the examples are
one grouped list of single-line rows. Evidence: `StartScreen.compact.test.tsx`,
`startScreenContracts.test.ts`, and the compact e2e specs, which create
projects through the head's + (`newCompactProject` in
`test/e2e/compactHelpers.ts`) and, in `compact-library-settings.spec.ts`,
switch layout from the ⋯ sheet, pick by a held press and pin from the
tile's sheet.
