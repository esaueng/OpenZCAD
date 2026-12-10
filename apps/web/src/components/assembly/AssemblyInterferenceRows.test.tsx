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
import { commandFactories } from '@openzcad/command-system';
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
import type { ConfigurationRowGeometry } from '../../lib/configurationRowGeometry';
import { rowBuild, type BuildAppliedRow } from '../../test/rowAnswer';
import { useConfigurationRowGeometry } from '../../lib/useConfigurationRowGeometry';
import { AssemblyPanel } from './AssemblyPanel';
import type { CheckInterference } from './AssemblyInterferenceSection';

/**
 * AS04: an interference result is of the parts the view shows only while
 * each pinned configuration row the view draws is clean and is the build
 * the result was made beside. The view builds its rows on its own, so a row
 * it drew while a text font was still loading stays a stand-in after the
 * check has built the real one. A check never waits for the view: it reads
 * the rows once, as they stand when its result is posted. What the view
 * draws afterwards never makes that result final.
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
type SweepAnswer = Awaited<ReturnType<AssemblySweepCheck>>;
const clearAt = (
  positions: Parameters<AssemblySweepCheck>[2]
): SweepAnswer => ({
  positions: positions.map((position) => ({
    at: position.at,
    pairs: position.pairs.map(([a, b]) => ({ a, b, verdict: clearVerdict }))
  })),
  missing: []
});
const clearSweep: AssemblySweepCheck = async (_document, _parts, positions) =>
  clearAt(positions);

const section = () => screen.getByRole('region', { name: 'Interference' });
const status = () => within(section()).getByRole('status');
const sweepLine = () =>
  section().querySelector('.assembly-interference-motion [aria-live]');
const picker = () =>
  within(section()).getByRole('combobox', { name: 'Motion to check' });
const NOT_FINAL =
  /^Not final\. A part was still loading\. Check again for the parts as they are now\.$/;
const SWEEP_NOT_FINAL =
  /^Not final\. A part was still loading\. Sweep again for the parts as they are now\.$/;
const UNBUILT =
  /^Not final\. A feature did not build, so a part may be a stand-in\. Fix it, then check again\.$/;

/**
 * Blade A pinned to the Wide row, which the model's active row is not.
 * With `study`, a second motion beside the pivot's own sweep. With `screw`,
 * a grounded screw beside Blade A: the pivot's sweep leaves that pair at
 * rest.
 */
