import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  PanelFrame,
  type PanelControls,
  type PanelDockControls
} from './PanelFrame';

function dockControls(
  overrides: Partial<PanelDockControls> = {}
): PanelDockControls {
  return {
    onHeaderPointerDown: vi.fn(),
    moveItems: vi.fn(() => [
      { id: 'dock-left', label: 'Dock left' },
      { id: 'float', label: 'Float', disabled: true, detail: 'Not here' },
      { id: 'up', label: 'Move up', shortcut: 'Alt+↑', section: true }
    ]),
    onMove: vi.fn(),
    onGripKey: vi.fn(() => true),
    onPopOut: vi.fn(),
    ...overrides
  };
}

function frame(dock?: PanelDockControls): PanelControls {
  return {
    placement: 'docked',
    status: 'docked',
    onPin: vi.fn(),
    onUnpin: vi.fn(),
    onClose: vi.fn(),
    onUse: vi.fn(),
    ...(dock ? { dock } : {})
  };
}

function renderFrame(controls: PanelControls) {
  render(
    <PanelFrame id="history" count={2} controls={controls}>
      <p>Rows</p>
    </PanelFrame>
  );
  return within(screen.getByRole('region', { name: 'History' }));
}

describe('PanelFrame in a dock', () => {
  it('makes the grip a Move menu button and offers Pop out', async () => {
    const user = userEvent.setup();
    const dock = dockControls();
    const region = renderFrame(frame(dock));
    const grip = region.getByRole('button', { name: 'Move History' });
    expect(grip).toHaveAttribute('aria-haspopup', 'menu');
    // A closed menu leaves the header with nothing that reads as a fold.
    expect(grip).not.toHaveAttribute('aria-expanded');
    await user.click(region.getByRole('button', { name: 'Pop out History' }));
    expect(dock.onPopOut).toHaveBeenCalledTimes(1);

    await user.click(grip);
    const menu = screen.getByRole('menu', { name: 'Move History' });
    expect(grip).toHaveAttribute('aria-expanded', 'true');
    expect(dock.moveItems).toHaveBeenCalledTimes(1);
    expect(
      within(menu).getByRole('menuitem', { name: /^Float/ })
    ).toBeDisabled();
    await user.click(
      within(menu).getByRole('menuitem', { name: /^Dock left/ })
    );
    expect(dock.onMove).toHaveBeenCalledWith('dock-left');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('opens the panel’s own actions on a header right-click (I19)', async () => {
    const user = userEvent.setup();
    const dock = dockControls();
    const controls = frame(dock);
    const region = renderFrame(controls);
    const heading = region.getByRole('heading', { name: 'History 2' });
    const event = fireEvent.contextMenu(heading);
    // false: the browser's own menu was prevented.
    expect(event).toBe(false);
    const menu = screen.getByRole('menu', { name: 'History' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent)
    ).toEqual([
      'Unpin History',
      'Pop out History',
      // Float is Pop out: said once.
      'Dock left',
      'Move upAlt+↑',
      'Close History'
    ]);
    // The grip's Move menu is not the one open.
    expect(
      region.getByRole('button', { name: 'Move History' })
    ).not.toHaveAttribute('aria-expanded');
    await user.click(
      within(menu).getByRole('menuitem', { name: 'Unpin History' })
    );
    expect(controls.onUnpin).toHaveBeenCalledTimes(1);

    fireEvent.contextMenu(heading);
    await user.click(screen.getByRole('menuitem', { name: /^Dock left/ }));
    expect(dock.onMove).toHaveBeenCalledWith('dock-left');

    fireEvent.contextMenu(heading);
    await user.click(screen.getByRole('menuitem', { name: 'Close History' }));
    expect(controls.onClose).toHaveBeenCalledTimes(1);
  });

  it('hands header presses and grip keys to the dock', () => {
    const dock = dockControls();
    const region = renderFrame(frame(dock));
    fireEvent.pointerDown(region.getByRole('heading', { name: 'History 2' }));
    expect(dock.onHeaderPointerDown).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(region.getByRole('button', { name: 'Move History' }), {
      key: 'ArrowUp',
      altKey: true
    });
    expect(dock.onGripKey).toHaveBeenCalledTimes(1);
  });

  it('moves Pop out into the grip’s menu under a finger', async () => {
    const media = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query === '(pointer: coarse)',
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    })) as unknown as typeof window.matchMedia;
    try {
      const user = userEvent.setup();
      const dock = dockControls();
      const region = renderFrame(frame(dock));
      expect(
        region.queryByRole('button', { name: 'Pop out History' })
      ).toBeNull();
      await user.click(region.getByRole('button', { name: 'Move History' }));
      await user.click(
        screen.getByRole('menuitem', { name: 'Pop out History' })
      );
      expect(dock.onPopOut).toHaveBeenCalledTimes(1);
    } finally {
      window.matchMedia = media;
    }
  });

  it('has no Pop out where the dock offers none, and no Move menu outside a dock', () => {
    const lone = renderFrame(frame(dockControls({ onPopOut: undefined })));
    expect(lone.queryByRole('button', { name: 'Pop out History' })).toBeNull();
    expect(lone.getByRole('button', { name: 'Move History' })).toBeVisible();
  });

  it('marks a compact panel, in a dock or in the phone lane', () => {
    renderFrame({ ...frame(), compact: true, placement: 'phone' });
    expect(screen.getByRole('region', { name: 'History' })).toHaveClass(
      'is-compact'
    );
  });

  it('draws the phone lane’s panel without the dock’s controls', () => {
    const region = renderFrame({ ...frame(), placement: 'phone' });
    expect(region.queryByRole('button', { name: 'Move History' })).toBeNull();
    expect(region.queryByRole('button', { name: /Pop out/ })).toBeNull();
    expect(region.queryByRole('button', { name: 'Pin panel' })).toBeNull();
    expect(region.queryByRole('button', { name: 'Pin History' })).toBeNull();
    // U13 owner decision 7: no sentence on the stage.
    expect(region.queryByText('Panels share this space.')).toBeNull();
  });
});

