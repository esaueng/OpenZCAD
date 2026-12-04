import { describe, expect, it } from 'vitest';
import {
  CommandManager,
  commandFactories,
  replayCommands
} from '@openzcad/command-system';
import {
  assertStorableDocument,
  createProjectDocument,
  normalizeDocument
} from '@openzcad/document-core';
import {
  ASSEMBLY_JOINT_DOFS,
  IDENTITY_PLACEMENT,
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  assemblySetError,
  composeTransforms,
  couplingAddError,
  invertTransform,
  motionStudyDrivers,
  motionStudyValues,
  screwCouplingDraft,
  screwCouplingRatio,
  screwOfCoupling,
  solveAssembly,
  toUserId,
  transformPoint,
  unsolvedAssemblyJoints,
  type AssemblyCoupling,
  type AssemblyFrame,
  type AssemblyJoint,
  type AssemblyJointKind,
  type AssemblyMotionStudy,
  type AssemblyScrewHand,
  type AssemblySet,
  type BodyId,
  type ProjectDocument,
  type RigidTransform,
  type Vector3
} from '@openzcad/shared';

/**
 * AS08 screw and ratio couplings. A screw is a revolute joint's turn tied
 * to a slider's travel by ±lead / 360, its sign set by the thread's hand
 * and the joints' senses; a ratio ties any two joint motions. Both are the
 * AS02 linear coupling: the solve, limits, studies, undo and storage are
 * the ones gear pairs already use.
 */
/** A number matcher typed as the number it stands for. */
const near = (value: number, digits = 12): number =>
  expect.closeTo(value, digits) as number;

const v = (x: number, y: number, z: number): Vector3 => ({ x, y, z });
const frame = (
  origin: Vector3,
  zAxis: Vector3,
  xAxis: Vector3 = Math.abs(zAxis.z) > 0.5 ? v(1, 0, 0) : v(0, 0, 1)
): AssemblyFrame => ({ origin, zAxis, xAxis });
const UP = frame(v(0, 0, 0), v(0, 0, 1));
const DOWN = frame(v(0, 0, 0), v(0, 0, -1));

function component(id: string, grounded = false) {
  return {
    id,
    name: id,
    bodyId: `body_${id}` as BodyId,
    grounded,
    placement: IDENTITY_PLACEMENT
  };
}

function joint(
  id: string,
  kind: AssemblyJointKind,
  parent: string,
  child: string,
  parentFrame: AssemblyFrame,
  childFrame: AssemblyFrame = parentFrame,
  values: number[] = ASSEMBLY_JOINT_DOFS[kind].map(() => 0)
): AssemblyJoint {
  return {
    id,
    name: id,
    kind,
    parent: { componentId: parent, frame: parentFrame },
    child: { componentId: child, frame: childFrame },
    values,
    limits: ASSEMBLY_JOINT_DOFS[kind].map(() => null)
  };
}

interface ScrewLayout {
  /** The revolute joint's ends: housing → screw, or the other way. */
  turnFromHousing: boolean;
  /** The slider joint's ends: housing → nut, or the other way. */
  slideFromHousing: boolean;
  /** The slider's axis against the turning axis. */
  slideAxis: AssemblyFrame;
}

/** A fixed housing, a screw turning in it and a nut sliding on it. */
function screwSet(layout: ScrewLayout): AssemblySet {
  return {
    components: [
      component('housing', true),
      component('screw'),
      component('nut')
    ],
    joints: [
      layout.turnFromHousing
        ? joint('turn', 'revolute', 'housing', 'screw', UP)
        : joint('turn', 'revolute', 'screw', 'housing', UP),
      layout.slideFromHousing
        ? joint('slide', 'slider', 'housing', 'nut', layout.slideAxis)
        : joint('slide', 'slider', 'nut', 'housing', layout.slideAxis)
    ],
    positions: [],
    studies: []
  };
}

function withCoupling(set: AssemblySet, ratio: number): AssemblySet {
  return {
    ...set,
    couplings: [
      {
        id: 'thread',
        name: 'Screw',
        driver: { jointId: 'turn', dof: 0 },
        driven: { jointId: 'slide', dof: 0 },
        ratio,
        offset: 0,
        kind: 'screw'
      }
    ]
  };
}

