import type { ProjectDocument } from '@openzcad/shared';
import { fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FileImportHost } from './fileImportRun';
import type { ImportRunOutcome } from './importProgress';
import {
  noteProjectUsed,
  runStartImport,
  startImportFate
} from './startImportDiscard';

const made = {
  projectId: 'p',
  name: 'part',
  featureOrder: [] as unknown[],
  derived: {}
} as unknown as ProjectDocument;
const failed: ImportRunOutcome = { tone: 'error', message: 'too small' };

describe('startImportFate', () => {
  it('discards the project only when its import failed and it is untouched', () => {
    expect(startImportFate(made, made, failed)).toBe('discard');
    // A rebuild of the empty model is not an edit.
    expect(
      startImportFate(made, { ...made, derived: {} as never }, failed)
    ).toBe('discard');
  });

  it('keeps it when the import ended without saying how', () => {
    expect(startImportFate(made, made, null)).toBe('keep');
  });

  it('keeps anything the user or the import put in it', () => {
    expect(startImportFate(made, { ...made, name: 'Bolt' }, failed)).toBe(
      'keep'
    );
    expect(
      startImportFate(made, { ...made, featureOrder: ['f'] as never }, failed)
    ).toBe('keep');
    expect(startImportFate(made, null, failed)).toBe('keep');
    expect(
      startImportFate(made, { ...made, projectId: 'q' as never }, failed)
    ).toBe('keep');
    expect(startImportFate(made, made, { ...failed, landed: true })).toBe(
      'keep'
    );
    for (const tone of ['ok', 'cancelled', 'warning'] as const)
      expect(startImportFate(made, made, { tone, message: '' })).toBe('keep');
  });
});

describe('a library import into the project made for it', () => {
  /** The workspace: one project open, cards shown on any run. */
  function workspace() {
    const card = { start: vi.fn(), update: vi.fn(), finish: vi.fn() };
    const host = {
      refuseImportOnCard: vi.fn(),
      createImportProgressSink: vi.fn(() => card)
    } as unknown as FileImportHost;
    const state = { open: made as ProjectDocument | null };
    const discard = vi.fn();
    return {
      card,
      host,
      state,
      discard,
      importing: (run: (host: FileImportHost) => Promise<void>) =>
        runStartImport({ made, host, run, open: () => state.open, discard })
    };
  }

  /** An STL or STEP the file's own run refuses, after `meanwhile`. */
  const refused =
    (meanwhile: () => void = () => undefined) =>
    async (host: FileImportHost) => {
      const sink = host.createImportProgressSink();
      sink.start({ fileName: 'part.stl', phases: ['reading'] });
      await Promise.resolve();
      meanwhile();
      sink.finish(failed);
    };

  afterEach(() => {
    document.body.replaceChildren();
  });

  it('discards the project when the file is refused, and says why', async () => {
    const { card, discard, importing } = workspace();
    await importing(refused());
    expect(discard).toHaveBeenCalledExactlyOnceWith(
      'part.stl was not imported. too small'
    );
    // The card still hears everything.
    expect(card.start).toHaveBeenCalledOnce();
    expect(card.finish).toHaveBeenCalledExactlyOnceWith(failed);
  });

  it('discards it when the files are refused before they are read', async () => {
    const { host, discard, importing } = workspace();
    await importing(async (own) =>
      own.refuseImportOnCard('2 files', 'Select one.')
    );
    expect(host.refuseImportOnCard).toHaveBeenCalledWith(
      '2 files',
      'Select one.'
    );
    expect(discard).toHaveBeenCalledExactlyOnceWith(
      '2 files was not imported. Select one.'
    );
  });

  // A refused DXF or 3MF, a canceled units question and a Shapr3D preview
  // end the import with no card, and left the cleanup waiting for one.
  it('is over once the import ends, whatever fails in the project later', async () => {
    const { host, discard, importing } = workspace();
    await importing(async () => undefined);
    // The Shapr3D card's Apply, or Import CAD files, from the workspace.
    const later = host.createImportProgressSink();
    later.start({ fileName: 'other.step', phases: ['reading'] });
    later.finish(failed);
    host.refuseImportOnCard('notes.txt', 'cannot import');
    await Promise.resolve();
    expect(discard).not.toHaveBeenCalled();
  });

  it('is not answered by another run that fails while it is under way', async () => {
    const { host, discard, importing } = workspace();
    let read!: () => void;
    const reading = new Promise<void>((resolve) => (read = resolve));
    const ended = importing(() => reading);
    host.refuseImportOnCard('2 files', 'Select one.');
    const backup = host.createImportProgressSink();
    backup.start({ fileName: 'part.openzcad', phases: ['writing'] });
    backup.finish(failed);
    read();
    await ended;
    expect(discard).not.toHaveBeenCalled();
  });

  it('leaves a project alone that is closed, reopened, locked or edited by then', async () => {
    for (const open of [
      // Closed, held by another tab, or in a mode that only reads it.
      null,
      // Read again from this device: the same project, another document.
      { ...made, featureOrder: [] },
      // Renamed, and named back.
      { ...made, name: 'part', version: 3 }
    ] as (ProjectDocument | null)[]) {
      const { state, discard, importing } = workspace();
      await importing(refused(() => (state.open = open)));
      expect(discard).not.toHaveBeenCalled();
    }
  });

  it('leaves a project alone that was used while the file was read', async () => {
    const stage = document.createElement('button');
    document.body.append(stage);
    for (const use of [
      () => fireEvent.pointerDown(stage),
      () => fireEvent.keyDown(document.body, { key: 'k' }),
      () => fireEvent.drop(stage),
      noteProjectUsed
    ]) {
      const { discard, importing } = workspace();
      await importing(refused(use));
      expect(discard).not.toHaveBeenCalled();
    }
  });

  it('does not take its own units question for a use of the project', async () => {
    const question = document.createElement('div');
    question.setAttribute('role', 'dialog');
    question.append(document.createElement('button'));
    document.body.append(question);
    const { discard, importing } = workspace();
    await importing(
      refused(() => {
        fireEvent.pointerDown(question.firstElementChild!);
        fireEvent.keyDown(question.firstElementChild!, { key: 'Enter' });
      })
    );
    expect(discard).toHaveBeenCalledOnce();
  });

  it('keeps the project when the import itself breaks', async () => {
    const { discard, importing } = workspace();
    await expect(
      importing(async () => {
        throw new Error('chunk');
      })
    ).rejects.toThrow('chunk');
    fireEvent.pointerDown(document.body);
    expect(discard).not.toHaveBeenCalled();
  });
});
