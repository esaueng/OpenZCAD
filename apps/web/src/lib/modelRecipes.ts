import type { PrimitiveInput } from '@openzcad/document-core';
import type { PublicModel } from './publicModels';

export type Dimension = number | string;
type Shape = Pick<PrimitiveInput, 'primitiveKind' | 'dimensions'>;

export interface Feature {
  name: string;
  operation: 'subtract' | 'union';
  shape: Shape;
  translation: { x: Dimension; y: Dimension; z: Dimension };
  rotationDeg?: { x: number; y: number; z: number };
}

// Boxes start at the lower corner. Cylinders start at the centre of the
// bottom face. Keep every dimension as an expression for later editor changes.
export function box(x: Dimension, y: Dimension, z: Dimension): Shape {
  return {
    primitiveKind: 'box',
    dimensions: { width: x, height: y, depth: z }
  };
}

export function round(diameter: string, height: Dimension): Shape {
  return {
    primitiveKind: 'cylinder',
    dimensions: { radius: '(' + diameter + ') / 2', height }
  };
}

export function cut(
  name: string,
  shape: Shape,
  x: Dimension,
  y: Dimension,
  z: Dimension,
  rotationDeg?: Feature['rotationDeg']
): Feature {
  return {
    name,
    operation: 'subtract',
    shape,
    translation: { x, y, z },
    rotationDeg
  };
}

export function add(
  name: string,
  shape: Shape,
  x: Dimension,
  y: Dimension,
  z: Dimension
): Feature {
  return { name, operation: 'union', shape, translation: { x, y, z } };
}

// Overrun each end of a through cut to keep the tool caps clear of the faces.
export function hole(
  x: Dimension,
  y: Dimension,
  thickness = 'thickness',
  diameter = 'hole_d'
) {
  return cut('Through hole', round(diameter, thickness + ' + 2'), x, y, -1);
}

export function corners(xs: Dimension[], ys: Dimension[]) {
  return xs.flatMap((x) => ys.map((y) => ({ x, y })));
}

export function recipe(blank: Shape, ...features: Feature[]) {
  return { blank, features };
}

type RecipeSlug = Exclude<
  Exclude<PublicModel, { category: 'Assemblies' | 'Printables' }>['slug'],
  | 'mounting-bracket'
  | 'pipe-flange'
  | 'heat-sink'
  | 'hammer-holder'
  | 'gridfinity-bin'
>;

