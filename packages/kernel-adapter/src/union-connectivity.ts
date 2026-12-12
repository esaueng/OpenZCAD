import type { UnitSystem } from '@openzcad/shared';

export interface UnionBounds {
  min: { x: number; y: number; z: number };
  max: { x: number; y: number; z: number };
}

export interface UnionSolid<T> {
  solid: T;
  bounds: UnionBounds;
}

export interface UnionConnectivity {
  connected: boolean;
  /** Some potentially touching components have no certified distance. */
  uncertain: boolean;
  componentCount: number;
  closestGap: number | null;
  contactTolerance: number;
}

interface CandidatePair {
  left: number;
  right: number;
  lowerBound: number;
  distance?: number | null;
}

export const MAX_UNION_CONNECTIVITY_PAIRS = 50_000;

function axisGap(
  leftMin: number,
  leftMax: number,
  rightMin: number,
  rightMax: number
): number {
  return Math.max(leftMin - rightMax, rightMin - leftMax, 0);
}

function boundsDistance(left: UnionBounds, right: UnionBounds): number {
  return Math.hypot(
    axisGap(left.min.x, left.max.x, right.min.x, right.max.x),
    axisGap(left.min.y, left.max.y, right.min.y, right.max.y),
    axisGap(left.min.z, left.max.z, right.min.z, right.max.z)
  );
}

function modelScale<T>(solids: readonly UnionSolid<T>[]): number {
  if (solids.length === 0) {
    return 1;
  }
  const bounds = solids.reduce<UnionBounds>(
    (combined, entry) => ({
      min: {
        x: Math.min(combined.min.x, entry.bounds.min.x),
        y: Math.min(combined.min.y, entry.bounds.min.y),
        z: Math.min(combined.min.z, entry.bounds.min.z)
      },
      max: {
        x: Math.max(combined.max.x, entry.bounds.max.x),
        y: Math.max(combined.max.y, entry.bounds.max.y),
        z: Math.max(combined.max.z, entry.bounds.max.z)
      }
    }),
    {
      min: { x: Infinity, y: Infinity, z: Infinity },
      max: { x: -Infinity, y: -Infinity, z: -Infinity }
    }
  );
  return Math.max(
    Math.hypot(
      bounds.max.x - bounds.min.x,
      bounds.max.y - bounds.min.y,
      bounds.max.z - bounds.min.z
    ),
    Math.abs(bounds.min.x),
    Math.abs(bounds.min.y),
    Math.abs(bounds.min.z),
    Math.abs(bounds.max.x),
    Math.abs(bounds.max.y),
    Math.abs(bounds.max.z),
    1
  );
}

/**
 * Numerical contact tolerance only. This is deliberately much tighter than
 * modeling/healing tolerances: Union must never bridge a real empty gap.
 */
function contactTolerance<T>(solids: readonly UnionSolid<T>[]): number {
  return Number.EPSILON * modelScale(solids) * 128;
}

/**
 * Finds whether every solid lump participates in one touching/overlapping
 * graph. Bounding-box lower bounds prune exact kernel distance calls, which
 * keeps patterned bodies bounded while preserving exact contact decisions.
 * A null distance is unknown, never zero. `exactOverlap` can independently
 * prove shared material when distance is unsupported or reports penetration.
 */
export function analyzeUnionConnectivity<T>(
  solids: readonly UnionSolid<T>[],
  exactDistance: (left: T, right: T) => number | null,
  exactOverlap?: (left: T, right: T) => boolean
): UnionConnectivity {
  return analyzePairs(solids, exactDistance, exactOverlap, false);
}

