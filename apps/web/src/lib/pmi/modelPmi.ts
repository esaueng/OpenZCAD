import {
  createModelPmiId,
  drawingFaceRefError,
  type GeometryBodyRepresentation,
  DRAWING_DATUM_REQUIRED_CHARACTERISTICS,
  formatModelPmiAmount,
  modelPmiName,
  modelPmiSurfaceError,
  type BodyId,
  type DrawingFaceRef,
  type FaceGeometry,
  type FaceTopology,
  type FeatureId,
  type FeatureWarning,
  type ModelPmiAnnotation,
  type ModelPmiId,
  type ModelPmiSet,
  type ProjectDocument,
  type UnitSystem,
  type Vector3
} from '@openzcad/shared';
import {
  assemblyComponentBodies,
  getParameterHiddenBodyIds,
  objectFolderPlacements
} from '@openzcad/document-core';
import { failedHistoryExportBodies } from '../failedHistoryExport';
import { resolveFace, topologyResolutionMessage } from '../topologyResolution';

import type {
  datumFeatureLayout,
  featureControlFrameLayout,
  FrameCells,
  FrameLayout
} from '../drawing/toleranceFrames';

/**
 * The drawing's frame and datum geometry, handed in by the caller (it loads
 * them with the drawing workspace's chunk), so this module shares no chunk
 * with the drawing code.
 */
export interface PmiFrameLayouts {
  datumFeatureLayout: typeof datumFeatureLayout;
  featureControlFrameLayout: typeof featureControlFrameLayout;
}

/**
 * D07 slice C: the model's PMI as the workspace shows it — each entry
 * resolved against the current bodies (its face by lineage, then hash,
 * never a nearby face), named for lists, and drawn for the viewport with
 * the same frame and symbol geometry a drawing prints. Loaded on demand, so
 * none of it weighs on the entry chunk.
 */

/**
 * #2262: a resolved frame that an AP242 export of the model, as Objects
 * now arranges it, leaves out because a datum it names is on another
 * product. The frame, its datum and both solids stay on the model and in
 * the file; only this frame is not written.
 */
export interface ModelPmiProductScope {
  /** The datum on another product, and its slot (0: primary). */
  letter: string;
  slot: number;
  /** The body the datum is on, which the file writes as its own part. */
  datumBodyId: BodyId;
  message: string;
}

export type ModelPmiResolution =
  | { ok: true; face: FaceTopology; productScope?: ModelPmiProductScope }
  | {
      ok: false;
      /**
       * A face reason (body-missing, not-found, ambiguous) is repaired by
       * re-picking the face; `datum-undefined` (#2260) by declaring the
       * datum or choosing another in its slot; `surface-incompatible`
       * (#2321) by another face or characteristic.
       */
      reason:
        | 'body-missing'
        | 'not-found'
        | 'ambiguous'
        | 'datum-undefined'
        | 'surface-incompatible';
      message: string;
      /**
       * The face the entry resolved to, when the face is fine and the
       * frame is broken for another reason: the editor still judges
       * characteristics by it.
       */
      face?: FaceTopology;
    };

export { modelPmiName };

/** What the frame editor calls each datum slot, by precedence. */
export const PMI_DATUM_SLOTS = ['Primary', 'Secondary', 'Tertiary'] as const;

type Bodies = Readonly<Record<string, GeometryBodyRepresentation | undefined>>;

/** The first datum letter not taken: A, B, … (no I, O, Q), then AA, …. */
function nextDatumLetter(used: Iterable<string>): string {
  const taken = new Set(used);
  const singles = [...'ABCDEFGHJKLMNPRSTUVWXYZ'];
  for (const letter of singles) if (!taken.has(letter)) return letter;
  for (const first of singles)
    for (const second of singles)
      if (!taken.has(first + second)) return first + second;
  return 'A';
}

/**
 * #2262: the products an AP242 export of all bodies writes, as the export
 * decides them (`stepPmiPartsOf`): one product for every body, or, once a
 * written body sits in an Objects folder or is placed by an assembly part,
 * each body its own part named after it. Null for the one product. A frame
 * is written only with datums on its own product, so a datum on another
 * written body is then out of its reference frame.
 */
