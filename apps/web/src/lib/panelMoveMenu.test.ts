import { describe, expect, it } from 'vitest';
import {
  applyPreset,
  defaultPanelLayout,
  type PanelLayout
} from './panelLayout';
import { FULL_DOCKS, LOCKED, panelMoves } from './panelMoveMenu';

const STAGE = { width: 1440, height: 900 };

function layoutWith(overrides: Partial<PanelLayout>): PanelLayout {
  return {
    ...applyPreset(defaultPanelLayout(), 'model-only'),
    ...overrides
  };
}

function moves(
  layout: PanelLayout,
  id: Parameters<typeof panelMoves>[1],
  width = STAGE.width
) {
  return panelMoves(
    layout,
    id,
    { ...STAGE, width },
    {
      titles: (panels) => panels.join(', '),
      float: { kind: 'float', rect: { x: 0, y: 0, w: 300, h: 300 } }
    }
  );
}

describe('panelMoves', () => {
  it('names an empty dock once and a full one by what is in it', () => {
    const layout = layoutWith({ right: [['parameters', 'history']] });
    expect(moves(layout, 'history').map((move) => move.label)).toEqual([
      'Dock left',
      'New column right',
      'Float'
    ]);
    expect(moves(layout, 'bodies').map((move) => move.label)).toEqual([
      'Dock left',
      'New column right',
      'Float',
      'Stack with parameters, history'
    ]);
  });

  it('offers no move that would leave the panel where it is', () => {
    const layout = layoutWith({
      left: [['bodies']],
      right: [['parameters'], ['history']]
    });
    // Alone at the right dock's inner edge: a new column there is its own.
    expect(moves(layout, 'history', 2400).map((move) => move.id)).toEqual([
      'new-left',
      'float',
      'to-left-0',
      'to-right-0'
    ]);
    // Not at the inner edge, one there does move it.
    expect(moves(layout, 'parameters', 2400).map((move) => move.id)).toContain(
      'new-right'
    );
  });

  it('says the docks are full once', () => {
    const layout = layoutWith({
      left: [['bodies']],
      right: [['parameters', 'history']]
    });
    const refused = moves(layout, 'history', 1100).filter(
      (move) => move.disabled
    );
    expect(refused).toEqual([
      expect.objectContaining({ label: 'New column', detail: FULL_DOCKS })
    ]);
  });

  it('says a locked layout is why on every move', () => {
    const layout = layoutWith({ right: [['parameters']] });
    layout.options = { ...layout.options, locked: true };
    const locked = moves(layout, 'history');
    expect(locked.every((move) => move.disabled)).toBe(true);
    expect(new Set(locked.map((move) => move.detail))).toEqual(
      new Set([LOCKED])
    );
  });
});
