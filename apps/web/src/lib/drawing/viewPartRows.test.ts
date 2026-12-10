import { describe, expect, it } from 'vitest';
import {
  addAssemblyComponents,
  addConfigurationRow,
  addPrimitiveFeature,
  createConfigurations,
  createProjectDocument,
  transformBody,
  updateAssemblyComponent
} from '@openzcad/document-core';
import {
  IDENTITY_PLACEMENT,
  drawingViewOrientationLabel,
  toUserId,
  type AssemblyComponent,
  type BodyId,
  type DrawingAnnotation,
  type DrawingAnnotationId,
  type DrawingSheet,
  type DrawingView,
  type DrawingViewId,
  type ProjectDocument
} from '@openzcad/shared';
import {
  allPinnedPartBodies,
  keptPartRowsHeld,
  partRowBuilds,
  partRowState,
  partRowSwapper,
  sheetDrawsAnyOf,
  viewPartRowMismatches,
  type PartRowBuilds,
  type SheetPartRowSwaps
} from './viewPartRows';
import { geometryContentKey } from '../../worker/exactRebuildCache';

/**
 * #2840: a view that draws a part in another configuration than the one the
 * assembly shows it in is named, where the sheet speaks of the assembly: an
 * exploded view, or any view on a sheet with a parts list or a balloon.
 */
const plate = 'body_plate' as BodyId;
const pin = 'body_pin' as BodyId;

/** Wide (active), Narrow and Third rows; the parts as `parts` pin them. */
function project(
  parts: Partial<Record<'plate' | 'pin', string | undefined>>
): ProjectDocument {
  let document = createConfigurations(
    createProjectDocument('Rig', toUserId('test')),
    { rowId: 'wide', name: 'Wide' }
  );
  document = addConfigurationRow(document, { rowId: 'narrow', name: 'Narrow' });
  document = addConfigurationRow(document, { rowId: 'third', name: 'Third' });
  const part = (
    id: string,
    name: string,
    bodyId: BodyId,
    rowId: string | undefined
  ): AssemblyComponent => ({
    id,
    name,
    bodyId,
    grounded: true,
    placement: IDENTITY_PLACEMENT,
    ...(rowId ? { configurationId: rowId } : {})
  });
  return {
    ...document,
    bodyOrder: [plate, pin],
    assembly: {
      components: [
        part('c_plate', 'Plate', plate, parts.plate),
        part('c_pin', 'Pin', pin, parts.pin),
        part('c_pin2', 'Pin 2', pin, parts.pin)
      ],
      joints: [],
      positions: [],
      studies: []
    }
  };
}

const front = (over: Partial<DrawingView> = {}): DrawingView => ({
  viewId: 'dvw_front' as DrawingViewId,
  orientation: 'front',
  bodyIds: [plate, pin],
  centerMm: { x: 100, y: 100 },
  hiddenLines: false,
  ...over
});

const list: DrawingAnnotation = {
  annotationId: 'dann_list' as DrawingAnnotationId,
  kind: 'bom-table',
  placementMm: { x: 20, y: 20 },
  columns: ['item', 'quantity', 'part']
};

function sheet(
  views: DrawingView[],
  annotations: DrawingAnnotation[] = [list]
): Pick<DrawingSheet, 'views' | 'annotations'> {
  return { views, annotations };
}

const mismatches = (
  document: ProjectDocument,
  on: Pick<DrawingSheet, 'views' | 'annotations'>
) => viewPartRowMismatches(on, document, drawingViewOrientationLabel);

/**
 * A plate A, a body B made from it and a body C made from B; the plate's
 * part is pinned to Narrow, with Wide active. Which of them a row shows
 * the part as is not read: a view of any counts as drawing the part.
 */
function lineage(options: { bIsAPart?: boolean } = {}) {
  let document = createProjectDocument('Rig', toUserId('test'));
  document = addPrimitiveFeature(document, {
    name: 'Plate',
    bodyName: 'Plate',
    primitiveKind: 'box',
    dimensions: { width: 10, height: 10, depth: 10 }
  });
  const [a] = document.bodyOrder as [BodyId];
  const toB = transformBody(document, {
    name: 'Move',
    targetBodyId: a,
    translation: { x: 20, y: 0, z: 0 },
    copy: true,
    bodyName: 'B'
  });
  const toC = transformBody(toB.document, {
    name: 'Move again',
    targetBodyId: toB.bodyId,
    translation: { x: 20, y: 0, z: 0 },
    copy: true,
    bodyName: 'C'
  });
  document = createConfigurations(toC.document, {
    rowId: 'wide',
    name: 'Wide'
  });
  document = addConfigurationRow(document, {
    rowId: 'narrow',
    name: 'Narrow'
  });
  document = addConfigurationRow(document, { rowId: 'third', name: 'Third' });
  document = addAssemblyComponents(document, {
    components: [
      { componentId: 'c_plate', name: 'Plate', bodyId: a, grounded: true },
      ...(options.bIsAPart
        ? [
            {
              componentId: 'c_b',
              name: 'B part',
              bodyId: toB.bodyId,
              grounded: true
            }
          ]
        : [])
    ]
  });
  document = updateAssemblyComponent(document, {
    componentId: 'c_plate',
    configurationId: 'narrow'
  });
  return { document, a, b: toB.bodyId, c: toC.bodyId };
}

