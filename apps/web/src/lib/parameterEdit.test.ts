import { describe, expect, it } from 'vitest';
import {
  CommandManager,
  commandFactories,
  growingHolderCommand
} from '@openzcad/command-system';
import {
  createProjectDocument,
  deleteParameter,
  setParameter
} from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import {
  parameterMinimums,
  parameterInputError,
  parameterBuildError,
  parameterBuildRefusal,
  parameterUntouchedSince
} from './parameterEdit';
import { GENERIC_REFUSAL, plainRefusal } from './refusalLanguage';

function holder() {
  const manager = new CommandManager(
    createProjectDocument('Height guard', toUserId('local'))
  );
  manager.execute(
    commandFactories.importStep({
      name: 'Source',
      artifactId: 'source',
      sourceName: 'source.step',
      stepText: 'synthetic'
    })
  );
  const section = [
    { objectKind: 'line' as const, x1: 0, y1: 0, x2: 1, y2: 0 },
    { objectKind: 'line' as const, x1: 1, y1: 0, x2: 0, y2: 1 },
    { objectKind: 'line' as const, x1: 0, y1: 1, x2: 0, y2: 0 }
  ];
  manager.execute(
    growingHolderCommand(manager.document, {
      version: 1,
      name: 'Holder',
      targetBodyId: manager.document.bodyOrder[0]!,
      axis: 'x',
      envelope: { min: { x: 0, y: 0, z: 0 }, max: { x: 60, y: 30, z: 58 } },
      cuts: [12, 48],
      center: 30,
      sourceOpening: 44,
      minimumOpening: 8.1,
      parameter: 'opening_width',
      section,
      height: {
        axis: 'z',
        cuts: [20, 21.189496],
        sourceHeight: 58,
        minimumHeight: 56.910504,
        parameter: 'holder_height',
        sections: { negative: section, positive: section }
      }
    }).command
  );
  return manager.document;
}

describe('parameter edit validation', () => {
  it('rejects a height below the measured limit without mutating the base', () => {
    const base = holder();
    const copy = structuredClone(base);
    const minimums = parameterMinimums(base);
    expect(parameterMinimums(base).holder_height).toBe(56.910504);
    for (const expression of ['50', '55', '56.910503']) {
      expect(
        parameterInputError(
          base,
          setParameter(base, { name: 'holder_height', expression }),
          minimums
        )
      ).toContain('must be at least 56.910504');
    }
    for (const expression of ['56.910504', '58', '65'])
      expect(
        parameterInputError(
          base,
          setParameter(base, { name: 'holder_height', expression }),
          minimums
        )
      ).toBeNull();
    expect(base).toEqual(copy);
  });
  it('checks driving aliases and permits recovery from an already invalid saved height', () => {
    let base = setParameter(holder(), { name: 'driver', expression: '58' });
    base = setParameter(base, { name: 'holder_height', expression: 'driver' });
    expect(
      parameterInputError(
        base,
        setParameter(base, { name: 'driver', expression: '55' }),
        parameterMinimums(base)
      )
    ).toContain('holder_height');
    base = setParameter(base, { name: 'holder_height', expression: '55' });
    expect(
      parameterInputError(
        base,
        setParameter(base, { name: 'holder_height', expression: '58' })
      )
    ).toBeNull();
  });
  it('refuses invalid expressions and failed dependent rebuilds, while allowing existing advisories', () => {
    const base = holder();
    expect(
      parameterInputError(
        base,
        setParameter(base, { name: 'holder_height', expression: 'missing' })
      )
    ).toBeTruthy();
    base.derived.warnings = ['Imported source advisory'];
    expect(
      parameterBuildError(base, {
        ...base.derived,
        warnings: ['Imported source advisory']
      })
    ).toBeNull();
    expect(
      parameterBuildError(base, {
        ...base.derived,
        warnings: ['Imported source advisory', 'Final union failed']
      })
    ).toBe('Final union failed');
    base.derived.exportableBodyIds = [base.bodyOrder.at(-1)!];
    expect(
      parameterBuildError(base, { ...base.derived, bodyRepresentations: {} })
    ).toContain('existing result body');
  });

  it('allows a new advisory delta while refusing a migrated same-text failure', () => {
    const base = holder();
    base.derived.warnings = [];
    base.derived.featureWarnings = [];
    // A new advisory (overlap merge notice, faceted curves, glyph polylines)
    // is successful work — the parameter edit must not refuse it.
    expect(
      parameterBuildError(base, {
        ...base.derived,
        warnings: [
          'Feature "Pattern": instances overlap; volume double-counted.'
        ],
        featureWarnings: [
          {
            featureId: base.featureOrder[0]!,
            featureName: 'Pattern',
            message:
              'Feature "Pattern": instances overlap; volume double-counted.',
            kind: 'advisory'
          }
        ]
      })
    ).toBeNull();
    // The same refusal text migrating between same-named features is a new
    // failure, not a pre-existing one — the Set-based gate used to hide it.
    const message = 'Feature "Union": open result.';
    const refused = (featureId: string) => ({
      featureId: featureId as never,
      featureName: 'Union',
      message,
      kind: 'refusal' as const
    });
    const migratedBase: typeof base = {
      ...base,
      derived: {
        ...base.derived,
        warnings: [message],
        featureWarnings: [refused('feat_a')]
      }
    };
    expect(
      parameterBuildError(migratedBase, {
        ...migratedBase.derived,
        warnings: [message],
        featureWarnings: [refused('feat_b')]
      })
    ).toBe(message);
    // Occurrence counting: two identical base strings excuse two, not three.
    // (No featureWarnings channel here: the legacy string fallback must count
    // too — a Set would excuse any number.)
    const doubled: typeof base = {
      ...base,
      derived: {
        ...base.derived,
        warnings: [message, message],
        featureWarnings: undefined
      }
    };
    expect(
      parameterBuildError(doubled, {
        ...doubled.derived,
        warnings: [message, message, message]
      })
    ).toBe(message);
  });
});

