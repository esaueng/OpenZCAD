import * as THREE from 'three';

type PositionAttribute =
  THREE.BufferAttribute | THREE.InterleavedBufferAttribute;

/**
 * Visits every model point `root` actually draws, once each: nothing when
 * `root` or an ancestor is hidden; hidden children skipped; a mesh's
 * vertices within its draw range (through its index, when it has one); a
 * fat line's segment ends (`instanceStart`/`instanceEnd`, not the screen
 * quad its `position` holds) for its active instances only. Slots past what
 * is drawn (an idle highlight batch's zero-filled capacity, a refilled
 * batch's tail) are never visited.
 */
export function forEachDrawnPoint(
  root: THREE.Object3D,
  visit: (
    attribute: PositionAttribute,
    index: number,
    object: THREE.Object3D
  ) => void
): void {
  for (let node: THREE.Object3D | null = root; node; node = node.parent) {
    if (!node.visible) return;
  }
  root.traverseVisible((child) => {
    const geometry = (child as THREE.Mesh).geometry;
    if (!(geometry instanceof THREE.BufferGeometry)) return;
    const { start, count } = geometry.drawRange;
    const from = Math.max(0, start);
    if (geometry.hasAttribute('instanceStart')) {
      const instances =
        geometry instanceof THREE.InstancedBufferGeometry &&
        Number.isFinite(geometry.instanceCount)
          ? geometry.instanceCount
          : Infinity;
      for (const name of ['instanceStart', 'instanceEnd']) {
        const attribute = geometry.getAttribute(name);
        if (!attribute || attribute.itemSize !== 3) continue;
        const end = Math.min(attribute.count, instances);
        for (let index = 0; index < end; index += 1) {
          visit(attribute, index, child);
        }
      }
      return;
    }
    const position = geometry.getAttribute('position');
    if (!position || position.itemSize !== 3) return;
    const indices = geometry.index;
    if (indices) {
      const end = Math.min(indices.count, from + count);
      const seen = new Uint8Array(position.count);
      for (let slot = from; slot < end; slot += 1) {
        const index = indices.getX(slot);
        if (index >= position.count || seen[index]) continue;
        seen[index] = 1;
        visit(position, index, child);
      }
      return;
    }
    const end = Math.min(position.count, from + count);
    for (let index = from; index < end; index += 1) {
      visit(position, index, child);
    }
  });
}