describe('PanelFrame hugging its content', () => {
  it('keeps the observer across callback changes and measures real content resizes', () => {
    let notify = () => {};
    const disconnect = vi.fn();
    const observe = vi.fn();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          notify = callback;
        }
        observe = observe;
        disconnect = disconnect;
      }
    );
    let contentHeight = 120;
    const rect = vi
      .spyOn(Element.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: Element) {
        return {
          height: this.classList.contains('model-panel-content')
            ? contentHeight
            : this.classList.contains('model-panel-body')
              ? 360
              : 400
        } as DOMRect;
      });
    try {
      const first = vi.fn();
      const second = vi.fn();
      const panel = (callback: (height: number) => void) => (
        <PanelFrame
          id="history"
          count={2}
          controls={frame(dockControls({ onNaturalHeight: callback }))}
        >
          <p>Rows</p>
        </PanelFrame>
      );
      const view = render(panel(first));
      expect(first).toHaveBeenLastCalledWith(160);
      rect.mockClear();
      observe.mockClear();
      view.rerender(panel(second));
      expect(rect).not.toHaveBeenCalled();
      expect(disconnect).not.toHaveBeenCalled();
      expect(observe).not.toHaveBeenCalled();
      contentHeight = 180;
      act(() => notify());
      expect(second).toHaveBeenLastCalledWith(220);
      expect(first).toHaveBeenCalledTimes(1);
      view.unmount();
      expect(disconnect).toHaveBeenCalledOnce();
    } finally {
      rect.mockRestore();
      vi.unstubAllGlobals();
    }
  });
  it('reports the frame and the content at its own height', () => {
    const heights: Record<string, number> = {
      'model-panel': 400,
      'model-panel-body': 360,
      'model-panel-content': 120
    };
    const rect = vi
      .spyOn(Element.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: Element) {
        const height = heights[this.classList[0] ?? ''] ?? 0;
        return { height } as DOMRect;
      });
    try {
      const onNaturalHeight = vi.fn();
      renderFrame(frame(dockControls({ onNaturalHeight })));
      // Drawn 400px tall with a 360px body: 40px of header and frame and
      // the content's own 120px, however tall the panel is drawn.
      expect(onNaturalHeight).toHaveBeenLastCalledWith(160);
    } finally {
      rect.mockRestore();
    }
  });

  it('wraps the content without a dock to report to', () => {
    renderFrame(frame());
    expect(
      document.querySelector('.model-panel-body > .model-panel-content')
    ).not.toBeNull();
  });
});

describe('temporary panel Escape ownership', () => {
  it.each(['phone', 'unpinned', 'revealed'] as const)(
    'lets an active workspace command cancel from a %s panel',
    (placement) => {
      const controls = { ...frame(), placement, commandActive: true };
      const cancelled = vi.fn();
      render(
        <div onKeyDown={cancelled}>
          <PanelFrame id="history" count={2} controls={controls}>
            <p>Rows</p>
          </PanelFrame>
        </div>
      );
      const region = screen.getByRole('region', { name: 'History' });
      const key = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true
      });
      fireEvent(region, key);
      expect(controls.onClose).not.toHaveBeenCalled();
      expect(cancelled).toHaveBeenCalledOnce();
      expect(key.defaultPrevented).toBe(false);
    }
  );
  it('closes the phone panel once the workspace command has ended', () => {
    const controls = {
      ...frame(),
      placement: 'phone' as const,
      commandActive: false
    };
    renderFrame(controls);
    fireEvent.keyDown(screen.getByRole('region', { name: 'History' }), {
      key: 'Escape'
    });
    expect(controls.onClose).toHaveBeenCalledOnce();
  });
});
