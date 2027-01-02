import type { MassPropertiesRead } from '@openzcad/kernel-adapter/exact';
import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react';
import {
  EXPRESSION_FIELD_PROPS,
  numberKeyboard,
  typedExpressionText
} from '../lib/typedNumber';
import { unitLabel } from '../lib/measurements';
import { useLengthReadout, type LengthReadout } from '../lib/displayUnits';
import { importedMeshUnitsReadout } from '../lib/importUnits';
import { unrecordedBodyMaterial } from '../lib/massDensityPreference';
import { Trash2 } from 'lucide-react';
import { bodyMaterialReader, coerceParamValue } from '@openzcad/document-core';
import { findFontFace } from '@openzcad/geometry';
import {
  ownEntry,
  transformStampBodyIds,
  MATERIAL_DENSITY_PRESETS,
  MAX_CUSTOM_DENSITY_KG_PER_M3,
  UNIT_MASS_DENSITY_SELECTION,
  convertInertia,
  convertMass,
  describeMassDensitySelection,
  displayInertiaUnit,
  displayMassUnit,
  inertiaSiKgM2,
  massKg,
  configurationMaterial,
  parseCustomDensityKgPerM3,
  resolveDensityKgPerM3,
  splitOtherBodyIds
} from '@openzcad/shared';
import type {
  FaceRecognitionSummary,
  ImportedFeatureDimension,
  ImportedFeatureEdit,
  ImportedFeatureExpectation,
  ImportedFeatureReading,
  ProjectDocument,
  UnitSystem,
  BodyId,
  BodyMassProperties,
  DerivedBodyRepresentation,
  FaceGeometry,
  FeatureId,
  FeatureNode,
  MassDensitySelection,
  ParamValue,
  SketchNode,
  SketchObjectData,
  TopologySelection
} from '@openzcad/shared';
import {
  PrimitiveForm,
  SketchForm,
  TextSketchForm,
  TransformForm,
  type BodyOption,
  type SketchFormValue,
  type TextSketchFormValue,
  type TransformFormValue
} from './forms/FeatureForms';
import { TOOL_META, type ToolId } from '../lib/tools';
import {
  applyPrimitiveCommand,
  primitivePlacement
} from '../lib/primitivePlacement';
import type { AnyCommand } from '@openzcad/command-system';
import { inPlaceToolForFeature } from '../lib/inPlace/editedFeature';
import {
  evalParamValue,
  featureKindLabel,
  formatMeasuredQuantity,
  formatNumber,
  paramValueText,
  previewExpression
} from '../lib/model';
import {
  edgeLabel,
  edgeLength,
  faceLabel,
  planarFaceLabelFromNormal
} from '../lib/topologyLabels';
import { datumAxisChoices } from '../lib/datumAxisChoices';
import type { CommandSession } from '../lib/interaction/machine';
import {
  inspectorHeadingForFeature,
  type FeatureSelectionSource
} from '../lib/inspectorHeading';
import { CARD_EYEBROWS } from '../lib/cardEyebrows';
import { ExprInput } from './ExprInput';
import { CardHeader } from './CardHeader';
import { PanelOverflow } from './PanelOverflow';
import { FieldAutoFocusProvider } from './forms/fieldAutoFocus';
import {
  canRemoveImportedBlendFace,
  importedBlendEditNotice
} from '../lib/interaction/filletFaceEdit';
import {
  useImportedFaceRecognition,
  type ImportedFaceRecognitionQuery,
  type RecognizeImportedFaceInput
} from '../hooks/useImportedFaceRecognition';
import { useImportedFeatureReading } from '../hooks/useImportedFeatureReading';
import {
  importedFeatureKindLabel,
  importedFeatureParameterLabel
} from '../lib/importedFeatureLabels';
import { MaterialStrength } from './MaterialStrength';
import { MoreText } from './MoreText';

function isValidTextSketchObject(
  value: Extract<SketchObjectData, { objectKind: 'text' }>
): boolean {
  return (
    typeof value.text === 'string' &&
    typeof value.fontFamily === 'string' &&
    findFontFace(value.fontFamily, value.fontStyle) !== undefined
  );
}

export interface InspectorCallbacks {
  /** F02: stores what a body is made of; `unit` clears it. */
  onSetBodyMaterial?(bodyId: BodyId, material: MassDensitySelection): void;
  onLaunchTool(tool: ToolId): void;
  /** Escape and the forms' Cancel: back to nothing selected. */
  onCancel(): void;
  /**
   * The header's close button: closes the panel and keeps the selection.
   * Falls back to `onCancel` when absent.
   */
  onClose?(): void;
  /** Verbatim reason the last exact rebuild refused this form's operation. */
  commitError?: string | null;
  /** The primitive card's Apply: its dimensions and, if moved, placement. */
  onApplyPrimitive(
    feature: FeatureNode,
    name: string,
    command: AnyCommand
  ): void;
  /** The committed document; a primitive card reads its placement from it. */
  document?: ProjectDocument | null;
  onApplySketch(feature: FeatureNode, value: SketchFormValue): void;
  onConvertSketchToFixedPlane(sketch: SketchNode): void;
  onApplyTextSketch(feature: FeatureNode, value: TextSketchFormValue): void;
  /** Re-enters viewport sketch mode for the feature's sketch. */
  onEditSketchInViewport(feature: FeatureNode): void;
  /**
   * Reopens a modeling feature in its creation form, or (U09) re-arms the
   * in-place command that made it.
   */
  onEditModelingFeature?(feature: FeatureNode): void;
  /** M16: opens a sheet-metal feature's flat-pattern view. */
  onOpenFlatPattern?(featureId: FeatureId): void;
  onApplyTransform(feature: FeatureNode, value: TransformFormValue): void;
  /**
   * A face set offset's History card (M07): the distance it moves its faces,
   * changed and rebuilt. Absent, the card only reads the distance out.
   */
  onApplyDirectEditOffset?(feature: FeatureNode, offset: ParamValue): void;
  onResizeThroughHole(
    selection: TopologySelection,
    geometry: FaceGeometry,
    diameter: ParamValue
  ): void;
  onRemoveFaceFeature(
    selection: TopologySelection,
    geometry: FaceGeometry
  ): void;
  /**
   * Commits an edit of the feature Remus's feature model read at the
   * selected imported face: a delete or one dimension changed. `expect` is
   * the reading the panel showed, which every rebuild checks again.
   */
  onEditImportedFeature?(
    selection: TopologySelection,
    expect: ImportedFeatureExpectation,
    edit: ImportedFeatureEdit,
    featureLabel: string
  ): void;
  /** Pins an inferred feature so its editable form becomes the panel subject. */
  onPinFeature(feature: FeatureNode): void;
  onDeleteFeature(feature: FeatureNode): void;
  /**
   * On-demand recognition of the selected imported STEP face (Phase D of the
   * imported STEP edit plan). The Inspector (already a lazy chunk) owns the
   * worker query effect, so nothing about recognition joins the entry chunk:
   * the host passes the document, the face query, the caller-owned cache,
   * and a bound worker call, and the panel queries lazily while it shows a
   * selected imported face. Absent in tests, where the panel falls back to
   * today's geometry-only display or to the explicit `recognition` override
   * below.
   */
  recognitionDocument?: ProjectDocument | null;
  recognitionQuery?: ImportedFaceRecognitionQuery | null;
  recognitionCache?: Map<string, FaceRecognitionSummary>;
  recognitionWorker?: RecognitionWorker;
  /**
   * The caller-owned cache of feature model readings, keyed like
   * `recognitionCache`; the reading itself is queried through
   * `recognitionWorker` when it can read features.
   */
  featureReadingCache?: Map<string, ImportedFeatureReading>;
  /** Test override: the reading shown instead of querying the worker. */
  featureReading?: ImportedFeatureReading | null;
  /** The live document and worker used only when mass details are opened. */
  massPropertiesDocument?: ProjectDocument | null;
  massPropertiesWorker?: {
    massProperties: (
      document: ProjectDocument,
      bodyId: BodyId,
      options?: { signal?: AbortSignal }
    ) => Promise<MassPropertiesRead>;
    /**
     * W01 S3: asks for the exact analysis of a body the live model shows
     * pending, so its volume and mass arrive first.
     */
    demandAnalysis?: (
      document: ProjectDocument,
      bodyIds: readonly BodyId[]
    ) => void;
  };
  /**
   * Explicit recognition outcome, for tests only. When present (even null)
   * the panel renders it directly and never queries; when absent the panel
   * queries through the props above.
   */
  recognition?: FaceRecognitionSummary | null;
  /** True while the recognition query is in flight. */
  recognitionPending?: boolean;
  /** Transport failure of the recognition query, if it errored. */
  recognitionError?: string | null;
  /** Include/exclude one declared solid of an imported-step feature. */
  onToggleImportedSolid(featureId: FeatureId, solidIndex: number): void;
}

interface InspectorProps extends InspectorCallbacks {
  /** Why no body's material can be changed; null or absent when it can. */
  materialDisabledReason?: string | null;
  tool: ToolId | null;
  selectedFeature: FeatureNode | null;
  documentVersion?: number;
  onValidateSelection?(): boolean;
  /** Sketch node backing the selected sketch feature, when applicable. */
  selectedSketch: SketchNode | null;
  selectedSketchObject: SketchObjectData | null;
  selectedBody: DerivedBodyRepresentation | null;
  selectedTopology: TopologySelection | null;
  selectedEdges: TopologySelection[];
  /**
   * The committed body projections, so a split's History card can read out
   * its second half as well as the body it names.
   */
  bodyRepresentations?: Readonly<Record<string, DerivedBodyRepresentation>>;
  scope: Record<string, number>;
  bodies: BodyOption[];
  units: UnitSystem;
  /**
   * The command the viewport selection has armed, read straight from the
   * interaction machine. The panel names it but never edits its value: the
   * handle and its chip own that, and a second editable copy here is how the
   * two used to disagree.
   */
  commandSession: CommandSession | null;
  /**
   * Whether the selected feature was pinned by a click in the history tree or
   * inferred from the body under a viewport pick. Only a pinned feature may
   * title this panel.
   */
  featureSelectionSource: FeatureSelectionSource | null;
  /**
   * Whether a direct viewport pick (a face, an edge or a body, with no tool
   * and no History row behind it) gets a card. Off by default: the pick is
   * answered on the model and on the verb rail, and the details open
   * from History. An imported face's Edit face verb turns it on, because
   * its hole and blend edits have no History step to open them from.
   */
  directPickDetails?: boolean;
}

