import {
  projectEdgeToSketch,
  projectableCurveFromTopology,
  type PlaneBasis,
  type SketchProjectionGeometry
} from '@openzcad/geometry';
import { listFeaturesInOrder } from '@openzcad/document-core';
import { ownEntry } from '@openzcad/shared';
import type {
  EdgeTopology,
  ProjectDocument,
  SketchNode,
  SketchObjectData,
  SketchProjectionMode,
  SketchProjectionSource,
  TopologySelection
} from '@openzcad/shared';

/**
 * I01: what a Project pick would add to the sketch. The commit
 * (`projectionFromPick`) and the viewport's hover over the Project tool both
 * read a pick through `projectionPickOutcome`, so the hover lights a pick
 * exactly when the click would be accepted for it.
 */

/** Whether two linked sources name the same model edge. */
export function sameProjectionSource(
  a: SketchProjectionSource | undefined,
  b: SketchProjectionSource | undefined
): boolean {
  return (
    a !== undefined &&
    b !== undefined &&
    a.bodyId === b.bodyId &&
    a.edgeReference.producingFeatureId === b.edgeReference.producingFeatureId &&
    a.edgeReference.lineageName === b.edgeReference.lineageName
  );
}

/**
 * The linked sources a sketch already projects, so a pick does not repeat
 * one. A re-pick leaves out the object being repaired: its own source is
 * the one being replaced.
 */
function linkedSources(
  document: ProjectDocument,
  sketch: SketchNode | null,
  except?: string
): SketchProjectionSource[] {
  return (sketch?.objectIds ?? []).flatMap((objectId) => {
    if (objectId === except) return [];
    const node = ownEntry(document.nodes, objectId);
    const projection =
      node?.kind === 'sketch-object' ? node.data.projection : undefined;
    return projection?.mode === 'linked' ? [projection.source] : [];
  });
}

/** The published edges a pick names: one edge, or a face's boundary. */
export function projectionPickEdges(
  edges: readonly EdgeTopology[],
  selection: Pick<TopologySelection, 'kind' | 'topologyId' | 'hash'>
): EdgeTopology[] {
  if (selection.kind === 'edge') {
    const edge = edges.find((candidate) =>
      selection.topologyId !== undefined
        ? candidate.topologyId === selection.topologyId
        : candidate.hash === selection.hash
    );
    return edge ? [edge] : [];
  }
  if (selection.kind === 'face' && selection.hash !== undefined) {
    return edges.filter(
      (edge) =>
        edge.displayRole !== 'seam' &&
        edge.adjacentFaceHashes?.includes(selection.hash!) === true
    );
  }
  return [];
}

/** The published edges a pick names, read from the document's topology. */
export function documentPickEdges(
  document: ProjectDocument,
  selection: TopologySelection
): EdgeTopology[] {
  return projectionPickEdges(
    ownEntry(document.derived.bodyRepresentations, selection.bodyId)?.topology
      ?.edges ?? [],
    selection
  );
}

export interface ProjectionPickInput {
  document: ProjectDocument;
  sketch: SketchNode | null;
  selection: TopologySelection;
  basis: PlaneBasis;
  mode: SketchProjectionMode;
  /** A re-pick: the object whose source the pick replaces. */
  repairing?: string;
}

/** One edge a pick would add, with its projection onto the plane. */
export interface ProjectionPickEdge {
  edge: EdgeTopology;
  source: SketchProjectionSource | undefined;
  data: SketchProjectionGeometry;
}

/**
 * The edges a pick would add to the sketch, in pick order, after every rule
 * the commit applies: a linked pick leaves out an edge without a verified
 * identity and one the sketch already follows (except the object being
 * re-picked), and any pick leaves out an edge that does not project onto
 * the plane. `skipped` names each reason once.
 */
export function projectionPickOutcome(
  input: ProjectionPickInput,
  options: {
    /**
     * Keep a linked edge without a verified identity (its `source` is then
     * undefined), so a caller can see that the pick's outcome still waits on
     * identities the build has not published. The commit leaves this off.
     */
    keepUnverified?: boolean;
  } = {}
): {
  edges: EdgeTopology[];
  added: ProjectionPickEdge[];
  skipped: string[];
} {
  const { document, selection, basis, mode } = input;
  const edges =
    selection.kind === 'body' ? [] : documentPickEdges(document, selection);
  const existing =
    mode === 'linked'
      ? linkedSources(document, input.sketch, input.repairing)
      : [];
  const added: ProjectionPickEdge[] = [];
  const skipped: string[] = [];
  for (const edge of edges) {
    const source = edge.reference
      ? { bodyId: selection.bodyId, edgeReference: edge.reference }
      : undefined;
    if (mode === 'linked' && !source && !options.keepUnverified) {
      skipped.push(
        'an edge has no verified identity, so it cannot stay linked (project it unlinked instead)'
      );
      continue;
    }
    if (
      mode === 'linked' &&
      existing.some((entry) => sameProjectionSource(entry, source))
    ) {
      skipped.push('an edge is already projected linked into this sketch');
      continue;
    }
    const outcome = projectEdgeToSketch(
      projectableCurveFromTopology(edge),
      basis
    );
    if (outcome.status === 'refused') {
      skipped.push(outcome.reason.replace(/\.$/, ''));
      continue;
    }
    added.push({ edge, source, data: outcome.data });
  }
  return { edges, added, skipped: [...new Set(skipped)] };
}

