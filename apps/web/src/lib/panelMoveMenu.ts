import {
  PANEL_MAX_COLUMNS,
  beginDrag,
  findPanel,
  finishDrag,
  wouldExceedCap,
  type DockSide,
  type PanelId,
  type PanelLayout,
  type PanelStage,
  type PanelTarget
} from './panelLayout';

/** A place a panel's Move menu offers, or a disabled row that says why not. */
export interface PanelMove {
  id: string;
  label: string;
  /** Absent on a row that only says why: no dock has room for a column. */
  target?: PanelTarget;
  disabled: boolean;
  detail?: string;
  /** The first of the columns and windows to stack in, after the places. */
  section?: boolean;
}

export const FULL_DOCKS = 'The docks are full at this width.';
export const LOCKED = 'Unlock the layout to change it';
const NO_COLUMN = 'That dock has no room for another column';

/**
 * Where a panel's Move menu can put it. Only moves that change something: an
 * empty dock is "Dock left", a dock with panels in it is "Stack with" each of
 * its columns, by what is in them, and "New column" beside them. A panel
 * alone at its dock's inner edge is offered no new column there (it is one),
 * and a column it is already in is not a place to go.
 */
export function panelMoves(
  layout: PanelLayout,
  id: PanelId,
  stage: PanelStage,
  options: {
    titles(panels: readonly PanelId[]): string;
    /** Where Float puts it. */
    float: PanelTarget;
  }
): PanelMove[] {
  const locked = layout.options.locked;
  const location = findPanel(layout, id);
  // The columns each side would have with the panel lifted out of its own.
  const lifted = finishDrag(beginDrag(layout, id));
  const offer = (
    moveId: string,
    label: string,
    target: PanelTarget
  ): PanelMove => {
    const full =
      target.kind === 'newColumn' &&
      lifted[target.side].length >= PANEL_MAX_COLUMNS[target.side];
    const refused = !full && wouldExceedCap(layout, id, target, stage);
    const detail = locked
      ? LOCKED
      : full
        ? NO_COLUMN
        : refused
          ? FULL_DOCKS
          : null;
    return {
      id: moveId,
      label,
      target,
      disabled: detail !== null,
      ...(detail ? { detail } : {})
    };
  };
  const places: PanelMove[] = [];
  const stacks: PanelMove[] = [];
  for (const side of ['left', 'right'] as const satisfies DockSide[]) {
    const columns = layout[side];
    if (columns.length === 0) {
      places.push(
        offer(`dock-${side}`, `Dock ${side}`, {
          kind: 'column',
          side,
          column: 0
        })
      );
      continue;
    }
    const own =
      location?.kind === 'column' && location.side === side
        ? location.column
        : null;
    const aloneInside =
      own !== null && own === columns.length - 1 && columns[own]!.length === 1;
    if (!aloneInside) {
      places.push(
        offer(`new-${side}`, `New column ${side}`, { kind: 'newColumn', side })
      );
    }
    columns.forEach((panels, column) => {
      if (column === own) return;
      stacks.push(
        offer(`to-${side}-${column}`, `Stack with ${options.titles(panels)}`, {
          kind: 'column',
          side,
          column
        })
      );
    });
  }
  // Neither dock has room: one row says so, not one each.
  const columnMoves = places.filter(
    (move) => move.target?.kind === 'newColumn'
  );
  if (
    !locked &&
    columnMoves.length === 2 &&
    columnMoves.every((move) => move.disabled)
  ) {
    places.splice(places.indexOf(columnMoves[0]!), 1, {
      id: 'new-column',
      label: 'New column',
      disabled: true,
      detail: FULL_DOCKS
    });
    places.splice(places.indexOf(columnMoves[1]!), 1);
  }
  places.push(offer('float', 'Float', options.float));
  for (const group of layout.floats) {
    if (location?.kind === 'float' && location.groupId === group.id) continue;
    stacks.push(
      offer(
        `to-float-${group.id}`,
        `Stack with ${options.titles(group.panels)}`,
        { kind: 'group', groupId: group.id }
      )
    );
  }
  return [
    ...places,
    ...stacks.map((move, index) =>
      index === 0 ? { ...move, section: true } : move
    )
  ];
}
