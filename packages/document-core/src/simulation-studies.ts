import {
  assertSimulationStudySet,
  deepClone,
  type BodyId,
  type ProjectDocument,
  type SimulationStudy,
  type SimulationStudyId
} from '@openzcad/shared';
import { bodySources } from './body-materials';
import { assertSimulationStudySchema } from './document-content-schema';
import { booleanConsumedBodyIds } from './index';

/**
 * L16 simulation study commands (schema v178). Each carries the whole study
 * (add, update) or its id (delete), so undo, redo and replay reproduce the
 * same studies, and no rebuild reads any of it.
 */

export interface SimulationStudyAddInput {
  study: SimulationStudy;
}

/** The study as it should now be, whole; its id names the one replaced. */
export interface SimulationStudyUpdateInput {
  study: SimulationStudy;
}

export interface SimulationStudyDeleteInput {
  studyId: SimulationStudyId;
}

function withStudies(
  document: ProjectDocument,
  edit: (studies: SimulationStudy[]) => SimulationStudy[]
): ProjectDocument {
  assertSimulationStudySchema(document.schemaVersion);
  const before = document.simulation?.studies ?? [];
  const studies = edit(deepClone(before));
  // No change, no edit: the command manager records no version or undo.
  if (JSON.stringify(studies) === JSON.stringify(before)) return document;
  const simulation = studies.length > 0 ? { studies } : undefined;
  assertSimulationStudySet(simulation);
  const { simulation: _previous, ...rest } = document;
  return {
    ...rest,
    commandLog: [...document.commandLog],
    revisions: [...document.revisions],
    checkpoints: [...document.checkpoints],
    ...(simulation ? { simulation } : {}),
    version: document.version + 1
  };
}

function studyIndex(
  studies: readonly SimulationStudy[],
  studyId: SimulationStudyId
): number {
  const index = studies.findIndex((entry) => entry.studyId === studyId);
  if (index < 0) throw new Error('That study no longer exists.');
  return index;
}

/**
 * The first body of `bodyId`'s part: back through every step that remade it
 * under a new id. Deleting, adding or reordering such a step leaves it.
 */
function firstBodyOfPart(document: ProjectDocument, bodyId: BodyId): BodyId {
  const sources = bodySources(document);
  const seen = new Set<BodyId>([bodyId]);
  let first = bodyId;
  for (;;) {
    const source = sources.get(first);
    if (!source?.samePart || !sources.has(source.bodyId)) return first;
    if (seen.has(source.bodyId)) return first;
    first = source.bodyId;
    seen.add(first);
  }
}

/** Adds a study, on the part `study.bodyId` belongs to. */
export function addSimulationStudy(
  document: ProjectDocument,
  { study }: SimulationStudyAddInput
): ProjectDocument {
  return withStudies(document, (studies) => {
    if (studies.some((entry) => entry.studyId === study.studyId))
      throw new Error('That study already exists.');
    if (
      !Object.values(document.nodes).some(
        (node) => node.kind === 'body' && node.bodyId === study.bodyId
      )
    )
      throw new Error(`Body ${study.bodyId} is not in this project.`);
    return [
      ...studies,
      { ...deepClone(study), bodyId: firstBodyOfPart(document, study.bodyId) }
    ];
  });
}

export function updateSimulationStudy(
  document: ProjectDocument,
  { study }: SimulationStudyUpdateInput
): ProjectDocument {
  return withStudies(document, (studies) => {
    const index = studyIndex(studies, study.studyId);
    // Its faces are picked on its part: on another body they could only
    // find one that happens to look the same.
    if (studies[index]!.bodyId !== study.bodyId)
      throw new Error('A study keeps its body. Add a study for another one.');
    studies[index] = deepClone(study);
    return studies;
  });
}

export function deleteSimulationStudy(
  document: ProjectDocument,
  { studyId }: SimulationStudyDeleteInput
): ProjectDocument {
  return withStudies(document, (studies) => {
    studies.splice(studyIndex(studies, studyId), 1);
    return studies;
  });
}

export type SimulationStudyBody =
  | { ok: true; bodyId: BodyId }
  | {
      ok: false;
      /**
       * `missing`: nothing live is made from the part. `split`: several live
       * bodies are, and choosing one would be a guess.
       */
      reason: 'missing' | 'split';
    };

/** The bodies each body went into: the steps that consumed it made them. */
function bodiesMadeFrom(
  document: Pick<ProjectDocument, 'nodes'>
): Map<BodyId, BodyId[]> {
  const made = new Map<BodyId, BodyId[]>();
  const add = (from: BodyId, to: BodyId) => {
    const list = made.get(from) ?? [];
    if (!list.includes(to)) made.set(from, [...list, to]);
  };
  for (const [bodyId, source] of bodySources(document))
    if (source?.consumed) add(source.bodyId, bodyId);
  // A union or intersect is made of its tools as much as of its first body.
  for (const node of Object.values(document.nodes))
    if (
      node.kind === 'feature' &&
      node.bodyId &&
      node.data.featureKind === 'boolean' &&
      node.data.operation !== 'subtract'
    )
      for (const bodyId of booleanConsumedBodyIds(node.data))
        add(bodyId, node.bodyId);
  return made;
}

/**
 * Every body the studies' parts are or were made into. After a Combine the
 * kernel names faces only for a body that something asks about, and a study
 * asks: without the names a dimension edit would lose its faces.
 */
export function simulationStudyPartBodies(
  document: Pick<ProjectDocument, 'nodes' | 'simulation'>
): BodyId[] {
  const studies = document.simulation?.studies;
  if (!studies) return [];
  const made = bodiesMadeFrom(document);
  const bodies = new Set(studies.map(({ bodyId }) => bodyId));
  // A Set visits what is added to it on the way.
  for (const bodyId of bodies)
    for (const next of made.get(bodyId) ?? []) bodies.add(next);
  return [...bodies].sort();
}

/**
 * The body a study's part is now. It keeps its body while that one is live;
 * a later step that took it in (a fillet, a cut, a union) leaves the body it
 * made. A copy or a mirror is another part and is never followed. `isLive`
 * says whether a body is in the model now: built and not consumed.
 */
export function simulationStudyBody(
  document: ProjectDocument,
  study: Pick<SimulationStudy, 'bodyId'>,
  isLive: (bodyId: BodyId) => boolean
): SimulationStudyBody {
  const made = bodiesMadeFrom(document);
  const live = new Set<BodyId>();
  const seen = new Set<BodyId>([study.bodyId]);
  const pending = [study.bodyId];
  for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
    if (isLive(at)) {
      live.add(at);
      continue;
    }
    for (const next of made.get(at) ?? [])
      if (!seen.has(next)) {
        seen.add(next);
        pending.push(next);
      }
  }
  const [only] = live;
  if (only === undefined) return { ok: false, reason: 'missing' };
  return live.size === 1
    ? { ok: true, bodyId: only }
    : { ok: false, reason: 'split' };
}
