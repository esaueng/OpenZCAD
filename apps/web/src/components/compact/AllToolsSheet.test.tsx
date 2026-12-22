import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ACTIONS, COMPACT_ENTRIES } from '../../lib/actions/registry';
import { commandContextFor } from '../../lib/commandContext';
import { toolCommandId } from '../../lib/keymap';
import {
  TOOL_GROUPS,
  TOOL_META,
  type ToolAvailability,
  type ToolId
} from '../../lib/tools';
import { AllToolsSheet } from './AllToolsSheet';
import type { CompactBuildProps } from './compactSlots';

const READY: ToolAvailability = {
  sketchCount: 3,
  closedProfileSketchCount: 3,
  liveBodyCount: 3,
  exactGeometryReady: true,
  hasEdgeSelected: false,
  hasCylindricalFace: true,
  hasSheetMetalBody: true
};

function build(overrides: Partial<CompactBuildProps> = {}): CompactBuildProps {
  return {
    context: commandContextFor({
      edgeCount: 0,
      faceSelected: false,
      bodyCount: 0,
      regionCount: 0
    }),
    pick: null,
    availability: READY,
    activeTool: null,
    recentTools: [],
    pinnedTools: [],
    onLaunchTool: vi.fn(),
    ...overrides
  };
}

async function tap(element: Element) {
  const user = userEvent.setup();
  await user.pointer({ keys: '[TouchA]', target: element });
}

const TOOL_BY_ACTION = new Map(
  TOOL_GROUPS.flatMap((group) => group.tools).map(
    (tool) => [toolCommandId(tool), tool] as const
  )
);

describe('the All tools sheet', () => {
  it('draws the five groups, each tool an icon with one word', () => {
    render(<AllToolsSheet build={build()} onLaunch={vi.fn()} />);
    for (const group of TOOL_GROUPS) {
      const region = screen.getByRole('region', { name: group.label });
      expect(within(region).getAllByRole('button')).toHaveLength(
        group.tools.length
      );
    }
    // The word is part of the name, so speech input finds what it shows.
    const csys = screen.getByRole('button', { name: 'Coordinate system' });
    expect(csys).toHaveTextContent(/^Coord$/);
    // Two lines hold the name one word of it does not say.
    expect(
      screen.getByRole('button', { name: 'Standard part' })
    ).toHaveTextContent(/^Standard part$/);
    const points = screen.getByRole('button', { name: 'Point pattern' });
    expect(points).toHaveTextContent(/^Pattern$/);
  });

  it('leads with the recent row, and searches', () => {
    render(
      <AllToolsSheet
        build={build({ recentTools: ['hole', 'fillet'] })}
        onLaunch={vi.fn()}
      />
    );
    const recent = screen.getByRole('region', { name: 'Recent' });
    expect(
      within(recent)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label'))
    ).toEqual(['Hole', 'Fillet']);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search tools' }), {
      target: { value: 'pattern' }
    });
    expect(screen.queryByRole('region', { name: 'Recent' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Pattern' })).toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search tools' }), {
      target: { value: 'nothing like it' }
    });
    expect(screen.getByRole('status')).toHaveTextContent('No tools match');
  });

  it('says why a tool cannot run rather than launching it', async () => {
    const onLaunch = vi.fn();
    render(
      <AllToolsSheet
        build={build({ availability: { ...READY, liveBodyCount: 0 } })}
        onLaunch={onLaunch}
      />
    );
    const union = screen.getByRole('button', { name: 'Union' });
    expect(union).toHaveAttribute('aria-disabled', 'true');
    await tap(union);
    expect(onLaunch).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Union: Needs at least two bodies'
    );
  });

  it('says why under the group the refused tool was tapped in, in view', async () => {
    const scrolled = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrolled;
    try {
      render(
        <AllToolsSheet
          build={build({
            availability: { ...READY, liveBodyCount: 0 },
            recentTools: ['intersect']
          })}
          onLaunch={vi.fn()}
        />
      );
      const bodies = screen.getByRole('region', { name: 'Bodies' });
      await tap(within(bodies).getByRole('button', { name: 'Union' }));
      // Under the tile's own group, not at the list's top, off-screen once
      // the list has scrolled (the #2216 preview check).
      expect(within(bodies).getByRole('status')).toHaveTextContent(
        'Union: Needs at least two bodies'
      );
      expect(
        within(screen.getByRole('region', { name: 'Recent' })).queryByRole(
          'status'
        )
      ).toBeNull();
      const shown = within(bodies).getByRole('status');
      expect(scrolled).toHaveBeenCalledTimes(1);
      expect(scrolled.mock.contexts[0]).toBe(shown);
      // A tool tapped in the recent row, its one place, says so there.
      const recent = screen.getByRole('region', { name: 'Recent' });
      expect(
        within(bodies).queryByRole('button', { name: 'Intersect' })
      ).toBeNull();
      await tap(within(recent).getByRole('button', { name: 'Intersect' }));
      expect(within(recent).getByRole('status')).toHaveTextContent(
        'Intersect: Needs at least two bodies'
      );
      expect(within(bodies).queryByRole('status')).toBeNull();
      expect(scrolled).toHaveBeenCalledTimes(2);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('opens every tool it is the compact entry of, by taps only', async () => {
    const ids = ACTIONS.filter(
      (entry) => COMPACT_ENTRIES[entry.id] === 'all-tools'
    ).map((entry) => entry.id);
    expect(ids).toHaveLength(Object.keys(TOOL_META).length);
    const onLaunch = vi.fn();
    render(<AllToolsSheet build={build()} onLaunch={onLaunch} />);
    for (const id of ids) {
      const tool = TOOL_BY_ACTION.get(id) as ToolId;
      expect(tool, id).toBeDefined();
      onLaunch.mockClear();
      const group = TOOL_GROUPS.find((entry) => entry.tools.includes(tool))!;
      await tap(
        within(screen.getByRole('region', { name: group.label })).getByRole(
          'button',
          { name: TOOL_META[tool].label }
        )
      );
      expect(onLaunch, id).toHaveBeenCalledWith(tool);
    }
  });

  /**
   * A launch is only half a flow: Sketch hands the stage to a sketch
   * session. The compact workspace draws its own (U12 slice 6): Finish in
   * the header, the tools in the tray and the relations on the stage
   * (`CompactSketchTray.test.tsx`), so the regular rails stay hidden and
   * the canvas keeps its width. The review of #2216 found a sketch that
   * could not be finished by touch; this fails if the stopgap rails come
   * back, or Finish stops being a finger's size.
   * `test/e2e/compact-sketch.spec.ts` drives the whole flow with taps.
   */
  it('keeps a launched sketch finishable in the compact frame', () => {
    const css = readFileSync(
      resolve(__dirname, '../../styles/components/compact-shell.css'),
      'utf8'
    ).replace(/\/\*[\s\S]*?\*\//g, '');
    // No rule of the compact frame draws the regular sketch rails.
    expect(css).not.toMatch(/\.(sketch-rail|sketch-relations)(?![\w-])/);
    const hidden = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter((match) => /display:\s*none/.test(match[2]!))
      .flatMap((match) => match[1]!.split(/,(?![^(]*\))/))
      .map((selector) => selector.replace(/\s+/g, ' ').trim());
    expect(hidden).toContain(
      ".app-shell[data-shell='compact'] .instrument-rail"
    );
    // Finish, in the header, is a finger's size.
    expect(css).toMatch(
      /\.compact-finish-button\s*\{[^}]*min-width:\s*var\(--compact-target\);[^}]*height:\s*var\(--compact-target\);/
    );
  });
});