describe('viewPartRowMismatches (#2840)', () => {
  it('names the parts a view draws in another row, and says its Configuration can be set by hand', () => {
    const found = mismatches(project({ pin: 'narrow' }), sheet([front()]));
    expect(found).toHaveLength(1);
    expect(found[0]!.reason).toBe(
      'Front: Pin and Pin 2 show Narrow in the assembly; this view draws Wide. The view’s Configuration can be set by hand.'
    );
    // No row is offered while no row's build is known (#2856).
    expect(found[0]!.offer).toBeNull();
  });

  it('says a view whose pinned parts name different rows needs splitting', () => {
    const found = mismatches(
      project({ plate: 'third', pin: 'narrow' }),
      sheet([front()])
    );
    expect(found[0]!.reason).toBe(
      'Front: Plate shows Third and Pin and Pin 2 show Narrow in the assembly; this view draws Wide. One view draws one configuration: split it into a view for each.'
    );
    // A pinned part already drawn in the view's row still disagrees.
    const one = mismatches(
      project({ plate: 'wide', pin: 'narrow' }),
      sheet([front()])
    );
    expect(one[0]!.reason).toBe(
      'Front: Pin and Pin 2 show Narrow in the assembly; this view draws Wide. One view draws one configuration: split it into a view for each.'
    );
  });

  it('names an exploded view on a sheet with no parts list', () => {
    const found = mismatches(
      project({ pin: 'narrow' }),
      sheet([front({ exploded: true })], [])
    );
    expect(found.map((entry) => entry.reason)).toEqual([
      'Front: Pin and Pin 2 show Narrow in the assembly; this view draws Wide. An exploded view draws the active configuration only.'
    ]);
  });

  it('says nothing of a plain view on a sheet with no parts list or balloon', () => {
    expect(
      mismatches(project({ pin: 'narrow' }), sheet([front()], []))
    ).toEqual([]);
  });

  it('counts a balloon as listing the parts', () => {
    const balloon: DrawingAnnotation = {
      annotationId: 'dann_b' as DrawingAnnotationId,
      kind: 'balloon',
      viewId: 'dvw_front' as DrawingViewId,
      leader: { bodyId: pin, hash: 1 },
      componentId: 'c_pin',
      placementMm: { x: 10, y: 10 }
    };
    expect(
      mismatches(project({ pin: 'narrow' }), sheet([front()], [balloon]))
    ).toHaveLength(1);
  });

  it('says nothing of a view drawn in its parts’ row, of unpinned parts, or of a row the table no longer holds', () => {
    expect(
      mismatches(
        project({ pin: 'narrow' }),
        sheet([front({ configurationId: 'narrow' })])
      )
    ).toEqual([]);
    // Pinned to the active row: drawn as the view draws it.
    expect(mismatches(project({ pin: 'wide' }), sheet([front()]))).toEqual([]);
    expect(mismatches(project({}), sheet([front()]))).toEqual([]);
    expect(mismatches(project({ pin: 'gone' }), sheet([front()]))).toEqual([]);
    // A view that draws only the plate does not draw the pinned pin.
    expect(
      mismatches(
        project({ pin: 'narrow' }),
        sheet([front({ bodyIds: [plate] })])
      )
    ).toEqual([]);
  });

  it('names a view drawn in a row its pinned parts do not show', () => {
    const found = mismatches(
      project({ pin: 'wide' }),
      sheet([front({ configurationId: 'narrow' })])
    );
    expect(found[0]!.reason).toBe(
      'Front: Pin and Pin 2 show Wide in the assembly; this view draws Narrow. The view’s Configuration can be set by hand.'
    );
  });

  it('names a view made from another by the row of its source, and says to set that source', () => {
    const top = front({
      viewId: 'dvw_top' as DrawingViewId,
      orientation: 'top',
      parentViewId: 'dvw_front' as DrawingViewId
    });
    const found = mismatches(
      project({ pin: 'narrow' }),
      sheet([front({ bodyIds: [plate] }), top])
    );
    expect(found.map((entry) => entry.view.viewId)).toEqual(['dvw_top']);
    expect(found[0]!.reason).toBe(
      'Top: Pin and Pin 2 show Narrow in the assembly; this view draws Wide. It takes its configuration from Front, whose Configuration can be set by hand.'
    );
    // Its source drawn in Narrow: so is the view.
    expect(
      mismatches(
        project({ pin: 'narrow' }),
        sheet([front({ bodyIds: [plate], configurationId: 'narrow' }), top])
      )
    ).toEqual([]);
  });

  it('says a base view’s views draw one row together when their parts show different rows (review)', () => {
    // Front draws the plate in Wide, as it shows; Top, folded from Front,
    // draws the pin, which shows Narrow. Drawing Front in Narrow would only
    // move the mismatch to the plate.
    const top = front({
      viewId: 'dvw_top' as DrawingViewId,
      orientation: 'top',
      bodyIds: [pin],
      parentViewId: 'dvw_front' as DrawingViewId
    });
    const found = mismatches(
      project({ plate: 'wide', pin: 'narrow' }),
      sheet([front({ bodyIds: [plate], configurationId: 'wide' }), top])
    );
    expect(found.map((entry) => entry.view.viewId)).toEqual(['dvw_top']);
    expect(found[0]!.reason).toBe(
      'Top: Pin and Pin 2 show Narrow in the assembly; this view draws Wide. The views made from Front draw one configuration together: draw these parts in a view of their own.'
    );
  });

  it('reads a row this export substitutes as the active row (review)', () => {
    // Drawn in Narrow, but Narrow cannot be built and this export draws the
    // active Wide in its place: as the part shows.
    const document = project({ pin: 'wide' });
    const pinned = sheet([front({ configurationId: 'narrow' })]);
    expect(mismatches(document, pinned)).toHaveLength(1);
    expect(
      viewPartRowMismatches(pinned, document, drawingViewOrientationLabel, {
        substituted: new Set(['narrow'])
      })
    ).toEqual([]);
  });

  it('counts a view of any body made from a pinned part’s own as drawing it, at any depth and past another part’s body', () => {
    // The rounds' cases: a consumed or remade body (B), a successor a row
    // alone builds (C, on Third), and one past another part's body.
    for (const bIsAPart of [false, true]) {
      const { document, b, c } = lineage({ bIsAPart });
      for (const [bodyId, rowId, rowName] of [
        [b, undefined, 'Wide'],
        [c, 'third', 'Third']
      ] as const) {
        const found = mismatches(
          document,
          sheet([
            front({
              bodyIds: [bodyId],
              ...(rowId ? { configurationId: rowId } : {})
            })
          ])
        );
        expect(found.map((entry) => entry.reason)).toEqual([
          `Front: Plate shows Narrow in the assembly; this view draws ${rowName}. The view’s Configuration can be set by hand.`
        ]);
      }
    }
    // Drawn as its own body, the same.
    const { document, a } = lineage();
    expect(
      mismatches(document, sheet([front({ bodyIds: [a] })])).map(
        (entry) => entry.reason
      )
    ).toEqual([
      'Front: Plate shows Narrow in the assembly; this view draws Wide. The view’s Configuration can be set by hand.'
    ]);
  });

  it('holds a kept drawing whose guarded views draw any body a pinned part may be drawn as', () => {
    const { document, a, b, c } = lineage();
    const bodies = allPinnedPartBodies(document);
    expect([...bodies].sort()).toEqual([a, b, c].sort());
    expect(sheetDrawsAnyOf(sheet([front({ bodyIds: [c] })]), bodies)).toBe(
      true
    );
    expect(
      sheetDrawsAnyOf(
        sheet([front({ bodyIds: [c], exploded: true })], []),
        bodies
      )
    ).toBe(true);
    // A plain sheet is never held.
    expect(sheetDrawsAnyOf(sheet([front({ bodyIds: [c] })], []), bodies)).toBe(
      false
    );
    expect(sheetDrawsAnyOf(sheet([front({ bodyIds: [plate] })]), bodies)).toBe(
      false
    );
  });
});