export interface ModelPmiProducts {
  /** What splits the bodies into parts. */
  cause: 'folders' | 'assembly';
  /** Each body's name, which its part in the file takes. */
  names: ReadonlyMap<string, string>;
  /** The bodies the export writes, each its own part. */
  written: ReadonlySet<string>;
}

/**
 * `isShown` leaves out bodies the workspace hides, which an export of all
 * bodies does not write; consumed bodies are left out here. Assembly parts
 * resolve to bodies as the export resolves them (built, not consumed, not
 * hidden by a parameter), before which bodies it writes is asked. A body
 * shown by a part pinned to another configuration row is drawn from that
 * row, which may leave it out: it is not counted toward a product tree, nor
 * as a written body, so a split this cannot confirm is never shown (the
 * export still names any frame it leaves out). Nor is a body STEP does not
 * write as a solid (a mesh reference) or one a failed history step stands
 * in for, which the export withholds. Which steps failed is the session's
 * typed warning record, which the document does not keep: `failedFeatureIds`
 * gives it. An empty set is no evidence (the session gives one while its
 * record describes an older build), so then, as without a set, a build that
 * warned of anything may hold such a stand-in, and no split is claimed.
 */
export function modelPmiProducts(
  document: ProjectDocument | undefined,
  bodies: Bodies,
  isShown: (bodyId: BodyId) => boolean = () => true,
  failedFeatureIds?: ReadonlySet<FeatureId>
): ModelPmiProducts | null {
  if (!document || (!document.objectFolders && !document.assembly)) return null;
  const failures: readonly FeatureWarning[] | null =
    document.derived.featureWarnings ??
    (failedFeatureIds?.size
      ? [...failedFeatureIds].map((featureId) => ({
          featureId,
          featureName: '',
          message: '',
          kind: 'build-failed' as const
        }))
      : document.derived.warnings.length > 0
        ? null
        : []);
  if (!failures) return null;
  const parameterHidden = getParameterHiddenBodyIds(document);
  const live = (bodyId: BodyId) => {
    const body = bodies[bodyId];
    return body !== undefined && !body.consumed && !parameterHidden.has(bodyId);
  };
  const components = document.assembly?.components ?? [];
  const partBodies = components.length
    ? assemblyComponentBodies(document, live)
    : new Map<string, BodyId | null>();
  const activeRow = document.configurations?.activeRowId;
  const onActiveRow = (component: { configurationId?: string }) =>
    component.configurationId === undefined ||
    component.configurationId === activeRow;
  const fromOtherRow = new Set<string>();
  for (const component of components) {
    const bodyId = partBodies.get(component.id);
    if (bodyId && !onActiveRow(component)) fromOtherRow.add(bodyId);
  }
  const withheld = failedHistoryExportBodies(document, failures);
  const written = new Set<string>(
    document.bodyOrder.filter(
      (bodyId) =>
        live(bodyId) &&
        bodies[bodyId]!.exportableStep &&
        isShown(bodyId) &&
        !fromOtherRow.has(bodyId) &&
        !withheld.has(bodyId)
    )
  );
  const folders = objectFolderPlacements(document);
  // An empty folder, or one holding no written body, writes no product
  // tree: the file stays one product.
  const foldered = [...written].some(
    (bodyId) => (folders.get(bodyId as BodyId) ?? null) !== null
  );
  // A part placing a written body makes a product tree whatever the
  // folders are, so taking bodies out of folders is no remedy there.
  const placed = components.some((component) => {
    const bodyId = partBodies.get(component.id);
    return !!bodyId && onActiveRow(component) && written.has(bodyId);
  });
  const cause = placed ? 'assembly' : foldered ? 'folders' : null;
  if (!cause) return null;
  const names = new Map<string, string>();
  for (const node of Object.values(document.nodes))
    if (node.kind === 'body') names.set(node.bodyId, node.name);
  return { cause, names, written };
}

/**
 * #2262: each datum letter's body where a datum feature with it resolves
 * (the last one, as the export keeps it). A declared letter missing here
 * has no datum the export can write.
 */
