import { describe, expect, it, vi } from 'vitest';
import type { ProjectSummary } from '@openzcad/shared';

const regenerate = vi.fn<(...args: unknown[]) => Promise<unknown>>();

vi.mock('./projectThumbnailRegeneration', () => {
  class ThumbnailRegenerationStopped extends Error {}
  return {
    ThumbnailRegenerationStopped,
    regenerateProjectThumbnails: (...args: unknown[]) => regenerate(...args)
  };
});
vi.mock('./partThumbnail', () => ({ renderPartThumbnail: vi.fn() }));

const { redrawProjectCards } = await import('./thumbnailRegenerationRun');
const { ThumbnailRegenerationStopped } =
  await import('./projectThumbnailRegeneration');

const projects = [
  { projectId: 'a' },
  { projectId: 'b' },
  { projectId: 'c' }
] as ProjectSummary[];

function host(active = true) {
  return {
    projects,
    signedIn: false,
    cloudProjectIds: new Set<string>(),
    active: () => active,
    rebuild: vi.fn(),
    drawn: vi.fn(),
    progress: vi.fn()
  };
}

describe('Redraw project cards after its run module loads', () => {
  it('says how many cards it redrew and kept', async () => {
    regenerate.mockResolvedValueOnce({ redrawn: 2, skipped: 1 });
    const run = host();
    expect(await redrawProjectCards(run)).toEqual({
      note: 'Redrew 2 project cards. 1 kept its card: unreadable here, not rebuilt, or unchanged.',
      finished: true
    });
    // Signed out: no account reads are offered.
    expect(regenerate.mock.calls[0]![0]).toBe(projects);
    expect(regenerate.mock.calls[0]![1]).not.toHaveProperty('loadAccount');
  });

  it('says where it stopped, without reporting progress once inactive', async () => {
    regenerate.mockImplementationOnce(async (_list, options) => {
      (options as { progress(done: number, total: number): void }).progress(
        1,
        3
      );
      throw new ThumbnailRegenerationStopped();
    });
    const run = host(false);
    expect(await redrawProjectCards(run)).toEqual({
      note: 'Stopped after 1 of 3 project cards: a project was opened, the account changed, or encrypted projects were locked.',
      finished: false
    });
    expect(run.progress).not.toHaveBeenCalled();
  });
});
