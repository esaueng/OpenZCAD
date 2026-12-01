import { describe, expect, it, vi } from 'vitest';
import type { RowSubstitution } from '@openzcad/kernel-adapter/row-substitution';
import { activeRowPairs, rowOverrideOffer } from './rowOverrideOffer';

const part = (
  componentId: string,
  rowId: string,
  componentName = componentId
): RowSubstitution => ({
  componentId,
  componentName,
  rowId,
  rowName: rowId,
  activeRowName: 'Small',
  kind: 'failed',
  reason: 'It cannot be built.'
});

describe('the offer a refusal makes (#2463, review P1)', () => {
  it('makes none when the refusal offers no part', () => {
    const rerun = vi.fn();
    for (const parts of [undefined, []])
      expect(
        rowOverrideOffer({
          format: '3MF',
          refusal: 'Export refused.',
          parts,
          document: null,
          rerun
        })
      ).toBeNull();
  });

  it('confirms through the caller’s rerun, never an export of its own', () => {
    const rerun = vi.fn();
    const boss = part('c_boss', 'row_large');
    const offer = rowOverrideOffer({
      format: '3MF',
      refusal: 'Export refused.',
      parts: [boss],
      document: null,
      rerun
    })!;
    expect(rerun).not.toHaveBeenCalled();
    offer.confirm();
    expect(rerun).toHaveBeenCalledExactlyOnceWith([boss]);
    expect(activeRowPairs([boss])).toEqual([
      { componentId: 'c_boss', rowId: 'row_large' }
    ]);
  });

  it('offers a refusal after a choice afresh, with every part the next export would substitute', () => {
    const rerun = vi.fn();
    const boss = part('c_boss', 'row_large');
    const peg = part('c_peg', 'row_wide');
    // Boss was confirmed; the export ran again and was refused for Peg,
    // and for Boss, now pinned to another row that fails.
    const bossNow = part('c_boss', 'row_tall');
    const offer = rowOverrideOffer({
      format: 'STEP',
      refusal: 'Export refused.',
      parts: [peg, bossNow],
      chosen: [boss],
      document: null,
      rerun
    })!;
    expect(offer.parts).toEqual([peg, bossNow]);
    // A part not refused again stays named, so the dialog says it.
    const again = rowOverrideOffer({
      format: 'STEP',
      refusal: 'Export refused.',
      parts: [peg],
      chosen: [boss],
      document: null,
      rerun
    })!;
    expect(again.parts).toEqual([boss, peg]);
    again.confirm();
    expect(rerun).toHaveBeenCalledExactlyOnceWith([boss, peg]);
  });
});
