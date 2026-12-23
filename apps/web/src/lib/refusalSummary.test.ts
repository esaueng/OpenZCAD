import { describe, expect, it } from 'vitest';
import type { BlendRefusalAdvice } from '@openzcad/shared';
import { refusalSummary, shownSizeLabel } from './refusalSummary';

const structural = (
  operation: 'fillet' | 'chamfer',
  cause: Extract<BlendRefusalAdvice, { kind: 'structural' }>['cause'],
  edges = 1
): BlendRefusalAdvice => ({
  operation,
  edges,
  kind: 'structural',
  cause,
  reason: 'The modeling engine could not trim the cylindrical face beside it.'
});

describe('refusalSummary', () => {
  it('shows an explicitly classified validation cause on the control', () => {
    expect(
      refusalSummary(
        {
          message: 'Radius should be positive.',
          headline: 'Radius should be positive.'
        },
        'Fillet'
      ).headline
    ).toBe('Radius should be positive.');
  });
  it('offers a size only when the ladder built it', () => {
    expect(
      refusalSummary(
        {
          message:
            'Fillet could not be created on 1 selected edge with radius 5. Try a smaller radius: radius 2.5 builds here.',
          advice: {
            operation: 'fillet',
            edges: 1,
            kind: 'smaller-size',
            size: 2.5,
            reason: 'Radius 5 is too large here; radius 2.5 builds.'
          }
        },
        'Fillet'
      )
    ).toEqual({
      status: 'not-built',
      headline: 'Radius too large',
      cause: 'Radius 5 is too large here; radius 2.5 builds.',
      trySize: 2.5,
      pickAnother: false
    });
  });

  it('offers no size when the sentence suggests one but the ladder did not build it', () => {
    const summary = refusalSummary(
      { message: 'Fillet could not be created. Try a smaller radius.' },
      'Fillet'
    );
    expect(summary.trySize).toBeUndefined();
    expect(summary.headline).toBe('Can’t round this edge here');
  });

  it('names a chamfer as a chamfer, never as rounding', () => {
    const summary = refusalSummary(
      {
        message: 'Chamfer could not be created.',
        advice: structural('chamfer', 'trim-face')
      },
      'Chamfer'
    );
    expect(summary.headline).toBe('Can’t chamfer this edge here');
    expect(summary.headline).not.toMatch(/round/i);
    expect(
      refusalSummary(
        {
          message: 'x',
          advice: {
            operation: 'chamfer',
            edges: 1,
            kind: 'smaller-size',
            size: 0.5,
            reason: 'Distance 1 is too large here; distance 0.5 builds.'
          }
        },
        'Chamfer'
      ).headline
    ).toBe('Distance too large');
  });

  it('reads a structural refusal from the verdict, not the sentence', () => {
    const summary = refusalSummary(
      {
        // The sentence even suggests a smaller value; the verdict wins.
        message: 'Fillet could not be created. Try a smaller radius.',
        advice: structural('fillet', 'trim-face-beside-blend', 3)
      },
      'Fillet'
    );
    expect(summary).toEqual({
      status: 'not-built',
      headline: 'Can’t round these edges here',
      cause:
        'The modeling engine could not trim the cylindrical face beside it.',
      pickAnother: true
    });
  });

  it.each([
    ['smooth-boundary', 'These faces already meet smoothly'],
    ['partial-revolve', 'Can’t chamfer a partial revolve yet'],
    ['shared-corner', 'Can’t chamfer these edges together'],
    ['edge-groups', 'Can’t chamfer these edges together']
  ] as const)('heads a %s refusal plainly', (cause, headline) => {
    expect(
      refusalSummary(
        {
          message: 'Chamfer could not be created.',
          advice: structural('chamfer', cause)
        },
        'Chamfer'
      ).headline
    ).toBe(headline);
  });

  it('names a refusal with no verdict by its command, never by its sentence', () => {
    expect(
      refusalSummary({ message: 'Offset removes the face.' }, 'Offset Face')
    ).toEqual({
      status: 'not-built',
      headline: 'Can’t move this face here',
      cause: 'Offset removes the face.',
      pickAnother: false
    });
    expect(
      refusalSummary({ message: 'Refused.' }, 'Resize Hole').headline
    ).toBe('Can’t resize this hole here');
    expect(refusalSummary({ message: 'Refused.' }, 'Loft').headline).toBe(
      'Loft can’t be built here'
    );
  });

  it('calls a vanished selection what it is', () => {
    expect(
      refusalSummary(
        {
          message:
            'The selected edge lineage no longer exists. Re-select the edges and re-create this feature.',
          category: 'invalid_input',
          code: 'reference_missing'
        },
        'Fillet'
      )
    ).toMatchObject({
      status: 'selection-changed',
      headline: 'Pick the edge or face again'
    });
  });

  it('reads a lost selection from its code, not its sentence', () => {
    // The same words without the adapter's code are not a verdict.
    expect(
      refusalSummary(
        { message: 'A selected edge no longer exists.' },
        'Resize Body'
      )
    ).toMatchObject({
      status: 'not-built',
      headline: 'Can’t resize this body here'
    });
  });

  it('blames the later feature, not the pick, when an edit strands it', () => {
    // The report: a Box resize refused because "Chamfer" lost its saved
    // edges. The face under the cursor never changed.
    const summary = refusalSummary(
      {
        message:
          'A selected edge no longer exists. Re-select the edges and re-create this feature.',
        category: 'invalid_input',
        code: 'reference_missing',
        culprit: {
          featureId: 'feat_chamfer',
          featureName: 'Chamfer',
          dependent: true
        }
      },
      'Resize Body'
    );
    expect(summary).toEqual({
      status: 'not-built',
      headline: '“Chamfer” can’t follow this change',
      cause:
        '“Chamfer” is applied to edges or faces this change reshapes, and it can no longer tell which ones they are on the new shape. Try a smaller change, or edit “Chamfer” and pick its edges or faces again.',
      pickAnother: false
    });
  });
});

describe('shownSizeLabel', () => {
  it('says which size stands on the stage, and whether it builds', () => {
    expect(shownSizeLabel('4 mm')).toBe(
      'Showing 4 mm, the last size that builds'
    );
    // A chip's name, inside the sentence.
    expect(shownSizeLabel('Radius 1 mm')).toBe(
      'Showing radius 1 mm, the last size that builds'
    );
    // The preview built it and the full check refused it: it does not build.
    expect(shownSizeLabel('13 mm', false)).toBe('Showing 13 mm, not applied');
    expect(shownSizeLabel(null)).toBe('Showing the last shape that builds');
  });
});
