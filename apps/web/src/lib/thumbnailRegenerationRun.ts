/**
 * Library → Redraw project cards: rebuilds every project on this device and
 * redraws its card, from the moment this module loads to the sentence that
 * says how it went.
 *
 * This lived inline in `App.tsx`. Only that library action reaches it, and
 * it already loaded the regeneration and thumbnail renderer modules first,
 * so it loads with them instead of with the app: the entry chunk stays under
 * its size budget (scripts/report-bundle-sizes.mjs) by moving gesture-only
 * code out, not by raising the budget again. The workspace keeps the run's
 * guard, its abort and its progress state, and reports a chunk that cannot
 * load as it reports any failure of the run.
 */
import type { ProjectDocument, ProjectSummary } from '@openzcad/shared';
import { api } from './api';
import { loadLocalProject, saveProjectThumbnail } from './localProjectStore';

/** What a run reads from the workspace that started it. */
export interface ThumbnailRedrawHost {
  /** The shelf when the run started. */
  readonly projects: readonly ProjectSummary[];
  /** Whether an account was signed in when the run started. */
  readonly signedIn: boolean;
  /** The account's projects when the run started. */
  readonly cloudProjectIds: ReadonlySet<string>;
  /** False once the run was stopped; stops it. */
  active(): boolean;
  /** One exact rebuild, cancelled with the run. */
  rebuild(document: ProjectDocument): Promise<ProjectDocument['derived']>;
  /** Notes a card drawn from this run's source, as a captured one is. */
  drawn(project: ProjectSummary, source: string | null): void;
  progress(done: number, total: number): void;
}

/**
 * Redraws every card in `host.projects`; resolves the sentence to show and
 * whether it is the run's outcome (false when the run was stopped).
 */
export async function redrawProjectCards(
  host: ThumbnailRedrawHost
): Promise<{ note: string; finished: boolean }> {
  const list = host.projects;
  let done = 0;
  const [
    { regenerateProjectThumbnails, ThumbnailRegenerationStopped },
    { renderPartThumbnail }
  ] = await Promise.all([
    import('./projectThumbnailRegeneration'),
    import('./partThumbnail')
  ]);
  const result = await regenerateProjectThumbnails(list, {
    active: () => host.active(),
    loadLocal: loadLocalProject,
    ...(host.signedIn
      ? {
          loadAccount: (projectId: string) =>
            host.cloudProjectIds.has(projectId)
              ? api.loadProject(projectId)
              : Promise.reject(new Error('Not stored in the account.'))
        }
      : {}),
    rebuild: (document) => host.rebuild(document),
    render: renderPartThumbnail,
    // Fenced inside the store's transaction, after its waits.
    save: (projectId, thumbnail) =>
      saveProjectThumbnail(projectId, thumbnail, {
        shouldWrite: () => host.active()
      }),
    drawn: (project, source) => host.drawn(project, source),
    progress: (count, total) => {
      done = count;
      if (host.active()) host.progress(count, total);
    }
  }).catch((error: unknown) => {
    if (error instanceof ThumbnailRegenerationStopped) return null;
    throw error;
  });
  if (!result) {
    return {
      note: `Stopped after ${done} of ${list.length} project cards: a project was opened, the account changed, or encrypted projects were locked.`,
      finished: false
    };
  }
  return {
    note: [
      `Redrew ${result.redrawn} ${result.redrawn === 1 ? 'project card' : 'project cards'}.`,
      ...(result.skipped > 0
        ? [
            `${result.skipped} kept ${result.skipped === 1 ? 'its' : 'their'} card: unreadable here, not rebuilt, or unchanged.`
          ]
        : [])
    ].join(' '),
    finished: true
  };
}
