import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addAssemblyComponents,
  addConfigurationColumn,
  addConfigurationRow,
  addPrimitiveFeature,
  createConfigurations,
  createProjectDocument,
  listNodesByKind,
  listParameters,
  setConfigurationCell,
  setParameter,
  updateAssemblyComponent,
  type ConfigurationRowBuild
} from '@openzcad/document-core';
import {
  toUserId,
  type FeatureId,
  type FeatureNode,
  type FeatureWarning,
  type ProjectDocument
} from '@openzcad/shared';
import {
  rowHealthFromBuild,
  rowHealthFromDisplay,
  type ConfigurationRowHealth,
  type EvaluateRowHealth
} from './configurationRowHealth';
import {
  describeRowHealth as describeWith,
  rowHealthTarget as targetWith,
  rowHealthViews
} from './configurationRowHealthWords';
import {
  RowValidationScheduler,
  configurationRowsToValidate
} from './rowValidation';

const featuresOf = (document: ProjectDocument) =>
  listNodesByKind(document, 'feature');
const describeRowHealth = (
  document: ProjectDocument,
  rowName: string,
  health: ConfigurationRowHealth
) => describeWith(featuresOf(document), rowName, health);
const rowHealthTarget = (
  document: ProjectDocument,
  health: ConfigurationRowHealth
) => targetWith(featuresOf(document), health);

/** A plate whose width each of three rows sets: Small (active), Large, Wide. */
function plate(): ProjectDocument {
  let document = createProjectDocument('Plate', toUserId('user_health'));
  document = setParameter(document, { name: 'width', expression: '20' });
  document = addPrimitiveFeature(document, {
    name: 'Plate',
    bodyName: 'Plate',
    primitiveKind: 'box',
    dimensions: { width: 'width', height: 10, depth: 4 }
  });
  const width = listParameters(document)[0]!.parameterId;
  document = createConfigurations(document, { rowId: 'small', name: 'Small' });
  document = addConfigurationColumn(document, {
    column: { kind: 'parameter', parameterId: width }
  });
  for (const [rowId, name, value] of [
    ['large', 'Large', '45'],
    ['wide', 'Wide', '60']
  ] as const) {
    document = addConfigurationRow(document, { rowId, name });
    document = setConfigurationCell(document, {
      rowId,
      column: { kind: 'parameter', parameterId: width },
      value
    });
  }
  return document;
}

function pinned(document: ProjectDocument, rowId: string) {
  const body = document.bodyOrder[0]!;
  const withPart = addAssemblyComponents(document, {
    components: [
      { componentId: 'part', name: 'Plate part', bodyId: body, grounded: true }
    ]
  });
  return updateAssemblyComponent(withPart, {
    componentId: 'part',
    configurationId: rowId
  });
}

function plateFeatureId(document: ProjectDocument): FeatureId {
  return Object.values(document.nodes).find(
    (node): node is FeatureNode =>
      node.kind === 'feature' && node.name === 'Plate'
  )!.featureId;
}

const warning = (
  featureId: FeatureId,
  kind: FeatureWarning['kind'],
  message = 'Fillet radius is larger than the edge allows.'
): FeatureWarning => ({ featureId, featureName: 'Fillet 1', message, kind });

describe('which configuration rows are checked in the background', () => {
  it('takes each pinned row and the row View shows, never the active one, in table order', () => {
    const document = pinned(plate(), 'wide');
    expect(configurationRowsToValidate(document)).toEqual(['wide']);
    expect(configurationRowsToValidate(document, 'large')).toEqual([
      'large',
      'wide'
    ]);
    expect(configurationRowsToValidate(document, 'small')).toEqual(['wide']);
    // Nothing named: nothing built.
    expect(configurationRowsToValidate(plate())).toEqual([]);
    expect(configurationRowsToValidate(null)).toEqual([]);
  });

  it('takes the row a drawing view names', () => {
    const base = plate();
    const document: ProjectDocument = {
      ...base,
      drawings: {
        sheets: [
          {
            views: [{ viewId: 'v1', configurationId: 'large' }]
          }
        ]
      } as unknown as ProjectDocument['drawings']
    };
    expect(configurationRowsToValidate(document)).toEqual(['large']);
  });
});

