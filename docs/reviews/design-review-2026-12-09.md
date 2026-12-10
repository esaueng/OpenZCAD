# OpenZCAD design review — 9 December 2026

**Build reviewed:** a local build of `main` at `d930f5a6b`, built once with `VITE_E2E=1 VITE_E2E_FULL_RENDER=1`: the production renderer, plus the e2e hooks that let signed-in, cloud, sharing and encryption flows run against the e2e suite's mocked API and its in-Node Worker fixtures. The deployed site was not reviewed.

**How it was tested:** eight reviewers ran in parallel, each owning one slice of the product and driving it by hand in headless Chromium (SwiftShader) through Playwright. They worked at 1440×900 in the dark and light themes, at 1024×768, and at 390×844 with touch. The viewport slice also covered 768×1024, 1024×600 and 360×640. Each reviewer made a keyboard-only pass and rechecked the previous review's findings in its slice. A finding marked **code** was read from source and not reproduced by hand. The source lines cited for the Major findings were checked again while merging.

**What this review adds:** Draw was driven by hand for the first time. So were the boolean, Extrude, Revolve, Loft and Sweep cards, sketches on a face and on a datum plane, sketch mirror and patterns, the Move gizmo, isolate, right-click on rows and panel headers, the resume and conflict dialogs, the colour picker, unused files, the assistant consent dialog, encrypted invitations, contact verification, device approval and an encrypted share-link visitor.

**Harness caveats:**

