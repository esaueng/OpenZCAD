import { useMemo } from 'react';
import { bodyMaterialReader } from '@openzcad/document-core';
import type { DocumentMassRead } from '@openzcad/kernel-adapter/exact';
import {
  convertMass,
  describeMassDensitySelection,
  displayMassUnit,
  massKg,
  resolveDensityKgPerM3,
  type BodyId,
  type ProjectDocument
} from '@openzcad/shared';
import { useLengthReadout } from '../lib/displayUnits';
import { loadMassDensitySelection } from '../lib/massDensityPreference';
import { unitLabel } from '../lib/measurements';
import { formatMeasuredQuantity, formatNumber } from '../lib/model';
import type { DrawRowEntry } from '../lib/drawing/drawRows';
import {
  failedRowMessage,
  rowNameOf,
  standInRowMessage
} from '../lib/drawing/rowBuild';

/** Said while the worker cannot build the row. */
const WORKER_UNAVAILABLE = "Couldn't measure — worker unavailable.";

/**
 * A coordinate as read: the integration's round-off about an axis the body
 * is centred on (1e-15 of a millimetre) reads as 0.
 */
function coordinate(value: number): number {
  return Math.abs(value) < 1e-9 ? 0 : value;
}

/**
 * F06 (#2463, PR 3): the mass properties of the bodies a drawing view on
 * another configuration row draws, read from that row's one answer in
 * Draw's row cache (`entry`): the very build its outlines and dimensions
 * come from, weighed in that build. It asks for nothing itself.
 *
 * A failed row shows its reason in the configuration table's words and no
 * number. A row the worker could not answer says so, and is weighed once
 * the row is answered (the cache asks again when the worker is back). A
 * stand-in row is weighed as built and said to be a stand-in, as Assemble
 * draws it and an export writes it; a body drawn as a failed feature's
 * unfinished input is weighed and labelled a stand-in, naming the feature;
 * a body the view does not draw is not weighed. While the sheet shows a
 * drawing of an earlier model (`outOfDate`) nothing is weighed.
 */
export function RowMassReadout({
  document,
  rowKey,
  bodyIds,
  entry,
  outOfDate = false
}: {
  document: ProjectDocument;
  /** The view's row and model content (`projectionViewCacheKey`). */
  rowKey: string;
  bodyIds: readonly BodyId[];
  /** The row's answer, as Draw's row cache holds it. */
  entry: DrawRowEntry | undefined;
  /** The sheet shows a drawing of an earlier model, or none: weigh nothing. */
  outOfDate?: boolean;
}) {
  const shown = useLengthReadout(document.units);
  const rowName = rowNameOf(document, rowKey.split('\u0001')[0]!);
  const read = entry?.state === 'ready' ? entry.read : null;
  // The row's own material decides, as the active row's does in Build;
  // without a material column, each body's own. Read from this document: the
  // row's build is kept across a material change, which rebuilds nothing. A
  // body the document says nothing about shows what this browser remembers.
  const rowId = read?.row.configurations?.activeRowId;
  const materialOf = useMemo(
    () => bodyMaterialReader(document, rowId),
    [document, rowId]
  );
  const ids = [...new Set(bodyIds)].sort();
  return (
    <fieldset className="drawing-bodies drawing-row-mass">
      <legend>{`Mass properties · ${rowName}`}</legend>
      {outOfDate ? (
        <p className="drawing-hint">
          Update the sheet to measure {rowName} as the model now stands.
        </p>
      ) : !entry || entry.state === 'loading' ? (
        <p className="drawing-hint" role="status">
          Building {rowName}…
        </p>
      ) : entry.state === 'failed' ? (
        <p className="drawing-hint drawing-row-mass-failed" role="alert">
          {failedRowMessage(document, entry.read)} No mass properties.
        </p>
      ) : entry.state === 'outage' ? (
        <p className="drawing-hint" role="status">
          {WORKER_UNAVAILABLE}
        </p>
      ) : (
        <>
          {entry.read.kind === 'stand-in' && (
            <p className="drawing-hint" role="note">
              {standInRowMessage(document, entry.read)}
            </p>
          )}
          {ids.map((bodyId) => {
            const body = entry.read.built.bodies[bodyId];
            const name =
              body?.name ??
              document.derived.bodyRepresentations[bodyId]?.name ??
              'Body';
            // Drawn as a failed feature's unfinished input: weighed as
            // drawn, and said to be a stand-in.
            const standIn = entry.read.built.failedBodies.get(bodyId);
            const mass: DocumentMassRead | undefined =
              entry.read.built.mass[bodyId];
            const selection =
              materialOf(bodyId) ??
              loadMassDensitySelection(document.projectId);
            const density = resolveDensityKgPerM3(selection);
            return (
              <div key={bodyId} className="drawing-row-mass-body">
                <b>{name}</b>
                {!body || body.consumed ? (
                  // Not drawn by the view: not weighed either.
                  <span className="drawing-hint">
                    Not built in this configuration.
                  </span>
                ) : (
                  <>
                    {standIn && (
                      <span className="drawing-hint" role="note">
                        Stand-in: {standIn.featureName} doesn&apos;t build in
                        this configuration, so this is its unfinished input, as
                        drawn.
                      </span>
                    )}
                    {!mass ? (
                      <span className="drawing-hint">
                        Mass properties are unavailable for this body.
                      </span>
                    ) : mass.status !== 'ready' ? (
                      <span className="drawing-hint">{mass.reason}</span>
                    ) : (
                      <div className="kv-grid">
                        <b>material</b>
                        <span>
                          {density === null
                            ? 'Unit density'
                            : describeMassDensitySelection(selection)}
                        </span>
                        <b>volume</b>
                        <span>
                          {formatMeasuredQuantity(shown.power(mass.volume, 3))}{' '}
                          {unitLabel('volume', shown.shown)}
                        </span>
                        {density !== null && (
                          <>
                            <b>mass</b>
                            <span>
                              {(() => {
                                const kg = massKg(
                                  mass.volume,
                                  document.units,
                                  density
                                );
                                const unit = displayMassUnit(kg, shown.shown);
                                return `${formatNumber(convertMass(kg, unit))} ${unit}`;
                              })()}
                            </span>
                          </>
                        )}
                        <b>center of mass</b>
                        <span>
                          {formatNumber(
                            shown.length(
                              coordinate(mass.properties.centerOfMass.x)
                            )
                          )}
                          ,{' '}
                          {formatNumber(
                            shown.length(
                              coordinate(mass.properties.centerOfMass.y)
                            )
                          )}
                          ,{' '}
                          {formatNumber(
                            shown.length(
                              coordinate(mass.properties.centerOfMass.z)
                            )
                          )}{' '}
                          {unitLabel('length', shown.shown)}
                        </span>
                      </div>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </>
      )}
    </fieldset>
  );
}
