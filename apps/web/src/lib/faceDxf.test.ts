import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { BodyId, ProjectDocument } from '@openzcad/shared';

import { writeFaceDxf } from './faceDxf';

/**
 * The face-outline DXF the File action writes: its request, its file and
 * what the status says. The real kernel's elliptical rim is in
 * `test/dxf-face-export.test.ts`.
 */
const document = { name: 'Plate' } as unknown as ProjectDocument;
const bodyId = 'body_plate' as BodyId;
const face = { bodyId, faceHash: 7 };

function run(
  exportModel: ReturnType<typeof vi.fn>,
  save = vi.fn(async () => true)
) {
  const announce = vi.fn();
  return {
    announce,
    save,
    done: writeFaceDxf({
      geometry: { exportModel } as never,
      document,
      bodyId,
      face,
      units: 'inch',
      stem: 'Plate',
      save,
      announce
    })
  };
}

describe('writeFaceDxf', () => {
  it('writes the picked face in the export unit and names the file', async () => {
    const exportModel = vi.fn(async () => ({
      text: 'DXF',
      warnings: [],
      sampledCurves: 0
    }));
    const { announce, save, done } = run(exportModel);
    await done;
    expect(exportModel).toHaveBeenCalledWith('dxf', document, [bodyId], {
      units: 'inch',
      face
    });
    expect(save).toHaveBeenCalledWith('Plate-face.dxf', 'dxf', 'DXF');
    expect(announce.mock.calls.map(([message]) => message as string)).toEqual([
      'Exporting face outline as DXF…',
      'Exported face outline to Plate-face.dxf.'
    ]);
  });

  it('says when the outline holds a curve as straight segments (#2833)', async () => {
    const exportModel = vi.fn(async () => ({
      text: 'DXF',
      warnings: [],
      sampledCurves: 1
    }));
    const { announce, done } = run(exportModel);
    await done;
    expect(announce).toHaveBeenLastCalledWith(
      'Exported face outline to Plate-face.dxf. Curved edges are written as straight segments.'
    );
  });

  it('says nothing of curves when the save is cancelled', async () => {
    const exportModel = vi.fn(async () => ({
      text: 'DXF',
      warnings: [],
      sampledCurves: 1
    }));
    const { announce, done } = run(
      exportModel,
      vi.fn(async () => false)
    );
    await done;
    expect(announce).toHaveBeenLastCalledWith('DXF export cancelled.');
  });

  it('leaves a failure to the caller, which words every export failure', async () => {
    const exportModel = vi.fn(async () => {
      throw new Error(
        'DXF export needs a planar face; the selected face is cylinder.'
      );
    });
    const { save, done } = run(exportModel);
    await expect(done).rejects.toThrow(/needs a planar face/);
    expect(save).not.toHaveBeenCalled();
  });
});

describe('the File action reaches writeFaceDxf without the network', () => {
  it('imports it statically, never as a chunk fetched on first use', () => {
    // A browser tab registers no offline shell, so a lazy chunk needs the
    // network (or fails as stale after a deploy); the face export never did.
    const app = readFileSync(resolve(__dirname, '../App.tsx'), 'utf8');
    expect(app).toMatch(
      /^import \{ writeFaceDxf \} from '\.\/lib\/faceDxf';$/m
    );
    expect(app).not.toMatch(/import\(\s*'\.\/lib\/faceDxf'\s*\)/);
  });
});