function datumBodies(
  annotations: readonly ModelPmiAnnotation[],
  resolutions: ReadonlyMap<ModelPmiId, ModelPmiResolution>
): Map<string, BodyId> {
  const at = new Map<string, BodyId>();
  for (const entry of annotations)
    if (entry.kind === 'datum-feature' && resolutions.get(entry.pmiId)?.ok)
      at.set(entry.letter, entry.face.bodyId);
  return at;
}

/**
 * #2262: the first datum reference, by slot, that puts the frame on
 * `frameBody` out of AP242 because its datum is on another written part;
 * null when the first reference the export would stop at is anything else
 * (an undeclared or broken datum, a datum the file does not write), or
 * when every datum is on the frame's own part.
 */
function otherProductSlot(
  datums: readonly { letter: string }[],
  datumAt: ReadonlyMap<string, BodyId>,
  products: ModelPmiProducts,
  frameBody: BodyId
): number | null {
  if (!products.written.has(frameBody)) return null;
  for (let slot = 0; slot < datums.length; slot += 1) {
    const datumBody = datumAt.get(datums[slot]!.letter);
    if (datumBody === undefined || !products.written.has(datumBody))
      return null;
    if (datumBody !== frameBody) return slot;
  }
  return null;
}

/**
 * #2262: for the frame editor, each declared datum letter a frame on
 * `bodyId` could name but an AP242 export would leave out, with the name of
 * the body (the separate part) it is on.
 */
export function datumsOnOtherProducts(
  pmi: ModelPmiSet | undefined,
  resolutions: ReadonlyMap<ModelPmiId, ModelPmiResolution>,
  products: ModelPmiProducts | null,
  bodyId: BodyId
): Map<string, string> {
  const out = new Map<string, string>();
  if (!products) return out;
  if (!products.written.has(bodyId)) return out;
  for (const [letter, datumBody] of datumBodies(
    pmi?.annotations ?? [],
    resolutions
  ))
    if (datumBody !== bodyId && products.written.has(datumBody))
      out.set(letter, products.names.get(datumBody) ?? 'another body');
  return out;
}

function productScopeMessage(
  products: ModelPmiProducts,
  letter: string,
  slot: number,
  datumBodyId: BodyId,
  frameBodyId: BodyId
): string {
  const datumBody = products.names.get(datumBodyId) ?? 'another body';
  const frameBody = products.names.get(frameBodyId) ?? 'its body';
  const which = `${(PMI_DATUM_SLOTS[slot] ?? 'Datum').toLowerCase()} datum ${letter}`;
  return products.cause === 'folders'
    ? `AP242 leaves this frame out: its ${which} is on ${datumBody}, and with Objects folders the file writes ${datumBody} and ${frameBody} as separate parts. Choose a datum on ${frameBody}, or take the bodies out of folders so the file writes one part.`
    : `AP242 leaves this frame out: its ${which} is on ${datumBody}, and the assembly's parts make the file write ${datumBody} and ${frameBody} as separate parts. Choose a datum on ${frameBody}.`;
}

/**
 * Each entry's face now, or why it has none. With `products` (#2262), a
 * resolved frame whose datum is on another product carries the AP242
 * export constraint as `productScope`.
 */
