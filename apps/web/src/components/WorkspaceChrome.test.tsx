import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import type { PanelResizer as PanelResizerComponent } from './PanelResizer';

const chunk = vi.hoisted(() => {
  let arrive = () => {};
  const gate = () => new Promise<void>((resolve) => (arrive = resolve));
  return { gate, arrive: () => arrive(), wait: Promise.resolve() };
});
// The real parts, behind a download the test holds.
vi.mock('./workspaceParts', async (importOriginal) => {
  await chunk.wait;
  return importOriginal();
});

const splitter: ComponentProps<typeof PanelResizerComponent> = {
  label: 'Resize the sidebar',
  edge: 'left',
  width: 300,
  min: 200,
  max: 400,
  onPreview: vi.fn(),
  onCommit: vi.fn(),
  onReset: vi.fn()
};

/** A page that has not loaded the workspace's code yet. */
async function coldPage() {
  vi.resetModules();
  chunk.wait = chunk.gate();
  return {
    chrome: await import('./WorkspaceChrome'),
    loading: await import('./WorkspaceLoading')
  };
}

const settle = () => act(() => new Promise((r) => setTimeout(r, 60)));

describe('the workspace chrome', () => {
  beforeEach(() => vi.clearAllMocks());

  it('holds the opening screen until it is loaded, then shows with the rest', async () => {
    const { chrome, loading } = await coldPage();
    const { container } = render(
      <loading.WorkspaceLoading ready onBack={vi.fn()}>
        <p>Viewport</p>
        <chrome.PanelResizer {...splitter} />
      </loading.WorkspaceLoading>
    );
    await settle();
    expect(screen.getByRole('status')).toBeVisible();
    expect(container.querySelector('.workspace-reveal')).toHaveAttribute(
      'inert'
    );
    await act(async () => chunk.arrive());
    // Generous: the first arrival also transforms every part's module.
    await waitFor(
      () => expect(screen.queryByRole('status')).not.toBeInTheDocument(),
      { timeout: 10_000 }
    );
    expect(
      screen.getByRole('separator', { name: 'Resize the sidebar' })
    ).toBeVisible();
  });

  it('renders at once after the preload, and keeps its element from then on', async () => {
    const { chrome } = await coldPage();
    const warmed = chrome.preloadWorkspaceParts();
    chunk.arrive();
    await warmed;
    const { rerender } = render(<chrome.PanelResizer {...splitter} />);
    const seam = screen.getByRole('separator', { name: 'Resize the sidebar' });
    seam.focus();
    rerender(<chrome.PanelResizer {...splitter} width={320} />);
    expect(screen.getByRole('separator')).toBe(seam);
    expect(seam).toHaveFocus();
  });

  it('keeps an element it loaded late through the next render', async () => {
    const { chrome } = await coldPage();
    const { rerender } = render(<chrome.PanelResizer {...splitter} />);
    await act(async () => chunk.arrive());
    const seam = await screen.findByRole('separator', {}, { timeout: 10_000 });
    seam.focus();
    rerender(<chrome.PanelResizer {...splitter} width={320} />);
    expect(screen.getByRole('separator')).toBe(seam);
    expect(seam).toHaveFocus();
  });
});
