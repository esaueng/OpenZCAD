import { useEffect, useMemo, useState } from 'react';
import type { ProjectDocument, SketchNode } from '@openzcad/shared';
import type { PendingSketchEdit } from '../lib/interaction/machine';
import type * as EditPreviewTools from '../lib/sketch/editPreview';
import type { ResolveParam, SketchEditAnswers } from '../lib/sketch/edits';

/** What the viewer draws for an armed sketch modify tool. */
export interface SketchEditOverlay {
  preview: EditPreviewTools.SketchEditPreview | null;
  /** Answers the pointer while the tool still wants a pick. */
  hover:
    | ((
        objectId: string | null,
        at: { x: number; y: number } | null
      ) => EditPreviewTools.SketchEditPreview | null)
    | null;
}

/**
 * The sketch modify tools drew nothing until the edit had been made: the
 * picks were not marked, a typed offset had no outline, and a trim showed
 * what it had cut after it was cut. The planner is loaded with the first
 * armed tool, as the tools themselves are.
 */
export function useSketchEditPreview(
  document: ProjectDocument | null,
  sketch: SketchNode | null,
  pending: PendingSketchEdit | null,
  draft:
    | ({
        kind: PendingSketchEdit['kind'];
        picks: readonly string[];
      } & Partial<SketchEditAnswers>)
    | null,
  typed: { value: number; raw: string } | null,
  resolve: ResolveParam
): SketchEditOverlay | null {
  const [planner, setPlanner] = useState<typeof EditPreviewTools | null>(null);
  const armed = pending !== null || draft !== null;
  useEffect(() => {
    if (!armed || planner) return;
    let current = true;
    void import('../lib/sketch/editPreview').then((module) => {
      if (current) setPlanner(module);
    });
    return () => {
      current = false;
    };
  }, [armed, planner]);
  return useMemo(() => {
    if (!planner || !document || !sketch) return null;
    if (draft) {
      return {
        preview: planner.sketchEditValuePreview(
          document,
          sketch,
          draft,
          typed,
          resolve
        ),
        hover: null
      };
    }
    if (!pending) return null;
    const hover = planner.sketchEditHover(document, sketch, pending, resolve);
    return { preview: hover(null, null), hover };
  }, [planner, document, sketch, pending, draft, typed, resolve]);
}
