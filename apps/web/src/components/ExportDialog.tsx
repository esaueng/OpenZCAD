import type { MeshExportPackage } from '../lib/meshExportPackage';
import { useEffect, useRef, useState } from 'react';
import {
  CircleCheck,
  Download,
  LoaderCircle,
  Printer,
  RefreshCw,
  ShieldCheck,
  TriangleAlert
} from 'lucide-react';
import type {
  BodyMeshOverlap,
  MeshQualityReport
} from '@openzcad/kernel-adapter/exact';
import {
  resolveExportUnits,
  type ExportUnits,
  type UnitSystem
} from '@openzcad/shared';
import { countLabel } from '../lib/toasts';
import {
  exportUnitsApply,
  MESH_EXPORT_UNIT_NAMES,
  meshExportUnitsSentence
} from '../lib/meshExportUnits';
import { submitOnEnter } from '../lib/submitOnEnter';
import { readTypedNumber } from '../lib/typedNumber';
import { useModalFocus } from '../lib/useModalFocus';
import { NumberInput } from './forms/NumberInput';
import { describeFailure, type PlainFailure } from '../lib/plainFailure';
import { FailureDetails } from './FailureDetails';
import {
  exceedsTolerance,
  formatDeviation,
  formatDeviationOver,
  MESH_DEFLECTION_MIN,
  MESH_REFINE_ATTEMPTS,
  tighterMeshDeflection,
  worstMeshCheck,
  type MeshToleranceOverrun,
  type UnitMeshCheck
} from '../lib/meshTolerance';

/** Worker export formats this dialog can request; `stl` is ASCII. */
export type MeshExportDialogFormat =
  '3mf' | 'stl-binary' | 'stl' | 'obj' | 'glb' | 'ply';

const FORMAT_LABELS: Record<MeshExportDialogFormat, string> = {
  '3mf': '3MF',
  'stl-binary': 'STL',
  stl: 'STL',
  obj: 'OBJ',
  glb: 'glTF',
  ply: 'PLY'
};

export interface ExportDialogBody {
  bodyId: string;
  name: string;
  meshReference?: boolean;
}

/**
 * Coarse stages of a running printability check, narrated in the dialog.
 * The caller maps the geometry worker's request states onto these. (An
 * export itself reports through the activity pill once this dialog hands it
 * over, so `saving` is only ever narrated by the host.)
 */
export type ExportProgress =
  'preparing' | 'loading-kernel' | 'building' | 'saving';

const PROGRESS_LABELS: Record<ExportProgress, string> = {
  preparing: 'Preparing…',
  'loading-kernel': 'Loading the geometry kernel…',
  building: 'Building exact geometry…',
  saving: 'Writing the file…'
};

/**
 * Chordal deviation in millimetres, the space every slicer works in. The
 * standard value matches what exports have always used; draft and fine bracket
 * it by the spread slicers themselves default across.
 */
const QUALITY_PRESETS = [
  { id: 'draft', label: 'Draft', deflection: 0.2 },
  { id: 'standard', label: 'Standard', deflection: 0.08 },
  { id: 'fine', label: 'Fine', deflection: 0.02 }
] as const;

type QualityPresetId = (typeof QUALITY_PRESETS)[number]['id'] | 'custom';

const CUSTOM_DEFLECTION_MIN = MESH_DEFLECTION_MIN;
const CUSTOM_DEFLECTION_MAX = 1;

/**
 * The largest angle a facet may turn along a curved face. 20° is the kernel's
 * own default (0.35 rad), sent as no angle at all so a default export stays
 * byte-for-byte what it was; tighter angles add facets on small radii, where
 * the chord deviation alone leaves a visibly polygonal hole.
 */
const ANGLE_OPTIONS = [20, 15, 10, 5] as const;
type AngleOption = (typeof ANGLE_OPTIONS)[number];

function angularToleranceFor(angle: AngleOption): number | undefined {
  return angle === 20 ? undefined : (angle * Math.PI) / 180;
}

/** Formats whose numbers follow the export unit; glTF is metres by spec. */
const UNIT_FREE_FORMATS: ReadonlySet<MeshExportDialogFormat> = new Set(['glb']);

const FORMAT_OPTIONS: {
  format: MeshExportDialogFormat;
  label: string;
  hint: string;
}[] = [
  {
    format: '3mf',
    label: '3MF',
    hint: 'One package, bodies stay separate — best for slicers'
  },
  {
    format: 'stl-binary',
    label: 'STL (binary)',
    hint: 'Single merged mesh, compact'
  },
  {
    format: 'stl',
    label: 'STL (ASCII)',
    hint: 'Plain text for tools that diff or parse it'
  },
  {
    format: 'obj',
    label: 'OBJ',
    hint: 'One merged mesh for DCC tools'
  },
  {
    format: 'glb',
    label: 'glTF (GLB)',
    hint: 'One merged mesh for web and AR viewers'
  },
  {
    format: 'ply',
    label: 'PLY (binary)',
    hint: 'One merged mesh with vertex normals for mesh tools'
  }
];

export interface ExportDialogProps {
  /** What the export will contain, e.g. a body name or "all bodies (2)". */
  scopeLabel: string;
  /** Bodies in the export, for naming printability rows. */
  bodies: ExportDialogBody[];
  /**
   * The document version the bodies come from. A printability verdict
   * describes one body set at one revision; either moving makes it stale.
   */
  revision: number;
  onClose(): void;
  /**
   * Starts the export. The dialog closes at once: progress, cancel and the
   * outcome are the host's to report, in the activity pill, so the workspace
   * is live while the mesh builds.
   */
  onExport(
    format: MeshExportDialogFormat,
    deflection: number,
    options?: MeshExportDialogOptions
  ): void;
  /**
   * Checks the mesh the export would write. `units` is the space its writer
   * tessellates in: the export unit, or millimetres for glTF. #2860: of the
   * export's request, the files meshed there (`formats`) and whether each
   * body is a file of its own (`perBody`); what the export would refuse
   * rejects with `exportRefusal` set, and is said as the refusal.
   */
  onCheckQuality(
    deflection: number,
    options?: {
      angularTolerance?: number;
      units?: UnitSystem;
      formats?: MeshExportDialogFormat[];
      perBody?: boolean;
      onProgress?(progress: ExportProgress): void;
    }
  ): Promise<MeshQualityReport>;
  /** The export-unit preference, and the project units it may defer to. */
  exportUnits?: ExportUnits;
  documentUnits?: UnitSystem;
  onExportUnitsChange?(units: ExportUnits): void;
  /**
   * L09 "Open in slicer": where a 3MF can be handed to a slicer from here —
   * the slicers the desktop app can open, or the browser's download. Absent
   * or empty, the dialog offers no hand-off.
   */
  slicerTargets?: readonly SlicerTarget[];
  /** Hands the 3MF to `target`; the dialog closes as it does for an export. */
  onOpenInSlicer?(
    target: string,
    deflection: number,
    options?: { angularTolerance?: number; overLimit?: MeshToleranceOverrun }
  ): void;
  /**
   * F06: the model's configurations, when it has more than one, and which
   * one the export writes. Absent, the dialog writes the model as shown.
   */
  configuration?: ExportDialogConfiguration;
}

