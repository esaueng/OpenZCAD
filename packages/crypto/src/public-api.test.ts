import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import * as crypto from './index';
import * as postQuantum from './post-quantum';
import * as postQuantumByName from '@openzcad/crypto/post-quantum';

it('keeps key/randomness injectors out of the public crypto entry', () => {
  expect(
    Object.keys(crypto).filter((name) =>
      /With$|ForTests$|^envelopeKeyFromBytes$/.test(name)
    )
  ).toEqual([]);
  expect(crypto.signMlsAuthorityManifest).toBeTypeOf('function');
  expect(crypto.verifyMlsAuthorityManifest).toBeTypeOf('function');
  expect(crypto.signMlsCommitSubmission).toBeTypeOf('function');
  expect(crypto.verifyMlsCommitSubmission).toBeTypeOf('function');
  // New module exports must be consciously added to the public contract.
  expect(
    readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
  ).not.toMatch(/export\s+\*\s+from/);
});

it('keeps Seal 2 and ML-KEM out of the index until the app adopts them', () => {
  // The web app imports the index as a namespace, so anything exported
  // there is bundled; the post-quantum entry keeps ML-KEM out until used.
  const seal2Names = [
    'SEAL_VERSION_2',
    'sealKeyV2',
    'openSealedKeyV2',
    'generateMlKem768KeyPair',
    'mlKem768PublicKey',
    'ML_KEM_768_PUBLIC_KEY_BYTES',
    'ML_KEM_768_CIPHERTEXT_BYTES',
    'ML_KEM_768_SHARED_SECRET_BYTES',
    'ML_KEM_768_SEED_BYTES'
  ];
  expect(Object.keys(postQuantum).sort()).toEqual([...seal2Names].sort());
  for (const name of seal2Names)
    expect(Object.keys(crypto)).not.toContain(name);
  expect(postQuantum.SEAL_VERSION_2).toBe(2);
  expect(postQuantum.ML_KEM_768_PUBLIC_KEY_BYTES).toBe(1184);
  expect(postQuantum.ML_KEM_768_CIPHERTEXT_BYTES).toBe(1088);
  expect(postQuantum.ML_KEM_768_SHARED_SECRET_BYTES).toBe(32);
  expect(postQuantum.ML_KEM_768_SEED_BYTES).toBe(64);
  // The package declares the entry, and the index never imports ML-KEM.
  const manifest = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8')
  ) as { exports: Record<string, string> };
  expect(manifest.exports['./post-quantum']).toBe('./src/post-quantum.ts');
  expect(
    readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
  ).not.toMatch(/ml-kem|post-quantum|sealKeyV2/);
});

it('resolves the post-quantum entry by package name everywhere', () => {
  // A package alias matches its subpaths as a prefix, so without its own
  // entry `@openzcad/crypto/post-quantum` became `src/index.ts/post-quantum`.
  expect(postQuantumByName.sealKeyV2).toBe(postQuantum.sealKeyV2);
  const read = (path: string): string =>
    readFileSync(new URL(path, import.meta.url), 'utf8');
  const entry = "'@openzcad/crypto/post-quantum'";
  // Each config lists it before the spread that adds the package itself,
  // which would otherwise match first.
  for (const [config, packageAliases] of [
    ['../../../apps/web/vite.config.ts', '...Object.fromEntries('],
    ['../../../vitest.config.ts', '...workspaceAliases,']
  ] as const) {
    const text = read(config);
    expect(text, config).toContain(entry);
    expect(text.indexOf(packageAliases), config).toBeGreaterThan(-1);
    expect(text.indexOf(entry), config).toBeLessThan(
      text.indexOf(packageAliases)
    );
  }
  const tsconfig = JSON.parse(read('../../../tsconfig.base.json')) as {
    compilerOptions: { paths: Record<string, string[]> };
  };
  expect(
    tsconfig.compilerOptions.paths['@openzcad/crypto/post-quantum']
  ).toEqual(['./packages/crypto/src/post-quantum.ts']);
});
