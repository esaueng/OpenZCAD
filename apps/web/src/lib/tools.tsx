import type { ReactNode } from 'react';
import {
  AlignStartVertical,
  Axis3d,
  Bolt,
  Box,
  Cog,
  Cone,
  Crosshair,
  Cylinder,
  Drill,
  Grip,
  FlipHorizontal2,
  ImagePlus,
  LocateFixed,
  Move3d,
  PenLine,
  Radius,
  Rotate3d,
  Scaling,
  SquaresIntersect,
  SquaresSubtract,
  SquaresUnite,
  Torus,
  WrapText
} from 'lucide-react';
import {
  chamferGlyph,
  circularPatternGlyph,
  draftGlyph,
  extrudeGlyph,
  gearTeethGlyph,
  gridPatternGlyph,
  helicalSweepGlyph,
  linearPatternGlyph,
  loftGlyph,
  mirrorPatternGlyph,
  pathPatternGlyph,
  pointPatternGlyph,
  planeGlyph,
  revolveGlyph,
  bendGlyph,
  sheetMetalGlyph,
  shellGlyph,
  solidOffsetGlyph,
  sphereGlyph,
  splitGlyph,
  sweepGlyph,
  thickenGlyph,
  threadGlyph
} from './toolIcons';
import type { DerivedBodyRepresentation } from '@openzcad/shared';
import { platformShortcutLabel } from './platformShortcut';

export type ToolId =
  | 'box'
  | 'cylinder'
  | 'sphere'
  | 'cone'
  | 'torus'
  | 'sketch'
  | 'datum-plane'
  | 'datum-axis'
  | 'datum-point'
  | 'datum-csys'
  | 'reference-image'
  | 'extrude'
  | 'revolve'
  | 'loft'
  | 'sweep'
  | 'helical-sweep'
  | 'union'
  | 'subtract'
  | 'intersect'
  | 'transform'
  | 'scale'
  | 'axis-rotate'
  | 'align'
  | 'mirror'
  | 'split'
  | 'shell'
  | 'rib'
  | 'wrap'
  | 'solid-offset'
  | 'draft'
  | 'thicken'
  | 'hole'
  | 'gear'
  | 'gear-teeth'
  | 'thread'
  | 'sheet-metal'
  | 'bend'
  | 'standard-part'
  | 'fillet'
  | 'chamfer'
  | 'linear-pattern'
  | 'circular-pattern'
  | 'grid-pattern'
  | 'point-pattern'
  | 'path-pattern'
  | 'mirror-pattern';

/**
 * The five groups of the feature tools, in workflow order: make something,
 * turn a sketch into a solid, finish its edges and faces, work on whole
 * bodies, repeat. Each group is a fold in the workspace column.
 */
export type ToolGroup =
  'create' | 'from-sketch' | 'edges-faces' | 'bodies' | 'pattern';

export interface ToolMeta {
  label: string;
  /**
   * The name on the tool's tile, where the group header already carries
   * the context: "Linear" under Pattern says what "Linear pattern" says in
   * the command search. Absent means the label is short enough as it is.
   */
  short?: string;
  icon: ReactNode;
  group: ToolGroup;
  /**
   * The tool's default key, if it has one. The user's keymap can replace it,
   * so surfaces read `useKeymap()` rather than this.
   */
  shortcut?: string;
  /** One-line description for tooltips and the command palette. */
  hint: string;
}

export const PRIMITIVE_TOOLS: ToolId[] = [
  'box',
  'cylinder',
  'sphere',
  'cone',
  'torus'
];

const icon = (node: ReactNode) => node;

