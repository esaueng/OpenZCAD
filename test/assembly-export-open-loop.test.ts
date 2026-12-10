import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  activateConfiguration,
  addAssemblyComponents,
  addAssemblyJoint,
  addConfigurationColumn,
  addConfigurationRow,
  addPrimitiveFeature,
  createConfigurations,
  createProjectDocument,
  setConfigurationCell,
  updateAssemblyComponent
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type AssemblyFrame,
  type BodyId,
  type FeatureNode,
  type ProjectDocument,
  type Vector3
} from '@openzcad/shared';
import { solvedConfigurationRow } from '../apps/web/src/lib/sketch/parameterResolve';

/**
 * AS09 (#2898): the exact writer checks an assembly's loops against the
 * parts it places itself (`exportAssemblyPlacements`), not against what
 * the app thinks it will place. A loop open among those parts at the saved
 * values is refused by every writer, whole, with Assemble's message; a
 * part the writer leaves out does not make a loop of the rest.
 *
 * Fixture: a planar Grashof four-bar (ground 60, crank 20, coupler 70,
 * rocker 50 mm) at a 40° crank, closed at its saved values, or opened 5° at
 * the tie. Lengths mm, angles degrees.
 */

const OPEN =
  'The loop of crank, coupler, rocker and tie does not close as it stands. Close it in Assemble to export the assembly.';
const DEG = Math.PI / 180;
const v = (x: number, y: number): Vector3 => ({ x, y, z: 0 });
const frame = (origin: Vector3): AssemblyFrame => ({
  origin,
  zAxis: { x: 0, y: 0, z: 1 },
  xAxis: { x: 1, y: 0, z: 0 }
});

let adapter: ExactKernelAdapter;
beforeAll(async () => {
  adapter = await createExactKernelAdapter({
    solveConfigurationRowSketches: solvedConfigurationRow
  });
});
afterAll(() => adapter.dispose());

/** The four-bar, plus a box that is no part, with `tieOffset` at the tie. */
function fourBar(tieOffset: number) {
  const [a, b, c, d] = [20, 70, 50, 60];
  const theta = 40;
  let document = createProjectDocument('Four-bar', toUserId('user_as09'));
  const names = ['Ground', 'Crank', 'Coupler', 'Rocker', 'Spare'];
  for (const name of names)
    document = addPrimitiveFeature(document, {
      name,
      bodyName: name,
      primitiveKind: 'box',
      dimensions: { width: 2, height: 2, depth: 2 }
    });
  const bodies = document.bodyOrder;
  document = addAssemblyComponents(document, {
    components: ['ground', 'crank', 'coupler', 'rocker'].map((id, i) => ({
      componentId: id,
      name: names[i]!,
      bodyId: bodies[i]!,
      grounded: id === 'ground'
    }))
  });
  // The coupler tip: the circles about the crank tip and the rocker pivot.
  const A = v(a * Math.cos(theta * DEG), a * Math.sin(theta * DEG));
  const e = Math.hypot(d - A.x, -A.y);
  const along = (b * b - c * c + e * e) / (2 * e);
  const h = Math.sqrt(b * b - along * along);
  const [ux, uy] = [(d - A.x) / e, -A.y / e];
  const P = v(A.x + along * ux - h * uy, A.y + along * uy + h * ux);
  const coupler = Math.atan2(P.y - A.y, P.x - A.x) / DEG;
  const rocker = Math.atan2(P.y, P.x - d) / DEG;
  const joint = (
    id: string,
    parent: [string, Vector3],
    child: [string, Vector3],
    value: number
  ) => ({
    id,
    name: id,
    kind: 'revolute' as const,
    parent: { componentId: parent[0], frame: frame(parent[1]) },
    child: { componentId: child[0], frame: frame(child[1]) },
    values: [value],
    limits: [null]
  });
  for (const j of [
    joint('crank', ['ground', v(0, 0)], ['crank', v(0, 0)], theta),
    joint('coupler', ['crank', v(a, 0)], ['coupler', v(0, 0)], coupler - theta),
    joint('rocker', ['ground', v(d, 0)], ['rocker', v(0, 0)], rocker),
    joint(
      'tie',
      ['coupler', v(b, 0)],
      ['rocker', v(c, 0)],
      rocker - coupler + tieOffset
    )
  ])
    document = addAssemblyJoint(document, { joint: j });
  const rockerFeature = Object.values(document.nodes).find(
    (node): node is FeatureNode =>
      node.kind === 'feature' && node.name === 'Rocker'
  )!.featureId;
  return { document, bodies, rockerFeature };
}

/**
 * Three rows: Full and Spare build every link, Lean suppresses the
 * rocker's feature. `active` is the active row.
 */
