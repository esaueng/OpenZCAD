import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { frameForPlaneRef, newCanonicalPlaneRef } from '@openzcad/geometry';
import type { PlaneId } from '@openzcad/shared';
import {
  buildPlanePickerRig,
  ghostPlaneTakesPick,
  PLANE_PICKER_ORDER,
  preferredGhostHit
} from './planePickerRig';

describe('plane picker offsets', () => {
  it('moves every ghost to where the sketch it starts will land, at any screen scale', () => {
    const rig = buildPlanePickerRig();

    for (const worldPerPixel of [0.5, 1]) {
      rig.setScale(worldPerPixel);
      rig.setOffset(22);
      rig.group.updateMatrixWorld(true);

      for (const target of rig.targets()) {
        const plane = target.userData.pickPlane as PlaneId;
        const { origin } = frameForPlaneRef(
          newCanonicalPlaneRef(plane, 22),
          (value) => Number(value)
        );
        const position = target.getWorldPosition(new THREE.Vector3());
        expect(position.x).toBeCloseTo(origin.x, 10);
        expect(position.y).toBeCloseTo(origin.y, 10);
        expect(position.z).toBeCloseTo(origin.z, 10);

        const border = rig.group.getObjectByName(
          `plane-picker-border-${plane}`
        );
        expect(border?.getWorldPosition(new THREE.Vector3())).toEqual(position);
      }
    }

    expect(PLANE_PICKER_ORDER).toEqual(['XY', 'XZ', 'YZ']);
    rig.dispose();
  });
});

describe('plane picker panels', () => {
  it('covers only each plane’s positive quadrant, so the panels never cross', () => {
    const rig = buildPlanePickerRig();
    rig.setScale(0.1);
    rig.setOffset(0);
    rig.group.updateMatrixWorld(true);
    // The world axis each plane leaves out; every panel vertex is ≥ 0 on the
    // other two and 0 on this one.
    const normalAxis = { XY: 'z', XZ: 'y', YZ: 'x' } as const;
    for (const target of rig.targets()) {
      const plane = target.userData.pickPlane as PlaneId;
      const mesh = target as THREE.Mesh;
      const positions = mesh.geometry.getAttribute('position');
      const point = new THREE.Vector3();
      let min = Infinity;
      let max = -Infinity;
      for (let i = 0; i < positions.count; i++) {
        point.fromBufferAttribute(positions, i).applyMatrix4(mesh.matrixWorld);
        for (const axis of ['x', 'y', 'z'] as const) {
          if (axis === normalAxis[plane]) {
            expect(Math.abs(point[axis])).toBeLessThan(1e-9);
          } else {
            min = Math.min(min, point[axis]);
            max = Math.max(max, point[axis]);
          }
        }
      }
      // A gap off the axes, and 150 px across at 0.1 world units per pixel.
      expect(min).toBeGreaterThan(0);
      expect(max).toBeCloseTo(15, 9);
    }
    rig.dispose();
  });
});

describe('plane picker size', () => {
  it('draws the panels smaller about the plane their sketch starts on', () => {
    const rig = buildPlanePickerRig();
    rig.setScale(0.1);
    rig.setOffset(22);
    const full = rig.corners();
    rig.setSize(0.6);
    // The size outlives the scale set on every frame.
    rig.setScale(0.1);
    rig.group.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(rig.targets()[0]!);
    expect(box.max.x).toBeCloseTo(9, 6);
    expect(box.max.z).toBeCloseTo(22, 6);
    expect(new THREE.Box3().setFromPoints(rig.corners(0.6)).max.x).toBeCloseTo(
      22,
      6
    );
    // Asked for at their own size, whatever they are drawn at.
    expect(rig.corners()).toEqual(full);
    rig.dispose();
  });
});

