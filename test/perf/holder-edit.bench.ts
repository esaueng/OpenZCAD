/**
 * Drilled holder parameter edits (performance audit 52c94735, finding 4).
 * Not part of CI's suites: run deliberately, on a quiet machine:
 *
 *   HOLDER_PERF_RUN=1 pnpm exec vitest run \
 *     --config test/perf/holder-edit.config.ts
 *
 * Imports the tracked synthetic holder STEP, applies the opening and
 * mounting-hole proposals the assistant verifies, then times successive
 * `opening_width` edits in one warm exact adapter: each is the complete
 * `syncDocument` a committed edit costs, broken into its feature and
 * measurement stages and the kernel methods inside it.
 *
 * Environment:
 * - HOLDER_PERF_SAMPLES: edits, default 8 (values alternate around 44).
 * - HOLDER_PERF_OUT: JSONL file to append the summary to (stage and
 *   kernel-method medians, and the last edit's cache event).
 * - HOLDER_PERF_TRACE: comma-separated kernel methods whose call sites are
 *   tallied too, e.g. `volume,validateSolidDetailed`.
 */
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { createGrowingHolderProposal } from '@openzcad/ai-contracts';
import {
  CommandManager,
  commandFactories,
  commandsForCadPatch,
  createGrowingHolderHoleProposal
} from '@openzcad/command-system';
import { createProjectDocument, setParameter } from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type RebuildCacheEvent
} from '@openzcad/kernel-adapter/exact';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import type { RebuildProgress } from '../../packages/kernel-adapter/src/rebuild-progress';
import {
  RemusKernel,
  loadRemusTranslators
} from '../../packages/kernel-adapter/src/remus-runtime';
import { hostSnapshot } from '../../scripts/perf-host.mjs';

const run = process.env.HOLDER_PERF_RUN === '1';
const samples = Number(process.env.HOLDER_PERF_SAMPLES ?? 8);
const out = process.env.HOLDER_PERF_OUT;

const selection = { featureIds: [], bodyIds: [], topologies: [] };

interface Tally {
  ms: number;
  calls: number;
}
const kernelCalls = new Map<string, Tally>();
/** HOLDER_PERF_TRACE: kernel methods whose call sites are tallied. */
const traceMethods = new Set(
  (process.env.HOLDER_PERF_TRACE ?? '').split(',').filter(Boolean)
);
const callSites = new Map<string, Tally>();
/** Open rebuild stages, innermost last; kernel time is charged to it. */
const openStages: string[] = [];
let depth = 0;

