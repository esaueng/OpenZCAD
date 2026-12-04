import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { cpus, release } from 'node:os';
import type { Locator, Page } from '@playwright/test';
import { join, resolve } from 'node:path';
import { expect, test, stubApi } from './openzcad-fixtures';
import {
  addPrimitiveFeature,
  configureParameterToggle,
  createProjectDocument,
  setParameter,
  transformBody
} from '@openzcad/document-core';
import { toUserId, type StandardPartThread } from '@openzcad/shared';
import { hostSnapshot, perfBrowserArgs } from '../../scripts/perf-host.mjs';
import { addFastenerGrid } from '../support/fastener-grid';

type EditSample = {
  inputToWorkerRequestMs: number;
  requestToWorkerResponseMs: number;
  workerResponseToBodiesMs: number;
  bodyInstallationMs: number;
  bodiesToNextFrameMs: number;
  inputToFrameMs: number;
  inputToAnalysisReadyMs: number;
  warningCount: number | null;
  [key: string]: string | number | boolean | null;
};

// End-to-end observation only; keep out of normal CI because timing varies by
// browser, machine load, WebGL backend, and driver.
test.skip(
  process.env.OZ_PERF !== '1',
  'CAD edit performance probe; set OZ_PERF=1 to run it.'
);
// OZ_PERF_ANGLE=vulkan (or gl) renders on the GPU; unset keeps SwiftShader.
test.use({ launchOptions: { args: perfBrowserArgs() } });

test.afterEach(async ({ page }) => {
  if (!['failed', 'timedOut'].includes(test.info().status ?? '')) return;
  const diagnostic = await page.evaluate(() => {
    const probe = (
      window as typeof window & {
        __cadPerfProbe?: {
          records: Array<{ canonicalInput: string }>;
          actions: unknown[];
          states: unknown[];
          longTasks: unknown[];
        };
      }
    ).__cadPerfProbe;
    return {
      actions: probe?.actions,
      requests: probe?.records
        .slice(-5)
        .map(({ canonicalInput, ...record }) => ({
          ...record,
          canonicalInputBytes: canonicalInput.length
        })),
      states: probe?.states.slice(-10),
      longTasks: probe?.longTasks.slice(-10),
      bodies: performance
        .getEntriesByName('oz:viewer.bodies', 'measure')
        .slice(-5)
        .map(({ startTime, duration }) => ({ startTime, duration })),
      frames: performance
        .getEntriesByName('oz:viewer.frame', 'mark')
        .slice(-5)
        .map(({ startTime }) => startTime)
    };
  });
  await test.info().attach('cad-edit-stall.json', {
    body: JSON.stringify(diagnostic),
    contentType: 'application/json'
  });
  console.log('[cad edit stall]', JSON.stringify(diagnostic));
});

