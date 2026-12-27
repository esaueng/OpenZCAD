import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  addPrimitiveFeature,
  createProjectDocument,
  directEditBody,
  filletEdges,
  listFeaturesInOrder
} from '@openzcad/document-core';
import {
  FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY,
  FEATURE_SUPPRESSED_METADATA_KEY,
  toUserId,
  type FeatureNode,
  type FeatureWarning,
  type ProjectDocument
} from '@openzcad/shared';
import { FeatureHistoryPanel } from './FeatureHistoryPanel';
import { HistoryRevealContext } from './historyReveal';
import { blockedFailures, failedFeatureIds } from '../lib/featureRepair';
import { FeatureBuildError } from '../lib/featureValidation';
import { mirroredHolesFixture } from '../test/mirroredHolesFixture';
import {
  MIRROR_SOURCE_UNAVAILABLE,
  TARGET_BODY_UNAVAILABLE
} from '../lib/refusalLanguage';

it('shows dependent history and routes a failed edit by feature identity', async () => {
  const base = addPrimitiveFeature(
    createProjectDocument('History', toUserId('user_test')),
    {
      name: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 20, depth: 8 }
    }
  );
  const { document } = filletEdges(base, {
    name: 'Round corners',
    targetBodyId: base.bodyOrder[0]!,
    edgeHashes: [1],
    size: 1
  });
  const [plate, fillet] = listFeaturesInOrder(document);
  const select = vi.fn();
  render(
    <FeatureHistoryPanel
      document={document}
      selectedId={plate!.id}
      failure={
        new FeatureBuildError(
          'The radius does not fit.',
          fillet!.featureId,
          fillet!.name
        )
      }
      onSelect={select}
      onDismissFailure={vi.fn()}
    />
  );
  expect(screen.getByText('Affects 1 later feature')).toBeVisible();
  // The row names the feature; the block does not repeat it, nor say the
  // ordinary state.
  expect(screen.queryByText('Plate', { exact: true })).toBeNull();
  expect(screen.queryByText('Included in the build')).toBeNull();
  expect(
    screen.getByText(/can break these\. Undo restores them/, { exact: false })
  ).toBeVisible();
  expect(screen.getByRole('alert')).toHaveTextContent('The model is unchanged');
  await userEvent
    .setup()
    .click(screen.getByRole('button', { name: 'Edit Round corners' }));
  expect(select).toHaveBeenCalledWith(fillet!.id);
  await userEvent
    .setup()
    .click(screen.getByRole('button', { name: 'Inspect Round corners' }));
  expect(select).toHaveBeenLastCalledWith(fillet!.id);
});

it('draws nothing for a standalone feature that is in the build', () => {
  const document = addPrimitiveFeature(
    createProjectDocument('History', toUserId('user_test')),
    {
      name: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 20, depth: 8 }
    }
  );
  const [plate] = listFeaturesInOrder(document);
  const { container } = render(
    <FeatureHistoryPanel
      document={document}
      selectedId={plate!.id}
      failure={null}
      onSelect={vi.fn()}
      onDismissFailure={vi.fn()}
    />
  );
  // It used to read "Plate / Included in the build / No earlier features
  // feed this one. / Nothing later depends on it." — none of it news.
  expect(container).toBeEmptyDOMElement();
  expect(screen.queryByRole('region', { name: 'History details' })).toBeNull();
});

