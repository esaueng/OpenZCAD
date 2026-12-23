import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  addAssemblyComponents,
  addSketchFeature,
  createProjectDocument,
  findSketch,
  sheetMetalBody,
  updateAssemblyComponent
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  millimetresPerUnit,
  toUserId,
  type SketchObjectData,
  type UnitSystem
} from '@openzcad/shared';
import {
  RemusKernel,
  loadRemusTranslators,
  type RemusIo
} from '../packages/kernel-adapter/src/remus-runtime';

/**
 * #2307: a metre-stored sheet with an obround relief failed STEP export to
 * millimetres. Scaling the solids ×1000 left every tolerance stamp at its
 * metre value, so a folded relief-cap edge the kernel placed 1.26e-9 m off
 * its vertex (inside its 1e-7 m stamp) read as 1.26e-6 mm against 1e-7 and
 * the writer refused it. The same part stored in centimetres or millimetres
 * exported. Every storage unit must write the same closed millimetre solid.
 */

let adapter: ExactKernelAdapter;
let io: RemusIo;
let kernel: RemusKernel;

beforeAll(async () => {
  adapter = await createExactKernelAdapter();
  io = await loadRemusTranslators();
  kernel = new RemusKernel();
}, 60_000);

afterAll(() => {
  adapter.dispose();
  kernel.free();
});

function segment(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  construction = false
): SketchObjectData {
  return { objectKind: 'line', x1, y1, x2, y2, construction };
}

/** The issue's tabbed blank and bends, given in millimetres, stored in `units`. */
function tabbedSheet(units: UnitSystem) {
  const k = 1 / millimetresPerUnit(units);
  const outline = [
    [0, 0],
    [40, 0],
    [40, 17],
    [70, 17],
    [70, 43],
    [40, 43],
    [40, 60],
    [0, 60]
  ] as const;
  const blank: SketchObjectData[] = outline.map(([x, y], i) => {
    const [nx, ny] = outline[(i + 1) % outline.length]!;
    return segment(x * k, y * k, nx * k, ny * k);
  });
  blank.push({
    objectKind: 'circle',
    radius: 2.5 * k,
    centerX: 12 * k,
    centerY: 16 * k
  });
  const lines = [
    segment(24 * k, 0, 24 * k, 60 * k, true),
    segment(39 * k, 17 * k, 39 * k, 43 * k, true)
  ];
  const { document: withSketch, sketchId } = addSketchFeature(
    createProjectDocument('Tabbed blank', toUserId('user_2307'), units),
    {
      name: 'Blank',
      planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
      objects: [...blank, ...lines]
    }
  );
  const ids = findSketch(withSketch, sketchId)!.objectIds;
  return sheetMetalBody(withSketch, {
    name: 'Sheet metal 1',
    sketchId,
    profiles: [{ all: true, sourceEntityIds: ids.slice(0, blank.length) }],
    thickness: 1.9812 * k,
    bendRadius: 2.5654 * k,
    kFactor: 0.41,
    relief: { shape: 'none' },
    fixedPoint: [10 * k, 30 * k],
    bends: [
      {
        id: 'b1',
        line: { sketchId, objectId: ids[blank.length]! },
        angleDeg: 72,
        direction: 'down',
        position: 'outside-mold-line',
        radius: 2.5654 * k,
        kFactor: 0.41
      },
      {
        id: 'b2',
        line: { sketchId, objectId: ids[blank.length + 1]! },
        angleDeg: 55,
        direction: 'up',
        position: 'centerline',
        radius: 2.921 * k,
        kFactor: 0.37,
        relief: { shape: 'obround', width: 3.429 * k, extension: 4.445 * k }
      }
    ]
  });
}

/**
 * The physical length, in millimetres, of `step`'s declared uncertainty,
 * read through the length unit the file declares for it.
 */
