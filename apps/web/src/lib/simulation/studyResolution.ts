import {
  drawingFaceRefError,
  solverMaterial,
  type BodyId,
  type FaceTopology,
  type GeometryBodyRepresentation,
  type ProjectDocument,
  type SimulationStudy,
  type SolverMaterial,
  type StudyFaceRef,
  type StudyLoad,
  type StudySupport
} from '@openzcad/shared';
import {
  bodyMaterialReader,
  simulationStudyBody
} from '@openzcad/document-core';
import { resolveFace } from '../topologyResolution';

/**
 * L16 slice C: a stored study read against the bodies as they are now. Its
 * part is followed to the body it is now, and each face is found by lineage,
 * then by hash, or is broken; nothing is rebound to a nearby face. `problems`
 * is everything that keeps the study from being solved.
 */

type Bodies = Readonly<Record<string, GeometryBodyRepresentation | undefined>>;

export interface ResolvedStudyFace {
  face: FaceTopology;
  /** Its place in the body's own face order, which the engine counts by. */
  index: number;
}

export interface ResolvedStudyItem {
  item: StudySupport | StudyLoad;
  /** The faces found, each once. */
  faces: ResolvedStudyFace[];
  /** How many of its faces no longer resolve. */
  lostFaces: number;
  /** Why it cannot be used as it is, or null. */
  problem: string | null;
}

export interface ResolvedStudy {
  study: SimulationStudy;
  /** The body the study's part is now, or null when there is none. */
  bodyId: BodyId | null;
  supports: ResolvedStudyItem[];
  loads: ResolvedStudyItem[];
  material: SolverMaterial | null;
  /** Empty when the study can be solved. */
  problems: string[];
}

/** How far a unit normal may be off an axis and still count as along it. */
const AXIS_TOLERANCE = 1e-6;

/**
 * The stored form of the face `hash` of `body`: its lineage when that names
 * this face alone, else its hash; null when neither picks it out.
 */
export function studyFaceRef(
  body: GeometryBodyRepresentation | undefined,
  hash: number
): StudyFaceRef | null {
  const faces = body?.topology?.faces.filter((entry) => entry.hash === hash);
  if (!body || faces?.length !== 1) return null;
  const face = faces[0]!;
  const finds = (ref: StudyFaceRef) => {
    const found = resolveFace(body, ref);
    return found.ok && found.entry === face;
  };
  if (face.reference) {
    const named = { hash, reference: face.reference };
    if (
      drawingFaceRefError({ ...named, bodyId: body.bodyId }) === null &&
      finds(named)
    )
      return named;
  }
  return finds({ hash }) ? { hash } : null;
}

function isFlatAlongAxis({ geometry }: FaceTopology): boolean {
  const normal = geometry?.surfaceType === 'plane' ? geometry.normal : null;
  return (
    !!normal &&
    [normal.x, normal.y, normal.z].some(
      (component) => Math.abs(component) >= 1 - AXIS_TOLERANCE
    )
  );
}

function resolveItem(
  item: StudySupport | StudyLoad,
  body: GeometryBodyRepresentation | undefined
): ResolvedStudyItem {
  if (item.kind === 'weight')
    return { item, faces: [], lostFaces: 0, problem: null };
  const faces = new Map<number, ResolvedStudyFace>();
  let lostFaces = 0;
  let ambiguous = false;
  for (const ref of item.faces) {
    const found = resolveFace(body, ref);
    if (found.ok)
      faces.set(found.index, { face: found.entry, index: found.index });
    else {
      lostFaces += 1;
      ambiguous ||= found.reason === 'ambiguous';
    }
  }
  const lost =
    lostFaces === 1 ? 'One of its faces' : `${lostFaces} of its faces`;
  return {
    item,
    faces: [...faces.values()],
    lostFaces,
    problem:
      lostFaces > 0
        ? `${lost} ${
            ambiguous
              ? 'can no longer be told apart from another'
              : `${lostFaces === 1 ? 'is' : 'are'} no longer on the body`
          }. Pick the faces again or delete it.`
        : item.kind === 'sliding' &&
            ![...faces.values()].every(({ face }) => isFlatAlongAxis(face))
          ? 'A sliding support needs flat faces square to the X, Y or Z axis.'
          : null
  };
}

export function resolveStudy(
  document: ProjectDocument,
  study: SimulationStudy,
  bodies: Bodies = document.derived.bodyRepresentations
): ResolvedStudy {
  const found = simulationStudyBody(document, study, (bodyId) => {
    const body = bodies[bodyId];
    return body !== undefined && !body.consumed;
  });
  const body = found.ok ? bodies[found.bodyId] : undefined;
  const supports = study.supports.map((item) => resolveItem(item, body));
  const loads = study.loads.map((item) => resolveItem(item, body));
  const problems: string[] = [];
  if (!found.ok)
    problems.push(
      found.reason === 'missing'
        ? 'The body of this study is no longer in the model.'
        : 'The body of this study was split into several. Add a study for the one you need.'
    );
  else if (!body?.topology?.faces.length)
    problems.push('This body has no exact faces, so it cannot be studied.');
  const material = found.ok
    ? solverMaterial(
        bodyMaterialReader(document)(found.bodyId) ?? { kind: 'unit' }
      )
    : null;
  if (material && !material.ok) problems.push(material.message);
  if (supports.length === 0)
    problems.push('Add a support: nothing holds the body yet.');
  if (loads.length === 0) problems.push('Add a load: nothing acts on it yet.');
  if (found.ok)
    for (const [name, items] of [
      ['Support', supports],
      ['Load', loads]
    ] as const)
      items.forEach(({ problem }, index) => {
        if (problem) problems.push(`${name} ${index + 1}: ${problem}`);
      });
  return {
    study,
    bodyId: found.ok ? found.bodyId : null,
    supports,
    loads,
    material: material?.ok ? material.material : null,
    problems
  };
}