const drive = (jointId: string, value: number) =>
  new Map<string, readonly number[]>([[jointId, [value]]]);

/**
 * The nut's motion relative to the screw between rest and a drive, as a
 * screw motion about the screw's axis (world Z through the origin): the
 * signed turn φ (degrees, about +Z) and the travel t along +Z.
 */
function relativeScrewMotion(
  set: AssemblySet,
  overrides: Map<string, readonly number[]>
): { turnDeg: number; travel: number } {
  const relative = (o?: Map<string, readonly number[]>): RigidTransform => {
    const poses = solveAssembly(set, o).poses;
    return composeTransforms(
      invertTransform(poses.get('screw') as RigidTransform),
      poses.get('nut') as RigidTransform
    );
  };
  const delta = composeTransforms(
    relative(overrides),
    invertTransform(relative())
  );
  // A point on the axis moves only along it; a point off it shows the turn.
  const onAxis = transformPoint(delta, v(0, 0, 0));
  const off = transformPoint(delta, v(1, 0, 0));
  expect(Math.hypot(onAxis.x, onAxis.y)).toBeLessThan(1e-9);
  return {
    turnDeg: (Math.atan2(off.y, off.x) * 180) / Math.PI,
    travel: onAxis.z
  };
}

const LAYOUTS: Array<[string, ScrewLayout]> = [
  [
    'screw and nut both held from the housing',
    { turnFromHousing: true, slideFromHousing: true, slideAxis: UP }
  ],
  [
    'the slider pointing down the screw',
    { turnFromHousing: true, slideFromHousing: true, slideAxis: DOWN }
  ],
  [
    'the revolute joint made from the screw to the housing',
    { turnFromHousing: false, slideFromHousing: true, slideAxis: UP }
  ],
  [
    'the slider made from the nut to the housing',
    { turnFromHousing: true, slideFromHousing: false, slideAxis: DOWN }
  ],
  [
    'both joints made towards the housing',
    { turnFromHousing: false, slideFromHousing: false, slideAxis: UP }
  ],
  [
    'a carriage on a rail beside the screw',
    {
      turnFromHousing: true,
      slideFromHousing: true,
      slideAxis: frame(v(40, -15, 3), v(0, 0, 1))
    }
  ]
];

