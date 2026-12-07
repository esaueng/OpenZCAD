import { describe, expect, it, vi } from 'vitest';
import type { CadPatchProposal } from '@openzcad/ai-contracts';
import type { AnyCommand } from '@openzcad/command-system';
import type {
  DrawingSheet,
  DrawingSheetId,
  ProjectDocument
} from '@openzcad/shared';
import type { LiveAgentCheck } from '../agent/liveAgentWorkspace';
import type { DrawingPatchHost } from './assistantPreflight';

/**
 * The assistant's drawing Preview and Apply load `assistantPreflight` on the
 * gesture (App.tsx), as they always did, and run from it: the tests load it
 * the same way. A preflight that passes needs a drawn sheet (the
 * drawing-assistant e2e covers it); these drive everything around it.
 */
const { applyDrawingPatch, previewDrawingPatch } =
  await import('./assistantPreflight');

const SHEET_ID = 'sheet_1' as DrawingSheetId;
const DOCUMENT = { projectId: 'p', version: 7 } as unknown as ProjectDocument;
const COMMANDS = [{ type: 'drawing' }] as unknown as AnyCommand[];
const NOTE = { annotationId: 'a1' };
const AGENT_PLAN = {
  sheet: { sheetId: SHEET_ID, annotations: [NOTE] } as unknown as DrawingSheet,
  leftOut: [] as string[],
  commands: COMMANDS
};
const proposal = (kind: string) =>
  ({
    operations: [{ kind, sheetId: SHEET_ID }]
  }) as unknown as CadPatchProposal;
const agentCheck = async () =>
  ({ drawing: AGENT_PLAN }) as unknown as LiveAgentCheck;

function host(live: ProjectDocument | undefined = DOCUMENT) {
  const fake: DrawingPatchHost = {
    liveDocument: () => live,
    // Outside Draw: the assistant's own preflight refuses.
    assistantSource: () => null,
    autoDimensionPreview: { current: null },
    setDrawingPreview: vi.fn(),
    setStatus: vi.fn(),
    requestTransaction: vi.fn(() => true)
  };
  return fake;
}

describe('previewDrawingPatch', () => {
  it('draws an agent’s checked annotations on the sheet at this version, keeping no plan', async () => {
    const fake = host();
    await expect(
      previewDrawingPatch(fake, {
        current: DOCUMENT,
        proposal: proposal('auto_dimension_drawing'),
        stillCurrent: () => true,
        agentCheck
      })
    ).resolves.toEqual({ ok: true });
    expect(fake.setDrawingPreview).toHaveBeenCalledWith({
      sheetId: SHEET_ID,
      annotations: [NOTE],
      version: 7
    });
    expect(fake.setStatus).toHaveBeenCalledWith(
      'Previewing the proposed annotations.'
    );
    // An agent's check is applied by the agent: no plan is kept here.
    expect(fake.autoDimensionPreview.current).toBeNull();
  });

  it('says what an auto-dimension request left out', async () => {
    const fake = host();
    await previewDrawingPatch(fake, {
      current: DOCUMENT,
      proposal: proposal('auto_dimension_drawing'),
      stillCurrent: () => true,
      agentCheck: async () =>
        ({
          drawing: { ...AGENT_PLAN, leftOut: ['1 hole'] }
        }) as unknown as LiveAgentCheck
    });
    expect(fake.setStatus).toHaveBeenCalledWith(
      'Previewing the proposed annotations. Left out: 1 hole.'
    );
  });

  it('shows nothing once a newer preview replaced it, before or after the agent’s check', async () => {
    const fake = host();
    await expect(
      previewDrawingPatch(fake, {
        current: DOCUMENT,
        proposal: proposal('add_drawing_annotations'),
        stillCurrent: () => false,
        agentCheck
      })
    ).resolves.toEqual({
      ok: false,
      reason: 'A newer preview replaced this one.'
    });
    let current = true;
    await expect(
      previewDrawingPatch(fake, {
        current: DOCUMENT,
        proposal: proposal('add_drawing_annotations'),
        stillCurrent: () => current,
        agentCheck: async () => {
          current = false;
          return agentCheck();
        }
      })
    ).resolves.toEqual({
      ok: false,
      reason: 'A newer preview replaced this one.'
    });
    expect(fake.setDrawingPreview).not.toHaveBeenCalled();
    expect(fake.setStatus).not.toHaveBeenCalled();
  });

  it('shows nothing once the agent withdrew its check', async () => {
    const fake = host();
    await expect(
      previewDrawingPatch(fake, {
        current: DOCUMENT,
        proposal: proposal('add_drawing_annotations'),
        stillCurrent: () => true,
        agentCheck: async () => null
      })
    ).resolves.toEqual({ ok: false, reason: 'The agent withdrew this check.' });
    expect(fake.setDrawingPreview).not.toHaveBeenCalled();
  });

  it('throws a refused proposal for the workspace to report', async () => {
    const fake = host();
    await expect(
      previewDrawingPatch(fake, {
        current: DOCUMENT,
        proposal: proposal('add_drawing_annotations'),
        stillCurrent: () => true
      })
    ).rejects.toThrow('Open the sheet in Draw to review a drawing proposal.');
    expect(fake.setDrawingPreview).not.toHaveBeenCalled();
  });
});

describe('applyDrawingPatch', () => {
  it('applies an auto-dimension request exactly as previewed, and clears the preview', () => {
    const fake = host();
    const request = proposal('auto_dimension_drawing');
    fake.autoDimensionPreview.current = {
      proposal: request,
      document: DOCUMENT,
      commands: COMMANDS
    };
    expect(
      applyDrawingPatch(fake, {
        current: DOCUMENT,
        proposal: request,
        label: 'Apply AI annotations'
      })
    ).toBe(true);
    expect(fake.requestTransaction).toHaveBeenCalledWith(
      'Apply AI annotations',
      COMMANDS
    );
    expect(fake.setDrawingPreview).toHaveBeenCalledWith(null);
  });

  it('keeps the preview when the commit was refused', () => {
    const fake = host();
    vi.mocked(fake.requestTransaction).mockReturnValue(false);
    const request = proposal('auto_dimension_drawing');
    fake.autoDimensionPreview.current = {
      proposal: request,
      document: DOCUMENT,
      commands: COMMANDS
    };
    expect(
      applyDrawingPatch(fake, {
        current: DOCUMENT,
        proposal: request,
        label: 'Apply AI annotations'
      })
    ).toBe(false);
    expect(fake.setDrawingPreview).not.toHaveBeenCalled();
  });

  it('refuses an auto-dimension request that was not previewed on this document', () => {
    const fake = host();
    expect(() =>
      applyDrawingPatch(fake, {
        current: DOCUMENT,
        proposal: proposal('auto_dimension_drawing'),
        label: 'Apply AI annotations'
      })
    ).toThrow('The drawing changed since these dimensions were previewed.');
    expect(fake.requestTransaction).not.toHaveBeenCalled();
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

  it('checks other proposals again against the sheet on screen', () => {
    expect(() =>
      applyDrawingPatch(host(), {
        current: DOCUMENT,
        proposal: proposal('add_drawing_annotations'),
        label: 'Apply AI annotations'
      })
    ).toThrow('Open the sheet in Draw to review a drawing proposal.');
  });
});