describe('a row build’s health', () => {
  const document = plate();
  const row = document;

  it('is OK when the row built clean', () => {
    const built: ConfigurationRowBuild<{ featureWarnings?: FeatureWarning[] }> =
      { kind: 'built', row, built: { featureWarnings: [] } };
    expect(rowHealthFromBuild(built)).toEqual({ kind: 'ok' });
  });

  it('is a stand-in naming each failed or refused feature once, not advisories', () => {
    const id = plateFeatureId(document);
    const health = rowHealthFromBuild({
      kind: 'stand-in',
      row,
      built: {
        featureWarnings: [
          warning(id, 'build-failed'),
          warning(id, 'refusal', 'A second warning of the same feature.'),
          warning('f_other' as FeatureId, 'advisory')
        ]
      },
      waiting: false
    });
    expect(health).toEqual({
      kind: 'stand-in',
      waiting: false,
      features: [
        {
          featureId: id,
          name: 'Fillet 1',
          message: 'Fillet radius is larger than the edge allows.'
        }
      ]
    });
    // The feature's current name leads, and it is where the table goes.
    expect(describeRowHealth(document, 'Large', health)).toBe(
      "Large: Plate doesn't build in this configuration — fillet radius is larger than the edge allows."
    );
    expect(rowHealthTarget(document, health)).toEqual({
      kind: 'feature',
      featureId: id,
      name: 'Plate'
    });
  });

  it('is failed with the stage, the reason and the sketch a solve names', () => {
    const error = Object.assign(new Error('Boss is Constraints conflict.'), {
      sketchId: 'sk_boss',
      status: 'Constraints conflict'
    });
    const health = rowHealthFromBuild({
      kind: 'failed',
      rowId: 'large',
      stage: 'solve',
      reason: error.message,
      error
    });
    expect(health).toEqual({
      kind: 'failed',
      failure: {
        stage: 'solve',
        reason: 'Boss is Constraints conflict.',
        sketchId: 'sk_boss',
        status: 'Constraints conflict'
      }
    });
  });

  it('words each failed stage plainly, led by the row', () => {
    const failed = (
      failure: Extract<ConfigurationRowHealth, { kind: 'failed' }>['failure']
    ): ConfigurationRowHealth => ({ kind: 'failed', failure });
    expect(
      describeRowHealth(
        document,
        'Large',
        failed({
          stage: 'apply',
          reason:
            'Configuration "Large": Parameter "width": Expression did not evaluate to a finite number.'
        })
      )
    ).toBe(
      'Large: its values can\'t be applied — Parameter "width": Expression did not evaluate to a finite number.'
    );
    expect(
      describeRowHealth(
        document,
        'Large',
        failed({ stage: 'build', reason: 'The kernel refused the solid' })
      )
    ).toBe("Large: the model can't be built — the kernel refused the solid.");
    // A sketch that no longer exists is still named by the solve's words.
    expect(
      describeRowHealth(
        document,
        'Large',
        failed({
          stage: 'solve',
          reason: 'Boss is Over-constrained.',
          sketchId: 'sk_gone',
          status: 'Over-constrained'
        })
      )
    ).toBe("Large: sketch Boss can't be solved — over-constrained.");
    expect(describeRowHealth(document, 'Large', { kind: 'ok' })).toBe(
      'Large builds.'
    );
  });

  it('reads Assemble’s own row build for the model as it stands', () => {
    const base = {
      builds: new Map(),
      errors: new Map<string, string>(),
      contentKey: 'k'
    };
    expect(rowHealthFromDisplay(base, 'large')).toEqual({ kind: 'checking' });
    expect(
      rowHealthFromDisplay(
        {
          ...base,
          errors: new Map([['large', 'Boss is Over-constrained.']]),
          failures: new Map([
            [
              'large',
              {
                stage: 'solve' as const,
                reason: 'Boss is Over-constrained.',
                sketchId: 's'
              }
            ]
          ])
        },
        'large'
      )
    ).toEqual({
      kind: 'failed',
      failure: {
        stage: 'solve',
        reason: 'Boss is Over-constrained.',
        sketchId: 's'
      }
    });
    const entry = (contentKey: string, standIn: boolean) => ({
      document,
      contentKey,
      standIn,
      waiting: false,
      retry: '',
      epoch: 0,
      recoveries: 0
    });
    expect(
      rowHealthFromDisplay(
        { ...base, builds: new Map([['large', entry('k', false)]]) },
        'large'
      )
    ).toEqual({ kind: 'ok' });
    // The last good build of an older model is not this one's health.
    expect(
      rowHealthFromDisplay(
        { ...base, builds: new Map([['large', entry('old', false)]]) },
        'large'
      )
    ).toEqual({ kind: 'checking' });
    expect(
      rowHealthFromDisplay(
        { ...base, builds: new Map([['large', entry('k', true)]]) },
        'large'
      )
    ).toEqual({ kind: 'stand-in', waiting: false, features: [] });
  });

  it('gives the table a label, words and a target for each row it has', () => {
    const views = rowHealthViews(
      document.configurations!.rows,
      featuresOf(document),
      new Map<string, ConfigurationRowHealth>([
        ['large', { kind: 'ok' }],
        ['wide', { kind: 'unchecked' }]
      ])
    );
    expect(views.get('large')).toMatchObject({
      label: 'OK',
      message: 'Large builds.',
      target: null
    });
    expect(views.get('wide')?.label).toBe('Not checked');
    expect(views.has('small')).toBe(false);
  });
});

