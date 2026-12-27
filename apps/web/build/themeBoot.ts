import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PluginOption } from 'vite';

/** Where index.html names the script; the dev server serves it from there. */
export const THEME_BOOT_SRC = '/src/theme/themeBoot.js';

/**
 * The built file: comments out, and fingerprinted into /assets/ like every
 * bundle, so it is cached as immutable (public/_headers) and kept by the
 * offline shell (public/sw.js). At a stable URL the browser would revalidate
 * it on every load, and the first paint would wait for that round trip.
 */
export function themeBootAsset(source: string): {
  fileName: string;
  code: string;
} {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\n\s*/g, '\n');
  const hash = createHash('sha256').update(code).digest('hex').slice(0, 8);
  return { fileName: `assets/theme-boot-${hash}.js`, code: code.trim() + '\n' };
}

/** Emits `src/theme/themeBoot.js` and points the built index.html at it. */
export function themeBoot(): PluginOption {
  let base = '/';
  let root = '';
  let fileName = '';
  return {
    name: 'openzcad-theme-boot',
    apply: 'build',
    configResolved(config) {
      ({ base, root } = config);
    },
    async generateBundle() {
      const asset = themeBootAsset(
        await readFile(join(root, THEME_BOOT_SRC), 'utf8')
      );
      fileName = asset.fileName;
      this.emitFile({ type: 'asset', fileName, source: asset.code });
    },
    // After Vite's own HTML pass, which leaves a classic script's src alone.
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        if (!fileName || !html.includes(`"${THEME_BOOT_SRC}"`)) {
          throw new Error('The built page has no theme boot script.');
        }
        return html.replace(`"${THEME_BOOT_SRC}"`, `"${base}${fileName}"`);
      }
    }
  };
}
