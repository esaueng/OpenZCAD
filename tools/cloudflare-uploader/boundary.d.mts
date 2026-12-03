export function parseJsonc<T = unknown>(source: string, label?: string): T;

export function createCloudflareUploadConfig(
  config: Record<string, unknown>
): Record<string, unknown>;

export function cloudflareAssetDigest(assetsDirectory: string): {
  files: number;
  sha256: string;
};

export function establishCloudflareUploadBoundary(options: {
  artifactDirectory: string;
  configPath: string;
  manifestPath: string;
  expectedCommit: string;
}): string;