/** Each view's swapped bodies as `body→row`, for compact expectations. */
function swapped(swaps: SheetPartRowSwaps): Record<string, string[]> {
  return Object.fromEntries(
    [...swaps].map(([viewId, bodies]) => [
      viewId,
      [...bodies].map(([bodyId, swap]) => `${bodyId}→${swap.rowId}`).sort()
    ])
  );
}

describe('partRowSwapper (#2840)', () => {
  const swapper = (
    document: ProjectDocument,
    options: {
      isLive?: (bodyId: BodyId) => boolean;
      explodedMatrices?: ReadonlyMap<BodyId, readonly number[]> | null;
      substituted?: ReadonlySet<string>;
    } = {}
  ) =>
    partRowSwapper(document, {
      isLive: options.isLive ?? (() => true),
      explodedMatrices: options.explodedMatrices ?? null,
      ...(options.substituted ? { substituted: options.substituted } : {})
    });

  it('draws a pinned part’s own body from its row in a view on a sheet with a parts list', () => {
    const swaps = swapper(project({ plate: 'narrow', pin: 'third' }))(
      sheet([front()])
    );
    expect(swapped(swaps)).toEqual({
      dvw_front: ['body_pin→third', 'body_plate→narrow']
    });
    // A body two parts stand for, pinned alike, is drawn for both.
    expect(
      [
        ...swaps.get('dvw_front' as DrawingViewId)!.get(pin)!.componentIds
      ].sort()
    ).toEqual(['c_pin', 'c_pin2']);
  });

  it('draws nothing from a part’s row on a plain sheet, for an unpinned part, a deleted row, the active row or a substituted row', () => {
    const plain = sheet([front()], []);
    expect(swapper(project({ plate: 'narrow' }))(plain).size).toBe(0);
    expect(swapper(project({}))(sheet([front()])).size).toBe(0);
    expect(swapper(project({ plate: 'gone' }))(sheet([front()])).size).toBe(0);
    expect(swapper(project({ plate: 'wide' }))(sheet([front()])).size).toBe(0);
    expect(
      swapper(project({ plate: 'narrow' }), {
        substituted: new Set(['narrow'])
      })(sheet([front()])).size
    ).toBe(0);
  });

  it('draws nothing from a part’s row for a body parts pin to different rows, or one an unpinned part also stands for', () => {
    const split = project({ pin: 'narrow' });
    const mixed: ProjectDocument = {
      ...split,
      assembly: {
        ...split.assembly!,
        components: split.assembly!.components.map((component) =>
          component.id === 'c_pin2'
            ? { ...component, configurationId: 'third' }
            : component
        )
      }
    };
    expect(swapped(swapper(mixed)(sheet([front()])))).toEqual({});
    const half: ProjectDocument = {
      ...split,
      assembly: {
        ...split.assembly!,
        components: split.assembly!.components.map((component) => {
          if (component.id !== 'c_pin2') return component;
          const { configurationId: _row, ...rest } = component;
          return rest;
        })
      }
    };
    expect(swapped(swapper(half)(sheet([front()])))).toEqual({});
  });

  it('skips a view on another row and an exploded view the active build does not place, and swaps in a section (PR 3)', () => {
    const document = project({ plate: 'narrow' });
    // A section cuts the part from its own row's build.
    expect(
      swapped(
        swapper(document)(
          sheet([
            front({
              section: {} as NonNullable<DrawingView['section']>
            })
          ])
        )
      )
    ).toEqual({ dvw_front: ['body_plate→narrow'] });
    expect(
      swapper(document)(sheet([front({ configurationId: 'third' })])).size
    ).toBe(0);
    // A view naming the active row draws it as the active row.
    expect(
      swapped(swapper(document)(sheet([front({ configurationId: 'wide' })])))
    ).toEqual({ dvw_front: ['body_plate→narrow'] });
    const exploded = sheet([front({ exploded: true })], []);
    expect(swapper(document)(exploded).size).toBe(0);
    expect(
      swapped(
        swapper(document, {
          explodedMatrices: new Map([[plate, [1, 0, 0, 0]]])
        })(exploded)
      )
    ).toEqual({ dvw_front: ['body_plate→narrow'] });
  });

  it('cuts nothing from a part’s row in a section of an exploded view, which places parts the cut does not (PR 3)', () => {
    const document = project({ plate: 'narrow' });
    const base = front({ exploded: true });
    const cut = front({
      viewId: 'dvw_cut' as DrawingViewId,
      section: { sourceViewId: base.viewId, label: 'A', depth: 0 }
    });
    expect(
      swapped(
        swapper(document, {
          explodedMatrices: new Map([[plate, [1, 0, 0, 0]]])
        })(sheet([base, cut], []))
      )
    ).toEqual({ dvw_front: ['body_plate→narrow'] });
  });

  it('draws nothing from a part’s row in an exploded view when a joint places it, as its pose there is solved from the active build (review)', () => {
    const document = project({ plate: 'narrow' });
    const frame = {
      origin: { x: 0, y: 0, z: 0 },
      zAxis: { x: 0, y: 0, z: 1 },
      xAxis: { x: 1, y: 0, z: 0 }
    };
    const jointed: ProjectDocument = {
      ...document,
      assembly: {
        ...document.assembly!,
        joints: [
          {
            id: 'j_fix',
            name: 'Fix',
            kind: 'rigid',
            parent: { componentId: 'c_pin', frame },
            child: { componentId: 'c_plate', frame },
            values: [],
            limits: []
          }
        ]
      }
    };
    const placed = new Map([[plate, [1, 0, 0, 0]]]);
    const exploded = sheet([front({ exploded: true })], []);
    expect(swapper(jointed, { explodedMatrices: placed })(exploded).size).toBe(
      0
    );
    // Unexploded, its pose is not drawn: drawn from its row.
    expect(swapped(swapper(jointed)(sheet([front()])))).toEqual({
      dvw_front: ['body_plate→narrow']
    });
    // Unjointed, it keeps its placement in both: drawn from its row.
    expect(
      swapped(swapper(document, { explodedMatrices: placed })(exploded))
    ).toEqual({ dvw_front: ['body_plate→narrow'] });
  });

  it('draws only the part’s own body from its row, never a body made from it', () => {
    for (const bIsAPart of [false, true]) {
      const { document, a, b, c } = lineage({ bIsAPart });
      const swap = swapper(document);
      expect(swapped(swap(sheet([front({ bodyIds: [a, b, c] })])))).toEqual({
        dvw_front: [`${a}→narrow`]
      });
    }
    // The part's own body gone from the active build: the body it is shown
    // as now is a successor, so nothing is drawn from the row.
    const { document, a, c } = lineage();
    expect(
      swapper(document, { isLive: (id) => id !== a })(
        sheet([front({ bodyIds: [c] })])
      ).size
    ).toBe(0);
  });
});

