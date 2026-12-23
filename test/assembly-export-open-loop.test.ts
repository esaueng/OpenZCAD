import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  activateConfiguration,
  addAssemblyComponents,
  addAssemblyJoint,
  addConfigurationColumn,
  addConfigurationRow,
  addPrimitiveFeature,
  addSketchConstraint,
  addSketchFeature,
  assemblyComponentBodies,
  createConfigurations,
  createProjectDocument,
  extrudeSketch,
  getLatestSketchId,
  listParameters,
  setConfigurationCell,
  setParameter,
  staleAssemblyComponents,
  transformBody,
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

/**
 * A fourth row, Bare, that suppresses the rocker's feature too. With
 * `standIn`, a boss added to a base 5 tall from a sketch 8 up fails to
 * rebuild in Bare (10 tall elsewhere), so Bare builds only as a stand-in.
 */
function withBareRow(
  document: ProjectDocument,
  rockerFeature: FeatureNode['featureId'],
  standIn = false
): ProjectDocument {
  let next = setParameter(document, { name: 'tall', expression: '10' });
  next = addPrimitiveFeature(next, {
    name: 'Base',
    bodyName: 'Base',
    primitiveKind: 'box',
    dimensions: { width: 20, height: 20, depth: 'tall' }
  });
  const base = next.bodyOrder.at(-1)!;
  next = addSketchFeature(next, {
    name: 'Boss profile',
    plane: 'XY',
    offset: 8,
    object: {
      objectKind: 'rectangle',
      width: 4,
      height: 4,
      centerX: 10,
      centerY: 10
    }
  }).document;
  next = extrudeSketch(next, {
    name: 'Boss',
    sketchId: getLatestSketchId(next)!,
    distance: 4,
    operation: 'add',
    targetBodyId: base
  }).document;
  const tall = {
    kind: 'parameter' as const,
    parameterId: listParameters(next)[0]!.parameterId
  };
  next = addConfigurationColumn(next, { column: tall });
  next = addConfigurationRow(next, { rowId: 'bare', name: 'Bare' });
  next = setConfigurationCell(next, {
    rowId: 'bare',
    column: { kind: 'suppression', featureId: rockerFeature },
    value: true
  });
  return setConfigurationCell(next, {
    rowId: 'bare',
    column: tall,
    value: standIn ? '5' : '10'
  });
}

/**
 * The parts Assemble's solve leaves out: those with no shown body, read as
 * Assemble reads the build (`useAssemblyView`), a hidden row mesh aside.
 */
async function assembleLeavesOut(document: ProjectDocument) {
  const { bodyRepresentations } = await adapter.syncDocument(document);
  return staleAssemblyComponents(
    assemblyComponentBodies(document, (bodyId) => {
      const body = bodyRepresentations[bodyId];
      return !!body && !body.consumed;
    })
  );
}

