import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  addPrimitiveFeature,
  createProjectDocument,
  listFeaturesInOrder
} from '@openzcad/document-core';
import {
  toBodyId,
  toUserId,
  type BodyRepresentation,
  type FeatureWarning,
  type ProjectDocument
} from '@openzcad/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as DesktopBridge from './desktopBridge';
import type * as SaveFile from './saveFile';
import type { ExactSectionHost, SectionOutlineState } from './sectionOutline';

/**
 * The export gestures whose work after their first `import()` moved out of
 * `App.tsx` into the lazy module that import already loaded (#2861): Export
 * PNG (`pngEncode`), the exact section (`sectionOutline`), Save
 * reproduction (`refusalReproduction`) and Export diagnostics (`appBuild`).
 * Export interaction log (`interactionDiagnostics`) is covered beside its
 * module's storage tests. Each is loaded as App loads it, with `import()`,
 * and driven through its first use with a fake workspace; the statuses are
 * App's own words.
 */

const saved = vi.hoisted(() => ({
  files: [] as { name: string; blob: Blob }[],
  binary: vi.fn(async (..._args: unknown[]) => true)
}));

vi.mock('./saveFile', async (importOriginal) => ({
  ...(await importOriginal<typeof SaveFile>()),
  saveFile: vi.fn(async (name: string, blob: Blob) => {
    saved.files.push({ name, blob });
    return 'downloaded';
  })
}));

vi.mock('./desktopBridge', async (importOriginal) => ({
  ...(await importOriginal<typeof DesktopBridge>()),
  saveCadBinaryFile: saved.binary
}));

afterEach(() => {
  saved.files.length = 0;
  saved.binary.mockReset();
  saved.binary.mockImplementation(async () => true);
});

function boxDocument(name = 'Bracket'): ProjectDocument {
  return addPrimitiveFeature(createProjectDocument(name, toUserId('user_a')), {
    name: 'Plate',
    primitiveKind: 'box',
    dimensions: { width: 10, depth: 10, height: 10 }
  });
}

describe('Export › PNG after its module loads', () => {
  const pixels = {
    rgba: new Uint8Array(2 * 1 * 4).fill(200),
    width: 2,
    height: 1
  };

  it('saves the encoded file and says its size and name', async () => {
    const { savePngExport } = await import('./pngEncode');
    const setStatus = vi.fn();
    await savePngExport(pixels, 'Bracket.png', setStatus);
    expect(saved.binary).toHaveBeenCalledTimes(1);
    const [name, format, png] = saved.binary.mock.calls[0]!;
    expect([name, format]).toEqual(['Bracket.png', 'png']);
    expect([...(png as Uint8Array).subarray(1, 4)]).toEqual([80, 78, 71]);
    expect(setStatus).toHaveBeenCalledWith(
      'Exported a 2 × 1 PNG to Bracket.png.'
    );
  });

  it('says a dismissed save prompt cancelled the export', async () => {
    saved.binary.mockImplementation(async () => false);
    const { savePngExport } = await import('./pngEncode');
    const setStatus = vi.fn();
    await savePngExport(pixels, 'Bracket.png', setStatus);
    expect(setStatus).toHaveBeenCalledWith('PNG export cancelled.');
  });

  it("rejects a capture it cannot encode, for the handler's catch, saving nothing", async () => {
    const { savePngExport } = await import('./pngEncode');
    const setStatus = vi.fn();
    await expect(
      savePngExport({ ...pixels, width: 3 }, 'Bracket.png', setStatus)
    ).rejects.toThrow('Expected 12 bytes of RGBA for 3×1, got 8.');
    expect(saved.binary).not.toHaveBeenCalled();
    expect(setStatus).not.toHaveBeenCalled();
  });
});

