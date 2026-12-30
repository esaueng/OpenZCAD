import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeLayoutPreference } from '../lib/layoutPreference';
import { LibraryStartupScreen, StartupScreen } from './StartupScreen';

describe('startup screen', () => {
  afterEach(() => {
    writeLayoutPreference('automatic');
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function steps(container: HTMLElement) {
    return [...container.querySelectorAll('.startup-steps li')].map(
      (step) => step.className
    );
  }

  // 30 November recording: in the compact workspace the opening screen (drawn by App,
  // outside the workspace shell) used the regular type sizes, and the
  // workspace's loading screen the compact ones, so the card grew mid-load.
  it('carries the compact shell so every stage is one size', () => {
    writeLayoutPreference('compact');
    const { container } = render(
      <StartupScreen projectName="Lid" stage="opening" />
    );
    expect(container.querySelector('.startup-screen')).toHaveAttribute(
      'data-shell',
      'compact'
    );
  });

  it('keeps the regular sizes in the regular workspace', () => {
    const { container } = render(
      <StartupScreen projectName="Lid" stage="opening" />
    );
    expect(container.querySelector('.startup-screen')).not.toHaveAttribute(
      'data-shell'
    );
  });

  // 13 November design review I17: plain grey text was the only way out of
  // a slow open.
  it('offers the way back as a secondary button', () => {
    const onBack = vi.fn();
    render(<StartupScreen projectName="Lid" stage="opening" onBack={onBack} />);
    const back = screen.getByRole('button', { name: 'Back to projects' });
    expect(back).toHaveClass('secondary');
    back.click();
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('announces creation without claiming to check saved copies', () => {
    const { container } = render(
      <StartupScreen projectName="New bracket" stage="creating" />
    );
    expect(
      screen.getByRole('status', { name: 'Creating project' })
    ).toHaveTextContent('New bracket');
    expect(screen.getByText('Creating your project')).toBeVisible();
    expect(screen.queryByText('Checking saved copies')).toBeNull();
    expect(steps(container)).toEqual(['is-active', '', '']);
  });

  it('names the part and the real stage it is in', () => {
    const { container, rerender } = render(
      <StartupScreen projectName="Selected bracket" />
    );
    const status = screen.getByRole('status', { name: 'Opening project' });
    expect(status).toHaveTextContent('Selected bracket');
    expect(status).toHaveTextContent('Checking saved copies');
    expect(steps(container)).toEqual(['is-active', '', '']);

    rerender(<StartupScreen projectName="Selected bracket" stage="model" />);
    expect(
      screen.getByRole('status', { name: 'Restoring workspace' })
    ).toHaveTextContent('Building the model');
    expect(steps(container)).toEqual(['is-done', 'is-active', '']);

    rerender(<StartupScreen projectName="Selected bracket" stage="panels" />);
    expect(screen.getByText('Loading tools and panels')).toBeVisible();
    expect(steps(container)).toEqual(['is-done', 'is-done', 'is-active']);
  });

  it('restores without a name until the part is known', () => {
    render(<StartupScreen />);
    const status = screen.getByRole('status', { name: 'Restoring workspace' });
    expect(status).toHaveTextContent('Restoring workspace');
    expect(status).toHaveTextContent('Loading your last project');
  });

  it('says nothing of a workspace while the public library loads', () => {
    render(<LibraryStartupScreen />);
    expect(screen.getByRole('status')).toHaveTextContent(
      'Loading model library'
    );
    expect(screen.queryByText('Restoring workspace')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('asks for the picture of the model being opened, at its own sizes only', () => {
    const asked = () =>
      [...document.head.querySelectorAll('link[rel="preload"]')].map((link) =>
        link.getAttribute('href')
      );
    history.replaceState(null, '', '/models/spacer?width=30');
    render(<LibraryStartupScreen />);
    expect(asked()).toEqual([]);
    history.replaceState(null, '', '/models/spacer');
    render(<LibraryStartupScreen />);
    expect(asked()).toEqual(['/models/spacer.webp']);
    history.replaceState(null, '', '/');
  });

  it('shows the offline notice in place of the stage', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    render(<StartupScreen stage="panels" loadingChunks />);
    expect(screen.getByText(/You’re offline/)).toHaveClass('is-offline');
    expect(screen.queryByText('Loading tools and panels')).toBeNull();
  });

  it('reassures only after a long model build', async () => {
    vi.useFakeTimers();
    const { rerender } = render(<StartupScreen stage="model" />);
    await act(async () => vi.advanceTimersByTimeAsync(5900));
    expect(screen.queryByText(/take longer to rebuild/)).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(screen.getByText(/take longer to rebuild/)).toHaveTextContent(
      'Complex models take longer to rebuild. 6 s elapsed.'
    );
    await act(async () => vi.advanceTimersByTimeAsync(94_000));
    expect(screen.getByText(/take longer to rebuild/)).toHaveTextContent(
      '1 min 40 s elapsed.'
    );
    rerender(<StartupScreen stage="panels" />);
    expect(screen.queryByText(/take longer to rebuild/)).toBeNull();
    // A new model build counts from zero again.
    rerender(<StartupScreen stage="model" />);
    expect(screen.queryByText(/take longer to rebuild/)).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(6000));
    expect(screen.getByText(/6 s elapsed/)).toBeVisible();
  });

  // Large-step plan cause 6: a 100 s open read "Building the model" the
  // whole time although the worker reported every body.
  it('shows the worker’s stage and body count while the model builds', async () => {
    vi.useFakeTimers();
    const { rerender } = render(
      <StartupScreen
        projectName="Bracket"
        stage="model"
        progress={{
          stage: 'sources',
          name: 'Loading imported sources',
          index: 0,
          total: 0,
          status: 'started'
        }}
      />
    );
    const status = screen.getByRole('status', { name: 'Restoring workspace' });
    // An ordinary open never flashes through the worker's stages: the
    // sources stage is reported by every rebuild, imported files or not.
    expect(status).toHaveTextContent('Building the model');
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(status).toHaveTextContent('Loading imported files');
    const detail = screen.getByText('Loading imported files');
    rerender(
      <StartupScreen
        projectName="Bracket"
        stage="model"
        progress={{
          stage: 'measurement',
          name: 'Body 7',
          index: 7,
          total: 25,
          status: 'started'
        }}
      />
    );
    expect(status).toHaveTextContent('Measuring body 7 of 25');
    expect(status).not.toHaveTextContent('Building the model');
    // The same element: a new count does not replay the entrance animation.
    expect(screen.getByText('Measuring body 7 of 25')).toBe(detail);
    rerender(<StartupScreen projectName="Bracket" stage="model" />);
    expect(status).toHaveTextContent('Building the model');
  });

  it('keeps the panel and offline copy whatever the worker last said', () => {
    const progress = {
      stage: 'measurement' as const,
      name: 'Body 2',
      index: 2,
      total: 3,
      status: 'completed' as const
    };
    const { rerender } = render(
      <StartupScreen stage="panels" progress={progress} />
    );
    expect(screen.getByText('Loading tools and panels')).toBeVisible();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    rerender(<StartupScreen stage="model" progress={progress} loadingChunks />);
    expect(screen.getByText(/You’re offline/)).toBeVisible();
    expect(screen.queryByText('Measuring body 2 of 3')).toBeNull();
  });

  it('phase-locks the building mark to the page clock across remounts', () => {
    vi.spyOn(performance, 'now').mockReturnValue(7000);
    const { container, unmount } = render(<StartupScreen />);
    const phase = () =>
      container
        .querySelector<SVGElement>('.startup-mark')
        ?.style.getPropertyValue('--startup-phase');
    // 7000ms into the page is 600ms into the 3200ms build cycle.
    expect(phase()).toBe('-600ms');
    unmount();
    vi.spyOn(performance, 'now').mockReturnValue(7400);
    const next = render(<StartupScreen projectName="Part" />);
    expect(
      next.container
        .querySelector<SVGElement>('.startup-mark')
        ?.style.getPropertyValue('--startup-phase')
    ).toBe('-1000ms');
  });
});
