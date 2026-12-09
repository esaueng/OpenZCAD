import { unzipSync, zipSync } from 'fflate';
import { describe, expect, it, vi } from 'vitest';

import type { BodyId, ProjectDocument } from '@openzcad/shared';
import { saveCadBinaryFile } from './desktopBridge';
import {
  exportMesh,
  MAX_PACKAGE_ENTRY_NAME_BYTES,
  packageMeshExport,
  type MeshExportRequest
} from './meshExportPackage';
import { exportFileStem } from './model';
import { saveFile } from './saveFile';

vi.mock('./desktopBridge', () => ({
  saveCadBinaryFile: vi.fn(() => Promise.resolve(true)),
  saveCadTextFile: vi.fn(() => Promise.resolve(true))
}));
vi.mock('./saveFile', () => ({
  saveFile: vi.fn(() => Promise.resolve('saved'))
}));

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const bytesOf = (name: string) => new TextEncoder().encode(name).length;
/** How Windows and macOS compare names when the ZIP is extracted. */
const folded = (name: string) => name.normalize('NFC').toLowerCase();

/** The entry names of a package of `stems`, one body each, in `formats`. */
async function packageNames(
  stems: string[],
  formats: Parameters<typeof packageMeshExport>[0]['formats'] = [
    '3mf',
    'stl-binary'
  ]
) {
  const result = await packageMeshExport({
    formats,
    scopes: stems.map((stem, index) => ({ bodyIds: [`b${index}`], stem })),
    objMaterials: false,
    write: async () => ({ data: new Uint8Array([1]), warnings: [] })
  });
  expect(Object.keys(unzipSync(result.zip))).toEqual(result.names);
  return result.names;
}

