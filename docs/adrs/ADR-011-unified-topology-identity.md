# ADR-011: Unified Cross-Kernel Topology Identity

## Status

Accepted. Amends ADR-008 (which allowed traversal ordinals as topology
references) and the persistence half of ADR-010.

**Amended 2026-08-01 (Z3).** The kernel reroute described in Context below no
longer happens: BrepKit builds every document, imported STEP included, and a
STEP feature does not switch kernels. The decision is unchanged and its value
is not diminished — kernel-neutral fingerprints are exactly what let documents
saved before the flip keep resolving after it, and what lets the parity corpus
and `test/kernel-seam.test.ts` still hold BrepKit and OpenCascade to the same
identities while OCCT survives as a reference. The Context section is left as
written, because it is the record of why this was decided.

**Amended 2026-08-15 (ADR-020).** Remus replaced the production BrepKit
dependency without changing this identity contract. BrepKit references below
name the historical producer and legacy hashes; current rebuilds use Remus and
must continue resolving those persisted values.

**Amended 2026-12-15.** A hash-only direct-edit face whose hash names no face
falls back to the measurements the edit recorded, when exactly one face
matches them and that face's own fingerprint reproduces the stored hash with
only its perimeter moved, by at most 1e-4 of that perimeter (capped at
0.01 mm); see the amendment before Consequences.

## Context

OpenZCAD builds every document on one of two exact kernels: BrepKit normally,
OpenCascade whenever the document contains a STEP import. Adding or removing a
STEP feature therefore reroutes the _entire_ document between kernels, and any
persisted topology reference — fillet/chamfer edge hashes, direct-edit face
hashes — must resolve identically on both. Before this ADR, BrepKit persisted
geometric fingerprints while OpenCascade persisted 1-based traversal ordinals
and resolved them positionally. An upstream edit that shifted enumeration made
a fillet silently land on different edges; a kernel reroute made every
reference unresolvable or, worse, positionally misread.

## Decision

Both kernels persist face and edge references as FNV-1a (offset basis
2166136261, prime 16777619, zero mapped to 1) hashes of signature strings
built by `packages/kernel-adapter/src/topology-fingerprint.ts`. Signature
inputs are exclusively exact geometric quantities that both kernels agree on
after quantization; tessellated measurements, traversal ordinals, and
parameterization-phase-dependent samples are banned, because kernels seam and
phase closed curves differently and tessellate at different densities.

### What is fingerprinted

- **Open edges** — curve class (BrepKit's vocabulary: `LINE`, `CIRCLE`,
  `ELLIPSE`, `BSPLINE_CURVE`), exact curve length, the two endpoint vertex
  positions sorted lexicographically, and the mid-parameter point (which is
  reversal-invariant for open curves). This is byte-identical to the scheme
  BrepKit has always persisted, so existing open-edge references keep their
  values.
- **Closed edges** — curve class, exact length, the mean of four samples
  equally spaced across the parameter domain (exactly the centre for circles
  and ellipses, independent of seam and phase), and the canonicalized curve
  plane normal derived from two tangents a quarter-domain apart.
- **Faces** — surface class, the summed length of the unique boundary edges
  (exact on both kernels, unlike tessellated area), the mean of the unique
  boundary vertex positions, and canonical analytic parameters where both
  kernels can read them exactly: planes as sign-canonical (normal, offset),
  cylinders as canonical axis + axis foot + radius. Other surface classes
  (sphere, cone, torus, bspline) carry no analytic term and rely on
  perimeter + centroid; coincident twins fail closed as ambiguous.

### Quantization

Coordinates and lengths quantize by rounding at `GEOMETRY_LINEAR_TOLERANCE`
(1e-6 document units); direction components quantize 1000× finer. Closedness
itself is decided by quantized endpoint coincidence so both kernels agree.

### Resolution is fail-closed

