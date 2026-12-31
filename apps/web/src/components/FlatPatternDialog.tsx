import { useEffect, useMemo, useRef, useState } from 'react';
import { ClipboardCopy, Download, SquareDashed } from 'lucide-react';
import type { FeatureId, UnitSystem } from '@openzcad/shared';
import {
  flatPatternDxf,
  flatPatternExtents,
  flatPatternSampledCurves,
  flatPatternSvg,
  formatFlatPatternNumber,
  type SheetMetalFlatPattern
} from '@openzcad/kernel-adapter/sheet-metal-flat-pattern';
import { useModalFocus } from '../lib/useModalFocus';
import { unitLabel } from '../lib/measurements';
import { exportFileStem } from '../lib/model';
import { sampledCurvesNote } from '../lib/dxfSampledCurves';
import { MoreText } from './MoreText';
import {
  bendTableCsv,
  bendTableHeadings,
  bendTableRows,
  flatPatternChangedWarning,
  FLAT_PATTERN_NOMINAL_NOTE,
  flatPatternFilesLine,
  flatPatternScaledNote
} from '../lib/sheetMetalFlatPattern';

export interface FlatPatternDialogProps {
  /** The sheet-metal features to choose from; at least one. */
  features: readonly { featureId: FeatureId; name: string }[];
  initialFeatureId: FeatureId;
  /** The document's units: the pattern, the table and the files use them. */
  units: UnitSystem;
  /** The project's name, for the file names. */
  projectName: string;
  /**
   * The document's revision. A pattern belongs to the revision it was built
   * from: when this changes, the view rebuilds it, drops any answer for an
   * older revision, and offers no export until the new one arrives.
   */
  revision: string;
  /** Rebuilds the feature's flat pattern from the current document. */
  loadPattern(featureId: FeatureId): Promise<SheetMetalFlatPattern>;
  /** Saves one exported file; resolves false when the user cancelled. */
  onSave(file: {
    fileName: string;
    format: 'dxf' | 'svg';
    text: string;
  }): Promise<boolean>;
  /** Puts text on the clipboard. */
  onCopy(text: string): Promise<void>;
  onClose(): void;
}

type Load = { featureId: FeatureId; revision: string } & (
  | { status: 'loading' }
  | { status: 'ready'; pattern: SheetMetalFlatPattern }
  | { status: 'error'; message: string }
);

function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * M16 slice 4: the flat-pattern view of a sheet-metal feature — the flat
 * sheet with its bend lines (dashed, up and down told apart) and notes, its
 * overall size, the bend table, and the DXF, SVG and CSV outputs. Read-only:
 * nothing here edits the document.
 */
