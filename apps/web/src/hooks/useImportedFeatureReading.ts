import { useEffect, useRef, useState } from 'react';
import type {
  BodyId,
  ImportedFeatureReading,
  ProjectDocument
} from '@openzcad/shared';
import { recognitionCacheKey } from './useImportedFaceRecognition';
import type { GeometryWorkerApi } from './useGeometryWorker';

export interface ImportedFeatureQuery {
  bodyId: BodyId;
  faceHash: number;
  topologyId?: string;
}

export interface UseImportedFeatureReading {
  /** The cached reading for this face, when a query already answered. */
  reading: ImportedFeatureReading | null;
  /** True while the worker is reading this face. */
  pending: boolean;
  /** The worker's transport failure, when the query itself errored. */
  error: string | null;
}

/**
 * The feature Remus's feature model reads at one selected face of an
 * imported body, for the feature panel.
 *
 * Lazy and cached like {@link useImportedFaceRecognition}: nothing queries
 * until the panel shows a selected imported face, and each (body, face)
 * answers at most once per document version, in the caller-owned map.
 * Display-only: the edit the panel commits carries its own copy of the
 * reading (`expect`), which the kernel checks again on every rebuild.
 */
export function useImportedFeatureReading(
  worker: Pick<GeometryWorkerApi, 'readImportedFeature'> | null | undefined,
  document: ProjectDocument | null,
  query: ImportedFeatureQuery | null,
  cache: Map<string, ImportedFeatureReading> | null | undefined
): UseImportedFeatureReading {
  const key =
    query && document
      ? `${document.projectId}:${document.version}:${recognitionCacheKey(
          query.bodyId,
          query.faceHash,
          query.topologyId
        )}`
      : null;
  const cached = key && cache ? (cache.get(key) ?? null) : null;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef<string | null>(null);

  useEffect(() => {
    if (!query || !document || !key || !cache || !worker || cache.has(key)) {
      inFlight.current = null;
      setPending(false);
      setError(null);
      return;
    }
    if (inFlight.current === key) {
      return;
    }
    inFlight.current = key;
    setPending(true);
    setError(null);
    let cancelled = false;
    void worker
      .readImportedFeature({
        document,
        bodyId: query.bodyId,
        faceHash: query.faceHash,
        ...(query.topologyId !== undefined
          ? { topologyId: query.topologyId }
          : {})
      })
      .then((reading) => {
        if (cancelled || inFlight.current !== key) {
          return;
        }
        cache.set(key, reading);
        inFlight.current = null;
        setPending(false);
      })
      .catch((failure: unknown) => {
        if (cancelled || inFlight.current !== key) {
          return;
        }
        inFlight.current = null;
        setPending(false);
        setError(
          failure instanceof Error
            ? failure.message
            : 'The feature could not be read.'
        );
      });
    return () => {
      cancelled = true;
      // Strict Mode replays setup after cleanup with the same face key.
      if (inFlight.current === key) inFlight.current = null;
    };
    // `cache` is a caller-owned stable map (a ref), not state; the settled
    // write above re-renders through `setPending`. `worker` is a stable
    // bound worker call.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return { reading: cached, pending, error };
}
