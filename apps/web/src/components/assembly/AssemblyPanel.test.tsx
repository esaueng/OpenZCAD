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
  documentForConfiguration,
  listFeaturesInOrder
} from '@openzcad/document-core';
import type { ProjectDocument } from '@openzcad/shared';
import {
  recordingExecute,
  scissorsManager,
  withLiveBodies
} from '../../test/assemblyFixture';
import { assemblyComponentRows } from '../../lib/assembly/componentRowDraw';
import {
  assemblyRuntime,
  getAssemblyRuntime,
  registerAssemblyCommitHandlers
} from '../../lib/assembly/assemblyRuntime';
import { setAnimatePrefs } from '../../lib/assembly/assemblyUi';
import { createDefaultStudy } from '../../lib/assembly/motionStudy';
import { AssemblyPanel, type AssemblyPanelProps } from './AssemblyPanel';

afterEach(() => {
  act(() => {
    assemblyRuntime.reset();
    assemblyRuntime.setActive(false);
  });
  registerAssemblyCommitHandlers(null);
  setAnimatePrefs({ mode: 'ping-pong', sweepS: 1.5 });
});

function renderPanel(
  manager: ReturnType<typeof scissorsManager>,
  extra: {
    saveBomCsv?: (fileName: string, csv: string) => void;
    onAnnounce?: (message: string, options?: { undo?: boolean }) => void;
    sections?: AssemblyPanelProps['sections'];
    touch?: boolean;
  } & Pick<
    AssemblyPanelProps,
    | 'featureWarnings'
    | 'checkingParts'
    | 'checkingStalled'
    | 'unavailableParts'
    | 'rowFailedParts'
  > = {}
) {
  const recorder = recordingExecute(manager.manager);
  registerAssemblyCommitHandlers({
    commitPose: (values, placements) =>
      recorder.execute(
        commandFactories.setAssemblyPose({
          values,
          ...(placements ? { placements } : {})
        })
      ),
    createJoint: vi.fn()
  });
  const onStatus = vi.fn();
  const element = () => (
    <AssemblyPanel
      document={manager.live()}
      execute={recorder.execute}
      onStatus={onStatus}
      {...extra}
    />
  );
  const view = render(element());
  const rerender = () => view.rerender(element());
  return { ...recorder, rerender, onStatus };
}

const select = (fn: () => void) => act(fn);