it('keeps the dependents and their warning for a feature others use', () => {
  const base = addPrimitiveFeature(
    createProjectDocument('History', toUserId('user_test')),
    {
      name: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 20, depth: 8 }
    }
  );
  const { document } = filletEdges(base, {
    name: 'Round corners',
    targetBodyId: base.bodyOrder[0]!,
    edgeHashes: [1],
    size: 1
  });
  const [plate, fillet] = listFeaturesInOrder(document);
  const { rerender } = render(
    <FeatureHistoryPanel
      document={document}
      selectedId={plate!.id}
      failure={null}
      onSelect={vi.fn()}
      onDismissFailure={vi.fn()}
    />
  );
  const details = screen.getByRole('region', { name: 'History details' });
  expect(details).toHaveTextContent('Affects 1 later feature');
  expect(details).toHaveTextContent('can break these. Undo restores them');
  expect(details).not.toHaveTextContent(/earlier feature/);

  // The last feature has inputs but no dependents: its inputs, no warning.
  rerender(
    <FeatureHistoryPanel
      document={document}
      selectedId={fillet!.id}
      failure={null}
      onSelect={vi.fn()}
      onDismissFailure={vi.fn()}
    />
  );
  const last = screen.getByRole('region', { name: 'History details' });
  expect(last).toHaveTextContent('Uses 1 earlier feature');
  expect(last).not.toHaveTextContent(/later/);
  expect(screen.queryByText(/Nothing later depends/)).toBeNull();
});

/** A plate and a fillet that uses it. */
function plateAndFillet() {
  const base = addPrimitiveFeature(
    createProjectDocument('History', toUserId('user_test')),
    {
      name: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 20, depth: 8 }
    }
  );
  const { document } = filletEdges(base, {
    name: 'Round corners',
    targetBodyId: base.bodyOrder[0]!,
    edgeHashes: [1],
    size: 1
  });
  const [plate, fillet] = listFeaturesInOrder(document);
  return { document, plate: plate!, fillet: fillet! };
}

/** The document with one feature node replaced. */
function withFeature(
  document: ProjectDocument,
  id: string,
  change: (feature: FeatureNode) => FeatureNode
): ProjectDocument {
  return {
    ...document,
    nodes: Object.fromEntries(
      Object.entries(document.nodes).map(([key, node]) => [
        key,
        node.id === id ? change(node as FeatureNode) : node
      ])
    )
  };
}

it('names an inactive dependent the way its history row does', () => {
  const { document, plate, fillet } = plateAndFillet();
  const mark = (key: string) =>
    withFeature(document, fillet.id, (feature) => ({
      ...feature,
      metadata: { ...feature.metadata, [key]: true }
    }));
  const { rerender } = render(
    <FeatureHistoryPanel
      document={mark(FEATURE_SUPPRESSED_METADATA_KEY)}
      selectedId={plate.id}
      failure={null}
      onSelect={vi.fn()}
      onDismissFailure={vi.fn()}
    />
  );
  // The row says "suppressed" or "paused"; this list said "(inactive)".
  expect(screen.getByRole('listitem')).toHaveTextContent(
    'Round corners (suppressed)'
  );
  rerender(
    <FeatureHistoryPanel
      document={mark(FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY)}
      selectedId={plate.id}
      failure={null}
      onSelect={vi.fn()}
      onDismissFailure={vi.fn()}
    />
  );
  expect(screen.getByRole('listitem')).toHaveTextContent(
    'Round corners (paused)'
  );
});

it('does not count zero earlier features when only missing inputs are known', () => {
  const { document, fillet } = plateAndFillet();
  const orphaned = withFeature(
    document,
    fillet.id,
    (feature) =>
      ({
        ...feature,
        data: { ...feature.data, targetBodyId: 'body_gone' }
      }) as FeatureNode
  );
  render(
    <FeatureHistoryPanel
      document={orphaned}
      selectedId={fillet.id}
      failure={null}
      onSelect={vi.fn()}
      onDismissFailure={vi.fn()}
    />
  );
  const details = screen.getByRole('region', { name: 'History details' });
  expect(details).toHaveTextContent('Uses missing inputs');
  expect(details).not.toHaveTextContent('Uses 0');
  expect(details).toHaveTextContent('Earlier inputs could not be resolved.');
});

it('draws the failure actions as buttons, not as the alert text', () => {
  const { document, plate, fillet } = plateAndFillet();
  render(
    <FeatureHistoryPanel
      document={document}
      selectedId={plate.id}
      failure={
        new FeatureBuildError(
          'The radius does not fit.',
          fillet.featureId,
          fillet.name
        )
      }
      onSelect={vi.fn()}
      onDismissFailure={vi.fn()}
    />
  );
  expect(
    screen.getByRole('button', { name: 'Edit Round corners' })
  ).toHaveClass('secondary');
  expect(screen.getByRole('button', { name: 'Dismiss failure' })).toHaveClass(
    'secondary'
  );
});