- Pointer input was synthetic, so latency and drag feel were not judged. Frame rate under SwiftShader was not judged either.
- At 390 and 360 px with touch the default "Automatic" layout loaded the regular workspace, not the opt-in compact one. Phone findings below describe that default.
- Signed-in flows saw only what the fixtures return. Three fixture artefacts are noted under [Coverage](#coverage) and were not reported as findings.
- Not tried: a real phone, Safari, Firefox, the desktop shell, and a screen reader.
- Evidence screenshots (about 335 MB) stayed in the review worktree under `test-results/design-review/<slice>/` and are not committed.

**Follows up:** [the 13 November review](design-review-2026-11-13.md) (I1–I87). Rechecks are listed under [Rechecks](#rechecks-of-the-13-november-review). The findings below are numbered J1–J73.

**Counts:** 21 Major, 40 Medium and 12 Polish, from 125 reviewer findings merged by root cause. No Blockers. Of the 87 earlier findings, 44 are fixed, 3 were not checked, and 40 are partly fixed or still open.

---

## Coverage

| Slice                      | By hand                                                                                                                                                                                                                                                                              | Code only, or not reached                                                                                                                                            |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Start screen and library   | Empty and populated library, grid and list, every tile action, folders by drag, Archive, Trash, multi-select, search, demo cards, import, startup and offline create, the whole tour on desktop and phone, the resume-session and conflict dialogs (mocked sign-in)                  | ResumeHistoryDialog and OS file drop (**code**); folder covers; Size sort; signed-in library sync failures                                                           |
| Chrome, menus and commands | Top bar at every size with all five demos, every File item, mode switcher, Panel layout, about 80 command-bar queries, Help & controls, right-click on History, Objects, Revisions and parameter rows and on panel headers, toasts, undo and redo in every mode, About               | Shift+F10 on rows (headless Chromium does not synthesise the event, so partly **code**); real cloud states; 1024 with touch                                          |
| Build                      | Every primitive, Union, Subtract and Intersect, Fillet, Chamfer, Hole, Shell, Mirror, Linear and Circular pattern, Offset face, Scale, Split, Move, Extrude, Revolve, Loft, Sweep, leaving a card unapplied, History (suppress, delete with dependents, rollback), Parameters        | Gear, Thread, Helical sweep, Rib, Wrap, Draft, Thicken; grid, point and path patterns; drag reorder; popped-out History                                              |
| Sketch                     | Plane prompt, sketches on a face and on a datum plane, every drawing tool, typed values, relations, driving dimensions to fully constrained, refusals, Mirror, both patterns, Offset, Trim, diagnostics, hand-off to Extrude and Revolve, re-edit, DXF import, phone with the keypad | Project edges, sketch Fillet, Chamfer and Extend; an over-constrained state (every conflict was refused first); light theme only at 1024                             |
| Viewport, panels, Tweak    | Every instrument, Section on three demos, Measure, saved views, selection rail, Select other, face drag and typed offsets with refusals, the Move gizmo, Isolate, the frame-rate overlay, docked and popped-out panels, seven viewport sizes                                         | Dragging panel headers with the pointer; Section in an empty project and on assemblies; Move's Two points and Pivot modes                                            |
| Assemble and Draw          | **Draw:** new sheet, dimensions, note, section and detail views, deleting views, the model fence and Update, a deleted body, PDF, SVG and DXF export and refusals, paper change, sheet tabs. **Assemble:** Scissors at four sizes, joint by picks, animations, View player           | Gear card (no plane pick on an empty project); auxiliary, datum and feature-control-frame tools; Balloon and Parts list; interference and exploded views; inch units |
| Settings, I/O, assistant   | All 11 Settings sections changed and reloaded, keymap editor, every export, 12 awkward import files, unused files, Open in slicer, the colour picker, the assistant against mocked routes (reply, proposal, undo, reject, 500, 429, 502), the encrypted-project consent dialog       | Shapr import, IGES failures, the unconfigured-assistant state, question cards and attachments                                                                        |
| Account, cloud, sharing    | Email-code sign-in, save chip states, storage, cloud deletion dialog, sharing as owner and visitor, share-page errors; and, through 84 copied suite tests with a screenshot before every action, encryption setup, passkey unlock, device approval, invitations, encrypted links     | Profile and whole-account deletion; restoring a revision; encryption flows in light, at 1024 and on a phone. Sign-in is email code only: no passkey sign-in exists   |

Fixture artefacts, not reported: the owner never receives the edit lease from the plain sharing stub, so owner tools stay in "Connecting to the live session…"; the encrypted Share footer always reads "Offline · you can edit" because the fixtures have no room server; Export project fails in the stubbed workspace because the artifacts route is not stubbed.

---

## Findings

Format: **What** · **Severity** · **Fix**. Findings that recur across slices are merged under [Cross-cutting](#cross-cutting) and are not repeated in the area sections.

### Cross-cutting

**J1 · A ready command is thrown away without a word.** In Build, pick two bodies for Subtract so the preview shows and Done is enabled. Then press B or S, click the Draw or Assemble tab, click a History row, or click the logo. The Subtract and its picks are gone: no dialog, no message, nothing to undo. "Apply the Move first?" exists but `UnappliedCardDialog` is mounted with `card="Move"` only (`apps/web/src/App.tsx:48526`). Move has its own version: with Options open after a 20 mm drag, one Escape cancels the whole Move and loses the drag. **Major.** Fix: raise the unapplied-card dialog for every card whose state differs from its opening state, and make Escape close Options before it cancels the card.

**J2 · Two irreversible actions still skip the confirm that their neighbours use.**

- File › Unused files › Remove permanently discards a stored imported original in one click, with "Confirm destructive actions" on (`UnusedMeshPayloads.tsx:150-185`).
- Settings › Controls › Reset all shortcuts reverts every custom binding at once (`KeymapEditor.tsx:104-115`). Reset settings and Clear log, beside it, both confirm.

**Medium.** Fix: the same in-page confirm ("Reset 2 custom shortcuts?"), or an Undo toast.

**J3 · Keyboard focus still falls to `<body>` after common actions.** Fixed since November in the keymap editor, the assistant, toasts and the Text tool. Still seen:

- Library: after Pin, after a bulk Move to trash, and after naming or cancelling a folder.
- The "Resume where you left off?" dialog never takes focus, so Escape does nothing until the first Tab.
- After File › Comments, after signing in, after Delete joint, and after J opens the Add joint card.
- S opens the plane prompt without moving focus into it (see J37).
- Tabbing past the colour picker's last control, and Tab from Search commands.

**Medium.** Fix: every surface that opens takes focus; every action that removes the focused element moves focus to its neighbour.

**J4 · Touch targets: the rails and top bar are fixed, the rest is not.** Tile controls, the top bar, View and Tweak rails, the keymap editor, assistant header and tour controls now have a 44 px reach. Still small at 390×844 with touch:

- Both sketch rails are 30×30, and the entity editor's close is 28.
- Build's dimension chips are 95×24, Options fields are 30 tall, and History's grip and ⋯ are 24.
- Assemble's pins, Play and Add are 24, the Limit checkbox is 13, and Delete joint is 24 tall.
- Draw's sheet tabs are 30 and its zoom buttons 28.
- Dialog buttons with no reach rule are 32 tall: Resume session, Open with default view, Decide later, and the startup screen's Back to projects.

**Medium.** Fix: extend the coarse-pointer rule in `touch-targets.css` to these classes.

**J5 · Kernel and parser text still reaches the user.**

- Hole on a filleted box: "The exact kernel could not build this exactly, and an approximate result was declined", with nothing about where the hole is or what to change.
- Setting a parameter to 0: `Feature "Box": invalid input: dx must be positive, got 0`, with a "Save reproduction" link.
- Import: an OBJ saved as `.stl` reports "Binary STL declares 1980379168 triangles requiring 99018958484 bytes, but the file has 219." An empty `.step` and a text file renamed `.step` both report "STEP file has no complete HEADER section."
- Export project and the cloud deletion dialog show `Unexpected token '<', "<!doctype "… is not valid JSON` when a route answers with HTML.
- The assistant shows "Internal error" for a 500 and "Assistant request failed (502)".

**Medium.** Fix: look at the content before parsing ("This file is empty", "This looks like an OBJ file — import it as OBJ?"), map kernel input errors to the field that caused them, and keep the raw text under Why?.

**J6 · Refusals wear a success tone, or appear only in the status lane.**

- Green success dot on "Project document is too large.", on "This project changed elsewhere…", and on "Parameter width was not added."
- Only in the bottom status lane: a refused parameter delete, a refused History reorder, and import failures after the first.
- Only in the library's truncated sidebar foot: Rename, Duplicate, Save a copy, Restore and Reset.
- The Parameters lane goes stale: after a second failed attempt it still names the first parameter.

**Medium.** Fix: a warning tone for every refusal, shown at the control that caused it, and the toast host for library notices.

**J7 · On small windows, panels and sheets still cover what they act on.** Framing beside docked panels is fixed at desktop sizes. Still seen:

- 390: the Assembly panel spans the full height, so the scissors cannot be seen while the hint says "Drag the moving part in the view".
- 390: Measure's panel covers the top of the part, and the label lands under the left rail, reading "00 mm".
- 390: Box Options plus the bar take the lower 60% of the screen and cover the preview.
- 390: Extrude started from a sketch leaves the profile and its arrow under the Build rail.
- 390: Draw's screen captions are larger than the 290×205 sheet and cover the views.
- 390: the Tools drawer reopens over the stage and the cube after a reload; at 360×640 the Tweak sheet covers Display, Views and the cube, and the scale rule is drawn across the part.
- 1024: the open Tools drawer covers the assistant panel, including the proposal's Apply button.
- 1024×600: the Section toolbox covers the cut, and the Box card covers the box preview.

**Medium.** Fix: on a narrow window open these as a short bottom sheet, frame the model in what stays clear, and clamp on-model labels to that area.

**J8 · Controls open underneath, or below the fold of, their own surface.**

- With Box Options open, the Width keypad and its "Define foo =" prompt open behind the Options sheet: only "ast 0.001 mm." shows at its edge. The bar meanwhile keeps the previous value's message.
- The Why? popover after a refused face drag is drawn behind the selection readout, cutting through "The solid is unchanged."
- Export mesh at 1440×900 ends at y 868 with Export at y 1100, and nothing shows that it scrolls. The phone layout has a sticky footer and is fine.
- At 1280×720 the encrypted New link actions sit under the Share dialog's sticky footer.

**Major.** Fix: stack value entry above Options, raise popovers above the readout lane, and use the sticky footer at every size.

**J9 · Undo cannot be trusted outside Build.**

- Ctrl+Z with nothing to undo says "Undid the last change.", clears the selection and cancels the armed tool. `handleUndo` runs before checking `canUndo`, and `historyStepMessage` falls back to "the last change" (`apps/web/src/lib/commandOutcome.ts:95-102`).
- Undo and Redo buttons exist only on Build's rail. In Tweak, "Parameter width updated." has no Undo action, so on a phone the change cannot be undone.
- After Ctrl+Z removes an assistant proposal's feature, its card still says "Applied — undo reverses it."

**Medium.** Fix: say "Nothing to undo" and leave the selection alone; show the Undo and Redo pair in every mode; have the proposal card follow history ("Undone · Redo").

**J10 · Row actions are mouse-only, and some rows get the browser's menu.**

- Help says "Right-click / Shift+F10". The viewport handles Shift+F10; History rows and panel headers do not, so on a Mac their menus have no keyboard path (partly **code**).
- A focused History row ignores Delete, although its menu advertises "Delete · Del".
- Objects rows, Revision rows and parameter rows open the browser's own context menu.
- Draw's tool rail is 21 separate Tab stops, and views on the sheet are not in the Tab order. The view cube's "Right view" face, hidden behind Draw's panel, is a Tab stop with no focus ring.

**Medium.** Fix: handle Shift+F10, ContextMenu and Delete in row `onKeyDown` as `StartScreen.tsx` and `DrawingSheetTabs.tsx` already do, give every row one menu, and use one roving Tab stop per rail.

**J11 · Lengths still lose their unit.** Parameters now stores `40 mm` as a length. Still bare: the Edit feature form ("20", "0"), the rectangle chip after Tab ("Width: 40"), Polygon's "R 9", "Offset added a circle of radius 11.", "Box width takes at least 0.001.", and Linear snap in Settings. Every demo parameter shows the unit "any", two of them with an unexplained amber dot. **Medium.** Fix: suffix every length with the document unit at one formatting point.

**J12 · Dates are taken in UTC, so they read tomorrow in the evening.** At 20:17 local time on 9 December a new sheet's title block printed 2026-12-10 (`sheetPage.ts:546-554`), and the data download saved as `openzcad-data-2026-12-10.zip` (`dataExport.ts:557`). **Polish.** Fix: format both in the local time zone.

**J13 · Typed values past a limit are clamped without saying so.** Settings now explains its clamps at the field. A joint Angle of 80 becomes 55 with only "Moved joint.", and a drawing view's Centre X of 440 becomes 420.0 with no message. **Polish.** Fix: the same inline note, such as "Stopped at the 55° limit".

**J14 · Small things several reviewers hit.**

- History's "↓ Latest" pill covers a row: "Mount h ↓ Latest r 3 · h 12 mm".
- Any face pick adds "Selected face: Datum feature / Feature control frame" rows to Objects, clipped, including during the tour and during Measure.
- A status chip that widens ("Edit not applied", a Draw banner) collapses the brand to its icon and moves the project title 117 px.
- Truncation: the Assemble speed select reads "Norma", toasts cut mid-word ("Demo ready · Try Tweak t…"), and History summaries cut mid-word.

**Polish.** Fix: pad the History list by the pill's height, show the annotation rows only in Draw, reserve the chip's width, and size selects to their longest option.

### Start screen and library

**J15 · On a phone in list view, the right half of Pin opens the ⋯ menu.** Pin and Actions are 24 px buttons 26 px apart, each with a 44 px reach, and Actions sits on top. Only about 13 of Pin's 24 drawn pixels pin. **Medium.** Fix: draw the two at 44 px side by side in list rows instead of overlapping reaches.

**J16 · Search ignores Archive and Trash and does not say so.** With "Hinge (copy)" archived, searching for it shows "0 of 5 match · No projects match". **Medium.** Fix: add "1 match in Archive · Show".

**J17 · The internal "Demo ·" name leaks, and Save a copy confirms out of sight.** The card says "Heat Sink"; the workspace title says "Demo · Heat Sink". On a phone the name gets 55 px, so every demo's title reads "Demo ·…". Save a copy makes "Mounting Bracket (copy)" but confirms only in the foot as "Duplicated Demo · Mounting Bracket a…". Reset stays enabled on an untouched demo. **Medium.** Fix: use the card's name everywhere, toast "Saved a copy as Mounting Bracket (copy) · Open", and disable Reset until the demo is edited.

**J18 · "Move to folder…" on one tile switches the whole library into multi-select.** It ticks the tile, raises the selection bar at the bottom of the window and opens that bar's menu about 600 px from the tile. After Escape the library is still in selection mode. **Medium.** Fix: a "Move to" submenu beside the tile's own menu.

**J19 · Library polish.**

- A failed import's warning toast follows the user into the next project.
- The `.txt` refusal lists the CAD formats but not the `.openzcad` backup the same button accepts.
- List view keeps an empty 180 px Status column for device-only projects.
- Properties writes "12/9/2026 8:18 PM" where tiles write "Dec 9, 2026".
- On a phone the tour's steps 3 and 4 arrive folded with Next hidden behind Expand.
- The resume dialog names the device only as "Desktop · 12/9/2026, 8:27:54 PM", and folds its reassurance behind "More".
- Still open from November: renaming to an existing name gives identical tiles with no hint (I14), and thumbnails are black in the light theme (I15, `partThumbnail.ts:383`).

**Polish.**

### Workspace chrome, menus and command bar

**J20 · Arrowing down the File menu changes the project's units.** Open File with Enter and press ↓ to scan the menu. On the Units row each ↓ both moves focus and chooses the next unit, mm → cm → m → in, and focus leaves the row on inches. The project saves the change. The row is a radio group whose handler takes ArrowDown as "next" and wraps (`TopBar.tsx:1756-1771`). **Major.** Fix: in the menu, ↑ and ↓ move between rows and only ← and → choose a unit, without wrapping.

**J21 · A longer project name folds the mode switcher to bare icons.** At 1024, "Demo · Visual Selection Reference" turns View, Tweak, Build, Assemble and Draw into 31×28 glyphs, and Assemble's cog sits beside the Settings gear. A long name does the same at 1440, and is still cut with only "Rename project" as its tooltip (`TopBar.tsx:336-375`). **Medium.** Fix: cap the name's width with the full name in its tooltip, fold the account and share glyphs before the modes, and give Assemble an icon that is not a gear.

**J22 · File › Comments opens a dead-end card that Escape cannot close.** Signed out, the enabled item opens "Save this project to your account to comment on it." with no action. Only its small × closes it, and it stays over the stage through later dialogs. **Medium.** Fix: disable the item with that reason, or give the card a "Sign in to comment" button and close it on Escape.

**J23 · The command bar has no typo tolerance or synonyms.** No results for "exturde", "round", "bevel", "drill", "cube", "preferences", "theme", "zoom", "delete", "share", "sign in" or "about openzcad". "build" returns "No command matches" while in Build. Short queries match description fragments: "mm" lists Comments. **Medium.** Fix: one-edit-distance matching on names, an alias table, and "Already in Build" for the current mode.

**J24 · Chrome polish.**

- The panel header menu lists both "Close" and "Close History", both "Pop out" and "Float", offers "Dock left" to a panel docked left, and says "Move to Right 1".
- About OpenZCAD is three levels down in Settings › Advanced, and the command bar cannot find it by "about" or "version".
- The brand button leaves the project but its accessible name is "OpenZCAD Dev".
- On touch the command bar's ghost completion is 14 px over 16 px text, so "export" reads "exportproject".
- One action has four names: Save revision, "Made a save point", "Name this save", Revisions.
- Context-menu labels start in two columns because only some items have icons.
- Still open from November: clicking any toast replaces the workspace with Settings › Activity log (I22); File is a `<details>` with no menu role (I24); the bar still shows three separate cloud indicators (I8).

**Polish.**

### Build

**J25 · A feature paused by rollback opens as broken and suggests deleting it.** Roll back after "Wall plate", then click the paused "Wall top edge break" row. The card says "This fillet's body isn't built at this point in the history… fix or restore that feature in History, or delete this fillet." Nothing is broken. **Major.** Fix: "Paused by rollback — Resume history to edit it", with Resume and no delete.

**J26 · Linear pattern opens straight into a kernel refusal.** The defaults are count 3 at 20 mm on a 40 mm body, so the first thing the card shows is "A cylindrical face of one body lies exactly on a cylindrical face of the other…", advising a different radius when the problem is the spacing. **Major.** Fix: default the spacing to the body's extent plus a gap, and word the refusal as "Copies overlap — increase Spacing to ≥ 40 mm" with a Use button.

**J27 · A circle-to-square loft commits as a twisted hourglass.** The preview twists about half a turn and pinches to a waist. Options offer no start-point or alignment control, and the "faceted approximation" warning appears only in Diagnostics. **Major.** Fix: choose least-twist start points by default, add an Align start control, and show the warning on the card before Done.

**J28 · Suppress and Delete count a feature's dependents differently.** On "Boss", Suppress says 3 later features and offers only "Suppress them too"; Delete says 6, and 6 is what fails afterwards. **Medium.** Fix: one dependency query for both dialogs, and a "Suppress only this" choice.

**J29 · Parameter errors land out of sight.** In the default dock a failing expression's message renders below the panel's visible 150 px. Setting `width` to 0 snaps the field back to "40 mm", losing what was typed. Deleting a parameter in use changes nothing in the panel; the lane alone says "Retype those to a number first." **Medium.** Fix: put the error in the row, keep the typed value, and offer "Replace with 60 mm and delete".

**J30 · The keypad offers to define a typo instead of completing a known name.** With `width` defined, typing `wid` shows "wid is not defined yet · Define wid =". Once bound, the chip reads "Width 40 mm", the same as a typed number. **Medium.** Fix: complete known names as you type, and mark bound chips ("Width = width · 40 mm").

**J31 · Extrude shows two surfaces, and its Options button is named after the operation.** E opens a top-right "Extrude · New feature" panel and the bottom bar together. The bar's Options button reads "Auto", then "New body". A distance of 0 closes the keypad, where Box keeps its keypad open. **Medium.** Fix: fold the corner panel's links into the bar, and label the button "Options · New body".

**J32 · A position typed at creation becomes a second History step.** Box Options › Corner produces "Box 2" plus "Place Box 2", and the Box's own Corner stays 0. Features are numbered "Box", "Box 2" while bodies are "Box 1", "Box 2". **Medium.** Fix: store the position in the primitive, and number features and bodies alike.

**J33 · Build card polish.** Chip order varies ("Width 30 mm" but "3 count"); Hole has both "Precise values…" and "Options"; "Path of 2 · pick more"; Union's "Keep orig…" is truncated; the Fillet refusal still prefixes "R:"; at 1024 the Box card wraps Done onto a second row. **Polish.**

### Sketch

**J34 · Revolve builds a body through its own axis, with no warning.** Draw a rectangle that spans the sketch Y axis, press E, choose Revolve and pick "Sketch vertical axis". The preview has stray internal edges, Done says "Revolved sketch.", and Diagnostics says "No warnings in this model." **Major.** Fix: refuse or warn when the axis crosses the profile's interior, and offer only the axis pills that lie on or outside it.

**J35 · Importing a DXF while sketching ignores the open sketch and its plane.** With a Front (XZ) sketch open, the import makes a separate sketch on Top (XY), which shows edge-on as one line; the open sketch stays empty. The import always uses `newCanonicalPlaneRef('XY', 0)` (`dxfImport.ts:1467`). **Major.** Fix: import into the open sketch, or ask for a plane with the picked face as the default.

**J36 · Patterns, Offset and Trim are applied blind.** Picks are not highlighted. Linear pattern takes a spacing and a count with nothing drawn, and its direction is the picked line's hidden start-to-end order. Circular pattern's copies land under the top bar and the command bar with no reframe. Offset's prompt sits on the circle it offsets. Trim highlights nothing on hover. **Major.** Fix: highlight picks, draw ghost copies while each value is typed, add a direction arrow with flip, and frame the result.

**J37 · By keyboard, the plane prompt is 53 Tabs away and shapes cannot be placed.** S opens "Pick a sketch plane" with focus on `<body>`. Inside the sketch, R then `40 Tab 25 Enter` places nothing because the first corner needs a click; Tab leaves for the Parameters panel and "25" lands in the command bar. **Major.** Fix: focus the prompt with arrow keys between planes, and let typed sizes place a shape at the origin when no click was made.

**J38 · On a phone the entity editor buries the sketch, and its close button cannot be tapped.** Tap a rectangle edge at 390×844: the two cards cover the whole canvas between the rails. The 28 px close button lies under the Snap/Grid readout. Fields are unrounded: "11.292030416752354". **Major.** Fix: a bottom sheet with a 44 px close, kept below the readout layer, with values rounded to display precision.

**J39 · A refused dimension blames the rectangle's own corner joins.** With 50 and 30 mm dimensions at 0 DOF, adding 60 to the opposite edge says it "conflicts with Coincident · corner 1 of Rectangle 1; Coincident · corner 2". The real conflict is the 50 mm dimension. **Medium.** Fix: rank user-placed dimensions above shape-internal relations ("conflicts with the 50 mm width · Edit").

**J40 · Clicking the Origin as a circular-pattern pivot silently drops the first pick.** The snap label offers "Origin"; clicking it resets the tool to step one with no message (`sketch/edits.ts:629`). **Medium.** Fix: accept the origin and any point snap as a pivot.

**J41 · Typed rectangle sizes are not previewed.** After typing 40, Tab, 25 the rubber band stays at the pointer's size; Enter commits a rectangle 2.4 times larger than shown. The chip swaps to "Height: 25 mm · Width: 40". **Medium.** Fix: drive the rubber band from the typed values and keep Width first.

**J42 · Finishing a re-edited sketch leaves the camera zoomed in tight.** After double-clicking a consumed sketch and pressing Finish, the view tilts back to 3D at the sketch's zoom and the body overflows the stage. **Medium.** Fix: restore the pre-edit camera, or fit the model.

**J43 · The DOF chip moves the rail under the pointer.** Its insertion after the first shape shifts every rail button 12 px on desktop. On a phone it pushes the grid toggle half under Finish. **Medium.** Fix: reserve the chip's slot from sketch entry.

**J44 · Enter does nothing while an axis pill has focus.** The bar advertises "Done Enter", but after clicking "Sketch vertical axis" Enter re-activates the pill and the Revolve stays open. **Medium.** Fix: return focus to the viewport after a pill pick.

**J45 · Sketch polish.** Ctrl+A selects four sides but the card still reads "Sketch entity · Line"; Polygon, Fit and Text start with the generic hint; "centre" and "center" are mixed; the Curve flyout never says "spline"; the Slot's "Extension" tag covers "Center spacing"; "Profile diagnostics… (+5 more)" cannot be expanded. **Polish.**

### Viewport, panels and Tweak

**J46 · A refused face edit leaves a thicker solid on the stage while the copy says "Solid unchanged".** Drag the bracket's top face up about 80 px. During the drag the refused shape is ghosted, which is right. After release the plate is drawn thicker in solid colour and half hides a mount hole. The suggested limit is "Keep 4 mm" after a drag and "Keep 2 mm" after typing 20, and 4 mm builds. **Major.** Fix: after a refusal draw the committed solid, and compute one Keep limit per face and direction.

**J47 · Section's default cut hides the cut face.** The default Front cut keeps the half nearer the camera, so the bracket reads as a shorter plate and Front view shows only an outside face. The hatched cut appears only after Flip. **Major.** Fix: keep the half facing away from the camera, and re-pick the side when the view changes.

**J48 · A click on the model while Move is armed ends Move and selects the body under a feature's name.** Move closes with no message. The readout says "Wall top edge break · 80 × 40 × 39.5 mm · Edit in the panel" for the body Objects calls "Mounting Bracket", and no panel is open. **Major.** Fix: treat a body click as choosing the Move target, and name bodies by their body name.

**J49 · In Build, isolation leaves no trace once Objects is closed.** After the toast times out nothing says two bodies are hidden. View shows a hidden-count badge and "Show all (2 hidden)" for the same state. **Medium.** Fix: a persistent chip like Section's ("Isolated · Show all").

**J50 · Viewport polish.** Three picked faces head the rail as "Body" with no count (`CommandCard.tsx:90-96`); Measure's A and B chips both truncate to "Mounting Bracke…"; the Move gizmo forgets its distance on release and stays at the old pivot; in Tweak a face's label is drawn about 250 px from the face; Wireframe draws a solid black shadow inside the wireframe. **Polish.**

### Assemble

**J51 · Picking the fixed part as "Moving part" silently moves the Target instead.** With Box 1 fixed, press J and pick Box 1, then Box 2. The card reads "Moving part · Box 1" and "Target · Box 2", but Create moves Box 2 onto Box 1. The status line stays on "pick the part that moves." after both picks. **Major.** Fix: say at the pick "Box 1 is fixed, so Box 2 will move", and update the status line per pick.

**J52 · Playback disagrees with itself once an animation exists.** A new animation has one key, so it plays static. View's player shows 0.00 with the scissors drawn closed, not at the key's 55°. In Assemble the joint row's Play sweeps the blades while the timeline stays at 0.00. **Medium.** Fix: seed two keys, draw the animation's frame at the player's time, and route the joint's Play to the timeline while an animation is open.

### Draw

**J53 · Deleting one Build feature orphans the whole sheet.** Delete the History step "Mounting holes" on the bracket. Draw's banner reads "a deleted body no longer exists. Remove it from its views." — lower-case, naming no body, with no action. After a reload the sheet is blank, annotations lose their values, and repair means re-ticking a body in each of six views (`DrawingWorkspace.tsx:766`). **Major.** Fix: name the body and the cause, offer "Draw Base plate Body instead" for every view at once, and keep the last drawing after a reload.

**J54 · Section, Detail and Auxiliary view are below the fold of the tool rail at 1440×900.** The rail is 919 px tall in a 720 px slot with no scroll cue, and three disabled tools sit above them. **Major.** Fix: group the view tools under Select or beside "Add view", and collapse disabled tools into an overflow.

**J55 · Deleting a view deletes its detail view too, but the toast does not say so.** Deleting Top with Detail B says "Deleted Top view." and the count drops by two. `deletedViewSummary` counts only sections (`sheetEdits.ts:151-153`); the document also removes detail and auxiliary views (`document-core/src/drawings.ts:703-705`). **Medium.** Fix: count them in the summary.

**J56 · A section through the demo's bore prints a jargon caveat on the deliverable.** "APPROXIMATE: CUT FROM THE TESSELLATION, NOT DIMENSIONABLE" is printed under the caption, on screen and in the PDF and SVG; the status said only "Added drawing view." **Medium.** Fix: explain once at creation, and print "SECTION SHOWN APPROXIMATELY — DO NOT SCALE".

**J57 · Changing the paper refits the views but leaves them overlapping.** A3 → A4 says "fitted the views at 1:2", yet Detail B overlaps Section A-A and the "80" dimension sits on the border. **Medium.** Fix: include detail views and annotation extents in the fit, and flag overlaps as off-page views are flagged.

**J58 · Section and detail views show two captions on screen.** The grey screen caption sits just above the bold printed one. **Polish.** Fix: skip the screen caption for views that print their own.

### Settings, import and export

**J59 · A mesh with absurd coordinates imports silently.** An STL at 1e30 previews "1.0000000000000001e+33 × … mm", imports, loses the grid, and Diagnostics says "No warnings in this model." **Medium.** Fix: format the preview, warn on implausible size with a smaller unit offered, and add a model warning.

**J60 · The colour picker gives no feedback on bad input.** `zzz`, `#12` or `red` plus Enter silently reverts while the field keeps the typed text. The Hue slider has no value text, presets are named only by hex, and each arrow step is its own undo step (`ColorPicker.tsx:215-290`). **Medium.** Fix: an inline error, named hues and presets, and one undo step per run of keys.

**J61 · Settings and I/O polish.**

- The Unused files list shows the same file under Stored files and Unused, shows raw kinds ("stl-import"), and clips "Remove" to "Rem" on a long name.
- Keymap groups say "1 commands" (`KeymapEditor.tsx:127`).
- After the user picks millimetres for a unitless DXF, the status says "it declares no units, so they were read as millimetres".
- The keymap editor writes "Ctrl/Cmd+S" where menus write "⌘S".
- In Settings, Tab reaches the section list after the section's content.

**Polish.**

### Assistant

**J62 · A rate-limited request can be retried at once, and each retry repeats the question.** After a 429 with `Retry-After: 42` the thread shows "Failed: Rate limit exceeded" with Try again enabled; it sends, fails again, and adds a second copy of the question. **Medium.** Fix: "Try again in 42 s" with a countdown, retried in place.

**J63 · Assistant polish.** Declining consent on an encrypted project logs a red "Failed: Nothing was sent…" and clears the typed question; on a phone the dialog's buttons sit below about 700 px of text. With the assistant off, a typed question only gets "No command matches…". Reply times sit under the user's bubble. **Polish.**

### Account, cloud, sharing and encryption

**J64 · In the conflict dialog, one click on a version row throws the other version away.** The rows "This browser", "Cloud · Newer" and "Keep both" look like information cards with a chevron, and each resolves on click (`ProjectConflictDialog.tsx:232`, `:263`). After choosing Cloud, Undo goes to the state before both edits, not to this browser's version. Both rows carry identical text ("just now · 2 edits · 1 save point"). **Major.** Fix: rows select and a separate "Use this version" confirms, or keep the replaced version as a recovery copy with "Undo choice".

**J65 · The Share dialog never says who has access or who was invited.** Personal details are deliberately masked on every page load. Settings lets a click reveal them; the Share dialog shows "Collaborator 1", "Invitation 1" and "Invitation sent." with nothing to click. An owner cannot catch a mistyped address and revokes blind (`ProjectSharingDialog.tsx:1567-1609`). **Major.** Fix: use the same clickable stand-in as Settings in every row.

**J66 · Trust confirmations do not name the person, and one sentence is broken.** The owner sees "Confirm The person who accepted" and "The person who accepted accepted your invitation…", under "Add them only if this is the person you invited" (`ProjectSharingDialog.tsx:1666-1679`). The invitee's "Confirm the project owner" names neither owner nor project. The Settings row would print a raw project ID (**code**, `EncryptedInvitations.tsx:509-513`). **Major.** Fix: "Add bob@example.com to Secret bracket?", and never splice the fallback into a sentence that already has a verb.

**J67 · Without a passkey, every routine trust action asks for the full recovery key.** Accepting an invite, confirming a member, creating an encrypted link, verifying a contact and approving a device each open the 56-character key field. Setup told the user to keep that key off the device. **Major.** Fix: at the first such prompt make "Add a passkey so you don't need your recovery key" the primary action.

**J68 · Storage at 94% looks the same as storage at 1%.** "963.2 MB of 1 GB" sits on the usual accent bar with no warning and no route to Trash. **Medium.** Fix: a warning tone above 80% with "Almost full" and Empty trash.

**J69 · "Too large" offers a next step that cannot work.** After a 413 the chip's tooltip says "Save a revision from File or with ⌘S", which would also be too large, and gives neither the size nor the limit. **Medium.** Fix: state the size, the limit and what to remove.

**J70 · Create link is enabled on an empty model, and its refusal appears above the tabs.** **Medium.** Fix: disable the button with the reason beneath it.

**J71 · You cannot see who you are signed in as.** The Account identity row is two masked lines with no reveal hint, the code step says "Sent to ▒▒▒", and the deletion dialog says "Type ▒▒▒ to confirm". **Medium.** Fix: a visible Show control on each masked value.

**J72 · Branching from a revision does not open the branch.** The toast has no Open action and the workspace stays on the source. **Medium.** Fix: open the branch, or add Open to the toast.

**J73 · Account polish.**

- The "Someone you invited accepted… Confirm" toast stays after the person is added.
- An approved device stays under "Requests to join" for about 10 seconds.
- Two devices can both be named "Chrome on macOS" with no date and no Rename.
- A paused migration shows two Resume buttons.
- The Stop encrypting confirmation sits outside the card's padding.
- Storage says "858.3 MB" where the deletion dialog says "858.3 MiB".
- Resend is disabled for 30 seconds as "(in a moment)" with no countdown.
- The share page's network error says the same thing twice.
- The conflict toast says "(account version 5)".

**Polish.**

---

## Rechecks of the 13 November review

By hand unless marked. A finding listed as fixed may have a smaller follow-up above.

**Fixed (44):** I5, I12, I13 (drop: spec only), I16, I17, I18, I20, I21, I23, I25, I26, I27, I28, I29, I31, I35, I36, I38, I39, I43, I49, I50, I52, I55, I56 (spec only), I58, I60, I62, I63, I64, I65, I67, I68, I69, I71, I74, I75, I79, I80, I81, I83, I84, I85, I87.

**Not checked (3):** I32 (Thread and Gear on a box-only model), I66 (Draw zoom), I86 (Settings sign-in actions).

**Partly fixed or still open:**

| Item          | Now                                                                                                                                                                                               |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I1            | Rails, top bar, tiles, tour, keymap and assistant header fixed. The rest is J4                                                                                                                    |
| I2            | Library, Settings, assistant, Draw, joints, link revoke and feature Delete all fixed. Two left (J2)                                                                                               |
| I3            | Start-screen import and the data download fixed. The rest is J5                                                                                                                                   |
| I4            | Failures and Archive/Trash now toast. The rest is J6                                                                                                                                              |
| I6, I7        | Fixed at desktop sizes; the Box card clears the cube at 768. The rest is J7                                                                                                                       |
| I8            | A 500 is now "Not synced". The bar still shows three cloud indicators                                                                                                                             |
| I9            | Fixed in four places. The rest is J3                                                                                                                                                              |
| I10           | Fillet refusal and sketch names fixed. The Share footer still says "edit lease not held"                                                                                                          |
| I11           | Parameters store lengths. The rest is J11                                                                                                                                                         |
| I14, I15      | Rename and folder rows fixed. Silent duplicate names and black thumbnails in light remain (J19)                                                                                                   |
| I19           | Face menu and panel headers fixed. Rows remain (J10)                                                                                                                                              |
| I22, I24      | Toast wording fixed. A toast click still opens Settings; File has no menu role (J24)                                                                                                              |
| I30           | Still open: `B 100 Tab 60 Tab 6 Enter` commits only Height and leaves the card open                                                                                                               |
| I33, I34      | Field messages right; the lane goes stale (J6, J29). Bar width still varies per tool                                                                                                              |
| I37, I40, I41 | Fixed on desktop. On a phone the flyout still swallows a tap, and the editor covers the sketch (J38)                                                                                              |
| I42           | E now excludes holes. Cancel not checked                                                                                                                                                          |
| I44, I46      | Parallel, Equal and Perpendicular distinct. Concentric and Coincident still alike; toasts still truncate                                                                                          |
| I45           | Still open: on a box's top face the sketch opens with world X pointing up the screen                                                                                                              |
| I47           | The flyout now closes. The panel still covers the part on a phone (J7)                                                                                                                            |
| I48           | Moved: Bracket and Heat Sink are now Exact; Pipe Flange is now "Preview" with DXF disabled                                                                                                        |
| I51           | Still open: the phone Tools drawer returns after reload; the Tweak sheet at 360×640 (J7)                                                                                                          |
| I53           | Ghosted during the drag. Wrong after release (J46)                                                                                                                                                |
| I54           | Saved-view naming, the W toast and slider steps fixed. Orthographic grid end, duplicate area chips and non-spatial cube arrow keys remain                                                         |
| I57, I59, I61 | "Make it move", "Set up motion" and "Animations" all still in use; a new animation still plays static (J52)                                                                                       |
| I70, I72      | Mostly fixed; the desktop mesh dialog regressed (J8)                                                                                                                                              |
| I73           | Shared chip and Make a copy added. The sender is still unnamed                                                                                                                                    |
| I76, I77, I78 | Verification pairs "Their code" with "Your code"; Advanced still shows another 40-digit code. Tooltips open on focus; tones are still wrong (J6). Fields clear while typing; targets masked (J71) |
| I82           | Branch is a labelled button (J72). Restore not checked                                                                                                                                            |

## Not covered — candidates for the next review

- A real phone, Safari, Firefox, the desktop shell, and a screen-reader pass.
- The opt-in compact workspace on a phone, in every mode.
- Build: Gear, Thread, Helical sweep, Rib, Wrap, Draft, Thicken; grid, point and path patterns; drag reorder; configurations.
- Sketch: Project edges, sketch Fillet, Chamfer and Extend; an over-constrained state; sketches on rotated bodies; Thin Extrude from an open profile.
- Viewport: dragging panel headers to dock and float; Section on assemblies; Move's Two points and Pivot modes.
- Assemble and Draw: the gear card, interference and exploded views, the Set up motion card; auxiliary, datum and feature-control-frame tools; Balloon and Parts list on an assembly; DXF contents; inch units.
- Settings and I/O: Shapr import, IGES failures, Convert stored units; assistant question cards, attachments and the personal-token path.
- Account: profile and whole-account deletion, restoring a revision, storage at 100%, an owner's plaintext link with the lease held, encryption flows in light, at 1024 and on a phone; the signed-in library and its sync failures.

## What is already good — protect these

- **Confirms and Undo:** one in-page confirm that names the consequence and starts on Cancel, in the library, Settings and the assistant. Undo toasts that name what went: "Deleted Boss · 6 features depended on it · Undo", "Deleted Front view, Section A-A and 2 dimensions."
- **Refusals that help:** the Fillet refusal gives a radius that builds, with units and a "Use 9.5 mm" button. Draw's export refusals name the offending view. Disabled commands stay listed in the command bar with their reason.
- **Sketch:** S on a picked face or datum plane goes straight in. The DOF chip and green edges at 0 DOF. The two-step Escape with "Your geometry is kept either way". The phone keypad with units.
- **Section and face drag:** a hatched cut with an Exact or Preview badge and a persistent "Section · Turn off" chip. During a face drag, the ghosted refused volume and "Release won't apply".
- **Draw:** the model fence keeps a stale drawing usable and says so on export; dimensions follow resized geometry after Update; the sheet tab menu is complete and reachable by keyboard.
- **Viewport menu and File menu:** Select other comes first, disabled items give reasons, and both themes render. File takes arrows, End and Escape, and each export names its file.
- **Encryption:** passkey-first setup with the loss warning and the key shown before anything is committed. Six-digit device approval with matching triplets and clear waiting states. Share-page errors stay distinct.
- **Startup:** offline Create lands on a clear state with a way back and recovers by itself.
