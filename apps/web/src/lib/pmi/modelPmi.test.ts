import { describe, expect, it } from 'vitest';
import type {
  FeatureId,
  GeometryBodyRepresentation,
  ModelPmiAnnotation,
  ModelPmiId,
  ProjectDocument
} from '@openzcad/shared';
import { modelPmiProducts, resolveModelPmi } from './modelPmi';

/**
 * #2262: the workspace marks a frame out of AP242 only where the export of
 * all bodies would write its datum on another part, never on a split it
 * cannot confirm (a hidden or consumed foldered body, a part pinned to
 * another configuration row) or ahead of an earlier datum the export stops
 * at.
 */

const PLATE = 'body_plate';
const GAUGE = 'body_gauge';
const SPARE = 'body_spare';
const id = (name: string) => `pmi_${name}` as ModelPmiId;

const face = (hash: number) => ({
  topologyId: `face_${hash}`,
  hash,
  triangleStart: 0,
  triangleCount: 0,
  geometry: { surfaceType: 'plane', area: 1, center: { x: 0, y: 0, z: 0 } }
});

function representations(consumed: string[] = []) {
  const body = (bodyId: string, hash: number) => ({
    consumed: consumed.includes(bodyId),
    exportableStep: true,
    topology: { faces: [face(hash)], edges: [] }
  });
  return {
    [PLATE]: body(PLATE, 1),
    [GAUGE]: body(GAUGE, 2),
    [SPARE]: body(SPARE, 3)
  } as unknown as Record<string, GeometryBodyRepresentation>;
}

function document(
  extra: Partial<Pick<ProjectDocument, 'objectFolders' | 'assembly'>>
): ProjectDocument {
  return {
    units: 'mm',
    bodyOrder: [PLATE, GAUGE, SPARE],
    parameterOrder: [],
    featureOrder: [],
    derived: { bodyRepresentations: {}, warnings: [] },
    nodes: {
      plate: { kind: 'body', bodyId: PLATE, name: 'Datum plate' },
      gauge: { kind: 'body', bodyId: GAUGE, name: 'Gauge block' },
      spare: { kind: 'body', bodyId: SPARE, name: 'Spare' }
    },
    ...extra
  } as unknown as ProjectDocument;
}

const spareInFolder = {
  objectFolders: {
    folders: [{ id: 'f_spare', name: 'Spares', parentId: null }],
    placements: { [SPARE]: 'f_spare' }
  }
} as unknown as Pick<ProjectDocument, 'objectFolders'>;

const datum = (name: string, letter: string, bodyId: string, hash: number) =>
  ({
    pmiId: id(name),
    kind: 'datum-feature',
    face: { bodyId, hash },
    anchor: { x: 0, y: 0, z: 0 },
    letter
  }) as ModelPmiAnnotation;

const parallelism = (datums: { letter: string }[]) =>
  ({
    pmiId: id('par'),
    kind: 'feature-control-frame',
    face: { bodyId: GAUGE, hash: 2 },
    anchor: { x: 0, y: 0, z: 0 },
    characteristic: 'parallelism',
    amount: 0.1,
    datums
  }) as ModelPmiAnnotation;

