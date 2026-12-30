import { printablesModels } from './printablesModels';

/** The public catalog is a closed list of recipes, never a lookup by project id. */
export interface ModelField {
  key: string;
  label: string;
  initial: number;
  min: number;
  max: number;
  integer?: boolean;
  choices?: readonly number[];
  /** Initial joint setting, kept on the assembly rather than a length parameter. */
  motion?: 'deg' | 'mm';
}

function field(
  key: string,
  label: string,
  initial: number,
  min: number,
  max: number,
  integer = false
): ModelField {
  return { key, label, initial, min, max, integer };
}

function motion(
  label: string,
  initial: number,
  max: number,
  unit: 'mm' | 'deg'
): ModelField {
  return { ...field('position', label, initial, 0, max), motion: unit };
}

// Bounds are independent: every combination must leave material around each
// cut, avoid intersecting fins and preserve the picked finishing edges.
export const publicModels = [
  ...printablesModels,
  {
    slug: 'hammer-holder',
    name: 'Custom hammer holder',
    category: 'Workshop',
    description:
      'Our curved-arm wall mount, resized to your handle, hammer head and screws. Holds one to three hammers.',
    fields: [
      field('opening', 'Handle clearance', 36, 18, 65),
      field('reach', 'Clear depth', 34, 22, 85),
      field('arm', 'Arm width', 14, 6, 16),
      field('spacing', 'Screw spacing', 30, 20, 180),
      field('hole_d', 'Screw hole diameter', 5, 3, 9),
      field('corner_r', 'Corner radius', 14, 2, 16),
      field('hammers', 'Hammer count', 1, 1, 3, true)
    ]
  },
  {
    slug: 'gridfinity-bin',
    name: 'Gridfinity bin',
    category: 'Storage',
    description:
      'Divide a drawer bin into equal compartments on a 42 mm grid. Flat rim without a stacking lip.',
    fields: [
      field('wide', 'Width in grid units', 2, 1, 4, true),
      field('deep', 'Depth in grid units', 1, 1, 4, true),
      field('high', 'Height in 7 mm units', 6, 2, 12, true),
      field('columns', 'Compartment columns', 2, 1, 4, true),
      field('rows', 'Compartment rows', 1, 1, 4, true),
      field('magnets', 'Magnet pockets', 0, 0, 1, true)
    ]
  },
  {
    slug: 'spur-gear-drive',
    name: 'Spur gear drive',
    category: 'Assemblies',
    description:
      'Turn a 20-tooth pinion and drive a 40-tooth wheel at half speed.',
    fields: [
      field('face_w', 'Gear face width', 9, 4, 16),
      field('shaft_d', 'Axle diameter', 9, 6, 14),
      field('mount_d', 'Mounting hole diameter', 5, 3, 8),
      motion('Pinion angle', 18, 360, 'deg')
    ]
  },
  {
    slug: 'radial-impeller',
    name: 'Radial impeller',
    category: 'Components',
    description:
      'Eight straight vanes on a backing disc with a bored drive hub.',
    fields: [
      field('diameter', 'Disc diameter', 86, 60, 140),
      field('vane_h', 'Vane height', 16, 6, 36),
      field('vane_t', 'Vane thickness', 3, 1.5, 5),
      field('bore_d', 'Shaft diameter', 8, 3, 14)
    ]
  },
  {
    slug: 'linear-slide',
    name: 'Linear slide',
    category: 'Assemblies',
    description:
      'Move a drilled carriage along two guide rods between end supports.',
    fields: [
      field('length', 'Overall length', 168, 136, 250),
      field('width', 'Carriage length', 40, 26, 48),
      field('rod_d', 'Guide rod diameter', 12, 8, 16),
      motion('Travel', 35, 60, 'mm')
    ]
  },
  {
    slug: 'vented-enclosure',
    name: 'Vented enclosure',
    category: 'Assemblies',
    description:
      'Lift a vented lid off a circuit board on four integral mounting posts.',
    fields: [
      field('width', 'Outside width', 112, 84, 180),
      field('depth', 'Outside depth', 78, 66, 140),
      field('height', 'Case height', 35, 26, 70),
      motion('Lid lift', 24, 60, 'mm')
    ]
  },
  {
    slug: 'flywheel',
    name: 'Flywheel',
    category: 'Components',
    description:
      'Six lightening holes, a raised rim and a hub with two drive pin holes.',
    fields: [
      field('diameter', 'Rim diameter', 100, 84, 150),
      field('thickness', 'Web thickness', 7, 4, 14),
      field('bore_d', 'Shaft diameter', 12, 7, 18),
      field('pin_d', 'Drive pin diameter', 3, 2, 4)
    ]
  },
  {
    slug: 'barrel-hinge',
    name: 'Barrel hinge',
    category: 'Assemblies',
    description: 'Swing a three-knuckle hinge around a removable headed pin.',
    fields: [
      field('wing', 'Leaf reach from axis', 36, 26, 65),
      field('span', 'Hinge height', 72, 48, 120),
      field('pin_d', 'Pin diameter', 6, 3, 9),
      field('hole_d', 'Fixing hole diameter', 5, 2, 8),
      motion('Swing angle', 32, 100, 'deg')
    ]
  },
  {
    slug: 'pillow-block',
    name: 'Pillow block',
    category: 'Mounting',
    description:
      'Raised bearing housing with a stepped shaft seat and two mounting feet.',
    fields: [
      field('seat_d', 'Bearing seat diameter', 32, 20, 52),
      field('bore_d', 'Through bore diameter', 14, 6, 18),
      field('depth', 'Housing depth', 25, 16, 45),
      field('mount_d', 'Bolt diameter', 8, 4, 10)
    ]
  },
  {
    slug: 'arbor-press',
    name: 'Arbor press',
    category: 'Assemblies',
    description:
      'Slide the ram, cross handle and round pressing foot together in a C-frame.',
    fields: [
      field('depth', 'Frame depth', 42, 32, 65),
      field('rod_d', 'Ram diameter', 18, 14, 26),
      field('pad_d', 'Foot diameter', 38, 30, 46),
      motion('Downstroke', 20, 42, 'mm')
    ]
  },
  {
    slug: 't-slot-rail',
    name: 'T-slot rail',
    category: 'Components',
    description:
      'Four undercut T-slots and a center bore run the length of the extrusion.',
    fields: [
      field('size', 'Profile width', 40, 36, 64),
      field('length', 'Rail length', 86, 30, 240),
      field('slot', 'Slot opening', 8, 5, 10),
      field('bore_d', 'Center bore diameter', 6, 3, 9)
    ]
  },
  {
    slug: 'rotary-table',
    name: 'Rotary table',
    category: 'Assemblies',
    description:
      'Turn a slotted indexing plate around a fixed spindle and retaining cap.',
    fields: [
      field('disk_d', 'Turntable diameter', 110, 90, 150),
      field('thickness', 'Plate thickness', 12, 7, 20),
      field('hole_d', 'Index hole diameter', 6, 3, 8),
      motion('Table angle', 15, 360, 'deg')
    ]
  },
  {
    slug: 'machinist-v-block',
    name: 'Machinist V-block',
    category: 'Workshop',
    description:
      'A 90° channel supports round stock above a relief groove and mounting holes.',
    fields: [
      field('width', 'Block width', 86, 76, 140),
      field('depth', 'Block length', 58, 34, 120),
      field('groove', 'V depth', 17, 8, 20),
      field('hole_d', 'Bolt diameter', 6, 3, 9)
    ]
  },
  {
    slug: 'distribution-manifold',
    name: 'Distribution manifold',
    category: 'Workshop',
    description:
      'Four stepped outlets connect to a cross-drilled passage between mounting ears.',
    fields: [
      field('pitch', 'Outlet spacing', 24, 19, 48),
      field('port_d', 'Outlet diameter', 9, 5, 12),
      field('passage_d', 'Main bore diameter', 16, 14, 18),
      field('mount_d', 'Mounting hole diameter', 6, 3, 8)
    ]
  },
  {
    slug: 'mounting-bracket',
    name: 'Mounting bracket',
    category: 'Mounting',
    description: 'L-bracket with two base holes and a raised boss.',
    fields: [
      field('width', 'Width', 80, 72, 160),
      field('mount_inset', 'Hole inset', 16, 8, 26),
      field('mount_r', 'Mounting hole radius', 3, 1, 5)
    ]
  },
  {
    slug: 'phone-stand',
    name: 'Phone stand',
    category: 'Desk',
    description:
      'Angled phone slot with a solid base for a desk or nightstand.',
    fields: [
      field('width', 'Width', 76, 40, 160),
      field('slot', 'Slot width', 13, 7, 22),
      field('depth', 'Base depth', 65, 54, 100),
      field('height', 'Base height', 28, 18, 36)
    ]
  },
  {
    slug: 'fan-mount',
    name: 'Fan mount',
    category: 'Electronics',
    description: 'Square cooling fan frame with adjustable hole spacing.',
    fields: [
      field('pitch', 'Hole spacing', 105, 24, 160),
      field('hole_d', 'Screw diameter', 4.5, 2, 6),
      field('rim', 'Edge to hole center', 7.5, 5, 15),
      field('thickness', 'Thickness', 4, 1, 12)
    ]
  },
  {
    slug: 'divided-tray',
    name: 'Divided tray',
    category: 'Storage',
    description: 'Three equal bins for sorting screws, washers and nuts.',
    fields: [
      field('width', 'Total width', 150, 60, 300),
      field('depth', 'Depth', 76, 30, 200),
      field('height', 'Height', 32, 12, 80),
      field('wall', 'Wall and floor thickness', 2, 1, 6)
    ]
  },
  {
    slug: 'wire-spool',
    name: 'Wire spool',
    category: 'Components',
    description: 'Twin flanges and a hollow core for winding wire or cord.',
    fields: [
      field('core_d', 'Core diameter', 30, 16, 80),
      field('bore_d', 'Axle diameter', 8, 3, 12),
      field('length', 'Winding width', 35, 8, 100),
      field('lip', 'Flange overhang', 15, 4, 35),
      field('thickness', 'Flange thickness', 3, 1, 8)
    ]
  },
  {
    slug: 'drill-guide',
    name: 'Drill guide',
    category: 'Workshop',
    description: 'Drilling jig with a fence that rests against a board edge.',
    fields: [
      field('offset', 'Hole center from fence', 24, 8, 90),
      field('bore_d', 'Drill diameter', 6, 2, 12),
      field('thickness', 'Guide thickness', 12, 6, 24),
      field('fence', 'Fence drop', 18, 6, 40)
    ]
  },
  {
    slug: 'battery-holder',
    name: 'Battery holder',
    category: 'Storage',
    description: 'Six wells sized for AA, AAA or larger cylindrical batteries.',
    fields: [
      field('cell_d', 'Well diameter', 15, 9, 28),
      field('height', 'Rack height', 22, 10, 45),
      field('wall', 'Wall and floor thickness', 2, 1, 6)
    ]
  },
  {
    slug: 'cable-tie-mount',
    name: 'Cable tie mount',
    category: 'Mounting',
    description: 'Two screw holes and a raised bridge for a zip tie.',
    fields: [
      field('slot', 'Tie width clearance', 6, 3, 14),
      field('gap', 'Tie thickness clearance', 2.5, 1, 6),
      field('hole_d', 'Screw diameter', 4, 2, 6),
      field('thickness', 'Base thickness', 3, 2, 8)
    ]
  },
  {
    slug: 'heat-sink',
    name: 'Heat sink',
    category: 'Components',
    description: 'Parallel fins on a solid rectangular base.',
    fields: [
      field('fin_h', 'Fin height', 22, 8, 50),
      field('fin_t', 'Fin thickness', 3, 1, 4),
      field('fin_count', 'Fins', 8, 3, 8, true)
    ]
  },
  {
    slug: 'project-box',
    name: 'Project box',
    category: 'Electronics',
    description: 'Open electronics enclosure with a rectangular cable port.',
    fields: [
      field('width', 'Width', 90, 54, 220),
      field('depth', 'Depth', 56, 25, 170),
      field('height', 'Height', 36, 26, 120),
      field('wall', 'Wall and floor thickness', 2.4, 1, 5),
      field('port_w', 'Port width', 18, 6, 36),
      field('port_h', 'Port height', 10, 5, 15)
    ]
  },
  {
    slug: 'drawer-pull',
    name: 'Drawer pull',
    category: 'Desk',
    description: 'Bridge handle with two blind screw holes underneath.',
    fields: [
      field('pitch', 'Screw spacing', 96, 48, 220),
      field('height', 'Overall height', 30, 24, 60),
      field('width', 'Grip width', 16, 12, 32),
      field('hole_d', 'Pilot diameter', 3, 1.5, 6)
    ]
  },
  {
    slug: 'pipe-flange',
    name: 'Pipe flange',
    category: 'Components',
    description: 'Round flange with a raised hub and bolt circle.',
    fields: [
      field('bore_r', 'Bore radius', 12, 4, 18),
      field('bolt_r', 'Bolt hole radius', 3, 1, 5),
      field('bolt_count', 'Bolt holes', 6, 3, 12, true)
    ]
  },
  {
    slug: 'pipe-saddle',
    name: 'Pipe saddle',
    category: 'Mounting',
    description: 'Half-round cradle for a tube with a bolt hole on each side.',
    fields: [
      field('pipe_d', 'Tube diameter', 32, 10, 90),
      field('length', 'Cradle length', 24, 16, 80),
      field('base', 'Base under pipe', 6, 3, 18),
      field('hole_d', 'Bolt diameter', 5, 2, 8)
    ]
  },
  {
    slug: 'pcb-carrier',
    name: 'PCB carrier',
    category: 'Electronics',
    description: 'Circuit board base with four drilled standoffs.',
    fields: [
      field('pitch_x', 'Horizontal spacing', 58, 16, 220),
      field('pitch_y', 'Vertical spacing', 49, 16, 180),
      field('height', 'Standoff height', 8, 3, 30),
      field('hole_d', 'Hole diameter', 3.2, 1, 5),
      field('base', 'Base thickness', 3, 1, 10)
    ]
  },
  {
    slug: 'cable-comb',
    name: 'Cable comb',
    category: 'Desk',
    description:
      'Five open slots keep charging cables spaced along a desk edge.',
    fields: [
      field('slot', 'Slot width', 5, 2, 12),
      field('web', 'Space between slots', 4, 2, 12),
      field('length', 'Slot length', 14, 6, 36),
      field('thickness', 'Thickness', 10, 3, 24)
    ]
  },
  {
    slug: 'bench-dog',
    name: 'Bench dog',
    category: 'Workshop',
    description: 'Round workbench peg with a flat stop on the head.',
    fields: [
      field('peg_d', 'Peg diameter', 19.8, 10, 32),
      field('length', 'Peg length', 42, 12, 100),
      field('height', 'Stop height', 12, 4, 30),
      field('lip', 'Head overhang', 6, 3, 12)
    ]
  },
  {
    slug: 'parts-tray',
    name: 'Parts tray',
    category: 'Storage',
    description: 'Open tray for screws, fittings and small parts.',
    fields: [
      field('width', 'Width', 100, 30, 300),
      field('depth', 'Depth', 65, 30, 300),
      field('height', 'Height', 25, 10, 120),
      field('wall', 'Wall and base thickness', 2, 1, 6)
    ]
  },
  {
    slug: 'flanged-bushing',
    name: 'Flanged bushing',
    category: 'Components',
    description:
      'Sleeve bearing with a shoulder to stop it sliding through a panel.',
    fields: [
      field('bore_d', 'Bore diameter', 8, 3, 40),
      field('wall', 'Sleeve wall', 3, 1, 10),
      field('length', 'Sleeve length', 15, 4, 60),
      field('lip', 'Flange overhang', 5, 2, 15),
      field('thickness', 'Flange thickness', 3, 1, 12)
    ]
  },
  {
    slug: 'adapter-plate',
    name: 'Adapter plate',
    category: 'Mounting',
    description: 'Flat plate with four inset mounting holes.',
    fields: [
      field('width', 'Width', 100, 45, 300),
      field('depth', 'Depth', 60, 45, 300),
      field('thickness', 'Thickness', 5, 1, 25),
      field('inset', 'Hole inset', 10, 7, 16),
      field('hole_d', 'Hole diameter', 5, 1, 10)
    ]
  },
  {
    slug: 'vent-cover',
    name: 'Vent cover',
    category: 'Electronics',
    description: 'Slotted ventilation grille with four corner screw holes.',
    fields: [
      field('width', 'Width', 96, 40, 240),
      field('slot', 'Vent width', 4, 1.5, 10),
      field('web', 'Rib width', 3, 1.5, 8),
      field('thickness', 'Thickness', 3, 1, 12),
      field('hole_d', 'Hole diameter', 4, 2, 6)
    ]
  },
  {
    slug: 'sanding-block',
    name: 'Sanding block',
    category: 'Workshop',
    description: 'Flat hand sander with a finger groove along each side.',
    fields: [
      field('length', 'Length', 120, 50, 240),
      field('width', 'Width', 65, 36, 120),
      field('height', 'Height', 34, 26, 55),
      field('groove_r', 'Grip radius', 9, 4, 11)
    ]
  },
  {
    slug: 'pen-cup',
    name: 'Pen cup',
    category: 'Storage',
    description: 'Round desktop pot with an independently sized heavy base.',
    fields: [
      field('inner_d', 'Inside diameter', 72, 28, 140),
      field('height', 'Overall height', 95, 40, 180),
      field('wall', 'Wall thickness', 2.5, 1, 8),
      field('base', 'Base thickness', 6, 2, 16)
    ]
  },
  {
    slug: 'keyhole-hanger',
    name: 'Keyhole hanger',
    category: 'Mounting',
    description:
      'Slotted hanger plate for a recessed screw head and two fixings.',
    fields: [
      field('head_d', 'Head clearance', 11, 9, 16),
      field('slot', 'Shank clearance', 5, 2, 7),
      field('hole_d', 'Fixing hole diameter', 3.5, 2, 6),
      field('thickness', 'Thickness', 3, 1, 8)
    ]
  },
  {
    slug: 'duct-reducer',
    name: 'Duct reducer',
    category: 'Components',
    description: 'Stepped hollow coupler for two sizes of air duct.',
    fields: [
      field('small_d', 'Small inside diameter', 50, 15, 150),
      field('step_d', 'Diameter increase', 25, 6, 100),
      field('length', 'Socket length per end', 32, 10, 90),
      field('wall', 'Wall thickness', 3, 1, 5)
    ]
  },
  {
    slug: 'channel-bracket',
    name: 'Channel bracket',
    category: 'Mounting',
    description: 'U-channel with a pair of mounting holes in the floor.',
    fields: [
      field('gap', 'Inside width', 24, 12, 90),
      field('height', 'Side height above floor', 20, 5, 80),
      field('length', 'Length', 70, 36, 240),
      field('wall', 'Wall and floor thickness', 3, 1, 8),
      field('hole_d', 'Hole diameter', 5, 2, 8)
    ]
  },
  {
    slug: 'thickness-gauge',
    name: 'Thickness gauge',
    category: 'Workshop',
    description: 'Five stepped slots for comparing sheet or panel thickness.',
    fields: [
      field('start', 'Smallest slot', 2, 0.5, 10),
      field('step_size', 'Slot increment', 1, 0.25, 3),
      field('length', 'Slot depth', 16, 8, 38),
      field('thickness', 'Gauge thickness', 5, 2, 15)
    ]
  },
  {
    slug: 'peg-rail',
    name: 'Peg rail',
    category: 'Storage',
    description: 'Four round posts on a screw-mounted strip for keys or tools.',
    fields: [
      field('pitch', 'Peg spacing', 32, 18, 75),
      field('peg_d', 'Peg diameter', 10, 4, 14),
      field('height', 'Peg length', 24, 8, 65),
      field('hole_d', 'Screw diameter', 4.5, 2, 7)
    ]
  },
  {
    slug: 'spacer',
    name: 'Spacer',
    category: 'Components',
    description: 'Cylindrical spacer with a through hole.',
    fields: [
      field('outer_d', 'Outer diameter', 16, 12, 60),
      field('bore_d', 'Bore diameter', 6, 1, 10),
      field('height', 'Height', 20, 2, 100)
    ]
  },
  {
    slug: 'tube-plug',
    name: 'Square tube plug',
    category: 'Components',
    description: 'End cap with a hollow square insert for a box section.',
    fields: [
      field('size', 'Insert outside width', 24, 12, 90),
      field('length', 'Insert length', 14, 5, 50),
      field('wall', 'Insert wall thickness', 2, 1, 4),
      field('lip', 'Cap overhang', 2, 1, 10),
      field('thickness', 'Cap thickness', 4, 1, 12)
    ]
  },
  {
    slug: 'headphone-hook',
    name: 'Headphone hook',
    category: 'Desk',
    description: 'Wall hook with a raised lip and two screw holes in the back.',
    fields: [
      field('width', 'Hook width', 35, 16, 75),
      field('gap', 'Clear reach', 48, 22, 100),
      field('height', 'Back height', 62, 60, 120),
      field('lip', 'Lip above arm', 14, 5, 24),
      field('wall', 'Material thickness', 6, 3, 10),
      field('hole_d', 'Screw diameter', 5, 2, 7)
    ]
  }
] as const;

