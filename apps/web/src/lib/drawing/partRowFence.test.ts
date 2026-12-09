import { describe, expect, it } from 'vitest';
import type {
  BodyId,
  DrawingSheet,
  DrawingView,
  DrawingViewId
} from '@openzcad/shared';
import {
  ACTIVE_DRAW_FENCE,
  sheetFenceParts,
  storedSheetFence,
  withoutActiveDraw
} from './sheetSources';
import {
  PART_FENCE,
  ROW_SEPARATOR,
  partSheetFingerprint,
  projectionSheet,
  projectionViewPartRows,
  rowBodyKey
} from './viewConfigurations';

/** #2840: the fence part and projection keys for parts drawn from their rows. */
const plate = 'body_plate' as BodyId;
const lug = 'body_lug' as BodyId;
const keyOf = (rowId: string) => `k-${rowId}`;

describe('partSheetFingerprint (#2840)', () => {
  it('is the base fence when no view draws a part from its row', () => {
    expect(partSheetFingerprint('base|r:abc', [], keyOf)).toBe('base|r:abc');
  });

  it('appends one short part, the same whatever order the bodies come in', () => {
    const one = partSheetFingerprint(
      'base',
      [
        [plate, 'narrow'],
        [lug, 'narrow']
      ],
      keyOf
    );
    const other = partSheetFingerprint(
      'base',
      [
        [lug, 'narrow'],
        [plate, 'narrow'],
        [plate, 'narrow']
      ],
      keyOf
    );
    expect(one).toBe(other);
    expect(one.startsWith(`base${PART_FENCE}`)).toBe(true);
    expect(one.length).toBeLessThan(40);
    // Another row, or the row's content changed: another fence.
    expect(
      partSheetFingerprint(
        'base',
        [
          [plate, 'third'],
          [lug, 'narrow']
        ],
        keyOf
      )
    ).not.toBe(one);
    expect(
      partSheetFingerprint(
        'base',
        [
          [plate, 'narrow'],
          [lug, 'narrow']
        ],
        (rowId) => `${keyOf(rowId)}2`
      )
    ).not.toBe(one);
  });
});

describe('sheet fence parts (#2840)', () => {
  it('parses an older fence with no part, and a fence with every part', () => {
    expect(sheetFenceParts('base|x:ex|r:rows')).toEqual({
      base: 'base',
      exploded: 'ex',
      rows: 'rows',
      parts: ''
    });
    expect(sheetFenceParts('base|x:ex|r:rows|p:parts')).toEqual({
      base: 'base',
      exploded: 'ex',
      rows: 'rows',
      parts: 'parts'
    });
    expect(sheetFenceParts('base|p:parts')).toEqual({
      base: 'base',
      exploded: '',
      rows: '',
      parts: 'parts'
    });
  });

  it('keeps the part in the stored fence whether or not the sheet still draws from a row', () => {
    const sheet = (
      exploded: boolean
    ): Pick<DrawingSheet, 'views' | 'source'> => ({
      views: [{ viewId: 'dvw_a', exploded } as unknown as DrawingView],
      source: { fingerprint: 'base|x:ex|r:rows|p:parts' }
    });
    expect(storedSheetFence(sheet(true), true)).toBe(
      'base|x:ex|r:rows|p:parts'
    );
    expect(storedSheetFence(sheet(false), false)).toBe('base|p:parts');
  });

  it('reads what a fingerprint names of the active build as no part of the fence (#2435)', () => {
    const drawing = `base|r:rows|p:parts${ACTIVE_DRAW_FENCE}v1:active`;
    expect(withoutActiveDraw(drawing)).toBe('base|r:rows|p:parts');
    expect(withoutActiveDraw('base|r:rows')).toBe('base|r:rows');
    expect(sheetFenceParts(drawing)).toEqual({
      base: 'base',
      exploded: '',
      rows: 'rows',
      parts: 'parts'
    });
    expect(sheetFenceParts(`base|r:rows${ACTIVE_DRAW_FENCE}v1:a`).rows).toBe(
      'rows'
    );
    expect(
      storedSheetFence(
        {
          views: [{ viewId: 'dvw_a' } as unknown as DrawingView],
          source: { fingerprint: drawing }
        },
        true
      )
    ).toBe('base|r:rows|p:parts');
  });
});

describe('projection keys of parts drawn from their rows (#2840)', () => {
  const view = (viewId: string): DrawingView => ({
    viewId: viewId as DrawingViewId,
    orientation: 'front',
    bodyIds: [plate, lug],
    centerMm: { x: 0, y: 0 },
    hiddenLines: false
  });
  const sheet = {
    views: [view('dvw_a'), view('dvw_b')]
  } as unknown as DrawingSheet;

  it('leaves the sheet as it is when nothing is drawn from another row', () => {
    expect(projectionSheet(sheet, new Map(), 'content')).toBe(sheet);
  });

  it('carries each body’s row on its view, keyed by the model content, and reads it back', () => {
    const keyed = projectionSheet(
      sheet,
      new Map(),
      'content',
      new Map([
        [
          'dvw_a' as DrawingViewId,
          new Map([
            [plate, 'narrow'],
            [lug, 'third']
          ])
        ]
      ])
    );
    const [a, b] = keyed.views as [DrawingView, DrawingView];
    expect(projectionViewPartRows(a)).toEqual(
      new Map([
        [plate, `narrow${ROW_SEPARATOR}content`],
        [lug, `third${ROW_SEPARATOR}content`]
      ])
    );
    expect(projectionViewPartRows(b).size).toBe(0);
    expect((a as { partRows?: string }).partRows).toBe(
      [
        rowBodyKey(`narrow${ROW_SEPARATOR}content`, plate),
        rowBodyKey(`third${ROW_SEPARATOR}content`, lug)
      ]
        .sort()
        .join('\n')
    );
  });
});
