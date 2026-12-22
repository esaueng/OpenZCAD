import type { ProjectDocument } from '@openzcad/shared';
import type { FileImportHost } from './fileImportRun';
import type { ImportRunOutcome } from './importProgress';
import { sameLocalProjectContent } from './localProjectAutosave';

/**
 * Whether a library import that ended this way leaves nothing worth keeping
 * of the project made for its files: the file was refused and the project
 * open now is that one, exactly as it was made. A failed file used to leave
 * an empty project named after it. An import that ended without saying how
 * (a canceled units question, a Shapr3D preview) keeps it.
 */
export function startImportFate(
  made: ProjectDocument,
  open: ProjectDocument | null,
  outcome: ImportRunOutcome | null
): 'keep' | 'discard' {
  return outcome?.tone === 'error' &&
    !outcome.landed &&
    made.featureOrder.length === 0 &&
    open?.projectId === made.projectId &&
    sameLocalProjectContent(made, open)
    ? 'discard'
    : 'keep';
}

const PROJECT_USED_EVENT = 'openzcad:project-used';

/**
 * A use of the open project this page sees no press or key for: a native
 * menu's command, or another tab asking to edit it.
 */
export function noteProjectUsed(): void {
  window.dispatchEvent(new Event(PROJECT_USED_EVENT));
}

/** What a person does to a project, as opposed to looking at it. */
const USES = ['pointerdown', 'keydown', 'drop', PROJECT_USED_EVENT];

/**
 * Runs a library import into the project just made for its files, and has
 * that project discarded when the import fails and nobody has used it.
 *
 * Settled once, as this import ends, on what its own card said: nothing
 * stays armed afterwards, and no other run in the project (a second file, a
 * Shapr3D retry, a backup) can be taken for it. Deleting is for good, so any
 * use of the workspace while the file was read keeps the project too: a
 * sketch begun, a link shared or a second file still coming in does not
 * show in the document.
 */
export async function runStartImport(input: {
  made: ProjectDocument;
  host: FileImportHost;
  run(host: FileImportHost): Promise<void>;
  /** The project open and editable here, or null once it is neither. */
  open(): ProjectDocument | null;
  discard(message: string): void;
}): Promise<void> {
  const { made, host } = input;
  const ending: { fileName: string; outcome: ImportRunOutcome | null } = {
    fileName: '',
    outcome: null
  };
  let used = false;
  const watch = new AbortController();
  for (const type of USES)
    window.addEventListener(
      type,
      ({ target }) => {
        // The import asks its units question in a dialog.
        if (!(target instanceof Element && target.closest('[role="dialog"]')))
          used = true;
      },
      { capture: true, signal: watch.signal }
    );
  try {
    await input.run({
      ...host,
      refuseImportOnCard(name, message) {
        ending.fileName = name;
        ending.outcome = { tone: 'error', message };
        host.refuseImportOnCard(name, message);
      },
      createImportProgressSink(projectId) {
        const sink = host.createImportProgressSink(projectId);
        return {
          ...sink,
          start(card) {
            ending.fileName = card.fileName;
            sink.start(card);
          },
          finish(outcome) {
            ending.outcome = outcome;
            sink.finish(outcome);
          }
        };
      }
    });
  } finally {
    watch.abort();
  }
  if (
    !used &&
    startImportFate(made, input.open(), ending.outcome) === 'discard'
  )
    input.discard(
      `${ending.fileName} was not imported. ${ending.outcome?.message}`
    );
}
