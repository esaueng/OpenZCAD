import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject
} from 'react';
import { createPortal } from 'react-dom';
import {
  DiamondPlus,
  Pause,
  Play,
  Plus,
  SkipBack,
  StepBack,
  StepForward,
  Trash2,
  X
} from 'lucide-react';
import { commandFactories, type AnyCommand } from '@openzcad/command-system';
import {
  evaluateTrack,
  type AssemblyCouplingEnd,
  type AssemblyMotionStudy,
  type AssemblySet,
  type AssemblyTrack,
  type UnitSystem
} from '@openzcad/shared';
import {
  EXPRESSION_FIELD_PROPS,
  numberKeyboard,
  readTypedNumber
} from '../../lib/typedNumber';
import { useTypedRefusal } from '../typedRefusal';
import { unitSymbol } from '../../lib/assembly/assemblyUi';
import { PlaybackControl } from './PlaybackControl';
import {
  MotionStudyExport,
  type MotionStudyExportTarget
} from './MotionStudyExport';
import { useStageFootClaim } from '../../hooks/useStageFootClaim';
import { useMenuKeyboard } from '../../lib/useMenuKeyboard';
import {
  assemblyRuntime,
  getAssemblyRuntime,
  registerStudyPoseSink,
  subscribeAssemblyRuntime,
  useAssemblyRuntime
} from '../../lib/assembly/assemblyRuntime';
import {
  addTrack,
  currentJointValue,
  deleteKey,
  dofName,
  dofUnit,
  formatDofValue,
  formatKeyTime,
  formatStudyTime,
  keyIndexAt,
  keyPoseAt,
  loopKeyPose,
  keyValueY,
  moveKey,
  nextKeyTime,
  overriddenTracks,
  previousKeyTime,
  removeTrack,
  rulerTicks,
  setKeyAt,
  setStudyDuration,
  shownJointValues,
  UndrivenPoseError,
  studyError,
  trackCurvePoints,
  untrackedMotions,
  updateKey
} from '../../lib/assembly/motionStudy';
import {
  loopStudyContext,
  loopStudyPose,
  shownAssemblyDocument,
  studyKeyLoopRefusal,
  studyLoopBlocks,
  subscribeShownAssemblyDocument
} from '../../lib/assembly/loopDrive';
import { trackReadouts } from '../../lib/assembly/motionTrackReadout';

export interface MotionStudyTimelineProps {
  /** The open document's assembly section. */
  assembly: AssemblySet | undefined;
  /** Runs one undoable command; false when it was refused. */
  execute(command: AnyCommand): boolean;
  /** After the timeline closed the study (it deselects it itself). */
  onClose?(): void;
  /** Plays and scrubs, but offers no edits. */
  readOnly?: boolean;
  /**
   * Floats as an island across the stage's bottom lane (between the docks)
   * instead of filling the container the layout gives it.
   */
  floating?: boolean;
  /** The document's unit: a slide's values are in it. */
  lengthUnit?: UnitSystem;
  /**
   * Touch (U12 slice 8): buttons for the previous and next key, which a
   * keyboard reaches with [ and ], beside Play.
   */
  touch?: boolean;
  animationExport?: MotionStudyExportTarget;
}

const SPEEDS = [0.5, 1, 2] as const;

interface KeySelection {
  trackIndex: number;
  keyIndex: number;
}

interface KeyDrag extends KeySelection {
  pointerId: number;
  startX: number;
  lane: HTMLElement;
  moved: boolean;
  draft: AssemblyMotionStudy | null;
}

/** Seconds under a client x over a lane or the ruler. */
function timeAt(element: HTMLElement, clientX: number, durationS: number) {
  const rect = element.getBoundingClientRect();
  if (!(rect.width > 0)) return 0;
  const u = (clientX - rect.left) / rect.width;
  return Math.min(durationS, Math.max(0, u * durationS));
}

/**
 * Touch (U12 slice 8): the key on `track` whose diamond is nearest a touch
 * over its lane, and how far off in px. A key's thumb-sized target covers
 * its close neighbours', so the touch, not the topmost target, says which
 * key it meant.
 */
function nearestKey(
  lane: HTMLElement,
  track: AssemblyTrack,
  durationS: number,
  clientX: number,
  clientY: number,
  fallback: number
): { keyIndex: number; distance: number } {
  const rect = lane.getBoundingClientRect();
  if (!(rect.width > 0) || !(durationS > 0))
    return { keyIndex: fallback, distance: 0 };
  let best = fallback;
  let bestDistance = Infinity;
  track.keys.forEach((key, index) => {
    const x =
      rect.left + rect.width * Math.min(1, Math.max(0, key.t / durationS));
    const y = rect.top + (rect.height * keyValueY(track, key.value)) / 100;
    const distance = Math.hypot(clientX - x, clientY - y);
    if (distance < bestDistance) {
      best = index;
      bestDistance = distance;
    }
  });
  return { keyIndex: best, distance: bestDistance };
}

/**
 * Touch: a press on a lane or the ruler waits to see whether it is a tap,
 * a sideways scrub or the page scrolling, and moves the playhead only for
 * the first two.
 */
const TOUCH_SCRUB_SLOP_PX = 6;

/** As far from a key's middle as its own diamond reaches, and a pixel. */
const KEY_DIAMOND_PX = 9;

/** What a new animation needs before Play has anything to show. */
const SET_THE_END = 'Move a part to set where it ends';

function percent(t: number, durationS: number): string {
  return `${(100 * Math.min(1, Math.max(0, t / durationS))).toFixed(3)}%`;
}

/**
 * Where a key stands in its lane. `--key-y` is its height again, as a number:
 * a finger's target is the whole row, however high the key is in it
 * (motion-study.css).
 */
function keyPlace(
  track: AssemblyTrack,
  key: AssemblyTrack['keys'][number],
  durationS: number
): CSSProperties {
  const y = keyValueY(track, key.value);
  return {
    left: percent(key.t, durationS),
    top: `${y}%`,
    '--key-y': y
  } as CSSProperties;
}

function capture(element: HTMLElement, pointerId: number) {
  try {
    element.setPointerCapture?.(pointerId);
  } catch {
    // Synthetic pointers (tests, some pens) have nothing to capture.
  }
}

/** Which parts are not built, as a key: loops through them are open. */
function staleKeyOf(stale: ReadonlySet<string> | undefined): string {
  return JSON.stringify([...(stale ?? [])].sort());
}

/**
 * The edit values that show the study's pose, set by `showAt` or by an
 * edit that paused it there (#2985), and the parts not built then
 * (#3190): other values are an edit over that pose.
 */
let shownPose: ReadonlyMap<string, readonly number[]> | null = null;
let shownStale = '';
function markShown(pose: ReadonlyMap<string, readonly number[]>) {
  shownPose = pose;
  shownStale = staleKeyOf(loopStudyContext().staleComponents);
}