it('says a step that built on a failed step stands on its unchanged input', () => {
  const base = addPrimitiveFeature(
    createProjectDocument('History', toUserId('user_test')),
    {
      name: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 20, depth: 8 }
    }
  );
  const rounded = filletEdges(base, {
    name: 'Round corners',
    targetBodyId: base.bodyOrder[0]!,
    edgeHashes: [1],
    size: 1
  });
  const { document } = filletEdges(rounded.document, {
    name: 'Round top',
    targetBodyId: rounded.bodyId,
    edgeHashes: [2],
    size: 1
  });
  const [, failed, dependent] = listFeaturesInOrder(document);
  render(
    <FeatureHistoryPanel
      document={document}
      selectedId={dependent!.id}
      failedFeatureIds={new Set([failed!.featureId])}
      failure={null}
      onSelect={vi.fn()}
      onDismissFailure={vi.fn()}
    />
  );
  expect(screen.getByText('Built on a failed step')).toBeVisible();
  expect(
    screen.getByText(
      /“Round corners” failed, so this step uses its input unchanged\./
    )
  ).toBeVisible();
});

it('names the earlier failure that blocks a lost pick, and goes to it', async () => {
  const user = userEvent.setup();
  let document = addPrimitiveFeature(
    createProjectDocument('History', toUserId('user_test')),
    {
      name: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 20, depth: 8 }
    }
  );
  const plate = document.bodyOrder[0]!;
  for (const name of ['Push front', 'Pull top']) {
    document = directEditBody(document, {
      name,
      targetBodyId: plate,
      operation: {
        kind: 'offset-face',
        faceHash: 1234,
        sourceSurfaceType: 'plane',
        sourceArea: 100,
        sourceCenter: { x: 0, y: 0, z: 0 },
        sourceNormal: { x: 0, y: 0, z: 1 },
        offset: -1
      }
    }).document;
  }
  const [, root, blocked] = listFeaturesInOrder(document);
  const stale =
    'Feature "Pull top": A selected face no longer exists. Re-select the face(s) and re-create this feature.';
  const featureWarnings = [
    {
      featureId: root!.featureId,
      featureName: root!.name,
      message: 'Feature "Push front": The offset would drag a rounded boss.',
      kind: 'refusal' as const
    },
    {
      featureId: blocked!.featureId,
      featureName: blocked!.name,
      message: stale,
      kind: 'build-failed' as const
    }
  ];
  document = {
    ...document,
    derived: {
      ...document.derived,
      warnings: featureWarnings.map((warning) => warning.message)
    }
  };
  const onSelect = vi.fn();
  const reveal = vi.fn<(nodeId: string) => void>();
  render(
    // The History list it sits under reveals the row, past a find filter.
    <HistoryRevealContext.Provider value={reveal}>
      <FeatureHistoryPanel
        document={document}
        selectedId={blocked!.id}
        failedFeatureIds={failedFeatureIds(featureWarnings)}
        featureWarnings={featureWarnings}
        blockedFailures={blockedFailures(document, featureWarnings)}
        failure={null}
        onSelect={onSelect}
        onDismissFailure={vi.fn()}
      />
    </HistoryRevealContext.Provider>
  );
  expect(screen.getByText('Blocked by Push front (#2)')).toBeVisible();
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Push front (#2) failed first, and this step’s pick was made on the model it built.'
  );
  // The step's own words stay, quieter, under the cause.
  expect(screen.getByText(/A selected face no longer exists/)).toHaveClass(
    'muted'
  );
  await user.click(
    screen.getByRole('button', { name: 'Show Push front (#2)' })
  );
  expect(onSelect).toHaveBeenCalledWith(root!.id);
  expect(reveal).toHaveBeenCalledWith(root!.id);
});

