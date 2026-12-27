import {
  createReferenceImageId,
  MAX_REFERENCE_IMAGE_BYTES,
  MAX_REFERENCE_IMAGE_NAME_LENGTH,
  MAX_REFERENCE_IMAGE_PIXELS,
  referenceImageHeaderSize,
  sniffReferenceImageType,
  validateReferenceImageBytes,
  millimetresPerUnit,
  type ArtifactId,
  type ProjectDocument,
  type ReferenceImage,
  type ReferenceImagePlane
} from '@openzcad/shared';
import type { ArchiveArtifactInput } from './archiveArtifact';
import { LOCAL_ARTIFACT_ID_PREFIX } from './importArchival';
import {
  deleteSourceBlobIfUnreferenced,
  ensureLocalProjectStorage,
  loadSourceBlob,
  putSourceBlobIfAbsent,
  sha256Hex
} from './localProjectStore';
import { importSourceChecksums } from './sourceBlobClaims';
import { placeImage, type ImageSlot } from './inPlace/image';
import type { InPlaceContext } from './inPlace/tools';
import { addReferenceImage } from '@openzcad/document-core';

/*
 * I05: reading a picture into a reference image, and its bytes back out.
 * Lazy on purpose — the workspace shell only reaches this when the user
 * inserts an image or the viewport draws one.
 */

/** The width a new image takes: 100 mm, in the document's units. */
const DEFAULT_WIDTH_MM = 100;

export interface PrepareReferenceImageInput {
  file: File;
  document: ProjectDocument;
  plane: ReferenceImagePlane;
  /**
   * Uploads the picture as the image's `reference-image` artifact. It
   * throws where there is no account copy to archive into; the image then
   * keeps a device-local artifact id, exactly as an import does.
   */
  archive(input: ArchiveArtifactInput): Promise<string>;
  /** Decodes the picture to read its size; a seam for tests. */
  measure?: (blob: Blob) => Promise<{ width: number; height: number }>;
}

async function measureBitmap(
  blob: Blob
): Promise<{ width: number; height: number }> {
  const bitmap = await createImageBitmap(blob);
  try {
    return { width: bitmap.width, height: bitmap.height };
  } finally {
    bitmap.close();
  }
}

function imageName(fileName: string, document: ProjectDocument): string {
  const stem =
    fileName
      .replace(/\.[^.]*$/, '')
      .trim()
      .slice(0, MAX_REFERENCE_IMAGE_NAME_LENGTH - 4) || 'Image';
  const taken = new Set(
    (document.referenceImages?.images ?? []).map((image) => image.name)
  );
  if (!taken.has(stem)) return stem;
  for (let index = 2; ; index += 1) {
    const candidate = `${stem} ${index}`;
    if (!taken.has(candidate)) return candidate;
  }
}

let pageClaimId: string | undefined;

/**
 * This page's claim on the pictures it stores, until the project that names
 * them is saved. One for all of them: a picture chosen again takes over the
 * bytes of the earlier choice, and must be able to let them go.
 */
function pictureClaimId(): string {
  return (pageClaimId ??= `picture:${crypto.randomUUID()}`);
}

/**
 * Checks, stores and (where it can) archives a picture, and returns the
 * image record to insert. The bytes go to the content-addressed source blob
 * store before anything else, so the document only ever names them by hash.
 * Refusals throw with the sentence to show.
 */
