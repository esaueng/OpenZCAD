import { useEffect, useMemo, useRef, useState } from 'react';
import type { BodyId } from '@openzcad/shared';
import type {
  SectionPlaneSource,
  SectionViewSettings
} from '@openzcad/viewport/types';
import type {
  followSectionSource,
  SectionSourceFollow
} from '../lib/sectionSourceFollow';
import { loadRetryingOnReconnect, loadWhenOnline } from '../lib/staleChunk';

/** The resolver a follow reads the settled model with. */
export type SectionSourceFollower = typeof followSectionSource;

/**
 * The resolver loads with the first cut that has a source to follow: an
 * axis cut, which most sessions keep, never needs it (and the entry chunk
 * stays under its budget without it).
 */
let loadedFollower: SectionSourceFollower | null = null;
let pendingFollower: Promise<SectionSourceFollower> | null = null;

function loadFollower(): Promise<SectionSourceFollower> {
  return (pendingFollower ??= loadRetryingOnReconnect(() =>
    loadWhenOnline(() => import('../lib/sectionSourceFollow'))
  )
    .then((module) => {
      loadedFollower = module.followSectionSource;
      return loadedFollower;
    })
    .finally(() => {
      pendingFollower = null;
    }));
}

/**
 * The resolver if a cut with a source has loaded it already, for a caller
 * that follows a cut there and then (a saved view being applied); null
 * before, when the hook follows the cut once it has loaded.
 */
export function loadedSectionFollower(): SectionSourceFollower | null {
  return loadedFollower;
}

interface SectionSourceFollowInput {
  projectId: string | null;
  /** The cut on screen, as the project keeps it. */
  section: SectionViewSettings | undefined;
  /**
   * Changes whenever the geometry the cut's source is read from may have:
   * a new version, its build landing, a preview coming or going, the
   * slider starting or ending a drag. Its identity is all that is read.
   */
  geometry: unknown;
  /**
   * What the settled model does to `kept`, read with `follower` (see
   * `followSectionSource`), or null while there is no settled model to
   * read it from.
   */
  follow(
    kept: SectionViewSettings,
    follower: SectionSourceFollower
  ): SectionSourceFollow | null;
  /** The resolver at hand already (a test's); otherwise it is loaded. */
  follower?: SectionSourceFollower;
  /** Bodies whose boolean lineage the next rebuild already probes. */
  lineageDemand: readonly BodyId[];
  demandLineage(bodyIds: BodyId[]): void;
  /**
   * The cut on screen now, which can be ahead of `section`: a revision
   * preview closing puts the project's own cut back before the next render
   * carries it. A cut no longer on screen is never followed, so the
   * preview's cut is never moved into the project's view.
   */
  shown(): SectionViewSettings | undefined;
  /** Puts the cut on its source's new plane, and cuts it exactly there. */
  move(kept: SectionViewSettings, next: SectionViewSettings): void;
}

/**
 * A cut on a face, a datum or a sketch follows its source through a
 * rebuild, at the same distance from it, and is cut exactly there once.
 * A source that no longer resolves leaves the cut where it was, and the
 * returned note says so; a later rebuild that finds it again takes the
 * note away. Only a cut whose plane moved is written, so a settled model
 * asks for at most one exact section here, however often it re-renders.
 *
 * Returns the note for the cut on screen, or null.
 */
export function useSectionSourceFollow(
  input: SectionSourceFollowInput
): string | null {
  const [lost, setLost] = useState<{ key: string; note: string } | null>(null);
  const [loaded, setLoaded] = useState<SectionSourceFollower | null>(null);
  const latest = useRef(input);
  latest.current = input;
  const { projectId, section, geometry, lineageDemand } = input;
  const follower = input.follower ?? loaded;
  const source = section?.source;
  const sourceKey = useMemo(
    () => (projectId && source ? sectionSourceKey(projectId, source) : null),
    [projectId, source]
  );
  const loadKey =
    follower === null && source?.kind !== 'axis' ? sourceKey : null;
  useEffect(() => {
    if (!loadKey) return;
    let current = true;
    let waiting = false;
    const load = () => {
      if (waiting) return;
      waiting = true;
      void loadFollower().then(
        (loadedFollower) => {
          if (current) setLoaded(() => loadedFollower);
        },
        () => {
          // Vite reports the failure globally. Wait for a different source or a
          // connection event before trying the import again.
          waiting = false;
        }
      );
    };
    window.addEventListener('online', load);
    load();
    return () => {
      current = false;
      window.removeEventListener('online', load);
    };
  }, [loadKey]);
  useEffect(() => {
    const { follow, demandLineage, move, shown } = latest.current;
    const kept = section;
    if (!projectId || !kept?.source || !follower || shown() !== kept) return;
    const result = follow(kept, follower);
    if (!result) return;
    if (result.kind === 'lost') {
      // A boolean's faces are named only once something asks: ask, and
      // decide on the rebuild that answers.
      if (result.bodyId && !lineageDemand.includes(result.bodyId)) {
        demandLineage([result.bodyId]);
        return;
      }
      const key = sectionSourceKey(projectId, kept.source);
      setLost((current) =>
        current?.key === key && current.note === result.note
          ? current
          : { key, note: result.note }
      );
      return;
    }
    setLost(null);
    if (result.kind === 'moved') move(kept, result.section);
  }, [projectId, section, geometry, lineageDemand, follower]);
  return lost && lost.key === sourceKey ? lost.note : null;
}

/**
 * Which source, in which project, a lost note was written about: a note
 * stays with its source, so a cut picked elsewhere since never shows it.
 */
function sectionSourceKey(
  projectId: string,
  source: SectionPlaneSource
): string {
  return `${projectId}:${JSON.stringify(source)}`;
}