export type PublicModel = (typeof publicModels)[number];
export type ModelValues = Record<string, string>;

export function defaultsFor(model: PublicModel): ModelValues {
  return Object.fromEntries(
    model.fields.map((f) => [f.key, String(f.initial)])
  );
}

export function validDimension(field: ModelField, value: string): boolean {
  const n = Number(value);
  return (
    /^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value) &&
    Number.isFinite(n) &&
    n >= field.min &&
    n <= field.max &&
    (!field.choices || field.choices.includes(n)) &&
    (!field.integer || Number.isInteger(n))
  );
}

/** The unit a field is typed in; none for a count. */
export function fieldUnit(field: ModelField): string {
  if (field.motion === 'deg') return '°';
  return field.integer ? '' : ' mm';
}

/**
 * The coarsest round step that lands on both ends and the initial size, so
 * dragging gives sizes a person would type, without visible jumps. Any other
 * size in range can still be typed.
 */
export function sliderStep({
  min,
  max,
  initial,
  integer,
  motion
}: ModelField): number {
  if (integer) return 1;
  const lands = (step: number, value: number) =>
    Math.abs(value / step - Math.round(value / step)) < 1e-6;
  return (
    (motion ? [0.5, 0.1] : [1, 0.5, 0.1]).find(
      (step) =>
        (max - min) / step >= 30 &&
        lands(step, max - min) &&
        lands(step, initial - min)
    ) ?? 0.05
  );
}

