import type { ProjectDocument } from '@openzcad/shared';
import { KERNEL_BUILD, shortCommit } from './kernelBuild';
import { downloadText, exportFileStem } from './model';
import { createProjectDiagnosticBundle } from './projectDiagnostics';

/**
 * The identity of the OpenZCAD app this bundle was built from: the
 * `YYYY.RELEASE.PATCH` version (the root `package.json` base plus one patch
 * per user-facing merge since it was set, see `scripts/app-version.mjs`) and
 * the source commit. Vite defines both as `OZ_APP_VERSION` and
 * `OZ_BUILD_COMMIT`. Merges that do not count share a version, so the commit
 * names the exact build.
 */

/** Shown when the constants are absent, which is any non-Vite runtime. */
const UNKNOWN = 'unknown';

const APP_LABEL = 'OpenZCAD';
const APP_REPOSITORY = 'esaueng/OpenZCAD';

export interface AppBuild {
  /** `YYYY.RELEASE.PATCH`: the package.json base plus user-facing merges. */
  version: string;
  /** OpenZCAD commit the bundle was built from. */
  sourceCommit: string;
}

export interface AppBuildEnv {
  OZ_APP_VERSION?: string;
  OZ_BUILD_COMMIT?: string;
}

/** Separated from the constant so the fallback is testable outside Vite. */
export function resolveAppBuild(env: AppBuildEnv): AppBuild {
  return {
    version: env.OZ_APP_VERSION || UNKNOWN,
    sourceCommit: env.OZ_BUILD_COMMIT || UNKNOWN
  };
}

export const APP_BUILD: AppBuild = resolveAppBuild(import.meta.env);

/** One line, short enough for a settings row: `OpenZCAD 2026.1.0 · fdbb664`. */
export function appBuildLabel(build: AppBuild): string {
  return `${APP_LABEL} ${build.version} · ${shortCommit(build.sourceCommit)}`;
}

/** The unabbreviated form, for the row's tooltip and defect reports. */
export function appBuildDetail(build: AppBuild): string {
  return `${APP_LABEL} ${build.version} — ${APP_REPOSITORY}@${build.sourceCommit}`;
}

/**
 * Settings › Export diagnostics, once this module has loaded: the project's
 * sanitized diagnostic bundle, stamped with this build and the kernel's,
 * downloaded as JSON. Returns the sentence that reports it; a failure
 * throws, for the caller's catch to report.
 *
 * This lived inline in `App.tsx` after its `import()` of this module (the
 * build identity loads with the export, not at boot); it runs here, loaded
 * at that same point, so the entry chunk stays under its size budget
 * (scripts/report-bundle-sizes.mjs). `projectDiagnostics` rides in the
 * preloaded model chunk, so importing it here adds no request.
 */
export function downloadProjectDiagnostics(document: ProjectDocument): string {
  const bundle = createProjectDiagnosticBundle(document, {
    remusVersion: KERNEL_BUILD.packageVersion,
    remusCommit: KERNEL_BUILD.sourceCommit,
    app: APP_BUILD
  });
  const fileName = `${exportFileStem(document.name)}.openzcad-diagnostic.json`;
  downloadText(
    fileName,
    `${JSON.stringify(bundle, null, 2)}\n`,
    'application/json'
  );
  return `Exported sanitized diagnostics to ${fileName}.`;
}
