import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  activateConfiguration,
  addAssemblyComponents,
  addAssemblyJoint,
  addConfigurationColumn,
  addConfigurationRow,
  addPrimitiveFeature,
  addSketchConstraint,
  createConfigurations,
  createProjectDocument,
  setConfigurationCell,
  updateAssemblyComponent
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ActiveRowOverride,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  assemblyLoopClosureGaps,
  toUserId,
  type AssemblyFrame,
  type BodyId,
  type FeatureNode,
  type ProjectDocument,
  type Vector3
} from '@openzcad/shared';
import { solvedConfigurationRow } from '../apps/web/src/lib/sketch/parameterResolve';
import { drivenSketchesDocument } from './support/driven-sketches';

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
/** Any loop's refusal, for a block whose joints the message lists. */
const ANY_OPEN =
  /does not close as it stands\. Close it in Assemble to export the assembly\./;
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

/** Boxes named `names`, each its own feature, appended to `document`. */
function withBoxes(document: ProjectDocument, names: readonly string[]) {
  for (const name of names)
    document = addPrimitiveFeature(document, {
      name,
      bodyName: name,
      primitiveKind: 'box',
      dimensions: { width: 2, height: 2, depth: 2 }
    });
  return document;
}

/** The id of the feature named `name`. */
function featureNamed(document: ProjectDocument, name: string) {
  return Object.values(document.nodes).find(
    (node): node is FeatureNode => node.kind === 'feature' && node.name === name
  )!.featureId;
}

/**
 * The four-bar's parts and joints on `links` (ground, crank, coupler,
 * rocker), with `tieOffset` at the tie. With `bypass`, a part turned 45°
 * about the crank's pivot and holding the crank rigidly, joined before the
 * crank's own joint: where the tree solve keeps it, it drives the crank
 * to 45° and the crank's joint (at 40°) closes the loop.
 */