describe('parameterBuildRefusal', () => {
  // The kernel's loft section index counts from zero: section 1 is the
  // second station (#2329).
  const loft =
    'Feature "Loft 1": loft connection point (-7.000000, -16.000000, 20.000000) is not a vertex of section 1';

  it('refuses exactly what parameterBuildError refuses, naming a loft station from one', () => {
    const base = holder();
    base.derived.warnings = [];
    base.derived.featureWarnings = [];
    const derived = {
      ...base.derived,
      warnings: [loft],
      featureWarnings: [
        {
          featureId: base.featureOrder[0]!,
          featureName: 'Loft 1',
          message: loft,
          kind: 'build-failed' as const,
          kernelRefusal: {
            family: 'modeling' as const,
            category: 'invalid_input',
            code: 'loft_connections_refused'
          }
        }
      ]
    };
    expect(parameterBuildError(base, derived)).toBe(loft);
    expect(parameterBuildRefusal(base, derived)).toEqual({
      message:
        'Feature "Loft 1": The loft guide or connection does not meet section 2 at a corner. A connection must be a vertex of every section.',
      detail: loft
    });
    // A result from before attributed warnings has only the string.
    expect(
      parameterBuildRefusal(
        { ...base, derived: { ...base.derived, featureWarnings: undefined } },
        { ...derived, featureWarnings: undefined }
      )?.message
    ).toContain('does not meet section 2 at a corner');
    expect(
      parameterBuildRefusal(base, {
        ...derived,
        warnings: [],
        featureWarnings: []
      })
    ).toBeNull();
  });

  it('keeps an adapter sentence as written, with no detail', () => {
    const base = holder();
    base.derived.warnings = [];
    const reach =
      'Feature "Loft 1": The loft guide does not reach section 3: a guide runs from the first section to the last, through each.';
    // An adapter sentence with advice that names an edge: the general table
    // reads `edge 12` as kernel notation and says only the generic sentence,
    // so the row keeps it as written (review of #3070).
    const copy =
      'Feature "Pattern": Copy 1 misses edge 12 of its fillet. Change the spacing so every copy lands on the same edges.';
    expect(plainRefusal(copy).message).toBe(GENERIC_REFUSAL);
    // A feature named like the loft refusal is not one (review of #3070).
    const named =
      'Feature "loft connection point (0, 0, 0) is not a vertex of section 1": Copy 1 misses edge 12 of its fillet. Change the spacing so every copy lands on the same edges.';
    for (const warning of ['Final union failed', reach, copy, named]) {
      expect(
        parameterBuildRefusal(base, { ...base.derived, warnings: [warning] })
      ).toEqual({ message: warning });
    }
    base.derived.exportableBodyIds = [base.bodyOrder.at(-1)!];
    expect(
      parameterBuildRefusal(base, { ...base.derived, bodyRepresentations: {} })
    ).toEqual({
      message: 'The edit did not rebuild an existing result body.'
    });
  });
});

describe('parameterUntouchedSince', () => {
  // A parameter edit is validated against the document it was typed into. When
  // that document moves meanwhile (an assistant patch landing, an undo), the
  // edit may be re-checked on the live document only if the parameter it sets
  // still reads as it did — otherwise "try again" is the honest answer.
  it('permits a re-check when the moved document left the parameter alone', () => {
    const base = holder();
    const live = setParameter(base, { name: 'hole_diameter', expression: '5' });
    expect(parameterUntouchedSince(base, live, 'opening_width')).toBe(true);
    // Creating a parameter the moved document still lacks is also safe.
    expect(parameterUntouchedSince(base, live, 'wall')).toBe(true);
  });
  it('refuses when the moved document retyped the parameter (F05)', () => {
    const base = setParameter(holder(), { name: 'wall', expression: '3' });
    const retyped = setParameter(base, {
      name: 'wall',
      expression: '3',
      quantity: 'length'
    });
    expect(parameterUntouchedSince(base, retyped, 'wall')).toBe(false);
    expect(parameterUntouchedSince(retyped, retyped, 'wall')).toBe(true);
  });
  it('refuses when the moved document changed, created or removed the parameter', () => {
    const base = holder();
    expect(
      parameterUntouchedSince(
        base,
        setParameter(base, { name: 'opening_width', expression: '52' }),
        'opening_width'
      )
    ).toBe(false);
    expect(
      parameterUntouchedSince(
        base,
        setParameter(base, { name: 'wall', expression: '3' }),
        'wall'
      )
    ).toBe(false);
    const withWall = setParameter(base, { name: 'wall', expression: '3' });
    expect(
      parameterUntouchedSince(
        withWall,
        deleteParameter(withWall, { name: 'wall' }),
        'wall'
      )
    ).toBe(false);
  });
});