describe('screw coupling (AS08)', () => {
  for (const [name, layout] of LAYOUTS)
    for (const hand of ['right', 'left'] as AssemblyScrewHand[])
      it(`moves the nut along a ${hand}-hand thread: ${name}`, () => {
        const plain = screwSet(layout);
        const planned = screwCouplingRatio(plain, {
          driverJointId: 'turn',
          drivenJointId: 'slide',
          lead: 2,
          hand
        });
        if ('code' in planned) throw new Error(planned.message);
        expect(Math.abs(planned.ratio)).toBeCloseTo(2 / 360, 15);
        const set = withCoupling(plain, planned.ratio);
        for (const angle of [90, -45, 30]) {
          const motion = relativeScrewMotion(set, drive('turn', angle));
          // The nut turns about the screw and travels lead per turn: with
          // the turn, along a right-hand thread; against it, a left-hand.
          expect(Math.abs(motion.turnDeg)).toBeCloseTo(Math.abs(angle), 9);
          expect(motion.travel).toBeCloseTo(
            (hand === 'right' ? 1 : -1) * (2 / 360) * motion.turnDeg,
            12
          );
        }
        // The stored coupling reads back as the thread it was made from.
        expect(screwOfCoupling(set, set.couplings![0]!)).toEqual({
          lead: near(2, 12),
          hand
        });
      });

  it('draws the nut back along a right-hand screw turned in place', () => {
    // The everyday case, in world terms: screw up +Z, a quarter turn
    // anticlockwise from above pulls a nut that cannot turn down 0.5 mm.
    const plain = screwSet(LAYOUTS[0]![1]);
    const planned = screwCouplingRatio(plain, {
      driverJointId: 'turn',
      drivenJointId: 'slide',
      lead: 2,
      hand: 'right'
    });
    if ('code' in planned) throw new Error(planned.message);
    const set = withCoupling(plain, planned.ratio);
    const solved = solveAssembly(set, drive('turn', 90), [
      { jointId: 'turn', dof: 0 }
    ]);
    expect(solved.values.get('slide')![0]).toBeCloseTo(-0.5, 12);
    expect(solved.poses.get('nut')!.t.z).toBeCloseTo(-0.5, 12);
    // Either side drives: pushing the nut up 1 mm turns the screw back.
    const back = solveAssembly(set, drive('slide', 1), [
      { jointId: 'slide', dof: 0 }
    ]);
    expect(back.values.get('turn')![0]).toBeCloseTo(-180, 9);
  });

  it('names every refusal', () => {
    const set: AssemblySet = {
      ...screwSet(LAYOUTS[0]![1]),
      components: [
        component('housing', true),
        component('screw'),
        component('nut'),
        component('arm'),
        component('cart')
      ]
    };
    set.joints.push(
      joint(
        'swing',
        'revolute',
        'housing',
        'arm',
        frame(v(9, 0, 0), v(1, 0, 0))
      ),
      joint('cart_slide', 'slider', 'arm', 'cart', UP),
      joint(
        'across',
        'slider',
        'housing',
        'cart',
        frame(v(0, 0, 0), v(1, 0, 0))
      )
    );
    const refusal = (
      driverJointId: string,
      drivenJointId: string,
      lead = 2
    ) => {
      const planned = screwCouplingDraft(
        set,
        { driverJointId, drivenJointId, lead, hand: 'right' },
        unsolvedAssemblyJoints(set)
      );
      return 'refusal' in planned ? planned.refusal.code : null;
    };
    expect(refusal('turn', 'slide')).toBeNull();
    expect(refusal('slide', 'turn')).toBe('screw:turn');
    expect(refusal('turn', 'swing')).toBe('screw:slide');
    expect(refusal('missing', 'slide')).toBe('screw:turn');
    // The nut's slider must share the part the screw turns in.
    expect(refusal('turn', 'cart_slide')).toBe('screw:shared-part');
    // A slide across the axis is no screw.
    expect(refusal('turn', 'across')).toBe('screw:axis');
    expect(refusal('swing', 'slide')).toBe('screw:axis');
    for (const lead of [0, -2, Number.NaN, Number.POSITIVE_INFINITY])
      expect(refusal('turn', 'slide', lead)).toBe('screw:lead');
    // The ordinary coupling checks still apply after the screw's own.
    const coupled = withCoupling(set, 2 / 360);
    const again = screwCouplingDraft(coupled, {
      driverJointId: 'turn',
      drivenJointId: 'slide',
      lead: 3,
      hand: 'right'
    });
    expect('refusal' in again && again.refusal.code).toBe('coupling:conflict');
  });

  it('is a screw only when made as one and its joints still make one', () => {
    const set = withCoupling(screwSet(LAYOUTS[0]![1]), -2 / 360);
    const stored = set.couplings![0]!;
    expect(screwOfCoupling(set, stored)).toEqual({
      lead: near(2, 12),
      hand: 'right'
    });
    // The same relation made as a ratio, or a rack and its pinion (which
    // also turn one joint and slide another), is not a screw.
    const { kind: _kind, ...ratio } = stored;
    expect(screwOfCoupling(set, ratio)).toBeNull();
    const rack: AssemblyCoupling = {
      ...ratio,
      gears: { driver: 'screw', driven: 'nut' }
    };
    expect(screwOfCoupling(set, rack)).toBeNull();
    // Slide → turn is a ratio, not a screw (the screw's turn drives).
    expect(
      screwOfCoupling(set, {
        ...stored,
        driver: stored.driven,
        driven: stored.driver
      })
    ).toBeNull();
    const skew = {
      ...set,
      joints: set.joints.map((j) =>
        j.id === 'slide'
          ? joint(
              'slide',
              'slider',
              'housing',
              'nut',
              frame(v(0, 0, 0), v(1, 0, 0))
            )
          : j
      )
    };
    expect(screwOfCoupling(skew, stored)).toBeNull();
  });
});