test('measures an applied edit through worker response and viewport frame', async ({
  page,
  browser
}) => {
  // A fastener project takes longer to set up, and reloads once more.
  test.setTimeout(
    process.env.CAD_PERF_BROWSER_FASTENERS ||
      process.env.CAD_PERF_BROWSER_RELOAD
      ? 900_000
      : 300_000
  );
  const hostBefore = hostSnapshot();
  const provenance = kernelProvenance();
  const runtimeErrors: string[] = [];
  page.on('pageerror', (error) => runtimeErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') runtimeErrors.push(message.text());
  });

  await stubApi(page);
  const history = Math.max(
    1,
    Number(process.env.CAD_PERF_BROWSER_HISTORY ?? 1)
  );
  const isolateSource = process.env.CAD_PERF_BROWSER_ISOLATE === '1';
  const editMode = process.env.CAD_PERF_BROWSER_EDIT_MODE ?? 'unique';
  // M17: a project of a box and then N M6 socket screws
  // (`test/support/fastener-grid.ts`), drawn with simplified (the tool's
  // default) or modeled threads; the box is the one edited.
  const fasteners = Math.max(
    0,
    Number(process.env.CAD_PERF_BROWSER_FASTENERS ?? 0)
  );
  const threads: StandardPartThread =
    process.env.CAD_PERF_BROWSER_THREADS === 'modeled'
      ? 'modeled'
      : 'simplified';
  /** The probe's history: the edited box, its dependants and context. */
  function probeDocument(name: string) {
    let document = createProjectDocument(name, toUserId('user_e2e'));
    for (let index = 0; index < history - 1; index++) {
      document = addPrimitiveFeature(document, {
        name: `Box ${index}`,
        primitiveKind: 'box',
        dimensions: { width: 30, height: 18, depth: 24 }
      });
    }
    if (history > 1) {
      document = transformBody(document, {
        name: 'Dependent move',
        targetBodyId: document.bodyOrder[0]!,
        translation: { x: 1, y: 0, z: 0 }
      }).document;
    }
    if (fasteners > 0) {
      // The edited box first, as in the history case, then the fasteners
      // standing after it in History.
      if (history === 1) {
        document = addPrimitiveFeature(document, {
          name: 'Box 0',
          primitiveKind: 'box',
          dimensions: { width: 30, height: 18, depth: 24 }
        });
      }
      document = addFastenerGrid(document, fasteners, threads);
    }
    if (isolateSource) {
      // A normal isolated-part view: all independent history bodies still
      // rebuild and measure exactly; their visibility is an explicit input.
      document = configureParameterToggle(document, {
        name: 'context_parts',
        bodyIds: document.bodyOrder.slice(1)
      });
      document = setParameter(document, {
        name: 'context_parts',
        expression: '0'
      });
    }
    return document;
  }
  if (history > 1 || fasteners > 0) {
    await page.route('**/api/projects', (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      const input = route.request().postDataJSON() as { name: string };
      // Counted, not random, ids (here and in the page, below): two runs
      // then build the same document, and the geometry digest compares them.
      const random = crypto.randomUUID;
      let count = 0;
      crypto.randomUUID = () =>
        `00000000-0000-4000-8000-${(++count).toString(16).padStart(12, '0')}`;
      let document: ReturnType<typeof probeDocument>;
      try {
        document = probeDocument(input.name);
      } finally {
        crypto.randomUUID = random;
      }
      return route.fulfill({
        status: 201,
        json: {
          project: {
            projectId: document.projectId,
            name: document.name,
            revisionCount: 1,
            updatedAt: new Date().toISOString()
          },
          document
        }
      });
    });
  }
  await page.addInitScript(() => {
    let count = 0;
    crypto.randomUUID = () =>
      `00000000-0000-4000-9000-${(++count).toString(16).padStart(12, '0')}`;
  });
  // The exact geometry the main thread was handed, accumulated from the
  // worker's lasting projection deltas as perf-project-open.spec.ts does: its
  // digest compares builds that change only main-thread work.
  await page.addInitScript(() => {
    type Body = {
      metadata?: { consumed?: unknown; bbox?: unknown };
      mesh?: { vertices: Float32Array; indices: Uint32Array };
      topology?: {
        faces: Array<{
          hash: unknown;
          triangleStart: number;
          triangleCount: number;
        }>;
        edges: Array<{ hash: unknown }>;
      };
    };
    const bodies = new Map<string, Body>();
    (
      window as typeof window & { __cadPerfBodies?: Map<string, Body> }
    ).__cadPerfBodies = bodies;
    const Original = window.Worker;
    window.Worker = class extends Original {
      constructor(...args: ConstructorParameters<typeof Worker>) {
        super(...args);
        this.addEventListener('message', ({ data }: MessageEvent) => {
          const message = data as {
            type?: unknown;
            transient?: unknown;
            packet?: {
              base: unknown;
              removed: string[];
              changes: Record<
                string,
                Body & {
                  replaceTopology?: boolean;
                  topology?: Body['topology'];
                }
              >;
            };
          } | null;
          if (message?.type !== 'projection-delta' || message.transient) return;
          const packet = message.packet!;
          if (packet.base === null) bodies.clear();
          for (const id of packet.removed) bodies.delete(id);
          for (const [id, change] of Object.entries(packet.changes)) {
            bodies.set(id, {
              ...change,
              mesh: change.mesh ?? bodies.get(id)?.mesh,
              topology: change.replaceTopology
                ? change.topology
                : bodies.get(id)?.topology
            });
          }
        });
      }
    };
  });
  await page.addInitScript(() => {
    type SyncRecord = {
      workerKey: number;
      actionIndex: number;
      projectId: string;
      version: number;
      featureCount: number;
      canonicalInput: string;
      requestAt: number;
      inputAt: number;
      requestId?: string;
      responseAt?: number;
      ok?: boolean;
      warningCount?: number;
      firstBodyId?: string;
      bodyWidth?: number;
      /** The bodies this sync's own reply carried (an adopted validation). */
      bodies?: Record<string, unknown>;
    };
    const probe = {
      records: [] as SyncRecord[],
      actions: [] as Array<{ at: number; label: string }>,
      states: [] as Array<{
        at: number;
        phase: unknown;
        progress: unknown;
        version: unknown;
        requestId: unknown;
      }>,
      longTasks: [] as Array<{ startTime: number; duration: number }>
    };
    if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          probe.longTasks.push({
            startTime: entry.startTime,
            duration: entry.duration
          });
        }
      }).observe({ type: 'longtask', buffered: true });
    }
    (
      window as typeof window & { __cadPerfProbe?: typeof probe }
    ).__cadPerfProbe = probe;

    const workersWithListener = new WeakSet<Worker>();
    const workerKeys = new WeakMap<Worker, number>();
    let nextWorkerKey = 1;
    const pending = new Map<string, SyncRecord>();
    const original = Worker.prototype.postMessage;
    const wrappedPostMessage = function (
      this: Worker,
      ...args: Parameters<Worker['postMessage']>
    ) {
      const request = args[0] as
        | {
            type?: unknown;
            requestId?: unknown;
            document?: {
              projectId?: unknown;
              version?: unknown;
              featureOrder?: unknown[];
              bodyOrder?: unknown[];
            };
          }
        | undefined;
      if (request?.type === 'sync' && request.document) {
        let workerKey = workerKeys.get(this);
        if (workerKey === undefined) {
          workerKey = nextWorkerKey++;
          workerKeys.set(this, workerKey);
        }
        const actionIndex = probe.actions.length - 1;
        const action = probe.actions[actionIndex];
        const { projectId, version, featureOrder } = request.document;
        if (
          typeof projectId === 'string' &&
          typeof version === 'number' &&
          Array.isArray(featureOrder)
        ) {
          const record: SyncRecord = {
            workerKey,
            actionIndex,
            projectId,
            version,
            featureCount: featureOrder.length,
            canonicalInput: JSON.stringify(request.document),
            ...(typeof request.document.bodyOrder?.[0] === 'string'
              ? { firstBodyId: request.document.bodyOrder[0] }
              : {}),
            requestAt: performance.now(),
            inputAt: action?.at ?? performance.now(),
            ...(typeof request.requestId === 'string'
              ? { requestId: request.requestId }
              : {})
          };
          probe.records.push(record);
          const key =
            typeof request.requestId === 'string'
              ? `${workerKey}:request:${request.requestId}`
              : `${workerKey}:document:${projectId}:${version}`;
          pending.set(key, record);
          if (!workersWithListener.has(this)) {
            workersWithListener.add(this);
            this.addEventListener(
              'message',
              (event: MessageEvent<unknown>) => {
                const response = event.data as
                  | {
                      type?: unknown;
                      projectId?: unknown;
                      version?: unknown;
                      requestId?: unknown;
                      ok?: unknown;
                      phase?: unknown;
                      progress?: unknown;
                      packet?: {
                        state: {
                          analysis?: unknown;
                          warnings?: unknown[];
                          bodyRepresentations?: Record<
                            string,
                            {
                              bbox?: { min: { x: number }; max: { x: number } };
                            }
                          >;
                        };
                      };
                      derived?: {
                        warnings?: unknown[];
                        bodyRepresentations?: Record<
                          string,
                          { bbox?: { min: { x: number }; max: { x: number } } }
                        >;
                      };
                    }
                  | undefined;
                if (response?.type === 'state') {
                  probe.states.push({
                    at: performance.now(),
                    phase: response.phase,
                    progress: response.progress,
                    version: response.version,
                    requestId: response.requestId
                  });
                }
                if (
                  (response?.type !== 'sync' &&
                    response?.type !== 'projection-delta') ||
                  typeof response.projectId !== 'string' ||
                  typeof response.version !== 'number'
                )
                  return;
                const responseWorkerKey = workerKeys.get(this);
                if (responseWorkerKey === undefined) return;
                const key =
                  typeof response.requestId === 'string'
                    ? `${responseWorkerKey}:request:${response.requestId}`
                    : `${responseWorkerKey}:document:${response.projectId}:${response.version}`;
                const matched = pending.get(key);
                if (!matched) return;
                matched.responseAt ??= performance.now();
                matched.ok =
                  response.ok === true || response.type === 'projection-delta';
                const bbox = matched.firstBodyId
                  ? (response.derived?.bodyRepresentations ??
                      response.packet?.state.bodyRepresentations)?.[
                      matched.firstBodyId
                    ]?.bbox
                  : undefined;
                if (bbox) matched.bodyWidth = bbox.max.x - bbox.min.x;
                // Only the latest reply's bodies are kept: holding every
                // edit's meshes would grow the page with the sample count.
                if (response.derived?.bodyRepresentations) {
                  for (const record of probe.records) delete record.bodies;
                  matched.bodies = response.derived.bodyRepresentations;
                }
                const warnings =
                  response.derived?.warnings ?? response.packet?.state.warnings;
                matched.warningCount = Array.isArray(warnings)
                  ? warnings.length
                  : undefined;
                if (response.packet?.state.analysis !== 'pending')
                  pending.delete(key);
              },
              { capture: true }
            );
          }
        }
      }
      return original.apply(this, args);
    };
    Worker.prototype.postMessage = wrappedPostMessage as Worker['postMessage'];
  });

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  await page.getByLabel('Project name').fill('CAD edit performance probe');
  await page.getByRole('button', { name: 'New project' }).click();

  const inspector = page.getByRole('region', { name: 'Feature inspector' });
  // A new box runs in place (U09): its Done creates it.
  await page.getByRole('button', { name: /^Box \(B\)/ }).click();
  const createButton = page
    .getByRole('group', { name: 'Box command' })
    .getByRole('button', { name: /^Done/ });
  await expect(createButton).toBeEnabled({ timeout: 30_000 });
  const beforeCreate = await armAction(createButton, 'Create');
  await createButton.click();
  await expect(page.getByRole('button', { name: /^Fillet/ })).toBeEnabled();
  const initial = await completedSample(page, beforeCreate);

  const row = page
    .locator('.feature-row-main')
    .filter({ hasText: /^Box/ })
    .first();
  const width = inspector.getByRole('textbox', { name: 'Width (X)' });
  const sampleCount = Math.max(
    5,
    Number(process.env.CAD_PERF_BROWSER_SAMPLES ?? 5)
  );
  const edits: EditSample[] = [];
  const profiler = process.env.CAD_PERF_BROWSER_PROFILE
    ? await page.context().newCDPSession(page)
    : undefined;
  // CAD_PERF_BROWSER_TIMELINE=<file.json> saves a Chrome timeline trace of
  // the timed edits (style, layout, scripts and User Timing marks), for
  // attributing the main-thread time between the worker reply and the frame.
  const timelinePath = process.env.CAD_PERF_BROWSER_TIMELINE;
  const timeline = timelinePath
    ? await page.context().newCDPSession(page)
    : undefined;
  const timelineEvents: unknown[] = [];
  if (timeline) {
    timeline.on('Tracing.dataCollected', ({ value }) =>
      timelineEvents.push(...value)
    );
    await timeline.send('Tracing.start', {
      categories:
        process.env.CAD_PERF_BROWSER_TIMELINE_CATEGORIES ??
        'toplevel,devtools.timeline,disabled-by-default-devtools.timeline,disabled-by-default-devtools.timeline.stack,blink.user_timing,v8.execute',
      transferMode: 'ReportEvents'
    });
  }
  if (profiler) {
    await profiler.send('Profiler.enable');
    await profiler.send('Profiler.setSamplingInterval', { interval: 200 });
    await profiler.send('Profiler.start');
  }
  let lastWidth = 0;
  for (let sample = 0; sample < sampleCount; sample += 1) {
    const expectedWidth =
      editMode === 'unique'
        ? Number((12 + sample / 10).toFixed(1))
        : 12 + (sample % 2);
    // An applied edit closes its card (F19), so each sample reopens it.
    await row.click();
    await width.fill(String(expectedWidth));
    lastWidth = expectedWidth;
    const applyButton = inspector.getByRole('button', {
      name: 'Apply',
      exact: true
    });
    const before = await armAction(applyButton, 'Apply');
    await applyButton.click();
    const edit = await completedSample(page, before, expectedWidth);
    edits.push(edit);
    console.log(
      '[cad edit sample]',
      JSON.stringify({
        sample,
        history,
        fasteners,
        version: edit.version,
        inputToFrameMs: edit.inputToFrameMs,
        requestToWorkerResponseMs: edit.requestToWorkerResponseMs
      })
    );
  }
  // M17 (H02): with fasteners (or CAD_PERF_BROWSER_RELOAD=1), reload once
  // the last edit is saved on this device, then time the reload to the
  // exact model and the first edit after it.
  async function reloadAndEdit() {
    await expect
      .poll(() => storedBoxWidths(page), { timeout: 30_000 })
      .toContain(lastWidth);
    const reloadStart = Date.now();
    await page.reload();
    const canvas = page.locator('.viewer-host canvas');
    await expect
      .poll(
        async () =>
          Number(
            (await canvas.getAttribute('data-e2e-rendered-bodies')) ?? '0'
          ),
        { timeout: 180_000 }
      )
      .toBeGreaterThan(0);
    // Ready: the worker has answered the reload's model sync and says so.
    const readyAt = () =>
      page.evaluate(() => {
        const probe = (
          window as typeof window & {
            __cadPerfProbe: {
              records: Array<{ featureCount: number; responseAt?: number }>;
              states: Array<{ at: number; phase: unknown; requestId: unknown }>;
            };
          }
        ).__cadPerfProbe;
        const answered = probe.records.some(
          (record) => record.featureCount > 0 && record.responseAt
        );
        const live = probe.states.filter((state) => !state.requestId).at(-1);
        return answered && live?.phase === 'ready'
          ? performance.timeOrigin + live.at
          : null;
      });
    await expect.poll(readyAt, { timeout: 180_000 }).not.toBeNull();
    const reloadToReadyMs = (await readyAt())! - reloadStart;
    await expect(page.getByRole('contentinfo')).toContainText('warnings0');
    const reloadSettledMs = Date.now() - reloadStart;
    // The reload's model sync, answered, on the wall clock.
    const reloadResponseMs = await page.evaluate(
      (start) =>
        Math.max(
          ...(
            window as typeof window & {
              __cadPerfProbe: {
                records: Array<{ featureCount: number; responseAt?: number }>;
              };
            }
          ).__cadPerfProbe.records
            .filter((record) => record.featureCount > 0 && record.responseAt)
            .map((record) => performance.timeOrigin + record.responseAt!)
        ) - start,
      reloadStart
    );
    // A width no sample used.
    const expectedWidth = 9.5;
    await row.click();
    await width.fill(String(expectedWidth));
    const applyButton = inspector.getByRole('button', {
      name: 'Apply',
      exact: true
    });
    const before = await armAction(applyButton, 'Apply');
    await applyButton.click();
    const firstEdit = await completedSample(page, before, expectedWidth);
    console.log(
      '[cad edit after reload]',
      JSON.stringify({
        reloadToReadyMs,
        reloadResponseMs,
        reloadSettledMs,
        inputToFrameMs: firstEdit.inputToFrameMs
      })
    );
    return { reloadToReadyMs, reloadResponseMs, reloadSettledMs, firstEdit };
  }
  if (profiler) {
    const { profile } = await profiler.send('Profiler.stop');
    await test.info().attach('cad-edit-main-thread.cpuprofile', {
      body: JSON.stringify(profile),
      contentType: 'application/json'
    });
    // A path names a file to keep the profile in as well.
    const profilePath = process.env.CAD_PERF_BROWSER_PROFILE!;
    if (profilePath.endsWith('.cpuprofile'))
      writeFileSync(resolve(profilePath), JSON.stringify(profile));
  }
  if (timeline) {
    const done = new Promise((resolve) =>
      timeline.once('Tracing.tracingComplete', resolve)
    );
    await timeline.send('Tracing.end');
    await done;
    await timeline.detach();
    writeFileSync(
      resolve(timelinePath!),
      JSON.stringify({ traceEvents: timelineEvents })
    );
  }
  // The last timed edit's geometry, read before a reload replaces the
  // page's records.
  const geometryDigest = await page.evaluate(async (edits) => {
    type Mesh = { vertices: Float32Array; indices: Uint32Array };
    type Topology = {
      faces: Array<{
        hash: unknown;
        triangleStart: number;
        triangleCount: number;
      }>;
      edges: Array<{ hash: unknown }>;
    };
    type Body = {
      consumed?: unknown;
      bbox?: { min: { x: number }; max: { x: number } };
      mesh?: Mesh;
      topology?: Topology;
    };
    const scope = window as typeof window & {
      __cadPerfProbe: {
        records: Array<{
          version: number;
          featureCount: number;
          canonicalInput: string;
          requestId?: string;
          ok?: boolean;
          bodies?: Record<string, Body>;
        }>;
      };
      __cadPerfBodies?: Map<
        string,
        {
          metadata?: { consumed?: unknown; bbox?: Body['bbox'] };
          mesh?: Mesh;
          topology?: Topology;
        }
      >;
    };
    // The last edit's own geometry: the reply of the sync its frame was
    // matched to. An adopted validation carries it in that reply and no
    // projection follows; a broadcast arrives as projection deltas.
    const last = edits.at(-1);
    if (!last) return null;
    const record = scope.__cadPerfProbe.records.find(
      (candidate) =>
        candidate.version === last.syncVersion &&
        candidate.featureCount > 0 &&
        (last.syncKind === 'adopted-validation'
          ? candidate.requestId !== undefined && candidate.ok === true
          : candidate.requestId === undefined)
    );
    const source = record?.bodies ? 'sync-reply' : 'projection';
    const bodies: Array<[string, Body]> = record?.bodies
      ? Object.entries(record.bodies)
      : [...(scope.__cadPerfBodies ?? [])].map(([id, body]) => [
          id,
          {
            consumed: body.metadata?.consumed,
            bbox: body.metadata?.bbox,
            mesh: body.mesh,
            topology: body.topology
          }
        ]);
    if (!bodies.length) return null;
    const digest = async (bytes: ArrayBuffer) =>
      Array.from(
        new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
        (byte) => byte.toString(16).padStart(2, '0')
      ).join('');
    // Bodies by their place in the document, not by id.
    const order = (
      JSON.parse(record?.canonicalInput ?? '{}') as {
        bodyOrder?: string[];
      }
    ).bodyOrder;
    const place = (id: string) => {
      const at = order?.indexOf(id) ?? -1;
      return at < 0 ? id : `#${String(at).padStart(4, '0')}`;
    };
    const edited = bodies.find(([id]) => id === order?.[0])?.[1].bbox;
    const geometry = await Promise.all(
      bodies
        .map(([id, body]) => [place(id), body] as const)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(async ([id, body]) => ({
          id,
          consumed: body.consumed,
          bbox: body.bbox,
          faces: body.topology?.faces.map((face) => [
            face.hash,
            face.triangleStart,
            face.triangleCount
          ]),
          edges: body.topology?.edges.map((edge) => edge.hash),
          positions:
            body.mesh && (await digest(body.mesh.vertices.slice().buffer)),
          indices: body.mesh && (await digest(body.mesh.indices.slice().buffer))
        }))
    );
    return {
      source,
      version: last.version,
      bodies: bodies.length,
      // The edited box's width in the digested geometry: the last
      // edit's, or the digest is of another revision.
      editedWidth: edited ? edited.max.x - edited.min.x : null,
      digest: await digest(
        new TextEncoder().encode(JSON.stringify(geometry)).buffer
      )
    };
  }, edits);
  const afterReload =
    fasteners > 0 || process.env.CAD_PERF_BROWSER_RELOAD === '1'
      ? await reloadAndEdit()
      : null;

  const report = await page.evaluate(
    async ({ initial, edits, geometryDigest }) => ({
      browser: navigator.userAgent,
      viewport: { width: innerWidth, height: innerHeight },
      devicePixelRatio,
      webglRenderer: (() => {
        const gl = document.createElement('canvas').getContext('webgl2');
        const debug = gl?.getExtension('WEBGL_debug_renderer_info');
        const renderer: unknown = debug
          ? gl?.getParameter(debug.UNMASKED_RENDERER_WEBGL)
          : null;
        gl?.getExtension('WEBGL_lose_context')?.loseContext();
        return typeof renderer === 'string' ? renderer : null;
      })(),
      startupRequests:
        (
          window as typeof window & {
            __cadPerfProbe?: {
              records: Array<{ actionIndex: number; featureCount: number }>;
            };
          }
        ).__cadPerfProbe?.records.filter(
          (record) => record.actionIndex < 0 && record.featureCount > 0
        ) ?? [],
      stateEvents:
        (window as typeof window & { __cadPerfProbe?: { states: unknown[] } })
          .__cadPerfProbe?.states ?? [],
      frameStats: performance
        .getEntriesByName('oz:viewer.frame', 'mark')
        .slice(-200)
        .map((entry) => ({
          at: entry.startTime,
          detail: (entry as PerformanceMark).detail as unknown
        })),
      longTasks:
        (
          window as typeof window & {
            __cadPerfProbe?: {
              longTasks: Array<{ startTime: number; duration: number }>;
            };
          }
        ).__cadPerfProbe?.longTasks ?? [],
      initial,
      edits,
      // Topology hashes, bounds and mesh buffers of every body after the
      // last edit; equal digests mean the same exact geometry was handed to
      // the viewer.
      geometryDigest
    }),
    { initial, edits, geometryDigest }
  );
  const metrics = [
    'inputToWorkerRequestMs',
    'requestToWorkerResponseMs',
    'workerResponseToBodiesMs',
    'bodyInstallationMs',
    'bodiesToNextFrameMs',
    'inputToFrameMs',
    'inputToAnalysisReadyMs'
  ] as const;
  const summaries = Object.fromEntries(
    metrics.map((metric) => [
      metric,
      summarize(edits.map((sample) => sample[metric]))
    ])
  );
  const environment = {
    history,
    ...(fasteners > 0 ? { fasteners, threads } : {}),
    isolateSource,
    editMode,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    osRelease: release(),
    cpuModel: cpus()[0]?.model,
    browserVersion: browser.version(),
    angle: process.env.OZ_PERF_ANGLE ?? null,
    host: { before: hostBefore, after: hostSnapshot() },
    ...provenance
  };
  const artifact = {
    environment,
    report,
    summaries,
    ...(afterReload ? { afterReload } : {}),
    runtimeErrors
  };
  const serializedArtifact = `${JSON.stringify(artifact, null, 2)}\n`;
  await test.info().attach('cad-edit-performance.json', {
    body: serializedArtifact,
    contentType: 'application/json'
  });
  const artifactPath = process.env.CAD_PERF_BROWSER_OUT;
  if (artifactPath) writeFileSync(resolve(artifactPath), serializedArtifact);
  console.log(
    '[cad edit performance summary]',
    JSON.stringify({
      environment,
      summaries,
      geometryDigest: report.geometryDigest,
      ...(afterReload
        ? {
            afterReload: {
              reloadToReadyMs: afterReload.reloadToReadyMs,
              reloadResponseMs: afterReload.reloadResponseMs,
              reloadSettledMs: afterReload.reloadSettledMs,
              firstEditInputToFrameMs: afterReload.firstEdit.inputToFrameMs
            }
          }
        : {}),
      runtimeErrors
    })
  );

  // The digest is of the last timed edit's geometry, not an earlier
  // revision's.
  expect(geometryDigest?.editedWidth).toBeCloseTo(lastWidth, 6);
  expect(initial.ok).toBe(true);
  expect(initial.warningCount).toBe(0);
  expect(edits).toHaveLength(sampleCount);
  expect(edits.every((sample) => sample.ok)).toBe(true);
  expect(edits.every((sample) => sample.warningCount === 0)).toBe(true);
  expect(runtimeErrors).toEqual([]);
});

