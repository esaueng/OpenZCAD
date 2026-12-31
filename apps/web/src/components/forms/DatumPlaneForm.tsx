import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Trash2 } from 'lucide-react';
import type { AnyCommand, CommandManager } from '@openzcad/command-system';
import { ownEntry } from '@openzcad/shared';
import type {
  BodyId,
  EdgeVertexPointSource,
  FacePlaneSource,
  FeatureId,
  FeatureNode,
  ProjectDocument,
  UnitSystem
} from '@openzcad/shared';
import { affectedFeatureTargets } from '../../lib/affectedFeatureTargets';
import { CARD_EYEBROWS } from '../../lib/cardEyebrows';
import { commandOutcomeMessage } from '../../lib/commandOutcome';
import type { EditCardSession } from '../../lib/editCardLifecycle';
import { faceSketchAttachment } from '../../lib/faceSketchAttachment';
import type { useValidatedFeatureCommit } from '../../hooks/useValidatedFeatureCommit';
import { CardHeader } from '../CardHeader';
import { PanelOverflow } from '../PanelOverflow';
import { ExprInput } from '../ExprInput';
import { lengthFieldLabel } from '../../lib/displayUnits';
import { evalParamValue } from '../../lib/model';
import {
  buildDatumPlaneDefinition,
  datumFormStateFromFeature,
  datumPlaneCommand,
  datumFormValidation,
  datumSourceKey,
  datumSourceOptions,
  datumVertexFromEdgePick,
  datumVertexKey,
  datumVertexOption,
  datumPointOptions,
  faceSourceOption,
  newDatumPlaneFormState,
  nextDatumPlaneName,
  ownSourceOption,
  requireResolvedDatums,
  type DatumPlaneFormState,
  type DatumPlaneSubmission,
  type DatumPointDraft,
  type DatumPointOption,
  type DatumSourceOption
} from '../../lib/datumPlanes';
import type {
  ExactPreflightResult,
  ExactPreflightState
} from '../../lib/modelingOperations';

export interface DatumPlaneFormProps {
  initial: DatumPlaneFormState;
  /** Principal planes, earlier datums and any offered face, in that order. */
  sources: readonly DatumSourceOption[];
  scope: Record<string, number>;
  /** The document's units: the offset is a length and may carry a suffix. */
  units?: UnitSystem;
  /** The card reopens an existing datum; its button reads Apply. */
  editing?: boolean;
  /**
   * A face source to offer from the current viewport pick, or why the pick
   * cannot be one (not planar, no lineage). Null with no face picked.
   */
  pickedFace?: { option: DatumSourceOption } | { reason: string } | null;
  /**
   * A vertex to offer from the current viewport edge pick (the end nearer
   * the click), or why the pick cannot be one. Null with no edge picked.
   */
  pickedVertex?: { option: DatumPointOption } | { reason: string } | null;
  /** Vertices to offer from the start: those an edited datum already uses. */
  vertexOptions?: readonly DatumPointOption[];
  unsupportedReason?: string;
  onPreflight(submission: DatumPlaneSubmission): Promise<ExactPreflightResult>;
  onSubmit(submission: DatumPlaneSubmission): void;
  onCancel(): void;
  /**
   * Any change to the draft, so a commit already under way for the values
   * checked before it can be withdrawn rather than land over the edit.
   */
  onDraftChange?(): void;
  /**
   * Where the form registers its handler for the viewport handle: a drag adds
   * its distance to a plain-number Offset; an expression is left alone.
   */
  offsetDragRef?: { current: ((delta: number) => void) | null };
  /**
   * How far the draft moves the opened datum, in its stored offset, while
   * only its distance changed (a plain number), so the viewport can show the
   * plane where Done would put it; null once the draft changes anything
   * else. Measured from the opened offset as evaluated, so it holds for a
   * datum committed as an expression too.
   */
  onOffsetDraft?(change: number | null): void;
  /**
   * Where the form registers exact entry for the viewport handle: the pin's
   * value chip and exact-entry key focus the Offset field. False when the
   * field is not shown (a midplane).
   */
  offsetEntryRef?: { current: (() => boolean) | null };
  /**
   * Whether the draft can take a handle drag: an Offset plane whose Offset
   * is a plain number. A Midplane or an expression withdraws the handle.
   */
  onOffsetDragAvailable?(available: boolean): void;
}