describe('partRowState (#2840)', () => {
  const viewId = 'dvw_front' as DrawingViewId;
  const balloon = (on: string, bodyId: BodyId): DrawingAnnotation => ({
    annotationId: 'dann_b' as DrawingAnnotationId,
    kind: 'balloon',
    viewId: on as DrawingViewId,
    leader: { bodyId, hash: 1 },
    componentId: 'c_plate',
    placementMm: { x: 10, y: 10 }
  });

  const plain = { exploded: false, threaded: false, holesUnread: false };

  it('is right where everything in the view on the body reads its row: dimensions, notes, balloons, hole tables and threads in a plain view', () => {
    const holes: DrawingAnnotation = {
      annotationId: 'dann_h' as DrawingAnnotationId,
      kind: 'hole-table',
      viewId,
      placementMm: { x: 1, y: 1 }
    };
    expect(partRowState(sheet([front()]), plate, plain)).toBe('right');
    expect(
      partRowState(
        sheet(
          [front()],
          [list, holes, balloon('dvw_front', plate), balloon('dvw_side', plate)]
        ),
        plate,
        { ...plain, threaded: true }
      )
    ).toBe('right');
  });

  it('is unread for a note on the paper naming the body, hole callouts its row cannot read, or a thread in an exploded view', () => {
    const paper = {
      annotationId: 'dann_p',
      kind: 'note',
      placementMm: { x: 1, y: 1 },
      leader: { bodyId: plate, hash: 2 }
    } as unknown as DrawingAnnotation;
    expect(partRowState(sheet([front()], [paper]), plate, plain)).toBe(
      'unread'
    );
    // Naming another body: right.
    expect(partRowState(sheet([front()], [paper]), pin, plain)).toBe('right');
    expect(
      partRowState(sheet([front()]), plate, { ...plain, holesUnread: true })
    ).toBe('unread');
    expect(
      partRowState(sheet([front()]), plate, {
        ...plain,
        exploded: true,
        threaded: true
      })
    ).toBe('unread');
    // Exploded with no thread: right.
    expect(
      partRowState(sheet([front()]), plate, { ...plain, exploded: true })
    ).toBe('right');
  });
});

