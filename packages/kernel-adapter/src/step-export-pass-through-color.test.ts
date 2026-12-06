import { describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  createProjectDocument,
  findBodyNode,
  findFeature,
  offsetSolidBody,
  setNodeMetadata
} from '@openzcad/document-core';
import {
  BODY_COLOR_CHOSEN_METADATA_KEY,
  BODY_COLOR_METADATA_KEY,
  DEFAULT_BODY_COLOR,
  FEATURE_SUPPRESSED_METADATA_KEY,
  toUserId,
  type BodyId,
  type ProjectDocument
} from '@openzcad/shared';

import { createExactKernelAdapter } from './exact';

const user = toUserId('user_pass_through_color');

/** Every `COLOUR_RGB` a STEP file writes, as `#rrggbb`. */
function stepColours(text: string): string[] {
  return [...text.matchAll(/COLOUR_RGB\('[^']*',\s*([^,]+),([^,]+),([^)]+)\)/g)]
    .map((match) =>
      [match[1], match[2], match[3]]
        .map((value) =>
          Math.round(Number(value) * 255)
            .toString(16)
            .padStart(2, '0')
        )
        .join('')
    )
    .map((hex) => `#${hex}`);
}

function setBodyMetadata(
  document: ProjectDocument,
  bodyId: BodyId,
  metadata: Record<string, string | boolean>
): ProjectDocument {
  return setNodeMetadata(document, {
    nodeId: findBodyNode(document, bodyId)!.id,
    metadata
  });
}

function suppress(document: ProjectDocument, bodyId: BodyId) {
  const featureId = findBodyNode(document, bodyId)!.featureId;
  return setNodeMetadata(document, {
    nodeId: findFeature(document, featureId)!.id,
    metadata: { [FEATURE_SUPPRESSED_METADATA_KEY]: true }
  });
}

/**
 * #2206: a fitting whose colour was stored before colours were marked as
 * chosen (an unmarked `#75a8c9`, not its feature's stamp), with a +1 mm
 * Solid offset after it. The offset's own body carries only the stamp the
 * offset wrote, which reads as no colour.
 */
function fittingWithOffset() {
  let document = addPrimitiveFeature(createProjectDocument('Fitting', user), {
    name: 'Fitting',
    primitiveKind: 'cylinder',
    dimensions: { radius: 12, height: 30 }
  });
  const fitting = document.bodyOrder[0] as BodyId;
  document = setBodyMetadata(document, fitting, {
    [BODY_COLOR_METADATA_KEY]: '#75a8c9'
  });
  const offset = offsetSolidBody(document, {
    name: 'Solid offset',
    targetBodyId: fitting,
    distance: 1
  });
  return { document: offset.document, fitting, offset: offset.bodyId };
}

describe(
  'a suppressed step keeps its input colour (#2206)',
  { timeout: 60_000 },
  () => {
    it('exports and draws the predecessor legacy colour when the later step is suppressed', async () => {
      const adapter = await createExactKernelAdapter();
      try {
        const { document: base, offset } = fittingWithOffset();
        const document = suppress(base, offset);
        const derived = await adapter.syncDocument(document);
        // The pass-through shows the fitting under the offset's id ...
        expect(derived.exportableBodyIds).toEqual([offset]);
        // ... drawn in the fitting's colour, not the default.
        expect(derived.bodyRepresentations[offset]!.color).toBe('#75a8c9');
        const exported = await adapter.exportStepBodies(document);
        expect(exported.bodies).toEqual([{ bodyId: offset, solidCount: 1 }]);
        expect(stepColours(exported.text)).toEqual(['#75a8c9']);
      } finally {
        adapter.dispose();
      }
    });

    it('keeps a colour chosen on the suppressed step’s own body', async () => {
      const adapter = await createExactKernelAdapter();
      try {
        const { document: base, offset } = fittingWithOffset();
        const document = suppress(
          setBodyMetadata(base, offset, {
            [BODY_COLOR_METADATA_KEY]: '#12abef',
            [BODY_COLOR_CHOSEN_METADATA_KEY]: true
          }),
          offset
        );
        const derived = await adapter.syncDocument(document);
        expect(derived.bodyRepresentations[offset]!.color).toBe('#12abef');
        const exported = await adapter.exportStepBodies(document);
        expect(stepColours(exported.text)).toEqual(['#12abef']);
      } finally {
        adapter.dispose();
      }
    });

    it('inherits nothing when the predecessor has no colour of its own', async () => {
      const adapter = await createExactKernelAdapter();
      try {
        const { document: base, fitting, offset } = fittingWithOffset();
        const document = suppress(
          setBodyMetadata(base, fitting, {
            [BODY_COLOR_METADATA_KEY]: '#e1a948'
          }),
          offset
        );
        const derived = await adapter.syncDocument(document);
        expect(derived.bodyRepresentations[offset]!.color).toBe(
          DEFAULT_BODY_COLOR
        );
      } finally {
        adapter.dispose();
      }
    });
  }
);