// A failing step's card words a typed refusal from its code, as the command
// bar does, and keeps the adapter's sentence out of it (preview check of
// f4c7f13: a resumed Mirror whose source is suppressed).
it("words a failing step's typed refusal from its code", () => {
  const { document, fillet } = plateAndFillet();
  const failing: ProjectDocument = {
    ...document,
    derived: {
      ...document.derived,
      warnings: ['Feature "Round corners": Mirror target is unavailable.'],
      featureWarnings: [
        {
          featureId: fillet.featureId,
          featureName: 'Round corners',
          kind: 'build-failed',
          message: 'Feature "Round corners": Mirror target is unavailable.',
          kernelRefusal: {
            family: 'reference',
            category: 'invalid_input',
            code: 'mirror_source_unavailable'
          }
        }
      ]
    }
  };
  render(
    <FeatureHistoryPanel
      document={failing}
      selectedId={fillet.id}
      failure={null}
      onSelect={vi.fn()}
      onDismissFailure={vi.fn()}
    />
  );
  const details = screen.getByRole('region', { name: 'History details' });
  expect(details).toHaveTextContent('Needs repair');
  expect(screen.getByRole('alert')).toHaveTextContent(
    MIRROR_SOURCE_UNAVAILABLE
  );
  expect(details).not.toHaveTextContent('Mirror target is unavailable.');
});

// As the app commits it: the document's projection keeps only the warning
// strings, and the typed records the rebuild attributed travel beside it
// (`featureAttribution`). The card reads them there (preview re-check of
// 3d82fb8 still read the adapter's sentence).
it('words a committed failing step from the attributed typed records', () => {
  const { document, fillet } = plateAndFillet();
  const message = 'Feature "Round corners": Mirror target is unavailable.';
  const committed: ProjectDocument = {
    ...document,
    derived: { ...document.derived, warnings: [message] }
  };
  expect(committed.derived.featureWarnings).toBeUndefined();
  render(
    <FeatureHistoryPanel
      document={committed}
      featureWarnings={[
        {
          featureId: fillet.featureId,
          featureName: 'Round corners',
          kind: 'build-failed',
          message,
          kernelRefusal: {
            family: 'reference',
            category: 'invalid_input',
            code: 'mirror_source_unavailable'
          }
        }
      ]}
      selectedId={fillet.id}
      failure={null}
      onSelect={vi.fn()}
      onDismissFailure={vi.fn()}
    />
  );
  expect(screen.getByRole('alert')).toHaveTextContent(
    MIRROR_SOURCE_UNAVAILABLE
  );
  expect(
    screen.getByRole('region', { name: 'History details' })
  ).not.toHaveTextContent('Mirror target is unavailable.');
});

// A chamfer's rebuild refusal quotes its sizes bare. The command bar puts
// the document's unit after them; History's card read "0.5" and "0.095"
// with no unit (preview re-check of #2278, finding 2).
describe("puts the document's unit after a refused chamfer's sizes", () => {
  const message =
    'Feature "Round corners": Chamfer could not be created on 1 selected edge with distance 0.5. Try a smaller distance: distance 0.095 builds here.';
  it.each([
    ['mm', 'mm'],
    ['inch', 'in']
  ] as const)('in a %s document', (units, unit) => {
    const { document, fillet } = plateAndFillet();
    const committed: ProjectDocument = {
      ...document,
      units,
      derived: { ...document.derived, warnings: [message] }
    };
    render(
      <FeatureHistoryPanel
        document={committed}
        featureWarnings={[
          {
            featureId: fillet.featureId,
            featureName: 'Round corners',
            kind: 'build-failed',
            message,
            kernelRefusal: {
              family: 'blend',
              category: 'quality_refused',
              code: 'edge_modifier_refused'
            }
          }
        ]}
        selectedId={fillet.id}
        failure={null}
        onSelect={vi.fn()}
        onDismissFailure={vi.fn()}
      />
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      `Chamfer could not be created on 1 selected edge with distance 0.5 ${unit}. Try a smaller distance: distance 0.095 ${unit} builds here.`
    );
  });
});

