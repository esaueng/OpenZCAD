/**
 * The `meshQuality` binding is typed `any` and returns a JSON string. Parse
 * defensively so a malformed payload reads as a raised error rather than a
 * passing check — this result gates whether an export is called printable.
 */
export function readMeshQuality(raw: unknown): {
  boundaryEdges: number;
  nonManifoldEdges: number;
  isWatertight: boolean;
} {
  let payload: unknown = raw;
  if (typeof raw === 'string') {
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = null;
    }
  }
  if (typeof payload !== 'object' || payload === null) {
    throw new Error('The kernel returned an unreadable mesh-quality result.');
  }
  const record = payload as Record<string, unknown>;
  const { boundaryEdges, nonManifoldEdges, isWatertight } = record;
  if (
    typeof boundaryEdges !== 'number' ||
    !Number.isFinite(boundaryEdges) ||
    typeof nonManifoldEdges !== 'number' ||
    !Number.isFinite(nonManifoldEdges) ||
    typeof isWatertight !== 'boolean'
  ) {
    throw new Error('The kernel returned an unreadable mesh-quality result.');
  }
  return { boundaryEdges, nonManifoldEdges, isWatertight };
}
