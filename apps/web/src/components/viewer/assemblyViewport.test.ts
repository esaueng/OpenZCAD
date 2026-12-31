import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen
} from '@testing-library/react';
import * as THREE from 'three';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import { createProjectDocument } from '@openzcad/document-core';
import {
  toUserId,
  type AssemblyFrame,
  type AssemblyLoopDiagnostic,
  type BodyId,
  type BodyTopology,
  type GeometryBodyRepresentation
} from '@openzcad/shared';
import {
  HudLayer,
  type PickCandidate,
  type PickService
} from '@openzcad/viewport';
import {
  assemblyRuntime,
  getAssemblyRuntime,
  registerAssemblyCommitHandlers,
  registerAssemblyLoopDriver,
  registerStudyPoseSink
} from '../../lib/assembly/assemblyRuntime';
import {
  assemblyViewParts,
  buildAssemblyView,
  restAssemblyView
} from '../../lib/assembly/assemblyView';
import { AssemblyPlayer } from '../assembly/AssemblyPlayer';
import { AssemblyViewport } from './assemblyViewport';

const PIVOT: AssemblyFrame = {
  origin: { x: 0, y: 0, z: 0 },
  zAxis: { x: 0, y: 0, z: 1 },
  xAxis: { x: 1, y: 0, z: 0 }
};

/**
 * Blade A grounded, blade B on a 0°–35° revolute about the world Z axis, or
 * on an unlimited ball at the same pivot.
 */
function scissors(kind: 'revolute' | 'ball' = 'revolute') {
  const manager = new CommandManager(
    createProjectDocument('Scissors', toUserId('user_viewport'))
  );
  for (const name of ['Blade A', 'Blade B'])
    manager.execute(
      commandFactories.addPrimitive({
        name,
        primitiveKind: 'box',
        dimensions: { width: 10, height: 2, depth: 100 }
      })
    );
  const [a, b] = manager.document.bodyOrder as [BodyId, BodyId];
  manager.execute(
    commandFactories.addAssemblyComponents({
      components: [
        { componentId: 'comp_a', name: 'Blade A', bodyId: a, grounded: true },
        { componentId: 'comp_b', name: 'Blade B', bodyId: b, grounded: false }
      ]
    })
  );
  manager.execute(
    commandFactories.addAssemblyJoint({
      joint: {
        id: 'joint_pivot',
        name: 'Pivot',
        kind,
        parent: { componentId: 'comp_a', frame: PIVOT },
        child: { componentId: 'comp_b', frame: PIVOT },
        ...(kind === 'ball'
          ? { values: [0, 0, 0], limits: [null, null, null] }
          : { values: [0], limits: [{ min: 0, max: 90 }] })
      }
    })
  );
  return { document: manager.document, manager, a, b };
}

/**
 * Scissors plus Blade C on its own 0°–90° revolute to Blade A, and an
 * animation that turns both joints: two motions independent of each other.
 */
function twoJoints() {
  const { manager, a, b } = scissors();
  manager.execute(
    commandFactories.addPrimitive({
      name: 'Blade C',
      primitiveKind: 'box',
      dimensions: { width: 10, height: 2, depth: 100 }
    })
  );
  const c = manager.document.bodyOrder.at(-1) as BodyId;
  manager.execute(
    commandFactories.addAssemblyComponents({
      components: [
        { componentId: 'comp_c', name: 'Blade C', bodyId: c, grounded: false }
      ]
    })
  );
  manager.execute(
    commandFactories.addAssemblyJoint({
      joint: {
        id: 'joint_c',
        name: 'Hinge C',
        kind: 'revolute',
        parent: { componentId: 'comp_a', frame: PIVOT },
        child: { componentId: 'comp_c', frame: PIVOT },
        values: [0],
        limits: [{ min: 0, max: 90 }]
      }
    })
  );
  manager.execute(
    commandFactories.setAssemblyStudy({
      study: {
        id: 'study_both',
        name: 'Both',
        durationS: 2,
        playback: 'once',
        tracks: [
          {
            jointId: 'joint_pivot',
            dof: 0,
            keys: [
              { t: 0, value: 0, easing: 'linear' },
              { t: 2, value: 60, easing: 'linear' }
            ]
          },
          {
            jointId: 'joint_c',
            dof: 0,
            keys: [
              { t: 0, value: 0, easing: 'linear' },
              { t: 2, value: 80, easing: 'linear' }
            ]
          }
        ]
      }
    })
  );
  return { document: manager.document, a, b };
}

/** Blade B carries an exact Ø4 bore on the axis (40, 0, z), z ∈ [0, 2]. */
const BLADE_B_TOPOLOGY: BodyTopology = {
  faces: [
    {
      topologyId: 'face_bore',
      hash: 7,
      triangleStart: 0,
      triangleCount: 1,
      geometry: {
        surfaceType: 'CYLINDER',
        area: 1,
        center: { x: 40, y: 0, z: 1 },
        axisStart: { x: 40, y: 0, z: 0 },
        axisEnd: { x: 40, y: 0, z: 2 }
      }
    }
  ],
  edges: []
};

