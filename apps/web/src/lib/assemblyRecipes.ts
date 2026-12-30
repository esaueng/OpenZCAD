import type { GearInput } from '@openzcad/document-core';
import type { Vector3 } from '@openzcad/shared';
import {
  add,
  box,
  corners,
  cut,
  hole,
  recipe,
  round,
  type Dimension
} from './modelRecipes';
import type { PublicModel } from './publicModels';

export type LibraryAssembly = Extract<PublicModel, { category: 'Assemblies' }>;

function place(
  x: Dimension,
  y: Dimension,
  z: Dimension,
  rotationDeg?: Vector3
) {
  return { translation: { x, y, z }, rotationDeg };
}

export interface LibraryPart {
  id: string;
  name: string;
  color: string;
  shape: ReturnType<typeof recipe> | Omit<GearInput, 'name'>;
  /**
   * A dimple 1 mm deep in the top face, `top` high, that shows a part of many
   * equal teeth turning. The page paints it on and leaves it out of drafts,
   * since cutting it takes longer than making the gear.
   */
  mark?: { x: number; y: number; top: Dimension; diameter: number };
  placement?: ReturnType<typeof place>;
  explode: Vector3;
  // The first part grounds the assembly. Other parts are fixed to it unless
  // they have their own axis of motion or ride on another part.
  parent?: string;
  motion?: { kind: 'slider' | 'revolute'; axis: Vector3; origin?: Vector3 };
}

const blue = '#437bc6';
const gold = '#e7a638';
const steel = '#a3b4c6';
const dark = '#485872';
const vertical = { x: 0, y: 0, z: 1 };
const across = { x: 90, y: 0, z: 0 };
const lengthwise = { x: 0, y: 90, z: 0 };
const spin = { kind: 'revolute', axis: vertical } as const;
const lift = (z: number) => ({ x: 0, y: 0, z });

function drive(): LibraryPart[] {
  function gear(
    teeth: number,
    x: number,
    phaseDeg: number
  ): Omit<GearInput, 'name'> {
    return {
      gearType: 'external',
      sizing: 'module',
      pitch: 2,
      teeth,
      faceWidth: 'face_w',
      boreDiameter: 'shaft_d + 0.5',
      backlash: 0.15,
      phaseDeg,
      origin: { x, y: 0, z: 6.6 },
      axis: vertical,
      xDirection: { x: 1, y: 0, z: 0 }
    };
  }
  // Pitch radii 20 and 40 mm. A half-tooth of phase at the wheel puts
  // its gap on the pinion's first tooth along the line of centres, where the
  // two marks meet.
  const top = '6.6 + face_w';
  return [
    {
      id: 'base',
      name: 'Axle plate',
      color: dark,
      explode: lift(-8),
      shape: recipe(
        box(136, 94, 6),
        ...corners([8, 128], [8, 86]).map(({ x, y }) =>
          hole(x, y, '6', 'mount_d')
        ),
        ...[28, 88].map((x) =>
          add('Axle', round('shaft_d', 'face_w + 3'), x, 47, 5)
        )
      ),
      placement: place(-28, -47, 0)
    },
    {
      id: 'pinion',
      name: '20-tooth pinion',
      color: gold,
      explode: { x: -24, y: -14, z: 30 },
      shape: gear(20, 0, 0),
      mark: { x: 12.5, y: 0, top, diameter: 5 },
      motion: spin
    },
    {
      id: 'wheel',
      name: '40-tooth wheel',
      color: blue,
      explode: { x: 12, y: 14, z: 46 },
      shape: gear(40, 60, 4.5),
      mark: { x: 29, y: 0, top, diameter: 6 },
      motion: { ...spin, origin: { x: 60, y: 0, z: 0 } }
    }
  ];
}

