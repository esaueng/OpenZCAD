/*
 * Paints a chosen Light or Dark theme from the first frame.
 *
 * index.html ships data-theme="system", and React reads the Appearance
 * setting only once the app bundle has run: with the other theme chosen, every
 * launch flashed the system's full screen first. This classic script blocks
 * the parser for one small file and sets the choice before anything is drawn.
 * It is a file because the CSP refuses inline scripts, and it reads the
 * setting by hand because a module cannot run this early; themeBoot.test.ts
 * holds it to lib/appSettings.ts and lib/themeColor.ts, which take over once
 * the app runs. Any failure leaves the system theme.
 */
(function () {
  try {
    var stored = JSON.parse(localStorage.getItem('openzcad-app-settings:v1'));
    var theme = (stored.settings || stored).appearance.theme;
    if (theme !== 'light' && theme !== 'dark') return;
    var color = theme === 'light' ? '#f3f2ef' : '#18191c';
    document.documentElement.dataset.theme = theme;
    document
      .querySelectorAll('meta[name="theme-color"]')
      .forEach(function (meta) {
        meta.content = color;
      });
  } catch {
    /* No storage, or nothing chosen yet. */
  }
})();
