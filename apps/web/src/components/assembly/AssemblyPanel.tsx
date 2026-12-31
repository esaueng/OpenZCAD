import {
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode
} from 'react';
import {
  Cog,
  Download,
  Link2,
  MoveVertical,
  Pause,
  Pin,
  Play,
  Plus,
  TriangleAlert
} from 'lucide-react';
import { commandFactories } from '@openzcad/command-system';
import {
  assemblyBomRowChecking,
  assemblyBomTable,
  assemblyBomToCsv,
  deriveAssemblyBom,
  type AssemblyBomRowPart,
  type AssemblySweepCheck
} from '@openzcad/document-core';
import {
  ASSEMBLY_JOINT_DOFS,
  coupledJointLimits,
  createId,
  type BodyId,
  type FeatureWarning,
  type ProjectDocument
} from '@openzcad/shared';
import {
  removeAssemblyComponent,
  removeAssemblyJoint,
  toggleComponentGrounded,
  toggleJointPlayback,
  type AssemblyExecute
} from '../../lib/assembly/assembleWorkspace';
import {
  assemblyRuntime,
  useAssemblyRuntime
} from '../../lib/assembly/assemblyRuntime';
import type { InterferenceRows } from '../../lib/assembly/interferenceRows';
import type {
  AssemblyRowFailedPart,
  AssemblyUnavailablePart
} from '../../lib/assembly/componentRows';
import {
  assemblyStaleSource,
  staleSourceFlag
} from '../../lib/assembly/staleSource';
import {
  assemblyStatusChip,
  jointValueSummary,
  JOINT_KIND_META,
  sweepUnavailableReason,
  unsolvedReasonText
} from '../../lib/assembly/assemblyUi';
import { downloadText, exportFileStem } from '../../lib/model';
import type { AssemblyCard } from '../../lib/statusLifetime';
import { ContextMenu, type ContextMenuState } from '../ContextMenu';
import { lazyWithStaleChunkNotice } from '../../lib/staleChunk';
import {
  AssemblyFirstRunCard,
  assemblyCandidateBodies
} from './AssemblyFirstRunCard';
import {
  AssemblyPositions,
  ComponentDetails,
  JointDetails,
  unavailablePartMessage
} from './AssemblyDetails';
import { AssemblyExplodedSection } from './AssemblyExplodedSection';
import { AssemblySheetClose, useSheetFollowsChoice } from './AssemblyFloat';
import {
  AssemblyInterferenceSection,
  type CheckInterference
} from './AssemblyInterferenceSection';
import { AssemblyNameField } from './AssemblyNameField';
import {
  AddStudyButton,
  AssemblyStudiesSection
} from './AssemblyStudiesSection';
import { JointKindIcon } from './JointKindIcon';
import { JointToolCard } from './JointToolCard';
import {
  assemblyGearCount,
  openGearMesh,
  selectedGearMesh
} from './gearMeshEntry';
import { MotionSetupCard, openMotionSetup } from './MotionSetupCard';
import {
  motionSetupUnavailableReason,
  type MotionSetupBounds
} from '../../lib/assembly/motionSetup';
import { useAssemblyModel } from './useAssemblyModel';

// Mesh gears and its pair math load when the card first opens; the entry
// chunk runs at its budget and keeps only the gear check.
const GearMeshCard = lazyWithStaleChunkNotice(() =>
  import('./GearMeshCard').then((module) => ({ default: module.GearMeshCard }))
);

