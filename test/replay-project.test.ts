import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  statSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  addPrimitiveFeature,
  addSketchFeature,
  createProjectDocument,
  extrudeSketch,
  filletEdges,
  findSketch,
  withoutDerivedProjection
} from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import { toUserId, type ProjectDocument } from '@openzcad/shared';

import { RemusKernel } from '../packages/kernel-adapter/src/remus-runtime';
import {
  POST,
  referencePart,
  ROOT
} from './direct-edit-corpus/reference-parts';
import type { Session } from './support/combination-matrix';
import {
  loadProject,
  replayProject,
  validateReplayEditSpec,
  writeArenaFile,
  type ReplayEditSpec
} from './support/replay-project';

/** Saves `document` as an `.openzcad` backup the way the app writes one. */
function saveProject(path: string, document: ProjectDocument): void {
  writeFileSync(
    path,
    JSON.stringify({
      format: 'openzcad-project',
      version: 1,
      document: withoutDerivedProjection(document),
      files: []
    })
  );
}

const UP = { x: 0, y: 0, z: 1 };

describe('loadProject', () => {
  it('inflates the gzip sources of a version 2 backup, as the app restores them', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'openzcad-replay-load-'));
    try {
      const document = createProjectDocument('Gzip sources', toUserId('owner'));
      const source = Buffer.from(
        'ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n'
      );
      const sha256 = createHash('sha256').update(source).digest('hex');
      const path = join(directory, 'gzip.openzcad');
      writeFileSync(
        path,
        JSON.stringify({
          format: 'openzcad-project',
          version: 2,
          document: withoutDerivedProjection(document),
          files: [],
          sources: [
            {
              sha256,
              base64: gzipSync(source).toString('base64'),
              logicalBytes: source.length,
              encoding: 'gzip'
            }
          ]
        })
      );
      const { sources } = await loadProject(path);
      expect(Buffer.from(sources.get(sha256)!)).toEqual(source);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

/**
 * The replay tool on an authored part (reference part C: a plate with a
 * Ø16 boss and an R2 root fillet), saved as an `.openzcad` backup the way
 * the app writes one. No user data.
 */
describe('replayProject', () => {
  let directory: string;
  let projectPath: string;
  let bodyId: string;

  beforeAll(async () => {
    const adapter = await createExactKernelAdapter();
    try {
      const session: Session = {
        adapter,
        deadline: Date.now() + 10 * 60_000
      };
      const part = await referencePart(session, 'C');
      bodyId = part.bodyId;
      directory = mkdtempSync(join(tmpdir(), 'openzcad-replay-'));
      projectPath = join(directory, 'part-c.openzcad');
      saveProject(projectPath, part.document);
    } finally {
      adapter.dispose();
    }
  }, 300_000);

  afterAll(() => {
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  it('rebuilds and reports the bodies and their face census', async () => {
    const report = await replayProject({ projectPath });
    const live = report.bodies.filter((body) => !body.consumed);
    expect(live.map((body) => body.id)).toEqual([bodyId]);
    expect(live[0]!.faces.cylinder).toBeGreaterThanOrEqual(1);
    expect(live[0]!.faces.torus).toBeGreaterThanOrEqual(1);
    expect(live[0]!.volume).toBeGreaterThan(0);
    expect(report.edit).toBeUndefined();
    // The report is plain data.
    expect(JSON.parse(JSON.stringify(report))).toEqual(report);
  }, 300_000);

  it('replays a built edit and exports the pre-edit body', async () => {
    const edit: ReplayEditSpec = {
      op: 'resize-blend',
      face: { surfaceType: 'torus', radius: ROOT },
      value: ROOT + 1
    };
    const arenaPath = join(directory, 'body.arena');
    const report = await replayProject({
      projectPath,
      edit,
      exportArena: arenaPath,
      previewRadii: [ROOT + 0.5, ROOT + 1]
    });
    expect(report.edit).toMatchObject({
      bodyId,
      outcome: 'built',
      message: null,
      kernelRefusal: null,
      command: { kind: 'feature.direct-edit' }
    });
    const before = report.bodies.find((body) => body.id === bodyId)!.volume;
    // A larger concave root blend adds material.
    expect(report.edit!.volumeAfter!).toBeGreaterThan(before);

    // The arena is the exact pre-edit body.
    expect(report.arena!.bytes).toBeGreaterThan(0);
    const kernel = new RemusKernel();
    try {
      const solids = kernel.deserializeSolids(readFileSync(arenaPath));
      expect(solids).toHaveLength(1);
      expect(kernel.volume(solids[0]!, 0.01)).toBeCloseTo(before, 3);
    } finally {
      kernel.free();
    }

    expect(report.preview!.prepareError).toBeUndefined();
    expect(report.preview!.rows.map((row) => row.outcome)).toEqual([
      'built',
      'built'
    ]);
    expect(report.preview!.rows[1]!.volume!).toBeCloseTo(
      report.edit!.volumeAfter!,
      2
    );
  }, 300_000);

  it('reports a refused edit with the kernel refusal and the app sentence', async () => {
    const report = await replayProject({
      projectPath,
      edit: {
        op: 'resize-cylinder',
        face: { surfaceType: 'cylinder', radius: POST.radius },
        // Wider than the 40 × 36 plate the boss stands on.
        value: 30
      }
    });
    expect(report.edit!.outcome).toBe('refused');
    expect(report.edit!.message).toEqual(expect.any(String));
    expect(report.edit!.message!.length).toBeGreaterThan(0);
    expect(report.edit!.featureWarnings.length).toBeGreaterThan(0);
    const refusal = report.edit!.kernelRefusal;
    expect(typeof refusal?.category).toBe('string');
    expect(typeof refusal?.code).toBe('string');
  }, 300_000);

  it('names the candidates when a face selector is ambiguous or empty', async () => {
    await expect(
      replayProject({
        projectPath,
        edit: { op: 'offset-face', face: { surfaceType: 'plane' }, value: 1 }
      })
    ).rejects.toThrow(/faces of body .* match/);
    await expect(
      replayProject({
        projectPath,
        edit: {
          op: 'resize-cylinder',
          face: { surfaceType: 'cylinder', radius: 99 },
          value: 1
        }
      })
    ).rejects.toThrow(/No cylinder face/);
  }, 300_000);

  it('never exports the arena over the project or an existing file', async () => {
    const original = readFileSync(projectPath);
    const edit: ReplayEditSpec = {
      op: 'resize-blend',
      face: { surfaceType: 'torus', radius: ROOT },
      value: ROOT + 1
    };
    // The project, and a symlink to it, either way round.
    await expect(
      replayProject({ projectPath, exportArena: projectPath })
    ).rejects.toThrow(/already exists \(it is the project being replayed\)/);
    const alias = join(directory, 'alias.openzcad');
    symlinkSync(projectPath, alias);
    await expect(
      replayProject({ projectPath, exportArena: alias })
    ).rejects.toThrow(/already exists/);
    await expect(
      replayProject({ projectPath: alias, exportArena: projectPath })
    ).rejects.toThrow(/already exists/);
    expect(readFileSync(projectPath)).toEqual(original);

    // Any other existing file is refused and left as it was.
    const existing = join(directory, 'existing.arena');
    writeFileSync(existing, 'keep');
    await expect(
      replayProject({ projectPath, edit, exportArena: existing })
    ).rejects.toThrow(/already exists; choose a new path or delete/);
    expect(readFileSync(existing, 'utf8')).toBe('keep');

    // A selector that picks no face fails before the arena is written.
    const fresh = join(directory, 'fresh.arena');
    await expect(
      replayProject({
        projectPath,
        edit: { ...edit, face: { surfaceType: 'torus', radius: 99 } },
        exportArena: fresh
      })
    ).rejects.toThrow(/No torus face/);
    expect(existsSync(fresh)).toBe(false);

    // A fresh path is written completely.
    const report = await replayProject({ projectPath, exportArena: fresh });
    expect(report.arena!.path).toBe(fresh);
    expect(report.arena!.bytes).toBeGreaterThan(0);
    expect(readFileSync(fresh).length).toBe(report.arena!.bytes);
  }, 300_000);

  it('gives every default export a fresh file of its own', async () => {
    const output = join(directory, 'replay-output');
    mkdirSync(output);
    const first = await replayProject({
      projectPath,
      exportArena: { directory: output }
    });
    const second = await replayProject({
      projectPath,
      exportArena: { directory: output }
    });
    expect(first.arena!.path).not.toBe(second.arena!.path);
    for (const report of [first, second]) {
      expect(
        report.arena!.path.startsWith(join(realpathSync(output), 'body-'))
      ).toBe(true);
      expect(readFileSync(report.arena!.path).length).toBe(report.arena!.bytes);
    }
  }, 300_000);

  it('refuses an extrude far-cap offset past its depth as the app does, before the kernel', async () => {
    const sketched = addSketchFeature(
      createProjectDocument('Pad', toUserId('user_replay')),
      {
        name: 'Pad sketch',
        planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
        objects: [
          {
            objectKind: 'rectangle',
            width: 20,
            height: 10,
            centerX: 0,
            centerY: 0
          }
        ]
      }
    );
    const sketch = findSketch(sketched.document, sketched.sketchId)!;
    const pad = extrudeSketch(sketched.document, {
      name: 'Pad',
      sketchId: sketched.sketchId,
      distance: 8,
      profiles: [{ all: true, sourceEntityIds: [sketch.objectIds[0]!] }]
    });
    const path = join(directory, 'pad.openzcad');
    saveProject(path, pad.document);
    const farCap = { surfaceType: 'plane', normal: UP };

    const refused = await replayProject({
      projectPath: path,
      edit: { op: 'offset-face', face: farCap, value: -9 }
    });
    expect(refused.edit).toMatchObject({
      route: 'extrude-distance',
      outcome: 'refused',
      refusedBy: 'app-preflight',
      message: 'That distance would leave the extrusion with no depth.',
      kernelRefusal: null,
      volumeAfter: null
    });

    const built = await replayProject({
      projectPath: path,
      edit: { op: 'offset-face', face: farCap, value: -3 }
    });
    expect(built.edit).toMatchObject({
      route: 'extrude-distance',
      outcome: 'built',
      refusedBy: null,
      message: null
    });
    expect(built.edit!.volumeAfter!).toBeCloseTo(20 * 10 * 5, 3);
  }, 300_000);

  it("resizes a primitive cylinder through its radius, with the app's own checks", async () => {
    const path = join(directory, 'post.openzcad');
    saveProject(
      path,
      addPrimitiveFeature(
        createProjectDocument('Post', toUserId('user_replay')),
        {
          name: 'Post',
          primitiveKind: 'cylinder',
          dimensions: { radius: 5, height: 10 }
        }
      )
    );
    const wall = { surfaceType: 'cylinder', radius: 5 };

    const built = await replayProject({
      projectPath: path,
      edit: { op: 'resize-cylinder', face: wall, value: 6 }
    });
    expect(built.edit).toMatchObject({
      route: 'primitive-dimension',
      command: { label: 'Resize Cylinder' },
      outcome: 'built',
      refusedBy: null
    });
    expect(built.edit!.command.kind).not.toBe('feature.direct-edit');
    expect(built.edit!.volumeAfter!).toBeCloseTo(Math.PI * 36 * 10, 1);

    const tooSmall = await replayProject({
      projectPath: path,
      edit: { op: 'resize-cylinder', face: wall, value: 0 }
    });
    expect(tooSmall.edit).toMatchObject({
      outcome: 'refused',
      refusedBy: 'app-preflight',
      message: 'Radius is too small to form valid geometry at this scale.',
      kernelRefusal: null
    });

    const same = await replayProject({
      projectPath: path,
      edit: { op: 'resize-cylinder', face: wall, value: 5 }
    });
    expect(same.edit).toMatchObject({
      outcome: 'unchanged',
      refusedBy: null,
      message: null
    });
  }, 300_000);

  it('loads the fonts sketch text names before rebuilding', async () => {
    const sketched = addSketchFeature(
      createProjectDocument('Label', toUserId('user_replay')),
      {
        name: 'Label sketch',
        planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
        objects: [
          {
            objectKind: 'text',
            text: 'TEXT',
            fontFamily: 'open-sans',
            fontStyle: 'regular',
            size: 20,
            x: 0,
            y: 0
          }
        ]
      }
    );
    const sketch = findSketch(sketched.document, sketched.sketchId)!;
    const label = extrudeSketch(sketched.document, {
      name: 'Raised text',
      sketchId: sketched.sketchId,
      distance: 5,
      profiles: [{ all: true, sourceEntityIds: [sketch.objectIds[0]!] }]
    });
    const path = join(directory, 'label.openzcad');
    saveProject(path, label.document);
    const report = await replayProject({ projectPath: path });
    const live = report.bodies.filter((body) => !body.consumed);
    expect(live.length).toBeGreaterThan(0);
    expect(live.reduce((sum, body) => sum + body.volume, 0)).toBeGreaterThan(0);
    expect(report.warnings.join('\n')).not.toMatch(/font provider/i);
  }, 300_000);

  it('rejects a malformed edit spec before rebuilding', async () => {
    const malformed = (face: unknown, extra: Record<string, unknown> = {}) =>
      ({ op: 'offset-face', face, value: 1, ...extra }) as ReplayEditSpec;
    await expect(
      replayProject({
        projectPath,
        edit: malformed({ surfaceType: 'plane', nearest: { x: 5, y: 3 } })
      })
    ).rejects.toThrow(/"face\.nearest\.z" must be a finite number/);
    expect(() =>
      validateReplayEditSpec(
        malformed({ surfaceType: 'plane', normal: { x: 0, y: 0, z: NaN } })
      )
    ).toThrow(/"face\.normal\.z" must be a finite number/);
    expect(() =>
      validateReplayEditSpec(malformed({ surfaceType: 'planar' }))
    ).toThrow(/"face\.surfaceType" must be one of/);
    expect(() =>
      validateReplayEditSpec(
        malformed({ surfaceType: 'plane', nearst: { x: 0, y: 0, z: 0 } })
      )
    ).toThrow(/unknown face key\(s\) nearst/);
    expect(() =>
      validateReplayEditSpec(
        malformed({ surfaceType: 'plane' }, { op: 'move' })
      )
    ).toThrow(/"op" must be one of/);
    expect(() =>
      validateReplayEditSpec(
        malformed({ surfaceType: 'plane' }, { value: Number.POSITIVE_INFINITY })
      )
    ).toThrow(/"value" must be a finite number/);
    expect(() =>
      validateReplayEditSpec(
        malformed({ surfaceType: 'plane' }, { value: undefined })
      )
    ).toThrow(/"value" must be a finite number/);
    expect(() =>
      validateReplayEditSpec({
        op: 'resize-cylinder',
        face: { surfaceType: 'plane' },
        value: 1
      })
    ).toThrow(/resize-cylinder needs a cylinder face/);
  }, 300_000);

  it('refuses a cylinder resize that breaks a downstream fillet, as the app does', async () => {
    // A hash-only (legacy) rim fillet cannot find its edges again once the
    // radius changes the rims' hashes. The rebuild then stands the bare
    // cylinder in under the fillet's body id, which the app refuses by
    // validating every feature the radius edit affects.
    const post = addPrimitiveFeature(
      createProjectDocument('Legacy rim', toUserId('user_replay')),
      {
        name: 'Cyl',
        primitiveKind: 'cylinder',
        dimensions: { radius: 4.6, height: 28 }
      }
    );
    const adapter = await createExactKernelAdapter();
    let edgeHashes: number[];
    try {
      const derived = await adapter.syncDocument(post);
      edgeHashes = (
        derived.bodyRepresentations[post.bodyOrder.at(-1)!]?.topology?.edges ??
        []
      )
        .filter((edge) => edge.displayRole !== 'seam')
        .map((edge) => edge.hash);
    } finally {
      adapter.dispose();
    }
    const filleted = filletEdges(post, {
      name: 'Legacy fillet',
      targetBodyId: post.bodyOrder.at(-1)!,
      edgeHashes,
      size: 1
    });
    const path = join(directory, 'legacy-rim.openzcad');
    saveProject(path, filleted.document);

    const report = await replayProject({
      projectPath: path,
      edit: {
        op: 'resize-cylinder',
        face: { surfaceType: 'cylinder', radius: 4.6 },
        value: 6.4
      }
    });
    expect(report.edit).toMatchObject({
      bodyId: filleted.bodyId,
      route: 'primitive-dimension',
      outcome: 'refused',
      refusedBy: 'rebuild'
    });
    expect(report.edit!.message).toMatch(/Legacy fillet/);
  }, 300_000);

  it('never exports over the project through a hard link', async () => {
    const original = readFileSync(projectPath);
    const linked = join(directory, 'linked.arena');
    linkSync(projectPath, linked);
    await expect(
      replayProject({ projectPath, exportArena: linked })
    ).rejects.toThrow(/already exists/);
    await expect(
      replayProject({ projectPath: linked, exportArena: projectPath })
    ).rejects.toThrow(/already exists/);
    expect(readFileSync(projectPath)).toEqual(original);
  }, 300_000);

  it('validates an edit given as null instead of exporting as if none were given', async () => {
    const fresh = join(directory, 'null-edit.arena');
    await expect(
      replayProject({
        projectPath,
        edit: null as unknown as ReplayEditSpec,
        exportArena: fresh
      })
    ).rejects.toThrow(/Edit spec: must be a JSON object/);
    expect(existsSync(fresh)).toBe(false);
  }, 300_000);

  it('refuses a nearest point too far out to rank faces by', async () => {
    const far = 1.7e308;
    await expect(
      replayProject({
        projectPath,
        edit: {
          op: 'offset-face',
          face: { surfaceType: 'plane', nearest: { x: far, y: far, z: far } },
          value: 1
        }
      })
    ).rejects.toThrow(/too far out to rank faces/);
  }, 300_000);

  it("keeps each concurrent replay's sketch fonts", async () => {
    const textProject = (name: string, fontFamily: string) => {
      const sketched = addSketchFeature(
        createProjectDocument(name, toUserId('user_replay')),
        {
          name: `${name} sketch`,
          planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
          objects: [
            {
              objectKind: 'text',
              text: 'TEXT',
              fontFamily,
              fontStyle: 'regular',
              size: 20,
              x: 0,
              y: 0
            }
          ]
        }
      );
      const sketch = findSketch(sketched.document, sketched.sketchId)!;
      const path = join(directory, `${name}.openzcad`);
      saveProject(
        path,
        extrudeSketch(sketched.document, {
          name: 'Raised text',
          sketchId: sketched.sketchId,
          distance: 5,
          profiles: [{ all: true, sourceEntityIds: [sketch.objectIds[0]!] }]
        }).document
      );
      return path;
    };
    const reports = await Promise.all([
      replayProject({ projectPath: textProject('sans', 'open-sans') }),
      replayProject({ projectPath: textProject('serif', 'lora') })
    ]);
    for (const report of reports) {
      const live = report.bodies.filter((body) => !body.consumed);
      expect(live.reduce((sum, body) => sum + body.volume, 0)).toBeGreaterThan(
        0
      );
      expect(report.warnings.join('\n')).not.toMatch(/font/i);
    }
  }, 300_000);

  it('never exports over the project through a symlinked directory and ..', async () => {
    // projects/sub/../part.openzcad is the project; exports/link points at
    // projects/sub, so exports/link/../part.openzcad names the project
    // while reading lexically as exports/part.openzcad.
    const projects = join(directory, 'projects');
    mkdirSync(join(projects, 'sub'), { recursive: true });
    const project = join(projects, 'part.openzcad');
    writeFileSync(project, readFileSync(projectPath));
    const exportsDir = join(directory, 'exports');
    mkdirSync(exportsDir);
    symlinkSync(join(projects, 'sub'), join(exportsDir, 'link'));
    const original = readFileSync(project);
    await expect(
      replayProject({
        projectPath: project,
        exportArena: `${exportsDir}/link/../part.openzcad`
      })
    ).rejects.toThrow(/already exists/);
    expect(readFileSync(project)).toEqual(original);
  }, 300_000);

  it('creates the arena exclusively, whatever the path check saw', () => {
    // Links to the input appearing at the destination after the path check
    // (the race), simulated by calling the write step directly.
    const project = join(directory, 'raced.openzcad');
    writeFileSync(project, readFileSync(projectPath));
    const original = readFileSync(project);
    const arena = Uint8Array.of(1, 2, 3);
    const hardLink = join(directory, 'raced-hard.arena');
    linkSync(project, hardLink);
    const symlink = join(directory, 'raced-symlink.arena');
    symlinkSync(project, symlink);
    const linkDir = join(directory, 'raced-dir');
    mkdirSync(join(directory, 'raced-sub'));
    symlinkSync(join(directory, 'raced-sub'), linkDir);
    for (const destination of [
      project,
      hardLink,
      symlink,
      `${linkDir}/../raced.openzcad`
    ])
      expect(() => writeArenaFile(destination, arena)).toThrow(
        /already exists; choose a new path or delete the old arena/
      );
    expect(readFileSync(project)).toEqual(original);

    // An unrelated existing file is left as it was.
    const other = join(directory, 'other.arena');
    writeFileSync(other, 'previous arena');
    expect(() => writeArenaFile(other, arena)).toThrow(/already exists/);
    expect(readFileSync(other, 'utf8')).toBe('previous arena');

    // A write that fails after the exclusive create leaves no partial file.
    const failed = join(directory, 'raced-failed.arena');
    expect(() => writeArenaFile(failed, 42 as unknown as Uint8Array)).toThrow();
    expect(existsSync(failed)).toBe(false);

    // A fresh path is written completely, with the umask's permissions.
    const fresh = join(directory, 'raced-fresh.arena');
    writeArenaFile(fresh, arena);
    expect(new Uint8Array(readFileSync(fresh))).toEqual(arena);
    let mask: number | null = null;
    try {
      mask = process.umask();
    } catch {
      // Worker threads cannot read the umask.
    }
    if (mask !== null) expect(statSync(fresh).mode & 0o777).toBe(0o666 & ~mask);
  });
});
