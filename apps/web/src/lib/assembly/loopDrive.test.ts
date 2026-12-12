import { createElement } from 'react';
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  activateConfiguration,
  addConfigurationColumn,
  addConfigurationRow,
  assemblyExplodedMatrices,
  assemblyExplodedOpenLoop,
  assemblyInterferenceOperands,
  assemblySweepPositions,
  configureParameterToggle,
  createConfigurations,
  deleteAssemblyComponent,
  documentForConfiguration,
  setConfigurationCell,
  createProjectDocument,
  listParameters,
  planAssemblySweep,
  runAssemblySweep,
  sweepMovedJoints,
  type AssemblySweepCheck
} from '@openzcad/document-core';
import {
  FEATURE_SUPPRESSED_METADATA_KEY,
  LOOP_CLOSURE_ANGULAR_TOLERANCE_RAD,
  LOOP_CLOSURE_LINEAR_TOLERANCE_MM,
  assemblyLoopClosureGaps,
  isFeatureSuppressed,
  solveAssembly,
  solveAssemblyLoops,
  toUserId,
  transformPoint,
  transformToMatrix4,
  type AssemblyCouplingEnd,
  type AssemblyFrame,
  type AssemblyJoint,
  type AssemblyMotionStudy,
  type AssemblySet,
  type BodyId,
  type FeatureId,
  type ProjectDocument,
  type Vector3
} from '@openzcad/shared';
import {
  assemblyRuntime,
  getAssemblyRuntime,
  registerAssemblyCommitHandlers,
  registerAssemblyLoopDriver,
  registerStudyPoseSink
} from './assemblyRuntime';
import {
  toggleJointPlayback,
  useAssembleWorkspace,
  type AssembleWorkspaceApp
} from './assembleWorkspace';
import { dofLabel } from './assemblyUi';
import { useAssemblyView } from './useAssemblyView';
import {
  AssemblyPositions,
  JointDetails
} from '../../components/assembly/AssemblyDetails';
import { buildAssemblyView, panelAssemblyView } from './assemblyView';
import {
  applyPositionLoopRefusal,
  driveLoop,
  inDrivenLoop,
  loopDragAnchored,
  loopJointNote,
  loopStatus,
  loopStudyPose,
  registerLoopStudyContext,
  savePositionLoopRefusal,
  showAssemblyDocument,
  studyKeyLoopRefusal,
  studyLoopBlocks
} from './loopDrive';
import { exportLoopRefusal } from './loopExport';
import { explodedViewRefusal } from '../drawing/sheetSources';
import { packageMeshExport } from '../meshExportPackage';
import { assemblyComponentRows } from './componentRowDraw';
import { withLiveBodies } from '../../test/assemblyFixture';
import {
  createDefaultStudy,
  formatDofValue,
  keyPoseAt,
  loopKeyPose,
  setKeyAt,
  setStudyDuration,
  untrackedMotions
} from './motionStudy';
import { MotionStudyTimeline } from '../../components/assembly/MotionStudyTimeline';
import { playbackFrame, useAssemblyPlaybackDriver } from './assemblyPlayback';
import { encodeStudy } from '../motionExport/animationExport';

/**
 * AS09 slice 3: a planar four-bar driven from Assemble. The loop moves as
 * one through the edit layer, holds its last closed pose at a stop, refuses
 * an unreachable typed value without changing anything, commits every loop
 * joint as one undo step, and reopens in the mode it was saved in. Oracle:
 * the coupler tip is an intersection of circles about the crank tip and
 * the rocker pivot (docs/plans/assembly-closed-loop-solving.md, slice 2).
 * Lengths mm, angles degrees. Oracle points within 1e-4 mm (the solver
 * polishes to 1e-3 of its 0.001 mm acceptance target).
 */
const DEG = Math.PI / 180;
const ORACLE_MM = 1e-4;
const v = (x: number, y: number, z = 0): Vector3 => ({ x, y, z });
const frame = (origin: Vector3): AssemblyFrame => ({
  origin,
  zAxis: v(0, 0, 1),
  xAxis: v(1, 0, 0)
});

function oracle(
  links: readonly [number, number, number, number],
  thetaDeg: number,
  branch: 1 | -1
): Vector3 | null {
  const [a, b, c, d] = links;
  const A = v(a * Math.cos(thetaDeg * DEG), a * Math.sin(thetaDeg * DEG));
  const e = Math.hypot(d - A.x, -A.y);
  const along = (b * b - c * c + e * e) / (2 * e);
  const h2 = b * b - along * along;
  if (h2 < 0) return null;
  const ux = (d - A.x) / e;
  const uy = -A.y / e;
  const h = branch * Math.sqrt(h2);
  return v(A.x + along * ux - h * uy, A.y + along * uy + h * ux);
}

const angle = (p: Vector3) => Math.atan2(p.y, p.x) / DEG;

/** A grounded four-bar document built through the commands. */
function fourBarDocument(
  links: readonly [number, number, number, number],
  thetaDeg: number,
  branch: 1 | -1,
  options: { rockerLimit?: number; tieOffset?: number } = {}
) {
  const [a, b, c, d] = links;
  const manager = new CommandManager(
    createProjectDocument('Four-bar', toUserId('user_loop'))
  );
  const names = ['Ground', 'Crank', 'Coupler', 'Rocker'];
  for (const name of names)
    manager.execute(
      commandFactories.addPrimitive({
        name,
        primitiveKind: 'box',
        dimensions: { width: 2, height: 2, depth: 2 }
      })
    );
  const bodies = manager.document.bodyOrder;
  manager.execute(
    commandFactories.addAssemblyComponents({
      components: ['ground', 'crank', 'coupler', 'rocker'].map((id, i) => ({
        componentId: id,
        name: names[i] as string,
        bodyId: bodies[i] as BodyId,
        grounded: id === 'ground'
      }))
    })
  );
  const P = oracle(links, thetaDeg, branch) as Vector3;
  const A = v(a * Math.cos(thetaDeg * DEG), a * Math.sin(thetaDeg * DEG));
  const coupler = angle(v(P.x - A.x, P.y - A.y));
  const rocker = angle(v(P.x - d, P.y));
  const joint = (
    id: string,
    parent: [string, Vector3],
    child: [string, Vector3],
    value: number,
    limit: { min: number; max: number } | null = null
  ): AssemblyJoint => ({
    id,
    name: id,
    kind: 'revolute',
    parent: { componentId: parent[0], frame: frame(parent[1]) },
    child: { componentId: child[0], frame: frame(child[1]) },
    values: [value],
    limits: [limit]
  });
  const limit = options.rockerLimit;
  for (const j of [
    joint('crank', ['ground', v(0, 0)], ['crank', v(0, 0)], thetaDeg),
    joint(
      'coupler',
      ['crank', v(a, 0)],
      ['coupler', v(0, 0)],
      coupler - thetaDeg
    ),
    joint(
      'rocker',
      ['ground', v(d, 0)],
      ['rocker', v(0, 0)],
      rocker,
      limit === undefined ? null : { min: rocker - limit, max: rocker + limit }
    ),
    joint(
      'tie',
      ['coupler', v(b, 0)],
      ['rocker', v(c, 0)],
      rocker - coupler + (options.tieOffset ?? 0)
    )
  ])
    manager.execute(commandFactories.addAssemblyJoint({ joint: j }));
  const live = () =>
    withLiveBodies(
      manager.document,
      Object.fromEntries(bodies.map((id, i) => [id, names[i] as string]))
    );
  return { manager, live, links };
}

/** Registers the loop driver and commit handler the workspace would. */
function attach(doc: () => ProjectDocument, manager?: CommandManager) {
  registerAssemblyLoopDriver((overrides, driver, mode) => {
    const set = doc().assembly;
    return set
      ? driveLoop(set, overrides, driver, mode, { millimetresPerUnit: 1 })
      : null;
  });
  const commits: Record<string, number[]>[] = [];
  registerAssemblyCommitHandlers({
    commitPose(values, _placements, drivers) {
      commits.push(values);
      // As the workspace does: the moved motions lead coupled groups.
      const coupled = (doc().assembly?.couplings?.length ?? 0) > 0;
      manager?.execute(
        commandFactories.setAssemblyPose({
          values,
          ...(coupled && drivers && drivers.length > 0
            ? { drivers: drivers.map((d) => ({ ...d })) }
            : {})
        })
      );
    },
    createJoint() {}
  });
  return commits;
}

function view(document: ProjectDocument) {
  const runtime = getAssemblyRuntime();
  const model = buildAssemblyView(document, {
    overrides: runtime.overrides,
    drivers: runtime.drivers,
    placementOverrides: runtime.placementOverrides,
    selectedJointId: null,
    jointTool: null
  });
  if (!model) throw new Error('no assembly');
  return model;
}

function couplerTip(model: ReturnType<typeof view>, b: number): Vector3 {
  return transformPoint(
    model.solution.poses.get('coupler') as NonNullable<
      ReturnType<typeof model.solution.poses.get>
    >,
    v(b, 0)
  );
}

function expectNear(
  actual: Vector3,
  expected: Vector3 | null,
  tol = ORACLE_MM
) {
  expect(expected).not.toBeNull();
  const e = expected as Vector3;
  expect(
    Math.hypot(actual.x - e.x, actual.y - e.y, actual.z - e.z)
  ).toBeLessThanOrEqual(tol);
}

function expectClosedView(model: ReturnType<typeof view>) {
  expect(model.loops.solved.has('tie')).toBe(true);
  expect(model.solution.unsolved.has('tie')).toBe(false);
  expect(model.graphUnsolved.get('tie')).toBe('loop');
  expect(model.glyphs.find((g) => g.jointId === 'tie')?.unsolved).toBeNull();
  for (const gap of assemblyLoopClosureGaps(model.set, model.solution.values, [
    'tie'
  ]).values()) {
    expect(gap.linear).toBeLessThanOrEqual(LOOP_CLOSURE_LINEAR_TOLERANCE_MM);
    expect(gap.angular).toBeLessThanOrEqual(LOOP_CLOSURE_ANGULAR_TOLERANCE_RAD);
  }
}

function workspaceApp(document: ProjectDocument): AssembleWorkspaceApp {
  return { document, execute: () => true, onStatus: () => {} };
}

/** The same model with the rocker's body not built (same assembly object). */
function staleRocker(plain: ProjectDocument) {
  const rockerBody = plain.bodyOrder[3] as BodyId;
  const { [rockerBody]: _missing, ...rest } = plain.derived.bodyRepresentations;
  const stale: ProjectDocument = {
    ...plain,
    derived: { ...plain.derived, bodyRepresentations: rest }
  };
  return { plain, stale };
}

const crankShown = () => getAssemblyRuntime().editOverrides.get('crank')?.[0];

afterEach(() => {
  registerAssemblyLoopDriver(null);
  registerStudyPoseSink(null);
  showAssemblyDocument(null);
  assemblyRuntime.setActive(false);
  registerAssemblyCommitHandlers(null);
  assemblyRuntime.reset();
});

describe('driving a closed four-bar from Assemble (AS09 slice 3)', () => {
  const grashof = [20, 70, 50, 60] as const;
  const triple = [40, 30, 45, 60] as const;
  const reach =
    Math.acos((40 ** 2 + 60 ** 2 - (30 + 45) ** 2) / (2 * 40 * 60)) / DEG;

  it('shows a saved closed loop as solved and turns it continuously both ways', () => {
    const { live } = fourBarDocument(grashof, 0, 1);
    const document = live();
    attach(() => document);
    expectClosedView(view(document));
    // Two turns forward, then back past the start: the axis reverses and
    // the crank stays unwrapped.
    const path = [
      ...Array.from({ length: 144 }, (_, i) => (i + 1) * 5),
      ...Array.from({ length: 216 }, (_, i) => 720 - (i + 1) * 5)
    ];
    for (const theta of path) {
      assemblyRuntime.setOverride('crank', [theta], 0);
      expect(getAssemblyRuntime().loopNotice).toBeNull();
      expect(crankShown()).toBeCloseTo(theta, 9);
      const model = view(document);
      expectNear(couplerTip(model, grashof[1]), oracle(grashof, theta, 1));
    }
    expectClosedView(view(document));
  });

  it('holds the last closed pose at a reach bound, oscillates near it, and recovers', () => {
    const { live } = fourBarDocument(triple, 80, 1);
    const document = live();
    attach(() => document);
    for (let theta = 82; theta <= 110; theta += 2)
      assemblyRuntime.setOverride('crank', [theta], 0);
    const notice = getAssemblyRuntime().loopNotice;
    expect(notice?.code).toBe('loop:singular');
    expect(notice?.joints).toContain('crank');
    const held = crankShown() as number;
    expect(held).toBeLessThanOrEqual(reach);
    expect(held).toBeGreaterThan(reach - 0.05);
    expectNear(
      couplerTip(view(document), triple[1]),
      oracle(triple, held, 1),
      ORACLE_MM * 10
    );
    // Oscillating across the stop never leaves the branch.
    for (const theta of [
      reach - 1,
      reach + 1,
      reach - 0.5,
      reach + 3,
      reach - 2
    ]) {
      assemblyRuntime.setOverride('crank', [theta], 0);
      const shown = crankShown() as number;
      expect(shown).toBeLessThanOrEqual(reach);
      expectNear(
        couplerTip(view(document), triple[1]),
        oracle(triple, shown, 1),
        ORACLE_MM * 10
      );
    }
    expect(crankShown()).toBeCloseTo(reach - 2, 9);
    expect(getAssemblyRuntime().loopNotice).toBeNull();
  });

  it('stops at a limit on a following joint and releases when reversed', () => {
    const { live } = fourBarDocument(grashof, 0, 1, { rockerLimit: 2 });
    const document = live();
    attach(() => document);
    for (let theta = 2; theta <= 90; theta += 2)
      assemblyRuntime.setOverride('crank', [theta], 0);
    const notice = getAssemblyRuntime().loopNotice;
    expect(notice?.code).toBe('loop:over-constrained');
    expect(notice?.bound?.jointId).toBe('rocker');
    const held = crankShown() as number;
    expectClosedView(view(document));
    assemblyRuntime.setOverride('crank', [held - 4], 0);
    expect(getAssemblyRuntime().loopNotice).toBeNull();
    expect(crankShown()).toBeCloseTo(held - 4, 9);
  });

  it('cancels back to the saved pose', () => {
    const { live } = fourBarDocument(triple, 80, 1);
    const document = live();
    attach(() => document);
    assemblyRuntime.setOverride('crank', [120], 0);
    expect(getAssemblyRuntime().loopNotice).not.toBeNull();
    assemblyRuntime.clearOverrides();
    expect(getAssemblyRuntime().editOverrides.size).toBe(0);
    expect(getAssemblyRuntime().loopNotice).toBeNull();
    expectNear(couplerTip(view(document), triple[1]), oracle(triple, 80, 1));
  });

  it('refuses an unreachable typed value without changing anything', () => {
    const { live } = fourBarDocument(triple, 80, 1);
    const document = live();
    const commits = attach(() => document);
    assemblyRuntime.setOverride('crank', [130], 0, 'typed');
    expect(getAssemblyRuntime().loopNotice?.code).toBe('loop:singular');
    expect(getAssemblyRuntime().editOverrides.size).toBe(0);
    assemblyRuntime.commitOverrides();
    expect(commits).toEqual([]);
    // A reachable typed value far away goes through in one request.
    assemblyRuntime.setOverride('crank', [-60], 0, 'typed');
    expect(getAssemblyRuntime().loopNotice).toBeNull();
    expect(crankShown()).toBeCloseTo(-60, 9);
    expectNear(couplerTip(view(document), triple[1]), oracle(triple, -60, 1));
  });

  for (const branch of [1, -1] as const) {
    it(`commits the whole loop as one undo step and reopens on the ${branch > 0 ? 'upper' : 'lower'} branch`, () => {
      const { manager, live, links } = fourBarDocument(grashof, 10, branch);
      const before = structuredClone(manager.document.assembly?.joints);
      attach(() => live(), manager);
      for (let theta = 15; theta <= 120; theta += 5)
        assemblyRuntime.setOverride('crank', [theta], 0);
      assemblyRuntime.commitOverrides();
      const saved = manager.document.assembly?.joints ?? [];
      // Every loop joint moved and saved together.
      for (const id of ['crank', 'coupler', 'rocker', 'tie'])
        expect(saved.find((j) => j.id === id)?.values).not.toEqual(
          before?.find((j) => j.id === id)?.values
        );
      expect(saved.find((j) => j.id === 'crank')?.values[0]).toBeCloseTo(
        120,
        9
      );
      // Reopen from the saved file: same mode, closed, nothing rewritten.
      const reopened = JSON.parse(JSON.stringify(live())) as ProjectDocument;
      assemblyRuntime.reset();
      const model = view(reopened);
      expectClosedView(model);
      expectNear(couplerTip(model, links[1]), oracle(links, 120, branch));
      // One undo puts back the whole loop.
      manager.undo();
      expect(manager.document.assembly?.joints.map((j) => j.values)).toEqual(
        before?.map((j) => j.values)
      );
    });
  }

  it('leaves an open saved loop not solved, and never rewrites it on open', () => {
    const { live } = fourBarDocument(grashof, 30, 1, { tieOffset: 3 });
    const document = live();
    const model = view(document);
    expect(model.loops.solved.size).toBe(0);
    expect(model.solution.unsolved.get('tie')).toBe('loop');
    expect(
      document.assembly?.joints.find((j) => j.id === 'tie')?.values
    ).toEqual(live().assembly?.joints.find((j) => j.id === 'tie')?.values);
    // Driving it closes it from its saved values.
    attach(() => document);
    assemblyRuntime.setOverride('crank', [32], 0);
    expect(getAssemblyRuntime().loopNotice).toBeNull();
    expectClosedView(view(document));
  });

  it('drags only joints whose axis stays still while the loop moves', () => {
    const { live } = fourBarDocument(grashof, 30, 1);
    const set = live().assembly;
    if (!set) throw new Error('no assembly');
    const status = loopStatus(
      set,
      new Map(set.joints.map((j) => [j.id, j.values])),
      {
        millimetresPerUnit: 1
      }
    );
    expect(loopDragAnchored(set, 'crank', 'ground', status)).toBe(true);
    expect(loopDragAnchored(set, 'rocker', 'ground', status)).toBe(true);
    // The coupler pivot rides on the crank.
    expect(loopDragAnchored(set, 'coupler', 'crank', status)).toBe(false);
    expect([...status.solved]).toEqual(['tie']);
    expect(solveAssembly(set).unsolved.get('tie')).toBe('loop');
  });

  // Review regressions (slice 3 review, gpt-6.2-sol).

  it('keeps the single-joint drag of a loop the solver declines', () => {
    const { live } = fourBarDocument(grashof, 30, 1);
    const saved = live().assembly;
    if (!saved) throw new Error('no assembly');
    // The rocker turns about a tilted axis: a spatial loop, not solved yet.
    const tilt = Math.sin(5 * DEG);
    const set = {
      ...saved,
      joints: saved.joints.map((j) =>
        j.id === 'rocker'
          ? {
              ...j,
              parent: {
                ...j.parent,
                frame: {
                  ...j.parent.frame,
                  zAxis: v(0, tilt, Math.sqrt(1 - tilt * tilt))
                }
              }
            }
          : j
      )
    };
    const status = loopStatus(
      set,
      new Map(set.joints.map((j) => [j.id, j.values])),
      { millimetresPerUnit: 1 }
    );
    expect(status.blocks[0]?.diagnostic?.code).toBe('loop:unsupported');
    expect(status.solved.size).toBe(0);
    expect(loopDragAnchored(set, 'coupler', 'crank', status)).toBe(true);
    expect(inDrivenLoop(set, 'crank', { millimetresPerUnit: 1 })).toBe(false);
  });

  it('saves nothing when the joint field types a value the loop refuses', () => {
    const { live } = fourBarDocument(triple, 80, 1);
    const document = live();
    const commits = attach(() => document);
    // A transient pose left in the edit layer (a sweep's last frame).
    act(() => {
      assemblyRuntime.setOverrides(new Map([['crank', [84]]]));
    });
    const model = view(document);
    const crank = model.set.joints.find((j) => j.id === 'crank');
    if (!crank) throw new Error('no crank');
    render(
      createElement(JointDetails, {
        document,
        execute: () => true,
        onStatus: () => {},
        model,
        joint: crank
      })
    );
    const field = screen.getByRole('textbox', {
      name: dofLabel('revolute', 0)
    });
    act(() => {
      fireEvent.change(field, { target: { value: '130' } });
      fireEvent.keyDown(field, { key: 'Enter' });
    });
    expect(getAssemblyRuntime().loopNotice?.code).toBe('loop:singular');
    expect(commits).toEqual([]);
    expect(getAssemblyRuntime().editOverrides.get('crank')).toEqual([84]);
  });

  it('reports a refused typed value so nothing else is committed with it', () => {
    const { live } = fourBarDocument(triple, 80, 1);
    const document = live();
    const commits = attach(() => document);
    // A transient pose left in the edit layer (a sweep's last frame).
    expect(assemblyRuntime.setOverride('crank', [84], 0)).toBe(true);
    const before = new Map(getAssemblyRuntime().editOverrides);
    expect(assemblyRuntime.setOverride('crank', [130], 0, 'typed')).toBe(false);
    expect(getAssemblyRuntime().editOverrides).toEqual(before);
    expect(getAssemblyRuntime().loopNotice?.code).toBe('loop:singular');
    expect(commits).toEqual([]);
  });

  it('moves a loop while a motion study records, and keys only the motion that was moved', () => {
    const { live } = fourBarDocument(grashof, 0, 1);
    const document = live();
    const commits = attach(() => document);
    const set = document.assembly;
    if (!set) throw new Error('no assembly');
    const study = {
      id: 'study',
      name: 'Study',
      durationS: 2,
      playback: 'once' as const,
      tracks: []
    };
    const keyed: {
      values: Record<string, number[]>;
      moved: readonly AssemblyCouplingEnd[];
    }[] = [];
    registerStudyPoseSink((values, moved) => {
      keyed.push({ values, moved });
      return true;
    });
    assemblyRuntime.selectStudy('study');
    expect(assemblyRuntime.setOverride('crank', [30], 0)).toBe(true);
    expect(getAssemblyRuntime().loopNotice).toBeNull();
    expectNear(couplerTip(view(document), grashof[1]), oracle(grashof, 30, 1));
    assemblyRuntime.commitOverrides();
    expect(commits).toEqual([]);
    const pose = keyed[0];
    if (!pose) throw new Error('nothing keyed');
    // The loop's other joints moved with it, but are closure's, not keys.
    expect(Object.keys(pose.values).sort()).toEqual(
      ['coupler', 'crank', 'rocker', 'tie'].sort()
    );
    const looped = loopKeyPose(
      set,
      study,
      1,
      pose.values,
      pose.moved,
      studyLoopBlocks(set)
    );
    if ('refusal' in looped) throw new Error(looped.refusal);
    expect(Object.keys(looped.values)).toEqual(['crank']);
    const result = keyPoseAt(set, study, 1, looped.values, looped.drivers);
    const keyedStudy = result.study;
    if (!keyedStudy) throw new Error('not keyed');
    expect(keyedStudy.tracks.map((t) => t.jointId)).toEqual(['crank']);
    const keys = keyedStudy.tracks[0]?.keys ?? [];
    expect(keys.map((k) => k.t)).toEqual([0, 1]);
    expect(keys[0]?.value).toBe(0);
    expect(keys[1]?.value).toBeCloseTo(30, 9);
    // The rest of the loop can no longer take a track of its own.
    expect(
      untrackedMotions(set, keyedStudy, studyLoopBlocks(set)).map(
        ({ joint }) => joint.id
      )
    ).toEqual([]);
    // Moving another joint of the loop re-keys the crank, the motion the
    // study already keys there.
    const rocker = loopKeyPose(
      set,
      keyedStudy,
      1,
      { crank: [75], coupler: [1], rocker: [2], tie: [3] },
      [{ jointId: 'rocker', dof: 0 }],
      studyLoopBlocks(set)
    );
    if ('refusal' in rocker) throw new Error(rocker.refusal);
    expect(rocker.values).toEqual({ crank: [75] });
    expect(rocker.drivers).toEqual([{ jointId: 'crank', dof: 0 }]);
    // With a study open, the loop's joint stays editable in its panel.
    const studyDocument: ProjectDocument = {
      ...document,
      assembly: { ...set, studies: [...set.studies, keyedStudy] }
    };
    const model = view(studyDocument);
    const crank = model.set.joints.find((j) => j.id === 'crank');
    if (!crank) throw new Error('no crank');
    const panel = render(
      createElement(JointDetails, {
        document: studyDocument,
        execute: () => true,
        onStatus: () => {},
        model,
        joint: crank
      })
    );
    const label = dofLabel('revolute', 0);
    expect(screen.getByRole('textbox', { name: label })).toHaveProperty(
      'disabled',
      false
    );
    expect(screen.queryByText(/can’t be keyed in a motion study/)).toBeNull();
    panel.unmount();
  });

  it('stops a sweep when an edit puts its joint in a solved loop', () => {
    const { live } = fourBarDocument(grashof, 30, 1);
    const plain = live();
    const saved = plain.assembly;
    if (!saved) throw new Error('no assembly');
    // The rocker turns about a tilted axis: a spatial loop, not solved yet.
    const tilt = Math.sin(5 * DEG);
    const spatial: ProjectDocument = {
      ...plain,
      assembly: {
        ...saved,
        joints: saved.joints.map((j) =>
          j.id === 'rocker'
            ? {
                ...j,
                parent: {
                  ...j.parent,
                  frame: {
                    ...j.parent.frame,
                    zAxis: v(0, tilt, Math.sqrt(1 - tilt * tilt))
                  }
                }
              }
            : j
        )
      }
    };
    assemblyRuntime.setActive(true);
    const hook = renderHook(({ document }) => useAssemblyView(document), {
      initialProps: { document: spatial }
    });
    // A spatial loop is not solved: its crank still plays on its own.
    act(() => {
      expect(toggleJointPlayback(workspaceApp(spatial), 'crank')).toBe(true);
    });
    expect(getAssemblyRuntime().playback).not.toBeNull();
    // Squaring the axis makes the loop solvable: the sweep stops.
    hook.rerender({ document: plain });
    expect(getAssemblyRuntime().playback).toBeNull();
    hook.unmount();
  });

  it('stops a sweep when the drawn parts make its loop solvable', () => {
    const { live } = fourBarDocument(grashof, 30, 1);
    const { plain, stale } = staleRocker(live());
    assemblyRuntime.setActive(true);
    const hook = renderHook(({ document }) => useAssemblyView(document), {
      initialProps: { document: stale }
    });
    act(() => {
      expect(toggleJointPlayback(workspaceApp(stale), 'crank')).toBe(true);
    });
    expect(getAssemblyRuntime().playback).not.toBeNull();
    // The rocker is built (rebuilt, or a pinned row's display document):
    // the assembly object is the same one.
    hook.rerender({ document: plain });
    expect(getAssemblyRuntime().playback).toBeNull();
    hook.unmount();
  });

  it('drives a loop with the parts the viewport draws', () => {
    const { live } = fourBarDocument(grashof, 30, 1);
    // The model's own document lacks the rocker; the drawn one (a pinned
    // row's display document) builds it.
    const { plain, stale } = staleRocker(live());
    const hook = renderHook(() => {
      useAssembleWorkspace(true, workspaceApp(stale));
      return useAssemblyView(plain);
    });
    act(() => {
      assemblyRuntime.setOverride('crank', [40], 0);
    });
    expect(getAssemblyRuntime().loopNotice).toBeNull();
    // The whole loop moved, not the crank alone.
    expect(getAssemblyRuntime().editOverrides.has('tie')).toBe(true);
    expectNear(couplerTip(view(plain), grashof[1]), oracle(grashof, 40, 1));
    hook.unmount();
  });

  it('does not play a loop joint on its own from the row or the shortcut', () => {
    const { live } = fourBarDocument(grashof, 30, 1);
    const document = live();
    const statuses: string[] = [];
    const app = {
      document,
      execute: () => true,
      onStatus: (message: string) => statuses.push(message)
    };
    expect(toggleJointPlayback(app, 'crank')).toBe(false);
    expect(getAssemblyRuntime().playback).toBeNull();
    expect(statuses).toEqual([
      'A joint of a closed loop is moved by hand for now.'
    ]);
  });
});

