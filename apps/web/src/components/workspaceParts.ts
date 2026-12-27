/**
 * What only an open workspace needs, in one chunk: its frame, and the seed
 * and update of an in-place edit. `WorkspaceChrome` loads it, and is where to
 * import a part from: a value import of this module, or of a module listed
 * here, from anything the library loads puts that code back into the entry
 * chunk (`lib/gestureRunImports.test.ts` guards it).
 */
export { inPlaceEditSeed, inPlaceFeatureUpdate } from '../lib/inPlace/edit';
export { HistoryTextHost } from './modelPanels/HistoryTextHost';
export { PanelDock } from './modelPanels/PanelDock';
export {
  PanelsHiddenPill,
  ViewOptionsMenu
} from './modelPanels/ViewOptionsMenu';
export { PanelResizer } from './PanelResizer';
export { TopBar } from './TopBar';
export { PartsList, PartsRailButtons, ViewModeRail } from './ViewModeRail';
export { WorkspaceEmptyState } from './WorkspaceEmptyState';
export { ViewportDockExtras, WorkspaceReadout } from './WorkspaceReadout';