/** Whether a Project pick would add anything to the sketch. */
export function projectionPickProjects(input: ProjectionPickInput): boolean {
  return projectionPickOutcome(input).added.length > 0;
}

/**
 * Whether a re-pick would take this pick as the repaired object's new
 * source: after the commit's own filtering it adds exactly one edge (a face
 * whose other boundary edges the sketch already follows qualifies), that
 * edge is not one another object already follows, and it projects to the
 * same kind of curve the object is (`repickedProjectionData`).
 */
export function projectionRepickAccepts(
  input: Omit<ProjectionPickInput, 'mode' | 'repairing'> & {
    repairing: string;
    objectKind: SketchObjectData['objectKind'];
  }
): boolean {
  const { added } = projectionPickOutcome({ ...input, mode: 'linked' });
  return added.length === 1 && added[0]!.data.objectKind === input.objectKind;
}

/**
 * Whether the exact build can re-find a linked source at the sketch's place
 * in the history, from what that build published:
 *
 * - The sketch was built and its source body was there. The build lists,
 *   per sketch it reached, the bodies its linked sources resolve on
 *   (`derived.sketchProjectionBodies`, the lookup that resolves them). A
 *   sketch it did not reach — rolled back, suppressed, paused, or failed —
 *   has no entry, and nothing linked can be confirmed there. A body made or
 *   passed through only after the sketch is not listed.
 * - The edge itself existed there: the feature that produced it comes no
 *   later than the sketch's own feature, since a later feature's edge on an
 *   earlier body is not on the body the sketch sees.
 *
 * A new sketch goes at the end of the history, after every feature, where
 * every body on screen is there.
 */
function sourceAtSketchPlace(
  document: ProjectDocument,
  sketch: SketchNode | null,
  sources: readonly SketchProjectionSource[]
): boolean {
  if (!sketch) return true;
  const bodies = document.derived.sketchProjectionBodies?.[sketch.sketchId];
  if (!bodies) return false;
  const features = listFeaturesInOrder(document);
  const order = new Map(
    features.map((feature, index) => [feature.featureId as string, index])
  );
  const sketchIndex = features.findIndex(
    (feature) =>
      feature.data.featureKind === 'sketch' &&
      feature.data.sketchId === sketch.sketchId
  );
  return sources.every((source) => {
    const producer = order.get(source.edgeReference.producingFeatureId);
    return (
      bodies.includes(source.bodyId) &&
      (producer === undefined || producer <= sketchIndex)
    );
  });
}

/**
 * The Project step's acceptance rule: whether a click on this pick would be
 * taken. The hover over the Project tool lights a pick only when this holds.
 * It reads the published document the click decides on and applies the
 * commit's rules (`projectionPickOutcome`) and, for a linked pick, the exact
 * build's checks the click then waits for:
 *
 * - Every edge the pick would add has a verified identity. While one does
 *   not, the click first rebuilds for identities and the outcome depends on
 *   what that publishes — a re-pick's single edge may become two, or an
 *   edge may turn out to come from a later feature — so the pick is not
 *   accepted yet. The hover asks for the identities, and lights once the
 *   build has published them.
 * - Every added source can be re-found at the sketch's place in the history
 *   (`sourceAtSketchPlace`).
 *
 * A re-pick takes exactly one edge of the repaired object's kind of curve;
 * one whose repaired object is gone (`objectKind` null) takes nothing.
 */
export function projectionPickAccepted(
  rule: Omit<ProjectionPickInput, 'selection' | 'repairing'> & {
    repair?: {
      objectId: string;
      objectKind: SketchObjectData['objectKind'] | null;
    } | null;
  },
  selection: TopologySelection
): boolean {
  const { repair, ...input } = rule;
  if (repair && repair.objectKind === null) return false;
  const mode = repair ? 'linked' : input.mode;
  const { added } = projectionPickOutcome(
    {
      ...input,
      mode,
      selection,
      ...(repair ? { repairing: repair.objectId } : {})
    },
    { keepUnverified: true }
  );
  if (mode === 'linked') {
    const sources = added.flatMap(({ source }) => (source ? [source] : []));
    if (
      sources.length < added.length ||
      !sourceAtSketchPlace(input.document, input.sketch, sources)
    ) {
      return false;
    }
  }
  return repair
    ? added.length === 1 && added[0]!.data.objectKind === repair.objectKind
    : added.length > 0;
}
