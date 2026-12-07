import type { ProjectDocument } from '@openzcad/shared';
import type { PanelId } from '../../lib/panelLayout';
import { geometryContentKey } from '../../worker/exactRebuildCache';
import { DiagnosticsPanel, diagnosticCount } from './DiagnosticsPanel';
import {
  HistoryFindToggle,
  HistoryPanel,
  HistoryRepairChip,
  HistoryTextToggle,
  historyCount,
  useHistoryRepair
} from './HistoryPanel';
import type { ModelPanelSource } from './modelPanelProps';
import { modelBodies, ObjectsPanel, objectCount } from './ObjectsPanel';
import { PanelFrame, type PanelControls } from './PanelFrame';
import type { HistorySettled, ModelPanelViews } from './panelViews';
import { ParametersPanel, parameterCount } from './ParametersPanel';
import {
  RevisionsPanel,
  revisionCount,
  useRevisionCheckpoints
} from './RevisionsPanel';

export interface ModelPanelProps extends ModelPanelSource {
  id: PanelId;
  controls: PanelControls;
  views: ModelPanelViews;
}

/**
 * One model panel in its frame. Each panel has its own view state — the
 * Objects filter and search, the History step search, the Revisions device
 * save states — so two panels open side by side never share it; the first
 * two come from `views`, held above the panel so a move that remounts it
 * keeps them. Loaded lazily with the panel bodies, off the entry chunk.
 */
export function ModelPanel(props: ModelPanelProps) {
  switch (props.id) {
    case 'parameters':
      return <ParametersFrame {...props} />;
    case 'bodies':
      return <ObjectsFrame {...props} />;
    case 'history':
      return <HistoryFrame {...props} />;
    case 'revisions':
      return <RevisionsFrame {...props} />;
    case 'diagnostics':
      return (
        <PanelFrame
          id="diagnostics"
          count={diagnosticCount(props.warnings)}
          controls={props.controls}
        >
          <DiagnosticsPanel {...props} />
        </PanelFrame>
      );
  }
}

function ParametersFrame(props: ModelPanelProps) {
  // A toggle parameter's body picker lists every live body; the Objects
  // name search never narrows it.
  const liveBodies = modelBodies(props).filter((body) => !body.consumed);
  return (
    <PanelFrame
      id="parameters"
      count={parameterCount(props.parameters)}
      controls={props.controls}
    >
      <ParametersPanel {...props} bodies={liveBodies} />
    </PanelFrame>
  );
}

function ObjectsFrame(panel: ModelPanelProps) {
  const props = panel.objectRepresentations
    ? {
        ...panel,
        representations: panel.objectRepresentations
      }
    : panel;
  // `geometryPendingShown` defaults to `geometryPending`.
  const preparing =
    props.geometryPending && props.geometryPendingShown !== false;
  return (
    <PanelFrame
      id="bodies"
      count={objectCount(props)}
      controls={props.controls}
      actions={
        // In the header's fixed row, not above the list: in-flow there it
        // pushed every row (and the panel docked below) down a line and
        // back as a held preview's analysis came and went (#1598).
        preparing ? (
          <span
            className="model-panel-status"
            role="status"
            aria-label="Preparing model details…"
          >
            Preparing…
          </span>
        ) : undefined
      }
    >
      <ObjectsPanel {...props} view={props.views.objects} />
    </PanelFrame>
  );
}

/** Each document's geometry content key, worked out once per document. */
const geometryContent = new WeakMap<ProjectDocument, string>();

function geometryContentOf(document: ProjectDocument): string {
  let key = geometryContent.get(document);
  if (key === undefined) {
    key = geometryContentKey(document);
    geometryContent.set(document, key);
  }
  return key;
}

