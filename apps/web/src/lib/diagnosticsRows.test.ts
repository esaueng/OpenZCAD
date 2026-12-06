import { describe, expect, it } from 'vitest';
import type { FeatureWarning } from '@openzcad/shared';
import {
  presentedDiagnostics,
  shownFeatureWarnings,
  warningCountText,
  warningNoteCount
} from './diagnosticsRows';

const featureId = 'feat_1' as FeatureWarning['featureId'];

describe('presented diagnostics', () => {
  it('drops suppressed features instead of counting them as warnings', () => {
    const message = 'Feature "Boss": Suppressed; skipped during exact rebuild.';
    expect(
      presentedDiagnostics(
        [message],
        [{ featureId, featureName: 'Boss', message, kind: 'suppressed' }]
      )
    ).toEqual([]);
  });

  it('still drops suppressed features once the committed state strips their attribution', () => {
    // A committed document's derived state carries `warnings` but not
    // `featureWarnings`; the session's attribution record holds those.
    const message = 'Feature "Boss": Suppressed; skipped during exact rebuild.';
    const committed = { warnings: [message] };
    const attribution = {
      derived: committed,
      featureWarnings: [
        {
          featureId,
          featureName: 'Boss',
          message,
          kind: 'suppressed' as const
        }
      ]
    };
    expect(
      presentedDiagnostics(
        committed.warnings,
        shownFeatureWarnings(committed, attribution)
      )
    ).toEqual([]);
    // A record taken from other derived state does not describe this one.
    expect(
      shownFeatureWarnings({ warnings: [message] }, attribution)
    ).toBeUndefined();
  });

  it('names the feature and says what a missing target means', () => {
    const [row] = presentedDiagnostics([
      'Feature "Extrude": Stored cut target body_cd3e23ce-8b05-4e17-af93-0054f6e7be09 is unavailable.'
    ]);
    expect(row).toMatchObject({
      featureName: 'Extrude',
      message: 'The body this feature cuts into no longer exists.'
    });
    expect(row?.detail).toContain('body_cd3e23ce');
  });

  it('says what an unavailable boolean target means, without its id', () => {
    const [row] = presentedDiagnostics([
      'Feature "Union boss": Boolean target body_fcbbf6c2-1d2e-4f50-8a9b-0c1d2e3f4a5b is unavailable.'
    ]);
    expect(row).toMatchObject({
      featureName: 'Union boss',
      message:
        'A body this feature combines is not built at this point in history.'
    });
    expect(row?.message).not.toMatch(/body_/);
  });

  it('translates a kernel sentence and keeps it as detail', () => {
    const [row] = presentedDiagnostics([
      'Feature "Subtract": exact-only policy: the exact boolean pipeline could not produce this result and the approximate fallback was declined'
    ]);
    expect(row?.featureName).toBe('Subtract');
    expect(row?.message).toBe('The exact kernel could not build this result.');
    expect(row?.detail).toContain('exact-only policy');
  });

  it('scrubs internal ids out of adapter sentences without losing the sentence', () => {
    const [row] = presentedDiagnostics([
      'Feature "Sketch 02": Face sketch cannot attach because source body body_0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b is unavailable at the sketch\'s history position.'
    ]);
    expect(row?.message).toBe(
      "Face sketch cannot attach because source body is unavailable at the sketch's history position."
    );
  });

  it('passes a plain adapter sentence through untouched', () => {
    const text =
      'Feature "Union": Union does not fill empty space. The selected solids form 2 disconnected groups.';
    const [row] = presentedDiagnostics([text]);
    expect(row).toEqual({
      key: text,
      featureName: 'Union',
      message:
        'Union does not fill empty space. The selected solids form 2 disconnected groups.'
    });
  });

  it('lists a forked history on the later branch (ADR-025)', () => {
    const message =
      'Feature "Offset face": Builds on an earlier state of “Union 1” that “Fillet 3” already replaced; this branches the history.';
    expect(
      presentedDiagnostics(
        [message],
        [
          {
            featureId,
            featureName: 'Offset face',
            message,
            kind: 'history-fork'
          }
        ]
      )
    ).toEqual([
      {
        key: message,
        featureName: 'Offset face',
        message:
          'Builds on an earlier state of “Union 1” that “Fillet 3” already replaced; this branches the history.'
      }
    ]);
  });
});

describe('presented diagnostics carry the kernel category', () => {
  const message =
    'Feature "Weld": exact-only policy: the exact boolean pipeline could ' +
    'not produce this result';

  it('classifies a row from the rebuild record, not from its words', () => {
    const [row] = presentedDiagnostics(
      [message],
      [
        {
          featureId,
          featureName: 'Weld',
          message,
          kind: 'build-failed',
          kernelRefusal: {
            family: 'boolean',
            operation: 'fuse',
            category: 'quality_refused',
            code: 'exact_only_unattainable'
          }
        }
      ]
    );
    expect(row).toMatchObject({
      featureName: 'Weld',
      category: 'quality_refused'
    });
  });

  it('leaves an uncategorised row uncategorised', () => {
    const [row] = presentedDiagnostics(
      [message],
      [{ featureId, featureName: 'Weld', message, kind: 'build-failed' }]
    );
    expect(row?.category).toBeUndefined();
  });

  /**
   * A resource limit and an unsupported domain are different stories, and the
   * row now tells them apart from the same kernel sentence.
   */
  it('gives two categories two sentences for one kernel sentence', () => {
    const rowFor = (category: string) =>
      presentedDiagnostics(
        [message],
        [
          {
            featureId,
            featureName: 'Weld',
            message,
            kind: 'build-failed',
            kernelRefusal: { family: 'boolean', category, code: 'c' }
          }
        ]
      )[0]!;
    expect(rowFor('resource_limit').message).not.toBe(
      rowFor('unsupported').message
    );
  });
});

