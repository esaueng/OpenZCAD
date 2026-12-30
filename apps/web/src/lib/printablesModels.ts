import type { ModelField, ModelValues } from './publicModels';

// Each button selects an actual published solid. An in-between measurement
// must never silently select the next size or scale the mounting holes.
function sizes(label: string, choices: readonly number[]): ModelField[] {
  return [
    {
      key: 'size',
      label,
      initial: choices[0]!,
      min: choices[0]!,
      max: choices[choices.length - 1]!,
      choices
    }
  ];
}

const hammerSizes = [36, 46, 56];
/** The custom holder's settings that come closest to a published size. */
export function customHammerSettings(mm: number): ModelValues {
  return {
    opening: String(mm),
    reach: mm === 36 ? '34' : '44',
    spacing: String(mm - 6)
  };
}

const footSizes = [25, 26, 27, 28, 29, 30];

export const printablesModels = [
  {
    slug: 'hammer-holder-wall-mount',
    name: 'Hammer Holder Wall Mount',
    category: 'Printables',
    description:
      'A wall rack with two curved arms and recessed screw holes. Choose a gap to fit your hammer handle.',
    fields: sizes('Handle opening', hammerSizes),
    listing: 'https://www.printables.com/model/570326-hammer-holder-wall-mount',
    photo: 'A claw hammer resting on a red holder mounted to a wooden wall',
    color: '#ed3c2f',
    fit: 'Measure the handle just below the head. Choose a gap wider than the handle and narrower than the head. The two mounting holes are 5 mm across.',
    printing: 'PETG · 0.25 mm layers',
    notes:
      'Print with the backplate flat on the bed. Use at least three perimeters. No supports needed.',
    files: hammerSizes.map((mm) => ({
      mm,
      file: 'hammer-holder-' + mm + 'mm-v4',
      base: 4.5
    }))
  },
  {
    slug: 'apple-tv-4k-wall-mount',
    name: 'Apple TV 4K Wall Mount',
    category: 'Printables',
    description:
      'A slide-in cradle with an open front for the original Apple TV 4K and the 2021 model.',
    fields: [] as ModelField[],
    listing: 'https://www.printables.com/model/382084-apple-tv-4k-wall-mount',
    photo: 'A turquoise Apple TV cradle attached to a wall with two screws',
    color: '#12b7c7',
    fit: 'Fits Apple TV 4K (1st and 2nd generation) and Apple TV HD (4th generation). The smaller 3rd-generation Apple TV 4K needs a different mount.',
    printing: 'PETG · 0.25 mm layers',
    notes: 'Print upright without supports. The back has two 4 mm screw holes.',
    files: [{ mm: null, file: 'apple-tv-4k-wall-mount-v2', base: -9.25 }]
  },
  {
    slug: 'walking-stick-foot',
    name: 'Walking Stick Foot',
    category: 'Printables',
    description:
      'A flexible TPU cap for a wooden hiking stick, available in six inside diameters.',
    fields: sizes('Inside diameter', footSizes),
    listing: 'https://www.printables.com/model/359908-walking-stick-foot',
    photo: 'An orange foot fitted to a wooden hiking stick on a forest trail',
    color: '#e39133',
    fit: 'Measure the end of your stick across its widest point. The size is the inside diameter of the socket. Each foot is 50 mm tall.',
    printing: 'TPU · 4+ perimeters',
    notes:
      'Print with the open end facing up. Check the fit on your stick before use.',
    // Source solids were laid out at different elevations in one project.
    files: footSizes.map((mm, i) => ({
      mm,
      file: 'walking-stick-foot-' + mm + 'mm',
      base: [0, 71, 143, 214, 280, 343][i]!
    }))
  },
  {
    slug: 'diy-core-one-filter',
    name: 'DIY CORE One Filter',
    category: 'Printables',
    description:
      'A bracket for mounting an LV-H128 HEPA filter over the rear exhaust of a Prusa CORE One.',
    fields: [] as ModelField[],
    listing: 'https://www.printables.com/model/1190448-diy-core-one-filter',
    photo: 'An LV-H128 filter in a white frame on the back of a Prusa CORE One',
    color: '#f3ece0',
    fit: 'The v7 frame measures 174 × 123.5 × 33 mm. Use four M3 × 6 mm screws and an LV-H128 filter. The original Prusa filter needs a different bracket.',
    printing: 'PETG · 0.25 mm layers',
    notes:
      'Print without supports. The filter restricts airflow, so monitor chamber temperature and exhaust fan speed with the filter installed.',
    files: [{ mm: null, file: 'core-one-lv-h128-mount-v7', base: -5 }]
  },
  {
    slug: 'easy-classic-clothes-pin',
    name: 'Easy Classic Clothes Pin',
    category: 'Printables',
    description:
      'A one-piece clothespin with two flexible arms that grip fabric without a metal spring.',
    fields: [] as ModelField[],
    listing:
      'https://www.printables.com/model/1227691-easy-classic-clothes-pin',
    photo: 'An orange clothespin resting on folded towels in a laundry basket',
    color: '#f38632',
    fit: 'This 100 mm pin slides over the fabric and line. The round hole at the closed end lets you hang it up between uses.',
    printing: 'PETG · 0.20 mm layers',
    notes:
      'Print the v3 pin flat with four perimeters. The published print takes about 33 minutes and uses 11 g of PETG.',
    files: [{ mm: null, file: 'easy-clothes-pin-v3', base: 0 }]
  },
  {
    slug: 'security-camera-weather-shield',
    name: 'Security Camera Weather Shield',
    category: 'Printables',
    description:
      'A curved rain hood for the UniFi G5 Dome that projects about 149 mm from the wall.',
    fields: [] as ModelField[],
    listing:
      'https://www.printables.com/model/1537988-security-camera-weather-shield',
    photo: 'A blue curved shield mounted above a wall-mounted dome camera',
    color: '#5469dc',
    fit: 'The v4 shield is about 108 mm wide and has a 3.5 mm mounting hole. For other cameras, check the dome clearance and field of view before mounting.',
    printing: 'PETG · 0.25 mm layers',
    notes:
      'Enable a brim in your slicer to help the long edges stay on the bed. The published print uses about 46 g of PETG.',
    files: [
      {
        mm: null,
        file: 'security-camera-weather-shield-v4',
        base: 49.445135193
      }
    ]
  }
] as const;

export type PrintablesModel = (typeof printablesModels)[number];

export function printFile(model: PrintablesModel, values: ModelValues) {
  const file = model.files.find(
    (f) => f.mm === null || f.mm === Number(values.size)
  );
  if (!file) throw new Error('Choose one of the available sizes.');
  return file;
}