/** The widths of every box stored on this device (IndexedDB). */
async function storedBoxWidths(page: Page): Promise<number[]> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('openzcad-v2');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? new Error('Could not read projects.'));
    });
    try {
      const stored = await new Promise<unknown[]>((resolve, reject) => {
        const request = db
          .transaction('projects', 'readonly')
          .objectStore('projects')
          .getAll();
        request.onsuccess = () => resolve(request.result as unknown[]);
        request.onerror = () =>
          reject(request.error ?? new Error('Could not read projects.'));
      });
      return (
        stored as {
          nodes?: Record<
            string,
            { kind: string; data?: { dimensions?: { width?: unknown } } }
          >;
        }[]
      ).flatMap((project) =>
        Object.values(project.nodes ?? {}).flatMap((node) =>
          node.kind === 'feature' &&
          typeof node.data?.dimensions?.width === 'number'
            ? [node.data.dimensions.width]
            : []
        )
      );
    } finally {
      db.close();
    }
  });
}

async function completedSample(
  page: Page,
  firstRecordIndex: number,
  expectedWidth?: number
): Promise<EditSample> {
  return page.evaluate(
    async ({ index, expectedWidth }) => {
      const probe = (
        window as typeof window & {
          __cadPerfProbe: {
            actions: Array<{ at: number; label: string }>;
            records: Array<{
              workerKey: number;
              actionIndex: number;
              projectId: string;
              version: number;
              featureCount: number;
              canonicalInput: string;
              requestId?: string;
              requestAt: number;
              inputAt: number;
              responseAt?: number;
              ok?: boolean;
              warningCount?: number;
              bodyWidth?: number;
            }>;
          };
        }
      ).__cadPerfProbe;
      const started = performance.now();
      const action = probe.actions[index];
      if (!action) throw new Error('No Create/Apply input event was recorded.');
      const record = await new Promise<(typeof probe.records)[number]>(
        (resolve, reject) => {
          const deadline = performance.now() + 60_000;
          let settling = false;
          const check = () => {
            const matches = probe.records.filter(
              (candidate) =>
                candidate.actionIndex === index &&
                candidate.featureCount > 0 &&
                candidate.requestId === undefined
            );
            if (matches.length > 0) {
              if (settling) return;
              settling = true;
              requestAnimationFrame(() =>
                requestAnimationFrame(() => {
                  const finalBroadcasts = probe.records.filter(
                    (candidate) =>
                      candidate.actionIndex === index &&
                      candidate.featureCount > 0 &&
                      candidate.requestId === undefined
                  );
                  const latest = finalBroadcasts.reduce((current, candidate) =>
                    candidate.version >= current.version ? candidate : current
                  );
                  resolve(latest);
                })
              );
              return;
            }
            // A validated commit now adopts its own validation sync as the
            // live result, so no broadcast follows it. With none 2 s after
            // that sync answered, it is the edit's geometry; the
            // revision-matched marks below still prove it was presented.
            const adopted = probe.records
              .filter(
                (candidate) =>
                  candidate.actionIndex === index &&
                  candidate.featureCount > 0 &&
                  candidate.requestId !== undefined &&
                  candidate.ok === true &&
                  candidate.responseAt !== undefined &&
                  (expectedWidth === undefined ||
                    candidate.canonicalInput.includes(
                      `"width":${expectedWidth}`
                    ))
              )
              .at(-1);
            if (adopted && performance.now() - adopted.responseAt! > 2_000)
              return resolve(adopted);
            if (performance.now() >= deadline)
              return reject(
                new Error('No non-empty geometry sync followed the edit.')
              );
            setTimeout(check, 10);
          };
          check();
        }
      );
      const start = record.requestAt;
      await new Promise<void>((resolve, reject) => {
        const deadline = performance.now() + 60_000;
        const check = () => {
          if (record.responseAt !== undefined) return resolve();
          if (performance.now() >= deadline)
            return reject(
              new Error(`Geometry sync ${record.version} timed out.`)
            );
          setTimeout(check, 10);
        };
        check();
      });
      const responseAt = record.responseAt!;
      if (!record.ok)
        throw new Error(`Geometry sync ${record.version} failed.`);
      if (
        expectedWidth !== undefined &&
        Math.abs((record.bodyWidth ?? NaN) - expectedWidth) > 1e-7
      ) {
        throw new Error(
          `The exact edited body width ${record.bodyWidth} did not match ${expectedWidth}.`
        );
      }
      if (expectedWidth !== undefined && !Number.isFinite(record.bodyWidth))
        throw new Error('The exact edited body has no bounds.');
      if (
        expectedWidth !== undefined &&
        !record.canonicalInput.includes(`"width":${expectedWidth}`)
      ) {
        throw new Error(
          `Worker input did not contain the applied width ${expectedWidth}.`
        );
      }
      // A broadcast is published under its own version. An adopted
      // validation sync ran as the candidate and is published as the
      // committed revision after it: the lowest framed version at or above
      // the candidate's (versions only grow). Wait for that frame, which can
      // land well after the sync answered, before fixing the revision.
      const revision =
        record.requestId === undefined
          ? record.version
          : await new Promise<number>((resolve, reject) => {
              const deadline = performance.now() + 60_000;
              const check = () => {
                const framed = performance
                  .getEntriesByName('oz:edit.frame', 'measure')
                  .map(
                    (entry) =>
                      (entry as PerformanceMeasure).detail as {
                        projectId?: string;
                        version?: number;
                      } | null
                  )
                  .filter(
                    (detail) =>
                      detail?.projectId === record.projectId &&
                      typeof detail.version === 'number' &&
                      detail.version >= record.version
                  )
                  .map((detail) => detail!.version!)
                  .sort((a, b) => a - b)[0];
                if (framed !== undefined) return resolve(framed);
                if (performance.now() >= deadline)
                  return reject(
                    new Error(
                      `No frame followed adopted sync ${record.version}.`
                    )
                  );
                setTimeout(check, 10);
              };
              check();
            });
      const bodyMeasure = await waitForRevisionMeasure('oz:edit.installed');
      const bodyDoneAt = bodyMeasure.startTime + bodyMeasure.duration;
      const frameMeasure = await waitForRevisionMeasure('oz:edit.frame');
      const frame = frameMeasure.startTime + frameMeasure.duration;
      const analysis = await waitForRevisionMeasure('oz:edit.analysis-ready');
      const geometry = performance
        .getEntriesByName('oz:edit.geometry-ready', 'measure')
        .find((entry) => {
          const detail = (entry as PerformanceMeasure).detail as {
            projectId?: string;
            version?: number;
          } | null;
          return (
            detail?.projectId === record.projectId &&
            detail.version === revision
          );
        });
      const acceptance = geometry ?? analysis;
      const acceptedAt = acceptance.startTime + acceptance.duration;
      if (bodyDoneAt < acceptedAt || frame < bodyDoneAt)
        throw new Error(
          'The revision frame preceded geometry acceptance or installation.'
        );
      return {
        projectId: record.projectId,
        version: revision,
        syncVersion: record.version,
        featureCount: record.featureCount,
        canonicalInput: record.canonicalInput,
        actionLabel: action.label,
        syncKind:
          record.requestId === undefined ? 'broadcast' : 'adopted-validation',
        ok: record.ok === true,
        warningCount: record.warningCount ?? null,
        bodyWidth: record.bodyWidth ?? null,
        inputToWorkerRequestMs: start - action.at,
        requestToWorkerResponseMs: responseAt - start,
        workerResponseToBodiesMs: bodyDoneAt - responseAt,
        bodyInstallationMs: bodyMeasure.duration,
        bodiesToNextFrameMs: frame - bodyDoneAt,
        inputToFrameMs: frame - action.at,
        inputToAnalysisReadyMs:
          analysis.startTime + analysis.duration - action.at,
        frameMarkAt: frame,
        observedAfterMs: performance.now() - started,
        note: 'The revision-matched frame completes renderer.render; physical display presentation is not measured.'
      };

      function waitForRevisionMeasure(
        name: string
      ): Promise<PerformanceMeasure> {
        return new Promise((resolve, reject) => {
          const deadline = performance.now() + 60_000;
          const check = () => {
            const match = performance
              .getEntriesByName(name, 'measure')
              .find((entry) => {
                const detail = (entry as PerformanceMeasure).detail as {
                  projectId?: string;
                  version?: number;
                } | null;
                return (
                  detail?.projectId === record.projectId &&
                  detail.version === revision
                );
              }) as PerformanceMeasure | undefined;
            if (match) return resolve(match);
            if (performance.now() >= deadline)
              return reject(
                new Error(
                  `${name} did not match geometry revision ${revision}. ` +
                    JSON.stringify(
                      Object.fromEntries(
                        [
                          'packed',
                          'geometry-ready',
                          'analysis-ready',
                          'installed',
                          'frame'
                        ].map((phase) => [
                          phase,
                          performance
                            .getEntriesByName(`oz:edit.${phase}`, 'measure')
                            .map((entry) => {
                              const detail = (entry as PerformanceMeasure)
                                .detail as {
                                version?: number;
                                analysis?: string;
                              } | null;
                              return {
                                version: detail?.version,
                                analysis: detail?.analysis
                              };
                            })
                        ])
                      )
                    )
                )
              );
            setTimeout(check, 16);
          };
          check();
        });
      }
    },
    { index: firstRecordIndex, expectedWidth }
  );
}