export interface AssemblyPanelProps {
  document: ProjectDocument;
  /**
   * F06: the document the viewport draws, when parts show other
   * configurations: the model's, plus bodies only those rows build. The
   * parts list reads which part has a body from it; everything else (the
   * BOM, motion and gear setup) still reads `document`.
   */
  displayDocument?: ProjectDocument | null;
  /**
   * F06 (#2390): each part pinned to another configuration row, by part
   * id, as its row shows it (`AssemblyComponentRows.bom`). The bill of
   * materials lists those parts from their rows, as the view draws them.
   */
  bomRowParts?: ReadonlyMap<string, AssemblyBomRowPart>;
  execute: AssemblyExecute;
  /** `refusal` marks a refused request (a position that opens a loop). */
  onStatus(
    message: string,
    options?: { refusal?: boolean; cardStep?: AssemblyCard }
  ): void;
  /**
   * A toast: after parts are first made, and after a delete, which offers
   * Undo when `undo` is set.
   */
  onAnnounce?(message: string, options?: { undo?: boolean }): void;
  /** Replaces the Animations section (tests). */
  studies?: ReactNode;
  /** Body boxes in modelled coordinates, for Make it move's axis and range. */
  bodyBounds?: MotionSetupBounds;
  /** Make it move opens with its preview paused. */
  reducedMotion?: boolean;
  /** Saves the BOM CSV; a browser download unless replaced (tests). */
  saveBomCsv?(fileName: string, csv: string): void;
  /**
   * AS04: the exact pairwise interference query (the geometry worker's).
   * Without it the Interference section is not shown.
   */
  checkInterference?: CheckInterference;
  /** AS04 through motion: the same query at positions along a motion. */
  checkInterferenceSweep?: AssemblySweepCheck;
  /**
   * AS04: the pinned configuration rows as the view draws them, which an
   * interference result is tied to (`interferenceRows`).
   */
  interferenceRows?: InterferenceRows;
  /**
   * F06 (#2463): parts pinned to a configuration row that failed to build,
   * by part id. The view leaves them out; their row says why.
   */
  unavailableParts?: ReadonlyMap<string, AssemblyUnavailablePart>;
  /**
   * #3196: parts pinned to a configuration row that built, but not them: a
   * feature that makes their body failed there. They need repair in that
   * row, as its own failure record says.
   */
  rowFailedParts?: ReadonlyMap<string, AssemblyRowFailedPart>;
  /**
   * F06 (#2463): parts pinned to a configuration row that is still being
   * built, by part id. The view leaves them out until it lands rather than
   * draw the active row in its place.
   */
  checkingParts?: ReadonlySet<string>;
  /**
   * Why the `checkingParts` cannot be built for now (the configuration
   * rows did not load); they say it rather than "Checking".
   */
  checkingStalled?: string;
  /**
   * #2185: the typed failure record of `document`'s build, which tells a
   * part whose source failed to rebuild from one whose source is gone.
   */
  featureWarnings?: readonly FeatureWarning[];
  /** AS04: a check or sweep was asked for (the view retries its rows). */
  onInterferenceCheckStart?(): void;
  /**
   * Only these sections, in the panel's order, without its header (U12
   * slice 8: each page of the compact sheet shows a few). All of them, with
   * the header, when absent.
   */
  sections?: readonly AssemblyPanelSection[];
  /**
   * Touch: each part and joint offers Rename in its details, which a mouse
   * reaches by double-click or the row's right-click menu, and the joint
   * card asks for its picks with a tap.
   */
  touch?: boolean;
}

/**
 * The panel's sections. `motion` (Make it move and Place gears as a
 * section of their own) is drawn only when asked for: the full panel
 * offers both from its header and its Joints section.
 */
export type AssemblyPanelSection =
  | 'parts'
  | 'joints'
  | 'motion'
  | 'positions'
  | 'studies'
  | 'explode'
  | 'interference'
  | 'bom';

type MenuTarget =
  { kind: 'component'; id: string } | { kind: 'joint'; id: string };

/** A pinned part's row is still being built (`checkingParts`). */
const CHECKING_NOTE =
  'Its configuration is still being built; the part shows once it is';

/**
 * Assemble's one sidebar (AS01/AS02/AS06/AS07), on the left like every
 * other workspace's panels: the parts, the joints and the motion studies,
 * each opening its controls right under its row. Bodies not yet in the
 * assembly are listed with Add; the joint tool takes the sidebar while it
 * is open, and an empty assembly starts from its first-run choice.
 */
export function AssemblyPanel(props: AssemblyPanelProps) {
  const { document, execute, onStatus, onAnnounce } = props;
  const tool = useAssemblyRuntime((s) => s.jointTool !== null);
  const setup = useAssemblyRuntime((s) => s.motionSetup !== null);
  const gearMesh = useAssemblyRuntime((s) => s.gearMesh !== null);
  const hasParts = (document.assembly?.components.length ?? 0) > 0;
  // Add joint takes the panel over: focus goes to its first step, wherever
  // it was (J opens it from anywhere). Once it closes, focus goes back to
  // what had it, or to Joint where the panel's own button opened it and went
  // with the lists, rather than to <body>.
  const panelRef = useRef<HTMLElement | null>(null);
  useSheetFollowsChoice(panelRef);
  const toolWasOpen = useRef(tool);
  const toolOpener = useRef<Element | null>(null);
  useEffect(() => {
    if (toolWasOpen.current === tool) return;
    toolWasOpen.current = tool;
    const panel = panelRef.current;
    if (!panel) return;
    const { activeElement, body } = panel.ownerDocument;
    let target: Element | null;
    if (tool) {
      toolOpener.current = activeElement === body ? null : activeElement;
      if (panel.contains(activeElement)) return;
      target = panel.querySelector('.assembly-step[aria-current]');
    } else {
      if (activeElement !== body) return;
      target = toolOpener.current?.isConnected
        ? toolOpener.current
        : panel.querySelector('.assembly-panel-header .assembly-tool-button');
    }
    if (target instanceof HTMLElement) target.focus({ preventScroll: true });
  }, [tool]);
  return (
    <aside ref={panelRef} className="assembly-panel" aria-label="Assembly">
      {tool ? (
        <JointToolCard
          document={props.displayDocument ?? document}
          touch={props.touch ?? false}
        />
      ) : setup ? (
        <MotionSetupCard
          document={document}
          execute={execute}
          onStatus={onStatus}
          {...(props.bodyBounds ? { bounds: props.bodyBounds } : {})}
        />
      ) : gearMesh ? (
        <Suspense fallback={null}>
          <GearMeshCard
            document={document}
            execute={execute}
            onStatus={onStatus}
          />
        </Suspense>
      ) : hasParts ? (
        <AssemblyLists {...props} />
      ) : (
        <AssemblyFirstRunCard
          document={document}
          execute={execute}
          onAnnounce={(message) =>
            onAnnounce ? onAnnounce(message) : onStatus(message)
          }
        />
      )}
    </aside>
  );
}