/**
 * What an export carries beyond its format and chord deviation. `overLimit`
 * (#2080) is present only when a fresh check measured the mesh over the
 * limit chosen and the user accepted that before exporting, so the export's
 * summary can say so too. It is the dialog's note, never a writer option.
 */
export type MeshExportDialogOptions = {
  angularTolerance?: number;
  overLimit?: MeshToleranceOverrun;
} & MeshExportPackage;

/** I04: the dialog's remembered choices, per browser (a favourite format). */
const FAVOURITE_KEY = 'openzcad-mesh-export:v1';

interface ExportFavourite {
  format: MeshExportDialogFormat;
  extraFormats: MeshExportDialogFormat[];
  perBody: boolean;
  objMaterials: boolean;
}

function isFormat(value: unknown): value is MeshExportDialogFormat {
  return FORMAT_OPTIONS.some((option) => option.format === value);
}

function loadFavourite(): ExportFavourite | null {
  try {
    const raw = JSON.parse(
      localStorage.getItem(FAVOURITE_KEY) ?? 'null'
    ) as Partial<ExportFavourite> | null;
    if (!raw || !isFormat(raw.format)) return null;
    return {
      format: raw.format,
      extraFormats: Array.isArray(raw.extraFormats)
        ? raw.extraFormats.filter(isFormat)
        : [],
      perBody: raw.perBody === true,
      objMaterials: raw.objMaterials === true
    };
  } catch {
    return null;
  }
}

function saveFavourite(favourite: ExportFavourite): void {
  try {
    localStorage.setItem(FAVOURITE_KEY, JSON.stringify(favourite));
  } catch {
    // A private window or blocked storage: the dialog simply forgets.
  }
}

/** F06: the configuration picker of an export. */
export interface ExportDialogConfiguration {
  rows: readonly { id: string; name: string }[];
  selectedRowId: string;
  onSelect(rowId: string): void;
}

/** One place a 3MF can be handed to a slicer from (L09). */
export interface SlicerTarget {
  id: string;
  /** The slicer's name, or what the route does when it is not one. */
  label: string;
  /** One line on what happens, shown under the control. */
  hint: string;
}

/**
 * #2080: the printability checks of one quality, scope and mesh, kept per
 * tessellation unit. A package can be several meshes (a glTF in millimetres
 * beside an STL in centimetres); each is checked and kept on its own, so a
 * check that fails for one unit, or a format added or removed, never loses
 * what is known of the others.
 */
interface CheckSession {
  scope: string;
  /** The chord deviation the user chose: the limit every mesh is held to. */
  limit: number;
  angle: AngleOption;
  /**
   * The chord deviation the meshes were made at: the limit itself, or the
   * tighter one a refine adopted. The export writes every file at this.
   */
  meshDeflection: number;
  /**
   * Each unit's latest check at `meshDeflection`: its bodies and their
   * watertightness, which do not depend on the format.
   */
  units: Partial<Record<UnitSystem, MeshQualityReport>>;
  /**
   * #2926: each format's own figures in each unit, from every check at
   * `meshDeflection`. Formats in one unit can write different meshes (OBJ,
   * PLY and glTF mesh face by face), so the session holds each format to
   * its own figures (`standingUnitCheck`), and a re-check of some formats
   * keeps what is known of the others.
   */
  figures: Partial<Record<UnitSystem, UnitFormatFigures>>;
}

/** #2860: the export's request for the files meshed in one unit. */
interface MeshCheckRequest {
  formats: MeshExportDialogFormat[];
  perBody?: boolean;
  units?: UnitSystem;
}

/** #2926: one format's own figures from a check. */
interface FormatFigures {
  maxDeviation: number;
  triangleCount: number;
  sampled: boolean;
}

type UnitFormatFigures = Partial<Record<MeshExportDialogFormat, FormatFigures>>;

/**
 * #2926: the figures `report` gives each of the `formats` it was asked
 * for: its own (`report.formats`, in request order), or, from a report
 * without them, the whole report's, which bound each format it measured.
 */
export function formatFigures(
  report: MeshQualityReport,
  formats: readonly MeshExportDialogFormat[]
): UnitFormatFigures {
  const own =
    report.formats && report.formats.length === formats.length
      ? report.formats
      : null;
  return Object.fromEntries(
    formats.map((format, index) => [
      format,
      own
        ? {
            maxDeviation: own[index]!.maxDeviation,
            triangleCount: own[index]!.triangleCount,
            sampled: own[index]!.sampled
          }
        : {
            maxDeviation: report.maxDeviation,
            triangleCount: report.triangleCount,
            sampled: report.sampled
          }
    ])
  );
}

/**
 * #2926: what a unit's checks say of the files it writes now (`current`):
 * the formats measured, as their own figures, worst kept, with the first
 * one's triangles; and the formats not measured, which read "Not checked
 * yet". A format removed since takes its figures with it; one added never
 * borrows another's. How the bodies split into files does not re-key a
 * check, as before.
 */
export function standingUnitCheck(
  report: MeshQualityReport | undefined,
  figures: UnitFormatFigures | undefined,
  current: readonly MeshExportDialogFormat[]
): {
  result: MeshQualityReport | null;
  known: MeshExportDialogFormat[];
  unchecked: MeshExportDialogFormat[];
} {
  const known = current.filter((format) => report && figures?.[format]);
  const unchecked = current.filter((format) => !known.includes(format));
  if (!report || known.length === 0) return { result: null, known, unchecked };
  const own = known.map((format) => figures![format]!);
  return {
    result: {
      ...report,
      maxDeviation: Math.max(...own.map((figure) => figure.maxDeviation)),
      triangleCount: own[0]!.triangleCount,
      sampled: own.some((figure) => figure.sampled)
    },
    known,
    unchecked
  };
}

/**
 * #2981: whether a check found the mesh in `report` unfit to slice as it
 * is: a body open or non-manifold, or bodies sharing material (or not ruled
 * out). Bodies and their overlaps do not depend on the format, so this holds
 * for every file meshed in that unit.
 */
function knownUnfitToSlice(report: MeshQualityReport): boolean {
  return (
    report.bodies.some((body) => !body.watertight) ||
    overlapVerdict({ result: report })?.ok === false
  );
}

