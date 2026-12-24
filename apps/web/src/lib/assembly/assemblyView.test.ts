import { topologyInBox } from '@openzcad/viewport';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import { createProjectDocument } from '@openzcad/document-core';
import {
  rotateVector,
  solveAssembly,
  toUserId,
  transformPoint,
  type AssemblyFrame,
  type BodyId,
  type BodyTopology
} from '@openzcad/shared';
import {
  assemblyRenderBodies,
  assemblyViewLeavesRest,
  buildAssemblyView,
  MOTION_SETUP_PREVIEW_JOINT_ID,
  jointFromTool,
  nextJointName,
  assemblyViewParts,
  copiesAfterPick,
  copiesStillPicked,
  pickedAssemblyBody,
  posedPositions,
  posedTopology,
  measurementsAtRest,
  restAssemblyView,
  selectionOnCopies
} from './assemblyView';
import { playbackFrame } from './assemblyPlayback';
import type { AssemblyJointToolState } from './assemblyRuntime';
import { defaultMotionSetup, motionSetupJoint } from './motionSetup';
import { withLiveBodies } from '../../test/assemblyFixture';

/** 40 mm along X, column-major as the viewer takes it. */
const SHIFTED = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 40, 0, 0, 1];

const PIVOT: AssemblyFrame = {
  origin: { x: 0, y: 0, z: 0 },
  zAxis: { x: 0, y: 0, z: 1 },
  xAxis: { x: 1, y: 0, z: 0 }
};

