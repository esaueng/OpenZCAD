import { describe, expect, it } from 'vitest';
import type { FeatureNode, FeatureWarning } from '@openzcad/shared';
import type { BlockedFailure } from './featureRepair';
import { presentedDiagnostics, shownFeatureWarnings } from './diagnosticsRows';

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

// #2178: Diagnostics listed a gear's thin-tip and thin-rim advice with a
// bare stored-unit number, which an inch view read as inches.
describe("a gear's thin-tip and thin-rim advice in a diagnostics row", () => {
  const tip = 'Feature "Worm": The tooth tips are thin (0.0846124 wide).';
  const rim = 'Feature "Worm": The rim under the teeth is thin (0.51).';
  const attributed: FeatureWarning[] = [tip, rim].map((message) => ({
    featureId,
    featureName: 'Worm',
    message,
    kind: 'advisory'
  }));

  it('writes each amount in the display unit', () => {
    expect(
      presentedDiagnostics([tip, rim], attributed, {
        units: 'mm',
        displayUnits: 'inch'
      }).map((row) => row.message)
    ).toEqual([
      'The tooth tips are thin (0.00333 in wide).',
      'The rim under the teeth is thin (0.02008 in).'
    ]);
    expect(
      presentedDiagnostics([tip, rim], attributed, { units: 'mm' }).map(
        (row) => row.message
      )
    ).toEqual([
      'The tooth tips are thin (0.0846124 mm wide).',
      'The rim under the teeth is thin (0.51 mm).'
    ]);
  });

  // Review of #3198: reopening a project whose geometry is still ready
  // reuses its saved warnings with no typed record.
  it('writes each amount in the display unit for saved warnings without a record', () => {
    expect(
      presentedDiagnostics([tip, rim], undefined, {
        units: 'mm',
        displayUnits: 'inch'
      }).map((row) => row.message)
    ).toEqual([
      'The tooth tips are thin (0.00333 in wide).',
      'The rim under the teeth is thin (0.02008 in).'
    ]);
  });

  it('gives no unit to a sentence a feature name carries in front of its own', () => {
    const spoof =
      'Feature "A": The rim under the teeth is thin (3).": Chamfer could not be created.';
    expect(
      presentedDiagnostics([spoof], undefined, {
        units: 'mm',
        displayUnits: 'inch'
      })[0]?.message
    ).not.toMatch(/ in\b|mm\b/u);
  });

  // Re-check of #3198: a name holding a newline put its own gear sentence
  // ahead of the line `plainRefusal` keeps as the message.
  it('gives no unit to a sentence a feature name carries over a newline', () => {
    const spoof =
      'Feature "A": The rim under the teeth is thin (3).\nExtra": The tooth tips are thin (0.0846124 wide).';
    expect(
      presentedDiagnostics([spoof], undefined, {
        units: 'mm',
        displayUnits: 'inch'
      })[0]?.message
    ).toBe('The rim under the teeth is thin (3).');
  });

  // #3199: a name holding quotes defeated the lead pattern on saved
  // warnings, so the advice kept the whole warning as its body and its
  // bare stored-unit amount.
  it('writes each amount in the display unit for a quoted name without a record', () => {
    const name = 'Worm "Fine"';
    const quoted = [
      `Feature "${name}": The tooth tips are thin (0.0846124 wide).`,
      `Feature "${name}": The rim under the teeth is thin (0.51).`
    ];
    const rows = presentedDiagnostics(quoted, undefined, {
      units: 'mm',
      displayUnits: 'inch'
    });
    expect(rows).toEqual([
      {
        key: quoted[0],
        featureName: name,
        message: 'The tooth tips are thin (0.00333 in wide).'
      },
      {
        key: quoted[1],
        featureName: name,
        message: 'The rim under the teeth is thin (0.02008 in).'
      }
    ]);
  });

  // Review of #3199: a colon inside the name is not where the lead ends.
  it.each(['Worm "Fine":Mk II', 'Worm "Fine":', 'Worm: "Fine"'])(
    'reads the whole of a name like %j without a record',
    (name) => {
      const [row] = presentedDiagnostics(
        [`Feature "${name}": The rim under the teeth is thin (0.51).`],
        undefined,
        { units: 'mm', displayUnits: 'inch' }
      );
      expect(row).toMatchObject({
        featureName: name,
        message: 'The rim under the teeth is thin (0.02008 in).'
      });
    }
  );

  it('reads an unquoted name without a record as before', () => {
    expect(
      presentedDiagnostics([tip, rim], undefined, {
        units: 'mm',
        displayUnits: 'inch'
      })
    ).toEqual([
      {
        key: tip,
        featureName: 'Worm',
        message: 'The tooth tips are thin (0.00333 in wide).'
      },
      {
        key: rim,
        featureName: 'Worm',
        message: 'The rim under the teeth is thin (0.02008 in).'
      }
    ]);
  });
});

