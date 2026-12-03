/**
 * The package must run in browsers, Web Workers and the Tauri WKWebView, so
 * its runtime source may use WebCrypto and web streams but no Node APIs.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const sourceDir = new URL('./', import.meta.url);
const runtimeFiles = readdirSync(sourceDir).filter(
  (name) =>
    name.endsWith('.ts') &&
    !name.endsWith('.test.ts') &&
    name !== 'test-support.ts'
);

/**
 * The one third-party runtime import, ADR-024's ML-KEM source. It is pure
 * JavaScript, reached only through `ml-kem.ts`, and pinned exactly, so a new
 * dependency or a second importer still fails here.
 */
const ML_KEM_FILE = 'ml-kem.ts';
const ML_KEM_SPECIFIER = '@noble/post-quantum/ml-kem.js';
const ML_KEM_PACKAGE = '@noble/post-quantum';

describe('runtime portability', () => {
  it('finds the runtime sources', () => {
    expect(runtimeFiles).toContain('index.ts');
    expect(runtimeFiles).toContain('envelope.ts');
  });

  it.each(runtimeFiles)('%s uses no Node-only APIs or dependencies', (name) => {
    const source = readFileSync(new URL(name, sourceDir), 'utf8');
    expect(source).not.toMatch(/from ['"]node:/);
    expect(source).not.toMatch(/\brequire\(/);
    expect(source).not.toMatch(/\b(Buffer|process|__dirname)\b/);
    for (const [, specifier] of source.matchAll(/from '([^']+)'/g)) {
      if (name === ML_KEM_FILE && specifier === ML_KEM_SPECIFIER) continue;
      expect(specifier, `${name} imports ${specifier}`).toMatch(/^\.\//);
    }
  });

  it('the package declares only the pinned ML-KEM dependency', () => {
    const manifest = JSON.parse(
      readFileSync(new URL('../package.json', sourceDir), 'utf8')
    ) as Record<string, unknown>;
    const dependencies = manifest.dependencies as Record<string, string>;
    expect(Object.keys(dependencies)).toEqual([ML_KEM_PACKAGE]);
    // An exact version: a range could pull an unreviewed release.
    expect(dependencies[ML_KEM_PACKAGE]).toMatch(/^\d+\.\d+\.\d+$/);
    expect(manifest.peerDependencies).toBeUndefined();
  });

  it('imports the ML-KEM package from one file only', () => {
    const importers = runtimeFiles.filter((name) =>
      readFileSync(new URL(name, sourceDir), 'utf8').includes(ML_KEM_PACKAGE)
    );
    expect(importers).toEqual([ML_KEM_FILE]);
  });
});