function harness(
  b: BodyId,
  pick: (event: PointerEvent | MouseEvent) => PickCandidate | null
) {
  const host = document.createElement('div');
  const canvas = document.createElement('canvas');
  host.append(canvas);
  document.body.append(host);
  const objects = new Map<string, THREE.Object3D>([[b, new THREE.Object3D()]]);
  const raycaster = new THREE.Raycaster();
  // Client pixels map straight onto world XY, looking down −Z unless a
  // test turns the (orthographic) view direction.
  const look = { direction: new THREE.Vector3(0, 0, -1) };
  const picker = {
    raycaster,
    pick,
    setRayFromEvent(event: PointerEvent | MouseEvent) {
      raycaster.ray.set(
        new THREE.Vector3(event.clientX, event.clientY, 50),
        look.direction.clone()
      );
    }
  } as unknown as PickService;
  const buildEvents: string[] = [];
  const cancelCameraTween = vi.fn();
  for (const type of ['pointerdown', 'pointermove', 'pointerup'])
    canvas.addEventListener(type, () => buildEvents.push(type), true);
  const viewport = new AssemblyViewport({
    host,
    canvas,
    scene: new THREE.Scene(),
    objectsByBodyId: objects,
    picker,
    camera: () => new THREE.PerspectiveCamera(),
    bodies: () =>
      [
        { bodyId: b, topology: BLADE_B_TOPOLOGY }
      ] as unknown as GeometryBodyRepresentation[],
    worldPerPixelAt: () => 0.01,
    resolution: () => ({ width: 800, height: 600 }),
    requestRender: () => undefined,
    refreshShadowMap: () => undefined,
    clearHover: () => undefined,
    cancelCameraTween,
    hud: new HudLayer(host)
  });
  const pointer = (
    type: string,
    x: number,
    y: number,
    modifiers: PointerEventInit = {}
  ) =>
    canvas.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        buttons: type === 'pointerup' ? 0 : 1,
        pointerId: 1,
        clientX: x,
        clientY: y,
        ...modifiers
      })
    );
  return {
    viewport,
    objects,
    buildEvents,
    cancelCameraTween,
    pointer,
    host,
    look
  };
}

function onBlade(b: BodyId, point: THREE.Vector3, face = false): PickCandidate {
  return {
    kind: face ? 'face' : 'body',
    distance: 1,
    hit: { point, distance: 1, object: new THREE.Object3D() },
    selection: face
      ? { bodyId: b, kind: 'face', topologyId: 'face_bore' }
      : { bodyId: b, kind: 'body' }
  };
}

const VIEW_RUNTIME = {
  placementOverrides: new Map(),
  selectedJointId: null,
  jointTool: null
};

afterEach(() => {
  cleanup();
  registerAssemblyCommitHandlers(null);
  registerAssemblyLoopDriver(null);
  registerStudyPoseSink(null);
  assemblyRuntime.setActive(false);
  assemblyRuntime.reset();
  document.body.replaceChildren();
});

describe('the saved pose at rest (View, Tweak)', () => {
  it('stands the parts where Assemble does and leaves the pointer to the model', () => {
    const { manager, b } = scissors();
    manager.execute(
      commandFactories.updateAssemblyJoint({
        jointId: 'joint_pivot',
        values: [30]
      })
    );
    const doc = manager.document;
    const { viewport, objects, buildEvents, pointer } = harness(b, () =>
      onBlade(b, new THREE.Vector3(40, 0, 1))
    );
    const rest = restAssemblyView(
      doc,
      assemblyViewParts(doc, () => true)
    )!;
    viewport.setView(rest);
    const drawn = objects.get(b)!.matrix.elements.slice();
    expect(Math.acos(drawn[0]!) * (180 / Math.PI)).toBeCloseTo(30);
    expect(viewport.poseOf(b)).toEqual(rest.matrices.get(b));
    // Build's own gestures, menus and picks, as with no assembly view.
    expect(viewport.active).toBe(false);
    pointer('pointerdown', 40, 0);
    pointer('pointerup', 40, 0);
    expect(buildEvents).toEqual(['pointerdown', 'pointerup']);
    expect(getAssemblyRuntime().selectedComponentIds).toEqual([]);

    // Assemble shows the same pose, and takes the pointer.
    viewport.setView(
      buildAssemblyView(doc, { ...VIEW_RUNTIME, overrides: new Map() })
    );
    expect(viewport.active).toBe(true);
    expect(objects.get(b)!.matrix.elements).toEqual(drawn);
    // Build has none: the part is back where it was modelled.
    viewport.setView(null);
    expect(objects.get(b)!.matrixAutoUpdate).toBe(true);
    expect(viewport.poseOf(b)).toBeUndefined();
    viewport.dispose();
  });
});

