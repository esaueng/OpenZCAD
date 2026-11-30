import { describe, expect, it, vi } from 'vitest';
import { commandFactories } from '@openzcad/command-system';
import {
  addSketchFeature,
  addSketchObjects,
  createProjectDocument,
  extrudeSketch,
  findSketch
} from '@openzcad/document-core';
import type {
  SketchSolveOutcome,
  SolvedSketchObject as Solved
} from '@openzcad/kernel-adapter/exact';
import {
  ownEntry,
  toUserId,
  type EntityId,
  type ProjectDocument,
  type SketchId,
  type SketchObjectData
} from '@openzcad/shared';
import type { AnyCommand } from '@openzcad/command-system';
import { FeatureBuildError } from '../featureValidation';
import {
  checkSketchEdit,
  sketchEditRaceRefusal,
  sketchEntityEditCommands,
  type SketchEditSession
} from './editing';
import { sketchEntityEditTarget } from './editTarget';

const SKETCH_ID = 'sketch_race' as SketchId;

function session(
  sketchId: string | null = SKETCH_ID,
  selectedObjectId: string | null = null
): SketchEditSession {
  return {
    mode: 'sketch' as const,
    session: { sketchId, selectedObjectId }
  };
}

describe('sketchEditRaceRefusal', () => {
  it('allows a commit when nothing moved', () => {
    const base = { projectId: 'proj_1', version: 3 };
    expect(
      sketchEditRaceRefusal(base, SKETCH_ID, { ...base }, session())
    ).toBeNull();
  });

  it('refuses with a user-facing message when the document moved mid-validate', () => {
    const base = { projectId: 'proj_1', version: 3 };
    const moved = { projectId: 'proj_1', version: 4 };
    const refusal = sketchEditRaceRefusal(base, SKETCH_ID, moved, session());
    expect(refusal).toMatch(/no change was saved/i);
  });

  it('refuses when the project, mode, sketch, or selection changed', () => {
    const base = { projectId: 'proj_1', version: 3 };
    const live = { ...base };
    const message = /no change was saved/i;
    expect(
      sketchEditRaceRefusal(
        base,
        SKETCH_ID,
        { projectId: 'proj_2', version: 3 },
        session()
      )
    ).toMatch(message);
    expect(sketchEditRaceRefusal(base, SKETCH_ID, null, session())).toMatch(
      message
    );
    expect(
      sketchEditRaceRefusal(base, SKETCH_ID, live, {
        mode: 'idle',
        session: { sketchId: SKETCH_ID, selectedObjectId: null }
      })
    ).toMatch(message);
    expect(
      sketchEditRaceRefusal(base, SKETCH_ID, live, session('sketch_other'))
    ).toMatch(message);
    // A selection move only matters for object-targeted commits.
    expect(
      sketchEditRaceRefusal(
        base,
        SKETCH_ID,
        live,
        session(SKETCH_ID, 'entity_moved'),
        'entity_pinned'
      )
    ).toMatch(message);
    expect(
      sketchEditRaceRefusal(
        base,
        SKETCH_ID,
        live,
        session(SKETCH_ID, 'entity_moved')
      )
    ).toBeNull();
  });
});

