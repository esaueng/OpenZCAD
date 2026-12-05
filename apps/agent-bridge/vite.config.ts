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

  // Two chunks behind a small entry. Live mode (`--live`) must not load the
  // exact kernel, whose Node module compiles its WASM as soon as it is
  // imported, so everything the entry reaches only through file mode's
  // dynamic import goes to its own chunk and loads only in file mode.
  const cliEntry = join(repoRoot, 'apps/agent-bridge/src/cli.ts');
  const liveModules = new Set<string>();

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
          chunkFileNames: 'openzcad-mcp-[name].mjs',
          codeSplitting: {
            groups: [
              {
                name: 'live',
                test: (id) => liveModules.has(id) && id !== cliEntry
              },
              { name: 'file-mode', test: (id) => !liveModules.has(id) }
            ]
          },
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
      },
      {
        name: 'openzcad-mcp-live-modules',
        // The modules the entry imports statically, through any depth.
        buildEnd() {
          const pending = [cliEntry];
          while (pending.length > 0) {
            const id = pending.pop()!;
            if (liveModules.has(id)) continue;
            liveModules.add(id);
            pending.push(...(this.getModuleInfo(id)?.importedIds ?? []));
          }
        }
      }
    ]
  };
});