describe('a ratio between any two joints (AS08)', () => {
  /**
   * A fixed base with a revolute arm, a slider, a cylindrical spindle, a
   * planar table and a ball: every joint kind that moves.
   */
  function machine(): AssemblySet {
    return {
      components: [
        component('base', true),
        component('arm'),
        component('cart'),
        component('spindle'),
        component('table'),
        component('knob')
      ],
      joints: [
        joint('arm', 'revolute', 'base', 'arm', UP, UP, [10]),
        joint('cart', 'slider', 'base', 'cart', UP, UP, [4]),
        joint('spindle', 'cylindrical', 'base', 'spindle', UP, UP, [0, 0]),
        joint('table', 'planar', 'base', 'table', UP, UP, [0, 0, 0]),
        joint('knob', 'ball', 'base', 'knob', UP, UP, [0, 0, 0])
      ],
      positions: [],
      studies: []
    };
  }

  const ratio = (
    driver: [string, number],
    driven: [string, number],
    value: number,
    units?: { driver: 'deg' | 'mm'; driven: 'deg' | 'mm' }
  ) => ({
    driver: { jointId: driver[0], dof: driver[1] },
    driven: { jointId: driven[0], dof: driven[1] },
    ratio: value,
    ...(units ? { units } : {})
  });

  it('couples turn to turn, slide to slide and one to the other', () => {
    const set = machine();
    const cases: Array<
      [[string, number], [string, number], 'deg' | 'mm', 'deg' | 'mm']
    > = [
      [['arm', 0], ['spindle', 0], 'deg', 'deg'],
      [['cart', 0], ['table', 1], 'mm', 'mm'],
      [['arm', 0], ['table', 0], 'deg', 'mm'],
      [['cart', 0], ['table', 2], 'mm', 'deg'],
      [['spindle', 1], ['spindle', 0], 'mm', 'deg']
    ];
    for (const [driver, driven, from, to] of cases) {
      const draft = ratio(driver, driven, 0.25, { driver: from, driven: to });
      if (driver[0] === driven[0]) {
        expect(couplingAddError(set, draft)?.code).toBe('coupling:self');
        continue;
      }
      expect(couplingAddError(set, draft)).toBeNull();
      const coupled: AssemblySet = {
        ...set,
        couplings: [
          { id: 'c', name: 'c', ...ratio(driver, driven, 0.25), offset: 1 }
        ]
      };
      const values = solveAssembly(coupled, drive(driver[0], 0), [
        { jointId: driver[0], dof: driver[1] }
      ]).values;
      const lead = new Map([[driver[0], [8, 8, 8]]]);
      const moved = solveAssembly(coupled, lead, [
        { jointId: driver[0], dof: driver[1] }
      ]).values;
      expect(
        moved.get(driven[0])![driven[1]]! - values.get(driven[0])![driven[1]]!
      ).toBeCloseTo(0.25 * (8 - values.get(driver[0])![driver[1]]!), 12);
    }
  });

  it('names the refusals for kinds and units', () => {
    const set = machine();
    const code = (draft: ReturnType<typeof ratio>) =>
      couplingAddError(set, draft, unsolvedAssemblyJoints(set))?.code ?? null;
    // A ratio typed for turns cannot drive a slide, and the other way.
    expect(
      code(ratio(['arm', 0], ['cart', 0], 2, { driver: 'deg', driven: 'deg' }))
    ).toBe('coupling:units');
    expect(
      code(ratio(['cart', 0], ['arm', 0], 2, { driver: 'deg', driven: 'deg' }))
    ).toBe('coupling:units');
    expect(
      code(ratio(['arm', 0], ['cart', 0], 2, { driver: 'deg', driven: 'mm' }))
    ).toBeNull();
    // A ball's turns are not about one axis.
    const turns = { driver: 'deg', driven: 'deg' } as const;
    expect(code(ratio(['knob', 0], ['arm', 0], 1, turns))).toBe(
      'coupling:ball'
    );
    expect(code(ratio(['arm', 0], ['knob', 2], 1, turns))).toBe(
      'coupling:ball'
    );
    // A request without units is one logged before AS08: it still replays.
    expect(code(ratio(['knob', 0], ['arm', 0], 1))).toBeNull();
    expect(code(ratio(['arm', 0], ['cart', 1], 1))).toBe('coupling:no-motion');
    expect(code(ratio(['arm', 0], ['arm', 0], 1))).toBe('coupling:self');
    expect(code(ratio(['arm', 0], ['gone', 0], 1))).toBe(
      'coupling:unknown-joint'
    );
    expect(code(ratio(['arm', 0], ['cart', 0], 0))).toBe('coupling:ratio');
  });

  it('keeps a joint that closes a loop not solved and refuses to couple it', () => {
    const set = machine();
    // A second joint to the cart closes a loop (AS09).
    set.joints.push(joint('strut', 'slider', 'base', 'cart', UP));
    const unsolved = unsolvedAssemblyJoints(set);
    expect(unsolved.get('strut')).toBe('loop');
    const draft = ratio(['arm', 0], ['strut', 0], 0.1, {
      driver: 'deg',
      driven: 'mm'
    });
    expect(couplingAddError(set, draft, unsolved)?.code).toBe(
      'coupling:joint-not-solved'
    );
    const screw = screwCouplingDraft(
      set,
      { driverJointId: 'arm', drivenJointId: 'strut', lead: 1, hand: 'right' },
      unsolved
    );
    expect('refusal' in screw && screw.refusal.code).toBe(
      'coupling:joint-not-solved'
    );
    // The flag stays as it was.
    expect(solveAssembly(set).unsolved.get('strut')).toBe('loop');
  });
});

