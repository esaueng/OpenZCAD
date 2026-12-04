export function prepareCloudflareVersionArtifact(options: {
  workerDirectory: string;
  assetsDirectory: string;
  outputDirectory: string;
}): {
  worker: string;
  assets: string;
};