// Preview check of #2440: an inch view of a millimetre model quoted a
// fillet's sizes in millimetres on History's card.
it("writes a refused fillet's sizes in the document's display unit", () => {
  const message =
    'Feature "Round corners": Fillet could not be created on 1 selected edge with radius 12.7. Try a smaller radius: radius 6.35 builds here.';
  const { document, fillet } = plateAndFillet();
  render(
    <FeatureHistoryPanel
      document={{
        ...document,
        units: 'mm',
        displayUnits: 'inch',
        derived: { ...document.derived, warnings: [message] }
      }}
      featureWarnings={[
        {
          featureId: fillet.featureId,
          featureName: 'Round corners',
          kind: 'build-failed',
          message,
          kernelRefusal: {
            family: 'blend',
            category: 'quality_refused',
            code: 'edge_modifier_refused'
          }
        }
      ]}
      selectedId={fillet.id}
      failure={null}
      onSelect={vi.fn()}
      onDismissFailure={vi.fn()}
    />
  );
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Fillet could not be created on 1 selected edge with radius 0.5 in. Try a smaller radius: radius 0.25 in builds here.'
  );
});

// Review of #2405: a chamfer named with quotes and a size of its own kept
// its name in front of the sentence, and the name's number took the unit.
it('puts the unit after the refused size, not in a quoted feature name', () => {
  const { document, fillet } = plateAndFillet();
  const name = 'Chamfer with distance 2 "Nominal"';
  const named = withFeature(document, fillet.id, (feature) => ({
    ...feature,
    name
  }));
  const message = `Feature "${name}": Chamfer could not be created on 1 selected edge with distance 1.5. Try a smaller distance: distance 0.985 builds here.`;
  render(
    <FeatureHistoryPanel
      document={{
        ...named,
        units: 'inch',
        derived: { ...named.derived, warnings: [message] }
      }}
      featureWarnings={[
        {
          featureId: fillet.featureId,
          featureName: name,
          kind: 'build-failed',
          message,
          kernelRefusal: {
            family: 'blend',
            category: 'invalid_input',
            code: 'invalid-input'
          }
        }
      ]}
      selectedId={fillet.id}
      failure={null}
      onSelect={vi.fn()}
      onDismissFailure={vi.fn()}
    />
  );
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Chamfer could not be created on 1 selected edge with distance 1.5 in. Try a smaller distance: distance 0.985 in builds here.'
  );
  expect(screen.getByRole('alert')).not.toHaveTextContent('Nominal');
});

// K10: every feature but Mirror refused a missing target body untyped. The
// card words the typed code, as the bar does.
it("words a missing target body from its code, not the adapter's sentence", () => {
  const { document, fillet } = plateAndFillet();
  const message =
    'Feature "Round corners": Edge modifier target is unavailable.';
  render(
    <FeatureHistoryPanel
      document={{
        ...document,
        derived: { ...document.derived, warnings: [message] }
      }}
      featureWarnings={[
        {
          featureId: fillet.featureId,
          featureName: 'Round corners',
          kind: 'build-failed',
          message,
          kernelRefusal: {
            family: 'reference',
            category: 'invalid_input',
            code: 'target_body_unavailable'
          }
        }
      ]}
      selectedId={fillet.id}
      failure={null}
      onSelect={vi.fn()}
      onDismissFailure={vi.fn()}
    />
  );
  expect(screen.getByRole('alert')).toHaveTextContent(TARGET_BODY_UNAVAILABLE);
  expect(
    screen.getByRole('region', { name: 'History details' })
  ).not.toHaveTextContent('target is unavailable');
});

// Re-check of #2405: without the typed attribution the card read the
// warning strings, stripped a name holding `": ` up to it, and the name's
// "distance 2" took the unit.
it('removes a name that reads like the refusal as the name, without attribution', () => {
  const { document, fillet } = plateAndFillet();
  const name =
    'Rough": Chamfer could not be created on 1 selected edge with distance 2.';
  const named = withFeature(document, fillet.id, (feature) => ({
    ...feature,
    name
  }));
  render(
    <FeatureHistoryPanel
      document={{
        ...named,
        units: 'inch',
        derived: {
          ...named.derived,
          warnings: [
            `Feature "${name}": Chamfer could not be created on 1 selected edge with distance 1.5. Try a smaller distance: distance 0.985 builds here.`
          ]
        }
      }}
      selectedId={fillet.id}
      failure={null}
      onSelect={vi.fn()}
      onDismissFailure={vi.fn()}
    />
  );
  expect(screen.getByRole('alert').textContent).toBe(
    'Chamfer could not be created on 1 selected edge with distance 1.5 in. Try a smaller distance: distance 0.985 in builds here.'
  );
});

