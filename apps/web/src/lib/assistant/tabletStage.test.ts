import { afterEach, describe, expect, it, vi } from 'vitest';
import { ASSISTANT_TABLET_QUERY, pressesTabletCube } from './tabletStage';

/** A stage with its cube, in the shell the window took. */
function stage(shell: 'compact' | 'regular') {
  const app = document.createElement('div');
  app.className = 'app-shell';
  app.dataset.shell = shell;
  app.innerHTML =
    '<div class="viewer-area"><canvas></canvas><div class="viewer-rail-stack"><button></button></div></div>';
  return {
    face: app.querySelector('button')!,
    canvas: app.querySelector('canvas')!
  };
}

function onTablet(tablet: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: tablet && query === ASSISTANT_TABLET_QUERY
  }));
}

describe('pressesTabletCube', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is a press on the cube of a tablet’s stage', () => {
    onTablet(true);
    const { face, canvas } = stage('regular');
    expect(pressesTabletCube(face)).toBe(true);
    expect(pressesTabletCube(canvas)).toBe(false);
  });

  it('is not one with a mouse, on a phone, or in the compact workspace', () => {
    onTablet(false);
    expect(pressesTabletCube(stage('regular').face)).toBe(false);
    onTablet(true);
    expect(pressesTabletCube(stage('compact').face)).toBe(false);
  });
});