describe('viewPartRowMismatches with parts drawn from their rows (#2840)', () => {
  const states = (state: 'right' | 'unread', bodies: BodyId[] = [pin]) =>
    new Map([
      [
        'dvw_front' as DrawingViewId,
        new Map(bodies.map((body) => [body, state]))
      ]
    ]);

  it('names nothing for a part drawn right from its row', () => {
    const document = project({ pin: 'narrow' });
    expect(
      viewPartRowMismatches(
        sheet([front()]),
        document,
        drawingViewOrientationLabel,
        {
          drawn: states('right')
        }
      )
    ).toEqual([]);
  });

  it('holds a part drawn from its row with something on it still read from the view’s row', () => {
    const document = project({ pin: 'narrow' });
    expect(
      viewPartRowMismatches(
        sheet([front()]),
        document,
        drawingViewOrientationLabel,
        {
          drawn: states('unread')
        }
      ).map((entry) => entry.reason)
    ).toEqual([
      'Front draws Pin and Pin 2 as Narrow builds them, as the assembly shows them, but a note on the paper, a hole callout or an exploded cosmetic thread on them cannot be read from that configuration for certain, so the sheet does not export.'
    ]);
  });

  it('still names a part drawn as today beside one drawn from its row', () => {
    const document = project({ plate: 'third', pin: 'narrow' });
    expect(
      viewPartRowMismatches(
        sheet([front()]),
        document,
        drawingViewOrientationLabel,
        {
          drawn: states('right')
        }
      ).map((entry) => entry.reason)
    ).toEqual([
      'Front: Plate shows Third in the assembly; this view draws Wide. The view’s Configuration can be set by hand.'
    ]);
  });
});

