import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CI_CHECKS_PATH } from './ci-workflow';

describe('workflow runner policy', () => {
  it('keeps every workflow on a named hosted runner', () => {
    const workflowDirectory = '.github/workflows';
    const expectedRunners: Record<string, string[]> = {
      'history-privacy.yml': ['ubuntu-24.04', 'ubuntu-24.04'],
      'history-privacy-request.yml': ['ubuntu-24.04'],
      'ci.yml': [],
      'ci-recovery.yml': ['ubuntu-24.04'],
      'public-commit-metadata.yml': ['ubuntu-24.04'],
      'checks.yml': Array<string>(10).fill('ubuntu-24.04'),
      'daily-validation.yml': Array(5).fill('ubuntu-24.04'),
      'cloudflare.yml': ['ubuntu-latest', 'ubuntu-latest'],
      'codeql.yml': ['ubuntu-24.04'],
      'macos-desktop.yml': ['macos-26'],
      'testflight.yml': ['ubuntu-24.04', 'xcode-27'],
      'desktop-native.yml': ['ubuntu-latest'],
      'mls-wasm.yml': ['ubuntu-latest'],
      'production-health.yml': ['ubuntu-latest'],
      'promote-stable.yml': ['ubuntu-24.04', 'ubuntu-24.04'],
      'release-agent-bridge.yml': ['ubuntu-24.04', 'ubuntu-24.04'],
      'update-remus.yml': ['ubuntu-latest', 'ubuntu-latest', 'ubuntu-latest'],
      'dependency-audit.yml': Array(3).fill('ubuntu-latest'),
      'dependency-review.yml': ['ubuntu-latest']
    };
    const workflowPaths = readdirSync(workflowDirectory)
      .filter((path) => path.endsWith('.yml') || path.endsWith('.yaml'))
      .sort();

    expect(workflowPaths).toEqual(Object.keys(expectedRunners).sort());
    for (const workflowPath of workflowPaths) {
      const workflow = readFileSync(
        `${workflowDirectory}/${workflowPath}`,
        'utf8'
      );
      const runners = [
        ...workflow.matchAll(/^[ \t]+runs-on:[ \t]*(\S+)[ \t]*$/gm)
      ].map((match) => match[1]);

      expect(runners).toEqual(expectedRunners[workflowPath]);
      if (workflowPath === 'public-commit-metadata.yml') {
        expect(workflow).toContain('push:\n    branches: [main]');
        expect(workflow).not.toMatch(/^[ \t]+merge_group:/m);
        expect(workflow).toContain('pull_request:');
        expect(workflow).toContain('workflow_dispatch:');
        expect(workflow).toContain('fetch-depth: 0');
        expect(workflow).toContain('persist-credentials: false');
        expect(workflow).toContain(
          'PR_BASE: ${{ github.event.pull_request.base.sha }}'
        );
        expect(workflow).toContain(
          'PR_HEAD: ${{ github.event.pull_request.head.sha }}'
        );
        expect(workflow).toContain('BEFORE_SHA: ${{ github.event.before }}');
        expect(workflow).toContain('elif [[ "$EVENT_NAME" == push ]]');
        expect(workflow).toContain('Commit metadata range is unavailable.');
        expect(workflow).toContain('contents: read');
        expect(workflow).not.toMatch(
          /pull_request_target|workflow_run|secrets(?:\.|:)|id-token: write|contents: write/
        );
      }
      if (workflowPath === 'testflight.yml') {
        // A paid macOS runner that signs and uploads a build: manual only,
        // never on a pull request, push, merge group or schedule.
        expect(workflow).toMatch(/^on:\n {2}workflow_dispatch:\n\n/m);
        expect(workflow).not.toMatch(
          /^ {2}(pull_request|pull_request_target|push|merge_group|schedule|workflow_run):/m
        );
        expect(workflow).toContain('contents: read');
        expect(workflow).not.toMatch(/id-token: write|contents: write/);

        const buildStart = workflow.indexOf('\n  build:');
        const uploadStart = workflow.indexOf('\n  upload:');
        expect(buildStart).toBeGreaterThan(0);
        expect(uploadStart).toBeGreaterThan(buildStart);
        const build = workflow.slice(buildStart, uploadStart);
        const upload = workflow.slice(uploadStart);
        expect(build).toContain('pnpm install --frozen-lockfile');
        expect(build).toContain('pnpm prepare:ipad');
        expect(build).not.toMatch(/secrets\.|APPLE_SIGNING|APP_STORE_CONNECT/);
        expect(upload).toContain('environment: testflight');
        expect(upload).toContain('testflight-artifact.mjs stage');
        expect(upload).toContain("SKIP_PREPARE: '1'");
        expect(upload).toContain('package-manager-cache: false');
        expect(upload).toContain('buildAppVersion');
        expect(upload).toContain('git diff --exit-code HEAD');
        expect(upload).not.toMatch(
          /pnpm install|pnpm prepare:ipad|pnpm\/action-setup|actions\/cache|^\s+cache:\s|run-id:|github-token:/m
        );
        const firstSecret = upload.indexOf('secrets.');
        expect(firstSecret).toBeGreaterThan(
          upload.indexOf('Verify and stage the inert app bundle')
        );

        const project = readFileSync(
          'apps/ipad/OpenZCAD.xcodeproj/project.pbxproj',
          'utf8'
        );
        expect(project).not.toMatch(
          /PBXShellScriptBuildPhase|PBXBuildRule|XCRemoteSwiftPackageReference|XCLocalSwiftPackageReference|XCSwiftPackageProductDependency|baseConfigurationReference|load-plugin|OTHER_SWIFT_FLAGS|shellScript/
        );
        const schemeDirectory =
          'apps/ipad/OpenZCAD.xcodeproj/xcshareddata/xcschemes';
        const schemes = readdirSync(schemeDirectory)
          .filter((path) => path.endsWith('.xcscheme'))
          .map((path) => readFileSync(`${schemeDirectory}/${path}`, 'utf8'));
        expect(schemes.length).toBeGreaterThan(0);
        for (const scheme of schemes)
          expect(scheme).not.toMatch(
            /PreActions|PostActions|ExecutionAction|ShellScriptAction/
          );
        const ipadFiles = readdirSync('apps/ipad', {
          recursive: true,
          encoding: 'utf8'
        });
        expect(
          ipadFiles.filter(
            (path) =>
              path.endsWith('.xcconfig') || path.endsWith('Package.swift')
          )
        ).toEqual([]);
        const releaseScript = readFileSync('scripts/testflight-ios.sh', 'utf8');
        expect(releaseScript).toContain(
          '[ "${GITHUB_ACTIONS:-}" = true ] && [ "${SKIP_PREPARE:-0}" != 1 ]'
        );
        expect(releaseScript).toMatch(
          /if \[ "\$\{SKIP_PREPARE:-0\}" != 1 \]; then[\s\S]+pnpm prepare:ipad[\s\S]+fi/
        );
      }
      if (workflowPath === 'codeql.yml') {
        // Advisory scanning follows main and must be able to finish there:
        // cancelling a ten-minute analysis on every merge starves it.
        expect(workflow).toContain('push:\n    branches: [main]');
        expect(workflow).not.toMatch(/^ {2}pull_request/m);
        expect(workflow).toContain('cancel-in-progress: false');
      }
      if (`${workflowDirectory}/${workflowPath}` === CI_CHECKS_PATH) {
        // Hosted shards install browser binaries only: the Ubuntu mirror
        // behind `--with-deps` stalled one shard in six for minutes.
        expect(workflow).toContain(
          '- run: pnpm exec playwright install chromium'
        );
        expect(workflow).not.toContain('install --with-deps');
      }
    }
  });

  it('isolates Remus supplier execution from repository-write credentials', () => {
    const workflow = readFileSync('.github/workflows/update-remus.yml', 'utf8');
    const prepareStart = workflow.indexOf('\n  prepare:');
    const publishStart = workflow.indexOf('\n  publish:');
    expect(prepareStart).toBeGreaterThan(0);
    expect(publishStart).toBeGreaterThan(prepareStart);
    const prepare = workflow.slice(prepareStart, publishStart);
    const publish = workflow.slice(publishStart);

    expect(prepare).toContain(
      '/usr/bin/env -u GH_TOKEN -u GITHUB_TOKEN pnpm install --frozen-lockfile'
    );
    expect(prepare).toContain('actions/upload-artifact@');
    expect(prepare).not.toContain('cache: pnpm');
    expect(prepare).not.toMatch(
      /environment: remus-updater|REMUS_UPDATER_APP_PRIVATE_KEY|create-github-app-token|permission-contents: write/
    );

    expect(publish).toContain('environment: remus-updater');
    expect(publish).toContain('actions/download-artifact@');
    expect(publish).toContain('/usr/bin/git apply --index');
    expect(publish).toContain('NEW_SHA: ${{ needs.check.outputs.sha }}');
    expect(publish).toContain(
      'lockfile !== pinRemusLockfile(baseLockfile, expected, version)'
    );
    expect(publish).not.toMatch(
      /needs\.prepare\.outputs\.(?:new_sha|old_sha|short_sha|package_version)/
    );
    expect(publish).toContain('Only the kernel manifest, pnpm-lock.yaml');
    expect(publish).toContain(
      'Kernel manifest changed outside the two Remus package pins.'
    );
    expect(publish).toContain('/usr/bin/gh auth setup-git');
    expect(publish).not.toMatch(
      /^\s+pnpm (?:install|update)|uses: pnpm\/action-setup/gm
    );
    expect(
      publish.indexOf('Verify and stage the inert update patch')
    ).toBeLessThan(publish.indexOf('Create GitHub App token'));

    const cloudflare = readFileSync('.github/workflows/cloudflare.yml', 'utf8');
    const upload = cloudflare.slice(cloudflare.indexOf('\n  upload:'));
    expect(upload).not.toContain('cache: pnpm');
  });

  it('keeps Cloudflare credentials out of install and build execution', () => {
    const workflow = readFileSync('.github/workflows/cloudflare.yml', 'utf8');
    const verifyStart = workflow.indexOf('\n  verify:');
    const uploadStart = workflow.indexOf('\n  upload:');
    expect(verifyStart).toBeGreaterThan(0);
    expect(uploadStart).toBeGreaterThan(verifyStart);
    const verify = workflow.slice(verifyStart, uploadStart);
    const upload = workflow.slice(uploadStart);

    expect(verify).toContain('pnpm install --frozen-lockfile');
    expect(verify).toContain('pnpm build');
    expect(verify).not.toMatch(/CLOUDFLARE_(?:API_TOKEN|ACCOUNT_ID)/);
    expect(verify).toContain('actions/upload-artifact@');

    expect(upload).toContain('actions/download-artifact@');
    expect(upload).toContain('npm ci --ignore-scripts');
    expect(upload).toContain('tools/cloudflare-uploader/boundary.mjs');
    expect(upload).toContain('--no-bundle');
    expect(upload).not.toMatch(/pnpm install|pnpm build|cache: pnpm/);
    expect(upload).not.toMatch(/^ {4}env:/m);
    const credentialStep = upload.indexOf('CLOUDFLARE_API_TOKEN');
    expect(credentialStep).toBeGreaterThan(0);
    expect(upload.slice(0, credentialStep)).not.toMatch(
      /CLOUDFLARE_(?:API_TOKEN|ACCOUNT_ID)/
    );
    expect(upload.indexOf('Verify the inert upload boundary')).toBeLessThan(
      credentialStep
    );

    const rootPackage = JSON.parse(readFileSync('package.json', 'utf8')) as {
      devDependencies: { wrangler: string };
    };
    const uploaderPackage = JSON.parse(
      readFileSync('tools/cloudflare-uploader/package.json', 'utf8')
    ) as { dependencies: { wrangler: string } };
    expect(uploaderPackage.dependencies.wrangler).toBe(
      rootPackage.devDependencies.wrangler
    );
    expect(upload).toContain(
      `if [[ "$version" != '${rootPackage.devDependencies.wrangler}' ]]`
    );
  });

  it('keeps the uploader lockfile clear of every root security override range', () => {
    const rootOverrides = (
      JSON.parse(readFileSync('package.json', 'utf8')) as {
        pnpm: { overrides: Record<string, string> };
      }
    ).pnpm.overrides;
    const uploaderLock = JSON.parse(
      readFileSync('tools/cloudflare-uploader/package-lock.json', 'utf8')
    ) as { packages: Record<string, { version?: string }> };
    const parse = (version: string) =>
      (version.split('-')[0] ?? '').split('.').map(Number);
    const compare = (left: string, right: string) => {
      const [a, b] = [parse(left), parse(right)];
      for (let index = 0; index < 3; index += 1) {
        const difference = (a[index] ?? 0) - (b[index] ?? 0);
        if (difference !== 0) return difference;
      }
      return 0;
    };
    const satisfies = (version: string, range: string) =>
      range.split(/\s+/).every((comparator) => {
        const match = /^(>=|<)(\d+\.\d+\.\d+)$/.exec(comparator);
        if (!match) throw new Error(`Unsupported override range: ${range}`);
        const order = compare(version, match[2] ?? '');
        return match[1] === '>=' ? order >= 0 : order < 0;
      });

    const vulnerable: string[] = [];
    let checkedOverrides = 0;
    for (const selector of Object.keys(rootOverrides)) {
      const at = selector.lastIndexOf('@');
      const name = selector.slice(0, at);
      const range = selector.slice(at + 1);
      for (const [path, entry] of Object.entries(uploaderLock.packages)) {
        if (!path.endsWith(`node_modules/${name}`) || !entry.version) continue;
        checkedOverrides += 1;
        if (satisfies(entry.version, range)) {
          vulnerable.push(`${path}@${entry.version} matches ${selector}`);
        }
      }
    }
    expect(checkedOverrides).toBeGreaterThan(0);
    expect(vulnerable).toEqual([]);
  });
});
