import {
  PARSE_FAILURE,
  describeFailure,
  rawText,
  withDetail,
  type PlainFailure
} from './plainFailure';

/** The first bytes of a file, decoded loosely, to say what it really is. */
async function head(file: Blob): Promise<string> {
  try {
    return await file.slice(0, 512).text();
  } catch {
    return '';
  }
}

/**
 * What a file handed to the project-backup import really is, when it is not
 * a backup: the start screen's Import takes only `.openzcad`, and a STEP or
 * mesh picked through "All files" used to fail with a JSON parser error.
 */
export async function describeProjectImportFailure(
  error: unknown,
  file: Blob & { name: string }
): Promise<PlainFailure> {
  const raw = rawText(error);
  const name = file.name.toLowerCase();
  const start = (await head(file)).trimStart();
  const cad = /^ISO-10303-21/i.test(start)
    ? 'a STEP file'
    : /\.(?:step|stp)$/.test(name)
      ? 'a STEP file'
      : /\.stl$/.test(name) || /^solid\s/i.test(start)
        ? 'an STL mesh'
        : /\.(?:obj|3mf|ply|off|glb|gltf)$/.test(name)
          ? 'a mesh file'
          : /\.dxf$/.test(name)
            ? 'a DXF drawing'
            : /\.shapr$/.test(name)
              ? 'a Shapr3D file'
              : null;
  if (cad) {
    return withDetail(
      'other',
      `This is ${cad}, not an OpenZCAD project backup. Open a project and use Import CAD files to bring it in.`,
      raw
    );
  }
  if (error instanceof SyntaxError || PARSE_FAILURE.test(raw)) {
    return withDetail(
      'unreadable',
      `${file.name} is not a readable OpenZCAD project backup. It may be damaged or incomplete.`,
      raw
    );
  }
  return describeFailure(error, {
    fallback: `${file.name} could not be imported.`
  });
}

/**
 * Why an STL could not be read. A file that is no STL at all falls through to
 * the binary reader, which reported the first bytes it met as a triangle
 * count ("declares 1852400160 triangles requiring 92620008084 bytes"); those
 * figures are kept as detail. The text reader's refusals name the facet to
 * look at, and a triangle limit is its own answer, so they stand.
 */
export function describeStlImportFailure(error: unknown): PlainFailure {
  const raw = rawText(error);
  return /^(?:Binary STL|File is too small|ASCII STL contains no facets)/.test(
    raw
  )
    ? withDetail('unreadable', 'The file is damaged or is not an STL.', raw)
    : describeFailure(error, { fallback: 'STL import failed.' });
}

const SHAPR_LIMIT = /exceeds|more than|limit/i;
const SHAPR_ARCHIVE = /^(?:SHAPR|ZIP64|Multi-disk|Encrypted SHAPR|MessagePack)/;

/**
 * Why a `.shapr` preview failed. The reader's own words ("SHAPR archive has
 * no valid ZIP central directory.") are kept as detail; the message says
 * what that means for the user: the file is damaged or not a Shapr3D
 * export, or it is too large to import here.
 */
export function describeShaprImportFailure(error: unknown): PlainFailure {
  const raw = rawText(error);
  if (SHAPR_ARCHIVE.test(raw)) {
    return withDetail(
      'other',
      SHAPR_LIMIT.test(raw)
        ? 'This .shapr file is larger than OpenZCAD can import. Export fewer bodies from Shapr3D, or import the STEP file on its own.'
        : 'This .shapr file could not be read. It may be damaged or not a Shapr3D export. Export it from Shapr3D again, or import the STEP file on its own.',
      raw
    );
  }
  return describeFailure(error, {
    fallback: 'The Shapr3D preview could not be made.'
  });
}

/**
 * A file type the workspace cannot import, with what it can and, for a
 * format with a known way out, the way out.
 */
export function unsupportedImportMessage(
  fileName: string,
  /** The library's Import, which takes a backup as well. */
  takesBackups = false
): string {
  // "Unsupported import format: model.FCStd" named no format it does take.
  const extension = /\.([^.]+)$/.exec(fileName)?.[1];
  const what = extension ? `.${extension} files` : 'this file';
  const freecad = /^fcstd$/i.test(extension ?? '')
    ? ' In FreeCAD, use File › Export to save it as STEP first.'
    : '';
  return `OpenZCAD can’t import ${what}. It imports STEP, IGES (B-rep solids), STL, 3MF, OBJ, GLB, PLY, DXF, ${takesBackups ? 'a .shapr + STEP pair, or an .openzcad backup' : 'or a .shapr + STEP pair'}.${freecad}`;
}
