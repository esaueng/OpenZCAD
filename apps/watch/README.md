# ZCAD Watch

A read-only SwiftUI companion for the original 49 mm Apple Watch Ultra
(205 × 251 pt, watchOS 10 or newer). It keeps one part available offline.

## Try the example

On an empty Watch, choose **Try example**. This opens a bundled inspection
of the Pipe flange example with a 12 mm bore radius, 3 mm bolt hole radius
and six bolt holes. It comes from ZCAD's model and thumbnail renderer.
It works without a connection and never replaces a saved snapshot.

## Inspect a part

1. On a paired iPhone, open a saved local single-body project in the
   [native app](../ipad/README.md). Choose the compact layout, then **View →
   Parts → Send to Watch**. Confirm the part name and revision.
2. “Queued” means WatchConnectivity accepted the transfer. Open ZCAD on
   the Watch and check the part name, configuration, sent time and revision.
   To replace an open snapshot, tap **Open new part** on its first screen.
3. Tap the model and turn the Digital Crown or use the arrow buttons for
   isometric, front, top and right views. Tap the image to magnify, drag to
   pan and tap again to fit.
4. Tap **Dimensions**, then a row. Turn the Crown or tap the arrows to
   step through the readings. **Remove from Watch** clears the local copy.

The images are perspective previews. The readings come from the saved
model's exposed parameters and use the phone’s Tweak formatting, including
its precision and display units. Counts have no length suffix. A part
without exposed numeric values still has a preview. The Watch cannot pick
geometry, measure from pixels, edit or rebuild the document.

## Build

On macOS with Xcode and the iOS and watchOS platforms installed, run
`pnpm install --frozen-lockfile` and `pnpm prepare:ipad` from the repo root.
Open `apps/ipad/OpenZCAD.xcodeproj`. Select **ZCADWatch** and a 49 mm
Ultra simulator. The shared **ZCADiPad** scheme builds the phone host
and embeds the Watch product. For device installation, assign both targets
to the same development team. Debug and Release derive their respective
Watch identifiers from the matching phone identifier with a
`.watchkitapp` suffix. Check the watchOS platform and provisioning on the
archive runner before a TestFlight release.

Run the host's **ZCADiPadTests/InspectionTests** for snapshot validation,
persistence, deletion and transfer ordering. Use a real iPhone and Watch
for background file transfer. Test an offline relaunch, a second send
while a detail is open, removal and a delayed old file. Verify large text,
VoiceOver, wrist-down privacy, Crown focus and tap targets on the original
Ultra. A simulator build alone does not establish on-device behavior.

## Data boundary

Only the iPhone workspace registers the separate `openzcadWatch` handler.
The native confirmation covers one snapshot. A versioned record contains
a name, optional configuration, revision, sent time, sequence, four
720 × 400 images and up to 256 formatted readings. The transfer is bounded
at 4 MiB. No project file, formula, history, sign-in material or cloud
request is required. Shared links, account projects, encrypted documents,
assemblies, alternate configuration previews and incomplete builds are
outside this first release. Sending is manual. Re-send after changing the
model or its units.