export function resolveModelPmi(
  pmi: ModelPmiSet | undefined,
  bodies: Bodies,
  products: ModelPmiProducts | null = null
): Map<ModelPmiId, ModelPmiResolution> {
  const annotations = pmi?.annotations ?? [];
  const letters = new Set(
    annotations.flatMap((entry) =>
      entry.kind === 'datum-feature' ? [entry.letter] : []
    )
  );
  const out = new Map<ModelPmiId, ModelPmiResolution>();
  for (const annotation of annotations) {
    const found = resolveFace(bodies[annotation.face.bodyId], annotation.face);
    if (!found.ok) {
      out.set(annotation.pmiId, {
        ok: false,
        reason: found.reason,
        message: topologyResolutionMessage(found.reason).replace(
          'this measured',
          'this tolerances'
        )
      });
      continue;
    }
    if (annotation.kind === 'feature-control-frame') {
      const surface = modelPmiSurfaceError(
        annotation.characteristic,
        found.entry.geometry?.surfaceType
      );
      if (surface) {
        out.set(annotation.pmiId, {
          ok: false,
          reason: 'surface-incompatible',
          message: surface,
          face: found.entry
        });
        continue;
      }
      const undeclared = (annotation.datums ?? []).flatMap((datum, slot) =>
        letters.has(datum.letter) ? [] : [{ letter: datum.letter, slot }]
      );
      if (undeclared.length > 0) {
        out.set(annotation.pmiId, {
          ok: false,
          reason: 'datum-undefined',
          message: undeclaredDatumMessage(undeclared),
          face: found.entry
        });
        continue;
      }
    }
    out.set(annotation.pmiId, { ok: true, face: found.entry });
  }
  if (!products) return out;
  const datumAt = datumBodies(annotations, out);
  for (const annotation of annotations) {
    const resolution = out.get(annotation.pmiId);
    if (annotation.kind !== 'feature-control-frame' || !resolution?.ok)
      continue;
    const frameBody = annotation.face.bodyId;
    const slot = otherProductSlot(
      annotation.datums ?? [],
      datumAt,
      products,
      frameBody
    );
    if (slot === null) continue;
    const letter = annotation.datums![slot]!.letter;
    const datumBodyId = datumAt.get(letter)!;
    out.set(annotation.pmiId, {
      ...resolution,
      productScope: {
        letter,
        slot,
        datumBodyId,
        message: productScopeMessage(
          products,
          letter,
          slot,
          datumBodyId,
          frameBody
        )
      }
    });
  }
  return out;
}

/**
 * #2260: which reference no datum feature declares, by slot, and how to
 * repair it (not by re-picking the face, which is fine).
 */
function undeclaredDatumMessage(
  undeclared: readonly { letter: string; slot: number }[]
): string {
  const named = undeclared.map(
    ({ letter, slot }) =>
      `${(PMI_DATUM_SLOTS[slot] ?? 'Datum').toLowerCase()} datum ${letter}`
  );
  const list =
    named.length === 1
      ? named[0]!
      : `${named.slice(0, -1).join(', ')} and ${named[named.length - 1]!}`;
  const letters = undeclared.map(({ letter }) => letter).join(', ');
  return `This frame's ${list} ${named.length === 1 ? 'is' : 'are'} not declared on the model. Add a datum feature ${letters} to a face, or choose a declared datum in ${named.length === 1 ? 'that slot' : 'those slots'}.`;
}

/** A frame's cells, its amount written in the document's units. */
export function modelFrameCells(
  annotation: Extract<ModelPmiAnnotation, { kind: 'feature-control-frame' }>
): FrameCells {
  return {
    characteristic: annotation.characteristic,
    tolerance: formatModelPmiAmount(annotation.amount),
    diameterZone: annotation.diameterZone === true,
    ...(annotation.material ? { material: annotation.material } : {}),
    datums: (annotation.datums ?? []).map((datum) => ({ ...datum }))
  };
}

/** A new frame's tolerance: about 0.1 mm, a round number in each unit. */
const DEFAULT_AMOUNT: Readonly<Record<UnitSystem, number>> = {
  mm: 0.1,
  cm: 0.01,
  m: 0.0001,
  inch: 0.004
};

/**
 * The stored face of a picked face, as a drawing stores one: its lineage
 * when it is trusted and names this face alone, else its hash; null when
 * neither picks out this face alone.
 */
export function pmiFaceRef(
  bodies: Bodies,
  bodyId: BodyId,
  hash: number
): DrawingFaceRef | null {
  const body = bodies[bodyId];
  const face = body?.topology?.faces.find(
    (candidate) => candidate.hash === hash
  );
  if (!face) return null;
  // The lineage name when it is this face's current one and storable;
  // either way the reference must resolve back to this face alone.
  const full: DrawingFaceRef = {
    bodyId,
    hash: face.hash,
    ...(face.reference ? { reference: face.reference } : {})
  };
  const ref =
    face.reference &&
    face.reference.currentHash === face.hash &&
    drawingFaceRefError(full) === null
      ? full
      : { bodyId, hash: face.hash };
  const found = resolveFace(body, ref);
  return found.ok && found.entry === face ? ref : null;
}