describe('sketchEntityEditTarget', () => {
  const base = { projectId: 'proj_1', version: 3 };

  it('a released drag commits its object after the selection moves on', () => {
    // Release a drag of entity_dragged: the commit captures it...
    const target = sketchEntityEditTarget(
      session(SKETCH_ID, 'entity_dragged'),
      'entity_dragged'
    );
    expect(target).toEqual({
      sketchId: SKETCH_ID,
      objectId: 'entity_dragged'
    });
    // ...and the user selects another object before the edit answers. The
    // move is still written to the dragged object, and the new selection is
    // left alone.
    const live = session(SKETCH_ID, 'entity_other');
    expect(
      sketchEditRaceRefusal(
        base,
        SKETCH_ID,
        { ...base },
        live,
        target!.raceObjectId
      )
    ).toBeNull();
    expect(live.session?.selectedObjectId).toBe('entity_other');
    // A document change in the meantime still refuses it.
    expect(
      sketchEditRaceRefusal(
        base,
        SKETCH_ID,
        { ...base, version: 4 },
        live,
        target!.raceObjectId
      )
    ).toMatch(/no change was saved/i);
  });

  it('an editor edit stays bound to the selection', () => {
    const target = sketchEntityEditTarget(session(SKETCH_ID, 'entity_a'));
    expect(target).toEqual({
      sketchId: SKETCH_ID,
      objectId: 'entity_a',
      raceObjectId: 'entity_a'
    });
    expect(
      sketchEditRaceRefusal(
        base,
        SKETCH_ID,
        { ...base },
        session(SKETCH_ID, 'entity_b'),
        target!.raceObjectId
      )
    ).toMatch(/no change was saved/i);
  });

  it('names nothing outside a sketch or without a selection', () => {
    expect(sketchEntityEditTarget(session(SKETCH_ID, null))).toBeNull();
    expect(sketchEntityEditTarget(session(null, 'entity_a'))).toBeNull();
    expect(
      sketchEntityEditTarget(
        {
          mode: 'idle',
          session: { sketchId: SKETCH_ID, selectedObjectId: null }
        },
        'entity_a'
      )
    ).toBeNull();
  });
});

describe('checkSketchEdit for a delete', () => {
  function sketchWithLine(extrude: boolean) {
    const start = createProjectDocument('Delete', toUserId('user_delete'));
    const sketched = addSketchFeature(start, {
      name: 'Profile',
      plane: 'XY',
      offset: 0,
      object: {
        objectKind: 'rectangle',
        width: 20,
        height: 12,
        centerX: 0,
        centerY: 0
      }
    });
    const lined = addSketchObjects(sketched.document, {
      sketchId: sketched.sketchId,
      objects: [{ objectKind: 'line', x1: 30, y1: 0, x2: 40, y2: 0 }]
    });
    const document = extrude
      ? extrudeSketch(lined.document, {
          name: 'Block',
          sketchId: sketched.sketchId,
          distance: 5
        }).document
      : lined.document;
    return {
      document,
      sketchId: sketched.sketchId,
      lineId: lined.objectNodeIds[0]!
    };
  }

  function deleteCommand(sketchId: SketchId, objectId: string) {
    return commandFactories.deleteSketchObject({
      sketchId,
      objectId: objectId as never
    });
  }

  it('refuses a delete that leaves a dependent feature without its body', async () => {
    const { document, sketchId, lineId } = sketchWithLine(true);
    const derive = vi.fn(
      async (next: ProjectDocument) =>
        ({ ...next.derived, warnings: [], bodyRepresentations: {} }) as never
    );
    const check = checkSketchEdit(
      document,
      sketchId,
      [deleteCommand(sketchId, lineId)],
      derive
    );
    await expect(check).rejects.toBeInstanceOf(FeatureBuildError);
    await expect(check).rejects.toThrow(
      /^Block: .*The sketch edit was not saved\.$/
    );
    // The candidate it rebuilt is the document without the line.
    const candidate = derive.mock.calls[0]![0];
    expect(
      findSketch(candidate, sketchId)!.objectIds.includes(lineId as never)
    ).toBe(false);
    // The base document is untouched.
    expect(
      findSketch(document, sketchId)!.objectIds.includes(lineId as never)
    ).toBe(true);
  });

  it('commits a delete the dependents survive, and skips the rebuild when nothing depends on the sketch', async () => {
    const dependent = sketchWithLine(true);
    const derive = vi.fn(async (next: ProjectDocument) => {
      const block = Object.keys(next.nodes).find(
        (id) =>
          next.nodes[id]?.kind === 'feature' &&
          (next.nodes[id] as { name: string }).name === 'Block'
      )!;
      const bodyId = (next.nodes[block] as { bodyId: string }).bodyId;
      return {
        ...next.derived,
        warnings: [],
        bodyRepresentations: { [bodyId]: {} }
      } as never;
    });
    await expect(
      checkSketchEdit(
        dependent.document,
        dependent.sketchId,
        [deleteCommand(dependent.sketchId, dependent.lineId)],
        derive
      )
    ).resolves.toBeDefined();
    expect(derive).toHaveBeenCalledTimes(1);

    const alone = sketchWithLine(false);
    const unused = vi.fn();
    await expect(
      checkSketchEdit(
        alone.document,
        alone.sketchId,
        [deleteCommand(alone.sketchId, alone.lineId)],
        unused
      )
    ).resolves.toBeUndefined();
    expect(unused).not.toHaveBeenCalled();
  });
});