describe('packageMeshExport (I04)', () => {
  it('gives same-named bodies distinct stems, each OBJ naming its own MTL', async () => {
    const result = await packageMeshExport({
      formats: ['obj', 'stl-binary'],
      scopes: [
        { bodyIds: ['a'], stem: 'Part-Pin' },
        { bodyIds: ['b'], stem: 'Part-Pin' }
      ],
      objMaterials: true,
      write: async (format, ids, extra) => {
        if (format === 'obj') {
          const stem = extra.objMaterials!.stem;
          return {
            data: zipSync({
              [`${stem}.obj`]: new TextEncoder().encode(
                `mtllib ${stem}.mtl\no ${ids[0]}\n`
              ),
              [`${stem}.mtl`]: new TextEncoder().encode(`newmtl ${ids[0]}\n`)
            }),
            warnings: []
          };
        }
        return { data: new Uint8Array([1]), warnings: [] };
      }
    });
    const files = unzipSync(result.zip);
    expect(Object.keys(files).sort()).toEqual([
      'Part-Pin 2.mtl',
      'Part-Pin 2.obj',
      'Part-Pin 2.stl',
      'Part-Pin.mtl',
      'Part-Pin.obj',
      'Part-Pin.stl'
    ]);
    expect(text(files['Part-Pin 2.obj']!)).toContain('mtllib Part-Pin 2.mtl');
    expect(text(files['Part-Pin 2.mtl']!)).toContain('newmtl b');
    expect(text(files['Part-Pin.obj']!)).toContain('mtllib Part-Pin.mtl');
  });

  /**
   * #2369: STL, OBJ and PLY record no unit, so a package that mixes them with
   * a 3MF or a glTF names every file's unit in a manifest of its own.
   */
  it('names each file’s unit in a units manifest', async () => {
    const result = await packageMeshExport({
      formats: ['3mf', 'stl-binary', 'glb', 'obj'],
      scopes: [{ bodyIds: ['a'], stem: 'Part' }],
      objMaterials: true,
      units: 'inch',
      write: async (format, _ids, extra) =>
        format === 'obj'
          ? {
              data: zipSync({
                [`${extra.objMaterials!.stem}.obj`]: new Uint8Array([1]),
                [`${extra.objMaterials!.stem}.mtl`]: new Uint8Array([2])
              }),
              warnings: []
            }
          : { data: new Uint8Array([1]), warnings: [] }
    });
    const files = unzipSync(result.zip);
    expect(result.names).toContain('units.txt');
    expect(text(files['units.txt']!)).toBe(
      [
        'Length units of the files in this package.',
        '',
        'Part.3mf: inches (declared in the file)',
        'Part.stl: inches (not recorded in the file)',
        'Part.glb: meters (the unit glTF defines)',
        'Part.obj: inches (not recorded in the file)',
        ''
      ].join('\n')
    );
  });

  /**
   * #2368: Windows and macOS fold case, so two bodies whose names differ
   * only there would extract over each other. The first keeps its name.
   */
  it('gives stems that differ only by case distinct names', async () => {
    expect(await packageNames(['Package-Layer-X', 'Package-layer-x'])).toEqual([
      'Package-Layer-X.3mf',
      'Package-Layer-X.stl',
      'Package-layer-x 2.3mf',
      'Package-layer-x 2.stl'
    ]);
  });

  it('folds Unicode case and normalization as an extracting disk does', async () => {
    const decomposed = 'O\u0308lfilter';
    expect(
      await packageNames(['Ölfilter', 'ölfilter', decomposed], ['stl-binary'])
    ).toEqual(['Ölfilter.stl', 'ölfilter 2.stl', `${decomposed} 3.stl`]);
  });

  it('keeps names that do not collide as they are', async () => {
    expect(
      await packageNames(['Package', 'Stem-A', 'StemA'], ['stl-binary', 'obj'])
    ).toEqual([
      'Package.stl',
      'Package.obj',
      'Stem-A.stl',
      'Stem-A.obj',
      'StemA.stl',
      'StemA.obj'
    ]);
  });

  /**
   * #2370: an entry name is bounded in bytes, keeping its extension and its
   * copy number, so two long names cut to one prefix stay apart.
   */
  it('bounds long entry names and keeps them unique', async () => {
    const long = 'P'.repeat(200);
    const names = await packageNames(
      [`${long}-Box`, `${long}-Pin`, 'é'.repeat(200)],
      ['stl', '3mf']
    );
    expect(names).toHaveLength(6);
    expect(new Set(names.map(folded)).size).toBe(6);
    for (const name of names) {
      expect(bytesOf(name)).toBeLessThanOrEqual(MAX_PACKAGE_ENTRY_NAME_BYTES);
      expect(name).toMatch(/\.(ascii\.stl|3mf)$/);
    }
    const [box, box3mf, pin, pin3mf, accented] = names;
    expect(box).toMatch(/^P+\.ascii\.stl$/);
    expect(pin).toMatch(/^P+ 2\.ascii\.stl$/);
    // One stem for a body in every format.
    expect(box3mf).toBe(box!.replace('.ascii.stl', '.3mf'));
    expect(pin3mf).toBe(pin!.replace('.ascii.stl', '.3mf'));
    // Cut between characters, never inside one.
    expect(accented).toMatch(/^é+\.ascii\.stl$/);
  });

  /**
   * #2368: a stem is free only when every file it names is. `Pin.ASCII.stl`
   * is `Pin.ascii.stl` on a case-insensitive disk, so the second body moves
   * to a new stem in every format, each keeping its own extension.
   */
  /** #2508: cutting a long stem never leaves a bare device name. */
  it('keeps a device name a cut leaves bare out of the entry names', async () => {
    expect(await packageNames([`NUL${'-'.repeat(155)}X`])).toEqual([
      'NUL_.3mf',
      'NUL_.stl'
    ]);
  });

  it('takes a stem only when all of its files are free', async () => {
    expect(
      await packageNames(['P-Pin.ASCII', 'P-Pin'], ['stl-binary', 'stl'])
    ).toEqual([
      'P-Pin.ASCII.stl',
      'P-Pin.ASCII.ascii.stl',
      'P-Pin 2.stl',
      'P-Pin 2.ascii.stl'
    ]);
  });
});

