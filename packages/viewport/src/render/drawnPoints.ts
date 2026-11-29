import * as THREE from 'three';

type PositionAttribute =
  THREE.BufferAttribute | THREE.InterleavedBufferAttribute;

/** Where `forEachDrawnPoint` reads from. */
export interface DrawnPointOptions {
  /**
   * The camera's layers: objects on none of them are not drawn. Absent:
   * every layer counts.
   */
  layers?: THREE.Layers;
}

type Material = THREE.Material | readonly THREE.Material[] | undefined;

/**
 * Visits every model point `root` actually draws, once each:
 *
 * - nothing when `root` or an ancestor is hidden; hidden children skipped;
 * - an object whose material is hidden (`material.visible`, as the viewer
 *   hides its tangent-edge batch) skipped; with a material per group, only
 *   the groups whose material is shown, and nothing with no groups;
 * - with `layers`, an object on none of them skipped;
 * - a mesh's vertices within its draw range (through its index, when it
 *   has one);
 * - a fat line's segment ends (`instanceStart`/`instanceEnd`, not the
 *   screen quad its `position` holds) for its active instances only.
 *
 * Slots past what is drawn (an idle highlight batch's zero-filled
 * capacity, a refilled batch's tail) are never visited.
 */
export function forEachDrawnPoint(
  root: THREE.Object3D,
  visit: (
    attribute: PositionAttribute,
    index: number,
    object: THREE.Object3D
  ) => void,
  options: DrawnPointOptions = {}
): void {
  for (let node: THREE.Object3D | null = root; node; node = node.parent) {
    if (!node.visible) return;
  }
  const { layers } = options;
  root.traverseVisible((child) => {
    const geometry = (child as THREE.Mesh).geometry;
    if (!(geometry instanceof THREE.BufferGeometry)) return;
    if (layers && !child.layers.test(layers)) return;
    const material = (child as { material?: Material }).material;
    if (material && !Array.isArray(material)) {
      if (!(material as THREE.Material).visible) return;
    }
    const { start, count } = geometry.drawRange;
    const from = Math.max(0, start);
    if (geometry.hasAttribute('instanceStart')) {
      if (
        Array.isArray(material) &&
        !(material as readonly THREE.Material[]).some((each) => each.visible)
      ) {
        return;
      }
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
    // The slot ranges drawn: the draw range, cut to each shown group when
    // the object has a material per group.
    const ranges: [number, number][] = [];
    const drawnEnd = from + count;
    if (Array.isArray(material)) {
      for (const group of geometry.groups) {
        const shown = (material as readonly THREE.Material[])[
          group.materialIndex ?? 0
        ];
        if (!shown?.visible) continue;
        const low = Math.max(from, group.start);
        const high = Math.min(drawnEnd, group.start + group.count);
        if (high > low) ranges.push([low, high]);
      }
    } else {
      ranges.push([from, drawnEnd]);
    }
    const indices = geometry.index;
    if (indices) {
      const seen = new Uint8Array(position.count);
      for (const [low, high] of ranges) {
        const end = Math.min(indices.count, high);
        for (let slot = low; slot < end; slot += 1) {
          const index = indices.getX(slot);
          if (index >= position.count || seen[index]) continue;
          seen[index] = 1;
          visit(position, index, child);
        }
      }
      return;
    }
    const seen = ranges.length > 1 ? new Uint8Array(position.count) : null;
    for (const [low, high] of ranges) {
      const end = Math.min(position.count, high);
      for (let index = low; index < end; index += 1) {
        if (seen) {
          if (seen[index]) continue;
          seen[index] = 1;
        }
        visit(position, index, child);
      }
    }
  });
}
