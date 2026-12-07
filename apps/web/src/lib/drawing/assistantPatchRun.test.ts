import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CadPatchProposal } from '@openzcad/ai-contracts';
import type { AnyCommand } from '@openzcad/command-system';
import type { DrawingSheetId, ProjectDocument } from '@openzcad/shared';
import type { LiveAgentCheck } from '../agent/liveAgentWorkspace';
import type { DrawingAssistantSource } from './assistantContext';
import type * as AssistantPreflight from './assistantPreflight';
import type { DrawingPatchPreflight } from './assistantPreflight';
import type { DrawingPatchHost } from './assistantPatchRun';

const preflightDrawingPatch =
  vi.fn<typeof AssistantPreflight.preflightDrawingPatch>();

vi.mock('./assistantPreflight', async (importOriginal) => ({
  ...(await importOriginal<typeof AssistantPreflight>()),
  preflightDrawingPatch: (
    ...args: Parameters<typeof AssistantPreflight.preflightDrawingPatch>
  ) => preflightDrawingPatch(...args)
}));

/**
 * The assistant's drawing Preview and Apply load this module on the gesture
 * (App.tsx), where they already loaded `assistantPreflight`: the tests load
 * it the same way.
 */
const { applyDrawingPatch, previewDrawingPatch } =
  await import('./assistantPatchRun');

const SHEET_ID = 'sheet_1' as DrawingSheetId;
const DOCUMENT = { projectId: 'p', version: 7 } as unknown as ProjectDocument;
const SOURCE = { sheetId: SHEET_ID } as unknown as DrawingAssistantSource;
const COMMANDS = [{ type: 'drawing' }] as unknown as AnyCommand[];
const NOTE = { annotationId: 'a1' };
const PLAN = {
  sheet: { sheetId: SHEET_ID, annotations: [NOTE] },
  leftOut: [] as string[],
  commands: COMMANDS
} as unknown as DrawingPatchPreflight;
const proposal = (kind: string) =>
  ({
    operations: [{ kind, sheetId: SHEET_ID }]
  }) as unknown as CadPatchProposal;

beforeEach(() => {
  preflightDrawingPatch.mockReset().mockReturnValue(PLAN);
});

function host(live: ProjectDocument | undefined = DOCUMENT) {
  const fake: DrawingPatchHost = {
    liveDocument: () => live,
    assistantSource: () => SOURCE,
    autoDimensionPreview: { current: null },
    setDrawingPreview: vi.fn(),
    setStatus: vi.fn(),
    requestTransaction: vi.fn(() => true)
  };
  return fake;
}