function uncertaintyMillimetres(step: string): number {
  const match =
    /UNCERTAINTY_MEASURE_WITH_UNIT\(\s*LENGTH_MEASURE\(\s*([^\s)]+)\s*\)\s*,\s*(#\d+)/.exec(
      step
    );
  expect(match, 'uncertainty').not.toBeNull();
  const unit = new RegExp(`^${match![2]}\\s*=\\s*(.*);\\s*$`, 'm').exec(
    step
  )![1]!;
  const perUnit = /CONVERSION_BASED_UNIT\(\s*'INCH'/.test(unit)
    ? 25.4
    : /SI_UNIT\(\s*\.MILLI\./.test(unit)
      ? 1
      : /SI_UNIT\(\s*\.CENTI\./.test(unit)
        ? 10
        : /SI_UNIT\(\s*\$/.test(unit)
          ? 1000
          : Number.NaN;
  return Number(match![1]) * perUnit;
}

/** The millimetre STEP of `units`'s sheet, read back as the file says it. */
async function exportedSolid(units: UnitSystem) {
  const { document, bodyId } = tabbedSheet(units);
  const derived = await adapter.syncDocument(document);
  expect(derived.warnings).toEqual([]);
  const step = await adapter.exportStep(document, [bodyId], { units: 'mm' });
  const uncertainty = uncertaintyMillimetres(step);
  expect(step).toMatch(/SI_UNIT\(\.MILLI\.,\.METRE\.\)/);
  const solids = kernel.deserializeSolids(
    io.importStep(new TextEncoder().encode(step))
  );
  expect(solids).toHaveLength(1);
  const solid = solids[0]!;
  const radii = [
    ...step.matchAll(/CYLINDRICAL_SURFACE\([^,]*,[^,]*,\s*([^)\s]+)\s*\)/g)
  ]
    .map((match) => Number(match[1]))
    .sort((a, b) => a - b);
  return {
    valid: kernel.validateSolid(solid),
    faces: kernel.getSolidFaces(solid).length,
    box: [...kernel.boundingBox(solid)],
    volume: kernel.volume(solid, 0.01),
    radii,
    uncertainty
  };
}

describe('sheet-metal STEP export across storage units (#2307)', () => {
  it('writes a metre-stored sheet with obround reliefs as the same closed millimetre solid as a centimetre control', async () => {
    const control = await exportedSolid('cm');
    const metre = await exportedSolid('m');
    for (const part of [control, metre]) {
      expect(part.valid).toBe(0);
      expect(part.faces).toBe(22);
      // Both bends' inner and outer radii, in physical millimetres.
      for (const radius of [2.5654, 4.5466, 2.921, 4.9022]) {
        expect(
          part.radii.some((value) => Math.abs(value - radius) < 1e-6),
          `radius ${radius} in ${part.radii.join(', ')}`
        ).toBe(true);
      }
    }
    expect(metre.radii).toHaveLength(control.radii.length);
    metre.radii.forEach((radius, i) =>
      expect(radius).toBeCloseTo(control.radii[i]!, 6)
    );
    metre.box.forEach((value, i) =>
      expect(value).toBeCloseTo(control.box[i]!, 6)
    );
    // 60 mm along the bend axes.
    expect(metre.box[4]! - metre.box[1]!).toBeCloseTo(60, 6);
    expect(
      Math.abs(metre.volume - control.volume) / control.volume
    ).toBeLessThan(1e-6);
    // The control writes as before; the metre file declares the 1e-7 m its
    // model was built to, which covers the 1.26e-9 m relief-cap residual.
    expect(control.uncertainty).toBeCloseTo(1e-7, 15);
    expect(metre.uncertainty).toBeGreaterThan(1.27e-6);
    expect(metre.uncertainty).toBeLessThanOrEqual(1e-4 * (1 + 1e-12));
  }, 120_000);

  it('declares the same physical uncertainty in a centimetre file, and an inch file as before', async () => {
    const { document, bodyId } = tabbedSheet('m');
    await adapter.syncDocument(document);
    const [mm, cm, inch] = await Promise.all(
      (['mm', 'cm', 'inch'] as const).map(async (units) =>
        uncertaintyMillimetres(
          await adapter.exportStep(document, [bodyId], { units })
        )
      )
    );
    // ×100 takes the residual to 1.26e-7 cm, past the gate: restated, and
    // the same 1e-7 m within the restatement's 1e-8 rounding headroom (the
    // millimetre stamps lose it to the kernel's maximum).
    expect(Math.abs(cm! / mm! - 1)).toBeLessThan(2e-8);
    // ×39.37 leaves it at 5e-8 in, inside the gate: nothing restated, so
    // the file is the one main wrote, at the writer's 1e-7 mm floor.
    expect(inch).toBeCloseTo(1e-7, 15);
  }, 120_000);

  it('keeps the writer floor on a metre export that already wrote', async () => {
    const manager = new CommandManager(
      createProjectDocument('Plate', toUserId('user_2307'), 'm')
    );
    manager.execute(
      commandFactories.addPrimitive({
        name: 'Plate',
        primitiveKind: 'cylinder',
        dimensions: { radius: 0.012, height: 0.002 }
      })
    );
    const document = manager.document;
    await adapter.syncDocument(document);
    const step = await adapter.exportStep(document, document.bodyOrder, {
      units: 'mm'
    });
    // The writer's own 1e-7 mm floor: no stamp was restated.
    expect(uncertaintyMillimetres(step)).toBeCloseTo(1e-7, 15);
    expect(step).toMatch(/LENGTH_MEASURE\(1\.E-0?7\)/);
  }, 120_000);
});

/** The kernel's own stamps and gap on the sheet, in metres. */
const TIGHT_STAMP = 2e-9;
const CAP_GAP_MM = 1.2606e-6;

/** Every stamped tolerance of `solid` set to `stamp`; geometry as it is. */
function restamped(owner: RemusKernel, solid: number, stamp?: number): number {
  const arena = JSON.parse(
    new TextDecoder().decode(owner.serializeSolids(new Uint32Array([solid])))
  ) as Record<'vertices' | 'edges', { tolerance: number | null }[]>;
  if (stamp !== undefined) {
    for (const entity of [...arena.vertices, ...arena.edges])
      if (entity.tolerance !== null) entity.tolerance = stamp;
  }
  return owner.deserializeSolids(
    new TextEncoder().encode(JSON.stringify(arena))
  )[0]!;
}

/**
 * `run` with the 22-face sheet built to `stamp` metres: its native solid is
 * restamped before the export scales it, so all that follows, from the
 * scale to the file, is the product's own. Returns the scaled copies too.
 */
async function withNativeStamps<T>(stamp: number, run: () => Promise<T>) {
  const scale = RemusKernel.prototype.copyAndTransformSolid;
  const copies: { owner: RemusKernel; solid: number }[] = [];
  const spy = vi
    .spyOn(RemusKernel.prototype, 'copyAndTransformSolid')
    .mockImplementation(function (this: RemusKernel, solid, matrix) {
      // The export's scale is a pure one. The build's own copies are rigid
      // moves, or enlarged about a centre to measure a volume.
      const exported = matrix[0]! > 1 && matrix[3] === 0;
      if (!exported || this.getSolidFaces(solid).length !== 22)
        return scale.call(this, solid, matrix);
      let copy = scale.call(this, restamped(this, solid, stamp), matrix);
      // One JSON pass where the gate admits it, as a restatement makes, so
      // that equal geometry is equal bytes (JSON has no negative zero).
      try {
        copy = restamped(this, copy);
      } catch {
        // Refused: the copy a restatement starts from.
      }
      copies.push({ owner: this, solid: copy });
      return copy;
    });
  try {
    const result = await run().catch((error: unknown) => error as Error);
    expect(copies).toHaveLength(1);
    return { result, copies };
  } finally {
    spy.mockRestore();
  }
}

/** The solids `step` reads back as through the paired importer. */
function reimported(step: string) {
  return [
    ...kernel.deserializeSolids(io.importStep(new TextEncoder().encode(step)))
  ].map((solid) => ({
    valid: kernel.validateSolid(solid),
    faces: kernel.getSolidFaces(solid).length
  }));
}

describe('uncertainty of restated stamps (#2307)', () => {
  const SHEET = { valid: 0, faces: 22 };

  it.each(['mm', 'cm', 'inch'] as const)(
    'covers the stamps and gap of a tightly stamped sheet in a %s file, alone and beside another body',
    async (units) => {
      const { document, bodyId } = tabbedSheet('m');
      const manager = new CommandManager(document);
      manager.execute(
        commandFactories.addPrimitive({
          name: 'Plate',
          primitiveKind: 'box',
          dimensions: { width: 0.01, height: 0.01, depth: 0.002 }
        })
      );
      const mixed = manager.document;
      for (const [bodies, solids, stamp] of [
        [[bodyId], [SHEET], TIGHT_STAMP],
        // The plate keeps the kernel's default stamp, 1e-7 m.
        [mixed.bodyOrder, [SHEET, { valid: 0, faces: 6 }], 1e-7]
      ] as const) {
        const { result } = await withNativeStamps(TIGHT_STAMP, () =>
          adapter.exportStep(mixed, [...bodies], { units })
        );
        expect(result).toBeTypeOf('string');
        const step = result as string;
        const uncertainty = uncertaintyMillimetres(step);
        expect(uncertainty).toBeGreaterThan(CAP_GAP_MM);
        expect(uncertainty).toBeGreaterThanOrEqual(stamp * 1000 * (1 - 1e-12));
        expect(reimported(step)).toEqual(solids);
      }
    },
    120_000
  );

  it('declares its own uncertainty after an export of the same arena', async () => {
    const { document, bodyId } = tabbedSheet('m');
    const options = { units: 'cm', timestamp: '2026-01-01T00:00:00Z' } as const;
    const written = vi.spyOn(
      Object.getPrototypeOf(io) as RemusIo,
      'exportStepWithOptions'
    );
    try {
      const exported = (stamp: number, from: ExactKernelAdapter) =>
        withNativeStamps(stamp, () =>
          from.exportStep(document, [bodyId], options)
        ).then(({ result }) => result);
      // Stamps the scale leaves at the number the tight ones restate to.
      const loose = await exported(TIGHT_STAMP * 100 * (1 + 1e-8), adapter);
      const tight = await exported(TIGHT_STAMP, adapter);
      // Written, refused as the plain copy, and written restated.
      const arenas = written.mock.calls.map(([arena]): unknown =>
        JSON.parse(new TextDecoder().decode(arena))
      );
      expect(arenas).toHaveLength(3);
      expect(arenas[2]).toEqual(arenas[0]);
      const fresh = await createExactKernelAdapter();
      try {
        expect(tight).toBe(await exported(TIGHT_STAMP, fresh));
      } finally {
        fresh.dispose();
      }
      expect(tight).not.toBe(loose);
      expect(reimported(tight as string)).toEqual([SHEET]);
      // And back: the plain copies' file is the one main writes.
      expect(await exported(TIGHT_STAMP * 100 * (1 + 1e-8), adapter)).toBe(
        loose
      );
    } finally {
      written.mockRestore();
    }
  }, 120_000);

  it('keeps the original refusal, and mesh exports, where stamps cannot be restated', async () => {
    const { document, bodyId } = tabbedSheet('m');
    const stl = () =>
      adapter.exportMesh(document, [bodyId], {
        format: 'stl-binary',
        deflection: 0.05,
        units: 'mm',
        angularTolerance: 0.1
      });
    // 2e-6 passes the gate as a plain copy, the path main always takes.
    const plain = await withNativeStamps(2e-6, stl);
    // 1e-6 m is below the gap in millimetres, and as 1e-3 mm past the
    // kernel's maximum stamp.
    const mesh = await withNativeStamps(1e-6, stl);
    expect(mesh.result).toBeInstanceOf(Uint8Array);
    expect(mesh.result).toEqual(plain.result);
    const step = await withNativeStamps(1e-6, () =>
      adapter.exportStep(document, [bodyId], { units: 'mm' })
    );
    expect((step.result as Error).message).toMatch(
      /arena edge \d+: end residual 0\.00000126\d* exceeds effective tolerance 0\.000001$/
    );
    // Each export's scaled copy is released with it.
    for (const { owner, solid } of [...mesh.copies, ...step.copies])
      expect(() => owner.getSolidFaces(solid)).toThrow(/invalid solid handle/);
  }, 120_000);

  // Only the uncertainty of a STEP file covers restated stamps. Every other
  // writer decides for itself, on the plain copies where they are placed: a
  // placement's own rounding can carry the gap to either side of its stamp.
  it.each([
    [1342177.28, null],
    [0, /arena edge 35: end residual 0\.000000126\d* exceeds/]
  ])(
    'leaves an IGES or STL export placed at x = %d m to its writer',
    async (x, refusal) => {
      const { document, bodyId } = tabbedSheet('m');
      const placed = updateAssemblyComponent(
        addAssemblyComponents(document, {
          components: [
            { componentId: 'c_sheet', name: 'Sheet', bodyId, grounded: true }
          ]
        }),
        {
          componentId: 'c_sheet',
          placement: {
            translation: { x, y: 0, z: 0 },
            rotation: { x: 0, y: 0, z: 0, w: 1 }
          }
        }
      );
      const writers = Object.getPrototypeOf(io) as RemusIo;
      const iges = vi.spyOn(writers, 'exportIgesBrep');
      const stl = vi.spyOn(writers, 'exportStl');
      try {
        for (const [writer, write] of [
          [iges, () => adapter.exportIges(placed, [bodyId], { units: 'cm' })],
          [
            stl,
            () =>
              adapter.exportMesh(placed, [bodyId], {
                format: 'stl-binary',
                deflection: 0.05,
                units: 'cm'
              })
          ]
        ] as const) {
          if (refusal) await expect(write()).rejects.toThrow(refusal);
          else expect((await write()).length).toBeGreaterThan(10_000);
          expect(writer).toHaveBeenCalledOnce();
          const arena = JSON.parse(
            new TextDecoder().decode(writer.mock.calls[0]![0])
          ) as Record<
            'vertices' | 'edges',
            { point?: number[]; tolerance: number | null }[]
          >;
          // The placement is in, and the stamps are the model's own numbers.
          expect(arena.vertices[0]!.point![0]! / 100).toBeGreaterThanOrEqual(x);
          for (const { tolerance } of [...arena.vertices, ...arena.edges])
            expect(tolerance ?? 0).toBeLessThan(1.0001e-7);
        }
      } finally {
        iges.mockRestore();
        stl.mockRestore();
      }
    },
    120_000
  );
});
