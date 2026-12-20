import type { startRoomSession } from './collaborationRoom';
import { loadChunkRetryingFresh } from './staleChunk';

/** What `useCollaboration` needs from the lazily loaded room session. */
export interface RoomSessionModule {
  startRoomSession: typeof startRoomSession;
}

/**
 * The room chunk's URL from the build's own list of on-demand chunks
 * (`oz-lazy-chunks`, written into index.html), for a failure that names no
 * file. Null in a dev server, which writes no list.
 */
export function listedRoomChunkUrl(
  doc: Document = document,
  base: string = import.meta.env.BASE_URL
): URL | null {
  try {
    const files: unknown = JSON.parse(
      doc.getElementById('oz-lazy-chunks')?.textContent ?? '[]'
    );
    const file = Array.isArray(files)
      ? files.find(
          (entry): entry is string =>
            typeof entry === 'string' &&
            /(?:^|\/)collaborationRoom-[\w-]+\.js$/.test(entry)
        )
      : undefined;
    return file ? new URL(file, new URL(base, doc.baseURI)) : null;
  } catch {
    return null;
  }
}

// Each try after a failed download asks for the chunk afresh (#2550):
// Chrome 155 and earlier would otherwise answer every retry with the
// cached failure, and a room could not rejoin until a reload. Before the
// split the room retried its socket alone, so a failure that names no file
// (Safari) is retried afresh too, from the build's list.
const importRoomSession = loadChunkRetryingFresh(
  'collaborationRoom',
  () => import('./collaborationRoom'),
  undefined,
  () => listedRoomChunkUrl()
);

let loaded: RoomSessionModule | null = null;
let pending: Promise<RoomSessionModule> | null = null;

/**
 * The room session once it has loaded, so every join after the first starts
 * its socket synchronously in the effect, as it did before the split.
 */
export function loadedRoomSession(): RoomSessionModule | null {
  return loaded;
}

/** Loads the room session; a failed load may be tried again. */
export function loadRoomSession(): Promise<RoomSessionModule> {
  if (loaded) return Promise.resolve(loaded);
  return (pending ??= importRoomSession().then(
    (module) => {
      loaded = module;
      pending = null;
      return module;
    },
    (error: unknown) => {
      pending = null;
      throw error;
    }
  ));
}
