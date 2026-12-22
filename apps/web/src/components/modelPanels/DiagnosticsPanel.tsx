import { useMemo } from 'react';
import { AlertTriangle, Check, Info } from 'lucide-react';
import type { DiagnosticRow } from '../../lib/diagnosticsRows';
import { fragileSelectionSteps } from '../../lib/fragileSelections';
import type { ModelPanelSource } from './modelPanelProps';

export type DiagnosticsPanelProps = Pick<
  ModelPanelSource,
  'warnings' | 'document'
> &
  Partial<Pick<ModelPanelSource, 'onSelectFeature'>>;

/** The Diagnostics header count, and the rail button's badge. */
export function diagnosticCount(warnings: readonly DiagnosticRow[]): number {
  return warnings.length;
}

export function DiagnosticsPanel({
  warnings,
  document,
  onSelectFeature
}: DiagnosticsPanelProps) {
  // A standing property of the saved picks, not a rebuild warning: a note of
  // its own per step, neither counted in the badge nor drawn as a warning.
  const fragile = useMemo(
    () => (document ? fragileSelectionSteps(document) : []),
    [document]
  );
  return (
    <>
      {warnings.length === 0 && (
        <p className="diagnostic-row is-clear">
          <Check size={12} aria-hidden="true" />
          {/* With a note under it, "no warnings" would read as denying it. */}
          <span>
            {fragile.length > 0
              ? 'No problems found'
              : 'No warnings in this model.'}
          </span>
        </p>
      )}
      {warnings.map((warning) => (
        <p key={warning.key} className="diagnostic-row" title={warning.detail}>
          <AlertTriangle size={12} aria-hidden="true" />
          <span>
            {warning.featureName ? (
              <strong>{warning.featureName}: </strong>
            ) : null}
            {warning.message}
          </span>
        </p>
      ))}
      {fragile.map((step) => (
        <div key={step.featureId} className="diagnostic-row is-note">
          <Info size={12} aria-hidden="true" />
          <span>
            <strong>{step.featureName}</strong> may need a new pick if earlier
            steps change.
          </span>
          {onSelectFeature && (
            <button
              type="button"
              aria-label={`Show ${step.featureName}`}
              onClick={() => onSelectFeature(step.nodeId)}
            >
              Show
            </button>
          )}
        </div>
      ))}
    </>
  );
}