function Section({
  title,
  count,
  action,
  shown = true,
  children
}: {
  title: string;
  count?: number;
  action?: ReactNode;
  /** False leaves the section out (a compact page shows only its own). */
  shown?: boolean;
  children: ReactNode;
}) {
  if (!shown) return null;
  return (
    <section className="assembly-section" aria-label={title}>
      <div className="assembly-section-head">
        <h3 className="assembly-section-title">
          {title}
          {count !== undefined ? (
            <span className="assembly-count" hidden={count === 0}>
              {count}
            </span>
          ) : null}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function AssemblyLists({
  document,
  displayDocument,
  execute,
  onStatus,
  onAnnounce,
  studies,
  bodyBounds,
  reducedMotion,
  saveBomCsv,
  checkInterference,
  checkInterferenceSweep,
  interferenceRows,
  unavailableParts,
  rowFailedParts,
  checkingParts,
  checkingStalled,
  featureWarnings,
  bomRowParts,
  onInterferenceCheckStart,
  sections,
  touch = false
}: AssemblyPanelProps) {
  const model = useAssemblyModel(displayDocument ?? document);
  const selectedComponentId = useAssemblyRuntime((s) => s.selectedComponentId);
  const selectedComponentIds = useAssemblyRuntime(
    (s) => s.selectedComponentIds
  );
  const selectedJointId = useAssemblyRuntime((s) => s.selectedJointId);
  const playback = useAssemblyRuntime((s) => s.playback);
  const [menu, setMenu] = useState<
    (ContextMenuState & { target: MenuTarget }) | null
  >(null);
  const [renaming, setRenaming] = useState<MenuTarget | null>(null);
  const focusNewInstance = useRef<string | null>(null);
  const addJoint = useRef<HTMLButtonElement | null>(null);
  const candidates = useMemo(
    () => assemblyCandidateBodies(document),
    [document]
  );
  const gearCount = useMemo(() => assemblyGearCount(document), [document]);
  const selectedPair = useMemo(
    () => selectedGearMesh(document, selectedComponentIds),
    [document, selectedComponentIds]
  );
  if (!model) return null;
  const { set, solution, bodyByComponent } = model;
  const shownDocument = displayDocument ?? document;
  // A row's own build is shown in place of `document`'s: its own record,
  // which this one is not, would say what failed there.
  const shownWarnings =
    shownDocument.derived.warnings === document.derived.warnings
      ? featureWarnings
      : undefined;
  const app = { document, execute, onStatus };
  const chip = assemblyStatusChip(set, solution);
  // Make it move only adds a joint: with every part fixed or already
  // moving there is nothing for it to do, so say so instead of opening it.
  const motionUnavailable = motionSetupUnavailableReason(model);
  const firstComponent = set.components[0];
  const playingJointId = playback?.kind === 'joint' ? playback.jointId : null;
  const used = new Set<BodyId>([
    ...set.components.map((c) => c.bodyId),
    ...[...bodyByComponent.values()].filter((id): id is BodyId => id !== null)
  ]);
  const addable = candidates.filter((body) => !used.has(body.bodyId));
  // #2390: a pinned part is listed as its own row shows it, as drawn.
  const bom = deriveAssemblyBom(document, undefined, bomRowParts);
  // The table the CSV and later drawing rows read: one set of item numbers.
  const bomTable = assemblyBomTable(bom);
  const missingQuantity = bom.rows.reduce(
    (count, row) => count + (row.status === 'missing' ? row.quantity : 0),
    0
  );
  // A part whose row is still being built is not known to be missing:
  // the CSV waits for it rather than write a status it may not have.
  const bomChecking = bomTable.rows.some((row) =>
    row.componentIds.some((id) => checkingParts?.has(id))
  );

  const downloadBom = () => {
    const fileName = `${exportFileStem(document.name)}.bom.csv`;
    const csv = `${assemblyBomToCsv(bomTable)}\n`;
    if (saveBomCsv) saveBomCsv(fileName, csv);
    else downloadText(fileName, csv, 'text/csv');
    onStatus(
      `Exported the bill of materials (${bom.rows.length} part${
        bom.rows.length === 1 ? '' : 's'
      }) to ${fileName}.${missingQuantity > 0 ? ` Includes ${missingQuantity} missing part${missingQuantity === 1 ? '' : 's'}.` : ''}`
    );
  };

  const addParts = (bodies: { bodyId: BodyId; name: string }[]) => {
    if (bodies.length === 0) return;
    const ok = execute(
      commandFactories.addAssemblyComponents({
        components: bodies.map((body) => ({
          componentId: createId<'AssemblyComponent'>('comp'),
          name: body.name,
          bodyId: body.bodyId,
          grounded: false
        }))
      })
    );
    if (ok)
      onStatus(
        bodies.length === 1
          ? `Added ${bodies[0]?.name ?? 'the part'}. Press J to join it.`
          : `Added ${bodies.length} parts. Press J to join them.`
      );
  };

  const startMotionSetup = () => {
    if (
      openMotionSetup(document, {
        ...(bodyBounds ? { bounds: bodyBounds } : {}),
        reducedMotion: reducedMotion ?? false
      })
    )
      onStatus('Make it move · choose what moves and how.', {
        cardStep: 'motion'
      });
  };

  const startGearMesh = () => {
    if (openGearMesh(document, selectedComponentIds))
      onStatus('Place gears · choose the gear that stays put and its mate.', {
        cardStep: 'gears'
      });
  };

  const openJointTool = () => {
    assemblyRuntime.openJointTool();
    onStatus('Joint · click the part that moves.', { cardStep: 'joint' });
  };

  const openMenu = (event: MouseEvent, target: MenuTarget, heading: string) => {
    event.preventDefault();
    const component =
      target.kind === 'component'
        ? set.components.find((c) => c.id === target.id)
        : undefined;
    setMenu({
      x: event.clientX,
      y: event.clientY,
      heading,
      target,
      items:
        target.kind === 'component'
          ? [
              {
                id: 'ground',
                label: component?.grounded ? 'Unfix' : 'Fix in place',
                shortcut: 'G'
              },
              { id: 'rename', label: 'Rename' },
              {
                id: 'remove',
                label: 'Remove from assembly',
                danger: true,
                section: true
              }
            ]
          : [
              { id: 'rename', label: 'Rename' },
              { id: 'delete', label: 'Delete', danger: true, section: true }
            ]
    });
  };

  const runMenu = (itemId: string) => {
    const target = menu?.target;
    setMenu(null);
    if (!target) return;
    if (itemId === 'rename') {
      setRenaming(target);
      return;
    }
    if (target.kind === 'component') {
      if (itemId === 'ground') toggleComponentGrounded(app, target.id);
      if (itemId === 'remove') {
        if (
          removeAssemblyComponent(app, target.id) &&
          selectedComponentIds.includes(target.id)
        )
          assemblyRuntime.selectComponent(null);
      }
      return;
    }
    if (itemId === 'delete') deleteJoint(target.id);
  };

  /** Deletes a joint and says so, with Undo: one undo brings it back. */
  const deleteJoint = (jointId: string) => {
    const joint = set.joints.find((j) => j.id === jointId);
    if (!joint) return;
    if (playingJointId === jointId) assemblyRuntime.stop();
    if (!removeAssemblyJoint(app, jointId)) return;
    if (selectedJointId === jointId) assemblyRuntime.selectJoint(null);
    // The control pressed went with the joint: focus moves on instead of
    // falling to <body>.
    requestAnimationFrame(() => {
      const button = addJoint.current;
      if (button?.ownerDocument.activeElement === button?.ownerDocument.body)
        button?.focus({ preventScroll: true });
    });
    const message = `Deleted ${joint.name}.`;
    if (onAnnounce) onAnnounce(message, { undo: true });
    else onStatus(message);
  };

  const isRenaming = (kind: MenuTarget['kind'], id: string) =>
    renaming?.kind === kind && renaming.id === id;
  const detailProps = { document, execute, onStatus, model };
  const shows = (section: AssemblyPanelSection) =>
    sections ? sections.includes(section) : section !== 'motion';

  return (
    <>
      {sections ? null : (
        <header className="assembly-panel-header">
          <h2 className="assembly-panel-title">Assembly</h2>
          <span
            className={`assembly-chip is-${chip.tone}`}
            role="status"
            aria-label={`Assembly status: ${chip.label}`}
          >
            {chip.label}
          </span>
          <button
            type="button"
            className="assembly-tool-button"
            title="Join two parts (J)"
            disabled={set.components.length < 2}
            onClick={openJointTool}
          >
            <Link2 size={13} aria-hidden="true" />
            Joint
          </button>
          <AssemblySheetClose />
        </header>
      )}
      {solution.grounded === 0 && firstComponent && shows('parts') ? (
        <div className="assembly-banner" role="alert">
          <TriangleAlert size={14} aria-hidden="true" />
          <span>Nothing is fixed, so everything floats.</span>
          <button
            type="button"
            className="secondary"
            onClick={() =>
              execute(
                commandFactories.updateAssemblyComponent({
                  componentId: firstComponent.id,
                  grounded: true
                })
              )
            }
          >
            Fix {firstComponent.name}
          </button>
        </div>
      ) : null}
      <div className="assembly-panel-body">
        <Section
          title="Parts"
          count={set.components.length}
          shown={shows('parts')}
        >
          <ul className="assembly-list">
            {set.components.map((component) => {
              const missing = bodyByComponent.get(component.id) === null;
              const unavailable = unavailableParts?.get(component.id);
              const checking = checkingParts?.has(component.id) ?? false;
              const checkingNote = checking
                ? (checkingStalled ?? CHECKING_NOTE)
                : undefined;
              const rowFailed = rowFailedParts?.get(component.id);
              // #2185: a deleted source and one that failed to rebuild
              // differ: repairing the latter brings the same part back. A
              // part pinned to its own row says that row's state instead,
              // and the record describes only `document`'s own build.
              // #3196: that row's own record names what failed there, even
              // when the active row builds the part.
              const staleSource = rowFailed
                ? ({
                    kind: 'failed',
                    featureId: rowFailed.featureId,
                    featureName:
                      rowFailed.featureName.trim() || 'Its source feature',
                    rowName: rowFailed.rowName
                  } as const)
                : missing
                  ? assemblyStaleSource(
                      shownDocument,
                      component.bodyId,
                      unavailable || checking || bomRowParts?.has(component.id)
                        ? undefined
                        : shownWarnings
                    )
                  : null;
              const stale =
                staleSource &&
                (staleSource.kind === 'deleted' || (!unavailable && !checking))
                  ? staleSourceFlag(staleSource)
                  : null;
              const selected = selectedComponentIds.includes(component.id);
              const expanded = component.id === selectedComponentId;
              const role = solution.roles.get(component.id) ?? 'free';
              const link = solution.links.get(component.id);
              const via = link
                ? set.joints.find((j) => j.id === link.jointId)?.name
                : undefined;
              return (
                <li
                  key={component.id}
                  className={`assembly-row${selected ? ' is-selected' : ''}`}
                  onContextMenu={(event) =>
                    openMenu(
                      event,
                      { kind: 'component', id: component.id },
                      component.name
                    )
                  }
                >
                  <div className="assembly-row-line">
                    {isRenaming('component', component.id) ? (
                      <AssemblyNameField
                        value={component.name}
                        label={`Rename ${component.name}`}
                        autoFocus
                        onCommit={(name) =>
                          execute(
                            commandFactories.updateAssemblyComponent(
                              { componentId: component.id, name },
                              'Rename part'
                            )
                          )
                        }
                        onDone={() => setRenaming(null)}
                      />
                    ) : (
                      <button
                        type="button"
                        className="assembly-row-main"
                        aria-expanded={expanded}
                        aria-pressed={selected}
                        title="Ctrl or Command-click to select more than one part"
                        aria-controls={`assembly-details-${component.id}`}
                        onClick={(event) => {
                          // A double-click renames: its second click must
                          // not close the row the first one opened.
                          if (event.detail > 1) return;
                          assemblyRuntime.selectComponent(
                            event.ctrlKey || event.metaKey
                              ? component.id
                              : expanded
                                ? null
                                : component.id,
                            event.ctrlKey || event.metaKey
                          );
                        }}
                        onDoubleClick={() =>
                          setRenaming({ kind: 'component', id: component.id })
                        }
                      >
                        <span className="assembly-row-name">
                          {component.name}
                        </span>
                        {stale ? (
                          <span
                            className="assembly-row-flag"
                            title={stale.title}
                          >
                            <TriangleAlert size={12} aria-hidden="true" />
                            {stale.label}
                          </span>
                        ) : unavailable ? (
                          <span
                            className="assembly-row-flag"
                            title={unavailablePartMessage(
                              document,
                              unavailable
                            )}
                          >
                            <TriangleAlert size={12} aria-hidden="true" />
                            Not built
                          </span>
                        ) : checking ? (
                          checkingStalled ? (
                            <span
                              className="assembly-row-flag"
                              title={checkingNote}
                            >
                              <TriangleAlert size={12} aria-hidden="true" />
                              Not loaded
                            </span>
                          ) : (
                            <span
                              className="assembly-row-value"
                              title={checkingNote}
                            >
                              Checking
                            </span>
                          )
                        ) : role === 'driven' && via ? (
                          <span
                            className="assembly-row-value is-joint"
                            title={via}
                          >
                            {via}
                          </span>
                        ) : role === 'free' ? (
                          <span className="assembly-row-value">Not joined</span>
                        ) : null}
                      </button>
                    )}
                    <button
                      type="button"
                      className="assembly-row-text-action"
                      ref={(button) => {
                        if (
                          button &&
                          focusNewInstance.current === component.id
                        ) {
                          focusNewInstance.current = null;
                          button.focus();
                        }
                      }}
                      aria-label={`Activate ${component.name}`}
                      aria-pressed={expanded}
                      disabled={
                        missing || !!unavailable || !!rowFailed || checking
                      }
                      onClick={() =>
                        assemblyRuntime.selectComponent(component.id)
                      }
                    >
                      {expanded ? 'Active' : 'Activate'}
                    </button>
                    <button
                      type="button"
                      className={`assembly-row-action assembly-row-pin${
                        component.grounded ? ' is-fixed' : ''
                      }`}
                      aria-pressed={component.grounded}
                      aria-label={
                        component.grounded
                          ? `${component.name} is fixed`
                          : `Fix ${component.name} in place`
                      }
                      title={
                        component.grounded ? 'Fixed (G)' : 'Fix in place (G)'
                      }
                      onClick={() => toggleComponentGrounded(app, component.id)}
                    >
                      <Pin size={12} aria-hidden="true" />
                    </button>
                  </div>
                  {expanded ? (
                    <ComponentDetails
                      {...detailProps}
                      component={component}
                      {...(stale ? { staleNote: stale.title } : {})}
                      onInstanceAdded={(id) => {
                        focusNewInstance.current = id;
                        assemblyRuntime.selectComponent(id);
                      }}
                      {...(unavailable ? { unavailable } : {})}
                      {...(checkingNote ? { checking: checkingNote } : {})}
                      {...(bomRowParts?.has(component.id)
                        ? { rowPart: bomRowParts.get(component.id)! }
                        : {})}
                      {...(touch
                        ? {
                            onRename: () =>
                              setRenaming({
                                kind: 'component',
                                id: component.id
                              })
                          }
                        : {})}
                    />
                  ) : null}
                </li>
              );
            })}
          </ul>
          {selectedPair ? (
            <div className="assembly-actions">
              <button
                type="button"
                className="secondary"
                onClick={startGearMesh}
              >
                <Cog size={13} aria-hidden="true" />
                Place selected gears
              </button>
            </div>
          ) : null}
          {addable.length > 0 ? (
            <div
              className="assembly-addable"
              role="group"
              aria-label="Not in the assembly"
            >
              <div className="assembly-addable-head">
                <span>Not in the assembly</span>
                {addable.length > 1 ? (
                  <button
                    type="button"
                    className="assembly-link-button"
                    onClick={() => addParts(addable)}
                  >
                    Add all
                  </button>
                ) : null}
              </div>
              <ul className="assembly-list">
                {addable.map((body) => (
                  <li key={body.bodyId} className="assembly-row is-addable">
                    <div className="assembly-row-line">
                      <span className="assembly-row-main is-static">
                        <span className="assembly-row-name">{body.name}</span>
                      </span>
                      <button
                        type="button"
                        className="assembly-add-button"
                        aria-label={`Add ${body.name}`}
                        onClick={() => addParts([body])}
                      >
                        <Plus size={12} aria-hidden="true" />
                        Add
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </Section>

        <Section
          title="Joints"
          count={set.joints.length}
          shown={shows('joints')}
          action={
            set.components.length >= 2 ? (
              <span className="assembly-section-actions">
                {/* Only while a part can still move. With no joints yet the
                    section below offers it as Make it move, and a compact
                    page keeps its own. */}
                {!sections &&
                set.joints.length > 0 &&
                motionUnavailable === null ? (
                  <button
                    type="button"
                    className="assembly-link-button"
                    title="Make another part slide or turn"
                    onClick={startMotionSetup}
                  >
                    <MoveVertical size={12} aria-hidden="true" />
                    Make it move
                  </button>
                ) : null}
                <button
                  ref={addJoint}
                  type="button"
                  className="assembly-link-button"
                  onClick={openJointTool}
                >
                  <Plus size={12} aria-hidden="true" />
                  Add
                </button>
              </span>
            ) : null
          }
        >
          {gearCount >= 2 ? (
            <div className="assembly-actions">
              <button
                type="button"
                className="secondary"
                onClick={startGearMesh}
              >
                <Cog size={13} aria-hidden="true" />
                Place gears
              </button>
            </div>
          ) : null}
          {set.joints.length === 0 ? (
            set.components.length < 2 ? (
              <p className="assembly-muted">Add a second part to join it.</p>
            ) : (
              <div className="assembly-setup-cta">
                <p className="assembly-muted">
                  Slide or turn one part against a fixed one, and play it.
                </p>
                <button
                  type="button"
                  className="primary"
                  onClick={startMotionSetup}
                >
                  <MoveVertical size={13} aria-hidden="true" />
                  Make it move
                </button>
                <p className="assembly-muted">
                  Or press J to join on picked holes, faces or edges.
                </p>
              </div>
            )
          ) : (
            <ul className="assembly-list">
              {set.joints.map((joint) => {
                const unsolved = solution.unsolved.get(joint.id) ?? null;
                const selected = joint.id === selectedJointId;
                const playing = joint.id === playingJointId;
                const reason = sweepUnavailableReason({
                  kind: joint.kind,
                  limits: coupledJointLimits(set, joint)
                });
                const values = solution.values.get(joint.id) ?? joint.values;
                return (
                  <li
                    key={joint.id}
                    className={`assembly-row${selected ? ' is-selected' : ''}${
                      unsolved ? ' is-unsolved' : ''
                    }`}
                    onContextMenu={(event) =>
                      openMenu(
                        event,
                        { kind: 'joint', id: joint.id },
                        joint.name
                      )
                    }
                  >
                    <div className="assembly-row-line">
                      {isRenaming('joint', joint.id) ? (
                        <AssemblyNameField
                          value={joint.name}
                          label={`Rename ${joint.name}`}
                          autoFocus
                          onCommit={(name) =>
                            execute(
                              commandFactories.updateAssemblyJoint(
                                { jointId: joint.id, name },
                                'Rename joint'
                              )
                            )
                          }
                          onDone={() => setRenaming(null)}
                        />
                      ) : (
                        <button
                          type="button"
                          className="assembly-row-main"
                          aria-expanded={selected}
                          aria-controls={`assembly-details-${joint.id}`}
                          title={JOINT_KIND_META[joint.kind].label}
                          onClick={(event) => {
                            if (event.detail > 1) return;
                            assemblyRuntime.selectJoint(
                              selected ? null : joint.id
                            );
                          }}
                          onDoubleClick={() =>
                            setRenaming({ kind: 'joint', id: joint.id })
                          }
                          onKeyDown={(event) => {
                            if (
                              event.key === 'Delete' ||
                              event.key === 'Backspace'
                            ) {
                              event.preventDefault();
                              deleteJoint(joint.id);
                            }
                          }}
                        >
                          <JointKindIcon kind={joint.kind} />
                          <span className="assembly-row-name">
                            {joint.name}
                          </span>
                          {unsolved ? (
                            <span
                              className="assembly-row-flag"
                              title={unsolvedReasonText(unsolved)}
                            >
                              <TriangleAlert size={12} aria-hidden="true" />
                              {unsolved === 'stale-source'
                                ? 'Stale source'
                                : 'Can’t move'}
                            </span>
                          ) : (
                            <span className="assembly-row-value">
                              {jointValueSummary(
                                joint.kind,
                                values,
                                document.units
                              )}
                            </span>
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        className="assembly-row-action"
                        aria-label={`${playing ? 'Pause' : 'Play'} ${joint.name}`}
                        title={reason ?? (playing ? 'Pause' : 'Play')}
                        disabled={
                          !playing && (reason !== null || unsolved !== null)
                        }
                        onClick={() => toggleJointPlayback(app, joint.id)}
                      >
                        {playing ? (
                          <Pause size={12} aria-hidden="true" />
                        ) : (
                          <Play size={12} aria-hidden="true" />
                        )}
                      </button>
                    </div>
                    {selected ? (
                      <JointDetails
                        {...detailProps}
                        joint={joint}
                        onDelete={() => deleteJoint(joint.id)}
                        {...(touch
                          ? {
                              onRename: () =>
                                setRenaming({ kind: 'joint', id: joint.id })
                            }
                          : {})}
                      />
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </Section>

        <Section title="Make it move" shown={shows('motion')}>
          <div className="assembly-actions">
            <button
              type="button"
              className="secondary"
              title={motionUnavailable ?? 'Make a part slide or turn'}
              aria-disabled={motionUnavailable !== null}
              onClick={() =>
                motionUnavailable
                  ? onStatus(motionUnavailable)
                  : startMotionSetup()
              }
            >
              <MoveVertical size={13} aria-hidden="true" />
              Make it move
            </button>
            {gearCount >= 2 || selectedPair ? (
              <button
                type="button"
                className="secondary"
                onClick={startGearMesh}
              >
                <Cog size={13} aria-hidden="true" />
                Place gears
              </button>
            ) : null}
          </div>
          {motionUnavailable ? (
            <p className="assembly-muted">{motionUnavailable}</p>
          ) : null}
        </Section>

        {set.joints.some(
          (joint) => ASSEMBLY_JOINT_DOFS[joint.kind].length > 0
        ) || set.positions.length > 0 ? (
          <AssemblyPositions
            execute={execute}
            model={model}
            onStatus={onStatus}
            frame={(action, chips) => (
              <Section
                title="Positions"
                count={set.positions.length}
                shown={shows('positions')}
                action={action}
              >
                {chips}
              </Section>
            )}
          />
        ) : null}

        {studies ??
          ((set.studies.length > 0 ||
            set.joints.some(
              (joint) => ASSEMBLY_JOINT_DOFS[joint.kind].length > 0
            )) && (
            <Section
              title="Animations"
              count={set.studies.length}
              shown={shows('studies')}
              action={
                <AddStudyButton
                  assembly={document.assembly}
                  execute={execute}
                />
              }
            >
              <AssemblyStudiesSection
                assembly={document.assembly}
                execute={execute}
              />
            </Section>
          ))}

        {set.components.length > 0 ? (
          <Section
            title="Exploded view"
            count={Object.keys(set.explode?.offsets ?? {}).length}
            shown={shows('explode')}
          >
            <AssemblyExplodedSection
              set={set}
              execute={execute}
              onStatus={onStatus}
            />
          </Section>
        ) : null}

        {checkInterference && set.components.length > 0 ? (
          <Section title="Interference" shown={shows('interference')}>
            <AssemblyInterferenceSection
              document={document}
              check={checkInterference}
              {...(checkInterferenceSweep
                ? { checkSweep: checkInterferenceSweep }
                : {})}
              {...(interferenceRows ? { rows: interferenceRows } : {})}
              {...(onInterferenceCheckStart
                ? { onCheckStart: onInterferenceCheckStart }
                : {})}
              onStatus={onStatus}
            />
          </Section>
        ) : null}

        <Section
          title="Bill of materials"
          count={bom.rows.length}
          shown={shows('bom')}
          action={
            bom.rows.length > 0 ? (
              <button
                type="button"
                className="assembly-link-button"
                aria-label="Download bill of materials as CSV"
                title={
                  bomChecking
                    ? (checkingStalled ??
                      'Available once every configuration a part shows is built')
                    : 'Download as CSV'
                }
                disabled={bomChecking}
                onClick={downloadBom}
              >
                <Download size={12} aria-hidden="true" />
                CSV
              </button>
            ) : null
          }
        >
          {bom.rows.length === 0 ? (
            <p className="assembly-muted">No parts to list.</p>
          ) : (
            <ul className="assembly-list" aria-label="Bill of materials">
              {bomTable.rows.map((row) => {
                // A part picked on the model lights up its row; a click on
                // the row picks every instance it counts.
                const picked = row.componentIds.filter((id) =>
                  selectedComponentIds.includes(id)
                );
                const all =
                  picked.length === row.componentIds.length &&
                  selectedComponentIds.length === picked.length;
                // Every part it counts waits for its own row's build.
                const checking = assemblyBomRowChecking(row, checkingParts);
                return (
                  <li
                    key={row.item}
                    className={`assembly-row${picked.length > 0 ? ' is-selected' : ''}`}
                  >
                    <div
                      className="assembly-row-line"
                      title={[
                        row.cells.instances,
                        row.cells.material,
                        row.cells.total_mass_kg
                          ? `${row.cells.total_mass_kg} kg in total`
                          : ''
                      ]
                        .filter(Boolean)
                        .join('\n')}
                    >
                      <button
                        type="button"
                        className="assembly-row-main"
                        aria-pressed={all}
                        aria-label={`Item ${row.cells.item}: ${row.cells.part}, quantity ${row.cells.quantity}${
                          row.cells.material ? `, ${row.cells.material}` : ''
                        }${
                          checking
                            ? ', checking'
                            : row.status === 'missing'
                              ? ', missing'
                              : ''
                        }`}
                        onClick={() =>
                          assemblyRuntime.selectComponents(
                            all ? [] : row.componentIds
                          )
                        }
                      >
                        <span className="assembly-row-item" aria-hidden="true">
                          {row.cells.item}
                        </span>
                        <span className="assembly-row-name">
                          {row.cells.part}
                        </span>
                        {row.status === 'missing' &&
                          (checking ? (
                            <span
                              className="assembly-row-value"
                              title="Its configuration is still being built; the part is listed once it is"
                            >
                              Checking
                            </span>
                          ) : (
                            <span
                              className="assembly-row-flag"
                              title="The part's body cannot be found"
                            >
                              <TriangleAlert size={12} aria-hidden="true" />
                              Missing
                            </span>
                          ))}
                        <span
                          className="assembly-row-value"
                          aria-label={`Quantity ${row.cells.quantity}`}
                        >
                          &times;{row.cells.quantity}
                        </span>
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Section>
      </div>
      {menu ? (
        <ContextMenu
          menu={menu}
          onSelect={runMenu}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </>
  );
}