export async function prepareReferenceImage({
  file,
  document,
  plane,
  archive,
  measure = measureBitmap
}: PrepareReferenceImageInput): Promise<PreparedReferenceImage> {
  if (file.size > MAX_REFERENCE_IMAGE_BYTES) {
    throw new Error(
      `${file.name} is larger than ${MAX_REFERENCE_IMAGE_BYTES / (1024 * 1024)} MB. Insert a smaller picture.`
    );
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const contentType = sniffReferenceImageType(bytes);
  if (!contentType) {
    throw new Error(`${file.name} is not a PNG or JPEG image.`);
  }
  const checkSize = (size: { width: number; height: number }) => {
    if (
      !Number.isSafeInteger(size.width) ||
      !Number.isSafeInteger(size.height) ||
      size.width < 1 ||
      size.height < 1 ||
      Math.max(size.width, size.height) > MAX_REFERENCE_IMAGE_PIXELS
    ) {
      throw new Error(
        `${file.name} is ${size.width} × ${size.height} pixels; pictures up to ${MAX_REFERENCE_IMAGE_PIXELS} pixels on a side can be placed.`
      );
    }
  };
  // The declared size is checked before decoding: a small, highly
  // compressed file can declare a bitmap of gigabytes, and the decoder would
  // allocate it before the decoded size could be refused.
  const declared = referenceImageHeaderSize(bytes);
  if (!declared) {
    throw new Error(`${file.name} could not be read as an image.`);
  }
  checkSize(declared);
  const body = new Blob([bytes], { type: contentType });
  let size: { width: number; height: number };
  try {
    size = await measure(body);
  } catch {
    throw new Error(`${file.name} could not be read as an image.`);
  }
  checkSize(size);
  // The whole insert is checked before a byte is stored or uploaded: a
  // refusal (the project already holds the most images it may, a plane the
  // section cannot hold) must not leave an unreferenced picture behind on
  // this device or in the account.
  const candidate: ReferenceImage = {
    imageId: createReferenceImageId(),
    name: imageName(file.name, document),
    contentType,
    source: {
      marker: 'openzcad-source-ref',
      version: 1,
      hashAlgorithm: 'sha256',
      checksumSha256: await sha256Hex(bytes),
      logicalBytes: bytes.byteLength
    },
    artifactId:
      `${LOCAL_ARTIFACT_ID_PREFIX}${crypto.randomUUID()}` as ArtifactId,
    pixelWidth: size.width,
    pixelHeight: size.height,
    plane,
    center: { u: 0, v: 0 },
    rotationDeg: 0,
    width: DEFAULT_WIDTH_MM / millimetresPerUnit(document.units),
    opacity: 0.6
  };
  addReferenceImage(document, { image: candidate });
  if ((await ensureLocalProjectStorage()) !== 'ready') {
    // Never embedded: without the blob store the picture has nowhere to live.
    throw new Error(
      'This browser is not letting OpenZCAD store files, so the picture cannot be kept with the project.'
    );
  }
  const { ref: source, created: bytesCreated } = await putSourceBlobIfAbsent(
    bytes,
    {
      claimId: pictureClaimId(),
      projectId: document.projectId
    }
  );
  let artifactId: string = candidate.artifactId;
  try {
    artifactId = await archive({
      fileName: file.name || 'image',
      contentType,
      kind: 'reference-image',
      body,
      metadata: {
        checksumSha256: source.checksumSha256,
        pixelWidth: size.width,
        pixelHeight: size.height
      }
    });
  } catch {
    // Kept on this device; the next account save archives it.
  }
  return {
    image: { ...candidate, source, artifactId: artifactId as ArtifactId },
    bytesCreated
  };
}

export interface PreparedReferenceImage {
  image: ReferenceImage;
  /**
   * Whether this insert wrote the bytes. False when the device already held
   * them — another image, an import or a project uses the same file — and
   * then an insert that does not commit must leave them alone.
   */
  bytesCreated: boolean;
}

/**
 * Releases the bytes an insert stored when its command did not commit after
 * all (the project was locked or changed underneath it). Only bytes this
 * insert created, and only while no live document — saved or not — names
 * them; cleanup itself also keeps them while any saved project, undo history
 * or import claim does. The account artifact, if one was made, stays: like a
 * refused import's upload, it is unreferenced and counts toward storage until
 * the project goes.
 */
export async function discardReferenceImageBytes(
  prepared: PreparedReferenceImage,
  liveDocuments: readonly (ProjectDocument | null | undefined)[]
): Promise<void> {
  const checksumSha256 = prepared.image.source.checksumSha256;
  if (
    !prepared.bytesCreated ||
    liveDocuments.some(
      (document) =>
        document && importSourceChecksums(document).has(checksumSha256)
    )
  )
    return;
  await deleteSourceBlobIfUnreferenced({
    checksumSha256,
    claimId: pictureClaimId()
  }).catch(() => false);
}

/**
 * A picture's bytes, given every image record holding them (one picture may
 * be placed several times, each record with its own artifact): this device's
 * source store first, then each record's archived artifact in turn
 * (checksum-verified and cached here by the resolver), so one unavailable
 * device-only record never hides a copy another record can reach. Null when
 * none has them.
 */
export async function loadReferenceImageBlob(
  images: readonly ReferenceImage[]
): Promise<Blob | null> {
  const [first] = images;
  if (!first) return null;
  let bytes: Uint8Array | null = await loadSourceBlob(
    first.source.checksumSha256
  );
  const tried = new Set<string>();
  for (const image of images) {
    if (bytes) break;
    if (
      image.artifactId.startsWith(LOCAL_ARTIFACT_ID_PREFIX) ||
      tried.has(image.artifactId)
    )
      continue;
    tried.add(image.artifactId);
    const { resolveExactSourceBytes } = await import('./exactSourceResolver');
    bytes = await resolveExactSourceBytes(image.source, {
      artifactId: image.artifactId,
      sourceName: image.name
    }).catch(() => null);
  }
  if (
    !bytes ||
    bytes.byteLength !== first.source.logicalBytes ||
    !images.every((image) =>
      validateReferenceImageBytes(bytes, image.contentType, image)
    )
  )
    return null;
  return new Blob([bytes as Uint8Array<ArrayBuffer>], {
    type: first.contentType
  });
}

/** The workspace state an Image insert reads once its picture is chosen. */
export interface ReferenceImageInsertHost {
  /** Releases still running; the insert waits for them first. */
  releases(): Promise<void>;
  archive(input: ArchiveArtifactInput): Promise<string>;
  /** The newest Image file choice's number. */
  latest(): number;
  /** Choices set aside for a newer one, released once none is in flight. */
  readonly stale: { current: PreparedReferenceImage[] };
  /** The open project's id now. */
  projectId(): string | undefined;
  readonly context: InPlaceContext;
  /** The picture an in-place Image is placing, until Done or Cancel. */
  readonly pending: { current: PreparedReferenceImage | null };
  /** Lets a picture's stored bytes go, in order with every other release. */
  release(prepared: PreparedReferenceImage): void;
  /** Starts the in-place Image on `slot`, replacing whatever was open. */
  begin(slot: ImageSlot): void;
}

/**
 * Image → a chosen picture, read and placed in place (U09). Moved out of
 * `App.tsx` behind this module's own load, which the insert always awaited
 * first: the workspace keeps the edit guard, the "Placing …" status, the
 * in-flight count and the failure message.
 */
export async function insertReferenceImage(
  host: ReferenceImageInsertHost,
  input: {
    file: File;
    document: ProjectDocument;
    invocation: number;
    seeded: ReferenceImagePlane | null;
    plane: ReferenceImagePlane;
  }
): Promise<void> {
  const { file, document: current, invocation, seeded, plane } = input;
  // A release still running (an earlier picture let go) finishes first,
  // so reading the same file again stores its bytes afresh rather than
  // finding bytes about to be deleted.
  await host.releases();
  const prepared = await prepareReferenceImage({
    file,
    document: current,
    plane,
    archive: host.archive
  });
  const { image } = prepared;
  if (invocation !== host.latest()) {
    host.stale.current.push(prepared);
    return;
  }
  if (host.projectId() === current.projectId) {
    // U09: placed in place. Nothing is added until Done; Cancel lets
    // the stored bytes go again.
    const unplaced: ImageSlot = {
      record: image,
      plane: null,
      center: { u: 0, v: 0 },
      calibration: []
    };
    // A face selected first takes it, centred on the face as the card
    // placed it; a click then moves it.
    const slot = seeded
      ? placeImage(unplaced, { plane: seeded }, 'place', host.context, {})
      : unplaced;
    // A picture still being placed gives way to this one, its stored
    // bytes released in the background (nothing below waits on it, so
    // the project checked above is still the one this starts in). The
    // same file again reads those bytes, so it inherits the duty to
    // release them on Cancel instead.
    const previous = host.pending.current;
    const sameFile =
      previous?.image.source.checksumSha256 === image.source.checksumSha256;
    host.pending.current =
      previous && sameFile && previous.bytesCreated
        ? { ...prepared, bytesCreated: true }
        : prepared;
    if (previous && !sameFile) host.release(previous);
    host.begin(slot);
  } else {
    host.release(prepared);
  }
}
