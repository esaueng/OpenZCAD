import { readdirSync, readFileSync } from 'node:fs';
import { posix, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Gesture-only run modules stay out of the launcher's entry chunk only while
 * nothing in it imports them statically. A static import beside the
 * `import()` does not fail the build: Rolldown only warns
 * (INEFFECTIVE_DYNAMIC_IMPORT) and keeps the whole module in the entry,
 * which is how the units-conversion commit path sat there unseen. Type
 * imports are erased and stay allowed.
 */
const src = resolve(__dirname, '..');
const read = (path: string) => readFileSync(resolve(src, path), 'utf8');

/** Every non-test source file under `src`, relative to it. */
function sourceFiles(): string[] {
  return readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.(ts|tsx)$/.test(file))
    .filter((file) => !/\.test\.(ts|tsx)$/.test(file))
    .map((file) => file.split(sep).join('/'));
}

/** The specifiers `source` imports with a value (not `import type`). */
function valueImports(source: string): string[] {
  return [...source.matchAll(/^import\s+(?!type\s)[^;]*?from\s+'([^']+)';/gms)]
    .map((match) => match[1]!)
    .concat(
      [
        ...source.matchAll(/^export\s+(?!type\s)[^;]*?from\s+'([^']+)';/gms)
      ].map((match) => match[1]!)
    );
}

/**
 * Whether `source` loads `module` (a file name without its extension),
 * statically or with `import()`, with or without an extension.
 */
function loadsModule(source: string, module: string): boolean {
  const names = new RegExp(`/${module}(\\.(?:[cm]?[jt]sx?))?$`);
  return (
    valueImports(source).some((specifier) => names.test(specifier)) ||
    [...source.matchAll(/import\(\s*'([^']+)'/g)].some((match) =>
      names.test(match[1]!)
    )
  );
}

/** The source file `specifier` names from `file`, or null for a package. */
function resolved(file: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null;
  const path = posix.join(posix.dirname(file), specifier);
  return (
    ['', '.ts', '.tsx', '/index.ts']
      .map((suffix) => `${path}${suffix}`)
      .find((candidate) => sourceSet.has(candidate)) ?? null
  );
}
const sourceSet = new Set(sourceFiles());

/** Every file `main.tsx` imports with a value, however far down. */
function entryFiles(): Set<string> {
  const reached = new Set<string>();
  const pending = ['main.tsx'];
  while (pending.length > 0) {
    const file = pending.pop()!;
    if (reached.has(file)) continue;
    reached.add(file);
    for (const specifier of valueImports(read(file))) {
      const next = resolved(file, specifier);
      if (next) pending.push(next);
    }
  }
  return reached;
}

describe('what only an open workspace needs', () => {
  it('is reached by nothing the entry chunk loads', () => {
    const parts = 'components/workspaceParts.ts';
    const held = valueImports(read(parts)).map((specifier) =>
      resolved(parts, specifier)
    );
    expect(held).toContain('components/TopBar.tsx');
    expect(held).toContain('lib/inPlace/edit.ts');
    const entry = entryFiles();
    expect(entry).toContain('App.tsx');
    expect(entry).toContain('components/WorkspaceChrome.tsx');
    expect([parts, ...held].filter((file) => entry.has(file!))).toEqual([]);
  });
});

