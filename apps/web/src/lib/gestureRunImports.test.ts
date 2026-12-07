import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
    ['App.tsx', './lib/projectBackupRun'],
    ['App.tsx', './lib/libraryRenameRun'],
    ['App.tsx', './lib/drawing/assistantPatchRun'],
    ['App.tsx', './lib/importProjectName'],
    ['App.tsx', './lib/libraryProjectRename'],
    ['App.tsx', './lib/projectBackupTransfer'],
    ['lib/e2ee/accountRecordRotation.ts', './accountRecordCarryOver'],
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
      './lib/projectBackupRun',
      './lib/libraryRenameRun',
      './lib/drawing/assistantPatchRun'
    ])
      expect(app).toContain(`import('${specifier}')`);
    // The file-import run is loaded through one loader the handlers share.
    expect(app).toContain(
      "const fileImportRun = () => import('./lib/fileImportRun');"
    );
    expect(read('lib/e2ee/accountRecordRotation.ts')).toContain(
      "await import('./accountRecordCarryOver')"
    );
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
