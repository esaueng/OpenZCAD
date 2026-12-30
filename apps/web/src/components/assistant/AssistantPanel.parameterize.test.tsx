import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CadPatchProposal } from '@openzcad/ai-contracts';
import {
  addPrimitiveFeature,
  createProjectDocument
} from '@openzcad/document-core';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import { loadAssistantThread } from '../../lib/assistant/history';
import { AssistantPanel } from './AssistantPanel';

/** Boxes with literal sizes: three dimensions each and nothing measured. */
function boxes(...names: string[]): ProjectDocument {
  let document = createProjectDocument('Parts', toUserId('user_a'));
  for (const name of names)
    document = addPrimitiveFeature(document, {
      name,
      primitiveKind: 'box',
      dimensions: { width: 40, height: 30, depth: 20 }
    });
  for (const [index, bodyId] of document.bodyOrder.entries())
    document.derived.bodyRepresentations[bodyId] = {
      bodyId,
      name: names[index]!,
      source: 'primitive',
      consumed: false,
      mesh: {
        kind: 'mesh',
        vertices: new Float32Array(),
        indices: new Uint32Array()
      },
      faceCount: 6,
      color: '#ffffff',
      exportableStep: true,
      volume: 24000,
      bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 40, y: 30, z: 20 } },
      topology: { faces: [], edges: [] }
    };
  return document;
}

type Props = ComponentProps<typeof AssistantPanel>;

function panel(document: ProjectDocument, overrides: Partial<Props> = {}) {
  const props: Props = {
    document,
    selection: { bodyIds: [], featureIds: [], topologies: [] },
    onApply: vi.fn().mockResolvedValue(true),
    onPreview: vi.fn().mockResolvedValue({ ok: true }),
    onDraft: vi.fn(),
    collapsed: false,
    onCollapsedChange: vi.fn(),
    confirmDestructive: false,
    ...overrides
  };
  const view = render(<AssistantPanel {...props} />);
  let id = 0;
  return {
    props,
    ask: (text: string) =>
      act(async () => {
        id += 1;
        view.rerender(<AssistantPanel {...props} request={{ id, text }} />);
      }),
    /** Parameter names of the last proposal that was previewed. */
    proposed: () => {
      const shown = vi
        .mocked(props.onPreview)
        .mock.calls.map(([proposal]) => proposal)
        .filter((proposal): proposal is CadPatchProposal => proposal !== null)
        .at(-1);
      return (
        shown?.operations.map((operation) =>
          operation.kind === 'bind_dimension' ? operation.name : operation.kind
        ) ?? null
      );
    }
  };
}