describe('the exact section after its module loads', () => {
  const document = {
    version: 3,
    projectId: 'project_a'
  } as unknown as ProjectDocument;
  const view = {
    document,
    bodies: [{ bodyId: toBodyId('body_a') } as BodyRepresentation],
    standIns: null,
    drawnElsewhere: []
  };
  const plane = { plane: 'XY' as const, offset: 3 };
  const report = {
    plane: { origin: [0, 0, 3], normal: [0, 0, 1] },
    regions: [
      {
        bodyId: 'body_a',
        area: 540,
        boundary: 'approximate',
        boundaryPending: true,
        loops: [{ kind: 'outer', points: [[0, 0, 3]] }],
        positions: new Float32Array([0, 0, 3]),
        indices: new Uint32Array([0])
      }
    ],
    refusals: [],
    boundaryCheck: { token: 'section-boundary:1' }
  } as unknown as Awaited<
    ReturnType<ExactSectionHost['geometry']['sectionOutline']>
  >;

  function host(token: number, request: AbortController) {
    const states: SectionOutlineState['kind'][] = [];
    const value = {
      geometry: {
        sectionOutline: vi.fn(async () => report),
        sectionBoundary: vi.fn(async () => ['exact' as const])
      },
      setSectionOutline: (next: SectionOutlineState) => states.push(next.kind),
      sectionTokenRef: { current: token },
      sectionRequestAbortRef: { current: request },
      restoredSectionRequestTokenRef: { current: token },
      pendingSectionRestoreRef: { current: 'project_a' }
    } satisfies ExactSectionHost;
    return { host: value, states };
  }

  it('shows computing, then the section, and lets go of its request', async () => {
    const { settleExactSection } = await import('./sectionOutline');
    const request = new AbortController();
    const fake = host(4, request);
    await settleExactSection(fake.host, view, plane, 4, request);
    // Computing, the outline while its edges are checked, then settled.
    expect(fake.states).toEqual(['computing', 'exact', 'exact']);
    expect(fake.host.geometry.sectionOutline).toHaveBeenCalledTimes(1);
    expect(fake.host.geometry.sectionBoundary).toHaveBeenCalledWith(
      document,
      'section-boundary:1',
      { signal: request.signal }
    );
    // The restore this request was made for is done.
    expect(fake.host.pendingSectionRestoreRef.current).toBeNull();
    expect(fake.host.sectionRequestAbortRef.current).toBeNull();
  });

  it('drops an answer to a cut that has moved on', async () => {
    const { settleExactSection } = await import('./sectionOutline');
    const request = new AbortController();
    const fake = host(4, request);
    fake.host.geometry.sectionOutline.mockImplementation(async () => {
      fake.host.sectionTokenRef.current = 5;
      return report;
    });
    await settleExactSection(fake.host, view, plane, 4, request);
    expect(fake.states).toEqual(['computing']);
    expect(fake.host.pendingSectionRestoreRef.current).toBe('project_a');
    expect(fake.host.geometry.sectionBoundary).not.toHaveBeenCalled();
    expect(fake.host.sectionRequestAbortRef.current).toBeNull();
  });

  it('asks nothing once aborted, or with nothing on screen to section', async () => {
    const { settleExactSection } = await import('./sectionOutline');
    const aborted = new AbortController();
    aborted.abort();
    const first = host(1, aborted);
    await settleExactSection(first.host, view, plane, 1, aborted);
    const request = new AbortController();
    const second = host(1, request);
    await settleExactSection(
      second.host,
      { ...view, document: null },
      plane,
      1,
      request
    );
    for (const fake of [first, second]) {
      expect(fake.states).toEqual([]);
      expect(fake.host.geometry.sectionOutline).not.toHaveBeenCalled();
    }
    // Left for the next request to replace, as before.
    expect(second.host.sectionRequestAbortRef.current).toBe(request);
  });
});

describe('Save reproduction after its module loads', () => {
  function capture() {
    const document = boxDocument('Private bracket');
    const feature = listFeaturesInOrder(document).at(-1)!;
    const warning: FeatureWarning = {
      featureId: feature.featureId,
      featureName: 'Plate',
      message: 'Feature "Plate": the exact modeling engine refused it.',
      kind: 'build-failed'
    };
    return { document, warning };
  }

  it('downloads the sanitized fixture and says nothing was uploaded', async () => {
    const { saveRefusalReproduction } = await import('./refusalReproduction');
    const setStatus = vi.fn();
    const failed = vi.fn();
    saveRefusalReproduction(capture(), setStatus, failed);
    expect(failed).not.toHaveBeenCalled();
    expect(saved.files).toHaveLength(1);
    const [{ name, blob }] = saved.files as [{ name: string; blob: Blob }];
    expect(name).toMatch(/\.json$/);
    const text = await blob.text();
    expect(text.endsWith('}\n')).toBe(true);
    expect(text).not.toContain('Private bracket');
    expect(setStatus).toHaveBeenCalledWith(
      `Saved a sanitized reproduction to ${name}. Nothing was uploaded.`
    );
  });

  it('hands a failure to the same report as a load failure', async () => {
    const { saveRefusalReproduction } = await import('./refusalReproduction');
    const setStatus = vi.fn();
    const failed = vi.fn();
    const { document } = capture();
    saveRefusalReproduction(
      {
        document,
        warning: { featureId: 'feature_missing' } as unknown as FeatureWarning
      },
      setStatus,
      failed
    );
    expect(failed).toHaveBeenCalledTimes(1);
    expect(failed.mock.calls[0]![0]).toMatchObject({
      message: 'The refused feature is not in this document.'
    });
    expect(saved.files).toHaveLength(0);
    expect(setStatus).not.toHaveBeenCalled();
  });
});