/**
 * #2950: what of `session` stands after an export refusal: only the figures
 * already over its limit, with their units' reports. A refusal clears every
 * earlier verdict that would pass the files (#2860), but an overrun can only
 * hold an export, never release one, so forgetting it would let a file still
 * selected export over the limit without acceptance once the refused format
 * is removed. A refined mesh deflection stands too, even with no figure
 * left: the mesh chosen before the refine is one a check found over the
 * limit, so the files are not to fall back to it unaccepted. #2981: a unit's
 * report that found the mesh open or overlapping stands as well, without
 * figures, so the scope line does not call that mesh ready for slicing
 * again; it passes nothing. Null, as before, when none of these was known.
 */
function overrunsOnly(session: CheckSession): CheckSession | null {
  const units: CheckSession['units'] = {};
  const figures: CheckSession['figures'] = {};
  for (const [unit, report] of Object.entries(session.units) as [
    UnitSystem,
    MeshQualityReport
  ][]) {
    const over = (
      Object.entries(session.figures[unit] ?? {}) as [
        MeshExportDialogFormat,
        FormatFigures
      ][]
    ).filter(([, figure]) =>
      exceedsTolerance(figure.maxDeviation, session.limit)
    );
    if (over.length > 0) {
      units[unit] = report;
      figures[unit] = Object.fromEntries(over);
    } else if (knownUnfitToSlice(report)) {
      units[unit] = report;
    }
  }
  return Object.keys(units).length > 0 || session.meshDeflection < session.limit
    ? { ...session, units, figures }
    : null;
}

/** What the dialog shows of the checks that cover the files it writes. */
interface CheckedMesh {
  /** The limit the mesh is held to. */
  deflection: number;
  /** The deviation the files are meshed at. */
  meshDeflection: number;
  /** Whether a refine made this mesh, and whether it brought it in. */
  refined: 'no' | 'within' | 'still-over';
  /** The worst unit's result, every checked unit's watertightness folded in. */
  result: MeshQualityReport;
  /**
   * Which of the selected files measured worst, when they are meshed in
   * more than one unit ("STL (binary) in centimeters"); null for one mesh.
   */
  where: string | null;
}

/** The units each format of a package tessellates in, sorted and unique. */
function tessellationUnitsOf(
  formats: readonly MeshExportDialogFormat[],
  exportUnit: UnitSystem
): UnitSystem[] {
  return [
    ...new Set(
      formats.map((format) =>
        UNIT_FREE_FORMATS.has(format) ? 'mm' : exportUnit
      )
    )
  ].sort();
}

/** The formats of a package meshed in `units`, named for a sentence. */
function filesIn(
  formats: readonly MeshExportDialogFormat[],
  exportUnit: UnitSystem,
  units: UnitSystem
): string {
  const names = formats
    .filter(
      (format) => (UNIT_FREE_FORMATS.has(format) ? 'mm' : exportUnit) === units
    )
    .map(
      (format) =>
        FORMAT_OPTIONS.find((option) => option.format === format)?.label ??
        format
    );
  const list =
    names.length <= 1
      ? (names[0] ?? '')
      : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  return `${list} in ${MESH_EXPORT_UNIT_NAMES[units]}`;
}

/**
 * The check's one-line measurement. Within the limit it reads as it always
 * has; over it, it says "exceeds" with the digits that show the overrun.
 */
function measureSentence(checked: CheckedMesh, overLimit: boolean): string {
  const { result, deflection } = checked;
  const triangles = `${result.triangleCount.toLocaleString('en-US')} ${result.triangleCount === 1 ? 'triangle' : 'triangles'}`;
  const sampled = `${result.sampled ? ' (sampled)' : ''}${checked.where ? `, worst in the ${checked.where}` : ''}`;
  return overLimit
    ? `${triangles} · measured deviation ${formatDeviationOver(result.maxDeviation, deflection)} mm exceeds the ${deflection} mm allowed${sampled}`
    : `${triangles} · measured deviation ${formatDeviation(result.maxDeviation)} mm of ${deflection} mm allowed${sampled}`;
}

function watertightDetail({ result }: CheckedMesh): string {
  const total = result.bodies.length;
  const open = result.bodies.filter((body) => !body.watertight).length;
  if (total === 0) return 'no solid to check';
  if (open === 0) {
    return total === 1
      ? 'no open or non-manifold edges'
      : `all ${total} bodies closed, no open or non-manifold edges`;
  }
  return `${open} of ${countLabel(total, 'body', 'bodies')} with open or non-manifold edges`;
}

/**
 * #2367: what the check found of bodies sharing material, kept apart from
 * watertightness (each body closed says nothing of two overlapping). Null
 * where there is no pair to tell (one body) or the report did not look.
 */
function overlapVerdict({ result }: Pick<CheckedMesh, 'result'>): {
  ok: boolean;
  label: string;
  detail: string;
} | null {
  const { overlaps } = result;
  if (!overlaps || result.bodies.length < 2) return null;
  const sharing = overlaps.filter((pair) => pair.kind === 'overlap').length;
  const unknown = overlaps.filter((pair) => pair.kind === 'unknown').length;
  const touching = overlaps.filter((pair) => pair.kind === 'touching').length;
  if (sharing > 0) {
    return {
      ok: false,
      label: 'Bodies overlap',
      detail: `${countLabel(sharing, 'pair shares', 'pairs share')} material`
    };
  }
  if (unknown > 0) {
    return {
      ok: false,
      label: 'Overlap not ruled out',
      detail: `${countLabel(unknown, 'pair', 'pairs')} could not be checked`
    };
  }
  return {
    ok: true,
    label: 'No overlap',
    detail:
      touching > 0
        ? `${countLabel(touching, 'pair touches', 'pairs touch')}, no shared material`
        : 'no bodies share material'
  };
}

/** #2367: one pair's row: which bodies, and what is between them. */
function overlapPairDetail(pair: BodyMeshOverlap): string {
  if (pair.kind === 'touching') return 'touch, no shared material';
  if (pair.kind === 'unknown') return 'could not be checked';
  return pair.volume === null
    ? 'share material'
    : `share ${formatSharedVolume(pair.volume)} mm³`;
}

function formatSharedVolume(volume: number): string {
  return volume.toLocaleString('en-US', {
    maximumSignificantDigits: 4,
    maximumFractionDigits: 3
  });
}

function toleranceDetail(checked: CheckedMesh, overLimit: boolean): string {
  const { result, deflection, meshDeflection } = checked;
  const measured = overLimit
    ? formatDeviationOver(result.maxDeviation, deflection)
    : formatDeviation(result.maxDeviation);
  const meshedAt =
    checked.refined === 'within' ? `, meshed at ${meshDeflection} mm` : '';
  return `${measured} mm measured, ${deflection} mm allowed${meshedAt}`;
}

/**
 * Mesh export with explicit quality and a pre-flight watertightness check.
 * The check runs at the deflection the export would use, so its verdict
 * describes the file being written, not an idealized mesh.
 */