function slide(): LibraryPart[] {
  const guides = (length: Dimension, y: number, z: number) =>
    [y, y + 40].map((offset) =>
      cut('Guide bore', round('rod_d + 0.5', length), -1, offset, z, lengthwise)
    );
  const support = () =>
    recipe(
      box(12, 80, 38),
      ...guides(14, 20, 20),
      hole(6, 7, '38', '5'),
      hole(6, 73, '38', '5')
    );
  return [
    {
      id: 'left',
      name: 'Left support',
      color: blue,
      shape: support(),
      explode: { x: -24, y: 0, z: 0 }
    },
    {
      id: 'right',
      name: 'Right support',
      color: blue,
      shape: support(),
      placement: place('length - 12', 0, 0),
      explode: { x: 24, y: 0, z: 0 }
    },
    ...[20, 60].map((y, i) => ({
      id: i ? 'rear' : 'front',
      name: i ? 'Rear guide rod' : 'Front guide rod',
      color: steel,
      shape: recipe(round('rod_d', 'length')),
      placement: place(0, y, 20, lengthwise),
      explode: { x: 0, y: i ? 22 : -22, z: 0 }
    })),
    {
      id: 'carriage',
      name: 'Carriage',
      color: gold,
      explode: lift(40),
      motion: { kind: 'slider', axis: { x: 1, y: 0, z: 0 } },
      shape: recipe(
        box('width', 70, 30),
        ...guides('width + 2', 15, 15),
        ...corners([6, 'width - 6'], [29, 41]).map(({ x, y }) =>
          hole(x, y, '30', '5')
        )
      ),
      placement: place(14, 5, 5)
    }
  ];
}

function hinge(): LibraryPart[] {
  function leaf(segments: number[]) {
    return recipe(
      box('wing - 8', 4, 'span'),
      ...[0.25, 0.75].map((k) =>
        cut(
          'Fixing hole',
          round('hole_d', 6),
          'wing - 17',
          5,
          'span * ' + k,
          across
        )
      ),
      ...segments.flatMap((i) => {
        const z = 'span * ' + i + ' / 3 + 0.4';
        const length = 'span / 3 - 0.8';
        return [
          add('Knuckle web', box(6, 4, length), -5, 0, z),
          add('Knuckle', round('14', length), -8, 2, z),
          cut(
            'Pin bore',
            round('pin_d + 0.5', 'span / 3 + 0.2'),
            -8,
            2,
            z + ' - 0.5'
          )
        ];
      })
    );
  }
  return [
    {
      id: 'fixed',
      name: 'Fixed leaf',
      color: blue,
      shape: leaf([0, 2]),
      placement: place(-8, 2, 0, { x: 0, y: 0, z: 180 }),
      explode: { x: -20, y: 0, z: 0 }
    },
    {
      id: 'moving',
      name: 'Swing leaf',
      color: gold,
      shape: leaf([1]),
      placement: place(8, -2, 0),
      explode: { x: 20, y: 0, z: 0 },
      motion: spin
    },
    {
      id: 'pin',
      name: 'Headed pin',
      color: steel,
      shape: recipe(
        round('pin_d', 'span + 1'),
        add('Head', round('17', 3), 0, 0, 'span + 0.5')
      ),
      explode: lift(35)
    }
  ];
}

function press(): LibraryPart[] {
  return [
    {
      id: 'frame',
      name: 'Press frame',
      color: blue,
      explode: { x: 24, y: 0, z: 0 },
      shape: recipe(
        box(85, 'depth', 130),
        cut('Throat', box(66, 'depth + 2', 92), -1, -1, 14),
        cut('Ram guide', round('rod_d + 0.6', 26), 25, 'depth / 2', 105),
        ...[7, 'depth - 7'].map((y) => hole(53, y, '14', '6'))
      )
    },
    {
      id: 'ram',
      name: 'Cross-drilled ram',
      color: steel,
      explode: lift(48),
      motion: { kind: 'slider', axis: { x: 0, y: 0, z: -1 } },
      shape: recipe(
        round('rod_d', 120),
        cut(
          'Handle bore',
          round('8.5', 'rod_d + 2'),
          0,
          'rod_d / 2 + 1',
          110,
          across
        )
      ),
      placement: place(25, 'depth / 2', 70)
    },
    {
      id: 'handle',
      name: 'Cross handle',
      color: gold,
      parent: 'ram',
      shape: recipe(round('8', 88)),
      placement: place(25, 'depth / 2 + 44', 180, across),
      explode: { x: 0, y: -60, z: 48 }
    },
    {
      id: 'foot',
      name: 'Pressing foot',
      color: dark,
      parent: 'ram',
      shape: recipe(round('pad_d', 8)),
      placement: place(25, 'depth / 2', 62),
      explode: { x: -30, y: 0, z: 0 }
    }
  ];
}