/**
 * Whether the History form can edit this sketch: its whole geometry is one
 * closed parametric shape (rectangle, circle or polygon object).
 */
function editsAsOneClosedShape(
  sketch: SketchNode,
  object: SketchObjectData | null
): boolean {
  return (
    sketch.objectIds.length === 1 &&
    // I01: the form builds a fresh object on Apply, which would drop a
    // projection's link to its edge; projected geometry is edited in the
    // sketch, where Unlink and Re-pick are.
    !object?.projection &&
    (object?.objectKind === 'rectangle' ||
      object?.objectKind === 'circle' ||
      object?.objectKind === 'polygon')
  );
}

/** A canonical sketch the History form cannot edit as one shape. */
function SketchGeometrySummary({ sketch }: { sketch: SketchNode }) {
  const count = sketch.objectIds.length;
  return (
    <div className="sketch-attachment">
      <div className="kv-grid">
        <b>geometry</b>
        <span>
          {count} object{count === 1 ? '' : 's'}
        </span>
      </div>
      <p className="muted">
        Geometry for this sketch is edited in viewport sketch mode.
      </p>
    </div>
  );
}

function SketchAttachmentSummary({
  sketch,
  onConvert
}: {
  sketch: SketchNode;
  onConvert(sketch: SketchNode): void;
}) {
  if (sketch.planeRef.type === 'canonical') {
    return null;
  }
  const legacyFaceAttachment =
    sketch.planeRef.type === 'face' && !sketch.planeRef.faceReference;
  const attachmentLabel =
    sketch.planeRef.type === 'datum'
      ? 'Datum plane'
      : sketch.planeRef.type === 'frame'
        ? 'Fixed plane'
        : legacyFaceAttachment
          ? 'Legacy stored face frame'
          : 'Associative face';
  return (
    <div className="sketch-attachment">
      <div className="kv-grid">
        <b>attachment</b>
        <span>{attachmentLabel}</span>
      </div>
      <p className="muted">
        Geometry for this sketch is edited in viewport sketch mode.
      </p>
      {legacyFaceAttachment ? (
        <>
          <p className="muted error">
            This older sketch no longer follows its source face.
          </p>
          <div className="form-actions">
            <button
              type="button"
              className="secondary"
              onClick={() => onConvert(sketch)}
            >
              Convert to fixed plane
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}

/**
 * What the picked face or edge measures. The panel used to answer a face
 * pick with the body's volume and face count, and left the face's own area
 * to the chip at the bottom of the viewport.
 */
function TopologyMeasurements({
  body,
  selection,
  units
}: {
  body: DerivedBodyRepresentation | undefined;
  selection: TopologySelection;
  units: UnitSystem;
}) {
  // I03: figures in the display unit.
  const shown = useLengthReadout(units);
  const rows: [string, string][] = [];
  if (selection.kind === 'edge') {
    const length = edgeLength(body, selection.hash, selection.topologyId);
    if (length !== null) {
      rows.push([
        'length',
        `${formatNumber(shown.length(length))} ${unitLabel('length', shown.shown)}`
      ]);
    }
  } else if (selection.kind === 'face') {
    const face = body?.topology?.faces.find(
      (candidate) =>
        (selection.topologyId !== undefined &&
          candidate.topologyId === selection.topologyId) ||
        (selection.hash !== undefined && candidate.hash === selection.hash)
    );
    const geometry = face?.geometry;
    if (geometry) {
      rows.push([
        'area',
        `${formatMeasuredQuantity(shown.power(geometry.area, 2))} ${unitLabel('area', shown.shown)}`
      ]);
      rows.push(['surface', geometry.surfaceType]);
      if (geometry.diameter !== undefined) {
        rows.push([
          'diameter',
          `${formatNumber(shown.length(geometry.diameter))} ${unitLabel('length', shown.shown)}`
        ]);
      }
      if (geometry.normal) {
        rows.push([
          'normal',
          `${formatNumber(geometry.normal.x)}, ${formatNumber(geometry.normal.y)}, ${formatNumber(geometry.normal.z)}`
        ]);
      }
    }
  }
  if (rows.length === 0) return null;
  return (
    <div className="kv-grid topology-measurements">
      {rows.map(([key, value]) => (
        <Fragment key={key}>
          <b>{key}</b>
          <span>{value}</span>
        </Fragment>
      ))}
    </div>
  );
}

export function BodyStats({
  body,
  units,
  document,
  worker,
  lastApplied = false,
  onSetMaterial,
  materialDisabledReason = null
}: {
  body: DerivedBodyRepresentation;
  units: UnitSystem;
  document?: ProjectDocument | null;
  worker?: InspectorProps['massPropertiesWorker'];
  /** A form's draft is not the geometry these properties measure. */
  lastApplied?: boolean;
  /** F02: stores what the body is made of; absent where nothing is edited. */
  onSetMaterial?: InspectorCallbacks['onSetBodyMaterial'];
  /** Why the material cannot be changed here; null when it can. */
  materialDisabledReason?: string | null;
}) {
  const projectId = document?.projectId ?? null;
  const shown = useLengthReadout(units);
  const fileUnits = importedMeshUnitsReadout(document, body.bodyId);
  const [massOpen, setMassOpen] = useState(false);
  const [query, setQuery] = useState<{
    document: ProjectDocument | null | undefined;
    body: DerivedBodyRepresentation;
    status: 'pending' | 'ready' | 'unavailable' | 'error';
    properties?: BodyMassProperties;
    message?: string;
  } | null>(null);
  const [customDraft, setCustomDraft] = useState('');
  const [customError, setCustomError] = useState<string | null>(null);
  // F02: the document says what the body is made of: the active
  // configuration row's material when the table has that column, else the
  // body's own. While it holds no body's material at all, the choice this
  // browser remembers from before materials were stored in the project shows.
  const configuredMaterial = configurationMaterial(document?.configurations);
  const recordedMaterial = useMemo(
    () => (document ? bodyMaterialReader(document)(body.bodyId) : null),
    [document, body.bodyId]
  );
  // Read again after a choice: choosing no material can drop the remembered
  // one without changing the document.
  const [, setChoices] = useState(0);
  const shownSelection =
    recordedMaterial ??
    (document ? unrecordedBodyMaterial(document) : UNIT_MASS_DENSITY_SELECTION);
  const shownCustomDensity =
    shownSelection.kind === 'custom' ? shownSelection.densityKgPerM3 : null;
  // The field follows the stored density: another body, an undo or someone
  // else's edit replaces what is typed.
  useEffect(() => {
    setCustomDraft(
      shownCustomDensity === null ? '' : String(shownCustomDensity)
    );
    setCustomError(null);
  }, [projectId, body.bodyId, shownCustomDensity]);
  const materialLocked = configuredMaterial
    ? 'Set by the active configuration'
    : onSetMaterial
      ? materialDisabledReason
      : 'The material can be changed in the project.';
  const workerRef = useRef(worker);
  workerRef.current = worker;
  // W01 S3: the live model may show this body before its exact analysis;
  // the readouts below say so, and the worker runs this body's next.
  const analysisPending = body.analysis === 'pending';
  useEffect(() => {
    if (!analysisPending || !document) return;
    workerRef.current?.demandAnalysis?.(document, [body.bodyId]);
  }, [analysisPending, document, body.bodyId]);
  const publishedMass =
    body.analysis === 'pending' ? undefined : body.massProperties;
  useEffect(() => {
    if (!massOpen || publishedMass) return;
    let active = true;
    const controller = new AbortController();
    if (body.meshReference || !document || !workerRef.current) {
      setQuery({
        document,
        body,
        status: 'unavailable',
        message: body.meshReference
          ? 'Mass properties are unavailable for a mesh reference.'
          : 'Mass properties are unavailable for this document.'
      });
      return;
    }
    setQuery({ document, body, status: 'pending' });
    void workerRef.current
      .massProperties(document, body.bodyId, { signal: controller.signal })
      .then((result) => {
        if (!active) return;
        setQuery(
          result.status === 'ready'
            ? {
                document,
                body,
                status: 'ready',
                properties: result.properties
              }
            : {
                document,
                body,
                status: 'unavailable',
                message: result.reason
              }
        );
      })
      .catch((error: unknown) => {
        if (!active) return;
        setQuery({
          document,
          body,
          status: 'error',
          message:
            error instanceof Error ? error.message : 'Mass measurement failed.'
        });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [massOpen, document, body, publishedMass]);
  const size = {
    x: body.bbox.max.x - body.bbox.min.x,
    y: body.bbox.max.y - body.bbox.min.y,
    z: body.bbox.max.z - body.bbox.min.z
  };
  const currentQuery =
    query?.document === document && query?.body === body ? query : null;
  const mass =
    publishedMass ??
    (currentQuery?.status === 'ready' ? currentQuery.properties : undefined);
  const densityKgPerM3 = resolveDensityKgPerM3(shownSelection);
  // Physical mass comes from the published exact volume, not from the
  // kernel's own volume field, which the shared type deliberately withholds
  // as the less accurate of the two. Never from an estimate: a pending body
  // shows its mass once the exact volume arrives.
  const massKgValue =
    densityKgPerM3 === null || body.meshReference || body.analysis === 'pending'
      ? null
      : massKg(body.volume, units, densityKgPerM3);
  // I03: mass and inertia units follow the display unit (lb with inches);
  // the mass itself is physical and comes from the stored volume.
  const massUnit =
    massKgValue === null ? null : displayMassUnit(massKgValue, shown.shown);
  const inertiaUnit =
    massUnit === null ? null : displayInertiaUnit(massUnit, shown.shown);
  /** One kernel component in display units; only called with a material set. */
  function scaledInertia(value: number): number {
    return convertInertia(
      inertiaSiKgM2(value, units, densityKgPerM3!),
      massUnit!,
      shown.shown
    );
  }
  /** A unit-density moment, length to the fifth, in the display unit. */
  const unitMoment = (value: number) => shown.power(value, 5);
  /** The symmetric tensor as three model-axis rows. */
  function inertiaRows(
    values: readonly [number, number, number, number, number, number]
  ): Array<[number, number, number]> {
    const [iXX, iYY, iZZ, iXY, iXZ, iYZ] = values;
    return [
      [iXX, iXY, iXZ],
      [iXY, iYY, iYZ],
      [iXZ, iYZ, iZZ]
    ];
  }
  function applyDensitySelection(next: MassDensitySelection): void {
    if (materialLocked !== null) return;
    onSetMaterial?.(body.bodyId, next);
    setChoices((count) => count + 1);
  }
  const densityControlValue =
    shownSelection.kind === 'unit'
      ? 'unit'
      : shownSelection.kind === 'preset'
        ? `preset:${shownSelection.presetId}`
        : 'custom';
  function onDensityControlChange(value: string): void {
    if (value === 'unit') {
      applyDensitySelection({ kind: 'unit' });
      return;
    }
    if (value === 'custom') {
      applyDensitySelection({ kind: 'custom', densityKgPerM3: 1000 });
      return;
    }
    if (value.startsWith('preset:')) {
      applyDensitySelection({
        kind: 'preset',
        presetId: value.slice('preset:'.length)
      });
    }
  }
  /** The typed density, null while it is not one; empty is still editing. */
  function parsedDraft(text: string): number | null {
    return parseCustomDensityKgPerM3(Number(typedExpressionText(text)));
  }
  function onCustomDraftChange(text: string): void {
    setCustomDraft(text);
    setCustomError(
      text.trim() === '' || parsedDraft(text) !== null
        ? null
        : `Enter a positive density in kg/m³ (at most ${MAX_CUSTOM_DENSITY_KG_PER_M3.toLocaleString('en-US')}).`
    );
  }
  /** Enter or leaving the field stores the density: one step, not one a key. */
  function commitCustomDraft(): void {
    const parsed = customDraft.trim() === '' ? null : parsedDraft(customDraft);
    if (
      parsed !== null &&
      parsed !== shownCustomDensity &&
      shownSelection.kind === 'custom'
    )
      // The material keeps its strength values.
      applyDensitySelection({ ...shownSelection, densityKgPerM3: parsed });
  }
  /** Left with something that is no density: back to the stored one. */
  function leaveCustomDraft(): void {
    if (customDraft.trim() === '' || parsedDraft(customDraft) === null) {
      setCustomDraft(String(shownCustomDensity ?? ''));
      setCustomError(null);
    } else commitCustomDraft();
  }
  return (
    <>
      <CollapsibleSection
        title={lastApplied ? 'Measurements (last applied)' : 'Measurements'}
        defaultOpen
      >
        <div className="kv-grid">
          <b>volume</b>
          <span>
            {body.meshReference ? (
              'Unavailable for mesh reference'
            ) : body.analysis === 'pending' ? (
              <span title="Measured from the display mesh while the exact volume is computed">
                ≈ {formatMeasuredQuantity(shown.power(body.volumeEstimate, 3))}{' '}
                {unitLabel('volume', shown.shown)} (estimate, exact pending)
              </span>
            ) : (
              <>
                {formatMeasuredQuantity(shown.power(body.volume, 3))}{' '}
                {unitLabel('volume', shown.shown)}
              </>
            )}
          </span>
          <b>size</b>
          {/* #2251: the full extents, for one too thin for three decimals. */}
          <span
            title={`${[size.x, size.y, size.z].map(shown.length).join(' × ')} ${unitLabel('length', shown.shown)}`}
          >
            {formatNumber(shown.length(size.x))} ×{' '}
            {formatNumber(shown.length(size.y))} ×{' '}
            {formatNumber(shown.length(size.z))}{' '}
            {unitLabel('length', shown.shown)}
          </span>
          <b>faces</b>
          <span>{body.faceCount}</span>
          {fileUnits ? (
            <>
              <b>file units</b>
              <span>{fileUnits}</span>
            </>
          ) : null}
          <b>status</b>
          <span>
            {body.consumed
              ? 'combined into a later feature'
              : lastApplied
                ? 'last applied model'
                : 'live'}
          </span>
        </div>
      </CollapsibleSection>
      <CollapsibleSection
        title={
          densityKgPerM3 === null
            ? 'Mass properties (at unit density)'
            : `Mass properties (${describeMassDensitySelection(shownSelection)})`
        }
        onToggle={setMassOpen}
      >
        <div className="kv-grid">
          <b>material</b>
          <span>
            <select
              aria-label="Material density"
              value={densityControlValue}
              disabled={materialLocked !== null}
              title={materialLocked ?? undefined}
              onChange={(event) => onDensityControlChange(event.target.value)}
            >
              <option value="unit">Unit density</option>
              {MATERIAL_DENSITY_PRESETS.map((preset) => (
                <option key={preset.id} value={`preset:${preset.id}`}>
                  {preset.label} · {preset.densityKgPerM3} kg/m³
                </option>
              ))}
              <option value="custom">Custom…</option>
            </select>
          </span>
          {shownSelection.kind === 'custom' && !configuredMaterial && (
            <>
              <b>custom density</b>
              <span>
                <input
                  aria-label="Custom density in kilograms per cubic meter"
                  inputMode={numberKeyboard({ min: 0 })}
                  {...EXPRESSION_FIELD_PROPS}
                  value={customDraft}
                  readOnly={materialLocked !== null}
                  title={materialLocked ?? undefined}
                  onChange={(event) => onCustomDraftChange(event.target.value)}
                  onBlur={leaveCustomDraft}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter') return;
                    event.preventDefault();
                    commitCustomDraft();
                  }}
                />{' '}
                kg/m³
              </span>
            </>
          )}
        </div>
        {recordedMaterial === null &&
          shownSelection.kind !== 'unit' &&
          materialLocked === null && (
            <p className="muted">
              Remembered in this browser only.{' '}
              <button
                type="button"
                className="secondary"
                onClick={() => applyDensitySelection(shownSelection)}
              >
                Save material to project
              </button>
            </p>
          )}
        {customError && (
          <p className="form-error" role="alert">
            {customError}
          </p>
        )}
        {mass ? (
          <div className="kv-grid">
            {massKgValue !== null && massUnit !== null && (
              <>
                <b>mass</b>
                <span>
                  {formatNumber(convertMass(massKgValue, massUnit))} {massUnit}
                </span>
              </>
            )}
            {densityKgPerM3 !== null &&
              !body.meshReference &&
              body.analysis === 'pending' && (
                <>
                  <b>mass</b>
                  <span>Waiting for the exact volume…</span>
                </>
              )}
            <b>center of mass</b>
            <span>
              {formatNumber(shown.length(mass.centerOfMass.x))},{' '}
              {formatNumber(shown.length(mass.centerOfMass.y))},{' '}
              {formatNumber(shown.length(mass.centerOfMass.z))}{' '}
              {unitLabel('length', shown.shown)}
            </span>
            <b>principal inertia</b>
            <span className="kv-multiline">
              {densityKgPerM3 === null || inertiaUnit === null ? (
                <>
                  {formatNumber(unitMoment(mass.principalMoments[0]))} ·{' '}
                  {formatNumber(unitMoment(mass.principalMoments[1]))} ·{' '}
                  {formatNumber(unitMoment(mass.principalMoments[2]))}{' '}
                  {unitLabel('length', shown.shown)}⁵
                </>
              ) : (
                <>
                  {formatNumber(scaledInertia(mass.principalMoments[0]))} ·{' '}
                  {formatNumber(scaledInertia(mass.principalMoments[1]))} ·{' '}
                  {formatNumber(scaledInertia(mass.principalMoments[2]))}{' '}
                  {inertiaUnit}
                </>
              )}
            </span>
            <b>inertia tensor</b>
            <span
              className="kv-multiline"
              style={{ fontVariantNumeric: 'tabular-nums' }}
            >
              {inertiaRows(mass.inertia).map((row, index, rows) => (
                <span key={index} style={{ display: 'block' }}>
                  {formatNumber(
                    densityKgPerM3 === null || inertiaUnit === null
                      ? unitMoment(row[0])
                      : scaledInertia(row[0])
                  )}{' '}
                  {formatNumber(
                    densityKgPerM3 === null || inertiaUnit === null
                      ? unitMoment(row[1])
                      : scaledInertia(row[1])
                  )}{' '}
                  {formatNumber(
                    densityKgPerM3 === null || inertiaUnit === null
                      ? unitMoment(row[2])
                      : scaledInertia(row[2])
                  )}
                  {index === rows.length - 1
                    ? ` ${densityKgPerM3 === null || inertiaUnit === null ? `${unitLabel('length', shown.shown)}⁵` : inertiaUnit}`
                    : null}
                </span>
              ))}
            </span>
            <b>principal axes</b>
            <span
              className="kv-multiline"
              style={{ fontVariantNumeric: 'tabular-nums' }}
            >
              {mass.principalAxes.map((axis, index) => (
                <span key={index} style={{ display: 'block' }}>
                  {`${index + 1} · (${formatNumber(axis.x)}, ${formatNumber(axis.y)}, ${formatNumber(axis.z)})`}
                </span>
              ))}
            </span>
          </div>
        ) : (
          <p role="status" aria-live="polite">
            {currentQuery?.status === 'pending'
              ? 'Measuring mass properties…'
              : currentQuery?.status === 'error'
                ? `Mass measurement failed: ${currentQuery.message}`
                : currentQuery?.status === 'unavailable'
                  ? currentQuery.message
                  : 'Open this section to measure mass properties.'}
          </p>
        )}
        {mass && (densityKgPerM3 === null || inertiaUnit === null) ? (
          // Prose under the grid, not in a value cell, where it was cut off
          // after the third moment.
          <p className="muted">
            Inertia is at unit density. Multiply by material density.
          </p>
        ) : null}
        {/* How it is measured, one tap away: the title already names the
            density. */}
        <MoreText summary="Details">
          From face geometry, not the mesh. Curved trim outlines are sampled.
        </MoreText>
      </CollapsibleSection>
      {shownSelection.kind !== 'unit' && (
        <CollapsibleSection title="Strength and stiffness">
          <MaterialStrength
            bodyId={body.bodyId}
            selection={shownSelection}
            units={shown.shown}
            locked={materialLocked}
            onChange={applyDensitySelection}
          />
        </CollapsibleSection>
      )}
    </>
  );
}

/**
 * A panel section that can be folded away.
 *
 * Everything here used to be laid out flat, so a body's principal inertia had
 * the same claim on the panel as the thing the user had just selected. The
 * sections stay one keystroke away rather than being moved somewhere else —
 * an engineer who wants inertia should not have to go looking for it.
 */
function CollapsibleSection({
  title,
  defaultOpen = false,
  onToggle,
  children
}: {
  title: string;
  defaultOpen?: boolean;
  onToggle?: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <details
      className="panel-section"
      open={defaultOpen}
      onToggle={(event) => onToggle?.(event.currentTarget.open)}
    >
      <summary className="section-title">{title}</summary>
      {children}
    </details>
  );
}

const SURFACE_LABELS: Record<string, string> = {
  plane: 'Planar face',
  cylinder: 'Cylindrical face',
  cone: 'Conical face',
  sphere: 'Spherical face',
  torus: 'Toroidal face',
  bspline: 'B-spline face',
  bezier: 'Bezier face'
};

const RECOGNIZED_FEATURE_LABELS: Record<string, string> = {
  'blind-cylindrical-hole': 'Blind hole',
  counterbore: 'Counterbore',
  countersink: 'Countersink',
  'cylindrical-boss': 'Boss',
  'prismatic-pocket': 'Pocket',
  'conical-taper': 'Taper'
};

const RECOGNIZED_DIMENSION_LABELS: Record<string, string> = {
  diameter: 'diameter',
  depth: 'depth',
  outerDiameter: 'outer diameter',
  innerDiameter: 'inner diameter',
  counterboreDepth: 'counterbore depth',
  totalDepth: 'total depth',
  openingDiameter: 'opening diameter',
  holeDiameter: 'hole diameter',
  angleRadians: 'included angle',
  countersinkDepth: 'countersink depth',
  height: 'height',
  referenceRadius: 'reference radius',
  oppositeRadius: 'end radius',
  length: 'length'
};

function formatRecognitionDimension(
  key: string,
  value: number,
  shown: LengthReadout
): string {
  if (key === 'angleRadians') {
    return `${formatNumber((value * 180) / Math.PI)}°`;
  }
  return `${formatNumber(shown.length(value))} ${unitLabel('length', shown.shown)}`;
}

/**
 * A stored direct-edit length as a reader writes it: rounded, in the
 * document's unit, with its expression when it has one. `String()` printed
 * raw floats with no unit at all.
 */
function formatStoredLength(
  value: ParamValue,
  scope: Record<string, number>,
  readout: LengthReadout
): string {
  const resolved = evalParamValue(value, scope);
  // I03: in the display unit; the expression stays as it is stored.
  const shown =
    resolved === null
      ? '—'
      : `${formatNumber(readout.length(resolved))} ${unitLabel('length', readout.shown)}`;
  return typeof value === 'string' && !Number.isFinite(Number(value))
    ? `${value} = ${shown}`
    : shown;
}

/** A stored angle in radians, shown in degrees as the recognition panel does. */
function formatStoredAngle(
  radians: ParamValue,
  scope: Record<string, number>
): string {
  const resolved = evalParamValue(radians, scope);
  return resolved === null
    ? String(radians)
    : `${formatNumber((resolved * 180) / Math.PI)}°`;
}

/**
 * On-demand recognition of the selected imported STEP face (Phase D of the
 * imported STEP edit plan). Display-only: recognized kind + dimensions, or
 * the typed refusal reason when the proof declines. The through-hole
 * diameter form above stays the sole edit committed through recognition;
 * every other recognized kind renders its dimensions read-only with no
 * commit path.
 */
function ImportedFaceRecognition({
  recognition,
  pending,
  error,
  units
}: {
  recognition?: FaceRecognitionSummary | null;
  pending?: boolean;
  error?: string | null;
  units: UnitSystem;
}) {
  const shown = useLengthReadout(units);
  if (pending) {
    return <p className="muted direct-edit-note">Recognizing feature…</p>;
  }
  if (error) {
    return (
      <p className="muted direct-edit-note">
        Feature recognition is unavailable: {error}
      </p>
    );
  }
  if (!recognition) {
    return null;
  }
  if (recognition.kind === 'recognized') {
    const label =
      (recognition.featureKind !== undefined
        ? RECOGNIZED_FEATURE_LABELS[recognition.featureKind]
        : undefined) ?? 'Recognized feature';
    const dimensions = Object.entries(recognition.dimensions ?? {});
    // Proof families other than the shipped through-hole/blend edits are
    // read-only: the recognizer publishes their shape but no coordinated
    // direct-edit replays them. Say so beside the dimensions, or a measured
    // boss reads as an editable one with its edit button missing.
    const readOnlyNote =
      recognition.featureKind !== undefined &&
      ![
        'blind-cylindrical-hole',
        'counterbore',
        'countersink',
        'fillet-band'
      ].includes(recognition.featureKind)
        ? 'Recognized — read-only: no direct edit replays this family yet.'
        : null;
    return (
      <>
        <div className="kv-grid">
          <b>recognized</b>
          <span>{label}</span>
          {dimensions.map(([key, value]) => (
            <Fragment key={key}>
              <b>{RECOGNIZED_DIMENSION_LABELS[key] ?? key}</b>
              <span>{formatRecognitionDimension(key, value, shown)}</span>
            </Fragment>
          ))}
        </div>
        {readOnlyNote ? (
          // A sentence, so it wraps under the grid; a value cell cut it off.
          <p className="muted direct-edit-note">{readOnlyNote}</p>
        ) : null}
      </>
    );
  }
  return (
    <p className="muted direct-edit-note">
      {recognition.refusalReason !== undefined
        ? `Not a recognized feature (${recognition.refusalReason}): ${recognition.message}`
        : recognition.message}
    </p>
  );
}

/** The worker calls the selected-face panel queries; reading features is optional. */
interface RecognitionWorker {
  recognizeImportedFace: (
    input: RecognizeImportedFaceInput
  ) => Promise<FaceRecognitionSummary>;
  readImportedFeature?: (input: {
    document: ProjectDocument;
    bodyId: BodyId;
    faceHash: number;
    topologyId?: string;
  }) => Promise<ImportedFeatureReading>;
}

function dimensionKey(dimension: { name: string; stage?: number }): string {
  return dimension.stage === undefined
    ? dimension.name
    : `${dimension.name}:${dimension.stage}`;
}

/**
 * The feature Remus's feature model reads at the selected imported face
 * (imported feature editing): its kind, its dimensions, whether the reading
 * is exact, and the edits the kernel can make. One dimension changes per
 * apply; every edit carries the reading shown, which the kernel checks again
 * before it changes anything.
 */
function ImportedFeaturePanel({
  reading,
  pending,
  error,
  scope,
  units,
  onEdit
}: {
  reading: ImportedFeatureReading | null;
  pending: boolean;
  error: string | null;
  scope: Record<string, number>;
  units: UnitSystem;
  onEdit(
    expect: ImportedFeatureExpectation,
    edit: ImportedFeatureEdit,
    featureLabel: string
  ): void;
}) {
  const [entries, setEntries] = useState<Record<string, string>>({});
  if (pending && !reading) {
    return <p className="muted direct-edit-note">Reading the feature…</p>;
  }
  if (error && !reading) {
    return (
      <p className="muted direct-edit-note">
        The feature could not be read: {error}
      </p>
    );
  }
  if (!reading) {
    return null;
  }
  if (reading.kind === 'unavailable') {
    return (
      <p className="muted direct-edit-note">
        No feature reading: {reading.message}
      </p>
    );
  }
  if (reading.featureKind === 'faces') {
    return (
      <div className="imported-feature-panel" aria-label="Feature reading">
        <p className="muted direct-edit-note">No named feature at this face.</p>
        {reading.declines && reading.declines.length > 0 ? (
          <MoreText summary="Why">
            <ul className="imported-feature-declines">
              {reading.declines.map((decline) => (
                <li key={decline.recognizer}>
                  <b>{decline.recognizer}</b>: {decline.reason}
                </li>
              ))}
            </ul>
          </MoreText>
        ) : null}
      </div>
    );
  }
  const label = importedFeatureKindLabel(reading.featureKind);
  const lengthUnit = unitLabel('length', units);
  const entryOf = (dimension: ImportedFeatureDimension) =>
    entries[dimensionKey(dimension)] ?? formatNumber(dimension.value);
  const changed = reading.parameters.filter((dimension) => {
    if (!dimension.editable) return false;
    // The initial text can be rounded. Only user input is an edit.
    const entry = entries[dimensionKey(dimension)];
    if (entry === undefined || entry === formatNumber(dimension.value)) {
      return false;
    }
    const value = evalParamValue(coerceParamValue(entry), scope);
    return (
      value === null ||
      Math.abs(value - dimension.value) >
        Math.max(1e-9, Math.abs(dimension.value) * 1e-9)
    );
  });
  const target = changed.length === 1 ? changed[0] : undefined;
  const targetEntry = target ? entryOf(target) : '';
  const targetValue = target
    ? evalParamValue(coerceParamValue(targetEntry), scope)
    : null;
  const canApply =
    target !== undefined &&
    previewExpression(targetEntry, scope).ok &&
    targetValue !== null &&
    Number.isFinite(targetValue) &&
    targetValue >= 0;
  const quality =
    reading.quality.kind === 'exact'
      ? 'Exact'
      : `Approximate, within ${formatNumber(reading.quality.maxDeviation)} ${lengthUnit}${reading.quality.tier === 'recognized' ? ' (recognized)' : ''}`;
  const readOnly = reading.parameters.filter(
    (dimension) => !dimension.editable
  );

  return (
    <div className="imported-feature-panel" aria-label="Feature reading">
      <div className="selection-summary direct-face-summary">
        <strong>{label}</strong>
        <span className="muted">
          {reading.faceCount === 1 ? '1 face' : `${reading.faceCount} faces`}
          {' · '}
          {quality}
        </span>
      </div>
      {reading.parameters.length > 0 ? (
        <form
          className="feature-form imported-feature-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!canApply || !target) return;
            onEdit(
              reading.expect,
              {
                kind: 'set-parameter',
                parameter: target.name,
                ...(target.stage !== undefined ? { stage: target.stage } : {}),
                value: coerceParamValue(targetEntry)
              },
              label
            );
          }}
        >
          {reading.parameters.map((dimension) =>
            dimension.editable ? (
              <ExprInput
                key={dimensionKey(dimension)}
                label={`${importedFeatureParameterLabel(dimension.name, dimension.stage)} (${lengthUnit})`}
                value={entryOf(dimension)}
                scope={scope}
                onChange={(next) =>
                  setEntries((current) => ({
                    ...current,
                    [dimensionKey(dimension)]: next
                  }))
                }
              />
            ) : null
          )}
          {readOnly.length > 0 ? (
            <div className="kv-grid">
              {readOnly.map((dimension) => (
                <Fragment key={dimensionKey(dimension)}>
                  <b>
                    {importedFeatureParameterLabel(
                      dimension.name,
                      dimension.stage
                    ).toLowerCase()}
                  </b>
                  <span title={dimension.reason}>
                    {formatNumber(dimension.value)} {lengthUnit}
                  </span>
                </Fragment>
              ))}
            </div>
          ) : null}
          {changed.length > 1 ? (
            <p className="muted direct-edit-note">
              Change one dimension at a time.
            </p>
          ) : null}
          {reading.parameters.some((dimension) => dimension.editable) ? (
            <div className="form-actions">
              <button type="submit" className="primary" disabled={!canApply}>
                Apply
              </button>
            </div>
          ) : null}
        </form>
      ) : null}
      {readOnly.some((dimension) => dimension.reason) ? (
        <MoreText summary="Read-only dimensions">
          <ul className="imported-feature-declines">
            {readOnly.map((dimension) =>
              dimension.reason ? (
                <li key={dimensionKey(dimension)}>
                  <b>
                    {importedFeatureParameterLabel(
                      dimension.name,
                      dimension.stage
                    )}
                  </b>
                  : {dimension.reason}
                </li>
              ) : null
            )}
          </ul>
        </MoreText>
      ) : null}
      {reading.deletable ? (
        <button
          type="button"
          className="secondary remove-face-feature"
          onClick={() => onEdit(reading.expect, { kind: 'delete' }, label)}
        >
          <Trash2 size={13} aria-hidden="true" />
          Delete {label.toLowerCase()}
        </button>
      ) : (
        <p className="muted direct-edit-note">
          Can’t delete this {label.toLowerCase()}
          {reading.notDeletableReason ? `: ${reading.notDeletableReason}` : '.'}
        </p>
      )}
    </div>
  );
}

function FaceDirectEdit({
  body,
  selection,
  scope,
  units,
  onResizeThroughHole,
  onRemoveFaceFeature,
  recognition,
  recognitionPending,
  recognitionError,
  recognitionDocument,
  recognitionQuery,
  recognitionCache,
  recognitionWorker,
  onEditImportedFeature,
  featureReading,
  featureReadingCache
}: {
  body: DerivedBodyRepresentation;
  selection: TopologySelection;
  scope: Record<string, number>;
  units: UnitSystem;
  onResizeThroughHole: InspectorCallbacks['onResizeThroughHole'];
  onRemoveFaceFeature: InspectorCallbacks['onRemoveFaceFeature'];
  recognition?: FaceRecognitionSummary | null;
  recognitionPending?: boolean;
  recognitionError?: string | null;
  recognitionDocument?: ProjectDocument | null;
  recognitionQuery?: ImportedFaceRecognitionQuery | null;
  recognitionCache?: Map<string, FaceRecognitionSummary>;
  recognitionWorker?: RecognitionWorker;
  onEditImportedFeature?: InspectorCallbacks['onEditImportedFeature'];
  featureReading?: ImportedFeatureReading | null;
  featureReadingCache?: Map<string, ImportedFeatureReading>;
}) {
  // On-demand per-face recognition (Phase D): the query effect lives here in
  // the lazy Inspector chunk, firing only while this panel shows a selected
  // imported face. An explicit `recognition` prop (tests) renders directly
  // and never queries.
  const hasRecognitionOverride = recognition !== undefined;
  const liveRecognition = useImportedFaceRecognition(
    hasRecognitionOverride ? null : (recognitionWorker ?? null),
    hasRecognitionOverride ? null : (recognitionDocument ?? null),
    hasRecognitionOverride ? null : (recognitionQuery ?? null),
    hasRecognitionOverride ? null : recognitionCache
  );
  const shownRecognition = hasRecognitionOverride
    ? recognition
    : liveRecognition.summary;
  const shownPending = hasRecognitionOverride
    ? (recognitionPending ?? false)
    : liveRecognition.pending;
  const shownError = hasRecognitionOverride
    ? (recognitionError ?? null)
    : liveRecognition.error;
  const hasFeatureOverride = featureReading !== undefined;
  const featureWorker =
    !hasFeatureOverride && recognitionWorker?.readImportedFeature
      ? { readImportedFeature: recognitionWorker.readImportedFeature }
      : null;
  const liveFeature = useImportedFeatureReading(
    featureWorker,
    featureWorker ? (recognitionDocument ?? null) : null,
    featureWorker ? (recognitionQuery ?? null) : null,
    featureWorker ? featureReadingCache : null
  );
  const shownFeature = hasFeatureOverride
    ? featureReading
    : liveFeature.reading;
  // A named feature replaces the legacy face actions, so the panel never
  // offers two ways to remove the same feature.
  const namedFeature =
    onEditImportedFeature &&
    shownFeature?.kind === 'read' &&
    shownFeature.featureKind !== 'faces'
      ? shownFeature
      : null;
  const face = body.topology?.faces.find(
    (candidate) => candidate.hash === selection.hash
  );
  const geometry = face?.geometry;
  const shown = useLengthReadout(units);
  const [diameter, setDiameter] = useState(() =>
    geometry?.diameter === undefined ? '' : formatNumber(geometry.diameter)
  );
  if (!geometry) {
    return (
      <p className="muted">
        Exact surface measurements are unavailable for this face.
      </p>
    );
  }

  const diameterValue = coerceParamValue(diameter);
  const evaluatedDiameter = evalParamValue(diameterValue, scope);
  const diameterPreview = previewExpression(diameter, scope);
  const canResize =
    geometry.featureType === 'through-hole' &&
    geometry.diameter !== undefined &&
    diameterPreview.ok &&
    evaluatedDiameter !== null &&
    evaluatedDiameter > 1e-6 &&
    Math.abs(evaluatedDiameter - geometry.diameter) >
      Math.max(1e-6, geometry.diameter * 1e-6);
  const canRemove =
    geometry.featureType !== 'blend' ||
    (face ? canRemoveImportedBlendFace(body, face) : false);
  const editNotice = face ? importedBlendEditNotice(body, face) : null;
  const surfaceLabel =
    geometry.featureType === 'blend'
      ? 'Imported blend'
      : geometry.featureType === 'through-hole'
        ? 'Through hole'
        : (ownEntry(SURFACE_LABELS, geometry.surfaceType) ??
          `${geometry.surfaceType} face`);

  return (
    <section
      className="direct-face-editor"
      aria-label="Selected face properties"
    >
      <h3 className="section-title">Selected feature</h3>
      <div className="selection-summary direct-face-summary">
        <strong>{surfaceLabel}</strong>
        <span className="mono">
          {faceLabel(body, selection.hash, selection.topologyId)}
        </span>
      </div>
      <div className="kv-grid">
        <b>surface</b>
        <span>{geometry.surfaceType}</span>
        <b>area</b>
        <span>
          {formatMeasuredQuantity(shown.power(geometry.area, 2))}{' '}
          {unitLabel('area', shown.shown)}
        </span>
        {geometry.axialLength !== undefined && (
          <>
            <b>length</b>
            <span>
              {formatNumber(shown.length(geometry.axialLength))}{' '}
              {unitLabel('length', shown.shown)}
            </span>
          </>
        )}
        {geometry.featureType === 'blend' &&
          geometry.blendRadius !== undefined && (
            <>
              <b>fillet radius</b>
              <span>
                R {formatNumber(shown.length(geometry.blendRadius))}{' '}
                {unitLabel('length', shown.shown)}
              </span>
            </>
          )}
      </div>

      {onEditImportedFeature ? (
        <ImportedFeaturePanel
          reading={shownFeature}
          pending={hasFeatureOverride ? false : liveFeature.pending}
          error={hasFeatureOverride ? null : liveFeature.error}
          scope={scope}
          units={units}
          onEdit={(expect, edit, label) =>
            onEditImportedFeature(selection, expect, edit, label)
          }
        />
      ) : null}

      {!namedFeature &&
        geometry.featureType === 'through-hole' &&
        geometry.diameter !== undefined && (
          <form
            className="feature-form direct-diameter-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (canResize) {
                onResizeThroughHole(selection, geometry, diameterValue);
              }
            }}
          >
            <ExprInput
              label={`Diameter (${unitLabel('length', units)})`}
              value={diameter}
              scope={scope}
              onChange={setDiameter}
            />
            <div className="form-actions">
              <button type="submit" className="primary" disabled={!canResize}>
                Apply diameter
              </button>
            </div>
          </form>
        )}

      {canRemove && !namedFeature && (
        <button
          type="button"
          className="secondary remove-face-feature"
          onClick={() => onRemoveFaceFeature(selection, geometry)}
        >
          <Trash2 size={13} aria-hidden="true" />
          Remove selected feature
        </button>
      )}
      {namedFeature ? null : (
        <ImportedFaceRecognition
          recognition={shownRecognition}
          pending={shownPending}
          error={shownError}
          units={units}
        />
      )}
      <p className="muted direct-edit-note">
        {editNotice ??
          'Imported STEP has faces, not history. Only edits the kernel validates apply.'}
      </p>
      {editNotice ? null : (
        <MoreText>
          OpenZCAD applies only edits the exact kernel can validate. Face
          combinations it can’t handle stay unchanged.
        </MoreText>
      )}
    </section>
  );
}