// PR #2502 review: Diagnostics read a bore limit as a bare "12.69" in an
// inch view of a millimetre model, where the command bar wrote the unit.
describe('a size in a diagnostics row', () => {
  const message =
    'Feature "Offset 1": Remus solid offset refused: invalid input: cylinder offset collapses: radius 12.690000 + offset -13.000000 <= 0';
  const attributed: FeatureWarning[] = [
    {
      featureId,
      featureName: 'Offset 1',
      message,
      kind: 'build-failed'
    }
  ];

  it('writes it in the display unit, as the command bar does', () => {
    const [row] = presentedDiagnostics([message], attributed, {
      units: 'mm',
      displayUnits: 'inch'
    });
    expect(row?.message).toBe(
      'A bore or inside round of radius 0.4996 in would close at this offset. Enter an offset below 0.4996 in to keep it.'
    );
    const [inMillimetres] = presentedDiagnostics([message], attributed, {
      units: 'mm'
    });
    expect(inMillimetres?.message).toBe(
      'A bore or inside round of radius 12.69 mm would close at this offset. Enter an offset below 12.69 mm to keep it.'
    );
  });

  it('leaves it bare without a document, or where the lead is not the attributed name', () => {
    expect(presentedDiagnostics([message], attributed)[0]?.message).toBe(
      'A bore or inside round of radius 12.69 would close at this offset. Enter an offset below 12.69 to keep it.'
    );
    expect(
      presentedDiagnostics([message], undefined, { units: 'mm' })[0]?.message
    ).toBe(
      'A bore or inside round of radius 12.69 would close at this offset. Enter an offset below 12.69 to keep it.'
    );
  });
});

// PR #2502 review round 2: a feature name holding quotes defeated the lead
// pattern, so Diagnostics kept the whole warning as the body and wrote a
// bore limit as a bare 12.69 in an inch view, where the command bar wrote
// 0.4996 in. The attributed name is removed as its exact text.
describe('a size in a diagnostics row, whatever the feature is called', () => {
  const kernel =
    'Remus solid offset refused: invalid input: cylinder offset collapses: radius 12.690000 + offset -13.000000 <= 0';

  it.each([
    'Offset "inside"',
    'Bore (left) [2]',
    'Offset * 2 $1',
    String.raw`Offset ^a+?\d|b{2}.`,
    'Shim": inner',
    '"'
  ])('writes the unit for a feature named %j', (featureName) => {
    const message = `Feature "${featureName}": ${kernel}`;
    const [row] = presentedDiagnostics(
      [message],
      [{ featureId, featureName, message, kind: 'build-failed' }],
      { units: 'mm', displayUnits: 'inch' }
    );
    expect(row).toMatchObject({
      featureName,
      message:
        'A bore or inside round of radius 0.4996 in would close at this offset. Enter an offset below 0.4996 in to keep it.',
      detail: kernel
    });
  });

  it('leaves the sizes bare where the lead is not the attributed name', () => {
    const message = `Feature "Offset "inside"": ${kernel}`;
    const [row] = presentedDiagnostics(
      [message],
      [{ featureId, featureName: 'Other', message, kind: 'build-failed' }],
      { units: 'mm', displayUnits: 'inch' }
    );
    expect(row?.message).not.toMatch(/\bin\b/);
  });
});

// Beta recording, 2026-12: the header read ⚠65 and History ⚠64 for one
// model — 64 steps needing repair and one approximate fillet — with nothing
// to say why the two differ.
describe('warning notes', () => {
  const failed = 'Feature "Offset face 3": A selected face no longer exists.';
  const approximate =
    'Feature "Fillet 1": This fillet is approximate: its blend surface is a NURBS fit within modeling tolerance.';
  const rows = presentedDiagnostics(
    [failed, approximate],
    [
      {
        featureId,
        featureName: 'Offset face 3',
        message: failed,
        kind: 'build-failed'
      },
      {
        featureId,
        featureName: 'Fillet 1',
        message: approximate,
        kind: 'advisory'
      }
    ]
  );

  it('marks the advisory rows and counts them', () => {
    expect(rows.map((row) => row.advisory ?? false)).toEqual([false, true]);
    expect(warningNoteCount(rows)).toBe(1);
  });

  it('says in the header count how many are notes', () => {
    expect(warningCountText(65, 1)).toEqual({
      label: '65 warnings, 1 note: show Diagnostics',
      title:
        '65 warnings on this model. 1 is a note on a usable, approximate result, not a step that needs repair. Show Diagnostics.'
    });
    expect(warningCountText(1, 1).title).toBe(
      '1 warning on this model. It is a note on a usable, approximate result, not a step that needs repair. Show Diagnostics.'
    );
    expect(warningCountText(3, 0)).toEqual({
      label: '3 warnings: show Diagnostics',
      title: '3 warnings on this model. Show Diagnostics.'
    });
  });
});
