# Simulation engine

OpenZCAD does not simulate anything yet. This is the first slice of
[L16](plans/l16-in-app-simulation-plan.md#slices): OpenFEA's mesher and solver
as one pinned package, `@openfea/engine`, and the check that it can read what
the pinned kernel writes.
[Its README](https://github.com/esaueng/OpenFEA/blob/main/packages/engine/README.md)
is the contract: units, face numbers, limits, errors and what counts as a break.

The package is a development dependency of the root, so nothing of it is in a
build. The slice that puts it into the app has to add its
`THIRD_PARTY_NOTICES.md` to ours and give its files a size budget of their own.

## The check

`test/simulation-engine.test.ts` runs in the root Vitest project. A new Remus
pin and every merge-queue candidate run all of it.

- It builds the bodies of [`build:mesher-bodies`](mesher-bodies.md) with the
  pinned kernel, all but three slow ones with threads and coils, and meshes each
  in its document's unit. Every face of the mesh has to have the area and the
  centre of the kernel's face with the same number: within 2%, or 15% on a face
  where the mesher says that it left an edge straight. No other face may fit as
  well, which tells the two sides of a thin wall apart.
- It bends a beam in every document unit and pulls a plate with a hole in three
  of them. Both have to be within 3% of theory. The plate is compared with
  Heywood's published fit.

The mesher in the package is compiled with a Remus commit of its own
(`engineInfo.remusCommit`). It can differ from the one that OpenZCAD pins, as
long as this check passes.

## When a Remus update fails it

The kernel then writes something that the mesher cannot read, or its faces come
in another order. Do not weaken the check. Move OpenFEA to the new Remus commit
first, build the package there, and pin the merged commit here together with the
kernel.

## Updating the package

Nothing updates it by itself. Pin a commit that is on OpenFEA's `main`:

```bash
pnpm add -D -w "@openfea/engine@github:esaueng/OpenFEA#<commit>&path:/packages/engine"
```