function rotary(): LibraryPart[] {
  const side = 'disk_d + 12';
  const center = 'disk_d / 2 + 6';
  return [
    {
      id: 'base',
      name: 'Spindle base',
      color: dark,
      explode: lift(-12),
      shape: recipe(
        box(side, side, 9),
        ...corners([9, 'disk_d + 3'], [9, 'disk_d + 3']).map(({ x, y }) =>
          hole(x, y, '9', '7')
        ),
        add('Spindle', round('18', 'thickness + 2'), center, center, 8)
      ),
      placement: place('0 - disk_d / 2 - 6', '0 - disk_d / 2 - 6', 0)
    },
    {
      id: 'plate',
      name: 'Indexing plate',
      color: blue,
      motion: spin,
      explode: lift(14),
      shape: recipe(
        round('disk_d', 'thickness'),
        hole(0, 0, 'thickness', '18.6'),
        ...Array.from({ length: 8 }, (_, i) => {
          const a = (i * Math.PI) / 4;
          return hole(
            'disk_d * (' + (0.399 * Math.cos(a)).toFixed(10) + ')',
            'disk_d * (' + (0.399 * Math.sin(a)).toFixed(10) + ')'
          );
        }),
        ...[18, '0 - disk_d * 0.32'].map((y) =>
          cut(
            'Radial slot',
            box(6, 'disk_d * 0.32 - 18', 'thickness + 2'),
            -3,
            y,
            -1
          )
        ),
        ...[18, '0 - disk_d * 0.32'].map((x) =>
          cut(
            'Radial slot',
            box('disk_d * 0.32 - 18', 6, 'thickness + 2'),
            x,
            -3,
            -1
          )
        )
      ),
      placement: place(0, 0, 9.5)
    },
    {
      id: 'cap',
      name: 'Spindle cap',
      color: gold,
      explode: lift(38),
      shape: recipe(
        round('30', 6),
        ...[-8, 8].map((x) => hole(x, 0, '6', '4'))
      ),
      placement: place(0, 0, 'thickness + 10')
    }
  ];
}

function enclosure(): LibraryPart[] {
  const points = corners([11, 'width - 11'], [11, 'depth - 11']);
  return [
    {
      id: 'shell',
      name: 'Case with posts',
      color: blue,
      explode: lift(-14),
      shape: recipe(
        box('width', 'depth', 'height'),
        cut('Interior', box('width - 6', 'depth - 6', 'height'), 3, 3, 3),
        cut('Cable opening', box(22, 5, 9), 'width / 2 - 11', -1, 9),
        ...points.flatMap(({ x, y }) => [
          add('Board support', round('11', 8), x, y, 2),
          cut('Pilot hole', round('3', 8), x, y, 4)
        ])
      )
    },
    {
      id: 'board',
      name: 'Drilled PCB blank',
      color: '#20a085',
      explode: lift(25),
      shape: recipe(
        box('width - 12', 'depth - 12', 1.6),
        ...corners([5, 'width - 17'], [5, 'depth - 17']).map(({ x, y }) =>
          hole(x, y, '1.6', '3.5')
        )
      ),
      placement: place(6, 6, 10)
    },
    {
      id: 'cover',
      name: 'Vented cover',
      color: gold,
      explode: lift(52),
      motion: { kind: 'slider', axis: vertical },
      shape: recipe(
        box('width', 'depth', 3),
        add('Locating lip', box('width - 7', 'depth - 7', 4), 3.5, 3.5, -3),
        cut('Recess', box('width - 12', 'depth - 12', 4), 6, 6, -4),
        ...[0, 1, 2, 3, 4, 5].map((i) =>
          cut(
            'Vent ' + (i + 1),
            box('width - 30', 4, 9),
            15,
            'depth / 2 - 22 + ' + i + ' * 8',
            -4
          )
        )
      ),
      placement: place(0, 0, 'height')
    }
  ];
}

export const assemblyRecipes: Record<
  LibraryAssembly['slug'],
  () => LibraryPart[]
> = {
  'spur-gear-drive': drive,
  'linear-slide': slide,
  'barrel-hinge': hinge,
  'arbor-press': press,
  'rotary-table': rotary,
  'vented-enclosure': enclosure
};
