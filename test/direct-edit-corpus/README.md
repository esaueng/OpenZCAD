# Direct-edit corpus

Replays direct edits (face offsets, cylinder and blend resizes) against the
exact kernel on authored reference parts (`reference-parts.ts`,
`authored.ts`) and recorded fixtures. See the
[direct-edit reliability plan](../../docs/plans/direct-edit-reliability-plan.md)
for what the corpus measures.

## Replaying a saved project

Kernel edit failures usually arrive as one user's project and a screen
recording. `pnpm replay:project` rebuilds any saved `.openzcad` backup
headlessly through the app's exact kernel adapter, applies one direct edit
the way the app commits it, and prints a JSON report on stdout:

```bash
pnpm replay:project part.openzcad \
  --edit '{"op":"resize-cylinder","face":{"surfaceType":"cylinder","radius":31},"value":27}' \
  --export-arena replay-output/body.arena \
  --preview 30,28,27
```

- `--edit <file | inline JSON>`: the edit, with no hashes:
  `{ "op": "resize-cylinder" | "offset-face" | "resize-blend", "bodyId"?, "face": { "surfaceType", "radius"?, "normal"?, "center"?, "nearest"? }, "value", "concavity"? }`.
  `value` is the new radius (cylinder, blend; zero removes a blend) or the
  signed offset along the face's outward normal. Every given face field must
  match and exactly one face may remain; otherwise the replay fails and lists
  the candidates. `bodyId` is needed only when several bodies are live, and
  `concavity` only when the replay cannot classify the wall. The whole spec
  is checked before the project loads (known `op` and `surfaceType`, finite
  numbers, complete `{x, y, z}` vectors, no unknown keys). The edit goes
  through `CommandManager.execute`, so in a document rolled back in History it
  lands at the rollback marker, as in the app. Offsets and cylinder resizes
  take the app's own route (`planFaceOffset`, `cylinderRadiusCommand`): a
  primitive's cap or wall becomes a dimension edit, an extrude's far cap a
  distance edit, and the app's pre-kernel checks (an extrude left with no
  depth, a radius too small) refuse without a rebuild. The rebuilt edit is
  judged as the app commits it (`directEditVerdict`), validating every
  feature a source edit affects, so a downstream fillet it breaks refuses it.
- `--export-arena [path]`: writes the pre-edit target body as an exact Remus
  arena document, only after the edit's face and spec check out. Without a
  path it writes a fresh `replay-output/body-<time>-<random>.arena`; the
  report's `arena.path` names it. An export only ever creates a new file
  (an exclusive create): any path that already exists, the project or a
  link to it included, is refused, so choose a new path or delete the old
  arena. For the kernel team's
  native replay, `cargo run -p remus-io --example replay_edit -- body.arena edit.json`
  in esaueng/remus. See the Remus
  [edit capability program](https://github.com/esaueng/remus/blob/main/docs/roadmap/edit-capability-program.md).
- `--preview v1,v2,...`: steps the live-drag path (`prepareResizeCylindricalFace`,
  `prepareResizeBlend` or `prepareMoveFaces`, then one preview per value) on a
  fresh kernel holding only the exported body.

The report (`ReplayReport` in `test/support/replay-project.ts`) carries the
rebuild time and warnings; each body's id, name, `consumed` flag, volume and
face census by surface type; the pinned `kernelVersion` the app's version
gates read; for an edit, the `route` (`primitive-dimension`,
`extrude-distance`, `gear-width` or `direct-edit`), the outcome (`built` /
`refused` / `unchanged`), `refusedBy` (`app-preflight` when the app stops
before the kernel, `rebuild` otherwise), the sentence the app shows (`directEditRejection` / `validatedFeatureRejection`),
the `kernelRefusal` record (`category`, `code`, `reason`, and `refusalKind` /
`cause` when the kernel sends them), the edit's own feature warnings, its
time and the body's volume afterwards; and one row per preview value. A
local kernel build replaces the pinned one with
`REMUS_WASM_PKG=<remus>/crates/wasm/pkg REMUS_WASM_IO_PKG=<remus>/crates/wasm-io/pkg`.
The library can be called from a test as
`replayProject({ projectPath, edit, exportArena, previewRadii })`, where
`exportArena` is a new file's path or `{ directory }` for a fresh name there.
Documents with sketch text load their fonts from the bundled files before
the rebuild, as the geometry worker preloads them.

**Privacy.** A saved project and an arena file are the user's data: their
models, names and history. Keep them outside the repository or in the
gitignored `replay-output/` directory, never commit them or paste them into
issues, pull requests or logs, and delete them when the investigation ends.
The replay itself logs nothing; its report names bodies by the ids and names
in the file you passed. Regression tests reproduce a failure on an authored
part (as `test/replay-project.test.ts` does), never on the user's file.
