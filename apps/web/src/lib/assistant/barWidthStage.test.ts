import { afterEach, describe, expect, it, vi } from 'vitest';
import { ASSISTANT_BAR_WIDTH_QUERY, pressesSteppedCube } from './barWidthStage';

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

function inRange(matches: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: matches && query === ASSISTANT_BAR_WIDTH_QUERY
  }));
}

describe('pressesSteppedCube', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is a press on the cube where it steps clear of the stream', () => {
    inRange(true);
    const { face, canvas } = stage('regular');
    expect(pressesSteppedCube(face)).toBe(true);
    expect(pressesSteppedCube(canvas)).toBe(false);
  });

  it('is not one in a smaller window, on a phone, or in the compact workspace', () => {
    inRange(false);
    expect(pressesSteppedCube(stage('regular').face)).toBe(false);
    inRange(true);
    expect(pressesSteppedCube(stage('compact').face)).toBe(false);
  });
});
