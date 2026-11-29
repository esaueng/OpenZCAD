/**
 * Browser-side font loading for text sketch objects.
 *
 * The geometry package deliberately owns no platform dependency: it exposes a
 * `FontDataSource` seam for bytes and a synchronous `TextFontProvider` seam for
 * already-parsed faces. This module wires both for the browser.
 *
 * Two threads need it, not one. `computeSketchProfileAnalysis` runs on the UI
 * thread (to draw the sketch) *and* in the geometry worker (to build solids),
 * and a Web Worker has its own module instance — so each side installs its own
 * provider against its own library. That is why this is a module of functions
 * rather than a singleton someone passes around.
 *
 * The provider must not block, so loading is a separate step: call
 * `preloadDocumentFonts` and await it before the analysis runs. A face that has
 * not arrived is not a crash — the text fast path emits a
 * `SketchProfileDiagnostic` and any extrude consuming it fails closed with that
 * message, which is the behaviour we want if a font 404s in production.
 */
import { useEffect, useState } from 'react';
import { resolveFontStyle, setTextFontProvider } from '@openzcad/geometry';
import type { FontStyle } from '@openzcad/geometry';
// Type-only: erased at build time, so it creates no static edge to the parser.
import type { FontLibrary } from '@openzcad/geometry/text-loader';
import type { ProjectDocument } from '@openzcad/shared';

/**
 * Loaded on first use, not at module scope.
 *
 * `FontLibrary` pulls in opentype.js, which is a couple of hundred kilobytes
 * of parser that a document with no text never needs. Importing it eagerly put
 * the main bundle over its size budget, so it is fetched the first time a text
 * object actually appears — which for most sessions is never.
 */
let libraryPromise: Promise<FontLibrary> | null = null;

async function fontLibrary(): Promise<FontLibrary> {
  // The loader is imported by its own path, not through the geometry index:
  // that index is statically imported across the app, so a dynamic import of
  // it cannot move anything into a separate chunk (rollup says so, loudly).
  // `setTextFontProvider` comes from the provider module, which has no
  // opentype dependency and is free to stay in the entry bundle.
  // Expire the import itself so retries can use a fresh URL. Constructing the
  // provider after the race keeps a late original import from replacing it.
  let timeout: ReturnType<typeof setTimeout> | undefined;
  libraryPromise ??= Promise.race([
    import('@openzcad/geometry/text-loader'),
    new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(
        () => reject(new Error('Font parser load timed out.')),
        FONT_PRELOAD_BUDGET_MS
      );
    })
  ])
    .finally(() => clearTimeout(timeout))
    .then(({ FontLibrary, fetchFontDataSource }) => {
      const created = new FontLibrary(
        fetchFontDataSource(
          fetch,
          FONT_PRELOAD_BUDGET_MS,
          import.meta.env.OZ_FONT_DIGESTS
        )
      );
      setTextFontProvider((family, style) => created.peek(family, style));
      return created;
    })
    .catch((error: unknown) => {
      // A failed chunk fetch is usually transient; the next preload or
      // recovery check must load afresh rather than replay this rejection.
      libraryPromise = null;
      throw error;
    });
  return libraryPromise;
}

/**
 * Installs the synchronous provider for this thread. Idempotent, and safe to
 * call defensively at each entry point rather than coordinating — the install
 * rides along with the one-time library load.
 */
export async function installTextFontProvider(): Promise<void> {
  await fontLibrary();
}

/**
 * The font library's first load fetches a separate parser chunk; on a stalled
 * connection that dynamic import can hang forever, and it runs at the front of
 * every geometry rebuild — a hang here used to wedge the whole worker queue.
 * Text degrades to a per-string diagnostic instead.
 */
const FONT_PRELOAD_BUDGET_MS = 10_000;

/**
 * Loads every face the document's text objects name, so the next analysis can
 * resolve them synchronously.
 *
 * Resolves rather than rejects when a face fails: one unavailable font should
 * degrade that one string into a visible diagnostic, not fail the whole
 * rebuild and take the rest of the model with it.
 */
/**
 * The face a request for `style` actually draws with. Not every family ships
 * every style (Pacifico is regular only, Oswald and Roboto Slab have no
 * italic), and the geometry path falls back down the registry's style chain
 * rather than fail. Loading the raw request fetched nothing for those, so the
 * fallback face was never parsed and the text drew blank; loading what the
 * geometry will ask for keeps the two in step.
 */
export function loadedFontStyle(family: string, style: FontStyle): FontStyle {
  return resolveFontStyle(family, style) ?? style;
}

/** Every face (family and the style it draws with) the document's text names. */
export function documentFontFaces(
  document: ProjectDocument
): { family: string; style: FontStyle }[] {
  const wanted = new Map<string, { family: string; style: FontStyle }>();
  for (const node of Object.values(document.nodes)) {
    if (node.kind !== 'sketch-object' || node.data.objectKind !== 'text') {
      continue;
    }
    const family = node.data.fontFamily;
    const style = loadedFontStyle(family, node.data.fontStyle);
    wanted.set(`${family}|${style}`, { family, style });
  }
  return [...wanted.values()];
}

export async function preloadDocumentFonts(
  document: ProjectDocument
): Promise<void> {
  const wanted = documentFontFaces(document);
  // A document with no text never pays for the font parser at all.
  if (wanted.length === 0) {
    return;
  }
  await Promise.race([
    (async () => {
      const library = await fontLibrary();
      await Promise.all(
        wanted.map(async ({ family, style }) =>
          library.load(family, style).catch(() => undefined)
        )
      );
    })(),
    new Promise((resolve) => setTimeout(resolve, FONT_PRELOAD_BUDGET_MS))
  ]).catch(() => undefined);
}

/**
 * Resolves true as soon as any face the document names, missing when called,
 * has loaded — with no budget, and without waiting on the others: one stalled
 * face must not hold back text that another has made buildable. The geometry
 * worker uses it to rebuild text whose face outlived the preload budget, and
 * the rebuild watches whatever is still missing. False means nothing new can
 * arrive (no face was missing, or every missing one failed to load).
 */
export async function documentFontsArrived(
  document: ProjectDocument
): Promise<boolean> {
  const wanted = documentFontFaces(document);
  if (wanted.length === 0) {
    return false;
  }
  const library = await fontLibrary();
  const missing = wanted.filter(
    ({ family, style }) => !library.peek(family, style)
  );
  return Promise.any(
    missing.map(({ family, style }) => library.load(family, style))
  ).then(
    () => true,
    () => false
  );
}

/** Loads one face on demand — for previews in the font picker. */
export async function loadTextFont(
  family: string,
  style: FontStyle
): Promise<void> {
  const library = await fontLibrary();
  await library
    .load(family, loadedFontStyle(family, style))
    .catch(() => undefined);
}

/**
 * Keeps the UI thread's faces in step with the document and reports a version
 * that changes when new ones land.
 *
 * The sketch overlay is a `useMemo` over a synchronous analysis, so fonts
 * arriving later would otherwise leave the viewport showing a diagnostic until
 * something unrelated invalidated the memo. Depending on the returned version
 * makes "the font finished loading" an ordinary render trigger.
 */
export function useDocumentFonts(document: ProjectDocument | null): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!document) {
      return;
    }
    let cancelled = false;
    void preloadDocumentFonts(document).then(() => {
      if (!cancelled) {
        setVersion((current) => current + 1);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [document]);
  return version;
}