// Without the typed records (a committed document keeps only the strings),
// a warning is the selected step's only when its lead names that step alone:
// "Fillet 1" is not blamed for "Fillet 10", and a name two steps share
// blames neither.
describe('an untyped warning on the History details', () => {
  function named(first: string, second: string, warning: string) {
    const { document, plate, fillet } = plateAndFillet();
    const renamed = withFeature(
      withFeature(document, plate.id, (feature) => ({
        ...feature,
        name: first
      })),
      fillet.id,
      (feature) => ({ ...feature, name: second })
    );
    return {
      document: {
        ...renamed,
        derived: { ...renamed.derived, warnings: [warning] }
      } as ProjectDocument,
      plate,
      fillet
    };
  }
  const show = (document: ProjectDocument, selectedId: string) =>
    render(
      <FeatureHistoryPanel
        document={document}
        selectedId={selectedId}
        failure={null}
        onSelect={vi.fn()}
        onDismissFailure={vi.fn()}
      />
    );

  it('does not give "Fillet 10"\'s warning to "Fillet 1"', () => {
    const { document, plate, fillet } = named(
      'Fillet 1',
      'Fillet 10',
      'Feature "Fillet 10": Fillet radius is too large.'
    );
    const { unmount } = show(document, plate.id);
    expect(screen.queryByText('Needs repair')).toBeNull();
    unmount();
    show(document, fillet.id);
    expect(screen.getByText('Needs repair')).toBeVisible();
  });

  it('blames neither step when a rename gives both the same name', () => {
    const { document, plate, fillet } = named(
      'Round corners',
      'Round corners',
      'Feature "Round corners": Fillet radius is too large.'
    );
    const { unmount } = show(document, plate.id);
    expect(screen.queryByText('Needs repair')).toBeNull();
    unmount();
    show(document, fillet.id);
    expect(screen.queryByText('Needs repair')).toBeNull();
  });

  it("does not let a name that prefixes another's lead take its warning", () => {
    const { document, plate } = named(
      'Rough',
      'Rough": Chamfer',
      'Feature "Rough": Chamfer": Chamfer could not be created.'
    );
    show(document, plate.id);
    expect(screen.queryByText('Needs repair')).toBeNull();
  });
});

