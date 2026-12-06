# Face moves through blends: detection and kernel plan (2026-12-06)

> **Supporting record.** [The master roadmap](../../ROADMAP.md) owns priority
> and status. This plan adds work to [K10](../../ROADMAP.md#k10),
> [K05](../../ROADMAP.md#k05), [K08](../../ROADMAP.md#k08) and
> [M07](../../ROADMAP.md#m07), and extends workstreams WS5 and WS6 of the
> [kernel robustness plan](kernel-robustness-plan-2026-11-05.md) and the long
> chains of the [CAD part QA plan](cad-part-qa-plan-2026-11-22.md).

A user reported that faces and a boss on one part could no longer be moved or
resized. Every attempt was refused, at every distance. This plan records what
was wrong, what the fix that ships with it does and does not cover, how the
same class is caught before it merges or reaches production, and what the
kernel has to gain to close it.

## The report

The part is an ordinary direct-modelling session, 27 history rows long:

1. a box joined to a cylinder, and a five-edge fillet around the junction;
2. fifteen direct edits (face offsets and four boss resizes), two of them
   stored by hash alone, with a four-edge fillet among them;
3. two single-edge fillets on the top edges;
4. five more height offsets.

Three edits were then refused. All three are deterministic kernel refusals on
the pinned Remus, reproduced headlessly with `pnpm replay:project`:

| Edit                | Kernel refusal (Remus `f9cdc51`)                                                                                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Push the front face | `resize blend: … plane/cylinder support contacts are not full closed loops`, then `blend face … reaches non-invariant cylinder support face`                              |
| Push the right face | `resize blend: … blend end face … is a nurbs surface; … curved-carrier sharp termination … is not implemented`, then `boundary edge … reaches non-invariant unmoved face` |
| Resize the boss     | `offset: move-face does not support face … (torus): face is adjacent to selected move boundary edge`                                                                      |

Two findings sit behind those:

- **The two trailing fillets block the planar moves.** The same moves build on
  the body those fillets were cut from. A local move has to carry every blend
  beside the face, and the kernel cannot carry these two.
- **The part had already lost most of its names.** At the third boss resize
  the kernel journaled the edit only by inference, and the adapter withheld
  four of seven carried names (the wall, two box sides, the boss end cap)
  under the M07 protection of
  [ADR-013](../adrs/ADR-013-persistent-topology-lineage.md). Named faces fell
  from eight to three. Later picks on those faces were stored by hash alone,
  which is what stopped the app from editing the box or cylinder dimension
  instead, the route that normally answers a face push on such a part.

## What ships with this plan

- **A second route for a refused planar offset.** When the kernel refuses to
  carry the blends beside the face, the app retries the same offset placed in
  history before the fillets and chamfers that end the body
  (`offsetBeforeBlends`), in the drag preview and on release. It commits only
  when every later feature still builds, as one undo step. A refusal about the
  move itself (a collision, a collapsed face, a stale pick) is not retried.
  This is step 2 of the WS6 ladder, limited to planar faces and the blends at
  the end of history.
- **Fillet picks follow the edges the offset moves.** The new row publishes
  every edge it moves under its own id, so a fillet that picked one no longer
  finds it. The second route rewrites that pick in the same command
  (`followMovedEdges`), only on topological proof: on the body as it stood
  the picked edge was the one edge between two faces that each carry a name;
  on the rebuilt body those two faces are still there, exactly one edge runs
  between them, and the new row published it. A pick is never followed by its
  name alone, and the resolver of
  [ADR-013](../adrs/ADR-013-persistent-topology-lineage.md) is unchanged. It
  works the same for an edge the union named and one a direct edit named.
- **A refusal sentence that names the cause.** The three-route `resize blend`
  refusal read as "failed internally" or as whichever word its last clause
  held; it now says the blends beside the face cannot follow the move.

On the reported part the planar faces the kernel refused (front, right and
left) now build by the second route, with every face of the body kept and no
new warning. The boss resize is still refused; its fix is kernel work
(Part 2).

### What it does not cover

1. **The blends must be the ones at the end, and nothing else may read the
   bodies they rebuild.** A blend followed by a direct edit ends the walk
   back, so a move that an earlier blend refuses (the junction fillet under
   later edits) is not rerouted. From the new row on, only the blends
   themselves and direct edits made on the picked body after them may read
   the bodies involved. A sketch or datum on one of their faces, a projection
   of one of their edges, a cut, or a later move of the body the blends were
   cut from gives no second route: a move made at the end of history leaves
   those where they are, and the rerouted one would not.
2. **A followed pick depends on the new row.** The fillet now names its edge
   as that row published it. Deleting or suppressing the row later leaves the
   fillet with a stale edge, reported by name for a re-pick. Not every pick
   can be followed: an edge that is one of several between the same two
   faces, an edge beside a face with no name, and a blend sized along its
   edge (a variable radius, a two-distance or angled chamfer) are left alone,
   and the first refusal stands.
3. **Only the second route follows edges.** An edit placed before a fillet by
   hand (roll back in History and edit there, or reorder a row) still leaves
   the fillet stale when it moves the picked edge. Item A1 below moves the
   proof into the adapter, where it serves every route and needs no rewrite.
4. **An unnamed face is found by its plane only while nothing can have moved
   one.** After the last fillet, only planar offsets facing another way are
   allowed; a body moved, or pushed the same way, after its fillets gives no
   second route for a face without a name.
5. **No authored part reproduces the full success path yet.** The exact-kernel
   test proves the route rebuilds the fillets and the refusal is recognised,
   and the commit hook's tests prove the retry. A refused move that the second
   route then builds has been observed only on the reported part, replayed
   locally. Finding the authored minimal history is item C1 below.
6. **Curved faces.** The boss wall has no second route.
7. **Cost.** A release always tries the local move first, so a rerouted
   release is at least two exact rebuilds and three when a pick is followed.
   A drag pays that once: later frames at that value or beyond, the same way,
   start with the route and reuse the followed picks.

## Why nothing caught it

| Gate                               | Why it stayed green                                                                                                                                                            |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| K10 combination matrix             | One modifier and one follow-up edit per cell. The report needs edits, then blends, then edits again.                                                                           |
| Long chains (`chain-generator.ts`) | Steps are offset, blend resize, boss resize, edit-earlier, undo, reopen. No step adds a fillet or chamfer mid-chain, and faces are picked by stable name.                      |
| Ledger classes                     | A typed refusal is an accepted outcome. Three typed refusals on one part are a dead end for the user and a pass for the ledger.                                                |
| Lineage tests                      | They pin which names a given edit publishes. Nothing ratchets how many names a body keeps across a chain, so eight falling to three was a documented trade-off, not a failure. |
| History placement                  | No suite places an edit before an existing blend, reorders a row or deletes the edit that published a name.                                                                    |
| Captured fixtures                  | `test/direct-edit-corpus/fixtures/` holds only its README. No production refusal has come back as a case.                                                                      |
| Wording gate                       | Only the generic sentence fails K10. "The exact kernel failed internally" is a category sentence and passed.                                                                   |
| Browser smoke                      | No `@ci-smoke` spec drags a face on a body that has both direct edits and later blends.                                                                                        |

## Part 1: catching the class before merge and production

Each item names its owner row, what it adds and what makes it done. C1 to C4
are suites; C5 and C6 are loops around them.

### C1. Blends inside chains (K10, QA plan phase P2)

Add two steps to the chain generator: `add-fillet` and `add-chamfer` on an
edge of the current body picked by selector, with a radius from the ladder.
Bias the walk so that roughly one chain in three reproduces the report's
shape: edits, a blend, more edits, a blend, more edits. Add a fifth reference
part, the blended union of `test/support/filleted-union.ts`.

- Oracles 1 to 10 run after each step as now.
- The chain shrinker already keeps a failure only while the same oracle fails;
  its first job is the minimal authored history in which a local move is
  refused for a trailing blend and the second route builds. That history
  becomes the positive case of `test/offset-before-blends.test.ts` and the
  seed of C6.
- Cadence unchanged: the fixed-seed slice in the root run, the campaign on the
  K10 schedule.

Done when the slice contains at least one chain with a blend between direct
edits on every reference part, and the campaign ledger is uploaded with the
new step kinds counted.

### C2. Dead ends are a ledger class (K10)

For every cell and chain step that ends in a typed refusal, run the routes
the app would offer and record the outcome: the parametric route
(`planFaceOffset` without `localOnly`), the second route
(`offsetBeforeBlends`), and for a boss the source dimension. A refusal with a
route that builds is `typed-refusal/routed`. A refusal with none is
`dead-end`.

- `dead-end` is ratcheted like `wrong`: the committed count may fall, never
  rise, and every dead end carries a pin naming the roadmap row that closes
  it.
- A refusal whose limit is real (a collision, a face that would vanish, a
  measured size limit) is `typed-refusal/limit` and exempt. The kernel's
  `refusalKind` decides, not the sentence.

Done when the ledgers carry the three classes and CI fails on a new dead end.

### C3. A name-retention ratchet (K05)

After every direct edit in the matrix and the chains, count named faces and
named edges on the result and compare with the source body.

- A face or edge that exists on both sides and loses its name is a
  `name-lost` record with the reason the adapter gave (withheld by the M07
  protection, shared carrier, free-form band).
- The committed ledger lists them by reason. The count per reason may not
  rise without a pin, and it reports the downstream cost: how many later
  picks in the chain were stored by hash alone because of it.

This is the gate that would have flagged the report at its third boss
resize, forty rows before the user saw a refusal. Done when the ledger exists
and the withheld-name count on the blended union is pinned to R1 below.

### C4. History placement cells (K05, M07)

A small matrix over each chain's final document, run on the slice:

- place a planar offset before each blend whose input body has the face;
- move the last direct edit one row earlier and back;
- suppress, then delete, the edit that published a name a later blend uses;
- roll back above a blend, add an offset, roll forward.

Every case must end in a body that builds with the same face census, or in a
typed re-pick refusal that names the feature. "The selected edge lineage no
longer exists" on an edge that is still between the same two named faces is a
failure. Rolling back above the junction fillet of the authored box ∪
cylinder and offsetting a box side there (gap 3 above) is the first failing
cell and the acceptance test for A1.

### C5. Production refusals become cases

1. **Save reproduction is the intake.** It already writes a sanitised
   `feature-build` fixture beside a refusal's details. The corpus test already
   fails on a fixture with no pin. What is missing is the habit: the support
   reply for "I can't edit this part" asks for that file, and each one lands
   in `fixtures/` with its pin in the same PR that diagnoses it.
2. **Count typed refusals, with consent.** Opt-in analytics record a bare
   error count. Record instead the refusal's `family`, `category`, `code` and
   `refusalKind`, the operation, and whether a route built, with no geometry,
   names or ids. A weekly read of the top codes orders the Remus queue by
   what users hit. This changes what the usage record holds, so it needs the
   owner's approval and a privacy-notice check before any code.
3. **A dead end offers the file.** When C2's logic finds no route at run time,
   the refusal card leads with Save reproduction instead of hiding it under
   details.

### C6. The gates that run on a pull request

- **Wording.** In K10 and the chains, a direct-edit refusal whose message is
  the `internal` category sentence fails like the generic one. A kernel
  refusal the app cannot name is a missing translation, and the three-route
  `resize blend` text shows how the wrong clause gets read.
- **Browser.** One `@ci-smoke` spec on the minimal history from C1: drag the
  refused face, see the preview build by the second route, release, see the
  row above the fillet, undo once. It covers the preview wiring in `App.tsx`
  that unit tests cannot reach.
- **Kernel bumps.** `update-remus.yml` already runs the full matrix. Add a
  diff of Remus's `docs/kernel-maturity/edit-refusal-inventory.md` between
  the old and new pin to the PR body, so a refusal site that moved between
  `unsupported`, `unproven` and `limit` is read by a person, and require the
  C2 and C3 ledgers to be regenerated in that PR.

### Order

C1 first, because C2, C4 and the browser spec all want its minimal history.
C3 is independent and small. C2 needs C1's steps to mean much. C5.2 waits on
the owner.

## Part 2: closing it in the kernel (Remus)

File and line references are to Remus at `f9cdc51`, the pin this was
diagnosed on. `pnpm replay:project … --export-arena` turns a part and an edit
into the arena and edit pair Remus's `replay_edit` example reads. Each item is
done when its consumer pin flips from refusal to qualified on a pin bump, with
no cell moving to `wrong`.

**Reproductions.** The authored blended union reproduces the refusal text of
R2 and R3, but only at distances where the move is also geometrically
impossible, which is the `limit` half of their acceptance. A move that is
possible and still refused has so far been reproduced for R2, R3 and R4 only
on the reported part. That file is the user's and stays out of both
repositories; the owner can export its arena for the kernel team, and C1's
shrinker is the route to authored equivalents. Each item below needs one
before work starts.

### R1. Construction provenance for boss resizes

`resize-cylindrical-face` on a boss that takes the journaled route reports
its face bindings as `Provenance::Inferred`. The adapter cannot treat an
inferred binding as history (ADR-013, M07 amendments), so it carries names by
predicted carrier and withholds any the retired positional reading disputes.

- **Needed.** The resize emits a complete construction relation, as the
  planar-pair `resize-blend` adoption and the boolean entity evolution
  already do: every result face `preserved`, `modified` from one source face,
  or `generated` from named parents, with no unresolved source or result.
  Edges the same way where the wall's rims move.
- **Acceptance.** On the blended union, a boss resize keeps all seven carried
  names with no veto. The C3 withheld-name count for this family goes to
  zero and the adapter's predicted-carrier fallback is not reached for it.
- **Why first.** It is the upstream cause. With names kept, later picks are
  stored by name, the box and cylinder dimension routes stay open, and most
  of the report never reaches R2 to R4.

### R2. A blend band that ends on a curved surface

`resize_blend.rs` `curved_end_refusal` (5549), reached from the cross-edge
scan at 4369: cutting a band away and cutting it again needs its end
re-terminated on the neighbour, and only planar ends and one transverse
cylinder are implemented. A band that ends on a NURBS junction patch refuses.

- **Needed.** The curved-carrier sharp termination the refusal names: pierce
  the recovered sharp edge's line through the end surface, re-cut the end
  wire on that surface, and re-limit the end face. Start with a single NURBS
  or torus end face whose trimmed boundary the piercing point lies inside,
  certified by the existing exact piercing predicates; refuse the rest as
  `unproven` with the margin that failed.
- **Reproduction.** Refusal text: the blended union of
  `test/support/filleted-union.ts`, top face raised 6. A possible move: see
  above.
- **Acceptance.** The band is rebuilt at its recorded radius with an
  independent volume oracle, and the junction patch's witness is unchanged.

### R3. Plane and cylinder supports that do not close

`resize_blend.rs` 5995: the plane/cylinder rim reconstruction requires each
support contact to be one closed loop. A junction band around a boss that a
box side cuts through has open contacts. The prismatic fallback then refuses
at 3250 because a moved boundary edge reaches a face the translation does not
leave invariant (`NON_INVARIANT_SUPPORT`, 1615), and the group route fails on
a vertex that is not on every rebuilt edge.

- **Needed.** Reconstruction of a partial rim: open contact chains on both
  supports, each terminated on the faces that cut the band, with the band
  rebuilt between matched terminals. The prismatic refusal is correct (a
  band against a cylinder across the move is not a translation), so this
  reconstruction is the route that has to exist.
- **Reproduction.** Refusal text: the refused case in
  `test/offset-before-blends.test.ts`, the front face pushed past the
  junction. A possible move: see above.
- **Acceptance.** Distances where the junction keeps its topology build.
  Distances where it does not refuse as `limit` with the distance at which
  the contact chain changes, so the app can quote it.

### R4. A wall beside a toroidal or blended neighbour

`move_faces.rs` 2193: a selected face may border only planes, cylinders and
axial cones. A boss wall whose foot is a toroidal fillet refuses as
`UnsupportedNeighbor`. The blend-group route that should take over refuses
where its re-fillet fails (`error_payloads.rs` 353, "the blend group cannot
be re-filleted").

- **Needed.** The group route as the first choice for a wall whose
  neighbours are blend bands: remove the group, resize the wall on the sharp
  body, re-fillet. Where the re-fillet fails for size, report the largest
  radius or diameter that does fit as a `limit`, as the cylinder-diameter
  refusal does today. Where it fails for a trimming defect at a size that
  should fit, that is a fillet bug with its own reproduction, tracked under
  the kernel's fillet program rather than here.
- **Reproduction.** To be authored: a blended union after two boss resizes
  and a later fillet, boss resized up and down.
- **Acceptance.** Sizes that fit build with the bands at their recorded
  radii. The reported diameter refuses as a size limit with the diameter that
  does build.

### R5. One cause per refusal

The three-route refusal is a sentence built from three failures. The app had
to guess which clause mattered and guessed wrong.

- **Needed.** `details.refusalKind` and `details.reason` for the combined
  refusal name the primary cause (the route that owns this configuration)
  and list the others as attempts, each with its own kind. No message
  parsing on the consumer side.
- **Acceptance.** `refusalInvitesOffsetBeforeBlends` and the
  `BLENDS_NOT_CARRIED` table row read typed fields, and their regular
  expressions are deleted.

### Order

R1, then R3 and R2 (the two planar refusals), then R4, with R5 alongside
whichever lands first since it touches the same error boundary. R1 and R5
change the WASM contract and need a paired adapter change; R2 to R4 arrive as
ordinary pin bumps.

## Part 3: adapter and app work that remains here

- **A1. Edges keep their identity across a direct edit (K05, WS5).** When the
  predicted-carrier builder finds that a named source edge was the only edge
  between two carried faces and exactly one result edge lies between the same
  two, the result edge is the same boundary. Today it gets a new boundary
  name and the operation's name is dropped. Both names have stored references
  in saved documents, so the fix must resolve either: carry the source
  identity and let a boundary-named reference find the edge by the pair of
  face identities at resolution time. `followMovedEdges` is the same proof
  made by the app for one command; in the adapter it serves every route,
  needs no rewrite of the fillet's picks and survives deleting the row. A
  first attempt at resolving a boundary edge by its name alone, whoever
  published it, was withdrawn in review: two edges between one pair of faces
  share that name, so the survivor of the pair could take the place of a
  deleted pick. The adapter change must carry the same uniqueness proof. This
  removes gaps 2 and 3, and it needs its own ADR-013 amendment and the C4
  cells as its tests. No name-string parsing and no proximity.
- **A2. The rest of the WS6 ladder.** Walk the second route past direct edits
  whose picks are named (after A1 and R1 most are), so a move an early blend
  refuses can land before it. Offer it for face sets. For a boss wall, the
  ladder's sleeve step.
- **A3. Typed second-route trigger.** Replace the refusal-text match with the
  typed cause once R5 lands.

## Checkpoints

| When                     | Evidence                                                                                                   |
| ------------------------ | ---------------------------------------------------------------------------------------------------------- |
| This PR                  | Second route with followed picks, wording; tests named above.                                              |
| C1 and C3 merged         | Chain slice with blends; name-retention ledger with the boss-resize count pinned to R1.                    |
| C2 and C4 merged         | Dead-end class ratcheted; placement cells with gap 3 as a pinned failure.                                  |
| A1 merged                | Gap 3's cell qualified; the second route no longer rewrites picks, and deleting its row keeps the fillets. |
| Remus R1 pin bump        | Withheld-name count zero on the blended union; reported part keeps eight named faces through its resizes.  |
| Remus R2 to R4 pin bumps | The three reported edits build locally, or refuse as measured limits.                                      |