describe('Assemble viewport', () => {
  it('stops a camera glide at the press it takes from the canvas', () => {
    const { document: doc, b } = scissors();
    assemblyRuntime.setActive(true);
    const { viewport, buildEvents, cancelCameraTween, pointer } = harness(
      b,
      () => onBlade(b, new THREE.Vector3(40, 0, 1))
    );
    viewport.setView(
      buildAssemblyView(doc, { ...VIEW_RUNTIME, overrides: new Map() })
    );
    pointer('pointermove', 40, 0, { buttons: 0 });
    expect(cancelCameraTween).not.toHaveBeenCalled();
    pointer('pointerdown', 40, 0);
    // At once, before there is a drag; the canvas never hears of it.
    expect(cancelCameraTween).toHaveBeenCalledTimes(1);
    expect(buildEvents).toEqual([]);
    pointer('pointerup', 40, 0);
    // The camera's own buttons reach the canvas, which stops it there.
    pointer('pointerdown', 40, 0, { button: 2, buttons: 2 });
    expect(cancelCameraTween).toHaveBeenCalledTimes(1);
    expect(buildEvents).toEqual(['pointerdown']);
    // A joint being placed takes the press for its frame, not for a drag.
    assemblyRuntime.openJointTool();
    pointer('pointerdown', 40, 0);
    expect(cancelCameraTween).toHaveBeenCalledTimes(2);
    viewport.dispose();
  });

  it('adds a Ctrl/Command-picked part without starting a drag', () => {
    const { document: doc, b } = scissors();
    assemblyRuntime.setActive(true);
    assemblyRuntime.selectComponent('comp_a');
    const { viewport, pointer } = harness(b, () =>
      onBlade(b, new THREE.Vector3(40, 0, 1))
    );
    viewport.setView(
      buildAssemblyView(doc, { ...VIEW_RUNTIME, overrides: new Map() })
    );
    pointer('pointerdown', 40, 0, { ctrlKey: true });
    pointer('pointermove', 0, 40);
    pointer('pointerup', 0, 40);
    expect(getAssemblyRuntime().selectedComponentIds).toEqual([
      'comp_a',
      'comp_b'
    ]);
    expect(getAssemblyRuntime().overrides.size).toBe(0);
    pointer('pointerdown', 40, 0, { metaKey: true });
    pointer('pointerup', 40, 0);
    expect(getAssemblyRuntime().selectedComponentIds).toEqual(['comp_a']);
    viewport.dispose();
  });

  it('gives a capture each visible part by the id it is posed under (#2808)', () => {
    const { document: doc, b } = scissors();
    // Blade B shown by two parts: the second is a copy of the first.
    const manager = new CommandManager(doc);
    manager.execute(
      commandFactories.addAssemblyComponents({
        components: [
          {
            componentId: 'comp_b2',
            name: 'Blade B 2',
            bodyId: b,
            grounded: true
          }
        ]
      })
    );
    const shared = manager.document;
    const { viewport, objects } = harness(b, () => null);
    for (const own of [undefined, new Set(['comp_b'])]) {
      const view = buildAssemblyView(
        shared,
        { ...VIEW_RUNTIME, overrides: new Map() },
        undefined,
        assemblyViewParts(shared, () => true, own)
      )!;
      for (const id of view.renderBodyByComponent.values())
        if (!objects.has(id)) objects.set(id, new THREE.Object3D());
      viewport.setView(view);
      const bodies = viewport.visibleComponentBodies();
      expect(bodies.get('comp_b')).toBe(
        view.renderBodyByComponent.get('comp_b')
      );
      expect(bodies.get('comp_b2')).toBe(
        view.renderBodyByComponent.get('comp_b2')
      );
      expect(bodies.get('comp_b')).not.toBe(bodies.get('comp_b2'));
      // Each id a capture poses is one the view poses.
      for (const id of bodies.values())
        expect(view.matrices.has(id)).toBe(true);
    }
    viewport.dispose();
  });

  it('poses a component body by its matrix and restores it after', () => {
    const { document: doc, b } = scissors();
    const { viewport, objects } = harness(b, () => null);
    const view = buildAssemblyView(doc, {
      ...VIEW_RUNTIME,
      overrides: new Map([['joint_pivot', [30]]])
    })!;
    viewport.setView(view);
    const object = objects.get(b)!;
    expect(object.matrixAutoUpdate).toBe(false);
    expect(object.matrix.elements).toEqual(view.matrices.get(b));
    viewport.setView(null);
    expect(object.matrixAutoUpdate).toBe(true);
    expect(object.matrix.equals(new THREE.Matrix4())).toBe(true);
    viewport.dispose();
  });

  it('drags a blade about its pivot as one undo step, out of Build’s reach', () => {
    const { document: doc, b } = scissors();
    const committed: Record<string, number[]>[] = [];
    registerAssemblyCommitHandlers({
      commitPose: (values) => committed.push(values),
      createJoint: () => undefined
    });
    assemblyRuntime.setActive(true);
    const { viewport, buildEvents, pointer } = harness(b, () =>
      onBlade(b, new THREE.Vector3(40, 0, 1))
    );
    viewport.setView(
      buildAssemblyView(doc, { ...VIEW_RUNTIME, overrides: new Map() })
    );
    pointer('pointerdown', 40, 0);
    expect(getAssemblyRuntime().selectedComponentId).toBe('comp_b');
    const a = THREE.MathUtils.degToRad(12.2);
    pointer('pointermove', 40 * Math.cos(a), 40 * Math.sin(a));
    expect(getAssemblyRuntime().overrides.get('joint_pivot')).toEqual([12]);
    const past = THREE.MathUtils.degToRad(120);
    pointer('pointermove', 40 * Math.cos(past), 40 * Math.sin(past));
    expect(getAssemblyRuntime().overrides.get('joint_pivot')).toEqual([90]);
    pointer('pointerup', 40 * Math.cos(past), 40 * Math.sin(past));
    expect(committed).toEqual([{ joint_pivot: [90] }]);
    expect(buildEvents).toEqual([]);
    viewport.dispose();
  });

  it('shows the hover cursor as soon as Escape or the browser cancels a drag (#2319)', () => {
    const { document: doc, b } = scissors();
    const committed: Record<string, number[]>[] = [];
    registerAssemblyCommitHandlers({
      commitPose: (values) => committed.push(values),
      createJoint: () => undefined
    });
    assemblyRuntime.setActive(true);
    let overBlade = true;
    const { viewport, pointer, host } = harness(b, () =>
      overBlade ? onBlade(b, new THREE.Vector3(40, 0, 1)) : null
    );
    const canvas = host.querySelector('canvas')!;
    viewport.setView(
      buildAssemblyView(doc, { ...VIEW_RUNTIME, overrides: new Map() })
    );
    const a = THREE.MathUtils.degToRad(12.2);
    const [x, y] = [40 * Math.cos(a), 40 * Math.sin(a)];
    // Escape, then a release without moving: the part is still under the
    // pointer, so it offers a grab again, not a drag in progress.
    pointer('pointerdown', 40, 0);
    pointer('pointermove', x, y);
    expect(canvas.style.cursor).toBe('grabbing');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(getAssemblyRuntime().overrides.size).toBe(0);
    expect(canvas.style.cursor).toBe('grab');
    pointer('pointerup', x, y);
    expect(canvas.style.cursor).toBe('grab');
    // A browser cancel over empty space drops the cursor entirely.
    pointer('pointerdown', 40, 0);
    pointer('pointermove', x, y);
    expect(canvas.style.cursor).toBe('grabbing');
    overBlade = false;
    pointer('pointercancel', x, y);
    expect(getAssemblyRuntime().overrides.size).toBe(0);
    expect(canvas.style.cursor).toBe('');
    expect(committed).toEqual([]);
    viewport.dispose();
  });

  it('re-hovers a cancelled drag once the viewer draws the restored pose (#2319)', () => {
    const { document: doc, b } = scissors();
    assemblyRuntime.setActive(true);
    // The pick follows the drawn blade: a 50 mm bar along its local +X.
    let blade: THREE.Object3D | null = null;
    const { viewport, pointer, host, objects } = harness(b, (event) => {
      const local = new THREE.Vector3(
        event.clientX,
        event.clientY,
        0
      ).applyMatrix4(blade!.matrix.clone().invert());
      return Math.abs(local.y) < 2 && local.x > 0 && local.x < 50
        ? onBlade(b, new THREE.Vector3(event.clientX, event.clientY, 1))
        : null;
    });
    blade = objects.get(b)!;
    const canvas = host.querySelector('canvas')!;
    // What the viewer would draw from the runtime's current values.
    const draw = () =>
      viewport.setView(
        buildAssemblyView(doc, {
          ...VIEW_RUNTIME,
          overrides: new Map(getAssemblyRuntime().overrides)
        })
      );
    draw();
    const a = THREE.MathUtils.degToRad(12.2);
    const [x, y] = [40 * Math.cos(a), 40 * Math.sin(a)];
    pointer('pointerdown', 40, 0);
    pointer('pointermove', x, y);
    draw();
    expect(getAssemblyRuntime().overrides.get('joint_pivot')).toEqual([12]);
    expect(canvas.style.cursor).toBe('grabbing');
    fireEvent.keyDown(window, { key: 'Escape' });
    pointer('pointerup', x, y);
    // The blade swings back out from under the pointer only when drawn.
    draw();
    expect(getAssemblyRuntime().overrides.size).toBe(0);
    expect(canvas.style.cursor).toBe('');
    viewport.dispose();
  });

  it('tells an edge-on view from a part with no movable joint (#2378)', () => {
    const { document: doc, a, b } = scissors();
    const committed: Record<string, number[]>[] = [];
    registerAssemblyCommitHandlers({
      commitPose: (values) => committed.push(values),
      createJoint: () => undefined
    });
    assemblyRuntime.setActive(true);
    let target = b;
    const { viewport, pointer, host, look } = harness(b, () =>
      onBlade(target, new THREE.Vector3(40, 0, 1))
    );
    viewport.setView(
      buildAssemblyView(doc, { ...VIEW_RUNTIME, overrides: new Map() })
    );
    const chip = () =>
      host.querySelector<HTMLElement>('[data-testid="assembly-drag-value"]')!
        .textContent;
    const a12 = THREE.MathUtils.degToRad(12.2);
    // Orthographic Right view: the ray runs along −X, in the plane the
    // pivot turns in, so it can read no angle about the Z axis.
    look.direction.set(-1, 0, 0);
    pointer('pointerdown', 40, 0);
    expect(getAssemblyRuntime().selectedComponentId).toBe('comp_b');
    pointer('pointermove', 40 * Math.cos(a12), 40 * Math.sin(a12));
    expect(chip()).toBe('Edge-on — orbit or switch views');
    expect(chip()).not.toContain('No movable joint');
    expect(getAssemblyRuntime().overrides.has('joint_pivot')).toBe(false);
    pointer('pointerup', 40 * Math.cos(a12), 40 * Math.sin(a12));
    // The blocked attempt leaves the pose as it was.
    expect(committed).toEqual([]);
    expect(getAssemblyRuntime().editOverrides.size).toBe(0);
    // A part that cannot move keeps its own reason in the same view.
    target = a;
    pointer('pointerdown', 40, 0);
    pointer('pointermove', 30, 10);
    expect(chip()).toBe('Grounded');
    pointer('pointerup', 30, 10);
    // Top view: the same joint drags.
    target = b;
    look.direction.set(0, 0, -1);
    pointer('pointerdown', 40, 0);
    pointer('pointermove', 40 * Math.cos(a12), 40 * Math.sin(a12));
    expect(getAssemblyRuntime().overrides.get('joint_pivot')).toEqual([12]);
    pointer('pointerup', 40 * Math.cos(a12), 40 * Math.sin(a12));
    expect(committed).toEqual([{ joint_pivot: [12] }]);
    viewport.dispose();
  });

  it('drags the ball turn chosen in its details and names it on the chip (#2379)', () => {
    const { document: doc, b } = scissors('ball');
    const committed: Record<string, number[]>[] = [];
    registerAssemblyCommitHandlers({
      commitPose: (values) => committed.push(values),
      createJoint: () => undefined
    });
    assemblyRuntime.setActive(true);
    assemblyRuntime.setDragDof('joint_pivot', 1);
    const { viewport, pointer, host, look } = harness(b, () =>
      onBlade(b, new THREE.Vector3(40, 0, 1))
    );
    // Turn Y turns about world Y here: look along it.
    look.direction.set(0, 1, 0);
    viewport.setView(
      buildAssemblyView(doc, { ...VIEW_RUNTIME, overrides: new Map() })
    );
    // The ray runs at z = 50, so the pointer sits at (x, 0, 50): from
    // x = 40 to x = −10 it turns −49.97° about +Y, a −50° step.
    pointer('pointerdown', 40, 0);
    pointer('pointermove', -10, 0);
    expect(getAssemblyRuntime().overrides.get('joint_pivot')).toEqual([
      0, -50, 0
    ]);
    expect(host.querySelector('.move-gizmo-hud')?.textContent).toBe(
      'Turn Y -50.0°'
    );
    pointer('pointerup', -10, 0);
    expect(committed).toEqual([{ joint_pivot: [0, -50, 0] }]);
    viewport.dispose();
  });

  it('drags a closed loop’s joint while a study is open and keys the pose (AS09 slice 4)', () => {
    const { document: doc, b } = scissors();
    const committed: Record<string, number[]>[] = [];
    const keyed: Record<string, number[]>[] = [];
    registerAssemblyCommitHandlers({
      commitPose: (values) => committed.push(values),
      createJoint: () => undefined
    });
    registerStudyPoseSink((values) => {
      keyed.push(values);
      return true;
    });
    assemblyRuntime.setActive(true);
    assemblyRuntime.selectStudy('study');
    const { viewport, pointer } = harness(b, () =>
      onBlade(b, new THREE.Vector3(40, 0, 1))
    );
    // The joint is in a loop the solver drives.
    const view = buildAssemblyView(doc, {
      ...VIEW_RUNTIME,
      overrides: new Map()
    })!;
    viewport.setView({
      ...view,
      loops: {
        solved: new Set(),
        blocks: [
          {
            closures: [],
            joints: ['joint_pivot'],
            followers: [],
            followerMotions: [],
            closed: true,
            diagnostic: null,
            mobility: 1,
            witness: null,
            singularity: null,
            linearResidual: 0,
            angularResidual: 0,
            dependent: []
          }
        ]
      }
    });
    pointer('pointerdown', 40, 0);
    const a = THREE.MathUtils.degToRad(12.2);
    pointer('pointermove', 40 * Math.cos(a), 40 * Math.sin(a));
    expect(getAssemblyRuntime().editOverrides.get('joint_pivot')).toEqual([12]);
    pointer('pointerup', 40 * Math.cos(a), 40 * Math.sin(a));
    // Keyed at the playhead, never saved as the rest pose.
    expect(committed).toEqual([]);
    expect(keyed).toEqual([{ joint_pivot: [12] }]);
    viewport.dispose();
  });

  it('drags from rest past the player’s preview, saving only the dragged joint (AS06)', () => {
    const { document: doc, b } = twoJoints();
    const committed: Record<string, number[]>[] = [];
    registerAssemblyCommitHandlers({
      commitPose: (values) => committed.push(values),
      createJoint: () => undefined
    });
    assemblyRuntime.setActive(true);
    // The compact sheet's Player, half open over the model, scrubbed to a
    // pose that turns both joints.
    render(createElement(AssemblyPlayer, { assembly: doc.assembly }));
    fireEvent.change(screen.getByRole('slider', { name: 'Position' }), {
      target: { value: '1' }
    });
    expect(Object.fromEntries(getAssemblyRuntime().overrides)).toEqual({
      joint_pivot: [30],
      joint_c: [40]
    });
    const { viewport, pointer } = harness(b, () =>
      onBlade(b, new THREE.Vector3(40, 0, 1))
    );
    viewport.setView(
      buildAssemblyView(doc, { ...VIEW_RUNTIME, overrides: new Map() })
    );
    act(() => {
      pointer('pointerdown', 40, 0);
      const a = THREE.MathUtils.degToRad(12.2);
      pointer('pointermove', 40 * Math.cos(a), 40 * Math.sin(a));
    });
    // The preview is over: Hinge C is back at rest, Pivot follows the drag.
    expect(Object.fromEntries(getAssemblyRuntime().overrides)).toEqual({
      joint_pivot: [12]
    });
    act(() => {
      const a = THREE.MathUtils.degToRad(12.2);
      pointer('pointerup', 40 * Math.cos(a), 40 * Math.sin(a));
    });
    expect(committed).toEqual([{ joint_pivot: [12] }]);
    // The player is back at the start, showing nothing.
    expect(screen.getByRole('slider', { name: 'Position' })).toHaveValue('0');
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    viewport.dispose();
  });

  it('cancels a drag past a second finger’s scrub without keeping the preview (AS06)', () => {
    const { document: doc, b } = twoJoints();
    const committed: Record<string, number[]>[] = [];
    registerAssemblyCommitHandlers({
      commitPose: (values) => committed.push(values),
      createJoint: () => undefined
    });
    assemblyRuntime.setActive(true);
    render(createElement(AssemblyPlayer, { assembly: doc.assembly }));
    const { viewport, pointer } = harness(b, () =>
      onBlade(b, new THREE.Vector3(40, 0, 1))
    );
    viewport.setView(
      buildAssemblyView(doc, { ...VIEW_RUNTIME, overrides: new Map() })
    );
    const a = THREE.MathUtils.degToRad(12.2);
    act(() => {
      pointer('pointerdown', 40, 0);
      pointer('pointermove', 40 * Math.cos(a), 40 * Math.sin(a));
    });
    expect(Object.fromEntries(getAssemblyRuntime().overrides)).toEqual({
      joint_pivot: [12]
    });
    // A second finger scrubs the player mid-drag: a pose turning both.
    fireEvent.change(screen.getByRole('slider', { name: 'Position' }), {
      target: { value: '1' }
    });
    expect(Object.fromEntries(getAssemblyRuntime().overrides)).toEqual({
      joint_pivot: [30],
      joint_c: [40]
    });
    // The browser cancels the drag (it took the touch for a gesture).
    act(() => {
      pointer('pointercancel', 40 * Math.cos(a), 40 * Math.sin(a));
    });
    // Back to the saved pose: the preview is gone, and none of it stayed.
    expect(getAssemblyRuntime().previewId).toBeNull();
    expect(getAssemblyRuntime().overrides.size).toBe(0);
    expect(getAssemblyRuntime().editOverrides.size).toBe(0);
    expect(committed).toEqual([]);
    // The next drag saves only the joint it moved.
    act(() => {
      pointer('pointerdown', 40, 0);
      pointer('pointermove', 40 * Math.cos(a), 40 * Math.sin(a));
      pointer('pointerup', 40 * Math.cos(a), 40 * Math.sin(a));
    });
    expect(committed).toEqual([{ joint_pivot: [12] }]);
    viewport.dispose();
  });

  it('saves a drag released under a preview, and only what it moved (AS06)', () => {
    const { document: doc, b } = twoJoints();
    const committed: Record<string, number[]>[] = [];
    registerAssemblyCommitHandlers({
      commitPose: (values) => committed.push(values),
      createJoint: () => undefined
    });
    assemblyRuntime.setActive(true);
    render(createElement(AssemblyPlayer, { assembly: doc.assembly }));
    const { viewport, pointer } = harness(b, () =>
      onBlade(b, new THREE.Vector3(40, 0, 1))
    );
    viewport.setView(
      buildAssemblyView(doc, { ...VIEW_RUNTIME, overrides: new Map() })
    );
    const a = THREE.MathUtils.degToRad(12.2);
    act(() => {
      pointer('pointerdown', 40, 0);
      pointer('pointermove', 40 * Math.cos(a), 40 * Math.sin(a));
    });
    fireEvent.change(screen.getByRole('slider', { name: 'Position' }), {
      target: { value: '1' }
    });
    act(() => {
      pointer('pointerup', 40 * Math.cos(a), 40 * Math.sin(a));
    });
    expect(committed).toEqual([{ joint_pivot: [12] }]);
    expect(getAssemblyRuntime().previewId).toBeNull();
    expect(getAssemblyRuntime().overrides.size).toBe(0);
    viewport.dispose();
  });

  it('leaves the player’s preview and playback on through a refused drag (#3012)', () => {
    const { document: doc, a, b } = twoJoints();
    const committed: Record<string, number[]>[] = [];
    registerAssemblyCommitHandlers({
      commitPose: (values) => committed.push(values),
      createJoint: () => undefined
    });
    assemblyRuntime.setActive(true);
    render(createElement(AssemblyPlayer, { assembly: doc.assembly }));
    fireEvent.change(screen.getByRole('slider', { name: 'Position' }), {
      target: { value: '1' }
    });
    const previewId = getAssemblyRuntime().previewId;
    expect(previewId).not.toBeNull();
    const shown = { joint_pivot: [30], joint_c: [40] };
    expect(Object.fromEntries(getAssemblyRuntime().overrides)).toEqual(shown);
    let target = b;
    const { viewport, pointer, host, look } = harness(b, () =>
      onBlade(target, new THREE.Vector3(40, 0, 1))
    );
    viewport.setView(
      buildAssemblyView(doc, { ...VIEW_RUNTIME, overrides: new Map() })
    );
    const chip = () =>
      host.querySelector<HTMLElement>('[data-testid="assembly-drag-value"]')!
        .textContent;
    const a12 = THREE.MathUtils.degToRad(12.2);
    const refusedDrag = (expected: string) => {
      act(() => {
        pointer('pointerdown', 40, 0);
        pointer('pointermove', 40 * Math.cos(a12), 40 * Math.sin(a12));
      });
      expect(chip()).toBe(expected);
      act(() => {
        pointer('pointerup', 40 * Math.cos(a12), 40 * Math.sin(a12));
      });
    };
    // Edge-on: the drag cannot read the pivot's angle from this view.
    look.direction.set(-1, 0, 0);
    refusedDrag('Edge-on — orbit or switch views');
    // Grounded: Blade A has no joint to drag.
    target = a;
    look.direction.set(0, 0, -1);
    refusedDrag('Grounded');
    // The preview, and the pose it shows, are as they were.
    expect(getAssemblyRuntime().previewId).toBe(previewId);
    expect(Object.fromEntries(getAssemblyRuntime().overrides)).toEqual(shown);
    expect(getAssemblyRuntime().editOverrides.size).toBe(0);
    expect(screen.getByRole('slider', { name: 'Position' })).toHaveValue('1');
    expect(committed).toEqual([]);
    // A playing study keeps playing through a refused drag too, and keeps
    // the frame it put in the edit layer.
    act(() => {
      assemblyRuntime.startStudy('study_both');
      assemblyRuntime.setOverrides(
        new Map([
          ['joint_pivot', [30]],
          ['joint_c', [40]]
        ]),
        [
          { jointId: 'joint_pivot', dof: 0 },
          { jointId: 'joint_c', dof: 0 }
        ]
      );
    });
    const playback = getAssemblyRuntime().playback;
    expect(playback).not.toBeNull();
    refusedDrag('Grounded');
    expect(getAssemblyRuntime().playback).toBe(playback);
    expect(Object.fromEntries(getAssemblyRuntime().editOverrides)).toEqual(
      shown
    );
    expect(committed).toEqual([]);
    // A drag that starts still stops playback. The study it played is
    // open, so the drag builds on its pose at the playhead (#3034), and
    // its release is keyed there.
    const keyed: Record<string, number[]>[] = [];
    registerStudyPoseSink((values) => {
      keyed.push(values);
      return true;
    });
    target = b;
    act(() => {
      pointer('pointerdown', 40, 0);
      pointer('pointermove', 40 * Math.cos(a12), 40 * Math.sin(a12));
    });
    expect(getAssemblyRuntime().playback).toBeNull();
    expect(getAssemblyRuntime().previewId).toBeNull();
    expect(Object.fromEntries(getAssemblyRuntime().overrides)).toEqual({
      joint_pivot: [12],
      joint_c: [0]
    });
    act(() => {
      pointer('pointerup', 40 * Math.cos(a12), 40 * Math.sin(a12));
    });
    expect(committed).toEqual([]);
    expect(keyed).toEqual([{ joint_pivot: [12], joint_c: [0] }]);
    viewport.dispose();
  });

  it('keys a drag taken while a study plays from the study’s pose there (#3034)', () => {
    const { manager, b } = scissors('ball');
    // The study holds Turn X at 30°: the ball sits tilted throughout.
    manager.execute(
      commandFactories.setAssemblyStudy({
        study: {
          id: 'study_tilt',
          name: 'Tilt',
          durationS: 2,
          playback: 'loop',
          tracks: [
            {
              jointId: 'joint_pivot',
              dof: 2,
              keys: [
                { t: 0, value: 30, easing: 'linear' },
                { t: 2, value: 30, easing: 'linear' }
              ]
            }
          ]
        }
      })
    );
    const committed: Record<string, number[]>[] = [];
    const keyed: {
      values: Record<string, number[]>;
      moved: readonly { jointId: string; dof: number }[];
    }[] = [];
    registerAssemblyCommitHandlers({
      commitPose: (values) => committed.push(values),
      createJoint: () => undefined
    });
    registerStudyPoseSink((values, moved) => {
      keyed.push({ values, moved });
      return true;
    });
    assemblyRuntime.setActive(true);
    act(() => {
      assemblyRuntime.startStudy('study_tilt');
      assemblyRuntime.setStudyTime(1);
    });
    const pause = getAssemblyRuntime().studyEditPause;
    const { viewport, pointer } = harness(b, () =>
      onBlade(b, new THREE.Vector3(40, 0, 1))
    );
    viewport.setView(
      buildAssemblyView(manager.document, {
        ...VIEW_RUNTIME,
        overrides: new Map([['joint_pivot', [0, 0, 30]]])
      })
    );
    const a = THREE.MathUtils.degToRad(12.2);
    act(() => {
      pointer('pointerdown', 40, 0);
      pointer('pointermove', 40 * Math.cos(a), 40 * Math.sin(a));
    });
    // The study pauses where it shows, as a slider step does (#2985): the
    // drag turns Turn Z and holds Turn X where the study keeps it.
    expect(getAssemblyRuntime().playback).toBeNull();
    expect(getAssemblyRuntime().studyEditPause).not.toBe(pause);
    expect(getAssemblyRuntime().studyTimeS).toBe(1);
    expect(getAssemblyRuntime().editOverrides.get('joint_pivot')).toEqual([
      12, 0, 30
    ]);
    act(() => {
      pointer('pointerup', 40 * Math.cos(a), 40 * Math.sin(a));
    });
    // Keyed at the playhead, Turn X still at the study's 30°, not rest.
    expect(committed).toEqual([]);
    expect(keyed).toEqual([
      {
        values: { joint_pivot: [12, 0, 30] },
        moved: [{ jointId: 'joint_pivot', dof: 0 }]
      }
    ]);
    viewport.dispose();
  });

  it('saves only the dragged joint past a preview when no timeline keys the selected study (#3034)', () => {
    const { document: doc, b } = twoJoints();
    const committed: Record<string, number[]>[] = [];
    registerAssemblyCommitHandlers({
      commitPose: (values) => committed.push(values),
      createJoint: () => undefined
    });
    assemblyRuntime.setActive(true);
    // A study selected with no timeline open to key a pose (an
    // interference sweep's Show at in the compact tray), at a time that
    // turns Hinge C, while the Player scrubs a preview.
    assemblyRuntime.selectStudy('study_both');
    assemblyRuntime.setStudyTime(1);
    render(createElement(AssemblyPlayer, { assembly: doc.assembly }));
    fireEvent.change(screen.getByRole('slider', { name: 'Position' }), {
      target: { value: '1' }
    });
    expect(getAssemblyRuntime().previewId).not.toBeNull();
    const { viewport, pointer } = harness(b, () =>
      onBlade(b, new THREE.Vector3(40, 0, 1))
    );
    viewport.setView(
      buildAssemblyView(doc, { ...VIEW_RUNTIME, overrides: new Map() })
    );
    const a = THREE.MathUtils.degToRad(12.2);
    act(() => {
      pointer('pointerdown', 40, 0);
      pointer('pointermove', 40 * Math.cos(a), 40 * Math.sin(a));
    });
    // Nothing would key the study's pose, so the drag starts from rest and
    // Hinge C's study value never reaches the saved pose.
    expect(Object.fromEntries(getAssemblyRuntime().overrides)).toEqual({
      joint_pivot: [12]
    });
    act(() => {
      pointer('pointerup', 40 * Math.cos(a), 40 * Math.sin(a));
    });
    expect(committed).toEqual([{ joint_pivot: [12] }]);
    viewport.dispose();
  });

  it('puts back the loop notice shown before a cancelled drag (#3034)', () => {
    const { document: doc, b } = twoJoints();
    registerAssemblyCommitHandlers({
      commitPose: () => undefined,
      createJoint: () => undefined
    });
    assemblyRuntime.setActive(true);
    // A paused study's frame that holds a loop at a stop, with its notice.
    const notice: AssemblyLoopDiagnostic = {
      code: 'loop:locked',
      message: 'The loop stops at 1.00 s: Hinge C is at its limit.',
      closures: [],
      joints: ['joint_c']
    };
    const shown = new Map([
      ['joint_pivot', [30]],
      ['joint_c', [40]]
    ]);
    assemblyRuntime.setOverrides(shown, [], [], notice);
    const { viewport, pointer } = harness(b, () =>
      onBlade(b, new THREE.Vector3(40, 0, 1))
    );
    viewport.setView(
      buildAssemblyView(doc, { ...VIEW_RUNTIME, overrides: shown })
    );
    const a = THREE.MathUtils.degToRad(12.2);
    act(() => {
      pointer('pointerdown', 40, 0);
      pointer('pointermove', 40 * Math.cos(a), 40 * Math.sin(a));
    });
    expect(getAssemblyRuntime().loopNotice).toBeNull();
    act(() => {
      pointer('pointercancel', 40 * Math.cos(a), 40 * Math.sin(a));
    });
    expect(Object.fromEntries(getAssemblyRuntime().editOverrides)).toEqual(
      Object.fromEntries(shown)
    );
    expect(getAssemblyRuntime().loopNotice).toBe(notice);
    viewport.dispose();
  });

  it('reads a ball turn’s drag axis at the study’s pose, not at rest (#3034)', () => {
    const { manager, b } = scissors('ball');
    // The study turns the ball 90° about Z, carrying its Turn Y axis from
    // world Y round to world −X.
    manager.execute(
      commandFactories.setAssemblyStudy({
        study: {
          id: 'study_turn',
          name: 'Turn',
          durationS: 2,
          playback: 'loop',
          tracks: [
            {
              jointId: 'joint_pivot',
              dof: 0,
              keys: [
                { t: 0, value: 90, easing: 'linear' },
                { t: 2, value: 90, easing: 'linear' }
              ]
            }
          ]
        }
      })
    );
    const keyed: Record<string, number[]>[] = [];
    registerAssemblyCommitHandlers({
      commitPose: () => undefined,
      createJoint: () => undefined
    });
    registerStudyPoseSink((values) => {
      keyed.push(values);
      return true;
    });
    assemblyRuntime.setActive(true);
    assemblyRuntime.setDragDof('joint_pivot', 1);
    act(() => {
      assemblyRuntime.startStudy('study_turn');
    });
    // The blade, turned onto world +Y, is grabbed at (0, 40, 1).
    const { viewport, pointer, host, look } = harness(b, () =>
      onBlade(b, new THREE.Vector3(0, 40, 1))
    );
    // Looking along world X: the shown Turn Y axis, end-on. At rest that
    // axis is world Y, which this view sees edge-on.
    look.direction.set(-1, 0, 0);
    viewport.setView(
      buildAssemblyView(manager.document, {
        ...VIEW_RUNTIME,
        overrides: new Map([['joint_pivot', [90, 0, 0]]])
      })
    );
    act(() => {
      pointer('pointerdown', 0, 40);
      pointer('pointermove', 0, 30);
    });
    expect(
      host.querySelector<HTMLElement>('[data-testid="assembly-drag-value"]')!
        .textContent
    ).toMatch(/^Turn Y /);
    const values = getAssemblyRuntime().editOverrides.get('joint_pivot');
    expect(values?.[0]).toBe(90);
    expect(values?.[1]).not.toBe(0);
    expect(values?.[2]).toBe(0);
    act(() => {
      pointer('pointerup', 0, 30);
    });
    expect(keyed).toEqual([{ joint_pivot: values }]);
    viewport.dispose();
  });

  it('never saves the player’s preview, and an edit starts from rest', () => {
    const committed: Record<string, number[]>[] = [];
    registerAssemblyCommitHandlers({
      commitPose: (values) => committed.push(values),
      createJoint: () => undefined
    });
    assemblyRuntime.setActive(true);
    const id = assemblyRuntime.startPreview();
    assemblyRuntime.showPreview(
      id,
      new Map([
        ['joint_pivot', [30]],
        ['joint_c', [40]]
      ])
    );
    assemblyRuntime.commitOverrides();
    expect(committed).toEqual([]);
    assemblyRuntime.setOverride('joint_pivot', [5], 0);
    expect(getAssemblyRuntime().previewId).toBeNull();
    expect(Object.fromEntries(getAssemblyRuntime().overrides)).toEqual({
      joint_pivot: [5]
    });
    // An ended preview shows nothing more.
    expect(assemblyRuntime.showPreview(id, new Map([['joint_c', [40]]]))).toBe(
      false
    );
    assemblyRuntime.commitOverrides();
    expect(committed).toEqual([{ joint_pivot: [5] }]);
  });

  it('picks a joint frame in the component’s modelled coordinates', () => {
    const { document: doc, b } = scissors();
    assemblyRuntime.setActive(true);
    assemblyRuntime.openJointTool('revolute');
    // Blade B turned a quarter turn: its bore at modelled (40, 0) sits at
    // world (0, 40). The hit lands on the bore wall, 2 mm off the axis.
    const view = buildAssemblyView(doc, {
      ...VIEW_RUNTIME,
      jointTool: getAssemblyRuntime().jointTool,
      overrides: new Map([['joint_pivot', [90]]])
    })!;
    const { viewport, pointer } = harness(b, () =>
      onBlade(b, new THREE.Vector3(-2, 40, 1.5), true)
    );
    viewport.setView(view);
    pointer('pointerdown', 0, 40);
    const child = getAssemblyRuntime().jointTool?.child;
    expect(child?.componentId).toBe('comp_b');
    expect(child?.source.kind).toBe('cylinder');
    const { origin, zAxis } = child!.frame;
    expect(origin.x).toBeCloseTo(40, 9);
    expect(origin.y).toBeCloseTo(0, 9);
    expect(origin.z).toBeCloseTo(1.5, 9);
    expect(zAxis.z).toBeCloseTo(1, 12);
    expect(getAssemblyRuntime().jointTool?.step).toBe('parent');
    viewport.dispose();
  });
});
