export const LOCAL_PROJECT_DATABASE_NAME = 'openzcad-v2';
export const LOCAL_PROJECT_DATABASE_VERSION = 14;
export const LOCAL_PROJECT_DOCUMENT_STORE = 'projects';
export const LOCAL_PROJECT_CHECKPOINT_STORE = 'projectCheckpointDocuments';
/** L03 (database version 14): a card image per save point, this device only. */
export const LOCAL_PROJECT_CHECKPOINT_THUMBNAIL_STORE = 'checkpointThumbnails';
export const LOCAL_PROJECT_BLOB_STORE = 'sourceBlobs';
export const LOCAL_PROJECT_CLAIM_STORE = 'sourceBlobClaims';
/** An ID a project gave up for another, and which one. */
export const LOCAL_PROJECT_ALIAS_STORE = 'projectIdentityAliases';

/** Changes in the same transaction as each preview insertion. */
export const PREVIEW_GENERATION = 'preview-generation';
export class StalePreviewEstimate extends Error {}
export const previewChargeKey = (checksum: string) =>
  'preview-bytes:' + checksum;
export interface PreviewCharge {
  claimKey: string;
  previewChecksum: string;
  previewBytes: number;
}
