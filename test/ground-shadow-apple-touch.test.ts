import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The viewer's half of the iOS/iPadOS ground-shadow fix (U13). WebKit there
 * failed three's hardware PCF depth comparison and painted the shadow
 * frustum's footprint as a flat dark square under the part; the renderer has
 * to choose its shadow-map type per device for the catcher's own soft filter
 * to run (`groundShadowMapType`, packages/viewport/src/render/scene.ts).
 * Constructing the renderer needs WebGL, so this is a source assertion, as in
 * `test/section-sees-what-was-drawn.test.ts`.
 */

function source(path: string): string {
  return readFileSync(
    fileURLToPath(new URL(`../${path}`, import.meta.url)),
    'utf8'
  );
}

describe('the viewport shadow-map type', () => {
  it('is chosen per device, not fixed to hardware PCF', () => {
    const viewer = source('apps/web/src/components/ModelViewer.tsx');
    expect(viewer).toContain(
      'renderer.shadowMap.type = groundShadowMapType(isAppleTouchDevice());'
    );
    expect(viewer).not.toMatch(/shadowMap\.type\s*=\s*THREE\.PCFShadowMap/);
    expect(viewer).toMatch(
      /import \{ isAppleTouchDevice \} from '\.\.\/lib\/appleTouch';/
    );
  });
});
