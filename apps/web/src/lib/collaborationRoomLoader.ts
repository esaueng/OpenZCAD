import type { startRoomSession } from './collaborationRoom';
import { loadChunkRetryingFresh } from './staleChunk';

/** What `useCollaboration` needs from the lazily loaded room session. */
export interface RoomSessionModule {
  startRoomSession: typeof startRoomSession;
}

// Each try after a failed download asks for the chunk afresh (#2550):
// Chrome 155 and earlier would otherwise answer every retry with the
// cached failure, and a room could not rejoin until a reload.
const importRoomSession = loadChunkRetryingFresh(
  'collaborationRoom',
  () => import('./collaborationRoom')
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
