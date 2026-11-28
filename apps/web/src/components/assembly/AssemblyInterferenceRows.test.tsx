import { useState } from 'react';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addConfigurationRow,
  createConfigurations,
  updateAssemblyComponent,
  type AssemblySweepCheck
} from '@openzcad/document-core';
import type {
  AssemblyInterferenceReport,
  BodyClashVerdict,
  BodyId,
  FeatureWarning,
  GeometryReadyState,
  ProjectDocument
} from '@openzcad/shared';
import { recordingExecute, scissorsManager } from '../../test/assemblyFixture';
import { assemblyRuntime } from '../../lib/assembly/assemblyRuntime';
import {
  interferenceRows,
  type InterferenceRows
} from '../../lib/assembly/interferenceRows';
import {
  useConfigurationRowGeometry,
  type BuildRowGeometry,
  type ConfigurationRowGeometry
} from '../../lib/configurationRowGeometry';
import { AssemblyPanel } from './AssemblyPanel';
import type { CheckInterference } from './AssemblyInterferenceSection';

/**
 * AS04: an interference result is of the parts the view shows only while
 * each pinned configuration row the view draws is clean and is the build
 * the result was made beside. The view builds its rows on its own, so a row
 * it drew while a text font was still loading stays a stand-in after the
 * check has built the real one, unless it is built again too.
 */
afterEach(() => {
  act(() => {
    assemblyRuntime.reset();
    assemblyRuntime.setActive(false);
  });
});

const clearVerdict: BodyClashVerdict = {
  kind: 'clear',
  touching: false,
  distance: null,
  closest: null,
  atLeast: null
};
const clearReport: AssemblyInterferenceReport = {
  pairs: [{ a: 'comp_a', b: 'comp_b', verdict: clearVerdict }],
  missing: []
};
const clearSweep: AssemblySweepCheck = async (
  _document,
  _parts,
  positions
) => ({
  positions: positions.map((position) => ({
    at: position.at,
    pairs: position.pairs.map(([a, b]) => ({ a, b, verdict: clearVerdict }))
  })),
  missing: []
});

const section = () => screen.getByRole('region', { name: 'Interference' });
const status = () => within(section()).getByRole('status');
const sweepLine = () =>
  section().querySelector('.assembly-interference-motion [aria-live]');
const NOT_FINAL =
  /^Not final\. A part was still loading\. Check again for the parts as they are now\.$/;

/** Blade A pinned to the Wide row, which the model's active row is not. */
function pinned() {
  const fixture = scissorsManager({ joint: true });
  const live = fixture.live();
  let document = createConfigurations(live, { rowId: 'base', name: 'Base' });
  document = addConfigurationRow(document, { rowId: 'wide', name: 'Wide' });
  document = updateAssemblyComponent(document, {
    componentId: 'comp_a',
    configurationId: 'wide'
  });
  return {
    document: { ...document, derived: live.derived },
    bodyId: fixture.a,
    execute: recordingExecute(fixture.manager).execute
  };
}