describe('modelPmiProducts (#2262)', () => {
  it('splits the model when a written body sits in a folder', () => {
    expect(
      modelPmiProducts(document(spareInFolder), representations())
    ).toMatchObject({ cause: 'folders' });
  });

  it('writes one product when the only foldered body is hidden or consumed', () => {
    expect(
      modelPmiProducts(
        document(spareInFolder),
        representations(),
        (bodyId) => bodyId !== SPARE
      )
    ).toBeNull();
    expect(
      modelPmiProducts(document(spareInFolder), representations([SPARE]))
    ).toBeNull();
  });

  it('counts an assembly part on the active row, not one pinned to another row', () => {
    const assembly = (configurationId?: string) =>
      ({
        assembly: {
          components: [
            {
              id: 'cmp_spare',
              bodyId: SPARE,
              ...(configurationId ? { configurationId } : {})
            }
          ],
          joints: []
        }
      }) as unknown as Pick<ProjectDocument, 'assembly'>;
    expect(
      modelPmiProducts(document(assembly()), representations())
    ).toMatchObject({ cause: 'assembly' });
    expect(
      modelPmiProducts(document(assembly('cfg_short')), representations())
    ).toBeNull();
    // Pinned to the row that is active, the part draws the model's body.
    expect(
      modelPmiProducts(
        {
          ...document(assembly('cfg_base')),
          configurations: { columns: [], rows: [], activeRowId: 'cfg_base' }
        },
        representations()
      )
    ).toMatchObject({ cause: 'assembly' });
  });

  it('does not count a foldered body a part pinned to another row draws', () => {
    // The pinned row may leave the spare out, and then the file is one
    // product: no split is claimed.
    const doc = {
      ...document(spareInFolder),
      assembly: {
        components: [
          { id: 'cmp_spare', bodyId: SPARE, configurationId: 'cfg_short' }
        ],
        joints: []
      }
    } as unknown as ProjectDocument;
    expect(modelPmiProducts(doc, representations())).toBeNull();
  });

  it('does not count a mesh reference STEP does not write as a solid', () => {
    const bodies = {
      ...representations(),
      [SPARE]: {
        consumed: false,
        exportableStep: false,
        meshReference: true,
        topology: { faces: [face(3)], edges: [] }
      }
    } as unknown as Record<string, GeometryBodyRepresentation>;
    const placedMesh = document({
      assembly: {
        components: [{ id: 'cmp_spare', bodyId: SPARE }],
        joints: []
      }
    } as unknown as Pick<ProjectDocument, 'assembly'>);
    expect(modelPmiProducts(placedMesh, bodies)).toBeNull();
    expect(modelPmiProducts(document(spareInFolder), bodies)).toBeNull();
  });

  it('does not count a body a failed history step stands in for', () => {
    // A shell on the spare failed: its stand-in stays on screen, and the
    // export withholds it, so the other two bodies stay one product.
    const base = document({
      assembly: {
        components: [{ id: 'cmp_spare', bodyId: SPARE }],
        joints: []
      }
    } as unknown as Pick<ProjectDocument, 'assembly'>);
    const failed = {
      ...base,
      featureOrder: ['feat_shell'],
      nodes: {
        ...base.nodes,
        feat_shell: {
          kind: 'feature',
          featureId: 'feat_shell',
          name: 'Shell',
          featureKind: 'shell',
          bodyId: SPARE,
          data: { featureKind: 'shell', targetBodyId: SPARE }
        }
      },
      // As the workspace holds it: the typed warnings are the session's,
      // stripped from the document; only the text remains.
      derived: {
        bodyRepresentations: representations(),
        warnings: ['Shell failed.']
      }
    } as unknown as ProjectDocument;
    const shown = () => true;
    // Objects passes the session's failed steps: the stand-in is withheld.
    expect(
      modelPmiProducts(
        failed,
        representations(),
        shown,
        new Set(['feat_shell'] as FeatureId[])
      )
    ).toBeNull();
    // Without the record (the viewport), a build that warned claims nothing.
    expect(modelPmiProducts(failed, representations())).toBeNull();
    // An empty set is no evidence: the session gives one while its record
    // describes an older build (a units change re-wraps the same geometry
    // and warnings), so the warning text still keeps the split unclaimed.
    expect(
      modelPmiProducts(failed, representations(), shown, new Set())
    ).toBeNull();
    // A clean build with an empty record: the spare's placement is a split.
    const clean = {
      ...failed,
      derived: { ...failed.derived, warnings: [] }
    } as ProjectDocument;
    expect(
      modelPmiProducts(clean, representations(), shown, new Set())
    ).toMatchObject({ cause: 'assembly' });
  });

  it('follows a part to its body as the export does, before asking what is written', () => {
    // The part's source is hidden in the workspace but still built; a
    // visible copy made from it is not what the export places.
    const MIRROR = 'body_mirror';
    const bodies = {
      ...representations(),
      [MIRROR]: {
        consumed: false,
        exportableStep: true,
        topology: { faces: [face(4)], edges: [] }
      }
    } as unknown as Record<string, GeometryBodyRepresentation>;
    const base = document({
      assembly: {
        components: [{ id: 'cmp_spare', bodyId: SPARE }],
        joints: []
      }
    } as unknown as Pick<ProjectDocument, 'assembly'>);
    const doc = {
      ...base,
      bodyOrder: [...base.bodyOrder, MIRROR],
      nodes: {
        ...base.nodes,
        mirror: {
          kind: 'body',
          bodyId: MIRROR,
          name: 'Mirror',
          featureId: 'feat_mirror'
        },
        feat_mirror: {
          kind: 'feature',
          featureId: 'feat_mirror',
          data: { targetBodyId: SPARE }
        }
      }
    } as unknown as ProjectDocument;
    expect(
      modelPmiProducts(doc, bodies, (bodyId) => bodyId !== SPARE)
    ).toBeNull();
  });
});

describe('resolveModelPmi product scope (#2262)', () => {
  const bodies = representations();
  const products = modelPmiProducts(document(spareInFolder), bodies);

  it('names the first datum on another part', () => {
    const pmi = {
      annotations: [
        datum('a', 'A', PLATE, 1),
        datum('d', 'D', GAUGE, 2),
        parallelism([{ letter: 'D' }, { letter: 'A' }])
      ]
    };
    expect(resolveModelPmi(pmi, bodies, products).get(id('par'))).toMatchObject(
      {
        ok: true,
        productScope: { letter: 'A', slot: 1, datumBodyId: PLATE }
      }
    );
  });

  it('says nothing of a later datum while an earlier one is broken', () => {
    // Datum A's face no longer resolves: the export stops at A, so
    // choosing another B would not bring the frame back.
    const pmi = {
      annotations: [
        datum('a', 'A', GAUGE, 999),
        datum('b', 'B', PLATE, 1),
        parallelism([{ letter: 'A' }, { letter: 'B' }])
      ]
    };
    const resolution = resolveModelPmi(pmi, bodies, products).get(id('par'));
    expect(resolution).toMatchObject({ ok: true });
    expect(resolution).not.toHaveProperty('productScope');
  });

  it('says nothing when the datum is on a body the export does not write', () => {
    const hidden = modelPmiProducts(
      document(spareInFolder),
      bodies,
      (bodyId) => bodyId !== PLATE
    );
    const pmi = {
      annotations: [datum('a', 'A', PLATE, 1), parallelism([{ letter: 'A' }])]
    };
    expect(
      resolveModelPmi(pmi, bodies, hidden).get(id('par'))
    ).not.toHaveProperty('productScope');
  });
});