// #3199: a row whose sizes only gained their unit kept the adapter's text
// as detail, so its tooltip repeated the sentence with the bare numbers.
describe('the detail of a row whose sizes gained a unit', () => {
  const fillet =
    'Fillet could not be created on 1 selected edge with radius 5. Try a smaller radius: radius 4.5 builds here.';

  it.each([
    ['Fillet 1', fillet],
    ['Worm', 'The rim under the teeth is thin (0.51).']
  ])('leaves it out for %j', (featureName, body) => {
    const message = `Feature "${featureName}": ${body}`;
    const [row] = presentedDiagnostics(
      [message],
      [{ featureId, featureName, message, kind: 'build-failed' }],
      { units: 'mm', displayUnits: 'inch' }
    );
    expect(row?.message).not.toBe(body);
    expect(row?.message).toMatch(/ in\b/u);
    expect(row).not.toHaveProperty('detail');
  });

  // Its lead is not removed as a known name, so its sizes stay bare for any
  // name (see `withoutFeatureLead`); a quoted one now reads the same.
  it('reads a quoted name without a record as an unquoted one', () => {
    const row = (name: string) => {
      const [only] = presentedDiagnostics(
        [`Feature "${name}": ${fillet}`],
        undefined,
        { units: 'mm', displayUnits: 'inch' }
      );
      return { featureName: only?.featureName, message: only?.message };
    };
    expect(row('Fillet "edge"')).toEqual({
      ...row('Fillet edge'),
      featureName: 'Fillet "edge"'
    });
  });

  it('keeps a translated sentence as detail', () => {
    const kernel =
      'Remus solid offset refused: invalid input: cylinder offset collapses: radius 12.690000 + offset -13.000000 <= 0';
    const message = `Feature "Offset": ${kernel}`;
    const [row] = presentedDiagnostics(
      [message],
      [{ featureId, featureName: 'Offset', message, kind: 'build-failed' }],
      { units: 'mm', displayUnits: 'inch' }
    );
    expect(row?.detail).toBe(kernel);
  });

  it('keeps the text an internal id was removed from as detail', () => {
    const message =
      'Feature "Worm": The rim under the teeth is thin (0.51). body_cd3e23ce-1111';
    const [row] = presentedDiagnostics([message], undefined, {
      units: 'mm',
      displayUnits: 'inch'
    });
    expect(row?.detail).toContain('body_cd3e23ce');
  });
});

