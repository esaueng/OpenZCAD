import prismFold from '../assets/prism-fold.json';
import { useEffect, useState, type CSSProperties } from 'react';
import { preload } from 'react-dom';
import { useOnline } from '../hooks/useOnline';
import { useWorkspaceShell } from '../hooks/useWorkspaceShell';
import type { RebuildProgress } from '@openzcad/kernel-adapter/exact';
import {
  formatElapsed,
  startupProgressDetail
} from '../lib/rebuildProgressLabel';

/**
 * The real handoffs a part goes through before the workspace appears: App
 * owns the first (opening from the shelf, or restoring after a reload), and
 * WorkspaceLoading owns the model build and the lazy panels behind it.
 */
export type StartupStage =
  'creating' | 'opening' | 'restoring' | 'model' | 'panels';

const STEP: Record<StartupStage, number> = {
  creating: 0,
  opening: 0,
  restoring: 0,
  model: 1,
  panels: 2
};

const DETAIL: Record<StartupStage, string> = {
  creating: 'Creating your project',
  opening: 'Checking saved copies',
  restoring: 'Loading your last project',
  model: 'Building the model',
  panels: 'Loading tools and panels'
};

/** Must match the `.startup-mark` animation duration in start-screen.css. */
const BUILD_CYCLE_MS = 3200;

/** Long enough that an ordinary rebuild never shows it. */
const SLOW_MODEL_MS = 6000;

/**
 * The worker's stage replaces "Building the model" only after this long, so
 * an ordinary open never flashes through its stages (or the sources stage,
 * which every rebuild reports, imported files or not).
 */
const PROGRESS_DETAIL_MS = 1000;

/** The elapsed time shown beside the slow-build hint counts whole seconds. */
const ELAPSED_TICK_MS = 1000;

/**
 * The mark builds itself the way a part is made: the outline is sketched,
 * the front face fills, and the top and side faces extrude out of it.
 */
function BuildingMark() {
  // Phase-lock to the page clock: the opening and workspace screens are
  // separate trees, and a restart at the handoff reads as a stutter.
  const [phase] = useState(() => -(performance.now() % BUILD_CYCLE_MS));
  const colors: Record<string, string> = prismFold.colors;
  return (
    <svg
      className="startup-mark"
      viewBox={prismFold.viewBox}
      style={{ '--startup-phase': `${Math.round(phase)}ms` } as CSSProperties}
      aria-hidden="true"
      focusable="false"
    >
      <path className="startup-mark-ghost" d={prismFold.silhouette} />
      <path
        className="startup-mark-front"
        d={prismFold.frontFace}
        fill={colors.front}
      />
      {prismFold.faces.map((face) => (
        <path
          key={face.name}
          className={
            face.name === 'lower-front'
              ? 'startup-mark-front'
              : `startup-mark-face is-${face.tone}`
          }
          d={face.d}
          fill={colors[face.tone]}
        />
      ))}
      <path
        className="startup-mark-sketch"
        d={prismFold.silhouette}
        pathLength={1}
      />
    </svg>
  );
}

/**
 * Stands in for the public library while it loads. Usually that is over
 * before anything could be read, so it is the library's empty page until the
 * wait is worth a word: no other screen flashes past on a reload.
 */
export function LibraryStartupScreen() {
  // The picture that holds a model's place, asked for alongside the page's
  // code so that both are there at once. A link with dimensions shows none.
  const [, slug] =
    /^\/models\/([\w-]+)\/?$/.exec(window.location.pathname) ?? [];
  if (slug && !window.location.search)
    preload('/models/' + slug + '.webp', { as: 'image' });
  return (
    <div className="startup-screen is-library">
      <div className="startup-card">
        <BuildingMark />
        <strong className="startup-wordmark">OpenZCAD</strong>
        <div className="startup-status" role="status">
          <span className="startup-title">Loading model library</span>
        </div>
      </div>
    </div>
  );
}

export function StartupScreen({
  onBack,
  loadingChunks = false,
  projectName,
  stage = projectName ? 'opening' : 'restoring',
  backLabel = 'Back to projects',
  progress
}: {
  onBack?(): void;
  loadingChunks?: boolean;
  projectName?: string;
  stage?: StartupStage;
  backLabel?: string;
  /** The geometry worker's latest rebuild step, while the model builds. */
  progress?: RebuildProgress;
}) {
  const online = useOnline();
  // App draws the opening screen before the workspace shell exists, and
  // WorkspaceLoading draws the next one inside it. Without its own shell
  // mark the first took the regular type sizes and the phone shell's larger
  // ones snapped in at the handoff, so the whole card jumped.
  const compact = useWorkspaceShell().shell === 'compact';
  // How long the model has been building, in whole ticks; null outside it.
  const [modelElapsed, setModelElapsed] = useState<number | null>(null);
  useEffect(() => {
    if (stage !== 'model') return;
    const started = Date.now();
    const timer = window.setInterval(
      () => setModelElapsed(Date.now() - started),
      ELAPSED_TICK_MS
    );
    return () => {
      window.clearInterval(timer);
      setModelElapsed(null);
    };
  }, [stage]);
  const slow =
    stage === 'model' && modelElapsed !== null && modelElapsed >= SLOW_MODEL_MS;
  const offline = !online && loadingChunks;
  const detail = offline
    ? 'You’re offline. Connect to finish loading the workspace.'
    : ((stage === 'model' &&
      modelElapsed !== null &&
      modelElapsed >= PROGRESS_DETAIL_MS
        ? startupProgressDetail(progress)
        : null) ?? DETAIL[stage]);
  const step = STEP[stage];
  return (
    <div
      className="startup-screen"
      data-shell={compact ? 'compact' : undefined}
    >
      <div className="startup-card">
        <BuildingMark />
        <strong className="startup-wordmark">OpenZCAD</strong>
        <div
          className="startup-status"
          role="status"
          aria-live="polite"
          aria-label={
            stage === 'creating'
              ? 'Creating project'
              : stage === 'opening'
                ? 'Opening project'
                : 'Restoring workspace'
          }
        >
          <span className="startup-title" title={projectName}>
            {projectName ?? 'Restoring workspace'}
          </span>
          {/* Keyed by stage, not text: a new body count must not replay
              the entrance animation every time the worker reports. */}
          <span
            key={offline ? 'offline' : stage}
            className={`startup-detail${offline ? ' is-offline' : ''}`}
          >
            {detail}
          </span>
        </div>
        <ol className="startup-steps" aria-hidden="true">
          {[0, 1, 2].map((index) => (
            <li
              key={index}
              className={
                index < step ? 'is-done' : index === step ? 'is-active' : ''
              }
            />
          ))}
        </ol>
        {slow && !offline && (
          <p className="startup-hint">
            Complex models take longer to rebuild.{' '}
            {formatElapsed(modelElapsed ?? 0)} elapsed.
          </p>
        )}
        {/* A secondary button, not grey text: it is the only way out of an
            open that is taking too long. */}
        <button
          type="button"
          className="secondary startup-back"
          onClick={onBack}
          disabled={!onBack}
        >
          {backLabel}
        </button>
      </div>
    </div>
  );
}
