import type { PanelId } from '../../lib/panelLayout';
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

/**
 * History's settled verdict for the model on screen, from where the
 * workspace holds it (`ModelPanelViews.historySettled`). Only History writes
 * it, and a live preview stands on the model on screen, so one settled on
 * another project, revision or rebuild may no longer hold: it starts
 * afresh. A document can be replaced without a new version (the cloud copy
 * of a same-version conflict), so the rebuild it read is part of the key:
 * the document's body representations, which every rebuild and every
 * replacement makes anew, while a live preview, a save's echo and a
 * geometry-free edit keep them (`withMatchingLocalDerived`). Kept here, with
 * the panels the workspace loads on demand, rather than in the workspace
 * itself.
 */
export function historySettledFor(
  holder: { current: HistorySettled | null },
  projectId: string | undefined,
  version: number,
  rebuild: unknown
): HistorySettled {
  const held = holder.current;
  if (
    held &&
    held.projectId === projectId &&
    held.version === version &&
    held.rebuild === rebuild
  )
    return held;
  return (holder.current = {
    projectId,
    version,
    rebuild,
    repair: { current: null },
    rows: { current: new Map() }
  });
}

function HistoryFrame(props: ModelPanelProps) {
  const find = props.views.historyFind;
  // The last settled verdict is held above the panel, so a remount during
  // a live preview (History closed and reopened, or moved) keeps it, for the
  // revision and rebuild it settled on alone.
  const settled = historySettledFor(
    props.views.historySettled,
    props.document?.projectId,
    props.documentVersion,
    props.representations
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
      <HistoryPanel
        {...props}
        find={find}
        repair={repair}
        settled={settled}
      />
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
