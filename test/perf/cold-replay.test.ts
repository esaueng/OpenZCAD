/**
 * COLD_REPLAY_OUT=replay.jsonl pnpm exec vitest run --config test/perf/cold-replay.config.ts
 *
 * Node, fresh adapters with initialized WASM. COLD_REPLAY_OUT appends JSONL.
 * Set CAD_PERF_BASELINE_ROOT to an earlier source tree for alternating pairs,
 * COLD_REPLAY_SAMPLES for repetitions, OFFSET=0 to omit 20 height adjustments,
 * N for the resize count. Run COLD_REPLAY_PROFILE=1 separately for method costs.
 */
import { appendFileSync, writeSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { expect, it } from 'vitest';
import { directEditBody } from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import { createExactKernelAdapter as control } from '../../packages/kernel-adapter/src/exact';
import { RemusKernel } from '../../packages/kernel-adapter/src/remus-runtime';
import {
  requireExactBody,
  type DerivedState,
  type ProjectDocument
} from '@openzcad/shared';
import {
  filletedUnion,
  longFilletedUnion,
  JUNCTION_FILLET_DISCLOSURE,
  unionEndFace
} from '../support/filleted-union';

function instrument() {
  const methods: Record<string, { calls: number; ms: number }> = {};
  const proto = RemusKernel.prototype;
  const originals = new Map<string, PropertyDescriptor>();
  if (process.env.COLD_REPLAY_PROFILE === '1') {
    for (const name of Object.getOwnPropertyNames(proto)) {
      const descriptor = Object.getOwnPropertyDescriptor(proto, name);
      if (name === 'constructor' || typeof descriptor?.value !== 'function')
        continue;
      const original = descriptor.value as (...args: unknown[]) => unknown;
      originals.set(name, descriptor);
      Object.defineProperty(proto, name, {
        ...descriptor,
        value(this: RemusKernel, ...args: unknown[]) {
          const start = performance.now();
          try {
            return original.apply(this, args);
          } finally {
            const entry = (methods[name] ??= { calls: 0, ms: 0 });
            entry.ms += performance.now() - start;
            entry.calls++;
          }
        }
      });
    }
  }
  return () => {
    for (const [name, descriptor] of originals)
      Object.defineProperty(proto, name, descriptor);
    return Object.fromEntries(
      Object.entries(methods).sort((a, b) => b[1].ms - a[1].ms)
    );
  };
}

function comparable({ updatedAt: _time, ...derived }: DerivedState) {
  return {
    ...derived,
    bodyRepresentations: Object.entries(derived.bodyRepresentations).map(
      ([id, { projectionRevision: _revision, ...body }]) => [id, body]
    )
  };
}

it.skipIf(!process.env.COLD_REPLAY)(
  'replays the rounded junction and commits a 2 mm end face offset',
  async () => {
    const count = Number(process.env.N ?? 10);
    const samples = Number(process.env.COLD_REPLAY_SAMPLES ?? 1);
    if (!Number.isSafeInteger(count) || count < 0)
      throw new Error('N must be a nonnegative integer.');
    if (!Number.isSafeInteger(samples) || samples < 1)
      throw new Error('COLD_REPLAY_SAMPLES must be a positive integer.');
    const author = await createExactKernelAdapter();
    const model = await (
      process.env.OFFSET === '0' ? filletedUnion : longFilletedUnion
    )(author).finally(() => author.dispose());
    const wall = model.body.topology!.faces.find(
      (f) =>
        f.reference?.lineageName ===
        'boolean.face.operand.0.primitive.cylinder.face.wall'
    )!;
    let document = model.document;
    let radius = 6;
    for (let i = 0; i < count; i++) {
      const sourceRadius = radius;
      radius = 6 + 0.3 * (1 + (i % 4));
      document = directEditBody(document, {
        name: 'Resize Cylinder ' + i,
        targetBodyId: model.bodyId,
        operation: {
          kind: 'resize-cylindrical-face',
          faceHash: wall.hash,
          faceReference: wall.reference,
          sourceRadius,
          sourceAxisStart: wall.geometry!.axisStart!,
          sourceAxisEnd: wall.geometry!.axisEnd!,
          concavity: 'boss',
          radius
        }
      }).document;
    }
    let edit: ProjectDocument | undefined;
    let expected: unknown;
    const versions = process.env.CAD_PERF_BASELINE_ROOT
      ? ['control', 'candidate']
      : ['candidate'];
    for (let sample = 0; sample < samples; sample++) {
      for (const version of versions) {
        const create =
          version === 'control' ? control : createExactKernelAdapter;
        const adapter = await create();
        const sync = (doc: ProjectDocument) =>
          adapter.syncDocument(doc, undefined, undefined, undefined, {
            lineageDemand: []
          });
        try {
          const finish = instrument();
          const start = performance.now();
          let methods;
          let cold;
          let replayMs;
          try {
            cold = await sync(document);
            replayMs = performance.now() - start;
          } finally {
            methods = finish();
          }
          expect(cold.warnings).toEqual([JUNCTION_FILLET_DISCLOSURE]);
          const body = requireExactBody(
            cold.bodyRepresentations[model.bodyId]!
          );
          expect(
            body.topology!.faces.some((f) => f.geometry?.radius === radius)
          ).toBe(true);
          const end = unionEndFace(body);
          edit ??= directEditBody(
            { ...document, derived: cold },
            {
              name: 'Offset end',
              targetBodyId: model.bodyId,
              operation: {
                kind: 'offset-face',
                faceHash: end.hash,
                faceReference: end.reference,
                sourceSurfaceType: 'plane',
                sourceArea: end.geometry!.area,
                sourceCenter: end.geometry!.center,
                sourceNormal: end.geometry!.normal!,
                offset: 2
              }
            }
          ).document;
          const editStart = performance.now();
          const edited = await sync(edit);
          const editMs = performance.now() - editStart;
          expect(edited.warnings).toEqual(cold.warnings);
          const after = requireExactBody(
            edited.bodyRepresentations[model.bodyId]!
          );
          expect(unionEndFace(after).geometry!.center.x).toBeCloseTo(
            end.geometry!.center.x + 2,
            9
          );
          expect(after.volume).toBeGreaterThan(body.volume);
          const actual = [comparable(cold), comparable(edited)];
          expected ??= actual;
          expect(
            isDeepStrictEqual(actual, expected),
            'Cold and edited publications including mesh buffers must match'
          ).toBe(true);
          const line =
            JSON.stringify({
              version,
              sample,
              features: document.featureOrder.length,
              replayMs,
              editMs,
              volume: body.volume,
              editedVolume: after.volume,
              methods
            }) + '\n';
          if (process.env.COLD_REPLAY_OUT)
            appendFileSync(process.env.COLD_REPLAY_OUT, line);
          else writeSync(1, line);
        } finally {
          adapter.dispose();
        }
      }
      versions.reverse();
    }
  }
);
