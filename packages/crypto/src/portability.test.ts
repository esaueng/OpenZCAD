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
 * The one third-party runtime dependency, ADR-024's ML-KEM and ML-DSA
 * source. It is pure JavaScript, pinned exactly, and each algorithm is
 * reached through one file only (`ml-kem.ts`, `ml-dsa.ts`), so a new
 * dependency, another subpath or a second importer still fails here.
 */
const PQ_PACKAGE = '@noble/post-quantum';
const PQ_IMPORTS: Readonly<Record<string, string>> = {
  'ml-kem.ts': '@noble/post-quantum/ml-kem.js',
  'ml-dsa.ts': '@noble/post-quantum/ml-dsa.js'
};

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
      if (PQ_IMPORTS[name] === specifier) continue;
      expect(specifier, `${name} imports ${specifier}`).toMatch(/^\.\//);
    }
  });

  it('the package declares only the pinned post-quantum dependency', () => {
    const manifest = JSON.parse(
      readFileSync(new URL('../package.json', sourceDir), 'utf8')
    ) as Record<string, unknown>;
    const dependencies = manifest.dependencies as Record<string, string>;
    expect(Object.keys(dependencies)).toEqual([PQ_PACKAGE]);
    // An exact version: a range could pull an unreviewed release.
    expect(dependencies[PQ_PACKAGE]).toMatch(/^\d+\.\d+\.\d+$/);
    expect(manifest.peerDependencies).toBeUndefined();
  });

  it('imports the post-quantum package from one file per algorithm only', () => {
    const importers = runtimeFiles.filter((name) =>
      readFileSync(new URL(name, sourceDir), 'utf8').includes(PQ_PACKAGE)
    );
    expect(importers.sort()).toEqual(Object.keys(PQ_IMPORTS).sort());
    for (const [file, specifier] of Object.entries(PQ_IMPORTS)) {
      const source = readFileSync(new URL(file, sourceDir), 'utf8');
      const specifiers = [...source.matchAll(/from '(@[^']+)'/g)].map(
        ([, found]) => found
      );
      expect(specifiers, file).toEqual([specifier]);
    }
  });
});