describe('previewDrawingPatch', () => {
  it('draws the checked annotations on the sheet at this version', async () => {
    const fake = host();
    await expect(
      previewDrawingPatch(fake, {
        current: DOCUMENT,
        proposal: proposal('add_drawing_annotations'),
        stillCurrent: () => true
      })
    ).resolves.toEqual({ ok: true });
    expect(preflightDrawingPatch).toHaveBeenCalledWith(
      DOCUMENT,
      expect.anything(),
      SOURCE
    );
    expect(fake.setDrawingPreview).toHaveBeenCalledWith({
      sheetId: SHEET_ID,
      annotations: [NOTE],
      version: 7
    });
    expect(fake.setStatus).toHaveBeenCalledWith(
      'Previewing the proposed annotations.'
    );
    expect(fake.autoDimensionPreview.current).toBeNull();
  });

  it('keeps an auto-dimension plan for its Apply and says what it left out', async () => {
    preflightDrawingPatch.mockReturnValue({ ...PLAN, leftOut: ['1 hole'] });
    const fake = host();
    const request = proposal('auto_dimension_drawing');
    await previewDrawingPatch(fake, {
      current: DOCUMENT,
      proposal: request,
      stillCurrent: () => true
    });
    expect(fake.autoDimensionPreview.current).toEqual({
      proposal: request,
      document: DOCUMENT,
      commands: COMMANDS
    });
    expect(fake.setStatus).toHaveBeenCalledWith(
      'Previewing the proposed annotations. Left out: 1 hole.'
    );
  });

  it('shows nothing once a newer preview replaced it', async () => {
    const fake = host();
    await expect(
      previewDrawingPatch(fake, {
        current: DOCUMENT,
        proposal: proposal('add_drawing_annotations'),
        stillCurrent: () => false
      })
    ).resolves.toEqual({
      ok: false,
      reason: 'A newer preview replaced this one.'
    });
    expect(fake.setDrawingPreview).not.toHaveBeenCalled();
  });

  it('shows an agent’s own check, and nothing once the agent withdrew it', async () => {
    const fake = host();
    await expect(
      previewDrawingPatch(fake, {
        current: DOCUMENT,
        proposal: proposal('add_drawing_annotations'),
        stillCurrent: () => true,
        agentCheck: async () => null
      })
    ).resolves.toEqual({ ok: false, reason: 'The agent withdrew this check.' });
    await previewDrawingPatch(fake, {
      current: DOCUMENT,
      proposal: proposal('auto_dimension_drawing'),
      stillCurrent: () => true,
      agentCheck: async () => ({ drawing: PLAN }) as unknown as LiveAgentCheck
    });
    expect(preflightDrawingPatch).not.toHaveBeenCalled();
    // An agent's check is applied by the agent: no plan is kept here.
    expect(fake.autoDimensionPreview.current).toBeNull();
    expect(fake.setDrawingPreview).toHaveBeenCalledTimes(1);
  });

  it('throws a refused proposal for the workspace to report', async () => {
    preflightDrawingPatch.mockImplementation(() => {
      throw new Error('Open the sheet in Draw to review a drawing proposal.');
    });
    await expect(
      previewDrawingPatch(host(), {
        current: DOCUMENT,
        proposal: proposal('add_drawing_annotations'),
        stillCurrent: () => true
      })
    ).rejects.toThrow('Open the sheet in Draw');
  });
});

describe('applyDrawingPatch', () => {
  it('commits the checked commands as one step and clears the preview', () => {
    const fake = host();
    expect(
      applyDrawingPatch(fake, {
        current: DOCUMENT,
        proposal: proposal('add_drawing_annotations'),
        label: 'Apply AI annotations'
      })
    ).toBe(true);
    expect(fake.requestTransaction).toHaveBeenCalledWith(
      'Apply AI annotations',
      COMMANDS
    );
    expect(fake.setDrawingPreview).toHaveBeenCalledWith(null);
  });

  it('applies an auto-dimension request exactly as previewed', () => {
    const fake = host();
    const request = proposal('auto_dimension_drawing');
    const previewed = [{ type: 'previewed' }] as unknown as AnyCommand[];
    fake.autoDimensionPreview.current = {
      proposal: request,
      document: DOCUMENT,
      commands: previewed
    };
    applyDrawingPatch(fake, {
      current: DOCUMENT,
      proposal: request,
      label: 'Apply AI annotations'
    });
    expect(preflightDrawingPatch).not.toHaveBeenCalled();
    expect(fake.requestTransaction).toHaveBeenCalledWith(
      'Apply AI annotations',
      previewed
    );
  });

  it('refuses once the document changed under the proposal', () => {
    const fake = host({ ...DOCUMENT });
    expect(() =>
      applyDrawingPatch(fake, {
        current: DOCUMENT,
        proposal: proposal('add_drawing_annotations'),
        label: 'Apply AI annotations'
      })
    ).toThrow('The document changed while the proposal was checked.');
    expect(fake.requestTransaction).not.toHaveBeenCalled();
  });

  it('keeps the preview when the commit was refused', () => {
    const fake = host();
    vi.mocked(fake.requestTransaction).mockReturnValue(false);
    expect(
      applyDrawingPatch(fake, {
        current: DOCUMENT,
        proposal: proposal('add_drawing_annotations'),
        label: 'Apply AI annotations'
      })
    ).toBe(false);
    expect(fake.setDrawingPreview).not.toHaveBeenCalled();
  });
});