describe('ghost plane picks', () => {
  it('wins through a face or body in front of it', () => {
    expect(ghostPlaneTakesPick(40, { kind: 'face', distance: 25 })).toBe(true);
    expect(ghostPlaneTakesPick(40, { kind: 'body', distance: 25 })).toBe(true);
    expect(ghostPlaneTakesPick(40, null)).toBe(true);
  });

  it('leaves a face lying in its own plane to the face', () => {
    expect(ghostPlaneTakesPick(40, { kind: 'face', distance: 40 })).toBe(false);
    expect(ghostPlaneTakesPick(40, { kind: 'face', distance: 40 + 1e-5 })).toBe(
      false
    );
  });

  it('never takes an edge, sketch or region in front of it', () => {
    for (const kind of ['edge', 'sketch', 'region']) {
      expect(ghostPlaneTakesPick(40, { kind, distance: 25 })).toBe(false);
      expect(ghostPlaneTakesPick(25, { kind, distance: 40 })).toBe(true);
    }
  });
});

describe('overlapping ghost planes', () => {
  // The default framing looks down on the origin from the front right, where
  // the upright XZ panel stands in front of much of XY.
  const eye = new THREE.Vector3(60, -80, 50);

  function hitsToward(
    rig: ReturnType<typeof buildPlanePickerRig>,
    at: THREE.Vector3
  ) {
    const raycaster = new THREE.Raycaster(eye, at.clone().sub(eye).normalize());
    return raycaster.intersectObjects(rig.targets(), false);
  }

  it('gives XY its centre back where XZ covers it', () => {
    const rig = buildPlanePickerRig();
    rig.setScale(0.1);
    rig.group.updateMatrixWorld(true);
    // XY's centre, 7.8 along X and Y (78 px at 0.1 world units per pixel).
    const hits = hitsToward(rig, new THREE.Vector3(7.8, 7.8, 0));
    // Precondition: XZ really is in front of XY here.
    expect(hits.map((hit) => hit.object.userData.pickPlane as string)).toEqual([
      'XZ',
      'XY'
    ]);
    expect(preferredGhostHit(hits)?.object.userData.pickPlane).toBe('XY');
    rig.dispose();
  });

  it('keeps XZ where the pointer is well inside it', () => {
    const rig = buildPlanePickerRig();
    rig.setScale(0.1);
    rig.group.updateMatrixWorld(true);
    const hits = hitsToward(rig, new THREE.Vector3(7.8, 0, 7.8));
    expect(hits[0]?.object.userData.pickPlane).toBe('XZ');
    expect(preferredGhostHit(hits)?.object.userData.pickPlane).toBe('XZ');
    rig.dispose();
  });

  it('takes the nearer of two equally deep hits', () => {
    const rig = buildPlanePickerRig();
    const [xy, xz] = rig.targets();
    const at = (object: THREE.Object3D, x: number, y: number) =>
      new THREE.Vector3(x, y, 0).applyMatrix4(object.matrixWorld);
    rig.group.updateMatrixWorld(true);
    const near = { object: xz!, point: at(xz!, 40, 40), distance: 1 };
    const far = { object: xy!, point: at(xy!, 40, 40), distance: 2 };
    expect(preferredGhostHit([near, far])).toBe(near);
    rig.dispose();
  });
});

describe('ghost plane borders', () => {
  // Fat-line segments overlap at every joint; translucent, those overlaps
  // blend twice and the dimmed corners showed as bright beads.
  it('stay opaque and dim toward the stage colour instead', () => {
    const backdrop = new THREE.Color('#101215');
    const sum = (c: THREE.Color) => c.r + c.g + c.b;
    const rig = buildPlanePickerRig({ backdrop });
    rig.setHover('XY');
    for (const plane of PLANE_PICKER_ORDER) {
      const line = rig.group.getObjectByName(
        `plane-picker-border-${plane}`
      ) as THREE.Mesh;
      const material = line.material as THREE.Material & {
        color: THREE.Color;
      };
      expect(material.opacity).toBe(1);
      if (plane === 'XY') continue;
      // Dimmed: brighter than the stage, but nearer it than full strength.
      const full = sum(new THREE.Color(PLANE_COLORS_FOR_TEST[plane]));
      expect(sum(material.color)).toBeGreaterThan(sum(backdrop));
      expect(sum(material.color)).toBeLessThan((sum(backdrop) + full) / 2);
    }
    rig.dispose();
  });
});

