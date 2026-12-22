import { readdirSync, readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Project-file gestures whose bodies moved out of `App.tsx` behind the load
 * each one already awaited first (#2861): backup restore, start-screen
 * files, Insert project, Import CAD files' STEP arm, Image, and Archive local
 * sources. Driving `App` for each first gesture is impractical, so this
 * reads its source: every load sits where the gesture loaded before, inside
 * the same `try` whose `catch` reports a module that will not load in the
 * handler's own words, after the busy state the user sees first.
 */
const src = resolve(__dirname, '..');
const read = (path: string) => readFileSync(resolve(src, path), 'utf8');
const app = read('App.tsx');

/** The body of App's `name` handler, up to its closing brace. */
function handler(name: string): string {
  const start = app.indexOf(`  async function ${name}(`);
  expect(start, name).toBeGreaterThan(0);
  const end = app.indexOf('\n  }\n', start);
  return app.slice(start, end);
}

/**
 * The start of the `catch` block of the innermost `try` around `load` in
 * `body`.
 */
function catchAround(body: string, load: string): string {
  const at = body.indexOf(load);
  expect(at, load).toBeGreaterThan(0);
  const opened = body.lastIndexOf('try {', at);
  expect(opened, `a try before ${load}`).toBeGreaterThan(0);
  const rest = body.slice(at).search(/\} catch (\(error\) )?\{/);
  const caught = rest < 0 ? -1 : at + rest;
  expect(caught, `a catch after ${load}`).toBeGreaterThan(at);
  // No other try opens between the load and its catch.
  expect(body.slice(at, caught)).not.toContain('try {');
  return body.slice(caught, caught + 900);
}

/** Every non-test source file under `src`, relative to it. */
function sourceFiles(): string[] {
  return readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.(ts|tsx)$/.test(file))
    .filter((file) => !/\.test\.(ts|tsx)$/.test(file))
    .map((file) => file.split(sep).join('/'));
}

describe('project-file gestures load their runs on the gesture', () => {
  it('a backup restore that cannot load its run says Project import failed', () => {
    const body = handler('handleImportProject');
    const load = "await import('./lib/projectRestoreRun')";
    // The card and the busy state come first, as before the move.
    expect(body.indexOf('setProjectTransferBusy(true)')).toBeLessThan(
      body.indexOf(load)
    );
    expect(body.indexOf("kind: 'restore'")).toBeLessThan(body.indexOf(load));
    const caught = catchAround(body, load);
    expect(caught).toContain('describeProjectImportFailure(error, file)');
    expect(caught).toContain('Project import failed.');
    expect(caught).toContain("sink.finish({ tone: 'error'");
  });

  it('an Image that cannot load its insert says the image could not be placed', () => {
    const body = handler('insertReferenceImage');
    const load = "await import('./lib/referenceImageInsert')";
    expect(body.indexOf('setStatus(`Placing ${file.name}…`)')).toBeLessThan(
      body.indexOf(load)
    );
    expect(catchAround(body, load)).toContain(
      "errorMessage(error, 'The image could not be placed.')"
    );
  });

  it('an Insert project that cannot load its run refuses on the card', () => {
    const body = handler('handleInsertProject');
    const load = 'await projectInsertRun()';
    expect(body.indexOf('startImportAbort()')).toBeLessThan(body.indexOf(load));
    const caught = catchAround(body, load);
    expect(caught).toContain('refuseImportOnCard(');
    expect(caught).toContain('`Could not insert ${file.name}.`');
    expect(body).toContain('insert.insertProjectFromHost(fileImportHost(), {');
  });

  it('an archive that cannot load its run reports every source as not uploaded', () => {
    const body = handler('archiveLocalSourcesRun');
    const load = "await import('./lib/importSourceArchiveRun')";
    expect(body.indexOf('`Archiving ${countLabel(')).toBeLessThan(
      body.indexOf(load)
    );
    const caught = catchAround(body, load);
    // The same sentence an offline run gives when every upload fails, and a
    // result an account save turns into its "still need uploading" note.
    expect(caught).toContain(
      "`Archive local sources: upload failed for ${failed.join(', ')} — try again.`"
    );
    expect(caught).toContain('return { archived: [], missing: [], failed };');
    // #2861 review: said only while the archived project is still open, as
    // the run's own outcome is.
    expect(caught).toMatch(
      /if \(managerRef\.current === originatingManager\)\s*setStatus\(\s*`Archive local sources: upload failed/
    );
    // The run itself is outside the try: what it throws reaches the caller
    // as it did before the move.
    expect(body.indexOf('run.archiveLocalSources(')).toBeGreaterThan(
      body.indexOf('} catch {')
    );
  });

  it('start-screen files and the STEP arm load first, as before', () => {
    const start = handler('handleStartScreenFiles');
    expect(start.indexOf('await ')).toBe(
      start.indexOf("await import('./lib/startScreenImport')")
    );
    const file = handler('handleImportFile');
    const stepArm = file.slice(file.lastIndexOf('await stepImportRun()'));
    expect(stepArm).toMatch(
      /^await stepImportRun\(\);\s+await importCadFileFromHost\(\s*host,/
    );
  });

  // A library import that fails deletes the project made for it, so it is
  // judged by its own card alone: every card an import shows comes from the
  // host it was given, never from the workspace directly.
  it('every import reports through the host it was started with', () => {
    expect(app).toContain(
      'async function handleImportFiles(files: File[], host = fileImportHost())'
    );
    const files = handler('handleImportFiles');
    expect(files).toContain('await handleImportFile(files[0]!, host);');
    for (const body of [
      files.slice(files.indexOf('{')),
      handler('handleImportFile')
    ])
      expect(body).not.toMatch(
        /fileImportHost\(\)|(?<!host\.)(?:refuseImportOnCard|createImportProgressSink)\(/
      );
  });

  it('a failed library import is deleted as the project closes, off the shelf first', () => {
    const start = app.indexOf('  function discardFailedStartImport(');
    const body = app.slice(start, app.indexOf('\n  }\n', start));
    const order = [
      'void handleGoHome(undefined, async () => {',
      'setProjects((current) =>',
      'await settleThumbnailUploads();',
      'await destroyProjects([made])'
    ].map((step) => body.indexOf(step));
    expect(order.every((at) => at > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // Only once the project is closed, and before the shelf is listed.
    const home = handler('handleGoHome');
    const closed = home.indexOf('onClosed?.()');
    expect(closed).toBeGreaterThan(home.indexOf('setDoc(null)'));
    expect(home.indexOf('await closed;')).toBeGreaterThan(closed);
    expect(home.indexOf('await closed;')).toBeLessThan(
      home.indexOf('await loadProjectSummaries(')
    );
  });

  it('App imports none of the runs statically', () => {
    for (const specifier of [
      './lib/projectRestoreRun',
      './lib/importSourceArchiveRun',
      './lib/startScreenImport',
      './lib/referenceImageInsert',
      './lib/projectBackupWorkerClient'
    ])
      expect(app).not.toMatch(
        new RegExp(`^import\\s+(?!type\\s)[^;]*?from\\s+'${specifier}';`, 'm')
      );
  });

  it('the restore run is the backup reader’s only loader, so they cache together', () => {
    const loaders = sourceFiles().filter((file) =>
      /(?:from\s+|import\(\s*)'[^']*\/projectBackupWorkerClient(?:\.[jt]s)?'/.test(
        read(file).replace(/^import\s+type\s[^;]*;/gm, '')
      )
    );
    expect(loaders).toEqual(['lib/projectRestoreRun.ts']);
  });
});