function withLinkage(
  document: ProjectDocument,
  links: readonly BodyId[],
  tieOffset: number,
  bypass?: BodyId,
  couplerLast = false
) {
  const [a, b, c, d] = [20, 70, 50, 60];
  const theta = 40;
  const ids = ['ground', 'crank', 'coupler', 'rocker'];
  document = addAssemblyComponents(document, {
    components: [
      ...ids.map((id, i) => ({
        componentId: id,
        name: id,
        bodyId: links[i]!,
        grounded: id === 'ground'
      })),
      ...(bypass
        ? [
            {
              componentId: 'bypass',
              name: 'bypass',
              bodyId: bypass,
              grounded: false
            }
          ]
        : [])
    ]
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
    value: number | null
  ) => ({
    id,
    name: id,
    kind: value === null ? ('rigid' as const) : ('revolute' as const),
    parent: { componentId: parent[0], frame: frame(parent[1]) },
    child: { componentId: child[0], frame: frame(child[1]) },
    values: value === null ? [] : [value],
    limits: value === null ? [] : [null]
  });
  for (const j of [
    ...(bypass
      ? [
          joint('bypass', ['ground', v(0, 0)], ['bypass', v(0, 0)], 45),
          joint('hold', ['bypass', v(0, 0)], ['crank', v(0, 0)], null)
        ]
      : []),
    joint('crank', ['ground', v(0, 0)], ['crank', v(0, 0)], theta),
    joint('coupler', ['crank', v(a, 0)], ['coupler', v(0, 0)], coupler - theta),
    joint('rocker', ['ground', v(d, 0)], ['rocker', v(0, 0)], rocker),
    joint(
      'tie',
      ['coupler', v(b, 0)],
      ['rocker', v(c, 0)],
      rocker - coupler + tieOffset
    )
  ].sort((x, y) =>
    // Saved after the tie, the crank–coupler joint closes the loop.
    couplerLast ? Number(x.id === 'coupler') - Number(y.id === 'coupler') : 0
  ))
    document = addAssemblyJoint(document, { joint: j });
  return document;
}

/**
 * The four-bar, plus a box that is no part (and, with `bypass`, the
 * bypass of `withLinkage` after it), with `tieOffset` at the tie.
 */
function fourBar(
  tieOffset: number,
  options: { bypass?: boolean; couplerLast?: boolean } = {}
) {
  const document = withBoxes(
    createProjectDocument('Four-bar', toUserId('user_as09')),
    [
      'Ground',
      'Crank',
      'Coupler',
      'Rocker',
      'Spare',
      ...(options.bypass ? ['Bypass'] : [])
    ]
  );
  const bodies = document.bodyOrder;
  return {
    document: withLinkage(
      document,
      bodies.slice(0, 4),
      tieOffset,
      options.bypass ? bodies[5] : undefined,
      options.couplerLast
    ),
    bodies,
    rockerFeature: featureNamed(document, 'Rocker')
  };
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

/**
 * `document` without the part `componentId` and its joints: the assembly
 * Assemble solves when that part's row shows nothing for it.
 */
function without(document: ProjectDocument, componentId: string) {
  const set = document.assembly!;
  return {
    ...document,
    assembly: {
      ...set,
      components: set.components.filter((c) => c.id !== componentId),
      joints: set.joints.filter(
        (j) =>
          j.parent.componentId !== componentId &&
          j.child.componentId !== componentId
      )
    }
  };
}

function expectAll(
  results: PromiseSettledResult<unknown>[],
  outcome: string | RegExp
) {
  for (const result of results)
    if (outcome === 'fulfilled')
      expect(
        result.status,
        result.status === 'rejected' ? String(result.reason) : ''
      ).toBe('fulfilled');
    else
      expect(String((result as PromiseRejectedResult).reason)).toMatch(outcome);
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
    // As the issue states case 6, with Lean active: the model builds no
    // rocker to write the row's under, so the export is refused before
    // any loop is checked, and nothing is written open.
    for (const result of await everyExport(
      updateAssemblyComponent(lean, {
        componentId: 'rocker',
        configurationId: 'full'
      }),
      bodies.slice(0, 4)
    ))
      expect(String((result as PromiseRejectedResult).reason)).toMatch(
        /Assemble shows rocker in Full, but an export writes every part in the active configuration, Lean/
      );
    // Pinned to Lean, which builds no rocker, it is not placed: no loop.
    const leftOut = updateAssemblyComponent(full, {
      componentId: 'rocker',
      configurationId: 'lean'
    });
    for (const ids of [bodies.slice(0, 3), bodies.slice(0, 4)])
      expectAll(await everyExport(leftOut, ids), 'fulfilled');
  }, 240_000);

  it('poses without a pinned part whose row shows nothing, as Assemble draws it (#3045)', async () => {
    // The crank–coupler joint saved after the tie, and the rocker pinned
    // to Lean, which builds none: Assemble draws ground, crank and coupler
    // as a chain, the rocker and its joints left out. The writer poses the
    // same chain, in scope or not, rather than the coupler through the
    // rocker and the tie (5° open), so the crank–coupler joint is written
    // closed and the file is what Assemble shows.
    const { document, bodies, rockerFeature } = fourBar(5, {
      couplerLast: true
    });
    const full = withRows(document, rockerFeature, 'full');
    const leftOut = updateAssemblyComponent(full, {
      componentId: 'rocker',
      configurationId: 'lean'
    });
    const gap = assemblyLoopClosureGaps(
      leftOut.assembly!,
      new Map(),
      ['coupler'],
      new Set()
    ).get('coupler')!;
    expect(gap.angular).toBeGreaterThan(4 * DEG);
    const chain = without(leftOut, 'rocker');
    for (const ids of [bodies.slice(0, 3), bodies.slice(0, 4)]) {
      expectAll(await everyExport(leftOut, ids), 'fulfilled');
      expect(await adapter.exportStl(leftOut, ids)).toBe(
        await adapter.exportStl(chain, bodies.slice(0, 3))
      );
    }
    // Pinned to Spare, which builds it, the rocker closes the loop open as
    // Assemble shows it: refused, whether or not the file holds it.
    const spare = updateAssemblyComponent(full, {
      componentId: 'rocker',
      configurationId: 'spare'
    });
    for (const ids of [bodies.slice(0, 3), bodies.slice(0, 4)])
      expectAll(await everyExport(spare, ids), ANY_OPEN);
  }, 300_000);

  it('drives no part through a pinned part whose row shows nothing (#3045)', async () => {
    // A bypass holding the crank 5° off its joint: built, the four-bar is
    // open, as Assemble shows it. Pinned to Lean, which suppresses it,
    // Assemble leaves the bypass out and the crank sits on its own joint:
    // the four-bar closes, and the writer poses it so.
    const { document, bodies } = fourBar(0, { bypass: true });
    const bypassFeature = featureNamed(document, 'Bypass');
    const full = withRows(document, bypassFeature, 'full');
    expectAll(await everyExport(full, bodies.slice(0, 4)), ANY_OPEN);
    expectAll(
      await everyExport(
        withRows(document, bypassFeature, 'lean'),
        bodies.slice(0, 4)
      ),
      'fulfilled'
    );
    const pinned = updateAssemblyComponent(full, {
      componentId: 'bypass',
      configurationId: 'lean'
    });
    expectAll(await everyExport(pinned, bodies.slice(0, 4)), 'fulfilled');
    expect(await adapter.exportStl(pinned, bodies.slice(0, 4))).toBe(
      await adapter.exportStl(without(full, 'bypass'), bodies.slice(0, 4))
    );
  }, 300_000);

  it('counts a pinned part the export writes from the active row instead (#2463)', async () => {
    // Review of #3042: Boss is pinned to Large, which cannot be built; the
    // export chosen to write it with the active row places it from the
    // active build, so it is in the loop the file holds.
    const driven = drivenSketchesDocument();
    let document = addSketchConstraint(driven.document, {
      sketchId: driven.distanceSketch,
      constraint: {
        constraintKind: 'lock',
        point: { objectId: driven.circleId as never, point: 'center' },
        x: 30,
        y: 0
      }
    }).document;
    document = withBoxes(document, ['Ground', 'Crank', 'Coupler']);
    const links = [...document.bodyOrder.slice(-3), driven.circleBody];
    document = withLinkage(document, links, 5);
    document = updateAssemblyComponent(document, {
      componentId: 'rocker',
      configurationId: 'row_large'
    });
    const activeRowFor: ActiveRowOverride[] = [
      { componentId: 'rocker', rowId: 'row_large' }
    ];
    // Unchosen, the pinned row refuses as before.
    await expect(
      adapter.exportExact('step', document, { rowId: null, bodyIds: links })
    ).rejects.toThrow(/cannot be built/);
    expectAll(
      await Promise.allSettled([
        adapter.exportExact('step', document, {
          rowId: null,
          bodyIds: links,
          activeRowFor
        }),
        adapter.exportMesh(document, links, {
          format: '3mf',
          deflection: 0.2,
          activeRowFor
        })
      ]),
      OPEN
    );
  }, 240_000);
});