describe('exportMesh (I04)', () => {
  const STL = {
    extension: 'stl',
    label: 'STL',
    binaryFormat: 'stl' as const
  };

  function request(
    overrides: Partial<MeshExportRequest> = {},
    rowName: string | null = null
  ) {
    const jobs: Parameters<MeshExportRequest['runExportJob']>[0][] = [];
    const statuses: string[] = [];
    const exportModel = vi.fn(() =>
      Promise.resolve({
        data: new Uint8Array([7]),
        warnings: []
      })
    );
    const input: MeshExportRequest = {
      format: 'stl-binary',
      deflection: 0.05,
      options: { angularTolerance: 0.3 },
      target: {
        document: { nodes: {} } as unknown as ProjectDocument,
        bodyIds: ['body_a' as BodyId],
        allShownBodies: false,
        rowName
      },
      info: STL,
      units: 'inch',
      stemOf: (name) => (name ? `Part ${name}` : 'Part'),
      setStatus: (message) => statuses.push(message),
      runExportJob: (job) => {
        jobs.push(job);
        return Promise.resolve();
      },
      exportModel: exportModel as unknown as MeshExportRequest['exportModel'],
      ...overrides
    };
    return { input, jobs, statuses, exportModel };
  }

  it('writes one file of one format as before the packages', async () => {
    const { input, jobs, exportModel } = request();
    exportMesh(input);
    expect(jobs).toHaveLength(1);
    const job = jobs[0]!;
    expect(job).toMatchObject({
      fileName: 'Part.stl',
      label: 'STL'
    });
    expect(job.completed).toBeUndefined();
    const signal = new AbortController().signal;
    const produced = await job.produce({ signal, onState: () => {} });
    expect(exportModel).toHaveBeenCalledWith(
      'stl-binary',
      input.target.document,
      ['body_a'],
      expect.objectContaining({
        deflection: 0.05,
        angularTolerance: 0.3,
        units: 'inch',
        signal
      })
    );
    const options = (exportModel.mock.calls[0] as unknown[])[3] as object;
    expect(options).not.toHaveProperty('objMaterials');
    expect(options).not.toHaveProperty('allShownBodies');
    await produced.save();
    expect(saveCadBinaryFile).toHaveBeenCalledWith(
      'Part.stl',
      'stl',
      new Uint8Array([7])
    );
  });

  it('returns a row’s own count and scope with its file', async () => {
    // The worker reads another row's scope from the row's own build, leaves
    // out the bodies a failure holds back, and says so with the file: the
    // job hands that on for the outcome, and tells the worker nothing to
    // leave out.
    const base = request();
    const { input, jobs, exportModel } = request({
      target: { ...base.input.target, allShownBodies: true }
    });
    const scope = {
      heldOut: 1,
      stale: 0,
      note: 'Stock not exported: “Round” failed to rebuild.'
    };
    exportModel.mockResolvedValueOnce({
      data: new Uint8Array([7]),
      warnings: [],
      bodyCount: 1,
      scope
    } as never);
    exportMesh(input);
    const produced = await jobs[0]!.produce({
      signal: new AbortController().signal,
      onState: () => {}
    });
    expect(produced).toMatchObject({ bodyCount: 1, scope });
    const options = (exportModel.mock.calls[0] as unknown[])[3] as object;
    expect(options).toMatchObject({ allShownBodies: true });
    expect(options).not.toHaveProperty('excludeBodyIds');
  });

  it('returns the active row’s count and scope with a package of one scope, never one per body (#2825)', async () => {
    // The worker reads an active-row file's failures from its own builds,
    // a pinned row's included: a package of one scope says them once.
    const scope = {
      heldOut: 1,
      stale: 0,
      note: 'Cylinder part not exported: “Cylinder” in Wide failed to rebuild.'
    };
    const read = { bodyCount: 1, scope };
    const whole = request({ options: { extraFormats: ['3mf'] } });
    whole.exportModel.mockResolvedValue({
      data: new Uint8Array([7]),
      warnings: [],
      ...read
    });
    exportMesh(whole.input);
    const produced = await whole.jobs[0]!.produce({
      signal: new AbortController().signal,
      onState: () => {}
    });
    expect(whole.exportModel).toHaveBeenCalledTimes(2);
    expect(produced).toMatchObject(read);
    // One file per body is said from the scope on screen, as before.
    const split = request({ options: { perBody: true } });
    split.exportModel.mockResolvedValue({
      data: new Uint8Array([7]),
      warnings: [],
      ...read
    });
    exportMesh(split.input);
    const perBody = await split.jobs[0]!.produce({
      signal: new AbortController().signal,
      onState: () => {}
    });
    expect(perBody).not.toHaveProperty('scope');
    expect(perBody).not.toHaveProperty('bodyCount');
  });

  it('names a configuration in the label and the completion status', () => {
    const { input, jobs } = request({}, 'Wide');
    exportMesh(input);
    expect(jobs[0]).toMatchObject({
      fileName: 'Part Wide.stl',
      label: 'STL of Wide'
    });
    expect(jobs[0]!.completed!('')).toBe(
      'Exported configuration Wide to Part Wide.stl.'
    );
  });

  it('packages more formats as one ZIP', () => {
    const { input, jobs } = request({
      options: { extraFormats: ['obj'] }
    });
    exportMesh(input);
    expect(jobs[0]).toMatchObject({
      fileName: 'Part.zip',
      label: 'Mesh package'
    });
  });

  /**
   * #2080: a mesh over its limit that the user accepted is named in the
   * export's summary, and never reaches the writer as an option.
   */
  it('hands an accepted over-limit deviation to the summary, not the writer', async () => {
    const overLimit = { measured: 0.0991, limit: 0.08 };
    const { input, jobs, exportModel } = request({
      options: { angularTolerance: 0.3, overLimit }
    });
    exportMesh(input);
    const produced = await jobs[0]!.produce({
      signal: new AbortController().signal,
      onState: () => {}
    });
    expect(produced.overLimit).toEqual(overLimit);
    const options = (exportModel.mock.calls[0] as unknown[])[3] as object;
    expect(options).not.toHaveProperty('overLimit');
    expect(options).toMatchObject({ deflection: 0.05, angularTolerance: 0.3 });
  });

  it('says nothing of tolerance for a mesh within its limit', async () => {
    const { input, jobs } = request();
    exportMesh(input);
    const produced = await jobs[0]!.produce({
      signal: new AbortController().signal,
      onState: () => {}
    });
    expect(produced).not.toHaveProperty('overLimit');
  });

  it('carries an accepted overrun through a package, never to its writers', async () => {
    const overLimit = { measured: 0.0991, limit: 0.08 };
    const { input, jobs, exportModel } = request({
      options: { extraFormats: ['3mf'], overLimit }
    });
    exportMesh(input);
    const produced = await jobs[0]!.produce({
      signal: new AbortController().signal,
      onState: () => {}
    });
    expect(produced.overLimit).toEqual(overLimit);
    expect(exportModel).toHaveBeenCalledTimes(2);
    for (const call of exportModel.mock.calls as unknown[][]) {
      expect(call[3]).not.toHaveProperty('overLimit');
    }
  });

  /** A document of named bodies, as the package reads their names. */
  function documentOf(bodies: Record<string, string>) {
    return {
      nodes: Object.fromEntries(
        Object.entries(bodies).map(([bodyId, name]) => [
          `node_${bodyId}`,
          { kind: 'body', bodyId, name }
        ])
      )
    } as unknown as ProjectDocument;
  }

  /** The workspace's own stem: the project, and a row not on screen. */
  const stemOf = (project: string) => (name: string | null) =>
    exportFileStem(name ? `${project} ${name}` : project);

  /** A package request of `bodies` in `project`, and its ZIP's entries. */
  async function packageOf(
    project: string,
    bodies: Record<string, string>,
    options: MeshExportRequest['options']
  ) {
    const base = request();
    const { input, jobs } = request({
      options,
      stemOf: stemOf(project),
      target: {
        ...base.input.target,
        document: documentOf(bodies),
        bodyIds: Object.keys(bodies) as BodyId[]
      }
    });
    exportMesh(input);
    const produced = await jobs[0]!.produce({
      signal: new AbortController().signal,
      onState: () => {}
    });
    vi.mocked(saveFile).mockClear();
    await produced.save();
    const [fileName, blob] = vi.mocked(saveFile).mock.calls[0]!;
    const zip = new Uint8Array(await blob.arrayBuffer());
    return {
      fileName,
      names: Object.keys(unzipSync(zip)).filter((name) => name !== 'units.txt')
    };
  }

  /** #2370: the project names each per-body file once, never twice. */
  it('names the project once in each per-body file', async () => {
    const { fileName, names } = await packageOf(
      'Package',
      { body_a: 'Box', body_b: 'Pin Ø4' },
      { perBody: true, extraFormats: ['3mf'] }
    );
    expect(fileName).toBe('Package.zip');
    expect(names).toEqual([
      'Package-Box.stl',
      'Package-Box.3mf',
      'Package-Pin-4.stl',
      'Package-Pin-4.3mf'
    ]);
  });

  it('keeps a long project’s per-body names within the bound', async () => {
    const project = 'A'.repeat(130);
    const { names } = await packageOf(
      project,
      {
        body_a: 'Bracket',
        body_b: 'Bracket',
        body_c: 'B'.repeat(80),
        body_d: 'B'.repeat(80)
      },
      { perBody: true, extraFormats: ['stl'] }
    );
    expect(names.slice(0, 4)).toEqual([
      `${project}-Bracket.stl`,
      `${project}-Bracket.ascii.stl`,
      `${project}-Bracket 2.stl`,
      `${project}-Bracket 2.ascii.stl`
    ]);
    expect(names).toHaveLength(8);
    expect(new Set(names.map(folded)).size).toBe(8);
    for (const name of names) {
      expect(bytesOf(name)).toBeLessThanOrEqual(MAX_PACKAGE_ENTRY_NAME_BYTES);
      expect(name.startsWith(`${project}-A`)).toBe(false);
    }
  });

  /** #2508: no entry, ZIP or single file is named after a Windows device. */
  it('keeps reserved device names out of every export name', async () => {
    const single = request({ stemOf: stemOf('NUL') });
    exportMesh(single.input);
    expect(single.jobs[0]!.fileName).toBe('NUL_.stl');

    const { fileName, names } = await packageOf(
      'con',
      { body_a: 'COM1', body_b: 'lpt9.v2', body_c: 'Aux ' },
      { perBody: true, extraFormats: ['3mf'] }
    );
    expect(fileName).toBe('con_.zip');
    expect(names).toEqual([
      'con_-COM1_.stl',
      'con_-COM1_.3mf',
      'con_-lpt9_.v2.stl',
      'con_-lpt9_.v2.3mf',
      'con_-Aux_.stl',
      'con_-Aux_.3mf'
    ]);
    const whole = await packageOf(
      'PRN',
      { body_a: 'Box' },
      { extraFormats: ['3mf'] }
    );
    expect(whole.fileName).toBe('PRN_.zip');
    expect(whole.names).toEqual(['PRN_.stl', 'PRN_.3mf']);
  });

  /** Whole-selection packages and one-file exports keep their names. */
  it('keeps the names of exports that are not split by body', async () => {
    const single = request({ stemOf: stemOf('Package') });
    exportMesh(single.input);
    expect(single.jobs[0]!.fileName).toBe('Package.stl');

    const { fileName, names } = await packageOf(
      'Package',
      { body_a: 'Box', body_b: 'Pin' },
      { extraFormats: ['3mf', 'obj'] }
    );
    expect(fileName).toBe('Package.zip');
    expect(names).toEqual(['Package.stl', 'Package.3mf', 'Package.obj']);
  });

  /**
   * #2370: the bound leaves room for the extensions the package writes,
   * not for every format's, so a name that fits is never cut.
   */
  it('keeps a long name that fits the formats chosen', async () => {
    const project = 'A'.repeat(151);
    const { names } = await packageOf(
      project,
      { body_a: 'Box', body_b: 'Pin' },
      { extraFormats: ['3mf'] }
    );
    expect(names).toEqual([`${project}.stl`, `${project}.3mf`]);
    expect(bytesOf(names[0]!)).toBe(155);
  });

  it('refuses one file per body of a configuration not on screen', () => {
    const base = request();
    const { input, jobs, statuses } = request({
      options: { perBody: true },
      target: { ...base.input.target, allShownBodies: true }
    });
    exportMesh(input);
    expect(jobs).toEqual([]);
    expect(statuses).toEqual([
      'Show this configuration to export one file per body.'
    ]);
  });
});
