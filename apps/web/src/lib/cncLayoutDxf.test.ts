import { describe, expect, it, vi } from 'vitest';
import {
  addPrimitiveFeature,
  createProjectDocument,
  filletEdges,
  listFeaturesInOrder
} from '@openzcad/document-core';
import { toUserId, type BodyId, type ProjectDocument } from '@openzcad/shared';

import { writeCncLayoutDxf } from './cncLayoutDxf';
import type { RowExportBuild } from './rowExportScope';

const document = { name: 'Parts' } as unknown as ProjectDocument;
const plate = 'body_plate' as BodyId;

/** A row build of the plate alone, sound. */
const soundBuild: RowExportBuild = {
  bodies: [{ bodyId: plate, name: 'Plate' }],
  built: [{ bodyId: plate, consumed: false }],
  featureWarnings: [],
  sketchProjections: {}
};

function run(
  exportModel: ReturnType<typeof vi.fn>,
  save = vi.fn(async () => true),
  allShownBodies = false,
  scopeNote: string | null = null,
  target: ProjectDocument = document,
  exportBuild = vi.fn(async () => soundBuild)
) {
  const announce = vi.fn();
  return {
    announce,
    save,
    exportBuild,
    done: writeCncLayoutDxf({
      geometry: { exportModel, exportBuild } as never,
      target: { document: target, bodyIds: [plate], allShownBodies },
      units: 'inch',
      stem: 'Parts',
      scopeNote,
      save,
      announce
    })
  };
}

describe('writeCncLayoutDxf', () => {
  it('asks for the layout of the export bodies and names what was left out', async () => {
    const exportModel = vi.fn(async () => ({
      text: 'DXF',
      warnings: ['Ball has no flat face to lay it on']
    }));
    const { announce, save, done } = run(exportModel);
    await done;
    expect(exportModel).toHaveBeenCalledWith('dxf', document, [plate], {
      units: 'inch',
      cncLayout: {}
    });
    expect(save).toHaveBeenCalledWith('Parts-cnc.dxf', 'dxf', 'DXF');
    expect(announce).toHaveBeenLastCalledWith(
      'Exported the CNC cut layout to Parts-cnc.dxf, one layer per face height. Left out: Ball has no flat face to lay it on.'
    );
  });

  it('passes a configuration export through as every shown body', async () => {
    // A row is scoped from its own build, which here holds nothing back.
    const row = createProjectDocument('Parts', toUserId('user_cnc_sound'));
    const exportModel = vi.fn(async () => ({ text: 'DXF', warnings: [] }));
    const { announce, exportBuild, done } = run(
      exportModel,
      vi.fn(async () => true),
      true,
      null,
      row
    );
    await done;
    expect(exportBuild).toHaveBeenCalledWith(row);
    expect(exportModel).toHaveBeenCalledWith('dxf', row, [plate], {
      units: 'inch',
      cncLayout: {},
      allShownBodies: true
    });
    expect(announce).toHaveBeenLastCalledWith(
      'Exported the CNC cut layout to Parts-cnc.dxf, one layer per face height.'
    );
  });

  it('reports a cancelled save and the adapter refusal', async () => {
    const cancelled = run(
      vi.fn(async () => ({ text: 'DXF', warnings: [] })),
      vi.fn(async () => false)
    );
    await cancelled.done;
    expect(cancelled.announce).toHaveBeenLastCalledWith(
      'CNC layout export cancelled.'
    );
    const refused = run(
      vi.fn(async () => {
        throw new Error(
          'Nothing to lay out: Ball has no flat face to lay it on.'
        );
      })
    );
    await refused.done;
    expect(refused.save).not.toHaveBeenCalled();
    expect(refused.announce).toHaveBeenLastCalledWith(
      'Nothing to lay out: Ball has no flat face to lay it on.'
    );
  });

  it('carries the scope’s omission and stale notes into the completion status', async () => {
    const note =
      'Pad Body not exported: “Pad” failed to rebuild, so it has no geometry to write. Fix or suppress the failed feature in History to export it.';
    const { announce, exportBuild, done } = run(
      vi.fn(async () => ({ text: 'DXF', warnings: ['Ball has no flat face'] })),
      vi.fn(async () => true),
      false,
      note
    );
    await done;
    // The model on screen has its scope already; no row is built for it.
    expect(exportBuild).not.toHaveBeenCalled();
    expect(announce).toHaveBeenLastCalledWith(
      `Exported the CNC cut layout to Parts-cnc.dxf, one layer per face height. Left out: Ball has no flat face. ${note}`
    );
  });

  it('holds a row’s failed bodies out of its layout and says so', async () => {
    // A row whose Round failed: the unrounded Stock stands under its id.
    let row = addPrimitiveFeature(
      createProjectDocument('Parts', toUserId('user_cnc_row')),
      {
        name: 'Base',
        primitiveKind: 'box',
        dimensions: { width: 6, height: 6, depth: 6 }
      }
    );
    const base = row.bodyOrder.at(-1)!;
    row = addPrimitiveFeature(row, {
      name: 'Stock',
      primitiveKind: 'box',
      dimensions: { width: 20, height: 10, depth: 5 }
    });
    const rounded = filletEdges(row, {
      name: 'Round',
      targetBodyId: row.bodyOrder.at(-1)!,
      edgeHashes: [1],
      size: 100
    });
    const round = listFeaturesInOrder(rounded.document).find(
      (feature) => feature.name === 'Round'
    )!;
    const exportBuild = vi.fn(async (): Promise<RowExportBuild> => ({
      bodies: [
        { bodyId: base, name: 'Base' },
        { bodyId: rounded.bodyId, name: 'Stock' }
      ],
      built: [
        { bodyId: base, consumed: false },
        { bodyId: rounded.bodyId, consumed: false }
      ],
      featureWarnings: [
        {
          featureId: round.featureId,
          featureName: 'Round',
          kind: 'build-failed' as const,
          message: 'failed'
        }
      ],
      sketchProjections: {}
    }));
    const exportModel = vi.fn(async () => ({ text: 'DXF', warnings: [] }));
    const { announce, done } = run(
      exportModel,
      vi.fn(async () => true),
      true,
      'the active scope’s note, which is not this row’s',
      rounded.document,
      exportBuild
    );
    await done;
    expect(exportBuild).toHaveBeenCalledWith(rounded.document);
    expect(exportModel).toHaveBeenCalledWith('dxf', rounded.document, [plate], {
      units: 'inch',
      cncLayout: {},
      allShownBodies: true,
      excludeBodyIds: [rounded.bodyId]
    });
    expect(announce).toHaveBeenLastCalledWith(
      'Exported the CNC cut layout to Parts-cnc.dxf, one layer per face height. Stock not exported: “Round” failed to rebuild, so it does not match the design. Fix or suppress the failed feature in History to export it.'
    );
  });
});
