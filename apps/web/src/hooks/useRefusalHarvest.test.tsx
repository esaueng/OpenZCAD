import { act, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  addPrimitiveFeature,
  filletEdges,
  createProjectDocument,
  listFeaturesInOrder,
  listParameters,
  setParameter
} from '@openzcad/document-core';
import { requireExactDerivedState,
  toUserId,
  type ExactDerivedState,
  type FeatureWarning
} from '@openzcad/shared';
import { useRefusalHarvest } from './useRefusalHarvest';
import { ParameterRow } from '../components/ParameterRows';
import { ToolCard } from '../components/ToolCard';
import { splitRefusal } from '../lib/featureValidation';
import {
  parameterRefusalDiagnostic,
  presentedBuildWarning
} from '../lib/parameterEdit';
import { buildRefusalReproduction } from '../lib/refusalReproduction';
import type { DirectEditFixture } from '../lib/directEditFixture';
import type { RefusalCapture } from '../lib/refusalHarvest';

function scene() {
  const document = addPrimitiveFeature(
    setParameter(createProjectDocument('Private', toUserId('local')), {
      name: 'height',
      expression: '10'
    }),
    {
      name: 'Box',
      primitiveKind: 'box',
      dimensions: { width: 10, depth: 10, height: 'height' }
    }
  );
  const warning: FeatureWarning = {
    featureId: listFeaturesInOrder(document)[0]!.featureId,
    featureName: 'Box',
    kind: 'build-failed',
    message: 'Feature "Box": The solid could not be built.\nKernel detail'
  };
  const derived: ExactDerivedState = {
    ...requireExactDerivedState(document.derived),
    warnings: [warning.message],
    featureWarnings: [warning]
  };
  return { document, warning, derived };
}