function withRows(
  document: ProjectDocument,
  rockerFeature: FeatureNode['featureId'],
  active: 'full' | 'lean'
): ProjectDocument {
  let next = createConfigurations(document, { rowId: 'full', name: 'Full' });
  next = addConfigurationColumn(next, {
    column: { kind: 'suppression', featureId: rockerFeature }
  });
  next = addConfigurationRow(next, { rowId: 'lean', name: 'Lean' });
  next = setConfigurationCell(next, {
    rowId: 'lean',
    column: { kind: 'suppression', featureId: rockerFeature },
    value: true
  });
  next = addConfigurationRow(next, { rowId: 'spare', name: 'Spare' });
  return activateConfiguration(next, { rowId: active });
}

/** Every writer that places parts: STEP (both routes), IGES and meshes. */
function everyExport(document: ProjectDocument, ids: BodyId[]) {
  return Promise.allSettled([
    adapter.exportStep(document, ids),
    adapter.exportStepBodies(document),
    adapter.exportExact('step', document, { rowId: null, bodyIds: ids }),
    adapter.exportIges(document, ids),
    adapter.exportMesh(document, ids, { format: '3mf', deflection: 0.1 }),
    adapter.exportMesh(document, ids, {
      format: 'stl-binary',
      deflection: 0.1
    }),
    adapter.exportStl(document, ids)
  ]);
}

function expectAll(
  results: PromiseSettledResult<unknown>[],
  outcome: 'fulfilled' | typeof OPEN
) {
  for (const result of results)
    if (outcome === 'fulfilled')
      expect(
        result.status,
        result.status === 'rejected' ? String(result.reason) : ''
      ).toBe('fulfilled');
    else
      expect(String((result as PromiseRejectedResult).reason)).toContain(
        outcome
      );
}

describe('the exact writer refuses a loop it would write open (AS09, #2898)', () => {
  it('writes a closed four-bar and refuses one open at the tie', async () => {
    const closed = fourBar(0);
    expectAll(
      await everyExport(closed.document, closed.bodies.slice(0, 4)),
      'fulfilled'
    );
    const open = fourBar(5);
    expectAll(await everyExport(open.document, open.bodies), OPEN);
    // One link alone is still a part the loop places.
    await expect(
      adapter.exportStep(open.document, [open.bodies[3]!])
    ).rejects.toThrow(OPEN);
    // A body no part shows is written as before.
    await expect(
      adapter.exportStep(open.document, [open.bodies[4]!])
    ).resolves.toMatch(/^ISO-10303-21;/);
  }, 180_000);

  it('refuses whatever the document says was built, as the writer builds it', async () => {
    // Case 1: the rocker's representation is missing (a document just
    // loaded or switched); the writer builds the rocker regardless.
    const { document, bodies } = fourBar(5);
    const synced = await adapter.syncDocument(document);
    const { [bodies[3]!]: _rocker, ...rest } = synced.bodyRepresentations;
    const unbuilt: ProjectDocument = {
      ...document,
      derived: { ...synced, bodyRepresentations: rest }
    };
    expectAll(
      await Promise.allSettled([
        adapter.exportStep(unbuilt, bodies.slice(0, 3)),
        adapter.exportIges(unbuilt, bodies),
        adapter.exportMesh(unbuilt, bodies, { format: '3mf', deflection: 0.1 })
      ]),
      OPEN
    );
  }, 180_000);

  it('decides by the rows the writer builds: the active one, another, and a pin', async () => {
    const { document, bodies, rockerFeature } = fourBar(5);
    // The active row suppresses the rocker: no loop is placed, so the rest
    // is written as Assemble shows it.
    const lean = withRows(document, rockerFeature, 'lean');
    expectAll(await everyExport(lean, bodies.slice(0, 3)), 'fulfilled');
    // Case 5: Full exported from Lean builds the rocker and closes nothing.
    await expect(
      adapter.exportExact('step', lean, { rowId: 'full' })
    ).rejects.toThrow(OPEN);
    // Lean exported from Full leaves the rocker out.
    const full = withRows(document, rockerFeature, 'full');
    expectAll(await everyExport(full, bodies), OPEN);
    await expect(
      adapter.exportExact('step', full, { rowId: 'lean' })
    ).resolves.toMatchObject({ format: 'step' });
    // Case 6: the rocker pinned to Spare, which builds it: the writer
    // places it from that row, completing the loop open.
    const pinned = updateAssemblyComponent(full, {
      componentId: 'rocker',
      configurationId: 'spare'
    });
    expectAll(
      await Promise.allSettled([
        adapter.exportStep(pinned, bodies.slice(0, 4)),
        adapter.exportIges(pinned, bodies.slice(0, 4)),
        adapter.exportMesh(pinned, bodies.slice(0, 4), {
          format: 'stl-binary',
          deflection: 0.1
        })
      ]),
      OPEN
    );
    // Pinned to Lean, which builds no rocker, it is not placed: no loop.
    const leftOut = updateAssemblyComponent(full, {
      componentId: 'rocker',
      configurationId: 'lean'
    });
    for (const ids of [bodies.slice(0, 3), bodies.slice(0, 4)])
      expectAll(await everyExport(leftOut, ids), 'fulfilled');
  }, 240_000);
});
