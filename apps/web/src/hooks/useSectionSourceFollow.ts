import { useEffect, useRef, useState } from 'react';
import type { BodyId } from '@openzcad/shared';
import type { SectionViewSettings } from '@openzcad/viewport/types';
import {
  sectionSourceKey,
  type SectionSourceFollow
} from '../lib/sectionSourceFollow';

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
   * What the settled model does to `kept` (see `followSectionSource`), or
   * null while there is no settled model to read it from.
   */
  follow(kept: SectionViewSettings): SectionSourceFollow | null;
  /** Bodies whose boolean lineage the next rebuild already probes. */
  lineageDemand: readonly BodyId[];
  demandLineage(bodyIds: BodyId[]): void;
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
  const latest = useRef(input);
  latest.current = input;
  const { projectId, section, geometry, lineageDemand } = input;
  useEffect(() => {
    const { follow, demandLineage, move } = latest.current;
    const kept = section;
    if (!projectId || !kept?.source) return;
    const result = follow(kept);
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
  }, [projectId, section, geometry, lineageDemand]);
  return projectId &&
    lost &&
    section?.source &&
    lost.key === sectionSourceKey(projectId, section.source)
    ? lost.note
    : null;
}
