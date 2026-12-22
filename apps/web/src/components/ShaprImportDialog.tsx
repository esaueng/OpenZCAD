import { FileArchive, LoaderCircle, ShieldCheck, Upload } from 'lucide-react';
import { useRef } from 'react';

import type { ShaprPairInspection } from '../lib/shaprImportWorkerClient';
import { submitOnEnter } from '../lib/submitOnEnter';
import { useModalFocus } from '../lib/useModalFocus';
import { FailureDetails } from './FailureDetails';
import { MoreText } from './MoreText';

export type ShaprImportDialogPhase = 'parsing' | 'preview' | 'applying';

export interface ShaprImportDialogProps {
  shaprFileName: string;
  stepFileName: string;
  phase: ShaprImportDialogPhase;
  progress: string;
  error: string | null;
  /** The reader's raw words behind `error`, under Details. */
  errorDetail?: string | undefined;
  inspection: ShaprPairInspection | null;
  onCancel(): void;
  onApply(): void;
}

/** Preview-before-apply for a fail-closed paired Shapr3D migration. */
export function ShaprImportDialog({
  shaprFileName,
  stepFileName,
  phase,
  progress,
  error,
  errorDetail,
  inspection,
  onCancel,
  onApply
}: ShaprImportDialogProps) {
  const dialogRef = useRef<HTMLFormElement>(null);
  useModalFocus(dialogRef, { autoFocus: true });
  const ir = inspection?.ir;
  const curveCount =
    ir?.sketches.reduce((count, sketch) => count + sketch.curves.length, 0) ??
    0;
  const constraintCount =
    ir?.sketches.reduce(
      (count, sketch) => count + sketch.constraints.length,
      0
    ) ?? 0;
  const candidateCount =
    ir?.operations.filter((operation) => operation.status === 'candidate')
      .length ?? 0;
  const unsupportedCount =
    ir?.operations.filter(
      (operation) =>
        operation.status === 'unsupported' || operation.status === 'ambiguous'
    ).length ?? 0;
  const busy = phase === 'parsing' || phase === 'applying';
  const canApply = phase === 'preview' && inspection !== null;

  return (
    <div className="modal-backdrop">
      {/* A form, so Enter imports once the preview is ready; until then
          the submit is refused, as the disabled button is. */}
      <form
        ref={dialogRef}
        className="shapr-import-dialog oz-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="shapr-import-title"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (canApply) onApply();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && phase !== 'applying') {
            event.stopPropagation();
            onCancel();
            return;
          }
          submitOnEnter(event);
        }}
      >
        <header>
          <h2 id="shapr-import-title">
            <FileArchive size={16} aria-hidden="true" />
            Preview Shapr3D migration
          </h2>
          <p>
            {shaprFileName} + {stepFileName}
          </p>
        </header>

        {busy ? (
          <p className="shapr-import-progress" role="status">
            <LoaderCircle size={14} className="spin" aria-hidden="true" />
            {progress}
          </p>
        ) : null}

        {error ? (
          <div className="shapr-import-error" role="alert">
            <p>{error}</p>
            <FailureDetails detail={errorDetail} />
          </div>
        ) : null}

        {ir ? (
          <>
            <section className="shapr-import-exact">
              <ShieldCheck size={16} aria-hidden="true" />
              <div>
                <strong>Exact geometry is authoritative</strong>
                <p>
                  Geometry comes from the STEP; the history below never changes
                  it.
                </p>
                <MoreText>
                  OpenZCAD rebuilds the sanitized STEP in the exact browser
                  kernel before committing. The recovered history is evidence
                  only.
                </MoreText>
              </div>
            </section>

            <dl className="shapr-import-summary">
              <div>
                <dt>Workspace schema</dt>
                <dd>{ir.schema.workspaceSchemaVersion}</dd>
              </div>
              <div>
                <dt>History nodes</dt>
                <dd>{ir.historyNodeCount}</dd>
              </div>
              <div>
                <dt>Sketches</dt>
                <dd>{ir.sketches.length}</dd>
              </div>
              <div>
                <dt>Curves / constraints</dt>
                <dd>
                  {curveCount} / {constraintCount}
                </dd>
              </div>
              <div>
                <dt>Candidate operations</dt>
                <dd>{candidateCount}</dd>
              </div>
              <div>
                <dt>Unsupported / ambiguous</dt>
                <dd>{unsupportedCount}</dd>
              </div>
            </dl>

            <section className="shapr-import-history">
              <h3>Recognized history</h3>
              <p>Values and the metre scale are unverified.</p>
              <MoreText>
                After import, Auto-parameterize offers only exact planar face
                distances that pass a real changed-value rebuild; source history
                numbers such as 46 mm are not promoted by themselves.
              </MoreText>
              <ol>
                {ir.operations.map((operation) => (
                  <li key={operation.sourceNodeId}>
                    <span>
                      <strong>{operation.name}</strong>
                      <small>{operation.kind}</small>
                    </span>
                    <span className={`shapr-status ${operation.status}`}>
                      {operation.status}
                    </span>
                    {operation.numericCandidates.length > 0 ? (
                      <small title="Unverified source values">
                        values:{' '}
                        {operation.numericCandidates.slice(0, 4).join(', ')}
                        {operation.numericCandidates.length > 4 ? '…' : ''}
                      </small>
                    ) : null}
                  </li>
                ))}
              </ol>
            </section>

            <p className="shapr-import-privacy">
              Private paths, usernames and project IDs are left out.
            </p>
            <MoreText>
              Also left out: thumbnails, UI state and opaque Parasolid data.
            </MoreText>
          </>
        ) : null}

        <div className="oz-dialog-footer">
          <button
            type="button"
            className="secondary"
            disabled={phase === 'applying'}
            onClick={onCancel}
          >
            {/* One word in every phase: "Cancel preview" left the button
                sized for it, so the usual "Cancel" sat in empty space. */}
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!canApply}>
            <span className="icon-slot" aria-hidden="true">
              {phase === 'applying' ? (
                <LoaderCircle size={13} className="spin" />
              ) : (
                <Upload size={13} />
              )}
            </span>
            Import exact STEP + evidence
          </button>
        </div>
      </form>
    </div>
  );
}