describe('screw and ratio coupling commands (AS08)', () => {
  const owner = toUserId('user_screw');

  /** A housing, a lead screw turning in it and a nut sliding on it. */
  function assembled() {
    const manager = new CommandManager(createProjectDocument('Vice', owner));
    for (const name of ['Housing', 'Screw', 'Nut', 'Dial'])
      manager.execute(
        commandFactories.addPrimitive({
          name,
          primitiveKind: 'box',
          dimensions: { width: 10, height: 10, depth: 10 }
        })
      );
    const bodies = manager.document.bodyOrder;
    manager.execute(
      commandFactories.addAssemblyComponents({
        components: ['housing', 'screw', 'nut', 'dial'].map((id, index) => ({
          componentId: id,
          name: id,
          bodyId: bodies[index] as BodyId,
          grounded: id === 'housing'
        }))
      })
    );
    manager.execute(
      commandFactories.addAssemblyJoint({
        joint: joint('turn', 'revolute', 'housing', 'screw', UP, UP, [30])
      })
    );
    manager.execute(
      commandFactories.addAssemblyJoint({
        joint: joint('slide', 'slider', 'housing', 'nut', UP, UP, [5])
      })
    );
    manager.execute(
      commandFactories.addAssemblyJoint({
        joint: joint(
          'dial',
          'revolute',
          'housing',
          'dial',
          frame(v(30, 0, 0), v(0, 0, 1)),
          undefined,
          [0]
        )
      })
    );
    return manager;
  }

  function addScrew(
    manager: CommandManager,
    lead = 2,
    hand: AssemblyScrewHand = 'right'
  ) {
    const set = manager.document.assembly!;
    const planned = screwCouplingDraft(
      set,
      { driverJointId: 'turn', drivenJointId: 'slide', lead, hand },
      unsolvedAssemblyJoints(set)
    );
    if ('refusal' in planned) throw new Error(planned.refusal.message);
    manager.execute(
      commandFactories.addAssemblyCoupling(
        {
          coupling: {
            id: 'thread',
            name: 'Screw',
            ...planned.draft,
            kind: 'screw'
          }
        },
        'Add screw'
      )
    );
  }

  const values = (document: ProjectDocument) =>
    Object.fromEntries(
      document.assembly!.joints.map((j) => [j.id, j.values[0]])
    );

  it('adds a screw at the current pose as one undo step, and redoes it', () => {
    const manager = assembled();
    const before = structuredClone(manager.document.assembly);
    addScrew(manager);
    const stored = manager.document.assembly!.couplings!;
    expect(stored).toHaveLength(1);
    // The units are checked, not stored.
    expect(stored[0]).toEqual({
      id: 'thread',
      name: 'Screw',
      driver: { jointId: 'turn', dof: 0 },
      driven: { jointId: 'slide', dof: 0 },
      ratio: near(-2 / 360, 15),
      offset: near(5 + (2 / 360) * 30, 12),
      kind: 'screw'
    });
    expect(values(manager.document)).toEqual({ turn: 30, slide: 5, dial: 0 });
    manager.undo();
    expect(manager.document.assembly).toEqual(before);
    manager.redo();
    expect(manager.document.assembly!.couplings).toEqual(stored);
    // A turn of the screw now moves the nut, saved through the pose.
    manager.execute(
      commandFactories.setAssemblyPose({
        values: { turn: [30 + 360] },
        drivers: [{ jointId: 'turn', dof: 0 }]
      })
    );
    expect(values(manager.document).slide).toBeCloseTo(3, 12);
  });

  it('changes the lead and the hand about the current pose', () => {
    const manager = assembled();
    addScrew(manager);
    const set = manager.document.assembly!;
    const planned = screwCouplingRatio(set, {
      driverJointId: 'turn',
      drivenJointId: 'slide',
      lead: 5,
      hand: 'left'
    });
    if ('code' in planned) throw new Error(planned.message);
    manager.execute(
      commandFactories.updateAssemblyCoupling(
        {
          couplingId: 'thread',
          ratio: planned.ratio,
          units: { driver: 'deg', driven: 'mm' }
        },
        'Edit screw'
      )
    );
    const stored = manager.document.assembly!.couplings![0]!;
    expect(screwOfCoupling(manager.document.assembly!, stored)).toEqual({
      lead: near(5, 12),
      hand: 'left'
    });
    expect(values(manager.document)).toEqual({ turn: 30, slide: 5, dial: 0 });
    manager.undo();
    expect(
      screwOfCoupling(
        manager.document.assembly!,
        manager.document.assembly!.couplings![0]!
      )
    ).toEqual({ lead: near(2, 12), hand: 'right' });
  });

  it('refuses through the command what the form would refuse', () => {
    const manager = assembled();
    const add = (coupling: Partial<AssemblyCoupling> & { units?: object }) =>
      manager.execute(
        commandFactories.addAssemblyCoupling({
          coupling: {
            id: 'c',
            name: 'c',
            driver: { jointId: 'turn', dof: 0 },
            driven: { jointId: 'slide', dof: 0 },
            ratio: 1,
            ...coupling
          } as Parameters<
            typeof commandFactories.addAssemblyCoupling
          >[0]['coupling']
        })
      );
    expect(() => add({ units: { driver: 'deg', driven: 'deg' } })).toThrow(
      /ratio was given for degrees, but slide slides/
    );
    expect(manager.document.assembly!.couplings).toBeUndefined();
    // A user-set turn-to-turn ratio between any two joints is fine.
    add({
      driven: { jointId: 'dial', dof: 0 },
      ratio: 1 / 40,
      units: { driver: 'deg', driven: 'deg' }
    });
    expect(manager.document.assembly!.couplings).toHaveLength(1);
    // The update checks the units it is given as well.
    expect(() =>
      manager.execute(
        commandFactories.updateAssemblyCoupling({
          couplingId: 'c',
          ratio: 2,
          units: { driver: 'deg', driven: 'mm' }
        })
      )
    ).toThrow(/ratio was given for a length, but dial turns/);
  });

  it('replays, saves and reopens as the same screw', () => {
    const manager = assembled();
    addScrew(manager, 1.5, 'left');
    manager.execute(
      commandFactories.setAssemblyPose({
        values: { turn: [120] },
        drivers: [{ jointId: 'turn', dof: 0 }]
      })
    );
    const saved = JSON.parse(
      JSON.stringify(manager.document)
    ) as ProjectDocument;
    expect(() => assertStorableDocument(saved)).not.toThrow();
    const opened = normalizeDocument(saved);
    expect(opened.assembly).toEqual(manager.document.assembly);
    expect(
      screwOfCoupling(opened.assembly!, opened.assembly!.couplings![0]!)
    ).toEqual({ lead: near(1.5, 12), hand: 'left' });
    expect(solveAssembly(opened.assembly!).values).toEqual(
      solveAssembly(manager.document.assembly!).values
    );
  });

  it('stores a ratio typed between a screw’s joints as a ratio', () => {
    const manager = assembled();
    manager.execute(
      commandFactories.addAssemblyCoupling({
        coupling: {
          id: 'typed',
          name: 'Ratio',
          driver: { jointId: 'turn', dof: 0 },
          driven: { jointId: 'slide', dof: 0 },
          ratio: 0.125,
          units: { driver: 'deg', driven: 'mm' }
        }
      })
    );
    const stored = manager.document.assembly!.couplings![0]!;
    expect('kind' in stored).toBe(false);
    // Saved and reopened, it is still the ratio it was made as.
    const opened = normalizeDocument(
      JSON.parse(JSON.stringify(manager.document)) as ProjectDocument
    );
    expect(
      screwOfCoupling(opened.assembly!, opened.assembly!.couplings![0]!)
    ).toBeNull();
  });

  it('refuses a screw kind its joints do not make, or on a gear pair', () => {
    const manager = assembled();
    const add = (coupling: {
      driven?: { jointId: string; dof: number };
      gears?: { driver: string; driven: string };
    }) =>
      manager.execute(
        commandFactories.addAssemblyCoupling({
          coupling: {
            id: 'c',
            name: 'c',
            driver: { jointId: 'turn', dof: 0 },
            driven: coupling.driven ?? { jointId: 'slide', dof: 0 },
            ratio: 1 / 360,
            kind: 'screw',
            ...(coupling.gears ? { gears: coupling.gears } : {})
          }
        })
      );
    expect(() => add({ driven: { jointId: 'dial', dof: 0 } })).toThrow(
      /A screw drives a slider joint; dial is not one/
    );
    expect(() => add({ gears: { driver: 'screw', driven: 'nut' } })).toThrow(
      /both a screw and a gear pair/
    );
    expect(manager.document.assembly!.couplings).toBeUndefined();
    // Storage refuses an unknown kind and a screw on a gear pair.
    const set = manager.document.assembly!;
    const base = {
      id: 'c',
      name: 'c',
      driver: { jointId: 'turn', dof: 0 },
      driven: { jointId: 'slide', dof: 0 },
      ratio: 1,
      offset: 0
    };
    expect(
      assemblySetError({ ...set, couplings: [{ ...base, kind: 'worm' }] })
    ).toBe('Coupling c has an unknown kind.');
    expect(
      assemblySetError({
        ...set,
        couplings: [
          {
            ...base,
            kind: 'screw',
            gears: { driver: 'screw', driven: 'nut' }
          }
        ]
      })
    ).toBe('Coupling c cannot be both a screw and a gear pair.');
  });

  it('refuses in storage a logged coupling kind that replay refuses', () => {
    const manager = assembled();
    addScrew(manager);
    const saved = JSON.parse(
      JSON.stringify(manager.document)
    ) as ProjectDocument;
    expect(() => assertStorableDocument(saved)).not.toThrow();
    const logged = (edit: (coupling: Record<string, unknown>) => void) => {
      const copy = structuredClone(saved);
      const entry = copy.commandLog.find(
        (c) => c.kind === 'assembly.coupling.add'
      )!;
      edit((entry.payload as { coupling: Record<string, unknown> }).coupling);
      return copy;
    };
    // The live assembly stays valid; only the logged command is wrong.
    const worm = logged((coupling) => (coupling.kind = 'worm'));
    expect(() => assertStorableDocument(worm)).toThrow(
      'A logged coupling has an unknown kind "worm"; only "screw" is known.'
    );
    expect(() =>
      replayCommands(createProjectDocument('Vice', owner), worm.commandLog)
    ).toThrow();
    const geared = logged(
      (coupling) => (coupling.gears = { driver: 'screw', driven: 'nut' })
    );
    expect(() => assertStorableDocument(geared)).toThrow(
      'A logged coupling cannot be both a screw and a gear pair.'
    );
    expect(() =>
      replayCommands(createProjectDocument('Vice', owner), geared.commandLog)
    ).toThrow();
  });

  it('needs schema v160 for a screw; ratios open in older documents', () => {
    const manager = assembled();
    addScrew(manager);
    expect(manager.document.schemaVersion).toBe(
      PROJECT_DOCUMENT_SCHEMA_VERSION
    );
    const older = (document: ProjectDocument) =>
      ({
        ...structuredClone(document),
        schemaVersion: 157
      }) as unknown as ProjectDocument;
    expect(() => assertStorableDocument(older(manager.document))).toThrow(
      /Screw couplings/
    );
    // The same relation as a ratio is v56 content.
    const plain = assembled();
    plain.execute(
      commandFactories.addAssemblyCoupling({
        coupling: {
          id: 'typed',
          name: 'Ratio',
          driver: { jointId: 'turn', dof: 0 },
          driven: { jointId: 'slide', dof: 0 },
          ratio: -2 / 360
        }
      })
    );
    expect(() => assertStorableDocument(older(plain.document))).not.toThrow();
    // The command itself is refused on an older document.
    const old = older(assembled().document);
    expect(() =>
      commandFactories
        .addAssemblyCoupling({
          coupling: {
            id: 'thread',
            name: 'Screw',
            driver: { jointId: 'turn', dof: 0 },
            driven: { jointId: 'slide', dof: 0 },
            ratio: -2 / 360,
            kind: 'screw'
          }
        })
        .apply(old)
    ).toThrow(/Screw couplings/);
  });

  it('replays a ball coupling logged before AS08, and refuses a new one', () => {
    const manager = assembled();
    // The dial turns on a ball joint instead of its revolute one.
    manager.execute(commandFactories.deleteAssemblyJoint({ jointId: 'dial' }));
    manager.execute(
      commandFactories.addAssemblyJoint({
        joint: joint('knob', 'ball', 'housing', 'dial', UP, UP, [0, 0, 0])
      })
    );
    const ball = (units?: { driver: 'deg'; driven: 'deg' }) =>
      commandFactories.addAssemblyCoupling({
        coupling: {
          id: units ? 'new' : 'old',
          name: 'Knob',
          driver: { jointId: 'knob', dof: 0 },
          driven: { jointId: 'turn', dof: 0 },
          ratio: 2,
          ...(units ? { units } : {})
        }
      });
    expect(() =>
      manager.execute(ball({ driver: 'deg', driven: 'deg' }))
    ).toThrow(/knob is a ball joint/);
    manager.execute(ball());
    const replayed = replayCommands(
      createProjectDocument('Vice', owner),
      manager.document.commandLog
    );
    expect(replayed.assembly).toEqual(manager.document.assembly);
    expect(replayed.assembly!.couplings!.map((c) => c.id)).toEqual(['old']);
  });

  it('plays a motion study that keys either end of the screw', () => {
    const manager = assembled();
    addScrew(manager);
    const set = manager.document.assembly!;
    const study = (
      jointId: string,
      from: number,
      to: number
    ): AssemblyMotionStudy => ({
      id: 's',
      name: 's',
      durationS: 2,
      playback: 'once',
      tracks: [
        {
          jointId,
          dof: 0,
          keys: [
            { t: 0, value: from, easing: 'linear' },
            { t: 2, value: to, easing: 'linear' }
          ]
        }
      ]
    });
    const at = (s: AssemblyMotionStudy, t: number) =>
      solveAssembly(set, motionStudyValues(set, s, t), motionStudyDrivers(s))
        .values;
    // Two turns of the screw draw the nut back 4 mm.
    const turning = study('turn', 30, 30 + 720);
    expect(at(turning, 0).get('slide')![0]).toBeCloseTo(5, 12);
    expect(at(turning, 1).get('slide')![0]).toBeCloseTo(3, 12);
    expect(at(turning, 2).get('slide')![0]).toBeCloseTo(1, 12);
    // Keying the nut instead turns the screw.
    const pushing = study('slide', 5, 6);
    expect(at(pushing, 2).get('turn')![0]).toBeCloseTo(30 - 180, 9);
    expect(at(pushing, 2).get('dial')![0]).toBe(0);
  });
});