// #3208: Diagnostics listed a Path pattern that no longer fits its path
// (#2141's shortened stadium) with bare stored-unit lengths.
describe('a Path pattern that no longer fits its path, in a diagnostics row', () => {
  const warning =
    'Feature "Path pattern": 8 copies 25 apart need 175 of path, and the path is 173.664 long all the way round. Lower the count or the spacing.';
  const attributed: FeatureWarning[] = [
    {
      featureId,
      featureName: 'Path pattern',
      message: warning,
      kind: 'build-failed'
    }
  ];

  it('writes each length in the display unit, and a millimetre view as before', () => {
    const rows = (displayUnits?: 'inch') =>
      presentedDiagnostics([warning], attributed, {
        units: 'mm',
        ...(displayUnits ? { displayUnits } : {})
      }).map((row) => row.message);
    expect(rows('inch')).toEqual([
      '8 copies 0.984 in apart need 6.89 in of path, and the path is 6.837 in long all the way round. Lower the count or the spacing.'
    ]);
    expect(rows()).toEqual([
      '8 copies 25 apart need 175 of path, and the path is 173.664 long all the way round. Lower the count or the spacing.'
    ]);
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

  describe('failed picks an earlier failure blocks', () => {
    const id = (name: string) => name as FeatureWarning['featureId'];
    const STALE =
      'A selected face no longer exists. Re-select the face(s) and re-create this feature.';
    const record = (
      featureId: string,
      name: string,
      reason: string
    ): FeatureWarning => ({
      featureId: id(featureId),
      featureName: name,
      message: `Feature "${name}": ${reason}`,
      kind: 'build-failed'
    });
    // Five steps share a name, as a run of face offsets does: the same
    // string stands for the root, two blocked steps and an independent one.
    const records = [
      record('fillet', 'Fillet', 'This fillet is approximate.'),
      record('root', 'Offset face', 'The offset would drag a rounded boss.'),
      record('a', 'Offset face', STALE),
      record('own', 'Offset face', STALE),
      record('b', 'Offset face', STALE),
      record('c', 'Resize Cylinder', STALE)
    ];
    records[0] = { ...records[0]!, kind: 'advisory' };
    const root = { featureId: id('root'), name: 'Offset face' } as FeatureNode;
    const blocked = new Map<FeatureWarning['featureId'], BlockedFailure>(
      ['a', 'b', 'c'].map((key) => [id(key), { root, position: 28 }])
    );

    it('says them once, after the failure that blocks them', () => {
      const rows = presentedDiagnostics(
        records.map((entry) => entry.message),
        records,
        null,
        blocked
      );
      expect(rows.map((row) => [row.featureName, row.message])).toEqual([
        ['Fillet', 'This fillet is approximate.'],
        ['Offset face', 'The offset would drag a rounded boss.'],
        [
          null,
          '3 later steps are blocked by Offset face (#28): their picks were made on the model it built. Repair Offset face (#28) first.'
        ],
        // Not blocked: still a row of its own, in its own words.
        ['Offset face', STALE]
      ]);
      expect(rows[2]).toMatchObject({
        key: 'blocked:root',
        blockedCount: 3
      });
      expect(rows[2]!.detail).toContain(
        'because Offset face (#28) did not build'
      );
    });

    it('keeps a blocked step’s other warning, and counts steps once', () => {
      // Review of #2803: a blocked step's history-fork warning folded into
      // the summary, which then read "2 later steps" for one step.
      const fork: FeatureWarning = {
        ...record(
          'a',
          'Offset face',
          'Builds on a body an earlier step replaced.'
        ),
        kind: 'history-fork'
      };
      const both = [records[1]!, records[2]!, fork];
      const rows = presentedDiagnostics(
        both.map((entry) => entry.message),
        both,
        null,
        new Map([[id('a'), { root, position: 28 }]])
      );
      expect(rows.map((row) => row.message)).toEqual([
        'The offset would drag a rounded boss.',
        '1 later step is blocked by Offset face (#28): its pick was made on the model it built. Repair Offset face (#28) first.',
        'Builds on a body an earlier step replaced.'
      ]);
      expect(rows[1]).toMatchObject({ blockedCount: 1 });
    });

    it('lists every row as before without a blocked map', () => {
      expect(
        presentedDiagnostics(
          records.map((entry) => entry.message),
          records
        )
      ).toHaveLength(6);
    });

    it('says a lone blocked step in the singular, at the end when its root has no row', () => {
      const rows = presentedDiagnostics(
        [records[2]!.message],
        [records[2]!],
        null,
        new Map([[id('a'), { root, position: 28 }]])
      );
      expect(rows).toEqual([
        expect.objectContaining({
          message:
            '1 later step is blocked by Offset face (#28): its pick was made on the model it built. Repair Offset face (#28) first.',
          blockedCount: 1
        })
      ]);
    });
  });
});
