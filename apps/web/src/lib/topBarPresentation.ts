import {
  Blocks,
  Box,
  DraftingCompass,
  Eye,
  SlidersHorizontal
} from 'lucide-react';
import { WORKSPACE_MODE_ORDER, type WorkspaceMode } from './panelState';
import type { WorkspaceSaveState } from './cloudProjectAutosave';

/**
 * Where Ctrl/Cmd+Shift+M goes from `current`: the next mode in the switch's
 * order that is not locked, wrapping round; null when none is open. Only that
 * mode's tooltip carries the key (I21: every mode's tooltip showed it, as
 * though it were each mode's own key).
 */
export function nextWorkspaceMode(
  current: WorkspaceMode,
  lockedReason: (mode: WorkspaceMode) => string | null
): WorkspaceMode | null {
  const start = WORKSPACE_MODE_ORDER.indexOf(current);
  for (let step = 1; step < WORKSPACE_MODE_ORDER.length; step += 1) {
    const mode =
      WORKSPACE_MODE_ORDER[(start + step) % WORKSPACE_MODE_ORDER.length]!;
    if (lockedReason(mode) === null) return mode;
  }
  return null;
}

/**
 * The five workspaces, in the order they appear. Each hint doubles as the
 * tooltip body — the one place the difference between the modes is spelled
 * out, which matters most for Tweak, a mode a shared-link visitor may be
 * meeting for the first time.
 */
export const WORKSPACE_MODE_OPTIONS: ReadonlyArray<{
  mode: WorkspaceMode;
  label: string;
  hint: string;
  Icon: typeof Eye;
}> = [
  {
    mode: 'view',
    label: 'View',
    hint: 'Orbit, measure and inspect. Nothing changes.',
    Icon: Eye
  },
  {
    mode: 'tweak',
    label: 'Tweak',
    hint: 'Change parameters and export. The design stays locked.',
    Icon: SlidersHorizontal
  },
  {
    mode: 'build',
    label: 'Build',
    hint: 'Sketch, features and history.',
    Icon: Box
  },
  {
    mode: 'assemble',
    label: 'Assemble',
    hint: 'Join bodies and move them. The model stays locked.',
    // Not a gear: Settings stands at the bar's other end with one.
    Icon: Blocks
  },
  {
    mode: 'drawing',
    // A verb like its neighbours, and no wider than them: the segments are
    // equal, so the longest label sets the whole switch's width.
    label: 'Draw',
    hint: 'Drawing sheets and PDF or SVG export.',
    Icon: DraftingCompass
  }
];

/**
 * Labels a chip cycles through in ordinary use. Each chip below reserves the
 * widest of these so a presence or account change never resizes it — and no
 * more, so the chip stays as narrow as its own cycle allows. The save status
 * needs none: it ends the identity island, where nothing follows it.
 */
// "Joining…" rather than "Connecting…": the room is joined for the opening
// frames of every cloud project, and the longer word would either resize the
// chip on the way in or cost the bar four characters for good.
export const COLLABORATION_LABEL_RESERVE = [
  '9 live',
  'Offline',
  'Joining…',
  'Not shared',
  'Read-only',
  'Unavailable'
];
export const ACCOUNT_LABEL_RESERVE = ['Checking', 'Signed out'];

/**
 * Whether the open project is known to be on this device only, which makes
 * the sharing chip read "Not shared" instead of the room's status.
 *
 * Signed in, that is known only once the account's project list has been read
 * without it: an unreachable account cannot say, and keeps the room's own
 * status. Signed out, a project the account has never held has no room at
 * all, so the room's default `offline` described a connection problem that
 * did not exist (#2094).
 */
export function knownDeviceOnlyProject({
  signedIn,
  cloudFunctionsEnabled,
  inAccount,
  accountListReached
}: {
  signedIn: boolean;
  cloudFunctionsEnabled: boolean;
  inAccount: boolean;
  accountListReached: boolean;
}): boolean {
  if (inAccount) return false;
  if (!signedIn) return true;
  return cloudFunctionsEnabled && accountListReached;
}

export type SaveGlyph = 'busy' | 'warning' | 'saved' | 'idle';
export function saveGlyphFor(state: WorkspaceSaveState): SaveGlyph {
  if (state === 'saving' || state === 'syncing') return 'busy';
  if (
    state === 'conflict' ||
    state === 'repair' ||
    state === 'refused' ||
    state === 'local-source' ||
    state === 'room-only' ||
    state === 'checkpoint-failed'
  ) {
    return 'warning';
  }
  return state === 'synced' ? 'saved' : 'idle';
}
