# Bodies for OpenFEA's mesher

OpenFEA's mesher has to mesh every part on its qualification list
([start gate](plans/l16-in-app-simulation-plan.md#start-gate) of L16). Part of
that list are exact bodies that OpenZCAD built. This command builds them:

```bash
pnpm build:mesher-bodies <folder> [--only name,name]
```

It takes about ten seconds and writes about 7 MB. The folder must be new or
empty, and outside every OpenZCAD checkout: the bodies are committed in OpenFEA
and never here. The command prints one line for each body, and ends with 1 when
a body failed its checks. A failed body is reported and not written.

## Output

- `<name>.arena.json`: the body as the kernel's arena document
  (`serializeSolids`), in the document's own unit.
- `bodies.json`: one line for each body, sorted by name, with `name`, `units`,
  `box` (min, then max), `volume` and `faces`. The faces are in the kernel's
  order, each with its `type`, exact `area`, `center` and OpenZCAD's `name` for
  it (`null` when it has none). `center` is that of the display triangles, so on
  a curved face it is a little off.

The same checkout writes the same bytes on every run. Names can hold the ids of
features and sketch curves, which are random in the app; the builder counts them
instead. A new Remus pin can change the bytes.

## Checks

Every body is one solid, built without a warning. Its shape is closed and passes
the kernel's validator, by the rule the app applies to an imported STEP solid.
Its faces are the faces the app shows, in the same order. Where a closed formula
exists, the volume agrees with it: to 1e-9, or to the tolerance the recipe
states. The threads are the loosest at 1e-3.

Two things to know:

- The modeled threads come with advisories about printing them upright. Their
  recipes name those advisories; any other warning still fails the body.
- `volume` is the kernel's integral over the exact faces (`massProperties`), not
  the `volume` reading the app shows. That one is measured on a mesh for some
  bodies, and is 0.02 % low for `revolved-dome`.

## Adding a body

The recipes are in
[`mesher-body-recipes.ts`](../test/support/mesher-body-recipes.ts), each with
what it stands for and its volume formula. Add a new name for a new case. Do not
change the shape behind an existing name, because OpenFEA qualifies on it.
`test/mesher-bodies.test.ts` builds a few quick bodies twice in the ordinary
suite, and the check of the [simulation engine](simulation-engine.md) builds all
but three slow ones. Only the command builds the whole set.

## Not in the set

Text wrapped onto a cylinder and engraved. Letters with straight sides build,
but OpenZCAD refuses most others, such as `R12` or `C2` 0.8 mm deep at radius
12 mm: "exact-only policy: the exact boolean pipeline could not produce this
result and the approximate fallback was declined". `embossed-text` has the
lettering on a flat face.