/**
 * How far a plain-number draft Offset moves the opened datum (draft minus
 * the opened offset, evaluated), when the draft is that datum with only its
 * distance changed; else null.
 */
export function datumDraftOffset(
  initial: DatumPlaneFormState,
  state: DatumPlaneFormState,
  scope: Record<string, number>,
  units?: UnitSystem
): number | null {
  const text = state.offset.trim();
  const offset = text === '' ? NaN : Number(text);
  const opened = evalParamValue(initial.offset, scope, units);
  const sameShape =
    state.mode === 'offset' &&
    initial.mode === 'offset' &&
    state.reverseNormal === initial.reverseNormal &&
    JSON.stringify(state.sourceA) === JSON.stringify(initial.sourceA);
  return sameShape && Number.isFinite(offset) && opened !== null
    ? offset - opened
    : null;
}

/**
 * The Plane card (R01): an Offset Plane from one source or a Midplane between
 * two parallel ones, with Flip normal. Nothing reaches the document until
 * Done, and Done first proves the exact build resolves the plane.
 */
export function DatumPlaneForm({
  initial,
  sources,
  scope,
  units,
  editing = false,
  pickedFace = null,
  pickedVertex = null,
  vertexOptions = [],
  unsupportedReason,
  onPreflight,
  onSubmit,
  onCancel,
  onDraftChange,
  offsetDragRef,
  onOffsetDraft,
  offsetEntryRef,
  onOffsetDragAvailable
}: DatumPlaneFormProps) {
  const [state, setState] = useState(initial);
  const draftOffset = datumDraftOffset(initial, state, scope, units);
  const onOffsetDraftRef = useRef(onOffsetDraft);
  onOffsetDraftRef.current = onOffsetDraft;
  useEffect(() => {
    onOffsetDraftRef.current?.(draftOffset);
  }, [draftOffset]);
  useEffect(() => () => onOffsetDraftRef.current?.(null), []);
  const offsetText = state.offset.trim();
  const dragAvailable =
    state.mode === 'offset' &&
    offsetText !== '' &&
    Number.isFinite(Number(offsetText));
  const onOffsetDragAvailableRef = useRef(onOffsetDragAvailable);
  onOffsetDragAvailableRef.current = onOffsetDragAvailable;
  useEffect(() => {
    onOffsetDragAvailableRef.current?.(dragAvailable);
  }, [dragAvailable]);
  useEffect(() => () => onOffsetDragAvailableRef.current?.(false), []);
  const [preflight, setPreflight] = useState<ExactPreflightState>({
    status: 'idle'
  });
  const epoch = useRef(0);
  useEffect(
    () => () => {
      epoch.current += 1;
    },
    []
  );
  // Every face picked while the card is open stays on offer, numbered in
  // pick order, so a midplane can take two faces picked one after the other.
  const [pickedFaces, setPickedFaces] = useState<DatumSourceOption[]>(() =>
    pickedFace && 'option' in pickedFace
      ? [{ ...pickedFace.option, label: `${pickedFace.option.label} 1` }]
      : []
  );
  const latestPick =
    pickedFace && 'option' in pickedFace ? pickedFace.option : null;
  const seenPick = useRef(latestPick?.key ?? null);
  useEffect(() => {
    if (!latestPick || latestPick.key === seenPick.current) return;
    seenPick.current = latestPick.key;
    const known = pickedFaces.find((face) => face.key === latestPick.key);
    const option = known ?? {
      ...latestPick,
      label: `${latestPick.label} ${pickedFaces.length + 1}`
    };
    if (!known) setPickedFaces((faces) => [...faces, option]);
    // A pick fills the slot the card is asking for: the offset source, or a
    // midplane's empty B once A is set (else A).
    epoch.current += 1;
    setPreflight({ status: 'idle' });
    onDraftChange?.();
    setState((current) =>
      current.mode === 'midplane' && current.sourceA && !current.sourceB
        ? { ...current, sourceB: option.source }
        : { ...current, sourceA: option.source }
    );
    // Only a new pick acts; the list and state it reads are this render's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [latestPick?.key]);
  // Every edge end picked while the card is open stays on offer, and a pick
  // fills the point slot the card is asking for.
  const [pickedVertices, setPickedVertices] = useState<DatumPointOption[]>(
    () =>
      pickedVertex && 'option' in pickedVertex ? [pickedVertex.option] : []
  );
  const latestVertex =
    pickedVertex && 'option' in pickedVertex ? pickedVertex.option : null;
  const seenVertex = useRef(latestVertex?.key ?? null);
  useEffect(() => {
    if (!latestVertex || latestVertex.key === seenVertex.current) return;
    seenVertex.current = latestVertex.key;
    if (!pickedVertices.some((vertex) => vertex.key === latestVertex.key))
      setPickedVertices((vertices) => [...vertices, latestVertex]);
    const draft: DatumPointDraft = {
      type: 'vertex',
      source: latestVertex.source
    };
    epoch.current += 1;
    setPreflight({ status: 'idle' });
    onDraftChange?.();
    setState((current) => {
      // A parallel plane's one point takes every pick; three points fill in
      // order and then stay as they are (the pick is still offered).
      const index =
        current.mode === 'three-point'
          ? current.points.findIndex((point) => point === null)
          : 0;
      if (index < 0) return current;
      const points = [...current.points] as DatumPlaneFormState['points'];
      points[index] = draft;
      return { ...current, points };
    });
    // Only a new pick acts; the list and state it reads are this render's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [latestVertex?.key]);
  const vertices = [
    ...vertexOptions,
    ...pickedVertices.filter(
      (vertex) => !vertexOptions.some((option) => option.key === vertex.key)
    )
  ];
  const options = [
    ...sources,
    ...pickedFaces.filter(
      (face) => !sources.some((option) => option.key === face.key)
    )
  ];
  const replace = (next: DatumPlaneFormState) => {
    epoch.current += 1;
    setPreflight({ status: 'idle' });
    onDraftChange?.();
    setState(next);
  };
  const dragOffset = useRef<(delta: number) => void>(() => {});
  dragOffset.current = (delta) => {
    const current = Number(String(state.offset).trim());
    if (state.mode !== 'offset' || !Number.isFinite(current)) return;
    // Only the gesture is snapped (to 0.001): the stored offset keeps every
    // digit it had, so 0.0004 dragged by 1 is 1.0004, not 1. toPrecision
    // just clears the float noise of the addition.
    const step = Math.round(delta * 1000) / 1000;
    replace({
      ...state,
      offset: String(Number((current + step).toPrecision(15)))
    });
  };
  useEffect(() => {
    if (!offsetDragRef) return;
    offsetDragRef.current = (delta) => dragOffset.current(delta);
    return () => {
      offsetDragRef.current = null;
    };
  }, [offsetDragRef]);
  const offsetField = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!offsetEntryRef) return;
    offsetEntryRef.current = () => {
      const input = offsetField.current?.querySelector('input');
      if (!input) return false;
      input.focus();
      input.select();
      return true;
    };
    return () => {
      offsetEntryRef.current = null;
    };
  }, [offsetEntryRef]);
  const validation = datumFormValidation(state, scope, units);
  const blocked = unsupportedReason !== undefined;
  const canCheck = validation === null && !blocked;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canCheck || preflight.status === 'pending') return;
    const current = ++epoch.current;
    const submission: DatumPlaneSubmission = {
      name: state.name.trim(),
      definition: buildDatumPlaneDefinition(state)
    };
    setPreflight({ status: 'pending' });
    try {
      const result = await onPreflight(submission);
      if (epoch.current !== current) return;
      setPreflight(result);
      if (result.status === 'ready') onSubmit(submission);
    } catch (error) {
      if (epoch.current !== current) return;
      setPreflight({
        status: 'refused',
        reason:
          error instanceof Error
            ? error.message
            : 'The plane could not be checked.'
      });
    }
  };

  const slot = (role: 'sourceA' | 'sourceB', label: string, hint: string) => {
    const selected = state[role];
    const key = selected ? datumSourceKey(selected) : '';
    return (
      <label className="field">
        <span>{label}</span>
        <select
          value={key}
          aria-label={label}
          aria-description={hint}
          onChange={(event) => {
            const option = options.find(
              (candidate) => candidate.key === event.target.value
            );
            replace({ ...state, [role]: option?.source ?? null });
          }}
        >
          <option value="">Choose a plane…</option>
          {options.map((option) => (
            <option key={option.key} value={option.key}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
    );
  };

  const pointSlot = (index: 0 | 1 | 2, label: string) => {
    const draft = state.points[index];
    const key =
      draft?.type === 'vertex'
        ? datumVertexKey(draft.source)
        : draft
          ? 'typed'
          : '';
    const setPoint = (next: DatumPointDraft | null) => {
      const points = [...state.points] as DatumPlaneFormState['points'];
      points[index] = next;
      replace({ ...state, points });
    };
    const ownVertex =
      draft?.type === 'vertex' && !vertices.some((vertex) => vertex.key === key)
        ? [{ key, label: 'Vertex', source: draft.source }]
        : [];
    return (
      <>
        <label className="field">
          <span>{label}</span>
          <select
            value={key}
            aria-label={label}
            aria-description="Pick an edge near its end in the viewport, or type a position"
            onChange={(event) => {
              const value = event.target.value;
              const vertex = [...ownVertex, ...vertices].find(
                (candidate) => candidate.key === value
              );
              setPoint(
                value === 'typed'
                  ? draft?.type === 'typed'
                    ? draft
                    : { type: 'typed', x: '0', y: '0', z: '0' }
                  : vertex
                    ? { type: 'vertex', source: vertex.source }
                    : null
              );
            }}
          >
            <option value="">Choose a point…</option>
            {[...ownVertex, ...vertices].map((vertex) => (
              <option key={vertex.key} value={vertex.key}>
                {vertex.label}
              </option>
            ))}
            <option value="typed">Type a position</option>
          </select>
        </label>
        {draft?.type === 'typed'
          ? (['x', 'y', 'z'] as const).map((axis) => (
              <ExprInput
                key={axis}
                label={lengthFieldLabel(
                  `${label} ${axis.toUpperCase()}`,
                  units
                )}
                ariaLabel={`${label} ${axis.toUpperCase()}`}
                value={draft[axis]}
                scope={scope}
                {...(units
                  ? {
                      quantity: { documentUnits: units, dimension: 'length' }
                    }
                  : {})}
                onChange={(value) => setPoint({ ...draft, [axis]: value })}
              />
            ))
          : null}
      </>
    );
  };

  const buttonLabel =
    preflight.status === 'pending'
      ? 'Checking the plane…'
      : editing
        ? 'Apply'
        : 'Done';

  return (
    <form className="feature-form" onSubmit={(event) => void submit(event)}>
      <label className="field">
        <span>Name</span>
        <input
          value={state.name}
          onChange={(event) => replace({ ...state, name: event.target.value })}
        />
      </label>
      <div className="plane-chips" role="group" aria-label="Plane type">
        {(
          [
            ['offset', 'Offset plane'],
            ['midplane', 'Midplane'],
            ['three-point', 'Three points'],
            ['parallel-point', 'Parallel at point'],
            // Schema v108: only for a plane that holds an edge (picked in
            // place); the card cannot pick one.
            ...(state.edge
              ? ([
                  ['normal-to-edge', 'Square to edge'],
                  ['edge-angle', 'Edge at angle']
                ] as const)
              : [])
          ] as const
        ).map(([mode, text]) => (
          <button
            key={mode}
            type="button"
            className="plane-chip"
            aria-pressed={state.mode === mode}
            onClick={() => replace({ ...state, mode })}
          >
            {text}
          </button>
        ))}
      </div>
      {state.mode === 'offset' ? (
        <>
          {slot('sourceA', 'Offset from', 'The plane or face to offset')}
          <div ref={offsetField} style={{ display: 'contents' }}>
            <ExprInput
              label={lengthFieldLabel('Offset', units)}
              ariaLabel="Offset"
              value={state.offset}
              scope={scope}
              optional
              {...(units
                ? { quantity: { documentUnits: units, dimension: 'length' } }
                : {})}
              onChange={(offset) => replace({ ...state, offset })}
            />
          </div>
        </>
      ) : state.mode === 'midplane' ? (
        <>
          {slot('sourceA', 'Plane A', 'The first of two parallel planes')}
          {slot('sourceB', 'Plane B', 'The second of two parallel planes')}
        </>
      ) : state.mode === 'three-point' ? (
        <>
          {pointSlot(0, 'Point 1')}
          {pointSlot(1, 'Point 2')}
          {pointSlot(2, 'Point 3')}
        </>
      ) : state.mode === 'normal-to-edge' ? (
        <>
          <div className="plane-chips" role="group" aria-label="Place on edge">
            {(
              [
                ['fraction', 'Along the edge'],
                ['point', 'Through a point']
              ] as const
            ).map(([edgeAt, text]) => (
              <button
                key={edgeAt}
                type="button"
                className="plane-chip"
                aria-pressed={(state.edgeAt ?? 'fraction') === edgeAt}
                onClick={() => replace({ ...state, edgeAt })}
              >
                {text}
              </button>
            ))}
          </div>
          {(state.edgeAt ?? 'fraction') === 'fraction' ? (
            <ExprInput
              label="Position"
              value={state.position ?? '0.5'}
              scope={scope}
              onChange={(position) => replace({ ...state, position })}
            />
          ) : (
            pointSlot(0, 'Through point')
          )}
        </>
      ) : state.mode === 'edge-angle' ? (
        <>
          {slot(
            'sourceA',
            'Angle from',
            'The plane the angle is measured from'
          )}
          <ExprInput
            label="Angle (°)"
            ariaLabel="Angle"
            value={state.angle ?? '0'}
            scope={scope}
            {...(units
              ? { quantity: { documentUnits: units, dimension: 'angle' } }
              : {})}
            onChange={(angle) => replace({ ...state, angle })}
          />
        </>
      ) : (
        <>
          {slot('sourceA', 'Parallel to', 'The plane or face to copy')}
          {pointSlot(0, 'Through point')}
        </>
      )}
      {state.mode === 'three-point' || state.mode === 'parallel-point' ? (
        pickedVertex && 'reason' in pickedVertex ? (
          <p className="muted">{pickedVertex.reason}</p>
        ) : (
          <p className="muted">Pick an edge near its end to use that vertex.</p>
        )
      ) : null}
      {state.mode === 'three-point' ? null : pickedFace &&
        'reason' in pickedFace ? (
        <p className="muted">{pickedFace.reason}</p>
      ) : pickedFace ? null : (
        <p className="muted">
          Pick a flat face in the viewport to offer it as a source.
        </p>
      )}
      <label className="field-check">
        <input
          type="checkbox"
          checked={state.reverseNormal}
          onChange={(event) =>
            replace({ ...state, reverseNormal: event.target.checked })
          }
        />
        <span>Flip normal</span>
      </label>
      {validation ? (
        <p
          className={validation.kind === 'missing' ? 'muted' : 'field-error'}
          aria-live="polite"
        >
          {validation.reason}
        </p>
      ) : null}
      <div className="form-footer">
        <div className="form-actions">
          <button
            type="button"
            className="secondary"
            onClick={onCancel}
            aria-keyshortcuts="Escape"
          >
            Cancel
            <kbd className="kbd-inline kbd-quiet" aria-hidden="true">
              Esc
            </kbd>
          </button>
          <button
            type="submit"
            className="primary"
            disabled={!canCheck || preflight.status === 'pending'}
            aria-keyshortcuts="Enter"
          >
            {buttonLabel}
            <kbd className="kbd-inline" aria-hidden="true">
              ↵
            </kbd>
          </button>
        </div>
        {blocked ? (
          <p className="field-error" role="alert">
            {unsupportedReason}
          </p>
        ) : preflight.status === 'pending' ? (
          <p className="muted" role="status" aria-live="polite">
            Checking that the plane resolves…
          </p>
        ) : preflight.status === 'refused' ? (
          <p className="field-error" role="alert">
            {`${editing ? 'Not applied' : 'Not created'} — ${preflight.reason.replace(/^Feature "[^"]*":\s*/, '')}`}
          </p>
        ) : null}
      </div>
    </form>
  );
}

export interface DatumPlaneCardProps {
  document: ProjectDocument;
  /** The datum the card reopens, or null to create one. */
  editing: FeatureNode | null;
  scope: Record<string, number>;
  /** The flat face picked in the viewport, or why the pick cannot be one. */
  pickedFace: FacePlaneSource | { reason: string } | null;
  /** The edge end picked in the viewport, or why the pick cannot be one. */
  pickedVertex?: EdgeVertexPointSource | { reason: string } | null;
  unsupportedReason?: string;
  onPreflight: DatumPlaneFormProps['onPreflight'];
  onSubmit: DatumPlaneFormProps['onSubmit'];
  onCancel(): void;
  onDraftChange?(): void;
  offsetDragRef?: DatumPlaneFormProps['offsetDragRef'];
  onOffsetDraft?: DatumPlaneFormProps['onOffsetDraft'];
  offsetEntryRef?: DatumPlaneFormProps['offsetEntryRef'];
  onOffsetDragAvailable?: DatumPlaneFormProps['onOffsetDragAvailable'];
}

/**
 * The workspace's Plane card: the form, seeded from the document. A new
 * plane starts on the picked face when there is one, else on Top (XY); an
 * edited one offers only datums earlier than itself.
 */
export function DatumPlaneCard({
  document,
  editing,
  scope,
  pickedFace,
  pickedVertex = null,
  unsupportedReason,
  onPreflight,
  onSubmit,
  onCancel,
  onDraftChange,
  offsetDragRef,
  onOffsetDraft,
  offsetEntryRef,
  onOffsetDragAvailable
}: DatumPlaneCardProps) {
  const vertex: DatumPlaneFormProps['pickedVertex'] =
    pickedVertex && 'reason' in pickedVertex
      ? { reason: pickedVertex.reason }
      : pickedVertex
        ? { option: datumVertexOption(document, pickedVertex, 'Picked vertex') }
        : null;
  const picked: DatumPlaneFormProps['pickedFace'] =
    pickedFace && 'reason' in pickedFace
      ? { reason: pickedFace.reason }
      : pickedFace
        ? { option: faceSourceOption(document, pickedFace, 'Picked face') }
        : null;
  const [initial] = useState(() => {
    if (editing) return datumFormStateFromFeature(editing);
    const sources = datumSourceOptions(document, null);
    return newDatumPlaneFormState(
      nextDatumPlaneName(document),
      picked && 'option' in picked
        ? picked.option.source
        : (sources[0]?.source ?? null)
    );
  });
  // An edited datum keeps what it is built on on offer, named, even when the
  // list leaves it out (a face not picked now, a suppressed datum or
  // coordinate system): the select must be able to show its source.
  const ownSources = editing
    ? [initial.sourceA, initial.sourceB].flatMap((source) =>
        source ? [ownSourceOption(document, source)] : []
      )
    : [];
  const sources = datumSourceOptions(
    document,
    editing?.featureId ?? null,
    ownSources
  );
  const datumPoints = datumPointOptions(document, editing?.featureId ?? null);
  const ownVertices = [
    ...datumPoints,
    ...(editing
      ? initial.points.flatMap((point) =>
          point?.type === 'vertex' &&
          !datumPoints.some(
            (option) => option.key === datumVertexKey(point.source)
          )
            ? [datumVertexOption(document, point.source)]
            : []
        )
      : [])
  ];
  return (
    <DatumPlaneForm
      initial={initial}
      sources={sources}
      scope={scope}
      units={document.units}
      editing={editing !== null}
      pickedFace={picked}
      pickedVertex={vertex}
      vertexOptions={ownVertices}
      {...(unsupportedReason !== undefined ? { unsupportedReason } : {})}
      onPreflight={onPreflight}
      onSubmit={onSubmit}
      onCancel={onCancel}
      {...(onDraftChange ? { onDraftChange } : {})}
      {...(offsetDragRef ? { offsetDragRef } : {})}
      {...(onOffsetDraft ? { onOffsetDraft } : {})}
      {...(offsetEntryRef ? { offsetEntryRef } : {})}
      {...(onOffsetDragAvailable ? { onOffsetDragAvailable } : {})}
    />
  );
}

/**
 * What the workspace lends the Plane card, passed by reference: the card's
 * preflight, commit and chrome live here, in its lazy chunk, because every
 * byte of wiring written out in App.tsx is a byte of the entry chunk.
 */
export interface DatumPlaneCardApp {
  managerRef: { readonly current: CommandManager | null };
  geometry: {
    syncOnce(document: ProjectDocument): Promise<ProjectDocument['derived']>;
  };
  validatedFeature: Pick<
    ReturnType<typeof useValidatedFeatureCommit>,
    'runTransaction'
  >;
  ensureCanEdit(action?: string): boolean;
  newFeatureName(name: string): string;
  setStatus(message: string): void;
  editCardSessionRef: { readonly current: EditCardSession | null };
  editSessionIsCurrent(
    feature: FeatureNode,
    session: EditCardSession | null
  ): boolean;
  finishFeatureEdit(
    feature: FeatureNode,
    session: EditCardSession | null
  ): void;
  finishFeatureCreation(): void;
  validateSelectionEdit(): boolean;
  handleDeleteFeature(featureId: FeatureId, name: string): void;
  cancelPanel(): void;
  closeFeaturePanel(): void;
  /** Where the card registers its handler for a drag of the datum's handle. */
  datumOffsetDragRef?: { current: ((delta: number) => void) | null };
  /** Where the card reports its draft Offset, for the viewport to show. */
  setDatumOffsetDraft?(offset: number | null): void;
  /** Where the card registers exact entry for its datum's handle. */
  datumOffsetEntryRef?: { current: (() => boolean) | null };
  /** Where the card says whether its draft can take a handle drag. */
  setDatumDragAvailable?(available: boolean): void;
}

export interface DatumPlaneWorkspaceCardProps {
  document: ProjectDocument;
  /** The feature the workspace reopened; a datum plane makes this an edit. */
  editFeature: FeatureNode | null;
  scope: Record<string, number>;
  /**
   * The current viewport pick; a planar face is offered as a plane source,
   * an edge as the vertex at its end nearer `pickPoint`.
   */
  selection: { kind: string; bodyId: BodyId; hash?: number } | null;
  /** Where the current pick was clicked, in world space, if known. */
  pickPoint?: { x: number; y: number; z: number } | null;
  /** Why the card cannot commit right now, if it cannot. */
  editDisabledReason: string | null;
  exactGeometryReady: boolean;
  app: DatumPlaneCardApp;
}

/**
 * The Plane card as the workspace mounts it, header and all. Done rebuilds
 * the candidate, proves the datum's frame resolved, and commits exactly the
 * command it checked.
 */
export function DatumPlaneWorkspaceCard({
  document,
  editFeature,
  scope,
  selection,
  pickPoint = null,
  editDisabledReason,
  exactGeometryReady,
  app
}: DatumPlaneWorkspaceCardProps) {
  const editing =
    editFeature?.data.featureKind === 'datum-plane' ? editFeature : null;
  const approved = useRef<{
    signature: string;
    command: AnyCommand;
    featureId: FeatureId;
    baseVersion: number;
  } | null>(null);
  // A creation committed after Cancel or Esc closed the card would land a
  // plane the user withdrew: the commit asks whether the card is still up.
  const open = useRef(true);
  // And a card reused for another datum (History reopening one mid-commit)
  // is not the card that asked to create this one.
  const showing = useRef<FeatureId | null>(null);
  // Bumped by every draft change: a commit checked against an older draft is
  // withdrawn instead of landing over the newer values.
  const draft = useRef(0);
  showing.current = editing?.featureId ?? null;
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  let pickedFace: DatumPlaneCardProps['pickedFace'] = null;
  if (selection?.kind === 'face') {
    const attachment = faceSketchAttachment({
      bodyId: selection.bodyId,
      pickedHash: selection.hash,
      face: ownEntry(
        document.derived.bodyRepresentations,
        selection.bodyId
      )?.topology?.faces.find((face) => face.hash === selection.hash)
    });
    const ref = attachment.ok ? attachment.planeRef : null;
    pickedFace = !attachment.ok
      ? { reason: attachment.reason }
      : ref?.type === 'face' && ref.faceReference && ref.sourceCentroid
        ? (ref as FacePlaneSource)
        : {
            reason:
              'This face has no identity a rebuild can find again, so a plane cannot follow it.'
          };
  }
  const pickedVertex =
    selection?.kind === 'edge'
      ? datumVertexFromEdgePick(document, selection, pickPoint)
      : null;
  const current = () => app.managerRef.current?.document ?? null;
  const preflight = async (
    submission: DatumPlaneSubmission
  ): Promise<ExactPreflightResult> => {
    approved.current = null;
    const base = current();
    if (!base || !app.ensureCanEdit('add this plane')) {
      return {
        status: 'refused',
        reason: editDisabledReason ?? 'Project editing is unavailable.'
      };
    }
    try {
      const named = editing
        ? submission
        : { ...submission, name: app.newFeatureName(submission.name) };
      const { command, featureId } = datumPlaneCommand(named, editing);
      command.validate(base);
      const derived = await app.geometry.syncOnce(command.apply(base));
      requireResolvedDatums(base, derived, featureId, named.name);
      const latest = current();
      if (
        !latest ||
        latest.projectId !== base.projectId ||
        latest.version !== base.version
      ) {
        throw new Error(
          'The model changed while the plane was being checked. Try again.'
        );
      }
      approved.current = {
        signature: JSON.stringify(submission),
        command,
        featureId,
        baseVersion: base.version
      };
      return { status: 'ready' };
    } catch (error) {
      return {
        status: 'refused',
        reason:
          error instanceof Error
            ? error.message
            : 'The plane could not be checked.'
      };
    }
  };
  const submit = (submission: DatumPlaneSubmission) => {
    const checked = approved.current;
    const base = current();
    if (
      !checked ||
      !base ||
      checked.signature !== JSON.stringify(submission) ||
      checked.baseVersion !== base.version
    ) {
      app.setStatus(
        'The model changed after the plane was checked. Try again.'
      );
      return;
    }
    const session = app.editCardSessionRef.current;
    const submittedDraft = draft.current;
    const label = checked.command.label;
    void app.validatedFeature.runTransaction([checked.command], {
      label,
      // An edit moves every sketch, Split and Mirror built on the datum; a
      // refusal from any of them refuses the edit.
      targets: editing ? affectedFeatureTargets(base, editing.featureId) : [],
      validateDerived: (derived) =>
        requireResolvedDatums(
          base,
          derived,
          checked.featureId,
          submission.name
        ),
      successMessage: commandOutcomeMessage(label),
      cancelled: () =>
        draft.current !== submittedDraft ||
        (editing
          ? !app.editSessionIsCurrent(editing, session)
          : !open.current || showing.current !== null),
      onSuccess: () =>
        editing
          ? app.finishFeatureEdit(editing, session)
          : app.finishFeatureCreation()
    });
  };
  const unsupportedReason =
    editDisabledReason ??
    (exactGeometryReady ? undefined : 'Waiting for exact geometry.');
  return (
    <section
      className="inspector"
      aria-label="Feature inspector"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        app.cancelPanel();
      }}
    >
      <CardHeader
        title={editing?.name ?? 'Plane'}
        eyebrow={editing ? CARD_EYEBROWS.edit : CARD_EYEBROWS.create}
        actions={
          editing ? (
            <PanelOverflow>
              <button
                type="button"
                className="panel-overflow-item danger"
                title="Delete feature (Del)"
                onClick={() => {
                  if (app.validateSelectionEdit())
                    app.handleDeleteFeature(editing.featureId, editing.name);
                }}
              >
                <Trash2 size={13} aria-hidden="true" />
                Delete feature
              </button>
            </PanelOverflow>
          ) : null
        }
        closeTitle="Close"
        closeLabel="Close panel"
        onClose={app.closeFeaturePanel}
      />
      <div className="panel-body">
        <DatumPlaneCard
          key={editing?.featureId ?? 'new'}
          document={document}
          editing={editing}
          scope={scope}
          pickedFace={pickedFace}
          pickedVertex={pickedVertex}
          {...(unsupportedReason !== undefined ? { unsupportedReason } : {})}
          onPreflight={preflight}
          onSubmit={submit}
          onCancel={app.cancelPanel}
          onDraftChange={() => {
            draft.current += 1;
          }}
          {...(app.datumOffsetDragRef
            ? { offsetDragRef: app.datumOffsetDragRef }
            : {})}
          {...(app.setDatumOffsetDraft
            ? { onOffsetDraft: app.setDatumOffsetDraft }
            : {})}
          {...(app.datumOffsetEntryRef
            ? { offsetEntryRef: app.datumOffsetEntryRef }
            : {})}
          {...(app.setDatumDragAvailable
            ? { onOffsetDragAvailable: app.setDatumDragAvailable }
            : {})}
        />
      </div>
    </section>
  );
}
