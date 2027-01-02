export * from './anthropic-models';
export * from './workspace-resume';
export * from './document-validation';
export * from './document-history';
export * from './textLimits';
export * from './imported-step-source';
export * from './imported-mesh-payload';
export * from './sketch-reference-dimensions';
export * from './sketch-composites';
export * from './sketch-composite-targets';
export * from './sketch-shape-targets';
export * from './sketch-datum-targets';
export * from './sketch-boundary-provenance';
export * from './sketch-promotions';
export * from './sketch-default-profile';
export * from './mass-density';
export * from './material-properties';
export * from './keymap-settings';
export * from './drawings';
export * from './object-folders';
export * from './print-clearance';
export * from './display-units';
export * from './configurations';
export * from './body-materials';
export * from './assembly';
export * from './assembly-forest';
export * from './assembly-loop-solver';
export * from './assembly-loop-study';
export * from './assembly-coupling';
export * from './assembly-kinematics';
export * from './assembly-screw';
export * from './body-clash';
export * from './surface-analysis';
export * from './gear-mesh-types';
export * from './gear-mesh';
export * from './hole-points';
export * from './hole-standards';
export * from './standard-parts';
export * from './standard-part-placement';
import type { DocumentHistory } from './document-history';
import { ownEntry } from './document-validation';
import type { KeymapOverrides } from './keymap-settings';
import type { DrawingSet } from './drawings';
import type {
  SketchCompositeCenterTarget,
  SketchCompositeCornerTarget,
  SketchCompositeSideTarget
} from './sketch-composite-targets';
import type {
  SketchAxisTarget,
  SketchOriginTarget
} from './sketch-datum-targets';
import type {
  SketchShapeCenterTarget,
  SketchShapeCornerTarget,
  SketchShapeSideTarget
} from './sketch-shape-targets';
import type { BoundaryProvenance } from './sketch-boundary-provenance';
import type { SheetMetalFeatureFields } from './sheet-metal';
import type { SketchPromotion } from './sketch-promotions';
import type { ObjectFolderSet } from './object-folders';
import type { AssemblySet } from './assembly';
import type { ConfigurationSet } from './configurations';
import type { BodyMaterials } from './body-materials';
import type { PipeThreadSize } from './pipe-threads';
import type {
  StandardPartBuild,
  StandardPartKind,
  StandardPartThread,
  StandardPartSize,
  StandardPartSystem,
  StandardScrewHead
} from './standard-parts';
import type {
  HoleClearanceFit,
  HoleStandardKind,
  HoleStandardSystem
} from './hole-standards';
export * from './drawing-annotations';
export * from './topology-reference';
export * from './reference-images';
export * from './model-pmi';
export * from './simulation-study';
export * from './e2ee-project-groups';
export * from './e2ee-project-authority';
export * from './e2ee-project-documents';
export * from './e2ee-content-blobs';
export * from './e2ee-collaboration';
export * from './e2ee-device-removal';
export * from './e2ee-contacts';
export * from './e2ee-assistant-consents';
export * from './e2ee-invitations';
export * from './e2ee-share-links';
export * from './share-link-token';
export * from './e2ee-project-migrations';
import type { ReferenceImageSet } from './reference-images';
import type { ModelPmiSet } from './model-pmi';
import type { SimulationStudySet } from './simulation-study';
export type Brand<T, Name extends string> = T & { readonly __brand: Name };

export type ProjectId = Brand<string, 'ProjectId'>;
export type UserId = Brand<string, 'UserId'>;
export type EntityId = Brand<string, 'EntityId'>;
export type FeatureId = Brand<string, 'FeatureId'>;
export type BodyId = Brand<string, 'BodyId'>;
export type SketchId = Brand<string, 'SketchId'>;
export type ParameterId = Brand<string, 'ParameterId'>;
export type ArtifactId = Brand<string, 'ArtifactId'>;
export type RevisionId = Brand<string, 'RevisionId'>;
export type UploadSessionId = Brand<string, 'UploadSessionId'>;
export type AssetId = Brand<string, 'AssetId'>;
export type SketchConstraintId = Brand<string, 'SketchConstraintId'>;
export type SketchReferenceAnnotationId = Brand<
  string,
  'SketchReferenceAnnotationId'
>;
export type ShaprImportId = Brand<string, 'ShaprImportId'>;
export type SketchCompositeId = Brand<string, 'SketchCompositeId'>;

/**
 * v18 adds the S07 constraint kinds (`symmetric`, `point-on-object`, `lock`).
 * They are additive, but a v17 client would accept them and solve without
 * them, so the bump makes older clients refuse such documents instead.
 *
 * v19 adds R01 datum planes: the `datum-plane` feature kind and the datum
 * references sketches, Split and Mirror can hold in place of a numeric plane.
 *
 * v20 adds the F01 through-all extrude end condition (`endCondition`,
 * `throughAllSide`). A v19 client would replay such a cut at its stale blind
 * distance, so the bump makes it refuse the document instead.
 *
 * v21 adds F05 typed parameters (`ParameterNode.quantity`). A typed parameter
 * carries its dimension into expressions (`width + 5 mm`), which a v20 client
 * would refuse or read as a bare number, so the bump makes it refuse such a
 * document. Absent stays the unitless parameter every older document holds.
 *
 * v22 adds the M10 transform pivot (`ParametricTransform3D.pivot`): rotation
 * and scale turn about it rather than the world origin. A v21 client would
 * turn such a Move about the origin and move the body elsewhere, so the bump
 * makes it refuse the document instead.
 *
 * v23 adds the M10 transform copy (`copy: true` on a transform feature, which
 * then owns a body of its own and leaves its source live). A v22 client would
 * move the source instead and lose the copy's body, so the bump makes it
 * refuse the document.
 *
 * v24 adds the Stage 4 solid options: the extrude `intersect` result intent
 * (ZC-060) and keep-originals on Boolean (`keepOriginals`) and Split
 * (`keepOriginal`) (M11). A v23 client would rebuild an intersect extrude
 * as a cut and hide bodies the feature keeps, so the bump makes it refuse
 * such a document. Every field is optional; absent is the v23 behaviour.
 *
 * v25 adds two R01 datum-plane definitions, `three-point` and
 * `parallel-point`, and the point sources they read (world coordinates or an
 * edge's end vertex). An older client would refuse or misread such a datum
 * and every sketch, Split and Mirror built on it, so the bump makes it refuse
 * the document instead. Existing datums are unchanged.
 *
 * v26 adds S04 composite identity (`SketchNode.composites`): a rectangle or
 * polygon drawn in the viewport is real lines held by persisted relations,
 * and the composite record names those lines as one object with ordered
 * corners and sides. An older client would drop the record on its next save and
 * leave four unrelated lines, so the bump makes it refuse such a document.
 * Absent means no composites: every older rectangle and polygon object loads
 * unchanged and is never decomposed.
 *
 * v27 adds the I01 curve entities: the `ellipse` sketch object (a full
 * ellipse, or an elliptical arc when it carries a parameter range) and the
 * `spline` object (a fit spline through points or a control-point B-spline).
 * An older client would refuse or drop such an object and every profile it
 * bounds, so the bump makes it refuse the document instead. Existing objects
 * are unchanged.
 *
 * v28 adds R01 datum axes: the `datum-axis` feature kind (through two points,
 * along a straight edge, the axis of a cylinder or cone, or where two planes
 * meet) and the references that turn geometry about one: a revolve's
 * `axisRef`, a circular pattern's `axisRef` and a Move's `axisRotation`. An
 * older client would build those features about their stored sketch or world
 * axis instead, so the bump makes it refuse such a document. Every field is
 * optional; absent is the v27 behaviour.
 *
 * v29 adds two F01 extrude options: the `to-face` end condition, whose
 * `toFace` names a planar face by verified lineage and derives the distance
 * from it on every rebuild, and `draftAngleDeg`, which tapers the extrusion's
 * walls from the sketch plane. An older client would replay either at its
 * stale blind distance or with straight walls, so the bump makes it refuse
 * such a document. Both are optional; absent is the v28 extrude.
 *
 * v30 adds the D01 drawing section (`ProjectDocument.drawings`): sheets with
 * paper, scale, projection angle and title-block text, each holding placed
 * orthographic and isometric views of named bodies and a fingerprint of the
 * model they were last drawn from. Additive: absent means no drawings, and
 * every older document loads unchanged. An older client would drop the
 * section on its next save, so the bump makes it refuse such a document.
 *
 * v31 adds D02 drawing annotations (`DrawingSheet.annotations`): linear,
 * aligned, radius, diameter and angle dimensions that name the model edges
 * they measure by persistent reference, and text notes with optional
 * leaders. Additive: absent means a sheet has none, and every v30 document
 * loads unchanged. An older client would refuse the unknown field or drop
 * it on save, so the bump makes it refuse such a document.
 *
 * v32 adds the I05 reference-image section (`ProjectDocument.referenceImages`):
 * PNG and JPEG pictures placed on a principal plane, a datum plane or a
 * planar face, with their in-plane position, turn, width and opacity. The
 * pixels are never embedded: each image holds the SHA-256 of its file, whose
 * bytes live in the source blob store and its `reference-image` artifact.
 * Additive: absent means no images, every older document loads unchanged, and
 * images are never features or bodies, so no build or export reads them. An
 * older client would drop the section on its next save, so the bump makes it
 * refuse such a document.
 *
 * v33 adds I01 sketch projection (`SketchObjectData.projection`): a line,
 * arc, circle or ellipse projected from a model edge records the edge (by
 * schema-v5 lineage) and whether it stays linked to it or was copied once.
 * A linked projection is re-projected at the sketch's history position on
 * every rebuild. An older client would keep the stored geometry and drop the
 * link on its next save, so the bump makes it refuse such a document.
 * Absent means an ordinary drawn object, so every older document loads
 * unchanged.
 *
 * v34 adds the U06 Objects folders (`ProjectDocument.objectFolders`): named,
 * nestable folders and the bodies placed in them. Organization only — no
 * rebuild reads it. Additive: absent means no folders. An older client would
 * drop the section on its next save, so the bump makes it refuse such a
 * document.
 *
 * v35 adds optional S02 reference-distance modes. Absent means the existing
 * absolute distance; horizontal/vertical measure sketch-local X/Y separation.
 * Older clients must refuse rather than show those as Euclidean distances.
 */
// v36 adds composite-named reference corners/sides with explicit topology.
// Older clients must refuse instead of dropping or reinterpreting targets.
// v37 adds authored boundary provenance and explicit legacy conversion ownership.
// v38 adds U09 region profiles on revolve features (`profile`). An older
// client would revolve the sketch's first object instead, so it must refuse.
// v39 adds explicit drawing body replacements to drawing.sheet.update commands.
// Older clients must refuse instead of replaying only the new fingerprint.
// v40 adds M14 gear features (`featureKind: 'gear'`). An older client has no
// builder for the kind and would drop the gear body on rebuild, so it must
// refuse.
// v41 adds M14 straight bevel gears (`gearType: 'bevel'`). An older client
// would send the kernel a gear kind it has no builder for, so it must refuse.
// v42 adds M14 worms and worm wheels (`gearType: 'worm' | 'worm-wheel'`,
// `diameterFactor`), refused by older clients for the same reason.
// v43 adds M14 throated worm wheels (`throated`, `outsideDiameter`); an older
// client would build a plain wheel in their place, so it must refuse.
// v44 adds M14 double-enveloping worms (`gearType: 'enveloping-worm'`),
// refused by older clients as an unknown gear kind.
// v45 adds M14 double-enveloping wheels (`gearType: 'enveloping-wheel'`,
// `wormLength`), refused by older clients as an unknown gear kind.
// v46 was claimed by D06 slice B, which landed after v47 and took v48.
// v47 adds D03 drawing section views (`DrawingView.section`). An older client
// would draw the view uncut and without its section line, so it must refuse.
// v48 adds D06 slice B drawing annotations: silhouette and virtual-sharp
// points, chamfer dimensions, counts, Ø on a linear span, reference
// dimensions and provenance. An older client would refuse each as malformed
// on load, or, past that, drop the meaning on its next save, so it must
// refuse the document.
// v49 adds D06 slice D drawing annotations: the chamfer-corner point, a
// radius on a revolved blend face, and provenance marking a dimension read
// from raw geometry. An older client would refuse each as malformed.
// v50 adds a counterbored hole's callout on a D06 diameter dimension (the
// counterbore's rim). An older client would refuse it as malformed.
// v51 adds a countersunk hole's callout and the outside angle on D06
// drawing dimensions. An older client would refuse either as malformed.
// v52 records the unit an imported mesh was read in when its file stated
// none (`assumedUnits`). An older client would drop it on its next save.
// v53 adds modeled screw threads (`featureKind: 'thread'`) on a body's
// cylindrical face. An older client has no builder for the kind and would
// drop the thread on rebuild, so it must refuse.
// v54 adds AS01/AS02 assemblies (`assembly`): components placed from bodies,
// grounding, joints with values and limits, saved positions and motion
// studies. An older client would drop the section on its next save, so it
// must refuse.
// v55 adds M14 partial-span teeth: gear teeth cut over part of a body's
// cylindrical face (`faceWidth`, `offset` and `anchor` on teeth on a body).
// An older client would cut them along the whole face, so it must refuse.
// v56 adds AS02 joint couplings (`assembly.couplings`): two joint values tied
// by a ratio and an offset, so meshed gears and a rack and its pinion move
// together. Absent means none, so every v54 assembly loads unchanged. An
// older client would refuse the unknown commands, or, past that, drop the
// list on its next save and let the gears turn out of mesh, so it must
// refuse the document.
// v57 adds M15 thread runouts and tapered pipe threads: `runoutStart` and
// `runoutEnd` finish a thread end with the kernel's runout cone, and the
// `'npt'` and `'bspt'` profiles with their `pipeSize` cut a 1:16 taper.
// Every field is optional and absent keeps the v53 thread, so older
// documents load unchanged. An older client would build a plain end or a
// cylindrical thread in their place, so it must refuse.
// v58 adds M16 sheet-metal features (`featureKind: 'sheet-metal'`): a flat
// blank folded by a table of bends. An older client has no builder for the
// kind and would drop the body on rebuild, so it must refuse.
// v59 adds the I01 point and slot sketch entities: the `point` sketch object
// (a position held by relations, bounding no profile) and the `slot`
// composite (two lines and two half-circle arcs held tangent, named as one
// shape with a construction centre line). An older client would refuse the
// unknown object, or drop the composite record on its next save and leave
// four unrelated curves, so it must refuse the document. Builds on v58.
// v60 adds the L09 document print clearance (`printClearance`): one radial
// allowance for printed fits that threads and gears read where they leave
// their own clearance or backlash unset. Absent means none, so every older
// document builds unchanged and is never rewritten. An older client would
// build those threads and gears without it, so it must refuse. Builds on
// v59.
// v61 adds the AS03 exploded view (`assembly.explode`): one stored world
// offset per component, shown on top of its pose when the view is exploded
// and edited by dragging. Absent means none, so every older assembly loads
// unchanged. An older client would drop the offsets on its next save, so it
// must refuse. Builds on v60.
// v62 adds M02 feature patterns and skipped pattern copies on the `pattern`
// feature: `sourceFeatureIds` repeats those holes and add/cut extrudes on the
// target body instead of the whole body, and `skippedInstances` leaves the
// named copies out. Both are optional and absent keeps the whole-body
// pattern, so every older document builds unchanged. An older client would
// copy the whole body, or build every copy, so it must refuse. Builds on v61.
// v63 adds M02 patterns driven by sketch points (`patternKind: 'points'` and
// `points`): one copy at each picked I01 point entity, moved there from the
// point the original stands on. An older client has no such arrangement and
// would build a linear pattern in its place, so it must refuse. Builds on
// v62.
// v64 adds M01 holes on sketch points (`points` on the `hole` feature): one
// bore at each picked I01 point entity, each read on its sketch plane and
// dropped onto the hole's entry face. Absent keeps the one stored position,
// so every older document builds unchanged. An older client would drill a
// single hole at the stored position, so it must refuse. Builds on v63.
// v65 adds M01 standard hole sizes (`standard` on the `hole` feature): an
// ISO metric or ANSI inch size, as a clearance hole with its fit or as a tap
// drill, whose table gives the bore's diameter. Absent keeps the stored
// diameter, so every older document builds unchanged. An older client would
// drill the stored diameter and drop the size on its next save, so it must
// refuse. Builds on v64.
// v66 adds M01 tapped holes (`tapped` on a `hole` sized as a tap drill): the
// standard's thread is cut into every bore by the M15 thread generator, with
// the document print clearance where the hole sets none. Absent leaves the
// plain tap-drill bore, so every older document builds unchanged. An older
// client would drill the bore without its thread, so it must refuse. Builds
// on v65.
// v67 adds M01 cosmetic threads (`tapped.cosmetic`): a tapped hole whose
// thread is described for drawings and callouts but not cut, so the bore
// stays its tap drill. An older client would cut the thread, so it must
// refuse. Builds on v66.
// v68 adds D02 dimension tolerances, prefixes and suffixes (`tolerance`,
// `prefix` and `suffix` on a drawing dimension): symmetric, deviation, limits
// and basic tolerances read against the measured value each time the sheet is
// drawn. Absent keeps the bare value, so every older sheet draws unchanged.
// An older client would print the bare value and drop them on its next save,
// so it must refuse. Builds on v67.
// v69 adds M17 standard parts (`featureKind: 'standard-part'`): a screw,
// nut, washer, threaded insert, dowel pin or ball bearing generated from its
// standard's table as a new body. An older client has no builder for the
// kind and would drop the body on rebuild, so it must refuse. Builds on v68.
// v70 adds D02 drawing properties (`format` on a drawing sheet): the units,
// precision, angle format and decimal separator its dimensions print in and
// per-class line weights. Absent keeps every default, so every older sheet
// draws unchanged. An older client would print in the document's units and
// drop them on its next save, so it must refuse. Builds on v69.
// v72 adds F06 configurations (`configurations`): a variant table whose rows
// are named configurations and whose columns are parameters, feature
// suppression, body visibility and material, with one active row. Absent
// means no table, so every older document builds unchanged. An older client
// would show and export bodies the active row hides and drop the table on
// its next save, so it must refuse. Builds on v70 (v71 is claimed by M17).
// v73 adds D02 geometry annotations: centre marks, intersection marks and
// centrelines (`center-mark`, `intersection-mark`, `centerline` annotation
// kinds) and a mark as a dimension point (`anchor: 'mark'`). An older client
// would refuse the unknown kinds, so it must refuse the document. Builds on
// v72.
// v75 adds the D02 distance dimension (`kind: 'distance'`): point to line,
// line to line, and to a circle's centre or its near or far side, where a
// line may be a straight edge or a centreline. An older client would refuse
// the unknown kind, so it must refuse the document. Builds on v74
// (M17 standard parts in holes, #1644).
// v77 adds M17 parts inserted into M01 holes (`hole` on a standard part):
// the part stands in each of the hole's bores and takes its matched length
// where it stores none. An older client would build one part at the stored
// origin, or none without a length, so it must refuse. (M17 first claimed
// v71 and then v74, but clients up to v75 have no `hole`.) Builds on v75.
// v78 adds D03 detail views (`detail` on a drawing view): the region of a
// source view inside a circle, at its own scale. An older client would draw
// the whole view at the sheet's scale, uncropped, so it must refuse. Builds
// on v77.
// v80 adds D02 parts lists and balloons (`bom-table` and `balloon` drawing
// annotations): an assembly's BOM table on the paper and a part's item
// number at a leader, both read from the AS03 table each time the sheet is
// drawn. An older client would refuse the unknown kinds, so it must refuse
// the document. Builds on v78 (v79 went unused).
// v81 adds D03 auxiliary views (`auxiliary` on a drawing view): seen square
// to an edge its source draws true length, so an inclined face is drawn
// true size. An older client would draw the source's view instead, so it
// must refuse. Builds on v80.
// v82 adds the D02 arc angle (`kind: 'arc-angle'`, an arc's included angle
// at its centre) and three-point angle (`kind: 'three-point-angle'`, at a
// vertex point between two others). An older client would refuse the
// unknown kinds, so it must refuse the document. Builds on v81.
// v83 adds M17 simplified threads (`thread: 'simplified'` on a standard
// part): the part is drawn as its plain envelope, with no thread cut. An
// older client would cut it, so it must refuse. Builds on v82.
// v89 adds F06 per-view configurations (`configurationId` on a base drawing
// view): the row the view and every view folded, cut or detailed from it
// draw, built on its own while the active row stays the model being edited.
// Absent draws the active row, so every older sheet draws unchanged. An
// older client would draw the active row and drop the choice on its next
// save, so it must refuse. Builds on v83 (v84, v85, v87 and v88 are claimed
// by D02/D03, v86 by F06 slice 4a).
// v90 adds F06 per-instance configurations (`configurationId` on an assembly
// component): the row a component shows, built on its own while the active
// row stays the model being edited. Absent follows the active row, so every
// older assembly shows unchanged. An older client would show the component
// as the active row and drop the choice on its next save, so it must refuse.
// Builds on v89 (F06 first claimed v79 and then v86, which v80, v81 and v89
// overtook).
// save, so it must refuse. Builds on v83.
// v91 adds D03 free section planes (`frame` on a drawing view's `section`):
// a section cut by a plane at any angle across its source, seen square to
// it and placed freely. An older client would cut a principal plane at the
// stored depth instead, so it must refuse. Builds on v90 (F06 slice 4a).
// v92 adds D02 sheet images (`kind: 'image'` drawing annotations): one of
// the project's reference images printed on the paper. An older client
// would refuse the unknown kind, so it must refuse the document. Builds on
// v91.
// v93 adds D03 stepped sections (`steps` on a drawing view's `section`): an
// aligned section whose cutting line steps to other depths along its run.
// An older client would cut one plane at the first depth, so it must
// refuse. Builds on v92.
// v94 adds D02 title-block layouts (`titleBlockLayout: 'shop'` on a drawing
// sheet) and the shop fields (company, material, finish, checked, approved,
// general tolerances). An older client would refuse the unknown title-block
// fields, so it must refuse the document. Builds on v93.
// v96 adds I02 structured STEP imports (`stepReader: 'structure'` on an
// imported STEP): its solid indices number the product-structure reader's
// placed occurrences, not the flat reader's unplaced definitions. An older
// client would rebuild the wrong solids, so it must refuse. Builds on v94.
// v98 adds D07 geometric tolerancing (`datum-feature` and
// `feature-control-frame` drawing annotations): datum feature symbols and
// feature control frames on a leader or attached to a dimension. An older
// client would refuse the unknown kinds, so it must refuse the document.
// Builds on v96 (v97 was claimed by #1719, which then landed after it).
// v99 adds R01 datum points and coordinate systems: `datum-point` and
// `datum-csys` features, datum-point sources for planes, axes and systems,
// a system's principal planes as datum plane sources, axes along a system's
// X/Y/Z, and Moves aligned from one system onto another. An older client
// cannot resolve any of them, so it must refuse. Builds on v98 (v95 and v97
// were left unused when I02 and D07 landed first).
// v101 adds M06 ribs (`rib` features): an older client cannot build one, so
// it must refuse. Builds on v99 (v100 is claimed by D07's #1737).
// v105 adds D07 fits and general tolerances: an ISO 286 `fit` and a thread
// `threadClass` on a diameter dimension, and the `general-tolerance` block
// on the paper. An older client would print the diameter without its fit
// and refuse the unknown kind, so it must refuse the document. Builds on
// v101 (v100 was left unused when M06 landed first; v102-v104 are claimed by
// #1740, #1741 and #1732).
// v106 adds D07 model-based definition (`pmi`): datum features and feature
// control frames stored on the model's faces. An older client would drop
// the unknown section on save, so it must refuse the document. Builds on
// v105.
// v108 adds the R01 reference constructors: a datum plane square to an edge
// (at a fraction along it, or through a point), a plane through a straight
// edge at an angle to a reference plane, and a datum axis square to a face
// at a point. An older client cannot resolve them, so it must refuse.
// Builds on v106 (v102 was left unused when D07 landed first; v107 is
// claimed by #1732).
// v110 adds L15 custom features (`featureKind: 'custom-feature'`): a step
// that runs an embedded, versioned script on its target body. An older
// client cannot build it, so it must refuse the document. Builds on v108
// (v109 is claimed by #1741; v104 and v107 were L15's earlier claims, left
// unused when other lanes landed first).
// v111 adds M12 wraps (`wrap` features: sketch regions embossed onto or
// engraved into a cylinder or cone): an older client cannot build one, so
// it must refuse. Builds on v110 (v109 was left unused when L15 landed
// first).
// v112 adds M02 patterns along a sketch path (`patternKind: 'path'` and
// `path`): copies spaced by arc length along joined sketch lines and arcs,
// moved or also turned with the path. An older client has no such
// arrangement and would build a linear pattern in its place, so it must
// refuse. Builds on v111.
// v113 adds the F01 offset-from-face extent (`toFaceOffset` on a to-face
// extrude): the extrusion stops that far short of its face (or, negative,
// passes it). An older client would build to the face itself, so it must
// refuse. Builds on v112 (#1785, M02 path patterns).
// v114 adds AS03 exploded drawing views (`exploded` on a drawing view): the
// view draws each assembly part at its solved pose plus its stored exploded
// offset. An older client would draw it as modelled, so it must refuse the
// document. Builds on v113.
// v117 adds M01 hole tables on drawing sheets (a `hole-table` drawing
// annotation): a table of one view's bores, read from the model each time
// the sheet is drawn. An older client cannot draw it and would refuse the
// annotation's kind on its next save, so it must refuse. Builds on v116
// (v115 and v116 are claimed by the M02 mirror and total-length pattern
// PRs #1796 and #1797).
// v119 adds M02 mirror patterns (`patternKind: 'mirror'` and
// `mirrorPlane`): the whole body, or the repeated holes, bosses and cuts,
// copied once as their reflection in a plane. An older client has no such
// arrangement and would build a linear pattern in its place, so it must
// refuse. Builds on v117 (#1799); v118 is claimed by #1808. It was
// claimed as v115, left unused, with v116, when #1799 landed first.
// v120 adds M02 total-length linear patterns (`spacingMode: 'total'`): the
// stored spacing is the distance from the original to the last copy, shared
// out between the copies. Absent keeps the spacing between copies, so every
// older document builds unchanged. An older client would space the copies
// a whole total apart, so it must refuse. Builds on v119
// (#1796); claimed as v116, left unused when #1799 landed first.
// v121 adds the F01 extrude start offset (`startOffset` on a blind or
// to-face extrude): the extrusion starts that far from its sketch plane
// along the sketch normal instead of on it. An older client would start it
// on the sketch plane, so it must refuse. Builds on v120 (v118 is claimed
// by #1808).
// v125 adds S02-D reference targets: a named shape's centre
// (`composite-center`) and a legacy parametric rectangle's or regular
// polygon's corner, side or centre (`shape-corner`, `shape-side`,
// `shape-center`), measured without converting the shape. An older client
// cannot read those targets and would refuse or drop the annotation, so it
// must refuse the document. Builds on v121 (#1842); v122–v124 are claimed
// by the open F01 PRs #1846, #1847 and #1851.
// v126 adds F01 per-side draft (`draftAngleDeg` on a symmetric or two-sided
// blind extrude, and `backDraftAngleDeg` for its other side): each side
// tapers by its own angle from the start plane. An older client refuses a
// draft on such an extrude and has no back draft, so it must refuse the
// document. Builds on v125 (#1860); claimed as v122, renumbered when #1860
// landed first.
// v129 adds S02-D datum reference targets: the sketch origin
// (`sketch-origin`) and its X/Y axes (`sketch-axis`), measured in the
// sketch-local frame. An older client cannot read them, so it must refuse.
// Builds on v126 (#1846). It was claimed as v126 and renumbered when F01
// took that number; v127 and v128 are claimed by the open F01 PRs #1847 and
// #1851.
// v130 adds the F01 up-to-next extent (`endCondition: 'to-next'` on an add or
// cut extrude with one target): the extrusion runs from its start plane to
// the next face of the target it meets. An older client has no such extent
// and must refuse the document. Builds on v129 (#1864); claimed as v123,
// then v127, renumbered when #1860 and #1864 landed first.
// v131 adds F01 to-face on a curved face (`toSurface` on a to-face
// extrude, beside `toFace`): the extrusion ends on a cylindrical face named
// by lineage. An older client has no such target and must refuse the
// document. Builds on v130.
// v132 adds M04 exact sweep twist and scale (`twistDeg` and `endScale` on an
// in-place sweep): the profile turns about and scales along a straight
// path. An older client would sweep it plain, so it must refuse the
// document. Builds on v131 (#1851). First claimed as v129, renumbered when
// #1864, #1847 and #1851 landed first.
// v133 adds M04 loft connections and guides (`connections` and `guides` on a
// loft): the vertex each section's correspondence starts from, given or
// fixed by one straight guide. An older client would loft from each
// section's own start, so it must refuse the document. Builds on v132
// (#1882). First claimed as v136, renumbered to the next unclaimed number
// when #1882 landed.
// v134 adds M04 sweep orientation (`orientation: 'parallel'` on an in-place
// sweep): the profile is translated along the path unturned, along splines
// and through corners. An older client would turn it with the path, so it
// must refuse the document. Builds on v133.
// v135 adds M04 round sweep corners (`cornerRadius` on an in-place sweep):
// each corner is rounded by a tangent arc of that radius. An older client
// would mitre or refuse the corner, so it must refuse the document. Builds
// on v134.
// v136 adds M04 sweep profile position (`profilePosition` on an in-place
// sweep): where on the path the profile stands, sweeping both ways from
// inside it. An older client would sweep from a path end, so it must refuse
// the document. Builds on v135.
// v137 adds M10 linked copy stamps (`stampBodyIds` on a transform copy):
// one Move copy stamps repeated copies, each the same transform on from the
// one before. An older client would build only the first, so it must refuse
// the document. Builds on v136.
// v141 adds S05 curved tangency (a `tangent` constraint between an arc and
// another arc or a circle, at an arc end): what a fillet against an arc or
// circle records. An older client refuses a tangent without a line, so it
// must refuse the document. Builds on v137; v138 to v140 are claimed by the
// S07 entity lock (#1913) and the S05 pattern relation and offset dimension.
// v152 adds M03 radius stations (`radiusStations` on a variable-radius
// fillet): interior radii along each selected edge, at fractions from the
// edge's witness end 0, the law running between neighbouring stations, with
// `edgeRuns` recording the way each edge ran. An older client would round
// each edge from `radius` to `endRadius` only, so it must refuse the
// document. Builds on v151.
// v151 adds M03 per-vertex fillet radii (`vertexRadii` and `edgeRuns` on a
// variable-radius fillet): the radius at each end of each selected edge,
// named by the edge's lineage witness. An older client would round every
// edge from `radius` to `endRadius`, so it must refuse the document. Builds
// on v150, which the M01 hole anchor (#1808) claims; v142 and v149, once
// claimed here, were skipped.
// v144 adds S07 entity locks (`lock-entity` sketch constraints): a whole
// line, circle or arc held at a recorded position. An older client cannot
// solve the relation, so it must refuse the document. Builds on v141; v142
// and v143 are claimed by M03 per-vertex radii (#1914) and I03 unit
// switching (#1915).
// v145 adds S05 sketch pattern relations (`pattern` sketch constraints): a
// linear or circular pattern's instance positions held by one relation. An
// older client cannot solve it, so it must refuse the document. Builds on
// v141; v142 to v144 are claimed by M03 per-vertex radii (#1914), I03 unit
// switching (#1915) and the S07 entity lock (#1913).
// v146 adds the S05 driving offset dimension (`offset` sketch constraints):
// the distance an Offset's copies keep from their sources. An older client
// cannot solve it, so it must refuse the document. Builds on v145.
// v148 adds I03 display units (`displayUnits` and its `displayUnits.set`
// command): the unit lengths are shown and typed in, which may differ from
// the unit the document stores. An older client would replay the command
// log without knowing the command and would show every length in the stored
// unit while the user reads another, so it must refuse the document. Builds
// on v145; v146 and v147 are claimed by the S05 offset dimension (#1919)
// and the M01 hole anchor (#1808), v142 and v144 by #1914 and #1913.
// v150 adds the M01 outer-boundary hole anchor (`positionAnchor:
// 'outer-centroid'` on a hole): a typed position is measured from the
// centroid of the entry face's outer boundary loop alone, so drilling or
// resizing another hole in that face never moves it. An older client would
// fall back to the vertex mean and drill the hole elsewhere, so it must
// refuse. Builds on v148 (#1808); v149 is claimed by #1914. First claimed
// as v118, then v147, and renumbered when later bumps landed first.
// v153 adds I03 mesh payload units (`payloadUnits` on an imported mesh): the
// unit the referenced payload's triangles are stored in, when that differs
// from the document's `units`, so a stored-unit conversion can leave the
// content-addressed (and possibly encrypted) blob alone. An older client
// would read the triangles in the document's unit and draw the mesh 25.4x
// off, so it must refuse the document. Builds on v152.
// v154 adds the I03 `units.convert` command: a recorded stored-unit
// conversion (`from`, `to`, the exact factor and the re-captured reference
// map), replayed as a pure transform. An older client would skip the
// unknown command on replay and rebuild every later edit in the old unit,
// so it must refuse the document. Builds on v153.
// v155 records how an Offset Face edit resolves a history-free rim.
// v156 adds D02/D07 tolerance units (`units` on a drawing dimension's length
// tolerance and on a feature control frame, and `pinToleranceUnits` or
// `derivePinToleranceUnits` on a drawing.sheet.update, the second set on
// every format change a v156 client builds): the unit a stored amount is in,
// so changing a
// sheet's dimension units converts it rather than reinterpreting it. An
// older client would read a stated inch tolerance as a millimetre one, 25.4x
// off, so it must refuse the document. Absent keeps the pre-v156 meaning
// (the sheet's printed units). Builds on v155.
// v157 adds `followReferences` on a `pmi.update` (#2375): renaming a model
// datum feature carries its new letter to every frame that names it, in the
// same command. An older client would replay only the datum and leave those
// frames naming a datum the model no longer declares, so it must refuse the
// document. Additive: earlier documents open unchanged. Builds on v156.
// v160 adds AS08 `kind: 'screw'` on an assembly coupling: a coupling made as
// a screw (a revolute joint's turn driving a slider by a thread's lead) as
// against a plain ratio between the same joints, which store the same
// relation. An older client would reopen and edit a screw as a ratio, so it
// must refuse the document. Additive: earlier documents open unchanged.
// Builds on v157 on main (v158 and v159 are claimed by #2659 and #2669).
// v163 adds M02 circular pattern orientation (`orientation: 'uniform'`, each
// copy moved round the ring without turning) and a grid pattern's third
// direction (`axis3`, `count3`, `spacing3`, optionally `spacingMode3:
// 'total'`), whose copies past the first layer are labelled `c-r-k`. An
// older client would turn every uniform copy and build one layer of the
// grid, so it must refuse. Absent fields build as before. Builds on v162
// (v161 is claimed by F01 #2659, v162 by S07).
// v164 adds S07 arc tangency and the diameter dimension: a sketch tangent
// between a line and an arc with no contact point, or between two curves
// (arcs or circles) anywhere along them with the recorded `side`, and a
// radius dimension with `diameter`, whose value is the diameter. An older
// client would refuse the point-free tangents and read a diameter as a
// radius, drawing the circle twice its size, so it must refuse the
// document. Additive: earlier documents open unchanged. Builds on v163
// (#2669).
// v165 stores Add or Cut and its target on revolves, lofts and sweeps.
// v166 allows independent assembly instances of the same source body.
// Builds on v164 (#2670).
// v167 adds an optional D01 scale override to drawing views. An earlier
// client would print those views at the sheet scale, so it must refuse.
// Absent overrides inherit the sheet scale. Builds on v166.
// v168 adds M10 reference Align: a Move's `referenceAlign` places the body
// so a datum plane, axis or point read from it coincides with another,
// re-solved at every rebuild. An older client would build the Move without
// it, leaving the body where it was, so it must refuse the document.
// Additive: earlier documents open unchanged. Builds on v167 (#2725).
// v169 projects ellipse and B-spline edges and curved-face outlines into
// sketches (I01): projected splines, approximation labels and face outline
// sources. Builds on v168 (#2728).
// v170 adds M11 multi-tool Split (`tools` and `pieces` on a split): one Split
// cuts by several planes in one step and keeps every piece as its own body.
// An older client would cut by the first plane only and lose the rest, so it
// must refuse the document. Additive: earlier documents open unchanged.
// Builds on v169 (#2732).
// v171 adds D01 custom drawing views (`customFrame` on a drawing view): a
// view looking along any stored direction, made from the 3D camera or typed
// angles. An older client would draw it as the isometric, so it must refuse
// the document. Additive: earlier documents open unchanged. Builds on v170.
// v172 adds the F01 extrude start plane (`startPlane` on an extrude): the
// extrusion starts at a datum plane or planar face parallel to the sketch,
// re-found at every rebuild, instead of at the sketch plane. An older client
// would build it from the sketch plane, so it must refuse the document.
// Additive: absent starts on the sketch plane, and earlier documents open
// unchanged. Builds on v171 (#2751).
// v173 adds the sampled sweep path order (`pathOrder: 'chained'` on a
// sweep, #2841): the path's curves are chained end to end from the end
// nearer the profile, whatever order they were picked in. An older client
// would take them as stored and sweep another solid, so it must refuse the
// document. Additive: absent takes the curves as stored, and every earlier
// sweep replays bit-identically. Builds on v172.
// v174 lets a Shell or Draft face set save a reference for each named face
// and none for an unnamed one (#3245), and an edit that re-picks a face
// without one clears the saved reference (#3264). Replay binds each hash by
// the reference saved at it, as before, so a v173 client builds such a set
// the same; but its editor pairs references with faces only when there is
// one per face, so it would reopen the set without a renamed named face and
// commit the edit without it. It must refuse the document. Additive:
// earlier documents open unchanged. Builds on v173.
// v175 records how a revolve below a full turn builds a profile corner on
// its axis (`axisCorners: 'shared'` on a revolve): one vertex there, instead
// of one per ring. An older client would build one per ring, which moves the
// faces' vertex means and so the hashes later features find them by, so it
// must refuse the document. Additive: absent is one per ring, for good, and
// earlier documents open unchanged. Builds on v174.
// v176 adds F02 body materials (`bodyMaterials` and its `bodyMaterial.set`
// command): what each body is made of, which its mass, inertia and BOM line
// are read with. An older client would drop the section on save and cannot
// replay the command, so it must refuse the document. Additive: absent is
// unit density, and earlier documents open unchanged. Builds on v175.
// v177 lets a custom material hold stiffness, strength and thermal values,
// each with its source (`properties`), on a body or a configuration row (L16).
// An older client takes such a material for one it does not know, and a save
// from it would lose the values, so it must refuse the document. Additive:
// absent is a density alone, and earlier documents open unchanged. Builds on
// v176.
// v178 adds L16 simulation studies (`simulation` and its `study.*` commands):
// how one part is held and loaded, on faces named as D07 names them. An older
// client would drop the section on save and cannot replay the commands, so it
// must refuse the document. Additive: absent is no studies, and earlier
// documents open unchanged. Builds on v177.
export const PROJECT_DOCUMENT_SCHEMA_VERSION = 178 as const;
/** M04 (v133): a section vertex a loft connection starts from. */
export type LoftConnectionVertex =
  | {
      kind: 'curve-end';
      /** A line or arc of the section's sketch. */
      entityId: EntityId;
      end: 'start' | 'end';
    }
  | SketchShapeCornerTarget;

export type ProjectDocumentSchemaVersion =
  typeof PROJECT_DOCUMENT_SCHEMA_VERSION;

export type UnitSystem = 'mm' | 'cm' | 'm' | 'inch';
/** F05: what a typed parameter measures. Absent on a node is unitless. */
export type ParameterKind = 'length' | 'angle' | 'number';
/**
 * F01 extrude extents. Offset from a face rides on `to-face`
 * (`toFaceOffset`); `to-next` arrived in v130.
 */
export type ExtrudeEndCondition =
  'blind' | 'through-all' | 'to-face' | 'to-next';
export type ThroughAllSide = 'forward' | 'backward' | 'both';
export type PlaneId = 'XY' | 'XZ' | 'YZ';
/** See `SketchPlaneRef`'s `basisRevision`; absent means revision 1. */
export type CanonicalPlaneBasisRevision = 2;
export type PrimitiveKind = 'box' | 'cylinder' | 'sphere' | 'cone' | 'torus';
/** M14: which gear body a gear feature builds. */
export type GearType =
  | 'external'
  | 'internal'
  | 'rack'
  | 'bevel'
  | 'worm'
  | 'worm-wheel'
  | 'enveloping-worm'
  | 'enveloping-wheel';
/** M14: how a gear's `pitch` is read. */
export type GearSizing = 'module' | 'circular-pitch' | 'diametral-pitch';
/** M14: how teeth on a cylinder are sized against it. */
export type GearFit = 'keep-diameter' | 'module';
/** M14: which way a helical gear's teeth wind as they advance along its axis. */
export type GearHand = 'right' | 'left';
/**
 * A thread's form: the ISO 68-1 metric profile (60°), a printable profile
 * whose flanks stand 45° so neither overhangs more than 45° printed upright,
 * a custom trapezoid, or (schema v57) a tapered pipe thread: NPT (ASME
 * B1.20.1, 60°) or BSPT R/Rc (ISO 7-1, 55°, its rounded crests and roots
 * approximated by flats).
 */
export type ThreadProfile =
  'iso-metric' | 'printable' | 'custom' | 'npt' | 'bspt';
/** Which way a thread winds: a right hand advances turning counter-clockwise. */
export type ThreadHand = 'right' | 'left';
/**
 * Which end of a cylindrical face a thread's or partial gear teeth's
 * `offset` is measured from.
 */
export type ThreadAnchor = 'start' | 'end';
export type FeatureKind =
  | 'primitive'
  | 'sketch'
  | 'extrude'
  | 'revolve'
  | 'loft'
  | 'sweep'
  | 'helical-sweep'
  | 'boolean'
  | 'transform'
  | 'mirror'
  | 'shell'
  | 'solid-offset'
  | 'rib'
  | 'wrap'
  | 'draft'
  | 'thicken'
  | 'fillet'
  | 'chamfer'
  | 'pattern'
  | 'split'
  | 'hole'
  | 'gear'
  | 'thread'
  | 'sheet-metal'
  | 'standard-part'
  | 'direct-edit'
  | 'imported-step'
  | 'imported-mesh'
  | 'datum-plane'
  | 'datum-axis'
  | 'datum-point'
  | 'datum-csys'
  | 'custom-feature';
export type SketchObjectKind =
  | 'rectangle'
  | 'circle'
  | 'polygon'
  | 'line'
  | 'arc'
  | 'ellipse'
  | 'spline'
  | 'text'
  | 'point';
/**
 * How a spline is defined (I01, schema v27): `fit` interpolates its points,
 * `control` treats them as the control polygon of a clamped B-spline.
 */
export type SketchSplineMethod = 'fit' | 'control';
/**
 * Control-spline degrees the sketch offers. A fit spline sets its own: cubic,
 * or quadratic through only three open points.
 */
export type SketchSplineDegree = 2 | 3;
/**
 * Font style of a text sketch object. Each style is a distinct bundled font
 * file — never a synthetic shear or emboldening — so the letterforms are the
 * ones the type designer drew.
 */
export type TextFontStyle = 'regular' | 'bold' | 'italic' | 'boldItalic';
export type TextAlign = 'left' | 'center' | 'right';
export type BooleanOperation = 'union' | 'subtract' | 'intersect';
/**
 * M11: which inputs a Boolean leaves live beside its result. The target is
 * the first body (a subtract's base); the tools are the rest. Absent keeps
 * none, the consume-everything Boolean every document before v24 stores.
 */
export type BooleanKeepOriginals = 'all' | 'target' | 'tools';
export type PatternKind =
  'linear' | 'circular' | 'grid' | 'points' | 'path' | 'mirror';
/**
 * M02 (schema v163): how a circular pattern's copies stand. `'rotated'`
 * turns each copy with the ring (the default); `'uniform'` only moves it
 * round, keeping the original's orientation.
 */
export type PatternOrientation = 'rotated' | 'uniform';

/** M02 (schema v63): the sketch points a `points` pattern repeats at. */
export interface PatternPoints {
  sketchId: SketchId;
  /** Point entity ids, the reference among them, each once. */
  pointIds: string[];
  /** Where the original stands; it makes no copy and cannot be skipped. */
  referencePointId: string;
}

/**
 * M02 (schema v112): the sketch path a `path` pattern repeats along. Its
 * lines and arcs join end to end in one chain, open or closed; the copies
 * stand at whole multiples of the pattern's spacing along it, measured from
 * its start, where the original stands.
 */
export interface PatternPath {
  sketchId: SketchId;
  /** Line and arc entity ids, each once, in any order. */
  entityIds: string[];
  /**
   * Start at the other end. An open path starts at the free end of the
   * earliest-listed of its two end curves (a lone line at its first point,
   * a lone arc at its start angle); a closed one where its first-listed
   * curve begins.
   */
  reversed?: boolean;
  /**
   * `'tangent'` also turns each copy, in the sketch plane, by how far the
   * path has turned from its start; absent keeps every copy square to the
   * original, only moved.
   */
  orientation?: 'tangent';
}

/**
 * M01 (schema v64): the sketch points a hole is drilled at, one bore each.
 */
export interface HolePoints {
  sketchId: SketchId;
  /** Point entity ids of that sketch, each once, in the order picked. */
  pointIds: string[];
}

/**
 * M01 (schema v65): the standard size a hole is drilled to, for a screw to
 * pass (`clearance`) or for a thread to be tapped (`tap-drill`).
 */
export interface HoleStandard {
  system: HoleStandardSystem;
  /** `M6` for ISO, `#10` or `1/4` for ANSI. */
  size: string;
  kind: HoleStandardKind;
  /** A clearance hole's fit; absent is `'normal'`. ANSI has no `'loose'`. */
  fit?: HoleClearanceFit;
}

/**
 * M01 (schema v66): the thread a tap-drill hole is tapped with, the M15
 * thread of its standard's size (ISO 261 coarse or UNC, both the ISO 68-1
 * basic profile), cut into each bore from the end nearer the entry face.
 */
export interface HoleTapped {
  /** Thread length from the bore's entry end; absent threads the whole bore. */
  length?: ParamValue;
  /**
   * Radial allowance for a printed fit, as a Thread's; absent reads the
   * document print clearance (L09), or none.
   */
  clearance?: ParamValue;
  /** Absent is `'right'`. */
  hand?: ThreadHand;
  /**
   * M01 (schema v67): a cosmetic thread, described (for drawings and
   * callouts) but not cut: the bore stays its tap drill. Absent cuts it.
   */
  cosmetic?: true;
}
export type AxisId = 'x' | 'y' | 'z';

/**
 * How a variable-radius fillet runs between its two end radii.
 *
 * Deliberately only the two laws the kernel qualifies. Remus ships
 * variable-radius blending as an experimental capability with declared
 * bounds: a standard radius law whose extrema over the whole edge are its
 * own endpoints can be proved safe, and anything else — an interior peak, a
 * sampled law, a setback corner — is outside what it certifies. Both laws
 * here are monotone between `radius` and `endRadius`, so the blend's largest
 * and smallest ball are the two the user typed.
 *
 * Not a closed set at the kernel boundary: `filletVariable` silently treats
 * an unrecognized law as a CONSTANT blend at the start radius rather than
 * refusing, so a law outside this union has to be rejected before the call
 * rather than after it. See `assertQualifiedVariableFillet` in the kernel
 * adapter.
 */
export type VariableFilletLaw = 'linear' | 'scurve';

/** The runtime form of {@link VariableFilletLaw}, for validating documents. */
export const VARIABLE_FILLET_LAWS: readonly VariableFilletLaw[] = [
  'linear',
  'scurve'
];

export function isVariableFilletLaw(law: unknown): law is VariableFilletLaw {
  return (
    typeof law === 'string' &&
    (VARIABLE_FILLET_LAWS as readonly string[]).includes(law)
  );
}

/**
 * M03 (schema v151): the radius a variable-radius fillet reaches at one end
 * of one selected edge.
 *
 * `edge` indexes the feature's `edgeHashes`; `end` names one of that edge's
 * two witness endpoints (`edgeReferences[…].witness.endpoints`), so the end
 * is fixed by where the edge was picked, not by the direction the kernel
 * happens to give it. An end with no entry keeps what `radius` (the edge's
 * start) or `endRadius` (its end) gives it.
 * Two selected edges that share a vertex each carry their own entry; the
 * editor writes the same value to both, and the kernel refuses a corner whose
 * stripes disagree there.
 */
export interface FilletVertexRadius {
  edge: number;
  end: 0 | 1;
  radius: ParamValue;
}

/*
 * A fillet that stores `vertexRadii` also stores `edgeRuns`: for each
 * selected edge, whether the kernel ran it from witness end 0 to end 1 when
 * the radii were set. A rebuild that finds the edge running the other way
 * relative to where it was picked (a body turned upstream, or an edge rebuilt
 * reversed) cannot tell which physical corner each radius belongs to, and is
 * refused by name rather than guessed.
 */

/**
 * M03 (schema v152): one interior radius station of a variable-radius
 * fillet, applied to every selected edge. `at` is the fraction of the edge
 * from its witness end 0 (`edgeReferences[…].witness.endpoints[0]`),
 * strictly inside (0, 1); the fillet's law (`radiusLaw`) runs between
 * neighbouring stations, the edge's two ends included.
 */
export interface FilletRadiusStation {
  at: number;
  radius: ParamValue;
}

/**
 * The most interior stations one fillet stores: one, the one the editor
 * holds, so a stored fillet always reopens and writes back as it was
 * (review). The kernel's station law takes more; a later slice that edits
 * more raises this.
 */
export const MAX_FILLET_RADIUS_STATIONS = 1;

/**
 * Why a fillet's `radiusStations` cannot be stored, or null when it can: it
 * needs a variable law (`endRadius`) and a lineage reference for every
 * selected edge (the fraction is measured from a witness end), and its
 * fractions must lie strictly inside (0, 1), increasing.
 */
export function filletRadiusStationsProblem(data: {
  edgeHashes: readonly number[];
  edgeReferences?: readonly { currentHash: number }[];
  endRadius?: ParamValue;
  radiusStations?: unknown;
  edgeRuns?: unknown;
  vertexRadii?: unknown;
}): string | null {
  const stations = data.radiusStations;
  if (stations === undefined) return null;
  if (
    !Array.isArray(stations) ||
    stations.length === 0 ||
    stations.length > MAX_FILLET_RADIUS_STATIONS
  )
    return 'A fillet holds one radius station.';
  // One way to vary the radius at a time, so the editor, which offers one,
  // reopens either exactly (review).
  if (data.vertexRadii !== undefined)
    return 'A fillet takes radius stations or per-vertex radii, not both.';
  if (data.endRadius === undefined)
    return 'Fillet radius stations need a variable-radius fillet.';
  let previous = 0;
  for (const station of stations as unknown[]) {
    if (typeof station !== 'object' || station === null)
      return 'Each fillet radius station must be an object.';
    const { at, radius } = station as Record<string, unknown>;
    if (
      typeof at !== 'number' ||
      !Number.isFinite(at) ||
      at <= previous ||
      at >= 1
    )
      return 'Fillet radius stations must stand strictly inside the edge, in increasing order.';
    previous = at;
    if (
      !(typeof radius === 'string' && radius.trim() !== '') &&
      !(typeof radius === 'number' && Number.isFinite(radius))
    )
      return 'A fillet radius station must be a number or an expression.';
  }
  if (
    data.edgeHashes.some(
      (hash) =>
        !data.edgeReferences?.some(
          (reference) => reference.currentHash === hash
        )
    )
  )
    return 'Fillet radius stations need the lineage reference of every selected edge.';
  // Stations stand at fractions from witness end 0, so each edge's run is
  // recorded as for per-vertex radii (review), once per edge.
  if (new Set(data.edgeHashes).size !== data.edgeHashes.length)
    return 'Fillet radius stations need a selection that names each edge once.';
  const runs = data.edgeRuns;
  if (
    !Array.isArray(runs) ||
    runs.length !== data.edgeHashes.length ||
    runs.some((run) => typeof run !== 'boolean')
  )
    return 'Fillet radius stations need the direction each selected edge ran when they were set.';
  return null;
}

/**
 * Why a fillet's `vertexRadii` cannot be stored, or null when it can: it
 * needs a variable law (`endRadius`), a lineage reference for every edge it
 * names, and at most one entry per edge end.
 */
export function filletVertexRadiiProblem(data: {
  edgeHashes: readonly number[];
  edgeReferences?: readonly { currentHash: number }[];
  endRadius?: ParamValue;
  vertexRadii?: unknown;
  edgeRuns?: unknown;
  radiusStations?: unknown;
}): string | null {
  const entries = data.vertexRadii;
  if (entries === undefined) {
    // With stations the runs are checked by `filletRadiusStationsProblem`.
    return data.edgeRuns === undefined || data.radiusStations !== undefined
      ? null
      : 'Fillet edge directions go only with per-vertex radii or radius stations.';
  }
  if (!Array.isArray(entries) || entries.length === 0)
    return 'Per-vertex fillet radii must be a non-empty list.';
  if (data.endRadius === undefined)
    return 'Per-vertex fillet radii need a variable-radius fillet.';
  // Entries name edges by position, so the selection must not repeat one
  // (an edit patch can store a repeated hash that creation would refuse).
  if (new Set(data.edgeHashes).size !== data.edgeHashes.length)
    return 'Per-vertex fillet radii need a selection that names each edge once.';
  const runs = data.edgeRuns;
  if (
    !Array.isArray(runs) ||
    runs.length !== data.edgeHashes.length ||
    runs.some((run) => typeof run !== 'boolean')
  )
    return 'Per-vertex fillet radii need the direction each selected edge ran when they were set.';
  const seen = new Set<string>();
  for (const entry of entries as unknown[]) {
    if (typeof entry !== 'object' || entry === null)
      return 'Each per-vertex fillet radius must be an object.';
    const { edge, end, radius } = entry as Record<string, unknown>;
    if (
      typeof edge !== 'number' ||
      !Number.isInteger(edge) ||
      edge < 0 ||
      edge >= data.edgeHashes.length
    )
      return 'A per-vertex fillet radius names an edge the fillet does not select.';
    if (end !== 0 && end !== 1)
      return 'A per-vertex fillet radius must name end 0 or end 1 of its edge.';
    if (
      !(typeof radius === 'string' && radius.trim() !== '') &&
      !(typeof radius === 'number' && Number.isFinite(radius))
    )
      return 'A per-vertex fillet radius must be a number or an expression.';
    const key = `${edge}:${end}`;
    if (seen.has(key))
      return 'A per-vertex fillet radius names the same edge end twice.';
    seen.add(key);
    const hash = data.edgeHashes[edge];
    if (
      !data.edgeReferences?.some((reference) => reference.currentHash === hash)
    )
      return 'Per-vertex fillet radii need the lineage reference of each edge they name.';
  }
  return null;
}

/**
 * A parametric scalar: either a literal number or an expression string that is
 * evaluated against the document's parameter table when geometry is rebuilt
 * (e.g. `"width / 2 + 5"`). Storing the raw expression keeps features fully
 * parametric — editing a parameter regenerates every feature that uses it.
 */
export type ParamValue = number | string;
export const MAX_SKETCH_POLYGON_SIDES = 64;
export const MAX_SKETCH_ARC_SWEEP_DEGREES = 360;
/** Fit points or control points one spline may hold. */
export const MAX_SKETCH_SPLINE_POINTS = 64;
export const MAX_HELICAL_SWEEP_TURNS = 100;

export interface Vector3 {
  x: number;
  y: number;
  z: number;
}

/**
 * The smallest model length told apart, in document units: two lengths or
 * positions closer than this are one (the ADR-011 quantum below). Geometry's
 * classification and healing tolerance is this value.
 */
export const MODEL_LENGTH_TOLERANCE = 1e-6;

/** Integer coordinates measured in the frozen ADR-011 1e-6 document-unit quantum. */
export type QuantizedTopologyPoint = [number, number, number];

export type ParametricClosure = 'open' | 'closed' | 'unknown';

/** Exact, phase-independent inputs used to fingerprint one edge. */
export type EdgeWitnessV1 = {
  curveType: string;
  length: number;
} & (
  | {
      closed: false;
      endpoints: [QuantizedTopologyPoint, QuantizedTopologyPoint];
      midpoint: QuantizedTopologyPoint;
    }
  | {
      closed: true;
      center: QuantizedTopologyPoint;
      /** Canonical direction in the ADR-011 direction quantum, or null when degenerate. */
      axis: QuantizedTopologyPoint | null;
    }
);

/** Exact analytic carrier term used by a face witness. */
export type FaceAnalyticWitnessV1 =
  | {
      kind: 'plane';
      normal: QuantizedTopologyPoint;
      offset: number;
    }
  | {
      kind: 'cylinder';
      axis: QuantizedTopologyPoint;
      axisFoot: QuantizedTopologyPoint;
      radius: number;
    }
  | { kind: 'none' };

/** Exact, kernel-neutral inputs used to fingerprint one face. */
export interface FaceWitnessV1 {
  surfaceType: string;
  perimeter: number;
  centroid: QuantizedTopologyPoint | null;
  analytic: FaceAnalyticWitnessV1;
  closure: { u: ParametricClosure; v: ParametricClosure };
}

interface TopologyReferenceBaseV5 {
  producingFeatureId: FeatureId;
  /** Stable semantic/evolution name scoped by producingFeatureId. */
  lineageName: string;
  /** ADR-011 fingerprint at the time this reference was written. */
  currentHash: number;
  witnessVersion: 1;
}

export interface EdgeTopologyReferenceV5 extends TopologyReferenceBaseV5 {
  kind: 'edge';
  witness: EdgeWitnessV1;
}

export interface FaceTopologyReferenceV5 extends TopologyReferenceBaseV5 {
  kind: 'face';
  witness: FaceWitnessV1;
}

export type TopologyReferenceV5 =
  EdgeTopologyReferenceV5 | FaceTopologyReferenceV5;

export interface ParametricVector3 {
  x: ParamValue;
  y: ParamValue;
  z: ParamValue;
}

export interface Transform3D {
  translation: Vector3;
  rotationDeg: Vector3;
}

export interface ParametricTransform3D {
  translation: ParametricVector3;
  rotationDeg: ParametricVector3;
  /**
   * Uniform scale factor about the pivot, applied before rotation and
   * translation. Absent means 1 (no scaling); the rebuild rejects values that
   * do not resolve to a positive finite number. Uniform only: the exact
   * kernel preserves analytic surfaces under conformal maps, and a
   * non-uniform factor would silently degrade cylinders to NURBS.
   */
  scale?: ParamValue;
  /**
   * M10 (schema v22): the point rotation and scale turn about, in document
   * units; the translation then moves the result. Absent is the world origin,
   * as every older document stores it. The Move gizmo writes the body's
   * centre here, so a later edit to its rotation still turns the body in
   * place rather than about the origin.
   */
  pivot?: ParametricVector3;
}

/** Parametric plane used by exact mirror features. */
export interface ParametricPlane {
  origin: ParametricVector3;
  /** Resolved and normalized during exact preflight; zero vectors are invalid. */
  normal: ParametricVector3;
}

/**
 * A reference to an R01 datum plane by the feature that defines it. The
 * datum resolves once, at its own history position; every consumer reads
 * that result and never re-derives a plane from final topology.
 */
export interface DatumPlaneRef {
  type: 'datum';
  datumFeatureId: FeatureId;
}

/** A Split or Mirror plane: authored numbers, or a datum by reference. */
export type ModelingPlaneReference = ParametricPlane | DatumPlaneRef;

/**
 * M11 (schema v170): one piece of a Split by several tools. `sides` holds one
 * character per tool, `plane` first and then `tools` in order: `+` where the
 * piece lies on the side the tool's normal points to, `-` on the other. A
 * Split's pieces are the non-empty cells the tools cut the body into, sorted
 * by `sides` (`+` before `-`), so with one tool the order is the positive
 * half and then the negative one, as `bodyId` and `secondBodyId` always were.
 */
export interface SplitPiece {
  sides: string;
  bodyId: BodyId;
}

/** M11: most tools one Split may cut by in one step, `plane` included. */
export const MAX_SPLIT_TOOLS = 6;

/** M11 (schema v170): every tool a Split cuts by, `plane` first. */
export function splitToolPlanes(data: FeatureData): ModelingPlaneReference[] {
  return data.featureKind === 'split'
    ? [data.plane, ...(data.tools ?? [])]
    : [];
}

/**
 * M11 (schema v170): the pieces a Split by several tools makes past its first
 * two (`bodyId` and `secondBodyId`), in piece order. Empty for a one-plane
 * Split and every other feature.
 */
export function splitMoreBodyIds(data: FeatureData): BodyId[] {
  return data.featureKind === 'split' && data.pieces
    ? data.pieces.slice(2).map((piece) => piece.bodyId)
    : [];
}

/**
 * Every body a Split makes past its own `bodyId`: the second half, then any
 * further pieces. Empty for every other feature.
 */
export function splitOtherBodyIds(data: FeatureData): BodyId[] {
  return data.featureKind === 'split'
    ? [data.secondBodyId, ...splitMoreBodyIds(data)]
    : [];
}

/**
 * The body node id a Split piece past the first two is stored under, derived
 * from its body id so an edit that adds a piece replays to the same node.
 */
export function splitPieceNodeId(bodyId: BodyId): EntityId {
  return `ent_${bodyId}` as EntityId;
}

/**
 * Every side pattern `toolCount` tools can cut, in piece order: the guess a
 * Split makes before a build has said which cells the body fills.
 */
export function allSplitSides(toolCount: number): string[] {
  let sides = [''];
  for (let tool = 0; tool < toolCount; tool += 1) {
    sides = sides.flatMap((prefix) => [`${prefix}+`, `${prefix}-`]);
  }
  return sides;
}

/** Why a Split's tools and pieces cannot be stored as they are, else null. */
export function splitPiecesProblem(data: {
  tools?: unknown;
  pieces?: unknown;
  secondBodyId?: unknown;
}): string | null {
  if (data.tools === undefined && data.pieces === undefined) return null;
  if (!Array.isArray(data.tools) || data.tools.length === 0) {
    return 'Split tools must list at least one tool after the plane.';
  }
  if (data.tools.length + 1 > MAX_SPLIT_TOOLS) {
    return `Split takes at most ${MAX_SPLIT_TOOLS} tools.`;
  }
  if (!Array.isArray(data.pieces) || data.pieces.length < 2) {
    return 'A Split by several tools must list at least two pieces.';
  }
  const width = data.tools.length + 1;
  const bodies = new Set<unknown>();
  let previous: string | null = null;
  for (const piece of data.pieces as unknown[]) {
    const entry = piece as { sides?: unknown; bodyId?: unknown } | null;
    if (
      !entry ||
      typeof entry.sides !== 'string' ||
      entry.sides.length !== width ||
      !/^[+-]+$/.test(entry.sides) ||
      typeof entry.bodyId !== 'string' ||
      entry.bodyId.length === 0
    ) {
      return `Each Split piece needs a body and one side (+ or -) per tool.`;
    }
    if (previous !== null && !(entry.sides > previous)) {
      return 'Split pieces must be listed once each, in side order.';
    }
    if (bodies.has(entry.bodyId)) {
      return 'Each Split piece must be its own body.';
    }
    bodies.add(entry.bodyId);
    previous = entry.sides;
  }
  if ((data.pieces[1] as { bodyId?: unknown }).bodyId !== data.secondBodyId) {
    return "A Split's second piece must be its second body.";
  }
  return null;
}

export function isDatumPlaneRef(
  plane: ModelingPlaneReference | SketchPlaneRef
): plane is DatumPlaneRef {
  return (plane as { type?: unknown }).type === 'datum';
}

/**
 * Schema v28: a reference to an R01 datum axis by the feature that defines
 * it. Like a datum plane, the axis resolves once at its own history position
 * and every consumer reads that line; nothing re-derives it from final
 * topology.
 */
export interface DatumAxisRef {
  type: 'datum-axis';
  datumFeatureId: FeatureId;
}

/**
 * M10 (schema v168): a Move's reference Align, the minimal rigid placement
 * that makes `moving` (a datum built on the body being moved, resolved where
 * the body stands before this Move) coincide with `target` (a datum on
 * another body or a free datum). Both are re-read at every rebuild, so an
 * upstream edit that moves either moves the placement; a datum that cannot
 * resolve refuses the Move by name and nothing stands in for it.
 *
 * - `plane`: the smallest turn taking the moving plane's normal against the
 *   target's (onto it with `flip`), about the moving plane's origin, then a
 *   move along the target normal that lands the planes together plus
 *   `offset` (a gap out of the target along its normal). In-plane position
 *   is kept. Exactly opposite normals turn half a turn about
 *   `unit(n × X)`, or `unit(n × Y)` when |n·X| ≥ 0.9.
 * - `axis`: the smallest turn taking the moving axis's direction onto the
 *   target's (against it with `flip`), about the moving axis origin, then the
 *   move square to the target that makes the lines collinear.
 * - `point`: the move carrying the moving point onto the target.
 */
export type TransformReferenceAlign =
  | {
      kind: 'plane';
      moving: DatumPlaneRef;
      target: DatumPlaneRef;
      flip?: true;
      /** Gap out of the target plane along its normal; absent is flush. */
      offset?: ParamValue;
    }
  | {
      kind: 'axis';
      moving: DatumAxisRef;
      target: DatumAxisRef;
      flip?: true;
    }
  | { kind: 'point'; moving: DatumPointRef; target: DatumPointRef };

/**
 * Schema v99: a reference to an R01 datum point by the feature that defines
 * it. The point resolves once, at its own history position; every consumer
 * reads that position and never re-derives it from final topology.
 */
export interface DatumPointRef {
  type: 'datum-point';
  datumFeatureId: FeatureId;
}

/**
 * Schema v99: a reference to an R01 coordinate system by the feature that
 * defines it, resolved once at its own history position like every datum.
 */
export interface DatumCsysRef {
  type: 'datum-csys';
  datumFeatureId: FeatureId;
}

/** One of a coordinate system's three principal planes or axes. */
export type CsysPlaneName = 'XY' | 'YZ' | 'ZX';
export type CsysAxisName = 'X' | 'Y' | 'Z';

export type FaceDistanceMoveMode =
  'symmetric' | 'one-sided-first' | 'one-sided-second';

/**
 * History-backed edits applied directly to exact B-Rep topology. The source
 * dimension is a geometric fingerprint: rebuilding fails closed if the face
 * ordinal now resolves to different geometry instead of editing the wrong
 * feature.
 */
export type OffsetRimPolicy = 'refuse' | 'chamfer' | 'draft';

export type DirectEditOperation =
  | {
      kind: 'resize-through-hole';
      faceHash: number;
      faceReference?: FaceTopologyReferenceV5;
      sourceDiameter: number;
      sourceAxisStart: Vector3;
      sourceAxisEnd: Vector3;
      diameter: ParamValue;
      /**
       * An auto-parameterization binding may deliberately start at the source
       * diameter. The exact adapter keeps the source solid unchanged until the
       * named parameter moves; ordinary resize gestures still reject no-ops.
       */
      parameterBinding?: true;
    }
  | {
      kind: 'resize-imported-blind-hole';
      faceHash: number;
      faceReference?: FaceTopologyReferenceV5;
      sourceOpeningPoint: Vector3;
      /** Unit direction from the opening toward the blind floor. */
      sourceAxisDirection: Vector3;
      sourceDiameter: number;
      sourceDepth: number;
      diameter: ParamValue;
      depth: ParamValue;
      parameterBinding?: true;
    }
  | {
      kind: 'resize-imported-counterbore';
      faceHash: number;
      faceReference?: FaceTopologyReferenceV5;
      sourceOpeningPoint: Vector3;
      /** Unit direction from the opening toward the blind floor. */
      sourceAxisDirection: Vector3;
      sourceBoreDiameter: number;
      sourceCounterboreDiameter: number;
      sourceCounterboreDepth: number;
      sourceTotalDepth: number;
      sourceEntryChamfered: boolean;
      boreDiameter: ParamValue;
      counterboreDiameter: ParamValue;
      counterboreDepth: ParamValue;
      parameterBinding?: true;
    }
  | {
      kind: 'resize-imported-countersink';
      faceHash: number;
      faceReference?: FaceTopologyReferenceV5;
      sourceOpeningPoint: Vector3;
      /** Unit direction from the opening toward the blind floor. */
      sourceAxisDirection: Vector3;
      sourceBoreDiameter: number;
      sourceSinkDiameter: number;
      /** Full included angle, in radians, matching the recognition proof. */
      sourceAngleRadians: number;
      sourceCountersinkDepth: number;
      sourceTotalDepth: number;
      boreDiameter: ParamValue;
      sinkDiameter: ParamValue;
      angleRadians: ParamValue;
      parameterBinding?: true;
    }
  | {
      kind: 'remove-face-feature';
      faceHash: number;
      faceReference?: FaceTopologyReferenceV5;
      sourceSurfaceType: string;
      sourceArea: number;
      sourceCenter: Vector3;
      sourceDiameter?: number;
      sourceAxisStart?: Vector3;
      sourceAxisEnd?: Vector3;
    }
  | {
      /**
       * Delete several faces of one body together and heal the gap the way
       * Remus's `defeature` does: the faces around them extend until they
       * close again. Selecting every wall of an opening closes the opening.
       * The face fields name the first face, as every direct edit names one;
       * `additionalFaces` are the rest, each pinned the same way.
       */
      kind: 'remove-faces';
      faceHash: number;
      faceReference?: FaceTopologyReferenceV5;
      sourceSurfaceType: string;
      sourceArea: number;
      sourceCenter: Vector3;
      /** The other faces removed with the first; at least one. */
      additionalFaces: RemovedFaceSnapshot[];
    }
  | {
      /**
       * Push or pull several planar faces of one body together, by one
       * signed distance along each face's own outward normal. The faces may
       * lie on parallel planes at different heights (a stepped top) and may
       * face different directions, meeting at edges or apart (a pocket's
       * walls, a boss's sides); no two may face opposite ways. Faces on one
       * plane move in one Remus `moveFaces` group; a set that spans several
       * planes moves as a chain of such groups, one per plane. The face fields name the
       * first face, as every direct edit names one; `additionalFaces` are the
       * rest, each pinned the same way. A separate kind from `offset-face`
       * so an older build refuses it instead of moving only the first face.
       */
      kind: 'offset-faces';
      /** Absent on saved edits that use the historical rim rules. */
      ambiguousRim?: OffsetRimPolicy;
      faceHash: number;
      faceReference?: FaceTopologyReferenceV5;
      sourceSurfaceType: 'plane';
      sourceArea: number;
      sourceCenter: Vector3;
      /** The first face's outward unit normal when picked. */
      sourceNormal: Vector3;
      /** Signed distance along each face's normal; positive adds material. */
      offset: ParamValue;
      /** The other faces moved with the first; at least one. */
      additionalFaces: OffsetFaceSnapshot[];
    }
  | {
      kind: 'offset-face';
      /** Absent on saved edits that use the historical rim rules. */
      ambiguousRim?: OffsetRimPolicy;
      faceHash: number;
      faceReference?: FaceTopologyReferenceV5;
      sourceSurfaceType: 'plane';
      sourceArea: number;
      sourceCenter: Vector3;
      /** Outward unit normal the offset moves along. */
      sourceNormal: Vector3;
      /** Signed distance along sourceNormal; positive adds material. */
      offset: ParamValue;
    }
  | {
      kind: 'set-face-distance';
      faceHash: number;
      faceReference?: FaceTopologyReferenceV5;
      oppositeFaceHash: number;
      oppositeFaceReference?: FaceTopologyReferenceV5;
      /** Exact perpendicular separation recorded when the binding is made. */
      sourceDistance: number;
      /** The checkpointed changed-value proof fixes which face group moves. */
      moveMode: FaceDistanceMoveMode;
      distance: ParamValue;
      /** Auto-parameterization may deliberately begin as an exact no-op. */
      parameterBinding?: true;
    }
  | {
      kind: 'resize-cylindrical-face';
      faceHash: number;
      faceReference?: FaceTopologyReferenceV5;
      sourceRadius: number;
      sourceAxisStart: Vector3;
      sourceAxisEnd: Vector3;
      /** Whether the wall faces material inward (hole) or outward (boss). */
      concavity: 'hole' | 'boss';
      radius: ParamValue;
    }
  | {
      kind: 'resize-blend';
      faceHash: number;
      faceReference?: FaceTopologyReferenceV5;
      /** Exact analytic carrier recorded when the edit was authored. */
      surfaceClass: 'torus' | 'cylinder';
      recordedRadius: number;
      /** Torus centre or a point on the cylinder axis. */
      recordedCenter: Vector3;
      /** Unoriented unit carrier axis. */
      recordedAxis: Vector3;
      /** Zero removes the analytic blend band and restores its sharp edge. */
      newRadius: ParamValue;
      /**
       * An auto-parameterization binding may start at the recorded radius.
       * The exact adapter still re-proves the seed and complete region, then
       * leaves the source solid unchanged until the parameter moves.
       */
      parameterBinding?: true;
    }
  | {
      /**
       * Remove every analytic blend band the body carried when the edit was
       * authored, restoring each sharp edge. The face fields name one of the
       * bands (the seed, resolved like any other direct edit); the rest are
       * found by their exact carriers rather than face hashes, because
       * removing one band changes its neighbours' boundaries while every
       * other carrier stays put.
       */
      kind: 'remove-blends';
      faceHash: number;
      faceReference?: FaceTopologyReferenceV5;
      /** Every band to remove, the seed's carrier included. */
      blends: RecordedBlendCarrier[];
    }
  | {
      /**
       * Delete, or change one dimension of, the feature Remus's feature
       * model reads at the picked face (`featureAt`, then `editFeature`):
       * a fillet or chamfer, a hole, counterbore or countersink, a boss, a
       * pocket, a through slot or a pad. The kernel reads the feature again
       * from the rebuilt body and refuses the edit (`feature:stale`) when
       * that reading no longer matches `expect`, so a rebuild that drifted
       * never edits a different feature.
       */
      kind: 'edit-feature';
      faceHash: number;
      faceReference?: FaceTopologyReferenceV5;
      /** The feature as read when the edit was made, in document units. */
      expect: ImportedFeatureExpectation;
      edit: ImportedFeatureEdit;
    };

/** Feature kinds Remus's feature model reads (`featureAt`'s `kind`). */
export type ImportedFeatureKind =
  | 'fillet'
  | 'chamfer'
  | 'through_hole'
  | 'blind_hole'
  | 'counterbore'
  | 'countersink'
  | 'boss'
  | 'pocket'
  | 'through_slot'
  | 'pad'
  | 'faces';

/** Dimensions the feature model reports, every one a length. */
export type ImportedFeatureParameterName =
  | 'radius'
  | 'distance'
  | 'depth'
  | 'height'
  | 'width'
  | 'length'
  | 'stage_radius'
  | 'stage_depth';

/** One dimension's value, naming a stepped hole's stage where it has one. */
export interface ImportedFeatureParameterValue {
  name: ImportedFeatureParameterName;
  /** Index of a stepped hole's stage, for `stage_radius` and `stage_depth`. */
  stage?: number;
  value: number;
}

/** What an `edit-feature` edit expects the picked face to read as. */
export interface ImportedFeatureExpectation {
  featureKind: ImportedFeatureKind;
  parameters: ImportedFeatureParameterValue[];
}

/** One dimension of a feature reading, with whether it can be changed. */
export interface ImportedFeatureDimension extends ImportedFeatureParameterValue {
  editable: boolean;
  /** Why the dimension cannot be changed, when it cannot. */
  reason?: string;
}

/**
 * The feature Remus's feature model reads at one face of an imported body
 * (display only; never stored). Dimensions are in document units.
 */
export type ImportedFeatureReading =
  | {
      kind: 'read';
      featureKind: ImportedFeatureKind;
      /** Faces the feature spans, the picked one included. */
      faceCount: number;
      parameters: ImportedFeatureDimension[];
      deletable: boolean;
      notDeletableReason?: string;
      /**
       * `exact`, or `approximate` when a fillet band was read within a
       * bound (a fitted NURBS band from another CAD system).
       */
      quality:
        | { kind: 'exact' }
        | {
            kind: 'approximate';
            maxDeviation: number;
            tier: 'recognized' | 'approximate';
          };
      /** The feature's own volume, in document units cubed. */
      volume: number;
      /**
       * For a `faces` reading: why each recognizer declined the face (the
       * kernel's own sentences), so the panel can say why it is no named
       * feature.
       */
      declines?: {
        recognizer: 'blend' | 'axial' | 'prismatic';
        reason: string;
      }[];
      /** What an `edit-feature` made against this reading expects. */
      expect: ImportedFeatureExpectation;
    }
  | {
      kind: 'unavailable';
      message: string;
      /** The kernel's refusal code, when the kernel refused the reading. */
      kernelCode?: string;
    };

/** What an `edit-feature` edit does to the feature. */
export type ImportedFeatureEdit =
  | { kind: 'delete' }
  | {
      kind: 'set-parameter';
      parameter: ImportedFeatureParameterName;
      stage?: number;
      value: ParamValue;
    };

/** One face a `remove-faces` edit deletes, pinned as it was when picked. */
export interface RemovedFaceSnapshot {
  faceHash: number;
  faceReference?: FaceTopologyReferenceV5;
  sourceSurfaceType: string;
  sourceArea: number;
  sourceCenter: Vector3;
}

/** One face an `offset-faces` edit moves, pinned as it was when picked. */
export interface OffsetFaceSnapshot extends RemovedFaceSnapshot {
  sourceSurfaceType: 'plane';
  /**
   * Its own outward unit normal when picked, which it moves along. It may
   * point another way than the other faces' normals, but a set with two
   * faces pointing opposite ways is refused.
   */
  sourceNormal: Vector3;
}

/** Exact analytic carrier of one blend band, as `resize-blend` records it. */
export interface RecordedBlendCarrier {
  surfaceClass: 'torus' | 'cylinder';
  radius: number;
  /** Torus centre or a point on the cylinder axis. */
  center: Vector3;
  /** Unoriented unit carrier axis. */
  axis: Vector3;
}

export interface BaseNode {
  id: EntityId;
  parentId: EntityId | null;
  revisionId: RevisionId | null;
  name: string;
  metadata?: Record<string, string | number | boolean>;
}

/** Replay-compatible metadata keys used by feature suppression. */
export const FEATURE_SUPPRESSED_METADATA_KEY = 'suppressed' as const;
export const FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY =
  'rollbackSuppressed' as const;

/** Replay-compatible metadata keys for per-body display appearance. */
export const BODY_COLOR_METADATA_KEY = 'color' as const;
export const BODY_OPACITY_METADATA_KEY = 'opacity' as const;

export function isFeatureManuallySuppressed(
  node: Pick<BaseNode, 'metadata'>
): boolean {
  return node.metadata?.[FEATURE_SUPPRESSED_METADATA_KEY] === true;
}

export function isFeatureRollbackSuppressed(
  node: Pick<BaseNode, 'metadata'>
): boolean {
  return node.metadata?.[FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY] === true;
}

/** Effective build state: either an individual toggle or the rollback marker. */
export function isFeatureSuppressed(node: Pick<BaseNode, 'metadata'>): boolean {
  return isFeatureManuallySuppressed(node) || isFeatureRollbackSuppressed(node);
}

/**
 * The warning the exact rebuild records for a suppressed feature instead of
 * running it. Here rather than in the adapter so a reader that holds only the
 * saved `warnings` (a reopened project whose geometry was reused, with no
 * typed record) can still tell the intentional skip from a failure (#2248).
 */
export function suppressedFeatureMessage(feature: Pick<BaseNode, 'name'>) {
  return `Feature "${feature.name}": Suppressed; skipped during exact rebuild.`;
}

export interface ProjectNode extends BaseNode {
  kind: 'project';
  projectId: ProjectId;
  units: UnitSystem;
  activePartId: EntityId;
}

export interface AssemblyNode extends BaseNode {
  kind: 'assembly';
  childIds: EntityId[];
}

export interface PartNode extends BaseNode {
  kind: 'part';
  childIds: EntityId[];
}

/**
 * A named model parameter. `expression` may reference other parameters;
 * `value` caches the last successful evaluation for display, but consumers
 * always re-evaluate the full scope when rebuilding geometry.
 */
export interface ParameterNode extends BaseNode {
  kind: 'parameter';
  parameterId: ParameterId;
  /** A 0/1 on/off control. Bound bodies are omitted from display and exports
   * while off; their geometry and downstream feature history remain intact.
   * An empty list is a general boolean parameter usable in expressions. */
  toggle?: { bodyIds: BodyId[] };
  expression: string;
  value: number;
  /**
   * F05 (schema v21): what the parameter measures. A length or angle enters
   * expressions with that dimension, so `width + 5 mm` evaluates and a length
   * in an angle field is refused; a number is unit-free (counts, ratios).
   * Absent is the legacy unitless parameter: dimensionless everywhere, as in
   * every document before v21, and never retyped without the owner's say.
   * (Named `quantity` because `kind` is the node discriminator.)
   */
  quantity?: ParameterKind;
  /**
   * Offered in Tweak mode and through a share link. Absent means the row has
   * not been curated. A wholly uncurated model exposes every parameter for
   * backwards compatibility; the first eye-toggle materializes that effective
   * state before changing one row. See `listExposedParameters` in
   * document-core, which also interprets legacy partially-curated documents.
   */
  exposed?: boolean;
  /**
   * What this parameter means, for whoever meets the model through Tweak mode
   * or a share link and never sees the feature that consumes it. Absent or
   * blank simply shows nothing: a name like `wall_thickness` often needs no
   * gloss, and an empty line under every row would be worse than none.
   */
  description?: string;
}

/**
 * An orthonormal right-handed frame (xAxis × yAxis = zAxis) positioning a
 * sketch plane in model space. Axes are unit vectors; `zAxis` is the plane
 * normal profiles extrude along.
 */
export interface SketchPlaneFrame {
  origin: Vector3;
  xAxis: Vector3;
  yAxis: Vector3;
  zAxis: Vector3;
}

/**
 * Where a sketch plane lives. `canonical` is the classic principal plane +
 * normal offset. `frame` is an arbitrary placed plane. `face` records that the
 * plane was taken from a body face. Schema-v5 `faceReference` lineage is
 * authoritative for exact rebuilds: the frame is re-derived from the evolved
 * planar face at the sketch's history position and fails closed if that face
 * is deleted, ambiguous, or non-planar. The embedded frame remains only for
 * schema-v4 migration and diagnostics; it is never a fallback for a v5 ref.
 */
export type SketchPlaneRef =
  | DatumPlaneRef
  | {
      type: 'canonical';
      plane: PlaneId;
      offset: ParamValue;
      /**
       * Schema v16: which basis the plane's stored coordinates were drawn
       * against. Absent is revision 1, the bases every sketch written before this field
       * resolves to; 2 turns the XZ plane to face the Front view (u = +X,
       * v = +Z, normal -Y) so a sketch entered on it reads +u right and +v up
       * instead of mirrored behind the model. XY and YZ are the same in both
       * revisions, so only XZ refs carry it.
       *
       * Like {@link SketchPlaneRef.sourceCentroid}, this is a marker rather
       * than a preference: rewriting an existing sketch's basis would move
       * its geometry and flip its extrudes, so new sketches take revision 2
       * and saved ones keep what they were drawn against.
       */
      basisRevision?: CanonicalPlaneBasisRevision;
    }
  | { type: 'frame'; frame: SketchPlaneFrame }
  | {
      type: 'face';
      bodyId: BodyId;
      faceHash: number;
      faceReference?: FaceTopologyReferenceV5;
      sourceArea: number;
      sourceCenter: Vector3;
      /**
       * The face's area centroid when the sketch was placed, and the marker
       * that says WHERE its origin sits: present means the rebuild anchors the
       * frame on the evolved face's area centroid, absent means it anchors on
       * the vertex mean {@link SketchPlaneRef.sourceCenter} the way every
       * sketch written before the centroid existed already resolves.
       *
       * The distinction is load-bearing rather than historical. The two points
       * differ by a whole radius on a round face, and the origin is what the
       * sketch's stored coordinates are measured from, so re-anchoring an
       * existing sketch would move its geometry. New sketches take the
       * centroid; documents already saved keep what they were drawn against.
       */
      sourceCentroid?: Vector3;
      sourceNormal: Vector3;
      frame: SketchPlaneFrame;
    };

/** A canonical plane (optionally offset), as a datum source. */
export type CanonicalPlaneSource = Extract<
  SketchPlaneRef,
  { type: 'canonical' }
>;

/**
 * A qualified exact planar face, as a datum source: lineage and the
 * area-centroid anchor are both required, so the datum's origin never
 * depends on the legacy vertex-mean marker.
 */
export type FacePlaneSource = Extract<SketchPlaneRef, { type: 'face' }> & {
  faceReference: FaceTopologyReferenceV5;
  sourceCentroid: Vector3;
};

/**
 * F01 (schema v29): the face a `to-face` extrude reaches, in the same
 * lineage-qualified shape an R01 datum's face source uses, so one pick, one
 * resolver and one re-pick repair serve both.
 */
export type ExtrudeToFaceTarget = FacePlaneSource;

/**
 * F01 (schema v131): a curved face an extrude reaches, named by verified
 * lineage like a wrap's face: a cylinder, cone, sphere or torus face. The
 * extrusion ends on its surface, from outside or from inside, re-found at the feature's
 * history position on every rebuild. `sourceCentroid` is the pick-time
 * snapshot the editor reads before a build; the build never uses it.
 */
export interface ExtrudeToSurfaceTarget {
  type: 'surface';
  bodyId: BodyId;
  faceReference: FaceTopologyReferenceV5;
  sourceCentroid: Vector3;
}

/**
 * F01 (schema v172): the plane an extrude starts at instead of its sketch
 * plane: an R01 datum plane by reference, or a planar face named by verified
 * lineage (the to-face target's shape). It must be parallel to the sketch;
 * each rebuild re-finds it at the extrude's history position.
 */
export type ExtrudeStartPlane = DatumPlaneRef | ExtrudeToFaceTarget;

/**
 * Schema v99: a principal plane of a coordinate system, as a datum source.
 * XY keeps the system's X as u and Y as v (normal Z); YZ takes Y and Z
 * (normal X); ZX takes Z and X (normal Y). Its origin is the system's.
 */
export interface CsysPlaneSource {
  type: 'datum-csys';
  datumFeatureId: FeatureId;
  plane: CsysPlaneName;
}

export type DatumPlaneSource =
  CanonicalPlaneSource | DatumPlaneRef | FacePlaneSource | CsysPlaneSource;

/**
 * Schema v25: a model vertex, named as one end of an open edge whose
 * schema-v5 lineage the exact build re-finds at the datum's history position.
 * `end` 0 is the end whose quantized (ADR-011) coordinates sort first by x,
 * then y, then z, which both kernels read identically; the vertex's exact
 * position is then taken from the resolved edge. A deleted, ambiguous or
 * closed edge refuses by name. No vertex is guessed by proximity.
 */
export interface EdgeVertexPointSource {
  type: 'edge-vertex';
  bodyId: BodyId;
  edgeReference: EdgeTopologyReferenceV5;
  end: 0 | 1;
}

/**
 * Schema v25: a point a datum plane passes through: expression-capable world
 * coordinates in document units, or a model vertex by reference.
 */
export type DatumPointSource =
  | { type: 'point'; point: ParametricVector3 }
  | EdgeVertexPointSource
  /** Schema v99: an earlier datum point, by reference. */
  | DatumPointRef;

export type DatumPlaneDefinition =
  | {
      kind: 'offset';
      source: DatumPlaneSource;
      /** Signed distance along the source normal; zero is the source. */
      offset: ParamValue;
      /** Flips the result's normal (and v) without moving it. */
      reverseNormal?: boolean;
    }
  | {
      kind: 'midplane';
      /** Ordered roles A and B; the result keeps A's frame. */
      sources: [DatumPlaneSource, DatumPlaneSource];
      reverseNormal?: boolean;
    }
  | {
      /**
       * Schema v25: the plane through three points. The origin is the first
       * point, u points at the second, and the normal follows the right-hand
       * rule (first → second → third). Coincident or collinear points are
       * refused; no plane is guessed.
       */
      kind: 'three-point';
      points: [DatumPointSource, DatumPointSource, DatumPointSource];
      reverseNormal?: boolean;
    }
  | {
      /**
       * Schema v25: the plane parallel to `source` through `point`, keeping
       * the source's axes. A point on the source gives the source itself.
       */
      kind: 'parallel-point';
      source: DatumPlaneSource;
      point: DatumPointSource;
      reverseNormal?: boolean;
    }
  | {
      /**
       * Schema v108: the plane square to an edge. Its normal is the edge's
       * tangent, in the sense from the edge's end 0 toward its end 1.
       *
       * - `at: { fraction }` places it on the edge (a curve or a line) at
       *   that fraction from end 0: of the length for a line or arc, of the
       *   parameter span for any other curve. The plane's u runs toward the
       *   centre of an arc and is canonical otherwise.
       * - `at: { point }` passes it through a point; the edge must then be
       *   straight, its direction the normal.
       */
      kind: 'normal-to-edge';
      edge: DatumAxisEdgeSource;
      at: DatumEdgePosition;
      reverseNormal?: boolean;
    }
  | {
      /**
       * Schema v108: the plane through a straight edge, turned `angleDeg`
       * about it (right hand about end 0 → end 1) from the plane through the
       * edge parallel to `reference`. The edge must be parallel to the
       * reference plane. Its origin is the edge's end 0 and its u the edge.
       */
      kind: 'edge-angle';
      edge: DatumAxisEdgeSource;
      reference: DatumPlaneSource;
      angleDeg: ParamValue;
      reverseNormal?: boolean;
    };

/** Schema v108: where on (or through) an edge a datum is placed. */
export type DatumEdgePosition =
  { fraction: ParamValue } | { point: DatumPointSource };

/**
 * Schema v28: a straight model edge, by its schema-v5 lineage, that a datum
 * axis runs along. The axis runs from the edge's end 0 to its end 1 (the
 * same quantized end order an `edge-vertex` uses), so neither kernel's edge
 * orientation decides its direction.
 */
export interface DatumAxisEdgeSource {
  type: 'edge';
  bodyId: BodyId;
  edgeReference: EdgeTopologyReferenceV5;
}

/**
 * Schema v28: a cylindrical or conical model face, by its schema-v5 lineage,
 * whose axis a datum axis follows.
 */
export interface DatumAxisFaceSource {
  type: 'face';
  bodyId: BodyId;
  faceReference: FaceTopologyReferenceV5;
}

/**
 * Schema v28: how a datum axis is built. Each is refused by name rather than
 * guessed when it has no single line: coincident points, an edge that is not
 * straight, a face that is not a cylinder or cone, parallel planes.
 * `reverseDirection` turns the axis end for end without moving it, which
 * reverses the sense of every angle measured about it.
 */
export type DatumAxisDefinition =
  | {
      /** From the first point toward the second; the origin is the first. */
      kind: 'two-point';
      points: [DatumPointSource, DatumPointSource];
      reverseDirection?: boolean;
    }
  | {
      /** Along a straight edge, from its end 0 toward its end 1. */
      kind: 'edge';
      source: DatumAxisEdgeSource;
      reverseDirection?: boolean;
    }
  | {
      /**
       * The axis of a cylindrical or conical face. A surface axis has no
       * preferred sense of its own, so the direction is canonical (its first
       * component beyond the direction quantum is positive) and kernel-neutral.
       */
      kind: 'cylinder';
      source: DatumAxisFaceSource;
      reverseDirection?: boolean;
    }
  | {
      /**
       * Where two planes meet, along A's normal × B's normal. The origin is
       * the point of the line nearest A's origin. Parallel planes have no
       * intersection line and are refused.
       */
      kind: 'plane-intersection';
      sources: [DatumPlaneSource, DatumPlaneSource];
      reverseDirection?: boolean;
    }
  | {
      /**
       * Schema v99: one of an earlier coordinate system's axes, through its
       * origin along its X, Y or Z.
       */
      kind: 'csys-axis';
      csys: DatumCsysRef;
      axis: CsysAxisName;
      reverseDirection?: boolean;
    }
  | {
      /**
       * Schema v108: the axis square to a face where a point drops onto it.
       * The point is carried to the nearest point of the face's surface;
       * the axis starts there and runs along the face's outward normal. A
       * point whose foot falls off the face, or at a point with no normal
       * (a cone's apex), is refused.
       */
      kind: 'face-normal';
      source: DatumAxisFaceSource;
      point: DatumPointSource;
      reverseDirection?: boolean;
    };

/**
 * Schema v99: how a datum point is placed. Each is refused by name rather
 * than guessed when it has no single position: an edge that is not straight
 * (midpoint) or not circular (centre), an axis parallel to the plane it
 * should pierce, a source missing at the point's history position.
 */
export type DatumPointDefinition =
  | {
      /**
       * At `offset` (world X, Y, Z in document units, expressions allowed)
       * from a point source: typed coordinates, a model vertex or an earlier
       * datum point. A zero offset is the source itself.
       */
      kind: 'offset';
      from: DatumPointSource;
      offset: ParametricVector3;
    }
  | {
      /** Halfway along a straight edge, by its schema-v5 lineage. */
      kind: 'edge-midpoint';
      source: DatumAxisEdgeSource;
    }
  | {
      /** The centre of a circular edge (an arc or a whole circle). */
      kind: 'arc-center';
      source: DatumAxisEdgeSource;
    }
  | {
      /** Where an earlier datum axis pierces a plane source. */
      kind: 'axis-plane';
      axis: DatumAxisRef;
      plane: DatumPlaneSource;
    };

/**
 * Schema v99: how a coordinate system is placed. Every one is right-handed
 * and orthonormal; degenerate inputs (coincident or collinear points) are
 * refused by name, never repaired.
 */
export type DatumCsysDefinition =
  | {
      /**
       * Origin at the first point, X toward the second, Y in the plane of
       * the three, on the third's side; Z = X × Y.
       */
      kind: 'three-point';
      points: [DatumPointSource, DatumPointSource, DatumPointSource];
    }
  | {
      /**
       * A plane source's own frame (u as X, v as Y, normal as Z), with its
       * origin moved to `origin`'s foot on the plane when one is given.
       */
      kind: 'plane';
      source: DatumPlaneSource;
      origin?: DatumPointSource;
    }
  | {
      /**
       * At a point, turned from the world axes by `rotationDeg`: about world
       * X first, then world Y, then world Z (right-handed, degrees).
       */
      kind: 'placement';
      origin: DatumPointSource;
      rotationDeg: ParametricVector3;
    };

/** The point sources a datum point definition reads, in role order. */
export function datumPointDefinitionPointSources(
  definition: DatumPointDefinition
): DatumPointSource[] {
  return definition.kind === 'offset' ? [definition.from] : [];
}

/** The plane sources a datum point definition reads, in role order. */
export function datumPointDefinitionPlaneSources(
  definition: DatumPointDefinition
): DatumPlaneSource[] {
  return definition.kind === 'axis-plane' ? [definition.plane] : [];
}

/** The point sources a coordinate system definition reads, in role order. */
export function datumCsysPointSources(
  definition: DatumCsysDefinition
): DatumPointSource[] {
  switch (definition.kind) {
    case 'three-point':
      return [...definition.points];
    case 'plane':
      return definition.origin ? [definition.origin] : [];
    case 'placement':
      return [definition.origin];
  }
}

/** The plane sources a coordinate system definition reads, in role order. */
export function datumCsysPlaneSources(
  definition: DatumCsysDefinition
): DatumPlaneSource[] {
  return definition.kind === 'plane' ? [definition.source] : [];
}

/** The bodies whose topology a datum point reads directly. */
export function datumPointSourceBodyIds(
  definition: DatumPointDefinition
): BodyId[] {
  const bodies = new Set<BodyId>();
  if (definition.kind === 'edge-midpoint' || definition.kind === 'arc-center')
    bodies.add(definition.source.bodyId);
  for (const point of datumPointDefinitionPointSources(definition))
    if (point.type === 'edge-vertex') bodies.add(point.bodyId);
  for (const source of datumPointDefinitionPlaneSources(definition))
    if (source.type === 'face') bodies.add(source.bodyId);
  return [...bodies];
}

/** The bodies whose topology a coordinate system reads directly. */
export function datumCsysSourceBodyIds(
  definition: DatumCsysDefinition
): BodyId[] {
  const bodies = new Set<BodyId>();
  for (const point of datumCsysPointSources(definition))
    if (point.type === 'edge-vertex') bodies.add(point.bodyId);
  for (const source of datumCsysPlaneSources(definition))
    if (source.type === 'face') bodies.add(source.bodyId);
  return [...bodies];
}

/** The plane sources a datum axis definition reads, in role order. */
export function datumAxisPlaneSources(
  definition: DatumAxisDefinition
): DatumPlaneSource[] {
  return definition.kind === 'plane-intersection'
    ? [...definition.sources]
    : [];
}

/** The point sources a datum axis definition reads, in role order. */
export function datumAxisPointSources(
  definition: DatumAxisDefinition
): DatumPointSource[] {
  if (definition.kind === 'face-normal') return [definition.point];
  return definition.kind === 'two-point' ? [...definition.points] : [];
}

/** The bodies whose topology a datum axis reads, like {@link datumSourceBodyIds}. */
export function datumAxisSourceBodyIds(
  definition: DatumAxisDefinition
): BodyId[] {
  const bodies = new Set<BodyId>();
  if (
    definition.kind === 'edge' ||
    definition.kind === 'cylinder' ||
    definition.kind === 'face-normal'
  )
    bodies.add(definition.source.bodyId);
  for (const source of datumAxisPlaneSources(definition))
    if (source.type === 'face') bodies.add(source.bodyId);
  for (const point of datumAxisPointSources(definition))
    if (point.type === 'edge-vertex') bodies.add(point.bodyId);
  return [...bodies];
}

/**
 * Every datum axis a feature turns about: a revolve's or circular pattern's
 * `axisRef` and a Move's `axisRotation`. Suppressed features count; their
 * references are still live.
 */
/**
 * Every coordinate system a feature's data reads: a datum axis or plane
 * built on one, and a Move aligned by them. Suppressed features count.
 */
export function featureDatumCsysRefs(data: FeatureData): FeatureId[] {
  const ids: FeatureId[] = [];
  const planes = (sources: readonly DatumPlaneSource[]) => {
    for (const source of sources)
      if (source.type === 'datum-csys') ids.push(source.datumFeatureId);
  };
  switch (data.featureKind) {
    case 'datum-plane':
      planes(datumPlaneSources(data.definition));
      break;
    case 'datum-axis':
      if (data.definition.kind === 'csys-axis')
        ids.push(data.definition.csys.datumFeatureId);
      planes(datumAxisPlaneSources(data.definition));
      break;
    case 'datum-point':
      planes(datumPointDefinitionPlaneSources(data.definition));
      break;
    case 'datum-csys':
      planes(datumCsysPlaneSources(data.definition));
      break;
    case 'transform':
      if (data.csysAlign) {
        if (data.csysAlign.from) ids.push(data.csysAlign.from.datumFeatureId);
        ids.push(data.csysAlign.to.datumFeatureId);
      }
      break;
    default:
      break;
  }
  return ids;
}

/**
 * Every datum point a feature's data reads, by reference. Suppressed
 * features count.
 */
export function featureDatumPointRefs(data: FeatureData): FeatureId[] {
  let points: DatumPointSource[];
  switch (data.featureKind) {
    case 'datum-plane':
      points = datumPointSources(data.definition);
      break;
    case 'datum-axis':
      points = datumAxisPointSources(data.definition);
      break;
    case 'datum-point':
      points = datumPointDefinitionPointSources(data.definition);
      break;
    case 'datum-csys':
      points = datumCsysPointSources(data.definition);
      break;
    case 'transform':
      // M10 (schema v168): a reference Align between two datum points.
      points =
        data.referenceAlign?.kind === 'point'
          ? [data.referenceAlign.moving, data.referenceAlign.target]
          : [];
      break;
    default:
      points = [];
  }
  return points.flatMap((point) =>
    point.type === 'datum-point' ? [point.datumFeatureId] : []
  );
}

/**
 * M10 (schema v168): the datum planes a Move's reference Align reads, and
 * (F01, schema v172) the datum plane an extrude starts at. Every other
 * feature names its datum planes through its own plane sources, which the
 * callers walk kind by kind. Suppressed features count.
 */
export function featureDatumPlaneRefs(data: FeatureData): FeatureId[] {
  if (data.featureKind === 'extrude') {
    return data.startPlane?.type === 'datum'
      ? [data.startPlane.datumFeatureId]
      : [];
  }
  return data.featureKind === 'transform' &&
    data.referenceAlign?.kind === 'plane'
    ? [
        data.referenceAlign.moving.datumFeatureId,
        data.referenceAlign.target.datumFeatureId
      ]
    : [];
}

export function featureDatumAxisRefs(data: FeatureData): DatumAxisRef[] {
  switch (data.featureKind) {
    case 'revolve':
    case 'pattern':
      return data.axisRef ? [data.axisRef] : [];
    case 'transform': {
      const refs = data.axisRotation ? [data.axisRotation.axis] : [];
      // M10 (schema v168): a reference Align between two datum axes.
      if (data.referenceAlign?.kind === 'axis')
        refs.push(data.referenceAlign.moving, data.referenceAlign.target);
      return refs;
    }
    case 'datum-point':
      return data.definition.kind === 'axis-plane'
        ? [data.definition.axis]
        : [];
    default:
      return [];
  }
}

/** The plane sources a datum definition reads, in role order. */
export function datumPlaneSources(
  definition: DatumPlaneDefinition
): DatumPlaneSource[] {
  switch (definition.kind) {
    case 'offset':
    case 'parallel-point':
      return [definition.source];
    case 'midplane':
      return [...definition.sources];
    case 'edge-angle':
      return [definition.reference];
    case 'three-point':
    case 'normal-to-edge':
      return [];
  }
}

/** The point sources a datum definition reads, in role order. */
export function datumPointSources(
  definition: DatumPlaneDefinition
): DatumPointSource[] {
  switch (definition.kind) {
    case 'three-point':
      return [...definition.points];
    case 'parallel-point':
      return [definition.point];
    case 'normal-to-edge':
      return 'point' in definition.at ? [definition.at.point] : [];
    default:
      return [];
  }
}

/** Schema v108: the edge a datum plane definition reads, if any. */
export function datumPlaneEdgeSource(
  definition: DatumPlaneDefinition
): DatumAxisEdgeSource | undefined {
  return definition.kind === 'normal-to-edge' ||
    definition.kind === 'edge-angle'
    ? definition.edge
    : undefined;
}

/**
 * The bodies whose topology a datum reads: face sources and vertex sources.
 * A datum resolving through one of these consumes its identity just as a
 * face-attached sketch does.
 */
export function datumSourceBodyIds(definition: DatumPlaneDefinition): BodyId[] {
  const bodies = new Set<BodyId>();
  for (const source of datumPlaneSources(definition))
    if (source.type === 'face') bodies.add(source.bodyId);
  for (const point of datumPointSources(definition))
    if (point.type === 'edge-vertex') bodies.add(point.bodyId);
  const edge = datumPlaneEdgeSource(definition);
  if (edge) bodies.add(edge.bodyId);
  return [...bodies];
}

export interface SketchNode extends BaseNode {
  kind: 'sketch';
  sketchId: SketchId;
  planeRef: SketchPlaneRef;
  /** @deprecated Schema v3 field; superseded by `planeRef`. Kept so legacy documents parse. */
  plane?: PlaneId;
  /** @deprecated Schema v3 field; superseded by `planeRef`. Kept so legacy documents parse. */
  offset?: ParamValue;
  objectIds: EntityId[];
  /**
   * Persisted design intent between this sketch's objects, solved by the
   * kernel's GCS. Schema v9, additive: absent means no constraints, so every
   * earlier document replays untouched.
   */
  constraints?: SketchConstraint[];
  /**
   * Plane-local offsets for driving-dimension labels. The offset is relative
   * to the derived geometric anchor, so parameter edits move the label with
   * its dimension while preserving the user's decluttering choice.
   *
   * The map is string-keyed presentation state shared by S01 driving rows
   * (keyed by `constraintId`) and S02 reference rows (keyed by
   * `annotationId`). Callers must use an explicit {@link SketchDimensionIdentity};
   * a bare string must never be resolved by searching both arrays.
   */
  dimensionLabelPositions?: Record<string, SketchDimensionLabelPosition>;
  /**
   * Saved reference (driven) dimensions. Schema v15, additive: absent means
   * no reference dimensions, so every earlier document replays untouched and
   * a document without reference dimensions serializes byte-identically.
   *
   * A reference row owns an `annotationId`, stores only target identity, and
   * derives its measured value from current sketch geometry. It never enters
   * GCS, never changes a `SketchObjectData` field, and never becomes a
   * constraint through a click or a label drag.
   */
  referenceDimensions?: SketchReferenceDimension[];
  /**
   * S04 composite identity (schema v26, additive): rectangles and polygons
   * drawn as lines, each named as one object. Absent means none, so every
   * earlier document replays untouched; a legacy `rectangle` or `polygon`
   * object is never rewritten into one.
   */
  composites?: SketchComposite[];
  /** Explicit legacy-to-line conversion witnesses and versioned aliases. */
  promotions?: SketchPromotion[];
}

/** S07 (v164): which way two tangent curves touch. */
export type SketchTangentSide = 'external' | 'internal';

export interface SketchDimensionLabelPosition {
  x: number;
  y: number;
}

/**
 * Which point of a sketch object a constraint grabs. Lines expose `start`
 * (x1, y1) and `end` (x2, y2); circles expose `center`; arcs expose `center`
 * plus their sweep's `start` and `end`.
 */
export interface SketchPointRef {
  objectId: EntityId;
  point: 'start' | 'end' | 'center';
}

/**
 * v1 constraints attach to `line`, `arc`, and `circle` objects only.
 * Rectangles, polygons, and text are single parametric nodes without point
 * identity; decomposing them into constrainable point graphs would rewrite
 * `SketchObjectData` (and the persisted region fingerprints derived from it),
 * which this additive slice deliberately avoids.
 *
 * Dimensional values are `ParamValue`s like every other sketch dimension, so
 * a driving dimension can be an expression over named parameters.
 */
export type SketchConstraintData =
  | { constraintKind: 'coincident'; a: SketchPointRef; b: SketchPointRef }
  | { constraintKind: 'horizontal'; objectId: EntityId }
  | { constraintKind: 'vertical'; objectId: EntityId }
  | { constraintKind: 'parallel'; a: EntityId; b: EntityId }
  | { constraintKind: 'perpendicular'; a: EntityId; b: EntityId }
  /** Equal length (two lines) or equal radius (two circles/arcs). */
  | { constraintKind: 'equal'; a: EntityId; b: EntityId }
  /**
   * One line tangent to one circle or arc, in either order.
   *
   * The circle form is point-free: the kernel's `tangentLineCircle`
   * constrains center-to-line distance to the radius, so no contact point is
   * needed and `at` is absent. The arc form is the kernel's
   * `tangentLineArc`, which asks which point of the arc the line touches, so
   * `at` names that arc point; it is what a sketch fillet records about the
   * arc it inserted. A constraint written before the arc form existed has no
   * `at` and replays exactly as it did.
   *
   * S05 (v141): an arc may also touch another arc or a circle at `at`, an end
   * of an arc in the pair — what a fillet records against a curved leg.
   *
   * S07 (v164): a line may touch an arc's circle with no `at` (point-free,
   * like the circle form), and two curves (arcs or circles) may touch with
   * no `at` anywhere along them. A curve pair records `side`: `external`
   * when each lies outside the other (centres `rA + rB` apart), `internal`
   * when one lies inside the other (`|rA − rB|` apart). The equations hold
   * either; the solve seeds the recorded one and refuses a result that
   * settled on the other, so the sketch never flips. Required on a
   * point-free curve pair, optional with `at`, absent with a line.
   */
  | {
      constraintKind: 'tangent';
      a: EntityId;
      b: EntityId;
      at?: SketchPointRef;
      side?: SketchTangentSide;
    }
  | { constraintKind: 'concentric'; a: EntityId; b: EntityId }
  | { constraintKind: 'midpoint'; point: SketchPointRef; line: EntityId }
  | {
      constraintKind: 'distance';
      a: SketchPointRef;
      b: SketchPointRef;
      value: ParamValue;
    }
  /**
   * A circle's or arc's driving radius. S07 (v164): with `diameter`, `value`
   * is the diameter — the number or expression the user typed and the label
   * shows — and the solver holds half of it. Absent is a radius, as before.
   */
  | {
      constraintKind: 'radius';
      objectId: EntityId;
      value: ParamValue;
      diameter?: true;
    }
  | { constraintKind: 'angle'; a: EntityId; b: EntityId; valueDeg: ParamValue }
  /** Two points mirrored about a line: the axis bisects them at a right angle. */
  | {
      constraintKind: 'symmetric';
      a: SketchPointRef;
      b: SketchPointRef;
      axis: EntityId;
    }
  /**
   * A point held on a line (or its extension), a circle, or an arc's circle.
   * The point stays free to slide along the curve.
   */
  | {
      constraintKind: 'point-on-object';
      point: SketchPointRef;
      objectId: EntityId;
    }
  /**
   * A point held at a fixed position in sketch coordinates, recorded when the
   * lock was made. An edit that would move it conflicts instead of dragging
   * the lock along; removing the constraint unlocks the point.
   */
  | { constraintKind: 'lock'; point: SketchPointRef; x: number; y: number }
  /**
   * S07 (v144): a whole line, circle or arc held where it was when the lock
   * was made. `at` is that geometry in sketch coordinates — a line's
   * `[x1, y1, x2, y2]`, a circle's `[centerX, centerY, radius]`, an arc's
   * `[centerX, centerY, radius, startAngleDeg, endAngleDeg]` — so an edit
   * that would move or resize it conflicts instead. Removing the constraint
   * unlocks the entity.
   */
  | { constraintKind: 'lock-entity'; objectId: EntityId; at: number[] }
  /**
   * S05 (v145): a sketch pattern held as one relation. Each instance is the
   * source moved `step` steps: along the direction line by `spacing` a step
   * (linear), or round the pivot by `stepDeg` a step (circular), turned with
   * it or, `uniform`, kept in the source's orientation. Instances keep the
   * source's size and shape too, so moving or resizing the source carries
   * every instance, and moving an instance alone conflicts. An instance
   * deleted leaves the others held at their own steps.
   */
  | {
      constraintKind: 'pattern';
      source: EntityId;
      instances: { objectId: EntityId; step: number }[];
      layout: SketchPatternLayout;
    }
  /**
   * S05 (v146): the driving distance of one Offset. Each pair is a source
   * curve and the copy offset from it; `side` says which way (a line's
   * left, +1, or right, -1, of its start-to-end direction; a round's
   * outside, +1, or inside, -1). Every copy stays `value` from its source,
   * so editing the value re-offsets them all.
   */
  | {
      constraintKind: 'offset';
      pairs: { source: EntityId; copy: EntityId; side: 1 | -1 }[];
      value: ParamValue;
    };

/** How a {@link SketchConstraintData} `pattern` relation places its steps. */
export type SketchPatternLayout =
  | { kind: 'linear'; direction: EntityId; spacing: ParamValue }
  | {
      kind: 'circular';
      pivot: SketchPointRef;
      stepDeg: ParamValue;
      orientation: 'rotate' | 'uniform';
    };

export type SketchConstraintKind = SketchConstraintData['constraintKind'];

export interface SketchConstraint {
  constraintId: SketchConstraintId;
  data: SketchConstraintData;
  /** Absent remains an ordinary user constraint. */
  origin?: 'user' | 'promotion-structure';
  /** Required only for structure owned by an explicit legacy conversion. */
  promotionId?: string;
}

/**
 * Target identity for an S02 reference (driven) dimension. Supports primitive
 * sketch identities: line endpoints, circle/arc
 * centers, and arc start/end points for distance; circles and arcs for
 * radius; line objects and named held-line composite sides for angle. Named
 * held-line corners also support distance; datum/world-space targets remain
 * outside this contract.
 */
export type SketchReferenceDistanceMode =
  'absolute' | 'horizontal' | 'vertical';

/** Measured targets; driving constraints retain primitive point identities. */
/**
 * Composite centres and legacy-shape corners/centres arrive in schema v125
 * (S02-D); a primitive point and a held-line corner keep their earlier forms.
 */
export type SketchReferencePointTarget =
  | SketchPointRef
  | SketchCompositeCornerTarget
  | SketchCompositeCenterTarget
  | SketchShapeCornerTarget
  | SketchShapeCenterTarget
  | SketchOriginTarget;
/** Legacy-shape sides arrive in schema v125 (S02-D); datum axes in v129. */
export type SketchReferenceCurveTarget =
  | EntityId
  | SketchCompositeSideTarget
  | SketchShapeSideTarget
  | SketchAxisTarget;

export type SketchReferenceDimensionData =
  | {
      dimensionKind: 'distance';
      a: SketchReferencePointTarget;
      b: SketchReferencePointTarget;
      /** Absent is absolute; projected modes follow the sketch's local axes. */
      distanceMode?: SketchReferenceDistanceMode;
    }
  | { dimensionKind: 'radius'; objectId: EntityId }
  | {
      dimensionKind: 'angle';
      a: SketchReferenceCurveTarget;
      b: SketchReferenceCurveTarget;
    };

/**
 * A saved sketch annotation. It owns an `annotationId`, stores only target
 * identity, and derives a measured value from the current sketch geometry.
 * It carries no authored numeric value and no `ParamValue` field, so a stale
 * saved number can never be mistaken for current geometry and the record is
 * incapable of constraining the model by deserialization alone.
 *
 * The id is created once, retained when the target's parameters move, and
 * supplied again on command replay. It is never derived from target order or
 * the current numeric result.
 */
export interface SketchReferenceDimension {
  annotationId: SketchReferenceAnnotationId;
  data: SketchReferenceDimensionData;
}

/**
 * Explicit tagged identity for a dimension label or list row when driving
 * constraints and reference annotations appear together. `constraintId`
 * remains reserved for `SketchConstraint`; `annotationId` is reserved for
 * `SketchReferenceDimension`.
 */
export type SketchDimensionIdentity =
  | { kind: 'constraint'; constraintId: SketchConstraintId }
  | { kind: 'reference'; annotationId: SketchReferenceAnnotationId };

/**
 * How a composite was drawn. It decides which relations hold the shape
 * (horizontal/vertical sides for an axis-aligned rectangle, perpendicular
 * and parallel sides for a three-point one, equal sides on a circumcircle
 * for a polygon) and what a resize holds still: a corner rectangle keeps
 * corner 0, a centre rectangle keeps its centre.
 */
export type SketchCompositeData =
  | {
      compositeKind: 'rectangle';
      method: 'corner' | 'center' | 'three-point';
    }
  | {
      compositeKind: 'polygon';
      /** Vertices lie on the construction circle: its radius is the circumradius. */
      method: 'inscribed';
    }
  | {
      /**
       * I01 (schema v59): a straight slot, side 0 a line, side 1 the
       * half-circle arc about the second centre, side 2 the opposite line
       * and side 3 the arc about the first centre, counter-clockwise. Its
       * one helper is the construction line from the first centre to the
       * second: its length is the slot's centre distance.
       */
      compositeKind: 'slot';
      method: 'center-to-center';
    };

export type SketchCompositeKind = SketchCompositeData['compositeKind'];

/**
 * S04: a rectangle or regular polygon drawn as real `line` objects, named as
 * one object. The shape's intent lives in ordinary persisted relations
 * (coincident corners, horizontal/vertical or perpendicular/parallel sides,
 * equal sides), so the solver, dimensions and modify tools treat its sides
 * like any other lines. This record adds the identity those relations
 * cannot carry: which lines form one shape, and in what order.
 *
 * Side `i` is `edgeIds[i]`; it runs from corner `i` to corner `i + 1`
 * (wrapping), counter-clockwise, so corner `i` is the start of side `i` and
 * is held to the end of side `i - 1` by a coincident relation. Corner and
 * side identity is therefore an index into this list, never a coordinate.
 * A polygon walked clockwise resolves as broken. A rectangle that an edit
 * has mirrored through itself still resolves: its corners keep their
 * indices, and nothing about it depends on the direction of the walk.
 *
 * `helperIds` are construction geometry the composite owns: a centre
 * rectangle's two diagonals (whose crossing is the centre) and a polygon's
 * circumcircle. Deleting any member dissolves the record; the lines and
 * their remaining relations stay.
 */
export type SketchComposite = SketchCompositeData & {
  compositeId: SketchCompositeId;
  edgeIds: EntityId[];
  helperIds?: EntityId[];
};

export type SketchObjectData = (
  | {
      objectKind: 'rectangle';
      width: ParamValue;
      height: ParamValue;
      centerX: ParamValue;
      centerY: ParamValue;
    }
  | {
      objectKind: 'circle';
      radius: ParamValue;
      centerX: ParamValue;
      centerY: ParamValue;
    }
  | {
      objectKind: 'polygon';
      sides: ParamValue;
      radius: ParamValue;
      centerX: ParamValue;
      centerY: ParamValue;
    }
  | {
      objectKind: 'line';
      x1: ParamValue;
      y1: ParamValue;
      x2: ParamValue;
      y2: ParamValue;
    }
  | {
      objectKind: 'arc';
      centerX: ParamValue;
      centerY: ParamValue;
      radius: ParamValue;
      /** Counter-clockwise sweep from start to end, in degrees. */
      startAngleDeg: ParamValue;
      endAngleDeg: ParamValue;
    }
  | {
      /**
       * I01 (schema v27). The point at parameter `t` is
       * `center + radiusX·cos t·u + radiusY·sin t·v`, where `u` is the sketch
       * x axis turned counter-clockwise by `rotationDeg` and `v` is `u` turned
       * a further 90°. Either radius may be the larger one; which is the major
       * axis is a property of the values, not of the field names.
       */
      objectKind: 'ellipse';
      centerX: ParamValue;
      centerY: ParamValue;
      radiusX: ParamValue;
      radiusY: ParamValue;
      rotationDeg: ParamValue;
      /**
       * An elliptical arc: the counter-clockwise parameter range from
       * `startParamDeg` to `endParamDeg`, in degrees of the parameter `t`
       * above (the eccentric anomaly, not the polar angle). Both present or
       * both absent; absent is the full ellipse.
       */
      startParamDeg?: ParamValue;
      endParamDeg?: ParamValue;
    }
  | {
      /**
       * I01 (schema v27). A non-rational B-spline. A `fit` spline passes
       * through every point (cubic, chord-length parameterized; quadratic
       * through only three open points); a `control`
       * spline is the clamped uniform B-spline of `degree` over the points as
       * its control polygon. A `closed` spline is periodic: the curve joins
       * itself smoothly and no endpoint is repeated in `points`. The curve is
       * re-derived from these fields on every rebuild, never stored.
       */
      objectKind: 'spline';
      method: SketchSplineMethod;
      /** Control-spline degree; ignored for a fit spline. */
      degree?: SketchSplineDegree;
      points: { x: ParamValue; y: ParamValue }[];
      closed?: boolean;
    }
  | {
      objectKind: 'text';
      /**
       * The string to render. Glyph outlines are never persisted — they are
       * re-derived from these parameters on every rebuild, so editing the
       * string regenerates every downstream feature.
       */
      text: string;
      /** Registry family id, e.g. `'open-sans'`. */
      fontFamily: string;
      fontStyle: TextFontStyle;
      /** Em size in model units. Parametric like every other dimension. */
      size: ParamValue;
      /** Sketch-plane origin of the first baseline. */
      x: ParamValue;
      y: ParamValue;
      /** Rotation about (`x`, `y`) in degrees. */
      rotation?: ParamValue;
      /** Horizontal alignment of each line about `x`. Defaults to `'left'`. */
      align?: TextAlign;
    }
  | {
      /**
       * I01 (schema v59). A sketch point: a position relations can hold
       * (its one solver point is named `center`) and other geometry can
       * snap to. It bounds no profile and splits no curve.
       */
      objectKind: 'point';
      x: ParamValue;
      y: ParamValue;
    }
) & {
  /**
   * Reference-only geometry. Construction entities remain visible and
   * snappable but never split curves or bound a solid profile.
   */
  construction?: boolean;
  /**
   * I01 (schema v33): this object was projected from a model edge (or, from
   * v169, traced from a curved face's outline). Only lines, arcs, circles,
   * ellipses and (v169) splines carry it. Absent is ordinary drawn geometry.
   */
  projection?: SketchProjection;
};

/**
 * I01 (schema v33): the model edge a projected sketch object came from: a
 * body and one of its edges by schema-v5 lineage, re-found at the sketch's
 * history position. No edge is ever found by proximity.
 */
export interface SketchEdgeProjectionSource {
  bodyId: BodyId;
  edgeReference: EdgeTopologyReferenceV5;
}

/**
 * I01 (schema v169): the curved face whose outline (silhouette along the
 * sketch normal) a projected sketch object traces, by schema-v5 lineage.
 * `silhouettePart` says which piece of that outline the object is: a
 * cylinder or cone seen from the side has two outline lines (part 0 on the
 * side the canonical in-plane normal points to, part 1 opposite); a sphere,
 * or a cylinder seen along its axis, has one outline circle or arc (part 0),
 * and a clipped sphere at most two arcs (parts 0 and 1, by start angle).
 */
export interface SketchSilhouetteProjectionSource {
  bodyId: BodyId;
  faceReference: FaceTopologyReferenceV5;
  silhouettePart: number;
}

/** I01: an edge (v33) or a face outline (v169) a projection follows. */
export type SketchProjectionSource =
  SketchEdgeProjectionSource | SketchSilhouetteProjectionSource;

/** Whether a projection source traces a face outline rather than an edge. */
export function isSilhouetteProjectionSource(
  source: SketchProjectionSource
): source is SketchSilhouetteProjectionSource {
  return 'faceReference' in source;
}

/** The schema-v5 reference a projection source follows: its edge or face. */
export function projectionSourceReference(
  source: SketchProjectionSource
): EdgeTopologyReferenceV5 | FaceTopologyReferenceV5 {
  return isSilhouetteProjectionSource(source)
    ? source.faceReference
    : source.edgeReference;
}

/**
 * I01 (schema v169): a projection that is not exact. A B-spline edge whose
 * knots the sketch spline cannot carry is stored as a fit spline through
 * samples of its exact projection; `maxDeviation` is the largest distance
 * between the two found by dense sampling (a sampled maximum, never more than
 * `tolerance`), both in document units.
 */
export interface SketchProjectionApproximation {
  tolerance: number;
  maxDeviation: number;
}

/**
 * I01 (schema v33): how a projected sketch object relates to its edge.
 *
 * - `linked`: the exact build re-projects the edge onto the sketch plane at
 *   the sketch's history position on every rebuild and builds from that, so
 *   the object follows upstream edits. The stored geometry is the last valid
 *   projection: it stands in, with a broken status, when the edge can no
 *   longer be re-found through verified lineage, and the solver holds it
 *   fixed.
 * - `unlinked`: the geometry was copied once and is ordinary editable
 *   geometry from then on. `source` stays as provenance only (absent when
 *   the edge had no verified identity); nothing reads it during a rebuild.
 */
export type SketchProjection = (
  | { mode: 'linked'; source: SketchProjectionSource }
  | { mode: 'unlinked'; source?: SketchProjectionSource }
) & {
  /** I01 (schema v169): present only when the geometry approximates. */
  approximation?: SketchProjectionApproximation;
};

export type SketchProjectionMode = SketchProjection['mode'];

/** Object kinds a projection can produce (and so may carry `projection`). */
export const SKETCH_PROJECTION_OBJECT_KINDS = [
  'line',
  'arc',
  'circle',
  'ellipse',
  // I01 (schema v169): a projected B-spline edge.
  'spline'
] as const satisfies readonly SketchObjectKind[];

/**
 * I01: what the exact build found for one linked projection at its sketch's
 * history position.
 *
 * - `current`: the re-projected edge matches the stored geometry.
 * - `moved`: the edge resolved but projects elsewhere now (an upstream edit
 *   moved it). The build used `data`; the app writes it back to the object.
 * - `broken`: the edge could not be re-found through verified lineage (its
 *   feature was deleted or suppressed, or the edge was consumed), or it no
 *   longer projects to the same kind of curve. The build used the stored,
 *   last valid geometry; repairing needs an explicit re-pick or unlink.
 */
export type SketchProjectionState =
  | { status: 'current' }
  | { status: 'moved'; data: SketchObjectData }
  | { status: 'broken'; reason: string };

export interface SketchObjectNode extends BaseNode {
  kind: 'sketch-object';
  objectKind: SketchObjectKind;
  data: SketchObjectData;
}

/** In-sketch axis a revolve sweeps the profile around. */
export type RevolveAxis = 'horizontal' | 'vertical';

/**
 * What a revolve below a full turn builds where its profile meets the axis
 * (schema v175). `shared` keeps each profile corner there one vertex and each
 * profile edge along the axis one edge.
 *
 * Absent means the layout of every revolve saved before: one vertex per ring,
 * and faces of no area along the axis. The two layouts give the faces at the
 * axis different vertex means, and so different hashes, so a revolve keeps
 * the one it was made with: it is set on creation and never edited, or later
 * features and measurements would lose their faces. A full turn, and a
 * profile clear of the axis, are the same solid in both; the field is stored
 * on them too, so a later edit of the angle or the profile builds the layout
 * the revolve was made with.
 */
export type RevolveAxisCorners = 'shared';

/**
 * A complete turn. The kernel accepts `(0, 360]` degrees; 360 is both the
 * maximum and the value an absent `angleDeg` means, so documents written
 * before partial revolve existed keep building exactly as they did.
 */
export const FULL_REVOLVE_ANGLE_DEG = 360;

/**
 * Persistent result mode chosen when an extrusion is first created.
 * `intersect` (ZC-060, schema v24) keeps only the material the extrusion and
 * its target share; it is always explicit, never inferred.
 */
export type ExtrudeOperation = 'new-body' | 'add' | 'cut' | 'intersect';

/** A standalone profile solid has no target. Automatic is a creation choice. */
export type ProfileOperationData = {
  operation?: Exclude<ExtrudeOperation, 'intersect'>;
  targetBodyId?: BodyId;
};

/**
 * Persistent reference to one derived bounded sketch cell.
 *
 * `profileId` is the preferred stable identity for newly created references.
 * The fingerprint/sample/area fields retain fail-closed compatibility with
 * profile references written before first-class profile ids were introduced.
 */
export interface SketchRegionProfileReference {
  profileId?: string;
  regionFingerprint: number;
  samplePoint: { x: number; y: number };
  sourceArea: number;
  sourceEntityIds?: string[];
  /** Authored curve identity by loop, retaining repeated split-edge tokens. */
  sourceBoundaryLoops?: BoundaryProvenance;
  /** Discriminator; a region reference never carries the entity-wide mode. */
  all?: false;
}

/**
 * Reference to *every* profile bounded solely by the named sketch entities,
 * however many there are and whatever their geometry.
 *
 * Geometry-derived identity (fingerprint, area, sample point) cannot survive an
 * edit that changes how many regions an entity produces — changing a text
 * object from "HI" to "HELLO" changes the region count, every fingerprint, and
 * every area at once. Entity identity does survive: the sketch object's
 * `EntityId` is stable across every edit to its parameters. This mode exists so
 * a text extrude keeps working after the exact edit the text feature is for.
 *
 * Resolution is still fail-closed: an entity that currently bounds no profile
 * is an error, not an empty extrude.
 */
export interface SketchEntityProfileReference {
  all: true;
  /** Profiles qualify when their source entities are a subset of these ids. */
  sourceEntityIds: string[];
}

export type SketchProfileReference =
  SketchRegionProfileReference | SketchEntityProfileReference;

/** One persisted closed profile together with the sketch plane that owns it. */
export interface SketchSectionReference {
  sketchId: SketchId;
  profile: SketchProfileReference;
}

/** Ordered authored sketch entities used as an exact sweep path. */
export interface SketchPathReference {
  sketchId: SketchId;
  entityIds: EntityId[];
}

/**
 * An in-place Move/Rotate/Scale: it rewrites `targetBodyId` and owns no body.
 * A transform copy (M10, `copy: true`) is not one: it owns its own body and
 * leaves the target untouched, so placement and in-place-edit rules that
 * read "the transform of body X" must skip it.
 */
export function isInPlaceTransform(
  data: FeatureData
): data is Extract<FeatureData, { featureKind: 'transform' }> {
  return data.featureKind === 'transform' && data.copy !== true;
}

/** M10: a transform that adds a moved copy and leaves its source live. */
export function isTransformCopy(data: FeatureData): data is Extract<
  FeatureData,
  { featureKind: 'transform' }
> & {
  copy: true;
} {
  return data.featureKind === 'transform' && data.copy === true;
}

/**
 * Which of move, rotate and scale a transform authors, read from its stored
 * values so feedback can name the operation (#2395: a pure Scale said
 * "Moved body" and History called it "Move / Rotate"). A component counts
 * only when it is not the identity: a literal 0 translation or rotation, or
 * a literal 1 scale, does nothing. An expression counts as authored, since
 * its value is not known here; an alignment places the body, so it counts as
 * a move and a turn. A stored scale with nothing else authored is a Scale
 * even at ×1: only the Scale tool stores one, and its default is 1.
 */
export interface TransformOperations {
  moves: boolean;
  rotates: boolean;
  scales: boolean;
}

export function transformOperations(transform: {
  translation: ParametricVector3;
  rotationDeg?: ParametricVector3 | undefined;
  scale?: ParamValue | undefined;
  axisRotation?: { angleDeg: ParamValue } | undefined;
  csysAlign?: unknown;
  referenceAlign?: unknown;
}): TransformOperations {
  const placed =
    transform.csysAlign !== undefined || transform.referenceAlign !== undefined;
  const differs = (value: ParamValue, identity: number) =>
    literalParamNumber(value) !== identity;
  const vectorDiffers = (vector: ParametricVector3 | undefined) =>
    vector !== undefined &&
    (differs(vector.x, 0) || differs(vector.y, 0) || differs(vector.z, 0));
  const moves = placed || vectorDiffers(transform.translation);
  const rotates =
    placed ||
    (transform.axisRotation !== undefined &&
      differs(transform.axisRotation.angleDeg, 0)) ||
    vectorDiffers(transform.rotationDeg);
  const scales =
    transform.scale !== undefined &&
    (differs(transform.scale, 1) || (!moves && !rotates));
  return { moves, rotates, scales };
}

/**
 * The operations a transform authors as an imperative phrase, in the order
 * they apply in words ("Move", "Rotate and scale", "Move, rotate and
 * scale"); null when it authors none.
 */
export function transformOperationsPhrase(
  operations: TransformOperations
): string | null {
  const verbs = [
    operations.moves ? 'move' : null,
    operations.rotates ? 'rotate' : null,
    operations.scales ? 'scale' : null
  ].filter((verb): verb is string => verb !== null);
  if (verbs.length === 0) return null;
  const phrase =
    verbs.length === 1
      ? verbs[0]!
      : `${verbs.slice(0, -1).join(', ')} and ${verbs[verbs.length - 1]}`;
  return phrase.charAt(0).toUpperCase() + phrase.slice(1);
}

/** A parameter's value when it is a plain number literal; otherwise NaN. */
function literalParamNumber(value: ParamValue): number {
  if (typeof value === 'number') return value;
  const trimmed = value.trim();
  return trimmed === '' ? Number.NaN : Number(trimmed);
}

/**
 * M10 (schema v137): the further copies a linked transform copy stamps after
 * its first, in stamp order. Empty for every other feature.
 */
export function transformStampBodyIds(data: FeatureData): BodyId[] {
  return data.featureKind === 'transform' && data.copy === true
    ? (data.stampBodyIds ?? [])
    : [];
}

/** M10: most copies one linked transform copy may stamp, its first included. */
export const MAX_TRANSFORM_COPY_STAMPS = 50;

/**
 * L15: a published custom-feature script, embedded in each instance so a
 * project is self-contained. A version is immutable: every instance of the
 * same `id` and `version` in a document carries the same `source`, and
 * `digest` is the SHA-256 of `source` (UTF-8, lower-case hex).
 */
export interface CustomFeatureScript {
  id: string;
  /** Semantic version, `major.minor.patch`. */
  version: string;
  /** The scripting contract the source is written against. */
  api: 1;
  source: string;
  digest: string;
}

export type FeatureData =
  | {
      /**
       * R01: a datum plane. It owns no body; its resolved frame is published
       * at its history position for the sketches, Splits and Mirrors that
       * reference it by this feature's id.
       */
      featureKind: 'datum-plane';
      definition: DatumPlaneDefinition;
    }
  | {
      /**
       * L15 (schema v110): a custom feature. It runs the embedded script on
       * its target body, in the kernel worker, as the script's steps would
       * run one after another, and replaces the target with the result. The
       * script's picks are queries evaluated on every build; nothing here is
       * a face index or hash.
       */
      featureKind: 'custom-feature';
      targetBodyId: BodyId;
      script: CustomFeatureScript;
      /** The script's inputs this instance sets; the rest take defaults. */
      inputs: Record<string, ParamValue>;
    }
  | {
      /**
       * R01 (schema v28): a datum axis. Like a datum plane it owns no body;
       * its resolved line is published at its history position for the
       * revolves, circular patterns and Moves that turn about it.
       */
      featureKind: 'datum-axis';
      definition: DatumAxisDefinition;
    }
  | {
      /**
       * R01 (schema v99): a datum point. It owns no body; its resolved
       * position is published at its history position for the planes, axes,
       * coordinate systems and points built from it.
       */
      featureKind: 'datum-point';
      definition: DatumPointDefinition;
    }
  | {
      /**
       * R01 (schema v99): a named coordinate system. It owns no body; its
       * resolved frame is published at its history position for the planes,
       * axes and Moves that use it.
       */
      featureKind: 'datum-csys';
      definition: DatumCsysDefinition;
    }
  | {
      featureKind: 'primitive';
      primitiveKind: PrimitiveKind;
      dimensions: Record<string, ParamValue>;
    }
  | {
      featureKind: 'sketch';
      sketchId: SketchId;
    }
  | {
      featureKind: 'extrude';
      sketchId: SketchId;
      distance: ParamValue;
      /**
       * Extrude half the distance to each side of the sketch plane instead
       * of all of it above. Absent means the legacy one-sided extrude.
       */
      symmetric?: boolean;
      /**
       * Additional depth extruded behind the sketch plane, opposite the
       * `distance` direction. Absent or zero means the one-sided extrude;
       * combining it with `symmetric` is rejected at creation and fails
       * closed on rebuild rather than guessing which side wins.
       */
      backDistance?: ParamValue;
      /**
       * Resolved once at creation time. Absent preserves the legacy new-body
       * behavior; rebuilds never infer a different operation.
       */
      operation?: ExtrudeOperation;
      /** Required for stored add/cut/intersect and absent for new-body. */
      targetBodyId?: BodyId;
      /**
       * F01 (schema v20): how far the extrusion reaches. Absent is `blind`,
       * the `distance`/`symmetric`/`backDistance` extrude every older document
       * stores. `through-all` cuts through the whole target along the sketch
       * normal: the span is recomputed from the target at the feature's
       * history position on every rebuild and never stored, and `distance`
       * is kept only so switching back to blind restores it. An add may run
       * through all too (no schema change: an older client refuses it): it
       * fills the target's whole span and joins it.
       * From schema v130 `to-next` runs an add or a cut with one explicit
       * target from the start plane to the next face of that target, the
       * way the stored distance's sign points (its size is dormant). It is
       * derived on every rebuild from the target at the feature's history
       * position; nothing derived is stored. A profile that does not meet
       * the target everywhere, an add that starts inside it, or a cut that
       * starts outside it refuses by name.
       */
      endCondition?: ExtrudeEndCondition;
      /** Required with `through-all`; which side(s) of the sketch plane. */
      throughAllSide?: ThroughAllSide;
      /**
       * F01 (schema v29): required with `to-face` and absent otherwise. The
       * extrusion runs from the sketch plane to this planar face, which must
       * be parallel to it; the face is re-found through its verified lineage
       * at the feature's history position on every rebuild, and the distance
       * is derived from it, never stored. A face that no longer resolves
       * leaves the feature unresolved (it refuses by name) until a re-pick
       * replaces this target; `distance` is kept only so switching back to
       * blind restores it.
       */
      toFace?: ExtrudeToFaceTarget;
      /**
       * F01 (schema v131): with `to-face`, the curved face it reaches instead
       * of a planar `toFace` (exactly one of the two). A cylindrical face
       * (and, with no schema change, a cone, sphere or torus face): each
       * rebuild re-finds it by lineage and the extrusion stops on its exact
       * surface; a deleted or ambiguous face, or any other surface type (a
       * B-spline among them), refuses as unresolved, as a planar target does.
       */
      toSurface?: ExtrudeToSurfaceTarget;
      /**
       * F01 (schema v113): offset from the `toFace` face, with `to-face`
       * only. Positive stops the extrusion that far short of the face
       * (toward the sketch plane), negative carries it that far past. Like
       * the face distance it is applied on every rebuild, never folded into
       * `distance`; an offset that reaches or crosses the sketch plane
       * refuses by name. Absent or zero ends on the face itself.
       */
      toFaceOffset?: ParamValue;
      /**
       * F01 (schema v121): where the extrusion starts, as a signed length
       * along the sketch normal from the sketch plane. The start plane takes
       * the sketch plane's place for every extent measured from it: a blind
       * distance, a back distance and a symmetric span run from it, a draft
       * hinges on it, and a to-face extrude runs from it to the face (an
       * offset that reaches or passes the face's end refuses by name).
       * Through all refuses it. Like every extent it is resolved on each
       * rebuild and never folded into `distance`. Absent or zero starts on
       * the sketch plane.
       */
      startOffset?: ParamValue;
      /**
       * F01 (schema v172): the plane the extrusion starts at, in place of a
       * start offset (never both): a datum plane or planar face parallel to
       * the sketch, re-found at the feature's history position on every
       * rebuild, so the start follows it when it moves. Every extent is
       * measured from it as from a start offset; through all refuses it. A
       * plane that no longer resolves, or is no longer parallel to the
       * sketch, refuses by name. Absent starts on the sketch plane.
       */
      startPlane?: ExtrudeStartPlane;
      /**
       * F01 (schema v29): wall draft in degrees, measured from the sketch
       * normal. Positive tapers the walls inward as the extrusion leaves the
       * sketch plane (the profile is the widest section), negative flares
       * them outward. The sketch plane is the neutral plane, so the profile
       * itself never changes. Absent or zero means straight walls. From
       * schema v126 a symmetric or two-sided blind extrusion takes it for the
       * side its distance runs to; through all refuses it.
       */
      draftAngleDeg?: ParamValue;
      /**
       * F01 (schema v126): the draft of the side behind the start plane (the
       * back distance, or a symmetric extrusion's other half), in degrees
       * from the sketch normal. Positive narrows that side as it leaves the
       * start plane, as `draftAngleDeg` does its side. A one-sided extrusion
       * has no back side and refuses it. Absent or zero means straight walls.
       */
      backDraftAngleDeg?: ParamValue;
      /**
       * When present, extrudes one detected closed region of the sketch
       * instead of the whole profile. Resolution fails closed: if neither the
       * fingerprint nor the sample point + area match a current region, the
       * rebuild reports a warning rather than guessing.
       */
      profile?: SketchProfileReference;
      /**
       * First-class multi-profile selection. Adjacent cells are fused into
       * one exact solid; disconnected cells remain distinct solids owned by
       * the same feature. `profile` remains readable for older documents.
       */
      profiles?: SketchProfileReference[];
    }
  | ({
      featureKind: 'revolve';
      sketchId: SketchId;
      axis: RevolveAxis;
      /**
       * Sweep angle in degrees, in `(0, 360]`. Absent means a full turn, so
       * every document written before this field existed keeps its exact
       * previous geometry and its ADR-013 semantic lineage.
       *
       * A value below 360 is a deliberate ADR-011 hash-only body — see
       * `PARTIAL_REVOLVE_HASH_ONLY_REASON` in the kernel adapter.
       */
      angleDeg?: ParamValue;
      /**
       * R01 (schema v28): turn the profile about a datum axis instead of the
       * sketch's `axis`. The axis must lie in the sketch plane; one that
       * leaves it is refused by name rather than projected. `axis` is kept,
       * so clearing this restores the sketch axis the revolve had.
       */
      axisRef?: DatumAxisRef;
      /**
       * U09 (schema v38): the closed region the revolve turns, by the same
       * persistent reference a region extrude stores. Absent is the v37
       * behaviour, where the sketch's first object is the profile; that
       * cannot revolve a rectangle drawn as four edges, which is every
       * rectangle drawn since S04.
       */
      profile?: SketchProfileReference;
      /** Schema v175: see {@link RevolveAxisCorners}. */
      axisCorners?: RevolveAxisCorners;
    } & ProfileOperationData)
  | ({
      featureKind: 'loft';
      /** User-authored section order; at least two are required. */
      sections: SketchSectionReference[];
      mode: 'ruled' | 'smooth';
      /**
       * Apex point closing the loft after its last section, so that end comes
       * to a point instead of a flat cap. Absent means the flat cap every
       * document written before this field existed had, and the builder then
       * takes the unchanged `loft`/`loftSmooth` call.
       *
       * Ruled mode only: the pinned kernel's smooth section surfaces do not
       * close against an apex, and the adapter refuses the combination by
       * name rather than emitting the invalid solid it produces.
       *
       * There is deliberately no matching apex before the first section: the
       * kernel's `startPoint` leaves one apex facet out of the tessellation on
       * a rectangular profile, so that end is pointed by reversing the section
       * order instead. See `HANDOFF.md` for the measurement.
       */
      endPoint?: ParametricVector3;
      /**
       * M04 (v133): one vertex per section, in section order, where the
       * loft's correspondence starts (the kernel's `loftWithOptions`
       * `connections`): vertex k of every section joins vertex k of the next,
       * counted from these. A line's or arc's end, or a rectangle's or
       * polygon's corner, named by identity. Absent keeps each section's own
       * start, as before. Not with an apex point or a guide.
       */
      connections?: LoftConnectionVertex[];
      /**
       * M04 (v133): one straight guide curve (a sketch line) through a vertex
       * of every section, which fixes the correspondence along it: a ruled
       * loft's edge between those vertices is exactly the guide. Ruled only;
       * a curved guide, or several, is refused by name.
       */
      guides?: SketchPathReference[];
    } & ProfileOperationData)
  | ({
      featureKind: 'sweep';
      profile: SketchSectionReference;
      path: SketchPathReference;
      mode: 'standard' | 'smooth';
      /**
       * Guide rail whose direction the profile's up-vector tracks along the
       * path, replacing the rotation-minimizing frame. Absent means the
       * unchanged `sweepWithOptions`/`sweepAlongEdges` call, so a sweep
       * authored before this field existed replays identically.
       *
       * The kernel's guided sweep takes one spine curve and one rail curve,
       * so both the path and the rail must resolve to a single edge; the
       * adapter refuses anything wider by name.
       */
      guide?: SketchPathReference;
      /**
       * M04 `'in-place'`: the profile stays where it is and is carried by the
       * path's rigid motions (a line moves it along, an arc turns it about
       * the arc's axis) as exact surfaces — planes, cylinders, cones, tori
       * and rational NURBS, never facets (the kernel's `sweepExact`). The
       * path must be tangent-continuous; a corner or a profile that would
       * fold is refused by name, never sampled instead. A `guide` rail on an
       * in-place sweep (M04) must be one straight line beside a straight
       * path, in one plane with it, from the profile's plane to the path's
       * far end: the profile then scales to follow it, exactly (any other
       * rail is refused by name). `mode`
       * is kept but builds nothing. Absent means the unchanged sampled
       * `sweepWithOptions`/`sweepAlongEdges` call every sweep authored before
       * this field existed took, so those documents replay identically.
       */
      construction?: 'in-place';
      /**
       * M04 (v132), `'in-place'` only: the profile's total turn about the
       * path, in degrees, right-handed about the direction of travel and
       * linear in the distance travelled (the kernel's
       * `sweepExactWithOptions`). The path must be straight and the profile
       * square to it; anything else is refused by name, never sampled.
       * Absent or zero turns nothing, so a sweep authored before this field
       * existed replays identically.
       */
      twistDeg?: ParamValue;
      /**
       * M04 (v132), `'in-place'` only: the profile's scale at the far end of
       * the path, about the point where the path crosses it, linear in the
       * distance travelled. Positive; absent or one scales nothing. Held to
       * the same straight, square path as `twistDeg`.
       */
      endScale?: ParamValue;
      /**
       * M04 (v134), `'in-place'` only: `'parallel'` keeps the profile's
       * orientation, translating it along the path unturned (the kernel's
       * `sweepExactWithOptions` orientation `"parallel"`): every face is the
       * exact translational surface of a profile edge along a path edge, so
       * the path may hold splines and corners. Absent turns the profile with
       * the path, as every sweep before it did.
       */
      orientation?: 'parallel';
      /**
       * M04 (v135), `'in-place'` only: each corner of the path (between
       * straight runs, or beside an arc in the corner's plane) is rounded by
       * the arc of this radius tangent to both sides, swept exactly. Absent
       * mitres a corner between straight runs and refuses one next to an
       * arc, as before. Not with a parallel orientation, a twist, a scale
       * or a rail.
       */
      cornerRadius?: ParamValue;
      /**
       * M04 (v136), `'in-place'` only: where on its path the profile stands
       * (the kernel's `sweepExactWithOptions` `"position"`), measured from
       * the profile's area centroid: where the path crosses the profile's
       * plane (`'intersection'`), its closest point or closest endpoint, or
       * `'auto'` (the crossing, else the closest endpoint). The profile
       * never moves; from inside the path the sweep runs both ways. Absent
       * starts from the path end nearer the profile's plane, as before.
       */
      profilePosition?:
        'auto' | 'intersection' | 'closest-point' | 'closest-endpoint';
      /**
       * #2841 (v173), sampled only: `'chained'` joins the path's curves end
       * to end and runs them from the end nearer the profile (nearer its
       * plane, then the profile itself, as the exact sweep starts), each the
       * way the path goes, so the solid depends on the curves and never on
       * the order they were picked in or the way each was drawn. A tie goes
       * to the end with the smaller sketch x, then y; a closed path runs
       * counter-clockwise in its sketch from the joint nearest the profile.
       * Curves that are not one chain are taken as stored. Absent takes the
       * curves in stored order, each as drawn: the call every sampled sweep
       * authored before this field existed took, so those documents replay
       * bit-identically. An exact sweep chains its path itself and takes no
       * path order.
       */
      pathOrder?: 'chained';
    } & ProfileOperationData)
  | {
      featureKind: 'helical-sweep';
      profile: SketchSectionReference;
      axisOrigin: ParametricVector3;
      axisDirection: ParametricVector3;
      /**
       * How far the coil runs from the axis. The `'in-place'` construction
       * reads it from where the profile sits instead, so there it records
       * the profile's distance when the coil was made and builds nothing.
       */
      radius: ParamValue;
      pitch: ParamValue;
      turns: ParamValue;
      /**
       * `'in-place'`: the profile is wound about the axis where it sits, as
       * exact curved surfaces (the kernel's `helicalSweepInPlace`), and the
       * coil starts at the profile. Absent means the unchanged
       * `helicalSweep` call every helix authored before this field existed
       * took: the profile is moved to `axisOrigin + radius · u` (`u` the
       * climb crossed with world X, or world Y for a climb near X) and swept
       * as flat facets, so those documents replay identically.
       */
      construction?: 'in-place';
    }
  | {
      featureKind: 'boolean';
      /** Zero returns the first operand unchanged; omitted means active. */
      activeWhen?: ParamValue;
      operation: BooleanOperation;
      targetBodyIds: BodyId[];
      /**
       * M11 (schema v24): inputs left live beside the result instead of
       * consumed. Absent consumes every input, as before v24.
       */
      keepOriginals?: BooleanKeepOriginals;
    }
  | {
      featureKind: 'transform';
      targetBodyId: BodyId;
      transform: ParametricTransform3D;
      /**
       * M10 (schema v23): true makes this a copy. The feature then owns its
       * own `bodyId` (and body node), like a Mirror, and the target stays
       * live and unmoved. Absent is the in-place Move every older document
       * holds: it rewrites `targetBodyId` and has no body of its own.
       */
      copy?: true;
      /**
       * M10 (schema v137), copies only: repeated stamps in one history
       * step. Each id names one more copy, stamped by the same transform
       * from the copy before it, so stamp k sits where the transform applied
       * k + 1 times would put the source. `bodyId` stays the first copy;
       * absent (or empty) is the single copy every older document holds.
       * Body wiring, not a parameter: never patchable.
       */
      stampBodyIds?: BodyId[];
      /**
       * R01 (schema v28): turn the body `angleDeg` degrees about a datum
       * axis, right-handed about its direction, before `transform` applies
       * (so a translation then moves the turned body). Absent is the
       * Move every older document holds.
       */
      axisRotation?: { axis: DatumAxisRef; angleDeg: ParamValue };
      /**
       * R01 (schema v99): carry the body from coordinate system `from` (the
       * world axes when absent) onto `to`, before `axisRotation` and
       * `transform` apply: a point at (x, y, z) in `from` lands at (x, y, z)
       * in `to`. Absent is the Move every older document holds.
       */
      csysAlign?: { from?: DatumCsysRef; to: DatumCsysRef };
      /**
       * M10 (schema v168): place the body so a datum read from it (`moving`)
       * coincides with another (`target`), re-solved from both at every
       * rebuild; applied before `csysAlign`, `axisRotation` and `transform`.
       * Absent is the Move every older document holds.
       */
      referenceAlign?: TransformReferenceAlign;
    }
  | {
      featureKind: 'mirror';
      targetBodyId: BodyId;
      /** The original remains live; this feature owns only the mirrored copy. */
      plane: ModelingPlaneReference;
    }
  | {
      featureKind: 'hole';
      /** Consumed: the drilled body replaces it. */
      targetBodyId: BodyId;
      /** The planar entry face, by fingerprint with an optional v5 anchor. */
      faceHash: number;
      faceReference?: FaceTopologyReferenceV5;
      style: 'simple' | 'counterbore' | 'countersink';
      diameter: ParamValue;
      /** 'blind' drills to `depth`; 'through' spans the whole body. */
      depthMode: 'blind' | 'through';
      depth?: ParamValue;
      counterboreDiameter?: ParamValue;
      counterboreDepth?: ParamValue;
      countersinkDiameter?: ParamValue;
      /** Full included angle, degrees. */
      countersinkAngleDeg?: ParamValue;
      /**
       * Axis position on the face, in the face's derived frame — the same
       * `frameFromFace(center, normal)` construction sketch-on-face and the
       * kernel's cylinder frames use, so it re-derives identically at every
       * rebuild from the resolved face rather than storing a world point
       * that would go stale when upstream features move the body.
       */
      position: { u: ParamValue; v: ParamValue };
      /**
       * Where {@link position} is measured FROM on the resolved entry face:
       * present means the face's area centroid, absent means the vertex mean
       * `FaceGeometry.center` that every hole drilled before the centroid
       * existed was already placed against.
       *
       * The presence of the marker selects the anchor, exactly as
       * `SketchPlaneRef.sourceCentroid` does, and for the same reason: on a
       * face bounded by one closed circular edge the two points are a whole
       * radius apart, so re-anchoring an existing hole would move it. New
       * holes take the centroid; saved documents keep the anchor they were
       * drilled against.
       *
       * Unlike the sketch's marker this carries no snapshot of the point. A
       * hole deliberately stores no world position — see {@link position} —
       * because upstream features move the body underneath it, and a value
       * that is never read back would be exactly that stale world point.
       *
       * M01 (schema v150): `'outer-centroid'` measures from the area centroid
       * of the face's OUTER boundary loop alone (see
       * `FaceGeometry.outerCentroid`). The full area centroid moves whenever
       * another hole is drilled into or resized on the face, so a hole typed
       * at a 10 mm inset drifted by every hole drilled before it. New holes
       * take this anchor; `'centroid'` and absent remain what they always
       * were, so a saved hole never moves.
       */
      positionAnchor?: 'centroid' | 'outer-centroid';
      /**
       * M01 (schema v64): drill one bore, of this same size and depth, at
       * each of these point entities of an earlier sketch whose plane is
       * parallel to the entry face, each point dropped onto the face along
       * its normal. A point moved in its sketch carries its bore with it.
       * Present, `position` and `positionAnchor` are stored but not read.
       */
      points?: HolePoints;
      /**
       * M01 (schema v65): the standard size the bore is drilled to. Its
       * table gives the diameter, converted to the document's units, so
       * `diameter` is then stored (as that value) but not read.
       */
      standard?: HoleStandard;
      /**
       * M01 (schema v66): tapped with its standard's thread; only on a hole
       * whose `standard` is a tap drill.
       */
      tapped?: HoleTapped;
    }
  | {
      /**
       * M14 (schema v40): an involute spur, helical or herringbone gear,
       * internal (ring) gear or straight rack, built by the kernel's gear
       * generator; schema v41 adds straight bevel gears, schema v42 worms
       * and worm wheels, schema v44 double-enveloping worms and schema v45
       * their wheels.
       *
       * Without `targetBodyId` the gear is a new body: its first cap is
       * centered on `origin`, it extrudes `faceWidth` along `axis`, and its
       * first tooth points along `xDirection` turned `phaseDeg` about the
       * axis (a rack runs along `xDirection` with its teeth pointing along
       * `axis × xDirection`).
       *
       * With `targetBodyId` the teeth are cut into that body's cylindrical
       * face (`faceHash`, anchored by `faceReference`): a boss takes external
       * teeth, a bore internal ones, and the body is consumed. They run the
       * whole face unless `faceWidth`, `offset` or `anchor` (schema v55)
       * place them over part of it, leaving the cylinder beside them as
       * collars.
       */
      featureKind: 'gear';
      gearType: GearType;
      /**
       * How `pitch` is read: a module (length), a circular pitch (length) or
       * a diametral pitch (teeth per inch of pitch diameter, a number, in
       * every unit system). Stored as entered and never converted.
       */
      sizing: GearSizing;
      /**
       * The tooth size. Absent only on a cylinder with `fit`
       * `'keep-diameter'`, where the kernel solves the module from the
       * cylinder's diameter.
       */
      pitch?: ParamValue;
      /** The tooth count; a worm's or enveloping worm's thread starts. */
      teeth: ParamValue;
      /**
       * Along the axis. Required on a new body. Teeth on a body (schema v55):
       * the teeth's length along the face; absent runs from `offset` to the
       * face's far end.
       */
      faceWidth?: ParamValue;
      /**
       * Teeth on a body (schema v55): distance from `anchor` to the teeth's
       * near end; absent is 0.
       */
      offset?: ParamValue;
      /**
       * Teeth on a body (schema v55): which end of the face `offset` is
       * measured from. Absent is `'start'`, the face's lower end along its
       * axis.
       */
      anchor?: ThreadAnchor;
      /** Degrees; absent is 20. */
      pressureAngleDeg?: ParamValue;
      /** Profile shift coefficient; absent is 0. */
      profileShift?: ParamValue;
      /** Circumferential tooth thinning at the pitch circle; absent is 0. */
      backlash?: ParamValue;
      /** Multiples of the module; absent are the ISO 53 1.0, 1.25, 0.38. */
      addendum?: ParamValue;
      dedendum?: ParamValue;
      rootFillet?: ParamValue;
      /** Turn of the first tooth about the axis, degrees; absent is 0. */
      phaseDeg?: ParamValue;
      /**
       * Helix angle at the pitch circle, degrees in [0, 45]; absent or 0 is a
       * spur gear. Above 0 the gear is helical (ISO 21771): `pitch`, the
       * pressure angle and the coefficients are normal-section values, and
       * the teeth wind `hand` along the axis. Racks take none.
       */
      helixAngleDeg?: ParamValue;
      /**
       * A helical gear's hand: a right hand turns counter-clockwise about
       * `axis` as it advances along it. Absent is `'right'`. A herringbone
       * gear's hand is that of its start half.
       */
      hand?: GearHand;
      /**
       * Herringbone (double helical): the hand reverses at the middle of the
       * face width, so the far cap lines up with the start cap. Needs a helix
       * angle above 0. Absent is a single helix.
       */
      herringbone?: boolean;
      /**
       * Bevel gears: the mating gear's tooth count, which with the shaft
       * angle sets the pitch cone (`tan δ = sin Σ / (z₂/z₁ + cos Σ)`).
       * Required on a bevel gear. A bevel gear's `pitch`, pressure angle,
       * addendum and dedendum are heel (outer end) values, its `faceWidth`
       * runs along the pitch cone, and its teeth taper from the first cap
       * (the heel) toward the cone apex along `axis`.
       */
      mateTeeth?: ParamValue;
      /** Bevel gears: angle between the two gears' axes, degrees; absent is 90. */
      shaftAngleDeg?: ParamValue;
      /**
       * Worms and worm wheels: the worm's diameter factor `q`, its pitch
       * diameter over the module. With the worm's starts `z₁` it sets the
       * lead angle, `tan γ = z₁ / q` (at most 45°). Required on both.
       *
       * A worm (ISO/TR 10828 ZI form) is a thread of `teeth` starts whose
       * `pitch` is the axial module and whose `faceWidth` is its length; its
       * `backlash` thins the thread along the axis, and `hand` sets which way
       * it winds. A worm wheel is the helical gear that meshes with it at
       * 90°: `teeth` teeth, the worm's starts as `mateTeeth`, the worm's
       * `pitch`, pressure angle, coefficients and `hand`, and helix angle γ.
       * The pair touches at points (a crossed helical drive), not along
       * lines as a hobbed throated wheel would.
       */
      diameterFactor?: ParamValue;
      /*
       * Enveloping worms (schema v44, `gearType: 'enveloping-worm'`): a
       * double-enveloping (Hindley) worm whose hourglass wraps the wheel of
       * `mateTeeth` teeth it drives. `teeth` holds its starts, `pitch` is the
       * module (the wheel's, and the worm's axial module at the throat),
       * `diameterFactor` its throat pitch diameter over the module,
       * `faceWidth` its length centered on the throat, and `pressureAngleDeg`
       * the angle of the wheel's straight flanks. Its thread is the surface
       * those flanks sweep as the wheel and worm turn together; the wheel
       * itself is the enveloping wheel below.
       */
      /**
       * Enveloping wheels (schema v45, `gearType: 'enveloping-wheel'`): the
       * wheel a double-enveloping worm of `mateTeeth` starts, this
       * `diameterFactor` and `wormLength` drives; `teeth` are its own teeth
       * and `faceWidth` its face, with the worm across its middle. In the
       * mid-plane its teeth are exactly the straight-sided teeth that cut
       * the worm; off it they are fitted inside what that worm, used as a
       * hob, would leave. Its tips follow the throat across the middle and
       * stand at `outsideDiameter` (absent: the throat diameter plus one
       * module) either side.
       */
      wormLength?: ParamValue;
      /**
       * Worm wheels (schema v43): build the wheel on a throated blank. Across
       * the throat, centred on the face width where the worm sits, its tips
       * follow the torus about the worm's axis that keeps the worm's root
       * clearance; either side they stand at `outsideDiameter`. The flanks
       * stay the crossed helical wheel's, so contact is still at points.
       * Absent is a plain (cylindrical-tip) wheel.
       */
      throated?: boolean;
      /**
       * Throated worm wheels and enveloping wheels: the outside diameter
       * beside the throat; absent is the throat diameter plus one module.
       */
      outsideDiameter?: ParamValue;
      /** New bodies: placement, see above. */
      origin?: ParametricVector3;
      axis?: ParametricVector3;
      xDirection?: ParametricVector3;
      /** New external, bevel and worm gears: concentric bore diameter. */
      boreDiameter?: ParamValue;
      /** New internal gears: outer rim diameter (required). */
      rimDiameter?: ParamValue;
      /** New racks: root line to back face; absent is two modules. */
      backDepth?: ParamValue;
      /** Teeth on a cylinder: the consumed body and its cylindrical face. */
      targetBodyId?: BodyId;
      faceHash?: number;
      faceReference?: FaceTopologyReferenceV5;
      /**
       * Teeth on a cylinder: keep the cylinder's diameter as the tip (or
       * inner tip) diameter, or use `pitch`. Absent is `'keep-diameter'`.
       */
      fit?: GearFit;
    }
  | {
      /**
       * Schema v53: a screw thread modeled on a body's cylindrical face
       * (`faceHash`, anchored by `faceReference`). A boss takes an external
       * thread, a bore an internal one; the kernel reads which from the face.
       * The body is consumed and the threaded body replaces it.
       *
       * Every size field may be absent, and the face supplies it at build:
       * - `majorDiameter` absent: an external thread's major diameter is the
       *   boss; an internal thread takes the ISO 261 coarse size whose tap
       *   drill (D − P) is nearest the bore.
       * - `pitch` absent: the ISO 261 coarse pitch for that diameter.
       * - `depth`, `crestWidth` and the flank angles: required for a
       *   `'custom'` profile, ignored by the others, which derive them from
       *   the pitch.
       *
       * `clearance` shifts the whole profile radially for a printed fit:
       * inward on a boss, outward in a bore. Where the face cuts into the
       * thread (a bore drilled larger than the thread's minor diameter, a
       * boss smaller than its major diameter) the crest is truncated flat.
       */
      featureKind: 'thread';
      targetBodyId: BodyId;
      faceHash: number;
      faceReference?: FaceTopologyReferenceV5;
      profile: ThreadProfile;
      majorDiameter?: ParamValue;
      pitch?: ParamValue;
      /** Custom profiles: crest to root, radial. */
      depth?: ParamValue;
      /** Custom profiles: axial width of the crest flat; 0 is sharp. */
      crestWidth?: ParamValue;
      /**
       * Custom profiles: flank angles from the plane across the axis,
       * degrees in [0, 75]; the upper flank faces the face's far end.
       */
      upperFlankAngleDeg?: ParamValue;
      lowerFlankAngleDeg?: ParamValue;
      /** Radial allowance for a printed fit; absent is 0. */
      clearance?: ParamValue;
      /** Thread starts; absent is 1. The lead is starts × pitch. */
      starts?: ParamValue;
      /** Absent is `'right'`. */
      hand?: ThreadHand;
      /** Axial length; absent runs the rest of the face from `offset`. */
      length?: ParamValue;
      /** Distance from `anchor` to the thread's near end; absent is 0. */
      offset?: ParamValue;
      /** Absent is `'start'`, the face's lower end along its axis. */
      anchor?: ThreadAnchor;
      /** Turn of the thread's start about the axis, degrees; absent is 0. */
      phaseDeg?: ParamValue;
      /**
       * Chamfer the thread's end at the face's start (its lower end along
       * its axis) or at its far end: a cone from just inside the root tapers
       * the first turn out instead of leaving a full-depth wedge. A
       * chamfered end must run to that end of the face. Absent is plain.
       */
      chamferStart?: boolean;
      chamferEnd?: boolean;
      /**
       * The end cone's angle from the axis, degrees, for a chamfer or a
       * runout; absent is 45.
       */
      chamferAngleDeg?: ParamValue;
      /**
       * Schema v57: run the thread out at its start or end: a cone from the
       * crest at that end plane down to the root, so the groove fades out
       * against the collar a thread stopping short of the face leaves (or a
       * shoulder the face ends on) with no undercut. An end takes a chamfer
       * or a runout, not both. Absent is plain.
       */
      runoutStart?: boolean;
      runoutEnd?: boolean;
      /**
       * Schema v57, `'npt'` and `'bspt'` profiles only: the nominal pipe
       * size, which sets the pitch, the gauge-plane diameter and the thread
       * length taken when `length` is absent. Absent takes the size the
       * face is nearest: a boss its pipe, a bore its minor diameter. A pipe
       * thread's fitting end is the end it starts at (`anchor`): a boss
       * tapers small toward it, a bore opens large at it.
       */
      pipeSize?: PipeThreadSize;
    }
  | {
      /**
       * M17 (schema v69): a standard part, generated as a new body from its
       * standard's table (`standard-parts.ts`): a screw, nut, washer,
       * threaded insert, dowel pin or deep groove ball bearing. Threads are
       * modeled by the M15 thread generator and an insert's knurl by the M14
       * gear generator. Nothing is consumed.
       *
       * Placement: `origin` is the part's seat and `axis` points the way it
       * goes in. A screw's head stands behind the origin and its shank runs
       * along `axis` (a countersunk head sinks along it from the origin, its
       * top on the origin); a nut, washer, insert, dowel pin or bearing runs
       * from the origin along `axis` for its height. `xDirection` turns a
       * hex about the axis; absent is a deterministic perpendicular.
       */
      featureKind: 'standard-part';
      partKind: StandardPartKind;
      system: StandardPartSystem;
      size: StandardPartSize;
      /** Screws only; absent is `'socket'`. */
      head?: StandardScrewHead;
      /**
       * Screws and dowel pins: the nominal length (under the head, or
       * overall on a countersunk screw). Required on them, refused on the
       * others, whose table fixes their height.
       */
      length?: ParamValue;
      origin: ParametricVector3;
      axis: ParametricVector3;
      xDirection?: ParametricVector3;
      /**
       * M17 slice 2 (schema v71): the M01 hole the part is inserted into.
       * The part then stands in every bore that hole drills (one solid
       * each), on the bore's seat (a counterbore's floor, the entry face,
       * or a countersunk head's top on the entry face) along the bore, and
       * follows the hole when it moves. `origin` and `axis` keep where it
       * stood when inserted. Without `length`, a screw or dowel pin takes
       * the preferred length matched to the hole
       * (`matchedStandardLengthMm`). The hole must be earlier in history,
       * and must take the part's size (`standardPartForHole`).
       */
      hole?: { featureId: FeatureId };
      /**
       * M17 (schema v72), screws, nuts and threaded inserts: how the thread
       * is built. `'simplified'` leaves it uncut, the shank or bore the plain
       * cylinder a drawing shows (and an insert without its knurl), so many
       * fasteners stay light to build and draw; the designation still names
       * the thread. Absent is `'modeled'`, the M15 thread.
       */
      thread?: StandardPartThread;
    }
  /**
   * M16 (schema v58): a sheet-metal part. The sketch cells in `profiles`
   * are the flat blank, `thickness` thick; every bend in `bends` folds it
   * about a line drawn on that blank. The feature owns one new body. See
   * {@link SheetMetalFeatureFields} and `docs/plans/sheet-metal-plan.md`.
   */
  | ({ featureKind: 'sheet-metal' } & {
      // Mapped, not the interface itself, so the member stays assignable to
      // `Record<string, unknown>` like every other feature's data.
      [K in keyof SheetMetalFeatureFields]: SheetMetalFeatureFields[K];
    })
  | {
      featureKind: 'split';
      /** Consumed: the two halves replace the input body. */
      targetBodyId: BodyId;
      plane: ModelingPlaneReference;
      /**
       * The half on the side the plane normal points away from. The
       * feature's own `bodyId` names the positive half; a `FeatureNode`
       * carries one body, so the second travels in the data, mirroring how
       * `targetBodyIds` carries body references.
       */
      secondBodyId: BodyId;
      /**
       * M11 (schema v24): leave the input body live beside the two halves.
       * Absent consumes it, as every split before v24 did; only `true` is
       * stored, so a cleared choice is the absent field, never `false`.
       */
      keepOriginal?: true;
      /**
       * M11 (schema v170): further cutting tools after `plane`, in order,
       * all applied in this one step. Absent (never empty) is the one-plane
       * Split every older document holds.
       */
      tools?: ModelingPlaneReference[];
      /**
       * M11 (schema v170), present exactly when `tools` is: every piece the
       * tools cut, in piece order (see {@link SplitPiece}). `pieces[0]` is
       * the feature's own `bodyId` and `pieces[1]` is `secondBodyId`; the
       * rest are bodies of their own, so each piece keeps its id and name
       * through every rebuild.
       */
      pieces?: SplitPiece[];
    }
  | {
      featureKind: 'shell';
      targetBodyId: BodyId;
      openingFaceHashes: number[];
      openingFaceReferences?: FaceTopologyReferenceV5[];
      /** Positive inward wall thickness; the source outer envelope is retained. */
      thickness: ParamValue;
    }
  | {
      featureKind: 'solid-offset';
      targetBodyId: BodyId;
      /** Positive values offset every face outward. */
      distance: ParamValue;
    }
  | {
      /**
       * M06 (schema v101): a rib or web from an open profile, joined to the
       * body it braces. `parallel` fills from the profile to the body within
       * the sketch plane, its thickness across the plane; `normal` thickens
       * the profile within the plane and runs it along the sketch normal
       * until it meets the body. The material is exactly the region the
       * profile and the body close off: one that never closes (the profile
       * does not reach the body) is refused by name, never extended to a
       * guess.
       */
      featureKind: 'rib';
      targetBodyId: BodyId;
      /** An open chain of lines and arcs in one sketch. */
      profile: SketchPathReference;
      thickness: ParamValue;
      /** Where the thickness lies: about the profile, or wholly to a side. */
      thicknessSide: 'symmetric' | 'first' | 'second';
      direction: 'parallel' | 'normal';
      /**
       * Absent: the side of the profile (`parallel`) or the way along the
       * sketch normal (`normal`) that closes against the body, the left or
       * along the normal when both do. True: the other one.
       */
      flip?: boolean;
    }
  | {
      /**
       * M12 (schema v111): sketch regions wrapped onto a cylindrical face,
       * preserving arc length, and embossed out of it or engraved into it,
       * leaving one body. The sketch lies in a plane parallel to the face's
       * axis; a region lands on the cylinder under where it is drawn, turned
       * about the axis by `rotationDeg` and moved along it by `axialOffset`.
       */
      featureKind: 'wrap';
      targetBodyId: BodyId;
      /** The cylindrical face, by its schema-v5 lineage. */
      faceReference: FaceTopologyReferenceV5;
      sketchId: SketchId;
      profiles: SketchProfileReference[];
      /** Radial depth: how far an emboss stands out or an engrave cuts in. */
      depth: ParamValue;
      mode: 'emboss' | 'engrave';
      rotationDeg?: ParamValue;
      axialOffset?: ParamValue;
    }
  | {
      featureKind: 'draft';
      targetBodyId: BodyId;
      faceHashes: number[];
      faceReferences?: FaceTopologyReferenceV5[];
      pullDirection: ParametricVector3;
      neutralPoint: ParametricVector3;
      angleDeg: ParamValue;
    }
  | {
      featureKind: 'thicken';
      targetBodyId: BodyId;
      faceHash: number;
      faceReference?: FaceTopologyReferenceV5;
      thickness: ParamValue;
    }
  | {
      featureKind: 'fillet';
      targetBodyId: BodyId;
      edgeHashes: number[];
      edgeReferences?: EdgeTopologyReferenceV5[];
      /**
       * The rolling-ball radius, and — when {@link endRadius} is present —
       * the radius at the start of each selected edge.
       */
      radius: ParamValue;
      /**
       * Variable-radius fillet: the radius at the far end of each selected
       * edge, in that edge's own direction. Absent means the constant-radius
       * fillet every earlier document stored, which still runs through the
       * constant blend entry point and replays unchanged.
       */
      endRadius?: ParamValue;
      /**
       * How the radius runs between `radius` and `endRadius`. Only read when
       * `endRadius` is present; absent reads as `'linear'`.
       */
      radiusLaw?: VariableFilletLaw;
      /**
       * M03 (schema v151): the radius at named ends of the selected edges,
       * overriding `radius` and `endRadius` there; see
       * {@link FilletVertexRadius}. Only with `endRadius`.
       */
      vertexRadii?: FilletVertexRadius[];
      /**
       * M03 (schema v152): interior radii along every selected edge; see
       * {@link FilletRadiusStation}. Only with `endRadius`.
       */
      radiusStations?: FilletRadiusStation[];
      /**
       * M03 (schema v151): for each selected edge, whether the kernel ran it
       * from witness end 0 to end 1 when `vertexRadii` or `radiusStations`
       * were set. Present exactly when either is.
       */
      edgeRuns?: boolean[];
    }
  | {
      featureKind: 'chamfer';
      targetBodyId: BodyId;
      edgeHashes: number[];
      edgeReferences?: EdgeTopologyReferenceV5[];
      distance: ParamValue;
      /**
       * Distance-angle chamfer: `distance` lands on the first adjacent face
       * and the bevel leaves it at this angle (degrees, strictly between 0
       * and 90). Absent means the symmetric 45° chamfer with `distance` on
       * both faces, which is what every earlier document stored.
       */
      angleDeg?: ParamValue;
      /**
       * Asymmetric chamfer: the setback measured on the SECOND of the two
       * faces each selected edge borders, with `distance` on the first. The
       * pair's order is the kernel's own edge-to-face order, which the
       * published `EdgeTopology.adjacentFaceHashes` deliberately sorts away —
       * the two setbacks are told apart in the viewport preview and swapped
       * from the form, not named from stored data.
       *
       * Absent means the symmetric chamfer. Mutually exclusive with
       * `angleDeg`: both express the same asymmetry and a document carrying
       * the two is refused rather than silently resolved one way.
       */
      distance2?: ParamValue;
    }
  | {
      featureKind: 'pattern';
      targetBodyId: BodyId;
      patternKind: PatternKind;
      count: ParamValue;
      axis: AxisId;
      spacing: ParamValue;
      angleDeg: ParamValue;
      /**
       * Linear patterns only: an arbitrary repeat direction that overrides
       * `axis` when present. Normalized at rebuild; a near-zero vector is a
       * feature error rather than a guess.
       */
      direction?: ParametricVector3;
      /** Grid patterns: the second repeat axis. Absent reads as 'y'. */
      axis2?: AxisId;
      /** Grid patterns: spacing along `axis2`. Absent reads as `spacing`. */
      spacing2?: ParamValue;
      /** Grid patterns: instance count along `axis2`. Absent reads as `count`. */
      count2?: ParamValue;
      /**
       * R01 (schema v28), circular patterns only: turn the copies about a
       * datum axis, through its own origin, instead of the world `axis`
       * through the origin. Absent is the world axis every older pattern uses.
       */
      axisRef?: DatumAxisRef;
      /**
       * M02 (schema v62): repeat these features instead of the whole body.
       * Each is a hole or an add/cut extrude made earlier in history on the
       * body chain `targetBodyId` ends; its copies are cut into (or added
       * onto) `targetBodyId`, whose original already holds the features
       * themselves. Absent is the whole-body pattern.
       */
      sourceFeatureIds?: FeatureId[];
      /**
       * M02 (schema v62): the copies left out, by instance label: `"3"` for
       * a linear or circular pattern's fourth, `"1-2"` for a grid's column 1,
       * row 2. The original (`"0"`, `"0-0"`) is never one. Labels stay with
       * their place, so skipping one never renames the others.
       */
      skippedInstances?: string[];
      /**
       * M02 (schema v63), `patternKind: 'points'` only, and required there:
       * one copy at each of these point entities of an earlier sketch,
       * translated from `referencePointId`, the point the original stands
       * on, which makes no copy. A copy's instance label is its point's id,
       * so adding or removing another point renames no copy. `count`,
       * `axis`, `spacing` and `angleDeg` are stored but not read.
       */
      points?: PatternPoints;
      /**
       * M02 (schema v112), `patternKind: 'path'` only, and required there:
       * `count` instances, the original's included, `spacing` apart by arc
       * length along this sketch path from its start. `axis` and `angleDeg`
       * are stored but not read.
       */
      path?: PatternPath;
      /**
       * M02 (schema v119), `patternKind: 'mirror'` only, and required
       * there: the plane the one copy is reflected in, a datum plane or a
       * stored origin and normal, as Mirror takes it. `count` (2), `axis`,
       * `spacing` and `angleDeg` are stored but not read.
       */
      mirrorPlane?: ModelingPlaneReference;
      /**
       * M02 (schema v116), `patternKind: 'linear'` only: `'total'` reads
       * `spacing` as the distance from the original to the last copy, so
       * the copies stand `spacing / (count − 1)` apart and a changed count
       * keeps the row's length. Absent is the spacing between copies.
       */
      spacingMode?: 'total';
      /**
       * M02 (schema v163), `patternKind: 'circular'` only: `'uniform'`
       * moves each copy round the ring without turning it, so it keeps the
       * original's orientation: copy `i` is translated by where the turn
       * carries the centre of the original's bounding box (the repeated
       * features' tools at their place, for a feature pattern). `'rotated'`,
       * like absent, turns each copy with the ring.
       */
      orientation?: PatternOrientation;
      /**
       * M02 (schema v163), `patternKind: 'grid'` only: a third repeat axis,
       * present exactly with `count3` and `spacing3`. Copies in the first
       * layer keep their `"c-r"` labels; layer `k` (k ≥ 1) is labelled
       * `"c-r-k"`, so adding or removing the third axis renames no copy.
       */
      axis3?: AxisId;
      /** M02 (schema v163): spacing along `axis3`. */
      spacing3?: ParamValue;
      /** M02 (schema v163): instance count along `axis3`, the first layer's included. */
      count3?: ParamValue;
      /**
       * M02 (schema v163), with `axis3` only: `'total'` reads `spacing3` as
       * the distance from the first layer to the last. Absent is the
       * spacing between layers.
       */
      spacingMode3?: 'total';
    }
  | {
      featureKind: 'direct-edit';
      targetBodyId: BodyId;
      operation: DirectEditOperation;
    }
  | {
      featureKind: 'imported-mesh';
      artifactId: ArtifactId;
      sourceName: string;
      triangleCount: number;
      /**
       * Flat xyz triples in document units, embedded. Written by imports
       * that predate `meshPayloadRef`, and still by the fallback when this
       * browser denies blob storage. Like `stepText`, never migrated into the
       * reference form. Present exactly when `indices` is, and exactly when
       * `meshPayloadRef` is not.
       */
      vertices?: number[];
      /** Triangle vertex indices, embedded alongside `vertices`. */
      indices?: number[];
      /**
       * Content-addressed alternative to `vertices`/`indices`: the SHA-256 of
       * the canonical payload (`encodeImportedMeshPayload`) holding the same
       * triangles in document units. The bytes live in the source blob store
       * and in the `mesh-payload` artifact named by `artifactId`, so neither
       * this node, its `import.mesh` command nor its undo entry repeats the
       * mesh. Schema v17 keeps clients that only understand embedded meshes
       * from accepting this document and silently omitting its imported body.
       */
      meshPayloadRef?: ImportedSourceReference;
      /**
       * v52: the unit this mesh's numbers were read in, for a file that
       * stated none (STL, OBJ, PLY), as chosen at import or settled by the
       * unitless-import preference. The vertices are already converted to
       * document units, so this changes no geometry; it records the one
       * assumption a 25.4x mistake hides behind. Absent for files that
       * declare their unit and for imports saved before v52.
       */
      assumedUnits?: UnitSystem;
      /**
       * I03 (schema v153): the unit the triangles behind `meshPayloadRef`
       * are stored in. Absent means the document's `units`, which is what
       * every payload written before v153 holds. A stored-unit conversion
       * sets it instead of rewriting the payload, which would mean a new
       * blob, a new SHA-256 and, for an encrypted project, a re-encryption;
       * the kernel scales the triangles by
       * `millimetresPerUnit(payloadUnits) / millimetresPerUnit(units)` as it
       * loads them.
       *
       * Only valid alongside `meshPayloadRef`. Embedded `vertices` are always
       * in document units and a conversion scales them directly; this field
       * never applies to them. Unlike `assumedUnits` it changes geometry.
       */
      payloadUnits?: UnitSystem;
    }
  | {
      featureKind: 'imported-step';
      artifactId: ArtifactId;
      sourceName: string;
      /**
       * ISO 10303-21 source embedded in the document, for deterministic
       * offline rebuilds. Written by imports that predate `stepSourceRef`,
       * and still by the fallback when this browser denies blob storage —
       * capped at 12 MB on both paths. The cloud path externalises it into a
       * project asset and restores it on load, so a document in hand always
       * carries the text.
       *
       * Deliberately never migrated into `stepSourceRef`. The embedded form
       * is the more portable of the two: the document carries everything a
       * rebuild needs and it syncs, while a reference is only resolvable
       * where something can produce bytes matching its checksum. Rewriting
       * one into the other on load would strand the source on whichever
       * device did it until the bytes were archived, and — being a change to
       * canonical content that no user made — would leave an untouched
       * project reading as diverged. See `listLocalOnlyImportSources`. The
       * one exception is content about to join an encrypted project, which
       * takes no embedded file and archives the bytes as part of that save
       * (`referenceEmbeddedImports`).
       *
       * Exactly one of the two fields is present.
       */
      stepText?: string;
      /**
       * Content-addressed alternative to `stepText`, written by imports that
       * could reach the blob store. This is what keeps a document a few
       * hundred bytes while its source runs to hundreds of megabytes.
       */
      stepSourceRef?: ImportedSourceReference;
      /**
       * Partial import: zero-based indices into the file's DECLARED solid
       * order (the stable order the reader reports, before unreadable solids
       * are dropped — the same numbering the import diagnostics use). Absent
       * means every solid, and a set naming every declared solid is
       * equivalent to absent. Selected indices that turn out unreadable are
       * still dropped with the usual warning.
       */
      solidIndices?: number[];
      /**
       * I02 (schema v96): which reader numbers `solidIndices`. Absent is the
       * flat body reader every earlier import used: one solid per B-rep
       * definition, unplaced. `'structure'` is the product-structure reader:
       * one solid per placed occurrence, in product-tree order, so an
       * assembly's parts land where it places them.
       */
      stepReader?: 'structure';
      /** Exact, measured separation of raised planar lettering. Source bytes
       * remain immutable; every rebuild re-verifies the selected footprints. */
      planarEmboss?: {
        part: 'base' | 'text';
        selection: PlanarEmbossSelection;
        /** Fixed rigid moves in which the selection was measured. Rebuild
         * verifies the positioned source but returns the separated raw source;
         * ordinary transform features still perform the actual placement. */
        sourcePlacement?: Transform3D[];
      };
    };

/**
 * A content-addressed pointer to import source bytes held outside the
 * document — in the browser's blob store locally and in R2 when synced. The
 * checksum is the identity: any store that can produce bytes hashing to
 * `checksumSha256` can satisfy the reference, which is what lets a document
 * stay a few hundred bytes while its source runs to hundreds of megabytes.
 */
export interface ImportedSourceReference {
  marker: 'openzcad-source-ref';
  version: 1;
  hashAlgorithm: 'sha256';
  /** Lowercase hex SHA-256 of the raw source bytes. */
  checksumSha256: string;
  /** Byte length of the raw (uncompressed) source. */
  logicalBytes: number;
}

export function isImportedSourceReference(
  value: unknown
): value is ImportedSourceReference {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    record.marker === 'openzcad-source-ref' &&
    record.version === 1 &&
    record.hashAlgorithm === 'sha256' &&
    typeof record.checksumSha256 === 'string' &&
    /^[0-9a-f]{64}$/.test(record.checksumSha256) &&
    typeof record.logicalBytes === 'number' &&
    Number.isSafeInteger(record.logicalBytes) &&
    record.logicalBytes >= 0
  );
}

export interface FeatureNode extends BaseNode {
  kind: 'feature';
  featureId: FeatureId;
  featureKind: FeatureKind;
  bodyId?: BodyId;
  data: FeatureData;
}

export interface BodyNode extends BaseNode {
  kind: 'body';
  bodyId: BodyId;
  featureId: FeatureId;
  bodyType: 'solid' | 'mesh-reference';
  representationSource: 'brep' | 'step-import' | 'mesh-import';
  exportableStep: boolean;
}

export type DocumentNode =
  | ProjectNode
  | AssemblyNode
  | PartNode
  | ParameterNode
  | SketchNode
  | SketchObjectNode
  | FeatureNode
  | BodyNode;

/**
 * Display/derived triangle mesh. Typed arrays, deliberately: these live only
 * in `derived.bodyRepresentations`, which every serializer strips
 * (`withoutDerivedProjection`) and every rebuild reconstructs, so they never
 * meet JSON — and as typed arrays they cross the worker boundary without
 * per-element boxing and feed three.js buffer attributes without a copy.
 * Canonical mesh data that IS persisted (the `imported-mesh` feature payload)
 * stays `number[]` for exactly the inverse reason.
 */
export interface MeshGeometry {
  kind: 'mesh';
  /** Flat xyz triples in document units. */
  vertices: Float32Array;
  /** Triangle vertex indices. */
  indices: Uint32Array;
}

export interface BoundingBox {
  min: Vector3;
  max: Vector3;
}

export interface FaceTopology {
  topologyId: string;
  hash: number;
  reference?: FaceTopologyReferenceV5;
  triangleStart: number;
  triangleCount: number;
  /** Exact surface measurements supplied by the browser geometry kernel. */
  geometry?: FaceGeometry;
}

/**
 * Which recognizer proved a feature.
 *
 * Absent means the exact kernel-neutral recognizer, which has always published
 * holes, counterbores, countersinks, bosses and tapers, and whose proofs back
 * the coordinated direct-edit operations.
 *
 * `kernel-recognized` marks a family that recognizer does not publish, where
 * the geometry kernel's own recognizer supplied the candidate and the adapter
 * verified it against exact surfaces before publishing. Those features are
 * read-only: no coordinated edit operation may bind to one.
 */
export type RecognizedImportedFeatureProvenance = 'kernel-recognized';

interface RecognizedImportedFeatureBase {
  /** Canonical face used to re-run the proof during exact rebuild. */
  seedFaceHash: number;
  seedFaceReference?: FaceTopologyReferenceV5;
  /** All faces consumed by the proof, used to suppress weaker overlapping hints. */
  participatingFaceHashes: number[];
  /** Set only on read-only families; absent on every exactly proved feature. */
  provenance?: RecognizedImportedFeatureProvenance;
}

interface RecognizedImportedHoleBase extends RecognizedImportedFeatureBase {
  openingPoint: Vector3;
  /** Unit direction from the opening into the body. */
  axisDirection: Vector3;
}

/** Bounded exact imported-feature proofs published with derived topology. */
export type RecognizedImportedFeature =
  | (RecognizedImportedHoleBase & {
      kind: 'blind-cylindrical-hole';
      diameter: number;
      depth: number;
    })
  | (RecognizedImportedHoleBase & {
      kind: 'counterbore';
      boreDiameter: number;
      counterboreDiameter: number;
      counterboreDepth: number;
      totalDepth: number;
      entryChamfered: boolean;
    })
  | (RecognizedImportedHoleBase & {
      kind: 'countersink';
      boreDiameter: number;
      sinkDiameter: number;
      angleRadians: number;
      countersinkDepth: number;
      totalDepth: number;
    })
  | (RecognizedImportedFeatureBase & {
      kind: 'cylindrical-boss';
      diameter: number;
      height: number;
    })
  | (RecognizedImportedFeatureBase & {
      kind: 'prismatic-pocket';
      depth: number;
    })
  | (RecognizedImportedFeatureBase & {
      kind: 'conical-taper';
      referenceRadius: number;
      oppositeRadius: number;
      length: number;
      angleRadians: number;
    })
  | (RecognizedImportedFeatureBase & {
      kind: 'fillet-band';
      /** Exact blend radius of the rolling ball that made the band. */
      radius: number;
      /** Exact length of the band's straight tangent contact with its walls. */
      length: number;
      /** `concave` rounds an internal corner, `convex` an external edge. */
      sense: 'concave' | 'convex';
    });

/**
 * Whether a recognized feature is read-only. A read-only feature is published
 * for reading and reasoning only: it carries no exact proof of the kind the
 * coordinated direct-edit operations replay, so nothing may bind an edit to it.
 */
export function isReadOnlyRecognizedImportedFeature(
  feature: Pick<RecognizedImportedFeature, 'provenance'>
): boolean {
  return feature.provenance !== undefined;
}

/**
 * Whether {@link FaceGeometry.area} is the true area or an approximation.
 *
 * `kernel.faceArea` takes a deflection parameter, which reads as "approximate
 * everywhere". It is not: measured against closed forms on the pinned build
 * (test/measurement-provenance.test.ts), analytic curved surfaces come back at
 * machine precision, and so do planar faces bounded entirely by straight
 * edges — including non-convex ones, where an L-shaped face reads exactly 300.
 *
 * A plane bounded by any curve is the exception, and the deflection does not
 * govern it: the boundary is inscribed with a FIXED 256-point polygon, so the
 * error is identical at every deflection and every scale. The sign follows
 * which side the curve bounds — a disc cap reads 1.004e-4 low, while a plate
 * with a bore reads 5.183e-6 HIGH, because the inscribed hole is smaller than
 * the true one and leaves more material behind.
 */
export type FaceAreaProvenance =
  /** Closed form or exact polygon; trustworthy to machine precision. */
  | 'exact'
  /** A curved boundary inscribed with a fixed point count. */
  | 'sampled';

/**
 * Per-face on-demand recognition of one imported STEP face.
 *
 * Phase D of the imported STEP edit plan wires the existing
 * `recognizeImportedFeature` module through a lazy geometry-worker query into
 * the Inspector. The result rides this additive payload on top of the bulk
 * `recognizedImportedFeatures` list published at rebuild: `recognized` covers
 * a face the proof consumed, while `refusal` carries the typed refusal reason
 * for a face the proof declined. Presence is the contract — a face without
 * this field was never queried, not refused.
 */
export interface FaceRecognitionSummary {
  kind: 'recognized' | 'unsupported';
  /** Recognized feature kind, present only when `kind` is `recognized`. */
  featureKind?: RecognizedImportedFeature['kind'];
  /**
   * Stable refusal reason from the recognition module, present only when
   * `kind` is `unsupported`. Never a free-text guess.
   */
  refusalReason?: RecognitionRefusalReason;
  /** Human-readable recognition outcome, shown verbatim in the Inspector. */
  message: string;
  /**
   * Display dimensions in document units (diameters, depths, lengths, angles
   * in radians) keyed by the proof's own field names, minus identity fields.
   * Recognition dimensions arrive pre-scaled by the worker that measured them.
   */
  dimensions?: Record<string, number>;
}

/** Typed refusal reasons from the imported-feature recognition module. */
export type RecognitionRefusalReason =
  | 'seed-face-missing'
  | 'work-limit-exceeded'
  | 'unsupported-surface'
  | 'partial-revolution'
  | 'blend-detected'
  | 'rib-detected'
  | 'intersection-detected'
  | 'ambiguous-twins'
  | 'incomplete-proof';

export interface FaceGeometry {
  /** Underlying surface class (plane, cylinder, cone, B-spline, ...). */
  surfaceType: string;
  area: number;
  /**
   * How far {@link area} can be trusted. Absent when the surface class is one
   * this build has not measured, which consumers must treat as "assume
   * approximate" rather than as "exact".
   */
  areaProvenance?: FaceAreaProvenance;
  /**
   * The mean of this face's VERTEX positions — not an area centroid, despite
   * being exactly reproducible and used as a topology fingerprint. For an
   * L-shaped or trimmed face it is not the centre of the face, and it is not
   * where a centre-of-mass marker belongs.
   *
   * The value is frozen: it is an ADR-011 witness input AND a direct-edit
   * authorization pin (`sourceCenter`), so changing it would invalidate
   * persisted topology hashes and refuse edits on documents that already open.
   */
  center: Vector3;
  /**
   * The planar face's AREA centroid — the point a user means by "the middle of
   * this face", and the anchor a sketch attached to the face is placed on.
   *
   * Distinct from {@link center} in exactly the cases that matter: a disc
   * bounded by one closed circular edge has a single seam vertex, so its
   * vertex mean sits on the rim. Present only for planar faces whose boundary
   * wires could be walked, which excludes NURBS-backed planes; absent means
   * "cannot answer", never "same as center".
   *
   * Exact for a straight-edged boundary. A curved boundary is inscribed with a
   * polygon dense relative to its own length, which leaves a residual far below
   * modelling tolerance but is not bit-stable across kernel versions.
   */
  centroid?: Vector3;
  /**
   * How far {@link centroid} can be trusted. Mirrors the provenance the area
   * integrator reports: `exact` only when every boundary edge is a straight
   * line, `sampled` once any curved boundary is inscribed. Present only with
   * {@link centroid}; absent on older projections, which consumers must treat
   * as "assume approximate" rather than as "exact".
   */
  centroidProvenance?: FaceAreaProvenance;
  /**
   * The area centroid of the planar face's OUTER boundary loop alone, as if
   * every inner loop (hole) were filled: the anchor a new hole's typed
   * position is measured from (M01, schema v150). Unlike {@link centroid} it
   * does not move when a hole is drilled into, resized on or removed from
   * the face. Equal to `centroid` on a face with one boundary loop. Read
   * from the kernel's own outer wire, which is walked alone, so it is
   * present whenever that wire can be walked — even on a face whose inner
   * loops cannot be, where `centroid` is absent. Exact for a straight-edged
   * outer boundary, sampled (as `centroid` is) for a curved one.
   */
  outerCentroid?: Vector3;
  /** Outward unit normal; present for exact planar surfaces. */
  normal?: Vector3;
  /**
   * The `d` in the plane's equation `n·x = d`, alongside {@link normal}.
   *
   * Present only when `normal` is, which excludes NURBS-backed planes — the
   * imported-STEP faces a raw pick most often lands on. Its whole purpose is
   * to make signed point-to-plane distance an exact client-side calculation
   * rather than a kernel round trip, so a consumer must treat the absence as
   * "cannot answer" rather than substituting a plane through the origin.
   */
  planeOffset?: number;
  /** Present for exact cylindrical surfaces. */
  radius?: number;
  diameter?: number;
  /** Axis endpoints of the trimmed cylindrical face in world coordinates. */
  axisStart?: Vector3;
  axisEnd?: Vector3;
  axialLength?: number;
  /** Exact torus centre, distinct from the frozen vertex-mean `center`. */
  torusCenter?: Vector3;
  /** Unit axis direction for an exact cone or torus when published. */
  axis?: Vector3;
  /** Exact torus ring and tube radii. */
  majorRadius?: number;
  minorRadius?: number;
  /** Exact cone apex and half-angle. */
  apex?: Vector3;
  halfAngle?: number;
  /** I01: exact sphere centre (with `radius`), distinct from `center`. */
  sphereCenter?: Vector3;
  /** Semantic surface role proven by the kernel adapter. */
  featureType?: 'through-hole' | 'blend';
  /** Rolling-ball radius for a recognized blend surface. */
  blendRadius?: number;
  /**
   * On-demand per-face recognition outcome for an imported STEP face (Phase D
   * of the imported STEP edit plan). Additive only: queried lazily through
   * the geometry worker and cached by callers, never part of the rebuild
   * payload or any ADR-011 witness input.
   */
  recognition?: FaceRecognitionSummary;
  /**
   * Identity of the exact tangency-connected blend region, derived from the
   * ADR-011 hashes of its member faces: identical in every arena and every
   * rebuild of the same geometry. Not a durable reference — it changes
   * whenever the region's geometry does.
   */
  blendRegionKey?: string;
  /** Number of exact analytic faces in {@link blendRegionKey}. */
  blendRegionFaceCount?: number;
  /** Dimension currently supported by a deterministic direct edit. */
  editableDimension?: 'diameter' | 'blendRadius';
}

export interface EdgeTopology {
  topologyId: string;
  hash: number;
  reference?: EdgeTopologyReferenceV5;
  /**
   * Length measured by the browser geometry kernel from the edge's exact
   * curve. Optional for projections produced by older adapters; consumers may
   * fall back to the sampled display polyline only when they also identify the
   * result as approximate.
   */
  length?: number;
  /**
   * Periodic B-Rep faces need topological seam edges to close their UV
   * parameterization. They remain available to the kernel for stable topology
   * identity, but are not physical feature edges and stay out of the viewport.
   */
  displayRole?: 'feature' | 'seam';
  /** Native G1 continuity verdict: a smooth boundary has no edge to bevel. */
  isSmooth?: boolean;
  /**
   * Hashes of the faces this edge bounds, sorted ascending.
   *
   * This is the kernel's own edge-to-face map translated from face handles to
   * the ADR-011 hashes `FaceTopology.hash` publishes, so a consumer can ask
   * which faces meet at an edge without a second kernel round trip. It exists
   * for topological edge-run walking and measure tools, which currently infer
   * adjacency from geometry.
   *
   * Three things it is NOT:
   *
   * - **Not a pair.** A seam edge lists its one face twice, and a non-manifold
   *   edge on a flagged STEP import lists three or more. Multiplicity is kept
   *   rather than deduplicated, because it is the raw fact and a consumer can
   *   always narrow it.
   * - **Not unique per face.** Remus builds a sphere from two same-surface
   *   hemispheres that share one exact witness, so both patches hash
   *   identically. Two edges reporting a common hash therefore do not
   *   necessarily touch the same face. This is the identity scheme failing
   *   closed as designed: a hash alone cannot pick a sphere patch. The
   *   patches' lineage references can (`primitive.sphere.face.z-max` /
   *   `z-min`, proved by the pole each trimmed patch holds).
   * - **Not sufficient for an edge run on its own.** Two edges on opposite
   *   sides of a box's top face share that face. A run also needs vertex
   *   incidence, which `vertexIds` publishes.
   */
  adjacentFaceHashes?: number[];
  /**
   * The exact curve underlying this edge, so a consumer can draw and measure
   * true geometry instead of the chords `points` samples.
   *
   * Absent when the kernel refuses the edge. Absent rather than approximate is
   * the rule for every part of this record: it is either exactly right or it
   * is not there.
   */
  curve?: EdgeCurve;
  /**
   * The two vertices this edge runs between, as `[start, end]` in the edge's
   * own direction — the same direction `points` is sampled in.
   *
   * These are the kernel's own vertex handles renumbered, not positions
   * matched to a tolerance. Two edges belong to the same run only if they
   * share a vertex, and `adjacentFaceHashes` cannot answer that: opposite
   * sides of a box's top face bound the same face and meet nowhere.
   *
   * Deriving this from geometry was measured and rejected — see
   * `test/vertex-identity.test.ts`. Quantizing display-polyline endpoints at
   * the ADR-011 1e-6 quantum produced 73 false splits across the parity
   * corpus, all on closed edges, because a closed edge's polyline is a loop
   * that begins a quarter turn away from its own vertex.
   *
   * Four things it is NOT:
   *
   * - **Not two distinct vertices.** A closed edge names one vertex twice: a
   *   cylinder's rim, a bore rim, and a torus's two zero-length degenerate
   *   edges all report `[v, v]`. The pair is kept rather than deduplicated
   *   because it is the kernel's own shape, it keeps start and end
   *   distinguishable, and `new Set(ids).size === 1` is how the fillet
   *   dispatcher already recognises a closed rim.
   * - **Not a persistent identity.** Unlike `hash`, these are dense integers
   *   assigned while walking one body's solids. They are comparable only
   *   within the same `BodyTopology`, and a rebuild may renumber them. Do not
   *   store them, key a document off them, or compare them across bodies.
   * - **Not shared between solids.** Numbering is body-wide but the handle
   *   map is rebuilt per solid, so two solids in one body — a linear pattern
   *   whose spacing equals its extent, say — never share a vertex id even
   *   where they touch exactly. That is deliberate: they are distinct
   *   topology that happens to be coincident, and a run must not walk across.
   * - **Not sufficient for an edge run on its own either.** Twelve box edges
   *   meet in pairs at eight vertices and are not one run. Shared vertex and
   *   shared face are both necessary; what makes a run is a product question
   *   about tangency on top of them.
   */
  vertexIds?: [number, number];
  /**
   * XYZ-interleaved display polyline sampled from the exact edge curve.
   * Closed feature edges repeat their first point so the viewport draws the
   * closing segment.
   */
  points: number[];
}

/**
 * An exact opposing planar pair whose stored move mode passed a non-zero
 * checkpointed rebuild before publication.
 */
export interface OpposingPlanarFacePair {
  faceAHash: number;
  faceAReference: FaceTopologyReferenceV5;
  faceBHash: number;
  faceBReference: FaceTopologyReferenceV5;
  distance: number;
  overlapArea: number;
  faceAreaA: number;
  faceAreaB: number;
  /** Outward unit normal of face A. */
  normal: Vector3;
  faceABordersBlend: boolean;
  faceBBordersBlend: boolean;
  moveMode: FaceDistanceMoveMode;
  /** The real changed distance accepted by the exact proof rebuild. */
  provenChangedDistance: number;
}

/**
 * Exact geometry for one edge's underlying curve.
 *
 * Only `type` is always present. Analytic data is published for circles alone,
 * and only after it has been checked against the edge's own sampled polyline,
 * so a consumer that finds `circle` may use it without further validation.
 *
 * Four things this record is NOT:
 *
 * - **Not a parameter range.** No `t` domain is published, and none should be
 *   added without re-measuring. The kernel's `getEdgeCurveParameters` reports
 *   the domain of the UNDERLYING curve, not the edge's trim of it: a quarter
 *   fillet arc of length 3pi/2 reports `[0, 2pi]`, and evaluating at that
 *   range's midpoint lands on the edge's own end vertex rather than its
 *   middle. A consumer handed that range would mis-draw every fillet and
 *   chamfer arc in the product. `circle` describes the full circle the edge
 *   lies on; where the edge starts and stops on it is recoverable only from
 *   `points` or the edge's vertices.
 * - **Not a swept direction.** `circle.axis` is the unoriented normal of the
 *   arc's plane, canonically signed so it does not flip between rebuilds. It
 *   says nothing about which way the edge runs, and crossing it with anything
 *   to recover a winding is meaningless.
 * - **Not a claim about the surfaces meeting at the edge.** A circular edge
 *   bounds whatever `adjacentFaceHashes` names; the curve is the intersection
 *   geometry, not either face's own axis or radius, and a fillet arc's radius
 *   is the fillet's only where the blend is tangent to both walls.
 * - **Not a completeness guarantee.** An edge with no `curve` means the kernel
 *   would not answer, not that the edge is degenerate; an edge whose `curve`
 *   has no `circle` means only that no analytic form is published for it.
 */
export interface EdgeCurve {
  /**
   * The kernel's curve-type vocabulary: `LINE`, `CIRCLE`, `ELLIPSE`,
   * `BSPLINE_CURVE`. Left open rather than closed to a union because it is the
   * kernel's word, matching `FaceGeometry.surfaceType`; a consumer should
   * compare against the case it handles and treat anything else as unknown.
   */
  type: string;
  /**
   * The full circle this edge lies on — never a subtended arc, see above.
   *
   * Published only for `type === 'CIRCLE'`. That gate is load-bearing rather
   * than cosmetic: the kernel's edge curvature measurement is silently wrong
   * for ellipses by roughly twelve orders of magnitude, reporting a radius of
   * 1.4999e12 for a true 1.5, and a record built without the gate would carry
   * plausible-shaped garbage rather than fail.
   */
  circle?: {
    center: Vector3;
    /** Unit normal of the arc's plane; unoriented, see above. */
    axis: Vector3;
    radius: number;
  };
  /**
   * I01: the full ellipse an `ELLIPSE` edge lies on, by its principal axes:
   * the point at eccentric angle t is
   * `center + majorRadius·cos t·majorAxis + minorRadius·sin t·minorAxis`.
   * Published only for `type === 'ELLIPSE'` and only when the edge's own
   * samples lie on it; like `circle`, it is never a subtended arc.
   */
  ellipse?: {
    center: Vector3;
    /** Unit direction of the major axis; its sign carries no meaning. */
    majorAxis: Vector3;
    /** Unit direction of the minor axis, perpendicular to `majorAxis`. */
    minorAxis: Vector3;
    majorRadius: number;
    minorRadius: number;
  };
  /**
   * I01: the exact NURBS of a `BSPLINE_CURVE` edge, restricted to the span
   * the edge covers. Published only for curves with at most
   * {@link MAX_PUBLISHED_BSPLINE_CONTROL_POINTS} control points, so a large
   * import's payload does not grow with free-form curves nobody projects.
   */
  bspline?: {
    degree: number;
    knots: number[];
    /** Flat `[x, y, z, …]`, one triple per control point. */
    controlPoints: number[];
    /** Absent when every weight is 1 (a non-rational curve). */
    weights?: number[];
    /** The `[start, end]` parameters of the edge on the curve. */
    span: [number, number];
  };
}

/** I01: the largest B-spline edge whose exact curve a topology publishes. */
export const MAX_PUBLISHED_BSPLINE_CONTROL_POINTS = 64;

/**
 * Runtime-only identity qualified from native construction vertex subjects.
 * This is deliberately outside TopologyReferenceV5 and the document schema:
 * stored datum sources continue to address a named edge and canonical end.
 */
export interface RuntimeVertexReference {
  kind: 'vertex';
  producingFeatureId: FeatureId;
  lineageName: string;
  witnessVersion: 1;
  witness: { position: QuantizedTopologyPoint };
}

export type RuntimeVertexUnavailableReason =
  | 'journal-unavailable'
  | 'event-budget'
  | 'unsupported-source'
  | 'ambiguous-anchor'
  | 'conflicting-anchors'
  | 'stale-evidence';

/** Exact native vertex geometry, with the same body-scoped ids edges use. */
export interface VertexTopology {
  /** Transient body/solid numbering, never a WASM handle or persisted id. */
  id: number;
  point: Vector3;
  reference?: RuntimeVertexReference;
  unavailableReason?: RuntimeVertexUnavailableReason;
}

export interface BodyTopology {
  /** Independent exact raised-profile group; it does not require an opening. */
  recognizedPlanarEmboss?: PlanarEmbossSelection;
  faces: FaceTopology[];
  edges: EdgeTopology[];
  /** Derived native points; their optional references are runtime-only. */
  vertices?: VertexTopology[];
  /** Non-overlapping exact proofs created while imported topology is live. */
  recognizedImportedFeatures?: RecognizedImportedFeature[];
  /** Bounded imported-body dimensions with a successful changed-value proof. */
  opposingPlanarFacePairs?: OpposingPlanarFacePair[];
  /**
   * The body's symmetric straight-section opening, measured by the kernel
   * adapter for imported single-solid bodies. A recognized value is the
   * measured recipe the growing-holder compiler consumes; anything else says
   * why the body cannot be grown that way.
   */
  recognizedOpening?: OpeningRecognition;
  lineageDiagnostics?: TopologyLineageDiagnostic[];
}

export type OpeningAxis = 'x' | 'y' | 'z';

/**
 * The measured arm-height control of an opening: along `axis` (never the
 * opening axis) both ends have a straight section between `cuts`; material
 * beyond the upper cut moves with the height.
 */
export interface RecognizedArmHeight {
  axis: OpeningAxis;
  cuts: [number, number];
  /** Extent of the source along `axis`; the parameter's initial value. */
  sourceHeight: number;
  minimumHeight: number;
  /** Closed numeric line/arc profile of each end's straight section. */
  sections: { negative: SketchObjectData[]; positive: SketchObjectData[] };
  /** Longest straight run found on each end before the margin was applied. */
  straightRuns: { negative: [number, number]; positive: [number, number] };
}

/** Everything a growing-holder recipe needs except a name, body and parameters. */
export interface RecognizedOpening {
  axis: OpeningAxis;
  envelope: { min: Vector3; max: Vector3 };
  /** Coordinates along `axis` of the two cuts bounding the straight section. */
  cuts: [number, number];
  /** Coordinate along `axis` the two ends move symmetrically about. */
  center: number;
  sourceOpening: number;
  minimumOpening: number;
  /** Closed numeric line/arc profile of the straight section, in the sketch frame. */
  section: SketchObjectData[];
  /** Present when both ends also have a provable straight run along the arms. */
  height?: RecognizedArmHeight;
  /** Verified raised lettering on one rigid arm, kept together by the recipe. */
  lettering?: {
    selection: PlanarEmbossSelection;
    side: 'negative' | 'positive';
  };
}

export interface PlanarEmbossSelection {
  supportFaceHash: number;
  capFaceHashes: number[];
  normal: Vector3;
  depth: number;
  bounds: { min: Vector3; max: Vector3 };
}

export interface OpeningCandidate {
  axis: OpeningAxis;
  faceA: number;
  faceB: number;
  opening: number;
  /** Coordinates of the two inner faces along the axis, negative side first. */
  innerFaces: [number, number];
  overlapArea: number;
}

export interface OpeningEvidence {
  candidate: OpeningCandidate;
  /** Offset of the reflection plane that confirmed the center, and its coverage. */
  symmetry: { planeOffset: number; analyticCoverage: number };
  /** Longest interval between the inner faces whose section never changes. */
  straightRun: [number, number];
  sectionEdges: number;
  /** Why no arm-height control was measured, when the opening has none. */
  heightReason?: string;
}

export type OpeningRecognition =
  | {
      status: 'recognized';
      opening: RecognizedOpening;
      evidence: OpeningEvidence;
    }
  | { status: 'ambiguous'; reason: string; candidates: OpeningCandidate[] }
  | { status: 'unsupported'; reason: string };

export interface TopologyLineageDiagnostic {
  kind: 'edge' | 'face' | 'body';
  status:
    'hash-only' | 'deleted' | 'split' | 'merged' | 'ambiguous' | 'unsupported';
  featureId?: FeatureId;
  topologyId?: string;
  message: string;
}

export interface TopologySelection {
  bodyId: BodyId;
  kind: 'body' | 'face' | 'edge';
  topologyId?: string;
  hash?: number;
  /** Present when the kernel can prove a schema-v5 persistent reference. */
  reference?: TopologyReferenceV5;
}

/**
 * Display/export projection of one body, derived by the kernel. Vertices are
 * already in world space (transform features are baked in), so the viewport
 * renders representations without additional placement.
 */
/**
 * A solid's distribution of material, integrated over its exact surfaces.
 *
 * Deliberately carries no volume. The kernel's mass-properties integrator
 * returns one, but it is LESS accurate than `BodyRepresentation.volume` — on a
 * cylinder it lands 1.8e-13 off where the other is 2e-16 off, because the two
 * share an integrator and only one of them is additionally pinned bit-exact
 * for analytic bodies. Publishing both would invite a consumer to pick the
 * wrong one for `mass = density * volume`, so only the better one exists.
 *
 * Unit density throughout: these are geometric moments, not physical ones.
 * Multiplying by a density is the caller's job, and the caller is the only
 * part of the system that knows what the part is made of.
 */
export interface BodyMassProperties {
  /** Centroid of the enclosed volume, in document units. */
  centerOfMass: Vector3;
  /**
   * `[Ixx, Iyy, Izz, Ixy, Ixz, Iyz]` about the centre of mass, on global axes.
   * These are inertia TENSOR entries, `Ixy = −∫xy dm`: the symmetric matrix
   * whose eigenpairs are `principalMoments` and `principalAxes`. The kernel's
   * products of inertia (`+∫xy dm`) are converted at the adapter (#2353).
   * The three off-diagonals vanish when the body is symmetric about those axes.
   */
  inertia: readonly [number, number, number, number, number, number];
  /** Principal moments, ascending. */
  principalMoments: readonly [number, number, number];
  /**
   * The axis belonging to each principal moment, in the same order.
   *
   * The kernel hands these over as a flat row-major nine, which is converted
   * here rather than downstream: an consumer reading `principalAxes[0]` and
   * expecting a vector would otherwise get a scalar with no type error.
   *
   * Order is a property of the body's proportions, not of the axes. A cylinder
   * taller than r*sqrt(3) has its spin axis FIRST, so nothing may assume the
   * last entry is the interesting one — pair each axis with its own moment.
   */
  principalAxes: readonly [Vector3, Vector3, Vector3];
}

export interface BodyRepresentation {
  bodyId: BodyId;
  name: string;
  source: FeatureKind;
  mesh: MeshGeometry;
  /** Number of planar B-Rep faces in the underlying solid. */
  faceCount: number;
  color: string;
  /** Display opacity in [0, 1]; absent means fully opaque. */
  opacity?: number;
  exportableStep: boolean;
  /** True when a later boolean feature consumed this body. */
  consumed: boolean;
  /**
   * For imported-step bodies: how many solids the source file declares, so
   * the inspector can offer per-solid selection. Absent on other sources.
   */
  importedStepDeclaredSolidCount?: number;
  /** Exact: see {@link PendingAnalysisBodyRepresentation} for the estimate. */
  volume: number;
  /** Absent: this body's analysis is complete and every quantity is exact. */
  analysis?: undefined;
  /** Display-only source facets. `volume` is a compatibility placeholder. */
  meshReference?: true;
  bbox: BoundingBox;
  /** Conservative outer bounds for measured native solids. */
  solidBounds?: BoundingBox;
  /**
   * Absent when the kernel could not integrate this solid — it raises on a
   * degenerate one where `volume` merely answers zero — or when the projection
   * predates the field. Consumers must render the absence rather than
   * substituting zeros, which would read as a massless part.
   */
  massProperties?: BodyMassProperties;
  topology?: BodyTopology;
  /**
   * `'draft'`: the display mesh, its face triangle ranges and the mesh-
   * tightened `bbox` are the drag tessellation a released direct edit was
   * accepted with; a full-quality refinement of the same result replaces
   * them. Exact topology, face/edge measurements, volume and every commit
   * check are already complete; only the display-gap advisory, which
   * describes the full-quality mesh, arrives with the refinement. Exports,
   * mass properties, drawings and analysis never read this mesh. Absent:
   * full display quality.
   */
  displayQuality?: 'draft';
  /** Worker-session projection identity; never substitutes for B-rep witnesses. */
  projectionRevision?: {
    session: string;
    geometry: number;
    topology: number;
    metadata: number;
  };
}

/** Whether any of these bodies draws a draft display (`displayQuality`). */
export function hasDraftDisplay(
  bodies: Readonly<
    Record<string, Pick<BodyRepresentation, 'displayQuality'> | undefined>
  >
): boolean {
  return Object.values(bodies).some((body) => body?.displayQuality === 'draft');
}

/**
 * Validated display geometry; quantities and optional analysis are absent.
 * Its topology is the picking topology every body has before its analysis
 * ran: an exact body's full topology is one too.
 */
export type GeometryBodyRepresentation = Omit<
  BodyRepresentation,
  'volume' | 'massProperties' | 'analysis' | 'topology'
> & {
  topology?: PendingAnalysisTopology;
};

/**
 * The parts of a body's topology its exact analysis adds: imported-feature
 * recognition, the opening and the planar distance proofs. A body whose
 * analysis is pending has none of them, which is not the same as none
 * recognized.
 */
export type BodyAnalysisTopologyKey =
  | 'recognizedPlanarEmboss'
  | 'recognizedImportedFeatures'
  | 'opposingPlanarFacePairs'
  | 'recognizedOpening';

/** A body's topology before its analysis ran: picking identities only. */
export type PendingAnalysisTopology = Omit<
  BodyTopology,
  BodyAnalysisTopologyKey
>;

/**
 * W01 S3: a body of a complete rebuild whose exact analysis (volume,
 * imported-feature recognition, the opening, planar distance proofs) has not
 * run yet. Its display geometry, picking topology, bounds and validation are
 * final; the analysis follows in the background or on demand, and the same
 * revision is then re-published with an exact {@link BodyRepresentation}.
 *
 * It deliberately has no `volume`: reading one off a
 * {@link DerivedBodyRepresentation} does not compile until the reader has
 * decided what an estimate means to it. Anything committed, exported or
 * proved must wait for the exact body instead.
 */
export type PendingAnalysisBodyRepresentation = GeometryBodyRepresentation & {
  analysis: 'pending';
  /**
   * The enclosed volume of the display mesh, in cubic document units: an
   * estimate for a provisional readout, never an exact quantity.
   */
  volumeEstimate: number;
};

/** A body of a rebuild: exact, or with its analysis still to come (S3). */
export type DerivedBodyRepresentation =
  BodyRepresentation | PendingAnalysisBodyRepresentation;

/** Whether `body` is exact: its analysis ran and every quantity is final. */
export function isExactBody(
  body: DerivedBodyRepresentation
): body is BodyRepresentation {
  return body.analysis === undefined;
}

/**
 * The topology carrying `body`'s analysis results (imported-feature
 * recognition, planar distance proofs, the opening), or undefined while that
 * analysis is pending (W01 S3) or the body has no topology. Undefined is
 * "not known yet" for a pending body, never "none recognized".
 */
export function analysedTopology(
  body: DerivedBodyRepresentation | undefined
): BodyTopology | undefined;
/**
 * A display body (a viewer or drawing source) carries what analysis ran:
 * none while pending, and possibly none for geometry published before it.
 */
export function analysedTopology(
  body: (GeometryBodyRepresentation & { analysis?: 'pending' }) | undefined
): (PendingAnalysisTopology & Partial<BodyTopology>) | undefined;
export function analysedTopology(
  body: (GeometryBodyRepresentation & { analysis?: 'pending' }) | undefined
): (PendingAnalysisTopology & Partial<BodyTopology>) | undefined {
  return body && body.analysis !== 'pending' ? body.topology : undefined;
}

/**
 * `body` as exact, for a consumer that already awaited the exact result
 * (a checked sync, a preflight, a test reading a rebuild). Throws on a body
 * whose analysis is pending (W01 S3) instead of reading an estimate.
 */
export function requireExactBody(
  body: DerivedBodyRepresentation
): BodyRepresentation;
export function requireExactBody(
  body: DerivedBodyRepresentation | undefined
): BodyRepresentation | undefined;
export function requireExactBody(
  body: DerivedBodyRepresentation | undefined
): BodyRepresentation | undefined {
  if (body?.analysis === 'pending')
    throw new Error(
      `Body ${body.name} is still being analysed; its exact result is not available yet.`
    );
  return body;
}

/** Whether any body of `bodies` still awaits its analysis (W01 S3). */
export function hasPendingAnalysis(
  bodies: Readonly<
    Record<string, Pick<DerivedBodyRepresentation, 'analysis'> | undefined>
  >
): boolean {
  return Object.values(bodies).some((body) => body?.analysis === 'pending');
}

/**
 * Disposable current-revision geometry, never a completed derived document.
 * Exact operations requiring analysis still await the completed result.
 */
export interface GeometryReadyState {
  /** Drag-only mesh publication: picking identities await complete topology. */
  topology?: 'pending';
  bodyRepresentations: Record<BodyId, GeometryBodyRepresentation>;
  warnings: string[];
  /** Current build attribution; never borrowed from a completed projection. */
  featureWarnings?: FeatureWarning[];
  /**
   * A feature this build ran did so without a text font or an imported
   * file that was still to come, so the same document may yet build
   * otherwise. Only `previewGeometry` sets it. Absent, whatever failed in
   * the record failed for the document's own reasons.
   */
  waiting?: true;
  /**
   * A geometry-only preview's solved sketch geometry, shaped as
   * `DerivedState.sketchGeometry`. Only `previewGeometry` sets it.
   */
  sketchGeometry?: DerivedState['sketchGeometry'];
  /**
   * #2807: each standard part this build placed, shaped as
   * `DerivedState.standardParts`; absent when it placed none. Only
   * `previewGeometry` sets it.
   */
  standardParts?: DerivedState['standardParts'];
  updatedAt: string;
  analysis: 'pending';
}

export interface RevisionRecord {
  revisionId: RevisionId;
  createdAt: string;
  reason: string;
  commandCount: number;
}

/**
 * Who made a save point and where (L03), as the saving browser recorded it.
 * Every field is optional: older save points carry none, and a save made
 * signed out has no account. On an encrypted project it travels inside the
 * signed, encrypted document like every other field an editor writes.
 */
export interface ProjectCheckpointAuthor {
  /** The account that saved, when one was signed in. */
  userId?: string;
  /** That account's display name at the time. */
  name?: string;
  /** A short name for the device, such as "Chrome on macOS". */
  device?: string;
}

/** Durable user-visible save point. Command history and undo state remain separate. */
export interface ProjectCheckpoint {
  checkpointId: string;
  revisionId: RevisionId;
  documentVersion: number;
  createdAt: string;
  /** The automatic reason, or the name typed when saving. */
  reason: string;
  /**
   * A name given after the save (L03 rename). Shown in place of `reason`;
   * absent until someone renames the save point.
   */
  name?: string;
  author?: ProjectCheckpointAuthor;
}

/** Longest name a save point may be renamed to. */
export const MAX_CHECKPOINT_NAME_LENGTH = 120;
/** Bounds of the author fields a save point records. */
export const MAX_CHECKPOINT_AUTHOR_NAME_LENGTH = 120;
export const MAX_CHECKPOINT_AUTHOR_DEVICE_LENGTH = 64;

/** What the versions list calls a save point: its new name, else its reason. */
export function checkpointLabel(
  checkpoint: Pick<ProjectCheckpoint, 'name' | 'reason'>
): string {
  return checkpoint.name ?? checkpoint.reason;
}

/**
 * Where a project was branched from, recorded on the copy at the moment it is
 * made.
 *
 * Provenance, not a live link. The source project can be renamed, edited past
 * this point, or deleted outright without the branch noticing: the whole point
 * of branching a save state is that the copy stops depending on the original.
 */
export interface ProjectBranchPoint {
  projectId: ProjectId;
  /** The save state the copy started from. */
  revisionId: RevisionId;
  /** The source project's name when the branch was taken. */
  projectName: string;
  /** That save point's reason, so the shelf can say which save it was. */
  checkpointReason: string;
  branchedAt: string;
}

/**
 * One stored save state, without its document. What the history panel lists.
 *
 * `available` is the honest answer to a question the three retention bounds
 * make unavoidable: an in-document checkpoint can outlive the stored snapshot
 * it points at, and a row the user can click has to know that before they
 * click it.
 */
export interface RevisionSummary {
  revisionId: RevisionId;
  projectId: ProjectId;
  reason: string;
  createdAt: string;
  /** Absent for revisions stored before authorship was recorded. */
  authorUserId?: UserId;
  documentBytes: number;
}

export interface ListRevisionsResponse {
  revisions: RevisionSummary[];
  /** The account's retention bound, so the panel can explain a short list. */
  maxRevisions: number;
}

/**
 * The lineage a branch records, built from the source project as it stands now
 * and the save state being branched. Both stores construct it the same way, so
 * a branch made online and one made offline describe themselves identically.
 */
export function projectBranchPoint(
  source: { projectId: ProjectId; name: string },
  revision: { revisionId: RevisionId; reason: string }
): ProjectBranchPoint {
  return {
    projectId: source.projectId,
    revisionId: revision.revisionId,
    projectName: source.name,
    checkpointReason: revision.reason,
    branchedAt: nowIso()
  };
}

export const MAX_PROJECT_CHECKPOINTS = 100;

/**
 * Retained in-document revision records. One is appended on every command,
 * undo, redo, and normalization, so without a bound document size grows
 * linearly with lifetime edit count. The records are small bookkeeping rows
 * (id, timestamp, reason, command count) that nothing looks up beyond the
 * most recent entries, so trimming the oldest loses no behavior; the durable
 * server-side snapshots have their own separate `MAX_PROJECT_REVISIONS` cap.
 */
export const MAX_PROJECT_REVISION_RECORDS = 500;

function isBoundedString(value: unknown, max: number, min = 0): boolean {
  return (
    typeof value === 'string' && value.length >= min && value.length <= max
  );
}

function isNonnegativeSafeInteger(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isProjectCheckpoint(
  value: unknown
): value is ProjectCheckpoint {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const checkpoint = value as Record<string, unknown>;
  return (
    isBoundedString(checkpoint.checkpointId, 200, 1) &&
    isBoundedString(checkpoint.revisionId, 200, 1) &&
    isNonnegativeSafeInteger(checkpoint.documentVersion) &&
    isBoundedString(checkpoint.createdAt, 100, 1) &&
    isBoundedString(checkpoint.reason, 500) &&
    (checkpoint.name === undefined ||
      isBoundedString(checkpoint.name, MAX_CHECKPOINT_NAME_LENGTH, 1)) &&
    (checkpoint.author === undefined ||
      isProjectCheckpointAuthor(checkpoint.author))
  );
}

export function isProjectCheckpointAuthor(
  value: unknown
): value is ProjectCheckpointAuthor {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const author = value as Record<string, unknown>;
  return (
    Object.keys(author).every((key) =>
      ['userId', 'name', 'device'].includes(key)
    ) &&
    (author.userId === undefined || isBoundedString(author.userId, 200, 1)) &&
    (author.name === undefined ||
      isBoundedString(author.name, MAX_CHECKPOINT_AUTHOR_NAME_LENGTH, 1)) &&
    (author.device === undefined ||
      isBoundedString(author.device, MAX_CHECKPOINT_AUTHOR_DEVICE_LENGTH, 1))
  );
}

export function isRevisionRecord(value: unknown): value is RevisionRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const revision = value as Record<string, unknown>;
  return (
    isBoundedString(revision.revisionId, 200, 1) &&
    isBoundedString(revision.createdAt, 100, 1) &&
    isBoundedString(revision.reason, 500) &&
    isNonnegativeSafeInteger(revision.commandCount)
  );
}

/**
 * Metadata-only reference to a large source or generated asset. Binary data is
 * stored outside the canonical document (IndexedDB locally, R2 when synced).
 */
export interface ProjectAssetRef {
  assetId: AssetId;
  artifactId?: ArtifactId;
  kind: 'step-source' | 'stl-source' | 'mesh-cache' | 'thumbnail' | 'export';
  name: string;
  contentType: string;
  bytes?: number;
  checksum?: string;
  storage: 'local' | 'remote' | 'local-and-remote';
  createdAt: string;
}

export type ShaprMigrationOperationKind =
  | 'import'
  | 'sketch'
  | 'transform'
  | 'delete'
  | 'midplane'
  | 'split'
  | 'offset-face'
  | 'union'
  | 'extrude'
  | 'unknown';

export type ShaprMigrationOperationStatus =
  'proven' | 'candidate' | 'unsupported' | 'ambiguous';

/**
 * Sanitized, non-operative evidence recovered from a Shapr3D project. Raw
 * database rows, Parasolid data, thumbnails, paths, and remote identifiers are
 * deliberately excluded from the canonical document.
 */
export interface ShaprMigrationOperationRecord {
  sourceNodeId: number;
  name: string;
  kind: ShaprMigrationOperationKind;
  status: ShaprMigrationOperationStatus;
  numericCandidates: number[];
  diagnostic: string;
}

export interface ShaprMigrationDiagnostic {
  severity: 'info' | 'warning' | 'error';
  code: string;
  message: string;
}

export interface ShaprMigrationRecord {
  importId: ShaprImportId;
  representation: 'openzcad-shapr-migration';
  version: 1;
  sourceName: string;
  sourceChecksumSha256: string;
  companionStepName: string;
  companionStepChecksumSha256: string;
  createdAt: string;
  schema: {
    workspaceSchemaVersion: number;
    schemaVersion: number;
    historyVersion: number;
    projectVersion: number;
  };
  units: {
    source: 'metre-candidate';
    evidence: 'inferred';
    documentScaleCandidate: number;
  };
  exactGeometry: {
    featureId: FeatureId;
    bodyId: BodyId;
    stepChecksumSha256: string;
    validation: 'exact-kernel-preflight';
  };
  summary: {
    historyNodeCount: number;
    sketchCount: number;
    curveCount: number;
    constraintCount: number;
    importedBodyCount: number;
    importedPrototypeCount: number;
    revisionBlockCount: number;
    revisionDeltaCount: number;
  };
  operations: ShaprMigrationOperationRecord[];
  diagnostics: ShaprMigrationDiagnostic[];
  semanticReplay: {
    status: 'not-applied';
    reason: string;
  };
  privateDataOmitted: true;
}

/** A legacy hash-only face pick proven by the successful original replay. */
export interface FaceReferenceRepair {
  featureId: FeatureId;
  faceHash: number;
  faceReference: FaceTopologyReferenceV5;
  /**
   * Which stored selection `faceHash` belongs to. Absent is the feature's one
   * face: a direct edit's operation face, or the face a hole, thicken, thread
   * or gear names. `opposite` is a face-distance edit's opposite face. `set`
   * is one member of a shell's opening faces or a draft's faces, offered only
   * together with every other member of that set.
   */
  role?: 'opposite' | 'set';
}

/**
 * Kernel-proven v5 references for one legacy hash-only edge modifier. A
 * closed-edge hash embeds its length, so the only moment a hash-only
 * fillet/chamfer can be upgraded is while its stored hashes still resolve —
 * the rebuild that succeeds is the proof. The app persists these onto the
 * feature so later upstream edits resolve by lineage instead of dying on the
 * orphaned hashes.
 */
export interface EdgeReferenceRepair {
  featureId: FeatureId;
  edgeReferences: EdgeTopologyReferenceV5[];
}

/**
 * A hash-only fillet/chamfer selection the rebuild carried across an upstream
 * parameter edit: its stored hashes no longer resolve because the edit moved
 * the edges, but the input topology is the one the selection was last
 * resolved on, so each edge is known by its position in it. `to[i]` is where
 * `from[i]` now is. The app persists the new hashes so the selection resolves
 * directly again, including after a reload.
 */
export interface EdgeHashRepair {
  featureId: FeatureId;
  from: number[];
  to: number[];
}

/**
 * One warning the rebuild loop raised, with the feature it belongs to.
 *
 * `warnings` is a flat list of strings prefixed `Feature "<name>":`, which is
 * the right shape to show a user and the wrong shape to decide anything from.
 * Two features may share a name, and the loop emits the same prefix both when
 * a feature FAILED to build and when it was deliberately SKIPPED for being
 * suppressed — ten lines apart, in identical format. A commit gate reading
 * those strings therefore refuses an edit because some unrelated feature is
 * suppressed, and mis-attributes a failure whenever a name repeats.
 *
 * This carries the attribution and disposition the string cannot. Builder
 * advisories and refusals travel through the same user-visible string list;
 * this record is the commit gate's decision input.
 */
export interface FeatureWarning {
  featureId: FeatureId;
  featureName: string;
  /** The full warning text, exactly as it appears in `warnings`. */
  message: string;
  /**
   * What the warning means for the operation that raised it.
   *
   * - `build-failed`: the builder threw and produced no shape of its own. A
   *   feature that replaces one input body passes that input through under
   *   its result id unchanged (ADR-017, November 2026), so a body there does
   *   not mean it built.
   * - `refusal`: a shape WAS produced, and it is the wrong one. A union that
   *   silently dropped an operand, or came back open and non-manifold, still
   *   yields a solid — it just is not the solid the user asked for, and the
   *   product has always refused to commit those.
   * - `advisory`: the result is real and usable, just approximate. Curves that
   *   came back faceted, a pattern whose overlapping instances did not merge.
   *   The user asked for this and got it; refusing would destroy work that
   *   succeeded.
   * - `suppressed`: a status. The feature was deliberately skipped.
   * - `history-fork`: a diagnostic about the history, not the geometry. The
   *   feature built (or failed, reported separately) on a body an earlier
   *   active feature had already replaced, so two branches of the same part
   *   are on screen (ADR-025). It is a real, listed warning, counted in
   *   Diagnostics like an advisory, but it never refuses a commit: a stored
   *   forked history must stay editable, and new forks are refused where
   *   they are created, by the command layer.
   *
   * Only the first two refuse a commit. The distinction is NOT derivable from
   * whether a shape was produced — the gate rebuilds a throwaway candidate, so
   * every non-throwing builder sets a shape by construction. It is a judgement
   * about the result, and it belongs where the kernel makes it.
   */
  kind: 'build-failed' | 'refusal' | 'advisory' | 'suppressed' | 'history-fork';
  /**
   * The exact kernel's own classification, present only when this warning
   * came from an operation the kernel refused with a category.
   *
   * Session-only like the rest of this record, and the field to branch on:
   * `message` is product copy and may be reworded at any time, while
   * `category` is the kernel's taxonomy — `quality_refused`, `unsupported`,
   * `resource_limit`, `nonconvergence`, `invalid_input`, `invalid_topology`,
   * `tolerance_violation`, `cancelled`, `internal`. It is typed as a string
   * rather than a union so a new kernel category cannot break a build here
   * before anyone has decided what it means.
   *
   * `family` says which kernel API refused, because the category alone does
   * not: `invalid_topology` from a boolean is a pair the engine would not
   * combine, and from a validation it is a body that came back malformed.
   * `operation` is present only for a family that names one — the booleans
   * do, a validation has no operand pair to name; a `direct-edit` refusal
   * names the edit (`resize-cylindrical-face`).
   *
   * This carried only booleans when it was introduced. Every family with a
   * typed twin on the pin now travels on the same field rather than growing
   * a second one beside it.
   */
  kernelRefusal?: {
    family:
      | 'boolean'
      | 'validation'
      | 'healing'
      | 'import'
      | 'blend'
      | 'gear'
      | 'thread'
      | 'sheet-metal'
      | 'direct-edit'
      | 'modeling'
      | 'reference';
    operation?: string;
    category: string;
    code: string;
    /**
     * The kernel's cause code, for a refusal whose `code` covers several
     * causes. A refused cylindrical-face resize (`unsupported_move_face`)
     * says `unsupported_neighbor`, `partial_reversed_wall` or `unclassified`
     * here; a refused diameter (`cylinder-diameter-unbuildable`) says
     * `wall_meets_face` or `group_reblend_failed` on a kernel that sends it.
     * A string for the same reason `category` is one.
     */
    reason?: string;
    /** The surface type of the neighbour that blocked the edit, if named. */
    neighborSurfaceType?: string;
    /**
     * Where the refusal begins, for a refusal that names a limit on the
     * edit's value, signed like that value: a face offset of `-6.4` means
     * a neighbouring face collapses once the face has moved 6.4 inward.
     * The limit itself refuses. Absent when the refusal named none.
     */
    limit?: number;
    /**
     * A value of the refused parameter that builds with the same inputs,
     * where the adapter built one while reading the cause and proved no
     * more: the wall thickness a refused Shell builds at. Not a limit;
     * values between it and the refused one were not tried.
     */
    builds?: number;
    /**
     * M11 (schema v170): the pieces a Split by several tools found, by their
     * sides, when they are not the ones it stores (`split_pieces_changed`),
     * so the Split's edit can store them.
     */
    pieces?: string[];
  };
  /**
   * What the adapter's size ladder proved about a refused fillet or chamfer.
   * Present only on an edge-modifier refusal. The headline a control shows
   * branches on this rather than on `message`, which is product copy.
   */
  blendAdvice?: BlendRefusalAdvice;
}

/**
 * The warning kinds a build can carry and still be the document's own
 * geometry: an advisory describes a result that is real, a suppression is
 * the document's own choice, and a history fork is about the history.
 * Listed by what is known to be harmless, so a kind added later counts
 * against a build until someone decides otherwise.
 */
const CLEAN_FEATURE_WARNING_KINDS: ReadonlySet<string> = new Set([
  'advisory',
  'suppressed',
  'history-fork'
]);

/**
 * Whether a build's complete feature record (`featureWarnings`, with what a
 * restored checkpoint carried) shows every feature built as the document
 * asks: no feature failed (its input, or nothing, stands where its result
 * should be), and none came back as a shape the build itself refused. A
 * source or font that was missing fails its feature, so it is in the
 * record too. A build with no record at all is not known to be clean.
 *
 * What reads a build as the model's geometry (an interference check, a row
 * kept for a later request) asks this one question instead of naming the
 * ways a part can be a stand-in.
 */
export function buildRecordIsClean(
  featureWarnings: readonly Pick<FeatureWarning, 'kind'>[] | undefined
): boolean {
  return (
    featureWarnings !== undefined &&
    featureWarnings.every((warning) =>
      CLEAN_FEATURE_WARNING_KINDS.has(warning.kind)
    )
  );
}

/**
 * The verdict of a refused fillet or chamfer, as data.
 *
 * - `smaller-size`: the probe ladder BUILT `size` exactly, so it is safe to
 *   offer as a one-click remedy.
 * - `structural`: no smaller size on the ladder built. `cause` names what
 *   the adapter could attribute, `unknown` when nothing was. The ladder may
 *   have had no rung small enough to run, so `reason` says smaller sizes
 *   failed only when one ran and was refused the way the requested size
 *   was. Smaller sizes failing is evidence, not proof, that no size builds.
 */
export type BlendRefusalAdvice = {
  operation: 'fillet' | 'chamfer';
  /** How many edges the refused feature selected ("this edge", "these"). */
  edges: number;
  /**
   * The cause in a sentence, without the "Fillet could not be created on …"
   * preamble `message` opens with: what an explanation shows under a
   * headline that already says the feature was not built.
   */
  reason: string;
} & (
  | {
      kind: 'smaller-size';
      size: number;
    }
  | {
      kind: 'structural';
      cause:
        | 'trim-face'
        | 'trim-face-beside-blend'
        | 'closed-rim'
        | 'ends-on-blend'
        | 'shared-corner'
        | 'edge-groups'
        | 'partial-revolve'
        | 'smooth-boundary'
        | 'face-inner-loop'
        | 'neighbor-faces'
        | 'unknown';
    }
);

/** Explicit, bounded foreground analysis; never part of canonical history. */
export interface EditAnalysisRequest {
  bodyId: string;
  /** Zero finds a bounded set; one or two restrict the measured face pair. */
  faceHashes: number[];
}

/** A resolved world frame: right-handed, u × v = normal. */
export interface DatumFrame {
  origin: Vector3;
  u: Vector3;
  v: Vector3;
  normal: Vector3;
}

/** A resolved datum axis: a point on the line and its unit direction. */
export interface DatumAxisLine {
  origin: Vector3;
  direction: Vector3;
}

/** Schema v99: a resolved coordinate system, right-handed and orthonormal. */
export interface DatumCsysFrame {
  origin: Vector3;
  x: Vector3;
  y: Vector3;
  z: Vector3;
}

export interface DerivedState {
  editAnalysis?: EditAnalysisRequest;
  /**
   * W01 S3: a live rebuild may publish a body before its analysis ran
   * ({@link PendingAnalysisBodyRepresentation}); see {@link ExactDerivedState}.
   */
  bodyRepresentations: Record<BodyId, DerivedBodyRepresentation>;
  /**
   * R01: each datum plane's frame as the exact build resolved it at its own
   * history position, so the browser places datum-attached sketches exactly
   * as the kernel did. A datum that failed or is suppressed is absent.
   */
  datumFrames?: Record<FeatureId, DatumFrame>;
  /**
   * M17: each standard part as the exact build placed it, by its feature
   * (see {@link StandardPartBuild}). Absent before a rebuild.
   */
  standardParts?: Record<FeatureId, StandardPartBuild>;
  /**
   * R01 (schema v28): each datum axis as the exact build resolved it at its
   * own history position. A datum axis that failed or is suppressed is absent.
   */
  datumAxes?: Record<FeatureId, DatumAxisLine>;
  /**
   * R01 (schema v99): each datum point as the exact build resolved it at its
   * own history position. A failed or suppressed one is absent.
   */
  datumPoints?: Record<FeatureId, Vector3>;
  /**
   * R01 (schema v99): each coordinate system as the exact build resolved it
   * at its own history position. A failed or suppressed one is absent.
   */
  datumCsys?: Record<FeatureId, DatumCsysFrame>;
  /**
   * I01 (schema v33): each linked sketch projection's state as the exact
   * build found it at its sketch's history position, keyed by object id.
   * Unlinked projections and sketches the build did not reach are absent.
   */
  sketchProjections?: Record<string, SketchProjectionState>;
  /**
   * I01: per sketch the exact build reached, the bodies a linked projection
   * of it can follow at its history position — the same lookup that
   * resolves its linked sources. A sketch the build did not reach (rolled
   * back, suppressed, paused, or failed before projection) is absent.
   */
  sketchProjectionBodies?: Record<SketchId, BodyId[]>;
  /**
   * Session geometry from this exact build, including ordinary entities solved
   * against linked projections. Readers require both source identifiers to
   * match; authored nodes, expressions and history remain unchanged. Attaching
   * a result keeps this channel out of persisted documents.
   */
  sketchGeometry?: {
    projectId: ProjectId;
    documentVersion: number;
    objects: Record<string, SketchObjectData>;
  };
  exportableBodyIds: BodyId[];
  warnings: string[];
  updatedAt: string;
  /**
   * Advice to the session that ran this rebuild, not document state:
   * `attachDerivedState` strips it so it is never persisted or replayed.
   */
  referenceRepairs?: EdgeReferenceRepair[];
  /** Session-only direct-edit advice, stripped alongside edge repairs. */
  faceReferenceRepairs?: FaceReferenceRepair[];
  /** Session-only carried hash-only edge selections, stripped likewise. */
  edgeHashRepairs?: EdgeHashRepair[];
  /**
   * Complete feature-warning provenance for this rebuild. Session-only and
   * stripped like the repairs. Older adapter results may omit it.
   */
  featureWarnings?: FeatureWarning[];
}

/**
 * A {@link DerivedState} whose every body is exact: what a commit, an
 * export, a proof or anything else that reads a volume or a recognition
 * result is built from. `syncDocument` returns one unless its caller asked
 * for deferred analysis.
 */
export type ExactDerivedState = Omit<DerivedState, 'bodyRepresentations'> & {
  bodyRepresentations: Record<BodyId, BodyRepresentation>;
};

/** Whether every body of `derived` is exact (W01 S3). */
export function isExactDerivedState(
  derived: DerivedState
): derived is DerivedState & ExactDerivedState {
  return !hasPendingAnalysis(derived.bodyRepresentations);
}

/** `derived` as exact; throws while any body's analysis is pending. */
export function requireExactDerivedState<T extends DerivedState>(
  derived: T
): T & ExactDerivedState {
  if (!isExactDerivedState(derived))
    throw new Error(
      'The model is still being analysed; its exact result is not available yet.'
    );
  return derived;
}

export interface ProjectDocument {
  editHistory?: DocumentHistory;
  schemaVersion: ProjectDocumentSchemaVersion;
  projectId: ProjectId;
  ownerUserId: UserId;
  rootNodeId: EntityId;
  rootAssemblyId: EntityId;
  activePartId: EntityId;
  name: string;
  units: UnitSystem;
  version: number;
  nodes: Record<string, DocumentNode>;
  featureOrder: FeatureId[];
  bodyOrder: BodyId[];
  sketchOrder: SketchId[];
  parameterOrder: ParameterId[];
  revisions: RevisionRecord[];
  checkpoints: ProjectCheckpoint[];
  commandLog: SerializedCommand[];
  assets: Record<AssetId, ProjectAssetRef>;
  shaprImports: Record<ShaprImportId, ShaprMigrationRecord>;
  shaprImportOrder: ShaprImportId[];
  derived: DerivedState;
  /**
   * Set once, when this project was branched off a save state of another one.
   * Absent on every project created the ordinary way.
   */
  branchedFrom?: ProjectBranchPoint;
  /**
   * D01 drawing sheets (schema v30). Canonical user content: the sheets'
   * paper, scale and view placement, never projected lines. Absent means the
   * project has no drawings.
   */
  drawings?: DrawingSet;
  /**
   * U06 Objects folders (schema v34): how the bodies are organized in the
   * Objects browser. Never read by a rebuild. Absent means no folders.
   */
  objectFolders?: ObjectFolderSet;
  /**
   * I05 reference images (schema v32). Canonical user content: which picture
   * lies where, never its pixels. Absent means the project has none.
   */
  referenceImages?: ReferenceImageSet;
  /**
   * D07 model-based definition (schema v106): datum features and feature
   * control frames on the model's faces. Never read by a rebuild. Absent
   * means the model carries none.
   */
  pmi?: ModelPmiSet;
  /**
   * L16 simulation studies (schema v178): how a part is held and loaded.
   * Never read by a rebuild, and never a mesh or a result. Absent means the
   * project has none. See `simulation-study.ts`.
   */
  simulation?: SimulationStudySet;
  /**
   * AS01/AS02 assembly (schema v54): components, grounding, joints, saved
   * positions and motion studies. Never read by a rebuild. Absent means the
   * project has no assembly.
   */
  assembly?: AssemblySet;
  /**
   * L09 print clearance (schema v60): the radial gap a printed part leaves
   * to its mate, a length in document units (a number, or an expression that
   * may use units and parameters). Read by every thread that leaves its own
   * `clearance` unset (pipe threads excepted: they mate standard fittings)
   * and every gear that leaves its `backlash` unset, as each flank offset by
   * this much. Absent means none: those threads and gears build exactly as
   * before. See `documentPrintClearance` in document-core.
   */
  printClearance?: ParamValue;
  /**
   * F06 (schema v72): the variant table, its rows and the active row. See
   * `configurations.ts`. Absent means the document has no configurations.
   */
  configurations?: ConfigurationSet;
  /**
   * F02 (schema v176): what each body is made of. Never read by a rebuild.
   * Absent means no body has a material. See `body-materials.ts`.
   */
  bodyMaterials?: BodyMaterials;
  /**
   * L08: the drawing sheets this project's share links show, by sheet id.
   * Absent shows none, as before. Not a schema change: an older client keeps
   * the list and shares no sheets. See `share-link-sheets.ts` in
   * document-core.
   */
  shareLinkSheetIds?: string[];
  /**
   * I03 (schema v148): the unit lengths are shown and typed in. Absent means
   * `units`. Every stored length stays in `units` — a rebuild, an export and
   * every persisted reference read `units` and never this — so switching it
   * changes no geometry. See `display-units.ts`.
   */
  displayUnits?: UnitSystem;
}

export interface SerializedCommand<TPayload = unknown> {
  kind: string;
  payload: TPayload;
  replayVersion: number;
  label: string;
  timestamp: string;
}

export interface UploadSessionRecord {
  uploadSessionId: UploadSessionId;
  artifactId: ArtifactId;
  projectId: ProjectId;
  objectKey: string;
  uploadUrl?: string;
  expiresAt: string;
  fileName: string;
  contentType: string;
  kind: ArtifactKind;
  metadata: Record<string, string | number | boolean>;
}

export interface ArtifactRecord {
  artifactId: ArtifactId;
  projectId: ProjectId;
  kind:
    | 'step-import'
    | 'stl-import'
    /** Any other mesh interchange import: 3MF, OBJ, glTF binary, PLY. */
    | 'mesh-import'
    /**
     * The canonical triangles behind an `imported-mesh` feature's
     * `meshPayloadRef`; internal, not a file anyone downloads.
     */
    | 'mesh-payload'
    /**
     * I05: the PNG or JPEG behind a reference image's `source`; internal,
     * resolved by the viewport, not a file the File menu lists.
     */
    | 'reference-image'
    | 'step-export'
    /** I06: an exact IGES B-rep export. */
    | 'iges-export'
    | 'stl-export'
    | '3mf-export'
    | 'obj-export'
    | 'gltf-export'
    | 'ply-export'
    | 'snapshot'
    | 'thumbnail';
  name: string;
  objectKey: string;
  contentType: string;
  bytes?: number;
  createdAt: string;
  metadata: Record<string, string | number | boolean>;
}

export type ArtifactKind = ArtifactRecord['kind'];

/**
 * Which shelf a project sits on. `deleted` is the recycle bin: the project is
 * hidden from the parts grid but still fully restorable until it is purged.
 */
export type ProjectStatus = 'active' | 'archived' | 'deleted';

export const PROJECT_STATUSES: readonly ProjectStatus[] = [
  'active',
  'archived',
  'deleted'
];

/**
 * Shelf state for a project: where it lives and in what order it is shown.
 * Kept apart from the project itself because it describes the owner's desk,
 * not the part — nothing here changes the geometry or the revision history.
 */
export interface ProjectOrganization {
  status: ProjectStatus;
  /** Pinned projects lead their shelf regardless of manual order. */
  pinned: boolean;
  /** Manual drag order within a shelf; lower sorts first. */
  sortOrder: number;
  /** When the project entered the recycle bin, if it is in there. */
  deletedAt?: string;
  /** When the project was archived, if it is archived. */
  archivedAt?: string;
}

export const DEFAULT_PROJECT_ORGANIZATION: ProjectOrganization = {
  status: 'active',
  pinned: false,
  sortOrder: 0
};

export interface ProjectSummary {
  projectId: ProjectId;
  name: string;
  lastRevisionId?: RevisionId;
  /**
   * The latest small cloud preview, when one has been published. Keeping the
   * reference in the listing lets a shelf fetch only image bytes instead of
   * loading every canonical project document to discover its geometry.
   */
  thumbnailArtifactId?: ArtifactId;
  revisionCount: number;
  updatedAt: string;
  /**
   * The document version this store holds. Present so a device can ask "am I
   * behind?" from the project listing it already fetches, instead of pulling
   * whole documents to find out. Absent on summaries built by stores that
   * predate it, where the answer is simply unknown.
   */
  documentVersion?: number;
  /**
   * Bytes of the saved document at `documentVersion`, measured as
   * {@link persistedDocumentBytes} of the canonical document (without its
   * derived projection) — the size Project properties calls "Document size"
   * and the account's per-project limit measures. Imported sources stored
   * beside the document are not included. Absent when the store has not
   * measured this version: a device projection written before sizes were
   * recorded, or an encrypted project the account holds only as ciphertext.
   */
  documentBytes?: number;
  /**
   * Absent when the store holding this summary has no shelf state for the
   * project — an older row, or a device that has never organised it. Read it
   * through {@link projectOrganization} so a missing record reads as defaults
   * instead of silently overwriting one that does exist elsewhere.
   */
  organization?: ProjectOrganization;
  /**
   * How the account stores this project (ADR-024 Phase 4): 1 plaintext, 2
   * end-to-end encrypted (e2ee-v1). Absent means 1, which is what every
   * store wrote before formats existed. A browser opens only the formats in
   * {@link SUPPORTED_PROJECT_FORMATS} and asks for an update otherwise; a
   * format introduced after this build is listed too, as any number.
   */
  storageFormat?: number;
  /**
   * How the project is shared, as the account listing reports it: present
   * on a project shared with the caller, and on the caller's own project
   * while someone else is a member or a share link is live. Absent on an
   * unshared project, and on every summary a device store or an older
   * Worker built, where it reads as unshared.
   */
  sharing?: ProjectSummarySharing;
}

/** A project's sharing on the account listing ({@link ProjectSummary.sharing}). */
export interface ProjectSummarySharing {
  /** The caller's access: `owner` for their own project, else a member's role. */
  role: ProjectAccessRole;
  /** Owner only: people other than the owner who are members. */
  memberCount?: number;
  /** Owner only: share links neither revoked nor expired. */
  linkCount?: number;
}

/** 1 = plaintext, 2 = end-to-end encrypted (e2ee-v1). */
export type ProjectStorageFormat = 1 | 2;
export const PROJECT_STORAGE_FORMAT_PLAINTEXT =
  1 satisfies ProjectStorageFormat;
export const PROJECT_STORAGE_FORMAT_E2EE_V1 = 2 satisfies ProjectStorageFormat;

/**
 * The project storage formats this build can open. Format 2 joined with
 * ADR-024 slice 4-5, when the browser learned to decrypt and verify it; a
 * build without it refuses an encrypted project instead of mistaking its
 * ciphertext for a document.
 */
export const SUPPORTED_PROJECT_FORMATS: readonly ProjectStorageFormat[] = [
  PROJECT_STORAGE_FORMAT_PLAINTEXT,
  PROJECT_STORAGE_FORMAT_E2EE_V1
];

/** Whether this build opens a project stored in `format` (absent = 1). */
export function isSupportedProjectFormat(
  format: number | undefined,
  supported: readonly number[] = SUPPORTED_PROJECT_FORMATS
): boolean {
  return supported.includes(format ?? PROJECT_STORAGE_FORMAT_PLAINTEXT);
}

/** The Worker's refusal of a project stored in a format this build cannot open. */
export const PROJECT_FORMAT_UNSUPPORTED_CODE = 'PROJECT_FORMAT_UNSUPPORTED';
export const PROJECT_FORMAT_UNSUPPORTED_MESSAGE =
  'This project is end-to-end encrypted. Update OpenZCAD to open it.';
/** Invitations, share links and member rooms are refused on encrypted projects. */
export const ENCRYPTED_PROJECT_SHARING_UNAVAILABLE_CODE =
  'ENCRYPTED_PROJECT_SHARING_UNAVAILABLE';
/** An account that opted in to encryption may not store new plaintext projects. */
export const ENCRYPTED_PROJECTS_REQUIRED_CODE = 'ENCRYPTED_PROJECTS_REQUIRED';
/**
 * ADR-024 stage (b): an account past its post-quantum floor may not store a
 * new plaintext project (create, adopt or copy) unless its "Encrypt new
 * projects" record says off and was stored after the floor. 409.
 */
export const E2EE_PQ_ENCRYPTION_REQUIRED_CODE = 'E2EE_PQ_ENCRYPTION_REQUIRED';
/**
 * End-to-end encryption is the default for this account (E2EE_DEFAULT_ON,
 * ADR-024 Phase 8): a plaintext share link or invitation, or turning
 * "Encrypt new projects" off, is refused with 409 and this code.
 */
export const E2EE_DEFAULT_ON_CODE = 'E2EE_DEFAULT_ON';
export const E2EE_PLAINTEXT_FROZEN_CODE = 'E2EE_PLAINTEXT_FROZEN';
/**
 * An account whose library is encrypted (ADR-024 amendment 2026-11-14) keeps
 * its pins, manual order and archive in its sealed library record. The
 * Worker stores the defaults for it and refuses any other value with 409 and
 * this code; trash and restore stay readable.
 */
export const PROJECT_SHELF_STATE_SEALED_CODE = 'PROJECT_SHELF_STATE_SEALED';
/** The assistant is off on encrypted projects until per-project consent (D7). */
export const ENCRYPTED_PROJECT_ASSISTANT_UNAVAILABLE_CODE =
  'ENCRYPTED_PROJECT_ASSISTANT_UNAVAILABLE';

/**
 * Folds a partial shelf edit into the current state. The archived/deleted
 * timestamps are owned by this function rather than by callers so that they
 * always mean "when it entered this shelf": moving straight from the archive
 * to the bin restamps `deletedAt`, restoring clears both, and the retention
 * countdown always measures from the move that put the project there.
 */
export function applyOrganizationUpdate(
  current: ProjectOrganization,
  update: Pick<UpdateProjectRequest, 'status' | 'pinned' | 'sortOrder'>,
  now = nowIso()
): ProjectOrganization {
  const status = update.status ?? current.status;
  const next: ProjectOrganization = {
    status,
    pinned: update.pinned ?? current.pinned,
    sortOrder: update.sortOrder ?? current.sortOrder
  };
  if (status === 'deleted') {
    next.deletedAt =
      current.status === 'deleted' ? (current.deletedAt ?? now) : now;
  }
  if (status === 'archived') {
    next.archivedAt =
      current.status === 'archived' ? (current.archivedAt ?? now) : now;
  }
  return next;
}

/** Shelf state of a summary, with the defaults applied. */
export function projectOrganization(
  summary: Pick<ProjectSummary, 'organization'>
): ProjectOrganization {
  return summary.organization ?? DEFAULT_PROJECT_ORGANIZATION;
}

/** How long a deleted project stays restorable before it is purged. */
export const TRASH_RETENTION_DAYS = 30;
export const TRASH_RETENTION_MS = TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;

/** When a project deleted at `deletedAt` becomes eligible for purging. */
export function trashPurgeAt(deletedAt: string): string {
  return new Date(Date.parse(deletedAt) + TRASH_RETENTION_MS).toISOString();
}

/** Whole days left before a deleted project is purged; 0 once it is due. */
export function daysUntilPurge(deletedAt: string, now = Date.now()): number {
  const remaining = Date.parse(deletedAt) + TRASH_RETENTION_MS - now;
  return remaining <= 0 ? 0 : Math.ceil(remaining / (24 * 60 * 60 * 1000));
}

/**
 * True once a deleted project has outlived the retention window. An unparsable
 * timestamp is treated as *not* due: a purge is irreversible, so a corrupt
 * record has to be looked at rather than quietly destroyed.
 */
export function isPurgeDue(deletedAt: string | undefined, now = Date.now()) {
  if (!deletedAt) {
    return false;
  }
  const parsed = Date.parse(deletedAt);
  return Number.isFinite(parsed) && parsed + TRASH_RETENTION_MS <= now;
}

/**
 * Shelf order: pinned first, then the manual drag order, then most recently
 * touched. The project id breaks the final tie so the sort is total — without
 * it two projects saved in the same millisecond could swap places per render.
 */
export function compareProjectSummaries(
  left: ProjectSummary,
  right: ProjectSummary
): number {
  const a = projectOrganization(left);
  const b = projectOrganization(right);
  if (a.pinned !== b.pinned) {
    return a.pinned ? -1 : 1;
  }
  if (a.sortOrder !== b.sortOrder) {
    return a.sortOrder - b.sortOrder;
  }
  const byUpdated = right.updatedAt.localeCompare(left.updatedAt);
  return byUpdated !== 0
    ? byUpdated
    : left.projectId.localeCompare(right.projectId);
}

const COPY_SUFFIX_PATTERN = /\(copy(?: (\d+))?\)$/i;

/**
 * Name for a copy of `baseName` that does not collide with `existingNames`.
 * Duplicating a duplicate extends the existing counter rather than nesting
 * another "(copy)", so a part copied five times is not called
 * "Bracket (copy) (copy) (copy) (copy) (copy)".
 */
export function duplicateProjectName(
  baseName: string,
  existingNames: Iterable<string>
): string {
  const taken = new Set(
    [...existingNames].map((name) => name.trim().toLowerCase())
  );
  const trimmed = baseName.trim();
  const suffix = COPY_SUFFIX_PATTERN.exec(trimmed);
  const root =
    (suffix ? trimmed.slice(0, suffix.index).trimEnd() : trimmed) || 'Untitled';
  for (let index = 1; ; index += 1) {
    const suffix = index === 1 ? ' (copy)' : ` (copy ${index})`;
    // The suffix is what makes the name unique, so the root is what gives way
    // when the pair would exceed the limit.
    const candidate =
      `${root.slice(0, MAX_PROJECT_NAME_LENGTH - suffix.length)}${suffix}`.trim();
    if (!taken.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
}

/**
 * An embedded import payload the browser split out of a document it sends
 * (ADR-024 Phase 1): legacy `stepText`, or a mesh's `vertices`/`indices`.
 * The document carries the project-asset reference in its place, exactly as
 * the stored projection does, and the account stores these bytes under that
 * reference's content-addressed key after checking them against `checksumSha256`.
 */
export interface ProjectStorageAssetUpload {
  kind: 'step-source' | 'mesh-payload';
  /** SHA-256 of the payload before compression, lowercase hex. */
  checksumSha256: string;
  /** Payload bytes before compression. */
  logicalBytes: number;
  /** The gzip-compressed payload, base64-encoded. */
  storedBody: string;
}

/** Distinct split payloads one document write may carry. */
export const MAX_PROJECT_STORAGE_ASSET_UPLOADS = 1_000;

export interface CreateProjectRequest {
  name: string;
  units?: UnitSystem;
  /**
   * An existing device-local document to adopt. The server assigns its cloud
   * identity and remembers the account's original device ID for retry recovery.
   * The client moves its local records to the returned ID. Units are taken from
   * the document when present.
   */
  document?: ProjectDocument;
  /**
   * Client can transfer local records to the returned cloud identity. With 2
   * (ADR-024 Phase 1) the browser already re-homed `document`: it carries its
   * new `proj_<uuid>` id, the caller as owner, the request name and a closing
   * "Saved to account" checkpoint, and `localProjectId` is the device id the
   * account binds for retry recovery. Version 1 is kept for one release.
   */
  adoptionProtocolVersion?: 1 | 2;
  /** The device project id a version 2 adoption came from. */
  localProjectId?: string;
  /**
   * Archived import ids the device document held before the browser localized
   * them for its new home (version 2 only), so a discarded mesh upload still
   * refuses the adoption.
   */
  sourceArtifactIds?: string[];
  /**
   * A new project the browser built (ADR-024 Phase 1). The account stores it
   * under its own id after the checks an adoption gets; unlike `document`, it
   * keeps that id and records no device binding. Requests without it are the
   * pre-Phase 1 contract, kept for one release: the server builds the document.
   */
  initialDocument?: ProjectDocument;
  /**
   * With this, the document field is the browser's storage projection: its
   * embedded import payloads are split out into these uploads (ADR-024
   * Phase 1). Requests without it are the pre-Phase 1 contract, kept for one
   * release: the server splits the document itself.
   */
  storageAssets?: ProjectStorageAssetUpload[];
}

export interface CreateProjectResponse {
  project: ProjectSummary;
  document: ProjectDocument;
}

export interface ListProjectsResponse {
  projects: ProjectSummary[];
}

/** Partial shelf-state edit; omitted fields are left as they are. */
export interface UpdateProjectRequest {
  projectId: ProjectId;
  status?: ProjectStatus;
  pinned?: boolean;
  sortOrder?: number;
}

export interface UpdateProjectResponse {
  project: ProjectSummary;
}

export interface DuplicateProjectRequest {
  projectId: ProjectId;
  /** Defaults to a non-colliding "(copy)" of the source name. */
  name?: string;
  /**
   * Branch from this stored save state instead of the project's current
   * document. The copy records where it came from in `branchedFrom`; the
   * source project is not touched either way.
   */
  revisionId?: RevisionId;
  /**
   * The copy the browser built with `duplicateProjectDocument` (ADR-024
   * Phase 1). The account keeps its `proj_<uuid>` id and stores it after the
   * checks a created or adopted project gets. Requests without it are the
   * pre-Phase 1 contract, kept for one release: the server builds the copy.
   */
  document?: ProjectDocument;
  /** `projectCopyDocumentDigest(document)`; required with `document`. */
  documentDigest?: string;
  /**
   * The source project's archived imports the copy references, which the
   * server copies byte for byte without reading either document.
   */
  importSources?: ImportSourceCopyRef[];
  /**
   * With this, the document field is the browser's storage projection: its
   * embedded import payloads are split out into these uploads (ADR-024
   * Phase 1). Requests without it are the pre-Phase 1 contract, kept for one
   * release: the server splits the document itself.
   */
  storageAssets?: ProjectStorageAssetUpload[];
}

/** One archived import source a browser-built copy needs under its own id. */
export interface ImportSourceCopyRef {
  /** The source project's archive of these bytes. */
  artifactId: string;
  kind: 'step-import' | 'mesh-payload';
  checksumSha256: string;
  logicalBytes: number;
}

export type DuplicateProjectResponse = CreateProjectResponse;

/**
 * The projects to renumber, in their new order. Ids the caller leaves out keep
 * whatever position they had, so one shelf can be reordered without disturbing
 * the others.
 */
export interface ReorderProjectsRequest {
  projectIds: ProjectId[];
}

export type ReorderProjectsResponse = ListProjectsResponse;

export interface PurgeProjectsResponse {
  /** Projects destroyed because their retention window ran out. */
  purgedProjectIds: ProjectId[];
}

export interface SaveRevisionRequest {
  projectId: ProjectId;
  reason: string;
  expectedVersion: number;
  document: ProjectDocument;
  /**
   * The revision the browser appended to `document` for this save, with its
   * checkpoint (ADR-024 Phase 1). The server checks it and stores the document
   * as sent. Requests without it are the pre-Phase 1 contract, kept for one
   * release: the server mints the save point itself.
   */
  savedRevisionId?: RevisionId;
  /**
   * With this, the document field is the browser's storage projection: its
   * embedded import payloads are split out into these uploads (ADR-024
   * Phase 1). Requests without it are the pre-Phase 1 contract, kept for one
   * release: the server splits the document itself.
   */
  storageAssets?: ProjectStorageAssetUpload[];
}

/**
 * A continuous-sync write: the same fenced update as a revision save, without
 * the history entry. Autosave uses this so a long editing session costs a
 * bounded number of row updates rather than one full document snapshot per
 * save; explicit checkpoints still go through {@link SaveRevisionRequest}.
 */
export interface SaveProjectDocumentRequest {
  projectId: ProjectId;
  expectedVersion: number;
  document: ProjectDocument;
  /**
   * With this, the document field is the browser's storage projection: its
   * embedded import payloads are split out into these uploads (ADR-024
   * Phase 1). Requests without it are the pre-Phase 1 contract, kept for one
   * release: the server splits the document itself.
   */
  storageAssets?: ProjectStorageAssetUpload[];
}

/**
 * Acknowledgement only. The whole document does not come back — the client
 * already has it, and returning it would double the cost of every autosave.
 */
export interface SaveProjectDocumentResponse {
  projectId: ProjectId;
  version: number;
  updatedAt: string;
}

export interface CreateUploadSessionRequest {
  projectId: ProjectId;
  fileName: string;
  contentType: string;
  kind: ArtifactKind;
  metadata?: Record<string, string | number | boolean>;
}

export interface CreateUploadSessionResponse {
  session: UploadSessionRecord;
}

export interface FinalizeArtifactRequest {
  projectId: ProjectId;
  uploadSessionId: UploadSessionId;
  artifactId: ArtifactId;
}

/**
 * Bodies larger than the single-PUT ceiling upload as fixed-size parts.
 * 16 MiB stays under every Cloudflare plan's request-body cap and R2's
 * equal-part-size rule; the last part may be smaller. R2's own floor for
 * non-final parts is 5 MiB.
 */
export const ARTIFACT_UPLOAD_PART_BYTES = 16 * 1024 * 1024;
/** Server-side ceiling for one part body; parts above this are refused. */
export const MAX_ARTIFACT_PART_BYTES = 32 * 1024 * 1024;
/** Ceiling on parts per upload (with 16 MiB parts: 1 GiB). */
export const MAX_ARTIFACT_UPLOAD_PARTS = 64;
/** Durable unfinished bytes one multipart upload may reserve. */
export const MAX_ARTIFACT_UPLOAD_BYTES =
  ARTIFACT_UPLOAD_PART_BYTES * MAX_ARTIFACT_UPLOAD_PARTS;
/** Unfinished upload sessions one account may hold at once. */
export const MAX_ACTIVE_ARTIFACT_UPLOAD_SESSIONS = 16;
/**
 * The Free account's one storage allowance: everything the account stores,
 * attributed to the project owner — documents, revisions and source assets
 * (plaintext or encrypted) together with imports, exports and encrypted
 * content blobs, in one bucket (migration 0049). Uploads and saves are
 * otherwise unmetered writes on an open-signup beta; 100 MiB bounds abuse
 * while covering typical projects. It is smaller than the largest supported
 * STEP import (128 MiB), so a Free account cannot store an import that big.
 * Premium raises it.
 */
export const MAX_ACCOUNT_STORAGE_BYTES = 100 * 1024 * 1024;
/**
 * @deprecated One allowance covers artifacts and projects alike; use
 * {@link MAX_ACCOUNT_STORAGE_BYTES}. Kept equal to it.
 */
export const MAX_ACCOUNT_ARTIFACT_BYTES = MAX_ACCOUNT_STORAGE_BYTES;
/**
 * Explicit ceiling on the unfinished portion of account artifact usage. It
 * matches the 2 GiB that migration 0017's reservation triggers hard-code, so
 * it stays put when the Free allowance moves.
 */
export const MAX_ACCOUNT_RESERVED_ARTIFACT_BYTES = 2 * 1024 * 1024 * 1024;
/** Maximum encoded size of a shelf thumbnail that clients automatically load. */
export const MAX_THUMBNAIL_BYTES = 512 * 1024;
/** The thumbnail renderer publishes WebP; other image formats are not accepted. */
export const THUMBNAIL_CONTENT_TYPE = 'image/webp';

export interface CreateMultipartUploadResponse {
  uploadId: string;
}

export interface UploadedArtifactPart {
  partNumber: number;
  etag: string;
}

export interface CompleteMultipartUploadRequest {
  uploadId: string;
  parts: UploadedArtifactPart[];
}

/** @deprecated Use FinalizeArtifactRequest. */
export type FinalizeImportRequest = FinalizeArtifactRequest;

export interface ListArtifactsResponse {
  artifacts: ArtifactRecord[];
}

export interface ArtifactMetadataResponse {
  artifact: ArtifactRecord | null;
}

export interface HealthResponse {
  status: 'ok';
  environment: 'development' | 'beta';
  time: string;
  /** Whether migration 0017 installed atomic unfinished-upload accounting. */
  artifactUploadAccountingReady?: boolean;
  /**
   * Whether D1 has every schema object installed by
   * 0010_document_storage_accounting. Absent older Workers are not ready.
   */
  documentStorageAccountingReady?: boolean;
  /** Whether migration 0011 and private R2 project storage are available. */
  projectObjectStorageReady?: boolean;
  /** Whether migration 0015 installed isolated measurement storage and fencing. */
  projectMeasurementStorageReady?: boolean;
  /** Whether migrations through 0016 installed resumable account-erasure fencing. */
  accountErasureReady?: boolean;
  /** Whether R2, D1 fencing, and collaboration-room erasure are all ready. */
  projectErasureReady?: boolean;
  /** Public rollout capability; absent older Workers are treated as disabled. */
  projectSharingEnabled?: boolean;
  /** Public rollout capability; absent older Workers are treated as disabled. */
  projectEditLeasesEnforced?: boolean;
  /**
   * Whether the owner's own devices may join a live room. Independent of
   * sharing: this being on says nothing about invitations, roles, or leases.
   */
  projectPersonalSyncEnabled?: boolean;
  /** Whether this deployment can sync project measurements between devices. */
  projectMeasurementSyncEnabled?: boolean;
}

/** Authenticated collaboration capabilities for the current account. */
export interface ProjectCollaborationCapabilitiesResponse {
  sharingEnabled: boolean;
  editLeasesEnforced: boolean;
  personalSyncEnabled: boolean;
  /** True when access comes from the account allowlist rather than a global flag. */
  canary: boolean;
}

export type AccountTier = 'free' | 'premium';

export interface AccountEntitlements {
  tier: AccountTier;
  projectLimit: number;
  /**
   * The account's one storage allowance, for everything it stores: projects,
   * save states, imports, exports and encrypted files. Older servers omit it;
   * read {@link projectStorageLimitBytes} then.
   */
  storageLimitBytes?: number;
  /**
   * @deprecated Equal to `storageLimitBytes`; kept for clients that predate
   * the single allowance.
   */
  projectStorageLimitBytes: number;
  /**
   * @deprecated Equal to `storageLimitBytes`; kept for clients that predate
   * the single allowance.
   */
  artifactLimitBytes: number;
  ai: {
    requestLimit: number;
    costLimitUnits: number;
    windowSeconds: number;
    concurrencyLimit: number;
    /**
     * Assistant credits per calendar month (UTC). A message costs 1, or 3
     * with drawings attached. Older servers omit it.
     */
    monthlyCredits?: number;
  };
}

export interface AuthSession {
  /** Computed by the server; optional for older servers and local sessions. */
  entitlements?: AccountEntitlements;
  userId: UserId;
  displayName: string;
  email?: string;
  mode: 'development' | 'email-code';
}

// --- End-to-end encryption keys (ADR-024 Phase 3) -------------------------
// Every byte field is unpadded base64url. The Worker stores and relays these;
// the browser makes and verifies every one of them.

/** What a wrapped or sealed key is, as the Worker stores it. */
export type E2eeWrapPurpose =
  | 'account-key'
  | 'account-key-approval'
  | 'identity-key'
  /**
   * The identity's 32-byte ML-DSA-65 seed, sealed by Seal 2 to a migrated
   * recovery-key or passkey target (ADR-024 stage b, migration 0075).
   */
  | 'identity-pq-key'
  | 'unlock-target-key'
  | 'encryption-key';

export interface E2eeWrapInput {
  purpose: E2eeWrapPurpose;
  /** Device id, unlock target id, or `current` for the encryption key. */
  targetId: string;
  wrapped: string;
}

export interface E2eeWrapRecord extends E2eeWrapInput {
  /** Device-list sequence the Worker stored it at. */
  keySequence: number;
}

export interface E2eeSignedStatementRecord {
  statement: string;
  signature: string;
}

export interface E2eeDeviceListEntryRecord {
  sequence: number;
  entry: string;
  signature: string;
}

export interface E2eeIdentityRecord {
  generation: number;
  identityKey: string;
  createdAt: string;
  /** Oldest first, starting at sequence 0. */
  entries: E2eeDeviceListEntryRecord[];
  transition: E2eeSignedStatementRecord | null;
  wraps: E2eeWrapRecord[];
  /** Display metadata only; live approval wraps determine read-only access. */
  approvedDevices?: E2eeApprovedDeviceRecord[];
  /**
   * The generation's post-quantum keys (ADR-024 stage b, migration 0074):
   * each device's PQ key announcement and every stored public-key record.
   * Absent from an older Worker or before the migration.
   */
  pq?: E2eePqKeysRecord;
  /**
   * The identity this one replaced, when the replacement was proven by a
   * version 2 (hybrid) identity transition: its full signed chain and the
   * post-quantum key records its check needs, which a client holding the account's
   * PQ floor marker needs to check the transition and its signer
   * (`checkPqIdentityReplacement`). Absent otherwise, from an older Worker
   * and before migration 0075.
   */
  replaced?: E2eeReplacedIdentityRecord;
  /**
   * Every retained identity from which version 2 transitions alone lead to
   * this one, oldest first, each with the transition that replaced it
   * (`replacedBy`); the newest is `replaced`. A client marked at an older
   * identity (offline through several replacements) checks one transition
   * per step. Present exactly when `replaced` is.
   */
  replacements?: E2eeReplacedIdentityRecord[];
}

/** The replaced identity a version 2 transition is checked against. */
export interface E2eeReplacedIdentityRecord {
  generation: number;
  identityKey: string;
  /** Oldest first, starting at sequence 0. */
  entries: E2eeDeviceListEntryRecord[];
  /**
   * The key records its check needs: the identity's ML-DSA key and the
   * ML-DSA key that signed the transition replacing it (at most two).
   */
  pqKeys: E2eePqPublicKeyRecord[];
  /**
   * In `replacements` only: the version 2 transition by which the next
   * generation replaced this one (the newest's is the current identity's
   * `transition`).
   */
  replacedBy?: E2eeSignedStatementRecord;
}

/**
 * A post-quantum public key as stored: `encodePqPublicKeyRecord`, which a
 * reader checks against the hash a verified list or announcement certifies.
 */
export interface E2eePqPublicKeyRecord {
  /** Lowercase hex `pqPublicKeyHash` the Worker computed. */
  keyHash: string;
  /** base64url of the record. */
  record: string;
}

/** A device's PQ key announcement (version 1 signed by its device key). */
export interface E2eePqKeyAnnouncementRecord extends E2eeSignedStatementRecord {
  deviceId: string;
}

export interface E2eePqKeysRecord {
  announcements: E2eePqKeyAnnouncementRecord[];
  keys: E2eePqPublicKeyRecord[];
}

/** `POST /api/e2ee/pq-key-announcements`: answered with the account. */
export interface E2eePqKeyAnnouncementRequest {
  generation: number;
  /** base64url `encodePqKeyAnnouncement` and its version 1 signature. */
  statement: string;
  signature: string;
  /** base64url `encodePqPublicKeyRecord` of the announced keys. */
  mlDsaKey: string;
  mlKemKey: string;
}

export interface E2eeApprovedDeviceRecord {
  deviceId: string;
  label: string;
  approvedAt: string;
}

export interface E2eePreviousIdentityRecord {
  generation: number;
  identityKey: string;
  createdAt: string;
  /** The newest entry of that generation, for listing its devices. */
  head: E2eeDeviceListEntryRecord;
}

export interface E2eeConfigResponse {
  enabled: boolean;
  /** Deployment-wide legacy write freeze, reported even when keys are closed. */
  plaintextFrozen?: boolean;
  /**
   * Encrypted projects (E2EE_PROJECTS_ENABLED, ADR-024 Phase 4) are open to
   * this account and their storage is installed. Absent from older Workers.
   */
  projectsEnabled?: boolean;
  /**
   * Moving existing plaintext projects to encrypted storage
   * (E2EE_MIGRATION_ENABLED, ADR-024 Phase 7) is open to this account and
   * its storage (migration 0042) is installed. Present (true) only then;
   * absent while closed and from older Workers.
   */
  migrationEnabled?: boolean;
  /**
   * The beta-only reverse path (E2EE_REVERSE_ENABLED with migration open,
   * ADR-024 Phase 7, slice 7-3): an encrypted project may be turned back
   * into plaintext, and its storage (migration 0043) is installed. Present
   * (true) only then.
   */
  reverseEnabled?: boolean;
  /**
   * End-to-end encryption is the default (E2EE_DEFAULT_ON with migration
   * open, ADR-024 Phase 8, slice 8-1): the Worker stores no new plaintext
   * project, plaintext share link or plaintext invitation for this account,
   * the "Encrypt new projects" opt-out and the reverse path are closed.
   * Present (true) only then, and only with `migrationEnabled`.
   */
  defaultOn?: boolean;
  /**
   * The per-account post-quantum switch (E2EE_PQ_SWITCH_ENABLED, ADR-024
   * stage b) is open to this account: a client may commit the PQ floor and
   * write Seal 2 records. Present (true) only then, and only with
   * `enabled`; absent while closed and from older Workers.
   */
  pqSwitchEnabled?: boolean;
  /**
   * This deployment serves the account's cancelled-invitations record
   * (`/api/e2ee/invitations/tombstones`). Present (true) with `enabled`;
   * absent from Workers that predate the route, the only ones where a 404
   * from it means there is no record to carry over (#2661 re-check).
   */
  invitationTombstones?: boolean;
}

/**
 * The account's "encrypt new projects" opt-in as the Worker stores it. The
 * browser trusts only `record` and `recordMac` (base64url canonical JSON
 * and its HMAC under the account key); the other fields are the Worker's
 * reading of the record, for its own refusals.
 */
export interface E2eeProjectPreferenceRecord {
  record: string;
  recordMac: string;
  encryptNewProjects: boolean;
  sequence: number;
  updatedAt: string;
}

export interface E2eeProjectPreferenceResponse {
  preference: E2eeProjectPreferenceRecord | null;
  /**
   * Whether the account's library must be encrypted: opted in, or owning or
   * a member of an encrypted project. Absent from an older Worker.
   */
  libraryEncrypted?: boolean;
}

export interface E2eeSaveProjectPreferenceRequest {
  record: string;
  recordMac: string;
  /**
   * An account record write ("OZU", `record` project-preferences) over
   * `record` and `recordMac`, signed by a device the account's newest
   * device list certifies (hybrid after its post-quantum floor). Required:
   * a write without it is refused with
   * `ACCOUNT_RECORD_SIGNATURE_REQUIRED_CODE` (#2667 question 4).
   */
  recordSignature?: E2eeSignedStatementRecord;
}

export interface E2eeAccountResponse {
  current: E2eeIdentityRecord | null;
  /** Up to three replaced identities, newest first. */
  previous: E2eePreviousIdentityRecord[];
  /**
   * The UTC day each listed device was last unlocked (ADR-024 amendment
   * 2026-11-25, migration 0069). Unsigned and only shown: the device list
   * stays the authority. Absent from an older Worker or before the
   * migration.
   */
  lastUsed?: E2eeDeviceLastUsed;
}

/** Coarse device activity: days (`YYYY-MM-DD`, UTC), never times. */
export interface E2eeDeviceLastUsed {
  /** The earliest day any row of this account started on, or null. */
  since: string | null;
  devices: { deviceId: string; day: string }[];
}

export interface E2eeSetupRequest {
  identityKey: string;
  entry: string;
  signature: string;
  wraps: E2eeWrapInput[];
  /**
   * A version 4 genesis only (ADR-024 stage b): base64url
   * `encodePqPublicKeyRecord` of every post-quantum key the entry certifies.
   */
  pqKeys?: string[];
}

/**
 * A replaced account key wrapped under its successor (AES-KW purpose
 * `previous-account-key`). `generation` and `keySequence` name the replaced
 * key: its identity generation and the device-list sequence of the entry
 * that first committed to it.
 */
export interface E2eeAccountKeyHistoryInput {
  generation: number;
  keySequence: number;
  wrapped: string;
}

export interface E2eeAccountKeyHistoryRecord extends E2eeAccountKeyHistoryInput {
  createdAt: string;
}

export interface E2eeAccountKeyHistoryResponse {
  /** The caller's own history, oldest key first. */
  history: E2eeAccountKeyHistoryRecord[];
}

export interface E2eeAppendDeviceListRequest {
  generation: number;
  entry: string;
  signature: string;
  wraps: E2eeWrapInput[];
  /** Required exactly when the entry rotates the account key. */
  history?: E2eeAccountKeyHistoryInput;
  /**
   * The identity-signed revocation cutoff statement for this entry (device
   * removal, ADR-024 slice 4-10). Required when the entry revokes a device
   * of an account with encrypted projects: the Worker stores it in the same
   * batch as the entry, so no revoked device is ever left without one.
   */
  cutoffs?: E2eeSignedStatementRecord;
}

export interface E2eeReplaceIdentityRequest extends E2eeSetupRequest {
  generation: number;
  transition: E2eeSignedStatementRecord;
  /** The replaced identity's current account key under the new one. */
  history: E2eeAccountKeyHistoryInput;
}

export type E2eeApprovalState =
  'requested' | 'responded' | 'revealed' | 'completed';

export interface E2eeCreateApprovalRequest {
  deviceId: string;
  label: string;
  signingKey: string;
  unlockKey: string;
  /** Present for the compare form; the scan form needs none. */
  commitment?: string;
  /**
   * A version 3 request after the account's PQ floor (ADR-024): the new
   * device's 1184-byte ML-KEM-768 and 1952-byte ML-DSA-65 public keys,
   * base64url. Both or neither; the commitment then binds all four keys.
   */
  mlKemKey?: string;
  mlDsaKey?: string;
}

export interface E2eeApprovalRecord {
  id: string;
  deviceId: string;
  label: string;
  signingKey: string;
  unlockKey: string;
  commitment: string | null;
  approverKey: string | null;
  approverNonce: string | null;
  deviceNonce: string | null;
  grant: E2eeSignedStatementRecord | null;
  state: E2eeApprovalState;
  createdAt: string;
  expiresAt: string;
  /**
   * A version 3 request's post-quantum public keys, relayed as sent; absent
   * or null for a classical request and from older Workers.
   */
  mlKemKey?: string | null;
  mlDsaKey?: string | null;
}

export interface E2eeCompleteApprovalRequest {
  grant: E2eeSignedStatementRecord;
  /** The account key sealed to an approved but uncertified device. */
  sealedAccountKey?: string;
}

export interface AuthConfigResponse {
  mode: 'development' | 'email-code' | 'unconfigured';
  emailCodeEnabled: boolean;
  turnstileSiteKey?: string;
  /** Only returned to a browser holding the temporary beta QA capability. */
  qaTurnstileBypassEmail?: string;
  /** Present only on the native readiness endpoint. Older Workers fail closed. */
  desktopAuthEnabled?: boolean;
}

export interface StartEmailLoginRequest {
  email: string;
  turnstileToken: string;
}

export interface StartEmailLoginResponse {
  challengeId: string;
  expiresInSeconds: number;
}

export interface VerifyEmailLoginRequest {
  challengeId: string;
  code: string;
}

export const APP_SETTINGS_SCHEMA_VERSION = 1 as const;

export type AppTheme = 'system' | 'dark' | 'light';
export type AppDensity = 'compact' | 'comfortable';
/** How large the library's part cards are; small is the original size. */
export type LibraryCardSize = 'small' | 'medium' | 'large';
export type SettingsProjectionMode = 'perspective' | 'orthographic';
export type SettingsDisplayMode = 'shaded-edges' | 'shaded' | 'wireframe';
/**
 * How a tangent edge — a fillet's or blend's rim, where two faces meet
 * smoothly — draws at rest in Shaded + edges: in the full edge ink, in the
 * quiet faint ink (the default), or not at all. Hovering or selecting one
 * still highlights it, and wireframe and X-ray draw every edge regardless.
 */
export type SettingsTangentEdges = 'show' | 'faint' | 'hide';
export const SETTINGS_TANGENT_EDGES: readonly SettingsTangentEdges[] = [
  'show',
  'faint',
  'hide'
];
export type SettingsMiddleDrag = 'pan' | 'orbit' | 'zoom';
/**
 * How a rotate drag turns the view. `free` has no polar limit: a vertical
 * drag carries straight over the top and bottom views and can leave the view
 * upside down. `turntable` keeps world Z up: a vertical drag stops at the top
 * and bottom views, and the view is turned back right way up when it starts.
 */
export type SettingsOrbitMode = 'free' | 'turntable';
export const SETTINGS_ORBIT_MODES: readonly SettingsOrbitMode[] = [
  'free',
  'turntable'
];
/**
 * How to read a wheel event. `auto` classifies each one; the other two force
 * a device's meaning for hardware the classification reads wrongly.
 */
export type SettingsPointerNavigation = 'auto' | 'mouse' | 'trackpad';

/** A 3D mouse cap axis, named for what it does to the view. */
export type SpaceMouseAxisName =
  'pan-x' | 'pan-y' | 'zoom' | 'tilt' | 'spin' | 'roll';

export const SPACE_MOUSE_AXIS_NAMES: readonly SpaceMouseAxisName[] = [
  'pan-x',
  'pan-y',
  'zoom',
  'tilt',
  'spin',
  'roll'
];

/** What a 3D mouse turns the view about. */
export type SpaceMouseRotateAbout = 'model' | 'orbit-point';

/** How a 3Dconnexion SpaceMouse moves the view. */
export interface SpaceMouseSettings {
  /** Pan and zoom speed, as a whole percentage of the default. */
  panZoomSpeed: number;
  /** Tilt, spin and roll speed, as a whole percentage of the default. */
  rotationSpeed: number;
  /** Cap travel ignored around rest, as a whole percentage of full travel. */
  deadZone: number;
  /** Only the axis pushed hardest acts, so a push never also turns. */
  dominantAxis: boolean;
  /** The selection's or the model's centre, or the orbit point. */
  rotateAbout: SpaceMouseRotateAbout;
  /** Whether rolling the cap rolls the view. */
  roll: boolean;
  /** Axes that move the view the other way. */
  reversed: SpaceMouseAxisName[];
}

export const SPACE_MOUSE_SPEED_BOUNDS = {
  min: 10,
  max: 400,
  default: 100
} as const;

export const SPACE_MOUSE_DEAD_ZONE_BOUNDS = {
  min: 0,
  max: 40,
  default: 8
} as const;

export const DEFAULT_SPACE_MOUSE_SETTINGS: SpaceMouseSettings = {
  panZoomSpeed: SPACE_MOUSE_SPEED_BOUNDS.default,
  rotationSpeed: SPACE_MOUSE_SPEED_BOUNDS.default,
  deadZone: SPACE_MOUSE_DEAD_ZONE_BOUNDS.default,
  dominantAxis: false,
  rotateAbout: 'model',
  roll: true,
  reversed: []
};

/**
 * Stored 3D mouse settings read leniently, field by field: anything missing
 * or malformed (an older client, a newer one's unknown axis) falls back to
 * its default, and numbers are clamped and rounded to their bounds.
 */
export function normalizeSpaceMouseSettings(
  value: unknown
): SpaceMouseSettings {
  const record =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const bounded = (
    candidate: unknown,
    bounds: { min: number; max: number; default: number }
  ) =>
    typeof candidate === 'number' && Number.isFinite(candidate)
      ? Math.round(Math.min(bounds.max, Math.max(bounds.min, candidate)))
      : bounds.default;
  const defaults = DEFAULT_SPACE_MOUSE_SETTINGS;
  return {
    panZoomSpeed: bounded(record.panZoomSpeed, SPACE_MOUSE_SPEED_BOUNDS),
    rotationSpeed: bounded(record.rotationSpeed, SPACE_MOUSE_SPEED_BOUNDS),
    deadZone: bounded(record.deadZone, SPACE_MOUSE_DEAD_ZONE_BOUNDS),
    dominantAxis:
      typeof record.dominantAxis === 'boolean'
        ? record.dominantAxis
        : defaults.dominantAxis,
    rotateAbout:
      record.rotateAbout === 'model' || record.rotateAbout === 'orbit-point'
        ? record.rotateAbout
        : defaults.rotateAbout,
    roll: typeof record.roll === 'boolean' ? record.roll : defaults.roll,
    reversed: Array.isArray(record.reversed)
      ? SPACE_MOUSE_AXIS_NAMES.filter((axis) =>
          (record.reversed as unknown[]).includes(axis)
        )
      : []
  };
}
/**
 * Which sketch relations draw a glyph on their geometry: all of them, only
 * those that mention the selected entity, or none. Presentation only.
 */
export type SketchRelationGlyphVisibility = 'always' | 'selected' | 'hidden';
/** Relations drawn as glyphs; driving dimensions already have labels. */
export type SketchRelationGlyphKind = Exclude<
  SketchConstraintKind,
  'distance' | 'radius' | 'angle' | 'pattern' | 'offset'
>;
/** Every glyph kind, in the order the per-kind filter lists them. */
export const SKETCH_RELATION_GLYPH_KINDS: readonly SketchRelationGlyphKind[] = [
  'horizontal',
  'vertical',
  'parallel',
  'perpendicular',
  'tangent',
  'coincident',
  'equal',
  'concentric',
  'symmetric',
  'point-on-object',
  'midpoint',
  'lock',
  'lock-entity'
];

/**
 * A stored per-kind glyph filter, read leniently: unknown kinds (from a newer
 * client) and duplicates drop out, and the kinds come back in filter order.
 */
export function normalizeHiddenRelationGlyphs(
  value: unknown
): SketchRelationGlyphKind[] {
  if (!Array.isArray(value)) return [];
  return SKETCH_RELATION_GLYPH_KINDS.filter((kind) => value.includes(kind));
}
export type AssistantProvider =
  'openrouter' | 'openai' | 'anthropic' | 'responses-compatible';
export type AssistantCredentialSource = 'deployment' | 'personal';

/**
 * The account's answer to whether its requests may go to the built-in
 * assistant at all: asked once, before the first request, because a request
 * sends project data off this device (to the AI provider through
 * OpenRouter, under zero data retention on OpenZCAD's own servers). An
 * encrypted project still asks for its own consent as well (ADR-024).
 */
export type AssistantDataConsent = 'unasked' | 'allowed' | 'declined';
export const ASSISTANT_DATA_CONSENTS: readonly AssistantDataConsent[] = [
  'unasked',
  'allowed',
  'declined'
];

/**
 * The opt-in copy's version. Bump it when what the opt-in says is sent, or
 * who receives it, changes: every account is then asked again, and the
 * Worker refuses built-in requests until it answers.
 */
export const BUILT_IN_ASSISTANT_CONSENT_VERSION = 1;

/**
 * The Worker refuses a built-in assistant request with this code (403)
 * when the account has not allowed the built-in assistant, for this copy
 * version, or has declined it. Nothing reaches the provider.
 */
export const ASSISTANT_DATA_CONSENT_REQUIRED_CODE =
  'ASSISTANT_DATA_CONSENT_REQUIRED';

/**
 * Which assistant a proposal request means to reach, as the client states
 * it in the request URL's query ({@link ASSISTANT_INTENDED_ROUTE_PARAM}):
 * the built-in AI, or the account's personal key. The Worker routes by the
 * account's saved settings and refuses a request whose stated route they
 * do not select ({@link ASSISTANT_ROUTE_MISMATCH_CODE}). A request without
 * it, from an older client, is held to the built-in AI's opt-in wherever
 * the settings send it there, as before.
 */
export type AssistantIntendedRoute = 'builtin' | 'personal';

/**
 * The query parameter that carries {@link AssistantIntendedRoute}: in the
 * query, as the retry binding is, because the macOS bridge and the iPad
 * proxy forward the query but no request headers, and an encrypted
 * project's consent fixes the body's fields.
 */
export const ASSISTANT_INTENDED_ROUTE_PARAM = 'route';

/**
 * The Worker refuses a proposal request with this code (409), before any
 * charge or dispatch, when the route it states is not the one the
 * account's saved settings select (another tab switched the account
 * between the built-in AI and a personal key, say). Nothing reaches any
 * provider; the client reads its settings and the opt-in again and shows
 * what the account holds, and resends nothing on its own.
 */
export const ASSISTANT_ROUTE_MISMATCH_CODE = 'ASSISTANT_ROUTE_MISMATCH';

/**
 * `PUT` and `GET /api/settings/assistant-data-consent` refuse with this
 * code (409) when the answer names another account than the one now signed
 * in: a tab whose card was shown to an account that has since signed out.
 * Nothing is read or written; the client reloads for the current account.
 */
export const ASSISTANT_DATA_CONSENT_ACCOUNT_MISMATCH_CODE =
  'ASSISTANT_DATA_CONSENT_ACCOUNT_MISMATCH';

/**
 * `PUT /api/settings/assistant-data-consent` refuses a "Use AI" with this
 * code (409) when the record has changed since the answer's
 * `expectedRevision`: another tab or device answered in between. Nothing is written, the body's
 * `current` is the record the account now holds, and the client shows it, so
 * an older answer never overwrites a later one.
 */
export const ASSISTANT_DATA_CONSENT_CONFLICT_CODE =
  'ASSISTANT_DATA_CONSENT_CONFLICT';

/**
 * `PUT /api/settings/assistant-data-consent` refuses a "Use AI" with this
 * code (409) when its `ticket` is not one the Worker will take: unknown,
 * already used, expired, invalidated by a "Don't use AI" since, or issued
 * to another session, desktop token, account or revision. Nothing is written. The client never resends the
 * answer: it reads the record again (with a fresh ticket) and the account
 * chooses again. A native host replaying the body after a 401 under a new
 * credential therefore writes nothing.
 */
export const ASSISTANT_DATA_CONSENT_TICKET_CODE =
  'ASSISTANT_DATA_CONSENT_TICKET_INVALID';

/** How long a consent ticket can be used after it is issued, in seconds. */
export const ASSISTANT_DATA_CONSENT_TICKET_TTL_SECONDS = 600;

/**
 * The account's stored answer, as `GET /api/settings/assistant-data-consent`
 * returns it and `PUT` stores it. It is its own server-side record, never
 * part of {@link AppSettings}: a whole-settings save, from any client
 * version, cannot give, restore or reset it, and a device's settings never
 * carry one account's answer to another. `version` is the opt-in copy the
 * answer was given to and `updatedAt` when it was given (epoch
 * milliseconds); both are 0 and null while the account is unasked.
 * `revision` counts the stored answers (0 without one): each write names
 * the revision it was based on, and applies only while it still holds.
 */
export interface AssistantDataConsentRecord {
  consent: AssistantDataConsent;
  version: number;
  updatedAt: number | null;
  revision: number;
}

/**
 * The record with a one-time ticket for answering it, as
 * `GET /api/settings/assistant-data-consent` returns it (and a stored
 * answer or a conflict returns it again). The ticket is random and
 * single-use; the Worker keeps only its hash, bound to the session or
 * desktop token that read it, the account and this `revision`, for
 * {@link ASSISTANT_DATA_CONSENT_TICKET_TTL_SECONDS}. A "Use AI" must present
 * it; a "Don't use AI" needs none, and invalidates every outstanding one.
 * Absent only when the Worker could not issue one; the client then reads
 * again before it takes an answer.
 */
export interface AssistantDataConsentTicketedRecord extends AssistantDataConsentRecord {
  ticket?: string;
}

/**
 * The body of `PUT /api/settings/assistant-data-consent`: a "Use AI"
 * ({@link AllowAssistantDataConsentRequest}) or a "Don't use AI"
 * ({@link DeclineAssistantDataConsentRequest}). Only "Use AI" is checked
 * against a ticket and a revision: saying no always applies.
 */
export type UpdateAssistantDataConsentRequest =
  AllowAssistantDataConsentRequest | DeclineAssistantDataConsentRequest;

/** "Use AI": taken only against the record and ticket it was given to. */
export interface AllowAssistantDataConsentRequest {
  consent: 'allowed';
  /** The opt-in copy the answer was given to. */
  version: number;
  /**
   * The account the choice was shown to. The Worker refuses the write
   * ({@link ASSISTANT_DATA_CONSENT_ACCOUNT_MISMATCH_CODE}) when another
   * account is now signed in.
   */
  accountId: string;
  /**
   * The record's `revision` the answer was given against. The Worker
   * applies it only while the record still holds that revision
   * ({@link ASSISTANT_DATA_CONSENT_CONFLICT_CODE} otherwise).
   */
  expectedRevision: number;
  /**
   * The one-time ticket the read of that revision returned
   * ({@link AssistantDataConsentTicketedRecord}). The write is taken only
   * with it, from the same session or desktop token, and uses it up
   * ({@link ASSISTANT_DATA_CONSENT_TICKET_CODE} otherwise).
   */
  ticket: string;
}

/**
 * "Don't use AI": needs no revision, and applies over whatever answer the
 * record holds, from any live session or desktop token of the account it
 * names. It stores the decline, bumps the revision and invalidates every
 * outstanding ticket of the account, so a "Use AI" given before it and
 * still on its way writes nothing. Refused only for another account
 * ({@link ASSISTANT_DATA_CONSENT_ACCOUNT_MISMATCH_CODE}), an ended
 * session, an account erased or being erased, or a network or server
 * error. A body's `expectedRevision` is ignored.
 *
 * Where the account has no record (never answered, or erased), a decline
 * creates one only with `ticket`, the one-time ticket the same credential
 * read for it. Without one, or with any other, nothing is written, no
 * ticket is issued and the reply is the unanswered record: a decline
 * replayed after erasure under a later sign-in never recreates the record.
 */
export interface DeclineAssistantDataConsentRequest {
  consent: 'declined';
  /** The opt-in copy the answer was given to (any: no is always taken). */
  version: number;
  /** The account the choice was shown to, as for "Use AI". */
  accountId: string;
  /**
   * The ticket the last read returned, if this client still holds one:
   * needed only to start a record the account does not have yet.
   */
  ticket?: string;
}

/** An answer to an older copy reads as unasked: the account is asked again. */
export function currentAssistantDataConsent(
  record: Pick<AssistantDataConsentRecord, 'consent' | 'version'> | null
): AssistantDataConsent {
  return record &&
    record.consent !== 'unasked' &&
    record.version === BUILT_IN_ASSISTANT_CONSENT_VERSION
    ? record.consent
    : 'unasked';
}

/** Whether this stored answer allows requests to the built-in assistant. */
export function builtInAssistantAllowed(
  record: Pick<AssistantDataConsentRecord, 'consent' | 'version'> | null
): boolean {
  return currentAssistantDataConsent(record) === 'allowed';
}
export type AssistantReasoningEffort =
  'provider-default' | 'off' | 'low' | 'medium' | 'high' | 'xhigh';

/**
 * Global user preferences. These never belong to ProjectDocument: project
 * geometry/history stays portable and collaboration-safe when preferences
 * change on one device.
 */
/** S02: reference dimensions follow the document's units, or one unit. */
export type SketchReferenceDisplayUnit = 'document' | UnitSystem;

export const SKETCH_REFERENCE_DISPLAY_UNITS: readonly SketchReferenceDisplayUnit[] =
  ['document', 'mm', 'cm', 'm', 'inch'];

export interface AppSettings {
  schemaVersion: typeof APP_SETTINGS_SCHEMA_VERSION;
  general: {
    reopenLastProject: boolean;
    defaultUnits: UnitSystem;
    confirmDestructiveActions: boolean;
  };
  appearance: {
    theme: AppTheme;
    density: AppDensity;
    reducedMotion: boolean;
    libraryCardSize: LibraryCardSize;
  };
  /**
   * Workspace chrome widths in CSS pixels. Panel *collapse* is a per-device
   * habit and stays in local panel state, but a width someone dialled in is a
   * preference worth carrying: it rides the settings sync, so it follows an
   * account between browsers and still falls back to device storage for anyone
   * who is not signed in.
   */
  layout: {
    sidebarWidth: number;
    assistantWidth: number;
  };
  viewport: {
    defaultProjection: SettingsProjectionMode;
    showGrid: boolean;
    displayMode: SettingsDisplayMode;
    /** How fillet and blend rims draw at rest in Shaded + edges. */
    tangentEdges: SettingsTangentEdges;
    /** Wheel zoom moves toward the pointer rather than the orbit target. */
    zoomToCursor: boolean;
    /** What a middle-button drag does: pan, orbit, or zoom. */
    middleDrag: SettingsMiddleDrag;
    /** Whether orbiting tumbles freely or stays a turntable about world Z. */
    orbitMode: SettingsOrbitMode;
    /** Whether wheel input is auto-classified or forced to one device. */
    pointerNavigation: SettingsPointerNavigation;
    /**
     * Vertical field of view of the perspective camera, in whole degrees.
     * Orthographic is its own projection and ignores it.
     */
    fieldOfView: number;
    /** How opaque faces stay in X-ray, as a whole percentage. */
    xrayOpacity: number;
    /** On a touch screen, two- and three-finger taps undo and redo. */
    touchHistoryGestures: boolean;
    /**
     * Once an Apple Pencil (any pen) is used, only it draws sketch geometry;
     * fingers navigate.
     */
    pencilDrawsOnly: boolean;
    /** How a 3Dconnexion SpaceMouse moves the view. */
    spaceMouse: SpaceMouseSettings;
  };
  sketching: {
    /** Sketch-plane grid visibility is independent from grid snapping. */
    gridVisible: boolean;
    /** Quantize committed points to `linearSnap`; legacy name kept stable. */
    snapEnabled: boolean;
    /** Prefer exact sketch entities over the grid when candidates overlap. */
    geometrySnapEnabled: boolean;
    /** Offer temporary horizontal/vertical relations while drawing. */
    inferenceEnabled: boolean;
    /**
     * S08: keep what a drawn entity's placement satisfies as relations
     * (horizontal/vertical, perpendicular, tangent, coincident). Off keeps
     * only connected endpoints and midpoints.
     */
    autoConstrain: boolean;
    /** S08: name the engaged snap in text beside its glyph. */
    snapHints: boolean;
    /**
     * S02: the unit reference (measured) dimensions show their lengths in.
     * `document` follows the document's units. Display only: the document,
     * its expressions and every driving dimension keep their own units.
     */
    referenceDisplayUnit: SketchReferenceDisplayUnit;
    linearSnap: number;
    angleSnap: number;
    /** Screen-space radius used for sketch snap candidates. */
    snapTolerancePx: number;
    relationGlyphs: SketchRelationGlyphVisibility;
    /** Glyph kinds the per-kind filter hides; presentation only. */
    hiddenRelationGlyphs: SketchRelationGlyphKind[];
  };
  /**
   * How work reaches the account. There is no toggle for the device write —
   * that is what protects the work, and it is not a preference.
   */
  files: {
    /** Copy the open project to the account as you work. */
    cloudAutosave: boolean;
    /** Quiet time before a copy is written, in seconds. */
    cloudAutosaveDelaySeconds: number;
    /**
     * How a file that states no length unit (STL, OBJ, PLY, a DXF without
     * `$INSUNITS`) is read: ask at each import, the project's units, or one
     * fixed unit.
     */
    unitlessImportUnits: UnitlessImportUnits;
    /**
     * The length unit exports write where the format can carry one (STEP,
     * 3MF, DXF) or simply holds numbers (STL, OBJ, PLY). glTF is metres by
     * definition and SVG states its physical size, so neither follows it.
     */
    exportUnits: ExportUnits;
    /**
     * The STEP application protocol File › STEP writes. Both carry the same
     * exact geometry, body names and colours; AP242 is the newer protocol
     * some receivers ask for.
     */
    stepProtocol: StepProtocol;
  };
  collaboration: {
    /** Allow project invitations and live collaboration connections. */
    enabled: boolean;
  };
  assistant: {
    enabled: boolean;
    credentialSource: AssistantCredentialSource;
    provider: AssistantProvider;
    baseUrl: string;
    model: string;
    reasoningEffort: AssistantReasoningEffort;
    maxOutputTokens: number;
    timeoutMs: number;
    customInstructions: string;
    // The built-in assistant's opt-in is deliberately not here: it is the
    // account's own record ({@link AssistantDataConsentRecord}).
  };
  experiments: {
    /** Selection-first direct manipulation: click geometry, drag handles. */
    directManipulation: boolean;
    /**
     * A frame-rate readout in the viewport's top-left corner: frames per
     * second, frame time and draw load, for diagnosing a slow viewer.
     */
    frameRateOverlay: boolean;
  };
  /**
   * The user's shortcut remaps, by command id; a command without an entry
   * keeps its default. A preference, never project data: the same document
   * opens with whichever keys its reader chose.
   */
  keymap: {
    overrides: KeymapOverrides;
  };
}

export interface PanelWidthLimits {
  min: number;
  max: number;
  default: number;
}

/**
 * What a resized panel is allowed to be, in CSS pixels. Shared so the browser,
 * the Worker's parser and the stylesheet caps agree on one set of numbers: the
 * minimums keep a panel usable rather than a sliver, and the maximums stop a
 * stored width from crowding out the viewport on the next device that reads it.
 */
export const PANEL_WIDTH_LIMITS: {
  sidebar: PanelWidthLimits;
  assistant: PanelWidthLimits;
} = {
  sidebar: { min: 180, max: 720, default: 232 },
  // The assistant needs room for a question card's chips and an audit table.
  assistant: { min: 300, max: 900, default: 360 }
};

/**
 * Bounds on the cloud-autosave quiet time, in seconds. Shared so the browser,
 * the Worker's parser, and the settings control agree. The floor is not zero:
 * a write on every keystroke would spend the account's write budget on
 * intermediate states nobody asked to keep.
 */
export const CLOUD_AUTOSAVE_DELAY_BOUNDS = {
  min: 1,
  max: 60,
  default: 3
} as const;

/**
 * The perspective field of view, in degrees. Narrow reads close to
 * orthographic; wide exaggerates depth, and past 90 the edges of the view
 * stretch more than they inform.
 */
export const VIEWPORT_FIELD_OF_VIEW_BOUNDS = {
  min: 15,
  max: 90,
  default: 45
} as const;

/**
 * Face opacity in X-ray, in percent. Below 10 the faces vanish and the view
 * is a wireframe; above 90 nothing behind them reads.
 */
export const XRAY_OPACITY_BOUNDS = {
  min: 10,
  max: 90,
  default: 35
} as const;

export const DEFAULT_APP_SETTINGS: AppSettings = {
  schemaVersion: APP_SETTINGS_SCHEMA_VERSION,
  general: {
    reopenLastProject: true,
    defaultUnits: 'mm',
    confirmDestructiveActions: true
  },
  appearance: {
    theme: 'system',
    density: 'compact',
    reducedMotion: false,
    libraryCardSize: 'small'
  },
  layout: {
    sidebarWidth: PANEL_WIDTH_LIMITS.sidebar.default,
    assistantWidth: PANEL_WIDTH_LIMITS.assistant.default
  },
  viewport: {
    defaultProjection: 'perspective',
    showGrid: true,
    displayMode: 'shaded-edges',
    tangentEdges: 'faint',
    zoomToCursor: true,
    middleDrag: 'pan',
    orbitMode: 'free',
    pointerNavigation: 'auto',
    fieldOfView: VIEWPORT_FIELD_OF_VIEW_BOUNDS.default,
    xrayOpacity: XRAY_OPACITY_BOUNDS.default,
    touchHistoryGestures: true,
    pencilDrawsOnly: true,
    spaceMouse: DEFAULT_SPACE_MOUSE_SETTINGS
  },
  sketching: {
    gridVisible: true,
    snapEnabled: true,
    geometrySnapEnabled: true,
    inferenceEnabled: true,
    autoConstrain: false,
    snapHints: true,
    referenceDisplayUnit: 'document',
    linearSnap: 1,
    angleSnap: 15,
    snapTolerancePx: 10,
    relationGlyphs: 'selected',
    hiddenRelationGlyphs: []
  },
  files: {
    cloudAutosave: true,
    cloudAutosaveDelaySeconds: CLOUD_AUTOSAVE_DELAY_BOUNDS.default,
    unitlessImportUnits: 'ask',
    // Millimetres, what every export wrote before the unit became a choice.
    exportUnits: 'mm',
    // AP214, what every STEP export wrote before the protocol became a choice.
    stepProtocol: 'ap214'
  },
  collaboration: {
    enabled: true
  },
  assistant: {
    enabled: false,
    credentialSource: 'deployment',
    provider: 'openrouter',
    baseUrl: '',
    model: 'openai/gpt-6-luna',
    reasoningEffort: 'high',
    maxOutputTokens: 32_000,
    timeoutMs: 120_000,
    customInstructions: ''
  },
  experiments: {
    directManipulation: true,
    frameRateOverlay: false
  },
  keymap: {
    overrides: {}
  }
};

export interface AssistantCredentialMetadata {
  stored: boolean;
  hint?: string;
  updatedAt?: string;
  lastValidatedAt?: string;
  storageAvailable: boolean;
}

export interface EffectiveAssistantSettings {
  configured: boolean;
  source: AssistantCredentialSource;
  provider: AssistantProvider;
  model: string;
  reasoningEffort: string;
  /** The deployment model has a known incompatibility with encrypted projects. */
  encryptedProjectUnsupported?: true;
  /** The built-in encrypted-project route may use prompts for training. */
  encryptedProjectMayTrain?: true;
  /**
   * The upstream URL a request goes to, which an encrypted project's
   * assistant consent binds (ADR-024 6-1). Empty when none is usable.
   */
  endpoint?: string;
  /**
   * The built-in zero-data-retention route, for every plan: pinned
   * endpoints with zero data retention and data collection denied. Older
   * servers omit it; #2519's servers set it for Premium only.
   */
  zeroDataRetention?: true;
}

/** This month's assistant credits, as `GET /api/assistant/status` reports them. */
export interface AssistantCreditStatus {
  used: number;
  total: number;
  remaining: number;
  /** ISO time of the next reset: the 1st of next month, 00:00 UTC. */
  resetsAt: string;
  /** The account's plan; absent from older servers. */
  plan?: AccountTier;
}

export interface AppSettingsResponse {
  settings: AppSettings;
  revision: number;
  synced: boolean;
  credential: AssistantCredentialMetadata;
  effectiveAssistant: EffectiveAssistantSettings;
  /**
   * The account's whole settings sealed under its account key (base64url,
   * ADR-024 amendment 2026-11-14), where its library is encrypted. `settings`
   * then holds only what the Worker acts on (`accountServerSettings`); the
   * browser opens this record for the rest. Absent from an older Worker and
   * for an account that stores its settings readable.
   */
  sealedSettings?: string | null;
}

export interface UpdateAppSettingsRequest {
  settings: AppSettings;
  expectedRevision: number;
  /**
   * The whole settings sealed under the account key. Sent with `settings`
   * reduced to `accountServerSettings`; omitted, the stored record is kept,
   * as a device whose keys are locked does.
   */
  sealedSettings?: string;
  /**
   * `settings` carries everything the stored sealed record holds: a device
   * that opened it moves an account that no longer encrypts its library back
   * to readable settings, and the Worker drops the record. Without it a
   * stored record is kept, and a write of more than `accountServerSettings`
   * is refused (`SETTINGS_ENCRYPTION_REQUIRED_CODE`), whatever the library.
   * `true` is ignored with `sealedSettings` and while the library is
   * encrypted. `false` with `sealedSettings` says the device never opened the
   * stored record: the new one is stored only while the library is encrypted.
   */
  replacesSealedSettings?: boolean;
  /**
   * With `sealedSettings`: an account record write ("OZU", `record`
   * settings) over that record and `expectedRevision`, signed by a device
   * the account's newest device list certifies (hybrid after its
   * post-quantum floor), for the account key the newest list names. A
   * sealed record without it is refused with
   * `ACCOUNT_RECORD_SIGNATURE_REQUIRED_CODE` and nothing of the request is
   * stored (#2667 question 4).
   */
  recordSignature?: E2eeSignedStatementRecord;
}

/**
 * A sealed settings or project preference write without the signature of
 * a certified device (#2667 question 4): the browser predates signed writes
 * and must reload or update. Nothing of the request is stored.
 */
export const ACCOUNT_RECORD_SIGNATURE_REQUIRED_CODE =
  'E2EE_RECORD_SIGNATURE_REQUIRED';

/**
 * A signed sealed settings write for an account key a rotation has since
 * retired: the page reloads its keys and seals again.
 */
export const ACCOUNT_RECORD_KEY_STALE_CODE = 'E2EE_RECORD_KEY_STALE';

/** Characters of a base64url sealed settings record the Worker stores. */
export const MAX_SEALED_SETTINGS_CHARS = 64 * 1024;

/**
 * A settings write that carries more than `accountServerSettings` for an
 * account whose library is encrypted (ADR-024 amendment 2026-11-14), or
 * that still holds a sealed record the write does not say it replaces.
 */
export const SETTINGS_ENCRYPTION_REQUIRED_CODE = 'SETTINGS_ENCRYPTION_REQUIRED';

/**
 * A write without a sealed record, from a device whose keys are locked,
 * while the account's settings are still stored readable from before its
 * library was encrypted: taking it would discard them before any device
 * sealed them (ADR-024 amendment 2026-11-14).
 */
export const SETTINGS_SEAL_REQUIRED_CODE = 'SETTINGS_SEAL_REQUIRED';

/**
 * What the Worker reads from an account's settings to act for it: the
 * sharing switch, which authorizes invitations and live connections, and the
 * assistant's route (whether it is on, whose credential, which provider,
 * endpoint, model and limits), which it uses to call the provider. Every
 * other field, the user's custom assistant instructions included, is
 * reset to its default: an account whose library is encrypted keeps those
 * in its sealed settings record only (ADR-024 amendment 2026-11-14).
 */
export function accountServerSettings(settings: AppSettings): AppSettings {
  const server = structuredClone(DEFAULT_APP_SETTINGS);
  server.collaboration = structuredClone(settings.collaboration);
  server.assistant = {
    ...structuredClone(settings.assistant),
    customInstructions: DEFAULT_APP_SETTINGS.assistant.customInstructions
  };
  return server;
}

/** `sealed` with the fields the Worker acts on taken from `server`. */
export function withAccountServerSettings(
  sealed: AppSettings,
  server: AppSettings
): AppSettings {
  const merged = structuredClone(sealed);
  merged.collaboration = structuredClone(server.collaboration);
  merged.assistant = {
    ...structuredClone(server.assistant),
    customInstructions: sealed.assistant.customInstructions
  };
  return merged;
}

function sameJsonValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (
    typeof left !== 'object' ||
    typeof right !== 'object' ||
    left === null ||
    right === null ||
    Array.isArray(left) !== Array.isArray(right)
  ) {
    return false;
  }
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(right, key) &&
        sameJsonValue(
          (left as Record<string, unknown>)[key],
          (right as Record<string, unknown>)[key]
        )
    )
  );
}

/** Whether `settings` carries nothing beyond `accountServerSettings`. */
export function holdsOnlyAccountServerSettings(settings: AppSettings): boolean {
  return sameJsonValue(settings, accountServerSettings(settings));
}

export interface SaveAssistantCredentialRequest {
  token: string;
  expectedRevision: number;
  provider: AssistantProvider;
  baseUrl?: string;
}

export interface CollaborationMember {
  clientId: string;
  userId: UserId;
  displayName: string;
  status: 'active' | 'idle';
}

export type ProjectAccessRole = 'owner' | 'editor' | 'viewer';
export type ProjectMemberRole = Exclude<ProjectAccessRole, 'owner'>;

export interface ProjectSharingMember {
  userId: UserId;
  email: string | null;
  role: ProjectMemberRole;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectInvitationSummary {
  invitationId: string;
  projectId: string;
  email: string;
  role: ProjectMemberRole;
  createdAt: number;
  expiresAt: number;
}

export interface ProjectSharingResponse {
  projectId: string;
  ownerUserId: UserId;
  members: ProjectSharingMember[];
  invitations: ProjectInvitationSummary[];
}

export interface CreateProjectInvitationRequest {
  email: string;
  role: ProjectMemberRole;
}

export interface CreateProjectInvitationResponse {
  invitation: ProjectInvitationSummary;
  /** Returned only once. Persistence stores only its SHA-256 hash. */
  token: string;
}

export interface AcceptProjectInvitationRequest {
  token: string;
}

export interface AcceptProjectInvitationResponse {
  projectId: string;
  role: ProjectMemberRole;
}

/**
 * What a share-link visitor may do with the project. `tweak` opens the
 * parameters-only workspace; `view` is read-only.
 */
export type ProjectShareLinkMode = 'tweak' | 'view';

/** Fixed lifetime from createdAt (Unix seconds), including links minted before this policy. */
export const PROJECT_SHARE_LINK_TTL_SECONDS = 30 * 24 * 60 * 60;

export interface ProjectShareLinkSummary {
  shareLinkId: string;
  projectId: string;
  mode: ProjectShareLinkMode;
  /** Unix seconds; access expires at createdAt + PROJECT_SHARE_LINK_TTL_SECONDS. */
  createdAt: number;
  revokedAt: number | null;
  /** The owner's name for the link; null when unnamed. Never sent to visitors. */
  label: string | null;
  /** L08: visitors may read and write comments (migration 0059). */
  comments?: boolean;
  /**
   * L08: false when the link serves the finished model without its history
   * (migration 0065); absent means the live project, history included.
   */
  history?: false;
  /** Unix seconds the model of a link without history was last frozen. */
  frozenAt?: number;
}

/** Longest share-link label, in Unicode code points (SQLite's `length`). */
export const PROJECT_SHARE_LINK_LABEL_MAX_LENGTH = 60;

/**
 * The stored form of an owner's share-link label: whitespace runs collapse to
 * one space and the ends are trimmed, so an empty or blank label means
 * unnamed (null). Throws RangeError for control characters or more than
 * PROJECT_SHARE_LINK_LABEL_MAX_LENGTH code points after trimming.
 */
export function normalizeShareLinkLabel(value: string): string | null {
  const label = value.replace(/\s+/gu, ' ').trim();
  if (label === '') {
    return null;
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f]/u.test(label)) {
    throw new RangeError('A link name cannot contain control characters.');
  }
  if ([...label].length > PROJECT_SHARE_LINK_LABEL_MAX_LENGTH) {
    throw new RangeError(
      `A link name can be at most ${PROJECT_SHARE_LINK_LABEL_MAX_LENGTH} characters.`
    );
  }
  return label;
}

export interface CreateProjectShareLinkRequest {
  mode: ProjectShareLinkMode;
  /** Optional owner's name for the link. */
  label?: string | null;
  /** L08: a commenter link; visitors may read and write comments. */
  comments?: boolean;
  /**
   * L08: false shares the finished model without its history. The link is
   * then view only and needs `document`, the frozen model the owner's
   * browser built (`frozenShareDocument`).
   */
  history?: boolean;
  document?: ProjectDocument;
}

/** L08: replaces the frozen model of a link without history. */
export interface UpdateProjectShareLinkSnapshotRequest {
  document: ProjectDocument;
}

export interface UpdateProjectShareLinkSnapshotResponse {
  shareLink: ProjectShareLinkSummary;
}

export interface UpdateProjectShareLinkRequest {
  /** The new name; null or blank clears it. */
  label: string | null;
}

export interface CreateProjectShareLinkResponse {
  shareLink: ProjectShareLinkSummary;
  /** Returned only once. Persistence stores only its SHA-256 hash. */
  token: string;
}

export interface ListProjectShareLinksResponse {
  shareLinks: ProjectShareLinkSummary[];
}

/** Payload served to an anonymous visitor presenting a valid share token. */
export interface SharedProjectResponse {
  project: {
    projectId: string;
    name: string;
    mode: ProjectShareLinkMode;
    /** L08: a commenter link; absent or false is view or tweak only. */
    comments?: boolean;
    /** L08: false when `document` is the finished model without history. */
    history?: false;
  };
  document: ProjectDocument;
}

export interface ProjectEditLease {
  leaseId: string;
  projectId: string;
  clientId: string;
  userId: UserId;
  expiresAt: number;
}

/**
 * Server-time lifetime of a project edit lease, counted from its last grant
 * or renewal. A holder that stops renewing (closed or crashed tab) frees the
 * lease this long after its last acknowledged renewal, plus at most the
 * room's persist gap if the room was evicted meanwhile.
 */
export const PROJECT_EDIT_LEASE_TTL_MS = 60_000;

/**
 * How often a holder renews its lease. The room advertises it on every
 * `lease-granted` frame (`renewIntervalMs`), so the cadence follows the
 * room's TTL across rolling deploys and rollbacks. Each renewal wakes the
 * hibernating room, which is what the room is billed for, so the cadence is
 * as slow as the margin allows: one late or lost renewal (2 × 25 s = 50 s)
 * still lands 10 s before the 60 s TTL.
 */
export const PROJECT_EDIT_LEASE_RENEW_INTERVAL_MS = 25_000;

/**
 * The cadence a browser keeps when a room does not advertise one: a room
 * build from before the advertisement, whose TTL is 30 s.
 */
export const LEGACY_PROJECT_EDIT_LEASE_RENEW_INTERVAL_MS = 10_000;

/** The save revision reason a "Keep this device's version" choice records. */
export const KEPT_LOCAL_VERSION_REASON = 'Kept this device’s version';

export type CollaborationClientMessage =
  | {
      type: 'hello';
      clientId: string;
      displayName: string;
      baseVersion: number | null;
      document: ProjectDocument | null;
      leaseId?: string;
    }
  | {
      type: 'document';
      clientId: string;
      baseVersion: number | null;
      document: ProjectDocument;
      leaseId?: string;
      /** Explicit user choice after preserving the other copy; fenced by baseVersion. */
      conflictResolution?: 'keep-local';
      /**
       * With `keep-local`: the save revision the browser appended to
       * `document` (ADR-024 Phase 1). Without it the room mints one, the
       * pre-Phase 1 contract kept for one release.
       */
      savedRevisionId?: string;
    }
  | { type: 'presence'; clientId: string; status: 'active' | 'idle' }
  | { type: 'lease-acquire'; clientId: string }
  | { type: 'lease-renew'; clientId: string; leaseId: string }
  | { type: 'lease-release'; clientId: string; leaseId: string };

export type CollaborationServerMessage =
  | {
      type: 'state';
      members: CollaborationMember[];
      document: ProjectDocument | null;
      role: ProjectAccessRole;
      lease: ProjectEditLease | null;
    }
  | { type: 'presence'; members: CollaborationMember[] }
  | { type: 'document'; clientId: string; document: ProjectDocument }
  /**
   * Acknowledges an accepted submission. `document` is present only when the
   * resolved document differs from what the sender submitted (canonical
   * source aliases or a room-minted kept version), because the resolved state
   * is broadcast to every *other* socket and would otherwise never reach the
   * sender.
   */
  | { type: 'ack'; version: number; document?: ProjectDocument }
  /**
   * Refuses a submission. `document` is the room's latest. `base` is present
   * when the submission descends from an older room version that the room
   * still holds: the sender merges base, latest and its own document in the
   * browser and resubmits against `document.version` (ADR-024 Phase 1).
   */
  | { type: 'conflict'; document: ProjectDocument; base?: ProjectDocument }
  | {
      type: 'lease-granted';
      lease: ProjectEditLease;
      /**
       * How often to renew this lease. Absent from rooms that predate it;
       * see {@link LEGACY_PROJECT_EDIT_LEASE_RENEW_INTERVAL_MS}.
       */
      renewIntervalMs?: number;
    }
  | {
      type: 'lease-denied';
      reason: 'held' | 'read-only';
      expiresAt?: number;
    }
  | {
      type: 'lease-lost';
      reason: 'expired' | 'released' | 'role-changed' | 'invalid';
    }
  /**
   * A submission the room refused outright. Room state is unchanged, so the
   * sender keeps its own document rather than reporting itself synced against
   * state the room never took.
   */
  | {
      type: 'error';
      code: CollaborationErrorCode;
      message: string;
      /**
       * With `blob-unknown` (an encrypted room, ADR-024 slice 5-6): the
       * content blobs the account no longer holds for the project.
       */
      blobIds?: string[];
    };

export type CollaborationErrorCode =
  /** Larger than a single durable-storage value can hold. */
  | 'document-too-large'
  /** Nested or numerous past what the room will walk. */
  | 'document-too-complex'
  /** Not a document-shaped payload at all. */
  | 'document-invalid'
  /** The authenticated project role cannot author room state. */
  | 'permission-denied'
  /** Lease enforcement is enabled and no matching live lease was supplied. */
  | 'lease-required'
  /** The room failed while handling an otherwise well-formed message. */
  | 'internal'
  /**
   * A plaintext frame to an end-to-end encrypted room, or an envelope to a
   * plaintext one (ADR-024 slice 4-9).
   */
  | 'format-mismatch'
  /** An encrypted version written under an older key epoch than the group's. */
  | 'epoch-stale'
  /**
   * An encrypted version names content blobs the account lost or collected
   * (409 `E2EE_BLOB_UNKNOWN` on the account's write, slice 5-6): the
   * browser stores them again from its own copy and resubmits.
   */
  | 'blob-unknown';

/**
 * The room's close code when the session a socket was admitted under ended
 * (signed out, expired, a desktop or iOS token revoked, or the account
 * erased). Unlike a dropped connection it is not retried: the browser asks
 * the person to sign in again.
 */
export const COLLABORATION_SESSION_ENDED_CLOSE_CODE = 4401;

/**
 * Longest accepted project name, measured after trimming. Shared so the client
 * can block an over-long name before submitting it rather than discovering the
 * limit from a rejected request.
 */
export const MAX_PROJECT_NAME_LENGTH = 200;

/**
 * How long a save point's reason may be.
 *
 * Shared rather than private to the worker's validator because the field is
 * now typed by a person: the input that bounds what they enter and the
 * validator that refuses what arrives have to agree, or the UI accepts a name
 * the save then rejects.
 */
export const MAX_CHECKPOINT_REASON_LENGTH = 500;

/**
 * Largest self-contained document stored in one legacy D1 or Durable Object
 * value. R2-backed account persistence has a separate request ceiling, but
 * collaboration rooms intentionally retain this value until their snapshots
 * also move to object storage.
 */
export const MAX_PERSISTED_DOCUMENT_BYTES = 1_500_000;

/**
 * Largest self-contained document accepted by cloud project persistence.
 * Imported source payloads are removed from the private R2 projection before
 * storage; this ceiling bounds request parsing and serialization work rather
 * than an R2 object-size limit.
 */
export const MAX_CLOUD_PROJECT_DOCUMENT_BYTES = 24 * 1024 * 1024;

/**
 * Largest request body a cloud document write may send: the document ceiling
 * and 1 MiB of request envelope, plus room for a browser-split write
 * (ADR-024 Phase 1), whose payloads travel gzip-compressed and base64-encoded
 * — for bytes gzip cannot shrink, a third larger than inside the document,
 * plus gzip framing. The document ceiling still applies once it is hydrated.
 */
export const MAX_CLOUD_PROJECT_WRITE_BYTES =
  MAX_CLOUD_PROJECT_DOCUMENT_BYTES +
  1024 * 1024 +
  Math.ceil((MAX_CLOUD_PROJECT_DOCUMENT_BYTES * 1.01) / 3);

/** Account limits include projects in the recycle bin until hard deletion. */
export const MAX_ACCOUNT_PROJECTS = 100;
/**
 * @deprecated One allowance covers projects and artifacts alike; use
 * {@link MAX_ACCOUNT_STORAGE_BYTES}. Kept equal to it.
 */
export const MAX_ACCOUNT_PROJECT_STORAGE_BYTES = MAX_ACCOUNT_STORAGE_BYTES;

/** Serialized size of `document`, measured the way the store measures it. */
export function persistedDocumentBytes(document: ProjectDocument): number {
  return new TextEncoder().encode(JSON.stringify(document)).byteLength;
}

/**
 * How many revisions a project keeps before the oldest are dropped.
 *
 * Each revision is a whole copy of the document, so an unbounded history is an
 * unbounded multiple of the project itself. Continuous sync does not add to
 * this count — every retained revision is a save somebody chose to make, and
 * the history panel lists exactly these.
 */
export const MAX_PROJECT_REVISIONS = 50;

/**
 * How many save-state documents one project keeps on this device.
 *
 * Restore has to work offline, which means the browser holds snapshot bodies
 * rather than only the account. That is the one genuinely new storage cost of
 * the history panel, so it is bounded well below the account's retention: the
 * checkpoint list stays complete either way, and a row whose local body has
 * been pruned falls back to the account copy.
 */
export const MAX_LOCAL_CHECKPOINT_DOCUMENTS = 25;

/** What an account is currently storing, for the settings panel. */
export interface AccountStorageUsage {
  entitlements?: AccountEntitlements;
  /**
   * Projects the account owns outside the recycle bin (archived included),
   * as the library lists them.
   */
  projectCount: number;
  /**
   * Projects in the recycle bin, kept until they are deleted for good. Their
   * bytes still count toward `storageBytes`. Older servers omit it.
   */
  trashedProjectCount?: number;
  /** Bytes held by the current copy of each project. */
  documentBytes: number;
  /** Bytes held by saved revisions, across every project. */
  revisionBytes: number;
  /**
   * How many named save states are retained in total. Reported separately
   * from the bytes because retention bounds the count, not the size — later
   * revisions of a project are larger than earlier ones, so a flat byte total
   * cannot show that pruning is working.
   */
  revisionCount: number;
  /**
   * Project storage as the account's quota measures it: inline documents and
   * revisions, stored (compressed) R2 objects and source assets, and retained
   * encrypted envelopes. Unlike `documentBytes + revisionBytes` (logical
   * sizes, for the erasure preview), this is the project share of
   * `storageBytes`.
   */
  projectStorageBytes: number;
  /**
   * Everything the account stores, against `storageLimitBytes`, as the quota
   * counts it: project storage (`projectStorageBytes`), finalized files
   * (`artifactBytes`) and uploads in flight (`artifactReservedBytes`).
   * Older servers omit it.
   */
  storageBytes?: number;
  /**
   * Bytes reserved by uploads still in flight: they hold their room until
   * they finish or are abandoned. Older servers omit it.
   */
  artifactReservedBytes?: number;
  /** The account's one storage allowance. Older servers omit it. */
  storageLimitBytes?: number;
  /** The per-document ceiling, so the client can name it without hardcoding. */
  documentLimitBytes: number;
  maxRevisionsPerProject: number;
  /** Finalized artifact bytes across the account's projects. */
  artifactBytes: number;
  /** How many finalized artifacts the account's projects hold. */
  artifactCount: number;
  /**
   * @deprecated Equal to `storageLimitBytes`: files and projects share one
   * allowance. Kept for clients that predate it.
   */
  artifactLimitBytes: number;
}

/** The three independently confirmed cloud-data deletion operations. */
export type AccountDeletionScope = 'profile' | 'projects' | 'all';

/** Server-owned inventory and confirmation contract for the deletion dialog. */
export interface AccountDeletionPreview {
  confirmationKind: 'email' | 'phrase';
  confirmationText: string;
  /**
   * Projects affected by the selected scope. For profile deletion this is
   * every retained owned project, including projects in Trash; deletion
   * scopes keep the storage-usage count used for the erased inventory.
   */
  projectCount: number;
  documentBytes: number;
  revisionBytes: number;
  revisionCount: number;
  /**
   * Current memberships in owned projects. A profile deletion retains the
   * projects but retires plaintext memberships, invitations and share links.
   */
  collaboratorCount: number;
  /**
   * Owned plaintext projects whose memberships, invitations and share links
   * a profile deletion retires, trashed ones included. Absent from older
   * servers, whose clients must warn without claiming an exact count.
   */
  plaintextProjectCount?: number;
  /**
   * Owned end-to-end encrypted cloud projects, trashed ones included. A
   * profile deletion keeps them but erases the only account keys that open
   * them, so the account cannot open their cloud copies again, even after
   * signing in and setting encryption up anew. Absent from older servers.
   */
  encryptedProjectCount?: number;
}

export interface DeleteAccountDataRequest {
  scope: AccountDeletionScope;
  confirmation: string;
  /**
   * How many owned encrypted projects the dialog told the person would
   * become unreadable (`AccountDeletionPreview.encryptedProjectCount`). A
   * profile deletion is refused, before anything is deleted, when the
   * account owns more than this.
   */
  acknowledgedEncryptedProjectCount?: number;
}

export interface DeleteAccountDataResponse {
  ok: true;
  scope: AccountDeletionScope;
  deletedProjectIds: ProjectId[];
  signedOut: boolean;
}

export const identityTransform = (): Transform3D => ({
  translation: { x: 0, y: 0, z: 0 },
  rotationDeg: { x: 0, y: 0, z: 0 }
});

export const deepClone = <T>(value: T): T => structuredClone(value);

export const nowIso = (): string => new Date().toISOString();

export function createId<Name extends string>(
  prefix: string
): Brand<string, Name> {
  return `${prefix}_${crypto.randomUUID()}` as Brand<string, Name>;
}

export const toEntityId = (value: string): EntityId => value as EntityId;
export const toProjectId = (value: string): ProjectId => value as ProjectId;
export const toFeatureId = (value: string): FeatureId => value as FeatureId;
export const toBodyId = (value: string): BodyId => value as BodyId;
export const toSketchId = (value: string): SketchId => value as SketchId;
export const toParameterId = (value: string): ParameterId =>
  value as ParameterId;
export const toRevisionId = (value: string): RevisionId => value as RevisionId;
export const toArtifactId = (value: string): ArtifactId => value as ArtifactId;
export const toUploadSessionId = (value: string): UploadSessionId =>
  value as UploadSessionId;
export const toUserId = (value: string): UserId => value as UserId;
export const toAssetId = (value: string): AssetId => value as AssetId;
export const toSketchConstraintId = (value: string): SketchConstraintId =>
  value as SketchConstraintId;
export const toSketchReferenceAnnotationId = (
  value: string
): SketchReferenceAnnotationId => value as SketchReferenceAnnotationId;
export const toShaprImportId = (value: string): ShaprImportId =>
  value as ShaprImportId;
export const toSketchCompositeId = (value: string): SketchCompositeId =>
  value as SketchCompositeId;

/**
 * The colour every solid is drawn in until someone chooses another (design
 * review G2, 11 Oct 2026). One neutral steel, so a part does not change
 * colour with each operation that rebuilds it, and the signal colours keep
 * their meanings: the accent for selection, {@link PREVIEW_BODY_COLOR} for
 * geometry not yet applied. It is a shade darker than the quiet-stage
 * design's neutral (#b0b6cb), which the key light washed out on top faces so
 * that a selected one barely lifted. The viewport stage is dark in both
 * themes, so one value serves both.
 *
 * Desaturated from #99a0b2 at the same lightness with the studio lighting
 * (U10): the physically based shading no longer washes top faces out, and
 * the old steel-blue read as a blue part beside a neutral reference CAD
 * view. A trace of cool remains so it still reads as metal, not plastic.
 */
export const DEFAULT_BODY_COLOR = '#a2a6ae';

/**
 * What a live command preview draws its result body in: the hue of the web
 * chrome's `--color-preview` (#48cd8f), softened to the shaded mint of the
 * quiet-stage face-offset design so a whole body in it does not shout. No
 * body colour offered by default sits near it (`BODY_COLOR_PRESETS`), so
 * the hue alone says "not applied yet".
 */
export const PREVIEW_BODY_COLOR = '#79c7a9';

/**
 * Body colours the appearance picker offers: the neutral default, a darker
 * graphite and a spread of hues, none of them near
 * {@link PREVIEW_BODY_COLOR}. Each is darker than the selection tint, so a
 * picked face on any of them is drawn brighter, never duller.
 */
export const BODY_COLOR_PRESETS: readonly string[] = [
  DEFAULT_BODY_COLOR,
  '#6b7280',
  '#e1a948',
  '#fb923c',
  '#e5534b',
  '#f472b6',
  '#a78bfa',
  '#5f8fe8',
  '#5fb3e8'
];

/**
 * Set beside {@link BODY_COLOR_METADATA_KEY} when a person chose the colour.
 * Bodies are still stamped with their feature's colour when they are made
 * (documents written before G2 all carry one), so without this mark a chosen
 * colour that happens to equal that stamp could not be told from it.
 */
export const BODY_COLOR_CHOSEN_METADATA_KEY = 'colorChosen' as const;

/**
 * The colour a feature kind stamps on the body it makes, and the kind's
 * legend colour. Bodies are no longer DRAWN in it (`bodyDisplayColor`).
 * Changing a value here turns that kind's existing stamps into colours that
 * read as chosen, so a stamp must stay what it was when it was written.
 */
export const FEATURE_COLORS: Record<FeatureKind, string> = {
  primitive: '#e1a948',
  sketch: '#e1a948',
  extrude: '#4bb7a7',
  revolve: '#5fb3e8',
  loft: '#22c55e',
  sweep: '#16a34a',
  'helical-sweep': '#65a30d',
  boolean: '#ff7452',
  transform: '#8b80f9',
  mirror: '#a78bfa',
  shell: '#14b8a6',
  'solid-offset': '#06b6d4',
  rib: '#0e7490',
  wrap: '#0f766e',
  draft: '#0d9488',
  thicken: '#0891b2',
  fillet: '#f59e0b',
  chamfer: '#fb7185',
  'custom-feature': '#a78bfa',
  pattern: '#38bdf8',
  split: '#f472b6',
  hole: '#fb923c',
  gear: '#c084fc',
  thread: '#84cc16',
  'sheet-metal': '#94a3b8',
  'standard-part': '#c2b280',
  'direct-edit': '#2dd4bf',
  'imported-step': '#d6a653',
  'imported-mesh': '#7aa3ff',
  'datum-plane': '#9aa5b8',
  'datum-axis': '#9aa5b8',
  'datum-point': '#9aa5b8',
  'datum-csys': '#9aa5b8'
};

export const featureColor = (kind: FeatureKind): string =>
  ownEntry(FEATURE_COLORS, kind) ?? FEATURE_COLORS.primitive;

/**
 * The colour a body's own metadata asks for, or null when it asks for none:
 * no colour stored, or only the stamp its feature wrote when it made the
 * body. A colour marked chosen ({@link BODY_COLOR_CHOSEN_METADATA_KEY}) is
 * always kept; an unmarked colour other than the stamp was chosen before the
 * mark existed (an older appearance pick, a demo finish) and is kept too.
 * With no feature kind to name the stamp, only a marked colour counts.
 *
 * Deliberately small: this runs in the exact-kernel chunk, which sits at its
 * bundle budget. A stamp is compared as written, since `featureColor` writes
 * every stamp as the same lower-case literal.
 */
export function chosenBodyColor(
  metadata: Readonly<Record<string, string | number | boolean>> | undefined,
  featureKind?: FeatureKind
): string | null {
  const stored = metadata?.[BODY_COLOR_METADATA_KEY];
  return typeof stored === 'string' &&
    stored &&
    (metadata[BODY_COLOR_CHOSEN_METADATA_KEY] === true ||
      (featureKind && stored !== featureColor(featureKind)))
    ? stored
    : null;
}

/** The colour a body is drawn in: its chosen colour, or the neutral default. */
export function bodyDisplayColor(
  metadata: Readonly<Record<string, string | number | boolean>> | undefined,
  featureKind?: FeatureKind
): string {
  return chosenBodyColor(metadata, featureKind) ?? DEFAULT_BODY_COLOR;
}

/** Reading a unitless import: ask, the project's units, or a fixed unit. */
export type UnitlessImportUnits = 'ask' | 'document' | UnitSystem;

export const UNITLESS_IMPORT_UNITS: readonly UnitlessImportUnits[] = [
  'ask',
  'document',
  'mm',
  'cm',
  'm',
  'inch'
];

/** The unit an export writes: the project's own, or a fixed one. */
export type ExportUnits = 'document' | UnitSystem;

export const EXPORT_UNITS: readonly ExportUnits[] = [
  'document',
  'mm',
  'cm',
  'm',
  'inch'
];

/**
 * A STEP application protocol the exporter writes: AP214 (automotive design,
 * ISO 10303-214) or AP242 edition 1 (managed model-based 3D engineering,
 * ISO 10303-242). Both carry exact B-rep geometry, names and colours.
 */
export type StepProtocol = 'ap214' | 'ap242';

export const STEP_PROTOCOLS: readonly StepProtocol[] = ['ap214', 'ap242'];

/** The concrete unit an export preference names for one document. */
export function resolveExportUnits(
  preference: ExportUnits,
  documentUnits: UnitSystem
): UnitSystem {
  return preference === 'document' ? documentUnits : preference;
}

/** Millimetres per document unit, used by exporters that fix a unit. */
export const UNIT_TO_MM: Record<UnitSystem, number> = {
  mm: 1,
  cm: 10,
  m: 1000,
  inch: 25.4
};

/**
 * Millimetres per `units`. Anything but a unit system is refused rather than
 * read as `UNIT_TO_MM[units]`, which turns an unknown value into NaN geometry
 * and an inherited name into a prototype member.
 */
export function millimetresPerUnit(units: UnitSystem): number {
  const millimetres = ownEntry(UNIT_TO_MM, units);
  if (millimetres === undefined)
    throw new RangeError(`Unknown units "${String(units)}".`);
  return millimetres;
}

/** One ISO 261 coarse-pitch metric thread size, in millimetres. */
export interface IsoMetricThreadSize {
  /** Nominal (major) diameter. */
  nominal: number;
  /** Coarse pitch. */
  pitch: number;
}

/** ISO 261 coarse-pitch metric threads from M1.6 to M36, in millimetres. */
export const ISO_METRIC_COARSE_THREADS: readonly IsoMetricThreadSize[] = [
  { nominal: 1.6, pitch: 0.35 },
  { nominal: 2, pitch: 0.4 },
  { nominal: 2.5, pitch: 0.45 },
  { nominal: 3, pitch: 0.5 },
  { nominal: 3.5, pitch: 0.6 },
  { nominal: 4, pitch: 0.7 },
  { nominal: 5, pitch: 0.8 },
  { nominal: 6, pitch: 1 },
  { nominal: 8, pitch: 1.25 },
  { nominal: 10, pitch: 1.5 },
  { nominal: 12, pitch: 1.75 },
  { nominal: 14, pitch: 2 },
  { nominal: 16, pitch: 2 },
  { nominal: 18, pitch: 2.5 },
  { nominal: 20, pitch: 2.5 },
  { nominal: 22, pitch: 2.5 },
  { nominal: 24, pitch: 3 },
  { nominal: 27, pitch: 3 },
  { nominal: 30, pitch: 3.5 },
  { nominal: 33, pitch: 3.5 },
  { nominal: 36, pitch: 4 }
];

/** The coarse size whose nominal diameter (mm) is nearest `diameterMm`. */
export function nearestIsoMetricThread(
  diameterMm: number
): IsoMetricThreadSize {
  return ISO_METRIC_COARSE_THREADS.reduce((best, size) =>
    Math.abs(size.nominal - diameterMm) < Math.abs(best.nominal - diameterMm)
      ? size
      : best
  );
}

/**
 * The coarse size an internal thread in a bore of `boreMm` takes: the one
 * whose ISO 2306 tap drill, `D − P`, is nearest the bore.
 */
export function isoMetricThreadForBore(boreMm: number): IsoMetricThreadSize {
  return ISO_METRIC_COARSE_THREADS.reduce((best, size) =>
    Math.abs(size.nominal - size.pitch - boreMm) <
    Math.abs(best.nominal - best.pitch - boreMm)
      ? size
      : best
  );
}

/** The nominal size before fit clearance or crest truncation, in document units. */
export function metricThreadSizeOnFace(
  kind: 'external' | 'internal',
  diameter: number,
  mmPerUnit: number,
  majorDiameter?: number,
  pitch?: number
): { nominal: number; pitch: number } {
  const nominal =
    majorDiameter ??
    (kind === 'external'
      ? diameter
      : isoMetricThreadForBore(diameter * mmPerUnit).nominal / mmPerUnit);
  return {
    nominal,
    pitch:
      pitch ?? nearestIsoMetricThread(nominal * mmPerUnit).pitch / mmPerUnit
  };
}

/** `M6×1`: a metric thread's callout from its diameter and pitch in mm. */
export function isoMetricThreadLabel(
  nominalMm: number,
  pitchMm: number
): string {
  const format = (value: number) => String(Number(value.toPrecision(6)));
  return `M${format(nominalMm)}×${format(pitchMm)}`;
}

const FILE_NAME_MAX_LENGTH = 128;

/**
 * Normalizes a user-supplied file name so it is safe to embed in storage
 * object keys and artifact names: strips path segments, control characters,
 * and key-hostile punctuation, and caps the length.
 */
export function sanitizeFileName(fileName: string): string {
  const baseName = fileName.split(/[/\\]/).pop() ?? '';
  const cleaned = baseName
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^[.-]+/, '')
    .slice(0, FILE_NAME_MAX_LENGTH);
  return cleaned.length > 0 ? cleaned : 'upload';
}
export * from './legacy-project-storage';
export * from './import-limits';
export * from './mesh-buffer-equality';
export * from './pipe-threads';
export * from './thread-span';
export * from './feature-patterns';
export * from './sheet-metal';
export * from './project-comments';
export * from './quantity-registry';
export * from './windows-reserved-names';
