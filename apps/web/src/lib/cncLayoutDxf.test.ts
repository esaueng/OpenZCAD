import { describe, expect, it, vi } from 'vitest';
import type { BodyId, ProjectDocument } from '@openzcad/shared';

import { writeCncLayoutDxf } from './cncLayoutDxf';

const document = { name: 'Parts' } as unknown as ProjectDocument;
const plate = 'body_plate' as BodyId;

function run(
  exportModel: ReturnType<typeof vi.fn>,
  save = vi.fn(async () => true),
  rowId: string | null = null
) {
  const announce = vi.fn();
  return {
    announce,
    save,
    done: writeCncLayoutDxf({
      geometry: { exportModel } as never,
      target: { document, bodyIds: [plate], rowId },
      units: 'inch',
      stem: 'Parts',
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

  it('says when the layout writes a curve as straight segments (#2833)', async () => {
    // An elliptical rim on an upward face is a polyline in R12; the note
    // comes before what was left out, which is about other parts.
    const exportModel = vi.fn(async () => ({
      text: 'DXF',
      warnings: ['Ball has no flat face to lay it on'],
      sampledCurves: 2
    }));
    const { announce, done } = run(exportModel);
    await done;
    expect(announce).toHaveBeenLastCalledWith(
      'Exported the CNC cut layout to Parts-cnc.dxf, one layer per face height. Curved edges are written as straight segments. Left out: Ball has no flat face to lay it on.'
    );
  });

  it('hands another configuration row to the worker to plan, as STEP does', async () => {
    // The open document and the row's id: the worker applies the row and
    // the kernel plans its layout, so nothing is built or scoped here.
    const exportModel = vi.fn(async () => ({ text: 'DXF', warnings: [] }));
    const { announce, done } = run(
      exportModel,
      vi.fn(async () => true),
      'wide'
    );
    await done;
    expect(exportModel).toHaveBeenCalledWith('dxf', document, [plate], {
      units: 'inch',
      cncLayout: {},
      rowId: 'wide'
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

  it('says the notes the layout came back with, for the model and for a row', async () => {
    const note =
      'Pad Body not exported: “Pad” failed to rebuild, so it has no geometry to write. Fix or suppress the failed feature in History to export it.';
    for (const rowId of [null, 'broken']) {
      const { announce, done } = run(
        vi.fn(async () => ({
          text: 'DXF',
          warnings: ['Ball has no flat face'],
          scope: { heldOut: 1, stale: 0, note }
        })),
        vi.fn(async () => true),
        rowId
      );
      await done;
      expect(announce).toHaveBeenLastCalledWith(
        `Exported the CNC cut layout to Parts-cnc.dxf, one layer per face height. Left out: Ball has no flat face. ${note}`
      );
    }
  });

  it('says nothing more than the layout’s own scope says (P3)', async () => {
    // The kernel reads the stale bodies over the ones it laid out: a body
    // it left out comes back in `warnings` alone, and is said once.
    const { announce, done } = run(
      vi.fn(async () => ({
        text: 'DXF',
        warnings: ['Knob has no flat face to lay it on'],
        scope: { heldOut: 0, stale: 0, note: null }
      }))
    );
    await done;
    expect(announce).toHaveBeenLastCalledWith(
      'Exported the CNC cut layout to Parts-cnc.dxf, one layer per face height. Left out: Knob has no flat face to lay it on.'
    );
  });
});