describe('keptPartRowsHeld (#2840, PR 3)', () => {
  const pinned = new Set([plate]);
  const states = (
    state?: 'right' | 'unread'
  ): ReadonlyMap<DrawingViewId, ReadonlyMap<BodyId, 'right' | 'unread'>> =>
    new Map(
      state ? [['dvw_front' as DrawingViewId, new Map([[plate, state]])]] : []
    );

  it('releases a kept drawing that drew each pinned body from its part’s row, all read there', () => {
    expect(keptPartRowsHeld(sheet([front()]), pinned, states('right'))).toBe(
      false
    );
  });

  it('holds one that drew a pinned body otherwise, or read something on it elsewhere', () => {
    // Drawn as the active row has it (not recorded as drawn from its row).
    expect(keptPartRowsHeld(sheet([front()]), pinned, states())).toBe(true);
    expect(keptPartRowsHeld(sheet([front()]), pinned, states('unread'))).toBe(
      true
    );
    // A section of the view drew it otherwise.
    const cut = front({
      viewId: 'dvw_cut' as DrawingViewId,
      section: { sourceViewId: 'dvw_front', label: 'A', depth: 0 } as never
    });
    expect(
      keptPartRowsHeld(sheet([front(), cut]), pinned, states('right'))
    ).toBe(true);
  });

  it('says nothing of a sheet that lists no parts, or a view drawing no pinned body', () => {
    expect(keptPartRowsHeld(sheet([front()], []), pinned, states())).toBe(
      false
    );
    expect(
      keptPartRowsHeld(sheet([front({ bodyIds: [pin] })]), pinned, states())
    ).toBe(false);
    expect(keptPartRowsHeld(sheet([front()]), new Set(), states())).toBe(false);
  });
});

