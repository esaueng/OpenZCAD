import type { ProjectDocument } from '@openzcad/shared';
import type { ImportRunState } from './importProgress';
import { sameLocalProjectContent } from './localProjectAutosave';

/**
 * What a library import does about the project it made for its files, asked
 * whenever that project or the run changes. `discard` only once the import
 * failed and the project is still exactly as it was made: a failed file left
 * an empty project named after it, open and in the library. Anything landed
 * in it, or changed by hand while the file was read, makes it the user's.
 */
export function startImportFate(
  made: ProjectDocument,
  open: ProjectDocument | null,
  run: Pick<ImportRunState, 'projectId' | 'outcome'> | null
): 'wait' | 'keep' | 'discard' {
  if (
    open?.projectId !== made.projectId ||
    made.featureOrder.length > 0 ||
    !sameLocalProjectContent(made, open)
  ) {
    return 'keep';
  }
  if (run?.projectId !== made.projectId || !run.outcome) return 'wait';
  return run.outcome.tone === 'error' && !run.outcome.landed
    ? 'discard'
    : 'keep';
}
