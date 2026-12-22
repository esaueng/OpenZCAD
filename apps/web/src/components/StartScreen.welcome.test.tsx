import {
  act,
  fireEvent,
  render,
  screen,
  waitFor
} from '@testing-library/react';
import { toProjectId, type ProjectSummary } from '@openzcad/shared';
import type { ComponentProps } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  LibrarySelectionBar,
  LibraryTileMenu,
  StartScreen
} from './StartScreen';
import { WELCOME_SEEN_STORAGE_KEY } from '../lib/welcome';

// The selection bar loads on demand; load it so a pick draws it at once.
beforeAll(() =>
  Promise.all([LibrarySelectionBar.preload(), LibraryTileMenu.preload()])
);

vi.mock('./assistant/AssistantConsentSummary', () => ({
  AssistantConsentSummary: () => 'Checked elsewhere'
}));

const ownProject: ProjectSummary = {
  projectId: toProjectId('project_own'),
  name: 'Own bracket',
  revisionCount: 1,
  updatedAt: '2026-08-04T12:00:00.000Z'
};

function props(
  overrides: Partial<ComponentProps<typeof StartScreen>> = {}
): ComponentProps<typeof StartScreen> {
  return {
    projects: [],
    status: '',
    busy: false,
    demos: [],
    defaultUnits: 'mm',
    onCreate: vi.fn(),
    onOpen: vi.fn(),
    onOpenDemo: vi.fn(),
    onCopyDemo: vi.fn(),
    onResetDemo: vi.fn().mockResolvedValue(null),
    onOpenSettings: vi.fn(),
    onDuplicate: vi.fn(),
    loadProperties: vi.fn().mockResolvedValue(null),
    cloudProjectIds: new Set(),
    accountProjectListReached: true,
    conflictedProjectIds: new Set(),
    signedIn: false,
    onSaveToAccount: vi.fn(),
    onSaveAllToAccount: vi.fn(),
    syncRun: null,
    onRetrySync: vi.fn(),
    onDismissSyncRun: vi.fn(),
    onMoveToShelf: vi.fn(),
    onTogglePin: vi.fn(),
    onReorder: vi.fn(),
    onDeleteForever: vi.fn(),
    onEmptyTrash: vi.fn(),
    loadThumbnail: vi.fn().mockResolvedValue(undefined),
    publishThumbnail: vi.fn().mockResolvedValue(undefined),
    ...overrides
  };
}

afterEach(() => {
  localStorage.removeItem(WELCOME_SEEN_STORAGE_KEY);
  sessionStorage.removeItem('openzcad.start.view');
  sessionStorage.removeItem('openzcad.start.scroll');
  sessionStorage.removeItem('openzcad.start.draft');
});