describe('the row offered to a view drawing a part in another row (#2856)', () => {
  /** Each row's build as known to show `rows[rowId]`; unknown otherwise. */
  const showing =
    (rows: Record<string, BodyId[]>): PartRowBuilds =>
    (rowId) => {
      const shown = rows[rowId];
      return shown ? (bodyId) => shown.includes(bodyId) : null;
    };
  const offers = (
    document: ProjectDocument,
    on: Pick<DrawingSheet, 'views' | 'annotations'>,
    builds?: PartRowBuilds,
    options: Omit<
      NonNullable<Parameters<typeof viewPartRowMismatches>[3]>,
      'builds'
    > = {}
  ) =>
    viewPartRowMismatches(on, document, drawingViewOrientationLabel, {
      ...options,
      ...(builds ? { builds } : {})
    }).map((entry) => entry.offer);
  const toNarrow = {
    baseViewId: 'dvw_front' as DrawingViewId,
    rowId: 'narrow',
    rowName: 'Narrow'
  };
  const top = (over: Partial<DrawingView> = {}) =>
    front({
      viewId: 'dvw_top' as DrawingViewId,
      orientation: 'top',
      parentViewId: 'dvw_front' as DrawingViewId,
      ...over
    });

  it('offers the parts’ row only once it is known to build every body the view draws', () => {
    const document = project({ pin: 'narrow' });
    const on = sheet([front()]);
    expect(offers(document, on, showing({ narrow: [plate, pin] }))).toEqual([
      toNarrow
    ]);
    // Unknown: no builds read, or none of Narrow.
    expect(offers(document, on)).toEqual([null]);
    expect(offers(document, on, showing({ third: [plate, pin] }))).toEqual([
      null
    ]);
    // Known not to build the plate the view also draws.
    expect(offers(document, on, showing({ narrow: [pin] }))).toEqual([null]);
  });

  it('offers no row that replaces the body the view draws (the issue’s Wide/Narrow example)', () => {
    // The plate's part shows Narrow, where a later feature replaces its
    // body A with B: a view of A drawn in Narrow would be Not built.
    const { document, a, b } = lineage();
    const narrow = showing({ narrow: [b] });
    expect(offers(document, sheet([front({ bodyIds: [a] })]), narrow)).toEqual([
      null
    ]);
    // A view of B, which Narrow builds, is offered Narrow.
    expect(offers(document, sheet([front({ bodyIds: [b] })]), narrow)).toEqual([
      toNarrow
    ]);
  });

  it('offers a row only where every view made from the base view is drawn there too', () => {
    const document = project({ pin: 'narrow' });
    const both = sheet([front({ bodyIds: [pin] }), top({ bodyIds: [pin] })]);
    // Each view's notice offers the base view's row.
    expect(offers(document, both, showing({ narrow: [pin] }))).toEqual([
      toNarrow,
      toNarrow
    ]);
    // A view made from it draws a body Narrow does not build.
    expect(
      offers(
        document,
        sheet([front({ bodyIds: [pin] }), top({ bodyIds: [plate] })]),
        showing({ narrow: [pin] })
      )
    ).toEqual([null]);
    // A view made from it draws a part from that part's own row, Third:
    // moving the base to Narrow would name it there instead (review of
    // #2850).
    const third = project({ plate: 'third', pin: 'narrow' });
    expect(
      offers(
        third,
        sheet([front({ bodyIds: [pin] }), top({ bodyIds: [plate] })]),
        showing({ narrow: [plate, pin] }),
        {
          drawn: new Map([
            ['dvw_top' as DrawingViewId, new Map([[plate, 'right' as const]])]
          ])
        }
      )
    ).toEqual([null]);
  });

  it('offers no row to a family that draws a part from its own row now, whose move would leave the sheet out of date (review)', () => {
    // Front draws the pin from Narrow already (the swapper), and the plate,
    // pinned to Narrow too, as the active row has it.
    const document = project({ plate: 'narrow', pin: 'narrow' });
    const on = sheet([front()]);
    const narrow = showing({ narrow: [plate, pin] });
    const pinFromNarrow = new Map([
      ['dvw_front' as DrawingViewId, new Map([[pin, 'right' as const]])]
    ]);
    expect(offers(document, on, narrow)).toEqual([toNarrow]);
    expect(offers(document, on, narrow, { drawn: pinFromNarrow })).toEqual([
      null
    ]);
    const pinSwap = { rowId: 'narrow', componentIds: ['c_pin', 'c_pin2'] };
    const swapping = (...viewIds: string[]): SheetPartRowSwaps =>
      new Map(
        viewIds.map((viewId) => [
          viewId as DrawingViewId,
          new Map([[pin, pinSwap]])
        ])
      );
    expect(
      offers(document, on, narrow, {
        drawn: pinFromNarrow,
        swaps: swapping('dvw_front')
      })
    ).toEqual([null]);
    // Re-check: another base view draws the pin from Narrow too, so the
    // sheet stays fenced to it and the move is saved with the sheet current.
    const right = front({
      viewId: 'dvw_right' as DrawingViewId,
      orientation: 'right',
      bodyIds: [pin]
    });
    const both = sheet([front(), right]);
    const pinFromBoth = new Map([
      ...pinFromNarrow,
      ['dvw_right' as DrawingViewId, new Map([[pin, 'right' as const]])]
    ]);
    expect(
      offers(document, both, narrow, {
        drawn: pinFromBoth,
        swaps: swapping('dvw_front', 'dvw_right')
      })
    ).toEqual([toNarrow]);
    // But not by a view made from the same base, which moves with it.
    expect(
      offers(
        document,
        sheet([
          front(),
          { ...right, parentViewId: 'dvw_front' as DrawingViewId }
        ]),
        narrow,
        {
          drawn: pinFromBoth,
          swaps: swapping('dvw_front', 'dvw_right')
        }
      )
    ).toEqual([null]);
  });

  it('offers no row to an exploded view, a family with a section, a substituted row or a view to split', () => {
    const document = project({ pin: 'narrow' });
    const narrow = showing({ narrow: [plate, pin] });
    expect(
      offers(document, sheet([front({ exploded: true })]), narrow)
    ).toEqual([null]);
    const section = front({
      viewId: 'dvw_section' as DrawingViewId,
      section: {
        sourceViewId: 'dvw_front' as DrawingViewId
      } as DrawingView['section']
    });
    expect(
      offers(document, sheet([front(), section]), narrow).every(
        (offer) => offer === null
      )
    ).toBe(true);
    // Narrow is substituted by the active row for this export.
    expect(
      offers(document, sheet([front({ configurationId: 'third' })]), narrow, {
        substituted: new Set(['narrow'])
      })
    ).toEqual([null]);
    expect(
      offers(
        project({ plate: 'third', pin: 'narrow' }),
        sheet([front()]),
        showing({ narrow: [plate, pin], third: [plate, pin] })
      )
    ).toEqual([null]);
  });

  it('offers the active row from the model’s own build', () => {
    const document = project({ pin: 'wide' });
    expect(
      offers(
        document,
        sheet([front({ configurationId: 'narrow' })]),
        showing({ wide: [plate, pin] })
      )
    ).toEqual([{ ...toNarrow, rowId: 'wide', rowName: 'Wide' }]);
  });
});