// Unlike the demo parts, these recipes need no intermediate edge selections.
// Construct just the requested part, then sync the whole feature history once.
export function modelRecipe(slug: RecipeSlug): ReturnType<typeof recipe> {
  switch (slug) {
    case 'radial-impeller':
      return recipe(
        round('diameter', 4),
        add('Drive hub', round('22', 'vane_h + 5'), 0, 0, 3),
        ...Array.from({ length: 8 }, (_, i) => {
          const angle = (i * Math.PI) / 4;
          // Rotate the inner corner with the blade so its centre line is radial.
          const c = Math.cos(angle).toFixed(10);
          const s = Math.sin(angle).toFixed(10);
          return {
            ...add(
              'Vane ' + (i + 1),
              box('diameter / 2 - 15', 'vane_t', 'vane_h + 1'),
              '13 * (' + c + ') + vane_t / 2 * (' + s + ')',
              '13 * (' + s + ') - vane_t / 2 * (' + c + ')',
              3
            ),
            rotationDeg: { x: 0, y: 0, z: i * 45 }
          };
        }),
        hole(0, 0, 'vane_h + 8', 'bore_d')
      );
    case 'pillow-block': {
      const x = 'seat_d / 2 + 27';
      const z = 'seat_d / 2 + 16';
      const across = { x: 90, y: 0, z: 0 };
      return recipe(
        box('seat_d + 54', 'depth', 8),
        add(
          'Bearing web',
          box('seat_d + 8', 'depth', 'seat_d / 2 + 10'),
          23,
          0,
          6
        ),
        {
          ...add(
            'Housing',
            round('seat_d + 14', 'depth + 4'),
            x,
            'depth + 2',
            z
          ),
          rotationDeg: across
        },
        cut(
          'Shaft passage',
          round('bore_d', 'depth + 6'),
          x,
          'depth + 3',
          z,
          across
        ),
        cut(
          'Bearing seat',
          round('seat_d', 'depth / 2 + 3'),
          x,
          'depth / 2',
          z,
          across
        ),
        ...[10, 'seat_d + 44'].map((px) =>
          hole(px, 'depth / 2', '8', 'mount_d')
        )
      );
    }
    case 't-slot-rail': {
      const neck = '(size - slot) / 2';
      const recess = 'size / 2 - 7';
      return recipe(
        box('size', 'size', 'length'),
        hole('size / 2', 'size / 2', 'length', 'bore_d'),
        ...(
          [
            [-1, 4],
            ['size - 5', 'size - 9']
          ] as const
        ).flatMap(([edge, inside]) => [
          cut('Nut channel', box(5, 14, 'length + 4'), inside, recess, -2),
          cut('Slot mouth', box(6, 'slot', 'length + 2'), edge, neck, -1),
          cut('Nut channel', box(14, 5, 'length + 4'), recess, inside, -2),
          cut('Slot mouth', box('slot', 6, 'length + 2'), neck, edge, -1)
        ])
      );
    }
    case 'machinist-v-block':
      return recipe(
        box('width', 'depth', 34),
        cut(
          'Right angle seat',
          box(36, 'depth + 2', 36),
          'width / 2',
          -1,
          '34 - groove',
          { x: 0, y: -45, z: 0 }
        ),
        cut(
          'Root relief',
          box(4, 'depth + 2', 'groove + 4'),
          'width / 2 - 2',
          -1,
          '31 - groove'
        ),
        ...corners([9, 'width - 9'], [8, 'depth - 8']).map(({ x, y }) =>
          hole(x, y, '34')
        )
      );
    case 'flywheel':
      return recipe(
        round('diameter', 'thickness + 6'),
        cut('Rim recess', round('diameter - 10', 7), 0, 0, 'thickness'),
        add('Raised hub', round('32', 12), 0, 0, 'thickness - 1'),
        ...Array.from({ length: 6 }, (_, i) => {
          const angle = (i * Math.PI) / 3;
          return hole(
            'diameter * (' + (0.32 * Math.cos(angle)).toFixed(10) + ')',
            'diameter * (' + (0.32 * Math.sin(angle)).toFixed(10) + ')',
            'thickness',
            'diameter * 0.18'
          );
        }),
        ...[-12.5, 12.5].map((x) => hole(x, 0, 'thickness + 11', 'pin_d')),
        hole(0, 0, 'thickness + 11', 'bore_d')
      );
    case 'distribution-manifold': {
      const width = '3 * pitch + 24';
      return recipe(
        box(width, 62, 30),
        ...[-1, 46].map((y) =>
          cut('Mounting ledge', box(width + ' + 2', 17, 24), -1, y, 7)
        ),
        ...corners([10, width + ' - 10'], [8, 54]).map(({ x, y }) =>
          hole(x, y, '7', 'mount_d')
        ),
        ...[0, 1, 2, 3].flatMap((i) => {
          const x = '12 + ' + i + ' * pitch';
          return [
            cut('Outlet', round('port_d', 15), x, 31, 16),
            cut('Outlet counterbore', round('port_d + 4', 5), x, 31, 26)
          ];
        }),
        // Last, so the four outlets are not each cut from the cross-drilled
        // wall: that rebuilt its intersections eight times over.
        cut('Header passage', round('passage_d', width + ' + 2'), -1, 31, 16, {
          x: 0,
          y: 90,
          z: 0
        })
      );
    }
    case 'parts-tray':
      return recipe(
        box('width', 'depth', 'height'),
        cut(
          'Tray pocket',
          box('width - 2 * wall', 'depth - 2 * wall', 'height'),
          'wall',
          'wall',
          'wall'
        )
      );
    case 'spacer':
      return recipe(round('outer_d', 'height'), hole(0, 0, 'height', 'bore_d'));
    case 'adapter-plate':
      return recipe(
        box('width', 'depth', 'thickness'),
        ...corners(['inset', 'width - inset'], ['inset', 'depth - inset']).map(
          ({ x, y }) => hole(x, y)
        )
      );
    case 'phone-stand':
      // Rotate the whole cutter so slot width is normal to the phone. Even
      // the widest slot leaves over 3 mm of material beneath the lower edge.
      return recipe(
        box('width', 'depth', 'height'),
        cut(
          'Inclined phone slot',
          box('width + 2', 'slot', 'height + 2'),
          -1,
          14,
          8,
          { x: -12, y: 0, z: 0 }
        )
      );
    case 'fan-mount': {
      const side = 'pitch + 2 * rim';
      const center = 'rim + pitch / 2';
      const offsets = ['rim', 'pitch + rim'];
      return recipe(
        box(side, side, 'thickness'),
        hole(center, center, 'thickness', 'pitch'),
        ...corners(offsets, offsets).map(({ x, y }) => hole(x, y))
      );
    }
    case 'drill-guide':
      return recipe(
        box(40, 'offset + 24', 'fence + thickness'),
        cut('Fence rebate', box(42, 'offset + 17', 'fence + 1'), -1, -1, -1),
        hole(20, 16, 'fence + thickness', 'bore_d')
      );
    case 'divided-tray': {
      const bin = '(width - 4 * wall) / 3';
      return recipe(
        box('width', 'depth', 'height'),
        ...[0, 1, 2].map((i) =>
          cut(
            'Bin ' + (i + 1),
            box(bin, 'depth - 2 * wall', 'height'),
            'wall + ' + i + ' * (' + bin + ' + wall)',
            'wall',
            'wall'
          )
        )
      );
    }
    case 'flanged-bushing':
      return recipe(
        round('bore_d + 2 * wall', 'length + thickness'),
        add(
          'Shoulder',
          round('bore_d + 2 * (wall + lip)', 'thickness'),
          0,
          0,
          'length'
        ),
        hole(0, 0, 'length + thickness', 'bore_d')
      );
    case 'cable-tie-mount':
      return recipe(
        box('slot + 32', 16, 'thickness'),
        add('Bridge', box('slot + 6', 12, 'gap + 4'), 13, 2, 'thickness - 1'),
        cut('Strap tunnel', box('slot', 14, 'gap'), 16, 1, 'thickness'),
        hole(6, 8),
        hole('slot + 26', 8)
      );
    case 'battery-holder':
      return recipe(
        box('3 * cell_d + 4 * wall', '2 * cell_d + 3 * wall', 'height'),
        ...corners(
          [
            '0.5 * cell_d + wall',
            '1.5 * cell_d + 2 * wall',
            '2.5 * cell_d + 3 * wall'
          ],
          ['0.5 * cell_d + wall', '1.5 * cell_d + 2 * wall']
        ).map(({ x, y }) =>
          cut('Battery well', round('cell_d', 'height'), x, y, 'wall')
        )
      );
    case 'drawer-pull':
      return recipe(
        box('pitch + 14', 'width', 'height'),
        cut(
          'Finger space',
          box('pitch - 14', 'width + 2', 'height - 7'),
          14,
          -1,
          -1
        ),
        ...[7, 'pitch + 7'].map((x) =>
          cut('Pilot hole', round('hole_d', 16), x, 'width / 2', -1)
        )
      );
    case 'pipe-saddle':
      return recipe(
        box('pipe_d + 32', 'length', 'base + pipe_d / 2'),
        cut(
          'Pipe seat',
          round('pipe_d', 'length + 2'),
          'pipe_d / 2 + 16',
          'length + 1',
          'base + pipe_d / 2',
          { x: 90, y: 0, z: 0 }
        ),
        ...[8, 'pipe_d + 24'].map((x) =>
          hole(x, 'length / 2', 'base + pipe_d / 2')
        )
      );
    case 'wire-spool': {
      const flange = round('core_d + 2 * lip', 'thickness');
      return recipe(
        round('core_d', 'length + 2 * thickness'),
        add('Lower flange', flange, 0, 0, 0),
        add('Upper flange', flange, 0, 0, 'length + thickness'),
        hole(0, 0, 'length + 2 * thickness', 'bore_d')
      );
    }
    case 'pcb-carrier':
      return recipe(
        box('pitch_x + 14', 'pitch_y + 14', 'base'),
        ...corners([7, '7 + pitch_x'], [7, '7 + pitch_y']).flatMap(
          ({ x, y }) => [
            add(
              'Standoff',
              round('hole_d + 5', 'height + 0.5'),
              x,
              y,
              'base - 0.5'
            ),
            hole(x, y, 'base + height')
          ]
        )
      );
    case 'bench-dog':
      return recipe(
        round('peg_d', 'length + 0.5'),
        add('Stop head', round('peg_d + 2 * lip', 'height'), 0, 0, 'length'),
        cut(
          'Clamping flat',
          box('peg_d + 2 * lip + 2', 'lip', 'height + 2'),
          '0 - peg_d / 2 - lip - 1',
          '0 - peg_d / 2 - lip - 1',
          'length - 1'
        )
      );
    case 'cable-comb':
      return recipe(
        box('5 * slot + 6 * web', 'length + 10', 'thickness'),
        ...[0, 1, 2, 3, 4].map((i) =>
          cut(
            'Cable slot ' + (i + 1),
            box('slot', 'length + 1', 'thickness + 2'),
            'web + ' + i + ' * (slot + web)',
            -1,
            -1
          )
        )
      );
    case 'vent-cover': {
      const depth = '5 * slot + 4 * web + 16';
      return recipe(
        box('width', depth, 'thickness'),
        ...[0, 1, 2, 3, 4].map((i) =>
          cut(
            'Vent ' + (i + 1),
            box('width - 24', 'slot', 'thickness + 2'),
            12,
            '8 + ' + i + ' * (slot + web)',
            -1
          )
        ),
        ...corners([6, 'width - 6'], [6, depth + ' - 6']).map(({ x, y }) =>
          hole(x, y)
        )
      );
    }
    case 'keyhole-hanger':
      return recipe(
        box(26, 60, 'thickness'),
        hole(13, 6),
        hole(13, 54),
        hole(13, 23, 'thickness', 'head_d'),
        cut(
          'Shank slot',
          box('slot', 19, 'thickness + 2'),
          '13 - slot / 2',
          23,
          -1
        )
      );
    case 'sanding-block':
      return recipe(
        box('length', 'width', 'height'),
        ...[0, 'width'].map((y) =>
          cut(
            'Finger groove',
            round('2 * groove_r', 'length + 2'),
            -1,
            y,
            'height / 2',
            { x: 0, y: 90, z: 0 }
          )
        )
      );
    case 'pen-cup':
      return recipe(
        round('inner_d + 2 * wall', 'height'),
        cut('Cup interior', round('inner_d', 'height'), 0, 0, 'base')
      );
    case 'duct-reducer':
      return recipe(
        round('small_d + 2 * wall', 'length + 0.5'),
        add(
          'Large socket',
          round('small_d + step_d + 2 * wall', 'length + wall'),
          0,
          0,
          'length'
        ),
        hole(0, 0, '2 * length + wall', 'small_d'),
        cut(
          'Large bore',
          round('small_d + step_d', 'length + 1'),
          0,
          0,
          'length + wall'
        )
      );
    case 'channel-bracket':
      return recipe(
        box('length', 'gap + 2 * wall', 'height + wall'),
        cut(
          'Channel',
          box('length + 2', 'gap', 'height + 1'),
          -1,
          'wall',
          'wall'
        ),
        ...[10, 'length - 10'].map((x) => hole(x, 'wall + gap / 2', 'wall'))
      );
    case 'thickness-gauge':
      // The sum of the first i slot widths is i * start + i * (i - 1) / 2 * step_size.
      return recipe(
        box('5 * start + 10 * step_size + 30', 'length + 12', 'thickness'),
        ...[0, 1, 2, 3, 4].map((i) =>
          cut(
            'Gauge slot ' + (i + 1),
            box('start + ' + i + ' * step_size', 'length + 1', 'thickness + 2'),
            5 +
              5 * i +
              ' + ' +
              i +
              ' * start + ' +
              (i * (i - 1)) / 2 +
              ' * step_size',
            -1,
            -1
          )
        )
      );
    case 'project-box':
      return recipe(
        box('width', 'depth', 'height'),
        cut(
          'Interior',
          box('width - 2 * wall', 'depth - 2 * wall', 'height'),
          'wall',
          'wall',
          'wall'
        ),
        cut(
          'Cable port',
          box('port_w', 'wall + 2', 'port_h'),
          '(width - port_w) / 2',
          -1,
          'wall + 3'
        )
      );
    case 'peg-rail':
      return recipe(
        box('3 * pitch + 48', 24, 5),
        hole(7, 12, '5'),
        hole('3 * pitch + 41', 12, '5'),
        ...[0, 1, 2, 3].map((i) =>
          add(
            'Peg ' + (i + 1),
            round('peg_d', 'height + 1'),
            '24 + ' + i + ' * pitch',
            12,
            4
          )
        )
      );
    case 'tube-plug':
      return recipe(
        box('size + 2 * lip', 'size + 2 * lip', 'thickness'),
        add(
          'Insert',
          box('size', 'size', 'length + 0.5'),
          'lip',
          'lip',
          'thickness - 0.5'
        ),
        cut(
          'Insert pocket',
          box('size - 2 * wall', 'size - 2 * wall', 'length + 1'),
          'lip + wall',
          'lip + wall',
          'thickness'
        )
      );
    case 'headphone-hook':
      return recipe(
        box('width', 'gap + 2 * wall', 'wall'),
        add(
          'Back plate',
          box('width', 'wall', 'height - wall + 1'),
          0,
          'gap + wall',
          'wall - 1'
        ),
        add('Raised lip', box('width', 'wall', 'lip + 1'), 0, 0, 'wall - 1'),
        ...['height - 7', 'height - 20'].map((z) =>
          cut(
            'Mounting hole',
            round('hole_d', 'wall + 2'),
            'width / 2',
            'gap + 2 * wall + 1',
            z,
            { x: 90, y: 0, z: 0 }
          )
        )
      );
  }
}
