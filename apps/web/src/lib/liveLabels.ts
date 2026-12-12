import { formatDiameter, type LabelSegment } from './topologyLabels';

/**
 * Renders segmented names (see {@link LabelSegment}) so a drag can rewrite the
 * number inside a label without knowing the wording around it.
 *
 * A cylinder radius drag has to move the diameter shown in the viewport
 * callout and the selection chip while the document still holds the old value.
 * It used to do that by running a regex over the rendered text, which silently
 * stopped working for any face whose name took a different branch of
 * `faceLabel` — a through hole, say — and would have broken outright on a
 * wording change. The number now lives in its own node, tagged with the
 * document value it came from, and only that node is rewritten.
 */

/**
 * Marks the node holding a live diameter. Its value is the document diameter,
 * so a finished or cancelled drag restores the label without re-deriving it.
 */
export const LIVE_DIAMETER_ATTRIBUTE = 'data-live-diameter';

/**
 * Marks a measurement line ("Ø 24 mm") whose diameter a drag rewrites. Its
 * value is the document diameter; `data-units` keeps the unit it printed and
 * `data-unit-scale` (I03) the factor from document to printed units, absent
 * when they are the same.
 */
export const LIVE_DIAMETER_DETAIL_ATTRIBUTE = 'data-live-diameter-detail';

/**
 * I03: a length converted into a display unit, rounded as a read-out prints
 * it: hundredths, but three significant figures below one, so 2 mm shown in
 * metres reads 0.002 m instead of 0 m.
 */
export function roundShownLength(value: number): number {
  return value !== 0 && Math.abs(value) < 1
    ? Number(value.toPrecision(3))
    : Math.round(value * 100) / 100;
}

/**
 * #2251: a selected body's size, `26 × 8 × 8 mm`. `scale` converts the
 * stored extents into `units`. In the body's own unit each extent keeps the
 * selection summary's hundredths, but a positive extent too thin to reach a
 * hundredth keeps three significant figures instead of reading as a zero
 * the body does not have: a 13 × 0.00227 mm ellipse extruded 8 mm is
 * `26 × 0.00454 × 8 mm`, where a true zero still reads `0`.
 */
export function formatBodySize(
  extents: readonly [number, number, number],
  scale: number,
  units: string
): string {
  const text = (value: number) => {
    if (scale !== 1) return roundShownLength(value * scale);
    const hundredths = Math.round(value * 100) / 100;
    return hundredths === 0 && value > 0
      ? Number(value.toPrecision(3))
      : hundredths;
  };
  return `${extents.map(text).join(' × ')} ${units}`;
}

/** A measurement line's spelling of a diameter, as the readout prints it. */
export function formatDiameterDetail(diameter: number, units: string): string {
  return `Ø ${Math.round(diameter * 100) / 100} ${units}`;
}

/** Tags a measurement line so a drag can rewrite its diameter in place. */
export function tagLiveDiameterDetail(
  element: HTMLElement,
  value: { diameter: number; units: string; scale?: number }
): void {
  element.setAttribute(LIVE_DIAMETER_DETAIL_ATTRIBUTE, String(value.diameter));
  element.dataset.units = value.units;
  if (value.scale !== undefined && value.scale !== 1)
    element.dataset.unitScale = String(value.scale);
  else delete element.dataset.unitScale;
}

/**
 * Marks a live-diameter node that a drag empties rather than rewrites; its
 * value is the whitespace the node carries before its number. The
 * workspace's selection bar, whose measurement line beside the name already
 * follows the hand. Rewriting the name's number too churned it on every
 * frame (beta recording, 2026-12).
 */
export const LIVE_DIAMETER_HIDES_ATTRIBUTE = 'data-live-diameter-hides';

/**
 * Fills `element` with `segments`, tagging the live-diameter node. With
 * `hidesWhileLive`, a drag empties that node instead of rewriting it
 * ({@link LIVE_DIAMETER_HIDES_ATTRIBUTE}).
 */
export function renderLabelSegments(
  element: HTMLElement,
  segments: readonly LabelSegment[],
  options: { hidesWhileLive?: boolean } = {}
): void {
  const owner = element.ownerDocument;
  element.replaceChildren(
    ...segments.map((segment, index) => {
      if (segment.kind === 'text') {
        // A hiding number takes the space before it along (below), so the
        // emptied name does not end in one.
        const next = segments[index + 1];
        return owner.createTextNode(
          options.hidesWhileLive && next?.kind === 'diameter'
            ? segment.text.trimEnd()
            : segment.text
        );
      }
      const node = owner.createElement('span');
      node.setAttribute(LIVE_DIAMETER_ATTRIBUTE, String(segment.diameter));
      const before = segments[index - 1];
      const lead =
        options.hidesWhileLive && before?.kind === 'text'
          ? before.text.slice(before.text.trimEnd().length)
          : '';
      if (options.hidesWhileLive) {
        node.setAttribute(LIVE_DIAMETER_HIDES_ATTRIBUTE, lead);
      }
      node.textContent = lead + formatDiameter(segment.diameter);
      return node;
    })
  );
}

/**
 * Shows `diameter` in every live-diameter node under `root`; `null` restores
 * the document value each node was rendered with.
 */
export function setLiveDiameter(
  root: ParentNode,
  diameter: number | null
): void {
  for (const node of root.querySelectorAll<HTMLElement>(
    `[${LIVE_DIAMETER_ATTRIBUTE}]`
  )) {
    const value =
      diameter ?? Number(node.getAttribute(LIVE_DIAMETER_ATTRIBUTE));
    if (!Number.isFinite(value)) {
      continue;
    }
    const lead = node.getAttribute(LIVE_DIAMETER_HIDES_ATTRIBUTE);
    node.textContent =
      lead === null
        ? formatDiameter(value)
        : diameter !== null
          ? ''
          : lead + formatDiameter(value);
  }
  // The measurement line beside the name: a hole's name carries no number
  // ("Through hole"), so without this the bar held the old size for the
  // whole of a drag the viewport projected.
  for (const node of root.querySelectorAll<HTMLElement>(
    `[${LIVE_DIAMETER_DETAIL_ATTRIBUTE}]`
  )) {
    const value =
      diameter ?? Number(node.getAttribute(LIVE_DIAMETER_DETAIL_ATTRIBUTE));
    if (!Number.isFinite(value)) {
      continue;
    }
    const scale = Number(node.dataset.unitScale ?? 1);
    node.textContent =
      Number.isFinite(scale) && scale > 0 && scale !== 1
        ? `Ø ${roundShownLength(value * scale)} ${node.dataset.units ?? ''}`
        : formatDiameterDetail(value, node.dataset.units ?? '');
  }
}