export function FlatPatternDialog({
  features,
  initialFeatureId,
  units,
  projectName,
  revision,
  loadPattern,
  onSave,
  onCopy,
  onClose
}: FlatPatternDialogProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  useModalFocus(dialogRef, { autoFocus: true, initialFocusRef: closeRef });
  const [featureId, setFeatureId] = useState<FeatureId>(initialFeatureId);
  const [load, setLoad] = useState<Load>({
    featureId: initialFeatureId,
    revision,
    status: 'loading'
  });
  const [notice, setNotice] = useState<string | null>(null);
  const loadRef = useRef(loadPattern);
  loadRef.current = loadPattern;

  const shownRef = useRef<{ featureId: FeatureId; revision: string } | null>(
    null
  );

  useEffect(() => {
    let active = true;
    const shown = shownRef.current;
    setLoad({ featureId, revision, status: 'loading' });
    // The same sheet at a newer revision: say why the drawing went away.
    setNotice(
      shown && shown.featureId === featureId && shown.revision !== revision
        ? 'The model changed; updating the flat pattern…'
        : null
    );
    loadRef.current(featureId).then(
      (pattern) => {
        if (!active) return;
        shownRef.current = { featureId, revision };
        setLoad({ featureId, revision, status: 'ready', pattern });
        setNotice(null);
      },
      (error: unknown) => {
        if (!active) return;
        shownRef.current = { featureId, revision };
        setNotice(null);
        setLoad({
          featureId,
          revision,
          status: 'error',
          message:
            error instanceof Error && error.message
              ? error.message
              : 'The flat pattern could not be built.'
        });
      }
    );
    return () => {
      active = false;
    };
  }, [featureId, revision]);

  const feature =
    features.find((entry) => entry.featureId === featureId) ?? features[0];
  // Only an answer for this sheet at this revision is shown or exported.
  const current = load.featureId === featureId && load.revision === revision;
  const pattern = current && load.status === 'ready' ? load.pattern : null;
  const view = useMemo(() => {
    if (!pattern) return null;
    try {
      return {
        kind: 'drawn' as const,
        svg: flatPatternSvg(pattern, {
          units,
          ...(feature ? { title: `${feature.name} flat pattern` } : {})
        }),
        preview: svgDataUrl(
          flatPatternSvg(pattern, { units, transparent: false })
        ),
        extents: flatPatternExtents(pattern),
        rows: bendTableRows(pattern)
      };
    } catch (error) {
      return {
        kind: 'error' as const,
        error:
          error instanceof Error
            ? error.message
            : 'The flat pattern could not be drawn.'
      };
    }
  }, [pattern, units, feature]);
  const length = unitLabel('length', units);
  const warning = pattern
    ? [
        flatPatternScaledNote(pattern.scaledBy),
        flatPatternChangedWarning(pattern.changedBy)
      ]
        .filter(Boolean)
        .join(' ') || null
    : null;
  const stem = `${exportFileStem(projectName)}-${exportFileStem(feature?.name ?? 'sheet-metal')}-flat`;
  const drawn = view?.kind === 'drawn' ? view : null;

  async function save(format: 'dxf' | 'svg') {
    if (!pattern || !drawn) return;
    const fileName = `${stem}.${format}`;
    try {
      const text =
        format === 'dxf' ? flatPatternDxf(pattern, units) : drawn.svg;
      const saved = await onSave({ fileName, format, text });
      // #2833, #2845: an elliptical or spline cut-out is chords in both
      // files: the SVG draws the DXF's sampled polyline as straight segments.
      const curves = sampledCurvesNote(flatPatternSampledCurves(pattern));
      setNotice(saved ? `Saved ${fileName}.${curves}` : 'Export cancelled.');
    } catch (error) {
      setNotice(
        error instanceof Error && error.message
          ? error.message
          : `${format.toUpperCase()} export failed.`
      );
    }
  }

  async function copyTable() {
    if (!pattern) return;
    try {
      await onCopy(bendTableCsv(pattern, units));
      setNotice('Bend table copied as CSV.');
    } catch {
      setNotice('The clipboard is unavailable; the bend table was not copied.');
    }
  }

  return (
    <div className="modal-backdrop">
      <div
        ref={dialogRef}
        className="flat-pattern-dialog oz-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="flat-pattern-title"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <h2 id="flat-pattern-title">
          <SquareDashed size={16} aria-hidden="true" />
          Flat pattern{feature ? ` — ${feature.name}` : ''}
        </h2>
        {features.length > 1 && (
          <div className="dialog-fields">
            <label>
              <span>Sheet metal</span>
              <select
                value={featureId}
                onChange={(event) =>
                  setFeatureId(event.target.value as FeatureId)
                }
              >
                {features.map((entry) => (
                  <option key={entry.featureId} value={entry.featureId}>
                    {entry.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
        {warning && (
          <p className="flat-pattern-warning" role="note">
            {warning}
          </p>
        )}
        {/* #2121: the build's shop advisories for this sheet and revision,
            in its own words. Advisory only: the exports stay enabled. */}
        {pattern?.advisories.map((advisory, index) => (
          <p key={index} className="flat-pattern-warning" role="note">
            {advisory}
          </p>
        ))}
        {(!current || load.status === 'loading') && (
          <p className="export-dialog-progress" role="status">
            Unfolding…
          </p>
        )}
        {current && load.status === 'error' && (
          <p className="export-dialog-error" role="alert">
            {load.message}
          </p>
        )}
        {view?.kind === 'error' && (
          <p className="export-dialog-error" role="alert">
            {view.error}
          </p>
        )}
        {drawn && (
          <>
            <img
              className="flat-pattern-preview"
              src={drawn.preview}
              alt={`Flat pattern of ${feature?.name ?? 'the sheet'}: outline with ${drawn.rows.length} bend ${drawn.rows.length === 1 ? 'line' : 'lines'}`}
            />
            <p className="flat-pattern-legend">
              <span className="flat-pattern-key" data-direction="up">
                Up
              </span>
              <span className="flat-pattern-key" data-direction="down">
                Down
              </span>
              <span className="flat-pattern-size">
                Flat size{' '}
                <strong>
                  {formatFlatPatternNumber(drawn.extents.width)} ×{' '}
                  {formatFlatPatternNumber(drawn.extents.height)} {length}
                </strong>
                , {formatFlatPatternNumber(pattern!.thickness)} {length} thick
              </span>
            </p>
            {drawn.rows.length === 0 ? (
              <p>A flat sheet: no bends yet.</p>
            ) : (
              <div className="flat-pattern-table-wrap">
                <table className="flat-pattern-table" aria-label="Bend table">
                  <thead>
                    <tr>
                      {bendTableHeadings(units).map((heading) => (
                        <th key={heading} scope="col">
                          {heading}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {drawn.rows.map((row) => (
                      <tr key={row.number}>
                        <td>{row.number}</td>
                        <td>{row.direction}</td>
                        <td>{row.angle}</td>
                        <td>{row.insideRadius}</td>
                        <td>{row.kFactor}</td>
                        <td>{row.bendAllowance}</td>
                        <td>{row.bendDeduction}</td>
                        <td>{row.lineLength}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {/* The scale and the caveat on one line; why the values are
                nominal, one tap away. */}
            <div className="export-dialog-hint">
              {flatPatternFilesLine(units)} Nominal shop values.
              <MoreText summary="Details">{FLAT_PATTERN_NOMINAL_NOTE}</MoreText>
            </div>
          </>
        )}
        <div className="export-dialog-status" role="status">
          {notice}
        </div>
        <div className="oz-dialog-footer flat-pattern-actions">
          <button
            ref={closeRef}
            type="button"
            className="secondary"
            onClick={onClose}
          >
            Close
          </button>
          <button
            type="button"
            className="secondary"
            disabled={!drawn || drawn.rows.length === 0}
            onClick={() => void copyTable()}
          >
            <ClipboardCopy size={13} aria-hidden="true" />
            Copy bend table
          </button>
          <button
            type="button"
            className="secondary"
            disabled={!drawn}
            onClick={() => void save('svg')}
          >
            <Download size={13} aria-hidden="true" />
            Export SVG
          </button>
          <button
            type="button"
            className="primary"
            disabled={!drawn}
            onClick={() => void save('dxf')}
          >
            <Download size={13} aria-hidden="true" />
            Export DXF
          </button>
        </div>
      </div>
    </div>
  );
}