// Every tool has its own glyph: the rail shows the icon alone, and two
// tools sharing one icon read as the same tool. Nor does a tool borrow
// another surface's glyph (the viewer's grid and section, a panel's layers,
// the app's settings, the sketch's spline): see ./toolIcons for the drawn
// ones.
export const TOOL_META: Record<ToolId, ToolMeta> = {
  sketch: {
    label: 'Sketch',
    icon: icon(<PenLine size={16} aria-hidden="true" />),
    group: 'create',
    shortcut: 'S',
    hint: 'Draw a 2D profile on a plane'
  },
  'datum-plane': {
    label: 'Plane',
    icon: planeGlyph,
    group: 'create',
    hint: 'A plane to sketch, split or mirror on'
  },
  'datum-axis': {
    label: 'Axis',
    icon: icon(<Axis3d size={16} aria-hidden="true" />),
    group: 'create',
    hint: 'Axis along an edge, cylinder or two points'
  },
  'datum-point': {
    label: 'Point',
    icon: icon(<Crosshair size={16} aria-hidden="true" />),
    group: 'create',
    hint: 'A point at coordinates, an edge end, midpoint or arc centre'
  },
  'datum-csys': {
    label: 'Coordinate system',
    icon: icon(<LocateFixed size={16} aria-hidden="true" />),
    group: 'create',
    hint: 'A named frame from three points, a plane, or a placement'
  },
  'reference-image': {
    label: 'Image',
    icon: icon(<ImagePlus size={16} aria-hidden="true" />),
    group: 'create',
    hint: 'A picture to trace over'
  },
  box: {
    label: 'Box',
    icon: icon(<Box size={16} aria-hidden="true" />),
    group: 'create',
    shortcut: 'B',
    hint: 'Rectangular solid'
  },
  cylinder: {
    label: 'Cylinder',
    icon: icon(<Cylinder size={16} aria-hidden="true" />),
    group: 'create',
    shortcut: 'C',
    hint: 'Circular solid'
  },
  sphere: {
    label: 'Sphere',
    icon: sphereGlyph,
    group: 'create',
    hint: 'Ball solid'
  },
  cone: {
    label: 'Cone',
    icon: icon(<Cone size={16} aria-hidden="true" />),
    group: 'create',
    hint: 'Tapered solid'
  },
  torus: {
    label: 'Torus',
    icon: icon(<Torus size={16} aria-hidden="true" />),
    group: 'create',
    hint: 'Ring solid'
  },
  extrude: {
    label: 'Extrude',
    icon: extrudeGlyph,
    group: 'from-sketch',
    shortcut: 'E',
    hint: 'Push a sketch into a solid'
  },
  'sheet-metal': {
    label: 'Sheet metal',
    short: 'Sheet',
    icon: sheetMetalGlyph,
    group: 'from-sketch',
    hint: 'Turn sketch cells into a flat sheet to bend'
  },
  bend: {
    label: 'Bend',
    icon: bendGlyph,
    group: 'edges-faces',
    hint: 'Bend a sheet-metal part along lines on it'
  },
  revolve: {
    label: 'Revolve',
    icon: revolveGlyph,
    group: 'from-sketch',
    shortcut: 'R',
    hint: 'Spin a sketch around an axis'
  },
  loft: {
    label: 'Loft',
    icon: loftGlyph,
    group: 'from-sketch',
    hint: 'Blend through two or more profiles'
  },
  sweep: {
    label: 'Sweep',
    icon: sweepGlyph,
    group: 'from-sketch',
    hint: 'Carry a profile along a path'
  },
  'helical-sweep': {
    label: 'Helical sweep',
    short: 'Helical',
    icon: helicalSweepGlyph,
    group: 'from-sketch',
    hint: 'Coil a profile around an axis'
  },
  fillet: {
    label: 'Fillet',
    icon: icon(<Radius size={16} aria-hidden="true" />),
    group: 'edges-faces',
    hint: 'Pick an edge, then set its radius'
  },
  chamfer: {
    label: 'Chamfer',
    icon: chamferGlyph,
    group: 'edges-faces',
    hint: 'Pick an edge, then set its distance'
  },
  hole: {
    label: 'Hole',
    icon: icon(<Drill size={16} aria-hidden="true" />),
    group: 'edges-faces',
    hint: 'Drill a hole into a flat face'
  },
  gear: {
    label: 'Gear',
    icon: icon(<Cog size={16} aria-hidden="true" />),
    group: 'create',
    hint: 'Add a gear, rack or worm'
  },
  'standard-part': {
    label: 'Standard part',
    short: 'Part',
    icon: icon(<Bolt size={16} aria-hidden="true" />),
    group: 'create',
    hint: 'Add a screw, nut, washer, insert, dowel pin or bearing'
  },
  'gear-teeth': {
    label: 'Gear teeth',
    icon: gearTeethGlyph,
    group: 'edges-faces',
    hint: 'Cut teeth on a boss or bore'
  },
  thread: {
    label: 'Thread',
    icon: threadGlyph,
    group: 'edges-faces',
    hint: 'Model a screw thread on a boss or in a bore, sized for printing'
  },
  shell: {
    label: 'Shell',
    icon: shellGlyph,
    group: 'edges-faces',
    hint: 'Hollow a body, opening faces'
  },
  rib: {
    label: 'Rib',
    icon: icon(<Grip size={16} aria-hidden="true" />),
    group: 'edges-faces',
    hint: 'A rib or web from an open sketch profile'
  },
  wrap: {
    label: 'Wrap',
    icon: icon(<WrapText size={16} aria-hidden="true" />),
    group: 'edges-faces',
    hint: 'Emboss or engrave sketch regions onto a cylinder'
  },
  draft: {
    label: 'Draft',
    icon: draftGlyph,
    group: 'edges-faces',
    hint: 'Taper faces along a pull direction'
  },
  thicken: {
    label: 'Thicken',
    icon: thickenGlyph,
    group: 'edges-faces',
    hint: 'Turn a face into a solid wall'
  },
  'solid-offset': {
    label: 'Solid offset',
    short: 'Offset',
    icon: solidOffsetGlyph,
    group: 'edges-faces',
    hint: 'Grow a whole body outward'
  },
  transform: {
    label: 'Move',
    icon: icon(<Move3d size={16} aria-hidden="true" />),
    group: 'bodies',
    shortcut: 'M',
    hint: 'Translate or rotate a body'
  },
  scale: {
    label: 'Scale',
    icon: icon(<Scaling size={16} aria-hidden="true" />),
    group: 'bodies',
    hint: 'Resize a body uniformly'
  },
  'axis-rotate': {
    label: 'Rotate about axis',
    short: 'Rotate',
    icon: icon(<Rotate3d size={16} aria-hidden="true" />),
    group: 'bodies',
    hint: 'Turn a body about an axis'
  },
  align: {
    label: 'Align',
    icon: icon(<AlignStartVertical size={16} aria-hidden="true" />),
    group: 'bodies',
    hint: 'Place a body face to face on another'
  },
  mirror: {
    label: 'Mirror',
    icon: icon(<FlipHorizontal2 size={16} aria-hidden="true" />),
    group: 'bodies',
    hint: 'Reflect a copy of a body'
  },
  split: {
    label: 'Split',
    icon: splitGlyph,
    group: 'bodies',
    hint: 'Cut a body in two along a plane'
  },
  union: {
    label: 'Union',
    icon: icon(<SquaresUnite size={16} aria-hidden="true" />),
    group: 'bodies',
    shortcut: 'U',
    hint: 'Merge bodies into one'
  },
  subtract: {
    label: 'Subtract',
    icon: icon(<SquaresSubtract size={16} aria-hidden="true" />),
    group: 'bodies',
    shortcut: 'X',
    hint: 'Cut bodies out of a base body'
  },
  intersect: {
    label: 'Intersect',
    icon: icon(<SquaresIntersect size={16} aria-hidden="true" />),
    group: 'bodies',
    shortcut: 'I',
    hint: 'Keep only the overlap of bodies'
  },
  'linear-pattern': {
    label: 'Linear pattern',
    short: 'Linear',
    icon: linearPatternGlyph,
    group: 'pattern',
    hint: 'Repeat a body along an axis'
  },
  'circular-pattern': {
    label: 'Circular pattern',
    short: 'Circular',
    icon: circularPatternGlyph,
    group: 'pattern',
    hint: 'Repeat a body around an axis'
  },
  'grid-pattern': {
    label: 'Grid pattern',
    short: 'Grid',
    icon: gridPatternGlyph,
    group: 'pattern',
    hint: 'Repeat a body along two directions'
  },
  'point-pattern': {
    label: 'Point pattern',
    short: 'Points',
    icon: pointPatternGlyph,
    group: 'pattern',
    hint: 'Repeat a body or a feature at sketch points'
  },
  'path-pattern': {
    label: 'Path pattern',
    short: 'Path',
    icon: pathPatternGlyph,
    group: 'pattern',
    hint: 'Repeat a body or a feature along sketch lines and arcs'
  },
  'mirror-pattern': {
    label: 'Mirror pattern',
    short: 'Mirror',
    icon: mirrorPatternGlyph,
    group: 'pattern',
    hint: 'Repeat a body or a feature reflected in a plane'
  }
};