/** Times every outermost synchronous `RemusKernel` call. Returns the undo. */
function instrumentKernel(): () => void {
  const proto = RemusKernel.prototype as unknown as Record<string, unknown>;
  const originals = new Map<string, PropertyDescriptor>();
  for (const name of Object.getOwnPropertyNames(proto)) {
    if (name === 'constructor' || name === 'free') continue;
    const descriptor = Object.getOwnPropertyDescriptor(proto, name);
    if (!descriptor || typeof descriptor.value !== 'function') continue;
    const original = descriptor.value as (...args: unknown[]) => unknown;
    originals.set(name, descriptor);
    Object.defineProperty(proto, name, {
      ...descriptor,
      value(this: unknown, ...args: unknown[]) {
        if (depth > 0) return original.apply(this, args);
        depth += 1;
        const start = performance.now();
        try {
          return original.apply(this, args);
        } finally {
          depth -= 1;
          const key = `${openStages.at(-1) ?? '(none)'} :: ${name}`;
          const tally = kernelCalls.get(key) ?? { ms: 0, calls: 0 };
          tally.ms += performance.now() - start;
          tally.calls += 1;
          kernelCalls.set(key, tally);
          if (traceMethods.has(name)) {
            const site = (new Error().stack ?? '')
              .split('\n')
              .slice(3, 9)
              .map((line) => line.trim().replace(/\(.*\/src\//, '('))
              .join(' < ');
            const traced = callSites.get(`${key} @ ${site}`) ?? {
              ms: 0,
              calls: 0
            };
            traced.ms += performance.now() - start;
            traced.calls += 1;
            callSites.set(`${key} @ ${site}`, traced);
          }
        }
      }
    });
  }
  return () => {
    for (const [name, descriptor] of originals)
      Object.defineProperty(proto, name, descriptor);
  };
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? NaN;
};

it.skipIf(!run)(
  'times opening_width edits on the drilled synthetic holder',
  { timeout: 1_800_000 },
  async () => {
    await loadRemusTranslators();
    const cacheEvents: RebuildCacheEvent[] = [];
    const adapter = await createExactKernelAdapter({
      measurementCacheDiagnostics: true,
      onRebuildCacheEvent: (event) => cacheEvents.push(event)
    });
    try {
      const stepText = readFileSync(
        fileURLToPath(
          new URL(
            '../fixtures/hammer-holder/synthetic-holder.step',
            import.meta.url
          )
        ),
        'utf8'
      );
      const manager = new CommandManager(
        createProjectDocument('Holder perf', toUserId('user_holder_perf'))
      );
      manager.execute(
        commandFactories.importStep({
          name: 'Holder',
          artifactId: 'holder',
          sourceName: 'synthetic-holder.step',
          stepText
        })
      );
      let document: ProjectDocument = {
        ...manager.document,
        derived: await adapter.syncDocument(manager.document)
      };
      const apply = async (
        proposal: Parameters<typeof commandsForCadPatch>[1] | null,
        label: string
      ) => {
        expect(proposal, label).not.toBeNull();
        const next = new CommandManager(document);
        next.runTransaction(label, commandsForCadPatch(document, proposal!));
        document = {
          ...next.document,
          derived: await adapter.syncDocument(next.document)
        };
        expect(document.derived.warnings, label).toEqual([]);
      };
      await apply(
        createGrowingHolderProposal(document, selection),
        'Parameterize the opening'
      );
      await apply(
        createGrowingHolderHoleProposal(document, selection),
        'Parameterize the mounting holes'
      );

      const restore = instrumentKernel();
      const edits: {
        value: number;
        ms: number;
        stages: Record<string, number>;
        kernel: Record<string, Tally>;
        cache: RebuildCacheEvent | undefined;
      }[] = [];
      try {
        for (let index = 0; index < samples; index += 1) {
          const value = 44 + (index % 2 === 0 ? 4 : -4) + index * 0.5;
          const candidate = setParameter(document, {
            name: 'opening_width',
            expression: String(value)
          });
          const stages: Record<string, number> = {};
          kernelCalls.clear();
          const start = performance.now();
          const derived = await adapter.syncDocument(
            candidate,
            (progress: RebuildProgress) => {
              const key = `${progress.stage}:${progress.name}`;
              if (progress.status === 'started') {
                openStages.push(key);
                return;
              }
              const open = openStages.lastIndexOf(key);
              if (open >= 0) openStages.splice(open, 1);
              stages[key] = (stages[key] ?? 0) + (progress.durationMs ?? 0);
            }
          );
          const ms = performance.now() - start;
          expect(derived.warnings).toEqual([]);
          expect(derived.exportableBodyIds).toHaveLength(1);
          document = { ...candidate, derived };
          edits.push({
            value,
            ms,
            stages,
            kernel: Object.fromEntries(kernelCalls),
            cache: cacheEvents.at(-1)
          });
        }
      } finally {
        restore();
      }
      const stageNames = new Set(edits.flatMap((e) => Object.keys(e.stages)));
      const stageMedians: Record<string, number> = {};
      for (const name of stageNames) {
        const ms = Number(
          median(edits.map((e) => e.stages[name] ?? 0)).toFixed(1)
        );
        if (ms >= 0.5) stageMedians[name] = ms;
      }
      const methods = new Set(edits.flatMap((e) => Object.keys(e.kernel)));
      const kernelMedians = [...methods]
        .map((name) => ({
          method: name,
          ms: Number(
            median(edits.map((e) => e.kernel[name]?.ms ?? 0)).toFixed(1)
          ),
          calls: median(edits.map((e) => e.kernel[name]?.calls ?? 0))
        }))
        .filter((entry) => entry.ms >= 0.5)
        .sort((a, b) => b.ms - a.ms);
      const summary = {
        host: hostSnapshot() as unknown,
        samples,
        editMs: edits.map((e) => Number(e.ms.toFixed(1))),
        medianMs: Number(median(edits.map((e) => e.ms)).toFixed(1)),
        stageMedians,
        kernelMedians,
        cache: edits.at(-1)?.cache,
        ...(traceMethods.size
          ? {
              callSites: [...callSites]
                .sort((a, b) => b[1].ms - a[1].ms)
                .map(([site, { ms, calls }]) => ({
                  site,
                  ms: Number((ms / samples).toFixed(1)),
                  calls: calls / samples
                }))
            }
          : {})
      };
      console.log(JSON.stringify(summary, null, 2));
      if (out) {
        mkdirSync(dirname(out), { recursive: true });
        appendFileSync(out, `${JSON.stringify(summary)}\n`);
      }
    } finally {
      adapter.dispose();
    }
  }
);
