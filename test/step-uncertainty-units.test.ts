import { afterAll, beforeAll, expect, it } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import { createProjectDocument } from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import { toUserId, type UnitSystem } from '@openzcad/shared';

/**
 * #2324: the STEP writer declares one global length uncertainty, 1e-7 mm.
 * Restating the file's length unit once left the number alone, so a metre
 * file declared 1e-7 m — 100 nm, twice the thickness of a 50 nm shim, whose
 * faces a reader was then told to treat as coincident.
 *
 * These read the exported file independently of the writer: follow the
 * representation context to its uncertainty, resolve the unit that
 * uncertainty names, and compare the physical length in millimetres.
 */

let kernel: ExactKernelAdapter;

beforeAll(async () => {
  kernel = await createExactKernelAdapter();
});

afterAll(() => {
  kernel.dispose();
});

/** An 8 × 5 mm plate 50 nm thick, in a millimetre document. */
function shimDocument() {
  const manager = new CommandManager(
    createProjectDocument('Shim', toUserId('user_shim'), 'mm')
  );
  manager.execute(
    commandFactories.addPrimitive({
      name: 'Shim',
      primitiveKind: 'box',
      dimensions: { width: 8, height: 5, depth: 0.00005 }
    })
  );
  return manager.document;
}

function entity(step: string, id: string): string {
  const line = new RegExp(`^${id}\\s*=\\s*(.*);\\s*$`, 'm').exec(step);
  expect(line, `entity ${id}`).not.toBeNull();
  return line![1]!;
}

/** Millimetres per number in the STEP length unit `id`. */
function unitMillimetres(step: string, id: string): number {
  const unit = entity(step, id);
  const si = /SI_UNIT\(\s*(\$|\.\w+\.)\s*,\s*\.METRE\.\s*\)/.exec(unit);
  if (si && /LENGTH_UNIT\(\s*\)/.test(unit)) {
    const prefix = { $: 1000, '.CENTI.': 10, '.MILLI.': 1 }[si[1]!];
    expect(prefix, `SI prefix ${si[1]}`).toBeDefined();
    return prefix!;
  }
  const conversion = /CONVERSION_BASED_UNIT\(\s*'[^']*'\s*,\s*(#\d+)\s*\)/.exec(
    unit
  );
  expect(conversion, `length unit ${unit}`).not.toBeNull();
  const measure = /LENGTH_MEASURE\(\s*([^\s)]+)\s*\)\s*,\s*(#\d+)/.exec(
    entity(step, conversion![1]!)
  );
  return Number(measure![1]) * unitMillimetres(step, measure![2]!);
}

/** The file's global length uncertainty: its literal and its millimetres. */
function globalUncertainty(step: string) {
  const context = /GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT\(\(\s*(#\d+)\s*\)\)/g;
  const ids = [...step.matchAll(context)].map((match) => match[1]!);
  expect(new Set(ids).size).toBe(1);
  const measure =
    /^UNCERTAINTY_MEASURE_WITH_UNIT\(\s*LENGTH_MEASURE\(\s*([^\s)]+)\s*\)\s*,\s*(#\d+)\s*,/.exec(
      entity(step, ids[0]!)
    );
  expect(measure).not.toBeNull();
  const literal = measure![1]!;
  return {
    literal,
    millimetres: Number(literal) * unitMillimetres(step, measure![2]!)
  };
}

it.each<[UnitSystem, string | null]>([
  ['mm', '1.E-7'],
  ['cm', '1.E-8'],
  ['m', '1.E-10'],
  // 1e-7 / 25.4 has no exact decimal; it is the correctly rounded quotient.
  ['inch', null]
])(
  'declares the same 0.1 nm uncertainty in a %s STEP file',
  async (units, literal) => {
    const document = shimDocument();
    const step = await kernel.exportStep(document, [...document.bodyOrder], {
      units
    });
    const uncertainty = globalUncertainty(step);
    if (literal) expect(uncertainty.literal).toBe(literal);
    expect(uncertainty.millimetres / 1e-7).toBeCloseTo(1, 12);
    // The 50 nm shim stays 500× its file's coincidence distance.
    expect(uncertainty.millimetres).toBeLessThan(0.00005 / 100);
  },
  60_000
);

// #2511 review: a file name that spells an uncertainty entity reaches the
// STEP HEADER verbatim; only the DATA section's uncertainty is restated.
it.each([
  'UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-07), #1, example).step',
  'UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(unknown), #1, example).step'
])(
  'keeps the file name %s in a metre STEP header',
  async (fileName) => {
    const document = shimDocument();
    const step = await kernel.exportStep(document, [...document.bodyOrder], {
      units: 'm',
      fileName
    });
    const header = step.slice(0, step.search(/^DATA;\s*$/m));
    expect(header).toContain(`FILE_NAME('${fileName}',`);
    expect(globalUncertainty(step).literal).toBe('1.E-10');
  },
  60_000
);