describe('AssemblyPanel (one left sidebar)', () => {
  it('lists parts, joints and motion in plain words', () => {
    const fixture = scissorsManager({ joint: true });
    renderPanel(fixture);
    expect(screen.getByRole('status')).toHaveTextContent('Ready');
    const parts = screen.getByRole('region', { name: 'Parts' });
    expect(
      within(parts).getByRole('button', { name: 'Blade A is fixed' })
    ).toHaveAttribute('aria-pressed', 'true');
    expect(within(parts).getByText('Pivot')).toBeInTheDocument();
    const joints = screen.getByRole('region', { name: 'Joints' });
    expect(within(joints).getByText('Pivot')).toBeInTheDocument();
    expect(within(joints).getByText('12.0°')).toBeInTheDocument();
    expect(
      screen.getByRole('region', { name: 'Animations' })
    ).toBeInTheDocument();
  });

  it('keeps both named instances and their joint visible when the source is deleted', () => {
    const fixture = scissorsManager({ joint: true });
    const { rerender } = renderPanel(fixture);
    const parts = within(screen.getByRole('region', { name: 'Parts' }));
    fireEvent.click(parts.getByRole('button', { name: 'Activate Blade A' }));
    fireEvent.click(
      parts.getByRole('button', { name: 'Add another instance' })
    );
    rerender();
    expect(
      parts.getByRole('button', { name: 'Activate Blade A 2' })
    ).toHaveAttribute('aria-pressed', 'true');

    const source = Object.values(fixture.manager.document.nodes).find(
      (node) => node.kind === 'feature' && node.name === 'Blade A'
    );
    if (source?.kind !== 'feature') throw new Error('Missing test source');
    fixture.manager.execute(
      commandFactories.deleteFeature({ featureId: source.featureId })
    );
    rerender();

    for (const name of ['Blade A', 'Blade A 2']) {
      const row = parts.getByText(name, { exact: true }).closest('li')!;
      // #2185: a source that is gone says so, not that it needs repair.
      expect(within(row).getByText('Body deleted')).toBeVisible();
      expect(within(row).queryByText('Needs repair')).toBeNull();
      expect(
        within(row).getByRole('button', { name: `Activate ${name}` })
      ).toBeDisabled();
    }
    const joints = within(screen.getByRole('region', { name: 'Joints' }));
    expect(joints.getByText('Pivot', { exact: true })).toBeVisible();
    expect(joints.getByText('Stale source')).toBeVisible();
  });

  // #2185: the rebuild built Blade B only. Blade A's feature, body and part
  // are all still in the document, as after a root-land failure.
  const bladeAFailed = () => {
    const fixture = scissorsManager({ joint: true });
    const bladeA = listFeaturesInOrder(fixture.manager.document).find(
      (feature) => feature.name === 'Blade A'
    )!;
    return {
      fixture: {
        ...fixture,
        live: () =>
          withLiveBodies(fixture.manager.document, { [fixture.b]: 'Blade B' })
      },
      failed: [
        {
          featureId: bladeA.featureId,
          featureName: 'Blade A',
          message: 'Feature "Blade A": root land failed',
          kind: 'build-failed' as const
        }
      ]
    };
  };
  const bladeARow = () =>
    within(screen.getByRole('region', { name: 'Parts' }))
      .getByText('Blade A', { exact: true })
      .closest('li')!;
  const REPAIR =
    'Blade A failed to rebuild. Repair it in Build to bring this part back.';

  it('says a part whose source failed to rebuild needs repair, naming the feature (#2185)', () => {
    const { fixture, failed } = bladeAFailed();
    renderPanel(fixture, { featureWarnings: failed });
    const row = bladeARow();
    const flag = within(row).getByText('Needs repair');
    expect(flag).toBeVisible();
    expect(flag).toHaveAttribute('title', REPAIR);
    expect(within(row).queryByText('Body deleted')).toBeNull();
    expect(
      within(row).getByRole('button', { name: 'Activate Blade A' })
    ).toBeDisabled();
    // Its details say the same, and the part and its joint are kept.
    fireEvent.click(within(row).getByText('Blade A', { exact: true }));
    expect(within(row).getByText(REPAIR)).toBeVisible();
    expect(fixture.manager.document.assembly?.components).toHaveLength(2);
    const joints = within(screen.getByRole('region', { name: 'Joints' }));
    expect(joints.getByText('Pivot', { exact: true })).toBeVisible();
  });

  it('claims no repair before the build says anything failed (#2185)', () => {
    const { fixture } = bladeAFailed();
    renderPanel(fixture, { featureWarnings: [] });
    expect(within(bladeARow()).getByText('Stale source')).toBeVisible();
    expect(within(bladeARow()).queryByText('Needs repair')).toBeNull();
  });

  it('lets a part pinned to its own row say that row is checking (#2185)', () => {
    const { fixture, failed } = bladeAFailed();
    renderPanel(fixture, {
      featureWarnings: failed,
      checkingParts: new Set(['comp_a'])
    });
    expect(within(bladeARow()).getByText('Checking')).toBeVisible();
    expect(within(bladeARow()).queryByText('Needs repair')).toBeNull();
  });

  // #3196: Blade A is pinned to row "B", which built without it.
  const rowBFailed = () => {
    const { fixture, failed } = bladeAFailed();
    return {
      fixture,
      failed,
      rowFailedParts: new Map([
        [
          'comp_a',
          {
            rowId: 'row_b',
            rowName: 'B',
            featureId: failed[0]!.featureId,
            featureName: 'Blade A'
          }
        ]
      ])
    };
  };
  const ROW_REPAIR =
    'Blade A failed to rebuild in configuration “B”. Repair it there in Build to bring this part back.';

  it('names the feature that failed in a pinned part’s own row, not a stale source (#3196)', () => {
    const { fixture, rowFailedParts } = rowBFailed();
    // The active row's record says nothing failed there.
    renderPanel(fixture, { featureWarnings: [], rowFailedParts });
    const row = bladeARow();
    const flag = within(row).getByText('Needs repair');
    expect(flag).toHaveAttribute('title', ROW_REPAIR);
    expect(within(row).queryByText('Stale source')).toBeNull();
    expect(
      within(row).getByRole('button', { name: 'Activate Blade A' })
    ).toBeDisabled();
    fireEvent.click(within(row).getByText('Blade A', { exact: true }));
    expect(within(row).getByText(ROW_REPAIR)).toBeVisible();
    expect(within(row).queryByText(/stale source/)).toBeNull();
  });

  it('flags a pinned row’s failure even when the active row builds the part (#3196)', () => {
    const fixture = scissorsManager({ joint: true });
    const { rowFailedParts } = rowBFailed();
    renderPanel(fixture, { rowFailedParts });
    const row = bladeARow();
    expect(within(row).getByText('Needs repair')).toHaveAttribute(
      'title',
      ROW_REPAIR
    );
    expect(
      within(row).getByRole('button', { name: 'Activate Blade A' })
    ).toBeDisabled();
    fireEvent.click(within(row).getByText('Blade A', { exact: true }));
    expect(within(row).getByText(ROW_REPAIR)).toBeVisible();
    expect(within(row).queryByText(/^Source body:/)).toBeNull();
  });

  it('details say the pinned row is checking, as its badge does (#3196)', () => {
    const { fixture, failed } = bladeAFailed();
    renderPanel(fixture, {
      featureWarnings: failed,
      checkingParts: new Set(['comp_a'])
    });
    const row = bladeARow();
    expect(within(row).getByText('Checking')).toBeVisible();
    fireEvent.click(within(row).getByText('Blade A', { exact: true }));
    expect(
      within(row).getByText(
        'Its configuration is still being built; the part shows once it is'
      )
    ).toBeVisible();
    expect(within(row).queryByText(/stale source/)).toBeNull();
  });

  it('details say why a pinned row can’t be loaded, as its badge does (#3196)', () => {
    const { fixture } = bladeAFailed();
    const stalled = 'Configurations did not load. Trying again.';
    renderPanel(fixture, {
      checkingParts: new Set(['comp_a']),
      checkingStalled: stalled
    });
    const row = bladeARow();
    expect(within(row).getByText('Not loaded')).toHaveAttribute(
      'title',
      stalled
    );
    fireEvent.click(within(row).getByText('Blade A', { exact: true }));
    expect(within(row).getByText(stalled)).toBeVisible();
    expect(within(row).queryByText(/stale source/)).toBeNull();
  });

  it('details give a pinned row’s build failure, as its badge does (#3196)', () => {
    const { fixture, failed } = bladeAFailed();
    renderPanel(fixture, {
      featureWarnings: failed,
      unavailableParts: new Map([
        [
          'comp_a',
          {
            rowId: 'row_b',
            rowName: 'B',
            failure: { stage: 'build' as const, reason: 'Kernel refused.' }
          }
        ]
      ])
    });
    const row = bladeARow();
    expect(within(row).getByText('Not built')).toBeVisible();
    fireEvent.click(within(row).getByText('Blade A', { exact: true }));
    expect(
      within(row).getByText(/Not shown: configuration “B” can't be built\./)
    ).toBeVisible();
    expect(within(row).queryByText(/stale source/)).toBeNull();
  });

  it('lists the bill of materials and downloads it as CSV (AS03)', () => {
    const fixture = scissorsManager({ joint: true, screw: true });
    const saveBomCsv = vi.fn();
    const { onStatus } = renderPanel(fixture, { saveBomCsv });
    const section = screen.getByRole('region', { name: 'Bill of materials' });
    expect(section.querySelector('.assembly-count')).toHaveTextContent('2');
    const rows = within(
      within(section).getByRole('list', { name: 'Bill of materials' })
    ).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      '1Blade A Body×1',
      '2Blade B Body×1'
    ]);
    // A body outside the assembly is not a part of it.
    expect(within(section).queryByText(/Pivot screw/)).toBeNull();
    fireEvent.click(
      within(section).getByRole('button', {
        name: 'Download bill of materials as CSV'
      })
    );
    expect(saveBomCsv).toHaveBeenCalledWith(
      'Scissors.bom.csv',
      [
        'item,quantity,part,instances,source_body,status',
        `1,1,Blade A Body,Blade A,${fixture.a},ready`,
        `2,1,Blade B Body,Blade B,${fixture.b},ready`,
        ''
      ].join('\n')
    );
    expect(onStatus).toHaveBeenCalledWith(
      'Exported the bill of materials (2 parts) to Scissors.bom.csv.'
    );
  });

  it('toggles the exploded view and resets every offset in one step (AS03)', () => {
    const fixture = scissorsManager({ joint: true });
    const { commands, rerender, onStatus } = renderPanel(fixture);
    const section = screen.getByRole('region', { name: 'Exploded view' });
    const assembled = within(section).getByRole('button', {
      name: 'Assembled'
    });
    const exploded = within(section).getByRole('button', { name: 'Exploded' });
    expect(assembled).toHaveAttribute('aria-pressed', 'true');
    expect(section).toHaveTextContent('No part is pulled out yet.');
    expect(within(section).queryByRole('button', { name: 'Reset' })).toBeNull();
    fireEvent.click(exploded);
    expect(getAssemblyRuntime().exploded).toBe(true);
    expect(exploded).toHaveAttribute('aria-pressed', 'true');
    expect(section).toHaveTextContent(
      'Drag a part to pull it out along X, Y or Z.'
    );
    expect(onStatus).toHaveBeenLastCalledWith(
      'Exploded view · drag a part to pull it out along X, Y or Z.'
    );

    // A drag on the model commits through the runtime.
    fixture.manager.execute(
      commandFactories.setAssemblyExplode({
        offsets: { comp_b: { x: 0, y: 0, z: 20 } }
      })
    );
    rerender();
    expect(section.querySelector('.assembly-count')).toHaveTextContent('1');
    expect(section).toHaveTextContent('1 part pulled out; drag to move.');
    fireEvent.click(within(section).getByRole('button', { name: 'Reset' }));
    expect(commands.at(-1)).toEqual({
      kind: 'assembly.explode.set',
      payload: { reset: true, offsets: {} }
    });
    rerender();
    expect(fixture.live().assembly?.explode).toBeUndefined();
    expect(onStatus).toHaveBeenLastCalledWith('Every part is back in place.');
    fixture.manager.undo();
    rerender();
    expect(fixture.live().assembly?.explode?.offsets).toEqual({
      comp_b: { x: 0, y: 0, z: 20 }
    });
    fireEvent.click(within(section).getByRole('button', { name: 'Assembled' }));
    expect(getAssemblyRuntime().exploded).toBe(false);
  });

  it('picks a BOM row’s parts and lights the row of a part picked elsewhere (AS03)', () => {
    const fixture = scissorsManager({ joint: true });
    const { rerender } = renderPanel(fixture);
    const section = screen.getByRole('region', { name: 'Bill of materials' });
    const rowButton = (name: RegExp) =>
      within(section).getByRole('button', { name });
    const bladeB = rowButton(/^Item 2: Blade B Body, quantity 1$/);
    expect(bladeB).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(bladeB);
    rerender();
    expect(getAssemblyRuntime().selectedComponentIds).toEqual(['comp_b']);
    expect(rowButton(/^Item 2:/)).toHaveAttribute('aria-pressed', 'true');
    expect(rowButton(/^Item 2:/).closest('li')).toHaveClass('is-selected');
    // A second click on the picked row clears the pick.
    fireEvent.click(rowButton(/^Item 2:/));
    rerender();
    expect(getAssemblyRuntime().selectedComponentIds).toEqual([]);
    // A part picked on the model (or in Parts) lights up its BOM row.
    select(() => assemblyRuntime.selectComponent('comp_a'));
    rerender();
    expect(rowButton(/^Item 1:/).closest('li')).toHaveClass('is-selected');
    expect(rowButton(/^Item 2:/).closest('li')).not.toHaveClass('is-selected');
  });

  it('keeps a missing part in the BOM and warns that the exported CSV includes it', () => {
    const fixture = scissorsManager({ components: true });
    const document = fixture.live();
    document.bodyOrder = document.bodyOrder.filter((id) => id !== fixture.b);
    delete document.derived.bodyRepresentations[fixture.b];
    const saveBomCsv = vi.fn();
    const onStatus = vi.fn();
    render(
      <AssemblyPanel
        document={document}
        execute={vi.fn()}
        onStatus={onStatus}
        saveBomCsv={saveBomCsv}
      />
    );
    const section = screen.getByRole('region', { name: 'Bill of materials' });
    expect(within(section).getByText('Missing')).toBeInTheDocument();
    const rows = within(section).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[1]).toHaveTextContent('2Blade B BodyMissing×1');
    fireEvent.click(
      within(section).getByRole('button', {
        name: 'Download bill of materials as CSV'
      })
    );
    expect(saveBomCsv).toHaveBeenCalledWith(
      'Scissors.bom.csv',
      expect.stringContaining(`2,1,Blade B Body,Blade B,${fixture.b},missing`)
    );
    expect(onStatus).toHaveBeenCalledWith(
      'Exported the bill of materials (2 parts) to Scissors.bom.csv. Includes 1 missing part.'
    );
  });

  /**
   * #2390: Blade B is suppressed in the active Short row and built in Long,
   * which its part shows. The panel gets what App gives it: the rows as
   * Assemble draws them (`assemblyComponentRows`), and the viewport's
   * document with the bodies only those rows build.
   */
  function pinnedToLong(built: boolean, remade = false) {
    const fixture = scissorsManager({ components: true });
    // `remade`: Long consumes Blade B into a body made from it, which the
    // active row never builds, and Short builds Blade B itself.
    let copy: string | undefined;
    if (remade) {
      fixture.manager.execute(
        commandFactories.transformBody({
          name: 'Remake',
          targetBodyId: fixture.b,
          translation: { x: 0, y: 0, z: 0 },
          copy: true,
          bodyName: 'Blade B remade'
        })
      );
      copy = fixture.manager.document.bodyOrder.at(-1)!;
    }
    const featureId = listFeaturesInOrder(fixture.manager.document).find(
      (feature) => feature.bodyId === fixture.b
    )!.featureId;
    const column = { kind: 'suppression' as const, featureId };
    for (const command of [
      commandFactories.createConfigurations({ rowId: 'short', name: 'Short' }),
      commandFactories.addConfigurationColumn({ column }),
      commandFactories.addConfigurationRow({ rowId: 'long', name: 'Long' }),
      commandFactories.setConfigurationCell({
        rowId: 'short',
        column,
        value: !remade
      }),
      commandFactories.updateAssemblyComponent({
        componentId: 'comp_b',
        configurationId: 'long'
      })
    ])
      fixture.manager.execute(command);
    const document = withLiveBodies(fixture.manager.document, {
      [fixture.a]: 'Blade A',
      ...(remade ? { [fixture.b]: 'Blade B' } : {})
    });
    const long = withLiveBodies(documentForConfiguration(document, 'long'), {
      [fixture.a]: 'Blade A',
      ...(copy ? { [copy]: 'Blade B remade' } : { [fixture.b]: 'Blade B' })
    });
    const rows = assemblyComponentRows(document, {
      builds: built
        ? new Map([
            [
              'long',
              {
                document: long,
                contentKey: 'k',
                standIn: false,
                waiting: false,
                retry: '',
                epoch: 0,
                workerDowns: 0
              }
            ]
          ])
        : new Map(),
      contentKey: 'k'
    });
    const displayDocument: ProjectDocument = {
      ...document,
      derived: {
        ...document.derived,
        bodyRepresentations: {
          ...document.derived.bodyRepresentations,
          ...Object.fromEntries(rows.added.map((body) => [body.bodyId, body]))
        }
      }
    };
    const saveBomCsv = vi.fn();
    const onStatus = vi.fn();
    render(
      <AssemblyPanel
        document={document}
        displayDocument={displayDocument}
        execute={vi.fn()}
        onStatus={onStatus}
        saveBomCsv={saveBomCsv}
        unavailableParts={rows.unavailable}
        checkingParts={rows.checking}
        bomRowParts={rows.bom}
      />
    );
    return { fixture, saveBomCsv, onStatus, copy };
  }

  it('lists a part shown in its own configuration as ready, on screen and in the CSV (#2390)', () => {
    select(() => assemblyRuntime.selectComponent('comp_b'));
    const { fixture, saveBomCsv, onStatus } = pinnedToLong(true);
    const section = screen.getByRole('region', { name: 'Bill of materials' });
    expect(
      within(section)
        .getAllByRole('listitem')
        .map((row) => row.textContent)
    ).toEqual(['1Blade A Body×1', '2Blade B Body (Long)×1']);
    expect(within(section).queryByText('Missing')).toBeNull();
    fireEvent.click(
      within(section).getByRole('button', {
        name: 'Download bill of materials as CSV'
      })
    );
    expect(saveBomCsv).toHaveBeenCalledWith(
      'Scissors.bom.csv',
      [
        'item,quantity,part,instances,source_body,status',
        `1,1,Blade A Body,Blade A,${fixture.a},ready`,
        `2,1,Blade B Body (Long),Blade B,${fixture.b},ready`,
        ''
      ].join('\n')
    );
    expect(onStatus).toHaveBeenCalledWith(
      'Exported the bill of materials (2 parts) to Scissors.bom.csv.'
    );
    // The part's details name its body from its row's build, never its
    // raw id.
    const details = screen.getByLabelText('Blade B details');
    expect(details).toHaveTextContent('Source body: Blade B');
    expect(details).not.toHaveTextContent(fixture.b);
  });

  it('names a pinned part’s body as its own configuration shows it, in the BOM and its details (#2390)', () => {
    select(() => assemblyRuntime.selectComponent('comp_b'));
    const { fixture, copy } = pinnedToLong(true, true);
    const section = screen.getByRole('region', { name: 'Bill of materials' });
    expect(
      within(section)
        .getAllByRole('listitem')
        .map((row) => row.textContent)
    ).toEqual(['1Blade A Body×1', '2Blade B remade (Long)×1']);
    const details = screen.getByLabelText('Blade B details');
    // Long shows the body made from Blade B, not the active row's Blade B.
    expect(details).toHaveTextContent('Source body: Blade B remade');
    expect(details).not.toHaveTextContent(fixture.b);
    expect(details).not.toHaveTextContent(copy!);
  });

  it('waits for a part’s own configuration before it lists or exports it (#2390)', () => {
    pinnedToLong(false);
    const section = screen.getByRole('region', { name: 'Bill of materials' });
    const rows = within(section).getAllByRole('listitem');
    expect(rows[1]).toHaveTextContent('2Blade B Body (Long)Checking×1');
    expect(
      within(section).getByRole('button', { name: /^Item 2:/ })
    ).toHaveAccessibleName('Item 2: Blade B Body (Long), quantity 1, checking');
    expect(within(section).queryByText('Missing')).toBeNull();
    expect(
      within(section).getByRole('button', {
        name: 'Download bill of materials as CSV'
      })
    ).toBeDisabled();
  });

  it('adds a body that is not in the assembly yet (regression: no way to add one)', () => {
    const fixture = scissorsManager({ joint: true, screw: true });
    const { commands, rerender, onStatus } = renderPanel(fixture);
    const addable = screen.getByRole('group', { name: 'Not in the assembly' });
    expect(within(addable).getByText('Pivot screw')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add Pivot screw' }));
    expect(commands.at(-1)).toMatchObject({
      kind: 'assembly.components.add',
      payload: {
        components: [
          { name: 'Pivot screw', bodyId: fixture.screw, grounded: false }
        ]
      }
    });
    expect(fixture.manager.document.assembly?.components).toHaveLength(3);
    expect(onStatus).toHaveBeenCalledWith(
      'Added Pivot screw. Press J to join it.'
    );
    rerender();
    expect(
      screen.queryByRole('group', { name: 'Not in the assembly' })
    ).toBeNull();
    expect(
      within(screen.getByRole('region', { name: 'Parts' })).getByText(
        'Not joined'
      )
    ).toBeInTheDocument();
  });

  it('opens a selected joint’s controls under its row and commits a drag once', () => {
    const fixture = scissorsManager({ joint: true });
    const { commands, rerender } = renderPanel(fixture);
    fireEvent.click(screen.getByRole('button', { name: /^Pivot/ }));
    expect(getAssemblyRuntime().selectedJointId).toBe('joint_pin');
    rerender();
    const details = screen.getByLabelText('Pivot details');
    expect(details).toHaveTextContent('Revolute · turns on an axis');
    const slider = within(details).getByRole('slider', {
      name: 'Angle slider'
    });
    fireEvent.change(slider, { target: { value: '30' } });
    expect(getAssemblyRuntime().overrides.get('joint_pin')).toEqual([30]);
    expect(commands).toEqual([]);
    fireEvent.pointerUp(slider);
    expect(commands).toEqual([
      { kind: 'assembly.pose.set', payload: { values: { joint_pin: [30] } } }
    ]);
    expect(fixture.manager.document.assembly?.joints[0]?.values).toEqual([30]);
  });

  it('saves nothing from a joint slider that only takes and leaves focus over an Animate sweep (#2992)', () => {
    const fixture = scissorsManager({ joint: true });
    select(() => assemblyRuntime.selectJoint('joint_pin'));
    const { commands } = renderPanel(fixture);
    const saved = fixture.manager.document.assembly?.joints[0]?.values;
    const slider = screen.getByRole('slider', { name: 'Angle slider' });
    const tabThrough = () => {
      // Tab's key-up lands on the slider it moved to; Tab again leaves it.
      act(() => slider.focus());
      fireEvent.keyUp(slider, { key: 'Tab' });
      fireEvent.pointerUp(slider);
      act(() => slider.blur());
    };
    const frame = (value: number) =>
      select(() =>
        assemblyRuntime.setOverrides(new Map([['joint_pin', [value]]]), [
          { jointId: 'joint_pin', dof: 0 }
        ])
      );

    // A sweep still playing: the frame it shows is not an edit.
    select(() => assemblyRuntime.startJointSweep('joint_pin', 0, 'loop', 1));
    frame(40);
    tabThrough();
    expect(commands).toEqual([]);
    expect(getAssemblyRuntime().playback).toMatchObject({ kind: 'joint' });
    expect(getAssemblyRuntime().overrides.get('joint_pin')).toEqual([40]);

    // A `once` sweep that ended, its last frame left showing.
    select(() => assemblyRuntime.stop());
    frame(90);
    tabThrough();
    expect(commands).toEqual([]);
    expect(fixture.manager.document.assembly?.joints[0]?.values).toEqual(saved);
    expect(getAssemblyRuntime().overrides.get('joint_pin')).toEqual([90]);

    // A value actually set over that pose still saves, once.
    fireEvent.change(slider, { target: { value: '30' } });
    fireEvent.keyUp(slider, { key: 'ArrowLeft' });
    act(() => slider.blur());
    expect(commands).toEqual([
      { kind: 'assembly.pose.set', payload: { values: { joint_pin: [30] } } }
    ]);
    expect(fixture.manager.document.assembly?.joints[0]?.values).toEqual([30]);

    // A save leaves the slider untouched again: tabbing through it over
    // the next sweep's pose saves nothing more.
    select(() => assemblyRuntime.startJointSweep('joint_pin', 0, 'loop', 1));
    frame(60);
    tabThrough();
    expect(commands).toHaveLength(1);
    expect(fixture.manager.document.assembly?.joints[0]?.values).toEqual([30]);
  });

  it('chooses which of a ball’s turns a drag in the view sets (#2379)', () => {
    const fixture = scissorsManager({ joint: true, ball: true });
    select(() => assemblyRuntime.selectJoint('joint_pin'));
    renderPanel(fixture);
    const details = screen.getByLabelText('Pivot details');
    expect(details).toHaveTextContent(
      'Ball · turns any way. Drag the moving part in the view to set Turn Z, or set a value here.'
    );
    const choice = within(details).getByRole('group', {
      name: 'Drag in the view sets'
    });
    const turnZ = within(choice).getByRole('button', { name: 'Turn Z' });
    const turnY = within(choice).getByRole('button', { name: 'Turn Y' });
    expect(turnZ).toHaveAttribute('aria-pressed', 'true');
    expect(turnY).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(turnY);
    expect(getAssemblyRuntime().dragDofs.get('joint_pin')).toBe(1);
    expect(turnY).toHaveAttribute('aria-pressed', 'true');
    expect(turnZ).toHaveAttribute('aria-pressed', 'false');
    expect(details).toHaveTextContent(
      'Drag the moving part in the view to set Turn Y, or set a value here.'
    );
    fireEvent.click(within(choice).getByRole('button', { name: 'Turn X' }));
    expect(getAssemblyRuntime().dragDofs.get('joint_pin')).toBe(2);
    // Choosing a turn edits nothing: no values, nothing saved.
    expect(getAssemblyRuntime().editOverrides.size).toBe(0);
    fireEvent.click(turnZ);
    expect(getAssemblyRuntime().dragDofs.has('joint_pin')).toBe(false);
  });

  it('offers no drag choice for a joint with one way to drag', () => {
    const fixture = scissorsManager({ joint: true });
    select(() => assemblyRuntime.selectJoint('joint_pin'));
    renderPanel(fixture);
    const details = screen.getByLabelText('Pivot details');
    expect(
      within(details).queryByRole('group', { name: 'Drag in the view sets' })
    ).toBeNull();
    expect(details).toHaveTextContent(
      'Drag the moving part in the view, or set a value here.'
    );
  });

  it('limits a joint and plays it with the chosen mode and sweep', () => {
    const fixture = scissorsManager({ joint: true });
    select(() => assemblyRuntime.selectJoint('joint_pin'));
    const { commands, rerender } = renderPanel(fixture);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Limit' }));
    expect(commands.at(-1)).toEqual({
      kind: 'assembly.joint.update',
      payload: { jointId: 'joint_pin', limits: [{ min: -90, max: 90 }] }
    });
    rerender();
    const max = screen.getByRole('textbox', { name: 'Angle maximum' });
    fireEvent.change(max, { target: { value: '45' } });
    fireEvent.keyDown(max, { key: 'Enter' });
    expect(fixture.manager.document.assembly?.joints[0]?.limits).toEqual([
      { min: -90, max: 45 }
    ]);
    fireEvent.change(screen.getByRole('combobox', { name: 'Playback' }), {
      target: { value: 'loop' }
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Speed' }), {
      target: { value: '0.4' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(getAssemblyRuntime().playback).toMatchObject({
      kind: 'joint',
      jointId: 'joint_pin',
      mode: 'loop',
      sweepS: 0.4
    });
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(getAssemblyRuntime().playback).toBeNull();
  });

  // #2311: a value past the limit clamps to it. Typed again while the joint
  // already stands at that limit, the clamp changes nothing, so no new value
  // re-renders over the draft: the field must still put the limit back.
  it.each([
    {
      label: 'Distance',
      dof: 1,
      limit: { min: -8.75, max: 22.125 },
      typed: ['50', '60'],
      clamped: 22.125
    },
    {
      label: 'Angle',
      dof: 0,
      limit: { min: -90, max: 40 },
      typed: ['80', '95'],
      clamped: 40
    },
    {
      label: 'Distance',
      dof: 1,
      limit: { min: -8.75, max: 22.125 },
      typed: ['-50', '-60'],
      clamped: -8.75
    }
  ])(
    'shows the $label limit, not the typed value, when $typed clamps to it twice (#2311)',
    ({ label, dof, limit, typed, clamped }) => {
      const fixture = scissorsManager({ joint: true, cylindrical: true });
      fixture.manager.execute(
        commandFactories.updateAssemblyJoint(
          {
            jointId: 'joint_pin',
            limits: dof === 0 ? [limit, null] : [null, limit]
          },
          'Set joint limits'
        )
      );
      fixture.manager.execute(
        commandFactories.setAssemblyPose({ values: { joint_pin: [12, 4.25] } })
      );
      select(() => assemblyRuntime.selectJoint('joint_pin'));
      const { commands, rerender } = renderPanel(fixture);
      const field = () =>
        screen.getByRole<HTMLInputElement>('textbox', {
          name: label
        });
      const jointValue = () =>
        fixture.manager.document.assembly?.joints[0]?.values[dof];

      for (const value of typed) {
        act(() => field().focus());
        fireEvent.change(field(), { target: { value } });
        fireEvent.keyDown(field(), { key: 'Enter' });
        rerender();
        expect(jointValue()).toBe(clamped);
        expect(field().value).toBe(String(clamped));
      }
      // Leaving the field neither brings the typed value back nor commits it.
      const committed = commands.length;
      fireEvent.blur(field());
      rerender();
      expect(field().value).toBe(String(clamped));
      expect(jointValue()).toBe(clamped);
      expect(commands).toHaveLength(committed);
    }
  );

  // #2180: a browser keeps a range input on the step grid its `min` starts.
  // A rack-and-pinion's −32.398…43 mm is no whole number of 0.1 mm steps,
  // so End stopped at 42.902 mm. Both ends of the track must be steps, and
  // landing on either is the exact limit; steps between keep their size.
  it.each([
    {
      label: 'Distance',
      dof: 1,
      limit: { min: -32.398223686155006, max: 43 },
      step: 0.1,
      between: 10.3
    },
    {
      label: 'Angle',
      dof: 0,
      limit: { min: -37.25, max: 123.2 },
      step: 0.5,
      between: 12.5
    }
  ])(
    'reaches the exact $label limits from the slider ends when they fall between steps (#2180)',
    ({ label, dof, limit, step, between }) => {
      const fixture = scissorsManager({ joint: true, cylindrical: true });
      fixture.manager.execute(
        commandFactories.updateAssemblyJoint(
          {
            jointId: 'joint_pin',
            limits: dof === 0 ? [limit, null] : [null, limit]
          },
          'Set joint limits'
        )
      );
      select(() => assemblyRuntime.selectJoint('joint_pin'));
      const { commands, rerender } = renderPanel(fixture);
      const slider = screen.getByRole<HTMLInputElement>('slider', {
        name: `${label} slider`
      });
      const [min, max] = [Number(slider.min), Number(slider.max)];
      expect(Number(slider.step)).toBe(step);
      // A browser can land on both ends: each is a whole number of steps.
      for (const end of [min, max])
        expect(Math.abs(end / step - Math.round(end / step))).toBeLessThan(
          1e-9
        );
      expect(min).toBeLessThanOrEqual(limit.min);
      expect(min).toBeGreaterThan(limit.min - step);
      expect(max).toBeGreaterThanOrEqual(limit.max);
      expect(max).toBeLessThan(limit.max + step);
      const shown = () =>
        getAssemblyRuntime().overrides.get('joint_pin')?.[dof];

      // End, then Home: the exact maximum and minimum.
      fireEvent.change(slider, { target: { value: slider.max } });
      expect(shown()).toBe(limit.max);
      fireEvent.pointerUp(slider);
      expect(fixture.manager.document.assembly?.joints[0]?.values[dof]).toBe(
        limit.max
      );
      // The thumb shows the limit at the end of the track, not the step a
      // browser would round it to (123.2° at 123°).
      rerender();
      expect(slider.value).toBe(slider.max);
      fireEvent.change(slider, { target: { value: slider.min } });
      expect(shown()).toBe(limit.min);
      fireEvent.pointerUp(slider);
      expect(fixture.manager.document.assembly?.joints[0]?.values[dof]).toBe(
        limit.min
      );
      rerender();
      expect(slider.value).toBe(slider.min);
      // A step between the ends is taken as it is.
      fireEvent.change(slider, { target: { value: String(between) } });
      expect(shown()).toBe(between);
      expect(commands).toHaveLength(2);
    }
  );

  // #2180 review: a browser rounds the thumb to the nearest step. A value
  // drawn on an end of the track gets no input event from that end's key,
  // so a value short of a limit must show inside the track, and a span
  // inside one step (no step between its ends) runs without a grid.
  it.each([
    {
      name: 'a span inside one step',
      limit: { min: 0.06, max: 0.07 },
      at: 0.065,
      track: ['0.06', '0.07', 'any'],
      shown: '0.065'
    },
    {
      name: 'a value within half a step of an end',
      limit: { min: 0, max: 43.08 },
      at: 43.06,
      track: ['0', '43.1', '0.1'],
      shown: '43'
    }
  ])(
    'shows $name where End and Home still reach the limits (#2180)',
    ({ limit, at, track, shown }) => {
      const fixture = scissorsManager({ joint: true, cylindrical: true });
      fixture.manager.execute(
        commandFactories.updateAssemblyJoint(
          { jointId: 'joint_pin', limits: [null, limit] },
          'Set joint limits'
        )
      );
      fixture.manager.execute(
        commandFactories.setAssemblyPose({ values: { joint_pin: [12, at] } })
      );
      select(() => assemblyRuntime.selectJoint('joint_pin'));
      renderPanel(fixture);
      const slider = screen.getByRole<HTMLInputElement>('slider', {
        name: 'Distance slider'
      });
      expect([slider.min, slider.max, slider.step]).toEqual(track);
      expect(slider.value).toBe(shown);
      const landed = () => getAssemblyRuntime().overrides.get('joint_pin')?.[1];
      fireEvent.change(slider, { target: { value: slider.max } });
      expect(landed()).toBe(limit.max);
      fireEvent.change(slider, { target: { value: slider.min } });
      expect(landed()).toBe(limit.min);
    }
  );

  it('saves a position from its own section, applies, renames and deletes it (I58)', () => {
    const fixture = scissorsManager({ joint: true });
    const { commands, rerender } = renderPanel(fixture);
    // Positions save every joint, so they live beside the joints, not
    // inside one joint's details: no joint needs to be open.
    expect(screen.queryByLabelText('Pivot details')).toBeNull();
    const positions = () => screen.getByRole('region', { name: 'Positions' });
    fireEvent.click(
      within(positions()).getByRole('button', { name: 'Save position' })
    );
    const field = screen.getByRole('textbox', { name: 'Position name' });
    fireEvent.change(field, { target: { value: 'Open' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(commands.at(-1)).toMatchObject({
      kind: 'assembly.position.save',
      payload: { name: 'Open', values: { joint_pin: [12] } }
    });
    rerender();
    fireEvent.click(within(positions()).getByRole('button', { name: 'Open' }));
    expect(commands.at(-1)).toEqual({
      kind: 'assembly.pose.set',
      payload: { values: { joint_pin: [12] } }
    });

    fireEvent.doubleClick(
      within(positions()).getByRole('button', { name: 'Open' })
    );
    const rename = screen.getByRole('textbox', { name: 'Rename Open' });
    fireEvent.change(rename, { target: { value: 'Wide open' } });
    fireEvent.keyDown(rename, { key: 'Enter' });
    const saved = fixture.manager.document.assembly?.positions ?? [];
    expect(saved.map((p) => [p.name, p.values])).toEqual([
      ['Wide open', { joint_pin: [12] }]
    ]);
    rerender();
    fireEvent.click(
      within(positions()).getByRole('button', { name: 'Delete Wide open' })
    );
    expect(commands.at(-1)?.kind).toBe('assembly.position.delete');
  });

  it('says a joint value is keyed into the open study, not saved as the rest pose (I59)', () => {
    const fixture = scissorsManager({ joint: true });
    fixture.manager.execute(
      commandFactories.setAssemblyStudy({
        study: createDefaultStudy(fixture.manager.document.assembly, 'study_1')
      })
    );
    const { rerender } = renderPanel(fixture);
    fireEvent.click(screen.getByRole('button', { name: /^Pivot/ }));
    rerender();
    expect(screen.getByLabelText('Pivot details')).not.toHaveTextContent(
      'Recording into'
    );
    select(() => {
      assemblyRuntime.selectStudy('study_1');
      assemblyRuntime.setStudyTime(2);
    });
    rerender();
    expect(screen.getByRole('note')).toHaveTextContent(
      'Recording into Animation 1: values key at 2.00 s.'
    );
  });

  it('opens a part under its row: how it moves, fix in place, remove', () => {
    const fixture = scissorsManager({ joint: true });
    select(() => assemblyRuntime.selectComponent('comp_b'));
    const { commands } = renderPanel(fixture);
    const details = screen.getByLabelText('Blade B details');
    expect(details).toHaveTextContent('Moves with Pivot');
    fireEvent.click(
      within(details).getByRole('button', { name: 'Fix in place' })
    );
    expect(commands.at(-1)).toEqual({
      kind: 'assembly.component.update',
      payload: { componentId: 'comp_b', grounded: true }
    });
    fireEvent.click(
      within(details).getByRole('button', { name: 'Remove from assembly' })
    );
    expect(commands.at(-1)).toEqual({
      kind: 'assembly.component.delete',
      payload: { componentId: 'comp_b' }
    });
  });

  it('lets a part show another configuration, or the active one (F06)', () => {
    const fixture = scissorsManager({ joint: true });
    fixture.manager.execute(
      commandFactories.createConfigurations({ rowId: 'short', name: 'Short' })
    );
    fixture.manager.execute(
      commandFactories.addConfigurationRow({ rowId: 'long', name: 'Long' })
    );
    select(() => assemblyRuntime.selectComponent('comp_b'));
    const { commands } = renderPanel(fixture);
    const details = screen.getByLabelText('Blade B details');
    const picker = within(details).getByRole('combobox', {
      name: 'Configuration'
    });
    expect(picker).toHaveValue('');
    expect(
      within(picker).getByRole('option', { name: 'Active (Short)' })
    ).toBeInTheDocument();
    fireEvent.change(picker, { target: { value: 'long' } });
    expect(commands.at(-1)).toEqual({
      kind: 'assembly.component.update',
      payload: { componentId: 'comp_b', configurationId: 'long' }
    });
    fireEvent.change(picker, { target: { value: '' } });
    expect(commands.at(-1)).toEqual({
      kind: 'assembly.component.update',
      payload: { componentId: 'comp_b', configurationId: null }
    });
  });

  it('shows no configuration choice without a table (F06)', () => {
    const fixture = scissorsManager({ joint: true });
    select(() => assemblyRuntime.selectComponent('comp_b'));
    renderPanel(fixture);
    expect(
      within(screen.getByLabelText('Blade B details')).queryByRole('combobox', {
        name: 'Configuration'
      })
    ).not.toBeInTheDocument();
  });

  it('warns when nothing is fixed and fixes the first part', () => {
    const fixture = scissorsManager({ components: true });
    fixture.manager.execute(
      commandFactories.updateAssemblyComponent({
        componentId: 'comp_a',
        grounded: false
      })
    );
    const { commands } = renderPanel(fixture);
    expect(screen.getByRole('alert')).toHaveTextContent('Nothing is fixed');
    expect(screen.getByRole('status')).toHaveTextContent('Nothing fixed');
    fireEvent.click(screen.getByRole('button', { name: 'Fix Blade A' }));
    expect(commands.at(-1)).toEqual({
      kind: 'assembly.component.update',
      payload: { componentId: 'comp_a', grounded: true }
    });
  });

  it('flags a joint between two fixed parts as unable to move', () => {
    const fixture = scissorsManager({ joint: true });
    fixture.manager.execute(
      commandFactories.updateAssemblyComponent({
        componentId: 'comp_b',
        grounded: true
      })
    );
    renderPanel(fixture);
    const joints = screen.getByRole('region', { name: 'Joints' });
    expect(within(joints).getByText('Can’t move')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Play Pivot' })).toBeDisabled();
  });

  it('renames on double-click without closing the row the first click opened', () => {
    const fixture = scissorsManager({ joint: true });
    const { rerender } = renderPanel(fixture);
    const row = screen.getByRole('button', { name: /^Blade B/ });
    fireEvent.click(row, { detail: 1 });
    expect(getAssemblyRuntime().selectedComponentId).toBe('comp_b');
    fireEvent.click(row, { detail: 2 });
    fireEvent.doubleClick(row);
    expect(getAssemblyRuntime().selectedComponentId).toBe('comp_b');
    rerender();
    expect(
      screen.getByRole('textbox', { name: 'Rename Blade B' })
    ).toBeInTheDocument();
  });

  it('renames and removes from the row menu', () => {
    const fixture = scissorsManager({ components: true });
    const { commands, rerender } = renderPanel(fixture);
    fireEvent.contextMenu(screen.getByRole('button', { name: /^Blade B/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const field = screen.getByRole('textbox', { name: 'Rename Blade B' });
    fireEvent.change(field, { target: { value: 'Lower blade' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(fixture.manager.document.assembly?.components[1]?.name).toBe(
      'Lower blade'
    );
    rerender();
    fireEvent.contextMenu(screen.getByRole('button', { name: /^Lower blade/ }));
    fireEvent.click(
      screen.getByRole('menuitem', { name: 'Remove from assembly' })
    );
    expect(commands.at(-1)).toEqual({
      kind: 'assembly.component.delete',
      payload: { componentId: 'comp_b' }
    });
  });

  it('offers Make it move only while a part can still move (I55)', () => {
    // Every part is fixed or already moves on a joint: the button could only
    // say so, and its card would start in an error.
    renderPanel(scissorsManager({ joint: true }));
    expect(screen.queryByRole('button', { name: 'Make it move' })).toBeNull();
  });

  it('keeps the keyboard in the panel through Add joint and Delete joint (J3)', async () => {
    const { rerender } = renderPanel(scissorsManager({ joint: true }));
    const add = screen.getByRole('button', { name: 'Joint' });
    add.focus();
    fireEvent.click(add);
    expect(document.activeElement).toHaveAttribute('aria-current', 'step');
    expect(document.activeElement).toHaveTextContent('Moving part');
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    cancel.focus();
    fireEvent.click(cancel);
    expect(screen.getByRole('button', { name: 'Joint' })).toHaveFocus();

    // J opens it with focus outside the panel, on the Assemble mode button:
    // the step takes it, and closing gives it back.
    const mode = document.createElement('button');
    document.body.append(mode);
    mode.focus();
    act(() => assemblyRuntime.openJointTool());
    expect(document.activeElement).toHaveAttribute('aria-current', 'step');
    act(() => assemblyRuntime.closeJointTool());
    expect(mode).toHaveFocus();
    mode.remove();

    fireEvent.click(screen.getByRole('button', { name: /^Pivot/ }));
    rerender();
    const remove = within(screen.getByLabelText('Pivot details')).getByRole(
      'button',
      { name: 'Delete joint' }
    );
    remove.focus();
    fireEvent.click(remove);
    rerender();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Add' })).toHaveFocus()
    );
  });

  it('deletes a joint from its details or the Delete key, with Undo (I2)', () => {
    const fixture = scissorsManager({ joint: true });
    const onAnnounce = vi.fn();
    const { commands, rerender } = renderPanel(fixture, { onAnnounce });
    fireEvent.click(screen.getByRole('button', { name: /^Pivot/ }));
    rerender();
    const details = screen.getByLabelText('Pivot details');
    fireEvent.click(
      within(details).getByRole('button', { name: 'Delete joint' })
    );
    expect(commands.at(-1)).toEqual({
      kind: 'assembly.joint.delete',
      payload: { jointId: 'joint_pin' }
    });
    expect(getAssemblyRuntime().selectedJointId).toBeNull();
    expect(onAnnounce).toHaveBeenCalledWith('Deleted Pivot.', { undo: true });

    fixture.manager.undo();
    rerender();
    fireEvent.keyDown(screen.getByRole('button', { name: /^Pivot/ }), {
      key: 'Delete'
    });
    expect(fixture.manager.document.assembly?.joints).toEqual([]);
    expect(onAnnounce).toHaveBeenCalledTimes(2);
  });

  it('opens the joint tool in the sidebar, and starts empty assemblies from the first run', () => {
    const fixture = scissorsManager({ components: true });
    const { rerender } = renderPanel(fixture);
    fireEvent.click(screen.getByRole('button', { name: 'Joint' }));
    expect(getAssemblyRuntime().jointTool?.step).toBe('child');
    rerender();
    expect(
      screen.getByRole('region', { name: 'Add joint' })
    ).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Parts' })).toBeNull();

    const empty = scissorsManager();
    act(() => assemblyRuntime.closeJointTool());
    render(
      <AssemblyPanel
        document={empty.live()}
        execute={vi.fn()}
        onStatus={vi.fn()}
      />
    );
    expect(
      screen.getByRole('heading', { name: 'Start an assembly' })
    ).toBeInTheDocument();
  });

  it('shows only the sections a compact page asks for, without its header (U12)', () => {
    const fixture = scissorsManager({ joint: true });
    const { onStatus } = renderPanel(fixture, {
      sections: ['motion', 'positions', 'studies']
    });
    expect(
      screen.queryByRole('heading', { name: 'Assembly' })
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Parts' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Joints' })).toBeNull();
    expect(
      screen.queryByRole('region', { name: 'Bill of materials' })
    ).toBeNull();
    expect(
      screen.getByRole('region', { name: 'Positions' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('region', { name: 'Animations' })
    ).toBeInTheDocument();
    // Motion's own section: Make it move, which says why it has nothing
    // to set up rather than opening a card in an error.
    const motion = screen.getByRole('region', { name: 'Make it move' });
    const setup = within(motion).getByRole('button', { name: 'Make it move' });
    expect(setup).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(setup);
    expect(onStatus).toHaveBeenCalledWith(
      'Every part is fixed or already moves on a joint. Open a joint to change its motion.'
    );
    expect(getAssemblyRuntime().motionSetup).toBeNull();
  });

  it('opens Make it move from the compact Motion section', () => {
    const fixture = scissorsManager({ components: true });
    renderPanel(fixture, { sections: ['motion'] });
    const motion = screen.getByRole('region', { name: 'Make it move' });
    fireEvent.click(
      within(motion).getByRole('button', { name: 'Make it move' })
    );
    expect(getAssemblyRuntime().motionSetup).not.toBeNull();
  });

  it('never draws the compact Motion section in the full sidebar', () => {
    renderPanel(scissorsManager({ joint: true }));
    expect(screen.queryByRole('region', { name: 'Make it move' })).toBeNull();
    // Nor a touch Rename: a mouse renames by double-click or the menu.
    fireEvent.click(screen.getByRole('button', { name: /^Blade B/ }));
    expect(screen.queryByRole('button', { name: 'Rename part' })).toBeNull();
  });

  it('renames a part and a joint from their details by touch', () => {
    const fixture = scissorsManager({ joint: true });
    const { rerender } = renderPanel(fixture, {
      sections: ['parts', 'joints'],
      touch: true
    });
    fireEvent.click(screen.getByRole('button', { name: /^Blade B/ }));
    rerender();
    fireEvent.click(screen.getByRole('button', { name: 'Rename part' }));
    rerender();
    const field = screen.getByRole('textbox', { name: 'Rename Blade B' });
    fireEvent.change(field, { target: { value: 'Lower blade' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(fixture.manager.document.assembly?.components[1]?.name).toBe(
      'Lower blade'
    );
    rerender();
    const joints = screen.getByRole('region', { name: 'Joints' });
    fireEvent.click(within(joints).getByRole('button', { name: /^Pivot/ }));
    rerender();
    fireEvent.click(screen.getByRole('button', { name: 'Rename joint' }));
    rerender();
    const jointField = screen.getByRole('textbox', { name: 'Rename Pivot' });
    fireEvent.change(jointField, { target: { value: 'Hinge' } });
    fireEvent.keyDown(jointField, { key: 'Enter' });
    expect(fixture.manager.document.assembly?.joints[0]?.name).toBe('Hinge');
  });
});
