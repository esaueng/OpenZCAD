import { commandFactories as commands } from '@openzcad/command-system';
import {
  createBodyFeatureIds,
  createParameterIds,
  createSketchFeatureIds
} from '@openzcad/document-core';
import type { SketchObjectData } from '@openzcad/shared';
import {
  pickEdges,
  requireReferencedEdges,
  type DemoBuilder,
  type ExactSyncFn
} from './demos';
import type { Dimension } from './modelRecipes';

/**
 * The library's custom hammer holder. Its default sizes reproduce the 36 mm
 * Hammer Holder Wall Mount: a plate open below each hammer, two arms that hook
 * over at the front, one rounding along every exposed edge and countersunk
 * screws. The back lies on XY, with +Y up the wall.
 */
const PLATE = 8;
/** Clear space between two hammers, for heads wider than their arms. */
const BETWEEN = 95;
/** The least a mounting ear reaches past the outer arm. */
const EAR = 14;
/**
 * Radii of the blend where an arm leaves the plate and of the plate's inside
 * corners beside it. The blend ends before the corners start at `ROOT`: where
 * the two overlap, the rounding that runs over both does not build.
 */
const NECK = 6;
const INSIDE = 2;
/** How far each cut runs past the other, so none of their faces coincide. */
const PAST = 1;

// Heights up the wall from the underside of the arms.
const ROOT = 'arm_h + 8';
const FRONT = 'arm_h + 10';
const SCREWS = 'arm_h + 20';
const BACK = 'arm_h + 30';

const line = (
  x1: Dimension,
  y1: Dimension,
  x2: Dimension,
  y2: Dimension
): SketchObjectData => ({ objectKind: 'line', x1, y1, x2, y2 });

/** Counter-clockwise from `startAngleDeg`, a quarter turn by default. */
const arc = (
  centerX: Dimension,
  centerY: Dimension,
  radius: Dimension,
  startAngleDeg: number,
  endAngleDeg = startAngleDeg + 90
): SketchObjectData => ({
  objectKind: 'arc',
  centerX,
  centerY,
  radius,
  startAngleDeg,
  endAngleDeg
});

/** Plate and arm from the side: x runs up the wall and y out from it. */
function sideProfile(): SketchObjectData[] {
  const top = 'reach + ' + (PLATE + 6);
  const hook = 'arm_h * 0.75';
  // Larger than the rounding that runs around it, with enough to spare that it
  // still builds in a project converted to inches.
  const tip = '(edge_r + 1)';
  // The lip ends where the plate starts to widen.
  const tipX = ROOT + ' - ' + tip;
  // The underside climbs at 45 degrees from the throat to the lip.
  const lip = 'reach + ' + PLATE + ' + ' + tip + ' * tan(22.5)';
  const throat = 'reach + ' + (PLATE - 8) + ' - 3 * tan(22.5)';
  const end = BACK + ' + ' + PAST;
  return [
    line(0, 0, 0, top + ' - ' + hook),
    arc(hook, top + ' - ' + hook, hook, 90),
    line(hook, top, tipX, top),
    arc(tipX, top + ' - ' + tip, tip, 0),
    line(ROOT, top + ' - ' + tip, ROOT, lip),
    arc(tipX, lip, tip, 315, 360),
    line(
      tipX + ' + ' + tip + ' * cos(45)',
      lip + ' - ' + tip + ' * cos(45)',
      'arm_h + 3 - 3 * cos(45)',
      throat + ' + 3 * cos(45)'
    ),
    arc('arm_h + 3', throat, 3, 135, 180),
    line('arm_h', throat, 'arm_h', PLATE + NECK),
    arc('arm_h + ' + NECK, PLATE + NECK, NECK, 180),
    line('arm_h + ' + NECK, PLATE, end, PLATE),
    line(end, PLATE, end, 0),
    line(end, 0, 0, 0)
  ];
}

