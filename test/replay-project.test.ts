import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { withoutDerivedProjection } from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';

import { RemusKernel } from '../packages/kernel-adapter/src/remus-runtime';
import {
  POST,
  referencePart,
  ROOT
} from './direct-edit-corpus/reference-parts';
import type { Session } from './support/combination-matrix';
import { replayProject, type ReplayEditSpec } from './support/replay-project';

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
      writeFileSync(
        projectPath,
        JSON.stringify({
          format: 'openzcad-project',
          version: 1,
          document: withoutDerivedProjection(part.document),
          files: []
        })
      );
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
});
