import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACTIONS, COMPACT_ENTRIES } from '../../lib/actions/registry';
import { commandContextFor } from '../../lib/commandContext';
import type {
  SelectionCalloutVerb,
  SelectionCalloutVerbId
} from '../../lib/selectionCallout';
import { TOOL_META, type ToolAvailability } from '../../lib/tools';
import type { CompactBuildProps } from './compactSlots';
import { ContextTray, TRAY_REASON_MS } from './ContextTray';

const READY: ToolAvailability = {
  sketchCount: 0,
  liveBodyCount: 0,
  exactGeometryReady: true,
  hasEdgeSelected: false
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

/** A tap: a touch pointer pressed and released on the element. */
async function tap(element: Element) {
  const user = userEvent.setup();
  await user.pointer({ keys: '[TouchA]', target: element });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("Build's context tray", () => {
  it('shows the suggested tools as named icons, a word under each', () => {
    render(
      <ContextTray build={build()} allToolsOpen={false} onAllTools={vi.fn()} />
    );
    const tray = screen.getByRole('group', { name: 'Build tray' });
    // One short word under each icon (owner decision, 5 Dec 2026), hidden
    // from assistive tech: the button's name is the tool's full name.
    const words = [...tray.querySelectorAll('.compact-tray-caption')];
    expect(words.map((word) => word.textContent)).toEqual([
      'Sketch',
      'Box',
      'Cylinder',
      'Sphere',
      'Tools'
    ]);
    for (const word of words) {
      expect(word).toHaveAttribute('aria-hidden', 'true');
    }
    expect(tray).toHaveTextContent(/^SketchBoxCylinderSphereTools$/);
    expect(screen.getByRole('button', { name: 'Sketch' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Box' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'All tools' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
  });

  it('launches a tool, and opens All tools, by taps', async () => {
    const onLaunchTool = vi.fn();
    const onAllTools = vi.fn();
    render(
      <ContextTray
        build={build({ onLaunchTool })}
        allToolsOpen={false}
        onAllTools={onAllTools}
      />
    );
    await tap(screen.getByRole('button', { name: 'Box' }));
    expect(onLaunchTool).toHaveBeenCalledWith('box');
    await tap(screen.getByRole('button', { name: 'All tools' }));
    expect(onAllTools).toHaveBeenCalledTimes(1);
  });

  it('answers a tap on a verb that cannot run with its reason, for a while', () => {
    vi.useFakeTimers();
    const onVerb = vi.fn();
    const verb: SelectionCalloutVerb = {
      id: 'action:offset-face',
      label: 'Offset',
      title: 'Waiting for exact geometry',
      disabled: true,
      pressed: false
    };
    const onReason = vi.fn();
    render(
      <ContextTray
        build={build({
          pick: { verbs: [verb], enabled: () => false, onVerb }
        })}
        allToolsOpen={false}
        onAllTools={vi.fn()}
        onReason={onReason}
      />
    );
    // Nothing said yet: the sheet is not asked for room.
    expect(onReason).not.toHaveBeenCalled();
    const button = screen.getByRole('button', { name: 'Selection: Offset' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(button);
    expect(onVerb).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Waiting for exact geometry'
    );
    // The reason stands under the row: the sheet is asked to show it.
    expect(onReason).toHaveBeenLastCalledWith(true);
    act(() => {
      vi.advanceTimersByTime(TRAY_REASON_MS + 10);
    });
    expect(screen.queryByRole('status')).toBeNull();
    expect(onReason).toHaveBeenLastCalledWith(false);
    expect(onReason).toHaveBeenCalledTimes(2);
  });

  it("draws a face's Fillet and Chamfer as those tools", () => {
    // One word, one picture: the rail's outline glyphs under "Fillet" and
    // "Chamfer" read as two more tools (iphone-23).
    const verbs = (['fillet', 'chamfer'] as const).map(
      (kind): SelectionCalloutVerb => ({
        id: `action:${kind}-face-edges`,
        label: `${kind} edges`,
        title: `${kind} edges`,
        disabled: false,
        pressed: false
      })
    );
    render(
      <ContextTray
        build={build({
          pick: { verbs, enabled: () => true, onVerb: vi.fn() }
        })}
        allToolsOpen={false}
        onAllTools={vi.fn()}
      />
    );
    for (const kind of ['fillet', 'chamfer'] as const) {
      const tool = render(<>{TOOL_META[kind].icon}</>);
      expect(
        screen
          .getByRole('button', { name: `Selection: ${kind} edges` })
          .querySelector('svg')
      ).toEqual(tool.container.querySelector('svg'));
      tool.unmount();
    }
  });

  it("opens every action it is the compact entry of, by taps only: a pick's verbs", async () => {
    const ids = ACTIONS.filter(
      (entry) => COMPACT_ENTRIES[entry.id] === 'context-tray'
    ).map((entry) => entry.id);
    expect(ids.length).toBeGreaterThan(0);
    const verbIds = ids.map((id): SelectionCalloutVerbId => {
      const rest = id.slice('selection-'.length);
      return rest === 'text-on-face' ||
        rest === 'edit-face' ||
        rest === 'offset-faces'
        ? rest
        : (`action:${rest}` as SelectionCalloutVerbId);
    });
    const verbs = verbIds.map((id): SelectionCalloutVerb => ({
      id,
      label: id,
      title: id,
      disabled: false,
      pressed: false
    }));
    const onVerb = vi.fn();
    render(
      <ContextTray
        build={build({ pick: { verbs, enabled: () => true, onVerb } })}
        allToolsOpen={false}
        onAllTools={vi.fn()}
      />
    );
    for (const id of verbIds) {
      onVerb.mockClear();
      await tap(screen.getByRole('button', { name: `Selection: ${id}` }));
      expect(onVerb, id).toHaveBeenCalledWith(id);
    }
  });
});