describe('sketchEntityEditCommands keeps every requested value (#2173)', () => {
  type Spline = Extract<SketchObjectData, { objectKind: 'spline' }>;
  const SPLINE: Spline = {
    objectKind: 'spline',
    method: 'control',
    degree: 3,
    points: [
      { x: 80, y: 30 },
      { x: 60, y: 58 },
      { x: 40, y: 58 },
      { x: 20, y: 58 },
      { x: 0, y: 30 }
    ]
  };

  function run(document: ProjectDocument, commands: AnyCommand[]) {
    return commands.reduce((current, command) => {
      command.validate(current);
      return command.apply(current);
    }, document);
  }

  /**
   * The issue's outline: a right side line whose top end is locked at
   * (80, 30), joined by Coincident to Point 1 of an open cubic control
   * spline whose interior points nothing constrains.
   */
  function fixture() {
    const start = createProjectDocument('Spline', toUserId('user_spline'));
    const sketched = addSketchFeature(start, {
      name: 'Outline',
      plane: 'XY',
      offset: 0,
      object: { objectKind: 'line', x1: 80, y1: 0, x2: 80, y2: 30 }
    });
    const sketchId = sketched.sketchId;
    const splined = addSketchObjects(sketched.document, {
      sketchId,
      objects: [SPLINE]
    });
    const [lineId, splineId] = findSketch(
      splined.document,
      sketchId
    )!.objectIds;
    const document = run(splined.document, [
      commandFactories.addSketchConstraint({
        sketchId,
        constraint: {
          constraintKind: 'coincident',
          a: { objectId: lineId!, point: 'end' },
          b: { objectId: splineId!, point: 'start' }
        }
      }),
      commandFactories.addSketchConstraint({
        sketchId,
        constraint: {
          constraintKind: 'lock',
          point: { objectId: lineId!, point: 'end' },
          x: 80,
          y: 30
        }
      })
    ]);
    return { document, sketchId, lineId: lineId!, splineId: splineId! };
  }

  /**
   * Stands in for the solver: the locked, coincident endpoint returns to
   * (80, 30) and every other point stays where the edit put it, `jitter`
   * being the noise a converged solve leaves on the free points.
   */
  function lockedEndpointSolve(jitter = 0) {
    return vi.fn(async (document: ProjectDocument, sketchId: SketchId) => {
      const objects = findSketch(document, sketchId)!.objectIds.flatMap<Solved>(
        (objectId) => {
          const node = ownEntry(document.nodes, objectId);
          if (node?.kind !== 'sketch-object') return [];
          const data = node.data;
          if (data.objectKind === 'spline') {
            return [
              {
                objectId,
                kind: 'spline' as const,
                closed: false,
                points: data.points.map((point, index) =>
                  index === 0
                    ? { x: 80, y: 30 }
                    : {
                        x: Number(point.x) + jitter,
                        y: Number(point.y) + jitter
                      }
                )
              }
            ];
          }
          if (data.objectKind === 'line') {
            return [
              {
                objectId,
                kind: 'line' as const,
                x1: Number(data.x1),
                y1: Number(data.y1),
                x2: 80,
                y2: 30
              }
            ];
          }
          return [];
        }
      );
      const outcome: SketchSolveOutcome = {
        classification: 'solved',
        converged: true,
        iterations: 3,
        maxResidual: 1e-12,
        rolledBack: false,
        dof: { dof: 0, rank: 4, numParams: 4, numEquations: 4 },
        constraintResiduals: [],
        objects
      };
      return outcome;
    });
  }

  function withPoint(
    data: Spline,
    index: number,
    point: { x: number; y: number }
  ): Spline {
    return {
      ...data,
      points: data.points.map((at, i) => (i === index ? point : at))
    };
  }

  function splinePoints(document: ProjectDocument, splineId: EntityId) {
    const node = ownEntry(document.nodes, splineId);
    return node?.kind === 'sketch-object' && node.data.objectKind === 'spline'
      ? node.data.points
      : [];
  }

  it('refuses a constrained endpoint edit the solve restores, naming the point', async () => {
    const { document, sketchId, splineId } = fixture();
    // Step 2 of the repro: the free interior point is accepted first.
    const interior = withPoint(SPLINE, 1, { x: 60, y: 71 });
    const edited = run(
      document,
      await sketchEntityEditCommands(
        document,
        sketchId,
        splineId,
        interior,
        lockedEndpointSolve()
      )
    );
    expect(splinePoints(edited, splineId)[1]).toEqual({ x: 60, y: 71 });
    // Step 3: Point 1 Y from 30 to 36 mm; the lock holds it at 30.
    await expect(
      sketchEntityEditCommands(
        edited,
        sketchId,
        splineId,
        withPoint(interior, 0, { x: 80, y: 36 }),
        lockedEndpointSolve()
      )
    ).rejects.toThrow(
      'A constraint controls Point 1 Y: it stays at 30 mm, not the requested 36 mm. Edit or remove that constraint; no change was saved.'
    );
  });

  it('does not print a requested value that rounds to the kept one', async () => {
    const { document, sketchId, splineId } = fixture();
    await expect(
      sketchEntityEditCommands(
        document,
        sketchId,
        splineId,
        withPoint(SPLINE, 0, { x: 80, y: 30.00001 }),
        lockedEndpointSolve()
      )
    ).rejects.toThrow(
      'A constraint controls Point 1 Y: the requested value was not kept. Edit or remove that constraint; no change was saved.'
    );
  });

  it('applies a free interior point edit after one solve', async () => {
    const { document, sketchId, splineId } = fixture();
    const solve = lockedEndpointSolve();
    const commands = await sketchEntityEditCommands(
      document,
      sketchId,
      splineId,
      withPoint(SPLINE, 1, { x: 60, y: 71 }),
      solve
    );
    // No held retry: the free solve kept everything that was asked for.
    expect(solve).toHaveBeenCalledTimes(1);
    expect(splinePoints(run(document, commands), splineId)).toEqual([
      { x: 80, y: 30 },
      { x: 60, y: 71 },
      { x: 40, y: 58 },
      { x: 20, y: 58 },
      { x: 0, y: 30 }
    ]);
  });

  it('counts a point the solve lands within the model length tolerance as applied', async () => {
    const { document, sketchId, splineId } = fixture();
    const solve = lockedEndpointSolve(4e-7);
    const commands = await sketchEntityEditCommands(
      document,
      sketchId,
      splineId,
      withPoint(SPLINE, 1, { x: 60, y: 71 }),
      solve
    );
    expect(solve).toHaveBeenCalledTimes(1);
    const point = splinePoints(run(document, commands), splineId)[1]!;
    expect(Number(point.y)).toBeCloseTo(71, 6);
  });

  it('refuses a held scalar edit with the unchanged message', async () => {
    const { document, sketchId, lineId } = fixture();
    await expect(
      sketchEntityEditCommands(
        document,
        sketchId,
        lineId,
        { objectKind: 'line', x1: 80, y1: 0, x2: 80, y2: 36 },
        lockedEndpointSolve()
      )
    ).rejects.toThrow(
      'A constraint controls a value you changed. Edit its dimension below or remove that constraint; no change was saved.'
    );
  });

  it('applies a free scalar edit unchanged', async () => {
    const { document, sketchId, lineId } = fixture();
    const solve = lockedEndpointSolve();
    const commands = await sketchEntityEditCommands(
      document,
      sketchId,
      lineId,
      { objectKind: 'line', x1: 70, y1: 0, x2: 80, y2: 30 },
      solve
    );
    expect(solve).toHaveBeenCalledTimes(1);
    const line = ownEntry(run(document, commands).nodes, lineId);
    expect(line?.kind === 'sketch-object' && line.data).toMatchObject({
      x1: 70,
      y1: 0,
      x2: 80,
      y2: 30
    });
  });
});
