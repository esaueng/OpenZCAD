import type {
  GeometryBodyRepresentation,
  EdgeTopology,
  EdgeTopologyReferenceV5,
  FaceTopology,
  TopologyReferenceV5,
  TopologySelection
} from '@openzcad/shared';

/**
 * Fail-closed lookup of the face or edge a stored reference points at.
 *
 * ADR-011 is explicit that a reference resolves only when EXACTLY ONE
 * sub-shape carries the hash: "Zero matches raise 'no longer exists';
 * multiple matches raise 'geometrically ambiguous'. A missed resolution can
 * never select a nearby or positional substitute."
 *
 * Every consumer in this app reached for `Array.prototype.find` instead, which
 * silently answers "the first one". That is not a theoretical gap. A sphere
 * primitive publishes TWO faces carrying ONE hash — measured, not inferred:
 * `syncDocument` on a plain sphere returns `faces 2, unique 1` — because
 * Remus's two hemispheres are geometrically identical and ADR-011 hashes
 * geometry. Picking either hemisphere therefore bound to the first, and a
 * plate with two identical through-holes behaved the same way. The numbers
 * happened to agree, which is precisely why nobody noticed: the binding was
 * wrong even when the value looked right, and a measurement that survives a
 * rebuild by luck is not durable.
 */

export type TopologyResolutionReason =
  /** The body itself is gone from the projection. */
  | 'body-missing'
  /** No sub-shape carries this identity any more. */
  | 'not-found'
  /** More than one does, so choosing between them would be a guess. */
  | 'ambiguous';

/**
 * Which rung of the ladder answered. Load-bearing for anything anchored to a
 * raw position rather than to a named feature of the topology: an ADR-011 hash
 * is computed from quantized GEOMETRY, so a body that moved gets new hashes
 * and `hash` resolving proves the surface is where it was. `lineage` proves
 * only that the same feature produced it — ADR-013 verifies lineage across a
 * rigid-transform subset precisely so a MOVED face still resolves — which
 * means a stored surface point may no longer lie on it.
 */
export type TopologyResolutionRung = 'lineage' | 'hash';

export type TopologyLookup<T> =
  | { ok: true; entry: T; index: number; via: TopologyResolutionRung }
  | { ok: false; reason: TopologyResolutionReason };

/** What to say to a person when a measurement stops resolving. */
export function topologyResolutionMessage(
  reason: TopologyResolutionReason
): string {
  switch (reason) {
    case 'body-missing':
      return 'The body this measured is no longer in the model.';
    case 'not-found':
      return 'The geometry this measured no longer exists.';
    case 'ambiguous':
      return 'Two or more features now match this equally — re-pick to say which.';
  }
}

interface Identified {
  topologyId: string;
  hash: number;
  reference?: TopologyReferenceV5;
}

type Identity = Pick<TopologySelection, 'topologyId' | 'hash' | 'reference'>;

/**
 * Collects every entry matching a predicate rather than stopping at the first,
 * because the COUNT is the answer: one resolves, none is gone, more than one
 * is ambiguous and must fail rather than pick.
 */
function matchesOf<T>(
  entries: readonly T[],
  predicate: (entry: T) => boolean
): { entry: T; index: number }[] {
  const found: { entry: T; index: number }[] = [];
  entries.forEach((entry, index) => {
    if (predicate(entry)) {
      found.push({ entry, index });
    }
  });
  return found;
}

function lineageMatches<T extends Identified>(
  entries: readonly T[],
  reference: TopologyReferenceV5
): { entry: T; index: number }[] {
  return matchesOf(
    entries,
    (entry) =>
      entry.reference?.kind === reference.kind &&
      entry.reference.producingFeatureId === reference.producingFeatureId &&
      entry.reference.lineageName === reference.lineageName
  );
}

function hashMatches<T extends Identified>(
  entries: readonly T[],
  identity: Identity
): { entry: T; index: number }[] {
  if (identity.topologyId === undefined && identity.hash === undefined) {
    return [];
  }
  return matchesOf(
    entries,
    (entry) =>
      (identity.topologyId !== undefined &&
        entry.topologyId === identity.topologyId) ||
      (identity.hash !== undefined && entry.hash === identity.hash)
  );
}

