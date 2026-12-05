import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type UserConfig } from 'vite';
import { buildAppVersion } from '../../scripts/app-version.mjs';
import {
  installedPackageDirs,
  packageFiles,
  verifyRemusArtifacts
} from '../../scripts/remus-artifacts.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

export default defineConfig((): UserConfig => {
  if (process.env.REMUS_WASM_PKG || process.env.REMUS_WASM_IO_PKG)
    throw new Error('The openzcad-mcp bundle refuses local Remus overlays.');

  const packageDirs = installedPackageDirs(repoRoot);
  verifyRemusArtifacts({ repoRoot, packageDirs });
  const { version } = buildAppVersion(repoRoot, {
    fetch: true,
    required: true
  });

  // Keep the verified Node entry points byte for byte so their relative
  // filesystem reads load the WASM modules alongside them.
  const entries = new Map<string, string>();
  const assets = ['LICENSE', 'NOTICE', 'THIRD-PARTY-NOTICES.md'].map(
    (file) => ({
      fileName: file,
      source: readFileSync(join(repoRoot, file))
    })
  );
  for (const [name, directory] of Object.entries(packageDirs)) {
    const metadata = JSON.parse(
      readFileSync(join(directory, 'package.json'), 'utf8')
    ) as { exports: { '.': { node: string } } };
    const entry = metadata.exports['.'].node.replace(/^\.\//, '');
    entries.set(name, `./${name}/${entry}`);
    for (const file of packageFiles(directory)) {
      if (
        file === entry ||
        file.endsWith('.wasm') ||
        file === 'LICENSE-APACHE' ||
        file === 'NOTICE'
      )
        assets.push({
          fileName: `${name}/${file}`,
          source: readFileSync(join(directory, file))
        });
    }
  }

  return {
    define: { __OPENZCAD_APP_VERSION__: JSON.stringify(version) },
    ssr: { noExternal: true },
    build: {
      ssr: 'src/cli.ts',
      target: 'node22',
      license: { fileName: 'DEPENDENCY-LICENSES.md' },
      emitAssets: true,
      minify: false,
      rolldownOptions: {
        external: (id) => entries.has(id),
        output: {
          banner: '#!/usr/bin/env node',
          entryFileNames: 'openzcad-mcp.mjs',
          codeSplitting: false,
          paths: (id) => entries.get(id) ?? id
        }
      }
    },
    plugins: [
      {
        name: 'openzcad-mcp-assets',
        buildStart() {
          for (const asset of assets)
            this.emitFile({ type: 'asset', ...asset });
        }
      }
    ]
  };
});