describe('gesture-only run modules', () => {
  it.each([
    ['App.tsx', './lib/projectDuplicateRun'],
    ['App.tsx', './lib/unitsConversionRun'],
    ['App.tsx', './lib/unitsConversion'],
    ['App.tsx', './lib/cloudDataDeletionRun'],
    ['App.tsx', './lib/accountProjectRestoreRun'],
    ['App.tsx', './lib/signOutRun'],
    ['App.tsx', './lib/thumbnailRegenerationRun'],
    ['App.tsx', './lib/fileImportRun'],
    ['App.tsx', './lib/libraryRenameRun'],
    ['App.tsx', './lib/drawing/assistantPreflight'],
    ['App.tsx', './lib/importProjectName'],
    ['App.tsx', './lib/libraryProjectRename'],
    ['App.tsx', './lib/projectBackupTransfer'],
    // #2861's second pass.
    ['App.tsx', './lib/accountGestureRun'],
    ['App.tsx', './lib/conflictResolution'],
    ['App.tsx', './lib/desktopSignInRun'],
    ['App.tsx', './lib/importSourceArchiveRun'],
    ['App.tsx', './lib/projectRestoreRun'],
    ['App.tsx', './lib/projectBackupWorkerClient'],
    ['App.tsx', './lib/aiPatchPreflight'],
    ['components/ConvertUnitsDialog.tsx', '../lib/unitsConversion']
  ])('%s loads %s only on its gesture', (file, specifier) => {
    const source = read(file);
    expect(valueImports(source)).not.toContain(specifier);
  });

  it('App loads each of them dynamically', () => {
    const app = read('App.tsx');
    for (const specifier of [
      './lib/projectDuplicateRun',
      './lib/unitsConversionRun',
      './lib/cloudDataDeletionRun',
      './lib/accountProjectRestoreRun',
      './lib/signOutRun',
      './lib/thumbnailRegenerationRun',
      './lib/libraryRenameRun',
      './lib/projectBackupTransfer',
      './lib/accountGestureRun',
      './lib/desktopSignInRun',
      './lib/importSourceArchiveRun',
      './lib/projectRestoreRun',
      './lib/aiPatchPreflight',
      './lib/drawing/assistantPreflight'
    ])
      expect(app).toContain(`import('${specifier}')`);
    // The file-import run is loaded through one loader the handlers share.
    expect(app).toContain(
      "const fileImportRun = () => import('./lib/fileImportRun');"
    );
  });

  it.each([
    ['dxfImport', 'lib/fileImportRun.ts'],
    ['meshImportWorkerClient', 'lib/fileImportRun.ts'],
    ['shaprMigration', 'lib/fileImportRun.ts'],
    ['importProjectName', 'lib/fileImportRun.ts'],
    ['libraryProjectRename', 'lib/libraryRenameRun.ts'],
    ['projectBackupWorkerClient', 'lib/projectRestoreRun.ts'],
    ['conflictResolution', 'lib/accountGestureRun.ts']
  ])(
    '%s loads only through %s, so the two are cached together',
    (module, run) => {
      // A run module in front of the chunk its gesture used to load first is
      // cached exactly when that chunk is only while nothing else loads the
      // chunk. #2870 review: Download all data warms the backup writer, so
      // under Save Data an offline export worked while a wrapper in front of
      // it stayed cold. Such moves live in the chunk itself instead
      // (projectBackupTransfer, drawing/assistantPreflight).
      const loaders = sourceFiles()
        .filter((file) => file !== run)
        .filter((file) => loadsModule(read(file), module));
      expect(loaders).toEqual([]);
    }
  );

  it('finds a module however it is loaded', () => {
    for (const source of [
      "import { a } from './dxfImport';",
      "import { a } from '../lib/dxfImport.js';",
      "const m = await import('./dxfImport');",
      "const m = await import(\n  './dxfImport.ts'\n);",
      "export { a } from './dxfImport';"
    ])
      expect(loadsModule(source, 'dxfImport'), source).toBe(true);
    for (const source of [
      "import type { A } from './dxfImport';",
      "import { a } from './dxfImportPlan';",
      "const m = await import('./otherDxfImport');"
    ])
      expect(loadsModule(source, 'dxfImport'), source).toBe(false);
  });

  it('reads value imports and skips type imports', () => {
    expect(
      valueImports(
        [
          "import type * as Run from './run';",
          "import { a,\n  b } from './values';",
          "export { c } from './more';"
        ].join('\n')
      )
    ).toEqual(['./values', './more']);
  });

  it('closes the cloud project mirror at confirmation, before the deletion module loads', () => {
    // Review of #2678: closed after the load, an edit queued meanwhile could
    // upload to an account the user had just confirmed erasing.
    const app = read('App.tsx');
    const handler = app.slice(
      app.indexOf('async function handleDeleteCloudData('),
      app.indexOf('await run.deleteCloudData(')
    );
    const close = handler.indexOf(
      'cloudProjectAutosaveRef.current?.closeProject()'
    );
    expect(close).toBeGreaterThan(0);
    expect(close).toBeLessThan(handler.indexOf('await cloudDataDeletionRun()'));
  });
});