/** Shows the study's pose at `t` with the clock stopped, its loops closed. */
function showAt(set: AssemblySet, study: AssemblyMotionStudy, t: number) {
  assemblyRuntime.setStudyTime(t);
  const pose = loopStudyPose(set, study, t);
  markShown(pose.overrides);
  assemblyRuntime.setOverrides(pose.overrides, pose.drivers, [], pose.notice);
}

/** Whether focus is in a text field, whose typed value is not yet kept. */
function typing(): boolean {
  const active = document.activeElement;
  return (
    active instanceof HTMLTextAreaElement ||
    (active instanceof HTMLInputElement && active.type === 'text')
  );
}

/**
 * AS07 motion study timeline: the bottom dock the Assemble workspace shows
 * while a study is selected. One compact transport row, a ruler, and one
 * row per joint motion with its value curve and keys. While it is open,
 * moving a part (a viewport drag or the joint's value) keys the new pose at
 * the playhead instead of saving the rest pose. Every edit is one
 * `assembly.study.set` command; playing and scrubbing only move the
 * runtime's transient values and are never saved. Its shortcuts (Space,
 * K, [ and ], Delete) act only while focus is inside it.
 */
export function MotionStudyTimeline({
  assembly,
  execute,
  onClose,
  readOnly = false,
  floating = false,
  lengthUnit = 'mm',
  touch = false,
  animationExport
}: MotionStudyTimelineProps) {
  const selectedStudyId = useAssemblyRuntime((s) => s.selectedStudyId);
  const studyTimeS = useAssemblyRuntime((s) => s.studyTimeS);
  const playback = useAssemblyRuntime((s) => s.playback);
  // AS09: a loop the study holds at a stop, or a loop edit that stopped.
  const loopNotice = useAssemblyRuntime((s) => s.loopNotice);
  const saved = assembly?.studies.find((s) => s.id === selectedStudyId);
  // The parts the viewport builds (read through loopStudyContext) change
  // after it renders, without this timeline's props changing: a pinned
  // row that builds a coupled gear must re-mark its tracks (#2297).
  useSyncExternalStore(
    subscribeShownAssemblyDocument,
    shownAssemblyDocument,
    shownAssemblyDocument
  );
  const stale = loopStudyContext().staleComponents;
  const staleKey = staleKeyOf(stale);
  // Whether the parts show the study's pose with nothing over it: no
  // drag, slider step or player preview (#3190).
  const poseShown = useAssemblyRuntime(
    (s) => s.editOverrides === shownPose && s.preview === null
  );
  const [focusLeft, setFocusLeft] = useState(0);

  const [speed, setSpeed] = useState<number>(1);
  const [selection, setSelection] = useState<KeySelection | null>(null);
  const [selectedTrack, setSelectedTrack] = useState<number | null>(null);
  const [draft, setDraft] = useState<AssemblyMotionStudy | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const addButtonRef = useRef<HTMLButtonElement | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const dragRef = useRef<KeyDrag | null>(null);
  const scrubRef = useRef<number | null>(null);
  /** Touch: a lane press not yet known to be a tap or a scrub. */
  const pendingScrubRef = useRef<{
    pointerId: number;
    x: number;
    y: number;
    /** Pressed beside this key's diamond: a tap there picks the key. */
    key?: KeySelection;
  } | null>(null);
  /** Touch: the key the last press on a key meant, for its click. */
  const pressedKeyRef = useRef<KeySelection | null>(null);

  const setRef = useRef(assembly);
  setRef.current = assembly;

  const playing =
    playback?.kind === 'study' && playback.studyId === selectedStudyId;
  const studyKey = useMemo(() => (saved ? JSON.stringify(saved) : ''), [saved]);
  // What else the shown pose depends on (AS09): joints, their limits and
  // saved values, couplings and grounding. A changed limit re-solves it.
  const poseKey = useMemo(
    () =>
      assembly
        ? JSON.stringify([
            assembly.joints,
            assembly.couplings,
            assembly.components
          ])
        : '',
    [assembly]
  );
  // The loops the study keys on one motion (AS09 slice 4): a loop through
  // a part that is not built is not one.
  const drivenLoops = useMemo(
    () => (assembly ? studyLoopBlocks(assembly) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [assembly, staleKey]
  );

  // Paused, the parts show the study at the playhead: on open, after every
  // edit, and when playback ends. Keyed on the study's content, so a pose
  // committed from the viewport is not overwritten until the study changes.
  const shownForRef = useRef({
    studyKey,
    poseKey,
    playing,
    editPause: getAssemblyRuntime().studyEditPause
  });
  useEffect(() => {
    const runtime = getAssemblyRuntime();
    const before = shownForRef.current;
    shownForRef.current = {
      studyKey,
      poseKey,
      playing,
      editPause: runtime.studyEditPause
    };
    const set = setRef.current;
    if (!set || !saved || playing) return;
    // Playback an edit paused (a joint's slider step, #2985) already shows
    // the study's pose there with the edit over it: showing the study
    // again would drop the edit before it commits. Its commit keys it, and
    // the changed study is then shown. Playback that ended any other way
    // (Pause, a viewport drag, a Once study's end) shows the study here.
    if (
      before.playing &&
      before.studyKey === studyKey &&
      before.poseKey === poseKey &&
      runtime.studyEditPause !== before.editPause
    )
      return;
    const t = Math.min(runtime.studyTimeS, saved.durationS);
    showAt(set, saved, t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studyKey, poseKey, playing]);

  // An edit that pauses playback shows the study's pose under it: a drag
  // cancelled puts that pose back.
  useEffect(() => {
    let pause = getAssemblyRuntime().studyEditPause;
    return subscribeAssemblyRuntime(() => {
      const runtime = getAssemblyRuntime();
      if (runtime.studyEditPause === pause) return;
      pause = runtime.studyEditPause;
      markShown(runtime.editOverrides);
    });
  }, []);

  // Paused, a part that builds (or stops building) changes the loops the
  // shown pose closes: it is solved again with them (#3190). Not over an
  // edit (a drag, a slider step, a preview), which its commit keys, nor
  // while a field has focus, whose typed value a new pose would replace:
  // once that ends (a cancelled drag, focus leaving) it is solved then.
  useEffect(() => {
    const set = setRef.current;
    if (!set || !saved || playing || !poseShown || staleKey === shownStale)
      return;
    if (typing()) {
      const retry = () => setFocusLeft((n) => n + 1);
      document.addEventListener('focusout', retry, { once: true });
      // A field removed with focus in it need not send a focusout.
      const check = setInterval(() => {
        if (!typing()) retry();
      }, 250);
      return () => {
        document.removeEventListener('focusout', retry);
        clearInterval(check);
      };
    }
    showAt(
      set,
      saved,
      Math.min(getAssemblyRuntime().studyTimeS, saved.durationS)
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [staleKey, playing, poseShown, focusLeft]);

  // A study removed under the timeline (undo, another tab) closes it.
  useEffect(() => {
    if (selectedStudyId && assembly && !saved) {
      assemblyRuntime.stop();
      assemblyRuntime.selectStudy(null);
    }
  }, [selectedStudyId, assembly, saved]);

  // Leaving drops playback and the transient pose: parts return to their
  // saved values.
  useEffect(() => () => assemblyRuntime.stop(), []);

  // Moving a part keys it at the playhead. Read through refs so the sink
  // registered once always sees the latest study and handlers.
  const poseRef = useRef<
    (
      values: Record<string, number[]>,
      drivers: readonly AssemblyCouplingEnd[]
    ) => boolean
  >(() => false);
  useEffect(() => {
    if (readOnly) return;
    registerStudyPoseSink((values, drivers) =>
      poseRef.current(values, drivers)
    );
    return () => registerStudyPoseSink(null);
  }, [readOnly]);

  // A selection that no longer exists (key deleted elsewhere) clears.
  useEffect(() => {
    if (
      selection &&
      !saved?.tracks[selection.trackIndex]?.keys[selection.keyIndex]
    )
      setSelection(null);
    if (selectedTrack !== null && !saved?.tracks[selectedTrack])
      setSelectedTrack(null);
  }, [saved, selection, selectedTrack]);

  // Floating over the stage, the timeline publishes its height to the
  // viewer area, which lifts the notice lane above it: "New motion study
  // Motion 1 added." sat on the first track (I7).
  const timelineRef = useRef<HTMLElement | null>(null);
  // A key's fields come first in the swiped row: show them as it is picked.
  const stripRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (selection && stripRef.current) stripRef.current.scrollLeft = 0;
  }, [selection]);
  const timelineShown = Boolean(assembly && saved);
  useLayoutEffect(() => {
    const element = timelineRef.current;
    const viewer = element?.closest<HTMLElement>('.viewer-area');
    if (!floating || !timelineShown || !element || !viewer) return;
    const measure = () => {
      viewer.style.setProperty(
        '--motion-timeline-h',
        `${Math.ceil(element.getBoundingClientRect().height)}px`
      );
    };
    measure();
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(measure);
    observer?.observe(element);
    return () => {
      observer?.disconnect();
      viewer.style.removeProperty('--motion-timeline-h');
    };
  }, [floating, timelineShown]);
  // The ruler's times are as far apart as its width lets them be read.
  const rulerRef = useRef<HTMLDivElement | null>(null);
  const [rulerWidth, setRulerWidth] = useState(0);
  useLayoutEffect(() => {
    const element = rulerRef.current;
    if (!timelineShown || !element) return;
    const measure = () => setRulerWidth(element.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [timelineShown]);
  const heldWidths = useWidthsHeldByPress(timelineRef);
  // On a narrow stage Assemble's sidebar stands above the timeline, not
  // beside it, and ends above it rather than over Play (UX-003).
  useStageFootClaim(
    timelineRef,
    '--motion-timeline-claim',
    floating && timelineShown
  );

  if (!assembly || !saved) {
    poseRef.current = () => false;
    return null;
  }
  const set = assembly;
  const base: AssemblyMotionStudy = saved;
  const study = draft ?? saved;
  const duration = study.durationS;
  const t = Math.min(studyTimeS, duration);
  const ticks = rulerTicks(duration, rulerWidth);
  const jointById = new Map(set.joints.map((j) => [j.id, j]));
  const untracked = untrackedMotions(set, saved, drivenLoops);
  // #2155: what each joint is solved to at the playhead, from the pose the
  // parts show there: the saved study's (loops closed, limits applied).
  // Keyed by motion, not row: a draft's rows need not line up with the
  // saved study's (a track removed mid-drag).
  const readouts = new Map(
    trackReadouts(set, saved, t, loopStudyPose(set, saved, t), stale).map(
      (readout, index) => {
        const track = saved.tracks[index] as AssemblyTrack;
        return [
          `${track.jointId}/${track.dof}`,
          { readout, keys: JSON.stringify(track.keys) }
        ] as const;
      }
    )
  );
  /** "Gear B" or "Spindle · Slide": how a track is named on its row. */
  function trackName(track: AssemblyTrack): string {
    const joint = jointById.get(track.jointId);
    if (!joint) return 'Missing joint';
    return joint.values.length > 1
      ? `${joint.name} · ${dofName(joint.kind, track.dof)}`
      : joint.name;
  }
  // #2297: a track a coupled joint's track drives over plays nothing while
  // the coupling holds. Its keys are kept for when it is removed, and an
  // edit to them says it changes only those keys.
  // The parts the viewport solves as stale: a coupling through one ties
  // nothing there, so it overrides nothing here.
  const overridden = overriddenTracks(set, study, stale);
  const focusedTrack = selection?.trackIndex ?? selectedTrack;
  const focusedLead =
    focusedTrack === null ? undefined : overridden.get(focusedTrack);
  const overriddenNote =
    focusedLead === undefined
      ? null
      : `Overridden by ${trackName(study.tracks[focusedLead] as AssemblyTrack)} while coupled: edits change only these keys.`;
  const shownNote = note ?? loopNotice?.message ?? overriddenNote;
  const moves = saved.tracks.some((track) => track.keys.length > 1);

  function commit(
    next: AssemblyMotionStudy | null,
    label: string,
    refusal: string
  ): boolean {
    if (readOnly) return false;
    if (!next) {
      setNote(refusal);
      return false;
    }
    const error = studyError(set, next);
    if (error) {
      setNote(error);
      return false;
    }
    // A loop the solver declines is set joint by joint: an edit that
    // leaves it open at a key it changes is refused, as a saved position
    // is (#2892). The parts go back to what the study shows.
    const loopRefusal = studyKeyLoopRefusal(set, base, next);
    if (loopRefusal) {
      setNote(loopRefusal);
      showAt(
        set,
        base,
        Math.min(getAssemblyRuntime().studyTimeS, base.durationS)
      );
      return false;
    }
    setNote(null);
    return execute(commandFactories.setAssemblyStudy({ study: next }, label));
  }

  /**
   * Commits a field outside the timeline that holds a typed value (the
   * joint's value in the details) before the playhead moves, so its blur
   * keys the value at the time it was typed at, never at the new time
   * (#2835). A press on the ruler seeks before the browser moves focus,
   * and a touch tap seeks on release: the field must settle first. True
   * when there was one, whose value may be the study's second key.
   */
  function settleFieldOutside(): boolean {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return false;
    if (timelineRef.current?.contains(active)) return false;
    if (!active.matches('input, textarea, select, [contenteditable="true"]'))
      return false;
    active.blur();
    return true;
  }

  function pause() {
    const at = Math.min(getAssemblyRuntime().studyTimeS, base.durationS);
    assemblyRuntime.stop();
    showAt(set, base, at);
  }

  function play() {
    // With one key a track there is nothing to see: the clock ran over a
    // model that stood still, and read as broken (J52).
    if (!settleFieldOutside() && !moves) return;
    let from = Math.min(getAssemblyRuntime().studyTimeS, base.durationS);
    // From the end every mode would start by wrapping or stopping: restart.
    if (from >= base.durationS - 1e-6) from = 0;
    assemblyRuntime.startStudy(base.id, speed, from);
  }

  function togglePlay() {
    if (playing) pause();
    else play();
  }

  function toStart() {
    settleFieldOutside();
    if (playing) assemblyRuntime.startStudy(base.id, speed, 0);
    else showAt(set, base, 0);
  }

  function seek(at: number) {
    settleFieldOutside();
    // Any motion (this study, or an Animate sweep) yields to the scrub.
    if (getAssemblyRuntime().playback) assemblyRuntime.stop();
    showAt(set, base, Math.min(base.durationS, Math.max(0, at)));
  }

  function changeSpeed(next: number) {
    setSpeed(next);
    // The clock keeps its phase, so Back and forth keeps its direction.
    if (playing) assemblyRuntime.setStudySpeed(next);
  }

  function keyAtPlayhead() {
    if (readOnly) return;
    const runtime = getAssemblyRuntime();
    const at = Math.min(runtime.studyTimeS, base.durationS);
    const targets = selection
      ? [selection.trackIndex]
      : selectedTrack !== null
        ? [selectedTrack]
        : base.tracks.map((_, index) => index);
    if (targets.length === 0) {
      setNote('Add a joint track first.');
      return;
    }
    let next: AssemblyMotionStudy | null = base;
    for (const index of targets) {
      const track = next.tracks[index];
      if (!track) continue;
      const joint = jointById.get(track.jointId);
      // What the part shows now: a pose dragged in the viewport, else the
      // study's own value there. Never a player preview's pose (AS06).
      const value = joint
        ? currentJointValue(
            joint,
            track.dof,
            shownJointValues(set, runtime.editOverrides, runtime.editDrivers)
          )
        : evaluateTrack(track, at);
      next = setKeyAt(next, index, at, value);
      if (!next) break;
    }
    const keyed = next;
    if (
      commit(
        keyed,
        'Key at playhead',
        'This track holds as many keys as it can.'
      )
    ) {
      const only = targets.length === 1 ? targets[0] : undefined;
      const track = only === undefined ? undefined : keyed?.tracks[only];
      setSelection(
        track && only !== undefined
          ? { trackIndex: only, keyIndex: keyIndexAt(track, at) }
          : null
      );
    }
  }

  function keyPose(
    values: Record<string, number[]>,
    // The motions the user moved, as the runtime recorded them.
    drivers: readonly AssemblyCouplingEnd[]
  ): boolean {
    const at = Math.min(getAssemblyRuntime().studyTimeS, base.durationS);
    // A closed loop is keyed on one motion; closure gives the rest (AS09).
    const looped = loopKeyPose(set, base, at, values, drivers, drivenLoops);
    if ('refusal' in looped) {
      setNote(looped.refusal);
      showAt(set, base, at);
      return true;
    }
    let result: ReturnType<typeof keyPoseAt>;
    try {
      result = keyPoseAt(set, base, at, looped.values, looped.drivers);
    } catch (error) {
      // A pose that does not say which coupled part was moved is never
      // guessed at: nothing is keyed, the parts go back, and it is said.
      if (!(error instanceof UndrivenPoseError)) throw error;
      console.error(error);
      setNote('That move was not keyed: it did not say which part was moved.');
      showAt(set, base, at);
      return true;
    }
    const { study: keyed, changed } = result;
    if (!changed) return true;
    if (
      !commit(keyed, 'Key pose', 'This animation holds as many keys as it can.')
    )
      // Refused: the parts go back to what the study shows.
      showAt(set, base, at);
    return true;
  }
  poseRef.current = keyPose;

  function removeSelectedKey() {
    if (readOnly || !selection) return;
    if (
      commit(
        deleteKey(base, selection.trackIndex, selection.keyIndex),
        'Delete key',
        'A track keeps at least one key. Remove the track instead.'
      )
    )
      setSelection(null);
  }

  /** The key `[` or `]` goes to from `at`, or null with none that way. */
  function keyTarget(direction: -1 | 1, at: number): number | null {
    const scope = selection?.trackIndex ?? selectedTrack ?? undefined;
    return direction > 0
      ? nextKeyTime(base, at, scope)
      : previousKeyTime(base, at, scope);
  }

  function jumpKey(direction: -1 | 1) {
    const target = keyTarget(direction, getAssemblyRuntime().studyTimeS);
    if (target !== null) seek(target);
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target as HTMLElement;
    if (target.closest('input, textarea, select, [contenteditable="true"]'))
      return;
    // The open Add track menu keeps its keys, from the timeline and from
    // the workspace behind it: Space there played, Delete there removed
    // whatever the workspace had selected (#2156). Escape closes it below.
    if (target.closest('[role="menu"]') && event.key !== 'Escape') {
      event.stopPropagation();
      return;
    }
    let handled = true;
    if (event.key === ' ') {
      // Buttons other than keys keep Space for their own activation.
      if (
        target.tagName === 'BUTTON' &&
        !target.classList.contains('motion-key')
      )
        return;
      togglePlay();
    } else if (event.key === 'k' || event.key === 'K') keyAtPlayhead();
    else if (event.key === '[') jumpKey(-1);
    else if (event.key === ']') jumpKey(1);
    else if (event.key === 'Delete' || event.key === 'Backspace') {
      if (!selection) return;
      removeSelectedKey();
    } else if (event.key === 'Escape' && addOpen) setAddOpen(false);
    else handled = false;
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  function onScrubDown(event: ReactPointerEvent<HTMLElement>) {
    if (event.button !== 0) return;
    const element = event.currentTarget;
    // A finger on a lane may be starting to scroll the sheet: nothing
    // moves (and playback keeps playing) until it is a tap or a scrub.
    if (touch && event.pointerType !== 'mouse') {
      pendingScrubRef.current = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY
      };
      return;
    }
    scrubRef.current = event.pointerId;
    capture(element, event.pointerId);
    seek(timeAt(element, event.clientX, base.durationS));
  }

  function onScrubMove(event: ReactPointerEvent<HTMLElement>) {
    const pending = pendingScrubRef.current;
    if (pending && pending.pointerId === event.pointerId) {
      const dx = Math.abs(event.clientX - pending.x);
      const dy = Math.abs(event.clientY - pending.y);
      // Still within the slop: it may yet be a tap.
      if (Math.max(dx, dy) < TOUCH_SCRUB_SLOP_PX) return;
      pendingScrubRef.current = null;
      // Mostly up or down: a scroll, whether or not the browser claims it
      // (its pointerup must not count as a tap).
      if (dx <= dy) return;
      scrubRef.current = event.pointerId;
      capture(event.currentTarget, event.pointerId);
    }
    if (scrubRef.current !== event.pointerId) return;
    seek(timeAt(event.currentTarget, event.clientX, base.durationS));
  }

  function onScrubUp(event: ReactPointerEvent<HTMLElement>) {
    const pending = pendingScrubRef.current;
    if (pending && pending.pointerId === event.pointerId) {
      pendingScrubRef.current = null;
      // A tap, if the finger stayed within the slop: the playhead goes
      // where it landed. Anything further was a swipe and moves nothing.
      const dx = Math.abs(event.clientX - pending.x);
      const dy = Math.abs(event.clientY - pending.y);
      if (Math.max(dx, dy) < TOUCH_SCRUB_SLOP_PX) {
        if (pending.key) {
          setSelection(pending.key);
          setSelectedTrack(pending.key.trackIndex);
        } else seek(timeAt(event.currentTarget, pending.x, base.durationS));
      }
    }
    if (scrubRef.current === event.pointerId) scrubRef.current = null;
  }

  function onScrubCancel(event: ReactPointerEvent<HTMLElement>) {
    // The page scrolled instead: the playhead and playback are untouched.
    if (pendingScrubRef.current?.pointerId === event.pointerId)
      pendingScrubRef.current = null;
    if (scrubRef.current === event.pointerId) scrubRef.current = null;
  }

  function onKeyPointerDown(
    event: ReactPointerEvent<HTMLButtonElement>,
    trackIndex: number,
    keyIndex: number
  ) {
    event.stopPropagation();
    if (event.button !== 0) return;
    const lane = event.currentTarget.parentElement;
    const track = base.tracks[trackIndex];
    // On a touch screen a key's target is wider than its diamond
    // (motion-study.css), for a pencil or a trackpad there as well, and lies
    // over the diamonds beside it. A mouse's target is the diamond itself.
    const wide = event.currentTarget.offsetWidth > 2 * KEY_DIAMOND_PX;
    if (lane && track && (touch || wide || event.pointerType === 'touch')) {
      const nearest = nearestKey(
        lane,
        track,
        base.durationS,
        event.clientX,
        event.clientY,
        keyIndex
      );
      keyIndex = nearest.keyIndex;
      pressedKeyRef.current = { trackIndex, keyIndex };
      // It would take the playhead's drag from where a key stands. Beside
      // the diamond a press picks the key, and a drag still scrubs.
      if (!touch && nearest.distance > KEY_DIAMOND_PX) {
        pendingScrubRef.current = {
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          key: { trackIndex, keyIndex }
        };
        capture(lane, event.pointerId);
        return;
      }
    }
    setSelection({ trackIndex, keyIndex });
    setSelectedTrack(trackIndex);
    if (readOnly) return;
    if (!lane) return;
    capture(event.currentTarget, event.pointerId);
    dragRef.current = {
      trackIndex,
      keyIndex,
      pointerId: event.pointerId,
      startX: event.clientX,
      lane,
      moved: false,
      draft: null
    };
  }

  /**
   * A picked key's fields come up in the transport, and in the sheet they push
   * the tracks down: the click of the tap that picked it fell on what had come
   * under the finger, a track's Remove for one. That click is the key's.
   */
  function onClickAfterKey(event: ReactMouseEvent<HTMLElement>) {
    if (pressedKeyRef.current === null || event.detail === 0) return;
    if ((event.target as Element).closest('.motion-key')) return;
    pressedKeyRef.current = null;
    event.preventDefault();
    event.stopPropagation();
  }

  function onKeyPointerMove(event: ReactPointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (!drag.moved && Math.abs(event.clientX - drag.startX) < 3) return;
    drag.moved = true;
    const moved = moveKey(
      base,
      drag.trackIndex,
      drag.keyIndex,
      timeAt(drag.lane, event.clientX, base.durationS)
    );
    if (!moved) return;
    drag.draft = moved.study;
    setDraft(moved.study);
  }

  function onKeyPointerUp(event: ReactPointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDraft(null);
    if (drag.moved && drag.draft)
      commit(drag.draft, 'Move key', 'That key cannot move there.');
  }

  function close() {
    assemblyRuntime.stop();
    assemblyRuntime.selectStudy(null);
    onClose?.();
  }

  const selectedKey = selection
    ? study.tracks[selection.trackIndex]?.keys[selection.keyIndex]
    : undefined;
  const selectedKeyTrack = selection
    ? study.tracks[selection.trackIndex]
    : undefined;
  const selectedKeyJoint = selectedKeyTrack
    ? jointById.get(selectedKeyTrack.jointId)
    : undefined;

  const keyUnit = selectedKeyTrack
    ? unitSymbol(
        dofUnit(selectedKeyJoint?.kind ?? 'revolute', selectedKeyTrack.dof),
        lengthUnit
      )
    : '';

  const keyEditor = selection && selectedKey && selectedKeyTrack && (
    <div
      className="motion-key-editor"
      role="group"
      aria-label="Selected key"
      title={selectedKeyJoint?.name ?? 'Missing joint'}
    >
      <NumberField
        key={`t-${selection.trackIndex}-${selection.keyIndex}-${selectedKey.t}`}
        value={selectedKey.t}
        unit="s"
        disabled={readOnly}
        ariaLabel="Key time in seconds"
        held={heldWidths}
        onCommit={(value) => {
          const moved = moveKey(
            saved,
            selection.trackIndex,
            selection.keyIndex,
            value
          );
          return commit(
            moved?.study ?? null,
            'Move key',
            'Use a time in the animation.'
          );
        }}
      />
      <NumberField
        key={`v-${selection.trackIndex}-${selection.keyIndex}-${selectedKey.value}`}
        value={selectedKey.value}
        unit={keyUnit}
        disabled={readOnly}
        ariaLabel="Key value"
        held={heldWidths}
        onCommit={(value) =>
          commit(
            updateKey(saved, selection.trackIndex, selection.keyIndex, {
              value
            }),
            'Change key value',
            'Use a finite value.'
          )
        }
      />
      <button
        type="button"
        className="motion-toggle"
        aria-pressed={selectedKey.easing === 'ease'}
        title="Ease into this key"
        disabled={readOnly}
        onClick={() =>
          commit(
            updateKey(saved, selection.trackIndex, selection.keyIndex, {
              easing: selectedKey.easing === 'ease' ? 'linear' : 'ease'
            }),
            'Change key easing',
            ''
          )
        }
      >
        Ease
      </button>
      <button
        type="button"
        className="motion-icon-button"
        aria-label="Delete key"
        title={
          selectedKeyTrack.keys.length <= 1
            ? 'A track keeps at least one key'
            : 'Delete key (Delete)'
        }
        disabled={readOnly || selectedKeyTrack.keys.length <= 1}
        onClick={removeSelectedKey}
      >
        <Trash2 size={13} aria-hidden="true" />
      </button>
    </div>
  );

  return (
    <section
      className={
        floating
          ? 'motion-timeline motion-timeline-floating'
          : 'motion-timeline'
      }
      ref={timelineRef}
      aria-label={`Animation ${saved.name}`}
      tabIndex={0}
      onPointerDownCapture={() => {
        pressedKeyRef.current = null;
      }}
      onClickCapture={onClickAfterKey}
      onKeyDown={onKeyDown}
    >
      <div className="motion-timeline-transport">
        {/* One row that a finger swipes along beside a phone's Assembly
            panel; elsewhere its controls stand in the transport itself. */}
        <div className="motion-transport-strip" ref={stripRef}>
          <button
            type="button"
            className="motion-icon-button"
            aria-label="Back to start"
            title="Back to start"
            onClick={toStart}
          >
            <SkipBack size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="motion-play"
            aria-label={playing ? 'Pause' : 'Play'}
            aria-disabled={!playing && !moves}
            title={
              playing ? 'Pause (Space)' : moves ? 'Play (Space)' : SET_THE_END
            }
            onClick={togglePlay}
          >
            {playing ? (
              <Pause size={14} aria-hidden="true" />
            ) : (
              <Play size={14} aria-hidden="true" />
            )}
          </button>
          {touch ? (
            <>
              <button
                type="button"
                className="motion-icon-button"
                aria-label="Previous key"
                title="Previous key ([)"
                disabled={keyTarget(-1, studyTimeS) === null}
                onClick={() => jumpKey(-1)}
              >
                <StepBack size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="motion-icon-button"
                aria-label="Next key"
                title="Next key (])"
                disabled={keyTarget(1, studyTimeS) === null}
                onClick={() => jumpKey(1)}
              >
                <StepForward size={14} aria-hidden="true" />
              </button>
            </>
          ) : null}
          <span className="motion-time" aria-label="Playhead">
            {formatStudyTime(t)}
          </span>
          <span className="motion-time-of" aria-hidden="true">
            /
          </span>
          <NumberField
            key={`duration-${saved.durationS}`}
            value={saved.durationS}
            unit="s"
            disabled={readOnly}
            ariaLabel="Duration in seconds"
            held={heldWidths}
            onCommit={(value) => {
              const next = setStudyDuration(saved, value);
              const done = commit(
                next,
                'Change motion duration',
                'Use a duration above 0 s and up to an hour that leaves room for every key.'
              );
              if (done && getAssemblyRuntime().studyTimeS > value) seek(value);
              return done;
            }}
          />
          <span className="motion-playback">
            <PlaybackControl
              mode={saved.playback}
              disabled={readOnly}
              onModeChange={(playback) =>
                commit({ ...saved, playback }, 'Change motion playback', '')
              }
            />
          </span>
          <button
            type="button"
            className="motion-speed"
            aria-label={`Speed ${speed}×`}
            title="Playback speed"
            onClick={() =>
              changeSpeed(
                SPEEDS[
                  ((SPEEDS as readonly number[]).indexOf(speed) + 1) %
                    SPEEDS.length
                ]!
              )
            }
          >
            {speed}×
          </button>

          {animationExport && (
            <MotionStudyExport
              key={studyKey}
              assembly={set}
              study={saved}
              target={animationExport}
            />
          )}

          {!touch && keyEditor}

          {!shownNote && !selection && study.tracks.length === 0 && (
            <span className="motion-timeline-hint">Add a joint to animate</span>
          )}
          {/* While a study is open, moving a part or typing a joint value
              keys it at the playhead instead of changing the rest pose: say
              so the whole time, not only before the first key (review I59). */}
          {!shownNote &&
            !selection &&
            !readOnly &&
            !playing &&
            study.tracks.length > 0 && (
              <span className="motion-timeline-recording">
                <span className="motion-recording-dot" aria-hidden="true" />
                <span className="motion-recording-text">
                  {moves
                    ? `Recording keys at ${formatStudyTime(t)} s`
                    : `${SET_THE_END} · recording at ${formatStudyTime(t)} s`}
                </span>
              </span>
            )}
        </div>
        {shownNote && (
          <span className="motion-timeline-note" role="status">
            {shownNote}
          </span>
        )}
        {!readOnly && (
          <button
            type="button"
            className="motion-icon-button motion-timeline-end"
            aria-label="Key at playhead"
            title={
              selection || selectedTrack !== null
                ? 'Key the selected track here (K)'
                : 'Key every track here (K)'
            }
            disabled={saved.tracks.length === 0}
            onClick={keyAtPlayhead}
          >
            <DiamondPlus size={14} aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          className={
            readOnly
              ? 'motion-icon-button motion-timeline-end'
              : 'motion-icon-button'
          }
          aria-label="Close animation"
          title="Close"
          onClick={close}
        >
          <X size={14} aria-hidden="true" />
        </button>
        {/* The sheet has a line for a picked key's fields, under Key and Close:
            read and tabbed in that order too. */}
        {touch && keyEditor}
      </div>

      <div className="motion-timeline-grid">
        <div className="motion-track-label motion-ruler-label">
          {!readOnly && untracked.length > 0 && (
            <div className="motion-track-add">
              <button
                ref={addButtonRef}
                type="button"
                className="motion-icon-button motion-track-add-button"
                aria-label="Add track"
                aria-haspopup="menu"
                aria-expanded={addOpen}
                title="Animate another joint motion"
                onClick={() => setAddOpen((open) => !open)}
              >
                <Plus size={12} aria-hidden="true" />
              </button>
              {addOpen && (
                <TrackMenu
                  anchorRef={addButtonRef}
                  floating={floating}
                  onClose={() => setAddOpen(false)}
                >
                  {untracked.map(({ joint, dof }) => (
                    <button
                      key={`${joint.id}/${dof}`}
                      type="button"
                      role="menuitem"
                      className="motion-track-menu-item"
                      onClick={() => {
                        setAddOpen(false);
                        // The edit pose, never a player preview's (AS06).
                        const runtime = getAssemblyRuntime();
                        const value = currentJointValue(
                          joint,
                          dof,
                          shownJointValues(
                            set,
                            runtime.editOverrides,
                            runtime.editDrivers
                          )
                        );
                        if (
                          commit(
                            addTrack(set, saved, joint.id, dof, value),
                            'Add motion track',
                            'This animation cannot take another track.'
                          )
                        )
                          setSelectedTrack(saved.tracks.length);
                      }}
                    >
                      {joint.values.length > 1
                        ? `${joint.name} · ${dofName(joint.kind, dof)}`
                        : joint.name}
                      <span className="motion-track-menu-unit">
                        {unitSymbol(dofUnit(joint.kind, dof), lengthUnit)}
                      </span>
                    </button>
                  ))}
                </TrackMenu>
              )}
            </div>
          )}
        </div>
        <div
          className="motion-ruler"
          data-testid="motion-ruler"
          ref={rulerRef}
          onPointerDown={onScrubDown}
          onPointerMove={onScrubMove}
          onPointerUp={onScrubUp}
          onPointerCancel={onScrubCancel}
        >
          {ticks.map((tick) => (
            <span
              key={tick.t}
              className={`motion-tick${tick.label ? ' motion-tick-major' : ''}${tick.end ? ' motion-tick-end' : ''}`}
              style={{ left: percent(tick.t, duration) }}
            >
              {tick.label && (
                <span className="motion-tick-label">{tick.label}</span>
              )}
            </span>
          ))}
          <span
            className="motion-playhead"
            style={{ left: percent(t, duration) }}
          />
        </div>

        {study.tracks.map((track, trackIndex) => {
          const joint = jointById.get(track.jointId);
          const kind = joint?.kind ?? 'revolute';
          const unit = dofUnit(kind, track.dof);
          const name = trackName(track);
          const rowSelected = selectedTrack === trackIndex;
          const leadIndex = overridden.get(trackIndex);
          const leadName =
            leadIndex === undefined
              ? null
              : trackName(study.tracks[leadIndex] as AssemblyTrack);
          // A key drag's draft is not shown until it lands: the track it
          // changes reads its keys alone; the others keep their readout.
          const shown = readouts.get(`${track.jointId}/${track.dof}`);
          const readout =
            shown && (!draft || JSON.stringify(track.keys) === shown.keys)
              ? shown.readout
              : undefined;
          const requested = readout?.requested ?? evaluateTrack(track, t);
          const authored = formatDofValue(requested, unit, lengthUnit);
          // #2155: a limit tightened after keying, or a loop's reach, holds
          // the joint short of its keys. The row reads the solved value and
          // says so; the keys keep what was authored. An overridden track's
          // lead sets it.
          const solved =
            !leadName && readout?.limit
              ? formatDofValue(readout.solved, unit, lengthUnit)
              : authored;
          // Held short by less than the row shows: one value.
          const limit = solved === authored ? null : (readout?.limit ?? null);
          return (
            <div
              key={`${track.jointId}/${track.dof}`}
              className="motion-track"
              role="group"
              aria-label={`Track ${name}`}
            >
              <div
                className={[
                  'motion-track-label',
                  rowSelected ? 'motion-track-label-selected' : '',
                  leadName ? 'motion-track-label-overridden' : ''
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                <span className="motion-track-heading">
                  <button
                    type="button"
                    className="motion-track-name"
                    aria-pressed={rowSelected}
                    title="Select this track (K keys it alone)"
                    onClick={() => {
                      setSelection(null);
                      setSelectedTrack(rowSelected ? null : trackIndex);
                    }}
                  >
                    {name}
                  </button>
                  {leadName && (
                    <span
                      className="motion-track-overridden"
                      title={`${name} is coupled to ${leadName}, whose track drives them both. These keys are kept and take effect if the coupling is removed.`}
                    >
                      Overridden by {leadName}
                    </span>
                  )}
                </span>
                <span
                  className="motion-track-value"
                  title={
                    leadName
                      ? `This track's keys give ${authored} here; ${leadName} sets the joint.`
                      : limit === 'held'
                        ? `Held at ${solved} by the parts it moves with: the keys ask for ${authored} here and are kept.`
                        : limit
                          ? `Held at its ${limit}imum, ${solved}: the keys ask for ${authored} here and are kept.`
                          : undefined
                  }
                >
                  {solved}
                  {limit && (
                    <>
                      <span className="motion-track-limit">
                        {limit === 'held' ? ' held' : ` at ${limit}`}
                      </span>
                      <span className="visually-hidden">
                        , requested {authored}
                      </span>
                    </>
                  )}
                </span>
                {!readOnly && (
                  <button
                    type="button"
                    className="motion-track-remove"
                    aria-label={`Remove track ${name}`}
                    title="Remove track"
                    onClick={() => {
                      if (
                        commit(
                          removeTrack(saved, trackIndex),
                          'Remove motion track',
                          ''
                        )
                      ) {
                        setSelection(null);
                        setSelectedTrack(null);
                      }
                    }}
                  >
                    <X size={11} aria-hidden="true" />
                  </button>
                )}
              </div>
              <div
                className={
                  leadName
                    ? 'motion-lane motion-lane-overridden'
                    : 'motion-lane'
                }
                data-testid={`motion-lane-${trackIndex}`}
                onPointerDown={onScrubDown}
                onPointerMove={onScrubMove}
                onPointerUp={onScrubUp}
                onPointerCancel={onScrubCancel}
              >
                <svg
                  className="motion-curve"
                  viewBox="0 0 1000 100"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  <polyline points={trackCurvePoints(track, duration)} />
                </svg>
                {track.keys.map((key, keyIndex) => {
                  const selected =
                    selection?.trackIndex === trackIndex &&
                    selection.keyIndex === keyIndex;
                  return (
                    <button
                      key={keyIndex}
                      type="button"
                      className={
                        selected
                          ? 'motion-key motion-key-selected'
                          : 'motion-key'
                      }
                      style={keyPlace(track, key, duration)}
                      aria-pressed={selected}
                      aria-label={`Key at ${formatKeyTime(key.t)} s, ${formatDofValue(key.value, unit, lengthUnit)}`}
                      onPointerDown={(event) =>
                        onKeyPointerDown(event, trackIndex, keyIndex)
                      }
                      onPointerMove={onKeyPointerMove}
                      onPointerUp={onKeyPointerUp}
                      onPointerCancel={onKeyPointerUp}
                      onClick={(event) => {
                        // A tap selects the key its press meant (touch);
                        // Enter or Space, this one.
                        const pressed = pressedKeyRef.current;
                        pressedKeyRef.current = null;
                        const meant =
                          pressed && event.detail > 0
                            ? pressed
                            : { trackIndex, keyIndex };
                        setSelection(meant);
                        setSelectedTrack(meant.trackIndex);
                      }}
                    />
                  );
                })}
                <span
                  className="motion-playhead"
                  style={{ left: percent(t, duration) }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/**
 * Add track's joint motions (#2156). The floating timeline's track grid
 * scrolls, so a menu drawn inside it was clipped above the button and the
 * toolbar took the click at its options. There it is portalled and fixed
 * to the window: above the button where it fits, else below, inside the
 * window. React still bubbles its keys to the timeline, whose Escape
 * closes it. The compact sheet keeps it in the page's flow.
 */
function TrackMenu({
  anchorRef,
  floating,
  onClose,
  children
}: {
  anchorRef: RefObject<HTMLButtonElement | null>;
  floating: boolean;
  onClose(): void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [at, setAt] = useState<{ x: number; y: number; h: number } | null>(
    null
  );
  // Safari does not focus a clicked button, so the menu keyboard would
  // record the body and Escape return focus nowhere: start from Add track.
  // Layout effects run before the hook's.
  useLayoutEffect(() => {
    if (!ref.current?.contains(document.activeElement))
      anchorRef.current?.focus({ preventScroll: true });
  }, [anchorRef]);
  useMenuKeyboard(ref);
  useLayoutEffect(() => {
    if (!floating) return;
    const place = () => {
      const anchor = anchorRef.current?.getBoundingClientRect();
      const element = ref.current;
      if (!anchor || !element) return;
      const menu = element.getBoundingClientRect();
      // Its whole height, not the height a short window held it to.
      const full = Math.min(
        240,
        element.scrollHeight + element.offsetHeight - element.clientHeight
      );
      const above = anchor.top - 10;
      const below = window.innerHeight - anchor.bottom - 10;
      // Above where it fits, else below; else the roomier side, scrolling,
      // never over the button that closes it.
      const up = full <= above || (full > below && above >= below);
      const h = Math.max(0, Math.min(full, up ? above : below));
      setAt({
        x: Math.max(
          8,
          Math.min(anchor.left, window.innerWidth - menu.width - 8)
        ),
        y: up ? anchor.top - 2 - h : anchor.bottom + 2,
        h
      });
    };
    place();
    // The grid scrolls the button under it; follow it.
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [anchorRef, floating]);
  useEffect(() => {
    if (!floating) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        !ref.current?.contains(target) &&
        !anchorRef.current?.contains(target)
      )
        onClose();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [anchorRef, floating, onClose]);
  const menu = (
    <div
      ref={ref}
      className="motion-track-menu oz-popover oz-menu"
      role="menu"
      aria-label="Joint motions"
      tabIndex={-1}
      // Placed before the first paint; never hidden meanwhile, which would
      // refuse the focus the menu keyboard gives it.
      style={
        floating && at ? { left: at.x, top: at.y, maxHeight: at.h } : undefined
      }
      // The menu keyboard focuses without scrolling: End reached an option
      // below the menu's scroll (#2156).
      onFocus={(event) => {
        if (event.target !== event.currentTarget)
          event.target.scrollIntoView?.({ block: 'nearest' });
      }}
      onKeyDown={(event) => {
        // Last in the document, Tab would leave for the page's end: leave
        // from the button instead, as when the menu sat beside it.
        if (!floating || event.key !== 'Tab') return;
        anchorRef.current?.focus({ preventScroll: true });
        onClose();
      }}
    >
      {children}
    </div>
  );
  return floating ? createPortal(menu, document.body) : menu;
}

/** Well past the blur and the click that a finger's lift brings. */
const PRESS_SETTLE_MS = 350;

/**
 * The widths of `region`'s number fields, in characters by label, from the
 * press that takes the focus out of one until that press has been a click.
 * What was typed is kept in between, and may be rewritten ("0001" is 1): a
 * field that followed it there would move the control from under the pointer.
 */
function useWidthsHeldByPress(
  region: RefObject<HTMLElement | null>
): ReadonlyMap<string, number> | null {
  const [held, setHeld] = useState<ReadonlyMap<string, number> | null>(null);
  useEffect(() => {
    let settle = 0;
    const press = (event: PointerEvent) => {
      // A second press keeps what the first held, too.
      window.clearTimeout(settle);
      const typed = document.activeElement;
      if (
        typed === event.target ||
        !typed?.matches('.motion-number-input') ||
        !region.current?.contains(typed)
      )
        return;
      const shown = new Map(
        Array.from(
          region.current.querySelectorAll<HTMLInputElement>(
            '.motion-number-input'
          ),
          (input) => [input.getAttribute('aria-label')!, input.value.length]
        )
      );
      // Widths still held are the ones drawn, not what the fields now say.
      setHeld((current) => current ?? shown);
    };
    const lift = () => {
      window.clearTimeout(settle);
      settle = window.setTimeout(() => setHeld(null), PRESS_SETTLE_MS);
    };
    window.addEventListener('pointerdown', press, true);
    window.addEventListener('pointerup', lift, true);
    window.addEventListener('pointercancel', lift, true);
    return () => {
      window.clearTimeout(settle);
      window.removeEventListener('pointerdown', press, true);
      window.removeEventListener('pointerup', lift, true);
      window.removeEventListener('pointercancel', lift, true);
    };
  }, [region]);
  return held;
}

interface NumberFieldProps {
  value: number;
  unit: string;
  disabled?: boolean;
  ariaLabel: string;
  /** Widths to keep, by label, whatever the fields now say. */
  held: ReadonlyMap<string, number> | null;
  /** False when the value was refused: the field shows `value` again. */
  onCommit(value: number): boolean | void;
}

/** A number typed freely and committed on Enter or blur; Escape reverts. */
function NumberField({
  value,
  unit,
  disabled,
  ariaLabel,
  held,
  onCommit
}: NumberFieldProps) {
  const initial = String(Math.round(value * 1000) / 1000);
  const [text, setText] = useState(initial);
  // What was last committed or reverted: a field that blurs after Enter or
  // Escape (or as it is replaced) must not commit again.
  const settledRef = useRef<string[]>([initial]);
  const refusal = useTypedRefusal();
  // In a phone's swiped row the reason can come up past its end.
  const fieldRef = useRef<HTMLSpanElement | null>(null);
  useLayoutEffect(() => {
    if (refusal.reason !== null)
      fieldRef.current?.scrollIntoView?.({
        block: 'nearest',
        inline: 'nearest'
      });
  }, [refusal.reason]);
  function commitText() {
    if (settledRef.current.includes(text)) return;
    if (text.trim() === '') {
      settledRef.current = [initial];
      setText(initial);
      return;
    }
    const typed = readTypedNumber(text);
    if (!typed.ok) {
      refusal.refuse(typed.reason);
      return;
    }
    const committed = String(typed.value);
    // As typed and as read: a blur in the same frame still sees the former.
    settledRef.current = [text, committed];
    setText(committed);
    if (committed !== initial && onCommit(typed.value) === false) {
      settledRef.current = [initial];
      setText(initial);
    }
  }
  return (
    // As wide as what is in it, sign and every decimal, as it is typed.
    <span
      className="motion-number"
      ref={fieldRef}
      style={
        {
          '--motion-number-chars': held?.get(ariaLabel) ?? text.length
        } as CSSProperties
      }
    >
      <input
        type="text"
        inputMode={numberKeyboard({})}
        {...EXPRESSION_FIELD_PROPS}
        {...refusal.inputProps}
        className="motion-number-input"
        aria-label={ariaLabel}
        value={text}
        disabled={disabled}
        onChange={(event) => {
          refusal.refuse(null);
          setText(event.target.value);
        }}
        onBlur={commitText}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commitText();
          } else if (event.key === 'Escape') {
            event.preventDefault();
            settledRef.current = [initial, text];
            refusal.refuse(null);
            setText(initial);
          }
        }}
      />
      <span className="motion-number-unit">{unit}</span>
      {refusal.note}
    </span>
  );
}
