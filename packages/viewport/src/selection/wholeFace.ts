import type { BodyTopology, FaceTopology } from '@openzcad/shared';

type FaceAndEdges = Pick<BodyTopology, 'faces' | 'edges'>;

/**
 * Many STEP exporters write a cylinder, cone, sphere or torus as two or more
 * faces on one surface. The edges between them are published as seams and
 * not drawn, so the user sees one round wall; picking it must light that
 * wall, not the half under the pointer. A seam whose two sides are different
 * faces is only ever published for faces of one round surface
 * (`brepEdgeDisplayRole`), so the faces joined through such seams are the
 * wall the user sees.
 */
interface FaceGroups {
  readonly byTopologyId: ReadonlyMap<string, readonly FaceTopology[]>;
}

const groupCache = new WeakMap<
  readonly FaceTopology[],
  WeakMap<BodyTopology['edges'], FaceGroups>
>();

function buildGroups(topology: FaceAndEdges): FaceGroups {
  const byHash = new Map<number, FaceTopology | null>();
  for (const face of topology.faces) {
    // Two faces sharing one hash cannot be told apart by the hashes an edge
    // names, so neither is joined to anything.
    byHash.set(face.hash, byHash.has(face.hash) ? null : face);
  }
  const parent = new Map<number, number>();
  const joined = new Set<number>();
  const root = (hash: number): number => {
    let at = hash;
    while (parent.has(at) && parent.get(at) !== at) at = parent.get(at)!;
    // Point the whole path at its root, so a long wall stays linear to group.
    let step = hash;
    while (step !== at) {
      const next = parent.get(step)!;
      parent.set(step, at);
      step = next;
    }
    return at;
  };
  for (const edge of topology.edges) {
    if (edge.displayRole !== 'seam') continue;
    const sides = [...new Set(edge.adjacentFaceHashes ?? [])];
    if (sides.length !== 2) continue;
    if (!byHash.get(sides[0]!) || !byHash.get(sides[1]!)) continue;
    joined.add(sides[0]!);
    joined.add(sides[1]!);
    const a = root(sides[0]!);
    const b = root(sides[1]!);
    if (a !== b) parent.set(b, a);
  }
  const members = new Map<number, FaceTopology[]>();
  for (const face of topology.faces) {
    if (!joined.has(face.hash) || byHash.get(face.hash) !== face) continue;
    const key = root(face.hash);
    const list = members.get(key) ?? [];
    list.push(face);
    members.set(key, list);
  }
  const byTopologyId = new Map<string, readonly FaceTopology[]>();
  // A topology id two faces share (a native sphere's hemispheres) names the
  // first, as every other lookup by id does.
  for (const face of topology.faces) {
    if (!byTopologyId.has(face.topologyId)) {
      byTopologyId.set(face.topologyId, [face]);
    }
  }
  for (const list of members.values()) {
    if (list.length < 2) continue;
    for (const face of list) {
      if (byTopologyId.get(face.topologyId)?.[0] === face) {
        byTopologyId.set(face.topologyId, list);
      }
    }
  }
  return { byTopologyId };
}

function groupsOf(topology: FaceAndEdges): FaceGroups {
  let byEdges = groupCache.get(topology.faces);
  if (!byEdges) {
    byEdges = new WeakMap();
    groupCache.set(topology.faces, byEdges);
  }
  let groups = byEdges.get(topology.edges);
  if (!groups) {
    groups = buildGroups(topology);
    byEdges.set(topology.edges, groups);
  }
  return groups;
}

/**
 * Every face of the wall the face `topologyId` is part of, in body order;
 * the face alone when it is whole; empty when it is unknown. Built once per
 * topology, so a hover reads it on every move.
 */
export function wholeFaceFrom(
  topology: FaceAndEdges,
  topologyId: string
): readonly FaceTopology[] {
  return groupsOf(topology).byTopologyId.get(topologyId) ?? [];
}
