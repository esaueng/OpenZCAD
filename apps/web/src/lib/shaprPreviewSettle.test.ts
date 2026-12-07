import { describe, expect, it } from 'vitest';
import { settleOwnShaprPreview } from './shaprPreviewSettle';

const own = { shaprFile: new File(['a'], 'a.shapr'), phase: 'applying' };
const newer = { shaprFile: new File(['b'], 'b.shapr'), phase: 'preview' };

describe('settleOwnShaprPreview', () => {
  it('settles the preview the apply was for', () => {
    expect(settleOwnShaprPreview(own, own.shaprFile, () => null)).toBeNull();
    expect(
      settleOwnShaprPreview(own, own.shaprFile, (preview) => ({
        ...preview,
        phase: 'preview'
      }))
    ).toEqual({ ...own, phase: 'preview' });
  });

  // Review of #2787: a refused apply from the project left behind cleared
  // the preview of a pair opened since in another project.
  it('leaves a newer preview untouched, on success or failure', () => {
    expect(settleOwnShaprPreview(newer, own.shaprFile, () => null)).toBe(newer);
    expect(
      settleOwnShaprPreview(newer, own.shaprFile, (preview) => ({
        ...preview,
        phase: 'failed'
      }))
    ).toBe(newer);
  });

  it('has nothing to settle once the preview is gone', () => {
    expect(settleOwnShaprPreview(null, own.shaprFile, () => own)).toBeNull();
  });
});