export function ExportDialog({
  scopeLabel,
  bodies,
  revision,
  onClose,
  onExport,
  onCheckQuality,
  exportUnits = 'mm',
  documentUnits = 'mm',
  onExportUnitsChange,
  slicerTargets = [],
  onOpenInSlicer,
  configuration
}: ExportDialogProps) {
  const dialogRef = useRef<HTMLFormElement>(null);
  // Escape must still close the dialog when focus has fallen out of it (a
  // click on the backdrop drops it on the body). The workspace keymap stands
  // down while the dialog is open, so nothing else would take the key.
  useModalFocus(dialogRef, { autoFocus: true });

  const [favourite] = useState(loadFavourite);
  const [chosenFormat, setFormat] = useState<MeshExportDialogFormat>(
    favourite?.format ?? '3mf'
  );
  const [extraFormats, setExtraFormats] = useState<MeshExportDialogFormat[]>(
    favourite?.extraFormats ?? []
  );
  const [perBody, setPerBody] = useState(favourite?.perBody ?? false);
  const [objMaterials, setObjMaterials] = useState(
    favourite?.objMaterials ?? false
  );
  const stlOnly = bodies.some((body) => body.meshReference);
  const format =
    stlOnly && chosenFormat !== 'stl' && chosenFormat !== 'stl-binary'
      ? 'stl-binary'
      : chosenFormat;
  const [preset, setPreset] = useState<QualityPresetId>('standard');
  const [customDeflection, setCustomDeflection] = useState('0.05');
  const [angle, setAngle] = useState<AngleOption>(20);
  const [slicerId, setSlicerId] = useState(slicerTargets[0]?.id ?? '');
  const slicerTarget =
    slicerTargets.find((target) => target.id === slicerId) ?? slicerTargets[0];
  const [phase, setPhase] = useState<'idle' | 'checking' | 'refining'>('idle');
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  // A failed check is not a failed export: it says so, and keeps the
  // kernel's own words under Details rather than as the message.
  const [error, setError] = useState<PlainFailure | null>(null);
  // #2860: the request scope an export refusal answered; it says nothing of
  // another (one file per body after one file of them all).
  const [refusedScope, setRefusedScope] = useState<string | null>(null);
  const [session, setSession] = useState<CheckSession | null>(null);
  // #2080: an over-limit mesh exports only once the user accepts it, and only
  // the overrun they accepted: a worse one, or a new check, asks again.
  const [acceptance, setAcceptance] = useState<{
    measured: number;
    limit: number;
    meshDeflection: number;
  } | null>(null);
  const exportButtonRef = useRef<HTMLButtonElement>(null);
  // Focused once the dialog is idle again: Export is disabled while the
  // refine that cleared it is still running.
  const [focusExport, setFocusExport] = useState(false);
  useEffect(() => {
    if (!focusExport || phase !== 'idle') return;
    exportButtonRef.current?.focus();
    setFocusExport(false);
  }, [focusExport, phase]);
  const splitBodies = perBody && bodies.length > 1;
  // #2860: one file per body is another request than one file of them all.
  const scope = `${revision}:${splitBodies ? 'each:' : ''}${bodies.map((body) => body.bodyId).join(',')}`;

  // Escape must still close the dialog when focus has fallen out of it (a
  // click on the backdrop drops it on the body). The workspace keymap stands
  // down while the dialog is open, so nothing else would take the key.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const dialog = dialogRef.current;
      // useModalFocus hands a body-targeted Escape to the dialog itself;
      // that copy bubbles here too and was already handled there.
      if (
        event.key === 'Escape' &&
        dialog &&
        !dialog.contains(document.activeElement) &&
        !(event.target instanceof Node && dialog.contains(event.target))
      ) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const presetDeflection = QUALITY_PRESETS.find(
    (entry) => entry.id === preset
  )?.deflection;
  const typedCustom = readTypedNumber(customDeflection);
  const customValid =
    typedCustom.ok &&
    typedCustom.value >= CUSTOM_DEFLECTION_MIN &&
    typedCustom.value <= CUSTOM_DEFLECTION_MAX;
  const deflection =
    preset === 'custom'
      ? customValid
        ? typedCustom.value
        : null
      : presetDeflection!;

  // Every format the export writes, the extras included: the Units choice
  // and the scope line describe the whole package, not only its main file
  // (#2095, #2369).
  const packageFormats = stlOnly
    ? [format]
    : [format, ...extraFormats.filter((entry) => entry !== format)];
  const exportUnit = resolveExportUnits(exportUnits, documentUnits);
  // The spaces the package's writers tessellate in: glTF's root node scales
  // a millimetre mesh, every other format meshes in the export unit itself.
  // A package of both is two meshes, and the check measures each (#2080).
  const checkUnits = tessellationUnitsOf(packageFormats, exportUnit);
  /** #2860: the export's request for the files meshed in `units`. */
  const checkRequest = (units: UnitSystem): MeshCheckRequest => ({
    formats: packageFormats.filter(
      (entry) => (UNIT_FREE_FORMATS.has(entry) ? 'mm' : exportUnit) === units
    ),
    ...(splitBodies ? { perBody: true } : {}),
    ...(units === 'mm' ? {} : { units })
  });
  /** What a unit's check says of the files it writes now. */
  const standingCheck = (current: CheckSession, units: UnitSystem) =>
    standingUnitCheck(
      current.units[units],
      current.figures[units],
      checkRequest(units).formats
    );
  const bodyName = (bodyId: string) =>
    bodies.find((body) => body.bodyId === bodyId)?.name ?? bodyId;
  // The checks stand for one scope, limit and facet angle. Within them each
  // unit is its own result: one the files no longer use just stops counting.
  const sessionValid =
    session !== null &&
    session.scope === scope &&
    session.limit === deflection &&
    session.angle === angle;
  const liveSession = sessionValid ? session : null;
  const knownChecks: (UnitMeshCheck & {
    known: MeshExportDialogFormat[];
  })[] = liveSession
    ? checkUnits.flatMap((units) => {
        const { result, known } = standingCheck(liveSession, units);
        return result ? [{ units, result, known }] : [];
      })
    : [];
  // #2926: the files of each unit no check measured, named in package order.
  const uncheckedFiles = liveSession
    ? checkUnits.flatMap((units) => {
        const { unchecked } = standingCheck(liveSession, units);
        return unchecked.length > 0 ? [{ units, formats: unchecked }] : [];
      })
    : [];
  // #2498: a session that still stands is not stale because none of the
  // files selected now was in it: those are "Not checked yet", below.
  const staleReason =
    session === null
      ? null
      : session.scope !== scope
        ? 'scope'
        : liveSession === null
          ? 'quality'
          : null;
  // The deviation the files are meshed at: the one chosen, or the tighter one
  // a refine adopted, for as long as those checks stand.
  const meshDeflection = liveSession?.meshDeflection ?? deflection ?? 0;
  const worst = knownChecks.length > 0 ? worstMeshCheck(knownChecks) : null;
  // #2080: watertight and within tolerance are separate verdicts. Over the
  // limit as measured, not as rounded for display: 0.0804 mm is over
  // 0.08 mm although three decimals show both as 0.080.
  const overLimit =
    worst !== null &&
    deflection !== null &&
    exceedsTolerance(worst.result.maxDeviation, deflection);
  // Labels from the files selected now, never from when the check ran, and
  // only those a check measured (#2926).
  const where =
    worst !== null && checkUnits.length > 1
      ? filesIn(
          knownChecks.find((check) => check.units === worst.worstUnits)
            ?.known ?? [],
          exportUnit,
          worst.worstUnits
        )
      : null;
  const freshReport: CheckedMesh | null =
    worst !== null && deflection !== null
      ? {
          deflection,
          meshDeflection,
          refined:
            meshDeflection < deflection
              ? overLimit
                ? 'still-over'
                : 'within'
              : 'no',
          result: worst.result,
          where
        }
      : null;
  const allWatertight =
    freshReport !== null &&
    freshReport.result.bodies.length > 0 &&
    freshReport.result.bodies.every((body) => body.watertight);
  // #2367: a warning, never a hold: an intended overlap (a modifier, a
  // multi-material part) exports as it is, but is not "ready for slicing".
  const overlap = freshReport ? overlapVerdict(freshReport) : null;
  const overlapPairs = (freshReport?.result.overlaps ?? []).filter(
    (pair) => pair.kind !== 'touching'
  );
  // Acceptance covers the worst known overrun of the files: the one shown.
  const gatedMeasured = overLimit && worst ? worst.result.maxDeviation : null;
  const accepted =
    gatedMeasured !== null &&
    acceptance !== null &&
    acceptance.limit === deflection &&
    acceptance.meshDeflection === meshDeflection &&
    acceptance.measured === gatedMeasured;
  // An acceptance is spent the moment the overrun it covered changes: a file
  // removed and added back must not bring it back without a fresh accept.
  useEffect(() => {
    if (
      acceptance !== null &&
      (gatedMeasured === null ||
        acceptance.measured !== gatedMeasured ||
        acceptance.limit !== deflection ||
        acceptance.meshDeflection !== meshDeflection)
    ) {
      setAcceptance(null);
    }
  }, [acceptance, gatedMeasured, deflection, meshDeflection]);
  // The units and files the selection writes now, for a refine still
  // running when it changes.
  const checkUnitsRef = useRef(checkUnits);
  const checkRequestRef = useRef(checkRequest);
  useEffect(() => {
    checkUnitsRef.current = checkUnits;
    checkRequestRef.current = checkRequest;
  });
  // The slicer hand-off writes the 3MF alone, in the export unit: it is held
  // on that file's own check (#2926), not on another format's beside it.
  const slicerCheck = liveSession
    ? standingUnitCheck(
        liveSession.units[exportUnit],
        liveSession.figures[exportUnit],
        ['3mf']
      ).result
    : null;
  const slicerOverLimit =
    slicerCheck !== null &&
    deflection !== null &&
    exceedsTolerance(slicerCheck.maxDeviation, deflection);

  /** Records one unit's check into the session it belongs to. */
  function recordCheck(
    bound: Omit<CheckSession, 'units' | 'figures'>,
    units: UnitSystem,
    result: MeshQualityReport,
    request: MeshCheckRequest
  ) {
    const figures = formatFigures(result, request.formats);
    setSession((current) =>
      current &&
      current.scope === bound.scope &&
      current.limit === bound.limit &&
      current.angle === bound.angle &&
      current.meshDeflection === bound.meshDeflection
        ? {
            ...current,
            units: { ...current.units, [units]: result },
            // #2926: what was known of the formats not asked for stands.
            figures: {
              ...current.figures,
              [units]: { ...current.figures[units], ...figures }
            }
          }
        : {
            ...bound,
            units: { [units]: result },
            figures: { [units]: figures }
          }
    );
  }

  // A refusal answers the scope and the formats it was asked for.
  const requestKey = (checked: string) =>
    `${checked}|${packageFormats.join(',')}`;
  const shownError =
    error?.kind === 'refused' && refusedScope !== requestKey(scope)
      ? null
      : error;
  // #2860: beside a refusal of the files selected now, no earlier passing
  // verdict stands. #2950 keeps only overruns, but their units' watertight
  // results came from those earlier checks too.
  const refusalShown = shownError?.kind === 'refused';

  function checkFailed(
    checkError: unknown,
    checkedScope: string,
    checkedRequest: string
  ) {
    // #2860: the export would refuse what was checked: that refusal is the
    // answer for that request, and no earlier verdict of it stands beside it.
    // #2950: but an overrun already known still holds the files it measured.
    if (
      checkError instanceof Error &&
      (checkError as { exportRefusal?: unknown }).exportRefusal === true
    ) {
      setSession((current) =>
        current?.scope === checkedScope ? overrunsOnly(current) : current
      );
      setRefusedScope(checkedRequest);
      setError({ kind: 'refused', message: checkError.message });
      return;
    }
    setError(
      describeFailure(checkError, {
        fallback:
          'The watertightness check could not run on this model. The export is unaffected.',
        technical: true
      })
    );
  }

  /**
   * Checks every unit the files are meshed in, each recorded as it lands.
   * Bound to what was asked, not what is current when the answer lands: a
   * verdict that arrives after the scope moved reads as stale. A unit whose
   * check fails keeps its last result, and the others keep theirs, so a
   * failed check never lifts the hold an over-limit mesh put on the export.
   */
  async function runQualityCheck() {
    if (deflection === null || phase !== 'idle') {
      return;
    }
    const bound = {
      scope,
      limit: deflection,
      angle,
      meshDeflection: liveSession?.meshDeflection ?? deflection
    };
    const units = checkUnits;
    const request = requestKey(bound.scope);
    const angularTolerance = angularToleranceFor(angle);
    setPhase('checking');
    setError(null);
    // A new check asks again: an acceptance belongs to the mesh it saw.
    setAcceptance(null);
    setProgress('preparing');
    try {
      for (const unit of units) {
        const result = await onCheckQuality(bound.meshDeflection, {
          onProgress: setProgress,
          ...(angularTolerance === undefined ? {} : { angularTolerance }),
          ...checkRequest(unit)
        });
        recordCheck(bound, unit, result, checkRequest(unit));
      }
    } catch (checkError) {
      checkFailed(checkError, bound.scope, request);
    } finally {
      setPhase('idle');
      setProgress(null);
    }
  }

  /**
   * #2080: the mesher takes its chord deviation as a target, not a bound,
   * so a mesh over the limit is remade at a tighter one, a few times at
   * most, until every unit the files use measures within the limit chosen.
   * A tighter mesh is adopted only once every unit the selection writes
   * (as it is when the step lands) has been checked at it: a refine that
   * fails part way, or one outrun by a format added meanwhile, leaves the
   * last checks standing.
   */
  async function runRefine() {
    if (!liveSession || !worst || !overLimit || phase !== 'idle') return;
    const limit = liveSession.limit;
    const units = checkUnits;
    const request = requestKey(liveSession.scope);
    const angularTolerance = angularToleranceFor(angle);
    let mesh = liveSession.meshDeflection;
    let measured = worst.result.maxDeviation;
    setPhase('refining');
    setError(null);
    setAcceptance(null);
    setProgress('preparing');
    try {
      for (let attempt = 0; attempt < MESH_REFINE_ATTEMPTS; attempt += 1) {
        const next = tighterMeshDeflection(mesh, limit, measured);
        if (next === null) break;
        const results: Partial<Record<UnitSystem, MeshQualityReport>> = {};
        const figures: Partial<Record<UnitSystem, UnitFormatFigures>> = {};
        for (const unit of units) {
          const result = await onCheckQuality(next, {
            onProgress: setProgress,
            ...(angularTolerance === undefined ? {} : { angularTolerance }),
            ...checkRequest(unit)
          });
          results[unit] = result;
          figures[unit] = formatFigures(result, checkRequest(unit).formats);
        }
        // A unit or a file added while this step ran was never meshed at
        // `next`: it would be written there unchecked. Keep the checks in
        // force.
        if (
          !checkUnitsRef.current.every(
            (unit) =>
              results[unit] &&
              checkRequestRef
                .current(unit)
                .formats.every((format) => figures[unit]?.[format])
          )
        )
          break;
        setSession({
          scope: liveSession.scope,
          limit,
          angle: liveSession.angle,
          meshDeflection: next,
          units: results,
          figures
        });
        mesh = next;
        measured = Math.max(
          ...units.map((unit) => results[unit]!.maxDeviation)
        );
        if (!exceedsTolerance(measured, limit)) {
          // The Refine control leaves with the warning it belonged to; focus
          // goes on to the export it cleared rather than out of the dialog.
          setFocusExport(true);
          break;
        }
      }
    } catch (checkError) {
      checkFailed(checkError, liveSession.scope, request);
    } finally {
      setPhase('idle');
      setProgress(null);
    }
  }

  function runOpenInSlicer() {
    if (
      !onOpenInSlicer ||
      !slicerTarget ||
      deflection === null ||
      phase !== 'idle' ||
      bodies.length === 0
    ) {
      return;
    }
    if (slicerOverLimit && !accepted) return;
    const angularTolerance = angularToleranceFor(angle);
    const options = {
      ...(angularTolerance === undefined ? {} : { angularTolerance }),
      ...(slicerOverLimit && slicerCheck
        ? {
            overLimit: {
              measured: slicerCheck.maxDeviation,
              limit: deflection,
              units: exportUnit
            }
          }
        : {})
    };
    if (Object.keys(options).length === 0)
      onOpenInSlicer(slicerTarget.id, meshDeflection);
    else onOpenInSlicer(slicerTarget.id, meshDeflection, options);
    onClose();
  }

  function runExport() {
    if (deflection === null || phase !== 'idle' || bodies.length === 0) {
      return;
    }
    if (overLimit && !accepted) return;
    const angularTolerance = angularToleranceFor(angle);
    const extras = stlOnly
      ? []
      : extraFormats.filter((entry) => entry !== format);
    const withMaterials =
      objMaterials && (format === 'obj' || extras.includes('obj'));
    saveFavourite({ format, extraFormats: extras, perBody, objMaterials });
    const packaging: MeshExportPackage = {
      ...(splitBodies ? { perBody: true } : {}),
      ...(extras.length > 0 ? { extraFormats: extras } : {}),
      ...(withMaterials ? { objMaterials: true } : {})
    };
    const overrun: MeshToleranceOverrun | null =
      overLimit && worst
        ? {
            measured: worst.result.maxDeviation,
            limit: deflection,
            units: exportUnit,
            ...(where ? { where } : {})
          }
        : null;
    const options: MeshExportDialogOptions = {
      ...(angularTolerance === undefined ? {} : { angularTolerance }),
      ...packaging,
      ...(overrun ? { overLimit: overrun } : {})
    };
    if (Object.keys(options).length === 0) onExport(format, meshDeflection);
    else onExport(format, meshDeflection, options);
    onClose();
  }

  const extraChoices = FORMAT_OPTIONS.filter(
    (option) => option.format !== format
  );
  const packaged =
    splitBodies ||
    extraFormats.some((entry) => entry !== format) ||
    (objMaterials && (format === 'obj' || extraFormats.includes('obj')));

  // #2981: a mesh a standing check found open or overlapping in a unit the
  // files are meshed in, also one whose figures a refusal cleared or a
  // format no check has measured yet.
  const knownUnfit =
    liveSession !== null &&
    checkUnits.some((units) => {
      const report = liveSession.units[units];
      return report !== undefined && knownUnfitToSlice(report);
    });
  // A mesh the check found open or over its limit is not "ready for
  // slicing", whatever the unit (#2080). With no check yet the line keeps
  // its claim, as before.
  const scopeSentence = meshExportUnitsSentence(
    scopeLabel,
    packageFormats,
    exportUnit,
    {
      readyForSlicing:
        !knownUnfit &&
        (!freshReport || (allWatertight && !overLimit && overlap?.ok !== false))
    }
  );

  return (
    <div className="modal-backdrop">
      {/* A form, so Enter in any field exports; runExport keeps its guard,
          and the app's own range message stands in for the browser's. */}
      <form
        ref={dialogRef}
        className="export-dialog oz-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-dialog-title"
        tabIndex={-1}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          runExport();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            onClose();
            return;
          }
          submitOnEnter(event);
        }}
      >
        <h2 id="export-dialog-title">
          <Download size={16} aria-hidden="true" />
          Export mesh
        </h2>
        <p>{scopeSentence}</p>
        {configuration && (
          <div className="dialog-fields">
            <label>
              <span>Configuration</span>
              <select
                aria-label="Configuration to export"
                value={configuration.selectedRowId}
                onChange={(event) => configuration.onSelect(event.target.value)}
              >
                {configuration.rows.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
        <fieldset className="export-dialog-group">
          <legend>Format</legend>
          {stlOnly && <p>Mesh references export as STL only.</p>}
          {FORMAT_OPTIONS.map((option) => (
            <label key={option.format} className="export-dialog-option">
              {/* Named by the format alone, with the hint as its description,
                  and a value of its own: without one every radio's value was
                  the browser default "on", which is what assistive tech read. */}
              <input
                type="radio"
                name="export-format"
                value={option.format}
                aria-label={option.label}
                aria-describedby={`export-format-hint-${option.format}`}
                checked={format === option.format}
                disabled={
                  stlOnly &&
                  option.format !== 'stl' &&
                  option.format !== 'stl-binary'
                }
                onChange={() => setFormat(option.format)}
              />
              <span aria-hidden="true">{option.label}</span>
              <small id={`export-format-hint-${option.format}`}>
                {option.hint}
              </small>
            </label>
          ))}
        </fieldset>

        <fieldset className="export-dialog-group">
          <legend>Mesh quality</legend>
          <div className="export-dialog-presets oz-segmented">
            {QUALITY_PRESETS.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className="oz-segment"
                aria-pressed={preset === entry.id}
                onClick={() => setPreset(entry.id)}
              >
                {entry.label}
                <small className="oz-segment-detail">
                  {entry.deflection} mm
                </small>
              </button>
            ))}
            <button
              type="button"
              className="oz-segment"
              aria-pressed={preset === 'custom'}
              onClick={() => setPreset('custom')}
            >
              Custom
            </button>
          </div>
          {/* One column of names and one of fields for every value here, so
              no field starts where its own name happens to end. */}
          <div className="dialog-fields">
            {preset === 'custom' ? (
              <label>
                <span>Max chord deviation (mm)</span>
                <NumberInput
                  min={CUSTOM_DEFLECTION_MIN}
                  max={CUSTOM_DEFLECTION_MAX}
                  step={0.001}
                  value={customDeflection}
                  onText={setCustomDeflection}
                />
              </label>
            ) : null}
            {preset === 'custom' && !customValid ? (
              <p className="export-dialog-error" role="alert">
                {typedCustom.ok || customDeflection.trim() === ''
                  ? `Enter a deviation between ${CUSTOM_DEFLECTION_MIN} and ${CUSTOM_DEFLECTION_MAX} mm.`
                  : typedCustom.reason}
              </p>
            ) : null}
            <label>
              <span>Max facet angle</span>
              <select
                value={angle}
                onChange={(event) =>
                  setAngle(Number(event.target.value) as AngleOption)
                }
              >
                {ANGLE_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option === 20 ? '20° (default)' : `${option}°`}
                  </option>
                ))}
              </select>
            </label>
            {onExportUnitsChange ? (
              <label>
                <span>Units</span>
                <select
                  value={exportUnits}
                  disabled={!exportUnitsApply(packageFormats)}
                  onChange={(event) =>
                    onExportUnitsChange(event.target.value as ExportUnits)
                  }
                >
                  <option value="document">
                    Project ({MESH_EXPORT_UNIT_NAMES[documentUnits]})
                  </option>
                  <option value="mm">Millimeters</option>
                  <option value="cm">Centimeters</option>
                  <option value="m">Meters</option>
                  <option value="inch">Inches</option>
                </select>
              </label>
            ) : null}
          </div>
        </fieldset>

        {!stlOnly && (
          <fieldset className="export-dialog-group">
            <legend>Package</legend>
            <div className="export-dialog-extras">
              <label className="export-dialog-option">
                <input
                  type="checkbox"
                  checked={perBody && bodies.length > 1}
                  disabled={bodies.length < 2}
                  onChange={(event) => setPerBody(event.target.checked)}
                />
                <span>One file per body</span>
              </label>
              <label className="export-dialog-option">
                <input
                  type="checkbox"
                  checked={
                    objMaterials &&
                    (format === 'obj' || extraFormats.includes('obj'))
                  }
                  disabled={format !== 'obj' && !extraFormats.includes('obj')}
                  onChange={(event) => setObjMaterials(event.target.checked)}
                />
                <span>OBJ colors (.mtl)</span>
              </label>
            </div>
            <p className="export-dialog-hint">Also export as</p>
            <div className="export-dialog-extras">
              {extraChoices.map((option) => (
                <label key={option.format} className="export-dialog-option">
                  <input
                    type="checkbox"
                    aria-label={`Also export ${option.label}`}
                    checked={extraFormats.includes(option.format)}
                    onChange={(event) =>
                      setExtraFormats((current) =>
                        event.target.checked
                          ? [...current, option.format]
                          : current.filter((entry) => entry !== option.format)
                      )
                    }
                  />
                  <span aria-hidden="true">{option.label}</span>
                </label>
              ))}
            </div>
            {packaged && (
              <p className="export-dialog-hint">
                The files download together as one .zip.
              </p>
            )}
          </fieldset>
        )}

        <section className="export-dialog-group export-dialog-quality">
          <header>
            <div>
              <strong>Printability</strong>
              {stlOnly ? (
                <p className="export-dialog-hint">
                  Mesh references can’t be checked; that needs a CAD shell.
                </p>
              ) : freshReport || liveSession ? null : (
                <p
                  className={`export-dialog-hint${staleReason ? '' : ' is-optional-check'}`}
                >
                  {staleReason === 'scope'
                    ? 'The bodies changed. Check again to update.'
                    : staleReason === 'quality'
                      ? 'Quality changed. Check again to update.'
                      : 'Optional: check every body is watertight first.'}
                </p>
              )}
            </div>
            {/* aria-disabled, not disabled, while checking: disabling the
                focused button drops focus out of the dialog, and Escape then
                went to the workspace behind it. */}
            <button
              type="button"
              className="secondary"
              disabled={stlOnly || deflection === null || bodies.length === 0}
              aria-disabled={phase !== 'idle' ? true : undefined}
              // Named outright, whatever the icon slot beside the words holds.
              aria-label={
                freshReport ? 'Re-check watertightness' : 'Check watertightness'
              }
              onClick={() => void runQualityCheck()}
            >
              <span className="icon-slot" aria-hidden="true">
                {phase === 'checking' ? (
                  <LoaderCircle size={13} className="spin" />
                ) : (
                  <ShieldCheck size={13} />
                )}
              </span>
              {freshReport ? 'Re-check watertightness' : 'Check watertightness'}
            </button>
          </header>
          {freshReport ? (
            <p className="export-dialog-measure" role="status">
              {measureSentence(freshReport, overLimit)}
            </p>
          ) : null}
          {freshReport ? (
            // #2080: two results, never one. A closed mesh can still stray
            // further from the model than the quality chosen allows.
            <ul className="export-dialog-verdicts" aria-label="Check results">
              {refusalShown ? null : (
                <li data-ok={allWatertight}>
                  {allWatertight ? (
                    <CircleCheck size={13} aria-hidden="true" />
                  ) : (
                    <TriangleAlert size={13} aria-hidden="true" />
                  )}
                  <span>{allWatertight ? 'Watertight' : 'Not watertight'}</span>
                  <small>{watertightDetail(freshReport)}</small>
                </li>
              )}
              {refusalShown || !overlap ? null : (
                <li data-ok={overlap.ok}>
                  {overlap.ok ? (
                    <CircleCheck size={13} aria-hidden="true" />
                  ) : (
                    <TriangleAlert size={13} aria-hidden="true" />
                  )}
                  <span>{overlap.label}</span>
                  <small>{overlap.detail}</small>
                </li>
              )}
              <li data-ok={!overLimit}>
                {overLimit ? (
                  <TriangleAlert size={13} aria-hidden="true" />
                ) : (
                  <CircleCheck size={13} aria-hidden="true" />
                )}
                <span>{overLimit ? 'Over tolerance' : 'Within tolerance'}</span>
                <small>{toleranceDetail(freshReport, overLimit)}</small>
              </li>
            </ul>
          ) : null}
          {freshReport && overLimit ? (
            <div
              className="export-dialog-overlimit"
              role="group"
              aria-label="Mesh over tolerance"
            >
              <p>
                {freshReport.refined === 'still-over'
                  ? `Still over ${freshReport.deflection} mm after refining the mesh to ${freshReport.meshDeflection} mm. Choose a finer quality, or accept the deviation.`
                  : 'Refine the mesh, or accept the deviation to export.'}
              </p>
              <div className="export-dialog-overlimit-actions">
                {tighterMeshDeflection(
                  freshReport.meshDeflection,
                  freshReport.deflection,
                  freshReport.result.maxDeviation
                ) !== null ? (
                  <button
                    type="button"
                    className="secondary"
                    aria-disabled={phase !== 'idle' ? true : undefined}
                    onClick={() => void runRefine()}
                  >
                    {phase === 'refining' ? (
                      <LoaderCircle
                        size={13}
                        className="spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <RefreshCw size={13} aria-hidden="true" />
                    )}
                    Refine mesh
                  </button>
                ) : null}
                <label className="export-dialog-option">
                  <input
                    type="checkbox"
                    checked={accepted}
                    disabled={phase !== 'idle'}
                    onChange={(event) =>
                      setAcceptance(
                        event.target.checked
                          ? {
                              measured: freshReport.result.maxDeviation,
                              limit: freshReport.deflection,
                              meshDeflection: freshReport.meshDeflection
                            }
                          : null
                      )
                    }
                  />
                  <span>
                    {`Accept the ${formatDeviationOver(freshReport.result.maxDeviation, freshReport.deflection)} mm deviation and export`}
                  </span>
                </label>
              </div>
            </div>
          ) : null}
          {freshReport && !refusalShown ? (
            <ul className="export-dialog-report" aria-label="Bodies">
              {freshReport.result.bodies.map((body) => (
                <li key={body.bodyId} data-ok={body.watertight}>
                  {body.watertight ? (
                    <CircleCheck size={13} aria-hidden="true" />
                  ) : (
                    <TriangleAlert size={13} aria-hidden="true" />
                  )}
                  <span>{bodyName(body.bodyId)}</span>
                  <small>
                    {body.watertight
                      ? 'watertight'
                      : `${countLabel(body.boundaryEdges, 'open edge', 'open edges')}, ${countLabel(body.nonManifoldEdges, 'non-manifold edge', 'non-manifold edges')}`}
                  </small>
                </li>
              ))}
            </ul>
          ) : null}
          {freshReport && !refusalShown && overlapPairs.length > 0 ? (
            <>
              <ul
                className="export-dialog-report"
                aria-label="Overlapping bodies"
              >
                {overlapPairs.map((pair) => (
                  <li key={`${pair.a}|${pair.b}`} data-ok={false}>
                    <TriangleAlert size={13} aria-hidden="true" />
                    <span>{`${bodyName(pair.a)} and ${bodyName(pair.b)}`}</span>
                    <small>{overlapPairDetail(pair)}</small>
                  </li>
                ))}
              </ul>
              <p className="export-dialog-hint">
                {overlap?.label === 'Bodies overlap'
                  ? 'A slicer may print the shared material twice. Combine the bodies, or export as is if intended.'
                  : 'These bodies may or may not share material. The file keeps them as they are.'}
              </p>
            </>
          ) : null}
          {liveSession && uncheckedFiles.length > 0 ? (
            // A file meshed in a unit no check has measured: it does not hold
            // the export, but the dialog keeps asking for the check, also
            // when no file selected now was measured at all (#2498).
            <p className="export-dialog-hint">
              {`Not checked yet: ${uncheckedFiles.map(({ units, formats }) => filesIn(formats, exportUnit, units)).join('; ')}. Re-check to include it.`}
            </p>
          ) : null}
        </section>

        {format === '3mf' && onOpenInSlicer && slicerTarget ? (
          <section
            className="export-dialog-group export-dialog-quality"
            aria-label="Open in slicer"
          >
            <header>
              <div>
                <strong>Open in slicer</strong>
                <p className="export-dialog-hint">{slicerTarget.hint}</p>
              </div>
              <button
                type="button"
                className="secondary"
                disabled={
                  deflection === null ||
                  phase !== 'idle' ||
                  bodies.length === 0 ||
                  (slicerOverLimit && !accepted)
                }
                onClick={runOpenInSlicer}
              >
                <Printer size={13} aria-hidden="true" />
                {slicerTargets.length > 1
                  ? `Open in ${slicerTarget.label}`
                  : slicerTarget.label}
              </button>
            </header>
            {slicerTargets.length > 1 ? (
              <div className="dialog-fields">
                <label>
                  <span>Slicer</span>
                  <select
                    value={slicerTarget.id}
                    onChange={(event) => setSlicerId(event.target.value)}
                  >
                    {slicerTargets.map((target) => (
                      <option key={target.id} value={target.id}>
                        {target.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            ) : null}
          </section>
        ) : null}

        <div className="oz-dialog-footer">
          {/* Beside the answers, in room the row already has: a line kept for
              it above them was blank until something ran, and one that
              appeared there pushed the buttons down under the pointer. */}
          <div className="export-dialog-status">
            {shownError ? (
              <div className="export-dialog-check-failed" role="alert">
                <p>{shownError.message}</p>
                <FailureDetails detail={shownError.detail} />
              </div>
            ) : phase !== 'idle' && progress ? (
              <p className="export-dialog-progress" role="status">
                <LoaderCircle size={13} className="spin" aria-hidden="true" />
                {PROGRESS_LABELS[progress]}
              </p>
            ) : null}
          </div>
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            ref={exportButtonRef}
            type="submit"
            className="primary"
            disabled={
              deflection === null ||
              phase !== 'idle' ||
              bodies.length === 0 ||
              (overLimit && !accepted)
            }
          >
            <Download size={13} aria-hidden="true" />
            Export {FORMAT_LABELS[format]}
          </button>
        </div>
      </form>
    </div>
  );
}
