import { useEffect, useRef, useState } from 'react';
import type { MassPropertiesRead } from '@openzcad/kernel-adapter/exact';
import {
  configurationMaterial,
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
import {
  failedRowMessage,
  isWaiting,
  rowNameOf,
  sharedDrawingRowBuild,
  standInRowMessage,
  type DrawingRowBuild,
  type RequestDrawingRowBuild
} from '../lib/drawing/rowBuild';

/**
 * A coordinate as read: the integration's round-off about an axis the body
 * is centred on (1e-15 of a millimetre) reads as 0.
 */
function coordinate(value: number): number {
  return Math.abs(value) < 1e-9 ? 0 : value;
}

/**
 * One body's line of the readout. `standIn`: the feature that failed on its
 * branch, when the row's view draws it as that feature's unfinished input.
 */
type BodyMass =
  | { bodyId: BodyId; name: string; state: 'pending'; standIn?: string }
  | { bodyId: BodyId; name: string; state: 'not-built'; message: string }
  | {
      bodyId: BodyId;
      name: string;
      state: 'read';
      read: MassPropertiesRead;
      standIn?: string;
    };

type Readout =
  | { state: 'building' }
  | { state: 'failed'; message: string }
  | {
      state: 'built';
      build: Exclude<DrawingRowBuild, { kind: 'failed' }>;
      bodies: BodyMass[];
    };

/**
 * F06 (#2463, PR 3): the mass properties of the bodies a drawing view on
 * another configuration row draws, read from that row's one row build
 * (`sharedDrawingRowBuild`, the build its projection and dimensions read):
 * a failed row shows its reason in the configuration table's words and no
 * number; a stand-in row is measured as built and said to be a stand-in,
 * as Assemble draws it and an export writes it. It weighs what the view
 * draws: a body that stands in for a failed feature (its unfinished input)
 * is drawn there, as Assemble draws it, so it is weighed too and labelled a
 * stand-in, naming the feature; a body the view does not draw is not
 * weighed. While the sheet shows a drawing of an earlier model
 * (`outOfDate`) nothing is weighed: the row as the model now stands is not
 * what the sheet shows. Each body is weighed on an exact
 * build of the row's own document (`requestMassProperties`), never the
 * active row's: the live mass snapshot is the active row's.
 */
export function RowMassReadout({
  document,
  rowKey,
  bodyIds,
  requestRowBuild,
  requestMassProperties,
  outOfDate = false,
  resources = ''
}: {
  document: ProjectDocument;
  /** The view's row and model content (`projectionViewCacheKey`). */
  rowKey: string;
  bodyIds: readonly BodyId[];
  requestRowBuild: RequestDrawingRowBuild;
  requestMassProperties: (
    document: ProjectDocument,
    bodyId: BodyId,
    signal: AbortSignal
  ) => Promise<MassPropertiesRead>;
  /** The sheet shows a drawing of an earlier model, or none: weigh nothing. */
  outOfDate?: boolean;
  /** Changes as a text font or a source lands in the worker. */
  resources?: string;
}) {
  const [readout, setReadout] = useState<{
    key: string;
    readout: Readout;
  } | null>(null);
  const latest = useRef({ document, requestRowBuild, requestMassProperties });
  latest.current = { document, requestRowBuild, requestMassProperties };
  // A build that waited on a font or a source is read again once one lands.
  const [again, setAgain] = useState(0);
  const waited = useRef(false);
  const lastResources = useRef(resources);
  useEffect(() => {
    if (lastResources.current === resources) return;
    lastResources.current = resources;
    if (waited.current) setAgain((value) => value + 1);
  }, [resources]);
  const ids = [...new Set(bodyIds)].sort().join('\n');
  const readKey = `${rowKey}\n${ids}\n${again}`;
  useEffect(() => {
    if (outOfDate) return;
    const controller = new AbortController();
    const { signal } = controller;
    const { document: source, requestRowBuild: build } = latest.current;
    const show = (next: Readout) => {
      if (!signal.aborted) setReadout({ key: readKey, readout: next });
    };
    show({ state: 'building' });
    void (async () => {
      let result: DrawingRowBuild;
      try {
        result = await sharedDrawingRowBuild(source, rowKey, build, signal);
      } catch (error) {
        if (!signal.aborted)
          show({
            state: 'failed',
            message:
              error instanceof Error
                ? error.message
                : 'The configuration could not be built.'
          });
        return;
      }
      waited.current = isWaiting(result);
      if (result.kind === 'failed') {
        show({ state: 'failed', message: failedRowMessage(source, result) });
        return;
      }
      const bodies: BodyMass[] = (ids === '' ? [] : ids.split('\n')).map(
        (id) => {
          const bodyId = id as BodyId;
          const body = result.built.bodies[bodyId];
          const name =
            body?.name ??
            source.derived.bodyRepresentations[bodyId]?.name ??
            'Body';
          // Not drawn by the view: not weighed either.
          if (!body || body.consumed)
            return {
              bodyId,
              name,
              state: 'not-built',
              message: 'Not built in this configuration.'
            };
          // Drawn as a failed feature's unfinished input: weighed as drawn,
          // and said to be a stand-in.
          const failed = result.built.failedBodies.get(bodyId);
          return failed
            ? { bodyId, name, state: 'pending', standIn: failed.featureName }
            : { bodyId, name, state: 'pending' };
        }
      );
      show({ state: 'built', build: result, bodies });
      // One at a time: each is an exact build of the row's document.
      for (const [index, entry] of bodies.entries()) {
        if (entry.state !== 'pending') continue;
        let read: MassPropertiesRead;
        try {
          read = await latest.current.requestMassProperties(
            result.row,
            entry.bodyId,
            signal
          );
        } catch (error) {
          if (signal.aborted) return;
          read = {
            status: 'unavailable',
            code: 'unsupported',
            reason:
              error instanceof Error
                ? error.message
                : 'Mass measurement failed.',
            epoch: null
          };
        }
        bodies[index] = { ...entry, state: 'read', read };
        show({ state: 'built', build: result, bodies: [...bodies] });
      }
    })();
    return () => controller.abort();
    // `readKey` stands for the row, its content and the bodies.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readKey, outOfDate]);

  const shown = useLengthReadout(document.units);
  const rowName = rowNameOf(document, rowKey.split('\u0001')[0]!);
  const current = readout?.key === readKey ? readout.readout : null;
  // The row's own material decides, as the active row's does in Build;
  // without a material column, the material this browser remembers.
  const rowMaterial =
    current?.state === 'built'
      ? configurationMaterial(current.build.row.configurations)
      : null;
  const selection = rowMaterial ?? loadMassDensitySelection(document.projectId);
  const density = resolveDensityKgPerM3(selection);
  return (
    <fieldset className="drawing-bodies drawing-row-mass">
      <legend>{`Mass properties · ${rowName}`}</legend>
      {outOfDate ? (
        <p className="drawing-hint">
          Update the sheet to measure {rowName} as the model now stands.
        </p>
      ) : !current || current.state === 'building' ? (
        <p className="drawing-hint" role="status">
          Building {rowName}…
        </p>
      ) : current.state === 'failed' ? (
        <p className="drawing-hint drawing-row-mass-failed" role="alert">
          {current.message} No mass properties.
        </p>
      ) : (
        <>
          {current.build.kind === 'stand-in' && (
            <p className="drawing-hint" role="note">
              {standInRowMessage(document, current.build)}
            </p>
          )}
          <p className="drawing-hint">
            {density === null
              ? 'At unit density.'
              : `Material: ${describeMassDensitySelection(selection)}.`}
          </p>
          {current.bodies.map((entry) => (
            <div key={entry.bodyId} className="drawing-row-mass-body">
              <b>{entry.name}</b>
              {entry.state !== 'not-built' && entry.standIn !== undefined && (
                <span className="drawing-hint" role="note">
                  Stand-in: {entry.standIn} doesn&apos;t build in this
                  configuration, so this is its unfinished input, as drawn.
                </span>
              )}
              {entry.state === 'pending' ? (
                <span className="drawing-hint">Measuring…</span>
              ) : entry.state === 'not-built' ? (
                <span className="drawing-hint">{entry.message}</span>
              ) : entry.read.status !== 'ready' ? (
                <span className="drawing-hint">{entry.read.reason}</span>
              ) : (
                <div className="kv-grid">
                  {entry.read.volume !== undefined && (
                    <>
                      <b>volume</b>
                      <span>
                        {formatMeasuredQuantity(
                          shown.power(entry.read.volume, 3)
                        )}{' '}
                        {unitLabel('volume', shown.shown)}
                      </span>
                    </>
                  )}
                  {entry.read.volume !== undefined && density !== null && (
                    <>
                      <b>mass</b>
                      <span>
                        {(() => {
                          const kg = massKg(
                            entry.read.volume,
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
                        coordinate(entry.read.properties.centerOfMass.x)
                      )
                    )}
                    ,{' '}
                    {formatNumber(
                      shown.length(
                        coordinate(entry.read.properties.centerOfMass.y)
                      )
                    )}
                    ,{' '}
                    {formatNumber(
                      shown.length(
                        coordinate(entry.read.properties.centerOfMass.z)
                      )
                    )}{' '}
                    {unitLabel('length', shown.shown)}
                  </span>
                </div>
              )}
            </div>
          ))}
        </>
      )}
    </fieldset>
  );
}
