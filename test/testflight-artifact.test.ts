import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  prepareTestflightArtifact,
  stageTestflightArtifact
} from '../scripts/testflight-artifact.mjs';

const temporaryRoots: string[] = [];
const commit = 'a'.repeat(40);

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'openzcad-testflight-artifact-'));
  temporaryRoots.push(root);
  const web = join(root, 'built-web');
  const artifact = join(root, 'artifact');
  const repo = join(root, 'repo');
  mkdirSync(join(web, 'assets'), { recursive: true });
  mkdirSync(join(repo, 'apps/ipad/OpenZCAD.xcodeproj'), { recursive: true });
  mkdirSync(join(repo, 'apps/ipad/Resources'), { recursive: true });
  writeFileSync(
    join(repo, 'apps/ipad/OpenZCAD.xcodeproj/project.pbxproj'),
    '// test project\n'
  );
  writeFileSync(join(web, 'index.html'), '<!doctype html>\n');
  writeFileSync(join(web, 'assets/app.js'), 'console.log("app");\n');
  writeFileSync(
    join(web, 'build-meta.json'),
    `${JSON.stringify({
      format: 'openzcad-build-metadata',
      commit,
      version: '2026.1.400',
      remus: { version: '2026.1.200', commit: 'b'.repeat(40) }
    })}\n`
  );
  return { root, web, artifact, repo };
}

describe('TestFlight artifact boundary', () => {
  afterEach(() => {
    for (const root of temporaryRoots.splice(0))
      rmSync(root, { recursive: true, force: true });
  });

  it('stages the verified Web resource tree into a fresh checkout', () => {
    const paths = fixture();
    const manifest = prepareTestflightArtifact({
      webDirectory: paths.web,
      artifactDirectory: paths.artifact,
      expectedCommit: commit
    });
    expect(manifest).toMatchObject({
      commit,
      version: '2026.1.400',
      web: { files: 3 }
    });
    const staged = stageTestflightArtifact({
      artifactDirectory: paths.artifact,
      repoRoot: paths.repo,
      expectedCommit: commit,
      expectedVersion: '2026.1.400'
    });
    expect(staged.version).toBe('2026.1.400');
    expect(staged.destination).toBe(
      join(paths.repo, 'apps/ipad/Resources/Web')
    );
  });

  it('refuses changed or extra artifact data', () => {
    const changed = fixture();
    prepareTestflightArtifact({
      webDirectory: changed.web,
      artifactDirectory: changed.artifact,
      expectedCommit: commit
    });
    writeFileSync(join(changed.artifact, 'Web/index.html'), 'changed\n');
    expect(() =>
      stageTestflightArtifact({
        artifactDirectory: changed.artifact,
        repoRoot: changed.repo,
        expectedCommit: commit,
        expectedVersion: '2026.1.400'
      })
    ).toThrow('does not match its manifest');

    const extra = fixture();
    prepareTestflightArtifact({
      webDirectory: extra.web,
      artifactDirectory: extra.artifact,
      expectedCommit: commit
    });
    writeFileSync(join(extra.artifact, 'release.sh'), 'echo unsafe\n');
    expect(() =>
      stageTestflightArtifact({
        artifactDirectory: extra.artifact,
        repoRoot: extra.repo,
        expectedCommit: commit,
        expectedVersion: '2026.1.400'
      })
    ).toThrow('unexpected top-level data');
  });

  it('refuses symlinks and executable files before staging', () => {
    const alias = fixture();
    prepareTestflightArtifact({
      webDirectory: alias.web,
      artifactDirectory: alias.artifact,
      expectedCommit: commit
    });
    symlinkSync('/proc/self/environ', join(alias.artifact, 'Web/leak.txt'));
    expect(() =>
      stageTestflightArtifact({
        artifactDirectory: alias.artifact,
        repoRoot: alias.repo,
        expectedCommit: commit,
        expectedVersion: '2026.1.400'
      })
    ).toThrow('must not be a symlink');

    const executable = fixture();
    prepareTestflightArtifact({
      webDirectory: executable.web,
      artifactDirectory: executable.artifact,
      expectedCommit: commit
    });
    const script = join(executable.artifact, 'Web/assets/app.js');
    chmodSync(script, 0o755);
    expect(() =>
      stageTestflightArtifact({
        artifactDirectory: executable.artifact,
        repoRoot: executable.repo,
        expectedCommit: commit,
        expectedVersion: '2026.1.400'
      })
    ).toThrow('must not be executable');
  });

  it('binds the staged resources to the dispatched commit', () => {
    const paths = fixture();
    prepareTestflightArtifact({
      webDirectory: paths.web,
      artifactDirectory: paths.artifact,
      expectedCommit: commit
    });
    expect(() =>
      stageTestflightArtifact({
        artifactDirectory: paths.artifact,
        repoRoot: paths.repo,
        expectedCommit: 'c'.repeat(40),
        expectedVersion: '2026.1.400'
      })
    ).toThrow('manifest is invalid');

    expect(() =>
      stageTestflightArtifact({
        artifactDirectory: paths.artifact,
        repoRoot: paths.repo,
        expectedCommit: commit,
        expectedVersion: '2099.999.999'
      })
    ).toThrow('manifest is invalid');
  });
});