/**
 * Whether two documents describe the same model. A refinement or an
 * adoption attaches derived state to the same authored document
 * (`attachDerivedState` keeps every other field), so when every field but
 * `derived` is the very same value, with the same own fields (an absent
 * field and an own `undefined` one are not the same), they are, at a cost that does not grow
 * with the model: the content key of a large model takes a stall in the
 * middle of the drag it serves. `geometryContentKey` reads a subset of
 * those fields, so sharing them all is sufficient. Only a document rebuilt
 * from elsewhere (a save's echo, a cloud copy) is hashed, after a node count
 * that differs has already told a replacement apart.
 */
function sameGeometryContent(
  held: ProjectDocument,
  document: ProjectDocument
): boolean {
  const fields = Object.keys(held) as (keyof ProjectDocument)[];
  if (
    fields.length === Object.keys(document).length &&
    fields.every(
      (field) =>
        field === 'derived' ||
        (Object.hasOwn(document, field) &&
          Object.is(held[field], document[field]))
    )
  )
    return true;
  if (Object.keys(held.nodes).length !== Object.keys(document.nodes).length)
    return false;
  return geometryContentOf(held) === geometryContentOf(document);
}

/**
 * History's settled verdict for the model on screen, from where the
 * workspace holds it (`ModelPanelViews.historySettled`). Only History writes
 * it, and a live preview stands on the model on screen, so one settled on
 * another project, revision or model may no longer hold: it starts afresh.
 * A document can be replaced without a new version (the cloud copy of a
 * same-version conflict), so the model it read is part of the key: the
 * document's geometry content, the inputs its rebuild read
 * (`geometryContentKey`). A replacement that changes them starts afresh. A
 * live preview, a save's echo, a geometry-free edit and the full-quality
 * refinement of a draft display mesh keep them: the refinement installs a
 * new body map at the same version, but only for the content it refined.
 * Kept here, with the panels the workspace loads on demand, rather than in
 * the workspace itself.
 */
export function historySettledFor(
  holder: { current: HistorySettled | null },
  projectId: string | undefined,
  version: number,
  document: ProjectDocument | null | undefined
): HistorySettled {
  const held = holder.current;
  if (
    held &&
    held.projectId === projectId &&
    held.version === version &&
    (held.document === document ||
      (held.document &&
        document &&
        sameGeometryContent(held.document, document)))
  ) {
    // The same model: the next comparison starts from this document.
    held.document = document;
    return held;
  }
  return (holder.current = {
    projectId,
    version,
    document,
    repair: { current: null },
    rows: { current: new Map() }
  });
}

function HistoryFrame(props: ModelPanelProps) {
  const find = props.views.historyFind;
  // The last settled verdict is held above the panel, so a remount during
  // a live preview (History closed and reopened, or moved) keeps it, for the
  // revision and model it settled on alone.
  const settled = historySettledFor(
    props.views.historySettled,
    props.document?.projectId,
    props.documentVersion,
    props.document
  );
  const repair = useHistoryRepair({ ...props, settled: settled.repair });
  // The dialog itself is drawn once for the workspace (HistoryTextHost), so
  // it outlives this panel remounting in the dock or the phone lane.
  const text = props.views.historyText;
  const document = props.document;
  return (
    <PanelFrame
      id="history"
      count={historyCount(props.features)}
      controls={props.controls}
      actions={
        props.features.length > 0 ? (
          <>
            <HistoryRepairChip
              repair={repair}
              selectedFeatureNodeId={props.selectedFeatureNodeId}
              onSelectFeature={props.onSelectFeature}
            />
            {document && (
              <HistoryTextToggle open={text.open} onToggle={text.toggle} />
            )}
            <HistoryFindToggle find={find} />
          </>
        ) : undefined
      }
    >
      <HistoryPanel {...props} find={find} repair={repair} settled={settled} />
    </PanelFrame>
  );
}

function RevisionsFrame(props: ModelPanelProps) {
  const revisions = useRevisionCheckpoints(props);
  return (
    <PanelFrame
      id="revisions"
      count={revisionCount(revisions)}
      controls={props.controls}
    >
      <RevisionsPanel {...props} revisions={revisions} />
    </PanelFrame>
  );
}