A reference resolves only when exactly one sub-shape carries the hash. Zero
matches raise "no longer exists"; multiple matches raise "geometrically
ambiguous". A missed resolution can never select a nearby or positional
substitute. The one exception is the recorded-measurement fallback for
hash-only direct-edit faces (amendment of December 2026, below): it applies
only after zero hash matches, never to a positional hash, only to a unique
match on the measurements recorded with the pick, and only when that face's
own fingerprint, perimeter aside, is the stored hash.

### Cross-kernel guarantees and limits

The construction paths guarantee equal fingerprints across kernels for
analytic geometry built from the same feature history: primitives, sketch
extrudes/revolves (including detected-region extrudes with holes — the
OpenCascade adapter subdivides region arcs exactly as BrepKit does and rotates
full-circle seams a quarter turn to land on BrepKit's seam vertex), booleans
of these, and transforms. Covered by round-trip tests in
`test/kernel-seam.test.ts`.

Not guaranteed cross-kernel: closed B-spline edges (no phase-invariant sample
exists) and the NURBS blend boundaries produced by BrepKit fillets (OpenCascade
represents blends analytically). References to such topology resolve within
the kernel that created them and otherwise fail closed — never silently remap.

### Legacy references

- **BrepKit documents** predating this ADR hold the old scheme's hashes:
  seam/phase-dependent closed-edge signatures and tessellated-area face
  signatures. The BrepKit adapter registers both generations in its resolution
  maps, so old references keep resolving; newly persisted topology always
  carries the unified hash.
- **OpenCascade documents** predating this ADR hold 1-based traversal
  ordinals. These are rejected, never migrated: an ordinal names a position,
  not geometry, and the enumeration that gave it meaning cannot be
  reconstructed safely. When an unresolved hash lies in `[1, subshape count]`
  the error says the feature was saved by an older version and must be
  re-created from a fresh selection. Silent positional interpretation is the
  one unacceptable outcome.

## Amendment (December 2026): hash-only direct-edit faces fall back to their recorded measurements

A fingerprint is only as stable as each of its terms, and a face's perimeter
term is the exact length of its boundary edges. Remus #2361 (package
2026.3.0) corrected the contact edges a fillet leaves at a boss corner: their
lengths moved by up to about 6e-3 mm while every vertex stayed where it was.
The faces those edges bound, the boss's own cylindrical wall included, are the
same faces at the same places, yet hash differently. A pick saved with a v5
reference still resolves by lineage (ADR-013); a pick saved with only a
`faceHash` named nothing and refused as "no longer exists" (the
mixed-radius boss history's "Resize Cylinder" step, and the "Offset face" on
the boss cap after it).

A direct edit also records the picked face's own measurements, which it
already re-checks once a hash resolves. When a hash-only pick's hash names no
face, the face is searched for by those measurements, and then proven to be
the face the hash was written for
(`packages/kernel-adapter/src/exact-face-descriptor-fallback.ts`, called from
the hash-only branch of `resolveDirectEditFace`). The rules:

- **Only after zero hash matches**, only for a pick with no v5 reference.
  A hash that names several faces stays ambiguous, and lineage resolution is
  unchanged. The legacy boss-contact reading
  (`packages/kernel-adapter/src/legacy-boss-contact.ts`) runs first. It
  recognizes a boss wall's pre-2026.3.0 contact on a cylinder resize and
  already resolves the mixed-radius steps above. This fallback covers the
  hash-only picks that reading does not reach.
- **Never for a legacy positional hash.** A missing hash in `[1, face count]`
  refuses as a pre-ADR-011 ordinal before any measurement is consulted.
