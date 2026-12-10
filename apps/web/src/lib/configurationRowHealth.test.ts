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
  createForegroundWork,
  workerOutage,
  workerQueuedOutage,
  type ForegroundWork
} from './backgroundWork';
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
  WORKER_DOWN,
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
  it('takes every row but the active one, those something shows first, each in table order', () => {
    const document = pinned(plate(), 'wide');
    expect(configurationRowsToValidate(document)).toEqual(['wide', 'large']);
    expect(configurationRowsToValidate(document, 'large')).toEqual([
      'large',
      'wide'
    ]);
    expect(configurationRowsToValidate(document, 'small')).toEqual([
      'wide',
      'large'
    ]);
    expect(configurationRowsToValidate(null)).toEqual([]);
  });

  it('takes a row nothing shows, so a value it cannot take is found', () => {
    // Before: neither row pinned nor named, so neither was ever checked.
    expect(configurationRowsToValidate(plate())).toEqual(['large', 'wide']);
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
    expect(configurationRowsToValidate(document)).toEqual(['large', 'wide']);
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
      contentKey: 'k'
    };
    expect(rowHealthFromDisplay(base, 'large')).toEqual({ kind: 'checking' });
    // A row the worker could not take (its error alone) is not failed.
    const crashed = {
      ...base,
      errors: new Map([['large', 'Geometry worker crashed.']])
    };
    expect(rowHealthFromDisplay(crashed, 'large')).toEqual({
      kind: 'checking'
    });
    expect(
      rowHealthFromDisplay(
        {
          ...base,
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
      workerDowns: 0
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
  function harness(
    debounceMs = 100,
    cacheLimit = 400,
    foreground?: ForegroundWork
  ) {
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
      cacheLimit,
      ...(foreground ? { foreground } : {})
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
    const a = model('a');
    const b = model('b');
    scheduler.schedule(a, ['large'], true);
    await vi.advanceTimersByTimeAsync(60);
    scheduler.schedule(b, ['large'], true);
    await vi.advanceTimersByTimeAsync(60);
    // Each edit restarts the wait: nothing yet.
    expect(calls).toHaveLength(0);
    expect(contentKeyOf).not.toHaveBeenCalled();
    expect(scheduler.health(b, 'large')).toEqual({ kind: 'checking' });
    await vi.advanceTimersByTimeAsync(40);
    expect(calls.map((call) => [call.rowId, call.key])).toEqual([
      ['large', 'b']
    ]);
    expect(contentKeyOf).toHaveBeenCalledTimes(1);
  });

  it('builds one row at a time, in order, and caches each by content and row', async () => {
    const { scheduler, calls, settle, onChange } = harness();
    const a = model('a');
    scheduler.schedule(a, ['large', 'wide'], true);
    await vi.advanceTimersByTimeAsync(100);
    expect(calls.map((call) => call.rowId)).toEqual(['large']);
    await settle('large', { kind: 'ok' });
    expect(calls.map((call) => call.rowId)).toEqual(['large', 'wide']);
    expect(scheduler.health(a, 'large')).toEqual({ kind: 'ok' });
    expect(scheduler.health(a, 'wide')).toEqual({ kind: 'checking' });
    await settle('wide', {
      kind: 'failed',
      failure: { stage: 'build', reason: 'no' }
    });
    expect(scheduler.health(a, 'wide').kind).toBe('failed');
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
    const undone = model('a');
    scheduler.schedule(undone, ['large'], true);
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toHaveLength(2);
    expect(scheduler.health(undone, 'large')).toEqual({ kind: 'ok' });
    // The same model object again is not even a new request.
    const same = model('c');
    scheduler.schedule(same, ['large'], true);
    await vi.advanceTimersByTimeAsync(100);
    await settle('large', { kind: 'ok' });
    scheduler.schedule(same, ['large'], true);
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toHaveLength(3);
  });

  it('never gives an edited model the answer of the content before it', async () => {
    const { scheduler, settle } = harness();
    const before = model('a');
    scheduler.schedule(before, ['large'], true);
    await vi.advanceTimersByTimeAsync(100);
    await settle('large', { kind: 'ok' });
    expect(scheduler.health(before, 'large')).toEqual({ kind: 'ok' });
    // A cell edit leaves Large's sketch unsolvable. Through its rebuild
    // and the quiet spell after it, Large is being checked, not OK.
    const edited = model('b');
    scheduler.schedule(edited, ['large'], false);
    expect(scheduler.health(edited, 'large')).toEqual({ kind: 'checking' });
    scheduler.schedule(edited, ['large'], true);
    await vi.advanceTimersByTimeAsync(50);
    expect(scheduler.health(edited, 'large')).toEqual({ kind: 'checking' });
    await vi.advanceTimersByTimeAsync(50);
    expect(scheduler.health(edited, 'large')).toEqual({ kind: 'checking' });
    const failed: ConfigurationRowHealth = {
      kind: 'failed',
      failure: { stage: 'solve', reason: 'Boss is Over-constrained.' }
    };
    await settle('large', failed);
    expect(scheduler.health(edited, 'large')).toEqual(failed);
    // The earlier model's answer stays its own.
    expect(scheduler.health(before, 'large')).toEqual({ kind: 'ok' });
  });

  it('answers a model of content already checked only once its content is read', async () => {
    const { scheduler, calls, settle } = harness();
    scheduler.schedule(model('a'), ['large'], true);
    await vi.advanceTimersByTimeAsync(100);
    await settle('large', { kind: 'ok' });
    // A part moved: a new model of the same content.
    const moved = model('a');
    scheduler.schedule(moved, ['large'], true);
    expect(scheduler.health(moved, 'large')).toEqual({ kind: 'checking' });
    await vi.advanceTimersByTimeAsync(100);
    expect(scheduler.health(moved, 'large')).toEqual({ kind: 'ok' });
    expect(calls).toHaveLength(1);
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
    expect(scheduler.health(document, 'large')).toEqual({ kind: 'ok' });
  });

  it('gives way to the user’s own solve at once, and starts nothing until it settles', async () => {
    const foreground = createForegroundWork();
    const { scheduler, calls, settle } = harness(100, 400, foreground.work);
    const detach = scheduler.attach();
    const document = model('a');
    scheduler.schedule(document, ['large', 'wide'], true);
    await vi.advanceTimersByTimeAsync(100);
    expect(calls.map((call) => call.rowId)).toEqual(['large']);
    // The user picks another row: its solve starts, and the row being
    // checked is cancelled before that solve reaches the worker.
    const end = foreground.begin();
    expect(calls[0]!.signal.aborted).toBe(true);
    expect(scheduler.busy).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toHaveLength(1);
    // A quiet spell after the last of the user's solves, the check goes on.
    end();
    await vi.advanceTimersByTimeAsync(50);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(50);
    expect(calls.map((call) => call.rowId)).toEqual(['large', 'large']);
    await settle('large', { kind: 'ok' });
    expect(calls.map((call) => call.rowId)).toEqual(['large', 'large', 'wide']);
    const again = foreground.begin();
    expect(calls[2]!.signal.aborted).toBe(true);
    detach();
    again();
    await vi.advanceTimersByTimeAsync(500);
    // No longer following it: the check waits for the next request.
    expect(calls).toHaveLength(3);
    expect(scheduler.health(document, 'large')).toEqual({ kind: 'ok' });
  });

  it('starts no row while one of the user’s solves is under way', async () => {
    const foreground = createForegroundWork();
    const { scheduler, calls } = harness(100, 400, foreground.work);
    scheduler.attach();
    const end = foreground.begin();
    scheduler.schedule(model('a'), ['large'], true);
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toHaveLength(0);
    end();
    await vi.advanceTimersByTimeAsync(100);
    expect(calls.map((call) => call.rowId)).toEqual(['large']);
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
      .mockRejectedValueOnce(workerOutage('Geometry worker crashed.'))
      .mockResolvedValue({ kind: 'ok' });
    const scheduler = new RowValidationScheduler({
      evaluate,
      contentKeyOf: (document) => document.name,
      onChange: () => {},
      debounceMs: 10
    });
    const first = model('a');
    scheduler.schedule(first, ['large'], true);
    await vi.advanceTimersByTimeAsync(10);
    // Never failed: the worker said nothing of the row.
    expect(scheduler.health(first, 'large')).toEqual({ kind: 'checking' });
    const next = model('a');
    scheduler.schedule(next, ['large'], true);
    await vi.advanceTimersByTimeAsync(10);
    expect(evaluate).toHaveBeenCalledTimes(2);
    expect(scheduler.health(next, 'large')).toEqual({ kind: 'ok' });
  });

  it('never builds a row that took the worker down again for the same content (P1)', async () => {
    // Before: the row's build crashed the worker, the restarted worker
    // built the model, the restart budget reset, and the check built the
    // same row again: a restart loop that never ended.
    const evaluate = vi
      .fn<EvaluateRowHealth>()
      .mockImplementation(async (_document, rowId) => {
        if (rowId === 'large')
          throw workerOutage('Geometry worker crashed.', true);
        return { kind: 'ok' };
      });
    const scheduler = new RowValidationScheduler({
      evaluate,
      contentKeyOf: (document) => document.name,
      onChange: () => {},
      debounceMs: 10
    });
    const document = model('a');
    scheduler.schedule(document, ['large', 'wide'], true);
    await vi.advanceTimersByTimeAsync(10);
    const crashed = scheduler.health(document, 'large');
    // Said, and never as the row's failure.
    expect(crashed.kind).toBe('unchecked');
    expect(crashed).toEqual(WORKER_DOWN);
    expect(describeRowHealth(document, 'Large', crashed)).toBe(
      "Large couldn't be checked — the geometry worker stopped while building it. It is checked again after the next change to the model."
    );
    expect(scheduler.health(document, 'wide')).toEqual({ kind: 'ok' });
    // The worker restarts and the model is built again, more than once.
    for (let restart = 0; restart < 3; restart += 1) {
      scheduler.schedule(document, ['large', 'wide'], false);
      scheduler.schedule(document, ['large', 'wide'], true);
      await vi.advanceTimersByTimeAsync(10);
    }
    expect(
      evaluate.mock.calls.filter((call) => call[1] === 'large')
    ).toHaveLength(1);
    // Other content is checked again, once.
    const edited = model('b');
    scheduler.schedule(edited, ['large', 'wide'], true);
    await vi.advanceTimersByTimeAsync(10);
    expect(
      evaluate.mock.calls.filter((call) => call[1] === 'large')
    ).toHaveLength(2);
  });

  it('builds a row the worker went down ahead of again once it is back, not left unchecked (#2550)', async () => {
    // Before: a foreground export crashed the worker while this row's build
    // waited behind it, and the row was cached "couldn't be checked" for its
    // content, through the restart, until the model changed.
    const evaluate = vi
      .fn<EvaluateRowHealth>()
      .mockRejectedValueOnce(workerQueuedOutage('Geometry worker crashed.'))
      .mockResolvedValue({ kind: 'ok' });
    const scheduler = new RowValidationScheduler({
      evaluate,
      contentKeyOf: (document) => document.name,
      onChange: () => {},
      debounceMs: 10
    });
    const document = model('a');
    scheduler.schedule(document, ['large'], true);
    await vi.advanceTimersByTimeAsync(10);
    // Owed, not unchecked: the row never ran.
    expect(scheduler.health(document, 'large')).toEqual({ kind: 'checking' });
    // The worker restarts and builds the same model again.
    scheduler.schedule(document, ['large'], false);
    scheduler.schedule(document, ['large'], true);
    await vi.advanceTimersByTimeAsync(10);
    expect(evaluate).toHaveBeenCalledTimes(2);
    expect(scheduler.health(document, 'large')).toEqual({ kind: 'ok' });
  });

  it('still holds a row the worker went down during while it was running (#2550)', async () => {
    const evaluate = vi
      .fn<EvaluateRowHealth>()
      .mockRejectedValue(workerOutage('Geometry worker crashed.', true));
    const scheduler = new RowValidationScheduler({
      evaluate,
      contentKeyOf: (document) => document.name,
      onChange: () => {},
      debounceMs: 10
    });
    const document = model('a');
    scheduler.schedule(document, ['large'], true);
    await vi.advanceTimersByTimeAsync(10);
    expect(scheduler.health(document, 'large')).toEqual(WORKER_DOWN);
    scheduler.schedule(document, ['large'], false);
    scheduler.schedule(document, ['large'], true);
    await vi.advanceTimersByTimeAsync(10);
    expect(evaluate).toHaveBeenCalledTimes(1);
  });

  it('holds a row the worker keeps going down ahead of after one more try, so a wrong hint cannot loop (#2550)', async () => {
    // The queued hint is only a hint: a build that crashed the worker
    // before its first word arrived looks queued too.
    const evaluate = vi
      .fn<EvaluateRowHealth>()
      .mockRejectedValue(workerQueuedOutage('Geometry worker crashed.'));
    const scheduler = new RowValidationScheduler({
      evaluate,
      contentKeyOf: (document) => document.name,
      onChange: () => {},
      debounceMs: 10
    });
    const document = model('a');
    scheduler.schedule(document, ['large'], true);
    await vi.advanceTimersByTimeAsync(10);
    for (let restart = 0; restart < 3; restart += 1) {
      scheduler.schedule(document, ['large'], false);
      scheduler.schedule(document, ['large'], true);
      await vi.advanceTimersByTimeAsync(10);
    }
    expect(evaluate).toHaveBeenCalledTimes(2);
    expect(scheduler.health(document, 'large')).toEqual(WORKER_DOWN);
  });

  it('holds a row queued behind a started job only after four such outages, so neither an export nor a wrong hint can hold or loop it (#2550)', async () => {
    // A user's export that crashes the worker, tried again after each
    // restart, while this row's check waits behind it every time. The hint
    // can still be wrong (the worker's error handled before its last
    // messages), so the row's tries stay bounded.
    const evaluate = vi
      .fn<EvaluateRowHealth>()
      .mockRejectedValue(workerQueuedOutage('Geometry worker crashed.', true));
    const scheduler = new RowValidationScheduler({
      evaluate,
      contentKeyOf: (document) => document.name,
      onChange: () => {},
      debounceMs: 10
    });
    const document = model('a');
    scheduler.schedule(document, ['large'], true);
    await vi.advanceTimersByTimeAsync(10);
    for (let restart = 0; restart < 5; restart += 1) {
      if (restart < 3)
        expect(scheduler.health(document, 'large')).toEqual({
          kind: 'checking'
        });
      scheduler.schedule(document, ['large'], false);
      scheduler.schedule(document, ['large'], true);
      await vi.advanceTimersByTimeAsync(10);
    }
    // Two crashes of someone else's job (the review's case) leave it owed.
    expect(evaluate).toHaveBeenCalledTimes(4);
    expect(scheduler.health(document, 'large')).toEqual(WORKER_DOWN);
  });

  it('checks a row again after two outages behind a started job (#2550)', async () => {
    const evaluate = vi
      .fn<EvaluateRowHealth>()
      .mockRejectedValueOnce(
        workerQueuedOutage('Geometry worker crashed.', true)
      )
      .mockRejectedValueOnce(
        workerQueuedOutage('Geometry worker crashed.', true)
      )
      .mockResolvedValue({ kind: 'ok' });
    const scheduler = new RowValidationScheduler({
      evaluate,
      contentKeyOf: (document) => document.name,
      onChange: () => {},
      debounceMs: 10
    });
    const document = model('a');
    scheduler.schedule(document, ['large'], true);
    await vi.advanceTimersByTimeAsync(10);
    for (let restart = 0; restart < 2; restart += 1) {
      scheduler.schedule(document, ['large'], false);
      scheduler.schedule(document, ['large'], true);
      await vi.advanceTimersByTimeAsync(10);
    }
    expect(evaluate).toHaveBeenCalledTimes(3);
    expect(scheduler.health(document, 'large')).toEqual({ kind: 'ok' });
  });

  it('builds a row that waited on a font again once fonts land, and keeps a final answer', async () => {
    const waiting: ConfigurationRowHealth = {
      kind: 'stand-in',
      waiting: true,
      features: []
    };
    const evaluate = vi
      .fn<EvaluateRowHealth>()
      .mockResolvedValueOnce(waiting)
      .mockResolvedValue({ kind: 'ok' });
    const scheduler = new RowValidationScheduler({
      evaluate,
      contentKeyOf: (document) => document.name,
      onChange: () => {},
      debounceMs: 10
    });
    const document = model('a');
    scheduler.schedule(document, ['large'], true, '0');
    await vi.advanceTimersByTimeAsync(10);
    // Shown as it builds for now, but not the row's verdict.
    expect(scheduler.health(document, 'large')).toEqual(waiting);
    // The same request again changes nothing.
    scheduler.schedule(document, ['large'], true, '0');
    await vi.advanceTimersByTimeAsync(10);
    expect(evaluate).toHaveBeenCalledTimes(1);
    // The font lands: the row is built again, with the model unchanged.
    scheduler.schedule(document, ['large'], true, '1');
    await vi.advanceTimersByTimeAsync(10);
    expect(evaluate).toHaveBeenCalledTimes(2);
    expect(scheduler.health(document, 'large')).toEqual({ kind: 'ok' });
    // Another font landing builds nothing whose answer is final.
    scheduler.schedule(document, ['large'], true, '2');
    await vi.advanceTimersByTimeAsync(10);
    expect(evaluate).toHaveBeenCalledTimes(2);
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

  it('stops the row under way when it is no longer to be checked', async () => {
    const { scheduler, settle, calls } = harness();
    const document = model('a');
    scheduler.schedule(document, ['large'], true);
    await vi.advanceTimersByTimeAsync(100);
    scheduler.schedule(document, [], true);
    await vi.advanceTimersByTimeAsync(100);
    expect(calls[0]!.signal.aborted).toBe(true);
    await settle('large', { kind: 'ok' });
    expect(scheduler.health(document, 'large')).toEqual({ kind: 'checking' });
    scheduler.schedule(null, [], true);
    expect(scheduler.busy).toBe(false);
  });
});