describe('Interference results and the rows the view draws (AS04)', () => {
  function renderRows(
    initial: InterferenceRows,
    check: CheckInterference,
    checkSweep: AssemblySweepCheck = clearSweep
  ) {
    const { document, execute } = pinned();
    const onStatus = vi.fn();
    const onCheckStart = vi.fn();
    const element = (rows: InterferenceRows) => (
      <AssemblyPanel
        document={document}
        execute={execute}
        onStatus={onStatus}
        checkInterference={check}
        checkInterferenceSweep={checkSweep}
        interferenceRows={rows}
        onInterferenceCheckStart={onCheckStart}
      />
    );
    const view = render(element(initial));
    return {
      onStatus,
      onCheckStart,
      draw: (rows: InterferenceRows) => view.rerender(element(rows))
    };
  }
  const standIn: InterferenceRows = {
    key: 'wide:stand-in',
    settled: true,
    standIn: true
  };
  const rebuilt: InterferenceRows = {
    key: 'wide:rebuilt',
    settled: true,
    standIn: false
  };

  it('never calls a result final while the view draws a pinned part from a stand-in', async () => {
    // The check built the row itself, with the font to hand: its report is
    // clean. The view still shows the row it built without the lettering.
    const { onStatus, draw } = renderRows(standIn, async () => clearReport);
    await act(async () => {
      fireEvent.click(within(section()).getByRole('button', { name: 'Check' }));
    });
    expect(status()).toHaveTextContent(NOT_FINAL);
    expect(status()).not.toHaveTextContent(/overlap|clear/i);
    expect(onStatus).toHaveBeenLastCalledWith(
      'Interference: a part was still loading during the check. Check again.'
    );
    // The view draws the row anew: the result is of the row before.
    draw(rebuilt);
    expect(status()).toHaveTextContent(
      /^Out of date\. Check again for the parts as they are now\.$/
    );
  });

  it('never takes such a result for the pairs a sweep leaves at rest, and calls no sweep final either', async () => {
    const { onStatus } = renderRows(standIn, async () => clearReport);
    await act(async () => {
      fireEvent.click(within(section()).getByRole('button', { name: 'Check' }));
    });
    await act(async () => {
      fireEvent.click(within(section()).getByRole('button', { name: 'Sweep' }));
    });
    expect(sweepLine()).toHaveTextContent(
      /^Not final\. A part was still loading\. Sweep again for the parts as they are now\.$/
    );
    expect(onStatus).toHaveBeenLastCalledWith(
      'Interference through motion: a part was still loading during the check. Sweep again.'
    );
    expect(section()).not.toHaveTextContent(/No (parts )?overlap/);
  });

  it('holds a check until the rows the view draws have landed, then checks the parts as they are', async () => {
    const check = vi.fn<CheckInterference>(async () => clearReport);
    const { onStatus, onCheckStart, draw } = renderRows(
      { ...standIn, settled: false },
      check
    );
    await act(async () => {
      fireEvent.click(within(section()).getByRole('button', { name: 'Check' }));
    });
    // Asked for: the view is told, and nothing is checked yet.
    expect(onCheckStart).toHaveBeenCalledTimes(1);
    expect(check).not.toHaveBeenCalled();
    expect(status()).toHaveTextContent('Checking 1 pair exactly…');
    expect(
      within(section()).getByRole('button', { name: 'Check again' })
    ).toBeDisabled();
    // The row lands, clean: now the check runs, and its result is final.
    await act(async () => {
      draw(rebuilt);
    });
    expect(check).toHaveBeenCalledTimes(1);
    expect(status()).toHaveTextContent(
      'No parts overlap at the rest position.'
    );
    expect(within(section()).queryByText(/Out of date|Not final/)).toBeNull();
    expect(onStatus).toHaveBeenLastCalledWith(
      'Interference: no parts overlap at the rest position.'
    );
  });

  it('holds a sweep the same way', async () => {
    const checkSweep = vi.fn<AssemblySweepCheck>(clearSweep);
    const { onCheckStart, draw } = renderRows(
      { ...standIn, settled: false },
      async () => clearReport,
      checkSweep
    );
    await act(async () => {
      fireEvent.click(within(section()).getByRole('button', { name: 'Sweep' }));
    });
    expect(onCheckStart).toHaveBeenCalledTimes(1);
    expect(checkSweep).not.toHaveBeenCalled();
    await act(async () => {
      draw(rebuilt);
    });
    expect(checkSweep).toHaveBeenCalled();
    expect(sweepLine()).not.toHaveTextContent(/Not final|Out of date/);
  });

  it('says a feature did not build when nothing was loading', async () => {
    const { onStatus } = renderRows(
      rebuilt,
      async () => ({ ...clearReport, provisional: true, unbuilt: true }),
      async (...args) => ({
        ...(await clearSweep(...args)),
        provisional: true,
        unbuilt: true
      })
    );
    await act(async () => {
      fireEvent.click(within(section()).getByRole('button', { name: 'Check' }));
    });
    expect(status()).toHaveTextContent(
      /^Not final\. A feature did not build, so a part may be a stand-in\. Fix it, then check again\.$/
    );
    expect(status()).not.toHaveTextContent(/overlap|clear/i);
    expect(section()).toHaveTextContent(
      'Not final: a feature did not build, so its part may have been checked as it was before that feature, or not at all.'
    );
    expect(onStatus).toHaveBeenLastCalledWith(
      'Interference: a feature did not build, so the result is not final. Fix it, then check again.'
    );
    await act(async () => {
      fireEvent.click(within(section()).getByRole('button', { name: 'Sweep' }));
    });
    expect(sweepLine()).toHaveTextContent(
      /^Not final\. A feature did not build, so a part may be a stand-in\. Fix it, then sweep again\.$/
    );
    expect(onStatus).toHaveBeenLastCalledWith(
      'Interference through motion: a feature did not build, so the result is not final. Fix it, then sweep again.'
    );
  });
});