describe('StartScreen welcome and About', () => {
  it('offers the welcome once the library loads, and closing it keeps the content in About', async () => {
    const { rerender } = render(
      <StartScreen {...props({ offerWelcome: true, loading: true })} />
    );
    // Not while the library is still loading: projects may yet arrive.
    expect(
      screen.queryByRole('dialog', { name: 'Welcome to OpenZCAD' })
    ).toBeNull();
    rerender(<StartScreen {...props({ offerWelcome: true })} />);
    const welcome = await screen.findByRole('dialog', {
      name: 'Welcome to OpenZCAD'
    });
    expect(welcome).toHaveTextContent('You can find this again in About.');
    // Focus starts on the answer most people give.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Get started' })).toHaveFocus()
    );

    fireEvent.keyDown(welcome, { key: 'Escape' });
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Welcome to OpenZCAD' })
      ).toBeNull()
    );
    expect(localStorage.getItem(WELCOME_SEEN_STORAGE_KEY)).toBe('1');
    // About says where the content went.
    expect(screen.getByText('The welcome is here')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /About OpenZCAD/ }));
    const about = await screen.findByRole('dialog', { name: 'About OpenZCAD' });
    expect(about).toHaveTextContent('Exact parametric modeling');
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
  });

  it('never offers the welcome to a device with projects of its own, and remembers that', async () => {
    render(
      <StartScreen {...props({ offerWelcome: true, projects: [ownProject] })} />
    );
    await waitFor(() =>
      expect(localStorage.getItem(WELCOME_SEEN_STORAGE_KEY)).toBe('1')
    );
    expect(
      screen.queryByRole('dialog', { name: 'Welcome to OpenZCAD' })
    ).toBeNull();
  });

  it('does not come back when the Start screen mounts again after a demo', async () => {
    const first = render(<StartScreen {...props({ offerWelcome: true })} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }));
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Welcome to OpenZCAD' })
      ).toBeNull()
    );
    first.unmount();
    // Back from a demo: still no project of its own, and the page's offer
    // was read once, before the card was seen.
    render(<StartScreen {...props({ offerWelcome: true })} />);
    await act(async () => {});
    expect(
      screen.queryByRole('dialog', { name: 'Welcome to OpenZCAD' })
    ).toBeNull();
  });

  it('stays closed when the page does not offer it', async () => {
    render(<StartScreen {...props()} />);
    await act(async () => {});
    expect(
      screen.queryByRole('dialog', { name: 'Welcome to OpenZCAD' })
    ).toBeNull();
    expect(localStorage.getItem(WELCOME_SEEN_STORAGE_KEY)).toBeNull();
  });

  it('See plans opens About on Plans, and Show welcome again brings the card back', async () => {
    render(
      <StartScreen {...props({ offerWelcome: true, welcomeAvailable: true })} />
    );
    fireEvent.click(await screen.findByRole('button', { name: 'See plans' }));
    await screen.findByRole('dialog', { name: 'About OpenZCAD' });
    expect(screen.getByRole('tab', { name: 'Plans' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(screen.getByRole('tabpanel')).toHaveTextContent('Cloud projects');

    fireEvent.click(screen.getByRole('button', { name: 'Show welcome again' }));
    expect(localStorage.getItem(WELCOME_SEEN_STORAGE_KEY)).toBeNull();
    await screen.findByRole('dialog', { name: 'Welcome to OpenZCAD' });
    expect(screen.queryByRole('dialog', { name: 'About OpenZCAD' })).toBeNull();
  });

  it('waits under Settings or an invitation, opened before the card or after it', async () => {
    const { rerender } = render(
      <StartScreen {...props({ offerWelcome: true, welcomeHeld: true })} />
    );
    await act(async () => {});
    expect(
      screen.queryByRole('dialog', { name: 'Welcome to OpenZCAD' })
    ).toBeNull();
    rerender(<StartScreen {...props({ offerWelcome: true })} />);
    await screen.findByRole('dialog', { name: 'Welcome to OpenZCAD' });
    // A same-tab invite link opens Settings over the open card.
    rerender(
      <StartScreen {...props({ offerWelcome: true, welcomeHeld: true })} />
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Welcome to OpenZCAD' })
      ).toBeNull()
    );
    expect(localStorage.getItem(WELCOME_SEEN_STORAGE_KEY)).toBeNull();
    rerender(<StartScreen {...props({ offerWelcome: true })} />);
    await screen.findByRole('dialog', { name: 'Welcome to OpenZCAD' });
  });

  it('offers no replay where the page cannot show the card', async () => {
    render(<StartScreen {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: /About OpenZCAD/ }));
    await screen.findByRole('dialog', { name: 'About OpenZCAD' });
    expect(
      screen.queryByRole('button', { name: 'Show welcome again' })
    ).toBeNull();
  });

  it('Escape in About closes About and keeps the library selection', async () => {
    render(<StartScreen {...props({ projects: [ownProject] })} />);
    fireEvent.click(
      screen.getByRole('checkbox', { name: `Select ${ownProject.name}` })
    );
    await screen.findByRole('toolbar', { name: /selected/ });
    fireEvent.click(screen.getByRole('button', { name: /About OpenZCAD/ }));
    const about = await screen.findByRole('dialog', {
      name: 'About OpenZCAD'
    });
    fireEvent.keyDown(about, { key: 'Escape' });
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'About OpenZCAD' })
      ).toBeNull()
    );
    expect(
      screen.getByRole('toolbar', { name: /selected/ })
    ).toBeInTheDocument();
  });

  it('Get started puts the caret in the new project name', async () => {
    render(<StartScreen {...props({ offerWelcome: true })} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Get started' }));
    await waitFor(() =>
      expect(
        screen.getByRole('textbox', { name: 'Project name' })
      ).toHaveFocus()
    );
  });
});
