import type { FaceGeometry } from '@openzcad/shared';
import type { MeasuredBodyCacheEntry } from './exact-history-cache';
import type { PersistedBodyMeasurement } from './exact-session-snapshot';
import { withFaceGeometryMemo } from './exact-measure';
import { withSyncReadMemo, type SyncReadMemo } from './exact-sync-memo';
import type { MeasuredShape, PreparedShapeMeasurement } from './exact-types';
import type { RemusKernel } from './remus-runtime';
import { meshSignedVolume } from './solid-volume';

/** A measurement stage's progress report; returns its completion. */
export type MeasurementStageReporter = (name: string) => () => void;

const NO_REPORT = () => {};

/**
 * Where a body's measurement reports its stages. The analysis jobs a
 * measurement prepares report through it whenever they run, so a deferred
 * job reports to the sync that runs it, never to the one that prepared it
 * (whose rebuild has long been published as ready).
 */
export class MeasurementStageSink {
  private reporter: MeasurementStageReporter | undefined;

  /** Hand this to `prepareShapeMeasurement` as its `onStage`. */
  readonly report: MeasurementStageReporter = (name) =>
    this.reporter?.(name) ?? NO_REPORT;

  attach(reporter: MeasurementStageReporter | undefined): void {
    this.reporter = reporter;
  }
}

/** What a completed measurement is cached under, besides the shape. */
export type MeasuredBodyKey = Omit<
  MeasuredBodyCacheEntry,
  'measured' | 'bytes' | 'displayMeshClosed'
>;

/**
 * W01 S3: one body's measurement split at the point where its display
 * geometry, picking topology, bounds and validation are final, with its
 * analysis jobs (exact volume, imported-feature recognition, the opening and
 * planar distance proofs) still to run.
 *
 * Both paths run the analysis here: an eager sync runs it at once, and a
 * deferred one keeps this object with the body's handles until a later sync
 * reaches the body. The jobs are the very closures the measurement
 * prepared, run in their order against the same handles, under a read memo
 * that only ever answers with values the kernel returned for those handles
 * (`exact-sync-memo.ts`), so the result is what the eager path produces.
 *
 * Each job runs synchronously and is counted only once it returned, so a
 * cancellation between jobs resumes at the next one; a job that throws fails
 * the sync, and the adapter then drops the history cache and this with it.
 */
export class DeferredBodyAnalysis {
  private next = 0;
  private completed: MeasuredShape | null = null;

  constructor(
    readonly key: MeasuredBodyKey,
    private readonly prepared: PreparedShapeMeasurement,
    private readonly stages: MeasurementStageSink,
    private readonly scope: {
      readonly kernel: RemusKernel;
      readonly faces: readonly number[];
      readonly faceGeometry: Map<number, FaceGeometry | undefined>;
    }
  ) {}

  private estimate: number | undefined;

  /**
   * The enclosed volume of the display mesh, in cubic document units: the
   * estimate a pending body publishes. Never an input to anything exact.
   */
  get volumeEstimate(): number {
    this.estimate ??= Math.abs(
      meshSignedVolume(
        this.prepared.geometry.vertices,
        this.prepared.geometry.indices
      )
    );
    return this.estimate;
  }

  /** The display geometry, final already; its topology gains the analysis. */
  get geometry(): PreparedShapeMeasurement['geometry'] {
    return this.prepared.geometry;
  }

  get kernel(): RemusKernel {
    return this.scope.kernel;
  }

  /**
   * Runs the remaining jobs and returns the complete measurement.
   * `beforeJob` yields and throws a cancellation; `readMemo` is the running
   * sync's memo for the same kernel.
   */
  async run(
    readMemo: SyncReadMemo,
    report: MeasurementStageReporter | undefined,
    beforeJob: () => Promise<void>
  ): Promise<MeasuredShape> {
    if (this.completed) return this.completed;
    this.stages.attach(report);
    try {
      const jobs = this.prepared.analysis;
      while (this.next < jobs.length) {
        await beforeJob();
        const job = jobs[this.next]!;
        withSyncReadMemo(readMemo, () =>
          withFaceGeometryMemo(
            this.scope.kernel,
            this.scope.faces,
            job,
            this.scope.faceGeometry
          )
        );
        this.next += 1;
      }
    } finally {
      this.stages.attach(undefined);
    }
    this.completed = this.prepared.complete();
    return this.completed;
  }

  /**
   * Completes with the measurement a restored session was captured with
   * instead of running the jobs: its analysis written where the jobs would
   * have written it. The caller has matched it to these inputs and to the
   * captured projection.
   */
  serve(stored: PersistedBodyMeasurement): MeasuredShape {
    if (this.completed) return this.completed;
    const geometry = this.prepared.geometry;
    Object.assign(geometry.topology, structuredClone(stored.topology));
    this.completed = { ...geometry, volume: stored.volume };
    return this.completed;
  }
}
