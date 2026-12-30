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
 * corners beside it. They meet end to end at `ROOT`. Overlapping, the rounding
 * that runs over both does not build.
 */
const NECK = 6;
const INSIDE = 4;

// Heights up the wall from the underside of the arms.
const ROOT = 'arm_h + 6';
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

/** An arm from the side: x runs up the wall and y out from it. */
function armProfile(): SketchObjectData[] {
  const top = 'reach + ' + (PLATE + 6);
  const hook = 'arm_h * 0.75';
  // Larger than the rounding that runs around it.
  const tip = '(edge_r + 0.5)';
  const tipX = 'arm_h + 8 - ' + tip;
  // The underside climbs at 45 degrees from the throat to the lip.
  const lip = 'reach + ' + PLATE + ' + ' + tip + ' * tan(22.5)';
  const throat = 'reach + ' + (PLATE - 8) + ' - 3 * tan(22.5)';
  return [
    line(0, 0, 0, top + ' - ' + hook),
    arc(hook, top + ' - ' + hook, hook, 90),
    line(hook, top, tipX, top),
    arc(tipX, top + ' - ' + tip, tip, 0),
    line('arm_h + 8', top + ' - ' + tip, 'arm_h + 8', lip),
    arc(tipX, lip, tip, 315, 360),
    line(
      tipX + ' + ' + tip + ' * cos(45)',
      lip + ' - ' + tip + ' * cos(45)',
      'arm_h + 3 - 3 * cos(45)',
      throat + ' + 3 * cos(45)'
    ),
    arc('arm_h + 3', throat, 3, 135, 180),
    line('arm_h', throat, 'arm_h', PLATE + NECK),
    arc(ROOT, PLATE + NECK, NECK, 180),
    line(ROOT, PLATE, ROOT, 0),
    line(ROOT, 0, 0, 0)
  ];
}

/** The plate from the front, with a foot below it for each arm. */
function plateOutline(
  arms: string[],
  width: string,
  ears: boolean
): SketchObjectData[] {
  const corner = ears ? 'min(corner_r, 9)' : 'corner_r';
  const right = width + ' - ' + corner;
  const low = ears ? FRONT + ' + ' + corner : 0;
  const high = BACK + ' - ' + corner;
  const outline: SketchObjectData[] = [];
  arms.forEach((x, i) => {
    const end = x + ' + arm';
    const next = arms[i + 1];
    outline.push(line(x, 0, end, 0));
    if (i || ears)
      outline.push(
        arc(x + ' - ' + INSIDE, ROOT, INSIDE, 0),
        line(x, ROOT, x, 0)
      );
    if (next || ears)
      outline.push(
        line(end, 0, end, ROOT),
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
 * ears outside the arms. Every length stays editable in the project; a rack
 * made without ears stops its screws at the last place that fits.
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
    // Less than any corner it runs around, and than half an arm.
    ['edge_r', 'min(3, arm / 4, corner_r * 0.75)', 'Edge rounding']
  ] as const;
  b.stage('Define details', 'Details', [
    ...details.flatMap(([name, expression, description]) => [
      commands.setParameter({ name, expression, ids: createParameterIds() }),
      commands.setParameterDescription({ name, description })
    ]),
    ...(ears
      ? []
      : [
          commands.setParameterDescription({
            name: 'spacing',
            description: 'Screw spacing, limited to fit this plate'
          })
        ])
  ]);

  const outline = plateOutline(arms, width, ears);
  const plateSketch = createSketchFeatureIds(outline.length);
  const plate = createBodyFeatureIds();
  b.stage('Back plate', 'Plate', [
    commands.addSketch({
      name: 'Plate outline',
      planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
      objects: outline,
      ids: plateSketch
    }),
    commands.extrudeSketch({
      name: 'Plate',
      sketchId: plateSketch.sketchId,
      distance: PLATE,
      profiles: [{ all: true, sourceEntityIds: plateSketch.objectNodeIds }],
      ids: plate
    })
  ]);

  const face = (await sync(b.document)).bodyRepresentations[
    plate.bodyId
  ]?.topology?.faces.find(({ geometry }) => (geometry?.normal?.z ?? 0) > 0.999);
  if (!face?.reference)
    throw new Error('Could not find the front of the plate.');
  const apart = ears
    ? 'spacing'
    : 'min(spacing, ' + inner + ' - 2 * hole_d - 12)';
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
      targetBodyId: plate.bodyId,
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

  const profile = armProfile();
  const armSketch = createSketchFeatureIds(profile.length);
  let rack = drilled;
  b.stage('Arms', 'Arms', [
    commands.addSketch({
      name: 'Arm profile',
      planeRef: { type: 'canonical', plane: 'YZ', offset: 0 },
      objects: profile,
      ids: armSketch
    }),
    ...arms.map((x, i) => {
      const targetBodyId = rack.bodyId;
      rack = createBodyFeatureIds();
      return commands.extrudeSketch({
        name: 'Arm ' + (i + 1),
        sketchId: armSketch.sketchId,
        distance: 'arm',
        startOffset: x,
        operation: 'add',
        targetBodyId,
        profiles: [{ all: true, sourceEntityIds: armSketch.objectNodeIds }],
        ids: rack
      });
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
