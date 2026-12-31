import { describe, expect, it } from 'vitest';
import {
  addAssemblyComponents,
  addConfigurationColumn,
  addConfigurationRow,
  addPrimitiveFeature,
  createConfigurations,
  createProjectDocument,
  findBodyNode,
  findFeature,
  offsetSolidBody,
  setConfigurationCell,
  setNodeMetadata,
  updateAssemblyComponent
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

import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import { solvedConfigurationRow } from '../apps/web/src/lib/sketch/parameterResolve';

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

    it('colours a part pinned to another row as that row resolves it', async () => {
      const adapter = await createExactKernelAdapter({
        solveConfigurationRowSketches: solvedConfigurationRow
      });
      try {
        const { document: base, offset } = fittingWithOffset();
        const offsetFeature = findBodyNode(base, offset)!.featureId;
        const suppression = {
          kind: 'suppression' as const,
          featureId: offsetFeature
        };
        // Plain (active) runs the offset; Recovered suppresses it, and the
        // fitting's part is pinned to Recovered.
        let document = createConfigurations(base, {
          rowId: 'plain',
          name: 'Plain'
        });
        document = addConfigurationColumn(document, { column: suppression });
        document = addConfigurationRow(document, {
          rowId: 'recovered',
          name: 'Recovered'
        });
        document = setConfigurationCell(document, {
          rowId: 'recovered',
          column: suppression,
          value: true
        });
        document = addAssemblyComponents(document, {
          components: [
            {
              componentId: 'c_fitting',
              name: 'Fitting',
              bodyId: offset,
              grounded: true
            }
          ]
        });
        document = updateAssemblyComponent(document, {
          componentId: 'c_fitting',
          configurationId: 'recovered'
        });
        const step = await adapter.exportStepReport(document, [offset]);
        expect(stepColours(step.text)).toEqual(['#75a8c9']);
        // What frozen share reads for the body (`bodyColors`).
        expect(step.bodyColors).toEqual(['#75a8c9']);
        // F02: and the row it is read from, for the body's material there.
        const [row] = step.bodyRows;
        expect(row?.rowId).toBe('recovered');
        const bodies = await adapter.exportStepBodies(document);
        expect(bodies.bodies.map((body) => body.bodyId)).toEqual([offset]);
        expect(bodies.colors).toEqual(['#75a8c9']);
        expect(bodies.rows).toEqual([row]);
        expect(stepColours(bodies.text)).toEqual(['#75a8c9']);

        // Unpinned, the active row's running offset inherits the same colour.
        const unpinned = await adapter.exportStepBodies(base);
        expect(unpinned.colors).toEqual(['#75a8c9']);
        expect(unpinned.rows).toEqual([null]);
        expect(stepColours(unpinned.text)).toEqual(['#75a8c9']);
      } finally {
        adapter.dispose();
      }
    });
  }
);

describe(
  'a running step keeps the colour chosen for its input',
  { timeout: 60_000 },
  () => {
    it('draws and exports the offset result in the fitting’s chosen colour', async () => {
      const adapter = await createExactKernelAdapter();
      try {
        // Colour picked on the fitting (marked chosen), then a later step
        // that replaces it: the result must not fall back to the default.
        const { document: base, fitting, offset } = fittingWithOffset();
        const document = setBodyMetadata(base, fitting, {
          [BODY_COLOR_METADATA_KEY]: '#fb923c',
          [BODY_COLOR_CHOSEN_METADATA_KEY]: true
        });
        const derived = await adapter.syncDocument(document);
        expect(derived.exportableBodyIds).toEqual([offset]);
        expect(derived.bodyRepresentations[offset]!.color).toBe('#fb923c');
        const exported = await adapter.exportStepBodies(document);
        expect(exported.colors).toEqual(['#fb923c']);
        expect(stepColours(exported.text)).toEqual(['#fb923c']);
      } finally {
        adapter.dispose();
      }
    });
  }
);