/** Plate and arms from the front. */
function frontOutline(
  arms: string[],
  width: string,
  ears: boolean
): SketchObjectData[] {
  // Never more than its edges hold: both corners of an ear, or half of a
  // plate made narrower in the editor.
  const corner = ears
    ? 'min(corner_r, 9)'
    : 'min(corner_r, ' + width + ' / 2 - 1)';
  const right = width + ' - ' + corner;
  const low = ears ? FRONT + ' + ' + corner : -PAST;
  const high = BACK + ' - ' + corner;
  const outline: SketchObjectData[] = [];
  arms.forEach((x, i) => {
    const end = x + ' + arm';
    const next = arms[i + 1];
    outline.push(line(x, -PAST, end, -PAST));
    if (i || ears)
      outline.push(
        arc(x + ' - ' + INSIDE, ROOT, INSIDE, 0),
        line(x, ROOT, x, -PAST)
      );
    if (next || ears)
      outline.push(
        line(end, -PAST, end, ROOT),
        arc(end + ' + ' + INSIDE, ROOT, INSIDE, 90),
        line(
          end + ' + ' + INSIDE,
          FRONT,
          next ? next + ' - ' + INSIDE : right,
          FRONT
        )
      );
  });
  if (ears)
    outline.push(
      line(corner, FRONT, arms[0] + ' - ' + INSIDE, FRONT),
      arc(corner, low, corner, 180),
      arc(right, low, corner, 270)
    );
  outline.push(
    line(width, low, width, high),
    arc(right, high, corner, 0),
    line(right, BACK, corner, BACK),
    arc(corner, high, corner, 90),
    line(0, high, 0, low)
  );
  return outline;
}

/**
 * The feature tree follows the number of hammers and whether the screws need
 * ears outside the arms, and is settled when the rack is made. Every length
 * stays editable in the project: a rack made with ears then keeps them, and one
 * made without stops its screws at the last place that fits.
 */