/**
 * A new datum feature (the next free letter) or frame on `face`, its leader
 * landing on `anchor`. A frame starts as a form tolerance, which needs no
 * datum, that applies to the face's surface (`modelPmiSurfaceError`):
 * cylindricity on a cylinder, circularity on another surface of
 * revolution, flatness on a plane. Any other face (a B-spline face, whose
 * class does not say what surface it is) starts as profile of a surface,
 * which any face takes.
 */
export function draftModelPmi(
  kind: ModelPmiAnnotation['kind'],
  face: DrawingFaceRef,
  anchor: Vector3,
  pmi: ModelPmiSet | undefined,
  units: UnitSystem,
  geometry?: Pick<FaceGeometry, 'surfaceType'>
): ModelPmiAnnotation {
  const base = {
    pmiId: createModelPmiId(),
    face,
    anchor: { x: anchor.x, y: anchor.y, z: anchor.z }
  };
  if (kind === 'datum-feature')
    return {
      ...base,
      kind,
      letter: nextDatumLetter(
        (pmi?.annotations ?? []).flatMap((entry) =>
          entry.kind === 'datum-feature' ? [entry.letter] : []
        )
      )
    };
  const surface = geometry?.surfaceType;
  return {
    ...base,
    kind,
    characteristic:
      surface === 'cylinder'
        ? 'cylindricity'
        : surface === 'cone' || surface === 'sphere' || surface === 'torus'
          ? 'circularity'
          : surface === 'plane'
            ? 'flatness'
            : 'profile-surface',
    amount: DEFAULT_AMOUNT[units]
  };
}

/** Where a face's label anchors when no pick point is known: its centre. */
export function faceAnchor(face: FaceTopology): Vector3 | null {
  const geometry = face.geometry;
  const point = geometry?.centroid ?? geometry?.center;
  return point ? { x: point.x, y: point.y, z: point.z } : null;
}

/** Whether a characteristic needs a datum (for the editor). */
export function needsDatum(
  annotation: Extract<ModelPmiAnnotation, { kind: 'feature-control-frame' }>
): boolean {
  return DRAWING_DATUM_REQUIRED_CHARACTERISTICS.includes(
    annotation.characteristic
  );
}

const PX_PER_MM = 4;

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** A frame layout as standalone SVG markup, in CSS pixels. */
function layoutSvg(layout: FrameLayout): string {
  const pad = 0.5;
  const { x, y, width, height } = layout.box;
  const w = (width + 2 * pad) * PX_PER_MM;
  const h = (height + 2 * pad) * PX_PER_MM;
  // Paper y is up; SVG y is down.
  const px = (u: number) => ((u - x + pad) * PX_PER_MM).toFixed(2);
  const py = (v: number) => ((y + height + pad - v) * PX_PER_MM).toFixed(2);
  const paths = layout.strokes.map((stroke) => {
    const points: string[] = [];
    for (let i = 0; i + 1 < stroke.points.length; i += 2)
      points.push(`${px(stroke.points[i]!)},${py(stroke.points[i + 1]!)}`);
    const d = `M${points.join('L')}${stroke.closed || stroke.filled ? 'Z' : ''}`;
    return stroke.filled
      ? `<path d="${d}" class="pmi-fill"/>`
      : `<path d="${d}" class="pmi-stroke"/>`;
  });
  const texts = layout.texts.map(
    (text) =>
      `<text x="${px(text.x)}" y="${py(text.y)}" font-size="${(
        (text.sizeMm / 0.718) *
        PX_PER_MM
      ).toFixed(
        2
      )}"${text.align === 'middle' ? ' text-anchor="middle"' : ''}>${escapeXml(text.text)}</text>`
  );
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w.toFixed(1)}" height="${h.toFixed(1)}" viewBox="0 0 ${w.toFixed(2)} ${h.toFixed(2)}" aria-hidden="true">${paths.join('')}${texts.join('')}</svg>`;
}

/** An entry's frame or datum symbol, drawn as on a drawing. */
export function modelPmiSvg(
  annotation: ModelPmiAnnotation,
  layouts: PmiFrameLayouts
): string {
  return layoutSvg(
    annotation.kind === 'datum-feature'
      ? layouts.datumFeatureLayout(annotation.letter, [0, 0], null)
      : layouts.featureControlFrameLayout(modelFrameCells(annotation), [0, 0])
  );
}