describe('A pinned row drawn while its font was still loading (AS04)', () => {
  const failed: FeatureWarning[] = [
    {
      featureId: 'feat_label' as FeatureWarning['featureId'],
      featureName: 'Label cut',
      message: 'Feature "Label cut": Open Sans has not loaded.',
      kind: 'build-failed'
    }
  ];

  /** The view's rows and the Interference section, wired as the app does. */
  function Harness({
    document,
    build,
    check,
    execute,
    onStatus,
    seen
  }: {
    document: ProjectDocument;
    build: BuildRowGeometry;
    check: CheckInterference;
    execute: ReturnType<typeof recordingExecute>['execute'];
    onStatus(message: string): void;
    seen(geometry: ConfigurationRowGeometry): void;
  }) {
    const [checks, setChecks] = useState(0);
    const geometry = useConfigurationRowGeometry(
      document,
      document.assembly!.components.map((c) => c.configurationId),
      build,
      true,
      undefined,
      String(checks)
    );
    seen(geometry);
    return (
      <AssemblyPanel
        document={document}
        execute={execute}
        onStatus={onStatus}
        checkInterference={check}
        interferenceRows={interferenceRows(document, geometry)}
        onInterferenceCheckStart={() => setChecks((count) => count + 1)}
      />
    );
  }

  it('builds the drawn row again when Check is asked for, and checks beside that build', async () => {
    const { document, bodyId, execute } = pinned();
    // The row as the worker builds it: the uncut blade while the font is
    // missing (the cut fails and passes the blade through), the cut one
    // once it has landed.
    let fontLanded = false;
    const events: string[] = [];
    const build: BuildRowGeometry = async () => {
      events.push(fontLanded ? 'row built cut' : 'row built uncut');
      return {
        bodyRepresentations: {
          [bodyId]: {
            bodyId,
            name: 'Blade A',
            consumed: false,
            faceCount: fontLanded ? 40 : 6,
            volume: fontLanded ? 1900 : 2000
          }
        } as unknown as GeometryReadyState['bodyRepresentations'],
        warnings: [],
        featureWarnings: fontLanded ? [] : failed,
        updatedAt: '2026-01-01T00:00:00.000Z',
        analysis: 'pending'
      };
    };
    const check = vi.fn<CheckInterference>(async () => {
      events.push('checked');
      return clearReport;
    });
    const onStatus = vi.fn();
    let geometry: ConfigurationRowGeometry | undefined;
    render(
      <Harness
        document={document}
        build={build}
        check={check}
        execute={execute}
        onStatus={onStatus}
        seen={(next) => {
          geometry = next;
        }}
      />
    );
    // The font timed out while the row built: the view keeps the stand-in.
    await waitFor(() => expect(geometry!.builds.get('wide')).toBeDefined());
    expect(geometry!.builds.get('wide')).toMatchObject({ standIn: true });
    expect(
      geometry!.builds.get('wide')!.document.derived.bodyRepresentations[bodyId]
    ).toMatchObject({ faceCount: 6 });
    expect(events).toEqual(['row built uncut']);

    // The font lands. Nothing rebuilds the row by itself here; Check does.
    fontLanded = true;
    await act(async () => {
      fireEvent.click(within(section()).getByRole('button', { name: 'Check' }));
    });
    await waitFor(() => expect(check).toHaveBeenCalledTimes(1));
    // The view built the row again first, and the check ran beside it.
    expect(events).toEqual(['row built uncut', 'row built cut', 'checked']);
    expect(geometry!.builds.get('wide')).toMatchObject({ standIn: false });
    expect(
      geometry!.builds.get('wide')!.document.derived.bodyRepresentations[bodyId]
    ).toMatchObject({ faceCount: 40 });
    // The all-clear is of the cut part, which is now the part on screen.
    await waitFor(() =>
      expect(status()).toHaveTextContent(
        'No parts overlap at the rest position.'
      )
    );
    expect(within(section()).queryByText(/Out of date|Not final/)).toBeNull();
    expect(onStatus).toHaveBeenLastCalledWith(
      'Interference: no parts overlap at the rest position.'
    );
  });

  it('says not final for as long as the drawn row stays a stand-in', async () => {
    const { document, bodyId, execute } = pinned();
    // The font never lands: every build of the row is the uncut blade.
    const build: BuildRowGeometry = async () => ({
      bodyRepresentations: {
        [bodyId]: { bodyId, name: 'Blade A', consumed: false, faceCount: 6 }
      } as unknown as GeometryReadyState['bodyRepresentations'],
      warnings: [],
      featureWarnings: failed,
      updatedAt: '2026-01-01T00:00:00.000Z',
      analysis: 'pending'
    });
    // The check's own report is clean all the same.
    const check = vi.fn<CheckInterference>(async () => clearReport);
    const onStatus = vi.fn();
    let geometry: ConfigurationRowGeometry | undefined;
    render(
      <Harness
        document={document}
        build={build}
        check={check}
        execute={execute}
        onStatus={onStatus}
        seen={(next) => {
          geometry = next;
        }}
      />
    );
    await waitFor(() => expect(geometry!.builds.get('wide')).toBeDefined());
    await act(async () => {
      fireEvent.click(within(section()).getByRole('button', { name: 'Check' }));
    });
    await waitFor(() => expect(check).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(status()).toHaveTextContent(NOT_FINAL));
    expect(status()).not.toHaveTextContent(/overlap|clear/i);
    expect(onStatus).toHaveBeenLastCalledWith(
      'Interference: a part was still loading during the check. Check again.'
    );
  });
});