export async function buildHammerRack(
  b: DemoBuilder,
  sync: ExactSyncFn,
  dimensions: Record<string, number>,
  name: string
) {
  const { hammers, opening, arm, spacing, hole_d } = dimensions as Record<
    'hammers' | 'opening' | 'arm' | 'spacing' | 'hole_d',
    number
  >;
  const gaps = (hammers - 1) * BETWEEN;
  // Beside each screw: its countersink, the edge rounding and the corner.
  const ears = spacing + 2 * hole_d + 12 > hammers * (opening + 2 * arm) + gaps;
  const pair = '(opening + 2 * arm)';
  const inner = '(' + hammers + ' * ' + pair + ' + ' + gaps + ')';
  const ear = ears
    ? 'max(' + EAR + ', (spacing + 2 * hole_d + 12 - ' + inner + ') / 2)'
    : '0';
  const width = '(' + inner + ' + 2 * ' + ear + ')';
  const arms = Array.from({ length: hammers }, (_, i) => {
    const x = ear + ' + ' + i + ' * (' + pair + ' + ' + BETWEEN + ')';
    return [x, x + ' + arm + opening'];
  }).flat();

  const details = [
    ['arm_h', 'arm + 6', 'Arm height'],
    // Less than any corner it runs around, and than half an arm, but not much
    // less: on a long arm the kernel refuses a very small rounding.
    ['edge_r', 'min(3, arm / 4, corner_r * 0.85)', 'Edge rounding']
  ] as const;
  b.stage('Define details', 'Details', [
    ...details.flatMap(([name, expression, description]) => [
      commands.setParameter({ name, expression, ids: createParameterIds() }),
      commands.setParameterDescription({ name, description })
    ]),
    // Short and without punctuation, so the parameter list shows it as the name.
    commands.setParameterDescription({
      name: 'spacing',
      description: ears
        ? 'Screw spacing with fixed ears'
        : 'Screw spacing within the plate'
    })
  ]);

  // One solid with the side view, across the whole width, is cut to the front
  // view. That shapes every arm at once, where joining them one by one takes
  // longer with each.
  const side = sideProfile();
  const sideSketch = createSketchFeatureIds(side.length);
  const blank = createBodyFeatureIds();
  b.stage('Side view', 'Side', [
    commands.addSketch({
      name: 'Side profile',
      planeRef: { type: 'canonical', plane: 'YZ', offset: 0 },
      objects: side,
      ids: sideSketch
    }),
    commands.extrudeSketch({
      name: 'Plate and arms',
      sketchId: sideSketch.sketchId,
      distance: width + ' + ' + 2 * PAST,
      startOffset: -PAST,
      profiles: [{ all: true, sourceEntityIds: sideSketch.objectNodeIds }],
      ids: blank
    })
  ]);

  const face = (await sync(b.document)).bodyRepresentations[
    blank.bodyId
  ]?.topology?.faces.find(
    ({ geometry: g }) =>
      (g?.normal?.z ?? 0) > 0.999 && Math.abs(g!.center.z - PLATE) < 0.01
  );
  if (!face?.reference)
    throw new Error('Could not find the front of the plate.');
  // A plate too narrow for both countersinks is refused, not drilled twice.
  const apart =
    'require_min(' +
    (ears ? 'spacing' : 'min(spacing, ' + inner + ' - 2 * hole_d - 12)') +
    ', hole_d + 5)';
  const screwSketch = createSketchFeatureIds(2);
  const drilled = createBodyFeatureIds();
  b.stage('Screw holes', 'Holes', [
    commands.addSketch({
      name: 'Screw positions',
      planeRef: { type: 'canonical', plane: 'XY', offset: PLATE },
      objects: ['-', '+'].map((sign) => ({
        objectKind: 'point',
        x: '(' + width + ' ' + sign + ' ' + apart + ') / 2',
        y: SCREWS
      })),
      ids: screwSketch
    }),
    commands.holeBody({
      name: 'Screw holes',
      targetBodyId: blank.bodyId,
      faceHash: face.hash,
      faceReference: face.reference,
      style: 'countersink',
      diameter: 'hole_d',
      countersinkDiameter: 'hole_d + 4',
      countersinkAngleDeg: 90,
      depthMode: 'through',
      position: { u: 0, v: 0 },
      points: {
        sketchId: screwSketch.sketchId,
        pointIds: screwSketch.objectNodeIds
      },
      ids: drilled
    })
  ]);

  const outline = frontOutline(arms, width, ears);
  const frontSketch = createSketchFeatureIds(outline.length);
  const front = createBodyFeatureIds();
  const rack = createBodyFeatureIds();
  b.stage('Front view', 'Front', [
    commands.addSketch({
      name: 'Front outline',
      planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
      objects: outline,
      ids: frontSketch
    }),
    commands.extrudeSketch({
      name: 'Front shape',
      sketchId: frontSketch.sketchId,
      distance: 'reach + ' + (PLATE + 6 + 2 * PAST),
      startOffset: -PAST,
      profiles: [{ all: true, sourceEntityIds: frontSketch.objectNodeIds }],
      ids: front
    }),
    commands.booleanBodies({
      name: 'Trim to front shape',
      operation: 'intersect',
      targetBodyIds: [drilled.bodyId, front.bodyId],
      ids: rack
    })
  ]);

  // Rounding follows every edge that carries on smoothly, so a corner picks a
  // whole run: out over one arm, along the plate and out over the next.
  const curves = pickEdges(
    await sync(b.document),
    rack.bodyId,
    (p) => Math.abs(p.z - PLATE) < 0.01,
    (span) => span.x > 0.01 && span.y > 0.01
  );
  const corners = requireReferencedEdges(
    // All but the rims of the screw holes, the only closed curves.
    curves.filter(
      ({ points: p }) => Math.hypot(p[0]! - p.at(-3)!, p[1]! - p.at(-2)!) > 0.01
    ),
    'plate corners',
    { count: outline.filter((o) => o.objectKind === 'arc').length }
  );
  const rounded = createBodyFeatureIds();
  b.stage('Round edges', 'Finished', [
    commands.filletEdges({
      name: 'Round edges',
      targetBodyId: rack.bodyId,
      edgeHashes: corners.hashes,
      edgeReferences: corners.references,
      size: 'edge_r',
      ids: rounded
    }),
    commands.renameNode({ nodeId: rounded.bodyNodeId, name }),
    commands.setNodeMetadata(
      { nodeId: rounded.bodyNodeId, metadata: { color: '#ed3c2f' } },
      name + ' finish'
    )
  ]);
}