describe('motion studies of loops in Assemble (AS09 slice 4)', () => {
  const grashof = [20, 70, 50, 60] as const;
  const triple = [40, 30, 45, 60] as const;

  /** The study keying the crank: [time, value] pairs. */
  function crankStudy(keys: [number, number][]): AssemblyMotionStudy {
    return {
      id: 'study',
      name: 'Crank',
      durationS: 2,
      playback: 'ping-pong',
      tracks: [
        {
          jointId: 'crank',
          dof: 0,
          keys: keys.map(([t, value]) => ({ t, value, easing: 'linear' }))
        }
      ]
    };
  }

  function withStudy(document: ProjectDocument, study: AssemblyMotionStudy) {
    const set = document.assembly;
    if (!set) throw new Error('no assembly');
    return { ...document, assembly: { ...set, studies: [study] } };
  }

  it('plays, scrubs and reverses a study of the crank closed, the same pose at the same time', () => {
    const { live } = fourBarDocument(grashof, 0, 1);
    const document = withStudy(
      live(),
      crankStudy([
        [0, 0],
        [2, 540]
      ])
    );
    const set = document.assembly;
    const study = set?.studies[0];
    if (!set || !study) throw new Error('no study');
    attach(() => document);
    // Playback after skipped frames, and on the way back of a ping-pong.
    const startedAtMs = 1000;
    for (const [elapsedS, t] of [
      [0.37, 0.37],
      [1.5, 1.5],
      [3.25, 0.75]
    ] as const) {
      const frame = playbackFrame(
        set,
        {
          kind: 'study',
          studyId: 'study',
          speed: 1,
          fromS: 0,
          startedAtMs
        },
        startedAtMs + elapsedS * 1000
      );
      if (!frame) throw new Error('no frame');
      expect(frame.studyTimeS).toBeCloseTo(t, 9);
      expect(frame.notice).toBeNull();
      // A scrub to the same time shows the same pose.
      expect(frame.overrides).toEqual(loopStudyPose(set, study, t).overrides);
      assemblyRuntime.setOverrides(frame.overrides, frame.drivers);
      const model = view(document);
      expectClosedView(model);
      expectNear(
        couplerTip(model, grashof[1]),
        oracle(grashof, (540 * t) / 2, 1)
      );
    }
  });

  it('starts a new study with one track per loop the solver drives, and plays it closed', () => {
    const { live } = fourBarDocument(grashof, 40, 1);
    const document = live();
    const set = document.assembly;
    if (!set) throw new Error('no assembly');
    attach(() => document);
    const fresh = createDefaultStudy(
      set,
      'study',
      undefined,
      studyLoopBlocks(set)
    );
    expect(fresh.tracks.map((t) => t.jointId)).toEqual(['crank']);
    // A key typed on that track moves the loop closed.
    const keyed = setKeyAt(fresh, 0, 2, 60);
    if (!keyed) throw new Error('not keyed');
    const pose = loopStudyPose(set, keyed, 2);
    expect(pose.notice).toBeNull();
    assemblyRuntime.setOverrides(pose.overrides, pose.drivers);
    expectClosedView(view(document));
    expectNear(couplerTip(view(document), grashof[1]), oracle(grashof, 60, 1));
    // A loop the solver does not drive (a tilted rocker axis) keeps a track
    // per joint, as before loops were solved.
    const tilt = Math.sin(5 * DEG);
    const spatial = {
      ...set,
      joints: set.joints.map((j) =>
        j.id === 'rocker'
          ? {
              ...j,
              parent: {
                ...j.parent,
                frame: {
                  ...j.parent.frame,
                  zAxis: v(0, tilt, Math.sqrt(1 - tilt * tilt))
                }
              }
            }
          : j
      )
    };
    expect(
      createDefaultStudy(spatial, 'study', undefined, studyLoopBlocks(spatial))
        .tracks.length
    ).toBe(4);
  });

  it('re-solves a paused study when a limit changes under it', () => {
    const { manager, live } = fourBarDocument(grashof, 40, 1);
    manager.execute(
      commandFactories.setAssemblyStudy({
        study: crankStudy([
          [0, 40],
          [2, 100]
        ])
      })
    );
    const document = () => live();
    attach(document);
    assemblyRuntime.setActive(true);
    assemblyRuntime.selectStudy('study');
    assemblyRuntime.setStudyTime(2);
    const element = () =>
      createElement(MotionStudyTimeline, {
        assembly: document().assembly,
        execute: () => true
      });
    const timeline = render(element());
    expectClosedView(view(document()));
    // The rocker's new limit stops the loop short of the study's end.
    const rocker = document().assembly?.joints.find((j) => j.id === 'rocker');
    const shown = getAssemblyRuntime().editOverrides.get('rocker')?.[0] ?? NaN;
    const saved = rocker?.values[0] ?? NaN;
    const max = (saved + shown) / 2;
    manager.execute(
      commandFactories.updateAssemblyJoint({
        jointId: 'rocker',
        limits: [{ min: Math.min(saved, max) - 90, max: Math.max(saved, max) }]
      })
    );
    act(() => timeline.rerender(element()));
    expect(getAssemblyRuntime().loopNotice?.message).toMatch(/stops at/);
    expectClosedView(view(document()));
    timeline.unmount();
  });

  it('reads the crank where its loop holds it, not at a limit it never reaches (#2155)', () => {
    const { manager, live } = fourBarDocument(triple, 0, 1);
    manager.execute(
      commandFactories.setAssemblyStudy({
        study: crankStudy([
          [0, 0],
          [1, 120]
        ])
      })
    );
    // Keyed to 120°, then the crank's maximum set to 110°: past the reach.
    manager.execute(
      commandFactories.updateAssemblyJoint({
        jointId: 'crank',
        limits: [{ min: -180, max: 110 }]
      })
    );
    const document = () => live();
    attach(document);
    assemblyRuntime.setActive(true);
    assemblyRuntime.selectStudy('study');
    assemblyRuntime.setStudyTime(1);
    const timeline = render(
      createElement(MotionStudyTimeline, {
        assembly: document().assembly,
        execute: () => true
      })
    );
    const set = document().assembly;
    const study = set?.studies[0];
    if (!set || !study) throw new Error('no study');
    // The parts stop where the loop does, well short of the maximum.
    const held = loopStudyPose(set, study, 1).overrides.get('crank')?.[0];
    if (held === undefined) throw new Error('no crank');
    expect(held).toBeLessThan(109);
    expect(getAssemblyRuntime().overrides.get('crank')?.[0]).toBe(held);
    const readout = screen
      .getByRole('group', { name: 'Track crank' })
      .querySelector('.motion-track-value');
    expect(readout?.textContent).toBe(
      `${formatDofValue(held, 'deg')} held, requested 120°`
    );
    timeline.unmount();
  });

  /**
   * #3190: the four-bar keyed 0 → 120° with the crank's maximum at 110°,
   * paused at 1.00 s with the crank's panel open, while the viewport draws
   * the rocker stale (or `built`), as the workspace wires it. `build` and
   * `unbuild` draw it built and stale.
   */
  function pausedPastReach(built = false) {
    const { manager, live } = fourBarDocument(triple, 0, 1);
    manager.execute(
      commandFactories.setAssemblyStudy({
        study: crankStudy([
          [0, 0],
          [1, 120]
        ])
      })
    );
    manager.execute(
      commandFactories.updateAssemblyJoint({
        jointId: 'crank',
        limits: [{ min: -180, max: 110 }]
      })
    );
    const { plain, stale } = staleRocker(live());
    function Workspace({
      drawn,
      panel = true
    }: {
      drawn: ProjectDocument;
      panel?: boolean;
    }) {
      useAssembleWorkspace(true, workspaceApp(stale));
      const model = useAssemblyView(drawn);
      const crank = model?.set.joints.find((j) => j.id === 'crank');
      return panel && model && crank
        ? createElement(JointDetails, {
            document: drawn,
            execute: () => true,
            onStatus: () => {},
            model,
            joint: crank
          })
        : null;
    }
    const workspace = render(
      createElement(Workspace, { drawn: built ? plain : stale })
    );
    // Opening Assemble resets the runtime: the study is opened after.
    act(() => {
      assemblyRuntime.selectStudy('study');
      assemblyRuntime.setStudyTime(1);
    });
    const keyed: AssemblyMotionStudy[] = [];
    const timeline = render(
      createElement(MotionStudyTimeline, {
        assembly: plain.assembly,
        execute: (command) => {
          keyed.push((command.payload as { study: AssemblyMotionStudy }).study);
          return true;
        }
      })
    );
    const set = plain.assembly;
    const study = set?.studies[0];
    if (!set || !study) throw new Error('no study');
    /** The crank where the loop, solved with what is drawn, stops it. */
    const reach = () => {
      const crank = loopStudyPose(set, study, 1).overrides.get('crank')?.[0];
      if (crank === undefined) throw new Error('no crank');
      return crank;
    };
    return {
      plain,
      reach,
      keyed,
      build: () =>
        act(() =>
          workspace.rerender(createElement(Workspace, { drawn: plain }))
        ),
      unbuild: () =>
        act(() =>
          workspace.rerender(createElement(Workspace, { drawn: stale }))
        ),
      /** The joint is deselected (a click on empty canvas): built. */
      closePanel: () =>
        act(() =>
          workspace.rerender(
            createElement(Workspace, { drawn: plain, panel: false })
          )
        ),
      unmount: () => {
        timeline.unmount();
        workspace.unmount();
      }
    };
  }

  it('re-solves a paused study when a part of its loop builds (#3190)', () => {
    const paused = pausedPastReach();
    // The rocker is stale: the loop is not solved, so the parts show the
    // keys' 120°, which the crank's maximum stops at 110°.
    expect(crankShown()).toBe(120);
    // The rocker builds (a rebuild, a pinned row) without a scrub: the loop
    // closes at its reach, well short of the maximum, and the parts show it.
    paused.build();
    const reach = paused.reach();
    expect(reach).toBeLessThan(109);
    expect(crankShown()).toBe(reach);
    expect(getAssemblyRuntime().loopNotice?.message).toMatch(/stops at/);
    expectClosedView(view(paused.plain));
    // A move then keys the loop on its one motion, the crank: the loop
    // the study drives now includes the built rocker.
    act(() => {
      assemblyRuntime.setOverride('crank', [50], 0);
      assemblyRuntime.commitOverrides();
    });
    expect(paused.keyed.at(-1)?.tracks.map((t) => t.jointId)).toEqual([
      'crank'
    ]);
    expect(paused.keyed.at(-1)?.tracks[0]?.keys.at(-1)?.value).toBe(
      crankShown()
    );
    paused.unmount();
  });

  it('keeps a drag over a paused study when a part of its loop builds, and re-solves once it is cancelled (#3190)', () => {
    const paused = pausedPastReach();
    const shown = getAssemblyRuntime().editOverrides;
    // The crank is dragged and not yet released.
    act(() => {
      assemblyRuntime.setOverride('crank', [50], 0);
    });
    const edit = getAssemblyRuntime().editOverrides;
    expect(edit.get('crank')).toEqual([50]);
    paused.build();
    expect(getAssemblyRuntime().editOverrides).toBe(edit);
    // Escape puts back the values from before the drag: the study's pose,
    // solved without the rocker. It is solved again with it.
    act(() => assemblyRuntime.setOverrides(shown));
    expect(crankShown()).toBe(paused.reach());
    paused.unmount();
  });

  it('re-solves once a drag that paused a playing study is cancelled after a part of its loop builds (#3190)', () => {
    const paused = pausedPastReach();
    const set = paused.plain.assembly;
    const study = set?.studies[0];
    if (!set || !study) throw new Error('no study');
    act(() => assemblyRuntime.startStudy('study', 1, 1));
    // A drag pauses it where it shows (#2985), solved without the rocker,
    // and moves the crank over that pose.
    const pose = loopStudyPose(set, study, 1);
    act(() => {
      assemblyRuntime.pauseStudyForEdit(pose.overrides, pose.drivers);
      assemblyRuntime.setOverride('crank', [50], 0);
    });
    const edit = getAssemblyRuntime().editOverrides;
    paused.build();
    expect(getAssemblyRuntime().editOverrides).toBe(edit);
    // Escape puts that pose back: it is solved again with the rocker.
    act(() => assemblyRuntime.setOverrides(pose.overrides, pose.drivers));
    expect(crankShown()).toBe(paused.reach());
    paused.unmount();
  });

  it('keeps a value typed over a paused study when a part of its loop stops building (#3190)', () => {
    const paused = pausedPastReach(true);
    const closed = paused.reach();
    expect(crankShown()).toBe(closed);
    const field = screen.getByRole<HTMLInputElement>('textbox', {
      name: dofLabel('revolute', 0)
    });
    // Focus in the field holds the pose until it leaves.
    act(() => field.focus());
    paused.unbuild();
    expect(crankShown()).toBe(closed);
    act(() => field.blur());
    expect(crankShown()).toBe(120);
    paused.build();
    expect(crankShown()).toBe(closed);
    // The rocker goes stale (a failed rebuild) while 90 is typed and not
    // yet committed: the typed value stays, and so does the pose under it.
    act(() => field.focus());
    fireEvent.change(field, { target: { value: '90' } });
    paused.unbuild();
    expect(field.value).toBe('90');
    expect(crankShown()).toBe(closed);
    // Committed, it keys at the playhead.
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(paused.keyed.at(-1)?.tracks[0]?.keys.at(-1)?.value).toBe(90);
    paused.unmount();
  });

  it('re-solves a paused study held by a focused field once that field goes without a focusout (#3190)', async () => {
    const paused = pausedPastReach();
    const field = screen.getByRole<HTMLInputElement>('textbox', {
      name: dofLabel('revolute', 0)
    });
    act(() => field.focus());
    paused.build();
    expect(crankShown()).toBe(120);
    // The panel closes with focus still in its field, and no focusout
    // reaches the document.
    const swallow = (event: Event) => event.stopPropagation();
    document.addEventListener('focusout', swallow, true);
    try {
      paused.closePanel();
    } finally {
      document.removeEventListener('focusout', swallow, true);
    }
    expect(field.isConnected).toBe(false);
    await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
    expect(crankShown()).toBe(paused.reach());
    paused.unmount();
  });

  it('keeps a preview over a paused study when a part of its loop builds (#3190)', () => {
    const paused = pausedPastReach();
    // The player previews over the study's pose (AS06).
    let previewId = 0;
    act(() => {
      previewId = assemblyRuntime.startPreview();
    });
    paused.build();
    expect(getAssemblyRuntime().previewId).toBe(previewId);
    // Once it ends, the pose under it is solved with the rocker.
    act(() => assemblyRuntime.endPreview(previewId));
    expect(crankShown()).toBe(paused.reach());
    paused.unmount();
  });

  it('keys a value typed once a part of its loop builds under a paused study (#3190)', () => {
    const paused = pausedPastReach();
    paused.build();
    // The pose is solved with the rocker, so its loop closes and a value
    // typed for the crank keys at the playhead.
    const field = screen.getByRole<HTMLInputElement>('textbox', {
      name: dofLabel('revolute', 0)
    });
    expect(Number(field.value)).toBeCloseTo(paused.reach(), 2);
    fireEvent.change(field, { target: { value: '90' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(paused.keyed.at(-1)?.tracks[0]?.keys.at(-1)?.value).toBe(90);
    paused.unmount();
  });

  it('keys an independent motion of a joint coupled to a loop', () => {
    const { live } = fourBarDocument(grashof, 40, 1);
    const plain = live().assembly;
    if (!plain) throw new Error('no assembly');
    // A shaft beside the four-bar: its turn geared to the crank, its slide free.
    const set = {
      ...plain,
      components: [
        ...plain.components,
        {
          ...(plain.components[1] as (typeof plain.components)[number]),
          id: 'shaft',
          name: 'Shaft',
          grounded: false
        }
      ],
      joints: [
        ...plain.joints,
        {
          id: 'shaft',
          name: 'shaft',
          kind: 'cylindrical' as const,
          parent: { componentId: 'ground', frame: frame(v(-50, 0)) },
          child: { componentId: 'shaft', frame: frame(v(0, 0)) },
          values: [10, 0],
          limits: [null, null]
        }
      ],
      couplings: [
        {
          id: 'gear',
          name: 'Gear',
          driver: { jointId: 'crank', dof: 0 },
          driven: { jointId: 'shaft', dof: 0 },
          ratio: 1,
          offset: -30
        }
      ],
      studies: []
    };
    const blocks = studyLoopBlocks(set);
    expect(blocks[0]?.followerMotions).toEqual([{ jointId: 'shaft', dof: 0 }]);
    const study = crankStudy([
      [0, 40],
      [2, 40]
    ]);
    // The slide moved alone; the shaft's turn comes along as shown.
    const values = {
      crank: [40],
      coupler: [...(set.joints[1]?.values ?? [])],
      rocker: [...(set.joints[2]?.values ?? [])],
      tie: [...(set.joints[3]?.values ?? [])],
      shaft: [10, 5]
    };
    const looped = loopKeyPose(
      set,
      study,
      1,
      values,
      [{ jointId: 'shaft', dof: 1 }],
      blocks
    );
    if ('refusal' in looped) throw new Error(looped.refusal);
    expect(looped.values).toEqual({ shaft: [10, 5] });
    const keyed = keyPoseAt(set, study, 1, looped.values, looped.drivers);
    expect(
      keyed.study?.tracks.map((t) => [t.jointId, t.dof, t.keys.at(-1)?.value])
    ).toEqual([
      ['crank', 0, 40],
      ['shaft', 1, 5]
    ]);
  });

  it('drags the free slide of a shaft coupled to a loop with its turn where the study closes it (#2958 re-check)', () => {
    const { live } = fourBarDocument(grashof, 40, 1);
    const plain = live();
    const four = plain.assembly;
    if (!four) throw new Error('no assembly');
    const rockerAt = four.joints.find((j) => j.id === 'rocker')?.values[0];
    if (rockerAt === undefined) throw new Error('no rocker');
    // A shaft beside the four-bar: its turn leads a coupling to the rocker
    // (a group the study keys no motion of), its slide free. The study
    // turns the crank, and closure turns the rocker and so the shaft away
    // from its saved 10°.
    const study = crankStudy([
      [0, 40],
      [2, 80]
    ]);
    const document: ProjectDocument = {
      ...plain,
      assembly: {
        ...four,
        components: [
          ...four.components,
          {
            ...(four.components[1] as (typeof four.components)[number]),
            id: 'shaft',
            name: 'Shaft',
            grounded: false
          }
        ],
        joints: [
          ...four.joints,
          {
            id: 'shaft',
            name: 'Shaft',
            kind: 'cylindrical' as const,
            parent: { componentId: 'ground', frame: frame(v(-50, 0)) },
            child: { componentId: 'shaft', frame: frame(v(0, 0)) },
            values: [10, 0],
            limits: [null, null]
          }
        ],
        couplings: [
          {
            id: 'gear',
            name: 'Gear',
            driver: { jointId: 'shaft', dof: 0 },
            driven: { jointId: 'rocker', dof: 0 },
            ratio: 1,
            offset: rockerAt - 10
          }
        ],
        studies: [study]
      }
    };
    const set = document.assembly as NonNullable<ProjectDocument['assembly']>;
    attach(() => document);
    showAssemblyDocument(document);
    const pose = loopStudyPose(set, study, 1);
    act(() => {
      assemblyRuntime.setActive(true);
      assemblyRuntime.selectStudy('study');
      assemblyRuntime.setStudyTime(1);
      assemblyRuntime.setOverrides(pose.overrides, pose.drivers);
    });
    const shown = view(document);
    expectClosedView(shown);
    const turn = shown.solution.values.get('shaft')?.[0];
    const rocker = shown.solution.values.get('rocker')?.[0];
    if (turn === undefined || rocker === undefined) throw new Error('no pose');
    expect(Math.abs(turn - 10)).toBeGreaterThan(1);
    const joint = shown.set.joints.find((j) => j.id === 'shaft');
    if (!joint) throw new Error('no shaft');
    render(
      createElement(JointDetails, {
        document,
        execute: () => true,
        onStatus: () => {},
        model: shown,
        joint
      })
    );
    fireEvent.change(screen.getByRole('slider', { name: 'Distance slider' }), {
      target: { value: '5' }
    });
    // Mid-gesture the loop stays closed: the turn stays where the study
    // closes it, not at the saved 10° that the rocker would then follow.
    const dragged = view(document);
    expect(dragged.solution.values.get('shaft')?.[0]).toBeCloseTo(turn, 6);
    expect(dragged.solution.values.get('shaft')?.[1]).toBe(5);
    expect(dragged.solution.values.get('rocker')?.[0]).toBeCloseTo(rocker, 6);
    expectClosedView(dragged);
  });

  it('keys the turn of a shaft coupled to a loop on both its motions (re-check)', () => {
    const { live } = fourBarDocument(grashof, 40, 1);
    const plain = live().assembly;
    if (!plain) throw new Error('no assembly');
    const rockerAt = plain.joints.find((j) => j.id === 'rocker')?.values[0];
    if (rockerAt === undefined) throw new Error('no rocker');
    // A shaft beside the four-bar: its turn geared to the crank and its
    // slide to the rocker, two coupling groups of one loop.
    const set = {
      ...plain,
      components: [
        ...plain.components,
        {
          ...(plain.components[1] as (typeof plain.components)[number]),
          id: 'shaft',
          name: 'Shaft',
          grounded: false
        }
      ],
      joints: [
        ...plain.joints,
        {
          id: 'shaft',
          name: 'shaft',
          kind: 'cylindrical' as const,
          parent: { componentId: 'ground', frame: frame(v(-50, 0)) },
          child: { componentId: 'shaft', frame: frame(v(0, 0)) },
          values: [10, rockerAt / 10],
          limits: [null, null]
        }
      ],
      couplings: [
        {
          id: 'gear',
          name: 'Gear',
          driver: { jointId: 'crank', dof: 0 },
          driven: { jointId: 'shaft', dof: 0 },
          ratio: 1,
          offset: -30
        },
        {
          id: 'screw',
          name: 'Screw',
          driver: { jointId: 'rocker', dof: 0 },
          driven: { jointId: 'shaft', dof: 1 },
          ratio: 0.1,
          offset: 0
        }
      ],
      studies: []
    };
    const blocks = studyLoopBlocks(set);
    expect(blocks[0]?.followerMotions).toEqual([
      { jointId: 'shaft', dof: 0 },
      { jointId: 'shaft', dof: 1 }
    ]);
    const study: AssemblyMotionStudy = {
      id: 'study',
      name: 'Shaft',
      durationS: 2,
      playback: 'ping-pong',
      tracks: [
        {
          jointId: 'shaft',
          dof: 0,
          keys: [{ t: 0, value: 10, easing: 'linear' }]
        }
      ]
    };
    // The shaft's turn moved from 10° to 30°: the crank to 60°, and the
    // rocker, so the slide, with it.
    const solved = solveAssemblyLoops(set, {
      driver: { jointId: 'shaft', dof: 0, value: 30 },
      millimetresPerUnit: 1
    });
    if (!solved.ok) throw new Error(solved.diagnostic.message);
    const values = Object.fromEntries(
      [...solved.values].map(([id, list]) => [id, [...list]])
    );
    expect(values.shaft?.[1]).not.toBeCloseTo(rockerAt / 10, 3);
    const looped = loopKeyPose(
      set,
      study,
      1,
      values,
      [{ jointId: 'shaft', dof: 0 }],
      blocks
    );
    if ('refusal' in looped) throw new Error(looped.refusal);
    // The slide gets back what the study holds; only the turn is keyed.
    expect(Object.keys(looped.values)).toEqual(['shaft']);
    expect(looped.values.shaft?.[0]).toBeCloseTo(30, 9);
    expect(looped.values.shaft?.[1]).toBe(rockerAt / 10);
    const keyed = keyPoseAt(set, study, 1, looped.values, looped.drivers);
    expect(keyed.study?.tracks.map((t) => [t.jointId, t.dof])).toEqual([
      ['shaft', 0]
    ]);
    expect(keyed.study?.tracks[0]?.keys.at(-1)?.value).toBeCloseTo(30, 9);
  });

  it('holds a study’s loop at its stop and says so, and refuses to export it', async () => {
    const { live } = fourBarDocument(triple, 0, 1);
    const document = withStudy(
      live(),
      crankStudy([
        [0, 0],
        [1, 120]
      ])
    );
    const set = document.assembly;
    const study = set?.studies[0];
    if (!set || !study) throw new Error('no study');
    attach(() => document);
    const frame = playbackFrame(
      set,
      { kind: 'study', studyId: 'study', speed: 1, fromS: 0, startedAtMs: 0 },
      1500
    );
    if (!frame) throw new Error('no frame');
    expect(frame.notice?.message).toMatch(/^The loop stops at \d+\.\d\d s: /);
    assemblyRuntime.setOverrides(
      frame.overrides,
      frame.drivers,
      [],
      frame.notice ?? null
    );
    expect(getAssemblyRuntime().loopNotice?.code).toBe('loop:singular');
    expectClosedView(view(document));
    // Closing the study drops the held pose and its notice together.
    assemblyRuntime.stop();
    expect(getAssemblyRuntime().loopNotice).toBeNull();
    assemblyRuntime.setOverrides(
      frame.overrides,
      frame.drivers,
      [],
      frame.notice ?? null
    );
    // An export never shows the held or the open pose: it is refused.
    const source = {
      maxSide: 4096,
      viewSize: () => ({ width: 64, height: 64 }),
      motionView: () => ({
        bodyByComponent: new Map([['crank', 'body' as BodyId]]),
        capture: () => ({ rgba: new Uint8ClampedArray(64 * 64 * 4) })
      })
    } as unknown as Parameters<typeof encodeStudy>[2];
    await expect(
      encodeStudy(
        set,
        crankStudy([
          [0, 120],
          [1, 0]
        ]),
        source,
        { format: 'gif', size: 'viewport', fps: 10 },
        new AbortController().signal,
        () => {}
      )
    ).rejects.toThrow(/can’t be exported: The loop stops at/);
    // A stop past the last frame (0.99 s, frames at 1/15 s) is refused too.
    await expect(
      encodeStudy(
        set,
        {
          ...crankStudy([
            [0, 0],
            [1, 96]
          ]),
          durationS: 1
        },
        source,
        { format: 'gif', size: 'viewport', fps: 15 },
        new AbortController().signal,
        () => {}
      )
    ).rejects.toThrow(/can’t be exported: The loop stops at/);
  });
});

/**
 * AS09 slice 3: the one-stage scissor lift (two closures in one block)
 * driven from Assemble. Links of length L cross at their midpoints; the
 * base slide sets the span s and the lift height is √(L² − s²). Lengths mm.
 */
describe('driving a scissor lift from Assemble (AS09 slice 3)', () => {
  const L = 100;
  const slideFrame = (origin: Vector3): AssemblyFrame => ({
    origin,
    zAxis: v(1, 0, 0),
    xAxis: v(0, 1, 0)
  });

  function scissorDocument(phiDeg: number) {
    const s = L * Math.cos(phiDeg * DEG);
    const manager = new CommandManager(
      createProjectDocument('Scissor lift', toUserId('user_loop'))
    );
    const ids = ['base', 'linkA', 'slideBase', 'linkB', 'top', 'slideTop'];
    for (const name of ids)
      manager.execute(
        commandFactories.addPrimitive({
          name,
          primitiveKind: 'box',
          dimensions: { width: 2, height: 2, depth: 2 }
        })
      );
    const bodies = manager.document.bodyOrder;
    manager.execute(
      commandFactories.addAssemblyComponents({
        components: ids.map((id, i) => ({
          componentId: id,
          name: id,
          bodyId: bodies[i] as BodyId,
          grounded: id === 'base'
        }))
      })
    );
    const joint = (
      id: string,
      kind: 'revolute' | 'slider',
      parent: [string, AssemblyFrame],
      child: [string, AssemblyFrame],
      value: number
    ): AssemblyJoint => ({
      id,
      name: id,
      kind,
      parent: { componentId: parent[0], frame: parent[1] },
      child: { componentId: child[0], frame: child[1] },
      values: [value],
      limits: [null]
    });
    for (const j of [
      joint(
        'pinA',
        'revolute',
        ['base', frame(v(0, 0))],
        ['linkA', frame(v(0, 0))],
        phiDeg
      ),
      joint(
        'slideB',
        'slider',
        ['base', slideFrame(v(0, 0))],
        ['slideBase', slideFrame(v(0, 0))],
        s
      ),
      joint(
        'footB',
        'revolute',
        ['slideBase', frame(v(0, 0))],
        ['linkB', frame(v(0, 0))],
        180 - phiDeg
      ),
      joint(
        'center',
        'revolute',
        ['linkA', frame(v(L / 2, 0))],
        ['linkB', frame(v(L / 2, 0))],
        180 - 2 * phiDeg
      ),
      joint(
        'pinTop',
        'revolute',
        ['linkB', frame(v(L, 0))],
        ['top', frame(v(0, 0))],
        phiDeg - 180
      ),
      joint(
        'slideT',
        'slider',
        ['top', slideFrame(v(0, 0))],
        ['slideTop', slideFrame(v(0, 0))],
        s
      ),
      joint(
        'footA',
        'revolute',
        ['linkA', frame(v(L, 0))],
        ['slideTop', frame(v(0, 0))],
        -phiDeg
      )
    ])
      manager.execute(commandFactories.addAssemblyJoint({ joint: j }));
    const live = () =>
      withLiveBodies(
        manager.document,
        Object.fromEntries(bodies.map((id, i) => [id, ids[i] as string]))
      );
    return { manager, live };
  }

  function lift(model: ReturnType<typeof view>) {
    const pose = (id: string) =>
      model.solution.poses.get(id) as NonNullable<
        ReturnType<typeof model.solution.poses.get>
      >;
    const Q0 = transformPoint(pose('top'), v(0, 0));
    const R0 = transformPoint(pose('slideBase'), v(0, 0));
    return { h: Q0.y, s: R0.x };
  }

  it('lifts as one block from the base slide and commits as one undo step', () => {
    const { manager, live } = scissorDocument(20);
    const before = structuredClone(manager.document.assembly?.joints);
    attach(() => live(), manager);
    const document = live();
    const model = view(document);
    expect([...model.loops.solved].sort()).toEqual(['center', 'footA']);
    // The base slide's axis is fixed; the follower foot rides the slide.
    const set = model.set;
    expect(loopDragAnchored(set, 'slideB', 'base', model.loops)).toBe(true);
    expect(loopDragAnchored(set, 'footB', 'slideBase', model.loops)).toBe(
      false
    );
    for (let s = 90; s >= 30; s -= 2) {
      assemblyRuntime.setOverride('slideB', [s], 0);
      expect(getAssemblyRuntime().loopNotice).toBeNull();
      const shown = view(live());
      expect([...shown.loops.solved].sort()).toEqual(['center', 'footA']);
      const { h, s: span } = lift(shown);
      expect(Math.abs(span - s)).toBeLessThanOrEqual(ORACLE_MM);
      expect(Math.abs(h - Math.sqrt(L * L - s * s))).toBeLessThanOrEqual(
        ORACLE_MM
      );
      // Both slides agree.
      expect(
        Math.abs(
          (getAssemblyRuntime().editOverrides.get('slideT')?.[0] ?? NaN) - s
        )
      ).toBeLessThanOrEqual(ORACLE_MM);
    }
    // Every joint of the lift is in the edit layer, saved in one step.
    expect([...getAssemblyRuntime().editOverrides.keys()].sort()).toEqual([
      'center',
      'footA',
      'footB',
      'pinA',
      'pinTop',
      'slideB',
      'slideT'
    ]);
    assemblyRuntime.commitOverrides();
    const reopened = JSON.parse(JSON.stringify(live())) as ProjectDocument;
    assemblyRuntime.reset();
    const saved = view(reopened);
    expect([...saved.loops.solved].sort()).toEqual(['center', 'footA']);
    expect(
      Math.abs(lift(saved).h - Math.sqrt(L * L - 30 * 30))
    ).toBeLessThanOrEqual(ORACLE_MM);
    manager.undo();
    expect(manager.document.assembly?.joints.map((j) => j.values)).toEqual(
      before?.map((j) => j.values)
    );
  });

  it('holds the lift short of flat when the slide is pushed past reach', () => {
    const { live } = scissorDocument(30);
    const document = live();
    attach(() => document);
    for (const s of [90, 96, 99, 104, 110])
      assemblyRuntime.setOverride('slideB', [s], 0);
    expect(getAssemblyRuntime().loopNotice?.code).toBe('loop:singular');
    const { h, s } = lift(view(document));
    expect(h).toBeGreaterThan(0);
    expect(s).toBeLessThan(L);
    expect(Math.abs(h - Math.sqrt(L * L - s * s))).toBeLessThanOrEqual(
      ORACLE_MM
    );
    // A typed span past reach changes nothing.
    assemblyRuntime.clearOverrides();
    expect(assemblyRuntime.setOverride('slideB', [120], 0, 'typed')).toBe(
      false
    );
    expect(getAssemblyRuntime().editOverrides.size).toBe(0);
  });
});

describe('locked, dependent and over-constrained loops in Assemble (AS09 slice 3)', () => {
  /** Revolute joints on grounded `parts[0]`, built through the commands. */
  function linkageDocument(
    parts: string[],
    joints: [string, [string, Vector3], [string, Vector3], number][],
    limits: Record<string, { min: number; max: number }> = {}
  ) {
    const manager = new CommandManager(
      createProjectDocument('Linkage', toUserId('user_loop'))
    );
    for (const name of parts)
      manager.execute(
        commandFactories.addPrimitive({
          name,
          primitiveKind: 'box',
          dimensions: { width: 2, height: 2, depth: 2 }
        })
      );
    const bodies = manager.document.bodyOrder;
    manager.execute(
      commandFactories.addAssemblyComponents({
        components: parts.map((id, i) => ({
          componentId: id,
          name: id,
          bodyId: bodies[i] as BodyId,
          grounded: i === 0
        }))
      })
    );
    for (const [id, parent, child, value] of joints)
      manager.execute(
        commandFactories.addAssemblyJoint({
          joint: {
            id,
            name: id,
            kind: 'revolute',
            parent: { componentId: parent[0], frame: frame(parent[1]) },
            child: { componentId: child[0], frame: frame(child[1]) },
            values: [value],
            limits: [limits[id] ?? null]
          }
        })
      );
    const live = () =>
      withLiveBodies(
        manager.document,
        Object.fromEntries(bodies.map((id, i) => [id, parts[i] as string]))
      );
    return { manager, live };
  }

  function panel(document: ProjectDocument, jointId: string) {
    const model = view(document);
    const joint = model.set.joints.find((j) => j.id === jointId);
    if (!joint) throw new Error(`no ${jointId}`);
    return render(
      createElement(JointDetails, {
        document,
        execute: () => true,
        onStatus: () => {},
        model,
        joint
      })
    );
  }

  it('shows a closed triangle as solved and locked, its inputs disabled', () => {
    const { live } = linkageDocument(
      ['ground', 'a', 'b'],
      [
        ['ga', ['ground', v(0, 0)], ['a', v(0, 0)], 60],
        ['ab', ['a', v(30, 0)], ['b', v(0, 0)], -120],
        ['bg', ['b', v(30, 0)], ['ground', v(30, 0)], 60]
      ]
    );
    attach(() => live());
    const document = live();
    const model = view(document);
    expect(model.loops.solved.has('bg')).toBe(true);
    expect(model.loops.blocks[0]?.mobility).toBe(0);
    for (const id of ['ga', 'ab', 'bg'])
      expect(loopJointNote(model.loops, id)?.kind).toBe('locked');
    const label = dofLabel('revolute', 0);
    for (const id of ['ga', 'bg']) {
      const shown = panel(document, id);
      expect(screen.getByText(/Locked: this loop closes/)).toBeTruthy();
      expect(screen.queryByText(/setting it moves the whole loop/)).toBeNull();
      expect(screen.getByRole('textbox', { name: label })).toHaveProperty(
        'disabled',
        true
      );
      expect(
        screen.getByRole('slider', { name: `${label} slider` })
      ).toHaveProperty('disabled', true);
      shown.unmount();
    }
    // A drive is refused as locked and changes nothing.
    expect(assemblyRuntime.setOverride('ga', [70], 0, 'typed')).toBe(false);
    expect(getAssemblyRuntime().loopNotice?.code).toBe('loop:locked');
    expect(getAssemblyRuntime().editOverrides.size).toBe(0);
  });

  /** Three 40 mm cranks at x = 0, 30, 60 under one bar, all at θ. */
  const parallelogram = (theta: number) =>
    linkageDocument(
      ['ground', 'c1', 'c2', 'c3', 'bar'],
      [
        ['p1', ['ground', v(0, 0)], ['c1', v(0, 0)], theta],
        ['t1', ['c1', v(40, 0)], ['bar', v(0, 0)], -theta],
        ['p2', ['ground', v(30, 0)], ['c2', v(0, 0)], theta],
        ['t2', ['c2', v(40, 0)], ['bar', v(30, 0)], -theta],
        ['p3', ['ground', v(60, 0)], ['c3', v(0, 0)], theta],
        ['t3', ['c3', v(40, 0)], ['bar', v(60, 0)], -theta]
      ]
    );

  it('lists a double parallelogram as dependent, notes nothing, and still drives it', () => {
    const { manager, live } = parallelogram(60);
    attach(() => live(), manager);
    let document = live();
    const model = view(document);
    const block = model.loops.blocks[0];
    const closures = block?.closures ?? [];
    expect(closures).toHaveLength(2);
    // Slice 3 claims no redundancy: a dependent list, no diagnostic, no note.
    expect(block).not.toHaveProperty('redundant');
    expect(block?.dependent).toEqual(closures);
    expect(block?.diagnostic).toBeNull();
    for (const id of [...closures, 'p1'])
      expect(loopJointNote(model.loops, id)).toBeNull();
    const closing = closures[0] as string;
    const shown = panel(document, closing);
    expect(screen.queryByText(/redundant/i)).toBeNull();
    expect(
      screen.getByText('Closes a loop: setting it moves the whole loop.')
    ).toBeTruthy();
    shown.unmount();
    // The crank drives the bar; all six joints commit together.
    expect(assemblyRuntime.setOverride('p1', [80], 0, 'typed')).toBe(true);
    expect(getAssemblyRuntime().loopNotice).toBeNull();
    assemblyRuntime.commitOverrides();
    document = live();
    const after = view(document);
    for (const id of ['p1', 'p2', 'p3'])
      expect(
        Math.abs((after.solution.values.get(id)?.[0] ?? NaN) - 80)
      ).toBeLessThanOrEqual(1e-6);
    const bar = transformPoint(
      after.solution.poses.get('bar') as NonNullable<
        ReturnType<typeof after.solution.poses.get>
      >,
      v(0, 0)
    );
    expectNear(bar, v(40 * Math.cos(80 * DEG), 40 * Math.sin(80 * DEG)));
    for (const gap of assemblyLoopClosureGaps(
      after.set,
      after.solution.values,
      closures
    ).values()) {
      expect(gap.linear).toBeLessThanOrEqual(LOOP_CLOSURE_LINEAR_TOLERANCE_MM);
      expect(gap.angular).toBeLessThanOrEqual(
        LOOP_CLOSURE_ANGULAR_TOLERANCE_RAD
      );
    }
    expect(loopJointNote(after.loops, closing)).toBeNull();
  });

  it('names a rocker limit the loop would close past, and refuses a drive', () => {
    // Grashof 20/70/50/60 mm: the rocker never reaches 170°.
    const links = [20, 70, 50, 60] as const;
    let top = -Infinity;
    for (let theta = 0; theta < 360; theta += 0.25) {
      const P = oracle(links, theta, 1) as Vector3;
      top = Math.max(top, angle(v(P.x - 60, P.y)));
    }
    expect(top).toBeLessThan(160);
    const P = oracle(links, 30, 1) as Vector3;
    const A = v(20 * Math.cos(30 * DEG), 20 * Math.sin(30 * DEG));
    const coupler = angle(v(P.x - A.x, P.y - A.y));
    const rocker = angle(v(P.x - 60, P.y));
    const { live } = linkageDocument(
      ['ground', 'crank', 'coupler', 'rocker'],
      [
        ['crank', ['ground', v(0, 0)], ['crank', v(0, 0)], 30],
        ['coupler', ['crank', v(20, 0)], ['coupler', v(0, 0)], coupler - 30],
        ['rocker', ['ground', v(60, 0)], ['rocker', v(0, 0)], rocker],
        ['tie', ['coupler', v(70, 0)], ['rocker', v(50, 0)], rocker - coupler]
      ],
      { rocker: { min: 170, max: 175 } }
    );
    attach(() => live());
    const document = live();
    const model = view(document);
    expect(model.loops.solved.has('tie')).toBe(false);
    const note = loopJointNote(model.loops, 'crank');
    expect(note?.kind).toBe('open');
    expect(note?.message).toMatch(
      /does not close from its saved values\. Past the lower limit of rocker it would close nearby/
    );
    expect(model.loops.blocks[0]?.diagnostic?.bound).toEqual({
      jointId: 'rocker',
      dof: 0,
      side: 'min'
    });
    const shown = panel(document, 'crank');
    expect(screen.getByRole('status').textContent).toMatch(/limit of rocker/);
    shown.unmount();
    expect(assemblyRuntime.setOverride('crank', [45], 0, 'typed')).toBe(false);
    expect(getAssemblyRuntime().loopNotice?.code).toBe('loop:no-closure');
    expect(getAssemblyRuntime().editOverrides.size).toBe(0);
  });
});

describe('driving a loop from its closing joint (AS09 slice 3)', () => {
  // Strict Grashof, crank-rocker: the tie (coupler-rocker pin) angle γ
  // sets the diagonal |AD|² = b² + c² − 2bc cos γ = a² + d² − 2ad cos θ, so
  // on the upper branch θ = acos((a² + d² − b² − c² + 2bc cos γ) / 2ad).
  const links = [20, 70, 50, 60] as const;
  const [a, b, c, d] = links;
  const crankFor = (tieDeg: number) =>
    Math.acos(
      (a * a + d * d - b * b - c * c + 2 * b * c * Math.cos(tieDeg * DEG)) /
        (2 * a * d)
    ) / DEG;
  // The tie's extremes: the crank at 180° (|AD| = 80) and at 0° (|AD| = 40).
  const tieMax = Math.acos((b * b + c * c - (a + d) ** 2) / (2 * b * c)) / DEG;
  const tieMin = Math.acos((b * b + c * c - (d - a) ** 2) / (2 * b * c)) / DEG;
  const tieShown = () => getAssemblyRuntime().editOverrides.get('tie')?.[0];

  /**
   * The shown pose against the oracle: the diagonal from the crank and from
   * the tie agree to 1e-6 mm, and the coupler tip sits where the crank puts
   * it. Away from a fold (where dθ/dγ grows without bound) the crank also
   * matches θ(γ) to 1e-6°.
   */
  function expectAtTie(
    document: ProjectDocument,
    tieDeg: number,
    nearFold = false
  ) {
    const theta = crankShown() ?? NaN;
    const fromCrank = Math.sqrt(
      a * a + d * d - 2 * a * d * Math.cos(theta * DEG)
    );
    const fromTie = Math.sqrt(
      b * b + c * c - 2 * b * c * Math.cos(tieDeg * DEG)
    );
    expect(Math.abs(fromCrank - fromTie)).toBeLessThanOrEqual(1e-6);
    if (!nearFold)
      expect(Math.abs(theta - crankFor(tieDeg))).toBeLessThanOrEqual(1e-6);
    expectNear(couplerTip(view(document), b), oracle(links, theta, 1));
    expectClosedView(view(document));
  }

  it('drives the four-bar from its closing pin in the panel and commits it as one undo step', () => {
    const { manager, live } = fourBarDocument(links, 40, 1);
    const before = structuredClone(manager.document.assembly?.joints);
    attach(() => live(), manager);
    const document = live();
    const model = view(document);
    expect(model.loops.solved.has('tie')).toBe(true);
    const joint = model.set.joints.find((j) => j.id === 'tie');
    if (!joint) throw new Error('no tie');
    const shown = render(
      createElement(JointDetails, {
        document,
        execute: () => true,
        onStatus: () => {},
        model,
        joint
      })
    );
    expect(
      screen.getByText('Closes a loop: setting it moves the whole loop.')
    ).toBeTruthy();
    const label = dofLabel('revolute', 0);
    const slider = screen.getByRole('slider', { name: `${label} slider` });
    expect(slider).toHaveProperty('disabled', false);
    expect(screen.getByRole('textbox', { name: label })).toHaveProperty(
      'disabled',
      false
    );
    // The slider is a gesture: the whole loop follows the tie.
    fireEvent.change(slider, { target: { value: '60' } });
    shown.unmount();
    expect(getAssemblyRuntime().loopNotice).toBeNull();
    expect(tieShown()).toBeCloseTo(60, 9);
    expectAtTie(live(), 60);
    assemblyRuntime.commitOverrides();
    const saved = manager.document.assembly?.joints ?? [];
    for (const id of ['crank', 'coupler', 'rocker', 'tie'])
      expect(saved.find((j) => j.id === id)?.values).not.toEqual(
        before?.find((j) => j.id === id)?.values
      );
    expect(saved.find((j) => j.id === 'tie')?.values[0]).toBeCloseTo(60, 9);
    // Reopened from the file, the loop closes at the same pose.
    const reopened = JSON.parse(JSON.stringify(live())) as ProjectDocument;
    assemblyRuntime.reset();
    const again = view(reopened);
    expectClosedView(again);
    expectNear(couplerTip(again, b), oracle(links, crankFor(60), 1));
    manager.undo();
    expect(manager.document.assembly?.joints.map((j) => j.values)).toEqual(
      before?.map((j) => j.values)
    );
  });

  it('holds the last closed pose where the tie reaches its extreme, and recovers', () => {
    const { live } = fourBarDocument(links, 40, 1);
    const document = live();
    attach(() => document);
    const start = document.assembly?.joints.find((j) => j.id === 'tie')
      ?.values[0] as number;
    for (let tie = start + 4; tie <= tieMax + 6; tie += 4)
      assemblyRuntime.setOverride('tie', [tie], 0);
    expect(getAssemblyRuntime().loopNotice?.code).toBe('loop:singular');
    expect(getAssemblyRuntime().loopNotice?.joints).toContain('tie');
    const held = tieShown() as number;
    expect(held).toBeLessThanOrEqual(tieMax);
    expect(held).toBeGreaterThan(tieMax - 0.05);
    expectAtTie(document, held, true);
    // Back from the stop, on the same branch, sample by sample as a
    // gesture moves (near the extreme the crank turns fastest).
    for (let step = 1; step <= 5; step += 1) {
      assemblyRuntime.setOverride('tie', [held - 2 * step], 0);
      expect(getAssemblyRuntime().loopNotice).toBeNull();
    }
    expectAtTie(document, held - 10);
  });

  it('refuses a typed tie past its reach without changing anything', () => {
    const { live } = fourBarDocument(links, 40, 1);
    const document = live();
    const commits = attach(() => document);
    assemblyRuntime.setOverride('tie', [tieMin - 5], 0, 'typed');
    expect(getAssemblyRuntime().loopNotice?.code).toBe('loop:singular');
    expect(getAssemblyRuntime().editOverrides.size).toBe(0);
    assemblyRuntime.commitOverrides();
    expect(commits).toEqual([]);
    // A reachable typed value goes through in one request.
    assemblyRuntime.setOverride('tie', [75], 0, 'typed');
    expect(getAssemblyRuntime().loopNotice).toBeNull();
    expect(tieShown()).toBeCloseTo(75, 9);
    expectAtTie(document, 75);
  });

  it('leaves a running sweep and its pose alone when a typed tie is refused (#2876)', () => {
    const { manager } = fourBarDocument(links, 40, 1);
    // A wheel on the ground, outside the loop, is the joint that sweeps.
    manager.execute(
      commandFactories.addPrimitive({
        name: 'Wheel',
        primitiveKind: 'box',
        dimensions: { width: 2, height: 2, depth: 2 }
      })
    );
    const bodies = manager.document.bodyOrder;
    manager.execute(
      commandFactories.addAssemblyComponents({
        components: [
          {
            componentId: 'wheel',
            name: 'Wheel',
            bodyId: bodies[4] as BodyId,
            grounded: false
          }
        ]
      })
    );
    manager.execute(
      commandFactories.addAssemblyJoint({
        joint: {
          id: 'spin',
          name: 'spin',
          kind: 'revolute',
          parent: { componentId: 'ground', frame: frame(v(0, 100)) },
          child: { componentId: 'wheel', frame: frame(v(0, 0)) },
          values: [0],
          limits: [null]
        }
      })
    );
    const document = withLiveBodies(
      manager.document,
      Object.fromEntries(
        ['Ground', 'Crank', 'Coupler', 'Rocker', 'Wheel'].map((name, i) => [
          bodies[i] as string,
          name
        ])
      )
    );
    const commits = attach(() => document);
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrame = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(++nextFrame, callback);
      return nextFrame;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    const tick = (now: number) => {
      const pending = [...frames.values()];
      frames.clear();
      act(() => {
        for (const callback of pending) callback(now);
      });
    };
    const driver = renderHook(() =>
      useAssemblyPlaybackDriver(document.assembly)
    );
    try {
      act(() => {
        expect(toggleJointPlayback(workspaceApp(document), 'spin')).toBe(true);
      });
      const playback = getAssemblyRuntime().playback;
      if (playback?.kind !== 'joint') throw new Error('no sweep');
      tick(playback.startedAtMs + 300);
      const swept = getAssemblyRuntime().editOverrides.get('spin');
      expect(swept).toBeDefined();
      const model = view(document);
      const tie = model.set.joints.find((j) => j.id === 'tie');
      if (!tie) throw new Error('no tie');
      render(
        createElement(JointDetails, {
          document,
          execute: () => true,
          onStatus: () => {},
          model,
          joint: tie
        })
      );
      const field = screen.getByRole('textbox', {
        name: dofLabel('revolute', 0)
      });
      // Past the tie's reach: refused, and nothing changes.
      act(() => {
        fireEvent.change(field, { target: { value: String(tieMin - 5) } });
        fireEvent.keyDown(field, { key: 'Enter' });
      });
      expect(getAssemblyRuntime().loopNotice?.code).toBe('loop:singular');
      expect(commits).toEqual([]);
      expect(getAssemblyRuntime().playback).toBe(playback);
      expect([...getAssemblyRuntime().editOverrides]).toEqual([
        ['spin', swept]
      ]);
      // The sweep plays on, and the refusal stays said over its frames.
      tick(playback.startedAtMs + 600);
      expect(getAssemblyRuntime().playback).toBe(playback);
      expect(getAssemblyRuntime().editOverrides.get('spin')).not.toEqual(swept);
      expect(getAssemblyRuntime().loopNotice?.code).toBe('loop:singular');
      // A reachable typed value still stops the sweep and moves the loop.
      act(() => {
        fireEvent.change(field, { target: { value: '75' } });
        fireEvent.keyDown(field, { key: 'Enter' });
      });
      expect(getAssemblyRuntime().playback).toBeNull();
      expect(getAssemblyRuntime().loopNotice).toBeNull();
      expect(commits).toHaveLength(1);
      expect(commits[0]?.['tie']?.[0]).toBeCloseTo(75, 9);
      expect(commits[0]).not.toHaveProperty('spin');
    } finally {
      driver.unmount();
      vi.unstubAllGlobals();
    }
  });
});

describe('coupled loops in Assemble (AS09 slice 4)', () => {
  const links = [20, 70, 50, 60] as const;
  const b = links[1];
  const wheelShown = () => getAssemblyRuntime().editOverrides.get('wheel')?.[0];

  /**
   * The four-bar at 40° and a wheel on the ground beside it, coupled
   * `wheel → driven` at `ratio` through the coupling command (which holds
   * the pose: driven = ratio × wheel + offset, the wheel at 10°).
   */
  function coupledDocument(driven: 'crank' | 'rocker', ratio: number) {
    const { manager } = fourBarDocument(links, 40, 1);
    manager.execute(
      commandFactories.addPrimitive({
        name: 'Wheel',
        primitiveKind: 'box',
        dimensions: { width: 2, height: 2, depth: 2 }
      })
    );
    const bodies = manager.document.bodyOrder;
    manager.execute(
      commandFactories.addAssemblyComponents({
        components: [
          {
            componentId: 'wheel',
            name: 'Wheel',
            bodyId: bodies[4] as BodyId,
            grounded: false
          }
        ]
      })
    );
    manager.execute(
      commandFactories.addAssemblyJoint({
        joint: {
          id: 'wheel',
          name: 'wheel',
          kind: 'revolute',
          parent: { componentId: 'ground', frame: frame(v(-50, 0)) },
          child: { componentId: 'wheel', frame: frame(v(0, 0)) },
          values: [10],
          limits: [null]
        }
      })
    );
    manager.execute(
      commandFactories.addAssemblyCoupling({
        coupling: {
          id: 'gear',
          name: 'Gear',
          driver: { jointId: 'wheel', dof: 0 },
          driven: { jointId: driven, dof: 0 },
          ratio
        }
      })
    );
    const coupling = manager.document.assembly?.couplings?.[0];
    if (!coupling) throw new Error('not coupled');
    const names = ['Ground', 'Crank', 'Coupler', 'Rocker', 'Wheel'];
    /** `stale`: the wheel's body is not built. */
    const live = (stale = false) =>
      withLiveBodies(
        manager.document,
        Object.fromEntries(
          bodies
            .slice(0, stale ? 4 : 5)
            .map((id, i) => [id, names[i] as string])
        )
      );
    return { manager, live, offset: coupling.offset };
  }

  const savedValue = (document: ProjectDocument, id: string) =>
    document.assembly?.joints.find((j) => j.id === id)?.values[0] ?? NaN;

  it('drives the loop from the coupled wheel and saves the loop and the wheel as one undo step', () => {
    // crank = −2 × wheel + 60: turning the wheel back turns the crank on.
    const { manager, live, offset } = coupledDocument('crank', -2);
    expect(offset).toBeCloseTo(60, 9);
    const before = structuredClone(manager.document.assembly?.joints);
    attach(() => live(), manager);
    expectClosedView(view(live()));
    const set = live().assembly;
    if (!set) throw new Error('no assembly');
    // The wheel follows the loop: it is not swept on its own either.
    expect(inDrivenLoop(set, 'wheel', { millimetresPerUnit: 1 })).toBe(true);
    for (const wheel of [8, 4, 0]) {
      assemblyRuntime.setOverride('wheel', [wheel], 0);
      expect(getAssemblyRuntime().loopNotice).toBeNull();
      expect(wheelShown()).toBeCloseTo(wheel, 9);
      expect(
        Math.abs((crankShown() ?? NaN) - (60 - 2 * wheel))
      ).toBeLessThanOrEqual(1e-9);
      const model = view(live());
      expectNear(couplerTip(model, b), oracle(links, 60 - 2 * wheel, 1));
      expectClosedView(model);
    }
    assemblyRuntime.commitOverrides();
    const saved = live();
    expect(savedValue(saved, 'wheel')).toBeCloseTo(0, 9);
    expect(savedValue(saved, 'crank')).toBeCloseTo(60, 9);
    // Reopened from the file, the loop closes at the same pose.
    const reopened = JSON.parse(JSON.stringify(saved)) as ProjectDocument;
    assemblyRuntime.reset();
    const again = view(reopened);
    expectClosedView(again);
    expectNear(couplerTip(again, b), oracle(links, 60, 1));
    manager.undo();
    expect(manager.document.assembly?.joints.map((j) => j.values)).toEqual(
      before?.map((j) => j.values)
    );
  });

  it('saves a coupled loop driven from its closing pin closed, the coupling exact (#2875)', () => {
    const { manager, live } = coupledDocument('crank', -2);
    attach(() => live(), manager);
    expect(assemblyRuntime.setOverride('tie', [60], 0, 'typed')).toBe(true);
    expect(getAssemblyRuntime().loopNotice).toBeNull();
    expectClosedView(view(live()));
    assemblyRuntime.commitOverrides();
    const saved = live();
    expect(savedValue(saved, 'tie')).toBeCloseTo(60, 9);
    expect(
      Math.abs(
        savedValue(saved, 'crank') - (60 - 2 * savedValue(saved, 'wheel'))
      )
    ).toBeLessThanOrEqual(1e-9);
    // What was saved is what was shown: the saved loop closes as it is.
    assemblyRuntime.reset();
    expectClosedView(
      view(JSON.parse(JSON.stringify(saved)) as ProjectDocument)
    );
  });

  it('does not solve a loop coupled to a part that is not built (#2875)', () => {
    // Saving settles every coupling, the stale one too, so a pose solved
    // without it would save open: the loop is not solved until it builds.
    const { live } = coupledDocument('crank', -2);
    const stale = live(true);
    // Built parts as the viewport reads them: the wheel's body is missing.
    const model = buildAssemblyView(
      stale,
      {
        overrides: new Map(),
        drivers: [],
        placementOverrides: new Map(),
        selectedJointId: null,
        jointTool: null
      },
      (bodyId) => bodyId in stale.derived.bodyRepresentations
    );
    if (!model) throw new Error('no assembly');
    expect(model.staleComponents.has('wheel')).toBe(true);
    expect(model.loops.solved.has('tie')).toBe(false);
    expect(model.loops.blocks[0]?.diagnostic?.code).toBe('loop:unsupported');
    expect(model.loops.blocks[0]?.diagnostic?.message).toMatch(
      /Gear couples it to a part that is not built/
    );
    const set = stale.assembly;
    if (!set) throw new Error('no assembly');
    expect(
      driveLoop(
        set,
        new Map(),
        { jointId: 'tie', dof: 0, value: 60 },
        'typed',
        {
          millimetresPerUnit: 1,
          staleComponents: model.staleComponents
        }
      )
    ).toBeNull();
  });

  it('shows a refused typed value on the coupled joint’s own panel', () => {
    // rocker = wheel + offset: the rocker swings well under 90°, so a wheel
    // 90° on is out of the loop's reach.
    const { live } = coupledDocument('rocker', 1);
    const document = live();
    const commits = attach(() => document);
    expect(assemblyRuntime.setOverride('wheel', [100], 0, 'typed')).toBe(false);
    const notice = getAssemblyRuntime().loopNotice;
    expect(notice?.driver).toEqual({ jointId: 'wheel', dof: 0 });
    expect(notice?.joints).not.toContain('wheel');
    expect(getAssemblyRuntime().editOverrides.size).toBe(0);
    assemblyRuntime.commitOverrides();
    expect(commits).toEqual([]);
    const model = view(document);
    const joint = model.set.joints.find((j) => j.id === 'wheel');
    if (!joint || !notice) throw new Error('no wheel or notice');
    render(
      createElement(JointDetails, {
        document,
        execute: () => true,
        onStatus: () => {},
        model,
        joint
      })
    );
    expect(screen.getByText(notice.message)).toBeTruthy();
  });

  // Review regressions (slice 4 review, gpt-6.2-sol).

  it('leaves loops that share a coupled joint to single-joint edits', () => {
    // Two four-bars on one ground; a cylindrical joint's turn is coupled to
    // A's crank and its slide (1° per mm) to B's crank. Each loop's pose
    // would write the whole joint, so neither is solved (re-check): an
    // edit of either motion, or a drag, is the single-joint one it was.
    const { live } = fourBarDocument(links, 40, 1);
    const a = live().assembly;
    if (!a) throw new Error('no assembly');
    const lifted = (f: AssemblyFrame): AssemblyFrame => ({
      ...f,
      origin: v(f.origin.x, f.origin.y + 200)
    });
    const onGround = (id: string) => id === 'ground';
    const set = {
      ...a,
      components: [
        ...a.components,
        ...a.components
          .filter((c) => !c.grounded)
          .map((c) => ({ ...c, id: `${c.id}2`, name: `${c.name} 2` })),
        {
          ...(a.components[1] as (typeof a.components)[number]),
          id: 'slide',
          name: 'Slide'
        }
      ],
      joints: [
        ...a.joints,
        ...a.joints.map((j) => ({
          ...j,
          id: `${j.id}2`,
          name: `${j.name}2`,
          parent: onGround(j.parent.componentId)
            ? { ...j.parent, frame: lifted(j.parent.frame) }
            : { ...j.parent, componentId: `${j.parent.componentId}2` },
          child: { ...j.child, componentId: `${j.child.componentId}2` }
        })),
        {
          id: 'cyl',
          name: 'cyl',
          kind: 'cylindrical' as const,
          parent: { componentId: 'ground', frame: frame(v(-50, 0)) },
          child: { componentId: 'slide', frame: frame(v(0, 0)) },
          values: [10, 0],
          limits: [null, null]
        }
      ],
      couplings: [
        {
          id: 'turn',
          name: 'Turn',
          driver: { jointId: 'cyl', dof: 0 },
          driven: { jointId: 'crank', dof: 0 },
          ratio: 1,
          offset: 30
        },
        {
          id: 'slide',
          name: 'Slide',
          driver: { jointId: 'cyl', dof: 1 },
          driven: { jointId: 'crank2', dof: 0 },
          ratio: 1,
          offset: 40
        }
      ]
    };
    for (const dof of [0, 1])
      expect(
        driveLoop(set, new Map(), { jointId: 'cyl', dof, value: 5 }, 'typed', {
          millimetresPerUnit: 1
        })
      ).toBeNull();
    const status = loopStatus(
      set,
      new Map(set.joints.map((j) => [j.id, j.values])),
      { millimetresPerUnit: 1 }
    );
    expect(status.blocks.map((b) => b.diagnostic?.code)).toEqual([
      'loop:unsupported',
      'loop:unsupported'
    ]);
    expect(loopDragAnchored(set, 'cyl', 'ground', status)).toBe(true);
    expect(inDrivenLoop(set, 'cyl', { millimetresPerUnit: 1 })).toBe(false);
  });

  it('locks only the motions a locked loop moves', () => {
    const status = {
      solved: new Set(['tie']),
      blocks: [
        {
          closures: ['tie'],
          joints: ['crank', 'coupler', 'rocker', 'tie'],
          followers: ['cyl'],
          followerMotions: [{ jointId: 'cyl', dof: 0 }],
          closed: true,
          diagnostic: null,
          mobility: 0,
          witness: null,
          singularity: null,
          linearResidual: 0,
          angularResidual: 0,
          dependent: []
        }
      ]
    };
    expect(loopJointNote(status, 'cyl', 0)?.kind).toBe('locked');
    // The slide is no motion of the loop: it stays free.
    expect(loopJointNote(status, 'cyl', 1)).toBeNull();
    expect(loopJointNote(status, 'crank', 0)?.kind).toBe('locked');
  });

  it('notes coupled limits that leave a loop no position', () => {
    const status = {
      solved: new Set<string>(),
      blocks: [
        {
          closures: ['tie'],
          joints: ['crank', 'coupler', 'rocker', 'tie'],
          followers: ['wheel'],
          followerMotions: [{ jointId: 'wheel', dof: 0 }],
          closed: false,
          diagnostic: {
            code: 'coupling:limits' as const,
            message:
              'The limits of wheel and crank leave the coupled joints no position they can all reach.',
            closures: ['tie'],
            joints: ['crank', 'coupler', 'rocker', 'tie']
          },
          mobility: null,
          witness: null,
          singularity: null,
          linearResidual: 0,
          angularResidual: 0,
          dependent: []
        }
      ]
    };
    expect(loopJointNote(status, 'crank')).toEqual({
      kind: 'open',
      message:
        'The limits of wheel and crank leave the coupled joints no position they can all reach.',
      warning: true
    });
    // The wheel follows the loop, so the loop's note is its note too.
    expect(loopJointNote(status, 'wheel')?.kind).toBe('open');
  });
});

describe('positions, export and interference of loops (AS09 slice 4)', () => {
  const grashof = [20, 70, 50, 60] as const;
  const triple = [40, 30, 45, 60] as const;
  const live = () => true;

  /** The tie's gap between the coupler and rocker poses (column-major). */
  function tieGap(
    matrices: ReadonlyMap<string, readonly number[]> | Record<string, number[]>,
    links: readonly [number, number, number, number]
  ): number {
    const get = (id: string) =>
      (matrices instanceof Map
        ? matrices.get(id)
        : (matrices as Record<string, number[]>)[id]) as readonly number[];
    const at = (m: readonly number[], p: Vector3): Vector3 =>
      v(
        m[0]! * p.x + m[4]! * p.y + m[8]! * p.z + m[12]!,
        m[1]! * p.x + m[5]! * p.y + m[9]! * p.z + m[13]!,
        m[2]! * p.x + m[6]! * p.y + m[10]! * p.z + m[14]!
      );
    const a = at(get('coupler'), v(links[1], 0));
    const b = at(get('rocker'), v(links[2], 0));
    return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  }

  function study(
    tracks: { jointId: string; keys: [number, number][] }[]
  ): AssemblyMotionStudy {
    return {
      id: 'study',
      name: 'Crank',
      durationS: 2,
      playback: 'ping-pong',
      tracks: tracks.map(({ jointId, keys }) => ({
        jointId,
        dof: 0,
        keys: keys.map(([t, value]) => ({ t, value, easing: 'linear' }))
      }))
    };
  }

  /** A configuration table of two rows, the first active. */
  function withRows(document: ProjectDocument): ProjectDocument {
    const row = (id: string, name: string) => ({
      id,
      name,
      parameters: {},
      suppressed: {},
      bodies: {}
    });
    return {
      ...document,
      configurations: {
        columns: [],
        rows: [row('row_a', 'Flat'), row('row_b', 'Lifted')],
        activeRowId: 'row_a'
      }
    };
  }

  /** A body made from `source` by a feature that targets it (a boolean). */
  function withBodyMadeFrom(
    document: ProjectDocument,
    source: BodyId,
    bodyId: BodyId
  ): ProjectDocument {
    const sourceNode = Object.values(document.nodes).find(
      (n) => n.kind === 'body' && n.bodyId === source
    );
    if (sourceNode?.kind !== 'body') throw new Error('no source body');
    const featureNode = Object.values(document.nodes).find(
      (n) => n.kind === 'feature' && n.featureId === sourceNode.featureId
    );
    if (featureNode?.kind !== 'feature') throw new Error('no source feature');
    const featureId = `${featureNode.featureId}_${bodyId}` as FeatureId;
    return {
      ...document,
      bodyOrder: [...document.bodyOrder, bodyId],
      nodes: {
        ...document.nodes,
        [`node_${bodyId}_feature`]: {
          ...featureNode,
          id: `node_${bodyId}_feature` as typeof featureNode.id,
          featureId,
          data: { ...featureNode.data, targetBodyId: source }
        },
        [`node_${bodyId}`]: {
          ...sourceNode,
          id: `node_${bodyId}` as typeof sourceNode.id,
          bodyId,
          featureId
        }
      }
    } as ProjectDocument;
  }

  /**
   * The four-bar with its coupler pin made cylindrical: a joint kind
   * outside the planar envelope, so the solver declines the loop
   * (`loop:unsupported`). Its values are the revolute's, so it closes
   * exactly when the four-bar does.
   */
  function cylindricalCoupler(document: ProjectDocument): ProjectDocument {
    const set = document.assembly!;
    return {
      ...document,
      assembly: {
        ...set,
        joints: set.joints.map((j) =>
          j.id === 'coupler'
            ? {
                ...j,
                kind: 'cylindrical' as const,
                values: [j.values[0] ?? 0, 0],
                limits: [null, null]
              }
            : j
        )
      }
    };
  }

  function withStudy(document: ProjectDocument, keyed: AssemblyMotionStudy) {
    const set = document.assembly;
    if (!set) throw new Error('no assembly');
    return { ...document, assembly: { ...set, studies: [keyed] } };
  }

  it('sweeps a study of a loop through closed poses, the whole loop moving', () => {
    const { live: doc } = fourBarDocument(grashof, 40, 1);
    const document = withStudy(
      doc(),
      study([
        {
          jointId: 'crank',
          keys: [
            [0, 40],
            [2, 200]
          ]
        }
      ])
    );
    const source = { kind: 'study', studyId: 'study' } as const;
    const planned = planAssemblySweep(document, source, live);
    if (!planned.ok) throw new Error(planned.reason);
    expect(sweepMovedJoints(document.assembly, source)).toEqual(
      new Set(['crank', 'coupler', 'rocker', 'tie'])
    );
    // Every pair the loop moves is swept: the rocker turns against the
    // ground by closure alone, so that pair is never left at rest.
    expect(planned.plan.pairs).toContainEqual(['coupler', 'rocker']);
    expect(planned.plan.pairs).toContainEqual(['ground', 'rocker']);
    expect(planned.plan.rest).toEqual([]);
    const positions = assemblySweepPositions(
      document,
      planned.plan,
      planned.plan.positions.map((at) => ({ at, pairs: planned.plan.pairs }))
    );
    for (const position of positions)
      expect(tieGap(position.matrices, grashof)).toBeLessThanOrEqual(
        LOOP_CLOSURE_LINEAR_TOLERANCE_MM
      );
    // The crank turned from 40° to 200°, so the poses are not the rest one.
    const last = positions.at(-1)!.matrices.crank!;
    expect(Math.atan2(last[1]!, last[0]!) / DEG).toBeCloseTo(-160, 6);
  });

  it('refuses a sweep that would check an open loop, never sampling it', () => {
    const plain = fourBarDocument(grashof, 40, 1).live();
    // A joint of the loop swept on its own would open it.
    const joint = planAssemblySweep(
      plain,
      { kind: 'joint', jointId: 'crank', dof: 0 },
      live
    );
    expect(joint).toEqual({
      ok: false,
      reason:
        'crank moves a closed loop: sweep a motion study that keys it instead.'
    });
    // A study keying two motions of one loop leaves it to its keys.
    const two = planAssemblySweep(
      withStudy(
        plain,
        study([
          {
            jointId: 'crank',
            keys: [
              [0, 40],
              [2, 80]
            ]
          },
          { jointId: 'rocker', keys: [[0, 10]] }
        ])
      ),
      { kind: 'study', studyId: 'study' },
      live
    );
    expect(two.ok).toBe(false);
    expect(!two.ok && two.reason).toMatch(/keys more than one motion/);
    // A loop that stops partway: the study cannot be followed to its end.
    const stops = planAssemblySweep(
      withStudy(
        fourBarDocument(triple, 0, 1).live(),
        study([
          {
            jointId: 'crank',
            keys: [
              [0, 0],
              [2, 120]
            ]
          }
        ])
      ),
      { kind: 'study', studyId: 'study' },
      live
    );
    expect(stops.ok).toBe(false);
    expect(!stops.ok && stops.reason).toMatch(
      /^Crank can’t be swept\. The loop stops at \d+\.\d\d s: /
    );
    // A saved pose that does not close: no rest pose to start from.
    const open = fourBarDocument(grashof, 40, 1, { tieOffset: 5 }).live();
    for (const source of [
      { kind: 'joint', jointId: 'crank', dof: 0 } as const,
      { kind: 'study', studyId: 'study' } as const
    ]) {
      const planned = planAssemblySweep(
        withStudy(
          open,
          study([
            {
              jointId: 'crank',
              keys: [
                [0, 40],
                [2, 80]
              ]
            }
          ])
        ),
        source,
        live
      );
      expect(planned).toEqual({
        ok: false,
        reason:
          'The loop of crank, coupler, rocker and tie does not close as it stands. Close it to check for interference.'
      });
    }
  });

  it('checks a closed loop at rest, and refuses one that does not close', () => {
    const closed = assemblyInterferenceOperands(
      fourBarDocument(grashof, 40, 1).live(),
      live
    );
    expect(closed.open).toBeUndefined();
    expect(closed.operands).toHaveLength(4);
    const open = assemblyInterferenceOperands(
      fourBarDocument(grashof, 40, 1, { tieOffset: 5 }).live(),
      live
    );
    expect(open.open).toBe(
      'The loop of crank, coupler, rocker and tie does not close as it stands. Close it to check for interference.'
    );
  });

  it('refuses an export that would place an open loop, and only that', () => {
    expect(
      exportLoopRefusal(fourBarDocument(grashof, 40, 1).live(), [])
    ).toBeNull();
    const open = fourBarDocument(grashof, 40, 1, { tieOffset: 5 }).live();
    expect(exportLoopRefusal(open, [])).toBe(
      'The loop of crank, coupler, rocker and tie does not close as it stands. Close it in Assemble to export the assembly.'
    );
    expect(exportLoopRefusal(open, [open.bodyOrder[2] as BodyId])).toMatch(
      /^The loop of crank/
    );
    // A body no part shows carries no placement.
    expect(exportLoopRefusal(open, ['body_elsewhere' as BodyId])).toBeNull();
  });

  it('refuses an exploded drawing view of a loop that does not close (#2893)', () => {
    const closed = fourBarDocument(grashof, 40, 1).live();
    expect(assemblyExplodedOpenLoop(closed, live)).toBeNull();
    const allOf = (doc: ProjectDocument) => ({
      bodyIds: doc.bodyOrder
    });
    expect(
      explodedViewRefusal(allOf(closed), {
        shared: new Map(),
        openLoop: assemblyExplodedOpenLoop(closed, live)
      })
    ).toBeNull();
    const open = fourBarDocument(grashof, 40, 1, { tieOffset: 5 }).live();
    // The tie's stored value is 5° off: the exploded view's tree solve of
    // the stored values would draw the loop open, so it is refused.
    const matrices = assemblyExplodedMatrices(open, live);
    const loop = assemblyExplodedOpenLoop(open, live);
    expect(loop?.message).toBe(
      'The loop of crank, coupler, rocker and tie does not close as it stands. Close it in Assemble to draw the view exploded.'
    );
    // Every body the exploded view places, and no other.
    expect([...(loop?.bodyIds ?? [])].sort()).toEqual(
      [...matrices.keys()].sort()
    );
    const refusals = { shared: new Map(), openLoop: loop };
    expect(explodedViewRefusal(allOf(open), refusals)).toBe(loop?.message);
    expect(
      explodedViewRefusal({ bodyIds: [open.bodyOrder[2] as BodyId] }, refusals)
    ).toBe(loop?.message);
    // A view of a body no part shows is drawn as modelled, as before.
    expect(
      explodedViewRefusal({ bodyIds: ['body_elsewhere' as BodyId] }, refusals)
    ).toBeNull();
    // A shared source is still named first.
    expect(
      explodedViewRefusal(allOf(open), {
        ...refusals,
        shared: new Map([[open.bodyOrder[0] as BodyId, ['A', 'B']]])
      })
    ).toBe(
      'Exploded views cannot show shared-source assembly instances: A, B.'
    );
  });

  it('checks the loops Assemble shows, parts a parameter hides included (option A)', () => {
    const open = fourBarDocument(grashof, 40, 1, { tieOffset: 5 }).live();
    // The rocker's representation missing in the active row: Assemble
    // shows its loop broken, so the export is not refused (option A). A
    // writer that rebuilds the rocker writes it open, as main does (#2898).
    const { stale: unbuilt } = staleRocker(open);
    for (const row of [undefined, null, open.configurations?.activeRowId])
      expect(exportLoopRefusal(unbuilt, [], row)).toBeNull();
    // Closed, it exports.
    expect(
      exportLoopRefusal(
        staleRocker(fourBarDocument(grashof, 40, 1).live()).stale,
        []
      )
    ).toBeNull();
    // Another row is not checked here (option A, #2897).
    expect(exportLoopRefusal(withRows(unbuilt), [], 'row_b')).toBeNull();
    // A row id the table does not hold exports the active row, as the
    // writer takes it, and is checked as the active row (re-check).
    expect(exportLoopRefusal(withRows(unbuilt), [], 'row_missing')).toBeNull();
    expect(exportLoopRefusal(withRows(open), [], 'row_missing')).toMatch(
      /^The loop of crank, coupler, rocker and tie does not close as it stands/
    );
    // A part a parameter hides keeps its built body, so it stays in the
    // loop Assemble shows open: the export is refused, as Assemble warns
    // (option A, Assemble's own answer).
    const toggled = configureParameterToggle(open, {
      name: 'Crank_on',
      bodyIds: [open.bodyOrder[1] as BodyId]
    });
    const toggle = listParameters(toggled).find((p) => p.name === 'Crank_on');
    if (!toggle) throw new Error('no toggle');
    toggle.expression = '0';
    expect(exportLoopRefusal(toggled, [open.bodyOrder[2] as BodyId])).toMatch(
      /^The loop of crank, coupler, rocker and tie does not close as it stands/
    );
    // A boolean consumes the rocker's body into one a parameter hides. The
    // result is built, so Assemble shows it standing for the rocker in the
    // open loop and warns: the export is refused, as Assemble says.
    const rockerBody = open.bodyOrder[3] as BodyId;
    const remade = withBodyMadeFrom(
      open,
      rockerBody,
      'body_rocker_cut' as BodyId
    );
    const consumed: ProjectDocument = {
      ...remade,
      derived: {
        ...remade.derived,
        bodyRepresentations: {
          ...remade.derived.bodyRepresentations,
          [rockerBody]: {
            ...remade.derived.bodyRepresentations[rockerBody]!,
            consumed: true
          },
          ['body_rocker_cut' as BodyId]: {
            ...remade.derived.bodyRepresentations[rockerBody]!
          }
        }
      }
    };
    const cut = configureParameterToggle(consumed, {
      name: 'Cut_on',
      bodyIds: ['body_rocker_cut' as BodyId]
    });
    const cutToggle = listParameters(cut).find((p) => p.name === 'Cut_on');
    if (!cutToggle) throw new Error('no toggle');
    cutToggle.expression = '0';
    expect(exportLoopRefusal(cut, [open.bodyOrder[2] as BodyId])).toMatch(
      /^The loop of crank, coupler, rocker and tie does not close/
    );
    // A consumed flag left from a row that used the rocker as a boolean
    // tool: Assemble shows the rocker consumed and the loop broken, so the
    // export is not refused (option A). A writer that rebuilds the rocker
    // writes it open, as main does (#2898).
    const flagged: ProjectDocument = {
      ...open,
      derived: {
        ...open.derived,
        bodyRepresentations: {
          ...open.derived.bodyRepresentations,
          [rockerBody]: {
            ...open.derived.bodyRepresentations[rockerBody]!,
            consumed: true
          }
        }
      }
    };
    expect(
      exportLoopRefusal(flagged, [open.bodyOrder[2] as BodyId])
    ).toBeNull();
    // Shown, the cut stands for the rocker in the open loop as well.
    expect(exportLoopRefusal(consumed, [open.bodyOrder[2] as BodyId])).toMatch(
      /^The loop of crank, coupler, rocker and tie does not close/
    );
  });

  it('exports another configuration row of a looped assembly, as main does (option A)', () => {
    // Another row is not checked here: its parts are built where this
    // thread cannot see them (#2897).
    const closed = fourBarDocument(grashof, 40, 1).live();
    expect(exportLoopRefusal(closed, [])).toBeNull();
    expect(
      exportLoopRefusal(closed, [], closed.configurations?.activeRowId)
    ).toBeNull();
    expect(exportLoopRefusal(withRows(closed), [], 'row_a')).toBeNull();
    expect(exportLoopRefusal(withRows(closed), [], 'row_b')).toBeNull();
    expect(
      exportLoopRefusal(withRows(closed), ['body_elsewhere' as BodyId], 'row_b')
    ).toBeNull();
    expect(exportLoopRefusal(closed, ['body_elsewhere' as BodyId])).toBeNull();
    // A row the table does not hold, or no table: the active row, whose
    // export of a body no part was made from is not refused (re-check).
    for (const document of [closed, withRows(closed)])
      expect(
        exportLoopRefusal(document, ['body_elsewhere' as BodyId], 'row_missing')
      ).toBeNull();
    // A cylindrical coupler pin: with every part built the solver declines
    // the loop. Its tie does not line up, so the active row's export is
    // refused (#2892); another row's is not checked (#2897).
    const open = fourBarDocument(grashof, 40, 1, { tieOffset: 5 }).live();
    const declined = cylindricalCoupler(open);
    expect(exportLoopRefusal(declined, [])).toMatch(
      /^The loop of crank, coupler, rocker and tie does not close as it stands. This loop is not solved: /
    );
    expect(exportLoopRefusal(withRows(declined), [], 'row_b')).toBeNull();
    // Built closed, the declined loop exports in every row.
    expect(exportLoopRefusal(cylindricalCoupler(closed), [])).toBeNull();
    // Open in the active row: that row's export is refused, another row's
    // is not.
    expect(exportLoopRefusal(withRows(open), [], 'row_a')).toMatch(
      /^The loop of crank, coupler, rocker and tie does not close as it stands/
    );
    expect(exportLoopRefusal(withRows(open), [], 'row_b')).toBeNull();
  });

  it('refuses an export of a part a parameter hides, also of a body made from its body, and leaves it unchecked once pinned to another row (re-check)', () => {
    const open = fourBarDocument(grashof, 40, 1, { tieOffset: 5 }).live();
    const crankBody = open.bodyOrder[1] as BodyId;
    const toggled = configureParameterToggle(open, {
      name: 'Crank_on',
      bodyIds: [crankBody]
    });
    const toggle = listParameters(toggled).find((p) => p.name === 'Crank_on');
    if (!toggle) throw new Error('no toggle');
    toggle.expression = '0';
    // Hidden by a parameter and not pinned: Assemble still shows the
    // crank's built body in its open loop, so the export is refused
    // (option A).
    expect(exportLoopRefusal(toggled, [crankBody])).toMatch(
      /^The loop of crank, coupler, rocker and tie does not close/
    );
    // Pinned to another row of the table (`row_b`, which overrides no
    // parameter, so the crank is hidden there too): an assembly with a part
    // pinned to another row is not checked, as on main (#2898).
    expect(
      exportLoopRefusal(pin(withRows(toggled), 'crank', 'row_b'), [crankBody])
    ).toBeNull();
    // A body made from the crank's (a split, a fillet) stands for the crank:
    // exporting that body alone is refused too.
    const crankNode = Object.values(toggled.nodes).find(
      (n) => n.kind === 'body' && n.bodyId === crankBody
    );
    if (crankNode?.kind !== 'body') throw new Error('no crank body');
    const featureNode = Object.values(toggled.nodes).find(
      (n) => n.kind === 'feature' && n.featureId === crankNode.featureId
    );
    if (featureNode?.kind !== 'feature') throw new Error('no crank feature');
    const madeBody = 'body_crank_split' as BodyId;
    const madeFeature = `${featureNode.featureId}_split` as FeatureId;
    const made = {
      ...toggled,
      nodes: {
        ...toggled.nodes,
        node_crank_split_feature: {
          ...featureNode,
          id: 'node_crank_split_feature' as typeof featureNode.id,
          featureId: madeFeature,
          data: { ...featureNode.data, targetBodyId: crankBody }
        },
        node_crank_split_body: {
          ...crankNode,
          id: 'node_crank_split_body' as typeof crankNode.id,
          bodyId: madeBody,
          featureId: madeFeature
        }
      }
    } as ProjectDocument;
    expect(exportLoopRefusal(made, [madeBody])).toMatch(
      /^The loop of crank, coupler, rocker and tie does not close/
    );
  });

  it('exports a loop Assemble shows broken by a consumed bypass and an unbuilt rocker (option A)', () => {
    // The open four-bar with a bypass link sharing its loop through a
    // cylindrical joint: a block the solver declines while the bypass
    // stands. The document shows the bypass consumed and holds no rocker,
    // left from another row, so Assemble shows no loop to close and the
    // export is not refused (option A). A writer that rebuilds the rocker
    // and leaves the bypass out writes the four-bar open, as main does
    // (#2898).
    const open = fourBarDocument(grashof, 40, 1, { tieOffset: 5 }).live();
    const crankBody = open.bodyOrder[1] as BodyId;
    const bypassBody = 'body_bypass' as BodyId;
    const made = withBodyMadeFrom(open, crankBody, bypassBody);
    const set = made.assembly!;
    const crank = set.components.find((c) => c.id === 'crank')!;
    const pin = set.joints.find((j) => j.id === 'crank')!;
    const pinned = set.joints.find((j) => j.id === 'coupler')!;
    const rockerBody = open.bodyOrder[3] as BodyId;
    const { [rockerBody]: _rocker, ...representations } =
      made.derived.bodyRepresentations;
    const document: ProjectDocument = {
      ...made,
      assembly: {
        ...set,
        components: [
          ...set.components,
          { ...crank, id: 'bypass', name: 'Bypass', bodyId: bypassBody }
        ],
        joints: [
          ...set.joints,
          {
            ...pin,
            id: 'bypass_pin',
            name: 'bypass pin',
            child: { ...pin.child, componentId: 'bypass' }
          },
          {
            ...pinned,
            id: 'bypass_slide',
            name: 'bypass slide',
            kind: 'cylindrical' as const,
            parent: { ...pinned.parent, componentId: 'bypass' },
            values: [pinned.values[0] ?? 0, 0],
            limits: [null, null]
          }
        ]
      },
      derived: {
        ...made.derived,
        bodyRepresentations: {
          ...representations,
          [bypassBody]: {
            ...made.derived.bodyRepresentations[crankBody]!,
            consumed: true
          }
        }
      }
    };
    expect(exportLoopRefusal(document, [])).toBeNull();
  });

  it('exports a loop broken by a suppressed link, directly or by the active row (option A)', () => {
    // S1: the rocker's own feature suppressed, so the build holds no rocker
    // and Assemble shows no loop; the tie keeps values that would not close
    // with it. Ground, crank and coupler export, as on main.
    const open = fourBarDocument(grashof, 40, 1, { tieOffset: 5 }).live();
    const rockerBody = open.bodyOrder[3] as BodyId;
    const rest = open.bodyOrder.slice(0, 3);
    const rockerNode = Object.values(open.nodes).find(
      (n) => n.kind === 'body' && n.bodyId === rockerBody
    );
    if (rockerNode?.kind !== 'body') throw new Error('no rocker body');
    const featureKey = Object.keys(open.nodes).find((key) => {
      const node = open.nodes[key]!;
      return node.kind === 'feature' && node.featureId === rockerNode.featureId;
    });
    if (!featureKey) throw new Error('no rocker feature');
    const unbuilt = (document: ProjectDocument): ProjectDocument =>
      staleRocker(document).stale;
    const suppressed = unbuilt({
      ...open,
      nodes: {
        ...open.nodes,
        [featureKey]: {
          ...open.nodes[featureKey]!,
          metadata: {
            ...open.nodes[featureKey]!.metadata,
            [FEATURE_SUPPRESSED_METADATA_KEY]: true
          }
        }
      }
    });
    expect(exportLoopRefusal(suppressed, rest)).toBeNull();
    expect(exportLoopRefusal(suppressed, [])).toBeNull();
    // S2: the active configuration row suppresses the rocker; another row
    // builds it.
    const feature = open.nodes[featureKey]!;
    if (feature.kind !== 'feature') throw new Error('no rocker feature');
    const column = {
      kind: 'suppression' as const,
      featureId: feature.featureId
    };
    let rows = createConfigurations(open, {
      rowId: 'row_flat',
      name: 'Without rocker'
    });
    rows = addConfigurationColumn(rows, { column });
    rows = addConfigurationRow(rows, {
      rowId: 'row_full',
      name: 'With rocker'
    });
    rows = setConfigurationCell(rows, {
      rowId: 'row_flat',
      column,
      value: true
    });
    const byRow = unbuilt(rows);
    expect(isFeatureSuppressed(byRow.nodes[featureKey]!)).toBe(true);
    for (const row of [undefined, 'row_flat'])
      expect(exportLoopRefusal(byRow, rest, row)).toBeNull();
    expect(exportLoopRefusal(byRow, [], 'row_full')).toBeNull();
    // With the row that builds the rocker active and the rocker shown, the
    // open loop is still refused.
    const full = activateConfiguration(rows, { rowId: 'row_full' });
    expect(isFeatureSuppressed(full.nodes[featureKey]!)).toBe(false);
    expect(exportLoopRefusal(full, rest)).toMatch(
      /^The loop of crank, coupler, rocker and tie does not close as it stands/
    );
  });

  /** The rocker's own feature suppressed, and (built) its body gone. */
  function suppressRocker(document: ProjectDocument): ProjectDocument {
    const rockerBody = document.bodyOrder[3] as BodyId;
    const body = Object.values(document.nodes).find(
      (n) => n.kind === 'body' && n.bodyId === rockerBody
    );
    if (body?.kind !== 'body') throw new Error('no rocker body');
    const key = Object.keys(document.nodes).find((k) => {
      const node = document.nodes[k]!;
      return node.kind === 'feature' && node.featureId === body.featureId;
    });
    if (!key) throw new Error('no rocker feature');
    return staleRocker({
      ...document,
      nodes: {
        ...document.nodes,
        [key]: {
          ...document.nodes[key]!,
          metadata: {
            ...document.nodes[key]!.metadata,
            [FEATURE_SUPPRESSED_METADATA_KEY]: true
          }
        }
      }
    }).stale;
  }

  /** A part a parameter hides, by its body. */
  function hideBody(document: ProjectDocument, bodyId: BodyId) {
    const toggled = configureParameterToggle(document, {
      name: 'Shown_on',
      bodyIds: [bodyId]
    });
    const toggle = listParameters(toggled).find((p) => p.name === 'Shown_on');
    if (!toggle) throw new Error('no toggle');
    toggle.expression = '0';
    return toggled;
  }

  /** A component pinned to another configuration row. */
  function pin(document: ProjectDocument, componentId: string, rowId: string) {
    const set = document.assembly!;
    return {
      ...document,
      assembly: {
        ...set,
        components: set.components.map((c) =>
          c.id === componentId ? { ...c, configurationId: rowId } : c
        )
      }
    };
  }

  /** The open four-bar with a built bypass link sharing its loop. */
  function withBypass(open: ProjectDocument): ProjectDocument {
    const crankBody = open.bodyOrder[1] as BodyId;
    const bypassBody = 'body_bypass' as BodyId;
    const made = withBodyMadeFrom(open, crankBody, bypassBody);
    const set = made.assembly!;
    const crank = set.components.find((c) => c.id === 'crank')!;
    const pinJoint = set.joints.find((j) => j.id === 'crank')!;
    const slide = set.joints.find((j) => j.id === 'coupler')!;
    return {
      ...made,
      assembly: {
        ...set,
        components: [
          ...set.components,
          { ...crank, id: 'bypass', name: 'Bypass', bodyId: bypassBody }
        ],
        joints: [
          ...set.joints,
          {
            ...pinJoint,
            id: 'bypass_pin',
            name: 'bypass pin',
            child: { ...pinJoint.child, componentId: 'bypass' }
          },
          {
            ...slide,
            id: 'bypass_slide',
            name: 'bypass slide',
            kind: 'cylindrical' as const,
            parent: { ...slide.parent, componentId: 'bypass' },
            values: [slide.values[0] ?? 0, 0],
            limits: [null, null]
          }
        ]
      },
      derived: {
        ...made.derived,
        bodyRepresentations: {
          ...made.derived.bodyRepresentations,
          [bypassBody]: { ...made.derived.bodyRepresentations[crankBody]! }
        }
      }
    };
  }

  it('checks a loop whose hidden bypass Assemble keeps in a block it declines by its closure (re-check of 629e85a79, #2892)', () => {
    // The block is declined, so it is refused only when its closing joints
    // do not line up: the open four-bar's tie does not, the closed one's do.
    const open = fourBarDocument(grashof, 40, 1, { tieOffset: 5 }).live();
    const hidden = hideBody(withBypass(open), 'body_bypass' as BodyId);
    expect(exportLoopRefusal(hidden, [])).toMatch(
      /^The loop of crank, coupler, rocker, tie, bypass pin and bypass slide does not close as it stands. This loop is not solved: /
    );
    expect(exportLoopRefusal(hidden, open.bodyOrder.slice(0, 3))).toMatch(
      /^The loop of crank/
    );
    const closed = fourBarDocument(grashof, 40, 1).live();
    const closedHidden = hideBody(withBypass(closed), 'body_bypass' as BodyId);
    expect(exportLoopRefusal(closedHidden, [])).toBeNull();
    expect(
      exportLoopRefusal(closedHidden, closed.bodyOrder.slice(0, 3))
    ).toBeNull();
  });

  const OPEN_FOUR_BAR =
    'The loop of crank, coupler, rocker and tie does not close as it stands. Close it in Assemble to export the assembly.';

  /** Whether Assemble, showing `document` at its saved values, warns. */
  function assembleWarns(document: ProjectDocument): boolean {
    const view = panelAssemblyView(document);
    return (view?.set.joints ?? []).some(
      (joint) => loopJointNote(view!.loops, joint.id)?.kind === 'open'
    );
  }

  /**
   * The open four-bar on a real table: the active row suppresses the
   * rocker's feature, and the rocker is pinned to the row that builds it.
   * `display` is what Assemble shows once that row is built, as App draws
   * it (`assemblyComponentRows`).
   */
  function pinnedRocker() {
    const open = fourBarDocument(grashof, 40, 1, { tieOffset: 5 }).live();
    const rockerBody = open.bodyOrder[3] as BodyId;
    const rocker = Object.values(open.nodes).find(
      (n) => n.kind === 'body' && n.bodyId === rockerBody
    );
    if (rocker?.kind !== 'body') throw new Error('no rocker body');
    const column = {
      kind: 'suppression' as const,
      featureId: rocker.featureId
    };
    let rows = createConfigurations(open, {
      rowId: 'row_flat',
      name: 'Without rocker'
    });
    rows = addConfigurationColumn(rows, { column });
    rows = addConfigurationRow(rows, {
      rowId: 'row_full',
      name: 'With rocker'
    });
    rows = setConfigurationCell(rows, {
      rowId: 'row_flat',
      column,
      value: true
    });
    const base = pin(staleRocker(rows).stale, 'rocker', 'row_full');
    expect(base.configurations?.activeRowId).toBe('row_flat');
    expect(base.configurations?.rows.map((row) => row.id)).toContain(
      'row_full'
    );
    const full = withLiveBodies(documentForConfiguration(base, 'row_full'), {
      [open.bodyOrder[0] as BodyId]: 'Ground',
      [open.bodyOrder[1] as BodyId]: 'Crank',
      [open.bodyOrder[2] as BodyId]: 'Coupler',
      [rockerBody]: 'Rocker'
    });
    const drawn = assemblyComponentRows(base, {
      builds: new Map([
        [
          'row_full',
          {
            document: full,
            contentKey: 'k',
            standIn: false,
            waiting: false,
            retry: '',
            epoch: 0,
            workerDowns: 0
          }
        ]
      ]),
      contentKey: 'k'
    });
    expect(drawn.added.map((body) => body.bodyId)).toEqual([rockerBody]);
    const display: ProjectDocument = {
      ...base,
      derived: {
        ...base.derived,
        bodyRepresentations: {
          ...base.derived.bodyRepresentations,
          ...Object.fromEntries(drawn.added.map((body) => [body.bodyId, body]))
        }
      }
    };
    return { base, display };
  }

  it('exports a loop completed by a part pinned to another row, not checked by design (re-check of 629e85a79, #2898)', () => {
    const { base, display } = pinnedRocker();
    // Assemble, with the row's rocker in view, shows the loop open.
    expect(assembleWarns(display)).toBe(true);
    // The exported document cannot say what a pinned part contributes, so
    // an assembly with one is not checked: it exports, as on main. A check
    // inside the writer, against the parts it places, is #2898.
    expect(exportLoopRefusal(base, [])).toBeNull();
    expect(exportLoopRefusal(display, [])).toBeNull();
  });

  it('leaves an assembly with any part pinned to another row unchecked, as main does (#2898)', () => {
    const open = fourBarDocument(grashof, 40, 1, { tieOffset: 5 }).live();
    const groundBody = open.bodyOrder[0] as BodyId;
    const spareBody = 'body_spare' as BodyId;
    const made = withBodyMadeFrom(open, groundBody, spareBody);
    const set = made.assembly!;
    const ground = set.components.find((c) => c.id === 'ground')!;
    const spare = withRows({
      ...made,
      assembly: {
        ...set,
        components: [
          ...set.components,
          { ...ground, id: 'spare', name: 'Spare', bodyId: spareBody }
        ]
      },
      derived: {
        ...made.derived,
        bodyRepresentations: {
          ...made.derived.bodyRepresentations,
          [spareBody]: { ...made.derived.bodyRepresentations[groundBody]! }
        }
      }
    });
    // Unpinned, the open loop is refused.
    expect(exportLoopRefusal(spare, [])).toBe(OPEN_FOUR_BAR);
    // A part outside the loop pinned to another row: not checked.
    expect(exportLoopRefusal(pin(spare, 'spare', 'row_b'), [])).toBeNull();
    // Pinned to the active row, or to an id the table does not hold,
    // Assemble draws it from the model: the loop is checked.
    expect(exportLoopRefusal(pin(spare, 'spare', 'row_a'), [])).toBe(
      OPEN_FOUR_BAR
    );
    expect(exportLoopRefusal(pin(spare, 'spare', 'row_gone'), [])).toBe(
      OPEN_FOUR_BAR
    );
  });

  it('refuses a mesh package of an open loop at its first format, writing nothing, and writes every format of a closed one (re-check of 536e793a1)', async () => {
    // Each write asks the check about the document handed to it, the one
    // the worker writes, and a refused write rejects, as the geometry
    // worker client's export does.
    const open = fourBarDocument(grashof, 40, 1, { tieOffset: 5 }).live();
    const closed = fourBarDocument(grashof, 40, 1).live();
    const run = (document: ProjectDocument) => {
      const asked: string[] = [];
      const written: string[] = [];
      const files = packageMeshExport({
        formats: ['stl-binary', '3mf'],
        scopes: [{ bodyIds: [] as BodyId[], stem: 'Four-bar' }],
        objMaterials: false,
        write: (format, ids) => {
          asked.push(format);
          const refusal = exportLoopRefusal(document, ids);
          if (refusal) return Promise.reject(new Error(refusal));
          written.push(format);
          return Promise.resolve({ data: new Uint8Array([1]), warnings: [] });
        }
      });
      return { files, asked, written };
    };
    // Open: the package is rejected at its first format, and the second is
    // never attempted.
    const refused = run(open);
    await expect(refused.files).rejects.toThrow(OPEN_FOUR_BAR);
    expect(refused.asked).toEqual(['stl-binary']);
    expect(refused.written).toEqual([]);
    // Closed: both formats are written into the package.
    const accepted = run(closed);
    const result = await accepted.files;
    expect(accepted.written).toEqual(['stl-binary', '3mf']);
    expect(result.names).toEqual(
      expect.arrayContaining(['Four-bar.stl', 'Four-bar.3mf'])
    );
  });

  it('checks the saved values an export writes, not a study frame Assemble shows (re-check of 9fe82ba20)', () => {
    // The export places parts where `solveAssembly` puts them at the saved
    // values (`exportAssemblyPlacements`, no overrides); a scrubbed study
    // frame lives only in the runtime's overrides.
    const closed = fourBarDocument(grashof, 40, 1).live();
    const open = fourBarDocument(grashof, 40, 1, { tieOffset: 5 }).live();
    const warns = (
      document: ProjectDocument,
      overrides: ReadonlyMap<string, readonly number[]>
    ) => {
      const view = panelAssemblyView(document, {
        overrides,
        placementOverrides: new Map(),
        selectedJointId: null,
        jointTool: null
      });
      return (view?.set.joints ?? []).some(
        (joint) => loopJointNote(view!.loops, joint.id)?.kind === 'open'
      );
    };
    const message =
      'The loop of crank, coupler, rocker and tie does not close as it stands. Close it in Assemble to export the assembly.';
    // A legacy study keying the crank and the tie, scrubbed to a frame
    // that turns the crank and holds the tie: Assemble warns at the frame.
    // The saved loop closes, so the export, which writes it, goes through.
    const tie = closed.assembly!.joints.find((j) => j.id === 'tie')!;
    const scrubbed = new Map<string, readonly number[]>([
      ['crank', [70]],
      ['tie', [...tie.values]]
    ]);
    expect(warns(closed, scrubbed)).toBe(true);
    expect(warns(closed, new Map())).toBe(false);
    act(() => assemblyRuntime.setOverrides(scrubbed));
    expect(exportLoopRefusal(closed, [])).toBeNull();
    // The reverse: the saved loop is open, and a study frame happens to
    // close it. The export writes the open saved values: refused.
    const closing = new Map<string, readonly number[]>(
      closed.assembly!.joints.map((j) => [j.id, [...j.values]])
    );
    expect(warns(open, closing)).toBe(false);
    expect(warns(open, new Map())).toBe(true);
    act(() => assemblyRuntime.setOverrides(closing));
    expect(exportLoopRefusal(open, [])).toBe(message);
  });

  it('refuses a part a parameter hides, and leaves it unchecked once pinned to another row (re-check of 629e85a79, #2898)', () => {
    // The parameter hides the rocker, but its body is built, so Assemble
    // keeps it in the loop and warns: the export is refused, as Assemble
    // says (option A takes Assemble's answer as it is).
    const open = fourBarDocument(grashof, 40, 1, { tieOffset: 5 }).live();
    const hidden = hideBody(open, open.bodyOrder[3] as BodyId);
    expect(exportLoopRefusal(hidden, open.bodyOrder.slice(0, 3))).toBe(
      OPEN_FOUR_BAR
    );
    // Pinned to another row of the table: not checked, as on main (#2898).
    expect(
      exportLoopRefusal(
        pin(withRows(hidden), 'rocker', 'row_b'),
        open.bodyOrder.slice(0, 3)
      )
    ).toBeNull();
  });

  it('refuses an export exactly when Assemble warns that a loop does not close', () => {
    const open = fourBarDocument(grashof, 40, 1, { tieOffset: 5 }).live();
    const closed = fourBarDocument(grashof, 40, 1).live();
    const rockerBody = open.bodyOrder[3] as BodyId;
    const byRow = (document: ProjectDocument) => {
      const rocker = Object.values(document.nodes).find(
        (n) => n.kind === 'body' && n.bodyId === rockerBody
      );
      if (rocker?.kind !== 'body') throw new Error('no rocker body');
      const feature = Object.values(document.nodes).find(
        (n) => n.kind === 'feature' && n.featureId === rocker.featureId
      );
      if (feature?.kind !== 'feature') throw new Error('no rocker feature');
      const column = {
        kind: 'suppression' as const,
        featureId: feature.featureId
      };
      let rows = createConfigurations(document, {
        rowId: 'row_flat',
        name: 'Without rocker'
      });
      rows = addConfigurationColumn(rows, { column });
      rows = addConfigurationRow(rows, {
        rowId: 'row_full',
        name: 'With rocker'
      });
      rows = setConfigurationCell(rows, {
        rowId: 'row_flat',
        column,
        value: true
      });
      return staleRocker(rows).stale;
    };
    const declined = cylindricalCoupler;
    // [case, document, Assemble warns on it, checked]: a checked export
    // is refused exactly when Assemble warns. An assembly with a part
    // pinned to another row is not checked (#2898).
    const cases: [string, ProjectDocument, boolean, boolean][] = [
      ['open', open, true, true],
      ['closed', closed, false, true],
      ['S1 rocker suppressed directly', suppressRocker(open), false, true],
      ['S2 rocker suppressed by the active row', byRow(open), false, true],
      [
        'S3 rocker hidden by a parameter',
        hideBody(open, rockerBody),
        true,
        true
      ],
      [
        'S4 rocker removed from the assembly',
        deleteAssemblyComponent(open, { componentId: 'rocker' }),
        false,
        true
      ],
      [
        'rocker pinned to another row',
        pin(withRows(open), 'rocker', 'row_b'),
        true,
        false
      ],
      // A block the solver declines warns, and is refused, only when its
      // closing joints do not line up (#2892).
      ['unsupported block, open', declined(open), true, true],
      ['unsupported block, built closed', declined(closed), false, true]
    ];
    for (const [name, document, warned, checked] of cases) {
      expect({ name, warned: assembleWarns(document) }).toEqual({
        name,
        warned
      });
      expect({
        name,
        refused: exportLoopRefusal(document, []) !== null
      }).toEqual({ name, refused: checked && warned });
    }
  });

  it('counts only loops the solver drives as moved by a study (review)', () => {
    const plain = fourBarDocument(grashof, 40, 1).live();
    const set = plain.assembly!;
    // A cylindrical coupler pin: a loop the solver declines.
    const declined = {
      ...set,
      joints: set.joints.map((j) =>
        j.id === 'coupler'
          ? {
              ...j,
              kind: 'cylindrical' as const,
              values: [j.values[0] ?? 0, 0],
              limits: [null, null]
            }
          : j
      ),
      studies: [
        study([
          {
            jointId: 'rocker',
            keys: [
              [0, 10],
              [2, 30]
            ]
          }
        ])
      ]
    };
    expect(studyLoopBlocks(declined)).toEqual([]);
    // As on main: the study keys the rocker alone, and only it moves.
    expect(
      sweepMovedJoints(
        declined,
        { kind: 'study', studyId: 'study' },
        { millimetresPerUnit: 1 }
      )
    ).toEqual(new Set(['rocker']));
  });

  it('saves and applies positions of a closed loop, and refuses open ones', () => {
    const { live: doc } = fourBarDocument(grashof, 40, 1);
    const plain = doc();
    const set = plain.assembly!;
    const closed = Object.fromEntries(set.joints.map((j) => [j.id, j.values]));
    expect(
      applyPositionLoopRefusal(set, { name: 'Rest', values: closed })
    ).toBeNull();
    expect(savePositionLoopRefusal(set, view(plain).loops)).toBeNull();
    const opened = { ...closed, tie: [(closed.tie?.[0] ?? 0) + 5] };
    expect(
      applyPositionLoopRefusal(set, { name: 'Bent', values: opened })
    ).toBe(
      'The loop of crank, coupler, rocker and tie does not close at Bent. The position was not applied.'
    );
    const open = fourBarDocument(grashof, 40, 1, { tieOffset: 5 }).live();
    expect(savePositionLoopRefusal(open.assembly!, view(open).loops)).toBe(
      'The loop of crank, coupler, rocker and tie does not close as it stands. Close it to save a position.'
    );

    // In the panel: the refused position is not applied, the other is.
    const document = {
      ...plain,
      assembly: {
        ...set,
        positions: [
          { id: 'bent', name: 'Bent', values: opened },
          { id: 'rest', name: 'Rest', values: closed }
        ]
      }
    };
    const executed: string[] = [];
    const statuses: [string, boolean][] = [];
    render(
      createElement(AssemblyPositions, {
        model: view(document),
        execute: (command) => {
          executed.push(command.kind);
          return true;
        },
        onStatus: (message, options) =>
          statuses.push([message, options?.refusal === true])
      })
    );
    fireEvent.click(screen.getByText('Bent'));
    expect(executed).toEqual([]);
    expect(statuses).toEqual([
      [
        'The loop of crank, coupler, rocker and tie does not close at Bent. The position was not applied.',
        true
      ]
    ]);
    fireEvent.click(screen.getByText('Rest'));
    expect(executed).toHaveLength(1);
  });

  describe('loops the solver declines (#2892)', () => {
    /** The cylindrical-pin four-bar, built closed or with its tie 5° off. */
    const declinedFourBar = (tieOffset?: number) =>
      cylindricalCoupler(
        fourBarDocument(
          grashof,
          40,
          1,
          tieOffset === undefined ? {} : { tieOffset }
        ).live()
      );
    const LOOP = 'The loop of crank, coupler, rocker and tie';
    const WHY =
      'This loop is not solved: coupler is a cylindrical joint; only revolute, slider and rigid joints close a loop yet.';

    it('declines both fixtures, and measures only the open one past tolerance', () => {
      for (const [document, open] of [
        [declinedFourBar(), false],
        [declinedFourBar(5), true]
      ] as const) {
        const report = view(document).loops.blocks[0]!;
        expect(report.diagnostic?.code).toBe('loop:unsupported');
        expect(report.closed).toBe(false);
        expect(
          report.angularResidual > LOOP_CLOSURE_ANGULAR_TOLERANCE_RAD
        ).toBe(open);
      }
    });

    it('warns in Assemble, and refuses an export, only while the loop does not line up', () => {
      const open = declinedFourBar(5);
      const closed = declinedFourBar();
      for (const joint of ['crank', 'coupler', 'rocker', 'tie'])
        expect(loopJointNote(view(open).loops, joint)).toEqual({
          kind: 'open',
          message: `${WHY} Its parts do not line up as they stand.`,
          warning: true
        });
      for (const joint of ['crank', 'coupler', 'rocker', 'tie'])
        expect(loopJointNote(view(closed).loops, joint)).toBeNull();
      expect(exportLoopRefusal(open, [])).toBe(
        `${LOOP} does not close as it stands. ${WHY} Close it in Assemble to export the assembly.`
      );
      expect(exportLoopRefusal(open, [open.bodyOrder[2] as BodyId])).toMatch(
        /^The loop of crank/
      );
      expect(exportLoopRefusal(closed, [])).toBeNull();
      expect(
        exportLoopRefusal(closed, [closed.bodyOrder[2] as BodyId])
      ).toBeNull();
    });

    it('refuses the static interference check of an open declined loop, and checks a closed one', () => {
      const open = assemblyInterferenceOperands(declinedFourBar(5), live);
      expect(open.open).toBe(
        `${LOOP} does not close as it stands. ${WHY} Close it to check for interference.`
      );
      const closed = assemblyInterferenceOperands(declinedFourBar(), live);
      expect(closed.open).toBeUndefined();
      expect(closed.operands).toHaveLength(4);
    });

    /** A fifth part on the ground, off the loop, turning through 90°. */
    function withArm(document: ProjectDocument): ProjectDocument {
      const set = document.assembly!;
      const ground = set.components.find((c) => c.id === 'ground')!;
      return {
        ...document,
        assembly: {
          ...set,
          components: [
            ...set.components,
            { ...ground, id: 'arm', name: 'Arm', grounded: false }
          ],
          joints: [
            ...set.joints,
            {
              id: 'arm',
              name: 'arm',
              kind: 'revolute',
              parent: { componentId: 'ground', frame: frame(v(-40, 0)) },
              child: { componentId: 'arm', frame: frame(v(0, 0)) },
              values: [0],
              limits: [{ min: 0, max: 90 }]
            }
          ]
        }
      };
    }

    it('refuses a sweep that sets a declined loop open, and sweeps one that leaves it closed', () => {
      const closed = withArm(declinedFourBar());
      // The crank swept alone: the solver does not close the loop, so the
      // swept poses would describe it open.
      expect(
        planAssemblySweep(
          closed,
          { kind: 'joint', jointId: 'crank', dof: 0 },
          live
        )
      ).toEqual({
        ok: false,
        reason: `crank can’t be swept. ${LOOP} does not close along its sweep. ${WHY}`
      });
      // A study keying the crank: the frames after its start are open.
      const keyed = withStudy(
        closed,
        study([
          {
            jointId: 'crank',
            keys: [
              [0, 40],
              [2, 80]
            ]
          }
        ])
      );
      const planned = planAssemblySweep(
        keyed,
        { kind: 'study', studyId: 'study' },
        live
      );
      expect(planned.ok).toBe(false);
      expect(!planned.ok && planned.reason).toBe(
        `Crank can’t be swept. ${LOOP} does not close at 0.08 s. ${WHY}`
      );
      // A joint off the loop leaves it closed: swept as on main.
      const arm = planAssemblySweep(
        closed,
        { kind: 'joint', jointId: 'arm', dof: 0 },
        live
      );
      if (!arm.ok) throw new Error(arm.reason);
      expect(arm.plan.pairs).toContainEqual(['ground', 'arm']);
      // The same arm sweep with the declined loop open at rest is refused.
      expect(
        planAssemblySweep(
          withArm(declinedFourBar(5)),
          { kind: 'joint', jointId: 'arm', dof: 0 },
          live
        )
      ).toEqual({
        ok: false,
        reason: `${LOOP} does not close as it stands. ${WHY} Close it to check for interference.`
      });
    });

    it('refuses to export a study that interpolates a declined loop open between keys that line up (#2909)', async () => {
      const closed = withArm(declinedFourBar());
      const set = closed.assembly!;
      // A full turn of the crank, set on its own: both keys line up (40°
      // and 400°), the frames between them do not.
      const turning = study([
        {
          jointId: 'crank',
          keys: [
            [0, 40],
            [2, 400]
          ]
        }
      ]);
      const still = study([{ jointId: 'crank', keys: [[0, 40]] }]);
      expect(studyKeyLoopRefusal(set, still, turning)).toBeNull();
      let drawn = 0;
      const source = (component: string) =>
        ({
          maxSide: 4096,
          viewSize: () => ({ width: 8, height: 8 }),
          motionView: () => ({
            bodyByComponent: new Map([[component, 'body' as BodyId]]),
            capture: () => {
              drawn += 1;
              throw new Error('frame drawn');
            }
          })
        }) as unknown as Parameters<typeof encodeStudy>[2];
      const encode = (keyed: AssemblyMotionStudy, component: string) =>
        encodeStudy(
          set,
          keyed,
          source(component),
          { format: 'gif', size: 'viewport', fps: 10 },
          new AbortController().signal,
          () => {}
        );
      // Refused at its first open frame (0.10 s), before any is drawn.
      await expect(encode(turning, 'crank')).rejects.toThrow(
        `“Crank” can’t be exported: ${LOOP} does not close at 0.10 s. ${WHY}`
      );
      expect(drawn).toBe(0);
      // Checked at every frame: still until 4 s, then turning.
      const later: AssemblyMotionStudy = {
        ...study([
          {
            jointId: 'crank',
            keys: [
              [0, 40],
              [4, 40],
              [6, 400]
            ]
          }
        ]),
        durationS: 6
      };
      await expect(encode(later, 'crank')).rejects.toThrow(
        `“Crank” can’t be exported: ${LOOP} does not close at 4.10 s. ${WHY}`
      );
      expect(drawn).toBe(0);
      // A study that leaves the declined loop closed is drawn as on main.
      const arm = study([
        {
          jointId: 'arm',
          keys: [
            [0, 0],
            [2, 90]
          ]
        }
      ]);
      await expect(encode(arm, 'arm')).rejects.toThrow('frame drawn');
      expect(drawn).toBe(1);
    });

    it('draws an export frame as it checks it, a coupling from a part not built dropped (review)', async () => {
      // A shaft on a part that is not built, geared to the rocker 10° off
      // its closed value: the viewport drops the coupling, so the loop
      // lines up, and the export must draw that pose, not the geared one.
      const base = withArm(declinedFourBar()).assembly!;
      const ground = base.components.find((c) => c.id === 'ground')!;
      const rocker = base.joints.find((j) => j.id === 'rocker')!.values[0]!;
      const set: AssemblySet = {
        ...base,
        components: [
          ...base.components,
          { ...ground, id: 'shaft', name: 'Shaft', grounded: false }
        ],
        joints: [
          ...base.joints,
          {
            id: 'shaft',
            name: 'shaft',
            kind: 'revolute',
            parent: { componentId: 'ground', frame: frame(v(-40, 0)) },
            child: { componentId: 'shaft', frame: frame(v(0, 0)) },
            values: [0],
            limits: [null]
          }
        ],
        couplings: [
          {
            id: 'gear',
            name: 'Gear',
            driver: { jointId: 'shaft', dof: 0 },
            driven: { jointId: 'rocker', dof: 0 },
            ratio: 1,
            offset: rocker + 10
          }
        ]
      };
      const staleComponents = new Set(['shaft']);
      registerLoopStudyContext(() => ({
        millimetresPerUnit: 1,
        staleComponents
      }));
      try {
        const drawn: ReadonlyMap<BodyId, number[]>[] = [];
        const source = {
          maxSide: 4096,
          viewSize: () => ({ width: 8, height: 8 }),
          motionView: () => ({
            bodyByComponent: new Map([
              ['arm', 'arm' as BodyId],
              ['rocker', 'rocker' as BodyId]
            ]),
            capture: ({
              bodyMatrices
            }: {
              bodyMatrices: ReadonlyMap<BodyId, number[]>;
            }) => {
              drawn.push(bodyMatrices);
              throw new Error('frame drawn');
            }
          })
        } as unknown as Parameters<typeof encodeStudy>[2];
        await expect(
          encodeStudy(
            set,
            study([
              {
                jointId: 'arm',
                keys: [
                  [0, 0],
                  [2, 90]
                ]
              }
            ]),
            source,
            { format: 'gif', size: 'viewport', fps: 10 },
            new AbortController().signal,
            () => {}
          )
        ).rejects.toThrow('frame drawn');
        const closed = solveAssembly(
          set,
          undefined,
          undefined,
          staleComponents
        ).poses.get('rocker');
        if (!closed) throw new Error('no rocker pose');
        const shown = drawn[0]?.get('rocker' as BodyId);
        if (!shown) throw new Error('no rocker drawn');
        transformToMatrix4(closed).forEach((value, index) =>
          expect(shown[index]).toBeCloseTo(value, 9)
        );
      } finally {
        registerLoopStudyContext(null);
      }
    });

    it('saves and applies positions of a closed declined loop, and refuses open ones', () => {
      const closedDocument = declinedFourBar();
      const set = closedDocument.assembly!;
      const values = Object.fromEntries(
        set.joints.map((j) => [j.id, j.values])
      );
      expect(
        savePositionLoopRefusal(set, view(closedDocument).loops)
      ).toBeNull();
      expect(
        applyPositionLoopRefusal(set, { name: 'Rest', values })
      ).toBeNull();
      const opened = { ...values, tie: [(values.tie?.[0] ?? 0) + 5] };
      expect(
        applyPositionLoopRefusal(set, { name: 'Bent', values: opened })
      ).toBe(
        `${LOOP} does not close at Bent. ${WHY} The position was not applied.`
      );
      const open = declinedFourBar(5);
      expect(savePositionLoopRefusal(open.assembly!, view(open).loops)).toBe(
        `${LOOP} does not close as it stands. ${WHY} Close it to save a position.`
      );
    });

    it('refuses a key that leaves a declined loop open, and keys one that lines up', () => {
      const document = declinedFourBar();
      const set = document.assembly!;
      const before = study([{ jointId: 'crank', keys: [[0, 40]] }]);
      // The crank keyed alone to 60° at 1 s: the study sets it on its own.
      const opened = setKeyAt(before, 0, 1, 60)!;
      expect(studyKeyLoopRefusal(set, before, opened)).toBe(
        `${LOOP} does not close at 1.00 s. ${WHY} The animation was not changed.`
      );
      // Keyed where it lines up: the saved angle.
      const kept = setKeyAt(before, 0, 1, 40)!;
      expect(studyKeyLoopRefusal(set, before, kept)).toBeNull();
      // A key off the loop is not the loop's to refuse, even beside it.
      const armSet = withArm(document).assembly!;
      const arm = study([{ jointId: 'arm', keys: [[0, 0]] }]);
      expect(
        studyKeyLoopRefusal(armSet, arm, setKeyAt(arm, 0, 1, 45)!)
      ).toBeNull();
    });

    it('checks every key an edit changes at its own time, not the playhead (review)', () => {
      const set = declinedFourBar().assembly!;
      const keyed = (keys: [number, number][]) =>
        study([{ jointId: 'crank', keys }]);
      const lined = keyed([
        [0, 40],
        [1, 40]
      ]);
      // A key's value edited in place, at 1 s, with no playhead involved.
      expect(
        studyKeyLoopRefusal(
          set,
          lined,
          keyed([
            [0, 40],
            [1, 60]
          ])
        )
      ).toBe(
        `${LOOP} does not close at 1.00 s. ${WHY} The animation was not changed.`
      );
      // A key replaced from a time beside it (1.0005 s): checked where it
      // is stored, at 1.0005 s, as well as where the old one was.
      expect(
        studyKeyLoopRefusal(
          set,
          lined,
          keyed([
            [0, 40],
            [1.0005, 60]
          ])
        )
      ).toMatch(
        /^The loop of crank, coupler, rocker and tie does not close at 1\.00 s\./
      );
      // A key moved where the loop still lines up, and a key removed that
      // had left it open (a study made before #2892), are kept.
      expect(
        studyKeyLoopRefusal(
          set,
          lined,
          keyed([
            [0, 40],
            [1.5, 40]
          ])
        )
      ).toBeNull();
      expect(
        studyKeyLoopRefusal(
          set,
          keyed([
            [0, 40],
            [1, 60]
          ]),
          keyed([[0, 40]])
        )
      ).toBeNull();
      // A playback change touches no key.
      const open = keyed([
        [0, 40],
        [1, 60]
      ]);
      expect(
        studyKeyLoopRefusal(set, open, { ...open, playback: 'once' })
      ).toBeNull();
    });

    it('lets a study made open before #2892 be repaired one track at a time (re-check)', () => {
      const set = withArm(declinedFourBar()).assembly!;
      const track = (jointId: string, dof: number, value: number) => ({
        jointId,
        dof,
        keys: [
          { t: 0, value, easing: 'linear' as const },
          { t: 2, value, easing: 'linear' as const }
        ]
      });
      const of = (
        tracks: AssemblyMotionStudy['tracks']
      ): AssemblyMotionStudy => ({ ...study([]), tracks });
      // An arm track before an open crank track: removing the arm moves
      // the crank's track up one place but changes none of its keys.
      const armFirst = of([track('arm', 0, 30), track('crank', 0, 60)]);
      expect(
        studyKeyLoopRefusal(set, armFirst, of([track('crank', 0, 60)]))
      ).toBeNull();
      // Two tracks that each open the loop: removing either leaves it
      // open where it was already open, so neither removal is refused.
      const both = of([track('crank', 0, 60), track('coupler', 1, 5)]);
      expect(
        studyKeyLoopRefusal(set, both, of([track('coupler', 1, 5)]))
      ).toBeNull();
      expect(
        studyKeyLoopRefusal(set, both, of([track('crank', 0, 60)]))
      ).toBeNull();
      // Removing a track opens the loop at a key of another track that
      // survives the edit, where it was closed: refused (re-check).
      const savedAt60 = {
        ...set,
        joints: set.joints.map((j) =>
          j.id === 'crank' ? { ...j, values: [60] } : j
        )
      };
      const slide = {
        jointId: 'coupler',
        dof: 1,
        keys: [
          { t: 0, value: 5, easing: 'linear' as const },
          { t: 1, value: 0, easing: 'linear' as const },
          { t: 2, value: 5, easing: 'linear' as const }
        ]
      };
      expect(
        studyKeyLoopRefusal(
          savedAt60,
          of([track('crank', 0, 40), slide]),
          of([slide])
        )
      ).toBe(
        `${LOOP} does not close at 1.00 s. ${WHY} The animation was not changed.`
      );
      // Opening a loop that was closed there is still refused.
      const closed = of([track('crank', 0, 40)]);
      expect(
        studyKeyLoopRefusal(set, closed, of([track('crank', 0, 60)]))
      ).toBe(
        `${LOOP} does not close at 0.00 s. ${WHY} The animation was not changed.`
      );
    });

    it('checks a shortened study at the times it keeps, not past its new end (final review)', () => {
      const set = declinedFourBar().assembly!;
      // An open study from before #2892: the crank alone at 60° opens the
      // loop, at 40° it lines up. Open at 1.5 s before and after.
      const legacy = {
        ...study([
          {
            jointId: 'crank',
            keys: [
              [0, 40],
              [1, 60],
              [2, 40],
              [3, 60]
            ]
          }
        ]),
        durationS: 3
      };
      const shortened = setStudyDuration(legacy, 1.5)!;
      expect(shortened.tracks[0]?.keys.map((k) => k.t)).toEqual([
        0, 1, 1.499, 1.5
      ]);
      // The old 2 s key (closed) is gone; the study is not compared with
      // its end there.
      expect(studyKeyLoopRefusal(set, legacy, shortened)).toBeNull();
      // Shortening that leaves the end open where it was closed: refused.
      const closedEnd = study([
        {
          jointId: 'crank',
          keys: [
            [0, 40],
            [1, 40],
            [2, 60]
          ]
        }
      ]);
      expect(
        studyKeyLoopRefusal(set, closedEnd, setStudyDuration(closedEnd, 1)!)
      ).toBe(
        `${LOOP} does not close at 1.00 s. ${WHY} The animation was not changed.`
      );
    });

    it('refuses a sweep whose refinement between closed positions is open (review)', async () => {
      // The coupler pin slides out of the loop's plane and back between
      // the first two planned positions (0 and 1/12 s): closed at every
      // planned position, open at the midpoint a refinement asks for.
      const document = withStudy(declinedFourBar(), {
        id: 'study',
        name: 'Slide',
        durationS: 2,
        playback: 'once',
        tracks: [
          {
            jointId: 'coupler',
            dof: 1,
            keys: [
              [0, 0],
              [1 / 24, 5],
              [1 / 12, 0],
              [2, 0]
            ].map(([t, value]) => ({ t: t!, value: value!, easing: 'linear' }))
          }
        ]
      });
      const planned = planAssemblySweep(
        document,
        { kind: 'study', studyId: 'study' },
        live
      );
      if (!planned.ok) throw new Error(planned.reason);
      expect(planned.plan.pairs.length).toBeGreaterThan(0);
      const asked: number[] = [];
      // Every pair overlaps at the start only, so the first gap is halved.
      const check: AssemblySweepCheck = async (
        _document,
        _parts,
        positions
      ) => {
        asked.push(...positions.map((p) => p.at));
        return {
          positions: positions.map((p) => ({
            at: p.at,
            pairs: p.pairs.map(([a, b]) => ({
              a,
              b,
              verdict:
                p.at === 0
                  ? {
                      kind: 'interference' as const,
                      volume: 1,
                      proof: 'intersect' as const,
                      point: null,
                      bounds: null,
                      complete: true
                    }
                  : {
                      kind: 'clear' as const,
                      touching: false,
                      distance: null,
                      closest: null,
                      atLeast: null
                    }
            }))
          })),
          missing: []
        };
      };
      await expect(
        runAssemblySweep(document, planned.plan, check)
      ).rejects.toThrow(
        `Slide can’t be swept. ${LOOP} does not close at 0.04 s. ${WHY}`
      );
      // The open midpoint was never sent to be checked.
      expect(asked).not.toContain(1 / 24);
      expect(asked).toHaveLength(planned.plan.positions.length);
    });

    it('refuses to save a position that applying would leave open through a coupling (review)', () => {
      // A shaft on a part that is not built, geared to the rocker: the
      // shown pose drops the coupling and closes the loop, but applying
      // the saved values settles the rocker from the shaft.
      const closedDocument = declinedFourBar();
      const plain = closedDocument.assembly!;
      const ground = plain.components.find((c) => c.id === 'ground')!;
      const rocker = plain.joints.find((j) => j.id === 'rocker')!.values[0]!;
      const withShaft = (offset: number) => ({
        ...plain,
        components: [
          ...plain.components,
          { ...ground, id: 'shaft', name: 'Shaft', grounded: false }
        ],
        joints: [
          ...plain.joints,
          {
            id: 'shaft',
            name: 'shaft',
            kind: 'revolute' as const,
            parent: { componentId: 'ground', frame: frame(v(-40, 0)) },
            child: { componentId: 'shaft', frame: frame(v(0, 0)) },
            values: [0],
            limits: [null]
          }
        ],
        couplings: [
          {
            id: 'gear',
            name: 'Gear',
            driver: { jointId: 'shaft', dof: 0 },
            driven: { jointId: 'rocker', dof: 0 },
            ratio: 1,
            offset
          }
        ]
      });
      const context = {
        millimetresPerUnit: 1,
        staleComponents: new Set(['shaft'])
      };
      for (const [offset, refused] of [
        [rocker + 10, true],
        [rocker, false]
      ] as const) {
        const set = withShaft(offset);
        const values = new Map(set.joints.map((j) => [j.id, j.values]));
        const loops = loopStatus(set, values, context);
        const saved = Object.fromEntries(values);
        // As shown, the loop lines up.
        expect(savePositionLoopRefusal(set, loops)).toBeNull();
        const refusal = savePositionLoopRefusal(set, loops, saved);
        if (refused) {
          expect(refusal).toBe(
            `${LOOP} does not close once its couplings are applied. ${WHY} Close it to save a position.`
          );
          expect(
            applyPositionLoopRefusal(set, { name: 'Saved', values: saved })
          ).toMatch(/does not close at Saved/);
        } else {
          expect(refusal).toBeNull();
          expect(
            applyPositionLoopRefusal(set, { name: 'Saved', values: saved })
          ).toBeNull();
        }
      }
    });

    it('judges a declined loop through a part pinned to another row, as a driven one (re-check)', () => {
      const base = withArm(declinedFourBar(5));
      const rockerBody = base.bodyOrder[3] as BodyId;
      const rocker = Object.values(base.nodes).find(
        (n) => n.kind === 'body' && n.bodyId === rockerBody
      );
      if (rocker?.kind !== 'body') throw new Error('no rocker body');
      const column = {
        kind: 'suppression' as const,
        featureId: rocker.featureId
      };
      // row_full (active) builds the rocker; row_flat suppresses it.
      let rows = createConfigurations(base, {
        rowId: 'row_full',
        name: 'With rocker'
      });
      rows = addConfigurationColumn(rows, { column });
      rows = addConfigurationRow(rows, {
        rowId: 'row_flat',
        name: 'Without rocker'
      });
      rows = setConfigurationCell(rows, {
        rowId: 'row_flat',
        column,
        value: true
      });
      const pinTo = (rowId: string): ProjectDocument => ({
        ...rows,
        assembly: {
          ...rows.assembly!,
          components: rows.assembly!.components.map((c) =>
            c.id === 'rocker' ? { ...c, configurationId: rowId } : c
          )
        }
      });
      const armSweep = (document: ProjectDocument) =>
        planAssemblySweep(
          document,
          { kind: 'joint', jointId: 'arm', dof: 0 },
          live
        );
      const OPEN_REST = new RegExp(
        '^The loop of crank, coupler, rocker and tie does not close as it stands\\.'
      );
      // Only a build of the row says what it shows of the rocker (a
      // suppressed feature can pass its input body through, a Show cell
      // can hide it), and the check cannot build it: the loop is judged
      // as stored, as a loop the solver drives is, and never checked open,
      // even where the row leaves the rocker out.
      const unbuilt = pinTo('row_flat');
      expect(assemblyInterferenceOperands(unbuilt, live).open).toMatch(
        OPEN_REST
      );
      expect(armSweep(unbuilt).ok).toBe(false);
      // Pinned to another row that builds it (a second row with no cells
      // set): the worker resolves its body, so the open loop is refused.
      rows = addConfigurationRow(rows, { rowId: 'row_copy', name: 'Copy' });
      const built = pinTo('row_copy');
      expect(assemblyInterferenceOperands(built, live).open).toMatch(OPEN_REST);
      const swept = armSweep(built);
      expect(swept.ok).toBe(false);
      expect(!swept.ok && swept.reason).toMatch(OPEN_REST);
    });

    it('keys nothing from the timeline when the key would leave a declined loop open', () => {
      const document = withStudy(
        declinedFourBar(),
        study([{ jointId: 'crank', keys: [[0, 40]] }])
      );
      const executed: string[] = [];
      assemblyRuntime.setActive(true);
      assemblyRuntime.selectStudy('study');
      assemblyRuntime.setStudyTime(1);
      const element = () =>
        createElement(MotionStudyTimeline, {
          assembly: document.assembly,
          execute: (command) => {
            executed.push(command.kind);
            return true;
          }
        });
      const timeline = render(element());
      act(() => {
        assemblyRuntime.setOverride('crank', [60], 0);
      });
      fireEvent.click(screen.getByLabelText('Key at playhead'));
      expect(executed).toEqual([]);
      expect(screen.getByRole('status').textContent).toBe(
        `${LOOP} does not close at 1.00 s. ${WHY} The animation was not changed.`
      );
      // At the saved angle the loop lines up, and the key is added.
      act(() => {
        assemblyRuntime.setOverride('crank', [40], 0);
      });
      fireEvent.click(screen.getByLabelText('Key at playhead'));
      expect(executed).toEqual(['assembly.study.set']);
      timeline.unmount();
    });
  });

  it('checks the loop again when a position is named, not only when asked (review)', () => {
    const closed = fourBarDocument(grashof, 40, 1).live();
    const open = fourBarDocument(grashof, 40, 1, { tieOffset: 5 }).live();
    const executed: string[] = [];
    const statuses: [string, boolean][] = [];
    const element = (document: ProjectDocument) =>
      createElement(AssemblyPositions, {
        model: view(document),
        execute: (command) => {
          executed.push(command.kind);
          return true;
        },
        onStatus: (message, options) =>
          statuses.push([message, options?.refusal === true])
      });
    const panel = render(element(closed));
    fireEvent.click(screen.getByText('Save position'));
    // The pose opens while the name is typed (a study playing on).
    panel.rerender(element(open));
    fireEvent.keyDown(screen.getByLabelText('Position name'), {
      key: 'Enter'
    });
    expect(executed).toEqual([]);
    expect(statuses).toEqual([
      [
        'The loop of crank, coupler, rocker and tie does not close as it stands. Close it to save a position.',
        true
      ]
    ]);
  });
});