function scissors() {
  const manager = new CommandManager(
    createProjectDocument('Scissors', toUserId('user_view'))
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
  return { manager, a, b };
}

const runtime = {
  overrides: new Map<string, number[]>(),
  placementOverrides: new Map(),
  selectedJointId: null,
  jointTool: null
};

describe('assembly view model', () => {
  it('draws both instances from the current source with independent placement, then leaves stale joints unsolved', () => {
    const { manager, a, b } = scissors();
    manager.execute(
      commandFactories.addAssemblyComponents({
        components: [
          {
            componentId: 'comp_copy',
            name: 'Blade A 2',
            bodyId: a,
            grounded: false,
            placement: {
              translation: { x: 40, y: 0, z: 0 },
              rotation: { x: 0, y: 0, z: 0, w: 1 }
            }
          }
        ]
      })
    );
    const document = manager.document;
    const view = buildAssemblyView(document, runtime)!;
    const renderCopy = view.renderBodyByComponent.get('comp_copy')!;
    expect(renderCopy).not.toBe(a);
    expect(view.componentByBody.get(a)).toBe('comp_a');
    expect(view.componentByBody.get(renderCopy)).toBe('comp_copy');
    expect(view.matrices.get(a)?.slice(12, 15)).toEqual([0, 0, 0]);
    expect(view.matrices.get(renderCopy)?.slice(12, 15)).toEqual([40, 0, 0]);
    for (const mesh of [{ width: 10 }, { width: 18 }]) {
      const drawn = assemblyRenderBodies(
        [{ bodyId: a, mesh }],
        view.copiesByBody
      );
      expect(drawn.map((body) => body.bodyId)).toEqual([a, renderCopy]);
      expect(drawn[0]?.mesh).toBe(mesh);
      expect(drawn[1]?.mesh).toBe(mesh);
    }
    manager.execute(
      commandFactories.updateAssemblyComponent({
        componentId: 'comp_copy',
        grounded: true
      })
    );
    manager.execute(
      commandFactories.addAssemblyJoint({
        joint: {
          id: 'joint_stale',
          name: 'Stale pivot',
          kind: 'slider',
          parent: { componentId: 'comp_copy', frame: PIVOT },
          child: { componentId: 'comp_b', frame: PIVOT },
          values: [10],
          limits: [null]
        }
      })
    );
    const bothLive = buildAssemblyView(manager.document, runtime)!;
    expect(bothLive.matrices.get(b)?.slice(12, 15)).toEqual([40, 0, 10]);
    const stale = buildAssemblyView(
      manager.document,
      runtime,
      (id) => id !== a
    )!;
    expect(stale.bodyByComponent.get('comp_a')).toBeNull();
    expect(stale.bodyByComponent.get('comp_copy')).toBeNull();
    expect(stale.solution.unsolved.get('joint_stale')).toBe('stale-source');
    expect(stale.matrices.get(b)?.slice(12, 15)).toEqual([0, 0, 0]);
    expect(stale.glyphs).toEqual([]);

    // Grounding must freeze the displayed pose, even if document membership
    // still contains the consumed source.
    const rebuilt = withLiveBodies(manager.document, {
      [a]: 'Blade A',
      [b]: 'Blade B'
    });
    rebuilt.derived.bodyRepresentations[a]!.consumed = true;
    const rebuiltManager = new CommandManager(rebuilt);
    rebuiltManager.execute(
      commandFactories.updateAssemblyComponent({
        componentId: 'comp_b',
        grounded: true
      })
    );
    expect(
      rebuiltManager.document.assembly?.components.find(
        (part) => part.id === 'comp_b'
      )?.placement.translation
    ).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('previews a floating base exactly like Create, regardless of part order', () => {
    const { manager } = scissors();
    manager.execute(
      commandFactories.updateAssemblyComponent({
        componentId: 'comp_a',
        grounded: false
      })
    );
    const document = manager.document;
    const set = document.assembly!;
    const context = {
      set,
      solution: solveAssembly(set),
      bodyOf: () => null
    };
    const draft = {
      ...defaultMotionSetup(context),
      baseId: 'comp_b',
      movingId: 'comp_a'
    };
    const result = motionSetupJoint(
      context,
      draft,
      MOTION_SETUP_PREVIEW_JOINT_ID
    );
    if ('error' in result) throw new Error(result.error);
    expect(result.groundBase).toBe(true);
    const savedBefore = JSON.stringify(document.assembly);
    const preview = buildAssemblyView(document, {
      ...runtime,
      overrides: new Map([[MOTION_SETUP_PREVIEW_JOINT_ID, [25]]]),
      motionSetup: { draft, preview: result.joint, previewing: true }
    })!;
    // The later-listed base stays still; the earlier-listed part lifts.
    expect(preview.solution.poses.get('comp_b')!.t.z).toBeCloseTo(0, 9);
    expect(preview.solution.poses.get('comp_a')!.t.z).toBeCloseTo(25, 9);
    expect(JSON.stringify(document.assembly)).toBe(savedBefore);
    manager.execute(
      commandFactories.updateAssemblyComponent({
        componentId: 'comp_b',
        grounded: true
      })
    );
    manager.execute(commandFactories.addAssemblyJoint({ joint: result.joint }));
    const committed = buildAssemblyView(manager.document, {
      ...runtime,
      overrides: new Map([[MOTION_SETUP_PREVIEW_JOINT_ID, [25]]])
    })!;
    expect([...preview.solution.poses]).toEqual([...committed.solution.poses]);
    // Cancel drops the preview and restores the saved floating poses.
    const cancelled = buildAssemblyView(document, runtime)!;
    expect(cancelled.solution.poses.get('comp_a')!.t.z).toBeCloseTo(0, 9);
    expect(cancelled.set.components.every((c) => !c.grounded)).toBe(true);
  });

  it('creates an as-built joint from two coincident picks and previews it', () => {
    const { manager, a, b } = scissors();
    const tool: AssemblyJointToolState = {
      step: 'review',
      child: {
        componentId: 'comp_b',
        bodyId: b,
        frame: PIVOT,
        source: { kind: 'circle', label: 'Hole' }
      },
      parent: {
        componentId: 'comp_a',
        bodyId: a,
        frame: PIVOT,
        source: { kind: 'circle', label: 'Hole' }
      },
      kind: 'revolute',
      flip: false,
      quarterTurns: 0,
      preview: true
    };
    const view = buildAssemblyView(manager.document, {
      ...runtime,
      jointTool: tool
    });
    expect(view?.glyphs.map((g) => g.selected)).toEqual([true]);
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    expect(
      view?.matrices.get(b)?.map((x) => Math.round(x * 1e9) / 1e9)
    ).toEqual(identity);
    const made = jointFromTool(
      view!.solution,
      tool,
      'joint_1',
      nextJointName(manager.document.assembly, 'revolute')
    );
    expect(made?.asBuilt).toBe(true);
    expect(made?.joint.name).toBe('Revolute 1');
  });

  it('snaps a picked face against the target face, not into it', () => {
    const { manager, a, b } = scissors();
    const lidTop: AssemblyFrame = {
      origin: { x: 0, y: 0, z: 12 },
      zAxis: { x: 0, y: 0, z: 1 },
      xAxis: { x: 1, y: 0, z: 0 }
    };
    const baseFront: AssemblyFrame = {
      origin: { x: 30, y: -20, z: 2 },
      zAxis: { x: 0, y: -1, z: 0 },
      xAxis: { x: 1, y: 0, z: 0 }
    };
    const tool: AssemblyJointToolState = {
      step: 'review',
      child: {
        componentId: 'comp_b',
        bodyId: b,
        frame: lidTop,
        source: { kind: 'plane', label: 'Face' }
      },
      parent: {
        componentId: 'comp_a',
        bodyId: a,
        frame: baseFront,
        source: { kind: 'plane', label: 'Face' }
      },
      kind: 'rigid',
      flip: false,
      quarterTurns: 0,
      preview: false
    };
    const view = buildAssemblyView(manager.document, {
      ...runtime,
      jointTool: tool
    })!;
    const pose = view.solution.poses.get('comp_b')!;
    // The lid's top face normal now points into the base (+y): faces touch,
    // and the lid's body (below its top, −z) sits outside the base (−y side).
    const normal = rotateVector(pose.q, lidTop.zAxis);
    expect(normal.y).toBeCloseTo(1, 12);
    const body = transformPoint(pose, { x: 0, y: 0, z: 0 });
    expect(body.y).toBeCloseTo(-32, 9);
    const flipped = buildAssemblyView(manager.document, {
      ...runtime,
      jointTool: { ...tool, flip: true }
    })!;
    const inside = transformPoint(flipped.solution.poses.get('comp_b')!, {
      x: 0,
      y: 0,
      z: 0
    });
    expect(inside.y).toBeCloseTo(-8, 9);
  });

  it('plays a joint sweep from elapsed time alone', () => {
    const { manager } = scissors();
    manager.execute(
      commandFactories.addAssemblyJoint({
        joint: {
          id: 'joint_pivot',
          name: 'Pivot',
          kind: 'revolute',
          parent: { componentId: 'comp_a', frame: PIVOT },
          child: { componentId: 'comp_b', frame: PIVOT },
          values: [0],
          limits: [{ min: 0, max: 35 }]
        }
      })
    );
    const set = manager.document.assembly!;
    const frame = playbackFrame(
      set,
      {
        kind: 'joint',
        jointId: 'joint_pivot',
        dof: 0,
        mode: 'ping-pong',
        sweepS: 1,
        startedAtMs: 1000
      },
      2000
    );
    expect(frame?.overrides.get('joint_pivot')?.[0]).toBeCloseTo(35, 9);
    const back = playbackFrame(
      set,
      {
        kind: 'joint',
        jointId: 'joint_pivot',
        dof: 0,
        mode: 'ping-pong',
        sweepS: 1,
        startedAtMs: 1000
      },
      3000
    );
    expect(back?.overrides.get('joint_pivot')?.[0]).toBeCloseTo(0, 9);
  });
});

describe('the assembly at rest, in View and Tweak', () => {
  it('is the pose Assemble shows, with a copy picked as the body it draws', () => {
    const { manager, a, b } = scissors();
    const rest = () =>
      restAssemblyView(
        manager.document,
        assemblyViewParts(manager.document, () => true)
      )!;
    manager.execute(
      commandFactories.addAssemblyComponents({
        components: [
          {
            componentId: 'comp_copy',
            name: 'Blade A 2',
            bodyId: a,
            grounded: false,
            placement: {
              translation: { x: 40, y: 0, z: 0 },
              rotation: { x: 0, y: 0, z: 0, w: 1 }
            }
          }
        ]
      })
    );
    const view = rest();
    expect(view.matrices).toEqual(
      buildAssemblyView(manager.document, runtime)!.matrices
    );
    // Nothing else of Assemble's is drawn: no glyphs, nothing dimmed.
    expect(view.glyphs).toEqual([]);
    expect(view.otherBodyIds).toEqual([]);

    const copy = view.renderBodyByComponent.get('comp_copy')!;
    expect(copy).not.toBe(a);
    expect(pickedAssemblyBody(view, copy)).toBe(a);
    expect(pickedAssemblyBody(view, b)).toBe(b);
    // Assemble picks the occurrence itself.
    expect(
      pickedAssemblyBody(buildAssemblyView(manager.document, runtime), copy)
    ).toBe(copy);
    expect([
      ...posedPositions([1, 2, 3, 0, 0, 0], view.matrices.get(copy))
    ]).toEqual([41, 2, 3, 40, 0, 0]);
    const own = [1, 2, 3];
    expect(posedPositions(own, undefined)).toBe(own);
  });

  it('box selects an edge where its part is posed, not where it was built', () => {
    const topology: BodyTopology = {
      faces: [],
      edges: [{ topologyId: 'rim', hash: 1, points: [-5, 0, 0, 5, 0, 0] }]
    };
    expect(posedTopology(topology, undefined)).toBe(topology);
    expect(posedTopology(undefined, SHIFTED)).toBeUndefined();

    const camera = new THREE.OrthographicCamera(-100, 100, 100, -100, 1, 1000);
    camera.position.set(0, 0, 500);
    camera.updateMatrixWorld();
    const picked = (center: number) =>
      topologyInBox(
        [
          {
            bodyId: 'arm',
            positions: [],
            indices: [],
            topology: posedTopology(topology, SHIFTED)
          }
        ],
        // 2 px to the millimetre, about the middle of a 400 px view.
        {
          left: 200 + 2 * center - 20,
          right: 200 + 2 * center + 20,
          top: 180,
          bottom: 220
        },
        'window',
        {
          camera,
          width: 400,
          height: 400,
          kind: 'edge',
          selectThrough: true
        }
      ).map(({ topologyId }) => topologyId);
    expect(picked(40)).toEqual(['rim']);
    expect(picked(0)).toEqual([]);
  });

  it('stands a kept measurement where its part rests', () => {
    const [arm, block, pin, copied] = [
      'arm',
      'block',
      'pin',
      'copied'
    ] as BodyId[];
    const view = {
      matrices: new Map([
        [arm!, SHIFTED],
        [pin!, [...SHIFTED]]
      ]),
      bodyByComponent: new Map([
        ['comp_arm', arm!],
        ['comp_pin', pin!],
        ['comp_copied', copied!]
      ])
    } as unknown as Parameters<typeof measurementsAtRest>[1];
    const kept = (...bodyIds: BodyId[]) => ({
      id: bodyIds.join('-'),
      label: '10.00 mm',
      selected: false,
      status: 'current' as const,
      graphic: 'span' as const,
      bodyIds,
      anchor: { x: 5, y: 0, z: 0 },
      segments: [{ start: { x: 0, y: 0, z: 0 }, end: { x: 10, y: 0, z: 0 } }],
      extent: {
        bodyId: bodyIds[0]!,
        min: { x: 0, y: 0, z: 0 },
        max: { x: 10, y: 1, z: 1 }
      }
    });
    const onArm = kept(arm!);
    const [moved] = measurementsAtRest([onArm], view);
    expect(moved).toEqual({
      ...onArm,
      anchor: { x: 45, y: 0, z: 0 },
      segments: [{ start: { x: 40, y: 0, z: 0 }, end: { x: 50, y: 0, z: 0 } }],
      extent: {
        bodyId: arm,
        min: { x: 40, y: 0, z: 0 },
        max: { x: 50, y: 1, z: 1 }
      }
    });
    // Between parts that moved as one it still holds.
    expect(measurementsAtRest([kept(arm!, pin!)], view)[0]!.anchor.x).toBe(45);
    // On a part outside the assembly it is left alone, the same object.
    const still = kept(block!);
    expect(measurementsAtRest([still], view)[0]).toBe(still);
    // Between parts that moved apart its figure is not the gap on screen, and
    // a part drawn only as a copy is not where its body is.
    expect(measurementsAtRest([kept(arm!, block!)], view)).toEqual([]);
    expect(measurementsAtRest([kept(copied!)], view)).toEqual([]);
  });

  it('shows a pick on the occurrence it was made on', () => {
    const arm = 'body_arm' as BodyId;
    const copy = 'assembly-instance:arm_2:0' as BodyId;
    const face = { bodyId: arm, kind: 'face', topologyId: 'top' } as const;
    const edge = { bodyId: 'body_block' as BodyId, kind: 'edge' } as const;
    const model = {
      selectedBodyIds: ['body_block', arm],
      selectedTopology: face,
      selectedEdges: [edge],
      // The rest of the hole a wall belongs to, or a second face's pick.
      focusFaces: [face, { ...face, topologyId: 'side' }]
    };
    expect(selectionOnCopies(model, new Map())).toBe(model);
    expect(selectionOnCopies(model, new Map([[arm, copy]]))).toEqual({
      selectedBodyIds: ['body_block', copy],
      selectedTopology: { ...face, bodyId: copy },
      selectedEdges: [edge],
      focusFaces: [
        { ...face, bodyId: copy },
        { ...face, topologyId: 'side', bodyId: copy }
      ]
    });
  });

  it('keeps the occurrence a part was picked on for as long as it is picked', () => {
    const [arm, block, pin] = ['arm', 'block', 'pin'] as BodyId[];
    const [arm2, pin2] = ['arm:2', 'pin:2'] as BodyId[];
    const view = {
      atRest: true as const,
      copiesByBody: new Map([
        [arm!, [arm2!]],
        [pin!, [pin2!]]
      ])
    };
    const none = new Map<string, string>();
    const onArm2 = copiesAfterPick(view, none, arm2, false);
    expect(onArm2).toEqual(new Map([[arm, arm2]]));
    // Another part added leaves it there, itself on whichever was hit.
    expect(copiesAfterPick(view, onArm2, block, true)).toEqual(onArm2);
    expect(copiesAfterPick(view, onArm2, pin2, true)).toEqual(
      new Map([
        [arm, arm2],
        [pin, pin2]
      ])
    );
    expect(copiesAfterPick(view, onArm2, arm, true)).toEqual(none);
    // A plain pick, or a click on nothing, starts over.
    expect(copiesAfterPick(view, onArm2, block, false)).toEqual(none);
    expect(copiesAfterPick(view, onArm2, undefined, false)).toEqual(none);
    expect(copiesAfterPick(view, onArm2, undefined, true)).toEqual(onArm2);

    const selection = (...selectedBodyIds: BodyId[]) => ({
      selectedBodyIds,
      selectedTopology: null,
      selectedEdges: []
    });
    expect(copiesStillPicked(onArm2, selection(arm!, block!))).toBe(onArm2);
    expect(
      copiesStillPicked(onArm2, {
        ...selection(),
        selectedEdges: [{ bodyId: arm!, kind: 'edge' }]
      })
    ).toBe(onArm2);
    // Let go, and chosen again by name, it is on the part's own body.
    expect(copiesStillPicked(onArm2, selection(block!))).toEqual(none);
  });

  it('is nothing in a project without an assembly', () => {
    const document = createProjectDocument('Part', toUserId('user_view'));
    expect(
      restAssemblyView(
        document,
        assemblyViewParts(document, () => true)
      )
    ).toBeNull();
  });
});

describe('whether the view leaves the rest position', () => {
  function pinned() {
    const { manager, a, b } = scissors();
    manager.execute(
      commandFactories.addAssemblyJoint({
        joint: {
          id: 'joint_pin',
          name: 'Pivot',
          kind: 'revolute',
          parent: { componentId: 'comp_a', frame: PIVOT },
          child: { componentId: 'comp_b', frame: PIVOT },
          values: [12],
          limits: [null]
        }
      })
    );
    return { document: manager.document, a, b };
  }
  const still = {
    ...runtime,
    exploded: false,
    explodeOverrides: new Map<string, { x: number; y: number; z: number }>()
  };

  it('is the rest position until a joint value, a placement or an exploded offset moves a part', () => {
    const { document } = pinned();
    const set = document.assembly!;
    expect(assemblyViewLeavesRest(set, still)).toBe(false);
    // A value shown where it is saved changes nothing.
    expect(
      assemblyViewLeavesRest(set, {
        ...still,
        overrides: new Map([['joint_pin', [12]]])
      })
    ).toBe(false);
    expect(
      assemblyViewLeavesRest(set, {
        ...still,
        overrides: new Map([['joint_pin', [90]]])
      })
    ).toBe(true);
    expect(
      assemblyViewLeavesRest(set, {
        ...still,
        placementOverrides: new Map([['comp_b', set.components[1]!.placement]])
      })
    ).toBe(true);
  });

  it('counts the exploded view exactly when it draws a part off its solved pose', () => {
    const { document, b } = pinned();
    const saved = {
      ...document,
      assembly: {
        ...document.assembly!,
        explode: { offsets: { comp_b: { x: 0, y: 0, z: 30 } } }
      }
    };
    const cases = [
      // Saved offsets are drawn only while exploded.
      { doc: saved, state: still, away: false },
      { doc: saved, state: { ...still, exploded: true }, away: true },
      // Exploded with nothing pulled out is the rest position.
      { doc: document, state: { ...still, exploded: true }, away: false },
      {
        doc: document,
        state: {
          ...still,
          exploded: true,
          explodeOverrides: new Map([['comp_b', { x: 5, y: 0, z: 0 }]])
        },
        away: true
      },
      // A drag back onto the solved pose replaces the saved offset.
      {
        doc: saved,
        state: {
          ...still,
          exploded: true,
          explodeOverrides: new Map([['comp_b', { x: 0, y: 0, z: 0 }]])
        },
        away: false
      }
    ];
    const rest = buildAssemblyView(document, still)!.matrices.get(b)!;
    for (const { doc, state, away } of cases) {
      expect(assemblyViewLeavesRest(doc.assembly, state)).toBe(away);
      // It says what the view draws: the matrix moves exactly when it does.
      const drawn = buildAssemblyView(doc, state)!.matrices.get(b)!;
      expect(drawn.some((value, index) => value !== rest[index])).toBe(away);
    }
  });
});

describe('coupled joints in the view (AS02 gear coupling)', () => {
  const at = (x: number): AssemblyFrame => ({
    ...PIVOT,
    origin: { x, y: 0, z: 0 }
  });

  /** A fixed plate with two parts turning on it, coupled at −2. */
  function coupled() {
    const manager = new CommandManager(
      createProjectDocument('Gears', toUserId('user_view'))
    );
    for (const name of ['Plate', 'Gear A', 'Gear B'])
      manager.execute(
        commandFactories.addPrimitive({
          name,
          primitiveKind: 'box',
          dimensions: { width: 10, height: 2, depth: 10 }
        })
      );
    const bodies = manager.document.bodyOrder;
    manager.execute(
      commandFactories.addAssemblyComponents({
        components: ['plate', 'a', 'b'].map((id, index) => ({
          componentId: id,
          name: id,
          bodyId: bodies[index] as BodyId,
          grounded: id === 'plate'
        }))
      })
    );
    for (const [id, child, x] of [
      ['turn_a', 'a', 0],
      ['turn_b', 'b', 50]
    ] as const)
      manager.execute(
        commandFactories.addAssemblyJoint({
          joint: {
            id,
            name: id,
            kind: 'revolute',
            parent: { componentId: 'plate', frame: at(x) },
            child: { componentId: child, frame: at(x) },
            values: [0],
            limits: [id === 'turn_b' ? { min: -20, max: 20 } : null]
          }
        })
      );
    manager.execute(
      commandFactories.addAssemblyCoupling({
        coupling: {
          id: 'mesh',
          name: 'Gear ratio',
          driver: { jointId: 'turn_a', dof: 0 },
          driven: { jointId: 'turn_b', dof: 0 },
          ratio: -2
        }
      })
    );
    return { document: manager.document, bodies };
  }

  it('moves both parts when either joint is dragged', () => {
    const { document, bodies } = coupled();
    const rest = buildAssemblyView(document, runtime)!;
    const dragged = buildAssemblyView(document, {
      ...runtime,
      overrides: new Map([['turn_b', [10]]])
    })!;
    for (const body of [bodies[1], bodies[2]] as BodyId[])
      expect(dragged.matrices.get(body)).not.toEqual(rest.matrices.get(body));
    expect(dragged.matrices.get(bodies[0] as BodyId)).toEqual(
      rest.matrices.get(bodies[0] as BodyId)
    );
    const values = Object.fromEntries(
      dragged.glyphs.map((g) => [g.jointId, g.values[0]])
    );
    expect(values).toEqual({ turn_a: -5, turn_b: 10 });
  });

  it('sweeps a joint only as far as the joint coupled to it allows', () => {
    const set = coupled().document.assembly!;
    const sweep = (nowMs: number) =>
      playbackFrame(
        set,
        {
          kind: 'joint',
          jointId: 'turn_a',
          dof: 0,
          mode: 'once',
          sweepS: 1,
          startedAtMs: 1000
        },
        nowMs
      )?.overrides.get('turn_a')?.[0];
    // Unlimited itself, but its mate stops at ±20°, which is ±10° here.
    expect(sweep(1000)).toBeCloseTo(-10, 9);
    expect(sweep(2000)).toBeCloseTo(10, 9);
  });
});