- **Only where the measurements pin the face as tightly as the fingerprint:**
  - `resize-cylindrical-face`: a non-blend cylinder with the recorded radius,
    the recorded axis segment (either way round) and the recorded concavity
    (hole or boss, read from the face's oriented normal);
  - `resize-through-hole`: the same, with the recorded diameter and a hole's
    concavity;
  - `offset-face`, and each face of `offset-faces`: a plane with the recorded
    unit normal (either sign), vertex-mean centre and area.
- **Tolerances.** Each recorded value is a full-precision measurement, so the
  same face reproduces it within rounding. Radius, axis ends and centre are
  held to `GEOMETRY_LINEAR_TOLERANCE` (1e-6 mm), and a normal to 1e-9: the
  fingerprint's own coordinate and direction quanta. Area is a sanity pin,
  held to the edit's existing measurement guard (1e-5 relative), because the
  boundary corrections that change a hash also move the area of the faces
  they bound.
- **Exactly one face must match.** None, or more than one (a wall split into
  two arcs of one cylinder, say), raises the same "no longer exists" refusal
  as before.
- **The match must be the same face, with only its perimeter moved.**
  Measurements alone can describe a different face: a post inside a frame
  shares the frame top's plane, vertex-mean centre and area, and the opposite
  quarter of a cylinder shares a quarter wall's radius, axis span and
  concavity. So the one matching face's fingerprint is recomputed from its own
  surface class, analytic signature and vertex centroid, with the quantized
  perimeter stepped over every quantum within ±δ of its measured perimeter
  P; the face is accepted only if one of those fingerprints is the stored
  hash. δ = min(0.01 mm, 1e-4 × P), and never under one quantum, so an
  exact match always counts.
  - **Relative**, because an absolute window lets a different face through
    on a small part: 2500× smaller across, the frame top and the post inside
    it have perimeters of 0.0144 and 0.0048 mm, both inside ±0.01 mm. Two
    distinct coplanar faces with the same centroid and recorded
    measurements do not have perimeters within 0.01% of each other.
  - **Enough:** Remus #2361 moved single contact edges by up to about
    6e-3 mm, and the mixed-radius boss wall's perimeter (331.79 mm) by
    3.0e-5 mm, 9.0e-8 of it (measured). The 0.01 mm cap that applies there
    leaves more than 300× margin; the relative rule alone would leave
    1100×. A face under 60 mm round whose perimeter moved by a whole
    edge-sized 6e-3 mm falls outside its window and refuses, as it did
    before this amendment. A boundary change a user makes moves a perimeter
    by whole percent.
  - **Bounded:** the search visits at most 1e4 quanta either side, built
    from the quantized integers directly for that one face, and none when
    the quantized perimeter ± δ is not a safe integer (a perimeter past
    about 9e9 mm), where consecutive quanta are no longer distinct numbers.
    That case refuses.

  A face whose perimeter moved further, or whose centroid or analytic term
  moved at all, is a different face as far as the stored pick can tell, and
  refuses. An unrelated hash lands in the window with odds of about 5e-6,
  and only on a face that already matched every recorded measurement.

- **Nothing is written back.** The stored hash stays as it was, so no
  reference repair is offered for the pick, and the edit's own measurement
  guard still runs on the face as on any hash-resolved face.

Other hash-only face picks keep the hash rule unchanged, because what they
record does not single out one face as tightly: `remove-face-feature` and
`remove-faces` record a surface class, area and centre but no normal;
the imported-hole resizes record the hole, not the picked face; `resize-blend`
and `remove-blends` record a carrier that one blend can spread over several
faces; and `set-face-distance` records only a distance. Face picks outside
direct edits (shell openings, draft faces, hole, thicken, thread and on-body
gear faces) resolve through their own paths, which this amendment does not
change; face-attached sketches and datums follow ADR-014.

## Consequences

- A fillet survives adding or removing STEP imports and upstream edits that
  shift edge enumeration, or fails visibly; it can no longer change edges
  silently.
- Region extrudes build the same solid — holes included — on both kernels, and
  a region that cannot be resolved fails with the owning feature named.
- Viewport topology IDs (`face:<hash>` / `edge:<hash>`) are stable across
  kernels, so selections keep meaning through a reroute.
- Face hashes changed value for all BrepKit documents (area → perimeter);
  this is invisible to users because legacy hashes still resolve, but any
  external system that recorded hash values must re-read them.
- Both adapters spend extra work per rebuild computing fingerprints for
  resolution maps; the cost is linear in sub-shape count and has not been
  measurable next to tessellation.