function pinned(options: { study?: boolean; screw?: boolean } = {}) {
  const fixture = scissorsManager({ joint: true, screw: options.screw });
  if (options.screw)
    fixture.manager.execute(
      commandFactories.addAssemblyComponents({
        components: [
          {
            componentId: 'comp_s',
            name: 'Pivot screw',
            bodyId: fixture.screw!,
            grounded: true
          }
        ]
      })
    );
  if (options.study)
    fixture.manager.execute(
      commandFactories.setAssemblyStudy({
        study: {
          id: 'st_swing',
          name: 'Swing',
          durationS: 2,
          playback: 'once',
          tracks: [
            {
              jointId: 'joint_pin',
              dof: 0,
              keys: [
                { t: 0, value: 0, easing: 'linear' },
                { t: 2, value: 90, easing: 'linear' }
              ]
            }
          ]
        }
      })
    );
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
    checkSweep: AssemblySweepCheck = clearSweep,
    options: { study?: boolean; screw?: boolean } = {}
  ) {
    const { document, execute } = pinned(options);
    const onStatus = vi.fn();
    const onCheckStart = vi.fn();
    const element = (rows: InterferenceRows, shown: ProjectDocument) => (
      <AssemblyPanel
        document={shown}
        execute={execute}
        onStatus={onStatus}
        checkInterference={check}
        checkInterferenceSweep={checkSweep}
        interferenceRows={rows}
        onInterferenceCheckStart={onCheckStart}
      />
    );
    const view = render(element(initial, document));
    return {
      document,
      onStatus,
      onCheckStart,
      draw: (rows: InterferenceRows, shown: ProjectDocument = document) =>
        view.rerender(element(rows, shown))
    };
  }
  /** A stand-in is drawn, or the row's build has still to land. */
  const standIn: InterferenceRows = { notFinal: 'loading' };
  const toLand = standIn;
  const refused: InterferenceRows = { notFinal: 'unbuilt' };
  const rebuilt: InterferenceRows = { notFinal: null };

  it('keeps a result posted beside a stand-in not final when the clean row is drawn, until it is checked again', async () => {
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
    // The view draws the clean row afterwards. The result was not posted
    // beside it, and the view's build of a row need not be the check's
    // (#2464): it is not promoted, and nothing new is posted.
    draw(rebuilt);
    expect(status()).toHaveTextContent(NOT_FINAL);
    expect(status()).not.toHaveTextContent(/overlap|clear/i);
    expect(
      within(section()).getByText(/^Not final: a part was still loading/)
    ).toBeInTheDocument();
    expect(onStatus).toHaveBeenCalledTimes(1);
    // Checked again, beside the clean row: that result is final.
    await act(async () => {
      fireEvent.click(
        within(section()).getByRole('button', { name: 'Check again' })
      );
    });
    expect(status()).toHaveTextContent(
      'No parts overlap at the rest position.'
    );
    expect(within(section()).queryByText(/Out of date|Not final/)).toBeNull();
    expect(onStatus).toHaveBeenLastCalledWith(
      'Interference: no parts overlap at the rest position.'
    );
  });

  it('never takes such a result for the pairs a sweep leaves at rest, and calls no sweep final either', async () => {
    const { onStatus, draw } = renderRows(standIn, async () => clearReport);
    await act(async () => {
      fireEvent.click(within(section()).getByRole('button', { name: 'Check' }));
    });
    await act(async () => {
      fireEvent.click(within(section()).getByRole('button', { name: 'Sweep' }));
    });
    expect(sweepLine()).toHaveTextContent(SWEEP_NOT_FINAL);
    expect(onStatus).toHaveBeenLastCalledWith(
      'Interference through motion: a part was still loading during the check. Sweep again.'
    );
    expect(section()).not.toHaveTextContent(/No (parts )?overlap/);
    // The clean row is drawn afterwards: neither result becomes final.
    draw(rebuilt);
    expect(status()).toHaveTextContent(NOT_FINAL);
    expect(sweepLine()).toHaveTextContent(SWEEP_NOT_FINAL);
    expect(section()).not.toHaveTextContent(/No (parts )?overlap/);
    expect(onStatus).toHaveBeenCalledTimes(2);
  });

  it('never lets a sweep take a clearance checked while a pinned row was still to land, after that row lands', async () => {
    // The check replays the row's stored sketch while the view has still
    // to land the row it solves (#2464: a boss stored at 30 mm that the row
    // solves to 45 mm clears a stop here and overlaps it on screen).
    const rest: AssemblyInterferenceReport = {
      pairs: [
        { a: 'comp_a', b: 'comp_b', verdict: clearVerdict },
        { a: 'comp_a', b: 'comp_s', verdict: clearVerdict },
        { a: 'comp_b', b: 'comp_s', verdict: clearVerdict }
      ],
      missing: []
    };
    const { draw } = renderRows(toLand, async () => rest, clearSweep, {
      screw: true
    });
    await act(async () => {
      fireEvent.click(within(section()).getByRole('button', { name: 'Check' }));
    });
    expect(status()).toHaveTextContent(NOT_FINAL);
    // The solved row lands. The earlier clearance is still not final, so
    // the sweep does not take it for the blade and the screw it leaves at
    // rest.
    draw(rebuilt);
    expect(status()).toHaveTextContent(NOT_FINAL);
    await act(async () => {
      fireEvent.click(within(section()).getByRole('button', { name: 'Sweep' }));
    });
    expect(sweepLine()).toHaveTextContent(
      '1 pair the motion leaves at rest was not checked; no overlap found among the other pairs at the 37 positions checked.'
    );
    expect(section()).toHaveTextContent(
      '1 pair left at rest, not checked: run Check above'
    );
    expect(section()).not.toHaveTextContent('No overlap at the');
    expect(section()).not.toHaveTextContent('clear in the check above');
    // Checked again beside the landed row, the rest pair is covered.
    await act(async () => {
      fireEvent.click(
        within(section()).getByRole('button', { name: 'Check again' })
      );
    });
    expect(status()).toHaveTextContent(
      'No parts overlap at the rest position.'
    );
    expect(sweepLine()).toHaveTextContent(
      'No overlap at the 37 positions checked.'
    );
    expect(section()).toHaveTextContent(
      '1 pair left at rest, clear in the check above'
    );
  });

  it('checks at once and never waits for a row the view has still to land: one that never lands gives a result that is not final', async () => {
    // A font or a source that never resolves: the view's row never lands.
    const check = vi.fn<CheckInterference>(async () => clearReport);
    const { onStatus, onCheckStart } = renderRows(toLand, check);
    await act(async () => {
      fireEvent.click(within(section()).getByRole('button', { name: 'Check' }));
    });
    // Checked straight away, and answered: nothing is left "Checking…".
    expect(check).toHaveBeenCalledTimes(1);
    expect(onCheckStart).toHaveBeenCalledTimes(1);
    expect(status()).toHaveTextContent(NOT_FINAL);
    expect(status()).not.toHaveTextContent(/Checking|overlap|clear/i);
    expect(
      within(section()).getByRole('button', { name: 'Check again' })
    ).toBeEnabled();
    expect(onStatus).toHaveBeenLastCalledWith(
      'Interference: a part was still loading during the check. Check again.'
    );
  });

  it('posts beside the rows as they stand when the result returns, not when it was asked for', async () => {
    let finish: (report: AssemblyInterferenceReport) => void = () => {};
    const check = vi.fn<CheckInterference>(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const { onStatus, draw } = renderRows(toLand, check);
    fireEvent.click(within(section()).getByRole('button', { name: 'Check' }));
    expect(check).toHaveBeenCalledTimes(1);
    // The view's row lands, clean, while the check is still running.
    draw(rebuilt);
    await act(async () => {
      finish(clearReport);
    });
    expect(status()).toHaveTextContent(
      'No parts overlap at the rest position.'
    );
    expect(within(section()).queryByText(/Out of date|Not final/)).toBeNull();
    expect(onStatus).toHaveBeenLastCalledWith(
      'Interference: no parts overlap at the rest position.'
    );
  });

  it('never calls a result final while a pinned row the view draws was refused', async () => {
    // The view refused the row (its sketch did not solve). The check
    // replays the stored profile cleanly, so its own report is clean.
    const { onStatus } = renderRows(refused, async () => clearReport);
    await act(async () => {
      fireEvent.click(within(section()).getByRole('button', { name: 'Check' }));
    });
    expect(status()).toHaveTextContent(UNBUILT);
    expect(status()).not.toHaveTextContent(/overlap|clear/i);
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
    expect(section()).not.toHaveTextContent(/No (parts )?overlap/);
  });

  it('sweeps at once, for the motion picked when Sweep was pressed', async () => {
    let finish: (answer: SweepAnswer) => void = () => {};
    let asked: Parameters<AssemblySweepCheck>[2] = [];
    const checkSweep = vi.fn<AssemblySweepCheck>(
      (_document, _parts, positions) => {
        asked = positions;
        return new Promise((resolve) => {
          finish = resolve;
        });
      }
    );
    const { onStatus, onCheckStart } = renderRows(
      toLand,
      async () => clearReport,
      checkSweep,
      { study: true }
    );
    expect(picker()).toHaveDisplayValue('Pivot (0.0° to 360.0°)');
    fireEvent.click(within(section()).getByRole('button', { name: 'Sweep' }));
    // Asked for at once, of the pivot's whole turn: nothing is queued
    // behind the row the view has still to land.
    expect(onCheckStart).toHaveBeenCalledTimes(1);
    expect(checkSweep).toHaveBeenCalledTimes(1);
    expect(asked.at(-1)!.at).toBe(360);
    // Another motion is picked while the pivot's sweep runs.
    fireEvent.change(picker(), { target: { value: 'study:st_swing' } });
    expect(picker()).toHaveDisplayValue('Swing (2 s study)');
    await act(async () => {
      finish(clearAt(asked));
    });
    // No sweep of the study was ever asked for, and the pivot's result is
    // not read out as the study's.
    expect(checkSweep.mock.calls.every(([, , at]) => at.at(-1)!.at > 2)).toBe(
      true
    );
    expect(sweepLine()).toHaveTextContent(
      /^Out of date\. Sweep again for the motion and parts as they are now\.$/
    );
    expect(onStatus).toHaveBeenCalledTimes(1);
    expect(onStatus).toHaveBeenCalledWith(
      'Interference through motion: the parts, their motion or the model changed during the check. Sweep again.'
    );
    expect(
      within(section()).getByRole('button', { name: 'Sweep again' })
    ).toBeEnabled();
  });

  it('leaves Sweep usable after the last motion is deleted while a sweep runs', async () => {
    let finish: (answer: SweepAnswer) => void = () => {};
    let asked: Parameters<AssemblySweepCheck>[2] = [];
    const checkSweep = vi.fn<AssemblySweepCheck>(
      (_document, _parts, positions) => {
        asked = positions;
        return new Promise((resolve) => {
          finish = resolve;
        });
      }
    );
    const { document, draw } = renderRows(
      toLand,
      async () => clearReport,
      checkSweep
    );
    fireEvent.click(within(section()).getByRole('button', { name: 'Sweep' }));
    expect(checkSweep).toHaveBeenCalledTimes(1);
    // The only motion goes: there is nothing left to pick.
    draw(toLand, {
      ...document,
      assembly: { ...document.assembly!, joints: [] }
    });
    expect(
      within(section()).queryByRole('combobox', { name: 'Motion to check' })
    ).toBeNull();
    await act(async () => {
      finish(clearAt(asked));
    });
    // It comes back: the sweep can be asked for again.
    draw(toLand);
    expect(
      within(section()).getByRole('button', { name: /^Sweep/ })
    ).toBeEnabled();
    expect(sweepLine()).not.toHaveTextContent(/Checking/);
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
    expect(status()).toHaveTextContent(UNBUILT);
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

describe('A pinned row drawn as a stand-in (AS04)', () => {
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
    build: BuildAppliedRow;
    check: CheckInterference;
    execute: ReturnType<typeof recordingExecute>['execute'];
    onStatus(message: string): void;
    seen(geometry: ConfigurationRowGeometry): void;
  }) {
    const [checks, setChecks] = useState(0);
    const geometry = useConfigurationRowGeometry(
      document,
      document.assembly!.components.map((c) => c.configurationId),
      rowBuild(build),
      true,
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
  const uncut = (bodyId: BodyId): GeometryReadyState => ({
    bodyRepresentations: {
      [bodyId]: { bodyId, name: 'Blade A', consumed: false, faceCount: 6 }
    } as unknown as GeometryReadyState['bodyRepresentations'],
    warnings: [],
    featureWarnings: failed,
    // The cut ran without its face: the row may yet build otherwise.
    waiting: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
    analysis: 'pending'
  });
  /** The blade as the row builds it, cut. */
  const cut = (bodyId: BodyId): GeometryReadyState => ({
    bodyRepresentations: {
      [bodyId]: {
        bodyId,
        name: 'Blade A',
        consumed: false,
        faceCount: 40,
        volume: 1900
      }
    } as unknown as GeometryReadyState['bodyRepresentations'],
    warnings: [],
    featureWarnings: [],
    updatedAt: '2026-01-01T00:00:00.000Z',
    analysis: 'pending'
  });

  it('checks at once beside the stand-in, has the view build the row again, and is final only when checked again beside the clean row', async () => {
    const { document, bodyId, execute } = pinned();
    // The row as the worker builds it: the uncut blade while the font is
    // missing (the cut fails and passes the blade through), the cut one
    // once it has landed.
    let fontLanded = false;
    const events: string[] = [];
    const build: BuildAppliedRow = async () => {
      events.push(fontLanded ? 'row built cut' : 'row built uncut');
      return fontLanded ? cut(bodyId) : uncut(bodyId);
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
    expect(geometry!.builds.get('wide')).toMatchObject({
      standIn: true,
      waiting: true
    });
    expect(events).toEqual(['row built uncut']);

    // The font lands. Nothing rebuilds the row by itself here; Check does,
    // without waiting for it: the check runs first, beside the stand-in.
    fontLanded = true;
    await act(async () => {
      fireEvent.click(within(section()).getByRole('button', { name: 'Check' }));
    });
    await waitFor(() =>
      expect(geometry!.builds.get('wide')).toMatchObject({ standIn: false })
    );
    expect(events).toEqual(['row built uncut', 'checked', 'row built cut']);
    // Posted while the uncut blade was on screen: never as the result.
    expect(onStatus).toHaveBeenCalledTimes(1);
    expect(onStatus).toHaveBeenLastCalledWith(
      'Interference: a part was still loading during the check. Check again.'
    );
    // The cut blade is drawn now. The result was posted beside the uncut
    // one: it stays not final, and nothing more is posted for it.
    expect(status()).toHaveTextContent(NOT_FINAL);
    expect(status()).not.toHaveTextContent(/overlap|clear/i);
    expect(onStatus).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireEvent.click(
        within(section()).getByRole('button', { name: 'Check again' })
      );
    });
    await waitFor(() =>
      expect(status()).toHaveTextContent(
        'No parts overlap at the rest position.'
      )
    );
    // A clean row is not built again for the asking.
    expect(events).toEqual([
      'row built uncut',
      'checked',
      'row built cut',
      'checked'
    ]);
    expect(within(section()).queryByText(/Out of date|Not final/)).toBeNull();
    expect(onStatus).toHaveBeenLastCalledWith(
      'Interference: no parts overlap at the rest position.'
    );
  });

  it('says not final for as long as the drawn row stays a stand-in', async () => {
    const { document, bodyId, execute } = pinned();
    // The font never lands: every build of the row is the uncut blade.
    const build: BuildAppliedRow = async () => uncut(bodyId);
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
    for (const [name, calls] of [
      ['Check', 1],
      ['Check again', 2]
    ] as const) {
      await act(async () => {
        fireEvent.click(within(section()).getByRole('button', { name }));
      });
      await waitFor(() => expect(check).toHaveBeenCalledTimes(calls));
      await waitFor(() => expect(status()).toHaveTextContent(NOT_FINAL));
      expect(status()).not.toHaveTextContent(/overlap|clear/i);
      expect(onStatus).toHaveBeenLastCalledWith(
        'Interference: a part was still loading during the check. Check again.'
      );
    }
  });

  it('answers, as not final, when the row the view draws never finishes building', async () => {
    const { document, execute } = pinned();
    // A font or a source that never resolves: the row's build never ends.
    const build: BuildAppliedRow = () => new Promise(() => {});
    const check = vi.fn<CheckInterference>(async () => clearReport);
    const onStatus = vi.fn();
    render(
      <Harness
        document={document}
        build={build}
        check={check}
        execute={execute}
        onStatus={onStatus}
        seen={() => {}}
      />
    );
    await act(async () => {
      fireEvent.click(within(section()).getByRole('button', { name: 'Check' }));
    });
    expect(check).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(status()).toHaveTextContent(NOT_FINAL));
    expect(
      within(section()).getByRole('button', { name: 'Check again' })
    ).toBeEnabled();
    expect(onStatus).toHaveBeenLastCalledWith(
      'Interference: a part was still loading during the check. Check again.'
    );
  });

  it('asks for a fix, not another check, when the drawn row is a stand-in for a feature that failed with nothing still to come', async () => {
    const { document, bodyId, execute } = pinned();
    // A fillet too large for its edge: the row builds to the unfilleted
    // blade every time, and no font or file is awaited.
    const build: BuildAppliedRow = async () => ({
      bodyRepresentations: {
        [bodyId]: { bodyId, name: 'Blade A', consumed: false, faceCount: 6 }
      } as unknown as GeometryReadyState['bodyRepresentations'],
      warnings: [],
      featureWarnings: [
        {
          featureId: 'feat_round' as FeatureWarning['featureId'],
          featureName: 'Round',
          message: 'Feature "Round": the fillet is too large for this edge.',
          kind: 'build-failed'
        }
      ],
      updatedAt: '2026-01-01T00:00:00.000Z',
      analysis: 'pending'
    });
    // The worker's own build of the row failed the same way: `unbuilt`.
    const check = vi.fn<CheckInterference>(async () => ({
      ...clearReport,
      provisional: true,
      unbuilt: true
    }));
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
    expect(geometry!.builds.get('wide')).toMatchObject({
      standIn: true,
      waiting: false
    });
    expect(interferenceRows(document, geometry!).notFinal).toBe('unbuilt');
    for (const [name, calls] of [
      ['Check', 1],
      ['Check again', 2]
    ] as const) {
      await act(async () => {
        fireEvent.click(within(section()).getByRole('button', { name }));
      });
      await waitFor(() => expect(check).toHaveBeenCalledTimes(calls));
      await waitFor(() => expect(status()).toHaveTextContent(UNBUILT));
      expect(status()).not.toHaveTextContent(/still loading|overlap|clear/i);
      expect(onStatus).toHaveBeenLastCalledWith(
        'Interference: a feature did not build, so the result is not final. Fix it, then check again.'
      );
    }
  });

  it('never stops a row build that is under way when Check is pressed, or pressed again', async () => {
    const { document, bodyId, execute } = pinned();
    // A slow row: its build is still running when Check is pressed.
    const signals: AbortSignal[] = [];
    let finish: (ready: GeometryReadyState) => void = () => {};
    const build = vi.fn<BuildAppliedRow>((_row, options) => {
      signals.push(options.signal);
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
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
    await waitFor(() => expect(build).toHaveBeenCalledTimes(1));
    for (const [name, calls] of [
      ['Check', 1],
      ['Check again', 2]
    ] as const) {
      await act(async () => {
        fireEvent.click(within(section()).getByRole('button', { name }));
      });
      await waitFor(() => expect(check).toHaveBeenCalledTimes(calls));
      await waitFor(() => expect(status()).toHaveTextContent(NOT_FINAL));
      // The one build goes on: not stopped, and not started over.
      expect(build).toHaveBeenCalledTimes(1);
      expect(signals[0]!.aborted).toBe(false);
    }
    // It lands, clean: the row is drawn from it and is not built again.
    await act(async () => {
      finish(cut(bodyId));
    });
    await waitFor(() =>
      expect(geometry!.builds.get('wide')).toMatchObject({ standIn: false })
    );
    expect(build).toHaveBeenCalledTimes(1);
    expect(signals[0]!.aborted).toBe(false);
    // Posted while the row was still to land: not final until asked again.
    expect(status()).toHaveTextContent(NOT_FINAL);
    await act(async () => {
      fireEvent.click(
        within(section()).getByRole('button', { name: 'Check again' })
      );
    });
    await waitFor(() =>
      expect(status()).toHaveTextContent(
        'No parts overlap at the rest position.'
      )
    );
    expect(build).toHaveBeenCalledTimes(1);
  });

  it('is not final while the view refuses the row, though the check built it cleanly', async () => {
    const { document, execute } = pinned();
    // The view solves the row's sketches before it builds, and that fails.
    const build: BuildAppliedRow = async () => {
      throw new Error('Sketch "Profile" could not be solved.');
    };
    // The check replays the stored profile, and reports nothing amiss.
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
    await waitFor(() => expect(geometry!.errors.has('wide')).toBe(true));
    await act(async () => {
      fireEvent.click(within(section()).getByRole('button', { name: 'Check' }));
    });
    await waitFor(() => expect(check).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(status()).toHaveTextContent(UNBUILT));
    expect(status()).not.toHaveTextContent(/overlap|clear/i);
    expect(onStatus).toHaveBeenLastCalledWith(
      'Interference: a feature did not build, so the result is not final. Fix it, then check again.'
    );
  });
});

describe('The rows an interference result is tied to (AS04)', () => {
  const rowBuild = (
    document: ProjectDocument,
    bodyId: BodyId,
    faceCount: number,
    standIn: boolean,
    contentKey = 'k1',
    waiting = standIn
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
    contentKey,
    standIn,
    waiting,
    retry: '',
    epoch: 0,
    workerDowns: 0
  });
  const drawn = (
    builds: ConfigurationRowGeometry['builds'],
    errors: ConfigurationRowGeometry['errors'] = new Map()
  ): ConfigurationRowGeometry => ({ builds, errors, contentKey: 'k1' });
  const read = (
    document: ProjectDocument,
    geometry: ConfigurationRowGeometry
  ) => interferenceRows(document, geometry).notFinal;

  it('is final only beside the clean build of each pinned row as the model stands', () => {
    const { document, bodyId } = pinned();
    // Still to land: nothing of the model as it stands is on screen yet.
    expect(read(document, drawn(new Map()))).toBe('loading');
    // Drawn from a build that ran without its font or its file.
    expect(
      read(
        document,
        drawn(new Map([['wide', rowBuild(document, bodyId, 6, true)]]))
      )
    ).toBe('loading');
    // A clean build of the model as it was, kept on screen meanwhile.
    expect(
      read(
        document,
        drawn(new Map([['wide', rowBuild(document, bodyId, 40, false, 'k0')]]))
      )
    ).toBe('loading');
    expect(
      read(
        document,
        drawn(new Map([['wide', rowBuild(document, bodyId, 40, false)]]))
      )
    ).toBeNull();
  });

  it('calls a stand-in loading only when its build waited on a font or a file', () => {
    const { document, bodyId } = pinned();
    // A feature failed with nothing still to come (a fillet too large):
    // the row builds to this part every time, so it asks for a fix.
    expect(
      read(
        document,
        drawn(
          new Map([['wide', rowBuild(document, bodyId, 6, true, 'k1', false)]])
        )
      )
    ).toBe('unbuilt');
    // The same stand-in of the model as it was, its next build to land.
    expect(
      read(
        document,
        drawn(
          new Map([['wide', rowBuild(document, bodyId, 6, true, 'k0', false)]])
        )
      )
    ).toBe('loading');
  });

  it('counts a refused row as not final', () => {
    const { document } = pinned();
    expect(
      read(
        document,
        drawn(
          new Map(),
          new Map([['wide', 'Sketch "Profile" could not be solved.']])
        )
      )
    ).toBe('unbuilt');
  });

  it('has nothing to read while no part is pinned', () => {
    const fixture = scissorsManager({ joint: true });
    expect(
      interferenceRows(fixture.live(), {
        builds: new Map(),
        errors: new Map(),
        contentKey: ''
      })
    ).toEqual({ notFinal: null });
  });
});