export const TOOL_GROUPS: { id: ToolGroup; label: string; tools: ToolId[] }[] =
  [
    {
      id: 'create',
      label: 'Create',
      tools: [
        'sketch',
        'datum-plane',
        'datum-axis',
        'datum-point',
        'datum-csys',
        'reference-image',
        ...PRIMITIVE_TOOLS,
        'gear',
        'standard-part'
      ]
    },
    {
      id: 'from-sketch',
      label: 'From sketch',
      tools: [
        'extrude',
        'sheet-metal',
        'revolve',
        'loft',
        'sweep',
        'helical-sweep'
      ]
    },
    {
      id: 'edges-faces',
      label: 'Edges & faces',
      tools: [
        'fillet',
        'chamfer',
        'hole',
        'thread',
        'gear-teeth',
        'bend',
        'shell',
        'rib',
        'wrap',
        'draft',
        'thicken',
        'solid-offset'
      ]
    },
    {
      id: 'bodies',
      label: 'Bodies',
      tools: [
        'transform',
        'scale',
        'axis-rotate',
        'align',
        'mirror',
        'split',
        'union',
        'subtract',
        'intersect'
      ]
    },
    {
      id: 'pattern',
      label: 'Pattern',
      tools: [
        'linear-pattern',
        'circular-pattern',
        'grid-pattern',
        'point-pattern',
        'path-pattern',
        'mirror-pattern'
      ]
    }
  ];