function analyzePairs<T>(
  solids: readonly UnionSolid<T>[],
  exactDistance: (left: T, right: T) => number | null,
  exactOverlap: ((left: T, right: T) => boolean) | undefined,
  contactsOnly: boolean
): UnionConnectivity {
  if (solids.length <= 1) {
    return {
      connected: true,
      uncertain: false,
      componentCount: solids.length,
      closestGap: null,
      contactTolerance: contactTolerance(solids)
    };
  }
  const pairCount = (solids.length * (solids.length - 1)) / 2;
  if (pairCount > MAX_UNION_CONNECTIVITY_PAIRS) {
    throw new Error(
      `Union connectivity requires ${pairCount} pair checks; the limit is ${MAX_UNION_CONNECTIVITY_PAIRS}.`
    );
  }

  const tolerance = contactTolerance(solids);
  const parent = solids.map((_, index) => index);
  const rank = solids.map(() => 0);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) {
      root = parent[root]!;
    }
    let current = index;
    while (parent[current] !== current) {
      const next = parent[current]!;
      parent[current] = root;
      current = next;
    }
    return root;
  };
  const union = (left: number, right: number) => {
    let leftRoot = find(left);
    let rightRoot = find(right);
    if (leftRoot === rightRoot) {
      return;
    }
    if (rank[leftRoot]! < rank[rightRoot]!) {
      [leftRoot, rightRoot] = [rightRoot, leftRoot];
    }
    parent[rightRoot] = leftRoot;
    if (rank[leftRoot] === rank[rightRoot]) {
      rank[leftRoot] = rank[leftRoot]! + 1;
    }
  };
  const distanceFor = (pair: CandidatePair): number | null => {
    if (pair.distance === undefined) {
      const distance = exactDistance(
        solids[pair.left]!.solid,
        solids[pair.right]!.solid
      );
      if (distance !== null && (!Number.isFinite(distance) || distance < 0)) {
        throw new Error(
          'The geometry kernel returned an invalid solid distance.'
        );
      }
      pair.distance = distance;
    }
    return pair.distance;
  };

  const pairs: CandidatePair[] = [];
  for (let left = 0; left < solids.length; left += 1) {
    for (let right = left + 1; right < solids.length; right += 1) {
      pairs.push({
        left,
        right,
        lowerBound: boundsDistance(solids[left]!.bounds, solids[right]!.bounds)
      });
    }
  }
  pairs.sort((left, right) => left.lowerBound - right.lowerBound);

  for (const pair of pairs) {
    if (pair.lowerBound > tolerance) {
      break;
    }
    const distance = distanceFor(pair);
    if (
      (distance !== null && distance <= tolerance) ||
      exactOverlap?.(solids[pair.left]!.solid, solids[pair.right]!.solid) ===
        true
    ) {
      union(pair.left, pair.right);
    }
  }

  const componentCount = new Set(solids.map((_, index) => find(index))).size;
  if (componentCount === 1) {
    return {
      connected: true,
      uncertain: false,
      componentCount,
      closestGap: null,
      contactTolerance: tolerance
    };
  }

  let closestGap = Infinity;
  let unknownDistance = false;
  const possibleParent = parent.slice();
  const possibleRoot = (index: number): number => {
    let root = index;
    while (possibleParent[root] !== root) root = possibleParent[root]!;
    return root;
  };
  for (const pair of pairs) {
    // A gap cannot connect components. Only the complete analysis knows
    // which gaps still matter after the contact proofs have merged groups.
    if (
      (contactsOnly && pair.lowerBound > tolerance) ||
      pair.lowerBound >= closestGap
    ) {
      break;
    }
    if (find(pair.left) === find(pair.right)) {
      continue;
    }
    const distance = distanceFor(pair);
    if (distance === null) {
      unknownDistance = true;
      // A positive whole-geometry box gap already proves separation.
      if (pair.lowerBound <= tolerance) {
        possibleParent[possibleRoot(pair.right)] = possibleRoot(pair.left);
      }
    } else {
      closestGap = Math.min(closestGap, distance);
    }
  }

  return {
    connected: false,
    // Unknown edges can defer to the actual fuse only if they could connect
    // every component. A separately proven gap remains a refusal.
    uncertain:
      new Set(solids.map((_, index) => possibleRoot(index))).size === 1,
    componentCount,
    closestGap:
      !unknownDistance && Number.isFinite(closestGap) ? closestGap : null,
    contactTolerance: tolerance
  };
}

/** Whether a union is disconnected, and the analysis that said so. */
export interface UnionConnectivityVerdict {
  connectivity: UnionConnectivity;
  disconnected: boolean;
}

/**
 * The union gate's connectivity question, with its `exactOverlap` proofs
 * deferred until their answer can change the verdict.
 *
 * Call it before the fuse: the contact-distance analysis runs at once.
 * Closest-gap queries wait for the full analysis to establish components.
 * `resolve` then decides after the fuse, given whether the fused
 * result is accepted (strictly valid, closed and one face-connected solid).
 * The caller's warning is `!connected && !(uncertain && accepted)` of the
 * complete analysis; the overlap proofs can only add edges, so
 *
 * - distance alone connected implies the complete analysis is connected;
 * - distance alone uncertain implies the complete analysis is connected or
 *   uncertain: every unknown pair within the contact tolerance either
 *   becomes a proven edge or stays an unknown one, and both analyses visit
 *   all such pairs before any proven gap can stop the search.
 *
 * In both cases an accepted result has no warning either way, and the
 * overlap proofs — an exact intersection and, for face contact, a pairwise
 * fuse with a strict validation and a mesh closure each — need not run. In
 * every other case the complete analysis runs, reusing the distances, and
 * decides exactly as before.
 */
export function deferredUnionConnectivity<T>(
  solids: readonly UnionSolid<T>[],
  exactDistance: (left: T, right: T) => number | null,
  exactOverlap: (left: T, right: T) => boolean
): { resolve: (accepted: () => boolean) => UnionConnectivityVerdict } {
  const distances = new Map<T, Map<T, number | null>>();
  const distance = (left: T, right: T): number | null => {
    let row = distances.get(left);
    if (!row) distances.set(left, (row = new Map<T, number | null>()));
    if (!row.has(right)) row.set(right, exactDistance(left, right));
    return row.get(right)!;
  };
  const byDistance = analyzePairs(solids, distance, undefined, true);
  // When contact candidates alone cannot settle the verdict, run the
  // original analysis before fusing, including its ordered gap queries.
  const required =
    !byDistance.connected && !byDistance.uncertain
      ? analyzeUnionConnectivity(solids, distance, exactOverlap)
      : undefined;
  return {
    resolve(accepted) {
      let acceptance: boolean | undefined;
      const isAccepted = () => (acceptance ??= accepted());
      if (byDistance.connected || (byDistance.uncertain && isAccepted()))
        return { connectivity: byDistance, disconnected: false };
      const complete =
        required ?? analyzeUnionConnectivity(solids, distance, exactOverlap);
      return {
        connectivity: complete,
        disconnected:
          !complete.connected && !(complete.uncertain && isAccepted())
      };
    }
  };
}

function formatGap(value: number): string {
  const magnitude = Math.abs(value);
  if (magnitude !== 0 && (magnitude < 0.001 || magnitude >= 100_000)) {
    return value.toExponential(3);
  }
  return Number(value.toPrecision(6)).toString();
}

export function disconnectedUnionWarning(
  connectivity: UnionConnectivity,
  units: UnitSystem
): string {
  const gap =
    connectivity.closestGap === null
      ? ''
      : ` The closest gap is ${formatGap(connectivity.closestGap)} ${units}.`;
  return `Union does not fill empty space. The selected solids form ${connectivity.componentCount} disconnected groups.${gap} Move or extend a body until every solid touches or overlaps.`;
}