/**
 * The distance a face set offset moves its faces, editable from its History
 * card: reopening the step is how its value is changed after the commit.
 * Apply stays off until the entry changes to a non-zero distance.
 */
function DirectEditOffsetForm({
  offset,
  scope,
  units,
  disabled,
  onApply
}: {
  offset: ParamValue;
  scope: Record<string, number>;
  units: UnitSystem;
  disabled: boolean;
  onApply(offset: ParamValue): void;
}) {
  const [text, setText] = useState(() => paramValueText(offset));
  const value = coerceParamValue(text);
  const preview = previewExpression(text, scope);
  const evaluated = evalParamValue(value, scope);
  const canApply =
    !disabled &&
    preview.ok &&
    evaluated !== null &&
    Math.abs(evaluated) > 1e-9 &&
    text.trim() !== paramValueText(offset);
  return (
    <form
      className="feature-form direct-diameter-form"
      aria-label="Offset faces"
      onSubmit={(event) => {
        event.preventDefault();
        if (canApply) onApply(value);
      }}
    >
      <ExprInput
        label={`Offset (${unitLabel('length', units)})`}
        value={text}
        scope={scope}
        onChange={setText}
      />
      <div className="form-actions">
        <button type="submit" className="primary" disabled={!canApply}>
          Apply offset
        </button>
      </div>
    </form>
  );
}

