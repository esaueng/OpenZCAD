---
row: K10
---

Sealed internal cavities (#2383–#2386) on the `2026.1.173` pin: an exact
Subtract or Intersect that keeps a sealed cylindrical cavity whole, or cuts
one into a body that already has a cavity, and every Split and Draft of a
body with an inner shell, still refuse in the kernel, and now refuse with the
typed cause `sealed_cavity` and a sentence naming the cavity in place of
"repositioning the overlap", "does not support this combination of shapes"
and "try a smaller angle or fewer faces". A modeling refusal records the
cause where the kernel names the body's cavity shells; a boolean records it
only where the refused pair builds once the cavities are filled and the body
it should build has material, a rerun in a kernel of its own on the failure
path that only reads the document arena; an
Intersect whose tool lies wholly inside the void is answered as sharing no
volume instead. A through hole beside a cylindrical cavity builds with the
cavity filed in the outer shell, in either order of the cuts, so exact STEP
and IGES refuse that body by name before writing one closed shell in two
disconnected face sets, and point to the mesh formats, which write it
correctly. That check reads shell connectivity from the kernel's edge
adjacency and the sign of each closed face set from double-precision face
meshes, so it holds 80 km from the origin and at 64 µm; an outer shell in
separate parts that holds no cavity (two lumps, a stray mesh facet) is
written with a warning naming the body, as are separate sealed cavities the
kernel files as one inner shell (a tool of two lumps cut wholly inside the
target), which STEP would otherwise list as one void shell in two parts
without a word. An intersection is called empty only
where the kernel itself finds all of it inside the void, never from a volume
cutoff. `test/sealed-cavity-operations.test.ts`
pins each issue's fixture through the document with its typed record and
sentence, the controls and the orders that build (split or draft first, then
cut the cavity) at closed-form volume, bounds and one STEP
`BREP_WITH_VOIDS`, and a STEP round trip of the cavity body;
`packages/kernel-adapter/src/sealed-cavity-refusal.test.ts` pins the kernel
outcomes with the body each should build, so a pin that builds one fails
there. Kernel cause, for the Remus follow-up: `builder_solid::perform_areas`
reads a signed volume of zero for a shell of a cylinder wall and two round
caps and files the cavity as an outer piece; `split.rs` and `draft.rs` refuse
any inner shell outright.