const sentToTheAi = () =>
  vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')
    .length;

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('asking the assistant to parameterize a part', () => {
  it('answers on the device, with no AI configured', async () => {
    const { ask, proposed } = panel(boxes('Block'));
    await ask('paramiterize this part');
    await waitFor(() => expect(proposed()).toHaveLength(3));
    expect(
      await screen.findByText(/3 parameters will be added at the current size/)
    ).toBeInTheDocument();
    expect(sentToTheAi()).toBe(0);
  });

  it('asks which part, then keeps that answer', async () => {
    const document = boxes('Base', 'Lid');
    const { ask, proposed } = panel(document);
    await ask('parameterize this');
    const question = await screen.findByText(
      'Which part should get parameters?'
    );
    const card = question.closest<HTMLElement>('.assistant-card')!;
    fireEvent.click(within(card).getByRole('button', { name: 'Lid' }));
    fireEvent.click(within(card).getByRole('button', { name: 'Build it' }));
    await waitFor(() => expect(proposed()).toHaveLength(3));
    expect(sentToTheAi()).toBe(0);
    // The card is history now, and reads back as it was answered.
    expect(
      loadAssistantThread(document.projectId).find(
        (entry) => entry.kind === 'questions'
      )
    ).toMatchObject({ sent: true, answers: { parameterize_part: 'Lid' } });
  });

  it('lets several aspects be picked and unpicked before it is sent', async () => {
    const { ask, proposed } = panel(boxes('A', 'B', 'C', 'D'));
    await ask('parameterize all parts');
    const question = await screen.findByText(
      'Which dimensions should become parameters?'
    );
    const card = question.closest<HTMLElement>('.assistant-card')!;
    const sizes = within(card).getByRole('button', { name: 'Sizes (12)' });
    const send = () =>
      within(card).getByRole('button', { name: /Build it|Send/ });
    expect(sizes).toHaveAttribute('aria-pressed', 'false');
    expect(send()).toBeDisabled();
    fireEvent.click(sizes);
    expect(sizes).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(sizes);
    expect(sizes).toHaveAttribute('aria-pressed', 'false');
    expect(send()).toBeDisabled();
    fireEvent.click(sizes);
    fireEvent.click(send());
    await waitFor(() => expect(proposed()).toHaveLength(12));
    expect(sentToTheAi()).toBe(0);
  });

  it('measures a large import first, then answers', async () => {
    const document = boxes('Block');
    const feature = Object.values(document.nodes).find(
      (node) => node.kind === 'feature'
    )!;
    // Only what the check reads: an imported body with many faces.
    Object.assign(feature, {
      data: {
        featureKind: 'imported-step',
        artifactId: 'part',
        sourceName: 'part.step'
      }
    });
    const bodyId = document.bodyOrder[0]!;
    Object.assign(document.derived.bodyRepresentations[bodyId]!, {
      faceCount: 400
    });
    const onAnalyze = vi.fn(
      async (_document: ProjectDocument, editAnalysis: never) => ({
        ...document.derived,
        editAnalysis
      })
    );
    const { ask } = panel(document, { onAnalyze });
    await ask('parameterize this part');
    await waitFor(() =>
      expect(onAnalyze).toHaveBeenCalledWith(document, {
        bodyId,
        faceHashes: []
      })
    );
    // This stand-in has no measurable face, and it says so.
    expect(
      await screen.findByText(/could not find a dimension on this part/)
    ).toBeInTheDocument();
    expect(sentToTheAi()).toBe(0);
  });

  it('says what it can do when the wording needs an AI there is none of', async () => {
    const { ask, props } = panel(boxes('Block'));
    await ask('parameterize the left arm');
    expect(props.onDraft).toHaveBeenLastCalledWith('parameterize the left arm');
    expect(
      screen.getByText(/add parameters without the AI/)
    ).toBeInTheDocument();
    expect(sentToTheAi()).toBe(0);
  });

  it('sends wording it cannot read to the AI', async () => {
    const { ask } = panel(boxes('Block'), {
      effectiveAssistant: {
        configured: true,
        provider: 'openrouter',
        model: 'openai/gpt-6-luna',
        reasoningEffort: 'low'
      }
    });
    await ask('parameterize the left arm');
    await waitFor(() => expect(sentToTheAi()).toBeGreaterThan(0));
    const [, init] = vi
      .mocked(fetch)
      .mock.calls.find(([, options]) => options?.method === 'POST')!;
    const body = JSON.parse(init!.body as string) as {
      operations: string[];
      digest: { editCatalog: { dimensions: unknown[] } };
    };
    expect(body.operations).toContain('bind_dimension');
    expect(body.digest.editCatalog.dimensions).toHaveLength(3);
  });

  it('reports a refused preflight without adding anything', async () => {
    const { ask, props } = panel(boxes('Block'), {
      onPreview: vi.fn(async (proposal) =>
        proposal
          ? { ok: false as const, reason: 'The body changed.' }
          : { ok: true as const }
      )
    });
    await ask('parameterize this part');
    expect(
      (await screen.findAllByText(/did not pass exact geometry preflight/))
        .length
    ).toBeGreaterThan(0);
    expect(props.onApply).not.toHaveBeenCalled();
  });
});
