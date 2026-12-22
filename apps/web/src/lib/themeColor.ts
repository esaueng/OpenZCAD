import type { AppSettings } from '@openzcad/shared';

type Theme = AppSettings['appearance']['theme'];

/** The page's own colour in each palette: `--color-bg` in theme/tokens.css. */
export const THEME_COLORS = { light: '#f3f2ef', dark: '#18191c' } as const;

/**
 * Points the page's `theme-color` metas at the Appearance setting. Safari
 * tints its bars from them, and the iPhone and iPad app picks the status
 * bar's ink from them (`WKWebView.themeColor`). They are keyed to the OS
 * scheme, so with the other theme chosen in the app the bar stayed the
 * system's: a dark bar, or white clock and battery, over a light app.
 * `system` gives each its own scheme's colour back.
 */
export function applyThemeColor(
  theme: Theme,
  doc: Document = globalThis.document
): void {
  for (const meta of doc.querySelectorAll<HTMLMetaElement>(
    'meta[name="theme-color"]'
  )) {
    meta.content =
      THEME_COLORS[
        theme === 'system'
          ? meta.getAttribute('media')?.includes('light')
            ? 'light'
            : 'dark'
          : theme
      ];
  }
}
