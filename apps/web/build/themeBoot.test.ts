import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { THEME_BOOT_SRC, themeBootAsset } from './themeBoot';

const web = resolve(__dirname, '..');

describe('the theme boot script in the page', () => {
  it('is a blocking file ahead of the app, never inline', () => {
    const html = readFileSync(resolve(web, 'index.html'), 'utf8');
    const tag = html.indexOf(`src="${THEME_BOOT_SRC}"`);
    expect(tag).toBeGreaterThan(-1);
    const script = html.slice(html.lastIndexOf('<script', tag), tag);
    // A module or deferred script would run after the first paint.
    expect(script).not.toMatch(/type=|defer|async/);
    expect(tag).toBeLessThan(html.indexOf('</head>'));
    // After the metas it recolours.
    expect(tag).toBeGreaterThan(html.lastIndexOf('name="theme-color"'));
    // The CSP allows no inline script.
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/);
  });

  it('ships fingerprinted under /assets/, without its comments', () => {
    const source = readFileSync(`${web}${THEME_BOOT_SRC}`, 'utf8');
    const asset = themeBootAsset(source);
    expect(asset.fileName).toMatch(/^assets\/theme-boot-[0-9a-f]{8}\.js$/);
    expect(asset.code).not.toContain('/*');
    expect(asset.code.length).toBeLessThan(600);
    expect(themeBootAsset(`${source}\nvoid 0;`).fileName).not.toBe(
      asset.fileName
    );
  });
});
