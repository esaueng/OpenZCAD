import { describe, expect, it } from 'vitest';
import {
  addConfigurationRow,
  createConfigurations,
  createProjectDocument
} from '@openzcad/document-core';
import {
  toUserId,
  type FeatureId,
  type GeometryReadyState
} from '@openzcad/shared';
import {
  failedRowMessage,
  failedRowReason,
  standInRowMessage
} from './rowBuild';
import { drawingRowBuildOf, readDrawRow } from './evaluateDrawingRow';
import { drawRowBytes, drawRowKey } from './drawRows';

const project = (() => {
  let document = createConfigurations(
    createProjectDocument('Bracket', toUserId('test')),
    { rowId: 'row_small', name: 'Small' }
  );
  document = addConfigurationRow(document, {
    rowId: 'row_large',
    name: 'Large'
  });
  return document;
})();

describe('a drawing row’s words (#2463)', () => {
  it('says a failed row as the configuration table does, led by Failed', () => {
    expect(
      failedRowMessage(project, {
        kind: 'failed',
        rowId: 'row_large',
        stage: 'solve',
        reason: 'Pegs is Over-constrained.',
        error: Object.assign(new Error('Pegs is Over-constrained.'), {
          sketchId: 'sketch_gone',
          status: 'Over-constrained'
        })
      })
    ).toBe("Failed — Large: sketch Pegs can't be solved — over-constrained.");
    // Less the row's name, for a sentence that names it already.
    expect(
      failedRowReason(project, {
        kind: 'failed',
        rowId: 'row_large',
        stage: 'build',
        reason: 'The kernel refused the boss.',
        error: new Error('x')
      })
    ).toBe("the model can't be built — the kernel refused the boss.");
    expect(
      failedRowMessage(project, {
        kind: 'failed',
        rowId: 'row_large',
        stage: 'apply',
        reason: 'Configuration "Large": "w" is not a parameter.',
        error: new Error('x')
      })
    ).toBe(
      'Failed — Large: its values can\'t be applied — "w" is not a parameter.'
    );
  });

  it('says a stand-in row with the feature that failed in it', () => {
    expect(
      standInRowMessage(project, {
        kind: 'stand-in',
        waiting: false,
        row: {
          ...project,
          configurations: {
            ...project.configurations!,
            activeRowId: 'row_large'
          }
        },
        built: {
          bodies: {},
          failedBodies: new Map(),
          failedFeatures: ['Bore'],
          tessellations: {},
          sections: {},
          mass: {},
          standInFeatures: [
            {
              featureId: 'feature_bore' as FeatureId,
              name: 'Bore',
              message: 'The bore misses the part.'
            }
          ]
        }
      })
    ).toBe(
      "Stand-in — Large: Bore doesn't build in this configuration — the bore misses the part."
    );
  });
});

describe('readDrawRow (#2463)', () => {
  const ready = (
    warnings: GeometryReadyState['featureWarnings'] = []
  ): GeometryReadyState => ({
    bodyRepresentations: {},
    warnings: [],
    featureWarnings: warnings,
    updatedAt: '2026-12-01T00:00:00.000Z',
    analysis: 'pending'
  });

  it('reads everything a row’s views draw from one answer', () => {
    const solved = { ...project, name: 'solved by the row build' };
    const geometry = ready();
    const tessellations = { body_a: {} as never };
    const sections = { plane: { refusal: 'It misses.' } };
    const mass = {
      body_a: { status: 'unavailable', reason: 'Too many faces.' } as const
    };
    const read = readDrawRow(
      {
        kind: 'built',
        row: solved,
        waiting: false,
        geometry,
        tessellations,
        sections,
        mass
      },
      'row_large'
    );
    expect(read.kind).toBe('built');
    if (read.kind !== 'built') return;
    // One answer, read whole: its document, bodies, meshes, cuts and mass.
    expect(read.row).toBe(solved);
    expect(read.built.bodies).toBe(geometry.bodyRepresentations);
    expect(read.built.tessellations).toBe(tessellations);
    expect(read.built.sections).toBe(sections);
    expect(read.built.mass).toBe(mass);
  });

  it('reads a row the export’s classification fails as failed, with nothing else', () => {
    const read = readDrawRow(
      {
        kind: 'failed',
        stage: 'build',
        reason: 'Above cannot be solved: the edge moved.',
        sketchId: 'sketch_above',
        status: 'the edge moved',
        transient: false
      },
      'row_large'
    );
    expect(read.kind).toBe('failed');
    if (read.kind !== 'failed') return;
    expect(read.stage).toBe('build');
    expect(read.error).toMatchObject({
      sketchId: 'sketch_above',
      status: 'the edge moved'
    });
    expect('built' in read).toBe(false);
  });

  it('throws, as the worker being away does, when the solver failed this moment', () => {
    expect(() =>
      readDrawRow(
        {
          kind: 'failed',
          stage: 'solve',
          reason: 'The solver stopped.',
          transient: true
        },
        'row_large'
      )
    ).toThrow(expect.objectContaining({ workerOutage: true }) as Error);
  });

  it('reads a stand-in build’s failed features from its own record', () => {
    const result = drawingRowBuildOf({
      kind: 'stand-in',
      waiting: false,
      row: project,
      built: ready([
        {
          kind: 'build-failed',
          featureId: 'feature_rev' as FeatureId,
          featureName: 'Revolve 1',
          message: 'The angle must be greater than zero.'
        } as never
      ])
    });
    expect(result.kind).toBe('stand-in');
    if (result.kind !== 'stand-in') return;
    expect(result.built.failedFeatures).toEqual(['Revolve 1']);
    expect(result.built.standInFeatures).toEqual([
      {
        featureId: 'feature_rev',
        name: 'Revolve 1',
        message: 'The angle must be greater than zero.'
      }
    ]);
    expect(result.built.failedBodies.size).toBe(0);
    expect(result.built.bodies).toEqual({});
  });
});