describe('The rows an interference result is tied to (AS04)', () => {
  const rowBuild = (
    document: ProjectDocument,
    bodyId: BodyId,
    faceCount: number,
    standIn: boolean
  ) => ({
    document: {
      ...document,
      derived: {
        ...document.derived,
        bodyRepresentations: {
          [bodyId]: { bodyId, name: 'Blade A', consumed: false, faceCount }
        }
      }
    } as unknown as ProjectDocument,
    contentKey: 'k1',
    standIn,
    retry: ''
  });
  const drawn = (
    builds: ConfigurationRowGeometry['builds'],
    settled = true
  ): ConfigurationRowGeometry => ({
    builds,
    errors: new Map(),
    contentKey: 'k1',
    settled
  });

  it('names each pinned row by its build, so a row drawn anew is another key', () => {
    const { document, bodyId } = pinned();
    const none = interferenceRows(document, drawn(new Map(), false));
    expect(none).toMatchObject({ settled: false, standIn: false });
    const uncut = interferenceRows(
      document,
      drawn(new Map([['wide', rowBuild(document, bodyId, 6, true)]]))
    );
    expect(uncut).toMatchObject({ settled: true, standIn: true });
    const cut = interferenceRows(
      document,
      drawn(new Map([['wide', rowBuild(document, bodyId, 40, false)]]))
    );
    expect(cut).toMatchObject({ settled: true, standIn: false });
    expect(new Set([none.key, uncut.key, cut.key]).size).toBe(3);
    // The same geometry, once as a stand-in and once clean, differs too.
    expect(
      interferenceRows(
        document,
        drawn(new Map([['wide', rowBuild(document, bodyId, 6, false)]]))
      ).key
    ).not.toBe(uncut.key);
  });

  it('has nothing to wait for, and an empty key, while no part is pinned', () => {
    const fixture = scissorsManager({ joint: true });
    expect(
      interferenceRows(fixture.live(), {
        builds: new Map(),
        errors: new Map(),
        contentKey: '',
        settled: false
      })
    ).toEqual({ key: '', settled: true, standIn: false });
  });
});
