import type {
  GeometryBodyRepresentation,
  ProjectDocument,
  UserId
} from '@openzcad/shared';
import type { GeometryWorkerApi } from '../hooks/useGeometryWorker';
import {
  buildPublicModel,
  movePublicAssembly,
  requireBuilt
} from './buildPublicModel';
import { assemblyRecipes } from './assemblyRecipes';
import type { DemoSeed } from './demos';
import type { ModelValues, PublicModel } from './publicModels';

export interface LiveJob {
  model: PublicModel;
  values: ModelValues;
  owner: UserId;
}

/** What the page draws: solids built at `values`, not yet analyzed. */
export interface LiveFrame {
  values: ModelValues;
  document: ProjectDocument;
  bodies: GeometryBodyRepresentation[];
}

/** The settled result: a complete solid to export and open, or why not. */
export type LiveBuild = Pick<LiveJob, 'values' | 'owner'> &
  ({ seed: DemoSeed } | { error: string });

interface LiveHost {
  /** Read per build, so a restarted worker is picked up. */
  geometry: () => Pick<GeometryWorkerApi, 'syncOnce' | 'previewGeometry'>;
  onFrame: (frame: LiveFrame) => void;
  onBuilt: (build: LiveBuild) => void;
}

/**
 * Rebuilds a library model as its settings move. One build runs at a time and
 * the newest settings are always next, so a slider shows as many real solids
 * as this device can build, never a queue of old ones. A frame already under
 * way is drawn when it lands: dropping it for every later value would leave
 * the model still until the slider stopped. The full analysis that exports
 * need runs only for settings nothing has replaced.
 */
export function createLiveModelBuild({ geometry, onFrame, onBuilt }: LiveHost) {
  const life = new AbortController();
  let exact = new AbortController();
  let wanted: LiveJob | null = null;
  let running = false;
  let last: { job: LiveJob; seed: DemoSeed } | null = null;

  async function build(
    { model, values, owner }: LiveJob,
    settled: AbortSignal
  ) {
    const readAsset = (path: string) => fetch(path, { signal: life.signal });
    async function draw(document: ProjectDocument) {
      const ready = await geometry().previewGeometry(document, {
        deferTopology: true,
        signal: life.signal
      });
      requireBuilt(ready.featureWarnings);
      // Nothing is wanted once a setting is out of range.
      if (wanted)
        onFrame({
          values,
          document,
          bodies: Object.values(ready.bodyRepresentations).filter(
            (body) => !body.consumed
          )
        });
      settled.throwIfAborted();
    }
    const marked =
      model.category === 'Assemblies' &&
      assemblyRecipes[model.slug]().some((part) => part.mark);
    if (marked) {
      const draft = async (document: ProjectDocument) => {
        await draw(document);
        return document.derived;
      };
      await buildPublicModel(model, values, owner, draft, readAsset, true);
    }
    return buildPublicModel(
      model,
      values,
      owner,
      async (document, complete) => {
        if (!complete)
          return geometry().syncOnce(document, undefined, undefined, {
            signal: life.signal
          });
        if (!marked) await draw(document);
        return geometry().syncOnce(document, undefined, undefined, {
          signal: settled
        });
      },
      readAsset
    );
  }

  async function run() {
    if (running) return;
    running = true;
    while (wanted) {
      const job: LiveJob = wanted;
      const { values, owner } = job;
      exact = new AbortController();
      let result: LiveBuild;
      try {
        const seed = await build(job, exact.signal);
        requireComplete(job.model, seed);
        result = { values, owner, seed };
      } catch (e) {
        result = {
          values,
          owner,
          error: e instanceof Error ? e.message : 'Could not build this model.'
        };
      }
      // A failure on the way to newer settings says nothing about them.
      if (wanted !== job) continue;
      wanted = null;
      if ('seed' in result) last = { job, seed: result.seed };
      onBuilt(result);
    }
    running = false;
  }

  /** Moving a joint only poses the solids already built. */
  function pose(job: LiveJob): boolean {
    if (
      !last ||
      job.model.category !== 'Assemblies' ||
      last.job.model !== job.model ||
      last.job.owner !== job.owner ||
      !job.model.fields.every(
        (f) => f.motion || last?.job.values[f.key] === job.values[f.key]
      )
    )
      return false;
    const { values, owner } = job;
    wanted = null;
    try {
      const seed = movePublicAssembly(last.seed, Number(values.position));
      const { document } = seed;
      onFrame({
        values,
        document,
        bodies: Object.values(document.derived.bodyRepresentations).filter(
          (body) => !body.consumed
        )
      });
      onBuilt({ values, owner, seed });
    } catch {
      onBuilt({ values, owner, error: 'Could not set this position.' });
    }
    return true;
  }

  return {
    request(job: LiveJob) {
      if (life.signal.aborted) return;
      exact.abort();
      if (pose(job)) return;
      wanted = job;
      void run();
    },
    /** Stops for settings that cannot be built. */
    cancel() {
      wanted = null;
      exact.abort();
    },
    /** Forgets the last solids, so a retry builds every part again. */
    reset() {
      last = null;
    },
    dispose() {
      wanted = null;
      exact.abort();
      life.abort();
    }
  };
}

function requireComplete(model: PublicModel, { document }: DemoSeed) {
  const bodies = Object.values(document.derived.bodyRepresentations).filter(
    (body) => !body.consumed
  );
  if (model.category !== 'Assemblies') {
    if (bodies.length !== 1)
      throw new Error('This part needs one complete solid.');
    return;
  }
  const parts = document.assembly?.components;
  const ids = new Set(parts?.map((part) => part.bodyId));
  if (
    !parts ||
    parts.length < 2 ||
    parts.length !== ids.size ||
    ids.size !== bodies.length ||
    bodies.some((body) => !ids.has(body.bodyId) || !body.exportableStep)
  )
    throw new Error('Every component needs a complete solid.');
}
