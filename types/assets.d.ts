declare module '*.wasm?url' {
  const url: string;
  export default url;
}

/** Vite's `?url` suffix, for handing a library the URL of a bundled asset. */
declare module '*.mjs?url' {
  const url: string;
  export default url;
}

interface ImportMetaEnv {
  /** Vite's own flag: true on the dev server (and in Vitest), false in builds. */
  readonly DEV: boolean;
  /** Vite's mode: "production" in builds, "development" served, "test" in Vitest. */
  readonly MODE: string;
  /** Vite's public base: "/" on the web, "./" in the desktop bundle. */
  readonly BASE_URL: string;
  readonly VITE_E2E?: string;
  /** Perf and capture e2e builds keep the production renderer (renderProfile.ts). */
  readonly VITE_E2E_FULL_RENDER?: string;
  /** Official bundles require a positive encryption config on first use. */
  readonly OZ_REQUIRE_E2EE_CONFIG?: string;
  readonly OZ_PERF?: string;
  /** The app version, `YYYY.RELEASE.PATCH` (scripts/app-version.mjs). */
  readonly OZ_APP_VERSION: string;
  readonly OZ_FONT_DIGESTS?: Readonly<Record<string, string>> | null;
  readonly OZ_BUILD_COMMIT: string;
  readonly OZ_REMUS_VERSION: string;
  readonly OZ_REMUS_COMMIT: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
  /** Vite's lazy glob import, as `vite/client` declares it for the app. */
  glob<Module = unknown>(
    pattern: string | readonly string[]
  ): Record<string, () => Promise<Module>>;
}

/**
 * Vite's `?worker` suffix: a bundler-built worker constructor. Used to give
 * pdf.js a live worker port instead of a URL it has to instantiate itself.
 */
declare module '*?worker' {
  const WorkerConstructor: new () => Worker;
  export default WorkerConstructor;
}

/**
 * Stylesheets imported for their side effect only. TypeScript 6 requires a
 * declaration for a side-effect import; these carry no value, so the modules
 * are declared empty rather than given a default export nothing consumes.
 */
declare module '*.css' {}
