import type {
  EdgeTopology,
  FaceTopology,
  GeometryBodyRepresentation,
  MeshGeometry
} from '@openzcad/shared';
import type { SilhouetteCandidates } from './silhouette';

/**
 * Everything display preparation reads from a body, and nothing else: the
 * mesh, the face ranges with their exact surfaces, which faces each edge
 * bounds, and the source that selects the faceted joint angle. A preparation
 * worker receives this slice rather than the whole projection, so edge
 * polylines, references and quantities are never copied to it.
 */
export interface BodyPreparationInput {
  source: GeometryBodyRepresentation['source'];
  mesh: MeshGeometry;
  topology?: {
    faces: ReadonlyArray<
      Pick<
        FaceTopology,
        'hash' | 'triangleStart' | 'triangleCount' | 'geometry'
      >
    >;
    edges: ReadonlyArray<
      Pick<EdgeTopology, 'topologyId' | 'adjacentFaceHashes'>
    >;
  };
}

export interface ExactSmoothingLayout {
  sourceIndices: Uint32Array;
  sourceVertexCount: number;
  faceRanges: number[];
  renderSources: Uint32Array;
}

export interface PreparedBodyGeometry {
  positions: Float32Array;
  normals: Float32Array;
  depth: Float32Array;
  indices: Uint16Array | Uint32Array;
  outline?: Float32Array;
  layout?: ExactSmoothingLayout;
}

export interface PreparedBody {
  /** Released after installation; the remaining entry still certifies readiness. */
  geometry?: PreparedBodyGeometry;
  tangentIds: Set<string>;
  silhouettes: SilhouetteCandidates | null;
}

// Keyed by the actual immutable projection, never by a persistent body id.
// Replacing or abandoning a projection releases its preparation with it.
export const preparedBodies = new WeakMap<
  GeometryBodyRepresentation,
  PreparedBody
>();

/** All appearance aliases share this entry, so release their arrays together. */
export function releasePreparedBodyGeometry(
  body: GeometryBodyRepresentation
): void {
  const prepared = preparedBodies.get(body);
  if (prepared) delete prepared.geometry;
}