/**
 * The resolution ladder: ADR-013 lineage first, then the ADR-011 hash.
 *
 * A lineage rung that finds NOTHING falls through to the hash rung rather than
 * failing there. That is deliberate and worth stating, because the stricter
 * reading — treat a lineage miss as terminal — costs real work for no safety.
 * ADR-013 layers lineage names additively ON TOP of the hash and verifies them
 * only for primitives, sweeps, and a rigid-transform subset; booleans, blends,
 * patterns, direct edits, and imported STEP stay hash-only by design. So a face
 * measured on a plain body loses its lineage the moment a boolean is applied
 * downstream, while its hash — the authoritative identity under ADR-011 —
 * survives untouched. Failing closed there would strand a still-valid
 * measurement.
 *
 * A lineage rung that finds MORE THAN ONE fails immediately and does not fall
 * through: two entries claiming the same lineage name is an ambiguity that the
 * hash cannot adjudicate, and ADR-011 forbids picking.
 *
 * A drawing section's cut edge (D03, `section.edge.<face>@<segment>`) is the
 * exception: its name counts the line's segments, so a document whose
 * segments were counted another way (a step at the depth the line already
 * runs at, once counted and now dropped, or a section saved under the
 * earlier plane-indexed names) can reuse a name for another span. There the
 * hash outranks the name: one hash match is the edge even when the name
 * names another, several hash matches resolve only to the one the name also
 * names, and only when no edge carries the hash does the name answer (a jog
 * that moved its span).
 */
function resolve<T extends Identified>(
  entries: readonly T[] | undefined,
  identity: Identity,
  kind: 'face' | 'edge'
): TopologyLookup<T> {
  if (!entries) {
    return { ok: false, reason: 'body-missing' };
  }
  // The hash rung is evaluated first even though lineage outranks it, so that
  // a lineage answer can still report whether the geometry itself is unchanged.
  const byHash = hashMatches(entries, identity);
  if (
    identity.reference?.kind === kind &&
    isSectionSegmentName(identity.reference.lineageName)
  ) {
    return resolveSectionSegment(entries, identity.reference, byHash);
  }
  if (identity.reference?.kind === kind) {
    const lineage = lineageMatches(entries, identity.reference);
    if (lineage.length === 1) {
      const entry = lineage[0]!;
      const unmoved = byHash.length === 1 && byHash[0]!.index === entry.index;
      return {
        ok: true,
        entry: entry.entry,
        index: entry.index,
        via: unmoved ? 'hash' : 'lineage'
      };
    }
    if (lineage.length > 1) {
      return { ok: false, reason: 'ambiguous' };
    }
  }
  if (byHash.length === 1) {
    return {
      ok: true,
      entry: byHash[0]!.entry,
      index: byHash[0]!.index,
      via: 'hash'
    };
  }
  return { ok: false, reason: byHash.length === 0 ? 'not-found' : 'ambiguous' };
}

/** A D03 section cut edge's name, which counts the line's segments. */
function isSectionSegmentName(name: string): boolean {
  return /^section\.edge\..+@\d+$/.test(name);
}

/** {@link resolve} for a section cut edge: the hash outranks its name. */
function resolveSectionSegment<T extends Identified>(
  entries: readonly T[],
  reference: TopologyReferenceV5,
  byHash: { entry: T; index: number }[]
): TopologyLookup<T> {
  if (byHash.length === 1) {
    const { entry, index } = byHash[0]!;
    return { ok: true, entry, index, via: 'hash' };
  }
  const lineage = lineageMatches(entries, reference);
  if (lineage.length > 1) return { ok: false, reason: 'ambiguous' };
  if (byHash.length > 1) {
    // The name may say which of the equal edges it is, never another one.
    const named = lineage[0];
    return named && byHash.some((match) => match.index === named.index)
      ? { ok: true, entry: named.entry, index: named.index, via: 'hash' }
      : { ok: false, reason: 'ambiguous' };
  }
  return lineage.length === 1
    ? {
        ok: true,
        entry: lineage[0]!.entry,
        index: lineage[0]!.index,
        via: 'lineage'
      }
    : { ok: false, reason: 'not-found' };
}

export function resolveFace(
  body: GeometryBodyRepresentation | undefined,
  identity: Identity
): TopologyLookup<FaceTopology> {
  if (!body) {
    return { ok: false, reason: 'body-missing' };
  }
  return resolve(body.topology?.faces, identity, 'face');
}

