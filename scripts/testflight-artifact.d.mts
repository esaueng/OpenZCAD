export function testflightTreeDigest(directory: string): {
  files: number;
  sha256: string;
};

export function prepareTestflightArtifact(options: {
  webDirectory: string;
  artifactDirectory: string;
  expectedCommit: string;
}): {
  format: string;
  formatVersion: number;
  commit: string;
  version: string;
  web: { files: number; sha256: string };
};

export function stageTestflightArtifact(options: {
  artifactDirectory: string;
  repoRoot: string;
  expectedCommit: string;
  expectedVersion: string;
}): { destination: string; version: string };