/**
 * Contextual properties panel. Renders the active tool's creation form or the
 * selected feature's edit form (plus edge/face context); the parent hides it
 * entirely when idle.
 */
export function Inspector(props: InspectorProps) {
  const {
    tool,
    selectedFeature,
    selectedSketch,
    selectedSketchObject,
    selectedBody,
    selectedTopology,
    selectedEdges,
    scope,
    bodies,
    units,
    commandSession,
    featureSelectionSource
  } = props;
  /**
   * Hand an edit panel the keyboard without handing it a field.
   *
   * Create dialogs are left alone: a child field autofocuses there, and moving
   * focus to the section afterwards would take it straight back off again.
   */
  const panelRef = useRef<HTMLElement | null>(null);
  // I03: read-only lengths in the display unit (before any early return).
  const readout = useLengthReadout(units);
  // #2422: `units` is the project's, which a feature's values are in. A
  // body, face or edge is read in the stored unit of the document its
  // geometry is from: a saved version previewed in place of the project
  // keeps its own, also while a feature of the project is selected.
  const geometryUnits = props.massPropertiesDocument?.units ?? units;
  // A later edge modifier can carry the imported band through untouched.
  // App only sends a recognition query for the verified STEP pick.
  const importedFace =
    selectedTopology?.kind === 'face' &&
    selectedBody &&
    (selectedBody.source === 'imported-step' ||
      (props.recognitionQuery?.bodyId === selectedBody.bodyId &&
        props.recognitionQuery.bodyId === selectedTopology.bodyId &&
        props.recognitionQuery.faceHash === selectedTopology.hash &&
        props.recognitionQuery.topologyId === selectedTopology.topologyId));
  const importedFaceEditor = importedFace ? (
    <FaceDirectEdit
      key={`${selectedBody.bodyId}:${selectedTopology.hash ?? selectedTopology.topologyId}`}
      body={selectedBody}
      selection={selectedTopology}
      scope={scope}
      units={geometryUnits}
      onResizeThroughHole={props.onResizeThroughHole}
      onRemoveFaceFeature={props.onRemoveFaceFeature}
      recognition={props.recognition}
      recognitionPending={props.recognitionPending}
      recognitionError={props.recognitionError}
      recognitionDocument={props.recognitionDocument}
      recognitionQuery={props.recognitionQuery}
      recognitionCache={props.recognitionCache}
      recognitionWorker={props.recognitionWorker}
      onEditImportedFeature={props.onEditImportedFeature}
      featureReading={props.featureReading}
      featureReadingCache={props.featureReadingCache}
    />
  ) : null;
  const editPanelKey =
    tool === null
      ? (selectedFeature?.featureId ??
        selectedBody?.bodyId ??
        (selectedTopology ? 'topology' : null))
      : null;
  useEffect(() => {
    if (editPanelKey === null) {
      return;
    }
    const panel = panelRef.current;
    // Never pull focus out of something the user is already using — a viewport
    // pick can re-render this panel while a field is being typed into.
    if (panel && !panel.contains(document.activeElement)) {
      panel.focus({ preventScroll: true });
    }
  }, [editPanelKey, featureSelectionSource]);

  let eyebrow = '';
  let title = '';
  let step: { index: number; count: number } | null = null;
  let body: ReactNode = null;
  let objectReadout = false;
  /**
   * The panel's destructive action, when it has one.
   *
   * It used to sit at the foot of every edit panel as a permanent full-width
   * red button — the most prominent control in the panel was the one that
   * throws the feature away. It lives in the header menu now; the command
   * history makes it recoverable, which is what earns it a quiet place.
   */
  let deleteAction: { label: string; run: () => void } | null = null;

  if (tool) {
    eyebrow = CARD_EYEBROWS.create;
    title = TOOL_META[tool].label;
  } else if (selectedFeature) {
    const selectionLabel =
      selectedTopology?.kind === 'edge'
        ? edgeLabel(
            selectedBody ?? undefined,
            selectedTopology.hash,
            selectedTopology.topologyId
          )
        : selectedTopology?.kind === 'face'
          ? faceLabel(
              selectedBody ?? undefined,
              selectedTopology.hash,
              selectedTopology.topologyId
            )
          : selectedBody?.name;
    const heading = inspectorHeadingForFeature({
      featureName: selectedFeature.name,
      featureKindLabel: featureKindLabel(selectedFeature.data),
      directEdit: selectedFeature.featureKind === 'direct-edit',
      ...(selectionLabel ? { selectionLabel } : {}),
      ...(selectedBody ? { selectionBodyName: selectedBody.name } : {}),
      featureSelectionSource,
      commandSession
    });
    objectReadout = heading.demoted;
    eyebrow = heading.eyebrow;
    title = heading.title;
    // Where the step stands in History, so a card opened from a row still
    // says which row it is once the user looks back at the model.
    const featureOrder = props.document?.featureOrder ?? [];
    const stepIndex = featureOrder.indexOf(selectedFeature.featureId);
    if (!objectReadout && stepIndex >= 0) {
      step = { index: stepIndex + 1, count: featureOrder.length };
    }
    const editKey = `edit-${selectedFeature.id}-${props.documentVersion ?? 0}`;
    const data = selectedFeature.data;
    let form: ReactNode = null;
    let editableFormOpen = false;

    if (data.featureKind === 'primitive') {
      editableFormOpen = true;
      const placement = primitivePlacement(props.document, selectedFeature);
      form = (
        <PrimitiveForm
          key={editKey}
          kind={data.primitiveKind}
          scope={scope}
          documentUnits={units}
          initialName={selectedFeature.name}
          initialDimensions={data.dimensions}
          initialPosition={placement.position}
          submitLabel="Apply"
          onSubmit={(name, dimensions, position) =>
            props.onApplyPrimitive(
              selectedFeature,
              name,
              applyPrimitiveCommand(
                props.document,
                selectedFeature,
                name,
                dimensions,
                position
              )
            )
          }
          onCancel={props.onCancel}
        />
      );
    } else if (
      data.featureKind === 'sketch' &&
      selectedSketch &&
      selectedSketchObject &&
      selectedSketchObject.objectKind === 'text'
    ) {
      // Text sketches get their own form: the closed-shape form below would
      // present them as a rectangle, and applying it would replace the text.
      editableFormOpen = isValidTextSketchObject(selectedSketchObject);
      form = editableFormOpen ? (
        <>
          <TextSketchForm
            key={editKey}
            scope={scope}
            units={units}
            initial={{
              name: selectedFeature.name,
              object: selectedSketchObject
            }}
            onSubmit={(value) =>
              props.onApplyTextSketch(selectedFeature, value)
            }
            onCancel={props.onCancel}
            onEditInViewport={() =>
              props.onEditSketchInViewport(selectedFeature)
            }
          />
          <SketchAttachmentSummary
            sketch={selectedSketch}
            onConvert={props.onConvertSketchToFixedPlane}
          />
        </>
      ) : (
        <p className="form-error" role="alert">
          This text sketch is malformed and cannot be edited safely.
        </p>
      );
    } else if (
      data.featureKind === 'sketch' &&
      selectedSketch &&
      selectedSketch.planeRef.type === 'canonical' &&
      !editsAsOneClosedShape(selectedSketch, selectedSketchObject)
    ) {
      // The closed-shape form edits one object: on a sketch of lines (a
      // rectangle or polygon drawn as held sides), or of several shapes,
      // Apply would replace its first object and orphan the rest.
      form = <SketchGeometrySummary sketch={selectedSketch} />;
    } else if (
      data.featureKind === 'sketch' &&
      selectedSketch &&
      selectedSketchObject &&
      selectedSketch.planeRef.type === 'canonical'
    ) {
      editableFormOpen = true;
      form = (
        <SketchForm
          key={editKey}
          scope={scope}
          units={units}
          initial={{
            name: selectedFeature.name,
            plane: selectedSketch.planeRef.plane,
            offset: selectedSketch.planeRef.offset,
            object: selectedSketchObject
          }}
          submitLabel="Apply"
          onSubmit={(value) => props.onApplySketch(selectedFeature, value)}
          onCancel={props.onCancel}
        />
      );
    } else if (
      data.featureKind === 'sketch' &&
      selectedSketch &&
      selectedSketch.planeRef.type !== 'canonical'
    ) {
      form = (
        <SketchAttachmentSummary
          sketch={selectedSketch}
          onConvert={props.onConvertSketchToFixedPlane}
        />
      );
    } else if (data.featureKind === 'transform') {
      editableFormOpen = true;
      form = (
        <TransformForm
          key={editKey}
          scope={scope}
          bodies={bodies}
          units={units}
          initial={{
            name: selectedFeature.name,
            targetBodyId: data.targetBodyId,
            translation: data.transform.translation,
            rotationDeg: data.transform.rotationDeg,
            ...(data.transform.scale !== undefined
              ? { scale: data.transform.scale }
              : {}),
            ...(data.transform.pivot !== undefined
              ? { pivot: data.transform.pivot }
              : {}),
            ...(data.copy ? { copy: true } : {}),
            ...(transformStampBodyIds(data).length
              ? { stamps: transformStampBodyIds(data).length + 1 }
              : {}),
            ...(data.axisRotation ? { axisRotation: data.axisRotation } : {})
          }}
          datumAxes={datumAxisChoices(
            props.document,
            selectedFeature.featureId
          )}
          submitLabel="Apply"
          onSubmit={(value) => props.onApplyTransform(selectedFeature, value)}
          onCancel={props.onCancel}
        />
      );
    } else if (data.featureKind === 'direct-edit') {
      form = (
        <div className="kv-grid">
          <b>operation</b>
          <span>
            {data.operation.kind === 'resize-through-hole'
              ? 'resize through hole'
              : data.operation.kind === 'resize-imported-blind-hole'
                ? 'parameterize imported blind hole'
                : data.operation.kind === 'resize-imported-counterbore'
                  ? 'parameterize imported counterbore'
                  : data.operation.kind === 'resize-imported-countersink'
                    ? 'parameterize imported countersink'
                    : data.operation.kind === 'set-face-distance'
                      ? 'set face distance'
                      : data.operation.kind === 'resize-cylindrical-face'
                        ? 'resize cylinder radius'
                        : data.operation.kind === 'resize-blend'
                          ? 'resize imported blend'
                          : data.operation.kind === 'offset-face'
                            ? 'offset face'
                            : data.operation.kind === 'offset-faces'
                              ? 'offset faces'
                              : data.operation.kind === 'edit-feature'
                                ? data.operation.edit.kind === 'delete'
                                  ? 'delete imported feature'
                                  : 'edit imported feature'
                                : 'remove face feature'}
          </span>
          {data.operation.kind !== 'offset-faces' && (
            <>
              <b>source face</b>
              <span>
                {props.selectedBody
                  ? faceLabel(props.selectedBody, data.operation.faceHash)
                  : `face ${String(data.operation.faceHash).slice(-6)}`}
              </span>
            </>
          )}
          {data.operation.kind === 'set-face-distance' && (
            <>
              <b>opposite face</b>
              <span>
                {props.selectedBody
                  ? faceLabel(
                      props.selectedBody,
                      data.operation.oppositeFaceHash
                    )
                  : `face ${String(data.operation.oppositeFaceHash).slice(-6)}`}
              </span>
              <b>distance</b>
              <span>
                {formatStoredLength(data.operation.distance, scope, readout)}
              </span>
              <b>move mode</b>
              <span>{data.operation.moveMode.replaceAll('-', ' ')}</span>
            </>
          )}
          {data.operation.kind === 'resize-through-hole' && (
            <>
              <b>diameter</b>
              <span>
                {formatStoredLength(data.operation.diameter, scope, readout)}
              </span>
            </>
          )}
          {data.operation.kind === 'resize-imported-blind-hole' && (
            <>
              <b>diameter</b>
              <span>
                {formatStoredLength(data.operation.diameter, scope, readout)}
              </span>
              <b>depth</b>
              <span>
                {formatStoredLength(data.operation.depth, scope, readout)}
              </span>
            </>
          )}
          {data.operation.kind === 'resize-imported-counterbore' && (
            <>
              <b>bore diameter</b>
              <span>
                {formatStoredLength(
                  data.operation.boreDiameter,
                  scope,
                  readout
                )}
              </span>
              <b>counterbore diameter</b>
              <span>
                {formatStoredLength(
                  data.operation.counterboreDiameter,
                  scope,
                  readout
                )}
              </span>
              <b>counterbore depth</b>
              <span>
                {formatStoredLength(
                  data.operation.counterboreDepth,
                  scope,
                  readout
                )}
              </span>
            </>
          )}
          {data.operation.kind === 'resize-imported-countersink' && (
            <>
              <b>bore diameter</b>
              <span>
                {formatStoredLength(
                  data.operation.boreDiameter,
                  scope,
                  readout
                )}
              </span>
              <b>sink diameter</b>
              <span>
                {formatStoredLength(
                  data.operation.sinkDiameter,
                  scope,
                  readout
                )}
              </span>
              <b>included angle</b>
              <span>
                {formatStoredAngle(data.operation.angleRadians, scope)}
              </span>
            </>
          )}
          {data.operation.kind === 'resize-cylindrical-face' && (
            <>
              <b>radius</b>
              <span>
                {formatStoredLength(data.operation.radius, scope, readout)}
              </span>
            </>
          )}
          {data.operation.kind === 'resize-blend' && (
            <>
              <b>radius</b>
              <span>
                {formatStoredLength(data.operation.newRadius, scope, readout)}
              </span>
            </>
          )}
          {data.operation.kind === 'offset-faces' && (
            <>
              <b>faces</b>
              <span>{data.operation.additionalFaces.length + 1}</span>
              {/* Numbered in stored order, each named by its recorded
                  normal: the place and name a refused step reports (#2377).
                  The body may no longer hold these faces, so their names
                  never depend on resolving them. */}
              {[
                data.operation.sourceNormal,
                ...data.operation.additionalFaces.map(
                  (snapshot) => snapshot.sourceNormal
                )
              ].map((normal, index) => (
                <Fragment key={index}>
                  <b>face {index + 1}</b>
                  <span>{planarFaceLabelFromNormal(normal)}</span>
                </Fragment>
              ))}
            </>
          )}
        </div>
      );
      if (data.operation.kind === 'offset-faces') {
        const onApply = props.onApplyDirectEditOffset;
        const feature = selectedFeature;
        form = (
          <>
            {form}
            <DirectEditOffsetForm
              key={`offset-${feature.id}-${props.documentVersion ?? 0}`}
              offset={data.operation.offset}
              scope={scope}
              units={units}
              disabled={!onApply}
              onApply={(offset) => onApply?.(feature, offset)}
            />
          </>
        );
      }
    } else if (data.featureKind === 'imported-mesh') {
      form = (
        <div className="kv-grid">
          <b>source</b>
          <span>{data.sourceName}</span>
          <b>triangles</b>
          <span>{data.triangleCount}</span>
        </div>
      );
    } else if (data.featureKind === 'imported-step') {
      const declaredCount = selectedBody?.importedStepDeclaredSolidCount ?? 0;
      const included = (index: number) =>
        data.solidIndices === undefined || data.solidIndices.includes(index);
      const includedCount = Array.from(
        { length: declaredCount },
        (_, index) => index
      ).filter(included).length;
      form = (
        <>
          <div className="kv-grid">
            <b>source</b>
            <span>{data.sourceName}</span>
            <b>mode</b>
            <span>editable exact B-rep</span>
          </div>
          {declaredCount > 1 && (
            <fieldset className="import-solid-selection">
              <legend>Imported solids</legend>
              {Array.from({ length: declaredCount }, (_, index) => (
                <label key={index}>
                  <input
                    type="checkbox"
                    checked={included(index)}
                    // The last included solid cannot be removed: an import
                    // of nothing is a build failure, not a lighter body.
                    disabled={included(index) && includedCount === 1}
                    onChange={() =>
                      props.onToggleImportedSolid(
                        selectedFeature.featureId,
                        index
                      )
                    }
                  />
                  <span>Solid {index + 1}</span>
                </label>
              ))}
            </fieldset>
          )}
        </>
      );
    }

    // U09 phase 7: a feature an in-place command made is edited by that
    // command, on the model, never by a form here; the panel keeps its
    // readout. Its Edit button re-arms the command if it was not armed.
    // An extrude too: History re-arms the in-place Extrude on it.
    const inPlaceTool =
      inPlaceToolForFeature(data) ??
      (data.featureKind === 'extrude' ? ('extrude' as const) : null);
    if (inPlaceTool) {
      form = null;
      editableFormOpen = false;
    }
    const measureLastApplied = !objectReadout && editableFormOpen;
    // The viewport may already show a valid uncommitted preview. These
    // readouts promise last-applied values, including on-demand mass queries,
    // so take both the representation and its document from the committed one.
    const statsDocument =
      measureLastApplied && props.document
        ? props.document
        : props.massPropertiesDocument;
    const statsBody =
      measureLastApplied && props.document && selectedBody
        ? (ownEntry(
            props.document.derived.bodyRepresentations,
            selectedBody.bodyId
          ) ?? null)
        : selectedBody;
    const statsUnits = statsDocument?.units ?? units;
    // A split's other half, and (M11) every further piece it cut.
    const splitPieces = splitOtherBodyIds(data).flatMap((pieceBodyId) => {
      const piece =
        statsDocument?.derived.bodyRepresentations[pieceBodyId] ??
        props.bodyRepresentations?.[pieceBodyId];
      return piece ? [piece] : [];
    });
    const splitHalf = splitPieces[0];
    const featurePanel = (
      <>
        {selectedTopology?.kind === 'edge' && (
          <>
            <h3 className="section-title">
              {selectedEdges.length > 1
                ? `${selectedEdges.length} selected edges`
                : 'Selected edge'}
            </h3>
            <div className="tool-grid">
              {(['fillet', 'chamfer'] as const).map((edgeTool) => (
                <button
                  key={edgeTool}
                  type="button"
                  className="tool-button"
                  onClick={() => props.onLaunchTool(edgeTool)}
                >
                  {TOOL_META[edgeTool].icon}
                  {TOOL_META[edgeTool].label}
                </button>
              ))}
            </div>
          </>
        )}
        {data.featureKind === 'sketch' &&
          selectedSketch &&
          selectedSketchObject?.objectKind !== 'text' && (
            <button
              type="button"
              className="secondary feature-edit-launch"
              onClick={() => props.onEditSketchInViewport(selectedFeature)}
            >
              Edit sketch in viewport
            </button>
          )}
        {/* Selecting a modeling feature opens its form directly (F19), so
            this only shows when that was refused — exact geometry still
            loading, say — and is the way to retry once it is ready. */}
        {inPlaceTool
          ? props.onEditModelingFeature && (
              <button
                type="button"
                className="secondary feature-edit-launch"
                onClick={() => props.onEditModelingFeature?.(selectedFeature)}
              >
                Edit {TOOL_META[inPlaceTool].label.toLowerCase()}
              </button>
            )
          : (data.featureKind === 'datum-plane' ||
              data.featureKind === 'datum-axis') &&
            props.onEditModelingFeature && (
              <button
                type="button"
                className="secondary feature-edit-launch"
                onClick={() => props.onEditModelingFeature?.(selectedFeature)}
              >
                Edit {TOOL_META[data.featureKind].label.toLowerCase()}
              </button>
            )}
        {data.featureKind === 'sheet-metal' && props.onOpenFlatPattern && (
          <button
            type="button"
            className="secondary feature-edit-launch"
            onClick={() => props.onOpenFlatPattern?.(selectedFeature.featureId)}
          >
            Flat pattern…
          </button>
        )}
        {form}
        {importedFaceEditor}
        {statsBody && (
          <>
            {splitHalf && <h3 className="section-title">{statsBody.name}</h3>}
            <BodyStats
              body={statsBody}
              units={statsUnits}
              document={statsDocument}
              worker={props.massPropertiesWorker}
              onSetMaterial={props.onSetBodyMaterial}
              materialDisabledReason={props.materialDisabledReason}
              lastApplied={measureLastApplied}
            />
          </>
        )}
        {/* A split leaves two halves, and its row is where both are read. */}
        {statsBody &&
          splitPieces.map((piece) => (
            <Fragment key={piece.bodyId}>
              <h3 className="section-title">{piece.name}</h3>
              <BodyStats
                body={piece}
                units={statsUnits}
                document={statsDocument}
                worker={props.massPropertiesWorker}
                onSetMaterial={props.onSetBodyMaterial}
                materialDisabledReason={props.materialDisabledReason}
                lastApplied={measureLastApplied}
              />
            </Fragment>
          ))}
        {selectedTopology?.kind !== 'body' && selectedTopology && (
          <div className="topology-selection">
            <b>{selectedTopology.kind}</b>
            <span className="mono">
              {selectedTopology.kind === 'edge'
                ? edgeLabel(
                    selectedBody ?? undefined,
                    selectedTopology.hash,
                    selectedTopology.topologyId
                  )
                : faceLabel(
                    selectedBody ?? undefined,
                    selectedTopology.hash,
                    selectedTopology.topologyId
                  )}
            </span>
            <TopologyMeasurements
              body={selectedBody ?? undefined}
              selection={selectedTopology}
              units={geometryUnits}
            />
          </div>
        )}
      </>
    );
    body = objectReadout ? (
      <>
        {selectedTopology && selectedTopology.kind !== 'body' ? (
          // The heading names the face or edge; this is what it measures.
          <TopologyMeasurements
            body={selectedBody ?? undefined}
            selection={selectedTopology}
            units={geometryUnits}
          />
        ) : null}
        {/* Opened by the rail's Edit face: the imported face's own
            edits are what was asked for, not just its provenance. */}
        {props.directPickDetails && !commandSession && importedFaceEditor}
        {statsBody && (
          <BodyStats
            body={statsBody}
            units={statsUnits}
            document={statsDocument}
            worker={props.massPropertiesWorker}
            onSetMaterial={props.onSetBodyMaterial}
            materialDisabledReason={props.materialDisabledReason}
            lastApplied={measureLastApplied}
          />
        )}
        <div className="object-definition-row">
          <span>
            <b>Defined by</b> {selectedFeature.name}
          </span>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              if (props.onValidateSelection?.() !== false)
                props.onPinFeature(selectedFeature);
            }}
          >
            Edit
          </button>
        </div>
      </>
    ) : (
      featurePanel
    );
    if (!objectReadout) {
      deleteAction = {
        label:
          selectedFeature.data.featureKind === 'imported-step'
            ? 'Delete imported body'
            : 'Delete feature',
        run: () => {
          if (props.onValidateSelection?.() !== false)
            props.onDeleteFeature(selectedFeature);
        }
      };
    }
  }

  let directPick = objectReadout;
  if (!body && selectedTopology && selectedBody) {
    directPick = true;
    eyebrow = selectedBody.name;
    title =
      selectedTopology.kind === 'face'
        ? faceLabel(
            selectedBody,
            selectedTopology.hash,
            selectedTopology.topologyId
          )
        : selectedTopology.kind === 'edge'
          ? edgeLabel(
              selectedBody,
              selectedTopology.hash,
              selectedTopology.topologyId
            )
          : 'Body';
    // Information, not an error: the geometry is inspectable here, and its
    // shape belongs to whichever history feature made it.
    const selectionNoun =
      selectedTopology.kind === 'face'
        ? 'face'
        : selectedTopology.kind === 'edge'
          ? 'edge'
          : 'body';
    body = (
      <>
        <p>
          {selectedTopology.kind === 'face'
            ? 'Drag a face handle, or edit its feature in History.'
            : `To change this ${selectionNoun}, edit its feature in History.`}
        </p>
        {!commandSession && importedFaceEditor}
        <BodyStats
          body={selectedBody}
          units={geometryUnits}
          document={props.massPropertiesDocument}
          worker={props.massPropertiesWorker}
          onSetMaterial={props.onSetBodyMaterial}
          materialDisabledReason={props.materialDisabledReason}
        />
      </>
    );
  }
  if (!body || (directPick && !tool && !props.directPickDetails)) {
    return null;
  }

  return (
    <section
      className={`inspector${objectReadout ? ' object-readout' : ''}${step ? ' edit-card' : ''}`}
      aria-label="Feature inspector"
      onSubmitCapture={(event) => {
        if (!tool && props.onValidateSelection?.() === false) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      ref={panelRef}
      // An edit panel no longer holds the keyboard through a focused field, so
      // it holds it here instead. A section is not an input, so the workspace
      // still counts this as "not typing" and B/M/W keep working — but Escape
      // now reaches the panel that the status bar says it closes, and one Tab
      // still steps into the first field.
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          props.onCancel();
        }
      }}
    >
      <CardHeader
        title={title}
        eyebrow={
          step ? (
            <>
              {eyebrow}
              <span className="panel-eyebrow-step">
                {' '}
                · Step {step.index} of {step.count}
              </span>
            </>
          ) : (
            eyebrow
          )
        }
        actions={
          deleteAction ? (
            <PanelOverflow>
              <button
                type="button"
                className="panel-overflow-item danger"
                title={`${deleteAction.label} (Del)`}
                onClick={deleteAction.run}
              >
                <Trash2 size={13} aria-hidden="true" />
                {deleteAction.label}
              </button>
            </PanelOverflow>
          ) : null
        }
        closeTitle="Close"
        closeLabel="Close panel"
        onClose={props.onClose ?? props.onCancel}
      />
      {/*
        A create dialog is here because a tool was invoked, so it may take the
        keyboard; an edit panel is here because something was selected, and
        must not — the workspace's single-letter shortcuts belong to the user
        until they ask for a field.
      */}
      <FieldAutoFocusProvider allowed={tool !== null}>
        <div className="panel-body">
          {props.commitError && (
            // A refused exact rebuild leaves this panel open and otherwise
            // unchanged, so without the reason here the click reads as having
            // done nothing at all. Rendered in full: the status bar clips it.
            <p className="field-error inspector-commit-error" role="alert">
              {props.commitError}
            </p>
          )}
          {body}
        </div>
      </FieldAutoFocusProvider>
    </section>
  );
}
