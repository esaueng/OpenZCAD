import { Suspense, type ComponentProps, type ComponentType } from 'react';
import { preloadableLazy } from '../lib/staleChunk';
import { WorkspacePending } from './WorkspaceLoading';
import type * as Parts from './workspaceParts';

/**
 * The open workspace's own code: its frame (the top bar, the panel docks,
 * the readout, the View rail) and the seed of an in-place edit. The library
 * uses none of it, so it stays out of the entry chunk and loads with the
 * viewport (see `LazyViewerShell` in App).
 *
 * None of it can appear late. Each component joins the project's one reveal
 * (`WorkspacePending`), which holds the opening screen until everything is
 * mounted; afterwards every part is loaded and renders in the same frame it
 * is asked for. A chunk that cannot load has no local fallback on purpose:
 * a workspace without its top bar has no way out of it, so the page's own
 * card, with its Reload, takes the screen. Offline, the load waits.
 */
let loaded: typeof Parts | null = null;
const loadParts = () =>
  import('./workspaceParts').then((parts) => (loaded = parts));

const preloads: Array<() => Promise<void>> = [];

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- mirrors React.lazy's own constraint
function chrome<T extends ComponentType<any>>(
  pick: (parts: typeof Parts) => T
) {
  const Lazy = preloadableLazy(() =>
    loadParts().then((parts) => ({ default: pick(parts) }))
  );
  preloads.push(Lazy.preload);
  return function WorkspaceChrome(props: ComponentProps<T>) {
    return (
      <Suspense fallback={<WorkspacePending />}>
        <Lazy {...props} />
      </Suspense>
    );
  };
}

export const HistoryTextHost = chrome((parts) => parts.HistoryTextHost);
export const PanelDock = chrome((parts) => parts.PanelDock);
export const PanelResizer = chrome((parts) => parts.PanelResizer);
export const PanelsHiddenPill = chrome((parts) => parts.PanelsHiddenPill);
export const PartsList = chrome((parts) => parts.PartsList);
export const PartsRailButtons = chrome((parts) => parts.PartsRailButtons);
export const TopBar = chrome((parts) => parts.TopBar);
export const ViewModeRail = chrome((parts) => parts.ViewModeRail);
export const ViewOptionsMenu = chrome((parts) => parts.ViewOptionsMenu);
export const ViewportDockExtras = chrome((parts) => parts.ViewportDockExtras);
export const WorkspaceEmptyState = chrome((parts) => parts.WorkspaceEmptyState);
export const WorkspaceReadout = chrome((parts) => parts.WorkspaceReadout);

/** Loads every part; once it resolves, none of them suspends again. */
export function preloadWorkspaceParts(): Promise<void> {
  return Promise.all(preloads.map((preload) => preload())).then(
    () => undefined
  );
}

// An edit is armed from History or the model, both in the workspace these
// loaded with, so the null is never what a click gets: it is the answer
// `lib/inPlace/edit` itself gives for a feature it cannot edit.
export const inPlaceEditSeed: typeof Parts.inPlaceEditSeed = (...args) =>
  loaded?.inPlaceEditSeed(...args) ?? null;
export const inPlaceFeatureUpdate: typeof Parts.inPlaceFeatureUpdate = (
  ...args
) => loaded?.inPlaceFeatureUpdate(...args) ?? null;