describe('partRowBuilds (#2856)', () => {
  const { document, a, b } = lineage();
  /** Narrow's build, where B replaced A. */
  const row = {
    ...document,
    derived: {
      ...document.derived,
      bodyRepresentations: {
        [a]: { bodyId: a, consumed: true },
        [b]: { bodyId: b }
      } as unknown as ProjectDocument['derived']['bodyRepresentations']
    }
  };
  const part = (settledContentKey?: string) =>
    new Map([
      [
        'c_plate',
        {
          rowId: 'narrow',
          rowName: 'Narrow',
          bodyId: b,
          document: row,
          ...(settledContentKey ? { settledContentKey } : {})
        }
      ]
    ]);

  it('reads the bodies a settled build of the model as it stands shows', () => {
    const builds = partRowBuilds(
      document,
      part(geometryContentKey(document)),
      null
    );
    const narrow = builds('narrow')!;
    expect(narrow(a)).toBe(false);
    expect(narrow(b)).toBe(true);
    expect(builds('third')).toBeNull();
    // A view of A on a sheet with a parts list is offered nothing.
    expect(
      viewPartRowMismatches(
        sheet([front({ bodyIds: [a] })]),
        document,
        drawingViewOrientationLabel,
        { builds }
      ).map((entry) => entry.offer)
    ).toEqual([null]);
  });

  it('counts a body its row hides as not shown, in another row or the active one (review)', () => {
    // Narrow hides B through the table's body column: never drawn there.
    const set = document.configurations!;
    const hiding = (activeRowId: string): ProjectDocument => ({
      ...row,
      configurations: {
        ...set,
        activeRowId,
        columns: [...set.columns, { kind: 'body', bodyId: b }],
        rows: set.rows.map((entry) => ({
          ...entry,
          bodies: entry.id === 'narrow' ? {} : { [b]: true }
        }))
      }
    });
    const narrowRow = hiding('narrow');
    const hidden = new Map([
      ['c_plate', { ...part('k').get('c_plate')!, document: narrowRow }]
    ]);
    const model = hiding('wide');
    expect(
      partRowBuilds(
        { ...model, derived: document.derived },
        new Map([
          [
            'c_plate',
            {
              ...hidden.get('c_plate')!,
              settledContentKey: geometryContentKey({
                ...model,
                derived: document.derived
              })
            }
          ]
        ]),
        null
      )('narrow')!(b)
    ).toBe(false);
    // The active row hiding it: not shown, whatever its build holds.
    expect(
      partRowBuilds(hiding('narrow'), undefined, () => true)('narrow')!(b)
    ).toBe(false);
    expect(
      partRowBuilds(hiding('narrow'), undefined, () => true)('narrow')!(a)
    ).toBe(true);
  });

  it('knows nothing of a stand-in, a build of another state of the model, or the active row it is not told of', () => {
    expect(partRowBuilds(document, part(), null)('narrow')).toBeNull();
    expect(
      partRowBuilds(document, part('another model'), null)('narrow')
    ).toBeNull();
    expect(partRowBuilds(document, undefined, null)('wide')).toBeNull();
    const active = (bodyId: BodyId) => bodyId === a;
    const wide = partRowBuilds(document, undefined, active)('wide')!;
    expect([wide(a), wide(b)]).toEqual([true, false]);
  });
});