/** Every group id, in the order the palette shows them. */
export const TOOL_GROUP_IDS: readonly ToolGroup[] = TOOL_GROUPS.map(
  (group) => group.id
);

export interface ToolAvailability {
  /** Central collaboration/lease refusal applied to every mutating tool. */
  editDisabledReason?: string | null;
  /**
   * The workspace explains `editDisabledReason` in a notice of its own (the
   * live-session one, design review I10). Tools stay greyed, but their rows
   * keep their own descriptions instead of 35 copies of the reason.
   */
  editDisabledExplained?: boolean;
  sketchCount: number;
  /**
   * Sketches with at least one closed region. A sketch that is only an open
   * chain can be moved but not extruded, revolved, lofted or swept; leaving
   * those tiles lit on it hands the user a refusal instead of a hint.
   * Defaults to `sketchCount` for callers that have not analysed profiles.
   */
  closedProfileSketchCount?: number;
  /**
   * Bodies committed to the document. A preview in flight is not one of
   * them: a Fillet tile that lights up on a ghost body refuses the click.
   */
  liveBodyCount: number;
  /**
   * A Union, Subtract or Intersect command is running. Its sibling
   * operations switch it, keeping the bodies it holds, so they stay offered
   * whatever the body count: an edited boolean has consumed its sources
   * into one result (#1654).
   */
  booleanCommandRunning?: boolean;
  /** Exact projection matches the visible project/version (not stale). */
  exactGeometryReady: boolean;
  /** An exact edge is picked in the viewport (enables fillet/chamfer). */
  hasEdgeSelected: boolean;
  /**
   * Whether a live body has a cylindrical face for Thread or Gear teeth to
   * pick: false only when every live body's faces are known and none is;
   * undefined while that is not known, which leaves the tools offered.
   */
  hasCylindricalFace?: boolean;
  /**
   * Whether a live body is a sheet-metal part Bend can work on; undefined
   * when not known, which leaves Bend offered.
   */
  hasSheetMetalBody?: boolean;
}

/**
 * Whether a live (not consumed, not hidden) body has a cylindrical face:
 * true as soon as one does, false only when every live body's faces are all
 * known and none is, undefined otherwise (topology not built yet).
 */
export function liveCylindricalFace(
  bodies: Readonly<
    Record<string, Pick<DerivedBodyRepresentation, 'bodyId' | 'consumed' | 'topology'>>
  > | null,
  hidden: ReadonlySet<string>
): boolean | undefined {
  if (!bodies) return undefined;
  let known = true;
  for (const body of Object.values(bodies)) {
    if (body.consumed || hidden.has(body.bodyId)) continue;
    const faces = body.topology?.faces;
    if (!faces) {
      known = false;
      continue;
    }
    for (const face of faces) {
      const surface = face.geometry?.surfaceType.toLowerCase();
      if (surface === 'cylinder') return true;
      if (surface === undefined) known = false;
    }
  }
  return known ? false : undefined;
}

/**
 * The availability an edit of a stored feature is judged by: what a new
 * feature needs on screen (two live bodies for a boolean, closed profiles
 * for a loft, a sheet-metal body for Bend) the stored feature already names,
 * even consumed, hidden, or failed with no body to show (M16: History opens
 * a sheet-metal feature's Bend to repair it).
 */
export function editAvailability(avail: ToolAvailability): ToolAvailability {
  return {
    ...avail,
    liveBodyCount: Number.POSITIVE_INFINITY,
    sketchCount: Number.POSITIVE_INFINITY,
    closedProfileSketchCount: Number.POSITIVE_INFINITY,
    hasSheetMetalBody: true
  };
}

/**
 * What a tool's row or tooltip says: why it cannot run, or its own hint
 * while the workspace explains a shared lock elsewhere.
 */
export function toolDescription(
  tool: ToolId,
  avail: ToolAvailability,
  hint: string
): string {
  const reason = toolDisabledReason(tool, avail);
  return reason === null ||
    (avail.editDisabledExplained && reason === avail.editDisabledReason)
    ? hint
    : reason;
}