describe('edit refusal ownership', () => {
  it('connects edit rebuilds to the matching row and exported reproduction, without background interference', async () => {
    const user = userEvent.setup();
    const { document, warning, derived } = scene();
    const track = vi.fn();
    const saved = vi.fn<(fixture: DirectEditFixture) => void>();
    const rebuild = vi.fn(async () => derived);
    const prospective = setParameter(document, {
      name: 'height',
      expression: '-1'
    });
    function Workspace() {
      const harvest = useRefusalHarvest({
        document,
        currentDocument: () => document,
        warnings: [],
        rebuild,
        track
      });
      const saveCapture = (capture: RefusalCapture) =>
        saved(
          buildRefusalReproduction({
            ...capture,
            kernel: {
              adapter: 'remus',
              packageVersion: 'test',
              sourceCommit: 'test'
            }
          })
        );
      const diagnostic = splitRefusal(
        warning.message.replace(/^Feature "[^"]+":\s*/, '')
      );
      const toolSave = harvest.reproductionFor(
        'operation',
        diagnostic,
        saveCapture
      );
      return (
        <>
          <ParameterRow
            parameter={listParameters(document)[0]!}
            value={10}
            onSet={async () => {
              await harvest.syncParameterCandidate('height', prospective);
              return warning.message;
            }}
            reproductionFor={(message) =>
              harvest.reproductionFor('parameter:height', message, saveCapture)
            }
          />
          <ToolCard
            model={{
              icon: 'extrude',
              title: 'Extrude',
              eyebrow: 'create',
              hint: 'Edit',
              error: diagnostic
            }}
            onClose={vi.fn()}
            {...(toolSave ? { onSaveReproduction: toolSave } : {})}
          />
          <button onClick={() => void rebuild()}>Background copy</button>
          <button onClick={() => void harvest.syncCandidate(prospective)}>
            Tool attempt
          </button>
        </>
      );
    }
    render(<Workspace />);
    const input = screen.getByLabelText('Expression for height');
    await user.clear(input);
    await user.type(input, '-1{Enter}');
    const save = await screen.findByRole('button', {
      name: 'Save reproduction'
    });
    expect(save.closest('.parameter-feedback')).not.toBeNull();
    expect(track).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('button', { name: 'Background copy' }));
    expect(track).toHaveBeenCalledOnce();
    await user.click(save);
    const fixture = saved.mock.calls[0]![0];
    expect(fixture.document).not.toBeNull();
    expect(listParameters(fixture.document!)[0]!.expression).toBe('-1');
    expect(fixture.observed.warningKind).toBe('build-failed');
    await user.click(screen.getByRole('button', { name: 'Tool attempt' }));
    // The old row error cannot offer another surface's latest capture.
    expect(
      screen
        .getByRole('button', { name: 'Save reproduction' })
        .closest('.parameter-feedback')
    ).toBeNull();
  });

  it.each([
    ['offers', 'the loft it captured', true],
    ['does not offer', 'a same-named loft it did not capture', false]
  ] as const)(
    '%s the reproduction beside a reworded parameter refusal naming %s (#2329)',
    async (_offers, _which, offered) => {
      const user = userEvent.setup();
      const { document, derived: base } = scene();
      const featureId = listFeaturesInOrder(document)[0]!.featureId;
      const missAt = (x: number): FeatureWarning => ({
        featureId,
        featureName: 'Loft',
        kind: 'build-failed',
        message: `Feature "Loft": loft connection point (${x}, -16, 20) is not a vertex of section 1`
      });
      const captured = missAt(-7);
      // Two lofts named alike, missing the same station: the reworded
      // sentences match, and only the kernel's text tells them apart.
      const refused = offered ? captured : missAt(-9);
      const shown = presentedBuildWarning(refused.message, refused);
      expect(shown.message).toBe(
        presentedBuildWarning(captured.message, captured).message
      );
      expect(shown.message).toContain('section 2');
      const derived: ExactDerivedState = {
        ...base,
        warnings: [captured.message],
        featureWarnings: [captured]
      };
      const saved = vi.fn();
      const prospective = setParameter(document, {
        name: 'height',
        expression: '-1'
      });
      function Workspace() {
        const harvest = useRefusalHarvest({
          document,
          currentDocument: () => document,
          warnings: [],
          rebuild: async () => derived,
          track: vi.fn()
        });
        return (
          <ParameterRow
            parameter={listParameters(document)[0]!}
            value={10}
            onSet={async () => {
              await harvest.syncParameterCandidate('height', prospective);
              return shown.message;
            }}
            reproductionFor={(message) =>
              harvest.reproductionFor(
                'parameter:height',
                parameterRefusalDiagnostic(shown, message),
                saved
              )
            }
          />
        );
      }
      render(<Workspace />);
      const input = screen.getByLabelText('Expression for height');
      await user.clear(input);
      await user.type(input, '-1{Enter}');
      expect((await screen.findByRole('alert')).textContent).toContain(
        'does not meet section 2 at a corner'
      );
      if (!offered) {
        expect(
          screen.queryByRole('button', { name: 'Save reproduction' })
        ).toBeNull();
        return;
      }
      await user.click(
        await screen.findByRole('button', { name: 'Save reproduction' })
      );
      expect(saved).toHaveBeenCalledOnce();
    }
  );

  it('ignores another project and late replies after a switch or commit', async () => {
    const { document, warning, derived } = scene();
    let current = document;
    let finish!: (value: ExactDerivedState) => void;
    const rebuild = vi.fn(
      () =>
        new Promise<ExactDerivedState>((resolve) => {
          finish = resolve;
        })
    );
    const track = vi.fn();
    const { result, rerender } = renderHook(() =>
      useRefusalHarvest({
        document: current,
        currentDocument: () => current,
        warnings: [],
        rebuild,
        track
      })
    );
    let pending!: Promise<ExactDerivedState>;
    act(() => {
      pending = result.current.syncCandidate(document);
    });
    current = { ...document, version: document.version + 1 };
    rerender();
    await act(async () => {
      finish(derived);
      await pending;
    });
    expect(track).not.toHaveBeenCalled();
    expect(result.current.captureFor('operation', warning.message)).toBeNull();

    act(() => {
      pending = result.current.syncCandidate(current);
    });
    current = createProjectDocument('Another', toUserId('local'));
    rerender();
    await act(async () => {
      finish(derived);
      await pending;
    });
    expect(track).not.toHaveBeenCalled();

    await act(async () => {
      pending = result.current.syncCandidate(document);
      finish(derived);
      await pending;
    });
    expect(track).not.toHaveBeenCalled();
  });

  it('discards a held operation and late checks even when the next size fails identically', async () => {
    const { document, warning, derived } = scene();
    const save = vi.fn();
    const { result } = renderHook(() =>
      useRefusalHarvest({
        document,
        currentDocument: () => document,
        warnings: [],
        rebuild: async () => derived,
        track: vi.fn()
      })
    );
    const action = () =>
      result.current.reproductionFor('operation', warning.message, save);
    await act(async () => {
      await result.current.syncCandidate(document);
    });
    const previous = action();
    expect(previous).toBeDefined();
    act(() => result.current.discardOperation());
    previous!();
    expect(save).not.toHaveBeenCalled();
    await act(async () => {
      const checking = result.current.syncCandidate(document);
      result.current.discardOperation();
      await checking;
    });
    expect(action()).toBeUndefined();
    await act(async () => {
      const checking = result.current.syncParameterCandidate(
        'height',
        document
      );
      result.current.discardOperation();
      await checking;
    });
    expect(
      result.current.captureFor('parameter:height', warning.message)
    ).not.toBeNull();
  });

  it.each(['pending', 'finished'])(
    'restores only the resumed %s check after an identical refusal',
    async (state) => {
      const { document, warning, derived } = scene();
      const original = setParameter(document, {
        name: 'height',
        expression: '-1'
      });
      const other = setParameter(document, {
        name: 'height',
        expression: '-2'
      });
      const release = new AbortController();
      const { result } = renderHook(() =>
        useRefusalHarvest({
          document,
          currentDocument: () => document,
          warnings: [],
          rebuild: async () => derived,
          track: vi.fn()
        })
      );
      const capture = () =>
        result.current.captureFor('operation', warning.message);
      await act(async () => {
        const pending = result.current.syncCandidate(original, undefined, [], {
          signal: release.signal
        });
        result.current.discardOperation();
        if (state === 'finished') {
          await pending;
          expect(capture()).toBeNull();
          await result.current.syncCandidate(other);
          expect(capture()?.document).toBe(other);
          result.current.discardOperation();
        }
        result.current.resumeOperation(release.signal);
        await pending;
      });
      expect(capture()?.document).toBe(original);
      act(() => {
        result.current.discardOperation();
        release.abort();
        result.current.resumeOperation(release.signal);
      });
      expect(capture()).toBeNull();
    }
  );

  it('checks parameters with the same body lineage requested by the viewport', async () => {
    const { document } = scene();
    const demand = document.bodyOrder;
    expect(demand).not.toHaveLength(0);
    const rebuild = vi.fn(async () => requireExactDerivedState(document.derived));
    const { result } = renderHook(() =>
      useRefusalHarvest({
        document,
        currentDocument: () => document,
        warnings: [],
        rebuild,
        track: vi.fn()
      })
    );
    await act(async () => {
      await result.current.syncParameterCandidate('height', document, demand);
    });
    expect(rebuild).toHaveBeenCalledWith(document, undefined, demand, {
      proposeCarry: false
    });
  });

  it('allows an adopted direct edit to seed a session without dropping its check options or legacy carry', async () => {
    const { document } = scene();
    const rebuild = vi.fn(async () => requireExactDerivedState(document.derived));
    const { result } = renderHook(() =>
      useRefusalHarvest({
        document,
        currentDocument: () => document,
        warnings: [],
        rebuild,
        track: vi.fn()
      })
    );
    const options = {
      signal: new AbortController().signal,
      prepareBodyId: document.bodyOrder[0]!
    };
    const legacy = filletEdges(document, {
      name: 'Edge finish',
      targetBodyId: document.bodyOrder[0]!,
      edgeHashes: [42],
      size: 1
    }).document;
    await act(async () => {
      await result.current.syncCandidate(document, undefined, [], options);
      await result.current.syncCandidate(legacy, undefined, [], options);
    });
    expect(rebuild).toHaveBeenNthCalledWith(1, document, undefined, [], {
      ...options,
      proposeCarry: false
    });
    // The workspace still defaults to a proposal for a hash-only edge.
    expect(rebuild).toHaveBeenNthCalledWith(2, legacy, undefined, [], options);
  });

  it.each(['parameter', 'history'])(
    'keeps full validation for a %s edit upstream of a hash-only fillet',
    async (edit) => {
      const base = scene().document;
      const { document } = filletEdges(base, {
        name: 'Edge finish',
        targetBodyId: base.bodyOrder[0]!,
        edgeHashes: [42],
        size: 1
      });
      const rebuild = vi.fn(async () => requireExactDerivedState(document.derived));
      const { result } = renderHook(() =>
        useRefusalHarvest({
          document,
          currentDocument: () => document,
          warnings: [],
          rebuild,
          track: vi.fn()
        })
      );
      await act(async () => {
        if (edit === 'history')
          await result.current.syncOperationForCommit(document, []);
        else
          await result.current.syncParameterCandidate('height', document, []);
      });
      expect(rebuild).toHaveBeenCalledWith(document);
    }
  );

  it('keeps the latest-started attempt and invalidates old save callbacks', async () => {
    const { document, warning, derived } = scene();
    const finish: Array<(value: ExactDerivedState) => void> = [];
    const rebuild = vi.fn(
      () => new Promise<ExactDerivedState>((resolve) => finish.push(resolve))
    );
    const track = vi.fn();
    const saved = vi.fn();
    const { result } = renderHook(() =>
      useRefusalHarvest({
        document,
        currentDocument: () => document,
        warnings: [],
        rebuild,
        track
      })
    );
    let first!: Promise<ExactDerivedState>;
    let second!: Promise<ExactDerivedState>;
    act(() => {
      first = result.current.syncParameterCandidate('height', document);
    });
    await act(async () => {
      finish[0]!(derived);
      await first;
    });
    const oldSave = result.current.reproductionFor(
      'parameter:height',
      warning.message,
      saved
    )!;
    expect(oldSave).toBeTypeOf('function');
    act(() => {
      first = result.current.syncParameterCandidate('height', document);
      second = result.current.syncParameterCandidate('width', document);
    });
    oldSave();
    expect(saved).not.toHaveBeenCalled();
    await act(async () => {
      finish[2]!(derived);
      await second;
    });
    await act(async () => {
      finish[1]!({ ...derived, featureWarnings: [] });
      await first;
    });
    expect(
      result.current.captureFor('parameter:width', warning.message)
    ).not.toBeNull();
    expect(
      result.current.captureFor('parameter:height', warning.message)
    ).toBeNull();
    expect(
      result.current.captureFor('parameter:width', 'An older error')
    ).toBeNull();
    oldSave();
    expect(saved).not.toHaveBeenCalled();
    // A later successful edit withdraws the capture.
    act(() => {
      first = result.current.syncCandidate(document);
    });
    await act(async () => {
      finish[3]!({ ...derived, featureWarnings: [] });
      await first;
    });
    expect(
      result.current.captureFor('parameter:width', warning.message)
    ).toBeNull();
  });
});