describe('the background row check', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** A scheduler whose builds wait for the test to finish them. */
  function harness(debounceMs = 100, cacheLimit = 400) {
    const calls: { rowId: string; signal: AbortSignal; key: string }[] = [];
    const finish = new Map<string, (health: ConfigurationRowHealth) => void>();
    const evaluate: EvaluateRowHealth = (document, rowId, signal) =>
      new Promise((resolve, reject) => {
        calls.push({ rowId, signal, key: document.name });
        signal.addEventListener('abort', () =>
          reject(Object.assign(new Error('cancelled'), { name: 'AbortError' }))
        );
        finish.set(rowId, resolve);
      });
    const onChange = vi.fn();
    const contentKeyOf = vi.fn((document: ProjectDocument) => document.name);
    const scheduler = new RowValidationScheduler({
      evaluate,
      contentKeyOf,
      onChange,
      debounceMs,
      cacheLimit
    });
    const settle = async (rowId: string, health: ConfigurationRowHealth) => {
      finish.get(rowId)!(health);
      await vi.advanceTimersByTimeAsync(0);
    };
    return { scheduler, calls, onChange, contentKeyOf, settle };
  }
  const model = (name: string) => ({ ...plate(), name });

  it('waits for the model to stay unchanged before building, and hashes it once then', async () => {
    const { scheduler, calls, contentKeyOf } = harness();
    scheduler.schedule(model('a'), ['large'], true);
    await vi.advanceTimersByTimeAsync(60);
    scheduler.schedule(model('b'), ['large'], true);
    await vi.advanceTimersByTimeAsync(60);
    // Each edit restarts the wait: nothing yet.
    expect(calls).toHaveLength(0);
    expect(contentKeyOf).not.toHaveBeenCalled();
    expect(scheduler.health('large')).toEqual({ kind: 'checking' });
    await vi.advanceTimersByTimeAsync(40);
    expect(calls.map((call) => [call.rowId, call.key])).toEqual([
      ['large', 'b']
    ]);
    expect(contentKeyOf).toHaveBeenCalledTimes(1);
  });

  it('builds one row at a time, in order, and caches each by content and row', async () => {
    const { scheduler, calls, settle, onChange } = harness();
    scheduler.schedule(model('a'), ['large', 'wide'], true);
    await vi.advanceTimersByTimeAsync(100);
    expect(calls.map((call) => call.rowId)).toEqual(['large']);
    await settle('large', { kind: 'ok' });
    expect(calls.map((call) => call.rowId)).toEqual(['large', 'wide']);
    expect(scheduler.health('large')).toEqual({ kind: 'ok' });
    expect(scheduler.health('wide')).toEqual({ kind: 'checking' });
    await settle('wide', {
      kind: 'failed',
      failure: { stage: 'build', reason: 'no' }
    });
    expect(scheduler.health('wide').kind).toBe('failed');
    expect(onChange).toHaveBeenCalled();
    expect(scheduler.busy).toBe(false);
  });

  it('builds nothing again for content it already checked', async () => {
    const { scheduler, calls, settle } = harness();
    scheduler.schedule(model('a'), ['large'], true);
    await vi.advanceTimersByTimeAsync(100);
    await settle('large', { kind: 'ok' });
    // Another edit, then an undo back to the same content.
    scheduler.schedule(model('b'), ['large'], true);
    await vi.advanceTimersByTimeAsync(100);
    await settle('large', { kind: 'ok' });
    expect(calls).toHaveLength(2);
    scheduler.schedule(model('a'), ['large'], true);
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toHaveLength(2);
    expect(scheduler.health('large')).toEqual({ kind: 'ok' });
    // The same model object again is not even a new request.
    const same = model('c');
    scheduler.schedule(same, ['large'], true);
    await vi.advanceTimersByTimeAsync(100);
    await settle('large', { kind: 'ok' });
    scheduler.schedule(same, ['large'], true);
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toHaveLength(3);
  });

  it('cancels the row under way when the model is being built, and builds it again after', async () => {
    const { scheduler, calls, settle } = harness();
    const document = model('a');
    scheduler.schedule(document, ['large'], true);
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toHaveLength(1);
    // An edit's own rebuild starts: the row build gives way at once.
    scheduler.schedule(document, ['large'], false);
    expect(calls[0]!.signal.aborted).toBe(true);
    expect(scheduler.busy).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toHaveLength(1);
    scheduler.schedule(document, ['large'], true);
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.signal.aborted).toBe(false);
    await settle('large', { kind: 'ok' });
    expect(scheduler.health('large')).toEqual({ kind: 'ok' });
  });

  it('cancels a build of content an edit has replaced once the edit settles', async () => {
    const { scheduler, calls } = harness();
    scheduler.schedule(model('a'), ['large'], true);
    await vi.advanceTimersByTimeAsync(100);
    scheduler.schedule(model('b'), ['large'], true);
    // Still a's build until b settles: a presentation edit keeps it.
    expect(calls[0]!.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(calls[0]!.signal.aborted).toBe(true);
    expect(calls.map((call) => call.key)).toEqual(['a', 'b']);
  });

  it('keeps a build whose content an edit left alone', async () => {
    const { scheduler, calls } = harness();
    scheduler.schedule(model('a'), ['large'], true);
    await vi.advanceTimersByTimeAsync(100);
    // A new object of the same content (a part moved in Assemble).
    scheduler.schedule(model('a'), ['large'], true);
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.signal.aborted).toBe(false);
  });

  it('does not cache a build the worker could not take, and tries it with the next change', async () => {
    const evaluate = vi
      .fn<EvaluateRowHealth>()
      .mockRejectedValueOnce(new Error('Geometry worker unavailable.'))
      .mockResolvedValue({ kind: 'ok' });
    const scheduler = new RowValidationScheduler({
      evaluate,
      contentKeyOf: (document) => document.name,
      onChange: () => {},
      debounceMs: 10
    });
    scheduler.schedule(model('a'), ['large'], true);
    await vi.advanceTimersByTimeAsync(10);
    expect(scheduler.health('large')).toEqual({ kind: 'checking' });
    scheduler.schedule(model('a'), ['large'], true);
    await vi.advanceTimersByTimeAsync(10);
    expect(evaluate).toHaveBeenCalledTimes(2);
    expect(scheduler.health('large')).toEqual({ kind: 'ok' });
  });

  it('keeps at most its cache limit, dropping the oldest', async () => {
    const evaluate = vi.fn<EvaluateRowHealth>().mockResolvedValue({
      kind: 'ok'
    });
    const scheduler = new RowValidationScheduler({
      evaluate,
      contentKeyOf: (document) => document.name,
      onChange: () => {},
      debounceMs: 10,
      cacheLimit: 2
    });
    for (const name of ['a', 'b', 'c']) {
      scheduler.schedule(model(name), ['large'], true);
      await vi.advanceTimersByTimeAsync(10);
    }
    expect(evaluate).toHaveBeenCalledTimes(3);
    // b and c are kept; a is built again.
    scheduler.schedule(model('b'), ['large'], true);
    await vi.advanceTimersByTimeAsync(10);
    expect(evaluate).toHaveBeenCalledTimes(3);
    scheduler.schedule(model('a'), ['large'], true);
    await vi.advanceTimersByTimeAsync(10);
    expect(evaluate).toHaveBeenCalledTimes(4);
  });

  it('forgets its answers when no row is to be checked', async () => {
    const { scheduler, settle, calls } = harness();
    scheduler.schedule(model('a'), ['large'], true);
    await vi.advanceTimersByTimeAsync(100);
    scheduler.schedule(model('a'), [], true);
    expect(calls[0]!.signal.aborted).toBe(true);
    await settle('large', { kind: 'ok' });
    expect(scheduler.health('large')).toEqual({ kind: 'checking' });
  });
});