function kernelProvenance() {
  const root = resolve(process.env.CAD_PERF_BROWSER_SOURCE_ROOT ?? '.');
  const sourceSha = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], {
    encoding: 'utf8'
  }).trim();
  const sourceDir = join(root, 'packages/kernel-adapter/src');
  const adapterHash = createHash('sha256');
  for (const name of readdirSync(sourceDir)
    .filter((entry) => entry.endsWith('.ts'))
    .sort()) {
    adapterHash.update(name);
    adapterHash.update(readFileSync(join(sourceDir, name)));
  }
  const pipelineHash = createHash('sha256');
  for (const file of [
    'apps/web/src/App.tsx',
    'apps/web/src/hooks/useThumbnailCaptureActivity.ts',
    'apps/web/src/lib/projectThumbnailCapture.ts',
    'apps/web/src/lib/sharedThumbnailCapture.ts',
    'apps/web/src/components/ProjectThumbnailSyncAgent.tsx',
    'apps/web/src/worker/geometryWorker.ts',
    'apps/web/src/worker/geometryYield.ts',
    'apps/web/src/worker/geometryProgress.ts'
  ]) {
    pipelineHash.update(file);
    pipelineHash.update(
      existsSync(join(root, file)) ? readFileSync(join(root, file)) : '<absent>'
    );
  }
  const packageRequire = createRequire(
    join(root, 'packages/kernel-adapter/package.json')
  );
  const wasmPath = packageRequire.resolve('remus-wasm/remus_wasm_bg.wasm');
  let manifestDir = resolve(wasmPath, '..');
  while (
    !existsSync(join(manifestDir, 'package.json')) &&
    manifestDir !== resolve(manifestDir, '..')
  ) {
    manifestDir = resolve(manifestDir, '..');
  }
  const manifestPath = join(manifestDir, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    name: string;
    version: string;
  };
  const lockLine = readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8')
    .split('\n')
    .find((line) => line.trimStart().startsWith('remus-wasm@'));
  const wasm = readFileSync(wasmPath);
  const ioWasmPath = packageRequire.resolve(
    'remus-wasm-io/remus_wasm_io_bg.wasm'
  );
  let ioManifestDir = resolve(ioWasmPath, '..');
  while (
    !existsSync(join(ioManifestDir, 'package.json')) &&
    ioManifestDir !== resolve(ioManifestDir, '..')
  ) {
    ioManifestDir = resolve(ioManifestDir, '..');
  }
  const ioManifest = JSON.parse(
    readFileSync(join(ioManifestDir, 'package.json'), 'utf8')
  ) as { name: string; version: string };
  const ioWasm = readFileSync(ioWasmPath);
  return {
    sourceSha,
    adapterSourceSha256: adapterHash.digest('hex'),
    pipelineSourceSha256: pipelineHash.digest('hex'),
    installedRemusPackage: manifest.name,
    installedRemusVersion: manifest.version,
    remusLockLine: lockLine,
    wasmSha256: createHash('sha256').update(wasm).digest('hex'),
    wasmBytes: statSync(wasmPath).size,
    installedRemusIoPackage: ioManifest.name,
    installedRemusIoVersion: ioManifest.version,
    remusIoWasmSha256: createHash('sha256').update(ioWasm).digest('hex'),
    remusIoWasmBytes: statSync(ioWasmPath).size
  };
}

async function armAction(
  button: Locator,
  label: 'Create' | 'Apply'
): Promise<number> {
  return button.evaluate((element, actionLabel) => {
    const actions = (
      window as typeof window & {
        __cadPerfProbe: { actions: Array<{ at: number; label: string }> };
      }
    ).__cadPerfProbe.actions;
    const index = actions.length;
    element.addEventListener(
      'click',
      () => actions.push({ at: performance.now(), label: actionLabel }),
      { once: true }
    );
    return index;
  }, label);
}

function summarize(values: number[]) {
  const sorted = [...values].sort((left, right) => left - right);
  const at = (quantile: number) =>
    sorted[
      Math.min(sorted.length - 1, Math.ceil(quantile * sorted.length) - 1)
    ] ?? null;
  return { samples: sorted.length, medianMs: at(0.5), p95Ms: at(0.95) };
}