/** Why a tool cannot run right now, or null when it can. */
/**
 * Why Extrude, Revolve or Sheet Metal cannot start: sketches exist but none
 * has a closed profile. Extrude replaces it with its own guidance, which
 * names the open sketch and why.
 */
export const CLOSE_SKETCH_PROFILE_FIRST = 'Close a sketch profile first';

export function toolDisabledReason(
  tool: ToolId,
  avail: ToolAvailability
): string | null {
  if (avail.editDisabledReason) {
    return avail.editDisabledReason;
  }
  if ((tool === 'fillet' || tool === 'chamfer') && !avail.exactGeometryReady) {
    return 'Waiting for exact geometry';
  }
  if (
    (tool === 'mirror' ||
      tool === 'split' ||
      tool === 'shell' ||
      tool === 'solid-offset' ||
      tool === 'rib' ||
      tool === 'wrap' ||
      tool === 'draft' ||
      tool === 'thicken' ||
      tool === 'hole' ||
      tool === 'thread' ||
      tool === 'gear-teeth' ||
      tool === 'bend') &&
    !avail.exactGeometryReady
  ) {
    return 'Waiting for exact geometry';
  }
  const closedProfiles = avail.closedProfileSketchCount ?? avail.sketchCount;
  if (
    (tool === 'extrude' || tool === 'revolve' || tool === 'sheet-metal') &&
    closedProfiles === 0
  ) {
    return avail.sketchCount === 0
      ? 'Create a sketch first'
      : CLOSE_SKETCH_PROFILE_FIRST;
  }
  if (tool === 'loft' && closedProfiles < 2) {
    return 'Create at least two closed sketch profiles';
  }
  if ((tool === 'sweep' || tool === 'helical-sweep') && closedProfiles === 0) {
    return 'Create a closed sketch profile first';
  }
  if (
    (tool === 'union' || tool === 'subtract' || tool === 'intersect') &&
    avail.liveBodyCount < 2 &&
    !avail.booleanCommandRunning
  ) {
    return 'Needs at least two bodies';
  }
  // Align moves one body onto another's face.
  if (tool === 'align' && avail.liveBodyCount < 2) {
    return 'Needs at least two bodies';
  }
  if (tool === 'align' && !avail.exactGeometryReady) {
    return 'Waiting for exact geometry';
  }
  if (
    tool === 'transform' &&
    avail.liveBodyCount < 1 &&
    avail.sketchCount < 1
  ) {
    return 'Needs a body or a sketch';
  }
  if (
    (tool === 'scale' ||
      tool === 'axis-rotate' ||
      tool === 'mirror' ||
      tool === 'split' ||
      tool === 'shell' ||
      tool === 'solid-offset' ||
      tool === 'rib' ||
      tool === 'wrap' ||
      tool === 'draft' ||
      tool === 'thicken' ||
      tool === 'hole' ||
      tool === 'thread' ||
      tool === 'gear-teeth') &&
    avail.liveBodyCount < 1
  ) {
    return 'Needs a body';
  }
  if ((tool === 'fillet' || tool === 'chamfer') && avail.liveBodyCount < 1) {
    return 'Needs a body';
  }
  // A box-only model offered both, and neither could succeed: each waits on
  // a pick that is not there to make.
  if (
    (tool === 'thread' || tool === 'gear-teeth') &&
    avail.hasCylindricalFace === false
  ) {
    return 'Needs a cylindrical face';
  }
  if (tool === 'bend' && avail.hasSheetMetalBody === false) {
    return 'Needs a sheet-metal body';
  }
  if (
    (tool === 'linear-pattern' ||
      tool === 'circular-pattern' ||
      tool === 'grid-pattern' ||
      tool === 'point-pattern' ||
      tool === 'path-pattern' ||
      tool === 'mirror-pattern') &&
    avail.liveBodyCount < 1
  ) {
    return 'Needs a body';
  }
  return null;
}

/**
 * Tooltip text: label, shortcut, and either the hint or the disabled reason.
 * The shortcut is the live keymap's (`useKeymap`), null when unbound; the
 * default stands in for callers with no keymap to hand.
 */
export function toolTitle(
  tool: ToolId,
  avail: ToolAvailability,
  shortcut: string | null = TOOL_META[tool].shortcut ?? null
): string {
  const meta = TOOL_META[tool];
  const key = shortcut ? ` (${platformShortcutLabel(shortcut)})` : '';
  const reason = toolDisabledReason(tool, avail);
  return `${meta.label}${key} — ${reason ?? meta.hint}`;
}