export function resolveEdge(
  body: GeometryBodyRepresentation | undefined,
  identity: Identity
): TopologyLookup<EdgeTopology> {
  if (!body) {
    return { ok: false, reason: 'body-missing' };
  }
  return resolve(body.topology?.edges, identity, 'edge');
}

/**
 * Commit-time reference refresh (K05 on-demand probe).
 *
 * A pick made before the demanded rebuild arrives carries a hash-only
 * identity while the current topology may already publish a
 * `boolean.edge.*` / carrier name for the same sub-shape. Commits must read
 * the name from the CURRENT published topology at commit time,
 * re-resolving by the selection's hash/topology id.
 *
 * Fail-closed: when the current topology does not name the sub-shape
 * unambiguously (zero or several matches, or the match carries no lineage
 * name), the stale reference is returned unchanged — exactly what is
 * persisted today (hash-only). Never guesses, never rebinds by proximity.
 */
export function refreshEdgeReferenceForCommit(
  body: GeometryBodyRepresentation | undefined,
  selection: Pick<TopologySelection, 'topologyId' | 'hash' | 'reference'>
): TopologyReferenceV5 | undefined {
  const stale = selection.reference;
  const lookup = resolveEdge(body, selection);
  if (!lookup.ok) {
    return stale;
  }
  const current = lookup.entry.reference;
  if (!current || current.kind !== 'edge') {
    return stale;
  }
  // The CURRENT name wins only when `resolve` found it unambiguously and it
  // still describes the picked sub-shape: the command contract requires each
  // reference's `currentHash` to match its legacy hash, so a lineage-only
  // move to a different hash keeps the stale reference instead.
  if (!current.lineageName || current.currentHash !== selection.hash) {
    return stale;
  }
  return current;
}

/** Face half of {@link refreshEdgeReferenceForCommit}. */
export function refreshFaceReferenceForCommit(
  body: GeometryBodyRepresentation | undefined,
  selection: Pick<TopologySelection, 'topologyId' | 'hash' | 'reference'>
): TopologyReferenceV5 | undefined {
  const stale = selection.reference;
  const lookup = resolveFace(body, selection);
  if (!lookup.ok) {
    return stale;
  }
  const current = lookup.entry.reference;
  if (!current || current.kind !== 'face') {
    return stale;
  }
  if (!current.lineageName || current.currentHash !== selection.hash) {
    return stale;
  }
  return current;
}

/**
 * Refresh a whole edge pick list for a fillet/chamfer commit. Hashes are
 * preserved verbatim; only the references are re-read from the current
 * topology. Fail-closed per entry: an unresolvable edge keeps its stale
 * reference (usually hash-only).
 */
export function refreshEdgeReferencesForCommit(
  body: GeometryBodyRepresentation | undefined,
  selections: readonly Pick<
    TopologySelection,
    'topologyId' | 'hash' | 'reference'
  >[]
): (TopologyReferenceV5 | undefined)[] {
  return selections.map((selection) =>
    refreshEdgeReferenceForCommit(body, selection)
  );
}

/**
 * The edge-modifier form's half of the commit-time refresh. The form holds
 * `edgeReferences` only when every pick already had a name (the command
 * contract is all-or-nothing, one reference per hash), so a pick made on a
 * carrier-only body reaches commit with none. Re-resolve every hash against
 * the current topology and return a complete named list only when each hash
 * resolves to a named reference for that same hash; otherwise return
 * `undefined` so the caller commits exactly what the form holds.
 */
export function refreshEdgeFormReferencesForCommit(
  body: GeometryBodyRepresentation | undefined,
  edgeHashes: readonly number[],
  edgeReferences: readonly EdgeTopologyReferenceV5[] | undefined
): EdgeTopologyReferenceV5[] | undefined {
  if (!body || edgeHashes.length === 0) {
    return undefined;
  }
  const named: EdgeTopologyReferenceV5[] = [];
  for (const hash of edgeHashes) {
    const reference = refreshEdgeReferenceForCommit(body, {
      topologyId: undefined,
      hash,
      reference: edgeReferences?.find((stale) => stale.currentHash === hash)
    });
    if (reference?.kind !== 'edge' || reference.currentHash !== hash) {
      return undefined;
    }
    named.push(reference);
  }
  return named;
}