/** `document` without the part `componentId` and its joints. */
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

  it('refuses a joint between parts it writes that its poses break, through a part it leaves out', async () => {
    // Re-check of #3042: the crank–coupler joint saved after the tie, and
    // the rocker pinned to Lean, which builds none. The writer's solve
    // still poses the coupler through the rocker and the tie (main does
    // the same), so the file would hold the crank and coupler 5° apart at
    // their joint: that is written open, and refused. Assemble poses it
    // the same way (#3045): Full builds the rocker, so its solve keeps it
    // and only hides its mesh, and warns that the loop is open.
    const { document, bodies, rockerFeature } = fourBar(5, {
      couplerLast: true
    });
    const leftOut = updateAssemblyComponent(
      withRows(document, rockerFeature, 'full'),
      { componentId: 'rocker', configurationId: 'lean' }
    );
    const gap = assemblyLoopClosureGaps(
      leftOut.assembly!,
      new Map(),
      ['coupler'],
      new Set()
    ).get('coupler')!;
    expect(gap.angular).toBeGreaterThan(4 * DEG);
    expect(await assembleLeavesOut(leftOut)).not.toContain('rocker');
    expectAll(await everyExport(leftOut, bodies.slice(0, 3)), ANY_OPEN);
    // Closed at the tie, the same layout is written.
    const closed = fourBar(0, { couplerLast: true });
    expectAll(
      await everyExport(
        updateAssemblyComponent(
          withRows(closed.document, closed.rockerFeature, 'full'),
          { componentId: 'rocker', configurationId: 'lean' }
        ),
        closed.bodies.slice(0, 3)
      ),
      'fulfilled'
    );
  }, 240_000);

  it('checks the loops the writer’s own solve poses, through a part the file leaves out', async () => {
    // Review of #3042: a bypass pinned to a row that suppresses it is not
    // in the file, but the writer's solve keeps it and drives the crank to
    // 45° through it, against the crank joint's 40°: the four-bar is
    // written open. Checked on a solve without the bypass, it would close.
    const { document, bodies } = fourBar(0, { bypass: true });
    const bypassFeature = featureNamed(document, 'Bypass');
    // Built, the bypass holds the crank 5° off its joint: open, as
    // Assemble shows it. Suppressed by the active row, the four-bar closes.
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
    for (const result of await everyExport(pinned, bodies.slice(0, 4)))
      expect(String((result as PromiseRejectedResult).reason)).toMatch(
        ANY_OPEN
      );
  }, 240_000);

  it('poses without a pinned part neither the model nor its row shows, as Assemble does (#3045)', async () => {
    // The crank–coupler joint saved after the tie, Lean active (no rocker)
    // and the rocker pinned to Bare, which builds none either: Assemble's
    // solve leaves the rocker out and draws ground, crank and coupler as a
    // chain, closed. The writer posed the coupler through the rocker and
    // the tie, 5° off the crank joint, and refused it as open; it now
    // poses the chain, in scope or not.
    const { document, bodies, rockerFeature } = fourBar(5, {
      couplerLast: true
    });
    const bare = updateAssemblyComponent(
      withBareRow(withRows(document, rockerFeature, 'lean'), rockerFeature),
      { componentId: 'rocker', configurationId: 'bare' }
    );
    expect(await assembleLeavesOut(bare)).toContain('rocker');
    const chain = await adapter.exportStl(
      without(bare, 'rocker'),
      bodies.slice(0, 3)
    );
    for (const ids of [bodies.slice(0, 3), bodies.slice(0, 4)]) {
      expectAll(await everyExport(bare, ids), 'fulfilled');
      expect(await adapter.exportStl(bare, ids)).toBe(chain);
    }
    // A stand-in of Bare does not say the rocker is gone: it stays in the
    // solve, and the loop through it is refused as before.
    const standIn = updateAssemblyComponent(
      withBareRow(
        withRows(document, rockerFeature, 'lean'),
        rockerFeature,
        true
      ),
      { componentId: 'rocker', configurationId: 'bare' }
    );
    expectAll(await everyExport(standIn, bodies.slice(0, 3)), ANY_OPEN);
    // A spare made from a copy of the rocker's body, pinned to Full, which
    // builds it: Assemble adds that body to the document it solves, and
    // the jointed rocker, made from its source, stands for it there, so
    // the loop stays open. Refused, as before. (Two parts of one body
    // cannot be pinned.)
    const copied = transformBody(bare, {
      name: 'Copy',
      targetBodyId: bodies[3]!,
      translation: { x: 0, y: 0, z: 10 },
      copy: true,
      bodyName: 'Rocker copy'
    });
    // Bare and Lean suppress the copy too, so Bare builds cleanly.
    const copyColumn = {
      kind: 'suppression' as const,
      featureId: Object.values(copied.document.nodes).find(
        (node): node is FeatureNode =>
          node.kind === 'feature' && node.bodyId === copied.bodyId
      )!.featureId
    };
    let withCopy = addConfigurationColumn(copied.document, {
      column: copyColumn
    });
    for (const rowId of ['bare', 'lean'])
      withCopy = setConfigurationCell(withCopy, {
        rowId,
        column: copyColumn,
        value: true
      });
    const lent = updateAssemblyComponent(
      addAssemblyComponents(withCopy, {
        components: [
          {
            componentId: 'spare',
            name: 'spare',
            bodyId: copied.bodyId,
            grounded: true
          }
        ]
      }),
      { componentId: 'spare', configurationId: 'full' }
    );
    expect(await assembleLeavesOut(lent)).toContain('rocker');
    // Scoped: a whole-model export refuses the spare itself, which the
    // active row cannot write.
    const links = bodies.slice(0, 3);
    expectAll(
      await Promise.allSettled([
        adapter.exportStep(lent, links),
        adapter.exportIges(lent, links),
        adapter.exportMesh(lent, links, { format: '3mf', deflection: 0.1 }),
        adapter.exportStl(lent, links)
      ]),
      ANY_OPEN
    );
    // Just after a switch from Full to Lean, the document still holds
    // Full's geometry. The writer reads what each row and the model show
    // from its own builds: Full is built, lends the rocker a body, and the
    // loop is refused; without the spare, Bare leaves the rocker out and
    // the chain is written (#3102).
    const stale = async (
      document: ProjectDocument
    ): Promise<ProjectDocument> => ({
      ...document,
      derived: await adapter.syncDocument(
        activateConfiguration(document, { rowId: 'full' })
      )
    });
    const staleLent = await stale(lent);
    expectAll(
      await Promise.allSettled([
        adapter.exportStep(staleLent, links),
        adapter.exportStep(staleLent, bodies.slice(0, 4)),
        adapter.exportStl(staleLent, bodies.slice(0, 4))
      ]),
      ANY_OPEN
    );
    const staleBare = await stale(bare);
    expectAll(await everyExport(staleBare, links), 'fulfilled');
    expect(await adapter.exportStl(staleBare, links)).toBe(chain);
  }, 300_000);

  it('builds no extra row where the adapter has no row solve (#3045)', async () => {
    // The rocker pinned to Bare, out of scope, with the four-bar closed:
    // an adapter without a row solve writes the three links as before,
    // never refusing for a row it was not asked about.
    const { document, bodies, rockerFeature } = fourBar(0);
    const bare = updateAssemblyComponent(
      withBareRow(withRows(document, rockerFeature, 'lean'), rockerFeature),
      { componentId: 'rocker', configurationId: 'bare' }
    );
    const plain = await createExactKernelAdapter();
    try {
      await expect(plain.exportStep(bare, bodies.slice(0, 3))).resolves.toMatch(
        /^ISO-10303-21;/
      );
    } finally {
      plain.dispose();
    }
  }, 240_000);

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