describe('Export diagnostics after its module loads', () => {
  it('downloads the bundle named for the project and says so', async () => {
    const { downloadProjectDiagnostics } = await import('./appBuild');
    const message = downloadProjectDiagnostics(boxDocument('My Bracket'));
    expect(message).toBe(
      'Exported sanitized diagnostics to My-Bracket.openzcad-diagnostic.json.'
    );
    expect(saved.files.map((file) => file.name)).toEqual([
      'My-Bracket.openzcad-diagnostic.json'
    ]);
    const bundle = JSON.parse(await saved.files[0]!.blob.text()) as {
      kernel: { adapter: string };
      app?: { version: string; sourceCommit: string };
      document: { projectId: string };
    };
    // Stamped with this build and the kernel's, as Settings recorded it.
    expect(bundle.kernel.adapter).toBe('remus');
    expect(typeof bundle.app?.version).toBe('string');
    expect(typeof bundle.app?.sourceCommit).toBe('string');
    // The sanitizer's document, not the project's identifiers.
    expect(bundle.document.projectId).toBe('project_diagnostic');
  });

  it("throws on a document it cannot sanitize, for the handler's catch", async () => {
    const { downloadProjectDiagnostics } = await import('./appBuild');
    expect(() =>
      downloadProjectDiagnostics({
        name: 'Broken',
        nodes: null
      } as unknown as ProjectDocument)
    ).toThrow();
    expect(saved.files).toHaveLength(0);
  });
});

/**
 * A module that fails to load (offline, a deploy since the page loaded)
 * must land in the handler's own catch, worded as before, never an
 * unhandled rejection: each `import()` sits inside the handler's `try`.
 */
describe("App's export handlers route a failed load into their catch", () => {
  const app = readFileSync(resolve(__dirname, '../App.tsx'), 'utf8');
  function body(signature: string): string {
    const start = app.indexOf(signature);
    expect(start, signature).toBeGreaterThan(0);
    return app.slice(start, app.indexOf('\n  }\n', start));
  }

  it.each([
    [
      'async function handleExportViewportPng(',
      "import('./lib/pngEncode')",
      "errorMessage(error, 'PNG export failed.')"
    ],
    [
      'async function handleExportDiagnostics(',
      "import('./lib/appBuild')",
      "errorMessage(error, 'Diagnostic export failed.')"
    ],
    [
      'async function handleExportInteractionLog(',
      'interactionDiagnostics()',
      "errorMessage(error, 'Interaction log export failed.')"
    ]
  ])('%s', (signature, load, fallback) => {
    const handler = body(signature);
    const tried = handler.indexOf('try {');
    const loaded = handler.indexOf(load);
    const caught = handler.indexOf('} catch (error) {');
    expect(tried).toBeGreaterThan(0);
    expect(loaded).toBeGreaterThan(tried);
    expect(caught).toBeGreaterThan(loaded);
    expect(handler.slice(caught)).toContain(fallback);
  });

  it('Save reproduction reports a failed load as it reports a failed save', () => {
    const handler = body('function handleSaveRefusalReproduction(');
    expect(handler).toContain(
      "setStatus(errorMessage(error, 'Saving the reproduction failed.'))"
    );
    expect(handler).toMatch(
      /refusalReproduction\(\)\.then\(\s*\(reproduction\) =>\s*reproduction\.saveRefusalReproduction\(capture, setStatus, failed\),\s*failed\s*\);/
    );
  });

  it('the exact section takes its token and request before the load', () => {
    const handler = body('async function requestExactSection(');
    const token = handler.indexOf('++sectionTokenRef.current');
    const swapped = handler.indexOf('sectionRequestAbortRef.current = request');
    const loaded = handler.indexOf("await import('./lib/sectionOutline')");
    expect(token).toBeGreaterThan(0);
    expect(swapped).toBeGreaterThan(token);
    expect(loaded).toBeGreaterThan(swapped);
    expect(handler.slice(loaded)).toContain('outline.settleExactSection(');
  });

  it('imports none of these modules statically', () => {
    for (const module of [
      'pngEncode',
      'appBuild',
      'refusalReproduction',
      'interactionDiagnostics',
      'sectionOutline'
    ]) {
      expect(app).not.toMatch(
        new RegExp(
          `^import\\s+(?!type\\s)[^;]*?from\\s+'\\./lib/${module}';`,
          'm'
        )
      );
    }
  });
});