/** Whether these are the sizes the catalog picture was drawn at. */
export function isDefault(model: PublicModel, values: ModelValues): boolean {
  return model.fields.every((f) => Number(values[f.key]) === f.initial);
}

export function modelAtPath(path: string) {
  return publicModels.find((model) => path === '/models/' + model.slug);
}

/** The public URL carries only these numeric dimensions, counts and joint settings.
 * No document, account identifiers, share fragments or expressions. */
export function dimensionsFromSearch(
  model: PublicModel,
  search: string
): ModelValues {
  const query = new URLSearchParams(search);
  const values = defaultsFor(model);
  for (const f of model.fields) {
    const entries = query.getAll(f.key);
    if (!entries.length) continue;
    // An invalid or ambiguous dimension must not silently export a default size.
    const raw = entries[0] ?? '';
    values[f.key] =
      entries.length === 1 && validDimension(f, raw) ? String(Number(raw)) : '';
  }
  return values;
}

/**
 * As `modelPath`, but naming every dimension, so it means the same part in a
 * version of the app whose defaults differ.
 */
export function exactModelPath(model: PublicModel, values: ModelValues) {
  const query = new URLSearchParams(
    model.fields.map((f) => [f.key, String(Number(values[f.key]))])
  );
  return '/models/' + model.slug + '?' + query.toString();
}

export function modelPath(model: PublicModel, values?: ModelValues) {
  const query = new URLSearchParams();
  for (const f of model.fields) {
    const raw = values?.[f.key];
    if (raw && validDimension(f, raw) && Number(raw) !== f.initial)
      query.set(f.key, String(Number(raw)));
  }
  return '/models/' + model.slug + (query.size ? '?' + query.toString() : '');
}