describe('drawRowKey (#2463)', () => {
  it('asks again, under a new key, when a view on the row is added', () => {
    const one = drawRowKey('row_largecontent', {
      bodyIds: ['body_a' as never],
      sections: []
    });
    const same = drawRowKey('row_largecontent', {
      bodyIds: ['body_a' as never, 'body_a' as never],
      sections: []
    });
    const more = drawRowKey('row_largecontent', {
      bodyIds: ['body_a' as never, 'body_b' as never],
      sections: []
    });
    const cut = drawRowKey('row_largecontent', {
      bodyIds: ['body_a' as never],
      sections: [{ key: 'A', plane: {} as never, bodyIds: ['body_a' as never] }]
    });
    expect(same).toBe(one);
    expect(more).not.toBe(one);
    expect(cut).not.toBe(one);
  });
});

describe('drawRowBytes (#2463)', () => {
  it('counts every buffer an answer keeps, and its document, not just its bodies', () => {
    const mesh = (bytes: number) => ({
      vertices: new Float32Array(bytes / 4),
      indices: new Uint32Array(bytes / 4),
      faces: [],
      edges: [new Float32Array(bytes / 4)]
    });
    const read = {
      kind: 'built' as const,
      row: project,
      built: {
        bodies: {},
        failedBodies: new Map(),
        failedFeatures: [],
        tessellations: { body_a: mesh(4000) },
        sections: {
          cut: {
            bodies: {
              body_a: { ...mesh(8000), cutFaces: [1, 2], edgeTopology: [] }
            }
          },
          missed: { refusal: 'It misses.' }
        },
        mass: {}
      }
    };
    const nodes = Object.keys(project.nodes).length;
    // Three buffers a mesh; the cut's two faces; an allowance per node.
    expect(drawRowBytes(read)).toBe(3 * 4000 + 3 * 8000 + 2 * 8 + nodes * 1024);
  });

  it('counts a cut’s edge records and their sampled points (#2554)', () => {
    const empty = {
      vertices: new Float32Array(),
      indices: new Uint32Array(),
      faces: [],
      edges: []
    };
    const read = (edgeTopology: { points: number[] }[]) => ({
      kind: 'built' as const,
      row: project,
      built: {
        bodies: {},
        failedBodies: new Map(),
        failedFeatures: [],
        tessellations: {},
        sections: {
          cut: {
            bodies: {
              body_a: {
                ...empty,
                cutFaces: [],
                edgeTopology: edgeTopology as never
              }
            }
          }
        },
        mass: {}
      }
    });
    const bare = drawRowBytes(read([]));
    // Two edges sampled with 300 and 3 numbers: eight bytes a number, and
    // the allowance `rowBodiesBytes` gives an edge record.
    expect(
      drawRowBytes(
        read([
          { points: Array.from({ length: 300 }, () => 0) },
          { points: [0, 0, 0] }
        ])
      ) - bare
    ).toBe(2 * 256 + 303 * 8);
  });
});