// #2269: the app keeps the rebuild's typed record beside the exact
// `derived` it came from. A retained rebuild, a normalization or a save echo
// re-attaches the same build under a new `derived`, and History then matched
// the strings by name: a thread's print advisory read as "Needs repair".
describe("a thread's print advisory after its derived state is re-attached", () => {
  const advisory =
    'Feature "Thread 1": Printed upright, a 30° flank overhangs 60° from vertical, past 45°. The Printable profile keeps both flanks at 45°.';
  const refusal = 'Feature "Thread 1": A thread needs a cylindrical face.';
  function thread(warnings: string[]) {
    const { document, fillet } = plateAndFillet();
    const named = withFeature(document, fillet.id, (feature) => ({
      ...feature,
      name: 'Thread 1'
    }));
    const built = { ...named.derived, warnings: [advisory] };
    // The same build under a new `derived`, as a commit leaves it: the
    // strings only.
    const shown: ProjectDocument = {
      ...named,
      derived: { ...built, warnings }
    };
    expect(shown.derived.featureWarnings).toBeUndefined();
    return { shown, built, thread: fillet };
  }
  const show = (
    document: ProjectDocument,
    selectedId: string,
    attribution: { derived: object; featureWarnings: FeatureWarning[] }
  ) =>
    render(
      <FeatureHistoryPanel
        document={document}
        selectedId={selectedId}
        attribution={attribution}
        failure={null}
        onSelect={vi.fn()}
        onDismissFailure={vi.fn()}
      />
    );

  it('keeps an advisory-only thread resolved', () => {
    const { shown, built, thread: step } = thread([advisory]);
    show(shown, step.id, {
      derived: built,
      featureWarnings: [
        {
          featureId: step.featureId,
          featureName: 'Thread 1',
          kind: 'advisory',
          message: advisory
        }
      ]
    });
    expect(screen.queryByText('Needs repair')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('still names a thread refusal the record never typed', () => {
    const { shown, built, thread: step } = thread([advisory, refusal]);
    show(shown, step.id, {
      derived: built,
      featureWarnings: [
        {
          featureId: step.featureId,
          featureName: 'Thread 1',
          kind: 'advisory',
          message: advisory
        }
      ]
    });
    expect(screen.getByText('Needs repair')).toBeVisible();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('A thread needs a cylindrical face.');
    expect(alert).not.toHaveTextContent('overhangs');
  });

  it("does not take another step's advice as this step's", () => {
    const { shown, built, thread: step } = thread([advisory]);
    show(shown, step.id, {
      derived: built,
      featureWarnings: [
        {
          featureId: 'feature_other' as FeatureWarning['featureId'],
          featureName: 'Thread 1',
          kind: 'advisory',
          message: advisory
        }
      ]
    });
    expect(screen.getByText('Needs repair')).toBeVisible();
  });

  it('reads a refusal from the record of the derived state shown', () => {
    const { shown, thread: step } = thread([refusal]);
    show(shown, step.id, {
      derived: shown.derived,
      featureWarnings: [
        {
          featureId: step.featureId,
          featureName: 'Thread 1',
          kind: 'build-failed',
          message: refusal
        }
      ]
    });
    expect(screen.getByText('Needs repair')).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'A thread needs a cylindrical face.'
    );
  });
});

it('lists every feature a mirror pattern repeats under Uses (#2397)', () => {
  const { document, holes } = mirroredHolesFixture();
  const pattern = listFeaturesInOrder(document).at(-1)!;
  render(
    <FeatureHistoryPanel
      document={document}
      selectedId={pattern.id}
      failure={null}
      onSelect={vi.fn()}
      onDismissFailure={vi.fn()}
    />
  );
  const details = screen.getByRole('region', { name: 'History details' });
  expect(details).toHaveTextContent('Uses 2 earlier features');
  expect(
    screen.getByRole('button', { name: `Inspect ${holes[0]!.name}` })
  ).toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: `Inspect ${holes[2]!.name}` })
  ).toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: `Inspect ${holes[1]!.name}` })
  ).toBeNull();
});

it('folds a long list of affected steps and shows the rest on request', async () => {
  let document = addPrimitiveFeature(
    createProjectDocument('Long', toUserId('user_test')),
    {
      name: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 20, depth: 8 }
    }
  );
  const body = document.bodyOrder[0]!;
  for (let edge = 1; edge <= 8; edge += 1)
    document = filletEdges(document, {
      name: `Round ${edge}`,
      targetBodyId: body,
      edgeHashes: [edge],
      size: 1
    }).document;
  render(
    <FeatureHistoryPanel
      document={document}
      selectedId={listFeaturesInOrder(document)[0]!.id}
      failure={null}
      onSelect={vi.fn()}
      onDismissFailure={vi.fn()}
    />
  );
  expect(screen.getByText('Affects 8 later features')).toBeVisible();
  const inspect = () => screen.getAllByRole('button', { name: /^Inspect / });
  expect(inspect()).toHaveLength(5);
  await userEvent.setup().click(screen.getByRole('button', { name: '3 more' }));
  expect(inspect()).toHaveLength(8);
  expect(screen.queryByRole('button', { name: /more$/ })).toBeNull();
  // The button went; its focus is on the first row it showed.
  await vi.waitFor(() => expect(inspect()[5]).toHaveFocus());
});