describe('plane picker labels', () => {
  it('names each panel on a camera-facing sprite at its outer corner', () => {
    // The test DOM has no 2D canvas, so the rig would draw no labels at all.
    const context = {
      font: '',
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      roundRect: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      strokeText: vi.fn(),
      fillText: vi.fn<(text: string, x: number, y: number) => void>(),
      measureText: () => ({
        width: 26,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: 26,
        actualBoundingBoxAscent: 9,
        actualBoundingBoxDescent: 0
      })
    };
    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(context as unknown as CanvasRenderingContext2D);
    try {
      const rig = buildPlanePickerRig();
      rig.setScale(0.1);
      rig.group.updateMatrixWorld(true);
      // Drawn as the stage's other labels are, a pill in the interface's own
      // face, not as text outlined to stand out of whatever is behind it.
      expect(context.font).toContain('Geist Sans');
      expect(context.roundRect).toHaveBeenCalledTimes(3);
      expect(context.strokeText).not.toHaveBeenCalled();
      expect(context.fillText.mock.calls.map(([text]) => text)).toEqual([
        'Top',
        'XY',
        'Front',
        'XZ',
        'Right',
        'YZ'
      ]);
      for (const plane of PLANE_PICKER_ORDER) {
        const labels: THREE.Object3D[] = [];
        rig.group.traverse((object) => {
          if (object.name === `plane-picker-label-${plane}`) {
            labels.push(object);
          }
        });
        // One label, and a sprite: three.js draws a sprite facing the camera
        // and upright whatever its parent's rotation. Lying flat in the
        // panel, "XY" was sheared along the floor from the default view
        // until it read as mirrored, and "XZ" was a sliver.
        expect(labels).toHaveLength(1);
        const label = labels[0] as THREE.Sprite;
        expect(label.isSprite).toBe(true);
        // Sprites refuse a raycast without a camera; the panels are the
        // only pick targets.
        expect(() => label.raycast(new THREE.Raycaster(), [])).not.toThrow();
        // In the panel's own plane, toward the corner away from the axes.
        const panel = rig.group.getObjectByName(`plane-picker-panel-${plane}`)!;
        const local = panel.worldToLocal(
          label.getWorldPosition(new THREE.Vector3())
        );
        expect(local.z).toBeCloseTo(0, 9);
        expect(local.x).toBeGreaterThan(75);
        expect(local.x).toBeLessThan(150);
        expect(local.y).toBeGreaterThan(75);
        expect(local.y).toBeLessThan(150);
      }
      // Hovering one panel still dims the other two names.
      rig.setHover('XY');
      const opacity = (plane: PlaneId) =>
        (
          rig.group.getObjectByName(
            `plane-picker-label-${plane}`
          ) as THREE.Sprite
        ).material.opacity;
      expect(opacity('XY')).toBeGreaterThan(opacity('XZ'));
      expect(opacity('XZ')).toBe(opacity('YZ'));
      rig.dispose();
    } finally {
      getContext.mockRestore();
    }
  });

  it('keeps its gap to the corner when the web font changes its width', async () => {
    let textWidth = 26;
    const context = Object.fromEntries(
      [
        'setTransform',
        'clearRect',
        'beginPath',
        'roundRect',
        'fill',
        'stroke',
        'fillText'
      ].map((name) => [name, () => undefined])
    );
    context.measureText = () =>
      ({ width: textWidth, actualBoundingBoxAscent: 9 }) as never;
    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(context as unknown as CanvasRenderingContext2D);
    let arrive = () => {};
    const loaded = new Promise<void>((resolve) => (arrive = resolve));
    const fonts = Object.getOwnPropertyDescriptor(document, 'fonts');
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { load: () => loaded }
    });
    try {
      const rig = buildPlanePickerRig();
      rig.setSize(0.64);
      const label = rig.group.getObjectByName('plane-picker-label-XY')!;
      const before = label.position.x;
      textWidth = 36;
      arrive();
      await loaded;
      await Promise.resolve();
      // Both words are 10px wider, so the middle moves in by half of 20px at
      // the size the label is drawn.
      expect(before - label.position.x).toBeCloseTo(10 / Math.sqrt(0.64), 6);
      rig.dispose();
    } finally {
      getContext.mockRestore();
      if (fonts) Object.defineProperty(document, 'fonts', fonts);
      else Reflect.deleteProperty(document, 'fonts');
    }
  });
});

const PLANE_COLORS_FOR_TEST = { XY: 0x4da3ff, XZ: 0x4ade80, YZ: 0xf87171 };