/** One viewport label: where it anchors, what it draws, and its state. */
export interface PmiViewportLabel {
  pmiId: string;
  /** The body the entry's face is on: Assemble poses the label with it. */
  bodyId: string;
  anchor: Vector3;
  svg: string;
  name: string;
  broken: boolean;
  /**
   * #2262: why an AP242 export leaves this resolved frame out (its datum
   * is on another product); absent when it is written.
   */
  exportNote?: string;
  selected: boolean;
}

type V3 = { x: number; y: number; z: number };

/** The point of triangle (a, b, c) nearest `p` (Ericson, RTCD 5.1.5). */
function nearestOnTriangle(p: V3, a: V3, b: V3, c: V3): V3 {
  const sub = (u: V3, v: V3) => ({ x: u.x - v.x, y: u.y - v.y, z: u.z - v.z });
  const dot = (u: V3, v: V3) => u.x * v.x + u.y * v.y + u.z * v.z;
  const at = (u: V3, v: V3, t: number) => ({
    x: u.x + v.x * t,
    y: u.y + v.y * t,
    z: u.z + v.z * t
  });
  const ab = sub(b, a);
  const ac = sub(c, a);
  const ap = sub(p, a);
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const bp = sub(p, b);
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return at(a, ab, d1 / (d1 - d3));
  const cp = sub(p, c);
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return at(a, ac, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0)
    return at(b, sub(c, b), (d4 - d3) / (d4 - d3 + (d5 - d6)));
  const denominator = 1 / (va + vb + vc);
  const v = vb * denominator;
  const w = vc * denominator;
  return {
    x: a.x + ab.x * v + ac.x * w,
    y: a.y + ab.y * v + ac.y * w,
    z: a.z + ab.z * v + ac.z * w
  };
}

/**
 * Where an entry's leader lands now: the point of its face, as the model
 * has it now, nearest the stored anchor. A face that moved or changed size
 * carries its label with it, and a label never sits on another face. The
 * stored anchor when the face's triangles are not at hand.
 */
export function pmiAnchorOnFace(
  body: GeometryBodyRepresentation | undefined,
  face: FaceTopology,
  anchor: V3
): V3 {
  const mesh = body?.mesh;
  if (!mesh || face.triangleCount <= 0) return anchor;
  const vertex = (index: number): V3 => {
    const at = mesh.indices[index]! * 3;
    return {
      x: mesh.vertices[at]!,
      y: mesh.vertices[at + 1]!,
      z: mesh.vertices[at + 2]!
    };
  };
  let best: V3 | null = null;
  let bestDistance = Infinity;
  const end = (face.triangleStart + face.triangleCount) * 3;
  for (let index = face.triangleStart * 3; index + 2 < end; index += 3) {
    const point = nearestOnTriangle(
      anchor,
      vertex(index),
      vertex(index + 1),
      vertex(index + 2)
    );
    const distance =
      (point.x - anchor.x) ** 2 +
      (point.y - anchor.y) ** 2 +
      (point.z - anchor.z) ** 2;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = point;
    }
  }
  return best ?? anchor;
}

export function pmiViewportLabels(
  pmi: ModelPmiSet | undefined,
  bodies: Bodies,
  selectedPmiId: string | null,
  layouts: PmiFrameLayouts,
  products: ModelPmiProducts | null = null
): PmiViewportLabel[] {
  const resolutions = resolveModelPmi(pmi, bodies, products);
  return (pmi?.annotations ?? []).map((annotation) => {
    const resolution = resolutions.get(annotation.pmiId);
    return {
      pmiId: annotation.pmiId,
      bodyId: annotation.face.bodyId,
      anchor: resolution?.ok
        ? pmiAnchorOnFace(
            bodies[annotation.face.bodyId],
            resolution.face,
            annotation.anchor
          )
        : annotation.anchor,
      svg: modelPmiSvg(annotation, layouts),
      name: modelPmiName(annotation),
      broken: !resolution?.ok,
      ...(resolution?.ok && resolution.productScope
        ? { exportNote: resolution.productScope.message }
        : {}),
      selected: annotation.pmiId === selectedPmiId
    };
  });
}
