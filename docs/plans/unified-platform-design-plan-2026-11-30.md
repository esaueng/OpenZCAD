# Unified platform design plan

Proposed and decided with the owner 2026-11-30 (see
[Owner decisions](#owner-decisions)). Owns [U13](../../ROADMAP.md#u13). Each
slice below is one bounded PR that records its evidence as a U13 fragment in
[docs/roadmap-evidence/](../roadmap-evidence/README.md).

## Intent

The phone now has its own workspace ([U12](../../ROADMAP.md#u12)) with a
softer visual language. The iPad and the desktop browser still share the
older regular workspace: square, steel-toned, hairline-separated and dense.
The three should feel like one product.

This plan gives all three one design language and lets each layout fit its
screen and input:

- **iPhone (compact)** keeps the U12 shell unchanged.
- **iPad (medium, new)** gets a tablet layout built from the compact shell's
  pieces, with room for two side sheets instead of one bottom sheet.
- **Desktop (regular)** keeps its layout, docking, density and keyboard
  shortcuts, and takes on the shared look.

It keeps the same document, kernel, commands and history. Model, edge, stage
and environment colours stay with viewport lookdev
([U10](../../ROADMAP.md#u10)). Tool picks and handles stay with the tool
overhaul ([U11](../../ROADMAP.md#u11)). Touch, Pencil and trackpad behaviour
stay with [L02](../../ROADMAP.md#l02).

## Starting point (survey of `main` at `215252aed`)

- The compact shell is built behind `[data-shell='compact']`. Its tokens are
  re-declared on the shell element in `theme/tokens.css`. Rounder radii
  (8/12/16/24), warm near-neutral surfaces, tinted-fill selection, 17 px body
  type and no all-caps eyebrows apply only inside it.
- `theme/compactTokens.test.ts` fails on any `data-shell` selector that does
  not name the compact shell. `theme/contrast.test.ts` measures the regular
  and compact palettes only.
- Automatic still resolves to the regular workspace everywhere
  (`AUTOMATIC_RESOLVES_TO_COMPACT = false` in `lib/layoutPreference.ts`). U12
  slice 12, which flips that, needs owner sign-off on a real device.
- U12 slice 14 (the softer look in the regular workspace) was deferred
  on 2026-11-26 until the phone ships. This plan replaces that slice.
- The regular stylesheets already read colours from tokens. Only about 25
  `border-radius` literals remain outside the token scale and 999 px pills.
  A visual move is mostly token work. The structural work is the iPad
  layout.
- The native app (`apps/ipad`) is one universal iPhone and iPad target. On
  iPad it runs the regular workspace with the L02 touch layer.
- `AppShell` returns a different component tree for the compact shell
  (`components/AppShell.tsx`). Moving between compact and regular remounts
  the viewer under a new parent.
- The desktop readout (`WorkspaceReadout.tsx`) mixes transient messages with
  lasting state that has controls, such as a section cut left on with
  **Turn off** beside it (`assembly-interference.spec.ts`).
- The narrowest dock column is 256 px (`PANEL_COLUMN_WIDTHS` in
  `lib/panelLayout.ts`).

## Decisions

1. **One design language, three layouts.** Shared everywhere:
   - one token set: the softened palette, rounder radii, surfaces separated
     by tone and soft shadow rather than hairlines, a tinted fill for
     selection (a solid accent in segmented controls, owner decision 5),
     sentence-case titles, no all-caps or letter-spaced eyebrows;
   - one stroke icon family, filled when active;
   - shared primitives: segmented control, pill button, card, list row,
     toast and step chip;
   - the action registry (`lib/actions/registry.ts`);
   - undo and redo always on screen.

   What differs per layout:

   |             | iPhone (compact)                 | iPad (medium)                                 | Desktop (regular)                        |
   | ----------- | -------------------------------- | --------------------------------------------- | ---------------------------------------- |
   | Mode switch | bottom tab bar                   | floating segmented bar at the top             | the same segmented style in the top bar  |
   | Panels      | one bottom sheet, peek/half/full | side sheets, History left and inspector right | docked panels as today, as soft cards    |
   | Tools       | context tray and All tools sheet | the same tray, wider, floating at the bottom  | verb rail and tool palette, restyled     |
   | Text        | icon-first, 12-word stage budget | icon-first, 17 px body                        | labels and shortcuts kept, 14 px density |
   | Radii       | 8 / 12 / 16 / 24 px              | 8 / 12 / 16 / 24 px                           | 6 / 8 / 12 / 16 px                       |

2. **The softer look reaches desktop and iPad now.** This supersedes U12
   owner decision 1 ("after the phone ships") and replaces U12 slice 14.
   Slice 1 below ships before U12 slice 12, and it also restyles the regular
   Library and shared dialogs ahead of their own slices.
3. **A medium size class for the tablet layout.** It applies to a window
   wider than the compact class whose primary pointer is coarse
   (`(pointer: coarse)`). A narrow desktop window stays compact or regular by
   width alone, and a desktop with a mouse never gets medium automatically.
   This amends U12 decision 1, under which iPad full screen stayed regular.
   iPadOS reports a coarse primary pointer even with a Magic Keyboard or
   Pencil attached, so a 13-inch iPad in landscape stays medium while it
   receives mouse and pen events. Behaviour per event still follows
   `pointerType`, as L02 decided; the size class only picks the layout.
4. **Tablet is opt-in until it is complete.** Settings › Appearance › Layout
   gains a Tablet choice beside Automatic, Compact and Full, with Full one tap
   away. Automatic does not select medium until every registry action has a
   tap-driven medium entry and the owner signs the layout off on a real iPad
   (slice 9). This is the gate U12 slice 12 uses for compact.
5. **One viewer across every layout.** Crossing a size-class boundary
   (rotation, Split View, Stage Manager, a forced preference) must not
   remount `ModelViewer`, lose the WebGL context or rebuild the scene. A drag
   or handle edit in flight when the class changes either completes or
   cancels cleanly, as an Escape would; it is never silently dropped. This
   is part of the medium frame (slice 4) and fixes the existing
   compact ↔ regular remount too.
6. **Two side sheets only where they fit.** The medium frame keeps a minimum
   clear canvas between the sheets, set and tested in slice 4 (proposed:
   at least 360 px, or 40% of the window, whichever is larger). Where two
   sheets cannot fit, the second replaces the first, including under a
   forced Tablet preference on a narrow window.
7. **Transient messages become toasts; lasting state stays on screen.** The
   desktop readout's one-off messages move to a toast and the activity log.
   State that persists and carries a control, such as an active section cut
   and its **Turn off**, stays visible with its control. The existing
   Assemble regression keeps passing unchanged.
8. **Desktop is visual only.** Layout, docking, panel widths, density (14 px
   body) and keyboard shortcuts do not change. Accessible names the specs use
   do not change.

## Visual language (shared)

**Shape.** Tokens move from the compact block to `:root`:

| Token         | Regular today | Regular (U13) | Compact and medium |
| ------------- | ------------- | ------------- | ------------------ |
| `--radius-sm` | 2 px          | 6 px          | 8 px               |
| `--radius-md` | 3 px          | 8 px          | 12 px              |
| `--radius-lg` | 4 px          | 12 px         | 16 px              |
| `--radius-xl` | 4 px          | 16 px         | 24 px              |
| pills         | 999 px        | 999 px        | 999 px             |

The remaining literal radii move onto tokens in slice 1.

**Color.** The compact palette (dark and light, system-followed) becomes the
palette of every layout. Its values were already chosen against
`theme/contrast.test.ts`, and slice 1 measures them on the regular surfaces
too. Add and cut keep their hues. Construction magenta and the U10
viewport colours are unchanged.

**Type.** Geist stays. Weights are 400 and 600. Sizes differ by layout:

| Role      | Regular | Compact and medium |
| --------- | ------- | ------------------ |
| body      | 14 px   | 17 px              |
| secondary | 13 px   | 15 px              |
| caption   | 12 px   | 13 px              |

Eyebrows lose capitals and letter spacing everywhere ("History" with a
count badge).

**Icons.** One stroke family, 24 px at 1.75 px stroke on compact and medium,
20 px at the same stroke on desktop.

**Motion.** Sheets and trays share the compact spring. Reduced motion gets a
cross-fade in every layout.

## Slices

1. **Shared tokens.** Replaces U12 slice 14.
   - Move the palette, radius, shadow and eyebrow tokens from
     `[data-shell='compact']` to `:root`, with the regular density values
     above. The compact block shrinks to the sizes that differ.
   - Move the remaining literal radii onto tokens.
   - Update `compactTokens.test.ts` so it accepts the medium shell
     selector (`[data-shell='medium']`) as well as compact, and still fails on any other
     `data-shell` selector. Extend `contrast.test.ts` to measure every
     layout's palette.
   - Before/after captures of the regular workspace, Library, Settings and
     the main dialogs in light and dark go in the PR.
2. **Shared primitives and icons**, in two PRs. The paint lives in
   `styles/components/primitives.css`; a host keeps its own class for size,
   shape and semantics, and `styles/primitivesContracts.test.ts` fails when
   a host repaints a shared state.
   - **2a.** One icon stroke (1.75 on lucide's 24px grid, through
     `LucideProvider`, read by the hand-drawn glyphs too), and the
     segmented control (`oz-segmented`, `oz-segment`) for Settings' choices,
     the phone's panel tabs and library shelves, and the Build tools filter.
   - **2b.** The remaining segmented controls: the Assemble segments
     (exploded view, motion axis) and the tool card submodes. The other
     tab-style controls surveyed for 2b are not segmented controls and go
     elsewhere: the mode switch draws its choice with a sliding indicator
     and is restyled with the top bar in slice 3; the drawing sheet tabs
     are document tabs (rename, reorder, drop) and stay tabs; the start
     shelf tabs are a sidebar list on desktop and join the list row in 2c;
     the Tweak sheet tabs belong to the old phone layer that U12 deletes.
   - **2c.** The card and list row. The step chip and the toast land with
     their first regular-workspace use in slice 3, since today each exists
     in one layout only; the pill button with the tray it belongs to.
   - The CSS class coverage contract (`test/css-class-coverage.test.ts`)
     covers the new primitives.
3. **Desktop chrome restyle**, with 2c's card and list row folded in
   (owner, 2026-11-30): each is built as the surface it styles is
   restyled. In parts: **3a** the mode switch (#2533), **3b** rail
   buttons and the flyout items and tiles that arm a tool, **3c**
   selected list rows, then the other on toggles (card and flyout
   toggles, chips, the Settings nav, keypad units), then the cards, headers, hint lines
   and the readout's toasts.
   - Segmented mode switch, panels and islands as soft cards, sentence-case
     headers, the hint lines removed.
   - Readout one-off messages to toast and activity log, lasting state kept
     on screen with its controls (decision 7).
   - No layout, docking, density or shortcut change.
4. **Medium frame.**
   - The medium size class, `data-shell="medium"` and the Tablet layout
     choice (decisions 3 and 4). Automatic still never selects medium.
   - One viewer kept mounted across all layouts, and the in-flight
     interaction policy (decision 5), with a test that resizes across each
     boundary during a handle drag.
   - The frame: segmented mode bar, floating tray, left and right side
     sheets with the minimum clear canvas and the one-sheet fallback
     (decision 6), the selection chip, undo and redo.
   - Lazy-loaded like the compact shell, so the entry-chunk budget in
     `scripts/report-bundle-sizes.mjs` holds.
   - The registry parity test gains a `medium` entry point per action,
     `pending` until its surface slice lands.
5. **Medium Build and Sketch.**
6. **Medium View, Tweak and Assemble.**
7. **Medium Draw.**
8. **Medium Library, start screen and Settings.** A two-column layout on
   iPad, like iOS Settings. Desktop takes the same cards from slice 2.
9. **Medium as the iPad default.**
   - Every registry action has a tap-driven medium entry, checked by a
     browser test per mode, not only by the registry.
   - Real-iPad evidence on the L02 device matrix with finger, Pencil,
     trackpad and Magic Keyboard, in Split View and Stage Manager.
   - Owner sign-off, then Automatic selects medium (decision 4).
10. **Native iPad polish.** Hardware-keyboard command discovery and optional
    haptics on detents and Done, through a `desktopBridge`-style message
    handler, off in the browser.

Slices 5–8 may run in parallel once 4 has merged, one surface per PR.
Slices 1–3 do not depend on U12 slice 12 or on slice 4.

## Acceptance

- Light and dark captures of each layout (compact, medium, regular) at rest
  and with a tool running, in every mode.
- Contrast tests measure every layout's palette.
- No viewer remount across a size-class change, by test.
- The registry parity test has no `pending` medium entry before slice 9.
- Real-iPad evidence recorded with L02's device matrix before slice 9 is
  Done; Linux WebKit and Chromium touch emulation are not iPadOS.

## Owner decisions

Decided 2026-11-30:

1. The iPad gets a new medium tablet layout that reuses the iPhone's pieces,
   rather than a restyle of the regular workspace only.
2. Automatic picks medium for a window wider than compact with a coarse
   primary pointer, once slice 9 is signed off. Until then Tablet is opt-in.
3. Desktop changes visually only: layout, docking and density stay.
4. The shared tokens ship now, ahead of U12 slice 12, superseding U12 owner
   decision 1.
5. A chosen option in a segmented control is a solid accent fill with the
   on-accent label, not a tint (decided after the slice 2a and 2b reviews,
   comparing tint only, tint with an underline, tint with an edge and a
   solid accent). A tint stood 1.2:1 (light) and 1.4:1 (dark) from its
   track, under WCAG 1.4.11's 3:1, and its label changed mostly in hue.
   The accent holds 5.9:1 and 6.3:1, and its label 6.7:1 and 8.0:1. Other
   selected states (rails, list rows, the mode switch) keep the tint until
   slice 3 gives each a mark that clears 3:1.
6. The same rule reaches the other selected states (decided from a side
   by side of tint, solid accent and an accent bar): the mode switch's
   thumb, a rail button that is on, and a selected list row (History,
   Objects, bodies, Assemble, the Library list) are each the solid accent
   with the on-accent label, icon and values. The mode switch's thumb no
   longer slides, since a moving accent thumb left its label, icon or ring
   on the wrong ground for a moment.

7. **Hint lines become a step chip** (decided from a mockup, option A). The
   regular workspace's guidance paragraph over the command bar is removed.
   While a step is in hand the bar shows a step chip of about five words
   ("Pick a plane", "Drag to place a view"), the phone's chip as a shared
   primitive, with an ⓘ that shows the full sentence; nothing shows at rest
   but the bar's own resting line. The sentence stays in the status summary,
   so accessible names and screen-reader output do not change. A refused
   edit's notice ("Not built · Why?") keeps a row of its own; in-place
   command steps and Draw's tool status already are step chips. "Panels
   share this space." goes, as the phone plan removed it.
8. **A refusal is a minimal toast that stays** (option A). It stays until it
   is closed or the next message replaces it, with Why? to read the whole
   of it and a close. The toast is redesigned to be minimal and shares one
   look with the action notice: one line on a soft card from the shared
   tokens, a small warning glyph instead of a coloured edge, the action a
   quiet link, a close that shows on hover or focus (always on a touch
   screen), no shadow beyond `--shadow-1`. One-off outcomes keep their 8 s
   toast and Undo; lasting state with a control (a section cut and Turn
   off, a remedy, progress, a failed rebuild) stays on its row (decision 7).
9. **The search field's resting text and the warnings counter stay**
   (option A): "Search commands · ? shortcuts" in the idle bar, and "N
   warnings in log" small beside the toast.

Decided 2026-12-31, from pictures of each choice after the polish round:

10. **A rail button for an open panel is quiet** (amends decision 6). It only
    says which panels are open, and up to five can be, so it is a soft fill
    with the accent icon. A tool that is on (the grid, Section, an armed
    tool) stays the solid accent.
11. **No rail folds into two columns**, at any size or with any input. What
    does not fit goes behind the rail's own More button.
12. **One version never replaces another on one click.** "Choose a version to
    keep" asks once more, naming what is replaced. Keep both stays one click.
13. **The dangerous button comes last** in the encryption reset, as in every
    other dialog.
14. **The assistant matches the command bar's width on a tablet**, and the
    view cube moves out of its way.
15. **New project is secondary once the library has projects**, and the solid
    primary while it is empty.
16. **The first-run page shows Model library photos** under the examples where
    the window is tall enough, linking to the Model library.
17. **Section's YZ direction is "Right"**, as on the view cube, not "Side".
18. **A sketch rectangle's Width and Height name their unit**, as Radius does.
19. **A new linear pattern starts with spacing that fits the body**, not a
    fixed 20 mm, so default copies stay apart. Saved patterns do not change.
20. **A phone's Assembly panel is a half-height sheet**, so the model stays in
    view while a joint is edited.

Decisions 1–9 were reviewed before writing by `gpt-6.2-sol` (high effort). Its five findings
are folded in as decisions 4–7 and slices 1, 4 and 9.
