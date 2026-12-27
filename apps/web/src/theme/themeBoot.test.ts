import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { themeBootAsset } from '../../build/themeBoot';
import {
  APP_SETTINGS_STORAGE_KEY,
  defaultAppSettings,
  saveLocalAppSettings
} from '../lib/appSettings';
import { applyThemeColor, THEME_COLORS } from '../lib/themeColor';

/**
 * The boot script restates three things in plain JavaScript, because it runs
 * before any module can: the settings key, the record's shape, and the two
 * page colours. These run it as shipped against what the app really writes.
 */
const script = themeBootAsset(
  readFileSync(resolve(__dirname, './themeBoot.js'), 'utf8')
).code;
const boot = () => void runInNewContext(script, { document, localStorage });
const root = document.documentElement;
const html = readFileSync(resolve(__dirname, '../../index.html'), 'utf8');

const metas = () =>
  [
    ...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')
  ].map((meta) => meta.content);

function choose(theme: 'system' | 'light' | 'dark') {
  const settings = defaultAppSettings();
  settings.appearance.theme = theme;
  saveLocalAppSettings(settings);
}

beforeEach(() => {
  localStorage.clear();
  root.dataset.theme = 'system';
  // The page's own metas, so the test and index.html cannot drift.
  document.head.innerHTML = (
    html.match(/<meta\s+name="theme-color"[^>]*>/g) ?? []
  ).join('');
  expect(metas()).toEqual([THEME_COLORS.dark, THEME_COLORS.light]);
});

afterEach(() => {
  localStorage.clear();
  document.head.innerHTML = '';
  delete root.dataset.theme;
});

describe('theme boot script', () => {
  it.each(['light', 'dark'] as const)(
    'paints a saved %s theme and its bar colour before the app runs',
    (theme) => {
      choose(theme);
      boot();
      expect(root.dataset.theme).toBe(theme);
      expect(metas()).toEqual([THEME_COLORS[theme], THEME_COLORS[theme]]);
    }
  );

  it('reads settings saved before they were wrapped in a record', () => {
    const settings = defaultAppSettings();
    settings.appearance.theme = 'light';
    localStorage.setItem(APP_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    boot();
    expect(root.dataset.theme).toBe('light');
  });

  it('leaves the system theme when nothing usable is stored', () => {
    for (const stored of [
      null,
      'not json',
      '{}',
      'null',
      '{"settings":{"appearance":{"theme":"toString"}}}'
    ]) {
      if (stored === null) localStorage.clear();
      else localStorage.setItem(APP_SETTINGS_STORAGE_KEY, stored);
      boot();
      expect(root.dataset.theme).toBe('system');
      expect(metas()).toEqual([THEME_COLORS.dark, THEME_COLORS.light]);
    }
    choose('system');
    boot();
    expect(root.dataset.theme).toBe('system');
  });
});

describe('theme-color', () => {
  it('is the page colour of each palette', () => {
    const tokens = readFileSync(resolve(__dirname, './tokens.css'), 'utf8');
    const bg = (selector: string) =>
      /--color-bg:\s*(#[0-9a-f]{6});/.exec(
        tokens.slice(tokens.indexOf(selector))
      )?.[1];
    expect(bg(':root {')).toBe(THEME_COLORS.dark);
    expect(bg(":root[data-theme='light'] {")).toBe(THEME_COLORS.light);
  });

  it('follows the choice, and returns to the OS pair for System', () => {
    applyThemeColor('light');
    expect(metas()).toEqual([THEME_COLORS.light, THEME_COLORS.light]);
    applyThemeColor('dark');
    expect(metas()).toEqual([THEME_COLORS.dark, THEME_COLORS.dark]);
    applyThemeColor('system');
    expect(metas()).toEqual([THEME_COLORS.dark, THEME_COLORS.light]);
  });
});
